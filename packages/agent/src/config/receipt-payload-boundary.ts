import { HostStateError } from '../orchestration/host-state-error.js';
import { coordinationComponentJson, coordinationLedgerJson } from '../contracts/envelopes.js';
import { canonicalJsonAtDepth, canonicalJsonComponents, isPlainRecord } from '../contracts/canonical-json-core.js';
import type { StoppedSourceCaptureReceiptRecord } from '../orchestration/final-assurance.js';
import type { FailedPrewriterRecoveryReceipt } from '../orchestration/failed-prewriter-transition.js';
import type {
  DeliveredWorkContinuationReceipt,
  HistoricalTerminalSynthesisCaptureReceipt,
} from '../orchestration/mastra-session-ledger.js';
import type { StateVersion } from '../host-state-types.js';
import { isNumberValue, isObjectValue, isStringValue } from '../contracts/predicate-primitives.js';
import {
  sha256Hex,
  hasPositiveStateVersionFields,
  hasUncheckedStateVersionFields,
} from '../contracts/check-primitives.js';

// These checks validate stored payloads. The caller binds each receipt to its request and storage row.
function requireReceiptBoundaryState(condition: boolean, message: string): asserts condition {
  if (!condition) throw new HostStateError(message);
}

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: parseStoredRecord mirrors the host-state parse helper whose unknown-valued record every legacy decoder consumed (B-E18d byte-exact scope).
function parseStoredRecord(payload: string, label: string): Record<string, unknown> {
  const value: unknown = JSON.parse(payload);
  requireReceiptBoundaryState(isPlainRecord(value), label + ' must be a JSON record');

  return value;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of the host-state sameJson comparison helper: the canonical encoders and operands are unknown by design at this boundary (B-E18d byte-exact scope).
function sameJson(left: unknown, right: unknown, encode: (value: unknown) => string): boolean {
  return encode(left) === encode(right);
}

/**
 * Verbatim migration of the host-state receipt canonicalization helper: the
 * same component-aware canonical encoding of one stopped/retired source
 * capture request, moved with the receipt decoders so host-state and the
 * boundary share one owner.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim migration of the host-state receipt canonicalization helper, which takes the unknown request value and dispatches component encoding by key (B-E18d byte-exact scope).
export function sourceCaptureRequestJson(value: unknown, depth = 0): string {
  return canonicalJsonComponents(value, depth, (child, at, key) =>
    ['candidateSnapshot', 'attributions', 'terminalEvidence', 'nativeReadResult'].includes(key)
      ? coordinationComponentJson(child, at)
      : canonicalJsonAtDepth(child, at),
  );
}

const stoppedReceiptMismatch = 'stopped-source capture receipt digest differs; history remains retained and fenced';

function assertStoppedSourceCaptureReceiptRecord(
  value: ReturnType<typeof parseStoredRecord>,
): asserts value is StoppedSourceCaptureReceiptRecord {
  requireReceiptBoundaryState(
    isStringValue(value.schema) &&
      isStringValue(value.request_digest) &&
      isPlainRecord(value.request) &&
      isPlainRecord(value.request.observation) &&
      isPlainRecord(value.original_work) &&
      isPlainRecord(value.original_journal) &&
      isPlainRecord(value.terminal_receipt),
    stoppedReceiptMismatch,
  );
  requireReceiptBoundaryState(
    isPlainRecord(value.terminal_receipt.attempt) &&
      isStringValue(value.terminal_receipt.attempt.result_digest) &&
      isPlainRecord(value.captured_journal_version) &&
      hasUncheckedStateVersionFields(value.captured_journal_version),
    stoppedReceiptMismatch,
  );
}

/**
 * Verbatim migration of the host-state receipt canonicalization helper: the
 * same component-aware canonical encoding and digest of one stopped/retired
 * source capture receipt record, moved with the receipt decoders so
 * host-state and the boundary share one owner.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim migration of the host-state receipt canonicalization helper, which takes the unknown stored receipt and dispatches component encoding by key (B-E18d byte-exact scope).
export function sourceCaptureRecord(value: unknown) {
  const payload = canonicalJsonComponents(value, 0, (child, depth, key) => {
    if (key === 'request') return sourceCaptureRequestJson(child, depth);

    if (key === 'original_ledger') return coordinationLedgerJson(child, depth);

    if (
      [
        'released_ticket',
        'released_claims',
        'release_operation',
        'retirement_operation',
        'retirement_ticket',
        'retirement_claim',
        'terminal_evidence',
        'attributions',
        'candidate_snapshot',
      ].includes(key)
    )
      return coordinationComponentJson(child, depth);

    return canonicalJsonAtDepth(child, depth);
  });

  return { payload, digest: sha256Hex(payload) };
}

/**
 * Site 15 (delivered-work repair retained receipt): the legacy
 * `matchesRetainedBranch` closure migrated verbatim - the same parse label
 * and message, the same raw nested isPlainRecord guard order, and the same
 * action.kind comparison against the caller's plan branch. The caller keeps
 * this predicate at its original position inside the plan requireState
 * conjunction, so short-circuit evaluation and throw order are unchanged.
 * The branch parameter is unknown because the legacy plan record carries an
 * unvalidated branch value at this point; the comparison semantics are the
 * legacy unknown-to-unknown identity check.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- the legacy plan record carries an unvalidated unknown branch value at this point; the comparison semantics are the legacy unknown-to-unknown identity check (B-E18d byte-exact scope).
export function deliveredWorkRepairRetainedReceiptMatchesBranch(payload: string, branch: unknown): boolean {
  const receipt = parseStoredRecord(payload, 'delivered-work repair retained receipt');

  return (
    isPlainRecord(receipt.request) && isPlainRecord(receipt.request.action) && receipt.request.action.kind === branch
  );
}

/**
 * Site 16 (stopped-source capture receipt read): parse with the legacy label,
 * run the owner-named shape guard, then the legacy digest cross-checks
 * (stored column digest, then canonical request digest) under the legacy
 * single message, in the legacy order. The caller applies snapshot() to the
 * returned record exactly where the legacy code applied it.
 */
export function decodeStoppedSourceCaptureStoredRow(payload: string, digest: string) {
  const recordValue = parseStoredRecord(payload, 'stopped-source capture receipt');

  assertStoppedSourceCaptureReceiptRecord(recordValue);
  const record = recordValue;

  requireReceiptBoundaryState(
    sourceCaptureRecord(record).digest === digest &&
      record.request_digest === sha256Hex(sourceCaptureRequestJson(record.request)),
    stoppedReceiptMismatch,
  );

  return { record, digest };
}

export function stoppedCaptureReceiptSchema(candidate: { readonly schema: string }): string {
  if (candidate.schema === 'StoppedSourceDriftCandidate/v1') return 'StoppedSourceCaptureReceipt/v3';

  return candidate.schema === 'UnverifiedSourceSnapshot/v1'
    ? 'StoppedSourceCaptureReceipt/v1'
    : 'StoppedSourceCaptureReceipt/v2';
}

export function decodeStoppedSourceCaptureRetryRecord(
  payload: string,
  existingDigest: string,
  requestDigest: string,
  request: { readonly candidateSnapshot: { readonly schema: string } },
): StoppedSourceCaptureReceiptRecord {
  const record = parseStoredRecord(payload, 'stopped-source capture receipt');

  requireReceiptBoundaryState(
    record.schema === stoppedCaptureReceiptSchema(request.candidateSnapshot) &&
      sourceCaptureRecord(record).digest === existingDigest &&
      record.request_digest === requestDigest &&
      sameJson(record.request, request, sourceCaptureRequestJson) &&
      sameJson(record.candidate_snapshot, request.candidateSnapshot, coordinationComponentJson),
    'stopped-source capture retry differs',
  );
  assertStoppedSourceCaptureReceiptRecord(record);

  return record;
}

/**
 * Site 18 (retired-source capture retry), parse half: the legacy
 * parseStoredRecord call with the legacy label and message. The two
 * host-state reads (current snapshot, journal row) interleave between this
 * parse and the digest check in the legacy order, so the digest conjunction
 * is the companion export below, called after those reads.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the retired-source receipt keeps the parseStoredRecord unknown-valued record shape (B-E18d byte-exact scope).
export function parseRetiredSourceCaptureReceipt(payload: string): Record<string, unknown> {
  return parseStoredRecord(payload, 'retired-source capture receipt');
}

/**
 * Site 18 (retired-source capture retry), digest half: the legacy
 * two-check requireState conjunction verbatim (stored column digest, then
 * request digest) under the legacy single message. The caller keeps the
 * interleaved host-state reads exactly where they were, before this check.
 */
export function assertRetiredSourceCaptureRetryDigest(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the digest conjunction reads the unknown-valued stored receipt fields exactly as the legacy requireState did (B-E18d byte-exact scope).
  record: Record<string, unknown>,
  existingDigest: string,
  requestDigest: string,
): void {
  requireReceiptBoundaryState(
    sourceCaptureRecord(record).digest === existingDigest && record.request_digest === requestDigest,
    'retired-source capture retry differs',
  );
}

function deniesRightsAndAcceptance(value: ReturnType<typeof parseStoredRecord>) {
  return value.rights_granted === false && value.accepted_result === false && value.runtime_acceptance === false;
}

export function isFailedPrewriterRecoveryReceiptValue(value: unknown): value is FailedPrewriterRecoveryReceipt {
  return (
    isPlainRecord(value) &&
    Object.keys(value).sort().join(',') ===
      'accepted_result,created_at,journal_version,ledger_version,prior_journal,prior_journal_version,prior_ledger,prior_ledger_version,prior_work,prior_work_version,request,request_digest,rights_granted,runtime_acceptance,schema,successor_journal,successor_ledger,successor_work,work_version' &&
    value.schema === 'FailedPrewriterRecoveryReceipt/v1' &&
    deniesRightsAndAcceptance(value)
  );
}

/**
 * B-E18i verbatim migration of the host-state delivered-work continuation
 * receipt shape gate: the same conditions in the same order under the same
 * single message, thrown as the same HostStateError. The legacy host-state
 * requireState and this module's requireReceiptBoundaryState are the same
 * check (throw HostStateError when the condition is false), so the error
 * class, message and evaluation order are unchanged. The five host-state
 * call sites keep their positions and arguments.
 */
export function assertDeliveredWorkContinuationReceipt(
  value: unknown,
): asserts value is DeliveredWorkContinuationReceipt {
  requireReceiptBoundaryState(
    isPlainRecord(value) &&
      value.schema === 'DeliveredWorkContinuationReceipt/v1' &&
      isNumberValue(value.attempt) &&
      Number.isSafeInteger(value.attempt) &&
      isPlainRecord(value.request),
    'delivered-work continuation history receipt checksum or identity differs',
  );
}

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the isKeyedObject mirror keeps the host-state Record<string, unknown> predicate signature byte-exact (B-E18j).
function isKeyedObject(value: unknown): value is Record<string, unknown> {
  return value !== null && isObjectValue(value);
}

function validGateVersion(value: unknown): value is StateVersion {
  return isKeyedObject(value) && Object.keys(value).length === 2 && hasPositiveStateVersionFields(value);
}

function matchesHistoricalSynthesisIdentity(value: ReturnType<typeof parseStoredRecord>) {
  return (
    value.schema === 'HistoricalTerminalSynthesisCustodyReceipt/v1' &&
    isStringValue(value.request_digest) &&
    isPlainRecord(value.request) &&
    isPlainRecord(value.identity) &&
    isStringValue(value.identity.work_id) &&
    isNumberValue(value.attempt) &&
    isStringValue(value.action_id) &&
    isStringValue(value.issue_id)
  );
}

function matchesHistoricalSynthesisBody(value: ReturnType<typeof parseStoredRecord>) {
  return (
    value.terminal_status === 'known_terminal_unaccepted' &&
    value.task_status === 'unfinished' &&
    isStringValue(value.body_base64) &&
    isStringValue(value.body_sha256) &&
    isNumberValue(value.body_byte_length) &&
    isPlainRecord(value.provenance)
  );
}

export function assertHistoricalTerminalSynthesisCaptureReceipt(
  value: unknown,
): asserts value is HistoricalTerminalSynthesisCaptureReceipt {
  requireReceiptBoundaryState(
    isPlainRecord(value) &&
      matchesHistoricalSynthesisIdentity(value) &&
      matchesHistoricalSynthesisBody(value) &&
      validGateVersion(value.work_version) &&
      validGateVersion(value.ledger_version) &&
      validGateVersion(value.journal_version) &&
      deniesRightsAndAcceptance(value),
    'historical synthesis custody receipt differs',
  );
}
