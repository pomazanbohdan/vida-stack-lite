import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import type { SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import type { ActivationUse, ObservedActivationUseWritePlan } from '../../src/research-decision.ts';
import { configuredTestContext } from '../configured-context.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';

export function completedObservation(actionId: string, issueId: string) {
  return {
    schema: 'VidaSessionObservation/v1' as const,
    action_id: actionId,
    issue_id: issueId,
    agent_id: 'fixture-agent',
    tool_call_ref: 'fixture-call',
    status: 'reported_complete' as const,
    summary: 'Completed read-only fixture observation.',
    output_digest: 'f'.repeat(64),
    evidence_refs: ['fixture:evidence'],
  };
}

export function replaceHostRow(
  { database, input: { workspaceId }, workKey }: Fixture,
  kind: 'work' | 'ledger',
  revision: number,
  payload: { revision: number },
): void {
  const result = database
    .query('UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind=? AND id=?')
    .run(
      revision,
      canonicalJson(payload),
      canonicalJsonDigest(payload),
      workspaceId,
      kind,
      kind === 'work' ? workKey : 'shared',
    );

  if (result.changes !== 1) throw new Error(`fixture ${kind} state row was not updated exactly once`);
}

export function replaceJournalRow(
  { database, input: { workspaceId, workId, attempt } }: Fixture,
  revision: number,
  payload: MastraSessionLedgerState,
): void {
  const result = database
    .query(
      'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=?',
    )
    .run(revision, canonicalJson(payload), canonicalJsonDigest(payload), workspaceId, workId, attempt);

  if (result.changes !== 1) throw new Error('fixture journal row was not updated exactly once');
}

export function readRepairRows(database: Database): readonly unknown[] {
  const table: unknown = database
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_readonly_dispatch_repair'")
    .get();

  if (table === null) return [];

  if (!isObjectValue(table) || !('name' in table) || table.name !== 'agent_host_readonly_dispatch_repair')
    throw new Error('read-only dispatch repair table lookup is malformed');

  return database.query('SELECT payload,digest FROM agent_host_readonly_dispatch_repair').all();
}

function makeFixtureRoot(): string {
  const contextRoot = configuredTestContext().repositoryRoot;
  const root = mkdtempSync(path.join(tmpdir(), 'readonly-dispatch-repair-'));

  for (const file of ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml'])
    copyFileSync(path.join(contextRoot, file), path.join(root, file));

  for (const directory of [
    '.git',
    'docs/agent-instructions',
    '.agent/work',
    'packages/agent/docs',
    'packages/codex/docs',
    'packages/agent',
  ])
    mkdirSync(path.join(root, directory), { recursive: true });
  copyFileSync(path.join(root, 'AGENT.sidecar.md'), path.join(root, 'packages/agent/AGENT.sidecar.md'));
  const sourcePolicy = path.join(contextRoot, 'docs/agent-instructions/documentation-policy.v1.json');
  copyFileSync(sourcePolicy, path.join(root, 'docs/agent-instructions/documentation-policy.v1.json'));

  return root;
}

function fixture() {
  const repositoryRoot = makeFixtureRoot();
  let database: Database | undefined;

  try {
    const config = loadRuntimeConfig(repositoryRoot);
    const workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot);
    const databaseRelativePath = `${config.control.work_root}/session-handoff.v1.sqlite`;
    mkdirSync(path.dirname(path.join(repositoryRoot, databaseRelativePath)), { recursive: true });
    const openedDatabase = openHostStateDatabase(repositoryRoot, databaseRelativePath, workspaceId);
    database = openedDatabase;
    new HostStateStore(openedDatabase, workspaceId, undefined, undefined, undefined, undefined, repositoryRoot);
    openedDatabase.exec(
      'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT, work_id TEXT, attempt INTEGER, revision INTEGER, payload TEXT, digest TEXT, PRIMARY KEY(workspace_id,work_id,attempt))',
    );
    const projectIds = ['agent'];
    const project = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, projectIds);
    const workId = 'repair-fixture';
    const attempt = 2;
    const actionId = 'b'.repeat(64);
    const issueId = '10000000-0000-4000-8000-000000000002';
    const nativeHandle = 'fixture-original-native-session';
    const source = snapshotDeclaredSources(requireSafeRepositoryAccess(repositoryRoot), ['AGENT.sidecar.md']);

    const put = (
      table: string,
      keys: readonly (string | number)[],
      value: { schema: string; workspace_id: string },
      revision = 1,
    ) =>
      openedDatabase
        .query(
          `INSERT INTO ${table} VALUES(${Array(keys.length + 3)
            .fill('?')
            .join(',')})`,
        )
        .run(...keys, revision, canonicalJson(value), canonicalJsonDigest(value));

    const work = {
      schema: 'WorkState/v1',
      workspace_id: workspaceId,
      revision: 1,
      binding: {
        repository_id: config.repository.repository_id,
        lifecycle_work_id: workId,
        project_ids: projectIds,
        integrations_digest: project.integrations_digest,
        team_id: 'fixture-team',
        workflow_id: 'information_research_light',
        provider_work_item_id: workId,
        work_item_digest: '1'.repeat(64),
        config_digest: runtimeConfigDigest(config),
        work_source_revision: source.digest,
        scope_id: 'scope-repair-fixture',
        scope_contract_digest: '2'.repeat(64),
        acceptance_manifest_digest: '3'.repeat(64),
        ac_ids: ['AC-READONLY-REPAIR'],
        implementation_paths: ['AGENT.sidecar.md'],
        allowed_resources: ['file:AGENT.sidecar.md'],
        runtime_source_revision: source.digest,
        schema_digest: '4'.repeat(64),
        runtime_code_digest: '5'.repeat(64),
      },
      contracts: {
        scope: { schema: 'ImplementationScope/v1', path: '.agent/scope.json', sha256: '2'.repeat(64) },
        acceptance: { schema: 'AcceptanceManifest/v1', path: '.agent/acceptance.json', sha256: '3'.repeat(64) },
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
        source_revision: source.digest,
        next_action: 'Repair the paused read-only dispatch.',
        route: 'R3',
        risk: 'high',
        change_kind: 'fix',
        config_binding: {
          config_digest: runtimeConfigDigest(config),
          schema_digest: '4'.repeat(64),
          runtime_code_digest: '5'.repeat(64),
        },
        scope: {
          scope_id: 'scope-repair-fixture',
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

    const workKey = JSON.stringify([project.repository_id, projectIds, project.integrations_digest, workId]);
    put('agent_host_state', [workspaceId, 'work', workKey], work);
    const releasedResources = ['file:AGENT.sidecar.md'];

    const releasedTicket = {
      schema: 'CoordinationTicket/v1',
      ticket_id: 'fixture-released-ticket',
      repository_id: project.repository_id,
      project_ids: projectIds,
      integrations_digest: project.integrations_digest,
      work_id: workId,
      thread_id: nativeHandle,
      source_revision: source.digest,
      generation: 1,
      sequence: 1,
      contour_keys: [],
      exclusive_resources: releasedResources,
      status: 'released',
      claim_ids: ['fixture-released-claim'],
      expires_at: null,
      active_resources: [],
      blocked_resources: [],
      created_at: '2026-09-28T10:00:00.000Z',
    };

    const releasedClaim = {
      schema: 'WorkstreamClaim/v1',
      claim_id: 'fixture-released-claim',
      ticket_id: releasedTicket.ticket_id,
      work_id: workId,
      thread_id: nativeHandle,
      generation: 1,
      resources: releasedResources,
      lease_expires_at: '2026-09-28T11:00:00.000Z',
      status: 'released',
      created_at: '2026-09-28T10:00:00.000Z',
      renewed_at: '2026-09-28T10:00:00.000Z',
    };

    const releasedOperation = {
      schema: 'CoordinationOperation/v1',
      operation_id: 'fixture-owner-release',
      kind: 'release',
      ticket_id: releasedTicket.ticket_id,
      work_id: workId,
      thread_id: nativeHandle,
      source_revision: source.digest,
      resources: releasedResources,
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      decided_by: nativeHandle,
      decision_pointer: 'fixture:original-cooperative-pause',
      created_at: '2026-09-28T10:00:00.000Z',
    };

    const ledger = {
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

    put('agent_host_state', [workspaceId, 'ledger', 'shared'], ledger, ledger.revision);

    const request = (action: string, assignmentIndex: number, role: string): SessionBridgeRequest => ({
      schema: 'VidaSessionRequest/v1',
      action_id: action,
      workflow_id: 'information_research_light',
      wave_index: 0,
      stage_id: 'research_parallel',
      assignment_index: assignmentIndex,
      role,
      config_digest: runtimeConfigDigest(config),
      scope_digest: source.digest,
      bindings_manifest_ref: 'e'.repeat(64),
      run_id: 'run-fixture',
    });

    const state: MastraSessionLedgerState = {
      schema: 'MastraSessionLedger/v1',
      workspace_id: workspaceId,
      work_id: workId,
      attempt,
      run_id: 'run-fixture',
      step_id: 'wave-0',
      source_scope: source,
      items: [
        {
          request: request('c'.repeat(64), 0, 'documentation-researcher'),
          issue_id: '10000000-0000-4000-8000-000000000001',
          observation: completedObservation('c'.repeat(64), '10000000-0000-4000-8000-000000000001'),
        },
        { request: request(actionId, 1, 'code-researcher'), issue_id: issueId, observation: null },
        {
          request: request('d'.repeat(64), 2, 'platform-researcher'),
          issue_id: '10000000-0000-4000-8000-000000000003',
          observation: completedObservation('d'.repeat(64), '10000000-0000-4000-8000-000000000003'),
        },
      ],
      completed: [],
    };

    put('agent_host_mastra_session_ledger', [workspaceId, workId, attempt], state, 9);

    const input = {
      database: openedDatabase,
      repositoryRoot,
      config,
      workspaceId,
      projectIds,
      workId,
      attempt,
      actionId,
      issueId,
      nativeHandle,
      repairId: 'fixture-dispatch-repair',
      actor: 'fixture-operator',
      timestamp: '2026-09-28T10:00:00.000Z',
    };

    return { database: openedDatabase, input, state, work, ledger, workKey, repositoryRoot };
  } catch (error) {
    if (database !== undefined) {
      closeWorkspaceDatabaseWithAdmission(database);
    } else {
      rmSync(repositoryRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }

    throw error;
  }
}

type Fixture = ReturnType<typeof fixture>;

export function withRepair(check: (value: Fixture, foreignRoot: () => string) => void): void {
  const value = fixture();
  const roots = [value.repositoryRoot];
  let passed = false;

  try {
    check(value, () => {
      const root = makeFixtureRoot();
      roots.push(root);

      return root;
    });
    passed = true;
  } finally {
    closeWorkspaceDatabaseWithAdmission(value.database);

    if (passed)
      for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

export function hostRows(database: Database) {
  return {
    host: database
      .query('SELECT workspace_id,kind,id,revision,payload,digest FROM agent_host_state ORDER BY workspace_id,kind,id')
      .all(),
    journal: database
      .query('SELECT workspace_id,work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger')
      .all(),
  };
}

export function allRows(database: Database) {
  return { ...hostRows(database), repairs: readRepairRows(database) };
}

export function repairSnapshot(value: Fixture) {
  const projectContext = loadProjectSetContext(
    value.repositoryRoot,
    value.input.config,
    value.input.config.repository.repository_id,
    value.input.projectIds,
  );

  const store = new HostStateStore(
    value.database,
    value.input.workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    value.repositoryRoot,
  );

  const snapshot = store.readWorkSessionSnapshot(
    {
      repository_id: projectContext.repository_id,
      project_ids: projectContext.project_ids,
      integrations_digest: projectContext.integrations_digest,
      work_id: value.input.workId,
    },
    value.input.attempt,
  );

  return { projectContext, snapshot };
}

export function addPersistedActivation(value: Fixture) {
  const sourceScope = value.state.source_scope;

  if (!sourceScope) throw new Error('fixture source scope is missing');

  const useBody: Omit<ActivationUse, 'digest'> = {
    schema: 'InstructionActivationUse/v1',
    use_id: 'fixture-research-use',
    work_item_id: value.input.workId,
    source_revision: value.work.binding.work_source_revision,
    scope_id: value.work.binding.scope_id,
    risk: 'high',
    phase: 'trace',
    lane: 'researcher',
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: ['research-protocol'],
    registry_digest: 'b'.repeat(64),
    source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'c'.repeat(64) }],
    cache_status: 'cold',
    actor: 'fixture-operator',
    pointer: 'fixture-persisted-activation',
    timestamp: '2026-09-28T09:59:00.000Z',
  };

  const use: ActivationUse = { ...useBody, digest: canonicalJsonDigest(useBody) };

  const historyPath = path.posix.join(
    value.input.config.research_decision.paths.activation_history,
    value.input.workId,
    'instruction-activation-history.jsonl',
  );

  const history = `${canonicalJson(use)}\n`;
  const historyFile = path.join(value.repositoryRoot, historyPath);
  mkdirSync(path.dirname(historyFile), { recursive: true });
  writeFileSync(historyFile, history);

  const planBody: Omit<ObservedActivationUseWritePlan, 'digest'> = {
    schema: 'ObservedActivationUseWritePlan/v1',
    binding: {
      work_id: value.input.workId,
      attempt: value.input.attempt,
      run_id: value.work.execution.run_id,
      action_id: value.input.actionId,
      issue_id: value.input.issueId,
      scope_id: value.work.binding.scope_id,
      scope_digest: sourceScope.digest,
      source_revision: value.work.binding.work_source_revision,
      source_scope_digest: sourceScope.digest,
      config_digest: value.work.binding.config_digest,
      maintenance_generation: 0,
      lease_ticket_id: 'fixture-released-ticket',
      lease_thread_id: value.input.nativeHandle,
      lease_generation: 1,
    },
    use_digest: use.digest,
    history_path: historyPath,
    history_pre_sha256: null,
    history_sha256: createHash('sha256').update(history).digest('hex'),
  };

  const plan: ObservedActivationUseWritePlan = { ...planBody, digest: canonicalJsonDigest(planBody) };

  const state = {
    ...value.state,
    items: value.state.items.map((item) =>
      item.request.action_id === value.input.actionId ? { ...item, research_activation: { use, plan } } : item,
    ),
  };

  replaceJournalRow(value, 9, state);

  return { use, plan, state, historyFile };
}
