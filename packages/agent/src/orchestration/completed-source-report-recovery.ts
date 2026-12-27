import { canonicalJsonDigest, freezeJsonValue, isPlainRecord } from '../contracts/public-ingress.js';
import { canonicalJsonAtDepth, canonicalJsonComponents } from '../contracts/canonical-json-core.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import { coordinationComponentJson } from '../contracts/envelopes.js';
import { projectQualifiedRuntimeCodeAncestor } from './qualified-runtime-code-continuation.js';
import { validateLifecycleReferencePreservation } from '../lifecycle/lifecycle-state.js';
import type { CoordinationClaim, CoordinationTicket } from '../contracts/envelopes.js';
import type {
  AssignmentAttempt,
  HostStateSnapshot,
  StateVersion,
  WorkIdentity,
  WorkState,
} from '../host-state-types.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import type { WorkflowSessionReservation } from '../runtime-kernel.js';
import type { InitialSourceContinuationReceipt } from './initial-source-receipt-validation.js';
import { validateInitialSourceContinuationReceipt } from './initial-source-receipt-validation.js';
import type { InitialSourceFrontierCodeRebindReceipt } from './initial-source-frontier-code-rebind.js';
import { validateInitialSourceFrontierCodeRebindReceipt } from './initial-source-frontier-code-rebind.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { parseMastraSessionLedgerState } from './mastra-session-ledger-codec.js';
import { parseWorkflowSessionReservationData } from './workflow-session-reservation-contract.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';
import { SHA256_HEX, sha256Hex, hasPositiveStateVersionFields, isBoundedText } from '../contracts/check-primitives.js';

const requestKeys = [
  'schema',
  'identity',
  'attempt',
  'actionId',
  'issueId',
  'hostAttemptId',
  'nativeSessionHandle',
  'leaseGeneration',
  'expectedWork',
  'expectedLedger',
  'expectedJournal',
  'expectedMaintenanceGeneration',
  'initialContinuationId',
  'initialContinuationRequestDigest',
  'frontierReceiptId',
  'frontierRequestDigest',
  'sourceReservationDigest',
  'originalSourceAuthorizationDigest',
  'originalSourceScopeDigest',
  'evolvedJournalSourceScopeDigest',
  'reportId',
  'reportDigest',
  'sourceDiffDigest',
  'reportSourcePaths',
  'nextJournal',
  'sourceSnapshotRef',
  'sourceDiffRef',
  'changedPaths',
  'oldRuntimeCodeDigest',
  'oldRuntimeCodePaths',
  'currentRuntimeCodeDigest',
  'currentRuntimeCodePaths',
  'oldManifestRef',
  'oldManifestDigest',
  'oldInstallRef',
  'currentManifestRef',
  'currentManifestDigest',
  'currentInstallRef',
  'systemUpdateRef',
  'systemUpdateOperationId',
  'nativeSelfAttestationDigest',
  'terminalCallerObservationRef',
  'terminalCommandReceiptRef',
] as const;

const verifiedKeys = [
  'schema',
  'terminal',
  'source',
  'oldRuntime',
  'currentRuntime',
  'systemUpdate',
  'nativeSelfAttestationDigest',
] as const;

const terminalKeys = [
  'ownerId',
  'ownerThreadId',
  'nativeSessionHandle',
  'attempt',
  'actionId',
  'issueId',
  'hostAttemptId',
  'leaseGeneration',
  'quiescent',
  'outcome',
  'callerObservationRef',
  'commandReceiptRef',
  'reportId',
  'reportDigest',
  'sourceDiffDigest',
  'reportSourcePaths',
] as const;

const sourceKeys = [
  'reservationDigest',
  'authorizationDigest',
  'originalScopeDigest',
  'evolvedScopeDigest',
  'snapshotRef',
  'diffRef',
  'changedPaths',
] as const;

const runtimeKeys = ['codeDigest', 'codePaths', 'manifestRef', 'manifestDigest', 'installRef'] as const;
const systemUpdateKeys = ['ref', 'operationId'] as const;

const coordinationTicketKeys = [
  'schema',
  'ticket_id',
  'repository_id',
  'project_ids',
  'integrations_digest',
  'work_id',
  'thread_id',
  'source_revision',
  'generation',
  'sequence',
  'contour_keys',
  'exclusive_resources',
  'status',
  'claim_ids',
  'expires_at',
  'active_resources',
  'blocked_resources',
  'created_at',
] as const;

const coordinationClaimKeys = [
  'schema',
  'claim_id',
  'ticket_id',
  'work_id',
  'thread_id',
  'generation',
  'resources',
  'lease_expires_at',
  'status',
  'created_at',
  'renewed_at',
] as const;

const recordKeys = [
  'schema',
  'identity',
  'attempt',
  'request',
  'request_digest',
  'prior_work',
  'prior_work_version',
  'prior_ledger_version',
  'prior_journal',
  'prior_journal_version',
  'original_reservation',
  'original_source_ticket',
  'original_source_claim',
  'completed_attempt',
  'verified_current',
  'successor_work',
  'work_version',
  'successor_ledger_version',
  'successor_journal',
  'journal_version',
  'execution_ticket',
  'execution_claim',
  'source_write_rights',
  'runtime_acceptance',
  'status',
] as const;

const receiptKeys = [
  'schema',
  'identity',
  'attempt',
  'action_id',
  'issue_id',
  'report_id',
  'request_digest',
  'record_digest',
  'work_version',
  'ledger_version',
  'journal_version',
  'maintenance_generation',
  'status',
  'source_write_rights',
  'runtime_acceptance',
  'record',
] as const;

function requireRecovery(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error('completed Source report recovery: ' + message);
}

function exactKeys(value: unknown, keys: readonly string[]): boolean {
  return (
    isPlainRecord(value) &&
    Reflect.ownKeys(value).length === keys.length &&
    Reflect.ownKeys(value).every((key) => isStringValue(key) && keys.some((expected) => expected === key))
  );
}

function exactDataProperties(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isPlainRecord(value) || !exactKeys(value, keys)) return false;

  return keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    return Boolean(
      descriptor?.enumerable &&
      Object.hasOwn(descriptor, 'value') &&
      descriptor.get === undefined &&
      descriptor.set === undefined,
    );
  });
}

function exactEnvelope(
  value: unknown,
  keys: readonly string[],
  label: string,
): asserts value is Record<string, unknown> {
  requireRecovery(exactKeys(value, keys), `${label} fields differ`);

  requireRecovery(exactDataProperties(value, keys), `${label} fields must be data properties`);
}

function hash(value: unknown): value is string {
  return isStringValue(value) && SHA256_HEX.test(value);
}

function safeInteger(value: unknown): value is number {
  return isNumberValue(value) && Number.isSafeInteger(value);
}

function positiveSafeInteger(value: unknown): value is number {
  return safeInteger(value) && value > 0;
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return safeInteger(value) && value >= 0;
}

function schemaText(value: unknown): value is string {
  return isStringValue(value) && value.length > 0 && value.length <= 2048;
}

function stringList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= 16384 &&
    value.every((entry: unknown) => schemaText(entry)) &&
    new Set(value).size === value.length
  );
}

function timestamp(value: unknown): value is string {
  return (
    isStringValue(value) &&
    /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) &&
    Number.isFinite(Date.parse(value))
  );
}

function stateVersion(value: unknown): value is StateVersion {
  if (!exactDataProperties(value, ['revision', 'digest'])) return false;

  return hasPositiveStateVersionFields(value);
}

function same(left: unknown, right: unknown, encode = canonicalJsonDigest): boolean {
  try {
    return encode(left) === encode(right);
  } catch {
    return false;
  }
}

