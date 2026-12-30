import { isUnknownFunction } from './helpers/untrusted-call.ts';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { test, expect, spyOn } from 'bun:test';
import { readdirSync } from 'node:fs';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { openHostStateDatabase } from '../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.ts';
import { type MastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { MastraSessionBridge } from '../src/orchestration/mastra-session-bridge.ts';
import { retireInterruptedSourceOwnerForSession } from '../src/runtime-kernel.ts';
import type { InterruptedSourceRetirementRequest, HostStateSnapshot } from '../src/host-state.ts';
import type { SessionBridgeObservation } from '../src/orchestration/mastra-session-bridge-contract.ts';
import { requireValue } from './helpers/interrupted-source-retirement-records.ts';
import { traceFixturePhases } from './helpers/interrupted-source-retirement-admission.ts';
import { prepareFixture, closeTestFixture } from './helpers/interrupted-source-retirement-fixture.ts';
import {
  type Issued,
  type Resources,
  withFixture,
  withIssued,
  verifyPackageRecovery,
} from './helpers/interrupted-source-retirement-cases.ts';
import { verifyProtectedAbort, verifyProtectedCommit } from './helpers/interrupted-source-retirement-protected.ts';
import { verifyRepair } from './helpers/interrupted-source-retirement-repair.ts';
import { withReleasedTicketHistory, writeFixtureLedger } from './helpers/ledger-rollover-fixture.ts';
import { verifyAuthority } from './helpers/interrupted-source-retirement-authority.ts';

function retirementRequest(f: Issued, before: HostStateSnapshot) {
  const journal = f.readJournal('stopped', 1),
    item = requireValue(journal.state.items[0], 'retirement action'),
    request: InterruptedSourceRetirementRequest = {
      identity: f.identity,
      attempt: 1,
      actionId: item.request.action_id,
      issueId: requireValue(item.issue_id, 'retirement issue ID'),
      expectedWork: requireValue(before.workVersion, 'work version'),
      expectedLedger: requireValue(before.ledgerVersion, 'ledger version'),
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: before.maintenanceGeneration,
      authorization: requireValue(f.reservation.authorization, 'attempt authorization'),
      operatorHandle: f.input.nativeSessionHandle,
      decisionPointer: 'synthetic:approved-interrupted-source-retirement',
      evidence: {
        schema: 'InterruptedSourceRetirementEvidence/v1',
        source_thread_id: 'synthetic-interrupted-child',
        source_thread_status: 'interrupted',
        read_thread_ref: 'synthetic:read-thread:interrupted',
        list_agents_ref: 'synthetic:list-agents:no-source-writers',
        active_source_writer_ids: [],
      },
    };

  return { journal, item, request };
}

async function verifyFifo(f: Issued, resources: Resources) {
  await expectRejection(
    f.laterWriter('fifo-contender', 'AGENT.sidecar.md', { ownershipOnly: true }),
    'source writer ownership is queued behind an earlier exclusive resource',
  );

  const before = f.store.readHostStateSnapshot(f.identity),
    beforeLedger = requireValue(before.ledger, 'Host ledger'),
    beforeWork = requireValue(before.work, 'Host work'),
    beforeLease = requireValue(beforeWork.lease, 'owner lease'),
    owner = requireValue(
      beforeLedger.tickets.find((ticket) => ticket.ticket_id === beforeLease.ticket_id),
      'owner ticket',
    ),
    contender = requireValue(
      beforeLedger.tickets.find((ticket) => ticket.work_id === 'fifo-contender' && ticket.status === 'queued'),
      'queued contender',
    );

  const { journal, request } = retirementRequest(f, before);
  expect(owner.status).toBe('active');
  expect(contender.sequence).toBeGreaterThan(owner.sequence);
  expect(contender.active_resources).toEqual([]);
  expect(contender.blocked_resources).toContain('file:AGENT.sidecar.md');
  expect(() =>
    f.store.retireInterruptedSourceOwner({ ...request, evidence: { ...request.evidence, read_thread_ref: '' } }),
  ).toThrow('evidence');

  const runningEvidence = {
    ...request,
    evidence: { ...request.evidence, source_thread_status: 'running' },
  };

  const retireInterruptedSourceOwner: unknown = f.store.retireInterruptedSourceOwner.bind(f.store);

  if (!isUnknownFunction(retireInterruptedSourceOwner))
    throw new Error('Interrupted source retirement method is unavailable');

  expect(() => {
    void retireInterruptedSourceOwner.call(f.store, runningEvidence);
  }).toThrow('evidence');
  const { authorization: _authorization, operatorHandle: _operatorHandle, ...missingRetirementAuthority } = request;
  const missingAuthorityInput = missingRetirementAuthority;
  expect(() => {
    void retireInterruptedSourceOwner.call(f.store, missingAuthorityInput);
  }).toThrow('request invalid');
  expect(() =>
    f.store.retireInterruptedSourceOwner({
      ...request,
      operatorHandle: 'foreign-owner-thread',
    }),
  ).toThrow('owner attribution');
  expect(() =>
    f.store.retireInterruptedSourceOwner({
      ...request,
      evidence: { ...request.evidence, active_source_writer_ids: ['competing-writer'] },
    }),
  ).toThrow('evidence');
  expect(() => f.store.retireInterruptedSourceOwner({ ...request, issueId: 'stale-issue' })).toThrow('issue');

  const staleAuthorization = {
    ...request.authorization,
    receipt: {
      ...request.authorization.receipt,
      attempt: {
        ...request.authorization.receipt.attempt,
        lease: {
          ...request.authorization.receipt.attempt.lease,
          generation: request.authorization.receipt.attempt.lease.generation + 1,
        },
      },
    },
  };

  expect(() => f.store.retireInterruptedSourceOwner({ ...request, authorization: staleAuthorization })).toThrow(
    'lease',
  );
  expect(() =>
    f.store.retireInterruptedSourceOwner({
      ...request,
      expectedLedger: { ...request.expectedLedger, digest: 'f'.repeat(64) },
    }),
  ).toThrow('compare-and-swap');
  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  expect(requireValue(f.store.readWorkSessionJournal(f.identity), 'retirement journal').version).toEqual(
    journal.version,
  );
  resources.database = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);
  const db = resources.database;
  db.exec(
    "CREATE TRIGGER fail_retirement_ledger BEFORE UPDATE ON agent_host_state WHEN OLD.kind='ledger' BEGIN SELECT RAISE(ABORT, 'synthetic retirement fault'); END;",
  );

  try {
    expect(() => f.store.retireInterruptedSourceOwner(request)).toThrow('synthetic retirement fault');
  } finally {
    try {
      db.exec('DROP TRIGGER fail_retirement_ledger');
    } finally {
      closeWorkspaceDatabaseWithAdmission(db);
      resources.database = undefined;
    }
  }

  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  expect(requireValue(f.store.readWorkSessionJournal(f.identity), 'retirement journal').version).toEqual(
    journal.version,
  );
}

