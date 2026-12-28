import {
  assertLoadedRuntimeConfig,
  isReadOnlySourcePrewriter,
  type AgentRuntimeConfig,
  type WorkflowDefinition,
  type WorkflowStage,
} from '../config/runtime-config.js';
import { SECURITY_RISK_FLAGS } from '../contracts/check-primitives.js';

const sourceWritingWorkflowIds = new Set(['implementation_new', 'implementation_change', 'bug_fix', 'task_execution']);
const sourcePrewriterId = 'review_source_prewrite';

export type WorkflowLifecycleRisk = 'low' | 'medium' | 'high';

/** Add lifecycle high risk only to the private inputs used to compile configured assignments. */
export function effectiveWorkflowRiskFlags(
  riskFlags: readonly string[] | undefined,
  lifecycleRisk?: WorkflowLifecycleRisk,
): readonly string[] {
  const flags = riskFlags ?? [];

  return lifecycleRisk === 'high' && !flags.includes('high') ? [...flags, 'high'] : flags;
}

export interface CompiledDevelopmentWorkflow {
  readonly schema: 'CompiledDevelopmentWorkflow/v1';
  readonly team_id: string;
  readonly workflow_id: string;
  readonly assurance_profile: WorkflowDefinition['assurance_profile'];
  readonly waves: readonly (readonly WorkflowStage[])[];
  readonly terminal_stages: readonly string[];
}

