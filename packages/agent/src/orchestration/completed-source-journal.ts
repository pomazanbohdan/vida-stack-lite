import { canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import type { ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import type { AssignmentAttempt, WorkIdentity, WorkState } from '../host-state-types.js';
import type { SessionBridgeObservation } from './mastra-session-bridge-contract.js';
import type { MastraLedgerItem, MastraSessionLedgerState } from './mastra-session-ledger.js';

export const sameJson = (left: unknown, right: unknown): boolean => canonicalJson(left) === canonicalJson(right);

export const expiredLeaseCompletedReportReason = 'expired_lease_completed_report' as const;

/** The Host-retained outcome for a marked expired-lease report is the unmarked native observation. */
export function sessionJournalRetainedObservation(observation: SessionBridgeObservation): SessionBridgeObservation {
  if (observation.recovery_reason !== expiredLeaseCompletedReportReason) return observation;
  const { recovery_reason: _recoveryReason, ...retained } = observation;

  return retained;
}

type JournalUse = 'settlement' | 'archive';

function matchesHostResult(attempt: AssignmentAttempt, result: SessionBridgeObservation) {
  return attempt.result_digest === canonicalJsonDigest(result) && sameJson(attempt.result, result);
}

function matchesReport(attempt: AssignmentAttempt, observation: SessionBridgeObservation, use: JournalUse) {
  // Only archival rollover accepts an expired report marked in both rows.
  return (
    matchesHostResult(attempt, sessionJournalRetainedObservation(observation)) ||
    (use === 'archive' &&
      observation.recovery_reason === expiredLeaseCompletedReportReason &&
      matchesHostResult(attempt, observation))
  );
}

function matchesReservation(
  work: WorkState,
  item: MastraLedgerItem,
  completed: AssignmentAttempt,
  { receipt }: NonNullable<MastraLedgerItem['host_reservation']>,
) {
  return (
    completed.stage_id === item.request.stage_id &&
    completed.assignment_index === item.request.assignment_index &&
    sameJson(completed.lease, receipt.attempt.lease) &&
    sameJson(receipt.identity, workIdentity(work)) &&
    completed.request_digest === receipt.attempt.request_digest
  );
}

function matchesRetainedResult(work: WorkState, item: MastraLedgerItem, use: JournalUse) {
  const { host_reservation: reservation, observation } = item;

  if (!reservation || observation?.status !== 'reported_complete' || observation.issue_id !== item.issue_id)
    return false;

  const completed = work.execution.assignment_attempts.find(
    (attempt) => attempt.attempt_id === reservation.receipt.attempt.attempt_id,
  );

  return (
    completed?.status === 'completed' &&
    observation.host_attempt_id === completed.attempt_id &&
    matchesReport(completed, observation, use) &&
    matchesReservation(work, item, completed, reservation)
  );
}

export function completedSourceJournalObservationMatches(work: WorkState, item: MastraLedgerItem): boolean {
  return matchesRetainedResult(work, item, 'settlement');
}

function originalWriter(work: WorkState, state: MastraSessionLedgerState) {
  const items = [...state.completed.flatMap((wave) => wave.items), ...state.items];
  const writers = items.filter((item) => item.host_reservation);

  if (
    writers.length !== 1 ||
    work.execution.assignment_attempts.length !== 1 ||
    work.execution.status !== 'suspended' ||
    work.lease !== null ||
    work.lifecycle.phase !== 'PLAN' ||
    state.corrective_execution ||
    work.lifecycle.assurance.correction_count !== 0 ||
    items.some((entry) => entry.issue_id !== null && !entry.observation)
  )
    return undefined;

  return writers[0];
}

function matchesWriterRequest(work: WorkState, state: MastraSessionLedgerState, item: MastraLedgerItem) {
  const { request } = item;

  return (
    request.stage_id === 'develop_task' &&
    request.action_id === item.observation?.action_id &&
    request.run_id === work.execution.run_id &&
    state.run_id === work.execution.run_id &&
    state.work_id === work.binding.lifecycle_work_id &&
    item.issue_id !== null &&
    request.workflow_id === work.binding.workflow_id &&
    request.config_digest === work.binding.config_digest
  );
}

function matchesOriginalScope(work: WorkState, item: MastraLedgerItem, before: ScopedSourceSnapshot) {
  return (
    item.request.scope_digest === before.digest &&
    before.digest === work.binding.work_source_revision &&
    work.lifecycle.source_revision === before.digest &&
    sameJson(
      before.entries.map((e) => e.path),
      [...work.lifecycle.scope.fingerprint_paths].sort(),
    )
  );
}

function assertWriterChanges(
  work: WorkState,
  observation: SessionBridgeObservation,
  before: ScopedSourceSnapshot,
  after: ScopedSourceSnapshot,
) {
  const changes = compareScopedSourceSnapshots(before, after).map((change) => change.path);

  if (
    !changes.length ||
    !sameJson(changes, [...(observation.changed_paths ?? [])].sort()) ||
    !changes.every((path) => work.binding.implementation_paths.includes(path))
  )
    throw Error('writer postimage changes differ from the admitted report');
}

export function writerPostimageEvidence(
  work: WorkState,
  state: MastraSessionLedgerState,
  before: ScopedSourceSnapshot,
) {
  const item = originalWriter(work, state);
  const attempt = work.execution.assignment_attempts[0];
  const after = state.source_scope;

  if (
    !after ||
    !attempt ||
    !item?.observation ||
    !matchesWriterRequest(work, state, item) ||
    !matchesOriginalScope(work, item, before) ||
    !matchesRetainedResult(work, item, 'archive')
  )
    throw Error('writer postimage requires one settled original writer');

  assertWriterChanges(work, item.observation, before, after);

  return { action_id: item.request.action_id, source_digest: after.digest, writer_ticket_id: attempt.lease.ticket_id };
}

export function workIdentity(work: Pick<WorkState, 'binding'>): WorkIdentity {
  const binding = work.binding;

  return {
    repository_id: binding.repository_id ?? '',
    project_ids: [...(binding.project_ids ?? [])],
    integrations_digest: binding.integrations_digest ?? '',
    work_id: work.binding.lifecycle_work_id,
  };
}
