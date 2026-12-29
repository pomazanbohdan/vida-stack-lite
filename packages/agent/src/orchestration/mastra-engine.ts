/**
 * Orchestration engine seam: the only module of this boundary that resolves
 * @mastra packages at load time. The cold-safe packet/receipt builders,
 * validators and shared helpers stay in ./mastra-boundary.ts; this module
 * imports them statically one way only (engine -> boundary), and mastra-boundary
 * never imports this module, so the cold graph stays free of engine packages.
 */
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import type { ToolBeforeHookResult, ToolHookContext, ToolHooks } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import z from 'zod';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  selectWorkflow,
  type AgentRoleProfile,
  type AgentRuntimeConfig,
  type WorkItemSelection,
  type WorkflowStage,
} from '../config/runtime-config.js';
import {
  assertCanonicalJsonValue,
  canonicalJsonDigest,
  freezeJsonValue,
  isPlainRecord,
} from '../contracts/public-ingress.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { finishWorkspaceDatabaseCloseAsync, type DatabaseWorkOutcome } from '../config/workspace-database-raw.js';
import {
  dispatchWorkflowAssignment,
  prepareWorkflowExecution,
  type WorkflowExecutionCapability,
} from '../runtime-kernel.js';
import { compileDevelopmentWorkflow, type CompiledDevelopmentWorkflow } from './workflow-plan.js';
// Cold-safe shared helpers live in mastra-boundary.ts; the dependency runs one
// way (engine -> boundary), never back.
import { allChecksPass, definedValue, nonEmpty, sanitizeDiagnostic } from './mastra-boundary.js';
import { requireCondition as assert, SHA256_HEX } from '../contracts/check-primitives.js';

const workflowStateSchema = z
  .object({
    workItemId: z.string().min(1),
    workflowId: z.string().min(1),
    stageOutputs: z.record(
      z.string(),
      z.array(
        z
          .object({
            stageId: z.string(),
            assignmentIndex: z.number().int().nonnegative(),
            role: z.string(),
            outputDigest: z.string().regex(SHA256_HEX),
            output: z.unknown(),
          })
          .strict(),
      ),
    ),
    failedAssignments: z.array(z.string()),
  })
  .strict();

type ConfiguredWorkflowResult = z.infer<typeof workflowStateSchema>;

export interface ConfiguredMastraExecution {
  readonly workflowExecutionCapability: WorkflowExecutionCapability;
}

export interface MastraSmokeResult {
  readonly agentId: string;
  readonly workflowId: string;
  readonly dispatch: (workItemId: string) => Promise<ConfiguredWorkflowResult>;
}

export interface LibSqlSmokeResult {
  readonly reopened: boolean;
  readonly persisted: boolean;
  readonly cleanupDeferred: boolean;
}

interface LibSqlSmokeCleanupOwner {
  readonly root: string;
  store?: LibSQLStore;
}

export interface ConfiguredMastraRequest {
  readonly team_id?: string;
  readonly work_item?: Omit<WorkItemSelection, 'team'>;
}

export interface ConfiguredMastraResult extends MastraSmokeResult {
  readonly teamId: string;
  readonly profileId: string;
  readonly model: string;
  readonly reasoning: string;
  readonly workflowAllowlist: readonly string[];
  readonly toolAllowlist: readonly string[];
  readonly egressAllowlist: readonly string[];
  readonly hitlEnabled: boolean;
  readonly compiled: CompiledDevelopmentWorkflow;
  readonly hooks: ToolHooks;
}

function mastraModel(profile: AgentRoleProfile): string {
  return ['openai/' + profile.model, profile.model][Number(profile.model.includes('/'))]!;
}

function mastraRegistrationIsValid(mastra: Mastra, agent: Agent, workflow: { readonly id: string }): boolean {
  return allChecksPass([
    () => mastra.getAgent('developmentOrchestrator').id === agent.id,
    () => mastra.getWorkflow('configuredWorkflow').id === workflow.id,
  ]);
}

