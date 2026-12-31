import { writeFixtureLedger } from './ledger-rollover-fixture.ts';
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import {
  HostStateStore,
  type HostStateSnapshot,
  type StateVersion,
  type WorkIdentity,
  type WorkState,
} from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  runtimePackageAccess,
  readRuntimePackageResourceBytes,
  runtimePackageCodePaths,
  type WorkItemSelection,
} from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import {
  snapshotDeclaredSources,
  snapshotRuntimePackageSources,
  type ScopedSourceSnapshot,
} from '../../src/orchestration/scoped-source-snapshot.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import type { LocalWorkAdmissionInput } from '../../src/orchestration/local-work-admission.ts';
import { sessionActionsForWave, type SessionAgentAction } from '../../src/orchestration/session-handoff.ts';
import {
  openConfiguredMastraSessionLedger,
  sessionHandoffDatabasePath,
  type MastraLedgerItem,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  buildSessionBridgeRequest,
  type SessionBridgeObservation,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../../src/orchestration/configured-context.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.ts';
import { packageRoot, makeWorkAndLedger, openFixtureDatabase } from './binding-case-state.ts';

function makeConfiguredFixtureRoot() {
  const repositoryRoot = mkdtempSync(path.join(tmpdir(), 'vida-task-source-real-host-')),
    runtimeRoot = path.join(repositoryRoot, 'runtime');

  mkdirSync(runtimeRoot, { recursive: true });
  // Package resources resolve through the executing package, not this consumer root.
  mkdirSync(path.join(repositoryRoot, 'docs', 'agent-instructions'), { recursive: true });
  writeFileSync(path.join(repositoryRoot, 'AGENTS.md'), '# Isolated Host fixture\n');
  writeFileSync(path.join(repositoryRoot, 'AGENT.sidecar.md'), '# Isolated project fixture\n');
  const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';
  writeFileSync(
    path.join(repositoryRoot, policyPath),
    JSON.stringify({
      schema: 'DocumentationPolicy/v1',
      policy_id: 'task-source-fixture',
      project_id: 'agent',
      source_path: policyPath,
      owner: 'task-source-test',
      required: false,
      canonical_roots: ['docs'],
      map_paths: ['AGENT.sidecar.md'],
      excluded_roots: [],
      changelog_required: false,
      changelog_path: null,
      relations: ['documents'],
      updated_at: '2026-10-07T00:00:00.000Z',
    }),
  );

  const configText = readFileSync(path.join(packageRoot, 'templates', 'agent-runtime.config.template.v1.yaml'), 'utf8')
    .replaceAll('{{BUNDLE}}', 'runtime')
    .replaceAll('{{REPOSITORY}}', 'task-source-fixture')
    .replaceAll('{{REPOSITORY_PREFIX}}', 'TASKSOURCEFIXTURE')
    .replaceAll('{{PROJECT}}', 'agent')
    .replaceAll('{{PRODUCT_PREFIX}}', 'AGENT');

  writeFileSync(path.join(repositoryRoot, 'agent-runtime.config.v1.yaml'), configText);

  const config = loadRuntimeConfig(repositoryRoot),
    configuredProject = config.projects[0];

  assert.ok(configuredProject);

  const project = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [
    configuredProject.project_id,
  ]);

  const workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot),
    initializationSchema = readRuntimePackageResourceBytes(
      runtimePackageAccess(),
      'schemas/runtime-initialization.v1.schema.json',
      'TaskSource configured fixture initialization schema',
    );

  mkdirSync(path.join(repositoryRoot, '.agent'), { recursive: true });
  writeFileSync(
    path.join(repositoryRoot, '.agent', 'runtime-initialization.v1.json'),
    canonicalJson({
      schema: 'RuntimeInitialization/v1',
      version: 1,
      repository_id: config.repository.repository_id,
      project_ids: [...project.project_ids],
      integrations_digest: canonicalJsonDigest(config.integrations),
      workspace_id: workspaceId,
      workspace_binding_status: 'pending',
      bundle: config.runtime.bundle,
      config_digest: runtimeConfigDigest(config),
      schema_sha256: createHash('sha256').update(initializationSchema).digest('hex'),
      templates: fixtureInitializationTemplates(repositoryRoot, packageRoot),
      created_at: new Date().toISOString(),
    }),
  );

  return { repositoryRoot, config, project };
}

