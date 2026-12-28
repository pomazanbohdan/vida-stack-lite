import { Database } from 'bun:sqlite';
import { expect, setSystemTime } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { readSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import {
  suspendTerminalOwnerWork,
  type TerminalOwnerSuspensionInput,
} from '../../src/orchestration/suspend-local-work.ts';
import { createFailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import { HostStateStore } from '../../src/host-state.ts';
import type { HistoricalCorrectiveSuccessorRequest } from '../../src/orchestration/historical-corrective-rebind.ts';
import { writeFixtureLedger } from './ledger-rollover-fixture.ts';
import { expectRowsUnchanged } from './agent-host-row-snapshot.ts';
import { digestOf, json, record, successorStore } from './historical-corrective-rebind-support.ts';
import { correctiveSettledFixture } from './historical-corrective-rebind-settled.ts';

type FailedTester = Omit<Awaited<ReturnType<typeof createFailedFinalCorrectionFixture>>, 'preparationPath'>;

type Release = (
  expiresAt: string,
  pointer: string,
  verifyInspection?: boolean,
) => Promise<{
  baselineYaml: string;
  released: ReturnType<FailedTester['store']['readWorkSessionSnapshot']>;
}>;

export async function withFailedTester(scenario: (fixture: FailedTester, release: Release) => Promise<void>) {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;
  let clockHeld = false;

  const release: Release = async (expiresAt, pointer, verifyInspection = false) => {
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const baselineYaml = readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8');
    const requestPath = path.join(f.root, 'terminal-release.json');
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: pointer,
        requestIntent: 'next_work',
      }),
    );

    const releaseArgs = (mode: string) => [
      '--release-terminal-owner',
      'true',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--native-session-handle',
      'session',
      '--baseline-config',
      'baseline.yaml',
      '--request',
      'terminal-release.json',
    ];

    setSystemTime(new Date(Date.parse(expiresAt) + 1));
    clockHeld = true;
    const inspected = record(await run(releaseArgs('inspect')));

    if (verifyInspection) expect(inspected.status).toBe('terminal_owner_release_inspected');
    writeFileSync(requestPath, json(inspected.request));
    expect(record(await run(releaseArgs('apply'))).status).toBe('terminal_owner_released');
    const released = f.store.readWorkSessionSnapshot(f.identity, 1);

    return { baselineYaml, released };
  };

  try {
    await scenario(f, release);
    completed = true;
  } finally {
    if (clockHeld) setSystemTime();
    f.close(completed);
  }
}

/** Release a cooperative write fixture through its supported A-side route. */
export function releaseCooperativeWrite(subject: ReturnType<typeof correctiveSettledFixture>) {
  const { f } = subject;
  const database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });
  const store = successorStore(database, f.workspace, f.root);
  const before = store.readWorkSessionSnapshot(subject.identity, 1);

  const workBefore = before.host.work!,
    lease = workBefore.lease!,
    claim = before.host.ledger!.claims.find((item) => item.ticket_id === lease.ticket_id)!;

  const engineSnapshot = readSessionEngineSnapshot({
    repositoryRoot: f.root,
    config: subject.config,
    selection: subject.selection,
    context: subject.context,
    workflowId: workBefore.binding.workflow_id,
    runId: subject.execution.engine_run_id,
    correctiveExecution: subject.execution,
    lifecycleRisk: workBefore.lifecycle.risk,
  });

  if (!engineSnapshot) throw new Error('Corrective engine is missing');

  const input: TerminalOwnerSuspensionInput = {
    store,
    identity: subject.identity,
    config: subject.config,
    kind: 'corrective_source_frontier',
    engineSnapshot,
    journal: { state: before.journal!.state, version: before.journal!.version, resume_status: 'ready_to_resume' },
    expectedWork: before.host.workVersion!,
    expectedLedger: before.host.ledgerVersion!,
    expectedMaintenanceGeneration: before.host.maintenanceGeneration!,
    nativeSessionHandle: 'fixture-thread',
    userRequestPointer: 'fixture:a2-cooperative-release',
    requestIntent: 'next_work',
    ownerTicketId: lease.ticket_id,
    ownerClaimId: claim.claim_id,
    ownerGeneration: lease.generation,
    documentationContext: {
      repository_root: f.root,
      repository_id: subject.identity.repository_id,
      project_id: subject.identity.project_ids[0]!,
      work_id: subject.identity.work_id,
    },
  };

  suspendTerminalOwnerWork(
    input,
    canonicalJsonDigest({ fixture: 'a2-cooperative-release', work: subject.identity.work_id }),
  );

  return { database, store };
}

