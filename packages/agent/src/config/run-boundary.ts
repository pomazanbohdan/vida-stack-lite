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
import {
  assertCanonicalJsonValue,
  isPlainRecord,
  structuredJsonValue,
  type CanonicalJsonValue,
} from '../contracts/canonical-json-core.js';
import { isRecord } from '../contracts/forward-controller-values.js';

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
