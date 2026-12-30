import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { expectAsyncReturned } from './expect-rejection.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { HostStateStore, type WorkIdentity, type WorkState, type AssignmentAttempt } from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest, type WorkItemSelection } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { executeTaskSourceBindingOperation } from '../../src/orchestration/task-source-binding-operations.ts';
import {
  createTaskSourceBinding,
  type TaskSourceBindingRequest,
  type TaskSourceBindingReport,
} from '../../src/orchestration/task-source-binding.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { buildAdmittedDevelopmentPacket } from '../../src/orchestration/admitted-development-packet.ts';
import { buildAdmittedImplementationResult } from '../../src/orchestration/admitted-implementation-result.ts';
import { sessionActionsForWave, type SessionAgentAction } from '../../src/orchestration/session-handoff.ts';
import {
  openConfiguredMastraSessionLedger,
  sessionHandoffDatabasePath,
  type MastraLedgerItem,
  type MastraSessionLedgerSnapshot,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.ts';
import type {
  TrustedWorkflowAssignment,
  WorkflowAssignmentRequest,
  WorkflowSessionReservation,
  WorkExecutionContext,
} from '../../src/runtime-kernel.ts';
import { workflowWorkItemSchema } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import {
  buildSessionBridgeRequest,
  type SessionBridgeObservation,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../../src/orchestration/configured-context.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  makeConfiguredFixtureRoot,
  requiredSourceScope,
  hostWork,
  requiredLedgerIssueId,
  requiredJournalVersion,
} from './binding-case-prewriter.ts';
import {
  makeWorkAndLedger,
  allowTaskSourcePolicy,
  issueOn,
  reportOn,
  type FixtureHostSnapshot,
  requireFixtureHostSnapshot,
  type ActionRow,
  openFixtureDatabase,
} from './binding-case-state.ts';

function inspectFixtureRoot() {
  const fixture = makeConfiguredFixtureRoot(),
    hostRoot = fixture.repositoryRoot,
    config = fixture.config,
    project = fixture.project,
    projectId = project.project_ids.at(0),
    workId = 'task-source-integration-work',
    threadId = 'task-source-integration-thread',
    workflowId = 'task_execution' as const,
    teamId = Object.keys(config.teams).find((id) => config.teams[id]?.enabled),
    taskRoot = path.join(hostRoot, '.tmp', 'task-source-tree'),
    hostSourcePath = path.join(hostRoot, 'src', 'task.ts'),
    taskSourcePath = path.join(taskRoot, 'src', 'task.ts'),
    databasePath = sessionHandoffDatabasePath(hostRoot, config);

  assert.ok(projectId);
  assert.ok(teamId);
  const workflow = config.workflows[workflowId];
  assert.ok(workflow);

  return {
    hostRoot,
    config,
    project,
    projectId,
    workId,
    threadId,
    workflowId,
    teamId,
    taskRoot,
    hostSourcePath,
    taskSourcePath,
    databasePath,
    workflow,
  };
}

function inspectTaskScope(root: string) {
  return snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']);
}

function writeInspectSources(ctx: ReturnType<typeof inspectFixtureRoot>) {
  mkdirSync(path.dirname(ctx.hostSourcePath), { recursive: true });
  mkdirSync(path.dirname(ctx.taskSourcePath), { recursive: true });
  mkdirSync(path.dirname(ctx.databasePath), { recursive: true });
  mkdirSync(path.join(ctx.hostRoot, '.git'), { recursive: true });
  writeFileSync(ctx.hostSourcePath, 'Host source bytes stay here.\n');
  writeFileSync(ctx.taskSourcePath, 'TaskSource working bytes.\n');

  const hostBytesBefore = readFileSync(ctx.hostSourcePath),
    taskBytes = readFileSync(ctx.taskSourcePath),
    taskScope = inspectTaskScope(ctx.taskRoot),
    hostScope = inspectTaskScope(ctx.hostRoot),
    workIdentity: WorkIdentity = {
      repository_id: ctx.config.repository.repository_id,
      project_ids: [ctx.projectId],
      integrations_digest: ctx.project.integrations_digest,
      work_id: ctx.workId,
    },
    workspaceId = deriveWorkspaceId(ctx.config.repository.repository_id, ctx.hostRoot);

  expect(taskScope.digest).not.toBe(hostScope.digest);
  expect(taskBytes.toString('utf8')).not.toBe(hostBytesBefore.toString('utf8'));

  const workItem = workflowWorkItemSchema.parse({
    schema: 'WorkItem/v1',
    id: ctx.workId,
    provider: 'local',
    provider_type: 'Task',
    canonical_kind: 'task',
    intent: ctx.workflowId,
    project_id: ctx.projectId,
    title: 'Use the current TaskSource tree',
    description: 'Read and report only current TaskSource bytes.',
    risk_flags: ['high'],
    labels: [],
  });

  const selection = {
    team: ctx.teamId,
    kind: 'task',
    intent: ctx.workflowId,
    project: ctx.projectId,
    risk_flags: ['high'],
    labels: [],
  } satisfies WorkItemSelection;

  return { ...ctx, taskBytes, hostBytesBefore, taskScope, hostScope, workIdentity, workspaceId, workItem, selection };
}

function writeInspectContracts(ctx: ReturnType<typeof writeInspectSources>) {
  const { taskScope, workId, hostRoot, threadId } = ctx;

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: 'task-source-integration-scope',
    work_id: workId,
    source_revision: taskScope.digest,
    ac_ids: ['AC-1'],
    allowed_paths: ['src/task.ts'],
    implementation_paths: ['src/task.ts'],
    documentation_paths: [],
    changed_symbols: [],
    non_goals: [],
    acceptance_trace: ['AC-1'],
    behavior_trace: ['Use the current TaskSource tree.'],
    test_trace: ['Assert the admitted fingerprint matches TaskSource bytes.'],
    diagnostic_trace: ['Compare TaskSource and canonical Host bytes.'],
    attribution: { thread_id: threadId, pointer: 'local:task-source-integration' },
    owner: 'task-source-integration-test',
    created_at: '2026-10-07T00:00:00.000Z',
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: 'task-source-integration-acceptance',
    version: 1,
    ac_ids: ['AC-1'],
    source: 'local:task-source-integration',
    scope: scope.scope_id,
    source_revision: taskScope.digest,
    contracts: [
      {
        id: 'AC-1',
        definition: 'The admitted fingerprint matches TaskSource bytes.',
        sr: 'Read source only from the validated TaskSource root.',
        evidence: ['Focused integration regression.'],
      },
    ],
  };

  const scopeBytes = Buffer.from(JSON.stringify(scope)),
    acceptanceBytes = Buffer.from(JSON.stringify(acceptance)),
    scopePath = '.agent/scope.json',
    acceptancePath = '.agent/acceptance.json';

  mkdirSync(path.join(hostRoot, '.agent'), { recursive: true });
  writeFileSync(path.join(hostRoot, scopePath), scopeBytes);
  writeFileSync(path.join(hostRoot, acceptancePath), acceptanceBytes);

  return { ...ctx, scope, acceptance, scopePath, acceptancePath, scopeBytes, acceptanceBytes };
}