export function checkSuccessorQueue(
  f: FailedTester,
  successorRequest: () => HistoricalCorrectiveSuccessorRequest,
  digest: string,
  ticketId: string,
) {
  let calls = 0;

  const stubStore = new HostStateStore(
    f.database,
    f.store.workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    f.root,
    undefined,
    undefined,
    undefined,
    false,
    {
      principal: 'vida-agent-historical-corrective-successor',
      verify: () => {
        calls++;

        return {
          schema: 'HistoricalCorrectiveSuccessorAuthorization/v1' as const,
          request_digest: digestOf('stub-request'),
          principal: 'vida-agent-historical-corrective-successor',
          transition_digest: digest,
        };
      },
    },
  );

  const { ledger, writer, writerClaim, waiter } = successorWaiter(f, ticketId);

  const queuedLedger = {
    ...ledger,
    revision: ledger.revision + 1,
    next_sequence: ledger.next_sequence + 2,
    tickets: [...ledger.tickets, writer, waiter],
    claims: [...ledger.claims, writerClaim],
  };

  const expectVerifierReached = (expectedCalls: number) =>
    expectRowsUnchanged(f.database, () => {
      expect(() => stubStore.commitHistoricalCorrectiveSuccessor(successorRequest())).toThrow(
        /trusted transition authorization differs/,
      );
      expect(calls).toBe(expectedCalls);
    });

  try {
    writeFixtureLedger(f.database, queuedLedger);
    const request = successorRequest();
    expectRowsUnchanged(f.database, () => {
      expect(() => stubStore.commitHistoricalCorrectiveSuccessor(request)).toThrow(
        'overlapping owner or FIFO waiter blocks lease reacquisition',
      );
      expect(calls).toBe(0);
    });

    const disjoint = { ...waiter, exclusive_resources: ['file:unrelated.ts'] };
    writeFixtureLedger(f.database, { ...queuedLedger, tickets: [...ledger.tickets, writer, disjoint] });
    expectVerifierReached(1);
  } finally {
    writeFixtureLedger(f.database, ledger);
  }

  expectVerifierReached(2);
}

function successorWaiter(f: FailedTester, ticketId: string) {
  const ledger = f.store.readHostStateSnapshot(f.identity).ledger;
  const ticket = ledger?.tickets.find((entry) => entry.ticket_id === ticketId);
  const claim = ledger?.claims.find((entry) => entry.ticket_id === ticketId && entry.status === 'released');

  const file = ledger?.claims
    .find(
      (entry) =>
        entry.work_id === f.identity.work_id && entry.resources.some((resource) => resource.startsWith('file:')),
    )
    ?.resources.find((resource) => resource.startsWith('file:'));

  if (!ledger || !ticket || !claim || !file) throw new Error('Missing released writer file');

  const writerClaim = {
    ...claim,
    ticket_id: 'prior-writer',
    claim_id: 'prior-writer-claim',
    resources: [...claim.resources, file],
  };

  const writer = {
    ...ticket,
    ticket_id: writerClaim.ticket_id,
    claim_ids: [writerClaim.claim_id],
    sequence: ledger.next_sequence,
    exclusive_resources: writerClaim.resources,
  };

  const alias = 'file:' + file.slice(5).toUpperCase();
  expect(alias).not.toBe(file);

  const waiter = {
    ...ticket,
    ticket_id: 'foreign-file-waiter',
    work_id: 'other-work',
    thread_id: 'other-thread',
    sequence: ledger.next_sequence + 1,
    status: 'queued' as const,
    expires_at: null,
    claim_ids: [],
    active_resources: [],
    blocked_resources: [],
    exclusive_resources: [alias],
  };

  return { ledger, writer, writerClaim, waiter };
}