interface PrewriterFixtureOptions {
  lifecycleRisk?: string;
  packetRiskFlags?: string[];
  includeSourceAuthorization?: boolean;
}

function makePrewriterHostFixture({
  lifecycleRisk = 'high',
  packetRiskFlags = ['high'],
  includeSourceAuthorization = false,
}: PrewriterFixtureOptions = {}) {
  const fixture = makeConfiguredFixtureRoot(),
    { repositoryRoot, config, project } = fixture,
    workId = 'source-plan-report-' + createHash('sha256').update(String(Math.random())).digest('hex').slice(0, 12),
    threadId = 'source-plan-thread-' + workId,
    workflowId = 'task_execution',
    workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot),
    projectId = project.project_ids.at(0);

  assert.ok(projectId);
  const teamId = Object.keys(config.teams).find((id) => config.teams[id]?.enabled);
  assert.ok(teamId);
  const workflow = config.workflows[workflowId];
  assert.ok(workflow);

  const workIdentity: WorkIdentity = {
      repository_id: project.repository_id,
      project_ids: [...project.project_ids],
      integrations_digest: project.integrations_digest,
      work_id: workId,
    },
    taskSourcePath = path.join(repositoryRoot, 'src', 'task.ts'),
    scopePath = '.agent/scope.json',
    acceptancePath = '.agent/acceptance.json',
    sessionDatabasePath = sessionHandoffDatabasePath(repositoryRoot, config);

  let configuredDatabase!: Database;
  let ledger!: ReturnType<typeof openConfiguredMastraSessionLedger>;
  mkdirSync(path.dirname(taskSourcePath), { recursive: true });
  mkdirSync(path.dirname(sessionDatabasePath), { recursive: true });
  mkdirSync(path.join(repositoryRoot, '.agent'), { recursive: true });
  mkdirSync(path.join(repositoryRoot, '.git'), { recursive: true });
  writeFileSync(taskSourcePath, 'Current source for readonly planning.\n');
  const taskScope = snapshotDeclaredSources(requireSafeRepositoryAccess(repositoryRoot), ['src/task.ts']);

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: 'scope-' + workId,
    work_id: workId,
    source_revision: taskScope.digest,
    ac_ids: ['AC-1'],
    allowed_paths: ['src/task.ts'],
    implementation_paths: ['src/task.ts'],
    documentation_paths: [],
    changed_symbols: [],
    non_goals: [],
    acceptance_trace: ['AC-1'],
    behavior_trace: ['Read current source and plan the scoped change.'],
    test_trace: ['Report a current read-only plan.'],
    diagnostic_trace: ['Keep source evidence bound to the current scope.'],
    attribution: { thread_id: threadId, pointer: 'local:source-plan-report' },
    owner: 'source-plan-report-test',
    created_at: '2026-10-07T00:00:00.000Z',
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: 'acceptance-' + workId,
    version: 1,
    ac_ids: ['AC-1'],
    source: 'local:source-plan-report',
    scope: scope.scope_id,
    source_revision: taskScope.digest,
    contracts: [
      {
        id: 'AC-1',
        definition: 'The planner report is bound to current scope and verification.',
        sr: 'The current admitted Source plan and security policy use the exact scope.',
        evidence: ['Focused Host preparation regression.'],
      },
    ],
  };

  const scopeBytes = Buffer.from(canonicalJson(scope)),
    acceptanceBytes = Buffer.from(canonicalJson(acceptance));

  writeFileSync(path.join(repositoryRoot, scopePath), scopeBytes);
  writeFileSync(path.join(repositoryRoot, acceptancePath), acceptanceBytes);

  const seed = makeWorkAndLedger(workIdentity, workspaceId, taskScope),
    work = seed.nextWork,
    workItem = {
      schema: 'WorkItem/v1',
      id: workId,
      provider: 'local',
      provider_type: 'Task',
      canonical_kind: 'task',
      intent: workflowId,
      project_id: projectId,
      title: 'Plan the current Source change',
      description: 'Read and plan the current scoped Source change.',
      risk_flags: packetRiskFlags,
      labels: [],
    } satisfies LocalWorkAdmissionInput['workItem'];

  work.lease.thread_id = threadId;

  const seedTicket = seed.nextLedger.tickets[0],
    seedClaim = seed.nextLedger.claims[0];

  assert.ok(seedTicket && seedClaim);
  seedTicket.thread_id = threadId;
  seedClaim.thread_id = threadId;
  Object.assign(work.binding, {
    team_id: teamId,
    workflow_id: workflowId,
    provider_work_item_id: workId,
    work_item_digest: canonicalJsonDigest(workItem),
    scope_id: scope.scope_id,
    scope_contract_digest: createHash('sha256').update(scopeBytes).digest('hex'),
    acceptance_manifest_digest: createHash('sha256').update(acceptanceBytes).digest('hex'),
    ac_ids: ['AC-1'],
    implementation_paths: ['src/task.ts'],
    allowed_resources: ['file:src/task.ts'],
    config_digest: runtimeConfigDigest(config),
  });

  const runtimeCodePaths = runtimePackageCodePaths(config.runtime.bundle),
    runtimeCodeDigest = snapshotRuntimePackageSources(
      runtimePackageAccess(),
      config.runtime.bundle,
      runtimeCodePaths,
    ).digest;

  work.binding.runtime_code_digest = runtimeCodeDigest;
  Object.assign(work.contracts.scope, {
    schema: scope.schema,
    path: scopePath,
    sha256: work.binding.scope_contract_digest,
  });
  Object.assign(work.contracts.acceptance, {
    schema: acceptance.schema,
    path: acceptancePath,
    sha256: work.binding.acceptance_manifest_digest,
  });
  work.execution.run_id = 'run-' + workId;
  Object.assign(work.lifecycle, {
    phase: 'INTAKE',
    risk: lifecycleRisk,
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
  });
  work.lifecycle.references = [
    {
      schema: 'LifecycleArtifactReference/v1',
      kind: 'acceptance_manifest',
      artifact_schema: acceptance.schema,
      record_id: acceptance.id,
      path: acceptancePath,
      sha256: work.binding.acceptance_manifest_digest,
      source_revision: taskScope.digest,
      scope_id: scope.scope_id,
      ac_ids: ['AC-1'],
      generation: null,
      implementation_fingerprint: null,
      delivery_cycle_id: null,
      principal: null,
      decision: null,
      disposition: 'current',
    },
    {
      schema: 'LifecycleArtifactReference/v1',
      kind: 'implementation_scope',
      artifact_schema: scope.schema,
      record_id: scope.scope_id,
      path: scopePath,
      sha256: work.binding.scope_contract_digest,
      source_revision: taskScope.digest,
      scope_id: scope.scope_id,
      ac_ids: ['AC-1'],
      generation: null,
      implementation_fingerprint: null,
      delivery_cycle_id: null,
      principal: null,
      decision: null,
      disposition: 'current',
    },
  ];

  if (includeSourceAuthorization) {
    const writerStage = workflow.stages.find(
      (candidate) =>
        candidate.kind === 'develop' &&
        candidate.assignments.some(
          (assignment) => config.agents.profiles[assignment.profile]?.mutation_scope === 'repository_source',
        ),
    );

    assert.ok(writerStage);

    const authorization = {
        schema: 'LocalSourceWriteAuthorization/v1',
        action: 'source.write',
        user_instruction_ref: 'fixture-source-authorization-' + workId,
        work_id: workId,
        attempt: 1,
        scope_digest: taskScope.digest,
        config_digest: work.binding.config_digest,
        workflow_id: workflowId,
        stage_ids: [writerStage.id],
        implementation_paths: ['src/task.ts'],
        native_session_handle: threadId,
      },
      authorizationPath = `.agent/work/${workId}/local-source-write-authorization.v1.json`,
      authorizationBytes = Buffer.from(canonicalJson(authorization));

    mkdirSync(path.dirname(path.join(repositoryRoot, authorizationPath)), { recursive: true });
    writeFileSync(path.join(repositoryRoot, authorizationPath), authorizationBytes);
    work.lifecycle.references.push({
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
    });
  }

  const intakePath = `.agent/work/${workId}/local-session-intake.v1.json`,
    intakeBytes = Buffer.from(
      canonicalJson({
        schema: 'VidaLocalSessionIntake/v1',
        work_item: workItem,
        runtime_code_paths: runtimeCodePaths,
        native_session_handle: threadId,
      }),
    );

  mkdirSync(path.dirname(path.join(repositoryRoot, intakePath)), { recursive: true });
  writeFileSync(path.join(repositoryRoot, intakePath), intakeBytes);
  work.artifacts = [
    {
      artifact_id: 'local-session-intake',
      schema: 'VidaLocalSessionIntake/v1',
      path: intakePath,
      sha256: createHash('sha256').update(intakeBytes).digest('hex'),
      stage_id: 'intake',
      source_revision: taskScope.digest,
      scope_id: scope.scope_id,
      ac_ids: ['AC-1'],
    },
  ];
  seedTicket.contour_keys = ['tenant:local', 'project:local/' + projectId, 'file:src/task.ts'];
  configuredDatabase = openFixtureDatabase(repositoryRoot, sessionDatabasePath, workspaceId);
  assert.ok(configuredDatabase);

  const store = new HostStateStore(
    configuredDatabase,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    repositoryRoot,
  );

  store.compareAndSwapHostState({
    expectedWork: null,
    expectedLedger: null,
    nextWork: work,
    nextLedger: seed.nextLedger,
  });
  const context = { work_id: workId, attempt: 1, scope_digest: taskScope.digest };
  let stage: (typeof config.workflows)[string]['stages'][number] | undefined;
  let actions: readonly SessionAgentAction[] | undefined;
  let waveIndex = 0;

  for (; waveIndex < 12 && !actions; waveIndex++) {
    const candidate = sessionActionsForWave(
      config,
      { team: teamId, kind: 'task', intent: workflowId, project: projectId, risk_flags: packetRiskFlags, labels: [] },
      context,
      workflowId,
      waveIndex,
      [],
    );

    const prewriter = candidate.filter((action) => action.stage_id === 'review_source_prewrite');

    if (prewriter.length > 0) {
      stage = workflow.stages.find((item) => item.id === 'review_source_prewrite');
      actions = prewriter;
    }
  }

  assert.ok(stage && actions && waveIndex !== 12, 'Configured Source prewriter wave was not found.');

  const selection = {
    team: teamId,
    kind: 'task',
    intent: workflowId,
    project: projectId,
    risk_flags: packetRiskFlags,
    labels: [],
  } satisfies WorkItemSelection;

  let synthesisAction: SessionAgentAction | undefined;

  for (let synthWave = 0; synthWave < 12 && !synthesisAction; synthWave++)
    synthesisAction = sessionActionsForWave(config, selection, context, workflowId, synthWave, []).find(
      (action) => action.stage_id === 'synthesize_task',
    );

  if (!synthesisAction) throw new Error('Configured task synthesis wave was not found.');

  const requests = actions.map((action) =>
      buildSessionBridgeRequest({
        runId: work.execution.run_id,
        workflowId,
        configDigest: runtimeConfigDigest(config),
        context,
        waveIndex: action.wave_index,
        action,
        configuredContext: configuredContextForStage(repositoryRoot, config, workflowId, action.stage_id, context),
        priorResults: [],
      }),
    ),
    synthesisSummary = 'The admitted packet retains the exact task intent and current scope.',
    synthesisRequest = buildSessionBridgeRequest({
      runId: work.execution.run_id,
      workflowId,
      configDigest: runtimeConfigDigest(config),
      context,
      waveIndex: synthesisAction.wave_index,
      action: synthesisAction,
      configuredContext: configuredContextForStage(
        repositoryRoot,
        config,
        workflowId,
        synthesisAction.stage_id,
        context,
      ),
      priorResults: [],
    }),
    synthesisIssueId = 'e04b9a12-6c3f-4e52-a18d-79c1f3b62480',
    initialJournal = {
      schema: 'MastraSessionLedger/v1',
      workspace_id: workspaceId,
      work_id: workId,
      attempt: 1,
      run_id: work.execution.run_id,
      step_id: stage.id,
      source_scope: taskScope,
      items: requests.map((request) => ({ request, issue_id: null, observation: null })),
      completed: [
        {
          step_id: synthesisAction.stage_id,
          items: [
            {
              request: synthesisRequest,
              issue_id: synthesisIssueId,
              observation: {
                schema: 'VidaSessionObservation/v1',
                action_id: synthesisRequest.action_id,
                issue_id: synthesisIssueId,
                agent_id: 'fixture:research-synthesizer',
                tool_call_ref: 'fixture:task-synthesis',
                status: 'reported_complete',
                summary: synthesisSummary,
                output_digest: canonicalJsonDigest(synthesisSummary),
                evidence_refs: [],
              },
            },
          ],
        },
      ],
    } satisfies MastraSessionLedgerState;

  configuredDatabase.exec(
    'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT NOT NULL,work_id TEXT NOT NULL,attempt INTEGER NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  configuredDatabase
    .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
    .run(workspaceId, workId, 1, 1, canonicalJson(initialJournal), canonicalJsonDigest(initialJournal));
  ledger = openConfiguredMastraSessionLedger(repositoryRoot);
  assert.ok(ledger);

  return {
    ...fixture,
    workId,
    threadId,
    workflowId,
    workIdentity,
    taskScope,
    actions,
    ledger,
    store,
    database: configuredDatabase,
    close({ retainRoot = false, deadline }: { readonly retainRoot?: boolean; readonly deadline?: number } = {}) {
      try {
        ledger.close();
        closeWorkspaceDatabaseWithAdmission(configuredDatabase);

        if (retainRoot || (deadline !== undefined && performance.now() >= deadline))
          console.warn(`Retained task-source fixture root after incomplete case: ${repositoryRoot}`);
        else rmSync(repositoryRoot, { recursive: true, force: true });
      } catch (error) {
        console.error(`Task-source fixture cleanup failed; root retained or uncertain: ${repositoryRoot}`, error);
        throw error;
      }
    },
  };
}

