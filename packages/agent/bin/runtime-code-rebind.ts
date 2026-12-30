import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliWorkspaceDatabase,
} from './workspace-database-cli.ts';
import { closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.ts';
import { readWorkspaceMastraSqlRow } from '../src/config/host-persisted-row.ts';
import { parseMastraSessionLedgerState } from '../src/orchestration/mastra-session-ledger-codec.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import {
  loadRuntimeConfig,
  readRuntimePackageResourceBytes,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
  selectWorkflow,
  validateRuntimeConfigRepairTargetBytes,
} from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { selectCorrectiveEvidence, validateWorkSessionBinding } from '../src/orchestration/final-assurance.ts';

import { sessionHandoffDatabasePath, sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import {
  openConfiguredMastraSessionLedger,
  mastraLedgerStatus,
} from '../src/orchestration/persistent-session-handoff.ts';
import { resumePausedLocalWork } from '../src/orchestration/resume-paused-local-work.ts';
import {
  compareRuntimeEndpointSnapshots,
  parseScopedSourceSnapshot,
  snapshotDeclaredSources,
  snapshotRuntimePackageSources,
  snapshotRuntimeManifestSources,
  runtimeEndpointSourceTargets,
} from '../src/orchestration/scoped-source-snapshot.ts';
import { compareScopedSourceSnapshots } from '../src/orchestration/scoped-source-snapshot-comparison.ts';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRequest,
} from '../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../src/orchestration/configured-context.ts';
import { sessionActionsForWave } from '../src/orchestration/session-handoff.ts';
import { compileDevelopmentWorkflow } from '../src/orchestration/workflow-plan.ts';
import {
  deliveredContinuationProofBinding,
  projectHistoricalTerminalReviewAction,
  projectConfiguredFrontierContinuationAction,
  validateClosedConfigTransitionProof,
  validateClosedConfigRebindProof,
  validateContinuationSourceChangePaths,
  validateDeliveredWorkContinuationRequest,
} from '../src/orchestration/delivered-work-continuation.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import {
  readClosedSourceConfigTransition,
  readAppliedRuntimeConfigRebind,
  currentNativeSelfAttestation,
} from './runtime-config-rebind.ts';
import {
  readRetainedUnissuedSessionEngineSnapshot,
  readInitialSourceContinuationSessionEngineSnapshot,
} from '../src/orchestration/session-engine-snapshot.ts';
import { readLocalSourceWriteAuthorization } from '../src/orchestration/local-source-authorization.ts';
import { releaseState, releaseJournalFile } from './local-release-artifacts.ts';
import { releasePath } from '../src/config/local-release-artifacts-boundary.ts';
import {
  validateInitialSourceFrontierCodeRebindRequest,
  validateInitialSourceFrontierCodeRebindVerifiedCurrent,
} from '../src/orchestration/initial-source-frontier-code-rebind.ts';
import { parseWorkItemSelection } from './continue-initial-source.ts';
import { reconcileCliContracts, reconcileExpectedOptions } from './reconcile-cli-contracts.ts';
import {
  parseRuntimeCodeRebindRequest,
  parseRuntimeRebindStateVersion,
} from '../src/orchestration/runtime-code-rebind-contract.ts';
import {
  assertDeliveredContinuationPlanFields,
  assertRuntimeCodeRebindIntake,
  assertRuntimeCodeRebindPlanFields,
} from '../src/config/runtime-code-rebind-boundary.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { sha256Hex as sha, SHA256_HEX as hash } from '../src/contracts/check-primitives.ts';

type AgentRuntimeConfig = import('../src/config/runtime-config.ts').AgentRuntimeConfig;

type SafeRepositoryAccess = import('../src/config/safe-repository-access.ts').SafeRepositoryAccess;

type WorkIdentity = import('../src/host-state.ts').WorkIdentity;

type RuntimeCodeRebindRequest = import('../src/host-state.ts').RuntimeCodeRebindRequest;

type DeliveredWorkContinuationRequest =
  import('../src/orchestration/delivered-work-continuation.ts').DeliveredWorkContinuationRequest;

type RuntimeCodeRebindVerifier = import('../src/host-state.ts').RuntimeCodeRebindVerifier;

type MastraSessionLedgerState = import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerState;

type ScopedSourceEntry = import('../src/orchestration/scoped-source-snapshot.ts').ScopedSourceEntry;

type CommittedSourceChange = { readonly path: string; readonly after: ScopedSourceEntry };

type InitialSourceFrontierCodeRebindState =
  import('../src/orchestration/initial-source-frontier-code-rebind.ts').InitialSourceFrontierCodeRebindState;

type InitialSourceFrontierCodeRebindRequest =
  import('../src/orchestration/initial-source-frontier-code-rebind.ts').InitialSourceFrontierCodeRebindRequest;

type InitialSourceFrontierCodeRebindVerifiedCurrent =
  import('../src/orchestration/initial-source-frontier-code-rebind.ts').InitialSourceFrontierCodeRebindVerifiedCurrent;

type InitialSourceFrontierCodeRebindReceipt =
  import('../src/orchestration/initial-source-frontier-code-rebind.ts').InitialSourceFrontierCodeRebindReceipt;

type SqliteDatabase = import('bun:sqlite').Database;

type RuntimeCodeRebindIntakeWorkItem =
  import('../src/config/runtime-code-rebind-boundary.ts').RuntimeCodeRebindIntakeWorkItem;

type RuntimeCodeRebindKey = string;

type RuntimeCodeRebindArgs = Record<RuntimeCodeRebindKey, string>;

type ParsedRuntimeCodeRebindArgs = RuntimeCodeRebindArgs & {
  '--mode': string;
  '--project-root': string;
  '--repair-id': string;
};

const runtimeCodeRebindKeys: ReadonlySet<string> = declaredRuntimeCodeOptions();

function declaredRuntimeCodeOptions(): ReadonlySet<string> {
  const byBasis = reconcileCliContracts['runtime-code']?.optionsByBasisMode;
  requireRebind(byBasis, 'runtime-code command contract is missing');

  return new Set(Object.values(byBasis).flatMap((byMode) => Object.values(byMode).flat()));
}

function isRuntimeCodeRebindKey(value: string): value is RuntimeCodeRebindKey {
  return runtimeCodeRebindKeys.has(value);
}

type InitialSourceFrontierPlan = {
  schema: 'InitialSourceFrontierCodeRebindPlan/v1';
  repair_id: string;
  request: InitialSourceFrontierCodeRebindRequest;
  endpoint_proof: InitialSourceFrontierCodeRebindVerifiedCurrent;
  digest: string;
};

type DeliveredContinuationProof =
  import('../src/orchestration/delivered-work-continuation.ts').DeliveredContinuationProof;

type RuntimeCodeRebindPlan = {
  schema: 'VidaRuntimeCodeRebindPlan/v1';
  repair_id: string;
  actor: string;
  timestamp: string;
  runtime_code_paths: readonly string[];
  lease_transition: 'resume_paused' | 'already_active';
  request: RuntimeCodeRebindRequest;
  digest: string;
};

type DeliveredContinuationPlan = {
  schema: 'VidaDeliveredWorkContinuationPlan/v1';
  repair_id: string;
  actor: string;
  timestamp: string;
  source_transition_id: string;
  runtime_code_paths: readonly string[];
  request: DeliveredWorkContinuationRequest;
  digest: string;
};

type ConfiguredFrontierPlanInput = {
  database: SqliteDatabase;
  root: string;
  config: AgentRuntimeConfig;
  workspaceId: string;
  projectIds: readonly string[];
  workId: string;
  attempt: number;
  nativeHandle: string;
  repairId: string;
  actor: string;
  timestamp: string;
  sourceTransitionId: string;
  ownerNoCallPointer: string;
  parentManifestRef: string;
  successorManifestRef: string;
  systemUpdateRef: string;
  sourceCorrectionRef: string;
};

type DeliveredContinuationPlanInput = Omit<
  ConfiguredFrontierPlanInput,
  'parentManifestRef' | 'successorManifestRef' | 'systemUpdateRef' | 'sourceCorrectionRef'
> & { actionId: string; issueId: string; forwardOperationId: string };

type RebindIntake = {
  schema: string;
  native_session_handle: string;
  work_item: {
    canonical_kind: string;
    intent: string;
    project_id: string;
    risk_flags: readonly string[];
    labels: readonly string[];
  };
  runtime_code_paths?: readonly string[];
  source_authorization_path: string;
};

type RuntimeEndpointIntake = {
  work_item: unknown;
  runtime_code_paths?: readonly string[];
  native_session_handle: string;
} & Partial<Pick<RebindIntake, 'schema' | 'source_authorization_path'>>;

