import { expect, mock, test } from 'bun:test';
import {
  coordinationLedgerDigest,
  coordinationLedgerJson,
  validateCoordinationLedgerV1,
} from '../../src/contracts/envelopes.ts';
import { mutableCoordinationLedger } from '../helpers/configured-frontier-host-fixture.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  attemptRequest,
  commitHostState,
  identity,
  includeExistingLedger,
  invokeUnknownFunction,
  presentSnapshot,
  readFixtureHostRows,
  readPresentSnapshot,
  requiredLease,
  requiredValue,
  type PresentHostSnapshot,
  type RevisionPayloadDigestSqlRow,
  withFixtureCleanup,
  writerFixture,
} from '../helpers/host-state-test-shared.ts';
import { completedRecoveryJournal } from '../helpers/owner-recovery-fixture.ts';
import { registerHostStateFixture } from '../helpers/host-state-fixture.ts';
import { writerAcquire } from '../helpers/readonly-release-fixture.ts';

const suite = registerHostStateFixture();

const expiredRecoveryStage = async () => {
  const ctx = suite;
  suite.preserveRoot = 'case failed or timed out';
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
  const waiter = readPresentSnapshot(suite.store, { ...identity, work_id: 'recovery-waiter' });
  includeExistingLedger(seed, waiter.ledger);
  seed.expectedLedger = waiter.ledgerVersion;
  const initial = commitHostState(seed);

  const journal = completedRecoveryJournal(
    suite,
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
  const rows = readFixtureHostRows(suite.database);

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
  } satisfies Parameters<typeof suite.store.recoverExpiredLocalLease>[0];

  const unchanged = () => {
    expect(readFixtureHostRows(suite.database)).toEqual(rows);
  };

  return { deadline, initial, journal, journalBytes, journalDigest, ownerTicket, digestB, request, unchanged };
};

type RecoveryStage = Awaited<ReturnType<typeof expiredRecoveryStage>>;

