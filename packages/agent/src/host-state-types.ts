import type { CoordinationLedger } from './contracts/envelopes.js';
import type { OperationReservation } from './governance/edictum-boundary.js';
import type { LifecycleState } from './lifecycle/lifecycle-state.js';
import type { SessionBridgeObservation } from './orchestration/mastra-session-bridge-contract.js';
import type {
  MastraSessionLedgerState,
  MigrationRebindAuthorization,
  MigrationRebindRequest,
  WorkflowAttemptApprovalAuthorization,
  WorkflowAttemptReceipt,
} from './orchestration/mastra-session-ledger.js';
import type { ScopedSourceSnapshot } from './orchestration/scoped-source-snapshot.js';
import type { SessionEngineBinding } from './orchestration/session-engine-snapshot.js';
import type { WorkExecutionContext } from './orchestration/workflow-session-reservation-contract.js';
import type { WorkflowApprovalAction } from './runtime-kernel.js';

export interface AssignmentAttempt {
  readonly assignment_id: string;
  readonly attempt_id: string;
  readonly previous_attempt_id: string | null;
  readonly request_digest: string;
  readonly stage_id: string;
  readonly assignment_index: number;
  readonly correction_generation: number;
  readonly correction_authorization: ContractReference | null;
  readonly lease: { readonly ticket_id: string; readonly thread_id: string; readonly generation: number };
  readonly status: 'started' | 'completed' | 'uncertain' | 'no_effect';
  readonly result: unknown;
  readonly result_digest: string | null;
  readonly reconciliation: WorkflowAttemptReconciliationAuthorization | null;
}

export interface ContractReference {
  readonly schema: string;
  readonly path: string;
  readonly sha256: string;
}

export interface CoordinationTicketMigrationLineage {
  readonly schema: 'WorkMigrationLineage/v1';
  readonly source_schema: 'CoordinationTicket/v1';
  readonly source_sha256: string;
  readonly source_work_id: string;
  readonly source_revision: string;
  readonly original_run_id: null;
  readonly continuation_run_id: string | null;
  readonly migration_id: string;
  readonly rebind_status: 'pending' | 'accepted';
  readonly rebind_receipt: MigrationRebindReceipt | null;
  readonly source_ticket: {
    readonly pointer: string;
    readonly ticket_id: string;
    readonly thread_id: string;
    readonly generation: number;
    readonly contour_keys: readonly string[];
    readonly exclusive_resources: readonly string[];
  };
}

export interface HostStateSnapshot {
  readonly work: WorkState | null;
  readonly ledger: CoordinationLedger | null;
  readonly workVersion: StateVersion | null;
  readonly ledgerVersion: StateVersion | null;
  readonly maintenanceGeneration: number;
  readonly runtimeCodeContinuations?: readonly QualifiedRuntimeCodeContinuationReceipt[];
  readonly initialSourceBindingCheckpoints?: readonly InitialSourceBindingCheckpoint[];
}

export interface InitialSourceBindingCheckpoint {
  readonly schema: 'InitialSourceBindingCheckpoint/v1';
  readonly continuation_id: string;
  readonly request_digest: string;
  readonly work_version: StateVersion;
  readonly boundary_binding_digest: string;
}

export interface MigrationRebindReceipt {
  readonly schema: 'MigrationRebind/v1';
  readonly rebind_id: string;
  readonly identity: WorkIdentity;
  readonly principal: string;
  readonly decision_pointer: string;
  readonly source_sha256: string;
  readonly migration_id: string;
  readonly issued_run_id: string;
  readonly source_work_digest: string;
}

export interface SessionProducerHandle {
  readonly operation: OperationReservation;
}

export type SessionProducerInput = SessionEngineBinding & {
  readonly projectIds: readonly string[];
  readonly phase: 'initialize' | 'start' | 'resume';
  readonly expectedWork: StateVersion | null;
  readonly expectedLedger: StateVersion | null;
  readonly expectedJournal: StateVersion | null;
  readonly maintenanceGeneration: number;
  readonly resumeIntent?: { readonly stepId: string; readonly observations: readonly SessionBridgeObservation[] };
  readonly sourceScope?: ScopedSourceSnapshot | null;
};

export interface StateVersion {
  readonly revision: number;
  readonly digest: string;
}

