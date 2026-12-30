import z from 'zod';
import { isCurrentLocalSourceAuthorizationReference } from './local-source-authorization-reference.js';
import { loadRuntimeConfig, runtimeConfigDigest } from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { computeEdictumWorkflowApprovalEvidenceDigest } from '../governance/edictum-boundary.js';
import {
  canonicalHostSourceWriteApproval,
  type HostStateSnapshot,
  type HostStateStore,
  type WorkflowAttemptApprovalRequest,
  type WorkflowAttemptApprovalVerifier,
} from '../host-state.js';
import { sessionBridgeRunId } from './mastra-session-bridge-contract.js';
import {
  produceSourceWritePreflightApproval,
  type SourceWritePreflightContextResolver,
} from './source-preflight-operations.js';
import {
  acceptedSourceAuthorizationRevision,
  readInitialSourceContinuationLineageView,
} from './admitted-development-packet.js';
import {
  hasFreshCorrectiveGeneration,
  historicalCorrectiveAuthorizationConfigMatches,
} from './historical-corrective-rebind.js';
import { SHA256_HEX, sha256Hex } from '../contracts/check-primitives.js';

const authorizationSchema = z
  .object({
    schema: z.literal('LocalSourceWriteAuthorization/v1'),
    action: z.literal('source.write'),
    user_instruction_ref: z.string().min(1).max(512),
    work_id: z.string().min(1).max(256),
    attempt: z.number().int().positive(),
    scope_digest: z.string().regex(SHA256_HEX),
    config_digest: z.string().regex(SHA256_HEX),
    workflow_id: z.string().min(1).max(256),
    stage_ids: z.array(z.string().min(1)).min(1).max(64),
    implementation_paths: z.array(z.string().min(1)).min(1).max(512),
    native_session_handle: z.string().min(1).max(256),
  })
  .strict();

export type LocalSourceWriteAuthorization = z.infer<typeof authorizationSchema>;

export function readLocalSourceWriteAuthorization(repositoryRoot: string, relativePath: string) {
  const bytes = requireSafeRepositoryAccess(repositoryRoot).readBytes(relativePath, 'local source authorization');

  if (bytes.length > 32768) throw new Error('local source authorization exceeds the bounded artifact size');
  const authorization = authorizationSchema.parse(JSON.parse(bytes.toString('utf8')));

  return { authorization, sha256: sha256Hex(bytes) };
}

function activeApprovalExpiry(current: HostStateSnapshot, request: WorkflowAttemptApprovalRequest): number | null {
  const ticket = current.ledger?.tickets.find((item) => item.ticket_id === request.lease.ticket_id);

  const claim = current.ledger?.claims.find(
    (item) =>
      item.ticket_id === request.lease.ticket_id &&
      item.thread_id === request.lease.thread_id &&
      item.status === 'active',
  );

  const expiresAt = Math.min(
    Date.parse(ticket?.expires_at ?? ''),
    Date.parse(claim?.lease_expires_at ?? ''),
    Date.now() + 300000,
  );

  if (!ticket || ticket.status !== 'active' || !claim || !Number.isFinite(expiresAt) || expiresAt <= Date.now())
    return null;

  return expiresAt;
}

type SourceWork = NonNullable<HostStateSnapshot['work']>;

type ApprovalRequest = WorkflowAttemptApprovalRequest;

const principal = 'trusted-local-session-source-write';

function matchesActiveWork(work: SourceWork, request: ApprovalRequest) {
  return (
    Boolean(work.lease) &&
    work.execution.status === 'active' &&
    work.binding.config_digest === request.config_digest &&
    work.binding.workflow_id === request.workflow_id &&
    canonicalJsonDigest(work.lease) === canonicalJsonDigest(request.lease)
  );
}

function matchesSession(work: SourceWork, request: ApprovalRequest, handle: string) {
  if (handle === request.lease.thread_id) return true;

  return work.execution.assignment_attempts.some(
    (entry) =>
      entry.status === 'no_effect' &&
      entry.lease.thread_id === handle &&
      canonicalJsonDigest(entry.reconciliation?.retry_lease) === canonicalJsonDigest(request.lease),
  );
}