function seedInspectWriter(ctx: ReturnType<typeof writeInspectContracts>) {
  const { workflow, taskScope, workId, hostRoot, threadId, config, workflowId, scope } = ctx;

  const writerStage = workflow.stages.find((stage) => stage.kind === 'develop'),
    writerAssignment = writerStage?.assignments[0];

  assert.ok(writerStage && writerAssignment);

  const authorization = {
    schema: 'LocalSourceWriteAuthorization/v1',
    action: 'source.write',
    user_instruction_ref: 'task-source-integration-authorization',
    work_id: workId,
    attempt: 1,
    scope_digest: taskScope.digest,
    config_digest: runtimeConfigDigest(config),
    workflow_id: workflowId,
    stage_ids: [writerStage.id],
    implementation_paths: ['src/task.ts'],
    native_session_handle: threadId,
  };

  const authorizationPath = '.agent/work/task-source-authorization.json',
    authorizationBytes = Buffer.from(JSON.stringify(authorization));

  mkdirSync(path.dirname(path.join(hostRoot, authorizationPath)), { recursive: true });
  writeFileSync(path.join(hostRoot, authorizationPath), authorizationBytes);

  const authorizationReference = {
    schema: 'LifecycleArtifactReference/v1',
    kind: 'execution_approval',
    artifact_schema: authorization.schema,
    record_id: authorization.user_instruction_ref,
    path: authorizationPath,
    sha256: createHash('sha256').update(authorizationBytes).digest('hex'),
    source_revision: taskScope.digest,
    scope_id: scope.scope_id,
    ac_ids: ['AC-1'],
    generation: null,
    implementation_fingerprint: null,
    delivery_cycle_id: null,
    principal: 'local-session:' + canonicalJsonDigest(threadId),
    decision: 'approved',
    disposition: 'current',
  };

  const seed = makeWorkAndLedger(ctx.workIdentity, ctx.workspaceId, taskScope),
    work = seed.nextWork;

  work.lease.thread_id = threadId;

  const ticket = seed.nextLedger.tickets[0],
    claim = seed.nextLedger.claims[0];

  assert.ok(ticket && claim);
  ticket.thread_id = threadId;
  claim.thread_id = threadId;
  Object.assign(work.binding, {
    team_id: ctx.teamId,
    workflow_id: workflowId,
    provider_work_item_id: workId,
    work_item_digest: canonicalJsonDigest(ctx.workItem),
    scope_id: scope.scope_id,
    scope_contract_digest: createHash('sha256').update(ctx.scopeBytes).digest('hex'),
    acceptance_manifest_digest: createHash('sha256').update(ctx.acceptanceBytes).digest('hex'),
    ac_ids: ['AC-1'],
    implementation_paths: ['src/task.ts'],
    allowed_resources: ['execution:' + workId, 'file:src/task.ts'],
    config_digest: runtimeConfigDigest(config),
  });
  Object.assign(work.contracts.scope, {
    schema: scope.schema,
    path: ctx.scopePath,
    sha256: work.binding.scope_contract_digest,
  });
  Object.assign(work.contracts.acceptance, {
    schema: ctx.acceptance.schema,
    path: ctx.acceptancePath,
    sha256: work.binding.acceptance_manifest_digest,
  });
  work.execution.run_id = 'task-source-integration-run';
  Object.assign(work.lifecycle, {
    phase: 'INTAKE',
    source_revision: taskScope.digest,
    config_binding: {
      config_digest: work.binding.config_digest,
      schema_digest: work.binding.schema_digest,
      runtime_code_digest: work.binding.runtime_code_digest,
    },
    scope: {
      scope_id: scope.scope_id,
      allowed_paths: ['src/task.ts'],
      fingerprint_paths: ['src/task.ts'],
      implementation_paths: ['src/task.ts'],
      documentation_paths: [],
    },
    references: [authorizationReference],
  });
  ticket.contour_keys = ['tenant:local', 'project:local/' + ctx.projectId, 'file:src/task.ts'];

  return { ...ctx, writerStage, authorizationReference, work, seed };
}