export interface TaskSourceWriterReport {
  readonly attempt: number;
  readonly expectedJournal: StateVersion;
  readonly observation: SessionBridgeObservation;
}

export interface TaskSourceWriterReportSnapshot {
  readonly binding: TaskSourceBinding;
  readonly source: ScopedSourceSnapshot;
}

export interface WorkArtifactReference extends ContractReference {
  readonly artifact_id: string;
  readonly stage_id: string;
  readonly source_revision: string;
  readonly scope_id: string;
  readonly ac_ids: readonly string[];
}

export interface WorkCheckpointMigrationLineage {
  readonly schema: 'WorkMigrationLineage/v1';
  readonly source_schema: 'WorkCheckpoint/v2';
  readonly source_sha256: string;
  readonly source_work_id: string;
  readonly source_revision: string;
  readonly original_run_id: string | null;
  readonly continuation_run_id: string | null;
  readonly migration_id: string;
  readonly rebind_status: 'pending' | 'accepted';
  readonly rebind_receipt: MigrationRebindReceipt | null;
}

export interface WorkIdentity {
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly integrations_digest: string;
  readonly work_id: string;
}

export type WorkMigrationLineage = WorkCheckpointMigrationLineage | CoordinationTicketMigrationLineage;

export interface WorkState {
  readonly schema: 'WorkState/v1';
  readonly workspace_id: string;
  readonly revision: number;
  readonly binding: WorkExecutionContext['binding'];
  readonly contracts: {
    readonly scope: ContractReference;
    readonly acceptance: ContractReference;
    readonly decisions: readonly ContractReference[];
  };
  readonly lease: { readonly ticket_id: string; readonly thread_id: string; readonly generation: number } | null;
  readonly execution: {
    readonly run_id: string | null;
    readonly input_digest: string;
    readonly phase: string;
    readonly status: 'active' | 'suspended' | 'failed' | 'complete';
    readonly assignment_attempts: readonly AssignmentAttempt[];
  };
  readonly migration?: WorkMigrationLineage;
  readonly request_transition?: {
    readonly schema: 'WorkRequestTransition/v1';
    readonly request_pointer: string;
    readonly native_session_handle: string;
    readonly predecessor_work_ids: readonly string[];
    readonly successor_work_id: string | null;
  } | null;
  readonly lifecycle: LifecycleState;
  readonly artifacts: readonly WorkArtifactReference[];
}

export interface WorkflowAttemptApprovalRequest {
  readonly schema: 'WorkflowAttemptApprovalRequest/v1';
  readonly store_id: string;
  readonly action: WorkflowApprovalAction;
  readonly identity: WorkIdentity;
  readonly config_digest: string;
  readonly workflow_id: string;
  readonly stage_id: string;
  readonly assignment_id: string;
  readonly assignment_index: number;
  readonly request_digest: string;
  readonly attempt_id: string;
  readonly lease: NonNullable<WorkState['lease']>;
  readonly operation_hash: string;
}

export interface WorkflowAttemptReconciliationAuthorization {
  readonly schema: 'WorkflowAttemptReconciliationAuthorization/v1';
  readonly principal: string;
  readonly work_binding_digest: string;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly attempt_id: string;
  readonly request_digest: string;
  readonly outcome: 'completed' | 'no_effect';
  readonly result_digest: string | null;
  readonly provider_evidence: ContractReference;
  readonly decision: ContractReference | null;
  readonly retry_lease: WorkState['lease'];
}

/** Exact HostState compare-and-swap references observed before a task-source operation. */
export interface TaskSourceExpectedHost {
  readonly work: StateVersion;
  readonly ledger: StateVersion;
  readonly journal: { readonly attempt: number; readonly version: StateVersion };
  readonly maintenance_generation: number;
}

/** Project identity is bound to the current configuration and ProjectContext digests. */
export interface TaskSourceContextBinding {
  readonly config_digest: string;
  readonly project_context_digest: string;
}

/** A source checkout observation bound to its canonical host and admitted work identity. */
export interface TaskSourceBinding {
  readonly schema: 'TaskSourceBinding/v1';
  readonly operation: TaskSourceBindingRequest['operation'];
  readonly operation_id: string;
  readonly request_id: string;
  readonly branch_ref?: string;
  readonly expected_host: TaskSourceExpectedHost;
  readonly work_id: string;
  readonly attempt: number;
  readonly thread_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly canonical_host_root: string;
  readonly source_root: string;
  readonly config_digest: string;
  readonly project_context_digest: string;
  readonly source_scope: TaskSourceScope;
  readonly branch: string | null;
  readonly canonical_host_common_dir: string;
  readonly common_dir: string;
  readonly head: string;
  readonly cwd: string;
}

