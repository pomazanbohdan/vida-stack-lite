// Request, engine-snapshot and frontier guards for completed read-only release.

import { isNumberValue, isStringValue, isStringArrayValue } from './predicate-primitives.js';
import { isRecord } from './forward-controller-values.js';
import { isStateVersion } from './run-state-guards.js';
import { isUnknownArray } from './run-stage-predicates.js';

type WorkIdentity = import('../host-state.js').WorkIdentity;

type StateVersion = import('../host-state.js').StateVersion;

type CanonicalJsonValue = import('./canonical-json-core.js').CanonicalJsonValue;

type CompletedReadonlyReleaseIdentity = WorkIdentity & { thread_id?: unknown };

type CompletedReadonlyReleaseRequest = {
  schema: 'CompletedReadonlyReleaseRequest/v1';
  workspace_id: string;
  identity: CompletedReadonlyReleaseIdentity;
  attempt: number;
  expectedWork: StateVersion;
  expectedLedger: StateVersion;
  expectedJournal: StateVersion;
  nativeSessionHandle: string;
  userRequestPointer: string;
  requestIntent: 'linked_correction' | 'next_work';
};

export type ReadonlyReleaseEngineSnapshotRow = { workflow_name: string; snapshot: string };

export type ReadonlyReleaseEngineWaveCandidate = { waveIndex: number | null; value: unknown };

type ReadonlyReleaseEngineWave = { waveIndex: number; value: unknown };

type ReadonlyReleaseEngineStepWave = ReadonlyReleaseEngineWave & { value: Record<string, CanonicalJsonValue> };

/** @param {readonly string[]} args @param {number} index @returns {string} */
export function requireReadonlyReleaseArg(args: readonly string[], index: number): string {
  const value = args[index];

  if (value === undefined) throw Error('Readonly release requires mode, exact root and request');

  return value;
}

/** @param {unknown} value @returns {value is CompletedReadonlyReleaseRequest} */
export function isCompletedReadonlyReleaseRequest(value: unknown): value is CompletedReadonlyReleaseRequest {
  return (
    isCompletedReadonlyReleaseContext(value) &&
    isCompletedReadonlyReleaseIdentity(value.identity) &&
    isCompletedReadonlyReleaseCas(value) &&
    isCompletedReadonlyReleaseIntent(value)
  );
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue> & {workspace_id: string, attempt: number}} */
function isCompletedReadonlyReleaseContext(
  value: unknown,
): value is Record<string, CanonicalJsonValue> & { workspace_id: string; attempt: number } {
  return (
    isRecord(value) &&
    value.schema === 'CompletedReadonlyReleaseRequest/v1' &&
    isStringValue(value.workspace_id) &&
    isNumberValue(value.attempt)
  );
}

/** @param {unknown} value @returns {value is CompletedReadonlyReleaseIdentity} */
function isCompletedReadonlyReleaseIdentity(value: unknown): value is CompletedReadonlyReleaseIdentity {
  return (
    isRecord(value) &&
    isStringValue(value.repository_id) &&
    isStringArrayValue(value.project_ids) &&
    isStringValue(value.integrations_digest) &&
    isStringValue(value.work_id)
  );
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue>} */
function isCompletedReadonlyReleaseCas(value: unknown): value is Record<string, CanonicalJsonValue> {
  return (
    isRecord(value) &&
    isStateVersion(value.expectedWork) &&
    isStateVersion(value.expectedLedger) &&
    isStateVersion(value.expectedJournal)
  );
}

/** @param {unknown} value @returns {value is CompletedReadonlyReleaseRequest} */
function isCompletedReadonlyReleaseIntent(value: unknown): value is CompletedReadonlyReleaseRequest {
  return (
    isRecord(value) &&
    isStringValue(value.nativeSessionHandle) &&
    isStringValue(value.userRequestPointer) &&
    (value.requestIntent === 'linked_correction' || value.requestIntent === 'next_work')
  );
}

/** @param {unknown} value @returns {value is ReadonlyReleaseEngineSnapshotRow[]} */
export function isReadonlyReleaseSnapshotRows(value: unknown): value is ReadonlyReleaseEngineSnapshotRow[] {
  return (
    isUnknownArray(value) &&
    value.every((row) => isRecord(row) && isStringValue(row.workflow_name) && isStringValue(row.snapshot))
  );
}

/** @param {ReadonlyReleaseEngineSnapshotRow[]} rows @returns {ReadonlyReleaseEngineSnapshotRow} */
export function requireOnlyReadonlyReleaseSnapshotRow(
  rows: ReadonlyReleaseEngineSnapshotRow[],
): ReadonlyReleaseEngineSnapshotRow {
  if (rows.length !== 1 || !rows[0]) throw Error('Readonly release original engine missing/ambiguous');

  return rows[0];
}

