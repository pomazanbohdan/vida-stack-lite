import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliWorkspaceDatabase,
} from './workspace-database-cli.ts';
import path from 'node:path';
import { dlopen, ptr } from 'bun:ffi';
import { isDeepStrictEqual } from 'node:util';
import { canonicalJsonDigest, optionalCanonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { loadRuntimeConfig, runtimePackageAccess, runtimePackageCodePaths } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';

import { sessionHandoffDatabasePath } from '../src/config/project-paths.ts';
import { parseSessionBridgeObservation } from '../src/orchestration/mastra-session-bridge-contract.ts';
import {
  snapshotDeclaredSources,
  snapshotRuntimeManifestSources,
  snapshotRuntimePackageSources,
} from '../src/orchestration/scoped-source-snapshot.ts';
import { compareScopedSourceSnapshots } from '../src/orchestration/scoped-source-snapshot-comparison.ts';
import { readLocalSourceWriteAuthorization } from '../src/orchestration/local-source-authorization.ts';
import { acceptedSourceAuthorizationRevision } from '../src/orchestration/admitted-development-packet.ts';
import {
  validateCompletedSourceReportRecoveryRequest,
  validateCompletedSourceReportRecoveryVerifiedCurrent,
} from '../src/orchestration/completed-source-report-recovery.ts';
import { currentNativeSelfAttestation } from './runtime-config-rebind.ts';
import { releaseState, releaseJournalFile, readUniquePublicationQualification } from './local-release-artifacts.ts';
import { readReleaseBytes, releasePath } from '../src/config/local-release-artifacts-boundary.ts';
import { isBooleanValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { sha256Hex as sha256, SHA256_HEX as hashPattern, sha256Hex } from '../src/contracts/check-primitives.ts';

type RecoveryRequest =
  import('../src/orchestration/completed-source-report-recovery.ts').CompletedSourceReportRecoveryRequest;

type QualifiedRuntimeCodeRequest =
  import('../src/orchestration/qualified-runtime-code-continuation.ts').QualifiedRuntimeCodeContinuationRequest;

type NativeEndpointRequest = RecoveryRequest | QualifiedRuntimeCodeRequest;

type RecoveryState =
  import('../src/orchestration/completed-source-report-recovery.ts').CompletedSourceReportRecoveryState;

type VerifiedCurrent =
  import('../src/orchestration/completed-source-report-recovery.ts').CompletedSourceReportRecoveryVerifiedCurrent;

type SafeRepositoryAccess = import('../src/config/safe-repository-access.ts').SafeRepositoryAccess;

type Store = import('../src/host-state.ts').HostStateStore;

type MastraSessionLedgerState = import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerState;

type MastraLedgerItem = import('../src/orchestration/persistent-session-handoff.ts').MastraLedgerItem;

type SessionBridgeObservation =
  import('../src/orchestration/mastra-session-bridge-contract.ts').SessionBridgeObservation;

type AgentRuntimeConfig = import('../src/config/runtime-config.ts').AgentRuntimeConfig;

type RecoveryArgs = {
  readonly mode: 'inspect' | 'plan' | 'apply';
  readonly root: string;
  readonly requestPath: string;
};

type ControllerReceipt = Record<string, RecoveryJsonValue> & {
  readonly schema: 'ObservedControllerCommand/v1';
  readonly source: string;
  readonly thread_id: string;
  readonly turn_id: string;
  readonly caller_observation_ref: string;
  readonly report_tool_ref: string;
  readonly attribution: string;
  readonly command_observation: Record<string, RecoveryJsonValue> & {
    readonly id: string;
    readonly command: string;
    readonly cwd: string;
    readonly status: 'completed';
    readonly exitCode: 0;
  };
};

type NativeManifest = Record<string, RecoveryJsonValue> & {
  readonly schema: 'VidaStandaloneBuild/v1';
  readonly inputs: readonly RecoveryJsonValue[];
  readonly asset: Record<string, RecoveryJsonValue> & {
    readonly file: string;
    readonly sha256: string;
    readonly bytes: number;
  };
  readonly version: string;
  readonly pin: string;
  readonly payloadId: string;
};

type NativeInstall = Record<string, RecoveryJsonValue> & {
  readonly schema: 'VidaNativeInstallationResult/v1';
  readonly action: 'install' | 'update';
  readonly runtime_accepted: false;
  readonly cleanup_complete: true;
  readonly version: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly path: string;
};

type NativeUpdate = Record<string, unknown> & {
  readonly status: string;
  readonly operation_id: string;
  readonly entry: string;
  readonly version: string;
  readonly run_id: string;
  readonly artifact_id: string;
  readonly runtime_accepted: false;
  readonly developer_unblocked: false;
  readonly installation_observation: unknown;
};

const requireRecovery: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw Error(`completed Source report recovery: ${message}`);
};

// All call sites pass recoveryJsonValue-canonicalized JSON (readStrictJson) or JSON-derived release-state objects.
function requireRecord(value: unknown, label: string): asserts value is Record<string, RecoveryJsonValue> {
  requireRecovery(isPlainRecord(value) && !Array.isArray(value), `${label} must be an object`);
}

function requiredRecoveryString(value: unknown, label: string): string {
  requireRecovery(isStringValue(value), label);

  return value;
}

function requireArray(value: unknown, label: string): unknown[] {
  requireRecovery(Array.isArray(value), `${label} must be an array`);
  const entries: unknown[] = value;

  return entries;
}

const same = (left: unknown, right: unknown): boolean => canonicalJsonDigest(left) === canonicalJsonDigest(right);

function addRecoveryArgument(values: Record<string, string>, flag: string | undefined, value: string | undefined) {
  requireRecovery(isStringValue(flag) && flag.startsWith('--'), 'argument flag invalid');
  requireRecovery(isStringValue(value) && value.length > 0, 'argument value missing');
  requireRecovery(!Object.hasOwn(values, flag), 'argument is duplicated');
  values[flag] = value;
}

function recoveryArgsFromValues(values: Record<string, string>): RecoveryArgs {
  const mode = values['--mode'];
  const root = values['--project-root'];
  const requestPath = values['--request'];
  requireRecovery(mode === 'inspect' || mode === 'plan' || mode === 'apply', 'mode invalid');
  requireRecovery(isStringValue(root) && path.isAbsolute(root), 'project root must be absolute');
  requireRecovery(path.resolve(root) === root, 'project root must be canonical');
  requireRecovery(isStringValue(requestPath), 'request path is missing');

  return { mode, root, requestPath };
}

function parseArgs(args: string[]): RecoveryArgs {
  requireRecovery(args.length === 6, 'mode, project root and request are required');
  const values: Record<string, string> = {};

  for (let index = 0; index < args.length; index += 2) {
    addRecoveryArgument(values, args[index], args[index + 1]);
  }

  requireRecovery(
    Object.keys(values).sort().join(',') === '--mode,--project-root,--request',
    'unexpected argument set',
  );

  return recoveryArgsFromValues(values);
}

type RecoveryJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly RecoveryJsonValue[]
  | { readonly [key: string]: RecoveryJsonValue };

function recoveryJsonValue(value: unknown): RecoveryJsonValue {
  if (Array.isArray(value)) return value.map((item) => recoveryJsonValue(item));

  if (value === null || isStringValue(value) || isNumberValue(value) || isBooleanValue(value)) return value;

  if (isObjectValue(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, item]): [string, RecoveryJsonValue] => [key, recoveryJsonValue(item)]),
    );

  throw new Error('completed Source report recovery JSON value is invalid');
}

