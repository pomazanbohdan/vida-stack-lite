import { validateLifecycleReferencePreservation } from '../lifecycle/lifecycle-state.js';
import { canonicalJsonAtDepth, canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { coordinationLedgerJson, coordinationLedgerDigest, type CoordinationLedger } from '../contracts/envelopes.js';
import type { WorkIdentity, WorkState, StateVersion } from '../host-state-types.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { validateFailedPrewriterRecoveryBasis } from './failed-prewriter-recovery.js';
import {
  projectQualifiedRuntimeCodeAncestor,
  qualifiedRuntimeCodeHistoryJson,
  runtimeCodeContinuationProtectedWorkDigest,
  validateQualifiedRuntimeCodeContinuationReceipt,
  type QualifiedRuntimeCodeContinuationReceipt,
} from './qualified-runtime-code-continuation.js';
import {
  serializeDeliveredWorkContinuationReceipt,
  validateConfiguredFrontierReceiptStructure,
  type ConfiguredFrontierReceipt,
} from './delivered-work-continuation-repair.js';
import { isObjectValue, isStringValue, joinedKeysMatch } from '../contracts/predicate-primitives.js';
import { sha256Hex, hasPositiveStateVersionFields } from '../contracts/check-primitives.js';

export interface FailedPrewriterTransitionRequest {
  readonly schema: 'FailedPrewriterTransitionRequest/v1';
  readonly recovery_id: string;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly nativeSessionHandle: string;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
}

export interface FailedPrewriterRecoveryReceipt {
  readonly schema: 'FailedPrewriterRecoveryReceipt/v1';
  readonly request: FailedPrewriterTransitionRequest;
  readonly request_digest: string;
  readonly prior_work: WorkState;
  readonly prior_ledger: CoordinationLedger;
  readonly prior_journal: MastraSessionLedgerState;
  readonly prior_work_version: StateVersion;
  readonly prior_ledger_version: StateVersion;
  readonly prior_journal_version: StateVersion;
  readonly successor_work: WorkState;
  readonly successor_ledger: CoordinationLedger;
  readonly successor_journal: MastraSessionLedgerState;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly journal_version: StateVersion;
  readonly created_at: string;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
}

export interface ConfiguredFrontierRecoveryView {
  readonly original: ConfiguredFrontierReceipt;
  readonly runtimeCodeContinuations?: readonly QualifiedRuntimeCodeContinuationReceipt[];
}

const recoveryKeys = [
  'schema',
  'request',
  'request_digest',
  'prior_work',
  'prior_ledger',
  'prior_journal',
  'prior_work_version',
  'prior_ledger_version',
  'prior_journal_version',
  'successor_work',
  'successor_ledger',
  'successor_journal',
  'work_version',
  'ledger_version',
  'journal_version',
  'created_at',
  'rights_granted',
  'accepted_result',
  'runtime_acceptance',
] as const;

const recoveryByteLimit = 64 * 1024 * 1024;

/** Keep ordinary component limits and their actual depth inside the artifact. */
function componentJson(value: unknown, depth: number, key: string): string {
  if (key === 'prior_ledger' || key === 'successor_ledger') return coordinationLedgerJson(value, depth);

  return canonicalJsonAtDepth(value, depth);
}

function envelopeGuard(value: unknown, keys: readonly string[]): void {
  requireTransition(
    isPlainRecord(value) &&
      Reflect.ownKeys(value).length === keys.length &&
      Reflect.ownKeys(value).every((key) => isStringValue(key) && keys.includes(key)),
    'artifact envelope keys differ',
  );

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    requireTransition(
      descriptor?.enumerable &&
        Object.hasOwn(descriptor, 'value') &&
        descriptor.get === undefined &&
        descriptor.set === undefined,
      'artifact envelope must contain data properties',
    );
  }
}

function boundedArtifact(text: string): string {
  requireTransition(Buffer.byteLength(text, 'utf8') <= recoveryByteLimit, 'recovery artifact exceeds its byte bound');

  return text;
}
/** Identical canonical v1 bytes, with each existing state component checked separately. */

function serializeFailedPrewriterRecoveryReceipt(receipt: FailedPrewriterRecoveryReceipt, depth = 0): string {
  canonicalJsonAtDepth(null, depth);
  envelopeGuard(receipt, recoveryKeys);

  return boundedArtifact(
    '{' +
      [...recoveryKeys]
        .sort()
        .map((key) => JSON.stringify(key) + ':' + componentJson(receipt[key], depth + 1, key))
        .join(',') +
      '}',
  );
}

export function failedPrewriterRecoveryRecord(receipt: FailedPrewriterRecoveryReceipt) {
  const payload = serializeFailedPrewriterRecoveryReceipt(receipt);

  return { payload, digest: sha256Hex(payload) };
}

