/**
 * Session-ledger cluster, maintenance-fence contracts, and the initial-source
 * continuation receipt validators. Extracted from host-state.ts and
 * persistent-session-handoff.ts to break their import cycle: this module is a
 * neutral dependency of both and imports neither.
 */
import {
  coordinationLedgerDigest,
  coordinationLedgerJson,
  sameCoordinationStrings,
  validateCoordinationLedgerV1,
  type CoordinationLedger,
} from '../contracts/envelopes.js';
import { canonicalJsonAtDepth, canonicalJsonComponents, isPlainRecord } from '../contracts/canonical-json-core.js';
import { canonicalJson, canonicalJsonDigest, freezeJsonValue } from '../contracts/public-ingress.js';
import { isRecord } from '../contracts/forward-controller-values.js';
import { validateWorkState, validateWorkState as validWork } from '../contracts/work-state-schema.js';
import { Database } from 'bun:sqlite';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createHash, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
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
import { correctiveExecutionSchema, type CorrectiveExecution } from './corrective-execution-contract.js';
import { allowsSharedInvocationForConfiguredSlots, type SessionHandoffContext } from './session-handoff.js';
import {
  parseSessionBridgeObservation,
  parseSessionBridgeRequest,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import {
  compareScopedSourceSnapshots,
  snapshotDeclaredSources,
  parseScopedSourceSnapshot,
  type ScopedSourceChange,
  type ScopedSourceSnapshot,
} from './scoped-source-snapshot.js';
import { attachObservedSourcePreparation } from './source-preflight-operations.js';
import type { WorkflowSessionReservation } from '../runtime-kernel.js';
import type { HostStateStore } from '../host-state.js';
import {
  validateActivationUse,
  validateObservedActivationUseWritePlan,
  validateObservedResearchRecordPlan,
  type ActivationUse,
  type ObservedActivationUseWritePlan,
  type ObservedResearchRecordPlan,
} from '../research-journal-contract.js';
import { resolveTaskSourceRoot } from './task-source-binding.js';
import type { DocumentationVerificationContext, LifecycleArtifactReference } from '../lifecycle/lifecycle-state.js';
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
import type { CorrectiveAuthorityLineage } from './historical-corrective-rebind.js';
import type { SessionBridgeSnapshot } from './mastra-session-bridge.js';
import { HostStateError, hashPattern } from './host-state-error.js';

// Host-state brand registry: definitions moved verbatim to research-journal-contract
// (B-D16-retry) so the moved research validator cluster can brand-check stores without a
// ledger value edge; this module re-exports both names for their existing consumers
// (host-state registers each constructed instance; the static brand check delegates).
export { isRegisteredHostStateStore, registerHostStateStoreInstance } from '../research-journal-contract.js';

// HostStateError and hashPattern: definitions moved verbatim to the host-state-error
// leaf (B-E18aj) so the config payload-boundary modules import them without the
// ledger value edge; this module re-exports both names for their existing consumers
// (host-state and this file's own fence/digest gates keep identical identity).
export { HostStateError, hashPattern };

// Work-session binding validation and local session inspection clusters, moved verbatim
// from final-assurance.ts and inspect-local-session.ts to break the ledger ->
// inspect-local-session -> final-assurance import cycle (B-D2b edge A). Both source
// modules import and re-export the moved names for their existing callers. The four
// private primitives below (text, digest, requireAssurance, sha256) are ledger-local
// copies; final-assurance.ts keeps its own identical copies for its remaining code.

const text = z.string().min(1).max(512);
const digest = z.string().regex(/^[a-f0-9]{64}$/);

function requireAssurance(value: {} | null | undefined, message: string): asserts value {
  if (!value) throw new Error('GAP-FINAL-ASSURANCE-001: ' + message);
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export const correctiveAssignmentAuthorizationSchema = z
  .object({
    schema: z.literal('CorrectiveAssignmentAuthorization/v1'),
    work_id: text,
    attempt: z.number().int().positive(),
    run_id: text,
    correction_generation: z.number().int().positive(),
    source_revision: text,
    scope_id: text,
    config_digest: digest,
    implementation_fingerprint: digest,
    ac_ids: z.array(text).min(1),
    allowed_paths: z.array(text).min(1),
    stage_ids: z.array(text).min(1),
    predecessor_attempt_ids: z.array(digest),
    failed_action_ids: z.array(digest).min(1),
    user_instruction_ref: text,
    issued_at: z.string().datetime(),
    work_version: z.object({ revision: z.number().int().positive(), digest }).strict(),
    ledger_version: z.object({ revision: z.number().int().positive(), digest }).strict(),
    journal_version: z.object({ revision: z.number().int().positive(), digest }).strict(),
    engine_run_id: z.string().uuid(),
    base_run_id: text,
  })
  .strict();

type CorrectiveAuthorization = z.infer<typeof correctiveAssignmentAuthorizationSchema>;

export function selectCorrectiveImplementationPaths(work: WorkState, requested: readonly string[]): readonly string[] {
  const selection = new Set(requested);
  const paths = work.binding.implementation_paths.filter((path) => selection.has(path));
  requireAssurance(
    paths.length > 0 && paths.length === requested.length,
    'corrective implementation paths exceed admitted Source scope or contain duplicates',
  );

  return paths;
}

/** Retain the complete fingerprint scope. The authorization may restrict the writable subset. */
export function correctiveImplementationPaths(work: WorkState, authorized: readonly string[]): readonly string[] {
  const original = work.lifecycle.scope.allowed_paths;

  return original.length === authorized.length && original.every((path, index) => path === authorized[index])
    ? work.binding.implementation_paths
    : selectCorrectiveImplementationPaths(work, authorized);
}

export function verifyCorrectiveScope(
  work: WorkState,
  root: string,
  authorized: readonly string[],
  capturedScope?: Buffer,
): readonly string[] {
  const paths = correctiveImplementationPaths(work, authorized);

  if (paths === work.binding.implementation_paths) return paths;
  const reference = work.contracts.scope;

  const bytes =
    capturedScope ?? requireSafeRepositoryAccess(root).readBytes(reference.path, 'admitted corrective scope');

  requireAssurance(
    sha256(bytes) === reference.sha256 && reference.sha256 === work.binding.scope_contract_digest,
    'corrective authority contract differs',
  );
  const scope: unknown = JSON.parse(bytes.toString('utf8'));
  requireAssurance(
    isPlainRecord(scope) &&
      Array.isArray(scope.allowed_paths) &&
      canonicalJson(scope.allowed_paths) === canonicalJson(work.lifecycle.scope.allowed_paths),
    'corrective authority contract differs',
  );

  return paths;
}

export function readCorrectiveAuthorizationArtifact(
  root: string,
  ref: Pick<LifecycleArtifactReference, 'path' | 'sha256'>,
): CorrectiveAuthorization {
  const bytes = requireSafeRepositoryAccess(root).readBytes(ref.path, 'current corrective binding');
  requireAssurance(bytes.length <= 64 * 1024 && sha256(bytes) === ref.sha256, 'corrective authority bytes differ');

  return correctiveAssignmentAuthorizationSchema.parse(JSON.parse(bytes.toString('utf8')));
}

type WorkSessionRunBinding = {
  attempt: number;
  run_id: string;
  corrective_execution?: CorrectiveExecution | null;
};

/** Pure base/engine identity check; current authorization bytes are checked separately. */
export function validateWorkSessionRunBinding(work: WorkState, state: WorkSessionRunBinding): void {
  const execution = state.corrective_execution;

  if (!execution) {
    requireAssurance(
      state.run_id === work.execution.run_id && work.lifecycle.assurance.correction_count === 0,
      'base session binding differs',
    );

    return;
  }

  correctiveExecutionSchema.parse(execution);
  requireAssurance(
    state.run_id === execution.engine_run_id &&
      execution.base_run_id === work.execution.run_id &&
      execution.correction_generation === work.lifecycle.assurance.correction_count,
    'corrective session binding differs',
  );
}

/** One current Host binding for the base run and explicitly authorized engine subrun. */
export function validateWorkSessionBindingAndReturnCorrectiveAuthority(
  work: WorkState,
  state: WorkSessionRunBinding,
  root?: string,
  capturedScope?: Buffer,
  lineage?: CorrectiveAuthorityLineage,
): CorrectiveAuthorization | null {
  validateWorkSessionRunBinding(work, state);
  const execution = state.corrective_execution;

  if (!execution) return null;

  return readValidatedCorrectiveAuthority(work, state, execution, root, capturedScope, lineage);
}

type CorrectiveAuthorityContract = Pick<
  ReturnType<typeof correctiveAssignmentAuthorizationSchema.parse>,
  | 'attempt'
  | 'work_id'
  | 'run_id'
  | 'base_run_id'
  | 'engine_run_id'
  | 'correction_generation'
  | 'source_revision'
  | 'scope_id'
  | 'config_digest'
> & {
  readonly ac_ids: readonly string[];
  readonly stage_ids: readonly string[];
};

function readValidatedCorrectiveAuthority(
  work: WorkState,
  state: WorkSessionRunBinding,
  execution: CorrectiveExecution,
  root?: string,
  capturedScope?: Buffer,
  lineage?: CorrectiveAuthorityLineage,
): CorrectiveAuthorization {
  requireAssurance(root, 'corrective session binding differs');
  requireAssurance(
    work.lifecycle.references.some(
      (ref) =>
        ref.kind === 'correction_authorization' &&
        ref.decision === 'approved' &&
        ref.artifact_schema === execution.authorization.schema &&
        ref.path === execution.authorization.path &&
        ref.sha256 === execution.authorization.sha256,
    ),
    'consumed Host correction authority missing',
  );
  const authority = readCorrectiveAuthorizationArtifact(root, execution.authorization);

  const authorityBinding: CorrectiveAuthorityContract = {
      attempt: authority.attempt,
      work_id: authority.work_id,
      run_id: authority.run_id,
      base_run_id: authority.base_run_id,
      engine_run_id: authority.engine_run_id,
      correction_generation: authority.correction_generation,
      source_revision: authority.source_revision,
      scope_id: authority.scope_id,
      config_digest: authority.config_digest,
      ac_ids: authority.ac_ids,
      stage_ids: authority.stage_ids,
    },
    expectedBinding: CorrectiveAuthorityContract = {
      attempt: state.attempt,
      work_id: work.binding.lifecycle_work_id,
      run_id: execution.base_run_id,
      base_run_id: execution.base_run_id,
      engine_run_id: execution.engine_run_id,
      correction_generation: execution.correction_generation,
      source_revision: work.binding.work_source_revision,
      scope_id: work.binding.scope_id,
      config_digest: work.binding.config_digest,
      ac_ids: work.binding.ac_ids,
      stage_ids: execution.stage_ids,
    },
    authorityBindingJson = canonicalJson(authorityBinding),
    expectedBindingJson = canonicalJson(expectedBinding);
  // Authority-lineage join (S-D2): the consumed gen-N authority names the
  // retained A binding; it validates against the successor B binding only
  // when A is the retained per-attempt binding joined A→B for this attempt
  // and every other contract field is equal.

  const lineageJoined =
    lineage !== undefined &&
    authority.config_digest === lineage.priorBinding.config_digest &&
    canonicalJson(work.binding) === canonicalJson(lineage.successorBinding) &&
    canonicalJson({ ...authorityBinding, config_digest: lineage.successorBinding.config_digest }) ===
      expectedBindingJson;

  requireAssurance(
    Buffer.byteLength(authorityBindingJson, 'utf8') <= 64 * 1024 &&
      Buffer.byteLength(expectedBindingJson, 'utf8') <= 64 * 1024 &&
      (authorityBindingJson === expectedBindingJson || lineageJoined),
    'corrective authority contract differs',
  );
  verifyCorrectiveScope(work, root, authority.allowed_paths, capturedScope);

  return authority;
}
/** One current Host binding for the base run and explicitly authorized engine subrun. */

export function validateWorkSessionBinding(
  work: WorkState,
  state: WorkSessionRunBinding,
  root?: string,
  lineage?: CorrectiveAuthorityLineage,
): void {
  validateWorkSessionBindingAndReturnCorrectiveAuthority(work, state, root, undefined, lineage);
}

type Row = { revision: number; payload: string; digest: string; value: unknown };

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

function journalItems(value: unknown) {
  if (!Array.isArray(value)) throw new Error('local session inspection: journal items are invalid');
  const items: readonly unknown[] = value;

  return items.map((item) => {
    if (
      !isPlainRecord(item) ||
      (item.issue_id !== null && typeof item.issue_id !== 'string') ||
      !isPlainRecord(item.request) ||
      typeof item.request.action_id !== 'string' ||
      typeof item.request.stage_id !== 'string' ||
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
    typeof value.workspace_id === 'string' &&
    typeof value.revision === 'number' &&
    Array.isArray(value.tickets)
  );
}

function requireCoordinationLedger(value: unknown): CoordinationLedger {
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

  const rawRow: unknown = db.query(`SELECT revision,payload,digest FROM ${table} WHERE ${key}`).get(...args);

  if (rawRow === null || rawRow === undefined) return null;

  if (!isPlainRecord(rawRow)) throw new Error('local session inspection: persisted row is invalid');
  const revision: unknown = rawRow.revision;
  const payload: unknown = rawRow.payload;
  const rowDigest: unknown = rawRow.digest;

  if (typeof revision !== 'number' || typeof payload !== 'string' || typeof rowDigest !== 'string')
    throw new Error('local session inspection: persisted row is invalid');
  const value: unknown = JSON.parse(payload);

  if (!Number.isSafeInteger(revision) || revision < 1 || digest(value) !== rowDigest)
    throw new Error('local session inspection: persisted row is invalid');

  return { revision, payload, digest: rowDigest, value };
}

export type LocalSessionInspectionInput = {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly projectIds: readonly string[];
  readonly integrationsDigest: string;
  readonly workId: string;
  readonly attempt: number;
};

export function inspectLocalSessionSnapshot(
  input: LocalSessionInspectionInput,
  workspaceId: string,
  db: Database | null,
) {
  const inspect = () => {
    const workKey = JSON.stringify([
      input.config.repository.repository_id,
      input.projectIds,
      input.integrationsDigest,
      input.workId,
    ]);

    const journal = db && readRow(db, 'agent_host_mastra_session_ledger', [workspaceId, input.workId, input.attempt]);
    const work = db && readRow(db, 'agent_host_state', [workspaceId, 'work', workKey]);
    const ledger = db && readRow(db, 'agent_host_state', [workspaceId, 'ledger', 'shared'], coordinationLedgerDigest);
    const journalState = journal ? journal.value : null;
    const workState = work ? work.value : null;
    // The selected digest codec validates the complete ledger before this projection.
    const ledgerState = ledger ? requireCoordinationLedger(ledger.value) : null;

    if (
      journal &&
      (!isPlainRecord(journalState) ||
        journalState.schema !== 'MastraSessionLedger/v1' ||
        journalState.workspace_id !== workspaceId ||
        journalState.work_id !== input.workId ||
        journalState.attempt !== input.attempt ||
        !Array.isArray(journalState.items))
    )
      throw new Error('local session inspection: journal identity is invalid');
    // The unchanged identity guard above admits only a plain record or an absent journal.
    const inspectedJournal = journal && isPlainRecord(journalState) ? journalState : null;

    if (
      work &&
      (!validWork(workState) ||
        workState.revision !== work.revision ||
        workState.workspace_id !== workspaceId ||
        workState.binding.repository_id !== input.config.repository.repository_id ||
        !sameCoordinationStrings(workState.binding.project_ids, input.projectIds) ||
        workState.binding.integrations_digest !== input.integrationsDigest ||
        workState.binding.lifecycle_work_id !== input.workId)
    )
      throw new Error('local session inspection: work identity is invalid');

    if (ledgerState && (ledgerState.workspace_id !== workspaceId || ledgerState.revision !== ledger!.revision))
      throw new Error('local session inspection: coordination ledger is invalid');
    const inspectedWork = work && validWork(workState) ? workState : null;

    if (inspectedWork && inspectedJournal) {
      if (inspectedJournal.corrective_execution != null) {
        if (typeof inspectedJournal.run_id !== 'string')
          throw new Error('local session inspection: work and journal run differ');
        validateWorkSessionBinding(
          inspectedWork,
          {
            attempt: input.attempt,
            run_id: inspectedJournal.run_id,
            corrective_execution: correctiveExecutionSchema.parse(inspectedJournal.corrective_execution),
          },
          input.repositoryRoot,
        );
      } else if (inspectedJournal.run_id !== inspectedWork.execution.run_id)
        throw new Error('local session inspection: work and journal run differ');
    }

    const items = inspectedJournal ? journalItems(inspectedJournal.items) : [];
    const lease = inspectedWork?.lease ?? null;
    const ticket = ledgerState?.tickets.find((entry) => entry.ticket_id === lease?.ticket_id);

    if (
      lease &&
      (!ticket ||
        ticket.status !== 'active' ||
        ticket.thread_id !== lease.thread_id ||
        ticket.generation !== lease.generation ||
        ticket.work_id !== input.workId ||
        ticket.repository_id !== input.config.repository.repository_id ||
        !sameCoordinationStrings(ticket.project_ids, input.projectIds) ||
        ticket.integrations_digest !== input.integrationsDigest)
    )
      throw new Error('local session inspection: work lease ticket is stale or foreign');
    const expired = !ticket?.expires_at || Date.parse(ticket.expires_at) <= Date.now();

    const pending = items
      .filter((item) => item.issue_id !== null && item.observation === null)
      .map((item) => ({
        action_id: item.request.action_id,
        issue_id: item.issue_id,
        stage_id: item.request.stage_id,
      }));

    const evidence: InspectionEvidence = {
      journal_version: journal && { revision: journal.revision, digest: journal.digest },
      work_version: work && { revision: work.revision, digest: work.digest },
      ledger_version: ledger && { revision: ledger.revision, digest: ledger.digest },
    };

    return {
      schema: 'VidaLocalSessionInspection/v1',
      status: 'inspected',
      work_id: input.workId,
      attempt: input.attempt,
      ...evidence,
      lifecycle_phase: inspectedWork?.lifecycle.phase ?? null,
      execution_status: inspectedWork?.execution.status ?? null,
      lease: lease && {
        ticket_id: lease.ticket_id,
        thread_id: lease.thread_id,
        generation: lease.generation,
        expires_at: ticket?.expires_at ?? null,
        expired,
      },
      pending_actions: pending,
      recovery_required: pending.length > 0 || Boolean(lease && expired),
      diagnosis: localSessionDiagnosis(evidence, lease !== null, expired, pending.length > 0),
    };
  };

  return db ? db.transaction(inspect).deferred() : inspect();
}

const sessionValidators = new Ajv2020({
  strict: true,
  allErrors: true,
});

export const sameJson = (left: unknown, right: unknown): boolean => canonicalJson(left) === canonicalJson(right);

function requestRoleMatchesConfiguredAssignment(config: AgentRuntimeConfig, request: SessionBridgeRequest): boolean {
  return (
    config.workflows[request.workflow_id]?.stages.find((stage) => stage.id === request.stage_id)?.assignments[
      request.assignment_index
    ]?.role === request.role
  );
}

/** The only configured slot pair allowed to share one caller-reported tool invocation. */
export function mayShareReadonlySessionInvocation(
  config: AgentRuntimeConfig,
  left: MastraLedgerItem,
  right: MastraLedgerItem,
  rightObservation: SessionBridgeObservation,
): boolean {
  const leftRequest = left.request;
  const rightRequest = right.request;

  if (
    left === right ||
    left.issue_id === null ||
    right.issue_id === null ||
    left.issue_id === right.issue_id ||
    leftRequest.action_id === rightRequest.action_id ||
    left.host_reservation ||
    right.host_reservation ||
    !requestRoleMatchesConfiguredAssignment(config, leftRequest) ||
    !requestRoleMatchesConfiguredAssignment(config, rightRequest) ||
    leftRequest.workflow_id !== 'task_execution' ||
    rightRequest.workflow_id !== 'task_execution' ||
    leftRequest.workflow_id !== rightRequest.workflow_id ||
    leftRequest.run_id !== rightRequest.run_id ||
    leftRequest.stage_id !== 'validate_focused' ||
    rightRequest.stage_id !== leftRequest.stage_id ||
    leftRequest.wave_index !== rightRequest.wave_index ||
    leftRequest.config_digest !== rightRequest.config_digest ||
    leftRequest.scope_digest !== rightRequest.scope_digest ||
    canonicalJsonDigest(leftRequest.configured_context_files ?? []) !==
      canonicalJsonDigest(rightRequest.configured_context_files ?? []) ||
    leftRequest.configured_context_digest !== rightRequest.configured_context_digest
  )
    return false;

  if (
    left.observation?.tool_call_ref !== rightObservation.tool_call_ref ||
    left.observation?.agent_id !== rightObservation.agent_id
  )
    return false;

  return allowsSharedInvocationForConfiguredSlots(
    config,
    {
      workflow_id: leftRequest.workflow_id,
      stage_id: leftRequest.stage_id,
      assignment_index: leftRequest.assignment_index,
    },
    {
      workflow_id: rightRequest.workflow_id,
      stage_id: rightRequest.stage_id,
      assignment_index: rightRequest.assignment_index,
    },
  );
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

function snapshotHostStatePayloadRow(input: unknown): HostStatePayloadSqlRow | null {
  const row = snapshotWorkspaceSqlProjection(input, ['revision', 'payload', 'digest'], 'agent_host_state');
  const { revision, payload, digest } = row;

  if (
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof payload !== 'string' ||
    typeof digest !== 'string'
  )
    return null;

  return { revision, payload, digest };
}

function snapshotOwnerWorkStateRow(
  input: unknown,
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

function snapshotStateVersionRow(input: unknown, table: string): StateVersion | null {
  const row = snapshotWorkspaceSqlProjection(input, ['revision', 'digest'], table);
  const { revision, digest } = row;

  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || typeof digest !== 'string')
    return null;

  return { revision, digest };
}

function snapshotPayloadDigestRow(
  input: unknown,
  table: string,
): { readonly payload: string; readonly digest: string } | null {
  const row = snapshotWorkspaceSqlProjection(input, ['payload', 'digest'], table);
  const { payload, digest } = row;

  return typeof payload === 'string' && typeof digest === 'string' ? { payload, digest } : null;
}

function assertMaintenanceStateIntegrity(
  row: Record<string, unknown>,
  workspaceId: string,
  value: ReturnType<typeof checkedMaintenanceFence>,
): void {
  requireState(
    row.workspace_id === workspaceId && row.revision === value.revision && row.digest === canonicalJsonDigest(value),
    'session maintenance state checksum invalid',
  );
}

export function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function requireFence(condition: boolean, message: string): asserts condition {
  if (!condition) throw new HostStateError(message);
}

export const maintenanceIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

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

export interface MaintenanceFenceBinding {
  readonly schema: 'MaintenanceFenceBinding/v1';
  readonly project_ids: readonly string[];
  readonly operation_id: string;
  readonly manifest_digest: string;
  readonly request_digest: string;
  readonly bindings_digest: string;
  readonly closure_digest: string;
  readonly bundle_digest: string;
}

export interface MaintenanceFence {
  readonly schema: 'MaintenanceFence/v1';
  readonly workspace_id: string;
  readonly revision: number;
  readonly generation: number;
  readonly status: 'held' | 'released';
  readonly binding: MaintenanceFenceBinding;
  readonly token_digest: string;
}

export interface MaintenanceFenceReceipt {
  readonly fence: MaintenanceFence;
  readonly token: string;
}

export interface MaintenanceReleaseAuthorization {
  readonly schema: 'MaintenanceReleaseAuthorization/v1';
  readonly principal: string;
  readonly fence_digest: string;
  readonly closure_digest: string;
  readonly bundle_digest: string;
}

export interface MaintenanceReleaseVerifier {
  readonly principal: string;
  readonly projectIds: readonly string[];
  readonly verify: (
    fence: MaintenanceFence,
  ) => MaintenanceReleaseAuthorization | null | Promise<MaintenanceReleaseAuthorization | null>;
  /** Trusted operation owner; called synchronously on this connection inside acquisition's immediate transaction. */
  readonly verifyAcquisition?: (binding: MaintenanceFenceBinding, prior: MaintenanceFence | null) => void;
}

function assertMaintenanceBinding(value: unknown): asserts value is MaintenanceFenceBinding {
  requireFence(isRecord(value), 'maintenance binding invalid');
  const candidate = value;
  const projectIds: unknown = candidate.project_ids;

  requireFence(
    Object.keys(candidate).length === 8 &&
      candidate.schema === 'MaintenanceFenceBinding/v1' &&
      isStringArray(projectIds) &&
      projectIds.length > 0 &&
      projectIds.every((id) => maintenanceIdPattern.test(id)) &&
      projectIds.every((id, index) => index === 0 || projectIds[index - 1]! < id) &&
      typeof candidate.operation_id === 'string' &&
      maintenanceIdPattern.test(candidate.operation_id) &&
      [
        candidate.manifest_digest,
        candidate.request_digest,
        candidate.bindings_digest,
        candidate.closure_digest,
        candidate.bundle_digest,
      ].every((digest) => typeof digest === 'string' && hashPattern.test(digest)),
    'maintenance binding invalid',
  );
}

export function checkedMaintenanceBinding(value: unknown): MaintenanceFenceBinding {
  assertMaintenanceBinding(value);

  return value;
}

function assertMaintenanceFence(value: unknown): asserts value is MaintenanceFence {
  requireFence(isRecord(value), 'maintenance fence invalid');
  const fence = value;

  checkedMaintenanceBinding(fence.binding);
  requireFence(
    Object.keys(fence).length === 7 &&
      fence.schema === 'MaintenanceFence/v1' &&
      typeof fence.workspace_id === 'string' &&
      hashPattern.test(fence.workspace_id) &&
      typeof fence.revision === 'number' &&
      Number.isSafeInteger(fence.revision) &&
      fence.revision > 0 &&
      typeof fence.generation === 'number' &&
      Number.isSafeInteger(fence.generation) &&
      fence.generation > 0 &&
      (fence.status === 'held' || fence.status === 'released') &&
      typeof fence.token_digest === 'string' &&
      hashPattern.test(fence.token_digest),
    'maintenance fence invalid',
  );
}

export function checkedMaintenanceFence(value: unknown): MaintenanceFence {
  assertMaintenanceFence(value);

  return value;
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

export interface HistoricalTerminalSynthesisCaptureReceipt {
  readonly schema: 'HistoricalTerminalSynthesisCustodyReceipt/v1';
  readonly request_digest: string;
  readonly request: Readonly<Record<string, unknown>>;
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

export const digestPattern = /^[a-f0-9]{64}$/;
export const receiptByteLimit = 64 * 1024 * 1024;

/** Preserve each retained component's domain bounds and actual envelope depth. */
export function serializeInitialSourceContinuationReceipt(
  receipt: InitialSourceContinuationReceipt,
  depth = 0,
): string {
  canonicalJsonAtDepth(null, depth);
  requireInitial(isPlainRecord(receipt) && hasEnvelopeKeys(receipt, receiptKeys), 'receipt envelope keys differ');

  const payload = canonicalJsonComponents(receipt, depth, (value, at, key) =>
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

function hasEnvelopeKeys(value: Record<string, unknown>, expectedKeys: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === expectedKeys.length &&
    expectedKeys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
    })
  );
}

function rawEnvelope<T extends object>(schema: z.ZodType<T>, keys: readonly string[]): z.ZodType<T> {
  return z.custom<T>((candidate) => {
    try {
      return isPlainRecord(candidate) && hasEnvelopeKeys(candidate, keys) && schema.safeParse(candidate).success;
    } catch {
      return false;
    }
  });
}

const digestSchema = z.string().regex(digestPattern);

const receiptKeys = Object.freeze([
  'schema',
  'continuation_id',
  'request_digest',
  'request',
  'prior_work',
  'prior_ledger',
  'prior_journal',
  'prior_work_version',
  'prior_ledger_version',
  'prior_journal_version',
  'successor_work',
  'successor_ledger',
  'successor_journal',
  'work_version',
  'ledger_version',
  'journal_version',
  'rights_granted',
  'accepted_result',
  'runtime_acceptance',
  'status',
]);

const requestKeys = Object.freeze([
  'schema',
  'identity',
  'attempt',
  'nativeSessionHandle',
  'expectedWork',
  'expectedLedger',
  'expectedJournal',
  'expectedMaintenanceGeneration',
  'configDigest',
  'priorRuntimeCodeDigest',
  'currentRuntimeCodeDigest',
  'currentSourceScope',
  'authorizedSourceChanges',
  'sourceAuthorizationReference',
  'sourceAuthorizationSha256',
  'priorEngineSnapshot',
  'currentInitialRequest',
]);

const sourceEntryKeys = Object.freeze(['path', 'exists', 'bytes', 'sha256']);

const stateVersionSchema = rawEnvelope(
  z.object({ revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), digest: digestSchema }).strict(),
  ['revision', 'digest'],
);

const workIdentitySchema = rawEnvelope(
  z
    .object({
      repository_id: z.string(),
      project_ids: z.array(z.string()),
      integrations_digest: digestSchema,
      work_id: z.string(),
    })
    .strict(),
  ['repository_id', 'project_ids', 'integrations_digest', 'work_id'],
);

const scopedPathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (path) =>
      !path.includes('\\') &&
      !path.startsWith('/') &&
      !path.endsWith('/') &&
      !/^[A-Za-z]:/.test(path) &&
      !Array.from(path).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) &&
      path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
  );

const presentSourceEntrySchema = rawEnvelope(
  z
    .object({
      path: scopedPathSchema,
      exists: z.literal(true),
      bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      sha256: digestSchema,
    })
    .strict(),
  sourceEntryKeys,
);

const absentSourceEntrySchema = rawEnvelope(
  z.object({ path: scopedPathSchema, exists: z.literal(false), bytes: z.null(), sha256: z.null() }).strict(),
  sourceEntryKeys,
);

const scopedSourceEntrySchema = z.union([presentSourceEntrySchema, absentSourceEntrySchema]);

const scopedSourceSnapshotSchema = z.custom<ScopedSourceSnapshot>((candidate) => {
  try {
    parseScopedSourceSnapshot(candidate);

    return true;
  } catch {
    return false;
  }
});

const scopedSourceChangeSchema = rawEnvelope(
  z
    .object({
      path: scopedPathSchema,
      kind: z.enum(['changed', 'appeared', 'disappeared']),
      before: scopedSourceEntrySchema,
      after: scopedSourceEntrySchema,
    })
    .strict()
    .superRefine((change, context) => {
      const before = change.before;
      const after = change.after;

      const valid =
        change.path === before.path &&
        change.path === after.path &&
        ((change.kind === 'appeared' && before.exists === false && after.exists === true) ||
          (change.kind === 'disappeared' && before.exists === true && after.exists === false) ||
          (change.kind === 'changed' &&
            before.exists === true &&
            after.exists === true &&
            (before.bytes !== after.bytes || before.sha256 !== after.sha256)));

      if (!valid) context.addIssue({ code: 'custom', message: 'source change does not bind two distinct entries' });
    }),
  ['path', 'kind', 'before', 'after'],
);

const lifecycleArtifactReferenceSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('LifecycleArtifactReference/v1'),
      kind: z.enum([
        'source_plan',
        'acceptance_manifest',
        'implementation_scope',
        'scope_snapshot',
        'execution_approval',
        'platform_knowledge',
        'implementation_policy',
        'change_impact_pre',
        'change_impact_post',
        'documentation_validation',
        'documentation_clear',
        'implementation_result',
        'validation_receipt',
        'test_receipt',
        'review_packet',
        'review_receipt',
        'reverse_validation',
        'dispatch_reservation',
        'dispatch_attestation',
        'architect_decision',
        'delivery_manifest',
        'delivery_receipt',
        'runtime_receipt',
        'user_testing_receipt',
        'feedback',
        'feedback_consumption',
        'correction_authorization',
        'decision',
        'recovery',
      ]),
      artifact_schema: z.string(),
      record_id: z.string(),
      path: z.string(),
      sha256: z.string(),
      source_revision: z.string(),
      scope_id: z.string(),
      ac_ids: z.array(z.string()),
      generation: z.number().nullable(),
      implementation_fingerprint: z.string().nullable(),
      delivery_cycle_id: z.string().nullable(),
      principal: z.string().nullable(),
      decision: z.union([
        z.literal(null),
        z.enum(['pass', 'fail', 'approved', 'accepted', 'feedback', 'rejected', 'unknown']),
      ]),
      disposition: z.enum(['current', 'consumed', 'retired']),
    })
    .strict(),
  [
    'schema',
    'kind',
    'artifact_schema',
    'record_id',
    'path',
    'sha256',
    'source_revision',
    'scope_id',
    'ac_ids',
    'generation',
    'implementation_fingerprint',
    'delivery_cycle_id',
    'principal',
    'decision',
    'disposition',
  ],
);