function prepareInspectBinding(ctx: ReturnType<typeof seedInspectWriter>, configuredDatabase: Database) {
  const { workspaceId, hostRoot, work, workId, taskScope, authorizationReference, workIdentity } = ctx;

  const configuredStore = new HostStateStore(
    configuredDatabase,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    hostRoot,
    undefined,
    {
      verify: async (input) => ({
        ...allowTaskSourcePolicy(input),
        source_authorization_sha256: authorizationReference.sha256,
      }),
    },
  );

  const hostBefore = configuredStore.compareAndSwapHostState({
    expectedWork: null,
    expectedLedger: null,
    nextWork: work,
    nextLedger: ctx.seed.nextLedger,
  });

  assert.ok(hostBefore.workVersion && hostBefore.ledgerVersion);

  const journal = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspaceId,
    work_id: workId,
    attempt: 1,
    run_id: work.execution.run_id,
    step_id: ctx.workflow.stages.find((stage) => stage.id !== ctx.writerStage.id)?.id ?? null,
    source_scope: taskScope,
    items: [],
    completed: [],
  };

  configuredDatabase.exec(
    'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT NOT NULL,work_id TEXT NOT NULL,attempt INTEGER NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  configuredDatabase
    .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
    .run(workspaceId, workId, 1, 1, canonicalJson(journal), canonicalJsonDigest(journal));

  const expectedHost = {
    work: hostBefore.workVersion,
    ledger: hostBefore.ledgerVersion,
    journal: { attempt: 1, version: { revision: 1, digest: canonicalJsonDigest(journal) } },
    maintenance_generation: hostBefore.maintenanceGeneration,
  };

  const sourceRequest: TaskSourceBindingRequest = {
    schema: 'TaskSourceBindingRequest/v1',
    operation: 'propose-create',
    operation_id: 'task-source-integration-operation',
    request_id: 'task-source-integration-request',
    branch_ref: 'refs/heads/codex/task-source-integration',
    expected_host: expectedHost,
    canonical_host_root: hostRoot,
    source_root: ctx.taskRoot,
    work_id: workId,
    attempt: 1,
    thread_id: ctx.threadId,
    repository_id: ctx.config.repository.repository_id,
    project_ids: [ctx.projectId],
    config_digest: runtimeConfigDigest(ctx.config),
    project_context_digest: ctx.project.project_context_digest,
  };

  const requestPath = '.agent/work/task-source-request.json';
  writeFileSync(path.join(hostRoot, requestPath), JSON.stringify(sourceRequest));
  configuredStore.prepareTaskSourceBindingOperation({
    request: sourceRequest,
    identity: workIdentity,
    verifyCurrent: ({ journal: currentJournal }) => {
      const sourceScope = requiredSourceScope(currentJournal);

      return {
        source_authorization_sha256: authorizationReference.sha256,
        source_scope_digest: sourceScope.digest,
      };
    },
  });

  return { ...ctx, configuredDatabase, configuredStore, journal, sourceRequest, requestPath, expectedHost };
}

