// oxlint-disable-next-line import/no-cycle -- HostStateError and hashPattern are defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError, hashPattern } from '../orchestration/mastra-session-ledger.js';
import { createHash } from 'node:crypto';
import { coordinationComponentJson, coordinationLedgerJson } from '../contracts/envelopes.js';
import { canonicalJsonAtDepth, canonicalJsonComponents, isPlainRecord } from '../contracts/canonical-json-core.js';
import type { StoppedSourceCaptureReceiptRecord } from '../orchestration/final-assurance.js';
import type { FailedPrewriterRecoveryReceipt } from '../orchestration/failed-prewriter-transition.js';
import type {
  DeliveredWorkContinuationReceipt,
  HistoricalTerminalSynthesisCaptureReceipt,
} from '../orchestration/mastra-session-ledger.js';
import type { StateVersion } from '../host-state-types.js';

/**
 * Typed boundary for the persisted receipt payloads decoded by host-state.ts
 * (anti-slop campaign B-E18d, the receipts sub-family of the B-E18
 * payload-seam inventory).
 *
 * Extraction record (B-E18 inventory evidence, decoder windows read only):
 *
 * - Site 15 (delivered-work repair retained receipt): the
 *   `matchesRetainedBranch` closure inside
 *   `#validateDeliveredContinuationRepairPlan` parsed the retained row
 *   payload with parseStoredRecord and checked the nested request/action
 *   record shape with raw isPlainRecord guards before comparing
 *   `action.kind` to the plan branch. It is one conjunct of the larger plan
 *   requireState conjunction, evaluated at its source position inside the
 *   short-circuit chain; the migration keeps that position and the verbatim
 *   nested guard order.
 * - Site 16 (stopped-source capture receipt read):
 *   `#readStoppedSourceCaptureRecord` parsed the row payload, ran the
 *   owner-named assertStoppedSourceCaptureReceiptRecord shape guard, then
 *   cross-checked the record digest against the stored column digest and the
 *   request digest against the canonical request encoding. The shape guard
 *   and the digest check share the single message 'stopped-source capture
 *   receipt digest differs; history remains retained and fenced'. The
 *   snapshot() canonical-freeze wrapper stays in host-state after the
 *   boundary decode, preserving the legacy evaluation order.
 * - Site 17 (stopped-source capture retry): the existing-row branch of
 *   `captureStoppedSourceObservation` parsed the stored receipt and ran one
 *   requireState conjunction in this order: schema-version selection
 *   (v3/v2/v1 from the caller's candidate snapshot schema and the presence
 *   candidate flag), stored column digest cross-check, request digest
 *   cross-check, then the presence-candidate request and candidate snapshot
 *   equality checks. One message: 'stopped-source capture retry differs'.
 *   The conjunction moves verbatim; short-circuit order is preserved, and
 *   the record stays consumable by the host-state retry bookkeeping that
 *   follows.
 * - Site 18 (retired-source capture retry): the existing-row branch of
 *   `captureRetiredSourceObservation` parsed the stored receipt, then read
 *   the current snapshot and the journal row before a two-check
 *   requireState conjunction (stored column digest, request digest) with
 *   the single message 'retired-source capture retry differs'. The two
 *   host-state reads interleave between parse and digest check in the legacy
 *   order, so the parse and the digest conjunction are two boundary exports
 *   around the unchanged host-state reads.
 *
 * The receipt canonicalization helpers sourceCaptureRequestJson and
 * sourceCaptureRecord moved here with the decoders because their remaining
 * host-state callers (the capture-path INSERT encoding at the stopped-source
 * and retired-source writers and the two request digest computations) import
 * them from this module; those paths call the identical functions, so
 * encoding behavior is unchanged. The owner-named
 * assertStoppedSourceCaptureReceiptRecord moved here with its only caller
 * (site 16).
 *
 * Schema decision (task rule: owner schemas only where the shape genuinely
 * lacks an owner and is schema-expressible without an order change): no new
 * schema ships in this lane. The stopped-source receipt shape has its type
 * owner (StoppedSourceCaptureReceiptRecord in final-assurance.ts) and the
 * site guards are partial projections of it whose exact partiality is the
 * behavior to preserve; a strict schema would either over-enforce or
 * duplicate the shape authority field-for-field with no order-safe gain, so
 * the guards stay verbatim code mirrors (B-E18b action-row precedent). The
 * digest cross-checks are not JSON-Schema-expressible and stay code.
 *
 * B-E18h extraction record (residual raw-site inventory; this module is the
 * existing receipts-family boundary created by B-E18d, so the row extends it
 * instead of a parallel module):
 *
 * - Failed-prewriter recovery receipt shape gate: host-state
 *   `isFailedPrewriterRecoveryReceiptValue` was a pure boolean type-guard
 *   predicate (no throw, no message of its own) over the persisted
 *   `agent_host_failed_prewriter_recovery` payload: exact sorted key set,
 *   the FailedPrewriterRecoveryReceipt/v1 schema literal, and the three
 *   false flags (rights_granted, accepted_result, runtime_acceptance). Its
 *   three host-state consumers (`failedPrewriterHistoryRecords`,
 *   `#readFailedPrewriterRecoveryReceipt` and the failed-prewriter archive
 *   reader) each wrap it in their own requireState with a site-specific
 *   message; the predicate moves verbatim so those wrappers, messages and
 *   short-circuit order are unchanged. The shape has its type owner
 *   (FailedPrewriterRecoveryReceipt in failed-prewriter-transition.ts, whose
 *   private `isFailedPrewriterRecoveryReceipt` is the artifact-envelope
 *   gate over the same key set); the persisted-row decode gate stays a
 *   verbatim code mirror per the schema decision above.
 *
 * B-E18i extraction record (delivered-work continuation receipt assert
 * cluster; the ranked receipt-domain residual of the B-E18h inventory):
 *
 * - Delivered-work continuation receipt shape gate: host-state
 *   `assertDeliveredWorkContinuationReceipt` was the owner-named assert
 *   over the persisted `agent_host_delivered_work_continuation` payload:
 *   a requireState conjunction of isPlainRecord, the
 *   DeliveredWorkContinuationReceipt/v1 schema literal, a safe-integer
 *   attempt number and a plain-record request, under the single message
 *   'delivered-work continuation history receipt checksum or identity
 *   differs'. The five host-state call sites keep their positions and
 *   arguments; the conjunction moves verbatim in the same order under the
 *   same message. The legacy host-state requireState and this module's
 *   requireReceiptBoundaryState are the same check (throw HostStateError
 *   when the condition is false), so the error class, message and
 *   evaluation order are unchanged. The shape has its type owner
 *   (DeliveredWorkContinuationReceipt in mastra-session-ledger.ts); the
 *   persisted-row gate stays a verbatim code mirror per the schema decision
 *   above.
 *
 * B-E18j extraction record (historical terminal synthesis custody receipt
 * assert cluster; the ranked receipt-domain residual of the B-E18h
 * inventory):
 *
 * - Historical terminal synthesis custody receipt shape gate: host-state
 *   `assertHistoricalTerminalSynthesisCaptureReceipt` was the owner-named
 *   assert over the persisted
 *   `agent_host_historical_terminal_synthesis_capture` payload: a
 *   requireState conjunction of isPlainRecord, the
 *   HistoricalTerminalSynthesisCustodyReceipt/v1 schema literal, the
 *   request-digest, identity, attempt, action-id and issue-id field gates,
 *   the fixed known-terminal-unaccepted and unfinished status literals,
 *   the body base64/sha256/byte-length gates, the provenance record gate,
 *   three validGateVersion checks (work_version, ledger_version,
 *   journal_version) and the three false flags, under the single message
 *   'historical synthesis custody receipt differs'. The two host-state
 *   call sites (the capture retry existing-row branch and
 *   readHistoricalTerminalSynthesisCapture) keep their positions and
 *   arguments; the conjunction moves verbatim in the same order under the
 *   same message. The legacy host-state requireState and this module's
 *   requireReceiptBoundaryState are the same check (throw HostStateError
 *   when the condition is false), so the error class, message and
 *   evaluation order are unchanged. The assert pulls validGateVersion,
 *   which host-state keeps for its remaining callers and which is mirrored
 *   here verbatim together with its isKeyedObject helper; hashPattern is
 *   imported from its mastra-session-ledger owner instead of copied. The
 *   shape has its type owner (HistoricalTerminalSynthesisCaptureReceipt
 *   in mastra-session-ledger.ts); the persisted-row gate stays a verbatim
 *   code mirror per the schema decision above.
 */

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