function preparationRecord(
  fixture: ReturnType<typeof makePrewriterHostFixture>,
  action: SessionAgentAction,
  kind: 'source_plan' | 'implementation_policy',
  status: 'pass' | 'gap' = 'pass',
) {
  const observerId = 'fixture:' + action.role,
    mechanics =
      kind === 'source_plan'
        ? [
            {
              mechanic: 'scope_acceptance_trace',
              actual: 'Current scope and AC-1 trace to the acceptance manifest.',
              evidence_ref: 'source-plan.md',
            },
            {
              mechanic: 'verification_rollback',
              actual: 'The focused check and source restoration are identified.',
              evidence_ref: 'source-plan.md',
            },
          ]
        : [
            {
              mechanic: 'root_cause_owner',
              actual: 'The likely cause and owning component are recorded.',
              evidence_ref: 'security-review.md',
            },
            {
              mechanic: 'affected_callers',
              actual: 'Affected callers are listed.',
              evidence_ref: 'security-review.md',
            },
            {
              mechanic: 'existing_primitives',
              actual: 'Existing primitives are checked before changes.',
              evidence_ref: 'security-review.md',
            },
            {
              mechanic: 'prewriter_security_gate',
              actual: 'The proposed change is bounded to the current scope.',
              evidence_ref: 'security-review.md',
            },
          ];

  return {
    schema: 'LifecyclePreparationObservation/v1',
    record_id: 'report-' + action.action_id,
    kind,
    work_id: fixture.workId,
    attempt: 1,
    source_revision: fixture.taskScope.digest,
    scope_id: 'scope-' + fixture.workId,
    config_digest: runtimeConfigDigest(fixture.config),
    ac_ids: ['AC-1'],
    observed_at: '2026-10-07T00:00:00.000Z',
    observer_id: observerId,
    status,
    evidence_refs: [kind === 'source_plan' ? 'source-plan.md' : 'security-review.md'],
    observations:
      status === 'pass'
        ? mechanics
        : [
            {
              mechanic: kind === 'source_plan' ? 'scope_acceptance_trace' : 'root_cause_owner',
              actual: 'The available evidence identifies the remaining gap for this prerequisite.',
              evidence_ref: kind === 'source_plan' ? 'source-plan.md' : 'security-review.md',
            },
          ],
    gaps: status === 'pass' ? [] : ['The plan does not establish a safe verification and rollback path.'],
  };
}

