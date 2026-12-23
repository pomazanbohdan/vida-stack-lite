import { expect } from 'bun:test';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { structuredJsonValue, type CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { CoordinationLedger, HostStateStore } from '../../src/host-state.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { currentConfigHostFixture } from './host-state-config-fixture.ts';
import type { PayloadSqlRow } from './host-state-sql-readers.ts';
import {
  arrayAt,
  attemptRequest,
  commitHostState,
  fixture,
  firstOf,
  identity,
  includeExistingLedger,
  invokeUnknownFunction,
  next,
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  readPresentSnapshot,
  reconciliationBinding,
  recordAt,
  requiredValue,
  root,
  workspace,
  writerFixture,
  type TestJournal,
} from './host-state-test-shared.ts';
import { completedRecoveryJournal, type OwnerRecoveryContext } from './owner-recovery-fixture.ts';
import { hostStateRows, orderedGovernanceRows, sessionLedgerRows } from './session-ledger-readers.ts';
import { workStateRepairRow } from './task-source-binding-rows.ts';

type TestJournalState = TestJournal['state'];

function recoveryContext(store: HostStateStore, database: Database): OwnerRecoveryContext {
  return { database, identity, root, store, workspace };
}

export function runSuccessorAdmissionBaseline(store: HostStateStore, database: Database) {
  const active = commitHostState(currentConfigHostFixture('work', 'file:src/one.ts'));
  const attempt = store.claimWorkflowAttempt(attemptRequest(active));
  let first = readPresentSnapshot(store, identity);

  const retainedRequest: TestJournalState['items'][number]['request'] = {
    schema: 'VidaSessionRequest/v1',
    run_id: 'run-work',
    workflow_id: first.work.binding.workflow_id,
    wave_index: 0,
    action_id: '2'.repeat(64),
    assignment_index: 0,
    stage_id: 'readonly',
    role: 'research-synthesizer',
    config_digest: first.work.binding.config_digest,
    scope_digest: first.work.binding.work_source_revision,
    bindings_manifest_ref: '3'.repeat(64),
  };

  const issueId = randomUUID();
  const summary = 'Retained cooperative readonly Journal report.';

  const retainedObservation = parseSessionBridgeObservation({
    schema: 'VidaSessionObservation/v1',
    action_id: retainedRequest.action_id,
    issue_id: issueId,
    agent_id: 'fixture:readonly',
    tool_call_ref: 'fixture:absorption-readonly',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: [],
  });

  const journal: TestJournalState = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspace,
    work_id: 'work',
    attempt: 1,
    run_id: 'run-work',
    step_id: 'wave1',
    items: [
      { request: { ...retainedRequest, action_id: '4'.repeat(64), wave_index: 1 }, issue_id: null, observation: null },
    ],
    completed: [
      {
        step_id: 'wave0',
        items: [{ request: retainedRequest, issue_id: issueId, observation: retainedObservation }],
      },
    ],
  };

  database.exec(
    'CREATE TABLE IF NOT EXISTS agent_host_mastra_session_ledger (workspace_id TEXT,work_id TEXT,attempt INTEGER,revision INTEGER,payload TEXT,digest TEXT,PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  database
    .query<never, SQLQueryBindings[]>('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
    .run(workspace, 'work', 1, 1, canonicalJson(journal), canonicalJsonDigest(journal));
  const incoming = includeExistingLedger(fixture('successor', 'file:src/two.ts'), first.ledger);
  const { expectedWork: _omittedExpectedWork, ...incomingState } = incoming;

  let request: Parameters<HostStateStore['admitSuccessorWork']>[0] = {
    ...incomingState,
    expectedLedger: first.ledgerVersion,
    expectedMaintenanceGeneration: first.maintenanceGeneration,
    nativeSessionHandle: 'thread',
    requestPointer: 'user:second',
    predecessors: [
      {
        identity,
        expectedWork: first.workVersion,
        attempt: 1,
        expectedJournal: { revision: 1, digest: canonicalJsonDigest(journal) },
        requestPointer: 'user:first',
      },
    ],
    verifySuccessor() {},
    verifyCurrent(_work, current, pointer) {
      expect(pointer).toBe('user:first');
      expect(current).toEqual(journal);
    },
  };

  expect(() => store.admitSuccessorWork(request)).toThrow(
    'predecessor authority or active source effect prevents absorption',
  );
  expect(store.readHostStateSnapshot(identity)).toEqual(first);
  expect(store.readHostStateSnapshot({ ...identity, work_id: 'successor' }).work).toBeNull();
  store.completeWorkflowAttempt(attempt, { summary: 'Original retained implementation result.' });
  const completedPredecessor = readPresentSnapshot(store, identity);
  const gate = store.openReconciliationGate(reconciliationBinding(completedPredecessor));
  expect(gate.status).toBe('open');
  first = commitHostState(next(completedPredecessor));
  expect(store.readReconciliationGate()).toMatchObject({
    status: 'closed',
    binding: gate.binding,
    closed_work_version: first.workVersion,
    closed_ledger_version: first.ledgerVersion,
  });
  expect(store.readWorkSessionJournal(identity)?.state).toEqual(journal);
  request = {
    ...request,
    expectedLedger: first.ledgerVersion,
    nextLedger: { ...request.nextLedger, revision: first.ledger.revision + 1 },
    predecessors: request.predecessors.map((entry) => ({ ...entry, expectedWork: first.workVersion })),
  };
  const firstPredecessor = request.predecessors[0];

  if (!firstPredecessor) throw new Error('successor fixture predecessor missing');

  const bad = {
    ...request,
    predecessors: [{ ...firstPredecessor, expectedJournal: { revision: 2, digest: canonicalJsonDigest(journal) } }],
  };

  expect(() => invokeUnknownFunction(store.admitSuccessorWork.bind(store), undefined, [bad])).toThrow(/journal CAS/);
  expect(store.readHostStateSnapshot(identity)).toEqual(first);
  expect(store.readHostStateSnapshot({ ...identity, work_id: 'successor' }).work).toBeNull();

  return { first, journal, request };
}

export function admitSuccessorWithControlledLedgerFailure(
  store: HostStateStore,
  database: Database,
  stage: ReturnType<typeof runSuccessorAdmissionBaseline>,
  markRetainedFailure: () => void,
) {
  const { first, journal, request } = stage;

  database.exec(
    "CREATE TEMP TRIGGER fixture_successor_ledger_failure BEFORE UPDATE ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT, 'fixture successor ledger failure'); END",
  );
  let primaryFailure: { error: unknown } | undefined;

  try {
    expect(() => store.admitSuccessorWork(request)).toThrow('fixture successor ledger failure');
    expect(database.inTransaction).toBe(false);
    expect(store.readHostStateSnapshot(identity)).toEqual(first);
    expect(store.readHostStateSnapshot({ ...identity, work_id: 'successor' }).work).toBeNull();
    expect(store.readWorkSessionJournal(identity)?.state).toEqual(journal);
  } catch (error) {
    primaryFailure = { error };
    markRetainedFailure();
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          database.exec('DROP TRIGGER fixture_successor_ledger_failure');
        },
      ],
      primaryFailure,
    );
  }

  const admitted = presentSnapshot(store.admitSuccessorWork(request));
  const prior = presentSnapshot(store.readHostStateSnapshot(identity));
  const priorTransition = prior.work.request_transition;
  const admittedTransition = admitted.work.request_transition;

  if (!priorTransition || !admittedTransition) throw new Error('successor transition fixture is missing');
  expect(prior.work.lease).toBeNull();
  expect(prior.work.execution.status).toBe('suspended');
  expect(prior.work.lifecycle.phase).toBe(first.work.lifecycle.phase);
  expect(prior.work.artifacts).toEqual(first.work.artifacts);
  expect(first.work.execution.assignment_attempts).toHaveLength(1);
  expect(first.work.execution.assignment_attempts[0]?.status).toBe('completed');
  expect(prior.work.execution.assignment_attempts).toEqual(first.work.execution.assignment_attempts);
  expect(priorTransition.successor_work_id).toBe('successor');
  expect(admittedTransition.predecessor_work_ids).toEqual(['work']);
  const releasedClaim = admitted.ledger.claims.find((claim) => claim.work_id === 'work');

  if (!releasedClaim) throw new Error('released predecessor claim fixture is missing');
  expect(releasedClaim.status).toBe('released');

  return admitted;
}