function requireRebind(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(`vida runtime-code rebind: ${message}`);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters anti-slop/no-unsafe-dictionary-type -- boundary gate for records without an owning schema; callers validate what they consume.
function rebindRecord(value: unknown, message: string): Record<string, unknown> {
  requireRebind(isPlainRecord(value), message);

  return value;
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => isStringValue(entry));
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- runtime-path validation for historical intake values without an owning schema.
function requiredStringArray(value: unknown, message: string): string[] {
  if (!stringArray(value)) throw new Error(`vida runtime-code rebind: ${message}`);

  return value;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- sqlite row boundary: driver values arrive unvalidated; this is the row gate.
function sqlitePayloadRow(value: unknown, label: string): { payload: string; digest: string } | null {
  if (value === null || value === undefined) return null;
  const row = rebindRecord(value, `${label} row is invalid`);
  requireRebind(isStringValue(row.payload) && isStringValue(row.digest), `${label} row fields are invalid`);

  return { payload: row.payload, digest: row.digest };
}

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- generic record view of parsed JSON payloads; each caller validates the fields it consumes.
function parsedRecord(payload: string, label: string): Record<string, unknown> {
  return rebindRecord(JSON.parse(payload), `${label} payload is invalid`);
}

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- field gate over generic records without an owning schema.
function requiredStringField(value: Record<string, unknown>, key: string, label: string) {
  const field = value[key];
  requireRebind(isStringValue(field), `${label} is invalid`);

  return field;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- pure existence probe for sqlite row presence; returns boolean with no value contract.
function sqliteRowExists(value: unknown): boolean {
  return value !== null && value !== undefined;
}

function parseRebindWorkItem(value: RuntimeCodeRebindIntakeWorkItem): RebindIntake['work_item'] {
  // Acceptance is owned by the compiled intake validator; this only copies the validated work item.
  return { ...value };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary parser: intake arrives as unvalidated JSON parsed from disk.
function parseRebindIntake(value: unknown): RebindIntake {
  const record = rebindRecord(value, 'protected local intake shape invalid');
  assertRuntimeCodeRebindIntake(record);

  const result: RebindIntake = {
    ...record,
    schema: record.schema,
    native_session_handle: record.native_session_handle,
    source_authorization_path: record.source_authorization_path,
    work_item: parseRebindWorkItem(record.work_item),
  };

  if (record.runtime_code_paths !== undefined) Object.assign(result, { runtime_code_paths: record.runtime_code_paths });

  return result;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary parser: the frozen plan arrives as unvalidated JSON parsed from disk.
function parseRuntimeCodeRebindPlan(value: unknown): RuntimeCodeRebindPlan {
  const record = rebindRecord(value, 'frozen plan shape invalid');
  assertRuntimeCodeRebindPlanFields(record);
  const request = parseRuntimeCodeRebindRequest(record.request);

  const plan = {
    schema: 'VidaRuntimeCodeRebindPlan/v1',
    repair_id: record.repair_id,
    actor: record.actor,
    timestamp: record.timestamp,
    runtime_code_paths: record.runtime_code_paths,
    lease_transition: record.lease_transition,
    request,
    digest: record.digest,
  } satisfies RuntimeCodeRebindPlan;

  return plan;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary parser: the delivered plan arrives as unvalidated JSON parsed from disk.
function parseDeliveredContinuationPlan(value: unknown): DeliveredContinuationPlan {
  const record = rebindRecord(value, 'delivered continuation plan shape invalid');
  assertDeliveredContinuationPlanFields(record);

  const plan = {
    schema: 'VidaDeliveredWorkContinuationPlan/v1',
    repair_id: record.repair_id,
    actor: record.actor,
    timestamp: record.timestamp,
    source_transition_id: record.source_transition_id,
    runtime_code_paths: record.runtime_code_paths,
    request: validateDeliveredWorkContinuationRequest(record.request),
    digest: record.digest,
  } satisfies DeliveredContinuationPlan;

  return plan;
}

const identifier = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const planPath = (id: string) => `.agent/work/${id}/runtime-code-rebind-plan.v1.json`;

const initialSourceFrontierPlanPath = (id: string) =>
  `.agent/work/${id}/initial-source-frontier-code-rebind-plan.v1.json`;

const deliveredContinuationPlanPath = (id: string) => `.agent/work/${id}/delivered-work-continuation-plan.v1.json`;

function runtimeCodeOption(values: RuntimeCodeRebindArgs, key: string): string {
  return values[key] ?? '';
}

function requiredRuntimeCodeOption(values: RuntimeCodeRebindArgs, key: RuntimeCodeRebindKey): string {
  const value = values[key];
  requireRebind(value !== undefined && value.length > 0, `required option ${key} is missing`);

  return value;
}

function pairedRebindOptions(args: readonly string[]) {
  requireRebind(args.length % 2 === 0, 'arguments must be paired');
  const values: RuntimeCodeRebindArgs = {};
  Object.setPrototypeOf(values, null);

  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    requireRebind(
      key !== undefined &&
        isRuntimeCodeRebindKey(key) &&
        value !== undefined &&
        value.length > 0 &&
        !Object.hasOwn(values, key),
      'arguments invalid',
    );
    values[key] = value;
  }

  return values;
}

function parse(args: readonly string[]): ParsedRuntimeCodeRebindArgs {
  const values = pairedRebindOptions(args);

  const mode = runtimeCodeOption(values, '--mode'),
    root = runtimeCodeOption(values, '--project-root'),
    repairId = runtimeCodeOption(values, '--repair-id');

  requireRebind(
    values['--kind'] === 'runtime-code' &&
      (['inspect', 'plan', 'apply', 'resume'].includes(mode) ||
        (values['--basis'] === 'execution-continuation' && mode === 'refresh')) &&
      path.isAbsolute(root) &&
      path.resolve(root) === root &&
      identifier.test(repairId),
    'kind, mode, root or repair ID invalid',
  );
  const expected = reconcileExpectedOptions('runtime-code', mode, values);
  requireRebind(
    expected !== undefined && JSON.stringify(Object.keys(values).sort()) === JSON.stringify([...expected].sort()),
    'missing or unexpected arguments',
  );

  return { ...values, '--mode': mode, '--project-root': root, '--repair-id': repairId };
}

function trustedDatabase(
  root: string,
  config: AgentRuntimeConfig,
  workspaceId: string,
  readonly: boolean,
): SqliteDatabase {
  const access = requireSafeRepositoryAccess(root);
  access.assertDirectory(config.control.work_root, 'runtime-code rebind work root');
  const relative = sessionHandoffDatabaseRelativePath(config);
  requireRebind(access.fileExists(relative, 'runtime-code rebind database'), 'database absent or unsafe');
  const file = sessionHandoffDatabasePath(root, config);
  const stat = lstatSync(file);
  requireRebind(
    stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1,
    'database must be a single-link regular file',
  );

  return openCliWorkspaceDatabase(root, file, workspaceId, readonly);
}

type ValidatedJson = { bytes: ReturnType<SafeRepositoryAccess['readBytes']>; value: unknown };

function validatedJson(access: SafeRepositoryAccess, relative: string, label: string): ValidatedJson {
  const bytes = access.readBytes(relative, label);
  requireRebind(bytes.length <= 8 * 1024 * 1024, `${label} exceeds bound`);

  return { bytes, value: JSON.parse(bytes.toString('utf8')) };
}

function validCommittedChangeList(changes: unknown): boolean {
  return Array.isArray(changes) && changes.length <= 1024;
}

function validCommittedEndpoint(entry: ScopedSourceEntry) {
  return entry.exists
    ? isNumberValue(entry.bytes) &&
        Number.isSafeInteger(entry.bytes) &&
        entry.bytes >= 0 &&
        entry.bytes <= 8 * 1024 * 1024 &&
        isStringValue(entry.sha256) &&
        hash.test(entry.sha256)
    : entry.bytes === null && entry.sha256 === null;
}

function committedEndpoint(entries: ReadonlyMap<string, ScopedSourceEntry>, relative: string): ScopedSourceEntry {
  const entry = entries.get(relative);
  requireRebind(entry, 'committed Source path is absent from the selected scope');

  return entry;
}

function validCommittedPath(relative: string) {
  return (
    relative.length > 0 &&
    relative.length <= 512 &&
    !relative.startsWith('/') &&
    !/^[A-Za-z]:/.test(relative) &&
    !/[\\\p{Cc}]/u.test(relative) &&
    relative.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function committedEntries(changes: readonly CommittedSourceChange[]) {
  const selected = new Map<string, ScopedSourceEntry>();

  for (const change of changes) {
    const entry = change?.after;
    requireRebind(
      entry &&
        isStringValue(change.path) &&
        change.path === entry.path &&
        validCommittedPath(change.path) &&
        isBooleanValue(entry.exists) &&
        validCommittedEndpoint(entry),
      'committed Source entry is invalid',
    );
    requireRebind(
      !selected.has(change.path) || canonicalJsonDigest(selected.get(change.path)) === canonicalJsonDigest(entry),
      'committed Source path has conflicting endpoint bytes',
    );
    selected.set(change.path, entry);
  }

  requireRebind(selected.size <= 512, 'committed Source scope exceeds its bound');

  return selected;
}

function committedReader(root: string, commit: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' });

  const git = (args: readonly string[], input?: string | Uint8Array): Buffer => {
    const result = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', '-C', root, ...args], {
      windowsHide: true,
      encoding: null,
      input,
      env,
      timeout: 30000,
      maxBuffer: 65 * 1024 * 1024,
    });

    requireRebind(
      !result.error && result.signal === null && result.status === 0,
      'local committed Source reader failed',
    );

    return result.stdout;
  };

  const observedRoot = path.resolve(git(['rev-parse', '--show-toplevel']).toString('utf8').trim());
  requireRebind(
    process.platform === 'win32'
      ? observedRoot.toLowerCase() === path.resolve(root).toLowerCase()
      : observedRoot === path.resolve(root),
    'committed Source repository root differs',
  );
  requireRebind(git(['cat-file', '-t', commit]).toString('ascii').trim() === 'commit', 'Source object is not a commit');

  return git;
}

type CommittedReader = ReturnType<typeof committedReader>;

function verifyCommittedPaths(
  git: CommittedReader,
  commit: string,
  selected: ReadonlyMap<string, ScopedSourceEntry>,
  paths: readonly string[],
) {
  const found = new Set<string>();

  for (const record of git(['ls-tree', '-rz', '--full-tree', commit, '--', ...paths])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)) {
    const separator = record.indexOf('\t'),
      relative = record.slice(separator + 1),
      metadata = record.slice(0, separator).split(' ');

    requireRebind(
      separator > 0 &&
        selected.has(relative) &&
        !found.has(relative) &&
        metadata[1] === 'blob' &&
        ['100644', '100755'].includes(metadata[0] ?? ''),
      'committed Source path is not an exact regular blob',
    );
    found.add(relative);
  }

  requireRebind(
    paths.every((relative) => found.has(relative) === committedEndpoint(selected, relative).exists),
    'committed Source existence differs',
  );
}

function committedBlob(stream: Buffer, offset: number, entry: ScopedSourceEntry) {
  const end = stream.indexOf(10, offset);
  requireRebind(end >= offset, 'committed Source blob header is absent');

  const header = stream.subarray(offset, end).toString('ascii').split(' '),
    size = Number(header[2]);

  requireRebind(
    header.length === 3 && header[1] === 'blob' && size === entry.bytes && Number.isSafeInteger(size) && size >= 0,
    'committed Source blob size or type differs',
  );

  return { size, start: end + 1 };
}

function verifyCommittedBytes(
  git: CommittedReader,
  commit: string,
  selected: ReadonlyMap<string, ScopedSourceEntry>,
  present: readonly string[],
) {
  const stream = git(['cat-file', '--batch'], present.map((relative) => commit + ':' + relative + '\n').join(''));

  let offset = 0,
    totalBytes = 0;

  for (const relative of present) {
    const entry = committedEndpoint(selected, relative);
    const { size, start } = committedBlob(stream, offset, entry);
    offset = start;
    totalBytes += size;
    requireRebind(
      totalBytes <= 64 * 1024 * 1024 &&
        offset + size < stream.length &&
        sha(stream.subarray(offset, offset + size)) === entry.sha256 &&
        stream[offset + size] === 10,
      'committed Source bytes differ from the endpoint',
    );
    offset += size + 1;
  }

  requireRebind(offset === stream.length, 'committed Source stream has extra data');
}

/**
 * Source-repository adapter: actual local commit bytes, never remote-publication authority.
 */
export function assertCommittedSourceChanges(root: string, commit: string, changes: readonly CommittedSourceChange[]) {
  requireRebind(
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) && validCommittedChangeList(changes),
    'committed Source proof input is invalid',
  );
  const selected = committedEntries(changes);
  const git = committedReader(root, commit);

  if (selected.size === 0) return { commit, checked_paths: 0, remote_publication_verified: false };
  const paths = [...selected.keys()].sort();
  verifyCommittedPaths(git, commit, selected, paths);
  const present = paths.filter((relative) => committedEndpoint(selected, relative).exists);

  if (present.length) verifyCommittedBytes(git, commit, selected, present);

  return { commit, checked_paths: paths.length, remote_publication_verified: false };
}

function forwardManifestEntries(manifest: { value: unknown }, paths: readonly string[]): ScopedSourceEntry[] {
  requireRebind(
    isPlainRecord(manifest.value) && Array.isArray(manifest.value.files),
    'forward manifest file inventory invalid',
  );
  const files: unknown[] = manifest.value.files;

  return paths.map((relative) => {
    const matches = files.filter((entry) => isPlainRecord(entry) && entry.path === relative);
    const entry = matches[0];
    requireRebind(
      matches.length === 1 &&
        isPlainRecord(entry) &&
        isNumberValue(entry.size) &&
        Number.isSafeInteger(entry.size) &&
        isStringValue(entry.sha256) &&
        hash.test(entry.sha256),
      'runtime path missing from exact forward manifest',
    );

    return { path: relative, exists: true, bytes: entry.size, sha256: entry.sha256 };
  });
}

function forwardLineage(
  root: string,
  operationChain: string,
  paths: readonly string[],
  oldDigest: string,
  newDigest: string,
) {
  const operationIds = operationChain.split(',');
  requireRebind(
    operationIds.length > 0 &&
      operationIds.length <= 4 &&
      operationIds.every((id) => identifier.test(id)) &&
      new Set(operationIds).size === operationIds.length,
    'forward operation chain invalid',
  );
  const access = requireSafeRepositoryAccess(root);

  const operations = operationIds.map((operationId) => {
    const prefix = `.agent/cutover/${operationId}`;
    const intent = validatedJson(access, `${prefix}/forward-intent.v1.json`, 'forward intent').value;
    const parent = validatedJson(access, `${prefix}/parent-payload.manifest.v1.json`, 'parent manifest');
    const successor = validatedJson(access, `${prefix}/successor-payload.manifest.v1.json`, 'successor manifest');
    requireRebind(isPlainRecord(intent), 'forward operation intent invalid');
    requireRebind(
      intent.schema === 'VidaForwardUpdateMaintenance/v1' &&
        intent.operation_id === operationId &&
        intent.old_payload_manifest_sha256 === sha(parent.bytes) &&
        intent.new_payload_manifest_sha256 === sha(successor.bytes),
      'forward operation lineage differs',
    );

    return { parent, successor };
  });

  requireRebind(
    operations.every((operation, index) => {
      if (index === 0) return true;
      const previous = operations[index - 1];
      requireRebind(previous, 'forward operation predecessor is missing');

      return sha(previous.successor.bytes) === sha(operation.parent.bytes);
    }),
    'forward operations do not form one exact manifest chain',
  );

  const first = operations[0],
    last = operations.at(-1);

  requireRebind(first, 'forward operation manifest chain is empty');
  requireRebind(last, 'forward operation manifest chain is empty');
  const parent = first.parent;
  const successor = last.successor;
  const selector = validatedJson(access, '.agent/active-runtime-selector.v1.json', 'active runtime selector').value;
  const oldManifestDigest = sha(parent.bytes);
  const newManifestDigest = sha(successor.bytes);
  requireRebind(isPlainRecord(selector), 'active runtime selector invalid');
  requireRebind(
    selector.payload_manifest_sha256 === newManifestDigest,
    'installed forward lineage or selector differs',
  );

  const from = canonicalJsonDigest({
    schema: 'ScopedSourceSnapshot/v1',
    entries: forwardManifestEntries(parent, paths),
  });

  const to = canonicalJsonDigest({
    schema: 'ScopedSourceSnapshot/v1',
    entries: forwardManifestEntries(successor, paths),
  });

  requireRebind(
    from === oldDigest && to === newDigest && from !== to,
    'runtime-code digests differ from forward manifests',
  );

  return { parentManifestDigest: oldManifestDigest, successorManifestDigest: newManifestDigest };
}

function checkedJournalRow(database: SqliteDatabase, workspaceId: string, workId: string, attempt: number) {
  const row = readWorkspaceMastraSqlRow(database, workspaceId, workId, attempt);
  requireRebind(row, 'agent_host_mastra_session_ledger row missing');

  return { value: parseMastraSessionLedgerState(row.value), version: { revision: row.revision, digest: row.digest } };
}

function requireCapturedWorkSession(captured: import('../src/host-state.ts').HostWorkSessionSnapshot) {
  requireRebind(captured.host.work, 'agent_host_state Work missing');
  requireRebind(captured.host.ledger, 'agent_host_state Ledger missing');
  requireRebind(captured.host.workVersion, 'agent_host_state Work version missing');
  requireRebind(captured.host.ledgerVersion, 'agent_host_state Ledger version missing');
  requireRebind(captured.journal, 'agent_host_mastra_session_ledger row missing');

  return {
    work: { value: captured.host.work, version: captured.host.workVersion },
    ledger: { value: captured.host.ledger, version: captured.host.ledgerVersion },
    journal: { value: captured.journal.state, version: captured.journal.version },
    maintenanceGeneration: captured.host.maintenanceGeneration,
  };
}

function runtimeCodeAssignment(
  config: AgentRuntimeConfig,
  item: import('../src/orchestration/persistent-session-handoff.ts').MastraLedgerItem | undefined,
) {
  const stage = config.workflows[item?.request.workflow_id ?? '']?.stages.find(
    (entry) => entry.id === item?.request.stage_id,
  );

  const assignment = stage?.assignments[item?.request.assignment_index ?? -1];
  const profile = config.agents.profiles[assignment?.profile ?? ''];
  const toolPolicy = config.agents.tool_policies[profile?.tools_policy ?? ''];

  return { assignment, profile, toolPolicy };
}

function runtimeCodeCorrectiveEvidence(
  state: MastraSessionLedgerState,
  config: AgentRuntimeConfig,
  work: import('../src/host-state.ts').WorkState,
) {
  const workflow = config.workflows[work.binding.workflow_id];
  requireRebind(workflow, 'current corrective workflow is unavailable');

  return selectCorrectiveEvidence(state, workflow);
}

type RuntimeCodeRebindPlanInput = {
  database: SqliteDatabase;
  root: string;
  config: AgentRuntimeConfig;
  workspaceId: string;
  projectIds: readonly string[];
  workId: string;
  attempt: number;
  actionId: string;
  issueId: string;
  nativeHandle: string;
  repairId: string;
  actor: string;
  timestamp: string;
  forwardOperationId: string;
  ownerNoCallPointer?: string;
  correctionId?: string;
  ownerCorrectionPointer?: string;
  focusedFailureCorrection?: boolean;
};

function validFocusedRuntimeCodePointer(
  ownerCorrectionPointer: string | undefined,
  ownerNoCallPointer: string | undefined,
  correctionId: string | undefined,
) {
  return (
    isStringValue(ownerCorrectionPointer) &&
    ownerCorrectionPointer.trim().length > 0 &&
    ownerCorrectionPointer.length <= 2048 &&
    ownerNoCallPointer === undefined &&
    correctionId === undefined
  );
}

function validSynthesisRuntimeCodePointer(
  ownerCorrectionPointer: string | undefined,
  ownerNoCallPointer: string | undefined,
  correctionId: string | undefined,
) {
  return (
    identifier.test(correctionId ?? '') &&
    isStringValue(ownerCorrectionPointer) &&
    ownerCorrectionPointer.length > 0 &&
    ownerCorrectionPointer.length <= 2048 &&
    !/\p{Cc}/u.test(ownerCorrectionPointer) &&
    ownerNoCallPointer === undefined
  );
}

function validNoCallRuntimeCodePointer(
  ownerCorrectionPointer: string | undefined,
  ownerNoCallPointer: string | undefined,
) {
  return (
    isStringValue(ownerNoCallPointer) &&
    ownerNoCallPointer.length > 0 &&
    ownerNoCallPointer.length <= 2048 &&
    !/\p{Cc}/u.test(ownerNoCallPointer) &&
    ownerCorrectionPointer === undefined
  );
}

function validRuntimeCodePointer(
  focusedFailureCorrection: boolean | undefined,
  ownerCorrectionPointer: string | undefined,
  correctionId: string | undefined,
  ownerNoCallPointer: string | undefined,
) {
  return focusedFailureCorrection
    ? validFocusedRuntimeCodePointer(ownerCorrectionPointer, ownerNoCallPointer, correctionId)
    : correctionId
      ? validSynthesisRuntimeCodePointer(ownerCorrectionPointer, ownerNoCallPointer, correctionId)
      : validNoCallRuntimeCodePointer(ownerCorrectionPointer, ownerNoCallPointer);
}

/**
 * Read-only plan; only exact installed forward bytes may change the intake-pinned runtime digest.
 */
function validRebindLabel(value: string) {
  return isStringValue(value) && value.length > 0 && value.length <= 256;
}

function validRebindAttribution({ actor, timestamp }: RuntimeCodeRebindPlanInput) {
  return (
    isStringValue(actor) &&
    actor.trim() === actor &&
    actor.length > 0 &&
    isStringValue(timestamp) &&
    !Number.isNaN(Date.parse(timestamp))
  );
}

function requireRebindInput(input: RuntimeCodeRebindPlanInput) {
  const {
    repairId,
    forwardOperationId,
    attempt,
    actionId,
    issueId,
    nativeHandle,
    focusedFailureCorrection,
    ownerCorrectionPointer,
    correctionId,
    ownerNoCallPointer,
    projectIds,
  } = input;

  requireRebind(
    identifier.test(repairId) &&
      isStringValue(forwardOperationId) &&
      Number.isSafeInteger(attempt) &&
      attempt > 0 &&
      hash.test(actionId) &&
      validRebindLabel(issueId) &&
      validRebindLabel(nativeHandle) &&
      validRuntimeCodePointer(focusedFailureCorrection, ownerCorrectionPointer, correctionId, ownerNoCallPointer) &&
      validRebindAttribution(input),
    'attribution or action identity invalid',
  );
  requireSortedRebindProjects(projectIds);
}

function requireSortedRebindProjects(projectIds: readonly string[]) {
  requireRebind(
    Array.isArray(projectIds) &&
      projectIds.length > 0 &&
      projectIds.every((id, index) => isStringValue(id) && (index === 0 || projectIds[index - 1] < id)),
    'project set not sorted and unique',
  );
}

function captureRebindSession(input: RuntimeCodeRebindPlanInput) {
  const { root, config, projectIds, workId, database, workspaceId, attempt, actionId } = input;
  const project = loadProjectSetContext(root, config, config.repository.repository_id, projectIds);

  const identity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: workId,
  };

  const captured = createCliHostStateStore(
    database,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
  ).readWorkSessionSnapshot(identity, attempt);

  const { work, ledger, journal, maintenanceGeneration } = requireCapturedWorkSession(captured);
  const owner = work.value;
  const state = journal.value;

  const item = [...state.items, ...state.completed.flatMap((wave) => wave.items)].find(
    (entry) => entry.request?.action_id === actionId,
  );

  const paused = owner.execution.status === 'suspended' && owner.lease === null;

  return { input, identity, work, ledger, journal, maintenanceGeneration, owner, state, item, paused };
}

type RebindSession = ReturnType<typeof captureRebindSession>;

function readRebindDispatch({
  focusedFailureCorrection,
  correctionId,
  database,
  workspaceId,
  workId,
  attempt,
  actionId,
}: RuntimeCodeRebindPlanInput) {
  const dispatchRow =
    focusedFailureCorrection || correctionId
      ? null
      : sqlitePayloadRow(
          database
            .query(
              'SELECT payload,digest FROM agent_host_readonly_dispatch_activation WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=?',
            )
            .get(workspaceId, workId, attempt, actionId),
          'read-only dispatch activation',
        );

  const dispatch = dispatchRow === null ? null : parsedRecord(dispatchRow.payload, 'read-only dispatch activation');

  const dispatchGeneration =
    dispatch && isNumberValue(dispatch.generation) && Number.isSafeInteger(dispatch.generation)
      ? dispatch.generation
      : undefined;

  const repairRow =
    dispatchGeneration !== undefined
      ? sqlitePayloadRow(
          database
            .query(
              'SELECT payload,digest FROM agent_host_readonly_dispatch_repair WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=? AND generation=?',
            )
            .get(workspaceId, workId, attempt, actionId, dispatchGeneration),
          'read-only dispatch repair',
        )
      : null;

  const repair = repairRow ? parsedRecord(repairRow.payload, 'read-only dispatch repair') : null;
  const repairBody = repair ? Object.fromEntries(Object.entries(repair).filter(([key]) => key !== 'digest')) : {};

  return { dispatchRow, dispatch, repairRow, repair, repairBody };
}

function readRebindCorrection({
  correctionId,
  database,
  workspaceId,
  workId,
  attempt,
  actionId,
}: RuntimeCodeRebindPlanInput) {
  const correctionRow =
    correctionId !== undefined
      ? sqlitePayloadRow(
          database
            .query(
              'SELECT payload,digest FROM agent_host_synthesis_observation_correction WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
            )
            .get(workspaceId, workId, attempt, actionId),
          'synthesis correction',
        )
      : null;

  const correction = correctionRow === null ? null : parsedRecord(correctionRow.payload, 'synthesis correction');

  const correctionBody = correction
    ? Object.fromEntries(Object.entries(correction).filter(([key]) => key !== 'digest'))
    : {};

  const correctionOriginalItem = correction
    ? rebindRecord(correction.original_item, 'synthesis correction original item missing')
    : null;

  return { correctionRow, correction, correctionBody, correctionOriginalItem };
}

function releasedRebindTicket({ ledger, identity, input }: RebindSession) {
  const { workId, projectIds, nativeHandle } = input;

  return [...ledger.value.tickets]
    .reverse()
    .find(
      (ticket) =>
        ticket.work_id === workId &&
        ticket.repository_id === identity.repository_id &&
        canonicalJsonDigest(ticket.project_ids) === canonicalJsonDigest(projectIds) &&
        ticket.integrations_digest === identity.integrations_digest &&
        ticket.thread_id === nativeHandle &&
        ticket.status === 'released',
    );
}

function matchesPausedRebindOwner(session: RebindSession) {
  const {
    paused,
    ledger,
    input: { nativeHandle, workId },
    state,
    owner,
  } = session;

  if (!paused) return false;
  const prior = releasedRebindTicket(session);

  const releasedClaim =
    prior && ledger.value.claims.find((claim) => claim.ticket_id === prior.ticket_id && claim.status === 'released');

  const release =
    prior &&
    ledger.value.operations.find(
      (operation) =>
        operation.ticket_id === prior.ticket_id && operation.kind === 'release' && operation.thread_id === nativeHandle,
    );

  return (
    prior &&
    releasedClaim &&
    release &&
    prior.source_revision === state.source_scope?.digest &&
    prior.exclusive_resources.every(
      (resource) =>
        owner.binding.allowed_resources.includes(resource) &&
        (resource.startsWith('file:') || resource === 'execution:' + workId),
    ) &&
    !owner.execution.assignment_attempts.some((entry) => entry.status === 'started' || entry.status === 'uncertain')
  );
}

function matchesRebindOwner({ owner, state, input, identity }: RebindSession) {
  const { workspaceId, workId, config, projectIds, attempt } = input;

  return (
    owner.schema === 'WorkState/v1' &&
    owner.workspace_id === workspaceId &&
    owner.binding.lifecycle_work_id === workId &&
    owner.binding.config_digest === runtimeConfigDigest(config) &&
    owner.binding.integrations_digest === identity.integrations_digest &&
    canonicalJsonDigest(owner.binding.project_ids) === canonicalJsonDigest(projectIds) &&
    state.work_id === workId &&
    state.attempt === attempt &&
    state.workspace_id === workspaceId
  );
}

function matchesFocusedRebind({ owner, state, input }: RebindSession) {
  const { nativeHandle, config, actionId, issueId } = input;

  return (
    owner.lifecycle.phase === 'VERIFY' &&
    owner.execution.status === 'active' &&
    owner.lease?.thread_id === nativeHandle &&
    owner.execution.assignment_attempts.every((entry) => ['completed', 'no_effect'].includes(entry.status)) &&
    state.source_scope?.digest === owner.binding.work_source_revision &&
    runtimeCodeCorrectiveEvidence(state, config, owner).failed.some(
      (entry) => entry.request.action_id === actionId && entry.issue_id === issueId,
    )
  );
}

function matchesRebindIntake(session: RebindSession) {
  const {
    owner,
    state,
    input: { nativeHandle },
  } = session;

  return (
    ((owner.execution.status === 'active' && owner.lease?.thread_id === nativeHandle) ||
      matchesPausedRebindOwner(session)) &&
    owner.lifecycle.phase === 'INTAKE' &&
    owner.lifecycle.seal === null &&
    state.schema === 'MastraSessionLedger/v1' &&
    state.run_id === owner.execution.run_id
  );
}

type RebindAction = RebindSession & { item: NonNullable<RebindSession['item']> };

function matchesRebindItem({ input: { correctionId, issueId, config }, item, state, owner }: RebindAction) {
  return (
    (correctionId ? item?.issue_id === null : item?.issue_id === issueId) &&
    item?.observation === null &&
    !item.research_activation &&
    !item.research_normalization &&
    !item.host_reservation &&
    item.request.config_digest === runtimeConfigDigest(config) &&
    item.request.scope_digest === state.source_scope?.digest &&
    owner.binding.work_source_revision === state.source_scope.digest
  );
}

function matchesReadOnlyAssignment({ input: { config }, item }: RebindAction) {
  const { assignment, profile, toolPolicy } = runtimeCodeAssignment(config, item);

  return (
    assignment?.role === item.request.role &&
    profile?.mutation_scope === 'none' &&
    profile?.tools_policy === 'read_only' &&
    toolPolicy?.source_write === false
  );
}

function matchesRebindRecord(
  record: ReturnType<typeof parsedRecord>,
  { input: { workspaceId, projectIds, workId, attempt }, identity }: RebindSession,
) {
  return (
    record.workspace_id === workspaceId &&
    record.repository_id === identity.repository_id &&
    canonicalJsonDigest(record.project_ids) === canonicalJsonDigest(projectIds) &&
    record.integrations_digest === identity.integrations_digest &&
    record.work_id === workId &&
    record.attempt === attempt
  );
}

type CorrectionEvidence = ReturnType<typeof readRebindCorrection>;

function matchesOriginalObservation(
  { correctionOriginalItem }: CorrectionEvidence,
  { input: { issueId }, item }: RebindAction,
) {
  return (
    correctionOriginalItem &&
    correctionOriginalItem.issue_id === issueId &&
    isPlainRecord(correctionOriginalItem.observation) &&
    rebindRecord(correctionOriginalItem.observation, 'corrected observation missing').status === 'reported_complete' &&
    canonicalJsonDigest(correctionOriginalItem.request) === canonicalJsonDigest(item.request)
  );
}

function validCorrectionDigest(evidence: CorrectionEvidence) {
  const { correction, correctionRow, correctionBody } = evidence;

  return (
    correction &&
    correctionRow &&
    correction.schema === 'VidaSynthesisObservationCorrectionPlan/v1' &&
    correction.digest === correctionRow.digest &&
    correction.digest === canonicalJsonDigest(correctionBody)
  );
}

function matchesRebindCorrection(evidence: CorrectionEvidence, session: RebindAction) {
  const { correction } = evidence;

  const {
    input: { correctionId, ownerCorrectionPointer, actionId, issueId, config },
    state,
  } = session;

  return (
    correction &&
    validCorrectionDigest(evidence) &&
    correction.correction_id === correctionId &&
    correction.owner_correction_pointer === ownerCorrectionPointer &&
    matchesRebindRecord(correction, session) &&
    correction.action_id === actionId &&
    correction.prior_issue_id === issueId &&
    matchesOriginalObservation(evidence, session) &&
    correction.config_digest === runtimeConfigDigest(config) &&
    correction.source_digest === state.source_scope?.digest
  );
}

type DispatchEvidence = ReturnType<typeof readRebindDispatch>;

function validRebindRepair(repair: ReturnType<typeof parsedRecord>) {
  return (
    repair.schema === 'VidaReadOnlyDispatchRepairPlan/v1' ||
    (repair.schema === 'VidaReadOnlyDispatchRepairPlan/v2' &&
      isNumberValue(repair.maintenance_generation) &&
      Number.isSafeInteger(repair.maintenance_generation) &&
      repair.maintenance_generation >= 0)
  );
}

function matchesReplacement(
  repair: ReturnType<typeof parsedRecord>,
  dispatch: ReturnType<typeof parsedRecord>,
  { input: { actionId, issueId, nativeHandle } }: RebindSession,
) {
  return (
    repair.logical_action_id === actionId &&
    repair.replacement_generation === dispatch.generation &&
    repair.prior_outcome === 'unknown' &&
    repair.prior_issue_id === dispatch.prior_issue_id &&
    repair.replacement_issue_id === issueId &&
    repair.dispatch_action_id === dispatch.dispatch_action_id &&
    repair.prior_native_handle === nativeHandle
  );
}

function matchesRepairRequest(repair: ReturnType<typeof parsedRecord>, { item, state }: RebindAction) {
  return (
    repair.request_digest === canonicalJsonDigest(item.request) &&
    repair.scope_digest === item.request.scope_digest &&
    repair.config_digest === item.request.config_digest &&
    repair.source_digest === state.source_scope?.digest
  );
}

function matchesRebindDispatch(
  { dispatch, dispatchRow }: DispatchEvidence,
  { input: { actionId, issueId } }: RebindSession,
) {
  return (
    dispatch &&
    dispatchRow &&
    canonicalJsonDigest(dispatch) === dispatchRow.digest &&
    dispatch.schema === 'VidaReadOnlyDispatchActivation/v1' &&
    dispatch.logical_action_id === actionId &&
    dispatch.issue_id === issueId
  );
}

function matchesRebindRepair(evidence: DispatchEvidence, session: RebindAction) {
  const { dispatch, repair, repairRow, repairBody } = evidence;

  return (
    dispatch &&
    repair &&
    validRebindRepair(repair) &&
    repairRow &&
    repairRow.digest === repair.digest &&
    repair.digest === canonicalJsonDigest(repairBody) &&
    dispatch.plan_digest === repair.digest &&
    matchesRebindRecord(repair, session) &&
    matchesReplacement(repair, dispatch, session) &&
    matchesRepairRequest(repair, session)
  );
}

function matchesIssuedRebind(session: RebindSession, dispatch: DispatchEvidence, correction: CorrectionEvidence) {
  if (!matchesRebindOwner(session)) return false;

  if (session.input.focusedFailureCorrection) return matchesFocusedRebind(session);

  if (!session.item || !matchesRebindIntake(session)) return false;
  const action = { ...session, item: session.item };

  if (!matchesRebindItem(action) || !matchesReadOnlyAssignment(action)) return false;

  return session.input.correctionId
    ? matchesRebindCorrection(correction, action)
    : matchesRebindDispatch(dispatch, session) && matchesRebindRepair(dispatch, action);
}

function readRebindLineage({ owner, state, input: { root, config, nativeHandle, forwardOperationId } }: RebindSession) {
  requireRebind(state.source_scope, 'declared task source is missing');
  validateWorkSessionBinding(owner, state, root);
  const access = requireSafeRepositoryAccess(root);
  requireRebind(
    snapshotDeclaredSources(
      access,
      state.source_scope.entries.map((entry) => entry.path),
    ).digest === state.source_scope.digest,
    'declared task source changed',
  );

  const intake = owner.artifacts.find(
    (ref) => ref.artifact_id === 'local-session-intake' && ref.schema === 'VidaLocalSessionIntake/v1',
  );

  requireRebind(intake, 'exact intake reference missing');
  const intakeBytes = access.readBytes(intake.path, 'runtime-code rebind intake');
  requireRebind(sha(intakeBytes) === intake.sha256, 'intake bytes differ');
  const intakeValue = parsedRecord(intakeBytes.toString('utf8'), 'runtime-code rebind intake');
  const paths = runtimePackageCodePaths(config.runtime.bundle);
  requireRebind(
    canonicalJsonDigest(intakeValue.runtime_code_paths) === canonicalJsonDigest(paths),
    'old subset-engine intake is historical; use lawful supersession and a fresh canonical admission',
  );
  requireRebind(
    paths.length > 0 && new Set(paths).size === paths.length && intakeValue.native_session_handle === nativeHandle,
    'intake runtime paths or owner differ',
  );
  const current = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, paths);
  const oldDigest = owner.binding.runtime_code_digest;
  const newDigest = current.digest;
  const lineage = forwardLineage(root, forwardOperationId, paths, oldDigest, newDigest);

  return { paths, oldDigest, newDigest, lineage };
}

function planRuntimeCodeRebind(input: RuntimeCodeRebindPlanInput) {
  requireRebindInput(input);
  const session = captureRebindSession(input);
  const dispatch = readRebindDispatch(input);
  const evidence = readRebindCorrection(input);
  requireRebind(
    matchesIssuedRebind(session, dispatch, evidence),
    'current owner, journal or issued replacement differs',
  );
  const { paths, oldDigest, newDigest, lineage } = readRebindLineage(session);
  const { identity, work, ledger, journal, maintenanceGeneration, paused } = session;

  const {
    attempt,
    actionId,
    issueId,
    nativeHandle,
    repairId,
    actor,
    timestamp,
    forwardOperationId,
    ownerNoCallPointer,
    correctionId,
    ownerCorrectionPointer,
    focusedFailureCorrection,
  } = input;

  const { correction } = evidence;

  const correctionDigest =
    correctionId === undefined
      ? undefined
      : requiredStringField(
          rebindRecord(correction, 'synthesis correction is missing'),
          'digest',
          'synthesis correction digest',
        );

  const request = parseRuntimeCodeRebindRequest({
    identity,
    attempt,
    actionId,
    issueId,
    nativeSessionHandle: nativeHandle,
    expectedWork: work.version,
    expectedLedger: ledger.version,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: maintenanceGeneration,
    oldRuntimeCodeDigest: oldDigest,
    newRuntimeCodeDigest: newDigest,
    forwardOperationId,
    parentManifestDigest: lineage.parentManifestDigest,
    successorManifestDigest: lineage.successorManifestDigest,
    ...(focusedFailureCorrection
      ? { focusedFailureCorrection: { ownerCorrectionPointer } }
      : correctionId
        ? { synthesisCorrection: { correctionId, correctionDigest, ownerCorrectionPointer } }
        : { ownerNoCallPointer }),
  });

  const body = {
    schema: 'VidaRuntimeCodeRebindPlan/v1',
    repair_id: repairId,
    actor,
    timestamp,
    runtime_code_paths: paths,
    lease_transition: paused ? 'resume_paused' : 'already_active',
    request,
  } satisfies Omit<RuntimeCodeRebindPlan, 'digest'>;

  return { ...body, digest: canonicalJsonDigest(body) };
}

function readPlan(root: string, repairId: string): RuntimeCodeRebindPlan {
  const file = path.join(root, planPath(repairId));
  const stat = lstatSync(file);
  requireRebind(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'plan path unsafe');
  const plan = parseRuntimeCodeRebindPlan(JSON.parse(readFileSync(file, 'utf8')));
  const { digest, ...body } = plan;
  requireRebind(
    plan.schema === 'VidaRuntimeCodeRebindPlan/v1' &&
      plan.repair_id === repairId &&
      digest === canonicalJsonDigest(body),
    'frozen plan digest invalid',
  );

  return plan;
}

function writePlan(root: string, repairId: string, plan: RuntimeCodeRebindPlan) {
  const access = requireSafeRepositoryAccess(root);
  access.ensureDirectory(`.agent/work/${repairId}`, 'runtime-code rebind evidence');
  const file = path.join(root, planPath(repairId));
  const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);

  try {
    writeFileSync(fd, Buffer.from(`${JSON.stringify(plan, null, 2)}\n`));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function readDeliveredContinuationPlan(root: string, repairId: string): DeliveredContinuationPlan {
  const file = path.join(root, deliveredContinuationPlanPath(repairId));
  const stat = lstatSync(file);
  requireRebind(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'delivered continuation plan path unsafe');

  const plan = parseDeliveredContinuationPlan(JSON.parse(readFileSync(file, 'utf8'))),
    { digest, ...body } = plan;

  requireRebind(
    plan.schema === 'VidaDeliveredWorkContinuationPlan/v1' &&
      plan.repair_id === repairId &&
      digest === canonicalJsonDigest(body),
    'delivered continuation plan digest invalid',
  );
  validateDeliveredWorkContinuationRequest(plan.request);

  return plan;
}

function writeDeliveredContinuationPlan(root: string, repairId: string, plan: DeliveredContinuationPlan) {
  const access = requireSafeRepositoryAccess(root);
  access.ensureDirectory(`.agent/work/${repairId}`, 'delivered continuation evidence');
  const file = path.join(root, deliveredContinuationPlanPath(repairId));
  const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);

  try {
    writeFileSync(fd, Buffer.from(`${JSON.stringify(plan, null, 2)}\n`));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function exactSourceCorrectionChanges(request: Record<string, unknown>, prior: string, target: string) {
  const before = parseScopedSourceSnapshot(request.old_source),
    after = parseScopedSourceSnapshot(request.new_source),
    changes = compareRuntimeEndpointSnapshots(before, after),
    accepted = request.source_changes,
    allowedPaths = request.authorized_changed_paths;

  requireRebind(
    before.digest === prior &&
      after.digest === target &&
      changes.length > 0 &&
      Array.isArray(accepted) &&
      canonicalJsonDigest(accepted) === canonicalJsonDigest(changes) &&
      Array.isArray(allowedPaths) &&
      allowedPaths.every((entry) => isStringValue(entry)) &&
      changes.every((change) => allowedPaths.includes(change.path)),
    'closed Source correction changes differ from their exact endpoint images',
  );

  return changes;
}

/** Source delivery has no active selector. Bind both code images separately from the Host fence. */
export function readHistoricalContinuationLineage(
  root: string,
  config: AgentRuntimeConfig,
  forwardOperationId: string,
  prior: string,
  target: string,
  proof: import('../src/orchestration/delivered-work-continuation.ts').ClosedConfigTransitionProof,
) {
  const transitionId = proof.operation_id,
    binding = deliveredContinuationProofBinding(proof);

  requireRebind(
    identifier.test(transitionId) && forwardOperationId === binding.forward_operation_id,
    'historical continuation requires the closed Source operation',
  );

  const access = requireSafeRepositoryAccess(root),
    sidecarPath = `${config.control.work_root}/${transitionId}/runtime-config-source-correction-repair.v1.json`,
    artifactValue = validatedJson(access, sidecarPath, 'closed Source correction artifact').value;

  const artifact = rebindRecord(artifactValue, 'closed Source correction artifact shape invalid');

  const digest = artifact.digest,
    body = Object.fromEntries(Object.entries(artifact).filter(([key]) => key !== 'digest'));

  const request = rebindRecord(artifact.request, 'closed Source correction request missing'),
    completion = rebindRecord(artifact.completion, 'closed Source correction completion missing');

  requireRebind(
    artifact.schema === 'RuntimeConfigSourceCorrectionRepair/v1' &&
      artifact.operation_id === transitionId &&
      artifact.status === 'applied' &&
      digest === canonicalJsonDigest(body) &&
      request.operation_id === transitionId &&
      proof.transition.operation_path ===
        `${config.control.work_root}/${transitionId}/runtime-config-delivery-operation.v1.json` &&
      canonicalJsonDigest(completion) === proof.transition_digest &&
      completion.request_digest === canonicalJsonDigest(request) &&
      proof.transition.source_snapshot_digest === target,
    'retained Source correction artifact differs from its closed transition proof',
  );

  return {
    sourceChanges: exactSourceCorrectionChanges(request, prior, target),
    parentManifestDigest: binding.parent_manifest_digest,
    successorManifestDigest: binding.successor_manifest_digest,
  };
}

function isSafePublishedSourcePath(value: unknown): value is string {
  return (
    isStringValue(value) &&
    value.length > 0 &&
    value.length <= 512 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    !/[\\\p{Cc}]/u.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function addPublishedSourceEntry(candidate: unknown, published: Map<string, string>) {
  const entry = rebindRecord(candidate, 'published Source correction entry is invalid');
  requireRebind(
    entry &&
      Object.keys(entry).sort().join(',') === 'path,sha256' &&
      isSafePublishedSourcePath(entry.path) &&
      isStringValue(entry.sha256) &&
      hash.test(entry.sha256) &&
      !published.has(entry.path),
    'published Source correction entry is invalid',
  );
  published.set(entry.path, entry.sha256);
}

function requirePublishedSourceInventory(
  publicationValue: Record<string, unknown>,
  identity: WorkIdentity,
  config: AgentRuntimeConfig,
): Record<string, unknown> & { entries: unknown[] } {
  const source = rebindRecord(publicationValue.source_inventory, 'published Source inventory missing');
  const entries = source.entries;
  const commit = publicationValue.commit;
  requireRebind(
    isStringValue(commit) &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) &&
      isPlainRecord(publicationValue.project) &&
      publicationValue.project.repository_id === identity.repository_id &&
      publicationValue.project.config_digest === runtimeConfigDigest(config) &&
      Array.isArray(entries) &&
      entries.length > 0 &&
      entries.length <= 4096 &&
      source.source_binding === sha(Buffer.from(JSON.stringify(entries))),
    'published Source correction is invalid',
  );
  requireRebind(isStringValue(commit), 'published Source commit is invalid');
  requireRebind(Array.isArray(entries), 'published Source entries are invalid');

  return { ...source, entries };
}

function publishedSourceMap(source: Record<string, unknown> & { entries: unknown[] }): Map<string, string> {
  const published = new Map<string, string>();

  for (const candidate of source.entries) addPublishedSourceEntry(candidate, published);

  return published;
}

function requirePublishedRuntimeTargets(
  targets: readonly { path: string; sha256: string | null; exists: boolean }[],
  published: ReadonlyMap<string, string>,
) {
  requireRebind(
    targets.every((entry) => (entry.exists ? published.get(entry.path) === entry.sha256 : !published.has(entry.path))),
    'runtime endpoint diff is outside the published correction',
  );
}

function verifyPublishedTaskSource(
  access: SafeRepositoryAccess,
  root: string,
  work: import('../src/host-state.ts').WorkState,
  journal: MastraSessionLedgerState,
  published: ReadonlyMap<string, string>,
  runtimeSourceTargets: readonly import('../src/orchestration/scoped-source-snapshot.ts').ScopedSourceEntry[],
  commit: string,
) {
  const currentSourceScope = snapshotDeclaredSources(access, [...work.lifecycle.scope.allowed_paths].sort());
  requireRebind(
    currentSourceScope && journal.source_scope,
    'current Source scope or original Journal snapshot is missing',
  );
  const authorizedSourceChanges = compareScopedSourceSnapshots(journal.source_scope, currentSourceScope);
  validateContinuationSourceChangePaths(work, authorizedSourceChanges);
  requireRebind(
    authorizedSourceChanges.every((change) =>
      change.after.exists ? published.get(change.path) === change.after.sha256 : !published.has(change.path),
    ),
    'current task Source changes differ from the correction byte record',
  );
  assertCommittedSourceChanges(root, commit, [
    ...runtimeSourceTargets.map((entry) => ({ path: entry.path, after: entry })),
    ...authorizedSourceChanges,
  ]);

  return { currentSourceScope, authorizedSourceChanges };
}

type NativeSelf = NonNullable<ReturnType<typeof currentNativeSelfAttestation>>;

function matchesNativeManifest(
  manifest: ReturnType<typeof rebindRecord>,
  asset: ReturnType<typeof rebindRecord>,
  self: NativeSelf,
) {
  return (
    manifest.schema === 'VidaStandaloneBuild/v1' &&
    manifest.pin === self.bun_version &&
    manifest.version === self.package_version &&
    manifest.payloadId === self.resource_payload_id &&
    asset.sha256 === self.executable_sha256 &&
    asset.bytes === self.executable_bytes
  );
}

function matchesInstalledExecutable(installation: ReturnType<typeof rebindRecord>, self: NativeSelf) {
  return (
    isStringValue(installation.sha256) &&
    installation.sha256.toLowerCase() === self.executable_sha256 &&
    installation.bytes === self.executable_bytes &&
    installation.version === self.package_version &&
    isStringValue(installation.path) &&
    path.resolve(installation.path) === path.resolve(self.executable_path)
  );
}

function matchesNativeInstallation(installation: ReturnType<typeof rebindRecord>, self: NativeSelf) {
  return (
    installation.schema === 'VidaNativeInstallationResult/v1' &&
    isStringValue(installation.action) &&
    ['install', 'update'].includes(installation.action) &&
    installation.runtime_accepted === false &&
    installation.cleanup_complete === true &&
    matchesInstalledExecutable(installation, self)
  );
}

function matchesNativeUpdate(
  update: ReturnType<typeof rebindRecord>,
  installation: ReturnType<typeof rebindRecord>,
  self: NativeSelf,
): update is ReturnType<typeof rebindRecord> & { operation_id: string } {
  return (
    update.status === 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED' &&
    isStringValue(update.operation_id) &&
    identifier.test(update.operation_id) &&
    matchesNativeInstallation(installation, self) &&
    isStringValue(update.entry) &&
    path.resolve(update.entry) === path.resolve(self.executable_path) &&
    update.version === self.package_version &&
    update.runtime_accepted === false &&
    update.developer_unblocked === false
  );
}

function matchesReleaseOwner(root: string, operation: string, self: NativeSelf) {
  const registered = releaseState(releaseJournalFile(root, operation));
  const pending = releaseState(releasePath(root, '.agent/work/agent-local-release/pending.json'));

  return (
    registered.operation_id === operation &&
    pending.operation_id === registered.operation_id &&
    registered.version === self.package_version &&
    pending.version === registered.version &&
    ['awaiting_assurance', 'qualified', 'packed', 'installing', 'successful'].includes(registered.status)
  );
}

/** Shared exact native/Source endpoint verification; this grants no Host rights. */

function verifyConfiguredNativeEndpoint({
  root,
  config,
  workspaceId,
  identity,
  work,
  journal,
  intake,
  intakeRef,
  access,
  sourceTransitionId,
  parentManifestRef,
  successorManifestRef,
  systemUpdateRef,
  sourceCorrectionRef,
}: {
  root: string;
  config: AgentRuntimeConfig;
  workspaceId: string;
  identity: WorkIdentity;
  work: import('../src/host-state.ts').WorkState;
  journal: MastraSessionLedgerState;
  intake: RuntimeEndpointIntake;
  intakeRef: { path: string; sha256: string };
  access: SafeRepositoryAccess;
  sourceTransitionId: string;
  parentManifestRef: string;
  successorManifestRef: string;
  systemUpdateRef: string;
  sourceCorrectionRef: string;
}) {
  const edge = readAppliedRuntimeConfigRebind(root, config, sourceTransitionId),
    plan = edge.value.plan;

  requireRebind(
    plan.old_config_digest === work.binding.config_digest &&
      identity.project_ids.every((id) => plan.project_ids.includes(id)),
    'normal config edge does not begin at the original Work',
  );
  const self = currentNativeSelfAttestation();
  requireRebind(self, 'configured frontier planning requires the installed native runtime');

  const parent = validatedJson(access, parentManifestRef, 'original native manifest'),
    successor = validatedJson(access, successorManifestRef, 'current native manifest'),
    update = validatedJson(access, systemUpdateRef, 'native system update'),
    publication = validatedJson(access, sourceCorrectionRef, 'published causal Source correction'),
    runtimePaths = requiredStringArray(
      runtimePackageCodePaths(config.runtime.bundle),
      'runtime code paths are missing',
    ),
    beforeCode = snapshotRuntimeManifestSources(
      parent.value,
      config.runtime.bundle,
      requiredStringArray(intake.runtime_code_paths, 'original intake runtime code paths are missing'),
    ),
    targetCode = snapshotRuntimeManifestSources(successor.value, config.runtime.bundle, runtimePaths),
    currentCode = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, runtimePaths),
    native = rebindRecord(successor.value, 'current native manifest shape invalid'),
    nativeAsset = rebindRecord(native.asset, 'current native manifest executable asset missing'),
    updateValue = rebindRecord(update.value, 'native update shape invalid'),
    publicationValue = rebindRecord(publication.value, 'published Source correction shape invalid'),
    installation = rebindRecord(updateValue.installation_observation, 'native installation observation missing');

  requireRebind(
    beforeCode.digest === work.binding.runtime_code_digest &&
      targetCode.digest === currentCode.digest &&
      beforeCode.digest !== targetCode.digest &&
      matchesNativeManifest(native, nativeAsset, self) &&
      matchesNativeUpdate(updateValue, installation, self),
    'native endpoints, current package or actual installation differ',
  );

  requireRebind(
    matchesReleaseOwner(root, updateValue.operation_id, self),
    'native endpoint observation has no matching current release-owner operation',
  );
  const source = requirePublishedSourceInventory(publicationValue, identity, config);
  const published = publishedSourceMap(source);
  const runtimeSourceTargets = runtimeEndpointSourceTargets(config.runtime.bundle, beforeCode, targetCode, currentCode);
  requirePublishedRuntimeTargets(runtimeSourceTargets, published);

  const { currentSourceScope, authorizedSourceChanges } = verifyPublishedTaskSource(
    access,
    root,
    work,
    journal,
    published,
    runtimeSourceTargets,
    requiredStringField(publicationValue, 'commit', 'published Source commit is invalid'),
  );

  const targetConfigDigest = runtimeConfigDigest(config);

  const transition = {
    schema: 'ConfiguredRuntimeEndpointTransition/v1',
    workspace_id: workspaceId,
    repository_id: identity.repository_id,
    project_ids: identity.project_ids,
    operation_path: edge.operationPath,
    operation_sha256: sha(edge.bytes),
    operation_plan_digest: edge.value.plan_digest,
    operation_release_digest: canonicalJsonDigest(edge.release),
    target_config_digest: targetConfigDigest,
    target_schema_digest: edge.targetSchemaDigest,
    target_yaml_sha256: sha(Buffer.from(plan.target_yaml)),
    receipt_path: edge.receiptPath,
    receipt_sha256: sha(edge.receipt.bytes),
    prior_runtime_code_digest: beforeCode.digest,
    target_runtime_code_digest: targetCode.digest,
    parent_manifest_digest: sha(parent.bytes),
    successor_manifest_digest: sha(successor.bytes),
    parent_manifest_ref: parentManifestRef,
    successor_manifest_ref: successorManifestRef,
    system_update_operation_id: updateValue.operation_id,
    system_update_ref: systemUpdateRef,
    system_update_sha256: sha(update.bytes),
    source_correction_ref: sourceCorrectionRef,
    source_correction_sha256: sha(publication.bytes),
    native_self_attestation_digest: canonicalJsonDigest(self),
    original_intake_ref: intakeRef.path,
    original_intake_sha256: intakeRef.sha256,
    runtime_accepted: false,
  };

  const sourceTransition = validateClosedConfigRebindProof({
    status: 'closed_config_rebind_proven',
    operation_id: sourceTransitionId,
    baseline_config_digest: work.binding.config_digest,
    transition,
    transition_digest: canonicalJsonDigest(transition),
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  });

  return {
    edge,
    plan,
    runtimePaths,
    beforeCode,
    targetCode,
    currentCode,
    parent,
    successor,
    update,
    publication,
    currentSourceScope,
    authorizedSourceChanges,
    systemUpdateOperationId: updateValue.operation_id,
    self,
    sourceTransition,
  };
}

type ContinuationInput = ConfiguredFrontierPlanInput | DeliveredContinuationPlanInput;

function validContinuationOwner(pointer: string) {
  return (
    isStringValue(pointer) &&
    pointer.trim() === pointer &&
    pointer.length > 0 &&
    pointer.length <= 2048 &&
    !/\p{Cc}/u.test(pointer)
  );
}

function validContinuationHandle(value: string) {
  return isStringValue(value) && value.length > 0 && value.length <= 256;
}

function validContinuationIdentity({ repairId, sourceTransitionId, attempt, nativeHandle }: ContinuationInput) {
  return (
    identifier.test(repairId) &&
    identifier.test(sourceTransitionId) &&
    Number.isSafeInteger(attempt) &&
    attempt > 0 &&
    validContinuationHandle(nativeHandle)
  );
}

function validContinuationAttribution({ actor, timestamp, ownerNoCallPointer }: ContinuationInput) {
  return (
    isStringValue(actor) &&
    actor.trim() === actor &&
    actor.length > 0 &&
    isStringValue(timestamp) &&
    !Number.isNaN(Date.parse(timestamp)) &&
    validContinuationOwner(ownerNoCallPointer)
  );
}

function matchesContinuationOwner(work: import('../src/host-state.ts').WorkState, identity: WorkIdentity) {
  return (
    work.execution.status === 'suspended' &&
    work.lease === null &&
    work.lifecycle.phase === 'INTAKE' &&
    work.lifecycle.seal === null &&
    work.binding.lifecycle_work_id === identity.work_id &&
    work.binding.repository_id === identity.repository_id &&
    work.binding.integrations_digest === identity.integrations_digest &&
    canonicalJsonDigest(work.binding.project_ids) === canonicalJsonDigest(identity.project_ids)
  );
}

function captureContinuationSession(
  { database, root, config, projectIds, workId, workspaceId, attempt }: ContinuationInput,
  mismatch: string,
) {
  const project = loadProjectSetContext(root, config, config.repository.repository_id, projectIds),
    identity = {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: workId,
    },
    store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root),
    captured = store.readWorkSessionSnapshot(identity, attempt),
    { work: capturedWork, ledger, journal: journalRow, maintenanceGeneration } = requireCapturedWorkSession(captured),
    work = capturedWork.value,
    journal = journalRow.value;

  requireRebind(
    matchesContinuationOwner(work, identity) &&
      work.execution.run_id === journal.run_id &&
      journal.workspace_id === workspaceId &&
      journal.work_id === workId &&
      journal.attempt === attempt &&
      journal.source_scope?.digest === work.binding.work_source_revision,
    mismatch,
  );

  const versions = {
    expectedWork: capturedWork.version,
    expectedLedger: ledger.version,
    expectedJournal: journalRow.version,
    expectedMaintenanceGeneration: maintenanceGeneration,
  };

  return { project, identity, store, versions, work, journal, sourceScope: journal.source_scope };
}

function buildDeliveredContinuationPlan(
  { repairId, actor, timestamp, sourceTransitionId }: ContinuationInput,
  runtimePaths: readonly string[],
  request: DeliveredWorkContinuationRequest,
): DeliveredContinuationPlan {
  const body = {
    schema: 'VidaDeliveredWorkContinuationPlan/v1',
    repair_id: repairId,
    actor,
    timestamp,
    source_transition_id: sourceTransitionId,
    runtime_code_paths: runtimePaths,
    request,
  } satisfies Omit<DeliveredContinuationPlan, 'digest'>;

  return { ...body, digest: canonicalJsonDigest(body) };
}

type ContinuationSession = ReturnType<typeof captureContinuationSession>;

function readConfiguredContinuationIntake(
  { root, nativeHandle }: ConfiguredFrontierPlanInput,
  work: ContinuationSession['work'],
) {
  const access = requireSafeRepositoryAccess(root),
    intakeRef = work.artifacts.find(
      (ref) => ref.artifact_id === 'local-session-intake' && ref.schema === 'VidaLocalSessionIntake/v1',
    );

  requireRebind(intakeRef, 'original protected intake is missing');

  const intakeFile = validatedJson(access, intakeRef.path, 'original protected intake'),
    intake = parseRebindIntake(intakeFile.value);

  requireRebind(
    sha(intakeFile.bytes) === intakeRef.sha256 &&
      intake.schema === 'VidaLocalSessionIntake/v1' &&
      intake.native_session_handle === nativeHandle &&
      canonicalJsonDigest(intake.work_item) === work.binding.work_item_digest,
    'original intake bytes, task or native owner differ',
  );

  return { access, intake, intakeRef };
}

function requireConfiguredSourceAuthority(
  { root, workId, attempt, nativeHandle, ownerNoCallPointer }: ConfiguredFrontierPlanInput,
  work: ContinuationSession['work'],
  intake: RebindIntake,
) {
  const sourceApproval = work.lifecycle.references.find(
    (ref) =>
      ref.kind === 'execution_approval' &&
      ref.disposition === 'current' &&
      ref.decision === 'approved' &&
      ref.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      ref.path === intake.source_authorization_path,
  );

  requireRebind(sourceApproval, 'original accepted human Source instruction is unavailable');

  const mismatch = 'original accepted human instruction, scope or owner binding differs';

  const sourceAuthority = readLocalSourceWriteAuthorization(root, sourceApproval.path),
    authority = sourceAuthority.authorization;

  requireRebind(
    sourceAuthority.sha256 === sourceApproval.sha256 &&
      authority.work_id === workId &&
      authority.attempt === attempt &&
      authority.native_session_handle === nativeHandle,
    mismatch,
  );
  requireRebind(
    authority.scope_digest === work.binding.work_source_revision &&
      authority.config_digest === work.binding.config_digest &&
      authority.workflow_id === work.binding.workflow_id,
    mismatch,
  );
  requireRebind(
    authority.user_instruction_ref === sourceApproval.record_id &&
      authority.user_instruction_ref === ownerNoCallPointer &&
      sourceApproval.principal === 'local-session:' + canonicalJsonDigest(nativeHandle) &&
      canonicalJsonDigest([...authority.implementation_paths].sort()) ===
        canonicalJsonDigest([...work.binding.implementation_paths].sort()),
    mismatch,
  );
}

/** Plan a same-attempt unissued continuation from actual config and native endpoint evidence. */

function planConfiguredFrontierContinuation(input: ConfiguredFrontierPlanInput): DeliveredContinuationPlan {
  const {
    root,
    config,
    workspaceId,
    workId,
    attempt,
    nativeHandle,
    actor,
    sourceTransitionId,
    ownerNoCallPointer,
    parentManifestRef,
    successorManifestRef,
    systemUpdateRef,
    sourceCorrectionRef,
  } = input;

  requireRebind(
    validContinuationIdentity(input) &&
      validContinuationAttribution(input) &&
      nativeHandle.trim() === nativeHandle &&
      actor.length <= 256,
    'configured frontier attribution is invalid',
  );

  const mismatch = 'original unissued Work or Journal no longer matches';
  const { project, identity, versions, work, journal, sourceScope } = captureContinuationSession(input, mismatch);

  requireRebind(
    work.workspace_id === workspaceId &&
      ['implementation', 'awaiting_followup'].includes(work.execution.phase) &&
      work.execution.assignment_attempts.every((entry) => ['completed', 'no_effect'].includes(entry.status)),
    mismatch,
  );

  const { access, intake, intakeRef } = readConfiguredContinuationIntake(input, work);
  requireConfiguredSourceAuthority(input, work, intake);

  const {
    edge,
    plan,
    runtimePaths,
    beforeCode,
    targetCode,
    parent,
    successor,
    systemUpdateOperationId,
    currentSourceScope,
    authorizedSourceChanges,
    sourceTransition,
  } = verifyConfiguredNativeEndpoint({
    root,
    config,
    workspaceId,
    identity,
    work,
    journal,
    intake,
    intakeRef,
    access,
    sourceTransitionId,
    parentManifestRef,
    successorManifestRef,
    systemUpdateRef,
    sourceCorrectionRef,
  });

  const selection = parseWorkItemSelection(intake.work_item, work.binding.team_id);
  requireRebind(
    project.project_ids.includes(selection.project) &&
      selectWorkflow(config, selection).workflow_id === work.binding.workflow_id,
    'current config no longer selects the original workflow',
  );

  const oldConfig = validateRuntimeConfigRepairTargetBytes(Buffer.from(plan.baseline_yaml), root),
    engine = readRetainedUnissuedSessionEngineSnapshot(
      {
        repositoryRoot: root,
        config: oldConfig,
        selection,
        context: { work_id: workId, attempt, scope_digest: sourceScope.digest },
        workflowId: work.binding.workflow_id,
        runId: journal.run_id,
        lifecycleRisk: work.lifecycle.risk,
      },
      { work, journal },
    ),
    targetConfigDigest = runtimeConfigDigest(config),
    action = projectConfiguredFrontierContinuationAction({ engine, journal, targetConfigDigest, currentSourceScope });

  const request = validateDeliveredWorkContinuationRequest({
    schema: 'DeliveredWorkContinuationRequest/v1',
    identity,
    attempt,
    nativeSessionHandle: nativeHandle,
    ...versions,
    priorConfigDigest: work.binding.config_digest,
    targetConfigDigest,
    targetSchemaDigest: edge.targetSchemaDigest,
    targetProjectContextDigest: project.project_context_digest,
    priorRuntimeCodeDigest: beforeCode.digest,
    targetRuntimeCodeDigest: targetCode.digest,
    forwardOperationId: systemUpdateOperationId,
    parentManifestDigest: sha(parent.bytes),
    successorManifestDigest: sha(successor.bytes),
    currentSourceScope,
    authorizedSourceChanges,
    sourceTransition,
    action,
    originalRequestPointer: ownerNoCallPointer,
  });

  return buildDeliveredContinuationPlan(input, runtimePaths, request);
}

function readContinuationCapture(
  { attempt, actionId, issueId, nativeHandle, ownerNoCallPointer }: DeliveredContinuationPlanInput,
  store: ContinuationSession['store'],
  identity: WorkIdentity,
) {
  const capture = store.readHistoricalTerminalSynthesisCapture(identity, attempt, actionId);
  requireRebind(
    capture?.schema === 'HistoricalTerminalSynthesisCustodyReceipt/v1' &&
      capture.issue_id === issueId &&
      capture.request.native_session_handle === nativeHandle &&
      capture.request.user_request_pointer === ownerNoCallPointer &&
      capture.terminal_status === 'known_terminal_unaccepted' &&
      capture.task_status === 'unfinished' &&
      capture.accepted_result === false &&
      capture.rights_granted === false &&
      capture.runtime_acceptance === false,
    'exact retained terminal body, owner or original request pointer is unavailable',
  );

  return capture;
}

function readHistoricalContinuationIntake(
  { root, config, nativeHandle }: DeliveredContinuationPlanInput,
  work: ContinuationSession['work'],
) {
  const sourceAccess = requireSafeRepositoryAccess(root),
    intakeRef = work.artifacts.find(
      (ref) => ref.artifact_id === 'local-session-intake' && ref.schema === 'VidaLocalSessionIntake/v1',
    );

  requireRebind(intakeRef, 'original local session intake is missing');

  const intakeBytes = sourceAccess.readBytes(intakeRef.path, 'original local session intake'),
    intake = parseRebindIntake(JSON.parse(intakeBytes.toString('utf8')));

  requireRebind(
    sha(intakeBytes) === intakeRef.sha256 &&
      intake.schema === 'VidaLocalSessionIntake/v1' &&
      intake.native_session_handle === nativeHandle &&
      Array.isArray(intake.runtime_code_paths) &&
      canonicalJsonDigest(intake.work_item) === work.binding.work_item_digest,
    'original intake bytes or owner binding changed',
  );
  const runtimePaths = runtimePackageCodePaths(config.runtime.bundle);
  requireRebind(
    runtimePaths.length > 0 && canonicalJsonDigest(intake.runtime_code_paths) === canonicalJsonDigest(runtimePaths),
    'original intake runtime inventory differs from the current canonical bundle',
  );

  return { sourceAccess, intake, runtimePaths };
}

function verifyHistoricalContinuationScope(
  { root, config, forwardOperationId }: DeliveredContinuationPlanInput,
  { work, sourceScope }: ContinuationSession,
  sourceAccess: SafeRepositoryAccess,
  targetDigest: string,
  sourceTransition: ReturnType<typeof validateClosedConfigTransitionProof>,
) {
  const lineage = readHistoricalContinuationLineage(
      root,
      config,
      forwardOperationId,
      work.binding.runtime_code_digest,
      targetDigest,
      sourceTransition,
    ),
    allowedScopePaths = [...work.lifecycle.scope.allowed_paths].sort(),
    currentSourceScope = snapshotDeclaredSources(sourceAccess, allowedScopePaths);

  requireRebind(
    allowedScopePaths.length > 0 &&
      canonicalJsonDigest(currentSourceScope.entries.map((entry) => entry.path)) ===
        canonicalJsonDigest(sourceScope.entries.map((entry) => entry.path)),
    'current Source snapshot no longer covers the exact original Work scope',
  );
  const authorizedSourceChanges = compareScopedSourceSnapshots(sourceScope, currentSourceScope);
  requireRebind(
    canonicalJsonDigest(authorizedSourceChanges) ===
      canonicalJsonDigest(lineage.sourceChanges.filter((change) => allowedScopePaths.includes(change.path))),
    'current Work source changes differ from the exact accepted Source beforeimage transition',
  );

  return { lineage, currentSourceScope, authorizedSourceChanges };
}

function requireContinuationReviewStage(config: AgentRuntimeConfig, workflowId: string) {
  const workflow = config.workflows[workflowId],
    reviewStage = workflow?.stages.find((stage) => stage.id === 'validate_parallel'),
    reviewAssignment = reviewStage?.assignments[0],
    reviewProfile = reviewAssignment && config.agents.profiles[reviewAssignment.profile],
    reviewTools = reviewProfile && config.agents.tool_policies[reviewProfile.tools_policy];

  requireRebind(
    reviewStage?.kind === 'validate' &&
      reviewStage.mode === 'parallel' &&
      reviewAssignment?.role === 'correctness-validator' &&
      reviewProfile?.mutation_scope === 'none' &&
      reviewProfile.tools_policy === 'read_only' &&
      reviewTools?.source_write === false,
    'current configured first review is not the read-only Core correctness validator',
  );

  return reviewStage;
}

async function planDeliveredWorkContinuation(
  input: DeliveredContinuationPlanInput,
): Promise<DeliveredContinuationPlan> {
  const {
    root,
    config,
    workId,
    attempt,
    actionId,
    issueId,
    nativeHandle,
    forwardOperationId,
    sourceTransitionId,
    ownerNoCallPointer,
  } = input;

  requireRebind(
    validContinuationIdentity(input) &&
      validContinuationAttribution(input) &&
      hash.test(actionId) &&
      validContinuationHandle(issueId),
    'delivered continuation attribution or identity is invalid',
  );

  const mismatch = 'original unfinished owner or journal no longer matches the continuation basis';

  const session = captureContinuationSession(input, mismatch);
  const { project, identity, store, versions, work, journal } = session;

  requireRebind(
    work.execution.phase === 'awaiting_followup' &&
      work.binding.config_digest !== runtimeConfigDigest(config) &&
      !work.execution.assignment_attempts.some((entry) => entry.status === 'started' || entry.status === 'uncertain'),
    mismatch,
  );

  const capture = readContinuationCapture(input, store, identity);

  const sourceTransition = validateClosedConfigTransitionProof(
    await readClosedSourceConfigTransition(root, config, sourceTransitionId, store),
  );

  const { sourceAccess, intake, runtimePaths } = readHistoricalContinuationIntake(input, work);

  const targetRuntimeCode = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, runtimePaths),
    targetConfigDigest = runtimeConfigDigest(config);

  requireRebind(
    targetConfigDigest === sourceTransition.transition.target_config_digest &&
      targetRuntimeCode.digest !== work.binding.runtime_code_digest,
    'current installed configuration or runtime bytes differ from the accepted Source transition',
  );

  const { lineage, currentSourceScope, authorizedSourceChanges } = verifyHistoricalContinuationScope(
    input,
    session,
    sourceAccess,
    targetRuntimeCode.digest,
    sourceTransition,
  );

  const selection = parseWorkItemSelection(intake.work_item, work.binding.team_id);
  requireRebind(
    project.project_ids.includes(intake.work_item.project_id) &&
      selectWorkflow(config, selection).workflow_id === work.binding.workflow_id,
    'current config no longer selects the original Work workflow and project',
  );

  const reviewStage = requireContinuationReviewStage(config, work.binding.workflow_id);

  const compiled = compileDevelopmentWorkflow(config, selection.team, work.binding.workflow_id, selection.risk_flags),
    reviewWaveIndex = compiled.waves.findIndex((wave) => wave.some((stage) => stage.id === reviewStage.id));

  requireRebind(reviewWaveIndex >= 0, 'current review stage is not in the configured workflow');

  const context = { work_id: workId, attempt, scope_digest: currentSourceScope.digest },
    reviewActions = sessionActionsForWave(config, selection, context, work.binding.workflow_id, reviewWaveIndex, []),
    reviewAction = reviewActions.find((action) => action.stage_id === reviewStage.id && action.assignment_index === 0);

  requireRebind(reviewAction, 'current review assignment did not produce a workflow action');

  const configuredContext = configuredContextForStage(root, config, work.binding.workflow_id, reviewStage.id, context),
    sessionRequest = buildSessionBridgeRequest({
      runId: journal.run_id,
      workflowId: work.binding.workflow_id,
      configDigest: targetConfigDigest,
      context,
      waveIndex: reviewWaveIndex,
      action: reviewAction,
      configuredContext,
      priorResults: [],
    }),
    action = projectHistoricalTerminalReviewAction({
      workflowId: work.binding.workflow_id,
      sourceScopeDigest: currentSourceScope.digest,
      targetConfigDigest,
      capture: {
        action_id: capture.action_id,
        issue_id: capture.issue_id,
        receipt_digest: canonicalJsonDigest(capture),
        body_sha256: capture.body_sha256,
        body_ref: capture.provenance.body_ref,
      },
      originalRequestPointer: ownerNoCallPointer,
      request: sessionRequest,
    });

  const request = validateDeliveredWorkContinuationRequest({
    schema: 'DeliveredWorkContinuationRequest/v1',
    identity,
    attempt,
    nativeSessionHandle: nativeHandle,
    ...versions,
    priorConfigDigest: work.binding.config_digest,
    targetConfigDigest,
    targetSchemaDigest: sha(
      readRuntimePackageResourceBytes(
        runtimePackageAccess(),
        'schemas/agent-runtime-config.v1.schema.json',
        'current config schema',
      ),
    ),
    targetProjectContextDigest: project.project_context_digest,
    priorRuntimeCodeDigest: work.binding.runtime_code_digest,
    targetRuntimeCodeDigest: targetRuntimeCode.digest,
    forwardOperationId,
    parentManifestDigest: lineage.parentManifestDigest,
    successorManifestDigest: lineage.successorManifestDigest,
    currentSourceScope,
    authorizedSourceChanges,
    sourceTransition,
    action,
    originalRequestPointer: ownerNoCallPointer,
  });

  return buildDeliveredContinuationPlan(input, runtimePaths, request);
}

/** Apply one frozen delivered-work plan through the Host owner/CAS boundary. */

export async function applyDeliveredWorkContinuationPlan({
  database,
  root,
  workspaceId,
  plan,
  rebuildPlan,
}: {
  database: SqliteDatabase;
  root: string;
  workspaceId: string;
  plan: DeliveredContinuationPlan;
  rebuildPlan: () => Promise<DeliveredContinuationPlan> | DeliveredContinuationPlan;
}) {
  requireRebind(
    plan?.schema === 'VidaDeliveredWorkContinuationPlan/v1' &&
      typeof rebuildPlan === 'function' &&
      canonicalJsonDigest({
        schema: plan.schema,
        repair_id: plan.repair_id,
        actor: plan.actor,
        timestamp: plan.timestamp,
        source_transition_id: plan.source_transition_id,
        runtime_code_paths: plan.runtime_code_paths,
        request: plan.request,
      }) === plan.digest,
    'frozen delivered continuation plan is invalid',
  );

  const verifier: import('../src/orchestration/delivered-work-continuation.ts').DeliveredWorkContinuationVerifier = {
    principal: 'vida-agent-delivered-work-continuation',
    verify: async (request, snapshot) => {
      const current = await rebuildPlan();
      requireRebind(
        current.digest === plan.digest &&
          canonicalJsonDigest(current.request) === canonicalJsonDigest(request) &&
          snapshot.workVersion?.revision === request.expectedWork.revision &&
          snapshot.workVersion?.digest === request.expectedWork.digest &&
          snapshot.ledgerVersion?.revision === request.expectedLedger.revision &&
          snapshot.ledgerVersion?.digest === request.expectedLedger.digest &&
          snapshot.maintenanceGeneration === request.expectedMaintenanceGeneration,
        'delivered continuation plan, owner CAS or current Source proof changed',
      );

      return {
        schema: 'VidaDeliveredWorkContinuationAuthorization/v1',
        request_digest: canonicalJsonDigest(request),
        principal: 'vida-agent-delivered-work-continuation',
        transition_digest: request.sourceTransition.transition_digest,
        action_digest: canonicalJsonDigest(request.action),
      };
    },
  };

  const store = createCliHostStateStore(
    database,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
    undefined,
    undefined,
    verifier,
  );

  return store.continueDeliveredWork(plan.request);
}

function sameRepairIntent(
  left: RuntimeCodeRebindPlan | DeliveredContinuationPlan,
  right: RuntimeCodeRebindPlan | DeliveredContinuationPlan,
): boolean {
  const stable = (plan: RuntimeCodeRebindPlan | DeliveredContinuationPlan) => {
    const {
      expectedWork: _expectedWork,
      expectedLedger: _expectedLedger,
      expectedMaintenanceGeneration: _expectedMaintenanceGeneration,
      ...request
    } = plan.request;

    return {
      repair_id: plan.repair_id,
      actor: plan.actor,
      timestamp: plan.timestamp,
      runtime_code_paths: plan.runtime_code_paths,
      request,
    };
  };

  return canonicalJsonDigest(stable(left)) === canonicalJsonDigest(stable(right));
}

function runtimeCodePlanCorrectionOptions(
  request: RuntimeCodeRebindPlan['request'],
): Pick<
  RuntimeCodeRebindPlanInput,
  'correctionId' | 'focusedFailureCorrection' | 'ownerCorrectionPointer' | 'ownerNoCallPointer'
> {
  const result: Pick<
    RuntimeCodeRebindPlanInput,
    'correctionId' | 'focusedFailureCorrection' | 'ownerCorrectionPointer' | 'ownerNoCallPointer'
  > = {};

  if (request.ownerNoCallPointer !== undefined)
    Object.assign(result, { ownerNoCallPointer: request.ownerNoCallPointer });

  if (request.synthesisCorrection !== undefined)
    Object.assign(result, { correctionId: request.synthesisCorrection.correctionId });

  if (request.focusedFailureCorrection)
    Object.assign(result, { ownerCorrectionPointer: request.focusedFailureCorrection.ownerCorrectionPointer });
  else if (request.synthesisCorrection)
    Object.assign(result, { ownerCorrectionPointer: request.synthesisCorrection.ownerCorrectionPointer });

  if (request.focusedFailureCorrection) Object.assign(result, { focusedFailureCorrection: true });

  return result;
}

function currentPlan(
  database: SqliteDatabase,
  root: string,
  config: AgentRuntimeConfig,
  workspaceId: string,
  plan: RuntimeCodeRebindPlan,
  request = plan.request,
): RuntimeCodeRebindPlan {
  return planRuntimeCodeRebind({
    database,
    root,
    config,
    workspaceId,
    projectIds: request.identity.project_ids,
    workId: request.identity.work_id,
    attempt: request.attempt,
    actionId: request.actionId,
    issueId: request.issueId,
    nativeHandle: request.nativeSessionHandle,
    repairId: plan.repair_id,
    actor: plan.actor,
    timestamp: plan.timestamp,
    forwardOperationId: request.forwardOperationId,
    ...runtimeCodePlanCorrectionOptions(request),
  });
}

const initialSourceFrontierRequestKeys = [
  'schema',
  'identity',
  'attempt',
  'actionId',
  'nativeSessionHandle',
  'leaseGeneration',
  'expectedWork',
  'expectedLedger',
  'expectedJournal',
  'expectedMaintenanceGeneration',
  'initialContinuationId',
  'initialContinuationRequestDigest',
  'configDigest',
  'sourceScopeDigest',
  'oldRuntimeCodeDigest',
  'newRuntimeCodeDigest',
  'runtimeCodePaths',
  'parentManifestRef',
  'parentManifestDigest',
  'successorManifestRef',
  'successorManifestDigest',
  'systemUpdateRef',
  'systemUpdateOperationId',
  'nativeSelfAttestationDigest',
];

function initialSourceFrontierKeySet(value: unknown, keys: readonly string[]): boolean {
  return (
    isPlainRecord(value) &&
    Reflect.ownKeys(value).length === keys.length &&
    Reflect.ownKeys(value).every((key) => isStringValue(key) && keys.includes(key))
  );
}

function initialSourceFrontierExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return initialSourceFrontierKeySet(value, keys);
}

