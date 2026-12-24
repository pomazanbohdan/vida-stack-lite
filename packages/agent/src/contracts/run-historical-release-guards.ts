// Request shapes and evidence guards for historical owner release.

import { isBooleanValue, isNumberValue, isStringValue, hasExactKeys } from './predicate-primitives.js';
import { SHA256_HEX } from './check-primitives.js';
import { isRecord } from './forward-controller-values.js';
import { isStateVersion, isWorkIdentity } from './run-state-guards.js';
import { isNonEmptyArray } from './run-recovery-guards.js';
import { isUnknownArray } from './run-stage-predicates.js';

type WorkIdentity = import('../host-state.js').WorkIdentity;

type StateVersion = import('../host-state.js').StateVersion;

type CanonicalJsonValue = import('./canonical-json-core.js').CanonicalJsonValue;

type ScopedSourceSnapshot = import('../orchestration/scoped-source-snapshot.js').ScopedSourceSnapshot;

type HistoricalOwnerPredicate =
  | 'completed_readonly'
  | 'unknown_readonly'
  | 'settled_writer_failed_validators'
  | 'unissued_prepared'
  | 'settled_research'
  | 'readonly_bookkeeping';

// Producer: parseHistoricalOwnerReleaseRequest JSON.parses the bounded (64 KiB) safe-repository-access request; every named field is validated by the inspection guard chain, matching the closed-record sibling TerminalOwnerReleaseInspection.
export type HistoricalOwnerReleaseInspection = {
  expectedWork: StateVersion;
  expectedLedger: StateVersion;
  expectedJournal: StateVersion;
  expectedMaintenanceGeneration: number;
  baseline_binding: string;
  receipt_binding: string;
  current_config_binding: string;
  engine_binding: string;
  request_binding: string;
  preimage_binding: string | null;
  nativeSessionHandle: string;
};

export type HistoricalOwnerReleaseRequest = {
  schema: string;
  identity: WorkIdentity;
  attempt: number;
  userRequestPointer: string;
  requestIntent: 'next_work' | 'linked_correction';
  predicate: HistoricalOwnerPredicate;
  preimage_ref?: string;
  inspection?: HistoricalOwnerReleaseInspection;
};

/** @param {unknown} value @returns {value is HistoricalOwnerReleaseInspection} */
function isHistoricalOwnerReleaseInspection(value: unknown): value is HistoricalOwnerReleaseInspection {
  return isHistoricalOwnerReleaseInspectionVersions(value) && isHistoricalOwnerReleaseInspectionBindings(value);
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue>} */
function isHistoricalOwnerReleaseInspectionVersions(value: unknown): value is Record<string, CanonicalJsonValue> {
  return (
    isRecord(value) &&
    isStateVersion(value.expectedWork) &&
    isStateVersion(value.expectedLedger) &&
    isStateVersion(value.expectedJournal) &&
    isNumberValue(value.expectedMaintenanceGeneration)
  );
}

/** @param {unknown} value @returns {value is HistoricalOwnerReleaseInspection} */
function isHistoricalOwnerReleaseInspectionBindings(value: unknown): value is HistoricalOwnerReleaseInspection {
  return (
    isRecord(value) &&
    isStringValue(value.baseline_binding) &&
    isStringValue(value.receipt_binding) &&
    isStringValue(value.current_config_binding) &&
    isStringValue(value.engine_binding) &&
    isStringValue(value.request_binding) &&
    (value.preimage_binding === null || isStringValue(value.preimage_binding)) &&
    isStringValue(value.nativeSessionHandle)
  );
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue>} */
function isHistoricalOwnerReleaseHeader(value: unknown): value is Record<string, CanonicalJsonValue> {
  return isHistoricalOwnerReleaseHeaderIdentity(value) && isHistoricalOwnerReleaseHeaderPredicate(value);
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue>} */
function isHistoricalOwnerReleaseHeaderIdentity(value: unknown): value is Record<string, CanonicalJsonValue> {
  return (
    isRecord(value) &&
    isWorkIdentity(value.identity) &&
    isNumberValue(value.attempt) &&
    isStringValue(value.userRequestPointer)
  );
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue>} */
function isHistoricalOwnerReleaseHeaderPredicate(value: unknown): value is Record<string, CanonicalJsonValue> {
  return (
    isRecord(value) &&
    (value.requestIntent === 'next_work' || value.requestIntent === 'linked_correction') &&
    (value.predicate === 'completed_readonly' ||
      value.predicate === 'unknown_readonly' ||
      value.predicate === 'settled_writer_failed_validators' ||
      value.predicate === 'unissued_prepared' ||
      value.predicate === 'settled_research' ||
      value.predicate === 'readonly_bookkeeping')
  );
}

