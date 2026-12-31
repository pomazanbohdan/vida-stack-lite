import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { standaloneRuntime } from './bun.ts';
import { exactKeys, isRecord, isString, isStringArray } from './run-request-fields.ts';
import { isStateVersion, isWorkIdentity } from '../src/contracts/run-state-guards.ts';

import type {
  TerminalOwnerEvidenceReference,
  TerminalOwnerReleaseInspection,
  TerminalOwnerSuspension,
} from '../src/contracts/terminal-owner-release-request.ts';
import {
  runRepeatedOptionFields,
  runScalarOptionFields,
  runRequiredFields,
  runChangingFields,
  runSpecialModeOptions,
  runTaskSourceOperations,
} from './run-cli-options.ts';
import { isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

import { sha256Hex as digest, SHA256_HEX, sha256Hex } from '../src/contracts/check-primitives.ts';

import {
  requireReadonlyReleaseArg,
  isCompletedReadonlyReleaseRequest,
  isReadonlyReleaseSnapshotRows,
  requireOnlyReadonlyReleaseSnapshotRow,
  requireFirstReadonlyReleaseValue,
  assertReadonlyReleaseObservedFrontier,
  isReadonlyReleaseEngineSnapshot,
  isReadonlyReleaseEngineWave,
  isReadonlyReleaseSuspendedWave,
  isReadonlyReleaseSuccessfulWave,
  parseReadonlyReleaseArray,
  isReadonlyReleaseFrontierStep,
  type ReadonlyReleaseEngineSnapshotRow,
  type ReadonlyReleaseEngineWaveCandidate,
} from '../src/contracts/run-readonly-release-guards.ts';

// Public entrypoint contract: these stay importable from this module.
export {
  requireOneReadonlyReleaseMatch,
  assertReadonlyReleaseObservedFrontier,
  parseReadonlyReleaseArray,
} from '../src/contracts/run-readonly-release-guards.ts';

import {
  isHistoricalOwnerReleaseRequest,
  historicalOwnerReleaseContract,
  historicalReleaseInspection,
  isHistoricalRunHistory,
  isHistoricalReleaseMode,
  historicalConfiguredContexts,
  requireHistoricalItem,
  isHistoricalScopedSnapshot,
  type HistoricalOwnerReleaseInspection,
  type HistoricalOwnerReleaseRequest,
} from '../src/contracts/run-historical-release-guards.ts';

// Public entrypoint contract: these stay importable from this module.
export {
  historicalReleaseInspection,
  isHistoricalRunHistory,
  historicalConfiguredContexts,
  requireHistoricalItem,
  isHistoricalScopedSnapshot,
} from '../src/contracts/run-historical-release-guards.ts';

import {
  isUnpreparedRecoveryEnvelope,
  requireRecoveryOperation,
  isRecoveryReviewMode,
  isRecoveryReviewExport,
  hasRecoveryReviewOriginalContexts,
} from '../src/contracts/run-recovery-guards.ts';

// Public entrypoint contract: these stay importable from this module.
export { requireRecoveryOperation } from '../src/contracts/run-recovery-guards.ts';

import {
  compareStrings,
  isUnknownArray,
  exactStringFields,
  isRepairParentLockBound,
  isNonCanonicalAbsolutePath,
  isIssuedWithoutObservation,
  observationList,
  isPacketOnlyDevelopmentStage,
  isResearchPreparationUnsafe,
  isResearchOutputStage,
  isResearchOutputForStage,
  addObservationForAction,
  markUncertainResearchStatus,
  describeUncertainIssuedAction,
  isUnissuedKind,
  describeIssuedAction,
  sameImplementationPaths,
  readExpectedStateVersion,
  hasConfiguredDevelopmentStage,
  isLifecycleRisk,
  isResearchSourceReference,
  isValidatedRenewalScope,
  isNonEmptyString,
  type RunIssuedAction,
} from '../src/contracts/run-stage-predicates.ts';

// Public entrypoint contract: these stay importable from this module.
export {
  compareStrings,
  isPacketOnlyDevelopmentStage,
  addObservationForAction,
  markUncertainResearchStatus,
  describeIssuedAction,
  isResearchSourceReference,
} from '../src/contracts/run-stage-predicates.ts';

function isRunEntrypoint(): boolean {
  return Boolean(process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url);
}

// Informational help must complete before loading operation-only runtime modules.

if (isRunEntrypoint() && process.argv[2] === '--help') {
  await printRunHelp(process.argv.slice(2));
  process.exit(0);
}

const { isTerminalOwnerReleaseRequest, terminalRequestDigest } =
  await import('../src/contracts/terminal-owner-release-request.ts');

const { canonicalJson, canonicalJsonDigest, structuredJsonValue } =
  await import('../src/contracts/canonical-json-core.ts');

const {
  parseRunJsonUnknown,
  runRecordField,
  bindRetiredSourceIssueRecord: boundaryBindRetiredSourceIssueRecord,
  isActiveRuntimeSelectorRecord: boundaryIsActiveRuntimeSelectorRecord,
  requireActiveRuntimeSelectorRecord: boundaryRequireActiveRuntimeSelectorRecord,
  parsePreparedPayloadEntry: boundaryParsePreparedPayloadEntry,
  hasEvidenceKinds: boundaryHasEvidenceKinds,
  requireForwardReviewEvidence: boundaryRequireForwardReviewEvidence,
  requireForwardUpdatePlan: boundaryRequireForwardUpdatePlan,
  requireForwardUpdateAuthorization: boundaryRequireForwardUpdateAuthorization,
  requireForwardParentSelector: boundaryRequireForwardParentSelector,
  isCutoverEvidence: boundaryIsCutoverEvidence,
  requireRunRecord: boundaryRequireRunRecord,
  requireRunValue: boundaryRequireRunValue,
  requireRunData: boundaryRequireRunData,
  isPreparedRelativePath: boundaryIsPreparedRelativePath,
  isPreparedDigest: boundaryIsPreparedDigest,
  assertRetiredSourceCaptureArgs: boundaryAssertRetiredSourceCaptureArgs,
  assertRetiredSourceCaptureSignal: boundaryAssertRetiredSourceCaptureSignal,
  assertStoppedSourceCaptureSignal: boundaryAssertStoppedSourceCaptureSignal,
  assertInitialSourceContinuationSignal: boundaryAssertInitialSourceContinuationSignal,
  assertUnpreparedRecoverySignal: boundaryAssertUnpreparedRecoverySignal,
  assertCompletedSourceReportRecoverySignal: boundaryAssertCompletedSourceReportRecoverySignal,
  assertFailedPrewriterTransitionSignal: boundaryAssertFailedPrewriterTransitionSignal,
  assertFailedPrewriterOwnerRecoverySignal: boundaryAssertFailedPrewriterOwnerRecoverySignal,
  assertRecoveryReviewSignal: boundaryAssertRecoveryReviewSignal,
  assertHistoricalReleaseSignal: boundaryAssertHistoricalReleaseSignal,
  assertHistoricalNormalizationResumeSignal: boundaryAssertHistoricalNormalizationResumeSignal,
  assertHistoricalTerminalSynthesisCaptureSignal: boundaryAssertHistoricalTerminalSynthesisCaptureSignal,
  assertUnissuedOwnerReleaseSignal: boundaryAssertUnissuedOwnerReleaseSignal,
  assertSettledResearchReleaseSignal: boundaryAssertSettledResearchReleaseSignal,
  assertReadonlyBookkeepingReleaseSignal: boundaryAssertReadonlyBookkeepingReleaseSignal,
  assertTerminalOwnerReleaseSignal: boundaryAssertTerminalOwnerReleaseSignal,
  assertPrepareExpiredTerminalAssuranceSignal: boundaryAssertPrepareExpiredTerminalAssuranceSignal,
  assertInterruptedSourceRetirementSignal: boundaryAssertInterruptedSourceRetirementSignal,
  assertCompletedReadonlyReleaseSignal: boundaryAssertCompletedReadonlyReleaseSignal,
  deriveRetiredSourceConfigWorkspace: boundaryDeriveRetiredSourceConfigWorkspace,
  parseRetiredSourceCaptureRequest: boundaryParseRetiredSourceCaptureRequest,
  assertRetiredSourceObservationBinding: boundaryAssertRetiredSourceObservationBinding,
  isInterruptedSourceRetirementModeInput: boundaryIsInterruptedSourceRetirementModeInput,
  assertInterruptedSourceRetirementInput: boundaryAssertInterruptedSourceRetirementInput,
  readRetiredSourceNativeTurnIntake: boundaryReadRetiredSourceNativeTurnIntake,
  resolveRetiredSourceNativeTurnEvidence: boundaryResolveRetiredSourceNativeTurnEvidence,
  readRetiredSourceFileChange: boundaryReadRetiredSourceFileChange,
  retiredSourceEffects,
  readRetiredSourceRequestBytes,
  verifyRetiredSourceCandidateEntries,
  verifyRetiredSourceCurrent: boundaryVerifyRetiredSourceCurrent,
  assembleRetiredSourceCaptureTerminalEvidence,
  assembleRetiredSourceNativeTurnResult,
  assembleRetiredSourceCaptureOperationWithEvidence,
  projectRetiredSourceCaptureResult,
  projectStoppedSourceCaptureResult,
  buildStoppedSourceCapturePlan,
  projectStoppedSourceCaptureInspectPlanResult,
  requireStoppedSourceCaptureFrozenPlan,
  requireStoppedSourceCaptureManifestAuthorization,
  requireStoppedSourceCaptureReviewReferences,
  requireStoppedSourceCaptureReviewReceipt,
  pinStoppedEvidence,
  requireStoppedSourceCaptureAuthorization,
  requireStoppedSourceCaptureRequest,
  requireStoppedSourceCapturePlanCas,
  verifyStoppedSourceCaptureCurrent,
  readStoppedSourceCaptureBoundedFile,

  writeStoppedSourceCapturePlan,
  buildCompletedReadonlyReleasePlan,
  writeCompletedReadonlyReleasePlan,
  isReadonlyReleasePlan: boundaryIsReadonlyReleasePlan,
  readonlyReleaseThreadId: boundaryReadonlyReleaseThreadId,
  readonlyReleaseOriginalOwnerDiffers,
  historicalReleaseOriginalOwnerDiffers,
  writeDurableFile,
  projectInterruptedSourceOwnerReleasedResult,
  projectUnpreparedWorkReleaseResult,
  projectInterruptedSourceRetirementExpectedProjection,
  projectInterruptedSourceRetirementInspectedResult,
  assertInterruptedSourceRetirementProjectionCasMatch,
  deriveInterruptedSourceRetirementPriorRelease,
  assertInterruptedSourceRetirementTargetAndCooperativeEvidence,
  projectUnpreparedWorkInspectResult,
} = await import('../src/config/run-boundary.ts');

const { parseForwardJournal } = await import('../src/documentation/forward-journal.js');

const {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  inspectCliHostWorkspaceDatabase,
  openCliHostStateDatabase,
  openCliWorkspaceDatabase,
} = await import('./workspace-database-cli.ts');

const { finishWorkspaceDatabaseClose, withWorkspaceDatabaseClose, withWorkspaceDatabaseCloseAsync } =
  await import('../src/config/workspace-database-raw.ts');

type RunLedgerCloseOutcome = import('../src/config/workspace-database-raw.ts').DatabaseWorkOutcome<void>;

const { verifyForwardReviewSet } = await import('./forward-review-proof.ts');

const {
  parseDocumentationPolicyTransitionEnvelope,
  parseForwardClearCheckpoint,
  parseForwardDocumentationEvent,
  parseForwardPolicyIdentity,
  verifySelectedForwardPolicyProof,
  verifyCommittedParentPolicyProof,
} = await import('../src/documentation/transition-proof.ts');

const bundleRoot = standaloneRuntime()?.root ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isBunRuntime = typeof Bun !== 'undefined';
/** @param {Uint8Array} bytes @returns {string} */

/** @param {unknown} value @returns {string} */

const controllerJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** @param {string} file @param {{maximumBytes: number, message: string}} [limit] @returns {Buffer} */
function regularFile(file: string, limit?: { maximumBytes: number; message: string }): Buffer {
  let stat;

  try {
    stat = lstatSync(file);
  } catch {
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover authority is missing.');
  }

  if (!stat.isFile() || stat.isSymbolicLink())
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover authority is not a regular file.');

  if (limit && stat.size > limit.maximumBytes) fail('GAP-VIDA-RUN-SELECTOR-001', limit.message);

  return readFileSync(file);
}

export function checkedDirectory(directory: string): void {
  let stat;

  try {
    stat = lstatSync(directory);
  } catch {
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover authority directory is missing.');
  }

  if (!stat.isDirectory() || stat.isSymbolicLink())
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover authority directory is unsafe.');
}

export function pathExists(file: string): boolean {
  try {
    lstatSync(file);

    return true;
  } catch (error) {
    if (nodeErrorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/** @param {unknown} error */
function nodeErrorCode(error: unknown): string | undefined {
  return error !== null && isObjectValue(error) && 'code' in error && isStringValue(error.code)
    ? error.code
    : undefined;
}

/** @param {string} file @param {string} schema @returns {Record<string, CanonicalJsonValue>} */
function readControllerRecord(file: string, schema: string) {
  const bytes = regularFile(file);
  /** @type {unknown} */
  let value: unknown;

  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover authority is invalid.');
  }

  assertControllerRecord(bytes, value, schema);

  return value;
}

/** @param {Buffer} bytes @param {unknown} value @param {string} schema @returns {asserts value is Record<string, CanonicalJsonValue>} */
function assertControllerRecord(
  bytes: Buffer,
  value: unknown,
  schema: string,
): asserts value is Record<string, CanonicalJsonValue> {
  if (!isRecord(value) || value.schema !== schema || !bytes.equals(Buffer.from(controllerJson(value))))
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover authority has an invalid shape or encoding.');
}

type CanonicalJsonValue = import('../src/contracts/canonical-json-core.ts').CanonicalJsonValue;

type RunSessionSnapshot = import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeSnapshot;

type RunSessionObservation = import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeObservation;

type RunSourceSnapshot = import('../src/orchestration/scoped-source-snapshot.ts').ScopedSourceSnapshot;

type RunSessionBridge = {
  close: () => Promise<void>;
  snapshot: () => Promise<RunSessionSnapshot | null>;
  start: (sourceScope?: RunSourceSnapshot | null) => Promise<RunSessionSnapshot>;
  resume: (
    stepId: string,
    observations: readonly RunSessionObservation[],
    sourceScope?: RunSourceSnapshot | null,
  ) => Promise<RunSessionSnapshot>;
};

/** @param {RunSessionBridge} bridge @returns {Promise<void>} */
function closeRunSessionBridge(bridge: RunSessionBridge): Promise<void> {
  return bridge.close();
}

type ActiveRuntimeSelectorRecord = import('../src/config/run-boundary.ts').ActiveRuntimeSelectorRecord;

type EvidenceKindEntry = import('../src/config/run-boundary.ts').EvidenceKindEntry;

// Public entrypoint contract: tests/run-entrypoint.test.ts imports isActiveRuntimeSelectorRecord from this module; the boundary predicate owns the guard chain and validates before use.
export function isActiveRuntimeSelectorRecord(value: unknown): value is ActiveRuntimeSelectorRecord {
  return boundaryIsActiveRuntimeSelectorRecord(value);
}

/** @param {unknown} value @returns {asserts value is ActiveRuntimeSelectorRecord} */
function requireActiveRuntimeSelectorRecord(value: unknown): asserts value is ActiveRuntimeSelectorRecord {
  boundaryRequireActiveRuntimeSelectorRecord(value, fail);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- public entrypoint contract: tests/run-entrypoint.test.ts imports recordField from this module; the boundary implementation validates before the field read.
export function recordField(value: unknown, key: string): unknown {
  return runRecordField(value, key, fail);
}

// Anti-slop campaign B-E11: the boundary module owns the prepared payload entry shape.
type PreparedPayloadEntry = import('../src/config/run-boundary.ts').PreparedPayloadEntry;

// Anti-slop campaign B-E13: the boundary module owns the forward update record shapes.
type ForwardUpdatePlan = import('../src/config/run-boundary.ts').ForwardUpdatePlan;

type ForwardUpdateAuthorization = import('../src/config/run-boundary.ts').ForwardUpdateAuthorization;

// Anti-slop campaign B-E20: the boundary module owns the interrupted source retirement request shapes.
type InterruptedSourceRetirementInput = import('../src/config/run-boundary.ts').InterruptedSourceRetirementInput;

// Anti-slop campaign B-E20e: the boundary module owns the retired-source expected-value record.
type RetiredSourceExpected = import('../src/config/run-boundary.ts').RetiredSourceExpected;

// Anti-slop campaign B-E14: the boundary module owns the cutover evidence shape and the forward parent selector gate.

/** @param {unknown} value @returns {asserts value is ForwardUpdatePlan} */
function requireForwardUpdatePlan(value: unknown): asserts value is ForwardUpdatePlan {
  boundaryRequireForwardUpdatePlan(value, fail);
}

/** @param {unknown} value @returns {asserts value is ForwardUpdateAuthorization} */
function requireForwardUpdateAuthorization(value: unknown): asserts value is ForwardUpdateAuthorization {
  boundaryRequireForwardUpdateAuthorization(value, fail);
}

/** @param {unknown} value @returns {asserts value is EvidenceKindEntry[]} */
function requireForwardReviewEvidence(value: unknown): asserts value is EvidenceKindEntry[] {
  boundaryRequireForwardReviewEvidence(value, fail);
}

/** @param {unknown} value @returns {asserts value is ActiveRuntimeSelectorRecord} */
function requireForwardParentSelector(value: unknown): asserts value is ActiveRuntimeSelectorRecord {
  boundaryRequireForwardParentSelector(value, fail);
}

function allStringFields<K extends string>(value: unknown, fields: readonly K[]): value is Record<K, string> {
  return exactStringFields(value, fields, fields);
}

function selectorIntentDigest({ activation_decision_sha256: _ignored, ...intent }: ActiveRuntimeSelectorRecord) {
  return digest(Buffer.from(controllerJson(intent)));
}

function validReviewPath(relative: unknown, generation: string): relative is string {
  return (
    isStringValue(relative) &&
    relative.startsWith(`.agent/cutover/${generation}/`) &&
    !relative.includes('\\') &&
    !relative.split('/').some((part) => !part || part === '.' || part === '..' || part.includes(':'))
  );
}

function verifyInstalledEntry(
  projectRoot: string,
  relative: string,
  entry: PreparedPayloadEntry,
  kind: 'repair' | 'forward',
) {
  const parts = relative.split('/');
  let at = projectRoot;

  for (const part of parts.slice(0, -1)) {
    at = path.join(at, part);
    checkedDirectory(at);
  }

  const leaf = parts.at(-1);

  if (!leaf)
    fail(
      'GAP-VIDA-RUN-SELECTOR-001',
      kind === 'repair' ? 'Installed repair path is invalid.' : 'Installed forward bundle path is invalid.',
    );
  const actual = regularFile(path.join(at, leaf));

  if (actual.length !== entry.size || digest(actual) !== entry.sha256)
    fail(
      'GAP-VIDA-RUN-SELECTOR-001',
      kind === 'repair' ? 'Installed repair payload drift.' : 'Installed forward bundle drift.',
    );
}

/**
 * @param {string} file
 * @param {string} expectedSha
 * @returns {{manifest: Record<string, CanonicalJsonValue>, files: Map<string, PreparedPayloadEntry>}}
 */
function readBoundManifest(file: string, expectedSha: string) {
  const raw = regularFile(file);

  if (digest(raw) !== expectedSha) fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair payload manifest drift.');
  /** @type {Record<string, CanonicalJsonValue> | undefined} */
  let manifest: Record<string, CanonicalJsonValue> | undefined;

  try {
    // SAFETY: the digest-bound JSON.parse producer yields canonical JSON values; asserted to the audited manifest domain.
    manifest = JSON.parse(raw.toString('utf8')) as Record<string, CanonicalJsonValue>;
  } catch {
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair payload manifest is invalid.');
  }

  if (
    !isRecord(manifest) ||
    manifest.schema !== 'VidaAgentPreparedPayload/v1' ||
    !isUnknownArray(manifest.files) ||
    !isUnknownArray(manifest.unresolved_integration_paths) ||
    manifest.unresolved_integration_paths.length
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair payload manifest is invalid.');
  /** @type {Map<string, PreparedPayloadEntry>} */
  const files: Map<string, PreparedPayloadEntry> = new Map();

  for (const rawEntry of manifest.files) {
    const entry = boundaryParsePreparedPayloadEntry(rawEntry, fail);

    if (files.has(entry.path)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair payload entry is invalid.');
    files.set(entry.path, entry);
  }

  return { manifest, files };
}
/** @param {string} projectRoot @param {ReadonlySet<string>} expected @returns {void} */

function installedBundleInventory(projectRoot: string, expected: ReadonlySet<string>): void {
  const root = path.join(projectRoot, 'vida-agent');
  checkedDirectory(root);
  /** @type {Set<string>} */
  const observed: Set<string> = new Set();
  /** @param {string} directory @param {string} prefix @returns {void} */

  function walk(directory: string, prefix: string): void {
    for (const name of readdirSync(directory)) {
      if (!prefix && name === 'node_modules') continue;
      const relative = prefix ? `${prefix}/${name}` : name;
      const absolute = path.join(directory, name);
      const info = lstatSync(absolute);

      if (info.isSymbolicLink()) fail('GAP-VIDA-RUN-SELECTOR-001', 'Installed bundle symlink is unsafe.');

      if (info.isDirectory()) walk(absolute, relative);
      else if (info.isFile()) observed.add(`vida-agent/${relative}`);
      else fail('GAP-VIDA-RUN-SELECTOR-001', 'Installed bundle node is unsafe.');
    }
  }

  walk(root, '');

  if (observed.size !== expected.size || [...observed].some((item) => !expected.has(item)))
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Installed bundle inventory differs from forward manifest.');
}

/**
 * @param {string} projectRoot
 * @param {ActiveRuntimeSelectorRecord} selector
 * @param {string} selectorSha
 * @param {string} generationRoot
 * @param {boolean} [skipInstalledBundle]
 * @returns {void}
 */
export function repairAuthority(
  projectRoot: string,
  selector: ActiveRuntimeSelectorRecord,
  selectorSha: string,
  generationRoot: string,
  skipInstalledBundle: boolean = false,
): void {
  const plan = readControllerRecord(
    path.join(generationRoot, 'repair-plan.v1.json'),
    'VidaActiveLauncherRepairPlan/v1',
  );

  const authorization = readControllerRecord(
    path.join(generationRoot, 'repair-authorization.v1.json'),
    'VidaActiveLauncherRepairAuthorization/v1',
  );

  const decision = readControllerRecord(
    path.join(generationRoot, 'repair-decision.v1.json'),
    'VidaActiveLauncherRepairDecision/v1',
  );

  const commit = readControllerRecord(
    path.join(generationRoot, 'repair-selector-commit.v1.json'),
    'VidaActiveLauncherRepairSelectorCommit/v1',
  );

  if (
    !allStringFields(plan, [
      'schema',
      'repair_id',
      'operator',
      'parent_cutover_id',
      'parent_selector_sha256',
      'parent_payload_manifest_sha256',
      'parent_launcher_sha256',
      'successor_payload_manifest_sha256',
      'successor_launcher_sha256',
      'archive_manifest_sha256',
      'authorization_sha256',
    ]) ||
    !exactStringFields(
      authorization,
      [
        'schema',
        'repair_id',
        'operator',
        'outcome',
        'pointer',
        'old_generation',
        'old_selector_sha256',
        'old_payload_manifest_sha256',
        'old_launcher_sha256',
        'new_payload_manifest_sha256',
        'new_launcher_sha256',
        'evidence',
      ],
      ['schema', 'repair_id', 'operator', 'outcome', 'pointer'],
    ) ||
    !allStringFields(decision, [
      'schema',
      'repair_id',
      'operator',
      'plan_sha256',
      'authorization_sha256',
      'selector_intent_sha256',
      'outcome',
    ]) ||
    !allStringFields(commit, ['schema', 'repair_id', 'plan_sha256', 'decision_sha256', 'selector_sha256'])
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair authority is invalid.');

  const checkRepairIdentity = () => {
    if (
      plan.repair_id !== selector.generation ||
      !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(plan.parent_cutover_id) ||
      !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(plan.operator) ||
      decision.repair_id !== selector.generation ||
      commit.repair_id !== selector.generation ||
      authorization.repair_id !== selector.generation ||
      plan.operator !== authorization.operator ||
      plan.operator !== decision.operator
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair authority is invalid.');
  };

  const checkRepairDigests = () => {
    if (
      !SHA256_HEX.test(plan.parent_selector_sha256) ||
      !SHA256_HEX.test(plan.parent_payload_manifest_sha256) ||
      !SHA256_HEX.test(plan.parent_launcher_sha256) ||
      !SHA256_HEX.test(plan.successor_launcher_sha256) ||
      !SHA256_HEX.test(plan.authorization_sha256) ||
      selector.plan_sha256 !== digest(Buffer.from(controllerJson(plan))) ||
      plan.archive_manifest_sha256 !== selector.archive_manifest_sha256 ||
      plan.successor_payload_manifest_sha256 !== selector.payload_manifest_sha256 ||
      plan.authorization_sha256 !== digest(Buffer.from(controllerJson(authorization)))
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair authority is invalid.');
  };

  const checkRepairApproval = () => {
    if (
      authorization.outcome !== 'approved' ||
      decision.outcome !== 'approved' ||
      !authorization.pointer?.trim() ||
      authorization.old_generation !== plan.parent_cutover_id ||
      authorization.old_selector_sha256 !== plan.parent_selector_sha256 ||
      authorization.old_payload_manifest_sha256 !== plan.parent_payload_manifest_sha256 ||
      authorization.old_launcher_sha256 !== plan.parent_launcher_sha256 ||
      authorization.new_payload_manifest_sha256 !== plan.successor_payload_manifest_sha256 ||
      authorization.new_launcher_sha256 !== plan.successor_launcher_sha256
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair authority is invalid.');
  };

  const checkRepairCommit = () => {
    if (
      decision.plan_sha256 !== selector.plan_sha256 ||
      decision.authorization_sha256 !== plan.authorization_sha256 ||
      decision.selector_intent_sha256 !== selectorIntentDigest(selector) ||
      selector.activation_decision_sha256 !== digest(Buffer.from(controllerJson(decision))) ||
      commit.plan_sha256 !== selector.plan_sha256 ||
      commit.decision_sha256 !== selector.activation_decision_sha256 ||
      commit.selector_sha256 !== selectorSha
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair authority is invalid.');
  };

  checkRepairIdentity();
  checkRepairDigests();
  checkRepairApproval();
  checkRepairCommit();

  verifyRepairReviews(projectRoot, selector.generation, authorization.evidence);
  verifyRepairParent(projectRoot, generationRoot, selector, plan);
  verifyRepairPayload(projectRoot, generationRoot, plan, skipInstalledBundle);
  verifyRepairRelease(generationRoot, selector, selectorSha, plan.operator);
}

type RepairPlan = Record<
  | 'parent_cutover_id'
  | 'parent_selector_sha256'
  | 'parent_payload_manifest_sha256'
  | 'successor_payload_manifest_sha256'
  | 'parent_launcher_sha256'
  | 'successor_launcher_sha256',
  string
>;

function verifyRepairReviews(projectRoot: string, generation: string, evidence: CanonicalJsonValue) {
  if (!boundaryHasEvidenceKinds(evidence, ['assurance', 'correctness', 'security']))
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair review bindings are invalid.');
  const evidencePaths = new Set();

  for (const entry of evidence) {
    if (
      !allStringFields(entry, ['kind', 'path', 'sha256', 'status']) ||
      entry.status !== 'passed' ||
      !SHA256_HEX.test(entry.sha256) ||
      !validReviewPath(entry.path, generation) ||
      evidencePaths.has(entry.path) ||
      digest(regularFile(path.join(projectRoot, ...entry.path.split('/')))) !== entry.sha256
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair review bindings are invalid.');
    evidencePaths.add(entry.path);
  }
}

function matchesCutoverPlan(
  record: Record<string, CanonicalJsonValue>,
  parent: { generation: string; plan_sha256: string },
) {
  return record.cutover_id === parent.generation && record.plan_sha256 === parent.plan_sha256;
}

function verifyRepairParent(
  projectRoot: string,
  generationRoot: string,
  selector: ActiveRuntimeSelectorRecord,
  plan: RepairPlan,
) {
  const parent = readControllerRecord(path.join(generationRoot, 'parent-selector.v1.json'), 'ActiveRuntimeSelector/v1');
  const parentRoot = path.join(projectRoot, '.agent', 'cutover', plan.parent_cutover_id);
  checkedDirectory(parentRoot);

  const parentCommit = readControllerRecord(
    path.join(parentRoot, 'selector-commit.json'),
    'VidaPreparedSelectorCommit/v1',
  );

  const parentDecision = readControllerRecord(
    path.join(parentRoot, 'activation-decision.v1.json'),
    'VidaCutoverActivationDecision/v1',
  );

  const parentJournal = readControllerRecord(
    path.join(parentRoot, 'prepared-install.json'),
    'VidaPreparedInstallJournal/v1',
  );

  const parentReady = readControllerRecord(path.join(parentRoot, 'install-ready.json'), 'VidaPreparedInstallReady/v1');

  const parentLock = readControllerRecord(
    path.join(parentRoot, 'maintenance-lock.released.v1.json'),
    'VidaCutoverMaintenanceLock/v1',
  );

  const parentRelease = readControllerRecord(
    path.join(parentRoot, 'maintenance-release.v1.json'),
    'VidaCutoverMaintenanceRelease/v1',
  );

  const parentCutoff = readControllerRecord(
    path.join(parentRoot, 'cutoff-witness.json'),
    'VidaNewWorkCutoffWitness/v1',
  );

  const parentSha = digest(Buffer.from(controllerJson(parent)));
  const { activation_decision_sha256: _parentDecisionHash, ...parentIntent } = parent;
  const parentEvidenceKinds = cutoverEvidenceKinds;

  if (
    !allStringFields(parent, [
      'schema',
      'generation',
      'runtime',
      'bundle_root',
      'config_path',
      'archive_manifest_sha256',
      'plan_sha256',
      'payload_manifest_sha256',
      'state_policy',
      'activation_decision_sha256',
    ]) ||
    !allStringFields(parentCommit, [
      'schema',
      'cutover_id',
      'plan_sha256',
      'activation_decision_sha256',
      'selector_sha256',
    ]) ||
    !exactStringFields(
      parentDecision,
      [
        'schema',
        'actor',
        'cutover_id',
        'evidence',
        'outcome',
        'payload_manifest_sha256',
        'plan_sha256',
        'pointer',
        'selector_intent_sha256',
      ],
      [
        'schema',
        'actor',
        'cutover_id',
        'outcome',
        'payload_manifest_sha256',
        'plan_sha256',
        'pointer',
        'selector_intent_sha256',
      ],
    ) ||
    !allStringFields(parentJournal, [
      'schema',
      'cutover_id',
      'plan_sha256',
      'archive_manifest_sha256',
      'payload_manifest_sha256',
      'archive_scope',
      'state_policy',
      'status',
    ]) ||
    !allStringFields(parentReady, ['schema', 'cutover_id', 'plan_sha256', 'archive_scope', 'state_policy', 'status']) ||
    !exactStringFields(
      parentLock,
      [
        'schema',
        'cutover_id',
        'operator',
        'attestation',
        'archive_manifest_sha256',
        'plan_sha256',
        'payload_manifest_sha256',
        'expected_file_count',
        'archive_manifest',
        'plan',
        'state_policy',
        'activation_decision_path',
        'activation_decision_sha256',
      ],
      [
        'schema',
        'cutover_id',
        'operator',
        'attestation',
        'archive_manifest_sha256',
        'plan_sha256',
        'payload_manifest_sha256',
        'activation_decision_path',
        'activation_decision_sha256',
        'state_policy',
      ],
    ) ||
    !allStringFields(parentRelease, ['schema', 'cutover_id', 'operator', 'lock_sha256', 'status']) ||
    !exactStringFields(
      parentCutoff,
      ['schema', 'generation', 'selector_sha256', 'first_admitted_work_attempt'],
      ['schema', 'generation', 'selector_sha256'],
    ) ||
    !exactKeys(parentDecision.evidence, parentEvidenceKinds)
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair parent authority is invalid.');

  const checkParentSelector = () => {
    if (
      parentSha !== plan.parent_selector_sha256 ||
      parent.generation !== plan.parent_cutover_id ||
      parent.runtime !== 'vida-agent' ||
      parent.bundle_root !== 'vida-agent' ||
      parent.config_path !== 'agent-runtime.config.v1.yaml' ||
      parent.archive_manifest_sha256 !== selector.archive_manifest_sha256 ||
      parent.payload_manifest_sha256 !== plan.parent_payload_manifest_sha256
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair parent authority is invalid.');
  };

  const checkParentDecision = () => {
    if (
      !matchesCutoverPlan(parentCommit, parent) ||
      parentCommit.selector_sha256 !== parentSha ||
      parentCommit.activation_decision_sha256 !== parent.activation_decision_sha256 ||
      digest(Buffer.from(controllerJson(parentDecision))) !== parent.activation_decision_sha256 ||
      parentDecision.outcome !== 'approved' ||
      !matchesCutoverPlan(parentDecision, parent) ||
      parentDecision.payload_manifest_sha256 !== parent.payload_manifest_sha256 ||
      parentDecision.selector_intent_sha256 !== digest(Buffer.from(controllerJson(parentIntent)))
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair parent authority is invalid.');
  };

  const checkParentInstall = () => {
    if (
      !matchesCutoverPlan(parentJournal, parent) ||
      parentJournal.payload_manifest_sha256 !== parent.payload_manifest_sha256 ||
      parentJournal.archive_manifest_sha256 !== parent.archive_manifest_sha256 ||
      parentJournal.state_policy !== parent.state_policy ||
      parentJournal.status !== 'installing' ||
      !matchesCutoverPlan(parentReady, parent) ||
      parentReady.state_policy !== parent.state_policy ||
      parentReady.status !== 'ready_for_selector'
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair parent authority is invalid.');
  };

  const checkParentLock = () => {
    if (
      !matchesCutoverPlan(parentLock, parent) ||
      parentLock.archive_manifest_sha256 !== parent.archive_manifest_sha256 ||
      parentLock.payload_manifest_sha256 !== parent.payload_manifest_sha256 ||
      parentLock.attestation !== 'old_runtime_quiesced' ||
      parentLock.state_policy !== parent.state_policy ||
      !isRepairParentLockBound(parentLock, parent) ||
      parentLock.activation_decision_path !== `.agent/cutover/${parent.generation}/activation-decision.v1.json` ||
      parentLock.activation_decision_sha256 !== parent.activation_decision_sha256
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair parent authority is invalid.');
  };

  const checkParentRelease = () => {
    if (
      parentRelease.cutover_id !== parent.generation ||
      parentRelease.operator !== parentLock.operator ||
      parentRelease.lock_sha256 !== digest(Buffer.from(controllerJson(parentLock))) ||
      parentRelease.status !== 'released_by_explicit_operator_action' ||
      parentCutoff.generation !== parent.generation ||
      parentCutoff.selector_sha256 !== parentSha ||
      parentCutoff.first_admitted_work_attempt !== null ||
      pathExists(path.join(parentRoot, 'maintenance-lock.v1.json')) ||
      pathExists(path.join(parentRoot, 'cutoff-witness.lock'))
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair parent authority is invalid.');
  };

  checkParentSelector();
  checkParentDecision();
  checkParentInstall();
  checkParentLock();
  checkParentRelease();

  verifyParentEvidence(projectRoot, parent.generation, parentDecision.evidence, parentEvidenceKinds);
}

function verifyParentEvidence(
  projectRoot: string,
  generation: string,
  evidence: Record<string, CanonicalJsonValue>,
  parentEvidenceKinds: string[],
) {
  for (const kind of parentEvidenceKinds) {
    const item = runRecordField(evidence, kind, fail);

    if (
      !allStringFields(item, ['actor', 'path', 'pointer', 'sha256', 'status']) ||
      item.status !== 'passed' ||
      !SHA256_HEX.test(item.sha256) ||
      !item.actor ||
      !item.pointer ||
      !validReviewPath(item.path, generation) ||
      digest(regularFile(path.join(projectRoot, ...item.path.split('/')))) !== item.sha256
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair parent evidence is invalid.');
  }
}

function verifyRepairPayload(
  projectRoot: string,
  generationRoot: string,
  plan: RepairPlan,
  skipInstalledBundle: boolean,
) {
  const parentManifest = readBoundManifest(
    path.join(generationRoot, 'parent-payload.manifest.v1.json'),
    plan.parent_payload_manifest_sha256,
  );

  const successorManifest = readBoundManifest(
    path.join(generationRoot, 'successor-payload.manifest.v1.json'),
    plan.successor_payload_manifest_sha256,
  );

  if (
    parentManifest.files.size !== successorManifest.files.size ||
    [...successorManifest.files].some(
      ([relative, entry]) =>
        !parentManifest.files.has(relative) ||
        (relative !== 'vida-agent/bin/run.mjs' && parentManifest.files.get(relative)?.sha256 !== entry.sha256),
    ) ||
    parentManifest.files.get('vida-agent/bin/run.mjs')?.sha256 !== plan.parent_launcher_sha256 ||
    successorManifest.files.get('vida-agent/bin/run.mjs')?.sha256 !== plan.successor_launcher_sha256 ||
    JSON.stringify({ ...parentManifest.manifest, files: [] }) !==
      JSON.stringify({ ...successorManifest.manifest, files: [] })
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair payload delta is invalid.');

  if (skipInstalledBundle) return;

  for (const [relative, entry] of successorManifest.files) {
    // Root integration outputs can change through governed work after the repair;
    // the installed bundle remains immutable admission authority.

    if (!relative.startsWith('vida-agent/')) continue;
    verifyInstalledEntry(projectRoot, relative, entry, 'repair');
  }
}

function verifyRepairRelease(
  generationRoot: string,
  selector: ActiveRuntimeSelectorRecord,
  selectorSha: string,
  operator: string,
) {
  const lockPath = path.join(generationRoot, 'maintenance-lock.v1.json');

  if (pathExists(lockPath)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Launcher repair maintenance is still active.');

  const lock = readControllerRecord(
    path.join(generationRoot, 'maintenance-lock.released.v1.json'),
    'VidaActiveLauncherRepairMaintenance/v1',
  );

  const release = readControllerRecord(
    path.join(generationRoot, 'maintenance-release.v1.json'),
    'VidaActiveLauncherRepairRelease/v1',
  );

  const cutoff = readControllerRecord(path.join(generationRoot, 'cutoff-witness.json'), 'VidaNewWorkCutoffWitness/v1');

  if (
    !exactKeys(lock, ['schema', 'repair_id', 'operator', 'plan_sha256', 'decision_sha256', 'selector_sha256']) ||
    !exactKeys(release, ['schema', 'repair_id', 'operator', 'lock_sha256', 'status']) ||
    !exactKeys(cutoff, ['schema', 'generation', 'selector_sha256', 'first_admitted_work_attempt'])
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair release proof is invalid.');

  const checkCutoff = () => {
    if (
      cutoff.generation !== selector.generation ||
      cutoff.selector_sha256 !== selectorSha ||
      !(
        cutoff.first_admitted_work_attempt === null ||
        (isStringValue(cutoff.first_admitted_work_attempt) && cutoff.first_admitted_work_attempt.length > 0)
      ) ||
      pathExists(path.join(generationRoot, 'cutoff-witness.lock'))
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair release proof is invalid.');
  };

  const checkRelease = () => {
    if (
      lock.repair_id !== selector.generation ||
      lock.operator !== operator ||
      lock.plan_sha256 !== selector.plan_sha256 ||
      lock.decision_sha256 !== selector.activation_decision_sha256 ||
      lock.selector_sha256 !== selectorSha ||
      release.repair_id !== selector.generation ||
      release.operator !== lock.operator ||
      release.status !== 'released_by_explicit_operator_action' ||
      release.lock_sha256 !== digest(Buffer.from(controllerJson(lock)))
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair release proof is invalid.');
  };

  checkCutoff();
  checkRelease();
}

/** @param {string} projectRoot @param {string} relative @returns {Buffer} */
function readForwardDocumentationEvidence(projectRoot: string, relative: string): Buffer {
  if (
    !isStringValue(relative) ||
    relative.includes('\\') ||
    path.isAbsolute(relative) ||
    relative.split('/').some((part) => !part || part === '.' || part === '..' || part.includes(':'))
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward documentation evidence path invalid.');
  let at = projectRoot;

  for (const part of relative.split('/').slice(0, -1)) {
    at = path.join(at, part);
    checkedDirectory(at);
  }

  const bytes = regularFile(path.join(at, path.basename(relative)), {
    maximumBytes: 16 * 1024 * 1024,
    message: 'Forward documentation evidence exceeds bound.',
  });

  if (bytes.length > 16 * 1024 * 1024)
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward documentation evidence exceeds bound.');

  return bytes;
}

/** @param {string} projectRoot @param {string} generationRelative @param {ForwardUpdatePlan} plan @param {ForwardUpdateAuthorization} authorization @param {string} relative @param {{manifest: Record<string, CanonicalJsonValue>, files: Map<string, PreparedPayloadEntry>}} oldManifest @param {{manifest: Record<string, CanonicalJsonValue>, files: Map<string, PreparedPayloadEntry>}} newManifest @param {(file: string) => Buffer} read @returns {void} */
function verifyCurrentForwardDocumentationAuthority(
  projectRoot: string,
  generationRelative: string,
  plan: ForwardUpdatePlan,
  authorization: ForwardUpdateAuthorization,
  relative: string,
  oldManifest: { manifest: Record<string, CanonicalJsonValue>; files: Map<string, PreparedPayloadEntry> },
  newManifest: { manifest: Record<string, CanonicalJsonValue>; files: Map<string, PreparedPayloadEntry> },
  read: (file: string) => Buffer,
): void {
  const authority = readCurrentForwardDocumentationAuthority(projectRoot, generationRelative, read);
  verifyForwardDocumentationReceipt(authority, plan, () =>
    read(generationRelative + '/forward-journal.v1.jsonl').toString('utf8'),
  );

  const identity = verifySelectedForwardPolicyProof({
    operationBytes: authority.operationBytes,
    baselineBytes: authority.baselineBytes,
    closeoutBytes: authority.closeoutBytes,
    changelogBytes: read(authority.changelogPath),
    scopeBytes: read('.agent/work/' + authority.baseline.work_id + '/scope.json'),
    priorFiles: [...oldManifest.files].map(([file, entry]) => ({ ...entry, path: file })),
    successorFiles: [...newManifest.files].map(([file, entry]) => ({ ...entry, path: file })),
    operationId: plan.operation_id,
    parentSelectorDigest: plan.parent_selector_sha256,
    parentManifestDigest: plan.old_payload_manifest_sha256,
    successorManifestDigest: plan.new_payload_manifest_sha256,
    intentDigest: digest(Buffer.from(controllerJson(plan))),
    authorizationDigest: digest(Buffer.from(controllerJson(authorization))),
    changes: plan.changed,
  });

  if (identity !== relative) throw Error('leaf canonical identity differs');
}

/** @param {string} projectRoot @param {string} generationRelative @param {(file: string) => Buffer} read @returns {{receiptPath: string, receipt: Record<string, unknown>, baselineBytes: Buffer, baseline: ReturnType<typeof parseForwardClearCheckpoint>, operationBytes: Buffer, operation: ReturnType<typeof parseDocumentationPolicyTransitionEnvelope>, closeoutBytes: Buffer, changelogPath: string, targetSha256: string}} */
function readCurrentForwardDocumentationAuthority(
  projectRoot: string,
  generationRelative: string,
  read: (file: string) => Buffer,
) {
  const receiptPath = generationRelative + '/documentation-forward.v1.json';
  const receipt = readControllerRecord(path.join(projectRoot, receiptPath), 'VidaForwardLifecycleClearBinding/v1');
  const baselinePath = receipt.baseline_path;

  if (!isStringValue(baselinePath)) throw Error('leaf baseline path is invalid');

  const baselineBytes = read(baselinePath),
    baseline = parseForwardClearCheckpoint(baselineBytes);

  const baselineWorkId = requireRunString(baseline.work_id, 'leaf baseline work id is invalid');
  assertForwardDocumentationBaselinePath(baselinePath, baselineWorkId);
  const operationBytes = read('.agent/work/' + baselineWorkId + '/documentation-policy-transition.v1.json');
  const operation = parseDocumentationPolicyTransitionEnvelope(operationBytes);
  const closeoutPath = readForwardDocumentationCloseoutPath(operation.closeout, baselineWorkId);
  const closeoutBytes = read(closeoutPath);
  const transition = operation.plan;

  if (!isRecord(transition) || !isRecord(transition.source_admission)) throw Error('leaf transition plan is invalid');
  const changelogPath = requireRunString(transition.changelog_path, 'leaf changelog path is invalid');
  const targetSha256 = requireRunString(transition.source_admission.target_sha256, 'leaf target digest is invalid');

  return {
    receiptPath,
    receipt,
    baselineBytes,
    baseline,
    operationBytes,
    operation,
    closeoutBytes,
    changelogPath,
    targetSha256,
  };
}

/** @param {unknown} value @param {string} message @returns {string} */
function requireRunString(value: unknown, message: string): string {
  if (!isStringValue(value)) throw Error(message);

  return value;
}

/** @param {string} baselinePath @param {string} workId @returns {void} */
function assertForwardDocumentationBaselinePath(baselinePath: string, workId: string): void {
  if (
    !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(workId) ||
    !baselinePath.startsWith('.agent/work/' + workId + '/documentation-baseline-')
  )
    throw Error('leaf baseline work path differs');
}

/** @param {unknown} closeout @param {string} workId @returns {string} */
function readForwardDocumentationCloseoutPath(closeout: unknown, workId: string): string {
  const closeoutPath = isRecord(closeout) ? closeout.path : undefined;

  if (!isStringValue(closeoutPath) || !closeoutPath.startsWith('.agent/work/' + workId + '/documentation-closeout-'))
    throw Error('leaf closeout work path differs');

  return closeoutPath;
}

/** @param {ReturnType<typeof readCurrentForwardDocumentationAuthority>} authority @param {ForwardUpdatePlan} plan @param {() => string} readJournal @returns {void} */
function verifyForwardDocumentationReceipt(
  authority: ReturnType<typeof readCurrentForwardDocumentationAuthority>,
  plan: ForwardUpdatePlan,
  readJournal: () => string,
): void {
  // SAFETY: parseForwardJournal JSON.parses each line behind an isRecord gate (canonical encoding); events are digest-bound downstream against plan/authority digests, and the producer's isRecord gate cannot narrow to canonical, so assert at this single producer bridge.
  const journal = parseForwardJournal(readJournal()) as Record<string, CanonicalJsonValue>[];
  const proof = journal.filter((event) => event.phase === 'documentation_closeout_verified');
  const proofEvent = proof.length === 1 ? proof[0] : undefined;

  if (!isForwardDocumentationReceiptBound(proofEvent, authority, plan))
    throw Error('leaf forward journal/receipt differs');
}

/** @param {Record<string, CanonicalJsonValue> | undefined} event @param {ReturnType<typeof readCurrentForwardDocumentationAuthority>} authority @param {ForwardUpdatePlan} plan @returns {boolean} */
function isForwardDocumentationReceiptBound(
  event: Record<string, CanonicalJsonValue> | undefined,
  authority: ReturnType<typeof readCurrentForwardDocumentationAuthority>,
  plan: ForwardUpdatePlan,
): boolean {
  return isForwardDocumentationEventBound(event, authority, plan) && isForwardDocumentationRecordBound(authority, plan);
}

/** @param {Record<string, CanonicalJsonValue> | undefined} event @param {ReturnType<typeof readCurrentForwardDocumentationAuthority>} authority @param {ForwardUpdatePlan} plan @returns {boolean} */
function isForwardDocumentationEventBound(
  event: Record<string, CanonicalJsonValue> | undefined,
  authority: ReturnType<typeof readCurrentForwardDocumentationAuthority>,
  plan: ForwardUpdatePlan,
): boolean {
  return (
    Boolean(event) &&
    event?.schema === 'VidaForwardUpdateEvent/v1' &&
    event.operation_id === plan.operation_id &&
    event.lock_sha256 === digest(Buffer.from(controllerJson(plan))) &&
    event.receipt_path === authority.receiptPath &&
    event.closeout_sha256 === digest(authority.closeoutBytes)
  );
}

/** @param {ReturnType<typeof readCurrentForwardDocumentationAuthority>} authority @param {ForwardUpdatePlan} plan @returns {boolean} */
function isForwardDocumentationRecordBound(
  authority: ReturnType<typeof readCurrentForwardDocumentationAuthority>,
  plan: ForwardUpdatePlan,
): boolean {
  return (
    authority.receipt.operation_id === plan.operation_id &&
    authority.receipt.baseline_digest === authority.baseline.digest &&
    authority.receipt.policy_sha256 === authority.targetSha256 &&
    authority.receipt.parent_manifest_sha256 === plan.old_payload_manifest_sha256 &&
    authority.receipt.successor_manifest_sha256 === plan.new_payload_manifest_sha256
  );
}

/**
 * @param {string} projectRoot
 * @param {string} generationRoot
 * @param {ForwardUpdatePlan} plan
 * @param {ForwardUpdateAuthorization} authorization
 * @param {string} relative
 * @param {boolean} historical
 * @param {{manifest: Record<string, CanonicalJsonValue>, files: Map<string, PreparedPayloadEntry>}} oldManifest
 * @param {{manifest: Record<string, CanonicalJsonValue>, files: Map<string, PreparedPayloadEntry>}} newManifest
 * @returns {void}
 */
function forwardPolicyAuthority(
  projectRoot: string,
  generationRoot: string,
  plan: ForwardUpdatePlan,
  authorization: ForwardUpdateAuthorization,
  relative: string,
  historical: boolean,
  oldManifest: { manifest: Record<string, CanonicalJsonValue>; files: Map<string, PreparedPayloadEntry> },
  newManifest: { manifest: Record<string, CanonicalJsonValue>; files: Map<string, PreparedPayloadEntry> },
): void {
  /** @param {string} file @returns {Buffer} */
  const read = (file: string) => readForwardDocumentationEvidence(projectRoot, file);
  const generationRelative = path.relative(projectRoot, generationRoot).split(path.sep).join('/');

  try {
    if (!historical) {
      verifyCurrentForwardDocumentationAuthority(
        projectRoot,
        generationRelative,
        plan,
        authorization,
        relative,
        oldManifest,
        newManifest,
        read,
      );

      return;
    }

    verifyHistoricalPolicy(projectRoot, plan, relative, read);
  } catch (error) {
    fail(
      'GAP-VIDA-RUN-SELECTOR-001',
      'Forward policy proof invalid: ' + (error instanceof Error ? error.message : String(error)),
    );
  }
}

type PolicyReader = (file: string) => Buffer;

function readPolicyCheckpoints(projectRoot: string, work: string, read: PolicyReader) {
  const workRoot = '.agent/work/' + work;
  checkedDirectory(path.join(projectRoot, '.agent'));
  checkedDirectory(path.join(projectRoot, '.agent/work'));
  checkedDirectory(path.join(projectRoot, workRoot));

  const names = readdirSync(path.join(projectRoot, workRoot)).filter((file) =>
    /^documentation-(baseline|closeout)-[0-9]{4}\.v1\.json$/.test(file),
  );

  if (names.length > 256) throw Error('committed checkpoint inventory exceeds bound');

  return names.flatMap((name) => {
    try {
      const bytes = read(workRoot + '/' + name);

      return [{ path: workRoot + '/' + name, bytes, record: parseForwardClearCheckpoint(bytes) }];
    } catch {
      return [];
    }
  });
}

function verifyHistoricalPolicy(projectRoot: string, plan: ForwardUpdatePlan, relative: string, read: PolicyReader) {
  // Only recursive committed-parent traversal reaches this observational path.
  // Current identity locates retained events; old rights/configuration are not reinterpreted.

  const identity = parseForwardPolicyIdentity(read(relative), relative);

  if (!isStringValue(identity.changelog_path)) throw Error('committed policy changelog path is invalid');
  const lines = read(identity.changelog_path).toString('utf8').trim().split('\n');

  const parsed = lines.map((line) => ({
    bytes: Buffer.from(line + '\n'),
    event: parseForwardDocumentationEvent(Buffer.from(line)),
  }));

  const change = plan.changed.find((entry) => entry.path === relative);

  if (!change) throw Error('committed policy change is missing');

  const policies = parsed.filter(
    ({ event }) =>
      event.operation === 'finalize' &&
      event.path_before === relative &&
      event.path_after === relative &&
      event.before_sha256 === change.old_sha256 &&
      event.after_sha256 === change.new_sha256,
  );

  if (policies.length !== 1) throw Error('committed policy event missing or ambiguous');
  const policy = policies[0];

  if (!policy) throw Error('committed policy event missing');
  const policyWork = policy.event.work_id;

  if (!isStringValue(policyWork)) throw Error('committed event work is invalid');
  const work = policyWork;

  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(work)) throw Error('committed event work invalid');

  const checkpoints = readPolicyCheckpoints(projectRoot, work, read);

  const documents = parsed.filter(
    ({ event }) =>
      event.work_id === work &&
      event.source_revision === policy.event.source_revision &&
      event.path_after !== relative &&
      plan.changed.some(
        (entry) =>
          entry.path === event.path_after &&
          entry.old_sha256 === event.before_sha256 &&
          entry.new_sha256 === event.after_sha256,
      ),
  );

  requireUniquePolicyProof(checkpoints, policy.bytes, documents, plan, relative);
}

function requireUniquePolicyProof(
  checkpoints: ReturnType<typeof readPolicyCheckpoints>,
  policyBytes: Buffer,
  documents: readonly { bytes: Buffer }[],
  plan: ForwardUpdatePlan,
  relative: string,
) {
  const closeouts = Map.groupBy(
    checkpoints.filter(({ record }) => record.phase === 'closeout'),
    ({ record }) => record.baseline_digest,
  );

  let matches = 0;

  for (const baseline of checkpoints.filter((entry) => entry.record.phase === 'baseline'))
    for (const closeout of closeouts.get(baseline.record.digest) ?? [])
      for (const document of documents) {
        try {
          if (
            verifyCommittedParentPolicyProof({
              baselineBytes: baseline.bytes,
              closeoutBytes: closeout.bytes,
              baselinePath: baseline.path,
              policyEventBytes: policyBytes,
              documentEventBytes: document.bytes,
              changes: plan.changed,
            }) === relative
          )
            matches += 1;
        } catch {
          /* An unrelated checkpoint is not a substitute for the exact committed byte pair. */
        }

        if (matches > 1) throw Error('committed policy event/CLEAR closure missing or ambiguous');
      }

  if (matches !== 1) throw Error('committed policy event/CLEAR closure missing or ambiguous');
}

/**
 * @param {string} projectRoot
 * @param {ActiveRuntimeSelectorRecord} selector
 * @param {string} selectorSha
 * @param {string} generationRoot
 * @param {boolean} [skipInstalledBundle]
 * @param {Set<string>} [seen]
 * @returns {Record<string, CanonicalJsonValue> | null}
 */
export function forwardUpdateAuthority(
  projectRoot: string,
  selector: ActiveRuntimeSelectorRecord,
  selectorSha: string,
  generationRoot: string,
  skipInstalledBundle: boolean = false,
  seen: Set<string> = new Set(),
): Record<string, CanonicalJsonValue> | null {
  if (seen.has(selector.generation) || seen.size >= 8)
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward parent chain cycles or exceeds bound.');
  seen.add(selector.generation);

  const { plan, authorization, parent } = readForwardProof(generationRoot, selector, selectorSha);

  verifyForwardLineage(projectRoot, selector, plan, authorization, parent, seen);

  const oldManifest = readBoundManifest(
    path.join(generationRoot, 'parent-payload.manifest.v1.json'),
    plan.old_payload_manifest_sha256,
  );

  const newManifest = readBoundManifest(
    path.join(generationRoot, 'successor-payload.manifest.v1.json'),
    plan.new_payload_manifest_sha256,
  );

  verifyManifestRetirement(plan, oldManifest, newManifest);
  const preserved = verifyPreservedOutput(plan, oldManifest, newManifest);

  verifyForwardChanges({
    projectRoot,
    generationRoot,
    plan,
    authorization,
    skipInstalledBundle,
    historical: skipInstalledBundle && seen.size > 1,
    oldManifest,
    newManifest,
  });

  if (!skipInstalledBundle)
    installedBundleInventory(
      projectRoot,
      new Set([...newManifest.files.keys()].filter((item) => item.startsWith('vida-agent/'))),
    );

  return skipInstalledBundle ? null : preserved;
}

type BoundManifest = ReturnType<typeof readBoundManifest>;

function readForwardProof(generationRoot: string, selector: ActiveRuntimeSelectorRecord, selectorSha: string) {
  const plan = readControllerRecord(
    path.join(generationRoot, 'forward-intent.v1.json'),
    'VidaForwardUpdateMaintenance/v1',
  );

  const authorization = readControllerRecord(
    path.join(generationRoot, 'forward-authorization.v1.json'),
    'VidaForwardUpdateAuthorization/v1',
  );

  const decision = readControllerRecord(
    path.join(generationRoot, 'forward-decision.v1.json'),
    'VidaForwardUpdateDecision/v1',
  );

  const commit = readControllerRecord(
    path.join(generationRoot, 'forward-selector-commit.v1.json'),
    'VidaForwardUpdateSelectorCommit/v1',
  );

  const parent = readControllerRecord(path.join(generationRoot, 'parent-selector.v1.json'), 'ActiveRuntimeSelector/v1');

  const lock = readControllerRecord(
    path.join(generationRoot, 'maintenance-lock.released.v1.json'),
    'VidaForwardUpdateMaintenance/v1',
  );

  const release = readControllerRecord(
    path.join(generationRoot, 'maintenance-release.v1.json'),
    'VidaForwardUpdateRelease/v1',
  );

  const cutoff = readControllerRecord(path.join(generationRoot, 'cutoff-witness.json'), 'VidaNewWorkCutoffWitness/v1');

  if (
    !exactStringFields(
      plan,
      [
        'schema',
        'operation_id',
        'operator',
        'parent_generation',
        'parent_selector_sha256',
        'parent_cutoff_sha256',
        'first_admitted_work_attempt',
        'old_payload_manifest_sha256',
        'new_payload_manifest_sha256',
        'changed',
        'preserved_mutable_outputs',
      ],
      [
        'schema',
        'operation_id',
        'operator',
        'parent_generation',
        'parent_selector_sha256',
        'parent_cutoff_sha256',
        'old_payload_manifest_sha256',
        'new_payload_manifest_sha256',
      ],
    ) ||
    !exactStringFields(
      authorization,
      ['schema', 'operation_id', 'operator', 'outcome', 'pointer', 'plan_sha256', 'evidence'],
      ['schema', 'operation_id', 'operator', 'outcome', 'pointer', 'plan_sha256'],
    ) ||
    !allStringFields(decision, [
      'schema',
      'operation_id',
      'operator',
      'plan_sha256',
      'authorization_sha256',
      'selector_intent_sha256',
      'outcome',
    ]) ||
    !allStringFields(commit, ['schema', 'operation_id', 'plan_sha256', 'decision_sha256', 'selector_sha256']) ||
    !allStringFields(release, ['schema', 'operation_id', 'operator', 'lock_sha256', 'status']) ||
    !exactStringFields(
      cutoff,
      ['schema', 'generation', 'selector_sha256', 'first_admitted_work_attempt'],
      ['schema', 'generation', 'selector_sha256'],
    )
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update proof is invalid.');

  const checkForwardIdentity = () => {
    if (
      !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(plan.operation_id) ||
      !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(plan.operator) ||
      plan.operation_id !== selector.generation ||
      plan.operation_id === plan.parent_generation ||
      authorization.operation_id !== plan.operation_id ||
      authorization.operator !== plan.operator ||
      authorization.outcome !== 'approved' ||
      !authorization.pointer?.trim() ||
      authorization.plan_sha256 !== selector.plan_sha256
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update proof is invalid.');
  };

  const checkForwardDecision = () => {
    if (
      decision.operation_id !== plan.operation_id ||
      decision.operator !== plan.operator ||
      decision.plan_sha256 !== selector.plan_sha256 ||
      decision.outcome !== 'approved' ||
      decision.authorization_sha256 !== digest(Buffer.from(controllerJson(authorization)))
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update proof is invalid.');
  };

  const checkForwardCommit = () => {
    if (
      commit.operation_id !== plan.operation_id ||
      commit.plan_sha256 !== selector.plan_sha256 ||
      commit.decision_sha256 !== selector.activation_decision_sha256 ||
      commit.selector_sha256 !== selectorSha ||
      release.operation_id !== plan.operation_id ||
      release.operator !== plan.operator ||
      release.lock_sha256 !== digest(Buffer.from(controllerJson(lock))) ||
      release.status !== 'released_by_explicit_operator_action'
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update proof is invalid.');
  };

  const checkForwardDigests = () => {
    if (
      digest(Buffer.from(controllerJson(plan))) !== selector.plan_sha256 ||
      digest(Buffer.from(controllerJson(decision))) !== selector.activation_decision_sha256 ||
      decision.selector_intent_sha256 !== selectorIntentDigest(selector) ||
      !SHA256_HEX.test(plan.parent_selector_sha256) ||
      !SHA256_HEX.test(plan.parent_cutoff_sha256) ||
      !SHA256_HEX.test(plan.old_payload_manifest_sha256) ||
      !SHA256_HEX.test(plan.new_payload_manifest_sha256)
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update proof is invalid.');
  };

  const checkForwardCutoff = () => {
    if (
      selector.payload_manifest_sha256 !== plan.new_payload_manifest_sha256 ||
      selector.archive_manifest_sha256 !== parent.archive_manifest_sha256 ||
      selector.state_policy !== 'forward_only_preserve_work' ||
      lock.operation_id !== plan.operation_id ||
      !Buffer.from(controllerJson(lock)).equals(Buffer.from(controllerJson(plan))) ||
      pathExists(path.join(generationRoot, 'maintenance-lock.v1.json')) ||
      cutoff.generation !== selector.generation ||
      cutoff.selector_sha256 !== selectorSha ||
      cutoff.first_admitted_work_attempt !== plan.first_admitted_work_attempt
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update proof is invalid.');
  };

  checkForwardIdentity();
  checkForwardDecision();
  checkForwardCommit();
  checkForwardDigests();
  checkForwardCutoff();
  requireForwardUpdatePlan(plan);
  requireForwardUpdateAuthorization(authorization);
  requireForwardParentSelector(parent);
  requireForwardReviewEvidence(authorization.evidence);

  return { plan, authorization, parent };
}

function verifyForwardLineage(
  projectRoot: string,
  selector: ActiveRuntimeSelectorRecord,
  plan: ForwardUpdatePlan,
  authorization: ForwardUpdateAuthorization,
  parent: ActiveRuntimeSelectorRecord,
  seen: Set<string>,
) {
  try {
    verifyForwardReviewSet(projectRoot, selector.generation, authorization.plan_sha256, authorization.evidence);
  } catch {
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward review evidence is invalid.');
  }

  const parentRoot = path.join(projectRoot, '.agent', 'cutover', plan.parent_generation);
  checkedDirectory(parentRoot);

  const parentCutoff = readControllerRecord(
    path.join(parentRoot, 'cutoff-witness.json'),
    'VidaNewWorkCutoffWitness/v1',
  );

  if (
    parent.generation !== plan.parent_generation ||
    digest(Buffer.from(controllerJson(parent))) !== plan.parent_selector_sha256 ||
    parent.payload_manifest_sha256 !== plan.old_payload_manifest_sha256 ||
    digest(regularFile(path.join(parentRoot, 'cutoff-witness.json'))) !== plan.parent_cutoff_sha256 ||
    parentCutoff.first_admitted_work_attempt !== plan.first_admitted_work_attempt
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward parent selector or cutoff drift.');
  const parentForward = pathExists(path.join(parentRoot, 'forward-intent.v1.json'));
  const parentRepair = pathExists(path.join(parentRoot, 'repair-plan.v1.json'));

  if (parentForward === parentRepair) fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward parent authority type is ambiguous.');

  if (parentForward) forwardUpdateAuthority(projectRoot, parent, plan.parent_selector_sha256, parentRoot, true, seen);
  else repairAuthority(projectRoot, parent, plan.parent_selector_sha256, parentRoot, true);
}

function verifyManifestRetirement(plan: ForwardUpdatePlan, oldManifest: BoundManifest, newManifest: BoundManifest) {
  if (
    !Array.isArray(plan.changed) ||
    !Array.isArray(plan.preserved_mutable_outputs) ||
    plan.preserved_mutable_outputs.length > 1
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward manifest deletion or preservation proof invalid.');
  const retired = [...oldManifest.files.keys()].filter((item) => !newManifest.files.has(item)).sort();

  if (
    retired.length &&
    JSON.stringify(retired) !== JSON.stringify(['AGENT.sidecar.md', 'agent-runtime.config.v1.yaml'])
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Only the complete project-owned integration pair may retire.');
}

function verifyPreservedOutput(plan: ForwardUpdatePlan, oldManifest: BoundManifest, newManifest: BoundManifest) {
  if (!plan.preserved_mutable_outputs.length) return null;
  const preserved = plan.preserved_mutable_outputs[0];
  const configEntry = oldManifest.files.get('agent-runtime.config.v1.yaml');
  const nextConfig = newManifest.files.get('agent-runtime.config.v1.yaml');

  if (
    !allStringFields(preserved, [
      'path',
      'config_path',
      'config_pointer',
      'config_sha256',
      'staged_sha256',
      'installed_sha256_at_inspection',
    ]) ||
    (configEntry && nextConfig && configEntry.sha256 !== nextConfig.sha256)
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Configured mutable-output preservation proof invalid.');

  verifyPreservedDigests(preserved, configEntry, oldManifest, newManifest);

  return preserved;
}

function verifyPreservedDigests(
  preserved: Record<
    'path' | 'config_path' | 'config_pointer' | 'config_sha256' | 'staged_sha256' | 'installed_sha256_at_inspection',
    string
  >,
  configEntry: PreparedPayloadEntry | undefined,
  oldManifest: BoundManifest,
  newManifest: BoundManifest,
) {
  if (
    preserved.config_path !== 'agent-runtime.config.v1.yaml' ||
    preserved.config_pointer !== 'research_decision.paths.changelog' ||
    !SHA256_HEX.test(preserved.config_sha256) ||
    (configEntry && preserved.config_sha256 !== configEntry.sha256) ||
    !oldManifest.files.has(preserved.path) ||
    preserved.staged_sha256 !== oldManifest.files.get(preserved.path)?.sha256 ||
    newManifest.files.get(preserved.path)?.sha256 !== preserved.staged_sha256 ||
    !SHA256_HEX.test(preserved.installed_sha256_at_inspection)
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Configured mutable-output preservation proof invalid.');
}

function payloadEntryChanged(before: PreparedPayloadEntry | undefined, after: PreparedPayloadEntry) {
  return !before || before.sha256 !== after.sha256 || before.size !== after.size;
}

function verifyForwardChanges({
  projectRoot,
  generationRoot,
  plan,
  authorization,
  skipInstalledBundle,
  historical,
  oldManifest,
  newManifest,
}: {
  projectRoot: string;
  generationRoot: string;
  plan: ForwardUpdatePlan;
  authorization: ForwardUpdateAuthorization;
  skipInstalledBundle: boolean;
  historical: boolean;
  oldManifest: BoundManifest;
  newManifest: BoundManifest;
}) {
  const changed = [];

  for (const [relative, after] of [...newManifest.files].sort(([left], [right]) => compareStrings(left, right))) {
    const before = oldManifest.files.get(relative);
    const changedEntry = payloadEntryChanged(before, after);

    if (changedEntry) {
      if (!relative.startsWith('vida-agent/') && relative !== 'AGENTS.md')
        forwardPolicyAuthority(
          projectRoot,
          generationRoot,
          plan,
          authorization,
          relative,
          historical,
          oldManifest,
          newManifest,
        );
      changed.push({
        path: relative,
        old_sha256: before?.sha256 ?? null,
        new_sha256: after.sha256,
        old_size: before?.size ?? null,
        new_size: after.size,
      });
    }

    verifyForwardEntry(projectRoot, relative, after, changedEntry, skipInstalledBundle, newManifest);
  }

  if (JSON.stringify(changed) !== JSON.stringify(plan.changed) || !changed.length)
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward changed-path proof differs.');
}

function verifyForwardEntry(
  projectRoot: string,
  relative: string,
  after: PreparedPayloadEntry,
  changedEntry: boolean,
  skipInstalledBundle: boolean,
  newManifest: BoundManifest,
) {
  if (relative === 'AGENTS.md') {
    if (changedEntry) verifyGeneratedAgents(projectRoot, after, skipInstalledBundle, newManifest);

    return;
  }

  if (skipInstalledBundle) return;

  // Older repair-base manifests retain source preimage hashes; only the selected
  // installed successor asserts that a non-generated mapping is same-byte.

  if (after.source_path !== undefined && (after.source_path !== relative || after.source_sha256 !== after.sha256))
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Selected source provenance differs.');

  if (relative.startsWith('vida-agent/') || changedEntry) verifyInstalledEntry(projectRoot, relative, after, 'forward');
}

function verifyGeneratedAgents(
  projectRoot: string,
  after: PreparedPayloadEntry,
  skipInstalledBundle: boolean,
  newManifest: BoundManifest,
) {
  const template = newManifest.files.get('vida-agent/templates/AGENTS.template.md');

  if (
    !template ||
    after.source_path !== 'vida-agent/templates/AGENTS.template.md' ||
    after.source_sha256 !== template.sha256
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Generated root AGENTS provenance differs.');

  if (!skipInstalledBundle) verifyInstalledAgents(projectRoot, after, template);
}

function verifyInstalledAgents(projectRoot: string, after: PreparedPayloadEntry, template: PreparedPayloadEntry) {
  const templateBytes = regularFile(path.join(projectRoot, 'vida-agent/templates/AGENTS.template.md'));
  const expected = Buffer.from(templateBytes.toString('utf8').replaceAll('{{BUNDLE}}', 'vida-agent'));

  if (
    templateBytes.length !== template.size ||
    digest(templateBytes) !== template.sha256 ||
    !templateBytes.includes(Buffer.from('{{BUNDLE}}')) ||
    expected.length !== after.size ||
    digest(expected) !== after.sha256 ||
    !regularFile(path.join(projectRoot, 'AGENTS.md')).equals(expected)
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Installed generated root AGENTS drift.');
}

/** @param {string} projectRoot @returns {ActiveSelectorState | null} */
type ActiveSelectorState = {
  generationRoot: string;
  generation: string;
  selectorSha: string;
  planSha256: string;
  archiveManifestSha256: string;
  payloadManifestSha256?: string | undefined;
  activationDecisionSha256?: string | undefined;
  repaired: boolean;
  forward: boolean;
  currentMutableOutput: Record<string, CanonicalJsonValue> | null;
};

/**
 * @param {string} generationRoot
 * @param {ActiveRuntimeSelectorRecord} selector
 * @param {string} selectorSha
 * @param {boolean} repaired
 * @param {boolean} forward
 * @param {Record<string, CanonicalJsonValue> | null} currentMutableOutput
 * @returns {ActiveSelectorState}
 */
function buildActiveSelectorState(
  generationRoot: string,
  selector: ActiveRuntimeSelectorRecord,
  selectorSha: string,
  repaired: boolean,
  forward: boolean,
  currentMutableOutput: Record<string, CanonicalJsonValue> | null,
): ActiveSelectorState {
  const state = {
    generationRoot,
    generation: selector.generation,
    selectorSha,
    planSha256: selector.plan_sha256,
    archiveManifestSha256: selector.archive_manifest_sha256,
  };

  if (selector.payload_manifest_sha256 !== undefined)
    Object.assign(state, { payloadManifestSha256: selector.payload_manifest_sha256 });

  if (selector.activation_decision_sha256 !== undefined)
    Object.assign(state, { activationDecisionSha256: selector.activation_decision_sha256 });

  return Object.assign(state, {
    repaired,
    forward,
    currentMutableOutput,
  });
}

/** @param {string} projectRoot @returns {ActiveSelectorState | null} */
function activeSelector(projectRoot: string): ActiveSelectorState | null {
  const agentRoot = path.join(projectRoot, '.agent');
  const selectorPath = path.join(agentRoot, 'active-runtime-selector.v1.json');

  if (!pathExists(selectorPath)) {
    assertNoOrphanCutover(agentRoot);

    return null;
  }

  const selector = readInstalledSelector(projectRoot, agentRoot, selectorPath);
  const selectorSha = digest(Buffer.from(controllerJson(selector)));
  const cutoverRoot = path.join(agentRoot, 'cutover');
  const generationRoot = path.join(cutoverRoot, selector.generation);
  checkedDirectory(cutoverRoot);
  checkedDirectory(generationRoot);
  const forward = pathExists(path.join(generationRoot, 'forward-intent.v1.json'));
  const repaired = pathExists(path.join(generationRoot, 'repair-plan.v1.json'));

  const currentMutableOutput = verifySelectedGeneration(
    { projectRoot, generationRoot, selector, selectorSha },
    forward,
    repaired,
  );

  return buildActiveSelectorState(generationRoot, selector, selectorSha, repaired, forward, currentMutableOutput);
}

function assertNoOrphanCutover(agentRoot: string) {
  const cutoverRoot = path.join(agentRoot, 'cutover');

  if (pathExists(cutoverRoot)) {
    checkedDirectory(agentRoot);
    checkedDirectory(cutoverRoot);

    if (readdirSync(cutoverRoot).length > 0)
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover records exist without an active selector.');
  }
}

function readInstalledSelector(projectRoot: string, agentRoot: string, selectorPath: string) {
  checkedDirectory(agentRoot);
  const selector = readControllerRecord(selectorPath, 'ActiveRuntimeSelector/v1');
  requireActiveRuntimeSelectorRecord(selector);
  const hash = SHA256_HEX;

  const expectedKeys = [
    'schema',
    'generation',
    'runtime',
    'bundle_root',
    'config_path',
    'archive_manifest_sha256',
    'plan_sha256',
    ...(selector.payload_manifest_sha256 === undefined
      ? []
      : ['payload_manifest_sha256', 'state_policy', 'activation_decision_sha256']),
  ];

  if (
    !allStringFields(selector, expectedKeys) ||
    !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(selector.generation) ||
    selector.runtime !== 'vida-agent' ||
    selector.bundle_root !== 'vida-agent' ||
    selector.config_path !== 'agent-runtime.config.v1.yaml' ||
    !hash.test(selector.archive_manifest_sha256) ||
    !hash.test(selector.plan_sha256) ||
    realpathSync(bundleRoot) !== realpathSync(path.join(projectRoot, 'vida-agent'))
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Active selector does not bind this installed bundle.');

  return selector;
}

type SelectedGeneration = {
  projectRoot: string;
  generationRoot: string;
  selector: ActiveRuntimeSelectorRecord;
  selectorSha: string;
};

function verifySelectedGeneration(selected: SelectedGeneration, forward: boolean, repaired: boolean) {
  const { projectRoot, generationRoot, selector, selectorSha } = selected;

  if (!forward && !repaired && selector.payload_manifest_sha256 === undefined) {
    verifyStagedJournal(selected);

    return null;
  }

  verifySelectorPolicy(selector, forward, repaired);

  if (forward) return forwardUpdateAuthority(projectRoot, selector, selectorSha, generationRoot);

  if (repaired) repairAuthority(projectRoot, selector, selectorSha, generationRoot);
  else {
    verifyPreparedJournal(selected);
    verifyPreparedDecision(selected);
  }

  return null;
}

function verifySelectorPolicy(selector: ActiveRuntimeSelectorRecord, forward: boolean, repaired: boolean) {
  const policy = forward ? 'forward_only_preserve_work' : 'clean_start_no_ticket_transfer';

  if (
    !boundaryIsPreparedDigest(selector.payload_manifest_sha256) ||
    !boundaryIsPreparedDigest(selector.activation_decision_sha256) ||
    selector.state_policy !== policy
  ) {
    const kind = forward ? 'Forward' : repaired ? 'Repair' : 'Prepared';
    fail('GAP-VIDA-RUN-SELECTOR-001', kind + ' selector is incomplete.');
  }
}

function verifyPreparedJournal({ generationRoot, selector }: SelectedGeneration) {
  const journal = readControllerRecord(
    path.join(generationRoot, 'prepared-install.json'),
    'VidaPreparedInstallJournal/v1',
  );

  const ready = readControllerRecord(path.join(generationRoot, 'install-ready.json'), 'VidaPreparedInstallReady/v1');

  if (
    !matchesCutoverPlan(journal, selector) ||
    journal.archive_manifest_sha256 !== selector.archive_manifest_sha256 ||
    journal.payload_manifest_sha256 !== selector.payload_manifest_sha256 ||
    journal.state_policy !== selector.state_policy ||
    journal.status !== 'installing' ||
    !matchesCutoverPlan(ready, selector) ||
    ready.state_policy !== selector.state_policy ||
    ready.status !== 'ready_for_selector'
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Prepared cutover journal is incomplete.');
}

const cutoverEvidenceKinds = ['parity', 'security', 'assurance', 'rollback', 'dev', 'staged_runtime'];

function verifyPreparedDecision(selected: SelectedGeneration) {
  const { generationRoot, selector, selectorSha } = selected;

  const decision = readControllerRecord(
    path.join(generationRoot, 'activation-decision.v1.json'),
    'VidaCutoverActivationDecision/v1',
  );

  const commit = readControllerRecord(
    path.join(generationRoot, 'selector-commit.json'),
    'VidaPreparedSelectorCommit/v1',
  );

  if (
    !exactKeys(decision, [
      'actor',
      'cutover_id',
      'evidence',
      'outcome',
      'payload_manifest_sha256',
      'plan_sha256',
      'pointer',
      'schema',
      'selector_intent_sha256',
    ]) ||
    !exactKeys(decision.evidence, cutoverEvidenceKinds) ||
    !exactKeys(commit, ['activation_decision_sha256', 'cutover_id', 'plan_sha256', 'schema', 'selector_sha256'])
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Prepared cutover decision or selector commit is invalid.');

  if (
    digest(Buffer.from(controllerJson(decision))) !== selector.activation_decision_sha256 ||
    decision.outcome !== 'approved' ||
    !matchesCutoverPlan(decision, selector) ||
    decision.payload_manifest_sha256 !== selector.payload_manifest_sha256 ||
    decision.selector_intent_sha256 !== selectorIntentDigest(selector) ||
    !matchesSelectorCommit(commit, selector, selectorSha)
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Prepared cutover decision or selector commit is invalid.');

  verifyPreparedEvidence(selected, decision.evidence);
}

function matchesSelectorCommit(
  commit: Record<string, CanonicalJsonValue>,
  selector: ActiveRuntimeSelectorRecord,
  selectorSha: string,
) {
  return (
    matchesCutoverPlan(commit, selector) &&
    commit.activation_decision_sha256 === selector.activation_decision_sha256 &&
    commit.selector_sha256 === selectorSha
  );
}

function verifyPreparedEvidence(
  { projectRoot, selector }: SelectedGeneration,
  evidence: Record<string, CanonicalJsonValue>,
) {
  for (const kind of cutoverEvidenceKinds) {
    const item = runRecordField(evidence, kind, fail);

    if (
      !boundaryIsCutoverEvidence(item) ||
      item.status !== 'passed' ||
      !SHA256_HEX.test(item.sha256) ||
      !item.actor ||
      !item.pointer ||
      !validReviewPath(item.path, selector.generation) ||
      digest(regularFile(path.join(projectRoot, ...item.path.split('/')))) !== item.sha256
    )
      fail('GAP-VIDA-RUN-SELECTOR-001', 'Prepared cutover decision or selector commit is invalid.');
  }
}

function verifyStagedJournal({ generationRoot, selector, selectorSha }: SelectedGeneration) {
  const journal = readControllerRecord(path.join(generationRoot, 'journal.json'), 'VidaCutoverStageJournal/v1');

  if (
    !matchesCutoverPlan(journal, selector) ||
    journal.archive_manifest_sha256 !== selector.archive_manifest_sha256 ||
    journal.selector_sha256 !== selectorSha ||
    journal.status !== 'staged'
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover journal is incomplete.');
}

// A selector is not sufficient authority while its cutover controller still holds maintenance.
// The controller releases this marker only through an explicit operator completion action.
/** @param {Record<string, CanonicalJsonValue>} retained @param {ActiveSelectorState} selector @returns {boolean} */
function hasPreparedMaintenanceBindings(
  retained: Record<string, CanonicalJsonValue>,
  selector: ActiveSelectorState,
): boolean {
  return (
    retained.attestation === 'old_runtime_quiesced' &&
    retained.activation_decision_path === `.agent/cutover/${selector.generation}/activation-decision.v1.json` &&
    isRecord(retained.plan) &&
    retained.plan.schema === 'VidaPreparedInstallPlan/v1' &&
    retained.plan.plan_sha256 === selector.planSha256 &&
    isRecord(retained.archive_manifest) &&
    retained.archive_manifest.manifest_sha256 === selector.archiveManifestSha256
  );
}

/** @param {ActiveSelectorState | null | undefined} selector @returns {void} */
export function assertNoActiveCutoverMaintenance(selector: ActiveSelectorState | null | undefined): void {
  if (!selector) return;

  if (selector.repaired || selector.forward) return;

  if (pathExists(path.join(selector.generationRoot, 'maintenance-lock.v1.json')))
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover maintenance is still active.');

  const retained = readControllerRecord(
    path.join(selector.generationRoot, 'maintenance-lock.released.v1.json'),
    'VidaCutoverMaintenanceLock/v1',
  );

  const receipt = readControllerRecord(
    path.join(selector.generationRoot, 'maintenance-release.v1.json'),
    'VidaCutoverMaintenanceRelease/v1',
  );

  if (
    !hasMaintenanceRecords(selector, retained, receipt) ||
    !matchesMaintenanceLock(retained, selector) ||
    !matchesMaintenanceReceipt(receipt, retained, selector)
  )
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover maintenance release proof is invalid.');
}

function hasMaintenanceRecords(
  selector: ActiveSelectorState,
  retained: Record<string, CanonicalJsonValue>,
  receipt: Record<string, CanonicalJsonValue>,
) {
  return !(
    (selector.payloadManifestSha256 !== undefined &&
      !exactKeys(retained, [
        'schema',
        'cutover_id',
        'operator',
        'attestation',
        'archive_manifest_sha256',
        'plan_sha256',
        'payload_manifest_sha256',
        'expected_file_count',
        'archive_manifest',
        'plan',
        'state_policy',
        'activation_decision_path',
        'activation_decision_sha256',
      ])) ||
    !exactKeys(receipt, ['schema', 'cutover_id', 'operator', 'lock_sha256', 'status']) ||
    (selector.payloadManifestSha256 !== undefined && !hasPreparedMaintenanceBindings(retained, selector))
  );
}

function matchesMaintenanceLock(retained: Record<string, CanonicalJsonValue>, selector: ActiveSelectorState) {
  return (
    retained.cutover_id === selector.generation &&
    retained.plan_sha256 === selector.planSha256 &&
    retained.archive_manifest_sha256 === selector.archiveManifestSha256 &&
    retained.payload_manifest_sha256 === selector.payloadManifestSha256
  );
}

function matchesMaintenanceReceipt(
  receipt: Record<string, CanonicalJsonValue>,
  retained: Record<string, CanonicalJsonValue>,
  selector: ActiveSelectorState,
) {
  return (
    receipt.cutover_id === selector.generation &&
    receipt.status === 'released_by_explicit_operator_action' &&
    (!selector.activationDecisionSha256 || retained.activation_decision_sha256 === selector.activationDecisionSha256) &&
    receipt.operator === retained.operator &&
    receipt.lock_sha256 === digest(Buffer.from(controllerJson(retained)))
  );
}

/** @param {string} file @param {unknown} value @returns {void} */
export function writeDurable(file: string, value: unknown): void {
  const bytes = Buffer.from(controllerJson(value));
  writeDurableFile(file, bytes);

  if (!regularFile(file).equals(bytes)) fail('GAP-VIDA-RUN-CUTOFF-001', 'Cutoff witness publication failed.');
}

/**
 * @param {ActiveSelectorState | null | undefined} selector
 * @param {{project_root: string, repository?: string | undefined, work_id?: string | undefined, attempt?: string | undefined, scope_digest?: string | undefined}} values
 * @returns {Promise<void>}
 */
export async function advanceCutoff(
  selector: ActiveSelectorState | null | undefined,
  values: {
    project_root: string;
    repository?: string | undefined;
    work_id?: string | undefined;
    attempt?: string | undefined;
    scope_digest?: string | undefined;
  },
): Promise<void> {
  if (!selector) return;
  const file = path.join(selector.generationRoot, 'cutoff-witness.json');
  const lock = path.join(selector.generationRoot, 'cutoff-witness.lock');

  if (pathExists(lock)) fail('GAP-VIDA-RUN-CUTOFF-001', 'Cutoff witness is held or unsafe.');
  const { loadRuntimeConfig } = await import('../src/config/runtime-config.ts');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts');
  const { withCliHostStateExclusiveTransaction } = await import('./workspace-database-cli.ts');
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const config = loadRuntimeConfig(values.project_root);
  const access = requireSafeRepositoryAccess(values.project_root);
  access.ensureDirectory(config.control.work_root, 'cutoff transaction root');
  const databasePath = sessionHandoffDatabasePath(values.project_root, config);

  try {
    withCliHostStateExclusiveTransaction(
      values.project_root,
      databasePath,
      deriveWorkspaceId(config.repository.repository_id, values.project_root),
      () => {
        if (
          pathExists(lock) ||
          digest(access.readBytes('.agent/active-runtime-selector.v1.json', 'cutoff current selector')) !==
            selector.selectorSha
        )
          fail('GAP-VIDA-RUN-CUTOFF-001', 'Cutoff selector changed while acquiring exclusion.');
        advanceLockedCutoff(file, selector, values);
      },
    );
  } catch (error) {
    if (nodeErrorCode(error) === 'SQLITE_BUSY') fail('GAP-VIDA-RUN-CUTOFF-001', 'Cutoff witness is held or unsafe.');
    throw error;
  }
}

/**
 * @param {string} file
 * @param {ActiveSelectorState} selector
 * @param {{repository?: string | undefined, work_id?: string | undefined, attempt?: string | undefined, scope_digest?: string | undefined}} values
 * @returns {void}
 */
function advanceLockedCutoff(
  file: string,
  selector: ActiveSelectorState,
  values: {
    repository?: string | undefined;
    work_id?: string | undefined;
    attempt?: string | undefined;
    scope_digest?: string | undefined;
  },
): void {
  const initial = {
    schema: 'VidaNewWorkCutoffWitness/v1',
    generation: selector.generation,
    selector_sha256: selector.selectorSha,
    first_admitted_work_attempt: null,
  };

  if (!pathExists(file)) fail('GAP-VIDA-RUN-CUTOFF-001', 'Cutoff witness is missing.');
  const witness = readControllerRecord(file, 'VidaNewWorkCutoffWitness/v1');

  if (witness.generation !== selector.generation || witness.selector_sha256 !== selector.selectorSha)
    fail('GAP-VIDA-RUN-CUTOFF-001', 'Cutoff witness is bound to another selector.');

  if (witness.first_admitted_work_attempt !== null) {
    if (!isStringValue(witness.first_admitted_work_attempt) || witness.first_admitted_work_attempt.length === 0)
      fail('GAP-VIDA-RUN-CUTOFF-001', 'Cutoff witness identity is invalid.');

    return;
  }

  writeDurable(file, {
    ...initial,
    first_admitted_work_attempt: `${values.repository}/${values.work_id}/${values.attempt}/${values.scope_digest}`,
  });
}

/**
 * @param {import('../src/host-state.ts').HostStateSnapshot} snapshot
 * @param {string} message
 * @returns {import('../src/host-state.ts').WorkState}
 */
function requireHostWork(
  snapshot: import('../src/host-state.ts').HostStateSnapshot,
  message: string,
): import('../src/host-state.ts').WorkState {
  if (!snapshot.work) fail('GAP-VIDA-RUN-CONTEXT-001', message);

  return snapshot.work;
}

type RunErrorDetails = Record<string, CanonicalJsonValue>;

class RunCliError extends Error {
  code: string;
  details: RunErrorDetails;
  /**
   * @param {string} code
   * @param {string} message
   * @param {RunErrorDetails} [details]
   */
  constructor(code: string, message: string, details: RunErrorDetails = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/**
 * @param {string} code
 * @param {string} message
 * @param {RunErrorDetails} [details]
 * @returns {never}
 */
function fail(code: string, message: string, details: RunErrorDetails = {}): never {
  throw new RunCliError(code, message, details);
}

/** @param {unknown} value @param {string} message @returns {asserts value} */
function requireRunValue(value: unknown, message: string): asserts value {
  boundaryRequireRunValue(value, message, fail);
}

/** @template T @param {T | null | undefined} value @param {string} message @returns {T} */
function requireRunData<T>(value: T | null | undefined, message: string): T {
  return boundaryRequireRunData(value, message, fail);
}

/** @template {{lease?: {thread_id: string} | null}} Work @param {Work} work @param {string} nativeSessionHandle @returns {asserts work is Work & {lease: {thread_id: string}}} */
function requireCurrentLeaseOwner<Work extends { lease?: { thread_id: string } | null }>(
  work: Work,
  nativeSessionHandle: string,
): asserts work is Work & { lease: { thread_id: string } } {
  if (!work.lease || work.lease.thread_id !== nativeSessionHandle)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal current owner lease is unavailable.');
}

/** @param {import('../src/orchestration/delivered-work-continuation.ts').DeliveredWorkContinuationAction} action @returns {asserts action is import('../src/orchestration/delivered-work-continuation.ts').HistoricalTerminalReviewAction} */
function requireHistoricalReviewAction(
  action: import('../src/orchestration/delivered-work-continuation.ts').DeliveredWorkContinuationAction,
): asserts action is import('../src/orchestration/delivered-work-continuation.ts').HistoricalTerminalReviewAction {
  if (action.kind !== 'historical_terminal_review')
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered-work continuation is not a historical review.');
}

/** @param {typeof import('../src/orchestration/workflow-session-reservation-contract.ts').workflowWorkItemSchema} schema @param {unknown} value @returns {WorkItem} */
function parseWorkflowWorkItem(
  schema: typeof import('../src/orchestration/workflow-session-reservation-contract.ts').workflowWorkItemSchema,
  value: unknown,
): WorkItem {
  if (!isRecord(value)) fail('GAP-VIDA-RUN-CONTEXT-001', 'Current admitted intake changed.');

  return schema.parse(value);
}

/** @param {typeof import('../src/orchestration/workflow-session-reservation-contract.ts').workflowWorkItemSchema} schema @param {unknown} value @returns {WorkItem} */
function parseAdmittedIntakeWorkItem(
  schema: typeof import('../src/orchestration/workflow-session-reservation-contract.ts').workflowWorkItemSchema,
  value: unknown,
): WorkItem {
  if (!isRecord(value)) fail('GAP-VIDA-RUN-CONTEXT-001', 'Current admitted intake changed.');

  return parseWorkflowWorkItem(schema, value.work_item);
}

/** @param {typeof import('../src/orchestration/workflow-session-reservation-contract.ts').workflowWorkItemSchema} schema @param {string} team @param {string} kindValue @param {string} intentValue @param {WorkItem | undefined} workItem @returns {Omit<WorkItemSelection, 'project'>} */
function workflowSelectionBase(
  schema: typeof import('../src/orchestration/workflow-session-reservation-contract.ts').workflowWorkItemSchema,
  team: string,
  kindValue: string,
  intentValue: string,
  workItem: WorkItem | undefined,
): Omit<WorkItemSelection, 'project'> {
  const kind = schema.shape.canonical_kind.safeParse(kindValue);

  if (!kind.success) throw Error('workflow selection work item kind is invalid');
  const intent = schema.shape.intent.safeParse(intentValue);

  if (!intent.success) throw Error('workflow selection intent is invalid');

  return {
    team,
    kind: kind.data,
    intent: intent.data,
    risk_flags: workItem?.risk_flags ?? [],
    labels: workItem?.labels ?? [],
  };
}

/** @param {import('../src/orchestration/persistent-session-handoff.ts').MastraLedgerItem['observation']} observation @returns {asserts observation is import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeObservation & {status: 'reported_complete'}} */
function requireReportedCompleteObservation(
  observation: import('../src/orchestration/persistent-session-handoff.ts').MastraLedgerItem['observation'],
): asserts observation is import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeObservation & {
  status: 'reported_complete';
} {
  if (!observation || observation.status !== 'reported_complete')
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The current prewriter wave contains a failed or incomplete report.');
}

/** @param {import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot['state']['corrective_execution']} correctiveExecution @returns {NonNullable<import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot['state']['corrective_execution']> | undefined} */
function optionalCorrectiveExecution(
  correctiveExecution: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot['state']['corrective_execution'],
):
  | NonNullable<
      import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot['state']['corrective_execution']
    >
  | undefined {
  return correctiveExecution ?? undefined;
}

export function requireNoCompletedReadonlyRelease(operations: readonly unknown[] | undefined, workId: string): void {
  if (
    operations?.some(
      (operation) =>
        isRecord(operation) &&
        operation.work_id === workId &&
        operation.kind === 'release' &&
        isStringValue(operation.operation_id) &&
        operation.operation_id.startsWith('completed-readonly-release-'),
    )
  )
    fail(
      'GAP-VIDA-RUN-EXECUTION-001',
      'Captured native completion remains normalization pending; ordinary execution cannot accept it.',
    );
}

type TaskSourceOperation = 'prepare' | 'inspect' | 'issue' | 'report' | 'recover';

type WorkIdentity = import('../src/host-state.ts').WorkIdentity;

type WorkItemSelection = import('../src/config/runtime-config.ts').WorkItemSelection;

type WorkItem = import('../src/runtime-kernel.ts').WorkExecutionContextRequest['workItem'];

type UnpreparedWorkRecoveryRequest = import('../src/host-state.ts').UnpreparedWorkRecoveryRequest;

type HistoricalOwnerSuspension = Parameters<
  typeof import('../src/orchestration/suspend-local-work.ts').inspectHistoricalOwnerWork
>[0];

interface RunWorkflowSessionReservations {
  [actionId: string]: import('../src/runtime-kernel.ts').WorkflowSessionReservation;
}

interface RunOptionValues {
  projects: string[];
  scope_paths: string[];
  project_root?: string | undefined;
  repository?: string | undefined;
  work_path?: string | undefined;
  team?: string | undefined;
  kind?: string | undefined;
  intent?: string | undefined;
  workflow?: string | undefined;
  work_id?: string | undefined;
  attempt?: string | undefined;
  scope_digest?: string | undefined;
  intake?: string | undefined;
  continuation?: string | undefined;
  inspect?: string | undefined;
  issue_wave?: string | undefined;
  recover_expired_lease?: string | undefined;
  renew_lease?: string | undefined;
  rebind_current_bundle?: string | undefined;
  native_session_handle?: string | undefined;
  lease_generation?: string | undefined;
  report?: string | undefined;
  correct?: string | undefined;
  prepare_assurance?: string | undefined;
  reconcile?: string | undefined;
  export_staged_witness?: string | undefined;
  payload_manifest_sha256?: string | undefined;
  expected_revision?: string | undefined;
  expected_digest?: string | undefined;
  task_source_operation?: string | undefined;
  task_source_request?: string | undefined;
  task_source_report?: string | undefined;
}

type RunScalarOptionField = keyof Omit<RunOptionValues, 'projects' | 'scope_paths'>;

type StandardRunOptions = Omit<
  RunOptionValues,
  | 'project_root'
  | 'repository'
  | 'work_path'
  | 'work_id'
  | 'attempt'
  | 'team'
  | 'kind'
  | 'intent'
  | 'workflow'
  | 'task_source_operation'
  | 'task_source_request'
> & {
  project_root: string;
  repository: string;
  work_path: string;
  work_id: string;
  attempt: string;
  team: string;
  kind: string;
  intent: string;
  workflow: string;
  task_source_operation?: undefined;
  task_source_request?: undefined;
};

type TaskSourceRunOptions = Omit<
  RunOptionValues,
  'project_root' | 'task_source_operation' | 'task_source_request' | 'projects' | 'scope_paths'
> & { project_root: string; task_source_operation: TaskSourceOperation; task_source_request: string };

type ParsedRunOptions = StandardRunOptions | TaskSourceRunOptions;

/** @param {unknown} value @returns {value is TaskSourceOperation} */
function isTaskSourceOperation(value: unknown): value is TaskSourceOperation {
  return isStringValue(value) && runTaskSourceOperations.includes(value);
}

/** @param {ParsedRunOptions} value @returns {asserts value is StandardRunOptions} */
function assertStandardRunOptions(value: ParsedRunOptions): asserts value is StandardRunOptions {
  if (value.task_source_operation !== undefined) throw Error('Task source operation cannot enter standard run mode');
}

/** @param {string} key @returns {key is keyof typeof runScalarOptionFields} */
function isRunScalarOptionKey(key: string): key is keyof typeof runScalarOptionFields {
  return Object.hasOwn(runScalarOptionFields, key);
}

/** @param {string} key @returns {RunScalarOptionField | undefined} */
function runScalarFieldFor(key: string): RunScalarOptionField | undefined {
  if (isRunScalarOptionKey(key)) return runScalarOptionFields[key];

  return undefined;
}

/** @param {string | undefined} value @returns {string} */
function runOptionKey(value: string | undefined): string {
  return value ?? '';
}

/** @param {string} file @param {BigIntStats | undefined} before @returns {void} */
function assertUnpreparedRecoveryHostStable(file: string, before: BigIntStats | undefined): void {
  if (!before) throw Error('Unprepared recovery Host missing');
  const after = lstatSync(file, { bigint: true });

  if (
    !after.isFile() ||
    after.isSymbolicLink() ||
    after.nlink !== 1n ||
    before.dev !== after.dev ||
    before.ino !== after.ino
  )
    throw Error('Unprepared recovery Host substituted');
}

/** @param {string} source @param {string} schema @param {readonly string[]} predicates @param {'inspect' | 'apply'} mode @returns {HistoricalOwnerReleaseRequest} */
function parseHistoricalOwnerReleaseRequest(
  source: string,
  schema: string,
  predicates: readonly string[],
  mode: 'inspect' | 'apply',
): HistoricalOwnerReleaseRequest {
  /** @type {unknown} */
  let value: unknown;

  try {
    value = JSON.parse(source);
  } catch {
    throw Error('Historical release request shape or predicate invalid');
  }

  if (!isHistoricalOwnerReleaseRequest(value, schema, predicates, mode))
    throw Error('Historical release request shape or predicate invalid');

  return value;
}

function decodeTerminalOwnerText(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw Error(`${label} must be valid UTF-8`);
  }
}

function parseTerminalOwnerEvidenceJson(bytes: Uint8Array, label: string): CanonicalJsonValue {
  try {
    const parsed: unknown = JSON.parse(decodeTerminalOwnerText(bytes, label));

    return structuredJsonValue(parsed);
  } catch {
    throw Error(`${label} must be bounded UTF-8 JSON`);
  }
}

function matchesTerminalReadonlyBrief(
  text: string,
  issueId: string,
  actionId: string,
  workId: string,
  attempt: number,
) {
  const fields = text.split(/[;\r\n]+/).map((field) => field.trim());
  const attempts = fields.filter((field) => /^attempt(?:\d|\s|[:=])/i.test(field));

  if (attempts.length !== 1) return false;

  const match = /^attempt(?:\s*[:=])?\s*(\d+)(?=[.,]?(?:\s|$))/i.exec(attempts[0]!);

  if (match?.[1] !== String(attempt)) return false;

  const tokens = new Set(text.match(/[\w.-]+/g));

  return tokens.has(issueId) && tokens.has(actionId) && tokens.has(workId);
}

function parseTerminalReadonlyHistory(text: string, parent: string, dispatch: TerminalReadonlyRecord) {
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }

  if (!isRecord(value) || !isRecord(value.thread) || !Array.isArray(value.items))
    throw Error('Frozen readonly history has no complete originating thread');
  const historyItems: unknown[] = value.items;

  const thread = value.thread;

  if (
    thread.threadId !== dispatch.childThreadId ||
    thread.parentThreadId !== parent ||
    thread.latestRunId !== dispatch.childRunId ||
    thread.status !== 'completed' ||
    thread.activeRunId !== null
  )
    throw Error('Frozen readonly user brief is not the complete issued thread input');

  return { items: historyItems, hasMore: value.hasMore };
}

function requireTerminalReadonlyFrozenBrief(
  text: string,
  input: { readonly identity: WorkIdentity; readonly nativeSessionHandle: string; readonly attempt: number },
  issueId: string,
  actionId: string,
  dispatch: Record<string, CanonicalJsonValue>,
): string {
  const history = parseTerminalReadonlyHistory(text, input.nativeSessionHandle, dispatch);

  if (!history) {
    if (
      !text.startsWith('# Actual issued bounded synthesis') ||
      !matchesTerminalReadonlyBrief(text, issueId, actionId, input.identity.work_id, input.attempt)
    )
      throw Error('Frozen readonly brief does not bind the original issue, action and work');

    return text;
  }

  const messages = history.items.filter(
    (item): item is Record<string, CanonicalJsonValue> & { text: string } =>
      isRecord(item) &&
      item.type === 'user_message' &&
      item.position === 0 &&
      item.sourceThreadId === dispatch.childThreadId &&
      item.senderThreadId === input.nativeSessionHandle &&
      item.runId === dispatch.childRunId &&
      item.textTruncated === false &&
      isString(item.text),
  );

  if (
    history.hasMore !== false ||
    messages.length !== 1 ||
    !matchesTerminalReadonlyBrief(messages[0]!.text, issueId, actionId, input.identity.work_id, input.attempt)
  )
    throw Error('Frozen readonly user brief is not the complete issued thread input');

  return messages[0]!.text;
}

type TerminalReadonlyRecord = Record<string, CanonicalJsonValue>;

function matchesTerminalReadonlyDispatch(launch: TerminalReadonlyRecord, status: TerminalReadonlyRecord) {
  return (
    status.latestTerminalRunId === launch.childRunId &&
    ['taskId', 'childThreadId', 'childRunId', 'childNodeId', 'providerInstanceId'].every(
      (key) => isString(launch[key]) && launch[key].trim().length > 0 && status[key] === launch[key],
    )
  );
}

function isTerminalReadonlyResult(status: TerminalReadonlyRecord) {
  return (
    isString(status.status) &&
    ['completed', 'failed', 'stopped', 'cancelled'].includes(status.status) &&
    status.latestTerminalStatus === status.status &&
    status.workState === 'result_available' &&
    status.hasPendingChildRuns === false &&
    status.hasPendingQuestion === false &&
    status.pendingApproval === null &&
    status.waitTimedOut === false
  );
}

function matchesTerminalReadonlyThread(
  thread: TerminalReadonlyRecord,
  launch: TerminalReadonlyRecord,
  status: TerminalReadonlyRecord,
  parent: string,
) {
  return (
    thread.threadId === launch.childThreadId &&
    thread.parentThreadId === parent &&
    thread.latestRunId === launch.childRunId &&
    thread.providerInstanceId === launch.providerInstanceId &&
    thread.model === status.model &&
    thread.status === status.status &&
    thread.activeRunId === null &&
    thread.pendingRequestCount === 0
  );
}

function hasTerminalReadonlyContent(threadRead: CanonicalJsonValue, status: TerminalReadonlyRecord) {
  if (
    !isRecord(threadRead) ||
    threadRead.hasMore !== false ||
    !Array.isArray(threadRead.items) ||
    !isString(status.summary) ||
    !status.summary.length
  )
    return false;

  const items: CanonicalJsonValue[] = threadRead.items;

  const final = items.findLast(
    (item) => isRecord(item) && item.runId === status.childRunId && item.type === 'assistant_message',
  );

  return (
    isRecord(final) &&
    (final.textTruncated === undefined || final.textTruncated === false) &&
    final.text === status.summary
  );
}

type TerminalReadonlyInput = {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly nativeSessionHandle: string;
  readonly originalConfigDigest: string;
  readonly originalConfig: import('../src/config/runtime-config.js').AgentRuntimeConfig;
  readonly items: readonly import('../src/orchestration/persistent-session-handoff.js').MastraLedgerItem[];
  readonly configuredReadonlyAssignment: typeof import('../src/orchestration/final-assurance.js').configuredReadonlyAssignment;
  readonly parseRequest: (
    value: unknown,
  ) => import('../src/orchestration/persistent-session-handoff.js').MastraLedgerItem['request'];
  readonly digestJson: (value: unknown) => string;
};

type TerminalReadonlyItem = TerminalReadonlyInput['items'][number];

type TerminalReadonlyRequest = TerminalReadonlyItem['request'];

function requireTerminalReadonlyRights(profile: CanonicalJsonValue | undefined, configDigest: string) {
  if (
    !isRecord(profile) ||
    profile.config_digest !== configDigest ||
    profile.mutation_scope !== 'none' ||
    !isRecord(profile.tools_policy) ||
    profile.tools_policy.source_write !== false ||
    !isRecord(profile.egress_policy) ||
    !Array.isArray(profile.egress_policy.allowed_hosts)
  )
    throw Error('Original readonly issue binding or configured rights differ');

  return profile.egress_policy;
}

function requireTerminalReadonlyIssue(issued: CanonicalJsonValue, input: TerminalReadonlyInput) {
  const issue = isRecord(issued) ? issued : {},
    action = issue.action;

  if (
    !isString(issue.issue_id) ||
    !isRecord(issue.request) ||
    !isRecord(action) ||
    !['action_id', 'role', 'stage_id', 'scope_digest', 'work_id'].every((key) => isString(action[key])) ||
    !Number.isSafeInteger(action.attempt) ||
    action.work_id !== input.identity.work_id ||
    action.attempt !== input.attempt ||
    action.mutation_scope !== 'none'
  )
    throw Error('Original readonly issue binding or configured rights differ');

  const egress = requireTerminalReadonlyRights(action.resolved_profile, input.originalConfigDigest);

  return { issueId: issue.issue_id, action, egress, request: input.parseRequest(issue.request) };
}

function requireTerminalReadonlyRequest(
  action: TerminalReadonlyRecord,
  request: TerminalReadonlyRequest,
  input: TerminalReadonlyInput,
) {
  if (
    action.action_id !== request.action_id ||
    action.stage_id !== request.stage_id ||
    action.role !== request.role ||
    action.scope_digest !== request.scope_digest ||
    request.config_digest !== input.originalConfigDigest ||
    !input.configuredReadonlyAssignment(input.originalConfig, request)
  )
    throw Error('Original readonly action differs from its native request');
}

function requireTerminalReadonlyPending(
  issueId: string,
  request: TerminalReadonlyRequest,
  input: TerminalReadonlyInput,
) {
  const mismatch = 'Original readonly issue is not the exact persisted pending journal action';
  let pending: TerminalReadonlyItem | undefined;

  for (const item of input.items) {
    if (item.issue_id !== issueId || item.request.action_id !== request.action_id) continue;

    if (pending) throw Error(mismatch);
    pending = item;
  }

  if (!pending || input.digestJson(pending.request) !== input.digestJson(request) || pending.observation !== null)
    throw Error(mismatch);
}

function requireTerminalReadonlyEgress(
  egress: TerminalReadonlyRecord,
  request: TerminalReadonlyRequest,
  input: TerminalReadonlyInput,
) {
  const profile =
      input.originalConfig.agents.profiles[
        input.originalConfig.workflows[request.workflow_id]?.stages.find((stage) => stage.id === request.stage_id)
          ?.assignments[request.assignment_index]?.profile ?? ''
      ],
    policy = profile && input.originalConfig.agents.egress_policies[profile.egress_policy];

  if (
    !profile ||
    !policy ||
    egress.id !== profile.egress_policy ||
    input.digestJson(egress.allowed_hosts) !== input.digestJson(policy.allowed_hosts)
  )
    throw Error('Original readonly egress policy differs');
}

function requireTerminalReadonlyObservation(
  launch: TerminalReadonlyRecord,
  status: TerminalReadonlyRecord,
  threadRead: CanonicalJsonValue,
  model: CanonicalJsonValue | undefined,
  input: TerminalReadonlyInput,
) {
  const thread = isRecord(threadRead) && isRecord(threadRead.thread) ? threadRead.thread : {};

  if (
    !matchesTerminalReadonlyDispatch(launch, status) ||
    !isString(model) ||
    !model.trim() ||
    status.model !== model ||
    !isTerminalReadonlyResult(status) ||
    !matchesTerminalReadonlyThread(thread, launch, status, input.nativeSessionHandle) ||
    !hasTerminalReadonlyContent(threadRead, status)
  )
    throw Error('Current builtin terminal task/thread provenance differs or lacks final content');
}

function requireTerminalReadonlyProvenance(
  issued: CanonicalJsonValue,
  dispatch: CanonicalJsonValue,
  task: CanonicalJsonValue,
  threadRead: CanonicalJsonValue,
  brief: string,
  input: TerminalReadonlyInput,
) {
  const { issueId, action, request, egress } = requireTerminalReadonlyIssue(issued, input);
  requireTerminalReadonlyRequest(action, request, input);
  requireTerminalReadonlyPending(issueId, request, input);
  requireTerminalReadonlyEgress(egress, request, input);

  const launch = isRecord(dispatch) ? dispatch : {},
    status = isRecord(task) ? task : {};

  requireTerminalReadonlyObservation(launch, status, threadRead, action.model, input);

  const frozenUserBrief = requireTerminalReadonlyFrozenBrief(brief, input, issueId, request.action_id, launch);

  const binding = input.digestJson({
    issued,
    dispatch,
    task,
    threadRead,
    frozenBriefDigest: digest(Buffer.from(brief, 'utf8')),
    frozenUserBriefDigest: digest(Buffer.from(frozenUserBrief, 'utf8')),
  });

  return { actionId: request.action_id, issueId, binding };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- public entrypoint contract: tests/run-entrypoint.test.ts imports readonlyReleaseThreadId from this module; the boundary derivation validates before the field read.
export function readonlyReleaseThreadId(value: unknown): string | undefined {
  return boundaryReadonlyReleaseThreadId(value);
}

/** @param {ReturnType<typeof openCliWorkspaceDatabase>} database @param {string} runId @returns {ReadonlyReleaseEngineSnapshotRow[]} */
function readReadonlyReleaseSnapshotRows(database: ReturnType<typeof openCliWorkspaceDatabase>, runId: string) {
  return database
    .query<ReadonlyReleaseEngineSnapshotRow, [string]>(
      'SELECT workflow_name,json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?',
    )
    .all(runId);
}

// Public entrypoint contract: tests/run-entrypoint.test.ts imports isReadonlyReleasePlan from this module; the boundary predicate owns the guard chain and validates before use.
export function isReadonlyReleasePlan(value: unknown): value is { schema: string; request_digest: string } {
  return boundaryIsReadonlyReleasePlan(value);
}

/** @param {string} text @returns {CanonicalJsonValue} */
function parseReadonlyReleaseEngineSnapshot(text: string) {
  const parsed: unknown = JSON.parse(text);

  return structuredJsonValue(parsed);
}

/** @param {unknown} value @param {string} flag @returns {string} */
function requireOption(value: unknown, flag: string) {
  if (!isStringValue(value) || value.length === 0)
    fail('GAP-VIDA-RUN-CLI-001', `Required launcher option ${flag} is missing.`);

  return value;
}

function invalidRunArguments(): never {
  fail(
    'GAP-VIDA-RUN-CLI-001',
    'Usage: run.mjs --project-root ABSOLUTE_PATH --repository ID --project ID --work-path RELATIVE_PATH --work-id ID --attempt NUMBER --scope-digest SHA256 --team ID --kind KIND --intent INTENT --workflow WORKFLOW_ID [--recover-expired-lease true --native-session-handle HANDLE --lease-generation NUMBER --expected-revision NUMBER --expected-digest SHA256]',
  );
}

function collectRunOptions(args: string[]): RunOptionValues {
  const values: RunOptionValues = { projects: [], scope_paths: [] };

  for (let index = 0; index < args.length; index += 2) {
    const key = runOptionKey(args[index]);
    const value = args[index + 1];

    if (!isNonEmptyString(value)) invalidRunArguments();

    const repeated = Object.hasOwn(runRepeatedOptionFields, key) ? runRepeatedOptionFields[key] : undefined;

    if (repeated) values[repeated].push(value);
    else {
      const field = runScalarFieldFor(key);

      if (field === undefined || Object.hasOwn(values, field)) invalidRunArguments();
      values[field] = key === '--project-root' && path.isAbsolute(value) ? path.resolve(value) : value;
    }
  }

  return values;
}

function taskSourceOptionsFor(values: RunOptionValues): TaskSourceRunOptions {
  const unrelated = Object.keys(values).some(
    (key) =>
      ![
        'projects',
        'scope_paths',
        'project_root',
        'task_source_operation',
        'task_source_request',
        'task_source_report',
      ].includes(key),
  );

  const projectRoot = values.project_root;
  const operation = values.task_source_operation;
  const request = values.task_source_request;

  if (
    unrelated ||
    values.projects.length > 0 ||
    values.scope_paths.length > 0 ||
    !projectRoot ||
    isNonCanonicalAbsolutePath(projectRoot) ||
    !isTaskSourceOperation(operation) ||
    !request ||
    (operation === 'report') !== Boolean(values.task_source_report)
  )
    fail(
      'GAP-VIDA-RUN-CLI-001',
      'Task source operations require --project-root ABSOLUTE_PATH, --task-source-operation prepare|inspect|issue|report|recover and --task-source-request RELATIVE_PATH; report also requires --task-source-report RELATIVE_PATH.',
    );

  const taskSourceOptions = {
    project_root: projectRoot,
    task_source_operation: operation,
    task_source_request: request,
  };

  if (values.task_source_report) Object.assign(taskSourceOptions, { task_source_report: values.task_source_report });

  return Object.freeze(taskSourceOptions);
}

function positiveRunInteger(value: string | undefined): boolean {
  return /^[1-9][0-9]*$/.test(value ?? '') && Number.isSafeInteger(Number(value));
}

function validLeaseOptions(values: RunOptionValues): boolean {
  const {
    recover_expired_lease: recover,
    renew_lease: renew,
    rebind_current_bundle: rebind,
    native_session_handle: handle,
    lease_generation: generation,
  } = values;

  if (recover ? rebind !== 'true' : rebind !== undefined) return false;

  const lease = recover ?? renew;

  if (lease === undefined) return !handle && !generation;

  return (
    lease === 'true' &&
    positiveRunInteger(generation) &&
    isNonEmptyString(handle) &&
    handle.length <= 256 &&
    !/\p{Cc}/u.test(handle)
  );
}

function validExpectedState(values: RunOptionValues, changing: boolean): boolean {
  if (!changing) return !values.expected_revision && !values.expected_digest;

  return positiveRunInteger(values.expected_revision) && SHA256_HEX.test(values.expected_digest ?? '');
}

function validWitnessExport(values: RunOptionValues, changing: boolean, exporting: boolean): boolean {
  if (!exporting) return true;

  return (
    !changing &&
    !values.intake &&
    values.scope_paths.length === 0 &&
    /^[a-z0-9][a-z0-9._-]{0,79}$/.test(values.export_staged_witness ?? '') &&
    SHA256_HEX.test(values.payload_manifest_sha256 ?? '')
  );
}

function validRunInputs(values: RunOptionValues, changing: boolean): boolean {
  if (values.intake && (changing || isNonCanonicalAbsolutePath(values.intake))) return false;

  if (values.continuation && (!values.intake || isNonCanonicalAbsolutePath(values.continuation))) return false;

  return ![values.report, values.correct, values.prepare_assurance, values.reconcile]
    .filter(isString)
    .some(isNonCanonicalAbsolutePath);
}

function validInspection(values: RunOptionValues, changing: boolean, exporting: boolean): boolean {
  return (
    !values.inspect ||
    (values.inspect === 'true' &&
      !changing &&
      !values.intake &&
      !values.continuation &&
      !exporting &&
      values.scope_paths.length === 0)
  );
}

function validateRunMode(values: RunOptionValues): void {
  const changes = runChangingFields.filter((field) => Boolean(values[field])).length;
  const changing = changes > 0;
  const exporting = Boolean(values.export_staged_witness || values.payload_manifest_sha256);

  if (
    changes > 1 ||
    (values.issue_wave !== undefined && values.issue_wave !== 'true') ||
    !validLeaseOptions(values) ||
    !validExpectedState(values, changing) ||
    !validWitnessExport(values, changing, exporting) ||
    !validRunInputs(values, changing) ||
    !validInspection(values, changing, exporting)
  )
    fail(
      'GAP-VIDA-RUN-CLI-001',
      'Mutation modes require one mode and an exact expected state version; renewal also requires the current owner and lease generation.',
    );
}

function validateRunRoot(projectRoot: string): void {
  if (isNonCanonicalAbsolutePath(projectRoot))
    fail('GAP-VIDA-RUN-CLI-002', 'The project root must be one canonical absolute path.');
  let identity;

  try {
    identity = lstatSync(projectRoot);

    if (!identity.isDirectory() || identity.isSymbolicLink() || realpathSync(projectRoot) !== projectRoot)
      fail('GAP-VIDA-RUN-CLI-004', 'The project root must be an existing canonical directory.');
  } catch (error) {
    if (nodeErrorCode(error)?.startsWith('GAP-VIDA-RUN-')) throw error;
    fail('GAP-VIDA-RUN-CLI-004', 'The project root must be an existing canonical directory.');
  }
}

function requireRunInputs(values: RunOptionValues): void {
  const deriveScope =
    values.scope_paths.length > 0 &&
    ![
      values.recover_expired_lease,
      values.renew_lease,
      values.issue_wave,
      values.report,
      values.reconcile,
      values.inspect,
      values.continuation,
      values.export_staged_witness,
    ].some(Boolean);

  if (
    runRequiredFields.some((field) => !values[field]) ||
    !values.projects.length ||
    (!values.scope_digest && !deriveScope)
  )
    fail('GAP-VIDA-RUN-CLI-001', 'All launcher arguments are required.');
}

function parseArgs(args: string[]): ParsedRunOptions {
  const values = collectRunOptions(args);

  if (values.task_source_operation !== undefined || values.task_source_request !== undefined)
    return taskSourceOptionsFor(values);

  requireRunInputs(values);
  const projectRoot = requireOption(values.project_root, '--project-root');
  const repository = requireOption(values.repository, '--repository');
  const workId = requireOption(values.work_id, '--work-id');
  const attempt = requireOption(values.attempt, '--attempt');
  validateRunMode(values);
  validateRunRoot(projectRoot);

  if (![repository, ...values.projects].every((value) => /^[a-z0-9][a-z0-9-]{0,127}$/.test(value)))
    fail('GAP-VIDA-RUN-CLI-003', 'Repository and project must be valid lowercase identifiers.');

  if (
    !/^[a-z0-9][a-z0-9-]{0,127}$/.test(workId) ||
    !positiveRunInteger(attempt) ||
    (values.scope_digest !== undefined && !SHA256_HEX.test(values.scope_digest))
  )
    fail('GAP-VIDA-RUN-CLI-003', 'Work attempt and scope must be valid explicit identifiers.');
  values.projects = [...new Set(values.projects)].sort();

  if (values.scope_paths.length > 512 || new Set(values.scope_paths).size !== values.scope_paths.length)
    fail('GAP-VIDA-RUN-CLI-003', 'Scope paths must be unique and bounded.');

  const {
    task_source_operation: _taskSourceOperation,
    task_source_request: _taskSourceRequest,
    task_source_report: _taskSourceReport,
    ...standardValues
  } = values;

  return Object.freeze({
    ...standardValues,
    project_root: projectRoot,
    repository,
    work_path: requireOption(values.work_path, '--work-path'),
    work_id: workId,
    attempt,
    team: requireOption(values.team, '--team'),
    kind: requireOption(values.kind, '--kind'),
    intent: requireOption(values.intent, '--intent'),
    workflow: requireOption(values.workflow, '--workflow'),
  });
}

/** @type {Readonly<Record<string, string>>} */
const publicMessages: Readonly<Record<string, string>> = Object.freeze({
  'GAP-VIDA-RUN-CLI-001': 'Launcher arguments are incomplete or contain an unsupported option.',
  'GAP-VIDA-RUN-CLI-002': 'The project root is not a canonical absolute path.',
  'GAP-VIDA-RUN-CLI-003': 'Repository and project must be valid lowercase identifiers.',
  'GAP-VIDA-RUN-CLI-004': 'The project root is unavailable or is not a canonical directory.',
  'GAP-VIDA-RUN-BUN-001': 'The pinned Bun runtime requirement was not satisfied.',
  'GAP-VIDA-RUN-CONTEXT-001': 'The requested project context could not be bound.',
  'GAP-VIDA-RUN-WORKFLOW-001': 'The requested workflow is not configured for this selection.',
  'GAP-VIDA-RUN-SELECTOR-001': 'The active runtime selector or cutover journal is invalid.',
  'GAP-VIDA-RUN-CUTOFF-001': 'The new-work cutoff witness could not be recorded.',
  'GAP-VIDA-RUN-REPORT-001': 'The session report is missing, unsafe, oversized, or invalid JSON.',
  'GAP-VIDA-RUN-TASK-SOURCE-001': 'The task source operation could not be prepared or inspected.',
});

const publicCodes = new Set(Object.keys(publicMessages));

/** @param {unknown} error */
/** @param {unknown} error @returns {string} */
function publicErrorMessage(error: unknown): string {
  return error !== null && isObjectValue(error) && 'message' in error && isStringValue(error.message)
    ? error.message
    : '';
}

/** @param {unknown} error @returns {string} */
function publicCodeForError(error: unknown): string {
  const candidateCode = nodeErrorCode(error);

  return candidateCode && publicCodes.has(candidateCode) ? candidateCode : 'GAP-VIDA-RUN-EXECUTION-001';
}

/** @param {unknown} error */
function publicFailure(error: unknown) {
  const code = publicCodeForError(error);
  // Classify only known validation language. Never expose caller messages, paths,
  // credentials or stack traces through the public diagnostic envelope.
  /** @type {Array<[RegExp, string, string, string]>} */

  const reasons: Array<[RegExp, string, string, string]> = [
    [
      /failed prewriter (?:owner )?recovery:|issued writer outcome must settle before expired lease recovery|issued writer-bound wave must advance before expired lease recovery|expired recovery requires an entirely unissued (?:current )?wave/,
      'current wave is outside the supported lease-recovery contract',
      'recovery eligibility',
      'Preserve the current reports and use a supported same-attempt wave disposition; do not repeat lease recovery.',
    ],
    [
      /expired corrective recovery/i,
      'corrective lease recovery evidence differs or remains incomplete',
      'recovery eligibility',
      'Inspect the validation wave, execution owner and retained writer reports before retrying recovery.',
    ],
    [
      /lease.*expired|expired.*lease/i,
      'ownership lease expired',
      'lease recovery',
      'Inspect the work and recover its exact expired lease before continuing.',
    ],
    [
      /CAS|revision changed|version changed/i,
      'current state revision changed',
      'state validation',
      'Inspect the work and retry the uncommitted operation with its returned state version.',
    ],
    [
      /source.*changed|runtime code changed|source.*differs/i,
      'bound source changed',
      'source validation',
      'Inspect the work and use the supported current-source continuation or recovery operation.',
    ],
    [
      /summary|research.*artifact|synthesis.*field|AC IDs|source-backed|evidence references/i,
      'observed artifact does not satisfy its current contract',
      'observation validation',
      'Check the issued output contract and accepted trace IDs; preserve the actual observation and inspect before resubmission.',
    ],
    [
      /configured context|initialization|project context|configuration.*stale/i,
      'configured context is unavailable or stale',
      'context binding',
      'Inspect project initialization and configured package resources before continuing.',
    ],
    [
      /owner|ownership|foreign|ticket|claim|FIFO/i,
      'current ownership boundary rejected the operation',
      'ownership validation',
      'Inspect the exact work and conflicting resource ownership; do not repeat a source action.',
    ],
  ];

  const message = publicErrorMessage(error);
  // The CLI code owns malformed-argument output. Parser usage text can contain
  // unrelated lease, revision or source flags and must not override that contract.

  const reason = code.startsWith('GAP-VIDA-RUN-CLI-')
    ? undefined
    : reasons.find(([pattern]) => pattern instanceof RegExp && pattern.test(message));

  return {
    schema: 'VidaAgentRunResult/v1',
    status: 'blocked',
    code,
    message: reason
      ? `Phase: ${reason[2]}. Reason: ${reason[1]}. Next action: ${reason[3]}`
      : `${publicMessages[code] ?? 'The requested run was blocked by runtime validation.'} Next action: inspect the exact work and check its issued contract before retrying.`,
  };
}

interface LocalSessionIntake {
  schema: 'VidaLocalSessionIntake/v1';
  native_session_handle: string;
  work_item: {
    schema: 'WorkItem/v1';
    id: string;
    provider: string;
    provider_type: string;
    canonical_kind: string;
    intent: string;
    project_id: string;
    title: string;
    description: string;
    labels: string[];
    risk_flags: string[];
  };
  scope_path: string;
  acceptance_path: string;
  source_authorization_path?: string | undefined;
  runtime_code_paths: string[];
  route: 'R1' | 'R2' | 'R3' | 'R4';
  risk: 'low' | 'medium' | 'high';
  change_kind: 'feature' | 'fix' | 'refactor' | 'migration' | 'documentation' | 'incident';
}

/** @param {string} file @returns {Promise<LocalSessionIntake>} */
async function readLocalSessionIntake(file: string): Promise<LocalSessionIntake> {
  const { z } = await import('zod');

  const schema = z
    .object({
      schema: z.literal('VidaLocalSessionIntake/v1'),
      native_session_handle: z.string().min(1).max(256),
      work_item: z
        .object({
          schema: z.literal('WorkItem/v1'),
          id: z.string().min(1),
          provider: z.string().min(1),
          provider_type: z.string().min(1),
          canonical_kind: z.string().min(1),
          intent: z.string().min(1),
          project_id: z.string().min(1),
          title: z.string().min(1),
          description: z.string(),
          labels: z.array(z.string()),
          risk_flags: z.array(z.string()),
        })
        .strict(),
      scope_path: z.string().min(1),
      acceptance_path: z.string().min(1),
      source_authorization_path: z.string().min(1).optional(),
      runtime_code_paths: z.array(z.string().min(1)).min(1).max(512),
      route: z.enum(['R1', 'R2', 'R3', 'R4']),
      risk: z.enum(['low', 'medium', 'high']),
      change_kind: z.enum(['feature', 'fix', 'refactor', 'migration', 'documentation', 'incident']),
    })
    .strict();

  try {
    return schema.parse(readBoundedReport(file));
  } catch {
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The local session intake is invalid.');
  }
}

const reportLimit = 32768;

function isBoundedReport(stat: import('node:fs').BigIntStats) {
  return (
    stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && stat.size >= 1n && stat.size <= BigInt(reportLimit)
  );
}

function parseReportDescriptor(fd: number) {
  const bytes = Buffer.alloc(reportLimit + 1);
  let length = 0;

  while (length < bytes.length) {
    const count = readSync(fd, bytes, length, bytes.length - length, null);

    if (count === 0) break;
    length += count;
  }

  if (length < 1 || length > reportLimit) fail('GAP-VIDA-RUN-REPORT-001', 'Report size changed.');
  const parsed: unknown = JSON.parse(bytes.subarray(0, length).toString('utf8'));

  return structuredJsonValue(parsed);
}

/** @param {string} file @returns {CanonicalJsonValue} */
function readBoundedReport(file: string): CanonicalJsonValue {
  let fd;

  try {
    const stat = lstatSync(file, { bigint: true });

    if (!isBoundedReport(stat)) fail('GAP-VIDA-RUN-REPORT-001', 'Report file is unsafe or too large.');
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd, { bigint: true });

    if (!isBoundedReport(opened) || opened.dev !== stat.dev || opened.ino !== stat.ino)
      fail('GAP-VIDA-RUN-REPORT-001', 'Report file changed or is unsafe.');

    return parseReportDescriptor(fd);
  } catch {
    return fail('GAP-VIDA-RUN-REPORT-001', 'Report file is unavailable or invalid.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function stoppedCaptureOptions(args: string[]) {
  if (args.length !== 6 || args[0] !== '--mode' || args[2] !== '--project-root' || args[4] !== '--request')
    throw Error(
      'Usage: run.mjs --capture-stopped-source true --mode inspect|plan|apply|resume --project-root ABS --request REL',
    );

  const mode = requireOption(args[1], '--mode'),
    root = realpathSync(requireOption(args[3], '--project-root')),
    requestPath = requireOption(args[5], '--request');

  if (!['inspect', 'plan', 'apply', 'resume'].includes(mode)) throw Error('Capture operation mode invalid');

  return { mode, root, requestPath };
}

function decodeUnpreparedRequest(bytes: Buffer, mode: string) {
  if (!bytes.length || bytes.length > 262144) throw Error('Unprepared recovery request exceeds bound');
  /** @type {unknown} */
  const input: unknown = JSON.parse(bytes.toString('utf8'));

  if (
    !isUnpreparedRecoveryEnvelope(
      input,
      mode === 'inspect'
        ? ['identity', 'attempt', 'baselinePath', 'decisionPointer']
        : ['identity', 'attempt', 'baselinePath', 'decisionPointer', 'request'],
    )
  )
    throw Error('Unprepared recovery request shape differs');

  if (
    mode === 'apply' &&
    !exactKeys(input.request, [
      'identity',
      'attempt',
      'operatorHandle',
      'decisionPointer',
      'expectedWork',
      'expectedLedger',
      'expectedMaintenanceGeneration',
      'originalWork',
      'originalTicket',
      'originalClaims',
    ])
  )
    throw Error('Unprepared recovery retained request shape differs');

  return input;
}

function ownerRecoveryOptions(args: string[], invalidArgs: string, invalidMode: string) {
  if (
    args.length !== 8 ||
    args[0] !== '--mode' ||
    args[2] !== '--project-root' ||
    args[4] !== '--native-session-handle' ||
    args[6] !== '--request'
  )
    throw Error(invalidArgs);

  const mode = requireOption(args[1], '--mode'),
    root = realpathSync(requireOption(args[3], '--project-root')),
    operatorHandle = requireOption(args[5], '--native-session-handle');

  if (mode !== 'inspect' && mode !== 'apply') throw Error(invalidMode);

  return { mode, root, operatorHandle } as const;
}

/** @param {string[]} args */
async function captureStoppedSource(args: string[]) {
  const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts');
  const { loadRuntimeConfig } = await import('../src/config/runtime-config.ts');
  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts');
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const base = path.resolve(import.meta.dirname, '../../..');

  const { mode, root, requestPath } = stoppedCaptureOptions(args);
  const fixture = path.dirname(root) === base && path.basename(root).startsWith('fixture-');
  const config = loadRuntimeConfig(root);
  const databasePath = fixture ? path.join(root, 'fixture.sqlite') : sessionHandoffDatabasePath(root, config);
  const expectedWorkspace = deriveWorkspaceId(config.repository.repository_id, root);

  const { file, parsed } = readStoppedSourceCaptureBoundedFile(
    root,
    requestPath,
    'Bounded capture request path differs',
    'Capture request exceeds bound',
    1048576,
  );

  const input = requireStoppedSourceCaptureRequest(parsed, expectedWorkspace);
  const approvedFiles = new Map<string, Buffer>();

  function verifyCurrent() {
    verifyStoppedSourceCaptureCurrent(root, input, fixture, approvedFiles);
  }

  const checkedCurrentTerminal = verifyStoppedSourceCaptureCurrent(root, input, fixture, approvedFiles);
  const workspace = inspectCliHostWorkspaceDatabase(root, databasePath, input.workspace_id);
  const requestedIdentity = canonicalJson(input.identity);
  const selected = workspace.work.find((row) => canonicalJson(row.identity) === requestedIdentity);

  if (!selected) throw Error('Capture work identity differs');
  const { workspace_id: _workspaceId, ...operation } = input;

  const planPath = fixture
    ? path.join(root, 'capture-plan.json')
    : path.join(path.dirname(file), 'capture-plan-' + operation.identity.work_id + '.json');

  async function verifyAuthorization() {
    if (fixture) return;

    const authorizationFile = readStoppedSourceCaptureBoundedFile(
      root,
      operation.terminalEvidence.owner_decision_ref,
      'Capture authorization path differs',
      'Capture authorization exceeds bound',
    );

    const authorization = requireStoppedSourceCaptureAuthorization(authorizationFile.parsed);
    const { developmentControllerBinding } = await import('./development-controller.ts');
    const candidateBinding = developmentControllerBinding(bundleRoot);

    requireStoppedSourceCaptureManifestAuthorization(
      authorization,
      candidateBinding,
      operation.nativeSessionHandle,
      () => canonicalJsonDigest(operation),
      checkedCurrentTerminal.source_turn_id,
    );
    const reviews = authorization.reviews;

    requireStoppedSourceCaptureReviewReferences(reviews, candidateBinding, operation.terminalEvidence.native_actor);
    pinStoppedEvidence(approvedFiles, authorizationFile);

    for (const review of reviews) {
      const reviewFile = readStoppedSourceCaptureBoundedFile(
        root,
        review.receipt_ref,
        'Capture review receipt path differs',
        'Capture review receipt exceeds bound',
      );

      requireStoppedSourceCaptureReviewReceipt(
        reviewFile.parsed,
        review,
        candidateBinding,
        authorization.request_digest,
      );
      pinStoppedEvidence(approvedFiles, reviewFile);
    }

    verifyCurrent();
  }

  if (['inspect', 'plan'].includes(mode)) {
    requireStoppedSourceCapturePlanCas(
      selected.version,
      operation.expectedWork,
      workspace.ledger_version,
      operation.expectedLedger,
    );

    const plan = buildStoppedSourceCapturePlan(operation, !fixture);

    if (mode === 'plan') writeStoppedSourceCapturePlan(planPath, plan);

    return projectStoppedSourceCaptureInspectPlanResult(mode, root, planPath, plan.request_digest);
  } else {
    const { repositoryReadOnlyObservation, requireSafeRepositoryAccess } =
      await import('../src/config/safe-repository-access.ts');

    const reader = repositoryReadOnlyObservation(requireSafeRepositoryAccess(root));
    const plan: unknown = JSON.parse(reader.readText(planPath, 'Stopped Source capture plan'));
    await verifyAuthorization();

    requireStoppedSourceCaptureFrozenPlan(plan, canonicalJsonDigest(operation));
    const database = openCliHostStateDatabase(root, databasePath, expectedWorkspace);

    try {
      const store = createCliHostStateStore(database, expectedWorkspace);
      const result = store.captureStoppedSourceObservation({ ...operation, verifyCurrent });

      return projectStoppedSourceCaptureResult(result);
    } finally {
      closeWorkspaceDatabaseWithAdmission(database);
    }
  }
}

function hasRetainedOwner(value: {
  readonly originalWork?: unknown;
  readonly originalTicket?: unknown;
  readonly originalClaims?: unknown;
}) {
  return isRecord(value.originalWork) && isRecord(value.originalTicket) && Array.isArray(value.originalClaims);
}

function isRetainedRecoveryRequest(value: unknown): value is UnpreparedWorkRecoveryRequest {
  if (!isRecord(value) || !isWorkIdentity(value.identity) || !isNumberValue(value.attempt)) return false;

  return (
    isStringValue(value.operatorHandle) &&
    isStringValue(value.decisionPointer) &&
    isStateVersion(value.expectedWork) &&
    isStateVersion(value.expectedLedger) &&
    isNumberValue(value.expectedMaintenanceGeneration) &&
    hasRetainedOwner(value)
  );
}

async function recoverUnpreparedWork(args: string[]) {
  const { mode, root, operatorHandle } = ownerRecoveryOptions(
    args,
    'Unprepared recovery requires mode, exact root, original owner handle and request',
    'Unprepared recovery mode invalid',
  );

  const { loadRuntimeConfig, validateRuntimeConfigRepairTargetBytes } = await import('../src/config/runtime-config.ts');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts');

  const access = requireSafeRepositoryAccess(root),
    current = loadRuntimeConfig(root),
    bytes = access.readBytes(requireOption(args[7], '--request'), 'unprepared recovery request');

  const input = decodeUnpreparedRequest(bytes, mode);

  const original = validateRuntimeConfigRepairTargetBytes(
    access.readBytes(input.baselinePath, 'unprepared original configuration'),
    root,
  );

  const project = loadProjectSetContext(root, current, input.identity.repository_id, input.identity.project_ids);

  if (
    project.integrations_digest !== input.identity.integrations_digest ||
    current.control.work_root !== original.control.work_root
  )
    throw Error('Unprepared recovery original project or storage differs');
  const { sessionHandoffDatabaseRelativePath } = await import('../src/config/project-paths.ts');

  const requireExistingHost = () => {
    const relative = sessionHandoffDatabaseRelativePath(current);

    if (!access.fileExists(relative, 'existing unprepared Host')) throw Error('Unprepared recovery Host unavailable');

    const file = sessionHandoffDatabasePath(root, current),
      before = lstatSync(file, { bigint: true });

    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n)
      throw Error('Unprepared recovery Host path unsafe');

    return { file, before };
  };

  const { file, before } = requireExistingHost();
  const workspaceId = deriveWorkspaceId(project.repository_id, root);

  const database = openCliWorkspaceDatabase(root, file, workspaceId, mode === 'inspect');

  try {
    const store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root);

    const context = {
      identity: input.identity,
      attempt: input.attempt,
      operatorHandle,
      decisionPointer: input.decisionPointer,
      config: original,
    };

    if (mode === 'inspect') {
      const request = store.inspectUnpreparedWorkRecovery(context);

      return projectUnpreparedWorkInspectResult(input, request);
    }

    const suppliedValue: unknown = input.request;

    if (!isRetainedRecoveryRequest(suppliedValue)) throw Error('Unprepared recovery retained request shape differs');
    const supplied = suppliedValue;
    const result = store.releaseUnpreparedWork(context, supplied);

    return projectUnpreparedWorkReleaseResult(result);
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
    assertUnpreparedRecoveryHostStable(file, before);
  }
}

/**
 * @param {string} root
 * @param {unknown} reference
 * @param {RetiredSourceExpected} expected
 * @returns {{artifact_sha256: string, nativeReadResult: import('../src/host-state.ts').RetiredSourceNativeReadResult, observed_commands: import('../src/host-state.ts').RetiredSourceCaptureTerminalEvidence['observed_commands'], file_changes: unknown[], retained_patches: {path: string, sha256: string}[], issue: import('../src/host-state.ts').RetiredSourceNativeReadResult['issue']}}
 */
function readRetiredSourceNativeTurn(root: string, reference: unknown, expected: RetiredSourceExpected) {
  const {
    reference: artifactReference,
    bytes,
    threadId,
    threadStatus,
    turnId,
    turnStatus,
    items,
    commands,
    issued,
    waves,
  } = boundaryReadRetiredSourceNativeTurnIntake(root, reference, expected);

  const { matched, issuedWave } = boundaryResolveRetiredSourceNativeTurnEvidence(commands, issued, waves, expected);

  const issue = boundaryBindRetiredSourceIssueRecord(matched, issuedWave, expected);

  const fileChanges = items
    .filter((item) => item.type === 'fileChange')
    .map((item) => boundaryReadRetiredSourceFileChange(root, item));

  const sourceEffects = retiredSourceEffects(root, items, expected.sourcePaths);

  return assembleRetiredSourceNativeTurnResult(
    artifactReference,
    bytes,
    threadId,
    threadStatus,
    turnId,
    turnStatus,
    issue,
    commands,
    fileChanges,
    sourceEffects,
  );
}

/** @param {string[]} args */
async function captureRetiredSource(args: string[]) {
  const { realpathSync } = await import('node:fs');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts');
  const { parseSessionBridgeObservation } = await import('../src/orchestration/mastra-session-bridge-contract.ts');

  boundaryAssertRetiredSourceCaptureArgs(args);

  const root = realpathSync(requireOption(args[1], '--project-root')),
    operatorHandle = requireOption(args[3], '--native-session-handle'),
    { config, workspaceId } = boundaryDeriveRetiredSourceConfigWorkspace(root),
    requestPath = path.resolve(root, requireOption(args[5], '--request'));

  const requestBytes = readRetiredSourceRequestBytes(root, requestPath);

  const parsedRequest = boundaryParseRetiredSourceCaptureRequest(requestBytes, workspaceId, operatorHandle);
  const { nativeTurnEvidenceRef, operation, rawObservation } = parsedRequest;

  const observation = parseSessionBridgeObservation(rawObservation),
    hostAttemptId = rawObservation.host_attempt_id;

  boundaryAssertRetiredSourceObservationBinding(observation.host_attempt_id, hostAttemptId);

  const access = requireSafeRepositoryAccess(root),
    readResult = readRetiredSourceNativeTurn(root, nativeTurnEvidenceRef, {
      sourceThreadId: operation.terminalEvidence.source_thread_id,
      sourceTurnId: operation.terminalEvidence.source_turn_id,
      actionId: operation.actionId,
      issueId: operation.issueId,
      hostAttemptId,
      workId: operation.identity.work_id,
      attempt: operation.attempt,
      sourcePaths: operation.candidateSnapshot.entries.map((entry) => entry.path),
    });

  const terminalEvidenceWithRecords = assembleRetiredSourceCaptureTerminalEvidence(
      operation.terminalEvidence,
      readResult,
    ),
    operationWithEvidence = assembleRetiredSourceCaptureOperationWithEvidence(
      operation,
      observation,
      nativeTurnEvidenceRef,
      readResult.nativeReadResult,
      terminalEvidenceWithRecords,
    ),
    verifyCurrent = () => {
      boundaryVerifyRetiredSourceCurrent(
        requestPath,
        requestBytes,
        root,
        config,
        nativeTurnEvidenceRef,
        {
          sourceThreadId: operation.terminalEvidence.source_thread_id,
          sourceTurnId: operation.terminalEvidence.source_turn_id,
          actionId: operation.actionId,
          issueId: operation.issueId,
          hostAttemptId,
          workId: operation.identity.work_id,
          attempt: operation.attempt,
          sourcePaths: operation.candidateSnapshot.entries.map((entry) => entry.path),
        },
        readResult,
        readRetiredSourceNativeTurn,
      );

      verifyRetiredSourceCandidateEntries(root, operation.candidateSnapshot.entries, access);
    };

  verifyCurrent();
  const database = openCliHostStateDatabase(root, sessionHandoffDatabasePath(root, config), workspaceId);

  try {
    const store = createCliHostStateStore(database, workspaceId),
      result = store.captureRetiredSourceObservation({ ...operationWithEvidence, verifyCurrent });

    return projectRetiredSourceCaptureResult(result);
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}

/** @param {unknown} value @returns {asserts value is InterruptedSourceRetirementInput} */
function assertInterruptedSourceRetirementInput(value: unknown): asserts value is InterruptedSourceRetirementInput {
  boundaryAssertInterruptedSourceRetirementInput(value);
}

/** @param {string[]} args */
async function retireInterruptedSourceOwner(args: string[]) {
  const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts');

  const { mode, root, operatorHandle } = ownerRecoveryOptions(
    args,
    'Interrupted Source retirement requires mode, exact root, current owner handle and request',
    'Interrupted Source retirement mode invalid',
  );

  const { loadRuntimeConfig, runtimeConfigDigest } = await import('../src/config/runtime-config.ts');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');
  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');
  const { readAdmittedSessionIntake } = await import('../src/orchestration/admitted-session-execution.ts');

  const config = loadRuntimeConfig(root),
    access = requireSafeRepositoryAccess(root),
    requestBytes = access.readBytes(requireOption(args[7], '--request'), 'interrupted Source retirement request');

  const readRetirementInput = () => {
    if (!requestBytes.length || requestBytes.length > 65536)
      throw Error('Interrupted Source retirement request exceeds bound');
    /** @type {unknown} */
    const parsedInput: unknown = JSON.parse(requestBytes.toString('utf8'));

    if (!isRecord(parsedInput)) throw Error('Interrupted Source retirement request shape differs');
    const input = parsedInput;

    if (!boundaryIsInterruptedSourceRetirementModeInput(mode, input))
      throw Error('Interrupted Source retirement request shape differs');

    if (
      input.identity.repository_id !== config.repository.repository_id ||
      input.identity.project_ids.length !== 1 ||
      !operatorHandle.trim()
    )
      throw Error('Interrupted Source retirement identity differs');
    const project = loadProjectSetContext(root, config, input.identity.repository_id, input.identity.project_ids);

    if (project.integrations_digest !== input.identity.integrations_digest)
      throw Error('Interrupted Source retirement ProjectContext differs');

    return input;
  };

  const input = readRetirementInput();
  const ledger = openConfiguredMastraSessionLedger(root);
  let retirementCloseOutcome: RunLedgerCloseOutcome = { ok: true, value: undefined };

  try {
    const store = ledger.hostState;

    const readRetirementOwner = () => {
      const snapshot = store.readWorkSessionSnapshot(input.identity, input.attempt),
        host = snapshot.host,
        intake = readAdmittedSessionIntake(root, store, input.identity),
        journalRow = snapshot.journal;

      if (
        !host.work ||
        !journalRow ||
        journalRow.attempt !== input.attempt ||
        !host.workVersion ||
        !host.ledgerVersion ||
        host.work.binding.config_digest !== runtimeConfigDigest(config) ||
        intake.native_session_handle !== operatorHandle ||
        (host.work.lease && host.work.lease.thread_id !== operatorHandle)
      )
        throw Error('Interrupted Source retirement current owner or project binding differs');

      return { work: host.work, workVersion: host.workVersion, ledgerVersion: host.ledgerVersion, host, journalRow };
    };

    const { work, workVersion, ledgerVersion, host, journalRow } = readRetirementOwner();

    const pendingWriter = () => {
      const journal = journalRow.state,
        items = [...journal.items, ...journal.completed.flatMap((wave) => wave.items)],
        eligible = items.filter(
          (entry) =>
            entry.issue_id &&
            entry.observation === null &&
            entry.host_reservation?.approvalAction === 'source.write' &&
            entry.host_reservation.authorization?.receipt?.attempt?.status === 'started' &&
            entry.host_reservation.authorization?.approval?.status === 'commit_unknown',
        ),
        item = eligible.length === 1 ? eligible[0] : null,
        reservation = item?.host_reservation,
        authorization = reservation?.authorization;

      if (!item || !item.issue_id || !authorization || authorization.receipt.attempt.lease.thread_id !== operatorHandle)
        throw Error('Interrupted Source retirement requires one exact pending Source issue');

      return { item, issueId: item.issue_id, reservation, authorization };
    };

    const { item, issueId, reservation, authorization } = pendingWriter();

    const projection = projectInterruptedSourceRetirementExpectedProjection(
      input.identity,
      input.attempt,
      item.request.action_id,
      issueId,
      workVersion,
      ledgerVersion,
      journalRow.version,
      host.maintenanceGeneration,
    );

    if (mode === 'inspect') {
      if (!work.lease) throw Error('Interrupted Source owner already has no active lease');

      return projectInterruptedSourceRetirementInspectedResult(projection, operatorHandle);
    }

    assertInterruptedSourceRetirementInput(input);

    const request = {
        identity: input.identity,
        attempt: input.attempt,
        actionId: input.actionId,
        issueId: input.issueId,
        expectedWork: input.expectedWork,
        expectedLedger: input.expectedLedger,
        expectedJournal: input.expectedJournal,
        expectedMaintenanceGeneration: input.expectedMaintenanceGeneration,
        authorization,
        operatorHandle,
        decisionPointer: input.decisionPointer,
        evidence: input.evidence,
      },
      priorRelease = deriveInterruptedSourceRetirementPriorRelease(host.ledger?.operations, request);

    assertInterruptedSourceRetirementProjectionCasMatch(projection, input, priorRelease);

    assertInterruptedSourceRetirementTargetAndCooperativeEvidence(item, reservation, authorization, input);

    const result = store.retireInterruptedSourceOwner(request),
      after = store.readWorkSessionSnapshot(input.identity, input.attempt).journal;

    if (!after || canonicalJsonDigest(after.version) !== canonicalJsonDigest(input.expectedJournal))
      throw Error('Interrupted Source retirement unexpectedly changed the session journal');

    return projectInterruptedSourceOwnerReleasedResult(result, after);
  } catch (error) {
    retirementCloseOutcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      ledger,
      retirementCloseOutcome,
      (owner) => owner.close(),
      'Run operation and owned ledger close both failed',
    );
  }
}

/**
 * @param {typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest} build
 * @param {Omit<Parameters<typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest>[0], 'correctiveExecution'>} args
 * @param {Parameters<typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest>[0]['correctiveExecution']} correctiveExecution
 * @returns {ReturnType<typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest>}
 */
function buildReadonlyReleaseRequest(
  build: typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest,
  args: Omit<
    Parameters<typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest>[0],
    'correctiveExecution'
  >,
  correctiveExecution: Parameters<
    typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest
  >[0]['correctiveExecution'],
): ReturnType<typeof import('../src/orchestration/mastra-session-bridge-contract.ts').buildSessionBridgeRequest> {
  return build(correctiveExecution === undefined ? args : { ...args, correctiveExecution });
}

function readonlyReleaseOptions(args: string[]) {
  if (args.length !== 6 || args[0] !== '--mode' || args[2] !== '--project-root' || args[4] !== '--request')
    throw Error('Readonly release requires mode, exact root and request');

  const mode = requireReadonlyReleaseArg(args, 1),
    root = realpathSync(requireReadonlyReleaseArg(args, 3)),
    requestPath = requireReadonlyReleaseArg(args, 5);

  if (!['inspect', 'plan', 'apply', 'resume'].includes(mode)) throw Error('Readonly release mode invalid');

  return { mode, root, requestPath };
}

async function readReadonlyReleaseHost(args: string[]) {
  const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts');
  const { mode, root, requestPath } = readonlyReleaseOptions(args);
  const { loadRuntimeConfig, runtimeConfigDigest } = await import('../src/config/runtime-config.ts');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { sessionHandoffDatabasePath, sessionBridgeDatabasePath } = await import('../src/config/project-paths.ts');
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const { suspendCompletedReadOnlyWork } = await import('../src/orchestration/suspend-local-work.ts');
  const { readAdmittedSessionIntake } = await import('../src/orchestration/admitted-session-execution.ts');

  const {
    buildSessionBridgeRequest,
    parseSessionBridgeObservation,
    parseSessionBridgeRequest,
    parseSessionBridgeRunState,
    sessionBridgeRunId,
  } = await import('../src/orchestration/mastra-session-bridge-contract.ts');

  const { configuredContextForStage } = await import('../src/orchestration/configured-context.ts');
  const { sessionActionsForWave } = await import('../src/orchestration/session-handoff.ts');

  const config = loadRuntimeConfig(root),
    access = requireSafeRepositoryAccess(root);

  const readRequest = () => {
    const requestBytes = access.readBytes(requestPath, 'completed readonly release request');

    if (requestBytes.length > 65536) throw Error('Readonly release request exceeds bound');
    /** @type {unknown} */
    const decodedRequest: unknown = JSON.parse(requestBytes.toString('utf8'));

    if (!isCompletedReadonlyReleaseRequest(decodedRequest)) throw Error('Readonly release identity differs');

    if (
      decodedRequest.workspace_id !== deriveWorkspaceId(config.repository.repository_id, root) ||
      decodedRequest.identity.project_ids.length !== 1 ||
      (decodedRequest.requestIntent !== 'linked_correction' && decodedRequest.requestIntent !== 'next_work')
    )
      throw Error('Readonly release identity differs');

    return { request: decodedRequest, requestBytes };
  };

  const { request, requestBytes } = readRequest();

  const equal = (/** @type {unknown} */ a: unknown, /** @type {unknown} */ b: unknown) =>
    canonicalJsonDigest(a) === canonicalJsonDigest(b);

  const databasePath = sessionHandoffDatabasePath(root, config),
    workspace = inspectCliHostWorkspaceDatabase(root, databasePath, request.workspace_id);

  const selected = workspace.work.find((row) => equal(row.identity, request.identity)),
    row = workspace.journals.find((j) => j.work_id === request.identity.work_id && j.attempt === request.attempt);

  if (!selected || !row || !equal(row.version, request.expectedJournal))
    throw Error('Readonly release journal identity/CAS differs');

  return {
    root,
    mode,
    requestPath,
    config,
    access,
    request,
    requestBytes,
    equal,
    selected,
    workspace,
    row,
    databasePath,
    engineTools: {
      sessionBridgeDatabasePath,
      parseSessionBridgeRequest,
      parseSessionBridgeObservation,
      parseSessionBridgeRunState,
      sessionBridgeRunId,
      buildSessionBridgeRequest,
      configuredContextForStage,
      sessionActionsForWave,
    },
    canonicalJsonDigest,
    loadRuntimeConfig,
    runtimeConfigDigest,
    suspendCompletedReadOnlyWork,
    readAdmittedSessionIntake,
  };
}

function bindReadonlyRelease(
  source: Awaited<ReturnType<typeof readReadonlyReleaseHost>>,
  assurance: typeof import('../src/orchestration/final-assurance.ts'),
) {
  const { config, request, selected, row, runtimeConfigDigest } = source;
  const { settledSessionItems, configuredReadonlyAssignment, validateWorkSessionBinding } = assurance;

  const work = selected.state,
    state = row.state,
    settlement = settledSessionItems(state),
    items = settlement.observed,
    inertItems = settlement.inert;

  const validateBinding = () => {
    if (
      work.binding.config_digest !== runtimeConfigDigest(config) ||
      state.run_id !== (state.corrective_execution?.engine_run_id ?? work.execution.run_id) ||
      state.source_scope?.digest !== work.binding.work_source_revision ||
      state.attempt !== request.attempt ||
      work.execution.assignment_attempts.length !== 0 ||
      !items.length
    )
      throw Error('Readonly release current binding or host effects differ');
  };

  validateBinding();

  return {
    ...source,
    work,
    state,
    items,
    inertItems,
    engineTools: { ...source.engineTools, configuredReadonlyAssignment, validateWorkSessionBinding },
  };
}

type ReadonlyHost = ReturnType<typeof bindReadonlyRelease>;

function readonlyReleaseSnapshot(engine: ReturnType<typeof openCliWorkspaceDatabase>, runId: string) {
  const rawSnapshots = readReadonlyReleaseSnapshotRows(engine, runId);

  if (!isReadonlyReleaseSnapshotRows(rawSnapshots)) throw Error('Readonly release original engine missing/ambiguous');

  const snapshotRow = requireOnlyReadonlyReleaseSnapshotRow(rawSnapshots),
    snapshot = parseReadonlyReleaseEngineSnapshot(snapshotRow.snapshot);

  if (!isReadonlyReleaseEngineSnapshot(snapshot)) throw Error('Readonly release original engine binding differs');

  return { snapshot, snapshotRow };
}

function readonlyReleaseFrontier(
  snapshot: ReturnType<typeof readonlyReleaseSnapshot>['snapshot'],
  parseSessionBridgeRequest: ReadonlyHost['engineTools']['parseSessionBridgeRequest'],
) {
  const waveCandidates: ReadonlyReleaseEngineWaveCandidate[] = Object.entries(snapshot.context).map(([key, value]) => ({
    waveIndex: /^wave-(\d+)$/.test(key) ? Number(key.slice(5)) : null,
    value,
  }));

  const engineWaves = waveCandidates
      .filter(isReadonlyReleaseEngineWave)
      .sort(
        (/** @type {ReadonlyReleaseEngineWave} */ a, /** @type {ReadonlyReleaseEngineWave} */ b) =>
          a.waveIndex - b.waveIndex,
      ),
    frontiers = engineWaves.filter(isReadonlyReleaseSuspendedWave);

  if (frontiers.length !== 1) throw Error('Readonly release actual engine frontier differs');

  const frontier = requireFirstReadonlyReleaseValue(frontiers),
    frontierStep = frontier.value;

  if (engineWaves.some((entry) => !isReadonlyReleaseSuccessfulWave(entry) && entry.waveIndex !== frontier.waveIndex))
    throw Error('Readonly release actual engine frontier differs');

  if (!isReadonlyReleaseFrontierStep(frontierStep)) throw Error('Readonly release actual engine frontier differs');
  const frontierRequests = frontierStep.suspendPayload.requests.map((value) => parseSessionBridgeRequest(value));

  if (!frontierRequests.length) throw Error('Readonly release actual engine frontier differs');

  return { frontier, frontierStep, frontierRequests, engineWaves };
}

type ReleaseInput = ReturnType<ReadonlyHost['engineTools']['parseSessionBridgeRunState']>;

type ReleaseIssued = ReturnType<ReadonlyHost['engineTools']['parseSessionBridgeRequest']>;

type ReleaseObservation = ReturnType<ReadonlyHost['engineTools']['parseSessionBridgeObservation']>;

type ReleaseAction = { item: ReadonlyHost['items'][number]; issued: ReleaseIssued; observed: ReleaseObservation };

function readonlyReleaseActions(
  host: ReadonlyHost,
  input: ReleaseInput,
  correctiveExecution: ReleaseIssued['corrective_execution'],
) {
  const { items, equal, canonicalJsonDigest, state, config } = host;
  const { parseSessionBridgeRequest, parseSessionBridgeObservation, configuredReadonlyAssignment } = host.engineTools;

  const actionDiffers = (item: ReleaseAction['item'], issued: ReleaseIssued) =>
    item.host_reservation ||
    item.research_activation ||
    item.research_normalization ||
    !configuredReadonlyAssignment(config, issued, 'completed-readonly') ||
    issued.run_id !== state.run_id ||
    issued.config_digest !== input.config_digest ||
    issued.scope_digest !== input.scope_digest ||
    issued.workflow_id !== input.workflow_id;

  const groupedItems = new Map<number, ReleaseAction[]>();
  const observedIssueIds = new Set<string>();
  const observedActionIds = new Set<string>();

  const verifyAction = (item: ReleaseAction['item']) => {
    const issued = parseSessionBridgeRequest(item.request),
      observed = parseSessionBridgeObservation(item.observation);

    if (
      !equal(issued, item.request) ||
      !equal(observed, item.observation) ||
      !isDeepStrictEqual(issued.corrective_execution, correctiveExecution) ||
      item.issue_id === null ||
      observed.status !== 'reported_complete' ||
      observed.action_id !== issued.action_id ||
      observed.issue_id !== item.issue_id ||
      observed.output_digest !== canonicalJsonDigest(observed.summary) ||
      actionDiffers(item, issued)
    )
      throw Error('Readonly release actual accepted readonly action differs');

    return { issued, observed, issueId: item.issue_id };
  };

  for (const item of items) {
    const { issued, observed, issueId } = verifyAction(item);
    observedIssueIds.add(issueId);
    observedActionIds.add(issued.action_id);
    const group = groupedItems.get(issued.wave_index) ?? [];
    group.push({ item, issued, observed });
    groupedItems.set(issued.wave_index, group);
  }

  if (observedIssueIds.size !== items.length || observedActionIds.size !== items.length)
    throw Error('Readonly release actual accepted readonly action differs');

  return groupedItems;
}

function matchReadonlyReleaseActions(
  expectedRequests: readonly ReleaseIssued[],
  journalItems: ReleaseAction[],
  resumeObservations: readonly ReleaseObservation[],
  equal: ReadonlyHost['equal'],
) {
  if (
    !expectedRequests.length ||
    journalItems.length !== expectedRequests.length ||
    resumeObservations.length !== expectedRequests.length
  )
    throw Error('Readonly release actual engine completion differs');

  const engineByAction = new Map(resumeObservations.map((entry) => [entry.action_id, entry]));
  const journalByAction = new Map(journalItems.map((entry) => [entry.issued.action_id, entry]));

  if (engineByAction.size !== resumeObservations.length)
    throw Error('Readonly release actual engine completion differs');

  const matches = (expected: ReleaseIssued) => {
    const match = journalByAction.get(expected.action_id);
    const engineMatch = engineByAction.get(expected.action_id);

    return (
      match &&
      engineMatch &&
      equal(match.issued, expected) &&
      equal(engineMatch, match.observed) &&
      engineMatch.issue_id === match.item.issue_id
    );
  };

  if (!expectedRequests.every(matches)) throw Error('Readonly release actual engine completion differs');
}

function verifyReadonlyReleaseEngine(host: ReadonlyHost, engine: ReturnType<typeof openCliWorkspaceDatabase>) {
  const { root, config, state, request, work, equal, inertItems, canonicalJsonDigest } = host;

  const {
    parseSessionBridgeRunState,
    parseSessionBridgeRequest,
    parseSessionBridgeObservation,
    sessionBridgeRunId,
    buildSessionBridgeRequest,
    configuredContextForStage,
    sessionActionsForWave,
    validateWorkSessionBinding,
  } = host.engineTools;

  const { snapshot, snapshotRow } = readonlyReleaseSnapshot(engine, state.run_id);

  const parseRunState = (/** @type {unknown} */ value: unknown) => {
      const parsed = parseSessionBridgeRunState(value);

      if (!equal(parsed, value)) throw Error('Readonly release actual engine completion differs');

      return parsed;
    },
    input = parseRunState(snapshot.context.input),
    context = { work_id: input.work_id, attempt: input.attempt, scope_digest: input.scope_digest };

  const validateEngineInput = () => {
    if (
      snapshot.status !== 'suspended' ||
      snapshot.runId !== state.run_id ||
      input.work_id !== request.identity.work_id ||
      input.attempt !== request.attempt ||
      input.config_digest !== work.binding.config_digest ||
      input.scope_digest !== state.source_scope?.digest ||
      input.workflow_id !== snapshotRow.workflow_name ||
      input.observations.length !== 0 ||
      !Array.isArray(input.selection?.risk_flags)
    )
      throw Error('Readonly release original engine binding differs');
  };

  validateEngineInput();

  const { frontier, frontierStep, frontierRequests, engineWaves } = readonlyReleaseFrontier(
    snapshot,
    parseSessionBridgeRequest,
  );

  const firstFrontierRequest = requireFirstReadonlyReleaseValue(frontierRequests),
    correctiveExecution = firstFrontierRequest.corrective_execution,
    baseRunId = sessionBridgeRunId(request.workspace_id, context, input.workflow_id);

  const validateExecution = () => {
    if (
      frontierRequests.some((entry) => !isDeepStrictEqual(entry.corrective_execution, correctiveExecution)) ||
      !isDeepStrictEqual(
        parseSessionBridgeRequest({
          ...firstFrontierRequest,
          corrective_execution: state.corrective_execution ?? undefined,
        }).corrective_execution,
        correctiveExecution,
      ) ||
      baseRunId !== work.execution.run_id
    )
      throw Error('Readonly release original engine binding differs');

    if (correctiveExecution) {
      validateWorkSessionBinding(
        work,
        { attempt: state.attempt, run_id: state.run_id, corrective_execution: correctiveExecution },
        root,
      );
    } else {
      validateWorkSessionBinding(work, { attempt: state.attempt, run_id: state.run_id }, root);
    }

    if (
      correctiveExecution
        ? correctiveExecution.base_run_id !== baseRunId || correctiveExecution.engine_run_id !== state.run_id
        : state.run_id !== baseRunId
    )
      throw Error('Readonly release original engine binding differs');
  };

  validateExecution();
  const groupedItems = readonlyReleaseActions(host, input, correctiveExecution);

  const waveInputDiffers = (waveInput: typeof input, previous: typeof input) =>
    !equal(waveInput, previous) ||
    waveInput.work_id !== input.work_id ||
    waveInput.attempt !== input.attempt ||
    waveInput.workflow_id !== input.workflow_id ||
    waveInput.config_digest !== input.config_digest ||
    waveInput.scope_digest !== input.scope_digest ||
    !equal(waveInput.selection, input.selection);

  const expectedWaveRequests = (waveInput: typeof input, waveIndex: number) => {
    const actions = sessionActionsForWave(
      config,
      waveInput.selection,
      context,
      waveInput.workflow_id,
      waveIndex,
      [],
      correctiveExecution,
      work.lifecycle.risk,
    );

    return actions.map((action) =>
      buildReadonlyReleaseRequest(
        buildSessionBridgeRequest,
        {
          runId: state.run_id,
          workflowId: waveInput.workflow_id,
          configDigest: waveInput.config_digest,
          context,
          waveIndex,
          action,
          configuredContext: configuredContextForStage(root, config, waveInput.workflow_id, action.stage_id, context),
          priorResults: waveInput.observations,
        },
        correctiveExecution,
      ),
    );
  };

  const resumedObservations = (
    resumePayload: (typeof completedWaves)[number]['value']['resumePayload'] | undefined,
  ) => {
    if (!isRecord(resumePayload) || !Array.isArray(resumePayload.observations))
      throw Error('Readonly release actual engine completion differs');
    const resumeObservations = parseReadonlyReleaseArray(resumePayload.observations, parseSessionBridgeObservation);

    if (!equal(resumePayload, { observations: resumeObservations }))
      throw Error('Readonly release actual engine completion differs');

    return resumeObservations;
  };

  const completedWaves = engineWaves.filter(isReadonlyReleaseSuccessfulWave);

  const replayWave = ({ waveIndex, value: step }: (typeof completedWaves)[number], priorState: ReleaseInput) => {
    if (
      waveIndex >= frontier.waveIndex ||
      !Object.hasOwn(step, 'payload') ||
      !Object.hasOwn(step, 'resumePayload') ||
      !Object.hasOwn(step, 'output') ||
      Object.hasOwn(step, 'suspendPayload')
    )
      throw Error('Readonly release actual engine completion differs');
    const waveInput = parseRunState(step.payload);

    if (waveInputDiffers(waveInput, priorState)) throw Error('Readonly release actual engine completion differs');

    const resumeObservations = resumedObservations(step.resumePayload);

    const output = parseRunState(step.output),
      expectedOutput = { ...waveInput, observations: [...waveInput.observations, ...resumeObservations] };

    if (!equal(output, expectedOutput)) throw Error('Readonly release actual engine completion differs');

    const expectedRequests = expectedWaveRequests(waveInput, waveIndex);
    const journalItems = groupedItems.get(waveIndex) ?? [];

    matchReadonlyReleaseActions(expectedRequests, journalItems, resumeObservations, equal);

    return output;
  };

  let priorState = input;
  const verifiedWaves = new Set();

  for (const wave of completedWaves) {
    priorState = replayWave(wave, priorState);
    verifiedWaves.add(wave.waveIndex);
  }

  const verifyFrontier = () => {
    const frontierInput = parseRunState(frontierStep.payload);

    if (waveInputDiffers(frontierInput, priorState)) throw Error('Readonly release actual engine frontier differs');

    const expectedFrontier = expectedWaveRequests(frontierInput, frontier.waveIndex);

    const inertRequests = inertItems.map((item) => {
      const issued = parseSessionBridgeRequest(item.request);

      if (
        !equal(issued, item.request) ||
        item.issue_id !== null ||
        item.observation !== null ||
        item.host_reservation ||
        item.research_activation ||
        item.research_normalization
      )
        throw Error('Readonly release actual engine frontier differs');

      return issued;
    });

    if (
      !expectedFrontier.length ||
      new Set(expectedFrontier.map((entry) => entry.action_id)).size !== expectedFrontier.length ||
      !equal(frontierRequests, expectedFrontier)
    )
      throw Error('Readonly release actual engine frontier differs');

    const frontierJournalItems = groupedItems.get(frontier.waveIndex) ?? [],
      inertFrontier = inertItems.length === expectedFrontier.length && equal(inertRequests, expectedFrontier);

    if (inertFrontier) {
      if (frontierJournalItems.length !== 0) throw Error('Readonly release actual engine frontier differs');

      return false;
    }

    assertReadonlyReleaseObservedFrontier(
      expectedFrontier,
      frontierJournalItems,
      inertItems.length,
      equal,
      canonicalJsonDigest,
    );

    return true;
  };

  const observedFrontier = verifyFrontier();

  if (groupedItems.size !== verifiedWaves.size + (observedFrontier ? 1 : 0))
    throw Error('Readonly release actual engine completion differs');
}

function applyReadonlyRelease(
  host: ReadonlyHost,
  store: ReturnType<typeof createCliHostStateStore>,
  planPath: string,
  projectId: string,
) {
  const {
    root,
    request,
    canonicalJsonDigest,
    access,
    requestPath,
    requestBytes,
    runtimeConfigDigest,
    loadRuntimeConfig,
    work,
    config,
    row,
    state,
    suspendCompletedReadOnlyWork,
  } = host;

  const plan: unknown = JSON.parse(readFileSync(planPath, 'utf8'));

  if (!isReadonlyReleasePlan(plan)) throw Error('Readonly release frozen context changed');

  if (
    plan.schema !== 'CompletedReadonlyReleasePlan/v1' ||
    plan.request_digest !== canonicalJsonDigest(request) ||
    !access.readBytes(requestPath, 'readonly release replay').equals(requestBytes) ||
    runtimeConfigDigest(loadRuntimeConfig(root)) !== work.binding.config_digest
  )
    throw Error('Readonly release frozen context changed');

  const result = suspendCompletedReadOnlyWork({
    store,
    identity: request.identity,
    journal: { version: row.version, state, resume_status: 'ready_to_resume' },
    expectedWork: request.expectedWork,
    expectedLedger: request.expectedLedger,
    nativeSessionHandle: request.nativeSessionHandle,
    userRequestPointer: request.userRequestPointer,
    requestIntent: request.requestIntent,
    documentationContext: {
      repository_root: root,
      repository_id: request.identity.repository_id,
      project_id: projectId,
      work_id: request.identity.work_id,
    },
    config,
  });

  return {
    status: 'completed_readonly_owner_released',
    work_version: result.workVersion,
    ledger_version: result.ledgerVersion,
    rights_granted: false,
    canonical_acceptance: false,
    runtime_acceptance: false,
  };
}

function previewReadonlyRelease(host: ReadonlyHost, planPath: string) {
  const { mode, equal, selected, request, workspace, root } = host;

  if (!equal(selected.version, request.expectedWork) || !equal(workspace.ledger_version, request.expectedLedger))
    throw Error('Readonly release work/ledger CAS differs');

  if (mode === 'plan') {
    const plan = buildCompletedReadonlyReleasePlan(request);

    writeCompletedReadonlyReleasePlan(planPath, controllerJson(plan));
  }

  return {
    status: mode === 'plan' ? 'readonly_release_planned' : 'readonly_release_inspected',
    plan_ref: path.relative(root, planPath).replaceAll(path.sep, '/'),
    rights_granted: false,
  };
}

async function releaseCompletedReadonly(args: string[]) {
  const source = await readReadonlyReleaseHost(args);
  const host = bindReadonlyRelease(source, await import('../src/orchestration/final-assurance.ts'));
  const { root, mode, config, request, requestPath, databasePath, work, readAdmittedSessionIntake } = host;
  const { sessionBridgeDatabasePath } = host.engineTools;
  const engine = openCliWorkspaceDatabase(root, sessionBridgeDatabasePath(root, config), request.workspace_id, true);

  try {
    verifyReadonlyReleaseEngine(host, engine);
  } finally {
    closeWorkspaceDatabaseWithAdmission(engine);
  }

  const planPath = path.join(
    path.dirname(path.resolve(root, requestPath)),
    'readonly-release-plan-' + request.identity.work_id + '.json',
  );

  const projectId = request.identity.project_ids[0];

  if (!projectId) throw Error('Readonly release identity differs');

  const database =
    mode === 'inspect'
      ? openCliWorkspaceDatabase(root, databasePath, request.workspace_id, true)
      : openCliHostStateDatabase(root, databasePath, request.workspace_id);

  try {
    const store = createCliHostStateStore(database, request.workspace_id),
      intake = readAdmittedSessionIntake(root, store, request.identity);

    if (
      intake.native_session_handle !== request.nativeSessionHandle ||
      readonlyReleaseOriginalOwnerDiffers(readonlyReleaseThreadId(work.binding), request.identity.thread_id)
    )
      throw Error('Readonly release original owner differs');

    if (mode === 'apply' || mode === 'resume') return applyReadonlyRelease(host, store, planPath, projectId);

    return previewReadonlyRelease(host, planPath);
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}

function completedSourceOwnerConfigMatches(
  baseline: import('../src/config/runtime-config.ts').AgentRuntimeConfig,
  current: import('../src/config/runtime-config.ts').AgentRuntimeConfig,
): boolean {
  const oldExecutor = baseline.agents.profiles.executor;
  const executor = current.agents.profiles.executor;

  if (
    !oldExecutor ||
    !executor ||
    baseline.schema !== 'AgentRuntimeConfig/v1' ||
    current.schema !== 'AgentRuntimeConfig/v1'
  )
    return false;

  return (
    canonicalJson(baseline) ===
    canonicalJson({
      ...current,
      agents: {
        ...current.agents,
        profiles: { ...current.agents.profiles, executor: { ...executor, model: oldExecutor.model } },
      },
    })
  );
}

async function completedSourceOwnerEvidence(
  access: import('../src/config/safe-repository-access.ts').SafeRepositoryAccess,
) {
  const { currentNativeSelfAttestation } = await import('./runtime-config-rebind.ts');

  const { LEGACY_RUNTIME_CONFIGURATION_PATH, RUNTIME_INITIALIZATION_PATH } =
    await import('../src/config/project-paths.ts');

  const native = currentNativeSelfAttestation();
  let runtime: string;

  if (native) {
    runtime = digest(Buffer.from(canonicalJson(native)));
  } else {
    const { runtimePackageAccess } = await import('../src/config/runtime-config.ts');

    const { repositoryReadOnlyObservation, SafeRepositoryLockContentionError } =
      await import('../src/config/safe-repository-access.ts');

    const { runtimeExecutableInventory } = await import('../tooling/maintained-source-inventory.ts');
    const { snapshotDeclaredSources } = await import('../src/orchestration/scoped-source-snapshot.ts');
    const source = runtimePackageAccess();

    const capture = (reader: Pick<typeof source, 'fileExists' | 'listFiles' | 'readBytes' | 'readStableBytes'>) =>
      snapshotDeclaredSources(reader, runtimeExecutableInventory(source.repository_root, 'source', reader));

    const observation = repositoryReadOnlyObservation(source);
    let snapshot: ReturnType<typeof capture>;

    try {
      snapshot = capture({ ...observation, readStableBytes: observation.readBytes });
    } catch (error) {
      // Leave abandoned-lock recovery and contention refusal to the ordinary CAS owner.
      if (!(error instanceof SafeRepositoryLockContentionError)) throw error;
      snapshot = capture(source);
    }

    if (snapshot.entries.some((entry) => !entry.exists))
      throw Error('Terminal owner executing Source inventory changed');
    runtime = snapshot.digest;
  }

  return digest(
    Buffer.from(
      canonicalJson({
        runtime,
        config: digest(
          access.readCapturedBytes(
            LEGACY_RUNTIME_CONFIGURATION_PATH,
            'terminal owner current configuration',
            1024 * 1024,
          ),
        ),
        receipt: digest(
          access.readCapturedBytes(RUNTIME_INITIALIZATION_PATH, 'terminal owner initialization receipt', 1024 * 1024),
        ),
      }),
    ),
  );
}

/** @param {string[]} args */
function terminalOwnerOptions(args: string[]) {
  if (args.length !== 10) throw Error('Terminal owner release requires its exact argument set');
  const values = collectOwnerOptions(args, 'Terminal owner release arguments are invalid');

  const projectRoot = values['--project-root'],
    requestPath = values['--request'];

  if (!projectRoot || !path.isAbsolute(projectRoot) || !requestPath || !boundaryIsPreparedRelativePath(requestPath))
    throw Error('Terminal owner release root or request path is invalid');

  return { values, projectRoot, requestPath };
}

async function readTerminalOwnerCommand(args: string[]) {
  const { values, projectRoot, requestPath } = terminalOwnerOptions(args);

  const root = realpathSync(projectRoot),
    { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts'),
    access = requireSafeRepositoryAccess(root),
    requestBytes = access.readCapturedBytes(requestPath, 'terminal owner release request', 65536);

  let header: unknown;

  try {
    header = JSON.parse(decodeTerminalOwnerText(requestBytes, 'terminal owner release request'));
  } catch {
    throw Error('Terminal owner release request must be bounded strict UTF-8 JSON');
  }

  if (!isRecord(header) || header.schema !== 'TerminalOwnerReleaseRequest/v1')
    throw Error('Terminal owner release request schema differs');
  const mode = values['--mode'];

  if (mode !== 'inspect' && mode !== 'apply') throw Error('Terminal owner release mode is invalid');
  const expectedArguments = ['--mode', '--project-root', '--native-session-handle', '--baseline-config', '--request'];

  if (
    !exactKeys(values, expectedArguments) ||
    !isString(values['--native-session-handle']) ||
    !boundaryIsPreparedRelativePath(values['--baseline-config'])
  )
    throw Error('Terminal owner release arguments invalid');

  if (!isTerminalOwnerReleaseRequest(header, mode)) throw Error('Terminal owner release request shape is invalid');

  return {
    root,
    access,
    requestPath,
    requestBytes,
    request: header,
    mode,
    baselinePath: values['--baseline-config']!,
    nativeSessionHandle: values['--native-session-handle']!,
  };
}

type TerminalOwnerCommand = Awaited<ReturnType<typeof readTerminalOwnerCommand>>;

async function terminalOwnerConfiguration(command: TerminalOwnerCommand) {
  const { access, request, root, baselinePath } = command;
  const { identity } = request;

  if (identity.project_ids.length !== 1 || !identity.work_id || request.attempt <= 0)
    throw Error('Terminal owner work identity invalid');

  const baselineBytes = access.readCapturedBytes(baselinePath, 'terminal owner original configuration', 1024 * 1024);

  const { parseRuntimeConfigYaml, loadRuntimeConfig, runtimeConfigDigest } =
      await import('../src/config/runtime-config.ts'),
    originalConfig = parseRuntimeConfigYaml(decodeTerminalOwnerText(baselineBytes, 'terminal owner baseline')),
    currentConfig = loadRuntimeConfig(root),
    currentConfigDigest = runtimeConfigDigest(currentConfig),
    originalConfigDigest = runtimeConfigDigest(originalConfig),
    { readRuntimeInitializationAuthority } = await import('../src/runtime-initialization.ts'),
    currentAuthority = readRuntimeInitializationAuthority(root, currentConfig),
    { deriveWorkspaceId } = await import('../src/workspace-identity.ts'),
    { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts'),
    { parseSessionBridgeRequest } = await import('../src/orchestration/mastra-session-bridge-contract.ts'),
    workspaceId = deriveWorkspaceId(currentConfig.repository.repository_id, root),
    digestJson = canonicalJsonDigest;

  return {
    baselineBytes,
    originalConfig,
    currentConfig,
    currentConfigDigest,
    originalConfigDigest,
    currentAuthority,
    workspaceId,
    digestJson,
    parseSessionBridgeRequest,
    loadRuntimeConfig,
    runtimeConfigDigest,
    readRuntimeInitializationAuthority,
  };
}

type TerminalOwnerConfiguration = Awaited<ReturnType<typeof terminalOwnerConfiguration>>;

function requireCompletedSourceBaseline(request: TerminalOwnerCommand['request'], config: TerminalOwnerConfiguration) {
  const { currentAuthority, workspaceId, digestJson, originalConfig, currentConfig } = config;

  if (request.requestIntent !== 'next_work' || currentAuthority.format !== 'RuntimeInitialization/v1')
    throw Error('Completed Source owner requires next_work and RuntimeInitialization/v1');

  if (currentAuthority.binding.workspace_id !== workspaceId)
    throw Error('Completed Source owner workspace identity differs from the initialization receipt');

  if (
    currentAuthority.receipt.bundle !== originalConfig.runtime.bundle ||
    digestJson(currentAuthority.binding.project_ids) !==
      digestJson(originalConfig.projects.map((project) => project.project_id).sort()) ||
    currentAuthority.binding.integrations_digest !== digestJson(originalConfig.integrations)
  )
    throw Error(
      'Completed Source owner baseline bundle, projects or integrations differ from the initialization receipt',
    );

  if (!completedSourceOwnerConfigMatches(originalConfig, currentConfig))
    throw Error('Completed Source owner requires the accepted baseline and an executor-model-only configuration delta');
}

function requireTerminalOwnerConfiguration(
  request: TerminalOwnerCommand['request'],
  config: TerminalOwnerConfiguration,
) {
  const { identity } = request;
  const { currentAuthority, currentConfig, originalConfig, originalConfigDigest, currentConfigDigest } = config;
  const completedSource = request.kind === 'completed_source_workflow';

  if (
    currentAuthority.binding.repository_id !== identity.repository_id ||
    !currentConfig.projects.some((project) => project.project_id === identity.project_ids[0]) ||
    currentAuthority.binding.config_digest !== (completedSource ? originalConfigDigest : currentConfigDigest)
  )
    throw Error('Terminal owner current accepted configuration differs');

  if (completedSource) requireCompletedSourceBaseline(request, config);

  if (
    originalConfig.repository.repository_id !== identity.repository_id ||
    !originalConfig.projects.some((project) => project.project_id === identity.project_ids[0])
  )
    throw Error('Terminal owner original configuration identity differs');

  if (request.kind === 'corrective_source_frontier' && originalConfigDigest !== currentConfigDigest)
    throw Error('Corrective terminal owner requires the current accepted configuration');

  return completedSource;
}

type TerminalOwnerLedger = import('../src/host-state.ts').CoordinationLedger;

function terminalOwnerEntries(
  history: TerminalOwnerLedger,
  ticketId: string,
  replay: boolean,
  supplied?: TerminalOwnerReleaseInspection,
) {
  const tickets = history.tickets.filter((ticket) => ticket.ticket_id === ticketId);

  if (tickets.length !== 1 || !tickets[0]) throw Error('Terminal owner ticket is missing or ambiguous');

  const claims = replay
    ? history.claims.filter((entry) => entry.claim_id === supplied?.ownerClaimId)
    : history.claims.filter((entry) => entry.ticket_id === ticketId && entry.status === 'active');

  if (claims.length !== 1 || !claims[0]) throw Error('Terminal owner exact claim is missing or ambiguous');

  return { ticket: tickets[0], claim: claims[0] };
}

function requireTerminalOwnerState(
  { ticket, claim }: ReturnType<typeof terminalOwnerEntries>,
  lease: TerminalOwnerSession['work']['lease'],
) {
  if (lease) {
    if (claim.generation !== lease.generation || ticket.generation !== lease.generation)
      throw Error('Terminal owner ticket, claim and lease generation differ');

    return;
  }

  if (ticket.status !== 'released' || claim.status !== 'released')
    throw Error('Terminal owner replay has a third-state ticket or claim');
}

function terminalOwnerComparison(inspection: TerminalOwnerReleaseInspection, replay: boolean) {
  if (!replay) return inspection;

  const { expectedWork: _work, expectedLedger: _ledger, ...bindings } = inspection;

  return bindings;
}

function terminalOwnerInspection(
  command: TerminalOwnerCommand,
  current: TerminalOwnerReleaseInspection,
  replay: boolean,
  digestJson: TerminalOwnerConfiguration['digestJson'],
) {
  if (command.mode === 'inspect') return current;
  const supplied = command.request.inspection;

  if (!supplied) throw Error('Terminal owner apply inspection is missing');

  if (digestJson(terminalOwnerComparison(supplied, replay)) !== digestJson(terminalOwnerComparison(current, replay)))
    throw Error('Terminal owner request, evidence, owner or fresh CAS binding changed');

  return supplied;
}

async function prepareTerminalOwner(args: string[]) {
  const command = await readTerminalOwnerCommand(args);
  const { request, access } = command;
  const config = await terminalOwnerConfiguration(command);
  const completedSource = requireTerminalOwnerConfiguration(request, config);
  const completedSourceBinding = completedSource ? await completedSourceOwnerEvidence(access) : null;

  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts'),
    { readAdmittedSessionIntake } = await import('../src/orchestration/admitted-session-execution.ts'),
    { configuredReadonlyAssignment, validateWorkSessionBindingAndReturnCorrectiveAuthority } =
      await import('../src/orchestration/final-assurance.ts'),
    { inspectTerminalOwnerWork, suspendTerminalOwnerWork } = await import('../src/orchestration/suspend-local-work.ts');

  return {
    command,
    config,
    completedSource,
    completedSourceBinding,
    sessionHandoffDatabasePath,
    readAdmittedSessionIntake,
    configuredReadonlyAssignment,
    validateWorkSessionBindingAndReturnCorrectiveAuthority,
    inspectTerminalOwnerWork,
    suspendTerminalOwnerWork,
  };
}

type TerminalOwnerContext = Awaited<ReturnType<typeof prepareTerminalOwner>>;

function readTerminalOwnerSession(ctx: TerminalOwnerContext, store: ReturnType<typeof createCliHostStateStore>) {
  const {
    command: { root, request, nativeSessionHandle },
    config: { workspaceId },
    readAdmittedSessionIntake,
  } = ctx;

  const { identity } = request;

  const current = store.readWorkSessionSnapshot(identity, request.attempt),
    work = current.host.work,
    ledger = current.host.ledger,
    journal = current.journal;

  if (!work || !ledger || !current.host.workVersion || !current.host.ledgerVersion || !journal)
    throw Error('Terminal owner Host work, ledger or journal is unavailable');
  const intake = readAdmittedSessionIntake(root, store, identity);

  if (intake.native_session_handle !== nativeSessionHandle)
    throw Error('Terminal owner original native-session handle differs');

  if (journal.state.workspace_id !== workspaceId || journal.state.attempt !== request.attempt)
    throw Error('Terminal owner journal workspace or attempt differs');

  return {
    store,
    work,
    ledger,
    journal,
    intake,
    workVersion: current.host.workVersion,
    ledgerVersion: current.host.ledgerVersion,
    maintenanceGeneration: current.host.maintenanceGeneration,
  };
}

type TerminalOwnerSession = ReturnType<typeof readTerminalOwnerSession>;

function terminalOwnerJournal({ journal }: TerminalOwnerSession, completedSource: boolean) {
  const allItems = [...journal.state.completed.flatMap((wave) => wave.items), ...journal.state.items],
    scope = allItems[0]?.request.scope_digest;

  if (scope === undefined || allItems.some((item) => item.request.scope_digest !== scope))
    throw Error('Terminal owner journal scope is missing or mixed');

  const resumeStatus = allItems.some((item) => item.issue_id !== null && item.observation === null)
    ? 'issued_outcome_uncertain'
    : completedSource && journal.state.step_id === null && journal.state.items.length === 0
      ? 'complete'
      : 'ready_to_resume';

  const journalSnapshot: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot = {
    state: journal.state,
    version: journal.version,
    resume_status: resumeStatus,
  };

  return { scope, allItems, journalSnapshot };
}

type TerminalOwnerJournal = ReturnType<typeof terminalOwnerJournal>;

type TerminalOwnerEngine = Awaited<ReturnType<typeof terminalOwnerEngine>>;

type TerminalOwnerEvidence =
  | ({ kind: 'corrective_source_frontier' } & ReturnType<typeof correctiveTerminalOwnerAuthority> & TerminalOwnerEngine)
  | ({ kind: 'ordinary_completed_writer_failed_test' } & Awaited<ReturnType<typeof ordinaryTerminalOwnerEvidence>> &
      TerminalOwnerEngine)
  | { kind: 'completed_source_workflow'; authorityBinding: string }
  | ({ kind: 'observed_terminal_readonly' } & ReturnType<typeof readonlyTerminalOwnerEvidence>);

function correctiveTerminalOwnerAuthority(ctx: TerminalOwnerContext, { work, journal }: TerminalOwnerSession) {
  const {
    validateWorkSessionBindingAndReturnCorrectiveAuthority,
    command: { root },
    config: { digestJson },
  } = ctx;

  const authority = validateWorkSessionBindingAndReturnCorrectiveAuthority(
    work,
    {
      attempt: journal.state.attempt,
      run_id: journal.state.run_id,
      corrective_execution: journal.state.corrective_execution ?? null,
    },
    root,
  );

  if (!authority || !journal.state.corrective_execution)
    throw Error('Corrective terminal owner consumed authority is missing');

  return { authorityBinding: digestJson({ authority, execution: journal.state.corrective_execution }) };
}

async function ordinaryTerminalOwnerEvidence(ctx: TerminalOwnerContext, session: TerminalOwnerSession) {
  const { work, journal, intake, store } = session;

  const {
    command: { root, request, requestBytes, nativeSessionHandle },
    config: { digestJson, originalConfigDigest },
  } = ctx;

  const { identity, inspection: suppliedInspection } = request;

  const tester = journal.state.items[0],
    historical = journal.state.source_scope;

  if (
    !historical ||
    journal.state.items.length !== 1 ||
    !tester?.issue_id ||
    !tester.observation ||
    tester.observation.status !== 'reported_failed'
  )
    throw Error('Ordinary terminal owner failed tester or historical Source missing');
  const terminalIssue = { action_id: tester.request.action_id, issue_id: tester.issue_id };

  const verifiedCurrentSource = store.snapshotHistoricalTaskSourceSources({
    terminalRequestDigest: suppliedInspection ? terminalRequestDigest(requestBytes, suppliedInspection) : undefined,
    identity,
    threadId: nativeSessionHandle,
    attempt: request.attempt,
    canonicalHostRoot: root,
    paths: work.lifecycle.scope.fingerprint_paths,
  });

  const { compareScopedSourceSnapshots } = await import('../src/orchestration/scoped-source-snapshot-comparison.ts');

  const sourceEvidence = {
    historicalSourceDigest: historical.digest,
    currentSourceDigest: verifiedCurrentSource.digest,
    drift: compareScopedSourceSnapshots(historical, verifiedCurrentSource),
  };

  const authorityBinding = digestJson({ intake, originalConfigDigest, ...sourceEvidence, terminalIssue });

  return { authorityBinding, terminalIssue, verifiedCurrentSource, sourceEvidence };
}

async function terminalOwnerEngine(ctx: TerminalOwnerContext, session: TerminalOwnerSession, scope: string) {
  const {
    command: { root, request },
    config: { currentConfig, digestJson },
  } = ctx;

  const { identity } = request;
  const { work, journal, intake } = session;

  const { workflowWorkItemSchema } = await import('../src/orchestration/workflow-session-reservation-contract.ts'),
    workItem = workflowWorkItemSchema.parse(intake.work_item),
    selection: WorkItemSelection = {
      team: work.binding.team_id,
      kind: workItem.canonical_kind,
      intent: workItem.intent,
      project: workItem.project_id,
      risk_flags: [...workItem.risk_flags],
      labels: [...workItem.labels],
    },
    context = { work_id: identity.work_id, attempt: request.attempt, scope_digest: scope },
    readerBinding = {
      repositoryRoot: root,
      selection,
      context,
      workflowId: work.binding.workflow_id,
      runId: journal.state.run_id,
      lifecycleRisk: work.lifecycle.risk,
      correctiveExecution: journal.state.corrective_execution ?? undefined,
    },
    reader = await import('../src/orchestration/session-engine-snapshot.ts');

  const readEngine = (config: typeof currentConfig) => reader.readSessionEngineSnapshot({ ...readerBinding, config });
  const engineSnapshot = readEngine(currentConfig);

  if (!engineSnapshot) throw Error('Corrective terminal persisted engine snapshot is missing');

  return { engineSnapshot, readEngine, engineBinding: digestJson(engineSnapshot) };
}

function readonlyTerminalOwnerEvidence(ctx: TerminalOwnerContext, allItems: TerminalOwnerJournal['allItems']) {
  const {
    command: { request, nativeSessionHandle, access },
    config: { originalConfigDigest, originalConfig, parseSessionBridgeRequest, digestJson },
    configuredReadonlyAssignment,
  } = ctx;

  const { identity } = request;
  const evidenceRefs: { readonly path: string; readonly bytes: Buffer; readonly sha256: string }[] = [];

  const evidence = request.evidence!;

  for (const ref of [evidence.originalIssue, evidence.originalDispatch, evidence.frozenBrief])
    if (!ref.path.startsWith(`.agent/work/${identity.work_id}/`))
      throw Error('Readonly terminal original issue, dispatch and brief must remain in their old work record');

  for (const ref of [evidence.currentTask, evidence.currentThread])
    if (!ref.path.startsWith('.agent/work/'))
      throw Error('Readonly terminal builtin provenance must remain in the work evidence store');

  const capture = (ref: TerminalOwnerEvidenceReference, label: string) => {
    const bytes = access.readCapturedBytes(ref.path, label, 1024 * 1024);

    if (digest(bytes) !== ref.sha256) throw Error(`${label} bytes or digest differ`);
    evidenceRefs.push({ path: ref.path, bytes, sha256: ref.sha256 });

    return bytes;
  };

  const issueBytes = capture(evidence.originalIssue, 'original readonly issue binding'),
    dispatchBytes = capture(evidence.originalDispatch, 'original readonly dispatch'),
    briefBytes = capture(evidence.frozenBrief, 'frozen readonly worker brief'),
    taskBytes = capture(evidence.currentTask, 'current builtin task status'),
    threadBytes = capture(evidence.currentThread, 'current builtin thread read'),
    issued = parseTerminalOwnerEvidenceJson(issueBytes, 'original readonly issue binding'),
    dispatch = parseTerminalOwnerEvidenceJson(dispatchBytes, 'original readonly dispatch'),
    task = parseTerminalOwnerEvidenceJson(taskBytes, 'current builtin task status'),
    threadRead = parseTerminalOwnerEvidenceJson(threadBytes, 'current builtin thread read'),
    provenance = requireTerminalReadonlyProvenance(
      issued,
      dispatch,
      task,
      threadRead,
      decodeTerminalOwnerText(briefBytes, 'frozen readonly worker brief'),
      {
        identity,
        attempt: request.attempt,
        nativeSessionHandle,
        originalConfigDigest,
        originalConfig,
        items: allItems,
        configuredReadonlyAssignment,
        parseRequest: parseSessionBridgeRequest,
        digestJson,
      },
    );

  const terminalIssue = { action_id: provenance.actionId, issue_id: provenance.issueId };
  const evidenceBinding = digestJson(evidenceRefs.map(({ path: refPath, sha256 }) => ({ path: refPath, sha256 })));

  return { authorityBinding: provenance.binding, terminalIssue, evidenceRefs, evidenceBinding };
}

async function terminalOwnerEvidence(
  ctx: TerminalOwnerContext,
  session: TerminalOwnerSession,
  journal: TerminalOwnerJournal,
): Promise<TerminalOwnerEvidence> {
  const { kind } = ctx.command.request;
  const { currentConfigDigest, originalConfigDigest, digestJson } = ctx.config;
  const { work, intake } = session;

  switch (kind) {
    case 'completed_source_workflow': {
      if (work.binding.config_digest !== originalConfigDigest)
        throw Error('Completed Source owner Work does not match its accepted baseline');

      const { completedSourceBinding } = ctx;

      return { kind, authorityBinding: digestJson({ intake, originalConfigDigest, completedSourceBinding }) };
    }

    case 'observed_terminal_readonly':
      if (work.binding.config_digest !== originalConfigDigest)
        throw Error('Readonly terminal owner original configuration binding differs');

      return { kind, ...readonlyTerminalOwnerEvidence(ctx, journal.allItems) };
    case 'corrective_source_frontier':
    case 'ordinary_completed_writer_failed_test':
      if (work.binding.config_digest !== currentConfigDigest || originalConfigDigest !== currentConfigDigest)
        throw Error('Terminal owner Work is not bound to current accepted configuration');

      if (kind === 'corrective_source_frontier')
        return {
          kind,
          ...correctiveTerminalOwnerAuthority(ctx, session),
          ...(await terminalOwnerEngine(ctx, session, journal.scope)),
        };

      return {
        kind,
        ...(await ordinaryTerminalOwnerEvidence(ctx, session)),
        ...(await terminalOwnerEngine(ctx, session, journal.scope)),
      };
  }
}

function resolveTerminalOwner(ctx: TerminalOwnerContext, session: TerminalOwnerSession) {
  const { request } = ctx.command;
  const { identity, inspection: suppliedInspection } = request;
  const { store, work, ledger, journal, workVersion } = session;
  const leaseTicketId = work.lease?.ticket_id ?? suppliedInspection?.ownerTicketId;

  if (!leaseTicketId) throw Error('Terminal owner exact ticket is unavailable');

  const archive = work.lease
    ? undefined
    : store.readTerminalReleaseArchive({
        identity: { ...identity, project_ids: [...identity.project_ids] },
        attempt: request.attempt,
        run_id: work.execution.run_id!,
        work_version: workVersion,
        journal_version: journal.version,
      });

  const entries = terminalOwnerEntries(archive?.ledger ?? ledger, leaseTicketId, !work.lease, suppliedInspection);

  return { entries, archive };
}

function bindTerminalOwner(ctx: TerminalOwnerContext, session: TerminalOwnerSession, evidence: TerminalOwnerEvidence) {
  const {
    command,
    config: { digestJson, currentAuthority, baselineBytes, currentConfigDigest },
  } = ctx;

  const { nativeSessionHandle, requestBytes, request } = command;
  const { inspection: suppliedInspection, ...base } = request;
  const { work, workVersion, ledgerVersion, maintenanceGeneration, journal } = session;
  const { archive, entries } = resolveTerminalOwner(ctx, session);
  const { ticket, claim } = entries;

  const authorityBinding = digestJson({
    acceptedAuthority: currentAuthority,
    terminalBinding: evidence.authorityBinding,
  });

  const currentInspection: TerminalOwnerReleaseInspection = {
    expectedWork: workVersion,
    expectedLedger: ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration:
      archive && suppliedInspection ? suppliedInspection.expectedMaintenanceGeneration : maintenanceGeneration,
    currentConfigBinding: currentConfigDigest,
    authorityBinding,
    baselineBinding: digest(baselineBytes),
    engineBinding: 'engineBinding' in evidence ? evidence.engineBinding : null,
    requestBinding: digestJson(base),
    evidenceBinding: 'evidenceBinding' in evidence ? evidence.evidenceBinding : null,
    ownerTicketId: ticket.ticket_id,
    ownerClaimId: claim.claim_id,
    ownerGeneration: ticket.generation,
    nativeSessionHandle,
  };

  requireTerminalOwnerState(entries, work.lease);

  const inspection = terminalOwnerInspection(command, currentInspection, !work.lease, digestJson),
    requestDigest = terminalRequestDigest(requestBytes, inspection);

  if (
    archive &&
    (archive.locator.terminal.requestDigest !== requestDigest ||
      archive.locator.terminal.fromRevision !== inspection.expectedLedger.revision)
  )
    throw Error('Terminal owner archived request differs');

  return { inspection, requestDigest, base, currentInspection };
}

function terminalOwnerSuspension(
  ctx: TerminalOwnerContext,
  session: TerminalOwnerSession,
  journalSnapshot: TerminalOwnerJournal['journalSnapshot'],
  evidence: TerminalOwnerEvidence,
  inspection: TerminalOwnerReleaseInspection,
): TerminalOwnerSuspension {
  const {
    command: { root, request, nativeSessionHandle },
    config: { currentConfig, originalConfig },
  } = ctx;

  const { identity } = request;
  const { store, maintenanceGeneration } = session;

  const suspensionValue = {
    store,
    identity,
    journal: journalSnapshot,
    expectedWork: inspection.expectedWork,
    expectedLedger: inspection.expectedLedger,
    expectedMaintenanceGeneration: maintenanceGeneration,
    nativeSessionHandle,
    userRequestPointer: request.userRequestPointer,
    requestIntent: request.requestIntent,
    documentationContext: {
      repository_root: root,
      repository_id: identity.repository_id,
      project_id: identity.project_ids[0]!,
      work_id: identity.work_id,
    },
    config: request.kind === 'corrective_source_frontier' ? currentConfig : originalConfig,
    kind: request.kind,
    ownerTicketId: inspection.ownerTicketId,
    ownerClaimId: inspection.ownerClaimId,
    ownerGeneration: inspection.ownerGeneration,
  };

  if ('engineSnapshot' in evidence) Object.assign(suspensionValue, { engineSnapshot: evidence.engineSnapshot });

  if ('terminalIssue' in evidence) Object.assign(suspensionValue, { terminalIssue: evidence.terminalIssue });

  if ('verifiedCurrentSource' in evidence)
    Object.assign(suspensionValue, { verifiedCurrentSource: evidence.verifiedCurrentSource });

  return suspensionValue;
}

function requireTerminalOwnerBytes(ctx: TerminalOwnerContext, evidence: TerminalOwnerEvidence) {
  const {
    command: { access, requestPath, requestBytes, baselinePath },
    config: { baselineBytes },
  } = ctx;

  if (!access.readCapturedBytes(requestPath, 'terminal owner request stability', 65536).equals(requestBytes))
    throw Error('Terminal owner request changed before CAS');

  if (!access.readCapturedBytes(baselinePath, 'terminal owner baseline stability', 1024 * 1024).equals(baselineBytes))
    throw Error('Terminal owner baseline changed before CAS');

  if (evidence.kind !== 'observed_terminal_readonly') return;

  for (const captured of evidence.evidenceRefs)
    if (
      !access.readCapturedBytes(captured.path, 'terminal owner evidence stability', 1024 * 1024).equals(captured.bytes)
    )
      throw Error('Terminal owner evidence changed before CAS');
}

async function applyTerminalOwner(
  ctx: TerminalOwnerContext,
  session: TerminalOwnerSession,
  evidence: TerminalOwnerEvidence,
  suspension: TerminalOwnerSuspension,
  requestDigest: string,
) {
  const {
    command: { root, access, request },
    config: {
      loadRuntimeConfig,
      readRuntimeInitializationAuthority,
      runtimeConfigDigest,
      currentConfigDigest,
      digestJson,
      currentAuthority,
    },
    completedSource,
    completedSourceBinding,
    suspendTerminalOwnerWork,
  } = ctx;

  const { work, journal } = session;
  requireTerminalOwnerBytes(ctx, evidence);

  const freshConfig = loadRuntimeConfig(root),
    freshAuthority = readRuntimeInitializationAuthority(root, freshConfig);

  if (
    runtimeConfigDigest(freshConfig) !== currentConfigDigest ||
    digestJson(freshAuthority) !== digestJson(currentAuthority) ||
    (completedSource && (await completedSourceOwnerEvidence(access)) !== completedSourceBinding)
  )
    throw Error('Terminal owner current configuration or accepted authority changed before CAS');

  if ('readEngine' in evidence) {
    const freshEngine = evidence.readEngine(freshConfig);

    if (digestJson(freshEngine) !== evidence.engineBinding)
      throw Error('Terminal owner persisted engine changed before CAS');
  }

  const result = suspendTerminalOwnerWork(suspension, requestDigest);

  return {
    status: work.lease ? 'terminal_owner_released' : 'terminal_owner_release_replayed',
    work_version: result.workVersion,
    ledger_version: result.ledgerVersion,
    journal_version: journal.version,
    rights_granted: false,
    caller_identity_authenticated: false,
    runtime_acceptance: false,
    native_outcome: {
      corrective_source_frontier: 'terminal_source_frontier',
      observed_terminal_readonly: 'preserved_unknown',
      completed_source_workflow: 'completed_source_workflow',
      ordinary_completed_writer_failed_test: 'ordinary_completed_writer_failed_test',
    }[request.kind],
  };
}

async function releaseTerminalOwner(args: string[]) {
  const ctx = await prepareTerminalOwner(args);

  const {
    command: { root, mode },
    config: { currentConfig, workspaceId },
    sessionHandoffDatabasePath,
    inspectTerminalOwnerWork,
  } = ctx;

  const db = openCliWorkspaceDatabase(
    root,
    sessionHandoffDatabasePath(root, currentConfig),
    workspaceId,
    mode === 'inspect',
  );

  try {
    const store = createCliHostStateStore(db, workspaceId, undefined, undefined, undefined, undefined, root);
    const session = readTerminalOwnerSession(ctx, store);
    const journal = terminalOwnerJournal(session, ctx.completedSource);
    const evidence = await terminalOwnerEvidence(ctx, session, journal);
    const { inspection, requestDigest, base, currentInspection } = bindTerminalOwner(ctx, session, evidence);
    const suspension = terminalOwnerSuspension(ctx, session, journal.journalSnapshot, evidence, inspection);

    if (mode === 'inspect') {
      inspectTerminalOwnerWork(suspension, requestDigest);

      const inspectedResult = {
        status: 'terminal_owner_release_inspected',
        request: { ...base, inspection: currentInspection },
      };

      if ('sourceEvidence' in evidence) Object.assign(inspectedResult, { sourceEvidence: evidence.sourceEvidence });

      return Object.assign(inspectedResult, {
        rights_granted: false,
        caller_identity_authenticated: false,
        runtime_acceptance: false,
      });
    }

    return await applyTerminalOwner(ctx, session, evidence, suspension, requestDigest);
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}

function collectOwnerOptions(args: string[], invalid: string) {
  const values: Record<string, string> = {};

  for (let index = 0; index < args.length; index += 2) {
    const key = runOptionKey(args[index]),
      value = args[index + 1];

    if (Object.hasOwn(values, key) || !value) throw Error(invalid);
    values[key] = value;
  }

  return values;
}

function historicalOwnerOptions(args: string[]) {
  if (![10, 12].includes(args.length))
    throw Error('Historical release requires mode, exact root, owner, baseline and request');

  const values = collectOwnerOptions(args, 'Historical release arguments invalid');

  const mode = runOptionKey(values['--mode']),
    projectRoot = runOptionKey(values['--project-root']);

  if (
    Object.keys(values).sort().join('|') !==
      [
        '--mode',
        '--project-root',
        '--native-session-handle',
        '--baseline-config',
        '--request',
        ...(Object.hasOwn(values, '--context-history') ? ['--context-history'] : []),
      ]
        .sort()
        .join('|') ||
    !isHistoricalReleaseMode(mode) ||
    !path.isAbsolute(projectRoot)
  )
    throw Error('Historical release mode or argument set invalid');

  return { values, mode, projectRoot };
}

async function releaseHistoricalOwner(
  args: string[],
  unissuedOwner = false,
  settledResearch = false,
  readonlyBookkeeping = false,
) {
  const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts');
  const { values, mode, projectRoot } = historicalOwnerOptions(args);
  const root = realpathSync(projectRoot);
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { inspectHistoricalOwnerContext } = await import('./runtime-config-rebind.ts');
  const { loadRuntimeConfig, runtimeConfigDigest } = await import('../src/config/runtime-config.ts');
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts');
  const { readAdmittedSessionIntake } = await import('../src/orchestration/admitted-session-execution.ts');
  const { compareScopedSourceSnapshots } = await import('../src/orchestration/scoped-source-snapshot-comparison.ts');

  const { inspectHistoricalOwnerWork, suspendHistoricalOwnerWork } =
    await import('../src/orchestration/suspend-local-work.ts');

  const access = requireSafeRepositoryAccess(root),
    requestPath = requireOption(values['--request'], '--request'),
    baselinePath = requireOption(values['--baseline-config'], '--baseline-config'),
    nativeSessionHandle = requireOption(values['--native-session-handle'], '--native-session-handle');
  /** @param {unknown} value @returns {value is string} */

  const relative = (value: unknown): value is string =>
    isStringValue(value) &&
    value.length > 0 &&
    value.length <= 2048 &&
    !value.includes('\\') &&
    !/^(?:\/|[A-Za-z]:)/.test(value) &&
    !/\p{Cc}/u.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');

  const readReleaseRequest = () => {
    if (!relative(requestPath) || !relative(baselinePath))
      throw Error('Historical release references must be bounded repository-relative paths');
    const requestBytes = access.readBytes(requestPath, 'historical owner request');

    if (requestBytes.length > 65536) throw Error('Historical release request exceeds bound');

    const contract = historicalOwnerReleaseContract(readonlyBookkeeping, settledResearch, unissuedOwner),
      decodedRequest = parseHistoricalOwnerReleaseRequest(
        requestBytes.toString('utf8'),
        contract.schema,
        contract.predicates,
        mode,
      ),
      { inspection: suppliedInspection, ...base } = decodedRequest;

    const writer = base.predicate === 'settled_writer_failed_validators';

    if (
      (writer ? !isString(base.preimage_ref) : Object.hasOwn(base, 'preimage_ref')) ||
      (mode === 'inspect' ? suppliedInspection !== undefined : !suppliedInspection)
    )
      throw Error('Historical release request shape or predicate invalid');

    return { writer, requestBytes, base, suppliedInspection };
  };

  const { writer, requestBytes, base, suppliedInspection } = readReleaseRequest();
  const historyRef = values['--context-history'];

  const readHistory = () => {
    if (historyRef === undefined) return { historyBytes: undefined, originalContexts: undefined };

    if (!relative(historyRef)) throw Error('Historical context history path differs');
    const historyBytes = access.readBytes(historyRef, 'original caller context export');

    if (historyBytes.length > 1024 * 1024) throw Error('Historical context history exceeds bound');
    /** @type {unknown} */
    let body: unknown;

    try {
      body = JSON.parse(historyBytes.toString('utf8'));
    } catch {
      throw Error('Historical context history must be an original run result');
    }

    const current = loadRuntimeConfig(root);

    if (!isHistoricalRunHistory(body)) throw Error('Historical context history must be an original run result');

    const host = inspectCliHostWorkspaceDatabase(
      root,
      sessionHandoffDatabasePath(root, current),
      deriveWorkspaceId(current.repository.repository_id, root),
    );

    const journals = host.journals.filter(
      (entry) => entry.work_id === base.identity.work_id && entry.attempt === base.attempt,
    );

    if (journals.length !== 1) throw Error('Historical context history Journal differs');
    const historyJournal = journals[0];

    if (!historyJournal) throw Error('Historical context history Journal differs');

    const state = historyJournal.state,
      items = [...state.items, ...state.completed.flatMap((wave) => wave.items)];

    const contexts = historicalConfiguredContexts(body.next_actions);

    if (!contexts.length || contexts.length > 256) throw Error('Historical context history is missing or excessive');

    const byDigest = Map.groupBy(items, (item) => item.request.configured_context_digest);

    const originalContexts = contexts.map((context) => {
      const matches = byDigest.get(context.digest);

      if (matches?.length !== 1) throw Error('Historical context history action differs');
      const request = requireHistoricalItem(matches[0]).request;

      return {
        action_id: request.action_id,
        wave_index: request.wave_index,
        stage_id: request.stage_id,
        work_id: state.work_id,
        attempt: state.attempt,
        context,
      };
    });

    return { historyBytes, originalContexts };
  };

  const { historyBytes, originalContexts } = readHistory();

  const original = inspectHistoricalOwnerContext(root, baselinePath, base.identity, base.attempt, originalContexts);

  const readPreimage = () => {
    if (!relative(base.preimage_ref)) throw Error('Historical preimage reference invalid');
    const preimageBytes = access.readBytes(base.preimage_ref, 'complete original source preimage');

    if (preimageBytes.length > 1024 * 1024) throw Error('Historical preimage exceeds bound');
    /** @type {unknown} */
    let decodedPreimage: unknown;

    try {
      decodedPreimage = JSON.parse(preimageBytes.toString('utf8'));
    } catch {
      throw Error('Historical preimage must be one complete pure scoped snapshot');
    }

    if (!isHistoricalScopedSnapshot(decodedPreimage, relative))
      throw Error('Historical preimage must be one complete pure scoped snapshot');

    const originalScope = original.journal.state.source_scope;

    if (!originalScope) throw Error('Historical source preimage has no retained owner scope');
    compareScopedSourceSnapshots(decodedPreimage, originalScope);

    return { preimage: decodedPreimage, preimageBytes };
  };

  const { preimage, preimageBytes } = writer ? readPreimage() : { preimage: undefined, preimageBytes: undefined };

  const selectInspection = () => {
    const expectedLedger = original.workspace.ledger_version;

    if (!expectedLedger) throw Error('Historical release ledger version is unavailable');

    const inspection = {
      expectedWork: original.owner.version,
      expectedLedger,
      expectedJournal: original.journal.version,
      expectedMaintenanceGeneration: original.maintenanceGeneration,
      baseline_binding: original.baseline_binding,
      receipt_binding: original.receipt_binding,
      current_config_binding: runtimeConfigDigest(original.current),
      engine_binding: original.engine_binding,
      request_binding: canonicalJsonDigest(base),
      preimage_binding: writer && preimageBytes ? canonicalJsonDigest(preimageBytes.toString('utf8')) : null,
      nativeSessionHandle,
    };

    const selectedInspection = historicalReleaseInspection(mode, suppliedInspection, inspection);

    if (mode === 'apply') {
      const prior = original.owner.state.lease === null;
      /** @param {HistoricalOwnerReleaseInspection} value */

      const comparable = (value: HistoricalOwnerReleaseInspection) =>
        prior
          ? Object.fromEntries(
              Object.entries(value).filter(([key]) => !['expectedWork', 'expectedLedger'].includes(key)),
            )
          : value;

      if (canonicalJsonDigest(comparable(selectedInspection)) !== canonicalJsonDigest(comparable(inspection)))
        throw Error('Historical frozen configuration/engine/evidence or Work/Ledger/Journal/maintenance CAS changed');
    }

    return { inspection, selectedInspection };
  };

  const { inspection, selectedInspection } = selectInspection();

  const db = openCliWorkspaceDatabase(
    root,
    sessionHandoffDatabasePath(root, original.current),
    original.journal.state.workspace_id,
    mode === 'inspect',
  );

  try {
    const store = createCliHostStateStore(db, original.journal.state.workspace_id),
      intake = readAdmittedSessionIntake(root, store, base.identity);

    if (historicalReleaseOriginalOwnerDiffers(intake.native_session_handle, nativeSessionHandle))
      throw Error('Historical release original owner differs');

    const pending = [
      ...original.journal.state.items,
      ...original.journal.state.completed.flatMap((wave) => wave.items),
    ].filter((item) => item.issue_id !== null && item.observation === null);

    const suspension: HistoricalOwnerSuspension = /** @type {HistoricalOwnerSuspension} */ ({
      store,
      identity: base.identity,
      journal: {
        state: original.journal.state,
        version: original.journal.version,
        resume_status: unissuedOwner ? 'ready' : pending.length ? 'issued_outcome_uncertain' : 'ready_to_resume',
      },
      expectedWork: selectedInspection.expectedWork,
      expectedLedger: selectedInspection.expectedLedger,
      expectedMaintenanceGeneration: inspection.expectedMaintenanceGeneration,
      nativeSessionHandle,
      userRequestPointer: base.userRequestPointer,
      requestIntent: base.requestIntent,
      config: original.config,
      predicate: base.predicate,
      preimage,
      documentationContext: {
        repository_root: root,
        repository_id: base.identity.repository_id,
        project_id: base.identity.project_ids[0] ?? '',
        work_id: base.identity.work_id,
      },
    });

    if (mode === 'inspect') {
      inspectHistoricalOwnerWork(suspension);

      return {
        status: 'historical_owner_release_inspected',
        request: { ...base, inspection },
        rights_granted: false,
        caller_identity_authenticated: false,
        caller_authorization_required: true,
        runtime_acceptance: false,
      };
    }

    const verifyFrozenFiles = () => {
      if (
        !access.readBytes(requestPath, 'historical request stability').equals(requestBytes) ||
        (historyBytes &&
          historyRef &&
          !access.readBytes(historyRef, 'historical context stability').equals(historyBytes)) ||
        (writer &&
          base.preimage_ref &&
          preimageBytes &&
          !access.readBytes(base.preimage_ref, 'original preimage stability').equals(preimageBytes))
      )
        throw Error('Historical frozen request/preimage changed before CAS');
    };

    verifyFrozenFiles();

    const verifyCurrentAuthority = () => {
      const latest = inspectHistoricalOwnerContext(root, baselinePath, base.identity, base.attempt, originalContexts);

      if (
        latest.baseline_binding !== original.baseline_binding ||
        latest.receipt_binding !== original.receipt_binding ||
        latest.engine_binding !== original.engine_binding ||
        latest.maintenanceGeneration !== inspection.expectedMaintenanceGeneration ||
        canonicalJsonDigest(latest.current) !== canonicalJsonDigest(original.current)
      )
        throw Error('Historical original authority changed before CAS');
    };

    verifyCurrentAuthority();
    const result = suspendHistoricalOwnerWork(suspension);

    return {
      status: 'historical_owner_released',
      work_version: result.workVersion,
      ledger_version: result.ledgerVersion,
      journal_version: original.journal.version,
      rights_granted: false,
      caller_identity_authenticated: false,
      runtime_acceptance: false,
    };
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}

function recoveryReviewOptions(args: string[]) {
  if (args.length !== 6) throw Error('Recovery review requires exact mode, root and caller-history export');
  const values = collectOwnerOptions(args, 'Recovery review arguments invalid');

  const mode = runOptionKey(values['--mode']);
  const projectRoot = runOptionKey(values['--project-root']);

  if (
    Object.keys(values).sort().join('|') !== ['--mode', '--project-root', '--request'].sort().join('|') ||
    !isRecoveryReviewMode(mode) ||
    !path.isAbsolute(projectRoot)
  )
    throw Error('Recovery review mode or argument set invalid');

  return { mode, projectRoot, values };
}

/** @param {string[]} args */

async function recoveryReview(args: string[]) {
  const { mode, projectRoot, values } = recoveryReviewOptions(args);
  const root = realpathSync(projectRoot);
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { openInternalRecoveryReview } = await import('./runtime-config-rebind.ts');

  const bytes = requireSafeRepositoryAccess(root).readBytes(
    runOptionKey(values['--request']),
    'recovery caller-history export',
  );

  if (bytes.length > 262144) throw Error('Recovery caller-history export exceeds bound');
  /** @type {unknown} */
  const input: unknown = JSON.parse(bytes.toString('utf8'));
  const keys = ['identity', 'attempt', 'baselinePath', 'callerSession', 'controllerId', 'userInstructionRef'];

  if (hasRecoveryReviewOriginalContexts(input)) keys.push('originalContexts');

  if (mode !== 'prepare') keys.push('request');

  if (mode === 'complete') keys.push('observation');

  if (!isRecoveryReviewExport(input, keys, mode !== 'prepare', mode === 'complete'))
    throw Error('Recovery caller-history export shape invalid');
  const route = openInternalRecoveryReview({ ...input, repositoryRoot: root, mode });

  try {
    const operation = requireRecoveryOperation(
      mode === 'begin' ? route.begin() : mode === 'complete' ? route.complete(input.observation) : route.inspect(),
    );

    return {
      status: operation.status,
      request: route.request,
      operation,
      native_dispatch_performed: false,
      rights_granted: false,
      runtime_acceptance: false,
    };
  } finally {
    route.close();
  }
}

/** @param {import('../src/runtime-initialization.ts').RuntimeInitializationAuthority} authority @param {string} integrationsDigest */
function assertInitializationIntegrations(
  authority: import('../src/runtime-initialization.ts').RuntimeInitializationAuthority,
  integrationsDigest: string,
) {
  if (authority.format !== 'RuntimeInitialization/v1') return;

  if (authority.receipt.integrations_digest !== integrationsDigest)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Runtime initialization integrations are stale.');
}

type RunSessionJournal = import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot;

function terminalObservationsMatch(
  journal: RunSessionJournal,
  snapshot: RunSessionSnapshot,
  stage: Readonly<{ id: string; kind: string }>,
): boolean {
  const observations: RunSessionObservation[] = [];
  let delivered = false;

  for (const wave of journal.state.completed) {
    for (const item of wave.items) {
      if (item.observation === null) return false;

      if (stage.kind === 'deliver' && item.request.stage_id === stage.id) {
        if (delivered) return false;
        delivered = true;
      }

      observations.push(item.observation);
    }
  }

  if (stage.kind === 'deliver' && !delivered) return false;

  return observations.length > 0 && canonicalJson(observations) === canonicalJson(snapshot.observations);
}

function terminalSessionMatches(
  journal: RunSessionJournal,
  snapshot: RunSessionSnapshot,
  expectedRunId: string,
): boolean {
  return (
    snapshot.status === 'success' &&
    snapshot.run_id === expectedRunId &&
    snapshot.run_id === journal.state.run_id &&
    snapshot.step_id === null &&
    snapshot.requests.length === 0 &&
    journal.state.step_id === null &&
    journal.state.items.length === 0
  );
}

export function hasCompletedTerminalStage(
  journal: RunSessionJournal,
  snapshot: RunSessionSnapshot,
  stage: Readonly<{ id: string; kind: string; produces: readonly string[] }> | undefined,
  expectedRunId: string,
  reconciliationRequired: boolean,
): boolean {
  if (
    reconciliationRequired ||
    !stage ||
    !(stage.kind === 'deliver' || (stage.kind === 'synthesize' && stage.produces.includes('ResearchSynthesis/v1')))
  )
    return false;

  return (
    terminalSessionMatches(journal, snapshot, expectedRunId) && terminalObservationsMatch(journal, snapshot, stage)
  );
}

function terminalSynthesisStage(
  workflow: import('../src/config/runtime-config.ts').AgentRuntimeConfig['workflows'][string],
) {
  const stages = workflow.stages.filter(
    (stage) =>
      workflow.terminal_stages.includes(stage.id) &&
      stage.kind === 'synthesize' &&
      stage.produces.includes('ResearchSynthesis/v1'),
  );

  if (stages.length > 1)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Terminal research synthesis must have one declared output stage.');

  return stages[0];
}

function uniqueTerminalSynthesis(journal: RunSessionJournal, workflowId: string, stageId: string) {
  let match: import('../src/orchestration/persistent-session-handoff.ts').MastraLedgerItem | undefined;

  for (const wave of journal.state.completed) {
    for (const item of wave.items) {
      if (item.request.stage_id !== stageId || item.request.workflow_id !== workflowId) continue;

      if (match) return undefined;
      match = item;
    }
  }

  return match;
}

function boundTerminalArtifact(
  journal: RunSessionJournal,
  work: import('../src/host-state.ts').WorkState | null,
  workflowId: string,
  stageId: string,
) {
  const item = uniqueTerminalSynthesis(journal, workflowId, stageId);

  if (!item?.research_normalization || !item.observation || !item.issue_id)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Terminal synthesis has no unique canonical observation.');
  const plan = item.research_normalization;

  const artifact = work?.artifacts.find(
    (entry) =>
      entry.schema === 'ResearchSynthesis/v1' &&
      entry.stage_id === stageId &&
      entry.path === plan.record_path &&
      entry.sha256 === plan.record_sha256,
  );

  if (
    !artifact ||
    plan.binding.action_id !== item.request.action_id ||
    plan.binding.issue_id !== item.issue_id ||
    plan.observation_digest !== canonicalJsonDigest(item.observation)
  )
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Terminal synthesis is not bound to its admitted artifact.');

  return { artifact, plan };
}

async function readTerminalSynthesisArtifact(
  repositoryRoot: string,
  journal: RunSessionJournal,
  work: import('../src/host-state.ts').WorkState | null,
  workflowId: string,
  stageId: string,
) {
  const { artifact, plan } = boundTerminalArtifact(journal, work, workflowId, stageId);
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const bytes = requireSafeRepositoryAccess(repositoryRoot).readBytes(artifact.path, 'terminal synthesis artifact');

  if (bytes.length > 64 * 1024 || sha256Hex(bytes) !== artifact.sha256)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Terminal synthesis bytes changed.');
  const { validateResearchSynthesis } = await import('../src/research-decision.ts');
  // SAFETY: bytes passed the sha256 recheck above and are JSON text by construction; validateResearchSynthesis rechecks shape and canonical membership.
  const synthesis = validateResearchSynthesis(JSON.parse(bytes.toString('utf8')) as CanonicalJsonValue);

  if (synthesis.bundle_id !== artifact.artifact_id || synthesis.digest !== plan.result_digest)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Terminal synthesis identity changed.');

  return synthesis;
}

async function recoverTerminalSynthesisForReport(
  binding: import('../src/orchestration/session-engine-snapshot.ts').SessionEngineBinding,
  journal: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot,
  work: import('../src/host-state.ts').WorkState,
) {
  if (
    journal.state.step_id !== null ||
    journal.state.run_id !== binding.runId ||
    !isLifecycleRisk(work.lifecycle.risk) ||
    work.execution.assignment_attempts.some((attempt) => attempt.status === 'started' || attempt.status === 'uncertain')
  )
    return null;

  try {
    const workflow = binding.config.workflows[binding.workflowId];
    const stage = workflow && terminalSynthesisStage(workflow);

    if (!stage) return null;
    const { readSessionEngineSnapshot } = await import('../src/orchestration/session-engine-snapshot.ts');
    const snapshot = readSessionEngineSnapshot({ ...binding, lifecycleRisk: work.lifecycle.risk });

    if (!snapshot || !hasCompletedTerminalStage(journal, snapshot, stage, binding.runId, false)) return null;

    return await readTerminalSynthesisArtifact(binding.repositoryRoot, journal, work, binding.workflowId, stage.id);
  } catch {
    // The observation remains committed when completion evidence is unavailable.
    return null;
  }
}

function terminalAssuranceOptions(args: readonly string[]) {
  const values = new Map<string, string>();

  for (let index = 0; index < args.length; index += 2) {
    const key = args[index],
      value = args[index + 1];

    if (
      !key ||
      !value ||
      value.startsWith('--') ||
      !['--mode', '--project-root', '--request', '--authorization'].includes(key) ||
      values.has(key)
    )
      throw Error('Terminal assurance preparation arguments differ');
    values.set(key, value);
  }

  return values;
}

function terminalAssuranceTarget(args: readonly string[]) {
  const values = terminalAssuranceOptions(args);

  const root = values.get('--project-root'),
    requestPath = values.get('--request'),
    mode = values.get('--mode'),
    authorization = values.get('--authorization');

  if (
    !root ||
    !path.isAbsolute(root) ||
    realpathSync.native(root) !== root ||
    !requestPath ||
    (mode === 'inspect' ? authorization !== undefined : mode !== 'apply' || !authorization)
  )
    throw Error('Terminal assurance preparation requires canonical project-root, request and exact mode authorization');

  return { root, requestPath, mode, authorization };
}

async function prepareExpiredTerminalAssurance(args: readonly string[]) {
  const { root, requestPath, mode, authorization } = terminalAssuranceTarget(args);
  assertNoActiveCutoverMaintenance(activeSelector(root));
  const { checkManifest, readPin } = await import('./bun.ts');
  checkManifest(bundleRoot, readPin(bundleRoot));
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { loadRuntimeConfig } = await import('../src/config/runtime-config.ts');
  const { sessionHandoffDatabaseRelativePath } = await import('../src/config/project-paths.ts');
  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');
  const { default: z } = await import('zod');
  const access = requireSafeRepositoryAccess(root);

  const versionSchema = z
    .object({ revision: z.number().int().positive(), digest: z.string().regex(SHA256_HEX) })
    .strict();

  const request = z
    .object({
      schema: z.literal('ExpiredTerminalAssurancePreparationRequest/v1'),
      identity: z
        .object({
          repository_id: z.string().min(1).max(256),
          project_ids: z.array(z.string().min(1).max(256)).length(1),
          integrations_digest: z.string().regex(SHA256_HEX),
          work_id: z.string().min(1).max(256),
        })
        .strict(),
      attempt: z.number().int().positive(),
      nativeSessionHandle: z.string().min(1).max(256),
      generation: z.number().int().positive(),
      expectedWork: versionSchema,
      expectedLedger: versionSchema,
      expectedJournal: versionSchema,
      expectedMaintenanceGeneration: z.number().int().min(0),
      preparationPath: z.string().min(1).max(512),
    })
    .strict()
    .parse(JSON.parse(access.readCapturedBytes(requestPath, 'terminal assurance request', 32768).toString('utf8')));

  const config = loadRuntimeConfig(root);
  const missingLedger = 'Terminal assurance preparation requires an existing Host ledger';

  if (
    mode === 'apply' &&
    !access.fileExists(sessionHandoffDatabaseRelativePath(config), 'terminal assurance Host ledger')
  )
    throw Error(missingLedger);

  const ledger =
    mode === 'inspect' ? openConfiguredMastraSessionLedger(root, { config }) : openConfiguredMastraSessionLedger(root);

  if (!ledger) throw Error(missingLedger);

  return withWorkspaceDatabaseClose(
    ledger,
    () => {
      if (mode === 'inspect')
        return {
          status: 'terminal_assurance_preparation_inspected',
          ...ledger.hostState.inspectExpiredTerminalAssurancePreparation(request),
          rights_granted: false,
          runtime_acceptance: false,
        };

      if (!authorization) throw Error('Terminal assurance owner authorization missing');

      return {
        status: 'terminal_assurance_prepared',
        ...ledger.hostState.prepareExpiredTerminalAssurance(request, authorization),
        rights_granted: false,
        runtime_acceptance: false,
      };
    },
    (owner) => owner.close(),
    'Terminal assurance ledger close failed',
  );
}

type ExistingWorkPreparationInput = {
  readonly values: StandardRunOptions;
  readonly config: import('../src/config/runtime-config.ts').AgentRuntimeConfig;
  readonly intake: LocalSessionIntake | null;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly selection: WorkItemSelection;
  readonly configDigest: string;
  readonly initializationStatus: 'pending' | 'bound';
};

async function readExistingPreparation(input: ExistingWorkPreparationInput) {
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { sessionHandoffDatabaseRelativePath } = await import('../src/config/project-paths.ts');
  const access = requireSafeRepositoryAccess(input.values.project_root);

  if (!access.fileExists(sessionHandoffDatabaseRelativePath(input.config), 'existing preparation inspection'))
    return null;

  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');
  const inspection = openConfiguredMastraSessionLedger(input.values.project_root, { config: input.config });

  if (!inspection) return null;

  try {
    const snapshot = inspection.hostState.readWorkSessionSnapshot(input.identity, input.attempt);

    return snapshot.host.work ? { snapshot, work: snapshot.host.work, openConfiguredMastraSessionLedger } : null;
  } catch (error) {
    // The snapshot refuses a Journal read without Work: nothing exists to resume. No second Host read.
    if (error instanceof Error && error.message === 'journal work is unavailable') return null;
    throw error;
  } finally {
    inspection.close();
  }
}

type ExistingPreparation = NonNullable<Awaited<ReturnType<typeof readExistingPreparation>>>;

function matchesPreparationScope(
  { values, selection, configDigest }: ExistingWorkPreparationInput,
  work: import('../src/host-state.ts').WorkState,
): boolean {
  const { binding } = work;

  return (
    values.repository === binding.repository_id &&
    isDeepStrictEqual([...binding.project_ids].sort(), [...values.projects].sort()) &&
    binding.team_id === selection.team &&
    binding.workflow_id === values.workflow &&
    binding.config_digest === configDigest &&
    binding.work_source_revision === values.scope_digest &&
    (values.scope_paths.length === 0 ||
      isDeepStrictEqual([...values.scope_paths].sort(), [...work.lifecycle.scope.allowed_paths].sort()))
  );
}

function preparationIntakePath(root: string, intakePath: string) {
  const relative = path.relative(root, intakePath).split(path.sep).join('/');

  if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative))
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Requested intake is outside the project root.');

  return relative;
}

function prepareExistingWork(
  input: ExistingWorkPreparationInput,
  existing: ExistingPreparation,
  intake: LocalSessionIntake,
  intakePath: string,
) {
  const { values, selection } = input;
  const { work } = existing;
  const relative = preparationIntakePath(values.project_root, intakePath);

  if (
    !matchesPreparationScope(input, work) ||
    intake.work_item.id !== values.work_id ||
    intake.work_item.canonical_kind !== selection.kind ||
    intake.work_item.intent !== selection.intent ||
    intake.work_item.project_id !== selection.project ||
    canonicalJsonDigest(intake.work_item) !== work.binding.work_item_digest
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Existing preparation selection, project or scope differs.');

  return commitExistingPreparation(input, existing, intake, relative);
}

function commitExistingPreparation(
  input: ExistingWorkPreparationInput,
  { snapshot, openConfiguredMastraSessionLedger }: ExistingPreparation,
  intake: LocalSessionIntake,
  relative: string,
) {
  const expectedWork = snapshot.host.workVersion,
    expectedLedger = snapshot.host.ledgerVersion;

  if (!expectedWork || !expectedLedger)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Existing preparation CAS versions are unavailable.');
  const ledger = openConfiguredMastraSessionLedger(input.values.project_root);

  return withWorkspaceDatabaseClose(
    ledger,
    () => {
      const prepared = ledger.hostState.prepareUnpreparedWork({
        identity: input.identity,
        intakePath: relative,
        attempt: input.attempt,
        operatorHandle: intake.native_session_handle,
        config: input.config,
        expectedWork,
        expectedLedger,
        expectedMaintenanceGeneration: snapshot.host.maintenanceGeneration,
      });

      return {
        schema: 'VidaAgentRunResult/v1' as const,
        status: 'prepared' as const,
        workflow: input.values.workflow,
        mastra_run_id: prepared.journal.state.run_id,
        mastra_step_id: null,
        resume_status: 'blocked' as const,
        state_version: prepared.journal.version,
        next_actions: [],
        issued_actions: [],
        initialization_status: input.initializationStatus,
      };
    },
    (owner) => owner.close(),
    'Run operation and owned ledger close both failed',
  );
}

async function resolveExistingWorkPreparation(input: ExistingWorkPreparationInput) {
  const existing = await readExistingPreparation(input);

  if (!existing) return null;
  const { journal } = existing.snapshot;
  const { values, intake } = input;

  if (intake && values.intake && !values.continuation && (!journal || journal.state.pre_engine_preparation))
    return prepareExistingWork(input, existing, intake, values.intake);

  if (journal === null && existing.work.lease)
    fail(
      'GAP-VIDA-RUN-PREPARATION-001',
      'Existing preparation has no journal. Inspect --recover-unprepared-work before any new issue; producer and engine proof remain required.',
    );

  return null;
}

async function exportStagedWitness(
  values: StandardRunOptions,
  config: import('../src/config/runtime-config.ts').AgentRuntimeConfig,
  selectionBase: Omit<WorkItemSelection, 'project'>,
  pathProject: import('../src/config/project-context.ts').ProjectPathResolution,
) {
  const payloadManifestSha256 = requireOption(values.payload_manifest_sha256, '--payload-manifest-sha256'),
    stagedWorkId = requireOption(values.work_id, '--work-id'),
    stagedAttempt = Number(requireOption(values.attempt, '--attempt'));

  const { createStagedRuntimeWitness } = await import('../src/orchestration/staged-runtime-witness.ts');
  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts');
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');

  const project = loadProjectSetContext(values.project_root, config, config.repository.repository_id, values.projects);

  const workspace = inspectCliHostWorkspaceDatabase(
    values.project_root,
    sessionHandoffDatabasePath(values.project_root, config),
    deriveWorkspaceId(project.repository_id, values.project_root),
  );

  const work = workspace.work.find(
    (entry) =>
      entry.identity.work_id === values.work_id &&
      entry.identity.repository_id === project.repository_id &&
      entry.identity.integrations_digest === project.integrations_digest &&
      JSON.stringify(entry.identity.project_ids) === JSON.stringify(project.project_ids),
  )?.state;

  const lifecycleRisk = work?.lifecycle.risk;

  if (!isLifecycleRisk(lifecycleRisk))
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Current admitted Work lifecycle risk is unavailable.');

  const witness = await createStagedRuntimeWitness({
    repositoryRoot: values.project_root,
    payloadManifestSha256,
    workId: stagedWorkId,
    attempt: stagedAttempt,
    lifecycleRisk,
    selection: { ...selectionBase, project: pathProject.project_id },
  });

  const access = requireSafeRepositoryAccess(values.project_root);
  const directory = `.agent/cutover/${values.export_staged_witness}`;
  access.ensureDirectory('.agent', 'staged witness owner');
  access.ensureDirectory('.agent/cutover', 'staged witness directory');
  access.ensureDirectory(directory, 'staged witness generation');
  const observations = witness.ledger_state.completed.flatMap((wave) => wave.items.map((item) => item.observation));

  const refs = observations.map((observation, index) => {
    const relative = `${directory}/observation-${index}.json`;
    const bytes = Buffer.from(controllerJson(observation));
    access.writeExclusive(relative, bytes.toString('utf8'), 'staged native observation');

    return { path: relative, sha256: digest(bytes) };
  });

  const witnessPath = `${directory}/witness.json`;
  const witnessBytes = Buffer.from(controllerJson(witness));
  access.writeExclusive(witnessPath, witnessBytes.toString('utf8'), 'staged runtime witness');

  const evidence = {
    schema: 'VidaStagedRuntimeEvidence/v1',
    status: 'passed',
    payload_manifest_sha256: values.payload_manifest_sha256,
    workflow_id: witness.workflow_id,
    run_id: witness.run_id,
    witness: { path: witnessPath, sha256: digest(witnessBytes) },
    observations: refs,
  };

  const evidencePath = `${directory}/staged_runtime.json`;
  access.writeExclusive(evidencePath, controllerJson(evidence), 'staged runtime evidence');

  return {
    schema: 'VidaAgentRunResult/v1',
    status: 'staged_witness_exported',
    path: evidencePath,
    sha256: digest(Buffer.from(controllerJson(evidence))),
    workflow_id: witness.workflow_id,
    run_id: witness.run_id,
  };
}

function leaseStageLookup(config: import('../src/config/runtime-config.ts').AgentRuntimeConfig, workflowId: string) {
  const stages = config.workflows[workflowId]?.stages ?? [];
  const byId = new Map<string, (typeof stages)[number]>();

  for (const stage of stages) {
    if (!byId.has(stage.id)) byId.set(stage.id, stage);
  }

  return (request: { readonly stage_id: string; readonly assignment_index: number }) => {
    const stage = byId.get(request.stage_id);
    const assignment = stage?.assignments[request.assignment_index];
    const profile = assignment && config.agents.profiles[assignment.profile];

    return { stage, assignment, profile };
  };
}

function readLeaseIntake(
  access: import('../src/config/safe-repository-access.ts').SafeRepositoryAccess,
  work: import('../src/host-state.ts').WorkState,
  operation: 'Expired lease recovery' | 'Lease renewal',
) {
  const intakeRef = work.artifacts.find((entry) => entry.artifact_id === 'local-session-intake');

  if (!intakeRef) fail('GAP-VIDA-RUN-CONTEXT-001', operation + ' intake is unavailable.');
  const bytes = access.readBytes(intakeRef.path, operation.toLowerCase() + ' intake');

  if (digest(bytes) !== intakeRef.sha256) fail('GAP-VIDA-RUN-CONTEXT-001', operation + ' intake changed.');

  return boundaryRequireRunRecord(parseRunJsonUnknown(bytes.toString('utf8')), 'Persisted intake is invalid.', fail);
}

async function recoverExpiredRunLease(
  values: StandardRunOptions,
  config: import('../src/config/runtime-config.ts').AgentRuntimeConfig,
  selectionBase: Omit<WorkItemSelection, 'project'>,
  pathProject: import('../src/config/project-context.ts').ProjectPathResolution,
) {
  const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts');

  const {
    loadRuntimeConfig,
    runtimeConfigDigest,
    runtimePackageCodePaths,
    runtimePackageAccess,
    readRuntimePackageResourceBytes,
  } = await import('../src/config/runtime-config.ts');

  const recoveryAttempt = Number(requireOption(values.attempt, '--attempt')),
    nativeSessionHandle = requireOption(values.native_session_handle, '--native-session-handle'),
    leaseGeneration = Number(requireOption(values.lease_generation, '--lease-generation')),
    expectedRevision = Number(requireOption(values.expected_revision, '--expected-revision')),
    expectedDigest = requireOption(values.expected_digest, '--expected-digest');

  const {
    readInitialSourceContinuationLineageView,
    acceptedSourceAuthorizationRevision,
    validateInitialSourceContinuationLineage,
  } = await import('../src/orchestration/admitted-development-packet.ts');

  const { readLocalSourceWriteAuthorization } = await import('../src/orchestration/local-source-authorization.ts');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');
  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');

  const { snapshotDeclaredSources, snapshotRuntimePackageSources } =
    await import('../src/orchestration/scoped-source-snapshot.ts');

  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { inspectLocalSession } = await import('../src/orchestration/inspect-local-session.ts');

  const { completedSourceJournalObservationMatches } = await import('../src/orchestration/completed-source-journal.ts');

  const { isAcceptedCompletedSourceWave } = await import('../src/orchestration/completed-source-report-recovery.ts');
  const project = loadProjectSetContext(values.project_root, config, values.repository, values.projects);

  const identity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: values.work_id,
  };

  const ledger = openConfiguredMastraSessionLedger(values.project_root);
  let recoveryCloseOutcome: RunLedgerCloseOutcome = { ok: true, value: undefined };

  try {
    const journal = ledger.resume(values.work_id, recoveryAttempt);
    const host = ledger.hostState.readHostStateSnapshot(identity);

    if (
      !journal ||
      !host.work ||
      !host.work.lease ||
      !host.workVersion ||
      !host.ledgerVersion ||
      host.work.binding.team_id !== values.team ||
      host.work.binding.workflow_id !== values.workflow
    )
      fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired lease recovery admitted work or selection differs.');

    const access = requireSafeRepositoryAccess(values.project_root);
    const initialLineage = readInitialSourceContinuationLineageView(ledger.hostState, identity, recoveryAttempt);

    const expiredLeaseRecoveryArguments = {
      identity,
      attempt: recoveryAttempt,
      nativeSessionHandle,
      generation: leaseGeneration,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: { revision: expectedRevision, digest: expectedDigest },
      expectedMaintenanceGeneration: host.maintenanceGeneration,
    };

    if (journal.state.corrective_execution)
      Object.assign(expiredLeaseRecoveryArguments, {
        correctiveEngine: { config, selection: { ...selectionBase, project: pathProject.project_id } },
      });

    ledger.hostState.recoverExpiredLocalLease(
      Object.assign(expiredLeaseRecoveryArguments, {
        verifyCurrent: (
          work: import('../src/host-state.ts').WorkState,
          state: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerState,
          sourceRoot: string | undefined,
        ) => {
          const sourceScope = requireRunData(state.source_scope, 'Expired recovery source scope is unavailable.');
          const corrective = state.corrective_execution;

          const acceptedCurrentSourceWave = isAcceptedCompletedSourceWave(
            work,
            state,
            initialLineage?.completedSourceReportRecovery,
          );

          const currentConfig = loadRuntimeConfig(values.project_root);

          const checkRecoveryAuthority = () => {
            const approval = work.lifecycle.references.find(
              (reference) =>
                reference.kind === 'execution_approval' &&
                reference.disposition === 'current' &&
                reference.decision === 'approved',
            );

            if (!approval || approval.artifact_schema !== 'LocalSourceWriteAuthorization/v1')
              fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired recovery requires the existing attributable source authority.');
            const existingAuthority = readLocalSourceWriteAuthorization(values.project_root, approval.path);
            const authority = existingAuthority.authorization;

            const acceptedAuthorityRevision = acceptedSourceAuthorizationRevision(
              work,
              state,
              approval,
              initialLineage,
            );

            const changed = 'Expired recovery existing source authority changed.';

            const approvalChanged = () =>
              existingAuthority.sha256 !== approval.sha256 ||
              authority.schema !== 'LocalSourceWriteAuthorization/v1' ||
              authority.action !== 'source.write' ||
              approval.scope_id !== work.binding.scope_id ||
              approval.source_revision !== acceptedAuthorityRevision ||
              authority.user_instruction_ref !== approval.record_id ||
              approval.principal !== 'local-session:' + canonicalJsonDigest(values.native_session_handle);

            if (approvalChanged()) fail('GAP-VIDA-RUN-CONTEXT-001', changed);

            const authorizationChanged = () =>
              authority.native_session_handle !== nativeSessionHandle ||
              authority.work_id !== values.work_id ||
              authority.attempt !== recoveryAttempt ||
              authority.scope_digest !== acceptedAuthorityRevision ||
              authority.config_digest !== work.binding.config_digest ||
              authority.workflow_id !== work.binding.workflow_id ||
              !sameImplementationPaths(authority.implementation_paths, work.binding.implementation_paths) ||
              authority.stage_ids.some(
                (id) => !hasConfiguredDevelopmentStage(currentConfig, work.binding.workflow_id, id),
              );

            if (authorizationChanged()) fail('GAP-VIDA-RUN-CONTEXT-001', changed);

            return approval;
          };

          const approval = checkRecoveryAuthority();

          if (values.rebind_current_bundle !== 'true')
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired recovery requires explicit current bundle rebind.');

          const lookup = leaseStageLookup(currentConfig, work.binding.workflow_id);

          const recoveredSource = initialLineage?.completedSourceReportRecovery;
          const retainedRequestScope = recoveredSource?.record.prior_journal.source_scope?.digest;

          const retainsSourceResult = (item: (typeof state.completed)[number]['items'][number]) =>
            Boolean(
              recoveredSource &&
              item.request.action_id === recoveredSource.action_id &&
              item.issue_id === recoveredSource.issue_id &&
              completedSourceJournalObservationMatches(work, item),
            );

          const checkCompletedEntry = (item: (typeof state.completed)[number]['items'][number]) => {
            const { stage, assignment, profile } = lookup(item.request);

            const retainedInitialResult = retainsSourceResult(item);

            const invalid = 'Expired recovery predecessor evidence is not accepted readonly current-source evidence.';

            if (
              !stage ||
              !assignment ||
              !profile ||
              (profile.mutation_scope === 'repository_source' &&
                !retainedInitialResult &&
                !(corrective && item.host_reservation)) ||
              item.request.role !== assignment.role
            )
              fail('GAP-VIDA-RUN-CONTEXT-001', invalid);

            const invalidEvidence = () =>
              item.request.config_digest !== work.binding.config_digest ||
              (item.request.scope_digest !== sourceScope.digest &&
                item.request.scope_digest !== retainedRequestScope &&
                !(corrective && item.request.scope_digest === work.binding.work_source_revision)) ||
              !item.observation ||
              item.observation.status !== 'reported_complete' ||
              item.observation.output_digest !== canonicalJsonDigest(item.observation.summary);

            if (invalidEvidence()) fail('GAP-VIDA-RUN-CONTEXT-001', invalid);

            return stage;
          };

          const checkResearch = (
            item: (typeof state.completed)[number]['items'][number],
            stage: ReturnType<typeof checkCompletedEntry>,
          ) => {
            if (item.research_normalization) {
              const plan = item.research_normalization;

              const artifact = work.artifacts.find(
                (entry) =>
                  entry.path === plan.record_path &&
                  entry.sha256 === plan.record_sha256 &&
                  entry.stage_id === item.request.stage_id,
              );

              if (
                !artifact ||
                digest(access.readBytes(artifact.path, 'expired recovery accepted research')) !== artifact.sha256 ||
                plan.observation_digest !== canonicalJsonDigest(item.observation)
              )
                fail(
                  'GAP-VIDA-RUN-CONTEXT-001',
                  'Expired recovery requires an already admitted unchanged canonical research artifact.',
                );
            } else if (
              stage.produces.includes('ResearchResult/v1') ||
              stage.produces.includes('ResearchSynthesis/v1')
            ) {
              fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired recovery cannot import unnormalized research.');
            }
          };

          for (const wave of state.completed)
            for (const item of wave.items) {
              const stage = checkCompletedEntry(item);
              checkResearch(item, stage);
            }

          if (
            work.lifecycle.references.some(
              (reference) =>
                reference.kind === 'execution_approval' &&
                reference.disposition === 'current' &&
                reference.artifact_schema !== 'LocalSourceWriteAuthorization/v1',
            )
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired recovery cannot retain bundle-bound execution approval.');

          const checkCurrentWave = () => {
            for (const item of state.items) {
              const { assignment, profile } = lookup(item.request);

              if (
                !assignment ||
                !profile ||
                item.request.role !== assignment.role ||
                item.request.config_digest !== work.binding.config_digest ||
                (profile.mutation_scope === 'repository_source' && item.issue_id !== null && !acceptedCurrentSourceWave)
              )
                fail(
                  'GAP-VIDA-RUN-CONTEXT-001',
                  'Expired lease recovery current request or issued writer binding is unsafe.',
                );
            }
          };

          checkCurrentWave();

          const checkSource = () => {
            if (
              runtimeConfigDigest(currentConfig) !== work.binding.config_digest ||
              work.binding.repository_id !== values.repository ||
              JSON.stringify(work.binding.project_ids) !== JSON.stringify(values.projects) ||
              (corrective
                ? work.binding.work_source_revision !== values.scope_digest
                : sourceScope.digest !== values.scope_digest &&
                  !(
                    initialLineage?.completedSourceReportRecovery &&
                    work.binding.work_source_revision === values.scope_digest
                  ))
            )
              fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired lease recovery configuration, projects or scope differs.');
          };

          checkSource();

          const checkSourceSnapshot = () => {
            const verifiedSourceRoot = requireRunData(sourceRoot, 'Expired recovery source root is unavailable.');
            const sourcePaths = sourceScope.entries.map((entry) => entry.path);

            if (corrective) {
              if (!sameImplementationPaths(sourcePaths, work.lifecycle.scope.allowed_paths))
                fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired corrective recovery source paths differ.');

              for (const contract of [work.contracts.scope, work.contracts.acceptance])
                if (digest(access.readBytes(contract.path, 'expired corrective recovery contract')) !== contract.sha256)
                  fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired corrective recovery contract bytes changed.');
            }

            const source = snapshotDeclaredSources(requireSafeRepositoryAccess(verifiedSourceRoot), sourcePaths);

            if (source.digest !== sourceScope.digest)
              fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired lease recovery declared source changed.');
          };

          checkSourceSnapshot();
          const intake = readLeaseIntake(access, work, 'Expired lease recovery');
          const inventory = runtimePackageCodePaths(currentConfig.runtime.bundle);

          const verifyRuntime = () => {
            if (
              canonicalJsonDigest(intake.runtime_code_paths) !== canonicalJsonDigest(inventory) &&
              !initialLineage?.frontierCodeRebind &&
              !initialLineage?.completedSourceReportRecovery
            )
              fail(
                'GAP-VIDA-RUN-CONTEXT-001',
                'Expired recovery intake requires qualified canonical runtime inventory repair.',
              );

            const runtime = snapshotRuntimePackageSources(
              runtimePackageAccess(),
              currentConfig.runtime.bundle,
              inventory,
            );

            const checkLineage = () => {
              if (initialLineage?.frontierCodeRebind || initialLineage?.completedSourceReportRecovery) {
                validateInitialSourceContinuationLineage(
                  work,
                  initialLineage.receipt,
                  state,
                  initialLineage.frontierCodeRebind,
                  initialLineage.completedSourceReportRecovery,
                  initialLineage.runtimeCodeContinuations,
                );

                if (
                  canonicalJsonDigest(
                    initialLineage.runtimeCodeContinuations?.at(-1)?.request.currentRuntimeCodePaths ??
                      initialLineage.completedSourceReportRecovery?.record.request.currentRuntimeCodePaths ??
                      initialLineage.frontierCodeRebind?.record.request.runtimeCodePaths,
                  ) !== canonicalJsonDigest(inventory) ||
                  runtime.digest !== work.binding.runtime_code_digest
                )
                  fail(
                    'GAP-VIDA-RUN-CONTEXT-001',
                    'Expired recovery current code does not match its qualified frontier record.',
                  );
              }
            };

            checkLineage();

            return runtime;
          };

          const runtime = verifyRuntime();

          const schema = digest(
            readRuntimePackageResourceBytes(
              runtimePackageAccess(),
              'schemas/agent-runtime-config.v1.schema.json',
              'expired lease recovery schema',
            ),
          );

          if (
            schema !== work.binding.schema_digest ||
            intake.native_session_handle !== values.native_session_handle ||
            canonicalJsonDigest(intake.work_item) !== work.binding.work_item_digest
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Expired lease recovery schema, intake or owner changed.');

          return { runtimeCodeDigest: runtime.digest, authorityPointer: approval.record_id };
        },
      }),
    );

    return inspectLocalSession({
      repositoryRoot: values.project_root,
      config,
      projectIds: project.project_ids,
      integrationsDigest: project.integrations_digest,
      workId: values.work_id,
      attempt: Number(values.attempt),
    });
  } catch (error) {
    recoveryCloseOutcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      ledger,
      recoveryCloseOutcome,
      (owner) => owner.close(),
      'Run operation and owned ledger close both failed',
    );
  }
}

async function renewRunLease(
  values: StandardRunOptions,
  config: import('../src/config/runtime-config.ts').AgentRuntimeConfig,
) {
  const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts');
  const { assertAdmittedRuntimeCodeCurrent } = await import('../src/orchestration/admitted-session-execution.ts');

  const {
    loadRuntimeConfig,
    runtimeConfigDigest,
    runtimePackageCodePaths,
    runtimePackageAccess,
    readRuntimePackageResourceBytes,
    readRuntimePackageResourceText,
  } = await import('../src/config/runtime-config.ts');

  const { completedSourceJournalObservationMatches } = await import('../src/orchestration/completed-source-journal.ts');

  const { readLocalSourceWriteAuthorization } = await import('../src/orchestration/local-source-authorization.ts');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');
  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');

  const { snapshotDeclaredSources, snapshotRuntimePackageSources } =
    await import('../src/orchestration/scoped-source-snapshot.ts');

  const { compareScopedSourceSnapshots } = await import('../src/orchestration/scoped-source-snapshot-comparison.ts');

  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { inspectLocalSession } = await import('../src/orchestration/inspect-local-session.ts');
  const { Ajv2020 } = await import('ajv/dist/2020.js');

  const validateScope = new Ajv2020({ strict: true, allErrors: true }).compile(
    JSON.parse(
      readRuntimePackageResourceText(
        runtimePackageAccess(),
        'schemas/implementation-scope.v1.schema.json',
        'renew scope schema',
      ),
    ),
  );

  const project = loadProjectSetContext(values.project_root, config, values.repository, values.projects);

  const identity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: values.work_id,
  };

  const ledger = openConfiguredMastraSessionLedger(values.project_root);
  let renewalCloseOutcome: RunLedgerCloseOutcome = { ok: true, value: undefined };

  try {
    const renewalAttempt = Number(requireOption(values.attempt, '--attempt')),
      nativeSessionHandle = requireOption(values.native_session_handle, '--native-session-handle'),
      leaseGeneration = Number(requireOption(values.lease_generation, '--lease-generation')),
      expectedRevision = Number(requireOption(values.expected_revision, '--expected-revision')),
      expectedDigest = requireOption(values.expected_digest, '--expected-digest');

    const journal = ledger.resume(values.work_id, renewalAttempt);
    const host = ledger.hostState.readHostStateSnapshot(identity);

    if (
      !journal ||
      !host.work ||
      !host.work.lease ||
      !host.workVersion ||
      !host.ledgerVersion ||
      host.work.binding.team_id !== values.team ||
      host.work.binding.workflow_id !== values.workflow
    )
      fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal admitted work or selection differs.');
    assertAdmittedRuntimeCodeCurrent(values.project_root, ledger.hostState, identity);
    const access = requireSafeRepositoryAccess(values.project_root);
    ledger.hostState.renewActiveLocalLease({
      identity,
      attempt: renewalAttempt,
      nativeSessionHandle,
      generation: leaseGeneration,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: { revision: expectedRevision, digest: expectedDigest },
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      verifyCurrent: (work, state, sourceRoot) => {
        requireCurrentLeaseOwner(work, nativeSessionHandle);
        const currentConfig = loadRuntimeConfig(values.project_root);
        /** @type {import('../src/orchestration/local-source-authorization.ts').LocalSourceWriteAuthorization | undefined} */

        let currentWriterAuthority:
          | import('../src/orchestration/local-source-authorization.ts').LocalSourceWriteAuthorization
          | undefined;

        const lookup = leaseStageLookup(currentConfig, work.binding.workflow_id);

        const checkWriter = (item: (typeof state.items)[number]) => {
          const reference = work.lifecycle.references.find(
            (entry) =>
              entry.kind === 'execution_approval' &&
              entry.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
              entry.disposition === 'current' &&
              entry.decision === 'approved',
          );

          if (!reference) fail('GAP-VIDA-RUN-CONTEXT-001', 'Writer heartbeat source authority was revoked.');
          const bound = readLocalSourceWriteAuthorization(values.project_root, reference.path);
          const authority = bound.authorization;
          currentWriterAuthority = authority;

          const ownerChanged = () =>
            bound.sha256 !== reference.sha256 ||
            authority.work_id !== work.binding.lifecycle_work_id ||
            authority.attempt !== Number(values.attempt) ||
            authority.native_session_handle !== nativeSessionHandle ||
            authority.scope_digest !== work.binding.work_source_revision;

          if (ownerChanged()) fail('GAP-VIDA-RUN-CONTEXT-001', 'Writer heartbeat source authority changed.');

          if (
            authority.config_digest !== work.binding.config_digest ||
            authority.workflow_id !== work.binding.workflow_id ||
            !authority.stage_ids.includes(item.request.stage_id) ||
            !sameImplementationPaths(authority.implementation_paths, work.binding.implementation_paths)
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Writer heartbeat source authority changed.');
        };

        const checkItem = (item: (typeof state.items)[number]) => {
          const settledWriter = item.host_reservation && completedSourceJournalObservationMatches(work, item);

          const { assignment, profile } = lookup(item.request);

          const isIssuedWriter = () =>
            profile?.mutation_scope === 'repository_source' && item.issue_id !== null && !settledWriter;

          const issuedWriter = isIssuedWriter();

          const detached = () =>
            !item.host_reservation ||
            item.host_reservation.receipt.identity.work_id !== work.binding.lifecycle_work_id ||
            item.host_reservation.receipt.attempt.lease.ticket_id !== work.lease.ticket_id ||
            item.host_reservation.receipt.attempt.lease.generation !== work.lease.generation;

          if (
            !assignment ||
            !profile ||
            item.request.role !== assignment.role ||
            item.request.config_digest !== work.binding.config_digest ||
            (issuedWriter && detached())
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal current request or issued writer binding is unsafe.');

          if (issuedWriter) checkWriter(item);
        };

        for (const item of state.items) checkItem(item);

        const checkConfig = () => {
          if (
            runtimeConfigDigest(currentConfig) !== work.binding.config_digest ||
            work.binding.repository_id !== values.repository ||
            JSON.stringify(work.binding.project_ids) !== JSON.stringify(values.projects) ||
            state.source_scope?.digest !== values.scope_digest
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal configuration, projects or scope differs.');
        };

        checkConfig();
        const sourceScope = requireRunData(state.source_scope, 'Lease renewal source scope is unavailable.');
        const verifiedSourceRoot = requireRunData(sourceRoot, 'Lease renewal source root is unavailable.');

        const source = snapshotDeclaredSources(
          requireSafeRepositoryAccess(verifiedSourceRoot),
          sourceScope.entries.map((entry) => entry.path),
        );

        const readScope = () => {
          const scopeBytes = access.readBytes(work.contracts.scope.path, 'renew bound scope');
          /** @type {unknown} */
          const scope: unknown = JSON.parse(scopeBytes.toString('utf8'));

          if (
            digest(scopeBytes) !== work.contracts.scope.sha256 ||
            !isValidatedRenewalScope(scope, validateScope) ||
            scope.work_id !== work.binding.lifecycle_work_id ||
            scope.scope_id !== work.binding.scope_id ||
            scope.source_revision !== work.binding.work_source_revision
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal bound scope differs.');

          const scopeChanged = () =>
            scope.attribution.thread_id !== nativeSessionHandle ||
            !sameImplementationPaths(
              sourceScope.entries.map((entry) => entry.path),
              scope.allowed_paths,
            ) ||
            !sameImplementationPaths(scope.allowed_paths, work.lifecycle.scope.allowed_paths) ||
            canonicalJsonDigest(scope.ac_ids) !== canonicalJsonDigest(work.binding.ac_ids) ||
            !sameImplementationPaths(scope.implementation_paths, work.binding.implementation_paths);

          if (scopeChanged()) fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal bound scope differs.');

          return scope;
        };

        const scope = readScope();
        const changes = compareScopedSourceSnapshots(sourceScope, source);

        if (
          changes.some(
            (change) =>
              !currentWriterAuthority ||
              !scope.allowed_paths.includes(change.path) ||
              !currentWriterAuthority.implementation_paths.includes(change.path),
          )
        )
          fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal source changed outside issued writer authority.');
        const intake = readLeaseIntake(access, work, 'Lease renewal');
        const inventory = runtimePackageCodePaths(currentConfig.runtime.bundle);

        if (canonicalJsonDigest(intake.runtime_code_paths) !== canonicalJsonDigest(inventory))
          fail(
            'GAP-VIDA-RUN-CONTEXT-001',
            'Lease renewal intake requires qualified canonical runtime inventory repair.',
          );

        const runtime = snapshotRuntimePackageSources(runtimePackageAccess(), currentConfig.runtime.bundle, inventory);

        const schema = digest(
          readRuntimePackageResourceBytes(
            runtimePackageAccess(),
            'schemas/agent-runtime-config.v1.schema.json',
            'lease renewal schema',
          ),
        );

        if (
          runtime.digest !== work.binding.runtime_code_digest ||
          schema !== work.binding.schema_digest ||
          intake.native_session_handle !== nativeSessionHandle ||
          canonicalJsonDigest(intake.work_item) !== work.binding.work_item_digest
        )
          fail('GAP-VIDA-RUN-CONTEXT-001', 'Lease renewal bundle, intake or owner changed.');
      },
    });

    return inspectLocalSession({
      repositoryRoot: values.project_root,
      config,
      projectIds: project.project_ids,
      integrationsDigest: project.integrations_digest,
      workId: values.work_id,
      attempt: Number(values.attempt),
    });
  } catch (error) {
    renewalCloseOutcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      ledger,
      renewalCloseOutcome,
      (owner) => owner.close(),
      'Run operation and owned ledger close both failed',
    );
  }
}

type RunConfig = import('../src/config/runtime-config.ts').AgentRuntimeConfig;

type WorkItemSchema =
  typeof import('../src/orchestration/workflow-session-reservation-contract.ts').workflowWorkItemSchema;

async function readSelectedWorkItem(
  values: StandardRunOptions,
  config: RunConfig,
  pathProject: import('../src/config/project-context.ts').ProjectPathResolution,
  requestedIntake: LocalSessionIntake | null,
  workflowWorkItemSchema: WorkItemSchema,
): Promise<WorkItem | undefined> {
  if (requestedIntake) return parseWorkflowWorkItem(workflowWorkItemSchema, requestedIntake.work_item);
  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');

  const project = loadProjectSetContext(values.project_root, config, config.repository.repository_id, [
    pathProject.project_id,
  ]);

  const selectionLedger = values.inspect
    ? openConfiguredMastraSessionLedger(values.project_root, { config })
    : openConfiguredMastraSessionLedger(values.project_root);

  if (!selectionLedger) return undefined;

  return withWorkspaceDatabaseClose(
    selectionLedger,
    () => {
      const work = selectionLedger.hostState.readHostStateSnapshot({
        repository_id: project.repository_id,
        project_ids: project.project_ids,
        integrations_digest: project.integrations_digest,
        work_id: values.work_id,
      }).work;

      if (!work) return undefined;

      const ref = work.artifacts.find(
        (entry) => entry.artifact_id === 'local-session-intake' && entry.schema === 'VidaLocalSessionIntake/v1',
      );

      if (!ref) fail('GAP-VIDA-RUN-CONTEXT-001', 'Current admitted intake is missing.');

      const bytes = requireSafeRepositoryAccess(values.project_root).readBytes(ref.path, 'current selection intake');

      if (bytes.length > 32768 || digest(bytes) !== ref.sha256)
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Current admitted intake changed.');
      const intakeValue: unknown = JSON.parse(bytes.toString('utf8'));
      const selectedWorkItem = parseAdmittedIntakeWorkItem(workflowWorkItemSchema, intakeValue);

      if (canonicalJsonDigest(selectedWorkItem) !== work.binding.work_item_digest)
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Current admitted work item changed.');

      return selectedWorkItem;
    },
    (owner) => owner.close(),
    'Run operation and owned ledger close both failed',
  );
}

async function runTaskSourceOperation(
  values: TaskSourceRunOptions,
  initialization: import('../src/runtime-initialization.ts').RuntimeInitializationAuthority['receipt'],
) {
  const { executeTaskSourceBindingOperation } = await import('../src/orchestration/task-source-binding-operations.ts');

  const taskSourceBindingOperationArguments = {
    repositoryRoot: values.project_root,
    mode: values.task_source_operation,
    requestPath: values.task_source_request,
  };

  if (values.task_source_report)
    Object.assign(taskSourceBindingOperationArguments, { reportPath: values.task_source_report });

  return {
    schema: 'VidaAgentRunResult/v1',
    status: `task_source_${values.task_source_operation}`,
    operation: await executeTaskSourceBindingOperation(taskSourceBindingOperationArguments),
    initialization_status: initialization.workspace_binding_status,
  };
}

async function requireCurrentRunInitialization(
  values: ParsedRunOptions,
  config: import('../src/config/runtime-config.ts').AgentRuntimeConfig,
  configDigest: string,
) {
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const { runtimePackageAccess } = await import('../src/config/runtime-config.ts');

  const { readRuntimeInitializationAuthority } = await import('../src/runtime-initialization.ts');
  let initializationAuthority;

  try {
    initializationAuthority = readRuntimeInitializationAuthority(values.project_root, config);
  } catch {
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Runtime initialization authority is unavailable.');
  }

  const initialization = initializationAuthority.receipt;
  const initializationBinding = initializationAuthority.binding;

  if (
    initializationBinding.repository_id !== config.repository.repository_id ||
    (!values.task_source_operation && initializationBinding.repository_id !== values.repository)
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Runtime initialization repository identity is stale.');
  const configuredProjectIds = config.projects.map((entry) => entry.project_id).sort(compareStrings);

  if (
    !isStringArray(initializationBinding.project_ids) ||
    JSON.stringify([...initializationBinding.project_ids].sort(compareStrings)) !== JSON.stringify(configuredProjectIds)
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Runtime initialization project configuration is stale.');
  assertInitializationIntegrations(initializationAuthority, canonicalJsonDigest(config.integrations));

  if (initializationBinding.config_digest !== configDigest)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Runtime initialization configuration is stale.');

  if (initializationBinding.workspace_id !== deriveWorkspaceId(config.repository.repository_id, values.project_root))
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Runtime initialization workspace identity is stale.');
  const { assertRuntimePackageExports } = await import('../tooling/maintained-source-inventory.ts');
  assertRuntimePackageExports(runtimePackageAccess().repository_root);

  return initialization;
}

type SpecialRunMode = (typeof runSpecialModeOptions)[number];

type SpecialRunCommand = {
  guard: (args: readonly string[], selector: string, conflicts: readonly string[]) => void;
  execute: (args: string[]) => Promise<object>;
};

const specialRunCommands = {
  '--continue-initial-source': {
    guard: boundaryAssertInitialSourceContinuationSignal,
    execute: async (args) => {
      const { continueInitialSource } = await import('./continue-initial-source.ts');

      return continueInitialSource(args);
    },
  },
  '--recover-unprepared-work': {
    guard: boundaryAssertUnpreparedRecoverySignal,
    execute: recoverUnpreparedWork,
  },
  '--recover-completed-source-report': {
    guard: boundaryAssertCompletedSourceReportRecoverySignal,
    execute: async (args) => {
      const { recoverCompletedSourceReport } = await import('./recover-completed-source-report.ts');

      return recoverCompletedSourceReport(args);
    },
  },
  '--transition-failed-prewriter': {
    guard: boundaryAssertFailedPrewriterTransitionSignal,
    execute: async (args) => {
      const { transitionFailedPrewriter } = await import('./transition-failed-prewriter.ts');

      return transitionFailedPrewriter(args);
    },
  },
  '--recover-failed-prewriter-owner': {
    guard: boundaryAssertFailedPrewriterOwnerRecoverySignal,
    execute: async (args) => {
      const { recoverFailedPrewriterOwner } = await import('./recover-failed-prewriter-owner.ts');

      return recoverFailedPrewriterOwner(args);
    },
  },
  '--recovery-review': {
    guard: boundaryAssertRecoveryReviewSignal,
    execute: recoveryReview,
  },
  '--release-historical-owner': {
    guard: boundaryAssertHistoricalReleaseSignal,
    execute: releaseHistoricalOwner,
  },
  '--resume-historical-normalization': {
    guard: boundaryAssertHistoricalNormalizationResumeSignal,
    execute: async (args) => {
      const { resumeHistoricalNormalization } = await import('./historical-normalization-resume.ts');

      return resumeHistoricalNormalization(args);
    },
  },
  '--capture-historical-terminal-synthesis': {
    guard: boundaryAssertHistoricalTerminalSynthesisCaptureSignal,
    execute: async (args) => {
      const { captureHistoricalTerminalSynthesis } = await import('./historical-terminal-synthesis-capture.ts');

      return captureHistoricalTerminalSynthesis(args);
    },
  },
  '--release-unissued-owner': {
    guard: boundaryAssertUnissuedOwnerReleaseSignal,
    execute: (args) => releaseHistoricalOwner(args, true),
  },
  '--release-settled-research-owner': {
    guard: boundaryAssertSettledResearchReleaseSignal,
    execute: (args) => releaseHistoricalOwner(args, false, true),
  },
  '--release-readonly-bookkeeping-owner': {
    guard: boundaryAssertReadonlyBookkeepingReleaseSignal,
    execute: (args) => releaseHistoricalOwner(args, false, false, true),
  },
  '--retire-interrupted-source-owner': {
    guard: boundaryAssertInterruptedSourceRetirementSignal,
    execute: retireInterruptedSourceOwner,
  },
  '--release-completed-readonly': {
    guard: boundaryAssertCompletedReadonlyReleaseSignal,
    execute: releaseCompletedReadonly,
  },
  '--capture-retired-source': {
    guard: boundaryAssertRetiredSourceCaptureSignal,
    execute: captureRetiredSource,
  },
  '--capture-stopped-source': {
    guard: boundaryAssertStoppedSourceCaptureSignal,
    execute: captureStoppedSource,
  },
  '--release-terminal-owner': {
    guard: boundaryAssertTerminalOwnerReleaseSignal,
    execute: releaseTerminalOwner,
  },
  '--prepare-expired-terminal-assurance': {
    guard: boundaryAssertPrepareExpiredTerminalAssuranceSignal,
    execute: prepareExpiredTerminalAssurance,
  },
} satisfies Record<SpecialRunMode['selector'], SpecialRunCommand>;

function selectSpecialRun(args: string[]) {
  const supplied = new Set(args);
  const mode = runSpecialModeOptions.find(({ selector }) => supplied.has(selector));

  if (!mode) return undefined;
  const command = specialRunCommands[mode.selector];

  return {
    unpinned: mode.selector === '--continue-initial-source' || mode.selector === '--recover-unprepared-work',
    execute() {
      try {
        command.guard(args, mode.selector, mode.conflicts ?? []);
      } catch (error) {
        if (!(error instanceof Error) || error.constructor !== Error) throw error;

        fail('GAP-VIDA-RUN-CLI-001', error.message);
      }

      return command.execute(args.slice(2));
    },
  };
}

async function initializeRun(args: string[]) {
  const { checkManifest, readPin } = await import('./bun.ts');
  let values = parseArgs(args);
  // The pre-activation cutover directory is expected to exist when exporting
  // evidence. Normal work entry still requires an active selector there.
  const selector = values.export_staged_witness ? null : activeSelector(values.project_root);
  assertNoActiveCutoverMaintenance(selector);

  const { loadRuntimeConfig, runtimeConfigDigest } = await import('../src/config/runtime-config.ts');

  const pin = readPin(bundleRoot);
  checkManifest(bundleRoot, pin);

  if (Bun.version !== pin) fail('GAP-VIDA-RUN-BUN-001', `Pinned Bun ${pin} is required; running ${Bun.version}.`);
  const config = loadRuntimeConfig(values.project_root);

  if (!values.scope_digest && !values.task_source_operation) {
    const { inspectScope } = await import('./scope.ts');

    const snapshot = await inspectScope([
      '--project-root',
      values.project_root,
      '--repository',
      values.repository,
      ...values.projects.flatMap((project) => ['--project', project]),
      ...values.scope_paths.flatMap((relative) => ['--path', relative]),
    ]);

    values = Object.freeze({ ...values, scope_digest: snapshot.digest });
  }

  if (selector?.currentMutableOutput && selector.currentMutableOutput.path !== config.research_decision.paths.changelog)
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Selected mutable-output path differs from validated current configuration.');
  const configDigest = runtimeConfigDigest(config);

  if (selector && config.runtime.bundle !== 'vida-agent')
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Selected bundle differs from configured runtime.');
  const initialization = await requireCurrentRunInitialization(values, config, configDigest);

  return { values, config, configDigest, initialization, selector };
}

async function selectedRunProject(values: StandardRunOptions, config: RunConfig) {
  const { resolveSelectedProjectForRepositoryPath } = await import('../src/config/project-context.ts');

  if (values.projects.some((id) => !config.projects.some((project) => project.project_id === id)))
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The project context is not bound to the requested identity.');
  let pathProject;

  try {
    pathProject = resolveSelectedProjectForRepositoryPath(config.projects, values.work_path, values.projects);
  } catch {
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The work path is not bound to the selected project context.');
  }

  if (!values.projects.includes(pathProject.project_id))
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The work path is outside the selected project context.');

  return pathProject;
}

async function selectRunWorkflow(values: StandardRunOptions, config: RunConfig) {
  const { selectWorkflow } = await import('../src/config/runtime-config.ts');
  const { workflowWorkItemSchema } = await import('../src/orchestration/workflow-session-reservation-contract.ts');
  const pathProject = await selectedRunProject(values, config);
  const requestedIntake = values.intake ? await readLocalSessionIntake(values.intake) : null;

  const selectedWorkItem = await readSelectedWorkItem(
    values,
    config,
    pathProject,
    requestedIntake,
    workflowWorkItemSchema,
  );

  const selectionBase = workflowSelectionBase(
    workflowWorkItemSchema,
    values.team,
    values.kind,
    values.intent,
    selectedWorkItem,
  );

  const selections = values.projects.map((projectId) =>
    selectWorkflow(config, { ...selectionBase, project: projectId }),
  );

  if (selections.some((selection) => selection.workflow_id !== values.workflow))
    fail('GAP-VIDA-RUN-WORKFLOW-001', 'The requested workflow is not the configured workflow for this selection.');
  const activeWorkflow = config.workflows[values.workflow];
  requireRunValue(activeWorkflow, 'Configured workflow is unavailable for the selected run.');

  return { pathProject, requestedIntake, selectionBase, activeWorkflow, workflowWorkItemSchema };
}

function shouldAdvanceCutoff(values: StandardRunOptions): boolean {
  return (
    !values.inspect &&
    !values.issue_wave &&
    !values.report &&
    !values.correct &&
    !values.prepare_assurance &&
    !values.reconcile
  );
}

type RunLedger = import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedger;

/** A successful synchronous read leaves the ledger open for the next phase. */
function readRunLedger<T>(
  ledger: RunLedger,
  read: () => T,
  message = 'Run operation and owned ledger close both failed',
): T {
  try {
    return read();
  } catch (error) {
    return finishWorkspaceDatabaseClose(ledger, { ok: false, error }, (owner) => owner.close(), message);
  }
}

type DeliveredReview = import('../src/host-state.ts').DeliveredWorkContinuationLookup;

function matchesRunBinding(
  { binding }: import('../src/host-state.ts').WorkState,
  workflowId: string,
  scopeDigest: string,
  configDigest: string,
): boolean {
  return (
    binding.workflow_id === workflowId &&
    binding.config_digest === configDigest &&
    binding.work_source_revision === scopeDigest
  );
}

function expectedDeliveryVersion(values: StandardRunOptions, lookup: DeliveredReview, message: string) {
  const expected = readExpectedStateVersion(values.expected_revision, values.expected_digest);

  if (values.issue_wave || values.report) {
    requireRunValue(expected, message);

    const { version } = lookup.journal;

    if (version.revision !== expected.revision || version.digest !== expected.digest)
      fail('GAP-VIDA-RUN-CONTEXT-001', message);
  }

  return expected;
}

function deliveredReviewBinding(
  lookup: DeliveredReview,
  host: import('../src/host-state.ts').HostStateSnapshot,
  workflowId: string,
  configDigest: string,
  scopeDigest: string,
) {
  requireHistoricalReviewAction(lookup.receipt.request.action);
  const actionRequest = lookup.receipt.request.action.request;
  const mismatch = 'Delivered-work review differs from the current Work, Journal or workflow.';
  const work = requireHostWork(host, mismatch);

  if (!matchesRunBinding(work, workflowId, scopeDigest, configDigest)) fail('GAP-VIDA-RUN-CONTEXT-001', mismatch);

  if (
    actionRequest.workflow_id !== workflowId ||
    actionRequest.run_id !== lookup.journal.state.run_id ||
    actionRequest.scope_digest !== scopeDigest ||
    actionRequest.config_digest !== configDigest ||
    actionRequest.action_id !== lookup.item.request.action_id ||
    lookup.journal.state.items.length !== 1 ||
    lookup.journal.state.step_id !== actionRequest.stage_id
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', mismatch);

  return { work, actionRequest };
}

function assertDeliveredReviewMode(values: StandardRunOptions, status: DeliveredReview['action_status']) {
  if (status !== 'reported' && (values.prepare_assurance || values.correct))
    fail(
      'GAP-VIDA-RUN-CONTEXT-001',
      'The retained-source review must be reported before final assurance or correction.',
    );

  if (values.reconcile)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Delivered-work review does not permit native-attempt reconciliation.');
}

function retrieveRunReport(
  ledger: RunLedger,
  context: import('../src/orchestration/session-handoff.ts').SessionHandoffContext,
  observation: RunSessionObservation,
) {
  try {
    return ledger.retrieveReportedObservation(context.work_id, context.attempt, observation);
  } catch (error) {
    // Post-commit processing can fail after the exact observation is already durable.
    const snapshot = ledger.resume(context.work_id, context.attempt);

    if (!snapshot) throw error;

    const recorded = findRecordedReport(snapshot, observation);

    if (recorded) return recorded;

    throw error;
  }
}

function findRecordedReport(snapshot: RunSessionJournal, observation: RunSessionObservation) {
  let expectedDigest: string | undefined;

  const matches = (item: import('../src/orchestration/persistent-session-handoff.ts').MastraLedgerItem) =>
    item.request.action_id === observation.action_id &&
    item.observation !== null &&
    canonicalJsonDigest(item.observation) === (expectedDigest ??= canonicalJsonDigest(observation));

  const active = snapshot.state.items.find(matches);

  if (active) return { snapshot, item: active };

  for (const wave of snapshot.state.completed) {
    const item = wave.items.find(matches);

    if (item) return { snapshot, item };
  }

  return null;
}

function retrievedReportResponse(
  recorded: RunSessionJournal,
  observation: RunSessionObservation,
  workflow: string,
  initialization: AdmittedRun['initialization'],
  researchSynthesis: Awaited<ReturnType<typeof recoverTerminalSynthesisForReport>> = null,
) {
  const responseWithSynthesis = {
    schema: 'VidaAgentRunResult/v1',
    status: 'report_retrieved',
    workflow,
    mastra_run_id: recorded.state.run_id,
    mastra_step_id: recorded.state.step_id,
    resume_status: researchSynthesis ? 'complete' : recorded.resume_status,
  };

  if (researchSynthesis)
    Object.assign(responseWithSynthesis, {
      execution_status: 'success',
      research_synthesis: researchSynthesis,
    });

  return Object.assign(responseWithSynthesis, {
    state_version: recorded.version,
    issued_actions: [],
    completed_observations: recorded.state.completed.flatMap((wave) => wave.items.map((item) => item.observation)),
    recorded_observation: observation,
    initialization_status: initialization.workspace_binding_status,
  });
}

function assertReportBinding(
  work: import('../src/host-state.ts').WorkState | null,
  { snapshot: recorded, item }: NonNullable<ReturnType<typeof retrieveRunReport>>,
  workflowId: string,
  scopeDigest: string,
  configDigest: string,
): asserts work is import('../src/host-state.ts').WorkState {
  if (
    !work ||
    !matchesRunBinding(work, workflowId, scopeDigest, configDigest) ||
    work.execution.run_id !== (recorded.state.corrective_execution?.base_run_id ?? recorded.state.run_id) ||
    item.request.workflow_id !== workflowId ||
    item.request.scope_digest !== scopeDigest ||
    item.request.config_digest !== configDigest
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Recorded observation belongs to another current work binding.');
}

interface AdmittedRun {
  values: StandardRunOptions;
  config: RunConfig;
  context: import('../src/orchestration/session-handoff.ts').SessionHandoffContext;
  ledger: RunLedger;
  admissionIdentity: Parameters<RunLedger['hostState']['readHostStateSnapshot']>[0];
  initialization: Awaited<ReturnType<typeof initializeRun>>['initialization'];
  assertAdmittedRuntimeCodeCurrent: typeof import('../src/orchestration/admitted-session-execution.ts').assertAdmittedRuntimeCodeCurrent;
}

type AssuranceJournal = ReturnType<RunLedger['hostState']['readFinalAssurance']>;

type AssuranceAction = import('../src/orchestration/final-assurance.ts').FinalAssuranceState['actions'][number];

async function runFinalAssurance(
  input: AdmittedRun,
  finalJournal: AssuranceJournal,
  reportValue: CanonicalJsonValue | undefined,
  projectId: string,
) {
  const { values, config, context, ledger, admissionIdentity, initialization, assertAdmittedRuntimeCodeCurrent } =
    input;

  let assuranceCloseOutcome: RunLedgerCloseOutcome = { ok: true, value: undefined };

  try {
    const { prepareFinalAssurance, issueFinalAssuranceWave, reportFinalAssurance, finalAssuranceStatus } =
      await import('../src/orchestration/final-assurance.ts');

    const expected = readExpectedStateVersion(values.expected_revision, values.expected_digest);

    function prepareJournal() {
      const preparationPath = values.prepare_assurance;

      if (!preparationPath) return finalJournal;

      if (finalJournal) {
        if (
          path.relative(values.project_root, preparationPath).split(path.sep).join('/') !==
          finalJournal.state.packet.preparation_path
        )
          fail('GAP-VIDA-RUN-CONTEXT-001', 'Assurance preparation retry differs from the current packet.');

        return finalJournal;
      }

      requireRunValue(expected, 'Assurance preparation has no expected Journal version.');
      assertAdmittedRuntimeCodeCurrent(values.project_root, ledger.hostState, admissionIdentity);
      const journal = ledger.resume(context.work_id, context.attempt);

      if (!journal || journal.version.revision !== expected.revision || journal.version.digest !== expected.digest)
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Assurance preparation journal version is stale.');

      return prepareFinalAssurance({
        root: values.project_root,
        config,
        store: ledger.hostState,
        identity: admissionIdentity,
        journal,
        preparationPath: path.relative(values.project_root, preparationPath).split(path.sep).join('/'),
      });
    }

    const journal = prepareJournal();
    requireRunValue(journal, 'Final assurance state is unavailable.');

    function advanceAssurance(current: NonNullable<AssuranceJournal>) {
      if (!values.issue_wave && !values.report) return { assurance: current, status: 'assurance_resumed', issued: [] };

      let assurance = current;

      requireRunValue(expected, 'Final assurance operation has no expected Journal version.');
      assertAdmittedRuntimeCodeCurrent(values.project_root, ledger.hostState, admissionIdentity);

      const next = values.issue_wave
        ? issueFinalAssuranceWave(assurance.state)
        : reportFinalAssurance(assurance.state, reportValue);

      const duplicate = canonicalJsonDigest(next) === canonicalJsonDigest(assurance.state);

      const commitAssurance = () => {
        if (assurance.version.revision !== expected.revision || assurance.version.digest !== expected.digest)
          fail('GAP-VIDA-RUN-CONTEXT-001', 'Final assurance journal version is stale.');
        const host = ledger.hostState.readHostStateSnapshot(admissionIdentity);
        requireRunValue(host.workVersion, 'Final assurance compare-and-swap has no current Host versions.');
        requireRunValue(host.ledgerVersion, 'Final assurance compare-and-swap has no current Host versions.');

        return ledger.hostState.compareAndSwapFinalAssurance({
          identity: admissionIdentity,
          attempt: context.attempt,
          expected: assurance.version,
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          next,
        });
      };

      if (!duplicate) assurance = commitAssurance();

      const status = values.issue_wave
        ? 'assurance_wave_issued'
        : duplicate
          ? 'assurance_report_retrieved'
          : 'assurance_reported';

      const issued = values.issue_wave
        ? assurance.state.actions.filter((action) => action.issue_id && !action.observation)
        : [];

      return { assurance, status, issued };
    }

    const { assurance, status, issued } = advanceAssurance(journal);
    const assuranceStatus = finalAssuranceStatus(assurance.state);

    function deliverReviewedWork() {
      let host = ledger.hostState.readHostStateSnapshot(admissionIdentity),
        deliveryGap = null;

      requireRunValue(host.work, 'Final assurance has no current Host work.');
      const assuranceWork = host.work;

      if (
        (values.report || values.prepare_assurance) &&
        assuranceStatus === 'reviewed' &&
        assuranceWork.lifecycle.phase === 'VERIFY'
      ) {
        try {
          const expectedWork = host.workVersion;
          const expectedLedger = host.ledgerVersion;
          requireRunValue(expectedWork, 'Final assurance delivery has no current Host CAS versions.');
          requireRunValue(expectedLedger, 'Final assurance delivery has no current Host CAS versions.');
          host = ledger.hostState.commitFinalAssuranceDelivery({
            identity: admissionIdentity,
            attempt: context.attempt,
            expected: assurance.version,
            expectedWork,
            expectedLedger,
            references: 'publish',
            documentationContext: {
              repository_root: values.project_root,
              repository_id: admissionIdentity.repository_id,
              project_id: projectId,
              work_id: context.work_id,
            },
          });
        } catch (error) {
          deliveryGap = error instanceof Error ? error.message : String(error);
        }
      }

      requireRunValue(host.work, 'Final assurance delivery has no current Host work.');

      return { work: host.work, deliveryGap };
    }

    const { work, deliveryGap } = deliverReviewedWork();

    const action = (entry: AssuranceAction) => ({
      ...entry,
      role: assurance.state.packet.role,
      model: assurance.state.packet.model,
      reasoning: assurance.state.packet.reasoning,
      packet: assurance.state.packet,
      review:
        entry.kind === 'reverse'
          ? assurance.state.actions.find(
              (review) => review.kind === 'review' && review.perspective === entry.perspective,
            )?.observation
          : null,
      tool: entry.kind === 'review' ? 'spawn_agent' : 'followup_task',
      instruction:
        entry.kind === 'review'
          ? 'Fresh isolated blind review. Observe correctness, security and assurance checks explicitly; report only actual findings.'
          : 'Same reviewer performs a separate reverse validation of its accepted review, scope/trace, tests/security/rollback and evidence/invalidation/bindings.',
    });

    const nextKind = assurance.state.actions
      .filter((entry) => entry.kind === 'review')
      .every((entry) => entry.observation?.verdict === 'pass')
      ? 'reverse'
      : 'review';

    return {
      schema: 'VidaAgentRunResult/v1',
      status: work.lifecycle.phase === 'DELIVERY' ? 'delivery' : status,
      assurance_status: assuranceStatus,
      workflow: values.workflow,
      state_version: assurance.version,
      issued_actions: issued.map(action),
      next_actions:
        assuranceStatus === 'ready'
          ? assurance.state.actions.filter((entry) => isUnissuedKind(entry, nextKind)).map(action)
          : [],
      delivery_gap: deliveryGap,
      delivery_manifest:
        work.lifecycle.references.find((ref) => ref.kind === 'delivery_manifest' && ref.disposition === 'current') ??
        null,
      runtime_acceptance: 'pending_attributable_user_testing',
      initialization_status: initialization.workspace_binding_status,
    };
  } catch (error) {
    assuranceCloseOutcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      ledger,
      assuranceCloseOutcome,
      (owner) => owner.close(),
      'Run operation and owned ledger close both failed',
    );
  }
}

async function runCorrection({
  values,
  config,
  context,
  ledger,
  admissionIdentity,
  initialization,
  assertAdmittedRuntimeCodeCurrent,
  correctionPath,
}: AdmittedRun & { correctionPath: string }) {
  let correctionCloseOutcome: RunLedgerCloseOutcome = { ok: true, value: undefined };

  try {
    const { correctiveExecutionPlanSchema, prepareLifecycleForCorrection, readCorrectiveAuthorizationArtifact } =
      await import('../src/orchestration/final-assurance.ts');

    const { validateClosedConfigRebindProof, validateClosedConfigTransitionProof } =
      await import('../src/orchestration/delivered-work-continuation.ts');

    const plan = correctiveExecutionPlanSchema.parse(readBoundedReport(correctionPath));

    if (plan.work_id !== context.work_id || plan.attempt !== context.attempt)
      fail('GAP-VIDA-RUN-CONTEXT-001', 'Correction plan belongs to another work or attempt.');

    const { runtimeConfigDigest, runtimePackageAccess, readRuntimePackageResourceBytes } =
      await import('../src/config/runtime-config.ts');

    const beforeSuccessor = ledger.hostState.readHostStateSnapshot(admissionIdentity);

    const bindingNow = beforeSuccessor.work?.binding;
    const successorPlan = plan.historical_successor ?? null;

    function needsHistoricalSuccessor() {
      const needsSuccessorByConfig =
          bindingNow !== undefined && bindingNow.config_digest !== runtimeConfigDigest(config),
        needsSuccessorByPlanes =
          bindingNow !== undefined &&
          successorPlan !== null &&
          (successorPlan.target_runtime_code_digest !== bindingNow.runtime_code_digest ||
            successorPlan.target_schema_digest !== bindingNow.schema_digest);

      return needsSuccessorByConfig || needsSuccessorByPlanes;
    }

    const needsSuccessor = needsHistoricalSuccessor();

    const expected = {
      revision: Number(requireOption(values.expected_revision, '--expected-revision')),
      digest: requireOption(values.expected_digest, '--expected-digest'),
    };
    // Already-successor-bound re-entry (e.g. a guard/authorize-blocked
    // first invocation committed the successor): the retained receipt
    // joins this binding, so skip the commit and refresh the journal
    // expected version past the successor's +1 bump (digest unchanged)
    // instead of denying stale or committing a second successor.

    const existingSuccessor =
      bindingNow !== undefined
        ? (ledger.hostState.readHistoricalCorrectiveSuccessor?.(admissionIdentity, context.attempt) ?? null)
        : null;

    function isSuccessorBound() {
      const successorTransition: unknown = successorPlan?.source_transition;

      const planTransitionDigest =
        successorPlan === null
          ? null
          : isRecord(successorTransition) && isStringValue(successorTransition.transition_digest)
            ? successorTransition.transition_digest
            : undefined;

      if (
        existingSuccessor === null ||
        bindingNow === undefined ||
        canonicalJsonDigest(existingSuccessor.successor_binding) !== canonicalJsonDigest(bindingNow)
      )
        return false;

      if (successorPlan !== null && existingSuccessor.transition_digest !== planTransitionDigest)
        fail(
          'GAP-VIDA-RUN-CONTEXT-001',
          'Work already has a historical corrective successor binding for a different transition; denied without any CAS write.',
        );

      return true;
    }

    const alreadySuccessorBound = isSuccessorBound();

    function failedWriterCandidates() {
      const writerJournal = ledger.hostState.readWorkSessionJournal(admissionIdentity);

      const writerFailedActionIds =
        writerJournal === null
          ? []
          : [...writerJournal.state.completed.flatMap((wave) => wave.items), ...writerJournal.state.items].flatMap(
              (item) => (item.observation?.status === 'reported_failed' ? [item.request.action_id] : []),
            );
      // After authorization the corrective journal is fresh; its failed
      // action lives in the authority, so join it for the precommit guard.

      const correctiveAuthorizationRef = writerJournal?.state.corrective_execution?.authorization;

      if (correctiveAuthorizationRef) {
        try {
          writerFailedActionIds.push(
            ...readCorrectiveAuthorizationArtifact(values.project_root, correctiveAuthorizationRef).failed_action_ids,
          );
        } catch {
          // A tampered authority denies downstream at its own binding gate.
        }
      }

      return writerFailedActionIds;
    }

    const writerFailedActionIds = failedWriterCandidates();

    const isWriterCorrection = writerFailedActionIds.some(
      (actionId) =>
        ledger.hostState.readStoppedSourceCaptureReceipt(admissionIdentity, context.attempt, actionId) !== null,
    );

    function validateWriterPlan() {
      if (!bindingNow || bindingNow.config_digest !== runtimeConfigDigest(config))
        fail(
          'GAP-VIDA-RUN-CONTEXT-001',
          'Writer correction is same-configuration only; denied without any CAS write (precommit).',
        );

      if (existingSuccessor !== null)
        fail(
          'GAP-VIDA-RUN-CONTEXT-001',
          'Writer correction under a historical successor binding is denied without any CAS write (precommit).',
        );

      if (!plan.implementation_paths?.length)
        fail(
          'GAP-VIDA-RUN-CONTEXT-001',
          'Writer correction plan requires explicit implementation_paths; denied without any CAS write (precommit).',
        );
    }

    function commitSuccessor() {
      if (!successorPlan)
        fail(
          'GAP-VIDA-RUN-CONTEXT-001',
          'Historical corrective successor requires its proven transition plan; denied without any CAS write (apply-time cause: successor transaction, not a planner-inspect result).',
        );
      const journalBefore = ledger.hostState.readWorkSessionJournal(admissionIdentity);
      requireRunValue(journalBefore, 'Correction journal is unavailable for the historical successor.');
      requireRunValue(
        beforeSuccessor.workVersion && beforeSuccessor.ledgerVersion,
        'Historical corrective successor has no current Host CAS versions.',
      );
      // CAS safety: the caller-supplied expected journal version must
      // match the PRE-successor state; a mismatch denies before commit.

      if (journalBefore!.version.revision !== expected.revision || journalBefore!.version.digest !== expected.digest)
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Correction journal version is stale.');

      const successorTransitionValue: unknown = successorPlan!.source_transition;

      const sourceTransition =
        isRecord(successorTransitionValue) && successorTransitionValue.status === 'closed_config_rebind_proven'
          ? validateClosedConfigRebindProof(successorTransitionValue)
          : validateClosedConfigTransitionProof(successorTransitionValue);

      const committed = ledger.hostState.commitHistoricalCorrectiveSuccessor({
        identity: admissionIdentity,
        attempt: context.attempt,
        expectedWork: beforeSuccessor.workVersion!,
        expectedLedger: beforeSuccessor.ledgerVersion!,
        expectedJournal: journalBefore!.version,
        expectedMaintenanceGeneration: beforeSuccessor.maintenanceGeneration!,
        nativeSessionHandle: successorPlan!.native_session_handle,
        config,
        targetRuntimeCodeDigest: successorPlan!.target_runtime_code_digest,
        targetSchemaDigest: successorPlan!.target_schema_digest,
        sourceTransition,
      });

      const journalAfter = ledger.hostState.readWorkSessionJournal(admissionIdentity);
      requireRunValue(journalAfter, 'Correction journal is unavailable after the historical successor.');

      if (
        committed.status === 'committed' &&
        (journalAfter!.version.revision !== journalBefore!.version.revision + 1 ||
          journalAfter!.version.digest !== journalBefore!.version.digest)
      )
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Historical corrective successor journal revision differs unexpectedly.');
      // The successor bumps the journal revision by one with unchanged
      // content; this single --correct invocation consumes the refreshed
      // version internally instead of failing stale after commit.
      expected.revision = journalAfter!.version.revision;
      expected.digest = journalAfter!.version.digest;
    }

    function refreshSuccessorVersion() {
      const journalNow = ledger.hostState.readWorkSessionJournal(admissionIdentity);
      requireRunValue(journalNow, 'Correction journal is unavailable for the historical successor re-entry.');

      if (
        journalNow!.version.digest !== expected.digest ||
        (journalNow!.version.revision !== expected.revision && journalNow!.version.revision !== expected.revision + 1)
      )
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Correction journal version is stale.');
      expected.revision = journalNow!.version.revision;
      expected.digest = journalNow!.version.digest;
    }

    function verifyLiveSchema(boundSchemaDigest: string) {
      // Schema-only successor detection when no plan was supplied: the
      // live executing-bundle schema plane decides, not the request.
      const liveSchemaDigest = sha256Hex(
        readRuntimePackageResourceBytes(
          runtimePackageAccess(),
          'schemas/agent-runtime-config.v1.schema.json',
          'current runtime schema',
        ),
      );

      if (boundSchemaDigest !== liveSchemaDigest)
        fail(
          'GAP-VIDA-RUN-CONTEXT-001',
          'Historical corrective successor requires its proven transition plan; denied without any CAS write (apply-time cause: successor transaction, not a planner-inspect result).',
        );
    }

    function prepareCorrectionBinding() {
      if (isWriterCorrection) validateWriterPlan();

      if (!bindingNow) return;

      if (!isWriterCorrection && !alreadySuccessorBound && needsSuccessor) return commitSuccessor();

      if (alreadySuccessorBound) return refreshSuccessorVersion();

      if (!isWriterCorrection && !successorPlan) verifyLiveSchema(bindingNow.schema_digest);
    }

    prepareCorrectionBinding();
    assertAdmittedRuntimeCodeCurrent(values.project_root, ledger.hostState, admissionIdentity);

    const correctiveAuthorizationArguments = {
      identity: admissionIdentity,
      attempt: context.attempt,
      journal: expected,
      stageIds: plan.stage_ids,
    };

    if (plan.implementation_paths)
      Object.assign(correctiveAuthorizationArguments, {
        implementationPaths: plan.implementation_paths,
      });

    let corrective = ledger.hostState.retrieveCorrectiveAuthorization(
      Object.assign(correctiveAuthorizationArguments, {
        userInstructionRef: plan.user_instruction_ref,
      }),
    );

    function reacquireWriterLease() {
      const beforeReacquire = ledger.hostState.readHostStateSnapshot(admissionIdentity);

      if (beforeReacquire.work?.execution.status === 'suspended' && beforeReacquire.work.lease === null) {
        const writerActionId = writerFailedActionIds.find(
          (actionId) =>
            ledger.hostState.readStoppedSourceCaptureReceipt(admissionIdentity, context.attempt, actionId) !== null,
        );

        requireRunValue(writerActionId, 'Writer correction capture receipt is unavailable.');

        const receipt = ledger.hostState.readStoppedSourceCaptureReceipt(
          admissionIdentity,
          context.attempt,
          writerActionId!,
        );

        requireRunValue(receipt?.original_work.lease, 'Writer correction original owner is unavailable.');
        requireRunValue(
          beforeReacquire.workVersion && beforeReacquire.ledgerVersion,
          'Writer correction reacquisition has no current Host CAS versions.',
        );
        ledger.hostState.reacquireWriterCorrectionLease({
          identity: admissionIdentity,
          attempt: context.attempt,
          expectedWork: beforeReacquire.workVersion!,
          expectedLedger: beforeReacquire.ledgerVersion!,
          nativeSessionHandle: receipt!.original_work.lease!.thread_id,
          config,
        });
      }
    }

    function authorizeCorrection() {
      const current = ledger.resume(context.work_id, context.attempt);
      requireRunValue(current, 'Correction journal version is stale.');

      if (current.version.revision !== expected.revision || current.version.digest !== expected.digest)
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Correction journal version is stale.');

      if (isWriterCorrection) reacquireWriterLease();

      const host = prepareLifecycleForCorrection({
        root: values.project_root,
        config,
        store: ledger.hostState,
        identity: admissionIdentity,
        journal: current,
        preparationPath: plan.preparation_path,
      });

      requireRunValue(host.workVersion, 'Correction authorization has no current Host CAS versions.');
      requireRunValue(host.ledgerVersion, 'Correction authorization has no current Host CAS versions.');

      const correctiveExecutionArguments = {
        identity: admissionIdentity,
        attempt: context.attempt,
        expectedWork: host.workVersion,
        expectedLedger: host.ledgerVersion,
        expectedJournal: expected,
        stageIds: plan.stage_ids,
      };

      if (plan.implementation_paths)
        Object.assign(correctiveExecutionArguments, {
          implementationPaths: plan.implementation_paths,
        });

      return ledger.hostState.authorizeCorrectiveExecution(
        Object.assign(correctiveExecutionArguments, {
          userInstructionRef: plan.user_instruction_ref,
          config,
        }),
      );
    }

    if (!corrective) corrective = authorizeCorrection();

    const current = ledger.resume(context.work_id, context.attempt);
    requireRunValue(current, 'Correction Journal disappeared after authorization.');

    return {
      schema: 'VidaAgentRunResult/v1',
      status: 'correction_authorized',
      workflow: values.workflow,
      corrective_execution: corrective,
      state_version: current.version,
      issued_actions: [],
      next_actions: [],
      next_operation: 'resume_same_work_attempt',
      initialization_status: initialization.workspace_binding_status,
    };
  } catch (error) {
    correctionCloseOutcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      ledger,
      correctionCloseOutcome,
      (owner) => owner.close(),
      'Run operation and owned ledger close both failed',
    );
  }
}

async function readLocalContinuation(file: string) {
  const { z } = await import('zod');

  const stateVersion = z
    .object({
      revision: z.number().int().positive(),
      digest: z.string().regex(SHA256_HEX),
    })
    .strict();

  const continuationSchema = z
    .object({
      schema: z.literal('VidaLocalContinuation/v1'),
      predecessor_work_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/),
      predecessor_attempt: z.number().int().positive(),
      predecessor_journal: stateVersion,
      expected_work: stateVersion,
      expected_ledger: stateVersion,
      native_session_handle: z.string().min(1).max(256),
      user_request_pointer: z.string().min(1).max(2048),
      request_intent: z.enum(['linked_correction', 'next_work']),
    })
    .strict();

  try {
    return continuationSchema.parse(readBoundedReport(file));
  } catch {
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The continuation request is invalid.');
  }
}

type LocalContinuation = Awaited<ReturnType<typeof readLocalContinuation>>;

function verifyContinuationIdentity(continuation: LocalContinuation, workId: string, intake: LocalSessionIntake) {
  if (
    continuation.predecessor_work_id === workId ||
    continuation.native_session_handle !== intake.native_session_handle
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Continuation identity differs from the new task.');
}

async function suspendPredecessor(
  continuation: LocalContinuation,
  ledger: RunLedger,
  config: RunConfig,
  configDigest: string,
  root: string,
  projectId: string,
) {
  const predecessor = ledger.resume(continuation.predecessor_work_id, continuation.predecessor_attempt);

  if (
    !predecessor ||
    canonicalJsonDigest(predecessor.version) !== canonicalJsonDigest(continuation.predecessor_journal)
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Predecessor journal changed or is missing.');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');

  const project = loadProjectSetContext(root, config, config.repository.repository_id, [projectId]);

  const identity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: continuation.predecessor_work_id,
  };

  const priorHost = ledger.hostState.readHostStateSnapshot(identity);

  if (
    !priorHost.work ||
    priorHost.work.binding.config_digest !== configDigest ||
    priorHost.work.binding.project_ids.length !== 1 ||
    priorHost.work.binding.project_ids[0] !== projectId
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Predecessor project or runtime configuration changed.');
  const { suspendLocalWork } = await import('../src/orchestration/suspend-local-work.ts');
  suspendLocalWork({
    config,
    store: ledger.hostState,
    identity,
    journal: predecessor,
    expectedWork: continuation.expected_work,
    expectedLedger: continuation.expected_ledger,
    nativeSessionHandle: continuation.native_session_handle,
    userRequestPointer: continuation.user_request_pointer,
    requestIntent: continuation.request_intent,
    documentationContext: {
      repository_root: root,
      repository_id: identity.repository_id,
      project_id: projectId,
      work_id: continuation.predecessor_work_id,
    },
  });
}

async function admitRunIntake(
  { values, config, ledger, context }: Pick<AdmittedRun, 'values' | 'config' | 'ledger' | 'context'>,
  intake: LocalSessionIntake,
  intakePath: string,
  selection: WorkItemSelection,
) {
  const { admitLocalSessionWork } = await import('../src/orchestration/local-work-admission.ts');

  const localSessionAdmissionArguments = {
    repositoryRoot: values.project_root,
    config,
    store: ledger.hostState,
    selection,
    context,
    nativeSessionHandle: intake.native_session_handle,
    workItem: intake.work_item,
    scopePath: intake.scope_path,
    acceptancePath: intake.acceptance_path,
  };

  if (intake.source_authorization_path !== undefined)
    Object.assign(localSessionAdmissionArguments, {
      sourceAuthorizationPath: intake.source_authorization_path,
    });

  return admitLocalSessionWork(
    Object.assign(localSessionAdmissionArguments, {
      intakePath: path.relative(values.project_root, intakePath).split(path.sep).join('/'),
      runtimeCodePaths: intake.runtime_code_paths,
      route: intake.route,
      risk: intake.risk,
      changeKind: intake.change_kind,
    }),
  ).source;
}

type SourceJournal = NonNullable<ReturnType<RunLedger['resume']>>;

type SourceWork = NonNullable<ReturnType<RunLedger['hostState']['readHostStateSnapshot']>['work']>;

function currentWriterReport(
  journal: SourceJournal | null,
  observation: RunSessionObservation | null,
  values: StandardRunOptions,
  attempt: number,
) {
  if (!journal || observation?.status !== 'reported_complete') return null;

  const issued = journal.state.items.some(
    (item) =>
      item.request.action_id === observation.action_id && item.host_reservation?.approvalAction === 'source.write',
  );

  if (!issued) return null;

  const expectedJournal = {
    revision: Number(values.expected_revision),
    digest: requireOption(values.expected_digest, '--expected-digest'),
  };

  if (journal.version.revision !== expectedJournal.revision || journal.version.digest !== expectedJournal.digest)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The Mastra session ledger version is stale.');

  return { attempt, expectedJournal, observation };
}

interface InitialWriterScope {
  journal: SourceJournal;
  observed: RunSessionObservation;
  work: SourceWork;
  workflow: StandardRunOptions['workflow'];
  configDigest: string;
  scopeDigest: string;
  source: RunSourceSnapshot;
  compare: typeof import('../src/orchestration/scoped-source-snapshot-comparison.ts').compareScopedSourceSnapshots;
}

function matchesWriterIssue(item: SourceJournal['state']['items'][number], input: InitialWriterScope) {
  const { observed, work, workflow, configDigest, scopeDigest } = input;

  return (
    item.host_reservation?.approvalAction === 'source.write' &&
    observed.status === 'reported_complete' &&
    item.request.action_id === observed.action_id &&
    item.issue_id === observed.issue_id &&
    item.host_reservation.receipt.attempt.attempt_id === observed.host_attempt_id &&
    item.request.workflow_id === workflow &&
    item.request.run_id === work.execution.run_id &&
    item.request.config_digest === configDigest &&
    item.request.scope_digest === scopeDigest
  );
}

function matchesWriterChanges(input: InitialWriterScope, stored: RunSourceSnapshot) {
  const { compare, source, observed, work } = input;

  const changedPaths = compare(stored, source)
    .map((change) => change.path)
    .sort();

  return (
    changedPaths.length > 0 &&
    Array.isArray(observed.changed_paths) &&
    canonicalJsonDigest(changedPaths) === canonicalJsonDigest([...observed.changed_paths].sort()) &&
    changedPaths.every((file) => work.lifecycle.scope.implementation_paths.includes(file))
  );
}

function matchesPendingInitialWriter(input: InitialWriterScope) {
  try {
    const { source_scope: stored, items } = input.journal.state;

    if (!stored || stored.digest !== input.scopeDigest) return false;

    const pending = items.filter((item) => item.issue_id !== null && item.observation === null);
    const [item] = pending;

    if (pending.length !== 1 || !item || !matchesWriterIssue(item, input)) return false;

    return matchesWriterChanges(input, stored);
  } catch {
    return false;
  }
}

function verifyInitialWriterScope(
  input: Omit<InitialWriterScope, 'journal' | 'observed' | 'source'> & {
    journal: SourceJournal | null;
    observed: RunSessionObservation | null;
    source: RunSourceSnapshot | null;
  },
) {
  const { journal, observed, source, scopeDigest } = input;

  if (source?.digest === scopeDigest || source?.digest === journal?.state.source_scope?.digest) return;

  if (journal && observed && source && matchesPendingInitialWriter({ ...input, journal, observed, source })) return;

  fail('GAP-VIDA-RUN-CONTEXT-001', 'Initial Source continuation does not match the current scoped Source snapshot.');
}

type ReportItem = SourceJournal['state']['items'][number];

type ReportReservation = NonNullable<ReportItem['host_reservation']>;

type ReportStage = Awaited<ReturnType<typeof selectRunWorkflow>>['activeWorkflow']['stages'][number];

interface ReportExecution {
  ledger: RunLedger;
  root: string;
  projectId: string;
  workId: string;
  observation: RunSessionObservation;
}

interface StageReport extends ReportExecution {
  config: RunConfig;
  workflow: StandardRunOptions['workflow'];
  workflowWorkItemSchema: WorkItemSchema;
  journal: SourceJournal;
  issued: ReportItem;
  preparedDelivery: (candidate: SourceJournal, evidence: SourceJournal) => Promise<object>;
}

async function validateStageVerdict(reportedStage: ReportStage, observation: RunSessionObservation) {
  if (reportedStage.kind === 'validate' && reportedStage.produces.includes('ValidationReceipt/v1')) {
    const { parseObservedValidatorVerdict } = await import('../src/orchestration/observed-verdicts.ts');
    parseObservedValidatorVerdict(observation);
  }

  if (reportedStage.kind === 'test') {
    const { parseObservedTesterVerdict } = await import('../src/orchestration/observed-verdicts.ts');
    parseObservedTesterVerdict(observation);
  }
}

async function observedResearchInput(input: StageReport, kind: 'Research' | 'Synthesis') {
  const { issued, root, projectId, workId, ledger, workflowWorkItemSchema, config, observation } = input;

  if (!issued.issue_id || !issued.research_activation)
    fail('GAP-VIDA-RUN-EXECUTION-001', `${kind} action lacks a committed instruction activation.`);

  const { readAdmittedSessionExecutionContext } = await import('../src/orchestration/admitted-session-execution.ts');
  const execution = readAdmittedSessionExecutionContext(root, ledger.hostState, projectId, workId);
  const { work } = ledger.hostState.readHostStateSnapshot(execution.identity);

  if (!work) fail('GAP-VIDA-RUN-EXECUTION-001', `${kind} work is missing.`);

  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const access = requireSafeRepositoryAccess(root);
  const workItem = parseWorkflowWorkItem(workflowWorkItemSchema, execution.workItem);
  const label = kind.toLowerCase();

  return {
    config,
    observation,
    request: issued.request,
    issueId: issued.issue_id,
    activationUse: issued.research_activation.use,
    work,
    scopeBytes: access.readBytes(work.contracts.scope.path, `${label} accepted scope`),
    acceptanceBytes: access.readBytes(work.contracts.acceptance.path, `${label} accepted acceptance`),
    workItem,
  };
}

async function validateReportedStage(stage: ReportStage, input: StageReport) {
  const { observation, journal, preparedDelivery } = input;

  if (stage.kind === 'validate' || stage.kind === 'test') await validateStageVerdict(stage, observation);

  if (observation.status !== 'reported_complete') return;

  if (stage.kind === 'research') {
    const { buildObservedResearchResult } = await import('../src/orchestration/observed-research-result.ts');
    buildObservedResearchResult(await observedResearchInput(input, 'Research'));
  }

  if (stage.produces.includes('ResearchSynthesis/v1')) {
    const { admittedResearchResultsForSynthesis, buildObservedSynthesisResult } =
      await import('../src/orchestration/observed-synthesis-result.ts');

    const synthesis = await observedResearchInput(input, 'Synthesis');
    buildObservedSynthesisResult({
      ...synthesis,
      researchResults: admittedResearchResultsForSynthesis({
        repositoryRoot: input.root,
        config: input.config,
        journal,
        work: synthesis.work,
        workflowId: input.workflow,
      }),
    });
  }

  if (stage.kind === 'deliver') {
    const { parseObservedDeliveryProposal } = await import('../src/orchestration/observed-delivery.ts');
    parseObservedDeliveryProposal(observation);
    // Check the whole existing delivery contract before committing an
    // unreplaceable observation; the actual instruction is rebuilt only
    // from the persisted journal after report CAS succeeds.
    await preparedDelivery(
      {
        ...journal,
        state: {
          ...journal.state,
          items: journal.state.items.map((item) => addObservationForAction(item, observation.action_id, observation)),
        },
      },
      journal,
    );
  }
}

function validateReservationChanges(
  reservation: ReportReservation,
  observation: RunSessionObservation,
  storedScope: RunSourceSnapshot | null | undefined,
  sourceSnapshot: RunSourceSnapshot | null,
  compareScopedSourceSnapshots: InitialWriterScope['compare'],
) {
  if (observation.host_attempt_id !== reservation.receipt.attempt.attempt_id)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Observed native host attempt differs.');

  const changedPaths =
    storedScope && sourceSnapshot
      ? compareScopedSourceSnapshots(storedScope, sourceSnapshot).map((entry) => entry.path)
      : null;

  if (
    !changedPaths ||
    canonicalJsonDigest(changedPaths) !== canonicalJsonDigest([...(observation.changed_paths ?? [])].sort())
  )
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Observed native source changes differ from scoped files.');
  const issuedResources = reservation.invocation.workContext.permit.lease.active_resources;

  if (
    !Array.isArray(observation.changed_paths) ||
    changedPaths.some((file) => !issuedResources.includes('file:' + file))
  )
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Observed native source changes exceed the issued writer scope.');

  return { changedPaths, reportedPaths: observation.changed_paths };
}

async function settleLiveAssignment(
  input: ReportExecution,
  reservation: ReportReservation,
  changedPaths: readonly string[],
) {
  const { root, ledger, projectId, workId, observation } = input;
  const { openAdmittedSessionExecution } = await import('../src/orchestration/admitted-session-execution.ts');
  const execution = await openAdmittedSessionExecution(root, ledger.hostState, projectId, workId);

  const live = ledger.hostState.readHostStateSnapshot(execution.identity);

  const prior = live.work?.execution.assignment_attempts.find(
    (item) => item.attempt_id === observation.host_attempt_id,
  );

  if (prior?.status === 'started') {
    const ticket = live.ledger?.tickets.find(({ ticket_id }) => ticket_id === prior.lease.ticket_id);

    if (changedPaths.some((file) => !ticket?.active_resources.includes('file:' + file)))
      fail('GAP-VIDA-RUN-EXECUTION-001', 'Observed native source changes exceed the current writer scope.');
    const { completeWorkflowAssignmentForSession } = await import('../src/runtime-kernel.ts');
    await completeWorkflowAssignmentForSession(
      requireRunData(execution.composition.workflowExecutionCapability, 'Workflow execution capability is missing.'),
      reservation,
      observation,
    );
  } else if (prior?.status !== 'completed' || prior.result_digest !== canonicalJsonDigest(observation))
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Native host attempt needs explicit reconciliation.');
}

async function resumeReportedWave(
  journal: RunSessionJournal,
  openBridge: () => Promise<RunSessionBridge>,
  sourceSnapshot: RunSourceSnapshot | null,
  ledger: RunLedger,
  context: AdmittedRun['context'],
) {
  const stepId = journal.state.step_id;

  if (!stepId) fail('GAP-VIDA-RUN-EXECUTION-001', 'The Mastra resume step is missing.');

  const workflowSnapshot = requireRunData(
    await (
      await openBridge()
    ).resume(
      stepId,
      journal.state.items.map((item) => requireRunData(item.observation, 'Mastra resume observation is unavailable.')),
      sourceSnapshot,
    ),
    'Resumed Mastra snapshot is unavailable.',
  );

  const resumed = requireRunData(
    ledger.resume(context.work_id, context.attempt),
    'Resumed producer journal is unavailable.',
  );

  return {
    workflowSnapshot,
    journal: resumed,
    status: resumed.resume_status === 'complete' ? 'all_reports_collected' : 'resumed',
  };
}

function needsTerminalDelivery(
  journal: RunSessionJournal,
  terminalDeliveryComplete: boolean,
  stages: readonly ReportStage[],
) {
  if (journal.resume_status !== 'complete' && !terminalDeliveryComplete) return false;

  return journal.state.completed.some((entry) => hasDeliveryRequest(entry.items, stages));
}

function hasDeliveryRequest(items: readonly ReportItem[], stages: readonly ReportStage[]) {
  return items.some((item) => stages.some((stage) => stage.id === item.request.stage_id && stage.kind === 'deliver'));
}

function verifiedResearchReplay(
  item: ReportItem,
  researchWork: SourceWork,
  artifactSchema: 'ResearchResult/v1' | 'ResearchSynthesis/v1',
  access: ReturnType<typeof import('../src/config/safe-repository-access.ts').requireSafeRepositoryAccess>,
  validators: Pick<
    typeof import('../src/research-decision.ts'),
    'validateResearchResult' | 'validateResearchSynthesis'
  >,
) {
  const admittedPlan = item.research_normalization;

  const admittedArtifact =
    admittedPlan &&
    researchWork.artifacts.find(
      (artifact) =>
        artifact.schema === artifactSchema &&
        artifact.path === admittedPlan.record_path &&
        artifact.sha256 === admittedPlan.record_sha256 &&
        artifact.stage_id === item.request.stage_id,
    );

  if (!admittedArtifact) return false;
  const { validateResearchResult, validateResearchSynthesis } = validators;

  const bytes = access.readBytes(admittedArtifact.path, 'admitted research replay');

  const parseAdmitted = (): CanonicalJsonValue => {
    // SAFETY: admitted artifact bytes are JSON text by construction; both validators recheck shape and canonical membership.
    return JSON.parse(bytes.toString('utf8')) as CanonicalJsonValue;
  };

  if (
    sha256Hex(bytes) !== admittedArtifact.sha256 ||
    (artifactSchema === 'ResearchResult/v1'
      ? validateResearchResult(parseAdmitted()).digest
      : validateResearchSynthesis(parseAdmitted()).digest) !== admittedPlan.result_digest
  )
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Admitted research record changed after normalization.');

  return true;
}

function requireObservedResearchItem(journal: RunSessionJournal, actionId: string) {
  const item = journal.state.items.find((entry) => entry.request.action_id === actionId);

  if (!item?.observation || !item.issue_id || !item.research_activation)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Observed research action lacks issued activation.');

  return { item, observation: item.observation, issueId: item.issue_id, activationUse: item.research_activation.use };
}

interface DeliveredReviewRun extends Pick<
  AdmittedRun,
  'values' | 'context' | 'config' | 'ledger' | 'admissionIdentity' | 'initialization'
> {
  continuationLookup: DeliveredReview;
  admissionHost: import('../src/host-state.ts').HostStateSnapshot;
  configDigest: string;
  selection: WorkItemSelection;
  reportValue: CanonicalJsonValue | undefined;
  sessionActionsForWave: typeof import('../src/orchestration/session-handoff.ts').sessionActionsForWave;
  configuredContextForStage: typeof import('../src/orchestration/configured-context.ts').configuredContextForStage;
  parseSessionBridgeObservation: typeof import('../src/orchestration/mastra-session-bridge-contract.ts').parseSessionBridgeObservation;
}

function bindDeliveredReview(input: DeliveredReviewRun) {
  const {
    continuationLookup,
    admissionHost,
    values,
    configDigest,
    context,
    config,
    selection,
    sessionActionsForWave,
    configuredContextForStage,
  } = input;

  const { work, actionRequest } = deliveredReviewBinding(
    continuationLookup,
    admissionHost,
    values.workflow,
    configDigest,
    context.scope_digest,
  );

  const candidates = sessionActionsForWave(
    config,
    selection,
    context,
    values.workflow,
    actionRequest.wave_index,
    [],
    optionalCorrectiveExecution(continuationLookup.journal.state.corrective_execution),
    work.lifecycle.risk,
  ).filter((action) => action.action_id === actionRequest.action_id);

  const configuredContext = configuredContextForStage(
    values.project_root,
    config,
    values.workflow,
    actionRequest.stage_id,
    context,
  );

  const matchesConfiguredFiles = () => {
    const configuredFiles = configuredContext
      ? configuredContext.entries
          .filter((entry) => entry.sha256 !== null)
          .map((entry) => ({ path: entry.location, sha256: entry.sha256 }))
      : [];

    return canonicalJsonDigest(configuredFiles) === canonicalJsonDigest(actionRequest.configured_context_files ?? []);
  };

  const reviewAction = candidates[0];
  requireRunValue(reviewAction, 'Delivered-work review action is unavailable.');

  if (
    candidates.length !== 1 ||
    reviewAction.stage_id !== actionRequest.stage_id ||
    reviewAction.assignment_index !== actionRequest.assignment_index ||
    reviewAction.role !== actionRequest.role ||
    (configuredContext?.digest ?? undefined) !== actionRequest.configured_context_digest ||
    !matchesConfiguredFiles()
  ) {
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered-work review action or configured context is stale.');
  }

  assertDeliveredReviewMode(values, continuationLookup.action_status);

  return { actionRequest, reviewAction, configuredContext };
}

type BoundReview = ReturnType<typeof bindDeliveredReview>;

function reportDeliveredReview(
  input: DeliveredReviewRun,
  actionRequest: BoundReview['actionRequest'],
  expected: ReturnType<typeof expectedDeliveryVersion>,
) {
  const {
    parseSessionBridgeObservation,
    reportValue,
    continuationLookup,
    admissionHost,
    ledger,
    admissionIdentity,
    context,
  } = input;

  const observation = parseSessionBridgeObservation(reportValue);

  if (
    continuationLookup.action_status === 'unissued' ||
    observation.action_id !== actionRequest.action_id ||
    observation.issue_id !== continuationLookup.item.issue_id
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Review report does not match the persisted delivered-work issuance.');

  const sourcePaths = continuationLookup.receipt.request.currentSourceScope.entries.map((entry) => entry.path);

  const leaseThread = admissionHost.work?.lease?.thread_id;

  if (!leaseThread) fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered-work review has no current Host execution lease.');

  const currentSourceScope = ledger.hostState.snapshotCurrentTaskSourceSources(
    admissionIdentity,
    leaseThread,
    sourcePaths,
    context.attempt,
  );

  if (currentSourceScope.digest !== continuationLookup.receipt.request.currentSourceScope.digest)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Current Source changed after delivered-work review preparation.');
  const version = requireRunData(expected, 'Review report has no expected Journal version.');
  ledger.report(context.work_id, context.attempt, version, observation, currentSourceScope);
  const updated = ledger.hostState.readDeliveredWorkContinuation(admissionIdentity, context.attempt);
  requireRunValue(updated, 'Delivered-work review disappeared after report.');

  return updated;
}

function advanceDeliveredReview(input: DeliveredReviewRun, actionRequest: BoundReview['actionRequest']) {
  const { values, continuationLookup: reviewLookup, ledger, context, admissionIdentity } = input;
  const expected = expectedDeliveryVersion(values, reviewLookup, 'Delivered-work review Journal version is stale.');

  if (values.report)
    return {
      reviewLookup: reportDeliveredReview(input, actionRequest, expected),
      reviewStatus: 'continuation_review_reported',
    };

  if (values.issue_wave && reviewLookup.action_status === 'unissued') {
    requireRunValue(expected, 'Review issue has no expected Journal version.');
    const issuedJournal = ledger.issueWave(context.work_id, context.attempt, expected);

    if (issuedJournal.state.items.length !== 1)
      fail('GAP-VIDA-RUN-EXECUTION-001', 'Delivered-work review did not issue exactly one action.');
    const updated = ledger.hostState.readDeliveredWorkContinuation(admissionIdentity, context.attempt);
    requireRunValue(updated, 'Delivered-work review disappeared after issue.');

    return { reviewLookup: updated, reviewStatus: 'issued' };
  }

  if (reviewLookup.action_status === 'issued') return { reviewLookup, reviewStatus: 'wave_retrieved' };

  if (reviewLookup.action_status === 'reported') return { reviewLookup, reviewStatus: 'continuation_review_reported' };

  return { reviewLookup, reviewStatus: 'continuation_review_ready' };
}

function retainedReviewInput(reviewLookup: DeliveredReview) {
  const capture = reviewLookup.receipt.historical_capture;
  const reviewActionReceipt = reviewLookup.receipt.request.action;
  requireRunValue(capture, 'Retained review body bytes differ from Host custody.');
  requireHistoricalReviewAction(reviewActionReceipt);
  const captureBytes = Buffer.from(capture.body_base64, 'base64');

  if (
    captureBytes.byteLength !== capture.body_byte_length ||
    digest(captureBytes) !== capture.body_sha256 ||
    capture.body_sha256 !== reviewActionReceipt.capture.body_sha256 ||
    reviewActionReceipt.original_request_pointer !== capture.request.user_request_pointer
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Retained review body bytes differ from Host custody.');

  return {
    body_base64: capture.body_base64,
    body_sha256: capture.body_sha256,
    body_byte_length: capture.body_byte_length,
    body_ref: reviewActionReceipt.capture.body_ref,
    original_request_pointer: reviewActionReceipt.original_request_pointer,
  };
}

function reviewResponseJournal(ledger: RunLedger, context: AdmittedRun['context'], reviewLookup: DeliveredReview) {
  const currentJournal = ledger.resume(context.work_id, context.attempt);

  if (
    !currentJournal ||
    currentJournal.version.revision !== reviewLookup.journal.version.revision ||
    currentJournal.version.digest !== reviewLookup.journal.version.digest
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered-work review changed before response construction.');

  return currentJournal;
}

function deliveredReviewResponse(input: DeliveredReviewRun, bound: BoundReview) {
  const { values, ledger, context, initialization } = input;
  const { reviewAction, configuredContext, actionRequest } = bound;
  const { reviewLookup, reviewStatus } = advanceDeliveredReview(input, actionRequest);
  const currentRequest = reviewLookup.item.request;
  const historicalReviewInput = retainedReviewInput(reviewLookup);
  const currentJournal = reviewResponseJournal(ledger, context, reviewLookup);
  const currentItem = reviewLookup.item;

  let issued = [];

  if (currentItem.issue_id) {
    const issuedAction = {
      request: currentRequest,
      issue_id: currentItem.issue_id,
      logical_action_id: currentRequest.action_id,
      action: reviewAction,
      configured_context: configuredContext,
      historical_review_input: historicalReviewInput,
    };

    if (reviewLookup.action_status === 'issued') Object.assign(issuedAction, { prior_issue_outcome: 'unknown' });

    issued.push(issuedAction);
  }

  const completedObservations = [
    ...currentJournal.state.completed.flatMap((wave) => wave.items.map((item) => item.observation)),
    ...(currentItem.observation ? [currentItem.observation] : []),
  ];

  const continuationReview = {
    action_id: currentRequest.action_id,
    status: reviewLookup.action_status,
  };

  if (reviewLookup.action_status === 'issued') Object.assign(continuationReview, { prior_issue_outcome: 'unknown' });

  const response = {
    schema: 'VidaAgentRunResult/v1',
    status: reviewStatus,
    workflow: values.workflow,
    mastra_run_id: currentJournal.state.run_id,
    mastra_step_id: currentJournal.state.step_id,
    execution_status: 'historical_review',
    resume_status: currentJournal.resume_status,
    reconciliation_required: false,
    source_snapshot_digest: reviewLookup.receipt.request.currentSourceScope.digest,
    state_version: reviewLookup.journal.version,
    continuation_id: reviewLookup.receipt.continuation_id,
    continuation_review: Object.assign(continuationReview, {
      accepted_result: false,
      runtime_accepted: false,
    }),
    next_actions:
      reviewLookup.action_status === 'unissued'
        ? [
            {
              request: currentRequest,
              action: reviewAction,
              configured_context: configuredContext,
              historical_review_input: historicalReviewInput,
            },
          ]
        : [],
    issued_actions: issued,
    action_statuses: [
      {
        action_id: currentRequest.action_id,
        status: reviewLookup.action_status === 'issued' ? 'issued_outcome_uncertain' : reviewLookup.action_status,
      },
    ],
    completed_observations: completedObservations,
    reported_observation: currentItem.observation,
    accepted_result: false,
    runtime_accepted: false,
    initialization_status: initialization.workspace_binding_status,
  };

  return response;
}

async function recordRunAdmissionAttempt(
  { ledger, context, values }: Pick<AdmittedRun, 'ledger' | 'context' | 'values'>,
  selection: WorkItemSelection,
  continuation: LocalContinuation | null,
): Promise<LocalSessionIntake | null> {
  if (!values.intake) return null;
  let admissionIntake: LocalSessionIntake;

  try {
    admissionIntake = await readLocalSessionIntake(values.intake);

    if (continuation) verifyContinuationIdentity(continuation, context.work_id, admissionIntake);
  } catch (error) {
    return finishWorkspaceDatabaseClose(
      ledger,
      { ok: false, error },
      (owner) => owner.close(),
      'Run operation and owned ledger close both failed',
    );
  }

  if (
    admissionIntake.work_item.id !== context.work_id ||
    admissionIntake.work_item.canonical_kind !== selection.kind ||
    admissionIntake.work_item.intent !== selection.intent ||
    admissionIntake.work_item.project_id !== selection.project ||
    /\p{Cc}/u.test(admissionIntake.native_session_handle)
  ) {
    return withWorkspaceDatabaseClose(
      ledger,
      () => fail('GAP-VIDA-RUN-CONTEXT-001', 'Intake identity differs from current configured work.'),
      (owner) => owner.close(),
      'Run validation and owned ledger close both failed',
    );
  }

  readRunLedger(ledger, () => {
    ledger.hostState.recordAdmissionAttempt(context.work_id, context.attempt, {
      workItem: admissionIntake.work_item,
      nativeSessionHandle: admissionIntake.native_session_handle,
      context,
      scopePath: admissionIntake.scope_path,
      acceptancePath: admissionIntake.acceptance_path,
    });
  });

  return admissionIntake;
}

function workflowSourcePaths(
  values: StandardRunOptions,
  admittedSource: RunSourceSnapshot | null,
  storedScope: RunSourceSnapshot | null | undefined,
) {
  return values.scope_paths.length > 0
    ? values.scope_paths
    : (admittedSource?.entries.map((entry) => entry.path) ?? storedScope?.entries.map((entry) => entry.path) ?? []);
}

function readWorkflowSource({
  values,
  ledger,
  context,
  admissionIdentity,
  reportValue,
  parseSessionBridgeObservation,
  snapshotAdmittedTaskSources,
  currentJournal,
  admittedSource,
}: Pick<
  DeliveredReviewRun,
  'values' | 'ledger' | 'context' | 'admissionIdentity' | 'reportValue' | 'parseSessionBridgeObservation'
> & {
  snapshotAdmittedTaskSources: typeof import('../src/orchestration/scoped-source-snapshot.ts').snapshotAdmittedTaskSources;
  currentJournal: RunSessionJournal | null;
  admittedSource: RunSourceSnapshot | null;
}) {
  const scopePaths = workflowSourcePaths(values, admittedSource, currentJournal?.state.source_scope);
  const workflowHost = ledger.hostState.readHostStateSnapshot(admissionIdentity);
  const workflowWork = workflowHost.work;
  requireRunValue(workflowWork, 'Current admitted Work is unavailable for workflow execution.');

  if (!isLifecycleRisk(workflowWork.lifecycle.risk))
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Current admitted Work lifecycle risk is unavailable.');
  const lifecycleRisk = workflowWork.lifecycle.risk;
  const reportObservation = values.report ? parseSessionBridgeObservation(reportValue) : null;

  const writerReport = currentWriterReport(currentJournal, reportObservation, values, context.attempt);

  const capturedWriterSource = writerReport
    ? ledger.hostState.readTaskSourceWriterReport(admissionIdentity, writerReport)
    : null;

  if (
    capturedWriterSource &&
    canonicalJsonDigest([...scopePaths].sort()) !==
      canonicalJsonDigest(capturedWriterSource.source.entries.map((entry) => entry.path))
  )
    fail('GAP-VIDA-RUN-EXECUTION-001', 'TaskSource writer report differs from the issued Source scope.');

  const sourceSnapshot =
    capturedWriterSource?.source ??
    (scopePaths.length > 0
      ? snapshotAdmittedTaskSources({
          store: ledger.hostState,
          host: workflowHost,
          canonicalHostRoot: values.project_root,
          paths: scopePaths,
          attempt: context.attempt,
        })
      : null);

  if (admittedSource && sourceSnapshot?.digest !== admittedSource.digest)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Accepted source scope changed before workflow start.');

  return {
    workflowHost,
    workflowWork,
    lifecycleRisk,
    reportObservation,
    writerReport,
    capturedWriterSource,
    sourceSnapshot,
  };
}

function parseReplacementSummary(summary: string) {
  let output: unknown;

  try {
    output = parseRunJsonUnknown(summary);
  } catch {
    fail('GAP-VIDA-RUN-REPORT-001', 'Replacement research summary must be structured JSON.');
  }

  if (!isRecord(output)) fail('GAP-VIDA-RUN-REPORT-001', 'Replacement research output differs from required scope.');

  return output;
}

function assertReplacementOutput(
  replacementReport: RunSessionObservation,
  boundWork: import('../src/host-state.ts').WorkState,
  researchObservationOutputContract: typeof import('../src/orchestration/observed-research-result.ts').researchObservationOutputContract,
) {
  const parsedOutput = parseReplacementSummary(replacementReport.summary);
  const required = researchObservationOutputContract.required_fields;

  if (
    parsedOutput.schema !== researchObservationOutputContract.summary_json_schema ||
    Object.keys(parsedOutput).length !== required.length ||
    required.some((key) => !Object.hasOwn(parsedOutput, key)) ||
    !Array.isArray(parsedOutput.source_refs) ||
    !parsedOutput.source_refs.every(isResearchSourceReference) ||
    canonicalJsonDigest(parsedOutput.source_refs.map((entry) => entry.source_id).sort()) !==
      canonicalJsonDigest([...replacementReport.evidence_refs].sort()) ||
    !isStringArray(parsedOutput.ac_ids) ||
    canonicalJsonDigest([...parsedOutput.ac_ids].sort()) !== canonicalJsonDigest([...boundWork.binding.ac_ids].sort())
  )
    fail('GAP-VIDA-RUN-REPORT-001', 'Replacement research output differs from required scope.');
}

type WorkflowBridgeArgs = Parameters<
  (typeof import('../src/orchestration/mastra-session-bridge.ts'))['MastraSessionBridge']['open']
>[0];

function readWorkflowContinuation(
  store: RunLedger['hostState'],
  identity: AdmittedRun['admissionIdentity'],
  attempt: number,
) {
  const view = store.readConfiguredFrontierRecoveryView(identity, attempt);
  const initial = store.readInitialSourceContinuationReceipt(identity, attempt);

  if (initial && view) fail('GAP-VIDA-RUN-CONTEXT-001', 'Multiple Host producer continuation receipts are ambiguous.');

  if (initial) {
    return {
      kind: 'initial' as const,
      receipt: initial,
      rebind: store.readInitialSourceFrontierCodeRebindReceipt(identity, attempt, initial.continuation_id),
      recovery: store.readCompletedSourceReportRecoveryReceipt(identity, attempt),
    };
  }

  if (view) return { kind: 'configured' as const, receipt: view.original, history: view.runtimeCodeContinuations };

  return null;
}

type WorkflowContinuation = ReturnType<typeof readWorkflowContinuation>;

function bindWorkflowBridge(
  args: WorkflowBridgeArgs,
  identity: AdmittedRun['admissionIdentity'],
  journal: SourceJournal | null,
  continuation: WorkflowContinuation,
  sessionBridgeRunId: typeof import('../src/orchestration/mastra-session-bridge-contract.ts').sessionBridgeRunId,
) {
  const correction = journal?.state.corrective_execution;
  const { context, workspaceId, workflowId } = args;

  const expectedRunId =
    continuation?.receipt.prior_work.execution.run_id ??
    correction?.engine_run_id ??
    sessionBridgeRunId(workspaceId, context, workflowId);

  if (journal && journal.state.run_id !== expectedRunId)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'The persisted attempt differs from the current launcher context.');

  const bridgeArgs = { ...args };

  if (correction) bridgeArgs.correctiveExecution = correction;

  if (continuation?.kind === 'configured') bridgeArgs.configuredFrontier = { identity, attempt: context.attempt };

  if (continuation?.kind === 'initial') bridgeArgs.initialSourceContinuation = { identity, attempt: context.attempt };

  return { bridgeArgs, expectedRunId };
}

async function readWorkflowEngine(
  binding: WorkflowBridgeArgs & { runId: string },
  continuation: WorkflowContinuation,
  host: import('../src/host-state.ts').HostStateSnapshot,
  journal: SourceJournal | null,
) {
  const engine = await import('../src/orchestration/session-engine-snapshot.ts');

  if (!continuation) return engine.readSessionEngineSnapshot(binding);

  if (continuation.kind === 'configured')
    return engine.readConfiguredContinuationSessionEngineSnapshot(binding, continuation.receipt, continuation.history);

  const { receipt, rebind, recovery } = continuation;

  if (!host.work || !journal || binding.context.scope_digest !== receipt.request.currentSourceScope.digest)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Initial Source receipt no longer binds the active Work and Journal.');

  const { validateInitialSourceContinuationLineage } =
    await import('../src/orchestration/admitted-development-packet.ts');

  validateInitialSourceContinuationLineage(
    host.work,
    receipt,
    journal.state,
    rebind,
    recovery,
    host.runtimeCodeContinuations,
  );

  return requireRunData(
    engine.readInitialSourceContinuationSessionEngineSnapshot(binding, receipt, journal, host, rebind, recovery),
    'The receipt-bound retained Mastra run is missing.',
  );
}

async function prepareWorkflowSnapshot(
  requiresPrepared: boolean,
  openBridge: () => Promise<RunSessionBridge>,
  source: RunSourceSnapshot | null,
) {
  if (requiresPrepared) fail('GAP-VIDA-RUN-CONTEXT-001', 'The Mastra run has not been prepared.');

  return requireRunData(await (await openBridge()).start(source), 'Prepared Mastra snapshot is unavailable.');
}

function readProducerJournal(
  ledger: RunLedger,
  context: AdmittedRun['context'],
  storedScope: RunSourceSnapshot | null | undefined,
  sourceSnapshot: RunSourceSnapshot | null,
) {
  const journal = requireRunData(
    ledger.resume(context.work_id, context.attempt),
    'Current producer journal is unavailable.',
  );

  const pendingSourceEffect = journal.state.items.some(
    (item) => item.host_reservation && item.issue_id && item.observation === null,
  );

  const retainedSource =
    pendingSourceEffect && storedScope?.digest !== sourceSnapshot?.digest ? storedScope : sourceSnapshot;

  if (journal.state.source_scope && journal.state.source_scope.digest !== retainedSource?.digest)
    fail('GAP-VIDA-RUN-CONTEXT-001', 'Current producer journal source differs from the prepared scope.');

  return journal;
}

function assertRunJournalVersion(journal: SourceJournal, values: StandardRunOptions, message: string) {
  if (
    journal.version.revision !== Number(values.expected_revision) ||
    journal.version.digest !== values.expected_digest
  )
    fail('GAP-VIDA-RUN-CONTEXT-001', message);
}

type WaveRun = Pick<AdmittedRun, 'values' | 'config' | 'ledger' | 'context'> & {
  projectId: string;
  configDigest: string;
};

type ResearchBindings = Map<string, readonly import('../src/research-decision.ts').InstructionBinding[]>;

async function reconcileWave(
  { values, ledger, context, projectId, configDigest }: WaveRun,
  journal: SourceJournal,
  proof: string,
  eligible: boolean,
) {
  if (!eligible) fail('GAP-VIDA-RUN-EXECUTION-001', 'No unissued native host attempt is eligible for reconciliation.');

  const { readAdmittedSessionExecutionContext } = await import('../src/orchestration/admitted-session-execution.ts');

  const { reconcileUnissuedLocalSessionAction } = await import('../src/orchestration/local-session-reconciliation.ts');

  const execution = readAdmittedSessionExecutionContext(
    values.project_root,
    ledger.hostState,
    projectId,
    context.work_id,
  );

  const relativeProof = path.relative(values.project_root, proof).split(path.sep).join('/');
  await reconcileUnissuedLocalSessionAction({
    root: values.project_root,
    proofPath: relativeProof,
    store: ledger.hostState,
    identity: execution.identity,
    journal,
    configDigest,
  });
}

async function assertWaveIssueAllowed(
  { values, config, ledger, context }: WaveRun,
  journal: SourceJournal,
  initialSourceContinuation: boolean,
  reconciliationRequired: boolean,
) {
  if (initialSourceContinuation && journal.state.items.some(isIssuedWithoutObservation))
    fail(
      'GAP-VIDA-RUN-EXECUTION-001',
      'Initial Source continuation has an issued action with unknown outcome; automatic reissue is forbidden.',
    );

  if (reconciliationRequired)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Native host attempt requires explicit reconciliation before issue.');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');

  const { assertAdmittedRuntimeCodeCurrent } = await import('../src/orchestration/admitted-session-execution.ts');

  const project = loadProjectSetContext(values.project_root, config, config.repository.repository_id, values.projects);

  try {
    assertAdmittedRuntimeCodeCurrent(values.project_root, ledger.hostState, {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: context.work_id,
    });
  } catch {
    fail(
      'GAP-VIDA-RUN-CONTEXT-001',
      'Admitted runtime code changed; an exact forward-bound rebind is required before issue.',
    );
  }
}

function researchRecoveryIds(config: RunConfig, journal: SourceJournal) {
  if (!journal.state.items.some((item) => item.issue_id !== null)) return null;
  const ids = new Set<string>();

  for (const { request } of journal.state.items) {
    const stage = config.workflows[request.workflow_id]?.stages.find((candidate) => candidate.id === request.stage_id);

    if (isResearchOutputStage(stage)) ids.add(request.action_id);
  }

  return ids.size ? ids : null;
}

function recoverResearchJournal({ ledger, context }: WaveRun, journal: SourceJournal) {
  if (journal.state.research_wave_exposure === 'possible')
    fail(
      'GAP-VIDA-RUN-EXECUTION-001',
      'Research batch exposure may already have occurred; report or reconcile the existing issue before any retry.',
    );

  if (journal.state.research_wave_exposure === undefined)
    journal = ledger.beginLegacyResearchPreparationRecovery(context.work_id, context.attempt, journal.version);

  if (journal.state.research_wave_exposure !== 'preparing' || journal.state.items.some(isResearchPreparationUnsafe))
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Research preparation is not safely resumable for the current wave.');

  return journal;
}

async function activateResearchWave(
  { values, config, ledger, context, projectId }: WaveRun,
  journal: SourceJournal,
  researchBindings: ResearchBindings,
  wave:
    | { kind: 'recover'; ids: ReadonlySet<string> }
    | { kind: 'issue'; stages: readonly { id: string; produces: readonly string[] }[] },
) {
  const { readAdmittedSessionExecutionContext } = await import('../src/orchestration/admitted-session-execution.ts');
  const { issueObservedResearchActivation } = await import('../src/orchestration/observed-research-activation.ts');

  const recovery =
    wave.kind === 'recover'
      ? {
          currentObservedResearchBinding: (await import('../src/orchestration/observed-research-binding.ts'))
            .currentObservedResearchBinding,
          applyInstructionActivationUseWriteAsync: (await import('../src/research-decision.ts'))
            .applyInstructionActivationUseWriteAsync,
        }
      : null;

  const execution = readAdmittedSessionExecutionContext(
    values.project_root,
    ledger.hostState,
    projectId,
    context.work_id,
  );

  const selected = journal.state.items.filter(({ request }) =>
    wave.kind === 'recover'
      ? wave.ids.has(request.action_id)
      : wave.stages.some((stage) => isResearchOutputForStage(stage, request.stage_id)),
  );

  // Preparation reserves and persists one use at a time. Only the last reservation
  // can be incomplete. Earlier uses are verified as immutable prefixes by issueObservedResearchActivation.
  const lastReserved = selected.findLast((item) => item.research_activation);

  for (const item of selected) {
    if (recovery && item === lastReserved && item.research_activation) {
      const { currentObservedResearchBinding, applyInstructionActivationUseWriteAsync } = recovery;

      const bindingInput = {
        repositoryRoot: values.project_root,
        ledger,
        identity: execution.identity,
        workId: context.work_id,
        attempt: context.attempt,
        actionId: item.request.action_id,
      };

      const binding = currentObservedResearchBinding(bindingInput);
      await applyInstructionActivationUseWriteAsync({
        root: values.project_root,
        use: item.research_activation.use,
        plan: item.research_activation.plan,
        binding,
        host_state: ledger.hostState,
        readCurrent: () => currentObservedResearchBinding(bindingInput),
      });
    }

    const activated = await issueObservedResearchActivation({
      repositoryRoot: values.project_root,
      config,
      ledger,
      identity: execution.identity,
      journal,
      actionId: item.request.action_id,
    });

    journal = activated.journal;
    researchBindings.set(item.request.action_id, activated.bindings);
  }

  return journal;
}

type WaveActions = ReturnType<DeliveredReviewRun['sessionActionsForWave']>;

async function reserveSourceWriter(
  { values, config, ledger, context, projectId, configDigest }: WaveRun,
  journal: SourceJournal,
  writers: WaveActions,
  sourceSnapshot: RunSourceSnapshot | null,
): Promise<RunWorkflowSessionReservations> {
  if (writers.length !== 1 || !sourceSnapshot)
    fail('GAP-VIDA-RUN-EXECUTION-001', 'Source-writing wave needs one admitted exact-path scope.');
  const writerAction = requireRunData(writers[0], 'Mastra source writer action is missing.');

  const writerRequest = journal.state.items.find((item) => item.request.action_id === writerAction.action_id)?.request;

  if (!writerRequest) fail('GAP-VIDA-RUN-EXECUTION-001', 'Mastra source action is missing.');
  const { loadProjectSetContext } = await import('../src/config/project-context.ts');

  const projectContext = loadProjectSetContext(values.project_root, config, config.repository.repository_id, [
    projectId,
  ]);

  const writerIdentity = {
    repository_id: projectContext.repository_id,
    project_ids: projectContext.project_ids,
    integrations_digest: projectContext.integrations_digest,
    work_id: context.work_id,
  };

  const beforeWriter = ledger.hostState.readHostStateSnapshot(writerIdentity);
  const writerWork = requireRunData(beforeWriter.work, 'Mastra source writer Work is missing.');
  const writerLease = requireRunData(writerWork.lease, 'Mastra source writer lease is unavailable.');

  const writerWorkVersion = requireRunData(beforeWriter.workVersion, 'Mastra source writer Work version is missing.');

  const writerLedgerVersion = requireRunData(
    beforeWriter.ledgerVersion,
    'Mastra source writer Ledger version is missing.',
  );

  const { acquireLocalSourceWriterLease } = await import('../src/orchestration/local-work-admission.ts');
  acquireLocalSourceWriterLease({
    repositoryRoot: values.project_root,
    config,
    store: ledger.hostState,
    identity: writerIdentity,
    nativeSessionHandle: writerLease.thread_id,
    stageId: writerRequest.stage_id,
    assignmentIndex: writerRequest.assignment_index,
    expectedWork: writerWorkVersion,
    expectedLedger: writerLedgerVersion,
    expectedSessionJournal: { attempt: context.attempt, version: journal.version },
  });

  const { openAdmittedSessionExecution } = await import('../src/orchestration/admitted-session-execution.ts');

  const { prepareWorkflowExecution, reserveWorkflowAssignmentForSession } = await import('../src/runtime-kernel.ts');

  const execution = await openAdmittedSessionExecution(
    values.project_root,
    ledger.hostState,
    projectId,
    context.work_id,
  );

  const capability = requireRunData(
    execution.composition.workflowExecutionCapability,
    'Workflow execution capability is missing.',
  );

  const prepared = await prepareWorkflowExecution(capability, {
    repositoryRoot: values.project_root,
    configDigest,
    teamId: values.team,
    workItemId: context.work_id,
  });

  const reserved = await reserveWorkflowAssignmentForSession(capability, {
    repositoryRoot: values.project_root,
    configDigest,
    teamId: values.team,
    workflowId: values.workflow,
    stageId: writerRequest.stage_id,
    assignmentIndex: writerRequest.assignment_index,
    workItemId: context.work_id,
    workItemDigest: prepared.workItemDigest,
    workContextDigest: prepared.workContextDigest,
    input: { bindings_manifest_ref: writerRequest.bindings_manifest_ref },
  });

  return { [writerAction.action_id]: reserved };
}

async function writerPreparationGaps(journal: SourceJournal, actions: WaveActions) {
  if (!actions.some((action) => action.mutation_scope === 'repository_source')) return [];
  const previous = journal.state.completed.at(-1);

  if (!previous) return [];
  const { lifecyclePreparationObservationSchema } = await import('../src/orchestration/final-assurance.ts');

  return previous.items.flatMap(({ request, observation }) => {
    if (request.stage_id !== 'review_source_prewrite' || observation?.status !== 'reported_complete') return [];
    const { action_id, role } = request;

    const kind =
      role === 'source-planner' ? 'source_plan' : role === 'security-prewriter' ? 'implementation_policy' : null;

    let report;

    try {
      report = lifecyclePreparationObservationSchema.parse(JSON.parse(observation.summary));
    } catch {
      return [];
    }

    return report.kind === kind && report.status === 'gap' ? [{ action_id, role, gaps: report.gaps }] : [];
  });
}

async function waveProgress(
  journal: SourceJournal,
  actions: WaveActions,
  requiresReconciliation: boolean,
  terminal: boolean,
) {
  const exposure = journal.state.research_wave_exposure;
  const status = requiresReconciliation ? 'reconciliation_required' : terminal ? 'complete' : journal.resume_status;
  const gaps = status === 'ready' ? await writerPreparationGaps(journal, actions) : [];
  const resumeStatus = gaps.length ? 'blocked' : status;

  return {
    resumeStatus,
    gaps,
    preparationStatus:
      exposure === 'preparing' ? 'preparation_incomplete' : exposure === 'possible' ? 'exposure_possible' : null,
    canOfferActions: resumeStatus === 'ready',
    actionStatuses: journal.state.items.map((item) => ({
      action_id: item.request.action_id,
      status:
        item.issue_id === null
          ? 'unissued'
          : item.observation !== null
            ? 'reported'
            : exposure === 'preparing'
              ? 'research_preparation_incomplete'
              : 'issued_outcome_uncertain',
    })),
  };
}

async function waveSynthesisCatalog({ values, config, ledger, context, projectId }: WaveRun, journal: SourceJournal) {
  const { admittedResearchResultsForSynthesis, synthesisSourceCatalog } =
    await import('../src/orchestration/observed-synthesis-result.ts');

  const { loadProjectSetContext } = await import('../src/config/project-context.ts');

  const project = loadProjectSetContext(values.project_root, config, config.repository.repository_id, [projectId]);

  const host = ledger.hostState.readHostStateSnapshot({
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: context.work_id,
  });

  return synthesisSourceCatalog(
    admittedResearchResultsForSynthesis({
      repositoryRoot: values.project_root,
      config,
      journal,
      work: requireRunData(host.work, 'Synthesis Host Work is unavailable.'),
      workflowId: values.workflow,
    }),
  );
}

export async function run(args: string[] = process.argv.slice(2)) {
  const special = selectSpecialRun(args);

  if (special?.unpinned) return special.execute();

  if (!isBunRuntime) {
    const { runPinnedBun } = await import('./bun.ts');

    return runPinnedBun([fileURLToPath(import.meta.url), ...args], {
      root: bundleRoot,
      cwd: bundleRoot,
    });
  }

  if (special) return special.execute();

  const { assertAdmittedRuntimeCodeCurrent } = await import('../src/orchestration/admitted-session-execution.ts');
  const { values, config, configDigest, initialization, selector } = await initializeRun(args);

  if (values.task_source_operation) return runTaskSourceOperation(values, initialization);

  assertStandardRunOptions(values);

  return runStandardWorkflow({
    values,
    config,
    configDigest,
    initialization,
    selector,
    assertAdmittedRuntimeCodeCurrent,
  });
}

type StandardRun = Omit<Awaited<ReturnType<typeof initializeRun>>, 'values'> &
  Pick<AdmittedRun, 'values' | 'assertAdmittedRuntimeCodeCurrent'>;

async function runStandardWorkflow(input: StandardRun) {
  const { values, config, configDigest, initialization, selector } = input;
  const workflow = await selectRunWorkflow(values, config);
  const { pathProject, requestedIntake, selectionBase } = workflow;

  const continuation = values.continuation ? await readLocalContinuation(values.continuation) : null;

  if (continuation) {
    requireRunValue(requestedIntake, 'Requested local session intake is unavailable.');
    verifyContinuationIdentity(continuation, values.work_id, requestedIntake);
  }

  if (values.export_staged_witness) return exportStagedWitness(values, config, selectionBase, pathProject);

  if (values.recover_expired_lease) return recoverExpiredRunLease(values, config, selectionBase, pathProject);

  if (values.renew_lease) return renewRunLease(values, config);

  if (!values.inspect) {
    const { loadProjectSetContext } = await import('../src/config/project-context.ts');

    const project = loadProjectSetContext(values.project_root, config, config.repository.repository_id, [
        pathProject.project_id,
      ]),
      identity = {
        repository_id: project.repository_id,
        project_ids: project.project_ids,
        integrations_digest: project.integrations_digest,
        work_id: values.work_id,
      },
      prepared = await resolveExistingWorkPreparation({
        values,
        config,
        intake: requestedIntake,
        identity,
        attempt: Number(values.attempt),
        selection: { ...selectionBase, project: pathProject.project_id },
        configDigest,
        initializationStatus: initialization.workspace_binding_status,
      });

    if (prepared) return prepared;
  }

  if (shouldAdvanceCutoff(values)) await advanceCutoff(selector, values);

  return runSelectedSession(input, workflow, continuation);
}

async function runSelectedSession(
  input: StandardRun,
  workflow: Awaited<ReturnType<typeof selectRunWorkflow>>,
  continuation: Awaited<ReturnType<typeof readLocalContinuation>> | null,
) {
  const { values, config, configDigest, initialization, selector, assertAdmittedRuntimeCodeCurrent } = input;
  const { pathProject, selectionBase, activeWorkflow, workflowWorkItemSchema } = workflow;

  const { parseSessionBridgeObservation, sessionBridgeRunId } =
    await import('../src/orchestration/mastra-session-bridge-contract.ts');

  const { configuredContextForStage } = await import('../src/orchestration/configured-context.ts');
  const { openConfiguredMastraSessionLedger } = await import('../src/orchestration/persistent-session-handoff.ts');
  const { sessionActionsForWave } = await import('../src/orchestration/session-handoff.ts');
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');

  const { snapshotAdmittedTaskSources, snapshotDeclaredSources } =
    await import('../src/orchestration/scoped-source-snapshot.ts');

  const { compareScopedSourceSnapshots } = await import('../src/orchestration/scoped-source-snapshot-comparison.ts');

  const scopeDigest = requireOption(values.scope_digest, '--scope-digest');
  /** @type {import('../src/orchestration/session-handoff.ts').SessionHandoffContext} */

  const context: import('../src/orchestration/session-handoff.ts').SessionHandoffContext = {
    work_id: values.work_id,
    attempt: Number(values.attempt),
    scope_digest: scopeDigest,
  };

  const selection = { ...selectionBase, project: pathProject.project_id };
  const reportValue = values.report ? readBoundedReport(values.report) : undefined;

  const ledger = values.inspect
    ? openConfiguredMastraSessionLedger(values.project_root, { config })
    : openConfiguredMastraSessionLedger(values.project_root);

  if (!ledger) {
    const { loadProjectSetContext } = await import('../src/config/project-context.ts');
    const { inspectLocalSessionSnapshot } = await import('../src/orchestration/inspect-local-session.ts');

    const project = loadProjectSetContext(
      values.project_root,
      config,
      config.repository.repository_id,
      values.projects,
    );

    return inspectLocalSessionSnapshot(
      {
        repositoryRoot: values.project_root,
        config,
        projectIds: project.project_ids,
        integrationsDigest: project.integrations_digest,
        workId: context.work_id,
        attempt: context.attempt,
      },
      initialization.workspace_id,
      null,
    );
  }

  const retrieveExistingReport = async () => {
    if (!isRecord(reportValue) || reportValue.schema !== 'VidaSessionObservation/v1') return null;
    let response;

    try {
      const observation = parseSessionBridgeObservation(reportValue);
      const { loadProjectSetContext } = await import('../src/config/project-context.ts');
      const retrieved = retrieveRunReport(ledger, context, observation);

      if (retrieved) {
        const { snapshot: recorded } = retrieved;

        const project = loadProjectSetContext(
          values.project_root,
          config,
          config.repository.repository_id,
          values.projects,
        );

        const host = ledger.hostState.readHostStateSnapshot({
          repository_id: project.repository_id,
          project_ids: project.project_ids,
          integrations_digest: project.integrations_digest,
          work_id: context.work_id,
        });

        assertReportBinding(host.work, retrieved, values.workflow, context.scope_digest, configDigest);
        const correctiveExecution = recorded.state.corrective_execution ?? undefined;

        const researchSynthesis = await recoverTerminalSynthesisForReport(
          {
            repositoryRoot: values.project_root,
            config,
            selection,
            context,
            workflowId: values.workflow,
            runId:
              correctiveExecution?.engine_run_id ??
              sessionBridgeRunId(initialization.workspace_id, context, values.workflow),
            correctiveExecution,
          },
          recorded,
          host.work,
        );

        response = retrievedReportResponse(recorded, observation, values.workflow, initialization, researchSynthesis);
      }
    } catch (error) {
      return finishWorkspaceDatabaseClose(
        ledger,
        { ok: false, error: error },
        (owner) => owner.close(),
        'Run operation and owned ledger close both failed',
      );
    }

    if (response) {
      ledger.close();

      return response;
    }

    return null;
  };

  const existingReport = await retrieveExistingReport();

  if (existingReport) return existingReport;

  const readAdmission = async () => {
    try {
      const { loadProjectSetContext } = await import('../src/config/project-context.ts');

      const admissionProject = loadProjectSetContext(
        values.project_root,
        config,
        config.repository.repository_id,
        values.projects,
      );

      const admissionIdentity = {
        repository_id: admissionProject.repository_id,
        project_ids: admissionProject.project_ids,
        integrations_digest: admissionProject.integrations_digest,
        work_id: context.work_id,
      };

      const admissionHost = ledger.hostState.readHostStateSnapshot(admissionIdentity);
      const continuationLookup = ledger.hostState.readDeliveredWorkContinuation(admissionIdentity, context.attempt);

      return { admissionProject, admissionIdentity, admissionHost, continuationLookup };
    } catch (error) {
      return finishWorkspaceDatabaseClose(
        ledger,
        { ok: false, error: error },
        (owner) => owner.close(),
        'Run operation and owned ledger close both failed',
      );
    }
  };

  const { admissionProject, admissionIdentity, admissionHost, continuationLookup } = await readAdmission();

  if (continuationLookup?.receipt.request.action.kind === 'configured_frontier') {
    const runPrewriter = async () => {
      let prewriterCloseOutcome: RunLedgerCloseOutcome = { ok: true, value: undefined };

      try {
        const admissionWork = requireHostWork(
          admissionHost,
          'Delivered prewriter continuation has no current Host work.',
        );

        const intake = assertAdmittedRuntimeCodeCurrent(values.project_root, ledger.hostState, admissionIdentity);

        if (values.prepare_assurance || values.correct || values.reconcile)
          fail('GAP-VIDA-RUN-CONTEXT-001', 'The current prewriter wave must finish before dependent execution.');
        let current = continuationLookup;
        const expected = expectedDeliveryVersion(values, current, 'Delivered prewriter Journal version is stale.');

        const snapshotSource = () => {
          const effectiveScope = current.receipt.request.currentSourceScope;

          const sourcePaths = effectiveScope.entries.map((entry) => entry.path);
          const owner = admissionWork.lease?.thread_id;

          if (!owner) fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered prewriter has no original owner lease.');

          const source = ledger.hostState.snapshotCurrentTaskSourceSources(
            admissionIdentity,
            owner,
            sourcePaths,
            context.attempt,
          );

          if (source.digest !== effectiveScope.digest || source.digest !== context.scope_digest)
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered prewriter current Source differs.');

          return source;
        };

        const source = snapshotSource();

        const preparePacket = async () => {
          const { buildAdmittedDevelopmentPacket } =
            await import('../src/orchestration/admitted-development-packet.ts');

          const currentLedger = ledger.resume(context.work_id, context.attempt);

          if (
            !currentLedger ||
            currentLedger.version.revision !== current.journal.version.revision ||
            currentLedger.version.digest !== current.journal.version.digest
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered prewriter Journal changed before packet construction.');
          const continuedWorkItem = workflowWorkItemSchema.parse(intake.work_item);

          return buildAdmittedDevelopmentPacket({
            repositoryRoot: values.project_root,
            config,
            host: admissionHost,
            sourceStore: ledger.hostState,
            ledger: currentLedger,
            workItem: continuedWorkItem,
            selection,
            configuredContext: configuredContextForStage(
              values.project_root,
              config,
              values.workflow,
              current.item.request.stage_id,
              context,
            ),
          });
        };

        const packet = await preparePacket();
        let status = 'continuation_prewrite_ready';
        let issuedNow = false;

        const reportPrewriter = () => {
          const observed = parseSessionBridgeObservation(reportValue);
          const issued = current.items.find((item) => item.request.action_id === observed.action_id);

          if (!issued && ledger.hostState.findArchivedReportedObservation(context.work_id, context.attempt, observed))
            return {
              schema: 'VidaAgentRunResult/v1',
              status: 'archived_report_retained',
              state_version: current.journal.version,
              accepted_result: false,
              runtime_accepted: false,
              issued_actions: [],
              next_actions: [],
            };

          if (!issued?.issue_id || issued.issue_id !== observed.issue_id)
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Prewriter report has no matching retained issuance.');
          requireRunValue(expected, 'Prewriter report has no expected Journal version.');
          ledger.report(context.work_id, context.attempt, expected, observed, source);
          const updated = ledger.hostState.readDeliveredWorkContinuation(admissionIdentity, context.attempt);
          requireRunValue(updated, 'Delivered prewriter continuation disappeared after report.');
          current = updated;
          status = 'continuation_prewrite_reported';

          return undefined;
        };

        const advancePrewriter = () => {
          if (values.report) return reportPrewriter();

          if (values.issue_wave && current.action_status === 'unissued') {
            requireRunValue(expected, 'Prewriter issue has no expected Journal version.');
            ledger.issueWave(context.work_id, context.attempt, expected);
            const updated = ledger.hostState.readDeliveredWorkContinuation(admissionIdentity, context.attempt);
            requireRunValue(updated, 'Delivered prewriter continuation disappeared after issue.');
            current = updated;
            status = 'issued';
            issuedNow = true;
          } else if (current.action_status === 'issued') status = 'wave_retrieved';
          else if (current.action_status === 'reported') status = 'continuation_prewrite_reported';

          return undefined;
        };

        const archived = advancePrewriter();

        if (archived) return archived;
        const wave = current.items[0]?.request.wave_index;

        const actions =
          wave === undefined
            ? []
            : sessionActionsForWave(
                config,
                selection,
                context,
                values.workflow,
                wave,
                [],
                undefined,
                admissionWork.lifecycle.risk,
              );
        /** @param {import('../src/host-state.ts').DeliveredWorkContinuationLookup['items'][number]} item */

        const describe = (item: import('../src/host-state.ts').DeliveredWorkContinuationLookup['items'][number]) => {
          const action = actions.find((candidate) => candidate.action_id === item.request.action_id);

          if (
            !action ||
            action.stage_id !== 'review_source_prewrite' ||
            action.resolved_profile.tools_policy.source_write
          )
            fail('GAP-VIDA-RUN-CONTEXT-001', 'Delivered prewriter is not a current read-only configured action.');

          const described = {
            request: item.request,
            action,
            development_packet: packet,
            configured_context: configuredContextForStage(
              values.project_root,
              config,
              values.workflow,
              item.request.stage_id,
              context,
            ),
          };

          if (item.issue_id)
            Object.assign(described, { issue_id: item.issue_id, logical_action_id: item.request.action_id });

          return described;
        };

        const resumePrewriter = async () => {
          const observations = current.items.map((item) => {
            const observation = item.observation;
            requireReportedCompleteObservation(observation);

            return observation;
          });

          const { MastraSessionBridge } = await import('../src/orchestration/mastra-session-bridge.ts');

          const bridge = await MastraSessionBridge.open({
            repositoryRoot: values.project_root,
            config,
            selection,
            context,
            workflowId: values.workflow,
            workspaceId: initialization.workspace_id,
            ledger,
            projectIds: admissionProject.project_ids,
            lifecycleRisk: admissionWork.lifecycle.risk,
            configuredFrontier: { identity: admissionIdentity, attempt: context.attempt },
          });

          const resumed = await withWorkspaceDatabaseCloseAsync(
            bridge,
            () => {
              const prewriterStepId = current.journal.state.step_id;
              requireRunValue(prewriterStepId, 'Reported delivered prewriter has no retained step identifier.');

              return bridge.resume(prewriterStepId, observations, source);
            },
            (owner) => owner.close(),
            'Prewriter resume and owned bridge close both failed',
          );

          const resumedLedger = ledger.resume(context.work_id, context.attempt);
          requireRunValue(resumedLedger, 'Delivered prewriter Journal disappeared after resume.');
          const nextWave = resumed.requests[0]?.wave_index;

          const nextActions =
            nextWave === undefined
              ? []
              : sessionActionsForWave(
                  config,
                  selection,
                  context,
                  values.workflow,
                  nextWave,
                  [],
                  undefined,
                  admissionWork.lifecycle.risk,
                );

          return {
            schema: 'VidaAgentRunResult/v1',
            status: 'continuation_resumed',
            workflow: values.workflow,
            mastra_run_id: resumed.run_id,
            mastra_step_id: resumed.step_id,
            execution_status: resumed.status,
            state_version: resumedLedger.version,
            next_actions: resumed.requests.map((request) => ({
              request,
              action: nextActions.find((action) => action.action_id === request.action_id),
              development_packet: packet,
              configured_context: configuredContextForStage(
                values.project_root,
                config,
                values.workflow,
                request.stage_id,
                context,
              ),
            })),
            issued_actions: [],
            completed_observations: resumed.observations,
            accepted_result: false,
            runtime_accepted: false,
          };
        };

        if (!values.inspect && current.action_status === 'reported') return await resumePrewriter();
        const responseLedger = ledger.resume(context.work_id, context.attempt);
        requireRunValue(responseLedger, 'Delivered prewriter Journal is unavailable for response construction.');

        return {
          schema: 'VidaAgentRunResult/v1',
          status,
          workflow: values.workflow,
          mastra_run_id: current.journal.state.run_id,
          mastra_step_id: current.journal.state.step_id,
          execution_status: 'configured_prewrite',
          resume_status: responseLedger.resume_status,
          state_version: current.journal.version,
          continuation_id: current.receipt.continuation_id,
          source_snapshot_digest: source.digest,
          reconciliation_required: false,
          next_actions: current.items.filter((item) => item.issue_id === null).map(describe),
          issued_actions: current.items
            .filter(isIssuedWithoutObservation)
            .map((item) => describeUncertainIssuedAction(item, issuedNow, describe)),
          action_statuses: current.items.map((item, index) => ({
            action_id: item.request.action_id,
            status:
              current.item_statuses[index] === 'issued' ? 'issued_outcome_uncertain' : current.item_statuses[index],
          })),
          completed_observations: [
            ...current.journal.state.completed.flatMap((wave) => wave.items.map((item) => item.observation)),
            ...current.items.flatMap(observationList),
          ],
          accepted_result: false,
          runtime_accepted: false,
          initialization_status: initialization.workspace_binding_status,
        };
      } catch (error) {
        prewriterCloseOutcome = { ok: false, error };
        throw error;
      } finally {
        finishWorkspaceDatabaseClose(
          ledger,
          prewriterCloseOutcome,
          (owner) => owner.close(),
          'Run operation and owned ledger close both failed',
        );
      }
    };

    return runPrewriter();
  }

  const reviewContinuation = () => {
    if (continuationLookup) {
      const input = {
        continuationLookup,
        admissionHost,
        values,
        configDigest,
        context,
        config,
        selection,
        sessionActionsForWave,
        configuredContextForStage,
        ledger,
        admissionIdentity,
        initialization,
        reportValue,
        parseSessionBridgeObservation,
      };

      const bound = readRunLedger(
        ledger,
        () => bindDeliveredReview(input),
        'Run validation and owned ledger close both failed',
      );

      if (values.issue_wave || values.report || values.inspect || !(values.prepare_assurance || values.correct))
        return withWorkspaceDatabaseClose(
          ledger,
          () => deliveredReviewResponse(input, bound),
          (owner) => owner.close(),
          'Run operation and owned ledger close both failed',
        );
    }

    return null;
  };

  const review = reviewContinuation();

  if (review) return review;

  if (values.inspect) {
    return withWorkspaceDatabaseClose(
      ledger,
      () =>
        ledger.inspectSession({
          projectIds: admissionProject.project_ids,
          integrationsDigest: admissionProject.integrations_digest,
          workId: context.work_id,
          attempt: context.attempt,
        }),
      (owner) => owner.close(),
      'Run inspection and owned ledger close both failed',
    );
  }

  const routeAdmission = async () => {
    const finalJournal = readRunLedger(ledger, () =>
      ledger.hostState.readFinalAssurance(admissionIdentity, context.attempt),
    );

    if (values.prepare_assurance || (finalJournal && !values.correct)) {
      return {
        response: runFinalAssurance(
          { values, config, context, ledger, admissionIdentity, initialization, assertAdmittedRuntimeCodeCurrent },
          finalJournal,
          reportValue,
          pathProject.project_id,
        ),
      };
    }

    const admissionIntake = await recordRunAdmissionAttempt({ ledger, context, values }, selection, continuation);

    if (values.correct)
      return {
        response: runCorrection({
          values,
          config,
          context,
          ledger,
          admissionIdentity,
          initialization,
          assertAdmittedRuntimeCodeCurrent,
          correctionPath: values.correct,
        }),
      };

    return { admissionIntake };
  };

  const admission = await routeAdmission();

  if ('response' in admission) return admission.response;
  const { admissionIntake } = admission;

  const reconcileOwner = async () => {
    try {
      if (admissionHost.work?.lease && !ledger.resume(context.work_id, context.attempt)?.state.corrective_execution) {
        const { readAdmittedSessionIntake } = await import('../src/orchestration/admitted-session-execution.ts');
        const canonicalIntake = readAdmittedSessionIntake(values.project_root, ledger.hostState, admissionIdentity);

        const canonicalRef = admissionHost.work.artifacts.find(
          (artifact) => artifact.artifact_id === 'local-session-intake',
        );

        ledger.hostState.reconcileCompletedSourceOwnership({
          identity: admissionIdentity,
          nativeSessionHandle: canonicalIntake.native_session_handle,
          verifyCurrent: () => {
            if (
              !canonicalRef ||
              sha256Hex(
                requireSafeRepositoryAccess(values.project_root).readBytes(
                  canonicalRef.path,
                  'historical terminal ownership intake',
                ),
              ) !== canonicalRef.sha256
            )
              fail('GAP-VIDA-RUN-CONTEXT-001', 'Completed source ownership intake binding changed.');
          },
        });
      }
    } catch (error) {
      return finishWorkspaceDatabaseClose(
        ledger,
        { ok: false, error },
        (owner) => owner.close(),
        'Run operation and owned ledger close both failed',
      );
    }
  };

  await reconcileOwner();
  const resources: RunResources = { bridge: null };
  /**
   * @param {import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeRequest} request
   * @param {readonly string[]} [allowedChangedPaths]
   */

  const requireConfiguredContext = (
    request: import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeRequest,
    allowedChangedPaths: readonly string[] = [],
  ) => {
    const current = configuredContextForStage(values.project_root, config, values.workflow, request.stage_id, context);

    if ((current?.digest ?? undefined) === request.configured_context_digest) return current;
    const previous = request.configured_context_files;

    if (!current || !previous || allowedChangedPaths.length === 0)
      fail('GAP-VIDA-RUN-CONTEXT-001', 'Configured context changed before native action use.');
    const priorFiles = new Map(previous.map((entry) => [entry.path, entry.sha256]));

    const currentFiles = new Map(
      current.entries.filter((entry) => entry.sha256 !== null).map((entry) => [entry.location, entry.sha256]),
    );

    const changed = [...new Set([...priorFiles.keys(), ...currentFiles.keys()])].filter(
      (entry) => priorFiles.get(entry) !== currentFiles.get(entry),
    );

    if (changed.length === 0 || changed.some((entry) => !allowedChangedPaths.includes(entry)))
      fail('GAP-VIDA-RUN-CONTEXT-001', 'Configured context changed outside the admitted native output.');

    return current;
  };
  /**
   * @param {import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot} currentJournal
   * @param {boolean} [requireImplementation]
   * @param {import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeRequest | null} [pendingDeveloper]
   */

  const admittedEvidence = async (
    currentJournal: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot,
    requireImplementation: boolean = true,
    pendingDeveloper: import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeRequest | null = null,
  ) => {
    const { openAdmittedSessionExecution, readAdmittedSessionExecutionContext } =
      await import('../src/orchestration/admitted-session-execution.ts');

    const { buildAdmittedDevelopmentPacket } = await import('../src/orchestration/admitted-development-packet.ts');

    const { buildAdmittedImplementationResult } =
      await import('../src/orchestration/admitted-implementation-result.ts');

    const execution = requireImplementation
      ? await openAdmittedSessionExecution(
          values.project_root,
          ledger.hostState,
          pathProject.project_id,
          context.work_id,
        )
      : readAdmittedSessionExecutionContext(
          values.project_root,
          ledger.hostState,
          pathProject.project_id,
          context.work_id,
        );

    const host = ledger.hostState.readHostStateSnapshot(execution.identity);
    const work = host.work;
    requireRunValue(work, 'Admitted work is missing for evidence.');
    const selectedWorkflow = activeWorkflow;

    if (!selectedWorkflow) fail('GAP-VIDA-RUN-CONTEXT-001', 'Configured workflow is unavailable for evidence.');

    const developer = currentJournal.state.completed
      .flatMap((entry) => entry.items)
      .find((item) =>
        selectedWorkflow.stages.some((stage) => stage.id === item.request.stage_id && stage.kind === 'develop'),
      );

    const configuredContext = pendingDeveloper
      ? requireConfiguredContext(pendingDeveloper)
      : developer
        ? requireConfiguredContext(developer.request, developer.observation?.changed_paths ?? [])
        : null;

    const workItem = workflowWorkItemSchema.parse(execution.workItem);

    const captured = buildAdmittedDevelopmentPacket(
      {
        repositoryRoot: values.project_root,
        config,
        host,
        sourceStore: ledger.hostState,
        ledger: currentJournal,
        workItem,
        selection,
        configuredContext,
      },
      'capture',
    );

    const { packet, retained } = captured;

    let implementationResult: ReturnType<typeof buildAdmittedImplementationResult> | undefined;

    if (requireImplementation) {
      const implementationResultArguments = {
        repositoryRoot: values.project_root,
        config,
        packet,
        host,
        sourceStore: ledger.hostState,
        ledger: currentJournal,
      };

      if (retained) Object.assign(implementationResultArguments, { retainedWriter: retained.writer });

      implementationResult = buildAdmittedImplementationResult(implementationResultArguments);
    }

    const authority = requireImplementation
      ? 'composition' in execution
        ? execution.composition.deliveryEvidenceAuthority
        : fail('GAP-VIDA-RUN-EXECUTION-001', 'Admitted execution has no trusted delivery authority.')
      : undefined;

    return {
      packet,
      implementationResult,
      authority,
      host,
      retained,
    };
  };
  /**
   * @param {import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot} currentJournal
   * @param {Awaited<ReturnType<typeof admittedEvidence>>} evidence
   */

  const completedValidationReceipts = async (
    currentJournal: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot,
    evidence: Awaited<ReturnType<typeof admittedEvidence>>,
  ) => {
    const { issueObservedValidationReceipt } = await import('../src/orchestration/observed-validation.ts');
    const { createSessionActionProjector } = await import('../src/orchestration/session-handoff.ts');
    const currentWork = evidence.host.work;
    const implementationResult = evidence.implementationResult;
    const authority = evidence.authority;
    requireRunValue(currentWork, 'Completed validation requires admitted implementation and authority.');
    requireRunValue(implementationResult, 'Completed validation requires admitted implementation and authority.');
    requireRunValue(authority, 'Completed validation requires admitted implementation and authority.');
    const projector = createSessionActionProjector(config, selection, values.workflow, currentWork.lifecycle.risk);
    const correctiveExecution = optionalCorrectiveExecution(currentJournal.state.corrective_execution);
    const retained = evidence.retained;

    const expected = projector
      .executableWaveIndices(retained ? undefined : correctiveExecution?.stage_ids)
      .filter((index) => projector.waveHasStageKind(index, 'validate'))
      .flatMap((index) => {
        const focused = (action: ReturnType<typeof projector.actionsForWave>[number]) =>
          action.stage_kind === 'validate' && action.produces.includes('ValidationReceipt/v1');

        const current = projector.actionsForWave(context, index, [], correctiveExecution).filter(focused);

        if (!retained || !correctiveExecution) return current.map(({ action_id }) => ({ actionId: action_id }));

        return projector
          .actionsForWave(context, index, [])
          .filter(focused)
          .map((action) => {
            if (correctiveExecution.stage_ids.includes(action.stage_id)) {
              const selected = requireRunData(
                current.find(
                  ({ stage_id, assignment_index }) =>
                    stage_id === action.stage_id && assignment_index === action.assignment_index,
                ),
                'Current corrective validator is missing.',
              );

              return { actionId: selected.action_id };
            }

            const retainedValidation = requireRunData(
              retained.validations.find(
                ({ item }) =>
                  item.request.stage_id === action.stage_id &&
                  item.request.assignment_index === action.assignment_index,
              ),
              'Retained corrective validator is missing.',
            );

            return { actionId: retainedValidation.item.request.action_id, retainedValidation };
          });
      });

    const receipts = expected.map((entry) =>
      issueObservedValidationReceipt({
        repositoryRoot: values.project_root,
        config,
        packet: evidence.packet,
        implementationResult,
        journal: currentJournal,
        ...entry,
        authority,
        host: evidence.host,
        sourceStore: ledger.hostState,
      }),
    );

    if (
      new Set(receipts.map((receipt) => receipt.validator_role)).size !== expected.length ||
      receipts.some((receipt) => receipt.verdict !== 'pass')
    )
      fail('GAP-VIDA-RUN-EXECUTION-001', 'Configured validator receipts are incomplete or failed.');

    return receipts;
  };

  type TesterInput = Parameters<typeof import('../src/orchestration/observed-testing.ts').issueObservedTestReceipt>[0];

  const testerReceiptFor = async (
    journal: SourceJournal,
    evidence: Awaited<ReturnType<typeof admittedEvidence>>,
    implementationResult: TesterInput['implementationResult'],
    authority: TesterInput['authority'],
  ) => {
    const { issueObservedTestReceipt } = await import('../src/orchestration/observed-testing.ts');

    return issueObservedTestReceipt({
      repositoryRoot: values.project_root,
      config,
      packet: evidence.packet,
      implementationResult,
      journal,
      authority,
      host: evidence.host,
      sourceStore: ledger.hostState,
    });
  };

  /**
   * @param {import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot} currentJournal
   * @param {import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot} [evidenceJournal]
   */

  const preparedDelivery = async (
    currentJournal: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot,
    evidenceJournal: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot = currentJournal,
  ) => {
    const evidence = await admittedEvidence(evidenceJournal);
    const implementationResult = evidence.implementationResult;
    const authority = evidence.authority;
    requireRunValue(implementationResult, 'Prepared delivery requires current admitted implementation authority.');
    requireRunValue(authority, 'Prepared delivery requires current admitted implementation authority.');
    requireRunValue(evidence.host.work, 'Prepared delivery requires current admitted implementation authority.');
    const receipts = await completedValidationReceipts(evidenceJournal, evidence);

    const {
      instruction: testerInstruction,
      receipt: testReceipt,
      evidence: testerEvidence,
    } = await testerReceiptFor(evidenceJournal, evidence, implementationResult, authority);

    const { prepareObservedDeliveryInstruction } = await import('../src/orchestration/observed-delivery.ts');

    const instruction = prepareObservedDeliveryInstruction({
      repositoryRoot: values.project_root,
      config,
      packet: evidence.packet,
      implementationResult,
      journal: currentJournal,
      validationReceipts: receipts,
      testerInstruction,
      testReceipt,
      authority,
      host: evidence.host,
      sourceStore: ledger.hostState,
    });

    return { instruction, evidence: testerEvidence, validationReceipts: receipts, testReceipt };
  };
  /** @param {import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot} currentJournal */

  const normalizeObservedResearch = async (
    currentJournal: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot,
  ) => {
    const selectedWorkflow = activeWorkflow;

    if (!selectedWorkflow) fail('GAP-VIDA-RUN-CONTEXT-001', 'Configured workflow is unavailable for research.');

    const researchItems = currentJournal.state.items.filter(
      (item) =>
        item.observation?.status === 'reported_complete' &&
        selectedWorkflow.stages.some(
          (stage) =>
            stage.id === item.request.stage_id &&
            (stage.produces.includes('ResearchResult/v1') || stage.produces.includes('ResearchSynthesis/v1')),
        ),
    );

    if (researchItems.length === 0) return currentJournal;
    const { loadProjectSetContext } = await import('../src/config/project-context.ts');

    const capturedProject = loadProjectSetContext(values.project_root, config, config.repository.repository_id, [
      pathProject.project_id,
    ]);

    const capturedOwner = ledger.hostState.readHostStateSnapshot({
      repository_id: capturedProject.repository_id,
      project_ids: capturedProject.project_ids,
      integrations_digest: capturedProject.integrations_digest,
      work_id: context.work_id,
    });

    requireNoCompletedReadonlyRelease(capturedOwner.ledger?.operations, context.work_id);

    const { readAdmittedSessionExecutionContext } = await import('../src/orchestration/admitted-session-execution.ts');

    const { buildObservedResearchResult } = await import('../src/orchestration/observed-research-result.ts');

    const { admittedResearchResultsForSynthesis, buildObservedSynthesisResult } =
      await import('../src/orchestration/observed-synthesis-result.ts');

    const { currentObservedResearchBinding } = await import('../src/orchestration/observed-research-binding.ts');
    const { commitObservedResearchArtifact } = await import('../src/orchestration/observed-research-artifact.ts');

    const {
      prepareObservedResearchRecord,
      recordObservedResearchResultAsync,
      validateResearchResult,
      validateResearchSynthesis,
    } = await import('../src/research-decision.ts');

    const validators = { validateResearchResult, validateResearchSynthesis };

    const execution = readAdmittedSessionExecutionContext(
      values.project_root,
      ledger.hostState,
      pathProject.project_id,
      context.work_id,
    );

    const researchWorkItem = workflowWorkItemSchema.parse(execution.workItem);
    const access = requireSafeRepositoryAccess(values.project_root);

    for (const original of researchItems) {
      const { item, observation, issueId, activationUse } = requireObservedResearchItem(
        currentJournal,
        original.request.action_id,
      );

      const host = ledger.hostState.readHostStateSnapshot(execution.identity);
      requireRunValue(host.work, 'Observed research work is missing.');
      const researchWork = host.work;
      const selectedStage = selectedWorkflow.stages.find((stage) => stage.id === item.request.stage_id);

      const artifactSchema = selectedStage?.produces.includes('ResearchSynthesis/v1')
        ? 'ResearchSynthesis/v1'
        : 'ResearchResult/v1';

      if (verifiedResearchReplay(item, researchWork, artifactSchema, access, validators)) continue;

      const base = {
        config,
        observation,
        request: item.request,
        issueId,
        activationUse,
        work: researchWork,
        scopeBytes: access.readBytes(researchWork.contracts.scope.path, 'research accepted scope'),
        acceptanceBytes: access.readBytes(researchWork.contracts.acceptance.path, 'research accepted acceptance'),
        workItem: researchWorkItem,
      };

      const result =
        artifactSchema === 'ResearchSynthesis/v1'
          ? buildObservedSynthesisResult({
              ...base,
              researchResults: admittedResearchResultsForSynthesis({
                repositoryRoot: values.project_root,
                config,
                journal: currentJournal,
                work: researchWork,
                workflowId: values.workflow,
              }),
            })
          : buildObservedResearchResult(base);

      const current = () =>
        currentObservedResearchBinding({
          repositoryRoot: values.project_root,
          ledger,
          identity: execution.identity,
          workId: context.work_id,
          attempt: context.attempt,
          actionId: item.request.action_id,
        });

      const binding = current();
      let plan = item.research_normalization;

      if (!plan) {
        plan = await prepareObservedResearchRecord({
          root: values.project_root,
          result,
          observation,
          binding,
          host_state: ledger.hostState,
          readCurrent: current,
        });
        currentJournal = ledger.reserveResearchNormalization(
          context.work_id,
          context.attempt,
          currentJournal.version,
          item.request.action_id,
          plan,
        );
        plan = currentJournal.state.items.find(
          (entry) => entry.request.action_id === item.request.action_id,
        )?.research_normalization;
      }

      if (!plan) fail('GAP-VIDA-RUN-EXECUTION-001', 'Research normalization reservation is missing.');
      await recordObservedResearchResultAsync({
        root: values.project_root,
        result,
        observation,
        binding,
        host_state: ledger.hostState,
        readCurrent: current,
        plan,
      });
      await commitObservedResearchArtifact({
        repositoryRoot: values.project_root,
        ledger,
        identity: execution.identity,
        workId: context.work_id,
        attempt: context.attempt,
        actionId: item.request.action_id,
        result,
      });
    }

    return currentJournal;
  };
  /** @param {import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot} currentJournal */

  const unresolvedHostEffect = async (
    currentJournal: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot,
  ) => {
    if (currentJournal.resume_status !== 'ready') return null;
    const selectedWorkflow = activeWorkflow;

    if (!selectedWorkflow)
      fail('GAP-VIDA-RUN-CONTEXT-001', 'Configured workflow is unavailable for Host reconciliation.');

    const writers = currentJournal.state.items.filter((item) => {
      if (item.issue_id !== null) return false;

      return selectedWorkflow.stages.some((stage) => {
        const assignment = stage.assignments[item.request.assignment_index];

        return (
          stage.id === item.request.stage_id &&
          assignment?.profile !== undefined &&
          config.agents.profiles[assignment.profile]?.mutation_scope === 'repository_source'
        );
      });
    });

    if (writers.length === 0) return null;

    const { readAdmittedSessionExecutionContext } = await import('../src/orchestration/admitted-session-execution.ts');

    const execution = readAdmittedSessionExecutionContext(
      values.project_root,
      ledger.hostState,
      pathProject.project_id,
      context.work_id,
    );

    const host = ledger.hostState.readHostStateSnapshot(execution.identity);

    for (const item of writers) {
      const previous = host.work?.execution.assignment_attempts.findLast(
        (attempt) =>
          attempt.stage_id === item.request.stage_id &&
          attempt.assignment_index === item.request.assignment_index &&
          attempt.correction_generation === (currentJournal.state.corrective_execution?.correction_generation ?? 0),
      );

      if (
        previous &&
        (previous.status !== 'no_effect' ||
          canonicalJsonDigest(previous.reconciliation?.retry_lease) !== canonicalJsonDigest(host.work?.lease))
      )
        return {
          action_id: item.request.action_id,
          stage_id: item.request.stage_id,
          attempt_id: previous.attempt_id,
          attempt_status: previous.status,
          reason:
            previous.status === 'no_effect'
              ? 'no-effect was recorded but the exact retry lease has not been installed'
              : 'host attempt exists without a session issue; inspect native dispatch and reconcile before retry',
        };
    }

    return null;
  };

  const runPausedReplacement = async () => {
    const findReplacement = () => {
      const paused = ledger.resume(context.work_id, context.attempt);

      const replacement = paused?.state.items.find((item) =>
        ledger.preparedReadOnlyReplacement(context.work_id, context.attempt, item.request.action_id),
      );

      const replacementPlan =
        replacement &&
        ledger.preparedReadOnlyReplacement(context.work_id, context.attempt, replacement.request.action_id);

      const replacementReport = values.report ? parseSessionBridgeObservation(reportValue) : null;

      const activeReplacement =
        replacementReport &&
        paused?.state.items.find(
          (item) =>
            ledger.replacementDispatch(context.work_id, context.attempt, item.request.action_id)?.dispatch_action_id ===
            replacementReport.action_id,
        );

      const issuedReplacement = values.issue_wave
        ? paused?.state.items.find(
            (item) =>
              ledger.replacementDispatch(context.work_id, context.attempt, item.request.action_id) &&
              item.observation === null,
          )
        : undefined;

      if (!paused || !(replacement || activeReplacement || issuedReplacement)) return null;

      return { paused, replacement, replacementPlan, replacementReport, activeReplacement, issuedReplacement };
    };

    const match = findReplacement();

    if (!match) return null;

    const { paused, replacement, replacementPlan, replacementReport, activeReplacement, issuedReplacement } = match;

    assertRunJournalVersion(paused, values, 'Replacement research journal version is stale.');
    const { loadProjectSetContext } = await import('../src/config/project-context.ts');

    const project = loadProjectSetContext(
      values.project_root,
      config,
      config.repository.repository_id,
      values.projects,
    );

    const identity = {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: context.work_id,
    };

    const ownerSnapshot = ledger.hostState.readHostStateSnapshot(identity);
    const owner = ownerSnapshot.work;

    const readReplacementScope = () => {
      const currentReplacement = replacement ?? activeReplacement ?? issuedReplacement;

      if (!currentReplacement) fail('GAP-VIDA-RUN-EXECUTION-001', 'Paused replacement action is missing.');
      const currentRequest = currentReplacement.request;
      const stored = paused.state.source_scope;

      const fresh =
        stored &&
        snapshotDeclaredSources(
          requireSafeRepositoryAccess(values.project_root),
          stored.entries.map((entry) => entry.path),
        );

      return { currentReplacement, currentRequest, stored, fresh };
    };

    const { currentReplacement, currentRequest, stored, fresh } = readReplacementScope();

    const ownerAllowsReplacement = (work: import('../src/host-state.ts').WorkState) => {
      if (activeReplacement) return work.lease && work.execution.status === 'active';

      return (
        (work.lease === null && work.execution.status === 'suspended') ||
        (issuedReplacement && work.lease && work.execution.status === 'active')
      );
    };

    const requireReplacementOwner = () => {
      if (
        !owner ||
        !ownerAllowsReplacement(owner) ||
        owner.binding.workflow_id !== values.workflow ||
        owner.binding.team_id !== values.team ||
        owner.binding.work_source_revision !== stored?.digest ||
        stored?.digest !== fresh?.digest ||
        currentRequest.scope_digest !== values.scope_digest ||
        currentRequest.config_digest !== configDigest
      )
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Paused replacement research binding changed.');

      return { boundWork: owner, boundSource: stored };
    };

    const { boundWork, boundSource } = requireReplacementOwner();

    const { assertAdmittedRuntimeCodeCurrent } = await import('../src/orchestration/admitted-session-execution.ts');

    try {
      assertAdmittedRuntimeCodeCurrent(values.project_root, ledger.hostState, identity);
    } catch {
      fail(
        'GAP-VIDA-RUN-CONTEXT-001',
        'Admitted runtime code changed; an exact forward-bound rebind is required before issue.',
      );
    }

    requireConfiguredContext(currentRequest);

    const reportReplacement = async (replacementReport: RunSessionObservation, actionId: string) => {
      const { researchObservationOutputContract } = await import('../src/orchestration/observed-research-result.ts');

      assertReplacementOutput(replacementReport, boundWork, researchObservationOutputContract);

      const { readAdmittedSessionExecutionContext } =
        await import('../src/orchestration/admitted-session-execution.ts');

      const { buildObservedResearchResult } = await import('../src/orchestration/observed-research-result.ts');

      const execution = readAdmittedSessionExecutionContext(
        values.project_root,
        ledger.hostState,
        pathProject.project_id,
        context.work_id,
      );

      const currentItem = paused.state.items.find((item) => item.request.action_id === actionId);

      if (!currentItem?.research_activation || !currentItem.issue_id)
        fail('GAP-VIDA-RUN-REPORT-001', 'Replacement research activation is missing.');
      const access = requireSafeRepositoryAccess(values.project_root);
      const replacementWorkItem = workflowWorkItemSchema.parse(execution.workItem);
      buildObservedResearchResult({
        config,
        observation: { ...replacementReport, action_id: currentItem.request.action_id },
        request: currentItem.request,
        issueId: currentItem.issue_id,
        activationUse: currentItem.research_activation.use,
        work: boundWork,
        scopeBytes: access.readBytes(boundWork.contracts.scope.path, 'research accepted scope'),
        acceptanceBytes: access.readBytes(boundWork.contracts.acceptance.path, 'research accepted acceptance'),
        workItem: replacementWorkItem,
      });

      const observed = ledger.reportReadOnlyReplacement(
        context.work_id,
        context.attempt,
        paused.version,
        replacementReport,
        boundSource,
      );

      const normalized = await normalizeObservedResearch(observed);

      return {
        schema: 'VidaAgentRunResult/v1',
        status: 'replacement_observed',
        workflow: values.workflow,
        mastra_run_id: normalized.state.run_id,
        mastra_step_id: normalized.state.step_id,
        resume_status: normalized.resume_status,
        state_version: normalized.version,
        prior_issue_outcome: 'unknown',
        issued_actions: [],
        next_actions: [],
      };
    };

    if (activeReplacement && replacementReport)
      return reportReplacement(replacementReport, activeReplacement.request.action_id);

    const activated = replacement
      ? ledger.activateReadOnlyReplacement(
          context.work_id,
          context.attempt,
          paused.version,
          replacement.request.action_id,
        )
      : {
          snapshot: paused,
          dispatch: ledger.replacementDispatch(context.work_id, context.attempt, currentReplacement.request.action_id),
        };

    const { resumePausedLocalWork } = await import('../src/orchestration/resume-paused-local-work.ts');

    const ensureLease = () => {
      const nativeHandle =
        replacementPlan?.native_session_handle ??
        ledger.replacementNativeHandle(context.work_id, context.attempt, currentReplacement.request.action_id);

      if (!nativeHandle || !ownerSnapshot.workVersion || !ownerSnapshot.ledgerVersion || !stored || !owner)
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Paused replacement lease context is incomplete.');

      if (owner.lease === null) {
        const resumed = resumePausedLocalWork({
          store: ledger.hostState,
          ledger,
          identity,
          attempt: context.attempt,
          expectedWork: ownerSnapshot.workVersion,
          expectedLedger: ownerSnapshot.ledgerVersion,
          expectedJournal: activated.snapshot.version,
          nativeSessionHandle: nativeHandle,
          configDigest,
          sourceDigest: stored.digest,
        });

        if (resumed.status !== 'resumed')
          fail('GAP-VIDA-RUN-CONTEXT-001', 'Paused replacement lease needs current-state inspection.');
      } else if (owner.lease.thread_id !== nativeHandle) {
        fail('GAP-VIDA-RUN-CONTEXT-001', 'Replacement lease belongs to another native owner.');
      }
    };

    ensureLease();

    if (!activated.dispatch) fail('GAP-VIDA-RUN-EXECUTION-001', 'Paused replacement dispatch is missing.');

    const { readAdmittedSessionExecutionContext } = await import('../src/orchestration/admitted-session-execution.ts');

    const { issueObservedResearchActivation } = await import('../src/orchestration/observed-research-activation.ts');

    const execution = readAdmittedSessionExecutionContext(
      values.project_root,
      ledger.hostState,
      pathProject.project_id,
      context.work_id,
    );

    const research = await issueObservedResearchActivation({
      repositoryRoot: values.project_root,
      config,
      ledger,
      identity: execution.identity,
      journal: activated.snapshot,
      actionId: currentRequest.action_id,
    });

    const { researchObservationOutputContract } = await import('../src/orchestration/observed-research-result.ts');

    return {
      schema: 'VidaAgentRunResult/v1',
      status: issuedReplacement ? 'wave_retrieved' : 'wave_issued',
      workflow: values.workflow,
      mastra_run_id: research.journal.state.run_id,
      mastra_step_id: research.journal.state.step_id,
      resume_status: research.journal.resume_status,
      state_version: research.journal.version,
      prior_issue_outcome: 'unknown',
      issued_actions: [
        {
          request: { ...currentRequest, action_id: activated.dispatch.dispatch_action_id },
          issue_id: activated.dispatch.issue_id,
          logical_action_id: currentRequest.action_id,
          instruction_activation: research.journal.state.items.find(
            (item) => item.request.action_id === currentRequest.action_id,
          )?.research_activation?.use,
          instruction_bindings: research.bindings,
          research_output_contract: researchObservationOutputContract,
        },
      ],
      next_actions: [],
    };
  };

  const executeWorkflow = async () => {
    if ((values.issue_wave || values.report) && !values.intake) {
      const replacementResult = await runPausedReplacement();

      if (replacementResult) return replacementResult;
    }

    const resolveSourceIntake = async () => {
      let admittedSource = null;

      if (values.intake) {
        const intake = admissionIntake;
        requireRunValue(intake, 'Requested local session intake is unavailable.');

        if (continuation)
          await suspendPredecessor(
            continuation,
            ledger,
            config,
            configDigest,
            values.project_root,
            pathProject.project_id,
          );

        admittedSource = await admitRunIntake({ values, config, ledger, context }, intake, values.intake, selection);
      }

      return admittedSource;
    };

    const admittedSource = await resolveSourceIntake();

    const prepareWorkflowSource = () => {
      const currentJournal = ledger.resume(context.work_id, context.attempt);
      const storedScope = currentJournal?.state.source_scope;

      const {
        workflowHost,
        workflowWork,
        lifecycleRisk,
        reportObservation,
        writerReport,
        capturedWriterSource,
        sourceSnapshot,
      } = readWorkflowSource({
        values,
        ledger,
        context,
        admissionIdentity,
        reportValue,
        parseSessionBridgeObservation,
        snapshotAdmittedTaskSources,
        currentJournal,
        admittedSource,
      });

      const recovery = readWorkflowContinuation(ledger.hostState, admissionIdentity, context.attempt);
      const initialSourceContinuation = recovery?.kind === 'initial' ? recovery.receipt : null;

      if (initialSourceContinuation)
        verifyInitialWriterScope({
          journal: currentJournal,
          observed: reportObservation,
          work: workflowWork,
          workflow: values.workflow,
          configDigest,
          scopeDigest: initialSourceContinuation.request.currentSourceScope.digest,
          source: sourceSnapshot,
          compare: compareScopedSourceSnapshots,
        });

      const { bridgeArgs, expectedRunId } = bindWorkflowBridge(
        {
          ledger,
          projectIds: admissionProject.project_ids,
          repositoryRoot: values.project_root,
          config,
          selection,
          context,
          workflowId: values.workflow,
          workspaceId: initialization.workspace_id,
          lifecycleRisk,
        },
        admissionIdentity,
        currentJournal,
        recovery,
        sessionBridgeRunId,
      );

      return {
        currentJournal,
        storedScope,
        workflowHost,
        lifecycleRisk,
        reportObservation,
        writerReport,
        capturedWriterSource,
        sourceSnapshot,
        recovery,
        initialSourceContinuation,
        bridgeArgs,
        expectedRunId,
      };
    };

    const {
      currentJournal,
      storedScope,
      workflowHost,
      lifecycleRisk,
      reportObservation,
      writerReport,
      capturedWriterSource,
      sourceSnapshot,
      recovery,
      initialSourceContinuation,
      bridgeArgs,
      expectedRunId,
    } = prepareWorkflowSource();

    /** @returns {Promise<RunSessionBridge>} */

    const openBridge = async () =>
      (resources.bridge ??= await (
        await import('../src/orchestration/mastra-session-bridge.ts')
      ).MastraSessionBridge.open(bridgeArgs));

    const retainedSnapshot = await readWorkflowEngine(
      { ...bridgeArgs, runId: expectedRunId },
      recovery,
      workflowHost,
      currentJournal,
    );

    const requiresPrepared = requiresPreparedWave(values);

    let workflowSnapshot =
      retainedSnapshot ?? (await prepareWorkflowSnapshot(requiresPrepared, openBridge, sourceSnapshot));

    let journal = readProducerJournal(ledger, context, storedScope, sourceSnapshot);
    let reconciliationRequired = await unresolvedHostEffect(journal);
    let status = retainedSnapshot ? 'resumed' : 'prepared';
    /** @type {RunIssuedAction[]} */
    let issuedActions: RunIssuedAction[] = [];
    let issuedEvidence: Awaited<ReturnType<typeof admittedEvidence>> | null = null;
    let validationReceipts: Awaited<ReturnType<typeof completedValidationReceipts>> = [];

    type IssuedTesting = Awaited<ReturnType<typeof testerReceiptFor>>;

    let testerInstruction: IssuedTesting['instruction'] | null = null;
    let testReceipt: IssuedTesting['receipt'] | null = null;
    let testEvidence: IssuedTesting['evidence'] | null = null;

    const actionsForSnapshot = (snapshot: RunSessionSnapshot, current: SourceJournal): WaveActions => {
      const actionWave = snapshot.requests[0]?.wave_index;

      return actionWave === undefined
        ? []
        : sessionActionsForWave(
            config,
            selection,
            context,
            values.workflow,
            actionWave,
            [],
            current.state.corrective_execution ?? undefined,
            lifecycleRisk,
          );
    };

    const waveRun = { values, config, ledger, context, projectId: pathProject.project_id, configDigest };

    const describeWaveActions = async (journal: SourceJournal, actions: WaveActions, hasIssuedActions: boolean) => {
      const actionById = new Map(actions.map((action) => [action.action_id, action]));
      const { researchObservationOutputContract } = await import('../src/orchestration/observed-research-result.ts');

      const { synthesisObservationOutputContract } = await import('../src/orchestration/observed-synthesis-result.ts');

      const synthesisStageIds = new Set(
        activeWorkflow.stages
          .filter((stage) => stage.produces.includes('ResearchSynthesis/v1'))
          .map((stage) => stage.id),
      );

      const exposeContext = journal.resume_status === 'ready' || hasIssuedActions;

      const synthesisCatalog =
        exposeContext && journal.state.items.some(({ request }) => synthesisStageIds.has(request.stage_id))
          ? await waveSynthesisCatalog(waveRun, journal)
          : null;

      const contextByAction = new Map(
        (exposeContext ? journal.state.items : []).map((item) => [
          item.request.action_id,
          requireConfiguredContext(item.request),
        ]),
      );

      return (request: ReportItem['request']) => {
        const action = actionById.get(request.action_id);
        const details = { action, configured_context: contextByAction.get(request.action_id) };

        if (action?.stage_kind === 'research')
          Object.assign(details, { research_output_contract: researchObservationOutputContract });

        if (synthesisStageIds.has(request.stage_id))
          Object.assign(details, {
            synthesis_output_contract: synthesisObservationOutputContract,
            synthesis_source_catalog: synthesisCatalog,
          });

        return details;
      };
    };

    const evidenceForIssue = async (
      journal: SourceJournal,
      requests: RunSessionSnapshot['requests'],
      issuedStages: (ReportStage | undefined)[],
    ) => {
      let issuedEvidence = null;
      let validationReceipts: Awaited<ReturnType<typeof completedValidationReceipts>> = [];
      let testerInstruction = null;
      let testReceipt = null;
      let testEvidence = null;

      const issueKinds = new Set(issuedStages.map((stage) => stage?.kind));

      if (issueKinds.has('develop')) {
        const developerRequest = requests.find((_, index) => issuedStages[index]?.kind === 'develop');

        issuedEvidence = await admittedEvidence(journal, false, developerRequest);
      }

      if (!issuedEvidence && issuedStages.some(isPacketOnlyDevelopmentStage))
        issuedEvidence = await admittedEvidence(journal, false);

      if (issuedStages.some((stage) => stage?.consumes.includes('ImplementationResult/v1'))) {
        const implementationEvidence = await admittedEvidence(journal);
        requireRunValue(implementationEvidence.implementationResult, 'Implementation authority is unavailable.');
        requireRunValue(implementationEvidence.authority, 'Delivery evidence authority is unavailable.');
        issuedEvidence = implementationEvidence;

        if (
          issueKinds.has('deliver') ||
          issuedStages.some((stage) => stage?.kind === 'test' && stage.consumes.includes('ValidationReceipt/v1'))
        )
          validationReceipts = await completedValidationReceipts(journal, issuedEvidence);

        if (issueKinds.has('test')) {
          const { buildObservedTesterInstruction } = await import('../src/orchestration/observed-testing.ts');
          testerInstruction = buildObservedTesterInstruction(
            issuedEvidence.packet,
            implementationEvidence.implementationResult,
          );
        }

        if (issueKinds.has('deliver')) {
          ({
            instruction: testerInstruction,
            receipt: testReceipt,
            evidence: testEvidence,
          } = await testerReceiptFor(
            journal,
            implementationEvidence,
            implementationEvidence.implementationResult,
            implementationEvidence.authority,
          ));

          if (testReceipt.status !== 'pass')
            fail('GAP-VIDA-RUN-EXECUTION-001', 'Configured tester receipt is not passing.');
        }
      }

      return { issuedEvidence, validationReceipts, testerInstruction, testReceipt, testEvidence };
    };

    const issuePreparedWave = async (journal: SourceJournal, workflowSnapshot: RunSessionSnapshot) => {
      await assertWaveIssueAllowed(
        waveRun,
        journal,
        Boolean(initialSourceContinuation),
        Boolean(reconciliationRequired),
      );

      for (const request of workflowSnapshot.requests) requireConfiguredContext(request);

      const issuedStages = workflowSnapshot.requests.map((request) =>
        activeWorkflow.stages.find((stage) => stage.id === request.stage_id),
      );

      const recoveryIds = researchRecoveryIds(config, journal);

      const evidence = await evidenceForIssue(journal, workflowSnapshot.requests, issuedStages);

      const researchBindings: ResearchBindings = new Map();

      let status: string;

      if (recoveryIds) {
        journal = recoverResearchJournal(waveRun, journal);
        journal = await activateResearchWave(waveRun, journal, researchBindings, {
          kind: 'recover',
          ids: recoveryIds,
        });
        status = 'wave_recovered';
      } else {
        const writers = actionsForSnapshot(workflowSnapshot, journal).filter(
          (action) => action.mutation_scope === 'repository_source',
        );

        const reservations = writers.length ? await reserveSourceWriter(waveRun, journal, writers, sourceSnapshot) : {};

        journal = ledger.issueWave(context.work_id, context.attempt, journal.version, reservations);

        if (issuedStages.some(isResearchOutputStage))
          journal = await activateResearchWave(waveRun, journal, researchBindings, {
            kind: 'issue',
            stages: activeWorkflow.stages,
          });
        status = 'wave_issued';
      }

      const issuedActions = journal.state.items.map((item) =>
        describeIssuedAction(item, researchBindings, activeWorkflow.stages),
      );

      return { journal, status, issuedActions, ...evidence };
    };

    const validatePreparedReport = async (journal: SourceJournal) => {
      const observation = requireRunData(reportObservation, 'Current report is unavailable.');
      const issued = journal.state.items.find((item) => item.request.action_id === observation.action_id);

      const executionInput = {
        root: values.project_root,
        ledger,
        projectId: pathProject.project_id,
        workId: context.work_id,
        observation,
      };

      const reportedStage = issued && activeWorkflow.stages.find((stage) => stage.id === issued.request.stage_id);

      if (issued && reportedStage)
        await validateReportedStage(reportedStage, {
          ...executionInput,
          config,
          workflow: values.workflow,
          workflowWorkItemSchema,
          journal,
          issued,
          preparedDelivery,
        });

      if (issued?.host_reservation) {
        const { changedPaths, reportedPaths } = validateReservationChanges(
          issued.host_reservation,
          observation,
          storedScope,
          sourceSnapshot,
          compareScopedSourceSnapshots,
        );

        requireConfiguredContext(issued.request, reportedPaths);

        if (writerReport && capturedWriterSource) {
          const { completeAdmittedTaskSourceWriterReport } =
            await import('../src/orchestration/admitted-session-execution.ts');

          await completeAdmittedTaskSourceWriterReport(
            values.project_root,
            ledger.hostState,
            pathProject.project_id,
            issued.host_reservation,
            writerReport,
            capturedWriterSource,
          );
        } else await settleLiveAssignment(executionInput, issued.host_reservation, changedPaths);
      } else if (issued) requireConfiguredContext(issued.request);

      return observation;
    };

    const resolveWaveOutcome = async (journal: SourceJournal, workflowSnapshot: RunSessionSnapshot, status: string) => {
      let delivery = null;

      if (journal.resume_status === 'ready_to_resume') {
        if (hasDeliveryRequest(journal.state.items, activeWorkflow.stages)) delivery = await preparedDelivery(journal);
        ({ journal, workflowSnapshot, status } = await resumeReportedWave(
          journal,
          openBridge,
          sourceSnapshot,
          ledger,
          context,
        ));
      }

      const terminalDeliveryStages = activeWorkflow.stages.filter(
        (stage) => activeWorkflow.terminal_stages.includes(stage.id) && stage.kind === 'deliver',
      );

      const terminalDeliveryComplete = hasCompletedTerminalStage(
        journal,
        workflowSnapshot,
        terminalDeliveryStages.length === 1 ? terminalDeliveryStages[0] : undefined,
        expectedRunId,
        Boolean(reconciliationRequired),
      );

      if (!delivery?.instruction && needsTerminalDelivery(journal, terminalDeliveryComplete, activeWorkflow.stages))
        delivery = await preparedDelivery(journal);
      let researchSynthesis = null;
      const terminalStage = terminalSynthesisStage(activeWorkflow);

      const terminalSynthesisComplete = hasCompletedTerminalStage(
        journal,
        workflowSnapshot,
        terminalStage,
        expectedRunId,
        Boolean(reconciliationRequired),
      );

      if (terminalSynthesisComplete && terminalStage) {
        const { readAdmittedSessionExecutionContext } =
          await import('../src/orchestration/admitted-session-execution.ts');

        const execution = readAdmittedSessionExecutionContext(
          values.project_root,
          ledger.hostState,
          pathProject.project_id,
          context.work_id,
        );

        const host = ledger.hostState.readHostStateSnapshot(execution.identity);
        researchSynthesis = await readTerminalSynthesisArtifact(
          values.project_root,
          journal,
          host.work,
          values.workflow,
          terminalStage.id,
        );
      }

      return {
        journal,
        workflowSnapshot,
        status,
        delivery,
        researchSynthesis,
        complete: terminalSynthesisComplete || terminalDeliveryComplete,
      };
    };

    const applyPreparedAction = async () => {
      if (requiresPrepared) {
        assertRunJournalVersion(journal, values, 'The Mastra session ledger version is stale.');

        if (values.reconcile) {
          await reconcileWave(waveRun, journal, values.reconcile, Boolean(reconciliationRequired && sourceSnapshot));
          reconciliationRequired = await unresolvedHostEffect(journal);
          status = 'reconciled';
        } else if (values.issue_wave && journal.resume_status !== 'ready_to_resume') {
          ({
            journal,
            status,
            issuedActions,
            issuedEvidence,
            validationReceipts,
            testerInstruction,
            testReceipt,
            testEvidence,
          } = await issuePreparedWave(journal, workflowSnapshot));
        } else {
          const observation = await validatePreparedReport(journal);

          try {
            journal = ledger.report(
              context.work_id,
              context.attempt,
              journal.version,
              observation,
              sourceSnapshot,
              capturedWriterSource?.binding,
            );
          } catch (error) {
            // Post-report processing may fail after the journal CAS. Keep the snapshot that proves the write.
            const snapshot = ledger.resume(context.work_id, context.attempt);

            if (snapshot && findRecordedReport(snapshot, observation)) resources.committed = { observation, snapshot };

            throw error;
          }

          resources.committed = { observation };

          status = 'reported';
        }
      }
    };

    await applyPreparedAction();
    journal = await normalizeObservedResearch(journal);

    const terminal = await resolveWaveOutcome(journal, workflowSnapshot, status);
    ({ journal, workflowSnapshot, status } = terminal);

    if (terminal.delivery) {
      ({ evidence: testEvidence, validationReceipts, testReceipt } = terminal.delivery);
    }

    const deliveryInstruction = terminal.delivery?.instruction ?? null;

    reconciliationRequired = await unresolvedHostEffect(journal);

    const finalSnapshot = requireRunData(workflowSnapshot, 'Prepared Mastra snapshot is unavailable.');
    const actions = actionsForSnapshot(finalSnapshot, journal);

    const describeAction = await describeWaveActions(journal, actions, issuedActions.length > 0);

    const progress = await waveProgress(journal, actions, Boolean(reconciliationRequired), terminal.complete);

    const projectWaveResult = () => {
      const result = {
        schema: 'VidaAgentRunResult/v1',
        status,
        workflow: values.workflow,
        mastra_run_id: finalSnapshot.run_id,
        mastra_step_id: finalSnapshot.step_id,
        execution_status: finalSnapshot.status,
        resume_status: progress.resumeStatus,
        reconciliation_required: reconciliationRequired,
        research_preparation_status: progress.preparationStatus,
        source_snapshot_digest: sourceSnapshot?.digest ?? null,
        state_version: journal.version,
        next_actions: progress.canOfferActions
          ? journal.state.items.map(({ request }) => ({ request, ...describeAction(request) }))
          : [],
        issued_actions: issuedActions.map((item) => {
          const issuedAction = { ...item, ...describeAction(item.request) };

          if (issuedEvidence) {
            const issuedEvidenceProperties = { development_packet: issuedEvidence.packet };

            if (issuedEvidence.implementationResult)
              Object.assign(issuedEvidenceProperties, {
                implementation_result: issuedEvidence.implementationResult,
              });

            Object.assign(issuedAction, issuedEvidenceProperties);
          }

          if (testerInstruction) Object.assign(issuedAction, { tester_instruction: testerInstruction });

          return issuedAction;
        }),
        validation_receipt_statuses: validationReceipts.map((receipt) => ({
          receipt_id: receipt.receipt_id,
          validator_role: receipt.validator_role,
          verdict: receipt.verdict,
          implementation_fingerprint: receipt.implementation_fingerprint,
        })),
        test_receipt_status: testReceipt
          ? {
              ...testEvidence,
              receipt_id: testReceipt.receipt_id,
              status: testReceipt.status,
              implementation_fingerprint: testReceipt.implementation_fingerprint,
            }
          : null,
        delivery_instruction: deliveryInstruction,
        delivery_evidence: deliveryInstruction ? testEvidence : null,
        research_synthesis: terminal.researchSynthesis,
        action_statuses: progress.actionStatuses,
        completed_observations: journal.state.completed.flatMap((entry) => entry.items.map((item) => item.observation)),
        initialization_status: initialization.workspace_binding_status,
      };

      if (progress.gaps.length) Object.assign(result, { preparation_gaps: progress.gaps });

      if (selector)
        Object.assign(result, {
          runtime_selector_observed: true,
          selector_generation: selector.generation,
          selector_sha256: selector.selectorSha,
        });

      if (issuedActions.length > 0 && journal.state.research_wave_exposure === 'preparing') {
        journal = ledger.markResearchWaveExposurePossible(context.work_id, context.attempt, journal.version);
        result.state_version = journal.version;
        result.resume_status = journal.resume_status;
        result.research_preparation_status = 'exposure_possible';
        result.action_statuses = result.action_statuses.map(markUncertainResearchStatus);
      }

      return result;
    };

    return projectWaveResult();
  };

  return runWithReportRecovery(ledger, context, values.workflow, initialization, resources, executeWorkflow);
}

function requiresPreparedWave(values: StandardRunOptions) {
  return Boolean(values.issue_wave || values.report || values.reconcile);
}

interface RunResources {
  bridge: RunSessionBridge | null;
  committed?: { observation: RunSessionObservation; snapshot?: RunSessionJournal };
}

async function runWithReportRecovery<T>(
  ledger: RunLedger,
  context: AdmittedRun['context'],
  workflow: string,
  initialization: AdmittedRun['initialization'],
  resources: RunResources,
  executeWorkflow: () => Promise<T>,
) {
  let runCloseOutcome: RunLedgerCloseOutcome = { ok: true, value: undefined };

  try {
    return await executeWorkflow();
  } catch (error) {
    const committedReport = resources.committed;

    if (committedReport) {
      const persisted = committedReport.snapshot ?? ledger.resume(context.work_id, context.attempt);

      if (persisted) {
        return retrievedReportResponse(persisted, committedReport.observation, workflow, initialization);
      }
    }

    runCloseOutcome = { ok: false, error };
    throw error;
  } finally {
    await withWorkspaceDatabaseCloseAsync(
      resources.bridge,
      () =>
        finishWorkspaceDatabaseClose(
          ledger,
          runCloseOutcome,
          (owner) => owner.close(),
          'Run operation and owned ledger close both failed',
        ),
      async (owner) => {
        if (owner) await closeRunSessionBridge(owner);
      },
      'Run operation or ledger close and owned bridge close both failed',
    );
  }
}

/** @param {Partial<Pick<NodeJS.Process, 'exitCode'>>} exit @param {unknown} result @returns {boolean} */
function applyIntegerExitResult(exit: Partial<Pick<NodeJS.Process, 'exitCode'>>, result: unknown): boolean {
  if (!isNumberValue(result) || !Number.isInteger(result)) return false;
  exit.exitCode = result;

  return true;
}

async function restartPinnedRun(args: string[], exit: Partial<Pick<NodeJS.Process, 'exitCode'>>): Promise<boolean> {
  const { pinnedEnvironment, runPinnedBun } = await import('./bun.ts');
  const environment = pinnedEnvironment(process.execPath, process.env, bundleRoot);

  if (environment.BUN_RUNTIME_TRANSPILER_CACHE_PATH !== process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH) {
    exit.exitCode = runPinnedBun([fileURLToPath(import.meta.url), ...args], {
      root: bundleRoot,
      cwd: process.cwd(),
      executable: process.execPath,
      env: environment,
    });

    return true;
  }

  return false;
}

function writeRunResult(io: Pick<Console, 'log' | 'error'> | undefined, stream: 'stdout' | 'stderr', text: string) {
  if (io === undefined && isBunRuntime) return writeBunRunOutput(stream, text + '\n');

  (io ?? console)[stream === 'stdout' ? 'log' : 'error'](text);
}

/** @param {{isMain?: boolean, args?: string[], io?: Pick<Console, 'log' | 'error'>, exit?: Partial<Pick<NodeJS.Process, 'exitCode'>>, execute?: (args: string[]) => unknown}} [options] */
export async function main({
  isMain = isRunEntrypoint(),
  args = process.argv.slice(2),
  io,
  exit = process,
  execute = run,
}: {
  isMain?: boolean;
  args?: string[];
  io?: Pick<Console, 'log' | 'error'>;
  exit?: Partial<Pick<NodeJS.Process, 'exitCode'>>;
  execute?: (args: string[]) => unknown;
} = {}): Promise<void> {
  if (!isMain) return;
  // Set the supported cache namespace before TypeScript modules are imported.
  // A library import/call never enters this actual-entrypoint-only route.

  if (isBunRuntime && isRunEntrypoint()) {
    if (await restartPinnedRun(args, exit)) return;
  }

  try {
    const result = await execute(args);

    if (applyIntegerExitResult(exit, result)) return;
    const output = writeRunResult(io, 'stdout', JSON.stringify(result));

    if (output) await output;
  } catch (error) {
    exit.exitCode = 1;

    return writeRunResult(io, 'stderr', JSON.stringify(publicFailure(error)));
  }
}

async function writeBunRunOutput(stream: 'stdout' | 'stderr', text: string): Promise<void> {
  if ((await Bun.write(stream === 'stdout' ? Bun.stdout : Bun.stderr, text)) !== Buffer.byteLength(text))
    throw new Error(`Incomplete run ${stream} output.`);
}

/** @param {string[]} args */
async function printRunHelp(args: string[]): Promise<void> {
  const { cliMetadataResult } = await import('./cli-metadata.ts');
  const text = JSON.stringify(cliMetadataResult(['run', ...args], { name: 'vida-agent', version: '0.0.0' })) + '\n';

  if (typeof Bun !== 'undefined') {
    await writeBunRunOutput('stdout', text);

    return;
  }
  // Explicit entrypoint exit follows the actual pipe-write completion, not enqueueing.

  await new Promise((resolve, reject) => {
    process.stdout.write(text, (error) => {
      if (error) reject(error);
      else resolve(undefined);
    });
  });
}

await main();
