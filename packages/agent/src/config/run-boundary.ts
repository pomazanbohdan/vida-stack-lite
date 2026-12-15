/**
 * Typed boundary parsers for bin/run.ts and
 * bin/reconcile-synthesis-qualification.ts JSON intake helpers (anti-slop
 * campaign B-E8 and B-E9). Extracted from the bin entrypoints so the CLIs no
 * longer define open-ended parse helpers inline; behavior is preserved
 * byte-exactly (JSON.parse failures propagate uncaught, as the legacy helpers
 * did). bin/run.ts loads this module via its dynamic-import pattern (after
 * the --help fast path), so static imports here stay out of the help path;
 * bin/reconcile-synthesis-qualification.ts is a dynamically imported repair
 * entrypoint without a help fast path and imports this module statically.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  assertCanonicalJsonValue,
  canonicalJsonDigest,
  isPlainRecord,
  structuredJsonValue,
  type CanonicalJsonValue,
} from '../contracts/canonical-json-core.js';
import { isRecord } from '../contracts/forward-controller-values.js';
import type {
  AssignmentAttempt,
  HostStateSnapshot,
  HostStateStore,
  InterruptedSourceRetirementEvidence,
  InterruptedSourceRetirementResult,
  RetiredSourceCaptureChange,
  RetiredSourceCaptureRequest,
  RetiredSourceCaptureResult,
  RetiredSourceCaptureTerminalEvidence,
  RetiredSourceNativeReadResult,
  StateVersion,
  StoppedSourceDriftCandidate,
  UnpreparedWorkRecoveryRequest,
  WorkflowAttemptApprovalAuthorization,
  WorkIdentity,
  WorkSessionJournalSnapshot,
} from '../host-state.js';
import type { MastraLedgerItem } from '../orchestration/mastra-session-ledger.js';
import { snapshotDeclaredSources } from '../orchestration/scoped-source-snapshot.js';
import type { WorkflowSessionReservation } from '../runtime-kernel.js';
import { deriveWorkspaceId } from '../workspace-identity.js';
import { loadRuntimeConfig, runtimeConfigDigest, type AgentRuntimeConfig } from './runtime-config.js';
import { requireSafeRepositoryAccess, type SafeRepositoryAccess } from './safe-repository-access.js';
import { withWorkspaceDatabaseClose } from './workspace-database-raw.js';

/** Legacy parseJsonUnknown: JSON.parse, then structuredJsonValue; parse failures propagate unchanged. */
export function parseRunJsonUnknown(text: string): CanonicalJsonValue {
  const value: unknown = JSON.parse(text);

  return structuredJsonValue(value);
}

type RunFail = (code: string, message: string) => never;

/**
 * Legacy recordField: record gate via the caller's fail callback (bin/run.ts
 * owns RunCliError), then the raw field read. The injected fail preserves the
 * exact error class, code, and message at every migrated call site.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- boundary entry: the record arrives unvalidated from caller data; the isRecord gate validates before the field read, and callers narrow the returned value at their existing assertions.
export function runRecordField(value: unknown, key: string, fail: RunFail): unknown {
  if (!isRecord(value)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Cutover authority is invalid.');

  return value[key];
}

/**
 * Typed boundary parsers for the bin/reconcile-synthesis-qualification.ts
 * `parseJsonUnknown` family (anti-slop campaign B-E9). The legacy definition
 * parsed text with `JSON.parse`, applied the recursive structural JSON guard
 * `isJsonValue` (rejecting with `vida synthesis qualification repair: JSON
 * value invalid`), then the canonical JSON assertion `assertCanonicalJsonValue`
 * with the caller's pointer label, returning the original parsed object.
 * Every failure propagates with its legacy message or the native parse and
 * canonical errors; the guard order stays byte-exact.
 *
 * Guard-semantics extraction (B-E9): the structural guard is unreachable for
 * `JSON.parse` output (parsed values are always structural JSON under the
 * plain-record and array prototype rules), kept verbatim as documented
 * redundancy (B-E4b precedent). Each consumer validates its own shape after
 * the parse with its own byte-exact guards, so no owner schema owns the
 * generic parsed value and no mirror schema is authored (B-E4g precedent).
 */

/** The legacy structural JSON guard from bin/reconcile-synthesis-qualification.ts. */
function isSynthesisQualificationJsonValue(value: unknown): value is CanonicalJsonValue {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the value-form checks are part of the legacy structural guard for the unparsed payload.
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return true;

  if (Array.isArray(value)) return value.every((item) => isSynthesisQualificationJsonValue(item));

  if (isPlainRecord(value)) return Object.values(value).every((item) => isSynthesisQualificationJsonValue(item));

  return false;
}

/**
 * Legacy `parseJsonUnknown`: JSON parse with failures propagating unchanged,
 * the structural guard, then the canonical assertion with the caller's label.
 */
export function parseSynthesisQualificationJsonUnknown(text: string, label: string): CanonicalJsonValue {
  const value: unknown = JSON.parse(text);

  if (!isSynthesisQualificationJsonValue(value))
    throw new Error('vida synthesis qualification repair: JSON value invalid');

  assertCanonicalJsonValue(value, label);

  return value;
}

/**
 * Selector-record boundary for bin/run.ts (anti-slop campaign B-E10). The
 * legacy cluster gated the record with isRecord, then switched the required
 * own-key set on the presence of payload_manifest_sha256: the base set is
 * (schema, generation, runtime, bundle_root, config_path,
 * archive_manifest_sha256, plan_sha256); when payload_manifest_sha256 is not
 * undefined the required set also includes payload_manifest_sha256,
 * state_policy and activation_decision_sha256. It then required the exact
 * own-key set - the legacy Object.keys sorted-JSON comparison, so no extra
 * keys are accepted - with every selected key a string.
 *
 * Schema/code split: the field-shape mirror is
 * schemas/active-runtime-selector-record.v1.schema.json (B-E10), which
 * declares the base required set and the full property union for
 * self-description only. The conditional key switch and the exact-key
 * restriction are owned by this code because the schema does not express
 * them identically; no value constraints are owned here either - the
 * legacy predicate requires string values without const or pattern checks,
 * and field-value validation happens at the consumers. The existing
 * schemas/active-runtime-selector.v1.schema.json (B-E4e) mirrors the
 * different runtime-config-rebind guard chain - it requires
 * payload_manifest_sha256, omits archive_manifest_sha256 and plan_sha256,
 * and adds const/pattern value constraints - so its shape does not cover
 * this cluster and it was not reused.
 */

/** The selector-record shape enforced by isActiveRuntimeSelectorRecord. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the exact-key restriction is enforced at runtime by isActiveRuntimeSelectorRecord (the owning boundary) and mirrored by schemas/active-runtime-selector-record.v1.schema.json.
export type ActiveRuntimeSelectorRecord = Record<string, unknown> & {
  schema: string;
  generation: string;
  runtime: string;
  bundle_root: string;
  config_path: string;
  archive_manifest_sha256: string;
  plan_sha256: string;
  payload_manifest_sha256?: string;
  state_policy?: string;
  activation_decision_sha256?: string;
};

const ACTIVE_SELECTOR_BASE_KEYS = [
  'schema',
  'generation',
  'runtime',
  'bundle_root',
  'config_path',
  'archive_manifest_sha256',
  'plan_sha256',
];

const ACTIVE_SELECTOR_PAYLOAD_KEYS = ['payload_manifest_sha256', 'state_policy', 'activation_decision_sha256'];

/**
 * The legacy bin exactKeys comparison verbatim: the sorted own-key JSON
 * serialization of the value equals the sorted requested set, so no extra
 * keys are accepted. Kept inline as documented redundancy (B-E4b/B-E9
 * precedent) because src owns no byte-identical exported helper.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the isRecord gate validates before the key read.
function isExactSelectorKeys(value: unknown, keys: readonly string[]): boolean {
  return isRecord(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

/** Legacy isActiveRuntimeSelectorRecord: conditional exact-key set, every selected key a string. */
export function isActiveRuntimeSelectorRecord(value: unknown): value is ActiveRuntimeSelectorRecord {
  if (!isRecord(value)) return false;

  const keys =
    value.payload_manifest_sha256 === undefined
      ? ACTIVE_SELECTOR_BASE_KEYS
      : [...ACTIVE_SELECTOR_BASE_KEYS, ...ACTIVE_SELECTOR_PAYLOAD_KEYS];

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the per-key typeof check is part of the legacy shape gate: every selected key of the unparsed boundary record must be a string.
  return isExactSelectorKeys(value, keys) && keys.every((key) => typeof value[key] === 'string');
}

/**
 * Legacy requireActiveRuntimeSelectorRecord: the predicate gate with the
 * injected caller fail, preserving the exact error class, code, and message.
 * The return type is void rather than an assertion signature because the bin
 * wrapper calls it through a dynamic-import binding, which TypeScript rejects
 * for assertion calls without a per-name explicit annotation (TS2775); the
 * bin wrapper re-establishes the local asserts contract. The narrowing is
 * sound because the injected fail returns never, so a normal return proves
 * the record passed the predicate.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the predicate gate validates before use.
export function requireActiveRuntimeSelectorRecord(value: unknown, fail: RunFail): void {
  if (!isActiveRuntimeSelectorRecord(value)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Active selector fields are invalid.');
}

/**
 * Prepared-payload entry boundary for bin/run.ts (anti-slop campaign B-E11).
 * The legacy cluster gated each repair-payload manifest entry with
 * isPreparedPayloadEntry - the disjunction isDirectPreparedEntry ||
 * isSameBytePreparedEntry || isMappedPreparedEntry in that order - rejecting
 * with `Repair payload entry is invalid.`, then reconstructed the entry in
 * check order: source_path and source_sha256 both strings -> the full
 * five-field mapped form; otherwise source_sha256 a string -> the four-field
 * same-byte form; otherwise the three-field base form. The guards own the
 * shape: exact own-key sets (the legacy sorted-JSON comparison, reused here
 * as isExactSelectorKeys), relative-path segments, lowercase hex digests and
 * safe-integer non-negative sizes, with the same-byte equality
 * source_sha256 === sha256 enforced by the same-byte guard.
 *
 * Schema decision: no owner schema owns this shape (no prepared-payload
 * schema exists in schemas/, and the same-byte equality is not expressible
 * in plain JSON Schema), so the guards stay code-only per the B-E9/B-E4g
 * precedent and no mirror schema is authored. The legacy helpers
 * isPreparedRelativePath, isPreparedDigest and isPreparedSize originated
 * here as documented redundancy (B-E4b/B-E9/B-E10 precedent) while
 * bin/run.ts retained its own copies for the non-migrated cutover guards;
 * B-E17 migrated those retained consumers onto the exports below and
 * contract-deleted the bin copies, so isPreparedRelativePath and
 * isPreparedDigest are now the exported owners and isPreparedSize stays
 * internal to the prepared-payload guards. The migrated parse rejects with
 * the injected caller fail, preserving the exact error class, code, and
 * message at the migrated call sites.
 */

/** The prepared payload entry shape enforced by isPreparedPayloadEntry. */
export type PreparedPayloadEntry = {
  path: string;
  sha256: string;
  size: number;
  source_sha256?: string;
  source_path?: string;
};

/**
 * The legacy bin isPreparedRelativePath verbatim, now the exported owner:
 * B-E17 migrated the bin/run.ts retained consumers (the terminal-owner
 * release guards) onto this export and contract-deleted the bin copies.
 */
export function isPreparedRelativePath(value: unknown): value is string {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed payload.
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !part.includes(':'))
  );
}

/**
 * The legacy bin isPreparedDigest verbatim, now the exported owner: B-E17
 * migrated the bin/run.ts retained consumers (the selector cutover guards)
 * onto this export and contract-deleted the bin copies.
 */
export function isPreparedDigest(value: unknown): value is string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed payload.
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

/** The legacy bin isPreparedSize verbatim. */
function isPreparedSize(value: unknown): value is number {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed payload.
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The legacy bin hasPreparedPayloadCore verbatim: relative path + digest + safe size. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the core fields arrive unvalidated from caller data; each shape guard validates before use.
function hasPreparedPayloadCore(entryPath: unknown, digestValue: unknown, size: unknown): boolean {
  return isPreparedRelativePath(entryPath) && isPreparedDigest(digestValue) && isPreparedSize(size);
}

/** Legacy isDirectPreparedEntry: exact base key set + payload core. */
function isDirectPreparedEntry(
  value: unknown,
): value is Extract<PreparedPayloadEntry, { source_path?: never; source_sha256?: never }> {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, ['path', 'sha256', 'size']) &&
    hasPreparedPayloadCore(value.path, value.sha256, value.size)
  );
}

/** Legacy isSameBytePreparedEntry: exact base+source key set + payload core + same-byte equality. */
function isSameBytePreparedEntry(
  value: unknown,
): value is Extract<PreparedPayloadEntry, { source_sha256: string; source_path?: never }> {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, ['path', 'sha256', 'size', 'source_sha256']) &&
    hasPreparedPayloadCore(value.path, value.sha256, value.size) &&
    isPreparedDigest(value.source_sha256) &&
    value.source_sha256 === value.sha256
  );
}

/** Legacy isMappedPreparedEntry: exact full key set + payload core + source path shape. */
function isMappedPreparedEntry(value: unknown): value is Extract<PreparedPayloadEntry, { source_path: string }> {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, ['path', 'sha256', 'size', 'source_path', 'source_sha256']) &&
    hasPreparedPayloadCore(value.path, value.sha256, value.size) &&
    isPreparedDigest(value.source_sha256) &&
    isPreparedRelativePath(value.source_path)
  );
}

/** Legacy isPreparedPayloadEntry: the direct || same-byte || mapped disjunction in legacy order. */
function isPreparedPayloadEntry(value: unknown): value is PreparedPayloadEntry {
  return isDirectPreparedEntry(value) || isSameBytePreparedEntry(value) || isMappedPreparedEntry(value);
}

/**
 * Legacy parsePreparedPayloadEntry: the predicate gate with the injected
 * caller fail, then the reconstruction in legacy check order (five-field
 * mapped form, four-field same-byte form, three-field base form), with the
 * legacy key insertion order preserved.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the entry arrives unvalidated from caller data; the predicate gate validates before the reconstruction.
export function parsePreparedPayloadEntry(value: unknown, fail: RunFail): PreparedPayloadEntry {
  if (!isPreparedPayloadEntry(value)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Repair payload entry is invalid.');

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the reconstruction branches on the legacy source-field presence checks in legacy order.
  if (typeof value.source_path === 'string' && typeof value.source_sha256 === 'string')
    return {
      path: value.path,
      sha256: value.sha256,
      size: value.size,
      source_sha256: value.source_sha256,
      source_path: value.source_path,
    };

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the reconstruction branches on the legacy source-field presence check in legacy order.
  if (typeof value.source_sha256 === 'string')
    return { path: value.path, sha256: value.sha256, size: value.size, source_sha256: value.source_sha256 };

  return { path: value.path, sha256: value.sha256, size: value.size };
}

/**
 * Legacy requireSelectorRecord: the isRecord gate with the injected caller
 * fail, then the narrowed record. The return type keeps the legacy
 * Record<string, unknown> shape; the gate proves the record shape before the
 * return because the injected fail returns never.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type -- boundary entry: the record arrives unvalidated from caller data; the isRecord gate validates before the return, and the legacy return shape is byte-exact.
export function requireSelectorRecord(value: unknown, fail: RunFail): Record<string, unknown> {
  if (!isRecord(value)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Configured mutable output record is invalid.');

  return value;
}

/**
 * Evidence-kind entry boundary for bin/run.ts (anti-slop campaign B-E12).
 * The legacy cluster gated each evidence-kind entry with isEvidenceKindEntry -
 * the isRecord gate then the string-kind check - and isEvidenceKindArray
 * rejected any array holding an entry that failed that gate. hasEvidenceKinds
 * required the array length to equal the expected kind count and the sorted
 * comma-joined entry kinds to equal the sorted expected kinds: the legacy
 * sorted-join comparison, so the kinds must match the expected multiset
 * exactly, duplicates included. The require gate rejected the fixed
 * forward-review kind set with the injected caller fail.
 *
 * Schema decision: no owner schema owns this shape (schemas/ carries no
 * evidence-kind entry schema, and the sorted-kind multiset equality is not
 * expressible in plain JSON Schema identically to the sorted-join
 * comparison), so the guards stay code-only per the B-E9/B-E4g/B-E11
 * precedent and no mirror schema is authored. The legacy bin inline repair
 * review check - array gate, length 3, sorted-kinds join - was byte-identical
 * to hasEvidenceKinds with the same kind set and migrated onto it. The
 * legacy isEvidenceKindEntry and isEvidenceKindArray helpers are kept here
 * verbatim as the internal guard chain because src owns no byte-identical
 * exported array-entry helper (B-E4b/B-E9/B-E10/B-E11 precedent).
 */

/** The evidence-kind entry shape enforced by isEvidenceKindEntry. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named field carries the value contract; the kind-string gate is owned by isEvidenceKindEntry (the boundary predicate).
export type EvidenceKindEntry = Record<string, unknown> & { kind: string };

/** Legacy isEvidenceKindEntry: the record gate then the string-kind gate. */
function isEvidenceKindEntry(value: unknown): value is EvidenceKindEntry {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
  return isRecord(value) && typeof value.kind === 'string';
}

/** Legacy isEvidenceKindArray: the array gate then the per-entry gate; the legacy isUnknownArray is Array.isArray. */
function isEvidenceKindArray(value: unknown): value is EvidenceKindEntry[] {
  if (!Array.isArray(value)) return false;

  for (const entry of value) if (!isEvidenceKindEntry(entry)) return false;

  return true;
}

/**
 * Legacy hasEvidenceKinds: the array gate with the exact length, then the
 * sorted comma-joined kinds comparison, kept inline because src owns no
 * byte-identical exported helper (B-E4b precedent).
 */
export function hasEvidenceKinds(value: unknown, expected: readonly string[]): value is EvidenceKindEntry[] {
  if (!isEvidenceKindArray(value) || value.length !== expected.length) return false;

  return (
    value
      .map((entry) => entry.kind)
      .sort()
      .join(',') === [...expected].sort().join(',')
  );
}

/**
 * Legacy requireForwardReviewEvidence: the predicate gate with the injected
 * caller fail, preserving the exact error class, code, and message for the
 * forward-review kind set. The return type is void rather than an assertion
 * signature because the bin wrapper calls it through a dynamic-import
 * binding, which TypeScript rejects for assertion calls without a per-name
 * explicit annotation (TS2775); the bin wrapper re-establishes the local
 * asserts contract. The narrowing is sound because the injected fail returns
 * never, so a normal return proves the value passed the predicate.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the predicate gate validates before use.
export function requireForwardReviewEvidence(value: unknown, fail: RunFail): void {
  if (!hasEvidenceKinds(value, ['assurance', 'correctness', 'security']))
    fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward review bindings are invalid.');
}

/**
 * Forward update plan/authorization boundary for bin/run.ts (anti-slop
 * campaign B-E13). The legacy cluster gated the forward-update maintenance
 * plan with isForwardUpdatePlan - the header gate isForwardPlanHeader (the
 * isRecord gate, then hasForwardPlanIdentity over the strings
 * schema/operation_id/operator, then hasForwardPlanDigests over the strings
 * parent_generation/parent_selector_sha256/parent_cutoff_sha256/
 * old_payload_manifest_sha256/new_payload_manifest_sha256, then
 * first_admitted_work_attempt a string or null) conjoined with
 * hasForwardPlanCollections (the changed array whose every member passes
 * isForwardFileChange, then the preserved_mutable_outputs array). That is
 * the legacy evaluation order: header first, collections second, member
 * entries only after the changed array gate. isForwardFileChange gated each
 * changed member: the isRecord gate, then path and new_sha256 strings,
 * old_sha256 a string or null, new_size a number, old_size a number or
 * null, in that order. isForwardUpdateAuthorization gated the
 * forward-authorization record: the isRecord gate, then the strings
 * schema/operation_id/operator/outcome/pointer/plan_sha256, then the
 * evidence own-property gate. The require gates rejected with the injected
 * caller fail, code GAP-VIDA-RUN-SELECTOR-001 and the legacy message
 * 'Forward update records are invalid.'
 *
 * Schema decision: no owner schema owns these shapes (schemas/ carries no
 * forward-update plan, authorization or file-change schema, and no loader
 * consumes one), so the guards stay code-only per the B-E9/B-E4g/B-E11/
 * B-E12 precedent and no mirror schema is authored. The legacy helpers are
 * kept here verbatim as the internal guard chain because src owns no
 * byte-identical exported helper (B-E4b/B-E9/B-E10/B-E11/B-E12 precedent).
 */

/** The forward file-change shape enforced by isForwardFileChange. */
export type ForwardFileChange = {
  path: string;
  old_sha256: string | null;
  new_sha256: string;
  old_size: number | null;
  new_size: number;
};

/** The forward update plan shape enforced by isForwardUpdatePlan. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the shape gates are owned by isForwardUpdatePlan (the boundary predicate).
export type ForwardUpdatePlan = Record<string, unknown> & {
  schema: string;
  operation_id: string;
  operator: string;
  parent_generation: string;
  parent_selector_sha256: string;
  parent_cutoff_sha256: string;
  first_admitted_work_attempt: string | null;
  old_payload_manifest_sha256: string;
  new_payload_manifest_sha256: string;
  changed: ForwardFileChange[];
  preserved_mutable_outputs: unknown[];
};

/** The forward update authorization shape enforced by isForwardUpdateAuthorization. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the shape gates are owned by isForwardUpdateAuthorization (the boundary predicate).
export type ForwardUpdateAuthorization = Record<string, unknown> & {
  schema: string;
  operation_id: string;
  operator: string;
  outcome: string;
  pointer: string;
  plan_sha256: string;
  evidence: unknown;
};

/** Legacy isForwardFileChange verbatim: the record gate then the five member shapes in legacy order. */
function isForwardFileChange(value: unknown): value is ForwardFileChange {
  return (
    isRecord(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.path === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    (typeof value.old_sha256 === 'string' || value.old_sha256 === null) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.new_sha256 === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    (typeof value.old_size === 'number' || value.old_size === null) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.new_size === 'number'
  );
}

/** Legacy isForwardUpdatePlan verbatim: the header gate conjoined with the collection gate in legacy order. */
function isForwardUpdatePlan(value: unknown): value is ForwardUpdatePlan {
  return isForwardPlanHeader(value) && hasForwardPlanCollections(value);
}

/** Legacy isForwardPlanHeader verbatim: the record gate, the identity gate, the digest gate, then the optional attempt gate. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the legacy header gate narrows to Record<string, unknown>; the named-field contracts are owned by the consuming predicates.
function isForwardPlanHeader(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    hasForwardPlanIdentity(value) &&
    hasForwardPlanDigests(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    (typeof value.first_admitted_work_attempt === 'string' || value.first_admitted_work_attempt === null)
  );
}

/** Legacy hasForwardPlanIdentity verbatim: the three identity strings in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the header gate already validated the record shape before the identity fields are read.
function hasForwardPlanIdentity(value: Record<string, unknown>): boolean {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the per-field typeof checks are part of the legacy shape gate for the unparsed boundary record.
    typeof value.schema === 'string' && typeof value.operation_id === 'string' && typeof value.operator === 'string'
  );
}

/** Legacy hasForwardPlanDigests verbatim: the five digest strings in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the header gate already validated the record shape before the digest fields are read.
function hasForwardPlanDigests(value: Record<string, unknown>): boolean {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.parent_generation === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.parent_selector_sha256 === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.parent_cutoff_sha256 === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.old_payload_manifest_sha256 === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.new_payload_manifest_sha256 === 'string'
  );
}

/** Legacy hasForwardPlanCollections verbatim: the changed member gate then the preserved array gate. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the header gate already validated the record shape before the collection fields are read.
function hasForwardPlanCollections(value: Record<string, unknown>): boolean {
  return (
    Array.isArray(value.changed) &&
    value.changed.every(isForwardFileChange) &&
    Array.isArray(value.preserved_mutable_outputs)
  );
}

/** Legacy isForwardUpdateAuthorization verbatim: the record gate, the six string fields in legacy order, then the evidence own-property gate. */
function isForwardUpdateAuthorization(value: unknown): value is ForwardUpdateAuthorization {
  return (
    isRecord(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.schema === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.operation_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.operator === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.outcome === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.pointer === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.plan_sha256 === 'string' &&
    Object.hasOwn(value, 'evidence')
  );
}

/**
 * Legacy requireForwardUpdatePlan: the predicate gate with the injected
 * caller fail, preserving the exact error class, code, and message. The
 * return type is void rather than an assertion signature because the bin
 * wrapper calls it through a dynamic-import binding, which TypeScript
 * rejects for assertion calls without a per-name explicit annotation
 * (TS2775); the bin wrapper re-establishes the local asserts contract. The
 * narrowing is sound because the injected fail returns never, so a normal
 * return proves the value passed the predicate.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the predicate gate validates before use.
export function requireForwardUpdatePlan(value: unknown, fail: RunFail): void {
  if (!isForwardUpdatePlan(value)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update records are invalid.');
}

/**
 * Legacy requireForwardUpdateAuthorization: the predicate gate with the
 * injected caller fail, preserving the exact error class, code, and message.
 * The return type is void rather than an assertion signature because the
 * bin wrapper calls it through a dynamic-import binding, which TypeScript
 * rejects for assertion calls without a per-name explicit annotation
 * (TS2775); the bin wrapper re-establishes the local asserts contract. The
 * narrowing is sound because the injected fail returns never, so a normal
 * return proves the value passed the predicate.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the predicate gate validates before use.
export function requireForwardUpdateAuthorization(value: unknown, fail: RunFail): void {
  if (!isForwardUpdateAuthorization(value)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward update records are invalid.');
}

/**
 * Cutover evidence and forward parent selector boundary for bin/run.ts
 * (anti-slop campaign B-E14). The legacy cluster gated each prepared
 * cutover decision evidence entry with isCutoverEvidence - the exact
 * own-key set ['actor', 'path', 'pointer', 'sha256', 'status'] (the
 * legacy bin exactKeys sorted-own-key JSON comparison, reused here as
 * the existing isExactSelectorKeys helper), then the five string typeof
 * checks in that order. The legacy requireForwardParentSelector gated
 * the forward parent selector with isActiveRuntimeSelectorRecord,
 * rejecting with the injected caller fail, code GAP-VIDA-RUN-SELECTOR-001
 * and the legacy message 'Forward parent selector is invalid.'.
 *
 * Schema decision: no owner schema owns these shapes (schemas/ carries
 * no cutover-evidence or forward parent selector schema, and no loader
 * consumes one; the FixtureCutoverEvidence/v1 label in the entrypoint
 * tests is fixture data), so the guards stay code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13 precedent and no mirror schema is
 * authored. The legacy helpers are kept here verbatim as the internal
 * guard chain because src owns no byte-identical exported helper
 * (B-E4b/B-E9/B-E10/B-E11/B-E12 precedent).
 */

/** The cutover evidence shape enforced by isCutoverEvidence. */
export type CutoverEvidence = { actor: string; path: string; pointer: string; sha256: string; status: string };

/** Legacy isCutoverEvidence verbatim: the exact-key set then the five string fields in legacy order. */
export function isCutoverEvidence(value: unknown): value is CutoverEvidence {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, ['actor', 'path', 'pointer', 'sha256', 'status']) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.actor === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.path === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.pointer === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.sha256 === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.status === 'string'
  );
}

