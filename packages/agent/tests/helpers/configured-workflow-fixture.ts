import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { callWithUntrustedArguments } from './untrusted-call.ts';
import { parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import type { AgentRuntimeConfig, WorkItemSelection } from '../../src/config/runtime-config.ts';
import type {
  TrustedWorkflowAssignment,
  TrustedHostServices,
  TrustedHostComposition,
  WorkflowExecutionCapability,
  WorkflowAssignmentRequest,
  WorkExecutionContextRequest,
} from '../../src/runtime-kernel.ts';
import type { WorkExecutionContext } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import { workflowWorkItemSchema } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import type { WorkflowAttemptReceipt } from '../../src/host-state.ts';
import type { ApprovalConsumer, AttemptFixture } from './configured-workflow-unit-host.ts';
import type { z } from 'zod';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import {
  activateDoubles,
  isPlainRecord,
  loadRuntimeConfig,
  runtimeConfigDigest,
  canonicalJsonDigest,
  controlledWorkContextDigest,
  createControlledWorkExecutionContext,
  createControlledWorkflowAttemptFixture,
  createWorkflowUnitComposition,
  loadProjectSetContext,
  createConfiguredMastra,
  createTestTrustedHostLauncherCapability,
  dispatchWorkflowAssignment,
} from './configured-workflow-runtime.ts';

export type WorkflowWorkItem = z.infer<typeof workflowWorkItemSchema>;

export type FixtureRequest = Omit<WorkflowAssignmentRequest, 'input' | 'workContextDigest'> & {
  input: { work_item_id: string };
  workContextDigest?: string;
  riskFlags?: readonly string[];
  profile?: string;
};

const bundle = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
export let root: string;
export let yaml: string;
export let config: AgentRuntimeConfig;
export let calls: TrustedWorkflowAssignment[];
export let workItem: WorkflowWorkItem;

type ContextState = {
  checkpointRevision: number;
  checkpointDigest: string;
  runtimeRevision: number;
  ledgerRevision: number;
  expiresAt: string;
};

export let contextState: ContextState;

export let resolverCalls: number;
let fixtureProjectIntegrationsDigest: string;

export function fixtureIntegrationsDigest() {
  return fixtureProjectIntegrationsDigest;
}

const template = (await readFile(path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8'))
  .replaceAll('{{BUNDLE}}', 'runtime')
  .replaceAll('{{REPOSITORY}}', 'example-repository')
  .replaceAll('{{REPOSITORY_PREFIX}}', 'EXAMPLEREPOSITORY')
  .replaceAll('{{PROJECT}}', 'example-project')
  .replaceAll('{{PRODUCT_PREFIX}}', 'EXAMPLEPROJECT');

export async function prepareWorkflow() {
  activateDoubles(true);

  try {
    root = await mkdtemp(path.join(tmpdir(), 'configured-workflow-unit-'));
    await mkdir(path.join(root, 'runtime'), { recursive: true });
    const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';
    await mkdir(path.join(root, 'docs/agent-instructions'), { recursive: true });
    await writeFile(
      path.join(root, policyPath),
      `${JSON.stringify(
        {
          schema: 'DocumentationPolicy/v1',
          policy_id: 'configured-workflow-fixture',
          project_id: 'example-project',
          source_path: policyPath,
          owner: 'workflow-test',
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

    yaml = template;
    await writeFile(path.join(root, 'agent-runtime.config.v1.yaml'), yaml);
    await writeFile(path.join(root, 'AGENTS.md'), '# Generic test entry\n');
    await writeFile(path.join(root, 'AGENT.sidecar.md'), '# Isolated project fixture\n');
    config = loadRuntimeConfig(root);
    fixtureProjectIntegrationsDigest = loadProjectSetContext(
      root,
      config,
      config.repository.repository_id,
      [...config.projects.map((entry) => entry.project_id)].sort(),
    ).integrations_digest;
    calls = [];
    resolverCalls = 0;
    workItem = {
      schema: 'WorkItem/v1',
      id: 'fixture-work',
      provider: 'internal',
      provider_type: 'Research',
      canonical_kind: 'research',
      intent: 'information_research',
      project_id: 'example-project',
      title: 'Research fixture',
      description: '',
      labels: [],
      risk_flags: [],
    };
    contextState = {
      checkpointRevision: 1,
      checkpointDigest: 'c'.repeat(64),
      runtimeRevision: 1,
      ledgerRevision: 1,
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    };
  } catch (error) {
    activateDoubles(false);
    throw error;
  }
}

export async function closeWorkflow() {
  activateDoubles(false);

  if (root) await rm(root, { recursive: true, force: true });
}

export function bindWorkItem(override: Partial<WorkflowWorkItem>) {
  workItem = { ...workItem, ...override };
}

export function useFeature() {
  bindWorkItem({
    provider: 'azure',
    provider_type: 'Feature',
    canonical_kind: 'feature',
    intent: 'implementation_new',
  });
}

export function refreshProjects() {
  fixtureProjectIntegrationsDigest = loadProjectSetContext(root, config, config.repository.repository_id, [
    'a-project',
    'example-project',
  ]).integrations_digest;
}

export async function reloadYaml(text: string) {
  await writeFile(path.join(root, 'agent-runtime.config.v1.yaml'), text);
  config = loadRuntimeConfig(root);
}

export async function updateRule(originalRule: string, updated: string) {
  yaml = yaml.replace(originalRule, updated);
  await reloadYaml(yaml);
}

export function setFixtureField<Target extends object, Value>(target: Target, field: PropertyKey, value: Value): void {
  if (!Reflect.set(target, field, value)) throw new Error('Fixture mutation requires a mutable document.');
}

let parsedTemplate: AgentRuntimeConfig | undefined;

export function mutableFixtureConfig(): AgentRuntimeConfig {
  if (yaml !== template) return structuredClone(parseRuntimeConfigYaml(yaml));
  parsedTemplate ??= parseRuntimeConfigYaml(template);

  return structuredClone(parsedTemplate);
}

export async function keepOneResearchAssignment(workflowId: string): Promise<void> {
  const fixture = mutableFixtureConfig();
  const workflow = requireFixtureValue(fixture.workflows[workflowId]);
  const research = workflow.stages.find((stage) => stage.kind === 'research');

  if (!research) return;
  const assignment = requireFixtureValue(research.assignments.find(({ risk_flags }) => !risk_flags?.length));
  setFixtureField(research, 'assignments', [assignment]);
  await reloadYaml(stringify(fixture));
}

export function requireFixtureValue<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error('configured fixture is missing a required element');

  return value;
}

export async function dispatchFixture<T extends object | null>(capability: T, requestValue: FixtureRequest) {
  return await callWithUntrustedArguments(dispatchWorkflowAssignment, [capability, requestValue]);
}

export function requireWorkflowCapability(host: TrustedHostComposition): WorkflowExecutionCapability {
  const capability = host.workflowExecutionCapability;

  if (capability === null) throw new Error('configured workflow fixture requires its issued execution capability');

  return capability;
}

export function readRecordField<T>(value: T, field: string) {
  if (!isPlainRecord(value)) throw new Error('expected an object field');

  return value[field];
}

export const fixtureAttempts = createControlledWorkflowAttemptFixture;

export function foreignAttemptReceipt(receipt: WorkflowAttemptReceipt): WorkflowAttemptReceipt {
  const attempt = { ...receipt.attempt, assignment_id: 'a'.repeat(64) };

  return {
    ...receipt,
    attempt: {
      ...attempt,
      attempt_id: canonicalJsonDigest({
        assignment_id: attempt.assignment_id,
        request_digest: attempt.request_digest,
        lease: attempt.lease,
        previous_attempt_id: attempt.previous_attempt_id,
      }),
    },
  };
}

function withoutWorkflowApproval(attempts: AttemptFixture): NonNullable<TrustedHostServices['workflowAttempts']> {
  const {
    claimWorkflowAssignmentWithApproval: _claimWithApproval,
    beginWorkflowAttemptEffect: _beginEffect,
    completeWorkflowAttemptWithApproval: _completeWithApproval,
    ...workflowAttempts
  } = attempts;

  return workflowAttempts;
}

export async function compose(
  permittedOperations: Parameters<
    typeof createTestTrustedHostLauncherCapability
  >[0]['authentication']['permittedOperations'] = ['workflow', 'runtime.write'],
  service: NonNullable<TrustedHostServices['dispatchWorkflowAssignment']> | null = async (value) => {
    calls.push(value);

    return { observed: value.assignment.role };
  },
  validateResult: TrustedHostServices['validateWorkflowAssignmentResult'] | null = () => {},
  resolveContext: TrustedHostServices['resolveWorkExecutionContext'] | null = fixtureWorkContext,
  attempts: AttemptFixture | null = fixtureAttempts(),
  migrationRebindVerifier?: TrustedHostServices['migrationRebindVerifier'],
  consumeWorkflowApproval: ApprovalConsumer | null = (_invocation, _action, _requestDigest, apply) => apply(),
  authenticationIntegrationsDigest: string = fixtureIntegrationsDigest(),
) {
  const unfinishedServices = {};

  if (attempts) Object.assign(unfinishedServices, { governanceCapability: attempts.governanceCapability });

  if (attempts)
    Object.assign(unfinishedServices, {
      workflowAttempts:
        consumeWorkflowApproval === null
          ? withoutWorkflowApproval(attempts)
          : Object.assign(attempts, { approvalPolicy: consumeWorkflowApproval }),
    });

  if (migrationRebindVerifier) Object.assign(unfinishedServices, { migrationRebindVerifier });

  Object.assign(unfinishedServices, {
    resolveWorkflowWorkItem: () => {
      resolverCalls += 1;

      return workItem;
    },
  });

  if (validateResult) Object.assign(unfinishedServices, { validateWorkflowAssignmentResult: validateResult });

  if (resolveContext) Object.assign(unfinishedServices, { resolveWorkExecutionContext: resolveContext });

  const services: TrustedHostServices = Object.assign(unfinishedServices, {
    resolveIdentity: () => null,
    verifyApproval: () => null,
    runtimeRevision: () => ({ sourceRevision: 'fixture-source', currentRevision: contextState.runtimeRevision }),
    timingSink: { record: () => {} },
    casWriter: () => {
      throw new Error('Unit dispatch must not write source');
    },
  });

  if (service) Object.assign(services, { dispatchWorkflowAssignment: service });

  return createWorkflowUnitComposition({
    authentication: {
      schema: 'TrustedHostAuthentication/v1',
      repositoryRoot: root,
      repositoryId: config.repository.repository_id,
      projectIds: [...config.projects.map((entry) => entry.project_id)].sort(),
      integrationsDigest: authenticationIntegrationsDigest,
      principal: 'fixture:executor',
      configRevision: config.config_revision,
      permittedOperations,
    },
    services,
  });
}

export function request(
  overrides: Partial<FixtureRequest> = {},
): FixtureRequest & Pick<WorkflowAssignmentRequest, 'workContextDigest'> {
  const value = {
    repositoryRoot: root,
    configDigest: runtimeConfigDigest(config),
    teamId: 'default-development',
    workflowId: 'information_research_light',
    stageId: requireFixtureValue(config.workflows.information_research_light).entry_stage,
    assignmentIndex: 0,
    workItemId: 'fixture-work',
    workItemDigest: canonicalJsonDigest(workItem),
    input: { work_item_id: 'fixture-work' },
    ...overrides,
  };

  const context = fixtureWorkContext({
    workItem,
    teamId: value.teamId,
    workflowId: value.workflowId,
    stageId: value.stageId,
    assignmentIndex: value.assignmentIndex,
  });

  return { ...value, workContextDigest: contextAuthorityDigest(context), ...overrides };
}

export function fixtureWorkContext(
  invocation: Pick<WorkExecutionContextRequest, 'teamId' | 'workflowId' | 'workItem' | 'stageId' | 'assignmentIndex'>,
): WorkExecutionContext {
  return createControlledWorkExecutionContext({
    config,
    integrationsDigest: fixtureIntegrationsDigest(),
    contextState,
    invocation,
  });
}

export function contextAuthorityDigest(context: WorkExecutionContext): string {
  return controlledWorkContextDigest(context);
}

export function configuredGraph(host: Awaited<ReturnType<typeof compose>>, requestWorkItem?: WorkItemSelection) {
  return createConfiguredMastra(
    root,
    {
      team_id: 'default-development',
      work_item: requestWorkItem ?? {
        kind: workItem.canonical_kind,
        intent: workItem.intent,
        project: workItem.project_id,
        labels: workItem.labels,
        risk_flags: workItem.risk_flags,
      },
    },
    { workflowExecutionCapability: requireWorkflowCapability(host) },
  );
}

export function isUnknownFunction<T>(value: T): value is T & ((...args: unknown[]) => void) {
  return isFunctionValue(value);
}

export function dispatchCurrent(host: TrustedHostComposition) {
  return dispatchFixture(host.workflowExecutionCapability, request());
}

export function composeApproved(
  service: NonNullable<TrustedHostServices['dispatchWorkflowAssignment']>,
  attempts: AttemptFixture,
) {
  return compose(
    ['workflow', 'runtime.write'],
    service,
    () => {},
    fixtureWorkContext,
    attempts,
    undefined,
    async (_invocation, _action, _digest, apply) => apply(),
  );
}

export function developmentRequest() {
  return request({ workflowId: 'implementation_new', stageId: 'develop_change' });
}

export async function observeAssignment(call: TrustedWorkflowAssignment) {
  calls.push(call);

  return {};
}

export function scenario(title: string, run: () => void | Promise<void>): WorkflowCase {
  return [title, run];
}

export type WorkflowCase = readonly [title: string, run: () => Promise<void> | void];
