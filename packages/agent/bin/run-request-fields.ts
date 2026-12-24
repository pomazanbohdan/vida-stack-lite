import { hasExactKeys, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && isObjectValue(value) && !Array.isArray(value);
}

export function exactKeys<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
  return hasExactKeys(value, keys);
}

export function isString(value: unknown): value is string {
  return isStringValue(value);
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}
