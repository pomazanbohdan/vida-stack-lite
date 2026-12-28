import { expect, setSystemTime } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { validateCoordinationLedgerV1 } from '../../src/contracts/envelopes.ts';
import type { CoordinationLedger, CoordinationTicket, HostStateStore } from '../../src/host-state.ts';
import { admitLocalSessionWork } from '../../src/orchestration/local-work-admission.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { stripFixtureAssignmentAuthority } from './host-state-config-fixture.ts';
import { type PayloadSqlRow } from './host-state-sql-readers.ts';
import {
  arrayAt,
  failedFinalHostCaseTimeoutMs,
  firstOf,
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  readPresentSnapshot,
  recordAt,
  requiredLease,
  requiredValue,
  type GovernanceSqlRow,
} from './host-state-test-shared.ts';
import {
  createInitialSourceWorkFixture,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  hostDatabase as initialSourceHostDatabase,
  hostLedger as initialSourceHostLedger,
  hostStore as initialSourceHostStore,
  issueInitialSourceFixtureWriter,
  prepareInitialSourceFrontier,
  withInitialSourceCleanup,
  type InitialWorkFixture,
} from './initial-source-work-fixture.ts';
import { orderedGovernanceRows, replaceSessionLedgerRow } from './session-ledger-readers.ts';

type InitialSourceHistoryRow = { readonly payload: string; readonly digest: string };

interface IssuedRepairResources {
  fixture?: InitialWorkFixture | undefined;
  peerBridge?: MastraSessionBridge | undefined;
  clockHeld: boolean;
}

function renewIssuedWriterLease(
  f: InitialWorkFixture,
  host: HostStateStore,
  db: Database,
  governance: () => GovernanceSqlRow[],
  history: () => InitialSourceHistoryRow | null,
  deadline: number,
) {
  const renewalBefore = readPresentSnapshot(host, f.identity);
  const renewalJournal = requiredValue(host.readWorkSessionJournal(f.identity), 'Renewal native Journal');
  const renewalRows = readFixtureHostRows(db);
  const renewalGovernance = governance();
  const renewalHistory = history();

  if (!renewalHistory) throw new Error('Renewal native initial Source history is missing');
  const renewalLease = requiredLease(renewalBefore.work);

  const renewalTicket = requiredValue(
    renewalBefore.ledger.tickets.find((ticket) => ticket.ticket_id === renewalLease.ticket_id),
    'original renewal owner ticket',
  );

  const priorExpiry = requiredValue(renewalTicket.expires_at, 'original renewal owner expiry');
  const renewalAt = Date.now() + 1000;
  expect(Date.parse(priorExpiry)).toBeGreaterThan(renewalAt);
  setSystemTime(new Date(renewalAt));
  let renewalProofs = 0;

  const renewed = presentSnapshot(
    host.renewActiveLocalLease({
      identity: f.identity,
      attempt: 1,
      nativeSessionHandle: renewalLease.thread_id,
      generation: renewalLease.generation,
      expectedWork: renewalBefore.workVersion,
      expectedLedger: renewalBefore.ledgerVersion,
      expectedJournal: renewalJournal.version,
      expectedMaintenanceGeneration: renewalBefore.maintenanceGeneration,
      verifyCurrent: (work, currentJournal, sourceRoot) => {
        renewalProofs++;
        expect(work).toEqual(renewalBefore.work);
        expect(currentJournal).toEqual(renewalJournal.state);
        expect(sourceRoot).toBe(f.root);
      },
    }),
  );

  expect(renewed.work).toEqual({
    ...renewalBefore.work,
    revision: renewalBefore.work.revision + 1,
    lifecycle: { ...renewalBefore.work.lifecycle, revision: renewalBefore.work.lifecycle.revision + 1 },
  });
  expect(renewed.ledger.revision).toBe(renewalBefore.ledger.revision + 1);

  const renewedTicket = requiredValue(
    renewed.ledger.tickets.find((ticket) => ticket.ticket_id === renewalLease.ticket_id),
    'renewed original owner ticket',
  );

  const renewedExpiry = requiredValue(renewedTicket.expires_at, 'renewed original owner expiry');
  expect(Date.parse(renewedExpiry)).toBeGreaterThan(Date.now());
  expect(Date.parse(renewedExpiry)).toBeGreaterThan(Date.parse(priorExpiry));
  expect(renewed.ledger).toEqual({
    ...renewalBefore.ledger,
    revision: renewalBefore.ledger.revision + 1,
    tickets: renewalBefore.ledger.tickets.map((ticket) =>
      ticket.ticket_id === renewalLease.ticket_id ? { ...ticket, expires_at: renewedExpiry } : ticket,
    ),
    claims: renewalBefore.ledger.claims.map((claim) =>
      claim.ticket_id === renewalLease.ticket_id && claim.status === 'active'
        ? { ...claim, lease_expires_at: renewedExpiry, renewed_at: new Date(renewalAt).toISOString() }
        : claim,
    ),
  });
  expect(host.readWorkSessionJournal(f.identity)).toEqual({
    ...renewalJournal,
    version: { ...renewalJournal.version, revision: renewalJournal.version.revision + 1 },
  });
  expect(readFixtureHostRows(db).journal).toEqual(
    renewalRows.journal.map((row) =>
      row.work_id === f.identity.work_id && row.attempt === 1 ? { ...row, revision: row.revision + 1 } : row,
    ),
  );
  expect(governance()).toEqual(renewalGovernance);
  expect(history()).toEqual(renewalHistory);

  if (performance.now() >= deadline) throw new Error('Unknown repair renewal exceeded its case deadline');

  return {
    priorExpiry,
    renewalAt,
    renewalBefore,
    renewalGovernance,
    renewalHistory,
    renewalJournal,
    renewalLease,
    renewalProofs,
    renewalRows,
    renewalTicket,
    renewed,
    renewedExpiry,
    renewedTicket,
  };
}