/** @template T @param {readonly T[]} values @returns {T} */
export function requireFirstReadonlyReleaseValue<T>(values: readonly T[]): T {
  const value = values[0];

  if (value === undefined) throw Error('Readonly release actual engine frontier differs');

  return value;
}

export function requireOneReadonlyReleaseMatch<T>(values: readonly T[]): T {
  if (values.length !== 1 || values[0] === undefined) throw Error('Readonly release actual engine completion differs');

  return values[0];
}

type ReadonlyReleaseObservedFrontierEntry = {
  item: {
    issue_id: string | null;
    observation: unknown;
    host_reservation?: unknown;
    research_activation?: unknown;
    research_normalization?: unknown;
  };
  issued: { action_id: string };
  observed: {
    status: string;
    action_id: string;
    issue_id: string;
    output_digest: string;
    summary: string;
  };
};

/** @param {readonly {action_id: string}[]} expected @param {readonly ReadonlyReleaseObservedFrontierEntry[]} journal
 * @param {number} inertCount @param {(left: unknown, right: unknown) => boolean} equal
 * @param {(summary: string) => string} digest
 */
export function assertReadonlyReleaseObservedFrontier(
  expected: readonly { action_id: string }[],
  journal: readonly ReadonlyReleaseObservedFrontierEntry[],
  inertCount: number,
  equal: (left: unknown, right: unknown) => boolean,
  digest: (summary: string) => string,
): void {
  const refuse = () => {
    throw Error('Readonly release actual engine frontier differs');
  };

  const actionIds = journal.map((entry) => entry.issued.action_id),
    issueIds = journal.map((entry) => entry.item.issue_id),
    expectedActionIds = expected.map((entry) => entry.action_id);

  if (
    inertCount !== 0 ||
    expected.length === 0 ||
    journal.length !== expected.length ||
    new Set(expectedActionIds).size !== expectedActionIds.length ||
    new Set(actionIds).size !== actionIds.length ||
    new Set(issueIds).size !== issueIds.length ||
    !equal([...actionIds].sort(), [...expectedActionIds].sort())
  )
    refuse();

  for (const request of expected) {
    const match = requireOneReadonlyReleaseMatch(
      journal.filter((entry) => entry.issued.action_id === request.action_id),
    );

    if (
      !equal(match.issued, request) ||
      match.item.issue_id === null ||
      match.item.observation === null ||
      match.item.observation === undefined ||
      match.item.host_reservation ||
      match.item.research_activation ||
      match.item.research_normalization ||
      match.observed.status !== 'reported_complete' ||
      match.observed.action_id !== request.action_id ||
      match.observed.issue_id !== match.item.issue_id ||
      match.observed.output_digest !== digest(match.observed.summary)
    )
      refuse();
  }
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue> & {context: Record<string, CanonicalJsonValue>}} */
export function isReadonlyReleaseEngineSnapshot(
  value: unknown,
): value is Record<string, CanonicalJsonValue> & { context: Record<string, CanonicalJsonValue> } {
  return isRecord(value) && isRecord(value.context);
}

/** @param {unknown} value @returns {value is ReadonlyReleaseEngineWave} */
export function isReadonlyReleaseEngineWave(value: unknown): value is ReadonlyReleaseEngineWave {
  return isRecord(value) && isNumberValue(value.waveIndex);
}

/** @param {ReadonlyReleaseEngineWave} value @returns {value is ReadonlyReleaseEngineStepWave} */
export function isReadonlyReleaseSuspendedWave(
  value: ReadonlyReleaseEngineWave,
): value is ReadonlyReleaseEngineStepWave {
  return isRecord(value.value) && value.value.status === 'suspended';
}

/** @param {ReadonlyReleaseEngineWave} value @returns {value is ReadonlyReleaseEngineStepWave} */
export function isReadonlyReleaseSuccessfulWave(
  value: ReadonlyReleaseEngineWave,
): value is ReadonlyReleaseEngineStepWave {
  return isRecord(value.value) && value.value.status === 'success';
}

export function parseReadonlyReleaseArray<T>(values: unknown, parse: (value: unknown) => T): T[] {
  if (!isUnknownArray(values)) throw Error('Readonly release actual engine completion differs');

  return values.map((value) => parse(value));
}

/** @param {unknown} value @returns {value is Record<string, CanonicalJsonValue> & {suspendPayload: {requests: unknown[]}}} */
export function isReadonlyReleaseFrontierStep(
  value: unknown,
): value is Record<string, CanonicalJsonValue> & { suspendPayload: { requests: unknown[] } } {
  return (
    isRecord(value) &&
    Object.hasOwn(value, 'payload') &&
    Object.hasOwn(value, 'suspendPayload') &&
    isRecord(value.suspendPayload) &&
    isUnknownArray(value.suspendPayload.requests)
  );
}
