import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import {
  HostStateStore,
  openHostStateDatabase,
  type CoordinationLedger,
  type HostStateSnapshot,
  type StateVersion,
  type TaskSourceMutationPolicyVerifier,
  type WorkIdentity,
  type WorkState,
} from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  type TaskSourceBindingRequest,
  type TaskSourceBindingReport,
} from '../../src/orchestration/task-source-binding.ts';
import { type ScopedSourceSnapshot } from '../../src/orchestration/scoped-source-snapshot.ts';
import { type MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

const workspace = 'a'.repeat(64);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const identity: WorkIdentity = {
  repository_id: 'vida-agent',
  project_ids: ['agent'],
  integrations_digest: '1'.repeat(64),
  work_id: 'work-1',
};

let root!: string;
let database!: Database;
let store!: HostStateStore;

type FixtureHostSnapshot = HostStateSnapshot & {
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
};

type FixtureJournal = MastraSessionLedgerState & { readonly source_scope: ScopedSourceSnapshot };

function requireFixtureHostSnapshot(snapshot: HostStateSnapshot): FixtureHostSnapshot {
  assert.ok(snapshot.work && snapshot.ledger && snapshot.workVersion && snapshot.ledgerVersion);

  return {
    maintenanceGeneration: snapshot.maintenanceGeneration,
    work: snapshot.work,
    ledger: snapshot.ledger,
    workVersion: snapshot.workVersion,
    ledgerVersion: snapshot.ledgerVersion,
  };
}

function openFixtureDatabase(repositoryRoot: string, databasePath: string, workspaceId: string): Database {
  const databaseRelativePath = path.relative(repositoryRoot, databasePath).replaceAll('\\', '/');
  assert.ok(databaseRelativePath && !path.isAbsolute(databaseRelativePath));
  assert.ok(!databaseRelativePath.includes('\\'));

  return openHostStateDatabase(repositoryRoot, databaseRelativePath, workspaceId);
}

interface TaskSourceHostIdentityFixture {
  readonly fixtureRoot: string;
  readonly hostRoot: string;
  readonly hostDatabasePath: string;
  readonly outsideDatabasePath: string | null;
  readonly hostBytes: Buffer<ArrayBuffer>;
  readonly outsideBytes: Buffer<ArrayBuffer> | null;
}

function withTaskSourceHostIdentityFixture(
  action: (fixture: TaskSourceHostIdentityFixture) => void,
  includeOutsideDatabase = false,
): void {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'vida-task-source-host-identity-')),
    hostRoot = path.join(fixtureRoot, 'host'),
    hostDatabasePath = path.join(hostRoot, 'host.sqlite'),
    outsideRoot = includeOutsideDatabase ? path.join(fixtureRoot, 'outside') : null,
    outsideDatabasePath = outsideRoot ? path.join(outsideRoot, 'host.sqlite') : null;

  let bodySucceeded = false;

  try {
    for (const databasePath of outsideDatabasePath ? [hostDatabasePath, outsideDatabasePath] : [hostDatabasePath]) {
      mkdirSync(path.dirname(databasePath), { recursive: true });
      const database = new Database(databasePath);
      let failure: { error: unknown } | undefined;

      try {
        database.exec('CREATE TABLE fixture(value TEXT)');
      } catch (error) {
        failure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              database.close();

              return undefined;
            },
          ],
          failure,
        );
      }
    }

    action({
      fixtureRoot,
      hostRoot,
      hostDatabasePath,
      outsideDatabasePath,
      hostBytes: readFileSync(hostDatabasePath),
      outsideBytes: outsideDatabasePath ? readFileSync(outsideDatabasePath) : null,
    });
    bodySucceeded = true;
  } catch (error) {
    console.error('Retained TaskSource Host identity fixture: ' + fixtureRoot);
    throw error;
  } finally {
    if (bodySucceeded) rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

interface ActionRow {
  readonly operation_id: string;
  readonly request_id: string;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
}

let initial!: FixtureHostSnapshot;
let journal!: FixtureJournal;
let request!: TaskSourceBindingRequest;

function makeWorkAndLedger(
  workIdentity: WorkIdentity = identity,
  selectedWorkspace = workspace,
  sourceScopeOverride?: ScopedSourceSnapshot,
) {
  const resource = 'file:src/task.ts';

  const scopeBody: Omit<ScopedSourceSnapshot, 'digest'> = {
    schema: 'ScopedSourceSnapshot/v1',
    entries: [{ path: 'src/task.ts', exists: true, bytes: 3, sha256: '2'.repeat(64) }],
  };

  const sourceScope: ScopedSourceSnapshot = sourceScopeOverride ?? {
    ...scopeBody,
    digest: canonicalJsonDigest(scopeBody),
  };

  const binding = {
    repository_id: workIdentity.repository_id,
    project_ids: [...workIdentity.project_ids],
    integrations_digest: workIdentity.integrations_digest,
    team_id: 'core',
    workflow_id: 'bug_fix',
    provider_work_item_id: 'external-work-1',
    lifecycle_work_id: workIdentity.work_id,
    work_item_digest: '3'.repeat(64),
    work_source_revision: sourceScope.digest,
    scope_id: 'scope-work-1',
    scope_contract_digest: '4'.repeat(64),
    acceptance_manifest_digest: '5'.repeat(64),
    ac_ids: ['AC-1'],
    implementation_paths: ['src/task.ts'],
    allowed_resources: [resource],
    config_digest: '6'.repeat(64),
    runtime_source_revision: '7'.repeat(64),
    schema_digest: '8'.repeat(64),
    runtime_code_digest: '9'.repeat(64),
  } satisfies WorkState['binding'];

  const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  const claim = {
    schema: 'WorkstreamClaim/v1',
    claim_id: 'claim-work-1',
    ticket_id: 'ticket-work-1',
    work_id: workIdentity.work_id,
    thread_id: 'thread-1',
    generation: 1,
    resources: [resource],
    lease_expires_at: expires,
    status: 'active',
    created_at: new Date().toISOString(),
    renewed_at: new Date().toISOString(),
  } satisfies CoordinationLedger['claims'][number];

  const ticket = {
    schema: 'CoordinationTicket/v1',
    ticket_id: 'ticket-work-1',
    repository_id: workIdentity.repository_id,
    project_ids: [...workIdentity.project_ids],
    integrations_digest: workIdentity.integrations_digest,
    work_id: workIdentity.work_id,
    thread_id: 'thread-1',
    source_revision: sourceScope.digest,
    generation: 1,
    sequence: 1,
    contour_keys: ['tenant:tenant', 'project:tenant/agent', resource],
    exclusive_resources: [resource],
    status: 'active',
    claim_ids: [claim.claim_id],
    expires_at: expires,
    active_resources: [resource],
    blocked_resources: [],
    created_at: new Date().toISOString(),
  } satisfies CoordinationLedger['tickets'][number];

  const lifecycleReferences: WorkState['lifecycle']['references'][number][] = [];
  const artifacts: WorkState['artifacts'][number][] = [];

  const work = {
    schema: 'WorkState/v1',
    workspace_id: selectedWorkspace,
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
    lease: { ticket_id: ticket.ticket_id, thread_id: ticket.thread_id, generation: ticket.generation },
    execution: {
      run_id: 'run-work-1',
      input_digest: 'a'.repeat(64),
      phase: 'implementation',
      status: 'active',
      assignment_attempts: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'INTAKE',
      source_revision: binding.work_source_revision,
      next_action: 'Trace the accepted work request.',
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
        allowed_paths: ['src/task.ts'],
        fingerprint_paths: ['src/task.ts'],
        implementation_paths: ['src/task.ts'],
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'epoch-1',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: lifecycleReferences,
    },
    artifacts,
  } satisfies WorkState;

  return {
    expectedWork: null,
    expectedLedger: null,
    nextWork: work,
    nextLedger: {
      schema: 'CoordinationLedger/v1',
      workspace_id: selectedWorkspace,
      revision: 1,
      open_generation: 1,
      next_sequence: 2,
      tickets: [ticket],
      claims: [claim],
      notices: [],
      dispositions: [],
      contours: [],
      batches: [],
      rebinds: [],
      operations: [],
      retirements: [],
    } satisfies CoordinationLedger,
    sourceScope,
  };
}

function operationRequest(overrides: Partial<TaskSourceBindingRequest> = {}): TaskSourceBindingRequest {
  return {
    schema: 'TaskSourceBindingRequest/v1',
    operation: 'propose-create',
    operation_id: 'task-source-op-1',
    request_id: 'task-source-request-1',
    branch_ref: 'refs/heads/codex/task-source',
    expected_host: {
      work: initial.workVersion,
      ledger: initial.ledgerVersion,
      journal: { attempt: 1, version: { revision: 1, digest: canonicalJsonDigest(journal) } },
      maintenance_generation: initial.maintenanceGeneration,
    },
    work_id: identity.work_id,
    attempt: 1,
    thread_id: 'thread-1',
    repository_id: identity.repository_id,
    project_ids: [...identity.project_ids],
    canonical_host_root: root,
    config_digest: '6'.repeat(64),
    project_context_digest: 'b'.repeat(64),
    ...overrides,
  };
}

type BindingRecord = Awaited<ReturnType<HostStateStore['issueTaskSourceBindingOperation']>>;

interface OperationResult extends BindingRecord {
  readonly schema: 'TaskSourceBindingOperationResult/v1';
  readonly status: string;
  readonly operation: BindingRecord | null;
  readonly state_version: StateVersion | null;
}

interface PreparedOperationResult extends OperationResult {
  readonly status: 'prepared';
  readonly operation: BindingRecord;
  readonly state_version: StateVersion;
}

interface ActionResult extends BindingRecord {
  readonly schema: 'TaskSourceBindingActionResult/v1';
  readonly status: string;
  readonly action: BindingRecord | null;
  readonly state_version: StateVersion | null;
  readonly command_argv: readonly (readonly string[])[] | null;
}

interface RetainedActionResult extends ActionResult {
  readonly action: BindingRecord;
  readonly state_version: StateVersion;
}

function isStateVersion(value: unknown): value is StateVersion {
  return isRecord(value) && Number.isSafeInteger(value.revision) && isStringValue(value.digest);
}

function isCommandArgv(value: unknown): value is readonly (readonly string[])[] {
  return Array.isArray(value) && value.every((command) => isStringArray(command));
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((part) => isStringValue(part));
}

function sourceRootFor(requestValue: TaskSourceBindingRequest): string {
  assert.ok(requestValue.source_root);

  return requestValue.source_root;
}

function operationResult(value: Readonly<BindingRecord>): OperationResult {
  if (
    value.schema !== 'TaskSourceBindingOperationResult/v1' ||
    !isStringValue(value.status) ||
    !(value.operation === null || isRecord(value.operation)) ||
    !(value.state_version === null || isStateVersion(value.state_version))
  )
    throw new Error('Host returned an invalid task source operation result.');

  return {
    ...value,
    schema: 'TaskSourceBindingOperationResult/v1',
    status: value.status,
    operation: value.operation,
    state_version: value.state_version,
  };
}

function actionResult(value: Readonly<BindingRecord>): ActionResult {
  if (
    value.schema !== 'TaskSourceBindingActionResult/v1' ||
    !isStringValue(value.status) ||
    !(value.action === null || isRecord(value.action)) ||
    !(value.state_version === null || isStateVersion(value.state_version)) ||
    !(value.command_argv === null || isCommandArgv(value.command_argv))
  )
    throw new Error('Host returned an invalid task source action result.');

  return {
    ...value,
    schema: 'TaskSourceBindingActionResult/v1',
    status: value.status,
    action: value.action,
    state_version: value.state_version,
    command_argv: value.command_argv,
  };
}

function retainedActionResult(value: Readonly<BindingRecord>): RetainedActionResult {
  const result = actionResult(value);

  if (result.action === null || result.state_version === null)
    throw new Error('Host action result does not retain its action and state version.');

  return { ...result, action: result.action, state_version: result.state_version };
}

const verifyCurrent: Parameters<HostStateStore['prepareTaskSourceBindingOperation']>[0]['verifyCurrent'] = ({
  journal: currentJournal,
}) => {
  assert.ok(currentJournal.source_scope);

  return {
    source_authorization_sha256: 'c'.repeat(64),
    source_scope_digest: currentJournal.source_scope.digest,
  };
};

function prepare(candidate: typeof request = request) {
  const result = operationResult(
    store.prepareTaskSourceBindingOperation({ request: candidate, identity, verifyCurrent }),
  );

  if (result.status !== 'prepared' || result.operation === null || result.state_version === null)
    throw new Error('Host did not prepare the task source operation.');

  return {
    ...result,
    status: 'prepared',
    operation: result.operation,
    state_version: result.state_version,
  } satisfies PreparedOperationResult;
}

function inspect(candidate: typeof request = request) {
  return operationResult(store.inspectTaskSourceBindingOperation({ request: candidate, identity, verifyCurrent }));
}

function inspectAction(candidate: typeof request = request): ActionResult {
  return actionResult(store.inspectTaskSourceBindingAction({ request: candidate, identity, verifyCurrent }));
}

async function issue(candidate: typeof request = request): Promise<RetainedActionResult> {
  return issueOn(store, candidate, identity);
}

async function issueOn(
  hostStore: HostStateStore,
  candidate: TaskSourceBindingRequest,
  workIdentity: WorkIdentity,
): Promise<RetainedActionResult> {
  return retainedActionResult(
    await hostStore.issueTaskSourceBindingOperation({ request: candidate, identity: workIdentity }),
  );
}

function reportOn(
  hostStore: HostStateStore,
  input: {
    request: TaskSourceBindingRequest;
    identity: WorkIdentity;
    expectedActionStateVersion: StateVersion;
    report: TaskSourceBindingReport;
  },
): RetainedActionResult {
  return retainedActionResult(hostStore.reportTaskSourceBindingOperation(input));
}

function reportAction(input: {
  request: TaskSourceBindingRequest;
  identity: WorkIdentity;
  expectedActionStateVersion: StateVersion;
  report: TaskSourceBindingReport;
}): RetainedActionResult {
  return reportOn(store, input);
}

type PolicyVerifier = TaskSourceMutationPolicyVerifier['verify'];

type PolicyDecision = Awaited<ReturnType<PolicyVerifier>>;

function setPolicyStore(policyVerifier: PolicyVerifier) {
  store = new HostStateStore(database, workspace, undefined, undefined, undefined, undefined, root, undefined, {
    verify: policyVerifier,
  });
}

function allowTaskSourcePolicy({ request: policyRequest }: Parameters<PolicyVerifier>[0]): PolicyDecision {
  return {
    operation_id: policyRequest.operation_id,
    request_id: policyRequest.request_id,
    operation_hash: policyRequest.operation_hash,
    prepared_record_cas: policyRequest.prepared_record_cas,
    authorization: {
      decision: 'allow',
      diagnostics: [],
      receipt: {
        schema: 'AuthorizationReceipt/v1',
        source: 'cedar',
        decision: 'allow',
        decision_id: 'task-source-authorization-1',
        principal: 'fixture:task-source-policy',
        role: 'source-writer',
        action: 'write',
        tenant: 'tenant',
        project: 'agent',
        resourceTenant: 'tenant',
        resourceProject: 'agent',
        registry_hash: 'e'.repeat(64),
        operation_hash: policyRequest.operation_hash,
        issued_at: '2026-10-07T00:00:00.000Z',
      },
    },
    edictum_operation: { operation_hash: policyRequest.operation_hash, tenant: 'tenant', project: 'agent' },
    edictum_evaluation: {
      action: 'pending_approval',
      reason: 'Fixture policy evaluation is pending its separately modeled approval.',
      stageId: 'source.write',
      audit: null,
      events: [],
      records: [],
    },
    source_authorization_reference: {
      schema: 'LifecycleArtifactReference/v1',
      kind: 'execution_approval',
      artifact_schema: 'LocalSourceWriteAuthorization/v1',
      record_id: 'authorization-1',
      path: '.agent/work/authorization.json',
      sha256: 'c'.repeat(64),
      source_revision: '7'.repeat(64),
      scope_id: 'scope-work-1',
      ac_ids: ['AC-1'],
      generation: null,
      implementation_fingerprint: null,
      delivery_cycle_id: null,
      principal: 'fixture:task-source-policy',
      decision: 'approved',
      disposition: 'current',
    },
    source_authorization_sha256: 'c'.repeat(64),
    preflight_evidence_digest: 'd'.repeat(64),
  };
}

function selectTaskSource() {
  request = operationRequest({ source_root: path.join(root, 'task-source') });
}

const openBindingCase = () => {
  root = mkdtempSync(path.join(tmpdir(), 'vida-task-source-operation-'));
  database = openFixtureDatabase(root, path.join(root, 'host.sqlite'), workspace);
  store = new HostStateStore(database, workspace);
  const seed = makeWorkAndLedger();

  const initialSnapshot = store.compareAndSwapHostState({
    expectedWork: seed.expectedWork,
    expectedLedger: seed.expectedLedger,
    nextWork: seed.nextWork,
    nextLedger: seed.nextLedger,
  });

  assert.ok(initialSnapshot.work);
  assert.ok(initialSnapshot.work.execution.run_id);
  assert.ok(initialSnapshot.ledger);
  assert.ok(initialSnapshot.workVersion);
  assert.ok(initialSnapshot.ledgerVersion);
  initial = requireFixtureHostSnapshot(initialSnapshot);
  const initialRunId = initial.work.execution.run_id;
  assert.ok(initialRunId);
  journal = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspace,
    work_id: identity.work_id,
    attempt: 1,
    run_id: initialRunId,
    step_id: null,
    source_scope: seed.sourceScope,
    items: [],
    completed: [],
  };
  database.exec(
    'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT NOT NULL,work_id TEXT NOT NULL,attempt INTEGER NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  database
    .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
    .run(workspace, identity.work_id, 1, 1, canonicalJson(journal), canonicalJsonDigest(journal));
  request = operationRequest();
};

const closeBindingCase = () => {
  if (database) closeWorkspaceDatabaseWithAdmission(database);
  rmSync(root, { recursive: true, force: true });
};

export {
  openBindingCase,
  closeBindingCase,
  packageRoot,
  makeWorkAndLedger,
  openFixtureDatabase,
  store,
  request,
  prepare,
  inspect,
  sourceRootFor,
  reportAction,
  identity,
  journal,
  database,
  selectTaskSource,
  root,
  initial,
  operationRequest,
  workspace,
  verifyCurrent,
  setPolicyStore,
  allowTaskSourcePolicy,
  issue,
  inspectAction,
  issueOn,
  reportOn,
  withTaskSourceHostIdentityFixture,
  type FixtureHostSnapshot,
  requireFixtureHostSnapshot,
  type ActionRow,
};
