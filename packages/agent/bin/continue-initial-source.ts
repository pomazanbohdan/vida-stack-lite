import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliWorkspaceDatabase,
  assertCliWorkspaceDatabaseFile,
} from './workspace-database-cli.ts';
import path from 'node:path';
import type { Buffer } from 'node:buffer';
import type { SafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import type { WorkItemSelection } from '../src/config/runtime-config.ts';
import type { HostStateStore, WorkIdentity } from '../src/host-state.ts';
import type {
  InitialSourceContinuationRequest,
  InitialSourceContinuationReceipt,
  InitialSourceContinuationState,
  InitialSourceContinuationVerifiedCurrent,
} from '../src/orchestration/initial-source-continuation.ts';
import type { MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.ts';
import type { ScopedSourceSnapshot } from '../src/orchestration/scoped-source-snapshot.ts';

// Four parent segments from this private artifact reach the repository root.
// Keep that root anchor when rebasing this research artifact.
import { lstatSync, realpathSync } from 'node:fs';
import { parseSessionBridgeRequest } from '../src/orchestration/mastra-session-bridge-contract.ts';
import {
  canonicalJsonDigest,
  freezeJsonValue,
  isPlainRecord,
  MAX_CANONICAL_BYTES,
} from '../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
  selectWorkflow,
} from '../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';

import { sessionHandoffDatabasePath } from '../src/config/project-paths.ts';
import { readAdmittedSessionIntakeForWork } from '../src/orchestration/admitted-session-execution.ts';
import { readLocalSourceWriteAuthorization } from '../src/orchestration/local-source-authorization.ts';
import { readSessionEngineSnapshot } from '../src/orchestration/session-engine-snapshot.ts';
import {
  validateContinuationSourceChangePaths,
  validateCurrentSourceScopeBridge,
} from '../src/orchestration/delivered-work-continuation.ts';
import { snapshotDeclaredSources, snapshotRuntimePackageSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { compareScopedSourceSnapshots } from '../src/orchestration/scoped-source-snapshot-comparison.ts';
import {
  projectCurrentInitialSourceRequest,
  validateInitialSourceContinuationReceipt,
  validateInitialSourceContinuationRequest,
} from '../src/orchestration/initial-source-continuation.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { SHA256_HEX } from '../src/contracts/check-primitives.ts';

const requireInitial: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw Error('initial source continuation: ' + message);
};

const same = (left: unknown, right: unknown): boolean => canonicalJsonDigest(left) === canonicalJsonDigest(right);
const compareText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const keys = (value: Record<string, unknown>): string => Object.keys(value).sort(compareText).join(',');
const sha256 = (bytes: Buffer): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

function exactKeys(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  return isPlainRecord(value) && keys(value) === [...expected].sort(compareText).join(',');
}

function readBoundedBytes(access: SafeRepositoryAccess, relativePath: string, label: string, limit: number): Buffer {
  const bytes = access.readBytes(relativePath, label);
  requireInitial(bytes.length > 0 && bytes.length <= limit, label + ' exceeds its byte bound');

  return bytes;
}

function parsePlainJson(bytes: Buffer, label: string): Record<string, unknown> {
  let value: unknown;

  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw Error(label + ' is not valid JSON');
  }

  requireInitial(isPlainRecord(value), label + ' must be a plain JSON record');

  return value;
}

function validateRelativeRequestPath(value: unknown): string {
  requireInitial(
    isStringValue(value) &&
      value.length > 0 &&
      value.length <= 512 &&
      !path.isAbsolute(value) &&
      !/^[A-Za-z]:/.test(value) &&
      !value.includes('\\') &&
      !value.startsWith('/') &&
      value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
    'request path must be a canonical project-relative path',
  );

  return value;
}

