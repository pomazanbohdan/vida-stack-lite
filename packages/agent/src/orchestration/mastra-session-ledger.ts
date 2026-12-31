/**
 * Session-ledger cluster, maintenance-fence contracts, and the initial-source
 * continuation receipt validators. Extracted from host-state.ts and
 * persistent-session-handoff.ts to break their import cycle: this module is a
 * neutral dependency of both and imports neither.
 */
import { lazyValidator } from '../contracts/schema-registry.js';
import { coordinationLedgerDigest, sameCoordinationStrings, type CoordinationLedger } from '../contracts/envelopes.js';
import {
  canonicalJsonWithDigest,
  isPlainRecord,
  type CanonicalJsonObject,
  type CanonicalJsonValue,
} from '../contracts/canonical-json-core.js';
import { canonicalJson, canonicalJsonDigest, freezeJsonValue } from '../contracts/public-ingress.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import { Database } from 'bun:sqlite';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  parseMastraLedgerItem,
  parseMastraSessionLedgerState,
  validateResearchJournalItem,
} from './mastra-session-ledger-codec.js';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  type AgentRuntimeConfig,
  type WorkItemSelection,
} from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { closeWorkspaceDatabaseWithAdmission } from '../config/storage-read-admission.js';
import {
  readWorkspaceMastraSqlRow,
  readLatestWorkspaceMastraSqlRow,
  decodeWorkspaceSqlPayload,
  snapshotWorkspaceSqlProjection,
  boundedWorkspacePayloadProjection,
  type WorkspaceMastraSqlRow,
} from '../config/host-persisted-row.js';
import { loadProjectSetContext } from '../config/project-context.js';
import { sameJson } from './completed-source-journal.js';
// Initial-source continuation receipt schemas moved verbatim to the
// initial-source-receipt-schemas leaf (B-E20bz53 SCC segment 8a-3a); the
// ledger keeps its isInitialSourceContinuationRequest validator by importing
// the request envelope schema from the leaf (same instance).
import { initialSourceContinuationRequestSchema } from './initial-source-receipt-schemas.js';
// Receipt validation leaf (B-E20bz58 SCC segment 8a-3b): the receipt validator,
// serializer, bound and comparable-value helpers moved verbatim to
// initial-source-receipt-validation.ts; the ledger keeps its receipt call sites
// and its sibling isInitialSourceContinuationRequest validator by importing the
// validator and types back from the leaf.
import {
  validateInitialSourceContinuationReceipt,
  type InitialSourceContinuationReceipt,
  type InitialSourceContinuationRequest,
} from './initial-source-receipt-validation.js';
import { correctiveExecutionSchema, type CorrectiveExecution } from './corrective-execution-contract.js';
import { allowsSharedInvocationForConfiguredSlots, type SessionHandoffContext } from './session-handoff.js';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import {
  snapshotDeclaredSources,
  type ScopedSourceChange,
  type ScopedSourceSnapshot,
} from './scoped-source-snapshot.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import { attachObservedSourcePreparation } from './source-preflight-operations.js';
import type { WorkflowSessionReservation } from '../runtime-kernel.js';
import type { HostStateStore } from '../host-state.js';
import {
  assertLedgerAdmissionOpen,
  hasLedgerRolloverSchema,
  runLedgerCandidate,
  unwrapLedgerCandidate,
} from '../config/host-ledger-rollover-schema.js';
import { transferWorkspacePausedReleaseLocator } from '../config/host-ledger-archive.js';
import {
  validateActivationUse,
  validateObservedActivationUseWritePlan,
  validateObservedResearchRecordPlan,
  type ActivationUse,
  type ObservedActivationUseWritePlan,
  type ObservedResearchRecordPlan,
} from '../research-journal-contract.js';
import { resolveTaskSourceRoot } from './task-source-binding.js';
import type { DocumentationVerificationContext } from '../lifecycle/lifecycle-state.js';
import type {
  EdictumWorkflowApprovalReceipt,
  HostGovernanceCapability,
  WorkflowApprovalConsumptionRecord,
} from '../governance/edictum-boundary.js';
import type {
  AssignmentAttempt,
  HostStateSnapshot,
  MigrationRebindReceipt,
  SessionProducerHandle,
  StateVersion,
  TaskSourceBinding,
  WorkIdentity,
  WorkState,
  WorkflowAttemptApprovalRequest,
} from '../host-state-types.js';
import type { DeliveredContinuationProof, DeliveredWorkContinuationAction } from './delivered-work-continuation.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';
// Maintenance-fence contracts and checked parsers moved verbatim to the
// maintenance-fence leaf (B-E20bz4 SCC segment); the ledger keeps its fence
// call sites by importing the parser from the leaf.
import { checkedMaintenanceFence } from './maintenance-fence.js';

// Work-session binding validation cluster moved verbatim to the work-session-binding
// leaf (B-E20bz10 SCC segment 2b, strategy v4 Track 3); the ledger keeps its
// local-session-inspection call sites by importing the validator from the leaf.
import { validateWorkSessionBinding } from './work-session-binding.js';
import { SHA256_HEX } from '../contracts/check-primitives.js';

type PayloadColumns = { readonly payload: unknown; readonly digest: unknown };

type StateColumns = PayloadColumns & { readonly revision: unknown };

type VersionColumns = Pick<StateColumns, 'revision' | 'digest'>;

type DispatchColumns = PayloadColumns & { readonly logical_action_id: unknown };

type Row = { version: StateVersion; value: unknown };

type InspectionEvidence = {
  readonly journal_version: StateVersion | null;
  readonly work_version: StateVersion | null;
  readonly ledger_version: StateVersion | null;
};

type LocalSessionDiagnosis = {
  readonly reason:
    | 'session_absent'
    | 'preparation_incomplete'
    | 'pending_observation'
    | 'expired_lease'
    | 'persisted_snapshot';
  readonly evidence: InspectionEvidence;
  readonly advisory_routes: readonly 'recover-unprepared-work'[];
  readonly rights_granted: false;
};

/** Classifies validated snapshot predicates; suggested inspection supplies no recovery authority. */
function localSessionDiagnosis(
  evidence: InspectionEvidence,
  hasLease: boolean,
  expired: boolean,
  hasPending: boolean,
): LocalSessionDiagnosis {
  const incomplete = evidence.work_version !== null && evidence.journal_version === null && hasLease;

  const reason = incomplete
    ? 'preparation_incomplete'
    : hasPending
      ? 'pending_observation'
      : hasLease && expired
        ? 'expired_lease'
        : evidence.work_version === null && evidence.journal_version === null
          ? 'session_absent'
          : 'persisted_snapshot';

  return {
    reason,
    evidence,
    advisory_routes: incomplete ? ['recover-unprepared-work'] : [],
    rights_granted: false,
  };
}

function journalItems(items: readonly unknown[]) {
  return items.map((item) => {
    if (
      !isPlainRecord(item) ||
      (item.issue_id !== null && !isStringValue(item.issue_id)) ||
      !isPlainRecord(item.request) ||
      !isStringValue(item.request.action_id) ||
      !isStringValue(item.request.stage_id) ||
      !Object.hasOwn(item, 'observation')
    )
      throw new Error('local session inspection: journal item is invalid');

    return {
      issue_id: item.issue_id,
      observation: item.observation,
      request: { action_id: item.request.action_id, stage_id: item.request.stage_id },
    };
  });
}

function isCoordinationLedger(value: unknown): value is CoordinationLedger {
  return (
    isPlainRecord(value) &&
    isStringValue(value.workspace_id) &&
    isNumberValue(value.revision) &&
    Array.isArray(value.tickets)
  );
}

function requireCoordinationLedger({ value }: Row): CoordinationLedger {
  if (!isCoordinationLedger(value)) throw new Error('local session inspection: coordination ledger is invalid');

  return value;
}

function readRow(
  db: Database,
  table: string,
  args: readonly (string | number)[],
  digest = canonicalJsonDigest,
): Row | null {
  const key =
    table === 'agent_host_mastra_session_ledger'
      ? 'workspace_id=? AND work_id=? AND attempt=?'
      : 'workspace_id=? AND kind=? AND id=?';

  const rawRow = db
    .query<StateColumns, (number | string)[]>(`SELECT revision,payload,digest FROM ${table} WHERE ${key}`)
    .get(...args);

  if (rawRow === null || rawRow === undefined) return null;

  return decodeInspectionRow(rawRow, digest);
}

function decodeInspectionRow(rawRow: StateColumns, digest: typeof canonicalJsonDigest): Row {
  if (!isPlainRecord(rawRow)) throw new Error('local session inspection: persisted row is invalid');
  const revision: unknown = rawRow.revision;
  const payload: unknown = rawRow.payload;
  const rowDigest: unknown = rawRow.digest;

  if (!isNumberValue(revision) || !isStringValue(payload) || !isStringValue(rowDigest))
    throw new Error('local session inspection: persisted row is invalid');
  const value: unknown = JSON.parse(payload);

  if (!Number.isSafeInteger(revision) || revision < 1 || digest(value) !== rowDigest)
    throw new Error('local session inspection: persisted row is invalid');

  return { version: { revision, digest: rowDigest }, value };
}

export type LocalSessionInspectionInput = {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly projectIds: readonly string[];
  readonly integrationsDigest: string;
  readonly workId: string;
  readonly attempt: number;
};

function inspectedJournalState(row: Row | null, input: LocalSessionInspectionInput, workspaceId: string) {
  if (!row) return null;
  const { value } = row;

  if (
    !isPlainRecord(value) ||
    value.schema !== 'MastraSessionLedger/v1' ||
    value.workspace_id !== workspaceId ||
    value.work_id !== input.workId ||
    value.attempt !== input.attempt ||
    !Array.isArray(value.items)
  )
    throw new Error('local session inspection: journal identity is invalid');

  const items: readonly unknown[] = value.items;

  return { items, run_id: value.run_id, corrective_execution: value.corrective_execution };
}

function inspectedWorkState(work: Row | null, input: LocalSessionInspectionInput, workspaceId: string) {
  if (!work) return null;
  const { value } = work;

  if (
    !validateWorkState(value) ||
    value.revision !== work.version.revision ||
    value.workspace_id !== workspaceId ||
    value.binding.repository_id !== input.config.repository.repository_id ||
    !sameCoordinationStrings(value.binding.project_ids, input.projectIds) ||
    value.binding.integrations_digest !== input.integrationsDigest ||
    value.binding.lifecycle_work_id !== input.workId
  )
    throw new Error('local session inspection: work identity is invalid');

  return value;
}

function assertInspectionBinding(
  input: LocalSessionInspectionInput,
  work: WorkState,
  journal: NonNullable<ReturnType<typeof inspectedJournalState>>,
) {
  if (journal.corrective_execution != null) {
    if (!isStringValue(journal.run_id)) throw new Error('local session inspection: work and journal run differ');
    validateWorkSessionBinding(
      work,
      {
        attempt: input.attempt,
        run_id: journal.run_id,
        corrective_execution: correctiveExecutionSchema.parse(journal.corrective_execution),
      },
      input.repositoryRoot,
    );
  } else if (journal.run_id !== work.execution.run_id)
    throw new Error('local session inspection: work and journal run differ');
}

function activeInspectionTicket(
  input: LocalSessionInspectionInput,
  lease: NonNullable<WorkState['lease']>,
  ledgerState: CoordinationLedger | null,
) {
  const ticket = ledgerState?.tickets.find((entry) => entry.ticket_id === lease.ticket_id);

  if (
    !ticket ||
    ticket.status !== 'active' ||
    ticket.thread_id !== lease.thread_id ||
    ticket.generation !== lease.generation ||
    ticket.work_id !== input.workId ||
    ticket.repository_id !== input.config.repository.repository_id ||
    !sameCoordinationStrings(ticket.project_ids, input.projectIds) ||
    ticket.integrations_digest !== input.integrationsDigest
  )
    throw new Error('local session inspection: work lease ticket is stale or foreign');

  return ticket;
}

