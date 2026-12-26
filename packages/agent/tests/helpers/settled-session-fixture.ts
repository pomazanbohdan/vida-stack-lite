import type {
  SessionBridgeObservation,
  SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import type { MastraLedgerItem, MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';

export function settledRequest(actionId: string): SessionBridgeRequest {
  return {
    schema: 'VidaSessionRequest/v1',
    run_id: 'settled-session-run',
    workflow_id: 'task_execution',
    wave_index: 0,
    action_id: actionId,
    assignment_index: 0,
    stage_id: 'develop_task',
    role: 'developer',
    config_digest: 'a'.repeat(64),
    scope_digest: 'b'.repeat(64),
    bindings_manifest_ref: 'c'.repeat(64),
  };
}

export function inertItem(actionId: string): MastraLedgerItem {
  return { request: settledRequest(actionId), issue_id: null, observation: null };
}

export function terminalItem(
  request: SessionBridgeRequest,
  status: SessionBridgeObservation['status'],
  issueId = '123e4567-e89b-42d3-a456-426614174000',
): MastraLedgerItem {
  return {
    request,
    issue_id: issueId,
    observation: {
      schema: 'VidaSessionObservation/v1',
      action_id: request.action_id,
      issue_id: issueId,
      agent_id: 'settled-session-fixture',
      tool_call_ref: 'local:settled-session-fixture',
      status,
      summary: 'Typed terminal ledger fixture.',
      output_digest: 'd'.repeat(64),
      evidence_refs: [],
    },
  };
}

export function settledJournal(
  items: readonly MastraLedgerItem[],
  completed: MastraSessionLedgerState['completed'] = [],
): MastraSessionLedgerState {
  return {
    schema: 'MastraSessionLedger/v1',
    workspace_id: 'settled-session-workspace',
    work_id: 'settled-session-work',
    attempt: 1,
    run_id: 'settled-session-run',
    step_id: null,
    items,
    completed,
  };
}
