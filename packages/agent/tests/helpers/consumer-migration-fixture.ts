import type { Database } from 'bun:sqlite';
import type { HostStateStore } from '../../src/host-state.ts';
import { approvalBinding } from './host-state-test-shared.ts';

export function consumeApprovalCounting(store: HostStateStore, onConsume: () => void) {
  return store.consumeApproval('approvals', approvalBinding(), async () => {
    onConsume();
  });
}

export function consumerMigrationRow(database: Database, workspace: string, operationId: string) {
  const query = database.query<{ payload: string; digest: string }, [string, string]>(
    'SELECT payload,digest FROM agent_host_consumer_migration WHERE workspace_id=? AND operation_id=?',
  );

  return query.get(workspace, operationId);
}
