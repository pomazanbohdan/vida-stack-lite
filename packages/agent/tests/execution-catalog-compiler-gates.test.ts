import { expect, test } from 'bun:test';
import type { WorkflowObligationGate } from '../src/orchestration/workflow-obligations.ts';
import {
  obligationActor,
  obligationGraph,
  obligationStage,
  plainAssignment,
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
