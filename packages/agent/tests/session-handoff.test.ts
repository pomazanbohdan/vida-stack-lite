import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { initializeProjectFromBundle } from '../bin/init-core.ts';
import { loadRuntimeConfig, type AgentRuntimeConfig, type WorkItemSelection } from '../src/config/runtime-config.js';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.js';
import {
  advanceSessionWorkflowHandoff,
  allowsSharedInvocationForConfiguredSlots,
  createSessionActionProjector,
  prepareSessionWorkflowHandoff,
  prepareSessionWorkflowHandoffFromConfig,
  validateSessionAgentOutcome,
  validateSessionWorkflowHandoffFromConfig,
  type SessionAgentAction,
  type SessionAgentOutcome,
  type SessionHandoffContext,
  type SessionWorkflowHandoff,
} from '../src/orchestration/session-handoff.js';
import {
  compileDevelopmentWorkflow,
  effectiveWorkflowRiskFlags,
  executableWorkflowWaveIndices,
} from '../src/orchestration/workflow-plan.js';
import type { CorrectiveExecution } from '../src/orchestration/final-assurance.js';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let root = '';

type MutableOutcome = {
  -readonly [Key in keyof SessionAgentOutcome]: Key extends 'session_result'
    ? {
        -readonly [
          ResultKey in keyof SessionAgentOutcome['session_result']
        ]: SessionAgentOutcome['session_result'][ResultKey];
      }
    : SessionAgentOutcome[Key];
};

type MutableYamlRecord = Record<string, unknown>;

function isRecord(value: unknown): value is MutableYamlRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function recordAt(value: MutableYamlRecord, key: string): MutableYamlRecord {
  const nested = value[key];

  if (!isRecord(nested)) throw new Error(`configuration field ${key} is not an object`);

  return nested;
}

function arrayAt(value: MutableYamlRecord, key: string): unknown[] {
  const nested = value[key];

  if (!Array.isArray(nested)) throw new Error(`configuration field ${key} is not an array`);

  return nested;
}

function parseConfig(rootPath: string): MutableYamlRecord {
  const parsed: unknown = parseYaml(readFileSync(path.join(rootPath, 'agent-runtime.config.v1.yaml'), 'utf8'));

  if (!isRecord(parsed)) throw new Error('runtime configuration YAML is not an object');

  return parsed;
}

function writeConfig(rootPath: string, config: MutableYamlRecord): void {
  writeFileSync(path.join(rootPath, 'agent-runtime.config.v1.yaml'), stringifyYaml(config));
}

function reportAt(reports: readonly MutableOutcome[], index: number): MutableOutcome {
  const report = reports[index];

  if (!report) throw new Error(`simulated report ${index} is missing`);

  return report;
}

async function createFixture(): Promise<string> {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'vida-session-handoff-'));

  if (root) {
    // Handoff cases vary configuration; initialize once and copy isolated inputs without Host state.
    cpSync(root, fixtureRoot, {
      recursive: true,
      dereference: false,
      filter: (entry) => path.basename(entry) !== '.agent',
    });

    return fixtureRoot;
  }

  const bundleRoot = path.join(fixtureRoot, 'vida-agent');
  mkdirSync(bundleRoot);

  for (const entry of ['templates', 'instructions', 'schemas', 'TESTING.md', 'package.json'])
    cpSync(path.join(packageRoot, entry), path.join(bundleRoot, entry), { recursive: true, dereference: false });
  expect(
    await initializeProjectFromBundle(
      { projectRoot: fixtureRoot, repository: 'session-handoff-test', projectMappings: ['refactoring=.'] },
      bundleRoot,
    ),
  ).toMatchObject({ status: 'initialized' });

  return fixtureRoot;
}

async function withConfigFixture(body: (fixtureRoot: string) => void | Promise<void>): Promise<void> {
  const deadline = performance.now() + 5_000;
  const fixtureRoot = await createFixture();
  let failure: { error: unknown } | undefined;

  try {
    await body(fixtureRoot);
    expect(performance.now()).toBeLessThan(deadline);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (failure) {
            console.error('Retained failed session configuration fixture: ' + fixtureRoot);

            return;
          }

          rmSync(fixtureRoot, { recursive: true, force: true });

          if (performance.now() >= deadline) throw new Error('Session configuration cleanup exhausted its deadline');
        },
      ],
      failure,
    );
  }
}

