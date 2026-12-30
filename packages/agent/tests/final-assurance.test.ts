import { test, expect } from 'bun:test';
import {
  createFinalAssuranceState,
  issueFinalAssuranceWave,
  reportFinalAssurance,
  finalAssuranceStatus,
  validateFinalAssuranceState,
  validateFinalAssuranceProgress,
  validateDeliveryManifest,
  configuredReadonlyAssignment,
  eligibleReadonlyRelinquishment,
  settledSessionItems,
  type FinalAssuranceState,
} from '../src/orchestration/final-assurance.ts';
import type { AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import { configuredTestContext } from './configured-context.ts';
import type {
  SessionBridgeObservation,
  SessionBridgeRequest,
} from '../src/orchestration/mastra-session-bridge-contract.ts';
import type { MastraLedgerItem } from '../src/orchestration/persistent-session-handoff.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import { packet, checks, review, reverse } from './helpers/final-assurance-reports.ts';
import { settledRequest, inertItem, terminalItem, settledJournal } from './helpers/settled-session-fixture.ts';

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

  const observed = terminalItem(settledRequest('5'.repeat(64)), 'reported_complete');

  expect(settledSessionItems(settledJournal([observed]))).toEqual({ observed: [observed], inert: [] });

  const mismatch = (fields: Partial<SessionBridgeObservation>) => ({
    ...observed,
    observation: { ...observed.observation!, ...fields },
  });

  const unobservedIssued = { ...inertItem('7'.repeat(64)), issue_id: '223e4567-e89b-42d3-a456-426614174000' };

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

  for (const item of [
    mismatch({ action_id: '6'.repeat(64) }),
    mismatch({ issue_id: '323e4567-e89b-42d3-a456-426614174000' }),
    unobservedIssued,
    { ...inertItem('9'.repeat(64)), research_normalization: pendingNormalization },
  ]) {
    const journal = settledJournal([item]);
    const before = structuredClone(journal);
    expect(() => settledSessionItems(journal)).toThrow('session journal has unfinished issued effects');
    expect(journal).toEqual(before);
  }
});

let baseline: AgentRuntimeConfig | undefined;

function inspectionConfig() {
  baseline ??= configuredTestContext().config;

  return structuredClone(baseline);
}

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
    ...settledRequest('a'.repeat(64)),
    workflow_id: 'task',
    stage_id: 'validate_focused',
    role: 'correctness-validator',
  } satisfies SessionBridgeRequest;

  const config = inspectionConfig();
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
  const unobservedUnknown = { request, issue_id: 'unknown', observation: null };
  expect(eligibleReadonlyRelinquishment(readonlyConfig, { ...unobservedUnknown, issue_id: null })).toBe(true);
  expect(eligibleReadonlyRelinquishment(readonlyConfig, unobservedUnknown)).toBe(true);
  expect(eligibleReadonlyRelinquishment(readonlyConfig, { ...unobservedUnknown, issue_id: '' })).toBe(false);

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

test('test execution is readonly only for settled inspection of a test stage', () => {
  const config = inspectionConfig();
  const stage = config.workflows.task_execution!.stages.find((entry) => entry.kind === 'test')!;
  const assignment = stage.assignments[0]!;

  const request = {
    ...settledRequest('a'.repeat(64)),
    workflow_id: 'task_execution',
    stage_id: stage.id,
    role: assignment.role,
    assignment_index: 0,
  };

  const profile = config.agents.profiles[assignment.profile]!;
  configure(profile, { mutation_scope: 'none' });
  configure(config.agents.egress_policies[profile.egress_policy]!, { allowed_hosts: [] });
  const policy = config.agents.tool_policies[profile.tools_policy]!;
  configure(policy, { source_write: false, allowed_tools: ['test.read', 'test.execute'] });
  expect(configuredReadonlyAssignment(config, request, 'settled-test')).toBe(true);

  for (const tool of ['test.read', 'test.execute'] as const) {
    configure(policy, { allowed_tools: [tool] });

    for (const purpose of ['readonly', 'completed-readonly', 'settled-validation'] as const)
      expect(configuredReadonlyAssignment(config, request, purpose)).toBe(false);
  }

  configure(policy, { allowed_tools: ['test.execute'] });
  configure(stage, { kind: 'validate' });
  expect(configuredReadonlyAssignment(config, request, 'settled-test')).toBe(false);
});

