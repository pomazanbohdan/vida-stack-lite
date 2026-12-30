import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { loadRuntimeConfig } from '../src/config/runtime-config.js';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.js';
import {
  advanceSessionWorkflowHandoff as advance,
  allowsSharedInvocationForConfiguredSlots as allowsSharing,
  createSessionActionProjector,
  prepareSessionWorkflowHandoff as prepare,
  prepareSessionWorkflowHandoffFromConfig as prepareFromConfig,
  sessionReportsCanShareInvocation as shareReports,
  validateSessionAgentOutcome,
  validateSessionWorkflowHandoffFromConfig as verifyHandoff,
} from '../src/orchestration/session-handoff.js';
import {
  compileDevelopmentWorkflow as compileWorkflow,
  effectiveWorkflowRiskFlags,
  executableWorkflowWaveIndices,
} from '../src/orchestration/workflow-plan.js';
import {
  createFixture,
  selection,
  selections,
  context,
  simulatedReports,
  invalidOutcomes,
  invalidBindings,
  reseal,
  withConfigFixture,
  configureRisks,
  configureProfile,
  configureTeam,
  gateResearch,
  splitReview,
  correctiveExecution,
} from './helpers/session-handoff-fixture.ts';

let root = '';
let config: ReturnType<typeof loadRuntimeConfig>;
const team = 'default-development';
const feature = () => selection('feature', 'implementation_new');
const research = () => selection('research', 'information_research');
const waveIds = (plan: ReturnType<typeof compileWorkflow>) => plan.waves.map((wave) => wave.map((stage) => stage.id));

const linear = [
  ['research_parallel'],
  ['synthesize_task'],
  ['review_source_prewrite'],
  ['develop_change'],
  ['validate_parallel'],
  ['test_repository'],
  ['prepare_delivery'],
];