function collectWorkflowBranches(id: string, branchIds: readonly string[], stageId?: string) {
  return createStep({
    id,
    inputSchema: z.record(z.string(), workflowStateSchema),
    outputSchema: workflowStateSchema,
    execute: async ({ inputData }) => {
      const first = inputData[branchIds[0]!];
      assert(Boolean(first), 'configured workflow branch result is missing');

      const state: ConfiguredWorkflowResult = {
        ...first!,
        stageOutputs: { ...first!.stageOutputs },
        failedAssignments: [],
      };

      if (stageId) state.stageOutputs[stageId] = [];

      for (const branchId of branchIds) {
        const branch = inputData[branchId];
        assert(
          Boolean(branch) && branch!.workItemId === state.workItemId && branch!.workflowId === state.workflowId,
          'configured workflow branch identity mismatch',
        );

        if (stageId) state.stageOutputs[stageId]!.push(...(branch!.stageOutputs[stageId] ?? []));
        else Object.assign(state.stageOutputs, branch!.stageOutputs);
        state.failedAssignments.push(...branch!.failedAssignments);
      }

      if (!stageId)
        assert(
          state.failedAssignments.length === 0,
          'configured workflow assignment failed: ' + state.failedAssignments.join('; '),
        );

      return state;
    },
  });
}

function createExecutableStage(
  config: AgentRuntimeConfig,
  repositoryRoot: string,
  teamId: string,
  workflowId: string,
  stage: WorkflowStage,
  capability: WorkflowExecutionCapability,
  workItemDigest: string,
  workContextDigest: string,
  execution: { active: boolean; pending: Set<Promise<unknown>> },
) {
  const flow = createWorkflow({
    id: 'stage-' + stage.id,
    inputSchema: workflowStateSchema,
    outputSchema: workflowStateSchema,
  });

  const originals = config.workflows[workflowId]!.stages.find((entry) => entry.id === stage.id)!.assignments;

  const steps = stage.assignments.map((assignment) => {
    const assignmentIndex = originals.indexOf(assignment);
    assert(assignmentIndex >= 0, 'configured workflow assignment identity is invalid');

    return createStep({
      id: stage.id + '-assignment-' + assignmentIndex,
      inputSchema: workflowStateSchema,
      outputSchema: workflowStateSchema,
      execute: async ({ inputData }) => {
        if (inputData.failedAssignments.length) return inputData;
        let pending: Promise<unknown> | undefined;

        try {
          assert(execution.active, 'configured workflow execution has stopped');
          pending = dispatchWorkflowAssignment(capability, {
            repositoryRoot,
            configDigest: runtimeConfigDigest(config),
            teamId,
            workflowId,
            stageId: stage.id,
            assignmentIndex,
            workItemId: inputData.workItemId,
            workItemDigest,
            workContextDigest,
            input: { work_item_id: inputData.workItemId, stage_outputs: inputData.stageOutputs },
          });
          execution.pending.add(pending);
          const output = await pending;
          assertCanonicalJsonValue(output, '$');
          // output is already asserted canonical JSON; a structural clone freezes
          // it without a raw JSON round-trip (schema-decoder ratchet).
          const decoded: unknown = structuredClone(output);
          const snapshot = freezeJsonValue(decoded);

          return {
            ...inputData,
            stageOutputs: {
              ...inputData.stageOutputs,
              [stage.id]: [
                ...(inputData.stageOutputs[stage.id] ?? []),
                {
                  stageId: stage.id,
                  assignmentIndex,
                  role: assignment.role,
                  outputDigest: canonicalJsonDigest(snapshot),
                  output: snapshot,
                },
              ],
            },
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);

          return {
            ...inputData,
            failedAssignments: [
              stage.id + '-assignment-' + assignmentIndex + ': ' + sanitizeDiagnostic(config, message).slice(0, 240),
            ],
          };
        } finally {
          if (pending) execution.pending.delete(pending);
        }
      },
    });
  });

  if (steps.length === 0) {
    flow.then(
      createStep({
        id: stage.id + '-not-applicable',
        inputSchema: workflowStateSchema,
        outputSchema: workflowStateSchema,
        execute: async ({ inputData }) => ({
          ...inputData,
          stageOutputs: { ...inputData.stageOutputs, [stage.id]: [] },
        }),
      }),
    );
  } else if (stage.mode === 'parallel' && steps.length > 1) {
    flow.parallel(steps).then(
      collectWorkflowBranches(
        stage.id + '-join',
        steps.map((step) => step.id),
        stage.id,
      ),
    );
  } else {
    for (const step of steps) flow.then(step);
  }

  return Object.assign(flow.commit(), { description: 'Configured stage ' + stage.id, metadata: {} });
}

