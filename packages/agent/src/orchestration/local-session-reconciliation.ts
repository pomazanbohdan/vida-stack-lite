import z from 'zod';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { AssignmentAttempt, HostStateSnapshot, WorkState } from '../host-state-types.js';
import type {
  ContractReference,
  HostStateStore,
  WorkflowAttemptReconciliationVerifier,
  WorkflowAttemptReconciliationRequest,
} from '../host-state.js';
import type { MastraSessionLedgerSnapshot } from './persistent-session-handoff.js';
import { snapshotAdmittedTaskSources } from './scoped-source-snapshot.js';
import { SHA256_HEX, sha256Hex } from '../contracts/check-primitives.js';

const hash = z.string().regex(SHA256_HEX);

const proofSchema = z
  .object({
    schema: z.literal('LocalSessionNoEffectEvidence/v1'),
    work_id: z.string().min(1).max(256),
    attempt: z.number().int().positive(),
    action_id: hash,
    host_attempt_id: z.string().min(1).max(256),
    request_digest: hash,
    workflow_id: z.string().min(1).max(256),
    config_digest: hash,
    scope_digest: hash,
    source_snapshot_digest: hash,
    native_session_handle: z.string().min(1).max(256),
    successor_session_handle: z.string().min(1).max(256),
    ticket_id: z.string().min(1).max(256),
    lease_generation: z.number().int().positive(),
    // A positive, attributable inspection statement is required. The absence of
    // an issue ID or a file change is not proof that the native action was idle.
    native_inspection_ref: z.string().min(1).max(1024),
    decision_path: z.string().min(1).max(2048),
    inspected_by: z.string().min(1).max(256),
    inspected_at: z.string().datetime(),
    finding: z.literal('confirmed_not_invoked_and_quiescent'),
  })
  .strict();

const decisionSchema = z
  .object({
    schema: z.literal('WorkflowAttemptRecoveryDecision/v1'),
    work_id: z.string().min(1),
    work_item_id: z.string().min(1),
    source_revision: z.string().min(1),
    scope_id: z.string().min(1),
    ac_ids: z.array(z.string().min(1)),
    action_id: hash,
    host_attempt_id: z.string().min(1),
    provider_evidence: z
      .object({ schema: z.literal('LocalSessionNoEffectEvidence/v1'), path: z.string().min(1), sha256: hash })
      .strict(),
    outcome: z.literal('no_effect'),
    retry_lease: z
      .object({ ticket_id: z.string().min(1), thread_id: z.string().min(1), generation: z.number().int().min(2) })
      .strict(),
    decided_by: z.string().min(1),
    decided_at: z.string().datetime(),
    reason: z.string().min(1),
  })
  .strict();

function requireMatchingDecision(
  decision: z.infer<typeof decisionSchema>,
  proof: z.infer<typeof proofSchema>,
  ref: ContractReference,
) {
  if (
    canonicalJsonDigest(decision.provider_evidence) !== canonicalJsonDigest(ref) ||
    decision.action_id !== proof.action_id ||
    decision.host_attempt_id !== proof.host_attempt_id ||
    decision.work_id !== proof.work_id ||
    decision.decided_by !== proof.inspected_by ||
    decision.retry_lease.ticket_id !== proof.ticket_id ||
    decision.retry_lease.thread_id !== proof.successor_session_handle ||
    decision.retry_lease.generation !== proof.lease_generation + 1
  )
    throw new Error('operational recovery decision differs from the inspected no-effect evidence');
}

function readProof(root: string, relativePath: string) {
  const bytes = requireSafeRepositoryAccess(root).readBytes(relativePath, 'local session reconciliation evidence');

  if (bytes.length > 32768) throw new Error('local reconciliation evidence exceeds limit');
  const proof = proofSchema.parse(JSON.parse(bytes.toString('utf8')));

  const ref: ContractReference = {
    schema: proof.schema,
    path: relativePath,
    sha256: sha256Hex(bytes),
  };

  if (proof.decision_path === relativePath) throw new Error('local reconciliation decision must have its own path');

  const decisionBytes = requireSafeRepositoryAccess(root).readBytes(
    proof.decision_path,
    'local session reconciliation decision',
  );

  if (decisionBytes.length > 32768) throw new Error('local reconciliation decision exceeds limit');
  const decision = decisionSchema.parse(JSON.parse(decisionBytes.toString('utf8')));

  const decisionRef: ContractReference = {
    schema: decision.schema,
    path: proof.decision_path,
    sha256: sha256Hex(decisionBytes),
  };

  requireMatchingDecision(decision, proof, ref);

  return { proof, ref, decision, decisionRef };
}

