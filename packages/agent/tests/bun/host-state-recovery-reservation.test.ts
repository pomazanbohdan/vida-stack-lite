import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { validateHostOperationReservation } from '../../src/governance/edictum-boundary.ts';
import { HostStateStore } from '../../src/host-state.ts';
import {
  clone,
  commitHostState,
  fixture,
  firstTicket,
  identity,
  readFixtureHostRows,
  registerHostStateFixtureHooks,
  root,
  withFixtureCleanup,
  workspace,
  type GovernanceSqlRow,
} from '../helpers/host-state-test-shared.ts';
import {
  fixtureSourceScope,
  persistJournalFixture,
  quiescentJournal,
  type OwnerRecoveryContext,
} from '../helpers/owner-recovery-fixture.ts';
import { orderedGovernanceRows } from '../helpers/session-ledger-readers.ts';
import { hasUnresolvedFixtureOperations } from '../helpers/unresolved-governance-fixture.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

registerHostStateFixtureHooks({
  getStore: () => store,
  setStore: (value) => {
    store = value;
  },
  getDatabase: () => database,
  setDatabase: (value) => {
    database = value;
  },
  getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
  setPreserveHostFixtureRoot: (value) => {
    preserveHostFixtureRoot = value;
  },
});

const ownerRecoveryContext: OwnerRecoveryContext = {
  get store() {
    return store;
  },
  get identity() {
    return identity;
  },
  get root() {
    return root;
  },
  get database() {
    return database;
  },
  get workspace() {
    return workspace;
  },
};

function recoveryReviewPrefix() {
  const source = fixtureSourceScope(ownerRecoveryContext);
  const seed = fixture();
  seed.nextWork.binding.work_source_revision = source.digest;
  seed.nextWork.lifecycle.source_revision = source.digest;
  firstTicket(seed.nextLedger).source_revision = source.digest;
  const initial = commitHostState(seed);
  const journal = quiescentJournal(ownerRecoveryContext);
  journal.state.source_scope = clone(source);
  persistJournalFixture(ownerRecoveryContext, journal);
  const guarded = new HostStateStore(database, workspace, undefined, undefined, undefined, undefined, root);

  return { guarded, initial, journal, source };
}

function recoveryReviewBinding(stage: ReturnType<typeof recoveryReviewPrefix>) {
  const { initial, journal, source } = stage;

  const binding: Parameters<HostStateStore['openRecoveryReview']>[0] = {
    identity,
    attempt: 1,
    callerSession: 'fixture:review-caller',
    controllerId: 'fixture:review-controller',
    userInstructionRef: 'fixture:human-review-intent',
    historicalOwner: 'thread',
    expectedWork: initial.workVersion,
    expectedLedger: initial.ledgerVersion,
    expectedJournal: journal.version,
    maintenanceGeneration: initial.maintenanceGeneration,
    source,
    context: { kind: 'local-consistency-unit-fixture' },
  };

  return binding;
}

function recoveryReviewHarness() {
  const rows = readFixtureHostRows(database);
  const governance = () => orderedGovernanceRows(database);
  const state = { rejectContext: false, verifierCalls: 0 };

  const verifyContext = () => {
    state.verifierCalls++;

    if (state.rejectContext) throw new Error('controlled current review context changed');
  };

  const unchanged = <T>(action: () => T, message: string, expectedGovernance = governance()) => {
    expect(action).toThrow(message);
    expect(readFixtureHostRows(database)).toEqual(rows);
    expect(governance()).toEqual(expectedGovernance);
  };

  return { governance, rows, state, unchanged, verifyContext };
}

function runRecoveryOpenDenials(
  stage: ReturnType<typeof recoveryReviewPrefix>,
  binding: ReturnType<typeof recoveryReviewBinding>,
  harness: ReturnType<typeof recoveryReviewHarness>,
) {
  const { guarded, source } = stage;
  const { state, unchanged, verifyContext } = harness;

  for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal'] as const)
    unchanged(
      () =>
        guarded.openRecoveryReview(
          { ...binding, [key]: { ...binding[key], revision: binding[key].revision + 1 } },
          verifyContext,
        ),
      'state compare-and-swap conflict',
    );
  unchanged(
    () =>
      guarded.openRecoveryReview(
        { ...binding, maintenanceGeneration: binding.maintenanceGeneration + 1 },
        verifyContext,
      ),
    'maintenance generation is stale or missing',
  );

  for (const patch of [
    { attempt: 0 },
    { callerSession: '' },
    { controllerId: 'x'.repeat(513) },
    { userInstructionRef: ' ' },
    { historicalOwner: '' },
  ])
    unchanged(
      () => guarded.openRecoveryReview({ ...binding, ...patch }, verifyContext),
      'recovery caller/intent/owner binding missing',
    );
  unchanged(
    () => guarded.openRecoveryReview({ ...binding, historicalOwner: 'foreign' }, verifyContext),
    'recovery historical owner differs',
  );
  unchanged(
    () => guarded.openRecoveryReview({ ...binding, attempt: 2 }, verifyContext),
    'recovery original journal missing',
  );
  unchanged(
    () => guarded.openRecoveryReview({ ...binding, source: { ...source, entries: [] } }, verifyContext),
    'recovery source scope changed',
  );
  expect(state.verifierCalls).toBe(0);
  unchanged(() => store.openRecoveryReview(binding, verifyContext), 'recovery original context unavailable');
  unchanged(
    () => database.transaction(() => guarded.openRecoveryReview(binding, verifyContext)).deferred(),
    'nested recovery transaction forbidden',
  );
  unchanged(() => guarded.openRecoveryReview(binding, () => true), 'recovery context check invalid');
  unchanged(
    () => guarded.openRecoveryReview(binding, verifyContext, 'resume'),
    'recovery reservation exists or resume body is missing',
  );
  state.rejectContext = true;
  unchanged(() => guarded.openRecoveryReview(binding, verifyContext), 'controlled current review context changed');
  state.rejectContext = false;
}