function matchesRun(
  work: SourceWork,
  workspaceId: HostStateStore['workspaceId'],
  authorization: LocalSourceWriteAuthorization,
) {
  return (
    work.execution.run_id ===
    sessionBridgeRunId(
      workspaceId,
      {
        work_id: authorization.work_id,
        attempt: authorization.attempt,
        scope_digest: authorization.scope_digest,
      },
      authorization.workflow_id,
    )
  );
}

function readBoundAuthorization(
  repositoryRoot: string,
  work: SourceWork,
  journal: ReturnType<HostStateStore['readWorkSessionJournal']>,
  initialContinuation: ReturnType<typeof readInitialSourceContinuationLineageView> | null,
) {
  const references = work.lifecycle.references.filter(isCurrentLocalSourceAuthorizationReference);

  if (references.length !== 1) return null;
  const reference = references[0]!;

  try {
    const authorizationSourceRevision = acceptedSourceAuthorizationRevision(
      work,
      journal?.state,
      reference,
      initialContinuation,
    );

    if (reference.scope_id !== work.binding.scope_id || reference.source_revision !== authorizationSourceRevision)
      return null;
    const { authorization, sha256 } = readLocalSourceWriteAuthorization(repositoryRoot, reference.path);

    if (
      sha256 !== reference.sha256 ||
      authorization.scope_digest !== authorizationSourceRevision ||
      reference.record_id !== authorization.user_instruction_ref ||
      reference.principal !== 'local-session:' + canonicalJsonDigest(authorization.native_session_handle)
    )
      return null;

    return { authorization, sha256 };
  } catch {
    return null;
  }
}

export function hasConflictingSourceContinuations(
  initial: ReturnType<typeof readInitialSourceContinuationLineageView>,
  successor: ReturnType<HostStateStore['readHistoricalCorrectiveSuccessor']>,
  configured: ReturnType<HostStateStore['readConfiguredFrontierRecoveryView']>,
): boolean {
  return [initial, successor, configured].filter(Boolean).length > 1;
}

function readApprovalLineage(store: HostStateStore, request: ApprovalRequest) {
  const journal = store.readWorkSessionJournal(request.identity);

  const initialContinuation = journal
    ? readInitialSourceContinuationLineageView(store, request.identity, journal.attempt)
    : null;

  let successorReceipt: ReturnType<HostStateStore['readHistoricalCorrectiveSuccessor']>;

  try {
    successorReceipt = journal ? store.readHistoricalCorrectiveSuccessor(request.identity, journal.attempt) : null;

    const configured =
      journal && (initialContinuation || successorReceipt)
        ? store.readConfiguredFrontierRecoveryView(request.identity, journal.attempt)
        : null;

    if (hasConflictingSourceContinuations(initialContinuation, successorReceipt, configured)) return null;
  } catch {
    return null;
  }

  return { journal, initialContinuation, successorReceipt };
}

function matchesSourceRequest(
  work: SourceWork,
  request: ApprovalRequest,
  authorization: LocalSourceWriteAuthorization,
) {
  return (
    authorization.work_id === request.identity.work_id &&
    authorization.workflow_id === request.workflow_id &&
    authorization.stage_ids.includes(request.stage_id) &&
    matchesSession(work, request, authorization.native_session_handle) &&
    canonicalJsonDigest([...authorization.implementation_paths].sort()) ===
      canonicalJsonDigest([...work.binding.implementation_paths].sort())
  );
}