/**
 * Legacy requireForwardParentSelector: the isActiveRuntimeSelectorRecord
 * predicate gate with the injected caller fail, preserving the exact error
 * class, code, and message. The return type is void rather than an assertion
 * signature because the bin wrapper calls it through a dynamic-import
 * binding, which TypeScript rejects for assertion calls without a per-name
 * explicit annotation (TS2775); the bin wrapper re-establishes the local
 * asserts contract. The narrowing is sound because the injected fail returns
 * never, so a normal return proves the record passed the predicate.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the predicate gate validates before use.
export function requireForwardParentSelector(value: unknown, fail: RunFail): void {
  if (!isActiveRuntimeSelectorRecord(value)) fail('GAP-VIDA-RUN-SELECTOR-001', 'Forward parent selector is invalid.');
}

/**
 * Run-context record gate for bin/run.ts (anti-slop campaign B-E15). The
 * legacy requireRunRecord gated a record with isRecord, rejecting with the
 * injected caller fail, code GAP-VIDA-RUN-CONTEXT-001 and the caller-
 * provided message, then returned the narrowed record. Both migrated call
 * sites gate the local-session intake parsed by parseRunJsonUnknown
 * ('Persisted intake is invalid.') and validate their own intake fields
 * after the gate.
 *
 * Schema decision: the helper is generic record-gate plumbing and no
 * site-specific shape emerges (the consumers validate their own fields
 * after the gate), so no owner schema covers it and no mirror schema is
 * authored (B-E9/B-E4g precedent).
 *
 * Deferred siblings (B-E15 STOP rule: consumer count > 25): the legacy
 * requireRunValue falsy gate migrated below in B-E15b, and the legacy
 * requireRunData generic nullish gate migrated below in B-E15c; both share
 * the GAP-VIDA-RUN-CONTEXT-001 code and the caller-provided message
 * semantics extracted here.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type -- boundary entry: the record arrives unvalidated from caller data; the isRecord gate validates before the return, and the legacy return shape is byte-exact.
export function requireRunRecord(value: unknown, message: string, fail: RunFail): Record<string, unknown> {
  if (!isRecord(value)) fail('GAP-VIDA-RUN-CONTEXT-001', message);

  return value;
}

/**
 * Legacy requireRunValue gate for bin/run.ts (anti-slop campaign B-E15b):
 * the falsy gate with the injected caller fail, preserving the exact error
 * class, code GAP-VIDA-RUN-CONTEXT-001 and the caller-provided message at
 * every migrated call site. The return type is void rather than an
 * assertion signature because the bin wrapper calls it through a dynamic-
 * import binding, which TypeScript rejects for assertion calls without a
 * per-name explicit annotation (TS2775); the bin wrapper re-establishes
 * the local asserts contract. The narrowing is sound because the injected
 * fail returns never, so a normal return proves the value was truthy.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the falsy gate rejects before the normal return.
export function requireRunValue(value: unknown, message: string, fail: RunFail): void {
  if (!value) fail('GAP-VIDA-RUN-CONTEXT-001', message);
}

/**
 * Legacy requireRunData gate for bin/run.ts (anti-slop campaign B-E15c):
 * the generic nullish gate with the injected caller fail, preserving the
 * exact error class, code GAP-VIDA-RUN-CONTEXT-001 and the caller-
 * provided message at every migrated call site. The type parameter moves
 * with the function so type inference is preserved at the typed consumers;
 * the narrowing is sound because the injected fail returns never, so a
 * normal return proves the value passed the nullish gate.
 */
export function requireRunData<T>(value: T | null | undefined, message: string, fail: RunFail): T {
  if (value === null || value === undefined) fail('GAP-VIDA-RUN-CONTEXT-001', message);

  return value;
}

/**
 * Retired-source terminal evidence boundary for bin/run.ts (anti-slop
 * campaign B-E19). The legacy chain gated the retired-source capture
 * envelope's terminalEvidence field with isRetiredSourceCaptureTerminal -
 * the isRecord gate, the 'RetiredSourceTerminalEvidence/v1' schema check,
 * then isRetiredSourceTerminalTurn and isRetiredSourceTerminalBindings in
 * that order. isRetiredSourceTerminalTurn gated the seven turn-identity
 * fields in legacy order. isRetiredSourceTerminalBindings gated the three
 * binding strings, then the active-writer array and the observed_commands,
 * original_tool_records and later_grants member arrays in that order; each
 * member-array gate gated every member with the legacy record gate and its
 * field shapes, and isRetiredSourceCommandStatus gated the
 * completed-or-failed command status union consumed by the command-member
 * gate. The legacy isString and isStringArray helpers originated here as
 * documented redundancy (B-E4b precedent) while bin/run.ts retained its own
 * copies for the non-migrated guards.
 *
 * Schema decision: no owner schema owns this shape (schemas/ carries no
 * retired-source terminal evidence schema, and no loader consumes one; the
 * runtime consumer contract is the RetiredSourceCaptureTerminalEvidence
 * interface in src/host-state.ts, which this intake chain precedes), so the
 * guards stay code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14
 * precedent and no mirror schema is authored. The legacy helpers are kept
 * here verbatim as the internal guard chain because src owns no
 * byte-identical exported helper (B-E4b/B-E9/B-E10/B-E11/B-E12/B-E13/B-E14
 * precedent).
 */

/** The legacy bin isString verbatim. */
function isString(value: unknown): value is string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
  return typeof value === 'string';
}

/** The legacy bin isStringArray verbatim: the array gate then the per-member string gate. */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

/** Legacy isRetiredSourceTerminalTurn verbatim: the seven turn-identity fields in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the capture-terminal gate already validated the record shape before the turn fields are read.
function isRetiredSourceTerminalTurn(value: Record<string, unknown>): boolean {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.source_thread_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.source_turn_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.source_thread_status === 'string' &&
    value.source_turn_status === 'interrupted' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.operator_thread_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.original_actor_id === 'string' &&
    value.final_message_id === null
  );
}

/** Legacy isRetiredSourceCommandStatus verbatim: the completed-or-failed status union; module-private since the B-E20g command-reader migration removed the last bin consumer. */
function isRetiredSourceCommandStatus(value: unknown): value is 'completed' | 'failed' {
  return value === 'completed' || value === 'failed';
}

/** Legacy isRetiredSourceTerminalCommands verbatim: the array gate then the nine member shapes in legacy order. */
function isRetiredSourceTerminalCommands(
  value: unknown,
): value is RetiredSourceCaptureTerminalEvidence['observed_commands'] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.ref === 'string' &&
        isRetiredSourceCommandStatus(entry.status) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.exit_code === 'number' &&
        Number.isSafeInteger(entry.exit_code) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.command_sha256 === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        (typeof entry.output_sha256 === 'string' || entry.output_sha256 === null) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.output_present === 'boolean' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.output_truncated === 'boolean',
    )
  );
}

/** Legacy isRetiredSourceTerminalToolRecords verbatim: the array gate then the eight member shapes in legacy order. */
function isRetiredSourceTerminalToolRecords(
  value: unknown,
): value is RetiredSourceCaptureTerminalEvidence['original_tool_records'] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.call_ref === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.actor_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.action_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.issue_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.host_attempt_id === 'string' &&
        entry.status === 'completed' &&
        isStringArray(entry.changed_paths),
    )
  );
}

/** Legacy isRetiredSourceLaterGrants verbatim: the array gate then the ten member shapes in legacy order. */
function isRetiredSourceLaterGrants(value: unknown): value is RetiredSourceCaptureTerminalEvidence['later_grants'] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.work_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.ticket_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.claim_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.actor_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.action_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.issue_id === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.host_attempt_id === 'string' &&
        isStringArray(entry.changed_paths) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.evidence_ref === 'string',
    )
  );
}

/** Legacy isRetiredSourceTerminalBindings verbatim: the three binding strings, then the writer array and the three member-array gates in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the capture-terminal gate already validated the record shape before the binding fields are read.
function isRetiredSourceTerminalBindings(value: Record<string, unknown>): boolean {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.action_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.issue_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.host_attempt_id === 'string' &&
    isStringArray(value.active_source_writer_ids) &&
    isRetiredSourceTerminalCommands(value.observed_commands) &&
    isRetiredSourceTerminalToolRecords(value.original_tool_records) &&
    isRetiredSourceLaterGrants(value.later_grants)
  );
}

/**
 * Legacy isRetiredSourceCaptureTerminal: the isRecord gate, the schema
 * check, then the turn and binding gates in legacy order. The return type
 * is the src/host-state.ts runtime consumer contract; the bin caller gates
 * the envelope's terminalEvidence field through this exported predicate.
 */
export function isRetiredSourceCaptureTerminal(value: unknown): value is RetiredSourceCaptureTerminalEvidence {
  return (
    isRecord(value) &&
    value.schema === 'RetiredSourceTerminalEvidence/v1' &&
    isRetiredSourceTerminalTurn(value) &&
    isRetiredSourceTerminalBindings(value)
  );
}

/**
 * Legacy interrupted source retirement request-shape guards, migrated from
 * bin/run.ts in anti-slop campaign B-E20: the evidence, inspection, CAS and
 * input guards validating the `--retire-interrupted-source-owner` request
 * before its database access. The guards keep their legacy order and
 * byte-exact accept/reject behavior. The bin consumers (the mode-input
 * dispatcher and the apply-request assertion wrapper) call the exported
 * predicates through the dynamic-import bindings and reference the exported
 * shapes through inline type imports. The exact-keys comparisons reuse the
 * internal isExactSelectorKeys copy of the legacy bin exactKeys behind the
 * isRecord gate exactly as the B-E14 isCutoverEvidence precedent does; the
 * identity and state-version predicates reuse the internal isString and
 * isStringArray verbatim copies as the internal guard chain (B-E4b/B-E9
 * precedent: src owns no byte-identical exported helper).
 */

/** The legacy bin isWorkIdentity verbatim: the exact-key set, then the repository string, the project array and the remaining strings in legacy order. */
function isWorkIdentity(value: unknown): value is WorkIdentity {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id']) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.repository_id === 'string' &&
    isStringArray(value.project_ids) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.integrations_digest === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.work_id === 'string'
  );
}

/** The legacy bin isStateVersion verbatim: the exact-key set, then the revision number and the digest string in legacy order. */
function isStateVersion(value: unknown): value is StateVersion {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, ['revision', 'digest']) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.revision === 'number' &&
    isString(value.digest)
  );
}

/** Legacy isInterruptedSourceRetirementEvidence verbatim: the six exact keys, the schema label, the interrupted status, the remaining strings and the writer array in legacy order. */
export function isInterruptedSourceRetirementEvidence(value: unknown): value is InterruptedSourceRetirementEvidence {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, [
      'schema',
      'source_thread_id',
      'source_thread_status',
      'read_thread_ref',
      'list_agents_ref',
      'active_source_writer_ids',
    ]) &&
    value.schema === 'InterruptedSourceRetirementEvidence/v1' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.source_thread_id === 'string' &&
    value.source_thread_status === 'interrupted' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.read_thread_ref === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.list_agents_ref === 'string' &&
    Array.isArray(value.active_source_writer_ids) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    value.active_source_writer_ids.every((writerId) => typeof writerId === 'string')
  );
}

/** The interrupted source retirement inspection record shape enforced by isInterruptedSourceRetirementInspection. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the exact-key restriction is enforced at runtime by isInterruptedSourceRetirementInspection (the owning boundary).
export type InterruptedSourceRetirementInspection = Record<string, unknown> & {
  identity: WorkIdentity;
  attempt: number;
};

/** Legacy isInterruptedSourceRetirementInspection verbatim: the identity/attempt exact-key set, the identity guard, then the attempt bounds in legacy order. */
export function isInterruptedSourceRetirementInspection(
  value: unknown,
): value is InterruptedSourceRetirementInspection {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, ['identity', 'attempt']) &&
    isWorkIdentity(value.identity) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.attempt === 'number' &&
    Number.isSafeInteger(value.attempt) &&
    value.attempt >= 1
  );
}

/** Legacy isInterruptedSourceRetirementCas verbatim: the three state-version gates, the maintenance generation bounds, the decision pointer and the evidence guard in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the input gate already validated the record shape before the CAS fields are read.
export function isInterruptedSourceRetirementCas(value: Record<string, unknown>): boolean {
  return (
    isStateVersion(value.expectedWork) &&
    isStateVersion(value.expectedLedger) &&
    isStateVersion(value.expectedJournal) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.expectedMaintenanceGeneration === 'number' &&
    Number.isSafeInteger(value.expectedMaintenanceGeneration) &&
    value.expectedMaintenanceGeneration >= 0 &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.decisionPointer === 'string' &&
    isInterruptedSourceRetirementEvidence(value.evidence)
  );
}

/** The interrupted source retirement apply-request input shape enforced by isInterruptedSourceRetirementInput. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the exact-key restriction is enforced at runtime by isInterruptedSourceRetirementInput (the owning boundary).
export type InterruptedSourceRetirementInput = Record<string, unknown> & {
  identity: WorkIdentity;
  attempt: number;
  actionId: string;
  issueId: string;
  expectedWork: StateVersion;
  expectedLedger: StateVersion;
  expectedJournal: StateVersion;
  expectedMaintenanceGeneration: number;
  decisionPointer: string;
  evidence: InterruptedSourceRetirementEvidence;
};

/** Legacy isInterruptedSourceRetirementInput verbatim: the ten exact keys, the identity guard, the attempt bounds, the action and issue strings, then the CAS gate in legacy order. */
export function isInterruptedSourceRetirementInput(value: unknown): value is InterruptedSourceRetirementInput {
  return (
    isRecord(value) &&
    isExactSelectorKeys(value, [
      'identity',
      'attempt',
      'actionId',
      'issueId',
      'expectedWork',
      'expectedLedger',
      'expectedJournal',
      'expectedMaintenanceGeneration',
      'decisionPointer',
      'evidence',
    ]) &&
    isWorkIdentity(value.identity) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.attempt === 'number' &&
    Number.isSafeInteger(value.attempt) &&
    value.attempt >= 1 &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.actionId === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.issueId === 'string' &&
    isInterruptedSourceRetirementCas(value)
  );
}

/** Legacy isInterruptedSourceRetirementModeInput verbatim: the inspect discriminator selects the inspection guard, otherwise the apply-input guard. */
export function isInterruptedSourceRetirementModeInput(
  mode: string,
  value: unknown,
): value is InterruptedSourceRetirementInspection | InterruptedSourceRetirementInput {
  return mode === 'inspect'
    ? isInterruptedSourceRetirementInspection(value)
    : isInterruptedSourceRetirementInput(value);
}

/**
 * Legacy assertInterruptedSourceRetirementInput verbatim: the apply-input
 * gate, then the fixed apply-request shape error. The return type is void
 * rather than an assertion signature because the bin wrapper calls it
 * through a dynamic-import binding, which TypeScript rejects for assertion
 * calls without a per-name explicit annotation (TS2775); the bin wrapper
 * re-establishes the local asserts contract. The narrowing is sound because
 * the throw leaves no normal return, so a normal return proves the record
 * passed the predicate.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the predicate gate validates before the throw.
export function assertInterruptedSourceRetirementInput(value: unknown): void {
  if (!isInterruptedSourceRetirementInput(value))
    throw Error('Interrupted Source retirement apply request shape differs');
}

/**
 * Retired-source capture envelope boundary for bin/run.ts (anti-slop
 * campaign B-E20c). The legacy cluster gated the retired-source capture
 * request envelope with isRetiredSourceCaptureEnvelope - the isRecord gate,
 * the 'RetiredSourceCapture/v1' schema check, then the authority and
 * operation guards in that order. isRetiredSourceCaptureAuthority gated the
 * workspace, operator-handle and native-turn-evidence strings, the three
 * expected state versions, the maintenance generation number and the
 * retirement operation and claim strings in legacy order. isRetiredSourceCaptureOperation
 * gated the work identity, the attempt as a strictly positive safe integer,
 * the action and issue strings, the observation record, the terminal
 * evidence and the candidate snapshot in legacy order. The observation and
 * snapshot guards originated here as documented redundancy (B-E4b
 * precedent) while bin/run.ts retained its own copies for the
 * non-migrated guards; the terminal-evidence gate is the B-E19 exported
 * isRetiredSourceCaptureTerminal, so the bin boundaryIsRetiredSourceCaptureTerminal
 * wrapper binding is retired with this migration. The identity and
 * state-version predicates reuse the internal isWorkIdentity and
 * isStateVersion copies as the single-owner guard chain (B-E20/B-E4b
 * precedent: src owns no byte-identical exported helper).
 *
 * Schema decision: the runtime consumer contract is the
 * RetiredSourceCaptureRequest interface in src/host-state.ts - which this
 * intake chain precedes and whose candidateSnapshot shape the snapshot
 * guard mirrors - and schemas/ carries no retired-source capture envelope
 * schema, so the guards stay code-only per the B-E9/B-E4g/B-E11/B-E12/
 * B-E13/B-E14/B-E19 precedent and no mirror schema is authored.
 */

/** The retired-source capture envelope shape enforced by isRetiredSourceCaptureEnvelope. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the shape gates are owned by isRetiredSourceCaptureEnvelope (the boundary predicate).
export type RetiredSourceCaptureEnvelope = Record<string, unknown> & {
  schema: 'RetiredSourceCapture/v1';
  workspace_id: string;
  operatorHandle: string;
  nativeTurnEvidenceRef: string;
  identity: WorkIdentity;
  attempt: number;
  actionId: string;
  issueId: string;
  expectedWork: StateVersion;
  expectedLedger: StateVersion;
  expectedJournal: StateVersion;
  expectedMaintenanceGeneration: number;
  retirementOperationId: string;
  retirementClaimId: string;
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the observation field keeps the legacy nested record base with the named host-attempt field contract; the shape gate is owned by isRetiredSourceCaptureObservation.
  observation: Record<string, unknown> & { host_attempt_id: string };
  terminalEvidence: RetiredSourceCaptureTerminalEvidence;
  candidateSnapshot: RetiredSourceCaptureRequest['candidateSnapshot'];
};

/** Legacy isRetiredSourceCaptureObservation verbatim: the record gate then the host-attempt string. */
function isRetiredSourceCaptureObservation(
  value: unknown,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts return type: the observation record base keeps the legacy index-access surface while the named field carries the value contract.
): value is Record<string, unknown> & { host_attempt_id: string } {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
  return isRecord(value) && typeof value.host_attempt_id === 'string';
}

/** Legacy isRetiredSourceCaptureSnapshot verbatim: the record gate, the schema label, the entries array and the five member shapes in legacy order. */
function isRetiredSourceCaptureSnapshot(value: unknown): value is RetiredSourceCaptureRequest['candidateSnapshot'] {
  return (
    isRecord(value) &&
    value.schema === 'UnverifiedSourceSnapshot/v1' &&
    Array.isArray(value.entries) &&
    value.entries.every(
      (entry) =>
        isRecord(entry) &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.path === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.sha256 === 'string' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
        typeof entry.size === 'number' &&
        Number.isSafeInteger(entry.size) &&
        entry.size >= 0,
    )
  );
}

/** Legacy isRetiredSourceCaptureAuthority verbatim: the three envelope strings, the three state versions, the maintenance generation number and the two retirement strings in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the envelope gate already validated the record shape before the authority fields are read.
function isRetiredSourceCaptureAuthority(value: Record<string, unknown>): boolean {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.workspace_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.operatorHandle === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.nativeTurnEvidenceRef === 'string' &&
    isStateVersion(value.expectedWork) &&
    isStateVersion(value.expectedLedger) &&
    isStateVersion(value.expectedJournal) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.expectedMaintenanceGeneration === 'number' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.retirementOperationId === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.retirementClaimId === 'string'
  );
}

/** Legacy isRetiredSourceCaptureOperation verbatim: the identity guard, the attempt bounds, the action and issue strings, the observation, terminal-evidence and snapshot gates in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the envelope gate already validated the record shape before the operation fields are read.
function isRetiredSourceCaptureOperation(value: Record<string, unknown>): value is RetiredSourceCaptureEnvelope {
  return (
    isWorkIdentity(value.identity) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.attempt === 'number' &&
    Number.isSafeInteger(value.attempt) &&
    value.attempt > 0 &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.actionId === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.issueId === 'string' &&
    isRetiredSourceCaptureObservation(value.observation) &&
    isRetiredSourceCaptureTerminal(value.terminalEvidence) &&
    isRetiredSourceCaptureSnapshot(value.candidateSnapshot)
  );
}

/**
 * Legacy isRetiredSourceCaptureEnvelope: the isRecord gate, the schema
 * check, then the authority and operation guards in legacy order. The bin
 * retired-source capture consumer gates the parsed request through this
 * exported predicate via the B-E20t binding helper
 * assertRetiredSourceRequestBinding, which rejects with 'Retired-source
 * request workspace or owner binding differs'.
 */
export function isRetiredSourceCaptureEnvelope(value: unknown): value is RetiredSourceCaptureEnvelope {
  return (
    isRecord(value) &&
    value.schema === 'RetiredSourceCapture/v1' &&
    isRetiredSourceCaptureAuthority(value) &&
    isRetiredSourceCaptureOperation(value)
  );
}

/**
 * Legacy retired-source capture-result item guards, migrated from bin/run.ts
 * in anti-slop campaign B-E20d (the B-E20c residual inventory): the item,
 * change and issued-action shape gates that the native-turn capture-result
 * consumers run over decoded turn items, file changes and the issued-action
 * inventory. The guards keep their legacy order and byte-exact accept/
 * reject behavior; none throws - each returns a boolean and its consumers
 * own the rejection messages and their order. The bin consumers (the
 * native-turn payload parser, the retired-source effects builder and the
 * file-change reader) call the exported predicates through the dynamic-
 * import bindings. The assembly readRetiredSourceNativeTurn and its
 * closure stay in bin/run.ts for this campaign: the assembly drags more
 * than eight further symbols (the expected-value record, the payload
 * parser, the turn-binding assertion, the thread-output collector, the
 * command, wave and file-change readers and the read-artifact guards), so
 * the cohesive migrated sub-family is the types and guards alone (B-E20d
 * residual inventory). B-E20e subsequently migrated the expected-value
 * record, the payload parser, the turn-binding assertion and the three
 * parser-private read guards (the B-E20e residual inventory); the remaining
 * assembly closure stays in bin/run.ts. B-E20g subsequently migrated the
 * command-reader sub-family (the command inventory reader, its output reader
 * and the two output guards; the B-E20g residual inventory); the remaining
 * assembly closure stays in bin/run.ts.
 *
 * Schema decision: schemas/ carries no retired-source item, change,
 * issued-action or development-packet shape schema (the
 * DevelopmentTaskPacket/v1 label appears in no schema file), so the guards
 * stay code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19
 * precedent and no mirror schema is authored.
 */

/** The legacy bin RetiredSourceItem type verbatim: the decoded turn item shape. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the shape gate is owned by isRetiredSourceItem (the boundary predicate).
export type RetiredSourceItem = Record<string, unknown> & { id: string; type: string };

/** The legacy bin RetiredSourceChange type verbatim: the file-change diff shape. */
export type RetiredSourceChange = { path: string; diff: { text: string; truncated: boolean } };

/** The legacy bin RetiredSourceIssuedAction type verbatim: the issued-action inventory entry shape. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the Record<string, unknown> base keeps the legacy index-access surface while the named fields carry the value contract; the shape gates are owned by isRetiredSourceIssuedAction with its two private binding predicates.
export type RetiredSourceIssuedAction = Record<string, unknown> & {
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the request record base keeps the legacy index-access surface while the named fields carry the value contract; the shape gate is owned by hasRetiredSourceActionBinding (the private binding predicate).
  request: Record<string, unknown> & { action_id: string; stage_id: string; scope_digest: string };
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the action record base keeps the legacy index-access surface while the named fields carry the value contract; the shape gate is owned by hasRetiredSourceActionBinding (the private binding predicate).
  action: Record<string, unknown> & { action_id: string; stage_id: string; scope_digest: string };
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts type: the development-packet record base keeps the legacy index-access surface while the named fields carry the value contract; the shape gate is owned by isRetiredSourcePacketBinding (the private packet predicate).
  development_packet: Record<string, unknown> & {
    schema: 'DevelopmentTaskPacket/v1';
    work_item_id: string;
    attempt: number;
    packet_id: string;
    digest: string;
  };
  issue_id: string;
  host_attempt_id: string;
};

/** The legacy bin RetiredSourceTurnBinding interface verbatim: the interrupted-thread binding result shape. */
export interface RetiredSourceTurnBinding {
  threadId: string;
  threadStatus: string;
  turnId: string;
  turnStatus: 'interrupted';
}