async function admitDisjointPeerFixture(
  f: InitialWorkFixture,
  host: HostStateStore,
  deadline: number,
  setPeerBridge: (bridge: MastraSessionBridge | undefined) => void,
) {
  let peerBridge: MastraSessionBridge | undefined;
  const peerPath = 'docs/PEER.md';
  writeFileSync(path.join(f.root, peerPath), 'Disjoint peer source\n');
  const peerInput = f.preparePeerAdmission('initial-peer-journal', [peerPath]);
  const peerIntakePath = '.agent/work/initial-peer-journal/local-session-intake.json';
  writeFileSync(
    path.join(f.root, peerIntakePath),
    canonicalJson({
      schema: 'VidaLocalSessionIntake/v1',
      work_item: peerInput.workItem,
      native_session_handle: peerInput.nativeSessionHandle,
      scope_path: peerInput.scopePath,
      acceptance_path: peerInput.acceptancePath,
      source_authorization_path: peerInput.sourceAuthorizationPath,
      runtime_code_paths: peerInput.runtimeCodePaths,
      route: peerInput.route,
      risk: peerInput.risk,
      change_kind: peerInput.changeKind,
    }),
  );
  admitLocalSessionWork({ ...peerInput, intakePath: peerIntakePath });
  const peerIdentity = { ...f.identity, work_id: peerInput.context.work_id };
  peerBridge = await MastraSessionBridge.open({
    repositoryRoot: f.root,
    config: f.config,
    ledger: initialSourceHostLedger(f),
    projectIds: f.identity.project_ids,
    selection: peerInput.selection,
    context: peerInput.context,
    workflowId: 'task_execution',
    workspaceId: host.workspaceId,
  });
  setPeerBridge(peerBridge);
  const peerEngine = await peerBridge.start();
  const peerJournal = requiredValue(host.readWorkSessionJournal(peerIdentity), 'Disjoint peer native Journal');
  const peerHost = readPresentSnapshot(host, peerIdentity);
  expect(peerJournal.state.work_id).toBe(peerIdentity.work_id);
  expect(peerJournal.state.run_id).toBe(peerEngine.run_id);
  expect(peerJournal.state.source_scope).toBeNull();
  expect(peerJournal.state.completed).toEqual([]);
  expect(peerJournal.state.items.map((item) => item.request)).toEqual([...peerEngine.requests]);

  for (const peerItem of peerJournal.state.items) {
    expect(peerItem.issue_id).toBeNull();
    expect(peerItem.observation).toBeNull();
    expect(peerItem.host_reservation).toBeUndefined();
  }

  await peerBridge.close();
  peerBridge = undefined;
  setPeerBridge(undefined);

  if (performance.now() >= deadline) throw new Error('Unknown repair peer preparation exceeded its case deadline');

  return { peerEngine, peerHost, peerIdentity, peerJournal };
}

