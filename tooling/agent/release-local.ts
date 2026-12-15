import {
  releaseState,
  decodeReleaseStateBytes,
  saveReleaseState as save,
  releaseJournalFile as journalFile,
  isSqliteBusy,
  operationMutex,
  withReleaseAdmission,
  withReleaseRepairLocks,
  readSelectedTarball,
  selectedTarball,
  packedDistribution,
  assertReleaseRetargetSettled,
  readUniquePublicationQualification,
  isPreparedReleaseSourceStatus,
  releaseSourceInputs,
  assertCommittedReleaseAncestry,
  type CommittedReleaseEvidence,
} from '../../packages/agent/bin/local-release-artifacts.ts';
import {
  parseReleasePackMetadata,
  parseReleaseVersion,
  readReleaseBytes,
  releaseDirectory as directory,
  releaseJSON,
  releasePath,
  releaseRelative,
} from '../../packages/agent/src/config/local-release-artifacts-boundary.ts';
export {
  withReleaseAdmission,
  selectedTarball,
  packedDistribution,
} from '../../packages/agent/bin/local-release-artifacts.ts';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  fsyncSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { sdkCompatibilityManifest } from '../../packages/agent/tooling/pack-sdk.ts';
import { verifyArchiveCompression } from '../../packages/agent/tooling/bun-pack-metadata.ts';
import { ownedDirectoryIdentity, removeOwnedDirectory } from '../../packages/agent/tooling/owned-staging.ts';
import {
  finishWorkspaceDatabaseClose,
  withWorkspaceDatabaseClose,
  withWorkspaceDatabaseCloseAsync,
} from '../../packages/agent/src/config/workspace-database-raw.js';
import { checkManifest, readPin } from '../../packages/agent/bin/bun.ts';

import {
  readNativeRetargetCandidate,
  readCompletedPublicationRetargetBeforeimage,
  verifyCompletedReleaseRetargetHandoff,
} from '../../packages/agent/bin/repair-release-retarget.ts';
import { assertNativeDeliveryEvidenceRepairSettled } from '../../packages/agent/bin/repair-native-delivery-evidence.ts';
import {
  ciArchiveLimit,
  readConfirmedCIDeliveryFormation,
  verifyRetainedCIDeliveryFormation,
  readNativePairSelection,
  openNativePairCommittedSource,
  readNativePairCommittedEvidence,
  recheckNativePairSelection,
  validateCIDeliveryRequest,
  type ObservedCISdkPack,
} from './release-ci-evidence.ts';
import {
  activeRuntimeConfigurationSource,
  readRuntimeConfigIdentityForObservation,
} from '../../packages/agent/src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../packages/agent/src/config/safe-repository-access.ts';
import {
  committedReleaseRecipe,
  nextReleasePatch,
  prepareCommittedSourceSuccessor,
  publishCommittedReleasePreparation,
  publishReleasePreparation,
  readCommittedReleaseRecipe,
  readReleasePreparation,
  resumeReleasePreparation,
} from '../../packages/agent/bin/release-preparation.ts';
import type { AgentTarModule } from '../../packages/agent/tooling/release-dependency-types.js';

type NativePairProofSource = {
  sourceRoot?: string;
  committedSource?: CommittedReleaseEvidence;
  recheck?(): void;
  release(): void;
};
type ReleaseFormation = ReturnType<typeof readConfirmedCIDeliveryFormation>;
type PublishedBaseline = Awaited<ReturnType<typeof import('./release-github-publication.ts').observePublishedRelease>>;
const readReleaseFormation: (root: string) => ReleaseFormation = readConfirmedCIDeliveryFormation;

const repositoryRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const childCapabilityEnvironmentKey = 'VIDA_RELEASE_CHILD_CAPABILITY';
const idPattern = /^[a-z0-9][a-z0-9-]{0,95}$/;
/** @param {unknown} value @returns {string} */
const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
/** @param {string} text @returns {unknown} */
function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return value;
}
/** @param {string} file @returns {unknown} */
const read = (file: string): unknown => parseJson(readFileSync(file, 'utf8'));
/** @param {Buffer | string} bytes @returns {string} */
const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** @param {unknown} value @returns {value is JsonRecord} */
function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isServiceOperationCustodyApi(value: unknown): value is ServiceOperationCustodyApi {
  return (
    isRecord(value) &&
    typeof value.assertServiceOperationCustodyReady === 'function' &&
    typeof value.claimReservedServiceOperationLaunch === 'function' &&
    typeof value.closeServiceOperationCustody === 'function' &&
    typeof value.closeServiceOperationCustodyHandle === 'function' &&
    typeof value.closeServiceOperationDatabase === 'function' &&
    typeof value.handoffServiceOperationCustody === 'function' &&
    typeof value.openServiceOperationDatabase === 'function' &&
    typeof value.readServiceOperationCustodyForOperation === 'function' &&
    typeof value.reconcileServiceOperationCustody === 'function' &&
    typeof value.recordServiceOperationLaunchPid === 'function' &&
    typeof value.reserveServiceOperationLaunch === 'function' &&
    typeof value.serviceOperationLaunchCapabilityMatches === 'function'
  );
}

function isRuntimeConfigApi(value: unknown): value is RuntimeConfigApi {
  return isRecord(value) && typeof value.loadRuntimeConfig === 'function';
}

function isProjectPathsApi(value: unknown): value is ProjectPathsApi {
  return (
    isRecord(value) &&
    isRecord(value.PROJECT_CONFIGURATION_PATHS) &&
    typeof value.PROJECT_CONFIGURATION_PATHS.project === 'string' &&
    typeof value.runtimeConfigurationSourceFor === 'function' &&
    typeof value.sessionHandoffDatabaseRelativePath === 'function'
  );
}

function isWorkspaceIdentityApi(value: unknown): value is WorkspaceIdentityApi {
  return isRecord(value) && typeof value.deriveWorkspaceId === 'function';
}

function isAgentTarModule(value: unknown): value is AgentTarModule {
  return isRecord(value) && typeof value.t === 'function' && typeof value.x === 'function';
}

/** @param {unknown} value @param {string} message @returns {JsonRecord} */
function requireJsonRecord(value: unknown, message: string): JsonRecord {
  if (!isRecord(value)) throw new Error(message);
  return value;
}

/** @param {unknown} value @returns {value is string[]} */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** @param {unknown} value @param {string} message @returns {string[]} */
function requireStringArray(value: unknown, message: string): string[] {
  if (!isStringArray(value)) throw new Error(message);
  return value;
}

/** @param {Set<string>} values @returns {string|null} */
function onlySetValue(values: Set<string>): string | null {
  if (values.size !== 1) return null;
  const [value] = values;
  return value ?? null;
}

/** @param {unknown} value @returns {value is number} */
function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** @param {unknown} value @returns {value is number} */
function isSafeIntegerNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** @param {unknown} value @returns {value is number} */
function isIntegerNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** @param {unknown} value @param {string} message @returns {number} */
function requirePositiveSafeInteger(value: unknown, message: string): number {
  if (!isPositiveSafeInteger(value)) throw new Error(message);
  return value;
}

/** @param {unknown} value @param {string} message @returns {string} */
function requireCommit(value: unknown, message: string): string {
  if (typeof value !== 'string' || !commitPattern.test(value)) throw new Error(message);
  return value;
}

/** @param {unknown} value @param {string} message @returns {string} */
function requireString(value: unknown, message: string): string {
  if (typeof value !== 'string') throw new Error(message);
  return value;
}

/** @param {unknown} error @returns {string} */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @template T @param {{value:T}|undefined} result @returns {T} */
function requireCleanupResult<T>(result: { value: T } | undefined): T {
  if (result === undefined) throw new Error('Cleanup operation completed without a result.');
  return result.value;
}

/** @param {unknown} value @returns {asserts value is {source_binding:string}} */
function assertQualifiedSourceBinding(value: unknown): asserts value is { source_binding: string } {
  if (!isRecord(value) || typeof value.source_binding !== 'string')
    throw new Error('Current qualified source binding missing.');
}

/** @param {number|undefined} pid @returns {number} */
function requireSpawnedChildPid(pid: number | undefined): number {
  if (pid === undefined) throw new Error('Release worker launch is ambiguous; preserve its one-shot reservation.');
  return pid;
}

/** @param {unknown} value @param {string[]} expectedArgs @param {string} message @returns {value is JsonRecord & {stdout:string}} */
function isSuccessfulPackReceipt(
  value: unknown,
  expectedArgs: string[],
  message: string,
): value is JsonRecord & { stdout: string } {
  if (!isRecord(value) || value.code !== 0) return false;
  if (
    value.command !== process.execPath ||
    value.signal ||
    typeof value.stdout !== 'string' ||
    JSON.stringify(value.args) !== JSON.stringify(expectedArgs)
  )
    throw new Error(message);
  return true;
}

/** @param {DispositionCensusRequestRow|undefined} censusRow @param {DispositionObservationRequestRow|undefined} observationRow @returns {[DispositionCensusRequestRow,DispositionObservationRequestRow]} */
function requireDispositionRequestRows(
  censusRow: DispositionCensusRequestRow | undefined,
  observationRow: DispositionObservationRequestRow | undefined,
): [DispositionCensusRequestRow, DispositionObservationRequestRow] {
  if (!censusRow || !observationRow) throw new Error('actual census request row disappeared');
  return [censusRow, observationRow];
}

/** @param {unknown} info @returns {'Directory'|'File'|'Other'} */
function tarEntryKind(info: unknown): 'Directory' | 'File' | 'Other' {
  if (!isRecord(info) || typeof info.type !== 'string') return 'Other';
  if (info.type === 'Directory') return 'Directory';
  return info.type === 'File' ? 'File' : 'Other';
}

/** @template T @param {T|null|undefined} value @param {string} message @returns {T} */
function requirePresentValue<T>(value: T | null | undefined, message: string): T {
  if (value == null) throw new Error(message);
  return value;
}

/** @param {ReleaseWorkerOptions} options @returns {{reservedPid:number,launchCapability:string}} */
function requireReleaseLaunchReservation(options: ReleaseWorkerOptions): {
  reservedPid: number;
  launchCapability: string;
} {
  const reservedPid = options.reservedPid;
  const launchCapability = options.launchCapability;
  if (reservedPid === undefined || launchCapability === undefined)
    throw new Error('Initialized release worker lacks its exact one-shot launch reservation.');
  return { reservedPid, launchCapability };
}

/** @param {ServiceOperationCustody|null} prior @param {ReleaseWorkerKind} kind @param {string} requestDigest @param {number} reservedPid @param {string} launchCapability @param {ServiceOperationCustodyApi} api @returns {prior is ServiceOperationCustodyRow} */
function matchesReleaseLaunchReservation(
  prior: ServiceOperationCustody | null,
  kind: ReleaseWorkerKind,
  requestDigest: string,
  reservedPid: number,
  launchCapability: string,
  api: ServiceOperationCustodyApi,
): prior is ServiceOperationCustodyRow {
  return Boolean(
    prior &&
    prior.owner_kind === kind &&
    prior.request_digest === requestDigest &&
    prior.phase === 'launching' &&
    prior.launch_pid === reservedPid &&
    reservedPid === process.pid &&
    api.serviceOperationLaunchCapabilityMatches(prior.owner_token, launchCapability),
  );
}

/** @param {unknown} value @param {string} message @returns {string[]} */
function normalizePriorRunIds(value: unknown, message: string): string[] {
  if (
    !Array.isArray(value) ||
    value.some((id) => !(typeof id === 'string' && /^\d+$/.test(id)) && !isPositiveSafeInteger(id)) ||
    new Set(value.map(String)).size !== value.length
  )
    throw new Error(message);
  return value.map(String);
}

/** @param {unknown} value @param {string} message @returns {number} */
function parseDispatchTimestamp(value: unknown, message: string): number {
  const timestamp = Date.parse(String(value));
  if (!Number.isFinite(timestamp)) throw new Error(message);
  return timestamp;
}

/** @param {unknown} value @param {string} message @returns {string|null} */
function normalizeProviderRunId(value: unknown, message: string): string | null {
  if (value === undefined) return null;
  if (typeof value === 'string' && /^\d+$/.test(value)) return value;
  if (typeof value === 'number' && /^\d+$/.test(value.toString())) return value.toString();
  throw new Error(message);
}

/** @param {unknown} value @returns {asserts value is ReleaseDispositionProposal} */
function assertReleaseDispositionProposal(value: unknown): asserts value is ReleaseDispositionProposal {
  if (
    !isRecord(value) ||
    value.schema !== 'VidaLocalReleaseDispositionProposal/v1' ||
    value.status !== 'eligible' ||
    !isRecord(value.receipt) ||
    typeof value.receipt.digest !== 'string' ||
    !isRecord(value.census) ||
    !isRecord(value.census.requestCensus) ||
    !isRecord(value.census.runObservations)
  )
    throw new Error('A current eligible pending disposition proposal is required.');
}

/** @param {unknown} value @returns {asserts value is CIDeliveryRequest} */
function assertCIDeliveryRequest(value: unknown): asserts value is CIDeliveryRequest {
  validateCIDeliveryRequest(value);
}

type ReleaseJournalState = ReturnType<typeof releaseState>;
type ReleaseEvidenceState = Record<string, unknown> & { operation_id: string; version: string };
type RetargetHandoffProof = ServiceOperationHandoffProof & { previous_evidence_digest: string };
type ReleasePackMetadata = ReturnType<
  typeof import('../../packages/agent/src/config/local-release-artifacts-boundary.ts').parseReleasePackMetadata
>;
type ReleaseWorkerKind = 'release-worker' | 'release-pack-worker';
type ServiceOperationCustodyApi = Pick<
  typeof import('../../packages/agent/src/config/service-operation-custody.ts'),
  | 'assertServiceOperationCustodyReady'
  | 'claimReservedServiceOperationLaunch'
  | 'closeServiceOperationCustody'
  | 'closeServiceOperationCustodyHandle'
  | 'closeServiceOperationDatabase'
  | 'handoffServiceOperationCustody'
  | 'openServiceOperationDatabase'
  | 'readServiceOperationCustodyForOperation'
  | 'reconcileServiceOperationCustody'
  | 'recordServiceOperationLaunchPid'
  | 'reserveServiceOperationLaunch'
  | 'serviceOperationLaunchCapabilityMatches'
>;
type RuntimeConfigApi = Pick<typeof import('../../packages/agent/src/config/runtime-config.ts'), 'loadRuntimeConfig'>;
type ProjectPathsApi = Pick<
  typeof import('../../packages/agent/src/config/project-paths.ts'),
  'runtimeConfigurationSourceFor' | 'sessionHandoffDatabaseRelativePath'
> & { PROJECT_CONFIGURATION_PATHS: { project: string } };
type WorkspaceIdentityApi = Pick<typeof import('../../packages/agent/src/workspace-identity.ts'), 'deriveWorkspaceId'>;
type ServiceOperationDatabase = ReturnType<ServiceOperationCustodyApi['openServiceOperationDatabase']>;
type ServiceOperationCustodyRow = NonNullable<
  ReturnType<ServiceOperationCustodyApi['readServiceOperationCustodyForOperation']>
>;
type ServiceOperationCustody = ReturnType<ServiceOperationCustodyApi['readServiceOperationCustodyForOperation']>;
type ServiceOperationLaunchReservation = ReturnType<ServiceOperationCustodyApi['reserveServiceOperationLaunch']>;
type ServiceOperationHandle = ReturnType<ServiceOperationCustodyApi['claimReservedServiceOperationLaunch']>;
type ServiceOperationProof = Awaited<
  ReturnType<Parameters<ServiceOperationCustodyApi['reconcileServiceOperationCustody']>[7]>
>;
type ServiceOperationHandoffProof = Awaited<
  ReturnType<Parameters<ServiceOperationCustodyApi['handoffServiceOperationCustody']>[7]>
>;
type ReleaseRetargetHandoff = NonNullable<Awaited<ReturnType<typeof verifyCompletedReleaseRetargetHandoff>>>;
type ReleaseCIEvidence = Parameters<typeof import('./release-assurance.ts').verifyLocalReleaseTests>[0]['ci'];
type ReleaseQualificationInput = {
  root: string;
  operation: string;
  version: string;
  ci?: ReleaseCIEvidence | null | undefined;
  sourceRoot?: string | undefined;
  recheck?: (() => void) | undefined;
};
type ReleaseQualifier = (input: ReleaseQualificationInput) => Promise<unknown>;
type ReleaseWorkerOptions = {
  root?: string | undefined;
  qualify: ReleaseQualifier;
  ci?: ReleaseCIEvidence;
  packOnly?: boolean | undefined;
  distribution?: string | undefined;
  command?: typeof runCommand;
  npmCli?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  reservedPid?: number | undefined;
  launchCapability?: string | undefined;
};
type ReleaseExecutionInput = ReleaseWorkerOptions & { operation: string };
type JsonRecord = Record<string, unknown>;
type PreparedRelease = Parameters<typeof publishReleasePreparation>[1];
type RunCommandOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  log?: string;
  windowsVerbatimArguments?: boolean;
};
type InstalledTreeOptions = {
  distribution?: 'native' | 'npm';
  expectedManifestBytes?: Buffer | undefined;
  publishedMembers?: ReadonlyMap<string, { size: number; sha256: string }> | undefined;
};
type NativeInstallationPaths = { installed_root: string; prefix: string; path_command: string };
type PriorPublishedAsset = { path: string; bytes: number; sha256: string };
type PackageManifestRecord = {
  name: string;
  version: string;
  bin: JsonRecord;
  engines: JsonRecord;
  packageManager: string;
} & JsonRecord;
type PreparedReleaseLaunch =
  | {
      state: ReleaseJournalState;
      requestDigest: string;
      proof: ServiceOperationProof;
      result?: never;
    }
  | { result: ReleaseJournalState; state?: never; requestDigest?: never; proof?: never };

type InitializedReleaseCustody = {
  workspace_id: string;
  relative: string;
  api: ServiceOperationCustodyApi;
};
type ReleaseDatabaseHolder = { value: ServiceOperationDatabase | undefined };
/** @param {ReleaseDatabaseHolder} holder @param {string} [message] @returns {ServiceOperationDatabase} */
function requireReleaseDatabase(
  holder: ReleaseDatabaseHolder,
  message: string = 'Initialized release custody database is unavailable.',
): ServiceOperationDatabase {
  if (!holder.value) throw new Error(message);
  return holder.value;
}
type ValidatedReleaseCustody = {
  prior: ServiceOperationCustody | null;
  database: ServiceOperationDatabase | undefined;
  terminal: ReleaseJournalState | null;
};
type ReleaseVersionSelection =
  | { mode: 'patch' | 'minor' | 'major'; explicit?: boolean }
  | { mode: 'exact'; version: string; explicit?: boolean };
type DispositionActualCensus = {
  operation_id: string;
  version: string;
  observed_at: string;
  requests: DispositionRequestObservation[];
};
type DispositionRequestObservation = {
  request_id: string;
  no_issue?: boolean;
  source_commit?: string | null;
  runs: DispositionRunObservation[];
  references: unknown[];
  no_issue_reference_paths?: unknown[];
};
type DispositionRunObservation = {
  kind: string;
  status: string;
  conclusion: string;
  run_id: string;
  run_attempt: number;
  repository_id: number;
  workflow_id: number;
  head_sha: string;
  source_commit?: string | null;
  dispatch_reference_path?: string | null;
  created_at?: string;
};
type ReleaseDispositionCensusInput = {
  operation_id: string;
  version: string;
  request_ids: string[];
  actual_census: DispositionActualCensus;
};
type DispositionReference = { path: string } | string;
type CIDeliveryRequest = {
  schema: 'VidaCIDeliveryRequest/v1';
  operation_id: string;
  version: string;
  repository_id: string;
  project_ids: string[];
  target: string;
  source_binding: string;
  request_id: string;
};
type DispositionCensusReference = JsonRecord & { path: string; status: string; run_ids?: string[] };
type DispositionCensusRequestRow = {
  request_id: string;
  target: string;
  references: DispositionCensusReference[];
};
type DispositionRequestCensus = {
  operation_id: string;
  version: string;
  requests: DispositionCensusRequestRow[];
};
type DispositionObservationRequestRow = JsonRecord & {
  request_id: string;
  references: DispositionReference[];
  runs: Array<DispositionRunObservation & { created_at: string }>;
};
type DispositionNoIssueObservation = JsonRecord & {
  request_id: string;
  reference_path: string;
  kind: string;
  status: string;
  observed_at: string;
};
type DispositionSupplementalIntent = JsonRecord & {
  request_id: string;
  reference_path: string;
  kind: string;
};
type DispositionRunObservations = {
  operation_id: string;
  observed_at: string;
  requests: DispositionObservationRequestRow[];
  no_issue_references?: DispositionNoIssueObservation[];
  dispatch_intents?: DispositionSupplementalIntent[];
};
type ReleaseDispositionEvidence = {
  requestCensus: DispositionRequestCensus;
  runObservations: DispositionRunObservations;
};
type ClassifiedDispositionRun = {
  run_id: string;
  run_attempt: number;
  status: string;
  conclusion: string;
  repository_id: number;
  workflow_id: number;
  head_sha: string;
  source_commit: string;
  dispatch_reference_path: string | null;
};
type ClassifiedDispositionRequest = {
  request_id: string;
  no_issue: boolean;
  source_commit: string | null;
  references: unknown[];
  no_issue_reference_paths: string[];
  runs: ClassifiedDispositionRun[];
};
type ReleaseDispositionClassification =
  | {
      status: 'eligible';
      operation_id: string;
      version: string;
      request_count: number;
      terminal_success_count: number;
      terminal_failure_count: number;
      no_issue_count: number;
      requests: ClassifiedDispositionRequest[];
    }
  | { status: 'blocked'; blockers: string[] };
type ReleaseDispatchJoin =
  | {
      status: 'eligible';
      assignments: Array<{
        reference_path: string;
        run_id: string;
        source_commit: string;
        repository_id: number;
        workflow_id: number;
      }>;
      unmatched_intent_paths: string[];
    }
  | { status: 'blocked'; blockers: string[] };
type ReleaseDispositionProposal = {
  schema: 'VidaLocalReleaseDispositionProposal/v1';
  status: 'eligible';
  receipt: JsonRecord & { operation_id: string; digest: string };
  census: ReleaseDispositionEvidence;
};
type ReleaseDispositionResult =
  | ReleaseDispositionProposal
  | { schema: 'VidaLocalReleaseDispositionProposal/v1'; status: 'blocked'; blockers: string[] };

/** @param {string} root */
function initializedReleaseCustody(root: string): InitializedReleaseCustody | null {
  if (!process.versions.bun) {
    const initializedRoot = path.join(root, '.vida');
    const rootInfo = lstatSync(initializedRoot, { throwIfNoEntry: false });
    if (rootInfo && (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()))
      throw new Error('VIDA configuration root is unsafe.');
    const projectConfig = lstatSync(path.join(initializedRoot, 'project.yaml'), {
      throwIfNoEntry: false,
    });
    if (projectConfig)
      throw new Error('Initialized release operations require the pinned Bun workspace admission route.');
    return null;
  }
  const require = createRequire(import.meta.url);
  const runtimeValue: unknown = require('../../packages/agent/src/config/runtime-config.ts');
  if (!isRuntimeConfigApi(runtimeValue)) throw new Error('Runtime configuration module projection is unavailable.');
  const runtime: RuntimeConfigApi = runtimeValue;
  const pathsValue: unknown = require('../../packages/agent/src/config/project-paths.ts');
  if (!isProjectPathsApi(pathsValue)) throw new Error('Project paths module projection is unavailable.');
  const paths: ProjectPathsApi = pathsValue;
  const config = runtime.loadRuntimeConfig(root);
  if (paths.runtimeConfigurationSourceFor(config) !== paths.PROJECT_CONFIGURATION_PATHS.project) return null;
  const identityValue: unknown = require('../../packages/agent/src/workspace-identity.ts');
  if (!isWorkspaceIdentityApi(identityValue)) throw new Error('Workspace identity module projection is unavailable.');
  const identity: WorkspaceIdentityApi = identityValue;
  const workspaceId = identity.deriveWorkspaceId(config.repository.repository_id, root);
  const custodyValue: unknown = require('../../packages/agent/src/config/service-operation-custody.ts');
  if (!isServiceOperationCustodyApi(custodyValue))
    throw new Error('Service operation custody module projection is unavailable.');
  return {
    workspace_id: workspaceId,
    relative: paths.sessionHandoffDatabaseRelativePath(config),
    api: custodyValue,
  };
}

/** @param {string} root */
function releaseCustodyStatus(root: string) {
  const prerequisite =
    'existing initialized workspace DB with the package-owned service custody schema and admission gate';
  try {
    const configured = initializedReleaseCustody(root);
    return configured
      ? { state: 'configured_unverified', prerequisite }
      : {
          state: 'missing',
          prerequisite,
          detail: 'initialized .vida workspace custody is not configured',
        };
  } catch (error) {
    return {
      state: 'unavailable',
      prerequisite,
      detail: errorMessage(error),
    };
  }
}

/** @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {ReleaseWorkerOptions} options */
function releaseOperationRequestDigest(
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  options: ReleaseWorkerOptions,
) {
  return sha(
    Buffer.from(
      json({
        schema: 'VidaReleaseWorkerRequest/v1',
        owner_kind: kind,
        operation_id: state.operation_id,
        version: state.version,
        pack_only: options.packOnly,
        distribution: options.distribution ?? null,
        qualification:
          options.packOnly && options.distribution === 'npm'
            ? 'local-pack-tests'
            : options.packOnly
              ? 'release-tests'
              : 'release-assurance',
      }),
    ),
  );
}

/** @param {ReleaseJournalState} state @param {string | null} archiveDigest @param {string | null} installedCommandDigest */
/** @param {ReleaseEvidenceState} state @param {string | null} archiveDigest @param {string | null} [installedCommandDigest] @returns {string} */
function releaseEvidenceDigest(
  state: ReleaseEvidenceState,
  archiveDigest: string | null,
  installedCommandDigest: string | null = null,
): string {
  return sha(
    Buffer.from(
      json({
        schema: 'VidaReleaseWorkerEvidence/v1',
        journal_digest: sha(Buffer.from(json(state))),
        archive_digest: archiveDigest,
        installed_command_digest: installedCommandDigest,
      }),
    ),
  );
}

/** @param {ReleaseJournalState} state @returns {ReleaseJournalState} */
function preparedRunningReleaseImage(state: ReleaseJournalState): ReleaseJournalState {
  if (state.status !== 'running') return state;
  if (!isPositiveSafeInteger(state.pid)) throw new Error('Running release journal has no exact spawned worker pid.');
  const sourceStatus = state.launch_source_status ?? 'awaiting_assurance';
  if (!isPreparedReleaseSourceStatus(sourceStatus))
    throw new Error('Running release journal has no supported exact source phase.');
  const prepared: ReleaseJournalState & { pid?: unknown; launch_source_status?: unknown } = {
    ...state,
    status: sourceStatus,
  };
  delete prepared.pid;
  delete prepared.launch_source_status;
  return prepared;
}

/** @param {ReleaseJournalState} state @returns {asserts state is ReleaseJournalState & {install_started: true, installed_root: string, prefix: string, path_command: string, pack_metadata: unknown, tarball_sha256: string}} */
function assertInstalledReleaseState(state: ReleaseJournalState): asserts state is ReleaseJournalState & {
  install_started: true;
  installed_root: string;
  prefix: string;
  path_command: string;
  pack_metadata: unknown;
  tarball_sha256: string;
} {
  if (
    state.install_started !== true ||
    typeof state.installed_root !== 'string' ||
    typeof state.prefix !== 'string' ||
    typeof state.path_command !== 'string' ||
    !state.pack_metadata
  )
    throw new Error('Same-operation install receipt is incomplete; preserve UNKNOWN.');
}

/** @param {string} root @param {ReleaseJournalState} state */
function readSelectedArchiveDigest(metadata: unknown, folder: string, version: string) {
  const archive = readSelectedTarball(metadata, folder, version);
  return { path: archive.path, sha256: sha(archive.bytes) };
}