function readLocalAuthorization(root: string, request: WorkflowAttemptReconciliationRequest, work: WorkState) {
  if (
    request.outcome !== 'no_effect' ||
    request.result !== null ||
    !request.decision ||
    request.decision.schema !== 'WorkflowAttemptRecoveryDecision/v1' ||
    request.decision.path === request.providerEvidence.path ||
    request.decision.sha256 === request.providerEvidence.sha256
  )
    return null;
  const registered = work.contracts.decisions.find((entry) => entry.path === request.decision?.path);

  if (registered && canonicalJsonDigest(registered) !== canonicalJsonDigest(request.decision)) return null;

  try {
    return readProof(root, request.providerEvidence.path);
  } catch {
    return null;
  }
}

function hasLiveLease(state: HostStateSnapshot, lease: AssignmentAttempt['lease']) {
  const ticket = state.ledger!.tickets.find((item) => item.ticket_id === lease.ticket_id);

  const claim = state.ledger!.claims.find((item) => item.ticket_id === lease.ticket_id && item.status === 'active');

  return (
    !!ticket &&
    !!claim &&
    ticket.status === 'active' &&
    ticket.expires_at !== null &&
    Date.parse(ticket.expires_at) > Date.now() &&
    Date.parse(claim.lease_expires_at) > Date.now()
  );
}

function matchesAuthorization(
  request: WorkflowAttemptReconciliationRequest,
  work: WorkState,
  attempt: AssignmentAttempt,
  evidence: LocalEvidence,
) {
  const { proof, ref, decision, decisionRef } = evidence;

  return !(
    canonicalJsonDigest(ref) !== canonicalJsonDigest(request.providerEvidence) ||
    canonicalJsonDigest(decisionRef) !== canonicalJsonDigest(request.decision) ||
    !matchesLocalDecision(work, decision) ||
    !matchesLocalAttempt(proof, attempt) ||
    proof.work_id !== request.identity.work_id ||
    proof.workflow_id !== work.binding.workflow_id ||
    proof.config_digest !== work.binding.config_digest ||
    proof.scope_digest !== work.binding.work_source_revision ||
    canonicalJsonDigest(work.lease) !== canonicalJsonDigest(attempt.lease) ||
    canonicalJsonDigest(request.retryLease) !== canonicalJsonDigest(successorLease(attempt, proof))
  );
}

function successorLease(attempt: AssignmentAttempt, proof: LocalEvidence['proof']) {
  return {
    ...attempt.lease,
    thread_id: proof.successor_session_handle,
    generation: attempt.lease.generation + 1,
  };
}

/** Only a current, attributable no-dispatch inspection can authorize a retry fence. */
export function createLocalSessionReconciliationVerifier(root: string): WorkflowAttemptReconciliationVerifier {
  const principal = 'trusted-local-session-no-effect';

  return {
    principal,
    verify: (request, state) => {
      const work = state.work;

      if (!work?.lease || !state.ledger || !hasLiveLease(state, work.lease)) return null;
      const bound = readLocalAuthorization(root, request, work);
      const attempt = work.execution.assignment_attempts.find((item) => item.attempt_id === request.attemptId);

      if (!bound || !attempt || !matchesAuthorization(request, work, attempt, bound)) return null;

      return {
        schema: 'WorkflowAttemptReconciliationAuthorization/v1',
        principal,
        work_binding_digest: canonicalJsonDigest(work.binding),
        work_version: request.expectedWork,
        ledger_version: request.expectedLedger,
        attempt_id: attempt.attempt_id,
        request_digest: attempt.request_digest,
        outcome: 'no_effect',
        result_digest: null,
        provider_evidence: request.providerEvidence,
        decision: request.decision,
        retry_lease: request.retryLease,
      };
    },
  };
}

type LocalEvidence = ReturnType<typeof readProof>;

type LocalRetryInput = {
  root: string;
  proofPath: string;
  store: HostStateStore;
  identity: WorkflowAttemptReconciliationRequest['identity'];
  journal: MastraSessionLedgerSnapshot;
  configDigest: string;
};

function matchesLocalDecision(work: WorkState, decision: LocalEvidence['decision']) {
  return (
    decision.work_item_id === work.binding.provider_work_item_id &&
    decision.source_revision === work.binding.work_source_revision &&
    decision.scope_id === work.binding.scope_id &&
    canonicalJsonDigest([...decision.ac_ids].sort()) === canonicalJsonDigest([...work.binding.ac_ids].sort())
  );
}

