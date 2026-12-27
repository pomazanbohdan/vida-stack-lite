import { expect } from 'bun:test';
import { cooperativeReadonlyAssignments } from '../../bin/runtime-config-rebind.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import {
  sessionActionsForWave,
  type SessionAgentAction,
  type SessionHandoffContext,
} from '../../src/orchestration/session-handoff.ts';
import { sessionBridgeRunId, buildSessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import type { SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  databaseState,
  fixture,
  requiredElement,
  seedReadonlyUnknown,
  withWorkflowStageAssignments,
} from './runtime-config-rebind-fixture.ts';
import type { RuntimeWorkflowAssignments } from './runtime-config-rebind-fixture.ts';
import { expectProfilePlanRefusal } from './rebind-check-profile.ts';

export function denialCase(
  mutation: Parameters<typeof seedReadonlyUnknown>[1],
  diagnostic = 'issued native outcome is pending/unknown',
  options?: Parameters<typeof seedReadonlyUnknown>[2],
) {
  return async () => {
    const f = fixture();
    seedReadonlyUnknown(f, mutation, options);
    const before = databaseState(f);
    await expectProfilePlanRefusal(f.root, diagnostic);
    expect(databaseState(f)).toEqual(before);
  };
}

const denySourceWriter = denialCase(null, 'capability is not cooperative readonly', { writer: true });

const filterRisk = () => {
  const f = fixture();
  const loaded = loadRuntimeConfig(f.root);

  const readonly = Object.entries(loaded.agents.profiles).find(
    ([, profile]) => profile.mutation_scope === 'none' && profile.tools_policy === 'read_only',
  )?.[0];

  const writer = Object.entries(loaded.agents.profiles).find(
    ([, profile]) => profile.mutation_scope === 'repository_source',
  )?.[0];

  if (readonly === undefined || writer === undefined) throw Error('Fixture needs both readonly and writer profiles');

  const selection: WorkItemSelection = {
    team: 'default-development',
    kind: 'task',
    intent: 'implementation_change',
    project: 'agent',
    risk_flags: [],
    labels: [],
  };

  const workflowId = 'implementation_change';
  const plan = compileDevelopmentWorkflow(loaded, selection.team, workflowId, selection.risk_flags);
  const targetStage = loaded.workflows[workflowId]?.stages.find((stage) => stage.assignments.length >= 2);

  if (targetStage === undefined) throw Error('Fixture workflow needs a stage with two assignments');
  const waveIndex = plan.waves.findIndex((wave) => wave.some((stage) => stage.id === targetStage.id));

  if (waveIndex < 0) throw Error('Fixture stage is absent from its compiled workflow');

  const context: SessionHandoffContext = {
    work_id: 'readonly-risk-fixture',
    attempt: 1,
    scope_digest: 'a'.repeat(64),
  };

  const actions = sessionActionsForWave(loaded, selection, context, workflowId, waveIndex, []).filter(
    (action) => action.stage_id === targetStage.id,
  );

  const firstAction = actions.find((action) => action.assignment_index === 0);
  const secondAction = actions.find((action) => action.assignment_index === 1);

  if (firstAction === undefined || secondAction === undefined)
    throw Error('Fixture stage assignments are absent from its action projection');

  const requestFor = (action: SessionAgentAction): SessionBridgeRequest =>
    buildSessionBridgeRequest({
      runId: sessionBridgeRunId(f.workspace, context, workflowId),
      workflowId,
      configDigest: runtimeConfigDigest(loaded),
      context,
      waveIndex,
      action,
      configuredContext: null,
      priorResults: [],
    });

  const firstRequest = requestFor(firstAction);

  const firstAssignments: RuntimeWorkflowAssignments = [
    { role: firstRequest.role, profile: readonly, risk_flags: ['read-risk'] },
    { role: firstRequest.role, profile: writer, risk_flags: ['write-risk'] },
  ];

  const firstConfig = withWorkflowStageAssignments(loaded, workflowId, targetStage.id, firstAssignments);
  expect(cooperativeReadonlyAssignments(firstConfig, firstRequest)).toBe(false);
  const firstSecondAssignment = firstAssignments[1];

  if (firstSecondAssignment === undefined) throw Error('Fixture lost its second assignment');

  const firstReadOnlyAssignments: RuntimeWorkflowAssignments = [
    requiredElement(firstAssignments, 0, 'first assignment'),
    { ...firstSecondAssignment, profile: readonly },
  ];

  expect(
    cooperativeReadonlyAssignments(
      withWorkflowStageAssignments(loaded, workflowId, targetStage.id, firstReadOnlyAssignments),
      firstRequest,
    ),
  ).toBe(true);

  const secondRequest = requestFor(secondAction);

  const secondAssignments: RuntimeWorkflowAssignments = [
    { role: 'preceding', profile: readonly },
    { role: secondRequest.role, profile: writer },
  ];

  const secondConfig = withWorkflowStageAssignments(loaded, workflowId, targetStage.id, secondAssignments);
  expect(cooperativeReadonlyAssignments(secondConfig, secondRequest)).toBe(false);
  const secondAssignment = secondAssignments[1];

  if (secondAssignment === undefined) throw Error('Fixture lost its second assignment');

  const secondReadOnlyAssignments: RuntimeWorkflowAssignments = [
    requiredElement(secondAssignments, 0, 'preceding assignment'),
    { ...secondAssignment, profile: readonly },
  ];

  expect(
    cooperativeReadonlyAssignments(
      withWorkflowStageAssignments(loaded, workflowId, targetStage.id, secondReadOnlyAssignments),
      secondRequest,
    ),
  ).toBe(true);
};

export { denySourceWriter, filterRisk };