export function configuredFrontierRecoveryViewDigest(view: ConfiguredFrontierRecoveryView): string {
  const hasHistory = Object.hasOwn(view, 'runtimeCodeContinuations');
  envelopeGuard(view, hasHistory ? ['original', 'runtimeCodeContinuations'] : ['original']);
  requireTransition(
    !hasHistory || Array.isArray(view.runtimeCodeContinuations),
    'configured code history must be an array',
  );
  const history = view.runtimeCodeContinuations ?? [];
  const historyJson = qualifiedRuntimeCodeHistoryJson(history, 1);

  const text = boundedArtifact(
    '{"original":' +
      serializeDeliveredWorkContinuationReceipt(view.original, 1) +
      (history.length ? ',"runtimeCodeContinuations":' + historyJson : '') +
      '}',
  );

  return sha256Hex(text);
}

const same = (left: unknown, right: unknown, encode = canonicalJsonDigest) => encode(left) === encode(right);

function requireTransition(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(`failed prewriter transition: ${message}`);
}

const exactKeys = (value: unknown, expected: string) =>
  value !== null && isObjectValue(value) && joinedKeysMatch(value, expected.split(','), ',');

function hasTransitionVersions(request: FailedPrewriterTransitionRequest) {
  return (
    [request.expectedWork, request.expectedLedger, request.expectedJournal].every(
      (value) => value && hasPositiveStateVersionFields(value),
    ) &&
    Number.isSafeInteger(request.expectedMaintenanceGeneration) &&
    request.expectedMaintenanceGeneration >= 0
  );
}

export function validateFailedPrewriterTransitionRequest(
  request: FailedPrewriterTransitionRequest,
): FailedPrewriterTransitionRequest {
  requireTransition(
    exactKeys(
      request,
      'schema,recovery_id,identity,attempt,nativeSessionHandle,expectedWork,expectedLedger,expectedJournal,expectedMaintenanceGeneration',
    ) &&
      request.schema === 'FailedPrewriterTransitionRequest/v1' &&
      isStringValue(request.recovery_id) &&
      /^[a-z0-9][a-z0-9._-]{0,79}$/.test(request.recovery_id) &&
      isStringValue(request.nativeSessionHandle) &&
      request.nativeSessionHandle.length > 0 &&
      Number.isSafeInteger(request.attempt) &&
      request.attempt > 0 &&
      hasTransitionVersions(request),
    'request identity, keys or current versions differ',
  );

  return request;
}

function validateRecoveryDisposition(receipt: FailedPrewriterRecoveryReceipt) {
  requireTransition(
    exactKeys(
      receipt,
      'schema,request,request_digest,prior_work,prior_ledger,prior_journal,prior_work_version,prior_ledger_version,prior_journal_version,successor_work,successor_ledger,successor_journal,work_version,ledger_version,journal_version,created_at,rights_granted,accepted_result,runtime_acceptance',
    ) &&
      receipt.schema === 'FailedPrewriterRecoveryReceipt/v1' &&
      receipt.rights_granted === false &&
      receipt.accepted_result === false &&
      receipt.runtime_acceptance === false &&
      isStringValue(receipt.created_at) &&
      Number.isFinite(Date.parse(receipt.created_at)),
    'receipt keys or disposition differ',
  );
}

function validatedRecoveryRequest(receipt: FailedPrewriterRecoveryReceipt) {
  const request = validateFailedPrewriterTransitionRequest(receipt.request);
  requireTransition(
    receipt.request_digest === canonicalJsonDigest(request) &&
      same(receipt.prior_work_version, request.expectedWork) &&
      same(receipt.prior_ledger_version, request.expectedLedger) &&
      same(receipt.prior_journal_version, request.expectedJournal),
    'receipt request or prior versions differ',
  );

  return request;
}

/** Validate a durable transition without granting caller or execution authority. */
export function validateFailedPrewriterRecoveryReceipt(
  receipt: FailedPrewriterRecoveryReceipt,
): FailedPrewriterRecoveryReceipt {
  validateRecoveryDisposition(receipt);
  const request = validatedRecoveryRequest(receipt);

  for (const [before, after, beforeVersion, afterVersion, digest] of [
    [receipt.prior_work, receipt.successor_work, receipt.prior_work_version, receipt.work_version, canonicalJsonDigest],
    [
      receipt.prior_ledger,
      receipt.successor_ledger,
      receipt.prior_ledger_version,
      receipt.ledger_version,
      coordinationLedgerDigest,
    ],
    [
      receipt.prior_journal,
      receipt.successor_journal,
      receipt.prior_journal_version,
      receipt.journal_version,
      canonicalJsonDigest,
    ],
  ] as const)
    requireTransition(
      digest(before) === beforeVersion.digest &&
        digest(after) === afterVersion.digest &&
        afterVersion.revision === beforeVersion.revision + 1,
      'receipt beforeimage, afterimage or version differs',
    );
  validateFailedPrewriterRecoveryBasis({
    identity: request.identity,
    attempt: request.attempt,
    work: receipt.prior_work,
    ledger: receipt.prior_ledger,
    journal: receipt.prior_journal,
    nativeSessionHandle: request.nativeSessionHandle,
    now: Date.parse(receipt.created_at),
    leaseState: 'live',
  });
  const expected = prewriterSuccessor(receipt.prior_work, receipt.prior_ledger, receipt.prior_journal);
  requireTransition(
    receipt.prior_work.revision === receipt.prior_work_version.revision &&
      receipt.prior_ledger.revision === receipt.prior_ledger_version.revision &&
      same(receipt.successor_work, expected.work) &&
      coordinationLedgerDigest(receipt.successor_ledger) === coordinationLedgerDigest(expected.ledger) &&
      same(receipt.successor_journal, expected.journal),
    'recovery changed owner, bindings, completed prefix or requests',
  );

  return receipt;
}

