// oxlint-disable-next-line import/no-cycle -- HostStateError is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError } from '../orchestration/mastra-session-ledger.js';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../contracts/canonical-json-core.js';
import type { WorkItemSelection } from './runtime-config.js';
import { createHash } from 'node:crypto';

/**
 * Typed boundary for the intake payload inspection gates decoded by
 * host-state.ts (anti-slop campaign B-E18y, the intake family of the
 * B-E18x inventory; coordinator-approved new module for this lane).
 *
 * Placement decision (cohesion): a new sibling boundary module rather than
 * an extension of repair-payload-boundary.ts or host-persisted-row.ts. One
 * boundary module per payload domain matches the existing campaign seams
 * (task-source, repair, receipt, governance). The intake payload is the
 * VidaLocalSessionIntake/v1 session-intake artifact family read by the
 * recovery and repair readers; repair-payload-boundary.ts owns the repair
 * operation/snapshot family, not the intake artifact reads.
 *
 * B-E18x inventory disposition (verified by rg against this worktree's
 * host-state.ts):
 *
 * - Site A (migrated here, B-E18y): host-state #assertUnpreparedWorkContext,
 *   the unprepared recovery original intake gate. The single requireState
 *   conjunction - intake bytes length <= 32768, sha256 match against the
 *   artifact reference, native_session_handle === operatorHandle,
 *   isPlainRecord(work_item), work_item.id === identity.work_id,
 *   canonicalJsonDigest(work_item) === binding.work_item_digest - moved
 *   verbatim in legacy order under the legacy message 'unprepared recovery
 *   original intake differs'. The caller keeps the artifact reference find,
 *   the missing-reference throw ('unprepared recovery original intake
 *   missing'), the readBytes call with the 'unprepared original intake'
 *   label and the parseStoredRecord parse (label 'unprepared recovery
 *   original intake'); the parsed intake value is not consumed after the
 *   gate (rg-verified: its only uses are the four gate conjunctions), so
 *   the gate takes the parsed value as an explicit parameter and the parse
 *   stays at its original position. Consumer count: one call site.
 * - Site B (migrated here, B-E18z): the session producer original intake
 *   reader of host-state #assertSessionProducerContext, both of its gates:
 *   the size/sha256 conjunction under 'session producer original intake
 *   changed' and the schema/id/digest/sameJson selection-projection
 *   conjunction under 'session producer selection differs from original
 *   admitted item'. The raw JSON.parse silent-null fallback derivation
 *   (parsedIntake, admittedItemValue, admittedItem) stays caller-side per
 *   the assignment; the second gate receives the derived admitted item as
 *   an explicit parameter. Consumer count: one call site per gate.
 * - Site C (reference-only): the initial Source continuation retained
 *   intake path/bytes check (host-state, 'initial Source continuation
 *   retained intake path or bytes changed'); reference-only for this
 *   campaign family, not migrated by this lane.
 * - Site D (migrated here across B-E18aa and B-E18ab): the
 *   configured-frontier repair original intake gates of host-state
 *   #configuredFrontierRepairBinding - the length===1 uniqueness gate
 *   ('configured-frontier repair requires the original accepted intake')
 *   and the size/sha256 bytes gate ('configured-frontier repair original
 *   intake bytes differ', B-E18aa), plus the assertIntakeItem assertion
 *   helper's type gate ('configured-frontier repair original task or
 *   attribution differs', B-E18ab), moved verbatim. The caller keeps the
 *   artifact reference filter, the reference selection and the readBytes
 *   call, and the parsed-intake silent-null derivation, the
 *   twelve-conjunction main gate and the selection construction stay
 *   inline per the assignments. Consumer count: one call site per gate.
 *
 * Single-owner decision: this module owns the intake inspection gates
 * migrated verbatim from host-state; the remaining intake sites keep their
 * inline gates until their lanes migrate them. The legacy host-state
 * requireState and this module's requireIntakeBoundaryState are the same
 * check (throw HostStateError when the condition is false), so the error
 * class, message and evaluation order are unchanged.
 */

function requireIntakeBoundaryState(condition: boolean, message: string): asserts condition {
  if (!condition) throw new HostStateError(message);
}