function parseRecoveryJson(bytes: Buffer, label: string): RecoveryJsonValue {
  try {
    return recoveryJsonValue(JSON.parse(bytes.toString('utf8')));
  } catch {
    throw Error(`completed Source report recovery: ${label} JSON invalid`);
  }
}

function readStrictJson(
  access: SafeRepositoryAccess,
  reference: string,
  label: string,
  limit: number = 1024 * 1024,
  kind: 'object' | 'array' = 'object',
) {
  requireRecovery(isStringValue(reference), `${label} reference must be text`);
  requireRecovery(reference.length > 0 && reference.length <= 2048, `${label} reference length invalid`);
  const bytes = access.readBytes(reference, label);
  requireRecovery(bytes.length > 0, `${label} is empty`);
  requireRecovery(bytes.length <= limit, `${label} exceeds its byte bound`);
  const value = parseRecoveryJson(bytes, label);

  if (kind === 'array') requireRecovery(Array.isArray(value), `${label} must be an array`);
  else requireRecovery(isPlainRecord(value) && !Array.isArray(value), `${label} must be an object`);

  return { bytes, value };
}

function findJournalItem(
  journal: MastraSessionLedgerState,
  actionId: string,
  issueId: string,
): MastraLedgerItem | undefined {
  const items = [...(journal.items ?? []), ...(journal.completed ?? []).flatMap((wave) => wave.items ?? [])];

  return items.find((item) => item?.request?.action_id === actionId && item.issue_id === issueId);
}

function readRecoveryState(store: Store, request: RecoveryRequest): RecoveryState {
  return store.readCompletedSourceReportRecoveryState(request.identity, request.attempt);
}

function controllerSource(source: RecoveryJsonValue | undefined) {
  requireRecovery(
    isStringValue(source) &&
      source.length > 0 &&
      source.length <= 256 &&
      source.trim() === source &&
      !/\p{Cc}/u.test(source),
    'controller provenance is invalid',
  );

  return source;
}

function readControllerCommand(root: string, access: SafeRepositoryAccess, request: RecoveryRequest) {
  const receipt = readStrictJson(
    access,
    request.terminalCommandReceiptRef,
    'successful controller command receipt',
    128 * 1024,
  ).value;

  requireRecord(receipt, 'controller receipt');
  const command = receipt.command_observation;
  requireRecord(command, 'controller command observation');
  requireRecovery(receipt.schema === 'ObservedControllerCommand/v1', 'controller command receipt schema differs');
  const source = controllerSource(receipt.source);
  requireRecovery(isStringValue(receipt.thread_id) && receipt.thread_id.length > 0, 'controller thread ID is missing');
  requireRecovery(isStringValue(receipt.turn_id) && receipt.turn_id.length > 0, 'controller turn ID is missing');
  requireRecovery(
    receipt.caller_observation_ref === request.terminalCallerObservationRef,
    'controller caller reference differs',
  );
  requireRecovery(
    isStringValue(receipt.report_tool_ref) &&
      receipt.report_tool_ref.length > 0 &&
      receipt.report_tool_ref.length <= 256,
    'controller report-tool mapping is missing',
  );
  requireRecovery(
    isStringValue(receipt.attribution) && receipt.attribution.length <= 512,
    'controller attribution is invalid',
  );
  requireRecovery(
    isStringValue(command.id) && command.id.length > 0,
    'controller command execution identity is invalid',
  );
  requireRecovery(isStringValue(command.command) && command.command.length > 0, 'controller command text is missing');
  requireRecovery(
    isStringValue(command.cwd) && path.resolve(command.cwd) === path.resolve(root),
    'writer command cwd differs',
  );
  requireRecovery(
    command.status === 'completed' && command.exitCode === 0,
    'writer command did not complete successfully',
  );

  const validatedReceipt: ControllerReceipt = {
    ...receipt,
    schema: 'ObservedControllerCommand/v1',
    source,
    thread_id: receipt.thread_id,
    turn_id: receipt.turn_id,
    caller_observation_ref: receipt.caller_observation_ref,
    report_tool_ref: receipt.report_tool_ref,
    attribution: receipt.attribution,
    command_observation: {
      ...command,
      id: command.id,
      command: command.command,
      cwd: command.cwd,
      status: 'completed',
      exitCode: 0,
    },
  };

  return { receipt: validatedReceipt, command: validatedReceipt.command_observation };
}

