import type { StateVersion, WorkIdentity } from '../src/host-state.ts';
import { hasExactKeys, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { hasUncheckedStateVersionFields } from '../src/contracts/check-primitives.ts';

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

export function isWorkIdentity(value: unknown): value is WorkIdentity {
  return (
    exactKeys(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id']) &&
    isStringValue(value.repository_id) &&
    isStringArray(value.project_ids) &&
    isStringValue(value.integrations_digest) &&
    isStringValue(value.work_id)
  );
}

export function isStateVersion(value: unknown): value is StateVersion {
  return exactKeys(value, ['revision', 'digest']) && hasUncheckedStateVersionFields(value);
}