function openRecoveryReviewHandle(
  stage: ReturnType<typeof recoveryReviewPrefix>,
  binding: ReturnType<typeof recoveryReviewBinding>,
  harness: ReturnType<typeof recoveryReviewHarness>,
) {
  const { guarded } = stage;
  const { rows, unchanged, verifyContext } = harness;

  const handle = guarded.openRecoveryReview(binding, verifyContext);
  expect(Object.isFrozen(handle)).toBe(true);
  expect(Object.isFrozen(handle.operation)).toBe(true);
  expect(handle.operation.status).toBe('reserved');
  expect(guarded.inspectRecoveryReview(handle)).toEqual(handle.operation);
  expect(readFixtureHostRows(database)).toEqual(rows);
  unchanged(
    () => guarded.openRecoveryReview(binding, verifyContext),
    'recovery reservation exists or resume body is missing',
  );
  unchanged(
    () => guarded.openRecoveryReview({ ...binding, context: { kind: 'foreign' } }, verifyContext, 'resume'),
    'recovery retained request differs',
  );
  const resumed = guarded.openRecoveryReview(binding, verifyContext, 'resume');
  expect(resumed.operation).toEqual(handle.operation);
  unchanged(() => guarded.beginRecoveryReview({ ...handle }), 'recovery handle is foreign');

  return { handle, resumed };
}

function recoveryObservation(
  handle: ReturnType<typeof openRecoveryReviewHandle>['handle'],
  binding: ReturnType<typeof recoveryReviewBinding>,
) {
  return {
    action_id: handle.operation.operation_key,
    caller_session: binding.callerSession,
    controller_id: binding.controllerId,
    status: 'PASS',
    observation: {
      agent_id: 'fixture:reviewer',
      tool_call_ref: 'fixture:cooperative-review',
      result: { reviewed: true },
    },
  };
}

async function runRecoveryBeginPrechecks(
  stage: ReturnType<typeof recoveryReviewPrefix>,
  harness: ReturnType<typeof recoveryReviewHarness>,
  handle: ReturnType<typeof openRecoveryReviewHandle>['handle'],
  resumed: ReturnType<typeof openRecoveryReviewHandle>['resumed'],
  observation: ReturnType<typeof recoveryObservation>,
) {
  const { guarded } = stage;
  const { state, unchanged } = harness;

  unchanged(
    () => guarded.completeRecoveryReview(handle, observation),
    'recovery action already possible or terminal; reissue forbidden',
  );
  const sourcePath = path.join(root, 'src/task.ts');
  const originalBytes = readFileSync(sourcePath);
  await withFixtureCleanup(async () => {
    writeFileSync(sourcePath, 'changed current review Source\n');
    unchanged(() => guarded.beginRecoveryReview(handle), 'recovery source scope changed');
  }, [
    () => {
      writeFileSync(sourcePath, originalBytes);
    },
  ]);

  state.rejectContext = true;
  unchanged(() => guarded.beginRecoveryReview(handle), 'controlled current review context changed');
  state.rejectContext = false;
  const begun = guarded.beginRecoveryReview(resumed);
  expect(begun).toEqual({ ...handle.operation, status: 'commit_unknown', terminal_revision: 2 });
  expect(guarded.inspectRecoveryReview(handle)).toEqual(begun);
  unchanged(
    () => guarded.beginRecoveryReview(handle),
    'recovery action already possible or terminal; reissue forbidden',
  );
  unchanged(
    () => database.transaction(() => guarded.completeRecoveryReview(handle, observation)).deferred(),
    'nested recovery transaction forbidden',
  );

  return begun;
}