/** Legacy isRetiredSourceItem verbatim: the record gate then the item id and type strings. */
export function isRetiredSourceItem(value: unknown): value is RetiredSourceItem {
  return (
    isRecord(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.type === 'string'
  );
}

/** Legacy isRetiredSourceChange verbatim: the record gate, the change path, the diff record gate and the diff text and truncated flags in legacy order. */
export function isRetiredSourceChange(value: unknown): value is RetiredSourceChange {
  return (
    isRecord(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.path === 'string' &&
    isRecord(value.diff) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.diff.text === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.diff.truncated === 'boolean'
  );
}

/** Legacy isRetiredSourceIssuedAction verbatim: the record gate, the action binding gate then the development-packet gate in legacy order. */
function isRetiredSourceIssuedAction(value: unknown): value is RetiredSourceIssuedAction {
  return (
    isRecord(value) && hasRetiredSourceActionBinding(value) && isRetiredSourcePacketBinding(value.development_packet)
  );
}

/** Legacy hasRetiredSourceActionBinding verbatim: the request and action record gates, then the six binding strings, the issue and host-attempt strings in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the issued-action record gate already validated the record shape before the binding fields are read.
function hasRetiredSourceActionBinding(value: Record<string, unknown>): value is RetiredSourceIssuedAction {
  return (
    isRecord(value.request) &&
    isRecord(value.action) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.request.action_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.request.stage_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.request.scope_digest === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.action.action_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.action.stage_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.action.scope_digest === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.issue_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.host_attempt_id === 'string'
  );
}

/** Legacy isRetiredSourcePacketBinding verbatim: the record gate, the packet schema label, the work-item string, the safe-integer attempt, the packet-id and digest strings in legacy order. */
function isRetiredSourcePacketBinding(value: unknown): value is RetiredSourceIssuedAction['development_packet'] {
  return (
    isRecord(value) &&
    value.schema === 'DevelopmentTaskPacket/v1' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.work_item_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.attempt === 'number' &&
    Number.isSafeInteger(value.attempt) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.packet_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof value.digest === 'string'
  );
}

/**
 * Legacy retired-source native-turn payload sub-family, migrated from
 * bin/run.ts in anti-slop campaign B-E20e (the B-E20d residual inventory):
 * the turn-payload parser, the turn-binding assertion and the three
 * parser-private read guards, reached by the assembly readRetiredSourceNativeTurn
 * consumer through the dynamic-import binding. The pair keeps its legacy
 * check order and byte-exact accept/reject behavior: the read-artifact shape
 * gate rejects with 'Retired-source native evidence contract differs', the
 * turn item collection with 'Retired-source turn is invalid', each turn item
 * through the B-E20d isRetiredSourceItem boundary predicate with 'Retired-
 * source thread item is invalid', and the thread/turn binding with 'Retired-
 * source original thread or interrupted turn differs'. The exact own-key
 * sets reuse isExactSelectorKeys (byte-identical to the legacy bin exactKeys)
 * and the array gates are the inline Array.isArray checks of the legacy
 * isUnknownArray helper; the binding result reuses the B-E20d
 * RetiredSourceTurnBinding shape. The assembly readRetiredSourceNativeTurn
 * and its collect/read helpers stay in bin/run.ts for this campaign: the
 * assembly drags further symbols (the thread-output collector, the command
 * and wave readers, the effects builder and the file-change reader), so the
 * cohesive migrated sub-family is the payload pair and its private guards
 * (B-E20e residual inventory). B-E20g subsequently migrated the command
 * inventory reader, its output reader and the two output guards (the B-E20g
 * residual inventory); the remaining assembly closure (the wave matcher, the
 * file-change reader, the effects builder and the assembly glue) stays in
 * bin/run.ts.
 *
 * Schema decision: schemas/ carries no retired-source turn-read or
 * issued-turn-read shape schema, so the guards stay code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */

/** The legacy bin RetiredSourceExpected type verbatim: the expected source-identity record. */
export type RetiredSourceExpected = {
  sourceThreadId: string;
  sourceTurnId: string;
  actionId: string;
  issueId: string;
  hostAttemptId: string;
  workId: string;
  attempt: number;
  sourcePaths: string[];
};

/** Legacy isRetiredSourceReadArtifact verbatim: the exact-key read-artifact gates in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the caller gates the artifact record before the guard reads its fields.
function isRetiredSourceReadArtifact(artifact: Record<string, unknown>): boolean {
  return (
    (isExactSelectorKeys(artifact, ['schema', 'data']) && artifact.schema === 'RetiredSourceTurnRead/v1') ||
    (isExactSelectorKeys(artifact, ['schema', 'host', 'tool', 'max_output_chars_per_item', 'data']) &&
      artifact.schema === 'CoreNativeIssuedTurnRead/v1' &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
      typeof artifact.host === 'string' &&
      artifact.tool === 'mcp__codex_app__read_thread')
  );
}

/** Legacy hasRetiredSourceReadData verbatim: the read-data record gates and the single-turn cardinality. */
function hasRetiredSourceReadData(
  value: unknown,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts predicate return: the record gate types are verbatim from the migrated guard.
): value is Record<string, unknown> & { thread: Record<string, unknown>; turns: unknown[] } {
  return isRecord(value) && isRecord(value.thread) && Array.isArray(value.turns) && value.turns.length === 1;
}

/** Legacy hasRetiredSourceTurnItems verbatim: the turn record gate then the item array gate. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts predicate return: the record gate type is verbatim from the migrated guard.
function hasRetiredSourceTurnItems(value: unknown): value is Record<string, unknown> & { items: unknown[] } {
  return isRecord(value) && Array.isArray(value.items);
}

/** Legacy assertRetiredSourceTurnBinding verbatim: the thread/turn binding gates in legacy order, then the binding result. */
function assertRetiredSourceTurnBinding(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the payload parser gates the thread record before the binding fields are read.
  thread: Record<string, unknown>,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the payload parser gates the turn record before the binding fields are read.
  turn: Record<string, unknown>,
  items: RetiredSourceItem[],
  expected: RetiredSourceExpected,
): RetiredSourceTurnBinding {
  if (
    thread.id !== expected.sourceThreadId ||
    !isRecord(thread.status) ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed boundary record.
    typeof thread.status.type !== 'string' ||
    !thread.status.type ||
    turn.id !== expected.sourceTurnId ||
    turn.status !== 'interrupted' ||
    items.length > 4096 ||
    items.some((item) => item.type === 'agentMessage' && item.phase === 'final')
  )
    throw Error('Retired-source original thread or interrupted turn differs');

  return { threadId: thread.id, threadStatus: thread.status.type, turnId: turn.id, turnStatus: 'interrupted' };
}

/** Legacy parseRetiredSourceNativeTurnPayload verbatim: the shape gate, the single-turn extraction, the item map through the B-E20d boundary predicate and the binding assertion, in legacy order. */
function parseRetiredSourceNativeTurnPayload(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the artifact arrives unvalidated from caller data; the shape gate validates before the payload fields are read.
  artifactValue: unknown,
  expected: RetiredSourceExpected,
): RetiredSourceTurnBinding & { items: RetiredSourceItem[] } {
  if (
    !isRecord(artifactValue) ||
    !isRetiredSourceReadArtifact(artifactValue) ||
    !hasRetiredSourceReadData(artifactValue.data)
  )
    throw Error('Retired-source native evidence contract differs');

  const thread = artifactValue.data.thread,
    turn = artifactValue.data.turns[0];

  if (!hasRetiredSourceTurnItems(turn)) throw Error('Retired-source turn is invalid');

  const items = turn.items.map((value) => {
    if (!isRetiredSourceItem(value)) throw Error('Retired-source thread item is invalid');

    return value;
  });

  const binding = assertRetiredSourceTurnBinding(thread, turn, items, expected);

  return { ...binding, items };
}

/** Legacy collectRetiredSourceThreadOutput verbatim: the depth bound, null gate, string, array and record walk in legacy order; the issued-action and wave collectors feed the caller's accumulators. */
function collectRetiredSourceThreadOutput(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the walk value arrives unvalidated from caller data; the depth, null, string, array and record gates validate before each branch.
  value: unknown,
  depth: number,
  issued: unknown[],
  waves: unknown[],
): void {
  if (depth > 5 || value === null || value === undefined) return;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the string branch is part of the legacy walk for the unparsed value.
  if (typeof value === 'string') return collectRetiredSourceJsonText(value, depth, issued, waves);

  if (Array.isArray(value)) {
    for (const entry of value) collectRetiredSourceThreadOutput(entry, depth + 1, issued, waves);

    return;
  }

  if (isRecord(value)) collectRetiredSourceOutputRecord(value, depth, issued, waves);
}

/** Legacy collectRetiredSourceJsonText verbatim: the size and shape gate, then the recursive parse with the non-JSON swallow. */
function collectRetiredSourceJsonText(value: string, depth: number, issued: unknown[], waves: unknown[]): void {
  if (value.length > 256 * 1024 || !/^[\s]*[[{]/.test(value)) return;

  try {
    collectRetiredSourceThreadOutput(parseRunJsonUnknown(value), depth + 1, issued, waves);
  } catch {
    /* command output need not be JSON */
  }
}

/** Legacy collectRetiredSourceOutputRecord verbatim: the issued-action, wave and stdout branches in legacy order. */
function collectRetiredSourceOutputRecord(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the record gate already validated the value before the field reads.
  value: Record<string, unknown>,
  depth: number,
  issued: unknown[],
  waves: unknown[],
): void {
  if (value.schema === 'VidaAgentRunResult/v1' && Array.isArray(value.issued_actions))
    for (const action of value.issued_actions) issued.push(action);

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the string check is part of the legacy wave-identity gate for the unparsed record field.
  if (value.status === 'wave_issued' && typeof value.issue_id === 'string') waves.push(value);

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the string check is part of the legacy stdout recursion gate for the unparsed record field.
  if (typeof value.stdout === 'string') collectRetiredSourceThreadOutput(value.stdout, depth + 1, issued, waves);
}

/**
 * Legacy retired-source command-reader sub-family, migrated from bin/run.ts
 * in anti-slop campaign B-E20g (the B-E20e residual inventory): the command
 * inventory reader, its output-completeness reader and the two output guards,
 * reached by the assembly readRetiredSourceNativeTurn consumer through the
 * dynamic-import binding. The sub-family keeps its legacy check order and
 * byte-exact accept/reject behavior: the inventory gate rejects with
 * 'Retired-source command inventory has a duplicate or unresolved outcome',
 * the output gate with 'Retired-source command output is incomplete' and the
 * truncated-effect guard with 'Retired-source truncated command output could
 * hide an effect'. The status gate reuses the existing
 * isRetiredSourceCommandStatus predicate and the record gate the module
 * isRecord binding (byte-identical to the legacy bin run-request-fields
 * isRecord). The assembly readRetiredSourceNativeTurn stays in bin/run.ts
 * for this campaign: after this migration it still drags the wave matcher
 * and the artifact digest, so it does not reduce to pure delegation (B-E20g
 * residual inventory; the file-change reader pair migrated separately in
 * B-E20i; the effects builder migrated in B-E20n).
 *
 * Schema decision: schemas/ carries no retired-source command or
 * command-output shape schema, so the guards stay code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d/B-E20e precedent and no
 * mirror schema is authored.
 */

/** Legacy bin digest verbatim over the retired-source evidence bytes: sha256 hex of the UTF-8 command and output payloads. */
const retiredSourceDigest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Legacy readRetiredSourceCommand verbatim: the inventory gate, the output read, the conditional collect and the safety assertion, in legacy order. */
function readRetiredSourceCommand(
  item: RetiredSourceItem,
  commandIds: Set<string>,
  collect: (value: unknown, depth?: number) => void,
): RetiredSourceCaptureTerminalEvidence['observed_commands'][number] {
  const itemId = item.id,
    command = item.command,
    status = item.status,
    exitCode = item.exitCode;

  if (
    typeof itemId !== 'string' ||
    commandIds.has(itemId) ||
    typeof command !== 'string' ||
    !isRetiredSourceCommandStatus(status) ||
    typeof exitCode !== 'number' ||
    !Number.isSafeInteger(exitCode)
  )
    throw Error('Retired-source command inventory has a duplicate or unresolved outcome');
  commandIds.add(itemId);
  const { output, present, truncated } = readRetiredSourceCommandOutput(item);

  if (present) collect(output);
  assertRetiredSourceCommandOutputIsSafe(truncated, command);

  return {
    ref: itemId,
    status,
    exit_code: exitCode,
    command_sha256: retiredSourceDigest(Buffer.from(command, 'utf8')),
    output_sha256: present ? retiredSourceDigest(Buffer.from(output, 'utf8')) : null,
    output_present: present,
    output_truncated: truncated,
  };
}

/** Legacy readRetiredSourceCommandOutput verbatim: the record gate, the completeness gate and the output extraction, in legacy order; the inferred return shape is { output: string, present: boolean, truncated: boolean }. */
function readRetiredSourceCommandOutput(item: RetiredSourceItem) {
  const outputRecord = isRecord(item.output) ? item.output : undefined;
  const present = item.output !== null && item.output !== undefined;

  if (!isCompleteRetiredSourceCommandOutput(present, outputRecord))
    throw Error('Retired-source command output is incomplete');

  return {
    output: present && outputRecord && typeof outputRecord.text === 'string' ? outputRecord.text : '',
    present,
    truncated: present && outputRecord?.truncated === true,
  };
}

/** Legacy isCompleteRetiredSourceCommandOutput verbatim: the absent-output acceptance then the text and truncated shape gate. */
function isCompleteRetiredSourceCommandOutput(present: boolean, output: Record<string, unknown> | undefined): boolean {
  return !present || (output !== undefined && typeof output.text === 'string' && typeof output.truncated === 'boolean');
}

/** Legacy matchesRetiredSourceIssueWave verbatim: the issue/host-attempt identity gate on the collected wave record. */
function matchesRetiredSourceIssueWave(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the wave record arrives unvalidated from the collector walk; the isRecord gate validates before the field reads.
  value: unknown,
  expected: RetiredSourceExpected,
): boolean {
  return isRecord(value) && value.issue_id === expected.issueId && value.host_attempt_id === expected.hostAttemptId;
}

/**
 * Legacy bin inline command-count gate, expected-match filters and mapping
 * gates, extracted verbatim from the readRetiredSourceNativeTurn assembly in
 * anti-slop campaign B-E20u (the B-E20p residual inventory): the complete
 * command inventory count gate, the issued-action expected-match filter over
 * the collected issued actions, the collected-wave expected-match filter
 * through the B-E20h matchesRetiredSourceIssueWave predicate and the
 * unique-mapping and record-presence gates, in legacy order. The cluster
 * keeps its byte-exact accept/reject behavior: the inventory gate rejects
 * with 'Retired-source complete command inventory is absent' when no command
 * was collected or more than 512 were collected; the mapping gates reject
 * with 'Retired-source original issue mapping differs' when the issued
 * actions or the collected waves do not resolve to exactly one expected
 * match each, and with 'Retired-source original issue mapping is missing'
 * when the matched action or the wave record is absent or not a record. The
 * returned matched action and wave records feed the bin's B-E20p
 * bindRetiredSourceIssueRecord call, which the assembly keeps after this
 * call; the reference-shape guard, the JSON.parse and isRecord gates, the
 * collect closure glue, the payload parse, the file-change map, the effects
 * call and the result and digest assembly stay in bin/run.ts.
 */

/** Legacy bin inline command-count gate, expected-match filters and mapping gates, extracted verbatim in anti-slop campaign B-E20u: the inventory count gate then the two expected-match filters and the mapping gates in legacy order; the explicit return shape is the matched issued action and the validated issued-wave record consumed by the B-E20p binding call. */
export function resolveRetiredSourceNativeTurnEvidence(
  commands: unknown[],
  issued: unknown[],
  waves: unknown[],
  expected: RetiredSourceExpected,
) {
  if (!commands.length || commands.length > 512) throw Error('Retired-source complete command inventory is absent');

  const matches = issued
    .filter(isRetiredSourceIssuedAction)
    .filter(
      (entry) =>
        entry.request.action_id === expected.actionId &&
        entry.action.action_id === expected.actionId &&
        entry.issue_id === expected.issueId &&
        entry.host_attempt_id === expected.hostAttemptId,
    );

  const direct = waves.filter((entry) => matchesRetiredSourceIssueWave(entry, expected));

  if (matches.length !== 1 || direct.length !== 1) throw Error('Retired-source original issue mapping differs');

  const matched = matches[0],
    issuedWave = direct[0];

  if (!matched || !isRecord(issuedWave)) throw Error('Retired-source original issue mapping is missing');

  return { matched, issuedWave };
}

/**
 * Legacy bin inline issued-packet binding gate and issue-record builder,
 * extracted verbatim from the readRetiredSourceNativeTurn assembly in
 * anti-slop campaign B-E20p (the B-E20o residual inventory): the
 * assembly-level packet binding check and the issue record it validates,
 * the last inline symbols the B-E20o evidence-file extraction left in the
 * assembly. The pair keeps its legacy check order and byte-exact
 * accept/reject behavior: the binding gate rejects with 'Retired-source
 * original issued packet binding differs' when the development packet is
 * absent, its schema label, work item, attempt, packet id or digest differs
 * from the expected record or the issued wave, the digest is not a SHA-256
 * hex value, or the action stage or scope differs from its request; the
 * builder then copies the validated action, packet and matched identities
 * into the issue record. The packet and action records reuse the B-E20e
 * RetiredSourceIssuedAction boundary type and the expected identities the
 * RetiredSourceExpected boundary record; the digest shape gate keeps the
 * inline SHA-256 hex regex of the legacy assembly with no separate owner.
 * The caller gates the issued-wave record before the call, so the wave
 * parameter carries the validated record shape. The remaining assembly (the
 * reference-shape guard, the commands/waves match, the result assembly and
 * the artifact digest wiring) stays in bin/run.ts.
 *
 * Schema decision: the DevelopmentTaskPacket/v1 label appears in no schema
 * file (the binding gate reuses the label of the B-E20e inventory packet
 * predicate), so the guards stay code-only per the B-E9/B-E4g/B-E11/B-E12/
 * B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** Legacy bin inline issued-packet binding gate and issue-record builder, extracted verbatim in anti-slop campaign B-E20p: the packet binding gate then the issue-record copy in legacy order; the inferred return shape is the issue record consumed by the native-read result. */
export function bindRetiredSourceIssueRecord(
  matched: RetiredSourceIssuedAction,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- byte-exact legacy bin/run.ts parameter type: the caller's issued-wave record gate already validated the record shape before the packet-id field read.
  issuedWave: Record<string, unknown>,
  expected: RetiredSourceExpected,
) {
  const action = matched.action,
    packet = matched.development_packet;

  if (
    !packet ||
    packet.schema !== 'DevelopmentTaskPacket/v1' ||
    packet.work_item_id !== expected.workId ||
    packet.attempt !== expected.attempt ||
    packet.packet_id !== issuedWave.packet_id ||
    typeof packet.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(packet.digest) ||
    action.stage_id !== matched.request.stage_id ||
    action.scope_digest !== matched.request.scope_digest
  )
    throw Error('Retired-source original issued packet binding differs');

  return {
    action_id: action.action_id,
    issue_id: matched.issue_id,
    host_attempt_id: matched.host_attempt_id,
    packet_id: packet.packet_id,
    packet_digest: packet.digest,
    work_item_id: packet.work_item_id,
    attempt: packet.attempt,
    stage_id: action.stage_id,
    scope_digest: action.scope_digest,
  };
}

/** Legacy assertRetiredSourceCommandOutputIsSafe verbatim: the truncated read-only acceptance then the effect-hiding guard. */
function assertRetiredSourceCommandOutputIsSafe(truncated: boolean, command: string): void {
  if (
    truncated &&
    (!/\bGet-Content\b/i.test(command) ||
      /\b(Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|write_text|write_bytes|writeFileSync)\b/i.test(
        command,
      ))
  )
    throw Error('Retired-source truncated command output could hide an effect');
}

/**
 * Legacy retired-source declared-edit and file-change reader pair, migrated
 * from bin/run.ts in anti-slop campaign B-E20i (the B-E20g residual
 * inventory): the declared edit-path reconciler reached by the bin command
 * effects builder and the file-change evidence reader reached by the bin
 * assembly readRetiredSourceNativeTurn, both through the dynamic-import
 * binding. The pair keeps its legacy check order and byte-exact
 * accept/reject behavior: the reconciler rejects with 'Retired-source
 * document edit result is unresolved' and 'Retired-source document edit
 * paths differ from the recorded command', and the reader rejects with
 * 'Retired-source file-change event is unresolved' and 'Retired-source
 * file-change evidence is incomplete'. The JSON gate reuses the module
 * parseRunJsonUnknown binding, the record gate the module isRecord binding
 * and the array gate the module isStringArray binding (byte-identical to the
 * legacy bin run-request-fields helpers); the change guard reuses the module
 * isRetiredSourceChange predicate and the relative-path normalization the
 * node:path bindings. The assembly readRetiredSourceNativeTurn stays in
 * bin/run.ts for this campaign: it still drags the wave matcher, the effects
 * builder and the artifact digest, so it does not reduce to pure delegation
 * (B-E20g residual inventory, updated by B-E20i).
 *
 * Schema decision: schemas/ carries no retired-source file-change or edit
 * report shape schema, so the guards stay code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d/B-E20e precedent and no
 * mirror schema is authored.
 */

/** Legacy bin retiredSourceDeclaredEditPaths verbatim: the declared-path extraction, the output-record gate, the JSON parse with the unresolved rejection and the updated-paths reconciliation, in legacy order. */
function retiredSourceDeclaredEditPaths(event: RetiredSourceItem, command: string): string[] {
  const declared = [...command.matchAll(/\bedit\(['"]((?:packages\/agent|docs)\/[A-Za-z0-9_./-]+)['"]/g)].flatMap(
    (match) => (match[1] ? [match[1]] : []),
  );

  const output = isRecord(event.output) && typeof event.output.text === 'string' ? event.output.text : '';
  let report;

  try {
    report = parseRunJsonUnknown(output);
  } catch {
    throw Error('Retired-source document edit result is unresolved');
  }

  if (!isRecord(report) || !isStringArray(report.updated) || report.updated.some((value) => !declared.includes(value)))
    throw Error('Retired-source document edit paths differ from the recorded command');

  return report.updated;
}

/** Legacy bin readRetiredSourceFileChange verbatim: the completion gate, the change guard and the per-change completeness gate with the relative-path normalization, in legacy order. */
export function readRetiredSourceFileChange(root: string, item: RetiredSourceItem): { ref: string; paths: string[] } {
  if (item.status !== 'completed' || !Array.isArray(item.changes) || !item.changes.every(isRetiredSourceChange))
    throw Error('Retired-source file-change event is unresolved');

  return {
    ref: item.id,
    paths: item.changes.map((change) => {
      if (!isRetiredSourceChange(change) || change.diff.truncated !== false)
        throw Error('Retired-source file-change evidence is incomplete');

      return path.relative(root, path.resolve(change.path)).replaceAll('\\', '/');
    }),
  };
}

/**
 * Legacy addRetiredSourceFileEffects verbatim, migrated from bin/run.ts in
 * anti-slop campaign B-E20j (the B-E20h closure inventory): the file-change
 * event shape gate and the per-change effect add walk, in legacy order, with
 * the byte-exact 'Retired-source file-change event is invalid' rejection.
 * The change predicate reuses the module isRetiredSourceChange binding
 * (byte-identical to the legacy bin boundaryIsRetiredSourceChange alias).
 * The retiredSourceEffects assembly migrated in B-E20n and is now a
 * module-local caller of this adder (the patch/command adders migrated in
 * B-E20m/B-E20l).
 */
export function addRetiredSourceFileEffects(
  event: RetiredSourceItem,
  add: (
    event: RetiredSourceItem,
    sourcePath: string,
    kind: 'command' | 'patch' | 'file_change',
    body: string,
    patchRef: string | undefined,
  ) => void,
): void {
  if (!Array.isArray(event.changes) || !event.changes.every(isRetiredSourceChange))
    throw Error('Retired-source file-change event is invalid');

  for (const change of event.changes) {
    if (isRetiredSourceChange(change)) add(event, change.path, 'file_change', change.diff.text, undefined);
  }
}

/**
 * Legacy addRetiredSourceCommandEffects verbatim, migrated from bin/run.ts
 * in anti-slop campaign B-E20l (the B-E20h closure inventory): the write-
 * syntax gate, the ordered write-path extraction (with the declared-edit
 * paths appended for edit-helper commands), the unresolved-mutation and
 * failed-effect rejections and the deduped add walk, in legacy order. The
 * write-syntax trio (B-E20k) and retiredSourceDeclaredEditPaths (B-E20i)
 * are module-local single owners here (the B-E20l lane's injection seam
 * collapsed at port once B-E20k landed) and are consumed only internally,
 * so they stay unexported. The retiredSourceEffects assembly migrated in
 * B-E20n and calls this adder directly.
 */
export function addRetiredSourceCommandEffects(
  event: RetiredSourceItem,
  command: string,
  add: (
    event: RetiredSourceItem,
    sourcePath: string,
    kind: 'command' | 'patch' | 'file_change',
    body: string,
    patchRef: string | undefined,
  ) => void,
): void {
  if (!hasRetiredSourceWriteSyntax(command)) return;
  const paths = extractRetiredSourceWritePaths(command);

  if (hasRetiredSourceEditHelper(command)) paths.push(...retiredSourceDeclaredEditPaths(event, command));

  if (!paths.length && /(?:packages\/agent|docs)\//.test(command))
    throw Error('Retired-source command mutation paths are unresolved: ' + event.id);

  if (paths.length && event.exitCode !== 0) throw Error('Retired-source command effect is unresolved');

  for (const value of new Set(paths)) add(event, value, 'command', command, undefined);
}

/**
 * Legacy retired-source write-syntax trio, migrated from bin/run.ts in
 * anti-slop campaign B-E20k (the B-E20h closure inventory): the writer-
 * syntax predicate, the ordered write-path extractor and the edit-helper
 * predicate feeding the bin command effects builder
 * addRetiredSourceCommandEffects through the dynamic-import binding. The
 * trio keeps its legacy regex predicates, pattern order and extraction
 * order byte-exactly. The builder migrated in B-E20l and the
 * retiredSourceEffects assembly in B-E20n; this trio's consumers are now
 * module-local single owners.
 *
 * Schema decision: the trio parses command text rather than structured
 * records, so no owner schema covers it and no mirror schema is authored
 * (B-E9/B-E4g precedent).
 */

/** Legacy bin hasRetiredSourceWriteSyntax verbatim: the writer-token disjunction then the append/write open-mode check. */
function hasRetiredSourceWriteSyntax(command: string): boolean {
  return (
    /\b(?:write_text|write_bytes|writeFileSync|Set-Content|Add-Content|Out-File)\b/.test(command) ||
    /\.open\(['"](?:a|w)/.test(command)
  );
}

/** Legacy bin extractRetiredSourceWritePaths verbatim: the four-pattern ordered extraction with the assignment-target write guard on the first pattern. */
function extractRetiredSourceWritePaths(command: string): string[] {
  /** @type {string[]} */
  const paths: string[] = [];

  const patterns = [
    /\b(\w+)\s*=\s*Path\([^)]*?((?:packages\/agent|docs)\/[A-Za-z0-9_./-]+)[^)]*\)/g,
    /with Path\([^)]*?((?:packages\/agent|docs)\/[A-Za-z0-9_./-]+)[^)]*\)\.open\(['"](?:a|w)/g,
    /Path\([^)]*?((?:packages\/agent|docs)\/[A-Za-z0-9_./-]+)[^)]*\)\.(?:write_text|write_bytes)\(/g,
    /with \(root\/['"]((?:packages\/agent|docs)\/[A-Za-z0-9_./-]+)['"]\)\.open\(['"](?:a|w)/g,
  ];

  for (const [index, pattern] of patterns.entries()) {
    for (const match of command.matchAll(pattern)) {
      const candidate = match[index === 0 ? 2 : 1];

      if (!candidate) continue;

      if (index !== 0 || new RegExp('\\b' + match[1] + '\\.(?:write_text|write_bytes)\\(').test(command))
        paths.push(candidate);
    }
  }

  return paths;
}

/** Legacy bin hasRetiredSourceEditHelper verbatim: the edit-helper definition, the root-file binding and the write call in legacy order. */
function hasRetiredSourceEditHelper(command: string): boolean {
  return (
    /def edit\(file,transform\):/.test(command) && /p=root\/file/.test(command) && /p\.write_bytes\(/.test(command)
  );
}

/**
 * Legacy retired-source patch-adders trio, migrated from bin/run.ts in
 * anti-slop campaign B-E20m (the B-E20h closure inventory): the git-apply
 * patch effect adder, the referenced-patch safe-byte reader and the
 * diff-header path extractor feeding the bin retiredSourceEffects assembly
 * through the dynamic-import binding. The trio keeps its legacy message
 * order ('Retired-source patch outcome is unresolved',
 * 'Retired-source patch reference is missing',
 * 'Retired-source referenced patch is unsafe',
 * 'Retired-source patch paths are missing'), the exactly-one-reference
 * gate and the retained accumulation order byte-exactly. The patch digest
 * reuses the module retiredSourceDigest single owner (byte-identical to the
 * legacy bin digest); the retiredSourceEffects assembly and the
 * RetiredSourceEffect type migrated in B-E20n and call this adder directly.
 *
 * Schema decision: the trio parses git command text and patch bodies rather
 * than structured records, so no owner schema covers it and no mirror
 * schema is authored (B-E9/B-E4g precedent).
 */

/** Legacy bin addRetiredSourcePatchEffects verbatim: the git-apply match loop, the check/stat/numstat/summary skips, the exactly-one-reference gate, the ordered exclusion filter and the retained accumulation, in legacy order. */
export function addRetiredSourcePatchEffects(
  root: string,
  event: RetiredSourceItem,
  command: string,
  add: (
    event: RetiredSourceItem,
    sourcePath: string,
    kind: 'command' | 'patch' | 'file_change',
    body: string,
    patchRef: string | undefined,
  ) => void,
  retained: { path: string; sha256: string }[],
): void {
  for (const match of command.matchAll(/git apply\b([^;\n]*)/g)) {
    const commandArguments = match[1] ?? '';

    if (/--(?:check|stat|numstat|summary)\b/.test(commandArguments)) continue;

    const patchRefs = [...commandArguments.matchAll(/\.tmp\/[A-Za-z0-9_./-]+\.patch/g)].flatMap((value) =>
      value[0] ? [value[0]] : [],
    );

    if (event.exitCode !== 0 || patchRefs.length !== 1) throw Error('Retired-source patch outcome is unresolved');
    const patchRef = patchRefs[0];

    if (!patchRef) throw Error('Retired-source patch reference is missing');
    const absolute = path.resolve(root, patchRef);

    const bytes = readRetiredSourcePatchBytes(absolute),
      body = bytes.toString('utf8');

    const excluded = [...commandArguments.matchAll(/--exclude=['"]([^'"]+)['"]/g)].flatMap((value) =>
      value[1] ? [value[1]] : [],
    );

    const paths = retiredSourcePatchPaths(body);

    if (!paths.length) throw Error('Retired-source patch paths are missing');

    for (const value of paths.filter((value) => !excluded.includes(value))) add(event, value, 'patch', body, patchRef);
    retained.push({ path: patchRef, sha256: retiredSourceDigest(bytes) });
  }
}

/** Legacy bin readRetiredSourcePatchBytes verbatim: the realpath/isFile/symlink/nlink/size guards then the patch-byte read. */
function readRetiredSourcePatchBytes(absolute: string): Buffer {
  const metadata = lstatSync(absolute);

  if (
    realpathSync(absolute) !== absolute ||
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1 ||
    metadata.size > 5 * 1024 * 1024
  )
    throw Error('Retired-source referenced patch is unsafe');

  return readFileSync(absolute);
}

/** Legacy bin retiredSourcePatchPaths verbatim: the diff --git header path extraction. */
function retiredSourcePatchPaths(body: string): string[] {
  return [...body.matchAll(/^diff --git a\/(\S+) b\/\1\r?$/gm)].flatMap((value) => (value[1] ? [value[1]] : []));
}

/**
 * Legacy retired-source effects assembly and effect type, migrated from
 * bin/run.ts in anti-slop campaign B-E20n (the B-E20h closure inventory):
 * the effects and retained builders, the add callback with the sourcePath
 * normalization, the .tmp/.agent exclusion and the original-scope guard,
 * the item iteration with the fileChange branch, the command-outcome gate
 * and the ordered patch/command adder calls, in legacy order. The assembly
 * keeps its byte-exact accept/reject behavior: the scope guard rejects with
 * 'Retired-source mutation path is outside the original scope' and the
 * command-outcome gate with 'Retired-source command outcome is invalid'.
 * The evidence digest reuses the module retiredSourceDigest single owner
 * (byte-identical to the legacy bin digest); the file-change and
 * patch/command adders are module-local single owners here and are called
 * directly. The bin consumer readRetiredSourceNativeTurn stays in
 * bin/run.ts for this campaign: it still drags the issued-packet binding
 * check and the issue builder, so it does not reduce to pure delegation
 * (B-E20n residual inventory; the evidence-file identity guards migrated
 * separately in B-E20o).
 *
 * Schema decision: the assembly dispatches item types to the migrated
 * adders rather than parsing structured records, so no owner schema covers
 * it and no mirror schema is authored (B-E9/B-E4g precedent).
 */

/** Legacy bin RetiredSourceEffect type verbatim: the retired-source effect record shape. */
type RetiredSourceEffect = {
  path: string;
  event_ref: string;
  kind: 'command' | 'patch' | 'file_change';
  evidence_sha256: string;
  patch_ref?: string;
};

/** Legacy bin retiredSourceEffects verbatim: the effects and retained builders, the scope-guarded add callback, the item iteration with the fileChange branch and the command-outcome gate, and the ordered patch/command adder calls, in legacy order; the inferred return is {effects, retained}. */
export function retiredSourceEffects(root: string, items: RetiredSourceItem[], sourcePaths: string[]) {
  const scope: Set<string> = new Set(sourcePaths),
    /** @type {RetiredSourceEffect[]} */
    effects: RetiredSourceEffect[] = [],
    /** @type {{path: string, sha256: string}[]} */
    retained: { path: string; sha256: string }[] = [];

  const add = (
    event: RetiredSourceItem,
    sourcePath: string,
    kind: 'command' | 'patch' | 'file_change',
    body: string,
    patchRef: string | undefined,
  ) => {
    const relative = path.isAbsolute(sourcePath) ? path.relative(root, sourcePath).replaceAll('\\', '/') : sourcePath;

    if (relative.startsWith('.tmp/') || relative.startsWith('.agent/')) return;

    if (!scope.has(relative)) throw Error('Retired-source mutation path is outside the original scope');

    const effect = {
      path: relative,
      event_ref: event.id,
      kind,
      evidence_sha256: retiredSourceDigest(Buffer.from(body)),
    };

    if (patchRef) Object.assign(effect, { patch_ref: patchRef });

    effects.push(effect);
  };

  for (const event of items) {
    if (event.type === 'fileChange') {
      addRetiredSourceFileEffects(event, add);
      continue;
    }

    if (event.type !== 'commandExecution') continue;
    const command = event.command;

    if (typeof command !== 'string' || typeof event.exitCode !== 'number')
      throw Error('Retired-source command outcome is invalid');
    addRetiredSourcePatchEffects(root, event, command, add, retained);
    addRetiredSourceCommandEffects(event, command, add);
  }

  return { effects, retained };
}

/**
 * Legacy bin inline evidence-file identity guards, extracted from the
 * readRetiredSourceNativeTurn assembly in anti-slop campaign B-E20o (the
 * B-E20n residual inventory): the evidence-reference path resolution with
 * the escape/realpath/isFile/symlink/nlink pre-read guards and the pre-read
 * size bound, the evidence-byte read and the post-read re-stat
 * dev/ino/size comparison, in legacy stat-call order. The helper keeps its
 * byte-exact accept/reject behavior: the path gate rejects with 'Retired-
 * source native evidence path differs' and both bound gates with 'Retired-
 * source native evidence changed or exceeds its bound'; the fs and path
 * dependencies reuse the module single owners (byte-identical to the legacy
 * bin module imports) and the stat-guard shape follows the migrated
 * patch-bytes reader readRetiredSourcePatchBytes (B-E20n). The reference-
 * shape guard stays in the assembly, which also still drags the issued-
 * packet binding check and the issue builder, so it does not reduce to pure
 * delegation (B-E20o residual inventory).
 *
 * Schema decision: schemas/ carries no retired-source evidence-file shape
 * schema, so the guards stay code-only per the B-E9/B-E4g/B-E11/B-E12/
 * B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** Legacy bin inline evidence-file identity guards and read, extracted verbatim in anti-slop campaign B-E20o: the reference path resolution, the escape/realpath/isFile/symlink/nlink pre-read guards, the pre-read size bound, the evidence-byte read and the post-read re-stat dev/ino/size comparison, in legacy stat-call order; returns the verified evidence bytes. */
function readRetiredSourceNativeEvidenceBytes(root: string, reference: string): Buffer {
  const file = path.resolve(root, reference),
    relative = path.relative(root, file),
    before = lstatSync(file);

  if (
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    realpathSync(file) !== file ||
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1
  )
    throw Error('Retired-source native evidence path differs');

  if (before.size > 5 * 1024 * 1024) throw Error('Retired-source native evidence changed or exceeds its bound');

  const bytes = readFileSync(file),
    after = lstatSync(file);

  if (
    bytes.length > 5 * 1024 * 1024 ||
    !after.isFile() ||
    after.isSymbolicLink() ||
    after.nlink !== 1 ||
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size
  )
    throw Error('Retired-source native evidence changed or exceeds its bound');

  return bytes;
}

/**
 * Legacy bin inline retired-source request-path guards, extracted from the
 * captureRetiredSource assembly in anti-slop campaign B-E20q (the B-E20o
 * residual inventory): the request path escape/absolute/realpath identity
 * guard, the pre-read stat size bound and the post-read byte bound, in
 * legacy check order. The helper keeps its byte-exact accept/reject
 * behavior: the path gate rejects with 'Retired-source request path
 * differs' and both bound gates with 'Retired-source request exceeds
 * bound'; the fs and path dependencies reuse the module single owners
 * (byte-identical to the legacy bin module imports) and the guard shape
 * follows the migrated evidence-file reader readRetiredSourceNativeEvidenceBytes
 * (B-E20o). No existing exported predicate matches the three-condition
 * path-identity gate exactly - the closest migrated gate adds the isFile/
 * symlink/nlink conditions and a different message - so the gate stays
 * inline here, byte-exact. The capture assembly itself does not reduce to
 * pure delegation: it still drags the argv-shape guard, requireOption, the
 * runtime config and workspace derivations, the envelope and binding
 * guards, the observation parse, the native-turn read, the terminal-
 * evidence and tool-record assembly, the verifyCurrent closure and the
 * database wiring, so only the request-path guard cluster migrates (the
 * B-E20q residual inventory).
 *
 * Schema decision: schemas/ carries no retired-source request shape schema,
 * so the guards stay code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/
 * B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** Legacy bin inline retired-source request-path guards and read, extracted verbatim in anti-slop campaign B-E20q: the path relative computation, the escape/absolute/realpath identity guard, the pre-read stat size bound, the request-byte read and the post-read byte bound, in legacy stat-call order; returns the verified request bytes. */
export function readRetiredSourceRequestBytes(root: string, requestPath: string): Buffer {
  const relative = path.relative(root, requestPath);

  if (relative.startsWith('..') || path.isAbsolute(relative) || realpathSync(requestPath) !== requestPath)
    throw Error('Retired-source request path differs');
  const requestStat = lstatSync(requestPath);

  if (requestStat.isFile() && requestStat.size > 1048576) throw Error('Retired-source request exceeds bound');
  const requestBytes = readFileSync(requestPath);

  if (requestBytes.length > 1048576) throw Error('Retired-source request exceeds bound');

  return requestBytes;
}

/**
 * Legacy bin inline retired-source candidate snapshot guards, extracted
 * verbatim from the captureRetiredSource verifyCurrent closure in
 * anti-slop campaign B-E20r (the B-E20q residual inventory): the candidate
 * entry path escape/absolute/realpath identity guard, the candidate-byte
 * read through the caller's safe repository access and the size/digest
 * bound gates, in legacy check order. The helper keeps its byte-exact
 * accept/reject behavior: the path gate rejects with 'Retired-source
 * candidate path differs' and the bound gate with 'Retired-source
 * candidate changed after attribution'; the fs and path dependencies reuse
 * the module single owners (byte-identical to the legacy bin module
 * imports), the evidence digest reuses the module retiredSourceDigest
 * single owner (byte-identical to the legacy bin digest) and the
 * candidate-byte read delegates to the caller-provided access with the
 * legacy 'retired-source candidate' label. The guard shape follows the
 * migrated evidence-file reader readRetiredSourceNativeEvidenceBytes
 * (B-E20o) and request-path guards readRetiredSourceRequestBytes (B-E20q).
 * The verifyCurrent closure assembly stays in bin/run.ts: it still drags
 * the request/config re-check, the native-turn re-read and the
 * artifact/effects comparison, so it does not reduce to pure delegation
 * (the B-E20r residual inventory).
 *
 * Schema decision: schemas/ carries no retired-source candidate-entry
 * shape schema, so the guards stay code-only per the B-E9/B-E4g/B-E11/
 * B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** Legacy bin inline retired-source candidate guards verbatim: the entry path resolution, the escape/absolute/realpath identity guard, the candidate-byte read through the caller's access and the size/digest bound gates, in legacy check order. */
export function verifyRetiredSourceCandidateEntries(
  root: string,
  entries: RetiredSourceCaptureRequest['candidateSnapshot']['entries'],
  access: SafeRepositoryAccess,
): void {
  for (const entry of entries) {
    const absolute = path.resolve(root, entry.path),
      relative = path.relative(root, absolute);

    if (relative.startsWith('..') || path.isAbsolute(relative) || realpathSync(absolute) !== absolute)
      throw Error('Retired-source candidate path differs');
    const bytes = access.readBytes(entry.path, 'retired-source candidate');

    if (bytes.length !== entry.size || retiredSourceDigest(bytes) !== entry.sha256)
      throw Error('Retired-source candidate changed after attribution');
  }
}

/**
 * Legacy bin inline verifyCurrent gate, extracted from the
 * captureRetiredSource assembly in anti-slop campaign B-E20s (the B-E20r
 * residual inventory): the request/config byte re-check, the native-turn
 * re-read through the caller-provided reader with the expected record and
 * the artifact_sha256/source_effects comparison, in legacy check order.
 * The helper keeps its byte-exact accept/reject behavior: the first gate
 * rejects with 'Retired-source request or configuration changed' and the
 * comparison with 'Retired-source native turn evidence changed'; the fs
 * dependency reuses the module readFileSync single owner (byte-identical
 * to the legacy bin module import), the config re-check reuses the
 * runtime-config single owners loadRuntimeConfig/runtimeConfigDigest
 * (byte-identical to the legacy bin dynamic import) with the legacy
 * short-circuit order, the effects comparison reuses the node:util
 * isDeepStrictEqual single owner and the native-turn read delegates to
 * the caller-provided readRetiredSourceNativeTurn reader, which stays the
 * bin single owner (the boundary does not duplicate it) and consumes the
 * module RetiredSourceExpected record the caller assembles. The
 * candidate-entry verification stays in bin after this gate
 * (verifyRetiredSourceCandidateEntries, B-E20r), so the verifyCurrent
 * closure assembly itself does not reduce to pure delegation (the B-E20s
 * residual inventory).
 *
 * Schema decision: schemas/ carries no retired-source verify-current
 * shape schema, so the gate stays code-only per the B-E9/B-E4g/B-E11/
 * B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is
 * authored.
 */

/** The native-turn read shape the verify-current comparison consumes: the artifact digest and the native read result. */
export type RetiredSourceNativeTurnRecheck = {
  readonly artifact_sha256: string;
  readonly nativeReadResult: RetiredSourceNativeReadResult;
};

/** Legacy bin inline verifyCurrent gate verbatim: the request/config byte re-check, the native-turn re-read through the injected reader and the artifact_sha256/source_effects comparison, in legacy check order. */
export function verifyRetiredSourceCurrent(
  requestPath: string,
  requestBytes: Buffer,
  root: string,
  config: AgentRuntimeConfig,
  nativeTurnEvidenceRef: string,
  expected: RetiredSourceExpected,
  original: RetiredSourceNativeTurnRecheck,
  readRetiredSourceNativeTurn: (
    root: string,
    reference: string,
    expected: RetiredSourceExpected,
  ) => RetiredSourceNativeTurnRecheck,
): void {
  if (
    !readFileSync(requestPath).equals(requestBytes) ||
    runtimeConfigDigest(loadRuntimeConfig(root)) !== runtimeConfigDigest(config)
  )
    throw Error('Retired-source request or configuration changed');

  const reread = readRetiredSourceNativeTurn(root, nativeTurnEvidenceRef, expected);

  if (
    reread.artifact_sha256 !== original.artifact_sha256 ||
    !isDeepStrictEqual(reread.nativeReadResult.source_effects, original.nativeReadResult.source_effects)
  )
    throw Error('Retired-source native turn evidence changed');
}

/**
 * Legacy bin inline retired-source capture argv-shape guard, extracted verbatim
 * from the captureRetiredSource assembly in anti-slop campaign B-E20z (the
 * B-E20t residual inventory): the exact six-argument shape gate with fixed
 * flag positions, rejecting with 'Retired-source capture requires exact root,
 * current owner handle and request' exactly as legacy did. The requireOption
 * value cluster stays in bin per the assignment branch: requireOption is the
 * bin-local generic launcher helper with other consumers, so the helper and
 * the capture-local extraction keep their bin ownership and this shape gate
 * is the only separable capture-local argv symbol. The runtime-config and
 * workspace derivations, the request parse, the native-turn read and the
 * database wiring stay in bin as well. The bin consumer calls this guard at
 * the legacy position, first in the capture assembly before any extraction
 * and before every tier parse (B-E7 intact). The guard shape follows the
 * migrated binding guards assertRetiredSourceRequestBinding (B-E20t) and the
 * request-path guards readRetiredSourceRequestBytes (B-E20q).
 *
 * Schema decision: schemas/ carries no argv shape schema, so the guard stays
 * code-only per the campaign precedent and no mirror schema is authored.
 */

/** Legacy bin inline retired-source capture argv-shape guard verbatim: exact length and flag positions, rejecting with the legacy shape message. */
export function assertRetiredSourceCaptureArgs(args: readonly string[]): void {
  if (
    args.length !== 6 ||
    args[0] !== '--project-root' ||
    args[2] !== '--native-session-handle' ||
    args[4] !== '--request'
  )
    throw Error('Retired-source capture requires exact root, current owner handle and request');
}

/**
 * Legacy bin inline retired-source runtime config and workspace
 * derivations, extracted from the captureRetiredSource assembly in
 * anti-slop campaign B-E20aa (the B-E20z residual inventory): the
 * runtime config load from the canonical root and the workspace id
 * derivation from the loaded config repository identity and the root,
 * in legacy evaluation order. The helper keeps its byte-exact
 * behavior: the config load reuses the module loadRuntimeConfig single
 * owner (byte-identical to the legacy bin dynamic import, B-E20s) and
 * the workspace derivation reuses the workspace-identity
 * deriveWorkspaceId single owner (byte-identical to the legacy bin
 * dynamic import; that owner serves every other consumer and is not
 * deleted), so a config failure still precedes any workspace failure.
 * The requireOption value cluster and the requestPath resolution stay
 * in bin/run.ts per the B-E20z requireOption branch, and the request
 * parse, the native-turn read and the database wiring stay in bin as
 * well (the B-E20aa residual inventory). The bin consumer destructures
 * the pair at the legacy chain position, after the argv guard and the
 * root/operator-handle extraction and before the request-path
 * resolution (B-E7 intact).
 *
 * Schema decision: schemas/ carries no config or workspace derivation
 * shape schema, so the derivation stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored.
 */

/** The legacy bin runtime-config and workspace derivations the capture assembly consumes: the loaded config and the derived workspace id. */
export type RetiredSourceConfigWorkspace = {
  readonly config: AgentRuntimeConfig;
  readonly workspaceId: string;
};

/** Legacy bin inline retired-source config/workspace derivations verbatim: the runtime config load from the root, then the workspace id derivation from the config repository identity and the root, in legacy order. */
export function deriveRetiredSourceConfigWorkspace(root: string): RetiredSourceConfigWorkspace {
  const config = loadRuntimeConfig(root);
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);

  return { config, workspaceId };
}

/**
 * Legacy bin inline retired-source binding guards, extracted verbatim from
 * the captureRetiredSource assembly in anti-slop campaign B-E20t (the B-E20q
 * residual inventory): the capture-request envelope-shape gate plus the
 * workspace/owner equivalence gate, and the observation host-attempt
 * equivalence gate, in legacy check order. The helpers keep their byte-exact
 * accept/reject behavior: the request binding rejects with 'Retired-source
 * request workspace or owner binding differs' from both gates, as legacy
 * did, and the observation binding with 'Retired-source observation owner
 * binding differs'. The shape gate reuses the module single owner
 * isRetiredSourceCaptureEnvelope and the bin closure-captured values (the
 * workspace id, the operator handle and the raw host-attempt id) are
 * explicit parameters. The request-binding helper keeps the void return of
 * the precedent boundary assert assertInterruptedSourceRetirementInput; the
 * bin consumer narrows through a local JSDoc assertion wrapper following
 * that precedent. The observation parse itself stays in bin per the
 * assignment (out of this cluster): the bin consumer parses at the legacy
 * position and passes the parsed observation here. The capture assembly
 * otherwise stays in bin: it still drags the argv-shape guard, requireOption,
 * the runtime config and workspace derivations, the observation parse, the
 * native-turn read, the terminal-evidence and tool-record assembly, the
 * verifyCurrent closure and the database wiring (the B-E20t residual
 * inventory). The guard shape follows the migrated request-path guards
 * readRetiredSourceRequestBytes (B-E20q) and candidate guards
 * verifyRetiredSourceCandidateEntries (B-E20r).
 *
 * Schema decision: schemas/ carries no retired-source request binding shape
 * schema, so the guards stay code-only per the B-E9/B-E4g/B-E11/B-E12/
 * B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** Legacy bin inline retired-source request binding guards verbatim: the envelope-shape gate, then the workspace/owner equivalence gate; both reject with the legacy binding message. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the value arrives unvalidated from caller data; the predicate gate validates before the equivalence reads.
export function assertRetiredSourceRequestBinding(value: unknown, workspaceId: string, operatorHandle: string): void {
  if (!isRetiredSourceCaptureEnvelope(value)) throw Error('Retired-source request workspace or owner binding differs');

  if (value.workspace_id !== workspaceId || value.operatorHandle !== operatorHandle)
    throw Error('Retired-source request workspace or owner binding differs');
}

/** Legacy bin inline retired-source observation owner binding guard verbatim: the parsed observation host-attempt value and the raw host-attempt id are explicit parameters; rejects with the legacy observation binding message. */
export function assertRetiredSourceObservationBinding(
  observedHostAttemptId: string | undefined,
  hostAttemptId: string,
): void {
  if (observedHostAttemptId !== hostAttemptId) throw Error('Retired-source observation owner binding differs');
}

/**
 * Legacy bin inline retired-source request parse cluster verbatim, extracted
 * from the captureRetiredSource assembly in anti-slop campaign B-E20ac (the
 * B-E20aa residual inventory): the request-byte JSON parse, the shape gate,
 * the request binding guard, then the envelope rest-destructure, in legacy
 * order and byte-exact. The JSON parse failures propagate uncaught as legacy
 * did. The shape gate reuses the module single owner
 * isRetiredSourceCaptureEnvelope and the equivalence check reuses
 * assertRetiredSourceRequestBinding, keeping the binding guard before any
 * tier parse of the envelope (the B-E7 backstop position): the bin consumer
 * parses the observation only after this helper returns. The returned pieces
 * carry the destructure results the bin capture assembly consumes: the
 * native turn evidence reference, the raw observation for the bin tier parse
 * and the rest-destructured operation record; the bin consumer reads the raw
 * host-attempt id from the returned observation after the tier parse,
 * exactly as legacy read it from the envelope after the destructure. The bin
 * import alias for the request binding guard and the local JSDoc assertion
 * wrapper contract were removed with the last bin consumer of the parse
 * cluster (the rg-zero contract deletion).
 *
 * Residual inventory (stays in bin): the observation parse
 * parseSessionBridgeObservation, the host-attempt read, the observation owner
 * binding assert, the native-turn read, the terminal-evidence and operation
 * assembly, the verifyCurrent closure and the database wiring (the B-E20t
 * residual inventory).
 *
 * Schema decision: schemas/ carries no retired-source request parse shape
 * schema, so the helper stays code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/
 * B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** Legacy bin inline retired-source request parse verbatim: the request-byte JSON parse, the shape gate, the request binding guard, then the envelope rest-destructure, in legacy order; the binding guard stays before the bin consumer's observation tier parse. The return type is inferred so the rest-destructured operation carries the exact legacy-computed type across the boundary. */
export function parseRetiredSourceCaptureRequest(requestBytes: Buffer, workspaceId: string, operatorHandle: string) {
  const parsedInput: unknown = JSON.parse(requestBytes.toString('utf8'));

  if (!isRetiredSourceCaptureEnvelope(parsedInput))
    throw Error('Retired-source request workspace or owner binding differs');
  assertRetiredSourceRequestBinding(parsedInput, workspaceId, operatorHandle);
  const input = parsedInput;

  const { workspace_id: _workspace, nativeTurnEvidenceRef, observation: rawObservation, ...operation } = input;

  return { nativeTurnEvidenceRef, rawObservation, operation };
}

/** The legacy bin readRetiredSourceNativeTurn result fields the terminal-evidence/tool-record assembly consumes verbatim: the native read result (for the thread status and the source effects), the bound issue record and the observed commands. */
export type RetiredSourceCaptureAssemblySource = {
  readonly nativeReadResult: RetiredSourceNativeReadResult;
  readonly issue: RetiredSourceNativeReadResult['issue'];
  readonly observed_commands: RetiredSourceCaptureTerminalEvidence['observed_commands'];
};

/**
 * Legacy bin inline retired-source capture terminal-evidence and tool-record
 * assembly verbatim, extracted from the captureRetiredSource assembly in
 * anti-slop campaign B-E20v (the B-E20t residual inventory): the
 * terminal-evidence object construction (the original terminal evidence spread
 * with the native-read thread status, the interrupted turn status, the null
 * final message, the bound issue ids and the observed commands), the
 * source-file-change projection of the native source effects, the grouped
 * original tool records and the terminal-evidence-with-records combination, in
 * legacy order and byte-exact. The bin consumer captureRetiredSource passes
 * the original terminal evidence (operation.terminalEvidence) and the native
 * read result; the assembly returns the terminal evidence carrying its
 * original tool records.
 *
 * Residual inventory (stays in bin): the operation-level assembly
 * (operationWithEvidence) is not part of this cluster - it drags the
 * rest-destructured operation record, whose type the boundary
 * Record<string, unknown> base does not let it narrow cleanly, together with
 * the observation parse, the native-turn read, the verifyCurrent closure and
 * the database wiring. The verifyCurrent source-thread/source-turn reads move
 * to the bin consumer's operation.terminalEvidence, the same unoverridden
 * values the assembled evidence carried, preserving byte-exact behavior.
 *
 * Schema decision: schemas/ carries no retired-source terminal-evidence or
 * tool-record shape schema, so the assembly stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */
export function assembleRetiredSourceCaptureTerminalEvidence(
  originalTerminalEvidence: RetiredSourceCaptureTerminalEvidence,
  readResult: RetiredSourceCaptureAssemblySource,
): RetiredSourceCaptureTerminalEvidence {
  const interruptedTurnStatus = 'interrupted';
  /** @type {'completed'} */
  const completedCommandStatus = 'completed' as const;

  const terminalEvidence: RetiredSourceCaptureTerminalEvidence = {
    ...originalTerminalEvidence,
    source_thread_status: readResult.nativeReadResult.thread_status,
    source_turn_status: interruptedTurnStatus,
    final_message_id: null,
    action_id: readResult.issue.action_id,
    issue_id: readResult.issue.issue_id,
    host_attempt_id: readResult.issue.host_attempt_id,
    observed_commands: readResult.observed_commands,
  };

  const sourceFileChanges = readResult.nativeReadResult.source_effects.map((event) => ({
    call_ref: event.event_ref,
    path: event.path,
  }));

  const originalToolRecords = [...new Set(sourceFileChanges.map((entry) => entry.call_ref))].map((callRef) => ({
    call_ref: callRef,
    actor_id: terminalEvidence.original_actor_id,
    action_id: readResult.issue.action_id,
    issue_id: readResult.issue.issue_id,
    host_attempt_id: readResult.issue.host_attempt_id,
    status: completedCommandStatus,
    changed_paths: [
      ...new Set(sourceFileChanges.filter((entry) => entry.call_ref === callRef).map((entry) => entry.path)),
    ],
  }));

  const terminalEvidenceWithRecords = { ...terminalEvidence, original_tool_records: originalToolRecords };

  return terminalEvidenceWithRecords;
}

/**
 * Legacy bin readRetiredSourceNativeTurn result assembly and artifact digest
 * wiring, extracted verbatim from the bin assembly in anti-slop campaign
 * B-E20w (the B-E20v residual inventory): the native-read result record
 * construction (the RetiredSourceNativeTurnEvidence/v1 schema record carrying
 * the artifact reference and digest, the bound thread and turn identities,
 * the bound issue record, the command and file-change reference projections
 * and the source effects), then the result assembly returned to the capture
 * consumer (the artifact digest, the native read result, the observed
 * commands, the file changes, the retained patches and the bound issue
 * record), in legacy order and byte-exact. The assembly keeps its
 * byte-exact behavior: the artifact digest reuses the module
 * retiredSourceDigest single owner (byte-identical to the legacy bin digest,
 * which keeps its other consumers in bin/run.ts and is not deleted), and
 * every other field copies the caller-validated parts verbatim. The
 * reference-shape guard, the evidence-byte read, the JSON parse and isRecord
 * gates, the collect closure glue, the payload parse, the command map, the
 * wave resolve and issue bind calls, the file-change map and the effects
 * call stay in bin/run.ts, so the bin consumer does not reduce to pure
 * delegation (the B-E20w residual inventory).
 *
 * Schema decision: no schema file carries the RetiredSourceNativeTurnEvidence
 * /v1 label (the assembly stamps the label of the host-state record type), so
 * the assembly stays code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/
 * B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** The legacy bin readRetiredSourceNativeTurn result record verbatim: the assembled native read result plus the capture-consumer projections of the observed commands, the file changes, the retained patches and the bound issue record. */
export type RetiredSourceNativeTurnReadAssembly = {
  readonly artifact_sha256: string;
  readonly nativeReadResult: RetiredSourceNativeReadResult;
  readonly observed_commands: RetiredSourceCaptureTerminalEvidence['observed_commands'];
  readonly file_changes: readonly { readonly ref: string; readonly paths: string[] }[];
  readonly retained_patches: readonly { readonly path: string; readonly sha256: string }[];
  readonly issue: RetiredSourceNativeReadResult['issue'];
};

/** Legacy bin readRetiredSourceNativeTurn result assembly verbatim: the native-read result record construction with the retiredSourceDigest artifact wiring, then the capture result assembly, in legacy order. */
export function assembleRetiredSourceNativeTurnResult(
  reference: string,
  bytes: Buffer,
  threadId: string,
  threadStatus: string,
  turnId: string,
  turnStatus: 'interrupted',
  issue: RetiredSourceNativeReadResult['issue'],
  commands: RetiredSourceCaptureTerminalEvidence['observed_commands'],
  fileChanges: { ref: string; paths: string[] }[],
  sourceEffects: {
    effects: readonly RetiredSourceCaptureChange[];
    retained: readonly { path: string; sha256: string }[];
  },
): RetiredSourceNativeTurnReadAssembly {
  const nativeReadResult: RetiredSourceNativeReadResult = {
    schema: 'RetiredSourceNativeTurnEvidence/v1',
    artifact_ref: reference,
    artifact_sha256: retiredSourceDigest(bytes),
    thread_id: threadId,
    thread_status: threadStatus,
    turn_id: turnId,
    turn_status: turnStatus,
    issue,
    command_refs: commands.map((entry) => entry.ref),
    file_change_refs: fileChanges.map((entry) => entry.ref),
    source_effects: sourceEffects.effects,
  };

  return {
    artifact_sha256: nativeReadResult.artifact_sha256,
    nativeReadResult,
    observed_commands: commands,
    file_changes: fileChanges,
    retained_patches: sourceEffects.retained,
    issue,
  };
}

/**
 * Legacy bin inline evidence-intake cluster, extracted verbatim from the
 * readRetiredSourceNativeTurn assembly in anti-slop campaign B-E20x (the
 * B-E20w residual inventory): the reference-shape guard, the evidence-byte
 * read call through the B-E20o readRetiredSourceNativeEvidenceBytes reader,
 * the JSON.parse and isRecord gates, the payload parse through the B-E20e
 * parseRetiredSourceNativeTurnPayload parser, the issued and wave
 * accumulators with the collect closure glue through the B-E20g
 * collectRetiredSourceThreadOutput collector, and the commandIds set with
 * the command map through the B-E20g readRetiredSourceCommand reader, in
 * legacy order. The cluster keeps its byte-exact accept/reject behavior:
 * the shape guard rejects with 'Retired-source native evidence must
 * reference a retained .tmp read' and the record gate with 'Retired-source
 * native evidence must be an object'. Every external dependency reuses the
 * module single owners (the evidence-byte reader, the isRecord binding, the
 * payload parser, the thread-output collector and the command reader are
 * byte-identical to the legacy bin dynamic-import bindings); no new symbol
 * enters the module. The wave resolve call, the issue bind call, the
 * file-change map, the effects call and the result assembly stay in
 * bin/run.ts, so the bin consumer does not reduce to pure delegation (the
 * B-E20x residual inventory).
 *
 * Schema decision: schemas/ carries no retired-source evidence-intake shape
 * schema, so the cluster stays code-only per the B-E9/B-E4g/B-E11/B-E12/
 * B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** The legacy bin readRetiredSourceNativeTurn evidence-intake result verbatim: the validated artifact reference and the evidence bytes, the bound thread and turn identities with their statuses, the gated payload items, the read command inventory and the issued and wave accumulators fed by the command outputs. */
export type RetiredSourceNativeTurnIntake = {
  readonly reference: string;
  readonly bytes: Buffer;
  readonly threadId: string;
  readonly threadStatus: string;
  readonly turnId: string;
  readonly turnStatus: 'interrupted';
  readonly items: RetiredSourceItem[];
  readonly commands: RetiredSourceCaptureTerminalEvidence['observed_commands'][number][];
  readonly issued: unknown[];
  readonly waves: unknown[];
};

/** Legacy bin readRetiredSourceNativeTurn evidence-intake cluster verbatim: the reference-shape guard, the evidence-byte read, the JSON.parse and isRecord gates, the payload parse, the issued and wave accumulators with the collect closure glue and the command map, in legacy order. */
export function readRetiredSourceNativeTurnIntake(
  root: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the reference arrives unvalidated from caller data; the shape guard validates before the evidence-byte read.
  reference: unknown,
  expected: RetiredSourceExpected,
): RetiredSourceNativeTurnIntake {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy reference shape gate for the unparsed evidence reference.
  if (typeof reference !== 'string' || !reference.startsWith('.tmp/') || path.isAbsolute(reference))
    throw Error('Retired-source native evidence must reference a retained .tmp read');

  const bytes = readRetiredSourceNativeEvidenceBytes(root, reference);

  const parsedArtifact: unknown = JSON.parse(bytes.toString('utf8'));

  if (!isRecord(parsedArtifact)) throw Error('Retired-source native evidence must be an object');

  const { threadId, threadStatus, turnId, turnStatus, items } = parseRetiredSourceNativeTurnPayload(
    parsedArtifact,
    expected,
  );

  const issued: unknown[] = [],
    waves: unknown[] = [];

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the command-output value arrives unvalidated from the item walk; the depth bound and the collector gates validate before each branch.
  const collect = (value: unknown, depth: number = 0): void =>
    collectRetiredSourceThreadOutput(value, depth, issued, waves);

  const commandIds: Set<string> = new Set(),
    commands = items
      .filter((item) => item.type === 'commandExecution')
      .map((item) => readRetiredSourceCommand(item, commandIds, collect));

  return { reference, bytes, threadId, threadStatus, turnId, turnStatus, items, commands, issued, waves };
}

/**
 * Legacy bin captureRetiredSource operation-level evidence assembly verbatim,
 * extracted from the operationWithEvidence assembly in anti-slop campaign
 * B-E20y (the B-E20v residual inventory): the rest-destructured capture
 * operation record spread with the parsed session bridge observation, the
 * native turn evidence reference, the native read result, the terminal
 * evidence carrying its original tool records and the source-effect
 * attributions projection, in legacy order and byte-exact. The bin consumer
 * captureRetiredSource passes the rest-destructured operation, the parsed
 * observation, the evidence reference, the native read result and the
 * assembled terminal evidence; the assembly returns the complete capture
 * request record except the verifyCurrent closure, which stays in bin and the
 * consumer spreads in at the store call. The operation-record parameter type
 * and the observation slot type derive from the host-state
 * RetiredSourceCaptureRequest single owner, which resolves the B-E20v concern
 * that the boundary Record<string, unknown> envelope base does not narrow the
 * rest-destructured operation cleanly. The verifyCurrent closure, the
 * database wiring and the argv derivations stay in bin/run.ts (the B-E20y
 * residual inventory).
 *
 * Schema decision: schemas/ carries no retired-source capture operation or
 * evidence shape schema (the RetiredSourceCapture/v1 envelope label is
 * carried by the host-state request contract and no mirror schema exists), so
 * the assembly stays code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/
 * B-E19/B-E20d precedent and no mirror schema is authored.
 */
export function assembleRetiredSourceCaptureOperationWithEvidence(
  operation: Omit<
    RetiredSourceCaptureRequest,
    | 'observation'
    | 'nativeTurnEvidenceRef'
    | 'nativeReadResult'
    | 'terminalEvidence'
    | 'attributions'
    | 'verifyCurrent'
    | 'fault'
  >,
  observation: RetiredSourceCaptureRequest['observation'],
  nativeTurnEvidenceRef: string,
  nativeReadResult: RetiredSourceNativeReadResult,
  terminalEvidence: RetiredSourceCaptureTerminalEvidence,
): Omit<RetiredSourceCaptureRequest, 'verifyCurrent'> {
  return {
    ...operation,
    observation,
    nativeTurnEvidenceRef,
    nativeReadResult,
    terminalEvidence,
    attributions: nativeReadResult.source_effects,
  };
}

/**
 * Legacy bin inline retired-source capture result projection verbatim,
 * extracted from the captureRetiredSource assembly in anti-slop campaign
 * B-E20aj (the B-E20y residual inventory): the CLI output record
 * construction from the host-state capture result - the fixed
 * RetiredSourceCapture/v1 schema label and the
 * captured_original_partial_source_failure status, the request digest, the
 * work and ledger snapshot versions and the three false rights and
 * acceptance flags - in legacy key order and byte-exact. The projection is
 * pure construction: it introduces no message, no guard and no ordering
 * risk, and the property reads keep the legacy left-to-right order. The bin
 * consumer captureRetiredSource passes the store capture result inside its
 * try block; the verifyCurrent closure, the database open/close wiring and
 * the argv derivations stay in bin/run.ts (the B-E20aj residual
 * inventory).
 *
 * Schema decision: schemas/ carries no retired-source capture output record
 * schema (the RetiredSourceCapture/v1 label is stamped by this projection
 * only), so the projection stays code-only per the B-E9/B-E4g/B-E11/
 * B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is
 * authored. The output shape is owned by the named contract below rather
 * than an anonymous return type (the no-known-value-widening rule fix).
 */

/** The legacy bin retired-source capture CLI output record verbatim: the fixed schema label and status, the captured request digest and work/ledger snapshot versions, and the three false rights and acceptance flags the capture command resolves with. */
export type RetiredSourceCaptureOutput = {
  readonly schema: 'RetiredSourceCapture/v1';
  readonly status: 'captured_original_partial_source_failure';
  readonly request_digest: string;
  readonly work_version: StateVersion | null;
  readonly ledger_version: StateVersion | null;
  readonly rights_granted: false;
  readonly canonical_acceptance: false;
  readonly runtime_acceptance: false;
};

export function projectRetiredSourceCaptureResult(result: RetiredSourceCaptureResult): RetiredSourceCaptureOutput {
  return {
    schema: 'RetiredSourceCapture/v1',
    status: 'captured_original_partial_source_failure',
    request_digest: result.request_digest,
    work_version: result.snapshot.workVersion,
    ledger_version: result.snapshot.ledgerVersion,
    rights_granted: false,
    canonical_acceptance: false,
    runtime_acceptance: false,
  };
}

/**
 * Legacy bin inline stopped-source capture result projection verbatim,
 * extracted from the captureStoppedSource assembly in anti-slop campaign
 * B-E20ak (the B-E20y residual inventory): the CLI output record
 * construction from the host-state capture snapshot - the fixed
 * captured_partial_source_released status, the work and ledger snapshot
 * versions and the two false rights and acceptance flags - in legacy key
 * order and byte-exact. The projection is pure construction: it introduces
 * no message, no guard and no ordering risk, and the property reads keep
 * the legacy left-to-right order. The bin consumer captureStoppedSource
 * passes the store capture snapshot inside its try block; the verifyCurrent
 * and verifyAuthorization closures, the inspect/plan assembly, the database
 * open/close wiring and the argv derivations stay in bin/run.ts (the
 * B-E20ak residual inventory).
 *
 * Schema decision: schemas/ carries no stopped-source capture output record
 * schema and this projection stamps no schema label, so the projection stays
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent
 * and no mirror schema is authored. The output shape is owned by the named
 * contract below rather than an anonymous return type (the
 * no-known-value-widening rule fix).
 */

/** The legacy bin stopped-source capture CLI output record verbatim: the fixed captured_partial_source_released status, the captured work and ledger snapshot versions, and the two false rights and acceptance flags the stopped-source capture command resolves with. */
export type StoppedSourceCaptureOutput = {
  readonly status: 'captured_partial_source_released';
  readonly work_version: StateVersion | null;
  readonly ledger_version: StateVersion | null;
  readonly rights_granted: false;
  readonly canonical_acceptance: false;
};

export function projectStoppedSourceCaptureResult(result: HostStateSnapshot): StoppedSourceCaptureOutput {
  return {
    status: 'captured_partial_source_released',
    work_version: result.workVersion,
    ledger_version: result.ledgerVersion,
    rights_granted: false,
    canonical_acceptance: false,
  };
}

/**
 * Legacy bin inline stopped-source capture plan record verbatim, extracted
 * from the captureStoppedSource inspect/plan branch assembly in anti-slop
 * campaign B-E20aq (the B-E20ak residual inventory item 'inspect/plan branch
 * assembly + plan output record'): the frozen plan record construction - the
 * fixed StoppedSourceCapturePlan/v1 schema label, the canonical request
 * digest, the embedded bounded capture request, the two false rights and
 * acceptance flags and the fixture-conditional exact-manifest authorization
 * requirement - in legacy key order and byte-exact. The construction is
 * pure: it introduces no message, no guard and no ordering risk, and the
 * request digest keeps the legacy canonical digest of the workspace-id-
 * stripped request. The bin consumer captureStoppedSource passes the
 * workspace-id-stripped frozen request and the negated fixture flag after
 * the migrated requireStoppedSourceCapturePlanCas gate call inside its
 * inspect/plan branch - the CAS guard itself migrated verbatim to that
 * gate beside the B-E20at gates in anti-slop campaign B-E20av, the
 * verifyCurrent closure migrated verbatim to the verifyStoppedSourceCaptureCurrent
 * gate beside those gates in anti-slop campaign B-E20ax, and the
 * exclusive-create plan write migrated verbatim to the
 * writeStoppedSourceCapturePlan helper beside these helpers in anti-slop
 * campaign B-E20ay - and the database open/close wiring, the
 * verifyAuthorization closure and the argv derivations stay in bin/run.ts
 * (the B-E20aq residual inventory, narrowed by B-E20av, B-E20ax and B-E20ay).
 *
 * Schema decision: schemas/ carries no stopped-source capture plan record
 * schema, so the record stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored. The request payload type is generic so the caller's
 * exact bounded-request type is preserved without duplication or widening
 * (the no-known-value-widening rule fix).
 */

/** The legacy bin stopped-source capture plan record verbatim: the fixed StoppedSourceCapturePlan/v1 schema label, the canonical request digest, the embedded bounded capture request, the two false rights and acceptance flags and the fixture-conditional exact-manifest authorization requirement the capture plan resolves with. */
export type StoppedSourceCapturePlanRecord<TRequest> = {
  readonly schema: 'StoppedSourceCapturePlan/v1';
  readonly request_digest: string;
  readonly request: TRequest;
  readonly rights_granted: false;
  readonly canonical_acceptance: false;
  readonly requires_exact_manifest_authorization: boolean;
};

export function buildStoppedSourceCapturePlan<TRequest>(
  operation: TRequest,
  requiresExactManifestAuthorization: boolean,
): StoppedSourceCapturePlanRecord<TRequest> {
  return {
    schema: 'StoppedSourceCapturePlan/v1',
    request_digest: canonicalJsonDigest(operation),
    request: operation,
    rights_granted: false,
    canonical_acceptance: false,
    requires_exact_manifest_authorization: requiresExactManifestAuthorization,
  };
}

/**
 * Legacy bin inline stopped-source capture inspect/plan result projection
 * verbatim, extracted from the captureStoppedSource inspect/plan branch
 * assembly in anti-slop campaign B-E20aq (the B-E20ak residual inventory
 * item 'inspect/plan branch assembly + plan output record'): the CLI output
 * record construction for the inspection and planning results - the planned
 * or inspect_current status selected by the capture mode, the root-relative
 * forward-slash plan reference and the captured request digest - in legacy
 * key order and byte-exact. The projection is pure construction: it
 * introduces no message, no guard and no ordering risk, and the plan
 * reference keeps the legacy root-relative forward-slash normalization. The
 * bin consumer captureStoppedSource passes the mode, project root, plan path
 * and the built plan's request digest after the migrated exclusive-create
 * plan write inside its inspect/plan branch; the CAS guard migrated
 * verbatim to the requireStoppedSourceCapturePlanCas gate beside the
 * B-E20at gates in anti-slop campaign B-E20av, the plan write migrated
 * verbatim to the writeStoppedSourceCapturePlan helper beside these helpers
 * in anti-slop campaign B-E20ay, and the database open/close wiring and the
 * argv derivations stay in bin/run.ts (the B-E20aq residual inventory,
 * narrowed by B-E20av, B-E20ax and B-E20ay).
 *
 * Schema decision: schemas/ carries no capture inspect/plan output record
 * schema and this projection stamps no schema label, so the projection stays
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent
 * and no mirror schema is authored. The output shape is owned by the named
 * contract below rather than an anonymous return type (the
 * no-known-value-widening rule fix).
 */

/** The legacy bin stopped-source capture inspect/plan CLI output record verbatim: the planned or inspect_current status selected by the capture mode, the root-relative forward-slash plan reference and the captured request digest the inspection and planning resolves with. */
export type StoppedSourceCaptureInspectPlanOutput = {
  readonly status: 'planned' | 'inspect_current';
  readonly plan_ref: string;
  readonly request_digest: string;
};

export function projectStoppedSourceCaptureInspectPlanResult(
  mode: string,
  root: string,
  planPath: string,
  requestDigest: string,
): StoppedSourceCaptureInspectPlanOutput {
  return {
    status: mode === 'plan' ? 'planned' : 'inspect_current',
    plan_ref: path.relative(root, planPath).replaceAll(path.sep, '/'),
    request_digest: requestDigest,
  };
}

/**
 * Legacy bin inline stopped-source capture exclusive-create plan write
 * verbatim, extracted from the captureStoppedSource inspect/plan branch
 * assembly in anti-slop campaign B-E20ay (the B-E20aq residual inventory
 * item 'exclusive-create plan write'): the exclusive-create plan file write
 * - the two-space pretty-printed JSON serialization of the built plan record
 * with a trailing newline and the wx exclusive-create flag - byte-exact. The
 * write reuses the module fs single owner (byte-identical to the legacy bin
 * dynamic import of node:fs writeFileSync); the plan path and the built plan
 * record are caller parameters and the write introduces no message, no guard
 * and no ordering risk. The write keeps its legacy position inside the bin
 * consumer captureStoppedSource inspect/plan branch between the migrated
 * plan construction call and the migrated inspect/plan projection call, and
 * the database open/close wiring, the verifyAuthorization closure and the
 * argv derivations stay in bin/run.ts (the B-E20aq residual inventory,
 * narrowed by B-E20av, B-E20ax and B-E20ay).
 *
 * Schema decision: schemas/ carries no stopped-source capture plan write
 * schema and the write stamps no schema label, so the write stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored. The plan record shape is owned by the named
 * B-E20aq contract above rather than an anonymous parameter type (the
 * no-known-value-widening rule fix).
 */

/** The legacy bin stopped-source capture exclusive-create plan file write verbatim: the built plan record written to the capture plan path as two-space pretty-printed JSON with a trailing newline under the wx exclusive-create flag. */
export function writeStoppedSourceCapturePlan<TRequest>(
  planPath: string,
  plan: StoppedSourceCapturePlanRecord<TRequest>,
): void {
  writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
}

/**
 * Legacy bin inline completed-readonly release exclusive-create plan write
 * verbatim, extracted from the releaseCompletedReadonly plan-mode branch
 * assembly in anti-slop campaign B-E20ba (the B-E20ay residual inventory item
 * 'readonly-release exclusive-create plan write'): the exclusive-create plan
 * file write under the wx flag - the caller-serialized plan record written to
 * the readonly-release plan path - byte-exact. The two-space pretty-printed
 * JSON serialization with a trailing newline stays with the caller because
 * the legacy serialization helper controllerJson is a bin-local helper with
 * thirty other bin consumers (the B-E20ba inventory), so the helper takes the
 * serialized bytes as a parameter and introduces no message, no guard and no
 * ordering risk. The write keeps its legacy position inside the bin consumer
 * releaseCompletedReadonly plan-mode branch between the plan construction and
 * the planned-status projection, and the plan path derivation, the database
 * open/close wiring and the argv derivations stay in bin/run.ts (the plan
 * construction migrated verbatim to the buildCompletedReadonlyReleasePlan
 * helper beside this helper in anti-slop campaign B-E20bd).
 *
 * Schema decision: schemas/ carries no completed-readonly release plan write
 * schema and the write stamps no schema label, so the write stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored. The plan record shape is owned by the
 * CompletedReadonlyReleasePlanRecord boundary type above (migrated verbatim
 * in anti-slop campaign B-E20bd) and the bin-local isReadonlyReleasePlan
 * apply-path gate.
 */

/**
 * Legacy bin inline completed-readonly release plan construction verbatim,
 * extracted from the releaseCompletedReadonly plan-mode branch assembly in
 * anti-slop campaign B-E20bd (the B-E20ba residual inventory item 'readonly-
 * release plan literal construction'): the plan record construction - the
 * fixed CompletedReadonlyReleasePlan/v1 schema label, the canonical request
 * digest of the frozen release request, the embedded request and the two
 * false rights and acceptance flags - in legacy key order and byte-exact.
 * The construction is pure: it introduces no message, no guard and no
 * ordering risk, and the request digest keeps the legacy canonical digest of
 * the frozen request (the same module canonicalJsonDigest single owner the
 * legacy bin public-ingress digest re-export resolves to). The bin consumer
 * releaseCompletedReadonly passes the frozen request after the migrated
 * work/ledger CAS gate inside its plan-mode branch and feeds the built
 * record to the caller-side controllerJson serialization and the migrated
 * writeCompletedReadonlyReleasePlan helper beside this helper; the
 * serialization stays caller-side because controllerJson is a bin-local
 * helper with thirty other bin consumers (the B-E20ba inventory), and the
 * plan path derivation, the database open/close wiring and the argv
 * derivations stay in bin/run.ts (the B-E20ba residual inventory, narrowed
 * by B-E20bd).
 *
 * Schema decision: schemas/ carries no completed-readonly release plan
 * record schema, so the record stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored. The request payload type is generic so the caller's
 * exact bounded-request type is preserved without duplication or widening
 * (the no-known-value-widening rule fix).
 */

/** The legacy bin completed-readonly release plan record verbatim: the fixed CompletedReadonlyReleasePlan/v1 schema label, the canonical request digest, the embedded frozen release request, the two false rights and acceptance flags the readonly-release plan resolves with. */
export type CompletedReadonlyReleasePlanRecord<TRequest> = {
  readonly schema: 'CompletedReadonlyReleasePlan/v1';
  readonly request_digest: string;
  readonly request: TRequest;
  readonly rights_granted: false;
  readonly canonical_acceptance: false;
};

export function buildCompletedReadonlyReleasePlan<TRequest>(
  request: TRequest,
): CompletedReadonlyReleasePlanRecord<TRequest> {
  return {
    schema: 'CompletedReadonlyReleasePlan/v1',
    request_digest: canonicalJsonDigest(request),
    request,
    rights_granted: false,
    canonical_acceptance: false,
  };
}

/**
 * Legacy bin readonlyReleaseThreadId derivation verbatim, extracted from the
 * readonly-release original-owner binding checks in releaseCompletedReadonly
 * in anti-slop campaign B-E20bf (the B-E20bd residual inventory): the thread
 * id binding derivation - the isRecord gate then the string-kind check on the
 * record's thread_id field, in legacy order. The derivation is pure: it
 * introduces no message, no guard and no ordering risk, and the returned
 * thread id feeds the two bin consumers' identity comparisons against the
 * frozen request's identity.thread_id unchanged. The work binding reads, the
 * intake handle comparison and the argv derivations stay in bin/run.ts (the
 * B-E20bd residual inventory).
 *
 * Schema decision: schemas/ carries no readonly-release binding schema and
 * the derivation stamps no schema label, so the derivation stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored.
 */

/** Legacy bin readonlyReleaseThreadId derivation verbatim: the isRecord gate then the string-kind check on the thread_id field of the work binding record. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the binding record arrives unvalidated from caller data; the isRecord gate validates before the thread_id field read.
export function readonlyReleaseThreadId(value: unknown): string | undefined {
  const threadId: unknown = isRecord(value) ? value.thread_id : undefined;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the typeof check is part of the legacy shape gate for the unparsed binding record.
  return typeof threadId === 'string' ? threadId : undefined;
}

/**
 * Legacy bin readonly-release original-owner comparison verbatim, extracted
 * from the readonly-release original-owner binding checks in
 * releaseCompletedReadonly in anti-slop campaign B-E20bi (the B-E20bf
 * residual 'intake-handle comparison' item): the comparison of the derived
 * work-binding thread id against the frozen request's identity.thread_id -
 * drift exists when the derived id differs from the requested id and the
 * requested id is defined, in legacy evaluation order. The comparison is
 * pure validation: it introduces no message, no throw and no ordering risk,
 * and both bin consumers keep their 'Readonly release original owner
 * differs' throws beside the migrated call. The readonlyReleaseThreadId
 * derivation call on the work binding, the intake native-session-handle
 * comparison and the argv derivations stay in bin/run.ts (the B-E20bi
 * scope).
 *
 * Schema decision: schemas/ carries no readonly-release binding schema and
 * the comparison stamps no schema label, so the comparison stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored.
 */

/** Legacy bin readonly-release original-owner comparison verbatim: the derived-thread-id-vs-requested-thread-id drift check behind the two 'Readonly release original owner differs' throws. */
export function readonlyReleaseOriginalOwnerDiffers(
  ownerThreadId: string | undefined,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the requested thread id arrives from the parsed frozen request identity typed unknown (CompletedReadonlyReleaseIdentity.thread_id?: unknown); the comparison is the boundary validation itself.
  requestedThreadId: unknown,
): boolean {
  return ownerThreadId !== requestedThreadId && requestedThreadId !== undefined;
}

/**
 * Legacy bin historical-release original-owner comparison verbatim, extracted
 * from the historical-release owner check in releaseHistoricalOwner in
 * anti-slop campaign B-E20bj (the B-E20bi inventory sibling): the comparison
 * of the admitted intake's native-session handle against the launcher's
 * expected native-session handle - drift exists when the two handles differ.
 * The comparison is pure validation: it introduces no message, no throw and
 * no ordering risk, and the bin call site keeps its 'Historical release
 * original owner differs' throw beside the migrated call. Both operand
 * derivations - the readAdmittedSessionIntake intake read and the
 * --native-session-handle argv requireOption derivation - stay in bin/run.ts
 * (bin-local) and enter as parameters.
 *
 * Schema decision: schemas/ carries no historical-release binding schema and
 * the comparison stamps no schema label, so the comparison stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored.
 */

/** Legacy bin historical-release original-owner comparison verbatim: the admitted-intake-handle-vs-expected-handle drift check behind the 'Historical release original owner differs' throw. */
export function historicalReleaseOriginalOwnerDiffers(intakeHandle: string, expectedHandle: string): boolean {
  return intakeHandle !== expectedHandle;
}

/** The legacy bin completed-readonly release exclusive-create plan file write verbatim: the caller-serialized plan record written to the readonly-release plan path under the wx exclusive-create flag. */
export function writeCompletedReadonlyReleasePlan(planPath: string, planJson: string): void {
  writeFileSync(planPath, planJson, { flag: 'wx' });
}

/**
 * Legacy bin isReadonlyReleasePlan verbatim, extracted from the completed-
 * readonly release apply-path gate in anti-slop campaign B-E20bc (the
 * B-E20ba residual inventory item 'readonly-release apply-path gate'): the
 * shape guard over the parsed readonly-release plan record - the isRecord
 * gate then the two string-shape fields schema and request_digest, in that
 * order. The predicate is pure validation: it introduces no message, no
 * throw and no ordering risk, and the type-guard predicate signature is
 * preserved exactly so the bin apply-path gate keeps its caller-side
 * narrowing of the parsed plan value (boolean plus caller narrowing per
 * precedent). The throw 'Readonly release frozen context changed' stays at
 * the bin call site, and the plan file read, the JSON parse, the frozen-
 * context comparison chain and the argv derivations stay in bin/run.ts (the
 * B-E20ba residual inventory).
 *
 * Schema decision: schemas/ carries no completed-readonly release plan
 * record schema and the predicate stamps no schema label, so the predicate
 * stays code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d
 * precedent and no mirror schema is authored.
 */

/** Legacy bin isReadonlyReleasePlan verbatim: the isRecord gate then the two string-shape fields of the readonly-release plan record guarding the apply-path frozen-context gate. */
export function isReadonlyReleasePlan(value: unknown): value is { schema: string; request_digest: string } {
  return isRecord(value) && isString(value.schema) && isString(value.request_digest);
}

/**
 * Legacy bin nodeErrorCode predicate verbatim for the migrated durable cutoff
 * cleanup path (anti-slop campaign B-E20bb): the structural error-code
 * discrimination - any non-null object carrying a string `code` property
 * yields that code, anything else yields undefined - byte-exact. The
 * predicate mirrors the legacy bin helper instead of reusing an existing
 * boundary helper: the safe-repository-access errnoCode requires an Error
 * instance and the edictum-boundary hasErrorCode traverses error.cause, so
 * neither preserves the legacy top-level-only object discrimination
 * byte-exact.
 */

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- error classification: cleanup errors arrive as unknown from catch blocks; the discrimination is structural, not parseable input.
function cleanupErrorCode(error: unknown): string | undefined {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- error classification: thrown cleanup values are heterogeneous (fs errors); the code check is structural and no owner schema exists for error objects; the predicate mirrors the legacy bin nodeErrorCode byte-exact.
  return error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/**
 * Legacy bin inline durable cutoff publication write verbatim, extracted from
 * the writeDurable cutoff writer in anti-slop campaign B-E20bb (the B-E20ay
 * residual inventory item 'durable cutoff wx write', the bin/run.ts
 * writeDurable residual): the pending-temporary exclusive-create publication
 * write - the UUID-suffixed pending target opened under the wx
 * exclusive-create flag at mode 0o600, the caller-supplied serialized bytes
 * written to the owned descriptor and fsynced under the
 * withWorkspaceDatabaseClose close-guarded work pair with closeSync as the
 * close owner, the rename publication and the ENOENT-tolerant temporary
 * cleanup whose non-ENOENT cleanup failure aggregates with the original
 * failure - byte-exact. The open flags, the write-then-fsync order inside
 * the guarded work pair, the close-guarded descriptor lifecycle, the rename
 * after close, the cleanup discrimination and the rethrow of the original
 * error keep their legacy shape, and both legacy messages ('Cutoff write and
 * descriptor close failed.' and 'Cutoff publication and temporary cleanup
 * failed.') stay verbatim. The cleanup error-code discrimination mirrors the
 * legacy bin nodeErrorCode predicate byte-exact (the cleanupErrorCode helper
 * above).
 *
 * The caller-serialized bytes are a parameter because the legacy
 * serialization helper controllerJson is a bin-local helper with thirty bin
 * consumers and the post-publication witness read-back (regularFile plus
 * GAP-VIDA-RUN-CUTOFF-001) is bin-owned, so the helper introduces no message
 * beyond the two preserved failure messages, no guard and no ordering risk.
 * The serialization, the witness read-back and the callers (the cutoff
 * witness writer and the durable controller publication consumers) stay in
 * bin/run.ts.
 *
 * Schema decision: the publication stamps no schema label - the caller's
 * record carries its own schema - so the write stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored. The bytes parameter is the caller-owned serialization
 * rather than a boundary type (the no-known-value-widening rule fix).
 */

/** The legacy bin durable cutoff publication write verbatim: the caller-serialized bytes published to the target file through the UUID-suffixed pending temporary under the wx exclusive-create flag at mode 0o600, with the close-guarded descriptor write, the fsync, the rename publication and the ENOENT-tolerant cleanup. */
export function writeDurableFile(file: string, bytes: Uint8Array): void {
  const target = `${file}.pending-${randomUUID()}`;
  const fd = openSync(target, 'wx', 0o600);

  try {
    withWorkspaceDatabaseClose(
      fd,
      () => {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      },
      closeSync,
      'Cutoff write and descriptor close failed.',
    );
    renameSync(target, file);
  } catch (error) {
    try {
      unlinkSync(target);
    } catch (cleanupError) {
      if (cleanupErrorCode(cleanupError) !== 'ENOENT')
        throw new AggregateError([error, cleanupError], 'Cutoff publication and temporary cleanup failed.', {
          cause: cleanupError,
        });
    }

    throw error;
  }
}

/**
 * Legacy bin inline apply/resume frozen capture plan validation verbatim,
 * extracted from the captureStoppedSource apply/resume branch assembly in
 * anti-slop campaign B-E20as (the B-E20aq residual inventory item 'apply/
 * resume frozen-plan validation'): the frozen plan gate - the two string-
 * shape field guard, the fixed StoppedSourceCapturePlan/v1 schema label
 * check and the canonical request digest comparison - which throws 'frozen
 * capture plan differs' on any mismatch. The gate is pure validation: it
 * introduces no message beyond the fixed one and no ordering risk, and the
 * digest comparison takes the caller-computed canonical digest of the
 * workspace-id-stripped frozen request as a parameter (the same
 * canonicalJsonDigest call the legacy gate made inline). The bin consumer
 * captureStoppedSource passes the plan value parsed from the plan file and
 * the canonical request digest after the unchanged verifyAuthorization
 * await inside its apply/resume branch; the plan file read and JSON parse,
 * the verifyCurrent and verifyAuthorization closures, the database
 * open/close wiring and the argv derivations stay in bin/run.ts (the
 * B-E20aq residual inventory).
 *
 * Schema decision: schemas/ carries no stopped-source capture plan record
 * schema and the gate stamps no schema label, so the gate stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored.
 */

/** Legacy bin isStoppedSourceCapturePlan verbatim: the two string-shape fields of the frozen capture plan record. */
function isStoppedSourceCapturePlan(value: unknown): value is { schema: string; request_digest: string } {
  return isRecord(value) && isString(value.schema) && isString(value.request_digest);
}

/** The legacy bin apply/resume frozen capture plan gate verbatim: the shape guard, the fixed schema label check and the canonical request digest comparison throw 'frozen capture plan differs' on any mismatch. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the plan arrives unvalidated from caller data; the guard validates before the field reads.
export function requireStoppedSourceCaptureFrozenPlan(plan: unknown, expectedRequestDigest: string): void {
  if (
    !isStoppedSourceCapturePlan(plan) ||
    plan.schema !== 'StoppedSourceCapturePlan/v1' ||
    plan.request_digest !== expectedRequestDigest
  )
    throw Error('frozen capture plan differs');
}

/** Legacy bin stopped-source candidate review reference verbatim: the six string fields of one candidate review entry the review-reference gate and the frozen receipt gate consume. */
export type StoppedSourceCaptureReviewReference = {
  readonly actor_id: string;
  readonly history_ref: string;
  readonly tool_call_ref: string;
  readonly verdict: string;
  readonly candidate_binding: string;
  readonly receipt_ref: string;
};

/**
 * Legacy bin inline stopped-source capture authorization manifest validation
 * verbatim, extracted from the captureStoppedSource verifyAuthorization closure
 * in anti-slop campaign B-E20at (the B-E20as residual inventory item
 * 'verifyAuthorization closure manifest + review receipts validation'): the
 * exact manifest/owner authorization gate - the fixed
 * StoppedSourceCaptureAuthorization/v1 schema label check, the fixed action
 * label check, the owner thread binding, the canonical request digest
 * comparison, the candidate binding comparison, the source turn binding and
 * the fixed approved_exact_manifest status check - which throws 'Capture exact
 * manifest/owner authorization differs' on any mismatch. The gate is pure
 * validation: it introduces no message beyond the fixed one and no ordering
 * risk. The owner thread handle, the canonical digest of the workspace-id-
 * stripped frozen request (the same canonicalJsonDigest call the legacy gate
 * made inline in the condition chain, passed as a lazy thunk so it is invoked
 * only at the identical conjunct position - an eager argument would surface a
 * digest throw ahead of an earlier conjunct mismatch; verify B-E20at) and the
 * checked terminal record's source turn
 * id are parameters. The bin consumer captureStoppedSource passes the shape-
 * guarded authorization record, the development-controller candidate binding,
 * the owner handle, the request digest and the terminal record source turn id
 * after the unchanged terminal record validation; the terminal record read
 * and validation, the review reference and receipt gates' callers and the
 * database open/close wiring stay in bin/run.ts (the B-E20as residual
 * inventory; the verifyCurrent closure migrated by B-E20ax; the authorization
 * file path containment, size bounds and read migrated by B-E20be into
 * readStoppedSourceCaptureBoundedFile).
 *
 * Schema decision: schemas/ carries no stopped-source capture authorization
 * record schema and the gate stamps no schema label, so the gate stays code-
 * only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and
 * no mirror schema is authored.
 */

/** The legacy bin apply/resume exact manifest/owner authorization gate verbatim: the schema, action, owner thread, request digest, candidate binding, source turn and status checks throw 'Capture exact manifest/owner authorization differs' on any mismatch. */
export function requireStoppedSourceCaptureManifestAuthorization(
  authorization: {
    readonly schema: string;
    readonly action: string;
    readonly owner_thread_id: string;
    readonly request_digest: string;
    readonly candidate_binding: string;
    readonly source_turn_id: string;
    readonly status: string;
  },
  candidateBinding: string,
  ownerThreadId: string,
  requestDigestOf: () => string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- comparison value: the checked terminal record's source turn id is compared as-is without narrowing.
  sourceTurnId: unknown,
): void {
  if (
    authorization.schema !== 'StoppedSourceCaptureAuthorization/v1' ||
    authorization.action !== 'source.capture-failed-and-release' ||
    authorization.owner_thread_id !== ownerThreadId ||
    authorization.request_digest !== requestDigestOf() ||
    authorization.candidate_binding !== candidateBinding ||
    authorization.source_turn_id !== sourceTurnId ||
    authorization.status !== 'approved_exact_manifest'
  )
    throw Error('Capture exact manifest/owner authorization differs');
}

/**
 * Legacy bin inline stopped-source capture review reference validation verbatim,
 * extracted from the captureStoppedSource verifyAuthorization closure in
 * anti-slop campaign B-E20at (the B-E20as residual inventory item 'verifyAuthorization
 * closure manifest + review receipts validation'): the three fresh candidate
 * review reference gate - the review count check, the distinct actor id, history
 * reference and tool call reference set counts and the per-review verdict,
 * candidate binding, native actor exclusion and receipt reference checks -
 * which throws 'Three fresh candidate review references required' on any
 * mismatch. The gate is pure validation: it introduces no message beyond the
 * fixed one and no ordering risk, and the native actor (the operation's
 * terminal evidence native_actor) is a parameter. The bin consumer
 * captureStoppedSource passes the manifest authorization's review array, the
 * development-controller candidate binding and the native actor after the
 * unchanged manifest gate call; the review receipt reads, path containment
 * and size bounds migrated by B-E20be into readStoppedSourceCaptureBoundedFile
 * (the B-E20as residual inventory item taken by B-E20be).
 *
 * Schema decision: schemas/ carries no stopped-source capture review record
 * schema and the gate stamps no schema label, so the gate stays code-only per
 * the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */

/** The legacy bin apply/resume review reference gate verbatim: the count, distinct-reference set and per-review checks throw 'Three fresh candidate review references required' on any mismatch. */
export function requireStoppedSourceCaptureReviewReferences(
  reviews: readonly StoppedSourceCaptureReviewReference[],
  candidateBinding: string,
  nativeActor: string,
): void {
  if (
    reviews.length !== 3 ||
    new Set(reviews.map((r) => r.actor_id)).size !== 3 ||
    new Set(reviews.map((r) => r.history_ref)).size !== 3 ||
    new Set(reviews.map((r) => r.tool_call_ref)).size !== 3 ||
    reviews.some(
      (r) =>
        r.verdict !== 'pass' ||
        r.candidate_binding !== candidateBinding ||
        r.actor_id === nativeActor ||
        !r.receipt_ref,
    )
  )
    throw Error('Three fresh candidate review references required');
}

/**
 * Legacy bin inline stopped-source capture review receipt validation verbatim,
 * extracted from the captureStoppedSource verifyAuthorization closure in
 * anti-slop campaign B-E20at (the B-E20as residual inventory item
 * 'verifyAuthorization closure manifest + review receipts validation'): the
 * frozen review receipt gate - the record shape guard, the fixed
 * StoppedSourceCandidateReview/v1 schema label check and the verdict, candidate
 * binding, actor id, history reference, tool call reference and request digest
 * comparisons - which throws 'Capture frozen review receipt differs' on any
 * mismatch. The gate is pure validation: it introduces no message beyond the
 * fixed one and no ordering risk, and the receipt arrives unvalidated from the
 * caller's parse (the guard validates before the field reads, matching the
 * frozen-plan gate precedent). The bin consumer captureStoppedSource passes
 * the parsed receipt value, the matching manifest review reference, the
 * development-controller candidate binding and the manifest request digest at
 * the unchanged position after the receipt read and parse and before the
 * approved-file push; the receipt path containment, size bounds and read
 * migrated by B-E20be into readStoppedSourceCaptureBoundedFile (the B-E20as
 * residual inventory item taken by B-E20be).
 *
 * Schema decision: schemas/ carries no stopped-source capture review receipt
 * schema and the gate stamps no schema label, so the gate stays code-only per
 * the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */

/** The legacy bin apply/resume frozen review receipt gate verbatim: the shape guard, schema label and receipt field comparisons throw 'Capture frozen review receipt differs' on any mismatch. */
export function requireStoppedSourceCaptureReviewReceipt(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the receipt arrives unvalidated from caller data; the guard validates before the field reads.
  receipt: unknown,
  review: StoppedSourceCaptureReviewReference,
  candidateBinding: string,
  requestDigest: string,
): void {
  if (
    !isRecord(receipt) ||
    receipt.schema !== 'StoppedSourceCandidateReview/v1' ||
    receipt.verdict !== 'pass' ||
    receipt.candidate_binding !== candidateBinding ||
    receipt.actor_id !== review.actor_id ||
    receipt.history_ref !== review.history_ref ||
    receipt.tool_call_ref !== review.tool_call_ref ||
    receipt.request_digest !== requestDigest
  )
    throw Error('Capture frozen review receipt differs');
}

/**
 * Legacy bin inline stopped-source capture bounded file read verbatim,
 * extracted from the captureStoppedSource verifyAuthorization closure in
 * anti-slop campaign B-E20be: the reference path resolution with the
 * escape/absolute/realpath identity containment gate, the pre-read stat size
 * bound, the file-byte read and the post-read byte bound, in legacy check
 * order, followed by the caller-side JSON parse of the read bytes. The
 * helper keeps its byte-exact accept/reject behavior: the containment gate
 * throws the caller-provided path-differs message and both bound gates the
 * caller-provided exceeds-bound message (the legacy authorization call passes
 * 'Capture authorization path differs' and 'Capture authorization exceeds
 * bound' and the legacy review receipt loop passes 'Capture review receipt
 * path differs' and 'Capture review receipt exceeds bound'); the two fixed
 * 65536-byte bounds stay inline at the identical legacy positions; the fs
 * and path dependencies reuse the module single owners (byte-identical to
 * the legacy bin module imports) and the guard shape follows the migrated
 * retired-source request-path guards readRetiredSourceRequestBytes (B-E20q).
 * The verifyAuthorization assembly itself stays in bin/run.ts: it still
 * drags the fixture short-circuit, the authorization and terminal-record
 * shape guards, the development-controller dynamic import and candidate
 * binding, the observation record read, the manifest and review gates' call
 * sequence, the approved-file reset/push and the verifyCurrent re-check, so
 * only the containment/bounds/read/parse core migrates (the B-E20as
 * residual inventory item 'verifyAuthorization closure ... receipt reads,
 * path containment and size bounds', taken by B-E20be). The output shape is
 * owned by the named contract below rather than an anonymous return type
 * (the no-known-value-widening rule fix).
 *
 * Schema decision: schemas/ carries no stopped-source capture bounded-file
 * shape schema, so the guards stay code-only per the B-E9/B-E4g/B-E11/
 * B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** One bounded stopped-source capture file read result verbatim: the resolved file path, the verified bytes and the caller-side JSON parse of those bytes. */
export type StoppedSourceCaptureBoundedFile = {
  readonly file: string;
  readonly bytes: Buffer;
  readonly parsed: unknown;
};

/** Legacy bin inline stopped-source capture bounded file read verbatim: the reference path resolution, the escape/absolute/realpath identity containment gate, the pre-read stat size bound, the file-byte read, the post-read byte bound and the JSON parse, in legacy check order; returns the resolved file path, the verified bytes and the parsed value. */
export function readStoppedSourceCaptureBoundedFile(
  root: string,
  reference: string,
  pathDiffersMessage: string,
  exceedsBoundMessage: string,
): StoppedSourceCaptureBoundedFile {
  const file = path.resolve(root, reference),
    relative = path.relative(root, file);

  if (relative.startsWith('..') || path.isAbsolute(relative) || realpathSync(file) !== file)
    throw Error(pathDiffersMessage);
  const fileStat = lstatSync(file);

  if (fileStat.isFile() && fileStat.size > 65536) throw Error(exceedsBoundMessage);
  const bytes = readFileSync(file);

  if (bytes.length > 65536) throw Error(exceedsBoundMessage);
  /** @type {unknown} */
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));

  return { file, bytes, parsed };
}

/**
 * Legacy bin inline stopped-source capture observation record read verbatim,
 * extracted from the captureStoppedSource verifyAuthorization closure in
 * anti-slop campaign B-E20bg (the B-E20be residual inventory item 'the
 * observation record read' left in bin when the authorization and review
 * receipt containment/bounds/read/parse core migrated into
 * readStoppedSourceCaptureBoundedFile): the observation reference path
 * resolution followed by the caller-side JSON parse of the file read as utf8
 * text, in legacy order. Unlike the bounded-file helper the legacy read
 * carries NO path containment gate and NO size bound, so the helper
 * preserves the unbounded read exactly and adds no bounds, no gate and no
 * message: the fs read throws the legacy Node fs errors unchanged and the
 * JSON parse throws the legacy parse errors unchanged. The authorization
 * read and review receipt reads stay with B-E20be; the fixture
 * short-circuit, the development-controller dynamic import and candidate
 * binding, the manifest and review gates' call sequence, the approved-file
 * reset/push and the verifyCurrent re-check all stay in bin/run.ts (the
 * authorization and terminal-record shape guards migrated into this file
 * in anti-slop campaign B-E20bh). The parsed value is the
 * unknown terminal record the bin consumer feeds to
 * requireStoppedSourceTerminalRecord at the unchanged call site; the fs and
 * path dependencies reuse the module single owners (byte-identical to the
 * legacy bin module imports).
 *
 * Schema decision: schemas/ carries no stopped-source capture observation
 * record schema, so the read stays code-only per the B-E9/B-E4g/B-E11/
 * B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** Legacy bin inline stopped-source capture observation record read verbatim: the observation reference path resolution and the unbounded utf8 file read with caller-side JSON parse, in legacy order; returns the parsed unknown terminal record value. */
// oxlint-disable-next-line anti-slop/no-unknown-returns -- boundary entry: the observation record arrives unvalidated from caller data; the terminal-record shape guard validates the parsed value at the unchanged call site, and callers narrow the returned value at their existing assertions.
export function readStoppedSourceCaptureObservation(root: string, observationRef: string): unknown {
  /** @type {unknown} */
  const parsed: unknown = JSON.parse(readFileSync(path.resolve(root, observationRef), 'utf8'));

  return parsed;
}

/**
 * Legacy bin inline stopped-source capture terminal-record shape guards
 * verbatim, extracted from the bin/run.ts guard cluster in anti-slop
 * campaign B-E20bh (the B-E20ax residual inventory item 'the terminal
 * record validation delegates to the caller-provided
 * requireStoppedSourceTerminalRecord guard, which stays the bin single
 * owner because the verifyAuthorization closure consumes it too'): the
 * observed terminal record shape type, the eight-field shape predicate and
 * the throwing require guard in legacy declaration order, throwing
 * 'actual terminal fixture evidence differs' on any shape mismatch. The
 * guards are pure validation: they introduce no message beyond the fixed
 * one and no ordering risk, and the isRecord/isString gates reuse the
 * module single owners (byte-identical to the legacy bin
 * run-request-fields guards). The B-E20ax verifyCurrent closure and the
 * bin verifyAuthorization closure consume the migrated guard through the
 * boundary import; the plan construction, the database wiring and the argv
 * derivations stay in bin/run.ts.
 *
 * Schema decision: schemas/ carries no stopped-source terminal record
 * schema and the guards stamp no schema label, so the guards stay
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d
 * precedent and no mirror schema is authored.
 */

/** Legacy bin StoppedSourceCandidateReview verbatim: the capture review entry shape the migrated authorization guard validates. */
export type StoppedSourceCandidateReview = {
  actor_id: string;
  history_ref: string;
  tool_call_ref: string;
  verdict: string;
  candidate_binding: string;
  receipt_ref: string;
};

/** Legacy bin StoppedSourceTerminalRecord verbatim: the observed terminal record shape the migrated validation reads and binds. */
export type StoppedSourceTerminalRecord = {
  schema: string;
  status: string;
  actor: string;
  action_id: string;
  issue_id: string | null;
  host_attempt_id: string;
  observation_ref: string;
  native_status?: unknown;
  source_turn_id?: unknown;
  final_message_id?: unknown;
  current_tmp_only_turn_id?: unknown;
  owner_thread_id?: unknown;
  source_io_ended_at?: unknown;
  terminal_inventory?: unknown;
};

/** @param {unknown} value @returns {value is StoppedSourceTerminalRecord} */
export function isStoppedSourceTerminalRecord(value: unknown): value is StoppedSourceTerminalRecord {
  return (
    isRecord(value) &&
    isString(value.schema) &&
    isString(value.status) &&
    isString(value.actor) &&
    isString(value.action_id) &&
    (value.issue_id === null || isString(value.issue_id)) &&
    isString(value.host_attempt_id) &&
    isString(value.observation_ref)
  );
}

/** @param {unknown} value @returns {StoppedSourceTerminalRecord} */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the terminal record arrives unvalidated from caller data; the isStoppedSourceTerminalRecord shape gate validates before the guard returns it.
export function requireStoppedSourceTerminalRecord(value: unknown): StoppedSourceTerminalRecord {
  if (!isStoppedSourceTerminalRecord(value)) throw Error('actual terminal fixture evidence differs');

  return value;
}

/**
 * Legacy bin inline stopped-source capture authorization shape guards and
 * their review-entry dependency chain verbatim, extracted from the
 * bin/run.ts guard cluster in anti-slop campaign B-E20bh (the B-E20aq
 * residual inventory item 'the authorization shape guard'): the capture
 * authorization shape predicate, the throwing require guard throwing
 * 'Capture exact manifest/owner authorization differs', and the review
 * entry type, entry predicate and entry-array predicate that form the
 * authorization predicate's dependency closure, in legacy declaration
 * order. The guards are pure validation: they introduce no message beyond
 * the fixed one and no ordering risk, the isRecord/isString gates reuse
 * the module single owners (byte-identical to the legacy bin
 * run-request-fields guards), and the review chain migrates with the
 * authorization guard because the predicate calls it at the identical
 * conjunction position. The bin verifyAuthorization closure consumes the
 * migrated guard through the boundary import beside the B-E20be bounded
 * file read; the manifest and review gates, the development-controller
 * dynamic import and candidate binding, the approved-file reset/push and
 * the verifyCurrent re-check stay in bin/run.ts.
 *
 * Schema decision: schemas/ carries no stopped-source capture
 * authorization or review entry schema and the guards stamp no schema
 * label, so the guards stay code-only per the B-E9/B-E4g/B-E11/B-E12/
 * B-E13/B-E14/B-E19/B-E20d precedent and no mirror schema is authored.
 */

/** @param {unknown} value @returns {value is {schema: string, action: string, owner_thread_id: string, request_digest: string, candidate_binding: string, source_turn_id: string, status: string, reviews: StoppedSourceCandidateReview[]}} */
export function isStoppedSourceCaptureAuthorization(value: unknown): value is {
  schema: string;
  action: string;
  owner_thread_id: string;
  request_digest: string;
  candidate_binding: string;
  source_turn_id: string;
  status: string;
  reviews: StoppedSourceCandidateReview[];
} {
  return (
    isRecord(value) &&
    isString(value.schema) &&
    isString(value.action) &&
    isString(value.owner_thread_id) &&
    isString(value.request_digest) &&
    isString(value.candidate_binding) &&
    isString(value.source_turn_id) &&
    isString(value.status) &&
    isStoppedSourceReviewArray(value.reviews)
  );
}

/** @param {unknown} value @returns {{schema: string, action: string, owner_thread_id: string, request_digest: string, candidate_binding: string, source_turn_id: string, status: string, reviews: StoppedSourceCandidateReview[]}} */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the authorization record arrives unvalidated from caller data; the isStoppedSourceCaptureAuthorization shape gate validates before the guard returns it.
export function requireStoppedSourceCaptureAuthorization(value: unknown): {
  schema: string;
  action: string;
  owner_thread_id: string;
  request_digest: string;
  candidate_binding: string;
  source_turn_id: string;
  status: string;
  reviews: StoppedSourceCandidateReview[];
} {
  if (!isStoppedSourceCaptureAuthorization(value)) throw Error('Capture exact manifest/owner authorization differs');

  return value;
}

/** @param {unknown} value @returns {value is StoppedSourceCandidateReview} */
export function isStoppedSourceCandidateReview(value: unknown): value is StoppedSourceCandidateReview {
  return (
    isRecord(value) &&
    isString(value.actor_id) &&
    isString(value.history_ref) &&
    isString(value.tool_call_ref) &&
    isString(value.verdict) &&
    isString(value.candidate_binding) &&
    isString(value.receipt_ref)
  );
}

/** @param {unknown} value @returns {value is StoppedSourceCandidateReview[]} */
export function isStoppedSourceReviewArray(value: unknown): value is StoppedSourceCandidateReview[] {
  return Array.isArray(value) && value.every(isStoppedSourceCandidateReview);
}

/**
 * Legacy bin inline stopped-source capture evidence predicates verbatim,
 * extracted from the bin/run.ts guard cluster in anti-slop campaign
 * B-E20bk1 (the B-E20bk inventory part 1 'the evidence predicates'): the
 * capture identity and version shape predicates and the observation chain
 * (the observation, header, identity and evidence predicates over the
 * VidaSessionObservation/v1 schema) in legacy declaration order. The
 * predicates are pure validation: they introduce no message and no ordering
 * risk. The identity and version predicates keep the loose legacy
 * field-presence checks and do NOT reuse the boundary exact-key narrowing
 * variants (the bin variants lack the exactKeys gates of the migrated
 * isWorkIdentity/isStateVersion guards), and the isRecord/isString/
 * isStringArray gates reuse the module single owners (byte-identical to the
 * legacy bin run-request-fields guards). The bin evidence predicate chain
 * (isStoppedSourceCaptureRequestContext and
 * isStoppedSourceCaptureRequestEvidence) consumes the migrated predicates
 * through the boundary import; the terminal evidence and drift
 * predicates migrated in B-E20bk2, and the outer request guards, the
 * context and the capture flow stay in bin/run.ts (B-E20bk part 3);
 * the snapshot combinator (the B-E20bk2 reported remainder) migrated
 * beside the B-E20bk2 block in anti-slop campaign B-E20bk2b.
 *
 * Schema decision: the observation identity predicate checks the legacy
 * 'VidaSessionObservation/v1' schema label and the guards stamp no schema
 * label of their own; schemas/ carries no stopped-source capture
 * observation schema, so the predicates stay code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */

/** Legacy bin StoppedSourceCaptureObservation derivation verbatim: the non-nullable capture input observation shape the migrated evidence predicates validate. */
export type StoppedSourceCaptureObservation = NonNullable<StoppedSourceCaptureHostInput['observation']>;

/** @param {unknown} value @returns {value is WorkIdentity} */
export function isCaptureStoppedSourceIdentity(value: unknown): value is WorkIdentity {
  return (
    isRecord(value) &&
    isString(value.repository_id) &&
    isStringArray(value.project_ids) &&
    isString(value.integrations_digest) &&
    isString(value.work_id)
  );
}

/** @param {unknown} value @returns {value is StateVersion} */
export function isCaptureStoppedSourceVersion(value: unknown): value is StateVersion {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy bin shape gate verbatim: the loose bin variant checks the numeric revision representation without the exactKeys schema owner; the byte-exact migration preserves the legacy check.
  return isRecord(value) && typeof value.revision === 'number' && isString(value.digest);
}

/** @param {unknown} value @returns {value is StoppedSourceCaptureObservation} */
export function isCaptureStoppedSourceObservation(value: unknown): value is StoppedSourceCaptureObservation {
  return isCaptureStoppedSourceObservationHeader(value) && isCaptureStoppedSourceObservationEvidence(value);
}

/** @param {unknown} value @returns {value is StoppedSourceCaptureObservation} */
export function isCaptureStoppedSourceObservationHeader(value: unknown): value is StoppedSourceCaptureObservation {
  return (
    isCaptureStoppedSourceObservationIdentity(value) &&
    (value.status === 'reported_complete' || value.status === 'reported_failed') &&
    isString(value.summary) &&
    isString(value.output_digest)
  );
}

/** @param {unknown} value @returns {value is StoppedSourceCaptureObservation} */
export function isCaptureStoppedSourceObservationIdentity(value: unknown): value is StoppedSourceCaptureObservation {
  return (
    isRecord(value) &&
    value.schema === 'VidaSessionObservation/v1' &&
    isString(value.action_id) &&
    isString(value.host_attempt_id) &&
    isString(value.issue_id) &&
    isString(value.agent_id) &&
    isString(value.tool_call_ref)
  );
}

/** @param {unknown} value @returns {value is StoppedSourceCaptureObservation} */
export function isCaptureStoppedSourceObservationEvidence(value: unknown): value is StoppedSourceCaptureObservation {
  return isRecord(value) && isStringArray(value.changed_paths) && isStringArray(value.evidence_refs);
}

/**
 * Legacy bin inline stopped-source capture terminal-evidence, entry,
 * presence-entry and drift predicates verbatim, extracted from the
 * bin/run.ts guard cluster in anti-slop campaign B-E20bk2 (the B-E20bk
 * inventory part 2 'the snapshot and drift predicates', narrowed to the
 * conforming subset the <=8-symbol batch cap allows): the terminal
 * evidence shape predicate, the capture entry shape predicate, the
 * presence entry predicate, the drift candidate inventory predicate and
 * the external change predicate, plus the two named shape derivations
 * their type predicates need, in legacy declaration order minus the
 * snapshot combinator, which anti-slop campaign B-E20bk2b migrated
 * verbatim beside this block as the reported remainder: including the
 * combinator in the original batch would take the batch past the symbol
 * cap, and the combinator is the only predicate whose body calls all
 * four migrated entry, presence, inventory and external-change
 * predicates; the migrated combinator calls its four helpers as
 * same-module siblings, the bin evidence chain consumes it through the
 * boundary import (the established import pattern) and the outer request
 * guards (the context, evidence, request and require guards) stay in bin
 * for B-E20bk part 3. The predicates are pure validation: they introduce no
 * message and no ordering risk, they keep the loose legacy
 * field-presence checks and do NOT reuse the boundary exact-key narrowing
 * variants (the bin variants lack the exactKeys gates of the migrated
 * isWorkIdentity/isStateVersion guards), and the isRecord/isString/
 * isStringArray gates reuse the module single owners (byte-identical to
 * the legacy bin run-request-fields guards). The bin evidence predicate
 * chain (isStoppedSourceCaptureRequestEvidence) consumes the migrated
 * terminal evidence predicate through the boundary import.
 *
 * Schema decision: the terminal evidence predicate checks the legacy
 * 'StoppedSourceTerminalEvidence/v1' schema label and the inventory
 * predicate checks the 'StoppedSourceTerminalActorInventory/v1' label;
 * the snapshot combinator's 'UnverifiedSourceSnapshot/v1',
 * 'StoppedSourceCandidatePresence/v1' and 'StoppedSourceDriftCandidate/v1'
 * labels migrate with the combinator in B-E20bk2b; the migrated guards stamp no
 * schema label of their own; schemas/ carries no stopped-source capture
 * schema, so the predicates stay code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */

/** Legacy bin StoppedSourceCaptureTerminalEvidence derivation verbatim: the capture input terminal evidence shape the migrated terminal evidence predicate validates. */
export type StoppedSourceCaptureTerminalEvidence = StoppedSourceCaptureHostInput['terminalEvidence'];

/** Legacy bin StoppedSourceCaptureEntry derivation verbatim: the snapshot entries element shape the migrated entry and presence-entry predicates validate; the snapshot alias migrated beside this block in B-E20bk2b, so the derivation restores the legacy two-step indexed access through the migrated alias (type-identical to the single-chain form used while the alias stayed in bin). */
export type StoppedSourceCaptureEntry = StoppedSourceCaptureSnapshot['entries'][number];

/** @param {unknown} value @returns {value is StoppedSourceCaptureTerminalEvidence} */
export function isStoppedSourceCaptureTerminalEvidence(value: unknown): value is StoppedSourceCaptureTerminalEvidence {
  return (
    isRecord(value) &&
    value.schema === 'StoppedSourceTerminalEvidence/v1' &&
    isString(value.native_actor) &&
    isString(value.observation_ref) &&
    isString(value.owner_decision_ref) &&
    value.terminal === 'partial_stopped'
  );
}

/** @param {unknown} value @returns {value is StoppedSourceCaptureEntry} */
export function isStoppedSourceCaptureEntry(value: unknown): value is StoppedSourceCaptureEntry {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy bin shape gate verbatim: the loose bin entry gate checks the numeric size representation without a schema owner; the byte-exact migration preserves the legacy check.
  return isRecord(value) && isString(value.path) && isString(value.sha256) && typeof value.size === 'number';
}

/** @param {unknown} value @returns {value is StoppedSourceCaptureEntry} */
export function isStoppedSourceCapturePresenceEntry(value: unknown): value is StoppedSourceCaptureEntry {
  if (!isRecord(value) || !isString(value.path)) return false;
  const keys = Object.keys(value).sort();

  if (keys.join('\0') !== ['path', 'presence', 'sha256', 'size'].sort().join('\0')) return false;

  if (value.presence === 'absent') return value.sha256 === null && value.size === null;

  return (
    value.presence === 'present' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy bin shape gate verbatim: the loose bin presence gate checks the digest string representation without a schema owner; the byte-exact migration preserves the legacy check.
    typeof value.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(value.sha256) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy bin shape gate verbatim: the loose bin presence gate checks the numeric size representation without a schema owner; the byte-exact migration preserves the legacy check.
    typeof value.size === 'number' &&
    Number.isSafeInteger(value.size) &&
    value.size >= 0
  );
}

/** @param {unknown} value */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the drift inventory arrives unvalidated from caller data; the predicate gates every field before returning.
export function isStoppedSourceDriftCandidateInventory(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.schema === 'StoppedSourceTerminalActorInventory/v1' &&
    Object.keys(value).sort().join('\0') === ['actors', 'entries', 'schema'].join('\0') &&
    Array.isArray(value.entries) &&
    value.entries.every(isStoppedSourceCapturePresenceEntry) &&
    Array.isArray(value.actors) &&
    value.actors.length > 0 &&
    value.actors.every(
      (actor) =>
        isRecord(actor) &&
        Object.keys(actor).sort().join('\0') === ['actor_id', 'changed_paths', 'in_scope_paths'].join('\0') &&
        isString(actor.actor_id) &&
        isStringArray(actor.changed_paths) &&
        isStringArray(actor.in_scope_paths),
    ) &&
    new Set(
      // oxlint-disable-next-line anti-slop/no-unknown-parameters -- legacy bin drift actor gate verbatim: the loose bin dedup gate reads the unknown actor id without a schema owner; the byte-exact migration preserves the legacy check.
      value.actors.flatMap((actor: unknown) => (isRecord(actor) && isString(actor.actor_id) ? [actor.actor_id] : [])),
    ).size === value.actors.length
  );
}

/** @param {unknown} value */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the external change arrives unvalidated from caller data; the predicate gates every field before returning.
export function isStoppedSourceDriftExternalChange(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.keys(value).sort().join('\0') ===
      ['actor_id', 'before', 'current', 'event_ref', 'observed_at', 'path', 'terminal'].join('\0') &&
    isString(value.path) &&
    isString(value.actor_id) &&
    isString(value.event_ref) &&
    isString(value.observed_at) &&
    Number.isFinite(Date.parse(value.observed_at)) &&
    [value.before, value.terminal, value.current].every(isStoppedSourceCapturePresenceEntry)
  );
}

/** Legacy bin StoppedSourceCaptureSnapshot derivation verbatim, migrated with the combinator in anti-slop campaign B-E20bk2b (the B-E20bk2 reported remainder): the capture input candidate snapshot shape the migrated combinator validates. */
export type StoppedSourceCaptureSnapshot = StoppedSourceCaptureHostInput['candidateSnapshot'];

/**
 * Legacy bin inline stopped-source capture snapshot combinator verbatim,
 * extracted from the bin/run.ts guard cluster in anti-slop campaign
 * B-E20bk2b (the B-E20bk2 reported remainder, 'the snapshot combinator'):
 * the three-schema-label candidate snapshot validation - the unverified
 * snapshot per-entry validation, the presence candidate exact-keys and
 * per-entry validation and the drift candidate exact-keys, inventory,
 * Source I/O end and external change validation - in legacy check order.
 * The combinator is the only predicate whose body calls all four migrated
 * entry, presence, inventory and external-change predicates (including it
 * in the B-E20bk2 batch would take the batch past the symbol cap) and it
 * now consumes them as same-module siblings; the bin evidence predicate
 * chain (isStoppedSourceCaptureRequestEvidence) consumes the migrated
 * combinator through the boundary import beside the migrated terminal
 * evidence predicate (the established import pattern), and the outer
 * request guards (the context, evidence, request and require guards) stay
 * in bin for B-E20bk part 3. The combinator keeps the loose legacy
 * field-presence checks and does NOT reuse the boundary exact-key
 * narrowing variants (the bin variants lack the exactKeys gates of the
 * migrated isWorkIdentity/isStateVersion guards), and the isRecord gate
 * reuses the module single owner (byte-identical to the legacy bin
 * run-request-fields guards).
 *
 * Schema decision: the combinator checks the legacy
 * 'UnverifiedSourceSnapshot/v1', 'StoppedSourceCandidatePresence/v1' and
 * 'StoppedSourceDriftCandidate/v1' schema labels and stamps no schema
 * label of its own; schemas/ carries no stopped-source capture schema,
 * so the predicate stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */
/** @param {unknown} value @returns {value is StoppedSourceCaptureSnapshot} */
export function isStoppedSourceCaptureSnapshot(value: unknown): value is StoppedSourceCaptureSnapshot {
  if (!isRecord(value) || !Array.isArray(value.entries)) return false;

  if (value.schema === 'UnverifiedSourceSnapshot/v1') return value.entries.every(isStoppedSourceCaptureEntry);

  if (value.schema === 'StoppedSourceCandidatePresence/v1')
    return (
      Object.keys(value).sort().join('\0') === ['entries', 'schema'].join('\0') &&
      value.entries.every(isStoppedSourceCapturePresenceEntry)
    );

  return (
    value.schema === 'StoppedSourceDriftCandidate/v1' &&
    Object.keys(value).sort().join('\0') ===
      ['entries', 'external_changes', 'schema', 'source_io_ended_at', 'terminal_inventory'].sort().join('\0') &&
    value.entries.every(isStoppedSourceCapturePresenceEntry) &&
    isStoppedSourceDriftCandidateInventory(value.terminal_inventory) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy bin combinator verbatim: the loose bin combinator checks the Source I/O end string representation without a schema owner; the byte-exact migration preserves the legacy check.
    typeof value.source_io_ended_at === 'string' &&
    Number.isFinite(Date.parse(value.source_io_ended_at)) &&
    Array.isArray(value.external_changes) &&
    value.external_changes.every(isStoppedSourceDriftExternalChange)
  );
}

/**
 * Legacy bin inline stopped-source capture request guards verbatim,
 * extracted from the bin/run.ts guard cluster in anti-slop campaign
 * B-E20bk3-fix (the mislabeled B-E20bk3 remainder: commit a1f577051
 * migrated the snapshot combinator in anti-slop campaign B-E20bk2b, not
 * these outer request guards): the request, context, evidence and require
 * guards in legacy declaration order. The guards are pure validation: the
 * only message is requireStoppedSourceCaptureRequest's fixed 'Capture
 * workspace/root binding differs' throw, preserved byte-exactly. The
 * guards reuse the module single owners: the isRecord/isString gates
 * (byte-identical to the legacy bin run-request-fields guards), the
 * migrated B-E20bk1 evidence predicates (isCaptureStoppedSourceIdentity,
 * isCaptureStoppedSourceVersion and isCaptureStoppedSourceObservation),
 * the migrated B-E20bk2 terminal evidence predicate
 * (isStoppedSourceCaptureTerminalEvidence) and the migrated B-E20bk2b
 * snapshot combinator (isStoppedSourceCaptureSnapshot) as same-module
 * siblings. The request contract reuses the module request derivation
 * (StoppedSourceCaptureBoundaryRequest, the legacy bin
 * StoppedSourceCaptureRequest derivation verbatim) as the single-owner
 * named contract; the bin consumer captureStoppedSource passes the decoded
 * request through the boundary import and the capture flow stays in
 * bin/run.ts.
 *
 * Schema decision: schemas/ carries no stopped-source capture request
 * schema and the guards stamp no schema label of their own, so the guards
 * stay code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d
 * precedent and no mirror schema is authored.
 */

/** @param {unknown} value @returns {value is StoppedSourceCaptureBoundaryRequest} */
export function isStoppedSourceCaptureRequest(value: unknown): value is StoppedSourceCaptureBoundaryRequest {
  return isStoppedSourceCaptureRequestContext(value) && isStoppedSourceCaptureRequestEvidence(value);
}

/** @param {unknown} value @returns {value is Record<string, unknown> & {workspace_id: string, identity: WorkIdentity, attempt: number, expectedWork: StateVersion, expectedLedger: StateVersion, expectedJournal: StateVersion, nativeSessionHandle: string}} */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- legacy bin guard verbatim: the migrated context predicate narrows to the legacy record intersection without a schema owner; the byte-exact migration preserves the legacy narrowing.
export function isStoppedSourceCaptureRequestContext(value: unknown): value is Record<string, unknown> & {
  workspace_id: string;
  identity: WorkIdentity;
  attempt: number;
  expectedWork: StateVersion;
  expectedLedger: StateVersion;
  expectedJournal: StateVersion;
  nativeSessionHandle: string;
} {
  return (
    isRecord(value) &&
    isString(value.workspace_id) &&
    isCaptureStoppedSourceIdentity(value.identity) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- legacy bin shape gate verbatim: the loose bin variant checks the numeric attempt representation without a schema owner; the byte-exact migration preserves the legacy check.
    typeof value.attempt === 'number' &&
    isCaptureStoppedSourceVersion(value.expectedWork) &&
    isCaptureStoppedSourceVersion(value.expectedLedger) &&
    isCaptureStoppedSourceVersion(value.expectedJournal) &&
    isString(value.nativeSessionHandle)
  );
}

/** @param {unknown} value @returns {value is StoppedSourceCaptureBoundaryRequest} */
export function isStoppedSourceCaptureRequestEvidence(value: unknown): value is StoppedSourceCaptureBoundaryRequest {
  return (
    isRecord(value) &&
    isCaptureStoppedSourceObservation(value.observation) &&
    isStoppedSourceCaptureTerminalEvidence(value.terminalEvidence) &&
    isStoppedSourceCaptureSnapshot(value.candidateSnapshot)
  );
}

/** @param {unknown} value @param {string} expectedWorkspace @returns {StoppedSourceCaptureBoundaryRequest} */
export function requireStoppedSourceCaptureRequest(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the decoded request arrives unvalidated from caller file data; the guard gates every field and the workspace binding before returning.
  value: unknown,
  expectedWorkspace: string,
): StoppedSourceCaptureBoundaryRequest {
  if (!isStoppedSourceCaptureRequest(value) || value.workspace_id !== expectedWorkspace)
    throw Error('Capture workspace/root binding differs');

  return value;
}

/**
 * Legacy bin inline stopped-source capture plan CAS guard verbatim,
 * extracted from the captureStoppedSource inspect/plan branch assembly in
 * anti-slop campaign B-E20av (the B-E20aq residual inventory item 'CAS
 * guard'): the two expected-value digest comparisons - the selected work
 * row version against the expected work version and the ledger snapshot
 * version against the expected ledger version - which throws 'capture plan
 * CAS differs' on any mismatch. The gate is pure validation: it introduces
 * no message beyond the fixed one and no ordering risk, and the four
 * versions are raw parameters whose canonical digests are computed inside
 * the gate at the identical conjunction positions (the verify B-E20at
 * lazy-digest precedent: an eager caller-computed digest would surface a
 * digest throw ahead of an earlier conjunct mismatch). The selected-row DB
 * read and the workspace inspection stay in bin/run.ts. The bin consumer
 * captureStoppedSource passes the selected work row version, the expected
 * work version, the ledger snapshot version and the expected ledger version
 * after the unchanged inspect/plan mode check inside its inspect/plan
 * branch; the exclusive-create plan write migrated verbatim to the
 * writeStoppedSourceCapturePlan helper beside the B-E20aq helpers in
 * anti-slop campaign B-E20ay, and the plan construction, the database
 * open/close wiring, the verifyAuthorization closure and the argv
 * derivations stay in bin/run.ts (the B-E20aq residual inventory, narrowed
 * by B-E20av, B-E20ax, B-E20ay and B-E20be).
 *
 * Schema decision: schemas/ carries no stopped-source capture plan CAS
 * record schema and the gate stamps no schema label, so the gate stays
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d
 * precedent and no mirror schema is authored.
 */

/** The legacy bin stopped-source capture plan CAS gate verbatim: the selected work row version and the ledger snapshot version compared against their expected versions throw 'capture plan CAS differs' on any mismatch. */
export function requireStoppedSourceCapturePlanCas(
  selectedVersion: StateVersion,
  expectedWork: StateVersion,
  ledgerVersion: StateVersion | null,
  expectedLedger: StateVersion,
): void {
  if (
    canonicalJsonDigest(selectedVersion) !== canonicalJsonDigest(expectedWork) ||
    canonicalJsonDigest(ledgerVersion) !== canonicalJsonDigest(expectedLedger)
  )
    throw Error('capture plan CAS differs');
}

/**
 * Legacy bin inline stopped-source capture verifyCurrent closure verbatim,
 * extracted from the captureStoppedSource verifyCurrent closure in
 * anti-slop campaign B-E20ax (the B-E20av residual inventory item 'verifyCurrent
 * closure'): the frozen-request current-state validation - the approved
 * evidence byte re-check, the terminal observation path containment, size
 * bounds, read and record validation, the native provenance check, the
 * terminal-to-request binding check and the three candidate snapshot
 * validations (the drift candidate inventory and Source I/O end binding plus
 * the external readonly change event validation with the approved-file
 * push, the presence candidate snapshot comparison and the unverified
 * snapshot per-entry path, size and digest comparison) - in legacy check
 * order, throwing the legacy messages byte-exactly. The validation reuses
 * the module single owners: the approved evidence and terminal reads reuse
 * the module fs single owners (byte-identical to the legacy bin dynamic
 * import), the containment checks reuse the module path single owners, the
 * inventory and event digests reuse the module canonicalJsonDigest single
 * owner (byte-identical to the legacy bin public-ingress digest re-export),
 * the event record guard reuses the module isRecord single owner (byte-
 * identical to the legacy bin run-request-fields guard), the snapshot
 * comparison reuses the scoped-source-snapshot snapshotDeclaredSources
 * single owner and the repository access construction reuses the
 * safe-repository-access requireSafeRepositoryAccess single owner (both
 * byte-identical to the legacy bin dynamic imports). The approved evidence
 * list is passed by reference and keeps the legacy external-change push at
 * the identical position; the terminal record validation reuses the module
 * requireStoppedSourceTerminalRecord single owner migrated in anti-slop
 * campaign B-E20bh, which the bin verifyAuthorization closure consumes
 * through the boundary import too. The database reads, the workspace
 * inspection, the verifyAuthorization closure and the argv derivations
 * stay in bin/run.ts (the B-E20aq residual inventory, narrowed by B-E20ax
 * and B-E20bh).
 *
 * Schema decision: schemas/ carries no stopped-source capture verify-current
 * shape schema and the validation stamps no schema label, so the gate stays
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent
 * and no mirror schema is authored. The input and terminal record shapes
 * are owned by the named contracts rather than anonymous types (the
 * no-known-value-widening rule fix); the request derivation is byte-identical
 * to the legacy bin derivation.
 */

/** Legacy bin HostStoppedSourceCaptureInput derivation verbatim: the captureStoppedSourceObservation caller input shape the migrated validation derives its request contract from. */
type StoppedSourceCaptureHostInput = Parameters<HostStateStore['captureStoppedSourceObservation']>[0];

/** Legacy bin StoppedSourceCaptureRequest derivation verbatim: the bounded capture request with the workspace id added and the observation refined, the migrated validation's input contract. */
export type StoppedSourceCaptureBoundaryRequest = Omit<
  StoppedSourceCaptureHostInput,
  'verifyCurrent' | 'observation'
> & {
  workspace_id: string;
  observation: NonNullable<StoppedSourceCaptureHostInput['observation']>;
};

/** Legacy bin inline stopped-source capture verifyCurrent closure verbatim: the approved evidence re-check, terminal validation, terminal binding check and the three candidate snapshot validations in legacy check order. */
export function verifyStoppedSourceCaptureCurrent(
  root: string,
  input: StoppedSourceCaptureBoundaryRequest,
  fixture: boolean,
  approvedFiles: [string, Buffer][],
): void {
  for (const [absolute, approved] of approvedFiles)
    if (!readFileSync(absolute).equals(approved)) throw Error('Capture approved evidence changed');

  const terminalPath = path.resolve(root, input.terminalEvidence.observation_ref),
    terminalRelative = path.relative(root, terminalPath);

  if (
    terminalRelative.startsWith('..') ||
    path.isAbsolute(terminalRelative) ||
    realpathSync(terminalPath) !== terminalPath
  )
    throw Error('Terminal observation path differs');
  const terminalStat = lstatSync(terminalPath);

  if (terminalStat.isFile() && terminalStat.size > 65536) throw Error('Terminal evidence exceeds bound');
  const terminalBytes = readFileSync(terminalPath);

  if (terminalBytes.length > 65536) throw Error('Terminal evidence exceeds bound');
  /** @type {unknown} */
  /** @type {unknown} */
  const decodedTerminal: unknown = JSON.parse(terminalBytes.toString('utf8'));
  const terminal = requireStoppedSourceTerminalRecord(decodedTerminal);

  if (
    !fixture &&
    (terminal.native_status !== 'completed' ||
      !terminal.source_turn_id ||
      !terminal.final_message_id ||
      terminal.current_tmp_only_turn_id === terminal.source_turn_id ||
      terminal.owner_thread_id !== input.nativeSessionHandle)
  )
    throw Error('Actual stopped SOURCE turn provenance incomplete');

  if (
    terminal.schema !== (fixture ? 'FixtureObservedStoppedSource/v1' : 'RootObservedStoppedSource/v1') ||
    terminal.status !== 'partial_stopped' ||
    terminal.actor !== input.terminalEvidence.native_actor ||
    terminal.action_id !== input.observation.action_id ||
    terminal.issue_id !== input.observation.issue_id ||
    terminal.host_attempt_id !== input.observation.host_attempt_id ||
    terminal.observation_ref !== input.terminalEvidence.observation_ref
  )
    throw Error('actual terminal fixture evidence differs');

  if (input.candidateSnapshot.schema === 'StoppedSourceDriftCandidate/v1') {
    const candidateSnapshot = input.candidateSnapshot;
    const candidate: StoppedSourceDriftCandidate = candidateSnapshot;

    if (
      terminal.source_io_ended_at !== candidate.source_io_ended_at ||
      canonicalJsonDigest(terminal.terminal_inventory) !== canonicalJsonDigest(candidate.terminal_inventory)
    )
      throw Error('terminal actor inventory or Source I/O end binding differs');

    const current = snapshotDeclaredSources(
      requireSafeRepositoryAccess(root),
      candidate.entries.map((entry) => entry.path),
    );

    const actual = current.entries
      .map((entry) =>
        entry.exists
          ? { path: entry.path, presence: 'present', sha256: entry.sha256, size: entry.bytes }
          : { path: entry.path, presence: 'absent', sha256: null, size: null },
      )
      .sort((left, right) => left.path.localeCompare(right.path));

    const expected = [...candidate.entries].sort((left, right) => left.path.localeCompare(right.path));

    if (canonicalJsonDigest(actual) !== canonicalJsonDigest(expected))
      throw Error('candidate source presence or bytes changed after frozen request');

    for (const change of candidate.external_changes) {
      const eventPath = path.resolve(root, change.event_ref),
        relative = path.relative(root, eventPath);

      if (relative.startsWith('..') || path.isAbsolute(relative) || realpathSync(eventPath) !== eventPath)
        throw Error('external readonly change evidence path differs');
      const eventStat = lstatSync(eventPath);

      if (eventStat.isSymbolicLink() || !eventStat.isFile() || eventStat.size > 65536)
        throw Error('external readonly change evidence is not a bounded regular file');
      const eventBytes = readFileSync(eventPath);

      if (eventBytes.length > 65536) throw Error('external readonly change evidence exceeds bound');
      /** @type {unknown} */
      const decodedEvent: unknown = JSON.parse(eventBytes.toString('utf8'));

      if (
        !isRecord(decodedEvent) ||
        Object.keys(decodedEvent).sort().join('\0') !==
          [
            'action_id',
            'actor_id',
            'before',
            'current',
            'host_attempt_id',
            'issue_id',
            'observed_at',
            'owner_thread_id',
            'path',
            'schema',
            'source_io_ended_at',
            'terminal',
          ].join('\0') ||
        decodedEvent.schema !== 'RootObservedReadonlySourceChange/v1' ||
        decodedEvent.action_id !== input.observation.action_id ||
        decodedEvent.issue_id !== input.observation.issue_id ||
        decodedEvent.host_attempt_id !== input.observation.host_attempt_id ||
        decodedEvent.owner_thread_id !== input.nativeSessionHandle ||
        decodedEvent.source_io_ended_at !== candidate.source_io_ended_at ||
        decodedEvent.path !== change.path ||
        decodedEvent.actor_id !== change.actor_id ||
        decodedEvent.observed_at !== change.observed_at ||
        canonicalJsonDigest(decodedEvent.before) !== canonicalJsonDigest(change.terminal) ||
        canonicalJsonDigest(decodedEvent.terminal) !== canonicalJsonDigest(change.terminal) ||
        canonicalJsonDigest(decodedEvent.current) !== canonicalJsonDigest(change.current) ||
        Date.parse(change.observed_at) <= Date.parse(candidate.source_io_ended_at)
      )
        throw Error('external readonly change event binding differs');
      approvedFiles.push([eventPath, eventBytes]);
    }
  } else if (input.candidateSnapshot.schema === 'StoppedSourceCandidatePresence/v1') {
    const current = snapshotDeclaredSources(
      requireSafeRepositoryAccess(root),
      input.candidateSnapshot.entries.map((entry) => entry.path),
    );

    const actual = current.entries
      .map((entry) =>
        entry.exists
          ? { path: entry.path, presence: 'present', sha256: entry.sha256, size: entry.bytes }
          : { path: entry.path, presence: 'absent', sha256: null, size: null },
      )
      .sort((left, right) => left.path.localeCompare(right.path));

    const expected = [...input.candidateSnapshot.entries].sort((left, right) => left.path.localeCompare(right.path));

    if (canonicalJsonDigest(actual) !== canonicalJsonDigest(expected))
      throw Error('candidate source changed after frozen request');
  } else {
    for (const entry of input.candidateSnapshot.entries) {
      const absolute = path.resolve(root, entry.path),
        relative = path.relative(root, absolute);

      if (relative.startsWith('..') || path.isAbsolute(relative) || realpathSync(absolute) !== absolute)
        throw Error('candidate source path differs');
      const data = readFileSync(absolute);

      if (data.length !== entry.size || createHash('sha256').update(data).digest('hex') !== entry.sha256)
        throw Error('candidate source changed after frozen request');
    }
  }
}

/**
 * Legacy bin inline interrupted Source owner retirement result projection verbatim,
 * extracted from the retireInterruptedSourceOwner assembly in anti-slop
 * campaign B-E20al (the B-E20y residual inventory): the CLI output record
 * construction from the host-state retirement result - the fixed
 * interrupted_source_owner_released status, the operation id and request
 * digest, the work and ledger snapshot versions, the attempt receipt status
 * and the post-retirement journal version - in legacy key order and
 * byte-exact. The projection is pure construction: it introduces no
 * message, no guard and no ordering risk, and the property reads keep the
 * legacy left-to-right order. The bin consumer retireInterruptedSourceOwner
 * passes the store retirement result and the after-retirement journal
 * snapshot inside its try block; the expected-values projection object, the
 * CAS guard loop, the inspect-mode return record, the database open/close
 * wiring and the argv derivations stay in bin/run.ts (the B-E20al residual
 * inventory).
 *
 * Schema decision: schemas/ carries no retirement output record schema and
 * this projection stamps no schema label, so the projection stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored. The output shape is owned by the named
 * contract below rather than an anonymous return type (the
 * no-known-value-widening rule fix).
 */

/** The legacy bin interrupted Source owner retirement CLI output record verbatim: the fixed interrupted_source_owner_released status, the released operation id and request digest, the work and ledger snapshot versions, the attempt receipt status and the post-retirement journal version, plus the two false rights and acceptance-resolution flags the retirement command resolves with. */
export type InterruptedSourceOwnerReleasedOutput = {
  readonly status: 'interrupted_source_owner_released';
  readonly operation_id: string;
  readonly request_digest: string;
  readonly work_version: StateVersion | null;
  readonly ledger_version: StateVersion | null;
  readonly attempt_status: AssignmentAttempt['status'];
  readonly rights_granted: false;
  readonly attempt_outcome_resolved: false;
  readonly journal_version: StateVersion;
};

export function projectInterruptedSourceOwnerReleasedResult(
  result: InterruptedSourceRetirementResult,
  journal: WorkSessionJournalSnapshot,
): InterruptedSourceOwnerReleasedOutput {
  return {
    status: 'interrupted_source_owner_released',
    operation_id: result.operation_id,
    request_digest: result.request_digest,
    work_version: result.snapshot.workVersion,
    ledger_version: result.snapshot.ledgerVersion,
    attempt_status: result.attempt_receipt.attempt.status,
    rights_granted: false,
    attempt_outcome_resolved: false,
    journal_version: journal.version,
  };
}

/**
 * Legacy bin inline interrupted Source owner retirement inspection record
 * projection verbatim, extracted from the retireInterruptedSourceOwner
 * inspect-mode branch in anti-slop campaign B-E20ao (the B-E20al residual
 * inventory): the CLI output record construction for the inspection result -
 * the fixed interrupted_source_retirement_inspected status, the echoed
 * expected-value projection record, the owner thread handle and the two false
 * rights and outcome-resolution flags - in legacy key order and byte-exact.
 * The projection is pure construction: it introduces no message, no guard and
 * no ordering risk. The bin consumer retireInterruptedSourceOwner passes the
 * expected-value projection and the operator handle after the unchanged
 * active-lease guard inside its inspect branch; the CAS guard loop and its
 * projection key list, the database open/close wiring and the argv derivations
 * stay in bin/run.ts (the B-E20ao residual inventory; the projection object
 * construction itself migrated to the builder below in B-E20ar).
 *
 * Schema decision: schemas/ carries no retirement inspection output record
 * schema and this projection stamps no schema label, so the projection stays
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent
 * and no mirror schema is authored. The output shape is owned by the named
 * contract below rather than an anonymous return type (the
 * no-known-value-widening rule fix).
 */

/** The legacy bin interrupted Source retirement expected-value projection verbatim: the eight CAS-expected keys the inspection record echoes - the work identity and attempt, the pending action and issue identifiers, then the expected Work, Ledger and Journal versions and the expected maintenance generation. */
export type InterruptedSourceRetirementExpectedProjection = {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
};

/** The legacy bin interrupted Source retirement inspection CLI output record verbatim: the fixed interrupted_source_retirement_inspected status, the echoed expected-value projection record, the owner thread handle and the two false rights and outcome-resolution flags the retirement inspection resolves with. */
export type InterruptedSourceRetirementInspectedOutput = {
  readonly status: 'interrupted_source_retirement_inspected';
  readonly request: InterruptedSourceRetirementExpectedProjection;
  readonly owner_thread_id: string;
  readonly rights_granted: false;
  readonly attempt_outcome_resolved: false;
};

export function projectInterruptedSourceRetirementInspectedResult(
  projection: InterruptedSourceRetirementExpectedProjection,
  ownerThreadId: string,
): InterruptedSourceRetirementInspectedOutput {
  return {
    status: 'interrupted_source_retirement_inspected',
    request: projection,
    owner_thread_id: ownerThreadId,
    rights_granted: false,
    attempt_outcome_resolved: false,
  };
}

/**
 * Legacy bin inline interrupted Source retirement expected-value projection
 * construction verbatim, extracted from the retireInterruptedSourceOwner
 * CAS assembly in anti-slop campaign B-E20ar (the B-E20ao residual
 * inventory): the eight CAS-expected keys the inspection record echoes - the
 * work identity and attempt, the pending action and issue identifiers, then
 * the expected Work, Ledger and Journal versions and the expected maintenance
 * generation - in legacy key order and byte-exact. The construction is pure:
 * it introduces no message, no guard and no ordering risk, and the parameter
 * reads keep the legacy left-to-right order. The bin consumer
 * retireInterruptedSourceOwner passes the inspected snapshot values in
 * literal read order inside its try block; the CAS guard loop and its
 * projection key list, the database open/close wiring and the argv
 * derivations stay in bin/run.ts (the B-E20ar residual inventory; the
 * inspected-result projection migrated in B-E20ao).
 *
 * Schema decision: schemas/ carries no retirement projection schema and this
 * construction stamps no schema label, so the construction stays code-only
 * per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no
 * mirror schema is authored. The output shape is owned by the named contract
 * above rather than an anonymous return type (the no-known-value-widening
 * rule fix).
 */
export function projectInterruptedSourceRetirementExpectedProjection(
  identity: WorkIdentity,
  attempt: number,
  actionId: string,
  issueId: string,
  expectedWork: StateVersion,
  expectedLedger: StateVersion,
  expectedJournal: StateVersion,
  expectedMaintenanceGeneration: number,
): InterruptedSourceRetirementExpectedProjection {
  return {
    identity: identity,
    attempt: attempt,
    actionId: actionId,
    issueId: issueId,
    expectedWork: expectedWork,
    expectedLedger: expectedLedger,
    expectedJournal: expectedJournal,
    expectedMaintenanceGeneration: expectedMaintenanceGeneration,
  };
}

/**
 * Legacy bin inline interrupted Source retirement CAS guard loop verbatim,
 * extracted from the retireInterruptedSourceOwner CAS assembly in anti-slop
 * campaign B-E20au (the B-E20ar residual inventory): the fixed projection
 * key list and the per-key canonical digest comparison of the expected
 * projection against the caller's inspected request values - the first
 * mismatch throws 'Interrupted Source retirement Work/Ledger/Journal/
 * maintenance CAS differs' in fixed key order, with the prior-release skip
 * set ('expectedWork', 'expectedLedger') applied only when the caller
 * reports a prior release. The guard is pure validation: it introduces no
 * message beyond the fixed one and no ordering risk, and the digest
 * comparison takes the same canonicalJsonDigest owner the legacy loop
 * called inline. The bin consumer retireInterruptedSourceOwner passes the
 * built expected projection, the asserted input record and the caller-
 * derived prior-release flag at the unchanged position inside its try
 * block; the prior-release derivation from the ledger operations, the lease
 * guard, the store retirement call, the database open/close wiring and the
 * argv derivations stay in bin/run.ts (the B-E20au residual inventory).
 *
 * Schema decision: schemas/ carries no retirement CAS record schema and
 * this guard stamps no schema label, so the guard stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */
export function assertInterruptedSourceRetirementProjectionCasMatch(
  projection: InterruptedSourceRetirementExpectedProjection,
  input: InterruptedSourceRetirementInput,
  priorRelease: boolean,
): void {
  const projectionKeys: Array<keyof typeof projection> = [
    'identity',
    'attempt',
    'actionId',
    'issueId',
    'expectedWork',
    'expectedLedger',
    'expectedJournal',
    'expectedMaintenanceGeneration',
  ];

  for (const key of projectionKeys) {
    if (priorRelease && ['expectedWork', 'expectedLedger'].includes(key)) continue;

    if (canonicalJsonDigest(input[key]) !== canonicalJsonDigest(projection[key]))
      throw Error('Interrupted Source retirement Work/Ledger/Journal/maintenance CAS differs');
  }
}

/**
 * Legacy bin inline interrupted Source retirement prior-release derivation
 * verbatim, extracted from the retireInterruptedSourceOwner assembly in
 * anti-slop campaign B-E20aw (the B-E20au residual inventory): the boolean
 * existence scan of the host ledger operations for a prior
 * 'interrupted-source-release-' operation whose operation_id equals the
 * canonical digest of the built retirement request. The result feeds the
 * assertInterruptedSourceRetirementProjectionCasMatch prior-release skip of
 * the expectedWork/expectedLedger CAS fields. The derivation is pure: it
 * introduces no message, no guard and no ordering risk (the existence scan is
 * order-independent and short-circuits on first match), and the digest takes
 * the same canonicalJsonDigest owner the legacy bin called inline. The bin
 * consumer retireInterruptedSourceOwner passes the host ledger operations and
 * the built request at the unchanged position inside its try block; the lease
 * guard, the store retirement call, the database open/close wiring and the
 * argv derivations stay in bin/run.ts.
 *
 * Schema decision: schemas/ carries no retirement prior-release schema and
 * this derivation stamps no schema label, so it stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */
export function deriveInterruptedSourceRetirementPriorRelease(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the ledger operations stay the unknown-valued record shape the legacy scan read field by field (B-E20aw byte-exact scope).
  operations: readonly Readonly<Record<string, unknown>>[] | null | undefined,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim legacy request operand: the digest is taken over the caller-validated request record exactly as the legacy scan computed it (B-E20aw byte-exact scope).
  request: unknown,
): boolean {
  return (
    operations?.some((entry) => entry.operation_id === 'interrupted-source-release-' + canonicalJsonDigest(request)) ??
    false
  );
}

/**
 * Legacy bin inline interrupted Source retirement target and cooperative
 * evidence guard verbatim, extracted from the retireInterruptedSourceOwner
 * post-CAS assembly in anti-slop campaign B-E20az (the B-E20au/B-E20aw
 * residual inventory): the fixed disjunct gate over the selected journal
 * item, its reservation and authorization, and the asserted input record -
 * the target checks (item presence, the exact issue match, the null
 * observation, the reservation presence, the source.write approval action,
 * the started attempt and commit_unknown approval statuses), then the
 * cooperative evidence checks (the schema label, the interrupted status,
 * the three non-empty reference strings and the empty active-writer array),
 * then the input scalar rechecks (the attempt bounds, the maintenance
 * generation bound and the decision pointer string) - and the fixed message
 * 'Interrupted Source retirement target or cooperative evidence differs' in
 * legacy disjunct order. The guard is pure validation: it introduces no
 * message beyond the fixed one and no ordering risk, and the operand reads
 * keep the legacy left-to-right order. The bin consumer
 * retireInterruptedSourceOwner passes the selected item, the derived
 * reservation and authorization and the asserted input record at the
 * unchanged position inside its try block, after the CAS guard; the store
 * retirement call, the post-journal check, the lease guard, the database
 * open/close wiring and the argv derivations stay in bin/run.ts (the
 * B-E20az residual inventory).
 *
 * Schema decision: schemas/ carries no retirement evidence gate schema and
 * this guard stamps no schema label, so the guard stays code-only per the
 * B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent and no mirror
 * schema is authored.
 */
export function assertInterruptedSourceRetirementTargetAndCooperativeEvidence(
  item: MastraLedgerItem | null,
  reservation: WorkflowSessionReservation | undefined,
  authorization: WorkflowAttemptApprovalAuthorization | null | undefined,
  input: InterruptedSourceRetirementInput,
): void {
  if (
    !item ||
    item.issue_id !== input.issueId ||
    item.observation !== null ||
    !reservation ||
    reservation.approvalAction !== 'source.write' ||
    authorization?.receipt?.attempt?.status !== 'started' ||
    authorization.approval?.status !== 'commit_unknown' ||
    input.evidence.schema !== 'InterruptedSourceRetirementEvidence/v1' ||
    input.evidence.source_thread_status !== 'interrupted' ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim legacy gate disjunct: the declared input contract over-approximates the runtime JSON record (the boundary predicate validates key presence and the evidence shape, not every gate operand), so the legacy typeof recheck is kept in fixed disjunct order (B-E20az byte-exact scope).
    typeof input.evidence.source_thread_id !== 'string' ||
    !input.evidence.source_thread_id.trim() ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim legacy gate disjunct: the declared input contract over-approximates the runtime JSON record (the boundary predicate validates key presence and the evidence shape, not every gate operand), so the legacy typeof recheck is kept in fixed disjunct order (B-E20az byte-exact scope).
    typeof input.evidence.read_thread_ref !== 'string' ||
    !input.evidence.read_thread_ref.trim() ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim legacy gate disjunct: the declared input contract over-approximates the runtime JSON record (the boundary predicate validates key presence and the evidence shape, not every gate operand), so the legacy typeof recheck is kept in fixed disjunct order (B-E20az byte-exact scope).
    typeof input.evidence.list_agents_ref !== 'string' ||
    !input.evidence.list_agents_ref.trim() ||
    !Array.isArray(input.evidence.active_source_writer_ids) ||
    input.evidence.active_source_writer_ids.length !== 0 ||
    !Number.isSafeInteger(input.attempt) ||
    input.attempt < 1 ||
    !Number.isSafeInteger(input.expectedMaintenanceGeneration) ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim legacy gate disjunct: the boundary predicate validates decisionPointer key presence only, so the typeof recheck is a real runtime guard kept in fixed disjunct order (B-E20az byte-exact scope).
    typeof input.decisionPointer !== 'string' ||
    !input.decisionPointer.trim()
  )
    throw Error('Interrupted Source retirement target or cooperative evidence differs');
}

/**
 * Legacy bin inline unprepared-work release result projection verbatim,
 * extracted from the recoverUnpreparedWork apply assembly in anti-slop
 * campaign B-E20am: the CLI output record construction from the host-state
 * release snapshot - the fixed unprepared_execution_released status, the
 * released work and ledger snapshot versions, the null next operation, the
 * retained admission gap and the two false rights and acceptance flags - in
 * legacy key order and byte-exact. The projection is pure construction: it
 * introduces no message, no guard and no ordering risk, and the property
 * reads keep the legacy left-to-right order. The bin consumer
 * recoverUnpreparedWork passes the store release snapshot inside its try
 * block; the envelope and retained-request guards, the repair-target
 * validation, the database open/close wiring and the host stability
 * assertion stay in bin/run.ts (the B-E20am residual inventory; the
 * inspect-mode projection migrated in B-E20an).
 *
 * Schema decision: schemas/ carries no unprepared-work release output record
 * schema and this projection stamps no schema label, so the projection stays
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent
 * and no mirror schema is authored. The output shape is owned by the named
 * contract below rather than an anonymous return type (the
 * no-known-value-widening rule fix).
 */

/** The legacy bin unprepared-work release CLI output record verbatim: the fixed unprepared_execution_released status, the released work and ledger snapshot versions, the null next operation, the retained admission gap and the two false rights and acceptance flags the unprepared recovery apply resolves with. */
export type UnpreparedWorkReleaseOutput = {
  readonly status: 'unprepared_execution_released';
  readonly work_version: StateVersion | null;
  readonly ledger_version: StateVersion | null;
  readonly next_operation: null;
  readonly gap: 'Current configuration admission and a fresh independently authorized Source context remain separate.';
  readonly rights_granted: false;
  readonly runtime_acceptance: false;
};

export function projectUnpreparedWorkReleaseResult(result: HostStateSnapshot): UnpreparedWorkReleaseOutput {
  return {
    status: 'unprepared_execution_released',
    work_version: result.workVersion,
    ledger_version: result.ledgerVersion,
    next_operation: null,
    gap: 'Current configuration admission and a fresh independently authorized Source context remain separate.',
    rights_granted: false,
    runtime_acceptance: false,
  };
}

/**
 * Legacy bin inline unprepared-work inspect result projection verbatim,
 * extracted from the recoverUnpreparedWork inspect assembly in anti-slop
 * campaign B-E20an (the B-E20am residual inventory): the CLI output record
 * construction from the validated input envelope and the store inspect
 * result - the fixed unprepared_recovery_inspected status, the envelope
 * spread carrying the inspect request, the release_unprepared_work next
 * operation and the two false rights and acceptance flags - in legacy key
 * order and byte-exact. The projection is pure construction: it introduces
 * no message, no guard and no ordering risk, and the spread keeps the legacy
 * envelope-first key order with the inspect request appended last. The bin
 * consumer recoverUnpreparedWork passes the guarded input envelope and the
 * store inspect result inside its try block; the slice(2) mode selection,
 * the envelope guards, the retained-request validation, the repair-target
 * validation, the database open/close wiring and the host stability
 * assertion stay in bin/run.ts (the B-E20an residual inventory).
 *
 * Schema decision: schemas/ carries no unprepared-work inspect output record
 * schema and this projection stamps no schema label, so the projection stays
 * code-only per the B-E9/B-E4g/B-E11/B-E12/B-E13/B-E14/B-E19/B-E20d precedent
 * and no mirror schema is authored. The output shape is owned by the named
 * contract below rather than an anonymous return type (the
 * no-known-value-widening rule fix).
 */

/** The validated unprepared recovery input envelope the bin envelope guard admits before the inspect projection runs: the identity, attempt count, baseline path and decision pointer fields the guarded recovery request carries. */
export type UnpreparedRecoveryInputEnvelope = {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly baselinePath: string;
  readonly decisionPointer: string;
};

/** The legacy bin unprepared-work inspect CLI output record verbatim: the fixed unprepared_recovery_inspected status, the input envelope spread carrying the store inspect request, the release_unprepared_work next operation and the two false rights and acceptance flags the unprepared recovery inspect resolves with. */
export type UnpreparedWorkInspectOutput = {
  readonly status: 'unprepared_recovery_inspected';
  readonly request: UnpreparedRecoveryInputEnvelope & { readonly request: UnpreparedWorkRecoveryRequest };
  readonly next_operation: 'release_unprepared_work';
  readonly rights_granted: false;
  readonly runtime_acceptance: false;
};

export function projectUnpreparedWorkInspectResult(
  envelope: UnpreparedRecoveryInputEnvelope,
  request: UnpreparedWorkRecoveryRequest,
): UnpreparedWorkInspectOutput {
  return {
    status: 'unprepared_recovery_inspected',
    request: { ...envelope, request },
    next_operation: 'release_unprepared_work',
    rights_granted: false,
    runtime_acceptance: false,
  };
}

/**
 * Legacy bin inline dispatcher capture-signal guards, extracted verbatim from
 * the run special-command dispatcher in anti-slop campaign B-E20ab (the
 * B-E20z residual inventory): the retired-source and stopped-source capture
 * selector guards, each checking the selector position, the literal true
 * signal and the conflict options in legacy order and rejecting with the
 * legacy capture-signal message exactly as legacy did. The outer dispatcher
 * assembly (the hasRunSpecialSelector block and the capture dispatch) stays
 * in bin. The selector constant and the conflict option list keep their bin
 * ownership per the B-E20z requireOption precedent: the dispatcher reads them
 * from the run-cli-options declarations at the legacy position and passes
 * them as explicit parameters, following the migrated binding guards
 * assertRetiredSourceRequestBinding (B-E20t). Each guard runs before the
 * capture dispatch and before every tier parse (B-E7 intact).
 *
 * Schema decision: schemas/ carries no dispatcher argv schema, so the guards
 * stay code-only per the campaign precedent and no mirror schema is authored.
 */

/** Legacy bin inline retired-source capture dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy capture-signal message. */
export function assertRetiredSourceCaptureSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Retired-source capture requires its exact separate capture signal');
}

/** Legacy bin inline stopped-source capture dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy capture-signal message. */
export function assertStoppedSourceCaptureSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Stopped-source capture requires exact separate capture signal');
}

/**
 * Legacy bin inline dispatcher signal guards, extracted verbatim from
 * the run special-command dispatcher in anti-slop campaign B-E20ad (the
 * B-E20ab sibling inventory): the selector 0-3 family guards for initial
 * source continuation, unprepared recovery, completed source report
 * recovery and failed prewriter transition. Each checks the selector
 * position and the literal true signal - plus the conflict options for
 * the completed source report recovery, whose run-cli-options contract
 * is the only family member declaring conflicts - in legacy order and
 * rejects with the legacy signal message exactly as legacy did. The
 * outer dispatcher assembly (the hasRunSpecialSelector block and the
 * dispatch) stays in bin. The selector constant and the conflict option
 * list keep their bin ownership per the B-E20z requireOption precedent:
 * the dispatcher reads them from the run-cli-options declarations at the
 * legacy position and passes them as explicit parameters, following the
 * migrated capture-signal guards (B-E20ab). Each guard runs before its
 * dispatch and before every tier parse (B-E7 intact).
 *
 * Schema decision: schemas/ carries no dispatcher argv schema, so the
 * guards stay code-only per the campaign precedent and no mirror schema
 * is authored.
 */

/** Legacy bin inline initial-source-continuation dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertInitialSourceContinuationSignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true')
    throw Error('Initial source continuation requires its exact separate signal');
}

/** Legacy bin inline unprepared-recovery dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertUnpreparedRecoverySignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true') throw Error('Unprepared recovery requires its exact separate signal');
}

/** Legacy bin inline completed-source-report-recovery dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy signal message. */
export function assertCompletedSourceReportRecoverySignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Completed Source report recovery requires its exact separate signal');
}

/** Legacy bin inline failed-prewriter-transition dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertFailedPrewriterTransitionSignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true')
    throw Error('Failed prewriter transition requires its exact separate signal');
}

/**
 * Legacy bin inline dispatcher signal guards, extracted verbatim from
 * the run special-command dispatcher in anti-slop campaign B-E20ae (the
 * B-E20ad sibling inventory): the selector 4-6 family guards for failed
 * prewriter owner recovery, recovery review and historical release.
 * Each checks the selector position and the literal true signal - the
 * run-cli-options contract declares no conflict options for any of the
 * three - in legacy order and rejects with the legacy signal message
 * exactly as legacy did. The outer dispatcher assembly (the
 * hasRunSpecialSelector block and the dispatch) stays in bin. The
 * selector constant keeps its bin ownership per the B-E20z requireOption
 * precedent: the dispatcher reads it from the run-cli-options
 * declarations at the legacy position and passes it as an explicit
 * parameter, following the migrated guards (B-E20ab/B-E20ad). Each
 * guard runs before its dispatch and before every tier parse (B-E7
 * intact).
 *
 * Schema decision: schemas/ carries no dispatcher argv schema, so the
 * guards stay code-only per the campaign precedent and no mirror schema
 * is authored.
 */

/** Legacy bin inline failed-prewriter-owner-recovery dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertFailedPrewriterOwnerRecoverySignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true')
    throw Error('Failed prewriter owner recovery requires its exact separate signal');
}

/** Legacy bin inline recovery-review dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertRecoveryReviewSignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true') throw Error('Recovery review requires its exact separate signal');
}

/** Legacy bin inline historical-release dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertHistoricalReleaseSignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true') throw Error('Historical release requires its exact separate signal');
}

/**
 * Legacy bin inline dispatcher signal guards, extracted verbatim from
 * the run special-command dispatcher in anti-slop campaign B-E20af (the
 * B-E20ae sibling inventory): the selector 7-9 family guards for
 * historical normalization resume, historical terminal synthesis capture
 * and unissued owner release. The first two check the selector position,
 * the literal true signal and their conflict options - the run-cli-options
 * contracts for selectors 7 and 8 declare conflicts - in legacy order and
 * reject with the legacy signal message exactly as legacy did; the
 * unissued owner release checks the selector position and the literal true
 * signal only, its contract declaring no conflicts. The outer dispatcher
 * assembly (the hasRunSpecialSelector block and the dispatch) stays in
 * bin. The selector constant and the conflict option list keep their bin
 * ownership per the B-E20z requireOption precedent: the dispatcher reads
 * them from the run-cli-options declarations at the legacy position and
 * passes them as explicit parameters, following the migrated capture- and
 * signal-guard families (B-E20ab/B-E20ad/B-E20ae). Each guard runs before
 * its dispatch and before every tier parse (B-E7 intact).
 *
 * Schema decision: schemas/ carries no dispatcher argv schema, so the
 * guards stay code-only per the campaign precedent and no mirror schema
 * is authored.
 */

/** Legacy bin inline historical-normalization-resume dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy signal message. */
export function assertHistoricalNormalizationResumeSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Historical normalization resume requires its exact separate signal');
}

/** Legacy bin inline historical-terminal-synthesis-capture dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy signal message. */
export function assertHistoricalTerminalSynthesisCaptureSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Historical terminal synthesis capture requires its exact separate signal');
}