function acceptedPreparationObservation(
  action: SessionAgentAction,
  record: ReturnType<typeof preparationRecord>,
  issueId: string,
): SessionBridgeObservation {
  const summary = canonicalJson(record),
    evidenceRefs = record.evidence_refs;

  return {
    schema: 'VidaSessionObservation/v1',
    action_id: action.action_id,
    issue_id: issueId,
    agent_id: record.observer_id,
    tool_call_ref: 'tool:' + action.action_id,
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: evidenceRefs,
  };
}

function fixtureActionForRole(fixture: ReturnType<typeof makePrewriterHostFixture>, role: string): SessionAgentAction {
  const action = fixture.actions.find((candidate) => candidate.role === role);
  assert.ok(action, `Configured action for ${role} was not found.`);

  return action;
}

function hostWork(snapshot: HostStateSnapshot): WorkState {
  assert.ok(snapshot.work);

  return snapshot.work;
}

function requiredJournalVersion(journalSnapshot: ReturnType<HostStateStore['readWorkSessionJournal']>): StateVersion {
  assert.ok(journalSnapshot);

  return journalSnapshot.version;
}

function requiredSourceScope(state: MastraSessionLedgerState): ScopedSourceSnapshot {
  assert.ok(state.source_scope);

  return state.source_scope;
}