const rawSessionBridgeRequestSchema = z.custom<SessionBridgeRequest>((candidate) => {
  try {
    const digest = canonicalJsonDigest(candidate);

    return canonicalJsonDigest(parseSessionBridgeRequest(candidate)) === digest;
  } catch {
    return false;
  }
});

const sessionBridgeSnapshotSchema = rawEnvelope(
  z
    .object({
      run_id: z.string().min(1),
      status: z.literal('suspended'),
      step_id: z.literal('wave-0'),
      requests: z.array(rawSessionBridgeRequestSchema).length(1),
      observations: z.array(z.never()).length(0),
    })
    .strict(),
  ['run_id', 'status', 'step_id', 'requests', 'observations'],
);

const rawWorkStateSchema = z.custom<WorkState>((candidate) => {
  try {
    canonicalJsonDigest(candidate);

    return validateWorkState(candidate);
  } catch {
    return false;
  }
});

const rawCoordinationLedgerSchema = z.custom<CoordinationLedger>((candidate) => {
  try {
    return validateCoordinationLedgerV1(candidate).ok;
  } catch {
    return false;
  }
});

const rawMastraSessionLedgerSchema = z.custom<MastraSessionLedgerState>((candidate) => {
  try {
    parseMastraSessionLedgerState(candidate);

    return true;
  } catch {
    return false;
  }
});

const initialSourceContinuationRequestSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('InitialSourceContinuationRequest/v1'),
      identity: workIdentitySchema,
      attempt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      nativeSessionHandle: z.string().min(1),
      expectedWork: stateVersionSchema,
      expectedLedger: stateVersionSchema,
      expectedJournal: stateVersionSchema,
      expectedMaintenanceGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      configDigest: digestSchema,
      priorRuntimeCodeDigest: digestSchema,
      currentRuntimeCodeDigest: digestSchema,
      currentSourceScope: scopedSourceSnapshotSchema,
      authorizedSourceChanges: z.array(scopedSourceChangeSchema).min(1),
      sourceAuthorizationReference: lifecycleArtifactReferenceSchema,
      sourceAuthorizationSha256: digestSchema,
      priorEngineSnapshot: sessionBridgeSnapshotSchema,
      currentInitialRequest: rawSessionBridgeRequestSchema,
    })
    .strict()
    .superRefine((request, context) => {
      if (request.sourceAuthorizationSha256 !== request.sourceAuthorizationReference.sha256)
        context.addIssue({ code: 'custom', message: 'source authorization checksum differs' });
    }),
  requestKeys,
);

const initialSourceContinuationReceiptSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('InitialSourceContinuationReceipt/v1'),
      continuation_id: digestSchema,
      request_digest: digestSchema,
      request: initialSourceContinuationRequestSchema,
      prior_work: rawWorkStateSchema,
      prior_ledger: rawCoordinationLedgerSchema,
      prior_journal: rawMastraSessionLedgerSchema,
      prior_work_version: stateVersionSchema,
      prior_ledger_version: stateVersionSchema,
      prior_journal_version: stateVersionSchema,
      successor_work: rawWorkStateSchema,
      successor_ledger: rawCoordinationLedgerSchema,
      successor_journal: rawMastraSessionLedgerSchema,
      work_version: stateVersionSchema,
      ledger_version: stateVersionSchema,
      journal_version: stateVersionSchema,
      rights_granted: z.literal(false),
      accepted_result: z.literal(false),
      runtime_acceptance: z.literal(false),
      status: z.literal('initial_request_ready'),
    })
    .strict()
    .superRefine((receipt, context) => {
      if (receipt.request_digest !== canonicalJsonDigest(receipt.request))
        context.addIssue({ code: 'custom', message: 'request digest differs from its raw request envelope' });
    }),
  receiptKeys,
);