function validIdentity(value: unknown): value is WorkIdentity {
  if (!exactDataProperties(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id'])) return false;

  const projectIds = value.project_ids;

  if (
    !isBoundedText(value.repository_id, 256) ||
    !Array.isArray(projectIds) ||
    projectIds.length === 0 ||
    projectIds.length > 64
  )
    return false;
  const stringProjectIds = projectIds.filter((item: unknown): item is string => isBoundedText(item, 256));

  return (
    stringProjectIds.length === projectIds.length &&
    same(stringProjectIds, [...new Set(stringProjectIds)].sort()) &&
    hash(value.integrations_digest) &&
    isBoundedText(value.work_id, 256)
  );
}

function validCoordinationTicket(value: unknown): value is CoordinationTicket {
  if (!exactDataProperties(value, coordinationTicketKeys)) return false;

  const validTicketIdentity = () =>
    schemaText(value.ticket_id) &&
    schemaText(value.repository_id) &&
    stringList(value.project_ids) &&
    hash(value.integrations_digest) &&
    schemaText(value.work_id) &&
    schemaText(value.thread_id) &&
    schemaText(value.source_revision);

  const validTicketStatus = () =>
    value.status === 'queued' ||
    value.status === 'active' ||
    value.status === 'ready_for_handoff' ||
    value.status === 'released' ||
    value.status === 'read_only' ||
    value.status === 'blocked';

  const validTicketClaims = () =>
    stringList(value.claim_ids) &&
    (value.expires_at === null || timestamp(value.expires_at)) &&
    stringList(value.active_resources) &&
    stringList(value.blocked_resources) &&
    timestamp(value.created_at);

  return (
    value.schema === 'CoordinationTicket/v1' &&
    validTicketIdentity() &&
    positiveSafeInteger(value.generation) &&
    positiveSafeInteger(value.sequence) &&
    stringList(value.contour_keys) &&
    stringList(value.exclusive_resources) &&
    validTicketStatus() &&
    validTicketClaims()
  );
}

function validCoordinationClaim(value: unknown): value is CoordinationClaim {
  if (!exactDataProperties(value, coordinationClaimKeys)) return false;

  const validClaimIdentity = () =>
    schemaText(value.claim_id) &&
    schemaText(value.ticket_id) &&
    schemaText(value.work_id) &&
    schemaText(value.thread_id) &&
    positiveSafeInteger(value.generation);

  const validClaimStatus = () => {
    return value.status === 'active' || value.status === 'released' || value.status === 'recovered';
  };

  return (
    value.schema === 'WorkstreamClaim/v1' &&
    validClaimIdentity() &&
    stringList(value.resources) &&
    timestamp(value.lease_expires_at) &&
    validClaimStatus() &&
    (value.status !== 'active' || value.resources.length > 0) &&
    timestamp(value.created_at) &&
    timestamp(value.renewed_at)
  );
}

function validRecoveryJournal(
  value: unknown,
  identity: WorkIdentity,
  attempt: number,
): value is MastraSessionLedgerState {
  try {
    const parsed = parseMastraSessionLedgerState(value);

    if (!same(value, parsed)) return false;
    checkJournal(value, identity, attempt);

    return true;
  } catch {
    return false;
  }
}

function canonicalPaths(value: unknown, maximumCount: number): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= maximumCount &&
    value.every(
      (entry) =>
        isStringValue(entry) &&
        entry.length > 0 &&
        entry.length <= 1024 &&
        !entry.includes('\\') &&
        !entry.startsWith('/') &&
        !/\p{Cc}/u.test(entry) &&
        entry.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
    ) &&
    same(
      value,
      [...new Set(value)].sort((left: unknown, right: unknown) =>
        String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0,
      ),
    )
  );
}

function runtimePaths(value: unknown): value is readonly string[] {
  return canonicalPaths(value, 4096);
}

function sourcePaths(value: unknown): value is readonly string[] {
  return canonicalPaths(value, 512);
}

function equalsWorkIdentity(work: WorkState, identity: WorkIdentity): boolean {
  return (
    work.binding.repository_id === identity.repository_id &&
    same(work.binding.project_ids, identity.project_ids) &&
    work.binding.integrations_digest === identity.integrations_digest &&
    work.binding.lifecycle_work_id === identity.work_id
  );
}

function workIdentityCore(work: WorkState) {
  const { revision: _workRevision, lease: _lease, ...result } = work;

  const {
    runtime_code_digest: _bindingCodeDigest,
    runtime_source_revision: _bindingSourceRevision,
    ...binding
  } = work.binding;

  const { revision: _lifecycleRevision, ...lifecycle } = work.lifecycle;
  const { runtime_code_digest: _configCodeDigest, ...config } = work.lifecycle.config_binding;

  return { ...result, binding, lifecycle: { ...lifecycle, config_binding: config } };
}

function recoveryWorkDescendantCore(work: WorkState) {
  const {
    revision: _lifecycleRevision,
    phase: _phase,
    next_action: _nextAction,
    seal: _seal,
    assurance: _assurance,
    references: _references,
    config_binding: _configBinding,
    ...lifecycle
  } = work.lifecycle;

  const { runtime_code_digest: _configCodeDigest, ...configBinding } = work.lifecycle.config_binding;

  return {
    schema: work.schema,
    workspace_id: work.workspace_id,
    binding: work.binding,
    contracts: work.contracts,
    migration: work.migration ?? null,
    request_transition: work.request_transition ?? null,
    execution: { run_id: work.execution.run_id, input_digest: work.execution.input_digest },
    lifecycle: { ...lifecycle, config_binding: configBinding },
    artifacts: work.artifacts,
  };
}

function preservesAttemptPrefix(ancestor: WorkState, descendant: WorkState): boolean {
  const prefix = ancestor.execution.assignment_attempts,
    current = descendant.execution.assignment_attempts;

  return current.length >= prefix.length && prefix.every((attempt, index) => same(attempt, current[index]));
}

function recoveryExecutionTicketMatches(
  ticket: unknown,
  request: CompletedSourceReportRecoveryRequest,
  source: CoordinationTicket,
): ticket is CoordinationTicket {
  const resource = `execution:${request.identity.work_id}`;

  if (!isPlainRecord(ticket)) return false;

  const executionTicketAuthorityMatches = () =>
    ticket.schema === 'CoordinationTicket/v1' &&
    ticket.repository_id === request.identity.repository_id &&
    same(ticket.project_ids, request.identity.project_ids, coordinationComponentJson) &&
    ticket.integrations_digest === request.identity.integrations_digest &&
    ticket.work_id === request.identity.work_id &&
    ticket.thread_id === request.nativeSessionHandle &&
    ticket.source_revision === source.source_revision &&
    same(ticket.contour_keys, source.contour_keys, coordinationComponentJson);

  return (
    executionTicketAuthorityMatches() &&
    same(ticket.exclusive_resources, [resource]) &&
    Array.isArray(ticket.claim_ids) &&
    ticket.claim_ids.length === 1 &&
    Array.isArray(ticket.blocked_resources) &&
    ticket.blocked_resources.length === 0 &&
    isNumberValue(ticket.generation) &&
    Number.isSafeInteger(ticket.generation) &&
    ticket.generation > 0
  );
}

function recoveryExecutionClaimMatches(
  claim: unknown,
  ticket: CoordinationTicket,
  request: CompletedSourceReportRecoveryRequest,
  claimId?: string,
): claim is CoordinationClaim {
  return (
    isPlainRecord(claim) &&
    claim.schema === 'WorkstreamClaim/v1' &&
    (claimId === undefined || claim.claim_id === claimId) &&
    claim.ticket_id === ticket.ticket_id &&
    claim.work_id === request.identity.work_id &&
    claim.thread_id === request.nativeSessionHandle &&
    claim.generation === ticket.generation &&
    same(claim.resources, [`execution:${request.identity.work_id}`])
  );
}

function validReplacementLease(
  nextTicket: CoordinationTicket,
  nextClaim: CoordinationClaim,
  resource: string,
): boolean {
  if (nextTicket.status === 'active')
    return (
      same(nextTicket.active_resources, [resource]) && nextTicket.expires_at !== null && nextClaim.status === 'active'
    );

  return (
    nextTicket.status === 'read_only' &&
    nextTicket.expires_at === null &&
    nextTicket.active_resources.length === 0 &&
    nextClaim.status === 'recovered'
  );
}

