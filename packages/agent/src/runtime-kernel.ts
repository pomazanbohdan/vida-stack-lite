import path from 'node:path';
import {
  parseWorkflowSessionReservationData,
  workflowWorkItemSchema,
  workExecutionContextSchema,
  workflowAttemptReceiptSchema,
  type WorkExecutionContext,
} from './orchestration/workflow-session-reservation-contract.js';

export type { WorkExecutionContext } from './orchestration/workflow-session-reservation-contract.js';

import z from 'zod';
import { workflowApprovalConsumptionRecordSchema } from './governance/workflow-approval-consumption-contract.js';
import type {
  MigrationRebindRequest,
  WorkflowAttemptApprovalAuthorization,
  WorkflowAttemptReceipt,
} from './orchestration/mastra-session-ledger.js';
import type {
  AssignmentAttempt,
  HostStateSnapshot,
  InterruptedSourceRetirementRequest,
  InterruptedSourceRetirementResult,
  MigrationRebindVerifier,
  WorkIdentity,
} from './host-state-types.js';
import type { HostStateStore } from './host-state.js';
import {
  createFileOperationReservationStore,
  createHostOperationReservationStore,
  requireHostGovernanceCapability,
  createCompositionRootControlKernel,
  createFileWorkflowHostCapabilityWithProof,
  createConfiguredEdictumWorkflow,
  createGovernanceGuard,
  createWorkflowHostAuthenticationProofForCompositionRoot as issueWorkflowHostProof,
  evaluateGovernance,
  loadConfiguredEdictumGovernancePolicy,
  runGovernedWrite,
  type ConfiguredEdictumWorkflow,
  type GovernanceBindings,
  type GovernedWriteCommitContext,
  type WorkflowHostCapability,
  type HostGovernanceCapability,
  type WorkflowApprovalConsumptionRecord,
} from './governance/edictum-boundary.js';
import { createConfiguredProjectAuthorizer, type ProjectAuthorizer } from './authorization/cedar-boundary.js';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  resolveProviderWorkItemKind,
  selectWorkflow,
  type AgentRuntimeConfig,
  type WorkflowStage,
} from './config/runtime-config.js';
import { loadProjectSetContext, requireAbsoluteRepositoryRoot, type ProjectContext } from './config/project-context.js';
import {
  canonicalJsonDigest,
  assertCanonicalJsonValue,
  freezeJsonValue,
  type ApprovalEvidence,
  type AuthorizationReceipt,
  type GovernedWriteIntent,
  type GovernedWriteRequest,
  type TrustedProjectIdentity,
  type VerifiedApprovalEvidence,
} from './contracts/public-ingress.js';
import { safeWorkflowOwnedPath, type RuntimeEnvelopeRevisionBinding } from './contracts/envelopes.js';
import { structuredJsonValue, type CanonicalJsonValue } from './contracts/canonical-json-core.js';

export { safeWorkflowOwnedPath } from './contracts/envelopes.js';

import type { EvaluationResult } from './governance/operation-policy.js';
import {
  defaultRuntimeClock,
  defaultRuntimeTimingSink,
  invokeTimed,
  type RuntimeClock,
  type RuntimeTimingOperation,
  type RuntimeTimingOptions,
  type RuntimeTimingSink,
} from './runtime-timing.js';
import { isFunctionValue, isObjectValue, isStringValue } from './contracts/predicate-primitives.js';
import { requireCondition, SHA256_HEX } from './contracts/check-primitives.js';

const hostBrand: unique symbol = Symbol('candidate-runtime-kernel-host');
const trustedHosts = new WeakSet<object>();
const hostBindings = new WeakMap<object, RuntimeKernelHostBindings>();
const hostAuthenticationProofBrand: unique symbol = Symbol('candidate-runtime-kernel-host-authentication-proof');
const trustedHostAuthenticationProofs = new WeakSet<object>();
const hostAuthenticationProofBindings = new WeakMap<object, RuntimeKernelHostBindings>();
const trustedHostLauncherBrand: unique symbol = Symbol('candidate-runtime-kernel-launcher-capability');
const trustedHostLauncherCapabilities = new WeakSet<object>();
const trustedHostLauncherBindings = new WeakMap<object, TrustedHostCompositionInput>();
const composingTrustedHostLauncherCapabilities = new WeakSet<object>();
const workflowExecutionBrand: unique symbol = Symbol('host-workflow-execution');
const workflowExecutors = new WeakMap<object, (request: WorkflowAssignmentRequest) => Promise<CanonicalJsonValue>>();

const workflowSessionRetirers = new WeakMap<
  object,
  (request: InterruptedSourceRetirementRequest) => Promise<InterruptedSourceRetirementResult>
>();

export interface WorkflowSessionReservation {
  readonly schema: 'WorkflowSessionReservation/v1';
  readonly request: WorkflowAssignmentRequest;
  readonly invocation: TrustedWorkflowAssignment;
  readonly receipt: WorkflowAttemptReceipt;
  readonly requestDigest: string;
  readonly approvalAction: WorkflowApprovalAction | null;
  readonly authorization: WorkflowAttemptApprovalAuthorization | null;
}

const workflowSessionReservers = new WeakMap<
  object,
  (request: WorkflowAssignmentRequest) => Promise<WorkflowSessionReservation>
>();

const workflowSessionCompleters = new WeakMap<
  object,
  (reservation: WorkflowSessionReservation, observed: unknown) => Promise<void>
>();

const workflowPreparers = new WeakMap<
  object,
  (request: WorkflowPreparationRequest) => Promise<PreparedWorkflowExecution>
>();

export interface WorkExecutionContextRequest {
  readonly authentication: Readonly<TrustedHostAuthentication>;
  readonly project: ProjectContext;
  readonly teamId: string;
  readonly workflowId: string;
  readonly workItem: z.infer<typeof workflowWorkItemSchema>;
  readonly stageId: string | null;
  readonly assignmentIndex: number | null;
}

function workContextAuthorityDigest(context: WorkExecutionContext): string {
  const lease = context.permit.lease;

  return canonicalJsonDigest({
    binding: context.binding,
    lease: {
      thread_id: lease.thread_id,
      ticket_id: lease.ticket_id,
      generation: lease.generation,
      active_resources: [...lease.active_resources].sort(),
    },
  });
}

export interface WorkflowExecutionCapability {
  readonly [workflowExecutionBrand]: true;
}

export interface WorkflowAssignmentRequest {
  readonly repositoryRoot: string;
  readonly configDigest: string;
  readonly teamId: string;
  readonly workflowId: string;
  readonly stageId: string;
  readonly assignmentIndex: number;
  readonly workItemId: string;
  readonly workItemDigest: string;
  readonly workContextDigest: string;
  readonly input: unknown;
}

export interface WorkflowPreparationRequest {
  readonly repositoryRoot: string;
  readonly configDigest: string;
  readonly teamId: string;
  readonly workItemId: string;
}

/** `internal/Migration` is a reconciler-only carrier, never external ingress. */
function assertOrdinaryWorkItemIngress(workItem: z.infer<typeof workflowWorkItemSchema>): void {
  requireCondition(
    !(workItem.provider === 'internal' && workItem.provider_type === 'Migration'),
    'internal/Migration work items are reconciler-only and cannot enter the ordinary runtime',
  );
}

export interface PreparedWorkflowExecution {
  readonly workItem: z.infer<typeof workflowWorkItemSchema>;
  readonly workItemDigest: string;
  readonly workflowId: string;
  readonly workContextDigest: string;
}

export async function prepareWorkflowExecution(
  capability: WorkflowExecutionCapability,
  request: WorkflowPreparationRequest,
): Promise<PreparedWorkflowExecution> {
  const prepare = capability !== null && isObjectValue(capability) ? workflowPreparers.get(capability) : undefined;
  requireCondition(prepare !== undefined, 'workflow execution requires an opaque host capability');
  assertCanonicalJsonValue(request, '$');

  const keys: readonly (keyof WorkflowPreparationRequest)[] = [
    'repositoryRoot',
    'configDigest',
    'teamId',
    'workItemId',
  ];

  requireCondition(
    Object.keys(request).length === keys.length && keys.every((key) => Object.hasOwn(request, key)),
    'workflow preparation request fields are invalid',
  );

  for (const key of keys) requireTrustedHostText(request[key], 'workflow ' + key);

  return prepare(freezeJsonValue(structuredClone(request)));
}

export interface TrustedWorkflowAssignment {
  readonly operation: AgentRuntimeConfig['operations']['registry'][number];
  readonly authentication: Readonly<TrustedHostAuthentication>;
  readonly configDigest: string;
  readonly project: ProjectContext;
  readonly teamId: string;
  readonly workflowId: string;
  readonly stage: WorkflowStage;
  readonly assignment: WorkflowStage['assignments'][number];
  readonly assignmentIndex: number;
  readonly attempt?: AssignmentAttempt;
  readonly profile: AgentRuntimeConfig['agents']['profiles'][string];
  readonly roleInstruction: AgentRuntimeConfig['agents']['role_instructions'][string];
  readonly roleInstructionDigest: string;
  readonly riskFlags: readonly string[];
  readonly workItem: z.infer<typeof workflowWorkItemSchema>;
  readonly workContext: WorkExecutionContext;
  readonly input: unknown;
}

export type WorkflowApprovalAction = 'source.write' | 'delivery.execute';

export async function dispatchWorkflowAssignment(
  capability: WorkflowExecutionCapability,
  request: WorkflowAssignmentRequest,
): Promise<CanonicalJsonValue> {
  const executor = capability !== null && isObjectValue(capability) ? workflowExecutors.get(capability) : undefined;

  requireCondition(executor !== undefined, 'workflow execution requires an opaque host capability');
  assertCanonicalJsonValue(request, '$');
  const snapshot = freezeJsonValue(structuredClone(request));

  return executor(snapshot);
}

/** Reserve one native session action without asserting that its effect has happened. */
export async function reserveWorkflowAssignmentForSession(
  capability: WorkflowExecutionCapability,
  request: WorkflowAssignmentRequest,
): Promise<WorkflowSessionReservation> {
  const reserve =
    capability !== null && isObjectValue(capability) ? workflowSessionReservers.get(capability) : undefined;

  requireCondition(reserve !== undefined, 'workflow session reservation requires an opaque host capability');
  assertCanonicalJsonValue(request, '$');

  return reserve(freezeJsonValue(structuredClone(request)));
}

/** Commit only a matching observed native action through its durable HostState receipt. */
export async function completeWorkflowAssignmentForSession(
  capability: WorkflowExecutionCapability,
  reservation: WorkflowSessionReservation,
  observed: unknown,
): Promise<void> {
  const complete =
    capability !== null && isObjectValue(capability) ? workflowSessionCompleters.get(capability) : undefined;

  requireCondition(complete !== undefined, 'workflow session completion requires an opaque host capability');
  assertCanonicalJsonValue(reservation, '$');
  assertCanonicalJsonValue(observed, '$');
  await complete(freezeJsonValue(reservation), freezeJsonValue(observed));
}

/** Retire only the matching interrupted Source owner through the opaque host execution capability. */
export async function retireInterruptedSourceOwnerForSession(
  capability: WorkflowExecutionCapability,
  request: InterruptedSourceRetirementRequest,
): Promise<InterruptedSourceRetirementResult> {
  const retire = capability !== null && isObjectValue(capability) ? workflowSessionRetirers.get(capability) : undefined;

  requireCondition(retire !== undefined, 'interrupted Source retirement requires an opaque host capability');
  assertCanonicalJsonValue(request, '$');

  return retire(freezeJsonValue(structuredClone(request)));
}

export interface RuntimeKernelHost {
  readonly [hostBrand]: true;
}

export interface RuntimeKernelHostAuthenticationProof {
  readonly [hostAuthenticationProofBrand]: true;
}