async function issueRepairStage(deadline: number, resources: IssuedRepairResources) {
  const f = await createInitialSourceWorkFixture({
    onRoot: (created) => console.info('Unknown authority repair fixture root: ' + created),
  });

  resources.fixture = f;
  setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
  resources.clockHeld = true;
  await prepareInitialSourceFrontier(f, 'writer');

  if (performance.now() >= deadline) throw new Error('Unknown repair preparation exceeded its case deadline');
  const issued = await issueInitialSourceFixtureWriter(f);

  if (performance.now() >= deadline) throw new Error('Unknown repair reservation exceeded its case deadline');
  const host = initialSourceHostStore(f);
  let database = initialSourceHostDatabase(f);
  const governance = () => orderedGovernanceRows(database);

  const history = () =>
    database
      .query<InitialSourceHistoryRow, [string, string]>(
        'SELECT payload,digest FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .get(host.workspaceId, f.identity.work_id) ?? null;

  const renewal = renewIssuedWriterLease(f, host, database, governance, history, deadline);

  const peer = await admitDisjointPeerFixture(f, host, deadline, (bridge) => {
    resources.peerBridge = bridge;
  });

  return {
    f,
    deadline,
    issued,
    host,
    get db() {
      return database;
    },
    set db(value: Database) {
      database = value;
    },
    governance,
    history,
    ...renewal,
    ...peer,
  };
}

export type IssuedRepairStage = Awaited<ReturnType<typeof issueRepairStage>>;

export async function withIssuedRepairStage(run: (stage: IssuedRepairStage) => Promise<void> | void) {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  const resources: IssuedRepairResources = { clockHeld: false };

  await withInitialSourceCleanup(
    async () => {
      const stage = await issueRepairStage(deadline, resources);

      await run(stage);

      if (performance.now() >= deadline) throw new Error('Unknown repair body exceeded its case deadline');
    },
    async () => {
      await withInitialSourceCleanup(
        async () => {
          await withInitialSourceCleanup(
            async () => {
              if (resources.peerBridge) await resources.peerBridge.close();
            },
            async () => {
              if (resources.fixture) await resources.fixture.close();
            },
            'Unknown authority repair bridge cleanup',
          );
        },
        () => {
          if (resources.clockHeld) setSystemTime();
        },
        'Unknown authority repair clock restoration',
      );

      if (resources.fixture)
        console.error('Expected UNKNOWN authority repair fixture retained: ' + resources.fixture.root);

      if (performance.now() >= deadline) throw new Error('Unknown repair cleanup exceeded its case deadline');
    },
    'Unknown authority repair fixture',
  );
}

export function corruptToLegacyBaseline(stage: IssuedRepairStage) {
  const { f, issued, host, governance, history, peerHost, peerIdentity } = stage;
  const db = stage.db;

  const before = readPresentSnapshot(host, f.identity);
  const journal = host.readWorkSessionJournal(f.identity);

  if (!journal) throw new Error('Unknown repair native Journal is missing');
  const item = journal.state.items[0];
  const reservation = item?.host_reservation;

  if (!item || !reservation?.authorization) throw new Error('Unknown repair protected native reservation is missing');
  expect(journal.state.items).toHaveLength(1);
  expect(item.issue_id).toBe(issued.writer.issue_id);
  expect(item.observation).toBeNull();
  expect(reservation.approvalAction).toBe('source.write');
  expect(reservation.authorization.approval?.status).toBe('commit_unknown');
  const approval = reservation.authorization.approval;

  if (!approval) throw new Error('Unknown repair native approval is missing');

  const approvalRow = db
    .query<PayloadSqlRow, [string, string, string]>(
      "SELECT payload FROM agent_host_governance WHERE workspace_id=? AND store_id=? AND kind='approval' AND record_key=?",
    )
    .get(host.workspaceId, approval.store_id, canonicalJsonDigest(approval.binding));

  if (!approvalRow) throw new Error('Unknown repair persisted approval is missing');
  expect(canonicalJson(parseJsonRecord(approvalRow.payload))).toBe(canonicalJson(approval));
  expect(reservation.receipt.attempt.attempt_id).toBe(issued.hostAttemptId);
  expect(reservation.receipt.attempt).toMatchObject({
    status: 'started',
    result: null,
    result_digest: null,
    reconciliation: null,
  });
  expect(reservation.authorization.receipt.attempt).toEqual(reservation.receipt.attempt);
  expect(
    before.work.execution.assignment_attempts.find((attempt) => attempt.attempt_id === issued.hostAttemptId),
  ).toEqual(reservation.receipt.attempt);
  const legacyWork = parseJsonRecord(canonicalJson(before.work));
  const legacyJournal = parseJsonRecord(canonicalJson(journal.state));

  const legacyAttempts = arrayAt(recordAt(legacyWork, 'execution'), 'assignment_attempts').filter(
    (attempt) => isPlainRecord(attempt) && attempt.attempt_id === issued.hostAttemptId,
  );

  expect(legacyAttempts).toHaveLength(1);
  stripFixtureAssignmentAuthority(firstOf(legacyAttempts, 'unknown repair assignment'));
  const rawItem = firstOf(arrayAt(legacyJournal, 'items'), 'unknown repair Journal item');

  if (!isPlainRecord(rawItem)) throw new Error('Unknown repair Journal item is not a record');
  const rawReservation = recordAt(rawItem, 'host_reservation');
  stripFixtureAssignmentAuthority(recordAt(rawReservation, 'receipt').attempt);
  stripFixtureAssignmentAuthority(recordAt(recordAt(rawReservation, 'authorization'), 'receipt').attempt);
  const retainedGovernance = governance();
  expect(retainedGovernance.length).toBeGreaterThan(0);
  const retainedHistory = history();

  if (!retainedHistory) throw new Error('Unknown repair native initial Source history is missing');
  const request = { operationId: 'native-unknown-authority-repair' };
  expect(
    db
      .query(
        "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='work' AND revision=? AND digest=?",
      )
      .run(
        canonicalJson(legacyWork),
        canonicalJsonDigest(legacyWork),
        host.workspaceId,
        before.workVersion.revision,
        before.workVersion.digest,
      ).changes,
  ).toBe(1);
  const currentJournalRows = readFixtureHostRows(db);
  const currentJournalInspection = host.repairCorrectionGeneration({ ...request, mode: 'inspect' });
  expect(currentJournalInspection.changed_work).toHaveLength(1);
  expect(currentJournalInspection.changed_journals).toBe(0);
  expect(readFixtureHostRows(db)).toEqual(currentJournalRows);
  expect(governance()).toEqual(retainedGovernance);
  expect(history()).toEqual(retainedHistory);
  expect(db.query("SELECT name FROM sqlite_master WHERE name='agent_host_work_state_repair'").get()).toBeNull();
  expect(db.inTransaction).toBe(false);
  expect(
    replaceSessionLedgerRow(
      db,
      canonicalJson(legacyJournal),
      canonicalJsonDigest(legacyJournal),
      host.workspaceId,
      f.identity.work_id,
      journal.version.revision,
      journal.version.digest,
    ).changes,
  ).toBe(1);
  const retained = readFixtureHostRows(db);
  const peerWorkPayload = canonicalJson(peerHost.work);

  const peerWorkRow = requiredValue(
    retained.host.find((row) => row.kind === 'work' && row.payload === peerWorkPayload),
    'disjoint peer native Work row',
  );

  const peerJournalRow = requiredValue(
    retained.journal.find((row) => row.work_id === peerIdentity.work_id && row.attempt === 1),
    'disjoint peer native Journal row',
  );

  const peerRows = () => ({
    work: stage.db
      .query("SELECT * FROM agent_host_state WHERE workspace_id=? AND kind='work' AND id=?")
      .get(host.workspaceId, peerWorkRow.id),
    journal: stage.db
      .query('SELECT * FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1')
      .get(host.workspaceId, peerIdentity.work_id),
  });

  const retainedPeerRows = { work: peerWorkRow, journal: peerJournalRow };
  expect(peerRows()).toEqual(retainedPeerRows);
  expect(governance()).toEqual(retainedGovernance);
  expect(() => host.readHostStateSnapshot(f.identity)).toThrow('work record must match current WorkState/v1');
  expect(() => host.repairRequestTransitionFields({ ...request, mode: 'inspect' })).toThrow(
    'request transition cannot repair assignment authority',
  );
  expect(history()).toEqual(retainedHistory);

  const ledgerRow = requiredValue(
    retained.host.find((row) => row.kind === 'ledger'),
    'unknown repair ledger row',
  );

  const owner = requiredValue(
    before.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(before.work).ticket_id),
    'unknown repair owner ticket',
  );

  const peerOwner = requiredValue(
    before.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(peerHost.work).ticket_id),
    'disjoint peer owner ticket',
  );

  const ownedFile = requiredValue(
    owner.exclusive_resources.find((resource) => resource.startsWith('file:')),
    'unknown repair owned Source',
  );

  const disjoint = 'file:fixture-disjoint-repair.ts';

  const retainedJournal = requiredValue(
    retained.journal.find((row) => row.work_id === f.identity.work_id && row.attempt === 1),
    'unknown repair Journal preimage',
  );

  return {
    before,
    disjoint,
    journal,
    legacyJournal,
    legacyWork,
    ledgerRow,
    ownedFile,
    owner,
    peerJournalRow,
    peerOwner,
    peerRows,
    peerWorkRow,
    request,
    retained,
    retainedGovernance,
    retainedHistory,
    retainedJournal,
    retainedPeerRows,
  };
}