/** @param {unknown} predicate @param {readonly string[]} predicates @returns {predicate is string} */
function isHistoricalReleasePredicate(predicate: unknown, predicates: readonly string[]): predicate is string {
  return isStringValue(predicate) && predicates.includes(predicate);
}

/** @param {unknown} value @param {string} schema @param {readonly string[]} predicates @param {'inspect' | 'apply'} mode @returns {value is HistoricalOwnerReleaseRequest} */
export function isHistoricalOwnerReleaseRequest(
  value: unknown,
  schema: string,
  predicates: readonly string[],
  mode: 'inspect' | 'apply',
): value is HistoricalOwnerReleaseRequest {
  if (!isHistoricalOwnerReleaseHeader(value)) return false;
  const writer = value.predicate === 'settled_writer_failed_validators';

  const keys = [
    'schema',
    'identity',
    'attempt',
    'userRequestPointer',
    'requestIntent',
    'predicate',
    ...(writer ? ['preimage_ref'] : []),
    ...(mode === 'apply' ? ['inspection'] : []),
  ];

  return (
    hasExactKeys(value, keys) &&
    value.schema === schema &&
    isHistoricalReleasePredicate(value.predicate, predicates) &&
    (!writer || isStringValue(value.preimage_ref)) &&
    (mode === 'inspect' || isHistoricalOwnerReleaseInspection(value.inspection))
  );
}

/** @param {boolean} readonlyBookkeeping @param {boolean} settledResearch @param {boolean} unissuedOwner @returns {{schema: string, predicates: string[]}} */
export function historicalOwnerReleaseContract(
  readonlyBookkeeping: boolean,
  settledResearch: boolean,
  unissuedOwner: boolean,
) {
  return {
    schema: readonlyBookkeeping
      ? 'ReadonlyBookkeepingOwnerReleaseRequest/v1'
      : settledResearch
        ? 'SettledResearchOwnerReleaseRequest/v1'
        : unissuedOwner
          ? 'UnissuedOwnerReleaseRequest/v1'
          : 'HistoricalOwnerReleaseRequest/v1',
    predicates: readonlyBookkeeping
      ? ['readonly_bookkeeping']
      : settledResearch
        ? ['settled_research']
        : unissuedOwner
          ? ['unissued_prepared']
          : ['completed_readonly', 'unknown_readonly', 'settled_writer_failed_validators'],
  };
}

/** @param {'inspect' | 'apply'} mode @param {HistoricalOwnerReleaseInspection | undefined} supplied @param {HistoricalOwnerReleaseInspection} current @returns {HistoricalOwnerReleaseInspection} */
export function historicalReleaseInspection(
  mode: 'inspect' | 'apply',
  supplied: HistoricalOwnerReleaseInspection | undefined,
  current: HistoricalOwnerReleaseInspection,
): HistoricalOwnerReleaseInspection {
  if (mode === 'apply' && supplied) return supplied;

  return current;
}