/** Legacy bin inline unissued-owner-release dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertUnissuedOwnerReleaseSignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true')
    throw Error('Unissued owner release requires its exact separate signal');
}

/**
 * Legacy bin inline dispatcher signal guards, extracted verbatim from
 * the run special-command dispatcher in anti-slop campaign B-E20ah (the
 * B-E20af sibling inventory): the selector 12-13 family guards for
 * interrupted source retirement and completed readonly release. Each
 * checks the selector position, the literal true signal and its conflict
 * options - the run-cli-options contracts for both selectors declare
 * conflicts - in legacy order and rejects with the legacy signal message
 * exactly as legacy did. The readonly release message keeps its legacy
 * wording ('Readonly release requires separate exact signal'), which
 * diverges from the family wording ('requires its exact separate signal')
 * by word order only; the migrated stopped-source capture message
 * (B-E20ab) sets the precedent for preserving a legacy message that
 * diverges in wording while the guard shape stays verbatim. The outer
 * dispatcher assembly (the hasRunSpecialSelector block and the dispatch)
 * stays in bin. The selector constant and the conflict option list keep
 * their bin ownership per the B-E20z requireOption precedent: the
 * dispatcher reads them from the run-cli-options declarations at the
 * legacy position and passes them as explicit parameters, following the
 * migrated signal-guard families (B-E20ab/B-E20ad/B-E20ae/B-E20af).
 * Each guard runs before its dispatch and before every tier parse (B-E7
 * intact).
 *
 * Schema decision: schemas/ carries no dispatcher argv schema, so the
 * guards stay code-only per the campaign precedent and no mirror schema
 * is authored.
 */