/**
 * HostStateStore.readWorkSessionJournal checks the row digest and calls
 * validateWorkSessionBinding. The existing engine/lineage reader validates the
 * retained completed prefix and Source-scope relationship; this guard only
 * narrows fields read directly by the CLI and preserves the full journal.
 */
function frontierWaveIndex(step: string | null | undefined) {
  const match = /^wave-(0|[1-9][0-9]*)$/.exec(step ?? '');

  return match ? Number(match[1]) : -1;
}

function validFrontierJournalKeys(value: ReturnType<typeof rebindRecord>) {
  const allowedKeys = [
    'schema',
    'workspace_id',
    'work_id',
    'attempt',
    'run_id',
    'corrective_execution',
    'source_scope',
    'research_wave_exposure',
    'step_id',
    'items',
    'completed',
  ];

  return Reflect.ownKeys(value).every((key) => isStringValue(key) && allowedKeys.includes(key));
}

function matchesFrontierJournalRun(
  value: ReturnType<typeof rebindRecord>,
  workspaceId: string,
  workId: string,
  attempt: number,
): value is ReturnType<typeof rebindRecord> & { run_id: string } {
  return (
    value.schema === 'MastraSessionLedger/v1' &&
    value.workspace_id === workspaceId &&
    value.work_id === workId &&
    value.attempt === attempt &&
    isStringValue(value.run_id) &&
    value.run_id.length > 0 &&
    value.corrective_execution == null &&
    value.research_wave_exposure === undefined
  );
}

