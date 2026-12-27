export {
  createTrustedHostComposition,
  type TrustedHostComposition,
  type TrustedHostLauncherCapability,
  type TrustedHostOperation,
} from './runtime-kernel.js';

export { openExistingWorkspaceDatabase } from './config/workspace-database.js';

export {
  HostStateStore,
  firstProfileRolloverGrantDigest,
  openHostStateDatabase,
  inspectHostWorkspaceDatabase,
  withHostStateExclusiveTransaction,
  runConsumerMigrationState,
  HostStateError,
  type ContractReference,
  type WorkArtifactReference,
  type WorkState,
  type CoordinationTicket,
  type CoordinationLedger,
  type WorkIdentity,
  type StateVersion,
  type HostStateSnapshot,
  type AssignmentAttempt,
  type WorkflowAttemptRequest,
  type WorkflowAttemptReceipt,
  type WorkflowAttemptReconciliationRequest,
  type WorkflowAttemptReconciliationAuthorization,
  type WorkflowAttemptReconciliationVerifier,
  type MigrationRebindRequest,
  type MigrationRebindReceipt,
  type MigrationRebindVerifier,
  type WorkMigrationLineage,
} from './host-state.js';

export {
  suspendCompletedSourceWorkflowWork,
  type CompletedSourceWorkflowSuspensionInput,
} from './orchestration/suspend-local-work.js';