function runRecoveryCompletion(
  stage: ReturnType<typeof recoveryReviewPrefix>,
  binding: ReturnType<typeof recoveryReviewBinding>,
  harness: ReturnType<typeof recoveryReviewHarness>,
  handle: ReturnType<typeof openRecoveryReviewHandle>['handle'],
  resumed: ReturnType<typeof openRecoveryReviewHandle>['resumed'],
  observation: ReturnType<typeof recoveryObservation>,
) {
  const { guarded, initial } = stage;
  const { governance, rows, unchanged, verifyContext } = harness;

  for (const patch of [
    { action_id: 'foreign' },
    { status: 'UNKNOWN' },
    { controller_id: 'foreign' },
    { caller_session: 'foreign' },
    { extra: true },
    { observation: null },
    { observation: [] },
  ])
    unchanged(
      () => guarded.completeRecoveryReview(handle, { ...observation, ...patch }),
      'recovery terminal observation differs',
    );

  for (const patch of [{ agent_id: '' }, { agent_id: 'x'.repeat(513) }, { tool_call_ref: ' ' }, { result: null }])
    unchanged(
      () =>
        guarded.completeRecoveryReview(handle, {
          ...observation,
          observation: { ...observation.observation, ...patch },
        }),
      'recovery actual native observation missing',
    );
  unchanged(() => guarded.completeRecoveryReview(handle, undefined), 'recovery actual observation required');
  const completed = guarded.completeRecoveryReview(handle, observation);
  expect(completed).toEqual({
    ...handle.operation,
    status: 'applied',
    terminal_revision: 3,
    result_digest: canonicalJsonDigest(observation),
  });
  expect(guarded.completeRecoveryReview(resumed, observation)).toEqual(completed);
  const terminalResume = guarded.openRecoveryReview(binding, verifyContext, 'resume');
  expect(terminalResume.operation).toEqual(handle.operation);
  expect(guarded.inspectRecoveryReview(terminalResume)).toEqual(completed);
  unchanged(
    () => guarded.beginRecoveryReview(terminalResume),
    'recovery action already possible or terminal; reissue forbidden',
  );
  unchanged(
    () => guarded.completeRecoveryReview(handle, { ...observation, status: 'FAIL' }),
    'recovery terminal result conflict',
  );
  expect(guarded.inspectRecoveryReview(handle)).toEqual(completed);
  expect(guarded.readHostStateSnapshot(identity)).toEqual(initial);
  expect(readFixtureHostRows(database)).toEqual(rows);
  expect(
    governance().filter((row) => row.store_id === handle.operation.store_id && row.kind === 'operation'),
  ).toHaveLength(1);
  expect(hasUnresolvedFixtureOperations(database)).toBe(false);
}

test('recovery namespace denies generic issuance, settlement and copied handles', () => {
  const operation = validateHostOperationReservation({
    schema: 'OperationReservation/v1',
    store_id: 'vida-recovery-reviews',
    operation_key: 'a'.repeat(64),
    request_digest: 'b'.repeat(64),
    revision: 1,
    fencing_token: randomUUID(),
    status: 'reserved',
    created_at: new Date().toISOString(),
  });

  expect(() => store.reserveOperation(operation.store_id, operation.operation_key, operation.request_digest)).toThrow(
    /protected/,
  );
  expect(() => store.transitionOperation(operation, 'commit_unknown')).toThrow(/protected/);
  expect(() => store.inspectRecoveryReview({ operation })).toThrow(/foreign/);
  expect(() => store.beginRecoveryReview({ operation })).toThrow(/foreign/);
  expect(() => store.completeRecoveryReview({ operation }, { status: 'PASS' })).toThrow(/foreign/);
  expect(database.query<GovernanceSqlRow, []>('SELECT * FROM agent_host_governance').all()).toEqual([]);
});

test('native recovery review fixture fences stale CAS and foreign caller bindings before reserving its operation', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = recoveryReviewPrefix();
  const binding = recoveryReviewBinding(stage);
  const harness = recoveryReviewHarness();

  runRecoveryOpenDenials(stage, binding, harness);

  if (performance.now() >= deadline) throw new Error('Native recovery review exhausted its case deadline');
  preserveHostFixtureRoot = false;
});

test('native recovery review resumes its reservation and begins only after rechecked context', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = recoveryReviewPrefix();
  const binding = recoveryReviewBinding(stage);
  const harness = recoveryReviewHarness();
  const { handle, resumed } = openRecoveryReviewHandle(stage, binding, harness);
  const observation = recoveryObservation(handle, binding);

  await runRecoveryBeginPrechecks(stage, harness, handle, resumed, observation);

  if (performance.now() >= deadline) throw new Error('Native recovery review exhausted its case deadline');
  preserveHostFixtureRoot = false;
});

test('native recovery review rechecks context and preserves its exact reservation through observed completion', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = recoveryReviewPrefix();
  const binding = recoveryReviewBinding(stage);
  const harness = recoveryReviewHarness();

  runRecoveryOpenDenials(stage, binding, harness);
  const { handle, resumed } = openRecoveryReviewHandle(stage, binding, harness);
  const observation = recoveryObservation(handle, binding);

  await runRecoveryBeginPrechecks(stage, harness, handle, resumed, observation);
  runRecoveryCompletion(stage, binding, harness, handle, resumed, observation);

  if (performance.now() >= deadline) throw new Error('Native recovery review exhausted its case deadline');
  preserveHostFixtureRoot = false;
});