function validJournalSourceScope({ source_scope: scope }: ReturnType<typeof rebindRecord>) {
  return isPlainRecord(scope) && scope.schema === 'ScopedSourceSnapshot/v1' && isStringValue(scope.digest);
}

function validFrontierWave(currentItems: readonly unknown[], runId: string, waveIndex: number) {
  if (waveIndex < 0) return false;

  for (const rawItem of currentItems) {
    if (!isPlainRecord(rawItem)) return false;

    try {
      const request = parseSessionBridgeRequest(rawItem.request);

      if (request.run_id !== runId || request.wave_index !== waveIndex) return false;
    } catch {
      return false;
    }
  }

  return true;
}

function isInitialSourceFrontierJournal(
  value: unknown,
  workspaceId: string,
  workId: string,
  attempt: number,
): value is MastraSessionLedgerState {
  if (
    !isPlainRecord(value) ||
    !validFrontierJournalKeys(value) ||
    !matchesFrontierJournalRun(value, workspaceId, workId, attempt) ||
    (value.step_id !== null && !isStringValue(value.step_id)) ||
    !validJournalSourceScope(value) ||
    !Array.isArray(value.items) ||
    !Array.isArray(value.completed)
  )
    return false;

  if (value.step_id === null) return value.items.length === 0;

  return validFrontierWave(value.items, value.run_id, frontierWaveIndex(value.step_id));
}

