import type { FinalAssurancePacket, FinalAssuranceState } from '../../src/orchestration/final-assurance.ts';

export const packet: FinalAssurancePacket = {
  schema: 'FinalAssurancePacket/v1',
  packet_id: 'packet-one',
  work_id: 'same-work',
  attempt: 1,
  source_revision: 'source-one',
  scope_id: 'scope-one',
  config_digest: 'a'.repeat(64),
  implementation_fingerprint: 'b'.repeat(64),
  generation: 1,
  ac_ids: ['AC-ONE'],
  excluded_actor_ids: ['writer', 'focused-validator'],
  preparation_path: '.agent/work/same-work/preparation.json',
  role: 'validator',
  model: 'configured-model',
  reasoning: 'medium',
};

export const checks = {
  scope_and_trace: 'pass',
  tests_security_rollback: 'pass',
  evidence_invalidation_binding: 'pass',
} as const;

export function review(state: FinalAssuranceState, index: number) {
  const action = state.actions[index]!;

  return {
    schema: 'FinalAssuranceReview/v1' as const,
    work_id: packet.work_id,
    attempt: 1,
    packet_id: packet.packet_id,
    action_id: action.action_id,
    issue_id: action.issue_id,
    generation: 1,
    implementation_fingerprint: packet.implementation_fingerprint,
    scope_id: packet.scope_id,
    agent_id: 'reviewer-' + index,
    history_id: 'fresh-history-' + index,
    tool_call_ref: 'local:review-' + index,
    verdict: 'pass' as const,
    evidence_refs: ['local://observed/review-' + index],
    perspective: action.perspective,
    findings: [],
    checks,
  };
}

export function reverse(state: FinalAssuranceState, index: number) {
  const action = state.actions[index + 3]!;
  const prior = state.actions[index]!;
  const { schema: _schema, perspective: _perspective, findings: _findings, ...binding } = review(state, index);

  return {
    ...binding,
    schema: 'FinalAssuranceReverse/v1' as const,
    action_id: action.action_id,
    issue_id: action.issue_id,
    tool_call_ref: 'local:reverse-' + index,
    evidence_refs: ['local://observed/reverse-' + index],
    review_action_id: prior.action_id,
    review_issue_id: prior.issue_id,
  };
}