export function verifySuccessorRetryAndJournal(
  store: HostStateStore,
  database: Database,
  stage: ReturnType<typeof runSuccessorAdmissionBaseline>,
  admitted: ReturnType<typeof admitSuccessorWithControlledLedgerFailure>,
) {
  const { journal, request } = stage;

  expect(store.admitSuccessorWork(request)).toEqual(admitted);
  expect(() =>
    store.admitSuccessorWork({
      ...request,
      nextWork: { ...request.nextWork, execution: { ...request.nextWork.execution, run_id: 'another-base-attempt' } },
    }),
  ).toThrow(/retry differs/);
  expect(store.readHostStateSnapshot({ ...identity, work_id: 'successor' })).toEqual(admitted);
  expect(() => store.admitSuccessorWork({ ...request, requestPointer: 'user:changed' })).toThrow(/retry differs/);
  // SAFETY: the ledger payload is the canonical fixture journal written by the producer.
  const expectedLedger = structuredJsonValue(journal) as Record<string, CanonicalJsonValue>;
  expect(
    parseJsonRecord(
      database
        .query<PayloadSqlRow, [string]>('SELECT payload FROM agent_host_mastra_session_ledger WHERE work_id=?')
        .get('work')?.payload ?? '',
    ),
  ).toEqual(expectedLedger);
}