function inspectLease(
  input: LocalSessionInspectionInput,
  lease: WorkState['lease'],
  ledgerState: CoordinationLedger | null,
) {
  if (!lease) return null;
  const { expires_at } = activeInspectionTicket(input, lease, ledgerState);

  return {
    ticket_id: lease.ticket_id,
    thread_id: lease.thread_id,
    generation: lease.generation,
    expires_at,
    expired: !expires_at || Date.parse(expires_at) <= Date.now(),
  };
}

function inspectionResult(
  input: LocalSessionInspectionInput,
  evidence: InspectionEvidence,
  inspectedWork: WorkState | null,
  lease: ReturnType<typeof inspectLease>,
  items: ReturnType<typeof journalItems>,
) {
  const pending = items
    .filter((item) => item.issue_id !== null && item.observation === null)
    .map((item) => ({
      action_id: item.request.action_id,
      issue_id: item.issue_id,
      stage_id: item.request.stage_id,
    }));

  return {
    schema: 'VidaLocalSessionInspection/v1',
    status: 'inspected',
    work_id: input.workId,
    attempt: input.attempt,
    ...evidence,
    lifecycle_phase: inspectedWork?.lifecycle.phase ?? null,
    execution_status: inspectedWork?.execution.status ?? null,
    lease,
    pending_actions: pending,
    recovery_required: pending.length > 0 || Boolean(lease?.expired),
    diagnosis: localSessionDiagnosis(evidence, lease !== null, lease?.expired ?? false, pending.length > 0),
  };
}

function readInspectionRows(input: LocalSessionInspectionInput, workspaceId: string, db: Database | null) {
  const workKey = JSON.stringify([
    input.config.repository.repository_id,
    input.projectIds,
    input.integrationsDigest,
    input.workId,
  ]);

  const journal = db && readRow(db, 'agent_host_mastra_session_ledger', [workspaceId, input.workId, input.attempt]);
  const work = db && readRow(db, 'agent_host_state', [workspaceId, 'work', workKey]);
  const ledger = db && readRow(db, 'agent_host_state', [workspaceId, 'ledger', 'shared'], coordinationLedgerDigest);

  const evidence = {
    journal_version: journal && journal.version,
    work_version: work && work.version,
    ledger_version: ledger && ledger.version,
  };

  return { journal, work, ledger, evidence };
}

export function inspectLocalSessionSnapshot(
  input: LocalSessionInspectionInput,
  workspaceId: string,
  db: Database | null,
) {
  const inspect = () => {
    const { journal, work, ledger, evidence } = readInspectionRows(input, workspaceId, db);
    const ledgerState = ledger ? requireCoordinationLedger(ledger) : null;
    const inspectedJournal = inspectedJournalState(journal, input, workspaceId);
    const inspectedWork = inspectedWorkState(work, input, workspaceId);

    if (ledgerState && (ledgerState.workspace_id !== workspaceId || ledgerState.revision !== ledger?.version.revision))
      throw new Error('local session inspection: coordination ledger is invalid');

    if (inspectedWork && inspectedJournal) assertInspectionBinding(input, inspectedWork, inspectedJournal);

    const items = inspectedJournal ? journalItems(inspectedJournal.items) : [];
    const lease = inspectLease(input, inspectedWork?.lease ?? null, ledgerState);

    return inspectionResult(input, evidence, inspectedWork, lease, items);
  };

  return db ? db.transaction(inspect).deferred() : inspect();
}

const sessionValidators = new Ajv2020({
  strict: true,
  allErrors: true,
});

function requestRoleMatchesConfiguredAssignment(config: AgentRuntimeConfig, request: SessionBridgeRequest): boolean {
  return (
    config.workflows[request.workflow_id]?.stages.find((stage) => stage.id === request.stage_id)?.assignments[
      request.assignment_index
    ]?.role === request.role
  );
}

function distinctReadonlyIssues(left: MastraLedgerItem, right: MastraLedgerItem): boolean {
  return (
    left !== right &&
    left.issue_id !== null &&
    right.issue_id !== null &&
    left.issue_id !== right.issue_id &&
    left.request.action_id !== right.request.action_id &&
    !left.host_reservation &&
    !right.host_reservation
  );
}

function sameInvocationContext(left: SessionBridgeRequest, right: SessionBridgeRequest): boolean {
  return (
    left.run_id === right.run_id &&
    left.wave_index === right.wave_index &&
    left.config_digest === right.config_digest &&
    left.scope_digest === right.scope_digest &&
    canonicalJsonDigest(left.configured_context_files ?? []) ===
      canonicalJsonDigest(right.configured_context_files ?? []) &&
    left.configured_context_digest === right.configured_context_digest
  );
}

/** The only configured slot pair allowed to share one caller-reported tool invocation. */
export function mayShareReadonlySessionInvocation(
  config: AgentRuntimeConfig,
  left: MastraLedgerItem,
  right: MastraLedgerItem,
  rightObservation: SessionBridgeObservation,
): boolean {
  return (
    distinctReadonlyIssues(left, right) &&
    requestRoleMatchesConfiguredAssignment(config, left.request) &&
    requestRoleMatchesConfiguredAssignment(config, right.request) &&
    allowsSharedInvocationForConfiguredSlots(config, left.request, right.request) &&
    sameInvocationContext(left.request, right.request) &&
    left.observation?.tool_call_ref === rightObservation.tool_call_ref &&
    left.observation?.agent_id === rightObservation.agent_id
  );
}

function reportedAction(state: MastraSessionLedgerState, observation: SessionBridgeObservation) {
  let first: MastraLedgerItem | undefined;
  let observed: MastraLedgerItem | undefined;
  let exact: MastraLedgerItem | undefined;
  let count = 0;

  function scan(items: readonly MastraLedgerItem[]) {
    for (const item of items) {
      if (item.request.action_id !== observation.action_id) continue;
      count++;
      first ??= item;

      if (item.observation === null) continue;
      observed ??= item;

      if (item.issue_id === observation.issue_id) exact ??= item;
    }
  }

  scan(state.items);

  for (const wave of state.completed) scan(wave.items);

  return { recorded: exact ?? observed ?? first, unique: count === 1 };
}

function allowsInvocationReference(
  config: AgentRuntimeConfig,
  state: MastraSessionLedgerState,
  item: MastraLedgerItem,
  observation: SessionBridgeObservation,
): boolean {
  const matches = (entry: MastraLedgerItem) => entry.observation?.tool_call_ref === observation.tool_call_ref;

  if (state.completed.some((wave) => wave.items.some(matches))) return false;
  let peer: MastraLedgerItem | undefined;

  for (const entry of state.items) {
    if (!matches(entry)) continue;

    if (peer) return false;
    peer = entry;
  }

  return !peer || mayShareReadonlySessionInvocation(config, peer, item, observation);
}

