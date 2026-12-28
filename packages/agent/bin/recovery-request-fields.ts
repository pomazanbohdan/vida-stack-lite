import path from 'node:path';
import type { StateVersion, WorkIdentity } from '../src/host-state.ts';
import { type CanonicalJsonObject, isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import { isStringArrayValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { hasSafeStateVersionFields } from '../src/contracts/check-primitives.ts';

/** Request checks shared by the failed-prewriter and issued Source recovery commands. */

export function hasExpectedRecoveryEnvelopeKeys(value: unknown, expectedKeys: string): value is CanonicalJsonObject {
  return isPlainRecord(value) && Object.keys(value).sort().join(',') === expectedKeys;
}

export function isRecoveryWorkIdentity(value: unknown): value is WorkIdentity {
  return (
    hasExpectedRecoveryEnvelopeKeys(value, 'integrations_digest,project_ids,repository_id,work_id') &&
    isStringValue(value.repository_id) &&
    isStringArrayValue(value.project_ids) &&
    isStringValue(value.integrations_digest) &&
    isStringValue(value.work_id)
  );
}

/** Any safe-integer revision passes; the positive-revision readers are deliberately separate. */
function isRecoveryStateVersion(value: unknown): value is StateVersion {
  return hasExpectedRecoveryEnvelopeKeys(value, 'digest,revision') && hasSafeStateVersionFields(value);
}

type ApplyVersions = {
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
};

export function hasRecoveryApplyVersions(value: CanonicalJsonObject): value is CanonicalJsonObject & ApplyVersions {
  return (
    isRecoveryStateVersion(value.expectedWork) &&
    isRecoveryStateVersion(value.expectedLedger) &&
    isRecoveryStateVersion(value.expectedJournal) &&
    Number.isSafeInteger(value.expectedMaintenanceGeneration) &&
    Number(value.expectedMaintenanceGeneration) >= 0
  );
}

type RequireRecovery = (condition: boolean, message: string) => asserts condition;

function recoveryOptions(args: readonly string[], requireRecovery: RequireRecovery) {
  requireRecovery(args.length === 6, 'mode, root and request are required');
  const values = new Map<string, string>();

  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    requireRecovery(
      isStringValue(key) && isStringValue(value) && value.length > 0 && !values.has(key),
      'arguments invalid',
    );
    values.set(key, value);
  }

  requireRecovery([...values.keys()].sort().join(',') === '--mode,--project-root,--request', 'argument set invalid');

  return values;
}

export function parseRecoveryArguments(args: readonly string[], requireRecovery: RequireRecovery) {
  const values = recoveryOptions(args, requireRecovery);
  const mode = values.get('--mode');
  const root = values.get('--project-root');
  const requestPath = values.get('--request');
  requireRecovery(mode === 'inspect' || mode === 'apply', 'mode invalid');
  requireRecovery(root !== undefined && path.isAbsolute(root), 'project root invalid');
  requireRecovery(requestPath !== undefined, 'request path invalid');

  return { mode, root, requestPath } as const;
}

export function isRecoveryText(value: unknown, limit: number): value is string {
  return isStringValue(value) && value.length > 0 && value.length <= limit;
}

export function hasRecoveryOwner(value: CanonicalJsonObject): boolean {
  return Number.isSafeInteger(value.attempt) && Number(value.attempt) > 0 && isRecoveryWorkIdentity(value.identity);
}
