/* oxlint-disable anti-slop/no-runtime-typeof -- primitive bodies; this module depends on Node only. */
import { createHash } from 'node:crypto';

/**
 * One implementation per digest and version rule. Depends on Node only, so bootstrap
 * scripts can load it before dependencies are installed.
 */

export function requireCondition(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Lowercase SHA-256 in hexadecimal. */
export const SHA256_HEX = /^[a-f0-9]{64}$/;

export function sha256Hex(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Release version without leading zeros. */
export const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Weaker variant: leading zeros pass. Kept apart so that existing admission does not change. */
export const LOOSE_VERSION = /^\d+\.\d+\.\d+$/;

/** Risk flags that require the read-only security prewriter. */
export const SECURITY_RISK_FLAGS: readonly string[] = Object.freeze(['security', 'data_loss', 'migration', 'high']);

/*
 * StateVersion field rules. Each caller keeps its own record and key-set check; these only judge
 * `revision` and `digest`. The weaker variants are separate so that existing admission does not change.
 */

type StateVersionFields = { readonly revision: number; readonly digest: string };

type UncheckedStateVersionFields = { readonly revision?: unknown; readonly digest?: unknown };

/** Positive safe-integer revision and a SHA-256 digest. */
export function hasPositiveStateVersionFields(value: UncheckedStateVersionFields): value is StateVersionFields {
  const { revision, digest } = value;

  return (
    Number.isSafeInteger(revision) && Number(revision) > 0 && typeof digest === 'string' && SHA256_HEX.test(digest)
  );
}

/** Weaker: zero and negative safe-integer revisions pass. */
export function hasSafeStateVersionFields(value: UncheckedStateVersionFields): value is StateVersionFields {
  const { revision, digest } = value;

  return Number.isSafeInteger(revision) && typeof digest === 'string' && SHA256_HEX.test(digest);
}

/** Weaker: any safe-integer revision and any string digest. */
export function hasUnhashedStateVersionFields(value: UncheckedStateVersionFields): value is StateVersionFields {
  return Number.isSafeInteger(value.revision) && typeof value.digest === 'string';
}

/** Weakest: any number (NaN, Infinity and fractions included) and any string digest. */
export function hasUncheckedStateVersionFields(value: UncheckedStateVersionFields): value is StateVersionFields {
  return typeof value.revision === 'number' && typeof value.digest === 'string';
}

/** For typed values: the digest is coerced to text as before, not required to be a string. */
export function hasCoercedPositiveStateVersionFields(value: StateVersionFields): boolean {
  return Number.isSafeInteger(value.revision) && value.revision > 0 && SHA256_HEX.test(value.digest);
}

/** Trimmed non-empty text of at most `maximum` units without control characters. */
export function isBoundedText(value: unknown, maximum: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maximum &&
    value.trim() === value &&
    !/\p{Cc}/u.test(value)
  );
}

/** STABLE_VERSION components; a component outside the safe integer range is refused. */
export function stableVersionParts(value: string): [number, number, number] | null {
  if (!STABLE_VERSION.test(value)) return null;
  const [major, minor, patch] = value.split('.').map(Number);
  const parts: [number, number, number] = [Number(major), Number(minor), Number(patch)];

  return parts.every(Number.isSafeInteger) ? parts : null;
}
