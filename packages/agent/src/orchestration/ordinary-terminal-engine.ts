import type { AgentRuntimeConfig } from '../config/runtime-config.js';
import { readAdmittedSessionIntakeForWork } from '../config/intake-payload-boundary.js';
import { canonicalJson } from '../contracts/public-ingress.js';
import type { WorkState } from '../host-state-types.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { readSessionEngineSnapshot, type SessionEngineBinding } from './session-engine-snapshot.js';
import { workflowWorkItemSchema } from './workflow-session-reservation-contract.js';

export function requireTerminalEvidence(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error('Terminal assurance evidence: ' + detail);
}

export function ordinaryTerminalBinding(
  repositoryRoot: string,
  config: AgentRuntimeConfig,
  work: WorkState,
  state: MastraSessionLedgerState,
) {
  const runId = work.execution.run_id;
  requireTerminalEvidence(
    runId &&
      runId === state.run_id &&
      state.work_id === work.binding.lifecycle_work_id &&
      state.step_id === null &&
      state.items.length === 0 &&
      !state.corrective_execution,
    'Journal is not terminal',
  );
  const intake = readAdmittedSessionIntakeForWork(repositoryRoot, work);
  const workItem = workflowWorkItemSchema.parse(intake.work_item);
  requireTerminalEvidence(
    intake.native_session_handle === work.lease?.thread_id &&
      workItem.id === state.work_id &&
      work.binding.project_ids.length === 1 &&
      work.binding.project_ids[0] === workItem.project_id,
    'admitted work item or owner differs',
  );

  const selection = {
    team: work.binding.team_id,
    kind: workItem.canonical_kind,
    intent: workItem.intent,
    project: workItem.project_id,
    risk_flags: [...workItem.risk_flags],
    labels: [...workItem.labels],
  };

  const context = {
    work_id: state.work_id,
    attempt: state.attempt,
    scope_digest: work.binding.work_source_revision,
  };

  const binding: SessionEngineBinding = {
    repositoryRoot,
    config,
    selection,
    context,
    workflowId: work.binding.workflow_id,
    runId,
    lifecycleRisk: work.lifecycle.risk,
  };

  return { intake, binding };
}

export function requireOrdinaryTerminalSuccess(
  binding: SessionEngineBinding,
  observed: readonly MastraSessionLedgerState['items'][number][],
) {
  const engine = readSessionEngineSnapshot(binding);
  requireTerminalEvidence(
    engine?.status === 'success' &&
      engine.run_id === binding.runId &&
      engine.step_id === null &&
      engine.requests.length === 0 &&
      canonicalJson(engine.observations) === canonicalJson(observed.map(({ observation }) => observation)),
    'persisted engine and Journal do not prove the same success',
  );

  return engine;
}