function validateReportedJournalBinding(
  request: RecoveryRequest,
  state: RecoveryState,
  observation: SessionBridgeObservation,
  receipt: ControllerReceipt,
) {
  const item = findJournalItem(state.journal.state, request.actionId, request.issueId),
    nextItem = findJournalItem(request.nextJournal, request.actionId, request.issueId),
    reservation = item?.host_reservation,
    work = state.host.work;

  requireRecovery(observation.status === 'reported_complete', 'original observation is not a completed report');
  requireRecovery(observation.action_id === request.actionId, 'original report action ID differs');
  requireRecovery(observation.issue_id === request.issueId, 'original report issue ID differs');
  requireRecovery(observation.host_attempt_id === request.hostAttemptId, 'original report Host attempt ID differs');
  requireRecovery(
    observation.tool_call_ref === request.reportId,
    'original report ID differs from its writer tool call',
  );
  requireRecovery(
    receipt.report_tool_ref === observation.tool_call_ref && receipt.report_tool_ref === request.reportId,
    'trusted controller report-tool mapping differs from the original report',
  );
  requireRecovery(canonicalJsonDigest(observation) === request.reportDigest, 'original report digest differs');
  requireRecovery(same(observation.changed_paths, request.reportSourcePaths), 'report Source paths differ');
  requireRecovery(
    receipt.thread_id === work?.lease?.thread_id,
    'controller thread differs from the original Work owner',
  );
  requireRecovery(observation.agent_id === receipt.thread_id, 'report owner differs from its controller thread');
  requireRecovery(work?.lease?.generation === request.leaseGeneration, 'original lease generation differs');
  requireRecovery(item, 'original issued Journal request is missing');
  requireRecovery(nextItem, 'completed Journal item is missing');
  requireRecovery(reservation, 'original Host reservation is missing');
  requireRecovery(reservation.receipt?.attempt?.attempt_id === request.hostAttemptId, 'reservation attempt differs');
  requireRecovery(nextItem.observation, 'completed Journal observation is missing');
  requireRecovery(same(nextItem.observation, observation), 'completed Journal report body differs');
  requireRecovery(same(nextItem.request, item.request), 'completed Journal request differs from the issued request');
  requireRecovery(nextItem.issue_id === item.issue_id, 'completed Journal issue ID differs from the issued request');

  return reservation;
}

function retainedSourceLineage(
  request: RecoveryRequest,
  state: RecoveryState,
  reservation: NonNullable<ReturnType<typeof findJournalItem>>['host_reservation'],
) {
  const initialReceipt = state.initialReceipt;
  requireRecovery(initialReceipt, 'original Source continuation receipt is missing');
  const reference = initialReceipt.request.sourceAuthorizationReference;
  const work = state.host.work;
  requireRecovery(work, 'current Work state is missing');
  requireRecovery(
    initialReceipt.continuation_id === request.initialContinuationId &&
      initialReceipt.request_digest === request.initialContinuationRequestDigest,
    'original continuation receipt differs',
  );
  requireRecovery(
    initialReceipt.request.nativeSessionHandle === request.nativeSessionHandle,
    'original native session handle differs',
  );
  requireRecovery(
    (state.frontierReceipt?.original_receipt_id ?? null) === request.frontierReceiptId &&
      (state.frontierReceipt?.record?.request_digest ?? null) === request.frontierRequestDigest,
    'frontier receipt lineage differs',
  );
  requireRecovery(
    reference?.path && reference.sha256 === request.originalSourceAuthorizationDigest,
    'original Source authorization reference differs',
  );
  requireRecovery(
    canonicalJsonDigest(reservation) === request.sourceReservationDigest,
    'original Source reservation digest differs',
  );

  return { initialReceipt, reference, work };
}

function validateRetainedSourcePermission(
  root: string,
  request: RecoveryRequest,
  state: RecoveryState,
  reservation: NonNullable<ReturnType<typeof findJournalItem>>['host_reservation'],
) {
  const { initialReceipt, reference, work } = retainedSourceLineage(request, state, reservation);

  const retained = readLocalSourceWriteAuthorization(root, reference.path),
    authority = retained.authorization;

  requireRecovery(
    retained.sha256 === request.originalSourceAuthorizationDigest,
    'retained Source authorization bytes differ',
  );
  requireRecovery(
    authority.action === 'source.write' &&
      authority.work_id === request.identity.work_id &&
      authority.attempt === request.attempt,
    'retained Source authorization is for another work attempt',
  );

  const authorizationRevision = acceptedSourceAuthorizationRevision(work, state.journal.state, reference, {
    receipt: initialReceipt,
    frontierCodeRebind: state.frontierReceipt,
    completedSourceReportRecovery: state.recoveryReceipt,
  });

  requireRecovery(
    authority.scope_digest === authorizationRevision &&
      work.binding.work_source_revision === request.originalSourceScopeDigest &&
      authority.native_session_handle === request.nativeSessionHandle,
    'retained Source authorization scope or owner differs',
  );
  requireRecovery(
    authority.config_digest === initialReceipt.request.configDigest &&
      authority.workflow_id === work.binding.workflow_id,
    'retained Source authorization config or workflow differs',
  );
  requireRecovery(
    same([...authority.implementation_paths].sort(), [...work.binding.implementation_paths].sort()),
    'retained Source authorization paths differ from the original Work',
  );

  return authority;
}

function readTerminalProof(root: string, access: SafeRepositoryAccess, request: RecoveryRequest, state: RecoveryState) {
  const caller = readStrictJson(
      access,
      request.terminalCallerObservationRef,
      'original caller observation',
      128 * 1024,
    ).value,
    observation = parseSessionBridgeObservation(caller),
    { receipt } = readControllerCommand(root, access, request),
    reservation = validateReportedJournalBinding(request, state, observation, receipt);

  validateRetainedSourcePermission(root, request, state, reservation);

  return {
    attempt: request.attempt,
    actionId: request.actionId,
    issueId: request.issueId,
    hostAttemptId: request.hostAttemptId,
    leaseGeneration: request.leaseGeneration,
    ownerId: observation.agent_id,
    ownerThreadId: receipt.thread_id,
    nativeSessionHandle: request.nativeSessionHandle,
    quiescent: true,
    outcome: 'reported_complete',
    callerObservationRef: request.terminalCallerObservationRef,
    commandReceiptRef: request.terminalCommandReceiptRef,
    reportId: request.reportId,
    reportDigest: request.reportDigest,
    sourceDiffDigest: request.sourceDiffDigest,
    reportSourcePaths: request.reportSourcePaths,
  };
}

