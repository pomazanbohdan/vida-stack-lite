import type { StateVersion, WorkIdentity } from '../src/host-state.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function exactKeys<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
  return isRecord(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

export function isWorkIdentity(value: unknown): value is WorkIdentity {
  return (
    exactKeys(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id']) &&
    typeof value.repository_id === 'string' &&
    isStringArray(value.project_ids) &&
    typeof value.integrations_digest === 'string' &&
    typeof value.work_id === 'string'
  );
}

export function isStateVersion(value: unknown): value is StateVersion {
  return exactKeys(value, ['revision', 'digest']) && typeof value.revision === 'number' && isString(value.digest);
}