async function observeInspectBinding(ctx: ReturnType<typeof prepareInspectBinding>) {
  const { configuredStore, sourceRequest, workIdentity, taskScope, hostRoot, taskRoot } = ctx;
  const issued = await issueOn(configuredStore, sourceRequest, workIdentity);

  const binding = createTaskSourceBinding({
    request: sourceRequest,
    source_scope: taskScope,
    canonical_host_common_dir: path.join(hostRoot, '.git'),
    git: {
      source_root: taskRoot,
      common_dir: path.join(hostRoot, '.git'),
      branch: 'codex/task-source-integration',
      head: 'b'.repeat(40),
      cwd: taskRoot,
    },
  });

  const sourceReport: TaskSourceBindingReport = {
    schema: 'TaskSourceBindingReport/v1',
    operation: sourceRequest.operation,
    operation_id: sourceRequest.operation_id,
    request_id: sourceRequest.request_id,
    report_id: 'task-source-integration-report',
    expected_host: ctx.expectedHost,
    status: 'observed',
    binding,
  };

  reportOn(configuredStore, {
    request: sourceRequest,
    identity: workIdentity,
    expectedActionStateVersion: issued.state_version,
    report: sourceReport,
  });

  const inspected = await expectAsyncReturned(() =>
    executeTaskSourceBindingOperation({
      repositoryRoot: hostRoot,
      mode: 'inspect',
      requestPath: ctx.requestPath,
    }),
  );

  if (!isRecord(inspected.source_execution_context) || !isStringValue(inspected.source_execution_context.cwd))
    throw new Error('TaskSource inspect did not return a valid source execution context.');
  expect(inspected.source_execution_context).toMatchObject({
    schema: 'SourceExecutionContext/v1',
    canonical_host_root: hostRoot,
    source_root: taskRoot,
    cwd: taskRoot,
    binding_ref: {
      operation_id: sourceRequest.operation_id,
      request_id: sourceRequest.request_id,
      work_id: ctx.workId,
      attempt: 1,
      thread_id: ctx.threadId,
      source_scope_digest: taskScope.digest,
    },
  });

  const contextBytes = requireSafeRepositoryAccess(inspected.source_execution_context.cwd).readBytes(
    'src/task.ts',
    'test SourceExecutionContext consumer',
  );

  expect(contextBytes).toEqual(ctx.taskBytes);

  return { ...ctx, sourceReport };
}

type InspectBinding = Awaited<ReturnType<typeof observeInspectBinding>>;

function verifyInspectRenewal(ctx: InspectBinding) {
  const { configuredStore, workIdentity, taskSourcePath } = ctx;

  const renewFromBoundSource = (allowWriterChanges = false) => {
    const current = configuredStore.readHostStateSnapshot(workIdentity),
      currentJournal = configuredStore.readWorkSessionJournal(workIdentity),
      currentWork = hostWork(current);

    assert.ok(currentWork.lease);
    assert.ok(current.workVersion && current.ledgerVersion && currentJournal);

    return configuredStore.renewActiveLocalLease({
      identity: workIdentity,
      attempt: 1,
      nativeSessionHandle: ctx.threadId,
      generation: currentWork.lease.generation,
      expectedWork: current.workVersion,
      expectedLedger: current.ledgerVersion,
      expectedJournal: currentJournal.version,
      expectedMaintenanceGeneration: current.maintenanceGeneration,
      verifyCurrent: (_work, state, sourceRoot) => {
        assert.ok(sourceRoot);
        expect(sourceRoot).toBe(ctx.taskRoot);
        const currentDatabase = ctx.configuredDatabase;
        assert.ok(currentDatabase);
        expect(currentDatabase.inTransaction).toBe(true);
        const observed = inspectTaskScope(sourceRoot);
        const sourceScope = requiredSourceScope(state);

        if (!allowWriterChanges && observed.digest !== sourceScope.digest) throw Error('unauthorized Source drift');
      },
    });
  };

  renewFromBoundSource();
  const beforeIllegalDrift = configuredStore.readHostStateSnapshot(workIdentity);
  writeFileSync(taskSourcePath, 'Unreported external Source change.\n');
  expect(() => renewFromBoundSource()).toThrow(/unauthorized Source drift/);
  expect(configuredStore.readHostStateSnapshot(workIdentity)).toEqual(beforeIllegalDrift);
  writeFileSync(taskSourcePath, ctx.taskBytes);

  return renewFromBoundSource;
}

function inspectActionContext(ctx: InspectBinding) {
  return { work_id: ctx.workId, attempt: 1, scope_digest: ctx.taskScope.digest };
}

function findInspectAction(ctx: InspectBinding, matches: (action: SessionAgentAction) => boolean) {
  const { config, selection, workflowId } = ctx;
  let action: SessionAgentAction | undefined;

  for (let waveIndex = 0; waveIndex < 10 && !action; waveIndex++)
    action = sessionActionsForWave(config, selection, inspectActionContext(ctx), workflowId, waveIndex, []).find(
      matches,
    );
  assert.ok(action);

  return action;
}

function inspectActionRequest(
  ctx: InspectBinding,
  runId: string,
  action: SessionAgentAction,
  context = inspectActionContext(ctx),
  stageContext = inspectActionContext(ctx),
) {
  const { config, hostRoot, workflowId } = ctx;

  return buildSessionBridgeRequest({
    runId,
    workflowId,
    configDigest: runtimeConfigDigest(config),
    context,
    waveIndex: action.wave_index,
    action,
    configuredContext: configuredContextForStage(hostRoot, config, workflowId, action.stage_id, stageContext),
    priorResults: [],
  });
}

