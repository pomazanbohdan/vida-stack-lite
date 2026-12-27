import { Buffer } from 'node:buffer';

import { coordinationLedgerDigest, coordinationLedgerJson, type CoordinationLedger } from '../contracts/envelopes.js';
import { canonicalJsonAtDepth, canonicalJsonComponents, isPlainRecord } from '../contracts/canonical-json-core.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { hasEnvelopeKeys, receiptKeys } from './initial-source-envelope-schema.js';
import { initialSourceContinuationReceiptSchema } from './initial-source-receipt-schemas.js';
import { parseSessionBridgeRequest, type SessionBridgeRequest } from './mastra-session-bridge-contract.js';
import type { ScopedSourceChange, ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import type { LifecycleArtifactReference } from '../lifecycle/lifecycle-state.js';
import type { StateVersion, WorkIdentity, WorkState } from '../host-state-types.js';
// MastraSessionLedgerState: the codec leaves and session-engine-snapshot import
// this state type from persistent-session-handoff, which re-exports the ledger
// definition; this leaf follows the same type-only edge (no runtime cycle).
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import type { SessionBridgeSnapshot } from './mastra-session-bridge.js';
import { hashPattern as digestPattern } from './host-state-error.js';

export const receiptByteLimit = 64 * 1024 * 1024;

/** Preserve each retained component's domain bounds and actual envelope depth. */
export function serializeInitialSourceContinuationReceipt(receipt: InitialSourceContinuationReceipt): string {
  canonicalJsonAtDepth(null, 0);
  requireInitial(isPlainRecord(receipt) && hasEnvelopeKeys(receipt, receiptKeys), 'receipt envelope keys differ');

  const payload = canonicalJsonComponents(receipt, 0, (value, at, key) =>
    key === 'prior_ledger' || key === 'successor_ledger'
      ? coordinationLedgerJson(value, at)
      : canonicalJsonAtDepth(value, at),
  );

  requireInitial(Buffer.byteLength(payload, 'utf8') <= receiptByteLimit, 'receipt exceeds its 64 MiB envelope limit');

  return payload;
}

export interface InitialSourceContinuationRequest {
  readonly schema: 'InitialSourceContinuationRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly nativeSessionHandle: string;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly configDigest: string;
  readonly priorRuntimeCodeDigest: string;
  readonly currentRuntimeCodeDigest: string;
  readonly currentSourceScope: ScopedSourceSnapshot;
  readonly authorizedSourceChanges: readonly ScopedSourceChange[];
  readonly sourceAuthorizationReference: LifecycleArtifactReference;
  readonly sourceAuthorizationSha256: string;
  readonly priorEngineSnapshot: SessionBridgeSnapshot;
  readonly currentInitialRequest: SessionBridgeRequest;
}

export interface InitialSourceContinuationReceipt {
  readonly schema: 'InitialSourceContinuationReceipt/v1';
  readonly continuation_id: string;
  readonly request_digest: string;
  readonly request: InitialSourceContinuationRequest;
  readonly prior_work: WorkState;
  readonly prior_ledger: CoordinationLedger;
  readonly prior_journal: MastraSessionLedgerState;
  readonly prior_work_version: StateVersion;
  readonly prior_ledger_version: StateVersion;
  readonly prior_journal_version: StateVersion;
  readonly successor_work: WorkState;
  readonly successor_ledger: CoordinationLedger;
  readonly successor_journal: MastraSessionLedgerState;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly journal_version: StateVersion;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
  readonly status: 'initial_request_ready';
}

type InitialContinuationComparable =
  | WorkIdentity
  | StateVersion
  | WorkState['binding']
  | WorkState['contracts']
  | WorkState['artifacts']
  | WorkState['lifecycle']
  | WorkState['lifecycle']['config_binding']
  | WorkState['lifecycle']['references']
  | WorkState['execution']['assignment_attempts']
  | ScopedSourceSnapshot
  | ScopedSourceChange
  | LifecycleArtifactReference
  | SessionBridgeRequest
  | null
  | undefined;

function sameInitialContinuationValue(
  left: InitialContinuationComparable,
  right: InitialContinuationComparable,
): boolean {
  return canonicalJsonDigest(left) === canonicalJsonDigest(right);
}

export function requireInitial(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error('initial source continuation: ' + message);
}

export function isInitialSourceContinuationReceipt<Candidate>(
  candidate: Candidate,
): candidate is Candidate & InitialSourceContinuationReceipt {
  return initialSourceContinuationReceiptSchema.safeParse(candidate).success;
}

function validReceiptEnvelope(receipt: InitialSourceContinuationReceipt): boolean {
  return (
    receipt.schema === 'InitialSourceContinuationReceipt/v1' &&
    digestPattern.test(receipt.continuation_id) &&
    digestPattern.test(receipt.request_digest) &&
    receipt.request_digest === canonicalJsonDigest(receipt.request) &&
    receipt.rights_granted === false &&
    receipt.accepted_result === false &&
    receipt.runtime_acceptance === false &&
    receipt.status === 'initial_request_ready'
  );
}

function hasOneUnissuedItem(journal: MastraSessionLedgerState): boolean {
  return (
    journal.items.length === 1 &&
    journal.items[0]!.issue_id === null &&
    journal.items[0]!.observation === null &&
    journal.items[0]!.host_reservation === undefined
  );
}

function unissuedJournalTransition(receipt: InitialSourceContinuationReceipt): boolean {
  return (
    receipt.prior_journal.completed.length === 0 &&
    receipt.prior_journal.research_wave_exposure === undefined &&
    receipt.successor_journal.completed.length === 0 &&
    receipt.successor_journal.research_wave_exposure === undefined &&
    hasOneUnissuedItem(receipt.successor_journal) &&
    receipt.successor_journal.items[0]!.request.action_id === receipt.request.currentInitialRequest.action_id
  );
}

function preservesRunAndPermission(receipt: InitialSourceContinuationReceipt): boolean {
  return (
    receipt.successor_work.execution.run_id === receipt.prior_work.execution.run_id &&
    receipt.successor_work.binding.config_digest === receipt.prior_work.binding.config_digest &&
    receipt.successor_work.binding.scope_contract_digest === receipt.prior_work.binding.scope_contract_digest &&
    receipt.successor_work.binding.acceptance_manifest_digest ===
      receipt.prior_work.binding.acceptance_manifest_digest &&
    receipt.successor_work.binding.work_source_revision === receipt.request.currentSourceScope.digest &&
    receipt.successor_work.binding.runtime_code_digest === receipt.request.currentRuntimeCodeDigest &&
    receipt.successor_work.lifecycle.references.some(
      (reference) =>
        canonicalJsonDigest(reference) === canonicalJsonDigest(receipt.request.sourceAuthorizationReference),
    )
  );
}

function continuationEvidence(receipt: InitialSourceContinuationReceipt) {
  const request = receipt.request,
    original = receipt.prior_work,
    successor = receipt.successor_work,
    priorLedger = receipt.prior_ledger,
    successorLedger = receipt.successor_ledger,
    priorJournal = receipt.prior_journal,
    successorJournal = receipt.successor_journal,
    oldTicket = priorLedger.tickets.find((entry) => entry.ticket_id === original.lease?.ticket_id),
    oldClaims = priorLedger.claims.filter(
      (entry) => entry.ticket_id === oldTicket?.ticket_id && entry.status === 'active',
    ),
    successorOldTicket = successorLedger.tickets.find((entry) => entry.ticket_id === oldTicket?.ticket_id),
    newTicket = successorLedger.tickets.find((entry) => entry.ticket_id === successor.lease?.ticket_id),
    newClaims = successorLedger.claims.filter(
      (entry) => entry.ticket_id === newTicket?.ticket_id && entry.status === 'active',
    ),
    rebind = successorLedger.rebinds[priorLedger.rebinds.length],
    changed =
      priorJournal.source_scope && compareScopedSourceSnapshots(priorJournal.source_scope, request.currentSourceScope),
    intakeReferences = original.artifacts.filter(
      (entry) =>
        entry.artifact_id === 'local-session-intake' &&
        entry.schema === 'VidaLocalSessionIntake/v1' &&
        entry.stage_id === 'intake',
    ),
    sourcePermissions = original.lifecycle.references.filter(
      (reference) =>
        reference.kind === 'execution_approval' &&
        reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
        reference.disposition === 'current' &&
        reference.decision === 'approved',
    );

  return {
    receipt,
    request,
    original,
    successor,
    priorLedger,
    successorLedger,
    priorJournal,
    successorJournal,
    oldTicket,
    oldClaims,
    successorOldTicket,
    newTicket,
    newClaims,
    rebind,
    changed,
    intakeReferences,
    sourcePermissions,
  };
}

type ContinuationEvidence = ReturnType<typeof continuationEvidence>;

function matchesRequestedAttempt({ receipt, request, original, priorJournal }: ContinuationEvidence): boolean {
  return (
    sameInitialContinuationValue(request.identity, {
      repository_id: original.binding.repository_id,
      project_ids: original.binding.project_ids,
      integrations_digest: original.binding.integrations_digest,
      work_id: original.binding.lifecycle_work_id,
    }) &&
    request.attempt === priorJournal.attempt &&
    request.nativeSessionHandle === original.lease?.thread_id &&
    request.expectedWork.revision === receipt.prior_work_version.revision &&
    sameInitialContinuationValue(request.expectedWork, receipt.prior_work_version) &&
    sameInitialContinuationValue(request.expectedLedger, receipt.prior_ledger_version) &&
    sameInitialContinuationValue(request.expectedJournal, receipt.prior_journal_version)
  );
}

function matchesPriorVersions({
  receipt,
  request,
  original,
  priorLedger,
  priorJournal,
}: ContinuationEvidence): boolean {
  return (
    original.revision === receipt.prior_work_version.revision &&
    canonicalJsonDigest(original) === receipt.prior_work_version.digest &&
    priorLedger.revision === receipt.prior_ledger_version.revision &&
    coordinationLedgerDigest(priorLedger) === receipt.prior_ledger_version.digest &&
    priorJournal.workspace_id === original.workspace_id &&
    priorJournal.work_id === request.identity.work_id &&
    priorJournal.run_id === original.execution.run_id &&
    canonicalJsonDigest(priorJournal) === receipt.prior_journal_version.digest
  );
}

function matchesSuccessorVersions({
  receipt,
  successor,
  successorLedger,
  successorJournal,
}: ContinuationEvidence): boolean {
  return (
    receipt.work_version.revision === receipt.prior_work_version.revision + 1 &&
    successor.revision === receipt.work_version.revision &&
    successor.lifecycle.revision === successor.revision &&
    canonicalJsonDigest(successor) === receipt.work_version.digest &&
    receipt.ledger_version.revision === receipt.prior_ledger_version.revision + 1 &&
    successorLedger.revision === receipt.ledger_version.revision &&
    coordinationLedgerDigest(successorLedger) === receipt.ledger_version.digest &&
    receipt.journal_version.revision === receipt.prior_journal_version.revision + 1 &&
    canonicalJsonDigest(successorJournal) === receipt.journal_version.digest
  );
}

function preservesWorkContracts({ original, successor, request }: ContinuationEvidence): boolean {
  return (
    successor.workspace_id === original.workspace_id &&
    sameInitialContinuationValue(successor.binding, {
      ...original.binding,
      work_source_revision: request.currentSourceScope.digest,
      runtime_code_digest: request.currentRuntimeCodeDigest,
      runtime_source_revision: request.currentRuntimeCodeDigest,
    }) &&
    sameInitialContinuationValue(successor.contracts, original.contracts) &&
    sameInitialContinuationValue(successor.artifacts, original.artifacts)
  );
}

function preservesLifecycle({ original, successor, request }: ContinuationEvidence): boolean {
  return (
    sameInitialContinuationValue(successor.lifecycle.config_binding, {
      ...original.lifecycle.config_binding,
      runtime_code_digest: request.currentRuntimeCodeDigest,
    }) &&
    sameInitialContinuationValue(successor.lifecycle.references, original.lifecycle.references) &&
    successor.lifecycle.source_revision === request.currentSourceScope.digest &&
    sameInitialContinuationValue(
      {
        ...successor.lifecycle,
        revision: original.lifecycle.revision,
        source_revision: original.lifecycle.source_revision,
        config_binding: original.lifecycle.config_binding,
      },
      original.lifecycle,
    )
  );
}

function preservesExecution({ original, successor }: ContinuationEvidence): boolean {
  return (
    successor.execution.status === original.execution.status &&
    successor.execution.phase === original.execution.phase &&
    successor.execution.input_digest === original.execution.input_digest &&
    sameInitialContinuationValue(successor.execution.assignment_attempts, original.execution.assignment_attempts)
  );
}

function matchesPriorEngine({ priorJournal, request }: ContinuationEvidence): boolean {
  return (
    hasOneUnissuedItem(priorJournal) &&
    canonicalJsonDigest(parseSessionBridgeRequest(priorJournal.items[0]!.request)) ===
      canonicalJsonDigest(parseSessionBridgeRequest(request.priorEngineSnapshot.requests[0]!))
  );
}

function matchesSuccessorJournal({ priorJournal, successorJournal, request }: ContinuationEvidence): boolean {
  return (
    successorJournal.workspace_id === priorJournal.workspace_id &&
    successorJournal.work_id === priorJournal.work_id &&
    successorJournal.attempt === priorJournal.attempt &&
    successorJournal.run_id === priorJournal.run_id &&
    successorJournal.step_id === 'wave-0' &&
    sameInitialContinuationValue(successorJournal.source_scope, request.currentSourceScope) &&
    sameInitialContinuationValue(successorJournal.items[0]!.request, request.currentInitialRequest)
  );
}

function matchesInitialAction({ priorJournal, request, original }: ContinuationEvidence): boolean {
  return (
    request.currentInitialRequest.action_id !== priorJournal.items[0]!.request.action_id &&
    request.currentInitialRequest.run_id === original.execution.run_id &&
    request.currentInitialRequest.config_digest === original.binding.config_digest &&
    request.currentInitialRequest.scope_digest === request.currentSourceScope.digest &&
    request.currentInitialRequest.wave_index === 0
  );
}

function authorizedDocumentationChange({
  changed,
  original,
  request,
  intakeReferences,
  sourcePermissions,
}: ContinuationEvidence): boolean {
  return (
    Boolean(
      changed &&
      changed.length > 0 &&
      changed.length === request.authorizedSourceChanges.length &&
      changed.every(
        (change) =>
          original.lifecycle.scope.documentation_paths.includes(change.path) &&
          sameInitialContinuationValue(
            request.authorizedSourceChanges.find((entry) => entry.path === change.path),
            change,
          ),
      ),
    ) &&
    intakeReferences.length === 1 &&
    sourcePermissions.length === 1 &&
    sameInitialContinuationValue(request.sourceAuthorizationReference, sourcePermissions[0]) &&
    request.sourceAuthorizationSha256 === request.sourceAuthorizationReference.sha256
  );
}

type TicketEvidence = ContinuationEvidence & {
  oldTicket: CoordinationLedger['tickets'][number] & { expires_at: string };
  newTicket: CoordinationLedger['tickets'][number];
};

function matchesPriorLease({ oldTicket, oldClaims, request, original, priorLedger }: TicketEvidence): boolean {
  return (
    oldTicket.status === 'active' &&
    oldTicket.thread_id === request.nativeSessionHandle &&
    oldTicket.source_revision === original.binding.work_source_revision &&
    oldTicket.generation === priorLedger.open_generation &&
    oldClaims.length === 1 &&
    oldClaims[0]!.thread_id === request.nativeSessionHandle &&
    oldClaims[0]!.lease_expires_at === oldTicket.expires_at
  );
}

function matchesSuccessorLease({ newTicket, request, successor }: TicketEvidence): boolean {
  return (
    newTicket.status === 'active' &&
    newTicket.thread_id === request.nativeSessionHandle &&
    newTicket.source_revision === request.currentSourceScope.digest &&
    newTicket.expires_at !== null &&
    newTicket.ticket_id === successor.lease?.ticket_id &&
    newTicket.generation === successor.lease?.generation
  );
}

function transfersExpiredLease({
  oldTicket,
  newTicket,
  newClaims,
  successorOldTicket,
  oldClaims,
  successorLedger,
}: TicketEvidence): boolean {
  return (
    Date.parse(oldTicket.expires_at) <= Date.parse(newTicket.created_at) &&
    newClaims.length === 1 &&
    newClaims[0]!.ticket_id === newTicket.ticket_id &&
    newClaims[0]!.lease_expires_at === newTicket.expires_at &&
    successorOldTicket?.status === 'read_only' &&
    oldClaims.every(
      (claim) => successorLedger.claims.find((entry) => entry.claim_id === claim.claim_id)?.status === 'recovered',
    )
  );
}

function matchesRebind({
  rebind,
  oldTicket,
  newTicket,
  request,
  priorLedger,
  successorLedger,
}: TicketEvidence): boolean {
  return Boolean(
    rebind &&
    rebind.schema === 'CoordinationScopeRebind/v1' &&
    rebind.previous_ticket_id === oldTicket.ticket_id &&
    rebind.previous_source_revision === oldTicket.source_revision &&
    rebind.ticket_id === newTicket.ticket_id &&
    rebind.source_revision === request.currentSourceScope.digest &&
    rebind.work_id === request.identity.work_id &&
    rebind.thread_id === request.nativeSessionHandle &&
    rebind.from_ledger_revision === priorLedger.revision &&
    rebind.to_ledger_revision === successorLedger.revision,
  );
}

function preservesCoordinationOrder({ priorLedger, successorLedger, oldTicket }: TicketEvidence): boolean {
  return (
    priorLedger.open_generation === successorLedger.open_generation &&
    !priorLedger.claims.some(
      (claim) =>
        claim.status === 'active' &&
        claim.ticket_id !== oldTicket.ticket_id &&
        claim.resources.some((resource) => oldTicket.exclusive_resources.includes(resource)),
    ) &&
    !priorLedger.tickets.some(
      (ticket) =>
        ticket.status === 'queued' &&
        ticket.exclusive_resources.some((resource) => oldTicket.exclusive_resources.includes(resource)),
    ) &&
    successorLedger.next_sequence === priorLedger.next_sequence + 1 &&
    successorLedger.tickets.length === priorLedger.tickets.length + 1 &&
    successorLedger.claims.length === priorLedger.claims.length + 1 &&
    successorLedger.rebinds.length === priorLedger.rebinds.length + 1
  );
}

function preservesWorkLineage(evidence: ContinuationEvidence): boolean {
  return (
    matchesRequestedAttempt(evidence) &&
    matchesPriorVersions(evidence) &&
    matchesSuccessorVersions(evidence) &&
    preservesWorkContracts(evidence) &&
    preservesLifecycle(evidence) &&
    preservesExecution(evidence)
  );
}

function hasLeaseTickets(evidence: ContinuationEvidence): evidence is TicketEvidence {
  return evidence.oldTicket !== undefined && evidence.oldTicket.expires_at !== null && evidence.newTicket !== undefined;
}

function preservesCoordination(evidence: ContinuationEvidence): boolean {
  return (
    hasLeaseTickets(evidence) &&
    matchesPriorLease(evidence) &&
    matchesSuccessorLease(evidence) &&
    transfersExpiredLease(evidence) &&
    matchesRebind(evidence) &&
    preservesCoordinationOrder(evidence)
  );
}

/** Receipt validator is used by retained-run readers before accepting old wave-0 input. */
export function validateInitialSourceContinuationReceipt<Candidate>(
  value: Candidate,
): InitialSourceContinuationReceipt & Candidate {
  if (!isInitialSourceContinuationReceipt(value))
    throw new Error('initial source continuation: receipt fields are invalid');
  const receipt = value;
  serializeInitialSourceContinuationReceipt(receipt);
  requireInitial(
    validReceiptEnvelope(receipt) && unissuedJournalTransition(receipt) && preservesRunAndPermission(receipt),
    'receipt changes the original run/contracts/permission or contains an issued action',
  );

  const evidence = continuationEvidence(receipt);
  requireInitial(
    preservesWorkLineage(evidence) &&
      matchesPriorEngine(evidence) &&
      matchesSuccessorJournal(evidence) &&
      matchesInitialAction(evidence) &&
      authorizedDocumentationChange(evidence) &&
      preservesCoordination(evidence),
    'receipt does not preserve the full same-attempt Work, contract, authorization, lease, journal and coordination lineage',
  );

  return receipt;
}