function requiredLedgerIssueId(item: MastraLedgerItem): string {
  assert.ok(item.issue_id);

  return item.issue_id;
}

export {
  makeConfiguredFixtureRoot,
  requiredSourceScope,
  hostWork,
  requiredLedgerIssueId,
  requiredJournalVersion,
  makePrewriterHostFixture,
  fixtureActionForRole,
  preparationRecord,
  acceptedPreparationObservation,
};

export function attachIssuedPrewriter(db: Database, ledger: NonNullable<HostStateSnapshot['ledger']>) {
  const first = makePrewriterHostFixture();

  try {
    const workspace = ledger.workspace_id;
    const active = first.store.readHostStateSnapshot(first.workIdentity);

    // Co-locate an already issued sibling on a disjoint resource in this SQLite copy.
    const journal = {
      ...first.ledger.issueWave(first.workId, 1, first.ledger.resume(first.workId, 1)!.version).state,
      workspace_id: workspace,
    };

    const ticket = active.ledger!.tickets[0]!;
    const id = JSON.stringify([ticket.repository_id, ticket.project_ids, ticket.integrations_digest, ticket.work_id]);
    const ticketId = 'sibling-ticket';
    const work = { ...active.work!, workspace_id: workspace, lease: { ...active.work!.lease!, ticket_id: ticketId } };
    db.query("INSERT INTO agent_host_state VALUES(?,'work',?,?,?,?)").run(
      workspace,
      id,
      work.revision,
      canonicalJson(work),
      canonicalJsonDigest(work),
    );
    db.query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)').run(
      workspace,
      first.workId,
      1,
      2,
      canonicalJson(journal),
      canonicalJsonDigest(journal),
    );

    const resources = ['file:src/sibling.ts'];
    const claim = { ...active.ledger!.claims[0]!, claim_id: 'sibling-claim', ticket_id: ticketId, resources };

    const sibling = {
      ...ticket,
      ticket_id: ticketId,
      sequence: ledger.next_sequence,
      contour_keys: resources,
      exclusive_resources: resources,
      active_resources: resources,
      claim_ids: [claim.claim_id],
    };

    const stage = (remaining: number) =>
      writeFixtureLedger(db, {
        ...ledger,
        tickets: [...ledger.tickets, sibling],
        claims: [...ledger.claims, claim],
        next_sequence: ledger.next_sequence + 1,
        revision: Number.MAX_SAFE_INTEGER - remaining,
      });

    function detach() {
      db.query("DELETE FROM agent_host_state WHERE workspace_id=? AND kind='work' AND id=?").run(workspace, id);
      db.query('DELETE FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=?').run(
        workspace,
        first.workId,
      );
      writeFixtureLedger(db, ledger);
    }

    return { stage, detach };
  } finally {
    first.close();
  }
}
