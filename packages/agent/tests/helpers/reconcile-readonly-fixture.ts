import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { sessionHandoffDatabasePath, sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { configuredTestContext } from '../configured-context.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.ts';
import {
  observationSchema,
  requestSchema,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';

export type Fixture = {
  readonly root: string;
  readonly planPath: string;
  readonly args: (mode: string) => string[];
  readonly databasePath: string;
  readonly workspaceId: string;
  readonly workId: string;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
};

const projectIds = ['agent'];
const workId = 'readonly-repair-fixture';
const attempt = 2;
const actionId = 'a'.repeat(64);
const issueId = '10000000-0000-4000-8000-000000000002';
const nativeHandle = 'fixture-original-native-session';

function initializeContext(root: string) {
  const contextRoot = configuredTestContext().repositoryRoot;

  const put = (relative: string, bytes: Buffer) => {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  };

  mkdirSync(path.join(root, '.git'));

  for (const relative of [
    'AGENTS.md',
    'AGENT.sidecar.md',
    'agent-runtime.config.v1.yaml',
    'docs/agent-instructions/documentation-policy.v1.json',
  ])
    put(relative, readFileSync(path.join(contextRoot, relative)));
  const config = loadRuntimeConfig(root);

  const fixturePaths = loadProjectSetContext(
    root,
    config,
    config.repository.repository_id,
    config.projects.map((project) => project.project_id),
  );

  for (const profile of fixturePaths.path_bindings) {
    for (const target of profile.paths) {
      if (target.expected_type === 'directory') mkdirSync(target.resolved, { recursive: true });
    }
  }

  return config;
}

type Project = ReturnType<typeof loadProjectSetContext>;

function suspendedWork(project: Project, workspaceId: string, sourceDigest: string, configDigest: string) {
  const workKey = JSON.stringify([project.repository_id, projectIds, project.integrations_digest, workId]);

  const binding = {
    repository_id: project.repository_id,
    project_ids: projectIds,
    integrations_digest: project.integrations_digest,
    team_id: 'fixture-team',
    workflow_id: 'information_research_light',
    provider_work_item_id: workId,
    lifecycle_work_id: workId,
    work_item_digest: '1'.repeat(64),
    work_source_revision: sourceDigest,
    scope_id: 'scope-readonly-repair-fixture',
    scope_contract_digest: '2'.repeat(64),
    acceptance_manifest_digest: '3'.repeat(64),
    ac_ids: ['AC-READONLY-REPAIR'],
    implementation_paths: ['AGENT.sidecar.md'],
    allowed_resources: ['file:AGENT.sidecar.md'],
    config_digest: configDigest,
    runtime_source_revision: sourceDigest,
    schema_digest: '4'.repeat(64),
    runtime_code_digest: '5'.repeat(64),
  };

  const work = {
    schema: 'WorkState/v1',
    workspace_id: workspaceId,
    revision: 1,
    binding,
    contracts: {
      scope: { schema: 'ImplementationScope/v1', path: '.agent/scope.json', sha256: binding.scope_contract_digest },
      acceptance: {
        schema: 'AcceptanceManifest/v1',
        path: '.agent/acceptance.json',
        sha256: binding.acceptance_manifest_digest,
      },
      decisions: [],
    },
    execution: {
      run_id: 'run-fixture',
      input_digest: '6'.repeat(64),
      phase: 'awaiting_followup',
      status: 'suspended',
      assignment_attempts: [],
    },
    lease: null,
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'INTAKE',
      source_revision: sourceDigest,
      next_action: 'Repair the paused read-only dispatch.',
      route: 'R3',
      risk: 'high',
      change_kind: 'fix',
      config_binding: {
        config_digest: binding.config_digest,
        schema_digest: binding.schema_digest,
        runtime_code_digest: binding.runtime_code_digest,
      },
      scope: {
        scope_id: binding.scope_id,
        allowed_paths: ['AGENT.sidecar.md'],
        fingerprint_paths: ['AGENT.sidecar.md'],
        implementation_paths: ['AGENT.sidecar.md'],
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'fixture-epoch',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [],
    },
    artifacts: [],
  };

  return { workKey, work };
}

function releasedLedger(project: Project, workspaceId: string, sourceDigest: string) {
  const createdAt = '2026-09-28T10:00:00.000Z';

  const owner = {
    ticket_id: 'fixture-released-ticket',
    work_id: workId,
    thread_id: nativeHandle,
    created_at: createdAt,
  };

  const releasedResources = ['file:AGENT.sidecar.md'];

  const releasedTicket = {
    schema: 'CoordinationTicket/v1',
    ...owner,
    repository_id: project.repository_id,
    project_ids: projectIds,
    integrations_digest: project.integrations_digest,
    source_revision: sourceDigest,
    generation: 1,
    sequence: 1,
    contour_keys: [],
    exclusive_resources: releasedResources,
    status: 'released',
    claim_ids: ['fixture-released-claim'],
    expires_at: null,
    active_resources: [],
    blocked_resources: [],
  };

  const releasedClaim = {
    schema: 'WorkstreamClaim/v1',
    claim_id: 'fixture-released-claim',
    ...owner,
    generation: 1,
    resources: releasedResources,
    lease_expires_at: '2026-09-28T11:00:00.000Z',
    status: 'released',
    renewed_at: createdAt,
  };

  const releasedOperation = {
    schema: 'CoordinationOperation/v1',
    operation_id: 'fixture-owner-release',
    kind: 'release',
    ...owner,
    source_revision: sourceDigest,
    resources: releasedResources,
    from_ledger_revision: 1,
    to_ledger_revision: 2,
    decided_by: nativeHandle,
    decision_pointer: 'fixture:original-cooperative-pause',
  };

  return {
    schema: 'CoordinationLedger/v1',
    workspace_id: workspaceId,
    revision: 2,
    open_generation: 1,
    next_sequence: 2,
    tickets: [releasedTicket],
    claims: [releasedClaim],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [releasedOperation],
    retirements: [],
  };
}

function completedObservation(actionId: string, issueId: string): SessionBridgeObservation {
  const candidate = {
    schema: 'VidaSessionObservation/v1',
    action_id: actionId,
    issue_id: issueId,
    agent_id: 'fixture-agent',
    tool_call_ref: 'fixture-call',
    status: 'reported_complete',
    summary: 'Completed read-only fixture observation.',
    output_digest: canonicalJsonDigest('Completed read-only fixture observation.'),
    evidence_refs: ['fixture:evidence'],
  } satisfies SessionBridgeObservation;

  return observationSchema.parse(candidate);
}

function pausedSession(
  workspaceId: string,
  sourceScope: ReturnType<typeof snapshotDeclaredSources>,
  configDigest: string,
) {
  const request = (action: string, assignment: number, role: string): SessionBridgeRequest => {
    const binding = {
      config_digest: configDigest,
      scope_digest: sourceScope.digest,
      action_id: action,
      stage_id: 'research_parallel',
      wave_index: 0,
    };

    return requestSchema.parse({
      schema: 'VidaSessionRequest/v1',
      run_id: 'run-fixture',
      workflow_id: 'information_research_light',
      assignment_index: assignment,
      role,
      ...binding,
      bindings_manifest_ref: canonicalJsonDigest({
        ...binding,
        work_id: workId,
        attempt,
        configured_context_digest: null,
        prior_results: [],
      }),
    } satisfies SessionBridgeRequest);
  };

  function completed(action: string, assignment: number, role: string, issue: string) {
    return {
      request: request(action, assignment, role),
      issue_id: issue,
      observation: completedObservation(action, issue),
    };
  }

  return {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspaceId,
    work_id: workId,
    attempt,
    run_id: 'run-fixture',
    step_id: 'wave-0',
    source_scope: sourceScope,
    items: [
      completed('b'.repeat(64), 0, 'documentation-researcher', '10000000-0000-4000-8000-000000000001'),
      { request: request(actionId, 1, 'code-researcher'), issue_id: issueId, observation: null },
      completed('c'.repeat(64), 2, 'platform-researcher', '10000000-0000-4000-8000-000000000003'),
    ],
    completed: [],
  };
}

async function fixture(bindRuntime: boolean): Promise<Fixture> {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-readonly-dispatch-'));
  let database: Database | undefined;

  try {
    const config = initializeContext(root);
    const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
    const project = loadProjectSetContext(root, config, config.repository.repository_id, projectIds);
    const sourceScope = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']);
    const databasePath = sessionHandoffDatabasePath(root, config);
    mkdirSync(path.dirname(databasePath), { recursive: true });
    const fixtureDatabase = openHostStateDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId);
    database = fixtureDatabase;
    const store = new HostStateStore(fixtureDatabase, workspaceId, undefined, undefined, undefined, undefined, root);

    if (bindRuntime) await bindControlledRuntimeInitialization(root, config, store);
    fixtureDatabase.exec(
      'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT, work_id TEXT, attempt INTEGER, revision INTEGER, payload TEXT, digest TEXT, PRIMARY KEY(workspace_id,work_id,attempt))',
    );

    const configDigest = runtimeConfigDigest(config);
    const { workKey, work } = suspendedWork(project, workspaceId, sourceScope.digest, configDigest);
    const ledger = releasedLedger(project, workspaceId, sourceScope.digest);
    const mastra = pausedSession(workspaceId, sourceScope, configDigest);
    const host = fixtureDatabase.query('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)');
    host.run(workspaceId, 'work', workKey, 1, canonicalJson(work), canonicalJsonDigest(work));
    host.run(workspaceId, 'ledger', 'shared', 2, canonicalJson(ledger), canonicalJsonDigest(ledger));
    fixtureDatabase
      .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
      .run(workspaceId, workId, attempt, 9, canonicalJson(mastra), canonicalJsonDigest(mastra));
    database = undefined;
    closeWorkspaceDatabaseWithAdmission(fixtureDatabase);
    const planPath = path.join(root, '.agent/work/fixture-dispatch/read-only-dispatch-plan.v1.json');
    const common = ['--kind', 'readonly-dispatch', '--project-root', root, '--repair-id', 'fixture-dispatch'];

    const args = (mode: string): string[] => [
      '--mode',
      mode,
      ...common,
      ...(['inspect', 'plan'].includes(mode)
        ? [
            '--actor',
            'fixture-operator',
            '--timestamp',
            '2026-09-28T10:00:00.000Z',
            '--projects',
            'agent',
            '--work-id',
            workId,
            '--attempt',
            String(attempt),
            '--action-id',
            actionId,
            '--issue-id',
            issueId,
            '--native-handle',
            nativeHandle,
          ]
        : []),
    ];

    return { root, planPath, args, databasePath, workspaceId, workId, attempt, actionId, issueId };
  } catch (error) {
    try {
      if (database) closeWorkspaceDatabaseWithAdmission(database);
    } catch (closeError) {
      console.error(`Retained read-only dispatch fixture root after setup and close failures: ${root}`);
      throw new AggregateError([error, closeError], 'read-only dispatch fixture setup and database close failed', {
        cause: closeError,
      });
    }

    console.error(`Retained read-only dispatch fixture root after setup failure: ${root}`);
    throw error;
  }
}

export async function withFixture(
  run: (fixture: Fixture) => Promise<void>,
  options: { bindRuntime?: boolean; retain?: boolean } = {},
) {
  const value = await fixture(options.bindRuntime ?? false);

  try {
    await run(value);
  } catch (error) {
    console.error('Retained failed read-only dispatch fixture root: ' + value.root);
    throw error;
  }

  if (options.retain) console.error('Retained read-only dispatch fixture root: ' + value.root);
  else {
    rmSync(value.root, { recursive: true, force: false });

    if (existsSync(value.root)) throw new Error('read-only dispatch fixture cleanup incomplete: ' + value.root);
  }
}