/** Return the original wave indexes that the bridge actually installs as workflow steps. */
export function executableWorkflowWaveIndices(
  plan: Pick<CompiledDevelopmentWorkflow, 'waves'>,
  correctiveStageIds?: readonly string[],
): readonly number[] {
  return plan.waves.flatMap((wave, waveIndex) =>
    wave.some((stage) => stage.assignments.length > 0 && (!correctiveStageIds || correctiveStageIds.includes(stage.id)))
      ? [waveIndex]
      : [],
  );
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function indexStage(index: Map<string, WorkflowStage[]>, key: string, stage: WorkflowStage) {
  const group = index.get(key);

  if (group) group.push(stage);
  else index.set(key, [stage]);
}

interface ScheduledStage {
  stage: WorkflowStage;
  remaining: number;
  depth: number;
  dependents: ScheduledStage[];
}

function workflowDependencies(workflow: WorkflowDefinition) {
  const nodes = new Map<string, ScheduledStage>();
  const ready: ScheduledStage[] = [];

  for (const stage of workflow.stages) {
    const node: ScheduledStage = { stage, remaining: stage.required_after.length, depth: 0, dependents: [] };
    nodes.set(stage.id, node);

    if (node.remaining === 0) ready.push(node);
  }

  assert(nodes.size === workflow.stages.length, 'workflow has duplicate stage identifiers');

  for (const node of nodes.values()) {
    for (const id of node.stage.required_after) nodes.get(id)?.dependents.push(node);
  }

  // FIFO visits depths in order, so the last prerequisite determines the next wave.
  for (const node of ready) {
    for (const child of node.dependents) {
      child.remaining -= 1;

      if (child.remaining === 0) {
        child.depth = node.depth + 1;
        ready.push(child);
      }
    }
  }

  assert(ready.length === workflow.stages.length, 'workflow has unresolved prerequisites');

  return nodes.values();
}

function workflowWaves(workflow: WorkflowDefinition): WorkflowStage[][] {
  const waves: WorkflowStage[][] = [];

  // Map insertion order preserves declaration order even when parents finish out of order.
  for (const { stage, depth } of workflowDependencies(workflow)) (waves[depth] ??= []).push(stage);

  return waves;
}

function configuredProfileMatches(
  team: NonNullable<AgentRuntimeConfig['teams'][string]>,
  teamId: string,
  workflowId: string,
  stage: WorkflowStage,
  assignment: WorkflowStage['assignments'][number],
): void {
  const configuredProfile = team.stage_overrides[stage.id] ?? team.roles[assignment.role];
  assert(
    configuredProfile === assignment.profile,
    'team ' + teamId + ' role/profile does not match workflow ' + workflowId + '/' + stage.id,
  );
}

function assignmentMatchesRisk(
  assignment: { readonly risk_flags?: readonly string[] },
  riskFlags: readonly string[],
): boolean {
  const assignmentRisks = assignment.risk_flags;

  const actions: readonly (() => boolean)[] = [
    () => true,
    () => assignmentRisks!.some((risk) => riskFlags.includes(risk) === true),
  ];

  return actions[Number(Boolean(assignmentRisks?.length))]!();
}

function configuredReadOnlySourcePrewriter(
  config: AgentRuntimeConfig,
  team: NonNullable<AgentRuntimeConfig['teams'][string]>,
  workflowId: string,
  workflow: WorkflowDefinition,
  stage: WorkflowStage,
): boolean {
  const developers = workflow.stages.filter((value) => value.kind === 'develop');

  return (
    sourceWritingWorkflowIds.has(workflowId) &&
    team.roles['source-planner'] === 'architect' &&
    team.roles['security-prewriter'] === 'reviewer-security' &&
    developers.length === 1 &&
    isReadOnlySourcePrewriter(config.agents.profiles, stage, developers[0])
  );
}

export function compileDevelopmentWorkflow(
  config: AgentRuntimeConfig,
  teamId: string,
  workflowId: string,
  riskFlags?: readonly string[],
  lifecycleRisk?: WorkflowLifecycleRisk,
): CompiledDevelopmentWorkflow {
  assertLoadedRuntimeConfig(config);
  const team = config.teams[teamId];
  const workflow = config.workflows[workflowId];
  assert(Boolean(team?.enabled), 'development team is unavailable: ' + teamId);
  assert(Boolean(workflow), 'workflow is not configured for Mastra: ' + workflowId);
  workflow!.stages.forEach((stage) =>
    stage.assignments.forEach((assignment) => configuredProfileMatches(team!, teamId, workflowId, stage, assignment)),
  );
  const configuredPrewriterStage = workflow!.stages.find((stage) => stage.id === sourcePrewriterId);
  assert(
    !configuredPrewriterStage ||
      configuredReadOnlySourcePrewriter(config, team!, workflowId, workflow!, configuredPrewriterStage),
    'workflow ' + workflowId + ' has a malformed configured read-only source planner/security prewriter stage',
  );
  const effectiveRiskFlags = effectiveWorkflowRiskFlags(riskFlags, lifecycleRisk);

  const requiresSecurityPrewriter =
    sourceWritingWorkflowIds.has(workflowId) &&
    Boolean(effectiveRiskFlags.some((risk) => SECURITY_RISK_FLAGS.some((flag) => flag === risk)));

  const waves = workflowWaves(workflow!).map((wave) =>
    wave.map((stage) => ({
      ...stage,
      assignments: stage.assignments.filter(
        (assignment) =>
          assignmentMatchesRisk(stage, effectiveRiskFlags) && assignmentMatchesRisk(assignment, effectiveRiskFlags),
      ),
    })),
  );

  const effectiveStages = waves.flat();
  assert(
    effectiveStages.some((stage) => stage.assignments.length > 0),
    'workflow ' + workflowId + ' has no effective assignments after risk filters',
  );

  const effectiveStageIds = new Set(
    effectiveStages.filter((stage) => stage.assignments.length > 0).map((stage) => stage.id),
  );

  assert(
    !configuredPrewriterStage || effectiveStageIds.has(sourcePrewriterId),
    'workflow ' + workflowId + ' configured source prewriter stage has no effective source planner after risk filters',
  );
  assert(
    !configuredPrewriterStage ||
      !requiresSecurityPrewriter ||
      effectiveStages
        .find((stage) => stage.id === sourcePrewriterId)
        ?.assignments.some((assignment) => assignment.role === 'security-prewriter'),
    'workflow ' + workflowId + ' high-risk Source writing requires the configured risk-filtered security prewriter',
  );

  for (const stage of effectiveStages) {
    if (stage.assignments.length === 0) continue;
    assert(
      stage.required_after.every((dependency) => effectiveStageIds.has(dependency)),
      'workflow ' + workflowId + ' effective stage ' + stage.id + ' is missing a required stage after risk filters',
    );
  }

  for (const terminal of workflow!.terminal_stages) {
    assert(
      effectiveStageIds.has(terminal),
      'workflow ' + workflowId + ' requires effective terminal stage ' + terminal + '; check risk filters',
    );
  }

  assertEffectiveArtifacts(workflowId, workflow!, effectiveStages);

  return Object.freeze({
    schema: 'CompiledDevelopmentWorkflow/v1',
    team_id: teamId,
    workflow_id: workflowId,
    assurance_profile: workflow!.assurance_profile,
    waves: Object.freeze(
      waves.map((wave) =>
        Object.freeze(
          wave.map((stage) =>
            Object.freeze({
              ...stage,
              assignments: Object.freeze([...stage.assignments]),
            }),
          ),
        ),
      ),
    ),
    terminal_stages: Object.freeze([...workflow!.terminal_stages]),
  });
}

function assertEffectiveArtifacts(
  workflowId: string,
  workflow: WorkflowDefinition,
  effectiveStages: readonly WorkflowStage[],
) {
  const effectiveProducers = new Map<string, WorkflowStage[]>();
  effectiveStages.forEach((stage) => {
    if (stage.assignments.length === 0) return;

    for (const artifact of stage.produces) indexStage(effectiveProducers, artifact, stage);
  });
  effectiveStages
    .filter((stage) => stage.assignments.length > 0)
    .forEach((consumer) => {
      consumer.consumes
        .filter((artifact) => artifact !== 'WorkItem/v1')
        .forEach((artifact) => {
          assert(
            effectiveProducers.has(artifact),
            'workflow ' +
              workflowId +
              ' effective stage ' +
              consumer.id +
              ' consumes ' +
              artifact +
              ' without an effective producer after risk filters',
          );
        });
    });

  const validatorRoles = (effectiveProducers.get('ValidationReceipt/v1') ?? []).flatMap((stage) =>
    stage.kind === 'validate' ? stage.assignments.map(({ role }) => role) : [],
  );

  assert(
    new Set(validatorRoles).size === validatorRoles.length,
    'workflow ' + workflowId + ' requires distinct effective validation receipt roles',
  );

  for (const [artifact, role] of [
    ['TestReceipt/v1', 'tester'],
    ['DeliveryInstruction/v1', 'delivery-agent'],
  ] as const) {
    if (!workflow.stages.some((stage) => stage.produces.includes(artifact) || stage.consumes.includes(artifact)))
      continue;
    const producers = effectiveStages.filter((stage) => stage.produces.includes(artifact));
    assert(
      producers.length === 1 && producers[0]!.assignments.filter((assignment) => assignment.role === role).length === 1,
      'workflow ' +
        workflowId +
        ' requires exactly one effective ' +
        role +
        ' producing ' +
        artifact +
        '; check risk filters and producer cardinality',
    );
  }
}