function verifyOrdinaryInstallBinding(root: string, state: ReleaseJournalState) {
  const basis = state.install_basis;
  if (!basis || basis.mode !== 'ordinary') throw Error('Ordinary install basis missing.');
  if (
    existsSync(
      releasePath(root, `.agent/work/agent-local-release/${state.operation_id}/publication-qualification`, true),
    )
  )
    throw Error('Ordinary install conflicts with publication custody; preserve UNKNOWN.');
  const bytes = readReleaseBytes(
    root,
    `.agent/work/agent-local-release/${state.operation_id}/ordinary-install-admission.json`,
  );
  const admission: unknown = parseJson(bytes.toString('utf8'));
  if (
    sha(bytes) !== basis.admission_sha256 ||
    !isRecord(admission) ||
    !bytes.equals(Buffer.from(releaseJSON(admission))) ||
    Object.keys(admission).sort().join() !==
      ['schema', 'operation_id', 'version', 'source_binding', 'candidate_sha256', 'formation'].sort().join() ||
    admission.schema !== 'VidaOrdinaryInstallAdmission/v1' ||
    admission.operation_id !== state.operation_id ||
    admission.version !== state.version ||
    admission.source_binding !== state.source_binding ||
    admission.candidate_sha256 !== basis.candidate_sha256 ||
    state.tarball_sha256 !== basis.candidate_sha256 ||
    !isRecord(admission.formation)
  )
    throw Error('Ordinary install admission differs; preserve UNKNOWN.');
  const formation = verifyRetainedCIDeliveryFormation(root, admission.formation);
  if (
    formation.operation_id !== state.operation_id ||
    formation.version !== state.version ||
    formation.source_binding !== state.source_binding
  )
    throw Error('Ordinary install formation differs; preserve UNKNOWN.');
  const metadata = parseReleasePackMetadata(state.pack_metadata);
  const archive = readSelectedArchiveDigest(
    metadata,
    path.join(root, '.tmp/releases', state.operation_id),
    state.version,
  );
  if (
    archive.sha256 !== basis.candidate_sha256 ||
    json(releaseState(journalFile(root, state.operation_id)).install_basis) !== json(basis) ||
    existsSync(
      releasePath(root, `.agent/work/agent-local-release/${state.operation_id}/publication-qualification`, true),
    ) ||
    !readReleaseBytes(
      root,
      `.agent/work/agent-local-release/${state.operation_id}/ordinary-install-admission.json`,
    ).equals(bytes)
  )
    throw Error('Ordinary install candidate or admission changed; preserve UNKNOWN.');
  return { mode: 'ordinary' as const, basis_digest: basis.digest };
}
/** Bind paired native installation to retained qualification before any install effect. */
function readPairedNativeInstallProof(root: string, operation: string, sourceProvider?: () => NativePairProofSource) {
  const state = releaseState(journalFile(root, operation));
  const basis = state.install_basis;
  if (!basis) return null;
  if (basis.mode === 'ordinary') return { binding: verifyOrdinaryInstallBinding(root, state), candidate: null };
  const qualificationPath = `.agent/work/agent-local-release/${operation}/publication-qualification`;
  const retargetPlan = `.agent/work/agent-local-release/${operation}/retarget/plan.json`;
  const retargetState = `.agent/work/agent-local-release/${operation}/retarget/state.json`;
  const hasQualification = existsSync(releasePath(root, qualificationPath, true));
  const hasRetargetPlan = existsSync(releasePath(root, retargetPlan, true));
  if (!hasRetargetPlan && existsSync(releasePath(root, retargetState, true)))
    throw Error('Retarget attribution missing; preserve UNKNOWN.');
  if (!hasQualification) throw Error('Qualified installation custody missing; preserve UNKNOWN.');
  if (hasRetargetPlan) {
    const beforePlan = readReleaseBytes(root, retargetPlan);
    assertReleaseRetargetSettled(root, operation);
    if (!readReleaseBytes(root, retargetPlan).equals(beforePlan))
      throw Error('Retarget attribution changed; preserve UNKNOWN.');
  }
  const formedPath = '.agent/work/agent-local-release/formed.json';
  if (!existsSync(releasePath(root, formedPath, true))) throw Error('Qualified paired formation missing.');
  const raw: unknown = parseJson(readReleaseBytes(root, formedPath).toString('utf8'));
  if (isRecord(raw) && raw.schema === 'VidaLocalReleaseFormation/v1')
    throw Error('Qualified paired formation differs.');
  const formed = verifyRetainedCIDeliveryFormation(root, raw);
  if (formed.schema !== 'VidaLocalReleaseFormation/v2' || formed.operation_id !== operation)
    throw Error('Paired formation operation differs.');
  const qualification = readUniquePublicationQualification(root, operation);
  if (qualification.intent_sha256 !== basis.intent_sha256 || qualification.formation_digest !== basis.formation_digest)
    throw Error('Qualified install basis differs; preserve UNKNOWN.');
  const target = process.platform === 'win32' ? 'bun-windows-x64' : process.platform === 'linux' ? 'bun-linux-x64' : '';
  const row = qualification.producers.find((item) => item.target === target);
  if (!row || state.version !== qualification.version || state.source_binding !== qualification.source_binding)
    throw Error('Qualified native target or Source differs.');
  const metadata = parseReleasePackMetadata(state.pack_metadata);
  if (packedDistribution(metadata) !== 'native') throw Error('Qualified native package required.');
  if (
    state.tarball_sha256 !== row.archive_sha256 ||
    readSelectedArchiveDigest(metadata, path.join(root, '.tmp/releases', operation), state.version).sha256 !==
      row.archive_sha256
  )
    throw Error('Qualified native archive differs.');
  const sealed = sourceProvider ? sourceProvider() : sealedNativePairSource(root, operation);
  return withWorkspaceDatabaseClose(
    sealed,
    () => {
      if (sourceProvider) {
        sealed.recheck?.();
        assertQualifiedInstaller(sealed, qualification);
      }
      const candidate = readNativeRetargetCandidate({
        root,
        operation,
        published: true,
        sourceRoot: sealed.sourceRoot,
        committedSource: sealed.committedSource,
      });
      if (sourceProvider) sealed.recheck?.();
      if (
        json({
          target: candidate.manifest.target,
          manifest: candidate.manifest_sha256,
          archive: candidate.archive_sha256,
          version: candidate.version,
          source: candidate.source_binding,
          metadata: candidate.pack_metadata,
        }) !==
        json({
          target,
          manifest: row.manifest_sha256,
          archive: row.archive_sha256,
          version: qualification.version,
          source: qualification.source_binding,
          metadata,
        })
      )
        throw Error('Qualified native manifest or target differs.');
      const binding = {
        mode: 'publication' as const,
        basis_digest: basis.digest,
        qualification_digest: qualification.digest,
        target,
        request_id: row.request_id,
        run_id: row.run_id,
        run_attempt: row.run_attempt,
        artifact_id: row.artifact_id,
        manifest_sha256: row.manifest_sha256,
        archive_sha256: row.archive_sha256,
        executable_sha256: candidate.asset.sha256,
        executable_bytes: candidate.asset.bytes,
      };
      return { binding, candidate };
    },
    (source) => source.release(),
    'Native install proof and Source cleanup failed.',
  );
}
function assertQualifiedInstaller(
  sealed: NativePairProofSource,
  qualification: ReturnType<typeof readUniquePublicationQualification>,
): void {
  const { sourceRoot, committedSource } = sealed;
  if (!sourceRoot && !committedSource) return;
  const linux = qualification.producers.find((item) => item.target === 'bun-linux-x64');
  const digest = sourceRoot
    ? sha(readReleaseBytes(sourceRoot, 'install/install.sh', 1024 * 1024))
    : committedSource?.linuxInstallerSha256;
  if (!linux || digest === undefined || digest !== linux.installer_sha256)
    throw Error('Committed native installer differs from qualification; preserve UNKNOWN.');
}