/** Legacy bin inline interrupted-source-retirement dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy signal message. */
export function assertInterruptedSourceRetirementSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Interrupted Source retirement requires its exact separate signal');
}

/** Legacy bin inline completed-readonly-release dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy signal message, preserving the legacy wording that diverges from the family wording by word order only per the B-E20ab message precedent. */
export function assertCompletedReadonlyReleaseSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Readonly release requires separate exact signal');
}

/**
 * Legacy bin inline dispatcher signal guards, extracted verbatim from
 * the run special-command dispatcher in anti-slop campaign B-E20ag (the
 * B-E20af sibling inventory): the selector 10-11 family guards for
 * settled research release and readonly bookkeeping release. Each checks
 * the selector position and the literal true signal - the run-cli-options
 * contract declares no conflict options for either - in legacy order and
 * rejects with the legacy signal message exactly as legacy did. The outer
 * dispatcher assembly (the hasRunSpecialSelector block and the dispatch)
 * stays in bin. The selector constant keeps its bin ownership per the
 * B-E20z requireOption precedent: the dispatcher reads it from the
 * run-cli-options declarations at the legacy position and passes it as an
 * explicit parameter, following the migrated guards (B-E20ab/B-E20ad/
 * B-E20ae/B-E20af). Each guard runs before its dispatch and before every
 * tier parse (B-E7 intact).
 *
 * Schema decision: schemas/ carries no dispatcher argv schema, so the
 * guards stay code-only per the campaign precedent and no mirror schema
 * is authored.
 */