export type LegacyRepairBaseline = ReturnType<typeof corruptToLegacyBaseline>;

export function expectJournalCustodyVariantsDenied(stage: IssuedRepairStage, baseline: LegacyRepairBaseline) {
  const { f, host, governance, history } = stage;
  const db = stage.db;
  const { request, retained, retainedGovernance, retainedHistory, retainedJournal } = baseline;

  for (const variant of [
    { kind: 'receipt', message: 'receipt' },
    { kind: 'receipt-attempt', message: 'attempt' },
    { kind: 'authorization', message: 'interrupted repair issue, authorization, or owner binding differs' },
    { kind: 'item', message: 'Mastra session ledger item shape is invalid' },
    { kind: 'items', message: 'Mastra session ledger items are invalid' },
    { kind: 'completed', message: 'Mastra completed waves are invalid' },
    { kind: 'completed-wave', message: 'Mastra completed wave shape is invalid' },
  ]) {
    const changed = parseJsonRecord(retainedJournal.payload);

    if (variant.kind === 'items' || variant.kind === 'completed') changed[variant.kind] = null;
    else if (variant.kind === 'completed-wave') arrayAt(changed, 'completed').push(null);
    else {
      const changedItems = arrayAt(changed, 'items');

      if (variant.kind === 'item') changedItems[0] = null;
      else {
        const changedItem = firstOf(changedItems, 'unknown repair corrupted Journal item');

        if (!isPlainRecord(changedItem)) throw new Error('Unknown repair Journal item is not a record');
        const changedReservation = recordAt(changedItem, 'host_reservation');

        if (variant.kind === 'receipt-attempt') recordAt(changedReservation, 'receipt').attempt = null;
        else changedReservation[variant.kind] = null;
      }
    }

    const payload = canonicalJson(changed),
      digest = canonicalJsonDigest(changed);

    expect(
      replaceSessionLedgerRow(
        db,
        payload,
        digest,
        host.workspaceId,
        f.identity.work_id,
        retainedJournal.revision,
        retainedJournal.digest,
      ).changes,
    ).toBe(1);
    let failure: { error: unknown } | undefined;

    try {
      expect(() => host.repairCorrectionGeneration({ ...request, mode: 'inspect' })).toThrow(variant.message);
      expect(readFixtureHostRows(db)).toEqual({
        ...retained,
        journal: retained.journal.map((row) => (row === retainedJournal ? { ...row, payload, digest } : row)),
      });
      expect(governance()).toEqual(retainedGovernance);
      expect(history()).toEqual(retainedHistory);
      expect(db.query("SELECT name FROM sqlite_master WHERE name='agent_host_work_state_repair'").get()).toBeNull();
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            expect(
              replaceSessionLedgerRow(
                db,
                retainedJournal.payload,
                retainedJournal.digest,
                host.workspaceId,
                f.identity.work_id,
                retainedJournal.revision,
                digest,
              ).changes,
            ).toBe(1);
            expect(readFixtureHostRows(db)).toEqual(retained);
          },
        ],
        failure,
      );
    }
  }
}