function expectInvalidProofsDenied({ request, digestB, unchanged }: RecoveryStage) {
  const proofError = new Error('controlled expired recovery proof');
  let observed: unknown;

  try {
    suite.store.recoverExpiredLocalLease({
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
      suite.store.recoverExpiredLocalLease({
        ...request,
        verifyCurrent: () => ({ runtimeCodeDigest: digestB, authorityPointer }),
      }),
    ).toThrow('expired recovery authority reference invalid');
    unchanged();
  }

  expect(() =>
    suite.store.recoverExpiredLocalLease({
      ...request,
      verifyCurrent: () => ({ runtimeCodeDigest: 'invalid', authorityPointer: 'user:verified-current-bundle' }),
    }),
  ).toThrow('expired recovery current bundle binding invalid');
  unchanged();
  expect(() => {
    invokeUnknownFunction(suite.store.recoverExpiredLocalLease.bind(suite.store), undefined, [
      {
        ...request,
        verifyCurrent: () =>
          Promise.resolve({ runtimeCodeDigest: digestB, authorityPointer: 'user:verified-current-bundle' }),
      },
    ]);
  }).toThrow('expired recovery current proof must finish synchronously');
  unchanged();
}

test('expired recovery cannot jump a conflicting ticket queued after the original lease', async () => {
  const { initial, journal, ownerTicket, request } = await expiredRecoveryStage();
  const ledger = mutableCoordinationLedger(initial.ledger);
  ledger.revision++;
  ledger.tickets.push({
    ...ownerTicket,
    ticket_id: 'queued-after-owner',
    work_id: 'waiting-for-owner',
    thread_id: 'waiting-thread',
    sequence: ledger.next_sequence++,
    status: 'queued',
    exclusive_resources: [...ownerTicket.active_resources],
    active_resources: [],
    blocked_resources: [],
    claim_ids: [],
    expires_at: null,
  });
  expect(validateCoordinationLedgerV1(ledger).ok).toBe(true);
  const digest = coordinationLedgerDigest(ledger);

  const result = suite.database
    .query(
      "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND digest=?",
    )
    .run(
      ledger.revision,
      coordinationLedgerJson(ledger),
      digest,
      suite.store.workspaceId,
      initial.ledgerVersion.revision,
      initial.ledgerVersion.digest,
    );

  expect(result.changes).toBe(1);
  const before = readFixtureHostRows(suite.database);
  const verifyCurrent = mock(request.verifyCurrent);
  const now = Date.now;

  try {
    Date.now = () => Date.parse(requiredValue(ownerTicket.expires_at, 'recovery ticket expiry')) + 1;
    expect(() =>
      suite.store.recoverExpiredLocalLease({
        ...request,
        expectedLedger: { revision: ledger.revision, digest },
        verifyCurrent,
      }),
    ).toThrow('expired lease recovery conflicts with earlier FIFO ticket');
    expect(verifyCurrent).not.toHaveBeenCalled();
    expect(readFixtureHostRows(suite.database)).toEqual(before);
    expect(suite.store.readWorkSessionJournal(identity)).toEqual({
      attempt: request.attempt,
      version: journal.version,
      state: journal.state,
    });
  } finally {
    Date.now = now;
  }

  suite.preserveRoot = false;
});

test('expired recovery fences stale CAS, foreign thread, generation and invalid bundle proofs', async () => {
  const stage = await expiredRecoveryStage();
  const { deadline, initial, ownerTicket, request, unchanged } = stage;
  expect(() => suite.store.recoverExpiredLocalLease(request)).toThrow(
    'expired lease recovery owner, fencing identity or live expiry differs',
  );
  unchanged();
  const now = Date.now;

  try {
    Date.now = () => Date.parse(requiredValue(ownerTicket.expires_at, 'recovery ticket expiry')) + 1;

    for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal'] as const) {
      expect(() =>
        suite.store.recoverExpiredLocalLease({
          ...request,
          [key]: { ...request[key], revision: request[key].revision + 1 },
        }),
      ).toThrow(
        key === 'expectedJournal' ? 'expired lease recovery journal CAS changed' : 'state compare-and-swap conflict',
      );
      unchanged();
    }

    for (const change of [{ nativeSessionHandle: 'foreign-thread' }, { generation: 2 }]) {
      expect(() => suite.store.recoverExpiredLocalLease({ ...request, ...change })).toThrow(
        'expired lease recovery owner, fencing identity or live expiry differs',
      );
      unchanged();
    }

    expect(() =>
      suite.store.recoverExpiredLocalLease({
        ...request,
        expectedMaintenanceGeneration: initial.maintenanceGeneration + 1,
      }),
    ).toThrow('maintenance generation is stale or missing');
    unchanged();
    expectInvalidProofsDenied(stage);
    expect(suite.store.readHostStateSnapshot(identity)).toEqual(initial);
    suite.database.exec(
      "CREATE TRIGGER reject_expired_recovery_journal BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'controlled expired recovery Journal write'); END",
    );
    await withFixtureCleanup(async () => {
      expect(() => suite.store.recoverExpiredLocalLease(request)).toThrow('controlled expired recovery Journal write');
      unchanged();
      expect(suite.store.readHostStateSnapshot(identity)).toEqual(initial);
    }, [
      () => {
        suite.database.exec('DROP TRIGGER reject_expired_recovery_journal');
      },
    ]);
  } finally {
    Date.now = now;
  }

  if (performance.now() >= deadline) throw new Error('Host expired recovery fixture exceeded its case deadline');
  suite.preserveRoot = false;
});

function expectRecoveredBinding({ digestB, initial }: RecoveryStage, recovered: PresentHostSnapshot) {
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
}

function expectRecoveredOwnership({ initial, ownerTicket }: RecoveryStage, recovered: PresentHostSnapshot) {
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

  return successor;
}

