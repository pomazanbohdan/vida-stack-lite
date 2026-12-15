import { HostStateError, hashPattern } from '../orchestration/host-state-error.js';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../contracts/canonical-json-core.js';
// The retained-unissued intake derivation used the forward-controller-values isRecord predicate;
// it is deliberately NOT this module's isPlainRecord import, whose prototype check has
// different semantics (B-E18am byte-exact scope).
import { isRecord as unknownRecord } from '../contracts/forward-controller-values.js';
import { WORK_ITEM_TYPES } from '../work-items/catalog.js';
import type { WorkflowLifecycleRisk } from '../orchestration/workflow-plan.js';
import { requireSafeRepositoryAccess } from './safe-repository-access.js';
import { selectWorkflow, type AgentRuntimeConfig, type WorkItemSelection } from './runtime-config.js';
import type { LifecycleState } from '../lifecycle/lifecycle-state.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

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
 * - Site C (migrated here, B-E18ag): the initial Source continuation
 *   retained intake gate of host-state #continueInitialSource. The
 *   four-conjunction requireState - the single filtered intake reference
 *   count, the canonical-encoding comparison of the verified intake
 *   reference against the filtered reference, the verified intake sha256
 *   against the filtered reference sha256 and the hash pattern test - moved
 *   verbatim in legacy order under the legacy message 'initial Source
 *   continuation retained intake path or bytes changed'. The caller keeps
 *   the artifact reference filter query at its original position before
 *   this gate; the filtered intake reference array and the compared
 *   verified intake reference/sha256 scalars are passed in as explicit
 *   parameters. This site reads no intake bytes and performs no parse.
 *   Consumer count: one call
 *   site.
 * - Site D (migrated here across B-E18aa, B-E18ab, B-E18ac, B-E18ad,
 *   B-E18ae and B-E18af): the configured-frontier repair original intake gates and
 *   derivation of host-state #configuredFrontierRepairBinding - the
 *   length===1 uniqueness gate ('configured-frontier repair requires the
 *   original accepted intake') and the size/sha256 bytes gate
 *   ('configured-frontier repair original intake bytes differ', B-E18aa),
 *   the parsed-intake silent-null derivation (B-E18ae), the assertIntakeItem
 *   assertion helper's type gate ('configured-frontier repair original task
 *   or attribution differs', B-E18ab), the twelve-conjunction main gate
 *   under the same legacy message (B-E18ac), the pure WorkItemSelection
 *   construction (B-E18ad) and the workflow-match gate
 *   ('configured-frontier repair original workflow differs', B-E18af),
 *   moved verbatim. The caller keeps the artifact
 *   reference filter, the reference selection and the readBytes call inline
 *   per the assignments. Consumer count: one call site per gate.
 *
 * Single-owner decision: this module owns the intake inspection gates
 * migrated verbatim from host-state; the remaining intake sites keep their
 * inline gates until their lanes migrate them. The legacy host-state
 * requireState and this module's requireIntakeBoundaryState are the same
 * check (throw HostStateError when the condition is false), so the error
 * class, message and evaluation order are unchanged. The first migrated
 * site outside host-state is the historical corrective transition intake
 * reader (B-E18ak): its three units keep the site's plain-Error legacy
 * semantics (failTransition throws, not requireState), so they throw plain
 * Errors byte-exact instead of routing through requireIntakeBoundaryState.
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
 * B-E18ag verbatim migration of site C of the B-E18x intake inventory: the
 * initial Source continuation retained intake path/bytes gate of host-state
 * #continueInitialSource. The four-conjunction requireState moved verbatim
 * in legacy order under the legacy message 'initial Source continuation
 * retained intake path or bytes changed', thrown as the same HostStateError.
 * The caller keeps the artifact reference filter query at its original
 * position before this gate; the filtered intake reference array and the
 * compared verified intake reference and sha256 scalars are passed in as
 * explicit parameters because the intake value is not consumed after the
 * gate and the site reads no intake bytes and performs no parse. The
 * hashPattern owner is the host-state-error leaf (re-exported by
 * mastra-session-ledger), imported per the B-E18j receipt boundary precedent
 * rather than copied, and the sameJson comparison reuses this module's
 * existing B-E18z verbatim mirror. Consumer count: one call site.
 */
export function assertInitialSourceContinuationRetainedIntakeUnchanged(
  intakes: readonly { readonly sha256: string }[],
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim legacy dictionary contract: the caller's verified intake reference is the unknown-valued value the legacy sameJson comparison consumes canonically against the filtered intake reference (B-E18ag byte-exact scope).
  intakeReference: unknown,
  intakeSha256: string,
): void {
  requireIntakeBoundaryState(
    intakes.length === 1 &&
      sameJson(intakeReference, intakes[0]) &&
      intakeSha256 === intakes[0]!.sha256 &&
      hashPattern.test(intakeSha256),
    'initial Source continuation retained intake path or bytes changed',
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
 * before this gate; the parsed-intake silent-null derivation and the
 * twelve-conjunction main gate stay caller-side per the assignments (the
 * main gate migrated in B-E18ac; the selection construction moved to
 * buildConfiguredFrontierRepairSelection in B-E18ad). Consumer count: one
 * call site.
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
 * B-E18ae verbatim migration of the site D parsed-intake silent-null
 * derivation of the B-E18x intake inventory: the derivation between the
 * configured-frontier repair original intake bytes gate and the
 * task/attribution gate of host-state #configuredFrontierRepairBinding.
 * The three-step derivation moved verbatim - the raw JSON.parse of the
 * intake bytes (no try/catch is added or removed: a malformed payload
 * still throws the native parse error from the same position), the
 * isPlainRecord silent-null record guard and the optional work-item field
 * access - and returns the derived intake record or null together with
 * the derived work item value. The caller keeps the artifact reference
 * filter, the reference selection, the readBytes call and every gate in
 * its original position after the bytes gate; the selection and the main
 * gates stay caller-driven. The derivation is pure apart from the parse
 * throw it preserves exactly, so the migration cannot change evaluation
 * order, message or error behavior. The derived pair is returned with its
 * inferred record type (the isPlainRecord predicate evidence) rather than
 * an explicit anonymous object annotation, which the boundary lint config
 * rejects as known-value widening. Consumer count: one call site.
 */
export function deriveConfiguredFrontierRepairOriginalIntake(bytes: Buffer) {
  const intakeValue: unknown = JSON.parse(bytes.toString('utf8'));
  const intake = isPlainRecord(intakeValue) ? intakeValue : null;
  const itemValue = intake?.work_item;

  return { intake, itemValue };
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
 * derivation inline per the assignment; the twelve-conjunction main gate
 * migrated to this module in B-E18ac and the selection construction to
 * buildConfiguredFrontierRepairSelection in B-E18ad.
 * Consumer count: one call site.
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

/**
 * B-E18ac verbatim migration of site D main gate of the B-E18x intake
 * inventory: the configured-frontier repair original intake twelve-
 * conjunction requireState of host-state #configuredFrontierRepairBinding -
 * the intake non-null check, the work item plain-record shape and the
 * intake/item schema rechecks, the native session handle equality against
 * the receipt request, the lifecycle risk equality against the original
 * prior work, the work item id equality, the project_id string type and
 * project_ids membership, the canonical work item digest against the
 * original binding digest and the risk_flags/labels array shapes - moved
 * verbatim in legacy order under the legacy message 'configured-frontier
 * repair original task or attribution differs', thrown as the same
 * HostStateError. The caller keeps the artifact reference filter, the
 * reference selection, the readBytes call and the parsed-intake silent-null
 * derivation at their original positions; the selection construction
 * downstream migrated to buildConfiguredFrontierRepairSelection in B-E18ad;
 * the derived intake and work item values and the compared receipt/binding
 * scalars are passed in as explicit parameters because the intake value is
 * not consumed after the gate (rg-verified) and the work item value is
 * consumed downstream by the migrated item type gate and the selection
 * construction, which stay caller-side. Consumer count: one call site.
 */
export function assertConfiguredFrontierRepairOriginalTaskOrAttribution(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the caller's silent-null derived intake is the unknown-valued record shape the legacy conjunctions read field by field (B-E18ac byte-exact scope).
  intake: Readonly<Record<string, unknown>> | null,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim legacy dictionary contract: the caller's derived work item value is the unknown payload the legacy conjunctions read field by field after the in-gate plain-record shape check (B-E18ac byte-exact scope).
  itemValue: unknown,
  nativeSessionHandle: string,
  risk: LifecycleState['risk'],
  workId: string,
  projectIds: readonly string[],
  workItemDigest: string,
): void {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim typeof conjunct migrated byte-exact from the legacy twelve-conjunction gate (B-E18ac): the same typeof condition in the same position as the legacy conjunction.
  requireIntakeBoundaryState(
    intake !== null &&
      isPlainRecord(itemValue) &&
      intake.schema === 'VidaLocalSessionIntake/v1' &&
      itemValue.schema === 'WorkItem/v1' &&
      intake.native_session_handle === nativeSessionHandle &&
      intake.risk === risk &&
      itemValue.id === workId &&
      typeof itemValue.project_id === 'string' &&
      projectIds.includes(itemValue.project_id) &&
      canonicalJsonDigest(itemValue) === workItemDigest &&
      Array.isArray(itemValue.risk_flags) &&
      Array.isArray(itemValue.labels),
    'configured-frontier repair original task or attribution differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * B-E18ad verbatim migration of site D of the B-E18x intake inventory:
 * the WorkItemSelection construction after the configured-frontier repair
 * original intake gates of host-state #configuredFrontierRepairBinding.
 * The six-field selection projection - team from the receipt's prior work
 * binding team id, then the kind, intent and project fields and the
 * copied risk_flags and labels arrays from the asserted intake item -
 * moved verbatim: the same object literal fields in the same order with
 * the same defensive array copies ([...item.risk_flags],
 * [...item.labels]). The construction is pure - no throw, no side effect
 * and no reads beyond its parameters - so the migration cannot change
 * evaluation order, message or error behavior. The parameters are minimal
 * structural projections of the caller's types (the prior-work binding
 * and the asserted item record), so this boundary imports no receipt or
 * work-state types; the caller keeps the gate sequence and the
 * construction call after the twelve-conjunction main gate and the item
 * type assertion at their original positions. Consumer count: one call
 * site.
 */
export function buildConfiguredFrontierRepairSelection(
  original: { readonly binding: { readonly team_id: string } },
  item: {
    readonly canonical_kind: WorkItemSelection['kind'];
    readonly intent: WorkItemSelection['intent'];
    readonly project_id: string;
    readonly risk_flags: readonly string[];
    readonly labels: readonly string[];
  },
): WorkItemSelection {
  return {
    team: original.binding.team_id,
    kind: item.canonical_kind,
    intent: item.intent,
    project: item.project_id,
    risk_flags: [...item.risk_flags],
    labels: [...item.labels],
  };
}

/**
 * B-E18af verbatim migration of the site D workflow-match gate of host-state
 * #configuredFrontierRepairBinding: the requireState conjunction
 * selectWorkflow(config, selection).workflow_id ===
 * original.binding.workflow_id && receipt.request.action.workflow_id ===
 * original.binding.workflow_id moved verbatim in legacy operand order under
 * the legacy message 'configured-frontier repair original workflow differs',
 * thrown as the same HostStateError. The selectWorkflow call stays inside the
 * gate condition so the evaluation order and short-circuit behavior are
 * unchanged; the runtime config, the selection, the original binding workflow
 * id and the request action workflow id are passed in as explicit parameters
 * because the gate is their only consumer at this point. The caller keeps the
 * selection construction call and the returned binding assembly at their
 * original positions. Consumer count: one call site.
 */
export function assertConfiguredFrontierRepairOriginalWorkflow(
  config: AgentRuntimeConfig,
  selection: WorkItemSelection,
  originalWorkflowId: string,
  requestWorkflowId: string,
): void {
  requireIntakeBoundaryState(
    selectWorkflow(config, selection).workflow_id === originalWorkflowId && requestWorkflowId === originalWorkflowId,
    'configured-frontier repair original workflow differs',
  );
}

/**
 * B-E18ak verbatim migration of the historical corrective transition intake
 * reference-match gate of historical-corrective-rebind
 * #rebuildHistoricalTransitionProof: the requireTransition conjunction
 * intakeRef !== undefined && transition.original_intake_ref ===
 * intakeRef.path && transition.original_intake_sha256 === intakeRef.sha256
 * moved verbatim in legacy operand order under the legacy message
 * 'transition intake record differs from the admitted work intake'. Unlike
 * the host-state sites above, this site's legacy gates throw plain Errors
 * (the failTransition helper), not HostStateErrors: the three B-E18ak units
 * preserve that plain-Error semantics byte-exact and are deliberately not
 * routed through requireIntakeBoundaryState. The caller keeps the
 * artifact_id-only reference find (no schema filter - the legacy find
 * matches artifact_id 'local-session-intake' alone) at its original
 * position before this gate; the found reference or undefined, the
 * transition original-intake reference and the transition original-intake
 * sha256 are passed in as explicit parameters - a minimal structural
 * projection of WorkArtifactReference (path and sha256), so this boundary
 * imports no host-state types. Consumer count: one call site.
 */
export function assertHistoricalCorrectiveTransitionIntakeRefMatched(
  intakeRef: { readonly path: string; readonly sha256: string } | undefined,
  originalIntakeRef: string,
  originalIntakeSha256: string,
): void {
  if (!(intakeRef !== undefined && originalIntakeRef === intakeRef.path && originalIntakeSha256 === intakeRef.sha256))
    throw new Error('transition intake record differs from the admitted work intake');
}

/**
 * B-E18ak verbatim migration of the historical corrective transition intake
 * bytes sha256 gate of historical-corrective-rebind
 * #rebuildHistoricalTransitionProof: the requireTransition comparison
 * createHash('sha256').update(intakeBytes).digest('hex') ===
 * intakeRef!.sha256 moved verbatim in legacy operand order under the legacy
 * message 'transition intake record differs from the admitted work intake',
 * thrown as the same plain Error (the site's failTransition semantics, not a
 * HostStateError). The caller keeps the artifact reference find, the
 * reference-match gate and the readRetainedBytes call at their original
 * positions before this gate; the retained bytes and the compared expected
 * sha256 are passed in as explicit parameters. Consumer count: one call
 * site.
 */
export function assertHistoricalCorrectiveTransitionIntakeBytesUnchanged(bytes: Buffer, expectedSha256: string): void {
  if (!(createHash('sha256').update(bytes).digest('hex') === expectedSha256))
    throw new Error('transition intake record differs from the admitted work intake');
}

/**
 * B-E18ak verbatim migration of the historical corrective transition intake
 * path derivation of historical-corrective-rebind
 * #rebuildHistoricalTransitionProof: the try/catch derivation moved verbatim
 * - the raw JSON.parse of the intake bytes with the legacy non-fatal
 * bytes.toString('utf8') decode (not the fatal TextDecoder of the file's
 * readRetainedJson helper), the isPlainRecord silent record guard, the
 * runtime_code_paths array gate, the string-entry filter and the length
 * check - with the same structure: every failed check inside the try and
 * any parse throw map to the single legacy message 'transition intake
 * record content differs from the admitted work intake' thrown as a plain
 * Error (the site's failTransition semantics, not a HostStateError). The
 * caller keeps the artifact reference find, the reference-match gate and
 * the readRetainedBytes call at their original positions before this
 * derivation; the retained bytes are passed in as an explicit parameter.
 * The derived runtime-code paths are returned for the caller's parent
 * manifest snapshot consumption. Consumer count: one call site.
 */
export function deriveHistoricalCorrectiveTransitionIntakePaths(bytes: Buffer): readonly string[] {
  let intakePaths: readonly string[];

  try {
    const intake: unknown = JSON.parse(bytes.toString('utf8'));

    if (!isPlainRecord(intake))
      throw new Error('transition intake record content differs from the admitted work intake');
    const runtimeCodePaths: unknown = intake.runtime_code_paths;

    if (!Array.isArray(runtimeCodePaths))
      throw new Error('transition intake record content differs from the admitted work intake');
    const entries: readonly unknown[] = runtimeCodePaths;
    // oxlint-disable anti-slop/no-runtime-typeof -- verbatim typeof conjunct migrated byte-exact from the legacy entries filter (B-E18ak): the same typeof condition in the same position as the legacy filter.
    const paths = entries.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
    // oxlint-enable anti-slop/no-runtime-typeof

    if (paths.length === 0 || paths.length !== entries.length)
      throw new Error('transition intake record content differs from the admitted work intake');
    intakePaths = paths;
  } catch {
    throw new Error('transition intake record content differs from the admitted work intake');
  }

  return intakePaths;
}

/**
 * Plain-Error assert sibling of requireIntakeBoundaryState for the B-E18al
 * admitted session intake reader: the legacy site threw plain Errors via its
 * requireExecution helper (not HostStateErrors), so the migrated gate calls
 * keep that plain-Error semantics byte-exact, following the B-E18ak
 * plain-Error precedent and deliberately not routed through
 * requireIntakeBoundaryState.
 */
function requireIntakeBoundaryExecution(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/**
 * B-E18al verbatim migration of the admitted local session intake reader of
 * orchestration/admitted-session-execution #readAdmittedSessionIntakeForWork
 * (B-E18ai rank 2): the whole reader moved as one cohesive unit, in legacy
 * order - the artifact reference find with the artifact_id + schema
 * conjunction, the missing-reference throw ('admitted local session intake
 * reference is missing'), the readBytes call with the 'local session intake'
 * label, the size/sha256 conjunction ('admitted local session intake
 * changed'), the raw JSON.parse decode, the isPlainRecord gate, the
 * three-field extraction, the five-conjunction identity gate
 * (digest/handle/path-segment), the build loop with its per-entry throw and
 * the dedup/sort digest gate (the last three all under 'admitted local
 * session intake identity or protected runtime path inventory differs') and
 * the return assembly. The legacy site threw plain Errors via its
 * requireExecution helper; the migrated units keep that plain-Error semantics
 * byte-exact through requireIntakeBoundaryExecution above. The WorkState
 * parameter is a minimal structural projection of the consumed fields (the
 * artifact reference identity and the binding work_item_digest), so this
 * boundary imports no host-state types and no mastra-session-ledger edge;
 * the repository access is the safe-repository-access leaf, matching the
 * legacy site's own access edge. Consumer count: two direct call sites in
 * admitted-session-execution (readAdmittedSessionIntake and
 * assertAdmittedRuntimeCodeCurrent) plus the terminal-assurance-evidence
 * consumer served through the admitted-session-execution re-export.
 */
export function readAdmittedSessionIntakeForWork(
  repositoryRoot: string,
  work: {
    readonly artifacts: readonly {
      readonly artifact_id: string;
      readonly schema: string;
      readonly path: string;
      readonly sha256: string;
    }[];
    readonly binding: { readonly work_item_digest: string };
  },
) {
  const access = requireSafeRepositoryAccess(repositoryRoot);

  const intakeRef = work.artifacts.find(
    (item) => item.artifact_id === 'local-session-intake' && item.schema === 'VidaLocalSessionIntake/v1',
  );

  requireIntakeBoundaryExecution(intakeRef, 'admitted local session intake reference is missing');
  const intakeBytes = access.readBytes(intakeRef.path, 'local session intake');
  requireIntakeBoundaryExecution(
    intakeBytes.length <= 32768 && createHash('sha256').update(intakeBytes).digest('hex') === intakeRef.sha256,
    'admitted local session intake changed',
  );

  const parsedIntake: unknown = JSON.parse(intakeBytes.toString('utf8'));

  requireIntakeBoundaryExecution(
    isPlainRecord(parsedIntake),
    'admitted local session intake identity or protected runtime path inventory differs',
  );
  const workItem: unknown = parsedIntake.work_item;
  const nativeSessionHandle: unknown = parsedIntake.native_session_handle;
  const runtimeCodePathsValue: unknown = parsedIntake.runtime_code_paths;

  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim typeof conjuncts migrated byte-exact from the legacy admitted session intake identity gate (B-E18al): the same typeof conditions in the same positions as the legacy gate.
  // oxlint-disable anti-slop/no-unknown-parameters -- verbatim legacy dictionary contract: the legacy identity gate's entry callback parameter is the unknown-typed entry the verbatim per-entry path-segment conjunction reads (B-E18al byte-exact scope).
  requireIntakeBoundaryExecution(
    canonicalJsonDigest(workItem) === work.binding.work_item_digest &&
      typeof nativeSessionHandle === 'string' &&
      nativeSessionHandle.length > 0 &&
      Array.isArray(runtimeCodePathsValue) &&
      runtimeCodePathsValue.every(
        (entry: unknown) =>
          typeof entry === 'string' &&
          entry.length > 0 &&
          !entry.includes('\\') &&
          !entry.startsWith('/') &&
          entry.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
      ),
    'admitted local session intake identity or protected runtime path inventory differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
  // oxlint-enable anti-slop/no-unknown-parameters
  const runtimeCodePaths: string[] = [];

  for (const entry of runtimeCodePathsValue) {
    // oxlint-disable anti-slop/no-runtime-typeof -- verbatim typeof conjunct migrated byte-exact from the legacy admitted session intake build-loop per-entry guard (B-E18al): the same typeof condition in the same position as the legacy guard.
    if (typeof entry !== 'string')
      throw new Error('admitted local session intake identity or protected runtime path inventory differs');
    // oxlint-enable anti-slop/no-runtime-typeof
    runtimeCodePaths.push(entry);
  }

  requireIntakeBoundaryExecution(
    canonicalJsonDigest(runtimeCodePaths) === canonicalJsonDigest([...new Set(runtimeCodePaths)].sort()),
    'admitted local session intake identity or protected runtime path inventory differs',
  );

  return { work_item: workItem, runtime_code_paths: runtimeCodePaths, native_session_handle: nativeSessionHandle };
}

// Verbatim local copy of the session-engine-snapshot unknownArray guard (B-E18am):
// the identical Array.isArray type guard the retained-unissued intake reader's
// stringArray helper relied on. session-engine-snapshot keeps its helper for its
// remaining callers; the canonical owner does not export the helper, so this
// documented verbatim mirror follows the established sameJson mirror precedent
// (B-E18z).
function unknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

// Verbatim migration of the retained-unissued intake selection helpers of
// session-engine-snapshot (B-E18am, B-E18ai rank 3): the intents map and the
// three derivation helpers moved with the intake reader because the reader is
// their only consumer (rg-verified: one kind call site, one intent call site,
// two stringArray call sites, one map read). The canonical owner keeps no copy.
const retainedWorkItemIntents = {
  information_research: true,
  implementation_new: true,
  implementation_change: true,
  bug_fix: true,
  task_execution: true,
} satisfies Record<WorkItemSelection['intent'], true>;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim migration of the legacy retainedWorkItemKind derivation helper (B-E18am): the unknown parameter is the verbatim legacy shape the canonical-kind lookup consumes against the frozen catalog (B-E18am byte-exact scope).
function retainedWorkItemKind(value: unknown): WorkItemSelection['kind'] | undefined {
  return WORK_ITEM_TYPES.find((item) => item.kind === value)?.kind;
}

function isRetainedWorkItemIntent(value: unknown): value is WorkItemSelection['intent'] {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim typeof conjunct migrated byte-exact from the legacy retained-intent helper (B-E18am): the same typeof condition in the same position as the legacy helper.
  return typeof value === 'string' && Object.hasOwn(retainedWorkItemIntents, value);
}

function stringArray(value: unknown): value is string[] {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim typeof conjunct migrated byte-exact from the legacy string-array helper (B-E18am): the same typeof condition in the same position as the legacy helper.
  return unknownArray(value) && value.every((entry) => typeof entry === 'string');
}

/**
 * Plain-Error assert sibling of requireIntakeBoundaryState and
 * requireIntakeBoundaryExecution for the B-E18am retained-unissued intake
 * reader: the legacy site threw plain Errors via its requireEngine helper
 * with the 'Session engine: ' message prefix (not HostStateErrors), so the
 * migrated gate calls keep that plain-Error semantics and prefix byte-exact,
 * following the B-E18ak/B-E18al plain-Error precedent and deliberately not
 * routed through requireIntakeBoundaryState.
 */
function requireSessionEngineIntakeBoundary(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('Session engine: ' + message);
}

/**
 * B-E18am verbatim migration of the retained-unissued snapshot original
 * intake reader portion of orchestration/session-engine-snapshot
 * #readRetainedUnissuedSessionEngineSnapshot (B-E18ai rank 3): the whole
 * intake sequence moved as one cohesive unit, in legacy order - the artifact
 * reference filter (artifact_id 'local-session-intake' + schema
 * 'VidaLocalSessionIntake/v1'), the length===1 uniqueness gate ('retained
 * unissued original intake is missing or ambiguous'), the readBytes call
 * with the 'retained unissued original intake' label, the size/sha256
 * conjunction ('retained unissued original intake changed'), the raw
 * JSON.parse decode and the four-helper derivation (retainedWorkItemKind,
 * isRetainedWorkItemIntent over the retainedWorkItemIntents map and
 * stringArray over the unknownArray guard - all four helpers moved with the
 * reader as its exclusive consumers), the thirteen-conjunction
 * selection-source gate ('retained unissued original selection source
 * differs'), the WorkItemSelection construction and the isDeepStrictEqual
 * selection-match gate ('retained unissued original selection differs').
 * The legacy site threw plain Errors via its requireEngine helper with the
 * 'Session engine: ' prefix; the migrated gates keep that plain-Error
 * semantics and prefix byte-exact through requireSessionEngineIntakeBoundary
 * above. The caller keeps the requireSafeRepositoryAccess creation (the
 * access is reused by its later fileExists gate), the earlier binding
 * identity and source-scope gates and the later wave/frontier validation at
 * their original positions; the returned selection is consumed by the
 * caller's journal validation (isDeepStrictEqual(state.selection,
 * oldSelection)). The binding.selection value is read by the caller at call
 * time and passed in as an explicit parameter because the gate is its only
 * consumer at this point. The access and work parameters are minimal
 * structural projections of the consumed fields (the repository access
 * readBytes edge, the intake artifact reference identity, the binding work
 * identity/digest/team and the lifecycle risk), so this boundary imports no
 * session-engine-snapshot or host-state types; the WorkflowLifecycleRisk
 * type comes from the workflow-plan leaf (cycle-free: workflow-plan imports
 * runtime-config only, verified against the type-aware import graph). The
 * record-shape guard is the forward-controller-values isRecord predicate the
 * legacy derivation used (NOT this module's isPlainRecord, whose prototype
 * check has different semantics). Consumer count: one call site
 * (readRetainedUnissuedSessionEngineSnapshot).
 */
export function readRetainedUnissuedOriginalIntakeSelection(
  access: { readonly readBytes: (target: string, label: string) => Buffer },
  work: {
    readonly artifacts: readonly {
      readonly artifact_id: string;
      readonly schema: string;
      readonly path: string;
      readonly sha256: string;
    }[];
    readonly binding: {
      readonly lifecycle_work_id: string;
      readonly project_ids: readonly string[];
      readonly work_item_digest: string;
      readonly team_id: string;
    };
    readonly lifecycle: { readonly risk: WorkflowLifecycleRisk };
  },
  selection: WorkItemSelection,
): WorkItemSelection {
  const intakeRefs = work.artifacts.filter(
    (item) => item.artifact_id === 'local-session-intake' && item.schema === 'VidaLocalSessionIntake/v1',
  );

  requireSessionEngineIntakeBoundary(
    intakeRefs.length === 1,
    'retained unissued original intake is missing or ambiguous',
  );
  const intakeBytes = access.readBytes(intakeRefs[0]!.path, 'retained unissued original intake');
  requireSessionEngineIntakeBoundary(
    intakeBytes.length <= 32768 && createHash('sha256').update(intakeBytes).digest('hex') === intakeRefs[0]!.sha256,
    'retained unissued original intake changed',
  );

  const intake: unknown = JSON.parse(intakeBytes.toString('utf8')),
    item = unknownRecord(intake) ? intake.work_item : undefined,
    itemRecord = unknownRecord(item) ? item : undefined,
    kind = itemRecord ? retainedWorkItemKind(itemRecord.canonical_kind) : undefined,
    intent = itemRecord && isRetainedWorkItemIntent(itemRecord.intent) ? itemRecord.intent : undefined,
    riskFlags = itemRecord && stringArray(itemRecord.risk_flags) ? itemRecord.risk_flags : undefined,
    labels = itemRecord && stringArray(itemRecord.labels) ? itemRecord.labels : undefined;

  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim typeof conjunct migrated byte-exact from the legacy thirteen-conjunction selection-source gate (B-E18am): the same typeof condition in the same position as the legacy conjunction.
  requireSessionEngineIntakeBoundary(
    unknownRecord(intake) &&
      intake.schema === 'VidaLocalSessionIntake/v1' &&
      intake.risk === work.lifecycle.risk &&
      itemRecord !== undefined &&
      itemRecord.schema === 'WorkItem/v1' &&
      itemRecord.id === work.binding.lifecycle_work_id &&
      kind !== undefined &&
      intent !== undefined &&
      typeof itemRecord.project_id === 'string' &&
      riskFlags !== undefined &&
      labels !== undefined &&
      work.binding.project_ids.includes(itemRecord.project_id) &&
      canonicalJsonDigest(item) === work.binding.work_item_digest,
    'retained unissued original selection source differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof

  const oldSelection: WorkItemSelection = {
    team: work.binding.team_id,
    kind,
    intent,
    project: itemRecord.project_id,
    risk_flags: riskFlags,
    labels,
  };

  requireSessionEngineIntakeBoundary(
    isDeepStrictEqual(selection, oldSelection),
    'retained unissued original selection differs',
  );

  return oldSelection;
}