function readInitialSourceFrontierPlan(root: string, repairId: string): InitialSourceFrontierPlan {
  const access = requireSafeRepositoryAccess(root),
    relative = initialSourceFrontierPlanPath(repairId),
    bytes = access.readBytes(relative, 'initial-source frontier code-rebind plan');

  requireRebind(bytes.length <= 1024 * 1024, 'initial-source frontier plan exceeds its byte bound');
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  requireRebind(
    initialSourceFrontierExactKeys(parsed, ['schema', 'repair_id', 'request', 'endpoint_proof', 'digest']) &&
      parsed.schema === 'InitialSourceFrontierCodeRebindPlan/v1' &&
      parsed.repair_id === repairId &&
      isStringValue(parsed.digest) &&
      hash.test(parsed.digest),
    'initial-source frontier plan identity or digest differs',
  );

  const request = validateInitialSourceFrontierCodeRebindRequest(parsed.request),
    endpointProof = validateInitialSourceFrontierCodeRebindVerifiedCurrent(parsed.endpoint_proof, request),
    body = {
      schema: 'InitialSourceFrontierCodeRebindPlan/v1',
      repair_id: repairId,
      request,
      endpoint_proof: endpointProof,
    } satisfies Omit<InitialSourceFrontierPlan, 'digest'>;

  requireRebind(
    request.schema === 'InitialSourceFrontierCodeRebindRequest/v1' && parsed.digest === canonicalJsonDigest(body),
    'initial-source frontier plan digest differs',
  );

  return { ...body, digest: parsed.digest };
}

