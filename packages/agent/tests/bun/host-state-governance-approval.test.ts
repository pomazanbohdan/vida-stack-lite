import { describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { HostStateStore } from '../../src/host-state.ts';
import { suspendCompletedReadOnlyWork, suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { suspendPresent } from '../helpers/continuation-fixture.ts';
import {
  atIndex,
  clone,
  commitHostState,
  fixture,
  firstClaim,
  firstJournalItem,
  firstOf,
  firstTicket,
  identity,
  includeExistingLedger,
  invokeMalformedTrustedHostInput,
  presentSnapshot,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  requiredValue,
  root,
  workspace,
  writerFixture,
} from '../helpers/host-state-test-shared.ts';
import {
  completedCurrentWorkflowJournal,
  quiescentJournal,
  type OwnerRecoveryContext,
} from '../helpers/owner-recovery-fixture.ts';
import {
  clearContextFor,
  completedReadOnlyRequest,
  markFixtureDelivered,
} from '../helpers/readonly-release-fixture.ts';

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

describe('host SQLite governance persistence', () => {
  const trustedHostAuthentication = () => ({
    schema: 'TrustedHostAuthentication/v1',
    repositoryRoot: root,
    repositoryId: 'project-repository',
    projectIds: ['project'],
    integrationsDigest: 'e'.repeat(64),
    principal: 'fixture:host',
    configRevision: 1,
    permittedOperations: ['workflow'],
  });

  const baseHostServices = () => ({
    resolveIdentity: () => null,
    verifyApproval: () => null,
    runtimeRevision: () => ({}),
    casWriter: () => {},
  });

  test('trusted host rejects malformed attempt persistence before issuing a launcher capability', () => {
    const authentication = trustedHostAuthentication();

    const services = { governanceCapability: store.governanceCapability, ...baseHostServices() };

    for (const workflowAttempts of [null, 1, 'attempts']) {
      expect(() =>
        invokeMalformedTrustedHostInput({
          authentication,
          services: { ...services, workflowAttempts },
        }),
      ).toThrow(/trusted attempt persistence service is invalid/);
    }

    const methods = {
      governanceCapability: store.governanceCapability,
      claimWorkflowAssignment: () => {},
      completeWorkflowAttempt: () => {},
      markWorkflowAttemptUncertain: () => {},
      abortUnstartedWorkflowAttempt: () => {},
    };

    for (const method of [
      'claimWorkflowAssignment',
      'completeWorkflowAttempt',
      'markWorkflowAttemptUncertain',
      'abortUnstartedWorkflowAttempt',
    ]) {
      const workflowAttempts = { ...methods };
      Reflect.deleteProperty(workflowAttempts, method);
      expect(() =>
        invokeMalformedTrustedHostInput({
          authentication,
          services: { ...services, workflowAttempts },
        }),
      ).toThrow(/trusted attempt persistence service is invalid/);
    }

    expect(() =>
      invokeMalformedTrustedHostInput({
        authentication,
        services: { ...services, workflowAttempts: { ...methods, reconciliationPrincipal: '' } },
      }),
    ).toThrow(/trusted reconciliation principal is required/);

    for (const service of [
      'resolveWorkExecutionContext',
      'dispatchWorkflowAssignment',
      'validateWorkflowAssignmentResult',
      'resolveWorkflowWorkItem',
    ]) {
      expect(() =>
        invokeMalformedTrustedHostInput({
          authentication,
          services: { ...services, [service]: true },
        }),
      ).toThrow(/invalid/);
    }

    for (const method of [
      'claimWorkflowAssignmentWithApproval',
      'beginWorkflowAttemptEffect',
      'completeWorkflowAttemptWithApproval',
    ]) {
      expect(() =>
        invokeMalformedTrustedHostInput({
          authentication,
          services: { ...services, workflowAttempts: { ...methods, [method]: true } },
        }),
      ).toThrow(/trusted protected attempt persistence service is invalid/);
    }
  });
});

test('ten quiescent same-thread follow-ups release only their prior exact claim without Runtime acceptance', async () => {
  let clear = await clearContextFor('work', { root });
  commitHostState(markFixtureDelivered(fixture(), clear.closeout));
  let currentId = 'work';

  for (let index = 1; index <= 10; index++) {
    const currentIdentity = { ...identity, work_id: currentId };
    const prior = readPresentSnapshot(store, currentIdentity);
    const journal = quiescentJournal(ownerRecoveryContext, currentId, `run-${currentId}`);

    const request: Parameters<typeof suspendLocalWork>[0] = {
      store,
      identity: currentIdentity,
      journal,
      expectedWork: prior.workVersion,
      expectedLedger: prior.ledgerVersion,
      nativeSessionHandle: 'thread',
      userRequestPointer: `user-request:thread/${index}`,
      requestIntent: 'next_work',
      documentationContext: clear.context,
    };

    const suspended = suspendPresent(request);
    expect(suspended.work.execution.status).toBe('suspended');
    expect(suspended.work.lifecycle.phase).toBe('DELIVERY');
    expect(suspended.work.lease).toBeNull();
    expect(
      requiredValue(
        suspended.ledger.tickets.find((entry) => entry.work_id === currentId),
        'released ticket',
      ).status,
    ).toBe('released');
    expect(suspendLocalWork(request).workVersion).toEqual(suspended.workVersion);
    const nextId = `work-${index}`;
    clear = await clearContextFor(nextId, { root });
    const admission = includeExistingLedger(markFixtureDelivered(fixture(nextId), clear.closeout), suspended.ledger);
    admission.expectedLedger = suspended.ledgerVersion;
    commitHostState(admission);
    currentId = nextId;
  }

  const latest = readPresentSnapshot(store, { ...identity, work_id: currentId });
  expect(latest.ledger.operations.filter((entry) => entry.kind === 'release')).toHaveLength(10);
  expect(latest.ledger.claims.filter((entry) => entry.status === 'active')).toHaveLength(1);
  expect(latest.ledger.tickets.filter((entry) => entry.status === 'active')).toHaveLength(1);
  // Ten real CLEAR baseline/closeout cycles share a finite integration budget under the full suite.
}, 120_000);

test('completed readonly owner release closes an expired exact lease without phase or rights change', async () => {
  const prepared = await writerFixture();
  const seed = prepared.seed;
  const expiry = new Date(Date.now() + 150).toISOString();
  firstTicket(seed.nextLedger).expires_at = expiry;
  firstClaim(seed.nextLedger).lease_expires_at = expiry;
  const initial = commitHostState(seed);
  await Bun.sleep(180);
  const journal = completedCurrentWorkflowJournal(ownerRecoveryContext, prepared.source);

  const request = completedReadOnlyRequest(initial, journal, 'user:completed-readonly', { store, identity, root });

  expect(() => suspendLocalWork(request)).toThrow('expired');
  const released = presentSnapshot(suspendCompletedReadOnlyWork(request));
  expect(released.work.lease).toBeNull();
  expect(released.work.execution.status).toBe('suspended');
  expect(released.work.execution.phase).toBe(initial.work.execution.phase);
  expect(released.work.lifecycle.phase).toBe(initial.work.lifecycle.phase);
  expect(released.work.binding).toEqual(initial.work.binding);
  expect(released.work.artifacts).toEqual(initial.work.artifacts);
  expect(firstTicket(released.ledger).generation).toBe(firstTicket(initial.ledger).generation);
  expect(firstClaim(released.ledger).generation).toBe(firstClaim(initial.ledger).generation);
  expect(released.ledger.operations).toHaveLength(1);
  expect(firstOf(released.ledger.operations, 'completed readonly release operation').operation_id).toMatch(
    /^completed-readonly-release-/,
  );
  expect(suspendCompletedReadOnlyWork(request).workVersion).toEqual(released.workVersion);
});

test('completed readonly owner release denies missing, reserved, failed and foreign completion', async () => {
  const prepared = await writerFixture();
  const initial = commitHostState(prepared.seed);
  const journal = completedCurrentWorkflowJournal(ownerRecoveryContext, prepared.source);

  const request = completedReadOnlyRequest(initial, journal, 'user:completed-readonly-negative', {
    store,
    identity,
    root,
  });

  for (const change of [
    { observation: null },
    { observation: { status: 'reported_failed' } },
    { host_reservation: {} },
  ]) {
    const altered = clone(journal);
    Object.assign(firstJournalItem(altered), change);
    expect(() => suspendCompletedReadOnlyWork({ ...request, journal: altered })).toThrow(
      'unobserved, failed or reserved',
    );
    expect(readPresentSnapshot(store, identity).workVersion).toEqual(initial.workVersion);
  }

  expect(() => suspendCompletedReadOnlyWork({ ...request, nativeSessionHandle: 'foreign-thread' })).toThrow(
    'same-thread lease',
  );
  expect(readPresentSnapshot(store, identity).ledgerVersion).toEqual(initial.ledgerVersion);
});

test('completed readonly owner release denies stale CAS and a newer queued conflicting contour', async () => {
  const prepared = await writerFixture();
  firstTicket(prepared.seed.nextLedger).exclusive_resources = ['file:src/task.ts'];
  firstTicket(prepared.seed.nextLedger).active_resources = ['file:src/task.ts'];
  firstClaim(prepared.seed.nextLedger).resources = ['file:src/task.ts'];
  const initial = commitHostState(prepared.seed);
  const journal = clone(completedCurrentWorkflowJournal(ownerRecoveryContext, prepared.source));

  const request = completedReadOnlyRequest(initial, journal, 'user:completed-readonly-fifo', { store, identity, root });

  expect(() =>
    suspendCompletedReadOnlyWork({ ...request, expectedWork: { ...initial.workVersion, revision: 0 } }),
  ).toThrow('compare-and-swap');
  expect(store.readHostStateSnapshot(identity)).toEqual(initial);
  const queued = fixture('other');
  queued.nextWork.lease = null;
  Object.assign(firstTicket(queued.nextLedger), {
    status: 'queued',
    active_resources: [],
    blocked_resources: ['file:src/task.ts'],
    expires_at: null,
  });
  firstClaim(queued.nextLedger).status = 'recovered';
  queued.expectedLedger = initial.ledgerVersion;
  includeExistingLedger(queued, initial.ledger);
  commitHostState(queued);
  const before = readPresentSnapshot(store, identity);
  expect(() =>
    suspendCompletedReadOnlyWork({
      ...request,
      expectedWork: before.workVersion,
      expectedLedger: before.ledgerVersion,
    }),
  ).toThrow('same-thread lease');
  expect(store.readHostStateSnapshot(identity)).toEqual(before);
  expect(atIndex(before.ledger.tickets, 1, 'queued successor ticket').sequence).toBeGreaterThan(
    firstTicket(before.ledger).sequence,
  );
});
