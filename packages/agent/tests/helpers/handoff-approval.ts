import { type LocalSourceWriteAuthorization } from '../../src/orchestration/local-source-authorization.ts';
import { validateImplementationScope } from '../../src/contracts/implementation-scope.ts';
import { validateAcceptanceManifestSchema } from '../../src/contracts/acceptance-manifest-schema.ts';
import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
} from '../../src/config/runtime-config.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import { type WorkIdentity } from '../../src/host-state.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import {
  snapshotDeclaredSources,
  snapshotRuntimePackageSources,
} from '../../src/orchestration/scoped-source-snapshot.ts';
import { withInitialSourceCleanup } from './initial-source-work-fixture.ts';
import { requireHostState, workAndLedger } from './task-source-host-fixture.ts';
import {
  buildSessionBridgeRequest,
  sessionBridgeRunId,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../../src/orchestration/configured-context.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import { writeControlledRuntimeInitializationReceipt } from './controlled-runtime-initialization-fixture.ts';
import { configuredFactoryFixture, sessionResources, requiredValue, mastraLedgers } from './handoff-fixture.ts';

async function freshMultiProjectApprovalSetup(kind: 'source' | 'tasksource') {
  const repositoryRoot = await configuredFactoryFixture(`multi-project-${kind}-refusal-`);
  sessionResources.retainScratch = true;
  const packageRoot = path.resolve(import.meta.dir, '../..');
  writeFileSync(
    path.join(repositoryRoot, 'agent-runtime.config.v1.yaml'),
    readFileSync(path.resolve(packageRoot, '../..', 'agent-runtime.config.v1.yaml')),
  );
  const config = loadRuntimeConfig(repositoryRoot);
  await rm(path.join(repositoryRoot, '.agent', 'runtime-initialization.v1.json'), { force: true });
  writeControlledRuntimeInitializationReceipt(repositoryRoot, config);
  const projectIds = ['agent', 'codex'];
  const projectContext = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, projectIds);
  const workflowId = 'task_execution' as const;
  const workflow = config.workflows[workflowId];

  if (!workflow) throw new Error('Configured task workflow is unavailable');

  const sourceStage = workflow.stages.find((stage) =>
    stage.assignments.some(
      (assignment) => config.agents.profiles[assignment.profile]?.mutation_scope === 'repository_source',
    ),
  );

  const assignmentIndex = sourceStage?.assignments.findIndex(
    (assignment) => config.agents.profiles[assignment.profile]?.mutation_scope === 'repository_source',
  );

  if (!sourceStage || assignmentIndex === undefined || assignmentIndex < 0)
    throw new Error('Configured task workflow has no Source-writing assignment');
  const sourceAssignment = sourceStage.assignments[assignmentIndex];

  if (!sourceAssignment) throw new Error('Configured task Source assignment is unavailable');
  const riskFlags = [...new Set([...(sourceStage.risk_flags ?? []), ...(sourceAssignment.risk_flags ?? [])])];
  const selectedProject = config.teams['default-development']?.allowed_projects.find((id) => projectIds.includes(id));

  if (!selectedProject) throw new Error('Configured development team has no project in the fresh project set');

  const workId = `multi-project-${kind}-` + randomUUID();
  const nativeSessionHandle = 'fixture-multi-project-session-' + randomUUID();
  const selectedRoot = config.projects.find((project) => project.project_id === selectedProject)?.project_root;

  if (!selectedRoot) throw new Error('Fresh configured project has no Source root');
  const implementationPaths = [path.posix.join(selectedRoot, 'src/task.ts')];
  const sourcePath = requiredValue(implementationPaths[0], 'Fresh project Source path');
  await mkdir(path.dirname(path.join(repositoryRoot, sourcePath)), { recursive: true });
  writeFileSync(path.join(repositoryRoot, sourcePath), 'fresh temporary project source\n');
  const sourceScope = snapshotDeclaredSources(requireSafeRepositoryAccess(repositoryRoot), implementationPaths);

  const scopePath = `.agent/work/${workId}/scope.json`;
  await mkdir(path.dirname(path.join(repositoryRoot, scopePath)), { recursive: true });

  return {
    kind,
    scopePath,
    repositoryRoot,
    config,
    projectIds,
    projectContext,
    workflowId,
    sourceStage,
    assignmentIndex,
    riskFlags,
    selectedProject,
    workId,
    nativeSessionHandle,
    implementationPaths,
    sourceScope,
  };
}