export function expectFifoIntentVariantsDenied(stage: IssuedRepairStage, baseline: LegacyRepairBaseline) {
  const { host, governance, history } = stage;
  const db = stage.db;

  const { before, disjoint, ledgerRow, ownedFile, owner, request, retained, retainedGovernance, retainedHistory } =
    baseline;

  for (const variant of [
    { kind: 'earlier-disjoint', earlier: true, resource: disjoint, denied: false },
    { kind: 'earlier-overlap', earlier: true, resource: ownedFile, denied: true },
    { kind: 'earlier-case', earlier: true, resource: 'file:' + ownedFile.slice(5).toUpperCase(), denied: true },
    { kind: 'later-overlap', earlier: false, resource: ownedFile, denied: false },
  ]) {
    // Unactivated exclusive intent is valid; repair applies its stricter queued-intent FIFO guard.
    const waiter: CoordinationTicket = {
      ...owner,
      ticket_id: 'fixture:' + variant.kind,
      work_id: 'fixture-fifo-waiter',
      thread_id: 'fixture:fifo-waiter',
      generation: 1,
      sequence: variant.earlier ? 1 : before.ledger.next_sequence + 1,
      contour_keys: [variant.resource],
      exclusive_resources: [variant.resource],
      status: 'queued',
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: [],
      created_at: new Date().toISOString(),
    };

    const controlled: CoordinationLedger = {
      ...before.ledger,
      next_sequence: before.ledger.next_sequence + 2,
      tickets: [...before.ledger.tickets.map((ticket) => ({ ...ticket, sequence: ticket.sequence + 1 })), waiter],
    };

    const validated = validateCoordinationLedgerV1(controlled, { currentTimeMs: Date.now() });
    expect(validated.ok).toBe(true);

    const payload = canonicalJson(controlled),
      digest = canonicalJsonDigest(controlled);

    expect(
      db
        .query(
          "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND revision=? AND digest=?",
        )
        .run(payload, digest, host.workspaceId, ledgerRow.revision, ledgerRow.digest).changes,
    ).toBe(1);
    let failure: { error: unknown } | undefined;

    try {
      if (variant.denied)
        expect(() => host.repairCorrectionGeneration({ ...request, mode: 'inspect' })).toThrow(
          'earlier FIFO Source owner is waiting for the resource',
        );
      else {
        const inspected = host.repairCorrectionGeneration({ ...request, mode: 'inspect' });
        expect(inspected.changed_work).toHaveLength(1);
        expect(inspected.changed_journals).toBe(1);
      }

      expect(readFixtureHostRows(db)).toEqual({
        ...retained,
        host: retained.host.map((row) => (row.kind === 'ledger' ? { ...row, payload, digest } : row)),
      });
      expect(governance()).toEqual(retainedGovernance);
      expect(history()).toEqual(retainedHistory);
      expect(db.query("SELECT name FROM sqlite_master WHERE name='agent_host_work_state_repair'").get()).toBeNull();
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            expect(
              db
                .query(
                  "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND revision=? AND digest=?",
                )
                .run(ledgerRow.payload, ledgerRow.digest, host.workspaceId, ledgerRow.revision, digest).changes,
            ).toBe(1);
            expect(readFixtureHostRows(db)).toEqual(retained);
          },
        ],
        failure,
      );
    }
  }
}

