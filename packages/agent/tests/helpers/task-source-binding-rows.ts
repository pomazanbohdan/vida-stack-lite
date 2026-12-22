import type { Database } from 'bun:sqlite';
import type { StateVersion } from '../../src/host-state.ts';
import type { TaskSourceBindingReport } from '../../src/orchestration/task-source-binding.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';

export function completeRetainedClose(
  f: { close(o: { retainRoot?: boolean }): void },
  completed: boolean,
  primaryFailure?: { error: unknown },
): void {
  completeOwnedCleanup(
    [
      () => {
        f.close({ retainRoot: !completed });
      },
    ],
    primaryFailure,
  );
}

export function taskSourceBindingActionVersion(database: Database, operationId: string) {
  return database
    .query<StateVersion, [string]>(
      'SELECT revision,digest FROM agent_host_task_source_binding_action WHERE operation_id=?',
    )
    .get(operationId);
}

export function workStateRepairRow(database: Database, workspaceId: string, operationId: string) {
  return database
    .query<{ payload: string; digest: string }, [string, string]>(
      'SELECT payload,digest FROM agent_host_work_state_repair WHERE workspace_id=? AND operation_id=?',
    )
    .get(workspaceId, operationId);
}

export function taskSourceBindingReport(
  request: Pick<TaskSourceBindingReport, 'operation' | 'operation_id' | 'request_id' | 'expected_host'>,
  report_id: string,
  status: TaskSourceBindingReport['status'],
  binding: TaskSourceBindingReport['binding'],
): TaskSourceBindingReport {
  return {
    schema: 'TaskSourceBindingReport/v1',
    operation: request.operation,
    operation_id: request.operation_id,
    request_id: request.request_id,
    report_id,
    expected_host: request.expected_host,
    status,
    binding,
  };
}

export function taskSourceBindingSideTables(database: Database): unknown[] {
  return database
    .query(
      "SELECT name FROM sqlite_master WHERE name IN ('agent_host_task_source_binding_action','agent_host_task_source_binding_claim')",
    )
    .all();
}