function authorizedSourceDigest(
  repositoryRoot: string,
  store: HostStateStore,
  work: SourceWork,
  request: ApprovalRequest,
) {
  const lineage = readApprovalLineage(store, request);

  if (!lineage) return null;
  const { journal, initialContinuation, successorReceipt } = lineage;
  const bound = readBoundAuthorization(repositoryRoot, work, journal, initialContinuation);

  if (!bound) return null;
  const { authorization, sha256 } = bound;

  const authorizationConfigMatches = historicalCorrectiveAuthorizationConfigMatches({
    receipt: successorReceipt,
    identity: request.identity,
    attempt: journal?.attempt ?? authorization.attempt,
    work,
    authorization,
    currentConfigDigest: request.config_digest,
    correctionAuthorized: journal !== null && hasFreshCorrectiveGeneration(work, journal.state, successorReceipt),
  });

  if (
    !authorizationConfigMatches ||
    !matchesSourceRequest(work, request, authorization) ||
    (journal !== null && authorization.attempt !== journal.attempt) ||
    !matchesRun(work, store.workspaceId, authorization)
  )
    return null;

  return sha256;
}

function permitsSourceAssignment(repositoryRoot: string, request: ApprovalRequest) {
  const config = loadRuntimeConfig(repositoryRoot);

  if (runtimeConfigDigest(config) !== request.config_digest) return false;
  const stage = config.workflows[request.workflow_id]?.stages.find((item) => item.id === request.stage_id);
  const assignment = stage?.assignments[request.assignment_index];

  return !!assignment && config.agents.profiles[assignment.profile]?.mutation_scope === 'repository_source';
}

function approvalReceipt(request: ApprovalRequest, sha256: string, expiresAt: number) {
  const unsigned = {
    schema: 'EdictumWorkflowApproval/v1' as const,
    stage_id: request.stage_id,
    approval_id: 'local-' + canonicalJsonDigest({ sha256, operation: request.operation_hash }),
    approver: principal,
    operation_hash: request.operation_hash,
    tenant: request.identity.repository_id,
    project: request.identity.project_ids[0]!,
    approved_at: new Date().toISOString(),
    expires_at: new Date(expiresAt).toISOString(),
  };

  return { ...unsigned, evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) };
}

/** Check a trusted local controller's scoped cooperative declaration.
 * The controller establishes user authorization in the current conversation;
 * this verifier checks binding consistency, not human-directive authenticity.
 */
export function createLocalSourceWriteApprovalVerifier(
  repositoryRoot: string,
  getStore: () => HostStateStore,
  resolvePreflightContext: SourceWritePreflightContextResolver,
): WorkflowAttemptApprovalVerifier {
  return {
    principal,
    verify: async (request) => {
      if (request.action !== 'source.write') return null;
      const store = getStore();
      const current = store.readHostStateSnapshot(request.identity);
      const work = current.work;

      if (!work || !matchesActiveWork(work, request)) return null;
      const sha256 = authorizedSourceDigest(repositoryRoot, store, work, request);

      if (!sha256 || !permitsSourceAssignment(repositoryRoot, request)) return null;
      const expiresAt = activeApprovalExpiry(current, request);

      if (expiresAt === null) return null;
      const receipt = approvalReceipt(request, sha256, expiresAt);

      return verifyPreflight(repositoryRoot, store, resolvePreflightContext, request, current, receipt);
    },
  };
}

async function verifyPreflight(
  repositoryRoot: string,
  store: HostStateStore,
  resolvePreflightContext: SourceWritePreflightContextResolver,
  request: ApprovalRequest,
  current: HostStateSnapshot,
  receipt: ReturnType<typeof approvalReceipt>,
) {
  const hostApproval = canonicalHostSourceWriteApproval(request, principal, receipt);

  try {
    const context = await resolvePreflightContext(request, current);

    if (!context || canonicalJsonDigest(context.hostSnapshot) !== canonicalJsonDigest(current)) return null;
    await produceSourceWritePreflightApproval({
      repositoryRoot,
      context,
      request,
      hostApprovalPrincipal: principal,
      hostApproval,
    });
    const latest = store.readHostStateSnapshot(request.identity);

    if (canonicalJsonDigest(latest) !== canonicalJsonDigest(current)) return null;

    return receipt;
  } catch {
    return null;
  }
}
