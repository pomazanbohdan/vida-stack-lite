import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { expect, spyOn } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { openRolloverReader } from '../../src/config/host-ledger-archive.ts';
import { coordinationLedgerJson, type CoordinationLedger } from '../../src/contracts/envelopes.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { randomUUID } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, type StateVersion as Version } from '../../src/host-state.ts';
import type { MaintenanceFenceReceipt } from '../../src/orchestration/maintenance-fence.ts';

export function fixtureDrain(database: Database, workspaceId: string) {
  installLedgerRolloverSchemaOnCopy(database, sha256Hex(database.serialize()));
  database.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(workspaceId);

  return () => database.query('DELETE FROM agent_host_ledger_drain WHERE workspace_id=?').run(workspaceId);
}

export function readRolloverRows(database: Database) {
  return {
    archive: database.query('SELECT * FROM agent_host_ledger_archive').all(),
    locator: database.query('SELECT * FROM agent_host_ledger_archive_locator').all(),
    state: database.query('SELECT * FROM agent_host_state ORDER BY kind,id').all(),
  };
}

export async function assertMissingArchiveRefused(
  database: Database,
  store: HostStateStore,
  receipt: MaintenanceFenceReceipt,
  head: Version,
) {
  const { workspace_id, binding } = receipt.fence;
  const operation = binding.operation_id;
  const foreign = workspace_id === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
  database.exec('CREATE TEMP TABLE saved_archive AS SELECT * FROM main.agent_host_ledger_archive');

  const removed = database
    .query('DELETE FROM main.agent_host_ledger_archive WHERE workspace_id=? AND operation_id=?')
    .run(workspace_id, operation);

  expect(removed.changes).toBe(1);
  const before = sha256Hex(database.serialize());
  database
    .transaction(() => {
      expect(openRolloverReader(database, foreign).readReceipt(operation)).toBeUndefined();
      expect(openRolloverReader(database, workspace_id).readReceipt('unrelated')).toBeUndefined();
    })
    .deferred();
  expect(() => store.preflightLedgerRolloverFence(binding)).toThrow(/locator references a missing archive/);
  await expect(store.releaseMaintenanceFence(receipt)).rejects.toThrow(/stale or forged/);
  expect(() => store.commitLedgerRollover(receipt, head)).toThrow(/locator references a missing archive/);
  expect(store.readMaintenanceFence()).toEqual(receipt.fence);
  expect(sha256Hex(database.serialize())).toBe(before);
  database.exec('CREATE TEMP TABLE saved_fence AS SELECT * FROM main.agent_host_maintenance');
  database.query('DELETE FROM main.agent_host_maintenance WHERE workspace_id=?').run(workspace_id);
  expect(() => store.preflightLedgerRolloverFence(binding)).toThrow(/fence missing/);
  database
    .query('INSERT INTO main.agent_host_maintenance SELECT * FROM temp.saved_fence WHERE workspace_id=?')
    .run(workspace_id);
  database.exec('DROP TABLE temp.saved_fence');
  database
    .query(
      'INSERT INTO main.agent_host_ledger_archive SELECT * FROM temp.saved_archive WHERE workspace_id=? AND operation_id=?',
    )
    .run(workspace_id, operation);
  database.exec('DROP TABLE temp.saved_archive');
}

export function assertReacquiredRights(
  ledger: CoordinationLedger,
  successor: CoordinationLedger,
  ticket: CoordinationLedger['tickets'][number],
) {
  expect(ledger.revision).toBe(successor.revision + 1);
  expect(ledger.next_sequence).toBe(successor.next_sequence + 1);
  expect(ledger.tickets).toEqual([
    expect.objectContaining({
      status: 'active',
      sequence: successor.next_sequence,
      exclusive_resources: ticket.exclusive_resources,
    }),
  ]);
  expect(ledger.claims.map((claim) => claim.status)).toEqual(['active']);
}

export function pendingRolloverRows(database: Database) {
  return database.query('SELECT * FROM agent_host_ledger_rollover_pending').all();
}

