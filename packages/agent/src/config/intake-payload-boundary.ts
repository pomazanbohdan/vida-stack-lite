// oxlint-disable-next-line import/no-cycle -- HostStateError is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError } from '../orchestration/mastra-session-ledger.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/canonical-json-core.js';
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
 * - Site B (stays inline for a later lane): the session producer original
 *   intake reader (host-state, 'session producer original intake changed').
 * - Site C (reference-only): the initial Source continuation retained
 *   intake path/bytes check (host-state, 'initial Source continuation
 *   retained intake path or bytes changed'); reference-only for this
 *   campaign family, not migrated by this lane.
 * - Site D (stays inline for a later lane): the configured-frontier repair
 *   original intake bytes gate (host-state, 'configured-frontier repair
 *   original intake bytes differ').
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