/**
 * Verbatim migration of the host-state owner-named stopped-source capture
 * receipt shape guard (site 16): the same conditions in the same order, the
 * same single message, thrown as the same HostStateError.
 */
function assertStoppedSourceCaptureReceiptRecord(value: unknown): asserts value is StoppedSourceCaptureReceiptRecord {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim owner-named shape guard migrated byte-exact from host-state (B-E18d): the same typeof/isPlainRecord conditions in the same order, one message.
  requireReceiptBoundaryState(
    isPlainRecord(value) &&
      typeof value.schema === 'string' &&
      typeof value.request_digest === 'string' &&
      isPlainRecord(value.request) &&
      isPlainRecord(value.request.observation) &&
      isPlainRecord(value.original_work) &&
      isPlainRecord(value.original_journal) &&
      isPlainRecord(value.terminal_receipt) &&
      isPlainRecord(value.terminal_receipt.attempt) &&
      typeof value.terminal_receipt.attempt.result_digest === 'string' &&
      isPlainRecord(value.captured_journal_version) &&
      typeof value.captured_journal_version.revision === 'number' &&
      typeof value.captured_journal_version.digest === 'string',
    'stopped-source capture receipt digest differs; history remains retained and fenced',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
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

  return { payload, digest: createHash('sha256').update(payload).digest('hex') };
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

  // oxlint-disable-next-line anti-slop/no-known-value-widening -- the owner-named guard accepts the parsed stored receipt as unknown and establishes its contract field by field inside the guard; the call-site argument is the parse result by design (B-E18d byte-exact scope).
  assertStoppedSourceCaptureReceiptRecord(recordValue);
  const record = recordValue;

  requireReceiptBoundaryState(
    sourceCaptureRecord(record).digest === digest &&
      record.request_digest === createHash('sha256').update(sourceCaptureRequestJson(record.request)).digest('hex'),
    'stopped-source capture receipt digest differs; history remains retained and fenced',
  );

  return { record, digest };
}

/**
 * Site 17 (stopped-source capture retry): parse with the legacy label, then
 * the legacy retry conjunction verbatim in the legacy order - schema-version
 * selection from the caller's candidate snapshot schema and presence
 * candidate flag, stored column digest, request digest, then the
 * presence-candidate request and candidate snapshot equality checks - under
 * the legacy single message. Short-circuit order is preserved; the decoded
 * record stays consumable by the caller's retry bookkeeping.
 */
export function decodeStoppedSourceCaptureRetryRecord(
  payload: string,
  existingDigest: string,
  requestDigest: string,
  presenceCandidate: boolean,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the legacy retry compared the stored record.request against the caller's canonical request image via sameJson; no domain type exists at the boundary without importing host-state's inline request shape, so the byte-exact migration keeps the unknown comparison.
  request: unknown,
  candidateSnapshot: { readonly schema: string },
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the parsed stored receipt stays an unknown-valued record for the caller's retry bookkeeping (B-E18d byte-exact scope).
): Record<string, unknown> {
  const record = parseStoredRecord(payload, 'stopped-source capture receipt');

  requireReceiptBoundaryState(
    record.schema ===
      (candidateSnapshot.schema === 'StoppedSourceDriftCandidate/v1'
        ? 'StoppedSourceCaptureReceipt/v3'
        : presenceCandidate
          ? 'StoppedSourceCaptureReceipt/v2'
          : 'StoppedSourceCaptureReceipt/v1') &&
      sourceCaptureRecord(record).digest === existingDigest &&
      record.request_digest === requestDigest &&
      (!presenceCandidate ||
        (sameJson(record.request, request, sourceCaptureRequestJson) &&
          sameJson(record.candidate_snapshot, candidateSnapshot, coordinationComponentJson))),
    'stopped-source capture retry differs',
  );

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

/**
 * B-E18h verbatim migration of the host-state failed-prewriter recovery
 * receipt shape gate: the same pure boolean type-guard predicate with the
 * same exact sorted key set, schema literal and three false flags, moved so
 * host-state and the boundary share one owner. The predicate throws nothing
 * and carries no message of its own; each host-state consumer keeps its own
 * requireState wrapper, message and short-circuit position unchanged.
 */
export function isFailedPrewriterRecoveryReceiptValue(value: unknown): value is FailedPrewriterRecoveryReceipt {
  return (
    isPlainRecord(value) &&
    Object.keys(value).sort().join(',') ===
      'accepted_result,created_at,journal_version,ledger_version,original,prior_journal,prior_journal_version,prior_ledger,prior_ledger_version,prior_work,prior_work_version,request,request_digest,rights_granted,runtime_acceptance,schema,successor_journal,successor_ledger,successor_work,work_version' &&
    value.schema === 'FailedPrewriterRecoveryReceipt/v1' &&
    value.rights_granted === false &&
    value.accepted_result === false &&
    value.runtime_acceptance === false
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
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim owner-named shape guard migrated byte-exact from host-state (B-E18i): the same typeof/isPlainRecord conditions in the same order, one message.
  requireReceiptBoundaryState(
    isPlainRecord(value) &&
      value.schema === 'DeliveredWorkContinuationReceipt/v1' &&
      typeof value.attempt === 'number' &&
      Number.isSafeInteger(value.attempt) &&
      isPlainRecord(value.request),
    'delivered-work continuation history receipt checksum or identity differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

// oxlint-disable anti-slop/no-runtime-typeof -- verbatim owner-named gate helpers migrated byte-exact from host-state (B-E18j): isKeyedObject keeps the same null/object condition, and validGateVersion keeps the same two-key, safe-integer positive revision and hashPattern 64-hex digest conditions in the same order.
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the isKeyedObject mirror keeps the host-state Record<string, unknown> predicate signature byte-exact (B-E18j).
function isKeyedObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function validGateVersion(value: unknown): value is StateVersion {
  if (!isKeyedObject(value) || Object.keys(value).length !== 2) return false;
  const revision: unknown = value.revision;
  const digest: unknown = value.digest;

  return (
    typeof revision === 'number' &&
    Number.isSafeInteger(revision) &&
    revision > 0 &&
    typeof digest === 'string' &&
    hashPattern.test(digest)
  );
}
// oxlint-enable anti-slop/no-runtime-typeof

/**
 * B-E18j verbatim migration of the host-state historical terminal synthesis
 * custody receipt shape gate: the same conditions in the same order under
 * the same single message, thrown as the same HostStateError. The legacy
 * host-state requireState and this module's requireReceiptBoundaryState are
 * the same check (throw HostStateError when the condition is false), so the
 * error class, message and evaluation order are unchanged. The two
 * host-state call sites (the capture retry existing-row branch and
 * readHistoricalTerminalSynthesisCapture) keep their positions and
 * arguments. The validGateVersion mirror above keeps the work/ledger/
 * journal version gates byte-exact alongside host-state's remaining
 * callers.
 */
export function assertHistoricalTerminalSynthesisCaptureReceipt(
  value: unknown,
): asserts value is HistoricalTerminalSynthesisCaptureReceipt {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim owner-named shape guard migrated byte-exact from host-state (B-E18j): the same isPlainRecord/typeof conditions in the same order, one message.
  requireReceiptBoundaryState(
    isPlainRecord(value) &&
      value.schema === 'HistoricalTerminalSynthesisCustodyReceipt/v1' &&
      typeof value.request_digest === 'string' &&
      isPlainRecord(value.request) &&
      isPlainRecord(value.identity) &&
      typeof value.identity.work_id === 'string' &&
      typeof value.attempt === 'number' &&
      typeof value.action_id === 'string' &&
      typeof value.issue_id === 'string' &&
      value.terminal_status === 'known_terminal_unaccepted' &&
      value.task_status === 'unfinished' &&
      typeof value.body_base64 === 'string' &&
      typeof value.body_sha256 === 'string' &&
      typeof value.body_byte_length === 'number' &&
      isPlainRecord(value.provenance) &&
      validGateVersion(value.work_version) &&
      validGateVersion(value.ledger_version) &&
      validGateVersion(value.journal_version) &&
      value.rights_granted === false &&
      value.accepted_result === false &&
      value.runtime_acceptance === false,
    'historical synthesis custody receipt differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}