test('completed readonly inspection admits only the exact security prewriter', () => {
  const config = inspectionConfig();
  const workflow = config.workflows.task_execution!;
  const stage = workflow.stages.find((entry) => entry.id === 'review_source_prewrite')!;
  const role = 'security-prewriter';
  const index = stage.assignments.findIndex((a) => a.role === role);
  const profileName = stage.assignments[index]!.profile;
  const profile = config.agents.profiles[profileName]!;
  const request = { ...settledRequest('e'.repeat(64)), stage_id: stage.id, assignment_index: index, role };
  const before = structuredClone(config);
  expect(configuredReadonlyAssignment(config, request, 'completed-readonly')).toBe(true);
  expect(configuredReadonlyAssignment(config, request)).toBe(false);
  expect(eligibleReadonlyRelinquishment(config, { request, issue_id: 'unknown', observation: null })).toBe(false);
  expect(configuredReadonlyAssignment(config, request, 'settled-validation')).toBe(true);
  const eligible = (item: MastraLedgerItem) => eligibleReadonlyRelinquishment(config, item);
  const complete = terminalItem(request, 'reported_complete');
  expect(eligible(complete)).toBe(true);
  expect(eligible({ ...complete, issue_id: '', observation: { ...complete.observation!, issue_id: '' } })).toBe(false);
  expect(eligible(terminalItem(request, 'reported_failed'))).toBe(true);
  const observation = { ...complete.observation!, issue_id: '323e4567-e89b-42d3-a456-426614174002' };
  expect(eligible({ ...complete, observation })).toBe(false);

  const { refuses, stageOf } = inspectionDenials(config, request, 'completed-readonly', profileName);

  const otherStage = 'validate_prewrite_neighbor';
  expect(workflow.stages.some((entry) => entry.id === otherStage)).toBe(false);
  refuses((c) => Object.assign(stageOf(c), { id: otherStage }), { stage_id: otherStage });
  const otherRole = 'security-data-validator';
  refuses((c) => Object.assign(stageOf(c).assignments[index]!, { role: otherRole }), { role: otherRole });

  for (const host of ['', '*.example.org', '-edge.example', 'edge.example.1a']) {
    refuses((c) => configure(c.agents.egress_policies[profile.egress_policy]!, { allowed_hosts: [host] }));
  }

  for (const assignmentIndex of [-1, stage.assignments.length]) {
    expect(
      configuredReadonlyAssignment(config, { ...request, assignment_index: assignmentIndex }, 'completed-readonly'),
    ).toBe(false);
  }

  function sharedValidator() {
    for (const [workflow_id, candidate] of Object.entries(config.workflows)) {
      const parallel = candidate.stages.find((s) => s.id === 'validate_parallel');

      const assignment_index = parallel?.assignments.findIndex((a) => a.role === otherRole) ?? -1;

      if (!parallel || assignment_index < 0) continue;
      expect(parallel.assignments[assignment_index]?.profile).toBe(profileName);

      return { ...request, workflow_id, stage_id: parallel.id, assignment_index, role: otherRole };
    }

    throw new Error('Shared security validator fixture is missing');
  }

  expect(configuredReadonlyAssignment(config, sharedValidator(), 'completed-readonly')).toBe(false);
  expect(config).toEqual(before);
});

const initialState = () => expectReturned(() => createFinalAssuranceState(packet));
const issue = (state = initialState()) => expectReturned(() => issueFinalAssuranceWave(state));

const submit = (state: FinalAssuranceState, index: number) =>
  expectReturned(() => reportFinalAssurance(state, review(state, index)));

function reviewed(count = 3) {
  let state = issue();

  for (let index = 0; index < count; index += 1) state = submit(state, index);

  return state;
}

test('progress admits only a complete issued wave and one report per commit', () => {
  const initial = initialState();
  expect(expectReturned(() => finalAssuranceStatus(initial))).toBe('ready');
  expectReturned(() => validateFinalAssuranceProgress(null, initial));

  expect(() => validateFinalAssuranceProgress(initial, initial)).toThrow(
    'GAP-FINAL-ASSURANCE-001: assurance CAS must make progress',
  );

  const replacement = expectReturned(() => createFinalAssuranceState({ ...packet, scope_id: 'replacement-scope' }));
  expect(() => validateFinalAssuranceProgress(initial, replacement)).toThrow(
    'GAP-FINAL-ASSURANCE-001: sealed packet cannot be replaced',
  );
  const issued = issue(initial);
  expect(issued.actions.filter((action) => action.issue_id !== null)).toHaveLength(3);
  expect(issued.actions.filter((action) => action.kind === 'reverse' && action.issue_id !== null)).toHaveLength(0);
  expectReturned(() => validateFinalAssuranceProgress(initial, issued));

  const partialIssue = structuredClone(initial);
  partialIssue.actions[0]!.issue_id = issued.actions[0]!.issue_id;
  expect(() => validateFinalAssuranceProgress(initial, partialIssue)).toThrow(
    'GAP-FINAL-ASSURANCE-001: issue must bind the complete ready wave',
  );

  const first = review(issued, 0);
  const oneReported = expectReturned(() => reportFinalAssurance(issued, first));
  expectReturned(() => validateFinalAssuranceProgress(issued, oneReported));
  expect(expectReturned(() => reportFinalAssurance(oneReported, first))).toBe(oneReported);
  expect(() => reportFinalAssurance(oneReported, { ...first, findings: ['changed'] })).toThrow();
  const second = review(oneReported, 1);

  for (const changed of [
    { agent_id: first.agent_id },
    { history_id: first.history_id },
    { tool_call_ref: first.tool_call_ref },
  ])
    expect(() => reportFinalAssurance(oneReported, { ...second, ...changed })).toThrow();
  const twoReported = submit(oneReported, 1);
  expect(() => validateFinalAssuranceProgress(issued, twoReported)).toThrow(
    'GAP-FINAL-ASSURANCE-001: one report is committed at a time',
  );
  expect(issued.actions.every((action) => action.observation === null)).toBe(true);
});

