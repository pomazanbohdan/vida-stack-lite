import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';

const tables = [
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

function hasLedgerRolloverSchema(database: Database): boolean {
  const names = tables.map(({ name }) => name);
  const markers = names.map(() => '?').join(',');

  assertNoTemporaryShadow(database, names, markers);

  const rows = database
    .query<{ name: string; sql: string | null }, string[]>(
      `SELECT name, sql FROM main.sqlite_schema
       WHERE (name COLLATE NOCASE IN (${markers}) OR tbl_name COLLATE NOCASE IN (${markers}))
         AND (type = 'table' OR sql IS NOT NULL)`,
    )
    .all(...names, ...names);

  if (rows.length === 0) return false;

  if (
    rows.length !== tables.length ||
    tables.some((table) => !rows.some((row) => row.name === table.name && row.sql === table.sql))
  )
    throw new Error('Ledger rollover schema differs from the bundle');

  return true;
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

export function installLedgerRolloverSchemaOnCopy(database: Database, beforeimageDigest: string): void {
  if (database.inTransaction)
    throw new Error('Ledger rollover schema installation requires an independent transaction');

  database
    .transaction(() => {
      const currentDigest = createHash('sha256').update(database.serialize()).digest('hex');

      if (currentDigest !== beforeimageDigest) throw new Error('Ledger rollover SQLite beforeimage differs');

      for (const table of hostTables) assertExactHostTable(database, table);

      if (hasLedgerRolloverSchema(database)) return;

      for (const table of tables) database.exec(table.sql);
      assertLedgerRolloverSchema(database);
    })
    .immediate();
}
