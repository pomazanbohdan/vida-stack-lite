import { expect, mock, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import {
  attemptRequest,
  commitHostState,
  identity,
  includeExistingLedger,
  invokeUnknownFunction,
  presentSnapshot,
  readFixtureHostRows,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  requiredLease,
  requiredValue,
  type RevisionPayloadDigestSqlRow,
  root,
  sourceLeaseConfig,
  withFixtureCleanup,
  workspace,
  writerFixture,
} from '../helpers/host-state-test-shared.ts';
import { completedRecoveryJournal, type OwnerRecoveryContext } from '../helpers/owner-recovery-fixture.ts';
import { writerAcquire } from '../helpers/readonly-release-fixture.ts';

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

const expiredRecoveryStage = async () => {
  const ctx = { root, sourceLeaseConfig, store, identity };
  preserveHostFixtureRoot = 'case failed or timed out';
  const deadline = performance.now() + 5_000;
  const prepared = await writerFixture();
  const seed = prepared.seed;

  const digestA = 'a'.repeat(64),
    digestB = 'b'.repeat(64);

  seed.nextWork.binding.runtime_source_revision = digestA;
  seed.nextWork.binding.runtime_code_digest = digestA;
  seed.nextWork.lifecycle.config_binding.runtime_code_digest = digestA;
  const peer = writerAcquire(commitHostState((await writerFixture('recovery-peer')).seed), ctx);
  const waiterSeed = (await writerFixture('recovery-waiter')).seed;
  includeExistingLedger(waiterSeed, peer.ledger);
  waiterSeed.expectedLedger = peer.ledgerVersion;
  const admittedWaiter = commitHostState(waiterSeed);
  expect(() => writerAcquire(admittedWaiter, ctx)).toThrow('queued');
  const waiter = readPresentSnapshot(store, { ...identity, work_id: 'recovery-waiter' });
  includeExistingLedger(seed, waiter.ledger);
  seed.expectedLedger = waiter.ledgerVersion;
  const initial = commitHostState(seed);

  const journal = completedRecoveryJournal(
    ownerRecoveryContext,
    identity.work_id,
    requiredValue(initial.work.execution.run_id, 'recovery run id'),
    prepared.source,
  );

  const ownerTicket = requiredValue(
    initial.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(initial.work).ticket_id),
    'recovery owner ticket',
  );

  const peerTicket = requiredValue(
    initial.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(peer.work).ticket_id),
    'peer writer ticket',
  );

  const peerClaim = requiredValue(
    initial.ledger.claims.find((claim) => claim.ticket_id === peerTicket.ticket_id && claim.status === 'active'),
    'peer writer claim',
  );

  const waiterTicket = requiredValue(
    initial.ledger.tickets.find((ticket) => ticket.work_id === 'recovery-waiter' && ticket.status === 'queued'),
    'persisted FIFO waiter',
  );

  expect(peerTicket).toMatchObject({
    status: 'active',
    active_resources: ['execution:recovery-peer', 'file:src/task.ts'],
  });
  expect(peerClaim.resources).toEqual(['execution:recovery-peer', 'file:src/task.ts']);
  expect(waiterTicket).toMatchObject({
    status: 'queued',
    exclusive_resources: ['execution:recovery-waiter', 'file:src/task.ts'],
    active_resources: [],
    blocked_resources: ['execution:recovery-waiter', 'file:src/task.ts'],
  });
  expect(ownerTicket.exclusive_resources).toEqual(['execution:work']);
  expect(ownerTicket.active_resources).toEqual(['execution:work']);
  expect(peerClaim.resources).not.toContain('execution:work');
  expect(waiterTicket.exclusive_resources).not.toContain('execution:work');
  const journalBytes = canonicalJson(journal.state);
  const journalDigest = journal.version.digest;
  const rows = readFixtureHostRows(database);

  const request = {
    identity,
    attempt: 1,
    nativeSessionHandle: 'thread',
    generation: 1,
    expectedWork: initial.workVersion,
    expectedLedger: initial.ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: initial.maintenanceGeneration,
    verifyCurrent: () => ({ runtimeCodeDigest: digestB, authorityPointer: 'user:verified-current-bundle' }),
  } satisfies Parameters<typeof store.recoverExpiredLocalLease>[0];

  const unchanged = () => {
    expect(readFixtureHostRows(database)).toEqual(rows);
  };

  return { deadline, initial, journal, journalBytes, journalDigest, ownerTicket, digestB, request, unchanged };
};