export function expectHistoryDriftVariantsDenied(stage: IssuedRepairStage, baseline: LegacyRepairBaseline) {
  const { f, host, governance, history } = stage;
  const db = stage.db;
  const { request, retained, retainedGovernance, retainedHistory } = baseline;

  for (const kind of ['missing', 'changed'] as const) {
    if (kind === 'missing')
      db.query(
        'DELETE FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
      ).run(host.workspaceId, f.identity.work_id);
    else {
      const changed = parseJsonRecord(retainedHistory.payload);
      recordAt(recordAt(changed, 'successor_work'), 'binding').work_source_revision = 'f'.repeat(64);
      db.query(
        'UPDATE agent_host_initial_source_continuation SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
      ).run(canonicalJson(changed), canonicalJsonDigest(changed), host.workspaceId, f.identity.work_id);
    }

    try {
      expect(() => host.repairCorrectionGeneration({ ...request, mode: 'inspect' })).toThrow();
      expect(readFixtureHostRows(db)).toEqual(retained);
      expect(governance()).toEqual(retainedGovernance);
      expect(db.query("SELECT name FROM sqlite_master WHERE name='agent_host_work_state_repair'").get()).toBeNull();
    } finally {
      db.query(
        'INSERT OR REPLACE INTO agent_host_initial_source_continuation (workspace_id,work_id,attempt,payload,digest) VALUES(?,?,1,?,?)',
      ).run(host.workspaceId, f.identity.work_id, retainedHistory.payload, retainedHistory.digest);
    }

    expect(history()).toEqual(retainedHistory);
  }
}