function inspectObservation(
  action_id: string,
  issue_id: string,
  agent_id: string,
  tool_call_ref: string,
  summary: string,
) {
  return {
    schema: 'VidaSessionObservation/v1',
    action_id,
    issue_id,
    agent_id,
    tool_call_ref,
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: [],
  } satisfies SessionBridgeObservation;
}

function readyInspectJournal(state: MastraSessionLedgerState, revision: number): MastraSessionLedgerSnapshot {
  return { version: { revision, digest: canonicalJsonDigest(state) }, state, resume_status: 'ready' };
}

function buildInspectPacket(ctx: InspectBinding) {
  const currentHost = ctx.configuredStore.readHostStateSnapshot(ctx.workIdentity),
    synthStage = ctx.workflow.stages.find((stage) => stage.produces.includes('DevelopmentTaskPacket/v1'));

  assert.ok(synthStage);

  const currentWork = hostWork(currentHost),
    currentLease = currentWork.lease;

  assert.ok(currentLease && currentHost.ledger && currentHost.workVersion && currentHost.ledgerVersion);
  const runId = currentWork.execution.run_id;
  assert.ok(runId);
  const leaseTicket = currentHost.ledger.tickets.find((ticket) => ticket.ticket_id === currentLease.ticket_id);
  assert.ok(leaseTicket?.expires_at);

  const synthesisAction = findInspectAction(ctx, (action) => action.stage_id === synthStage.id),
    synthesisRequest = inspectActionRequest(ctx, runId, synthesisAction),
    synthesisIssueId = '7f83a148-7c1d-4f87-9d5e-2b51a1d6c901',
    synthesisSummary = 'Use only the validated TaskSource root for source reads.',
    synthesisObservation = inspectObservation(
      synthesisRequest.action_id,
      synthesisIssueId,
      'fixture:task-source-synthesizer',
      'fixture:task-source-synthesis',
      synthesisSummary,
    ),
    synthesisItem = {
      request: synthesisRequest,
      issue_id: synthesisIssueId,
      observation: synthesisObservation,
    } satisfies MastraLedgerItem,
    packetJournal: MastraSessionLedgerState = {
      ...ctx.journal,
      schema: 'MastraSessionLedger/v1',
      completed: [{ step_id: synthStage.id, items: [synthesisItem] }],
    },
    packetLedger = readyInspectJournal(packetJournal, 2),
    packet = buildAdmittedDevelopmentPacket({
      repositoryRoot: ctx.hostRoot,
      config: ctx.config,
      host: currentHost,
      sourceStore: ctx.configuredStore,
      ledger: packetLedger,
      workItem: ctx.workItem,
      selection: ctx.selection,
      scopeBytes: ctx.scopeBytes,
      acceptanceBytes: ctx.acceptanceBytes,
      configuredContext: null,
    });

  expect(packet.code_evidence_refs).toContain('src/task.ts');
  const lease = { leaseTicket, ledger: currentHost.ledger, expiresAt: leaseTicket.expires_at };

  return { ...ctx, ...lease, currentHost, currentWork, runId, packetJournal, packet };
}