function createMastraForValidatedProfile(
  profile: AgentRoleProfile,
  hooks: ToolHooks,
  workflowId: string,
  config: AgentRuntimeConfig,
  repositoryRoot: string,
  teamId: string,
  execution?: ConfiguredMastraExecution,
): MastraSmokeResult {
  const agent = new Agent({
    id: 'workflow-dispatcher',
    name: 'Workflow dispatcher',
    instructions: 'Execute the configured workflow through the trusted host.',
    model: mastraModel(profile),
    hooks,
  });

  const capability = execution?.workflowExecutionCapability;

  const dispatch = async (workItemId: string): Promise<ConfiguredWorkflowResult> => {
    nonEmpty(workItemId, 'Mastra work item id');
    assert(Boolean(capability), 'configured workflow execution requires an opaque host capability');

    const prepared = await prepareWorkflowExecution(capability!, {
      repositoryRoot,
      configDigest: runtimeConfigDigest(config),
      teamId,
      workItemId,
    });

    assert(prepared.workflowId === workflowId, 'configured workflow does not match the authoritative work item');
    const compiled = compileDevelopmentWorkflow(config, teamId, workflowId, prepared.workItem.risk_flags);
    const executionState = { active: true, pending: new Set<Promise<unknown>>() };

    const workflow = createWorkflow({
      id: workflowId,
      description: 'Host-authorized configured development workflow.',
      inputSchema: workflowStateSchema,
      outputSchema: workflowStateSchema,
    });

    for (const [index, wave] of compiled.waves.entries()) {
      const stages = wave.map((stage) =>
        createExecutableStage(
          config,
          repositoryRoot,
          teamId,
          workflowId,
          stage,
          capability!,
          prepared.workItemDigest,
          prepared.workContextDigest,
          executionState,
        ),
      );

      workflow.parallel(stages).then(
        collectWorkflowBranches(
          'wave-' + index + '-join',
          stages.map((stage) => stage.id),
        ),
      );
    }

    workflow.commit();

    const mastra = new Mastra({
      agents: { developmentOrchestrator: agent },
      workflows: { configuredWorkflow: workflow },
      logger: false,
    });

    assert(mastraRegistrationIsValid(mastra, agent, workflow), 'Mastra registration readback mismatch');

    try {
      const result = await (
        await workflow.createRun()
      ).start({ inputData: { workItemId, workflowId, stageOutputs: {}, failedAssignments: [] } });

      if (result.status !== 'success') {
        const failures =
          result.status === 'failed'
            ? sanitizeDiagnostic(config, result.error.message).slice(0, 240)
            : result.status === 'tripwire'
              ? `workflow tripwire: ${sanitizeDiagnostic(config, result.tripwire.reason).slice(0, 240)}`
              : `workflow stopped with status ${result.status}`;

        throw new Error('Mastra configured workflow execution failed: ' + failures, { cause: result });
      }

      return freezeJsonValue(result.result);
    } finally {
      executionState.active = false;
      await Promise.allSettled([...executionState.pending]);
    }
  };

  return { agentId: agent.id, workflowId, dispatch };
}