function withControlledRepairJournalFailure(db: Database, run: () => void) {
  db.exec(
    "CREATE TEMP TRIGGER deny_unknown_repair_journal BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT, 'controlled unknown repair journal failure'); END",
  );

  try {
    run();
  } finally {
    db.exec('DROP TRIGGER deny_unknown_repair_journal');
  }
}

export function planAndApplyUnknownRepair(stage: IssuedRepairStage, baseline: LegacyRepairBaseline) {
  const { f, host, governance, history } = stage;
  const db = stage.db;

  const { before, journal, peerRows, request, retained, retainedGovernance, retainedHistory, retainedPeerRows } =
    baseline;

  const inspected = host.repairCorrectionGeneration({ ...request, mode: 'inspect' });
  expect(inspected.changed_work).toHaveLength(1);
  expect(inspected.changed_journals).toBe(1);
  expect(readFixtureHostRows(db)).toEqual(retained);
  expect(governance()).toEqual(retainedGovernance);
  const planned = host.repairCorrectionGeneration({ ...request, mode: 'plan', actor: 'fixture:unknown-repair' });
  expect(planned.status).toBe('planned');
  expect(readFixtureHostRows(db)).toEqual(retained);

  const repairRows = () =>
    db
      .query('SELECT * FROM agent_host_work_state_repair WHERE workspace_id=? AND operation_id=?')
      .all(host.workspaceId, request.operationId);

  const retainedRepair = repairRows();
  withControlledRepairJournalFailure(db, () => {
    expect(() => host.repairCorrectionGeneration({ ...request, mode: 'apply' })).toThrow(
      'controlled unknown repair journal failure',
    );
    expect(readFixtureHostRows(db)).toEqual(retained);
    expect(governance()).toEqual(retainedGovernance);
    expect(history()).toEqual(retainedHistory);
    expect(repairRows()).toEqual(retainedRepair);
  });

  const applied = host.repairCorrectionGeneration({ ...request, mode: 'apply' });
  expect(applied.status).toBe('applied');
  expect(peerRows()).toEqual(retainedPeerRows);
  const after = readPresentSnapshot(host, f.identity);
  expect(after.work.execution).toEqual(before.work.execution);
  expect(after.work.lease).toEqual(before.work.lease);
  expect(after.ledger).toEqual(before.ledger);
  expect(after.workVersion.revision).toBe(before.workVersion.revision + 1);
  expect(host.readWorkSessionJournal(f.identity)?.state).toEqual(journal.state);
  expect(governance()).toEqual(retainedGovernance);

  return { after, applied };
}

