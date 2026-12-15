import { canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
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
  const reservation = item.host_reservation,
    observation = item.observation,
    retained = observation ? sessionJournalRetainedObservation(observation) : null;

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

export function workIdentity(work: Pick<WorkState, 'binding'>): WorkIdentity {
  const binding = work.binding;

  return {
    repository_id: binding.repository_id ?? '',
    project_ids: [...(binding.project_ids ?? [])],
    integrations_digest: binding.integrations_digest ?? '',
    work_id: work.binding.lifecycle_work_id,
  };
}