function requestKeysAreValid(request: ConfiguredMastraRequest): boolean {
  return allChecksPass([
    () => isPlainRecord(request),
    () => Object.keys(request).every((key) => ['team_id', 'work_item'].includes(key)),
  ]);
}

function assertConfiguredMastraRequest(request: ConfiguredMastraRequest): void {
  assert(requestKeysAreValid(request), 'configured Mastra request field is invalid');
}

function selectConfiguredWorkflow(
  config: AgentRuntimeConfig,
  teamId: string,
  team: NonNullable<AgentRuntimeConfig['teams'][string]>,
  workItem: Omit<WorkItemSelection, 'team'> | undefined,
) {
  if (workItem === undefined)
    return { workflow_id: team.default_workflow, workflow: config.workflows[team.default_workflow] };

  return selectWorkflow(config, { team: teamId, ...workItem });
}

const externalToolNames = new Set(['web.search']);
const egressDestinationKeys = new Set(['url', 'uri', 'href', 'destination', 'target']);

// The denial shape is Mastra's ToolBeforeHookResult contract: the framework reads `proceed`
// to skip the tool call, so no in-repo reader exists and the field must stay.
const deniedToolCall = (): ToolBeforeHookResult<string> => ({
  proceed: false,
  output: 'Mastra tool denied by configured role policy',
});

function egressDestinationValues(input: unknown): readonly string[] {
  const values: string[] = [];
  const visited = new WeakSet<object>();

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      if (visited.has(value)) return;
      visited.add(value);
      value.forEach(visit);

      return;
    }

    if (!isPlainRecord(value) || visited.has(value)) return;
    visited.add(value);
    Object.entries(value).forEach(([key, nestedValue]) => {
      if (egressDestinationKeys.has(key.toLowerCase()) && isStringValue(nestedValue)) values.push(nestedValue);
      visit(nestedValue);
    });
  };

  visit(input);

  return values;
}

function allowedEgressDestination(input: unknown, egressAllowlist: ReadonlySet<string>): boolean {
  const destinations = egressDestinationValues(input);

  if (destinations.length === 0) return false;

  return destinations.every((destination) => {
    try {
      const url = new URL(destination);

      return (
        url.protocol === 'https:' &&
        url.username === '' &&
        url.password === '' &&
        egressAllowlist.has(url.hostname.toLowerCase())
      );
    } catch {
      return false;
    }
  });
}

function allowedToolDecision(
  allowedTools: ReadonlySet<string>,
  toolName: string,
  input: unknown,
  egressAllowlist: ReadonlySet<string>,
): undefined | ToolBeforeHookResult<string> {
  const actions: readonly (() => undefined | ToolBeforeHookResult<string>)[] = [
    () => deniedToolCall(),
    () =>
      externalToolNames.has(toolName) && !allowedEgressDestination(input, egressAllowlist)
        ? deniedToolCall()
        : undefined,
    () => undefined,
  ];

  return actions[Number(!allowedTools.has(toolName) ? 0 : externalToolNames.has(toolName) ? 1 : 2)]!();
}

