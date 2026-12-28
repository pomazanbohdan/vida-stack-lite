import { afterEach, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configuredTestContextRoot } from './configured-context.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.ts';
import {
  compileDevelopmentWorkflow,
  effectiveWorkflowRiskFlags,
  executableWorkflowWaveIndices,
} from '../src/orchestration/workflow-plan.ts';
import { sessionActionsForWave } from '../src/orchestration/session-handoff.ts';

import type { WorkItemSelection, WorkflowStage } from '../src/config/runtime-config.ts';
import type { CompiledDevelopmentWorkflow as CompiledPlan } from '../src/orchestration/workflow-plan.ts';

const repositoryRoot = configuredTestContextRoot();
const config = loadRuntimeConfig(repositoryRoot);
const scratchRoots = new Set<string>();

function filteredConfig(name: string, select: (stage: WorkflowStage, index: number) => boolean) {
  const workflow = config.workflows[name];

  if (!workflow) throw new Error('missing workflow ' + name);

  const stages = workflow.stages.map((stage, index) =>
    select(stage, index) ? { ...stage, risk_flags: ['security'] } : stage,
  );

  expect(stages.some((stage, index) => stage !== workflow.stages[index])).toBe(true);

  return loadWorkflow(name, { ...workflow, stages });
}

function loadWorkflow(name: string, workflow: (typeof config.workflows)[string]) {
  const workflows = { ...config.workflows, [name]: workflow };
  const root = mkdtempSync(path.join(tmpdir(), 'vida-workflow-plan-'));
  scratchRoots.add(root);
  writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), JSON.stringify({ ...config, workflows }));
  // Preserve the real repository references that loadRuntimeConfig requires.
  copyFileSync(path.join(repositoryRoot, 'AGENTS.md'), path.join(root, 'AGENTS.md'));
  copyFileSync(path.join(repositoryRoot, 'AGENT.sidecar.md'), path.join(root, 'AGENT.sidecar.md'));
  const packageDocs = path.join(root, 'packages/agent');
  mkdirSync(packageDocs, { recursive: true });
  copyFileSync(new URL('../TESTING.md', import.meta.url), path.join(packageDocs, 'TESTING.md'));

  return loadRuntimeConfig(root);
}

afterEach(() => {
  for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
  scratchRoots.clear();
});

test('effective risk flags preserve caller values and add high only for high lifecycle risk', () => {
  const original = ['security'];
  expect(effectiveWorkflowRiskFlags(undefined)).toEqual([]);
  expect(effectiveWorkflowRiskFlags(original, 'low')).toBe(original);
  expect(effectiveWorkflowRiskFlags(original, 'medium')).toBe(original);
  expect(effectiveWorkflowRiskFlags(original, 'high')).toEqual(['security', 'high']);
  expect(effectiveWorkflowRiskFlags(['high', 'security'], 'high')).toEqual(['high', 'security']);
  expect(effectiveWorkflowRiskFlags(['high', 'high'], 'high')).toEqual(['high', 'high']);
  expect(original).toEqual(['security']);
});

test('executable wave mapping preserves sparse original indexes, action order, and corrective selection', () => {
  const stage = (id: string, assignments: WorkflowStage['assignments']): WorkflowStage => ({
    id,
    kind: 'validate',
    mode: 'parallel',
    assignments,
    consumes: [],
    produces: [],
    required_after: [],
  });

  const plan: Pick<CompiledPlan, 'waves'> = {
    waves: [
      [stage('empty', [])],
      [
        stage('first', [
          { role: 'a', profile: 'architect' },
          { role: 'b', profile: 'reviewer' },
        ]),
        stage('also-first', [{ role: 'c', profile: 'tester' }]),
        stage('inactive-sibling', []),
      ],
      [stage('filtered', [])],
      [stage('last', [{ role: 'd', profile: 'delivery' }])],
    ],
  };

  expect(executableWorkflowWaveIndices(plan)).toEqual([1, 3]);
  expect(executableWorkflowWaveIndices(plan, ['last'])).toEqual([3]);
  expect(executableWorkflowWaveIndices(plan, ['also-first', 'last'])).toEqual([1, 3]);
  expect(executableWorkflowWaveIndices(plan, ['inactive-sibling', 'last'])).toEqual([3]);
  expect(executableWorkflowWaveIndices(plan, [])).toEqual([]);
  expect(executableWorkflowWaveIndices({ waves: [] })).toEqual([]);
});

test('waves keep declaration order and wait for the longest branch at a join', () => {
  const name = 'information_research_light';
  const workflow = config.workflows[name]!;
  const start = workflow.stages[0]!;
  const finish = workflow.stages[1]!;
  const branch = (id: string, parent = start.id) => ({ ...start, id, required_after: [parent] });

  const stages = [
    { ...finish, required_after: ['short', 'deep', 'peer'] },
    branch('short'),
    branch('deep', 'long'),
    branch('peer', 'short'),
    start,
    branch('long'),
  ];

  const edges = stages.flatMap((stage) => stage.required_after.map((id) => [id, stage.id] as const)).reverse();
  const loaded = loadWorkflow(name, { ...workflow, stages, edges });
  const plan = compileDevelopmentWorkflow(loaded, 'default-development', name);
  expect(plan.waves.map((wave) => wave.map((stage) => stage.id))).toEqual([
    [start.id],
    ['short', 'long'],
    ['deep', 'peer'],
    [finish.id],
  ]);
});

