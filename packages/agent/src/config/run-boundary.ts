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