test.each([
  ['timely', false],
  ['expired', true],
] as const)('completed %s fixture distinguishes retained custody from late completion', async (_label, expired) => {
  const deadline = performance.now() + (expired ? -1 : 5000);
  const owner = { close: () => Promise.resolve(false) };
  const close = spyOn(owner, 'close');
  const completion = closeTestFixture(owner, { deadline, completed: true, bodyFailed: false });

  if (expired) await expectRejection(completion, /Interrupted Source case fixture cleanup failed/);
  else expect(await completion).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledWith({ removeRoot: true, deadline });
});

test('expired fixture setup rejects before opening resources', async () => {
  await expectRejection(prepareFixture({ deadline: performance.now() - 1 }), /case deadline expired/);
  await expectRejection(prepareFixture({ deadline: Number.NaN }), /invalid case deadline/);
});

test.each([
  ['successful close', false],
  ['failed close', true],
] as const)('setup failure preserves its primary cause with %s', async (_label, failClose) => {
  const setupError = new Error('controlled bridge-open failure');
  const closeError = new Error('controlled setup ledger-close failure');
  const closed: MastraSessionLedger[] = [];
  const restoreCloseSpies: (() => void)[] = [];

  const openSpy = spyOn(MastraSessionBridge, 'open').mockImplementation((options) => {
    const closeLedger = options.ledger.close.bind(options.ledger);

    const closeSpy = spyOn(options.ledger, 'close').mockImplementation(() => {
      closed.push(options.ledger);
      closeLedger();

      if (failClose) throw closeError;
    });

    restoreCloseSpies.push(() => closeSpy.mockRestore());

    return Promise.reject(setupError);
  });

  try {
    const error = await rejectionReason(prepareFixture({ deadline: performance.now() + 5000 }));
    expect(openSpy).toHaveBeenCalledTimes(1);
    const options = requireValue(openSpy.mock.calls[0]?.[0], 'observed bridge-open options');
    expect(closed).toHaveLength(1);
    expect(closed[0]).toBe(options.ledger);
    expect(readdirSync(options.repositoryRoot)).toContain('agent-runtime.config.v1.yaml');

    if (failClose) {
      if (!(error instanceof AggregateError)) throw new Error('Setup and cleanup causes were not aggregated');
      expect(error.errors).toHaveLength(2);
      expect(error.errors[0]).toBe(setupError);
      const cleanupError: unknown = error.errors[1];

      if (!(cleanupError instanceof AggregateError)) throw new Error('Ledger close cause was not preserved');
      expect(cleanupError.errors).toHaveLength(1);
      expect(cleanupError.errors[0]).toBe(closeError);
    } else expect(error).toBe(setupError);
  } finally {
    openSpy.mockRestore();

    for (const restore of restoreCloseSpies) restore();
  }
});