export function verifyPairedNativeInstallBinding(root: string, operation: string) {
  return readPairedNativeInstallProof(root, operation)?.binding ?? null;
}
function requireExactInstallProof(
  root: string,
  operation: string,
  state: ReleaseJournalState,
  sourceProvider?: () => NativePairProofSource,
) {
  const proof = readPairedNativeInstallProof(root, operation, sourceProvider);
  if (state.operation_id !== operation || !proof || proof.binding.basis_digest !== state.install_basis?.digest)
    throw new Error('Install basis is unavailable or changed; preserve UNKNOWN.');
  return proof;
}
function requireExactInstallBinding(root: string, operation: string, state: ReleaseJournalState) {
  return requireExactInstallProof(root, operation, state).binding;
}
function publishedPayloadMembers(root: string, candidate: NativeRetargetCandidate | null) {
  if (!candidate) return undefined;
  const payload = path.dirname(path.dirname(path.dirname(candidate.asset.path)));
  const prefix = releaseRelative(path.relative(root, payload).replaceAll('\\', '/')) + '/';
  const members = new Map<string, { size: number; sha256: string }>();
  for (const entry of candidate.observations) {
    if (entry.sourceRoot !== undefined || entry.kind === 'directory' || !entry.path.startsWith(prefix)) continue;
    if (!entry.identity || typeof entry.sha256 !== 'string') throw Error('Published payload observation differs.');
    const name = entry.path.slice(prefix.length);
    const member = { size: entry.identity[2], sha256: entry.sha256 };
    const previous = members.get(name);
    if (previous && json(previous) !== json(member)) throw Error('Published payload observations conflict.');
    members.set(name, member);
  }
  const files = nativeArchiveFiles(candidate.pack_metadata);
  if (members.size !== files.length || files.some((file) => members.get(file.path)?.size !== file.size))
    throw Error('Published payload inventory differs.');
  return members;
}
export function verifyInstalledReleaseReceipt(root: string, state: ReleaseJournalState) {
  assertInstalledReleaseState(state);
  const source = retainedNativePairSource(root, state.operation_id);
  return withWorkspaceDatabaseClose(
    source,
    () => {
      const proof = requireExactInstallProof(root, state.operation_id, state, source.open);
      const paired = proof.binding;
      const metadata = parseReleasePackMetadata(state.pack_metadata);
      const { sha256: archiveDigest } = readSelectedArchiveDigest(
        metadata,
        path.join(root, '.tmp/releases', state.operation_id),
        state.version,
      );
      if (archiveDigest !== state.tarball_sha256)
        throw new Error('Same-operation archive receipt differs; preserve UNKNOWN.');
      verifyInstalledTree(root, metadata, state.installed_root, {
        publishedMembers: publishedPayloadMembers(root, proof.candidate),
      });
      const asset = proof.candidate?.asset ?? nativeAsset(root, metadata, state.operation_id);
      nativePath(state.prefix);
      const commandInfo = lstatSync(state.path_command);
      if (
        !commandInfo.isFile() ||
        commandInfo.isSymbolicLink() ||
        commandInfo.nlink !== 1 ||
        sha(readFileSync(state.path_command)) !== asset.sha256 ||
        (paired.mode === 'publication' &&
          (paired.executable_sha256 !== asset.sha256 || paired.executable_bytes !== commandInfo.size))
      )
        throw new Error('Same-operation installed command receipt differs; preserve UNKNOWN.');
      if (
        paired.mode === 'publication' &&
        json(readPairedNativeInstallProof(root, state.operation_id, source.open)?.binding ?? null) !== json(paired)
      )
        throw new Error('Qualified native binding changed during receipt verification; preserve UNKNOWN.');
      return { archive_digest: archiveDigest, command_digest: asset.sha256 };
    },
    (retained) => retained.release(),
    'Native install receipt and Source cleanup failed.',
  );
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof>} */
async function verifyPackAfterimage(
  root: string,
  operation: string,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof> {
  const metadata = parseReleasePackMetadata(state.pack_metadata);
  const archiveSha256 = requireString(state.tarball_sha256, 'Same-operation package afterimage has no archive digest.');
  const { path: archive, sha256: archiveDigest } = readSelectedArchiveDigest(
    metadata,
    path.join(root, '.tmp/releases', operation),
    state.version,
  );
  if (archiveDigest !== archiveSha256) throw new Error('Same-operation package afterimage differs.');
  const sdkPackage = sealedSdkPackRoot(root, operation, metadata);
  await verifyPackedSources(root, metadata, archive, undefined, operationSdkManifest(root, sdkPackage), sdkPackage);
  return {
    phase: state.status === 'awaiting_assurance' ? 'terminal' : 'prepared',
    evidence_digest: releaseEvidenceDigest(state, archiveDigest),
  };
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof | null>} */
async function verifyInterruptedPack(
  root: string,
  operation: string,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof | null> {
  const folder = path.join(root, '.tmp/releases', operation);
  const log = path.join(folder, 'pack.json');
  if (state.status !== 'packing' || !existsSync(log)) return null;
  const sdkPackage = sealedSdkPackRoot(root, operation);
  const packRoot = sdkPackage ?? path.join(root, 'packages/agent');
  const prior = requireJsonRecord(read(log), 'Interrupted package command receipt must be an object.');
  const expectedArgs = [
    path.join(packRoot, 'tooling/pack-sdk.ts'),
    '--pack',
    '--root',
    packRoot,
    '--destination',
    folder,
  ];
  if (!isSuccessfulPackReceipt(prior, expectedArgs, 'Interrupted package command has no exact successful receipt.'))
    throw new Error('Interrupted package command has no exact successful receipt.');
  const metadata = parsePackOutput(prior.stdout);
  const { path: archive, sha256: archiveDigest } = readSelectedArchiveDigest(metadata, folder, state.version);
  await verifyPackedSources(root, metadata, archive, undefined, operationSdkManifest(root, sdkPackage), sdkPackage);
  const logDigest = sha(readFileSync(log));
  return {
    phase: 'prepared',
    evidence_digest: releaseEvidenceDigest(state, sha(Buffer.from(json({ archiveDigest, logDigest })))),
  };
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @returns {ServiceOperationProof | null} */
function verifyQualifiedPackBeforeimage(
  root: string,
  operation: string,
  state: ReleaseJournalState,
): ServiceOperationProof | null {
  const folder = path.join(root, '.tmp/releases', operation);
  const log = path.join(folder, 'pack.json');
  if (state.status !== 'qualified') return null;
  const name = sealedManifestName(root, state) ?? manifest(root).value.name;
  const archive = path.join(folder, `${name}-${state.version}.tgz`);
  if (existsSync(log) || existsSync(archive)) return null;
  return { phase: 'prepared', evidence_digest: releaseEvidenceDigest(state, null) };
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof>} */
async function verifyPackWorkerProof(
  root: string,
  operation: string,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof> {
  if (state.pack_metadata && state.tarball_sha256) return verifyPackAfterimage(root, operation, state);
  return verifyPackWorkerBeforeimages(root, operation, state);
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof>} */
async function verifyPackWorkerBeforeimages(
  root: string,
  operation: string,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof> {
  return (
    (await verifyInterruptedPack(root, operation, state)) ??
    (await verifyInitialPackWorkerBeforeimage(root, operation, state)) ??
    verifyQualifiedPackBeforeimage(root, operation, state) ??
    (() => {
      throw new Error('No exact same-operation package receipt resolves the interrupted worker.');
    })()
  );
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof | null>} */
async function verifyInitialPackWorkerBeforeimage(
  root: string,
  operation: string,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof | null> {
  if (state.status !== 'awaiting_assurance' && state.status !== 'running') return null;
  return assertInitialPackImage(root, operation, state);
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} current @param {Buffer} journalBytes @returns {Promise<ServiceOperationProof>} */
async function verifyReleaseWorkerProof(
  root: string,
  operation: string,
  current: ReleaseJournalState,
  journalBytes: Buffer,
  sourceProvider?: () => NativePairProofSource,
): Promise<ServiceOperationProof> {
  if (current.status === 'successful') {
    const pointer = path.join(root, '.agent/work/agent-local-release/successful.json');
    if (!readFileSync(pointer).equals(journalBytes))
      throw new Error('Successful release pointer differs from its exact operation journal.');
    const installed = verifyInstalledReleaseReceipt(root, current);
    readReleaseOperationJournal(root, operation, journalBytes);
    return {
      phase: 'terminal',
      evidence_digest: releaseEvidenceDigest(current, installed.archive_digest, installed.command_digest),
    };
  }
  if (!current.pack_metadata || !current.tarball_sha256)
    throw new Error('No exact same-operation package receipt resolves the worker.');
  const packMetadata = parseReleasePackMetadata(current.pack_metadata);
  if (current.install_basis?.mode === 'publication' && packedDistribution(packMetadata) === 'native') {
    if (current.install_started === true) {
      const installed = verifyInstalledReleaseReceipt(root, current);
      readReleaseOperationJournal(root, operation, journalBytes);
      return {
        phase: 'prepared',
        evidence_digest: releaseEvidenceDigest(current, installed.archive_digest, installed.command_digest),
      };
    }
    const { binding } = requireExactInstallProof(root, operation, current, sourceProvider);
    if (binding.mode !== 'publication' || binding.archive_sha256 !== current.tarball_sha256)
      throw new Error('Same-operation package receipt differs.');
    readReleaseOperationJournal(root, operation, journalBytes);
    // The native launch replaces the SDK pack worker's PID.
    const { pid: _packPid, ...prepared } = current;
    return { phase: 'prepared', evidence_digest: releaseEvidenceDigest(prepared, binding.archive_sha256) };
  }
  const { path: archive, sha256: archiveDigest } = readSelectedArchiveDigest(
    current.pack_metadata,
    path.join(root, '.tmp/releases', operation),
    current.version,
  );
  if (archiveDigest !== current.tarball_sha256) throw new Error('Same-operation package receipt differs.');
  const sdkPackage = sealedSdkPackRoot(root, operation, packMetadata);
  const expectedManifest = packMetadata[0].files.some((file) => file.path === 'tooling/pack-sdk.ts')
    ? operationSdkManifest(root, sdkPackage)
    : undefined;
  await verifyPackedSources(root, packMetadata, archive, undefined, expectedManifest, sdkPackage);
  if (current.install_started === true) {
    const installed = verifyInstalledReleaseReceipt(root, current);
    return {
      phase: 'prepared',
      evidence_digest: releaseEvidenceDigest(current, installed.archive_digest, installed.command_digest),
    };
  }
  return { phase: 'prepared', evidence_digest: releaseEvidenceDigest(current, archiveDigest) };
}

function readReleaseOperationJournal(root: string, operation: string, expected?: Buffer): Buffer {
  const bytes = readReleaseBytes(root, `.agent/work/agent-local-release/${operation}/release.json`);
  if (expected && !bytes.equals(expected)) throw new Error('Same-operation release journal changed; preserve UNKNOWN.');
  return bytes;
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseEvidenceState} state @returns {Promise<ServiceOperationProof>} */
async function verifyReleaseOperationProof(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseEvidenceState,
  handoff?: {
    journal: Buffer;
    source: () => NativePairProofSource;
  },
): Promise<ServiceOperationProof> {
  const journalBytes = readReleaseOperationJournal(root, operation, handoff?.journal);
  const current = decodeReleaseStateBytes(journalBytes);
  if (current.operation_id !== operation || current.version !== state.version)
    throw new Error('Same-operation release journal identity differs; preserve UNKNOWN.');
  if (
    kind === 'release-worker' &&
    Array.isArray(state.pack_metadata) &&
    packedDistribution(state.pack_metadata) === 'native' &&
    json(current.install_basis) !== json(state.install_basis)
  )
    throw new Error('Install basis is unavailable or changed; preserve UNKNOWN.');
  const workerImage = preparedRunningReleaseImage(current);
  if (workerImage.status === 'awaiting_assurance' && !Array.isArray(workerImage.pack_metadata))
    return assertInitialPackImage(root, operation, workerImage);
  return kind === 'release-pack-worker'
    ? verifyPackWorkerProof(root, operation, workerImage)
    : verifyReleaseWorkerProof(root, operation, workerImage, journalBytes, handoff?.source);
}

/** Sealed native-pair operations read retarget Source from the committed selection, never live WIP. */
function sealedNativePairSource(root: string, operation: string): NativePairProofSource {
  const context = readNativePairSelection(root, operation, 'historical');
  if (!context) return { release: () => {} };
  return {
    ...openNativePairCommittedSource(root, context),
    recheck: () => recheckNativePairSelection(root, operation, context, 'historical'),
  };
}

/** Reuse an owned committed tree within one installed receipt. */
function retainedNativePairSource(root: string, operation: string) {
  let held: ReturnType<typeof sealedNativePairSource> | undefined;
  let installer: { identity: string; bytes: Buffer } | undefined;
  const captureInstaller = (sourceRoot: string) => {
    const file = releasePath(sourceRoot, 'install/install.sh');
    const identity = (info: Stats) => {
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
        throw Error('Committed native installer is unsafe; preserve UNKNOWN.');
      return json([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, info.nlink]);
    };
    const before = identity(lstatSync(file));
    const bytes = readReleaseBytes(sourceRoot, 'install/install.sh');
    if (identity(lstatSync(releasePath(sourceRoot, 'install/install.sh'))) !== before)
      throw Error('Committed native installer changed; preserve UNKNOWN.');
    return { identity: before, bytes };
  };
  return {
    open: () => {
      if (!held) {
        const opened = sealedNativePairSource(root, operation);
        if (!opened.sourceRoot) return opened;
        held = opened;
        installer = captureInstaller(opened.sourceRoot);
      }
      const retained = held;
      const sourceRoot = retained.sourceRoot;
      if (!sourceRoot) throw Error('Committed native Source is unavailable; preserve UNKNOWN.');
      return {
        sourceRoot,
        recheck() {
          retained.recheck?.();
          const current = captureInstaller(sourceRoot);
          if (!installer || current.identity !== installer.identity || !current.bytes.equals(installer.bytes))
            throw Error('Committed native installer changed; preserve UNKNOWN.');
        },
        release() {},
      };
    },
    release() {
      held?.release();
    },
  };
}

function readSealedNativePairEvidence(root: string, operation: string): NativePairProofSource {
  const context = readNativePairSelection(root, operation, 'historical');
  if (!context) return { release() {} };
  return {
    committedSource: readNativePairCommittedEvidence(root, context),
    recheck: () => recheckNativePairSelection(root, operation, context, 'historical'),
    release() {},
  };
}

/**
 * The retained operation-owned SDK package root formed from the sealed committed
 * successor. SDK beforeimages verify against those exact bytes; native archives
 * and unsealed operations keep the working-root behavior.
 */
function sealedSdkPackRoot(root: string, operation: string, metadata?: ReleasePackMetadata): string | undefined {
  if (metadata && packedDistribution(metadata) !== 'npm') return undefined;
  const sealed = openSealedSdkPack(root, operation, path.join(root, '.tmp/releases', operation));
  if (!sealed) return undefined;
  return withWorkspaceDatabaseClose(
    sealed,
    () => {
      verifyRetainedSdkPackage(sealed, sealed.sdkPackage, path.join(root, 'packages/agent/node_modules'));
      return sealed.sdkPackage;
    },
    (source) => source.release(),
    'SDK compatibility proof and Source cleanup failed.',
  );
}

/** @param {string} root @param {string|undefined} sdkPackage @returns {Buffer} */
function operationSdkManifest(root: string, sdkPackage: string | undefined): Buffer {
  return sdkPackage ? sdkCompatibilityManifest({ root: sdkPackage }).bytes : sdkManifest(root);
}

/** @param {string} root @param {{operation_id:string,version:string}} prepared @returns {import('../../packages/agent/bin/release-preparation.ts').CommittedReleaseRecipe|null} */
function preparedReleaseRecipe(
  root: string,
  prepared: { operation_id: string; version: string },
): import('../../packages/agent/bin/release-preparation.ts').CommittedReleaseRecipe | null {
  if (readReleasePreparation(root, prepared) === null) return null;
  return readCommittedReleaseRecipe(root, prepared);
}

/** @param {import('../../packages/agent/bin/release-preparation.ts').CommittedReleaseRecipe} recipe @returns {string} */
function committedRecipeName(
  recipe: import('../../packages/agent/bin/release-preparation.ts').CommittedReleaseRecipe,
): string {
  const value: unknown = JSON.parse(Buffer.from(recipe.manifest_after, 'base64').toString('utf8'));
  if (!isRecord(value) || typeof value.name !== 'string')
    throw new Error('Committed release manifest differs; preserve UNKNOWN.');
  return value.name;
}

/** @param {string} root @param {{operation_id:string,version:string}} prepared @returns {string|null} */
function sealedManifestName(root: string, prepared: { operation_id: string; version: string }): string | null {
  const recipe = preparedReleaseRecipe(root, prepared);
  return recipe === null ? null : committedRecipeName(recipe);
}

/** @param {string} root @param {string} operation @param {ServiceOperationCustody} prior @returns {Promise<RetargetHandoffProof | null>} */
export async function verifyRetargetHandoffProof(
  root: string,
  operation: string,
  prior: ServiceOperationCustody,
): Promise<RetargetHandoffProof | null> {
  rejectStaleTerminalPackProof(root, operation, prior);
  const sealed = readSealedNativePairEvidence(root, operation);
  const handoff = await verifyCompletedReleaseRetargetHandoff({
    root,
    operation,
    committedSource: sealed.committedSource,
  });
  sealed.recheck?.();
  if (!handoff) return null;
  const custodyPrior = requirePresentValue(prior, 'Retarget custody lineage is unavailable; preserve UNKNOWN.');
  assertRetargetHandoffIdentity(handoff, operation);
  const previousDigest = retargetPreviousEvidenceDigest(root, operation, handoff);
  assertRetargetHandoffLineage(handoff, custodyPrior, previousDigest);
  assertRetargetPackOwnerEvidence(custodyPrior, previousDigest);
  const journal = Buffer.from(releaseJSON(handoff.current));
  const current = await verifyReleaseOperationProof(root, operation, 'release-worker', handoff.current, {
    journal,
    source: () => sealed,
  });
  sealed.recheck?.();
  readReleaseOperationJournal(root, operation, journal);
  if (current.phase !== 'prepared') throw new Error('Retargeted native release is not a prepared install image.');
  return {
    phase: 'prepared',
    evidence_digest: current.evidence_digest,
    handoff_digest: handoff.plan_digest,
    previous_evidence_digest: previousDigest,
  };
}

/** @param {ReleaseRetargetHandoff} handoff @param {string} operation */
function assertRetargetHandoffIdentity(handoff: ReleaseRetargetHandoff, operation: string) {
  if (
    handoff.operation_id !== operation ||
    handoff.current.operation_id !== operation ||
    handoff.previous.operation_id !== operation ||
    handoff.current.version !== handoff.previous.version
  )
    throw new Error('Same-operation native retarget identity differs; preserve UNKNOWN.');
}

/** @param {ReleaseRetargetHandoff} handoff @param {ServiceOperationCustody} prior */
function assertRetargetHandoffLineage(
  handoff: ReleaseRetargetHandoff,
  prior: ServiceOperationCustody,
  previousDigest: string,
) {
  if (
    (prior?.handoff_digest != null && prior.handoff_digest !== handoff.plan_digest) ||
    (prior?.handoff_from_evidence_digest != null && prior.handoff_from_evidence_digest !== previousDigest)
  )
    throw new Error('Same-operation native retarget custody differs; preserve UNKNOWN.');
}

function retargetPreviousEvidenceDigest(
  root: string,
  operation: string,
  handoff: Pick<ReleaseRetargetHandoff, 'previous' | 'previous_archive_sha256'>,
): string {
  const previous = handoff.previous;
  const basis = previous.install_basis;
  if (basis?.mode !== 'publication') return releaseEvidenceDigest(previous, handoff.previous_archive_sha256);
  const qualification = readUniquePublicationQualification(root, operation);
  const base = `.agent/work/agent-local-release/${operation}/publication-qualification/${qualification.publication.run_id}-${qualification.publication.run_attempt}`;
  const historicalBytes = readReleaseBytes(root, `${base}/before-journal.json`);
  const historical = decodeReleaseStateBytes(historicalBytes);
  const intakeBytes = readReleaseBytes(root, `.agent/work/agent-local-release/${operation}/ci-sdk-intake.json`);
  const intake: unknown = parseJson(intakeBytes.toString('utf8'));
  const boundDigest = sha(Buffer.from(releaseJSON(previous)));
  if (
    !historicalBytes.equals(Buffer.from(releaseJSON(historical))) ||
    historical.install_basis !== undefined ||
    historical.operation_id !== operation ||
    historical.version !== previous.version ||
    historical.status !== 'awaiting_assurance' ||
    historical.install_started ||
    historical.tarball_sha256 !== handoff.previous_archive_sha256 ||
    qualification.sdk_archive_sha256 !== handoff.previous_archive_sha256 ||
    basis.intent_sha256 !== qualification.intent_sha256 ||
    basis.formation_digest !== qualification.formation_digest ||
    !Buffer.from(releaseJSON({ ...historical, install_basis: basis })).equals(Buffer.from(releaseJSON(previous))) ||
    !isRecord(intake) ||
    !intakeBytes.equals(Buffer.from(releaseJSON(intake))) ||
    releaseJSON(Object.keys(intake).sort()) !==
      releaseJSON(
        [
          'schema',
          'operation_id',
          'version',
          'source_binding',
          'run_id',
          'run_attempt',
          'sdk_receipt_sha256',
          'archive_sha256',
          'pair',
          'pending_sha256',
          'packed_journal_sha256',
          'before_journal_sha256',
        ].sort(),
      ) ||
    intake.schema !== 'VidaCISdkIntake/v1' ||
    intake.operation_id !== operation ||
    intake.version !== previous.version ||
    intake.run_id !== qualification.producers[0]?.run_id ||
    intake.run_attempt !== qualification.producers[0]?.run_attempt ||
    intake.source_binding !== qualification.source_binding ||
    intake.archive_sha256 !== qualification.sdk_archive_sha256 ||
    intake.sdk_receipt_sha256 !== qualification.sdk_receipt_sha256 ||
    intake.before_journal_sha256 !== boundDigest ||
    intake.packed_journal_sha256 !== boundDigest ||
    intake.pending_sha256 !== sha(readReleaseBytes(root, '.agent/work/agent-local-release/pending.json')) ||
    releaseJSON(intake.pair) !==
      releaseJSON(
        qualification.producers.map((row) => ({
          request_id: row.request_id,
          artifact_id: row.artifact_id,
          transport_sha256: row.transport_sha256,
        })),
      )
  )
    throw new Error('Retarget historical SDK custody differs; preserve UNKNOWN.');
  return releaseEvidenceDigest(historical, handoff.previous_archive_sha256);
}

function rejectStaleTerminalPackProof(root: string, operation: string, prior: ServiceOperationCustody): void {
  if (
    prior?.owner_kind !== 'release-pack-worker' ||
    prior.phase !== 'terminal' ||
    prior.handoff_digest != null ||
    prior.handoff_from_evidence_digest != null
  )
    return;
  const beforeimage = readCompletedPublicationRetargetBeforeimage(root, operation);
  if (!beforeimage) return;
  // This is an early refusal. The prepared proof still verifies the retained qualification and historical journal.
  const { install_basis: _basis, ...historical } = beforeimage.previous;
  assertRetargetPackOwnerEvidence(prior, releaseEvidenceDigest(historical, beforeimage.previous_archive_sha256));
}

/** @param {ServiceOperationCustody} prior @param {string} previousDigest */
function assertRetargetPackOwnerEvidence(prior: ServiceOperationCustody, previousDigest: string) {
  if (
    prior?.owner_kind === 'release-pack-worker' &&
    prior.phase === 'terminal' &&
    prior.evidence_digest !== previousDigest
  )
    throw new Error('Terminal npm pack custody differs from the retargeted beforeimage.');
}

/** @param {string} root @param {string} operation @param {ServiceOperationCustodyRow} prior @returns {Promise<ServiceOperationProof|null>} */
export async function verifyRetargetedPackTerminalProof(
  root: string,
  operation: string,
  prior: ServiceOperationCustodyRow,
): Promise<ServiceOperationProof | null> {
  const sealed = readSealedNativePairEvidence(root, operation);
  const handoff = await verifyCompletedReleaseRetargetHandoff({
    root,
    operation,
    committedSource: sealed.committedSource,
  });
  sealed.recheck?.();
  if (!handoff) return null;
  if (
    prior.owner_kind !== 'release-pack-worker' ||
    handoff.operation_id !== operation ||
    handoff.previous.operation_id !== operation ||
    handoff.current.operation_id !== operation ||
    handoff.previous.version !== handoff.current.version
  )
    throw new Error('Same-operation retarget does not prove terminal pack custody.');
  const evidenceDigest = retargetPreviousEvidenceDigest(root, operation, handoff);
  if (prior.phase === 'terminal' && prior.evidence_digest !== evidenceDigest)
    throw new Error('Terminal npm pack custody differs from the retargeted beforeimage.');
  return { phase: 'terminal', evidence_digest: evidenceDigest };
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {ServiceOperationCustodyRow} prior */
async function verifyTerminalReleaseCustody(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  prior: ServiceOperationCustodyRow,
) {
  if (prior.phase !== 'terminal') return null;
  const receipt = await verifyReleaseOperationProof(root, operation, kind, state);
  if (receipt.phase !== 'terminal' || receipt.evidence_digest !== prior.evidence_digest)
    throw new Error('Terminal release custody no longer matches its exact receipt.');
  return releaseState(journalFile(root, operation));
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {ServiceOperationCustodyRow} prior */
async function verifyPreparedReleaseCustody(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  prior: ServiceOperationCustodyRow,
) {
  if (prior.phase !== 'prepared') return;
  const receipt = await verifyPreparedReleaseCustodyProof(root, operation, kind, state, prior);
  if (receipt.phase !== 'prepared' || receipt.evidence_digest !== prior.evidence_digest)
    throw new Error('Prepared release custody no longer matches its exact receipt.');
  return receipt;
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {ServiceOperationCustodyRow} prior */
async function verifyPreparedReleaseCustodyProof(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  prior: ServiceOperationCustodyRow,
): Promise<ServiceOperationProof> {
  const mayUseHandoff =
    prior.handoff_digest !== null && state.status === 'awaiting_assurance' && state.install_started !== true;
  if (
    kind === 'release-worker' &&
    Array.isArray(state.pack_metadata) &&
    packedDistribution(state.pack_metadata) === 'native' &&
    (state.install_basis?.mode !== 'publication' || mayUseHandoff)
  ) {
    requireExactInstallBinding(root, operation, state);
  }
  if (kind === 'release-pack-worker' && state.status === 'awaiting_assurance')
    return assertInitialPackImage(root, operation, state);
  if (kind === 'release-worker' && state.status === 'awaiting_assurance' && !Array.isArray(state.pack_metadata))
    return assertInitialPackImage(root, operation, state);
  if (
    kind === 'release-worker' &&
    prior.handoff_digest !== null &&
    (await verifyPreparedReleaseRetargetHandoff(root, operation, state, prior))
  ) {
    const evidenceDigest = requireString(prior.evidence_digest, 'Prepared release custody has no evidence digest.');
    return { phase: 'prepared', evidence_digest: evidenceDigest };
  }
  return verifyReleaseOperationProof(root, operation, kind, state);
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @param {ServiceOperationCustodyRow} prior */
async function verifyPreparedReleaseRetargetHandoff(
  root: string,
  operation: string,
  state: ReleaseJournalState,
  prior: ServiceOperationCustodyRow,
) {
  if (state.status !== 'awaiting_assurance' || state.install_started === true) return false;
  const receipt = await verifyRetargetHandoffProof(root, operation, prior);
  if (!receipt || receipt.evidence_digest !== prior.evidence_digest || receipt.handoff_digest !== prior.handoff_digest)
    throw new Error('Prepared native retarget custody no longer matches its exact receipt.');
  return true;
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {ServiceOperationCustodyRow} row @returns {Promise<ServiceOperationProof>} */
async function verifyReleaseCustodyReconcileProof(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  row: ServiceOperationCustodyRow,
): Promise<ServiceOperationProof> {
  if (kind === 'release-pack-worker' && row.phase !== 'terminal') {
    const retargeted = await verifyRetargetedPackTerminalProof(root, operation, row);
    if (retargeted) return retargeted;
  }
  if (
    kind === 'release-worker' &&
    row.handoff_digest !== null &&
    state.status === 'awaiting_assurance' &&
    state.install_started !== true
  ) {
    const retargeted = await verifyRetargetHandoffProof(root, operation, row);
    if (retargeted?.handoff_digest === row.handoff_digest) return retargeted;
    throw new Error('Same-operation native retarget receipt no longer matches UNKNOWN custody.');
  }
  return verifyReleaseOperationProof(root, operation, kind, state);
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {string} requestDigest @param {ServiceOperationCustodyApi} api @param {string} relative @param {string} workspaceId @param {ReleaseDatabaseHolder} databaseHolder */
async function reconcileReleaseCustody(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  requestDigest: string,
  api: ServiceOperationCustodyApi,
  relative: string,
  workspaceId: string,
  databaseHolder: ReleaseDatabaseHolder,
): Promise<ValidatedReleaseCustody> {
  const sourceDatabase = requireReleaseDatabase(databaseHolder);
  databaseHolder.value = undefined;
  const prior = await api.reconcileServiceOperationCustody(
    sourceDatabase,
    root,
    relative,
    workspaceId,
    kind,
    operation,
    requestDigest,
    (row) => verifyReleaseCustodyReconcileProof(root, operation, kind, state, row),
  );
  if (prior.phase === 'terminal')
    return { prior, database: undefined, terminal: releaseState(journalFile(root, operation)) };
  if (prior.phase !== 'prepared') throw new Error('Same-operation release remains UNKNOWN.');
  return {
    prior,
    database: api.openServiceOperationDatabase(root, relative, workspaceId),
    terminal: null,
  };
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {string} requestDigest @param {ServiceOperationCustodyApi} api @param {string} relative @param {string} workspaceId @param {ReleaseDatabaseHolder} databaseHolder @returns {Promise<ValidatedReleaseCustody>} */
async function validateExistingReleaseCustody(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  requestDigest: string,
  api: ServiceOperationCustodyApi,
  relative: string,
  workspaceId: string,
  databaseHolder: ReleaseDatabaseHolder,
): Promise<ValidatedReleaseCustody> {
  let prior = api.readServiceOperationCustodyForOperation(
    requireReleaseDatabase(databaseHolder),
    workspaceId,
    operation,
  );
  if (!prior) return { prior: null, database: databaseHolder.value, terminal: null };
  if (prior.owner_kind !== kind)
    return advancePackCustodyToRelease(
      root,
      operation,
      kind,
      state,
      requestDigest,
      prior,
      api,
      relative,
      workspaceId,
      databaseHolder,
    );
  if (prior.request_digest !== requestDigest) throw new Error('Release operation request differs from custody.');
  if (prior.phase === 'launching')
    return reconcileReleaseCustody(
      root,
      operation,
      kind,
      state,
      requestDigest,
      api,
      relative,
      workspaceId,
      databaseHolder,
    );
  const terminal = await verifyTerminalReleaseCustody(root, operation, kind, state, prior);
  if (terminal) return { prior, database: databaseHolder.value, terminal };
  if (prior.phase === 'in_flight' || prior.phase === 'unknown')
    return reconcileReleaseCustody(
      root,
      operation,
      kind,
      state,
      requestDigest,
      api,
      relative,
      workspaceId,
      databaseHolder,
    );
  await verifyPreparedReleaseCustody(root, operation, kind, state, prior);
  return { prior, database: databaseHolder.value, terminal: null };
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {string} requestDigest @param {ServiceOperationCustodyRow} prior @param {ServiceOperationCustodyApi} api @param {string} relative @param {string} workspaceId @param {ReleaseDatabaseHolder} databaseHolder @returns {Promise<ValidatedReleaseCustody>} */
async function advancePackCustodyToRelease(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  requestDigest: string,
  prior: ServiceOperationCustodyRow,
  api: ServiceOperationCustodyApi,
  relative: string,
  workspaceId: string,
  databaseHolder: ReleaseDatabaseHolder,
): Promise<ValidatedReleaseCustody> {
  if (prior.owner_kind !== 'release-pack-worker' || kind !== 'release-worker')
    throw new Error('Release operation is owned by another worker phase; preserve its exact operation.');
  if (!['in_flight', 'unknown', 'terminal'].includes(prior.phase))
    throw new Error('Release pack phase is not eligible for native handoff; preserve UNKNOWN.');
  const sourceDatabase = requireReleaseDatabase(databaseHolder);
  databaseHolder.value = undefined;
  if (prior.phase === 'in_flight' || prior.phase === 'unknown') {
    await api.reconcileServiceOperationCustody(
      sourceDatabase,
      root,
      relative,
      workspaceId,
      'release-pack-worker',
      operation,
      prior.request_digest,
      async (row) => {
        const retargeted = await verifyRetargetedPackTerminalProof(root, operation, row);
        if (retargeted) return retargeted;
        return verifyReleaseOperationProof(root, operation, 'release-pack-worker', state);
      },
    );
  } else if (prior.phase === 'terminal') {
    await api.handoffServiceOperationCustody(
      sourceDatabase,
      root,
      relative,
      workspaceId,
      operation,
      prior.request_digest,
      requestDigest,
      async (row) => {
        const handoff = await verifyRetargetHandoffProof(root, operation, row);
        if (!handoff) throw new Error('Same-operation native retarget receipt is missing.');
        return handoff;
      },
    );
  }
  databaseHolder.value = api.openServiceOperationDatabase(root, relative, workspaceId);
  return validateExistingReleaseCustody(
    root,
    operation,
    kind,
    state,
    requestDigest,
    api,
    relative,
    workspaceId,
    databaseHolder,
  );
}

/** @param {string} root @param {string} operation @param {ReleaseJournalState} state @returns {ServiceOperationProof} */
function assertInitialPackImage(root: string, operation: string, state: ReleaseJournalState): ServiceOperationProof {
  const preparedState = preparedRunningReleaseImage(state);
  const folder = path.join(root, '.tmp/releases', operation);
  const pending = releaseState(path.join(root, '.agent/work/agent-local-release/pending.json'));
  const preparation = readReleasePreparation(root, preparedState);
  const recipe = preparation === null ? null : readCommittedReleaseRecipe(root, preparedState);
  const name = recipe !== null ? committedRecipeName(recipe) : manifest(root).value.name;
  const expectedArchive = path.join(folder, `${name}-${preparedState.version}.tgz`);
  const preparedKeys = ['operation_id', 'schema', 'status', 'version'];
  const versionMatches =
    recipe !== null ? recipe.version === preparedState.version : manifest(root).value.version === preparedState.version;
  if (
    preparedState.status !== 'awaiting_assurance' ||
    Object.keys(preparedState).sort().join(',') !== preparedKeys.join(',') ||
    json(pending) !== json(preparedState) ||
    !versionMatches ||
    preparation === null ||
    existsSync(path.join(folder, 'pack.json')) ||
    existsSync(expectedArchive)
  )
    throw new Error('Release pack operation lacks its exact prepared no-effect journal; preserve UNKNOWN.');
  return { phase: 'prepared', evidence_digest: releaseEvidenceDigest(preparedState, null) };
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof>} */
async function assertInitialInstallImage(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof> {
  const preparedState = preparedRunningReleaseImage(state);
  if (
    preparedState.status !== 'awaiting_assurance' ||
    !Array.isArray(preparedState.pack_metadata) ||
    typeof preparedState.tarball_sha256 !== 'string' ||
    packedDistribution(preparedState.pack_metadata) !== 'native' ||
    preparedState.install_started === true
  )
    throw new Error('Release install operation has no custody row for its exact pre-effect image; preserve UNKNOWN.');
  const receipt = await verifyReleaseOperationProof(root, operation, kind, state);
  if (receipt.phase !== 'prepared')
    throw new Error('Release install pre-effect package receipt is not exact; preserve UNKNOWN.');
  return receipt;
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof>} */
async function assertFirstReleaseCustodyImage(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof> {
  const preparedState = preparedRunningReleaseImage(state);
  if (kind === 'release-pack-worker') return verifyPackWorkerProof(root, operation, preparedState);
  if (preparedState.status === 'awaiting_assurance' && !Array.isArray(preparedState.pack_metadata))
    return assertInitialPackImage(root, operation, state);
  return assertInitialInstallImageAndRetarget(root, operation, kind, state);
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @returns {Promise<ServiceOperationProof>} */
async function assertInitialInstallImageAndRetarget(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
): Promise<ServiceOperationProof> {
  const receipt = await assertInitialInstallImage(root, operation, kind, state);
  const archiveSha256 = requireString(state.tarball_sha256, 'Release install image has no archive digest.');
  const retarget = await verifyRetargetHandoffProof(root, operation, null);
  if (retarget && retarget.evidence_digest !== releaseEvidenceDigest(state, archiveSha256))
    throw new Error('Native retarget receipt differs from the prepared install image; preserve UNKNOWN.');
  return receipt;
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseWorkerOptions} options @param {ServiceOperationCustodyApi} api @param {ServiceOperationHandle} handle */
async function executeClaimedRelease(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  options: ReleaseWorkerOptions,
  api: ServiceOperationCustodyApi,
  handle: ServiceOperationHandle,
): Promise<ReleaseJournalState> {
  let failed = false;
  let failure;
  let result!: ReleaseJournalState;
  try {
    result = await executeRelease({ operation, ...options });
    const receipt = await verifyReleaseOperationProof(
      root,
      operation,
      kind,
      releaseState(journalFile(root, operation)),
    );
    if (receipt.phase !== 'terminal') throw new Error('Release worker lacks an exact terminal receipt.');
    api.closeServiceOperationCustody(handle, 'terminal', receipt.evidence_digest);
  } catch (error) {
    failed = true;
    failure = error;
    try {
      api.closeServiceOperationCustody(handle, 'unknown', null);
    } catch (closeError) {
      failure = new AggregateError([failure, closeError], 'Release operation and UNKNOWN custody close failed.');
    }
  } finally {
    try {
      api.closeServiceOperationCustodyHandle(handle);
    } catch (closeError) {
      failure = failed
        ? new AggregateError([failure, closeError], 'Release operation custody cleanup failed.')
        : closeError;
      failed = true;
    }
  }
  if (failed) throw failure;
  return result;
}

/** @param {() => unknown | Promise<unknown>} operation @param {() => void} cleanup @param {string} message */
/** @template T @param {() => T | Promise<T>} operation @param {() => void} cleanup @param {string} message @returns {Promise<Awaited<T>>} */
async function withPreservedCleanup<T>(
  operation: () => T | Promise<T>,
  cleanup: () => void,
  message: string,
): Promise<Awaited<T>> {
  let failed = false;
  let failure;
  let result;
  try {
    result = { value: await operation() };
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    cleanup();
  } catch (cleanupError) {
    failure = failed ? new AggregateError([failure, cleanupError], message) : cleanupError;
    failed = true;
  }
  if (failed) throw failure;
  return requireCleanupResult(result);
}

/** @template T @param {() => T} operation @param {() => void} cleanup @param {string} message @returns {T} */
function withPreservedSyncCleanup<T>(operation: () => T, cleanup: () => void, message: string): T {
  let failed = false;
  let failure;
  let result;
  try {
    result = { value: operation() };
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    cleanup();
  } catch (cleanupError) {
    failure = failed ? new AggregateError([failure, cleanupError], message) : cleanupError;
    failed = true;
  }
  if (failed) throw failure;
  return requireCleanupResult(result);
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseWorkerOptions} options */
async function runInitializedReleaseWorker(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  options: ReleaseWorkerOptions,
): Promise<ReleaseJournalState | null> {
  const initialized = initializedReleaseCustody(root);
  if (!initialized) return null;
  if (options.packOnly && options.distribution !== 'npm')
    throw new Error('SDK package workers require the explicit --pack-npm operation.');
  const { api, relative, workspace_id: workspaceId } = initialized;
  const state = releaseState(journalFile(root, operation));
  if (state.operation_id !== operation) throw new Error('Release operation identity differs.');
  const requestDigest = releaseOperationRequestDigest(kind, state, options);
  const databaseHolder = { value: api.openServiceOperationDatabase(root, relative, workspaceId) };
  return withPreservedCleanup(
    async () => {
      api.assertServiceOperationCustodyReady(requireReleaseDatabase(databaseHolder));
      if (options.reservedPid === undefined)
        throw new Error('Initialized release workers require a persisted one-shot launch reservation.');
      return claimReservedInitializedRelease(
        root,
        operation,
        kind,
        options,
        state,
        requestDigest,
        initialized,
        databaseHolder,
      );
    },
    () => {
      if (databaseHolder.value) api.closeServiceOperationDatabase(databaseHolder.value);
    },
    'Initialized release custody operation and database close failed.',
  );
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseWorkerOptions} options @param {ReleaseJournalState} state @param {string} requestDigest @param {InitializedReleaseCustody} initialized @param {ReleaseDatabaseHolder} databaseHolder */
async function claimReservedInitializedRelease(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  options: ReleaseWorkerOptions,
  state: ReleaseJournalState,
  requestDigest: string,
  initialized: InitializedReleaseCustody,
  databaseHolder: ReleaseDatabaseHolder,
): Promise<ReleaseJournalState> {
  const { api, workspace_id: workspaceId } = initialized;
  const { reservedPid, launchCapability } = requireReleaseLaunchReservation(options);
  if (kind === 'release-worker' && !Array.isArray(preparedRunningReleaseImage(state).pack_metadata))
    throw new Error('Reserved release worker lacks the exact native prepared retarget image.');
  const prior = api.readServiceOperationCustodyForOperation(
    requireReleaseDatabase(databaseHolder),
    workspaceId,
    operation,
  );
  if (!matchesReleaseLaunchReservation(prior, kind, requestDigest, reservedPid, launchCapability, api))
    throw new Error('Initialized worker does not match its persisted one-shot launch reservation.');
  const preparedPrior: ServiceOperationCustodyRow = { ...prior, phase: 'prepared' };
  const receipt = await verifyPreparedReleaseCustodyProof(root, operation, kind, state, preparedPrior);
  if (receipt.evidence_digest !== prior.evidence_digest)
    throw new Error('Initialized worker prepared image differs from its launch reservation.');
  const handle = api.claimReservedServiceOperationLaunch(
    requireReleaseDatabase(databaseHolder),
    workspaceId,
    kind,
    operation,
    requestDigest,
    reservedPid,
    launchCapability,
  );
  databaseHolder.value = undefined;
  return executeClaimedRelease(root, operation, kind, options, api, handle);
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseWorkerOptions} options @param {readonly string[]} args @param {string} folder */
async function reserveInitializedReleaseWorker(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  options: ReleaseWorkerOptions,
  args: readonly string[],
  folder: string,
): Promise<ReleaseJournalState | null> {
  const initialized = initializedReleaseCustody(root);
  if (!initialized) return null;
  if (options.packOnly && options.distribution !== 'npm')
    throw new Error('SDK package workers require the explicit --pack-npm operation.');
  const prepared = await readPreparedInitializedReleaseImage(root, operation, kind, options, initialized);
  if (prepared.result) return prepared.result;
  return withReleaseAdmission(root, () =>
    launchReservedInitializedReleaseWorker(root, operation, kind, options, args, folder, initialized, prepared),
  );
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseWorkerOptions} options @param {InitializedReleaseCustody} initialized @returns {Promise<PreparedReleaseLaunch>} */
async function readPreparedInitializedReleaseImage(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  options: ReleaseWorkerOptions,
  initialized: InitializedReleaseCustody,
): Promise<PreparedReleaseLaunch> {
  const { api, relative, workspace_id: workspaceId } = initialized;
  const state = releaseState(journalFile(root, operation));
  if (state.operation_id !== operation) throw new Error('Release operation identity differs.');
  const requestDigest = releaseOperationRequestDigest(kind, state, options);
  const databaseHolder = { value: api.openServiceOperationDatabase(root, relative, workspaceId) };
  return withPreservedCleanup(
    async () => {
      api.assertServiceOperationCustodyReady(requireReleaseDatabase(databaseHolder));
      const issued = api.readServiceOperationCustodyForOperation(
        requireReleaseDatabase(databaseHolder),
        workspaceId,
        operation,
      );
      const existingLaunch = inspectIssuedReleaseLaunch(issued, kind, requestDigest);
      if (existingLaunch) return existingLaunch;
      const custody = await validateExistingReleaseCustody(
        root,
        operation,
        kind,
        state,
        requestDigest,
        api,
        relative,
        workspaceId,
        databaseHolder,
      );
      if (custody.terminal) return { result: custody.terminal };
      databaseHolder.value = requireReleaseDatabase(
        { value: custody.database },
        'Prepared release custody database is unavailable.',
      );
      const proof = await preparedReleaseLaunchProof(root, operation, kind, state, custody.prior);
      if (kind === 'release-worker' && !Array.isArray(state.pack_metadata))
        throw new Error('Release install worker requires the exact native prepared retarget image.');
      return { state, requestDigest, proof };
    },
    () => {
      if (databaseHolder.value) api.closeServiceOperationDatabase(databaseHolder.value);
    },
    'Prepared release custody read and database close failed.',
  );
}

/** @param {ServiceOperationCustody | null} issued @param {ReleaseWorkerKind} kind @param {string} requestDigest */
function inspectIssuedReleaseLaunch(
  issued: ServiceOperationCustody | null,
  kind: ReleaseWorkerKind,
  requestDigest: string,
): PreparedReleaseLaunch | null {
  // A launch row never authorizes a second spawn. Reconcile it under storage
  // exclusion; process liveness is not evidence of effect or no effect.
  if (issued?.phase !== 'launching') return null;
  if (issued.owner_kind !== kind || issued.request_digest !== requestDigest)
    throw new Error('Release launch reservation differs; preserve its exact operation.');
  return null;
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseJournalState} state @param {ServiceOperationCustody | null} prior */
async function preparedReleaseLaunchProof(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  state: ReleaseJournalState,
  prior: ServiceOperationCustody | null,
): Promise<ServiceOperationProof> {
  if (
    !prior &&
    kind === 'release-worker' &&
    Array.isArray(state.pack_metadata) &&
    packedDistribution(state.pack_metadata) === 'native'
  ) {
    requireExactInstallBinding(root, operation, state);
  }
  const proof = prior
    ? await verifyPreparedReleaseCustodyProof(root, operation, kind, state, prior)
    : await assertFirstReleaseCustodyImage(root, operation, kind, state);
  if (prior && proof.evidence_digest !== prior.evidence_digest)
    throw new Error('Prepared release custody differs from its exact beforeimage.');
  return proof;
}

/** @param {string} root @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseWorkerOptions} options @param {readonly string[]} args @param {string} folder @param {InitializedReleaseCustody} initialized @param {Awaited<ReturnType<typeof readPreparedInitializedReleaseImage>>} prepared */
function launchReservedInitializedReleaseWorker(
  root: string,
  operation: string,
  kind: ReleaseWorkerKind,
  options: ReleaseWorkerOptions,
  args: readonly string[],
  folder: string,
  initialized: InitializedReleaseCustody,
  prepared: Awaited<ReturnType<typeof readPreparedInitializedReleaseImage>>,
): ReleaseJournalState {
  const { api, relative, workspace_id: workspaceId } = initialized;
  const { state, requestDigest, proof } = prepared;
  const current = releaseState(journalFile(root, operation));
  if (
    current.operation_id !== operation ||
    releaseOperationRequestDigest(kind, current, options) !== requestDigest ||
    current.status !== state.status
  )
    throw new Error('Release operation changed before its one-shot worker reservation.');
  const reservationDatabase = api.openServiceOperationDatabase(root, relative, workspaceId);
  return withPreservedSyncCleanup(
    () => {
      const reservation: ServiceOperationLaunchReservation = api.reserveServiceOperationLaunch(
        reservationDatabase,
        workspaceId,
        kind,
        operation,
        requestDigest,
        proof.evidence_digest,
      );
      const worker = spawnInitializedReleaseChild(root, operation, args, folder, reservation.child_capability);
      const pid = requireSpawnedChildPid(worker.pid);
      api.recordServiceOperationLaunchPid(
        reservationDatabase,
        workspaceId,
        kind,
        operation,
        requestDigest,
        reservation.revision,
        pid,
        reservation.child_capability,
      );
      const nativeReleasedState: ReleaseJournalState = {
        ...current,
        pid,
        launch_source_status: current.status,
        status: 'running',
      };
      save(journalFile(root, operation), nativeReleasedState);
      worker.unref();
      return nativeReleasedState;
    },
    () => api.closeServiceOperationDatabase(reservationDatabase),
    'Release launch, running journal, and database close failed.',
  );
}

/** @param {string} root @param {string} operation @param {readonly string[]} args @param {string} folder @param {string} childCapability */
function spawnInitializedReleaseChild(
  root: string,
  operation: string,
  args: readonly string[],
  folder: string,
  childCapability: string,
) {
  const output = openSync(path.join(folder, 'worker.log'), 'a');
  const worker = withPreservedSyncCleanup(
    () => {
      const workerKind =
        args[0] === '--pack-npm'
          ? '--initialized-pack-npm-worker'
          : args[0] === '--pack'
            ? '--initialized-pack-worker'
            : '--initialized-worker';
      return spawn(process.execPath, [fileURLToPath(import.meta.url), workerKind, operation], {
        cwd: root,
        env: { ...process.env, [childCapabilityEnvironmentKey]: childCapability },
        detached: true,
        windowsHide: true,
        stdio: ['ignore', output, output],
      });
    },
    () => closeSync(output),
    'Release worker spawn and log close failed.',
  );
  if (!worker.pid) {
    worker.on('error', () => {});
    throw new Error('Release worker launch is ambiguous; preserve its one-shot reservation.');
  }
  return worker;
}

/** @param {string} operation @param {string} workerKind */
async function runReleaseWorkerEntry(operation: string, workerKind: string) {
  const initializedWorker = workerKind.startsWith('--initialized-');
  const logicalKind = initializedWorker ? '-' + workerKind.slice('--initialized'.length) : workerKind;
  const kind = logicalKind === '--pack-npm-worker' ? 'release-pack-worker' : 'release-worker';
  const options = await releaseWorkerOptions(logicalKind);
  if (initializedWorker) {
    options.launchCapability = process.env[childCapabilityEnvironmentKey];
    delete process.env[childCapabilityEnvironmentKey];
    return runReservedReleaseWorkerEntry(operation, kind, options);
  }
  if (initializedReleaseCustody(repositoryRoot) !== null)
    throw new Error('Initialized release workers require a persisted one-shot launch reservation.');
  return runLegacyReleaseWorker(operation);
}

/** @param {string} workerKind */
/** @param {string} workerKind @returns {Promise<ReleaseWorkerOptions>} */
async function releaseWorkerOptions(workerKind: string): Promise<ReleaseWorkerOptions> {
  const { verifyLocalReleaseAssurance, verifyLocalReleaseTests, verifyLocalPackTests } =
    await import('./release-assurance.ts');
  return {
    packOnly: workerKind !== '--worker',
    distribution: workerKind === '--pack-npm-worker' ? 'npm' : workerKind === '--pack-worker' ? 'native' : undefined,
    qualify:
      workerKind === '--worker'
        ? verifyLocalReleaseAssurance
        : workerKind === '--pack-npm-worker'
          ? verifyLocalPackTests
          : verifyLocalReleaseTests,
  };
}

/** @param {string} operation */
async function runLegacyReleaseWorker(operation: string) {
  return claimReleaseWorker(repositoryRoot, operation, process.pid);
}

/** @param {string} operation @param {ReleaseWorkerKind} kind @param {ReleaseWorkerOptions} options */
async function runReservedReleaseWorkerEntry(
  operation: string,
  kind: ReleaseWorkerKind,
  options: ReleaseWorkerOptions,
) {
  if (typeof options.launchCapability !== 'string')
    throw new Error('Initialized release worker has no private launch capability; preserve its reservation.');
  return runAfterReleaseWorkerAdmission(
    () =>
      withReleaseAdmission(repositoryRoot, () => {
        const current = releaseState(journalFile(repositoryRoot, operation));
        if (current.operation_id !== operation || current.pid !== process.pid || current.status !== 'running')
          throw new Error('Initialized worker process differs from its persisted release launch.');
      }),
    async () => {
      options.reservedPid = process.pid;
      const result = await runInitializedReleaseWorker(repositoryRoot, operation, kind, options);
      if (result === null)
        throw new Error('Initialized workspace admission disappeared before the reserved worker claimed it.');
      return result;
    },
  );
}

/** Only admission can be retried. A worker failure may follow an effect. */
export async function runAfterReleaseWorkerAdmission<T>(
  admit: () => Promise<void>,
  start: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await admit();
    } catch (error) {
      if (!isSqliteBusy(error)) throw error;
      if (attempt === 8)
        throw new Error('Initialized release worker admission remains ambiguous; preserve its one-shot reservation.', {
          cause: error,
        });
      await new Promise((resolve) => setTimeout(resolve, 50));
      continue;
    }
    return start();
  }
}

/** @param {readonly string[]} args @param {string} operation @param {string} folder */
async function reserveOrRunReleaseEntry(args: readonly string[], operation: string, folder: string) {
  const { verifyLocalReleaseAssurance, verifyLocalReleaseTests, verifyLocalPackTests } =
    await import('./release-assurance.ts');
  const kind = args[0] === '--pack-npm' || args[0] === '--pack' ? 'release-pack-worker' : 'release-worker';
  const options = {
    packOnly: args[0] !== '--operation',
    distribution: args[0] === '--pack-npm' ? 'npm' : args[0] === '--pack' ? 'native' : undefined,
    qualify:
      args[0] === '--operation'
        ? verifyLocalReleaseAssurance
        : args[0] === '--pack-npm'
          ? verifyLocalPackTests
          : verifyLocalReleaseTests,
  };
  const initialized = await reserveInitializedReleaseWorker(repositoryRoot, operation, kind, options, args, folder);
  if (initialized !== null) return initialized;
  return reserveReleaseWorker(repositoryRoot, operation, () => {
    const output = openSync(path.join(folder, 'worker.log'), 'a');
    const worker = spawn(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        args[0] === '--pack-npm' ? '--pack-npm-worker' : args[0] === '--pack' ? '--pack-worker' : '--worker',
        operation,
      ],
      {
        cwd: repositoryRoot,
        env: process.env,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', output, output],
      },
    );
    closeSync(output);
    if (!worker.pid) {
      worker.on('error', () => {});
      throw new Error('Release worker did not start.');
    }
    worker.unref();
    return worker.pid;
  });
}
/** @param {unknown} value @returns {value is PackageManifestRecord} */
function isPackageManifestRecord(value: unknown): value is PackageManifestRecord {
  if (
    !isRecord(value) ||
    value.name !== 'vida-agent' ||
    !isRecord(value.bin) ||
    value.bin['vida-agent'] !== './bin/vida-agent.ts' ||
    !isRecord(value.engines) ||
    typeof value.engines.bun !== 'string' ||
    parseReleaseVersion(value.engines.bun) === null ||
    value.packageManager !== `bun@${value.engines.bun}` ||
    typeof value.version !== 'string' ||
    parseReleaseVersion(value.version) === null
  )
    return false;
  return true;
}

/** @param {string} root @returns {{file: string, value: PackageManifestRecord}} */
function manifest(root: string): { file: string; value: PackageManifestRecord } {
  const file = path.join(root, 'packages/agent/package.json');
  const value = read(file);
  if (!isPackageManifestRecord(value))
    throw new Error('Local release requires vida-agent with a valid MAJOR.MINOR.PATCH version and stable Bun pin.');
  const packageRoot = path.dirname(file);
  const pin = readPin(packageRoot);
  checkManifest(packageRoot, pin);
  if (value.engines.bun !== pin) throw new Error('Bun manifest differs from the selected Source pin.');
  return { file, value };
}
/** @param {string} left @param {string} right @returns {-1|0|1} */
function compareVersions(left: string, right: string): -1 | 0 | 1 {
  const a = parseReleaseVersion(left),
    b = parseReleaseVersion(right);
  if (!a || !b) throw new Error('Version must use valid MAJOR.MINOR.PATCH form.');
  const components: Array<keyof typeof a> = ['major', 'minor', 'patch'];
  for (const component of components) {
    if (a[component] !== b[component]) return a[component] < b[component] ? -1 : 1;
  }
  return 0;
}
/** @param {number} component @param {string} name @returns {number} */
function increment(component: number, name: string): number {
  if (component === Number.MAX_SAFE_INTEGER) throw new Error(`${name} version component exceeds integer bound.`);
  return component + 1;
}
/** @param {string} current @param {string|null|undefined} successful @param {ReleaseVersionSelection} [selection] @returns {string} */
export function candidateVersion(
  current: string,
  successful: string | null | undefined,
  selection: ReleaseVersionSelection = { mode: 'patch' },
): string {
  if (!parseReleaseVersion(current)) throw new Error('Candidate version must use valid MAJOR.MINOR.PATCH form.');
  const baseline = successful ?? current;
  const base = parseReleaseVersion(baseline);
  if (!base) throw new Error('Successful version must use valid MAJOR.MINOR.PATCH form.');
  if (selection?.mode === 'exact') {
    if (!parseReleaseVersion(selection.version) || compareVersions(selection.version, baseline) <= 0)
      throw new Error('Requested version must be valid MAJOR.MINOR.PATCH and higher than the confirmed baseline.');
    return selection.version;
  }
  const mode = selection?.mode ?? 'patch';
  if (mode === 'patch') return `${base.major}.${base.minor}.${increment(base.patch, 'Patch')}`;
  if (mode === 'minor') return `${base.major}.${increment(base.minor, 'Minor')}.0`;
  if (mode === 'major') return `${increment(base.major, 'Major')}.0.0`;
  throw new Error('Version selection must be patch, minor, major or exact.');
}
/** @param {{version: string}|null|undefined} successful @param {{version: string}|null|undefined} formation @returns {{version: string}|null} */
export function confirmedVersionBaseline(
  successful: { version: string } | null | undefined,
  formation: { version: string } | null | undefined,
): { version: string } | null {
  if (!successful) return formation ?? null;
  if (!formation) return successful;
  return compareVersions(formation.version, successful.version) > 0 ? formation : successful;
}
/** @param {{operation_id:string,version:string}|null|undefined} pending @param {{operation_id:string}|null|undefined} successful @param {ReleaseVersionSelection} [selection] @param {{operation_id:string}|null} [dispositionReceipt] @param {unknown} [preparedFrom] */
function pendingBuildRetry(
  pending: { operation_id: string; version: string } | null | undefined,
  successful: { operation_id: string } | null | undefined,
  selection: ReleaseVersionSelection = { mode: 'patch' },
  dispositionReceipt?: { operation_id: string } | null,
  preparedFrom?: unknown,
) {
  if (
    !pending ||
    pending.operation_id === successful?.operation_id ||
    dispositionReceipt?.operation_id === pending.operation_id
  )
    return null;
  const sameOverride =
    preparedFrom != null &&
    ['minor', 'major'].includes(selection.mode) &&
    candidateVersion(
      requireString(preparedFrom, 'Candidate version must use valid MAJOR.MINOR.PATCH form.'),
      undefined,
      selection,
    ) === pending.version;
  if (
    (selection.mode === 'exact' && selection.version !== pending.version) ||
    (selection.mode !== 'exact' && (selection.mode !== 'patch' || selection.explicit) && !sameOverride)
  )
    throw new Error(
      'Pending build retains its version; use an exact matching retry or supported disposition before selecting another version.',
    );
  return pending;
}
/** @param {readonly string[]} args @returns {ReleaseVersionSelection} */
export function parseVersionSelection(args: readonly string[]): ReleaseVersionSelection {
  if (args.length === 0) return { mode: 'patch', explicit: false };
  if (args.length === 1 && args[0] === '--minor') return { mode: 'minor', explicit: true };
  if (args.length === 1 && args[0] === '--major') return { mode: 'major', explicit: true };
  if (args.length === 2 && args[0] === '--version') {
    const version = requireString(args[1], 'Requested version must use valid MAJOR.MINOR.PATCH form.');
    if (!parseReleaseVersion(version)) throw new Error('Requested version must use valid MAJOR.MINOR.PATCH form.');
    return { mode: 'exact', version, explicit: true };
  }
  throw new Error('Choose at most one version override: --minor, --major or --version X.Y.Z.');
}
/** @param {readonly string[]} args @returns {{proposalPath: string, selection: ReleaseVersionSelection}} */
export function parseDispositionPreparationArgs(args: readonly string[]): {
  proposalPath: string;
  selection: ReleaseVersionSelection;
} {
  if (!Array.isArray(args) || args.length < 2 || args[0] !== '--proposal')
    throw new Error(
      'Usage: release:local -- --prepare-after-disposition --proposal REL ' + '[--minor | --major | --version X.Y.Z]',
    );
  if (typeof args[1] !== 'string' || args[1].startsWith('--'))
    throw new Error('Disposition proposal must use a safe relative file path.');
  return {
    proposalPath: releaseRelative(args[1]),
    selection: parseVersionSelection(args.slice(2)),
  };
}
/** @param {string} root @param {string} relative @returns {unknown} */
export function readDispositionProposal(root: string, relative: string): unknown {
  const file = releasePath(root, releaseRelative(relative));
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
    throw new Error('Disposition proposal file is unsafe.');
  const bytes = readFileSync(file);
  const current = lstatSync(file);
  if (
    bytes.length > 8 * 1024 * 1024 ||
    !current.isFile() ||
    current.isSymbolicLink() ||
    current.nlink !== 1 ||
    current.dev !== stat.dev ||
    current.ino !== stat.ino ||
    current.size !== stat.size ||
    current.mtimeMs !== stat.mtimeMs ||
    current.ctimeMs !== stat.ctimeMs
  )
    throw new Error('Disposition proposal changed or is unsafe.');
  const proposal = parseJson(bytes.toString('utf8'));
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal))
    throw new Error('Disposition proposal must be a JSON object.');
  return proposal;
}
const terminalConclusions = new Set([
  'success',
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'neutral',
  'stale',
  'skipped',
  'startup_failure',
]);
const commitPattern = /^[a-f0-9]{40,64}$/;
/** @template T @param {readonly T[]} values @returns {T[]} */
function sorted<T>(values: readonly T[]): T[] {
  return values.slice().sort((left, right) => String(left).localeCompare(String(right)));
}
/** @param {unknown} left @param {unknown} right @returns {boolean} */
function sameIds(left: unknown, right: unknown): boolean {
  return Array.isArray(left) && Array.isArray(right) && JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
}
/** @param {ReleaseDispositionCensusInput} input @returns {ReleaseDispositionClassification} */
export function classifyReleaseDispositionCensus({
  operation_id,
  version,
  request_ids,
  actual_census,
}: ReleaseDispositionCensusInput): ReleaseDispositionClassification {
  try {
    if (
      !idPattern.test(operation_id ?? '') ||
      !parseReleaseVersion(version) ||
      !Array.isArray(request_ids) ||
      request_ids.length === 0 ||
      new Set(request_ids).size !== request_ids.length ||
      !actual_census ||
      actual_census.operation_id !== operation_id ||
      actual_census.version !== version ||
      !Number.isFinite(Date.parse(actual_census.observed_at)) ||
      !Array.isArray(actual_census.requests)
    )
      throw new Error('disposition census identity or observation is incomplete');
    const rows = actual_census.requests;
    if (
      rows.some((row) => !row || typeof row.request_id !== 'string') ||
      new Set(rows.map((row) => row.request_id)).size !== rows.length ||
      !sameIds(
        rows.map((row) => row.request_id),
        request_ids,
      )
    )
      throw new Error('disposition census request set differs');
    const allRunIds = new Set<string>();
    let successCount = 0,
      failureCount = 0,
      noIssueCount = 0;
    const requests = rows.map((row) => {
      if (!Array.isArray(row.runs) || !Array.isArray(row.references))
        throw new Error('disposition request observation is incomplete');
      const noIssueReferencePaths = requireStringArray(
        row.no_issue_reference_paths ?? [],
        'disposition no-issue reference set is invalid',
      );
      if (row.no_issue === true) {
        if (row.runs.length !== 0 || row.source_commit !== null)
          throw new Error('no-issue request has provider effects or a source commit');
        noIssueCount++;
        return {
          request_id: row.request_id,
          no_issue: true,
          source_commit: null,
          references: sorted(row.references),
          no_issue_reference_paths: sorted(noIssueReferencePaths),
          runs: [],
        };
      }
      if (row.runs.length === 0) throw new Error('disposition request lacks its terminal run');
      const sourceCommits = new Set<string>();
      const runs = row.runs.map((run) => {
        const sourceCommit = run?.source_commit ?? row.source_commit;
        if (
          !run ||
          run.kind !== 'ACTUAL_PROVIDER_OBSERVATION' ||
          run.status !== 'completed' ||
          !terminalConclusions.has(run.conclusion) ||
          typeof run.run_id !== 'string' ||
          !/^\d+$/.test(run.run_id) ||
          !Number.isSafeInteger(run.run_attempt) ||
          run.run_attempt < 1 ||
          !commitPattern.test(sourceCommit ?? '') ||
          !commitPattern.test(run.head_sha ?? '') ||
          run.head_sha !== sourceCommit ||
          !Number.isSafeInteger(run.repository_id) ||
          run.repository_id < 1 ||
          !Number.isSafeInteger(run.workflow_id) ||
          run.workflow_id < 1 ||
          allRunIds.has(run.run_id)
        )
          throw new Error('disposition contains an unknown, foreign, duplicate or nonterminal provider run');
        allRunIds.add(run.run_id);
        sourceCommits.add(sourceCommit);
        if (run.conclusion === 'success') successCount++;
        else failureCount++;
        return {
          run_id: run.run_id,
          run_attempt: run.run_attempt,
          status: run.status,
          conclusion: run.conclusion,
          repository_id: run.repository_id,
          workflow_id: run.workflow_id,
          head_sha: run.head_sha,
          source_commit: sourceCommit,
          dispatch_reference_path: run.dispatch_reference_path ?? null,
        };
      });
      return {
        request_id: row.request_id,
        no_issue: false,
        source_commit: onlySetValue(sourceCommits),
        references: sorted(row.references),
        no_issue_reference_paths: sorted(noIssueReferencePaths),
        runs,
      };
    });
    return {
      status: 'eligible',
      operation_id,
      version,
      request_count: rows.length,
      terminal_success_count: successCount,
      terminal_failure_count: failureCount,
      no_issue_count: noIssueCount,
      requests,
    };
  } catch (error) {
    return { status: 'blocked', blockers: [errorMessage(error)] };
  }
}

/** @param {{references?: Array<{path:string}>}} requestRow @param {{references?: Array<{path?:string}|string>}} observationRow @returns {string[]} */
function referencePaths(
  requestRow: { references?: Array<{ path: string }> },
  observationRow: { references?: Array<{ path?: string } | string> },
): string[] {
  const census = requestRow.references?.map((reference) => reference?.path);
  const observed = observationRow.references?.map((reference) =>
    typeof reference === 'string' ? reference : reference?.path,
  );
  if (
    !Array.isArray(census) ||
    !Array.isArray(observed) ||
    census.some((value) => typeof value !== 'string') ||
    observed.some((value) => typeof value !== 'string') ||
    new Set(census).size !== census.length ||
    new Set(observed).size !== observed.length ||
    !sameIds(census, observed)
  )
    throw new Error('disposition request references differ from observed references');
  return census;
}

/** @param {string} root @param {string} request @param {string} relative @returns {unknown} */
/** @param {string} root @param {CIDeliveryRequest} request @param {string} relative @returns {{reference_path:string,request_id:string,source_commit:string,repository_id:number,workflow_id:number,issued_at:string,prior_run_ids:string[],known_run_id:string|null}} */
function readIssuedDispatchIntent(
  root: string,
  request: CIDeliveryRequest,
  relative: string,
): {
  reference_path: string;
  request_id: string;
  source_commit: string;
  repository_id: number;
  workflow_id: number;
  issued_at: string;
  prior_run_ids: string[];
  known_run_id: string | null;
} {
  const file = releasePath(root, relative),
    stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('disposition reference is unsafe');
  const value = requireJsonRecord(parseJson(readFileSync(file, 'utf8')), 'issued dispatch reference is not an object');
  if (value?.status !== 'ISSUED_ONCE') throw new Error('issued dispatch reference is not retained as issued');
  assertCIDeliveryRequest(value.request);
  if (json(value.request) !== json(request)) throw new Error('disposition retained request differs');
  if (value.formation_only !== true || value.installed_update !== false)
    throw new Error('dispatch intent is not a formation-only request');
  if (!isRecord(value.profile) || !isRecord(value.profile.github))
    throw new Error('retained dispatch profile is incomplete');
  const profile = value.profile;
  const github = value.profile.github;
  const sourceCommit = requireCommit(
    value.source_commit ?? github?.source_commit,
    'retained dispatch intent lacks a valid source, issue time or prior run set',
  );
  const repositoryId = requirePositiveSafeInteger(
    github?.repository_id,
    'retained dispatch intent lacks a valid source, issue time or prior run set',
  );
  const workflowId = requirePositiveSafeInteger(
    github?.workflow_id,
    'retained dispatch intent lacks a valid source, issue time or prior run set',
  );
  const priorRunIds = normalizePriorRunIds(
    value.prior_run_ids,
    'retained dispatch intent lacks a valid source, issue time or prior run set',
  );
  const issuedAt = parseDispatchTimestamp(
    value.issued_at,
    'retained dispatch intent lacks a valid source, issue time or prior run set',
  );
  const knownRunId = normalizeProviderRunId(
    value.actual_terminal_run_id ?? value.terminal_run_id ?? value.provider_run_id,
    'retained dispatch intent lacks a valid source, issue time or prior run set',
  );
  if (
    profile?.issuer !== 'github-actions' ||
    profile.repository_id !== request.repository_id ||
    JSON.stringify(profile.project_ids) !== JSON.stringify(request.project_ids) ||
    profile.target !== request.target ||
    typeof github.repository !== 'string' ||
    github.repository.length === 0
  )
    throw new Error('retained dispatch profile differs from the exact request identity');
  if (value.source_commit && github?.source_commit && value.source_commit !== github.source_commit)
    throw new Error('dispatch intent source commit differs from its published profile');
  return {
    reference_path: relative,
    request_id: request.request_id,
    source_commit: sourceCommit,
    repository_id: repositoryId,
    workflow_id: workflowId,
    issued_at: new Date(issuedAt).toISOString(),
    prior_run_ids: priorRunIds,
    known_run_id: knownRunId,
  };
}

/** @param {{request:CIDeliveryRequest,reference_path:string,value:unknown,related_profiles:unknown[]}} input */
export function normalizeLegacyReleaseDispatchIntent({
  request,
  reference_path,
  value,
  related_profiles,
}: {
  request: CIDeliveryRequest;
  reference_path: string;
  value: unknown;
  related_profiles: unknown[];
}) {
  if (!isRecord(value)) throw new Error('legacy dispatch intent is not an object');
  if (value.status !== 'issued-once-no-automatic-retry' || !isSafeIntegerNumber(value.workflow_id))
    throw new Error('legacy dispatch intent is not a retained single issue');
  if (!isRecord(value.dispatch) || !isRecord(value.dispatch.inputs))
    throw new Error('legacy dispatch intent has no retained request');
  const encodedRequest = value.dispatch.inputs.request;
  let retainedRequest;
  try {
    retainedRequest = typeof encodedRequest === 'string' ? parseJson(encodedRequest) : null;
  } catch {
    throw new Error('legacy dispatch intent request is malformed');
  }
  assertCIDeliveryRequest(retainedRequest);
  if (json(retainedRequest) !== json(request)) throw new Error('legacy dispatch request differs from its owner');
  const sourceCommit = requireCommit(
    value.dispatch.inputs.source_commit,
    'legacy dispatch intent lacks a valid source, issue time or earlier run set',
  );
  const exclusionFields = ['previous_failed_run', 'prior_failed_run'].filter((field) => value[field] !== undefined);
  if (exclusionFields.length > 1 || (value.earlier_run_ids !== undefined && exclusionFields.length))
    throw new Error('legacy dispatch intent has conflicting prior run fields');
  const exclusionField = exclusionFields[0];
  const priorRunIds = normalizePriorRunIds(
    value.earlier_run_ids ?? (exclusionField !== undefined ? [value[exclusionField]] : null),
    'legacy dispatch intent lacks a valid source, issue time or earlier run set',
  );
  const issuedAt = parseDispatchTimestamp(
    value.observed_at,
    'legacy dispatch intent lacks a valid source, issue time or earlier run set',
  );
  const matchingProfiles: Array<{ repository_id: number; workflow_id: number }> = [];
  if (!Array.isArray(related_profiles)) throw new Error('legacy dispatch profile references are incomplete');
  for (const related of related_profiles) {
    if (!isRecord(related)) continue;
    if (json(related?.request) !== json(request)) continue;
    const profile = related.profile ?? related.policy;
    if (!isRecord(profile) || !isRecord(profile.github)) continue;
    const github = profile?.github;
    if (
      profile?.issuer !== 'github-actions' ||
      (!related.profile && profile.purpose !== 'formation-only') ||
      profile.repository_id !== request.repository_id ||
      JSON.stringify(profile.project_ids) !== JSON.stringify(request.project_ids) ||
      profile.target !== request.target ||
      github?.source_commit !== sourceCommit ||
      github?.workflow_id !== value.workflow_id ||
      !isSafeIntegerNumber(github?.repository_id) ||
      !isSafeIntegerNumber(github.workflow_id) ||
      typeof github.repository !== 'string' ||
      github.repository.length === 0
    )
      continue;
    matchingProfiles.push({ repository_id: github.repository_id, workflow_id: github.workflow_id });
  }
  const uniqueProfiles = new Map(matchingProfiles.map((profile) => [JSON.stringify(profile), profile]));
  if (uniqueProfiles.size !== 1) throw new Error('legacy dispatch intent lacks one retained matching source profile');
  const [profile] = uniqueProfiles.values();
  if (!profile) throw new Error('legacy dispatch intent lacks one retained matching source profile');
  const knownRunId = normalizeProviderRunId(
    value.actual_terminal_run_id ?? value.terminal_run_id ?? value.provider_run_id,
    'legacy dispatch terminal run ID is invalid',
  );
  return {
    reference_path,
    request_id: request.request_id,
    source_commit: sourceCommit,
    repository_id: profile.repository_id,
    workflow_id: profile.workflow_id,
    issued_at: new Date(issuedAt).toISOString(),
    prior_run_ids: priorRunIds,
    known_run_id: knownRunId,
  };
}

/** @param {string} root @param {CIDeliveryRequest} request @param {string} relative @param {string[]} relatedReferences */
function readLegacyDispatchIntent(
  root: string,
  request: CIDeliveryRequest,
  relative: string,
  relatedReferences: string[],
) {
  const file = releasePath(root, relative),
    stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('legacy dispatch reference is unsafe');
  const value = parseJson(readFileSync(file, 'utf8'));
  const relatedProfiles = [];
  for (const relatedPath of relatedReferences) {
    if (relatedPath === relative) continue;
    const relatedFile = releasePath(root, relatedPath),
      relatedStat = lstatSync(relatedFile);
    if (!relatedStat.isFile() || relatedStat.size > 8 * 1024 * 1024)
      throw new Error('legacy dispatch profile reference is unsafe');
    relatedProfiles.push(parseJson(readFileSync(relatedFile, 'utf8')));
  }
  return normalizeLegacyReleaseDispatchIntent({
    request,
    reference_path: relative,
    value,
    related_profiles: relatedProfiles,
  });
}

/** @param {string} root @param {CIDeliveryRequest} request @param {string} relative @param {string[]} relatedReferences */
function readDispositionDispatchIntent(
  root: string,
  request: CIDeliveryRequest,
  relative: string,
  relatedReferences: string[],
) {
  const file = releasePath(root, relative),
    stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('dispatch reference is unsafe');
  const value = requireJsonRecord(parseJson(readFileSync(file, 'utf8')), 'dispatch reference is not an object');
  if (value.status === 'ISSUED_ONCE') return readIssuedDispatchIntent(root, request, relative);
  if (value.status === 'issued-once-no-automatic-retry')
    return readLegacyDispatchIntent(root, request, relative, relatedReferences);
  throw new Error('dispatch reference is not a supported retained issued intent');
}

/** @param {{source_commit:string,repository_id:number,workflow_id:number,prior_run_ids:string[],known_run_id:string|null}} intent @param {DispositionRunObservation & {created_at:string}} run @param {number} lowerWindow @param {number} upperWindow @returns {boolean} */
function matchesDispatchIntentRun(
  intent: {
    source_commit: string;
    repository_id: number;
    workflow_id: number;
    prior_run_ids: string[];
    known_run_id: string | null;
  },
  run: DispositionRunObservation & { created_at: string },
  lowerWindow: number,
  upperWindow: number,
): boolean {
  const createdAt = Date.parse(run?.created_at);
  return (
    run?.kind === 'ACTUAL_PROVIDER_OBSERVATION' &&
    run?.head_sha === intent.source_commit &&
    run?.repository_id === intent.repository_id &&
    run?.workflow_id === intent.workflow_id &&
    !intent.prior_run_ids.includes(String(run.run_id)) &&
    (!intent.known_run_id || intent.known_run_id === String(run.run_id)) &&
    Number.isFinite(createdAt) &&
    createdAt >= lowerWindow &&
    createdAt <= upperWindow
  );
}

/** @param {{request_id:string,issued_intents:Array<{request_id:string,issued_at:string,reference_path:string,source_commit:string,repository_id:number,workflow_id:number,prior_run_ids:string[],known_run_id:string|null}>,runs:Array<DispositionRunObservation & {created_at:string}>,observed_at:string}} input @returns {ReleaseDispatchJoin} */
export function joinReleaseDispatchIntents({
  request_id,
  issued_intents,
  runs,
  observed_at,
}: {
  request_id: string;
  issued_intents: Array<{
    request_id: string;
    issued_at: string;
    reference_path: string;
    source_commit: string;
    repository_id: number;
    workflow_id: number;
    prior_run_ids: string[];
    known_run_id: string | null;
  }>;
  runs: Array<DispositionRunObservation & { created_at: string }>;
  observed_at: string;
}): ReleaseDispatchJoin {
  try {
    if (
      typeof request_id !== 'string' ||
      !Array.isArray(issued_intents) ||
      !Array.isArray(runs) ||
      !Number.isFinite(Date.parse(observed_at))
    )
      throw new Error('dispatch join identity or observations are incomplete');
    if (issued_intents.some((intent) => intent?.request_id !== request_id))
      throw new Error('dispatch intent belongs to another request');
    const sortedIntents = issued_intents
      .map((intent) => ({ ...intent, issued_ms: Date.parse(intent.issued_at) }))
      .sort(
        (left, right) => left.issued_ms - right.issued_ms || left.reference_path.localeCompare(right.reference_path),
      );
    if (
      sortedIntents.some(
        (intent) =>
          typeof intent.reference_path !== 'string' ||
          !commitPattern.test(intent.source_commit ?? '') ||
          !Number.isSafeInteger(intent.repository_id) ||
          !Number.isSafeInteger(intent.workflow_id) ||
          !Array.isArray(intent.prior_run_ids) ||
          intent.prior_run_ids.some((id) => typeof id !== 'string' || !/^\d+$/.test(id)) ||
          new Set(intent.prior_run_ids).size !== intent.prior_run_ids.length ||
          !Number.isFinite(intent.issued_ms),
      ) ||
      new Set(sortedIntents.map((intent) => intent.reference_path)).size !== sortedIntents.length
    )
      throw new Error('dispatch intent set is invalid or duplicated');
    for (let index = 0; index < sortedIntents.length - 1; index++) {
      const current = requirePresentValue(sortedIntents[index], 'dispatch intent ordering is incomplete');
      const next = requirePresentValue(sortedIntents[index + 1], 'dispatch intent ordering is incomplete');
      if (
        current.issued_ms === next.issued_ms &&
        current.source_commit === next.source_commit &&
        current.repository_id === next.repository_id &&
        current.workflow_id === next.workflow_id &&
        (!current.known_run_id || current.known_run_id === next.known_run_id)
      )
        throw new Error('same-source dispatch intents have no unique issue-time or terminal-run binding');
    }
    const actualRunIds = runs.map((run) => String(run?.run_id));
    if (new Set(actualRunIds).size !== actualRunIds.length) throw new Error('actual provider run set is duplicated');
    const assignedRunIds = new Set<string>();
    const unmatchedIntentPaths: string[] = [];
    const assignments: Array<{
      reference_path: string;
      run_id: string;
      source_commit: string;
      repository_id: number;
      workflow_id: number;
    }> = [];
    const observationMs = Date.parse(observed_at);
    for (const run of runs) {
      const plausibleIntents = sortedIntents.filter((intent) =>
        matchesDispatchIntentRun(intent, run, intent.issued_ms - 5000, observationMs + 1000),
      );
      if (plausibleIntents.length > 1)
        throw new Error('actual provider run is ambiguous across issued dispatch time windows');
    }
    for (let index = 0; index < sortedIntents.length; index++) {
      const intent = requirePresentValue(sortedIntents[index], 'dispatch intent ordering is incomplete');
      // The issue record follows the dispatch call; GitHub timestamps the run at whole-second precision.
      const lowerWindow = intent.issued_ms - 5000;
      const next = sortedIntents[index + 1];
      const upperWindow = next ? next.issued_ms - 5000 : observationMs + 1000;
      const candidates = runs.filter((run) => matchesDispatchIntentRun(intent, run, lowerWindow, upperWindow));
      if (candidates.length > 1) throw new Error('dispatch intent matches more than one actual provider run');
      if (candidates.length === 0) {
        unmatchedIntentPaths.push(intent.reference_path);
        continue;
      }
      const run = requirePresentValue(candidates[0], 'dispatch intent candidate set disappeared');
      if (assignedRunIds.has(String(run.run_id)))
        throw new Error('one actual provider run matches multiple dispatch intents');
      assignedRunIds.add(String(run.run_id));
      assignments.push({
        reference_path: intent.reference_path,
        run_id: String(run.run_id),
        source_commit: intent.source_commit,
        repository_id: intent.repository_id,
        workflow_id: intent.workflow_id,
      });
    }
    const orphanRunIds = actualRunIds.filter((runId) => !assignedRunIds.has(runId));
    if (orphanRunIds.length)
      throw new Error(`actual provider run ${orphanRunIds.join(', ')} has no unique issued dispatch intent`);
    return { status: 'eligible', assignments, unmatched_intent_paths: unmatchedIntentPaths };
  } catch (error) {
    return { status: 'blocked', blockers: [errorMessage(error)] };
  }
}

/** @param {string} root @param {ReleaseDispositionEvidence} actualCensus @returns {ReleaseDispositionResult} */
function pendingDispositionUnlocked(root: string, actualCensus: ReleaseDispositionEvidence): ReleaseDispositionResult {
  let mutex;
  try {
    releasePath(root, '.agent/work/agent-local-release');
    const pendingFile = releasePath(root, '.agent/work/agent-local-release/pending.json');
    const successFile = releasePath(root, '.agent/work/agent-local-release/successful.json');
    const pending = releaseState(pendingFile);
    const successful = releaseState(successFile);
    const journalFilePath = journalFile(root, pending.operation_id);
    const journal = releaseState(journalFilePath);
    const { value: manifestValue } = manifest(root);
    if (
      pending.operation_id === successful.operation_id ||
      pending.status !== 'awaiting_assurance' ||
      journal.status !== 'awaiting_assurance' ||
      pending.version !== successful.version ||
      pending.version !== manifestValue.version ||
      journal.operation_id !== pending.operation_id ||
      journal.version !== pending.version ||
      pending.install_started ||
      journal.install_started
    )
      throw new Error('only the exact same-baseline, uninstalled pending SDK operation can be disposed');
    successfulBaseline(root, successful);
    assertReleaseRetargetSettled(root, pending.operation_id);
    assertNativeDeliveryEvidenceRepairSettled(root, pending.operation_id);
    const workerFile = releasePath(root, `.agent/work/agent-local-release/${pending.operation_id}/worker.sqlite`, true);
    if (!existsSync(workerFile)) throw new Error('pending operation lock state is missing; preserve UNKNOWN');
    mutex = operationMutex(root, pending.operation_id);
    if (!mutex) throw new Error('pending operation is active; preserve its exact retry');
    const formation = readReleaseFormation(root);
    if (formation?.operation_id === pending.operation_id)
      throw new Error('pending operation already has confirmed formation evidence');
    if (packedDistribution(journal.pack_metadata) !== 'npm')
      throw new Error('only the pending SDK archive can use this one-time disposition');
    const { bytes: archiveBytes } = readSelectedTarball(
      journal.pack_metadata,
      path.join(root, '.tmp/releases', pending.operation_id),
      pending.version,
    );
    if (!journal.tarball_sha256 || sha(archiveBytes) !== journal.tarball_sha256)
      throw new Error('pending SDK archive differs from its exact recorded bytes');

    const ciRelative = `.agent/work/agent-local-release/${pending.operation_id}/ci`;
    const ciRoot = releasePath(root, ciRelative);
    const entries = readdirSync(ciRoot, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    );
    if (entries.some((entry) => !entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)))
      throw new Error('pending CI request namespace contains foreign entries');
    const localRequests = entries.map((entry) => {
      const requestRelative = ciRelative + '/' + entry.name + '/request.json';
      const requestFile = releasePath(root, requestRelative);
      const requestStat = lstatSync(requestFile);
      const childNames = readdirSync(path.dirname(requestFile)).sort();
      if (
        !requestStat.isFile() ||
        requestStat.size > 8 * 1024 * 1024 ||
        JSON.stringify(childNames) !== '["request.json"]'
      )
        throw new Error('pending request custody contains a result or incomplete data');
      const request = parseJson(readFileSync(requestFile, 'utf8'));
      assertCIDeliveryRequest(request);
      if (
        request.request_id !== entry.name ||
        request.operation_id !== pending.operation_id ||
        request.version !== pending.version
      )
        throw new Error('pending request identity differs from its owner');
      return request;
    });
    const requestCensus = actualCensus?.requestCensus;
    const runObservations = actualCensus?.runObservations;
    if (
      requestCensus?.operation_id !== pending.operation_id ||
      requestCensus?.version !== pending.version ||
      runObservations?.operation_id !== pending.operation_id ||
      !Array.isArray(requestCensus.requests) ||
      !Array.isArray(runObservations.requests) ||
      !Number.isFinite(Date.parse(runObservations.observed_at))
    )
      throw new Error('actual pending request and provider observation census required');
    const noIssueRows = runObservations.no_issue_references ?? [];
    if (!Array.isArray(noIssueRows)) throw new Error('actual no-issue reference census is invalid');
    const supplementalDispatchRows = runObservations.dispatch_intents ?? [];
    if (!Array.isArray(supplementalDispatchRows)) throw new Error('supplemental dispatch reference census is invalid');
    const supplementalDispatchById = new Map<string, string[]>();
    const supplementalDispatchKeys = new Set<string>();
    for (const reference of supplementalDispatchRows) {
      if (
        !reference ||
        typeof reference.request_id !== 'string' ||
        typeof reference.reference_path !== 'string' ||
        reference.kind !== 'RETAINED_DISPATCH_INTENT'
      )
        throw new Error('supplemental dispatch reference lacks retained intent identity');
      const key = reference.request_id + '\0' + reference.reference_path;
      if (supplementalDispatchKeys.has(key)) throw new Error('duplicate supplemental dispatch reference');
      supplementalDispatchKeys.add(key);
      const paths = supplementalDispatchById.get(reference.request_id) ?? [];
      paths.push(reference.reference_path);
      supplementalDispatchById.set(reference.request_id, paths);
    }
    const noIssueByKey = new Map<string, DispositionNoIssueObservation>();
    for (const observation of noIssueRows) {
      if (
        !observation ||
        typeof observation.request_id !== 'string' ||
        typeof observation.reference_path !== 'string' ||
        observation.kind !== 'ACTUAL_PROVIDER_OBSERVATION' ||
        observation.status !== 'no_issue' ||
        !Number.isFinite(Date.parse(observation.observed_at))
      )
        throw new Error('no-issue reference lacks an actual terminal provider observation');
      const key = observation.request_id + '\0' + observation.reference_path;
      if (noIssueByKey.has(key)) throw new Error('duplicate no-issue reference observation');
      noIssueByKey.set(key, observation);
    }
    const usedNoIssueKeys = new Set<string>();
    const censusById = new Map<string, DispositionCensusRequestRow>(
      requestCensus.requests.map((row) => [row.request_id, row]),
    );
    const observationsById = new Map<string, DispositionObservationRequestRow>(
      runObservations.requests.map((row) => [row.request_id, row]),
    );
    if (
      censusById.size !== requestCensus.requests.length ||
      observationsById.size !== runObservations.requests.length ||
      !sameIds(
        [...censusById.keys()],
        localRequests.map((request) => request.request_id),
      ) ||
      !sameIds(
        [...observationsById.keys()],
        localRequests.map((request) => request.request_id),
      ) ||
      [...supplementalDispatchById.keys()].some(
        (requestId) => !localRequests.some((request) => request.request_id === requestId),
      )
    )
      throw new Error('actual census does not cover the exact pending request set');

    const normalized = localRequests.map((request) => {
      const [censusRow, observationRow] = requireDispositionRequestRows(
        censusById.get(request.request_id),
        observationsById.get(request.request_id),
      );
      if (censusRow.target !== request.target) throw new Error('request census target differs from retained request');
      const references = referencePaths(censusRow, observationRow);
      if (
        !Array.isArray(censusRow.references) ||
        censusRow.references.some((reference) => !Array.isArray(reference.run_ids ?? []))
      )
        throw new Error('request reference run set is invalid');
      const supplementalPaths = supplementalDispatchById.get(request.request_id) ?? [];
      if (supplementalPaths.some((referencePath) => references.includes(referencePath)))
        throw new Error('supplemental dispatch reference duplicates a retained request reference');
      const issuedIntentPaths = censusRow.references
        .filter((reference) => reference.status === 'ISSUED_ONCE')
        .map((reference) => reference.path)
        .concat(supplementalPaths);
      if (new Set(issuedIntentPaths).size !== issuedIntentPaths.length)
        throw new Error('issued dispatch reference set is duplicated');
      const dispatchReferences = [...references, ...supplementalPaths];
      const issuedIntents = issuedIntentPaths.map((referencePath) =>
        readDispositionDispatchIntent(root, request, referencePath, dispatchReferences),
      );
      const referenceRunIds = [...new Set(censusRow.references.flatMap((reference) => reference.run_ids ?? []))];
      const runs = observationRow.runs;
      if (
        !Array.isArray(runs) ||
        !sameIds(
          referenceRunIds,
          runs.map((run) => String(run?.run_id)),
        )
      )
        throw new Error('provider runs do not match the exact retained request references');
      const joined = joinReleaseDispatchIntents({
        request_id: request.request_id,
        issued_intents: issuedIntents,
        runs,
        observed_at: runObservations.observed_at,
      });
      if (joined.status !== 'eligible') throw new Error(`request ${request.request_id}: ${joined.blockers[0]}`);
      const noIssueReferencePaths = [];
      for (const referencePath of joined.unmatched_intent_paths) {
        const key = request.request_id + '\0' + referencePath;
        const noIssue = noIssueByKey.get(key);
        const intent = issuedIntents.find((item) => item.reference_path === referencePath);
        if (
          !noIssue ||
          !intent ||
          Date.parse(noIssue.observed_at) < Date.parse(intent.issued_at) ||
          Date.parse(noIssue.observed_at) > Date.parse(runObservations.observed_at)
        )
          throw new Error(
            `request ${request.request_id} dispatch ${referencePath} has no matching actual run or no-issue observation; preserve UNKNOWN`,
          );
        noIssueReferencePaths.push(referencePath);
        usedNoIssueKeys.add(key);
      }
      for (const key of noIssueByKey.keys()) {
        if (
          key.startsWith(request.request_id + '\0') &&
          !issuedIntentPaths.includes(key.slice(request.request_id.length + 1))
        )
          throw new Error('no-issue observation is not bound to a retained issued dispatch intent');
      }
      if (runs.length === 0) {
        if (
          joined.unmatched_intent_paths.length !== issuedIntents.length ||
          (!noIssueReferencePaths.length &&
            !censusRow.references.some((reference) => ['NO_ISSUE', 'NOT_ISSUED'].includes(reference.status)))
        )
          throw new Error('request has no provider result and no explicit no-issue evidence');
        return {
          request_id: request.request_id,
          no_issue: true,
          source_commit: null,
          references: dispatchReferences,
          no_issue_reference_paths: noIssueReferencePaths,
          runs: [],
        };
      }
      const assignmentByRunId = new Map(joined.assignments.map((assignment) => [assignment.run_id, assignment]));
      return {
        request_id: request.request_id,
        no_issue: false,
        source_commit: null,
        references: dispatchReferences,
        no_issue_reference_paths: noIssueReferencePaths,
        runs: runs.map((run) => {
          const assignment = assignmentByRunId.get(String(run.run_id));
          if (!assignment) throw new Error('actual provider run has no exact dispatch-intent join');
          return {
            ...run,
            run_id: String(run.run_id),
            source_commit: assignment.source_commit,
            dispatch_reference_path: assignment.reference_path,
          };
        }),
      };
    });
    if (usedNoIssueKeys.size !== noIssueByKey.size)
      throw new Error('no-issue observations are not in one-to-one custody with unmatched issued intents');
    const census = {
      operation_id: pending.operation_id,
      version: pending.version,
      observed_at: runObservations.observed_at,
      requests: normalized,
    };
    const classified = classifyReleaseDispositionCensus({
      operation_id: pending.operation_id,
      version: pending.version,
      request_ids: localRequests.map((request) => request.request_id),
      actual_census: census,
    });
    if (classified.status !== 'eligible') throw new Error(classified.blockers[0]);
    const body = {
      schema: 'VidaLocalReleaseDispositionReceipt/v1',
      authority: 'local_consistency_only',
      operation_id: pending.operation_id,
      version: pending.version,
      baseline_operation_id: successful.operation_id,
      baseline_version: successful.version,
      pending_pointer_sha256: sha(readFileSync(pendingFile)),
      successful_pointer_sha256: sha(readFileSync(successFile)),
      archive_sha256: sha(archiveBytes),
      census_sha256: sha(json(census)),
      observed_at: census.observed_at,
      request_count: classified.request_count,
      terminal_success_count: classified.terminal_success_count,
      terminal_failure_count: classified.terminal_failure_count,
      no_issue_count: classified.no_issue_count,
      requests: classified.requests,
      no_issue_references: classified.requests.flatMap((request) =>
        request.no_issue_reference_paths.map((reference_path) => ({
          request_id: request.request_id,
          reference_path,
        })),
      ),
    };
    return {
      schema: 'VidaLocalReleaseDispositionProposal/v1',
      status: 'eligible',
      receipt: { ...body, digest: sha(json(body)) },
      census: actualCensus,
    };
  } catch (error) {
    return {
      schema: 'VidaLocalReleaseDispositionProposal/v1',
      status: 'blocked',
      blockers: [errorMessage(error)],
    };
  } finally {
    mutex?.close();
  }
}

/** @param {string} root @param {ReleaseDispositionEvidence} actualCensus */
export async function pendingReleaseDispositionReceipt(
  root: string = repositoryRoot,
  actualCensus: ReleaseDispositionEvidence,
) {
  try {
    const admissionFile = releasePath(root, '.agent/work/agent-local-release/admission.sqlite', true);
    if (!existsSync(admissionFile)) throw new Error('release admission lock state is missing; preserve UNKNOWN');
    return await withReleaseAdmission(root, () => pendingDispositionUnlocked(root, actualCensus));
  } catch (error) {
    return {
      schema: 'VidaLocalReleaseDispositionProposal/v1',
      status: 'blocked',
      blockers: [errorMessage(error)],
    };
  }
}
/**
 * Transitional repository MJS cannot issue durable package service custody.
 * Keep the old export shape for existing imports, but fail closed before spawn.
 * The initialized Source path above owns one-shot detached worker admission.
 */
/** @param {string} _root @param {string} _operation @param {() => number} _launch @returns {Promise<never>} */
export async function reserveReleaseWorker(_root: string, _operation: string, _launch: () => number): Promise<never> {
  throw new Error('Legacy release worker launch lacks durable service custody; preserve the operation.');
}
/** @param {string} _root @param {string} _operation @param {number} _pid @returns {Promise<never>} */
export async function claimReleaseWorker(_root: string, _operation: string, _pid: number): Promise<never> {
  throw new Error('Legacy release worker claim lacks durable service custody; preserve the operation.');
}

/** @param {string} [root] @param {ReleaseVersionSelection} [selection] */
export function prepareRelease(root: string = repositoryRoot, selection: ReleaseVersionSelection = { mode: 'patch' }) {
  return withReleaseAdmission(root, () => prepareCandidate(root, false, selection), true);
}
/** @param {string} [root] @param {ReleaseVersionSelection} [selection] @param {unknown} [proposal] */
export async function prepareReleaseAfterDisposition(
  root: string = repositoryRoot,
  selection: ReleaseVersionSelection = { mode: 'patch' },
  proposal?: unknown,
) {
  return withReleaseAdmission(root, () => prepareCandidate(root, false, selection, proposal), true);
}

function publishedPreparationSnapshot(root: string, operation: string, capturedPending?: Buffer) {
  if (!idPattern.test(operation)) throw new Error('Published predecessor identity is invalid.');
  const base = '.agent/work/agent-local-release';
  const pendingPath = `${base}/pending.json`;
  const journalPath = `${base}/${operation}/release.json`;
  const receiptPath = `${base}/${operation}/preparation.json`;
  const paths = [
    journalPath,
    receiptPath,
    `${base}/preparation.json`,
    `${base}/successful.json`,
    `${base}/formed.json`,
  ];
  const pendingBytes = capturedPending ?? readReleaseBytes(root, pendingPath);
  const images = new Map<string, Buffer | null>([[pendingPath, pendingBytes]]);
  for (const relative of paths) {
    const file = releasePath(root, relative, true);
    images.set(relative, existsSync(file) ? readReleaseBytes(root, relative) : null);
  }
  const journalBytes = images.get(journalPath);
  const receiptBytes = images.get(receiptPath);
  if (!journalBytes || !receiptBytes)
    throw new Error('Published predecessor state or preparation receipt is missing; preserve UNKNOWN.');
  const pending = decodeReleaseStateBytes(pendingBytes);
  const journal = decodeReleaseStateBytes(journalBytes);
  if (
    pending.operation_id !== operation ||
    journal.operation_id !== operation ||
    journal.version !== pending.version ||
    pending.status !== 'awaiting_assurance' ||
    journal.status !== 'awaiting_assurance' ||
    pending.install_started ||
    journal.install_started ||
    !readReleasePreparation(root, pending, false, receiptBytes)
  )
    throw new Error('Published predecessor is not the current uninstalled pending candidate.');
  const identity = readRuntimeConfigIdentityForObservation(root);
  if (
    identity.repository_id !== 'vida-agent' ||
    (identity.bundle !== 'packages/agent' && identity.bundle !== 'vida-agent') ||
    !identity.project_ids.includes('agent')
  )
    throw new Error('Approved repository project identity differs.');
  const configSource = activeRuntimeConfigurationSource(requireSafeRepositoryAccess(root));
  images.set(configSource, readReleaseBytes(root, configSource));
  const ci = `${base}/${operation}/ci`;
  const entries = readdirSync(releasePath(root, ci), { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const requests = new Map<string, CIDeliveryRequest>();
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name))
      throw new Error('Published predecessor request namespace is unknown.');
    const relative = `${ci}/${entry.name}/request.json`;
    const bytes = readReleaseBytes(root, relative);
    images.set(relative, bytes);
    try {
      const request: unknown = parseJson(bytes.toString('utf8'));
      assertCIDeliveryRequest(request);
      if (request.request_id === entry.name && bytes.equals(Buffer.from(json(request))))
        requests.set(entry.name, request);
    } catch {
      // Retain unknown historical request bytes without treating them as evidence.
    }
  }
  return {
    images,
    requests,
    version: pending.version,
    identity: json(identity),
    formation: json(readReleaseFormation(root)),
  };
}

export async function prepareReleaseAfterPublication(root: string, operation: string, commit: string) {
  if (!/^[0-9a-f]{40}$/.test(commit))
    throw new Error('Published preparation requires the immutable pre-version commit SHA.');
  const captured = await withReleaseAdmission(
    root,
    () => {
      if (!idPattern.test(operation)) throw new Error('Published predecessor identity is invalid.');
      const base = '.agent/work/agent-local-release';
      const intentPath = `${base}/preparation.json`;
      if (existsSync(releasePath(root, intentPath, true))) {
        const intent: unknown = parseJson(readReleaseBytes(root, intentPath).toString('utf8'));
        const targets = isRecord(intent) && Array.isArray(intent.targets) ? intent.targets : [];
        const metadata: unknown = targets[1];
        const witness: unknown =
          isRecord(metadata) && typeof metadata.after === 'string'
            ? parseJson(Buffer.from(metadata.after, 'base64').toString('utf8'))
            : null;
        if (
          targets.length !== 4 ||
          !isRecord(witness) ||
          witness.schema !== 'VidaPublishedVersionBaseline/v1' ||
          witness.operation_id !== operation
        )
          throw new Error('Published preparation intent differs; preserve UNKNOWN.');
        const preparedRecord = isRecord(intent) && isRecord(intent.prepared) ? intent.prepared : null;
        const preparedOperation =
          preparedRecord && typeof preparedRecord.operation_id === 'string' ? preparedRecord.operation_id : '';
        const first: unknown = targets[0];
        const recipe: unknown =
          isRecord(first) &&
          first.path === `${base}/${preparedOperation}/committed-source.json` &&
          typeof first.after === 'string'
            ? parseJson(Buffer.from(first.after, 'base64').toString('utf8'))
            : null;
        if (!isRecord(recipe) || recipe.commit !== commit)
          throw new Error('Published preparation intent differs; preserve UNKNOWN.');
      }
      resumeReleasePreparation(root);
      const pendingBytes = readReleaseBytes(root, `${base}/pending.json`);
      const pending = decodeReleaseStateBytes(pendingBytes);
      if (pending.operation_id !== operation) {
        const receipt = readReleasePreparation(root, pending, true);
        const witness = receipt?.disposition;
        const previous = receipt?.previousPending;
        const journalBytes = readReleaseBytes(root, `${base}/${operation}/release.json`);
        const newJournal = readReleaseBytes(root, `${base}/${pending.operation_id}/release.json`);
        const recipe = readCommittedReleaseRecipe(root, pending);
        if (
          !receipt ||
          !isRecord(witness) ||
          witness.schema !== 'VidaPublishedVersionBaseline/v1' ||
          witness.operation_id !== operation ||
          !previous ||
          sha(previous) !== witness.pending_digest ||
          sha(journalBytes) !== witness.journal_digest ||
          !pendingBytes.equals(newJournal) ||
          !pendingBytes.equals(Buffer.from(json(pending))) ||
          pending.status !== 'awaiting_assurance' ||
          pending.install_started ||
          recipe?.commit !== commit ||
          recipe.predecessor_operation_id !== operation
        )
          throw new Error('Published preparation retry differs; preserve UNKNOWN.');
        return { prepared: pending } as const;
      }
      return { snapshot: publishedPreparationSnapshot(root, operation, pendingBytes) } as const;
    },
    true,
  );
  if ('prepared' in captured) return captured.prepared;
  const snapshot = captured.snapshot;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GitHub read token is required for published baseline observation.');
  const { createPublishedReleaseReadClient } = await import('./release-ci-publisher.ts');
  const { observePublishedRelease } = await import('./release-github-publication.ts');
  const observedBaseline = await observePublishedRelease({
    api: createPublishedReleaseReadClient(token),
    operation_id: operation,
    version: snapshot.version,
    requests: snapshot.requests,
  });
  return withReleaseAdmission(
    root,
    () => {
      const current = publishedPreparationSnapshot(root, operation);
      if (
        current.identity !== snapshot.identity ||
        current.formation !== snapshot.formation ||
        current.images.size !== snapshot.images.size ||
        [...snapshot.images].some(([key, bytes]) => {
          const next = current.images.get(key);
          return next === undefined || (bytes === null ? next !== null : next === null || !bytes.equals(next));
        })
      )
        throw new Error('Published predecessor changed during observation; preserve UNKNOWN.');
      return prepareCandidate(root, false, { mode: 'patch' }, undefined, observedBaseline, commit);
    },
    true,
  );
}
async function nativePairRetirement(root: string, operation: string, rulesetId: number, commit?: string) {
  if (commit !== undefined && !/^[a-f0-9]{40}$/.test(commit))
    throw new Error('Native pair retirement requires an exact versioned commit.');
  const target = commit === undefined ? undefined : { commit, rulesetId };
  const pair = readNativePairSelection(root, operation, 'retirement', target);
  if (!pair) throw new Error('Native pair retirement requires issued requests.');
  const { selection, preparation } = pair;
  const successorVersion = nextReleasePatch(selection.version);
  if (!successorVersion) throw new Error('Native pair retirement successor version is unavailable.');
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GitHub read token is required for native pair retirement.');
  const { createPublishedReleaseReadClient } = await import('./release-ci-publisher.ts');
  const { observeNativePairReplacementFence, observeRetirementBaselineSource } =
    await import('./release-github-publication.ts');
  const api = createPublishedReleaseReadClient(token);
  const retirement = {
    operation_id: operation,
    version: selection.version,
    pair_digest: selection.digest,
    ruleset_id: rulesetId,
  };
  const publishedSource = target && (await observeRetirementBaselineSource(api, preparation.witness));
  const provider = await observeNativePairReplacementFence(api, retirement, successorVersion);
  const recheck = () => {
    const current = readNativePairSelection(root, operation, 'retirement', target);
    if (
      !current ||
      current.selection.digest !== selection.digest ||
      current.preparation.preparationDigest !== preparation.preparationDigest ||
      current.preparation.pendingDigest !== preparation.pendingDigest ||
      current.preparation.transitionDigest !== preparation.transitionDigest
    )
      throw new Error('Native pair preparation changed during observation; preserve UNKNOWN.');
    return current.preparation;
  };
  if (target && publishedSource)
    return prepareCommittedSourceSuccessor(root, operation, target.commit, {
      retirement,
      publishedSource,
      preparation,
      recheck,
    });
  recheck();
  return {
    status: 'retirement_fence_observed',
    ...retirement,
    preparation_digest: preparation.preparationDigest,
    source_commit: selection.commit,
    successor_version: successorVersion,
    historical_outcome: 'UNKNOWN',
    provider,
  };
}

export function prepareIndependentSuccessor(root: string, predecessor: string) {
  return withReleaseAdmission(root, () => {
    if (!idPattern.test(predecessor)) throw new Error('Predecessor operation identity is invalid.');
    if (existsSync(path.join(root, '.vida', 'project.yaml')))
      throw new Error('Independent successor does not support initialized service custody.');
    const pendingFile = releasePath(root, '.agent/work/agent-local-release/pending.json');
    const successFile = releasePath(root, '.agent/work/agent-local-release/successful.json', true);
    const journal = journalFile(root, predecessor);
    const pending = releaseState(pendingFile);
    const state = releaseState(journal);
    const { value } = manifest(root);
    const preparation = readReleasePreparation(root, pending, true);
    if (
      pending.operation_id !== predecessor ||
      state.operation_id !== predecessor ||
      pending.status !== 'awaiting_assurance' ||
      state.status !== 'awaiting_assurance' ||
      Object.keys(pending).sort().join(',') !== 'operation_id,schema,status,version' ||
      !readFileSync(pendingFile).equals(readFileSync(journal)) ||
      pending.version !== value.version ||
      existsSync(successFile) ||
      readReleaseFormation(root) ||
      !preparation
    )
      throw new Error('Independent successor requires the exact first-baseline pending candidate.');
    const seen = new Set<string>();
    let current = pending;
    let receipt: { priorVersion: unknown; disposition: unknown; previousPending: Buffer | null } | null = preparation;
    for (;;) {
      if (seen.size >= 64 || seen.has(current.operation_id))
        throw new Error('Independent successor preparation chain is cyclic or too long.');
      seen.add(current.operation_id);
      if (!receipt || receipt.disposition !== null || typeof receipt.priorVersion !== 'string')
        throw new Error('Independent successor preparation chain is invalid.');
      if (receipt.previousPending === null) {
        if (candidateVersion(receipt.priorVersion, null) !== pending.version)
          throw new Error('Independent successor baseline differs.');
        break;
      }
      if (receipt.priorVersion !== pending.version) throw new Error('Independent successor version changed.');
      const previous: unknown = JSON.parse(receipt.previousPending.toString('utf8'));
      if (
        !isRecord(previous) ||
        Object.keys(previous).sort().join(',') !== 'operation_id,schema,status,version' ||
        previous.schema !== 'VidaLocalReleaseState/v1' ||
        typeof previous.operation_id !== 'string' ||
        !idPattern.test(previous.operation_id) ||
        previous.version !== pending.version ||
        previous.status !== 'awaiting_assurance'
      )
        throw new Error('Independent successor predecessor differs.');
      const previousJournal = journalFile(root, previous.operation_id);
      if (!receipt.previousPending.equals(readFileSync(previousJournal)))
        throw new Error('Independent successor predecessor journal differs.');
      current = releaseState(previousJournal);
      receipt = readReleasePreparation(root, current, true);
    }
    assertReleaseRetargetSettled(root, predecessor);
    assertNativeDeliveryEvidenceRepairSettled(root, predecessor);
    const workerFile = releasePath(root, `.agent/work/agent-local-release/${predecessor}/worker.sqlite`, true);
    const worker = existsSync(workerFile) ? operationMutex(root, predecessor) : null;
    if (existsSync(workerFile) && !worker) throw new Error('Predecessor operation is active.');
    try {
      const prepared: PreparedRelease = {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: `local-${randomUUID()}`,
        version: pending.version,
        status: 'awaiting_assurance',
      };
      return publishReleasePreparation(root, prepared, value, null);
    } finally {
      worker?.close();
    }
  });
}
export function prepareSystemUpdate(root: string = repositoryRoot) {
  return withReleaseAdmission(root, () => prepareCandidate(root, true), true);
}
/** @param {string} root @param {ReleaseJournalState} successful */
function successfulBaseline(root: string, successful: ReleaseJournalState) {
  if (!successful || successful.status !== 'successful')
    throw new Error('Release version selection requires a successful baseline.');
  const completed = releaseState(journalFile(root, successful.operation_id));
  if (
    completed.operation_id !== successful.operation_id ||
    completed.version !== successful.version ||
    completed.status !== 'successful'
  )
    throw new Error('Successful baseline differs from its operation journal.');
}
/** @param {string} root @param {string} currentVersion @param {ReleaseJournalState|null} pending @param {ReleaseJournalState|null} successful */
function preflightSystemUpdate(
  root: string,
  currentVersion: string,
  pending: ReleaseJournalState | null,
  successful: ReleaseJournalState | null,
) {
  if (successful) successfulBaseline(root, successful);
  if (pending) {
    const completed = releaseState(journalFile(root, pending.operation_id));
    if (completed.operation_id !== pending.operation_id || completed.version !== pending.version)
      throw new Error('Pending system update differs from its operation journal.');
    if (pending.version !== currentVersion) throw new Error('Pending system update differs from manifest.');
    // Only existing exact successful-receipt reconciliation may repair an unpublished baseline.
    if (pending.operation_id !== successful?.operation_id && completed.status === 'successful') return;
  }
  if (!successful || successful.version !== currentVersion)
    throw new Error('System update must preserve the successful manifest version.');
}
/** @param {string} root @param {boolean} [systemUpdate] @param {ReleaseVersionSelection} [selection] @param {unknown} [dispositionProposal] @param {PublishedBaseline} [publishedBaseline] @param {string} [committedCommit] */
function prepareCandidate(
  root: string,
  systemUpdate: boolean = false,
  selection: ReleaseVersionSelection = { mode: 'patch' },
  dispositionProposal?: unknown,
  publishedBaseline?: PublishedBaseline,
  committedCommit?: string,
) {
  const releases = directory(root, '.agent/work/agent-local-release');
  resumeReleasePreparation(root);
  const pendingFile = path.join(releases, 'pending.json');
  const successFile = path.join(releases, 'successful.json');
  let successful = existsSync(successFile) ? releaseState(successFile) : null;
  const pendingBytes = existsSync(pendingFile)
    ? readReleaseBytes(root, '.agent/work/agent-local-release/pending.json')
    : null;
  const pending = pendingBytes ? decodeReleaseStateBytes(pendingBytes) : null;
  if (publishedBaseline) {
    const claim = publishedBaseline.claim;
    const commit = typeof committedCommit === 'string' ? committedCommit : '';
    if (
      systemUpdate ||
      dispositionProposal ||
      selection.mode !== 'patch' ||
      publishedBaseline.kind !== 'published_version_baseline' ||
      !pendingBytes ||
      !pending ||
      pending.operation_id !== claim.operation_id ||
      pending.version !== claim.version ||
      pending.status !== 'awaiting_assurance' ||
      pending.install_started ||
      !/^[0-9a-f]{40}$/.test(commit) ||
      !/^[a-f0-9]{40}$/.test(publishedBaseline.tagSha) ||
      !Number.isSafeInteger(publishedBaseline.releaseId) ||
      publishedBaseline.releaseId <= 0 ||
      sha(json(claim)) !== publishedBaseline.claimDigest ||
      sha(json(claim.assets)) !== publishedBaseline.assetInventoryDigest
    )
      throw new Error('Published baseline does not match the current pending candidate.');
    if (successful) successfulBaseline(root, successful);
    assertCommittedReleaseAncestry(root, claim.source_commit, commit);
    const confirmed = confirmedVersionBaseline(successful, readReleaseFormation(root));
    if (confirmed && compareVersions(confirmed.version, claim.version) > 0)
      throw new Error('Published baseline precedes a confirmed version.');
    assertReleaseRetargetSettled(root, pending.operation_id);
    assertNativeDeliveryEvidenceRepairSettled(root, pending.operation_id);
    const journalBytes = readReleaseBytes(root, `.agent/work/agent-local-release/${pending.operation_id}/release.json`);
    const current = decodeReleaseStateBytes(journalBytes);
    if (
      current.operation_id !== pending.operation_id ||
      current.version !== pending.version ||
      current.status !== pending.status ||
      current.install_started
    )
      throw new Error('Published baseline pending journal differs.');
    const workerFile = releasePath(root, `.agent/work/agent-local-release/${pending.operation_id}/worker.sqlite`, true);
    const worker = existsSync(workerFile) ? operationMutex(root, pending.operation_id) : null;
    if (existsSync(workerFile) && !worker) throw new Error('Published baseline operation is active.');
    try {
      const prepared: PreparedRelease = {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: `local-${randomUUID()}`,
        version: candidateVersion(claim.version, claim.version, { mode: 'patch' }),
        status: 'awaiting_assurance',
      };
      const committed = committedReleaseRecipe(root, commit, prepared, claim.operation_id, claim.version);
      const witness = {
        schema: 'VidaPublishedVersionBaseline/v1',
        role: 'baseline-only',
        operation_id: claim.operation_id,
        version: claim.version,
        tag_sha: publishedBaseline.tagSha,
        release_id: publishedBaseline.releaseId,
        claim_digest: publishedBaseline.claimDigest,
        assets_digest: publishedBaseline.assetInventoryDigest,
        historical_source_binding: claim.source_binding,
        current_source_binding: committed.source_binding,
        requests: claim.producers.map(({ request }) => ({
          request_id: request.request_id,
          digest: sha(json(request)),
        })),
        pending_digest: sha(pendingBytes),
        journal_digest: sha(journalBytes),
      };
      return publishCommittedReleasePreparation(root, prepared, committed.recipe, witness);
    } finally {
      worker?.close();
    }
  }
  const { value } = manifest(root);
  if (successful) successfulBaseline(root, successful);
  if (systemUpdate) preflightSystemUpdate(root, value.version, pending, successful);
  if (pending) assertReleaseRetargetSettled(root, pending.operation_id);
  if (pending && pending.operation_id !== successful?.operation_id) {
    const completedFile = journalFile(root, pending.operation_id);
    if (existsSync(completedFile)) {
      const completed = releaseState(completedFile);
      if (completed.status === 'successful') {
        assertInstalledReleaseState(completed);
        const completedMetadata = parseReleasePackMetadata(completed.pack_metadata);
        const archive = selectedTarball(
          completedMetadata,
          path.join(root, '.tmp/releases', pending.operation_id),
          pending.version,
        );
        const distribution = packedDistribution(completedMetadata);
        const installedManifestBytes =
          distribution === 'npm' && completedMetadata[0].files.some((file) => file.path === 'tooling/pack-sdk.ts')
            ? sdkCompatibilityManifest({ root: path.join(root, 'packages/agent') }).bytes
            : undefined;
        const archiveMatches = sha(readFileSync(archive)) === completed.tarball_sha256;
        let installedMatches = false;
        if (archiveMatches) {
          try {
            if (distribution === 'native' && completed.install_basis?.mode === 'publication')
              verifyInstalledReleaseReceipt(root, completed);
            else
              verifyInstalledTree(root, completedMetadata, completed.installed_root, {
                distribution,
                expectedManifestBytes: installedManifestBytes,
              });
            installedMatches = true;
          } catch {
            installedMatches = false;
          }
        }
        const exact = archiveMatches && installedMatches;
        if (!exact) throw new Error('Completed publication must be reconciled against installed bytes.');
        save(successFile, completed);
        successful = completed;
      }
    }
  }
  const preparation = pending ? readReleasePreparation(root, pending) : null;
  let dispositionReceipt;
  if (dispositionProposal) {
    assertReleaseDispositionProposal(dispositionProposal);
    const alreadyPrepared =
      preparation?.disposition && json(preparation.disposition) === json(dispositionProposal.receipt);
    if (!alreadyPrepared) {
      const verified = pendingDispositionUnlocked(root, {
        requestCensus: dispositionProposal.census.requestCensus,
        runObservations: dispositionProposal.census.runObservations,
      });
      if (verified.status !== 'eligible' || verified.receipt.digest !== dispositionProposal.receipt?.digest)
        throw new Error('Pending disposition evidence changed; preserve the existing operation.');
      dispositionReceipt = verified.receipt;
    }
  }
  if (pending && pending.operation_id !== successful?.operation_id) {
    if (pending.version !== value.version) throw new Error('Pending candidate differs from manifest.');
    const pendingJournal = journalFile(root, pending.operation_id);
    if (!existsSync(pendingJournal))
      throw new Error('Pending release journal missing; reconcile without repeating effects.');
    const currentPending = releaseState(pendingJournal);
    if (currentPending.operation_id !== pending.operation_id || currentPending.version !== pending.version)
      throw new Error('Pending release differs from its operation journal; preserve its exact operation.');
    const retry = pendingBuildRetry(pending, successful, selection, dispositionReceipt, preparation?.priorVersion);
    if (retry) return currentPending;
  }
  const formation = readReleaseFormation(root);
  const confirmed = confirmedVersionBaseline(successful, formation);
  const selectedVersion = systemUpdate ? value.version : candidateVersion(value.version, confirmed?.version, selection);
  if (systemUpdate) {
    successful = releaseState(successFile);
    successfulBaseline(root, successful);
    if (successful.version !== value.version) throw new Error('System update baseline version differs from manifest.');
  }
  if (!systemUpdate && confirmed && value.version !== confirmed.version)
    throw new Error(
      'Manifest version differs from the last confirmed formation; reconcile the pending operation first.',
    );
  const version = selectedVersion;
  const operation_id = `local-${randomUUID()}`;
  const prepared: PreparedRelease = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id,
    version,
    status: 'awaiting_assurance',
  };
  return publishReleasePreparation(root, prepared, { ...value, version }, dispositionReceipt);
}
/** @param {string} command @param {string[]} args @param {RunCommandOptions} [options] @returns {Promise<string>} */
export function runCommand(
  command: string,
  args: string[],
  { cwd, env = process.env, log, windowsVerbatimArguments = false }: RunCommandOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      shell: false,
      windowsVerbatimArguments,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (bytes) => {
      stdout += bytes;
    });
    child.stderr.on('data', (bytes) => {
      stderr += bytes;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      const result = {
        command,
        args,
        code,
        signal,
        elapsed_ms: Date.now() - started,
        stdout,
        stderr,
      };
      if (log) writeFileSync(log, json(result));
      if (code !== 0 || signal)
        reject(
          new Error(
            `Command failed: ${args.join(' ')} (${code ?? signal})\nstderr:\n${stderr.slice(-2048)}\nstdout:\n${stdout.slice(-2048)}`,
          ),
        );
      else resolve(stdout.trim());
    });
  });
}
/** @param {string} output @returns {ReleasePackMetadata} */
export function parsePackOutput(output: string): ReleasePackMetadata {
  const text = output.trim();
  if (text.startsWith('[')) return parseReleasePackMetadata(parseJson(text));
  const boundary = text.indexOf('\n[');
  if (boundary < 0) throw new Error('npm pack metadata array missing.');
  const event = requireJsonRecord(parseJson(text.slice(0, boundary)), 'Unknown npm prepack event.');
  if (
    event.schema !== 'CandidatePackageBuild/v1' ||
    event.test_issuers_shipped !== false ||
    !Array.isArray(event.production_entrypoints) ||
    !isIntegerNumber(event.schemas) ||
    event.schemas < 1 ||
    Object.keys(event).sort().join() !==
      ['schema', 'production_entrypoints', 'test_issuers_shipped', 'schemas'].sort().join()
  )
    throw new Error('Unknown npm prepack event.');
  return parseReleasePackMetadata(parseJson(text.slice(boundary + 1)));
}
/** @param {string} root @returns {Buffer} */
function sdkManifest(root: string): Buffer {
  return sdkCompatibilityManifest({ root: path.join(root, 'packages/agent') }).bytes;
}
type NativeRetargetCandidate = NonNullable<ReturnType<typeof readNativeRetargetCandidate>>;
/** @param {string} root @param {ReleasePackMetadata} metadata @param {string} tarball @param {string|undefined} npmCli @param {Buffer|undefined} expectedManifest @param {string|undefined} [sourcePackageRoot] @returns {Promise<void>} */
export async function verifyPackedSources(
  root: string,
  metadata: ReleasePackMetadata,
  tarball: string,
  npmCli: string | undefined,
  expectedManifest: Buffer | undefined,
  sourcePackageRoot?: string,
): Promise<void> {
  const packageRoot = sourcePackageRoot ?? path.join(root, 'packages/agent');
  const tarValue: unknown = createRequire(npmCli ?? path.join(root, 'packages/agent/package.json'))('tar');
  if (!isAgentTarModule(tarValue)) throw new Error('Pinned tar archive API is unavailable.');
  const tar = tarValue;
  const expected = new Set<string>(metadata[0].files.map((entry) => 'package/' + entry.path));
  const seen = new Set<string>();
  const errors: string[] = [];
  const archiveBytes = readReleaseBytes(path.dirname(tarball), path.basename(tarball), 512 * 1024 * 1024);
  await tar.t({
    input: archiveBytes,
    strict: true,
    async onEntry(entry) {
      if (entry.type === 'Directory') return;
      if (entry.type !== 'File' || !expected.has(entry.path) || seen.has(entry.path)) {
        errors.push('Archive entry differs from exact npm file set.');
        return;
      }
      seen.add(entry.path);
      const bytes = Buffer.from(await entry.bytes());
      const source = path.join(packageRoot, entry.path.slice('package/'.length));
      const info = lstatSync(source, { throwIfNoEntry: false });
      if (
        !info?.isFile() ||
        !bytes.equals(
          entry.path === 'package/package.json' && expectedManifest ? expectedManifest : readFileSync(source),
        )
      )
        errors.push('Current packaged bytes differ: ' + entry.path);
    },
  });
  await verifyArchiveCompression(archiveBytes);
  if (errors.length || seen.size !== expected.size) throw new Error(errors[0] ?? 'Archive file set incomplete.');
}
/** @param {string} file @param {boolean} [create] */
function nativePath(file: string, create: boolean = false) {
  if (!path.isAbsolute(file)) throw new Error('Native installation path must be absolute.');
  let current = path.parse(file).root;
  for (const part of file.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (create && !existsSync(current)) mkdirSync(current);
    const info = lstatSync(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Native installation directory must not be linked.');
  }
}

/** @param {{version:string,operation:string,target:string,env?:NodeJS.ProcessEnv}} input */
/** @param {{version:string,operation:string,target:string,env?:NodeJS.ProcessEnv}} input @returns {NativeInstallationPaths} */
export function nativeInstallationPaths({
  version,
  operation,
  target,
  env = process.env,
}: {
  version: string;
  operation: string;
  target: string;
  env?: NodeJS.ProcessEnv;
}): NativeInstallationPaths {
  if (
    !parseReleaseVersion(version) ||
    !idPattern.test(operation) ||
    typeof target !== 'string' ||
    !target.startsWith('bun-' + process.platform.replace('win32', 'windows') + '-' + process.arch)
  )
    throw new Error('Native installation identity or target differs.');
  const base =
    process.platform === 'win32'
      ? env.LOCALAPPDATA
      : (env.XDG_DATA_HOME ?? path.join(env.HOME ?? homedir(), '.local', 'share'));
  if (typeof base !== 'string' || !path.isAbsolute(base) || /[\r\n\0]/.test(base))
    throw new Error('Native user installation root unavailable.');
  const product =
    process.platform === 'win32' ? path.join(base, 'Programs', 'vida-agent') : path.join(base, 'vida-agent');
  const prefix = path.join(product, 'bin');
  return {
    installed_root: path.join(product, 'releases', version + '-' + operation, 'package'),
    prefix,
    path_command: path.join(prefix, process.platform === 'win32' ? 'vida-agent.exe' : 'vida-agent'),
  };
}

/** First publication is exclusive; replacement is allowed only against an exact prior successful asset. */
/** @param {NativeRetargetCandidate['asset']} asset @param {string} destination @param {PriorPublishedAsset|null} [prior] */
export function publishNativeExecutable(
  asset: NativeRetargetCandidate['asset'],
  destination: string,
  prior: PriorPublishedAsset | null = null,
) {
  nativePath(path.dirname(asset.path));
  const source = lstatSync(asset.path),
    bytes = readFileSync(asset.path);
  if (
    !source.isFile() ||
    source.isSymbolicLink() ||
    source.nlink !== 1 ||
    bytes.length !== asset.bytes ||
    sha(bytes) !== asset.sha256
  )
    throw new Error('Native source asset differs.');
  nativePath(path.dirname(destination), true);
  const before = existsSync(destination) ? lstatSync(destination) : null;
  let priorBytes;
  if (before) {
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || !prior || prior.path !== destination)
      throw new Error('Native destination has an unowned or linked prior artifact.');
    priorBytes = readFileSync(destination);
    if (priorBytes.length !== prior.bytes || sha(priorBytes) !== prior.sha256)
      throw new Error('Prior native artifact differs.');
  } else if (prior) throw new Error('Prior native artifact disappeared.');
  const pending = destination + '.' + randomUUID() + '.pending';
  let descriptor;
  try {
    descriptor = openSync(pending, 'wx', 0o755);
    writeFileSync(descriptor, bytes);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    if (priorBytes) {
      const beforeImage = requirePresentValue(before, 'Prior native artifact disappeared before publication.');
      const current = lstatSync(destination);
      if (
        !current.isFile() ||
        current.isSymbolicLink() ||
        current.nlink !== 1 ||
        current.ino !== beforeImage.ino ||
        !readFileSync(destination).equals(priorBytes)
      )
        throw new Error('Prior native artifact changed before publication.');
      renameSync(pending, destination);
    } else {
      copyFileSync(pending, destination, constants.COPYFILE_EXCL);
      unlinkSync(pending);
    }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    if (existsSync(pending)) unlinkSync(pending);
  }
}

/** @param {string} root @param {ReleasePackMetadata} metadata @param {string} operation @returns {NativeRetargetCandidate['asset']} */
function nativeAsset(root: string, metadata: ReleasePackMetadata, operation: string): NativeRetargetCandidate['asset'] {
  const sealed = sealedNativePairSource(root, operation);
  return withWorkspaceDatabaseClose(
    sealed,
    () => {
      const candidate = readNativeRetargetCandidate({
        root,
        operation,
        published: true,
        sourceRoot: sealed.sourceRoot,
      });
      if (json(metadata) !== json(candidate.pack_metadata)) throw Error('Native candidate metadata differs.');
      return candidate.asset;
    },
    (source) => source.release(),
    'Native candidate and Source cleanup failed.',
  );
}
/** @param {string} root @param {ReleasePackMetadata} metadata @param {string} tarball @param {string|undefined} npmCli @param {string} destination @returns {Promise<void>} */
async function extractNativeTree(
  root: string,
  metadata: ReleasePackMetadata,
  tarball: string,
  npmCli: string | undefined,
  destination: string,
  publishedMembers?: InstalledTreeOptions['publishedMembers'],
): Promise<void> {
  nativePath(path.dirname(destination), true);
  if (existsSync(destination)) throw new Error('Native release tree already exists; inspect uncertain installation.');
  mkdirSync(destination);
  const tarValue: unknown = createRequire(npmCli ?? path.join(root, 'packages/agent/package.json'))('tar');
  if (!isAgentTarModule(tarValue)) throw new Error('Pinned tar archive API is unavailable.');
  const tar = tarValue;
  const expected = new Set<string>(nativeArchiveFiles(metadata).map((file) => 'package/' + file.path));
  const extracted = new Set<string>();
  const archiveBytes = readReleaseBytes(path.dirname(tarball), path.basename(tarball), 512 * 1024 * 1024);
  await verifyArchiveCompression(archiveBytes);
  await tar.x({
    input: archiveBytes,
    cwd: destination,
    strip: 1,
    strict: true,
    filter(entry, info) {
      if (tarEntryKind(info) === 'Directory') {
        if (
          !entry.startsWith('package/') ||
          entry.split('/').some((part) => part === '..' || part === '.' || part.includes(':') || part.includes('\\'))
        )
          throw new Error('Native extraction directory differs.');
        return true;
      }
      const key = process.platform === 'win32' ? entry.toLowerCase() : entry;
      if (tarEntryKind(info) !== 'File' || !expected.has(entry) || extracted.has(key))
        throw new Error('Native extraction entry differs.');
      extracted.add(key);
      return true;
    },
  });
  if (extracted.size !== expected.size) throw new Error('Native extraction inventory is incomplete.');
  verifyInstalledTree(root, metadata, destination, { publishedMembers });
}

/** @param {string} root @param {ReleasePackMetadata} metadata @param {string} destination @param {InstalledTreeOptions} [options] */
function verifyInstalledTree(
  root: string,
  metadata: ReleasePackMetadata,
  destination: string,
  { distribution = 'native', expectedManifestBytes, publishedMembers }: InstalledTreeOptions = {},
): void {
  if (!['native', 'npm'].includes(distribution)) throw new Error('Installed package distribution is invalid.');
  nativePath(destination);
  const files = distribution === 'npm' ? npmArchiveFiles(metadata) : nativeArchiveFiles(metadata),
    expected = new Set(files.map((file) => file.path));
  const expectedDirectories = new Set<string>();
  for (const file of files) {
    const parts = file.path.split('/');
    parts.pop();
    for (let index = 1; index <= parts.length; index++) expectedDirectories.add(parts.slice(0, index).join('/'));
  }
  /** @param {string} directory @param {string} [relative] */
  const visit = (directory: string, relative: string = ''): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = relative + entry.name,
        absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Installed ${distribution} tree contains a linked entry.`);
      if (distribution === 'npm' && relative === '' && entry.name === 'node_modules' && entry.isDirectory()) continue;
      if (entry.isDirectory()) {
        if (!expectedDirectories.has(name))
          throw new Error(`Installed ${distribution} tree contains an unknown directory.`);
        visit(absolute, name + '/');
      } else if (!entry.isFile() || !expected.has(name))
        throw new Error(`Installed ${distribution} tree contains an unknown entry.`);
    }
  };
  visit(destination);
  for (const file of files) {
    const target = path.join(destination, file.path);
    nativePath(path.dirname(target));
    const info = lstatSync(target);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== file.size)
      throw new Error(`Installed ${distribution} release tree differs.`);
    const actual = readFileSync(target);
    const after = lstatSync(target);
    if (
      !after.isFile() ||
      after.isSymbolicLink() ||
      after.nlink !== 1 ||
      after.dev !== info.dev ||
      after.ino !== info.ino ||
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs
    )
      throw new Error(`Installed ${distribution} release tree changed.`);
    if (publishedMembers) {
      const expectedMember = publishedMembers.get(file.path);
      if (!expectedMember || expectedMember.size !== actual.length || expectedMember.sha256 !== sha(actual))
        throw new Error(`Installed ${distribution} release tree differs.`);
    } else {
      const source = path.join(root, 'packages/agent', file.path);
      nativePath(path.dirname(source));
      const sourceInfo = lstatSync(source);
      if (
        !sourceInfo.isFile() ||
        sourceInfo.isSymbolicLink() ||
        sourceInfo.nlink !== 1 ||
        !actual.equals(
          file.path === 'package.json' && expectedManifestBytes !== undefined
            ? expectedManifestBytes
            : readReleaseBytes(
                root,
                releaseRelative(path.relative(root, source).replaceAll('\\', '/')),
                240 * 1024 * 1024,
              ),
        )
      )
        throw new Error(`Installed ${distribution} release tree differs.`);
    }
  }
}

/** @param {ReleasePackMetadata} metadata @returns {ReleasePackMetadata[0]['files']} */
function nativeArchiveFiles(metadata: ReleasePackMetadata): ReleasePackMetadata[0]['files'] {
  const files = metadata[0]?.files;
  if (
    !Array.isArray(files) ||
    new Set(files.map((file) => (process.platform === 'win32' ? file.path.toLowerCase() : file.path))).size !==
      files.length ||
    files.some(
      (file) =>
        typeof file.path !== 'string' ||
        file.path.includes('\\') ||
        file.path.startsWith('/') ||
        file.path.split('/').some((part) => !part || part === '.' || part === '..' || part.includes(':')),
    )
  )
    throw new Error('Native archive paths differ.');
  return files;
}

/** @param {ReleasePackMetadata} metadata @returns {ReleasePackMetadata[0]['files']} */
function npmArchiveFiles(metadata: ReleasePackMetadata): ReleasePackMetadata[0]['files'] {
  const files = nativeArchiveFiles(metadata),
    paths = new Set(files.map((file) => (process.platform === 'win32' ? file.path.toLowerCase() : file.path)));
  if (!paths.has('package.json')) throw new Error('Installed npm archive manifest is missing.');
  if ([...paths].some((relative) => relative === 'node_modules' || relative.startsWith('node_modules/')))
    throw new Error('npm-managed dependencies cannot be archive-owned package entries.');
  return files;
}

/** @param {string} pathValue @returns {string} */
function nativePathCommand(pathValue: string): string {
  for (const folder of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const filename of process.platform === 'win32'
      ? ['vida-agent.com', 'vida-agent.exe', 'vida-agent.bat', 'vida-agent.cmd']
      : ['vida-agent']) {
      const file = path.join(folder, filename);
      if (existsSync(file)) return file;
    }
  }
  throw new Error('Native command is absent from PATH.');
}

/** @param {string} root @param {ReleaseJournalState|null} prior @param {string} relative @param {string} destination @param {string|undefined} npmCli @returns {Promise<PriorPublishedAsset|null>} */
async function priorNativeAsset(
  root: string,
  prior: ReleaseJournalState | null,
  relative: string,
  destination: string,
  npmCli: string | undefined,
): Promise<PriorPublishedAsset | null> {
  const image = priorNativePackImage(prior, destination, relative);
  if (!image) return null;
  const { prior: priorState, metadata } = image;
  const archiveDigest = requireString(priorState.tarball_sha256, 'Prior native archive digest is missing.');
  const archive = readSelectedTarball(
    metadata,
    path.join(root, '.tmp/releases', priorState.operation_id),
    priorState.version,
  );
  if (sha(archive.bytes) !== archiveDigest) throw new Error('Prior native archive differs.');
  const capturedAsset: { bytes: Buffer | undefined } = { bytes: undefined };
  const tarValue: unknown = createRequire(npmCli ?? path.join(root, 'packages/agent/package.json'))('tar');
  if (!isAgentTarModule(tarValue)) throw new Error('Pinned tar archive API is unavailable.');
  const tar = tarValue;
  await tar.t({
    input: archive.bytes,
    strict: true,
    async onEntry(entry) {
      if (entry.path !== 'package/' + relative) return;
      if (entry.type !== 'File' || capturedAsset.bytes) throw new Error('Prior native archive asset differs.');
      capturedAsset.bytes = Buffer.from(await entry.bytes());
    },
  });
  await verifyArchiveCompression(archive.bytes);
  if (!capturedAsset.bytes) throw new Error('Prior native asset is absent from its archive.');
  return { path: destination, bytes: capturedAsset.bytes.length, sha256: sha(capturedAsset.bytes) };
}

/** @param {ReleaseJournalState|null} prior @param {string} destination @param {string} relative @returns {{prior:ReleaseJournalState,metadata:ReleasePackMetadata}|null} */
function priorNativePackImage(
  prior: ReleaseJournalState | null,
  destination: string,
  relative: string,
): { prior: ReleaseJournalState; metadata: ReleasePackMetadata } | null {
  if (
    !prior ||
    prior.path_command !== destination ||
    !prior.installed_root ||
    !Array.isArray(prior.pack_metadata) ||
    prior.pack_metadata.length !== 1
  )
    return null;
  const metadata = parseReleasePackMetadata(prior.pack_metadata);
  if (!metadata[0].files.some((file) => file.path === relative)) return null;
  return { prior, metadata };
}

/** @param {{root:string,state:ReleaseJournalState,value:PackageManifestRecord,metadata:ReleasePackMetadata,tarball:string,npmCli:string|undefined,env:NodeJS.ProcessEnv,command:typeof runCommand,folder:string,update:(status:ReleaseJournalState['status'],extra?:Record<string,unknown>)=>void}} input @returns {Promise<NativeInstallationPaths>} */
async function installNativeRelease({
  root,
  state,
  value,
  metadata,
  tarball,
  npmCli,
  env,
  command,
  folder,
  update,
}: {
  root: string;
  state: ReleaseJournalState;
  value: PackageManifestRecord;
  metadata: ReleasePackMetadata;
  tarball: string;
  npmCli: string | undefined;
  env: NodeJS.ProcessEnv;
  command: typeof runCommand;
  folder: string;
  update: (status: ReleaseJournalState['status'], extra?: Record<string, unknown>) => void;
}): Promise<NativeInstallationPaths> {
  const proof = requireExactInstallProof(root, state.operation_id, state);
  const paired = proof.binding;
  const asset = proof.candidate?.asset ?? nativeAsset(root, metadata, state.operation_id);
  const publishedMembers = publishedPayloadMembers(root, proof.candidate);
  const locations = nativeInstallationPaths({
    version: value.version,
    operation: state.operation_id,
    target: asset.target,
    env,
  });
  const installationPathKeys: Array<keyof NativeInstallationPaths> = ['installed_root', 'prefix', 'path_command'];
  if (state.install_started && installationPathKeys.some((key) => state[key] !== locations[key]))
    throw new Error('Recorded native installation targets differ; inspect before retry.');
  if (state.install_started) {
    verifyInstalledTree(root, metadata, locations.installed_root, { publishedMembers });
    nativePath(locations.prefix);
    const info = lstatSync(locations.path_command);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1 ||
      sha(readFileSync(locations.path_command)) !== asset.sha256
    )
      throw new Error(
        'Prior native install outcome differs or remains uncertain; inspect before retrying installation.',
      );
  } else {
    const successfulFile = path.join(root, '.agent/work/agent-local-release/successful.json');
    const prior = existsSync(successfulFile) ? releaseState(successfulFile) : null;
    const priorAsset = await priorNativeAsset(root, prior, asset.relative, locations.path_command, npmCli);
    update('installing', { ...locations, install_started: true });
    await extractNativeTree(root, metadata, tarball, npmCli, locations.installed_root, publishedMembers);
    if (json(verifyPairedNativeInstallBinding(root, state.operation_id)) !== json(paired))
      throw new Error('Qualified native binding changed during installation; preserve UNKNOWN.');
    publishNativeExecutable(
      { ...asset, path: path.join(locations.installed_root, asset.relative) },
      locations.path_command,
      priorAsset,
    );
  }
  const unrelated = directory(root, `.tmp/releases/${state.operation_id}/unrelated-cwd`);
  const nativeEnv = { ...env };
  for (const key of Object.keys(nativeEnv))
    if (
      ['NODE_OPTIONS', 'BUN_OPTIONS', 'VIDA_STANDALONE_ROOT', 'VIDA_STANDALONE_EXECUTABLE', 'BUN_BE_BUN'].includes(
        key.toUpperCase(),
      )
    )
      delete nativeEnv[key];
  /** @param {string[]} args @param {string} label @returns {Promise<string>} */
  const invoke = (args: string[], label: string): Promise<string> =>
    command(locations.path_command, args, {
      cwd: unrelated,
      env: nativeEnv,
      log: path.join(folder, label + '.json'),
    });
  const version = parseJson(await invoke(['version'], 'native-version'));
  const versionRecord = requireJsonRecord(version, 'Installed native version response is malformed.');
  const installedName = requireString(versionRecord.name, 'Installed native version differs.');
  const installedVersion = requireString(versionRecord.version, 'Installed native version differs.');
  if (installedName !== 'vida-agent' || installedVersion !== value.version)
    throw new Error('Installed native version differs.');
  const instruction = requireJsonRecord(
    parseJson(await invoke(['instructions', '--path', 'development-lifecycle'], 'native-instructions')),
    'Installed native instruction response is malformed.',
  );
  const instructionVersion = requireString(instruction.version, 'Installed native instruction identity differs.');
  const instructionPath = requireString(instruction.path, 'Installed native instruction identity differs.');
  if (instructionVersion !== value.version || !path.isAbsolute(instructionPath))
    throw new Error('Installed native instruction identity differs.');
  nativePath(path.dirname(instructionPath));
  const instructionInfo = lstatSync(instructionPath);
  if (
    !instructionInfo.isFile() ||
    instructionInfo.isSymbolicLink() ||
    instructionInfo.nlink !== 1 ||
    !readFileSync(instructionPath).equals(
      readFileSync(path.join(locations.installed_root, 'instructions/development-lifecycle.md')),
    )
  )
    throw new Error('Installed native instruction discovery differs.');
  const check = requireJsonRecord(
    parseJson(await invoke(['install', '--check'], 'native-check')),
    'Installed native prerequisite response is malformed.',
  );
  if (check.status !== 'prerequisites_valid' || check.bun_pin !== value.engines.bun || check.runtime !== 'embedded')
    throw new Error('Installed native prerequisite check differs.');
  if (process.platform === 'win32') {
    const powershell = path.join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    /** @param {string} script @param {string} label @returns {Promise<string>} */
    const runPathScript = (script: string, label: string): Promise<string> =>
      command(
        powershell,
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { cwd: unrelated, env, log: path.join(folder, label + '.json') },
      );
    const current = String(
      await runPathScript(
        "[Console]::Write([Environment]::GetEnvironmentVariable('Path','User'))",
        'native-path-observe',
      ),
    );
    const entries = current.split(';').filter(Boolean);
    if (!entries.some((entry) => entry.toLowerCase() === locations.prefix.toLowerCase())) {
      /** @param {string} text @returns {string} */
      const literal = (text: string): string => "'" + text.replaceAll("'", "''") + "'";
      const next = [locations.prefix, ...entries].join(';');
      await runPathScript(
        "if([string][Environment]::GetEnvironmentVariable('Path','User') -cne " +
          literal(current) +
          ") { throw 'User PATH changed; inspect before retry' }; [Environment]::SetEnvironmentVariable('Path'," +
          literal(next) +
          ",'User')",
        'native-path-publish',
      );
    }
    const observed = String(
      await runPathScript(
        "[Console]::Write([Environment]::GetEnvironmentVariable('Path','User'))",
        'native-path-verify',
      ),
    );
    if (!observed.split(';').some((entry) => entry.toLowerCase() === locations.prefix.toLowerCase()))
      throw new Error('Native user PATH publication remains uncertain.');
    const machine = String(
      await runPathScript(
        "[Console]::Write([Environment]::GetEnvironmentVariable('Path','Machine'))",
        'native-machine-path-observe',
      ),
    );
    if (
      path.resolve(nativePathCommand(machine + ';' + observed)).toLowerCase() !== locations.path_command.toLowerCase()
    )
      throw new Error(
        'An earlier system PATH command shadows the native user command; preserve it and reconcile PATH.',
      );
  } else {
    const pathValue = Object.entries(env).find(([key]) => key === 'PATH')?.[1] ?? '';
    if (!pathValue.split(path.delimiter).includes(locations.prefix))
      throw new Error('Native prefix must be present in the user PATH before Unix installation can complete.');
    if (path.resolve(nativePathCommand(pathValue)) !== locations.path_command)
      throw new Error('An earlier PATH command shadows the native user command.');
  }
  const finalProof = requireExactInstallProof(root, state.operation_id, state);
  if (json(finalProof.binding) !== json(paired))
    throw new Error('Qualified native binding changed after installation; preserve UNKNOWN.');
  verifyInstalledTree(root, metadata, locations.installed_root, {
    publishedMembers: publishedPayloadMembers(root, finalProof.candidate),
  });
  const installedCommand = lstatSync(locations.path_command);
  if (
    !installedCommand.isFile() ||
    installedCommand.isSymbolicLink() ||
    installedCommand.nlink !== 1 ||
    sha(readFileSync(locations.path_command)) !== asset.sha256
  )
    throw new Error('Installed native command changed; preserve UNKNOWN.');
  return locations;
}
type SealedSdkPack = {
  sourceRoot: string;
  packageRoot: string;
  sdkPackage: string;
  version: string;
  sourceInputs: ReturnType<typeof releaseSourceInputs>;
  recheck: () => void;
  release: () => void;
};

/**
 * Resolve the durable native-pair selection for a pack-only SDK operation and
 * materialize its exact committed Source. Returns null for ordinary operations;
 * committed preparations without a selection are refused by the selection owner.
 */
function openSealedSdkPack(root: string, operation: string, folder: string): SealedSdkPack | null {
  const context = readNativePairSelection(root, operation, 'historical');
  if (!context) return null;
  const materialized = openNativePairCommittedSource(root, context);
  try {
    return {
      sourceRoot: materialized.sourceRoot,
      packageRoot: path.join(materialized.sourceRoot, 'packages/agent'),
      sdkPackage: path.join(folder, 'sdk-package'),
      version: context.selection.version,
      sourceInputs: releaseSourceInputs(materialized.sourceRoot, 'packages/agent').map((entry) => ({
        ...entry,
        path: entry.path.slice('packages/agent/'.length),
      })),
      recheck: () => recheckNativePairSelection(root, operation, context),
      release: () => materialized.release(),
    };
  } catch (error) {
    return finishWorkspaceDatabaseClose(
      materialized,
      { ok: false, error },
      (source) => source.release(),
      'SDK Source validation and cleanup failed.',
    );
  }
}

function captureSdkDist(packageRoot: string) {
  const identity = (stat: Stats) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.nlink].join(':');
  const root = lstatSync(packageRoot);
  if (!root.isDirectory() || root.isSymbolicLink()) throw Error('SDK formation root is unsafe.');
  const rootIdentity = identity(root);
  const excluded = new Set(['node_modules', 'dist', 'coverage', '.pack-inspect']);
  const nodes: Array<{ relative: string; identity: string; directory: boolean; names?: string[] }> = [];
  const outputs = new Map<string, { bytes: number; sha256: string }>();
  let receipt: Buffer | undefined;
  const scan = (relative: string): void => {
    const file = releasePath(packageRoot, relative);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) throw Error('SDK formation linked entry.');
    const captured = identity(stat);
    if (stat.isDirectory()) {
      const names = readdirSync(file).sort();
      nodes.push({ relative, identity: captured, directory: true, names });
      for (const name of names) {
        const child = relative + '/' + name;
        const childStat = lstatSync(path.join(file, name));
        if (childStat.isSymbolicLink()) throw Error('SDK formation linked entry.');
        if (childStat.isDirectory() && excluded.has(name)) continue;
        scan(child);
      }
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1) throw Error('SDK formation output is unsafe.');
    const bytes = readReleaseBytes(
      packageRoot,
      relative,
      relative === 'dist/sdk-formation.json' ? 8 * 1024 * 1024 : 64 * 1024 * 1024,
    );
    if (identity(lstatSync(releasePath(packageRoot, relative))) !== captured)
      throw Error('SDK formation output changed during capture.');
    nodes.push({ relative, identity: captured, directory: false });
    if (relative === 'dist/sdk-formation.json') receipt = bytes;
    else outputs.set(relative, { bytes: bytes.length, sha256: sha(bytes) });
  };
  scan('dist');
  if (!receipt) throw Error('SDK formation receipt missing.');
  const recheckRoot = (): void => {
    const current = lstatSync(packageRoot);
    if (!current.isDirectory() || current.isSymbolicLink() || identity(current) !== rootIdentity)
      throw Error('SDK formation root changed during capture.');
  };
  const recheck = (): void => {
    recheckRoot();
    for (const node of nodes) {
      const file = releasePath(packageRoot, node.relative);
      const stat = lstatSync(file);
      if (
        stat.isSymbolicLink() ||
        identity(stat) !== node.identity ||
        (node.directory
          ? !stat.isDirectory() || json(readdirSync(file).sort()) !== json(node.names)
          : !stat.isFile() || stat.nlink !== 1)
      )
        throw Error('SDK formation inventory changed during capture.');
    }
    recheckRoot();
  };
  return { receipt, outputs, recheck };
}

/**
 * Validate the qualified delivery receipt against the sealed Source and retained
 * dist bytes. Recheck the inventory after reading all declared Source inputs.
 */
function assertSealedSdkFormation(sealed: SealedSdkPack, packageRoot: string): void {
  const captured = captureSdkDist(packageRoot);
  const receipt = requireJsonRecord(
    parseJson(captured.receipt.toString('utf8')),
    'SDK formation receipt must be an object.',
  );
  if (
    receipt.schema !== 'CandidatePackageBuild/v1' ||
    receipt.version !== sealed.version ||
    'purpose' in receipt ||
    receipt.test_issuers_shipped !== false ||
    receipt.declaration_runtime !== 'bun' ||
    receipt.bun_version !== readPin(sealed.packageRoot) ||
    !Array.isArray(receipt.inputs) ||
    !Array.isArray(receipt.outputs) ||
    receipt.inputs.length === 0 ||
    receipt.outputs.length === 0
  )
    throw new Error('SDK formation receipt is not a qualified delivery build for the sealed Source.');
  const seen = new Set<string>();
  for (const entry of receipt.inputs) {
    if (
      !isRecord(entry) ||
      typeof entry.path !== 'string' ||
      entry.path.includes('\\') ||
      entry.path.startsWith('/') ||
      entry.path.split('/').some((part) => !part || part === '.' || part === '..') ||
      typeof entry.sha256 !== 'string' ||
      !isIntegerNumber(entry.bytes) ||
      seen.has(entry.path)
    )
      throw new Error('SDK formation input identity differs.');
    seen.add(entry.path);
    const committed = readReleaseBytes(sealed.sourceRoot, 'packages/agent/' + entry.path, 64 * 1024 * 1024);
    if (committed.length !== entry.bytes || sha(committed) !== entry.sha256)
      throw new Error('SDK formation input differs from the sealed committed Source.');
  }
  const outputs = new Map<string, string>();
  for (const entry of receipt.outputs) {
    if (
      !isRecord(entry) ||
      typeof entry.path !== 'string' ||
      !entry.path.startsWith('dist/') ||
      entry.path === 'dist/sdk-formation.json' ||
      outputs.has(entry.path) ||
      typeof entry.sha256 !== 'string' ||
      !isIntegerNumber(entry.bytes)
    )
      throw new Error('SDK formation output identity differs.');
    const capturedOutput = captured.outputs.get(entry.path);
    if (!capturedOutput || capturedOutput.bytes !== entry.bytes || capturedOutput.sha256 !== entry.sha256)
      throw new Error('SDK formation output differs from its qualified receipt.');
    outputs.set(entry.path, entry.sha256);
  }
  if (
    captured.outputs.size !== outputs.size ||
    [...captured.outputs].some(([name, entry]) => outputs.get(name) !== entry.sha256)
  )
    throw new Error('SDK formation output inventory differs from its qualified receipt.');
  captured.recheck();
}

class SealedSdkCustodyError extends Error {}

function verifyRetainedSdkPackage(sealed: SealedSdkPack, packageRoot: string, nodeModules: string): void {
  try {
    const dependencyLink = path.join(packageRoot, 'node_modules');
    if (
      !lstatSync(dependencyLink).isSymbolicLink() ||
      path.relative(realpathSync(nodeModules), realpathSync(dependencyLink)) !== ''
    )
      throw new Error('SDK dependency link differs.');
    const sourceInputs = readdirSync(packageRoot)
      .sort()
      .filter((name) => name !== 'node_modules' && name !== 'dist')
      .flatMap((name) => releaseSourceInputs(packageRoot, name));
    if (json(sourceInputs) !== json(sealed.sourceInputs)) throw new Error('SDK package Source inventory differs.');
    assertSealedSdkFormation(sealed, packageRoot);
  } catch (error) {
    throw new SealedSdkCustodyError('Sealed SDK package custody differs; preserve UNKNOWN. ' + errorMessage(error), {
      cause: error,
    });
  }
}

/**
 * Form the genuine SDK beforeimage for a sealed committed successor: run the
 * qualified package build owner inside the materialized committed Source, prove
 * its delivery receipt binds every captured input to the sealed bytes, then
 * retain the exact package root as operation-owned evidence for the pack owner
 * and all later readback.
 */
async function formSealedSdkPackage(input: {
  root: string;
  sealed: SealedSdkPack;
  command: typeof runCommand;
  env: NodeJS.ProcessEnv;
}): Promise<void> {
  const { root, sealed, command, env } = input;
  const nodeModules = path.join(root, 'packages/agent/node_modules');
  if (lstatSync(sealed.sdkPackage, { throwIfNoEntry: false })) {
    verifyRetainedSdkPackage(sealed, sealed.sdkPackage, nodeModules);
    return;
  }
  const packageRoot = sealed.packageRoot;
  if (!existsSync(nodeModules))
    throw new Error('Qualified SDK dependency inputs are unavailable for the sealed committed Source.');
  const dependencyLink = path.join(packageRoot, 'node_modules');
  symlinkSync(nodeModules, dependencyLink, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    sealed.recheck();
    await command(process.execPath, [path.join(packageRoot, 'tooling/build-package.ts')], {
      cwd: packageRoot,
      env,
      log: path.join(path.dirname(sealed.sdkPackage), 'sdk-build.json'),
    });
  } finally {
    // Dependency links stay outside committed Source custody; the materialized
    // tree must remain link-free for every later Source binding.
    rmSync(dependencyLink, { force: true });
  }
  const stage = mkdtempSync(path.join(path.dirname(sealed.sdkPackage), 'sdk-package-'));
  const identity = ownedDirectoryIdentity(stage);
  try {
    cpSync(packageRoot, stage, {
      recursive: true,
      filter: (source) => source !== path.join(packageRoot, '.tmp'),
    });
    symlinkSync(nodeModules, path.join(stage, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    verifyRetainedSdkPackage(sealed, stage, nodeModules);
    sealed.recheck();
    if (lstatSync(sealed.sdkPackage, { throwIfNoEntry: false }))
      throw new SealedSdkCustodyError('Sealed SDK package root appeared before publication; preserve UNKNOWN.');
    renameSync(stage, sealed.sdkPackage);
  } finally {
    removeOwnedDirectory(stage, identity);
  }
}

/**
 * `--pack-npm` for a sealed committed successor: identical custody and receipt
 * shape to the ordinary local pack, but every Source read, qualification input
 * and archive verification binds the sealed committed tree and its retained
 * qualified SDK package root instead of the mutable working tree.
 */
async function executeSealedPackRelease(input: {
  root: string;
  operation: string;
  qualify: ReleaseQualifier;
  ci?: ReleaseCIEvidence | undefined;
  command: typeof runCommand;
  env: NodeJS.ProcessEnv;
  sealed: SealedSdkPack;
}): Promise<ReleaseJournalState> {
  const { root, operation, qualify, ci, command, env, sealed } = input;
  const folder = path.join(root, '.tmp/releases', operation);
  const stateFile = journalFile(root, operation);
  let state = releaseState(stateFile);
  const pending = releaseState(path.join(root, '.agent/work/agent-local-release/pending.json'));
  const { value } = manifest(sealed.sourceRoot);
  if (pending.operation_id !== operation || state.operation_id !== operation || state.version !== value.version)
    throw new Error('Release candidate is not current.');
  let packedMetadata = state.pack_metadata ? parseReleasePackMetadata(state.pack_metadata) : null;
  const started = Date.now();
  /** @param {ReleaseJournalState['status']} status @param {Record<string,unknown>} [extra] */
  const update = (status: ReleaseJournalState['status'], extra: Record<string, unknown> = {}): void => {
    const currentState = { ...state };
    delete currentState.launch_source_status;
    state = { ...currentState, ...extra, status, elapsed_ms: Date.now() - started };
    save(stateFile, state);
  };
  try {
    sealed.recheck();
    const priorLog = path.join(folder, 'pack.json');
    if (packedMetadata || state.status === 'packing' || existsSync(priorLog)) {
      verifyRetainedSdkPackage(sealed, sealed.sdkPackage, path.join(root, 'packages/agent/node_modules'));
    }
    const qualifyInput: ReleaseQualificationInput = {
      root,
      operation,
      version: value.version,
      ci,
      sourceRoot: sealed.sourceRoot,
      recheck: sealed.recheck,
    };
    const qualification = await qualify(qualifyInput);
    // Qualification is issued by the fixed repository-owned assurance adapter, never a caller boolean.
    assertQualifiedSourceBinding(qualification);
    const changed = typeof state.source_binding === 'string' && state.source_binding !== qualification.source_binding;
    if (changed && state.install_started)
      throw new Error('Release source changed; explicit pre-install requalification required.');
    const expectedManifest = sdkCompatibilityManifest({ root: sealed.packageRoot }).bytes;
    const packRoot = sealed.sdkPackage;
    const sdkArgs = [path.join(packRoot, 'tooling/pack-sdk.ts'), '--pack', '--root', packRoot, '--destination', folder];
    let tarball: string | undefined;
    if (packedMetadata) {
      const selected = readSelectedArchiveDigest(packedMetadata, folder, value.version);
      tarball = selected.path;
      const archiveDigest = requireString(state.tarball_sha256, 'Pending tarball digest is missing.');
      if (selected.sha256 !== archiveDigest) throw new Error('Pending tarball changed.');
      if (changed) await verifyPackedSources(root, packedMetadata, tarball, undefined, expectedManifest, packRoot);
    } else {
      await formSealedSdkPackage({ root, sealed, command, env });
      let output: string;
      const savedPack = existsSync(priorLog) ? read(priorLog) : null;
      if (isSuccessfulPackReceipt(savedPack, sdkArgs, 'Saved pack observation differs from this operation.')) {
        output = savedPack.stdout;
      } else {
        if (changed) throw new Error('Changed source lacks an exact prior package to requalify.');
        sealed.recheck();
        update('packing', { source_binding: qualification.source_binding });
        output = await command(process.execPath, sdkArgs, { cwd: packRoot, env, log: priorLog });
        sealed.recheck();
      }
      const metadata = parsePackOutput(output);
      packedMetadata = metadata;
      tarball = selectedTarball(metadata, folder, value.version);
      if (existsSync(priorLog))
        await verifyPackedSources(root, metadata, tarball, undefined, expectedManifest, packRoot);
      const current = await qualify(qualifyInput);
      assertQualifiedSourceBinding(current);
      if (current.source_binding !== qualification.source_binding)
        throw new Error('Source changed during npm prepack.');
      sealed.recheck();
      const selected = readSelectedArchiveDigest(metadata, folder, value.version);
      tarball = selected.path;
      update('packed', { pack_metadata: metadata, tarball_sha256: selected.sha256 });
    }
    const releaseMetadata = requirePresentValue(packedMetadata, 'Qualified release package image is unavailable.');
    const releaseTarball = requirePresentValue(tarball, 'Qualified release package image is unavailable.');
    if (packedDistribution(releaseMetadata) !== 'npm')
      throw new Error('Packed distribution differs from the explicit request.');
    npmArchiveFiles(releaseMetadata);
    await verifyPackedSources(root, releaseMetadata, releaseTarball, undefined, expectedManifest, packRoot);
    sealed.recheck();
    verifyRetainedSdkPackage(sealed, packRoot, path.join(root, 'packages/agent/node_modules'));
    update('qualified', { source_binding: qualification.source_binding, error: undefined });
    update('awaiting_assurance');
    return state;
  } catch (error) {
    if (error instanceof SealedSdkCustodyError) throw error;
    const message = errorMessage(error);
    update(message.startsWith('awaiting_assurance:') ? 'awaiting_assurance' : 'failed', {
      error: message,
    });
    throw error;
  }
}

/** @param {ReleaseExecutionInput} input */
export async function executeRelease({
  root = repositoryRoot,
  operation,
  qualify,
  ci,
  packOnly = false,
  distribution,
  command = runCommand,
  npmCli,
  env = process.env,
}: ReleaseExecutionInput): Promise<ReleaseJournalState> {
  if (!idPattern.test(operation)) throw new Error('Release operation ID invalid.');
  assertReleaseRetargetSettled(root, operation);
  if (distribution !== undefined && !['npm', 'native'].includes(distribution))
    throw new Error('Release distribution invalid.');
  if (packOnly && distribution !== 'npm')
    throw Error('Native formation belongs to the CI producer; import its exact candidate through supported staging.');
  const folder = directory(root, `.tmp/releases/${operation}`);
  const stateFile = journalFile(root, operation);
  let state = releaseState(stateFile);
  const pending = releaseState(path.join(root, '.agent/work/agent-local-release/pending.json'));
  if (packOnly && distribution === 'npm') {
    const sealed = openSealedSdkPack(root, operation, folder);
    if (sealed) {
      return withWorkspaceDatabaseCloseAsync(
        sealed,
        () => executeSealedPackRelease({ root, operation, qualify, ci, command, env, sealed }),
        (source) => source.release(),
        'SDK packaging and Source cleanup failed.',
      );
    }
  }
  const { value } = manifest(root);
  if (pending.operation_id !== operation || state.operation_id !== operation || state.version !== value.version)
    throw new Error('Release candidate is not current.');
  let packedMetadata = state.pack_metadata ? parseReleasePackMetadata(state.pack_metadata) : null;
  if (!packOnly) {
    if (distribution === 'npm' || (packedMetadata && packedDistribution(packedMetadata) !== 'native'))
      throw new Error('SDK archives are library-only; public agent installation requires a qualified native asset.');
    if (!packedMetadata) throw new Error('Candidate must be packed after tests and before independent assurance.');
  }
  if (!packOnly) {
    requireExactInstallBinding(root, operation, state);
  }
  const started = Date.now();
  /** @param {ReleaseJournalState['status']} status @param {Record<string,unknown>} [extra] */
  const update = (status: ReleaseJournalState['status'], extra: Record<string, unknown> = {}): void => {
    const currentState = { ...state };
    delete currentState.launch_source_status;
    state = { ...currentState, ...extra, status, elapsed_ms: Date.now() - started };
    save(stateFile, state);
  };
  try {
    const qualification = await qualify({ root, operation, version: value.version, ci });
    // Qualification is issued by the fixed repository-owned assurance adapter, never a caller boolean.
    assertQualifiedSourceBinding(qualification);
    const changed = typeof state.source_binding === 'string' && state.source_binding !== qualification.source_binding;
    if (changed && (!packOnly || state.install_started))
      throw new Error('Release source changed; explicit pre-install requalification required.');
    const expectedManifest = distribution === 'npm' ? await Promise.resolve(sdkManifest(root)) : undefined;
    const sdkArgs = [
      path.join(root, 'packages/agent/tooling/pack-sdk.ts'),
      '--pack',
      '--root',
      path.join(root, 'packages/agent'),
      '--destination',
      folder,
    ];
    let tarball: string | undefined;
    if (packedMetadata) {
      const selected = readSelectedArchiveDigest(packedMetadata, folder, value.version);
      tarball = selected.path;
      const archiveDigest = requireString(state.tarball_sha256, 'Pending tarball digest is missing.');
      if (selected.sha256 !== archiveDigest) throw new Error('Pending tarball changed.');
      if (changed) await verifyPackedSources(root, packedMetadata, tarball, undefined, expectedManifest);
    } else {
      if (!packOnly) throw new Error('Candidate must be packed after tests and before independent assurance.');
      let packArgs: string[];
      if (distribution === 'npm') packArgs = sdkArgs;
      else {
        packArgs = [
          requireString(npmCli, 'Native npm pack command is unavailable.'),
          'pack',
          '--json',
          '--pack-destination',
          folder,
        ];
      }
      const priorLog = path.join(folder, 'pack.json');
      let output: string;
      const savedPack = existsSync(priorLog) ? read(priorLog) : null;
      if (isSuccessfulPackReceipt(savedPack, packArgs, 'Saved pack observation differs from this operation.')) {
        output = savedPack.stdout;
      } else {
        if (changed) throw new Error('Changed source lacks an exact prior package to requalify.');
        update('packing', { source_binding: qualification.source_binding });
        output = await command(process.execPath, packArgs, {
          cwd: path.join(root, 'packages/agent'),
          env,
          log: priorLog,
        });
      }
      const metadata = parsePackOutput(output);
      packedMetadata = metadata;
      tarball = selectedTarball(metadata, folder, value.version);
      if (existsSync(priorLog)) await verifyPackedSources(root, metadata, tarball, undefined, expectedManifest);
      const current = await qualify({ root, operation, version: value.version, ci });
      assertQualifiedSourceBinding(current);
      if (current.source_binding !== qualification.source_binding)
        throw new Error('Source changed during npm prepack.');
      const selected = readSelectedArchiveDigest(metadata, folder, value.version);
      tarball = selected.path;
      update('packed', { pack_metadata: metadata, tarball_sha256: selected.sha256 });
    }
    update('qualified', { source_binding: qualification.source_binding, error: undefined });
    const releaseMetadata = requirePresentValue(packedMetadata, 'Qualified release package image is unavailable.');
    const releaseTarball = requirePresentValue(tarball, 'Qualified release package image is unavailable.');
    const actualDistribution = await Promise.resolve(packedDistribution(releaseMetadata));
    if (distribution !== undefined && actualDistribution !== distribution)
      throw new Error('Packed distribution differs from the explicit request.');
    const nativeChannel = actualDistribution === 'native';
    if (!nativeChannel) npmArchiveFiles(releaseMetadata);
    const installedManifestBytes =
      expectedManifest ??
      (actualDistribution === 'npm' && releaseMetadata[0].files.some((file) => file.path === 'tooling/pack-sdk.ts')
        ? await Promise.resolve(sdkManifest(root))
        : undefined);
    if (installedManifestBytes)
      await verifyPackedSources(root, releaseMetadata, releaseTarball, undefined, installedManifestBytes);
    if (packOnly) {
      update('awaiting_assurance');
      return state;
    }
    if (nativeChannel) {
      const locations = await installNativeRelease({
        root,
        state,
        value,
        metadata: releaseMetadata,
        tarball: releaseTarball,
        npmCli,
        env,
        command,
        folder,
        update,
      });
      update('successful', { ...locations, completed_at: new Date().toISOString() });
      save(path.join(root, '.agent/work/agent-local-release/successful.json'), state);
      return state;
    }
    throw new Error('SDK archives are library-only; public agent installation requires a qualified native asset.');
  } catch (error) {
    const message = errorMessage(error);
    update(message.startsWith('awaiting_assurance:') ? 'awaiting_assurance' : 'failed', {
      error: message,
    });
    throw error;
  }
}
/** Journal the already verified SDK member before native retarget can consume it. */
async function verifyTerminalSdkIntake(
  input: Parameters<typeof recordCISdkBeforeimage>[0],
  current: ReleaseJournalState,
  custody: ServiceOperationCustody,
): Promise<void> {
  const { root, operation, version, sourceBinding, sdk, pair, expectedPending, runId, runAttempt } = input;
  const basis = current.install_basis;
  if (!basis || basis.mode !== 'publication' || basis.operation_id !== operation)
    throw new Error('Terminal SDK requires a publication basis; preserve UNKNOWN.');
  const base = `.agent/work/agent-local-release/${operation}/publication-qualification`;
  const candidates = readdirSync(releasePath(root, base)).filter((entry) => /^[1-9][0-9]*-[1-9][0-9]*$/.test(entry));
  const matches = candidates.filter(
    (entry) => sha(readReleaseBytes(root, `${base}/${entry}/intent.json`)) === basis.intent_sha256,
  );
  if (matches.length !== 1) throw new Error('Terminal SDK intent is unavailable or ambiguous; preserve UNKNOWN.');
  const selected = `${base}/${matches[0]}`;
  const intentBytes = readReleaseBytes(root, `${selected}/intent.json`);
  const intent: unknown = parseJson(intentBytes.toString('utf8'));
  if (
    !isRecord(intent) ||
    intent.schema !== 'VidaPublicationQualificationIntent/v1' ||
    !isRecord(intent.binding) ||
    typeof intent.digest !== 'string' ||
    !intentBytes.equals(Buffer.from(releaseJSON(intent)))
  )
    throw new Error('Terminal SDK intent differs; preserve UNKNOWN.');
  const { digest, ...intentBody } = intent;
  const selection = readNativePairSelection(root, operation);
  const historicalBytes = readReleaseBytes(root, `${selected}/before-journal.json`);
  const historical = decodeReleaseStateBytes(historicalBytes);
  const binding = intent.binding;
  const sdkReceipt: unknown = parseJson(sdk.receipt_bytes.toString('utf8'));
  const archiveHash = sha(sdk.archive_bytes);
  if (
    digest !== sha(releaseJSON(intentBody)) ||
    !selection ||
    binding.operation_id !== operation ||
    binding.version !== version ||
    binding.source_binding !== sourceBinding ||
    binding.source_commit !== selection.selection.commit ||
    binding.selection_sha256 !==
      sha(readReleaseBytes(root, `.agent/work/agent-local-release/${operation}/native-pair.json`)) ||
    intent.initial_journal_sha256 !== sha(historicalBytes) ||
    intent.pending_sha256 !== sha(expectedPending) ||
    historical.operation_id !== operation ||
    historical.version !== version ||
    historical.status !== 'awaiting_assurance' ||
    historical.install_basis !== undefined ||
    historical.install_started ||
    historical.source_binding !== sourceBinding ||
    !Buffer.from(releaseJSON({ ...historical, install_basis: basis })).equals(Buffer.from(releaseJSON(current))) ||
    !readReleaseBytes(root, `${selected}/sdk-receipt.json`).equals(sdk.receipt_bytes) ||
    !readReleaseBytes(root, `${selected}/sdk.tgz`, 240 * 1024 * 1024).equals(sdk.archive_bytes) ||
    !isRecord(sdkReceipt) ||
    sdkReceipt.operation_id !== operation ||
    sdkReceipt.version !== version ||
    sdkReceipt.source_commit !== selection.selection.commit ||
    sdkReceipt.source_binding !== sourceBinding ||
    sdkReceipt.run_id !== runId ||
    sdkReceipt.run_attempt !== runAttempt ||
    sdkReceipt.request_id !== selection.linux.request_id ||
    sdkReceipt.archive_sha256 !== archiveHash ||
    sdkReceipt.archive_size !== sdk.archive_bytes.length ||
    historical.tarball_sha256 !== archiveHash ||
    !Array.isArray(binding.producers) ||
    pair.length !== 2 ||
    binding.producers.length !== 2 ||
    !pair.every((item, index) => {
      const producer = binding.producers as unknown[];
      const row = producer[index];
      const providerBytes = readReleaseBytes(root, `${selected}/${index === 0 ? 'linux' : 'windows'}/provider.json`);
      const provider: unknown = parseJson(providerBytes.toString('utf8'));
      return (
        isRecord(row) &&
        row.request_id === item.request_id &&
        row.transport_sha256 === item.transport_sha256 &&
        row.provider_sha256 === sha(providerBytes) &&
        isRecord(provider) &&
        isRecord(provider.artifact) &&
        String(provider.artifact.id) === item.artifact_id &&
        provider.artifact.digest === `sha256:${item.transport_sha256}` &&
        item.request_id === (index === 0 ? selection.linux.request_id : selection.windows.request_id)
      );
    })
  )
    throw new Error('Terminal SDK qualification beforeimage differs; preserve UNKNOWN.');
  if (
    !custody ||
    custody.owner_kind !== 'release-pack-worker' ||
    custody.phase !== 'terminal' ||
    custody.owner_token !== null ||
    custody.launch_pid !== null ||
    custody.operation_id !== operation
  )
    throw new Error('Terminal SDK pack custody is unavailable; preserve UNKNOWN.');
  const { bytes: archiveBytes } = readSelectedTarball(
    parseReleasePackMetadata(historical.pack_metadata),
    path.join(root, '.tmp/releases', operation),
    version,
    { root, limit: ciArchiveLimit },
  );
  if (!archiveBytes.equals(sdk.archive_bytes)) throw new Error('Terminal SDK archive differs; preserve UNKNOWN.');
  if (releaseEvidenceDigest(historical, archiveHash) !== custody.evidence_digest)
    throw new Error('Terminal SDK pack custody differs; preserve UNKNOWN.');
  if (
    !readReleaseBytes(root, `${selected}/before-journal.json`).equals(historicalBytes) ||
    !readReleaseBytes(root, `${selected}/intent.json`).equals(intentBytes) ||
    !readReleaseBytes(root, `${selected}/sdk-receipt.json`).equals(sdk.receipt_bytes) ||
    !readReleaseBytes(root, `${selected}/sdk.tgz`, 240 * 1024 * 1024).equals(sdk.archive_bytes) ||
    !pair.every((_, index) => {
      const row = (binding.producers as unknown[])[index];
      return (
        isRecord(row) &&
        row.provider_sha256 ===
          sha(readReleaseBytes(root, `${selected}/${index === 0 ? 'linux' : 'windows'}/provider.json`))
      );
    })
  )
    throw new Error('Terminal SDK proof changed; preserve UNKNOWN.');
}

export async function recordCISdkBeforeimage(input: {
  root: string;
  operation: string;
  version: string;
  sourceBinding: string;
  runId: string;
  runAttempt: number;
  sdk: ObservedCISdkPack;
  pair: ReadonlyArray<{ request_id: string; artifact_id: string; transport_sha256: string }>;
  expectedJournal: Buffer;
  expectedPending: Buffer;
  recheck: () => void;
}): Promise<void> {
  const {
    root,
    operation,
    version,
    sourceBinding,
    runId,
    runAttempt,
    sdk,
    pair,
    expectedJournal,
    expectedPending,
    recheck,
  } = input;
  await withReleaseRepairLocks(root, operation, async () => {
    recheck();
    const base = `.agent/work/agent-local-release/${operation}`;
    const journal = base + '/release.json';
    const pending = '.agent/work/agent-local-release/pending.json';
    const receipt = base + '/ci-sdk-intake.json';
    const currentBytes = readReleaseBytes(root, journal);
    const current = decodeReleaseStateBytes(currentBytes);
    const pendingBytes = readReleaseBytes(root, pending);
    if (
      !currentBytes.equals(expectedJournal) ||
      !pendingBytes.equals(expectedPending) ||
      current.operation_id !== operation ||
      current.version !== version ||
      current.status !== 'awaiting_assurance' ||
      current.install_started
    )
      throw new Error('CI SDK intake state changed; preserve UNKNOWN.');
    const receiptPath = releasePath(root, receipt, true);
    const existing = existsSync(receiptPath);
    const terminalCandidate =
      !existing && (current.pack_metadata !== undefined || current.tarball_sha256 !== undefined);
    const initialized = terminalCandidate ? initializedReleaseCustody(root) : null;
    if (terminalCandidate && !initialized) throw new Error('Terminal SDK custody is unavailable; preserve UNKNOWN.');
    const database = initialized?.api.openServiceOperationDatabase(
      root,
      initialized.relative,
      initialized.workspace_id,
    );
    try {
      if (terminalCandidate && initialized && database) {
        const custody = initialized.api.readServiceOperationCustodyForOperation(
          database,
          initialized.workspace_id,
          operation,
        );
        await verifyTerminalSdkIntake(input, current, custody);
        const after = initialized.api.readServiceOperationCustodyForOperation(
          database,
          initialized.workspace_id,
          operation,
        );
        recheck();
        if (
          releaseJSON(custody) !== releaseJSON(after) ||
          !readReleaseBytes(root, journal).equals(currentBytes) ||
          !readReleaseBytes(root, pending).equals(pendingBytes)
        )
          throw new Error('Terminal SDK custody changed; preserve UNKNOWN.');
      }
      const currentHash = sha(currentBytes);
      const archiveHash = sha(sdk.archive_bytes);
      const preserveMetadata =
        terminalCandidate ||
        (existing &&
          current.pack_metadata !== undefined &&
          current.tarball_sha256 === archiveHash &&
          packedDistribution(current.pack_metadata) === 'npm');
      const metadata = parseReleasePackMetadata(preserveMetadata ? current.pack_metadata : sdk.pack_metadata);
      if (packedDistribution(metadata) !== 'npm') throw new Error('CI SDK beforeimage has the wrong distribution.');
      const next = { ...current, source_binding: sourceBinding, pack_metadata: metadata, tarball_sha256: archiveHash };
      const nextHash = sha(Buffer.from(releaseJSON(next)));
      const evidence = {
        schema: 'VidaCISdkIntake/v1',
        operation_id: operation,
        version,
        source_binding: sourceBinding,
        run_id: runId,
        run_attempt: runAttempt,
        sdk_receipt_sha256: sha(sdk.receipt_bytes),
        archive_sha256: archiveHash,
        pair,
        pending_sha256: sha(pendingBytes),
        packed_journal_sha256: nextHash,
      };
      const archiveFolder = '.tmp/releases/' + operation;
      directory(root, archiveFolder);
      const relativeArchive = archiveFolder + '/' + metadata[0]!.filename;
      const filename = releasePath(root, relativeArchive, true);
      if (existing) {
        const receiptBytes = readReleaseBytes(root, receipt);
        const recorded = parseJson(receiptBytes.toString('utf8'));
        if (
          !isRecord(recorded) ||
          typeof recorded.before_journal_sha256 !== 'string' ||
          !receiptBytes.equals(
            Buffer.from(
              releaseJSON({
                ...evidence,
                before_journal_sha256: recorded.before_journal_sha256,
              }),
            ),
          ) ||
          (currentHash !== nextHash && currentHash !== recorded.before_journal_sha256)
        )
          throw new Error('CI SDK intake receipt or beforeimage differs; preserve UNKNOWN.');
      } else {
        if (
          !terminalCandidate &&
          (current.pack_metadata !== undefined || current.tarball_sha256 !== undefined || existsSync(filename))
        )
          throw new Error('CI SDK intake found foreign pack evidence; preserve UNKNOWN.');
        save(receiptPath, { ...evidence, before_journal_sha256: currentHash });
      }
      if (currentHash === nextHash && !existsSync(filename))
        throw new Error('CI SDK journal has no retained archive; preserve UNKNOWN.');
      if (!existsSync(filename)) {
        const fd = openSync(filename, 'wx', 0o600);
        try {
          writeFileSync(fd, sdk.archive_bytes);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      }
      const retained = readSelectedTarball(metadata, path.join(root, archiveFolder), version, {
        root,
        limit: ciArchiveLimit,
      });
      if (retained.path !== filename || !retained.bytes.equals(sdk.archive_bytes))
        throw new Error('Retained CI SDK archive differs; preserve UNKNOWN.');
      recheck();
      if (
        !readReleaseBytes(root, journal).equals(currentBytes) ||
        !readReleaseBytes(root, pending).equals(pendingBytes)
      )
        throw new Error('CI SDK intake lost its journal comparison; preserve UNKNOWN.');
      if (currentHash !== nextHash) save(releasePath(root, journal), next);
      if (sha(readReleaseBytes(root, journal)) !== nextHash)
        throw new Error('CI SDK packed journal readback differs; preserve UNKNOWN.');
    } finally {
      if (initialized && database) initialized.api.closeServiceOperationDatabase(database);
    }
  });
}

/** @param {string[]} args */
async function qualifyPublishedPairCommand(args: string[], issueRoot: string) {
  const [, operation, runId, attempt] = args;
  if (
    !operation ||
    !idPattern.test(operation) ||
    !runId ||
    !/^[1-9][0-9]*$/.test(runId) ||
    !attempt ||
    !/^[1-9][0-9]*$/.test(attempt) ||
    !Number.isSafeInteger(Number(attempt))
  )
    throw Error('Publication qualification arguments are invalid.');
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? '';
  const { qualifyApprovedGitHubPublication } = await import('./release-assurance.ts');
  return qualifyApprovedGitHubPublication({
    root: issueRoot,
    operation,
    run_id: runId,
    run_attempt: Number(attempt),
    token,
  });
}
function isIssueNativePairCommand(args: string[]): args is [string, string, string] {
  return args.length === 3 && args[0] === '--issue-native-pair' && Boolean(args[1]) && Boolean(args[2]);
}
export async function main(args: string[], issueRoot = path.resolve(repositoryRoot)) {
  const usageMessage =
    'Usage: release:local -- --prepare [--minor | --major | --version X.Y.Z] | ' +
    '--prepare-after-disposition --proposal REL [--minor | --major | --version X.Y.Z] | ' +
    '--prepare-after-publication OP BASE_COMMIT | ' +
    '--prepare-independent-successor ID [VERSIONED_COMMIT] | ' +
    '--inspect-native-pair-retirement ID RULESET_ID | ' +
    '--prepare-retired-native-pair ID VERSIONED_COMMIT RULESET_ID | ' +
    '--prepare-system-update | --pack ID | --pack-npm ID | --operation ID | --status ID | --issue-native-pair ID COMMIT | ' +
    '--stage-observe-native-pair OP SOURCE RUN ATTEMPT LREQ LART LZIP WREQ WART WZIP ACTOR | ' +
    '--qualify-published-pair OP RUN ATTEMPT';
  if (args.length === 4 && args[0] === '--qualify-published-pair') {
    return qualifyPublishedPairCommand(args, issueRoot);
  }
  if (isIssueNativePairCommand(args)) {
    const { issueApprovedNativePair, nativeCIDispatchAdmission } = await import('./release-ci-evidence.ts');
    const pair = await issueApprovedNativePair({ root: issueRoot, operation: args[1], commit: args[2] });
    const request = json(pair.windows);
    const request_linux = json(pair.linux);
    return {
      ...pair,
      publication_inputs: { source_commit: args[2], request, request_linux, publish: true },
      publication_admission: nativeCIDispatchAdmission('publish', args[2], request, request_linux),
    };
  }
  if (args.length === 12 && args[0] === '--stage-observe-native-pair') {
    const [
      ,
      operation,
      sourceCommit,
      runId,
      attempt,
      linuxRequest,
      linuxArtifact,
      linuxTransport,
      windowsRequest,
      windowsArtifact,
      windowsTransport,
      actor,
    ] = args;
    if (
      !operation ||
      !idPattern.test(operation) ||
      !sourceCommit ||
      !runId ||
      !attempt ||
      !linuxRequest ||
      !linuxArtifact ||
      !linuxTransport ||
      !windowsRequest ||
      !windowsArtifact ||
      !windowsTransport ||
      !actor ||
      !/^[1-9]\d*$/.test(attempt) ||
      !Number.isSafeInteger(Number(attempt))
    )
      throw Error('Native pair staging arguments are invalid.');
    const state = releaseState(journalFile(issueRoot, operation));
    const { stageApprovedGitHubFormationPair } = await import('./release-assurance.ts');
    return stageApprovedGitHubFormationPair({
      root: issueRoot,
      operation,
      version: state.version,
      source_commit: sourceCommit,
      run_id: runId,
      run_attempt: Number(attempt),
      linux: {
        request_id: linuxRequest,
        artifact_id: linuxArtifact,
        transport_path: linuxTransport,
      },
      windows: {
        request_id: windowsRequest,
        artifact_id: windowsArtifact,
        transport_path: windowsTransport,
      },
      actor,
      ...(process.env.GITHUB_TOKEN ? { token: process.env.GITHUB_TOKEN } : {}),
    });
  }
  if (args.length === 4 && args[0] === '--stage-native-retarget' && args[2] === '--candidate') {
    const stageOperation = requireString(args[1], usageMessage);
    const candidateFile = requireString(args[3], usageMessage);
    const { stageNativeRetargetCandidate } = await import('../../packages/agent/bin/repair-release-retarget.ts');
    return stageNativeRetargetCandidate({
      root: repositoryRoot,
      operation: stageOperation,
      candidateFile,
    });
  }
  if (args.length === 11 && args[0] === '--observe-native-pair') {
    const [
      ,
      operation,
      sourceCommit,
      runId,
      attempt,
      linuxRequest,
      linuxArtifact,
      linuxTransport,
      windowsRequest,
      windowsArtifact,
      windowsTransport,
    ] = args;
    if (
      !operation ||
      !idPattern.test(operation) ||
      !sourceCommit ||
      !runId ||
      !attempt ||
      !linuxRequest ||
      !linuxArtifact ||
      !linuxTransport ||
      !windowsRequest ||
      !windowsArtifact ||
      !windowsTransport ||
      !/^[1-9]\d*$/.test(attempt) ||
      !Number.isSafeInteger(Number(attempt))
    )
      throw Error('Native pair observation arguments are invalid.');
    const state = releaseState(journalFile(issueRoot, operation));
    const { verifyApprovedGitHubFormationPair } = await import('./release-assurance.ts');
    return verifyApprovedGitHubFormationPair({
      root: issueRoot,
      operation,
      version: state.version,
      source_commit: sourceCommit,
      run_id: runId,
      run_attempt: Number(attempt),
      linux: {
        request_id: linuxRequest,
        artifact_id: linuxArtifact,
        transport_path: linuxTransport,
      },
      windows: {
        request_id: windowsRequest,
        artifact_id: windowsArtifact,
        transport_path: windowsTransport,
      },
      ...(process.env.GITHUB_TOKEN ? { token: process.env.GITHUB_TOKEN } : {}),
    });
  }
  if (args.length === 3 && args[0] === '--prepare-after-publication' && args[1] && args[2])
    return await prepareReleaseAfterPublication(issueRoot, args[1], args[2]);
  if (args[0] === '--inspect-native-pair-retirement' || args[0] === '--prepare-retired-native-pair') {
    const prepare = args[0] === '--prepare-retired-native-pair';
    const operation = args[1];
    const ruleset = args[prepare ? 3 : 2];
    if (args.length !== (prepare ? 4 : 3) || !operation || !ruleset || (prepare && !args[2]))
      throw new Error(usageMessage);
    const rulesetId = Number(ruleset);
    if (!/^[1-9]\d*$/.test(ruleset) || !Number.isSafeInteger(rulesetId))
      throw new Error('Native pair retirement ruleset id is invalid.');
    return nativePairRetirement(issueRoot, operation, rulesetId, prepare ? args[2] : undefined);
  }
  if (args[0] === '--prepare-after-disposition') {
    const parsed = parseDispositionPreparationArgs(args.slice(1));
    const proposal = readDispositionProposal(repositoryRoot, parsed.proposalPath);
    return prepareReleaseAfterDisposition(repositoryRoot, parsed.selection, proposal);
  }
  if (args.length === 2 && args[0] === '--prepare-independent-successor' && args[1])
    return prepareIndependentSuccessor(repositoryRoot, args[1]);
  if (args.length === 3 && args[0] === '--prepare-independent-successor' && args[1] && args[2])
    return prepareCommittedSourceSuccessor(issueRoot, args[1], args[2]);
  if (args[0] === '--prepare') return prepareRelease(repositoryRoot, parseVersionSelection(args.slice(1)));
  if (args.length === 1 && args[0] === '--prepare-system-update') return prepareSystemUpdate();
  const commandName = requireString(args[0], usageMessage);
  const operationArgument = requireString(args[1], usageMessage);
  if (
    args.length !== 2 ||
    ![
      '--operation',
      '--pack',
      '--pack-npm',
      '--status',
      '--worker',
      '--pack-worker',
      '--pack-npm-worker',
      '--initialized-worker',
      '--initialized-pack-worker',
      '--initialized-pack-npm-worker',
    ].includes(commandName) ||
    !idPattern.test(operationArgument)
  )
    throw new Error(usageMessage);
  const operation = operationArgument;
  if (commandName === '--status') {
    const status = requireJsonRecord(
      read(journalFile(issueRoot, operation)),
      'Release journal status must be an object.',
    );
    return {
      ...status,
      custody_prerequisite: releaseCustodyStatus(issueRoot),
    };
  }
  const folder = directory(repositoryRoot, `.tmp/releases/${operation}`);
  if (
    [
      '--worker',
      '--pack-worker',
      '--pack-npm-worker',
      '--initialized-worker',
      '--initialized-pack-worker',
      '--initialized-pack-npm-worker',
    ].includes(commandName)
  )
    return runReleaseWorkerEntry(operation, commandName);
  return reserveOrRunReleaseEntry(args, operation, folder);
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2))
    .then((value) => process.stdout.write(json(value)))
    .catch((error) => {
      process.stderr.write(errorMessage(error) + '\n');
      process.exitCode = 1;
    });
}
