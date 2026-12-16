import { sameCoordinationStrings, type CoordinationLedger } from '../contracts/envelopes.js';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';

import { canonicalJsonDigest, freezeJsonValue } from '../contracts/public-ingress.js';
import { runtimeConfigDigest, type AgentRuntimeConfig, type WorkItemSelection } from '../config/runtime-config.js';

import type { LifecycleArtifactReference } from '../lifecycle/lifecycle-state.js';
import type { StateVersion, WorkArtifactReference, WorkState } from '../host-state-types.js';
import type { MastraSessionLedgerState } from './mastra-session-ledger.js';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRequest,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';

import { configuredContextForStage } from './configured-context.js';
import { type SessionBridgeSnapshot } from './mastra-session-bridge.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import { type ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import { sessionActionsForWave } from './session-handoff.js';
import { isInitialSourceContinuationRequest } from './mastra-session-ledger.js';
// Receipt validation leaf (B-E20bz58 SCC segment 8a-3b): the receipt validator,
// serializer, bound and comparable-value helpers moved verbatim to
// initial-source-receipt-validation.ts; this module keeps its validator call
// sites and re-exports the moved surface from the leaf below so its downstream
// importers are untouched.
import {
  isInitialSourceContinuationReceipt,
  receiptByteLimit,
  requireInitial,
  serializeInitialSourceContinuationReceipt,
  validateInitialSourceContinuationReceipt,
  type InitialSourceContinuationReceipt,
  type InitialSourceContinuationRequest,
} from './initial-source-receipt-validation.js';
import { hashPattern as digestPattern } from './host-state-error.js';
import { isStringValue } from '../contracts/predicate-primitives.js';

export { validateInitialSourceContinuationReceipt } from './initial-source-receipt-validation.js';

export type {
  InitialSourceContinuationReceipt,
  InitialSourceContinuationRequest,
} from './initial-source-receipt-validation.js';

export function initialSourceContinuationRecord(receipt: InitialSourceContinuationReceipt) {
  const payload = serializeInitialSourceContinuationReceipt(receipt);

  return { payload, digest: createHash('sha256').update(payload).digest('hex') };
}

export function readInitialSourceContinuationRecord(payload: string, digest: string): InitialSourceContinuationReceipt {
  requireInitial(
    isStringValue(payload) && Buffer.byteLength(payload, 'utf8') <= receiptByteLimit && digestPattern.test(digest),
    'stored receipt record exceeds its bound or has an invalid digest',
  );
  let parsed: unknown;

  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error('initial source continuation: stored receipt JSON is invalid');
  }

  const receipt = validateInitialSourceContinuationReceipt(parsed),
    encoded = initialSourceContinuationRecord(receipt);

  requireInitial(encoded.payload === payload && encoded.digest === digest, 'stored receipt checksum differs');

  return receipt;
}

export function snapshotInitialSourceContinuationReceipt(
  receipt: InitialSourceContinuationReceipt,
): InitialSourceContinuationReceipt {
  const snapshot: unknown = JSON.parse(serializeInitialSourceContinuationReceipt(receipt));
  requireInitial(isInitialSourceContinuationReceipt(snapshot), 'receipt fields are invalid');

  return freezeJsonValue(snapshot);
}

export interface InitialSourceContinuationState {
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly journal: MastraSessionLedgerState;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
  readonly journalVersion: StateVersion;
  readonly maintenanceGeneration: number;
}

export interface InitialSourceContinuationVerifiedCurrent {
  readonly configDigest: string;
  readonly currentRuntimeCodeDigest: string;
  readonly currentSourceScope: ScopedSourceSnapshot;
  readonly sourceAuthorizationReference: LifecycleArtifactReference;
  readonly sourceAuthorizationSha256: string;
  readonly intakeReference: WorkArtifactReference;
  readonly intakeSha256: string;
  readonly priorEngineSnapshot: SessionBridgeSnapshot;
  readonly currentInitialRequest: SessionBridgeRequest;
}

/**
 * Validate only the frozen same-attempt initial frontier. The caller supplies
 * fresh bytes/code snapshots; this function never admits a new Work or issues an action.
 */

