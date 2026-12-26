import { canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import type { ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import type { WorkIdentity, WorkState } from '../host-state-types.js';
import type { SessionBridgeObservation } from './mastra-session-bridge-contract.js';
import type { MastraSessionLedgerState } from './mastra-session-ledger.js';

/**
 * Leaf home for completed-source journal matching (SCC strangler segment 1):
 * definitions formerly in mastra-session-ledger.ts, moved verbatim so
 * host-state and peers import them without the ledger runtime edge.
 * The MastraSessionLedgerState reference is type-only.
 */
export const sameJson = (left: unknown, right: unknown): boolean => canonicalJson(left) === canonicalJson(right);

export const expiredLeaseCompletedReportReason = 'expired_lease_completed_report' as const;

/** The Host-retained outcome for a marked expired-lease report is the unmarked native observation. */
export function sessionJournalRetainedObservation(observation: SessionBridgeObservation): SessionBridgeObservation {
  if (observation.recovery_reason !== expiredLeaseCompletedReportReason) return observation;
  const { recovery_reason: _recoveryReason, ...retained } = observation;

  return retained;
}

/** Historical Source success is settled only when the authoritative host retained this exact result. */
export function completedSourceJournalObservationMatches(
  work: WorkState,
  item: MastraSessionLedgerState['items'][number],
): boolean {
  return matchesRetainedResult(
    work,
    item,
    item.observation ? sessionJournalRetainedObservation(item.observation) : null,
  );
}

function matchesRetainedResult(
  work: WorkState,
  item: MastraSessionLedgerState['items'][number],
  retained: SessionBridgeObservation | null,
) {
  const reservation = item.host_reservation,
    observation = item.observation;

  const completed = work.execution.assignment_attempts.find(
    (attempt) => attempt.attempt_id === reservation?.receipt.attempt.attempt_id,
  );

  return Boolean(
    reservation &&
    observation?.status === 'reported_complete' &&
    retained !== null &&
    observation.issue_id === item.issue_id &&
    observation.host_attempt_id === completed?.attempt_id &&
    completed?.status === 'completed' &&
    completed.result_digest === canonicalJsonDigest(retained) &&
    sameJson(completed.result, retained) &&
    completed.stage_id === item.request.stage_id &&
    completed.assignment_index === item.request.assignment_index &&
    sameJson(completed.lease, reservation.receipt.attempt.lease) &&
    sameJson(reservation.receipt.identity, workIdentity(work)) &&
    completed.request_digest === reservation.receipt.attempt.request_digest,
  );
}

/** Archival only. Older expired reports retained the identical marked observation in both rows. */
export function writerPostimageEvidence(
  work: WorkState,
  state: MastraSessionLedgerState,
  before: ScopedSourceSnapshot,
) {
  const items = [...state.completed.flatMap((wave) => wave.items), ...state.items];
  const writers = items.filter((item) => item.host_reservation);
  const item = writers[0];
  const attempt = work.execution.assignment_attempts[0];
  const after = state.source_scope;

  if (
    !after ||
    !attempt ||
    !item?.observation ||
    writers.length !== 1 ||
    work.execution.assignment_attempts.length !== 1 ||
    work.execution.status !== 'suspended' ||
    work.lease !== null ||
    work.lifecycle.phase !== 'PLAN' ||
    state.corrective_execution ||
    work.lifecycle.assurance.correction_count !== 0 ||
    items.some((entry) => entry.issue_id !== null && !entry.observation) ||
    item.request.stage_id !== 'develop_task' ||
    item.request.action_id !== item.observation.action_id ||
    item.request.run_id !== work.execution.run_id ||
    state.run_id !== work.execution.run_id ||
    state.work_id !== work.binding.lifecycle_work_id ||
    item.issue_id === null ||
    item.request.workflow_id !== work.binding.workflow_id ||
    item.request.config_digest !== work.binding.config_digest ||
    item.request.scope_digest !== before.digest ||
    before.digest !== work.binding.work_source_revision ||
    work.lifecycle.source_revision !== before.digest ||
    !sameJson(
      before.entries.map((e) => e.path),
      [...work.lifecycle.scope.fingerprint_paths].sort(),
    ) ||
    !(
      completedSourceJournalObservationMatches(work, item) ||
      (item.observation.recovery_reason === expiredLeaseCompletedReportReason &&
        matchesRetainedResult(work, item, item.observation))
    )
  )
    throw Error('writer postimage requires one settled original writer');

  const changes = compareScopedSourceSnapshots(before, after).map((change) => change.path);

  if (
    !changes.length ||
    !sameJson(changes, [...(item.observation.changed_paths ?? [])].sort()) ||
    !changes.every((path) => work.binding.implementation_paths.includes(path))
  )
    throw Error('writer postimage changes differ from the admitted report');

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