test('expired recovery fences stale CAS, foreign thread, generation and invalid bundle proofs', async () => {
  const { deadline, digestB, initial, ownerTicket, request, unchanged } = await expiredRecoveryStage();
  expect(() => store.recoverExpiredLocalLease(request)).toThrow(
    'expired lease recovery owner, fencing identity or live expiry differs',
  );
  unchanged();
  const now = Date.now;

  try {
    Date.now = () => Date.parse(requiredValue(ownerTicket.expires_at, 'recovery ticket expiry')) + 1;

    for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal'] as const) {
      expect(() =>
        store.recoverExpiredLocalLease({
          ...request,
          [key]: { ...request[key], revision: request[key].revision + 1 },
        }),
      ).toThrow(
        key === 'expectedJournal' ? 'expired lease recovery journal CAS changed' : 'state compare-and-swap conflict',
      );
      unchanged();
    }

    expect(() => store.recoverExpiredLocalLease({ ...request, nativeSessionHandle: 'foreign-thread' })).toThrow(
      'expired lease recovery owner, fencing identity or live expiry differs',
    );
    unchanged();
    expect(() => store.recoverExpiredLocalLease({ ...request, generation: 2 })).toThrow(
      'expired lease recovery owner, fencing identity or live expiry differs',
    );
    unchanged();
    expect(() =>
      store.recoverExpiredLocalLease({ ...request, expectedMaintenanceGeneration: initial.maintenanceGeneration + 1 }),
    ).toThrow('maintenance generation is stale or missing');
    unchanged();
    const proofError = new Error('controlled expired recovery proof');
    let observed: unknown;

    try {
      store.recoverExpiredLocalLease({
        ...request,
        verifyCurrent: () => {
          throw proofError;
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toBe(proofError);
    unchanged();

    for (const authorityPointer of ['', 'bad\u0000authority', 'x'.repeat(513)]) {
      expect(() =>
        store.recoverExpiredLocalLease({
          ...request,
          verifyCurrent: () => ({ runtimeCodeDigest: digestB, authorityPointer }),
        }),
      ).toThrow('expired recovery authority reference invalid');
      unchanged();
    }

    expect(() =>
      store.recoverExpiredLocalLease({
        ...request,
        verifyCurrent: () => ({ runtimeCodeDigest: 'invalid', authorityPointer: 'user:verified-current-bundle' }),
      }),
    ).toThrow('expired recovery current bundle binding invalid');
    unchanged();
    expect(() => {
      invokeUnknownFunction(store.recoverExpiredLocalLease.bind(store), undefined, [
        {
          ...request,
          verifyCurrent: () =>
            Promise.resolve({ runtimeCodeDigest: digestB, authorityPointer: 'user:verified-current-bundle' }),
        },
      ]);
    }).toThrow('expired recovery current proof must finish synchronously');
    unchanged();
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    database.exec(
      "CREATE TRIGGER reject_expired_recovery_journal BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'controlled expired recovery Journal write'); END",
    );
    await withFixtureCleanup(async () => {
      expect(() => store.recoverExpiredLocalLease(request)).toThrow('controlled expired recovery Journal write');
      unchanged();
      expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    }, [
      () => {
        database.exec('DROP TRIGGER reject_expired_recovery_journal');
      },
    ]);
  } finally {
    Date.now = now;
  }

  if (performance.now() >= deadline) throw new Error('Host expired recovery fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test('expired recovery couples runtime identity to the verified bundle without replaying research', async () => {
  const { deadline, digestB, initial, ownerTicket, request } = await expiredRecoveryStage();
  const now = Date.now;

  try {
    Date.now = () => Date.parse(requiredValue(ownerTicket.expires_at, 'recovery ticket expiry')) + 1;

    const recovered = presentSnapshot(store.recoverExpiredLocalLease(request));
    expect(recovered.workVersion).toEqual({
      revision: initial.workVersion.revision + 1,
      digest: canonicalJsonDigest(recovered.work),
    });
    expect(recovered.ledgerVersion).toEqual({
      revision: initial.ledgerVersion.revision + 1,
      digest: canonicalJsonDigest(recovered.ledger),
    });
    expect(recovered.maintenanceGeneration).toBe(initial.maintenanceGeneration);
    expect(recovered.ledger.open_generation).toBe(initial.ledger.open_generation);
    expect(recovered.work.execution).toEqual(initial.work.execution);
    expect(recovered.work.contracts).toEqual(initial.work.contracts);
    expect(recovered.work.binding).toEqual({
      ...initial.work.binding,
      runtime_source_revision: digestB,
      runtime_code_digest: digestB,
    });
    expect(recovered.work.lifecycle).toEqual({
      ...initial.work.lifecycle,
      revision: initial.work.lifecycle.revision + 1,
      config_binding: { ...initial.work.lifecycle.config_binding, runtime_code_digest: digestB },
    });
    expect(requiredLease(recovered.work).ticket_id).not.toBe(requiredLease(initial.work).ticket_id);
  } finally {
    Date.now = now;
  }

  if (performance.now() >= deadline) throw new Error('Host expired recovery fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test('expired recovery retires the owner claim and rebinds to a successor without touching peer or waiter', async () => {
  const { deadline, initial, ownerTicket, request } = await expiredRecoveryStage();
  const now = Date.now;

  try {
    Date.now = () => Date.parse(requiredValue(ownerTicket.expires_at, 'recovery ticket expiry')) + 1;

    const recovered = presentSnapshot(store.recoverExpiredLocalLease(request));

    const retired = requiredValue(
      recovered.ledger.tickets.find((ticket) => ticket.ticket_id === ownerTicket.ticket_id),
      'retired owner ticket',
    );

    expect(retired).toEqual({
      ...ownerTicket,
      status: 'read_only',
      active_resources: [],
      blocked_resources: [],
      expires_at: null,
    });

    const oldClaim = requiredValue(
      initial.ledger.claims.find((claim) => claim.ticket_id === ownerTicket.ticket_id),
      'previous owner claim',
    );

    expect(recovered.ledger.claims.find((claim) => claim.claim_id === oldClaim.claim_id)).toEqual({
      ...oldClaim,
      status: 'recovered',
    });

    const successor = requiredValue(
      recovered.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(recovered.work).ticket_id),
      'recovered owner ticket',
    );

    const claim = requiredValue(
      recovered.ledger.claims.find((value) => value.ticket_id === successor.ticket_id && value.status === 'active'),
      'recovered owner claim',
    );

    expect(successor.active_resources).toEqual(ownerTicket.active_resources);
    expect(successor.exclusive_resources).toEqual(ownerTicket.exclusive_resources);
    expect(claim.resources).toEqual(oldClaim.resources);
    expect(successor.claim_ids).toEqual([claim.claim_id]);
    expect(claim.lease_expires_at).toBe(requiredValue(successor.expires_at, 'successor expiry'));
    expect(Date.parse(requiredValue(successor.expires_at, 'successor expiry'))).toBeGreaterThan(Date.now());

    for (const workId of ['recovery-peer', 'recovery-waiter']) {
      expect(recovered.ledger.tickets.filter((ticket) => ticket.work_id === workId)).toEqual(
        initial.ledger.tickets.filter((ticket) => ticket.work_id === workId),
      );
      expect(recovered.ledger.claims.filter((claim) => claim.work_id === workId)).toEqual(
        initial.ledger.claims.filter((claim) => claim.work_id === workId),
      );
    }

    expect(recovered.ledger.rebinds.at(-1)).toMatchObject({
      previous_ticket_id: ownerTicket.ticket_id,
      ticket_id: successor.ticket_id,
      retired_claim_ids: [oldClaim.claim_id],
      decision_pointer: 'user:verified-current-bundle',
      resources: oldClaim.resources,
      claimed_resources: oldClaim.resources,
      from_ledger_revision: initial.ledger.revision,
      to_ledger_revision: recovered.ledger.revision,
    });
  } finally {
    Date.now = now;
  }

  if (performance.now() >= deadline) throw new Error('Host expired recovery fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test('expired recovery keeps runtime identity coupled across verified bundle changes without replaying research', async () => {
  const { deadline, journal, journalBytes, journalDigest, ownerTicket, request } = await expiredRecoveryStage();
  const now = Date.now;

  try {
    Date.now = () => Date.parse(requiredValue(ownerTicket.expires_at, 'recovery ticket expiry')) + 1;

    const recovered = presentSnapshot(store.recoverExpiredLocalLease(request));

    const successor = requiredValue(
      recovered.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(recovered.work).ticket_id),
      'recovered owner ticket',
    );

    const stored = requiredValue(
      database
        .query<RevisionPayloadDigestSqlRow, []>('SELECT revision,payload,digest FROM agent_host_mastra_session_ledger')
        .get(),
      'recovered session ledger row',
    );

    expect(stored.payload).toBe(journalBytes);
    expect(stored.digest).toBe(journalDigest);
    expect(stored.revision).toBe(journal.version.revision + 1);
    const recoveredRows = readFixtureHostRows(database);
    expect(() => store.recoverExpiredLocalLease(request)).toThrow('state compare-and-swap conflict');
    expect(() =>
      store.recoverExpiredLocalLease({
        ...request,
        expectedWork: recovered.workVersion,
        expectedLedger: recovered.ledgerVersion,
        expectedJournal: { revision: stored.revision, digest: stored.digest },
      }),
    ).toThrow('expired lease recovery owner, fencing identity or live expiry differs');
    expect(readFixtureHostRows(database)).toEqual(recoveredRows);
    const started = store.claimWorkflowAttempt(attemptRequest(recovered));
    const inflight = readPresentSnapshot(store, identity);
    const inflightRows = readFixtureHostRows(database);
    const recoveryClock = Date.now();
    const successorExpiry = Date.parse(requiredValue(successor.expires_at, 'successor expiry')) + 1;
    const currentProof = mock(request.verifyCurrent);
    Date.now = () => successorExpiry;
    expect(() =>
      store.recoverExpiredLocalLease({
        ...request,
        generation: requiredLease(inflight.work).generation,
        expectedWork: inflight.workVersion,
        expectedLedger: inflight.ledgerVersion,
        expectedJournal: { revision: stored.revision, digest: stored.digest },
        verifyCurrent: currentProof,
      }),
    ).toThrow('issued writer outcome must settle before expired lease recovery');
    expect(currentProof).not.toHaveBeenCalled();
    expect(readFixtureHostRows(database)).toEqual(inflightRows);
    Date.now = () => recoveryClock;
    store.completeWorkflowAttempt(started, { summary: 'Completed Host result without accepted Journal observation.' });
    const completed = readPresentSnapshot(store, identity);
    expect(completed.work.execution.assignment_attempts.at(-1)).toMatchObject({
      attempt_id: started.attempt.attempt_id,
      status: 'completed',
      result: { summary: 'Completed Host result without accepted Journal observation.' },
    });
    const completedRows = readFixtureHostRows(database);
    expect(store.readWorkSessionJournal(identity)?.state).toEqual(journal.state);
    Date.now = () => successorExpiry;
    expect(() =>
      store.recoverExpiredLocalLease({
        ...request,
        generation: requiredLease(completed.work).generation,
        expectedWork: completed.workVersion,
        expectedLedger: completed.ledgerVersion,
        expectedJournal: { revision: stored.revision, digest: stored.digest },
        verifyCurrent: currentProof,
      }),
    ).toThrow('expired execution recovery requires every writer result durably accepted');
    expect(currentProof).not.toHaveBeenCalled();
    expect(readFixtureHostRows(database)).toEqual(completedRows);
  } finally {
    Date.now = now;
  }

  if (performance.now() >= deadline) throw new Error('Host expired recovery fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});