function validExpiredExecutionRebindChain(
  ledger: NonNullable<HostStateSnapshot['ledger']>,
  work: WorkState,
  record: CompletedSourceReportRecoveryRecord,
): boolean {
  const request = record.request,
    workId = request.identity.work_id,
    resource = `execution:${workId}`;

  const predecessor = record.execution_ticket,
    predecessorClaim = record.execution_claim;

  const scopedRebinds = ledger.rebinds.filter((entry) => isPlainRecord(entry) && entry.work_id === workId);

  if (scopedRebinds.some((entry) => !Number.isSafeInteger(entry.to_ledger_revision))) return false;

  const recoveries = scopedRebinds.filter(
    (entry) => Number(entry.to_ledger_revision) > record.successor_ledger_version.revision,
  );

  let previousTicketId = predecessor.ticket_id,
    previousClaimId = predecessorClaim.claim_id;

  let previousGeneration = predecessor.generation;
  let previousRebindRevision = record.successor_ledger_version.revision;

  const expectedRebindKeys = [
    'schema',
    'rebind_id',
    'work_id',
    'previous_ticket_id',
    'previous_source_revision',
    'ticket_id',
    'thread_id',
    'source_revision',
    'resources',
    'claimed_resources',
    'retired_claim_ids',
    'reason',
    'decided_by',
    'decision_pointer',
    'from_ledger_revision',
    'to_ledger_revision',
    'created_at',
  ] as const;

  const advance = (rebind: (typeof recoveries)[number]) => {
    const wrongOwner = () =>
      !exactKeys(rebind, expectedRebindKeys) ||
      rebind.schema !== 'CoordinationScopeRebind/v1' ||
      rebind.work_id !== workId ||
      rebind.thread_id !== request.nativeSessionHandle ||
      rebind.decided_by !== request.nativeSessionHandle ||
      rebind.reason !== 'expired same-owner quiescent lease recovery';

    const brokenPredecessor = () =>
      rebind.previous_ticket_id !== previousTicketId ||
      rebind.previous_source_revision !== predecessor.source_revision ||
      rebind.source_revision !== predecessor.source_revision ||
      !isBoundedText(rebind.rebind_id, 256) ||
      !isBoundedText(rebind.ticket_id, 256) ||
      !isBoundedText(rebind.decision_pointer, 512) ||
      !same(rebind.resources, [resource]) ||
      !same(rebind.claimed_resources, [resource]) ||
      !same(rebind.retired_claim_ids, [previousClaimId]);

    const invalidRevision = () =>
      !Number.isSafeInteger(rebind.from_ledger_revision) ||
      !Number.isSafeInteger(rebind.to_ledger_revision) ||
      Number(rebind.from_ledger_revision) < previousRebindRevision ||
      Number(rebind.to_ledger_revision) !== Number(rebind.from_ledger_revision) + 1 ||
      Number(rebind.to_ledger_revision) > ledger.revision;

    if (
      wrongOwner() ||
      brokenPredecessor() ||
      invalidRevision() ||
      !isBoundedText(rebind.created_at, 64) ||
      !Number.isFinite(Date.parse(rebind.created_at))
    )
      return false;

    const retiredClaim = () => {
      const oldTicket = ledger.tickets.find((entry) => entry.ticket_id === previousTicketId);
      const oldClaim = ledger.claims.find((entry) => entry.claim_id === previousClaimId);

      if (!oldTicket) return undefined;

      const ticketRetired = () =>
        recoveryExecutionTicketMatches(oldTicket, request, predecessor) &&
        oldTicket.generation === previousGeneration &&
        oldTicket.status === 'read_only' &&
        oldTicket.expires_at === null &&
        oldTicket.active_resources.length === 0 &&
        oldTicket.blocked_resources.length === 0 &&
        same(oldTicket.claim_ids, [previousClaimId]);

      if (
        !ticketRetired() ||
        !oldClaim ||
        !recoveryExecutionClaimMatches(oldClaim, oldTicket, request, previousClaimId) ||
        oldClaim.status !== 'recovered' ||
        !Number.isFinite(Date.parse(oldClaim.lease_expires_at))
      )
        return undefined;

      return oldClaim;
    };

    const retired = retiredClaim();

    if (!retired || Date.parse(retired.lease_expires_at) > Date.parse(rebind.created_at)) return false;

    const replacement = () => {
      const nextTicket = ledger.tickets.find((entry) => entry.ticket_id === rebind.ticket_id);

      const nextClaims = nextTicket
        ? ledger.claims.filter((entry) => nextTicket.claim_ids.includes(entry.claim_id))
        : [];

      const nextClaim = nextClaims[0];

      if (
        !nextTicket ||
        !recoveryExecutionTicketMatches(nextTicket, request, predecessor) ||
        nextClaims.length !== 1 ||
        !nextClaim ||
        !recoveryExecutionClaimMatches(nextClaim, nextTicket, request)
      )
        return undefined;

      if (!validReplacementLease(nextTicket, nextClaim, resource)) return undefined;

      return { nextTicket, nextClaim };
    };

    const next = replacement();

    if (!next) return false;
    const { nextTicket, nextClaim } = next;

    previousTicketId = nextTicket.ticket_id;
    previousClaimId = nextClaim.claim_id;
    previousGeneration = nextTicket.generation;
    previousRebindRevision = Number(rebind.to_ledger_revision);

    return true;
  };

  for (const rebind of recoveries) if (!advance(rebind)) return false;

  const currentLeaseMatches = () => {
    const currentLease = work.lease;
    const currentTicket = currentLease && ledger.tickets.find((entry) => entry.ticket_id === currentLease.ticket_id);

    const currentClaims = currentTicket
      ? ledger.claims.filter((entry) => currentTicket.claim_ids.includes(entry.claim_id) && entry.status === 'active')
      : [];

    const activeOwners = ledger.claims.filter(
      (entry) => entry.status === 'active' && entry.resources.includes(resource),
    );

    const currentClaim = currentClaims[0];
    const activeOwner = activeOwners[0];

    if (
      !currentLease ||
      currentLease.ticket_id !== previousTicketId ||
      currentLease.thread_id !== request.nativeSessionHandle ||
      !currentTicket
    )
      return false;

    const currentTicketMatches = () =>
      recoveryExecutionTicketMatches(currentTicket, request, predecessor) &&
      currentTicket.status === 'active' &&
      same(currentTicket.active_resources, [resource]) &&
      currentTicket.expires_at !== null &&
      currentLease.generation === currentTicket.generation;

    const currentClaimMatches = () =>
      currentClaims.length === 1 &&
      currentClaim?.claim_id === previousClaimId &&
      currentClaim !== undefined &&
      recoveryExecutionClaimMatches(currentClaim, currentTicket, request, previousClaimId) &&
      currentClaim.status === 'active';

    const soleOwner = () =>
      activeOwners.length === 1 &&
      activeOwner?.claim_id === previousClaimId &&
      activeOwner?.ticket_id === currentTicket.ticket_id;

    return currentTicketMatches() && currentClaimMatches() && soleOwner();
  };

  return currentLeaseMatches();
}

function exactCompletedItems(journal: MastraSessionLedgerState, actionId: string, issueId: string) {
  return [...journal.completed.flatMap((wave) => wave.items), ...journal.items].filter(
    (item) => item.request.action_id === actionId && item.issue_id === issueId && item.observation !== null,
  );
}

function checkJournal(
  value: unknown,
  identity: WorkIdentity,
  attempt: number,
): asserts value is MastraSessionLedgerState {
  requireRecovery(
    isPlainRecord(value) &&
      value.schema === 'MastraSessionLedger/v1' &&
      value.work_id === identity.work_id &&
      Number.isSafeInteger(value.attempt) &&
      value.attempt === attempt &&
      isBoundedText(value.workspace_id, 256) &&
      isBoundedText(value.run_id, 256) &&
      Array.isArray(value.items) &&
      Array.isArray(value.completed) &&
      value.completed.every(
        (wave) => isPlainRecord(wave) && isBoundedText(wave.step_id, 256) && Array.isArray(wave.items),
      ),
    'Journal identity or shape invalid',
  );
}

export interface CompletedSourceReportRecoveryRequest {
  readonly schema: 'CompletedSourceReportRecoveryRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly hostAttemptId: string;
  readonly nativeSessionHandle: string;
  readonly leaseGeneration: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly initialContinuationId: string;
  readonly initialContinuationRequestDigest: string;
  readonly frontierReceiptId: string | null;
  readonly frontierRequestDigest: string | null;
  readonly sourceReservationDigest: string;
  readonly originalSourceAuthorizationDigest: string;
  readonly originalSourceScopeDigest: string;
  readonly evolvedJournalSourceScopeDigest: string;
  readonly reportId: string;
  readonly reportDigest: string;
  readonly sourceDiffDigest: string;
  readonly reportSourcePaths: readonly string[];
  readonly nextJournal: MastraSessionLedgerState;
  readonly sourceSnapshotRef: string;
  readonly sourceDiffRef: string;
  readonly changedPaths: readonly string[];
  readonly oldRuntimeCodeDigest: string;
  readonly oldRuntimeCodePaths: readonly string[];
  readonly currentRuntimeCodeDigest: string;
  readonly currentRuntimeCodePaths: readonly string[];
  readonly oldManifestRef: string;
  readonly oldManifestDigest: string;
  readonly oldInstallRef: string;
  readonly currentManifestRef: string;
  readonly currentManifestDigest: string;
  readonly currentInstallRef: string;
  readonly systemUpdateRef: string;
  readonly systemUpdateOperationId: string;
  readonly nativeSelfAttestationDigest: string;
  readonly terminalCallerObservationRef: string;
  readonly terminalCommandReceiptRef: string;
}

