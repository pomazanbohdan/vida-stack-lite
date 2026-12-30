import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { CoordinationClaim, CoordinationLedger, CoordinationTicket } from '../contracts/envelopes.js';
import type { WorkState, WorkIdentity } from '../host-state-types.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { parseSessionBridgeObservation } from './mastra-session-bridge-contract.js';
import { isNumberValue } from '../contracts/predicate-primitives.js';

export function failedPrewriterDecision(
  identity: WorkIdentity,
  attempt: number,
  journal: MastraSessionLedgerState,
  ownership: {
    previousTicket: CoordinationTicket;
    previousClaim: CoordinationClaim;
    ticket: CoordinationTicket;
    claim: CoordinationClaim;
  },
) {
  return (
    'prewriter:' + canonicalJsonDigest({ identity, attempt, journalDigest: canonicalJsonDigest(journal), ownership })
  );
}

const same = (left: unknown, right: unknown) => canonicalJsonDigest(left) === canonicalJsonDigest(right);

function requireRecovery(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`failed prewriter recovery: ${message}`);
}

interface RecoveryInput {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly journal: MastraSessionLedgerState;
  readonly nativeSessionHandle: string;
  readonly now: number;
  readonly leaseState?: 'expired' | 'live';
}

const missingRecovery = 'missing matching expired owner recovery';

function requireRecoveryEdge(
  input: RecoveryInput,
  ticket: CoordinationTicket,
  originalId: string,
  proof: CoordinationLedger['rebinds'],
) {
  const { identity, nativeSessionHandle, now, ledger } = input;
  const edge = proof[0];
  requireRecovery(
    proof.length === 1 &&
      edge?.previous_ticket_id === originalId &&
      edge.work_id === identity.work_id &&
      edge.thread_id === nativeSessionHandle &&
      edge.decided_by === nativeSessionHandle &&
      edge.created_at === ticket.created_at &&
      Date.parse(ticket.created_at) <= now &&
      isNumberValue(edge.to_ledger_revision) &&
      edge.to_ledger_revision <= ledger.revision,
    missingRecovery,
  );

  return edge;
}

function requirePreviousTicket(
  input: RecoveryInput,
  ticket: CoordinationTicket,
  prior: CoordinationTicket | undefined,
  resources: readonly string[],
): asserts prior is CoordinationTicket {
  const { identity, nativeSessionHandle } = input;
  requireRecovery(
    prior?.status === 'read_only' &&
      prior.repository_id === identity.repository_id &&
      same(prior.project_ids, identity.project_ids) &&
      prior.integrations_digest === identity.integrations_digest &&
      prior.thread_id === nativeSessionHandle &&
      prior.work_id === identity.work_id &&
      prior.source_revision === ticket.source_revision &&
      same(prior.exclusive_resources, resources),
    missingRecovery,
  );
}

function requireRecoveredClaim(
  input: RecoveryInput,
  prior: CoordinationTicket,
  retired: readonly CoordinationClaim[],
  resources: readonly string[],
) {
  const { identity, nativeSessionHandle } = input;
  requireRecovery(
    retired.length === 1 &&
      retired[0]?.status === 'recovered' &&
      retired[0].thread_id === nativeSessionHandle &&
      retired[0].work_id === identity.work_id &&
      retired[0].generation === prior.generation &&
      same(retired[0].resources, resources) &&
      same(prior.claim_ids, [retired[0].claim_id]),
    missingRecovery,
  );

  return retired[0];
}

