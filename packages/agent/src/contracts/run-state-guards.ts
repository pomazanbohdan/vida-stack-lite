import type { StateVersion, WorkIdentity } from '../host-state.js';
import { hasExactKeys, isStringArrayValue, isStringValue } from './predicate-primitives.js';
import { hasUncheckedStateVersionFields } from './check-primitives.js';

// StateVersion and work identity guards shared by the run request guards.

export function isStateVersion(value: unknown): value is StateVersion {
  return hasExactKeys(value, ['revision', 'digest']) && hasUncheckedStateVersionFields(value);
}

export function isWorkIdentity(value: unknown): value is WorkIdentity {
  return (
    hasExactKeys(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id']) &&
    isStringValue(value.repository_id) &&
    isStringArrayValue(value.project_ids) &&
    isStringValue(value.integrations_digest) &&
    isStringValue(value.work_id)
  );
}