export function isInitialSourceContinuationRequest<Candidate>(
  candidate: Candidate,
): candidate is Candidate & InitialSourceContinuationRequest {
  return initialSourceContinuationRequestSchema.safeParse(candidate).success;
}

export function isInitialSourceContinuationReceipt<Candidate>(
  candidate: Candidate,
): candidate is Candidate & InitialSourceContinuationReceipt {
  return initialSourceContinuationReceiptSchema.safeParse(candidate).success;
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
    receipt.schema === 'InitialSourceContinuationReceipt/v1' &&
      digestPattern.test(receipt.continuation_id) &&
      digestPattern.test(receipt.request_digest) &&
      receipt.request_digest === canonicalJsonDigest(receipt.request) &&
      receipt.rights_granted === false &&
      receipt.accepted_result === false &&
      receipt.runtime_acceptance === false &&
      receipt.status === 'initial_request_ready' &&
      receipt.prior_journal.completed.length === 0 &&
      receipt.prior_journal.research_wave_exposure === undefined &&
      receipt.successor_journal.completed.length === 0 &&
      receipt.successor_journal.research_wave_exposure === undefined &&
      receipt.successor_journal.items.length === 1 &&
      receipt.successor_journal.items[0]!.issue_id === null &&
      receipt.successor_journal.items[0]!.observation === null &&
      receipt.successor_journal.items[0]!.host_reservation === undefined &&
      receipt.successor_journal.items[0]!.request.action_id === receipt.request.currentInitialRequest.action_id &&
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
      ),
    'receipt changes the original run/contracts/permission or contains an issued action',
  );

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

  requireInitial(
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
      sameInitialContinuationValue(request.expectedJournal, receipt.prior_journal_version) &&
      original.revision === receipt.prior_work_version.revision &&
      canonicalJsonDigest(original) === receipt.prior_work_version.digest &&
      priorLedger.revision === receipt.prior_ledger_version.revision &&
      coordinationLedgerDigest(priorLedger) === receipt.prior_ledger_version.digest &&
      priorJournal.workspace_id === original.workspace_id &&
      priorJournal.work_id === request.identity.work_id &&
      priorJournal.run_id === original.execution.run_id &&
      canonicalJsonDigest(priorJournal) === receipt.prior_journal_version.digest &&
      receipt.work_version.revision === receipt.prior_work_version.revision + 1 &&
      successor.revision === receipt.work_version.revision &&
      successor.lifecycle.revision === successor.revision &&
      canonicalJsonDigest(successor) === receipt.work_version.digest &&
      receipt.ledger_version.revision === receipt.prior_ledger_version.revision + 1 &&
      successorLedger.revision === receipt.ledger_version.revision &&
      coordinationLedgerDigest(successorLedger) === receipt.ledger_version.digest &&
      receipt.journal_version.revision === receipt.prior_journal_version.revision + 1 &&
      canonicalJsonDigest(successorJournal) === receipt.journal_version.digest &&
      successor.workspace_id === original.workspace_id &&
      sameInitialContinuationValue(successor.binding, {
        ...original.binding,
        work_source_revision: request.currentSourceScope.digest,
        runtime_code_digest: request.currentRuntimeCodeDigest,
        runtime_source_revision: request.currentRuntimeCodeDigest,
      }) &&
      successor.binding.config_digest === original.binding.config_digest &&
      successor.binding.scope_contract_digest === original.binding.scope_contract_digest &&
      successor.binding.acceptance_manifest_digest === original.binding.acceptance_manifest_digest &&
      sameInitialContinuationValue(successor.contracts, original.contracts) &&
      sameInitialContinuationValue(successor.artifacts, original.artifacts) &&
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
      ) &&
      successor.execution.status === original.execution.status &&
      successor.execution.phase === original.execution.phase &&
      successor.execution.run_id === original.execution.run_id &&
      successor.execution.input_digest === original.execution.input_digest &&
      sameInitialContinuationValue(successor.execution.assignment_attempts, original.execution.assignment_attempts) &&
      priorJournal.completed.length === 0 &&
      priorJournal.items.length === 1 &&
      priorJournal.items[0]!.issue_id === null &&
      priorJournal.items[0]!.observation === null &&
      priorJournal.items[0]!.host_reservation === undefined &&
      canonicalJsonDigest(parseSessionBridgeRequest(priorJournal.items[0]!.request)) ===
        canonicalJsonDigest(parseSessionBridgeRequest(request.priorEngineSnapshot.requests[0]!)) &&
      successorJournal.workspace_id === priorJournal.workspace_id &&
      successorJournal.work_id === priorJournal.work_id &&
      successorJournal.attempt === priorJournal.attempt &&
      successorJournal.run_id === priorJournal.run_id &&
      successorJournal.step_id === 'wave-0' &&
      successorJournal.completed.length === 0 &&
      successorJournal.items.length === 1 &&
      sameInitialContinuationValue(successorJournal.source_scope, request.currentSourceScope) &&
      sameInitialContinuationValue(successorJournal.items[0]!.request, request.currentInitialRequest) &&
      successorJournal.items[0]!.issue_id === null &&
      successorJournal.items[0]!.observation === null &&
      successorJournal.items[0]!.host_reservation === undefined &&
      request.currentInitialRequest.action_id !== priorJournal.items[0]!.request.action_id &&
      request.currentInitialRequest.run_id === original.execution.run_id &&
      request.currentInitialRequest.config_digest === original.binding.config_digest &&
      request.currentInitialRequest.scope_digest === request.currentSourceScope.digest &&
      request.currentInitialRequest.wave_index === 0 &&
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
      request.sourceAuthorizationSha256 === request.sourceAuthorizationReference.sha256 &&
      oldTicket !== undefined &&
      oldTicket.status === 'active' &&
      oldTicket.thread_id === request.nativeSessionHandle &&
      oldTicket.source_revision === original.binding.work_source_revision &&
      oldTicket.generation === priorLedger.open_generation &&
      oldTicket.expires_at !== null &&
      oldClaims.length === 1 &&
      oldClaims[0]!.thread_id === request.nativeSessionHandle &&
      oldClaims[0]!.lease_expires_at === oldTicket.expires_at &&
      newTicket !== undefined &&
      newTicket.status === 'active' &&
      newTicket.thread_id === request.nativeSessionHandle &&
      newTicket.source_revision === request.currentSourceScope.digest &&
      newTicket.expires_at !== null &&
      oldTicket.expires_at !== null &&
      Date.parse(oldTicket.expires_at) <= Date.parse(newTicket.created_at) &&
      newTicket.ticket_id === successor.lease?.ticket_id &&
      newTicket.generation === successor.lease?.generation &&
      newClaims.length === 1 &&
      newClaims[0]!.ticket_id === newTicket.ticket_id &&
      newClaims[0]!.lease_expires_at === newTicket.expires_at &&
      successorOldTicket?.status === 'read_only' &&
      oldClaims.every(
        (claim) => successorLedger.claims.find((entry) => entry.claim_id === claim.claim_id)?.status === 'recovered',
      ) &&
      Boolean(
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
      ) &&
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
      successorLedger.rebinds.length === priorLedger.rebinds.length + 1,
    'receipt does not preserve the full same-attempt Work, contract, authorization, lease, journal and coordination lineage',
  );

  return receipt;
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
  readonly body: Readonly<Record<string, unknown>>;
}