function verifySourceDiff(root: string, access: SafeRepositoryAccess, request: RecoveryRequest, state: RecoveryState) {
  const work = state.host.work;
  requireRecovery(work, 'current Work state is missing');
  const initialReceipt = state.initialReceipt;
  requireRecovery(initialReceipt, 'original Source continuation receipt is missing');
  const oldScope = state.journal.state.source_scope;
  requireRecovery(oldScope, 'original Source scope snapshot is missing');

  const snapshot = snapshotDeclaredSources(access, work.lifecycle.scope.allowed_paths),
    changes = compareScopedSourceSnapshots(oldScope, snapshot),
    paths = changes.map((change) => change.path),
    retainedSnapshot = readStrictJson(access, request.sourceSnapshotRef, 'actual Source snapshot').value,
    retainedDiff = readStrictJson(access, request.sourceDiffRef, 'actual Source diff', 1024 * 1024, 'array').value,
    authorization = readLocalSourceWriteAuthorization(
      root,
      initialReceipt.request.sourceAuthorizationReference.path,
    ).authorization;

  requireRecovery(
    work.binding.work_source_revision === request.originalSourceScopeDigest &&
      oldScope?.digest === request.originalSourceScopeDigest,
    'original Source preimage differs',
  );
  requireRecovery(
    snapshot.digest === request.evolvedJournalSourceScopeDigest && same(request.nextJournal.source_scope, snapshot),
    'evolved Journal Source scope differs from actual current files',
  );
  requireRecovery(same(retainedSnapshot, snapshot), 'retained Source snapshot differs from current files');
  requireRecovery(same(retainedDiff, changes), 'retained Source diff differs from the actual preimage comparison');
  requireRecovery(paths.length > 0, 'actual Source diff is empty');
  requireRecovery(same(paths, request.changedPaths), 'actual changed paths differ from the request');
  requireRecovery(same(paths, request.reportSourcePaths), 'actual changed paths differ from the report');
  requireRecovery(canonicalJsonDigest(changes) === request.sourceDiffDigest, 'actual Source diff digest differs');

  const implementationPaths = new Set(work.binding.implementation_paths),
    authorizedPaths = new Set(authorization.implementation_paths);

  requireRecovery(
    paths.every((relative) => implementationPaths.has(relative) && authorizedPaths.has(relative)),
    'changed paths exceed original Source permission',
  );

  return {
    reservationDigest: request.sourceReservationDigest,
    authorizationDigest: request.originalSourceAuthorizationDigest,
    originalScopeDigest: request.originalSourceScopeDigest,
    evolvedScopeDigest: request.evolvedJournalSourceScopeDigest,
    snapshotRef: request.sourceSnapshotRef,
    diffRef: request.sourceDiffRef,
    changedPaths: request.changedPaths,
  };
}

type NativeManifestFields = {
  inputs: readonly RecoveryJsonValue[];
  asset: Record<string, RecoveryJsonValue> & { file: string; sha256: string; bytes: number };
};

function validateNativeManifestFields(value: Record<string, RecoveryJsonValue>, label: string): NativeManifestFields {
  requireRecovery(value.schema === 'VidaStandaloneBuild/v1', `${label} schema differs`);
  const inputs = requireArray(value.inputs, `${label} inputs`);
  const assetValue = value.asset;
  requireRecord(assetValue, `${label} asset`);
  requireRecovery(isStringValue(assetValue.file) && assetValue.file.length > 0, `${label} asset file is invalid`);
  requireRecovery(isStringValue(assetValue.sha256), `${label} asset digest is invalid`);
  requireRecovery(
    isNumberValue(assetValue.bytes) && Number.isSafeInteger(assetValue.bytes) && assetValue.bytes > 0,
    `${label} asset byte count is invalid`,
  );
  requireRecovery(isStringValue(value.version), `${label} version is invalid`);
  requireRecovery(isStringValue(value.pin), `${label} pin is invalid`);
  requireRecovery(isStringValue(value.payloadId), `${label} payload identity is invalid`);

  return {
    // Inputs originate from canonicalized JSON (readStrictJson); recoveryJsonValue is identity-valued there.
    inputs: inputs.map((item) => recoveryJsonValue(item)),
    asset: { ...assetValue, file: assetValue.file, sha256: assetValue.sha256, bytes: assetValue.bytes },
  };
}

function readNativeManifest(access: SafeRepositoryAccess, ref: string, expectedDigest: string, label: string) {
  const manifest = readInstallationManifest(access, ref, label);
  requireRecovery(sha256(manifest.bytes) === expectedDigest, `${label} digest differs`);

  return manifest;
}

function readInstallationManifest(access: SafeRepositoryAccess, ref: string, label: string) {
  const { bytes, value } = readStrictJson(access, ref, label, 32 * 1024 * 1024);
  requireRecord(value, label);
  const { inputs, asset } = validateNativeManifestFields(value, label);

  const manifest: NativeManifest = {
    ...value,
    schema: 'VidaStandaloneBuild/v1',
    inputs,
    asset: { ...asset, file: asset.file, sha256: asset.sha256, bytes: asset.bytes },
    version: requiredRecoveryString(value.version, `${label} version is invalid`),
    pin: requiredRecoveryString(value.pin, `${label} pin is invalid`),
    payloadId: requiredRecoveryString(value.payloadId, `${label} payload identity is invalid`),
  };

  return { bytes, value: manifest };
}