test.each(['review', 'reverse'] as const)('persisted %s wave cannot be partially issued', (kind) => {
  const state = structuredClone(kind === 'review' ? issue() : issue(reviewed()));
  const action = state.actions.find((item) => item.kind === kind)!;
  action.issue_id = null;
  action.target_agent_id = null;
  expect(() => validateFinalAssuranceState(state)).toThrow('issue must bind the complete ready wave');
});

test.each(['premature', 'missing', 'swapped'] as const)(
  'persisted reverse rejects a %s target before reporting',
  (change) => {
    const accepted = reviewed();
    const state = structuredClone(change === 'premature' ? accepted : issue(accepted));
    const reviewer = state.actions[change === 'swapped' ? 1 : 0]!.observation!;
    state.actions[3]!.target_agent_id = change === 'missing' ? null : reviewer.agent_id;
    expect(() => validateFinalAssuranceState(state)).toThrow('persisted reverse binding differs');
  },
);

test('two reviewers cannot advance; three pairs satisfy only the reviewed gate', () => {
  let state = reviewed(2);
  expect(expectReturned(() => finalAssuranceStatus(state))).toBe('issued_outcome_uncertain');
  expect(() => issueFinalAssuranceWave(state)).toThrow();
  state = submit(state, 2);
  const issued = expectReturned(() => issueFinalAssuranceWave(state));
  expectReturned(() => validateFinalAssuranceProgress(state, issued));
  state = issued;

  const observation = reverse(state, 0);

  for (const changed of [
    { agent_id: 'other' },
    { history_id: 'other' },
    { review_action_id: state.actions[1]!.action_id },
    { review_issue_id: state.actions[1]!.issue_id },
    { tool_call_ref: state.actions[0]!.observation!.tool_call_ref },
  ])
    expect(() => reportFinalAssurance(state, { ...observation, ...changed })).toThrow();

  for (let index = 0; index < 3; index += 1) {
    const next = expectReturned(() => reportFinalAssurance(state, reverse(state, index)));
    expectReturned(() => validateFinalAssuranceProgress(state, next));
    state = next;
  }

  expect(expectReturned(() => finalAssuranceStatus(state))).toBe('reviewed');
  const { work_id, implementation_fingerprint } = state.packet;

  const manifest = {
    schema: 'FinalAssuranceDelivery/v1',
    work_id,
    implementation_fingerprint,
    destination: 'fixture',
    order: ['src'],
    post_deployment_checks: ['verify'],
  };

  const validate = (change: Partial<typeof manifest>) =>
    validateDeliveryManifest(Buffer.from(JSON.stringify({ ...manifest, ...change })), state.packet);

  expect(validate({})).toBe(manifest.schema);

  for (const change of [
    { work_id: 'different-work' },
    { implementation_fingerprint: 'foreign' },
    { post_deployment_checks: [] },
  ]) {
    expect(() => validate(change)).toThrow('current explicit delivery manifest missing');
  }
});

test('unissued foreign stale and self-review observations are denied', () => {
  const blank = initialState();
  const state = issue(blank);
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

test('failed explicit checks cannot pass; accepted FAIL remains blocked', () => {
  const state = issue();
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

test('persisted observations cannot replay a tool call or reviewer history', () => {
  const valid = reviewed();

  const bad = structuredClone(valid);
  bad.actions[0]!.observation!.work_id = 'foreign';
  expect(() => validateFinalAssuranceState(bad)).toThrow();

  const duplicated = structuredClone(issue());
  duplicated.actions[1]!.issue_id = duplicated.actions[0]!.issue_id;
  expect(() => validateFinalAssuranceState(duplicated)).toThrow();

  for (const [field, reason] of [
    ['tool_call_ref', 'duplicate tool references'],
    ['history_id', 'duplicate reviewers or histories'],
  ] as const) {
    const replayed = structuredClone(valid);
    replayed.actions[1]!.observation![field] = replayed.actions[0]!.observation![field];
    expect(() => validateFinalAssuranceState(replayed)).toThrow('GAP-FINAL-ASSURANCE-001: ' + reason);
  }
});