function validateRecoveryOrigin(
  input: RecoveryInput,
  ticket: CoordinationTicket,
  claim: CoordinationClaim,
  originalId: string,
  resources: readonly string[],
): void {
  if (input.leaseState !== 'live') {
    requireRecovery(ticket.ticket_id === originalId, 'not the original admission ticket');

    return;
  }

  const { identity, attempt, journal, ledger } = input;
  const proof = ledger.rebinds.filter((entry) => entry.ticket_id === ticket.ticket_id);
  const prior = ledger.tickets.find((entry) => entry.ticket_id === originalId);
  const retired = ledger.claims.filter((entry) => entry.ticket_id === originalId);
  const edge = requireRecoveryEdge(input, ticket, originalId, proof);
  requireRecovery(
    edge.previous_source_revision === ticket.source_revision &&
      edge.source_revision === ticket.source_revision &&
      same(edge.resources, resources) &&
      same(edge.claimed_resources, resources),
    missingRecovery,
  );
  requirePreviousTicket(input, ticket, prior, resources);
  const previousClaim = requireRecoveredClaim(input, prior, retired, resources);
  requireRecovery(
    edge.decision_pointer ===
      failedPrewriterDecision(identity, attempt, journal, {
        previousTicket: prior,
        previousClaim,
        ticket,
        claim,
      }) &&
      same(edge.retired_claim_ids, [previousClaim.claim_id]) &&
      Date.parse(previousClaim.lease_expires_at) <= Date.parse(ticket.created_at),
    missingRecovery,
  );
}

function isUnstartedIntake(work: WorkState) {
  return (
    work.execution.status === 'active' &&
    work.execution.phase === 'implementation' &&
    work.execution.assignment_attempts.length === 0 &&
    work.lifecycle.phase === 'INTAKE' &&
    work.lifecycle.seal === null &&
    work.lifecycle.assurance.review_generation === 0 &&
    work.lifecycle.assurance.delivery_cycle_id === null
  );
}

function requireRecoveryWork(input: RecoveryInput) {
  const { identity, work, ledger, nativeSessionHandle } = input;
  requireRecovery(
    same(identity, {
      work_id: work.binding.lifecycle_work_id,
      repository_id: work.binding.repository_id,
      project_ids: work.binding.project_ids,
      integrations_digest: work.binding.integrations_digest,
    }) &&
      ledger.workspace_id === work.workspace_id &&
      work.binding.work_source_revision === work.lifecycle.source_revision &&
      work.lease?.thread_id === nativeSessionHandle &&
      isUnstartedIntake(work),
    'original owner, current binding or unstarted readonly work differs',
  );
}

function matchesExecutionLease(input: RecoveryInput, ticket: CoordinationTicket, resources: readonly string[]) {
  const { work, now } = input;

  return (
    ticket.generation === work.lease!.generation &&
    ticket.source_revision === work.binding.work_source_revision &&
    same(ticket.exclusive_resources, resources) &&
    same(ticket.active_resources, resources) &&
    ticket.blocked_resources.length === 0 &&
    ticket.expires_at !== null &&
    (input.leaseState === 'live' ? Date.parse(ticket.expires_at) > now : Date.parse(ticket.expires_at) <= now)
  );
}

function matchesExecutionClaim(
  input: RecoveryInput,
  ticket: CoordinationTicket,
  resources: readonly string[],
  claims: readonly CoordinationClaim[],
) {
  const { identity, nativeSessionHandle } = input;

  return (
    claims.length === 1 &&
    same(ticket.claim_ids, [claims[0]!.claim_id]) &&
    claims[0]!.thread_id === nativeSessionHandle &&
    claims[0]!.work_id === identity.work_id &&
    claims[0]!.generation === ticket.generation &&
    same(claims[0]!.resources, resources) &&
    claims[0]!.lease_expires_at === ticket.expires_at
  );
}

