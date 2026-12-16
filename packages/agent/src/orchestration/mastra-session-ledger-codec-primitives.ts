/**
 * Leaf home for the Mastra session ledger codec parse primitives (SCC
 * strangler segment 8a-3 dep-blocker inventory, lane B-E20bz44):
 * exactKeys, parseJsonString, parsePositiveSafeInteger and deepFreezeClone
 * moved verbatim from mastra-session-ledger-codec.ts so the codec and future
 * ledger-codec segments import them without new runtime edges. The four
 * functions are mutually independent and leaf-safe: value imports are
 * contracts leaves only (canonical-json-core isPlainRecord at its definition
 * site per the bz33 leaf precedent, predicate-primitives); no ring-member,
 * ledger, ISC, spo, packet, recovery, host-state or tooling edges.
 */
import { isPlainRecord } from '../contracts/canonical-json-core.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';

export function exactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;

  for (const key of required) if (!Object.hasOwn(value, key)) return false;

  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) return false;

  return true;
}

export function parseJsonString(value: unknown, label: string): string {
  if (!isStringValue(value)) throw new Error(`${label} is invalid`);

  return value;
}

export function parsePositiveSafeInteger(value: unknown, label: string): number {
  if (!isNumberValue(value) || !Number.isSafeInteger(value) || value < 1) throw new Error(`${label} is invalid`);

  return value;
}

export function deepFreezeClone<T>(value: T): T {
  if (Array.isArray(value)) {
    const target: unknown[] = [];
    const clone = Object.assign(target, value);

    for (let index = 0; index < target.length; index += 1) target[index] = deepFreezeClone(target[index]);
    Object.freeze(clone);

    return clone;
  }

  if (!isPlainRecord(value)) return value;
  const target: Record<string, unknown> = {};

  Object.setPrototypeOf(target, null);
  const clone = Object.assign(target, value);

  for (const key of Object.keys(value)) target[key] = deepFreezeClone(value[key]);
  Object.freeze(clone);

  return clone;
}
