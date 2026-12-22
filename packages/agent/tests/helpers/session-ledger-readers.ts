import type { Database, SQLQueryBindings } from 'bun:sqlite';
import type {
  GovernanceSqlRow,
  HostStateSqlRow,
  RevisionPayloadDigestSqlRow,
  ScalarCountRow,
  SessionLedgerSqlRow,
} from './host-state-test-shared.ts';

export type GovernanceStoreSqlRow = {
  readonly store_id: string;
  readonly generation: string;
  readonly revision: number;
  readonly digest: string;
};

export function replaceSessionLedgerRow(
  database: Database,
  payload: string,
  digest: string,
  workspaceId: string,
  workId: string,
  revision: SQLQueryBindings,
  expectedDigest: SQLQueryBindings,
) {
  return database
    .query<never, SQLQueryBindings[]>(
      'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1 AND revision=? AND digest=?',
    )
    .run(payload, digest, workspaceId, workId, revision, expectedDigest);
}

export function nativeSessionLedgerRow(database: Database, workspaceId: string, workId: string) {
  return database
    .query<RevisionPayloadDigestSqlRow, [string, string]>(
      'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .get(workspaceId, workId);
}

export function governanceCount(database: Database) {
  return database.query<ScalarCountRow, []>('SELECT count(*) AS count FROM agent_host_governance').get()?.count;
}

export function hostStateRows(database: Database): HostStateSqlRow[] {
  return database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id').all();
}

export function sessionLedgerRows(database: Database): SessionLedgerSqlRow[] {
  return database.query<SessionLedgerSqlRow, []>('SELECT * FROM agent_host_mastra_session_ledger').all();
}

export function sessionLedgerRow(database: Database) {
  return database.query<SessionLedgerSqlRow, []>('SELECT * FROM agent_host_mastra_session_ledger').get();
}

export function governanceStoreRows(database: Database) {
  return database.query<GovernanceStoreSqlRow, []>('SELECT * FROM agent_host_governance_stores').all();
}

export function hostStateRowsByWorkspace(database: Database) {
  return database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all();
}

export function orderedGovernanceRows(database: Database): GovernanceSqlRow[] {
  return database
    .query<GovernanceSqlRow, []>('SELECT * FROM agent_host_governance ORDER BY workspace_id,store_id,kind,record_key')
    .all();
}