/**
 * B-E18y verbatim migration of site A of the B-E18x intake inventory: the
 * unprepared recovery original intake gate of host-state
 * #assertUnpreparedWorkContext. The six-conjunction requireState moved
 * verbatim in legacy order under the legacy message 'unprepared recovery
 * original intake differs', thrown as the same HostStateError. The caller
 * keeps the artifact reference find, the missing-reference throw, the
 * readBytes call and the parseStoredRecord parse at their original
 * positions around this gate; the parsed intake record is passed in as an
 * explicit parameter because the intake value is not consumed after the
 * gate. Consumer count: one call site.
 */
export function assertUnpreparedRecoveryOriginalIntake(
  bytes: Buffer,
  expectedSha256: string,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the caller's parseStoredRecord result is the unknown-valued record shape the legacy conjunctions read field by field (B-E18y byte-exact scope).
  intake: Record<string, unknown>,
  operatorHandle: string,
  workId: string,
  workItemDigest: string,
): void {
  requireIntakeBoundaryState(
    bytes.length <= 32768 &&
      createHash('sha256').update(bytes).digest('hex') === expectedSha256 &&
      intake.native_session_handle === operatorHandle &&
      isPlainRecord(intake.work_item) &&
      intake.work_item.id === workId &&
      canonicalJsonDigest(intake.work_item) === workItemDigest,
    'unprepared recovery original intake differs',
  );
}

// Verbatim local copy of the host-state sameJson comparison helper (B-E18z):
// the identical canonical-encoding comparison with the same default encoder
// the host-state session producer selection gate relied on. host-state keeps
// its helper for its remaining callers; repair-payload-boundary carries the
// identical B-E18m mirror. The canonical owner does not export the helper,
// so this documented verbatim mirror follows the established precedent.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of the host-state sameJson comparison helper: the canonical encoders and operands are unknown by design at this boundary (B-E18z byte-exact scope).
function sameJson(left: unknown, right: unknown, encode = canonicalJson): boolean {
  return encode(left) === encode(right);
}

/**
 * B-E18z verbatim migration of site B gate 1 of the B-E18x intake
 * inventory: the session producer original intake size and sha256 gate of
 * host-state #assertSessionProducerContext. The two-conjunction requireState
 * moved verbatim under the legacy message 'session producer original intake
 * changed', thrown as the same HostStateError. The caller keeps the artifact
 * reference find, the missing-reference throw and the readBytes call at
 * their original positions before this gate; the parse and the admitted-item
 * derivation follow it at their original positions. Consumer count: one
 * call site.
 */
export function assertSessionProducerOriginalIntakeUnchanged(bytes: Buffer, expectedSha256: string): void {
  requireIntakeBoundaryState(
    bytes.length <= 32768 && createHash('sha256').update(bytes).digest('hex') === expectedSha256,
    'session producer original intake changed',
  );
}

/**
 * B-E18z verbatim migration of site B gate 2 of the B-E18x intake
 * inventory: the session producer selection-projection gate of host-state
 * #assertSessionProducerContext. The four-conjunction requireState - schema
 * 'WorkItem/v1', work-item id against the context work id, canonical digest
 * against the binding work_item_digest, and the canonical-encoding sameJson
 * comparison of the five-field selection projection - moved verbatim in
 * legacy order under the legacy message 'session producer selection differs
 * from original admitted item', thrown as the same HostStateError. The raw
 * JSON.parse silent-null fallback semantics (the parsedIntake,
 * admittedItemValue and admittedItem derivation) stay caller-side per the
 * assignment; the derived admitted item is passed in as an explicit
 * parameter because it is not consumed after the gate (rg-verified).
 * Consumer count: one call site.
 */
