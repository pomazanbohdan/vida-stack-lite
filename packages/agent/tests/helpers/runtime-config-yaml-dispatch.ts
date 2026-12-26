import { expect, spyOn } from 'bun:test';
import { configuredTestContext } from '../configured-context.ts';
import { rejectionReason } from './expect-rejection.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { Workflow } from '@mastra/core/workflows';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { expectAsyncReturned } from './expect-rejection.ts';
import { canonicalJsonDigest, createConfiguredMastra, sanitizeDiagnostic, loadRuntimeConfig } from '../../src/index.ts';
import { parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import type { TrustedHostServices, WorkExecutionContextRequest } from '../../src/runtime-kernel.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import {
  createControlledWorkExecutionContext,
  createControlledWorkflowAttemptFixture,
  createWorkflowUnitComposition,
} from './configured-workflow-unit-host.ts';
import { isBooleanValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { callWithUntrustedArguments as invokeUntrusted } from './untrusted-call.ts';
import { authorityText, required, setFixtureField, mutableClone, fixtureRoot } from './runtime-config-yaml-fixtures.ts';

function hasWorkflowThenMethod(
  descriptor: PropertyDescriptor | undefined,
): descriptor is Omit<PropertyDescriptor, 'value'> & { value: typeof Workflow.prototype.then } {
  return (
    descriptor !== undefined && descriptor.value instanceof Function && descriptor.value === Workflow.prototype.then
  );
}

export async function configuredMastraUnitExecutionFixture(
  failAssignments: boolean | string | { readonly role: string; readonly message: string },
  includeOptionalRiskStage = false,
  sequentialAssignments = false,
) {
  let yaml = authorityText;

  if (includeOptionalRiskStage || sequentialAssignments) {
    const config = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(config.workflows.information_research_light, 'research workflow');

    const researchStage = required(
      workflow.stages.find((stage) => stage.id === 'research_parallel'),
      'parallel research stage',
    );

    if (sequentialAssignments) setFixtureField(researchStage, 'mode', 'single');

    if (includeOptionalRiskStage) {
      const optionalStageId = 'optional_security_research';
      setFixtureField(workflow, 'stages', [
        ...workflow.stages,
        {
          ...structuredClone(researchStage),
          id: optionalStageId,
          required_after: ['research_parallel'],
          risk_flags: ['security'],
        },
      ]);
      setFixtureField(workflow, 'edges', [...workflow.edges, ['research_parallel', optionalStageId]]);
    }

    yaml = stringifyYaml(config, { lineWidth: 0 });
  }

  const root = await fixtureRoot(yaml);
  const config = loadRuntimeConfig(root);
  const projectIds = config.projects.map((project) => project.project_id).sort();
  const projectId = projectIds[0];

  if (!projectId) throw new Error('Mastra unit fixture requires a configured project.');
  const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';
  await mkdir(path.join(root, 'docs/agent-instructions'), { recursive: true });
  await writeFile(
    path.join(root, policyPath),
    `${JSON.stringify(
      {
        schema: 'DocumentationPolicy/v1',
        policy_id: 'configured-mastra-unit-fixture',
        project_id: projectId,
        source_path: policyPath,
        owner: 'runtime-yaml-test',
        required: false,
        canonical_roots: ['docs'],
        map_paths: ['AGENT.sidecar.md'],
        excluded_roots: [],
        changelog_required: false,
        changelog_path: null,
        relations: ['documents'],
        updated_at: '2026-09-28T00:00:00.000Z',
      },
      null,
      2,
    )}\n`,
  );

  const integrationsDigest = loadProjectSetContext(
    root,
    config,
    config.repository.repository_id,
    projectIds,
  ).integrations_digest;

  const workItem: WorkExecutionContextRequest['workItem'] = {
    schema: 'WorkItem/v1',
    id: 'mastra-unit-work',
    provider: 'local',
    provider_type: 'Research',
    canonical_kind: 'research',
    intent: 'information_research',
    project_id: projectId,
    title: 'Configured research workflow fixture',
    description: '',
    labels: [],
    risk_flags: [],
  };

  const contextState = {
    checkpointRevision: 1,
    checkpointDigest: 'c'.repeat(64),
    runtimeRevision: 1,
    ledgerRevision: 1,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };

  const attempts = createControlledWorkflowAttemptFixture();
  const dispatchedRoles: string[] = [];

  const services: TrustedHostServices = {
    governanceCapability: attempts.governanceCapability,
    workflowAttempts: attempts,
    resolveWorkflowWorkItem: (workItemId) => (workItemId === workItem.id ? workItem : null),
    resolveWorkExecutionContext: (invocation) =>
      createControlledWorkExecutionContext({ config, integrationsDigest, contextState, invocation }),
    validateWorkflowAssignmentResult: () => {},
    dispatchWorkflowAssignment: async (invocation) => {
      dispatchedRoles.push(invocation.assignment.role);

      const targetedFailure = isObjectValue(failAssignments) && failAssignments.role === invocation.assignment.role;

      if (isBooleanValue(failAssignments) ? failAssignments : isStringValue(failAssignments) || targetedFailure) {
        throw isStringValue(failAssignments)
          ? failAssignments
          : new Error(
              isObjectValue(failAssignments) ? failAssignments.message : 'controlled research assignment failure',
            );
      }

      return { observed: invocation.assignment.role };
    },
    resolveIdentity: () => null,
    verifyApproval: () => null,
    runtimeRevision: () => ({ sourceRevision: 'fixture-source', currentRevision: contextState.runtimeRevision }),
    casWriter: () => {
      throw new Error('Configured research workflow must not issue a source write.');
    },
  };

  const composition = await createWorkflowUnitComposition({
    authentication: {
      schema: 'TrustedHostAuthentication/v1',
      repositoryRoot: root,
      repositoryId: config.repository.repository_id,
      projectIds,
      integrationsDigest,
      principal: 'fixture:mastra-unit',
      configRevision: config.config_revision,
      permittedOperations: ['workflow', 'runtime.write'],
    },
    services,
  });

  const capability = composition.workflowExecutionCapability;

  if (capability === null) throw new Error('Mastra unit fixture did not issue its workflow capability.');

  const graph = createConfiguredMastra(
    root,
    {
      team_id: 'default-development',
      work_item: {
        kind: 'research',
        intent: 'information_research',
        project: projectId,
        risk_flags: [],
        labels: [],
      },
    },
    { workflowExecutionCapability: capability },
  );

  return { graph, workItem, dispatchedRoles };
}

export const dispatchCases = {
  async 'public Mastra dispatch executes configured research branches through the typed unit adapter'() {
    const fixture = await configuredMastraUnitExecutionFixture(false, true);
    const result = await expectAsyncReturned(() => fixture.graph.dispatch(fixture.workItem.id));
    expect(result.workflowId).toBe('information_research_light');
    expect(result.failedAssignments).toEqual([]);
    expect(result.stageOutputs.research_parallel?.map((output) => output.role)).toEqual([
      'documentation-researcher',
      'code-researcher',
      'platform-researcher',
    ]);
    expect(result.stageOutputs.synthesize_research?.map((output) => output.role)).toEqual(['research-synthesizer']);
    expect(result.stageOutputs.optional_security_research).toEqual([]);

    for (const output of [
      ...(result.stageOutputs.research_parallel ?? []),
      ...(result.stageOutputs.synthesize_research ?? []),
    ]) {
      expect(output.output).toEqual({ observed: output.role });
      expect(output.outputDigest).toBe(canonicalJsonDigest(output.output));
      expect(Object.isFrozen(output.output)).toBe(true);
    }

    expect(fixture.dispatchedRoles.slice().sort()).toEqual([
      'code-researcher',
      'documentation-researcher',
      'platform-researcher',
      'research-synthesizer',
    ]);
  },

  async 'public Mastra dispatch reports failed research assignments and skips later stages'() {
    const fixture = await configuredMastraUnitExecutionFixture(true);
    const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
    expect(() => {
      throw failure;
    }).toThrow(/Mastra configured workflow execution failed: configured workflow assignment failed/i);
    expect(fixture.dispatchedRoles.slice().sort()).toEqual([
      'code-researcher',
      'documentation-researcher',
      'platform-researcher',
    ]);
  },

  async 'public Mastra dispatch reports a non-Error assignment rejection'() {
    const fixture = await configuredMastraUnitExecutionFixture('controlled non-Error assignment failure');
    const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('Expected the public dispatch to reject with an Error.');
    expect(failure.message).toContain('controlled non-Error assignment failure');
    expect(() => {
      throw failure;
    }).toThrow(/Mastra configured workflow execution failed: configured workflow assignment failed/i);
    expect(fixture.dispatchedRoles.slice().sort()).toEqual([
      'code-researcher',
      'documentation-researcher',
      'platform-researcher',
    ]);
  },

  async 'public Mastra dispatch skips the remaining assignments after a sequential failure'() {
    const fixture = await configuredMastraUnitExecutionFixture(
      { role: 'documentation-researcher', message: 'first sequential assignment failed' },
      false,
      true,
    );

    const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
    expect(() => {
      throw failure;
    }).toThrow(/Mastra configured workflow execution failed: configured workflow assignment failed/i);
    expect(fixture.dispatchedRoles).toEqual(['documentation-researcher']);
  },

  async 'a late dependency assignment callback is denied after its workflow finishes'() {
    const thenDescriptor = Object.getOwnPropertyDescriptor(Workflow.prototype, 'then');

    if (!hasWorkflowThenMethod(thenDescriptor)) throw new Error('Workflow then method is unavailable');
    const thenMethod = thenDescriptor.value;
    let late: (() => ReturnType<Parameters<typeof Workflow.prototype.then>[0]['execute']>) | undefined;
    let restoreExecution: (() => void) | undefined;

    const then = spyOn(Workflow.prototype, 'then').mockImplementation(
      new Proxy(thenMethod, {
        apply(target, receiver, argumentsList: Parameters<typeof Workflow.prototype.then>) {
          if (!(receiver instanceof Workflow)) throw new Error('Workflow then receiver is unavailable');
          const [step] = argumentsList;

          if (step.id === 'research_parallel-assignment-0') {
            const execute = step.execute.bind(step);

            const execution = spyOn(step, 'execute').mockImplementation(async (parameters) => {
              late = async () => execute(parameters);

              return execute(parameters);
            });

            restoreExecution = () => execution.mockRestore();
          }

          const appended = target.apply(receiver, argumentsList);

          if (!(appended instanceof Workflow)) throw new Error('Workflow then did not return a workflow');

          return appended;
        },
      }),
    );

    try {
      const fixture = await configuredMastraUnitExecutionFixture(false, false, true);
      const normal = await expectAsyncReturned(() => fixture.graph.dispatch(fixture.workItem.id));
      expect(normal.failedAssignments).toEqual([]);
      const dispatched = [...fixture.dispatchedRoles];
      then.mockRestore();
      restoreExecution?.();

      if (!late) throw new Error('Expected the real assignment callback to execute');
      const result = await expectAsyncReturned(late);

      if (
        !result ||
        !isObjectValue(result) ||
        !('failedAssignments' in result) ||
        !Array.isArray(result.failedAssignments)
      )
        throw new Error('Late assignment did not return a failure result');
      expect(result.failedAssignments).toHaveLength(1);
      expect(result.failedAssignments[0]).toContain('configured workflow execution has stopped');
      expect(fixture.dispatchedRoles).toEqual(dispatched);
    } finally {
      then.mockRestore();
      restoreExecution?.();
    }
  },

  async 'Mastra defaults, hooks, and diagnostic boundaries execute'() {
    const { repositoryRoot, config } = configuredTestContext();
    expect(() => invokeUntrusted(sanitizeDiagnostic, [config, null])).toThrow(/diagnostic|string|non-empty/i);
    expect(Buffer.byteLength(sanitizeDiagnostic(config, 'x'.repeat(10_000)), 'utf8')).toBeLessThanOrEqual(10_000);
    expect(
      Buffer.byteLength(
        sanitizeDiagnostic(
          { ...config, observability: { ...config.observability, max_error_log_bytes: 5 } },
          'abcdefgh',
        ),
        'utf8',
      ),
    ).toBeLessThanOrEqual(5);
    expect(sanitizeDiagnostic(config, 'url=https://alice:supersecret@example.com')).toContain(
      'https://alice:[REDACTED]@example.com',
    );
    expect(sanitizeDiagnostic(config, '42')).toBe('42');
    expect(() => sanitizeDiagnostic(config, 'x'.repeat(4 * 1024 * 1024 + 1))).toThrow(/bounded input/);
    const configured = createConfiguredMastra(repositoryRoot);
    expect(configured.workflowId).toBeTypeOf('string');
    {
      const failure = await rejectionReason(configured.dispatch(''));
      expect(() => {
        throw failure;
      }).toThrow(/work item id/i);
    }

    {
      const failure = await rejectionReason(configured.dispatch('work-coverage'));
      expect(() => {
        throw failure;
      }).toThrow(/opaque host capability/);
    }

    const afterToolCall = configured.hooks.afterToolCall;

    if (!afterToolCall) throw new Error('Expected the configured afterToolCall hook.');
    expect(await afterToolCall({ toolName: 'source.read', input: {}, context: {} })).toBeUndefined();
  },
};