export interface TaskSourceScope {
  readonly schema: 'ScopedSourceSnapshot/v1';
  readonly entries: readonly {
    readonly path: string;
    readonly exists: boolean;
    readonly bytes: number | null;
    readonly sha256: string | null;
  }[];
  readonly digest: string;
}

/** Creating this typed request is the explicit opt-in; no request means no separate source tree. */
export interface TaskSourceBindingRequest extends TaskSourceContextBinding {
  readonly schema: 'TaskSourceBindingRequest/v1';
  readonly operation: 'inspect' | 'propose-create' | 'propose-adopt';
  readonly operation_id: string;
  readonly request_id: string;
  readonly branch_ref?: string;
  readonly expected_host: TaskSourceExpectedHost;
  readonly canonical_host_root: string;
  readonly source_root?: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly thread_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
}

export interface QualifiedRuntimeCodeContinuationRequest {
  readonly schema: 'QualifiedRuntimeCodeContinuationRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly nativeSessionHandle: string;
  readonly leaseGeneration: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly originalSourceScopeDigest: string;
  readonly journalSourceScopeDigest: string;
  readonly oldRuntimeCodeDigest: string;
  readonly currentRuntimeCodeDigest: string;
  readonly oldRuntimeCodePaths: readonly string[];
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
}

export interface QualifiedRuntimeCodeEndpoints {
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

export interface QualifiedRuntimeCodeContinuationReceipt {
  readonly schema: 'QualifiedRuntimeCodeContinuationReceipt/v1';
  readonly request: QualifiedRuntimeCodeContinuationRequest;
  readonly request_digest: string;
  readonly endpoint_proof: QualifiedRuntimeCodeEndpoints;
  readonly protected_work_digest: string;
  readonly prior_work?: WorkState;
  readonly work_version: StateVersion;
  readonly status: 'adopted';
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
}

export interface RuntimeCodeRebindRequest {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly nativeSessionHandle: string;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration?: number;
  readonly oldRuntimeCodeDigest: string;
  readonly newRuntimeCodeDigest: string;
  readonly forwardOperationId: string;
  readonly parentManifestDigest: string;
  readonly successorManifestDigest: string;
  readonly ownerNoCallPointer?: string;
  readonly focusedFailureCorrection?: { readonly ownerCorrectionPointer: string };
  readonly synthesisCorrection?: {
    readonly correctionId: string;
    readonly correctionDigest: string;
    readonly ownerCorrectionPointer: string;
  };
}

export interface WorkSessionJournalSnapshot {
  readonly attempt: number;
  readonly version: StateVersion;
  readonly state: MastraSessionLedgerState;
}

export interface HostWorkSessionSnapshot {
  readonly host: HostStateSnapshot;
  readonly journal: WorkSessionJournalSnapshot | null;
}

/** Cooperative operator evidence; it records observations but does not authenticate a native tool call. */

export interface InterruptedSourceRetirementEvidence {
  readonly schema: 'InterruptedSourceRetirementEvidence/v1';
  readonly source_thread_id: string;
  readonly source_thread_status: 'interrupted';
  readonly read_thread_ref: string;
  readonly list_agents_ref: string;
  readonly active_source_writer_ids: readonly string[];
}

export interface InterruptedSourceRetirementRequest {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly authorization: WorkflowAttemptApprovalAuthorization;
  readonly operatorHandle: string;
  readonly decisionPointer: string;
  readonly evidence: InterruptedSourceRetirementEvidence;
}

export interface InterruptedSourceRetirementResult {
  readonly snapshot: HostStateSnapshot;
  readonly attempt_receipt: WorkflowAttemptReceipt;
  readonly operation_id: string;
  readonly request_digest: string;
}

export interface MigrationRebindVerifier {
  readonly principal: string;
  readonly verify: (
    request: MigrationRebindRequest,
    state: HostStateSnapshot,
  ) => MigrationRebindAuthorization | null | Promise<MigrationRebindAuthorization | null>;
}