function inspectDeveloperResult(ctx: ReturnType<typeof buildInspectPacket>) {
  const { config, currentHost, currentWork, work, leaseTicket, workflow } = ctx;
  const developer = findInspectAction(ctx, (entry) => entry.stage_kind === 'develop');
  const attemptId = 'task-source-writer-attempt';
  const developerRequest = inspectActionRequest(ctx, ctx.runId, developer);

  const developerSummary = 'Wrote the admitted TaskSource file.',
    developerObservation = {
      ...inspectObservation(
        developerRequest.action_id,
        '42a8cc63-3b7c-4a91-8e62-f07b5134d2a8',
        'fixture:task-source-developer',
        'fixture:task-source-developer-call',
        developerSummary,
      ),
      host_attempt_id: attemptId,
      changed_paths: ['src/task.ts'],
    } satisfies SessionBridgeObservation,
    developerStage = workflow.stages.find((stage) => stage.id === developer.stage_id),
    developerAssignment = developerStage?.assignments[developer.assignment_index];

  assert.ok(developerStage && developerAssignment && currentWork.lease && currentHost.workVersion);

  const operation = config.operations.registry.find(
      (entry) => entry.profile === config.orchestration.mastra.default_profile && entry.tool === 'runtime.read',
    ),
    profile = operation && config.agents.profiles[operation.profile],
    roleInstruction = config.agents.role_instructions[developer.role];

  assert.ok(operation && profile && roleInstruction);

  const assignmentRequest: WorkflowAssignmentRequest = {
      repositoryRoot: ctx.hostRoot,
      configDigest: runtimeConfigDigest(config),
      teamId: ctx.teamId,
      workflowId: ctx.workflowId,
      stageId: developer.stage_id,
      assignmentIndex: developer.assignment_index,
      workItemId: ctx.workId,
      workItemDigest: work.binding.work_item_digest,
      workContextDigest: canonicalJsonDigest({ binding: work.binding, permit: currentWork.lease }),
      input: developerRequest,
    },
    workContext: WorkExecutionContext = {
      schema: 'WorkExecutionContext/v1',
      binding: { ...work.binding, project_ids: [...work.binding.project_ids] },
      permit: {
        context_digest: assignmentRequest.workContextDigest,
        checkpoint_revision: currentWork.revision,
        checkpoint_digest: currentHost.workVersion.digest,
        runtime_current_revision: 1,
        stage_id: developer.stage_id,
        assignment_index: developer.assignment_index,
        dispatch_authorized: false,
        lease: {
          thread_id: currentWork.lease.thread_id,
          ticket_id: currentWork.lease.ticket_id,
          generation: currentWork.lease.generation,
          ledger_revision: ctx.ledger.revision,
          expires_at: ctx.expiresAt,
          active_resources: [...leaseTicket.active_resources],
          blocked_resources: [...leaseTicket.blocked_resources],
        },
      },
    };

  const developerAttempt: AssignmentAttempt = {
      assignment_id: developer.action_id,
      attempt_id: attemptId,
      previous_attempt_id: null,
      request_digest: canonicalJsonDigest(developerRequest),
      stage_id: developer.stage_id,
      assignment_index: developer.assignment_index,
      correction_generation: 0,
      correction_authorization: null,
      lease: currentWork.lease,
      status: 'completed',
      result: developerObservation,
      result_digest: canonicalJsonDigest(developerObservation),
      reconciliation: null,
    },
    invocation: TrustedWorkflowAssignment = {
      operation,
      authentication: {
        schema: 'TrustedHostAuthentication/v1',
        repositoryRoot: ctx.hostRoot,
        repositoryId: config.repository.repository_id,
        projectIds: [ctx.projectId],
        integrationsDigest: work.binding.integrations_digest,
        principal: 'task-source-integration-test',
        configRevision: 1,
        permittedOperations: [],
      },
      configDigest: runtimeConfigDigest(config),
      project: ctx.project,
      teamId: ctx.teamId,
      workflowId: ctx.workflowId,
      stage: developerStage,
      assignment: developerAssignment,
      assignmentIndex: developer.assignment_index,
      attempt: developerAttempt,
      profile,
      roleInstruction,
      roleInstructionDigest: canonicalJsonDigest(roleInstruction),
      riskFlags: ctx.selection.risk_flags,
      workItem: ctx.workItem,
      workContext,
      input: developerRequest,
    },
    developerReservation: WorkflowSessionReservation = {
      schema: 'WorkflowSessionReservation/v1',
      request: assignmentRequest,
      invocation,
      receipt: {
        identity: ctx.workIdentity,
        workVersion: currentHost.workVersion,
        attempt: developerAttempt,
        maintenanceGeneration: currentHost.maintenanceGeneration,
      },
      requestDigest: canonicalJsonDigest(assignmentRequest),
      approvalAction: 'source.write',
      authorization: null,
    },
    developerItem = {
      request: developerRequest,
      issue_id: developerObservation.issue_id,
      observation: developerObservation,
      host_reservation: developerReservation,
    } satisfies MastraLedgerItem,
    finalJournal: MastraSessionLedgerState = {
      ...ctx.packetJournal,
      schema: 'MastraSessionLedger/v1',
      completed: [...ctx.packetJournal.completed, { step_id: developer.stage_id, items: [developerItem] }],
    },
    finalLedger = readyInspectJournal(finalJournal, 3),
    resultWork: WorkState = {
      ...currentWork,
      execution: {
        ...currentWork.execution,
        assignment_attempts: [...currentWork.execution.assignment_attempts, developerAttempt],
      },
    },
    resultHost: FixtureHostSnapshot = requireFixtureHostSnapshot({ ...currentHost, work: resultWork }),
    result = buildAdmittedImplementationResult({
      repositoryRoot: ctx.hostRoot,
      config,
      packet: ctx.packet,
      host: resultHost,
      sourceStore: ctx.configuredStore,
      ledger: finalLedger,
    });

  expect(result.implementation_fingerprint).toBe(ctx.taskScope.digest);
  expect(result.implementation_fingerprint).not.toBe(ctx.hostScope.digest);
  expect(readFileSync(ctx.hostSourcePath)).toEqual(ctx.hostBytesBefore);

  return { ...ctx, developer, assignmentRequest, invocation, developerReservation };
}

