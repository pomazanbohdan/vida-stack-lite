import { expect, test } from 'bun:test';
import type { WorkflowObligationGate } from '../src/orchestration/workflow-obligations.ts';
import {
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