function writeInitialSourceFrontierPlan(root: string, repairId: string, plan: InitialSourceFrontierPlan) {
  const access = requireSafeRepositoryAccess(root),
    relative = initialSourceFrontierPlanPath(repairId);

  access.ensureDirectory(`.agent/work/${repairId}`, 'initial-source frontier plan root');

  if (access.fileExists(relative, 'initial-source frontier plan presence')) {
    const prior = readInitialSourceFrontierPlan(root, repairId);
    requireRebind(
      canonicalJsonDigest(prior) === canonicalJsonDigest(plan),
      'existing initial-source frontier plan differs from the current proof',
    );

    return;
  }

  access.writeExclusive(relative, `${JSON.stringify(plan, null, 2)}\n`, 'initial-source frontier plan');
}

function frontierManifestPaths(manifest: unknown, bundle: string): string[] {
  requireRebind(
    isPlainRecord(manifest) &&
      manifest.schema === 'VidaStandaloneBuild/v1' &&
      Array.isArray(manifest.inputs) &&
      manifest.inputs.length > 0 &&
      manifest.inputs.length <= 2048,
    'native runtime manifest inventory is invalid',
  );
  const inputs: unknown[] = manifest.inputs;

  const paths = inputs
    .map((entry) => {
      requireRebind(
        isPlainRecord(entry) && isStringValue(entry.path) && entry.path.length > 0 && entry.path.length <= 512,
        'native runtime manifest path is invalid',
      );

      return `${bundle}/${entry.path}`;
    })
    .sort();

  requireRebind(new Set(paths).size === paths.length, 'native runtime manifest inventory contains duplicate paths');

  return paths;
}

function matchesFrontierVersions(
  state: InitialSourceFrontierCodeRebindState,
  request: InitialSourceFrontierCodeRebindRequest,
) {
  const { host } = state;

  return (
    host.workVersion &&
    host.ledgerVersion &&
    host.workVersion.revision === request.expectedWork.revision &&
    host.workVersion.digest === request.expectedWork.digest &&
    host.ledgerVersion.revision === request.expectedLedger.revision &&
    host.ledgerVersion.digest === request.expectedLedger.digest &&
    state.journal.version.revision === request.expectedJournal.revision &&
    state.journal.version.digest === request.expectedJournal.digest &&
    host.maintenanceGeneration === request.expectedMaintenanceGeneration
  );
}

function matchesFrontierReceipt(
  state: InitialSourceFrontierCodeRebindState,
  request: InitialSourceFrontierCodeRebindRequest,
) {
  const receipt = state.initialReceipt;

  return (
    canonicalJsonDigest(request.identity) === canonicalJsonDigest(receipt.request.identity) &&
    receipt.continuation_id === request.initialContinuationId &&
    receipt.request_digest === request.initialContinuationRequestDigest &&
    receipt.status === 'initial_request_ready' &&
    request.nativeSessionHandle === receipt.request.nativeSessionHandle &&
    request.attempt === receipt.request.attempt
  );
}

function matchesFrontierIdentity(
  state: InitialSourceFrontierCodeRebindState,
  request: InitialSourceFrontierCodeRebindRequest,
) {
  const work = state.host.work;

  return (
    work &&
    work.binding.repository_id === request.identity.repository_id &&
    work.binding.lifecycle_work_id === request.identity.work_id &&
    canonicalJsonDigest(work.binding.project_ids) === canonicalJsonDigest(request.identity.project_ids) &&
    work.binding.integrations_digest === request.identity.integrations_digest
  );
}

type FrontierEndpoint = {
  root: string;
  config: AgentRuntimeConfig;
  access: SafeRepositoryAccess;
  request: InitialSourceFrontierCodeRebindRequest;
  state: InitialSourceFrontierCodeRebindState;
};

type FrontierWork = NonNullable<InitialSourceFrontierCodeRebindState['host']['work']>;

type FrontierLedger = NonNullable<InitialSourceFrontierCodeRebindState['host']['ledger']>;

function matchesFrontierExecution(work: FrontierWork, { state, request }: FrontierEndpoint, configDigest: string) {
  const journal = state.journal.state;

  return (
    request.configDigest === configDigest &&
    work.binding.config_digest === configDigest &&
    work.lifecycle.phase === 'INTAKE' &&
    work.lifecycle.seal === null &&
    work.execution.status === 'active' &&
    work.execution.run_id === journal.run_id &&
    work.binding.runtime_code_digest === request.oldRuntimeCodeDigest &&
    work.binding.runtime_source_revision === request.oldRuntimeCodeDigest &&
    work.lease?.thread_id === request.nativeSessionHandle &&
    work.lease.generation === request.leaseGeneration
  );
}

function matchesFrontierJournal(work: FrontierWork, { state, request }: FrontierEndpoint) {
  const journal = state.journal.state;

  return (
    journal.schema === 'MastraSessionLedger/v1' &&
    journal.work_id === request.identity.work_id &&
    journal.attempt === request.attempt &&
    journal.source_scope?.digest === request.sourceScopeDigest &&
    work.binding.work_source_revision === request.sourceScopeDigest &&
    !work.execution.assignment_attempts.some((entry) => entry.status === 'started' || entry.status === 'uncertain') &&
    journal.corrective_execution == null &&
    journal.research_wave_exposure === undefined
  );
}

function requireFrontierOwner(input: FrontierEndpoint) {
  const { state, request, config } = input;
  const { host } = state;
  const { work, ledger } = host;
  const configDigest = runtimeConfigDigest(config);
  const diagnostic = 'initial-source frontier owner, attempt, source, config or CAS binding differs';

  requireRebind(host.workVersion && host.ledgerVersion && work && work.lease && ledger, diagnostic);
  requireRebind(
    matchesFrontierVersions(state, request) &&
      matchesFrontierReceipt(state, request) &&
      matchesFrontierExecution(work, input, configDigest) &&
      matchesFrontierIdentity(state, request) &&
      matchesFrontierJournal(work, input),
    diagnostic,
  );

  return { work, ledger, configDigest };
}

function matchesExecutionResources(
  ticket: FrontierLedger['tickets'][number],
  claim: FrontierLedger['claims'][number],
  workId: string,
) {
  const active = canonicalJsonDigest(ticket.active_resources);

  return (
    active === canonicalJsonDigest(['execution:' + workId]) &&
    canonicalJsonDigest(ticket.exclusive_resources) === active &&
    canonicalJsonDigest(claim.resources) === active
  );
}

function requireFrontierClaim(
  ledger: FrontierLedger,
  work: FrontierWork,
  request: InitialSourceFrontierCodeRebindRequest,
) {
  const diagnostic = 'initial-source frontier recovery-control claim is not the exact owner claim';
  const lease = work.lease;
  requireRebind(lease, 'initial-source frontier owner lease is missing');

  const ticket = ledger.tickets.find((entry) => entry.ticket_id === lease.ticket_id),
    claim = ledger.claims.find(
      (entry) =>
        entry.ticket_id === lease.ticket_id &&
        entry.work_id === request.identity.work_id &&
        entry.thread_id === request.nativeSessionHandle &&
        entry.status === 'active',
    );

  requireRebind(
    ticket?.status === 'active' &&
      ticket.generation === request.leaseGeneration &&
      ticket.thread_id === request.nativeSessionHandle &&
      ticket.work_id === request.identity.work_id &&
      claim,
    diagnostic,
  );

  requireRebind(
    isStringValue(ticket.expires_at) &&
      Number.isFinite(Date.parse(ticket.expires_at)) &&
      ticket.expires_at === claim.lease_expires_at &&
      matchesExecutionResources(ticket, claim, request.identity.work_id),
    diagnostic,
  );
}

function readFrontierSelection({ access, config, request, state }: FrontierEndpoint, work: FrontierWork) {
  const receipt = state.initialReceipt;

  const sourcePaths = [...work.lifecycle.scope.allowed_paths].sort(),
    currentSourceScope = snapshotDeclaredSources(access, sourcePaths);

  requireRebind(
    canonicalJsonDigest(sourcePaths) ===
      canonicalJsonDigest(receipt.request.currentSourceScope.entries.map((entry) => entry.path)) &&
      currentSourceScope.digest === request.sourceScopeDigest &&
      currentSourceScope.digest === receipt.request.currentSourceScope.digest,
    'initial-source frontier task Source changed',
  );

  const intakeRefs = work.artifacts.filter(
    (entry) => entry.artifact_id === 'local-session-intake' && entry.schema === 'VidaLocalSessionIntake/v1',
  );

  const intakeRef = intakeRefs[0];
  requireRebind(intakeRefs.length === 1 && intakeRef, 'initial-source frontier intake is missing or ambiguous');

  const intakeFile = validatedJson(access, intakeRef.path, 'initial-source frontier intake'),
    intake: unknown = intakeFile.value;

  requireRebind(isPlainRecord(intake), 'initial-source frontier intake is not a record');
  const workItem = intake.work_item;
  requireRebind(
    sha(intakeFile.bytes) === intakeRef.sha256 &&
      intake.schema === 'VidaLocalSessionIntake/v1' &&
      intake.native_session_handle === request.nativeSessionHandle &&
      isPlainRecord(workItem) &&
      canonicalJsonDigest(workItem) === work.binding.work_item_digest &&
      workItem.schema === 'WorkItem/v1',
    'initial-source frontier intake or selection binding differs',
  );
  const selection = parseWorkItemSelection(workItem, work.binding.team_id);
  requireRebind(
    request.identity.project_ids.includes(selection.project) &&
      selectWorkflow(config, selection).workflow_id === work.binding.workflow_id,
    'initial-source frontier current workflow selection differs',
  );

  return selection;
}

function requireFrontierAction(input: FrontierEndpoint, work: FrontierWork, configDigest: string) {
  const { root, config, request, state } = input;
  const journal = state.journal.state;
  const receipt = state.initialReceipt;
  const selection = readFrontierSelection(input, work);

  const context = {
    work_id: request.identity.work_id,
    attempt: request.attempt,
    scope_digest: request.sourceScopeDigest,
  };

  const engine = readInitialSourceContinuationSessionEngineSnapshot(
    {
      repositoryRoot: root,
      config,
      selection,
      context,
      workflowId: work.binding.workflow_id,
      runId: journal.run_id,
      lifecycleRisk: work.lifecycle.risk,
    },
    receipt,
    { ...state.journal, resume_status: mastraLedgerStatus(journal) },
    state.host,
  );

  const waveIndex = frontierWaveIndex(journal.step_id),
    currentActions = sessionActionsForWave(
      config,
      selection,
      context,
      work.binding.workflow_id,
      waveIndex,
      [],
      undefined,
      work.lifecycle.risk,
    );

  requireRebind(
    waveIndex >= 0 &&
      engine.status === 'suspended' &&
      engine.step_id === journal.step_id &&
      currentActions.every(
        (action) => action.mutation_scope === 'none' && !action.resolved_profile.tools_policy.source_write,
      ),
    'initial-source frontier is not the current configured readonly wave',
  );

  const currentRequests = currentActions.map((action) =>
    buildSessionBridgeRequest({
      runId: journal.run_id,
      workflowId: work.binding.workflow_id,
      configDigest,
      context,
      waveIndex,
      action,
      configuredContext: configuredContextForStage(root, config, work.binding.workflow_id, action.stage_id, context),
      priorResults: engine.observations,
    }),
  );

  const currentRequest = currentRequests[0];
  requireRebind(
    currentRequests.length === 1 && currentRequest,
    'initial-source frontier is not the unique current unissued readonly action',
  );
  requireRebind(
    canonicalJsonDigest(currentRequests) === canonicalJsonDigest(journal.items.map((item) => item.request)) &&
      currentRequest.action_id === request.actionId &&
      currentRequest.run_id === journal.run_id &&
      currentRequest.config_digest === request.configDigest &&
      currentRequest.scope_digest === request.sourceScopeDigest,
    'initial-source frontier current action differs from the unique unissued readonly action',
  );
}