function validateRoot(root: string): void {
  requireInitial(
    isStringValue(root) && path.isAbsolute(root) && path.resolve(root) === root,
    'project root must be an absolute canonical path',
  );
  let stat: ReturnType<typeof lstatSync>;

  try {
    stat = lstatSync(root);
  } catch {
    throw Error('project root is unavailable');
  }

  requireInitial(
    stat.isDirectory() && !stat.isSymbolicLink() && realpathSync(root) === root,
    'project root must be a real directory',
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => isStringValue(item));
}

function isWorkItemKind(value: unknown): value is WorkItemSelection['kind'] {
  return isStringValue(value) && ['epic', 'feature', 'pbi', 'story', 'bug', 'task', 'research'].includes(value);
}

function isFlowIntent(value: unknown): value is WorkItemSelection['intent'] {
  return (
    isStringValue(value) &&
    ['information_research', 'implementation_new', 'implementation_change', 'bug_fix', 'task_execution'].includes(value)
  );
}

function isTextList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 64 &&
    value.every((entry: unknown) => isStringValue(entry) && entry.length > 0)
  );
}

type WorkItemMetadata = {
  readonly schema?: unknown;
  readonly id?: unknown;
  readonly provider?: unknown;
  readonly provider_type?: unknown;
  readonly title?: unknown;
  readonly description?: unknown;
};

function validWorkItemMetadata(value: WorkItemMetadata) {
  return (
    value.schema === 'WorkItem/v1' &&
    [value.id, value.provider, value.provider_type, value.title].every(
      (field) => isStringValue(field) && field.length > 0,
    ) &&
    isStringValue(value.description)
  );
}

export function parseWorkItemSelection(value: unknown, team: string): WorkItemSelection {
  if (
    !exactKeys(value, [
      'schema',
      'id',
      'provider',
      'provider_type',
      'canonical_kind',
      'intent',
      'project_id',
      'title',
      'description',
      'labels',
      'risk_flags',
    ])
  )
    throw new Error('initial source continuation: protected work item shape is invalid');
  const canonicalKind = value.canonical_kind;
  const intent = value.intent;
  const project = value.project_id;
  const labels = value.labels;
  const riskFlags = value.risk_flags;

  if (
    !validWorkItemMetadata(value) ||
    !isWorkItemKind(canonicalKind) ||
    !isFlowIntent(intent) ||
    !isStringValue(project) ||
    project.length === 0 ||
    !isTextList(labels) ||
    !isTextList(riskFlags)
  )
    throw new Error('initial source continuation: protected work item fields are invalid');

  return { team, kind: canonicalKind, intent, project, labels, risk_flags: riskFlags };
}

function isOrderedProjectList(projectIds: readonly string[]) {
  return (
    projectIds.length > 0 &&
    projectIds.every((item) => /^[a-z0-9][a-z0-9-]{0,127}$/.test(item)) &&
    same(projectIds, [...new Set(projectIds)].sort(compareText))
  );
}