export function prewriterSuccessor(work: WorkState, ledger: CoordinationLedger, journal: MastraSessionLedgerState) {
  return {
    work: {
      ...work,
      revision: work.revision + 1,
      lifecycle: { ...work.lifecycle, revision: work.lifecycle.revision + 1 },
    },
    ledger: { ...ledger, revision: ledger.revision + 1 },
    journal: {
      ...journal,
      items: journal.items.map(({ request }) => ({ request, issue_id: null, observation: null })),
    },
  };
}

function assertConfiguredCodeHistoryBoundary(
  work: WorkState,
  history: readonly QualifiedRuntimeCodeContinuationReceipt[],
  original: ConfiguredFrontierReceipt,
): void {
  const revision = original.work_version.revision;
  requireTransition(work.revision >= revision, 'configured code history predates its transition');
  let priorRevision = 0;

  for (const receipt of history) {
    requireTransition(
      receipt.work_version.revision > priorRevision &&
        receipt.work_version.revision !== revision &&
        receipt.request.attempt === original.attempt &&
        receipt.request.nativeSessionHandle === original.request.nativeSessionHandle,
      'configured code history order, owner or transition boundary differs',
    );
    priorRevision = receipt.work_version.revision;
  }
}

export function projectConfiguredRuntimeCodeAncestor(
  work: WorkState,
  values: readonly QualifiedRuntimeCodeContinuationReceipt[] | undefined,
  original: ConfiguredFrontierReceipt,
): WorkState {
  validateConfiguredFrontierReceiptStructure({ receipt: original });

  const history = (values ?? []).map(validateQualifiedRuntimeCodeContinuationReceipt),
    revision = original.work_version.revision;

  assertConfiguredCodeHistoryBoundary(work, history, original);
  projectQualifiedRuntimeCodeAncestor(
    original.prior_work,
    history.filter((receipt) => receipt.work_version.revision < revision),
  );

  const projected = projectQualifiedRuntimeCodeAncestor(
    work,
    history.filter((receipt) => receipt.work_version.revision > revision),
    revision,
  );

  validateLifecycleReferencePreservation(original.successor_work.lifecycle.references, projected.lifecycle.references);
  requireTransition(
    same(projected.binding, original.successor_work.binding) &&
      runtimeCodeContinuationProtectedWorkDigest(projected) ===
        runtimeCodeContinuationProtectedWorkDigest(original.successor_work),
    'configured code history does not preserve its successor',
  );

  return projected;
}

export function projectDeliveredRuntimeCodeAncestor(
  work: WorkState,
  values: readonly QualifiedRuntimeCodeContinuationReceipt[] | undefined,
  revision: number,
  original?: ConfiguredFrontierReceipt,
) {
  return original
    ? projectConfiguredRuntimeCodeAncestor(work, values, original)
    : projectQualifiedRuntimeCodeAncestor(work, values, revision);
}

function configuredRuntimeCodeEndpoint(base: WorkState, adopted: QualifiedRuntimeCodeContinuationReceipt): string {
  return adopted.work_version.revision > base.revision
    ? adopted.request.currentRuntimeCodeDigest
    : base.binding.runtime_code_digest;
}

export function effectiveConfiguredFrontier(view: ConfiguredFrontierRecoveryView) {
  const base = view.original.successor_work;
  const adopted = view.runtimeCodeContinuations?.at(-1);
  let currentBinding = view.original.successor_binding;

  if (adopted) {
    const code = configuredRuntimeCodeEndpoint(base, adopted);

    const projected = {
      ...base,
      revision: Math.max(base.revision, adopted.work_version.revision),
      binding: {
        ...base.binding,
        runtime_code_digest: code,
        runtime_source_revision: code,
      },
      lifecycle: {
        ...base.lifecycle,
        config_binding: {
          ...base.lifecycle.config_binding,
          runtime_code_digest: code,
        },
      },
    };

    requireTransition(
      same(
        projectConfiguredRuntimeCodeAncestor(projected, view.runtimeCodeContinuations, view.original).binding,
        base.binding,
      ),
      'configured code adoption does not retain its ancestor',
    );
    currentBinding = projected.binding;
  }

  return {
    currentSourceScope: view.original.request.currentSourceScope,
    currentBinding,
    requests: view.original.successor_journal.items.map((item) => item.request),
  };
}