function requireExecutionOwner(input: RecoveryInput, resources: readonly string[]) {
  const { identity, work, ledger, nativeSessionHandle } = input;
  const ticket = ledger.tickets.find((item) => item.ticket_id === work.lease!.ticket_id);
  const claims = ledger.claims.filter((item) => item.ticket_id === work.lease!.ticket_id && item.status === 'active');
  requireRecovery(
    ticket?.status === 'active' &&
      ticket.thread_id === nativeSessionHandle &&
      ticket.work_id === identity.work_id &&
      ticket.repository_id === identity.repository_id &&
      same(ticket.project_ids, identity.project_ids) &&
      ticket.integrations_digest === identity.integrations_digest &&
      matchesExecutionLease(input, ticket, resources) &&
      matchesExecutionClaim(input, ticket, resources, claims),
    'execution-only ticket or claim differs',
  );
  const originalId = 'ticket-' + canonicalJsonDigest({ identity, nativeSessionHandle }).slice(0, 40);
  validateRecoveryOrigin(input, ticket, claims[0]!, originalId, resources);

  return ticket;
}

function requireExclusiveExecution(
  ledger: CoordinationLedger,
  ticket: CoordinationTicket,
  resources: readonly string[],
) {
  requireRecovery(
    !ledger.claims.some(
      (item) =>
        item.ticket_id !== ticket.ticket_id &&
        item.status === 'active' &&
        item.resources.some((resource) => resources.includes(resource)),
    ) &&
      !ledger.tickets.some(
        (item) =>
          item.ticket_id !== ticket.ticket_id &&
          (['active', 'ready_for_handoff', 'blocked'].includes(item.status) ||
            (item.status === 'queued' && item.sequence < ledger.next_sequence)) &&
          item.exclusive_resources.some((resource) => resources.includes(resource)),
      ),
    'foreign owner or earlier FIFO contender conflicts',
  );
}

function hasCompletedPrefix(journal: MastraSessionLedgerState) {
  return (
    journal.completed.length > 0 &&
    journal.completed.every((wave) => wave.items.every((item) => item.observation?.status === 'reported_complete')) &&
    journal.corrective_execution == null &&
    journal.research_wave_exposure === undefined &&
    journal.items.length > 0 &&
    new Set(journal.items.map((item) => item.issue_id)).size === journal.items.length
  );
}

function matchesFailedRequest(input: RecoveryInput, item: MastraSessionLedgerState['items'][number]) {
  const { journal, work } = input;

  return (
    item.request.run_id === journal.run_id &&
    item.request.scope_digest === work.binding.work_source_revision &&
    item.request.config_digest === work.binding.config_digest &&
    item.request.stage_id === 'review_source_prewrite' &&
    item.issue_id !== null &&
    item.host_reservation === undefined &&
    item.research_activation === undefined &&
    item.research_normalization === undefined
  );
}

function requireReadonlyFrontier(input: RecoveryInput) {
  const { identity, attempt, work, journal } = input;
  requireRecovery(
    journal.workspace_id === work.workspace_id &&
      journal.work_id === identity.work_id &&
      journal.attempt === attempt &&
      journal.run_id === work.execution.run_id &&
      journal.step_id !== null &&
      journal.source_scope?.digest === work.binding.work_source_revision &&
      hasCompletedPrefix(journal),
    'same-attempt readonly frontier or completed prefix differs',
  );
}

function requireFailedCohort(input: RecoveryInput) {
  requireReadonlyFrontier(input);

  for (const item of input.journal.items) {
    const observation = item.observation && parseSessionBridgeObservation(item.observation);
    requireRecovery(
      matchesFailedRequest(input, item) &&
        observation?.status === 'reported_failed' &&
        observation.action_id === item.request.action_id &&
        observation.issue_id === item.issue_id &&
        observation.output_digest === canonicalJsonDigest(observation.summary),
      'failed cohort contains an unknown, changed or reserved action',
    );
  }
}

/** Validate the finite known-failed readonly case. This neither writes nor grants rights. */
export function validateFailedPrewriterRecoveryBasis(input: RecoveryInput): void {
  const { now, identity, ledger } = input;
  requireRecovery(Number.isFinite(now), 'observation time invalid');
  requireRecoveryWork(input);
  const resources = ['execution:' + identity.work_id];
  const ticket = requireExecutionOwner(input, resources);
  requireExclusiveExecution(ledger, ticket, resources);
  requireFailedCohort(input);
}
