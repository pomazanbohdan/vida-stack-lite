import type { StateVersion, WorkIdentity } from '../src/host-state.ts';
import { type CanonicalJsonObject, isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import { isStringArrayValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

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
  return (
    hasExpectedRecoveryEnvelopeKeys(value, 'digest,revision') &&
    Number.isSafeInteger(value.revision) &&
    isStringValue(value.digest) &&
    /^[a-f0-9]{64}$/.test(value.digest)
  );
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
