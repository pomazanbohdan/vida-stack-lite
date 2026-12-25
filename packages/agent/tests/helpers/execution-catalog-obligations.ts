import {
  deriveWorkflowObligations,
  validateWorkflowObligations,
  type WorkflowActorClass,
  type WorkflowObligationActor,
  type WorkflowObligationAssignment,
  type WorkflowObligationGate,
  type WorkflowObligationStage,
  type WorkflowStageKind,
} from '../../src/orchestration/workflow-obligations.ts';

type Mutable<T> = T extends readonly (infer Item)[]
  ? Mutable<Item>[]
  : T extends object
    ? { -readonly [Key in keyof T]: Mutable<T[Key]> }
    : T;

export type ObligationActor = Mutable<WorkflowObligationActor>;

export type ObligationAssignment = Mutable<WorkflowObligationAssignment>;

export type ObligationStage = Mutable<WorkflowObligationStage>;

export type ObligationGraph = { obligations: ReturnType<typeof deriveWorkflowObligations>; stages: ObligationStage[] };

export const obligationActor = (
  id: string,
  actorClass: WorkflowActorClass,
  capabilities: ObligationActor['capabilities'],
  allowedEffects: ObligationActor['allowed_effects'],
  model = 'same-model',
): ObligationActor => ({ id, class: actorClass, model, capabilities, allowed_effects: allowedEffects });

export const plainAssignment = (actor: ObligationActor, suffix: string): ObligationAssignment => ({
  actor,
  task: `task/${suffix}`,
  role: `role/${suffix}`,
  profile: `profile/${suffix}`,
});

export const gateAssignment = (
  contract: WorkflowObligationGate,
  actor: ObligationActor,
  suffix: string,
): ObligationAssignment => ({
  ...plainAssignment(actor, suffix),
  contract,
});

export const obligationStage = (
  id: string,
  kind: WorkflowStageKind,
  assignments: ObligationAssignment[],
  produces: string[],
  consumes: string[],
  requiredAfter: string[] = [],
  mode: WorkflowObligationStage['mode'] = kind === 'develop' ? 'single' : 'parallel',
): ObligationStage => ({ id, kind, mode, assignments, consumes, produces, required_after: requiredAfter });

export function obligationGraph(risk: 'low' | 'high' = 'low'): ObligationGraph {
  const obligations = deriveWorkflowObligations({
    risk,
    effects: ['read', 'source_write', 'test_execute'],
    completion: 'artifact',
  });

  const high = risk === 'high';

  return {
    obligations,
    stages: [
      obligationStage(
        'research',
        'research',
        [plainAssignment(obligationActor('research-author', 'analyst', ['research'], ['read']), 'research')],
        ['ResearchResult/v1'],
        ['WorkItem/v1'],
      ),
      obligationStage(
        'test_design',
        'research',
        [plainAssignment(obligationActor('plan-author', 'analyst', ['test_plan'], ['read']), 'test-design')],
        ['TestPlan/v1'],
        ['ResearchResult/v1'],
        ['research'],
        'single',
      ),
      obligationStage(
        'seal_packet',
        'synthesize',
        [plainAssignment(obligationActor('packet-author', 'analyst', ['packet'], ['read']), 'packet')],
        ['DevelopmentTaskPacket/v1'],
        ['ResearchResult/v1', 'TestPlan/v1'],
        ['test_design'],
        'single',
      ),
      obligationStage(
        'prewrite',
        'validate',
        [
          gateAssignment(
            'source_plan',
            obligationActor('source-planner', 'independent_validator', ['source_plan'], ['read']),
            'source-plan',
          ),
          ...(high
            ? [
                gateAssignment(
                  'security_prewrite',
                  obligationActor('security-prewriter', 'independent_validator', ['security_prewrite'], ['read']),
                  'security-prewrite',
                ),
              ]
            : []),
        ],
        ['LifecyclePreparationObservation/v1'],
        ['DevelopmentTaskPacket/v1'],
        ['seal_packet'],
      ),
      obligationStage(
        'implement',
        'develop',
        [
          plainAssignment(
            obligationActor('writer', 'source_writer', ['source_write'], ['read', 'source_write']),
            'writer',
          ),
        ],
        ['ImplementationResult/v1'],
        ['DevelopmentTaskPacket/v1'],
        ['prewrite'],
      ),
      obligationStage(
        'focused',
        'validate',
        [
          gateAssignment(
            'focused_correctness',
            obligationActor('correctness', 'independent_validator', ['focused_correctness'], ['read']),
            'correctness',
          ),
          gateAssignment(
            'focused_requirements',
            obligationActor('requirements', 'independent_validator', ['focused_requirements'], ['read']),
            'requirements',
          ),
          ...(high
            ? [
                gateAssignment(
                  'focused_security',
                  obligationActor('security-post', 'independent_validator', ['focused_security'], ['read']),
                  'security-post',
                ),
              ]
            : []),
        ],
        ['ValidationReceipt/v1'],
        ['DevelopmentTaskPacket/v1', 'ImplementationResult/v1'],
        ['implement'],
      ),
      obligationStage(
        'independent_test',
        'test',
        [
          gateAssignment(
            'independent_test',
            obligationActor('tester', 'test_executor', ['independent_test'], ['read', 'test_execute']),
            'tester',
          ),
        ],
        ['TestReceipt/v1'],
        ['DevelopmentTaskPacket/v1', 'ImplementationResult/v1', 'ValidationReceipt/v1'],
        ['focused'],
        'single',
      ),
      obligationStage(
        'prepare_delivery',
        'deliver',
        [
          plainAssignment(
            obligationActor('delivery', 'delivery_planner', ['delivery_prepare'], ['read', 'delivery_prepare']),
            'delivery',
          ),
        ],
        ['DeliveryInstruction/v1'],
        ['DevelopmentTaskPacket/v1', 'ImplementationResult/v1', 'ValidationReceipt/v1', 'TestReceipt/v1'],
        ['independent_test'],
        'single',
      ),
    ],
  };
}

export function stageById(graph: ObligationGraph, id: string): ObligationStage {
  const stage = graph.stages.find((candidate) => candidate.id === id);

  if (!stage) throw new Error('missing fixture stage ' + id);

  return stage;
}

export type WorkflowObligationInput = Parameters<typeof deriveWorkflowObligations>[0];

export function withRuntimeField<Value>(
  target: WorkflowObligationInput | ObligationAssignment,
  key: PropertyKey,
  value: Value,
): void {
  Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true });
}

export function firstAssignment(stage: ObligationStage): ObligationAssignment {
  const assignment = stage.assignments[0];

  if (assignment === undefined) throw new Error('missing fixture assignment ' + stage.id);

  return assignment;
}

export function assignmentByContract(graph: ObligationGraph, contract: string): ObligationAssignment {
  for (const stage of graph.stages)
    for (const assignment of stage.assignments) if (assignment.contract === contract) return assignment;
  throw new Error('missing fixture assignment ' + contract);
}

export function validateObligations(graph: ObligationGraph): void {
  validateWorkflowObligations(graph);
}