export interface CompletedSourceReportRecoveryVerifiedCurrent {
  readonly schema: 'CompletedSourceReportRecoveryVerifiedCurrent/v1';
  readonly terminal: {
    readonly ownerId: string;
    readonly ownerThreadId: string;
    readonly nativeSessionHandle: string;
    readonly attempt: number;
    readonly actionId: string;
    readonly issueId: string;
    readonly hostAttemptId: string;
    readonly leaseGeneration: number;
    readonly quiescent: true;
    readonly outcome: 'reported_complete';
    readonly callerObservationRef: string;
    readonly commandReceiptRef: string;
    readonly reportId: string;
    readonly reportDigest: string;
    readonly sourceDiffDigest: string;
    readonly reportSourcePaths: readonly string[];
  };
  readonly source: {
    readonly reservationDigest: string;
    readonly authorizationDigest: string;
    readonly originalScopeDigest: string;
    readonly evolvedScopeDigest: string;
    readonly snapshotRef: string;
    readonly diffRef: string;
    readonly changedPaths: readonly string[];
  };
  readonly oldRuntime: {
    readonly codeDigest: string;
    readonly codePaths: readonly string[];
    readonly manifestRef: string;
    readonly manifestDigest: string;
    readonly installRef: string;
  };
  readonly currentRuntime: {
    readonly codeDigest: string;
    readonly codePaths: readonly string[];
    readonly manifestRef: string;
    readonly manifestDigest: string;
    readonly installRef: string;
  };
  readonly systemUpdate: { readonly ref: string; readonly operationId: string };
  readonly nativeSelfAttestationDigest: string;
}

export interface CompletedSourceReportRecoveryState {
  readonly host: HostStateSnapshot;
  readonly journal: { readonly version: StateVersion; readonly state: MastraSessionLedgerState };
  readonly initialReceipt: InitialSourceContinuationReceipt | null;
  readonly frontierReceipt: InitialSourceFrontierCodeRebindReceipt | null;
  readonly recoveryReceipt: CompletedSourceReportRecoveryReceipt | null;
}

export type CompletedSourceReportRecoveryVerifyCurrent = (
  request: CompletedSourceReportRecoveryRequest,
  state: CompletedSourceReportRecoveryState,
) => CompletedSourceReportRecoveryVerifiedCurrent;

export interface CompletedSourceReportRecoveryRecord {
  readonly schema: 'CompletedSourceReportRecoveryRecord/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly request: CompletedSourceReportRecoveryRequest;
  readonly request_digest: string;
  readonly prior_work: WorkState;
  readonly prior_work_version: StateVersion;
  readonly prior_ledger_version: StateVersion;
  readonly prior_journal: MastraSessionLedgerState;
  readonly prior_journal_version: StateVersion;
  readonly original_reservation: WorkflowSessionReservation;
  readonly original_source_ticket: CoordinationTicket;
  readonly original_source_claim: CoordinationClaim;
  readonly completed_attempt: AssignmentAttempt;
  readonly verified_current: CompletedSourceReportRecoveryVerifiedCurrent;
  readonly successor_work: WorkState;
  readonly work_version: StateVersion;
  readonly successor_ledger_version: StateVersion;
  readonly successor_journal: MastraSessionLedgerState;
  readonly journal_version: StateVersion;
  readonly execution_ticket: CoordinationTicket;
  readonly execution_claim: CoordinationClaim;
  readonly source_write_rights: false;
  readonly runtime_acceptance: false;
  readonly status: 'completed_report_recovered';
}

export interface CompletedSourceReportRecoveryReceipt {
  readonly schema: 'CompletedSourceReportRecoveryReceipt/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly action_id: string;
  readonly issue_id: string;
  readonly report_id: string;
  readonly request_digest: string;
  readonly record_digest: string;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly journal_version: StateVersion;
  readonly maintenance_generation: number;
  readonly status: 'completed_report_recovered';
  readonly source_write_rights: false;
  readonly runtime_acceptance: false;
  readonly record: CompletedSourceReportRecoveryRecord;
}

export function completedSourceReportRecoveryRecordJson(value: unknown, depth = 0): string {
  return canonicalJsonComponents(value, depth, (child, at, key) =>
    ['original_source_ticket', 'original_source_claim', 'execution_ticket', 'execution_claim'].includes(key)
      ? coordinationComponentJson(child, at)
      : canonicalJsonAtDepth(child, at),
  );
}

export function completedSourceReportRecoveryReceiptJson(value: unknown): string {
  return canonicalJsonComponents(value, 0, (child, at, key) =>
    key === 'record' ? completedSourceReportRecoveryRecordJson(child, at) : canonicalJsonAtDepth(child, at),
  );
}

type RecoveryRequestFields = Omit<CompletedSourceReportRecoveryRequest, 'nextJournal'> & {
  readonly nextJournal: unknown;
};

function validRecoveryRequestFields(value: unknown): value is RecoveryRequestFields {
  if (!exactDataProperties(value, requestKeys)) return false;

  const validRecoveryAttempt = () =>
    validIdentity(value.identity) &&
    positiveSafeInteger(value.attempt) &&
    isBoundedText(value.actionId, 256) &&
    isBoundedText(value.issueId, 256) &&
    isBoundedText(value.hostAttemptId, 256) &&
    isBoundedText(value.nativeSessionHandle, 256) &&
    positiveSafeInteger(value.leaseGeneration);

  const validRecoveryVersions = () =>
    stateVersion(value.expectedWork) &&
    stateVersion(value.expectedLedger) &&
    stateVersion(value.expectedJournal) &&
    nonNegativeSafeInteger(value.expectedMaintenanceGeneration);

  const validRecoveryContinuation = () =>
    isBoundedText(value.initialContinuationId, 256) &&
    hash(value.initialContinuationRequestDigest) &&
    ((value.frontierReceiptId === null && value.frontierRequestDigest === null) ||
      (isBoundedText(value.frontierReceiptId, 256) && hash(value.frontierRequestDigest)));

  const validRecoverySource = () =>
    hash(value.sourceReservationDigest) &&
    hash(value.originalSourceAuthorizationDigest) &&
    hash(value.originalSourceScopeDigest) &&
    hash(value.evolvedJournalSourceScopeDigest);

  const validRecoveryReport = () =>
    isBoundedText(value.reportId, 256) &&
    hash(value.reportDigest) &&
    hash(value.sourceDiffDigest) &&
    sourcePaths(value.reportSourcePaths) &&
    isBoundedText(value.sourceSnapshotRef, 2048) &&
    isBoundedText(value.sourceDiffRef, 2048) &&
    sourcePaths(value.changedPaths);

  const validRecoveryRuntimeInputs = () =>
    hash(value.oldRuntimeCodeDigest) &&
    runtimePaths(value.oldRuntimeCodePaths) &&
    hash(value.currentRuntimeCodeDigest) &&
    runtimePaths(value.currentRuntimeCodePaths) &&
    isBoundedText(value.oldManifestRef, 2048) &&
    hash(value.oldManifestDigest) &&
    isBoundedText(value.oldInstallRef, 2048) &&
    isBoundedText(value.currentManifestRef, 2048) &&
    hash(value.currentManifestDigest) &&
    isBoundedText(value.currentInstallRef, 2048);

  const validRecoveryUpdateProof = () =>
    isBoundedText(value.systemUpdateRef, 2048) &&
    isBoundedText(value.systemUpdateOperationId, 256) &&
    hash(value.nativeSelfAttestationDigest) &&
    isBoundedText(value.terminalCallerObservationRef, 2048) &&
    isBoundedText(value.terminalCommandReceiptRef, 2048);

  return (
    value.schema === 'CompletedSourceReportRecoveryRequest/v1' &&
    validRecoveryAttempt() &&
    validRecoveryVersions() &&
    validRecoveryContinuation() &&
    validRecoverySource() &&
    validRecoveryReport() &&
    validRecoveryRuntimeInputs() &&
    validRecoveryUpdateProof()
  );
}