async function reopenUnknownRepairFixture(stage: IssuedRepairStage) {
  const f = stage.f;

  await f.close();
  f.ledger = openConfiguredMastraSessionLedger(f.root);
  f.database = f.ledger.sessionProducerBinding().database;
  f.store = f.ledger.hostState;
  stage.db = initialSourceHostDatabase(f);

  return initialSourceHostStore(f);
}

export async function reopenAndVerifyUnknownRepair(
  stage: IssuedRepairStage,
  baseline: LegacyRepairBaseline,
  appliedState: ReturnType<typeof planAndApplyUnknownRepair>,
) {
  const { f, history, peerHost, peerIdentity, peerJournal, governance } = stage;
  const { before, journal, peerRows, request, retainedGovernance, retainedHistory, retainedPeerRows } = baseline;
  const { after, applied } = appliedState;
  const reopened = await reopenUnknownRepairFixture(stage);

  expect(reopened.readHostStateSnapshot(f.identity)).toEqual(after);
  expect(reopened.repairCorrectionGeneration({ ...request, mode: 'resume' })).toEqual(applied);
  const restored = reopened.repairCorrectionGeneration({ ...request, mode: 'restore' });
  expect(restored.status).toBe('restored');
  const final = readPresentSnapshot(reopened, f.identity);
  expect(final.work.execution).toEqual(before.work.execution);
  expect(final.work.lease).toEqual(before.work.lease);
  expect(final.ledger).toEqual(before.ledger);
  expect(reopened.readWorkSessionJournal(f.identity)?.state).toEqual(journal.state);
  expect(governance()).toEqual(retainedGovernance);
  expect(history()).toEqual(retainedHistory);
  expect(reopened.repairCorrectionGeneration({ ...request, mode: 'restore' })).toEqual(restored);
  expect(peerRows()).toEqual(retainedPeerRows);
  expect(reopened.readHostStateSnapshot(peerIdentity)).toEqual(peerHost);
  expect(reopened.readWorkSessionJournal(peerIdentity)).toEqual(peerJournal);
}