beforeAll(async () => {
  root = await createFixture();
  config = loadRuntimeConfig(root);
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('advisory session agent handoff', () => {
  test('context and outcome validation enforce exact fields, scalar bounds and returned evidence', () => {
    const selected = research();

    for (const [field, value, message] of [
      ['work_id', '', 'work id'],
      ['work_id', 'Foreign', 'work id'],
      ['work_id', 'a'.repeat(129), 'work id'],
      ['attempt', 0, 'attempt'],
      ['attempt', 1.5, 'attempt'],
      ['scope_digest', 'bad', 'scope digest'],
    ] as const) {
      const candidate = { ...context };
      Reflect.set(candidate, field, value);
      expect(() => prepareFromConfig(config, selected, candidate)).toThrow(message);
    }

    const extraContext = { ...context, extra: true };
    expect(() => prepareFromConfig(config, selected, extraContext)).toThrow('context fields');
    const state = prepareFromConfig(config, selected, context);
    const action = state.actions[0];

    if (!action) throw new Error('Research workflow has no first action');
    const report = simulatedReports(state)[0]!;

    for (const [field, value, message] of invalidOutcomes(report)) {
      const candidate = { ...report, [field]: value };
      expect(() => validateSessionAgentOutcome(state, action, candidate), field).toThrow(message);
    }

    const extraReport = { ...report, extra: true };
    expect(() => validateSessionAgentOutcome(state, action, extraReport)).toThrow('outcome fields');
    expect(() => validateSessionAgentOutcome(state, action, report)).not.toThrow();
    expect(() =>
      validateSessionAgentOutcome(state, action, {
        ...report,
        summary: 'x'.repeat(4096),
        evidence_refs: ['x'.repeat(512)],
        session_result: {
          issue_id: 'i'.repeat(256),
          agent_id: 'a'.repeat(256),
          tool_call_ref: 't'.repeat(256),
          output_digest: canonicalJsonDigest('x'.repeat(4096)),
        },
      }),
    ).not.toThrow();
  });

  test('handoff verification rejects resealed binding changes and preserves genuine blocked terminal state', () => {
    const state = prepareFromConfig(config, research(), context);
    const schema = { ...state };
    Reflect.set(schema, 'schema', 'foreign');
    expect(() => verifyHandoff(config, schema)).toThrow('schema');
    const extraState = { ...state, extra: true };
    expect(() => verifyHandoff(config, extraState)).toThrow('fields');

    for (const [changed, message] of [
      [{ ...state, config_digest: '0'.repeat(64) }, 'configuration changed'],
      [{ ...state, binding_id: 'foreign' }, 'workflow selection changed'],
      [{ ...state, actions: [] }, 'actions changed'],
    ] as const)
      expect(() => verifyHandoff(config, reseal(changed))).toThrow(message);
    const blocked = advance(root, state, simulatedReports(state, 'reported_failed'));
    expect(blocked.status).toBe('blocked');
    expect(blocked.actions).toEqual([]);
    expect(() => verifyHandoff(config, blocked)).not.toThrow();
    expect(() => advance(root, blocked, [])).toThrow('not awaiting outcomes');
    expect(() => verifyHandoff(config, reseal({ ...blocked, actions: state.actions }))).toThrow('terminal state');
    const invalidStatus = { ...blocked };
    Reflect.set(invalidStatus, 'status', 'foreign');
    expect(() => verifyHandoff(config, reseal(invalidStatus))).toThrow('terminal state');
  });

  test('workflow risk and executable-wave helpers preserve configured boundaries', () => {
    const flags = ['security'] as const;
    expect(effectiveWorkflowRiskFlags(undefined, 'high')).toEqual(['high']);
    expect(effectiveWorkflowRiskFlags(flags, 'high')).toEqual(['security', 'high']);
    expect(effectiveWorkflowRiskFlags(['high'], 'high')).toEqual(['high']);
    expect(effectiveWorkflowRiskFlags(flags, 'low')).toBe(flags);

    const configuredStage = config.workflows.task_execution?.stages.find((stage) => stage.assignments.length > 0);

    if (!configuredStage) throw new Error('task execution workflow has no assigned stage');
    const emptyStage = { ...configuredStage, id: 'empty', assignments: [] };
    const workerStage = { ...configuredStage, id: 'worker' };
    const plan = { waves: [[emptyStage], [workerStage]] };

    expect(executableWorkflowWaveIndices(plan)).toEqual([1]);
    expect(executableWorkflowWaveIndices(plan, ['worker'])).toEqual([1]);
    expect(executableWorkflowWaveIndices(plan, ['missing'])).toEqual([]);
    withConfigFixture(root, configureRisks, (dir, roles) => {
      const fixture = loadRuntimeConfig(dir);
      const ordinary = compileWorkflow(fixture, team, 'implementation_new');
      const risks = ['security'];
      const secure = compileWorkflow(fixture, team, 'implementation_new', risks);
      const stage = (plan: typeof ordinary, id: string) => plan.waves.flat().find((stage) => stage.id === id);
      expect(stage(ordinary, 'optional_security_research')?.assignments).toEqual([]);
      const optional = 'optional_assignment_research';
      expect(stage(ordinary, optional)?.assignments.map((a) => a.role)).toEqual(roles.slice(1));
      expect(stage(secure, optional)?.assignments.map((a) => a.role)).toEqual(roles);
      expect(waveIds(secure)).toEqual(waveIds(ordinary));
      expect(risks).toEqual(['security']);
    });
    const elevatedTask = compileWorkflow(config, team, 'task_execution', [], 'high');
    const prewriteStage = elevatedTask.waves.flat().find((stage) => stage.id === 'review_source_prewrite');
    expect(prewriteStage?.assignments.some((assignment) => assignment.role === 'security-prewriter')).toBe(true);
  });

  test('shared invocation slots require the configured focused read-only validator pair', () => {
    const left = { workflow_id: 'task_execution', stage_id: 'validate_focused', assignment_index: 0 };
    const right = { workflow_id: 'task_execution', stage_id: 'validate_focused', assignment_index: 1 };
    expect(allowsSharing(config, left, right)).toBe(true);
    expect(allowsSharing(config, right, left)).toBe(true);
    expect(allowsSharing(config, left, left)).toBe(false);
    expect(allowsSharing(config, { ...left, workflow_id: 'bug_fix' }, right)).toBe(false);
    expect(allowsSharing(config, { ...left, stage_id: 'missing' }, right)).toBe(false);
    expect(allowsSharing(config, { ...left, assignment_index: 99 }, right)).toBe(false);

    for (const [field, value] of [
      ['mode', 'single'],
      ['kind', 'develop'],
      ['role', 'tester'],
      ['mutation_scope', 'repository_source'],
    ] as const) {
      const altered = structuredClone(config);
      const stage = altered.workflows.task_execution!.stages.find((entry) => entry.id === left.stage_id)!;
      const assignment = stage.assignments[0]!;

      const targets = {
        mode: stage,
        kind: stage,
        role: assignment,
        mutation_scope: altered.agents.profiles[assignment.profile]!,
      };

      expect(Reflect.set(targets[field], field, value)).toBe(true);
      expect(allowsSharing(altered, left, right), field).toBe(false);
    }
  });
  test('projector exposes executable waves, stage kinds, and corrective action filtering', () => {
    const projector = createSessionActionProjector(config, feature(), 'implementation_new');
    const waveIndices = projector.executableWaveIndices();
    expect(waveIndices.length).toBeGreaterThan(0);
    expect(projector.executableWaveIndices(['develop_change'])).toContain(3);
    expect(projector.executableWaveIndices(['unknown-stage'])).toEqual([]);

    const firstWave = projector.actionsForWave(context, 0, []);
    expect(() => projector.actionsForWave(context, -1, [])).toThrow('wave is unavailable');
    expect(firstWave.length).toBeGreaterThan(0);
    const firstAction = firstWave[0];

    if (!firstAction) throw new Error('projected first wave has no action');
    expect(projector.waveHasStageKind(0, firstAction.stage_kind)).toBe(true);
    expect(projector.waveHasStageKind(-1, firstAction.stage_kind)).toBe(false);
    const stageId = firstAction.stage_id;
    const correction = correctiveExecution(stageId);
    const filtered = projector.actionsForWave(context, 0, [], correction);
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((action) => action.stage_id === stageId)).toBe(true);
    expect(projector.actionsForWave(context, 0, [], { ...correction, stage_ids: ['unknown-stage'] })).toEqual([]);
  });

  test('compiled code workflow preserves every linear wave through delivery', () => {
    const compiled = compileWorkflow(config, team, 'implementation_new');
    expect(waveIds(compiled)).toEqual(linear);
    expect(compiled.waves.at(-1)?.[0]?.kind).toBe('deliver');
  });

  test('compiled default and security workflows publish their exact identity and terminal stage', () => {
    const ordinary = compileWorkflow(config, team, 'bug_fix');
    const elevated = compileWorkflow(config, team, 'bug_fix', ['security']);

    for (const compiled of [ordinary, elevated]) {
      expect(compiled).toMatchObject({
        schema: 'CompiledDevelopmentWorkflow/v1',
        team_id: 'default-development',
        workflow_id: 'bug_fix',
        terminal_stages: ['prepare_delivery'],
      });
    }

    const core = ['diagnostics-researcher', 'code-researcher'];
    expect(ordinary.waves[0]?.[0]?.assignments.map((a) => a.role)).toEqual(core);
    expect(elevated.waves[0]?.[0]?.assignments.map((a) => a.role)).toEqual([...core, 'security-data-researcher']);
  });
  test.each([
    ['an unavailable team or workflow', false],
    ['an unbound clone of loaded project configuration', true],
  ] as const)('compiler rejects %s', (_name, clone) => {
    if (clone) {
      expect(() => compileWorkflow(structuredClone(config), team, 'bug_fix')).toThrow(
        'runtime config must come from loadRuntimeConfig',
      );
    } else {
      expect(() => compileWorkflow(config, 'missing-team', 'bug_fix')).toThrow(
        'development team is unavailable: missing-team',
      );
      expect(() => compileWorkflow(config, team, 'missing-workflow')).toThrow(
        'workflow is not configured for Mastra: missing-workflow',
      );
    }
  });
  test('risk filters cannot remove every effective action or a required artifact producer', () => {
    for (const [all, message] of [
      [true, 'workflow information_research_light has no effective assignments after risk filters'],
      [false, 'effective stage synthesize_research is missing a required stage after risk filters'],
    ] as const)
      withConfigFixture(
        root,
        (yaml) => gateResearch(yaml, all),
        (dir) => {
          expect(() => compileWorkflow(loadRuntimeConfig(dir), team, 'information_research_light')).toThrow(message);

          if (all) expect(() => prepare(dir, research(), context)).toThrow(message);
        },
      );
  });
  test('action binds the complete resolved profile and configured skill refs to current config', () => {
    withConfigFixture(root, configureProfile, (profileRoot, developer) => {
      const loaded = loadRuntimeConfig(profileRoot);
      const state = prepare(profileRoot, feature(), context);
      let current = state;

      for (let i = 0; i < 2; i++) current = advance(profileRoot, current, simulatedReports(current));
      expect(
        current.actions.map((action) => [action.stage_id, action.role, action.resolved_profile.profile_id]),
      ).toEqual([['review_source_prewrite', 'source-planner', 'architect']]);
      current = advance(profileRoot, current, simulatedReports(current));
      const developerAction = current.actions[0];

      if (!developerAction) throw new Error('workflow did not reach its developer action');
      expect(developerAction).toMatchObject({
        model: 'gpt-6-luna',
        reasoning: 'high',
        mutation_scope: 'repository_source',
        context_skill_refs: ['.codex/skills/source-review/SKILL.md'],
        resolved_profile: {
          schema: 'ResolvedAgentProfile/v1',
          config_digest: state.config_digest,
          profile_id: 'executor',
          model: 'gpt-6-luna',
          reasoning: 'high',
          execution_mode: 'fast',
          mutation_scope: 'repository_source',
          tools_policy: {
            id: 'custom_developer',
            source_write: true,
            allowed_tools: developer.allowed_tools,
          },
          egress_policy: { id: 'custom_egress', allowed_hosts: ['docs.example.test'] },
          enforcement_status: 'not_asserted',
        },
      });

      const forged = reseal({
        ...current,
        actions: [
          { ...developerAction, resolved_profile: { ...developerAction.resolved_profile, execution_mode: 'standard' } },
          ...current.actions.slice(1),
        ],
      });

      expect(() => verifyHandoff(loaded, forged)).toThrow(/actions changed/);
    });
  });
  test.each([
    ['team profile mismatch cannot produce a workflow handoff', false],
    ['develop-stage override selects the executor while other develop stages use the team role', true],
  ] as const)('a loaded %s', (_name, override) => {
    withConfigFixture(
      root,
      (yaml) => configureTeam(yaml, override),
      (dir) => {
        const loaded = loadRuntimeConfig(dir);
        const compile = () => compileWorkflow(loaded, team, 'implementation_new');

        if (override) {
          expect(
            compile()
              .waves.flat()
              .find((stage) => stage.id === 'develop_change')?.assignments,
          ).toEqual([{ role: 'developer-orchestrator', profile: 'executor' }]);
          expect(() => compileWorkflow(loaded, team, 'bug_fix')).toThrow(
            'team default-development role/profile does not match workflow bug_fix/develop_fix',
          );
        } else {
          const mismatch =
            'team default-development role/profile does not match workflow implementation_new/research_parallel';

          expect(compile).toThrow(mismatch);
          expect(() => prepare(dir, feature(), context)).toThrow(mismatch);
        }
      },
    );
  });
  test('security risk includes conditional security research while ordinary bug work excludes it', () => {
    const ordinary = prepare(root, selection('bug', 'bug_fix'), context);

    const elevated = prepare(root, { ...selection('bug', 'bug_fix'), risk_flags: ['security'] }, context);

    expect(ordinary.actions.map((action) => action.role)).toEqual(['diagnostics-researcher', 'code-researcher']);
    expect(elevated.actions.map((action) => action.role)).toEqual([
      'diagnostics-researcher',
      'code-researcher',
      'security-data-researcher',
    ]);
    expect(elevated.actions.at(-1)).toMatchObject({ stage_id: 'research_bug', contour: 'security_data' });
  });

  test('a branch joins only after both parallel predecessors and reaches the delivery terminal', () => {
    withConfigFixture(root, splitReview, (branchRoot) => {
      const expectedWaves = linear.with(4, ['validate_parallel', 'independent_review']);
      let state = prepare(branchRoot, feature(), context);

      for (const stages of expectedWaves) {
        expect([...new Set(state.actions.map((action) => action.stage_id))]).toEqual(stages);
        const reports = simulatedReports(state);

        if (stages.includes('independent_review')) {
          const firstBranch = reports.filter((report) => report.stage_id === 'validate_parallel');
          expect(firstBranch.length).toBeGreaterThan(0);
          expect(() => advance(branchRoot, state, firstBranch)).toThrow(/every wave outcome/);
        }

        state = advance(branchRoot, state, reports);
      }

      expect(state.status).toBe('all_reports_collected');
      expect(state.actions).toEqual([]);
    });
  });

  test.each(selections)('collects reports for configured %s flow by complete waves', (workflow, kind, intent) => {
    let state = prepare(root, selection(kind, intent), context);
    expect(state.workflow_id).toBe(workflow);
    expect(state.status).toBe('awaiting_agent_outcomes');

    while (state.status === 'awaiting_agent_outcomes') {
      const previous = state;
      state = advance(root, state, simulatedReports(state));
      expect(state.wave_index).toBe(previous.wave_index + 1);
      expect(state.outcomes.length).toBe(previous.outcomes.length + previous.actions.length);

      if (state.status === 'awaiting_agent_outcomes')
        expect(state.actions.every((action) => action.prior_outcomes.length === state.outcomes.length)).toBe(true);
    }

    expect(state.status).toBe('all_reports_collected');
    expect(state.actions).toEqual([]);
    expect(() => advance(root, state, [])).toThrow(/not awaiting outcomes/);
  });

  test('requires every ordered parallel report before releasing the next wave', () => {
    const state = prepare(root, feature(), context);
    expect(state.actions.length).toBeGreaterThan(1);
    expect(state.actions.every((action) => action.stage_mode === 'parallel')).toBe(true);
    const reports = simulatedReports(state);
    expect(() => advance(root, state, reports.slice(1))).toThrow(/every wave outcome/);
    expect(() => advance(root, state, [...reports].reverse())).toThrow(/binding or order/);
  });

  test('a reported failure blocks the next wave', () => {
    const state = prepare(root, feature(), context);
    const reports = simulatedReports(state);
    reports[0]!.status = 'reported_failed';
    const next = advance(root, state, reports);
    expect(next.status).toBe('blocked');
    expect(next.actions).toEqual([]);
  });

  test('rejects stale or altered handoff and malformed reports', () => {
    const state = prepare(root, research(), context);
    const reports = simulatedReports(state);
    expect(() => advance(root, { ...state, wave_index: 1 }, reports)).toThrow(/digest is stale/);

    for (const [key, value, message] of [
      ['status', 'pass', /status is invalid/],
      ['summary', '', /summary is invalid/],
    ] as const) {
      const invalid = reports.map((report) => ({ ...report, [key]: value }));
      expect(() => advance(root, state, invalid)).toThrow(message);
    }
  });
  test('rejects forged work, attempt, scope, order and simulated tool result bindings', () => {
    const state = prepare(root, feature(), context);
    const reports = simulatedReports(state);
    const first = reports[0]!;

    for (const [field, value, message] of invalidBindings(first, reports[1]!)) {
      const forged = [{ ...first, [field]: value }, ...reports.slice(1)];
      expect(() => advance(root, state, forged), field).toThrow(message);
    }
  });
  test('allows the focused validator pair to share one invocation and rejects cross-wave reuse', () => {
    let state = prepare(root, selection('task', 'task_execution'), context);

    while (state.actions[0]?.stage_id !== 'validate_focused') state = advance(root, state, simulatedReports(state));
    const sharedRef = 'single-focused-validator-invocation';
    const reports = simulatedReports(state);

    for (const report of reports) {
      report.session_result.tool_call_ref = sharedRef;
      report.session_result.agent_id = 'same-validator-agent';
    }

    const canShare = (left: (typeof reports)[number]) =>
      shareReports(config, state.workflow_id, state.actions[0]!, left, state.actions[1]!, reports[1]!);

    expect(canShare(reports[0]!)).toBe(true);
    expect(canShare({ ...reports[0]!, action_id: reports[1]!.action_id })).toBe(false);

    const advanced = advance(root, state, reports);
    expect(
      advanced.outcomes
        .filter((outcome) => outcome.session_result.tool_call_ref === sharedRef)
        .map((outcome) => outcome.role)
        .sort(),
    ).toEqual(['correctness-validator', 'requirements-validator']);
    const nextReports = simulatedReports(advanced);
    nextReports[0]!.session_result.tool_call_ref = sharedRef;
    expect(() => advance(root, advanced, nextReports)).toThrow(/replayed from a prior wave/);
  });

  test('does not extend shared invocation batching to the three-role validation wave', () => {
    let state = prepare(root, feature(), context);

    while (state.actions[0]?.stage_id !== 'validate_parallel') state = advance(root, state, simulatedReports(state));
    const reports = simulatedReports(state);
    reports[0]!.session_result.tool_call_ref = 'same-invocation';
    reports[1]!.session_result.tool_call_ref = 'same-invocation';
    reports[0]!.session_result.agent_id = 'same-agent';
    reports[1]!.session_result.agent_id = 'same-agent';
    expect(() => advance(root, state, reports)).toThrow(/outside an allowed configured slot batch/);
  });
});