function validVerifiedCurrent(
  value: unknown,
  request: CompletedSourceReportRecoveryRequest,
): value is CompletedSourceReportRecoveryVerifiedCurrent {
  if (!exactDataProperties(value, verifiedKeys)) return false;

  const terminal = value.terminal;
  const source = value.source;
  const oldRuntime = value.oldRuntime;
  const currentRuntime = value.currentRuntime;
  const systemUpdate = value.systemUpdate;

  if (
    !exactDataProperties(terminal, terminalKeys) ||
    !exactDataProperties(source, sourceKeys) ||
    !exactDataProperties(oldRuntime, runtimeKeys) ||
    !exactDataProperties(currentRuntime, runtimeKeys) ||
    !exactDataProperties(systemUpdate, systemUpdateKeys) ||
    value.schema !== 'CompletedSourceReportRecoveryVerifiedCurrent/v1'
  )
    return false;

  const terminalOwnerMatches = () =>
    isBoundedText(terminal.ownerId, 256) &&
    isBoundedText(terminal.ownerThreadId, 256) &&
    terminal.nativeSessionHandle === request.nativeSessionHandle &&
    terminal.attempt === request.attempt &&
    terminal.actionId === request.actionId &&
    terminal.issueId === request.issueId &&
    terminal.hostAttemptId === request.hostAttemptId &&
    terminal.leaseGeneration === request.leaseGeneration;

  const terminalReportMatches = () =>
    terminal.quiescent === true &&
    terminal.outcome === 'reported_complete' &&
    terminal.callerObservationRef === request.terminalCallerObservationRef &&
    terminal.commandReceiptRef === request.terminalCommandReceiptRef &&
    terminal.reportId === request.reportId &&
    terminal.reportDigest === request.reportDigest &&
    terminal.sourceDiffDigest === request.sourceDiffDigest &&
    same(terminal.reportSourcePaths, request.reportSourcePaths);

  const sourceEvidenceMatches = () =>
    source.reservationDigest === request.sourceReservationDigest &&
    source.authorizationDigest === request.originalSourceAuthorizationDigest &&
    source.originalScopeDigest === request.originalSourceScopeDigest &&
    source.evolvedScopeDigest === request.evolvedJournalSourceScopeDigest &&
    source.snapshotRef === request.sourceSnapshotRef &&
    source.diffRef === request.sourceDiffRef &&
    same(source.changedPaths, request.changedPaths);

  const oldRuntimeMatches = () =>
    oldRuntime.codeDigest === request.oldRuntimeCodeDigest &&
    same(oldRuntime.codePaths, request.oldRuntimeCodePaths) &&
    oldRuntime.manifestRef === request.oldManifestRef &&
    oldRuntime.manifestDigest === request.oldManifestDigest &&
    oldRuntime.installRef === request.oldInstallRef;

  const currentRuntimeMatches = () =>
    currentRuntime.codeDigest === request.currentRuntimeCodeDigest &&
    same(currentRuntime.codePaths, request.currentRuntimeCodePaths) &&
    currentRuntime.manifestRef === request.currentManifestRef &&
    currentRuntime.manifestDigest === request.currentManifestDigest &&
    currentRuntime.installRef === request.currentInstallRef;

  const updateEvidenceMatches = () =>
    systemUpdate.ref === request.systemUpdateRef &&
    systemUpdate.operationId === request.systemUpdateOperationId &&
    value.nativeSelfAttestationDigest === request.nativeSelfAttestationDigest;

  const reportMatches = () => terminalOwnerMatches() && terminalReportMatches() && sourceEvidenceMatches();
  const runtimeMatches = () => oldRuntimeMatches() && currentRuntimeMatches() && updateEvidenceMatches();

  return reportMatches() && runtimeMatches();
}

export function validateCompletedSourceReportRecoveryRequest(value: unknown): CompletedSourceReportRecoveryRequest {
  exactEnvelope(value, requestKeys, 'request');
  requireRecovery(validRecoveryRequestFields(value), 'request fields or bounds invalid');

  const request = value;
  const nextJournal = request.nextJournal;
  requireRecovery(
    validRecoveryJournal(nextJournal, request.identity, request.attempt),
    'Journal identity or shape invalid',
  );

  return { ...request, nextJournal };
}

export function validateCompletedSourceReportRecoveryVerifiedCurrent(
  value: unknown,
  requestValue: unknown,
): CompletedSourceReportRecoveryVerifiedCurrent {
  const request = validateCompletedSourceReportRecoveryRequest(requestValue);
  exactEnvelope(value, verifiedKeys, 'verified current');

  exactEnvelope(value.terminal, terminalKeys, 'verified terminal');
  exactEnvelope(value.source, sourceKeys, 'verified source');
  exactEnvelope(value.oldRuntime, runtimeKeys, 'verified old runtime');
  exactEnvelope(value.currentRuntime, runtimeKeys, 'verified target runtime');
  exactEnvelope(value.systemUpdate, systemUpdateKeys, 'verified update');
  requireRecovery(
    validVerifiedCurrent(value, request),
    'verified terminal, source, native, or update proof differs from request',
  );

  return value;
}

function requireRecoveryOwner(priorWork: WorkState, request: CompletedSourceReportRecoveryRequest): void {
  requireRecovery(
    priorWork.schema === 'WorkState/v1' &&
      equalsWorkIdentity(priorWork, request.identity) &&
      priorWork.revision === request.expectedWork.revision &&
      priorWork.lease?.thread_id === request.nativeSessionHandle &&
      priorWork.lease.generation === request.leaseGeneration &&
      priorWork.execution.status === 'active',
    'prior Work or owner differs',
  );
}

function requireExecutionOnlyTicket(
  executionTicket: CoordinationTicket,
  request: CompletedSourceReportRecoveryRequest,
): void {
  const resource = `execution:${request.identity.work_id}`;
  requireRecovery(
    executionTicket.schema === 'CoordinationTicket/v1' &&
      executionTicket.work_id === request.identity.work_id &&
      executionTicket.thread_id === request.nativeSessionHandle &&
      executionTicket.generation === request.leaseGeneration &&
      executionTicket.status === 'active' &&
      same(executionTicket.exclusive_resources, [resource]) &&
      same(executionTicket.active_resources, [resource]) &&
      !executionTicket.exclusive_resources.some((entry) => entry.startsWith('file:')),
    'successor ticket is not execution-only',
  );
}

function executionAfterCompletion(
  priorWork: WorkState,
  request: CompletedSourceReportRecoveryRequest,
  completedAttempt: AssignmentAttempt,
): WorkState['execution'] {
  return {
    ...priorWork.execution,
    assignment_attempts: priorWork.execution.assignment_attempts.map((entry) =>
      entry.attempt_id === request.hostAttemptId ? completedAttempt : entry,
    ),
  };
}

function workAfterCompletion(
  priorWork: WorkState,
  request: CompletedSourceReportRecoveryRequest,
  completedAttempt: AssignmentAttempt,
): WorkState {
  return { ...priorWork, execution: executionAfterCompletion(priorWork, request, completedAttempt) };
}

function requireCompletedAttempt(
  priorWork: WorkState,
  request: CompletedSourceReportRecoveryRequest,
  completedAttempt: AssignmentAttempt,
): void {
  const priorAttempt = priorWork.execution.assignment_attempts.find(
    (entry) => entry.attempt_id === request.hostAttemptId,
  );

  const completed = (priorAttempt: AssignmentAttempt) =>
    completedAttempt.attempt_id === request.hostAttemptId &&
    completedAttempt.status === 'completed' &&
    completedAttempt.result !== null &&
    completedAttempt.result_digest === canonicalJsonDigest(completedAttempt.result) &&
    completedAttempt.request_digest === priorAttempt.request_digest &&
    completedAttempt.stage_id === priorAttempt.stage_id &&
    completedAttempt.assignment_index === priorAttempt.assignment_index &&
    same(completedAttempt.lease, priorAttempt.lease);

  requireRecovery(
    priorAttempt?.status === 'started' &&
      priorAttempt.result === null &&
      priorAttempt.result_digest === null &&
      completed(priorAttempt) &&
      priorWork.execution.assignment_attempts.filter((entry) => ['started', 'uncertain'].includes(entry.status))
        .length === 1,
    'successor must complete only the exact started source attempt',
  );
}

function requireJournalReport(
  request: CompletedSourceReportRecoveryRequest,
  completedAttempt: AssignmentAttempt,
): void {
  const reported = exactCompletedItems(request.nextJournal, request.actionId, request.issueId);
  const reportedItem = reported[0];
  requireRecovery(
    reported.length === 1 &&
      reportedItem !== undefined &&
      same(completedAttempt.result, reportedItem.observation) &&
      completedAttempt.result_digest === request.reportDigest,
    'completed attempt does not carry the exact Journal report',
  );
}