function readFrontierInventory({ config, request, access }: FrontierEndpoint) {
  const runtimePaths = [...runtimePackageCodePaths(config.runtime.bundle)].sort();
  requireRebind(
    runtimePaths.length > 0 &&
      runtimePaths.length <= 2048 &&
      new Set(runtimePaths).size === runtimePaths.length &&
      canonicalJsonDigest(runtimePaths) === canonicalJsonDigest(request.runtimeCodePaths),
    'current package runtime inventory differs from the request',
  );

  const parent = validatedJson(access, request.parentManifestRef, 'parent native manifest'),
    successor = validatedJson(access, request.successorManifestRef, 'successor native manifest'),
    update = validatedJson(access, request.systemUpdateRef, 'native system update'),
    invalidEvidence = 'native endpoint evidence is not a record',
    parentManifest = rebindRecord(parent.value, invalidEvidence),
    successorManifest = rebindRecord(successor.value, invalidEvidence),
    updateValue = rebindRecord(update.value, invalidEvidence);

  const parentInputs = new Set(frontierManifestPaths(parentManifest, config.runtime.bundle)),
    successorInputs = new Set(frontierManifestPaths(successorManifest, config.runtime.bundle)),
    parentRuntimePaths = runtimePaths.filter((relative) => parentInputs.has(relative));

  requireRebind(
    parentRuntimePaths.length > 0 && runtimePaths.every((relative) => successorInputs.has(relative)),
    'native endpoint is missing its declared runtime inventory',
  );

  return { runtimePaths, parent, successor, parentManifest, successorManifest, updateValue, parentRuntimePaths };
}

function readInitialSourceFrontierNativeEndpoint(
  input: FrontierEndpoint,
): InitialSourceFrontierCodeRebindVerifiedCurrent {
  const { root, config, request } = input;
  const { work, ledger, configDigest } = requireFrontierOwner(input);
  requireFrontierClaim(ledger, work, request);
  requireFrontierAction(input, work, configDigest);

  const { runtimePaths, parent, successor, parentManifest, successorManifest, updateValue, parentRuntimePaths } =
    readFrontierInventory(input);

  const self = currentNativeSelfAttestation();
  requireRebind(self, 'initial-source frontier requires current native self-attestation');

  const beforeCode = snapshotRuntimeManifestSources(parentManifest, config.runtime.bundle, parentRuntimePaths),
    targetCode = snapshotRuntimeManifestSources(successorManifest, config.runtime.bundle, runtimePaths),
    currentCode = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, runtimePaths),
    installation = updateValue.installation_observation,
    asset = successorManifest.asset;

  requireRebind(
    isPlainRecord(installation) &&
      isPlainRecord(asset) &&
      beforeCode.digest === request.oldRuntimeCodeDigest &&
      targetCode.digest === currentCode.digest &&
      beforeCode.digest !== targetCode.digest &&
      matchesNativeManifest(successorManifest, asset, self) &&
      matchesNativeUpdate(updateValue, installation, self),
    'parent/target code, current native installation or system update differ',
  );

  requireRebind(
    matchesReleaseOwner(root, updateValue.operation_id, self),
    'native system update is not the current release-owner operation',
  );

  const proof = {
    runtimeCodePaths: runtimePaths,
    oldRuntimeCodeDigest: beforeCode.digest,
    newRuntimeCodeDigest: targetCode.digest,
    parentManifestRef: request.parentManifestRef,
    parentManifestDigest: sha(parent.bytes),
    successorManifestRef: request.successorManifestRef,
    successorManifestDigest: sha(successor.bytes),
    systemUpdateRef: request.systemUpdateRef,
    systemUpdateOperationId: updateValue.operation_id,
    nativeSelfAttestationDigest: canonicalJsonDigest(self),
  };

  return proof;
}

function verifyInitialSourceFrontierNativeEndpoint({
  root,
  config,
  access,
  request,
  state,
}: {
  root: string;
  config: AgentRuntimeConfig;
  access: SafeRepositoryAccess;
  request: InitialSourceFrontierCodeRebindRequest;
  state: InitialSourceFrontierCodeRebindState;
}): InitialSourceFrontierCodeRebindVerifiedCurrent {
  const proof = readInitialSourceFrontierNativeEndpoint({ root, config, access, request, state });
  requireRebind(
    canonicalJsonDigest(proof) ===
      canonicalJsonDigest({
        runtimeCodePaths: request.runtimeCodePaths,
        oldRuntimeCodeDigest: request.oldRuntimeCodeDigest,
        newRuntimeCodeDigest: request.newRuntimeCodeDigest,
        parentManifestRef: request.parentManifestRef,
        parentManifestDigest: request.parentManifestDigest,
        successorManifestRef: request.successorManifestRef,
        successorManifestDigest: request.successorManifestDigest,
        systemUpdateRef: request.systemUpdateRef,
        systemUpdateOperationId: request.systemUpdateOperationId,
        nativeSelfAttestationDigest: request.nativeSelfAttestationDigest,
      }),
    'initial-source frontier native endpoint proof differs from the request',
  );

  return proof;
}

function validFrontierProjects(projectIds: readonly string[]) {
  return (
    Array.isArray(projectIds) &&
    projectIds.length > 0 &&
    projectIds.length <= 64 &&
    projectIds.every((id, index, ids: readonly string[]) => {
      const previous = ids[index - 1];

      return isStringValue(id) && identifier.test(id) && (index === 0 || (previous !== undefined && previous < id));
    })
  );
}

type FrontierPlanningInput = {
  database: SqliteDatabase;
  root: string;
  config: AgentRuntimeConfig;
  workspaceId: string;
  projectIds: readonly string[];
  workId: string;
  attempt: number;
  actionId: string;
  repairId: string;
  parentManifestRef: string;
  successorManifestRef: string;
  systemUpdateRef: string;
};

function requireFrontierInput({
  repairId,
  workId,
  attempt,
  actionId,
  projectIds,
  parentManifestRef,
  successorManifestRef,
  systemUpdateRef,
}: FrontierPlanningInput) {
  requireRebind(
    identifier.test(repairId) &&
      identifier.test(workId) &&
      Number.isSafeInteger(attempt) &&
      attempt > 0 &&
      hash.test(actionId) &&
      validFrontierProjects(projectIds) &&
      [parentManifestRef, successorManifestRef, systemUpdateRef].every(isSafePublishedSourcePath),
    'initial-source frontier plan inputs are invalid',
  );
}

function planInitialSourceFrontierCodeRebind(input: FrontierPlanningInput): InitialSourceFrontierPlan {
  requireFrontierInput(input);

  const {
    database,
    root,
    config,
    workspaceId,
    projectIds,
    workId,
    attempt,
    actionId,
    repairId,
    parentManifestRef,
    successorManifestRef,
    systemUpdateRef,
  } = input;

  const project = loadProjectSetContext(root, config, config.repository.repository_id, projectIds),
    identity = {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: workId,
    },
    store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root),
    captured = store.readWorkSessionSnapshot(identity, attempt),
    host = captured.host,
    journalRow = captured.journal,
    initialReceipt = store.readInitialSourceContinuationReceipt(identity, attempt);

  if (!journalRow || journalRow.attempt !== attempt)
    throw new Error('vida runtime-code rebind: initial-source frontier Host journal is missing');
  const journalValue = journalRow.state;

  if (!isInitialSourceFrontierJournal(journalValue, workspaceId, workId, attempt))
    throw new Error('vida runtime-code rebind: initial-source frontier Host journal shape or run binding differs');
  const journalState = journalValue;
  requireRebind(initialReceipt, 'initial-source continuation receipt is missing');

  const state = {
      host,
      journal: { version: journalRow.version, state: journalState, resume_status: mastraLedgerStatus(journalState) },
      initialReceipt,
    },
    runtimePaths = [...runtimePackageCodePaths(config.runtime.bundle)].sort();

  const lease = host.work?.lease,
    expectedWork = host.workVersion,
    expectedLedger = host.ledgerVersion,
    sourceScopeDigest = journalState.source_scope?.digest,
    oldRuntimeCodeDigest = host.work?.binding.runtime_code_digest;

  requireRebind(
    lease && expectedWork && expectedLedger && isStringValue(sourceScopeDigest) && isStringValue(oldRuntimeCodeDigest),
    'initial-source frontier request owner, scope or CAS state is incomplete',
  );

  const endpointInput = {
    schema: 'InitialSourceFrontierCodeRebindRequest/v1',
    identity,
    attempt,
    actionId,
    nativeSessionHandle: initialReceipt.request.nativeSessionHandle,
    leaseGeneration: lease.generation,
    expectedWork,
    expectedLedger,
    expectedJournal: journalRow.version,
    expectedMaintenanceGeneration: host.maintenanceGeneration,
    initialContinuationId: initialReceipt.continuation_id,
    initialContinuationRequestDigest: initialReceipt.request_digest,
    configDigest: runtimeConfigDigest(config),
    sourceScopeDigest,
    oldRuntimeCodeDigest,
    newRuntimeCodeDigest: '',
    runtimeCodePaths: runtimePaths,
    parentManifestRef,
    parentManifestDigest: '0'.repeat(64),
    successorManifestRef,
    successorManifestDigest: '0'.repeat(64),
    systemUpdateRef,
    systemUpdateOperationId: 'pending',
    nativeSelfAttestationDigest: '0'.repeat(64),
  } satisfies InitialSourceFrontierCodeRebindRequest;

  const preliminaryProof = readInitialSourceFrontierNativeEndpoint({
    root,
    config,
    access: requireSafeRepositoryAccess(root),
    request: endpointInput,
    state,
  });

  const request = {
    ...endpointInput,
    newRuntimeCodeDigest: preliminaryProof.newRuntimeCodeDigest,
    parentManifestDigest: preliminaryProof.parentManifestDigest,
    successorManifestDigest: preliminaryProof.successorManifestDigest,
    systemUpdateOperationId: preliminaryProof.systemUpdateOperationId,
    nativeSelfAttestationDigest: preliminaryProof.nativeSelfAttestationDigest,
  } satisfies InitialSourceFrontierCodeRebindRequest;

  const endpointProof = verifyInitialSourceFrontierNativeEndpoint({
    root,
    config,
    access: requireSafeRepositoryAccess(root),
    request,
    state,
  });

  if (!initialSourceFrontierKeySet(request, initialSourceFrontierRequestKeys))
    throw new Error('vida runtime-code rebind: initial-source frontier request keys differ');

  const body = {
    schema: 'InitialSourceFrontierCodeRebindPlan/v1',
    repair_id: repairId,
    request,
    endpoint_proof: endpointProof,
  } satisfies Omit<InitialSourceFrontierPlan, 'digest'>;

  return { ...body, digest: canonicalJsonDigest(body) };
}

function initialSourceFrontierResult(
  status: string,
  plan: InitialSourceFrontierPlan,
  receipt?: InitialSourceFrontierCodeRebindReceipt | null,
) {
  const request = plan.request,
    version = receipt?.record?.work_version ?? request.expectedWork;

  return {
    status,
    repair_id: plan.repair_id,
    plan_digest: plan.digest,
    original_receipt_id: request.initialContinuationId,
    action_id: request.actionId,
    work_version: version,
    ledger_version: request.expectedLedger,
    journal_version: request.expectedJournal,
    maintenance_generation: request.expectedMaintenanceGeneration,
    old_runtime_code_digest: request.oldRuntimeCodeDigest,
    new_runtime_code_digest: request.newRuntimeCodeDigest,
    runtime_code_path_count: request.runtimeCodePaths.length,
    parent_manifest_ref: request.parentManifestRef,
    successor_manifest_ref: request.successorManifestRef,
    system_update_operation_id: request.systemUpdateOperationId,
    native_self_attestation_digest: request.nativeSelfAttestationDigest,
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  };
}

type RebindContext = { database: SqliteDatabase; root: string; config: AgentRuntimeConfig; workspaceId: string };

function planFrontierFromOptions(context: RebindContext, values: ParsedRuntimeCodeRebindArgs) {
  const { root } = context;

  const repairId = values['--repair-id'],
    mode = values['--mode'];

  const plan = planInitialSourceFrontierCodeRebind({
    ...context,
    projectIds: requiredRuntimeCodeOption(values, '--projects').split(','),
    workId: requiredRuntimeCodeOption(values, '--work-id'),
    attempt: Number(requiredRuntimeCodeOption(values, '--attempt')),
    actionId: requiredRuntimeCodeOption(values, '--action-id'),
    repairId,
    parentManifestRef: requiredRuntimeCodeOption(values, '--parent-manifest'),
    successorManifestRef: requiredRuntimeCodeOption(values, '--successor-manifest'),
    systemUpdateRef: requiredRuntimeCodeOption(values, '--system-update'),
  });

  if (mode === 'plan') writeInitialSourceFrontierPlan(root, repairId, plan);

  return initialSourceFrontierResult(mode === 'plan' ? 'planned' : 'rebindable_initial_source_frontier', plan);
}

function applyFrontierRebind({ root, config, database, workspaceId }: RebindContext, repairId: string) {
  const plan = readInitialSourceFrontierPlan(root, repairId),
    project = loadProjectSetContext(root, config, config.repository.repository_id, plan.request.identity.project_ids),
    identity = {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: plan.request.identity.work_id,
    },
    store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root),
    existing = store.readInitialSourceFrontierCodeRebindReceipt(
      identity,
      plan.request.attempt,
      plan.request.initialContinuationId,
    );

  if (existing) {
    requireRebind(
      existing.status === 'rebound' &&
        existing.record.request_digest === canonicalJsonDigest(plan.request) &&
        canonicalJsonDigest(existing.record.request) === canonicalJsonDigest(plan.request) &&
        existing.current_runtime_code_digest === plan.request.newRuntimeCodeDigest,
      'existing initial-source frontier receipt differs from the frozen plan',
    );

    return initialSourceFrontierResult('already_rebound', plan, existing);
  }

  requireFreshFrontierPlan({ root, config, database, workspaceId }, plan);

  const receipt = store.commitReadOnlyFrontierRuntimeCode(
    plan.request,
    (request: InitialSourceFrontierCodeRebindRequest, state: InitialSourceFrontierCodeRebindState) =>
      verifyInitialSourceFrontierNativeEndpoint({
        root,
        config,
        access: requireSafeRepositoryAccess(root),
        request,
        state,
      }),
  );

  const persisted = store.readInitialSourceFrontierCodeRebindReceipt(
    identity,
    plan.request.attempt,
    plan.request.initialContinuationId,
  );

  requireRebind(
    persisted &&
      persisted.record_digest === receipt.record_digest &&
      canonicalJsonDigest(persisted) === canonicalJsonDigest(receipt),
    'initial-source frontier Host receipt did not persist exactly',
  );

  return initialSourceFrontierResult('rebound', plan, persisted);
}

function requireFreshFrontierPlan(context: RebindContext, plan: InitialSourceFrontierPlan) {
  const currentPlan = planInitialSourceFrontierCodeRebind({
    ...context,
    projectIds: plan.request.identity.project_ids,
    workId: plan.request.identity.work_id,
    attempt: plan.request.attempt,
    actionId: plan.request.actionId,
    repairId: plan.repair_id,
    parentManifestRef: plan.request.parentManifestRef,
    successorManifestRef: plan.request.successorManifestRef,
    systemUpdateRef: plan.request.systemUpdateRef,
  });

  requireRebind(
    currentPlan.digest === plan.digest &&
      canonicalJsonDigest(currentPlan.request) === canonicalJsonDigest(plan.request) &&
      canonicalJsonDigest(currentPlan.endpoint_proof) === canonicalJsonDigest(plan.endpoint_proof),
    'initial-source frontier plan differs from fresh Host or native evidence',
  );
}

function runtimeCodePlanOptions(
  values: RuntimeCodeRebindArgs,
  basis: string,
): Omit<RuntimeCodeRebindPlanInput, 'config' | 'database' | 'root' | 'workspaceId'> {
  const result: Omit<RuntimeCodeRebindPlanInput, 'config' | 'database' | 'root' | 'workspaceId'> = {
    projectIds: requiredRuntimeCodeOption(values, '--projects').split(','),
    workId: requiredRuntimeCodeOption(values, '--work-id'),
    attempt: Number(requiredRuntimeCodeOption(values, '--attempt')),
    actionId: requiredRuntimeCodeOption(values, '--action-id'),
    issueId: requiredRuntimeCodeOption(values, '--issue-id'),
    nativeHandle: requiredRuntimeCodeOption(values, '--native-handle'),
    repairId: requiredRuntimeCodeOption(values, '--repair-id'),
    actor: requiredRuntimeCodeOption(values, '--actor'),
    timestamp: requiredRuntimeCodeOption(values, '--timestamp'),
    forwardOperationId: requiredRuntimeCodeOption(values, '--forward-operation-id'),
  };

  if (values['--owner-no-call-ref']) Object.assign(result, { ownerNoCallPointer: values['--owner-no-call-ref'] });

  if (values['--correction-id']) Object.assign(result, { correctionId: values['--correction-id'] });

  if (values['--owner-correction-ref'])
    Object.assign(result, { ownerCorrectionPointer: values['--owner-correction-ref'] });

  if (basis === 'known-terminal-verify') Object.assign(result, { focusedFailureCorrection: true });

  return result;
}

