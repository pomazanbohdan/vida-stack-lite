import { expect, mock, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import {
  coordinationLedgerDigest,
  coordinationLedgerJson,
  validateCoordinationLedgerV1,
} from '../../src/contracts/envelopes.ts';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { mutableCoordinationLedger } from '../helpers/configured-frontier-host-fixture.ts';
import { currentConfigHostFixture } from '../helpers/host-state-config-fixture.ts';
import {
  clone,
  commitHostState,
  firstOf,
  firstTicket,
  identity,
  includeExistingLedger,
  presentSnapshot,
  readFixtureHostRows,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  requiredValue,
  type RevisionPayloadDigestSqlRow,
  root,
  withFixtureCleanup,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { issuedCurrentWorkflowJournal, type OwnerRecoveryContext } from '../helpers/owner-recovery-fixture.ts';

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

function stageHeartbeatWriter() {
  preserveHostFixtureRoot = 'case failed or timed out';
  const deadline = performance.now() + 5_000;
  let state = commitHostState(currentConfigHostFixture());
  const stateLease = state.work.lease;

  if (!stateLease) throw new Error('live Host fixture lease is missing');

  const started = store.claimWorkflowAttempt({
    identity,
    expectedWork: state.workVersion,
    expectedLedger: state.ledgerVersion,
    stageId: 'implementation',
    assignmentIndex: 0,
    requestDigest: '5'.repeat(64),
    lease: clone(stateLease),
  });

  state = readPresentSnapshot(store, identity);
  const peerIdentity = { ...identity, work_id: 'heartbeat-peer' };
  const peerSeed = includeExistingLedger(currentConfigHostFixture('heartbeat-peer', 'file:src/peer.ts'), state.ledger);
  peerSeed.expectedLedger = state.ledgerVersion;
  const peer = commitHostState(peerSeed);
  state = readPresentSnapshot(store, identity);
  const journal = issuedCurrentWorkflowJournal(ownerRecoveryContext).journal;
  const journalBefore = store.readWorkSessionJournal(identity);
  const verifyCurrent = mock(() => {});

  const request: Parameters<HostStateStore['renewActiveLocalLease']>[0] = {
    identity,
    attempt: 1,
    nativeSessionHandle: 'thread',
    generation: 1,
    expectedWork: state.workVersion,
    expectedLedger: state.ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: state.maintenanceGeneration,
    verifyCurrent,
  };

  const ledgerRow = requiredValue(
    database
      .query<RevisionPayloadDigestSqlRow, [string]>(
        "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
      )
      .get(workspace),
    'heartbeat ledger beforeimage',
  );

  const replaceLedger = database.query(
    "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND payload=? AND digest=?",
  );

  return {
    deadline,
    journal,
    journalBefore,
    ledgerRow,
    peer,
    peerIdentity,
    replaceLedger,
    request,
    started,
    state,
    verifyCurrent,
  };
}

function finishHeartbeatStage({ deadline }: { deadline: number }) {
  if (performance.now() >= deadline) throw new Error('Host heartbeat fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
}

test('host state writer heartbeat: renewal conflicts with earlier FIFO tickets across disjoint and overlapping ledgers without side effects', async () => {
  const stage = stageHeartbeatWriter();
  const { journalBefore, ledgerRow, replaceLedger, request, state } = stage;

  for (const [name, earlier, resource, reachesAuthority] of [
    ['earlier disjoint', true, 'file:src/other.ts', true],
    ['later overlap', false, 'file:src/task.ts', true],
    ['earlier overlap', true, 'file:src/task.ts', false],
  ] as const) {
    const controlled = mutableCoordinationLedger(state.ledger);
    controlled.revision = ledgerRow.revision + 1;
    controlled.next_sequence += 2;

    for (const ticket of controlled.tickets) ticket.sequence++;
    const sourceTicket = firstTicket(controlled);
    controlled.tickets.push({
      ...sourceTicket,
      ticket_id: 'heartbeat-queued',
      work_id: 'queued-heartbeat',
      thread_id: 'queued-thread',
      sequence: earlier ? 1 : state.ledger.next_sequence + 1,
      status: 'queued',
      exclusive_resources: [resource],
      active_resources: [],
      blocked_resources: [],
      claim_ids: [],
      expires_at: null,
    });
    expect(validateCoordinationLedgerV1(controlled).ok).toBe(true);

    const payload = coordinationLedgerJson(controlled),
      digest = coordinationLedgerDigest(controlled);

    expect(
      replaceLedger.run(
        controlled.revision,
        payload,
        digest,
        workspace,
        ledgerRow.revision,
        ledgerRow.payload,
        ledgerRow.digest,
      ).changes,
    ).toBe(1);
    await withFixtureCleanup(async () => {
      const before = readFixtureHostRows(database);
      const authorityDenial = new Error('fixture heartbeat current authority reached: ' + name);

      const verify = mock(() => {
        throw authorityDenial;
      });

      expect(() =>
        store.renewActiveLocalLease({
          ...request,
          expectedLedger: { revision: controlled.revision, digest },
          verifyCurrent: verify,
        }),
      ).toThrow(reachesAuthority ? authorityDenial : 'lease renewal conflicts with earlier FIFO ticket');
      expect(verify).toHaveBeenCalledTimes(reachesAuthority ? 1 : 0);
      expect(readFixtureHostRows(database)).toEqual(before);
      expect(store.readWorkSessionJournal(identity)).toEqual(journalBefore);
    }, [
      () => {
        if (
          replaceLedger.run(
            ledgerRow.revision,
            ledgerRow.payload,
            ledgerRow.digest,
            workspace,
            controlled.revision,
            payload,
            digest,
          ).changes !== 1
        )
          throw new Error('Heartbeat ledger fixture exact restoration changed.');
      },
    ]);
  }

  expect(store.readHostStateSnapshot(identity)).toEqual(state);

  finishHeartbeatStage(stage);
});

test('host state writer heartbeat: revoked source authority denies renewal and live renewal preserves fence, attempts and peer rows', () => {
  const stage = stageHeartbeatWriter();
  const { journalBefore, peer, peerIdentity, request, started, state, verifyCurrent } = stage;

  expect(() =>
    store.renewActiveLocalLease({
      ...request,
      verifyCurrent() {
        throw Error('source authority revoked');
      },
    }),
  ).toThrow(/revoked/);
  expect(store.readHostStateSnapshot(identity)).toEqual(state);
  expect(store.readWorkSessionJournal(identity)).toEqual(journalBefore);
  expect(verifyCurrent).not.toHaveBeenCalled();
  const renewed = presentSnapshot(store.renewActiveLocalLease(request));
  expect(verifyCurrent).toHaveBeenCalledTimes(1);
  expect(renewed.work.lease).toEqual(state.work.lease);
  expect(renewed.work.execution.assignment_attempts).toEqual(state.work.execution.assignment_attempts);
  const peerAfter = store.readHostStateSnapshot(peerIdentity);
  expect(peerAfter.work).toEqual(peer.work);
  expect(peerAfter.workVersion).toEqual(peer.workVersion);
  expect(renewed.ledger.tickets.find((ticket) => ticket.work_id === peerIdentity.work_id)).toEqual(
    peer.ledger?.tickets.find((ticket) => ticket.work_id === peerIdentity.work_id),
  );
  expect(renewed.ledger.claims.find((claim) => claim.work_id === peerIdentity.work_id)).toEqual(
    peer.ledger?.claims.find((claim) => claim.work_id === peerIdentity.work_id),
  );
  expect(firstOf(renewed.work.execution.assignment_attempts, 'renewed assignment attempt').status).toBe('started');
  expect(firstOf(renewed.work.execution.assignment_attempts, 'renewed assignment attempt').attempt_id).toBe(
    started.attempt.attempt_id,
  );

  finishHeartbeatStage(stage);
});

test('host state writer heartbeat: renewed session ledger advances once while stale and foreign fencing requests are denied', () => {
  const stage = stageHeartbeatWriter();
  const { journal, request, verifyCurrent } = stage;
  const renewed = presentSnapshot(store.renewActiveLocalLease(request));

  const row = database
    .query<RevisionPayloadDigestSqlRow, [string]>(
      'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE work_id=?',
    )
    .get('work');

  if (!row) throw new Error('renewed session ledger row is missing');
  expect(row.revision).toBe(journal.version.revision + 1);
  expect(row.payload).toBe(canonicalJson(journal.state));
  expect(row.digest).toBe(journal.version.digest);
  const renewedJournal = store.readWorkSessionJournal(identity);

  const currentRequest = {
    ...request,
    expectedWork: renewed.workVersion,
    expectedLedger: renewed.ledgerVersion,
    expectedJournal: { revision: row.revision, digest: journal.version.digest },
  };

  expect(() => store.renewActiveLocalLease(request)).toThrow('state compare-and-swap conflict');

  for (const change of [{ nativeSessionHandle: 'foreign' }, { generation: request.generation + 1 }]) {
    expect(() => store.renewActiveLocalLease({ ...currentRequest, ...change })).toThrow(
      'lease renewal owner, fencing identity or live expiry differs',
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(renewed);
    expect(store.readWorkSessionJournal(identity)).toEqual(renewedJournal);
    expect(verifyCurrent).toHaveBeenCalledTimes(1);
  }

  finishHeartbeatStage(stage);
});

test('same live writer heartbeat preserves its fence and unknown outcome while revocation and expiry deny renewal', () => {
  const stage = stageHeartbeatWriter();
  const { journal, request, verifyCurrent } = stage;
  const renewed = presentSnapshot(store.renewActiveLocalLease(request));

  const row = database
    .query<RevisionPayloadDigestSqlRow, [string]>(
      'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE work_id=?',
    )
    .get('work');

  if (!row) throw new Error('renewed session ledger row is missing');
  expect(row.revision).toBe(journal.version.revision + 1);
  expect(row.payload).toBe(canonicalJson(journal.state));
  expect(row.digest).toBe(journal.version.digest);
  const renewedJournal = store.readWorkSessionJournal(identity);

  const currentRequest = {
    ...request,
    expectedWork: renewed.workVersion,
    expectedLedger: renewed.ledgerVersion,
    expectedJournal: { revision: row.revision, digest: journal.version.digest },
  };

  const readClock = Date.now;
  const renewedLease = renewed.work.lease;

  if (!renewedLease) throw new Error('renewed Host fixture lease is missing');
  const renewedTicket = renewed.ledger.tickets.find((ticket) => ticket.ticket_id === renewedLease.ticket_id);

  if (!renewedTicket?.expires_at) throw new Error('renewed coordination ticket expiry is missing');
  const expiredClock = Date.parse(renewedTicket.expires_at) + 1;

  try {
    Date.now = () => expiredClock;
    expect(() => store.renewActiveLocalLease(currentRequest)).toThrow(/live expiry differs/);
    expect(store.readHostStateSnapshot(identity)).toEqual(renewed);
    expect(store.readWorkSessionJournal(identity)).toEqual(renewedJournal);
    expect(verifyCurrent).toHaveBeenCalledTimes(1);
  } finally {
    Date.now = readClock;
  }

  finishHeartbeatStage(stage);
});