export function buildCompletedSourceReportRecoverySuccessorWork(
  priorWork: WorkState,
  requestValue: unknown,
  completedAttempt: AssignmentAttempt,
  executionTicket: CoordinationTicket,
): WorkState {
  const request = validateCompletedSourceReportRecoveryRequest(requestValue);
  requireRecoveryOwner(priorWork, request);
  requireExecutionOnlyTicket(executionTicket, request);
  requireCompletedAttempt(priorWork, request, completedAttempt);
  requireJournalReport(request, completedAttempt);

  const successor: WorkState = {
    ...priorWork,
    revision: priorWork.revision + 2,
    execution: executionAfterCompletion(priorWork, request, completedAttempt),
    binding: {
      ...priorWork.binding,
      runtime_code_digest: request.currentRuntimeCodeDigest,
      runtime_source_revision: request.currentRuntimeCodeDigest,
    },
    lease: {
      ticket_id: executionTicket.ticket_id,
      thread_id: executionTicket.thread_id,
      generation: executionTicket.generation,
    },
    lifecycle: {
      ...priorWork.lifecycle,
      revision: priorWork.lifecycle.revision + 2,
      config_binding: { ...priorWork.lifecycle.config_binding, runtime_code_digest: request.currentRuntimeCodeDigest },
    },
  };

  const priorAfterCompletion = workAfterCompletion(priorWork, request, completedAttempt);

  requireRecovery(
    same(workIdentityCore(priorAfterCompletion), workIdentityCore(successor)),
    'successor Work changed beyond the exact completed attempt, runtime binding, lease, and revisions',
  );

  return freezeJsonValue(successor);
}

function validCompletedSourceReportRecoveryRecord(
  value: unknown,
  request: CompletedSourceReportRecoveryRequest,
  verifiedCurrent: CompletedSourceReportRecoveryVerifiedCurrent,
): value is CompletedSourceReportRecoveryRecord {
  if (!exactDataProperties(value, recordKeys)) return false;

  const identityValue = value.identity;
  const priorWorkValue = value.prior_work;
  const successorWorkValue = value.successor_work;
  const priorJournalValue = value.prior_journal;
  const successorJournalValue = value.successor_journal;
  const priorWorkVersionValue = value.prior_work_version;
  const priorLedgerVersionValue = value.prior_ledger_version;
  const priorJournalVersionValue = value.prior_journal_version;
  const workVersionValue = value.work_version;
  const successorLedgerVersionValue = value.successor_ledger_version;
  const journalVersionValue = value.journal_version;
  const originalSourceTicketValue = value.original_source_ticket;
  const originalSourceClaimValue = value.original_source_claim;
  const executionTicketValue = value.execution_ticket;
  const executionClaimValue = value.execution_claim;

  const readWork = () => {
    if (!validIdentity(identityValue) || !validateWorkState(priorWorkValue) || !validateWorkState(successorWorkValue))
      return undefined;

    return { identity: identityValue, priorWork: priorWorkValue, successorWork: successorWorkValue };
  };

  const readVersions = () => {
    if (
      !stateVersion(priorWorkVersionValue) ||
      !stateVersion(priorLedgerVersionValue) ||
      !stateVersion(priorJournalVersionValue) ||
      !stateVersion(workVersionValue) ||
      !stateVersion(successorLedgerVersionValue) ||
      !stateVersion(journalVersionValue)
    )
      return undefined;

    return {
      priorWorkVersion: priorWorkVersionValue,
      priorLedgerVersion: priorLedgerVersionValue,
      priorJournalVersion: priorJournalVersionValue,
      workVersion: workVersionValue,
    };
  };

  const readCoordination = () => {
    if (
      !validCoordinationTicket(originalSourceTicketValue) ||
      !validCoordinationClaim(originalSourceClaimValue) ||
      !validCoordinationTicket(executionTicketValue) ||
      !validCoordinationClaim(executionClaimValue)
    )
      return undefined;

    return {
      originalSourceTicket: originalSourceTicketValue,
      originalSourceClaim: originalSourceClaimValue,
      executionTicket: executionTicketValue,
      executionClaim: executionClaimValue,
    };
  };

  const readEvidence = () => {
    let priorJournal: MastraSessionLedgerState;
    let successorJournal: MastraSessionLedgerState;
    let originalReservation: WorkflowSessionReservation;

    try {
      priorJournal = parseMastraSessionLedgerState(priorJournalValue);
      successorJournal = parseMastraSessionLedgerState(successorJournalValue);
      originalReservation = parseWorkflowSessionReservationData(value.original_reservation);
    } catch {
      return undefined;
    }

    if (
      !same(priorJournalValue, priorJournal) ||
      !same(successorJournalValue, successorJournal) ||
      !same(value.original_reservation, originalReservation)
    )
      return undefined;

    return { priorJournal, successorJournal, originalReservation };
  };

  const works = readWork();

  if (!works) return false;
  const versions = readVersions();

  if (!versions) return false;
  const coordination = readCoordination();

  if (!coordination) return false;
  const evidence = readEvidence();

  if (!evidence) return false;

  const { identity, priorWork, successorWork } = works;
  const { priorWorkVersion, priorLedgerVersion, priorJournalVersion, workVersion } = versions;
  const { originalSourceTicket, originalSourceClaim, executionTicket, executionClaim } = coordination;
  const { priorJournal, successorJournal, originalReservation } = evidence;

  const priorAttempt = priorWork.execution.assignment_attempts.find(
    (entry) => entry.attempt_id === request.hostAttemptId,
  );

  const completedAttempt = successorWork.execution.assignment_attempts.find(
    (entry) => entry.attempt_id === request.hostAttemptId,
  );

  if (!priorAttempt || !completedAttempt || !same(value.completed_attempt, completedAttempt)) return false;

  const priorAfterCompletion = workAfterCompletion(priorWork, request, completedAttempt);

  const requestMatches = () =>
    value.schema === 'CompletedSourceReportRecoveryRecord/v1' &&
    same(identity, request.identity) &&
    value.attempt === request.attempt &&
    same(value.request, request) &&
    hash(value.request_digest) &&
    value.request_digest === canonicalJsonDigest(request) &&
    same(value.verified_current, verifiedCurrent);

  const versionsMatch = () =>
    same(priorWorkVersion, request.expectedWork) &&
    same(priorLedgerVersion, request.expectedLedger) &&
    same(priorJournalVersion, request.expectedJournal);

  const workRevisionsMatch = () =>
    priorWork.schema === 'WorkState/v1' &&
    successorWork.schema === 'WorkState/v1' &&
    equalsWorkIdentity(priorWork, request.identity) &&
    equalsWorkIdentity(successorWork, request.identity) &&
    priorWork.revision === request.expectedWork.revision &&
    successorWork.revision === priorWork.revision + 2 &&
    successorWork.lifecycle.revision === priorWork.lifecycle.revision + 2 &&
    workVersion.revision === successorWork.revision;

  const bindingsMatch = () =>
    successorWork.binding.runtime_code_digest === request.currentRuntimeCodeDigest &&
    successorWork.binding.runtime_source_revision === request.currentRuntimeCodeDigest &&
    successorWork.lifecycle.config_binding.runtime_code_digest === request.currentRuntimeCodeDigest &&
    priorWork.binding.runtime_code_digest === request.oldRuntimeCodeDigest &&
    priorWork.binding.work_source_revision === request.originalSourceScopeDigest &&
    successorWork.binding.work_source_revision === priorWork.binding.work_source_revision &&
    successorWork.lifecycle.source_revision === priorWork.lifecycle.source_revision;

  const journalsMatch = () =>
    priorJournal.schema === 'MastraSessionLedger/v1' &&
    priorJournal.work_id === request.identity.work_id &&
    priorJournal.attempt === request.attempt &&
    successorJournal.schema === 'MastraSessionLedger/v1' &&
    successorJournal.work_id === request.identity.work_id &&
    successorJournal.attempt === request.attempt &&
    same(successorJournal, request.nextJournal) &&
    successorJournal.source_scope?.digest === request.evolvedJournalSourceScopeDigest;

  const attemptStarted = () =>
    originalReservation.schema === 'WorkflowSessionReservation/v1' &&
    originalReservation.receipt.attempt.attempt_id === request.hostAttemptId &&
    priorAttempt.status === 'started' &&
    priorAttempt.result === null &&
    priorAttempt.result_digest === null &&
    priorAttempt.request_digest === originalReservation.receipt.attempt.request_digest &&
    same(priorAttempt.lease, originalReservation.receipt.attempt.lease) &&
    priorWork.execution.assignment_attempts.filter((entry) => ['started', 'uncertain'].includes(entry.status))
      .length === 1;

  const attemptCompleted = () =>
    originalReservation.receipt.attempt.status === 'started' &&
    originalReservation.receipt.attempt.result === null &&
    originalReservation.receipt.attempt.result_digest === null &&
    completedAttempt.attempt_id === request.hostAttemptId &&
    completedAttempt.status === 'completed' &&
    completedAttempt.result_digest === canonicalJsonDigest(completedAttempt.result) &&
    completedAttempt.result_digest === request.reportDigest &&
    same(workIdentityCore(priorAfterCompletion), workIdentityCore(successorWork));

  const sourceAuthorityMatches = () =>
    originalSourceTicket.schema === 'CoordinationTicket/v1' &&
    originalSourceTicket.ticket_id === originalReservation.receipt.attempt.lease.ticket_id &&
    originalSourceTicket.thread_id === request.nativeSessionHandle &&
    originalSourceTicket.exclusive_resources.some((entry) => entry.startsWith('file:')) &&
    originalSourceClaim.schema === 'WorkstreamClaim/v1' &&
    originalSourceClaim.ticket_id === originalSourceTicket.ticket_id &&
    originalSourceClaim.thread_id === request.nativeSessionHandle;

  const executionAuthorityMatches = () =>
    executionTicket.schema === 'CoordinationTicket/v1' &&
    executionClaim.schema === 'WorkstreamClaim/v1' &&
    executionTicket.ticket_id === successorWork.lease?.ticket_id &&
    executionTicket.thread_id === request.nativeSessionHandle &&
    executionTicket.status === 'active' &&
    executionClaim.ticket_id === executionTicket.ticket_id &&
    executionClaim.thread_id === request.nativeSessionHandle;

  const executionOnly = () =>
    same(executionTicket.exclusive_resources, ['execution:' + request.identity.work_id]) &&
    same(executionTicket.active_resources, ['execution:' + request.identity.work_id]) &&
    same(executionClaim.resources, ['execution:' + request.identity.work_id]) &&
    value.source_write_rights === false &&
    value.runtime_acceptance === false &&
    value.status === 'completed_report_recovered';

  const historyMatches = () =>
    requestMatches() && versionsMatch() && workRevisionsMatch() && bindingsMatch() && journalsMatch();

  const completionMatches = () =>
    attemptStarted() &&
    attemptCompleted() &&
    sourceAuthorityMatches() &&
    executionAuthorityMatches() &&
    executionOnly();

  return historyMatches() && completionMatches();
}