export async function prepareBundledRepairPlan(store: HostStateStore, database: Database) {
  const { seed, source } = await writerFixture();
  const original = commitHostState(seed);

  const journal = completedRecoveryJournal(
    recoveryContext(store, database),
    'work',
    requiredValue(original.work.execution.run_id, 'repair run'),
    source,
  );

  const retained = readFixtureHostRows(database);
  const inspection = store.repairRequestTransitionFields({ mode: 'inspect', operationId: 'fixture-repair' });
  expect(inspection.changed_work).toHaveLength(1);
  expect(store.readHostStateSnapshot(identity)).toEqual(original);

  const plan = store.repairRequestTransitionFields({
    mode: 'plan',
    operationId: 'fixture-repair',
    actor: 'fixture-owner',
  });

  expect(plan.status).toBe('planned');
  expect(plan.bindings).toEqual({
    ledger_version: original.ledgerVersion,
    journals: [{ work_id: 'work', attempt: journal.state.attempt, version: journal.version }],
  });
  expect(store.readHostStateSnapshot(identity)).toEqual(original);

  return { journal, original, retained };
}

export function runCancelledRepairRestoreProbe(
  store: HostStateStore,
  database: Database,
  stage: Awaited<ReturnType<typeof prepareBundledRepairPlan>>,
) {
  const { original, retained } = stage;

  const cancelledRequest = { operationId: 'fixture-repair-cancel' };

  const cancelledPlan = store.repairRequestTransitionFields({
    ...cancelledRequest,
    mode: 'plan',
    actor: 'fixture-owner',
  });

  expect(cancelledPlan.status).toBe('planned');
  expect(readFixtureHostRows(database)).toEqual(retained);
  const cancelled = store.repairRequestTransitionFields({ ...cancelledRequest, mode: 'restore' });
  expect(cancelled.status).toBe('restored');
  expect(readFixtureHostRows(database)).toEqual(retained);
  expect(store.readHostStateSnapshot(identity)).toEqual(original);
  expect(store.repairRequestTransitionFields({ ...cancelledRequest, mode: 'restore' })).toEqual(cancelled);
  expect(readFixtureHostRows(database)).toEqual(retained);

  const cancelledRow = requiredValue(
    workStateRepairRow(database, store.workspaceId, cancelledRequest.operationId),
    'cancelled repair persisted postimage',
  );

  const changedRestore = parseJsonRecord(cancelledRow.payload);
  const changedWork = firstOf(arrayAt(changedRestore, 'restored'), 'restored Work beforeimage');

  if (!isPlainRecord(changedWork)) throw new Error('Restored Work is not a record.');
  changedWork.revision = original.work.revision + 1;

  const changedRestorePayload = canonicalJson(changedRestore),
    changedRestoreDigest = canonicalJsonDigest(changedRestore);

  const updateCancelled = database.query(
    'UPDATE agent_host_work_state_repair SET payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND payload=? AND digest=?',
  );

  let restoreProbeFailure: { error: unknown } | undefined;
  let restoreProbeInstalled = false;

  try {
    restoreProbeInstalled =
      updateCancelled.run(
        changedRestorePayload,
        changedRestoreDigest,
        store.workspaceId,
        cancelledRequest.operationId,
        cancelledRow.payload,
        cancelledRow.digest,
      ).changes === 1;
    expect(restoreProbeInstalled).toBe(true);
    expect(() => store.repairRequestTransitionFields({ ...cancelledRequest, mode: 'restore' })).toThrow(
      'repair restored list differs from its frozen changes',
    );
    expect(database.inTransaction).toBe(false);
    expect(readFixtureHostRows(database)).toEqual(retained);
  } catch (error) {
    restoreProbeFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (restoreProbeInstalled)
            expect(
              updateCancelled.run(
                cancelledRow.payload,
                cancelledRow.digest,
                store.workspaceId,
                cancelledRequest.operationId,
                changedRestorePayload,
                changedRestoreDigest,
              ).changes,
            ).toBe(1);
        },
      ],
      restoreProbeFailure,
    );
  }

  expect(store.repairRequestTransitionFields({ ...cancelledRequest, mode: 'restore' })).toEqual(cancelled);
}