function parseSynthesisCorrectionReceipt(value: unknown): ParsedSynthesisCorrectionReceipt | null {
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

  if (typeof digest !== 'string') return null;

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
    | { readonly schema: 'VidaReadOnlyDispatchRepairPlan/v2'; readonly maintenance_generation: number }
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

const validDispatchPlan = sessionValidators.compile<ReadOnlyDispatchPlan>({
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
        required: ['maintenance_generation'],
        properties: { maintenance_generation: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
      },
    },
  ],
});

function parseReadOnlyDispatchPlanRow(
  input: unknown,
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
    typeof row.payload === 'string' && typeof row.digest === 'string' && typeof row.logical_action_id === 'string',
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

function parseReadOnlyDispatchActivation(value: unknown, actionId: string): ReadOnlyDispatchActivation | null {
  if (!isPlainRecord(value)) return null;
  const { schema, plan_digest, logical_action_id, dispatch_action_id, issue_id, prior_issue_id, generation } = value;

  if (
    schema !== 'VidaReadOnlyDispatchActivation/v1' ||
    typeof plan_digest !== 'string' ||
    logical_action_id !== actionId ||
    typeof dispatch_action_id !== 'string' ||
    typeof issue_id !== 'string' ||
    typeof prior_issue_id !== 'string' ||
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

  #mayShareReadonlyInvocation(
    left: MastraLedgerItem,
    right: MastraLedgerItem,
    rightObservation: SessionBridgeObservation,
  ): boolean {
    return mayShareReadonlySessionInvocation(this.#config, left, right, rightObservation);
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

    assertMaintenanceStateIntegrity(row, this.#workspaceId, value);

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
        typeof state.run_id === 'string',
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
      [...state.items, ...state.completed.flatMap((wave) => wave.items)].every(
        (item) =>
          item.request?.run_id === state.run_id &&
          sameJson(item.request.corrective_execution ?? null, state.corrective_execution ?? null) &&
          item.request?.scope_digest &&
          (item.issue_id === null || typeof item.issue_id === 'string') &&
          (item.host_reservation === undefined ||
            (item.host_reservation.schema === 'WorkflowSessionReservation/v1' &&
              item.host_reservation.receipt.attempt.attempt_id &&
              item.host_reservation.receipt.attempt.correction_generation ===
                (state.corrective_execution?.correction_generation ?? 0) &&
              sameJson(
                item.host_reservation.receipt.attempt.correction_authorization ?? null,
                state.corrective_execution?.authorization ?? null,
              ) &&
              item.host_reservation.request.workItemId === state.work_id &&
              item.host_reservation.request.stageId === item.request.stage_id &&
              item.host_reservation.request.assignmentIndex === item.request.assignment_index)) &&
          (item.observation === null ||
            (item.observation.action_id === item.request.action_id &&
              item.observation.issue_id === item.issue_id &&
              item.observation.host_attempt_id === item.host_reservation?.receipt.attempt.attempt_id)) &&
          validateResearchJournalItem(item, state),
      ),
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

  #change(
    workId: string,
    attempt: number,
    expected: StateVersion,
    update: (state: MastraSessionLedgerState) => MastraSessionLedgerState,
  ): MastraSessionLedgerSnapshot {
    requireState(!this.#database.inTransaction, 'nested Mastra ledger transaction is forbidden');

    return this.#database
      .transaction(() => {
        this.#assertJournalWritesAllowed();
        this.#assertWorkingGeneration();
        const current = this.#read(workId, attempt);
        requireState(
          current?.version.revision === expected.revision && current.version.digest === expected.digest,
          'Mastra session ledger compare-and-swap conflict',
        );
        const state = update(current.state);
        this.#assertFreshConfig();
        const digest = canonicalJsonDigest(state);

        const result = this.#database
          .query(
            'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
          )
          .run(
            expected.revision + 1,
            canonicalJson(state),
            digest,
            this.#workspaceId,
            workId,
            attempt,
            expected.revision,
            expected.digest,
          );

        requireState(result.changes === 1, 'Mastra session ledger compare-and-swap conflict');

        return this.#read(workId, attempt)!;
      })
      .immediate();
  }

  #readDispatchPlan(workId: string, attempt: number, actionId: string): ReadOnlyDispatchPlan | null {
    const table = this.#database
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_readonly_dispatch_repair'")
      .get();

    if (!table) return null;

    const row = this.#database
      .query(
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
      .query<unknown, [string, string, number, string]>(
        'SELECT payload,digest FROM agent_host_readonly_dispatch_activation WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=?',
      )
      .get(this.#workspaceId, workId, attempt, actionId);

    if (!input) return null;
    const row = snapshotPayloadDigestRow(input, 'agent_host_readonly_dispatch_activation');

    if (!row) throw new Error('read-only dispatch activation is invalid');
    const value: unknown = JSON.parse(row.payload);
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
      current.version.revision === plan.mastra_version.revision &&
      current.version.digest === plan.mastra_version.digest &&
      current.state.items.some(
        (item) =>
          item.request.action_id === actionId && item.issue_id === plan.prior_issue_id && item.observation === null,
      )
      ? { native_session_handle: plan.prior_native_handle, plan_digest: plan.digest }
      : null;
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
            [current.version, plan.mastra_version].every(
              (version) => version.revision === expected.revision && version.digest === expected.digest,
            ),
          'read-only dispatch plan or journal CAS version changed',
        );
        requireState(
          plan.schema === 'VidaReadOnlyDispatchRepairPlan/v1' ||
            plan.maintenance_generation === this.#openedMaintenanceGeneration,
          'read-only dispatch maintenance generation changed',
        );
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

        const ownerRows = this.#database
          .query<unknown, [string]>(
            "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work'",
          )
          .all(this.#workspaceId)
          .map((row) =>
            snapshotOwnerWorkStateRow(row, workId, current.state.run_id, 'paused owner work version changed'),
          );

        const matched = ownerRows.filter((row) => row !== null);
        const ownerRow = matched.length === 1 ? matched[0] : null;

        requireState(
          ownerRow?.revision === plan.work_version.revision &&
            ownerRow.digest === plan.work_version.digest &&
            ownerRow.work.lease === null,
          'paused owner work version changed',
        );

        const ledgerInput = this.#database
          .query<unknown, [string]>(
            "SELECT revision,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
          )
          .get(this.#workspaceId);

        const ledgerRow = ledgerInput ? snapshotStateVersionRow(ledgerInput, 'agent_host_state ledger') : null;

        requireState(
          ledgerRow?.revision === plan.ledger_version.revision && ledgerRow.digest === plan.ledger_version.digest,
          'shared coordination version changed',
        );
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

        const updated = this.#database
          .query(
            'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
          )
          .run(
            expected.revision + 1,
            canonicalJson(state),
            canonicalJsonDigest(state),
            this.#workspaceId,
            workId,
            attempt,
            expected.revision,
            expected.digest,
          );

        requireState(updated.changes === 1, 'read-only dispatch journal CAS conflict');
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

  synthesisCorrection(workId: string, attempt: number, actionId: string): SynthesisObservationCorrectionPlan | null {
    const table = this.#database
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_synthesis_observation_correction'")
      .get();

    if (!table) return null;

    const input = this.#database
      .query<unknown, [string, string, number, string]>(
        'SELECT payload,digest FROM agent_host_synthesis_observation_correction WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
      )
      .get(this.#workspaceId, workId, attempt, actionId);

    if (!input) return null;
    const row = snapshotPayloadDigestRow(input, 'agent_host_synthesis_observation_correction');

    if (!row) throw new Error('synthesis correction receipt is invalid');
    const value: unknown = JSON.parse(row.payload);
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

  /** Preserve an observed native result and reset only its inadmissible derived synthesis slot. */
  correctObservedSynthesis(plan: SynthesisObservationCorrectionPlan): MastraSessionLedgerSnapshot {
    const { digest, ...body } = plan;
    requireState(
      plan.schema === 'VidaSynthesisObservationCorrectionPlan/v1' &&
        plan.workspace_id === this.#workspaceId &&
        digest === canonicalJsonDigest(body) &&
        plan.config_digest === this.#configDigest &&
        plan.predecessor_refs.length > 0 &&
        /^[a-f0-9]{64}$/.test(plan.catalog_digest) &&
        typeof plan.owner_correction_pointer === 'string' &&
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
        const config = loadRuntimeConfig(this.#repositoryRoot);

        const stage = config.workflows[item.request.workflow_id]?.stages.find(
          (entry) => entry.id === item.request.stage_id,
        );

        requireState(
          item.request.action_id === plan.action_id &&
            item.issue_id === plan.prior_issue_id &&
            item.observation?.status === 'reported_complete' &&
            !!item.research_activation &&
            !item.research_normalization &&
            !item.host_reservation &&
            sameJson(item, plan.original_item) &&
            item.request.config_digest === plan.config_digest &&
            item.request.scope_digest === plan.source_digest &&
            stage?.kind === 'synthesize' &&
            stage.produces.includes('ResearchSynthesis/v1'),
          'synthesis correction is not the exact observed unnormalized native item',
        );

        const owners = this.#database
          .query<unknown, [string]>(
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
        const owner = ownerRow?.work ?? null;

        const ledgerInput = this.#database
          .query<unknown, [string]>(
            "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
          )
          .get(this.#workspaceId);

        const ledger = ledgerInput ? snapshotHostStatePayloadRow(ledgerInput) : null;

        requireState(
          owner?.lease === null &&
            owner.execution.status === 'suspended' &&
            owner.binding.repository_id === plan.repository_id &&
            sameJson(owner.binding.project_ids, plan.project_ids) &&
            owner.binding.integrations_digest === plan.integrations_digest &&
            owner.binding.config_digest === plan.config_digest &&
            owner.binding.work_source_revision === plan.source_digest &&
            owner.artifacts.every(
              (artifact) => artifact.schema !== 'ResearchSynthesis/v1' || artifact.stage_id !== item.request.stage_id,
            ) &&
            ownerRow?.revision === plan.expected_work.revision &&
            ownerRow.digest === plan.expected_work.digest &&
            canonicalJsonDigest(owner) === ownerRow.digest &&
            ledger?.revision === plan.expected_ledger.revision &&
            ledger.digest === plan.expected_ledger.digest &&
            coordinationLedgerDigest(JSON.parse(ledger.payload)) === ledger.digest,
          'synthesis correction owner, artifacts or coordination CAS changed',
        );

        const state: MastraSessionLedgerState = {
          ...current.state,
          items: [{ request: item.request, issue_id: null, observation: null }],
        };

        const updated = this.#database
          .query(
            'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
          )
          .run(
            current.version.revision + 1,
            canonicalJson(state),
            canonicalJsonDigest(state),
            this.#workspaceId,
            plan.work_id,
            plan.attempt,
            current.version.revision,
            current.version.digest,
          );

        requireState(updated.changes === 1, 'synthesis correction journal CAS lost');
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
          .query(
            'SELECT logical_action_id,payload,digest FROM agent_host_readonly_dispatch_repair WHERE workspace_id=? AND work_id=? AND attempt=? AND generation=1',
          )
          .all(this.#workspaceId, workId, attempt);

        const plan = plans
          .map((row: unknown) => parseReadOnlyDispatchPlanRow(row, this.#workspaceId, workId, attempt))
          .find((entry) => entry.dispatch_action_id === observation.action_id);

        requireState(
          plan !== undefined &&
            plan.replacement_issue_id === observation.issue_id &&
            observation.host_attempt_id === undefined,
          'replacement report has no matching read-only dispatch',
        );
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

        const changed = this.#database
          .query(
            'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
          )
          .run(
            expected.revision + 1,
            canonicalJson(state),
            canonicalJsonDigest(state),
            this.#workspaceId,
            workId,
            attempt,
            expected.revision,
            expected.digest,
          );

        requireState(changed.changes === 1, 'replacement report journal CAS conflict');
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
    workflowStatus: 'suspended' | 'success' | 'failed' | 'canceled' | 'unknown' = 'unknown',
  ): MastraSessionLedgerSnapshot {
    const project = (value: MastraSessionLedgerSnapshot): MastraSessionLedgerSnapshot =>
      stepId === null
        ? freezeJsonValue({ ...value, resume_status: workflowStatus === 'success' ? 'complete' : 'blocked' })
        : value;

    requireState(
      stepId === null || workflowStatus === 'suspended' || workflowStatus === 'unknown',
      'terminal workflow cannot have suspended requests',
    );
    requireState(
      (stepId === null && requests.length === 0) ||
        (stepId !== null && requests.length > 0 && requests.every((request) => request.run_id === runId)),
      'Mastra session snapshot has invalid suspended requests',
    );
    const current = this.#read(workId, attempt);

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
        items: requests.map((request) => ({ request, issue_id: null, observation: null })),
        completed: [],
      };

      const digest = canonicalJsonDigest(state);

      const result = this.#database
        .transaction(() => {
          this.#assertJournalWritesAllowed();
          this.#assertWorkingGeneration();

          return this.#database
            .query(
              'INSERT INTO agent_host_mastra_session_ledger (workspace_id,work_id,attempt,revision,payload,digest) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING',
            )
            .run(this.#workspaceId, workId, attempt, 1, canonicalJson(state), digest);
        })
        .immediate();

      if (result.changes === 0) return this.sync(workId, attempt, runId, stepId, requests, sourceScope, workflowStatus);

      return this.#read(workId, attempt)!;
    }

    requireState(current.state.run_id === runId, 'Mastra session run id differs from ledger');
    requireState(
      requests.every((request) =>
        sameJson(request.corrective_execution ?? null, current.state.corrective_execution ?? null),
      ),
      'Mastra corrective request authority differs',
    );

    if (current.state.source_scope)
      requireState(
        sourceScope?.digest === current.state.source_scope.digest,
        'Mastra session scoped source changed; affected evidence must be revalidated',
      );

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

    if (
      current.state.corrective_execution &&
      current.state.step_id === null &&
      current.state.items.length === 0 &&
      current.state.completed.length === 0
    ) {
      requireState(stepId !== null, 'corrective engine has not reached its first configured suspension');

      return this.#change(workId, attempt, current.version, (state) => ({
        ...(({ research_wave_exposure: _exposure, ...retained }) => retained)(state),
        step_id: stepId,
        items: requests.map((request) => ({ request, issue_id: null, observation: null })),
      }));
    }

    requireState(
      current.state.step_id !== null &&
        current.state.items.every((item) => item.observation !== null) &&
        !current.state.completed.some((entry) => entry.step_id === stepId),
      'Mastra advanced without all unique observed effects',
    );

    return project(
      this.#change(workId, attempt, current.version, (state) => ({
        ...(({ research_wave_exposure: _exposure, ...retained }) => retained)(state),
        step_id: stepId,
        items: requests.map((request) => ({ request, issue_id: null, observation: null })),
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
      const config = loadRuntimeConfig(this.#repositoryRoot);

      const containsResearch = state.items.some((item) => {
        const stage = config.workflows[item.request.workflow_id]?.stages.find(
          (candidate) => candidate.id === item.request.stage_id,
        );

        return stage?.produces.includes('ResearchResult/v1') || stage?.produces.includes('ResearchSynthesis/v1');
      });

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

      const isResearch = (item: MastraLedgerItem) => {
        const stage = config.workflows[item.request.workflow_id]?.stages.find(
          (candidate) => candidate.id === item.request.stage_id,
        );

        return stage?.produces.includes('ResearchResult/v1') || stage?.produces.includes('ResearchSynthesis/v1');
      };

      const researchItems = state.items.filter(isResearch);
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

      const researchItems = state.items.filter((item) => {
        const stage = config.workflows[item.request.workflow_id]?.stages.find(
          (candidate) => candidate.id === item.request.stage_id,
        );

        return stage?.produces.includes('ResearchResult/v1') || stage?.produces.includes('ResearchSynthesis/v1');
      });

      requireState(researchItems.length > 0, 'research exposure barrier has no canonical research action');
      requireState(
        state.items.every((item) => item.issue_id !== null && item.observation === null && !item.host_reservation),
        'research exposure barrier requires the complete unobserved, unreserved issued wave',
      );
      requireState(
        researchItems.every((item) => item.research_activation),
        'research exposure barrier requires every instruction activation to be committed',
      );

      return { ...state, research_wave_exposure: 'possible' };
    });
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

    const recorded = [...current.state.items, ...current.state.completed.flatMap((wave) => wave.items)].find(
      (item) => item.request.action_id === observation.action_id && item.observation !== null,
    );

    if (!recorded) {
      const item = this.hostState.findArchivedReportedObservation(workId, attempt, observation);

      return item ? { snapshot: current, item } : null;
    }

    requireState(
      recorded.issue_id === observation.issue_id &&
        canonicalJsonDigest(recorded.observation) === canonicalJsonDigest(observation),
      'Mastra session observation retry differs from recorded terminal observation',
    );
    this.#attachObservedPrewriterPreparation(workId, attempt, current, observation);

    return { snapshot: current, item: recorded };
  }

  #attachObservedPrewriterPreparation(
    workId: string,
    attempt: number,
    journal: MastraSessionLedgerSnapshot,
    observation: SessionBridgeObservation,
  ): void {
    if (observation.status !== 'reported_complete') return;

    const matches = [...journal.state.items, ...journal.state.completed.flatMap((wave) => wave.items)].filter(
      (item) => item.request.action_id === observation.action_id,
    );

    if (matches.length !== 1 || matches[0]!.request.stage_id !== 'review_source_prewrite') return;
    attachObservedSourcePreparation({
      repositoryRoot: this.#repositoryRoot,
      hostState: this.hostState,
      workId,
      attempt,
      journal,
      observation,
    });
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

    const recorded =
      current &&
      [...current.state.items, ...current.state.completed.flatMap((wave) => wave.items)].find(
        (item) => item.request.action_id === observation.action_id && item.observation !== null,
      );

    if (recorded) {
      requireState(
        recorded.issue_id === observation.issue_id &&
          canonicalJsonDigest(recorded.observation) === canonicalJsonDigest(observation),
        'Mastra session observation retry differs from recorded terminal observation',
      );
      this.#attachObservedPrewriterPreparation(workId, attempt, current!, observation);

      return current!;
    }

    requireState(
      current?.state.research_wave_exposure !== 'preparing',
      'research wave has not crossed the durable exposure barrier; report is premature',
    );
    const issued = current?.state.items.find((item) => item.request.action_id === observation.action_id);

    if (issued?.host_reservation) {
      const reservation = issued.host_reservation;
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
      requireState(
        observation.output_digest === canonicalJsonDigest(observation.summary),
        'Mastra session report output digest differs',
      );
      requireState(
        (() => {
          const matches = [...state.items, ...state.completed.flatMap((entry) => entry.items)].filter(
            (entry) => entry.observation?.tool_call_ref === observation.tool_call_ref,
          );

          return (
            matches.length === 0 ||
            (matches.length === 1 &&
              state.items.includes(matches[0]!) &&
              this.#mayShareReadonlyInvocation(matches[0]!, item!, observation))
          );
        })(),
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
