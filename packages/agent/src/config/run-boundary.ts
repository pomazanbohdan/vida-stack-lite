/**
 * Typed boundary parsers for bin/run.ts JSON intake helpers (anti-slop
 * campaign B-E8). Extracted from bin/run.ts so the CLI entrypoint no longer
 * defines open-ended parse helpers inline; behavior is preserved byte-exactly
 * (JSON.parse failures propagate uncaught, as the legacy helpers did).
 * bin/run.ts loads this module via its dynamic-import pattern (after the
 * --help fast path), so static imports here stay out of the help path.
 */
import { structuredJsonValue, type CanonicalJsonValue } from '../contracts/canonical-json-core.js';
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
