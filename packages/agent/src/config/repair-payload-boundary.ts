import { HostStateError } from '../orchestration/host-state-error.js';
// oxlint-disable-next-line import/no-cycle -- completedSourceJournalObservationMatches is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { completedSourceJournalObservationMatches } from '../orchestration/mastra-session-ledger.js';
// oxlint-disable-next-line import/no-cycle -- runtimeCodeContinuationProtectedWorkDigest is defined in qualified-runtime-code-continuation; the cycle mirrors the pre-existing host-state type-only edge (HostStateStore) already present at baseline through that module and mastra-session-ledger.
import { runtimeCodeContinuationProtectedWorkDigest } from '../orchestration/qualified-runtime-code-continuation.js';
import { canonicalJson, freezeJsonValue } from '../contracts/public-ingress.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/canonical-json-core.js';
import { createHash } from 'node:crypto';
import { requireSafeRepositoryAccess } from './safe-repository-access.js';
import { parseMastraSessionLedgerState } from '../orchestration/mastra-session-ledger-codec.js';
import { isRecord as isObjectRecord } from '../contracts/forward-controller-values.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import type { StateVersion, WorkState } from '../host-state-types.js';
import type { LifecycleArtifactReference } from '../lifecycle/lifecycle-state.js';
import type {
  MaintenanceFenceBinding,
  MastraLedgerItem,
  MastraSessionLedgerState,
} from '../orchestration/mastra-session-ledger.js';

/**
 * Typed boundary for repair Work row decoding (anti-slop campaign B-E18c-retry,
 * coordinator-central after two delegate hangs on this scope). The legacy
 * `decodeRow` closure inside host-state's repair operation reader validated
 * one decoded row with a single conjunction gate and the fixed message
 * 'repair Work row is invalid', reconstructing the row field-for-field.
 * Payload shape is deliberately not enforced here (B-E18 seam analysis:
 * per-consumer order/messages bind payload checks to their decoders); this
 * boundary owns only the row-level column gate migrated verbatim.
 *
 * B-E18e extraction record (Seam B rows 12-13, the repair operation
 * payload family of the B-E18 inventory; this module is the existing
 * repair-family boundary created by B-E18c-retry at the same HEAD, so the
 * rows extend it instead of a parallel module):
 *
 * - Row 12 (repair stored operation): the two consecutive requireState
 *   gates inside host-state #repairWorkAuthority validated the parsed
 *   stored repair operation before any payload decode. The first gate is
 *   the exactJsonKeys call with the kind-dependent key set (base keys plus
 *   work_changes/journal_changes or changes, plus post_bindings for
 *   correction-generation when present, plus restored for
 *   request-transition when present) under 'repair operation contains
 *   unexpected fields'. The second gate is the integrity conjunction -
 *   schema literal selection by kind, operation_id and workspace_id
 *   identity comparison against the caller inputs, then the actor string
 *   checks - under 'repair operation integrity differs'. The caller keeps
 *   the stored-record parse (label 'stored repair operation') and the
 *   status gates at their original positions around the migrated pair;
 *   the pair moves verbatim in legacy order under the legacy messages.
 *   Consumer count: one call site.
 * - Row 13 (repair operation snapshot, freeze only): the legacy
 *   operationSnapshot closure parsed the payload with parseStoredRecord
 *   under the label 'repair operation snapshot', then applied the
 *   canonical freezeJsonValue freeze and returned the frozen record.
 *   Parse and freeze move together verbatim; the five repair call sites
 *   keep the same evaluation position. Consumer count: five call sites.
 *
 * Single-owner decision: this module owns the repair-family stored-record
 * parse mirror and exact-key gate (verbatim host-state mirrors, following
 * the receipt-boundary self-contained mirror pattern - no cross-boundary
 * import precedent exists). host-state keeps its parseStoredRecord and
 * exactJsonKeys helpers only for the remaining non-repair sites (the
 * intake parse and the exact-key gates owned by other campaign rows).
 *
 * B-E18k extension (host-state corrective recovery archive readers): this
 * module also owns the verbatim CorrectiveExecutionRecovery/v1 archive row
 * gates of the repair/corrective domain - the findArchivedReportedObservation
 * corrective branch pair migrated in the legacy order under the legacy
 * messages. The retained-archive audit migrated in B-E18l
 * (auditRetainedRecoveryArchives, below); the expired-archive writer-result
 * reader site (#assertArchivedCorrectiveWriterResults, B-E18k inventory site
 * 4) migrated its first cohesive part - the inventory/binding/bytes gate
 * trio - in B-E18m (below), then the parsed-archive null, archived
 * original_journal record and archived original_work validity gates (B-E18n,
 * below), then the main 12-conjunct gate (B-E18o, below), then the
 * duplicate-authority and missing-results gates (B-E18q, below), then the
 * writer-result loop with its predecessor-deletion side effect (B-E18p,
 * below); no remainder stays inline for this reader.
 *
 * B-E18s extension (host-state consumer migration restore-plan reader,
 * B-E18h inventory #6): this module also owns the first cohesive part of the
 * readRestorePlan beforeimage validation family - the beforeimage structure
 * gate, the per-table beforeimage array gate and the two row payload gates -
 * migrated verbatim in the legacy order under the legacy messages (below).
 * The restore-plan row decode stays in host-state with its migrationRowValues
 * wiring; the workflow-run status gate migrated verbatim in B-E18u (below);
 * the baseline retry gate was deferred to B-E18v, which migrated it with the
 * readRows()/admissions() closures passed as explicit parameters invoked at
 * the identical short-circuit positions inside the boundary conjunction
 * (below).
 *
 * B-E18r extension (host-state corrective recovery archive writer, B-E18k
 * inventory site 2): this module also owns the verbatim
 * CorrectiveExecutionRecovery/v1 archive row construction of the corrective
 * writer - the archive row builder migrated as the first cohesive part
 * (buildCorrectiveRecoveryArchive, below); the surrounding describe
 * write-projection store wiring stays in host-state.
 *
 * B-E18v extension (host-state consumer migration baseline retry gate,
 * B-E18h inventory #6 deferred row): this module also owns the verbatim
 * five-conjunct baseline retry gate of the second transaction of
 * #consumerMigrationState - migrated with the readRows()/admissions()
 * closures passed as explicit parameters invoked at the identical
 * short-circuit positions inside the boundary conjunction (below), so the
 * evaluation order and throw surfacing are identical by construction.
 *
 * B-E18t extension (host-state corrective writer payload constructions,
 * B-E18r residual inventory): this module also owns the verbatim
 * CorrectiveAssignmentAuthorization/v1 authorization payload and
 * CorrectiveFeedbackConsumption/v1 feedback payload literal constructions
 * of the corrective writer - both migrated as builders at their original
 * evaluation positions (below); the surrounding zod parse, describe
 * write-projection and reference build stay in host-state.
 */
