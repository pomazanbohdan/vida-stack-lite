export {
  PATH_PROFILE_KEYS,
  candidateIsolationGap,
  detectNativeNoFollowCapability,
  loadRuntimeConfig,
  nativeNoFollowAvailable,
  requireNativeNoFollowCapability,
  resolveAgentRoleProfile,
  resolveConfigPath,
  resolveProviderWorkItemKind,
  runtimeConfigDigest,
  selectWorkflow,
  validateCandidateIsolation,
  validateRuntimeConfig,
  validateWorkflowConfiguration,
  type AgentRoleProfile,
  type AgentRuntimeConfig,
  type FlowIntent,
  type InstructionRegistry,
  type ResearchDecisionActivationClass,
  type ResearchDecisionConfig,
  type ResearchDecisionInstruction,
  type ResearchDecisionInstructionStatus,
  type ResearchDecisionPrivacy,
  type WorkItemKind,
  type WorkItemSelection,
  type WorkflowDefinition,
  type WorkflowStage,
} from './config/runtime-config.js';

export { RuntimeConfigError } from './config/runtime-config-error-boundary.js';

export {
  loadProjectContext,
  loadProjectSetContext,
  normalizeProjectIds,
  projectBindingFor,
  projectMayScopeRepositoryPath,
  resolvePathProfile,
  resolveProjectPathMembership,
  resolveProjectForRepositoryPath,
  resolveSelectedProjectForRepositoryPath,
  validateProjectContext,
  validateResolvedPathProfile,
  type ProjectContext,
  type ProjectContextProjectBinding,
  type ProjectPathMembership,
  type ProjectPathResolution,
  type ProjectPathResolutionEntry,
  type ProjectPathResolutionOptions,
  type ProjectSetContextOptions,
  type ResolvedPathProfile,
} from './config/project-context.js';

export { bindRuntimeInitialization, RuntimeInitializationBindingError } from './runtime-initialization.js';

export { bindProjectInitialization } from './config/project-initialization-binding.js';

export { canonicalRepositoryRoot, deriveWorkspaceId, WorkspaceIdentityError } from './workspace-identity.js';

export {
  compileConfiguredEdictumWorkflow,
  createConfiguredEdictumWorkflow,
  createFileWorkflowHostCapabilityWithProof as createFileWorkflowHostCapability,
  computeEdictumWorkflowApprovalEvidenceDigest,
  type EdictumWorkflowApprovalReceipt,
  type EdictumWorkflowApprovalReceiptInput,
  type ConfiguredEdictumWorkflow,
  type WorkflowHostAuthenticationProof,
  type WorkflowHostCapability,
} from './governance/edictum-boundary.js';

export {
  consumeRuntimeEnvelope,
  validateRuntimeEnvelope,
  localToolEnvelope,
  type RuntimeEnvelopeRevisionBinding,
} from './contracts/envelopes.js';

export {
  assertCanonicalJsonValue,
  canonicalJson,
  canonicalJsonDigest,
  buildGovernedWriteRequest,
  computeWriteOperationHash,
  validateAuthorizationRequest,
  validateGovernedWriteIntent,
  validateGovernedWriteRequest,
  type TrustedProjectIdentity,
} from './contracts/public-ingress.js';

export {
  LifecycleStateError,
  transitionLifecycleState,
  validateLifecycleAggregate,
  validateLifecycleProgress,
  type LifecycleArtifactDecision,
  type LifecycleArtifactDisposition,
  type LifecycleArtifactKind,
  type LifecycleArtifactReference,
  type LifecyclePhase,
  type LifecycleState,
  type LifecycleWorkState,
} from './lifecycle/lifecycle-state.js';

export {
  buildRuntimeAssuranceContext,
  compactRuntimeAssuranceContext,
  validateRuntimeAssuranceContext,
  statusDelta,
  validateStatusDelta,
  type RuntimeAssuranceContext,
  type RuntimeAssuranceContextInput,
  type RuntimeStatusDelta,
} from './lifecycle/runtime-facade.js';

export {
  buildDevelopmentTaskPacket,
  buildDeliveryReceipt,
  buildFailureArtifact,
  buildImplementationResult,
  buildTesterInstruction,
  compileDevelopmentWorkflow,
  createDeliveryEvidenceAuthority,
  prepareDeliveryInstruction,
  retryDevelopmentTaskPacket,
  validateDeliveryReceipt,
  validateImplementationResult,
  sanitizeDiagnostic,
  validateDevelopmentStagePacket,
  type CompiledDevelopmentWorkflow,
  type DeliveryInstruction,
  type DeliveryInstructionInput,
  type DeliveryReceipt,
  type DeliveryReceiptInput,
  type DeliveryReceiptStatus,
  type DevelopmentTaskPacket,
  type DevelopmentTaskPacketInput,
  type FailureArtifact,
  type FailureArtifactInput,
  type ImplementationResult,
  type ImplementationResultInput,
  type SanitizedDiagnostic,
  type TesterInstruction,
  type TestReceipt,
  type TestReceiptInput,
  type ValidationReceipt,
  type ValidationReceiptInput,
} from './orchestration/mastra-boundary.js';

// Engine seam: identical public names, loaded from the @mastra-owning module.
export {
  createConfiguredMastra,
  type ConfiguredMastraRequest,
  type ConfiguredMastraResult,
  type MastraSmokeResult,
} from './orchestration/mastra-engine.js';

export {
  prepareSessionWorkflowHandoff,
  prepareSessionWorkflowHandoffFromConfig,
  advanceSessionWorkflowHandoff,
  advanceSessionWorkflowHandoffFromConfig,
  validateSessionAgentOutcome,
  validateSessionWorkflowHandoffFromConfig,
  type SessionAgentAction,
  type SessionAgentOutcome,
  type SessionHandoffContext,
  type SessionWorkflowHandoff,
} from './orchestration/session-handoff.js';

export {
  PersistentSessionHandoffStore,
  openConfiguredSessionHandoffStore,
  sessionHandoffDatabasePath,
  type PersistentSessionHandoffState,
  type PersistentSessionSnapshot,
} from './orchestration/persistent-session-handoff.js';

export {
  createRuntimeKernelHostWithProof as createRuntimeKernelHost,
  createRuntimeKernel,
  type RuntimeKernel,
  type RuntimeKernelHost,
  type RuntimeKernelHostAuthenticationProof,
} from './runtime-kernel.js';

export {
  produceDocumentationClearCheckpoint,
  validateDocumentationClearCheckpoint,
  executeDocumentationClearOperation,
  executeDocumentationClearFromWork,
  verifyDocumentationClearReference,
  type DocumentationClearCheckpoint,
  type DocumentationClearInput,
} from './documentation/clear.js';

export {
  finalAssurancePreparationSchema,
  finalAssurancePacketSchema,
  finalAssuranceReviewSchema,
  finalAssuranceReverseSchema,
  finalAssuranceStateSchema,
  correctiveExecutionPlanSchema,
  correctiveExecutionSchema,
  correctiveAssignmentAuthorizationSchema,
  type FinalAssurancePacket,
  type FinalAssuranceState,
  type FinalAssuranceReport,
  type FinalAssuranceSnapshot,
  type CorrectiveExecution,
} from './orchestration/final-assurance.js';