function rebuildRuntimeContinuationPlan(
  sourceProof: DeliveredContinuationProof,
  sourceArgs: DeliveredContinuationPlanInput,
) {
  if (sourceProof.status === 'closed_config_rebind_proven') {
    return planConfiguredFrontierContinuation({
      ...sourceArgs,
      parentManifestRef: sourceProof.transition.parent_manifest_ref,
      successorManifestRef: sourceProof.transition.successor_manifest_ref,
      systemUpdateRef: sourceProof.transition.system_update_ref,
      sourceCorrectionRef: sourceProof.transition.source_correction_ref,
    });
  }

  return planDeliveredWorkContinuation(sourceArgs);
}

function writeRuntimeCodePlanWhenRequested(mode: string, root: string, plan: RuntimeCodeRebindPlan) {
  if (mode === 'plan') writePlan(root, plan.repair_id, plan);
}

function retainedContinuationAction(action: DeliveredContinuationPlan['request']['action']) {
  return action.kind === 'historical_terminal_review'
    ? { retained_issue_id: action.capture.issue_id }
    : { retained_unissued_action_id: action.request.action_id };
}

async function runQualifiedRebind(values: ParsedRuntimeCodeRebindArgs) {
  if (values['--basis'] === 'installation-checkpoint') {
    const { inspectInstallationCheckpoint } = await import('./recover-completed-source-report.ts');

    return inspectInstallationCheckpoint(
      values['--project-root'],
      values['--repair-id'],
      requiredRuntimeCodeOption(values, '--successor-manifest'),
      requiredRuntimeCodeOption(values, '--successor-install'),
    );
  }

  const { runQualifiedRuntimeCodeContinuation } = await import('./qualified-runtime-code-continuation.ts');

  return runQualifiedRuntimeCodeContinuation(values);
}

async function planContinuationFromOptions(
  { database, root, config, workspaceId }: RebindContext,
  values: ParsedRuntimeCodeRebindArgs,
) {
  const mode = values['--mode'],
    basis = values['--basis'];

  const plannerInput = {
    database,
    root,
    config,
    workspaceId,
    projectIds: requiredRuntimeCodeOption(values, '--projects').split(','),
    workId: requiredRuntimeCodeOption(values, '--work-id'),
    attempt: Number(requiredRuntimeCodeOption(values, '--attempt')),
    nativeHandle: requiredRuntimeCodeOption(values, '--native-handle'),
    repairId: requiredRuntimeCodeOption(values, '--repair-id'),
    actor: requiredRuntimeCodeOption(values, '--actor'),
    timestamp: requiredRuntimeCodeOption(values, '--timestamp'),
    sourceTransitionId: requiredRuntimeCodeOption(values, '--source-transition-id'),
    ownerNoCallPointer: requiredRuntimeCodeOption(values, '--owner-no-call-ref'),
  };

  const plan =
    basis === 'configured-frontier-continuation'
      ? planConfiguredFrontierContinuation({
          ...plannerInput,
          parentManifestRef: requiredRuntimeCodeOption(values, '--parent-manifest'),
          successorManifestRef: requiredRuntimeCodeOption(values, '--successor-manifest'),
          systemUpdateRef: requiredRuntimeCodeOption(values, '--system-update'),
          sourceCorrectionRef: requiredRuntimeCodeOption(values, '--source-correction'),
        })
      : await planDeliveredWorkContinuation({
          ...plannerInput,
          actionId: requiredRuntimeCodeOption(values, '--action-id'),
          issueId: requiredRuntimeCodeOption(values, '--issue-id'),
          forwardOperationId: requiredRuntimeCodeOption(values, '--forward-operation-id'),
        });

  if (mode === 'plan') writeDeliveredContinuationPlan(root, plan.repair_id, plan);

  return {
    status: values['--mode'] === 'plan' ? 'planned' : 'continuation_ready',
    repair_id: plan.repair_id,
    plan_digest: plan.digest,
    ...retainedContinuationAction(plan.request.action),
    action: plan.request.action,
    runtime_accepted: false,
    accepted_result: false,
  };
}

function planRebindFromOptions(context: RebindContext, values: ParsedRuntimeCodeRebindArgs) {
  const { root } = context;

  const mode = values['--mode'],
    basis = values['--basis'] ?? '';

  if (basis === 'initial-source-frontier') return planFrontierFromOptions(context, values);

  if (['delivered-config-continuation', 'configured-frontier-continuation'].includes(basis))
    return planContinuationFromOptions(context, values);
  const plan = planRuntimeCodeRebind({ ...context, ...runtimeCodePlanOptions(values, basis) });
  writeRuntimeCodePlanWhenRequested(mode, root, plan);

  return {
    status: values['--mode'] === 'plan' ? 'planned' : 'rebindable_current_v1',
    repair_id: plan.repair_id,
    plan_digest: plan.digest,
    old_runtime_code_digest: plan.request.oldRuntimeCodeDigest,
    new_runtime_code_digest: plan.request.newRuntimeCodeDigest,
    retained_issue_id: plan.request.issueId,
  };
}

async function applyContinuationFromPlan(
  { database, root, config, workspaceId }: RebindContext,
  values: ParsedRuntimeCodeRebindArgs,
) {
  const plan = readDeliveredContinuationPlan(root, requiredRuntimeCodeOption(values, '--repair-id')),
    sourceProof = plan.request.sourceTransition,
    transition = sourceProof.status === 'closed_config_rebind_proven' ? sourceProof.transition : null,
    sourceArgs = {
      database,
      root,
      config,
      workspaceId,
      projectIds: plan.request.identity.project_ids,
      workId: plan.request.identity.work_id,
      attempt: plan.request.attempt,
      actionId: plan.request.action.kind === 'historical_terminal_review' ? plan.request.action.capture.action_id : '',
      issueId: plan.request.action.kind === 'historical_terminal_review' ? plan.request.action.capture.issue_id : '',
      nativeHandle: plan.request.nativeSessionHandle,
      repairId: plan.repair_id,
      actor: plan.actor,
      timestamp: plan.timestamp,
      forwardOperationId: plan.request.forwardOperationId,
      sourceTransitionId: plan.source_transition_id,
      ownerNoCallPointer: plan.request.originalRequestPointer,
      parentManifestRef: transition?.parent_manifest_ref,
      successorManifestRef: transition?.successor_manifest_ref,
      systemUpdateRef: transition?.system_update_ref,
      sourceCorrectionRef: transition?.source_correction_ref,
    },
    result = await applyDeliveredWorkContinuationPlan({
      database,
      root,
      workspaceId,
      plan,
      rebuildPlan: () => rebuildRuntimeContinuationPlan(sourceProof, sourceArgs),
    });

  return {
    status: result.status,
    repair_id: plan.repair_id,
    plan_digest: plan.digest,
    ...retainedContinuationAction(plan.request.action),
    continuation_id: result.receipt.continuation_id,
    action: result.action,
    work_version: result.snapshot.workVersion,
    ledger_version: result.snapshot.ledgerVersion,
    runtime_accepted: result.receipt.runtime_acceptance,
    accepted_result: result.receipt.accepted_result,
  };
}

function readRebindReceipt({ database, workspaceId }: RebindContext, plan: RuntimeCodeRebindPlan) {
  const receiptTable = sqliteRowExists(
    database.query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_runtime_code_rebind'").get(),
  );

  const existing = receiptTable
    ? sqlitePayloadRow(
        database
          .query(
            'SELECT payload,digest FROM agent_host_runtime_code_rebind WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
          )
          .get(workspaceId, plan.request.identity.work_id, plan.request.attempt, plan.request.actionId),
        'runtime-code rebind receipt',
      )
    : null;

  return existing;
}

function matchesReboundOwner(
  plan: RuntimeCodeRebindPlan,
  snapshot: ReturnType<ReturnType<typeof createCliHostStateStore>['readHostStateSnapshot']>,
  priorWorkVersion: ReturnType<typeof parseRuntimeRebindStateVersion>,
) {
  return (
    snapshot.workVersion?.revision === priorWorkVersion.revision + 1 &&
    (plan.lease_transition === 'already_active' ||
      (priorWorkVersion.revision === plan.request.expectedWork.revision + 1 &&
        snapshot.ledgerVersion?.revision === plan.request.expectedLedger.revision + 1)) &&
    snapshot.work?.binding.runtime_code_digest === plan.request.newRuntimeCodeDigest &&
    snapshot.work?.lease?.thread_id === plan.request.nativeSessionHandle
  );
}

function matchesReboundJournal(plan: RuntimeCodeRebindPlan, journal: ReturnType<typeof checkedJournalRow>) {
  const item = journal.value.items.find((entry) => entry.request.action_id === plan.request.actionId);

  return (
    canonicalJsonDigest(journal.version) === canonicalJsonDigest(plan.request.expectedJournal) &&
    (plan.request.synthesisCorrection ? item?.issue_id === null : item?.issue_id === plan.request.issueId) &&
    (plan.request.focusedFailureCorrection
      ? item?.observation?.status === 'reported_failed'
      : item?.observation === null)
  );
}

function replayRuntimeRebind(
  { database, root, config, workspaceId }: RebindContext,
  plan: RuntimeCodeRebindPlan,
  existing: NonNullable<ReturnType<typeof readRebindReceipt>>,
) {
  const receipt = parsedRecord(existing.payload, 'runtime-code rebind receipt');
  const priorWorkVersion = parseRuntimeRebindStateVersion(receipt.prior_work_version);

  const project = loadProjectSetContext(
    root,
    config,
    config.repository.repository_id,
    plan.request.identity.project_ids,
  );

  const identity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: plan.request.identity.work_id,
  };

  const snapshot = createCliHostStateStore(
    database,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
  ).readHostStateSnapshot(identity);

  const journal = checkedJournalRow(database, workspaceId, identity.work_id, plan.request.attempt);
  requireRebind(
    canonicalJsonDigest(plan.runtime_code_paths) ===
      canonicalJsonDigest(runtimePackageCodePaths(config.runtime.bundle)),
    'frozen rebind inventory differs from the executing package',
  );

  const current = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, plan.runtime_code_paths);

  forwardLineage(
    root,
    plan.request.forwardOperationId,
    plan.runtime_code_paths,
    plan.request.oldRuntimeCodeDigest,
    plan.request.newRuntimeCodeDigest,
  );

  const effectiveRequest = {
    ...plan.request,
    expectedWork: priorWorkVersion,
    expectedLedger: snapshot.ledgerVersion,
  };

  requireRebind(
    canonicalJsonDigest(receipt) === existing.digest &&
      receipt.request_digest === canonicalJsonDigest(effectiveRequest) &&
      receipt.issue_id === plan.request.issueId &&
      matchesReboundOwner(plan, snapshot, priorWorkVersion) &&
      matchesReboundJournal(plan, journal) &&
      current.digest === plan.request.newRuntimeCodeDigest,
    'runtime-code rebind replay needs current-state inspection',
  );

  return {
    status: 'already_rebound',
    repair_id: plan.repair_id,
    plan_digest: plan.digest,
    retained_issue_id: plan.request.issueId,
    work_version: snapshot.workVersion,
    journal_version: journal.version,
  };
}

function resumeRebindLease({ root, config }: RebindContext, plan: RuntimeCodeRebindPlan) {
  const ledger = openConfiguredMastraSessionLedger(root);

  try {
    const resumedJournal = ledger.resume(plan.request.identity.work_id, plan.request.attempt);
    requireRebind(resumedJournal?.state.source_scope, 'resumed owner Source snapshot is missing');

    const resumed = resumePausedLocalWork({
      store: ledger.hostState,
      ledger,
      identity: plan.request.identity,
      attempt: plan.request.attempt,
      expectedWork: plan.request.expectedWork,
      expectedLedger: plan.request.expectedLedger,
      expectedJournal: plan.request.expectedJournal,
      nativeSessionHandle: plan.request.nativeSessionHandle,
      configDigest: runtimeConfigDigest(config),
      sourceDigest: resumedJournal.state.source_scope.digest,
    });

    requireRebind(resumed.status === 'resumed', 'resumed owner needs journal inspection before rebind');
  } finally {
    ledger.close();
  }
}

function effectiveRebindPlan(context: RebindContext, plan: RuntimeCodeRebindPlan) {
  const { database, root, config, workspaceId } = context;
  let effective = currentPlan(database, root, config, workspaceId, plan);

  if (!sameRepairIntent(effective, plan)) throw new Error('vida runtime-code rebind: frozen rebind intent differs');

  if (plan.lease_transition === 'resume_paused') {
    if (effective.lease_transition === 'resume_paused') {
      requireRebind(
        effective.digest === plan.digest,
        'paused owner CAS or installed runtime changed before lease resume',
      );
      resumeRebindLease(context, plan);
      effective = currentPlan(database, root, config, workspaceId, plan);
    }

    requireRebind(
      effective.lease_transition === 'already_active' &&
        effective.request.expectedWork.revision === plan.request.expectedWork.revision + 1 &&
        effective.request.expectedLedger.revision === plan.request.expectedLedger.revision + 1 &&
        canonicalJsonDigest(effective.request.expectedJournal) === canonicalJsonDigest(plan.request.expectedJournal) &&
        sameRepairIntent(effective, plan),
      'paused owner successor lease differs from frozen rebind intent',
    );
  } else {
    requireRebind(effective.digest === plan.digest, 'frozen rebind plan differs from current state');
  }

  return effective;
}

async function applyRuntimeRebind(context: RebindContext, plan: RuntimeCodeRebindPlan) {
  const { root, database, config, workspaceId } = context;
  const existing = readRebindReceipt(context, plan);

  if (existing) return replayRuntimeRebind(context, plan, existing);
  const effective = effectiveRebindPlan(context, plan);

  const verifier: RuntimeCodeRebindVerifier = {
    principal: 'vida-agent-forward-runtime-code-rebind',
    verify: (request) => {
      const current = currentPlan(database, root, config, workspaceId, plan, request);

      const requestDigest = canonicalJsonDigest(request);

      requireRebind(
        current.digest === effective.digest && canonicalJsonDigest(current.request) === requestDigest,
        'frozen rebind plan differs from current state',
      );

      const authorization = {
        schema: 'VidaRuntimeCodeRebindAuthorization/v1' as const,
        request_digest: requestDigest,
        principal: verifier.principal,
        forward_operation_id: request.forwardOperationId,
        parent_manifest_digest: request.parentManifestDigest,
        successor_manifest_digest: request.successorManifestDigest,
      };

      if (request.focusedFailureCorrection) {
        return {
          ...authorization,
          owner_correction_pointer: request.focusedFailureCorrection.ownerCorrectionPointer,
        };
      }

      if (request.synthesisCorrection) {
        return {
          ...authorization,
          owner_correction_pointer: request.synthesisCorrection.ownerCorrectionPointer,
          synthesis_correction_digest: request.synthesisCorrection.correctionDigest,
        };
      }

      requireRebind(isStringValue(request.ownerNoCallPointer), 'runtime rebind owner no-call proof is missing');

      return {
        ...authorization,
        owner_no_call_pointer: request.ownerNoCallPointer,
      };
    },
  };

  const store = createCliHostStateStore(
    database,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
    verifier,
  );

  const saved = await store.rebindRuntimeCode(effective.request);
  requireRebind(
    saved.work?.binding.runtime_code_digest === plan.request.newRuntimeCodeDigest,
    'runtime-code rebind did not persist',
  );

  return {
    status: 'rebound',
    repair_id: plan.repair_id,
    plan_digest: plan.digest,
    retained_issue_id: plan.request.issueId,
    work_version: saved.workVersion,
    journal_version: plan.request.expectedJournal,
  };
}

function applyRebindFromOptions(context: RebindContext, values: ParsedRuntimeCodeRebindArgs) {
  const { root } = context;

  if (values['--basis'] === 'initial-source-frontier') return applyFrontierRebind(context, values['--repair-id']);

  if (['apply', 'resume'].includes(values['--mode'])) {
    const access = requireSafeRepositoryAccess(root),
      deliveredPlanRelative = deliveredContinuationPlanPath(values['--repair-id']);

    if (access.fileExists(deliveredPlanRelative, 'delivered continuation plan presence'))
      return applyContinuationFromPlan(context, values);
  }

  return applyRuntimeRebind(context, readPlan(root, values['--repair-id']));
}

/** Existing reconcile-artifacts CLI branch; no native call or approval is synthesized. */
export async function runRuntimeCodeRebind(args: readonly string[]) {
  const values = parse(args);
  const basis = values['--basis'] ?? '';

  if (['installation-checkpoint', 'execution-continuation'].includes(basis)) return runQualifiedRebind(values);

  const root = requiredRuntimeCodeOption(values, '--project-root');
  const mode = requiredRuntimeCodeOption(values, '--mode');
  const config = loadRuntimeConfig(root);
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const planning = ['inspect', 'plan'].includes(mode);
  const database = trustedDatabase(root, config, workspaceId, planning);

  try {
    const context = { database, root, config, workspaceId };

    if (planning) return await planRebindFromOptions(context, values);

    return await applyRebindFromOptions(context, values);
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}