function requireExactReport(
  journal: MastraSessionLedgerState,
  request: CompletedSourceReportRecoveryRequest,
  record: CompletedSourceReportRecoveryRecord,
  message: string,
): MastraSessionLedgerState['items'][number] {
  const items = exactCompletedItems(journal, request.actionId, request.issueId);
  const item = items[0];
  requireRecovery(
    items.length === 1 &&
      item !== undefined &&
      completedSourceJournalObservationMatches(record.successor_work, item) &&
      item.observation?.host_attempt_id === request.hostAttemptId &&
      item.observation?.tool_call_ref === request.reportId &&
      same(item.host_reservation, record.original_reservation) &&
      canonicalJsonDigest(item.observation) === request.reportDigest &&
      same(item.observation?.changed_paths, request.reportSourcePaths),
    message,
  );

  return item;
}

function requireJournalPrefix(record: CompletedSourceReportRecoveryRecord): void {
  requireRecovery(
    record.prior_journal.completed.length <= record.successor_journal.completed.length &&
      same(
        record.prior_journal.completed,
        record.successor_journal.completed.slice(0, record.prior_journal.completed.length),
      ),
    'successor Journal does not preserve its completed prefix',
  );
}

function requireSourceAuthorization(
  record: CompletedSourceReportRecoveryRecord,
  request: CompletedSourceReportRecoveryRequest,
): void {
  const oldAuth = record.prior_work.lifecycle.references.filter(
    (ref) =>
      ref.kind === 'execution_approval' &&
      ref.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      ref.decision === 'approved' &&
      ref.disposition === 'current',
  );

  const originalAuthorization = oldAuth[0];
  requireRecovery(
    oldAuth.length === 1 &&
      originalAuthorization !== undefined &&
      originalAuthorization.sha256 === request.originalSourceAuthorizationDigest,
    'original Source authorization digest differs',
  );
}

function requireRecoveryDiff(
  record: CompletedSourceReportRecoveryRecord,
  request: CompletedSourceReportRecoveryRequest,
  item: MastraSessionLedgerState['items'][number],
): void {
  const priorSourceScope = record.prior_journal.source_scope;
  const successorSourceScope = record.successor_journal.source_scope;

  const changes =
    priorSourceScope && successorSourceScope
      ? compareScopedSourceSnapshots(priorSourceScope, successorSourceScope)
      : null;

  requireRecovery(
    changes !== null &&
      priorSourceScope !== undefined &&
      priorSourceScope !== null &&
      priorSourceScope.digest === request.originalSourceScopeDigest &&
      canonicalJsonDigest(changes) === request.sourceDiffDigest &&
      same(
        changes.map((change) => change.path),
        request.changedPaths,
      ) &&
      same(request.changedPaths, request.reportSourcePaths) &&
      canonicalJsonDigest(item.host_reservation) === request.sourceReservationDigest,
    'retained source authorization, reservation, or exact diff digest differs',
  );
}

export function validateCompletedSourceReportRecoveryRecord(value: unknown): CompletedSourceReportRecoveryRecord {
  completedSourceReportRecoveryRecordJson(value);
  exactEnvelope(value, recordKeys, 'record');

  const recordFields = value;
  const request = validateCompletedSourceReportRecoveryRequest(recordFields.request);
  const verifiedCurrent = validateCompletedSourceReportRecoveryVerifiedCurrent(recordFields.verified_current, request);

  const completionPreimage = () => {
    const priorWorkRecord = isPlainRecord(recordFields.prior_work) ? recordFields.prior_work : null;

    const priorExecution =
      priorWorkRecord && isPlainRecord(priorWorkRecord.execution) ? priorWorkRecord.execution : null;

    const priorAttempts: readonly unknown[] =
      priorExecution && Array.isArray(priorExecution.assignment_attempts) ? priorExecution.assignment_attempts : [];

    return priorWorkRecord && priorExecution
      ? {
          ...priorWorkRecord,
          execution: {
            ...priorExecution,
            assignment_attempts: priorAttempts.map((entry) =>
              isPlainRecord(entry) && entry.attempt_id === request.hostAttemptId
                ? recordFields.completed_attempt
                : entry,
            ),
          },
        }
      : null;
  };

  const priorAfterCompletion = completionPreimage();
  requireRecovery(
    validRecoveryJournal(recordFields.prior_journal, request.identity, request.attempt),
    'Journal identity or shape invalid',
  );
  requireRecovery(
    validRecoveryJournal(recordFields.successor_journal, request.identity, request.attempt),
    'Journal identity or shape invalid',
  );
  requireRecovery(priorAfterCompletion !== null, 'completed Source recovery preimage is missing');
  requireRecovery(
    validCompletedSourceReportRecoveryRecord(value, request, verifiedCurrent),
    'record identity, immutable ancestry, or execution-only afterimage invalid',
  );

  const record = value;

  const item = requireExactReport(
    record.successor_journal,
    request,
    record,
    'successor Journal report is not the exact completed Host result',
  );

  requireJournalPrefix(record);
  requireSourceAuthorization(record, request);
  requireRecoveryDiff(record, request, item);

  return record;
}

function validCompletedSourceReportRecoveryReceipt(
  value: unknown,
  record: CompletedSourceReportRecoveryRecord,
): value is CompletedSourceReportRecoveryReceipt {
  if (!exactDataProperties(value, receiptKeys)) return false;

  const identity = value.identity;
  const work = value.work_version;
  const ledger = value.ledger_version;
  const journal = value.journal_version;

  const receiptIdentityMatches = () =>
    value.schema === 'CompletedSourceReportRecoveryReceipt/v1' &&
    same(identity, record.identity) &&
    value.attempt === record.attempt &&
    value.action_id === record.request.actionId &&
    value.issue_id === record.request.issueId &&
    value.report_id === record.request.reportId &&
    value.request_digest === record.request_digest &&
    value.record_digest === sha256Hex(completedSourceReportRecoveryRecordJson(record));

  const receiptOutcomeMatches = () =>
    value.maintenance_generation === record.request.expectedMaintenanceGeneration &&
    value.status === 'completed_report_recovered' &&
    value.source_write_rights === false &&
    value.runtime_acceptance === false &&
    same(value.record, record);

  const validVersions = () =>
    validIdentity(identity) &&
    positiveSafeInteger(value.attempt) &&
    hash(value.request_digest) &&
    hash(value.record_digest) &&
    stateVersion(work) &&
    stateVersion(ledger) &&
    stateVersion(journal) &&
    nonNegativeSafeInteger(value.maintenance_generation);

  return (
    validVersions() &&
    receiptIdentityMatches() &&
    same(work, record.work_version) &&
    same(ledger, record.successor_ledger_version) &&
    same(journal, record.journal_version) &&
    receiptOutcomeMatches()
  );
}

export function validateCompletedSourceReportRecoveryReceipt(value: unknown): CompletedSourceReportRecoveryReceipt {
  exactEnvelope(value, receiptKeys, 'receipt');
  const record = validateCompletedSourceReportRecoveryRecord(value.record);
  requireRecovery(
    validCompletedSourceReportRecoveryReceipt(value, record),
    'outer receipt differs from its immutable record',
  );

  return value;
}