export function runBundledRepairConcurrentApply(
  store: HostStateStore,
  database: Database,
  stage: Awaited<ReturnType<typeof prepareBundledRepairPlan>>,
) {
  const { journal, original, retained } = stage;

  const plannedRows = database.query<PayloadSqlRow, []>('SELECT * FROM agent_host_work_state_repair').all();
  expect(
    database
      .query('UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE work_id=? AND attempt=?')
      .run('work', journal.state.attempt).changes,
  ).toBe(1);
  const concurrentJournal = retained.journal.map((row) => ({ ...row, revision: row.revision + 1 }));
  expect(() => store.repairRequestTransitionFields({ mode: 'apply', operationId: 'fixture-repair' })).toThrow(
    'repair dependency CAS conflict',
  );
  expect(readFixtureHostRows(database)).toEqual({ host: retained.host, journal: concurrentJournal });
  expect(database.query<PayloadSqlRow, []>('SELECT * FROM agent_host_work_state_repair').all()).toEqual(plannedRows);
  const request = { operationId: 'fixture-repair-current' };
  const currentPlan = store.repairRequestTransitionFields({ ...request, mode: 'plan', actor: 'fixture-owner' });
  expect(currentPlan.bindings).toEqual({
    ledger_version: original.ledgerVersion,
    journals: [
      {
        work_id: 'work',
        attempt: journal.state.attempt,
        version: { ...journal.version, revision: journal.version.revision + 1 },
      },
    ],
  });
  const applied = store.repairRequestTransitionFields({ ...request, mode: 'apply' });
  expect(applied.status).toBe('applied');
  const saved = readPresentSnapshot(store, identity);
  expect(saved.work.request_transition).toBeNull();
  expect(saved.work.artifacts).toEqual(original.work.artifacts);
  expect(saved.work.execution).toEqual(original.work.execution);
  expect(saved.ledgerVersion).toEqual(original.ledgerVersion);
  expect(store.readWorkSessionJournal(identity)?.state).toEqual(journal.state);
  expect(readFixtureHostRows(database).journal).toEqual(concurrentJournal);
  expect(store.repairRequestTransitionFields({ ...request, mode: 'resume' })).toEqual(applied);
  const restored = store.repairRequestTransitionFields({ ...request, mode: 'restore' });
  expect(restored.status).toBe('restored');
  const after = readPresentSnapshot(store, identity);
  expect(Object.hasOwn(after.work, 'request_transition')).toBe(false);
  expect(after.work.revision).toBe(saved.work.revision + 1);
  expect(after.work.lifecycle.revision).toBe(saved.work.lifecycle.revision + 1);
  expect(after.work).toEqual({
    ...original.work,
    revision: after.work.revision,
    lifecycle: { ...original.work.lifecycle, revision: after.work.lifecycle.revision },
  });
  expect(after.work.lifecycle.phase).toBe(original.work.lifecycle.phase);
  expect(after.work.lifecycle.assurance).toEqual(original.work.lifecycle.assurance);
  expect(after.ledger).toEqual(original.ledger);
  expect(store.readWorkSessionJournal(identity)?.state).toEqual(journal.state);
  expect(readFixtureHostRows(database).journal).toEqual(concurrentJournal);
  expect(store.repairRequestTransitionFields({ ...request, mode: 'restore' })).toEqual(restored);
}