export type RepairWorkRow = { id: string; revision: number; payload: string; digest: string };

// Verbatim copy of the ledger hashPattern (mastra-session-ledger.ts): src owns
// no exported digest-pattern helper, and the legacy gate tested the identical
// regex inline (B-E20 in-file copy precedent).
const hashPattern = /^[a-f0-9]{64}$/;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E18c-retry): the candidate arrives unvalidated from the decoded-row seam; the exact-key gate plus the column gate in decodeRepairWorkRow validate before typed use.
function hasRepairRowKeys(value: unknown): boolean {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim exactJsonKeys objectness conjunct (B-E18c-retry): the same null/object/array conditions in the same order as the legacy host-state helper.
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    canonicalJson(Object.keys(value).sort()) === canonicalJson(['id', 'revision', 'payload', 'digest'].sort())
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

export function decodeRepairWorkRow(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry (B-E18c-retry): the candidate arrives unvalidated from the decoded-row seam; the exact-key plus column gates validate before the typed reconstruction, exactly as the inline decodeRow did.
  candidate: unknown,
): RepairWorkRow {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim column gate migrated byte-exact from host-state repair decodeRow (B-E18c-retry): the same typeof conditions in the same order, one message.
  if (
    !(
      hasRepairRowKeys(candidate) &&
      isPlainRecord(candidate) &&
      typeof candidate.id === 'string' &&
      typeof candidate.payload === 'string' &&
      typeof candidate.digest === 'string' &&
      hashPattern.test(candidate.digest) &&
      typeof candidate.revision === 'number' &&
      Number.isSafeInteger(candidate.revision) &&
      candidate.revision > 0
    )
  )
    throw new HostStateError('repair Work row is invalid');
  // oxlint-enable anti-slop/no-runtime-typeof

  return { id: candidate.id, revision: candidate.revision, payload: candidate.payload, digest: candidate.digest };
}

function requireRepairBoundaryState(condition: boolean, message: string): asserts condition {
  if (!condition) throw new HostStateError(message);
}

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: parseStoredRecord mirrors the host-state parse helper whose unknown-valued record the repair snapshot decoder consumed (B-E18e byte-exact scope).
function parseStoredRecord(payload: string, label: string): Record<string, unknown> {
  const value: unknown = JSON.parse(payload);
  requireRepairBoundaryState(isPlainRecord(value), label + ' must be a JSON record');

  return value;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of the host-state exactJsonKeys comparison helper: the candidate arrives unvalidated from the stored-operation seam; the sorted own-key canonical comparison is the legacy gate (B-E18e byte-exact scope).
function exactRepairJsonKeys(value: unknown, keys: readonly string[]): boolean {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim exactJsonKeys objectness conjunct (B-E18e): the same null/object/array conditions in the same order as the legacy host-state helper.
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    canonicalJson(Object.keys(value).sort()) === canonicalJson([...keys].sort())
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Seam B row 12 (repair stored operation): the legacy stored-operation shape
 * validation migrated verbatim from host-state #repairWorkAuthority - the
 * exact-key gate with the kind-dependent key set under 'repair operation
 * contains unexpected fields', then the integrity conjunction (schema
 * literal selection by kind, operation_id and workspace_id identity against
 * the caller inputs, then the actor string checks) under 'repair operation
 * integrity differs', in the legacy order under the legacy messages. The
 * caller keeps the stored-record parse and the status gates at their
 * original positions around this pair. The asserts return type restores
 * the actor string narrowing the legacy conjunction gave the caller via
 * the asserted-expression mechanism (the only caller-visible narrowing the
 * migrated conjunction carried).
 */
export function assertRepairStoredOperation(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the parsed stored operation stays an unknown-valued record read field by field exactly as the legacy requireState conjunction did (B-E18e byte-exact scope).
  rawOperation: Record<string, unknown>,
  kind: 'request-transition' | 'correction-generation',
  operationId: string,
  workspaceId: string,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing keeps the legacy unknown-valued record shape with the actor string the legacy conjunction narrowed at the caller (B-E18e byte-exact scope).
): asserts rawOperation is Record<string, unknown> & { readonly actor: string } {
  requireRepairBoundaryState(
    exactRepairJsonKeys(rawOperation, [
      'schema',
      'operation_id',
      'workspace_id',
      'actor',
      'status',
      'bindings',
      ...(kind === 'correction-generation' ? ['work_changes', 'journal_changes'] : ['changes']),
      ...(kind === 'correction-generation' && Object.hasOwn(rawOperation, 'post_bindings') ? ['post_bindings'] : []),
      ...(kind === 'request-transition' && Object.hasOwn(rawOperation, 'restored') ? ['restored'] : []),
    ]),
    'repair operation contains unexpected fields',
  );
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim actor conjunct migrated byte-exact from the legacy integrity conjunction (B-E18e): the same typeof condition in the same position of the same conjunction.
  requireRepairBoundaryState(
    rawOperation.schema ===
      (kind === 'correction-generation' ? 'CorrectionGenerationRepairOperation/v1' : 'WorkStateRepairOperation/v1') &&
      rawOperation.operation_id === operationId &&
      rawOperation.workspace_id === workspaceId &&
      typeof rawOperation.actor === 'string' &&
      rawOperation.actor.trim().length > 0 &&
      !/\p{Cc}/u.test(rawOperation.actor),
    'repair operation integrity differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Seam B row 13 (repair operation snapshot, freeze only): the legacy
 * operationSnapshot closure migrated verbatim - parseStoredRecord under the
 * legacy label 'repair operation snapshot' ('... must be a JSON record' on
 * failure), then the canonical freezeJsonValue freeze, returned frozen
 * exactly where the closure returned it.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the snapshot keeps the legacy closure's unknown-valued frozen record shape (B-E18e byte-exact scope).
export function decodeRepairOperationSnapshot(payload: string): Readonly<Record<string, unknown>> {
  return freezeJsonValue(parseStoredRecord(payload, 'repair operation snapshot'));
}

/**
 * B-E18k verbatim migration of the host-state corrective recovery archive
 * row gate (findArchivedReportedObservation corrective branch): the same
 * conditions in the same order under the same single message - the plain
 * record null conjunct, the CorrectiveExecutionRecovery/v1 schema literal,
 * the work_id and attempt identity comparisons against the caller inputs,
 * the stored generation comparison and the canonical digest cross-check -
 * thrown as the same HostStateError. The legacy host-state requireState and
 * this module's requireRepairBoundaryState are the same check (throw
 * HostStateError when the condition is false), so the error class, message
 * and evaluation order are unchanged. The caller keeps the computed nullable
 * recovery record, the original_journal field read and the ledger parse at
 * their original positions around this gate. Consumer count: one call site.
 */
export function assertCorrectiveRecoveryArchiveIntegrity(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the computed nullable archive row stays the unknown-valued record shape the legacy conjunction read field by field (B-E18k byte-exact scope).
  recovery: Readonly<Record<string, unknown>> | null,
  workId: string,
  attempt: number,
  generation: number,
  digest: string,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing keeps the unknown-valued record shape the legacy conjunction gave the caller via the asserted-expression mechanism (B-E18k byte-exact scope).
): asserts recovery is Readonly<Record<string, unknown>> {
  requireRepairBoundaryState(
    recovery !== null &&
      recovery.schema === 'CorrectiveExecutionRecovery/v1' &&
      recovery.work_id === workId &&
      recovery.attempt === attempt &&
      recovery.generation === generation &&
      canonicalJsonDigest(recovery) === digest,
    'corrective recovery integrity differs',
  );
}

/**
 * B-E18k verbatim migration of the host-state corrective recovery archive
 * original_journal shape gate (findArchivedReportedObservation corrective
 * branch): the same isPlainRecord condition under the same single message,
 * thrown as the same HostStateError. The legacy host-state requireState and
 * this module's requireRepairBoundaryState are the same check (throw
 * HostStateError when the condition is false), so the error class, message
 * and evaluation order are unchanged. The caller keeps the field read and
 * the ledger parse at their original positions around this gate. Consumer
 * count: one call site.
 */
export function assertCorrectiveRecoveryOriginalJournal(
  value: unknown,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing restores the unknown-valued record shape the legacy isPlainRecord gate gave the caller before the ledger parse read .state (B-E18k byte-exact scope).
): asserts value is Record<string, unknown> {
  requireRepairBoundaryState(isPlainRecord(value), 'corrective recovery integrity differs');
}

// Verbatim local copy of the host-state successor-validator deny closure
// (B-E18l): the identical message template and the identical HostStateError
// class identity from the host-state-error leaf (re-exported by
// mastra-session-ledger) that host-state's deny throws for
// this retained vocabulary. host-state keeps its closure for the remaining
// deny sites in the same validator.
function denyRetainedRecoveryArchive(cause: string): never {
  throw new HostStateError(
    `historical corrective successor denied: ${cause}; denied at the successor transaction without any CAS write; history remains retained and fenced`,
  );
}

// Verbatim local copy of the host-state recordField helper (B-E18l): the same
// isRecord guard host-state imports and aliases as isObjectRecord, with the
// same body. host-state keeps its helper for its remaining callers.
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- verbatim mirror of the host-state recordField extraction helper: the candidate arrives unvalidated from the JSON parse seam; the guard plus the key read are the legacy extraction and the host-state original carries the same pre-existing finding (B-E18l byte-exact scope).
function recordField(value: unknown, key: string): unknown {
  return isObjectRecord(value) ? value[key] : undefined;
}

/**
 * B-E18l verbatim migration of the host-state retained corrective recovery
 * archive audit loop (commitHistoricalCorrectiveSuccessor, the successor
 * validator's retained-archive audit, B-E18k inventory site 3): the archived
 * base/predecessor journal references (recovery-1..N) join the retained
 * audit set, their items resolving with the same role/profile at the same
 * index in B. Per reference, in the legacy order: the recovery-kind plus
 * CorrectiveExecutionRecovery/v1 filter, the safe-repository byte read under
 * the legacy label 'historical corrective recovery archive' inside the try
 * (the per-iteration requireSafeRepositoryAccess availability assert stays
 * inside it), the sha256 comparison against the reference digest, the JSON
 * parse with the original_journal and state field extraction and the ledger
 * parse, each failure denied under the same single message through the
 * verbatim deny mirror, and the retained items collected from the completed
 * waves then the current items. The caller keeps the audit-set comment and
 * the downstream role/profile index audit at their original positions around
 * the returned collection. Consumer count: one call site.
 */
export function auditRetainedRecoveryArchives(
  references: readonly LifecycleArtifactReference[],
  repositoryRoot: string,
): MastraLedgerItem[] {
  const archivedItems: MastraLedgerItem[] = [];

  for (const ref of references) {
    if (ref.kind !== 'recovery' || ref.artifact_schema !== 'CorrectiveExecutionRecovery/v1') continue;
    let archiveBytes: Buffer;

    try {
      archiveBytes = requireSafeRepositoryAccess(repositoryRoot).readBytes(
        ref.path,
        'historical corrective recovery archive',
      );
    } catch {
      denyRetainedRecoveryArchive('retained corrective recovery archive differs from its reference');
    }

    if (createHash('sha256').update(archiveBytes!).digest('hex') !== ref.sha256)
      denyRetainedRecoveryArchive('retained corrective recovery archive differs from its reference');
    let archiveState: ReturnType<typeof parseMastraSessionLedgerState>;

    try {
      const archive: unknown = JSON.parse(archiveBytes!.toString('utf8'));
      const originalJournal: unknown = recordField(archive, 'original_journal');

      archiveState = parseMastraSessionLedgerState(recordField(originalJournal, 'state'));
    } catch {
      denyRetainedRecoveryArchive('retained corrective recovery archive differs from its reference');
    }

    archivedItems.push(...archiveState!.completed.flatMap((wave) => wave.items), ...archiveState!.items);
  }

  return archivedItems;
}

// Verbatim local copy of the host-state sameJson comparison helper (B-E18m):
// the identical canonical-encoding comparison with the same default encoder
// the host-state binding gate relied on. host-state keeps its helper for its
// remaining callers.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of the host-state sameJson comparison helper: the canonical encoders and operands are unknown by design at this boundary (B-E18m byte-exact scope).
function sameJson(left: unknown, right: unknown, encode = canonicalJson): boolean {
  return encode(left) === encode(right);
}

/**
 * B-E18m verbatim migration of the inventory gate of the host-state expired
 * corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * row-count versus correction-generation comparison and the archive-count
 * versus row-count comparison under the single message 'expired corrective
 * recovery archive inventory differs'. The legacy host-state requireState
 * and this module's requireRepairBoundaryState are the same check (throw
 * HostStateError when the condition is false), so the error class, message
 * and evaluation order are unchanged. The caller keeps the database row
 * query, the archive reference map build and the remaining gates at their
 * original positions around this gate; the two length/size reads are passed
 * as the scalars they produced (pure property reads, so the short-circuit
 * position is unobservable). Consumer count: one call site.
 */
export function assertExpiredCorrectiveArchiveInventory(
  rowCount: number,
  correctionGeneration: number,
  archiveCount: number,
): void {
  requireRepairBoundaryState(
    rowCount === correctionGeneration && archiveCount === rowCount,
    'expired corrective recovery archive inventory differs',
  );
}

/**
 * B-E18q verbatim migration of the duplicate-authority gate (G2) of the
 * host-state expired corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * distinct predecessor-set size versus the predecessor-attempt list length
 * comparison under the single message 'duplicate corrective writer
 * authority', thrown as the same HostStateError. The legacy host-state
 * requireState and this module's requireRepairBoundaryState are the same
 * check (throw HostStateError when the condition is false), so the error
 * class, message and evaluation order are unchanged. The caller keeps the
 * predecessor-set build, the protected work digest computation and the
 * remaining gates at their original positions around this gate; the two
 * size/length reads are passed as the scalars they produced (pure property
 * reads, so the short-circuit position is unobservable, following the
 * B-E18m scalar precedent). Consumer count: one call site.
 */
export function assertCorrectiveWriterAuthorityUnique(
  predecessorSetSize: number,
  predecessorAttemptCount: number,
): void {
  requireRepairBoundaryState(predecessorSetSize === predecessorAttemptCount, 'duplicate corrective writer authority');
}

/**
 * B-E18m verbatim migration of the per-row archive binding gate of the
 * host-state expired corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * stored generation comparison against the row index, the reference
 * source_revision and scope_id comparisons against the work binding fields,
 * the canonical ac_ids comparison and the sha256 payload digest cross-check,
 * in the same order under the single message 'expired corrective recovery
 * archive binding differs'. The legacy host-state requireState and this
 * module's requireRepairBoundaryState are the same check (throw
 * HostStateError when the condition is false), so the error class, message
 * and evaluation order are unchanged. The asserted narrowing restores the
 * defined reference the legacy conjunction gave the caller before the
 * safe-repository byte read and the bytes gate read ref.path and ref.sha256.
 * The caller keeps the reference lookup and the byte read at their original
 * positions around this gate. Consumer count: one call site.
 */
export function assertExpiredCorrectiveArchiveRowBinding(
  row: { readonly generation: number; readonly payload: string; readonly digest: string },
  index: number,
  ref: LifecycleArtifactReference | undefined,
  workSourceRevision: string,
  scopeId: string,
  acIds: readonly string[],
): asserts ref is LifecycleArtifactReference {
  requireRepairBoundaryState(
    row.generation === index + 1 &&
      ref?.source_revision === workSourceRevision &&
      ref.scope_id === scopeId &&
      sameJson(ref.ac_ids, acIds) &&
      createHash('sha256').update(row.payload).digest('hex') === row.digest,
    'expired corrective recovery archive binding differs',
  );
}

/**
 * B-E18m verbatim migration of the per-row archive bytes gate of the host-
 * state expired corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * safe-repository bytes comparison against the payload plus newline and the
 * sha256 comparison against the reference digest, in the same order under
 * the single message 'expired corrective recovery archive bytes differ'.
 * The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The caller keeps the byte read and the remaining gates at
 * their original positions around this gate. Consumer count: one call site.
 */
export function assertExpiredCorrectiveArchiveRowBytes(bytes: Buffer, payload: string, sha256: string): void {
  requireRepairBoundaryState(
    bytes.equals(Buffer.from(payload + '\n')) && createHash('sha256').update(bytes).digest('hex') === sha256,
    'expired corrective recovery archive bytes differ',
  );
}

/**
 * B-E18n verbatim migration of the parsed-archive null gate (G5) of the
 * host-state expired corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * single `archive !== null` condition under the single message 'expired
 * corrective recovery archived work or Journal differs', thrown as the same
 * HostStateError. The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The asserted narrowing restores the defined archive record
 * the legacy gate gave the caller before the original_journal field read.
 * The caller keeps the computed nullable archive record - the JSON parse
 * plus isPlainRecord ternary - at its original position around this gate;
 * the remaining gates stay inline. Consumer count: one call site.
 */
export function assertExpiredCorrectiveArchiveRecord(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the computed nullable archive record stays the unknown-valued record shape the legacy gate read field by field (B-E18n byte-exact scope).
  archive: Readonly<Record<string, unknown>> | null,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing keeps the unknown-valued record shape the legacy gate gave the caller via the asserted-expression mechanism (B-E18n byte-exact scope).
): asserts archive is Readonly<Record<string, unknown>> {
  requireRepairBoundaryState(archive !== null, 'expired corrective recovery archived work or Journal differs');
}

/**
 * B-E18n verbatim migration of the archived original_journal record gate
 * (G6) of the host-state expired corrective recovery archive writer-result
 * reader (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4):
 * the same isPlainRecord condition under the same single message 'expired
 * corrective recovery archived work or Journal differs', thrown as the same
 * HostStateError. The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The asserted narrowing restores the unknown-valued record
 * shape the legacy gate gave the caller before the ledger parse read .state.
 * The caller keeps the field read and the ledger parse at their original
 * positions around this gate. Consumer count: one call site.
 */
export function assertExpiredCorrectiveArchivedJournalRecord(
  value: unknown,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing restores the unknown-valued record shape the legacy isPlainRecord gate gave the caller before the ledger parse read .state (B-E18n byte-exact scope).
): asserts value is Record<string, unknown> {
  requireRepairBoundaryState(isPlainRecord(value), 'expired corrective recovery archived work or Journal differs');
}

/**
 * B-E18n verbatim migration of the archived original_work validity gate
 * (G7) of the host-state expired corrective recovery archive writer-result
 * reader (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4):
 * the same validateWorkState condition under the same single message
 * 'expired corrective recovery archived work is invalid', thrown as the same
 * HostStateError. The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The asserted narrowing restores the WorkState the legacy
 * gate gave the caller before the binding validation and the remaining
 * gates. The caller keeps the field read and the binding validation at their
 * original positions around this gate. Consumer count: one call site.
 */
export function assertExpiredCorrectiveArchivedWorkValidity(value: unknown): asserts value is WorkState {
  requireRepairBoundaryState(validateWorkState(value), 'expired corrective recovery archived work is invalid');
}

/**
 * B-E18o verbatim migration of the main 12-conjunct gate (G8) of the
 * host-state expired corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * archive schema literal, the work_id/attempt identity comparisons against
 * the caller inputs, the stored generation comparison against the row
 * generation, the archived journal workspace_id/work_id/attempt comparisons
 * against the workspace and caller inputs, the archived work run_id
 * comparison against the caller run, the protected work digest comparison,
 * the correction_count comparison against the row index, the canonical
 * archived journal digest comparison against the archived original_journal
 * version digest, and the generation/authority fallback pair - in the same
 * order under the single message 'expired corrective recovery archived work
 * or Journal differs', thrown as the same HostStateError. The legacy
 * host-state requireState and this module's requireRepairBoundaryState are
 * the same check (throw HostStateError when the condition is false), so the
 * error class, message and evaluation order are unchanged. Method-level and
 * caller-level values arrive as explicit parameters following the B-E18m
 * scalar precedent: there the two length/size reads became scalars because
 * they were pure property reads, so the short-circuit position is
 * unobservable; here version(archivedWork) - a pure host-state helper call
 * over the validated archived work - is likewise computed at the call site
 * and passed as archivedWorkVersion for the same reason. The recordField
 * (B-E18l) and sameJson (B-E18m) mirrors and the exported pure
 * runtimeCodeContinuationProtectedWorkDigest import keep the conjunction
 * verbatim; host-state keeps its own helpers for its remaining callers. The
 * caller keeps the archive record build, the original_journal field read,
 * the ledger parse, the work-session binding validation and the remaining
 * gates at their original positions around this gate. Consumer count: one
 * call site.
 */
export function assertExpiredCorrectiveArchiveMainConjunction(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the archive record stays the unknown-valued record shape the legacy conjunction read field by field (B-E18o byte-exact scope).
  archive: Readonly<Record<string, unknown>>,
  generation: number,
  workId: string,
  attempt: number,
  workspaceId: string,
  archivedJournal: MastraSessionLedgerState,
  archivedWork: WorkState,
  runId: string | null,
  protectedWorkDigest: string,
  index: number,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim legacy contract: the archived original_journal version value stays unknown at this boundary exactly as the legacy recordField operand was (B-E18o byte-exact scope).
  originalJournalVersion: unknown,
  correctionGeneration: number,
  journalVersion: StateVersion,
  workVersion: StateVersion,
  archivedWorkVersion: StateVersion | null,
): void {
  requireRepairBoundaryState(
    archive.schema === 'CorrectiveExecutionRecovery/v1' &&
      archive.work_id === workId &&
      archive.attempt === attempt &&
      archive.generation === generation &&
      archivedJournal.workspace_id === workspaceId &&
      archivedJournal.work_id === workId &&
      archivedJournal.attempt === attempt &&
      archivedWork.execution.run_id === runId &&
      runtimeCodeContinuationProtectedWorkDigest(archivedWork) === protectedWorkDigest &&
      archivedWork.lifecycle.assurance.correction_count === index &&
      canonicalJsonDigest(archivedJournal) === recordField(originalJournalVersion, 'digest') &&
      (generation < correctionGeneration ||
        (sameJson(originalJournalVersion, journalVersion) && sameJson(archivedWorkVersion, workVersion))),
    'expired corrective recovery archived work or Journal differs',
  );
}

/**
 * B-E18q verbatim migration of the missing-results gate (G10) of the
 * host-state expired corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * remaining predecessor-set size must be zero after the writer-result loop
 * consumed every predecessor attempt id, under the single message 'expired
 * corrective recovery is missing archived writer results', thrown as the
 * same HostStateError. The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The caller keeps the writer-result loop - which owns the
 * predecessor-deletion side effect that makes this gate meaningful - at its
 * original position; the set size is passed as the scalar it produced (pure
 * property read, so the short-circuit position is unobservable, following
 * the B-E18m scalar precedent). The writer-result loop itself migrated in
 * B-E18p (assertExpiredCorrectiveArchiveWriterResults, below), mutating the
 * same caller-owned Set in place. Consumer count: one call site.
 */
export function assertExpiredCorrectiveRecoveryWriterResultsPresent(remainingPredecessorCount: number): void {
  requireRepairBoundaryState(
    remainingPredecessorCount === 0,
    'expired corrective recovery is missing archived writer results',
  );
}

/**
 * B-E18p verbatim migration of the writer-result loop (G9) of the host-state
 * expired corrective recovery archive writer-result reader
 * (#assertArchivedCorrectiveWriterResults, B-E18k inventory site 4): the
 * per-item writer gate over the archived items - the writer reservation
 * extraction with its missing-writer skip, the correction-generation
 * comparison against the row index, the predecessor attempt deletion, the
 * observation/request action identity comparison and the archived and
 * current completed-source journal observation matches - in the same order
 * under the single message 'expired corrective recovery archived writer
 * result differs', thrown as the same HostStateError. The legacy host-state
 * requireState and this module's requireRepairBoundaryState are the same
 * check (throw HostStateError when the condition is false), so the error
 * class, message and evaluation order are unchanged. The predecessor
 * attempt Set is passed as an explicit parameter and mutated in place
 * exactly as the legacy conjunction mutated the caller-owned Set:
 * Set.prototype.delete mutates the receiver and returns its boolean result
 * at the same short-circuit position of the same conjunction, so the
 * caller's missing-results gate reads the same mutated Set (in-place
 * mutation is the verbatim-equivalent form of the two options the B-E18p
 * assignment weighed; returning delete results would re-shape the caller
 * gate). The caller keeps the archived item construction, the
 * duplicate-authority gate and the missing-results gate at their original
 * positions. Consumer count: one call site.
 */
export function assertExpiredCorrectiveArchiveWriterResults(
  items: readonly MastraLedgerItem[],
  index: number,
  predecessorIds: Set<string>,
  archivedWork: WorkState,
  work: WorkState,
): void {
  for (const item of items) {
    const writer = item.host_reservation?.receipt.attempt;

    if (!writer) continue;
    requireRepairBoundaryState(
      writer.correction_generation === index &&
        predecessorIds.delete(writer.attempt_id) &&
        item.observation?.action_id === item.request.action_id &&
        completedSourceJournalObservationMatches(archivedWork, item) &&
        completedSourceJournalObservationMatches(work, item),
      'expired corrective recovery archived writer result differs',
    );
  }
}

/**
 * B-E18r verbatim migration of the CorrectiveExecutionRecovery/v1 archive
 * row construction of the host-state corrective writer (B-E18k inventory
 * site 2, writer side - the counterpart of the B-E18k/B-E18l reader gates
 * above): the archive row is built at the same evaluation position - the
 * schema literal, the work_id and attempt identity fields, the generation,
 * the archived original work and the original_journal record pairing the
 * expected journal version with the retained journal state - and returned
 * field-for-field with the same shape, so the caller's describe
 * canonicalization of the archive bytes, the reference schema read and the
 * canonicalJson/canonicalJsonDigest reads are byte-identical. The legacy
 * literal read its operands left-to-right as properties; the builder takes
 * them as parameters evaluated at the call site in the same order (pure
 * reads, so the position is unobservable). The surrounding store wiring -
 * the describe write-projection calls and the reference build - stays in
 * host-state at their original positions. Consumer count: one call site.
 */
export function buildCorrectiveRecoveryArchive(
  workId: string,
  attempt: number,
  generation: number,
  originalWork: WorkState,
  originalJournalVersion: StateVersion,
  originalJournalState: MastraSessionLedgerState,
) {
  return {
    schema: 'CorrectiveExecutionRecovery/v1',
    work_id: workId,
    attempt,
    generation,
    original_work: originalWork,
    original_journal: { version: originalJournalVersion, state: originalJournalState },
  };
}

/**
 * B-E18s verbatim migration of the beforeimage structure gate of the
 * host-state consumer migration restore-plan reader (readRestorePlan inside
 * #consumerMigrationState, B-E18h inventory #6): the parsed plan record
 * check, the beforeimage record check, the canonical beforeimage table key
 * set comparison against the migration table list and the all-arrays check
 * of the beforeimage table values - in the same order under the single
 * message 'consumer migration beforeimage tables differ', thrown as the
 * same HostStateError. The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The migration table list is passed as an explicit parameter
 * (the closure constant the legacy conjunction compared the canonical keys
 * against); the beforeimage property reads stay inside the gate at their
 * short-circuit positions in the same conjunction order (pure property
 * reads, so the positions are unobservable, following the B-E18m scalar
 * precedent), and the asserted narrowing restores the beforeimage record
 * the legacy conjunction gave the caller via the asserted-expression
 * mechanism (B-E18e precedent) before the caller's beforeValue read. The
 * caller keeps the JSON parse at its original position around this gate;
 * the per-table and row payload gates migrate below. Consumer count: one
 * call site.
 */
export function assertConsumerMigrationBeforeImageTables(
  parsed: unknown,
  tables: readonly string[],
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing keeps the unknown-valued record shapes the legacy conjunction gave the caller via the asserted-expression mechanism (B-E18s byte-exact scope).
): asserts parsed is Record<string, unknown> & { readonly before: Record<string, unknown> } {
  requireRepairBoundaryState(
    isPlainRecord(parsed) &&
      isPlainRecord(parsed.before) &&
      sameJson(Object.keys(parsed.before).sort(), [...tables].sort()) &&
      Object.values(parsed.before).every(Array.isArray),
    'consumer migration beforeimage tables differ',
  );
}

/**
 * B-E18s verbatim migration of the per-table beforeimage array gate of the
 * host-state consumer migration restore-plan reader (readRestorePlan inside
 * #consumerMigrationState, B-E18h inventory #6): the same Array.isArray
 * condition on the read beforeimage table value under the same single
 * message 'consumer migration beforeimage tables differ' as the structure
 * gate above, thrown as the same HostStateError. The legacy host-state
 * requireState and this module's requireRepairBoundaryState are the same
 * check (throw HostStateError when the condition is false), so the error
 * class, message and evaluation order are unchanged. The caller keeps the
 * table field read and the row loop at their original positions around this
 * gate. Consumer count: one call site.
 */
export function assertConsumerMigrationBeforeImageTableRows(value: unknown): asserts value is unknown[] {
  requireRepairBoundaryState(Array.isArray(value), 'consumer migration beforeimage tables differ');
}

/**
 * B-E18s verbatim migration of the row record gate of the host-state
 * consumer migration restore-plan reader (readRestorePlan inside
 * #consumerMigrationState, B-E18h inventory #6): the same isPlainRecord
 * condition under the same single message 'consumer migration row payload
 * invalid', thrown as the same HostStateError. The legacy host-state
 * requireState and this module's requireRepairBoundaryState are the same
 * check (throw HostStateError when the condition is false), so the error
 * class, message and evaluation order are unchanged. The asserted narrowing
 * restores the unknown-valued record shape the legacy gate gave the caller
 * via the asserted-expression mechanism before the caller's payload field
 * read. The caller keeps the row iteration and the field read at their
 * original positions around this gate. Consumer count: one call site.
 */
export function assertConsumerMigrationRowRecord(
  value: unknown,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing restores the unknown-valued record shape the legacy gate gave the caller before the payload field read (B-E18s byte-exact scope).
): asserts value is Record<string, unknown> {
  requireRepairBoundaryState(isPlainRecord(value), 'consumer migration row payload invalid');
}

/**
 * B-E18s verbatim migration of the row payload gate of the host-state
 * consumer migration restore-plan reader (readRestorePlan inside
 * #consumerMigrationState, B-E18h inventory #6): the same typeof string
 * condition under the same single message 'consumer migration row payload
 * invalid' as the row record gate above, thrown as the same HostStateError.
 * The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The asserted narrowing restores the string payload the
 * legacy gate gave the caller before the row decode reads it as UTF-8 bytes.
 * The caller keeps the payload field read and the row decode at their
 * original positions around this gate. Consumer count: one call site.
 */
export function assertConsumerMigrationRowPayload(
  value: unknown,
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim typeof conjunct migrated byte-exact from the legacy row payload gate (B-E18s): the same typeof condition in the same position as the legacy conjunction.
): asserts value is string {
  requireRepairBoundaryState(typeof value === 'string', 'consumer migration row payload invalid');
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * B-E18u verbatim migration of the workflow-run status gate of the host-
 * state consumer migration workflow-store inspection (the verifyWorkflowStore
 * closure inside runConsumerMigrationState, B-E18s inventory deferred row):
 * the per-row terminal-status conjunction over every mastra_workflow_snapshot
 * row - the snapshot JSON parse, the plain-record status read and the
 * suspended/success/failed/canceled status set membership - in the same order
 * under the single message 'consumer workflow run remains unknown or
 * inflight', thrown as the same HostStateError. Parse-error semantics stay
 * verbatim: the legacy gate does not catch JSON.parse throws, so a malformed
 * snapshot SyntaxError propagates out of the every() short-circuit and the
 * surrounding finally blocks unchanged; the extracted gate keeps the same
 * un-caught propagation. The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The caller keeps the snapshot query at its original position
 * around this gate; the per-row parse stays inside the gate verbatim.
 * Consumer count: one call site.
 */
export function assertConsumerWorkflowRunStatuses(runs: readonly { readonly snapshot: string }[]): void {
  requireRepairBoundaryState(
    runs.every((row) => {
      const parsed: unknown = JSON.parse(row.snapshot);
      const status: unknown = isPlainRecord(parsed) ? parsed.status : undefined;

      return status === 'suspended' || status === 'success' || status === 'failed' || status === 'canceled';
    }),
    'consumer workflow run remains unknown or inflight',
  );
}

/**
 * B-E18t verbatim migration of the CorrectiveAssignmentAuthorization/v1
 * authorization payload construction of the host-state corrective writer
 * (B-E18r residual inventory, writer side - the counterpart of the
 * B-E18r recovery-archive row builder): the payload literal is built at the
 * same evaluation position - the schema literal, the work identity and
 * attempt fields, the run identity pair, the engine run identity, the
 * correction generation, the source binding fields, the implementation
 * fingerprint, the ac, allowed-path and stage selections, the predecessor
 * and failed-action id projections, the user instruction reference, the
 * issuance timestamp fallback and the three version stamps - and returned
 * field-for-field with the same shape, so the caller's
 * correctiveAssignmentAuthorizationSchema.parse and the describe
 * canonicalization of the authority bytes are byte-identical. The legacy
 * literal read its operands left-to-right as properties; the builder takes
 * them as parameters evaluated at the call site in the same order (the
 * doubled run_id property read becomes a single parameter read, and the two
 * pure array projections are computed at the same call position, so neither
 * is observable). The surrounding zod parse, describe write-projection and
 * reference build stay in host-state at their original positions. Consumer
 * count: one call site.
 */
export function buildCorrectiveAssignmentAuthorizationPayload(
  workId: string,
  attempt: number,
  // The source expression work.execution.run_id is statically string | null
  // (WorkState execution type); the parameter keeps that exact static type so
  // the migrated literal keeps its original inferred field shape (the legacy
  // literal was unchecked only because parse takes unknown).
  runId: string | null,
  engineRunId: string,
  correctionGeneration: number,
  sourceRevision: string,
  scopeId: string,
  configDigest: string,
  implementationFingerprint: string,
  acIds: readonly string[],
  allowedPaths: readonly string[],
  stageIds: readonly string[],
  predecessorAttemptIds: readonly string[],
  failedActionIds: readonly string[],
  userInstructionRef: string,
  issuedAt: string,
  workVersion: StateVersion | null,
  ledgerVersion: StateVersion | null,
  journalVersion: StateVersion,
) {
  return {
    schema: 'CorrectiveAssignmentAuthorization/v1',
    work_id: workId,
    attempt,
    run_id: runId,
    base_run_id: runId,
    engine_run_id: engineRunId,
    correction_generation: correctionGeneration,
    source_revision: sourceRevision,
    scope_id: scopeId,
    config_digest: configDigest,
    implementation_fingerprint: implementationFingerprint,
    ac_ids: acIds,
    allowed_paths: allowedPaths,
    stage_ids: stageIds,
    predecessor_attempt_ids: predecessorAttemptIds,
    failed_action_ids: failedActionIds,
    user_instruction_ref: userInstructionRef,
    issued_at: issuedAt,
    work_version: workVersion,
    ledger_version: ledgerVersion,
    journal_version: journalVersion,
  };
}

/**
 * B-E18t verbatim migration of the CorrectiveFeedbackConsumption/v1
 * feedback payload construction of the host-state corrective writer (B-E18r
 * residual inventory): the payload literal is built at the same evaluation
 * position - the schema literal, the work identity and attempt fields, the
 * generation and the failed observation projection - and returned
 * field-for-field with the same shape, so the caller's describe
 * canonicalization of the feedback bytes is byte-identical. The legacy
 * literal read its operands left-to-right as properties; the builder takes
 * them as parameters evaluated at the call site in the same order (the pure
 * observation projection is computed at the same call position, so it is
 * unobservable). The surrounding describe write-projection and the
 * reference build stay in host-state at their original positions. Consumer
 * count: one call site.
 */
export function buildCorrectiveFeedbackConsumptionPayload(
  workId: string,
  attempt: number,
  generation: number,
  failedObservations: readonly MastraLedgerItem['observation'][],
) {
  return {
    schema: 'CorrectiveFeedbackConsumption/v1',
    work_id: workId,
    attempt,
    generation,
    failed_observations: failedObservations,
  };
}

// Verbatim local copy of the host-state MigrationRows shape (B-E18v): the
// migration table record type the legacy sameRows comparison consumed; the
// literal keys keep the legacy index-access types exactly as the legacy
// closure produced them under the checked project settings.
type MigrationRows = Record<
  'agent_host_state' | 'agent_host_mastra_session_ledger' | 'agent_host_governance',
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the migration rows keep the host-state Record shape the legacy sameRows comparison consumed, with unknown-valued row payloads by design (B-E18v byte-exact scope).
  Record<string, unknown>[]
>;

// Verbatim local copy of the host-state migration table tuple type (B-E18v):
// the legacy closure constant the sameRows comparison iterated.
type MigrationTables = readonly ['agent_host_state', 'agent_host_mastra_session_ledger', 'agent_host_governance'];

// Verbatim local copy of the host-state sameRecords comparison helper (B-E18v):
// the identical ordered record comparison the legacy baseline retry gate
// relied on. host-state keeps its helper for its remaining callers.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of the host-state sameRecords comparison helper: the expected value stays unknown by design at this boundary exactly as the legacy closure operand was (B-E18v byte-exact scope).
function sameRecords(actual: readonly unknown[], expected: unknown): boolean {
  return (
    Array.isArray(expected) &&
    actual.length === expected.length &&
    actual.every((row, index) => sameJson(row, expected[index]))
  );
}

// Verbatim local copy of the host-state sameRows comparison helper (B-E18v):
// the identical migration-tables row comparison with the same Boolean wrap;
// the legacy closure constant tables arrives as an explicit parameter typed
// as the legacy literal tuple (the B-E18s explicit-parameter precedent).
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of the host-state sameRows comparison helper: the expected value stays unknown by design at this boundary exactly as the legacy closure operand was (B-E18v byte-exact scope).
function sameRows(actual: MigrationRows, expected: unknown, tables: MigrationTables): boolean {
  return Boolean(
    isObjectRecord(expected) &&
    sameJson(Object.keys(actual).sort(), Object.keys(expected).sort()) &&
    tables.every((table) => sameRecords(actual[table], expected[table])),
  );
}

/**
 * B-E18v verbatim migration of the baseline retry gate of the host-state
 * consumer migration workflow-store inspection (the five-conjunct baseline
 * retry conjunction inside the second transaction of #consumerMigrationState,
 * B-E18h inventory #6 deferred row): the stored payload digest cross-check,
 * the plan status literal comparison, the canonical binding comparison, the
 * rows comparison against the recorded afterimage and the admissions
 * comparison against the recorded admissions - in the same order under the
 * single message 'consumer migration baseline retry differs', thrown as the
 * same HostStateError. The legacy host-state requireState and this module's
 * requireRepairBoundaryState are the same check (throw HostStateError when
 * the condition is false), so the error class, message and evaluation order
 * are unchanged. The two side-effecting closures the legacy conjunction
 * short-circuited through - readRows() (the per-table database reads with
 * their row decode and migration row value recording) and admissions() (the
 * admission attempt query) - arrive as explicit function parameters and are
 * invoked at the identical short-circuit positions inside this conjunction,
 * so the evaluation order and throw surfacing are identical by construction:
 * a failed earlier conjunct never calls them and a throw from either
 * closure surfaces at the same position as the legacy conjunction. The pure
 * operands follow the established precedents: the payload digest comparison
 * is the verbatim sha256 cross-check the B-E18m row binding gate inlined
 * (the legacy digestPlan closure is the same createHash sha256 hex
 * computation), the plan record stays the unknown-valued dictionary shape
 * the legacy conjunction read field by field, and the migration table list
 * arrives as an explicit parameter (the B-E18s explicit-parameter precedent).
 * The caller keeps the stored plan parse, the plan record ternary and the
 * callback invocation at their original positions around this gate. Consumer
 * count: one call site.
 */
export function assertConsumerMigrationBaselineRetry(
  prior: { readonly payload: string; readonly digest: string },
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the parsed stored plan stays the unknown-valued record shape the legacy conjunction read field by field (B-E18v byte-exact scope).
  plan: Readonly<Record<string, unknown>>,
  binding: MaintenanceFenceBinding,
  tables: MigrationTables,
  readRows: () => MigrationRows,
  admissions: () => unknown[],
): void {
  requireRepairBoundaryState(
    createHash('sha256').update(prior.payload).digest('hex') === prior.digest &&
      plan.status === 'baseline' &&
      sameJson(plan.binding, binding) &&
      sameRows(readRows(), plan.after, tables) &&
      sameRecords(admissions(), plan.admissions),
    'consumer migration baseline retry differs',
  );
}