beforeAll(async () => {
  root = await createFixture();
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const context: SessionHandoffContext = { work_id: 'work-17', attempt: 2, scope_digest: 'a'.repeat(64) };

const selections: ReadonlyArray<readonly [string, WorkItemSelection['kind'], WorkItemSelection['intent']]> = [
  ['information_research_light', 'research', 'information_research'],
  ['implementation_new', 'feature', 'implementation_new'],
  ['implementation_change', 'feature', 'implementation_change'],
  ['bug_fix', 'bug', 'bug_fix'],
  ['task_execution', 'task', 'task_execution'],
];

function selection(kind: WorkItemSelection['kind'], intent: WorkItemSelection['intent']): WorkItemSelection {
  return { team: 'default-development', kind, intent, project: 'refactoring', risk_flags: [], labels: [] };
}

function simulatedReports(
  state: SessionWorkflowHandoff,
  status: SessionAgentOutcome['status'] = 'reported_complete',
): MutableOutcome[] {
  return state.actions.map((action) => {
    const summary = `${action.role} returned a simulated session result`;

    return {
      action_id: action.action_id,
      handoff_digest: state.digest,
      work_id: action.work_id,
      attempt: action.attempt,
      scope_digest: action.scope_digest,
      wave_index: action.wave_index,
      action_order: action.action_order,
      stage_id: action.stage_id,
      role: action.role,
      status,
      summary,
      session_result: {
        issue_id: `simulated-issue-${action.action_id}`,
        agent_id: `simulated-agent-${action.action_order}`,
        tool_call_ref: `simulated-tool-${action.action_id}`,
        output_digest: canonicalJsonDigest(summary),
      },
      evidence_refs: [`simulated-evidence:${action.action_id}`],
    };
  });
}

describe('advisory session agent handoff', () => {
  test('context and outcome validation enforce exact fields, scalar bounds and returned evidence', () => {
    const config = loadRuntimeConfig(root);
    const selected = selection('research', 'information_research');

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
      expect(() => prepareSessionWorkflowHandoffFromConfig(config, selected, candidate)).toThrow(message);
    }

    const extraContext = { ...context, extra: true };
    expect(() => prepareSessionWorkflowHandoffFromConfig(config, selected, extraContext)).toThrow('context fields');
    const state = prepareSessionWorkflowHandoffFromConfig(config, selected, context);
    const action = state.actions[0];

    if (!action) throw new Error('Research workflow has no first action');
    const report = reportAt(simulatedReports(state), 0);

    const changes: readonly [string, unknown, string][] = [
      ['stage_id', 'foreign', 'binding or order'],
      ['role', 'foreign', 'binding or order'],
      ['status', 'pass', 'status'],
      ['summary', 4, 'summary'],
      ['summary', 'x'.repeat(4097), 'summary'],
      ['evidence_refs', {}, 'evidence'],
      ['evidence_refs', [4], 'evidence'],
      ['evidence_refs', [''], 'evidence'],
      ['evidence_refs', ['x'.repeat(513)], 'evidence'],
      ['session_result', null, 'session result'],
      ['session_result', { ...report.session_result, extra: true }, 'session result'],
    ];

    for (const [field, value, message] of changes) {
      const candidate = { ...report };
      Reflect.set(candidate, field, value);
      expect(() => validateSessionAgentOutcome(state, action, candidate), field).toThrow(message);
    }

    for (const field of ['issue_id', 'agent_id', 'tool_call_ref'] as const)
      for (const value of [4, '', 'x'.repeat(257)]) {
        const candidate = { ...report, session_result: { ...report.session_result } };
        Reflect.set(candidate.session_result, field, value);
        expect(() => validateSessionAgentOutcome(state, action, candidate), field).toThrow('session result');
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
    const config = loadRuntimeConfig(root);

    const state = prepareSessionWorkflowHandoffFromConfig(
      config,
      selection('research', 'information_research'),
      context,
    );

    const reseal = (candidate: SessionWorkflowHandoff): SessionWorkflowHandoff => {
      const { digest: _digest, ...body } = candidate;

      return { ...body, digest: canonicalJsonDigest(body) };
    };

    const schema = { ...state };
    Reflect.set(schema, 'schema', 'foreign');
    expect(() => validateSessionWorkflowHandoffFromConfig(config, schema)).toThrow('schema');
    const extraState = { ...state, extra: true };
    expect(() => validateSessionWorkflowHandoffFromConfig(config, extraState)).toThrow('fields');

    for (const [changed, message] of [
      [{ ...state, config_digest: '0'.repeat(64) }, 'configuration changed'],
      [{ ...state, binding_id: 'foreign' }, 'workflow selection changed'],
      [{ ...state, actions: [] }, 'actions changed'],
    ] as const)
      expect(() => validateSessionWorkflowHandoffFromConfig(config, reseal(changed))).toThrow(message);
    const blocked = advanceSessionWorkflowHandoff(root, state, simulatedReports(state, 'reported_failed'));
    expect(blocked.status).toBe('blocked');
    expect(blocked.actions).toEqual([]);
    expect(() => validateSessionWorkflowHandoffFromConfig(config, blocked)).not.toThrow();
    expect(() => advanceSessionWorkflowHandoff(root, blocked, [])).toThrow('not awaiting outcomes');
    expect(() =>
      validateSessionWorkflowHandoffFromConfig(config, reseal({ ...blocked, actions: state.actions })),
    ).toThrow('terminal state');
    const invalidStatus = { ...blocked };
    Reflect.set(invalidStatus, 'status', 'foreign');
    expect(() => validateSessionWorkflowHandoffFromConfig(config, reseal(invalidStatus))).toThrow('terminal state');
  });

  test('workflow risk and executable-wave helpers preserve configured boundaries', async () => {
    const flags = ['security'] as const;
    expect(effectiveWorkflowRiskFlags(undefined, 'high')).toEqual(['high']);
    expect(effectiveWorkflowRiskFlags(flags, 'high')).toEqual(['security', 'high']);
    expect(effectiveWorkflowRiskFlags(['high'], 'high')).toEqual(['high']);
    expect(effectiveWorkflowRiskFlags(flags, 'low')).toBe(flags);

    const plan = {
      waves: [[{ id: 'empty', assignments: [] }], [{ id: 'worker', assignments: [{ role: 'tester' }] }]],
    } as unknown as Parameters<typeof executableWorkflowWaveIndices>[0];

    expect(executableWorkflowWaveIndices(plan)).toEqual([1]);
    expect(executableWorkflowWaveIndices(plan, ['worker'])).toEqual([1]);
    expect(executableWorkflowWaveIndices(plan, ['missing'])).toEqual([]);

    await withConfigFixture((fixtureRoot) => {
      const configRecord = parseConfig(fixtureRoot);
      const workflow = recordAt(recordAt(configRecord, 'workflows'), 'implementation_new');
      const stages = arrayAt(workflow, 'stages');

      const researchStage = stages.find(
        (stage): stage is MutableYamlRecord => isRecord(stage) && stage.id === 'research_parallel',
      );

      if (!researchStage) throw new Error('implementation workflow is missing its research stage');
      const optionalStageFixture = structuredClone(researchStage);
      optionalStageFixture.id = 'optional_security_research';
      optionalStageFixture.risk_flags = ['security'];
      optionalStageFixture.required_after = ['research_parallel'];
      stages.push(optionalStageFixture);
      arrayAt(workflow, 'edges').push(['research_parallel', 'optional_security_research']);
      const assignmentStage = structuredClone(researchStage);
      assignmentStage.id = 'optional_assignment_research';
      assignmentStage.required_after = ['research_parallel'];
      assignmentStage.risk_flags = [];
      const assignments = arrayAt(assignmentStage, 'assignments');

      for (const assignment of assignments) {
        if (!isRecord(assignment)) throw new Error('Research assignment is not a record');
        assignment.risk_flags = [];
      }

      const gated = assignments[0];

      if (!isRecord(gated) || typeof gated.role !== 'string' || assignments.length < 2)
        throw new Error('Research assignments are missing');
      gated.risk_flags = ['security'];
      stages.push(assignmentStage);
      arrayAt(workflow, 'edges').push(['research_parallel', 'optional_assignment_research']);

      const prewriter = stages.find(
        (stage): stage is MutableYamlRecord => isRecord(stage) && stage.id === 'review_source_prewrite',
      );

      if (!prewriter) throw new Error('Source prewriter stage is missing');
      prewriter.risk_flags = [];

      const planner = arrayAt(prewriter, 'assignments').find(
        (assignment): assignment is MutableYamlRecord => isRecord(assignment) && assignment.role === 'source-planner',
      );

      if (!planner) throw new Error('Source planner assignment is missing');
      planner.risk_flags = [];
      writeConfig(fixtureRoot, configRecord);

      const fixtureConfig = loadRuntimeConfig(fixtureRoot);
      const compiled = compileDevelopmentWorkflow(fixtureConfig, 'default-development', 'implementation_new');
      const optionalStage = compiled.waves.flat().find((stage) => stage.id === 'optional_security_research');
      expect(optionalStage).toBeDefined();
      expect(optionalStage?.assignments).toEqual([]);
      const withoutSecurity = compiled.waves.flat().find((stage) => stage.id === assignmentStage.id);
      expect(withoutSecurity?.assignments.map((assignment) => assignment.role)).toEqual(
        assignments.slice(1).map((assignment) => {
          if (!isRecord(assignment) || typeof assignment.role !== 'string')
            throw new Error('Research assignment role is missing');

          return assignment.role;
        }),
      );
      const risks = ['security'];

      const withSecurity = compileDevelopmentWorkflow(
        fixtureConfig,
        'default-development',
        'implementation_new',
        risks,
      );

      const included = withSecurity.waves.flat().find((stage) => stage.id === assignmentStage.id);
      expect(included?.assignments).toHaveLength(assignments.length);
      expect(included?.assignments[0]?.role).toBe(gated.role);
      expect(withSecurity.waves.map((wave) => wave.map((stage) => stage.id))).toEqual(
        compiled.waves.map((wave) => wave.map((stage) => stage.id)),
      );
      expect(risks).toEqual(['security']);
    });

    const config = loadRuntimeConfig(root);
    const elevatedTask = compileDevelopmentWorkflow(config, 'default-development', 'task_execution', [], 'high');
    const prewriteStage = elevatedTask.waves.flat().find((stage) => stage.id === 'review_source_prewrite');
    expect(prewriteStage?.assignments.some((assignment) => assignment.role === 'security-prewriter')).toBe(true);
  });

  test('shared invocation slots require the configured focused read-only validator pair', () => {
    const config = loadRuntimeConfig(root);
    const left = { workflow_id: 'task_execution', stage_id: 'validate_focused', assignment_index: 0 };
    const right = { workflow_id: 'task_execution', stage_id: 'validate_focused', assignment_index: 1 };
    expect(allowsSharedInvocationForConfiguredSlots(config, left, right)).toBe(true);
    expect(allowsSharedInvocationForConfiguredSlots(config, right, left)).toBe(true);
    expect(allowsSharedInvocationForConfiguredSlots(config, left, left)).toBe(false);
    expect(allowsSharedInvocationForConfiguredSlots(config, { ...left, workflow_id: 'bug_fix' }, right)).toBe(false);
    expect(allowsSharedInvocationForConfiguredSlots(config, { ...left, stage_id: 'missing' }, right)).toBe(false);
    expect(allowsSharedInvocationForConfiguredSlots(config, { ...left, assignment_index: 99 }, right)).toBe(false);

    const nonParallel = structuredClone(config) as unknown as {
      workflows: Record<string, { stages: Array<{ id: string; kind: string; mode: string }> }>;
    };

    const stage = nonParallel.workflows.task_execution!.stages.find((entry) => entry.id === 'validate_focused');

    if (!stage) throw new Error('focused validator stage is missing');
    stage.mode = 'single';
    expect(allowsSharedInvocationForConfiguredSlots(nonParallel as unknown as AgentRuntimeConfig, left, right)).toBe(
      false,
    );

    const nonValidate = structuredClone(config) as unknown as {
      workflows: Record<string, { stages: Array<{ id: string; kind: string }> }>;
    };

    const alteredStage = nonValidate.workflows.task_execution!.stages.find((entry) => entry.id === 'validate_focused');

    if (!alteredStage) throw new Error('focused validator stage is missing');
    alteredStage.kind = 'develop';
    expect(allowsSharedInvocationForConfiguredSlots(nonValidate as unknown as AgentRuntimeConfig, left, right)).toBe(
      false,
    );

    const unexpectedRoles = structuredClone(config) as unknown as {
      workflows: Record<string, { stages: Array<{ id: string; assignments: Array<{ role: string }> }> }>;
    };

    const alteredAssignments = unexpectedRoles.workflows.task_execution!.stages.find(
      (entry) => entry.id === 'validate_focused',
    )?.assignments;

    if (!alteredAssignments?.[0]) throw new Error('focused validator assignment is missing');
    alteredAssignments[0].role = 'tester';
    expect(
      allowsSharedInvocationForConfiguredSlots(unexpectedRoles as unknown as AgentRuntimeConfig, left, right),
    ).toBe(false);

    const mutatingProfile = structuredClone(config) as unknown as AgentRuntimeConfig & {
      agents: { profiles: Record<string, { mutation_scope: string }> };
    };

    const focusedStage = config.workflows.task_execution?.stages.find((entry) => entry.id === 'validate_focused');
    const assignment = focusedStage?.assignments[0];

    if (!assignment) throw new Error('focused validator assignment is missing');
    const profile = mutatingProfile.agents.profiles[assignment.profile];

    if (!profile) throw new Error('focused validator profile is missing');
    profile.mutation_scope = 'repository_source';
    expect(
      allowsSharedInvocationForConfiguredSlots(mutatingProfile as unknown as AgentRuntimeConfig, left, right),
    ).toBe(false);
  });

  test('projector exposes executable waves, stage kinds, and corrective action filtering', () => {
    const projector = createSessionActionProjector(
      loadRuntimeConfig(root),
      selection('feature', 'implementation_new'),
      'implementation_new',
    );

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

    const correctiveExecution: CorrectiveExecution = {
      schema: 'CorrectiveExecution/v1',
      base_run_id: 'base-run',
      engine_run_id: '00000000-0000-4000-8000-000000000001',
      correction_generation: 1,
      stage_ids: [stageId],
      authorization: {
        schema: 'CorrectiveAssignmentAuthorization/v1',
        path: '.agent/work/work-17/correction-authorization.json',
        sha256: 'c'.repeat(64),
      },
    };

    const filtered = projector.actionsForWave(context, 0, [], correctiveExecution);
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((action) => action.stage_id === stageId)).toBe(true);
    expect(projector.actionsForWave(context, 0, [], { ...correctiveExecution, stage_ids: ['unknown-stage'] })).toEqual(
      [],
    );
  });

  test('compiled code workflow preserves every linear wave through delivery', () => {
    const compiled = compileDevelopmentWorkflow(loadRuntimeConfig(root), 'default-development', 'implementation_new');
    expect(compiled.waves.map((wave) => wave.map((stage) => stage.id))).toEqual([
      ['research_parallel'],
      ['synthesize_task'],
      ['review_source_prewrite'],
      ['develop_change'],
      ['validate_parallel'],
      ['test_repository'],
      ['prepare_delivery'],
    ]);
    expect(compiled.waves.at(-1)?.[0]?.kind).toBe('deliver');
  });

  test('compiled default and security workflows publish their exact identity and terminal stage', () => {
    const config = loadRuntimeConfig(root);
    const ordinary = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix');
    const elevated = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix', ['security']);

    for (const compiled of [ordinary, elevated]) {
      expect(compiled).toMatchObject({
        schema: 'CompiledDevelopmentWorkflow/v1',
        team_id: 'default-development',
        workflow_id: 'bug_fix',
        terminal_stages: ['prepare_delivery'],
      });
    }

    const ordinaryResearch = ordinary.waves[0]?.[0];
    const elevatedResearch = elevated.waves[0]?.[0];

    if (!ordinaryResearch || !elevatedResearch) throw new Error('compiled bug workflow has no research stage');
    expect(ordinaryResearch.assignments.map((assignment) => assignment.role)).toEqual([
      'diagnostics-researcher',
      'code-researcher',
    ]);
    expect(elevatedResearch.assignments.map((assignment) => assignment.role)).toEqual([
      'diagnostics-researcher',
      'code-researcher',
      'security-data-researcher',
    ]);
  });

  test('compiler rejects an unavailable team or workflow', () => {
    const config = loadRuntimeConfig(root);
    expect(() => compileDevelopmentWorkflow(config, 'missing-team', 'bug_fix')).toThrow(
      'development team is unavailable: missing-team',
    );
    expect(() => compileDevelopmentWorkflow(config, 'default-development', 'missing-workflow')).toThrow(
      'workflow is not configured for Mastra: missing-workflow',
    );
  });

  test('compiler rejects an unbound clone of loaded project configuration', () => {
    const config = loadRuntimeConfig(root);
    const clone = structuredClone(config);
    expect(() => compileDevelopmentWorkflow(clone, 'default-development', 'bug_fix')).toThrow(
      'runtime config must come from loadRuntimeConfig',
    );
  });

  test('risk filters cannot remove every effective action or a required artifact producer', async () => {
    await withConfigFixture((emptyRoot) => {
      const config = parseConfig(emptyRoot);
      const research = recordAt(recordAt(config, 'workflows'), 'information_research_light');

      for (const stage of arrayAt(research, 'stages')) {
        if (!isRecord(stage)) throw new Error('research stage is not an object');
        stage.risk_flags = ['security'];
      }

      writeConfig(emptyRoot, config);
      const loaded = loadRuntimeConfig(emptyRoot);
      expect(() => compileDevelopmentWorkflow(loaded, 'default-development', 'information_research_light')).toThrow(
        'workflow information_research_light has no effective assignments after risk filters',
      );
      expect(() =>
        prepareSessionWorkflowHandoff(emptyRoot, selection('research', 'information_research'), context),
      ).toThrow('workflow information_research_light has no effective assignments after risk filters');
    });

    await withConfigFixture((missingProducerRoot) => {
      const config = parseConfig(missingProducerRoot);
      const research = recordAt(recordAt(config, 'workflows'), 'information_research_light');
      const firstStage = arrayAt(research, 'stages')[0];

      if (!isRecord(firstStage)) throw new Error('research workflow has no first stage');
      firstStage.risk_flags = ['security'];
      writeConfig(missingProducerRoot, config);
      expect(() =>
        compileDevelopmentWorkflow(
          loadRuntimeConfig(missingProducerRoot),
          'default-development',
          'information_research_light',
        ),
      ).toThrow('effective stage synthesize_research is missing a required stage after risk filters');
    });
  });

  test('action binds the complete resolved profile and configured skill refs to current config', async () => {
    await withConfigFixture((profileRoot) => {
      const config = parseConfig(profileRoot);
      const agents = recordAt(config, 'agents');
      const executor = recordAt(recordAt(agents, 'profiles'), 'executor');
      executor.model = 'gpt-6-luna';
      executor.reasoning = 'high';
      executor.execution_mode = 'fast';
      executor.tools_policy = 'custom_developer';
      executor.egress_policy = 'custom_egress';
      const toolPolicies = recordAt(agents, 'tool_policies');
      toolPolicies.custom_developer = structuredClone(recordAt(toolPolicies, 'developer'));
      recordAt(agents, 'egress_policies').custom_egress = { allowed_hosts: ['docs.example.test'] };
      const implementation = recordAt(recordAt(config, 'workflows'), 'implementation_new');

      const develop = arrayAt(implementation, 'stages').find(
        (stage): stage is MutableYamlRecord => isRecord(stage) && stage.id === 'develop_change',
      );

      if (!develop) throw new Error('implementation workflow has no develop stage');
      develop.context_skill_refs = ['.codex/skills/source-review/SKILL.md'];
      writeConfig(profileRoot, config);
      const loaded = loadRuntimeConfig(profileRoot);
      const state = prepareSessionWorkflowHandoff(profileRoot, selection('feature', 'implementation_new'), context);
      let current = state;

      for (let i = 0; i < 2; i++)
        current = advanceSessionWorkflowHandoff(profileRoot, current, simulatedReports(current));
      expect(
        current.actions.map((action) => [action.stage_id, action.role, action.resolved_profile.profile_id]),
      ).toEqual([['review_source_prewrite', 'source-planner', 'architect']]);
      current = advanceSessionWorkflowHandoff(profileRoot, current, simulatedReports(current));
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
            allowed_tools: recordAt(recordAt(agents, 'tool_policies'), 'developer').allowed_tools,
          },
          egress_policy: { id: 'custom_egress', allowed_hosts: ['docs.example.test'] },
          enforcement_status: 'not_asserted',
        },
      });
      const { digest: _oldDigest, ...currentBody } = current;

      const changedBody: Omit<SessionWorkflowHandoff, 'digest'> = {
        ...currentBody,
        actions: current.actions.map((action, index): SessionAgentAction =>
          index === 0
            ? { ...action, resolved_profile: { ...action.resolved_profile, execution_mode: 'standard' } }
            : action,
        ),
      };

      const changed: SessionWorkflowHandoff = { ...changedBody, digest: canonicalJsonDigest(changedBody) };
      expect(() => validateSessionWorkflowHandoffFromConfig(loaded, changed)).toThrow(/actions changed/);
    });
  });

  test('a loaded team profile mismatch cannot produce a workflow handoff', async () => {
    await withConfigFixture((mismatchRoot) => {
      const config = parseConfig(mismatchRoot);
      const team = recordAt(recordAt(config, 'teams'), 'default-development');
      recordAt(team, 'roles')['code-researcher'] = 'researcher';
      writeConfig(mismatchRoot, config);

      const loaded = loadRuntimeConfig(mismatchRoot);

      const mismatch =
        'team default-development role/profile does not match workflow implementation_new/research_parallel';

      expect(() => compileDevelopmentWorkflow(loaded, 'default-development', 'implementation_new')).toThrow(mismatch);
      expect(() =>
        prepareSessionWorkflowHandoff(mismatchRoot, selection('feature', 'implementation_new'), context),
      ).toThrow(mismatch);
    });
  });

  test('a loaded develop-stage override selects the executor while other develop stages use the team role', async () => {
    await withConfigFixture((overrideRoot) => {
      const config = parseConfig(overrideRoot);
      const team = recordAt(recordAt(config, 'teams'), 'default-development');
      recordAt(team, 'roles')['developer-orchestrator'] = 'tester';
      recordAt(team, 'stage_overrides').develop_change = 'executor';
      writeConfig(overrideRoot, config);

      const loaded = loadRuntimeConfig(overrideRoot);
      const compiled = compileDevelopmentWorkflow(loaded, 'default-development', 'implementation_new');
      expect(compiled.waves.flat().find((stage) => stage.id === 'develop_change')?.assignments).toEqual([
        { role: 'developer-orchestrator', profile: 'executor' },
      ]);
      expect(() => compileDevelopmentWorkflow(loaded, 'default-development', 'bug_fix')).toThrow(
        'team default-development role/profile does not match workflow bug_fix/develop_fix',
      );
    });
  });

  test('security risk includes conditional security research while ordinary bug work excludes it', () => {
    const ordinary = prepareSessionWorkflowHandoff(root, selection('bug', 'bug_fix'), context);

    const elevated = prepareSessionWorkflowHandoff(
      root,
      { ...selection('bug', 'bug_fix'), risk_flags: ['security'] },
      context,
    );

    expect(ordinary.actions.map((action) => action.role)).toEqual(['diagnostics-researcher', 'code-researcher']);
    expect(elevated.actions.map((action) => action.role)).toEqual([
      'diagnostics-researcher',
      'code-researcher',
      'security-data-researcher',
    ]);
    expect(elevated.actions.at(-1)).toMatchObject({ stage_id: 'research_bug', contour: 'security_data' });
  });

  test('a branch joins only after both parallel predecessors and reaches the delivery terminal', async () => {
    await withConfigFixture((branchRoot) => {
      const config = parseConfig(branchRoot);
      const workflow = recordAt(recordAt(config, 'workflows'), 'implementation_new');
      const stages = arrayAt(workflow, 'stages');

      const validate = stages.find(
        (stage): stage is MutableYamlRecord => isRecord(stage) && stage.id === 'validate_parallel',
      );

      const testStage = stages.find(
        (stage): stage is MutableYamlRecord => isRecord(stage) && stage.id === 'test_repository',
      );

      if (!validate || !testStage) throw new Error('implementation workflow is missing a required stage');
      arrayAt(testStage, 'required_after').push('independent_review');
      const validateIndex = stages.indexOf(validate);
      const assignments = arrayAt(validate, 'assignments');

      const requirements = assignments.findIndex(
        (assignment) => isRecord(assignment) && assignment.role === 'requirements-validator',
      );

      if (requirements < 0) throw new Error('implementation workflow is missing the requirements validator');
      stages.splice(validateIndex + 1, 0, {
        ...structuredClone(validate),
        id: 'independent_review',
        mode: 'single',
        assignments: assignments.splice(requirements, 1),
      });
      arrayAt(workflow, 'edges').push(
        ['develop_change', 'independent_review'],
        ['independent_review', 'test_repository'],
      );
      writeConfig(branchRoot, config);

      const expectedWaves = [
        ['research_parallel'],
        ['synthesize_task'],
        ['review_source_prewrite'],
        ['develop_change'],
        ['validate_parallel', 'independent_review'],
        ['test_repository'],
        ['prepare_delivery'],
      ];

      let state = prepareSessionWorkflowHandoff(branchRoot, selection('feature', 'implementation_new'), context);

      for (const stages of expectedWaves) {
        expect([...new Set(state.actions.map((action) => action.stage_id))]).toEqual(stages);
        const reports = simulatedReports(state);

        if (stages.includes('independent_review')) {
          const firstBranch = reports.filter((report) => report.stage_id === 'validate_parallel');
          expect(firstBranch.length).toBeGreaterThan(0);
          expect(() => advanceSessionWorkflowHandoff(branchRoot, state, firstBranch)).toThrow(/every wave outcome/);
        }

        state = advanceSessionWorkflowHandoff(branchRoot, state, reports);
      }

      expect(state.status).toBe('all_reports_collected');
      expect(state.actions).toEqual([]);
    });
  });

  test.each(selections)('collects reports for configured %s flow by complete waves', (workflow, kind, intent) => {
    let state = prepareSessionWorkflowHandoff(root, selection(kind, intent), context);
    expect(state.workflow_id).toBe(workflow);
    expect(state.status).toBe('awaiting_agent_outcomes');

    while (state.status === 'awaiting_agent_outcomes') {
      const previous = state;
      state = advanceSessionWorkflowHandoff(root, state, simulatedReports(state));
      expect(state.wave_index).toBe(previous.wave_index + 1);
      expect(state.outcomes.length).toBe(previous.outcomes.length + previous.actions.length);

      if (state.status === 'awaiting_agent_outcomes')
        expect(state.actions.every((action) => action.prior_outcomes.length === state.outcomes.length)).toBe(true);
    }

    expect(state.status).toBe('all_reports_collected');
    expect(state.actions).toEqual([]);
    expect(() => advanceSessionWorkflowHandoff(root, state, [])).toThrow(/not awaiting outcomes/);
  });

  test('requires every ordered parallel report before releasing the next wave', () => {
    const state = prepareSessionWorkflowHandoff(root, selection('feature', 'implementation_new'), context);
    expect(state.actions.length).toBeGreaterThan(1);
    expect(state.actions.every((action) => action.stage_mode === 'parallel')).toBe(true);
    const reports = simulatedReports(state);
    expect(() => advanceSessionWorkflowHandoff(root, state, reports.slice(1))).toThrow(/every wave outcome/);
    expect(() => advanceSessionWorkflowHandoff(root, state, [...reports].reverse())).toThrow(/binding or order/);
  });

  test('a reported failure blocks the next wave', () => {
    const state = prepareSessionWorkflowHandoff(root, selection('feature', 'implementation_new'), context);
    const reports = simulatedReports(state);
    reportAt(reports, 0).status = 'reported_failed';
    const next = advanceSessionWorkflowHandoff(root, state, reports);
    expect(next.status).toBe('blocked');
    expect(next.actions).toEqual([]);
  });

  test('rejects stale or altered handoff and malformed reports', () => {
    const state = prepareSessionWorkflowHandoff(root, selection('research', 'information_research'), context);
    const reports = simulatedReports(state);
    expect(() => advanceSessionWorkflowHandoff(root, { ...state, wave_index: 1 }, reports)).toThrow(/digest is stale/);

    const malformedStatuses = reports.map((report) => {
      const malformed = { ...report };
      Reflect.set(malformed, 'status', 'pass');

      return malformed;
    });

    expect(() => advanceSessionWorkflowHandoff(root, state, malformedStatuses)).toThrow(/status is invalid/);
    expect(() =>
      advanceSessionWorkflowHandoff(
        root,
        state,
        reports.map((report) => ({ ...report, summary: '' })),
      ),
    ).toThrow(/summary is invalid/);
  });

  test('rejects forged work, attempt, scope, order and simulated tool result bindings', () => {
    const state = prepareSessionWorkflowHandoff(root, selection('feature', 'implementation_new'), context);
    const reports = simulatedReports(state);

    const replace = (field: string, value: unknown): SessionAgentOutcome[] => [
      { ...reportAt(reports, 0), [field]: value },
      ...reports.slice(1),
    ];

    const malformedBindings: ReadonlyArray<readonly [string, unknown]> = [
      ['work_id', 'foreign-work'],
      ['attempt', 3],
      ['scope_digest', 'b'.repeat(64)],
      ['wave_index', 1],
      ['action_order', 1],
      ['handoff_digest', 'b'.repeat(64)],
      ['action_id', 'forged'],
    ];

    for (const [field, value] of malformedBindings)
      expect(() => advanceSessionWorkflowHandoff(root, state, replace(field, value))).toThrow(/binding or order/);
    expect(() =>
      advanceSessionWorkflowHandoff(
        root,
        state,
        replace('session_result', { ...reportAt(reports, 0).session_result, output_digest: 'b'.repeat(64) }),
      ),
    ).toThrow(/session result is invalid/);
    expect(() =>
      advanceSessionWorkflowHandoff(
        root,
        state,
        replace('session_result', {
          ...reportAt(reports, 0).session_result,
          tool_call_ref: reportAt(reports, 1).session_result.tool_call_ref,
        }),
      ),
    ).toThrow(/outside an allowed configured slot batch/);
    expect(() => advanceSessionWorkflowHandoff(root, state, replace('session_result', undefined))).toThrow(
      /canonical|session result/i,
    );
    expect(() => advanceSessionWorkflowHandoff(root, state, replace('approved', true))).toThrow(
      /outcome fields are invalid/,
    );
  });

  test('allows the focused validator pair to share one invocation and rejects cross-wave reuse', () => {
    let state = prepareSessionWorkflowHandoff(root, selection('task', 'task_execution'), context);

    while (state.actions[0]?.stage_id !== 'validate_focused')
      state = advanceSessionWorkflowHandoff(root, state, simulatedReports(state));
    const sharedRef = 'single-focused-validator-invocation';
    const reports = simulatedReports(state);

    for (const report of reports) {
      report.session_result.tool_call_ref = sharedRef;
      report.session_result.agent_id = 'same-validator-agent';
    }

    const advanced = advanceSessionWorkflowHandoff(root, state, reports);
    expect(
      advanced.outcomes
        .filter((outcome) => outcome.session_result.tool_call_ref === sharedRef)
        .map((outcome) => outcome.role)
        .sort(),
    ).toEqual(['correctness-validator', 'requirements-validator']);
    const nextReports = simulatedReports(advanced);
    reportAt(nextReports, 0).session_result.tool_call_ref = sharedRef;
    expect(() => advanceSessionWorkflowHandoff(root, advanced, nextReports)).toThrow(/replayed from a prior wave/);
  });

  test('does not extend shared invocation batching to the three-role validation wave', () => {
    let state = prepareSessionWorkflowHandoff(root, selection('feature', 'implementation_new'), context);

    while (state.actions[0]?.stage_id !== 'validate_parallel')
      state = advanceSessionWorkflowHandoff(root, state, simulatedReports(state));
    const reports = simulatedReports(state);
    reportAt(reports, 0).session_result.tool_call_ref = 'same-invocation';
    reportAt(reports, 1).session_result.tool_call_ref = 'same-invocation';
    reportAt(reports, 0).session_result.agent_id = 'same-agent';
    reportAt(reports, 1).session_result.agent_id = 'same-agent';
    expect(() => advanceSessionWorkflowHandoff(root, state, reports)).toThrow(
      /outside an allowed configured slot batch/,
    );
  });
});
