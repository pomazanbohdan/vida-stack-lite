// Shape guards for the recovery-review export and unprepared-work recovery envelope.

import { isBooleanValue, isNumberValue, isStringValue, hasExactKeys } from './predicate-primitives.js';
import { isRecord } from './forward-controller-values.js';
import { isStateVersion, isWorkIdentity } from './run-state-guards.js';

type WorkIdentity = import('../host-state.js').WorkIdentity;

type RecoveryReviewBinding = import('../host-state.js').RecoveryReviewBinding;

type CanonicalJsonValue = import('./canonical-json-core.js').CanonicalJsonValue;

type ScopedSourceSnapshot = import('../orchestration/scoped-source-snapshot.js').ScopedSourceSnapshot;

export type RecoveryReviewExport = Pick<
  RecoveryReviewBinding,
  'identity' | 'attempt' | 'callerSession' | 'controllerId' | 'userInstructionRef'
> & {
  readonly baselinePath: string;
  readonly originalContexts?: unknown;
  readonly request?: RecoveryReviewBinding;
  readonly mode?: 'prepare' | 'begin' | 'complete' | 'inspect' | 'reserve' | 'resume';
  observation?: unknown;
};

/**
 * @param {unknown} value
 * @param {readonly string[]} keys
 * @returns {value is Record<string, CanonicalJsonValue> & {identity: WorkIdentity, attempt: number, baselinePath: string, decisionPointer: string}}
 */
export function isUnpreparedRecoveryEnvelope(
  value: unknown,
  keys: readonly string[],
): value is Record<string, CanonicalJsonValue> & {
  identity: WorkIdentity;
  attempt: number;
  baselinePath: string;
  decisionPointer: string;
} {
  return (
    hasExactKeys(value, keys) &&
    isWorkIdentity(value.identity) &&
    isNumberValue(value.attempt) &&
    isStringValue(value.baselinePath) &&
    isStringValue(value.decisionPointer)
  );
}

/** @template T @param {T | null} operation @returns {T} */
export function requireRecoveryOperation<T>(operation: T | null): T {
  if (operation === null) throw Error('Recovery review operation is unavailable');

  return operation;
}

/** @param {unknown} value @returns {value is ScopedSourceSnapshot['entries'][number]} */
function isScopedSourceEntry(value: unknown): value is ScopedSourceSnapshot['entries'][number] {
  return (
    hasExactKeys(value, ['path', 'exists', 'bytes', 'sha256']) &&
    isStringValue(value.path) &&
    isBooleanValue(value.exists) &&
    (value.bytes === null || isNumberValue(value.bytes)) &&
    (value.sha256 === null || isStringValue(value.sha256))
  );
}

/** @param {unknown} value @returns {value is ScopedSourceSnapshot} */
function isScopedSourceSnapshot(value: unknown): value is ScopedSourceSnapshot {
  return (
    hasExactKeys(value, ['schema', 'entries', 'digest']) &&
    value.schema === 'ScopedSourceSnapshot/v1' &&
    Array.isArray(value.entries) &&
    value.entries.every(isScopedSourceEntry) &&
    isStringValue(value.digest)
  );
}

/** @param {unknown} value @returns {value is RecoveryReviewBinding} */
function isRecoveryReviewBinding(value: unknown): value is RecoveryReviewBinding {
  if (
    !hasExactKeys(value, [
      'identity',
      'attempt',
      'callerSession',
      'controllerId',
      'userInstructionRef',
      'historicalOwner',
      'expectedWork',
      'expectedLedger',
      'expectedJournal',
      'maintenanceGeneration',
      'source',
      'context',
    ])
  )
    return false;
  // SAFETY: the sole producer is recoveryReview's bounded JSON.parse of the caller-history export behind safe repository access, reached via the value.request read in isRecoveryReviewOptionalFields; CanonicalJsonValue is the structural JSON value domain produced by JSON.parse (canonical-json-core.ts), and the hasExactKeys gate cannot narrow to canonical, so assert at this single producer gate for the owner/versions predicates below.
  const record = value as Record<string, CanonicalJsonValue>;

  return (
    isWorkIdentity(record.identity) &&
    isNumberValue(record.attempt) &&
    isRecoveryReviewOwner(record) &&
    isRecoveryReviewVersions(record) &&
    isNumberValue(record.maintenanceGeneration) &&
    isScopedSourceSnapshot(record.source) &&
    isRecord(record.context)
  );
}

/** @param {Record<string, CanonicalJsonValue>} value @returns {boolean} */
function isRecoveryReviewOwner(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    isStringValue(value.callerSession) &&
    isStringValue(value.controllerId) &&
    isStringValue(value.userInstructionRef) &&
    isStringValue(value.historicalOwner)
  );
}

/** @param {Record<string, CanonicalJsonValue>} value @returns {boolean} */
function isRecoveryReviewVersions(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    isStateVersion(value.expectedWork) && isStateVersion(value.expectedLedger) && isStateVersion(value.expectedJournal)
  );
}

/** @param {unknown} value @returns {value is 'prepare' | 'begin' | 'complete' | 'inspect'} */
export function isRecoveryReviewMode(value: string): value is 'prepare' | 'begin' | 'complete' | 'inspect' {
  return value === 'prepare' || value === 'begin' || value === 'complete' || value === 'inspect';
}

/** @param {unknown} value @param {readonly string[]} keys @param {boolean} requestRequired @param {boolean} observationRequired @returns {value is RecoveryReviewExport} */
export function isRecoveryReviewExport(
  value: unknown,
  keys: readonly string[],
  requestRequired: boolean,
  observationRequired: boolean,
): value is RecoveryReviewExport {
  if (!isRecord(value) || !hasExactKeys(value, keys)) return false;
  // SAFETY: recoveryReview JSON.parses the bounded caller-history export behind safe repository access; CanonicalJsonValue is the structural JSON value domain produced by JSON.parse (canonical-json-core.ts), and the isRecord/hasExactKeys gates cannot narrow to canonical, so assert at this single producer gate for the export predicates below.
  const record = value as Record<string, CanonicalJsonValue>;

  if (!isRecoveryReviewExportIdentity(record)) return false;

  return isRecoveryReviewOptionalFields(record, requestRequired, observationRequired);
}

/** @param {Record<string, CanonicalJsonValue>} value @param {boolean} requestRequired @param {boolean} observationRequired @returns {boolean} */
function isRecoveryReviewOptionalFields(
  value: Record<string, CanonicalJsonValue>,
  requestRequired: boolean,
  observationRequired: boolean,
): boolean {
  return (
    (!requestRequired || isRecoveryReviewBinding(value.request)) &&
    (!observationRequired || Boolean(value.observation)) &&
    (!hasRecoveryReviewOriginalContexts(value) || isNonEmptyArray(value.originalContexts)) &&
    (!Object.hasOwn(value, 'request') || isRecoveryReviewBinding(value.request))
  );
}

/** @param {Record<string, CanonicalJsonValue>} value @returns {boolean} */
function isRecoveryReviewExportIdentity(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    isWorkIdentity(value.identity) &&
    isNumberValue(value.attempt) &&
    isStringValue(value.baselinePath) &&
    isStringValue(value.callerSession) &&
    isStringValue(value.controllerId) &&
    isStringValue(value.userInstructionRef)
  );
}

/** @param {unknown} value @returns {boolean} */
export function hasRecoveryReviewOriginalContexts(value: unknown): boolean {
  return isRecord(value) && Object.hasOwn(value, 'originalContexts');
}

/** @param {unknown} value @returns {value is unknown[]} */
export function isNonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0;
}