function matchesLocalAttempt(proof: LocalEvidence['proof'], attempt: AssignmentAttempt) {
  return (
    proof.host_attempt_id === attempt.attempt_id &&
    proof.native_session_handle === attempt.lease.thread_id &&
    proof.ticket_id === attempt.lease.ticket_id &&
    proof.lease_generation === attempt.lease.generation &&
    proof.request_digest === attempt.request_digest &&
    proof.inspected_by === proof.native_session_handle
  );
}

function requireUnissuedAction(input: LocalRetryInput, attempt: AssignmentAttempt, proof: LocalEvidence['proof']) {
  const item = input.journal.state.items.find((entry) => entry.request.action_id === proof.action_id);

  if (
    !item ||
    item.issue_id !== null ||
    item.observation !== null ||
    item.request.stage_id !== attempt.stage_id ||
    item.request.assignment_index !== attempt.assignment_index
  )
    throw new Error('local no-effect evidence does not bind the unissued host attempt');
}

function requireLocalProof(
  input: LocalRetryInput,
  evidence: LocalEvidence,
  work: WorkState,
  attempt: AssignmentAttempt,
) {
  const { proof, decision } = evidence;
  requireUnissuedAction(input, attempt, proof);

  if (
    proof.work_id !== work.binding.lifecycle_work_id ||
    proof.attempt !== input.journal.state.attempt ||
    proof.workflow_id !== work.binding.workflow_id ||
    proof.config_digest !== input.configDigest ||
    proof.scope_digest !== work.binding.work_source_revision ||
    proof.source_snapshot_digest !== input.journal.state.source_scope?.digest ||
    !matchesLocalAttempt(proof, attempt) ||
    !matchesLocalDecision(work, decision)
  )
    throw new Error('local no-effect evidence does not bind the unissued host attempt');
}

function requireCurrentSources(input: LocalRetryInput, host: HostStateSnapshot) {
  const scoped = input.journal.state.source_scope;

  if (
    !scoped ||
    snapshotAdmittedTaskSources({
      store: input.store,
      host,
      canonicalHostRoot: input.root,
      paths: scoped.entries.map((entry) => entry.path),
      attempt: input.journal.state.attempt,
    }).digest !== scoped.digest
  )
    throw new Error('source scope changed before local no-effect reconciliation');
}

function localRetryContext(input: LocalRetryInput) {
  const evidence = readProof(input.root, input.proofPath);
  const { proof } = evidence;
  const host = input.store.readHostStateSnapshot(input.identity);
  const work = host.work;
  const attempt = work?.execution.assignment_attempts.find((entry) => entry.attempt_id === proof.host_attempt_id);

  if (!work || !attempt || !host.ledger || !host.workVersion || !host.ledgerVersion || !work.lease)
    throw new Error('local no-effect evidence does not bind the unissued host attempt');
  requireLocalProof(input, evidence, work, attempt);
  requireCurrentSources(input, host);

  if (attempt.status !== 'started' && attempt.status !== 'uncertain' && attempt.status !== 'no_effect')
    throw new Error('host attempt is not eligible for no-effect reconciliation');

  const retryLease = successorLease(attempt, proof);

  return { host, attempt, work, evidence, retryLease };
}

function recordedReconciliation(work: WorkState, attempt: AssignmentAttempt) {
  const reconciliation = attempt.reconciliation;

  if (
    !reconciliation ||
    attempt.result !== null ||
    attempt.result_digest !== null ||
    reconciliation.principal !== 'trusted-local-session-no-effect' ||
    reconciliation.attempt_id !== attempt.attempt_id ||
    reconciliation.request_digest !== attempt.request_digest ||
    reconciliation.outcome !== 'no_effect' ||
    reconciliation.result_digest !== null ||
    reconciliation.work_binding_digest !== canonicalJsonDigest(work.binding)
  )
    throw new Error('no-effect attempt was reconciled using different evidence');

  return reconciliation;
}

function requireRecordedDecision(
  work: WorkState,
  attempt: AssignmentAttempt,
  evidence: LocalEvidence,
  lease: AssignmentAttempt['lease'],
) {
  const { decisionRef, ref } = evidence;
  const reconciliation = recordedReconciliation(work, attempt);

  if (
    canonicalJsonDigest(reconciliation.provider_evidence) !== canonicalJsonDigest(ref) ||
    canonicalJsonDigest(reconciliation.decision) !== canonicalJsonDigest(decisionRef) ||
    canonicalJsonDigest(reconciliation.retry_lease) !== canonicalJsonDigest(lease)
  )
    throw new Error('no-effect attempt was reconciled using different evidence');
  const storedDecision = work.contracts.decisions.find((entry) => entry.path === decisionRef.path);

  if (!storedDecision || canonicalJsonDigest(storedDecision) !== canonicalJsonDigest(decisionRef))
    throw new Error('no-effect attempt decision differs from persisted evidence');
}