export function snapshotCompletedSourceReportRecoveryReceipt(value: unknown): CompletedSourceReportRecoveryReceipt {
  const snapshot: unknown = JSON.parse(completedSourceReportRecoveryReceiptJson(value));

  return freezeJsonValue(validateCompletedSourceReportRecoveryReceipt(snapshot));
}

export function readCompletedSourceReportRecoveryReceiptRecord(
  payload: string,
  expectedDigest: string,
): CompletedSourceReportRecoveryReceipt {
  requireRecovery(
    isStringValue(payload) && payload.length <= 64 * 1024 * 1024 && hash(expectedDigest),
    'stored recovery receipt envelope is invalid',
  );
  const value: unknown = JSON.parse(payload);
  requireRecovery(
    sha256Hex(completedSourceReportRecoveryReceiptJson(value)) === expectedDigest,
    'stored recovery receipt integrity differs',
  );

  return validateCompletedSourceReportRecoveryReceipt(value);
}

function acceptedWriterItem(
  work: WorkState,
  item: MastraSessionLedgerState['items'][number],
  receipt: CompletedSourceReportRecoveryReceipt,
): boolean {
  return Boolean(
    item.issue_id === receipt.issue_id &&
    item.request.action_id === receipt.action_id &&
    item.host_reservation &&
    same(item.host_reservation, receipt.record.original_reservation) &&
    item.observation?.status === 'reported_complete' &&
    item.observation.host_attempt_id === receipt.record.request.hostAttemptId &&
    completedSourceJournalObservationMatches(work, item),
  );
}

/** Recognize only the exact durably accepted writer wave; this grants no new issue. */
export function isAcceptedCompletedSourceWave(
  work: WorkState,
  journal: MastraSessionLedgerState,
  receipt: CompletedSourceReportRecoveryReceipt | null | undefined,
): boolean {
  const item = journal.items[0];

  return Boolean(
    receipt &&
    journal.research_wave_exposure === undefined &&
    journal.items.length === 1 &&
    item &&
    acceptedWriterItem(work, item, receipt),
  );
}

type CurrentRecoveryState = CompletedSourceReportRecoveryState & {
  initialReceipt: InitialSourceContinuationReceipt;
  host: {
    work: WorkState;
    ledger: NonNullable<HostStateSnapshot['ledger']>;
    workVersion: StateVersion;
    ledgerVersion: StateVersion;
  };
};

function requireCurrentRecoveryState(state: CompletedSourceReportRecoveryState): asserts state is CurrentRecoveryState {
  requireRecovery(
    state.host.work !== null &&
      state.host.ledger !== null &&
      state.host.workVersion !== null &&
      state.host.ledgerVersion !== null &&
      state.initialReceipt !== null &&
      state.journal !== null &&
      stateVersion(state.journal.version),
    'current Host, Journal, or initial lineage unavailable',
  );
}

function requireRecoveryFrontier(
  state: CompletedSourceReportRecoveryState,
  request: CompletedSourceReportRecoveryRequest,
  initial: InitialSourceContinuationReceipt,
): void {
  const frontier = state.frontierReceipt;

  if (request.frontierReceiptId === null) {
    requireRecovery(
      frontier === null &&
        request.frontierRequestDigest === null &&
        request.oldRuntimeCodeDigest === initial.request.currentRuntimeCodeDigest,
      'unexpected frontier lineage',
    );
  } else {
    requireRecovery(frontier !== null, 'frontier receipt missing');
    const validated = validateInitialSourceFrontierCodeRebindReceipt(frontier);
    requireRecovery(
      validated.original_receipt_id === request.frontierReceiptId &&
        validated.record.request_digest === request.frontierRequestDigest &&
        validated.original_receipt_id === initial.continuation_id &&
        validated.record.request.initialContinuationRequestDigest === initial.request_digest &&
        validated.record.prior_work.binding.runtime_code_digest === initial.request.currentRuntimeCodeDigest &&
        validated.current_runtime_code_digest === request.oldRuntimeCodeDigest,
      'frontier receipt does not precede the completed report recovery',
    );
  }
}

function requireRetainedReport(
  state: CurrentRecoveryState,
  request: CompletedSourceReportRecoveryRequest,
  record: CompletedSourceReportRecoveryRecord,
): void {
  const message = 'current Journal does not retain the exact completed report';
  const item = requireExactReport(state.journal.state, request, record, message);
  requireRecovery(canonicalJsonDigest(item.host_reservation) === request.sourceReservationDigest, message);
}

export function validateCompletedSourceReportRecoveryLineage(
  state: CompletedSourceReportRecoveryState,
): CompletedSourceReportRecoveryReceipt {
  const receipt = validateCompletedSourceReportRecoveryReceipt(state.recoveryReceipt);

  if (state.host.work && state.host.runtimeCodeContinuations?.length)
    state = {
      ...state,
      host: {
        ...state.host,
        work: projectQualifiedRuntimeCodeAncestor(
          state.host.work,
          state.host.runtimeCodeContinuations,
          receipt.record.work_version.revision,
        ),
      },
    };

  const record = receipt.record,
    request = record.request;

  requireCurrentRecoveryState(state);
  const initial = validateInitialSourceContinuationReceipt(state.initialReceipt);
  validateLifecycleReferencePreservation(
    record.successor_work.lifecycle.references,
    state.host.work.lifecycle.references,
  );

  const initialMatches = () =>
    initial.continuation_id === request.initialContinuationId &&
    initial.request_digest === request.initialContinuationRequestDigest &&
    initial.request.currentSourceScope.digest === request.originalSourceScopeDigest &&
    initial.request.sourceAuthorizationSha256 === request.originalSourceAuthorizationDigest &&
    record.prior_work.binding.runtime_code_digest === request.oldRuntimeCodeDigest &&
    record.prior_work.binding.work_source_revision === request.originalSourceScopeDigest;

  const runtimeMatches = () =>
    state.host.work.binding.runtime_code_digest === request.currentRuntimeCodeDigest &&
    state.host.work.binding.runtime_source_revision === request.currentRuntimeCodeDigest &&
    state.host.work.lifecycle.config_binding.runtime_code_digest === request.currentRuntimeCodeDigest &&
    state.host.work.binding.work_source_revision === request.originalSourceScopeDigest &&
    state.host.work.lifecycle.source_revision === request.originalSourceScopeDigest &&
    state.journal.state.source_scope?.digest === request.evolvedJournalSourceScopeDigest;

  const versionsAndIdentityMatch = () =>
    state.host.work.revision >= record.work_version.revision &&
    state.host.ledgerVersion.revision >= record.successor_ledger_version.revision &&
    state.journal.version.revision >= record.journal_version.revision &&
    equalsWorkIdentity(state.host.work, request.identity) &&
    state.journal.state.work_id === request.identity.work_id &&
    state.journal.state.attempt === request.attempt &&
    state.journal.state.run_id === state.host.work.execution.run_id;

  const preservesHistory = () =>
    same(recoveryWorkDescendantCore(record.successor_work), recoveryWorkDescendantCore(state.host.work)) &&
    preservesAttemptPrefix(record.successor_work, state.host.work) &&
    state.host.work.revision >= record.successor_work.revision &&
    state.journal.state.completed.length >= record.successor_journal.completed.length &&
    same(
      record.successor_journal.completed,
      state.journal.state.completed.slice(0, record.successor_journal.completed.length),
    );

  requireRecovery(
    initialMatches() && runtimeMatches() && versionsAndIdentityMatch() && preservesHistory(),
    'current Work/Journal is not a descendant of the recovery afterimage',
  );
  requireRecoveryFrontier(state, request, initial);
  requireRetainedReport(state, request, record);
  requireRecovery(
    validExpiredExecutionRebindChain(state.host.ledger, state.host.work, record),
    'current Work does not hold the retained execution-only claim',
  );

  return receipt;
}

/** Validate that the receipt is the current Work/Journal descendant before admitting later actions. */
export function validateCompletedSourceReportRecoveryCurrentWorkJoin(
  host: HostStateSnapshot,
  journal: { readonly version: StateVersion; readonly state: MastraSessionLedgerState },
  initialReceipt: InitialSourceContinuationReceipt,
  frontierReceipt: InitialSourceFrontierCodeRebindReceipt | null,
  recoveryReceipt: CompletedSourceReportRecoveryReceipt | null,
): CompletedSourceReportRecoveryReceipt {
  return validateCompletedSourceReportRecoveryLineage({
    host,
    journal,
    initialReceipt,
    frontierReceipt,
    recoveryReceipt,
  });
}
