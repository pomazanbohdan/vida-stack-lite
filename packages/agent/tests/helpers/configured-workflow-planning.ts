import { isUnknownFunction } from './untrusted-call.ts';
import { expect } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';
import { expectRejection } from './expect-rejection.ts';
import { callWithUntrustedArguments } from './untrusted-call.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import type { WorkflowStage, WorkItemSelection } from '../../src/config/runtime-config.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { loadRuntimeConfig, canonicalJsonDigest, createConfiguredMastra } from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

const configuredWorkflows: readonly (readonly [
  string,
  WorkItemSelection['intent'],
  WorkItemSelection['kind'],
  string,
  string,
])[] = [
  ['information_research_light', 'information_research', 'research', 'internal', 'Research'],
  ['implementation_new', 'implementation_new', 'feature', 'azure', 'Feature'],
  ['implementation_change', 'implementation_change', 'feature', 'azure', 'Feature'],
  ['bug_fix', 'bug_fix', 'bug', 'azure', 'Bug'],
  ['task_execution', 'task_execution', 'task', 'azure', 'Task'],
];

async function dispatchMastraWithUnknownExecution<T extends object>(execution: { workflowExecutionCapability: T }) {
  const graph: unknown = callWithUntrustedArguments(createConfiguredMastra, [fx.root, {}, execution]);

  if (!isObjectValue(graph) || graph === null) throw new Error('configured graph did not return an object');
  const dispatch: unknown = fx.readRecordField(graph, 'dispatch');

  if (!isUnknownFunction(dispatch)) throw new Error('configured graph has no dispatch function');
  const dispatched: unknown = dispatch.call(graph, fx.workItem.id);

  const result: unknown = await dispatched;

  return result;
}