/** Fail publication at each write boundary and leave the original intent for recovery. */
export async function interruptRolloverPublication(
  database: Database,
  maintenance: HostStateStore,
  receipt: MaintenanceFenceReceipt,
  head: Version,
) {
  const before = readRolloverRows(database);
  const racingRelease = maintenance.releaseMaintenanceFence(receipt);

  for (const [name, event] of [
    ['fault_locator', 'BEFORE INSERT ON agent_host_ledger_archive_locator'],
    ['fault_ledger', 'BEFORE UPDATE ON agent_host_state'],
    ['fault_pending', 'BEFORE DELETE ON agent_host_ledger_rollover_pending'],
  ] as const) {
    database.exec(`CREATE TEMP TRIGGER ${name} ${event} BEGIN SELECT RAISE(ABORT, '${name}'); END`);

    expect(() => maintenance.commitLedgerRollover(receipt, head)).toThrow(name);
    expect(readRolloverRows(database)).toEqual(before);
    database.exec(`DROP TRIGGER temp.${name}`);
    expect(pendingRolloverRows(database)).toHaveLength(1);
  }

  const intent = pendingRolloverRows(database);
  await expect(racingRelease).rejects.toThrow(/rollover pending/i);
  expect(JSON.stringify(intent)).not.toContain(receipt.token);
  await expect(maintenance.releaseMaintenanceFence(receipt)).rejects.toThrow(/rollover pending/i);
  expect(() => maintenance.consumerMigrationState(receipt, 'baseline', () => {})).toThrow(/rollover pending/i);
  expect(() => maintenance.commitLedgerRollover({ ...receipt, token: crypto.randomUUID() }, head)).toThrow(/forged/);
  const row = database.query<{ payload: string }, []>('SELECT payload FROM agent_host_ledger_rollover_pending').get()!;
  const changed = row.payload.replace(receipt.fence.binding.operation_id, 'different');
  expect(changed).not.toBe(row.payload);
  const replace = database.query('UPDATE agent_host_ledger_rollover_pending SET payload=?, digest=?');
  replace.run(changed, sha256Hex(changed));
  const mismatched = pendingRolloverRows(database);
  expect(() => maintenance.preflightLedgerRolloverFence(receipt.fence.binding)).toThrow(/rollover pending record/i);
  expect(() => maintenance.commitLedgerRollover(receipt, head)).toThrow(/rollover pending record/i);
  expect(pendingRolloverRows(database)).toEqual(mismatched);
  expect(readRolloverRows(database)).toEqual(before);
  replace.run(row.payload, sha256Hex(row.payload));
  expect(pendingRolloverRows(database)).toEqual(intent);
  expect(readRolloverRows(database)).toEqual(before);

  return row.payload;
}

/** Replay an old intent against released, unrelated held and absent maintenance fences. */
export function assertStaleIntentRefusals(
  database: Database,
  maintenance: HostStateStore,
  receipt: MaintenanceFenceReceipt,
  gate: Parameters<HostStateStore['openReconciliationGate']>[0],
  head: Version,
  payload: string,
  assertResumeDenied: () => void,
) {
  const { binding, workspace_id: workspace } = receipt.fence;
  const general = { ...binding, operation_id: 'general-maintenance' };

  const restoreIntent = () =>
    database
      .query('INSERT INTO agent_host_ledger_rollover_pending VALUES (?,?,?,?)')
      .run(workspace, head.revision, payload, sha256Hex(payload));

  function assertOrphanedIntent() {
    const generation = maintenance.readMaintenanceFence()?.generation ?? 0;
    const query = spyOn(database, 'query');

    try {
      const snapshot = maintenance.readHostStateSnapshot(gate.work[0]!.identity);
      expect(snapshot.maintenanceGeneration).toBe(generation);
      expect(
        query.mock.calls.filter(([sql]) => String(sql).includes(' FROM agent_host_maintenance WHERE')),
      ).toHaveLength(1);
    } finally {
      query.mockRestore();
    }

    const before = sha256Hex(database.serialize());

    expect(() => maintenance.assertMaintenancePlanningAuthority(general)).toThrow(/rollover pending/i);
    expect(() => maintenance.acquireMaintenanceFence(general)).toThrow(/rollover pending/i);
    expect(() => maintenance.acquireMaintenanceFenceWithRecordedToken(general, randomUUID())).toThrow(
      /rollover pending/i,
    );
    expect(() => maintenance.openReconciliationGate(gate, undefined, generation)).toThrow(/rollover pending/i);
    expect(sha256Hex(database.serialize())).toBe(before);
  }

  restoreIntent();
  expect(() => maintenance.commitLedgerRollover(receipt, head)).toThrow(/rollover pending/i);
  assertOrphanedIntent();
  assertResumeDenied();
  database.query('DELETE FROM agent_host_ledger_rollover_pending WHERE workspace_id=?').run(workspace);
  maintenance.openReconciliationGate(gate, undefined, receipt.fence.generation);
  const next = { ...binding, operation_id: 'later-rollover' };
  const observed = maintenance.preflightLedgerRolloverFence(next, receipt);
  const later = maintenance.acquireLedgerRolloverFence(next, randomUUID(), observed, receipt);
  const held = maintenance.preflightLedgerRolloverFence(next);
  restoreIntent();
  const frozen = sha256Hex(database.serialize());
  expect(() => maintenance.acquireLedgerRolloverFence(next, later.token, held)).toThrow(/rollover pending record/i);
  expect(() => maintenance.preflightLedgerRolloverFence(next)).toThrow(/rollover pending record/i);
  expect(sha256Hex(database.serialize())).toBe(frozen);
  database.query('DELETE FROM agent_host_maintenance WHERE workspace_id=?').run(workspace);
  assertOrphanedIntent();
  assertResumeDenied();
  database.query('DELETE FROM agent_host_reconciliation WHERE workspace_id=?').run(workspace);
  assertResumeDenied();
}