export function createConfiguredMastra(
  repositoryRoot: string,
  request: ConfiguredMastraRequest = {},
  execution?: ConfiguredMastraExecution,
): ConfiguredMastraResult {
  assertConfiguredMastraRequest(request);
  const config = loadRuntimeConfig(repositoryRoot);
  const policy = config.orchestration.mastra;
  const teamId = definedValue('default-development', request.team_id);
  const team = config.teams[teamId];
  assert(team?.enabled === true, 'development team is unavailable: ' + teamId);
  const selected = selectConfiguredWorkflow(config, teamId, team, request.work_item);
  assert(Boolean(selected.workflow), 'team default workflow is unavailable');
  const compiled = compileDevelopmentWorkflow(config, teamId, selected.workflow_id, request.work_item?.risk_flags);
  const firstAssignment = compiled.waves[0]?.[0]?.assignments[0];
  const selectedProfileId = definedValue(policy.default_profile, firstAssignment?.profile);
  const profile = config.agents.profiles[selectedProfileId];
  assert(profile !== undefined && profile !== null, 'agent role profile is not registered: ' + selectedProfileId);

  const profileEgress = definedValue<readonly string[]>(
    [],
    config.agents.egress_policies[profile.egress_policy]?.allowed_hosts,
  );

  const egressAllowlist = Object.freeze(profileEgress.filter((host) => policy.egress_allowlist.includes(host)));
  const egressAllowlistSet = new Set(egressAllowlist.map((host) => host.toLowerCase()));

  const profileTools = definedValue<readonly string[]>(
    [],
    config.agents.tool_policies[profile.tools_policy]?.allowed_tools,
  );

  const allowedTools = new Set(
    profileTools.filter(
      (tool) => policy.tool_allowlist.includes(tool) && (!externalToolNames.has(tool) || egressAllowlist.length > 0),
    ),
  );

  const hooks: ToolHooks = Object.freeze({
    beforeToolCall: ({ toolName, input }: ToolHookContext) =>
      allowedToolDecision(allowedTools, toolName, input, egressAllowlistSet),
    afterToolCall: async (_context: ToolHookContext) => {},
  });

  return {
    ...createMastraForValidatedProfile(profile, hooks, selected.workflow_id, config, repositoryRoot, teamId, execution),
    teamId,
    profileId: selectedProfileId,
    model: profile.model,
    reasoning: profile.reasoning,
    workflowAllowlist: policy.workflow_allowlist,
    toolAllowlist: Object.freeze([...allowedTools]),
    egressAllowlist,
    hitlEnabled: policy.hitl.enabled,
    compiled,
    hooks,
  };
}

export async function runLibSqlSmoke(): Promise<LibSqlSmokeResult> {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-runtime-new-libsql-'));
  const database = path.join(root, 'candidate.db');
  const owner: LibSqlSmokeCleanupOwner = { root };
  let outcome: DatabaseWorkOutcome<LibSqlSmokeResult>;

  try {
    const first = new LibSQLStore({ id: 'candidate-storage', url: 'file:' + database });
    owner.store = first;
    await first.init();
    const firstMemory = await first.getStore('memory');
    assert(Boolean(firstMemory), 'Mastra LibSQL memory store unavailable');
    const now = new Date();
    await firstMemory!.saveThread({
      thread: {
        id: 'candidate-thread',
        resourceId: 'candidate-resource',
        title: 'Candidate persistence smoke',
        createdAt: now,
        updatedAt: now,
      },
    });
    await first.close();
    delete owner.store;
    const second = new LibSQLStore({ id: 'candidate-storage', url: 'file:' + database });
    owner.store = second;
    await second.init();
    const secondMemory = await second.getStore('memory');
    const reopened = Boolean(secondMemory);

    const persisted = Boolean(
      await secondMemory?.getThreadById({ threadId: 'candidate-thread', resourceId: 'candidate-resource' }),
    );

    outcome = { ok: true, value: { reopened, persisted, cleanupDeferred: false } };
  } catch (error) {
    outcome = { ok: false, error };
  }

  return finishWorkspaceDatabaseCloseAsync(
    owner,
    outcome,
    cleanupLibSqlSmokeResources,
    `LibSQL smoke cleanup failed; retained temporary root: ${root}`,
  );
}

async function cleanupLibSqlSmokeResources(owner: LibSqlSmokeCleanupOwner): Promise<void> {
  try {
    if (owner.store) await owner.store.close();

    for (let attempt = 0; ; attempt += 1) {
      try {
        await rm(owner.root, { recursive: true, force: true });

        return;
      } catch (error) {
        if (attempt >= 20 || !(error instanceof Error && 'code' in error && error.code === 'EBUSY')) throw error;
        // libSQL releases its Windows file handle only when the closed client is collected.
        globalThis.Bun?.gc(true);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  } catch (error) {
    const message = `LibSQL smoke cleanup failed; retained temporary root: ${owner.root}`;
    throw new AggregateError([error], message, { cause: error });
  }
}