function requireRetryOwnership(host: HostStateSnapshot, lease: AssignmentAttempt['lease'], denial: string) {
  const ticket = host.ledger!.tickets.find((entry) => entry.ticket_id === lease.ticket_id);

  const claim = host.ledger!.claims.find((entry) => entry.ticket_id === lease.ticket_id && entry.status === 'active');

  if (
    !ticket ||
    !claim ||
    ticket.status !== 'active' ||
    ticket.thread_id !== lease.thread_id ||
    ticket.generation !== lease.generation ||
    claim.thread_id !== lease.thread_id ||
    claim.generation !== lease.generation
  )
    throw new Error(denial);

  return claim;
}

function replayLocalRetry(ctx: ReturnType<typeof localRetryContext>) {
  const { work, host, retryLease, attempt, evidence } = ctx;
  const isOriginalLease = canonicalJsonDigest(work.lease) === canonicalJsonDigest(attempt.lease);
  const isRetryLease = canonicalJsonDigest(work.lease) === canonicalJsonDigest(retryLease);

  if (attempt.status !== 'no_effect') {
    if (!isOriginalLease) throw new Error('cooperative lease changed before local no-effect reconciliation');

    return false;
  }

  requireRecordedDecision(work, attempt, evidence, retryLease);

  if (!isOriginalLease && !isRetryLease) throw new Error('cooperative lease changed before retry fence renewal');

  if (isRetryLease) requireRetryOwnership(host, retryLease, 'cooperative lease differs from completed retry fence');

  return isRetryLease;
}

function renewRetryFence(
  input: LocalRetryInput,
  host: HostStateSnapshot,
  attempt: AssignmentAttempt,
  retryLease: AssignmentAttempt['lease'],
) {
  if (!host.work?.lease || !host.ledger) throw new Error('cooperative lease changed before retry fence renewal');

  if (canonicalJsonDigest(host.work.lease) === canonicalJsonDigest(retryLease)) {
    requireRetryOwnership(host, retryLease, 'cooperative lease differs from completed retry fence');

    return host;
  }

  if (canonicalJsonDigest(host.work.lease) !== canonicalJsonDigest(attempt.lease))
    throw new Error('cooperative lease changed before retry fence renewal');
  const claim = requireRetryOwnership(host, attempt.lease, 'cooperative lease changed before retry fence renewal');

  return input.store.compareAndSwapHostState({
    expectedWork: host.workVersion,
    expectedLedger: host.ledgerVersion,
    expectedMaintenanceGeneration: host.maintenanceGeneration,
    nextWork: {
      ...host.work,
      revision: host.work.revision + 1,
      lifecycle: { ...host.work.lifecycle, revision: host.work.revision + 1 },
      lease: retryLease,
    },
    nextLedger: {
      ...host.ledger,
      revision: host.ledger.revision + 1,
      tickets: host.ledger.tickets.map((entry) =>
        entry.ticket_id === retryLease.ticket_id
          ? { ...entry, thread_id: retryLease.thread_id, generation: retryLease.generation }
          : entry,
      ),
      claims: host.ledger.claims.map((entry) =>
        entry.claim_id === claim.claim_id
          ? {
              ...entry,
              thread_id: retryLease.thread_id,
              generation: retryLease.generation,
              renewed_at: new Date().toISOString(),
            }
          : entry,
      ),
    },
  });
}

export async function reconcileUnissuedLocalSessionAction(input: LocalRetryInput) {
  const ctx = localRetryContext(input);

  if (replayLocalRetry(ctx)) return ctx.host;

  const {
    attempt,
    retryLease,
    evidence: { ref, decisionRef },
  } = ctx;

  let { host } = ctx;

  if (attempt.status !== 'no_effect') {
    await input.store.reconcileWorkflowAttempt({
      identity: input.identity,
      expectedWork: host.workVersion!,
      expectedLedger: host.ledgerVersion!,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      attemptId: attempt.attempt_id,
      outcome: 'no_effect',
      result: null,
      providerEvidence: ref,
      decision: decisionRef,
      retryLease,
    });
    host = input.store.readHostStateSnapshot(input.identity);
  }

  return renewRetryFence(input, host, attempt, retryLease);
}