export interface RuntimeKernelHostBindings {
  readonly governanceCapability?: HostGovernanceCapability;
  readonly repositoryRoot: string;
  readonly repositoryId: string;
  readonly projectIds: readonly string[];
  readonly integrationsDigest: string;
  readonly tenantId?: string;
  readonly projectId?: string;
  readonly resolveIdentity: (
    intent: GovernedWriteIntent,
    projectContext: ProjectContext,
  ) => TrustedProjectIdentity | null | Promise<TrustedProjectIdentity | null>;
  readonly verifyApproval: (
    approval: ApprovalEvidence,
    operationHash: string,
    authorization: AuthorizationReceipt,
  ) => VerifiedApprovalEvidence | null | Promise<VerifiedApprovalEvidence | null>;
  readonly runtimeRevision: () => RuntimeEnvelopeRevisionBinding | Promise<RuntimeEnvelopeRevisionBinding>;
  readonly casWriter: (request: GovernedWriteRequest, context: GovernedWriteCommitContext) => unknown;
  readonly clock?: RuntimeClock;
  readonly timingSink?: RuntimeTimingSink;
}

export interface RuntimeKernel {
  readonly schema: 'RuntimeKernel/v1';
  readonly repositoryRoot: string;
  readonly readConfig: () => Promise<AgentRuntimeConfig>;
  readonly readProjectContext: () => Promise<ProjectContext>;
  readonly evaluateGovernance: (tool: 'runtime.read' | 'runtime.write', args: unknown) => Promise<EvaluationResult>;
  readonly runGovernedWrite: (input: unknown) => Promise<CanonicalJsonValue>;
}
/** Preserve the failed operation and its owned recovery transition. */

async function withWorkflowFailureCleanup<T>(
  validate: () => Promise<T>,
  cleanup: () => Promise<void>,
  message: string,
): Promise<T> {
  try {
    return await validate();
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], message, { cause: cleanupError });
    }

    throw error;
  }
}

function text(value: unknown, label: string): asserts value is string {
  requireCondition(isStringValue(value) && value.trim().length > 0, label + ' is required');
}

export function assertRuntimeConfigUnchanged(config: AgentRuntimeConfig, initialDigest: string): void {
  requireCondition(runtimeConfigDigest(config) === initialDigest, 'runtime configuration changed after composition');
}

export function readStableRuntimeConfig(repositoryRoot: string, initialDigest: string): AgentRuntimeConfig {
  const config = loadRuntimeConfig(repositoryRoot);
  assertRuntimeConfigUnchanged(config, initialDigest);

  return config;
}
/** @internal Test-only adapter; deliberately not re-exported by src/index.ts. */