function readNativeInstall(
  access: SafeRepositoryAccess,
  ref: string,
  manifest: NativeManifest,
  label: string,
): NativeInstall {
  const { value } = readStrictJson(access, ref, label, 1024 * 1024);
  requireRecord(value, label);
  const installValue = value.installation_observation ?? value;
  requireRecord(installValue, `${label} installation observation`);
  const asset = manifest.asset;
  requireRecovery(installValue.schema === 'VidaNativeInstallationResult/v1', `${label} schema differs`);
  requireRecovery(installValue.action === 'install' || installValue.action === 'update', `${label} action differs`);
  requireRecovery(
    installValue.runtime_accepted === false && installValue.cleanup_complete === true,
    `${label} acceptance flags differ`,
  );
  requireRecovery(isStringValue(installValue.version), `${label} version is invalid`);
  requireRecovery(isStringValue(installValue.sha256), `${label} digest is invalid`);
  requireRecovery(isNumberValue(installValue.bytes), `${label} byte count is invalid`);
  requireRecovery(isStringValue(installValue.path), `${label} executable path is invalid`);
  requireRecovery(installValue.version === manifest.version, `${label} version differs from its manifest`);
  requireRecovery(
    hashPattern.test(installValue.sha256.toLowerCase()) &&
      installValue.sha256.toLowerCase() === asset.sha256.toLowerCase(),
    `${label} executable digest differs from its manifest`,
  );
  requireRecovery(installValue.bytes === asset.bytes, `${label} byte count differs from its manifest`);
  requireRecovery(path.isAbsolute(installValue.path), `${label} executable path is invalid`);

  return {
    ...installValue,
    schema: 'VidaNativeInstallationResult/v1',
    action: installValue.action,
    runtime_accepted: false,
    cleanup_complete: true,
    version: installValue.version,
    sha256: installValue.sha256,
    bytes: installValue.bytes,
    path: installValue.path,
  };
}

function verifyCurrentUpdateOwner(
  root: string,
  request: Pick<NativeEndpointRequest, 'systemUpdateOperationId'>,
  self: NonNullable<ReturnType<typeof currentNativeSelfAttestation>>,
) {
  const registered = releaseState(releaseJournalFile(root, request.systemUpdateOperationId)),
    pending = releaseState(releasePath(root, '.agent/work/agent-local-release/pending.json'));

  requireRecovery(
    isPlainRecord(registered) && registered.operation_id === request.systemUpdateOperationId,
    'registered release-owner operation differs',
  );
  requireRecovery(
    isPlainRecord(pending) && pending.operation_id === request.systemUpdateOperationId,
    'pending release-owner operation differs',
  );
  requireRecovery(
    registered.version === self.package_version && pending.version === registered.version,
    'release-owner versions differ from current self',
  );
  requireRecovery(
    ['awaiting_assurance', 'qualified', 'packed', 'installing', 'successful'].includes(registered.status),
    'release-owner status is not current',
  );

  return request.systemUpdateOperationId;
}

function isPassedNativeBuildCheck(check: unknown) {
  return isPlainRecord(check) && check.id === 'native-build' && check.status === 'passed';
}

function windowsSystemDirectory() {
  const kernel = dlopen('kernel32.dll', {
    GetSystemDirectoryW: { args: ['ptr', 'u32'], returns: 'u32' },
  });

  try {
    const buffer = Buffer.alloc(520);
    const count = kernel.symbols.GetSystemDirectoryW(ptr(buffer), 260);
    requireRecovery(count > 0 && count < 260, 'Windows system directory unavailable');

    return buffer.toString('utf16le', 0, count * 2);
  } finally {
    kernel.close();
  }
}

function windowsLocalApplicationData() {
  const shell = dlopen(path.join(windowsSystemDirectory(), 'shell32.dll'), {
    SHGetFolderPathW: { args: ['ptr', 'i32', 'ptr', 'u32', 'ptr'], returns: 'i32' },
  });

  try {
    const buffer = Buffer.alloc(520);
    const localAppData = 0x001c;
    const status = shell.symbols.SHGetFolderPathW(null, localAppData, null, 0, ptr(buffer));
    const folder = buffer.toString('utf16le').split('\0')[0];
    requireRecovery(status === 0 && folder && path.isAbsolute(folder), 'Windows local application data unavailable');

    return folder;
  } finally {
    shell.close();
  }
}