/** Legacy bin inline settled-research-release dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertSettledResearchReleaseSignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true')
    throw Error('Settled research release requires its exact separate signal');
}

/** Legacy bin inline readonly-bookkeeping-release dispatcher signal guard verbatim: selector position and literal true signal in legacy order (the run-cli-options contract declares no conflict options); rejects with the legacy signal message. */
export function assertReadonlyBookkeepingReleaseSignal(args: readonly string[], selector: string | undefined): void {
  if (args[0] !== selector || args[1] !== 'true')
    throw Error('Readonly bookkeeping release requires its exact separate signal');
}

/**
 * Legacy bin inline dispatcher signal guards, extracted verbatim from
 * the run special-command dispatcher in anti-slop campaign B-E20ai (the
 * B-E20af residual inventory): the selector 16-17 family guards for
 * terminal owner release and expired terminal assurance preparation,
 * completing the dispatcher guard family (0-17) started in B-E20ab.
 * Each checks the selector position, the literal true signal and the
 * conflict options - both run-cli-options contracts declare conflicts -
 * in legacy order and rejects with the legacy signal message exactly as
 * legacy did. The outer dispatcher assembly (the hasRunSpecialSelector
 * block and the dispatch) stays in bin; with guards 16-17 migrated the
 * family is complete (0-17) and the bin hasRunSpecialConflict helper was
 * contract-deleted as dead. The selector
 * constant and the conflict option list keep their bin ownership per the
 * B-E20z requireOption precedent: the dispatcher reads them from the
 * run-cli-options declarations at the legacy position and passes them as
 * explicit parameters, following the migrated signal-guard family
 * (B-E20ab/B-E20ad/B-E20ae/B-E20af). Each guard runs before its dispatch
 * and before every tier parse (B-E7 intact).
 *
 * Schema decision: schemas/ carries no dispatcher argv schema, so the
 * guards stay code-only per the campaign precedent and no mirror schema
 * is authored.
 */

/** Legacy bin inline terminal-owner-release dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy signal message. */
export function assertTerminalOwnerReleaseSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Terminal owner release requires its exact separate signal');
}

/** Legacy bin inline expired-terminal-assurance dispatcher signal guard verbatim: selector position, literal true signal and conflict options in legacy order; rejects with the legacy signal message. */
export function assertPrepareExpiredTerminalAssuranceSignal(
  args: readonly string[],
  selector: string | undefined,
  conflicts: readonly string[],
): void {
  if (args[0] !== selector || args[1] !== 'true' || conflicts.some((option) => args.includes(option)))
    throw Error('Expired terminal assurance requires its exact separate signal');
}