export function validateInitialSourceContinuationRequest<Candidate>(
  value: Candidate,
  state: InitialSourceContinuationState,
  config: AgentRuntimeConfig,
): InitialSourceContinuationRequest & Candidate {
  if (!isInitialSourceContinuationRequest(value))
    throw new Error('initial source continuation: request fields are invalid');
  const request = value;
  const { work, ledger, journal } = state;
  const ticket = ledger.tickets.find((entry) => entry.ticket_id === work.lease?.ticket_id);
  const claims = ledger.claims.filter((entry) => entry.ticket_id === ticket?.ticket_id && entry.status === 'active');

  const approvalRefs = work.lifecycle.references.filter(
    (reference) =>
      reference.kind === 'execution_approval' &&
      reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      reference.decision === 'approved' &&
      reference.disposition === 'current',
  );

  requireInitial(
    request.schema === 'InitialSourceContinuationRequest/v1' &&
      request.identity.work_id === work.binding.lifecycle_work_id &&
      request.identity.repository_id === work.binding.repository_id &&
      sameCoordinationStrings(request.identity.project_ids, work.binding.project_ids) &&
      request.identity.integrations_digest === work.binding.integrations_digest &&
      request.attempt === journal.attempt &&
      Number.isSafeInteger(request.attempt) &&
      request.attempt > 0 &&
      request.nativeSessionHandle === work.lease?.thread_id &&
      request.nativeSessionHandle.length > 0 &&
      canonicalJsonDigest(request.expectedWork) === canonicalJsonDigest(state.workVersion) &&
      canonicalJsonDigest(request.expectedLedger) === canonicalJsonDigest(state.ledgerVersion) &&
      canonicalJsonDigest(request.expectedJournal) === canonicalJsonDigest(state.journalVersion) &&
      request.expectedMaintenanceGeneration === state.maintenanceGeneration &&
      Number.isSafeInteger(request.expectedMaintenanceGeneration) &&
      request.expectedMaintenanceGeneration >= 0 &&
      request.configDigest === work.binding.config_digest &&
      request.configDigest === runtimeConfigDigest(config) &&
      digestPattern.test(request.priorRuntimeCodeDigest) &&
      request.priorRuntimeCodeDigest === work.binding.runtime_code_digest &&
      digestPattern.test(request.currentRuntimeCodeDigest) &&
      request.currentSourceScope.entries.map((entry) => entry.path).join('\0') ===
        [...work.lifecycle.scope.allowed_paths].sort().join('\0') &&
      request.authorizedSourceChanges.length > 0 &&
      request.sourceAuthorizationSha256 === request.sourceAuthorizationReference.sha256 &&
      digestPattern.test(request.sourceAuthorizationSha256) &&
      approvalRefs.length === 1 &&
      canonicalJsonDigest(request.sourceAuthorizationReference) === canonicalJsonDigest(approvalRefs[0]) &&
      request.sourceAuthorizationReference.source_revision === work.binding.work_source_revision &&
      request.sourceAuthorizationReference.scope_id === work.binding.scope_id &&
      request.priorEngineSnapshot.run_id === work.execution.run_id &&
      request.currentInitialRequest.workflow_id === work.binding.workflow_id &&
      request.currentInitialRequest.run_id === work.execution.run_id &&
      request.currentInitialRequest.config_digest === request.configDigest &&
      request.currentInitialRequest.scope_digest === request.currentSourceScope.digest &&
      request.currentInitialRequest.wave_index === 0 &&
      state.maintenanceGeneration >= 0,
    'request does not bind the original Work, permission, run, scope or code endpoint',
  );

  requireInitial(
    work.execution.status === 'active' &&
      work.execution.phase === 'implementation' &&
      work.execution.assignment_attempts.length === 0 &&
      work.lifecycle.phase === 'INTAKE' &&
      work.lifecycle.seal === null &&
      work.lifecycle.assurance.review_generation === 0 &&
      work.lifecycle.assurance.delivery_cycle_id === null &&
      work.lease !== null &&
      ticket?.status === 'active' &&
      ticket.thread_id === request.nativeSessionHandle &&
      ticket.generation === work.lease.generation &&
      ticket.generation === ledger.open_generation &&
      ticket.claim_ids.includes(claims[0]!.claim_id) &&
      ticket.expires_at !== null &&
      Date.parse(ticket.expires_at) <= Date.now() &&
      claims.length === 1 &&
      Date.parse(claims[0]!.lease_expires_at) <= Date.now() &&
      ticket.expires_at === claims[0]!.lease_expires_at &&
      sameCoordinationStrings(ticket.active_resources, ticket.exclusive_resources) &&
      ticket.blocked_resources.length === 0 &&
      sameCoordinationStrings(claims[0]!.resources, ticket.active_resources) &&
      claims[0]!.thread_id === request.nativeSessionHandle &&
      claims[0]!.generation === work.lease.generation &&
      sameCoordinationStrings(ticket.exclusive_resources, ['execution:' + request.identity.work_id]) &&
      journal.schema === 'MastraSessionLedger/v1' &&
      journal.workspace_id === work.workspace_id &&
      journal.work_id === request.identity.work_id &&
      journal.run_id === work.execution.run_id &&
      journal.step_id === 'wave-0' &&
      journal.completed.length === 0 &&
      journal.items.length === 1 &&
      journal.research_wave_exposure === undefined &&
      journal.source_scope?.digest === work.binding.work_source_revision &&
      journal.items[0]!.issue_id === null &&
      journal.items[0]!.observation === null &&
      journal.items[0]!.host_reservation === undefined &&
      journal.items[0]!.research_activation === undefined &&
      journal.items[0]!.research_normalization === undefined &&
      canonicalJsonDigest(parseSessionBridgeRequest(request.priorEngineSnapshot.requests[0]!)) ===
        canonicalJsonDigest(parseSessionBridgeRequest(journal.items[0]!.request)) &&
      request.priorEngineSnapshot.observations.length === 0,
    'Work is not the expired, execution-only, unissued first readonly wave',
  );

  const stage = config.workflows[work.binding.workflow_id]?.stages.find(
    (entry) => entry.id === journal.items[0]!.request.stage_id,
  );

  const assignment = stage?.assignments[journal.items[0]!.request.assignment_index];
  const profile = assignment && config.agents.profiles[assignment.profile];
  requireInitial(
    (stage?.kind === 'research' || stage?.kind === 'synthesize') &&
      assignment?.role === journal.items[0]!.request.role &&
      profile?.mutation_scope === 'none' &&
      journal.items[0]!.request.config_digest === request.configDigest &&
      journal.items[0]!.request.scope_digest === work.binding.work_source_revision &&
      journal.items[0]!.request.wave_index === 0 &&
      journal.items[0]!.request.run_id === journal.run_id,
    'initial request is not the configured readonly synthesis action',
  );

  const changes = compareScopedSourceSnapshots(journal.source_scope!, request.currentSourceScope);
  const documentationPaths = new Set(work.lifecycle.scope.documentation_paths);
  requireInitial(
    changes.length === request.authorizedSourceChanges.length &&
      changes.length > 0 &&
      changes.length <= documentationPaths.size &&
      changes.every(
        (change) =>
          documentationPaths.has(change.path) &&
          canonicalJsonDigest(request.authorizedSourceChanges.find((entry) => entry.path === change.path)) ===
            canonicalJsonDigest(change),
      ) &&
      request.currentInitialRequest.action_id !== journal.items[0]!.request.action_id &&
      request.currentInitialRequest.stage_id === journal.items[0]!.request.stage_id &&
      request.currentInitialRequest.role === journal.items[0]!.request.role &&
      !ledger.claims.some(
        (entry) =>
          entry.status === 'active' &&
          entry.ticket_id !== ticket.ticket_id &&
          entry.resources.includes('execution:' + request.identity.work_id),
      ) &&
      !ledger.tickets.some(
        (entry) =>
          entry.status === 'queued' &&
          entry.sequence < ledger.next_sequence &&
          entry.exclusive_resources.includes('execution:' + request.identity.work_id),
      ),
    'Source bridge changed paths, readonly action, ownership or FIFO',
  );

  return request;
}

/** Derive wave-0 again from the retained run identity, unchanged config and current Source digest. */
export function projectCurrentInitialSourceRequest(input: {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly selection: WorkItemSelection;
  readonly workId: string;
  readonly attempt: number;
  readonly workflowId: string;
  readonly runId: string;
  readonly currentSourceScope: ScopedSourceSnapshot;
}): SessionBridgeRequest {
  const context = {
    work_id: input.workId,
    attempt: input.attempt,
    scope_digest: input.currentSourceScope.digest,
  };

  const actions = sessionActionsForWave(input.config, input.selection, context, input.workflowId, 0, []);
  requireInitial(actions.length === 1, 'current config no longer has one initial assignment');
  const action = actions[0]!;

  const request = buildSessionBridgeRequest({
    runId: input.runId,
    workflowId: input.workflowId,
    configDigest: runtimeConfigDigest(input.config),
    context,
    waveIndex: 0,
    action,
    configuredContext: configuredContextForStage(
      input.repositoryRoot,
      input.config,
      input.workflowId,
      action.stage_id,
      context,
    ),
    priorResults: [],
  });

  return parseSessionBridgeRequest(request);
}