test('compiler retains configured topology and exact assignment associations while risk filtering', () => {
  const ordinary = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix');
  const elevated = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix', ['security']);
  expect(ordinary).toMatchObject({
    schema: 'CompiledDevelopmentWorkflow/v1',
    team_id: 'default-development',
    workflow_id: 'bug_fix',
    terminal_stages: ['prepare_delivery'],
  });
  expect(
    ordinary.waves
      .flat()
      .map((stage) => stage.id)
      .sort(),
  ).toEqual(config.workflows.bug_fix!.stages.map((stage) => stage.id).sort());
  expect(ordinary.waves.map((wave) => wave.map((stage) => stage.id))).toEqual(
    elevated.waves.map((wave) => wave.map((stage) => stage.id)),
  );
  expect(ordinary.waves[0]?.[0]?.assignments.map((assignment) => assignment.role)).toEqual([
    'diagnostics-researcher',
    'code-researcher',
  ]);
  expect(elevated.waves[0]?.[0]?.assignments.map((assignment) => assignment.role)).toEqual([
    'diagnostics-researcher',
    'code-researcher',
    'security-data-researcher',
  ]);
  expect(ordinary.waves.flat().find((stage) => stage.id === 'prepare_delivery')?.assignments).toHaveLength(1);
  expect(Object.isFrozen(ordinary)).toBe(true);
  expect(Object.isFrozen(ordinary.waves)).toBe(true);
  expect(Object.isFrozen(ordinary.waves[0])).toBe(true);
  expect(Object.isFrozen(ordinary.waves[0]?.[0]?.assignments)).toBe(true);
});

test('prewriter requires all security risks regardless of their order', () => {
  const name = 'implementation_new';
  const workflow = config.workflows[name]!;

  const load = (flags: string[]) =>
    loadWorkflow(name, {
      ...workflow,
      stages: workflow.stages.map((stage) =>
        stage.id === 'review_source_prewrite'
          ? {
              ...stage,
              assignments: stage.assignments.map((assignment) =>
                assignment.role === 'security-prewriter' ? { ...assignment, risk_flags: flags } : assignment,
              ),
            }
          : stage,
      ),
    });

  const reordered = load(['high', 'migration', 'data_loss', 'security']);
  const plan = compileDevelopmentWorkflow(reordered, 'default-development', name, ['migration']);
  const prewriter = plan.waves.flat().find((stage) => stage.id === 'review_source_prewrite');
  expect(prewriter?.assignments.map(({ role }) => role)).toEqual(['source-planner', 'security-prewriter']);
  expect(() => load(['high', 'data_loss', 'security'])).toThrow(/permits only the exact configured read-only/);
});

test('high lifecycle risk enables the configured read-only security prewriter without changing input flags', () => {
  const flags: string[] = [];
  const low = compileDevelopmentWorkflow(config, 'default-development', 'implementation_new', flags, 'low');
  const high = compileDevelopmentWorkflow(config, 'default-development', 'implementation_new', flags, 'high');

  const selection: WorkItemSelection = {
    team: 'default-development',
    kind: 'feature',
    intent: 'implementation_new',
    project: 'example-project',
    risk_flags: flags,
    labels: [],
  };

  const context = { work_id: 'workflow-plan-case', attempt: 1, scope_digest: 'a'.repeat(64) };
  const prewriterWave = high.waves.findIndex((wave) => wave.some((stage) => stage.id === 'review_source_prewrite'));

  const roles = (plan: CompiledPlan) =>
    plan.waves
      .flat()
      .find((stage) => stage.id === 'review_source_prewrite')
      ?.assignments.map((assignment) => assignment.role);

  expect(prewriterWave).toBeGreaterThanOrEqual(0);
  expect(roles(low)).toEqual(['source-planner']);
  expect(roles(high)).toEqual(['source-planner', 'security-prewriter']);
  expect(flags).toEqual([]);
  expect(executableWorkflowWaveIndices(high, ['review_source_prewrite'])).toEqual([prewriterWave]);

  const actions = sessionActionsForWave(
    config,
    selection,
    context,
    'implementation_new',
    prewriterWave,
    [],
    undefined,
    'high',
  );

  expect(actions.map((action) => [action.stage_id, action.role, action.action_order, action.assignment_index])).toEqual(
    [
      ['review_source_prewrite', 'source-planner', 0, 0],
      ['review_source_prewrite', 'security-prewriter', 1, 1],
    ],
  );
});

test('compiler rejects unavailable, foreign, empty-effective, and unsupported configuration authority', () => {
  expect(() => compileDevelopmentWorkflow(config, 'missing-team', 'bug_fix')).toThrow(
    'development team is unavailable: missing-team',
  );
  expect(() => compileDevelopmentWorkflow(config, 'default-development', 'missing-workflow')).toThrow(
    'workflow is not configured for Mastra: missing-workflow',
  );
  expect(() => compileDevelopmentWorkflow(structuredClone(config), 'default-development', 'bug_fix')).toThrow(
    'runtime config must come from loadRuntimeConfig',
  );

  const filtered = filteredConfig('information_research_light', () => true);

  expect(() => compileDevelopmentWorkflow(filtered, 'default-development', 'information_research_light')).toThrow(
    'workflow information_research_light has no effective assignments after risk filters',
  );
});

test('risk filtering cannot erase a dependency producer or a terminal stage', () => {
  const missingProducer = filteredConfig('information_research_light', (_, index) => index === 0);

  expect(() =>
    compileDevelopmentWorkflow(missingProducer, 'default-development', 'information_research_light'),
  ).toThrow(/missing a required stage after risk filters|without an effective producer after risk filters/);

  const missingTerminal = filteredConfig('bug_fix', (stage) => stage.id === 'prepare_delivery');

  expect(() => compileDevelopmentWorkflow(missingTerminal, 'default-development', 'bug_fix', [])).toThrow(
    'requires effective terminal stage prepare_delivery; check risk filters',
  );
});
