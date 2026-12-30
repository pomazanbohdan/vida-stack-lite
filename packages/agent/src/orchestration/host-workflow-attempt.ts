import { canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { WorkflowAttemptRequest, WorkflowAttemptReconciliationRequest } from '../host-state.js';
import type {
  AssignmentAttempt,
  HostStateSnapshot,
  WorkState,
  WorkflowAttemptReconciliationAuthorization,
} from '../host-state-types.js';
import type { CorrectiveAuthorization } from './corrective-authority.js';
import type { CorrectiveAuthorityLineage } from './historical-corrective-rebind.js';
import { matchingCorrectiveLineage } from './work-session-binding.js';

export function matchesCorrectiveAssignment(
  work: WorkState,
  stageId: string,
  authority: CorrectiveAuthorization,
  lineage: CorrectiveAuthorityLineage | undefined,
) {
  return (
    authority.work_id === work.binding.lifecycle_work_id &&
    authority.run_id === work.execution.run_id &&
    authority.source_revision === work.binding.work_source_revision &&
    authority.scope_id === work.binding.scope_id &&
    (authority.config_digest === work.binding.config_digest ||
      matchingCorrectiveLineage(work, authority, lineage) !== undefined) &&
    canonicalJson(authority.ac_ids) === canonicalJson(work.binding.ac_ids) &&
    authority.stage_ids.includes(stageId) &&
    authority.predecessor_attempt_ids.every((id) =>
      work.execution.assignment_attempts.some((attempt) => attempt.attempt_id === id && attempt.status === 'completed'),
    )
  );
}

export function previousWorkflowAttempt(work: WorkState, input: WorkflowAttemptRequest) {
  return work.execution.assignment_attempts.findLast(
    (entry) => entry.stage_id === input.stageId && entry.assignment_index === input.assignmentIndex,
  );
}

export function workflowAttemptId(
  assignmentId: string,
  input: WorkflowAttemptRequest,
  previous: AssignmentAttempt | undefined,
) {
  return canonicalJsonDigest({
    assignment_id: assignmentId,
    request_digest: input.requestDigest,
    lease: input.lease,
    previous_attempt_id: previous?.attempt_id ?? null,
  });
}

export function expectedAttemptReconciliation(
  input: WorkflowAttemptReconciliationRequest,
  work: WorkState,
  attempt: AssignmentAttempt,
  principal: string,
): WorkflowAttemptReconciliationAuthorization {
  return {
    schema: 'WorkflowAttemptReconciliationAuthorization/v1',
    principal,
    work_binding_digest: canonicalJsonDigest(work.binding),
    work_version: input.expectedWork,
    ledger_version: input.expectedLedger,
    attempt_id: attempt.attempt_id,
    request_digest: attempt.request_digest,
    outcome: input.outcome,
    result_digest: input.outcome === 'completed' ? canonicalJsonDigest(input.result) : null,
    provider_evidence: input.providerEvidence,
    decision: input.decision,
    retry_lease: input.retryLease,
  };
}

export function matchesReconciliationReplay(
  input: WorkflowAttemptReconciliationRequest,
  before: HostStateSnapshot,
  recorded: AssignmentAttempt,
  expected: WorkflowAttemptReconciliationAuthorization,
) {
  return (
    before.workVersion?.revision === input.expectedWork.revision + 1 &&
    canonicalJsonDigest(before.ledgerVersion) === canonicalJsonDigest(input.expectedLedger) &&
    recorded.status === input.outcome &&
    canonicalJsonDigest(recorded.result) === canonicalJsonDigest(input.result) &&
    canonicalJsonDigest(recorded.reconciliation) === canonicalJsonDigest(expected)
  );
}