function issueInspectWriter(
  ctx: ReturnType<typeof inspectDeveloperResult>,
  sessionLedger: ReturnType<typeof openConfiguredMastraSessionLedger>,
) {
  const { developer, work, workId, workIdentity, configuredStore } = ctx;

  const writerContext = inspectActionContext(ctx),
    writerRequest = inspectActionRequest(ctx, work.execution.run_id, developer, writerContext, writerContext);

  const preparedWriter = sessionLedger.sync(
    workId,
    1,
    work.execution.run_id,
    developer.stage_id,
    [writerRequest],
    ctx.taskScope,
  );

  const writerHost = configuredStore.readHostStateSnapshot(workIdentity),
    writerLease = hostWork(writerHost).lease;

  assert.ok(writerHost.workVersion && writerHost.ledgerVersion && writerLease);

  const writerReceipt = configuredStore.claimWorkflowAttempt({
    identity: workIdentity,
    expectedWork: writerHost.workVersion,
    expectedLedger: writerHost.ledgerVersion,
    stageId: developer.stage_id,
    assignmentIndex: developer.assignment_index,
    requestDigest: canonicalJsonDigest(writerRequest),
    lease: writerLease,
  });

  const writerAssignmentRequest: WorkflowAssignmentRequest = {
      ...ctx.assignmentRequest,
      input: writerRequest,
    },
    writerInvocation: TrustedWorkflowAssignment = {
      ...ctx.invocation,
      attempt: writerReceipt.attempt,
      input: writerRequest,
    },
    reservation: WorkflowSessionReservation = {
      ...ctx.developerReservation,
      request: writerAssignmentRequest,
      invocation: writerInvocation,
      receipt: writerReceipt,
      requestDigest: canonicalJsonDigest(writerAssignmentRequest),
    };

  const issuedWriter = sessionLedger.issueWave(workId, 1, preparedWriter.version, {
    [writerRequest.action_id]: reservation,
  });

  return { ...ctx, writerRequest, writerReceipt, issuedWriter };
}

function reportInspectWriter(
  ctx: ReturnType<typeof issueInspectWriter>,
  renewFromBoundSource: ReturnType<typeof verifyInspectRenewal>,
) {
  const { configuredStore, workIdentity, writerRequest, writerReceipt, threadId, issuedWriter } = ctx;
  writeFileSync(ctx.taskSourcePath, 'Authorized writer postimage.\n');
  renewFromBoundSource(true);
  const writerIssue = issuedWriter.state.items[0];
  assert.ok(writerIssue);
  const writerIssueId = requiredLedgerIssueId(writerIssue);

  const updatedScope = inspectTaskScope(ctx.taskRoot),
    writerSummary = 'Wrote the authorized TaskSource file.',
    writerObservation = {
      ...inspectObservation(
        writerRequest.action_id,
        writerIssueId,
        'fixture:task-source-writer',
        'fixture:task-source-writer-call',
        writerSummary,
      ),
      host_attempt_id: writerReceipt.attempt.attempt_id,
      changed_paths: ['src/task.ts'],
    } satisfies SessionBridgeObservation;

  assert.ok(writerObservation.issue_id);
  configuredStore.completeWorkflowAttempt(writerReceipt, writerObservation);

  const nextWriterJournal: MastraSessionLedgerState = {
    ...issuedWriter.state,
    schema: 'MastraSessionLedger/v1',
    source_scope: updatedScope,
    items: issuedWriter.state.items.map((item) => ({ ...item, observation: writerObservation })),
  };

  configuredStore.commitCompletedSourceReport({
    identity: workIdentity,
    attempt: 1,
    expectedJournal: requiredJournalVersion(configuredStore.readWorkSessionJournal(workIdentity)),
    actionId: writerRequest.action_id,
    nextJournal: nextWriterJournal,
    verifyCurrent: () => {
      expect(inspectTaskScope(ctx.taskRoot).digest).toBe(updatedScope.digest);
    },
  });
  expect(hostWork(configuredStore.readHostStateSnapshot(workIdentity)).binding.work_source_revision).toBe(
    ctx.taskScope.digest,
  );
  expect(configuredStore.readCurrentTaskSourceBinding(workIdentity, threadId, 1)).toMatchObject({
    source_root: ctx.taskRoot,
    source_scope: { digest: ctx.taskScope.digest },
  });
  expect(configuredStore.snapshotCurrentTaskSourceSources(workIdentity, threadId, ['src/task.ts'], 1)).toEqual(
    updatedScope,
  );
  renewFromBoundSource();
}

function rejectForeignSourceJournal(ctx: InspectBinding) {
  const { configuredDatabase, configuredStore, workIdentity, threadId, workspaceId } = ctx;
  const key = [workspaceId, workIdentity.work_id, 1] as const;

  const row = configuredDatabase
    .query<{ payload: string; digest: string }, [string, string, number]>(
      'SELECT payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
    )
    .get(...key);

  assert.ok(row);
  const journal: unknown = JSON.parse(row.payload);
  assert.ok(isRecord(journal));

  const update = configuredDatabase.query(
    'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=?',
  );

  try {
    const mismatchedIdentity = /task source binding Host journal or Source scope integrity differs/;

    for (const [change, diagnostic] of [
      [{ workspace_id: 'another-workspace' }, mismatchedIdentity],
      [{ work_id: 'another-work' }, mismatchedIdentity],
      [{ attempt: 2 }, mismatchedIdentity],
      [{ run_id: 'another-run' }, /base session binding differs/],
    ] as const) {
      const foreign = { ...journal, ...change };
      update.run(canonicalJson(foreign), canonicalJsonDigest(foreign), ...key);
      expect(() => configuredStore.readCurrentTaskSourceBinding(workIdentity, threadId, 1)).toThrow(diagnostic);
    }
  } finally {
    update.run(row.payload, row.digest, ...key);
  }
}

