import { test, expect } from 'bun:test';
import {
  createFinalAssuranceState,
  issueFinalAssuranceWave,
  reportFinalAssurance,
  finalAssuranceStatus,
  validateFinalAssuranceState,
  validateFinalAssuranceProgress,
  configuredReadonlyAssignment,
  eligibleReadonlyRelinquishment,
  settledSessionItems,
  type FinalAssurancePacket,
  type FinalAssuranceState,
} from '../src/orchestration/final-assurance.ts';
import type { AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import { configuredTestContext } from './configured-context.ts';
import type {
  SessionBridgeObservation,
  SessionBridgeRequest,
} from '../src/orchestration/mastra-session-bridge-contract.ts';
import type { MastraLedgerItem, MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.ts';
import { expectReturned } from './helpers/expect-rejection.ts';

function settledRequest(actionId: string): SessionBridgeRequest {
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

function inertItem(actionId: string): MastraLedgerItem {
  return { request: settledRequest(actionId), issue_id: null, observation: null };
}

function terminalItem(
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

function settledJournal(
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

test('settled session items preserve terminal history and require current items to be terminal or inert', () => {
  const firstInert = inertItem('1'.repeat(64));
  const secondInert = inertItem('2'.repeat(64));
  const onlyInert = settledJournal([firstInert, secondInert]);
  expect(settledSessionItems(onlyInert)).toEqual({ observed: [], inert: [firstInert, secondInert] });

  const completedFailure = terminalItem(settledRequest('3'.repeat(64)), 'reported_failed');
  const currentInert = inertItem('4'.repeat(64));
  const withHistory = settledJournal([currentInert], [{ step_id: 'completed-wave', items: [completedFailure] }]);
  expect(settledSessionItems(withHistory)).toEqual({
    observed: [completedFailure],
    inert: [currentInert],
  });

  const matchingAction = terminalItem(settledRequest('5'.repeat(64)), 'reported_complete');

  const mismatchedAction: MastraLedgerItem = {
    ...matchingAction,
    observation: { ...matchingAction.observation!, action_id: '6'.repeat(64) },
  };

  const unobservedIssued: MastraLedgerItem = {
    request: settledRequest('7'.repeat(64)),
    issue_id: '223e4567-e89b-42d3-a456-426614174000',
    observation: null,
  };

  const matchingIssue = terminalItem(settledRequest('8'.repeat(64)), 'reported_complete');

  const mismatchedIssue: MastraLedgerItem = {
    ...matchingIssue,
    observation: { ...matchingIssue.observation!, issue_id: '323e4567-e89b-42d3-a456-426614174000' },
  };

  const pendingNormalization: NonNullable<MastraLedgerItem['research_normalization']> = {
    schema: 'ObservedResearchRecordPlan/v1',
    binding: {
      work_id: 'settled-session-work',
      attempt: 1,
      run_id: 'settled-session-run',
      action_id: '9'.repeat(64),
      issue_id: '423e4567-e89b-42d3-a456-426614174000',
      scope_id: 'settled-session-scope',
      scope_digest: 'b'.repeat(64),
      source_revision: 'settled-session-source',
      source_scope_digest: 'b'.repeat(64),
      config_digest: 'a'.repeat(64),
      maintenance_generation: 1,
      lease_ticket_id: 'settled-session-ticket',
      lease_thread_id: 'settled-session-thread',
      lease_generation: 1,
    },
    observation_digest: 'a'.repeat(64),
    result_digest: 'b'.repeat(64),
    record_path: 'research/result.json',
    record_pre_sha256: null,
    record_sha256: 'c'.repeat(64),
    changelog_path: 'research/CHANGELOG.md',
    changelog_pre_sha256: null,
    changelog_sha256: 'd'.repeat(64),
    before_digest: null,
    digest: 'e'.repeat(64),
  };

  const pendingMetadata: MastraLedgerItem = {
    ...inertItem('9'.repeat(64)),
    research_normalization: pendingNormalization,
  };

  for (const item of [mismatchedAction, mismatchedIssue, unobservedIssued, pendingMetadata]) {
    const journal = settledJournal([item]);
    const before = structuredClone(journal);
    expect(() => settledSessionItems(journal)).toThrow('session journal has unfinished issued effects');
    expect(journal).toEqual(before);
  }
});

const forbiddenTools = ['test.execute', 'runtime.write', 'source.write', 'delivery.write', 'unknown'];

function inspectionDenials(
  config: AgentRuntimeConfig,
  request: SessionBridgeRequest,
  mode: 'settled-validation' | 'completed-readonly',
  profileName: string,
) {
  const stageOf = (candidate: AgentRuntimeConfig) =>
    candidate.workflows[request.workflow_id]!.stages.find((stage) => stage.id === request.stage_id)!;

  const profile = config.agents.profiles[profileName]!;

  const refuses = (change: (candidate: AgentRuntimeConfig) => void, fields: Partial<SessionBridgeRequest> = {}) => {
    const candidate = structuredClone(config);
    change(candidate);
    expect(configuredReadonlyAssignment(candidate, { ...request, ...fields }, mode)).toBe(false);
  };

  refuses((c) => Object.assign(stageOf(c), { kind: 'test' }));
  refuses((c) => {
    const workflow = c.workflows[request.workflow_id]!;
    Object.assign(workflow, { stages: [...workflow.stages, structuredClone(stageOf(c))] });
  });
  refuses((c) => Object.assign(c.agents.profiles[profileName]!, { mutation_scope: 'repository_source' }));
  refuses((c) => Object.assign(c.agents.tool_policies[profile.tools_policy]!, { source_write: true }));

  for (const tool of forbiddenTools) {
    refuses((c) => {
      const policy = c.agents.tool_policies[profile.tools_policy]!;
      Object.assign(policy, { allowed_tools: [...policy.allowed_tools, tool] });
    });
  }

  return { refuses, stageOf };
}

function configure<T extends object>(target: T, fields: Partial<NoInfer<T>>) {
  Object.assign(target, fields);
}

test('settled validator inspection permits test.read without granting unknown or executable capabilities', () => {
  const request = {
    schema: 'VidaSessionRequest/v1',
    run_id: 'final-assurance-run',
    workflow_id: 'task',
    wave_index: 0,
    action_id: 'a'.repeat(64),
    stage_id: 'validate_focused',
    assignment_index: 0,
    role: 'correctness-validator',
    config_digest: 'b'.repeat(64),
    scope_digest: 'c'.repeat(64),
    bindings_manifest_ref: 'd'.repeat(64),
  } satisfies SessionBridgeRequest;

  const config = structuredClone(configuredTestContext().config);
  const { profiles, tool_policies, egress_policies } = config.agents;
  const workflow = structuredClone(config.workflows.task_execution!);
  configure(config.workflows, { task: workflow });
  const stage = workflow.stages.find((s) => s.id === request.stage_id)!;
  configure(stage, { assignments: [{ role: request.role, profile: 'validator' }] });
  configure(profiles, {
    validator: {
      ...profiles['reviewer-correctness']!,
      mutation_scope: 'none',
      tools_policy: 'inspect',
      egress_policy: 'none',
    },
  });
  configure(tool_policies, {
    inspect: { source_write: false, allowed_tools: ['runtime.read', 'source.read', 'test.read'] },
  });
  configure(egress_policies, { none: { allowed_hosts: [] } });

  expect(expectReturned(() => configuredReadonlyAssignment(config, request, 'settled-validation'))).toBe(true);
  expect(configuredReadonlyAssignment(config, request)).toBe(false);
  expect(eligibleReadonlyRelinquishment(config, { request, issue_id: 'unknown', observation: null })).toBe(false);

  const readonlyConfig = structuredClone(config);
  configure(readonlyConfig.agents.tool_policies.inspect!, {
    allowed_tools: ['runtime.read', 'source.read', 'docs.read', 'web.search'],
  });

  expect(configuredReadonlyAssignment(readonlyConfig, request)).toBe(true);
  expect(
    eligibleReadonlyRelinquishment(readonlyConfig, {
      request,
      issue_id: null,
      observation: null,
    }),
  ).toBe(true);
  const unobservedUnknown = { request, issue_id: 'unknown', observation: null };
  expect(eligibleReadonlyRelinquishment(readonlyConfig, unobservedUnknown)).toBe(true);

  const withHost = (host: string) => {
    const copy = structuredClone(readonlyConfig);
    configure(copy.agents.egress_policies, { none: { allowed_hosts: [host] } });

    return copy;
  };

  const configuredHost = withHost('api.example.org');

  expect(configuredReadonlyAssignment(configuredHost, request)).toBe(true);
  expect(eligibleReadonlyRelinquishment(configuredHost, unobservedUnknown)).toBe(false);
  expect(unobservedUnknown.observation).toBeNull();

  for (const host of ['', '-edge.example', 'edge-.example', 'edge.example.1a']) {
    expect(configuredReadonlyAssignment(withHost(host), request)).toBe(false);
  }

  inspectionDenials(config, request, 'settled-validation', 'validator');

  expect(configuredReadonlyAssignment(config, { ...request, role: 'developer' }, 'settled-validation')).toBe(false);
  expect(configuredReadonlyAssignment(config, { ...request, assignment_index: -1 }, 'settled-validation')).toBe(false);
});

test('completed readonly inspection admits only the exact security prewriter', () => {
  const config = structuredClone(configuredTestContext().config);
  const workflow = config.workflows.task_execution;
  const stage = workflow?.stages.find((entry) => entry.id === 'review_source_prewrite');

  if (!workflow || !stage) throw new Error('Configured prewriter fixture is missing');
  const index = stage.assignments.findIndex((entry) => entry.role === 'security-prewriter');
  const profileName = stage.assignments[index]?.profile;
  const profile = profileName && config.agents.profiles[profileName];

  if (!profileName || !profile) throw new Error('Configured security prewriter fixture is missing');

  const request = {
    ...settledRequest('e'.repeat(64)),
    stage_id: stage.id,
    assignment_index: index,
    role: 'security-prewriter',
  };

  const before = structuredClone(config);
  expect(configuredReadonlyAssignment(config, request, 'completed-readonly')).toBe(true);
  expect(configuredReadonlyAssignment(config, request)).toBe(false);
  expect(eligibleReadonlyRelinquishment(config, { request, issue_id: 'unknown', observation: null })).toBe(false);
  expect(configuredReadonlyAssignment(config, request, 'settled-validation')).toBe(true);
  const observedIssue = '223e4567-e89b-42d3-a456-426614174001';

  const observedItem = (status: SessionBridgeObservation['status']) => terminalItem(request, status, observedIssue);

  expect(eligibleReadonlyRelinquishment(config, observedItem('reported_complete'))).toBe(true);
  expect(eligibleReadonlyRelinquishment(config, observedItem('reported_failed'))).toBe(true);
  const mismatched = observedItem('reported_complete');
  expect(
    eligibleReadonlyRelinquishment(config, {
      ...mismatched,
      observation: { ...mismatched.observation!, issue_id: '323e4567-e89b-42d3-a456-426614174002' },
    }),
  ).toBe(false);

  const { refuses, stageOf } = inspectionDenials(config, request, 'completed-readonly', profileName);

  const otherStage = 'validate_prewrite_neighbor';
  expect(workflow.stages.some((entry) => entry.id === otherStage)).toBe(false);
  refuses((candidate) => Object.defineProperty(stageOf(candidate), 'id', { value: otherStage }), {
    stage_id: otherStage,
  });

  refuses(
    (candidate) =>
      Object.defineProperty(stageOf(candidate).assignments[index]!, 'role', {
        value: 'security-data-validator',
      }),
    { role: 'security-data-validator' },
  );

  for (const host of ['', '*.example.org', '-edge.example', 'edge.example.1a']) {
    refuses((candidate) =>
      Object.defineProperty(candidate.agents.egress_policies[profile.egress_policy]!, 'allowed_hosts', {
        value: [host],
      }),
    );
  }

  for (const assignmentIndex of [-1, stage.assignments.length]) {
    expect(
      configuredReadonlyAssignment(config, { ...request, assignment_index: assignmentIndex }, 'completed-readonly'),
    ).toBe(false);
  }

  let sharedValidator: SessionBridgeRequest | undefined;

  for (const [workflowId, candidate] of Object.entries(config.workflows)) {
    const parallel = candidate.stages.find((entry) => entry.id === 'validate_parallel');
    const validatorIndex = parallel?.assignments.findIndex((entry) => entry.role === 'security-data-validator');

    if (parallel && validatorIndex !== undefined && validatorIndex >= 0) {
      expect(parallel.assignments[validatorIndex]?.profile).toBe(profileName);
      sharedValidator = {
        ...request,
        workflow_id: workflowId,
        stage_id: parallel.id,
        assignment_index: validatorIndex,
        role: 'security-data-validator',
      };
      break;
    }
  }

  if (!sharedValidator) throw new Error('Shared security validator fixture is missing');
  expect(configuredReadonlyAssignment(config, sharedValidator, 'completed-readonly')).toBe(false);
  expect(config).toEqual(before);
});

const packet: FinalAssurancePacket = {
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

const checks = {
  scope_and_trace: 'pass',
  tests_security_rollback: 'pass',
  evidence_invalidation_binding: 'pass',
} as const;

function review(state: FinalAssuranceState, index: number) {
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

function reviewed(): FinalAssuranceState {
  let state = expectReturned(() => issueFinalAssuranceWave(expectReturned(() => createFinalAssuranceState(packet))));

  for (let index = 0; index < 3; index += 1)
    state = expectReturned(() => reportFinalAssurance(state, review(state, index)));

  return state;
}

function reverse(state: FinalAssuranceState, index: number) {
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

test('progress admits only a complete issued wave and one report per commit', () => {
  const initial = expectReturned(() => createFinalAssuranceState(packet));
  expect(expectReturned(() => finalAssuranceStatus(initial))).toBe('ready');
  expectReturned(() => validateFinalAssuranceProgress(null, initial));

  const issued = expectReturned(() => issueFinalAssuranceWave(initial));
  expect(issued.actions.filter((action) => action.issue_id !== null)).toHaveLength(3);
  expect(issued.actions.filter((action) => action.kind === 'reverse' && action.issue_id !== null)).toHaveLength(0);
  expectReturned(() => validateFinalAssuranceProgress(initial, issued));

  const partialIssue = structuredClone(initial);
  partialIssue.actions[0]!.issue_id = issued.actions[0]!.issue_id;
  expect(() => validateFinalAssuranceProgress(initial, partialIssue)).toThrow(
    'GAP-FINAL-ASSURANCE-001: issue must bind the complete ready wave',
  );

  const oneReported = expectReturned(() => reportFinalAssurance(issued, review(issued, 0)));
  expectReturned(() => validateFinalAssuranceProgress(issued, oneReported));
  const twoReported = expectReturned(() => reportFinalAssurance(oneReported, review(oneReported, 1)));
  expect(() => validateFinalAssuranceProgress(issued, twoReported)).toThrow(
    'GAP-FINAL-ASSURANCE-001: one report is committed at a time',
  );
  expect(issued.actions.every((action) => action.observation === null)).toBe(true);
});

test('two reviewers cannot advance; three pairs satisfy only the reviewed gate', () => {
  let state = expectReturned(() => issueFinalAssuranceWave(expectReturned(() => createFinalAssuranceState(packet))));

  for (let index = 0; index < 2; index += 1)
    state = expectReturned(() => reportFinalAssurance(state, review(state, index)));
  expect(expectReturned(() => finalAssuranceStatus(state))).toBe('issued_outcome_uncertain');
  expect(() => issueFinalAssuranceWave(state)).toThrow();
  state = expectReturned(() => reportFinalAssurance(state, review(state, 2)));
  const issued = expectReturned(() => issueFinalAssuranceWave(state));
  expectReturned(() => validateFinalAssuranceProgress(state, issued));
  state = issued;

  for (let index = 0; index < 3; index += 1) {
    const next = expectReturned(() => reportFinalAssurance(state, reverse(state, index)));
    expectReturned(() => validateFinalAssuranceProgress(state, next));
    state = next;
  }

  expect(expectReturned(() => finalAssuranceStatus(state))).toBe('reviewed');
});

test('unissued foreign stale and self-review observations are denied', () => {
  const blank = expectReturned(() => createFinalAssuranceState(packet));
  const state = expectReturned(() => issueFinalAssuranceWave(blank));
  const observation = review(state, 0);
  expect(() => reportFinalAssurance(blank, observation)).toThrow();

  for (const changed of [
    { work_id: 'foreign' },
    { generation: 2 },
    { implementation_fingerprint: 'c'.repeat(64) },
    { scope_id: 'other' },
    { agent_id: 'writer' },
  ])
    expect(() => reportFinalAssurance(state, { ...observation, ...changed })).toThrow();
});

test('actor history and tool call uniqueness are enforced; exact report retry preserves identity', () => {
  let state = expectReturned(() => issueFinalAssuranceWave(expectReturned(() => createFinalAssuranceState(packet))));
  const first = review(state, 0);
  state = expectReturned(() => reportFinalAssurance(state, first));
  expect(expectReturned(() => reportFinalAssurance(state, first))).toBe(state);
  expect(() => reportFinalAssurance(state, { ...first, findings: ['changed'] })).toThrow();
  const second = review(state, 1);

  for (const changed of [
    { agent_id: first.agent_id },
    { history_id: first.history_id },
    { tool_call_ref: first.tool_call_ref },
  ])
    expect(() => reportFinalAssurance(state, { ...second, ...changed })).toThrow();
});

test('reverse must match its reviewer and review using a distinct tool call', () => {
  const state = expectReturned(() => issueFinalAssuranceWave(reviewed()));
  const observation = reverse(state, 0);

  for (const changed of [
    { agent_id: 'other' },
    { history_id: 'other' },
    { review_action_id: state.actions[1]!.action_id },
    { review_issue_id: state.actions[1]!.issue_id },
    { tool_call_ref: state.actions[0]!.observation!.tool_call_ref },
  ])
    expect(() => reportFinalAssurance(state, { ...observation, ...changed })).toThrow();
});

test('failed explicit checks cannot pass; accepted FAIL remains blocked', () => {
  const state = expectReturned(() => issueFinalAssuranceWave(expectReturned(() => createFinalAssuranceState(packet))));
  const observation = review(state, 0);
  expect(() =>
    reportFinalAssurance(state, { ...observation, checks: { ...checks, evidence_invalidation_binding: 'fail' } }),
  ).toThrow();

  const failed = expectReturned(() =>
    reportFinalAssurance(state, { ...observation, verdict: 'fail', findings: ['actual defect'] }),
  );

  expect(expectReturned(() => finalAssuranceStatus(failed))).toBe('blocked');
  expect(() => issueFinalAssuranceWave(failed)).toThrow();
});

test('persisted foreign proof and duplicate issue IDs are rejected on read', () => {
  const bad = structuredClone(reviewed());
  bad.actions[0]!.observation!.work_id = 'foreign';
  expect(() => validateFinalAssuranceState(bad)).toThrow();

  const duplicated = structuredClone(
    expectReturned(() => issueFinalAssuranceWave(expectReturned(() => createFinalAssuranceState(packet)))),
  );

  duplicated.actions[1]!.issue_id = duplicated.actions[0]!.issue_id;
  expect(() => validateFinalAssuranceState(duplicated)).toThrow();
});

test('persisted observations cannot replay a tool call or reviewer history', () => {
  const valid = reviewed();
  const replayedTool = structuredClone(valid);
  replayedTool.actions[1]!.observation!.tool_call_ref = replayedTool.actions[0]!.observation!.tool_call_ref;
  expect(() => validateFinalAssuranceState(replayedTool)).toThrow('GAP-FINAL-ASSURANCE-001: duplicate tool references');

  const replayedHistory = structuredClone(valid);
  replayedHistory.actions[1]!.observation!.history_id = replayedHistory.actions[0]!.observation!.history_id;
  expect(() => validateFinalAssuranceState(replayedHistory)).toThrow(
    'GAP-FINAL-ASSURANCE-001: duplicate reviewers or histories',
  );
});

test('progress rejects a no-op and replacement of the sealed packet', () => {
  const initial = expectReturned(() => createFinalAssuranceState(packet));
  expect(() => validateFinalAssuranceProgress(initial, initial)).toThrow(
    'GAP-FINAL-ASSURANCE-001: assurance CAS must make progress',
  );

  const replacement = expectReturned(() => createFinalAssuranceState({ ...packet, scope_id: 'replacement-scope' }));
  expect(() => validateFinalAssuranceProgress(initial, replacement)).toThrow(
    'GAP-FINAL-ASSURANCE-001: sealed packet cannot be replaced',
  );
});
