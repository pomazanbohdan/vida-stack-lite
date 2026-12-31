import { HostStateError } from '../orchestration/host-state-error.js';
import type { Database } from 'bun:sqlite';
import { sha256Hex } from '../contracts/check-primitives.js';
import {
  coordinationLedgerWrite,
  LedgerAdmissionRefusal,
  LedgerCapacityError,
  validateCoordinationLedgerV1,
} from '../contracts/envelopes.js';
import { readWorkspaceStateSqlRow } from './host-persisted-row.js';

const tables = [
  {
    name: 'agent_host_ledger_drain',
    sql: 'CREATE TABLE agent_host_ledger_drain (workspace_id TEXT NOT NULL PRIMARY KEY)',
  },
  {
    name: 'agent_host_ledger_rollover_pending',
    sql: 'CREATE TABLE agent_host_ledger_rollover_pending (workspace_id TEXT NOT NULL PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL)',
  },
  {
    name: 'agent_host_ledger_archive',
    sql: 'CREATE TABLE agent_host_ledger_archive (workspace_id TEXT NOT NULL, archived_revision INTEGER NOT NULL, archived_digest TEXT NOT NULL, operation_id TEXT NOT NULL, ledger_bytes BLOB NOT NULL, receipt_payload TEXT NOT NULL, receipt_digest TEXT NOT NULL, PRIMARY KEY (workspace_id, archived_revision), UNIQUE (workspace_id, operation_id))',
  },
  {
    name: 'agent_host_ledger_archive_locator',
    sql: 'CREATE TABLE agent_host_ledger_archive_locator (workspace_id TEXT NOT NULL, kind TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, run_id TEXT NOT NULL, work_revision INTEGER NOT NULL, operation_id TEXT NOT NULL, archived_revision INTEGER NOT NULL, archived_digest TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (workspace_id, kind, work_id, attempt, run_id, work_revision))',
  },
] as const;

const hostTables = [
  {
    name: 'agent_host_state',
    sql: 'CREATE TABLE agent_host_state (workspace_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (workspace_id, kind, id))',
  },
  {
    name: 'agent_host_maintenance',
    sql: 'CREATE TABLE agent_host_maintenance (workspace_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL)',
  },
] as const;

function assertNoTemporaryShadow(database: Database, names: string[], markers: string): void {
  const shadow = database
    .query<{ name: string }, string[]>(`SELECT name FROM temp.sqlite_schema WHERE name COLLATE NOCASE IN (${markers})`)
    .get(...names);

  if (shadow) throw new Error('Ledger rollover schema is shadowed by a temporary object');
}

const rolloverNames = tables.map(({ name }) => name);
const markers = rolloverNames.map(() => '?').join(',');

const schemaProbe = `SELECT 1 AS shadow, name, NULL AS sql FROM temp.sqlite_schema
  WHERE name COLLATE NOCASE IN (${markers})
  UNION ALL
  SELECT 0 AS shadow, name, sql FROM main.sqlite_schema
  WHERE (name COLLATE NOCASE IN (${markers}) OR tbl_name COLLATE NOCASE IN (${markers}))
    AND (type = 'table' OR sql IS NOT NULL)`;

export function hasLedgerRolloverSchema(database: Database): boolean {
  const rows = database
    .query<{ shadow: number; name: string; sql: string | null }, string[]>(schemaProbe)
    .all(...rolloverNames, ...rolloverNames, ...rolloverNames);

  if (rows.length === 0) return false;

  if (rows.some((row) => row.shadow)) throw new Error('Ledger rollover schema is shadowed by a temporary object');

  if (
    rows.length !== tables.length ||
    tables.some((table) => !rows.some((row) => row.name === table.name && row.sql === table.sql))
  )
    throw new Error('Ledger rollover schema differs from the bundle');

  return true;
}

export function ledgerDrainActive(database: Database, workspaceId: string): boolean {
  return (
    hasLedgerRolloverSchema(database) &&
    database.query('SELECT 1 FROM main.agent_host_ledger_drain WHERE workspace_id=?').get(workspaceId) !== null
  );
}

export function stopLedgerAdmission(database: Database, workspaceId: string) {
  database
    .query('INSERT INTO main.agent_host_ledger_drain (workspace_id) VALUES (?) ON CONFLICT DO NOTHING')
    .run(workspaceId);

  if (!ledgerDrainActive(database, workspaceId))
    throw new HostStateError('Ledger drain marker missing after admission stop');
}

// Bun nests the candidate under a savepoint. Keep the outer writer lock through rollback and marker commit.
export function runLedgerCandidate<T>(database: Database, workspaceId: string, operation: () => T) {
  try {
    return { value: database.transaction(operation)() };
  } catch (error) {
    if (!(error instanceof LedgerAdmissionRefusal) || !database.inTransaction) throw error;

    stopLedgerAdmission(database, workspaceId);

    return { refusal: error };
  }
}

export function unwrapLedgerCandidate<T>(result: { value: T } | { refusal: LedgerAdmissionRefusal }): T {
  if ('refusal' in result) throw result.refusal;

  return result.value;
}

export function assertLedgerAdmissionOpen(database: Database, workspaceId: string): void {
  if (ledgerDrainActive(database, workspaceId)) throw new Error('Ledger admission stopped until rollover');
}

function assertExactHostTable(database: Database, table: (typeof hostTables)[number]): void {
  assertNoTemporaryShadow(database, [table.name], '?');

  const rows = database
    .query<{ sql: string | null }, [string]>("SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?")
    .all(table.name);

  if (rows.length !== 1 || rows[0]?.sql !== table.sql)
    throw new Error(`Ledger rollover requires the exact ${table.name} schema`);
}

export function assertLedgerRolloverSchema(database: Database): void {
  if (!hasLedgerRolloverSchema(database)) throw new Error('Ledger rollover schema is unavailable');
}

function requiresInitialDrain(database: Database, workspaceId: string): boolean {
  const row = readWorkspaceStateSqlRow(database, workspaceId, 'ledger', 'shared');

  if (!row) throw new Error('Missing shared Ledger during rollover installation');
  const result = validateCoordinationLedgerV1(row.value);

  if (!result.ok || result.ledger.workspace_id !== workspaceId || result.ledger.revision !== row.revision)
    throw new Error('Ledger content, workspace or revision differs during rollover installation');

  try {
    return coordinationLedgerWrite(result.ledger, null).exhausted;
  } catch (error) {
    if (error instanceof LedgerCapacityError) return true;
    throw error;
  }
}

function initializeDrainMarkers(database: Database) {
  const heads = database.query<{ workspace_id: string }, []>(
    "SELECT workspace_id FROM main.agent_host_state WHERE kind='ledger' AND id='shared'",
  );

  const stop = database.query('INSERT INTO main.agent_host_ledger_drain (workspace_id) VALUES (?)');

  for (const { workspace_id } of heads.iterate()) {
    if (requiresInitialDrain(database, workspace_id)) stop.run(workspace_id);
  }
}

export function installLedgerRolloverSchemaOnCopy(database: Database, beforeimageDigest: string): void {
  if (database.inTransaction)
    throw new Error('Ledger rollover schema installation requires an independent transaction');

  database
    .transaction(() => {
      const currentDigest = sha256Hex(database.serialize());

      if (currentDigest !== beforeimageDigest) throw new Error('Ledger rollover SQLite beforeimage differs');

      for (const table of hostTables) assertExactHostTable(database, table);

      if (hasLedgerRolloverSchema(database)) return;

      for (const table of tables) database.exec(table.sql);
      assertLedgerRolloverSchema(database);
      initializeDrainMarkers(database);
    })
    .immediate();
}