export function assertSessionProducerSelectionMatchesOriginalAdmittedItem(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the caller's derived admitted-item value is the unknown-valued record shape the legacy conjunctions read field by field (B-E18z byte-exact scope).
  admittedItem: Readonly<Record<string, unknown>> | null,
  workId: string,
  workItemDigest: string,
  selection: WorkItemSelection,
): void {
  requireIntakeBoundaryState(
    admittedItem?.schema === 'WorkItem/v1' &&
      admittedItem.id === workId &&
      canonicalJsonDigest(admittedItem) === workItemDigest &&
      sameJson(
        {
          kind: admittedItem.canonical_kind,
          intent: admittedItem.intent,
          project: admittedItem.project_id,
          risk_flags: admittedItem.risk_flags,
          labels: admittedItem.labels,
        },
        {
          kind: selection.kind,
          intent: selection.intent,
          project: selection.project,
          risk_flags: selection.risk_flags,
          labels: selection.labels,
        },
      ),
    'session producer selection differs from original admitted item',
  );
}

/**
 * B-E18aa verbatim migration of site D gate 1 of the B-E18x intake
 * inventory: the configured-frontier repair original intake uniqueness gate
 * of host-state #configuredFrontierRepairBinding. The single-conjunction
 * requireState moved verbatim under the legacy message 'configured-frontier
 * repair requires the original accepted intake', thrown as the same
 * HostStateError. The caller keeps the artifact reference filter, the
 * reference selection and the readBytes call at their original positions
 * around this gate; the filtered intake reference array is passed in as an
 * explicit parameter. Consumer count: one call site.
 */
export function assertConfiguredFrontierRepairOriginalIntakeAccepted(intakes: readonly unknown[]): void {
  requireIntakeBoundaryState(intakes.length === 1, 'configured-frontier repair requires the original accepted intake');
}

/**
 * B-E18aa verbatim migration of site D gate 2 of the B-E18x intake
 * inventory: the configured-frontier repair original intake bytes
 * size/sha256 gate of host-state #configuredFrontierRepairBinding. The
 * two-conjunction requireState moved verbatim under the legacy message
 * 'configured-frontier repair original intake bytes differ', thrown as the
 * same HostStateError. The caller keeps the artifact reference filter, the
 * reference selection and the readBytes call at their original positions
 * before this gate; the parsed-intake silent-null derivation, the
 * twelve-conjunction main gate and the selection construction stay
 * caller-side per the assignments. Consumer count: one call site.
 */
export function assertConfiguredFrontierRepairOriginalIntakeBytesUnchanged(
  bytes: Buffer,
  expectedSha256: string,
): void {
  requireIntakeBoundaryState(
    bytes.length <= 32768 && createHash('sha256').update(bytes).digest('hex') === expectedSha256,
    'configured-frontier repair original intake bytes differ',
  );
}

/**
 * B-E18ab verbatim migration of site D of the B-E18x intake inventory: the
 * configured-frontier repair original intake item type gate of host-state
 * #configuredFrontierRepairBinding. The assertIntakeItem assertion helper
 * moved verbatim: its requireState check - the record-shape gate plus the
 * seven field type checks (the schema, id, canonical_kind, intent and
 * project_id string fields, and the risk_flags and labels arrays of
 * strings) - stays in legacy order under the legacy message
 * 'configured-frontier repair original task or attribution differs', thrown
 * as the same HostStateError, with the same assertion type predicate the
 * legacy helper carried. The caller keeps the parsed-intake silent-null
 * derivation, the twelve-conjunction main gate and the selection
 * construction inline per the assignment. Consumer count: one call site.
 */
export function assertConfiguredFrontierRepairOriginalIntakeItem(value: unknown): asserts value is {
  schema: string;
  id: string;
  canonical_kind: WorkItemSelection['kind'];
  intent: WorkItemSelection['intent'];
  project_id: string;
  risk_flags: string[];
  labels: string[];
} {
  // oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- verbatim typeof conjuncts migrated byte-exact from the legacy assertIntakeItem helper (B-E18ab): the same typeof conditions in the same positions as the legacy conjunction.
  requireIntakeBoundaryState(
    isPlainRecord(value) &&
      typeof value.schema === 'string' &&
      typeof value.id === 'string' &&
      typeof value.canonical_kind === 'string' &&
      typeof value.intent === 'string' &&
      typeof value.project_id === 'string' &&
      Array.isArray(value.risk_flags) &&
      value.risk_flags.every((flag: unknown) => typeof flag === 'string') &&
      Array.isArray(value.labels) &&
      value.labels.every((label: unknown) => typeof label === 'string'),
    'configured-frontier repair original task or attribution differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters
}