function rejectMalformedInspectBinding(
  ctx: InspectBinding,
  renewFromBoundSource: ReturnType<typeof verifyInspectRenewal>,
) {
  const { configuredDatabase, configuredStore, sourceRequest, workspaceId, workIdentity } = ctx;

  const actionRow = configuredDatabase
    .query<ActionRow, [string, string]>(
      'SELECT operation_id,request_id,revision,payload,digest FROM agent_host_task_source_binding_action WHERE workspace_id=? AND operation_id=?',
    )
    .get(workspaceId, sourceRequest.operation_id);

  assert.ok(actionRow);
  const malformedActionValue: unknown = JSON.parse(actionRow.payload);

  if (!isRecord(malformedActionValue) || !isRecord(malformedActionValue.prepared_state_version))
    throw new Error('Task source action fixture has no prepared state version.');

  const malformedAction = {
    ...malformedActionValue,
    prepared_state_version: {
      ...malformedActionValue.prepared_state_version,
      digest: '0'.repeat(64),
    },
  };

  const malformedPayload = canonicalJson(malformedAction),
    malformedDigest = canonicalJsonDigest(malformedAction);

  configuredDatabase
    .query(
      'UPDATE agent_host_task_source_binding_action SET payload=?,digest=? WHERE workspace_id=? AND operation_id=?',
    )
    .run(malformedPayload, malformedDigest, workspaceId, sourceRequest.operation_id);
  expect(() => configuredStore.readCurrentTaskSourceBinding(workIdentity, ctx.threadId, 1)).toThrow(
    /action\/preparation/,
  );
  const beforeMalformedRenewal = configuredStore.readHostStateSnapshot(workIdentity);
  expect(() => renewFromBoundSource()).toThrow(/action\/preparation/);
  expect(configuredStore.readHostStateSnapshot(workIdentity)).toEqual(beforeMalformedRenewal);
  expect(() =>
    configuredStore.inspectTaskSourceBindingAction({
      request: sourceRequest,
      identity: workIdentity,
      verifyCurrent: () => ({
        source_authorization_sha256: ctx.authorizationReference.sha256,
        source_scope_digest: ctx.taskScope.digest,
      }),
    }),
  ).toThrow(/action\/preparation/);
  expect(() =>
    reportOn(configuredStore, {
      request: sourceRequest,
      identity: workIdentity,
      expectedActionStateVersion: { revision: actionRow.revision, digest: malformedDigest },
      report: ctx.sourceReport,
    }),
  ).toThrow(/action\/preparation/);
}

const inspectSource = async () => {
  const root = inspectFixtureRoot();
  const { hostRoot, databasePath } = root;
  let configuredDatabase: Database | undefined;
  let sessionLedger: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;
  let bodyFailure: { error: unknown } | undefined;
  let databaseClosesComplete = true;

  try {
    const seed = seedInspectWriter(writeInspectContracts(writeInspectSources(root)));
    configuredDatabase = openFixtureDatabase(hostRoot, databasePath, seed.workspaceId);
    const binding = await observeInspectBinding(prepareInspectBinding(seed, configuredDatabase));
    const renew = verifyInspectRenewal(binding);
    const packet = buildInspectPacket(binding);
    const result = inspectDeveloperResult(packet);
    sessionLedger = openConfiguredMastraSessionLedger(hostRoot);
    reportInspectWriter(issueInspectWriter(result, sessionLedger), renew);
    rejectForeignSourceJournal(binding);
    rejectMalformedInspectBinding(binding, renew);
  } catch (error) {
    bodyFailure = { error };
    throw error;
  } finally {
    const close = (operation: () => void) => (): undefined => {
      try {
        operation();
      } catch (error) {
        databaseClosesComplete = false;
        throw error;
      }
    };

    completeOwnedCleanup(
      [
        close(() => sessionLedger?.close()),
        close(() => {
          if (configuredDatabase) closeWorkspaceDatabaseWithAdmission(configuredDatabase);
        }),
        () => {
          if (bodyFailure !== undefined || !databaseClosesComplete) {
            console.warn(`Retained task-source fixture root after failed or uncertain case: ${hostRoot}`);

            return databaseClosesComplete ? undefined : 'indeterminate';
          }

          if (
            path.basename(hostRoot).startsWith('vida-task-source-real-host-') &&
            path.dirname(hostRoot) === tmpdir()
          ) {
            rmSync(hostRoot, { recursive: true, force: true });

            return 'removed';
          }
        },
      ],
      bodyFailure,
    );
  }
};

export { inspectSource };
