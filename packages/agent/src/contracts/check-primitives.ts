import { createHash } from 'node:crypto';

/**
 * One implementation per digest and version rule. Depends on Node only, so bootstrap
 * scripts can load it before dependencies are installed.
 */

/** Lowercase SHA-256 in hexadecimal. */
export const SHA256_HEX = /^[a-f0-9]{64}$/;

export function sha256Hex(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Release version without leading zeros. */
export const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Weaker variant: leading zeros pass. Kept apart so that existing admission does not change. */
export const LOOSE_VERSION = /^\d+\.\d+\.\d+$/;

/** STABLE_VERSION components; a component outside the safe integer range is refused. */
export function stableVersionParts(value: string): [number, number, number] | null {
  if (!STABLE_VERSION.test(value)) return null;
  const [major, minor, patch] = value.split('.').map(Number);
  const parts: [number, number, number] = [Number(major), Number(minor), Number(patch)];

  return parts.every(Number.isSafeInteger) ? parts : null;
}