function verifyWindowsAdapterReceipt(
  localData: string,
  install: { path: string; sha256: string; path_added?: unknown },
) {
  const bin = 'Programs/vida-agent/bin';
  const diagnostic = 'Windows adapter receipt differs from the installed executable';
  requireRecovery(
    isBooleanValue(install.path_added) && install.path === path.join(localData, bin, 'vida-agent.exe'),
    diagnostic,
  );
  const bytes = readReleaseBytes(localData, bin + '/installation.json', 4096);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const receipt = parseRecoveryJson(bytes, 'Windows adapter receipt');
  requireRecovery(isPlainRecord(receipt), diagnostic);

  // The adapter emits a flat record. Reject duplicate keys before trusting the parsed values.
  requireRecovery(text.match(/"\s*:/gu)?.length === 3 && isStringValue(receipt.sha256), diagnostic);
  requireRecovery(
    same(receipt, { path: install.path, sha256: receipt.sha256, path_added: install.path_added }) &&
      receipt.sha256.toLowerCase() === install.sha256.toLowerCase(),
    diagnostic,
  );
}

export function verifyPairedInstallOwner(
  registered: ReturnType<typeof releaseState>,
  install: Parameters<typeof verifyWindowsAdapterReceipt>[1],
  diagnostic: string,
  host = { platform: process.platform, arch: process.arch, localData: windowsLocalApplicationData },
) {
  if (Object.hasOwn(registered, 'install_started') || Object.hasOwn(registered, 'path_command')) {
    requireRecovery(
      registered.install_started === true &&
        isStringValue(registered.path_command) &&
        path.resolve(registered.path_command) === path.resolve(install.path),
      diagnostic,
    );

    return;
  }

  requireRecovery(
    host.platform === 'win32' &&
      host.arch === 'x64' &&
      registered.status === 'awaiting_assurance' &&
      registered.install_basis?.mode === 'publication',
    diagnostic,
  );
  verifyWindowsAdapterReceipt(host.localData(), install);
}

function verifyPairedNativeEndpoint(input: {
  root: string;
  operation: string;
  formed: Record<string, unknown>;
  manifest: NativeManifest;
  manifestDigest: string;
  install: NativeInstall;
  self: NonNullable<ReturnType<typeof currentNativeSelfAttestation>>;
}) {
  const { root, operation, formed, manifest, manifestDigest, install, self } = input;
  const qualification = readUniquePublicationQualification(root, operation);
  const registered = releaseState(releaseJournalFile(root, operation));
  const target = process.platform === 'win32' ? 'bun-windows-x64' : process.platform === 'linux' ? 'bun-linux-x64' : '';
  const row = qualification.producers.find((item) => item.target === target);
  const diagnostic = 'paired qualification, selected target or installed executable differs';
  requireRecovery(row, diagnostic);
  requireRecovery(
    isDeepStrictEqual(
      {
        target: manifest.target,
        operation: qualification.operation_id,
        version: qualification.version,
        formation: qualification.formation_digest,
        manifest: row.manifest_sha256,
        source: registered.source_binding,
        archive: registered.tarball_sha256,
        selfPath: path.resolve(self.executable_path),
        executableDigest: self.executable_sha256,
        executableBytes: self.executable_bytes,
      },
      {
        target,
        operation,
        version: self.package_version,
        formation: formed.digest,
        manifest: manifestDigest,
        source: qualification.source_binding,
        archive: row.archive_sha256,
        selfPath: path.resolve(install.path),
        executableDigest: manifest.asset.sha256,
        executableBytes: manifest.asset.bytes,
      },
    ),
    diagnostic,
  );

  verifyPairedInstallOwner(registered, install, diagnostic);

  return row;
}

function assertNativeUpdate(updateValue: unknown): asserts updateValue is NativeUpdate {
  requireRecord(updateValue, 'native system update');
  requireRecovery(isStringValue(updateValue.status), 'native update status is invalid');
  requireRecovery(isStringValue(updateValue.operation_id), 'native update operation ID is invalid');
  requireRecovery(isStringValue(updateValue.entry), 'native update entry path is invalid');
  requireRecovery(isStringValue(updateValue.version), 'native update version is invalid');
  requireRecovery(isStringValue(updateValue.run_id), 'native update run ID is invalid');
  requireRecovery(isStringValue(updateValue.artifact_id), 'native update artifact ID is invalid');
  requireRecovery(updateValue.runtime_accepted === false, 'native update runtime acceptance is invalid');
  requireRecovery(updateValue.developer_unblocked === false, 'native update developer acceptance is invalid');
}

function verifyNativeInstallation(
  currentManifest: NativeManifest,
  currentInstall: NativeInstall,
  update: NativeUpdate,
  request: Pick<NativeEndpointRequest, 'systemUpdateOperationId'>,
  self: ReturnType<typeof currentNativeSelfAttestation>,
) {
  requireRecovery(self, 'current native self-attestation is missing');
  requireRecovery(
    path.resolve(currentInstall.path) === path.resolve(self.executable_path),
    'current install path differs from self',
  );
  requireRecovery(
    currentManifest.pin === self.bun_version && currentManifest.version === self.package_version,
    'current native manifest pin or version differs from self',
  );
  requireRecovery(
    currentManifest.payloadId === self.resource_payload_id,
    'current native manifest payload differs from self',
  );
  requireRecovery(
    currentManifest.asset.sha256 === self.executable_sha256 && currentManifest.asset.bytes === self.executable_bytes,
    'current native manifest asset differs from self',
  );
  requireRecovery(
    currentInstall.sha256.toLowerCase() === self.executable_sha256 &&
      currentInstall.bytes === self.executable_bytes &&
      currentInstall.version === self.package_version,
    'current install proof differs from self',
  );
  requireRecovery(
    update.installation_observation && same(update.installation_observation, currentInstall),
    'system update does not retain the exact current install observation',
  );
  requireRecovery(update.version === self.package_version, 'system update version or acceptance state differs');
  requireRecovery(update.status === 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED', 'native update status differs');
  requireRecovery(update.operation_id === request.systemUpdateOperationId, 'native update operation ID differs');
  requireRecovery(
    path.resolve(update.entry) === path.resolve(self.executable_path),
    'native update executable path differs from current self',
  );

  return self;
}

function verifySingleNativeFormation(
  access: SafeRepositoryAccess,
  formed: Record<string, RecoveryJsonValue>,
  request: NativeEndpointRequest,
  update: NativeUpdate,
  self: NonNullable<ReturnType<typeof currentNativeSelfAttestation>>,
  manifest: NativeManifest,
) {
  const { digest: formationDigest, ...formationBody } = formed;
  requireRecovery(
    formed.schema === 'VidaLocalReleaseFormation/v1' &&
      formed.authority === 'local_consistency_only' &&
      formationDigest === sha256Hex(JSON.stringify(formationBody, null, 2) + '\n') &&
      formed.operation_id === request.systemUpdateOperationId &&
      formed.version === self.package_version &&
      formed.run_id === update.run_id &&
      formed.artifact_id === update.artifact_id &&
      isStringValue(formed.request_id) &&
      hashPattern.test(formed.request_id),
    'current formation owner differs',
  );

  verifyNativeBuildResult(access, formed.result_sha256, formed.request_id, request, self, manifest);
}

function verifyNativeBuildResult(
  access: SafeRepositoryAccess,
  resultDigest: RecoveryJsonValue | undefined,
  requestId: string,
  request: NativeEndpointRequest,
  self: NonNullable<ReturnType<typeof currentNativeSelfAttestation>>,
  manifest: NativeManifest,
) {
  const formedResult = readStrictJson(
    access,
    '.agent/work/agent-local-release/' + request.systemUpdateOperationId + '/ci/' + requestId + '/result.json',
    'current formed result',
  );

  requireRecord(formedResult.value, 'current formed result');
  requireRecovery(
    sha256Hex(formedResult.bytes) === resultDigest &&
      formedResult.value.schema === 'VidaCIDeliveryResult/v1' &&
      formedResult.value.operation_id === request.systemUpdateOperationId &&
      formedResult.value.request_id === requestId &&
      formedResult.value.manifest_sha256 === request.currentManifestDigest &&
      formedResult.value.payload_id === self.resource_payload_id &&
      same(formedResult.value.asset, manifest.asset) &&
      Array.isArray(formedResult.value.checks) &&
      formedResult.value.checks.some(isPassedNativeBuildCheck),
    'current formed result does not qualify the selected native',
  );
}

export function inspectInstallationCheckpoint(
  root: string,
  operation: string,
  manifestRef: string,
  installRef: string,
) {
  const self = currentNativeSelfAttestation();
  requireRecovery(self, 'current native self-attestation is missing');
  requireRecovery(process.arch === 'x64', 'paired installation requires x64');
  const request = { systemUpdateOperationId: operation };
  verifyCurrentUpdateOwner(root, request, self);
  const access = requireSafeRepositoryAccess(root);

  const formed = readStrictJson(
    access,
    '.agent/work/agent-local-release/formed.json',
    'current formation pointer',
  ).value;

  requireRecord(formed, 'current formation pointer');
  requireRecovery(
    formed.schema === 'VidaLocalReleaseFormation/v2' && formed.operation_id === operation,
    'current paired formation owner differs',
  );
  const { bytes, value: manifest } = readInstallationManifest(access, manifestRef, 'current native manifest');
  const install = readNativeInstall(access, installRef, manifest, 'current installation proof');

  const row = verifyPairedNativeEndpoint({
    root,
    operation,
    formed,
    manifest,
    manifestDigest: sha256(bytes),
    install,
    self,
  });

  const update = {
    status: 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED',
    operation_id: operation,
    entry: self.executable_path,
    version: self.package_version,
    run_id: row.run_id,
    artifact_id: row.artifact_id,
    runtime_accepted: false,
    developer_unblocked: false,
    installation_observation: install,
  } satisfies NativeUpdate;

  verifyNativeInstallation(manifest, install, update, request, self);

  return update;
}

export function verifyQualifiedRuntimeCodeEndpoints(
  root: string,
  config: AgentRuntimeConfig,
  access: SafeRepositoryAccess,
  request: NativeEndpointRequest,
) {
  const oldManifest = readNativeManifest(
      access,
      request.oldManifestRef,
      request.oldManifestDigest,
      'old native manifest',
    ),
    currentManifest = readNativeManifest(
      access,
      request.currentManifestRef,
      request.currentManifestDigest,
      'current native manifest',
    );

  readNativeInstall(access, request.oldInstallRef, oldManifest.value, 'old installation proof');

  const currentInstall = readNativeInstall(
      access,
      request.currentInstallRef,
      currentManifest.value,
      'current installation proof',
    ),
    update = readStrictJson(access, request.systemUpdateRef, 'native system update').value,
    attestation = currentNativeSelfAttestation();

  assertNativeUpdate(update);
  const self = verifyNativeInstallation(currentManifest.value, currentInstall, update, request, attestation);

  const formed = readStrictJson(
    access,
    '.agent/work/agent-local-release/formed.json',
    'current formation pointer',
  ).value;

  requireRecord(formed, 'current formation pointer');
  requireRecovery(formed.operation_id === request.systemUpdateOperationId, 'current formation owner differs');
  const currentPaths = [...runtimePackageCodePaths(config.runtime.bundle)].sort();
  requireRecovery(
    currentPaths.length > 0 && currentPaths.length <= 4096,
    'current runtime inventory is empty or oversized',
  );
  requireRecovery(
    same(currentPaths, request.currentRuntimeCodePaths),
    'current runtime inventory differs from the request',
  );

  if (formed.schema === 'VidaLocalReleaseFormation/v2') {
    const row = verifyPairedNativeEndpoint({
      root,
      operation: request.systemUpdateOperationId,
      formed,
      manifest: currentManifest.value,
      manifestDigest: request.currentManifestDigest,
      install: currentInstall,
      self,
    });

    requireRecovery(
      row.run_id === update.run_id && row.artifact_id === update.artifact_id,
      'paired qualification, selected target or installed executable differs',
    );
  } else {
    verifySingleNativeFormation(access, formed, request, update, self, currentManifest.value);
  }

  const before = snapshotRuntimeManifestSources(oldManifest.value, config.runtime.bundle, request.oldRuntimeCodePaths),
    target = snapshotRuntimeManifestSources(currentManifest.value, config.runtime.bundle, currentPaths),
    installed = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, currentPaths);

  requireRecovery(
    before.digest === request.oldRuntimeCodeDigest,
    'old native inventory differs from the original Work code',
  );
  requireRecovery(
    target.digest === request.currentRuntimeCodeDigest && installed.digest === target.digest,
    'current native target differs from installed package bytes',
  );
  requireRecovery(before.digest !== target.digest, 'old/current native code endpoints are identical');

  return {
    oldRuntime: {
      codeDigest: before.digest,
      codePaths: request.oldRuntimeCodePaths,
      manifestRef: request.oldManifestRef,
      manifestDigest: request.oldManifestDigest,
      installRef: request.oldInstallRef,
    },
    currentRuntime: {
      codeDigest: target.digest,
      codePaths: currentPaths,
      manifestRef: request.currentManifestRef,
      manifestDigest: request.currentManifestDigest,
      installRef: request.currentInstallRef,
    },
    systemUpdate: { ref: request.systemUpdateRef, operationId: verifyCurrentUpdateOwner(root, request, self) },
    nativeSelfAttestationDigest: canonicalJsonDigest(self),
  };
}

function verifyCurrentCas(request: RecoveryRequest, state: RecoveryState) {
  const { host, journal } = state,
    work = host.work;

  requireRecovery(
    host.workVersion?.revision === request.expectedWork.revision &&
      host.workVersion.digest === request.expectedWork.digest,
    'current Work CAS differs',
  );
  requireRecovery(
    host.ledgerVersion?.revision === request.expectedLedger.revision &&
      host.ledgerVersion.digest === request.expectedLedger.digest,
    'current coordination Ledger CAS differs',
  );
  requireRecovery(
    journal.version.revision === request.expectedJournal.revision &&
      journal.version.digest === request.expectedJournal.digest,
    'current Journal CAS differs',
  );
  requireRecovery(
    host.maintenanceGeneration === request.expectedMaintenanceGeneration,
    'maintenance generation differs',
  );
  requireRecovery(
    work?.binding.repository_id === request.identity.repository_id &&
      same(work.binding.project_ids, request.identity.project_ids) &&
      work.binding.integrations_digest === request.identity.integrations_digest,
    'current Work identity differs',
  );
  requireRecovery(
    work?.binding.runtime_code_digest === request.oldRuntimeCodeDigest &&
      work.binding.work_source_revision === request.originalSourceScopeDigest,
    'original Work code or Source scope differs',
  );
  requireRecovery(work.lease?.generation === request.leaseGeneration, 'original Work lease generation differs');
}

function buildVerifiedCurrent(
  root: string,
  config: AgentRuntimeConfig,
  access: SafeRepositoryAccess,
  request: RecoveryRequest,
  state: RecoveryState,
): VerifiedCurrent {
  verifyCurrentCas(request, state);

  const terminal = readTerminalProof(root, access, request, state),
    source = verifySourceDiff(root, access, request, state),
    native = verifyQualifiedRuntimeCodeEndpoints(root, config, access, request),
    value = {
      schema: 'CompletedSourceReportRecoveryVerifiedCurrent/v1',
      terminal,
      source,
      oldRuntime: native.oldRuntime,
      currentRuntime: native.currentRuntime,
      systemUpdate: native.systemUpdate,
      nativeSelfAttestationDigest: native.nativeSelfAttestationDigest,
    };

  return validateCompletedSourceReportRecoveryVerifiedCurrent(value, request);
}

function result(
  status: string,
  request: RecoveryRequest,
  proof: VerifiedCurrent | null,
  receipt: RecoveryState['recoveryReceipt'],
  store: Store,
  requestPath: string,
) {
  const { host, journal } = store.readWorkSessionSnapshot(request.identity);

  return {
    schema: 'CompletedSourceReportRecoveryResult/v1',
    status,
    attempt: request.attempt,
    receipt_digest: optionalCanonicalJsonDigest(receipt),
    work_version: host.workVersion,
    ledger_version: host.ledgerVersion,
    journal_version: journal?.version ?? null,
    current_journal_cas: journal?.version ?? null,
    maintenance_generation: host.maintenanceGeneration,
    next_action: receipt
      ? {
          kind: 'inspect',
          work_id: request.identity.work_id,
          attempt: request.attempt,
          expected_revision: journal?.version.revision,
          expected_digest: journal?.version.digest,
        }
      : { kind: status === 'completed_source_report_recovery_planned' ? 'apply' : 'plan', request_ref: requestPath },
    execution_continuation: receipt !== null,
    next_wave: null,
    source_rights_granted: false,
    accepted_result: false,
    runtime_accepted: false,
    verified_current_digest: optionalCanonicalJsonDigest(proof),
  };
}

export function recoverCompletedSourceReport(args: string[]) {
  const { mode, root, requestPath } = parseArgs(args),
    access = requireSafeRepositoryAccess(root),
    requestRead = readStrictJson(access, requestPath, 'completed Source report recovery request', 2 * 1024 * 1024),
    request = validateCompletedSourceReportRecoveryRequest(requestRead.value),
    config = loadRuntimeConfig(root),
    project = loadProjectSetContext(root, config, request.identity.repository_id, request.identity.project_ids);

  requireRecovery(
    same(request.identity, {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: request.identity.work_id,
    }),
    'request identity differs from configured ProjectContext',
  );
  const file = sessionHandoffDatabasePath(root, config);

  const database = openCliWorkspaceDatabase(
    root,
    file,
    deriveWorkspaceId(config.repository.repository_id, root),
    mode !== 'apply',
  );

  try {
    const store = createCliHostStateStore(
        database,
        deriveWorkspaceId(project.repository_id, root),
        undefined,
        undefined,
        undefined,
        undefined,
        root,
      ),
      state = readRecoveryState(store, request),
      requestDigest = canonicalJsonDigest(request);

    if (state.recoveryReceipt) {
      requireRecovery(
        state.recoveryReceipt.record.request_digest === requestDigest,
        'completed retry changes its exact request',
      );
      const proof = null;

      return result(
        'completed_source_report_recovery_retained',
        request,
        proof,
        state.recoveryReceipt,
        store,
        requestPath,
      );
    }

    const verifyCurrent = (currentRequest: RecoveryRequest, currentState: RecoveryState): VerifiedCurrent => {
      requireRecovery(
        same(currentRequest, request) && access.readBytes(requestPath, 'request stability').equals(requestRead.bytes),
        'request changed during recovery',
      );

      return buildVerifiedCurrent(root, config, access, request, currentState);
    };

    const proof = buildVerifiedCurrent(root, config, access, request, state);

    if (mode === 'inspect')
      return result('completed_source_report_recovery_ready', request, proof, null, store, requestPath);

    if (mode === 'plan')
      return result('completed_source_report_recovery_planned', request, proof, null, store, requestPath);

    const receipt = store.commitCompletedSourceReportRecovery(request, verifyCurrent),
      retained = store.readCompletedSourceReportRecoveryReceipt(request.identity, request.attempt);

    requireRecovery(
      retained && retained.record.request_digest === requestDigest && same(receipt, retained),
      'Host commit readback differs from the exact completed report request',
    );

    return result('completed_source_report_recovered', request, proof, retained, store, requestPath);
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}
