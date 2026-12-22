import type { Database } from 'bun:sqlite';
import type { SqliteMasterRow } from './host-state-test-shared.ts';

export function sqliteCatalogRows(database: Database) {
  return database.query<SqliteMasterRow, []>('SELECT name,sql FROM sqlite_master ORDER BY name').all();
}

export type SqliteJournalModeRow = { readonly journal_mode: string };

export function journalModeRow(database: Database) {
  return database.query<SqliteJournalModeRow, []>('PRAGMA journal_mode').get();
}

export function sqliteSchemaRows(database: Database) {
  return database.query('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();
}

export function sqliteMasterSchemaRows(database: Database) {
  return database.query('SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name').all();
}

export function taskSourceBindingOperationRows(database: Database) {
  return database.query('SELECT * FROM agent_host_task_source_binding_operation').all();
}

export function readonlyDispatchRepairRows(db: Database) {
  return db.query('SELECT generation,payload,digest FROM agent_host_readonly_dispatch_repair').all();
}

export function corruptDeliveredContinuationDigest(db: Database, workspaceId: string, workId: string) {
  return db
    .query(
      'UPDATE agent_host_delivered_work_continuation SET digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .run('0'.repeat(64), workspaceId, workId).changes;
}

export function corruptDeliveredContinuationDigestWithExpected(
  db: Database,
  digest: string,
  workspaceId: string,
  workId: string,
  expectedDigest: string,
) {
  return db
    .query(
      'UPDATE agent_host_delivered_work_continuation SET digest=? WHERE workspace_id=? AND work_id=? AND attempt=1 AND digest=?',
    )
    .run(digest, workspaceId, workId, expectedDigest).changes;
}

export type SqliteSynchronousRow = { readonly synchronous: number };

export type SqliteBusyTimeoutRow = { readonly timeout: number };

export type PayloadSqlRow = { readonly payload: string };

export type MaintenanceSqlRow = { readonly revision: number; readonly payload: string; readonly digest: string };