/** @param {unknown} value @returns {value is {schema: 'VidaAgentRunResult/v1', next_actions: unknown[]}} */
export function isHistoricalRunHistory(
  value: unknown,
): value is { schema: 'VidaAgentRunResult/v1'; next_actions: unknown[] } {
  return isRecord(value) && value.schema === 'VidaAgentRunResult/v1' && isUnknownArray(value.next_actions);
}

/** @param {string} value @returns {value is 'inspect' | 'apply'} */
export function isHistoricalReleaseMode(value: string): value is 'inspect' | 'apply' {
  return value === 'inspect' || value === 'apply';
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue> & {schema: 'ConfiguredContext/v1', digest: string}} */
function isHistoricalConfiguredContext(
  value: unknown,
): value is Record<string, CanonicalJsonValue> & { schema: 'ConfiguredContext/v1'; digest: string } {
  return isRecord(value) && value.schema === 'ConfiguredContext/v1' && isStringValue(value.digest);
}

/** @param {readonly unknown[]} actions @returns {Array<Record<string, CanonicalJsonValue> & {schema: 'ConfiguredContext/v1', digest: string}>} */
export function historicalConfiguredContexts(
  actions: readonly unknown[],
): Array<Record<string, CanonicalJsonValue> & { schema: 'ConfiguredContext/v1'; digest: string }> {
  return actions.flatMap((action) => {
    if (!isRecord(action) || !isHistoricalConfiguredContext(action.configured_context)) return [];

    return [action.configured_context];
  });
}

/** @template T @param {T | undefined} value @returns {T} */
export function requireHistoricalItem<T>(value: T | undefined): T {
  if (value === undefined) throw Error('Historical context history action differs');

  return value;
}

/** @param {unknown} value @param {(candidate: unknown) => candidate is string} relative @returns {value is ScopedSourceSnapshot} */
export function isHistoricalScopedSnapshot(
  value: unknown,
  relative: (candidate: unknown) => candidate is string,
): value is ScopedSourceSnapshot {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['digest', 'entries', 'schema']) ||
    value.schema !== 'ScopedSourceSnapshot/v1'
  )
    return false;

  if (!isNonEmptyArray(value.entries) || value.entries.length > 512) return false;
  let prior;

  for (const raw of value.entries) {
    if (!isHistoricalScopedEntry(raw, relative, prior)) return false;
    prior = raw.path;
  }

  return isStringValue(value.digest);
}

/** @param {unknown} value @param {(candidate: unknown) => candidate is string} relative @param {string | undefined} prior @returns {value is Record<string, CanonicalJsonValue> & {path: string}} */
function isHistoricalScopedEntry(
  value: unknown,
  relative: (candidate: unknown) => candidate is string,
  prior: string | undefined,
): value is Record<string, CanonicalJsonValue> & { path: string } {
  if (!isHistoricalScopedEntryPath(value, relative, prior)) return false;

  if (value.exists) return isHistoricalPresentScopedEntry(value);

  return value.bytes === null && value.sha256 === null;
}

/** @param {unknown} value @param {(candidate: unknown) => candidate is string} relative @param {string | undefined} prior @returns {value is Record<string, CanonicalJsonValue> & {path: string}} */
function isHistoricalScopedEntryPath(
  value: unknown,
  relative: (candidate: unknown) => candidate is string,
  prior: string | undefined,
): value is Record<string, CanonicalJsonValue> & { path: string } {
  return (
    isRecord(value) &&
    hasExactKeys(value, ['bytes', 'exists', 'path', 'sha256']) &&
    relative(value.path) &&
    value.path.length <= 512 &&
    (prior === undefined || prior < value.path) &&
    isBooleanValue(value.exists)
  );
}

/** @param {Record<string, CanonicalJsonValue>} value @returns {boolean} */
function isHistoricalPresentScopedEntry(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    isNumberValue(value.bytes) &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0 &&
    isStringValue(value.sha256) &&
    SHA256_HEX.test(value.sha256)
  );
}