function isWorkIdentity(value: unknown): value is WorkIdentity {
  if (!exactKeys(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id'])) return false;
  const projectIds = value.project_ids;

  return (
    isStringValue(value.repository_id) &&
    /^[a-z0-9][a-z0-9-]{0,127}$/.test(value.repository_id) &&
    isStringArray(projectIds) &&
    isOrderedProjectList(projectIds) &&
    isStringValue(value.integrations_digest) &&
    SHA256_HEX.test(value.integrations_digest) &&
    isStringValue(value.work_id) &&
    /^[a-z0-9][a-z0-9-]{0,127}$/.test(value.work_id)
  );
}

function validateIdentity(identity: unknown, attempt: unknown, nativeSessionHandle: unknown) {
  if (!isWorkIdentity(identity)) throw new Error('initial source continuation: identity is invalid');

  if (!isNumberValue(attempt) || !Number.isSafeInteger(attempt) || attempt <= 0)
    throw new Error('initial source continuation: attempt is invalid');

  if (
    !isStringValue(nativeSessionHandle) ||
    nativeSessionHandle.length === 0 ||
    nativeSessionHandle.length > 256 ||
    nativeSessionHandle.trim() !== nativeSessionHandle ||
    /\p{Cc}/u.test(nativeSessionHandle)
  )
    throw new Error('initial source continuation: native session handle is invalid');

  return { identity, attempt, nativeSessionHandle };
}

function loadBoundProject(root: string, identity: WorkIdentity) {
  const config = loadRuntimeConfig(root);
  requireInitial(
    config.repository.repository_id === identity.repository_id,
    'current project configuration selects a different repository',
  );
  const project = loadProjectSetContext(root, config, identity.repository_id, identity.project_ids);
  requireInitial(
    same(
      {
        repository_id: project.repository_id,
        project_ids: project.project_ids,
        integrations_digest: project.integrations_digest,
        work_id: identity.work_id,
      },
      identity,
    ),
    'current project configuration differs from the request identity',
  );

  return { config, project };
}

type UncheckedSourceEntry = {
  readonly path?: unknown;
  readonly exists?: unknown;
  readonly bytes?: unknown;
  readonly sha256?: unknown;
};

function validEntryContent(entry: UncheckedSourceEntry) {
  if (!entry.exists) return entry.bytes === null && entry.sha256 === null;

  return (
    isNumberValue(entry.bytes) &&
    Number.isSafeInteger(entry.bytes) &&
    entry.bytes >= 0 &&
    isStringValue(entry.sha256) &&
    SHA256_HEX.test(entry.sha256)
  );
}

function isScopedSourceEntries(value: unknown): value is ScopedSourceSnapshot['entries'] {
  if (!Array.isArray(value)) return false;
  let priorPath: string | null = null;

  for (let index = 0; index < value.length; index++) {
    const entry: unknown = value[index];

    if (
      !exactKeys(entry, ['path', 'exists', 'bytes', 'sha256']) ||
      !validEntryPath(entry) ||
      !isBooleanValue(entry.exists) ||
      (priorPath !== null && priorPath >= entry.path) ||
      !validEntryContent(entry)
    )
      return false;
    priorPath = entry.path;
  }

  return true;
}

function validEntryPath(entry: UncheckedSourceEntry): entry is UncheckedSourceEntry & { path: string } {
  return (
    isStringValue(entry.path) &&
    !entry.path.includes('\\') &&
    !entry.path.startsWith('/') &&
    entry.path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

function isScopedSourceSnapshot(value: unknown): value is ScopedSourceSnapshot {
  if (
    !exactKeys(value, ['schema', 'entries', 'digest']) ||
    value.schema !== 'ScopedSourceSnapshot/v1' ||
    !isStringValue(value.digest) ||
    !SHA256_HEX.test(value.digest) ||
    !isScopedSourceEntries(value.entries)
  )
    return false;

  return value.digest === canonicalJsonDigest({ schema: value.schema, entries: value.entries });
}

type UncheckedJournal = {
  readonly schema?: unknown;
  readonly workspace_id?: unknown;
  readonly work_id?: unknown;
  readonly attempt?: unknown;
  readonly run_id?: unknown;
  readonly step_id?: unknown;
  readonly items?: unknown;
  readonly completed?: unknown;
  readonly corrective_execution?: unknown;
  readonly research_wave_exposure?: unknown;
  readonly source_scope?: unknown;
};

function validJournalKeys(value: UncheckedJournal) {
  const required = ['schema', 'workspace_id', 'work_id', 'attempt', 'run_id', 'step_id', 'items', 'completed'];
  const allowed = [...required, 'corrective_execution', 'source_scope', 'research_wave_exposure'];

  return required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => allowed.includes(key));
}

function validJournalRun(value: UncheckedJournal) {
  return (
    value.schema === 'MastraSessionLedger/v1' &&
    isStringValue(value.workspace_id) &&
    isStringValue(value.work_id) &&
    isNumberValue(value.attempt) &&
    Number.isSafeInteger(value.attempt) &&
    value.attempt > 0 &&
    isStringValue(value.run_id) &&
    value.run_id.length > 0 &&
    value.step_id === 'wave-0'
  );
}

function hasNoJournalProgress(value: UncheckedJournal) {
  return (
    Array.isArray(value.completed) &&
    value.completed.length === 0 &&
    (value.corrective_execution === undefined || value.corrective_execution === null) &&
    value.research_wave_exposure === undefined &&
    (value.source_scope === undefined || value.source_scope === null || isScopedSourceSnapshot(value.source_scope))
  );
}

function isInitialUnissuedJournal(value: unknown): value is MastraSessionLedgerState {
  if (!isPlainRecord(value)) return false;

  if (
    !validJournalKeys(value) ||
    !validJournalRun(value) ||
    !Array.isArray(value.items) ||
    value.items.length !== 1 ||
    !hasNoJournalProgress(value)
  )
    return false;

  return isUnissuedRequest(value.items);
}

function isUnissuedRequest(items: readonly unknown[]) {
  const item = items[0];

  if (!exactKeys(item, ['request', 'issue_id', 'observation']) || item.issue_id !== null || item.observation !== null)
    return false;

  try {
    return same(parseSessionBridgeRequest(item.request), item.request);
  } catch {
    return false;
  }
}

function readCurrentState(store: HostStateStore, identity: WorkIdentity): InitialSourceContinuationState {
  const captured = store.readWorkSessionSnapshot(identity);
  const host = captured.host;
  const journal = captured.journal;

  if (
    !host.work ||
    !host.ledger ||
    !host.workVersion ||
    !host.ledgerVersion ||
    !Number.isSafeInteger(host.maintenanceGeneration) ||
    !journal ||
    !isInitialUnissuedJournal(journal.state) ||
    journal.attempt !== journal.state.attempt
  )
    throw new Error('initial source continuation: current Work, Ledger or Journal is unavailable');

  return {
    work: host.work,
    ledger: host.ledger,
    journal: journal.state,
    workVersion: host.workVersion,
    ledgerVersion: host.ledgerVersion,
    journalVersion: journal.version,
    maintenanceGeneration: host.maintenanceGeneration,
  };
}

type CurrentInspection = {
  root: string;
  access: SafeRepositoryAccess;
  identity: WorkIdentity;
  attempt: number;
  nativeSessionHandle: string;
  state: InitialSourceContinuationState;
  requestPath: string;
  requestBytes: Buffer;
  expectedRequest?: InitialSourceContinuationRequest;
};

type CurrentWork = InitialSourceContinuationState['work'];

type BoundConfig = ReturnType<typeof loadRuntimeConfig>;

function readRetainedIntake({ root, access, nativeSessionHandle }: CurrentInspection, work: CurrentWork) {
  const intakeReferences = work.artifacts.filter((reference) => reference.artifact_id === 'local-session-intake');
  const intakeReference = intakeReferences[0];
  requireInitial(
    intakeReferences.length === 1 &&
      intakeReference?.stage_id === 'intake' &&
      intakeReference.schema === 'VidaLocalSessionIntake/v1',
    'the exact retained local session intake is unavailable',
  );
  const intakeBytes = readBoundedBytes(access, intakeReference.path, 'protected local session intake', 32768);
  const intakeSha256 = sha256(intakeBytes);
  requireInitial(intakeSha256 === intakeReference.sha256, 'protected local session intake changed');
  const intakeRecord = parsePlainJson(intakeBytes, 'protected local session intake');
  requireInitial(
    intakeRecord.schema === 'VidaLocalSessionIntake/v1' &&
      intakeRecord.native_session_handle === nativeSessionHandle &&
      intakeRecord.scope_path === work.contracts.scope.path &&
      intakeRecord.acceptance_path === work.contracts.acceptance.path &&
      isStringValue(intakeRecord.source_authorization_path) &&
      intakeRecord.source_authorization_path.length > 0,
    'protected intake does not bind the original owner and accepted contracts',
  );
  const admittedIntake = readAdmittedSessionIntakeForWork(root, work);
  requireInitial(
    admittedIntake.native_session_handle === nativeSessionHandle &&
      same(admittedIntake.work_item, intakeRecord.work_item) &&
      same(admittedIntake.runtime_code_paths, intakeRecord.runtime_code_paths),
    'retained intake identity or accepted work item differs',
  );

  return {
    intakeReference,
    intakeSha256,
    admittedIntake,
    sourceAuthorizationPath: intakeRecord.source_authorization_path,
  };
}

function requireAcceptedContracts(access: SafeRepositoryAccess, work: CurrentWork) {
  requireInitial(
    work.contracts.scope.schema === 'ImplementationScope/v1' &&
      work.contracts.acceptance.schema === 'AcceptanceManifest/v1',
    'accepted Scope or Acceptance contract is unavailable',
  );

  const scopeBytes = readBoundedBytes(
    access,
    work.contracts.scope.path,
    'protected accepted Scope',
    MAX_CANONICAL_BYTES,
  );

  const acceptanceBytes = readBoundedBytes(
    access,
    work.contracts.acceptance.path,
    'protected accepted Acceptance',
    MAX_CANONICAL_BYTES,
  );

  requireInitial(
    sha256(scopeBytes) === work.contracts.scope.sha256 && sha256(acceptanceBytes) === work.contracts.acceptance.sha256,
    'accepted Scope or Acceptance bytes changed',
  );
}

function readRetainedPermission(
  { root, identity, attempt, nativeSessionHandle }: CurrentInspection,
  work: CurrentWork,
  sourceAuthorizationPath: string,
) {
  const approvals = work.lifecycle.references.filter(
    (reference) =>
      reference.kind === 'execution_approval' &&
      reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      reference.decision === 'approved' &&
      reference.disposition === 'current',
  );

  const sourceAuthorizationReference = approvals[0];
  requireInitial(
    approvals.length === 1 && sourceAuthorizationReference !== undefined,
    'the original Source permission is missing or ambiguous',
  );

  requireInitial(
    sourceAuthorizationReference.path === sourceAuthorizationPath &&
      sourceAuthorizationReference.scope_id === work.binding.scope_id &&
      sourceAuthorizationReference.source_revision === work.binding.work_source_revision,
    'the retained Source permission does not bind the original intake and scope',
  );
  const sourceAuthorization = readLocalSourceWriteAuthorization(root, sourceAuthorizationReference.path);
  const authority = sourceAuthorization.authorization;

  const matchesOwner = () =>
    sourceAuthorization.sha256 === sourceAuthorizationReference.sha256 &&
    authority.action === 'source.write' &&
    authority.work_id === identity.work_id &&
    authority.attempt === attempt &&
    authority.native_session_handle === nativeSessionHandle;

  requireInitial(
    matchesOwner() &&
      authority.scope_digest === work.binding.work_source_revision &&
      authority.config_digest === work.binding.config_digest &&
      authority.workflow_id === work.binding.workflow_id &&
      authority.user_instruction_ref === sourceAuthorizationReference.record_id &&
      sourceAuthorizationReference.principal === 'local-session:' + canonicalJsonDigest(nativeSessionHandle) &&
      same(
        [...authority.implementation_paths].sort(compareText),
        [...work.binding.implementation_paths].sort(compareText),
      ),
    'the original attributable Source permission or its binding changed',
  );

  return { sourceAuthorizationReference, sourceAuthorizationSha256: sourceAuthorization.sha256 };
}

function observeSourceBridge({ access, expectedRequest, state }: CurrentInspection, work: CurrentWork) {
  const { journal } = state;
  const sourcePaths = [...work.lifecycle.scope.allowed_paths].sort(compareText);
  const currentSourceScope = snapshotDeclaredSources(access, sourcePaths);
  requireInitial(
    journal.source_scope && journal.source_scope.digest === work.binding.work_source_revision,
    'original Journal Source scope is unavailable',
  );
  const sourceChanges = compareScopedSourceSnapshots(journal.source_scope, currentSourceScope);
  const documentationPaths = new Set(work.lifecycle.scope.documentation_paths ?? []);
  requireInitial(
    sourceChanges.length > 0 && sourceChanges.every((change) => documentationPaths.has(change.path)),
    'current Source changes are not limited to accepted documentation paths',
  );
  validateContinuationSourceChangePaths(work, sourceChanges);
  const authorizedSourceChanges = expectedRequest?.authorizedSourceChanges ?? sourceChanges;
  requireInitial(
    same(sourceChanges, authorizedSourceChanges),
    'current Source changes differ from the frozen accepted documentation bridge',
  );
  validateCurrentSourceScopeBridge({
    original: journal.source_scope,
    current: currentSourceScope,
    authorizedChanges: authorizedSourceChanges,
  });

  return { currentSourceScope, sourceChanges, originalScopeDigest: journal.source_scope.digest };
}

function selectInitialRun(work: CurrentWork, config: BoundConfig, selection: WorkItemSelection) {
  const lifecycleRisk = work.lifecycle.risk;
  const runId = work.execution.run_id;

  if (!isStringValue(runId) || runId.length === 0)
    throw new Error('initial source continuation: original run ID is unavailable');

  if (lifecycleRisk !== 'low' && lifecycleRisk !== 'medium' && lifecycleRisk !== 'high')
    throw new Error('initial source continuation: original lifecycle risk is unavailable');
  requireInitial(
    selectWorkflow(config, selection).workflow_id === work.binding.workflow_id,
    'current project configuration no longer selects the original workflow',
  );

  return { selection, runId, lifecycleRisk } as const;
}

function observeInitialEngine(
  { root, identity, attempt, state }: CurrentInspection,
  config: BoundConfig,
  run: ReturnType<typeof selectInitialRun>,
  bridge: ReturnType<typeof observeSourceBridge>,
) {
  const { work, journal } = state;
  const { selection, runId, lifecycleRisk } = run;
  const { currentSourceScope, originalScopeDigest } = bridge;

  const priorEngineSnapshot = readSessionEngineSnapshot({
    repositoryRoot: root,
    config,
    selection,
    context: {
      work_id: identity.work_id,
      attempt,
      scope_digest: originalScopeDigest,
    },
    workflowId: work.binding.workflow_id,
    runId,
    lifecycleRisk,
  });

  requireInitial(
    priorEngineSnapshot &&
      priorEngineSnapshot.run_id === runId &&
      priorEngineSnapshot.status === 'suspended' &&
      priorEngineSnapshot.step_id === 'wave-0' &&
      same(
        priorEngineSnapshot.requests,
        journal.items.map((item) => item.request),
      ),
    'retained initial engine snapshot differs from the original unissued Journal',
  );

  const currentInitialRequest = projectCurrentInitialSourceRequest({
    repositoryRoot: root,
    config,
    selection,
    workId: identity.work_id,
    attempt,
    workflowId: work.binding.workflow_id,
    runId,
    currentSourceScope,
  });

  return { priorEngineSnapshot, currentInitialRequest };
}

function requireInspectedRequest(
  { expectedRequest, state }: CurrentInspection,
  config: BoundConfig,
  current: InitialSourceContinuationVerifiedCurrent,
  sourceChanges: ReturnType<typeof observeSourceBridge>['sourceChanges'],
) {
  if (!expectedRequest) return;
  validateInitialSourceContinuationRequest(expectedRequest, state, config);
  requireInitial(
    expectedRequest.configDigest === current.configDigest &&
      expectedRequest.currentRuntimeCodeDigest === current.currentRuntimeCodeDigest &&
      same(expectedRequest.currentSourceScope, current.currentSourceScope) &&
      same(expectedRequest.authorizedSourceChanges, sourceChanges) &&
      same(expectedRequest.sourceAuthorizationReference, current.sourceAuthorizationReference) &&
      expectedRequest.sourceAuthorizationSha256 === current.sourceAuthorizationSha256 &&
      same(expectedRequest.priorEngineSnapshot, current.priorEngineSnapshot) &&
      same(expectedRequest.currentInitialRequest, current.currentInitialRequest),
    'current config, runtime, Source, permission, intake, engine or request differs from inspection',
  );
}

function observeVerifiedCurrent(input: CurrentInspection) {
  const { root, identity, state, access, requestPath, requestBytes } = input;
  const { work, ledger, journal } = state;
  requireInitial(work && ledger && journal, 'current Host state is incomplete');
  const { config } = loadBoundProject(root, identity);
  const configDigest = runtimeConfigDigest(config);
  requireInitial(
    configDigest === work.binding.config_digest,
    'current project configuration differs from the original Work',
  );
  const { intakeReference, intakeSha256, admittedIntake, sourceAuthorizationPath } = readRetainedIntake(input, work);
  requireAcceptedContracts(access, work);
  const permission = readRetainedPermission(input, work, sourceAuthorizationPath);
  const runtimePaths = runtimePackageCodePaths(config.runtime.bundle);
  const runtimeSnapshot = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, runtimePaths);
  const bridge = observeSourceBridge(input, work);
  const { currentSourceScope, sourceChanges } = bridge;
  const run = selectInitialRun(work, config, parseWorkItemSelection(admittedIntake.work_item, work.binding.team_id));
  const engine = observeInitialEngine(input, config, run, bridge);

  const verifiedCurrent = {
    configDigest,
    currentRuntimeCodeDigest: runtimeSnapshot.digest,
    currentSourceScope,
    ...permission,
    intakeReference,
    intakeSha256,
    ...engine,
  };

  requireInspectedRequest(input, config, verifiedCurrent, sourceChanges);
  requireInitial(
    access.readBytes(requestPath, 'initial source continuation request stability').equals(requestBytes),
    'request bytes changed during continuation inspection',
  );

  return { config, sourceChanges, verifiedCurrent };
}

function receiptResult(
  status: 'initial_source_continuation_already_ready' | 'initial_source_continuation_applied',
  receipt: InitialSourceContinuationReceipt,
) {
  return {
    status,
    continuation_id: receipt.continuation_id,
    request_digest: receipt.request_digest,
    work_version: receipt.work_version,
    ledger_version: receipt.ledger_version,
    journal_version: receipt.journal_version,
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  };
}

function parseContinuationArguments(args: readonly string[]) {
  const mode = args[1];
  const root = args[3];
  const requestArgument = args[5];

  if (
    args.length !== 6 ||
    args[0] !== '--mode' ||
    args[2] !== '--project-root' ||
    args[4] !== '--request' ||
    !isStringValue(mode) ||
    !isStringValue(root) ||
    !isStringValue(requestArgument)
  )
    throw new Error('initial source continuation: usage: --mode inspect|apply --project-root ABS --request REL');

  return { mode, root, requestArgument };
}

export function continueInitialSource(args: readonly string[]) {
  const { mode, root, requestArgument } = parseContinuationArguments(args);
  const inspecting = mode === 'inspect';

  if (!inspecting && mode !== 'apply') throw new Error('initial source continuation: mode must be inspect or apply');
  validateRoot(root);
  const requestPath = validateRelativeRequestPath(requestArgument);
  const access = requireSafeRepositoryAccess(root);

  const requestBytes = readBoundedBytes(
    access,
    requestPath,
    'initial source continuation request',
    inspecting ? 32768 : MAX_CANONICAL_BYTES,
  );

  const input = freezeJsonValue(parsePlainJson(requestBytes, 'initial source continuation request'));

  const { identity, attempt, nativeSessionHandle } = validateIdentity(
    input.identity,
    input.attempt,
    input.nativeSessionHandle,
  );

  if (inspecting) {
    requireInitial(
      exactKeys(input, ['identity', 'attempt', 'nativeSessionHandle']),
      'inspection accepts only identity, attempt and nativeSessionHandle',
    );
  } else {
    requireInitial(
      input.schema === 'InitialSourceContinuationRequest/v1',
      'apply requires the typed request returned by inspect',
    );
  }

  const { config } = loadBoundProject(root, identity);
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const hostFile = sessionHandoffDatabasePath(root, config);
  assertCliWorkspaceDatabaseFile(access, hostFile);
  const database = openCliWorkspaceDatabase(root, hostFile, workspaceId, inspecting);

  try {
    const store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root);
    const retained = store.readInitialSourceContinuationReceipt(identity, attempt);

    if (retained) {
      const receipt = validateInitialSourceContinuationReceipt(retained);
      requireInitial(
        same(receipt.request.identity, identity) &&
          receipt.request.attempt === attempt &&
          receipt.request.nativeSessionHandle === nativeSessionHandle,
        'retained continuation belongs to another request',
      );

      if (!inspecting)
        requireInitial(same(receipt.request, input), 'a different request already owns this continuation');
      requireInitial(
        access.readBytes(requestPath, 'initial source continuation request stability').equals(requestBytes),
        'request bytes changed during receipt inspection',
      );

      return receiptResult('initial_source_continuation_already_ready', receipt);
    }

    if (inspecting) {
      const state = readCurrentState(store, identity);

      const observed = observeVerifiedCurrent({
        root,
        access,
        identity,
        attempt,
        nativeSessionHandle,
        state,
        requestPath,
        requestBytes,
      });

      const request: InitialSourceContinuationRequest = {
        schema: 'InitialSourceContinuationRequest/v1',
        identity,
        attempt,
        nativeSessionHandle,
        expectedWork: state.workVersion,
        expectedLedger: state.ledgerVersion,
        expectedJournal: state.journalVersion,
        expectedMaintenanceGeneration: state.maintenanceGeneration,
        configDigest: observed.verifiedCurrent.configDigest,
        priorRuntimeCodeDigest: state.work.binding.runtime_code_digest,
        currentRuntimeCodeDigest: observed.verifiedCurrent.currentRuntimeCodeDigest,
        currentSourceScope: observed.verifiedCurrent.currentSourceScope,
        authorizedSourceChanges: observed.sourceChanges,
        sourceAuthorizationReference: observed.verifiedCurrent.sourceAuthorizationReference,
        sourceAuthorizationSha256: observed.verifiedCurrent.sourceAuthorizationSha256,
        priorEngineSnapshot: observed.verifiedCurrent.priorEngineSnapshot,
        currentInitialRequest: observed.verifiedCurrent.currentInitialRequest,
      };

      freezeJsonValue(request);
      validateInitialSourceContinuationRequest(request, state, observed.config);
      requireInitial(
        access.readBytes(requestPath, 'initial source continuation request stability').equals(requestBytes),
        'inspection request bytes changed while deriving the typed request',
      );

      return {
        status: 'initial_source_continuation_ready',
        request,
        next_operation: 'apply',
        rights_granted: false,
        accepted_result: false,
        runtime_acceptance: false,
      };
    }

    const before = readCurrentState(store, identity);
    const request = validateInitialSourceContinuationRequest(input, before, config);

    const verifyApply = (state: InitialSourceContinuationState) => {
      const observed = observeVerifiedCurrent({
        root,
        access,
        identity,
        attempt,
        nativeSessionHandle,
        state,
        requestPath,
        requestBytes,
        expectedRequest: request,
      });

      return observed.verifiedCurrent;
    };

    verifyApply(before);
    const receipt = validateInitialSourceContinuationReceipt(store.continueInitialSource(request, verifyApply));

    return receiptResult('initial_source_continuation_applied', receipt);
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}