export async function runTerminalCorrectionRepair(
  store: HostStateStore,
  database: Database,
  mode: 'applied' | 'planned',
) {
  const { seed, source } = await writerFixture();
  commitHostState(seed);
  const started = store.claimWorkflowAttempt(attemptRequest());
  const completed = store.completeWorkflowAttempt(started, { terminal: 'observed Host fixture result' });
  const terminal = readPresentSnapshot(store, identity);

  const journal = completedRecoveryJournal(
    recoveryContext(store, database),
    'work',
    requiredValue(terminal.work.execution.run_id, 'terminal repair run'),
    source,
  );

  const raw = parseJsonRecord(canonicalJson(terminal.work));
  const execution = recordAt(raw, 'execution');
  const attempts = arrayAt(execution, 'assignment_attempts');
  const attempt = firstOf(attempts, 'terminal repair attempt');

  if (!isPlainRecord(attempt)) throw new Error('Terminal repair attempt is not a record.');
  expect(Reflect.deleteProperty(attempt, 'correction_generation')).toBe(true);
  expect(Reflect.deleteProperty(attempt, 'correction_authorization')).toBe(true);
  raw.lease = null;
  execution.status = 'suspended';

  const releasedLedger: CoordinationLedger = {
    ...terminal.ledger,
    claims: terminal.ledger.claims.map((claim) => ({ ...claim, status: 'released' })),
    tickets: terminal.ledger.tickets.map((ticket) => ({
      ...ticket,
      status: 'released',
      active_resources: [],
      blocked_resources: [],
      expires_at: null,
    })),
  };

  database
    .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
    .run(canonicalJson(raw), canonicalJsonDigest(raw));
  database
    .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
    .run(canonicalJson(releasedLedger), canonicalJsonDigest(releasedLedger));
  const retained = hostStateRows(database);

  const retainedJournal = sessionLedgerRows(database);

  expect(() => store.readHostStateSnapshot(identity)).toThrow('work record must match current WorkState/v1');
  const request = { operationId: 'terminal-generation-repair' };
  const inspected = store.repairCorrectionGeneration({ ...request, mode: 'inspect' });
  expect(inspected.changed_work).toHaveLength(1);
  expect(inspected.changed_journals).toBe(0);
  expect(hostStateRows(database)).toEqual(retained);
  expect(sessionLedgerRows(database)).toEqual(retainedJournal);

  const planned = store.repairCorrectionGeneration({
    ...request,
    mode: 'plan',
    actor: 'fixture:terminal-repair-owner',
  });

  expect(planned.status).toBe('planned');

  const plannedGovernance = orderedGovernanceRows(database);

  expect(
    store.repairCorrectionGeneration({ ...request, mode: 'plan', actor: 'fixture:terminal-repair-owner' }),
  ).toEqual(planned);
  expect(() =>
    store.repairCorrectionGeneration({ ...request, mode: 'plan', actor: 'fixture:foreign-repair-owner' }),
  ).toThrow('repair attribution differs');
  expect(orderedGovernanceRows(database)).toEqual(plannedGovernance);
  expect(hostStateRows(database)).toEqual(retained);
  expect(sessionLedgerRows(database)).toEqual(retainedJournal);

  if (mode === 'applied') {
    const applied = store.repairCorrectionGeneration({ ...request, mode: 'apply' });
    expect(applied.status).toBe('applied');
    const repaired = readPresentSnapshot(store, identity);
    expect(repaired.work.execution.assignment_attempts).toEqual([completed.attempt]);
    expect(repaired.work.execution.status).toBe('suspended');
    expect(repaired.work.lease).toBeNull();
    expect(repaired.ledger).toEqual(releasedLedger);
    expect(store.readWorkSessionJournal(identity)?.state).toEqual(journal.state);
    expect(store.repairCorrectionGeneration({ ...request, mode: 'resume' })).toEqual(applied);
  }

  const restored = store.repairCorrectionGeneration({ ...request, mode: 'restore' });
  expect(restored.status).toBe('restored');
  const after = readPresentSnapshot(store, identity);
  expect(after.work.execution).toEqual({ ...terminal.work.execution, status: 'suspended' });
  expect(after.work.lease).toBeNull();
  const revisionAdvance = mode === 'applied' ? 2 : 1;
  expect(after.work.revision).toBe(terminal.work.revision + revisionAdvance);
  expect(after.work.lifecycle.revision).toBe(terminal.work.lifecycle.revision + revisionAdvance);
  expect(after.ledger).toEqual(releasedLedger);
  expect(store.readWorkSessionJournal(identity)?.state).toEqual(journal.state);
  expect(sessionLedgerRows(database)).toEqual(retainedJournal);
  expect(store.repairCorrectionGeneration({ ...request, mode: 'restore' })).toEqual(restored);
}
