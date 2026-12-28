import { expect, test } from 'bun:test';
import { deriveWorkflowObligations, type WorkflowObligationGate } from '../src/orchestration/workflow-obligations.ts';
import {
  firstAssignment,
  obligationActor,
  obligationGraph,
  obligationStage,
  plainAssignment,
  stageById,
  validateObligations,
} from './helpers/execution-catalog-obligations.ts';

// Drops the gate assignment, a stage left without one, and every use of what that stage alone produced.
function expectHighRiskGateRefused(contract: WorkflowObligationGate): void {
  const graph = obligationGraph('high');
  expect(() => validateObligations(graph)).not.toThrow();

  const owners = graph.stages.filter((stage) =>
    stage.assignments.some((assignment) => assignment.contract === contract),
  );

  expect(owners).toHaveLength(1);
  const owner = owners[0]!;
  owner.assignments = owner.assignments.filter((assignment) => assignment.contract !== contract);

  if (!owner.assignments.length) {
    graph.stages = graph.stages.filter((stage) => stage !== owner);

    for (const stage of graph.stages) {
      stage.consumes = stage.consumes.filter((artifact) => !owner.produces.includes(artifact));
      stage.required_after = stage.required_after.flatMap((id) => (id === owner.id ? owner.required_after : [id]));
    }
  }

  expect(() => validateObligations(graph)).toThrow('Workflow obligation ' + contract + ' is missing.');
}

test('catalog-t01-refuse-high-risk-graph-without-independent-test', () => {
  expectHighRiskGateRefused('independent_test');
});

test('a missing output list cannot silently register an empty producer', () => {
  const graph = obligationGraph('low');
  Reflect.set(stageById(graph, 'research'), 'produces', [null]);
  expect(() => validateObligations(graph)).toThrow(/research requires a string artifact name/u);
  Reflect.deleteProperty(stageById(graph, 'research'), 'produces');
  expect(() => validateObligations(graph)).toThrow(/research requires a produces array/u);
});

test('artifact flow follows sibling branches and rejects a disconnected producer after graph edits', () => {
  const graph = obligationGraph('low');
  const right = obligationStage('right', 'research', [], [], ['shared'], ['fork']);
  graph.stages.push(
    obligationStage('start', 'research', [], ['shared'], []),
    obligationStage('fork', 'research', [], [], [], ['start']),
    obligationStage('left', 'research', [], [], ['shared'], ['fork']),
    right,
    obligationStage('leaf', 'research', [], [], ['shared'], ['left', 'right']),
    obligationStage('other', 'research', [], ['distinct'], []),
  );
  expect(() => validateObligations(graph)).not.toThrow();
  const other = stageById(graph, 'other');
  other.consumes.push('shared');
  expect(() => validateObligations(graph)).toThrow(/other consumes shared without an upstream producer/u);
  other.consumes.pop();
  right.consumes.push('distinct');
  expect(() => validateObligations(graph)).toThrow(/right consumes distinct without an upstream producer/u);
  right.consumes.pop();
  const leaf = stageById(graph, 'leaf');
  leaf.consumes.unshift('distinct');
  expect(() => validateObligations(graph)).toThrow(/leaf consumes distinct without an upstream producer/u);
  leaf.consumes.shift();
  right.required_after = [];
  expect(() => validateObligations(graph)).toThrow(/right consumes shared without an upstream producer/u);
});

test('reversed dependencies allow one upstream producer but every authoritative producer needs its contract', () => {
  const graph = obligationGraph('high');
  const research = stageById(graph, 'research');
  const consumer = stageById(graph, 'seal_packet');
  graph.stages.reverse();
  consumer.required_after.push('research', 'research');
  consumer.consumes.push('shared');
  consumer.produces.push('shared');
  expect(() => validateObligations(graph)).toThrow(/shared without an upstream producer/u);
  research.produces.push('shared', 'shared');
  expect(() => validateObligations(graph)).not.toThrow();
  research.produces.push('TestReceipt/v1');
  expect(() => validateObligations(graph)).toThrow(/TestReceipt.*independent_test/u);
});

test('catalog-t01-refuse-high-risk-graph-without-focused-review', () => {
  expectHighRiskGateRefused('focused_correctness');
  expectHighRiskGateRefused('focused_requirements');
});

test('catalog-t01-refuse-sequential-second-develop', () => {
  const graph = obligationGraph('low');
  expect(() => validateObligations(graph)).not.toThrow();
  graph.stages.push(
    obligationStage(
      'follow_up_develop',
      'develop',
      [plainAssignment(obligationActor('writer-two', 'source_writer', ['source_write'], ['read']), 'follow-up')],
      [],
      ['ImplementationResult/v1'],
      ['implement'],
    ),
  );
  expect(() => validateObligations(graph)).toThrow('Workflow requires exactly one develop stage.');
});

test('delivery preparation requires a capable producer and the independent Source test receipt', () => {
  for (const effect of ['delivery_prepare', 'delivery_execute'] as const) {
    const obligations = deriveWorkflowObligations({ risk: 'low', effects: [effect], completion: 'source_only' });
    const delivery = stageById(obligationGraph(), 'prepare_delivery');
    delivery.consumes = [];
    delivery.required_after = [];
    expect(() => validateObligations({ obligations, stages: [delivery] })).not.toThrow();
    expect(() => validateObligations({ obligations, stages: [] })).toThrow(/DeliveryInstruction/);
  }

  const graph = obligationGraph('high');
  const delivery = stageById(graph, 'prepare_delivery');
  graph.stages = graph.stages.filter((stage) => stage !== delivery);

  for (const completion of ['source_only', 'artifact', 'deployment'] as const) {
    graph.obligations = deriveWorkflowObligations({ risk: 'high', effects: ['source_write'], completion });

    if (completion === 'source_only') expect(() => validateObligations(graph)).not.toThrow();
    else expect(() => validateObligations(graph)).toThrow(/DeliveryInstruction/);
  }

  graph.stages.push(delivery);
  delivery.consumes = delivery.consumes.filter((name) => name !== 'TestReceipt/v1');
  expect(() => validateObligations(graph)).toThrow(/TestReceipt/);
  delivery.consumes.push('TestReceipt/v1');
  delivery.required_after = ['focused'];
  expect(() => validateObligations(graph)).toThrow(/TestReceipt.*upstream/);
  delivery.required_after = ['independent_test'];
  expect(() => validateObligations(graph)).not.toThrow();
  const planner = firstAssignment(delivery).actor;
  planner.allowed_effects = ['read'];
  expect(() => validateObligations(graph)).toThrow(/delivery_prepare/);
  planner.allowed_effects.push('delivery_prepare');
  planner.capabilities = [];
  expect(() => validateObligations(graph)).toThrow(/delivery_prepare/);

  graph.obligations = deriveWorkflowObligations({ risk: 'high', effects: ['source_write'], completion: 'source_only' });
  delivery.mode = 'parallel';
  delivery.assignments.push(
    plainAssignment(obligationActor('other', 'delivery_planner', ['delivery_prepare'], ['read']), 'other'),
  );
  expect(() => validateObligations(graph)).toThrow(/delivery_prepare/);
});