export function requireState(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

interface HostStatePayloadSqlRow extends StateVersion {
  readonly payload: string;
}

interface HostWorkStateSqlRow extends HostStatePayloadSqlRow {
  readonly work: WorkState;
}

function snapshotHostStatePayloadRow(input: StateColumns): HostStatePayloadSqlRow | null {
  const row = snapshotWorkspaceSqlProjection(input, ['revision', 'payload', 'digest'], 'agent_host_state');
  const { revision, payload, digest } = row;

  if (
    !isNumberValue(revision) ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !isStringValue(payload) ||
    !isStringValue(digest)
  )
    return null;

  return { revision, payload, digest };
}

function snapshotOwnerWorkStateRow(
  input: StateColumns,
  workId: string,
  runId: string,
  invalidMessage: string,
): HostWorkStateSqlRow | null {
  const row = snapshotHostStatePayloadRow(input);

  if (!row) throw new Error(invalidMessage);
  const work: unknown = JSON.parse(row.payload);
  requireState(isPlainRecord(work) && isPlainRecord(work.binding) && isPlainRecord(work.execution), invalidMessage);

  if (work.binding.lifecycle_work_id !== workId || work.execution.run_id !== runId) return null;

  if (!validateWorkState(work)) throw new Error(invalidMessage);

  return { ...row, work };
}

function snapshotStateVersionRow(input: VersionColumns, table: string): StateVersion | null {
  const row = snapshotWorkspaceSqlProjection(input, ['revision', 'digest'], table);
  const { revision, digest } = row;

  if (!isNumberValue(revision) || !Number.isSafeInteger(revision) || revision < 1 || !isStringValue(digest))
    return null;

  return { revision, digest };
}

function snapshotPayloadDigestRow(
  input: PayloadColumns,
  table: string,
): { readonly payload: string; readonly digest: string } | null {
  const row = snapshotWorkspaceSqlProjection(input, ['payload', 'digest'], table);
  const { payload, digest } = row;

  return isStringValue(payload) && isStringValue(digest) ? { payload, digest } : null;
}

/**
 * Key-set contract of the projected maintenance row at the single call site:
 * the snapshot projection snapshots exactly these keys and leaves values
 * unknown by design (the projection snapshots, it does not validate), so the
 * integrity gate names the concrete projected shape instead of an open
 * dictionary.
 */
type MaintenanceProjectedRow = {
  readonly workspace_id: unknown;
  readonly revision: unknown;
  readonly digest: unknown;
  readonly payload: unknown;
  readonly raw_payload_bytes: unknown;
};

function assertMaintenanceStateIntegrity(
  row: MaintenanceProjectedRow,
  workspaceId: string,
  value: ReturnType<typeof checkedMaintenanceFence>,
): void {
  requireState(
    row.workspace_id === workspaceId && row.revision === value.revision && row.digest === canonicalJsonDigest(value),
    'session maintenance state checksum invalid',
  );
}

/**
 * The repository-side boundary for the Codex Desktop adapter.  The Desktop
 * issuer is deliberately not implemented here: it must provide the opaque
 * host capability and an authenticated session/thread binding.  Keeping this
 * contract beside the durable host state lets every state mutation fail
 * closed until that external attestation exists.
 */
export interface CodexDesktopAdapterContract {
  readonly schema: 'CodexDesktopAdapterContract/v1';
  readonly issuer: 'codex-desktop';
  readonly session_id: string;
  readonly thread_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly integrations_digest: string;
  readonly principal: string;
  readonly repository_root: string;
  readonly config_digest: string;
  readonly schema_digest: string;
  readonly source_digest: string;
  readonly bundle_digest: string;
  readonly issuer_attestation_digest: string;
  readonly host_capability: HostGovernanceCapability;
  readonly services: {
    readonly runtime_revision: (...args: never[]) => unknown;
    readonly resolve_identity: (...args: never[]) => unknown;
    readonly verify_approval: (...args: never[]) => unknown;
    readonly cas_writer: (...args: never[]) => unknown;
    readonly workflow_attempts: {
      readonly claimWorkflowAssignment: (...args: never[]) => unknown;
      readonly completeWorkflowAttempt: (...args: never[]) => unknown;
      readonly markWorkflowAttemptUncertain: (...args: never[]) => unknown;
    };
  };
}

export interface ReconciliationGateBinding {
  readonly schema: 'ReconciliationGateBinding/v1';
  readonly operation_id: string;
  readonly manifest_digest: string;
  readonly request_digest: string;
  readonly bindings_digest: string;
  readonly closure_digest: string;
  readonly work: readonly { readonly identity: WorkIdentity; readonly version: StateVersion }[];
}

export interface ReconciliationGate {
  readonly schema: 'ReconciliationGate/v1';
  readonly revision: number;
  readonly status: 'open' | 'restoring' | 'restored' | 'closed';
  readonly binding: ReconciliationGateBinding;
  readonly fencing_token: string;
  readonly closed_work_version: StateVersion | null;
  readonly closed_ledger_version: StateVersion | null;
}

export interface WorkflowAttemptReceipt {
  readonly identity: WorkIdentity;
  readonly workVersion: StateVersion;
  readonly attempt: AssignmentAttempt;
  readonly maintenanceGeneration: number;
}

export interface HistoricalTerminalSynthesisProvenance {
  readonly schema: 'HistoricalTerminalSynthesisProvenance/v1';
  readonly body_ref: string;
  readonly input_ref: string;
  readonly report_ref: string;
  readonly followup_ref: string;
  readonly original_actor_id: string;
  readonly denial_status: 'blocked';
  readonly denial_code: string;
  readonly denial_message: string;
  readonly denial_reason_gap: 'GAP-VIDA-RUN-EXECUTION-001';
  readonly input_bytes_base64: string;
  readonly report_bytes_base64: string;
  readonly predecessor_refs: readonly { readonly result_id: string; readonly digest: string }[];
}

export interface HistoricalTerminalSynthesisCaptureRequest {
  readonly schema: 'HistoricalTerminalSynthesisCapture/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly nativeSessionHandle: string;
  readonly userRequestPointer: string;
  readonly requestIntent: 'next_work' | 'linked_correction';
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly documentationContext: DocumentationVerificationContext;
  readonly nextWork?: WorkState;
  readonly nextLedger?: CoordinationLedger;
  readonly bodyBytes: Uint8Array;
  readonly provenance: HistoricalTerminalSynthesisProvenance;
}

export type HistoricalTerminalSynthesisCaptureReadRequest = Pick<
  HistoricalTerminalSynthesisCaptureRequest,
  | 'schema'
  | 'identity'
  | 'attempt'
  | 'actionId'
  | 'issueId'
  | 'nativeSessionHandle'
  | 'userRequestPointer'
  | 'requestIntent'
  | 'expectedWork'
  | 'expectedLedger'
  | 'expectedJournal'
  | 'expectedMaintenanceGeneration'
  | 'bodyBytes'
  | 'provenance'
>;

/**
 * Concrete key/value contract of the persisted capture request body: the sole
 * producer (host-state historicalTerminalSynthesisCaptureRequest) builds this
 * exact shape from HistoricalTerminalSynthesisCaptureReadRequest, and the
 * read-back gate validates the same shape before digest comparison.
 */
type HistoricalTerminalSynthesisCaptureRequestBody = {
  readonly schema: 'HistoricalTerminalSynthesisCapture/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly action_id: string;
  readonly issue_id: string;
  readonly native_session_handle: string;
  readonly user_request_pointer: string;
  readonly request_intent: 'next_work' | 'linked_correction';
  readonly expected_work: StateVersion;
  readonly expected_ledger: StateVersion;
  readonly expected_journal: StateVersion;
  readonly expected_maintenance_generation: number;
  readonly body_base64: string;
  readonly provenance: HistoricalTerminalSynthesisProvenance;
};

export interface HistoricalTerminalSynthesisCaptureReceipt {
  readonly schema: 'HistoricalTerminalSynthesisCustodyReceipt/v1';
  readonly request_digest: string;
  readonly request: HistoricalTerminalSynthesisCaptureRequestBody;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly action_id: string;
  readonly issue_id: string;
  readonly terminal_status: 'known_terminal_unaccepted';
  readonly task_status: 'unfinished';
  readonly body_base64: string;
  readonly body_sha256: string;
  readonly body_byte_length: number;
  readonly provenance: HistoricalTerminalSynthesisProvenance;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly journal_version: StateVersion;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
}

export interface HistoricalTerminalSynthesisCaptureResult {
  readonly snapshot: HostStateSnapshot;
  readonly request_digest: string;
  readonly receipt: HistoricalTerminalSynthesisCaptureReceipt;
}

/** Host-local source permission bound to the exact Host-created pending request. */

export interface CanonicalHostSourceWriteApproval {
  readonly schema: 'CanonicalHostSourceWriteApproval/v1';
  readonly principal: string;
  readonly request: WorkflowAttemptApprovalRequest;
  readonly receipt: EdictumWorkflowApprovalReceipt;
}

export interface WorkflowAttemptApprovalVerifier {
  readonly principal: string;
  readonly verify: (
    request: WorkflowAttemptApprovalRequest,
  ) => EdictumWorkflowApprovalReceipt | null | Promise<EdictumWorkflowApprovalReceipt | null>;
}

export interface WorkflowAttemptApprovalAuthorization {
  readonly receipt: WorkflowAttemptReceipt;
  readonly approval: WorkflowApprovalConsumptionRecord | null;
}

export interface MigrationRebindRequest {
  readonly identity: WorkIdentity;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedMaintenanceGeneration?: number;
  readonly sourceSha256: string;
  readonly migrationId: string;
  readonly decisionPointer: string;
}

export type MigrationRebindAuthorization = Omit<MigrationRebindReceipt, 'issued_run_id' | 'source_work_digest'>;

export interface DeliveredWorkContinuationReceipt {
  readonly schema: 'DeliveredWorkContinuationReceipt/v1';
  readonly continuation_id: string;
  readonly attempt: number;
  readonly request_digest: string;
  readonly authorization: DeliveredWorkContinuationAuthorization;
  readonly request: DeliveredWorkContinuationRequest;
  readonly prior_work: WorkState;
  readonly prior_ledger: CoordinationLedger;
  readonly prior_journal: MastraSessionLedgerState;
  readonly prior_work_version: StateVersion;
  readonly prior_ledger_version: StateVersion;
  readonly prior_journal_version: StateVersion;
  readonly historical_capture: HistoricalTerminalSynthesisCaptureReceipt | null;
  readonly frontier_snapshot?: { readonly snapshot_bytes_base64: string; readonly snapshot_sha256: string };
  readonly successor_work: WorkState;
  readonly successor_ledger: CoordinationLedger;
  readonly successor_binding: WorkState['binding'];
  readonly successor_journal: MastraSessionLedgerState;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly journal_version: StateVersion;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
  readonly status: 'action_ready';
}

export function isInitialSourceContinuationRequest<Candidate>(
  candidate: Candidate,
): candidate is Candidate & InitialSourceContinuationRequest {
  return initialSourceContinuationRequestSchema.safeParse(candidate).success;
}

/** The exact finite continuation offer accepted by HostState. */
export interface DeliveredWorkContinuationRequest {
  readonly schema: 'DeliveredWorkContinuationRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly nativeSessionHandle: string;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly priorConfigDigest: string;
  readonly targetConfigDigest: string;
  readonly targetSchemaDigest: string;
  readonly targetProjectContextDigest: string;
  readonly priorRuntimeCodeDigest: string;
  readonly targetRuntimeCodeDigest: string;
  readonly forwardOperationId: string;
  readonly parentManifestDigest: string;
  readonly successorManifestDigest: string;
  /** Explicit current snapshot of the original accepted scope; no digest-only fallback is valid. */
  readonly currentSourceScope: ScopedSourceSnapshot;
  /** Exact before/after entries authorized by the accepted Source transition. */
  readonly authorizedSourceChanges: readonly ScopedSourceChange[];
  readonly sourceTransition: DeliveredContinuationProof;
  readonly action: DeliveredWorkContinuationAction;
  readonly originalRequestPointer: string;
}

export interface DeliveredWorkContinuationAuthorization {
  readonly schema: 'VidaDeliveredWorkContinuationAuthorization/v1';
  readonly request_digest: string;
  readonly principal: string;
  readonly transition_digest: string;
  readonly action_digest: string;
}

export interface MastraLedgerItem {
  readonly request: SessionBridgeRequest;
  readonly issue_id: string | null;
  readonly observation: SessionBridgeObservation | null;
  readonly host_reservation?: WorkflowSessionReservation;
  readonly research_activation?: { readonly use: ActivationUse; readonly plan: ObservedActivationUseWritePlan };
  readonly research_normalization?: ObservedResearchRecordPlan;
}

export interface MastraSessionLedgerState {
  readonly schema: 'MastraSessionLedger/v1';
  readonly workspace_id: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly run_id: string;
  readonly pre_engine_preparation?: true;
  readonly corrective_execution?: CorrectiveExecution | null;
  readonly source_scope?: ScopedSourceSnapshot | null;
  /** Current research wave: local preparation is resumable until exposure may have occurred. */
  readonly research_wave_exposure?: 'preparing' | 'possible';
  readonly step_id: string | null;
  readonly items: readonly MastraLedgerItem[];
  readonly completed: readonly { readonly step_id: string; readonly items: readonly MastraLedgerItem[] }[];
}

export interface MastraSessionLedgerSnapshot {
  readonly version: StateVersion;
  readonly state: MastraSessionLedgerState;
  readonly resume_status: 'ready' | 'issued_outcome_uncertain' | 'ready_to_resume' | 'blocked' | 'complete';
}

/** The native synthesis report remains immutable in this additive correction receipt. */
export interface SynthesisObservationCorrectionPlan {
  readonly schema: 'VidaSynthesisObservationCorrectionPlan/v1';
  readonly correction_id: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly workspace_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly integrations_digest: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly action_id: string;
  readonly prior_issue_id: string;
  readonly native_session_handle: string;
  readonly owner_correction_pointer: string;
  readonly config_digest: string;
  readonly source_digest: string;
  readonly predecessor_refs: readonly { readonly result_id: string; readonly digest: string }[];
  readonly catalog_digest: string;
  readonly expected_work: StateVersion;
  readonly expected_ledger: StateVersion;
  readonly expected_journal: StateVersion;
  readonly original_item: MastraLedgerItem;
  readonly digest: string;
}

const correctionStateVersionSchema = z
  .object({
    revision: z.number(),
    digest: z.string(),
  })
  .passthrough();

const synthesisCorrectionReceiptSchema = z
  .object({
    schema: z.literal('VidaSynthesisObservationCorrectionPlan/v1'),
    correction_id: z.string(),
    actor: z.string(),
    timestamp: z.string(),
    workspace_id: z.string(),
    repository_id: z.string(),
    project_ids: z.array(z.string()),
    integrations_digest: z.string(),
    work_id: z.string(),
    attempt: z.number(),
    action_id: z.string(),
    prior_issue_id: z.string(),
    native_session_handle: z.string(),
    owner_correction_pointer: z.string(),
    config_digest: z.string(),
    source_digest: z.string(),
    predecessor_refs: z.array(
      z
        .object({
          result_id: z.string(),
          digest: z.string(),
        })
        .passthrough(),
    ),
    catalog_digest: z.string(),
    expected_work: correctionStateVersionSchema,
    expected_ledger: correctionStateVersionSchema,
    expected_journal: correctionStateVersionSchema,
    original_item: z.unknown(),
    digest: z.string(),
  })
  .passthrough();

interface ParsedSynthesisCorrectionReceipt {
  readonly plan: SynthesisObservationCorrectionPlan;
  readonly digest: string;
  readonly body: CanonicalJsonObject;
}

function parseSynthesisCorrectionReceipt(value: CanonicalJsonValue): ParsedSynthesisCorrectionReceipt | null {
  if (!isPlainRecord(value)) return null;
  const parsed = synthesisCorrectionReceiptSchema.safeParse(value);

  if (!parsed.success) return null;
  let originalItem: MastraLedgerItem;

  try {
    originalItem = parseMastraLedgerItem(parsed.data.original_item);
  } catch {
    return null;
  }

  const { digest, ...body } = value;

  if (!isStringValue(digest)) return null;

  return {
    plan: { ...parsed.data, original_item: originalItem },
    digest,
    body,
  };
}

interface ReadOnlyDispatchPlanFields {
  readonly digest: string;
  readonly repair_id: string;
  readonly workspace_id: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly logical_action_id: string;
  readonly prior_issue_id: string;
  readonly prior_native_handle: string;
  readonly prior_activation: unknown;
  readonly dispatch_action_id: string;
  readonly replacement_issue_id: string;
  readonly request_digest: string;
  readonly scope_digest: string;
  readonly config_digest: string;
  readonly source_digest: string;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly mastra_version: StateVersion;
  readonly replacement_generation: 1;
  readonly status: 'prepared';
}

type ReadOnlyDispatchPlan = ReadOnlyDispatchPlanFields &
  (
    | { readonly schema: 'VidaReadOnlyDispatchRepairPlan/v1'; readonly maintenance_generation?: unknown }
    | {
        readonly schema: 'VidaReadOnlyDispatchRepairPlan/v2';
        readonly maintenance_generation: number;
        readonly repository_id: string;
        readonly project_ids: readonly string[];
        readonly integrations_digest: string;
      }
  );

const dispatchPlanFields = {
  schema: { enum: ['VidaReadOnlyDispatchRepairPlan/v1', 'VidaReadOnlyDispatchRepairPlan/v2'] },
  digest: { type: 'string' },
  repair_id: { type: 'string' },
  workspace_id: { type: 'string' },
  work_id: { type: 'string' },
  attempt: { type: 'number' },
  logical_action_id: { type: 'string' },
  prior_issue_id: { type: 'string' },
  prior_native_handle: { type: 'string' },
  prior_activation: {},
  dispatch_action_id: { type: 'string' },
  replacement_issue_id: { type: 'string' },
  request_digest: { type: 'string' },
  scope_digest: { type: 'string' },
  config_digest: { type: 'string' },
  source_digest: { type: 'string' },
  work_version: { $ref: '#/$defs/stateVersion' },
  ledger_version: { $ref: '#/$defs/stateVersion' },
  mastra_version: { $ref: '#/$defs/stateVersion' },
  replacement_generation: { const: 1 },
  status: { const: 'prepared' },
};

const validDispatchPlan = lazyValidator(() =>
  sessionValidators.compile<ReadOnlyDispatchPlan>({
    type: 'object',
    required: Object.keys(dispatchPlanFields),
    properties: { ...dispatchPlanFields, maintenance_generation: {} },
    additionalProperties: true,
    $defs: {
      stateVersion: {
        type: 'object',
        required: ['revision', 'digest'],
        properties: { revision: { type: 'number' }, digest: { type: 'string' } },
        additionalProperties: true,
      },
    },
    allOf: [
      {
        if: { properties: { schema: { const: 'VidaReadOnlyDispatchRepairPlan/v2' } } },
        then: {
          required: ['maintenance_generation', 'repository_id', 'project_ids', 'integrations_digest'],
          properties: {
            maintenance_generation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
            repository_id: { type: 'string' },
            project_ids: { type: 'array', items: { type: 'string' } },
            integrations_digest: { type: 'string' },
          },
        },
      },
    ],
  }),
);

function parseReadOnlyDispatchPlanRow(
  input: DispatchColumns,
  workspaceId: string,
  workId: string,
  attempt: number,
  expectedActionId?: string,
): ReadOnlyDispatchPlan {
  const invalid = 'read-only dispatch repair plan is invalid';

  const row = snapshotWorkspaceSqlProjection(
    input,
    ['logical_action_id', 'payload', 'digest'],
    'read-only dispatch repair plan',
  );

  requireState(
    isStringValue(row.payload) && isStringValue(row.digest) && isStringValue(row.logical_action_id),
    invalid,
  );
  const plan: unknown = JSON.parse(row.payload);
  requireState(validDispatchPlan(plan), invalid);
  const { digest, ...body } = plan;
  requireState(
    plan.workspace_id === workspaceId &&
      plan.work_id === workId &&
      plan.attempt === attempt &&
      plan.logical_action_id === row.logical_action_id &&
      (expectedActionId === undefined || plan.logical_action_id === expectedActionId) &&
      row.digest === digest &&
      canonicalJsonDigest(body) === digest,
    invalid,
  );

  return plan;
}

interface ReadOnlyDispatchActivation {
  readonly schema: 'VidaReadOnlyDispatchActivation/v1';
  readonly plan_digest: string;
  readonly logical_action_id: string;
  readonly dispatch_action_id: string;
  readonly issue_id: string;
  readonly prior_issue_id: string;
  readonly generation: 1;
}

function parseReadOnlyDispatchActivation(
  value: CanonicalJsonValue,
  actionId: string,
): ReadOnlyDispatchActivation | null {
  if (!isPlainRecord(value)) return null;
  const { schema, plan_digest, logical_action_id, dispatch_action_id, issue_id, prior_issue_id, generation } = value;

  if (
    schema !== 'VidaReadOnlyDispatchActivation/v1' ||
    !isStringValue(plan_digest) ||
    logical_action_id !== actionId ||
    !isStringValue(dispatch_action_id) ||
    !isStringValue(issue_id) ||
    !isStringValue(prior_issue_id) ||
    generation !== 1
  )
    return null;

  return { ...value, schema, plan_digest, logical_action_id, dispatch_action_id, issue_id, prior_issue_id, generation };
}

export function mastraLedgerStatus(state: MastraSessionLedgerState): MastraSessionLedgerSnapshot['resume_status'] {
  if (state.step_id === null) return 'blocked';

  if (state.items.some((item) => item.issue_id !== null && item.observation === null))
    return 'issued_outcome_uncertain';

  if (state.items.length > 0 && state.items.every((item) => item.observation !== null))
    return state.items.some((item) => item.observation?.status === 'reported_failed') ? 'blocked' : 'ready_to_resume';

  return 'ready';
}

function matchesVersion(actual: StateVersion, expected: StateVersion): boolean {
  return actual.revision === expected.revision && actual.digest === expected.digest;
}

function matchesCorrectionOwner(
  row: HostWorkStateSqlRow,
  plan: SynthesisObservationCorrectionPlan,
  stageId: string,
): boolean {
  const owner = row.work;

  return (
    owner.lease === null &&
    owner.execution.status === 'suspended' &&
    owner.binding.repository_id === plan.repository_id &&
    sameJson(owner.binding.project_ids, plan.project_ids) &&
    owner.binding.integrations_digest === plan.integrations_digest &&
    owner.binding.config_digest === plan.config_digest &&
    owner.binding.work_source_revision === plan.source_digest &&
    owner.artifacts.every((artifact) => artifact.schema !== 'ResearchSynthesis/v1' || artifact.stage_id !== stageId) &&
    matchesVersion(row, plan.expected_work) &&
    canonicalJsonDigest(owner) === row.digest
  );
}

type SessionWorkflowStatus = 'suspended' | 'success' | 'failed' | 'canceled' | 'unknown';

function assertSyncRequests(
  stepId: string | null,
  workflowStatus: SessionWorkflowStatus,
  requests: readonly SessionBridgeRequest[],
  runId: string,
): void {
  requireState(
    stepId === null || workflowStatus === 'suspended' || workflowStatus === 'unknown',
    'terminal workflow cannot have suspended requests',
  );
  requireState(
    (stepId === null && requests.length === 0) ||
      (stepId !== null && requests.length > 0 && requests.every((request) => request.run_id === runId)),
    'Mastra session snapshot has invalid suspended requests',
  );
}

function assertCorrectiveRequests(state: MastraSessionLedgerState, requests: readonly SessionBridgeRequest[]): void {
  requireState(
    requests.every((request) => sameJson(request.corrective_execution ?? null, state.corrective_execution ?? null)),
    'Mastra corrective request authority differs',
  );
}

function matchesReservationTarget(
  reservation: WorkflowSessionReservation,
  item: MastraLedgerItem,
  state: MastraSessionLedgerState,
) {
  return (
    reservation.request.workItemId === state.work_id &&
    reservation.request.stageId === item.request.stage_id &&
    reservation.request.assignmentIndex === item.request.assignment_index
  );
}

function matchesLedgerReservation(item: MastraLedgerItem, state: MastraSessionLedgerState) {
  const reservation = item.host_reservation;

  if (reservation === undefined) return true;

  return (
    reservation.schema === 'WorkflowSessionReservation/v1' &&
    Boolean(reservation.receipt.attempt.attempt_id) &&
    reservation.receipt.attempt.correction_generation === (state.corrective_execution?.correction_generation ?? 0) &&
    sameJson(
      reservation.receipt.attempt.correction_authorization ?? null,
      state.corrective_execution?.authorization ?? null,
    ) &&
    matchesReservationTarget(reservation, item, state)
  );
}

function matchesLedgerObservation(item: MastraLedgerItem) {
  return (
    item.observation === null ||
    (item.observation.action_id === item.request.action_id &&
      item.observation.issue_id === item.issue_id &&
      item.observation.host_attempt_id === item.host_reservation?.receipt.attempt.attempt_id)
  );
}

function matchesLedgerItem(item: MastraLedgerItem, state: MastraSessionLedgerState) {
  return (
    item.request?.run_id === state.run_id &&
    sameJson(item.request.corrective_execution ?? null, state.corrective_execution ?? null) &&
    item.request?.scope_digest &&
    (item.issue_id === null || isStringValue(item.issue_id)) &&
    matchesLedgerReservation(item, state) &&
    matchesLedgerObservation(item) &&
    validateResearchJournalItem(item, state)
  );
}

function issuesProjection(before: MastraSessionLedgerState, after: MastraSessionLedgerState) {
  // Preparing reserves the whole wave. A replacement can regain an activation after exposure.
  if (after.research_wave_exposure === 'preparing') return before.research_wave_exposure !== 'preparing';

  return after.items.some((item, index) => {
    const prior = before.items[index];

    if (item.research_activation && !prior?.research_activation) return true;

    return item.issue_id && !prior?.issue_id && item.request.stage_id === 'review_source_prewrite';
  });
}

function researchStage(config: AgentRuntimeConfig, item: MastraLedgerItem) {
  const stage = config.workflows[item.request.workflow_id]?.stages.find(
    (candidate) => candidate.id === item.request.stage_id,
  );

  return stage?.produces.includes('ResearchResult/v1') || stage?.produces.includes('ResearchSynthesis/v1');
}

function assertReportScope(
  state: MastraSessionLedgerState,
  item: MastraLedgerItem,
  observation: SessionBridgeObservation,
  sourceScope: ScopedSourceSnapshot | null,
) {
  if (item.host_reservation && observation.status === 'reported_complete') {
    requireState(
      state.source_scope !== undefined && sourceScope !== null && Array.isArray(observation.changed_paths),
      'source-writing observation needs a scoped source change set',
    );
    const changed = compareScopedSourceSnapshots(state.source_scope!, sourceScope!).map((entry) => entry.path);
    requireState(
      canonicalJsonDigest(changed) === canonicalJsonDigest([...observation.changed_paths!].sort()),
      'source-writing observation differs from actual scoped file changes',
    );
  } else if (!item.host_reservation && state.source_scope)
    requireState(
      sourceScope?.digest === state.source_scope.digest,
      'read-only observation cannot rebase changed source',
    );
}

function assertSyncScope(prior: MastraSessionLedgerState['source_scope'], next: ScopedSourceSnapshot | null) {
  if (prior)
    requireState(
      next?.digest === prior.digest,
      'Mastra session scoped source changed; affected evidence must be revalidated',
    );
}

function awaitingCorrectiveSuspension(state: MastraSessionLedgerState) {
  return (
    state.corrective_execution && state.step_id === null && state.items.length === 0 && state.completed.length === 0
  );
}

function nextWave(
  { research_wave_exposure: _exposure, ...state }: MastraSessionLedgerState,
  stepId: string | null,
  requests: readonly SessionBridgeRequest[],
) {
  return { ...state, step_id: stepId, items: pendingWaveItems(requests) };
}

function pendingWaveItems(requests: readonly SessionBridgeRequest[]): MastraLedgerItem[] {
  return requests.map((request) => ({ request, issue_id: null, observation: null }));
}

/** A CAS issue/outcome journal, deliberately without its own workflow stage scheduler. */
export class MastraSessionLedger {
  readonly #database: Database;
  readonly hostState: HostStateStore;
  readonly #config: AgentRuntimeConfig;
  readonly #workspaceId: string;
  readonly #configDigest: string;
  readonly #repositoryRoot: string;
  readonly #openedMaintenanceGeneration: number;
  readonly #inspection: boolean;
  #producerSync: SessionProducerHandle | undefined;

  constructor(
    database: Database,
    workspaceId: string,
    config: AgentRuntimeConfig,
    repositoryRoot: string,
    hostState: HostStateStore,
    inspection = false,
  ) {
    this.#database = database;
    this.#inspection = inspection;
    this.#workspaceId = workspaceId;
    this.#config = config;
    this.#configDigest = runtimeConfigDigest(config);
    this.#repositoryRoot = repositoryRoot;
    this.hostState = hostState;
    Object.defineProperty(this, 'hostState', { writable: false, configurable: false });
    this.#openedMaintenanceGeneration = this.#maintenanceState().generation;

    if (!inspection) {
      database.exec('PRAGMA synchronous=FULL');
      database.exec(
        'CREATE TABLE IF NOT EXISTS agent_host_mastra_session_ledger (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id, work_id, attempt))',
      );
    }
  }

  close(): void {
    closeWorkspaceDatabaseWithAdmission(this.#database);
  }

  inspectSession(input: Omit<LocalSessionInspectionInput, 'repositoryRoot' | 'config'>) {
    requireState(this.#inspection, 'Mastra session inspection requires its read-only ledger');

    return inspectLocalSessionSnapshot(
      { ...input, repositoryRoot: this.#repositoryRoot, config: this.#config },
      this.#workspaceId,
      this.#database,
    );
  }

  /** Read the Host-owned receipt only for this fresh, exact ProjectContext. */
  readInitialSourceContinuationReceipt(
    identity: WorkIdentity,
    attempt: number,
  ): InitialSourceContinuationReceipt | null {
    this.#assertFreshConfig();

    const project = loadProjectSetContext(
      this.#repositoryRoot,
      this.#config,
      identity.repository_id,
      identity.project_ids,
    );

    requireState(
      project.repository_id === identity.repository_id &&
        sameJson(project.project_ids, identity.project_ids) &&
        project.integrations_digest === identity.integrations_digest &&
        Number.isSafeInteger(attempt) &&
        attempt > 0,
      'initial-source receipt ProjectContext or attempt differs',
    );
    const receipt = this.hostState.readInitialSourceContinuationReceipt(identity, attempt);

    return receipt ? validateInitialSourceContinuationReceipt(receipt) : null;
  }

  sessionProducerBinding() {
    return {
      database: this.#database,
      host: this.hostState,
      repositoryRoot: this.#repositoryRoot,
      config: this.#config,
      workspaceId: this.#workspaceId,
    };
  }

  beginSessionProducer(args: {
    selection: WorkItemSelection;
    context: SessionHandoffContext;
    workflowId: string;
    runId: string;
    projectIds: readonly string[];
    phase: 'initialize' | 'start' | 'resume';
    resumeIntent?: { readonly stepId: string; readonly observations: readonly SessionBridgeObservation[] };
    sourceScope?: ScopedSourceSnapshot | null;
  }): SessionProducerHandle {
    this.#assertFreshConfig();

    const project = loadProjectSetContext(
      this.#repositoryRoot,
      this.#config,
      this.#config.repository.repository_id,
      args.projectIds,
    );

    const host = this.hostState.readHostStateSnapshot({
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: args.context.work_id,
    });

    const journal = this.#read(args.context.work_id, args.context.attempt);

    return this.hostState.beginSessionProducer(this, {
      ...args,
      repositoryRoot: this.#repositoryRoot,
      config: this.#config,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: journal?.version ?? null,
      maintenanceGeneration: host.maintenanceGeneration,
    });
  }

  syncFromSessionProducer(
    handle: SessionProducerHandle,
    ...args: Parameters<MastraSessionLedger['sync']>
  ): MastraSessionLedgerSnapshot {
    requireState(this.#producerSync === undefined, 'nested producer journal sync forbidden');
    this.hostState.assertSessionProducerCurrent(handle);
    this.#producerSync = handle;

    try {
      return this.sync(...args);
    } finally {
      this.#producerSync = undefined;
    }
  }

  #assertJournalWritesAllowed(): void {
    this.hostState.assertSessionProducerJournalWriteAllowed(this.#producerSync);
  }

  #assertFreshConfig(): void {
    requireState(
      runtimeConfigDigest(loadRuntimeConfig(this.#repositoryRoot)) === this.#configDigest,
      'Mastra session root configuration changed during attempt',
    );
  }

  #maintenanceState() {
    const result = this.#database
      .query(
        'SELECT workspace_id,revision,digest,' +
          boundedWorkspacePayloadProjection +
          ' FROM agent_host_maintenance WHERE workspace_id=?',
      )
      .get(this.#workspaceId);

    if (!result) return { generation: 0, status: null };

    const row = snapshotWorkspaceSqlProjection(
      result,
      ['workspace_id', 'revision', 'digest', 'payload', 'raw_payload_bytes'],
      'agent_host_maintenance',
    );

    const value = checkedMaintenanceFence(
      decodeWorkspaceSqlPayload(row.payload, row.raw_payload_bytes, 'agent_host_maintenance', this.#database).value,
    );

    // SAFETY: snapshotWorkspaceSqlProjection threw unless the row carried exactly the
    // projected key set; claimed the concrete maintenance row shape.
    assertMaintenanceStateIntegrity(row as MaintenanceProjectedRow, this.#workspaceId, value);

    return { generation: value.generation, status: value.status };
  }
  #assertWorkingGeneration(): void {
    const current = this.#maintenanceState();
    requireState(
      current.status !== 'held' && current.generation === this.#openedMaintenanceGeneration,
      'session journal is fenced by maintenance generation',
    );
  }

  #read(
    workId: string,
    attempt: number | undefined,
    readRow: () => WorkspaceMastraSqlRow | null = () =>
      attempt === undefined
        ? readLatestWorkspaceMastraSqlRow(this.#database, this.#workspaceId, workId)
        : readWorkspaceMastraSqlRow(this.#database, this.#workspaceId, workId, attempt),
  ): MastraSessionLedgerSnapshot | null {
    this.#assertFreshConfig();
    this.#assertWorkingGeneration();
    const row = readRow();

    if (!row) return null;
    const state = parseMastraSessionLedgerState(row.value);
    requireState(
      state?.schema === 'MastraSessionLedger/v1' &&
        state.workspace_id === this.#workspaceId &&
        state.work_id === workId &&
        state.attempt === row.attempt &&
        isStringValue(state.run_id),
      'Mastra session ledger identity is invalid',
    );

    if (state.source_scope)
      requireState(
        state.source_scope.schema === 'ScopedSourceSnapshot/v1' &&
          state.source_scope.digest ===
            canonicalJsonDigest({
              schema: state.source_scope.schema,
              entries: state.source_scope.entries,
            }),
        'Mastra session source scope digest is invalid',
      );

    if (state.corrective_execution) {
      const execution = correctiveExecutionSchema.parse(state.corrective_execution);
      requireState(state.run_id === execution.engine_run_id, 'corrective engine run differs');
      this.hostState.assertCorrectiveExecutionForWork(workId, state.attempt, execution);
    }

    requireState(
      state.items.every((item) => matchesLedgerItem(item, state)) &&
        state.completed.every((wave) => wave.items.every((item) => matchesLedgerItem(item, state))),
      'Mastra session ledger item binding is invalid',
    );

    return freezeJsonValue({
      version: { revision: row.revision, digest: row.digest },
      state,
      resume_status: mastraLedgerStatus(state),
    });
  }

  resume(workId: string, attempt: number): MastraSessionLedgerSnapshot | null {
    return this.#read(workId, attempt);
  }

  /** Read the latest current-v1 journal for a work item without creating or changing state. */
  currentSnapshot(workId: string): MastraSessionLedgerSnapshot | null {
    requireState(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(workId), 'session work ID is invalid');

    return this.#read(workId, undefined);
  }

  #writeJournal(
    workId: string,
    attempt: number,
    expected: StateVersion,
    state: MastraSessionLedgerState,
    conflict: string,
  ): void {
    const statement = this.#database.query(
      'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
    );

    const { json, digest } = canonicalJsonWithDigest(state);

    const result = statement.run(
      expected.revision + 1,
      json,
      digest,
      this.#workspaceId,
      workId,
      attempt,
      expected.revision,
      expected.digest,
    );

    requireState(result.changes === 1, conflict);
  }

  #change(
    workId: string,
    attempt: number,
    expected: StateVersion,
    update: (state: MastraSessionLedgerState) => MastraSessionLedgerState,
    preparedStart?: SessionProducerHandle,
  ): MastraSessionLedgerSnapshot {
    requireState(!this.#database.inTransaction, 'nested Mastra ledger transaction is forbidden');

    const result = this.#database
      .transaction(() => {
        if (!preparedStart) this.#assertJournalWritesAllowed();
        this.#assertWorkingGeneration();
        const current = this.#read(workId, attempt);
        requireState(
          current?.version.revision === expected.revision && current.version.digest === expected.digest,
          'Mastra session ledger compare-and-swap conflict',
        );
        requireState(
          Boolean(current.state.pre_engine_preparation) === Boolean(preparedStart),
          'Mastra preparation has no engine wave',
        );
        const state = update(current.state);

        if (preparedStart) this.hostState.assertSessionProducerPreparedStart(this, preparedStart, state);

        this.#assertFreshConfig();
        const projecting = issuesProjection(current.state, state);

        const persist = () => {
          this.#writeJournal(workId, attempt, expected, state, 'Mastra session ledger compare-and-swap conflict');

          if (projecting) this.hostState.assertIssuedProjectionReserve();

          return this.#read(workId, attempt)!;
        };

        return projecting && hasLedgerRolloverSchema(this.#database)
          ? runLedgerCandidate(this.#database, this.#workspaceId, persist)
          : { value: persist() };
      })
      .immediate();

    return unwrapLedgerCandidate(result);
  }

  #readDispatchPlan(workId: string, attempt: number, actionId: string): ReadOnlyDispatchPlan | null {
    const table = this.#database
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_readonly_dispatch_repair'")
      .get();

    if (!table) return null;

    const row = this.#database
      .query<DispatchColumns, [string, string, number, string]>(
        'SELECT logical_action_id,payload,digest FROM agent_host_readonly_dispatch_repair WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=? AND generation=1',
      )
      .get(this.#workspaceId, workId, attempt, actionId);

    if (!row) return null;

    return parseReadOnlyDispatchPlanRow(row, this.#workspaceId, workId, attempt, actionId);
  }

  #readDispatchActivation(workId: string, attempt: number, actionId: string): ReadOnlyDispatchActivation | null {
    const table = this.#database
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_readonly_dispatch_activation'")
      .get();

    if (!table) return null;

    const input = this.#database
      .query<PayloadColumns, [string, string, number, string]>(
        'SELECT payload,digest FROM agent_host_readonly_dispatch_activation WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=?',
      )
      .get(this.#workspaceId, workId, attempt, actionId);

    if (!input) return null;
    const row = snapshotPayloadDigestRow(input, 'agent_host_readonly_dispatch_activation');

    if (!row) throw new Error('read-only dispatch activation is invalid');
    // SAFETY: the write side persists canonicalJson(activation) and the digest gate below
    // proves canonicality; claimed CanonicalJsonValue for the narrowed parser.
    const value = JSON.parse(row.payload) as CanonicalJsonValue;
    const activation = parseReadOnlyDispatchActivation(value, actionId);

    if (!activation || row.digest !== canonicalJsonDigest(value))
      throw new Error('read-only dispatch activation is invalid');

    return activation;
  }

  preparedReadOnlyReplacement(
    workId: string,
    attempt: number,
    actionId: string,
  ): { native_session_handle: string; plan_digest: string } | null {
    const plan = this.#readDispatchPlan(workId, attempt, actionId);
    const current = this.#read(workId, attempt);

    return plan &&
      current &&
      !this.#readDispatchActivation(workId, attempt, actionId) &&
      matchesVersion(current.version, plan.mastra_version) &&
      current.state.items.some(
        (item) =>
          item.request.action_id === actionId && item.issue_id === plan.prior_issue_id && item.observation === null,
      )
      ? { native_session_handle: plan.prior_native_handle, plan_digest: plan.digest }
      : null;
  }

  /** A replacement keeps the pause open, so its archive link follows the new Journal version. */
  #carryPausedReleaseLink(
    plan: ReadOnlyDispatchPlan,
    before: MastraSessionLedgerSnapshot,
    next: MastraSessionLedgerState,
  ): void {
    // A v1 plan predates the rollover tables and carries no exact Work version.
    if (plan.schema === 'VidaReadOnlyDispatchRepairPlan/v1') return;

    transferWorkspacePausedReleaseLocator(
      this.#database,
      this.#workspaceId,
      {
        identity: {
          repository_id: plan.repository_id,
          project_ids: [...plan.project_ids],
          integrations_digest: plan.integrations_digest,
          work_id: plan.work_id,
        },
        attempt: plan.attempt,
        run_id: next.run_id,
        work_version: plan.work_version,
        journal_version: before.version,
      },
      { revision: before.version.revision + 1, digest: canonicalJsonDigest(next) },
    );
  }

  #assertDispatchIssue(actionId: string, current: MastraSessionLedgerSnapshot, plan: ReadOnlyDispatchPlan): void {
    const item = current.state.items.find((entry) => entry.request.action_id === actionId);
    requireState(
      item?.issue_id === plan.prior_issue_id &&
        item.observation === null &&
        !item.host_reservation &&
        sameJson(item.research_activation ?? null, plan.prior_activation) &&
        canonicalJsonDigest(item.request) === plan.request_digest &&
        current.state.source_scope?.digest === plan.source_digest &&
        item.request.scope_digest === plan.scope_digest &&
        item.request.config_digest === plan.config_digest &&
        plan.config_digest === this.#configDigest,
      'read-only dispatch issue or frozen binding changed',
    );
  }

  #assertDispatchAuthority(workId: string, current: MastraSessionLedgerSnapshot, plan: ReadOnlyDispatchPlan): void {
    const ownerRows = this.#database
      .query<StateColumns, [string]>(
        "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work'",
      )
      .all(this.#workspaceId)
      .map((row) => snapshotOwnerWorkStateRow(row, workId, current.state.run_id, 'paused owner work version changed'));

    const matched = ownerRows.filter((row) => row !== null);
    const ownerRow = matched.length === 1 ? matched[0] : null;

    requireState(
      ownerRow?.revision === plan.work_version.revision &&
        ownerRow.digest === plan.work_version.digest &&
        ownerRow.work.lease === null,
      'paused owner work version changed',
    );

    const ledgerInput = this.#database
      .query<VersionColumns, [string]>(
        "SELECT revision,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
      )
      .get(this.#workspaceId);

    const ledgerRow = ledgerInput ? snapshotStateVersionRow(ledgerInput, 'agent_host_state ledger') : null;

    requireState(
      ledgerRow?.revision === plan.ledger_version.revision && ledgerRow.digest === plan.ledger_version.digest,
      'shared coordination version changed',
    );
  }

  /** Switch one native issue under CAS; Mastra's logical action and old v1 shape remain stable. */
  activateReadOnlyReplacement(
    workId: string,
    attempt: number,
    expected: StateVersion,
    actionId: string,
  ): { snapshot: MastraSessionLedgerSnapshot; dispatch: ReadOnlyDispatchActivation } {
    requireState(!this.#database.inTransaction, 'nested read-only dispatch transaction forbidden');

    return this.#database
      .transaction(() => {
        this.#assertJournalWritesAllowed();
        this.#assertWorkingGeneration();
        const current = this.#read(workId, attempt);
        const plan = this.#readDispatchPlan(workId, attempt, actionId);
        requireState(
          current !== null &&
            plan !== null &&
            [current.version, plan.mastra_version].every((version) => matchesVersion(version, expected)),
          'read-only dispatch plan or journal CAS version changed',
        );
        requireState(
          plan.schema === 'VidaReadOnlyDispatchRepairPlan/v1' ||
            plan.maintenance_generation === this.#openedMaintenanceGeneration,
          'read-only dispatch maintenance generation changed',
        );
        assertLedgerAdmissionOpen(this.#database, this.#workspaceId);
        this.#assertDispatchIssue(actionId, current, plan);

        this.#assertDispatchAuthority(workId, current, plan);
        requireState(
          !this.#readDispatchActivation(workId, attempt, actionId),
          'replacement dispatch generation already activated',
        );

        const activation: ReadOnlyDispatchActivation = {
          schema: 'VidaReadOnlyDispatchActivation/v1',
          plan_digest: plan.digest,
          logical_action_id: actionId,
          dispatch_action_id: plan.dispatch_action_id,
          issue_id: plan.replacement_issue_id,
          prior_issue_id: plan.prior_issue_id,
          generation: 1,
        };

        const state = {
          ...current.state,
          items: current.state.items.map((entry) =>
            entry.request.action_id === actionId
              ? (({ research_activation: _prior, ...retained }) => ({
                  ...retained,
                  issue_id: plan.replacement_issue_id,
                }))(entry)
              : entry,
          ),
        };

        this.#writeJournal(workId, attempt, expected, state, 'read-only dispatch journal CAS conflict');
        this.#carryPausedReleaseLink(plan, current, state);
        this.#database.exec(
          'CREATE TABLE IF NOT EXISTS agent_host_readonly_dispatch_activation (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, logical_action_id TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id,work_id,attempt,logical_action_id))',
        );
        this.#database
          .query('INSERT INTO agent_host_readonly_dispatch_activation VALUES(?,?,?,?,?,?)')
          .run(
            this.#workspaceId,
            workId,
            attempt,
            actionId,
            canonicalJson(activation),
            canonicalJsonDigest(activation),
          );

        return { snapshot: this.#read(workId, attempt)!, dispatch: activation };
      })
      .immediate();
  }

  replacementDispatch(workId: string, attempt: number, actionId: string): ReadOnlyDispatchActivation | null {
    const activation = this.#readDispatchActivation(workId, attempt, actionId);

    if (!activation) return null;
    const plan = this.#readDispatchPlan(workId, attempt, actionId);
    const current = this.#read(workId, attempt);
    requireState(
      plan !== null &&
        current !== null &&
        activation.plan_digest === plan.digest &&
        current.state.items.some(
          (item) => item.request.action_id === actionId && item.issue_id === activation.issue_id,
        ),
      'replacement dispatch differs from current journal',
    );

    return activation;
  }

  replacementNativeHandle(workId: string, attempt: number, actionId: string): string | null {
    const dispatch = this.replacementDispatch(workId, attempt, actionId);

    if (!dispatch) return null;
    const plan = this.#readDispatchPlan(workId, attempt, actionId);
    requireState(
      plan !== null && dispatch.plan_digest === plan.digest,
      'replacement native owner differs from prepared plan',
    );

    return plan.prior_native_handle;
  }

  #readCorrectionRow(workId: string, attempt: number, actionId: string) {
    const table = this.#database
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_synthesis_observation_correction'")
      .get();

    if (!table) return null;

    const input = this.#database
      .query<PayloadColumns, [string, string, number, string]>(
        'SELECT payload,digest FROM agent_host_synthesis_observation_correction WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
      )
      .get(this.#workspaceId, workId, attempt, actionId);

    if (!input) return null;
    const row = snapshotPayloadDigestRow(input, 'agent_host_synthesis_observation_correction');

    if (!row) throw new Error('synthesis correction receipt is invalid');

    return row;
  }

  synthesisCorrection(workId: string, attempt: number, actionId: string): SynthesisObservationCorrectionPlan | null {
    const row = this.#readCorrectionRow(workId, attempt, actionId);

    if (row === null) return null;
    // SAFETY: the write side persists canonicalJson(plan) and the digest gate below
    // proves canonicality; claimed CanonicalJsonValue for the narrowed parser.
    const value = JSON.parse(row.payload) as CanonicalJsonValue;
    const receipt = parseSynthesisCorrectionReceipt(value);

    if (!receipt) throw new Error('synthesis correction receipt is invalid');
    const { plan, digest, body } = receipt;
    requireState(
      plan.schema === 'VidaSynthesisObservationCorrectionPlan/v1' &&
        plan.workspace_id === this.#workspaceId &&
        plan.work_id === workId &&
        plan.attempt === attempt &&
        plan.action_id === actionId &&
        digest === row.digest &&
        digest === canonicalJsonDigest(body),
      'synthesis correction receipt is invalid',
    );

    return plan;
  }

  #assertObservedSynthesis(
    plan: SynthesisObservationCorrectionPlan,
    item: MastraSessionLedgerState['items'][number],
  ): void {
    const config = loadRuntimeConfig(this.#repositoryRoot);

    const stage = config.workflows[item.request.workflow_id]?.stages.find(
      (entry) => entry.id === item.request.stage_id,
    );

    const mismatch = 'synthesis correction is not the exact observed unnormalized native item';
    requireState(
      item.request.action_id === plan.action_id &&
        item.issue_id === plan.prior_issue_id &&
        item.observation?.status === 'reported_complete' &&
        !!item.research_activation &&
        !item.research_normalization &&
        !item.host_reservation &&
        sameJson(item, plan.original_item) &&
        item.request.config_digest === plan.config_digest &&
        item.request.scope_digest === plan.source_digest,
      mismatch,
    );
    requireState(stage?.kind === 'synthesize' && stage.produces.includes('ResearchSynthesis/v1'), mismatch);
  }

  #assertCorrectionAuthority(
    plan: SynthesisObservationCorrectionPlan,
    current: MastraSessionLedgerSnapshot,
    item: MastraSessionLedgerState['items'][number],
  ): void {
    const owners = this.#database
      .query<StateColumns, [string]>(
        "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work'",
      )
      .all(this.#workspaceId)
      .map((row) =>
        snapshotOwnerWorkStateRow(
          row,
          plan.work_id,
          current.state.run_id,
          'synthesis correction owner, artifacts or coordination CAS changed',
        ),
      )
      .filter((row) => row !== null);

    const ownerRow = owners.length === 1 ? owners[0] : null;

    const ledgerInput = this.#database
      .query<StateColumns, [string]>(
        "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
      )
      .get(this.#workspaceId);

    const ledger = ledgerInput ? snapshotHostStatePayloadRow(ledgerInput) : null;

    requireState(
      !!ownerRow &&
        matchesCorrectionOwner(ownerRow, plan, item.request.stage_id) &&
        ledger?.revision === plan.expected_ledger.revision &&
        ledger.digest === plan.expected_ledger.digest &&
        coordinationLedgerDigest(JSON.parse(ledger.payload)) === ledger.digest,
      'synthesis correction owner, artifacts or coordination CAS changed',
    );
  }

  /** Preserve an observed native result and reset only its inadmissible derived synthesis slot. */
  correctObservedSynthesis(plan: SynthesisObservationCorrectionPlan): MastraSessionLedgerSnapshot {
    const { digest, ...body } = plan;
    requireState(
      plan.schema === 'VidaSynthesisObservationCorrectionPlan/v1' &&
        plan.workspace_id === this.#workspaceId &&
        digest === canonicalJsonDigest(body) &&
        plan.config_digest === this.#configDigest &&
        plan.predecessor_refs.length > 0 &&
        SHA256_HEX.test(plan.catalog_digest) &&
        isStringValue(plan.owner_correction_pointer) &&
        plan.owner_correction_pointer.length > 0,
      'synthesis correction plan is invalid',
    );
    requireState(!this.#database.inTransaction, 'nested synthesis correction transaction forbidden');

    return this.#database
      .transaction(() => {
        this.#assertJournalWritesAllowed();
        this.#assertWorkingGeneration();
        const prior = this.synthesisCorrection(plan.work_id, plan.attempt, plan.action_id);

        if (prior) {
          requireState(prior.digest === plan.digest, 'synthesis correction receipt conflicts');

          return this.#read(plan.work_id, plan.attempt)!;
        }

        const current = this.#read(plan.work_id, plan.attempt);
        requireState(
          current?.version.revision === plan.expected_journal.revision &&
            current.version.digest === plan.expected_journal.digest &&
            current.state.source_scope?.digest === plan.source_digest &&
            current.state.items.length === 1,
          'synthesis correction journal CAS or source changed',
        );
        const item = current.state.items[0]!;
        this.#assertObservedSynthesis(plan, item);

        this.#assertCorrectionAuthority(plan, current, item);

        const state: MastraSessionLedgerState = {
          ...current.state,
          items: [{ request: item.request, issue_id: null, observation: null }],
        };

        this.#writeJournal(plan.work_id, plan.attempt, current.version, state, 'synthesis correction journal CAS lost');
        this.#database.exec(
          'CREATE TABLE IF NOT EXISTS agent_host_synthesis_observation_correction (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, action_id TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id,work_id,attempt,action_id))',
        );
        this.#database
          .query('INSERT INTO agent_host_synthesis_observation_correction VALUES(?,?,?,?,?,?)')
          .run(this.#workspaceId, plan.work_id, plan.attempt, plan.action_id, canonicalJson(plan), plan.digest);

        return this.#read(plan.work_id, plan.attempt)!;
      })
      .immediate();
  }

  #assertReplacementBinding(
    workId: string,
    attempt: number,
    plan: ReadOnlyDispatchPlan,
    current: MastraSessionLedgerSnapshot,
    observation: SessionBridgeObservation,
    sourceScope: ScopedSourceSnapshot,
  ): void {
    const activation = this.#readDispatchActivation(workId, attempt, plan.logical_action_id);
    const item = current.state.items.find((entry) => entry.request.action_id === plan.logical_action_id);
    requireState(
      activation !== null &&
        activation.plan_digest === plan.digest &&
        activation.dispatch_action_id === observation.action_id &&
        activation.issue_id === observation.issue_id &&
        item?.issue_id === observation.issue_id &&
        item.observation === null &&
        !item.host_reservation &&
        current.state.source_scope?.digest === plan.source_digest &&
        sourceScope.digest === plan.source_digest,
      'replacement current issue or source binding changed',
    );
  }

  /** Record an actual replacement result and its logical Mastra projection in one local CAS. */
  reportReadOnlyReplacement(
    workId: string,
    attempt: number,
    expected: StateVersion,
    supplied: SessionBridgeObservation,
    sourceScope: ScopedSourceSnapshot,
  ): MastraSessionLedgerSnapshot {
    const observation = parseSessionBridgeObservation(supplied);
    requireState(observation.recovery_reason === undefined, 'Mastra session report cannot carry a recovery marker');
    requireState(!this.#database.inTransaction, 'nested replacement report transaction forbidden');

    return this.#database
      .transaction(() => {
        this.#assertJournalWritesAllowed();
        this.#assertWorkingGeneration();
        const current = this.#read(workId, attempt);
        requireState(
          current !== null && canonicalJsonDigest(current.version) === canonicalJsonDigest(expected),
          'replacement report CAS version changed',
        );

        const plans = this.#database
          .query<DispatchColumns, [string, string, number]>(
            'SELECT logical_action_id,payload,digest FROM agent_host_readonly_dispatch_repair WHERE workspace_id=? AND work_id=? AND attempt=? AND generation=1',
          )
          .all(this.#workspaceId, workId, attempt);

        const plan = plans
          .map((row) => parseReadOnlyDispatchPlanRow(row, this.#workspaceId, workId, attempt))
          .find((entry) => entry.dispatch_action_id === observation.action_id);

        requireState(
          plan !== undefined &&
            plan.replacement_issue_id === observation.issue_id &&
            observation.host_attempt_id === undefined,
          'replacement report has no matching read-only dispatch',
        );
        this.#assertReplacementBinding(workId, attempt, plan, current, observation, sourceScope);
        requireState(
          observation.output_digest === canonicalJsonDigest(observation.summary) &&
            ![...current.state.items, ...current.state.completed.flatMap((entry) => entry.items)].some(
              (entry) => entry.observation?.tool_call_ref === observation.tool_call_ref,
            ),
          'replacement output digest or tool reference differs',
        );
        const projected = { ...observation, action_id: plan.logical_action_id };

        const state = {
          ...current.state,
          items: current.state.items.map((entry) =>
            entry.request.action_id === plan.logical_action_id ? { ...entry, observation: projected } : entry,
          ),
        };

        this.#writeJournal(workId, attempt, expected, state, 'replacement report journal CAS conflict');
        this.#carryPausedReleaseLink(plan, current, state);
        this.#database.exec(
          'CREATE TABLE IF NOT EXISTS agent_host_readonly_dispatch_outcome (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, logical_action_id TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id,work_id,attempt,logical_action_id))',
        );

        const outcome = {
          schema: 'VidaReadOnlyDispatchOutcome/v1',
          plan_digest: plan.digest,
          dispatch_action_id: observation.action_id,
          logical_action_id: plan.logical_action_id,
          issue_id: observation.issue_id,
          raw_observation: observation,
          projected_observation_digest: canonicalJsonDigest(projected),
        };

        this.#database
          .query('INSERT INTO agent_host_readonly_dispatch_outcome VALUES(?,?,?,?,?,?)')
          .run(
            this.#workspaceId,
            workId,
            attempt,
            plan.logical_action_id,
            canonicalJson(outcome),
            canonicalJsonDigest(outcome),
          );

        return this.#read(workId, attempt)!;
      })
      .immediate();
  }

  /** Reconcile only requests already present in Mastra's persisted suspended snapshot. */
  sync(
    workId: string,
    attempt: number,
    runId: string,
    stepId: string | null,
    requests: readonly SessionBridgeRequest[],
    sourceScope: ScopedSourceSnapshot | null = null,
    workflowStatus: SessionWorkflowStatus = 'unknown',
  ): MastraSessionLedgerSnapshot {
    const project = (value: MastraSessionLedgerSnapshot): MastraSessionLedgerSnapshot =>
      stepId === null
        ? freezeJsonValue({ ...value, resume_status: workflowStatus === 'success' ? 'complete' : 'blocked' })
        : value;

    assertSyncRequests(stepId, workflowStatus, requests, runId);
    const current = this.#read(workId, attempt);

    if (current?.state.pre_engine_preparation) {
      requireState(this.#producerSync !== undefined, 'Mastra preparation requires the protected engine start');
      const preparedSource = current.state.source_scope;

      requireState(preparedSource !== null && preparedSource !== undefined, 'Mastra preparation source scope missing');
      requireState(
        stepId !== null && workflowStatus === 'suspended',
        'Mastra preparation must reach its first suspended wave',
      );
      requireState(current.state.run_id === runId, 'Mastra session run id differs from ledger');
      assertSyncScope(preparedSource, sourceScope);
      assertCorrectiveRequests(current.state, requests);

      return this.#change(
        workId,
        attempt,
        current.version,
        ({ pre_engine_preparation: _prepared, ...state }) => ({
          ...state,
          step_id: stepId,
          items: pendingWaveItems(requests),
        }),
        this.#producerSync,
      );
    }

    if (!current) {
      requireState(stepId !== null, 'Mastra session cannot start with a terminal snapshot');

      const state: MastraSessionLedgerState = {
        schema: 'MastraSessionLedger/v1',
        workspace_id: this.#workspaceId,
        work_id: workId,
        attempt,
        run_id: runId,
        step_id: stepId,
        source_scope: sourceScope,
        items: pendingWaveItems(requests),
        completed: [],
      };

      const { json, digest } = canonicalJsonWithDigest(state);

      const result = this.#database
        .transaction(() => {
          this.#assertJournalWritesAllowed();
          this.#assertWorkingGeneration();

          return this.#database
            .query(
              'INSERT INTO agent_host_mastra_session_ledger (workspace_id,work_id,attempt,revision,payload,digest) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING',
            )
            .run(this.#workspaceId, workId, attempt, 1, json, digest);
        })
        .immediate();

      if (result.changes === 0) return this.sync(workId, attempt, runId, stepId, requests, sourceScope, workflowStatus);

      return this.#read(workId, attempt)!;
    }

    requireState(current.state.run_id === runId, 'Mastra session run id differs from ledger');
    assertCorrectiveRequests(current.state, requests);

    assertSyncScope(current.state.source_scope, sourceScope);

    if (current.state.step_id === stepId) {
      requireState(
        sameJson(
          current.state.items.map((item) => item.request),
          requests,
        ),
        'Mastra suspended request set differs from ledger',
      );

      return project(current);
    }

    if (awaitingCorrectiveSuspension(current.state)) {
      requireState(stepId !== null, 'corrective engine has not reached its first configured suspension');

      return this.#change(workId, attempt, current.version, (state) => nextWave(state, stepId, requests));
    }

    requireState(
      current.state.step_id !== null &&
        current.state.items.every((item) => item.observation !== null) &&
        !current.state.completed.some((entry) => entry.step_id === stepId),
      'Mastra advanced without all unique observed effects',
    );

    return project(
      this.#change(workId, attempt, current.version, (state) => ({
        ...nextWave(state, stepId, requests),
        completed: [...state.completed, { step_id: state.step_id!, items: state.items }],
      })),
    );
  }

  issueWave(
    workId: string,
    attempt: number,
    expected: StateVersion,
    reservations: Readonly<Record<string, WorkflowSessionReservation>> = {},
  ): MastraSessionLedgerSnapshot {
    return this.#change(workId, attempt, expected, (state) => {
      requireState(state.step_id !== null && state.items.length > 0, 'Mastra session has no suspended wave');
      requireState(
        state.items.every((item) => item.issue_id === null),
        'Mastra session wave was already issued',
      );
      requireState(
        Object.keys(reservations).every((actionId) => state.items.some((item) => item.request.action_id === actionId)),
        'native host reservation has no suspended action',
      );
      assertLedgerAdmissionOpen(this.#database, this.#workspaceId);
      const config = loadRuntimeConfig(this.#repositoryRoot);

      const containsResearch = state.items.some((item) => researchStage(config, item));

      const { research_wave_exposure: _priorExposure, ...retained } = state;
      const nextState = { ...retained };

      if (containsResearch) Object.assign(nextState, { research_wave_exposure: 'preparing' as const });

      const updatedState: MastraSessionLedgerState = Object.assign(nextState, {
        items: state.items.map((item) => {
          const issuedItem: MastraLedgerItem = { ...item, issue_id: randomUUID() };

          if (reservations[item.request.action_id] !== undefined)
            Object.assign(issuedItem, { host_reservation: reservations[item.request.action_id] });

          return issuedItem;
        }),
      });

      return updatedState;
    });
  }

  /** Adopt only a provably interrupted legacy research preparation; never infer exposure from missing data. */
  beginLegacyResearchPreparationRecovery(
    workId: string,
    attempt: number,
    expected: StateVersion,
  ): MastraSessionLedgerSnapshot {
    return this.#change(workId, attempt, expected, (state) => {
      requireState(state.research_wave_exposure === undefined, 'legacy research recovery requires an unmarked journal');
      const config = loadRuntimeConfig(this.#repositoryRoot);

      const researchItems = state.items.filter((item) => researchStage(config, item));
      requireState(researchItems.length > 0, 'legacy research recovery has no canonical research action');
      requireState(
        state.items.every((item) => item.issue_id !== null && item.observation === null && !item.host_reservation),
        'legacy research recovery requires the complete unobserved, unreserved issued wave',
      );
      requireState(
        researchItems.some((item) => !item.research_activation),
        'legacy research recovery requires an incomplete activation preparation',
      );

      return { ...state, research_wave_exposure: 'preparing' };
    });
  }

  /** Durable one-way barrier immediately before any prepared research batch is returned to its caller. */
  markResearchWaveExposurePossible(
    workId: string,
    attempt: number,
    expected: StateVersion,
  ): MastraSessionLedgerSnapshot {
    return this.#change(workId, attempt, expected, (state) => {
      requireState(state.research_wave_exposure === 'preparing', 'research wave is not in preparation');
      const config = loadRuntimeConfig(this.#repositoryRoot);

      const researchItems = state.items.filter((item) => researchStage(config, item));

      requireState(researchItems.length > 0, 'research exposure barrier has no canonical research action');
      requireState(
        state.items.every((item) => item.issue_id !== null && item.observation === null && !item.host_reservation),
        'research exposure barrier requires the complete unobserved, unreserved issued wave',
      );
      requireState(
        researchItems.every((item) => item.research_activation),
        'research exposure barrier requires every instruction activation to be committed',
      );

      assertLedgerAdmissionOpen(this.#database, this.#workspaceId);

      for (const item of researchItems) this.#assertActivationGeneration(item.research_activation?.plan);

      return { ...state, research_wave_exposure: 'possible' };
    });
  }

  #assertActivationGeneration(plan: ObservedActivationUseWritePlan | undefined): void {
    requireState(
      plan?.binding.maintenance_generation === this.#openedMaintenanceGeneration,
      'research activation lease requires the current maintenance generation',
    );
  }

  /** Persist the exact issued instruction set before exposing a native research action. */
  reserveResearchActivation(
    workId: string,
    attempt: number,
    expected: StateVersion,
    actionId: string,
    use: ActivationUse,
    suppliedPlan: ObservedActivationUseWritePlan,
  ): MastraSessionLedgerSnapshot {
    const plan = validateObservedActivationUseWritePlan(suppliedPlan);
    const validUse = validateActivationUse(use);

    return this.#change(workId, attempt, expected, (state) => {
      const item = state.items.find((entry) => entry.request.action_id === actionId);
      requireState(
        item?.issue_id !== null && item?.observation === null && !item?.research_activation,
        'research activation needs one unexposed issued action',
      );
      requireState(
        validateResearchJournalItem({ ...item, research_activation: { use: validUse, plan } }, state),
        'research activation plan differs from issued action',
      );

      assertLedgerAdmissionOpen(this.#database, this.#workspaceId);
      this.#assertActivationGeneration(plan);

      return {
        ...state,
        items: state.items.map((entry) =>
          entry.request.action_id === actionId ? { ...entry, research_activation: { use: validUse, plan } } : entry,
        ),
      };
    });
  }

  /** Bind canonical file preimages and desired hashes to the observed result before any write. */
  reserveResearchNormalization(
    workId: string,
    attempt: number,
    expected: StateVersion,
    actionId: string,
    suppliedPlan: ObservedResearchRecordPlan,
  ): MastraSessionLedgerSnapshot {
    const plan = validateObservedResearchRecordPlan(suppliedPlan);

    return this.#change(workId, attempt, expected, (state) => {
      const item = state.items.find((entry) => entry.request.action_id === actionId);
      requireState(
        item?.observation !== null && item?.research_activation !== undefined && !item?.research_normalization,
        'research normalization needs one observed activated action',
      );
      requireState(
        validateResearchJournalItem({ ...item, research_normalization: plan }, state),
        'research normalization plan differs from observation',
      );

      return {
        ...state,
        items: state.items.map((entry) =>
          entry.request.action_id === actionId ? { ...entry, research_normalization: plan } : entry,
        ),
      };
    });
  }

  retrieveReportedObservation(
    workId: string,
    attempt: number,
    observation: SessionBridgeObservation,
  ): { readonly snapshot: MastraSessionLedgerSnapshot; readonly item: MastraLedgerItem } | null {
    const current = this.#read(workId, attempt);

    if (!current) return null;

    const item = this.#reportedItem(workId, attempt, current, observation, true);

    return item ? { snapshot: current, item } : null;
  }

  #reportedItem(
    workId: string,
    attempt: number,
    current: MastraSessionLedgerSnapshot,
    observation: SessionBridgeObservation,
    searchHistory: boolean,
  ): MastraLedgerItem | null {
    const action = reportedAction(current.state, observation);
    const { recorded } = action;

    if (recorded?.request.stage_id === 'review_source_prewrite') {
      if (recorded.issue_id !== observation.issue_id) {
        const archived = this.hostState.findArchivedReportedObservation(workId, attempt, observation);

        if (archived) return archived;
      }
    } else if (!recorded?.observation && searchHistory)
      return this.hostState.findArchivedReportedObservation(workId, attempt, observation);

    if (!recorded?.observation) return null;

    requireState(
      recorded.issue_id === observation.issue_id &&
        canonicalJsonDigest(recorded.observation) === canonicalJsonDigest(observation),
      'Mastra session observation retry differs from recorded terminal observation',
    );
    this.#attachObservedPrewriterPreparation(workId, attempt, current, observation, action);

    return recorded;
  }

  #attachObservedPrewriterPreparation(
    workId: string,
    attempt: number,
    journal: MastraSessionLedgerSnapshot,
    observation: SessionBridgeObservation,
    action?: ReturnType<typeof reportedAction>,
  ): void {
    if (observation.status !== 'reported_complete') return;
    const { recorded, unique } = action ?? reportedAction(journal.state, observation);

    if (!unique || recorded?.request.stage_id !== 'review_source_prewrite') return;
    attachObservedSourcePreparation({
      repositoryRoot: this.#repositoryRoot,
      hostState: this.hostState,
      workId,
      attempt,
      journal,
      observation,
    });
  }

  #assertHostOutcome(reservation: WorkflowSessionReservation | undefined, observation: SessionBridgeObservation): void {
    if (!reservation) return;
    const host = this.hostState.readHostStateSnapshot(reservation.receipt.identity);

    const completed = host.work?.execution.assignment_attempts.find(
      (item) => item.attempt_id === reservation.receipt.attempt.attempt_id,
    );

    requireState(
      observation.status === 'reported_failed'
        ? completed?.status === 'uncertain' && completed.result === null && completed.result_digest === null
        : completed?.status === 'completed' && completed.result_digest === canonicalJsonDigest(observation),
      'Mastra source observation has no matching current host outcome',
    );
  }

  report(
    workId: string,
    attempt: number,
    expected: StateVersion,
    observation: SessionBridgeObservation,
    sourceScope: ScopedSourceSnapshot | null = null,
    taskSourceBinding?: TaskSourceBinding,
  ): MastraSessionLedgerSnapshot {
    requireState(observation.recovery_reason === undefined, 'Mastra session report cannot carry a recovery marker');
    const current = this.#read(workId, attempt);

    if (current && this.#reportedItem(workId, attempt, current, observation, false)) return current;

    requireState(
      current?.state.research_wave_exposure !== 'preparing',
      'research wave has not crossed the durable exposure barrier; report is premature',
    );
    const issued = current?.state.items.find((item) => item.request.action_id === observation.action_id);

    this.#assertHostOutcome(issued?.host_reservation, observation);

    const update = (state: MastraSessionLedgerState): MastraSessionLedgerState => {
      requireState(state.step_id !== null, 'Mastra session is terminal');
      const item = state.items.find((entry) => entry.request.action_id === observation.action_id);
      requireState(
        item?.issue_id === observation.issue_id && item.observation === null,
        'Mastra session report has no matching open issuance',
      );
      requireState(
        observation.host_attempt_id === item.host_reservation?.receipt.attempt.attempt_id,
        'Mastra session host attempt identity differs',
      );

      assertReportScope(state, item, observation, sourceScope);
      requireState(
        observation.output_digest === canonicalJsonDigest(observation.summary),
        'Mastra session report output digest differs',
      );
      requireState(
        allowsInvocationReference(this.#config, state, item, observation),
        'Mastra session tool call reference was replayed outside an allowed read-only slot batch',
      );

      const nextState: MastraSessionLedgerState = { ...state };

      if (item.host_reservation && observation.status === 'reported_complete')
        Object.assign(nextState, { source_scope: sourceScope });

      const updatedState: MastraSessionLedgerState = Object.assign(nextState, {
        items: state.items.map((entry) =>
          entry.request.action_id === observation.action_id ? { ...entry, observation } : entry,
        ),
      });

      return updatedState;
    };

    if (issued?.host_reservation && observation.status === 'reported_complete') {
      requireState(
        current?.version.revision === expected.revision && current.version.digest === expected.digest,
        'Mastra session ledger compare-and-swap conflict',
      );
      const next = update(current.state);
      const hostIdentity = issued.host_reservation.receipt.identity;
      const hostLease = issued.host_reservation.receipt.attempt.lease;

      const splitBinding =
        taskSourceBinding ??
        (issued.host_reservation.approvalAction === 'source.write'
          ? this.hostState.readTaskSourceWriterReport(hostIdentity, { attempt, expectedJournal: expected, observation })
              ?.binding
          : undefined);

      const sourceRoot = splitBinding
        ? null
        : resolveTaskSourceRoot(
            this.#repositoryRoot,
            this.hostState.readCurrentTaskSourceBinding(hostIdentity, hostLease.thread_id, attempt)?.source_root,
          );

      const completedSourceReportInput = {
        identity: hostIdentity,
        attempt,
        expectedJournal: expected,
        actionId: observation.action_id,
        nextJournal: next,
      };

      if (splitBinding) Object.assign(completedSourceReportInput, { taskSourceBinding: splitBinding });

      const completedSourceReportInputWithVerification = Object.assign(completedSourceReportInput, {
        verifyCurrent: () => {
          this.#assertWorkingGeneration();
          this.#assertFreshConfig();

          if (sourceRoot !== null)
            requireState(
              sourceScope !== null &&
                snapshotDeclaredSources(
                  requireSafeRepositoryAccess(sourceRoot),
                  sourceScope.entries.map((entry) => entry.path),
                ).digest === sourceScope.digest,
              'new source report snapshot changed before atomic acceptance',
            );
        },
      });

      this.hostState.commitCompletedSourceReport(completedSourceReportInputWithVerification);

      return this.#read(workId, attempt)!;
    }

    const reported = this.#change(workId, attempt, expected, update);
    this.#attachObservedPrewriterPreparation(workId, attempt, reported, observation);

    return reported;
  }
}