export function compareRuntimeKernelRepositoryRoots(left: string, right: string): boolean {
  const normalizedLeft = requireAbsoluteRepositoryRoot(left);
  const normalizedRight = requireAbsoluteRepositoryRoot(right);

  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function timedFacadeCall<T>(
  operation: RuntimeTimingOperation,
  action: () => T | Promise<T>,
  timing: RuntimeTimingOptions,
): Promise<T> {
  return invokeTimed(operation, action, timing);
}

function requireConfiguredKernelOperation(
  config: AgentRuntimeConfig,
  id: RuntimeTimingOperation | 'selectWorkflow',
  tool: 'runtime.read' | 'runtime.write',
  governanceStage: string,
  evidenceClass: 'Code' | 'Decision' | 'Runtime',
): void {
  const operation = config.operations.registry.find((entry) => entry.id === id);
  requireCondition(
    [
      operation?.tool === tool,
      operation?.governance_stage === governanceStage,
      operation?.evidence_class === evidenceClass,
      operation?.profile === config.orchestration.mastra.default_profile,
    ].every(Boolean),
    'configured kernel operation is unavailable: ' + id,
  );
}

function validateHostBindings(bindings: RuntimeKernelHostBindings): string {
  requireCondition(bindings !== null && isObjectValue(bindings), 'runtime kernel host bindings are required');
  text(bindings.repositoryRoot, 'runtime kernel host repository root');
  const repositoryRoot = requireAbsoluteRepositoryRoot(bindings.repositoryRoot);
  text(bindings.repositoryId, 'runtime kernel host repository id');
  requireCondition(
    Array.isArray(bindings.projectIds) && bindings.projectIds.length > 0,
    'runtime kernel host project ids are required',
  );
  requireCondition(
    bindings.projectIds.every(
      (id, index) => isStringValue(id) && (index === 0 || bindings.projectIds[index - 1]! < id),
    ),
    'runtime kernel host project ids must be sorted',
  );
  text(bindings.integrationsDigest, 'runtime kernel host integrations digest');
  requireCondition(isFunctionValue(bindings.resolveIdentity), 'runtime kernel host identity resolver is required');
  requireCondition(isFunctionValue(bindings.verifyApproval), 'runtime kernel host approval verifier is required');
  requireCondition(isFunctionValue(bindings.runtimeRevision), 'runtime kernel host revision provider is required');
  requireCondition(isFunctionValue(bindings.casWriter), 'runtime kernel host CAS writer is required');

  return repositoryRoot;
}

function requireTestOnlyIssuer(): void {
  requireCondition(
    process.env.NODE_ENV !== 'production' &&
      (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true' || process.env.BUN_TEST === '1'),
    'test-only trusted host issuer is unavailable outside a test process',
  );
}

function issueHost(bindings: RuntimeKernelHostBindings): RuntimeKernelHost {
  const repositoryRoot = validateHostBindings(bindings);
  const host = Object.freeze<RuntimeKernelHost>({ [hostBrand]: true });
  trustedHosts.add(host);
  hostBindings.set(host, Object.freeze({ ...bindings, repositoryRoot }));

  return host;
}

/** Internal composition-root proof issuer; deliberately not re-exported by src/index.ts. */
function issueRuntimeKernelHostProof(bindings: RuntimeKernelHostBindings): RuntimeKernelHostAuthenticationProof {
  const repositoryRoot = validateHostBindings(bindings);

  const proof = Object.freeze<RuntimeKernelHostAuthenticationProof>({
    [hostAuthenticationProofBrand]: true,
  });

  trustedHostAuthenticationProofs.add(proof);
  hostAuthenticationProofBindings.set(proof, Object.freeze({ ...bindings, repositoryRoot }));

  return proof;
}

export function createRuntimeKernelHostProofForCompositionRoot(
  bindings: RuntimeKernelHostBindings,
): RuntimeKernelHostAuthenticationProof {
  requireTestOnlyIssuer();

  return issueRuntimeKernelHostProof(bindings);
}

function hostBindingsFromAuthenticationProof(proof: RuntimeKernelHostAuthenticationProof): RuntimeKernelHostBindings {
  requireCondition(
    isObjectValue(proof) && proof !== null && trustedHostAuthenticationProofs.has(proof),
    'runtime kernel host authentication proof is required',
  );
  const bindings = hostAuthenticationProofBindings.get(proof);
  requireCondition(bindings !== undefined, 'runtime kernel host authentication proof is invalid');

  return bindings;
}

function stageRuntimeKernelHostFromProof(proof: RuntimeKernelHostAuthenticationProof): {
  readonly proof: RuntimeKernelHostAuthenticationProof;
  readonly host: RuntimeKernelHost;
} {
  const bindings = hostBindingsFromAuthenticationProof(proof);

  return Object.freeze({ proof, host: issueHost(bindings) });
}

function consumeStagedRuntimeKernelHostProof(proof: RuntimeKernelHostAuthenticationProof): void {
  trustedHostAuthenticationProofs.delete(proof);
  hostAuthenticationProofBindings.delete(proof);
}

function discardStagedRuntimeKernelHost(proof: RuntimeKernelHostAuthenticationProof, host: RuntimeKernelHost): void {
  consumeStagedRuntimeKernelHostProof(proof);
  trustedHosts.delete(host);
  hostBindings.delete(host);
}

/** Published composition-root adapter; raw caller-supplied bindings are not accepted here. */
export function createRuntimeKernelHostWithProof(proof: RuntimeKernelHostAuthenticationProof): RuntimeKernelHost {
  const staged = stageRuntimeKernelHostFromProof(proof);
  consumeStagedRuntimeKernelHostProof(staged.proof);

  return staged.host;
}

/** Internal raw issuer for source-level composition and boundary tests; not a package-root export. */
export function createRuntimeKernelHost(bindings: RuntimeKernelHostBindings): RuntimeKernelHost {
  requireTestOnlyIssuer();

  return issueHost(bindings);
}

export function isRuntimeKernelHost(value: unknown): value is RuntimeKernelHost {
  return isObjectValue(value) && value !== null && trustedHosts.has(value);
}

function governanceProjectContext(
  current: () => Promise<AgentRuntimeConfig>,
  root: string,
  bindings: RuntimeKernelHostBindings,
): () => Promise<ProjectContext> {
  return async () => loadProjectSetContext(root, await current(), bindings.repositoryId, bindings.projectIds);
}

function identityResolver(
  bindings: RuntimeKernelHostBindings,
  project: () => Promise<ProjectContext>,
): GovernanceBindings['resolveIdentity'] {
  return async (intent) => {
    const context = await project();

    if (
      context.repository_id !== intent.authorization.tenant ||
      !context.project_ids.includes(intent.authorization.project)
    )
      return null;

    return bindings.resolveIdentity(intent, context);
  };
}

async function createGovernanceBindings(
  root: string,
  initial: AgentRuntimeConfig,
  initialDigest: string,
  bindings: RuntimeKernelHostBindings,
  project: () => Promise<ProjectContext>,
): Promise<GovernanceBindings> {
  if (bindings.governanceCapability === undefined) requireTestOnlyIssuer();
  const reservationRoot = path.join(root, initial.control.work_root, 'runtime-reservations');

  return {
    repositoryRoot: root,
    resolveProjectContext: project,
    resolveIdentity: identityResolver(bindings, project),
    verifyApproval: bindings.verifyApproval,
    runtimeRevision: bindings.runtimeRevision,
    reservationStore:
      bindings.governanceCapability === undefined
        ? await createFileOperationReservationStore(reservationRoot, 'candidate-governed-writes')
        : createHostOperationReservationStore(bindings.governanceCapability),
    casWriter: (request, context) => {
      assertRuntimeConfigUnchanged(loadRuntimeConfig(root), initialDigest);

      return bindings.casWriter(request, context);
    },
    assertRuntimeConfigCurrent: () => assertRuntimeConfigUnchanged(loadRuntimeConfig(root), initialDigest),
    authorizeProject: createConfiguredProjectAuthorizer(root, initial),
    governancePolicy: loadConfiguredEdictumGovernancePolicy(root, initial),
  };
}

/**
 * Internal policy session for the pre-reservation Source boundary. It reuses
 * the configured Cedar authorizer and Edictum workflow with the active Host's
 * opaque approval capability. Callers evaluate the workflow gate only; Host
 * remains the sole approval consumer for Source attempts.
 */
export interface RuntimeKernelSourcePreflightPolicySession {
  readonly config: AgentRuntimeConfig;
  readonly authorizeProject: ProjectAuthorizer;
  readonly workflow: ConfiguredEdictumWorkflow;
  readonly assertCurrent: () => void;
}

export function createRuntimeKernelSourcePreflightPolicySession(
  repositoryRoot: string,
  expectedConfigDigest: string,
  sessionId: string,
  workflowHostCapability: WorkflowHostCapability,
): RuntimeKernelSourcePreflightPolicySession {
  const root = requireAbsoluteRepositoryRoot(repositoryRoot);
  const config = loadRuntimeConfig(root);
  requireCondition(
    runtimeConfigDigest(config) === expectedConfigDigest,
    'source preflight configuration differs from the current Host request',
  );
  const authorizeProject = createConfiguredProjectAuthorizer(root, config);
  const governancePolicy = loadConfiguredEdictumGovernancePolicy(root, config);
  requireCondition(
    governancePolicy.tools['runtime.write']?.side_effect === 'write',
    'configured Edictum runtime.write policy is unavailable',
  );
  const workflow = createConfiguredEdictumWorkflow(root, sessionId, workflowHostCapability);
  requireCondition(
    workflow.config_digest === expectedConfigDigest,
    'configured Edictum workflow differs from the current Host request',
  );
  const assertCurrent = (): void => assertRuntimeConfigUnchanged(loadRuntimeConfig(root), expectedConfigDigest);

  return Object.freeze({ config, authorizeProject, workflow, assertCurrent });
}

function hostTimingFor(bindings: RuntimeKernelHostBindings): RuntimeTimingOptions {
  return { clock: bindings.clock ?? defaultRuntimeClock(), sink: bindings.timingSink ?? defaultRuntimeTimingSink() };
}

export async function createRuntimeKernel(repositoryRoot: string, host: RuntimeKernelHost): Promise<RuntimeKernel> {
  const root = requireAbsoluteRepositoryRoot(repositoryRoot);
  const bindings = hostBindings.get(host);
  requireCondition(
    trustedHosts.has(host) && bindings !== undefined,
    'runtime kernel requires an opaque host capability',
  );
  requireCondition(
    compareRuntimeKernelRepositoryRoots(bindings.repositoryRoot, root),
    'runtime kernel host is bound to a different repository root',
  );
  const hostTiming = hostTimingFor(bindings);

  return timedFacadeCall(
    'createRuntimeKernel',
    async () => {
      const initial = loadRuntimeConfig(root);
      const initialDigest = runtimeConfigDigest(initial);

      const timing: RuntimeTimingOptions = Object.freeze({
        ...hostTiming,
        thresholdMs: initial.timing.threshold_ms,
        optimizationReason: initial.timing.optimization_reason,
      });

      const current = async (): Promise<AgentRuntimeConfig> => readStableRuntimeConfig(root, initialDigest);
      const project = governanceProjectContext(current, root, bindings);

      const controlKernel = createCompositionRootControlKernel(
        await createGovernanceBindings(root, initial, initialDigest, bindings, project),
      );

      const guard = createGovernanceGuard(controlKernel);

      return Object.freeze({
        schema: 'RuntimeKernel/v1' as const,
        repositoryRoot: root,
        readConfig: () =>
          timedFacadeCall(
            'readConfig',
            async () => {
              const config = await current();
              requireConfiguredKernelOperation(config, 'readConfig', 'runtime.read', 'read-evidence', 'Code');

              return config;
            },
            timing,
          ),
        readProjectContext: () =>
          timedFacadeCall(
            'readProjectContext',
            async () => {
              requireConfiguredKernelOperation(
                await current(),
                'readProjectContext',
                'runtime.read',
                'read-evidence',
                'Code',
              );

              return project();
            },
            timing,
          ),
        evaluateGovernance: (tool: 'runtime.read' | 'runtime.write', args: unknown) =>
          timedFacadeCall(
            'evaluateGovernance',
            async () => {
              requireConfiguredKernelOperation(
                await current(),
                'evaluateGovernance',
                'runtime.read',
                'read-evidence',
                'Decision',
              );
              const result = await evaluateGovernance(guard, tool, args);
              await current();

              return result;
            },
            timing,
          ),
        runGovernedWrite: (input: unknown) =>
          timedFacadeCall(
            'runGovernedWrite',
            async () => {
              requireConfiguredKernelOperation(
                await current(),
                'runGovernedWrite',
                'runtime.write',
                'source-write',
                'Runtime',
              );

              return structuredJsonValue(await runGovernedWrite(guard, input));
            },
            timing,
          ),
      });
    },
    hostTiming,
  );
}

export type TrustedHostOperation = 'runtime.read' | 'runtime.write' | 'workflow';

export interface TrustedHostLauncherCapability {
  readonly [trustedHostLauncherBrand]: true;
}

interface TrustedHostAuthentication {
  readonly schema: 'TrustedHostAuthentication/v1';
  readonly repositoryRoot: string;
  readonly repositoryId: string;
  readonly projectIds: readonly string[];
  readonly integrationsDigest: string;
  readonly tenantId?: string;
  readonly projectId?: string;
  readonly principal: string;
  readonly configRevision: number;
  readonly permittedOperations: readonly TrustedHostOperation[];
}

/**
 * The launcher owns these service closures. They are copied into the opaque
 * launcher capability before composition; the package never accepts a plain
 * authentication/services pair as a trusted boundary.
 */
export interface TrustedHostServices {
  readonly governanceCapability?: HostGovernanceCapability;
  readonly migrationRebindVerifier?: MigrationRebindVerifier;
  readonly workflowAttempts?: {
    readonly governanceCapability?: HostGovernanceCapability;
    readonly reconciliationPrincipal?: string | undefined;
    readonly claimWorkflowAssignment: (
      invocation: TrustedWorkflowAssignment,
      requestDigest: string,
    ) => WorkflowAttemptReceipt | Promise<WorkflowAttemptReceipt>;
    readonly completeWorkflowAttempt: (
      receipt: WorkflowAttemptReceipt,
      result: unknown,
    ) => WorkflowAttemptReceipt | Promise<WorkflowAttemptReceipt>;
    readonly markWorkflowAttemptUncertain: (
      receipt: WorkflowAttemptReceipt,
    ) => WorkflowAttemptReceipt | Promise<WorkflowAttemptReceipt>;
    readonly claimWorkflowAssignmentWithApproval?: (
      invocation: TrustedWorkflowAssignment,
      requestDigest: string,
      action: WorkflowApprovalAction,
    ) => WorkflowAttemptApprovalAuthorization | Promise<WorkflowAttemptApprovalAuthorization>;
    readonly beginWorkflowAttemptEffect?: (
      authorization: WorkflowAttemptApprovalAuthorization,
    ) => WorkflowAttemptApprovalAuthorization | Promise<WorkflowAttemptApprovalAuthorization>;
    readonly completeWorkflowAttemptWithApproval?: (
      authorization: WorkflowAttemptApprovalAuthorization,
      result: unknown,
    ) => WorkflowAttemptApprovalAuthorization | Promise<WorkflowAttemptApprovalAuthorization>;
    readonly abortUnstartedWorkflowAttempt: (
      authorization: WorkflowAttemptApprovalAuthorization | WorkflowAttemptReceipt,
    ) => unknown;
    readonly retireInterruptedSourceOwner?: (
      request: InterruptedSourceRetirementRequest,
    ) => InterruptedSourceRetirementResult | Promise<InterruptedSourceRetirementResult>;
  };
  readonly resolveWorkflowWorkItem?: (workItemId: string, project: ProjectContext) => unknown;
  readonly dispatchWorkflowAssignment?: (invocation: TrustedWorkflowAssignment) => unknown;
  readonly resolveWorkExecutionContext?: (
    request: WorkExecutionContextRequest,
    liveHost?: HostStateSnapshot,
  ) => unknown;
  readonly validateWorkflowAssignmentResult?: (
    invocation: TrustedWorkflowAssignment,
    result: unknown,
  ) => void | Promise<void>;
  readonly resolveIdentity: (
    intent: GovernedWriteIntent,
    projectContext: ProjectContext,
  ) => TrustedProjectIdentity | null | Promise<TrustedProjectIdentity | null>;
  readonly verifyApproval: (
    approval: ApprovalEvidence,
    operationHash: string,
    authorization: AuthorizationReceipt,
  ) => VerifiedApprovalEvidence | null | Promise<VerifiedApprovalEvidence | null>;
  readonly runtimeRevision: () => RuntimeEnvelopeRevisionBinding | Promise<RuntimeEnvelopeRevisionBinding>;
  readonly casWriter: (request: GovernedWriteRequest, context: GovernedWriteCommitContext) => unknown;
  readonly clock?: RuntimeClock;
  readonly timingSink?: RuntimeTimingSink;
}

/** Source-only input used by the separately authenticated launcher adapter. */
export interface TrustedHostCompositionInput {
  readonly authentication: TrustedHostAuthentication;
  readonly services: TrustedHostServices;
}

export interface TrustedHostComposition {
  readonly schema: 'TrustedHostComposition/v1';
  readonly authentication: Readonly<{
    readonly repositoryRoot: string;
    readonly repositoryId: string;
    readonly projectIds: readonly string[];
    readonly integrationsDigest: string;
    readonly principal: string;
    readonly configRevision: number;
    readonly permittedOperations: readonly TrustedHostOperation[];
  }>;
  readonly runtimeKernel: RuntimeKernel;
  readonly workflowHostCapability: WorkflowHostCapability | null;
  readonly workflowExecutionCapability: WorkflowExecutionCapability | null;
  readonly migrationRebindVerifier: MigrationRebindVerifier | null;
  readonly deliveryEvidenceAuthority: import('./orchestration/mastra-boundary.js').DeliveryEvidenceAuthority;
}

const trustedHostOperations = new Set<TrustedHostOperation>(['runtime.read', 'runtime.write', 'workflow']);

function requireTrustedHostText(value: unknown, label: string): string {
  requireCondition(isStringValue(value) && value.trim().length > 0, label + ' is required');

  return value;
}

function requireTrustedHostAuthentication(value: TrustedHostAuthentication): Readonly<TrustedHostAuthentication> {
  requireCondition(value !== null && isObjectValue(value), 'trusted host authentication is required');
  requireCondition(value.schema === 'TrustedHostAuthentication/v1', 'trusted host authentication schema is invalid');
  const repositoryRoot = requireTrustedHostText(value.repositoryRoot, 'trusted host repository root');
  const repositoryId = requireTrustedHostText(value.repositoryId, 'trusted host repository id');
  requireCondition(
    Array.isArray(value.projectIds) &&
      value.projectIds.length > 0 &&
      value.projectIds.every(
        (id, index): id is string => isStringValue(id) && (index === 0 || value.projectIds[index - 1]! < id),
      ),
    'trusted host project ids are invalid',
  );
  const integrationsDigest = requireTrustedHostText(value.integrationsDigest, 'trusted host integrations digest');
  const principal = requireTrustedHostText(value.principal, 'trusted host principal');
  requireCondition(
    Number.isInteger(value.configRevision) && value.configRevision >= 1,
    'trusted host config revision is invalid',
  );
  requireCondition(
    Boolean(Array.isArray(value.permittedOperations)) &&
      value.permittedOperations.length > 0 &&
      new Set(value.permittedOperations).size === value.permittedOperations.length &&
      value.permittedOperations.every((operation) => trustedHostOperations.has(operation)),
    'trusted host permitted operations are invalid',
  );

  return Object.freeze({
    schema: 'TrustedHostAuthentication/v1' as const,
    repositoryRoot,
    repositoryId,
    projectIds: Object.freeze([...value.projectIds]),
    integrationsDigest,
    principal,
    configRevision: value.configRevision,
    permittedOperations: Object.freeze([...value.permittedOperations]),
  });
}

function requireWorkflowAttemptContract(attempts: TrustedHostServices['workflowAttempts']): void {
  if (attempts === undefined) return;
  requireCondition(attempts !== null && isObjectValue(attempts), 'trusted attempt persistence service is invalid');

  for (const method of [
    'claimWorkflowAssignment',
    'completeWorkflowAttempt',
    'markWorkflowAttemptUncertain',
    'abortUnstartedWorkflowAttempt',
  ] as const)
    requireCondition(isFunctionValue(attempts[method]), 'trusted attempt persistence service is invalid');

  for (const method of [
    'claimWorkflowAssignmentWithApproval',
    'beginWorkflowAttemptEffect',
    'completeWorkflowAttemptWithApproval',
    'retireInterruptedSourceOwner',
  ] as const)
    requireOptionalTrustedHostFunction(attempts[method], 'trusted protected attempt persistence service is invalid');
}

function requireWorkflowAttemptOwner(
  attempts: TrustedHostServices['workflowAttempts'],
  governanceCapability: TrustedHostServices['governanceCapability'],
): void {
  if (attempts === undefined) return;
  requireCondition(
    governanceCapability !== undefined && attempts.governanceCapability === governanceCapability,
    'workflow attempts and governance must share one host state owner',
  );
}

function requireOptionalTrustedHostFunction(value: unknown, message: string): void {
  requireCondition(value === undefined || isFunctionValue(value), message);
}

function definedTrustedHostProperties(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

function snapshotWorkflowAttempts(
  attempts: TrustedHostServices['workflowAttempts'],
): TrustedHostServices['workflowAttempts'] {
  if (attempts === undefined) return undefined;

  return Object.freeze({
    ...definedTrustedHostProperties([['governanceCapability', attempts.governanceCapability]]),
    reconciliationPrincipal: attempts.reconciliationPrincipal,
    claimWorkflowAssignment: attempts.claimWorkflowAssignment.bind(attempts),
    completeWorkflowAttempt: attempts.completeWorkflowAttempt.bind(attempts),
    markWorkflowAttemptUncertain: attempts.markWorkflowAttemptUncertain.bind(attempts),
    abortUnstartedWorkflowAttempt: attempts.abortUnstartedWorkflowAttempt.bind(attempts),
    ...definedTrustedHostProperties([
      ['retireInterruptedSourceOwner', attempts.retireInterruptedSourceOwner?.bind(attempts)],
    ]),
    ...definedTrustedHostProperties([
      ['claimWorkflowAssignmentWithApproval', attempts.claimWorkflowAssignmentWithApproval?.bind(attempts)],
      ['beginWorkflowAttemptEffect', attempts.beginWorkflowAttemptEffect?.bind(attempts)],
      ['completeWorkflowAttemptWithApproval', attempts.completeWorkflowAttemptWithApproval?.bind(attempts)],
    ]),
  });
}

function snapshotTrustedHostServices(value: TrustedHostServices): Readonly<TrustedHostServices> {
  return Object.freeze({
    ...definedTrustedHostProperties([
      ['governanceCapability', value.governanceCapability],
      ['workflowAttempts', snapshotWorkflowAttempts(value.workflowAttempts)],
      [
        'migrationRebindVerifier',
        value.migrationRebindVerifier === undefined
          ? undefined
          : Object.freeze({
              principal: value.migrationRebindVerifier.principal,
              verify: value.migrationRebindVerifier.verify.bind(value.migrationRebindVerifier),
            }),
      ],
    ]),
    resolveIdentity: value.resolveIdentity,
    verifyApproval: value.verifyApproval,
    runtimeRevision: value.runtimeRevision,
    casWriter: value.casWriter,
    ...definedTrustedHostProperties([
      ['dispatchWorkflowAssignment', value.dispatchWorkflowAssignment],
      ['validateWorkflowAssignmentResult', value.validateWorkflowAssignmentResult],
      ['resolveWorkflowWorkItem', value.resolveWorkflowWorkItem],
      ['resolveWorkExecutionContext', value.resolveWorkExecutionContext],
      ['clock', value.clock],
      ['timingSink', value.timingSink],
    ]),
  });
}

function validMigrationRebindPrincipal(value: unknown): value is string {
  return isStringValue(value) && value.trim().length > 0 && value.trim() === value && !/\p{Cc}/u.test(value);
}

function requireMigrationRebindVerifierContract(value: TrustedHostServices['migrationRebindVerifier']): void {
  if (value === undefined) return;
  requireCondition(value !== null, 'trusted migration rebind verifier is invalid');
  requireCondition(isObjectValue(value), 'trusted migration rebind verifier is invalid');
  requireCondition(Object.keys(value).length === 2, 'trusted migration rebind verifier is invalid');
  requireCondition(validMigrationRebindPrincipal(value.principal), 'trusted migration rebind verifier is invalid');
  requireCondition(isFunctionValue(value.verify), 'trusted migration rebind verifier is invalid');
}

function requireTrustedHostServices(value: TrustedHostServices): Readonly<TrustedHostServices> {
  requireCondition(value !== null && isObjectValue(value), 'trusted host services are required');
  requireCondition(isFunctionValue(value.resolveIdentity), 'trusted host identity service is required');
  requireCondition(isFunctionValue(value.verifyApproval), 'trusted host approval service is required');
  requireCondition(isFunctionValue(value.runtimeRevision), 'trusted host revision service is required');
  requireCondition(isFunctionValue(value.casWriter), 'trusted host CAS service is required');
  const attempts = value.workflowAttempts;

  if (value.governanceCapability !== undefined) requireHostGovernanceCapability(value.governanceCapability);
  requireWorkflowAttemptContract(attempts);
  requireWorkflowAttemptOwner(attempts, value.governanceCapability);
  requireMigrationRebindVerifierContract(value.migrationRebindVerifier);

  if (attempts?.reconciliationPrincipal !== undefined)
    requireTrustedHostText(attempts.reconciliationPrincipal, 'trusted reconciliation principal');
  requireOptionalTrustedHostFunction(
    value.resolveWorkExecutionContext,
    'trusted work execution context resolver is invalid',
  );
  requireOptionalTrustedHostFunction(value.dispatchWorkflowAssignment, 'trusted host workflow service is invalid');
  requireOptionalTrustedHostFunction(
    value.validateWorkflowAssignmentResult,
    'trusted workflow result validator is invalid',
  );
  requireOptionalTrustedHostFunction(value.resolveWorkflowWorkItem, 'trusted host work item resolver is invalid');

  return snapshotTrustedHostServices(value);
}

function snapshotTrustedHostCompositionInput(input: TrustedHostCompositionInput): TrustedHostCompositionInput {
  requireCondition(input !== null && isObjectValue(input), 'trusted host launcher input is required');

  return Object.freeze({
    authentication: requireTrustedHostAuthentication(input.authentication),
    services: requireTrustedHostServices(input.services),
  });
}

function issueTrustedHostLauncherCapability(input: TrustedHostCompositionInput): TrustedHostLauncherCapability {
  const bindings = snapshotTrustedHostCompositionInput(input);
  const capability = Object.freeze<TrustedHostLauncherCapability>({ [trustedHostLauncherBrand]: true });
  trustedHostLauncherCapabilities.add(capability);
  trustedHostLauncherBindings.set(capability, bindings);

  return capability;
}

/** @internal Test-only issuer; production uses the trusted local session composition root. */
export function createTestTrustedHostLauncherCapability(
  input: TrustedHostCompositionInput,
): TrustedHostLauncherCapability {
  requireTestOnlyIssuer();

  return issueTrustedHostLauncherCapability(input);
}

function matchesWorkflowIdentity(binding: WorkExecutionContext['binding'], identity: WorkIdentity) {
  return (
    binding.repository_id === identity.repository_id &&
    canonicalJsonDigest(binding.project_ids) === canonicalJsonDigest(identity.project_ids) &&
    binding.integrations_digest === identity.integrations_digest &&
    binding.lifecycle_work_id === identity.work_id
  );
}

type AdmissionLedger = NonNullable<HostStateSnapshot['ledger']>;

type AdmissionTicket = AdmissionLedger['tickets'][number];

type AdmissionClaim = AdmissionLedger['claims'][number];

function holdsSessionResources(ticket: AdmissionTicket, claim: AdmissionClaim, workId: string) {
  const resources = ticket.exclusive_resources.filter((resource) => resource.startsWith('file:'));
  const held = (item: string) => ticket.active_resources.includes(item) && claim.resources.includes(item);

  if (resources.length) return resources.every(held);
  const execution = 'execution:' + workId;

  return ticket.exclusive_resources.length === 1 && ticket.exclusive_resources[0] === execution && held(execution);
}

function matchesSessionTicket(
  ticket: AdmissionTicket,
  claim: AdmissionClaim,
  lease: NonNullable<NonNullable<HostStateSnapshot['work']>['lease']>,
  nativeSessionHandle: string,
  identity: WorkIdentity,
) {
  return (
    lease.thread_id === nativeSessionHandle &&
    ticket.thread_id === nativeSessionHandle &&
    lease.generation === ticket.generation &&
    claim.generation === lease.generation &&
    ticket.status === 'active' &&
    ticket.work_id === identity.work_id &&
    claim.work_id === identity.work_id &&
    ticket.blocked_resources.length === 0 &&
    holdsSessionResources(ticket, claim, identity.work_id)
  );
}

/** Fresh readonly admission predicate shared with data-only consumers; issues no capability. */
export function requireLiveLocalSessionAdmission(input: {
  readonly repositoryRoot: string;
  readonly identity: WorkIdentity;
  readonly store: HostStateStore;
  readonly nativeSessionHandle: string;
}): HostStateSnapshot {
  const { repositoryRoot, identity, store } = input;
  const nativeSessionHandle = requireLocalSessionHandle(input.nativeSessionHandle);
  const state = store.readHostStateSnapshot(identity);
  const work = state.work;
  const lease = work?.lease;
  const ticket = state.ledger?.tickets.find((entry) => entry.ticket_id === lease?.ticket_id);

  const claim = state.ledger?.claims.find(
    (entry) =>
      entry.ticket_id === lease?.ticket_id && entry.thread_id === nativeSessionHandle && entry.status === 'active',
  );

  requireCondition(
    Boolean(
      work &&
      lease &&
      ticket &&
      claim &&
      matchesWorkflowIdentity(work.binding, identity) &&
      matchesSessionTicket(ticket, claim, lease, nativeSessionHandle, identity) &&
      Date.parse(ticket.expires_at ?? '') > Date.now() &&
      Date.parse(claim.lease_expires_at) > Date.now() &&
      work.binding.config_digest === runtimeConfigDigest(loadRuntimeConfig(repositoryRoot)),
    ),
    'local workflow admission or exact-path lease is stale',
  );

  return state;
}

function requireLocalSessionHandle(value: unknown): string {
  const handle = requireTrustedHostText(value, 'native session handle');
  requireCondition(handle.length <= 256 && !/\p{Cc}/u.test(handle), 'native session handle is invalid');

  return handle;
}

/**
 * In-process composition for an active local session. The native handle is a
 * correlation identity, not an OS or Desktop attestation. Write authority is
 * deliberately absent until a live WorkState lease and approval are bound.
 */
export async function createTrustedLocalSessionComposition(input: {
  readonly repositoryRoot: string;
  readonly repositoryId: string;
  readonly projectIds: readonly string[];
  readonly nativeSessionHandle: string;
  readonly services: TrustedHostServices;
  /** An already admitted work item in the same durable host state store. */
  readonly admittedWork?: { readonly workId: string; readonly store: HostStateStore };
}): Promise<TrustedHostComposition> {
  const handle = requireLocalSessionHandle(input.nativeSessionHandle);
  const root = requireAbsoluteRepositoryRoot(input.repositoryRoot);
  const config = loadRuntimeConfig(root);
  requireCondition(
    config.repository.repository_id === input.repositoryId,
    'local session repository identity differs from current YAML',
  );
  const project = loadProjectSetContext(root, config, input.repositoryId, input.projectIds);
  const admitted = input.admittedWork;

  const identity: WorkIdentity | null =
    admitted === undefined
      ? null
      : {
          repository_id: input.repositoryId,
          project_ids: [...input.projectIds].sort(),
          integrations_digest: project.integrations_digest,
          work_id: admitted.workId,
        };

  const requireLiveAdmission = (workId: string): HostStateSnapshot => {
    if (identity === null || admitted === undefined || workId !== identity.work_id)
      throw new Error('local workflow work item is not the admitted work');

    return requireLiveLocalSessionAdmission({
      repositoryRoot: root,
      identity,
      store: admitted.store,
      nativeSessionHandle: handle,
    });
  };

  if (admitted !== undefined) {
    requireCondition(
      input.services.governanceCapability === admitted.store.governanceCapability &&
        input.services.workflowAttempts === undefined,
      'local workflow attempts must be issued from the admitted host state store',
    );
    requireLiveAdmission(admitted.workId);
  }

  const authentication: TrustedHostAuthentication = {
    schema: 'TrustedHostAuthentication/v1',
    repositoryRoot: root,
    repositoryId: input.repositoryId,
    projectIds: [...input.projectIds],
    integrationsDigest: project.integrations_digest,
    principal: 'local-session:' + canonicalJsonDigest(handle),
    configRevision: config.config_revision,
    permittedOperations:
      admitted === undefined ? ['runtime.read', 'workflow'] : ['runtime.read', 'runtime.write', 'workflow'],
  };

  const approvalStoreId = deriveTrustedWorkflowStoreId(authentication, project, config);

  const services: TrustedHostServices =
    admitted === undefined
      ? input.services
      : {
          ...input.services,
          workflowAttempts: {
            governanceCapability: admitted.store.governanceCapability,
            reconciliationPrincipal: admitted.store.reconciliationPrincipal,
            claimWorkflowAssignment: (invocation, requestDigest) => {
              requireLiveAdmission(invocation.workItem.id);

              return admitted.store.claimWorkflowAssignment(invocation, requestDigest);
            },
            claimWorkflowAssignmentWithApproval: (invocation, requestDigest, action) => {
              requireLiveAdmission(invocation.workItem.id);

              return admitted.store.claimWorkflowAssignmentWithApproval(
                invocation,
                requestDigest,
                action,
                approvalStoreId,
              );
            },
            beginWorkflowAttemptEffect: (authorization) => {
              requireLiveAdmission(authorization.receipt.identity.work_id);

              return admitted.store.beginWorkflowAttemptEffect(authorization);
            },
            completeWorkflowAttemptWithApproval: (authorization, result) => {
              requireLiveAdmission(authorization.receipt.identity.work_id);

              return admitted.store.completeWorkflowAttemptWithApproval(authorization, result);
            },
            completeWorkflowAttempt: (receipt, result) => {
              requireLiveAdmission(receipt.identity.work_id);

              return admitted.store.completeWorkflowAttempt(receipt, result);
            },
            markWorkflowAttemptUncertain: (receipt) => {
              requireLiveAdmission(receipt.identity.work_id);

              return admitted.store.markWorkflowAttemptUncertain(receipt);
            },
            abortUnstartedWorkflowAttempt: (receipt) => {
              requireLiveAdmission('receipt' in receipt ? receipt.receipt.identity.work_id : receipt.identity.work_id);

              return admitted.store.abortUnstartedWorkflowAttempt(receipt);
            },
            retireInterruptedSourceOwner: (request) => admitted.store.retireInterruptedSourceOwner(request),
          },
          resolveWorkflowWorkItem: (workId, context) => {
            requireLiveAdmission(workId);

            return input.services.resolveWorkflowWorkItem?.(workId, context);
          },
          resolveWorkExecutionContext: async (request) => {
            const live = requireLiveAdmission(request.workItem.id);
            const context = await input.services.resolveWorkExecutionContext?.(request, live);

            if (live.work!.lifecycle.assurance.correction_count > 0 && isObjectValue(context) && context !== null)
              localCorrectiveWorkContexts.set(context, live);

            return context;
          },
          dispatchWorkflowAssignment: (invocation) => {
            requireLiveAdmission(invocation.workItem.id);

            return input.services.dispatchWorkflowAssignment?.(invocation);
          },
          validateWorkflowAssignmentResult: (invocation, result) => {
            requireLiveAdmission(invocation.workItem.id);

            return input.services.validateWorkflowAssignmentResult?.(invocation, result);
          },
        };

  const capability = issueTrustedHostLauncherCapability({
    authentication,
    services,
  });

  return createTrustedHostComposition(capability);
}

function launcherBindingsFromCapability(value: TrustedHostLauncherCapability): TrustedHostCompositionInput {
  requireCondition(
    isObjectValue(value) && value !== null && trustedHostLauncherCapabilities.has(value),
    'trusted host launcher capability is required',
  );
  const bindings = trustedHostLauncherBindings.get(value);
  requireCondition(bindings !== undefined, 'trusted host launcher capability is invalid');

  return bindings;
}

function trustedHostPermitted(authentication: TrustedHostAuthentication, operation: TrustedHostOperation): boolean {
  return authentication.permittedOperations.includes(operation);
}

function requireTrustedHostOperation(authentication: TrustedHostAuthentication, operation: TrustedHostOperation): void {
  requireCondition(
    trustedHostPermitted(authentication, operation),
    'trusted host operation is not permitted: ' + operation,
  );
}

function wrapTrustedHostServices(
  authentication: TrustedHostAuthentication,
  services: TrustedHostServices,
  project: ProjectContext,
  governanceCapability: NonNullable<TrustedHostServices['governanceCapability']>,
): TrustedHostServices {
  const wrappedServices: TrustedHostServices = {
    governanceCapability,
    resolveIdentity: async (intent: GovernedWriteIntent, context: ProjectContext) => {
      requireTrustedHostOperation(authentication, 'runtime.write');
      requireCondition(
        context.repository_id === authentication.repositoryId &&
          canonicalJsonDigest(context.project_ids) === canonicalJsonDigest(authentication.projectIds) &&
          context.registry_hash === project.registry_hash,
        'trusted host service context is not bound to authenticated context',
      );
      const resolved = await services.resolveIdentity(intent, context);

      if (resolved === null) return null;
      requireCondition(
        isObjectValue(resolved) &&
          resolved.principal === authentication.principal &&
          resolved.tenant === authentication.repositoryId &&
          authentication.projectIds.includes(resolved.project) &&
          resolved.registry_hash === project.registry_hash,
        'trusted host identity is not bound to authenticated context',
      );

      return resolved;
    },
    verifyApproval: (approval: ApprovalEvidence, operationHash: string, authorization: AuthorizationReceipt) => {
      requireTrustedHostOperation(authentication, 'runtime.write');
      requireCondition(
        authorization.tenant === authentication.repositoryId &&
          authentication.projectIds.includes(authorization.project),
        'trusted host authorization is not bound to authenticated context',
      );

      return services.verifyApproval(approval, operationHash, authorization);
    },
    runtimeRevision: () => {
      requireTrustedHostOperation(authentication, 'runtime.write');

      return services.runtimeRevision();
    },
    casWriter: (request: GovernedWriteRequest, context: GovernedWriteCommitContext) => {
      requireTrustedHostOperation(authentication, 'runtime.write');

      return services.casWriter(request, context);
    },
  };

  if (services.clock !== undefined) Object.assign(wrappedServices, { clock: services.clock });

  if (services.timingSink !== undefined) Object.assign(wrappedServices, { timingSink: services.timingSink });

  return Object.freeze(wrappedServices);
}

function checkedMigrationRebindIdentity(request: MigrationRebindRequest): WorkIdentity {
  requireCondition(
    request !== null && isObjectValue(request) && request.identity !== null && isObjectValue(request.identity),
    'migration rebind identity is invalid',
  );

  return request.identity;
}

function requireAuthenticatedMigrationIdentity(
  identity: WorkIdentity,
  authentication: TrustedHostAuthentication,
): void {
  requireCondition(
    identity.repository_id === authentication.repositoryId &&
      canonicalJsonDigest(identity.project_ids) === canonicalJsonDigest(authentication.projectIds),
    'migration rebind is not bound to authenticated work',
  );
}

function requirePersistedMigrationIdentity(identity: WorkIdentity, state: HostStateSnapshot): void {
  requireCondition(
    state.work?.binding.repository_id === identity.repository_id &&
      canonicalJsonDigest(identity.project_ids) === canonicalJsonDigest(state.work!.binding.project_ids) &&
      state.work.binding.lifecycle_work_id === identity.work_id,
    'migration rebind is not bound to authenticated work',
  );
}

function bindMigrationRebindVerifier(
  authentication: TrustedHostAuthentication,
  services: TrustedHostServices,
): MigrationRebindVerifier | null {
  const verifier = services.migrationRebindVerifier;

  if (verifier === undefined) return null;
  requireTrustedHostOperation(authentication, 'runtime.write');
  requireCondition(verifier.principal === authentication.principal, 'migration rebind principal is not authenticated');

  return Object.freeze({
    principal: authentication.principal,
    verify: (request: MigrationRebindRequest, state: HostStateSnapshot) => {
      const identity = checkedMigrationRebindIdentity(request);
      requireAuthenticatedMigrationIdentity(identity, authentication);
      requirePersistedMigrationIdentity(identity, state);

      return verifier.verify(request, state);
    },
  });
}

function restrictTrustedRuntimeKernel(kernel: RuntimeKernel, authentication: TrustedHostAuthentication): RuntimeKernel {
  return Object.freeze({
    schema: kernel.schema,
    repositoryRoot: kernel.repositoryRoot,
    readConfig: () => {
      requireTrustedHostOperation(authentication, 'runtime.read');

      return kernel.readConfig();
    },
    readProjectContext: () => {
      requireTrustedHostOperation(authentication, 'runtime.read');

      return kernel.readProjectContext();
    },
    evaluateGovernance: (tool: 'runtime.read' | 'runtime.write', args: unknown) => {
      requireTrustedHostOperation(authentication, tool);

      return kernel.evaluateGovernance(tool, args);
    },
    runGovernedWrite: (input: unknown) => {
      requireTrustedHostOperation(authentication, 'runtime.write');

      return kernel.runGovernedWrite(input);
    },
  });
}

function deriveTrustedWorkflowStoreId(
  authentication: TrustedHostAuthentication,
  project: ProjectContext,
  config: AgentRuntimeConfig,
): string {
  const bindingDigest = canonicalJsonDigest({
    schema: 'TrustedHostWorkflowStoreBinding/v1',
    repositoryRoot: requireAbsoluteRepositoryRoot(authentication.repositoryRoot),
    repositoryId: authentication.repositoryId,
    projectIds: [...authentication.projectIds],
    integrationsDigest: project.integrations_digest,
    principal: authentication.principal,
    configRevision: authentication.configRevision,
    configDigest: runtimeConfigDigest(config),
    registryHash: project.registry_hash,
  });

  return 'trusted-' + bindingDigest.slice(0, 32);
}

function requireWorkflowAssignmentRequest(request: WorkflowAssignmentRequest): void {
  const keys = [
    'repositoryRoot',
    'configDigest',
    'teamId',
    'workflowId',
    'stageId',
    'assignmentIndex',
    'workItemId',
    'workItemDigest',
    'workContextDigest',
    'input',
  ];

  requireCondition(
    Object.keys(request).length === keys.length && Object.keys(request).every((key) => keys.includes(key)),
    'workflow assignment request fields are invalid',
  );

  for (const key of ['repositoryRoot', 'configDigest', 'teamId', 'workflowId', 'stageId', 'workItemId'] as const)
    requireTrustedHostText(request[key], 'workflow ' + key);
  requireCondition(
    isStringValue(request.workItemDigest) && SHA256_HEX.test(request.workItemDigest),
    'workflow work item digest is invalid',
  );
  requireCondition(
    isStringValue(request.workContextDigest) && SHA256_HEX.test(request.workContextDigest),
    'workflow work context digest is invalid',
  );
  requireCondition(
    Number.isInteger(request.assignmentIndex) && request.assignmentIndex >= 0,
    'workflow assignment index is invalid',
  );
}

const localCorrectiveWorkContexts = new WeakMap<object, HostStateSnapshot>();

function matchesCorrectiveLease(host: HostStateSnapshot, permit: WorkExecutionContext['permit']): boolean {
  const lease = permit.lease;

  return (
    host.workVersion?.revision === permit.checkpoint_revision &&
    host.workVersion.digest === permit.checkpoint_digest &&
    host.ledgerVersion?.revision === lease.ledger_revision &&
    host.work?.lease?.ticket_id === lease.ticket_id &&
    host.work.lease.thread_id === lease.thread_id &&
    host.work.lease.generation === lease.generation &&
    lease.active_resources.some((resource) => resource.startsWith('file:')) &&
    host.ledger?.tickets.some(
      (ticket) =>
        ticket.ticket_id === lease.ticket_id &&
        canonicalJsonDigest(ticket.active_resources) === canonicalJsonDigest(lease.active_resources),
    ) === true
  );
}

function validateWorkflowScope(
  { binding, permit }: WorkExecutionContext,
  sourceWriter: boolean,
  localCorrectiveHost?: HostStateSnapshot,
) {
  requireCondition(
    new Set(binding.ac_ids).size === binding.ac_ids.length &&
      new Set(binding.implementation_paths).size === binding.implementation_paths.length,
    'workflow work scope contains duplicates',
  );
  const allowed = new Set(binding.allowed_resources);
  requireCondition(allowed.size === binding.allowed_resources.length, 'workflow work scope contains duplicates');
  requireCondition(
    binding.implementation_paths.every(safeWorkflowOwnedPath) &&
      binding.allowed_resources.every((resource) =>
        resource.startsWith('file:') ? safeWorkflowOwnedPath(resource.slice(5)) : !/\p{Cc}/u.test(resource),
      ),
    'workflow implementation path is unsafe',
  );
  const lease = permit.lease;
  const invalidLease = 'workflow live ownership lease is blocked, expired or incomplete';
  requireCondition(lease.blocked_resources.length === 0 && Date.parse(lease.expires_at) > Date.now(), invalidLease);
  const active = new Set(lease.active_resources);
  requireCondition(
    active.size === lease.active_resources.length && lease.active_resources.every((resource) => allowed.has(resource)),
    invalidLease,
  );

  if (sourceWriter)
    requireCondition(
      localCorrectiveHost
        ? matchesCorrectiveLease(localCorrectiveHost, permit)
        : binding.implementation_paths.every((value) => active.has('file:' + value)),
      invalidLease,
    );
}

function validateWorkflowPermit(
  { binding, permit }: WorkExecutionContext,
  runtimeRevision: RuntimeEnvelopeRevisionBinding,
  stageId: string | null,
  assignmentIndex: number | null,
) {
  requireCondition(
    binding.runtime_source_revision === runtimeRevision.sourceRevision &&
      permit.runtime_current_revision === runtimeRevision.currentRevision,
    'workflow live runtime revision is stale',
  );
  requireCondition(
    permit.context_digest === canonicalJsonDigest(binding) &&
      permit.stage_id === stageId &&
      permit.assignment_index === assignmentIndex &&
      permit.dispatch_authorized,
    'workflow live permit is not authorized',
  );
}

function validateWorkExecutionContext(
  context: WorkExecutionContext,
  authentication: TrustedHostAuthentication,
  request: WorkflowPreparationRequest,
  workItem: z.infer<typeof workflowWorkItemSchema>,
  workflowId: string,
  runtimeRevision: RuntimeEnvelopeRevisionBinding,
  stageId: string | null,
  assignmentIndex: number | null,
  sourceWriter: boolean,
  localCorrectiveHost?: HostStateSnapshot,
): void {
  const { binding } = context;
  requireCondition(
    binding.repository_id === authentication.repositoryId &&
      Array.isArray(binding.project_ids) &&
      canonicalJsonDigest(binding.project_ids) === canonicalJsonDigest(authentication.projectIds) &&
      binding.project_ids.every((id, index) => index === 0 || binding.project_ids![index - 1]! < id) &&
      binding.team_id === request.teamId &&
      binding.workflow_id === workflowId &&
      binding.provider_work_item_id === workItem.id &&
      binding.work_item_digest === canonicalJsonDigest(workItem) &&
      binding.config_digest === request.configDigest,
    'workflow work context identity binding is invalid',
  );
  validateWorkflowPermit(context, runtimeRevision, stageId, assignmentIndex);
  validateWorkflowScope(context, sourceWriter, localCorrectiveHost);
}

function assertWorkContextProgress(previous: WorkExecutionContext, current: WorkExecutionContext): void {
  requireCondition(
    workContextAuthorityDigest(previous) === workContextAuthorityDigest(current),
    'workflow work authority changed; explicit rebind required',
  );

  const before = previous.permit,
    after = current.permit;

  requireCondition(
    after.checkpoint_revision >= before.checkpoint_revision &&
      after.runtime_current_revision >= before.runtime_current_revision &&
      after.lease.ledger_revision >= before.lease.ledger_revision &&
      Date.parse(after.lease.expires_at) >= Date.parse(before.lease.expires_at),
    'workflow live permit revision regressed',
  );
  requireCondition(
    after.checkpoint_revision !== before.checkpoint_revision || after.checkpoint_digest === before.checkpoint_digest,
    'workflow checkpoint changed without revision',
  );
  requireCondition(
    after.lease.ledger_revision !== before.lease.ledger_revision ||
      canonicalJsonDigest(after.lease) === canonicalJsonDigest(before.lease),
    'workflow lease changed without ledger revision',
  );
}

function validateAttemptWork(receipt: WorkflowAttemptReceipt, { binding, permit }: WorkExecutionContext) {
  const permitVersionMatches =
    receipt.workVersion.revision === permit.checkpoint_revision &&
    receipt.workVersion.digest === permit.checkpoint_digest;

  requireCondition(
    matchesWorkflowIdentity(binding, receipt.identity) &&
      receipt.workVersion.revision >= permit.checkpoint_revision &&
      (receipt.workVersion.revision > permit.checkpoint_revision || permitVersionMatches),
    'workflow attempt work binding invalid',
  );
}

function validateAttemptOutcome(attempt: WorkflowAttemptReceipt['attempt'], permit: WorkExecutionContext['permit']) {
  if (attempt.status !== 'completed')
    requireCondition(
      attempt.lease.ticket_id === permit.lease.ticket_id &&
        attempt.lease.thread_id === permit.lease.thread_id &&
        attempt.lease.generation === permit.lease.generation,
      'workflow attempt fencing binding invalid',
    );
  requireCondition(
    attempt.status === 'completed'
      ? attempt.result_digest === canonicalJsonDigest(attempt.result)
      : attempt.result === null && attempt.result_digest === null,
    'workflow attempt result binding invalid',
  );
}

type AttemptAuthorization = NonNullable<WorkflowAttemptReceipt['attempt']['reconciliation']>;

function matchesReconciliationVersion(
  authorization: AttemptAuthorization,
  permit: WorkExecutionContext['permit'],
  receipt: WorkflowAttemptReceipt,
) {
  return (
    authorization.work_version.revision < receipt.workVersion.revision &&
    authorization.work_version.revision <= permit.checkpoint_revision &&
    authorization.ledger_version.revision <= permit.lease.ledger_revision &&
    (authorization.work_version.revision !== permit.checkpoint_revision ||
      authorization.work_version.digest === permit.checkpoint_digest)
  );
}

function matchesReconciliationEvidence(
  authorization: AttemptAuthorization,
  attempt: WorkflowAttemptReceipt['attempt'],
) {
  return (
    safeWorkflowOwnedPath(authorization.provider_evidence.path) &&
    (authorization.decision === null || safeWorkflowOwnedPath(authorization.decision.path)) &&
    (attempt.status === 'completed'
      ? authorization.retry_lease === null
      : authorization.decision !== null && authorization.retry_lease !== null)
  );
}

function validateAttemptReconciliation(
  receipt: WorkflowAttemptReceipt,
  { binding, permit }: WorkExecutionContext,
  requestDigest: string,
  reconciliationPrincipal: string | undefined,
) {
  const { attempt } = receipt;

  if (attempt.reconciliation) {
    const authorization = attempt.reconciliation;
    requireCondition(
      authorization.outcome === attempt.status &&
        authorization.principal === reconciliationPrincipal &&
        authorization.attempt_id === attempt.attempt_id &&
        authorization.request_digest === requestDigest &&
        authorization.work_binding_digest === canonicalJsonDigest(binding) &&
        authorization.result_digest === attempt.result_digest &&
        matchesReconciliationVersion(authorization, permit, receipt) &&
        matchesReconciliationEvidence(authorization, attempt),
      'workflow reconciliation binding invalid',
    );
  } else requireCondition(attempt.status !== 'no_effect', 'workflow no-effect proof required');
}

function validateAttemptReceipt(
  value: unknown,
  invocation: TrustedWorkflowAssignment,
  requestDigest: string,
  reconciliationPrincipal: string | undefined,
): WorkflowAttemptReceipt {
  assertCanonicalJsonValue(value, '$');
  const receipt = workflowAttemptReceiptSchema.parse(value);
  const { attempt } = receipt;
  validateAttemptWork(receipt, invocation.workContext);
  requireCondition(
    attempt.request_digest === requestDigest &&
      attempt.stage_id === invocation.stage.id &&
      attempt.assignment_index === invocation.assignmentIndex,
    'workflow attempt request binding invalid',
  );
  requireCondition(
    attempt.attempt_id ===
      canonicalJsonDigest({
        assignment_id: attempt.assignment_id,
        request_digest: attempt.request_digest,
        lease: attempt.lease,
        previous_attempt_id: attempt.previous_attempt_id,
      }),
    'workflow attempt identity invalid',
  );

  validateAttemptOutcome(attempt, invocation.workContext.permit);
  validateAttemptReconciliation(receipt, invocation.workContext, requestDigest, reconciliationPrincipal);

  return freezeJsonValue(receipt);
}

function validateWorkflowApprovalTransition(
  value: WorkflowAttemptApprovalAuthorization,
  original: WorkflowAttemptApprovalAuthorization,
  phase: 'entry' | 'completion',
): WorkflowAttemptApprovalAuthorization {
  assertCanonicalJsonValue(value, '$');
  const approval = workflowApprovalConsumptionRecordSchema.safeParse(value?.approval);
  const expectedStatus = phase === 'entry' ? 'commit_unknown' : 'applied';
  const message = `workflow approval ${phase} receipt invalid`;

  if (!approval.success || original.approval === null) throw new Error(message);
  const current: WorkflowApprovalConsumptionRecord = approval.data;
  const { status: _currentStatus, terminal_at: _currentTerminal, ...currentIdentity } = current;
  const { status: _originalStatus, terminal_at: _originalTerminal, ...originalIdentity } = original.approval;
  requireCondition(
    approval.data.status === expectedStatus &&
      approval.data.attempt_id === original.receipt.attempt.attempt_id &&
      value.receipt?.attempt?.attempt_id === original.receipt.attempt.attempt_id &&
      canonicalJsonDigest(currentIdentity) === canonicalJsonDigest(originalIdentity) &&
      (phase !== 'entry' || canonicalJsonDigest(value.receipt) === canonicalJsonDigest(original.receipt)),
    message,
  );

  return freezeJsonValue(value);
}

function requireMatchingTerminalAttempt(
  receipt: WorkflowAttemptReceipt,
  original: WorkflowAttemptReceipt,
  status: 'completed' | 'uncertain',
  message: string,
): void {
  requireCondition(
    receipt.attempt.status === status && receipt.attempt.attempt_id === original.attempt.attempt_id,
    message,
  );
}

function issueWorkflowExecutionCapability(
  authentication: TrustedHostAuthentication,
  services: TrustedHostServices,
  config: AgentRuntimeConfig,
  project: ProjectContext,
): WorkflowExecutionCapability | null {
  const dispatch = services.dispatchWorkflowAssignment;
  const resolveWorkItem = services.resolveWorkflowWorkItem;
  const validateResult = services.validateWorkflowAssignmentResult;
  const resolveContext = services.resolveWorkExecutionContext;
  const attempts = services.workflowAttempts;

  if (
    !trustedHostPermitted(authentication, 'workflow') ||
    !dispatch ||
    !resolveWorkItem ||
    !validateResult ||
    !resolveContext ||
    !attempts
  )
    return null;
  const workItemContract = config.artifact_contracts['WorkItem/v1'];
  requireCondition(
    workItemContract !== undefined &&
      JSON.stringify([...workItemContract.required_fields].sort()) ===
        JSON.stringify(Object.keys(workflowWorkItemSchema.shape).sort()),
    'configured work item artifact contract does not match the executable schema',
  );
  const configDigest = runtimeConfigDigest(config);
  const root = requireAbsoluteRepositoryRoot(authentication.repositoryRoot);
  const capability = Object.freeze<WorkflowExecutionCapability>({ [workflowExecutionBrand]: true });
  const contexts = new Map<string, WorkExecutionContext>();
  let stateTail: Promise<unknown> = Promise.resolve();

  const serializeState = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = stateTail.then(operation);
    stateTail = pending.then(
      () => undefined,
      () => {
        /* state tail never rejects so serialized operations continue after a failed one; callers receive the failure via the returned promise */ return undefined;
      },
    );

    return pending;
  };

  const markUncertain = async (
    receipt: WorkflowAttemptReceipt,
    invocation: TrustedWorkflowAssignment,
    requestDigest: string,
  ): Promise<void> => {
    const uncertain = validateAttemptReceipt(
      await serializeState(async () => attempts.markWorkflowAttemptUncertain(receipt)),
      invocation,
      requestDigest,
      attempts.reconciliationPrincipal,
    );

    requireMatchingTerminalAttempt(uncertain, receipt, 'uncertain', 'workflow uncertainty receipt invalid');
  };

  if (attempts?.retireInterruptedSourceOwner)
    workflowSessionRetirers.set(capability, (request) =>
      serializeState(async () => attempts.retireInterruptedSourceOwner!(request)),
    );

  const pinContext = (context: WorkExecutionContext) => {
    const previous = contexts.get(context.binding.lifecycle_work_id);

    if (previous) assertWorkContextProgress(previous, context);
    contexts.set(context.binding.lifecycle_work_id, context);
  };

  const resolve = async (
    request: WorkflowPreparationRequest,
    stageId: string | null = null,
    assignmentIndex: number | null = null,
  ) => {
    requireCondition(
      compareRuntimeKernelRepositoryRoots(root, request.repositoryRoot),
      'workflow repository binding is invalid',
    );
    requireCondition(request.configDigest === configDigest, 'workflow configuration binding is stale');
    const current = readStableRuntimeConfig(root, configDigest);
    const currentProject = loadProjectSetContext(root, current, authentication.repositoryId, authentication.projectIds);
    requireCondition(
      canonicalJsonDigest(currentProject) === canonicalJsonDigest(project),
      'workflow project binding is stale',
    );
    const operation = current.operations.registry.find((entry) => entry.id === 'executeConfiguredWorkflow');
    requireCondition(
      [
        operation?.tool === 'runtime.write',
        operation?.governance_stage === 'source-write',
        operation?.evidence_class === 'Runtime',
        operation?.profile === current.orchestration.mastra.default_profile,
      ].every(Boolean),
      'configured workflow operation is unavailable',
    );
    requireTrustedHostOperation(authentication, 'runtime.write');
    requireConfiguredKernelOperation(current, 'selectWorkflow', 'runtime.read', 'read-evidence', 'Decision');
    const resolved = await resolveWorkItem(request.workItemId, currentProject);
    assertCanonicalJsonValue(resolved, '$');
    const workItem = workflowWorkItemSchema.parse(resolved);
    requireCondition(
      workItem.id === request.workItemId && authentication.projectIds.includes(workItem.project_id),
      'workflow work item identity binding is invalid',
    );
    assertOrdinaryWorkItemIngress(workItem);
    requireCondition(
      resolveProviderWorkItemKind(current, workItem.provider, workItem.provider_type) === workItem.canonical_kind,
      'workflow work item kind binding is invalid',
    );

    const selected = selectWorkflow(current, {
      team: request.teamId,
      kind: workItem.canonical_kind,
      intent: workItem.intent,
      project: workItem.project_id,
      risk_flags: workItem.risk_flags,
      labels: workItem.labels,
    });

    const rawContext = await resolveContext(
      freezeJsonValue({
        authentication,
        project: currentProject,
        teamId: request.teamId,
        workflowId: selected.workflow_id,
        workItem,
        stageId,
        assignmentIndex,
      }),
    );

    assertCanonicalJsonValue(rawContext, '$');
    const parsedWorkContext = workExecutionContextSchema.parse(rawContext);

    const workContext = freezeJsonValue({
      ...parsedWorkContext,
      binding: {
        ...parsedWorkContext.binding,
        repository_id: currentProject.repository_id,
        project_ids: [...currentProject.project_ids].sort(),
        integrations_digest: currentProject.integrations_digest,
      },
    });

    const reboundWorkContext = freezeJsonValue({
      ...workContext,
      permit: { ...workContext.permit, context_digest: canonicalJsonDigest(workContext.binding) },
    });

    validateWorkExecutionContext(
      reboundWorkContext,
      authentication,
      request,
      workItem,
      selected.workflow_id,
      await services.runtimeRevision(),
      stageId,
      assignmentIndex,
      stageId !== null &&
        assignmentIndex !== null &&
        (() => {
          const assignment = current.workflows[selected.workflow_id]?.stages.find((stage) => stage.id === stageId)
            ?.assignments[assignmentIndex];

          const profile = assignment && current.agents.profiles[assignment.profile];

          return Boolean(
            profile?.mutation_scope === 'repository_source' &&
            current.agents.tool_policies[profile.tools_policy]?.source_write,
          );
        })(),
      isObjectValue(rawContext) && rawContext !== null ? localCorrectiveWorkContexts.get(rawContext) : undefined,
    );
    readStableRuntimeConfig(root, configDigest);

    return {
      current,
      currentProject,
      operation: operation!,
      workItem: freezeJsonValue(workItem),
      workflowId: selected.workflow_id,
      workContext: reboundWorkContext,
    };
  };

  workflowPreparers.set(capability, async (request) => {
    return serializeState(async () => {
      const resolved = await resolve(request);
      pinContext(resolved.workContext);

      return freezeJsonValue({
        workItem: resolved.workItem,
        workItemDigest: canonicalJsonDigest(resolved.workItem),
        workflowId: resolved.workflowId,
        workContextDigest: workContextAuthorityDigest(resolved.workContext),
      });
    });
  });

  function requireCurrentAttempt(
    receipt: WorkflowAttemptReceipt,
    permit: WorkExecutionContext['permit'],
    message: string,
  ) {
    requireCondition(
      receipt.attempt.reconciliation !== null ||
        permit.checkpoint_revision > receipt.workVersion.revision ||
        (permit.checkpoint_revision === receipt.workVersion.revision &&
          permit.checkpoint_digest === receipt.workVersion.digest),
      message,
    );
  }

  function resolveAssignmentPolicy(
    request: WorkflowAssignmentRequest,
    { current, workItem }: Awaited<ReturnType<typeof resolve>>,
  ) {
    const team = current.teams[request.teamId];
    const workflow = current.workflows[request.workflowId];
    requireCondition(
      Boolean(team?.enabled && workflow) &&
        current.orchestration.mastra.workflow_allowlist.includes(request.workflowId),
      'workflow is not permitted',
    );
    const stage = workflow!.stages.find((entry) => entry.id === request.stageId);
    const assignment = stage?.assignments[request.assignmentIndex];
    requireCondition(stage !== undefined && assignment !== undefined, 'workflow assignment is not configured');
    requireCondition(
      (team!.stage_overrides[stage!.id] ?? team!.roles[assignment!.role]) === assignment!.profile,
      'workflow assignment profile binding is invalid',
    );

    for (const risks of [stage!.risk_flags, assignment!.risk_flags])
      requireCondition(
        !risks || risks.some((risk) => workItem.risk_flags.includes(risk)),
        'workflow assignment risk binding is invalid',
      );
    const profile = current.agents.profiles[assignment!.profile]!;
    const toolPolicy = current.agents.tool_policies[profile.tools_policy]!;

    return { stage: stage!, assignment: assignment!, profile, toolPolicy };
  }

  const resolveApprovalAction = (
    { stage, profile, toolPolicy }: ReturnType<typeof resolveAssignmentPolicy>,
    current: Awaited<ReturnType<typeof resolve>>['current'],
  ) => {
    const protectedAction: WorkflowApprovalAction | null =
      profile.mutation_scope === 'repository_source'
        ? 'source.write'
        : stage.kind === 'deliver' && toolPolicy.allowed_tools.includes('delivery.execute')
          ? 'delivery.execute'
          : null;

    const approvalAction =
      protectedAction !== null &&
      current.orchestration.mastra.hitl.enabled &&
      current.orchestration.mastra.hitl.approval_required_for.includes(protectedAction)
        ? protectedAction
        : null;

    if (approvalAction !== null)
      for (const method of [
        'claimWorkflowAssignmentWithApproval',
        'beginWorkflowAttemptEffect',
        'completeWorkflowAttemptWithApproval',
        'abortUnstartedWorkflowAttempt',
      ] as const)
        requireCondition(
          isFunctionValue(attempts[method]),
          'trusted host atomic workflow approval service is required',
        );

    return approvalAction;
  };

  const reserveAssignment = async (request: WorkflowAssignmentRequest): Promise<WorkflowSessionReservation> =>
    serializeState(async () => {
      requireWorkflowAssignmentRequest(request);

      const resolved = await resolve(request, request.stageId, request.assignmentIndex);
      const { current, currentProject, operation, workItem, workflowId, workContext } = resolved;

      requireCondition(workflowId === request.workflowId, 'workflow work item route binding is invalid');
      requireCondition(
        canonicalJsonDigest(workItem) === request.workItemDigest,
        'workflow work item changed after preparation',
      );
      requireCondition(
        workContextAuthorityDigest(workContext) === request.workContextDigest,
        'workflow work context binding is stale',
      );
      const policy = resolveAssignmentPolicy(request, resolved);
      const { stage, assignment, profile } = policy;
      const approvalAction = resolveApprovalAction(policy, current);
      const roleInstruction = current.agents.role_instructions[assignment!.role];
      requireCondition(roleInstruction !== undefined, 'workflow role instruction is not configured');
      const roleInstructionDigest = canonicalJsonDigest(roleInstruction);

      if (profile.mutation_scope === 'repository_source') {
        requireTrustedHostOperation(authentication, 'runtime.write');
        requireCondition(
          workContext.binding.implementation_paths.length > 0,
          'source-writing assignment requires owned implementation paths',
        );
      }

      pinContext(workContext);

      const invocation = freezeJsonValue({
        operation: operation!,
        authentication,
        configDigest,
        project: currentProject,
        teamId: request.teamId,
        workflowId: request.workflowId,
        stage: stage!,
        assignment: assignment!,
        assignmentIndex: request.assignmentIndex,
        profile,
        roleInstruction: roleInstruction!,
        roleInstructionDigest,
        riskFlags: workItem.risk_flags,
        workItem,
        workContext,
        input: request.input,
      });

      readStableRuntimeConfig(root, configDigest);

      const requestDigest = canonicalJsonDigest({
        binding: workContext.binding,
        operation_digest: canonicalJsonDigest(operation!),
        stage_id: stage!.id,
        assignment_index: request.assignmentIndex,
        role_instruction_digest: roleInstructionDigest,
        input: request.input,
      });

      const authorization =
        approvalAction === null
          ? null
          : await attempts.claimWorkflowAssignmentWithApproval!(invocation, requestDigest, approvalAction);

      const claimed = authorization?.receipt ?? (await attempts.claimWorkflowAssignment(invocation, requestDigest));

      return withWorkflowFailureCleanup(
        async () => {
          const receipt = validateAttemptReceipt(claimed, invocation, requestDigest, attempts.reconciliationPrincipal);

          if (authorization !== null)
            requireCondition(
              receipt.attempt.status === 'completed'
                ? authorization.approval === null
                : authorization.approval?.status === 'reserved',
              'workflow approval reservation receipt invalid',
            );
          const currentContext = await resolve(request, request.stageId, request.assignmentIndex);
          requireCurrentAttempt(
            receipt,
            currentContext.workContext.permit,
            'workflow attempt work version is not current',
          );

          const reservation: WorkflowSessionReservation = {
            schema: 'WorkflowSessionReservation/v1',
            request,
            invocation,
            receipt,
            requestDigest,
            approvalAction,
            authorization,
          };

          parseWorkflowSessionReservationData(reservation);

          return freezeJsonValue(reservation);
        },
        async () => {
          if (authorization?.approval?.status === 'reserved')
            await attempts.abortUnstartedWorkflowAttempt!(authorization);
          else if (authorization === null && claimed.attempt.status === 'started')
            await attempts.abortUnstartedWorkflowAttempt(claimed);
        },
        'Workflow reservation validation and abort failed',
      );
    });

  workflowSessionReservers.set(capability, async (request) => {
    const reserved = await reserveAssignment(request);
    requireCondition(
      reserved.receipt.attempt.status === 'started',
      'workflow session action was already completed or requires reconciliation',
    );

    if (reserved.approvalAction === null) return reserved;

    const entryAcknowledgement = await withWorkflowFailureCleanup(
      () =>
        serializeState(async () => {
          const fresh = await resolve(request, request.stageId, request.assignmentIndex);
          requireCondition(
            canonicalJsonDigest(fresh.workItem) === request.workItemDigest &&
              workContextAuthorityDigest(fresh.workContext) === request.workContextDigest,
            'workflow approval context changed before native session issue',
          );
          pinContext(fresh.workContext);

          return attempts.beginWorkflowAttemptEffect!(reserved.authorization!);
        }),
      async () => {
        await serializeState(async () => attempts.abortUnstartedWorkflowAttempt!(reserved.authorization!));
      },
      'Workflow effect entry and unstarted abort failed',
    );

    return withWorkflowFailureCleanup(
      async () =>
        freezeJsonValue({
          ...reserved,
          authorization: validateWorkflowApprovalTransition(entryAcknowledgement, reserved.authorization!, 'entry'),
        }),
      () => markUncertain(reserved.receipt, reserved.invocation, reserved.requestDigest),
      'Workflow entry acknowledgement and uncertainty recording failed',
    );
  });

  function requireStartedReservation(reservation: WorkflowSessionReservation) {
    requireCondition(
      reservation.schema === 'WorkflowSessionReservation/v1' &&
        reservation.receipt.attempt.status === 'started' &&
        reservation.request.workItemId === reservation.invocation.workItem.id &&
        reservation.request.workItemDigest === canonicalJsonDigest(reservation.invocation.workItem) &&
        reservation.invocation.stage.id === reservation.request.stageId &&
        reservation.invocation.assignmentIndex === reservation.request.assignmentIndex,
      'workflow native reservation binding is invalid',
    );
  }

  workflowSessionCompleters.set(capability, async (reservation, observed) => {
    requireStartedReservation(reservation);
    validateAttemptReceipt(
      reservation.receipt,
      reservation.invocation,
      reservation.requestDigest,
      attempts.reconciliationPrincipal,
    );

    const fresh = await serializeState(async () =>
      resolve(reservation.request, reservation.request.stageId, reservation.request.assignmentIndex),
    );

    requireCondition(
      canonicalJsonDigest(fresh.workItem) === reservation.request.workItemDigest &&
        workContextAuthorityDigest(fresh.workContext) === reservation.request.workContextDigest,
      'workflow native result context changed',
    );

    const status = isObjectValue(observed) && observed !== null && 'status' in observed ? observed.status : undefined;

    requireCondition(
      status === 'reported_complete' || status === 'reported_failed',
      'workflow native observation status is invalid',
    );

    if (status === 'reported_failed') {
      await markUncertain(reservation.receipt, reservation.invocation, reservation.requestDigest);

      return;
    }

    const invocation = freezeJsonValue({ ...reservation.invocation, attempt: reservation.receipt.attempt });
    await validateResult(invocation, observed);

    const completed =
      reservation.approvalAction === null
        ? await serializeState(async () => attempts.completeWorkflowAttempt(reservation.receipt, observed))
        : validateWorkflowApprovalTransition(
            await serializeState(async () =>
              attempts.completeWorkflowAttemptWithApproval!(reservation.authorization!, observed),
            ),
            reservation.authorization!,
            'completion',
          ).receipt;

    const checked = validateAttemptReceipt(
      completed,
      reservation.invocation,
      reservation.requestDigest,
      attempts.reconciliationPrincipal,
    );

    requireMatchingTerminalAttempt(
      checked,
      reservation.receipt,
      'completed',
      'workflow native completion receipt invalid',
    );
    requireCondition(
      checked.attempt.result_digest === canonicalJsonDigest(observed),
      'workflow native completion receipt invalid',
    );
  });
  workflowExecutors.set(capability, async (request) => {
    const { invocation, receipt, requestDigest, approvalAction, authorization } = await reserveAssignment(request);
    let snapshot: unknown;
    const dispatchedInvocation = freezeJsonValue({ ...invocation, attempt: receipt.attempt });

    if (receipt.attempt.status === 'completed') {
      snapshot = receipt.attempt.result;
    } else {
      requireCondition(receipt.attempt.status === 'started', 'workflow attempt requires reconciliation');
      let entered = false;
      let activeAuthorization = authorization;
      let completed: WorkflowAttemptReceipt;

      try {
        if (approvalAction !== null) {
          await serializeState(async () => {
            const fresh = await resolve(request, request.stageId, request.assignmentIndex);
            requireCondition(
              canonicalJsonDigest(fresh.workItem) === request.workItemDigest &&
                workContextAuthorityDigest(fresh.workContext) === request.workContextDigest,
              'workflow approval context changed before provider dispatch',
            );
            pinContext(fresh.workContext);
          });
          activeAuthorization = await serializeState(async () => attempts.beginWorkflowAttemptEffect!(authorization!));
          entered = true;
          activeAuthorization = validateWorkflowApprovalTransition(activeAuthorization, authorization!, 'entry');
        }

        const output = await dispatch(dispatchedInvocation);
        assertCanonicalJsonValue(output, '$');
        snapshot = freezeJsonValue(JSON.parse(JSON.stringify(output)));
        await validateResult(dispatchedInvocation, snapshot);
        completed = validateAttemptReceipt(
          approvalAction === null
            ? await serializeState(async () => attempts.completeWorkflowAttempt(receipt, snapshot))
            : validateWorkflowApprovalTransition(
                await serializeState(async () =>
                  attempts.completeWorkflowAttemptWithApproval!(activeAuthorization!, snapshot),
                ),
                activeAuthorization!,
                'completion',
              ).receipt,
          invocation,
          requestDigest,
          attempts.reconciliationPrincipal,
        );
      } catch (error) {
        let aborted = false;

        if (approvalAction !== null && !entered)
          try {
            await serializeState(async () => attempts.abortUnstartedWorkflowAttempt!(authorization!));
            aborted = true;
          } catch {
            // The entry marker may have committed before acknowledgement; retain uncertainty.
          }

        if (!aborted)
          await withWorkflowFailureCleanup(
            async () => {
              throw error;
            },
            () => markUncertain(receipt, invocation, requestDigest),
            'Workflow execution and uncertainty recording failed',
          );
        throw error;
      }

      const current = await serializeState(async () => resolve(request, request.stageId, request.assignmentIndex));
      requireCurrentAttempt(completed, current.workContext.permit, 'workflow completion work version is not current');
      requireMatchingTerminalAttempt(completed, receipt, 'completed', 'workflow completion receipt invalid');
      requireCondition(
        completed.attempt.result_digest === canonicalJsonDigest(snapshot),
        'workflow completion receipt invalid',
      );
    }

    if (receipt.attempt.status === 'completed') await validateResult(dispatchedInvocation, snapshot);
    await serializeState(async () => {
      const after = await resolve(request, request.stageId, request.assignmentIndex);
      requireCondition(
        canonicalJsonDigest(after.workItem) === request.workItemDigest,
        'workflow work item changed during assignment',
      );
      pinContext(after.workContext);
    });

    return structuredJsonValue(snapshot);
  });

  return capability;
}

/**
 * Trusted launcher boundary for the packed candidate. It validates the
 * local session context against the current YAML authority, privately issues
 * module-local proofs, and returns only composed capabilities.
 */
export async function createTrustedHostComposition(
  capability: TrustedHostLauncherCapability,
): Promise<TrustedHostComposition> {
  const capabilityObject: object = capability;
  const input = launcherBindingsFromCapability(capability);
  requireCondition(
    !composingTrustedHostLauncherCapabilities.has(capabilityObject),
    'trusted host launcher capability composition is already in progress',
  );
  composingTrustedHostLauncherCapabilities.add(capabilityObject);

  try {
    const authentication = input.authentication;
    const services = input.services;
    const governanceCapability = services.governanceCapability;
    requireCondition(
      governanceCapability !== undefined,
      'trusted host governance capability is required for composition',
    );
    const root = requireAbsoluteRepositoryRoot(authentication.repositoryRoot);
    const config = loadRuntimeConfig(root);
    requireCondition(
      config.config_revision === authentication.configRevision,
      'trusted host configuration revision is stale or forged',
    );
    const project = loadProjectSetContext(root, config, authentication.repositoryId, authentication.projectIds);
    requireCondition(
      authentication.integrationsDigest === project.integrations_digest,
      'trusted host integrations digest does not match the current project context',
    );
    const migrationRebindVerifier = bindMigrationRebindVerifier(authentication, services);
    const bindings = wrapTrustedHostServices(authentication, services, project, governanceCapability);

    const runtimeProof = issueRuntimeKernelHostProof({
      repositoryRoot: root,
      repositoryId: authentication.repositoryId,
      projectIds: [...authentication.projectIds],
      integrationsDigest: authentication.integrationsDigest,
      ...bindings,
    });

    const stagedRuntime = stageRuntimeKernelHostFromProof(runtimeProof);
    let runtimeKernel: RuntimeKernel;
    let deliveryEvidenceAuthority: import('./orchestration/mastra-boundary.js').DeliveryEvidenceAuthority;

    try {
      runtimeKernel = await createRuntimeKernel(root, stagedRuntime.host);
      const { createDeliveryEvidenceAuthority } = await import('./orchestration/mastra-boundary.js');
      deliveryEvidenceAuthority = createDeliveryEvidenceAuthority(stagedRuntime.host);
    } catch (error) {
      discardStagedRuntimeKernelHost(stagedRuntime.proof, stagedRuntime.host);
      throw error;
    }

    discardStagedRuntimeKernelHost(stagedRuntime.proof, stagedRuntime.host);
    const restrictedRuntimeKernel = restrictTrustedRuntimeKernel(runtimeKernel, authentication);
    let workflowHostCapability: WorkflowHostCapability | null = null;

    if (trustedHostPermitted(authentication, 'workflow')) {
      const workflowStoreId = deriveTrustedWorkflowStoreId(authentication, project, config);
      const workflowProof = issueWorkflowHostProof(root, authentication.principal, workflowStoreId);
      workflowHostCapability = await createFileWorkflowHostCapabilityWithProof(
        workflowProof,
        services.governanceCapability,
      );
    }

    trustedHostLauncherCapabilities.delete(capabilityObject);
    trustedHostLauncherBindings.delete(capabilityObject);

    return Object.freeze({
      schema: 'TrustedHostComposition/v1' as const,
      authentication: Object.freeze({
        repositoryRoot: root,
        repositoryId: authentication.repositoryId,
        projectIds: [...authentication.projectIds],
        integrationsDigest: authentication.integrationsDigest,
        principal: authentication.principal,
        configRevision: authentication.configRevision,
        permittedOperations: Object.freeze([...authentication.permittedOperations]),
      }),
      runtimeKernel: restrictedRuntimeKernel,
      workflowHostCapability,
      workflowExecutionCapability: issueWorkflowExecutionCapability(authentication, services, config, project),
      migrationRebindVerifier,
      deliveryEvidenceAuthority,
    });
  } finally {
    composingTrustedHostLauncherCapabilities.delete(capabilityObject);
  }
}
