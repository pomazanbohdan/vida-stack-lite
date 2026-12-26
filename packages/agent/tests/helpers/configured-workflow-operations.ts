import { expect } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';
import { expectRejection } from './expect-rejection.ts';
import type { EvaluationResult } from '../../src/governance/operation-policy.ts';
import { governanceFault, defaultEvaluation, canonicalJsonDigest } from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

async function changeOperation(id: 'readConfig' | 'executeConfiguredWorkflow', field: string, value: string) {
  const document = fx.mutableFixtureConfig();
  const entry = fx.requireFixtureValue(document.operations.registry.find((entry) => entry.id === id));
  fx.setFixtureField(entry, field, value);
  await fx.reloadYaml(stringify(document));
}

export const operationsCases: readonly fx.WorkflowCase[] = [
  fx.scenario('returns the Edictum result when configuration remains current', async () => {
    const result: EvaluationResult = { ...defaultEvaluation, toolName: 'runtime.read' };
    governanceFault.evaluate = async () => result;
    const host = await fx.compose(['workflow', 'runtime.read', 'runtime.write']);

    expect(await host.runtimeKernel.evaluateGovernance('runtime.read', {})).toBe(result);
  }),
  fx.scenario('rejects an Edictum result when configuration changes during governance evaluation', async () => {
    const { resolve: markStarted, promise: started } = Promise.withResolvers<void>();
    const { resolve: releaseEvaluation, promise: evaluation } = Promise.withResolvers<EvaluationResult>();

    governanceFault.evaluate = async () => {
      markStarted();

      return evaluation;
    };

    const host = await fx.compose(['workflow', 'runtime.read', 'runtime.write']);
    let returned = false;

    const pending = host.runtimeKernel.evaluateGovernance('runtime.read', {}).then((result) => {
      returned = true;

      return result;
    });

    await started;
    await writeFile(
      path.join(fx.root, 'agent-runtime.config.v1.yaml'),
      stringify({ ...fx.mutableFixtureConfig(), config_id: 'changed-repository' }),
    );
    releaseEvaluation({ ...defaultEvaluation, toolName: 'runtime.read' });
    await expectRejection(pending, /configuration changed after composition/i);
    expect(returned).toBe(false);
  }),
  fx.scenario('rejects a forged capability before any operation', async () => {
    await expectRejection(fx.dispatchFixture({}, fx.request()), /opaque host capability/);
    expect(fx.calls).toHaveLength(0);
  }),
  ...(['readConfig', 'readProjectContext', 'evaluateGovernance', 'runGovernedWrite'] as const).map<fx.WorkflowCase>(
    (id) =>
      fx.scenario(`blocks kernel ${id} when its configured operation is absent`, async () => {
        const document = fx.mutableFixtureConfig();
        fx.setFixtureField(
          document.operations,
          'registry',
          document.operations.registry.filter((entry) => entry.id !== id),
        );
        await fx.reloadYaml(stringify(document));
        const host = await fx.compose(['workflow', 'runtime.read', 'runtime.write']);

        const invoke = {
          readConfig: () => host.runtimeKernel.readConfig(),
          readProjectContext: () => host.runtimeKernel.readProjectContext(),
          evaluateGovernance: () => host.runtimeKernel.evaluateGovernance('runtime.read', {}),
          runGovernedWrite: () => host.runtimeKernel.runGovernedWrite({}),
        }[id];

        await expectRejection(invoke(), 'configured kernel operation is unavailable: ' + id);
        expect(fx.calls).toHaveLength(0);
      }),
  ),
  ...(
    [
      ['tool', 'runtime.write'],
      ['governance_stage', 'source-write'],
      ['evidence_class', 'Runtime'],
      ['profile', 'researcher'],
    ] as const
  ).map<fx.WorkflowCase>(([field, value]) =>
    fx.scenario(`blocks readConfig when configured ${field} is incompatible`, async () => {
      await changeOperation('readConfig', field, value);
      const host = await fx.compose(['workflow', 'runtime.read', 'runtime.write']);
      await expectRejection(host.runtimeKernel.readConfig(), 'configured kernel operation is unavailable: readConfig');
      expect(fx.calls).toHaveLength(0);
    }),
  ),
  fx.scenario('issues execution only for an authorized host with a service', async () => {
    expect((await fx.compose(['runtime.read'])).workflowExecutionCapability).toBeNull();
    expect((await fx.compose(['workflow'], null)).workflowExecutionCapability).toBeNull();
    const host = await fx.compose();
    expect(await fx.dispatchCurrent(host)).toEqual({
      observed: 'documentation-researcher',
    });
    expect(fx.calls).toHaveLength(1);
    expect(fx.requireFixtureValue(fx.calls[0]).operation.id).toBe('executeConfiguredWorkflow');
    expect(fx.requireFixtureValue(fx.calls[0]).profile).toEqual(
      fx.requireFixtureValue(fx.config.agents.profiles[fx.requireFixtureValue(fx.calls[0]).assignment.profile]),
    );
    expect(fx.requireFixtureValue(fx.calls[0]).roleInstruction).toEqual(
      fx.requireFixtureValue(fx.config.agents.role_instructions[fx.requireFixtureValue(fx.calls[0]).assignment.role]),
    );
    expect(fx.requireFixtureValue(fx.calls[0]).roleInstructionDigest).toBe(
      canonicalJsonDigest(fx.requireFixtureValue(fx.calls[0]).roleInstruction),
    );
    expect(fx.requireFixtureValue(fx.calls[0]).authentication.projectIds).toEqual(['example-project']);
    expect(Object.isFrozen(fx.requireFixtureValue(fx.calls[0]).input)).toBe(true);
  }),
  fx.scenario('passes edited role instructions from project YAML into the host assignment', async () => {
    const original = fx.requireFixtureValue(fx.config.agents.role_instructions['documentation-researcher']).rules[0];
    const originalRule = fx.requireFixtureValue(original);
    const updated = originalRule + ' Preserve the configured source order.';
    await fx.updateRule(originalRule, updated);
    const host = await fx.compose();
    await fx.dispatchCurrent(host);
    expect(fx.calls).toHaveLength(1);
    expect(fx.requireFixtureValue(fx.calls[0]).roleInstruction.rules).toContain(updated);
    expect(fx.requireFixtureValue(fx.calls[0]).roleInstructionDigest).toBe(
      canonicalJsonDigest(fx.requireFixtureValue(fx.config.agents.role_instructions['documentation-researcher'])),
    );
  }),
  fx.scenario('blocks a bound host when project role instructions change', async () => {
    const host = await fx.compose();

    const original = fx.requireFixtureValue(
      fx.requireFixtureValue(fx.config.agents.role_instructions['documentation-researcher']).rules[0],
    );

    await writeFile(
      path.join(fx.root, 'agent-runtime.config.v1.yaml'),
      fx.yaml.replace(original, original + ' Changed after host binding.'),
    );
    await expectRejection(fx.dispatchCurrent(host), /config/i);
    expect(fx.calls).toHaveLength(0);
  }),
  ...(
    [
      ['tool', 'runtime.read'],
      ['governance_stage', 'read-evidence'],
      ['evidence_class', 'Decision'],
      ['profile', 'researcher'],
    ] as const
  ).map<fx.WorkflowCase>(([field, value]) =>
    fx.scenario(`blocks workflow dispatch when configured operation ${field} is incompatible`, async () => {
      await changeOperation('executeConfiguredWorkflow', field, value);
      const host = await fx.compose();
      await expectRejection(fx.dispatchCurrent(host), 'configured workflow operation is unavailable');
      expect(fx.calls).toHaveLength(0);
    }),
  ),
  ...(
    [
      ['missing', null],
      ['tool', 'runtime.write'],
      ['governance_stage', 'source-write'],
      ['evidence_class', 'Runtime'],
      ['profile', 'researcher'],
    ] as const
  ).map<fx.WorkflowCase>(([field, value]) =>
    fx.scenario(`blocks workflow selection when registry declaration ${field} is incompatible`, async () => {
      const document = fx.mutableFixtureConfig();

      if (field === 'missing')
        fx.setFixtureField(
          document.operations,
          'registry',
          document.operations.registry.filter((entry) => entry.id !== 'selectWorkflow'),
        );
      else
        fx.setFixtureField(
          fx.requireFixtureValue(document.operations.registry.find((entry) => entry.id === 'selectWorkflow')),
          field,
          value,
        );
      await fx.reloadYaml(stringify(document));
      const host = await fx.compose();
      await expectRejection(fx.dispatchCurrent(host), 'configured kernel operation is unavailable: selectWorkflow');
      expect(fx.calls).toHaveLength(0);
      expect(fx.resolverCalls).toBe(0);
    }),
  ),
  ...(
    [
      { configDigest: '0'.repeat(64) },
      { workflowId: 'unknown' },
      { teamId: 'unknown' },
      { stageId: 'unknown' },
      { assignmentIndex: 99 },
      { assignmentIndex: -1 },
      { profile: 'executor' },
      { riskFlags: ['security', 'security'] },
    ] as const
  ).map<fx.WorkflowCase>((override) =>
    fx.scenario(`rejects substituted invocation ${JSON.stringify(override)} before dispatch`, async () => {
      const host = await fx.compose();
      await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, fx.request(override)));
      expect(fx.calls).toHaveLength(0);
    }),
  ),
  fx.scenario('blocks changed configuration even without a revision bump', async () => {
    const host = await fx.compose();
    await writeFile(
      path.join(fx.root, 'agent-runtime.config.v1.yaml'),
      stringify({ ...fx.mutableFixtureConfig(), config_id: 'changed-repository' }),
    );
    await expectRejection(fx.dispatchCurrent(host), /config/i);
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('rejects a different repository before invoking the service', async () => {
    const host = await fx.compose();
    await expectRejection(
      fx.dispatchFixture(host.workflowExecutionCapability, fx.request({ repositoryRoot: path.dirname(fx.root) })),
      /repository binding/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('snapshots caller inputs before the asynchronous host boundary', async () => {
    const host = await fx.compose();
    const input = fx.request();
    const result = fx.dispatchFixture(host.workflowExecutionCapability, input);
    input.input.work_item_id = 'substituted';
    fx.setFixtureField(input, 'assignmentIndex', 1);
    await result;
    expect(fx.readRecordField(fx.requireFixtureValue(fx.calls[0]).input, 'work_item_id')).toBe('fixture-work');
    expect(fx.requireFixtureValue(fx.calls[0]).assignment.role).toBe('documentation-researcher');
  }),
  fx.scenario('rejects a risk-gated assignment when its risk is absent', async () => {
    fx.useFeature();
    const host = await fx.compose();
    const workflow = fx.requireFixtureValue(fx.config.workflows.implementation_new);

    const stage = fx.requireFixtureValue(
      workflow.stages.find((value) => value.assignments.some((assignment) => assignment.risk_flags)),
    );

    const assignmentIndex = stage.assignments.findIndex((assignment) => assignment.risk_flags);
    const input = fx.request({ workflowId: 'implementation_new', stageId: stage.id, assignmentIndex });
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), /risk binding/);
    expect(fx.calls).toHaveLength(0);
    fx.workItem.risk_flags = [
      ...fx.requireFixtureValue(fx.requireFixtureValue(stage.assignments[assignmentIndex]).risk_flags),
    ];
    await fx.dispatchFixture(
      host.workflowExecutionCapability,
      fx.request({ workflowId: 'implementation_new', stageId: stage.id, assignmentIndex }),
    );
    expect(fx.calls).toHaveLength(1);
  }),
  fx.scenario('does not grant source-write permission through workflow permission', async () => {
    const host = await fx.compose(['workflow']);

    const stage = fx.requireFixtureValue(
      fx.requireFixtureValue(fx.config.workflows.implementation_new).stages.find((value) => value.kind === 'develop'),
    );

    await expectRejection(
      fx.dispatchFixture(
        host.workflowExecutionCapability,
        fx.request({ workflowId: 'implementation_new', stageId: stage.id }),
      ),
      /runtime.write/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('requires a host approval consumer before claiming a protected source assignment', async () => {
    fx.useFeature();

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      async () => {
        throw new Error('provider must not run');
      },
      () => {},
      fx.fixtureWorkContext,
      fx.fixtureAttempts(),
      undefined,
      null,
    );

    await expectRejection(
      fx.dispatchFixture(host.workflowExecutionCapability, fx.developmentRequest()),
      'trusted host atomic workflow approval service is required',
    );
    expect(fx.calls).toHaveLength(0);
  }),
];