test('expired recovery keeps runtime identity coupled across verified bundle changes without replaying research', async () => {
  const stage = await expiredRecoveryStage();
  const { deadline, journal, journalBytes, journalDigest, ownerTicket, request } = stage;
  const now = Date.now;

  try {
    Date.now = () => Date.parse(requiredValue(ownerTicket.expires_at, 'recovery ticket expiry')) + 1;

    const recovered = presentSnapshot(suite.store.recoverExpiredLocalLease(request));
    expectRecoveredBinding(stage, recovered);
    const successor = expectRecoveredOwnership(stage, recovered);

    const stored = requiredValue(
      suite.database
        .query<RevisionPayloadDigestSqlRow, []>('SELECT revision,payload,digest FROM agent_host_mastra_session_ledger')
        .get(),
      'recovered session ledger row',
    );

    expect(stored.payload).toBe(journalBytes);
    expect(stored.digest).toBe(journalDigest);
    expect(stored.revision).toBe(journal.version.revision + 1);
    const recoveredRows = readFixtureHostRows(suite.database);
    expect(() => suite.store.recoverExpiredLocalLease(request)).toThrow('state compare-and-swap conflict');
    expect(() =>
      suite.store.recoverExpiredLocalLease({
        ...request,
        expectedWork: recovered.workVersion,
        expectedLedger: recovered.ledgerVersion,
        expectedJournal: { revision: stored.revision, digest: stored.digest },
      }),
    ).toThrow('expired lease recovery owner, fencing identity or live expiry differs');
    expect(readFixtureHostRows(suite.database)).toEqual(recoveredRows);
    const started = suite.store.claimWorkflowAttempt(attemptRequest(recovered));
    const inflight = readPresentSnapshot(suite.store, identity);
    const inflightRows = readFixtureHostRows(suite.database);
    const recoveryClock = Date.now();
    const successorExpiry = Date.parse(requiredValue(successor.expires_at, 'successor expiry')) + 1;
    const currentProof = mock(request.verifyCurrent);
    Date.now = () => successorExpiry;
    expect(() =>
      suite.store.recoverExpiredLocalLease({
        ...request,
        generation: requiredLease(inflight.work).generation,
        expectedWork: inflight.workVersion,
        expectedLedger: inflight.ledgerVersion,
        expectedJournal: { revision: stored.revision, digest: stored.digest },
        verifyCurrent: currentProof,
      }),
    ).toThrow('issued writer outcome must settle before expired lease recovery');
    expect(currentProof).not.toHaveBeenCalled();
    expect(readFixtureHostRows(suite.database)).toEqual(inflightRows);
    Date.now = () => recoveryClock;
    suite.store.completeWorkflowAttempt(started, {
      summary: 'Completed Host result without accepted Journal observation.',
    });
    const completed = readPresentSnapshot(suite.store, identity);
    expect(completed.work.execution.assignment_attempts.at(-1)).toMatchObject({
      attempt_id: started.attempt.attempt_id,
      status: 'completed',
      result: { summary: 'Completed Host result without accepted Journal observation.' },
    });
    const completedRows = readFixtureHostRows(suite.database);
    expect(suite.store.readWorkSessionJournal(identity)?.state).toEqual(journal.state);
    Date.now = () => successorExpiry;
    expect(() =>
      suite.store.recoverExpiredLocalLease({
        ...request,
        generation: requiredLease(completed.work).generation,
        expectedWork: completed.workVersion,
        expectedLedger: completed.ledgerVersion,
        expectedJournal: { revision: stored.revision, digest: stored.digest },
        verifyCurrent: currentProof,
      }),
    ).toThrow('expired execution recovery requires every writer result durably accepted');
    expect(currentProof).not.toHaveBeenCalled();
    expect(readFixtureHostRows(suite.database)).toEqual(completedRows);
  } finally {
    Date.now = now;
  }

  if (performance.now() >= deadline) throw new Error('Host expired recovery fixture exceeded its case deadline');
  suite.preserveRoot = false;
});