test('protected public issue aborts an unentered attempt and fences stale authorization replay', async () => {
  const deadline = performance.now() + 30000;
  const failure = new Error('controlled protected entry failure before effect');

  const f = await prepareFixture({
    deadline,
    issueWriter: false,
    tracePhases: traceFixturePhases,
    inProcessPreparation: true,
  });

  await withFixture(deadline, f, (prepared, resources) => verifyProtectedAbort(prepared, resources, failure));
}, 30000);

test('admitted protected session commits an observed result and its approval exactly once', async () => {
  await withIssued(verifyProtectedCommit, 30000, true);
}, 30000);

test('interrupted Source retirement keeps the provider outcome unknown and fences stale completion', async () => {
  await withIssued(async (f, resources) => {
    const original = requireValue(f.store.readHostStateSnapshot(f.identity).ledger, 'owner ledger');
    const history = withReleasedTicketHistory(original);
    resources.database = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);
    writeFixtureLedger(resources.database, history);
    expect(() => canonicalJsonDigest(history)).toThrow(/node budget/);

    const before = f.store.readHostStateSnapshot(f.identity),
      beforeWork = requireValue(before.work, 'retirement work'),
      beforeLease = requireValue(beforeWork.lease, 'retirement lease');

    const { journal, item, request } = retirementRequest(f, before);
    const realNow = Date.now;
    Date.now = () => realNow() + 3 * 60 * 60 * 1000;
    let retired: Awaited<ReturnType<typeof retireInterruptedSourceOwnerForSession>>;

    try {
      retired = await retireInterruptedSourceOwnerForSession(
        requireValue(f.executionCapability, 'execution capability'),
        request,
      );
    } finally {
      Date.now = realNow;
    }

    const retiredWork = requireValue(retired.snapshot.work, 'retired work'),
      retiredLedger = requireValue(retired.snapshot.ledger, 'retired ledger');

    expect(retiredWork.execution.status).toBe('suspended');
    expect(retiredLedger.tickets.slice(-512)).toEqual(history.tickets.slice(-512));
    expect(retiredWork.lease).toBeNull();
    expect(retired.attempt_receipt.attempt.status).toBe('uncertain');
    expect(retired.attempt_receipt.attempt.result).toBeNull();
    expect(retired.attempt_receipt.attempt.result_digest).toBeNull();
    expect(
      requireValue(
        retiredLedger.tickets.find((ticket) => ticket.ticket_id === beforeLease.ticket_id),
        'retired ticket',
      ).status,
    ).toBe('released');
    expect(requireValue(f.store.readWorkSessionJournal(f.identity), 'retired journal').version).toEqual(
      journal.version,
    );
    expect(
      (
        await retireInterruptedSourceOwnerForSession(
          requireValue(f.executionCapability, 'execution capability'),
          request,
        )
      ).snapshot,
    ).toEqual(retired.snapshot);

    await f.laterWriter('later-overlap', 'AGENT.sidecar.md', { ownershipOnly: true });
    await expectRejection(
      retireInterruptedSourceOwnerForSession(requireValue(f.executionCapability, 'execution capability'), request),
      'another active Source owner overlaps',
    );

    const complete: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: requireValue(item.issue_id, 'retirement issue ID'),
      host_attempt_id: requireValue(f.reservation.receipt.attempt.attempt_id, 'host attempt ID'),
      agent_id: 'synthetic-late-source-owner',
      tool_call_ref: 'synthetic:late-source-result',
      status: 'reported_complete',
      summary: 'Late success must remain fenced',
      output_digest: canonicalJsonDigest('Late success must remain fenced'),
      changed_paths: [],
      evidence_refs: ['synthetic:late-result'],
    };

    expect(() => f.ledger.report('stopped', 1, journal.version, complete, f.source)).toThrow(
      'Mastra source observation has no matching current host outcome',
    );
  });
}, 60000);

test('public owner retirement restarts after lease expiry and package drift without an execution capability', async () => {
  await verifyPackageRecovery();
}, 60000);

test('interrupted Source retirement preserves FIFO state across invalid evidence and failed release', async () => {
  await withIssued(verifyFifo);
}, 60000);

test('correction defaults repair preserves an issued unknown Source attempt and supports public retirement', async () => {
  await withIssued(verifyRepair);
}, 60000);

test('interrupted correction defaults repair rejects partial authority and mismatched approval receipt copies', async () => {
  await withIssued(verifyAuthority);
}, 60000);