export async function assertPendingArtifactDenied(
  database: Database,
  root: string,
  identity: Parameters<HostStateStore['readHostStateSnapshot']>[0],
) {
  const store = rolloverStore(database, identity.project_ids, root);
  const { host, journal } = store.readWorkSessionSnapshot(identity, 1);
  const before = sha256Hex(database.serialize());
  const calls: string[] = [];

  await expect(
    store.withHistoricalNormalizationMutation({
      repositoryRoot: root,
      identity,
      attempt: 1,
      expectedWork: host.workVersion!,
      expectedLedger: host.ledgerVersion!,
      expectedJournal: journal!.version,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      action: () => {
        calls.push('action');
      },
      rollback: () => {
        calls.push('rollback');
      },
    }),
  ).rejects.toThrow(/rollover pending/i);
  expect(calls).toEqual([]);
  expect(database.inTransaction).toBe(false);
  expect(sha256Hex(database.serialize())).toBe(before);
}

function assertLocator(
  value: unknown,
): asserts value is { readonly work_version: Version; readonly journal_version: Version } {
  expect(value).toMatchObject({ schema: 'PausedReleaseArchiveLocator/v1' });
}

/** Track reads in the two rollover phases, excluding acquisition and later inspections. */
export function withRolloverReadBudget<T>(database: Database, commit: () => T, captureReads?: number): T {
  const query = spyOn(database, 'query');

  try {
    const result = commit();
    const sql = query.mock.calls.map(([statement]) => String(statement));

    const catalog = sql.filter(
      (s) =>
        s.startsWith('SELECT name FROM sqlite_master ') &&
        (s.endsWith('name=?') || s.includes('agent_host_mastra_session_ledger')),
    );

    const keyed = sql.filter((s) => s.includes(' FROM agent_host_state WHERE workspace_id=? AND kind=? AND id=?'));

    // Only Ledger checks may use a keyed state read. Work comes from the validated scan.
    expect({ catalog: catalog.length, keyed: keyed.length }).toEqual({ catalog: 2, keyed: 3 });

    if (captureReads !== undefined) {
      for (const table of ['agent_host_stopped_source_capture', 'agent_host_historical_terminal_synthesis_capture'])
        expect(sql.filter((s) => s.includes('FROM ' + table))).toHaveLength(captureReads);
    }

    return result;
  } finally {
    query.mockRestore();
  }
}

/** Maintenance authority over one disposable fixture database. */
export function rolloverStore(database: Database, projectIds: readonly string[], root?: string): HostStateStore {
  const workspaceId = database
    .query<{ workspace_id: string }, []>("SELECT workspace_id FROM agent_host_state WHERE kind='ledger'")
    .get()!.workspace_id;

  return new HostStateStore(
    database,
    workspaceId,
    undefined,
    undefined,
    undefined,
    {
      principal: 'fixture:ledger-rollover',
      projectIds: [...projectIds],
      verifyAcquisition: () => {},
      verify: (fence: MaintenanceFenceReceipt['fence']) => ({
        schema: 'MaintenanceReleaseAuthorization/v1' as const,
        principal: 'fixture:ledger-rollover',
        fence_digest: canonicalJsonDigest(fence),
        closure_digest: fence.binding.closure_digest,
        bundle_digest: fence.binding.bundle_digest,
      }),
    },
    root,
  );
}

export function acquireRolloverFence(
  store: HostStateStore,
  operationId: string,
  projectIds: readonly string[],
  terminalRequests: readonly Uint8Array[] = [],
): MaintenanceFenceReceipt {
  const binding = {
    schema: 'MaintenanceFenceBinding/v1' as const,
    project_ids: [...projectIds],
    operation_id: operationId,
    manifest_digest: 'b'.repeat(64),
    request_digest: 'c'.repeat(64),
    bindings_digest: 'd'.repeat(64),
    closure_digest: 'e'.repeat(64),
    bundle_digest: 'f'.repeat(64),
  };

  return store.acquireLedgerRolloverFence(binding, randomUUID(), null, undefined, terminalRequests);
}

export function withReleasedTicketHistory(ledger: CoordinationLedger, count = 512): CoordinationLedger {
  const owner = ledger.tickets[0];

  if (!owner) throw new Error('Ticket history requires an existing owner');

  const history = Array.from({ length: count }, (_, index) => ({
    ...owner,
    ticket_id: 'released-history-' + index,
    sequence: ledger.next_sequence + index,
    status: 'released' as const,
    active_resources: [],
    blocked_resources: [],
    claim_ids: [],
    expires_at: null,
  }));

  return {
    ...ledger,
    next_sequence: ledger.next_sequence + history.length,
    tickets: [...ledger.tickets, ...history],
  };
}