// Only TaskSource starts with a journal. Keep journal sync and Host CAS synchronous.
function admitFreshApproval(setup: Awaited<ReturnType<typeof freshMultiProjectApprovalSetup>>) {
  const {
    repositoryRoot,
    config,
    projectIds,
    projectContext,
    workflowId,
    sourceStage,
    assignmentIndex,
    riskFlags,
    selectedProject,
    workId,
    nativeSessionHandle,
    implementationPaths,
    sourceScope,
    kind,
    scopePath,
  } = setup;

  const taskSource = kind === 'tasksource';
  const acceptanceId = taskSource ? 'AC-MULTI-PROJECT-TASKSOURCE' : 'AC-MULTI-PROJECT-SOURCE';
  const requirement = taskSource ? 'SR-MULTI-PROJECT-TASKSOURCE' : 'SR-MULTI-PROJECT-SOURCE';
  const acceptancePath = `.agent/work/${workId}/acceptance.json`;
  const authorizationPath = `.agent/work/${workId}/source-authorization.json`;

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: `scope-${workId}`,
    work_id: workId,
    source_revision: sourceScope.digest,
    ac_ids: [acceptanceId],
    allowed_paths: implementationPaths,
    implementation_paths: implementationPaths,
    documentation_paths: [],
    changed_symbols: [],
    non_goals: taskSource
      ? ['No TaskSource command is issued by this refusal case']
      : ['No writer is dispatched by this refusal case'],
    acceptance_trace: [acceptanceId],
    behavior_trace: [requirement],
    test_trace: ['persistent-session-handoff.test.ts'],
    diagnostic_trace: taskSource
      ? ['fresh multi-project TaskSource refusal fixture']
      : ['fresh multi-project refusal fixture'],
    attribution: { thread_id: nativeSessionHandle, pointer: 'fixture:multi-project-' + kind + '-refusal' },
    owner: 'fixture',
    created_at: new Date().toISOString(),
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: `acceptance-${workId}`,
    version: 1,
    ac_ids: scope.ac_ids,
    source: implementationPaths[0],
    scope: scope.scope_id,
    source_revision: sourceScope.digest,
    contracts: [
      {
        id: scope.ac_ids[0],
        definition: taskSource
          ? 'Configured TaskSource policy refuses a fresh multi-project request before mutation.'
          : 'A fresh multi-project Source request is refused before any write or dispatch.',
        sr: requirement,
        evidence: taskSource
          ? ['Configured TaskSource policy resolver']
          : ['Configured local Source approval resolver'],
      },
    ],
  };

  const configDigest = runtimeConfigDigest(config);

  const authorization: LocalSourceWriteAuthorization = {
    schema: 'LocalSourceWriteAuthorization/v1',
    action: 'source.write',
    user_instruction_ref: `fixture:${workId}:source-authorization`,
    work_id: workId,
    attempt: 1,
    scope_digest: sourceScope.digest,
    config_digest: configDigest,
    workflow_id: workflowId,
    stage_ids: [sourceStage.id],
    implementation_paths: implementationPaths,
    native_session_handle: nativeSessionHandle,
  };

  const scopeBytes = Buffer.from(JSON.stringify(scope) + '\n');
  const acceptanceBytes = Buffer.from(JSON.stringify(acceptance) + '\n');
  const authorizationBytes = Buffer.from(JSON.stringify(authorization) + '\n');
  expect(validateImplementationScope(scope)).toBe(true);
  expect(validateAcceptanceManifestSchema(acceptance)).toBe(true);
  writeFileSync(path.join(repositoryRoot, scopePath), scopeBytes);
  writeFileSync(path.join(repositoryRoot, acceptancePath), acceptanceBytes);
  writeFileSync(path.join(repositoryRoot, authorizationPath), authorizationBytes);

  const item = {
    schema: 'WorkItem/v1',
    id: workId,
    canonical_kind: 'task',
    intent: 'task_execution',
    project_id: selectedProject,
    title: taskSource
      ? 'Exercise configured multi-project TaskSource refusal'
      : 'Exercise the configured multi-project Source refusal',
    description: taskSource
      ? 'Use a fresh trusted Host Work and stop at native TaskSource policy preflight.'
      : 'Use a fresh trusted Host Work and stop at native Source preflight.',
    risk_flags: riskFlags,
    labels: [],
    provider: 'local',
    provider_type: 'Task',
  };

  const identity: WorkIdentity = {
    repository_id: config.repository.repository_id,
    project_ids: projectIds,
    integrations_digest: projectContext.integrations_digest,
    work_id: workId,
  };

  const runtimeSnapshot = snapshotRuntimePackageSources(
    runtimePackageAccess(),
    config.runtime.bundle,
    runtimePackageCodePaths(config.runtime.bundle),
  );

  const schemaEntry = runtimeSnapshot.entries.find(
    (entry) => entry.path === config.runtime.bundle + '/schemas/agent-runtime-config.v1.schema.json',
  );

  if (!schemaEntry?.exists) throw new Error('Fresh multi-project runtime schema snapshot is unavailable');
  const databaseLedger = openConfiguredMastraSessionLedger(repositoryRoot);
  mastraLedgers.push(databaseLedger);
  const store = databaseLedger.hostState;

  const seed = workAndLedger(
    new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    identity,
    configDigest,
    store.workspaceId,
    [],
    sourceScope,
  );

  const context = { work_id: workId, attempt: 1, scope_digest: sourceScope.digest };
  const runId = sessionBridgeRunId(store.workspaceId, context, workflowId);

  const syncTaskSourceJournal = () => {
    const selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'task',
      intent: workflowId,
      project: selectedProject,
      risk_flags: riskFlags,
      labels: [],
    };

    const compiled = compileDevelopmentWorkflow(config, selection.team, workflowId, riskFlags);
    const waveIndex = compiled.waves.findIndex((wave) => wave.some((stage) => stage.id === sourceStage.id));

    if (waveIndex < 0) throw new Error('Configured Source stage has no workflow wave');

    const action = sessionActionsForWave(config, selection, context, workflowId, waveIndex, []).find(
      (entry) => entry.stage_id === sourceStage.id && entry.assignment_index === assignmentIndex,
    );

    if (!action) throw new Error('Configured Source assignment has no real session action');

    const bridgeRequest = buildSessionBridgeRequest({
      runId,
      workflowId,
      configDigest,
      context,
      waveIndex,
      action,
      configuredContext: configuredContextForStage(repositoryRoot, config, workflowId, sourceStage.id, context),
      priorResults: [],
    });

    const initialJournal = databaseLedger.sync(workId, 1, runId, sourceStage.id, [bridgeRequest], sourceScope);
    expect(initialJournal.state.items).toHaveLength(1);
    expect(initialJournal.state.items[0]).toMatchObject({ issue_id: null, observation: null });
    expect(initialJournal.state.items[0]?.request).toEqual(bridgeRequest);
    expect(initialJournal.state.run_id).toBe(runId);
    expect(initialJournal.state.source_scope).toEqual(sourceScope);
    expect(initialJournal.state.completed).toEqual([]);

    return initialJournal;
  };

  const initialJournal = taskSource ? syncTaskSourceJournal() : undefined;

  const scopeSha256 = createHash('sha256').update(scopeBytes).digest('hex');
  const acceptanceSha256 = createHash('sha256').update(acceptanceBytes).digest('hex');
  const authorizationSha256 = createHash('sha256').update(authorizationBytes).digest('hex');

  const commonReference = {
    schema: 'LifecycleArtifactReference/v1' as const,
    source_revision: sourceScope.digest,
    scope_id: scope.scope_id,
    ac_ids: scope.ac_ids,
    generation: null,
    implementation_fingerprint: null,
    delivery_cycle_id: null,
    disposition: 'current' as const,
  };

  const nextWork = {
    ...seed.work,
    binding: {
      ...seed.work.binding,
      repository_id: identity.repository_id,
      project_ids: [...projectIds],
      integrations_digest: identity.integrations_digest,
      team_id: 'default-development',
      workflow_id: workflowId,
      provider_work_item_id: workId,
      lifecycle_work_id: workId,
      work_item_digest: canonicalJsonDigest(item),
      work_source_revision: sourceScope.digest,
      scope_id: scope.scope_id,
      scope_contract_digest: scopeSha256,
      acceptance_manifest_digest: acceptanceSha256,
      ac_ids: [...scope.ac_ids],
      implementation_paths: [...implementationPaths],
      allowed_resources: implementationPaths.map((sourcePath) => `file:${sourcePath}`),
      config_digest: configDigest,
      runtime_source_revision: runtimeSnapshot.digest,
      runtime_code_digest: runtimeSnapshot.digest,
      schema_digest: schemaEntry.sha256,
    },
    contracts: {
      scope: { schema: 'ImplementationScope/v1' as const, path: scopePath, sha256: scopeSha256 },
      acceptance: { schema: 'AcceptanceManifest/v1' as const, path: acceptancePath, sha256: acceptanceSha256 },
      decisions: [],
    },
    lease: { ...seed.work.lease!, thread_id: nativeSessionHandle },
    execution: {
      ...seed.work.execution,
      run_id: runId,
      input_digest: canonicalJsonDigest({
        item,
        scope: scopeSha256,
        acceptance: acceptanceSha256,
        source: sourceScope.digest,
      }),
      assignment_attempts: [],
    },
    lifecycle: {
      ...seed.work.lifecycle,
      source_revision: sourceScope.digest,
      config_binding: {
        config_digest: configDigest,
        schema_digest: schemaEntry.sha256,
        runtime_code_digest: runtimeSnapshot.digest,
      },
      scope: {
        scope_id: scope.scope_id,
        allowed_paths: [...implementationPaths],
        fingerprint_paths: [...implementationPaths],
        implementation_paths: [...implementationPaths],
        documentation_paths: [],
      },
      references: [
        {
          ...commonReference,
          kind: 'implementation_scope' as const,
          artifact_schema: 'ImplementationScope/v1',
          record_id: scope.scope_id,
          path: scopePath,
          sha256: scopeSha256,
          principal: null,
          decision: null,
        },
        {
          ...commonReference,
          kind: 'acceptance_manifest' as const,
          artifact_schema: 'AcceptanceManifest/v1',
          record_id: acceptance.id,
          path: acceptancePath,
          sha256: acceptanceSha256,
          principal: null,
          decision: null,
        },
        {
          ...commonReference,
          kind: 'execution_approval' as const,
          artifact_schema: 'LocalSourceWriteAuthorization/v1',
          record_id: authorization.user_instruction_ref,
          path: authorizationPath,
          sha256: authorizationSha256,
          principal: 'local-session:' + canonicalJsonDigest(nativeSessionHandle),
          decision: 'approved' as const,
        },
      ],
    },
  };

  const nextLedger = {
    ...seed.ledger,
    tickets: seed.ledger.tickets.map((ticket) => ({
      ...ticket,
      repository_id: identity.repository_id,
      project_ids: [...projectIds],
      integrations_digest: identity.integrations_digest,
      thread_id: nativeSessionHandle,
      source_revision: sourceScope.digest,
      contour_keys: [
        ...new Set([
          ...config.integrations.providers
            .filter((provider) => projectIds.includes(provider.project_id))
            .flatMap((provider) => [
              `tenant:${provider.tenant_id}`,
              `project:${provider.tenant_id}/${provider.project_id}`,
            ]),
          ...implementationPaths.map((sourcePath) => `file:${sourcePath}`),
        ]),
      ].sort(),
      exclusive_resources: implementationPaths.map((sourcePath) => `file:${sourcePath}`),
      active_resources: implementationPaths.map((sourcePath) => `file:${sourcePath}`),
    })),
    claims: seed.ledger.claims.map((claim) => ({
      ...claim,
      thread_id: nativeSessionHandle,
      resources: implementationPaths.map((sourcePath) => `file:${sourcePath}`),
    })),
  };

  const admitted = store.compareAndSwapHostState({
    expectedWork: null,
    expectedLedger: null,
    nextWork,
    nextLedger,
  });

  requireHostState(admitted);

  const checkAuthorizationFiles = () => {
    expect(readFileSync(path.join(repositoryRoot, authorizationPath))).toEqual(authorizationBytes);
    expect(readFileSync(path.join(repositoryRoot, scopePath))).toEqual(scopeBytes);
    expect(readFileSync(path.join(repositoryRoot, acceptancePath))).toEqual(acceptanceBytes);
  };

  const closeLedger = () =>
    withInitialSourceCleanup(
      () => undefined,
      () => {
        databaseLedger.close();
        const ledgerIndex = mastraLedgers.indexOf(databaseLedger);

        if (ledgerIndex >= 0) mastraLedgers.splice(ledgerIndex, 1);
      },
      taskSource ? 'Fresh multi-project TaskSource ledger cleanup' : 'Fresh multi-project Source ledger cleanup',
    );

  return {
    item,
    identity,
    configDigest,
    authorizationPath,
    authorization,
    authorizationSha256,
    databaseLedger,
    store,
    admitted,
    runId,
    initialJournal,
    checkAuthorizationFiles,
    closeLedger,
  };
}

export { freshMultiProjectApprovalSetup, admitFreshApproval };