export const planningCases: readonly fx.WorkflowCase[] = [
  ...configuredWorkflows.map<fx.WorkflowCase>(([workflowId, intent, kind, provider, providerType]) =>
    fx.scenario(`executes every configured stage for ${workflowId} through the host`, async () => {
      fx.bindWorkItem({ intent, canonical_kind: kind, provider, provider_type: providerType });
      await fx.keepOneResearchAssignment(workflowId);
      const host = await fx.compose();
      const graph = fx.configuredGraph(host);
      const result = await graph.dispatch(fx.workItem.id);
      expect(result.workflowId).toBe(workflowId);
      expect(result.failedAssignments).toEqual([]);

      for (const stage of fx.requireFixtureValue(fx.config.workflows[workflowId]).stages) {
        const outputs = fx.requireFixtureValue(result.stageOutputs[stage.id]);

        const stageMatchesRisk =
          !stage.risk_flags?.length || stage.risk_flags.some((risk) => fx.workItem.risk_flags.includes(risk));

        const expected = stageMatchesRisk
          ? stage.assignments.filter(
              (assignment) =>
                !assignment.risk_flags?.length ||
                assignment.risk_flags.some((risk) => fx.workItem.risk_flags.includes(risk)),
            )
          : [];

        expect(outputs.map((value) => value.role)).toEqual(expected.map((a) => a.role));

        for (const call of fx.calls.filter((value) => value.stage.id === stage.id)) {
          for (const prior of stage.required_after)
            expect(fx.readRecordField(fx.readRecordField(call.input, 'stage_outputs'), prior)).toEqual(
              fx.requireFixtureValue(result.stageOutputs[prior]),
            );
        }

        for (const output of outputs) expect(output.outputDigest).toBe(canonicalJsonDigest(output.output));
      }

      expect(fx.calls.length).toBe(Object.values(result.stageOutputs).flat().length);
    }),
  ),
  fx.scenario('always compiles the read-only source plan and keeps security review risk-filtered', () => {
    const compiled = compileDevelopmentWorkflow(fx.config, 'default-development', 'implementation_new', []);
    const prewriter = compiled.waves.flat().find((stage) => stage.id === 'review_source_prewrite');
    expect(prewriter?.mode).toBe('parallel');
    expect(prewriter?.assignments).toEqual([expect.objectContaining({ role: 'source-planner', profile: 'architect' })]);
    expect(prewriter?.required_after).toEqual(['synthesize_task']);
  }),
  ...(['implementation_new', 'implementation_change', 'bug_fix', 'task_execution'] as const).map<fx.WorkflowCase>(
    (workflowId) =>
      fx.scenario(
        `keeps the planner at low risk and enables the security assignment only for protected risks in ${workflowId}`,
        () => {
          const stageFor = (riskFlags: readonly string[]) =>
            compileDevelopmentWorkflow(fx.config, 'default-development', workflowId, riskFlags)
              .waves.flat()
              .find((stage) => stage.id === 'review_source_prewrite');

          expect(stageFor([])?.assignments.map((assignment) => assignment.role)).toEqual(['source-planner']);

          for (const risk of ['security', 'data_loss', 'migration', 'high']) {
            expect(stageFor([risk])?.assignments.map((assignment) => assignment.role)).toEqual([
              'source-planner',
              'security-prewriter',
            ]);
          }
        },
      ),
  ),
  fx.scenario(
    'high lifecycle risk enables the source prewriter with empty packet flags and keeps canonical action ids',
    () => {
      const riskFlags: string[] = [];

      const selection: WorkItemSelection = {
        team: 'default-development',
        kind: 'feature',
        intent: 'implementation_new',
        project: 'example-project',
        risk_flags: riskFlags,
        labels: [],
      };

      const context = { work_id: 'fixture-work', attempt: 1, scope_digest: 'a'.repeat(64) };
      const low = compileDevelopmentWorkflow(fx.config, selection.team, selection.intent, riskFlags, 'low');
      const high = compileDevelopmentWorkflow(fx.config, selection.team, selection.intent, riskFlags, 'high');
      const lowPrewriter = low.waves.flat().find((stage) => stage.id === 'review_source_prewrite');
      const highWaveIndex = high.waves.findIndex((wave) => wave.some((stage) => stage.id === 'review_source_prewrite'));
      const highPrewriter = high.waves[highWaveIndex]?.find((stage) => stage.id === 'review_source_prewrite');

      const actions = sessionActionsForWave(
        fx.config,
        selection,
        context,
        selection.intent,
        highWaveIndex,
        [],
        undefined,
        'high',
      );

      expect(lowPrewriter?.assignments.map((assignment) => assignment.role)).toEqual(['source-planner']);
      expect(highPrewriter?.assignments.map((assignment) => assignment.role)).toEqual([
        'source-planner',
        'security-prewriter',
      ]);
      expect(actions.map((action) => action.role)).toEqual(['source-planner', 'security-prewriter']);
      expect(actions.map((action) => action.action_id)).toEqual(
        [0, 1].map((assignment_index) =>
          canonicalJsonDigest({
            context,
            workflow_id: selection.intent,
            wave_index: highWaveIndex,
            stage_id: 'review_source_prewrite',
            assignment_index,
          }),
        ),
      );
      expect(riskFlags).toEqual([]);
    },
  ),
  fx.scenario('rejects a foreign prewrite stage for low and high-risk Source workflows', async () => {
    const fixture = fx.mutableFixtureConfig();
    const workflow = fx.requireFixtureValue(fixture.workflows.implementation_new);
    const prewriter = fx.requireFixtureValue(workflow.stages.find((stage) => stage.id === 'review_source_prewrite'));
    const developer = fx.requireFixtureValue(workflow.stages.find((stage) => stage.kind === 'develop'));
    fx.setFixtureField(prewriter, 'id', 'foreign_source_prewrite');
    fx.setFixtureField(developer, 'required_after', ['foreign_source_prewrite']);
    fx.setFixtureField(
      workflow,
      'edges',
      workflow.edges.map(([from, to]) => [
        from === 'review_source_prewrite' ? 'foreign_source_prewrite' : from,
        to === 'review_source_prewrite' ? 'foreign_source_prewrite' : to,
      ]),
    );
    await writeFile(path.join(fx.root, 'agent-runtime.config.v1.yaml'), stringify(fixture));
    expect(() => loadRuntimeConfig(fx.root)).toThrow(
      /permits only the exact configured read-only source planner and risk-filtered security prewriter/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  ...(
    [
      [
        'planner absent',
        (stage: WorkflowStage) =>
          fx.setFixtureField(
            stage,
            'assignments',
            stage.assignments.filter((assignment) => assignment.role !== 'source-planner'),
          ),
      ],
      [
        'planner replaced by another read-only role',
        (stage: WorkflowStage) => {
          const planner = fx.requireFixtureValue(
            stage.assignments.find((assignment) => assignment.role === 'source-planner'),
          );

          fx.setFixtureField(planner, 'role', 'correctness-validator');
          fx.setFixtureField(planner, 'profile', 'reviewer-correctness');
        },
      ],
      [
        'planner risk-filtered',
        (stage: WorkflowStage) => {
          fx.setFixtureField(
            fx.requireFixtureValue(stage.assignments.find((assignment) => assignment.role === 'source-planner')),
            'risk_flags',
            ['high'],
          );
        },
      ],
      ['whole stage risk-filtered', (stage: WorkflowStage) => fx.setFixtureField(stage, 'risk_flags', ['high'])],
      ['planner and security made serial', (stage: WorkflowStage) => fx.setFixtureField(stage, 'mode', 'single')],
      [
        'planner moved after the security assignment',
        (stage: WorkflowStage) => fx.setFixtureField(stage, 'assignments', [...stage.assignments].reverse()),
      ],
    ] as const
  ).map<fx.WorkflowCase>(([label, changeStage]) =>
    fx.scenario(`rejects a read-only bypass shape when ${label}`, async () => {
      const fixture = fx.mutableFixtureConfig();

      const stage = fx.requireFixtureValue(
        fx
          .requireFixtureValue(fixture.workflows.implementation_new)
          .stages.find((value) => value.id === 'review_source_prewrite'),
      );

      changeStage(stage);
      await writeFile(path.join(fx.root, 'agent-runtime.config.v1.yaml'), stringify(fixture));
      expect(() => loadRuntimeConfig(fx.root)).toThrow(
        /permits only the exact configured read-only source planner|cannot produce its stage artifacts/,
      );
      expect(fx.calls).toHaveLength(0);
    }),
  ),
  fx.scenario('rejects a pre-development validator that produces ValidationReceipt/v1', async () => {
    const fixture = fx.mutableFixtureConfig();

    const stage = fx.requireFixtureValue(
      fx
        .requireFixtureValue(fixture.workflows.implementation_new)
        .stages.find((value) => value.id === 'review_source_prewrite'),
    );

    fx.setFixtureField(fx.requireFixtureValue(stage.assignments[0]), 'role', 'security-data-validator');
    fx.setFixtureField(stage, 'produces', ['ValidationReceipt/v1']);
    await writeFile(path.join(fx.root, 'agent-runtime.config.v1.yaml'), stringify(fixture));
    expect(() => loadRuntimeConfig(fx.root)).toThrow(
      /cannot produce its stage artifacts|requires the configured read-only source planner/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('rejects a source writer that precedes the configured prewriter', async () => {
    const fixture = fx.mutableFixtureConfig();
    const workflow = fx.requireFixtureValue(fixture.workflows.implementation_new);
    const prewriter = fx.requireFixtureValue(workflow.stages.find((stage) => stage.id === 'review_source_prewrite'));
    const developer = fx.requireFixtureValue(workflow.stages.find((stage) => stage.kind === 'develop'));
    fx.setFixtureField(prewriter, 'required_after', ['develop_change']);
    fx.setFixtureField(developer, 'required_after', ['synthesize_task']);
    fx.setFixtureField(
      workflow,
      'edges',
      workflow.edges
        .filter(
          ([from, to]) =>
            !(from === 'synthesize_task' && to === 'review_source_prewrite') &&
            !(from === 'review_source_prewrite' && to === 'develop_change'),
        )
        .concat([
          ['synthesize_task', 'develop_change'],
          ['develop_change', 'review_source_prewrite'],
        ]),
    );
    await writeFile(path.join(fx.root, 'agent-runtime.config.v1.yaml'), stringify(fixture));
    expect(() => loadRuntimeConfig(fx.root)).toThrow(
      /permits only the exact configured read-only source planner and risk-filtered security prewriter before development/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('rejects missing post-write validation even when the prewriter is configured', async () => {
    const fixture = fx.mutableFixtureConfig();
    const workflow = fx.requireFixtureValue(fixture.workflows.implementation_new);
    fx.setFixtureField(
      workflow,
      'stages',
      workflow.stages.filter((stage) => stage.id !== 'validate_parallel'),
    );
    fx.setFixtureField(
      workflow,
      'edges',
      workflow.edges.filter(([from, to]) => from !== 'validate_parallel' && to !== 'validate_parallel'),
    );
    const tester = fx.requireFixtureValue(workflow.stages.find((stage) => stage.kind === 'test'));
    const delivery = fx.requireFixtureValue(workflow.stages.find((stage) => stage.kind === 'deliver'));
    fx.setFixtureField(tester, 'required_after', ['develop_change']);
    fx.setFixtureField(
      tester,
      'consumes',
      tester.consumes.filter((artifact) => artifact !== 'ValidationReceipt/v1'),
    );
    fx.setFixtureField(
      delivery,
      'consumes',
      delivery.consumes.filter((artifact) => artifact !== 'ValidationReceipt/v1'),
    );
    fx.setFixtureField(workflow, 'edges', [...workflow.edges, ['develop_change', tester.id]]);
    await writeFile(path.join(fx.root, 'agent-runtime.config.v1.yaml'), stringify(fixture));
    expect(() => loadRuntimeConfig(fx.root)).toThrow(/must include post-write validation, test, and delivery stages/);
    expect(fx.calls).toHaveLength(0);
  }),
  ...(
    [
      ['research_parallel', 'implementation_new'],
      ['develop_change', 'implementation_new'],
    ] as const
  ).map<fx.WorkflowCase>(([stageId, workflowId]) =>
    fx.scenario(`continues to reject an arbitrary empty required ${stageId} stage`, async () => {
      const fixture = fx.mutableFixtureConfig();
      const workflow = fx.requireFixtureValue(fixture.workflows[workflowId]);
      const stage = fx.requireFixtureValue(workflow.stages.find((value) => value.id === stageId));

      if (stage.kind === 'research') {
        fx.setFixtureField(
          stage,
          'assignments',
          stage.assignments.map((assignment) => ({ ...assignment, risk_flags: ['high'] })),
        );
      } else {
        fx.setFixtureField(stage, 'risk_flags', ['high']);
      }

      await fx.reloadYaml(stringify(fixture));
      expect(() => compileDevelopmentWorkflow(fx.config, 'default-development', workflowId, [])).toThrow(
        /missing a required stage after risk filters|without an effective producer|requires effective terminal stage/,
      );
      expect(fx.calls).toHaveLength(0);
    }),
  ),
  fx.scenario('requires an actual execution capability even when preview compilation succeeded', async () => {
    await expectRejection(createConfiguredMastra(fx.root).dispatch(fx.workItem.id), /opaque host capability/);
    await expectRejection(
      dispatchMastraWithUnknownExecution({ workflowExecutionCapability: {} }),
      /opaque host capability/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('rejects workflow edges that diverge from declared stage prerequisites', async () => {
    const fixture = fx.mutableFixtureConfig();
    const workflow = fx.requireFixtureValue(fixture.workflows.information_research_light);
    fx.setFixtureField(
      workflow,
      'edges',
      workflow.edges.filter(
        ([from, to]) => !(from === workflow.entry_stage && to === fx.requireFixtureValue(workflow.stages[1]).id),
      ),
    );
    await writeFile(path.join(fx.root, 'agent-runtime.config.v1.yaml'), stringify(fixture));
    expect(() => loadRuntimeConfig(fx.root)).toThrow(/prerequisites do not match edges/);
    expect(fx.calls).toHaveLength(0);
  }),
];
