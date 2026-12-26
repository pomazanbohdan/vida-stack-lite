import { expect } from 'bun:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { executeDocumentationClearOperation } from '../../src/documentation/clear.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import type { MastraLedgerItem } from '../../src/orchestration/persistent-session-handoff.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import type { TrustedWorkflowAssignment, WorkflowAssignmentRequest } from '../../src/runtime-kernel.ts';
import type { WorkExecutionContext } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import { workflowWorkItemSchema } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import type {
  SessionBridgeObservation,
  SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  requireVersion,
  currentWork,
  listed,
  expectAsyncReturned,
  admitPublicWriter,
} from './final-assurance-public-fixture.ts';

export async function prepareHistory(admission: Awaited<ReturnType<typeof admitPublicWriter>>) {
  const { f, id, input, work, runId, identity, sourceLease } = admission;

  const writerStage = f.config.workflows.task_execution?.stages.find((stage) => stage.id === 'develop_task');
  const writerAssignment = writerStage?.assignments[0];

  const writerOperation = f.config.operations.registry.find(
    (entry) => entry.profile === f.config.orchestration.mastra.default_profile && entry.tool === 'runtime.read',
  );

  const writerProfile = writerOperation && f.config.agents.profiles[writerOperation.profile];
  const writerRoleInstruction = writerAssignment && f.config.agents.role_instructions[writerAssignment.role];
  const writerLease = sourceLease.work?.lease;

  if (!writerStage || !writerAssignment || !writerOperation || !writerProfile || !writerRoleInstruction || !writerLease)
    throw new Error('Configured workflow assignment evidence is unavailable.');

  const workContext = {
    schema: 'WorkExecutionContext/v1',
    binding: work.binding,
    permit: {
      context_digest: canonicalJsonDigest({ work_id: id, stage_id: writerStage.id, assignment_index: 0 }),
      checkpoint_revision: requireVersion(sourceLease.workVersion).revision,
      checkpoint_digest: requireVersion(sourceLease.workVersion).digest,
      runtime_current_revision: 1,
      stage_id: writerStage.id,
      assignment_index: 0,
      dispatch_authorized: false,
      lease: {
        thread_id: writerLease.thread_id,
        ticket_id: writerLease.ticket_id,
        generation: writerLease.generation,
        ledger_revision: requireVersion(sourceLease.ledgerVersion).revision,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        active_resources: work.binding.allowed_resources,
        blocked_resources: [],
      },
    },
  } satisfies WorkExecutionContext;

  const workflowWorkItem = workflowWorkItemSchema.parse(input.workItem);

  const assignmentRequest = {
    repositoryRoot: f.root,
    configDigest: runtimeConfigDigest(f.config),
    teamId: input.selection.team,
    workflowId: 'task_execution',
    stageId: writerStage.id,
    assignmentIndex: 0,
    workItemId: id,
    workItemDigest: canonicalJsonDigest(workflowWorkItem),
    workContextDigest: canonicalJsonDigest(workContext),
    input: {},
  } satisfies WorkflowAssignmentRequest;

  const claimed = f.store.claimWorkflowAttempt({
    identity,
    expectedWork: requireVersion(sourceLease.workVersion),
    expectedLedger: requireVersion(sourceLease.ledgerVersion),
    expectedMaintenanceGeneration: sourceLease.maintenanceGeneration,
    stageId: 'develop_task',
    assignmentIndex: 0,
    requestDigest: canonicalJsonDigest(assignmentRequest),
    lease:
      sourceLease.work?.lease ??
      (() => {
        throw new Error('Admitted source writer lease is absent.');
      })(),
  });

  const args = [
    '--project-root',
    f.root,
    '--repository',
    f.config.repository.repository_id,
    '--project',
    'sample',
    '--work-path',
    'AGENT.sidecar.md',
    '--work-id',
    id,
    '--attempt',
    '1',
    '--scope-digest',
    work.binding.work_source_revision,
    '--team',
    'default-development',
    '--kind',
    'task',
    '--intent',
    'task_execution',
    '--workflow',
    'task_execution',
  ];

  // Synthetic focused history is a fixture precondition, not an observation of native workers.
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), work.lifecycle.scope.allowed_paths);
  const waves = compileDevelopmentWorkflow(f.config, input.selection.team, 'task_execution', []).waves;

  const makeItem = (stage: string, index: number = 0): MastraLedgerItem => {
    const wave = waves.findIndex((stages) => stages.some((value) => value.id === stage));
    expect(wave).toBeGreaterThanOrEqual(0);

    if (wave < 0) throw new Error('Synthetic fixture stage is absent from the selected workflow: ' + stage);

    const action = sessionActionsForWave(f.config, input.selection, input.context, 'task_execution', wave, []).find(
      (action) => action.stage_id === stage && action.assignment_index === index,
    );

    if (!action) throw new Error('Synthetic fixture assignment is absent from the selected workflow: ' + stage);

    const request = {
      schema: 'VidaSessionRequest/v1',
      run_id: runId,
      workflow_id: 'task_execution',
      wave_index: wave,
      action_id: action.action_id,
      assignment_index: index,
      stage_id: stage,
      role: action.role,
      config_digest: work.binding.config_digest,
      scope_digest: work.binding.work_source_revision,
      bindings_manifest_ref: '3'.repeat(64),
    } satisfies SessionBridgeRequest;

    const summary =
      stage === 'review_source_prewrite'
        ? JSON.stringify({
            schema: 'LifecyclePreparationObservation/v1',
            record_id: 'synthetic-source-plan',
            kind: 'source_plan',
            work_id: id,
            attempt: 1,
            source_revision: work.binding.work_source_revision,
            scope_id: work.binding.scope_id,
            config_digest: work.binding.config_digest,
            ac_ids: work.binding.ac_ids,
            observed_at: new Date().toISOString(),
            observer_id: 'synthetic-source-planner',
            status: 'pass',
            evidence_refs: ['local://synthetic-fixture/focused'],
            observations: ['scope_acceptance_trace', 'verification_rollback'].map((mechanic) => ({
              mechanic,
              actual: 'Explicit synthetic prerequisite fixture',
              evidence_ref: 'local://synthetic-fixture/focused',
            })),
            gaps: [],
          })
        : stage === 'validate_focused'
          ? JSON.stringify({
              schema: 'VidaValidatorVerdict/v1',
              verdict: 'pass',
              findings: [],
              evidence_refs: ['local://synthetic-fixture/focused'],
            })
          : stage === 'test_task'
            ? JSON.stringify({
                schema: 'VidaTesterVerdict/v1',
                status: 'pass',
                evidence_refs: ['local://synthetic-fixture/focused'],
              })
            : 'Synthetic fixture focused writer outcome';

    const observation: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: action.action_id,
      issue_id: randomUUID(),
      agent_id: 'synthetic-focused-' + stage + '-' + index,
      tool_call_ref: 'local:synthetic-focused-' + action.action_id,
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['local://synthetic-fixture/focused'],
    };

    if (stage === 'develop_task')
      Object.assign(observation, { host_attempt_id: claimed.attempt.attempt_id, changed_paths: [] });

    return { request, issue_id: observation.issue_id, observation };
  };

  const focused: MastraLedgerItem[] = [
    makeItem('develop_task'),
    makeItem('validate_focused', 0),
    makeItem('validate_focused', 1),
    makeItem('test_task'),
  ];

  const focusedWriter = listed(focused, 0);

  if (!focusedWriter.observation) throw new Error('Synthetic focused writer observation is absent.');
  f.store.completeWorkflowAttempt(claimed, focusedWriter.observation);
  const writerAttempt = listed(currentWork(f.store.readHostStateSnapshot(identity)).execution.assignment_attempts, 0);

  const invocation = {
    operation: writerOperation,
    authentication: {
      schema: 'TrustedHostAuthentication/v1',
      repositoryRoot: f.root,
      repositoryId: f.config.repository.repository_id,
      projectIds: identity.project_ids,
      integrationsDigest: identity.integrations_digest,
      principal: 'final-assurance-public-fixture',
      configRevision: 1,
      permittedOperations: [],
    },
    configDigest: runtimeConfigDigest(f.config),
    project: loadProjectSetContext(f.root, f.config, identity.repository_id, identity.project_ids),
    teamId: input.selection.team,
    workflowId: 'task_execution',
    stage: writerStage,
    assignment: writerAssignment,
    assignmentIndex: 0,
    attempt: writerAttempt,
    profile: writerProfile,
    roleInstruction: writerRoleInstruction,
    roleInstructionDigest: canonicalJsonDigest(writerRoleInstruction),
    riskFlags: input.selection.risk_flags,
    workItem: workflowWorkItem,
    workContext,
    input: {},
  } satisfies TrustedWorkflowAssignment;

  const writerWithReservation: MastraLedgerItem = {
    ...focusedWriter,
    host_reservation: {
      schema: 'WorkflowSessionReservation/v1',
      request: assignmentRequest,
      invocation,
      receipt: {
        ...claimed,
        attempt: writerAttempt,
      },
      requestDigest: canonicalJsonDigest(assignmentRequest),
      approvalAction: null,
      authorization: null,
    },
  };

  focused.splice(0, 1, writerWithReservation);

  const journal = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: f.store.workspaceId,
    work_id: id,
    attempt: 1,
    run_id: runId,
    source_scope: source,
    step_id: null,
    items: [],
    completed: [makeItem('review_source_prewrite'), ...focused].map((item, index) => ({
      step_id: 'synthetic-focused-' + index,
      items: [item],
    })),
  };

  f.database
    .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
    .run(f.store.workspaceId, id, 1, 1, canonicalJson(journal), canonicalJsonDigest(journal));
  const originalJournal = f.store.readWorkSessionJournal(identity);

  if (!originalJournal) throw new Error('Expected the committed synthetic session journal.');
  const originalVersion = requireVersion(originalJournal.version);
  const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';
  writeFileSync(
    path.join(f.root, policyPath),
    JSON.stringify({
      schema: 'DocumentationPolicy/v1',
      policy_id: 'corrective-public-fixture',
      project_id: 'sample',
      source_path: policyPath,
      owner: 'fixture',
      required: false,
      canonical_roots: ['docs'],
      map_paths: ['AGENT.sidecar.md'],
      excluded_roots: [],
      changelog_required: false,
      changelog_path: null,
      relations: ['documents'],
      updated_at: new Date().toISOString(),
    }),
  );

  const doc = {
    repository_root: f.root,
    repository_id: work.binding.repository_id,
    project_id: 'sample',
    work_id: id,
    source_revision: work.binding.work_source_revision,
    scope_paths: ['AGENT.sidecar.md'],
  };

  const baselineClear = await expectAsyncReturned(() => executeDocumentationClearOperation(doc, 'baseline'));
  expect(baselineClear.path).toBeTypeOf('string');
  const clear = await expectAsyncReturned(() => executeDocumentationClearOperation(doc, 'closeout'));
  expect(clear.path).toBeTypeOf('string');

  const mechanics = {
    source_plan: ['scope_acceptance_trace', 'verification_rollback'],
    platform_knowledge: ['platform_contracts', 'official_reference_lookup'],
    implementation_policy: ['root_cause_owner', 'affected_callers', 'existing_primitives'],
    change_impact_pre: ['affected_paths', 'invalidation', 'rollback'],
    documentation_validation: ['current_inventory', 'current_clear'],
  };

  const prerequisites = Object.entries(mechanics).map(([kind, labels]) => {
    const file = `.agent/work/${id}/${kind}.json`;
    writeFileSync(
      path.join(f.root, file),
      JSON.stringify({
        schema: 'LifecyclePreparationObservation/v1',
        record_id: kind,
        kind,
        work_id: id,
        attempt: 1,
        source_revision: work.binding.work_source_revision,
        scope_id: work.binding.scope_id,
        config_digest: work.binding.config_digest,
        ac_ids: work.binding.ac_ids,
        observed_at: new Date().toISOString(),
        observer_id: 'synthetic-caller-report-fixture',
        status: 'pass',
        evidence_refs: ['local://fixture/current-source'],
        observations: labels.map((mechanic) => ({
          mechanic,
          actual: 'Synthetic typed fixture input; no native planning, research, or documentation observation occurred.',
          evidence_ref: 'local://fixture/current-source',
        })),
        gaps: [],
      }),
    );

    return { kind, path: file };
  });

  const preparationPath = `.agent/work/${id}/preparation.json`;
  writeFileSync(
    path.join(f.root, preparationPath),
    JSON.stringify({
      schema: 'FinalAssurancePreparation/v1',
      work_id: id,
      attempt: 1,
      prerequisites,
      documentation_precheck_path: clear.path,
      clear_path: clear.path,
      delivery_manifest_path: `.agent/work/${id}/delivery.json`,
    }),
  );

  writeFileSync(
    path.join(f.root, '.agent/work/' + id + '/delivery.json'),
    JSON.stringify({
      schema: 'FinalAssuranceDelivery/v1',
      work_id: id,
      implementation_fingerprint: source.digest,
      destination: 'synthetic-fixture-only',
      order: ['AGENT.sidecar.md'],
      post_deployment_checks: ['Inspect isolated fixture source'],
      created_files: [],
      modified_files: ['AGENT.sidecar.md'],
      repository_only_files: [],
    }),
  );
  const preparation = path.join(f.root, preparationPath);

  return { f, id, identity, runId, args, originalVersion, preparationPath, preparation, clear };
}