export function insertSharedLedger(database: Database, nextLedger: CoordinationLedger) {
  const payload = coordinationLedgerJson(nextLedger);
  const head = { revision: nextLedger.revision, digest: sha256Hex(payload) };
  database
    .query("INSERT INTO agent_host_state VALUES(?,'ledger','shared',?,?,?)")
    .run(nextLedger.workspace_id, head.revision, payload, head.digest);

  return head;
}

export function writeFixtureLedger(database: Database, ledger: CoordinationLedger) {
  const payload = coordinationLedgerJson(ledger);
  const digest = sha256Hex(payload);

  database
    .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger'")
    .run(ledger.revision, payload, digest, ledger.workspace_id);

  return { revision: ledger.revision, digest };
}

/** Prepend a writer admission and terminal report, then retire a queued sibling with the pause. */
export function withWriterHandoffs(ledger: CoordinationLedger): CoordinationLedger {
  const ticket = ledger.tickets[0]!,
    claim = ledger.claims[0]!,
    release = ledger.operations[0]!;

  const ids = ['owner', 'writer-ticket-one', 'execution-ticket-two', 'q'.repeat(2048), 'terminal-queued'];

  const tickets = ids.map((ticket_id, i) => ({
    ...ticket,
    ticket_id,
    sequence: i + 1,
    claim_ids: i >= 3 ? [] : ['claim-' + i],
  }));

  const claims = ids.slice(0, 3).map((ticket_id, i) => ({ ...claim, ticket_id, claim_id: 'claim-' + i }));

  const operations = [
    'writer-admission-release-writer-ticket-one',
    'source-terminal-release-execution-ticket-two-writer-ticket-one',
    release.operation_id,
    'ticket-release-' + canonicalJsonDigest([release.operation_id + '-', ids[3]]),
    'source-terminal-release-execution-ticket-two-terminal-queued',
  ].map((operation_id, i) => ({
    ...release,
    operation_id,
    ticket_id: ids[i]!,
    from_ledger_revision: ledger.revision - 1 + (i === 4 ? 1 : Math.min(i, 2)),
    to_ledger_revision: ledger.revision + (i === 4 ? 1 : Math.min(i, 2)),
  }));

  return { ...ledger, revision: ledger.revision + 2, next_sequence: 6, tickets, claims, operations };
}

export function beginFixtureRollover(database: Database, projectIds: readonly string[], operationId: string) {
  installLedgerRolloverSchemaOnCopy(database, sha256Hex(database.serialize()));
  const maintenance = rolloverStore(database, projectIds);
  const receipt = acquireRolloverFence(maintenance, operationId, projectIds);

  return { maintenance, receipt };
}

export function publishFixtureRollover(database: Database, projectIds: readonly string[], head: Version) {
  const { maintenance, receipt } = beginFixtureRollover(database, projectIds, 'rollover-fixture');

  const rollover = withRolloverReadBudget(database, () => maintenance.commitLedgerRollover(receipt, head));

  const row = database.query<{ payload: string }, []>('SELECT payload FROM agent_host_ledger_archive_locator').get();

  const locator: unknown = JSON.parse(row!.payload);
  assertLocator(locator);

  return { maintenance, receipt, rollover, locator };
}

// Fill the record budget without thousands of unrelated ticket ownership checks.
export function withDispositionHistory(ledger: CoordinationLedger, count: number): CoordinationLedger {
  const claim = ledger.claims[0];

  if (!claim) throw new Error('Disposition history requires a claim');

  return {
    ...ledger,
    dispositions: [
      ...ledger.dispositions,
      ...Array.from({ length: count }, (_, i) => ({
        schema: 'ConflictDisposition/v1' as const,
        disposition_id: 'd' + i,
        subject_kind: 'claim' as const,
        subject_id: claim.claim_id,
        kind: 'recover_expired' as const,
        decided_by: 'root',
        decision_pointer: 'd' + i,
        created_at: '2000-01-01T00:00:00.000Z',
      })),
    ],
  };
}

export function withCompetingLedgerWriter<T>(database: Database, compete: () => T, commit: () => T): T {
  const nativeQuery = database.query.bind(database);
  let contests = 0;

  const observed: typeof database.query = (sql) => {
    if (sql.startsWith('INSERT INTO main.agent_host_ledger_drain')) {
      contests++;
      expect(compete).toThrow(/locked|busy/i);
    }

    return nativeQuery(sql);
  };

  const query = spyOn(database, 'query').mockImplementation(observed);

  try {
    const winner = commit();
    expect(contests).toBe(1);

    return winner;
  } finally {
    query.mockRestore();
  }
}
