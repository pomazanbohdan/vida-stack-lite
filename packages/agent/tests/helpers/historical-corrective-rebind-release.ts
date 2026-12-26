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
import { json, record, successorStore } from './historical-corrective-rebind-support.ts';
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
