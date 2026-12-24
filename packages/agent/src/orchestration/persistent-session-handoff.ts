import { lazyValidator } from '../contracts/schema-registry.js';
import { isCurrentLocalSourceAuthorizationReference } from './local-source-authorization-reference.js';

export { validateResearchJournalItem } from './mastra-session-ledger-codec.js';

import { canonicalJsonAtDepth, canonicalJsonComponents, isPlainRecord } from '../contracts/canonical-json-core.js';
import { qualifiedRuntimeCodeHistoryJson } from './qualified-runtime-code-continuation.js';
import { Database } from 'bun:sqlite';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { sessionHandoffDatabasePath, sessionHandoffDatabaseRelativePath } from '../config/project-paths.js';

import { workflowWorkItemSchema } from './workflow-session-reservation-contract.js';
import { z } from 'zod';

export { sessionHandoffDatabasePath } from '../config/project-paths.js';

import stateSchema from '../../schemas/persistent-session-handoff-state.v1.schema.json' with { type: 'json' };
import {
  capturedRuntimeConfigurationBinding,
  loadRuntimeConfig,
  runtimeConfigDigest,
  type AgentRuntimeConfig,
  type WorkItemSelection,
} from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import {
  closeWorkspaceDatabaseWithAdmission,
  observeMissingWorkspaceDatabase,
  openAdmittedWorkspaceDatabase,
} from '../config/storage-read-admission.js';

import { finishWorkspaceDatabaseClose } from '../config/workspace-database-raw.js';
import { canonicalJson, canonicalJsonDigest, freezeJsonValue } from '../contracts/public-ingress.js';
import {
  decodeWorkspaceSqlPayload,
  snapshotWorkspaceSqlProjection,
  boundedWorkspacePayloadProjection,
} from '../config/host-persisted-row.js';
import {
  HostStateStore,
  openHostStateDatabase,
  type WorkflowAttemptApprovalRequest,
  type StateVersion,
  type WorkIdentity,
} from '../host-state.js';
import { loadProjectSetContext } from '../config/project-context.js';
import { createHistoricalCorrectiveSuccessorVerifier } from './historical-corrective-rebind.js';

import { deriveWorkspaceId } from '../workspace-identity.js';
import { captureRuntimeInitializationAuthority } from '../runtime-initialization.js';
import {
  advanceSessionWorkflowHandoffFromConfig,
  prepareSessionWorkflowHandoffFromConfig,
  validateSessionAgentOutcome,
  validateSessionWorkflowHandoffFromConfig,
  sessionReportsCanShareInvocation,
  type SessionAgentOutcome,
  type SessionHandoffContext,
  type SessionWorkflowHandoff,
} from './session-handoff.js';

import {
  createLocalSourceWriteApprovalVerifier,
  readLocalSourceWriteAuthorization,
} from './local-source-authorization.js';
import { createLocalSessionReconciliationVerifier } from './local-session-reconciliation.js';
import { readAdmittedSessionExecutionContext, openAdmittedSessionExecution } from './admitted-session-execution.js';
import {
  buildAdmittedDevelopmentPacket,
  readInitialSourceContinuationLineageView,
  type InitialSourceContinuationLineageView,
} from './admitted-development-packet.js';
import { configuredFrontierRecoveryViewDigest } from './failed-prewriter-transition.js';
import { initialSourceContinuationRecord } from './initial-source-continuation.js';
import type { TrustedProjectIdentity } from '../contracts/public-ingress.js';
import {
  type SourceWritePreflightContext,
  type TaskSourceMutationPolicyContext,
  type TaskSourceMutationPolicyRequest,
  type TaskSourcePreparedOperationBinding,
} from './source-preflight-operations.js';

import { MastraSessionLedger, requireState } from './mastra-session-ledger.js';
import { sameJson } from './completed-source-journal.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';

export { MastraSessionLedger, mastraLedgerStatus, mayShareReadonlySessionInvocation } from './mastra-session-ledger.js';

export type {
  MastraLedgerItem,
  MastraSessionLedgerState,
  MastraSessionLedgerSnapshot,
  SynthesisObservationCorrectionPlan,
} from './mastra-session-ledger.js';

import { SHA256_HEX } from '../contracts/check-primitives.js';

interface Issuance {
  readonly action_id: string;
  readonly issue_id: string;
  readonly operator_run_id: string;
  readonly report: SessionAgentOutcome | null;
}

const sessionValidators = new Ajv2020({
  strict: true,
  allErrors: true,
});

const validSessionState = lazyValidator(() => sessionValidators.compile<PersistentSessionHandoffState>(stateSchema));

export interface PersistentSessionHandoffState {
  readonly schema: 'PersistentSessionHandoffState/v1';
  readonly workspace_id: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly handoff: SessionWorkflowHandoff;
  readonly issuances: readonly Issuance[];
}

export interface PersistentSessionSnapshot {
  readonly version: StateVersion;
  readonly state: PersistentSessionHandoffState;
  readonly resume_status: 'ready' | 'issued_outcome_uncertain' | 'blocked' | 'all_reports_collected';
}

function parsePolicyWorkItem(value: unknown) {
  return workflowWorkItemSchema
    .extend({
      id: z.string(),
      provider: z.string(),
      provider_type: z.string(),
      project_id: z.string(),
      risk_flags: z.array(z.string()),
      labels: z.array(z.string()),
    })
    .passthrough()
    .safeParse(value);
}

function hasNodeErrorCode(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function resumeStatus(state: PersistentSessionHandoffState): PersistentSessionSnapshot['resume_status'] {
  if (state.issuances.some((item) => item.report === null)) return 'issued_outcome_uncertain';

  if (state.handoff.status === 'blocked') return 'blocked';

  if (state.handoff.status === 'all_reports_collected') return 'all_reports_collected';

  return 'ready';
}

function sourcePreflightContinuation(store: HostStateStore, identity: WorkIdentity, attempt: number) {
  const configured = store.readConfiguredFrontierRecoveryView(identity, attempt);

  const initial: InitialSourceContinuationLineageView | null = readInitialSourceContinuationLineageView(
    store,
    identity,
    attempt,
  );

  requireState(!(configured && initial), 'multiple Host Source continuation records are ambiguous');

  return initial ?? configured;
}

function sourcePreflightContinuationHistory(view: InitialSourceContinuationLineageView) {
  const continuationHistory: Pick<
    InitialSourceContinuationLineageView,
    'runtimeCodeContinuations' | 'bindingCheckpoint'
  > = {};

  if (view.runtimeCodeContinuations)
    Object.assign(continuationHistory, { runtimeCodeContinuations: view.runtimeCodeContinuations });

  if (view.bindingCheckpoint) Object.assign(continuationHistory, { bindingCheckpoint: view.bindingCheckpoint });

  return continuationHistory;
}

function sourcePreflightContinuationDigest(view: ReturnType<typeof sourcePreflightContinuation>): string {
  if (view === null) return canonicalJsonDigest(null);

  if ('receipt' in view) {
    const payload = canonicalJsonComponents(
      {
        initialReceipt: initialSourceContinuationRecord(view.receipt).digest,
        frontierCodeRebind: view.frontierCodeRebind?.record_digest ?? null,
        completedSourceReportRecovery: view.completedSourceReportRecovery?.record_digest ?? null,
        ...sourcePreflightContinuationHistory(view),
      },
      0,
      (value, depth, key) =>
        key === 'runtimeCodeContinuations'
          ? qualifiedRuntimeCodeHistoryJson(value, depth)
          : canonicalJsonAtDepth(value, depth),
    );

    return createHash('sha256').update(payload).digest('hex');
  }

  return configuredFrontierRecoveryViewDigest(view);
}

function sourceWritePreflightResolver(
  repositoryRoot: string,
  getStore: () => HostStateStore,
  getLedger: () => MastraSessionLedger,
): (
  request: WorkflowAttemptApprovalRequest,
  hostSnapshot: import('../host-state.js').HostStateSnapshot,
) => Promise<SourceWritePreflightContext | null> {
  const readEvidence = (request: WorkflowAttemptApprovalRequest) => {
    const store = getStore(),
      workId = request.identity.work_id,
      hostSnapshot = store.readHostStateSnapshot(request.identity),
      work = hostSnapshot.work;

    if (
      !work ||
      work.binding.lifecycle_work_id !== workId ||
      work.binding.repository_id !== request.identity.repository_id ||
      canonicalJsonDigest(work.binding.project_ids) !== canonicalJsonDigest(request.identity.project_ids) ||
      canonicalJsonDigest(work.binding.integrations_digest) !==
        canonicalJsonDigest(request.identity.integrations_digest) ||
      request.config_digest !== work.binding.config_digest ||
      request.workflow_id !== work.binding.workflow_id
    )
      throw new Error('Source preflight Host identity or workflow differs from the current Work');
    const projectId = work.binding.project_ids.length === 1 ? work.binding.project_ids[0]! : null;

    if (!projectId) throw new Error('Source preflight requires the admitted single-project session');
    const admitted = readAdmittedSessionExecutionContext(repositoryRoot, store, projectId, workId);

    if (canonicalJsonDigest(admitted.identity) !== canonicalJsonDigest(request.identity))
      throw new Error('Source preflight admitted identity differs from the Host request');

    const config = loadRuntimeConfig(repositoryRoot),
      projectContext = loadProjectSetContext(
        repositoryRoot,
        config,
        request.identity.repository_id,
        request.identity.project_ids,
      ),
      journal = getLedger().currentSnapshot(workId);

    if (!journal || journal.state.work_id !== workId)
      throw new Error('Source preflight requires the current same-thread Host journal');
    // Ledger admission and the packet builder validate base/engine binding and
    // current corrective authority. Preserve those checks without another read.

    const access = requireSafeRepositoryAccess(repositoryRoot);
    const admittedWorkItem = parsePolicyWorkItem(admitted.workItem);
    const workItem = admittedWorkItem.success ? admittedWorkItem.data : null;

    if (
      !workItem ||
      workItem.schema !== 'WorkItem/v1' ||
      workItem.id !== workId ||
      canonicalJsonDigest(admitted.workItem) !== work.binding.work_item_digest
    )
      throw new Error('Source preflight admitted work item differs from Host');

    const selection: WorkItemSelection = {
      team: work.binding.team_id,
      kind: workItem.canonical_kind,
      intent: workItem.intent,
      project: workItem.project_id,
      risk_flags: [...workItem.risk_flags],
      labels: [...workItem.labels],
    };

    const {
      packet: taskPacket,
      planningJournal: planning,
      scopeBytes,
      acceptanceBytes,
    } = buildAdmittedDevelopmentPacket(
      {
        repositoryRoot,
        config,
        host: hostSnapshot,
        sourceStore: store,
        ledger: journal,
        workItem,
        selection,
        configuredContext: null,
      },
      'capture',
    );

    const planningJournal = journal.state.corrective_execution ? planning : null;

    const preparationKinds = new Set([
      'source_plan',
      'platform_knowledge',
      'implementation_policy',
      'change_impact_pre',
      'documentation_validation',
    ]);

    const preparations = work.lifecycle.references
      .filter(
        (reference) =>
          preparationKinds.has(reference.kind) &&
          reference.artifact_schema === 'LifecyclePreparationObservation/v1' &&
          reference.disposition === 'current',
      )
      .map((reference) => ({
        reference,
        bytes: access.readBytes(reference.path, 'source preflight lifecycle preparation'),
      }));

    const localAuthorizations = work.lifecycle.references.filter((reference) =>
      isCurrentLocalSourceAuthorizationReference(reference),
    );

    if (localAuthorizations.length !== 1)
      throw new Error('Source preflight requires one current local scoped human authorization');
    const localAuthorization = readLocalSourceWriteAuthorization(repositoryRoot, localAuthorizations[0]!.path);

    if (localAuthorization.sha256 !== localAuthorizations[0]!.sha256)
      throw new Error('Source preflight local human authorization changed');

    const stage = config.workflows[request.workflow_id]?.stages.find((candidate) => candidate.id === request.stage_id),
      assignment = stage?.assignments[request.assignment_index];

    if (!assignment) throw new Error('Source preflight Host assignment is not configured');

    const continuation = sourcePreflightContinuation(store, request.identity, journal.state.attempt),
      successorReceipt = store.readHistoricalCorrectiveSuccessor(request.identity, journal.state.attempt);

    requireState(!(successorReceipt && continuation), 'multiple Host Source continuation records are ambiguous');

    const stable = {
      hostSnapshot,
      journal,
      planningJournal,
      config,
      projectContext,
      workItem,
      taskPacket,
      scopeBytes,
      acceptanceBytes,
      continuation,
      successorReceipt,
      preparations,
      localAuthorizationSha256: localAuthorization.sha256,
      projectId,
    };

    return { ...stable, assignmentRole: assignment.role };
  };

  return async (request, suppliedHostSnapshot) => {
    const initial = readEvidence(request);

    if (canonicalJsonDigest(initial.hostSnapshot) !== canonicalJsonDigest(suppliedHostSnapshot))
      throw new Error('Source preflight received a stale Host snapshot');

    const store = getStore(),
      execution = await openAdmittedSessionExecution(
        repositoryRoot,
        store,
        initial.projectId,
        request.identity.work_id,
      ),
      authentication = execution.composition.authentication,
      workflowHostCapability = execution.composition.workflowHostCapability;

    if (
      workflowHostCapability === null ||
      authentication.repositoryRoot !== repositoryRoot ||
      authentication.repositoryId !== request.identity.repository_id ||
      canonicalJsonDigest(authentication.projectIds) !== canonicalJsonDigest(request.identity.project_ids) ||
      authentication.principal !==
        'local-session:' + canonicalJsonDigest(initial.hostSnapshot.work!.lease!.thread_id) ||
      !authentication.permittedOperations.includes('runtime.write')
    )
      throw new Error('Source preflight trusted local workflow capability is unavailable');

    const trustedIdentity: TrustedProjectIdentity = {
      schema: 'TrustedProjectIdentity/v1',
      source: 'authenticated-context',
      principal: authentication.principal,
      role: initial.assignmentRole,
      tenant: initial.projectContext.repository_id,
      project: initial.projectId,
      registry_hash: initial.projectContext.registry_hash,
    };

    const assertCurrent = async (): Promise<void> => {
      const current = readEvidence(request);

      if (
        canonicalJsonDigest(current.hostSnapshot) !== canonicalJsonDigest(initial.hostSnapshot) ||
        [canonicalJsonDigest(current.journal), canonicalJsonDigest(current.planningJournal)].join(':') !==
          [canonicalJsonDigest(initial.journal), canonicalJsonDigest(initial.planningJournal)].join(':') ||
        runtimeConfigDigest(current.config) !== runtimeConfigDigest(initial.config) ||
        canonicalJsonDigest(current.projectContext) !== canonicalJsonDigest(initial.projectContext) ||
        canonicalJsonDigest(current.taskPacket) !== canonicalJsonDigest(initial.taskPacket) ||
        sourcePreflightContinuationDigest(current.continuation) !==
          sourcePreflightContinuationDigest(initial.continuation) ||
        canonicalJsonDigest(current.successorReceipt ?? null) !==
          canonicalJsonDigest(initial.successorReceipt ?? null) ||
        !current.scopeBytes.equals(initial.scopeBytes) ||
        !current.acceptanceBytes.equals(initial.acceptanceBytes) ||
        canonicalJsonDigest(
          current.preparations.map(({ reference, bytes }) => ({
            reference,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          })),
        ) !==
          canonicalJsonDigest(
            initial.preparations.map(({ reference, bytes }) => ({
              reference,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            })),
          ) ||
        current.localAuthorizationSha256 !== initial.localAuthorizationSha256
      )
        throw new Error('Source preflight inputs changed during configured policy evaluation');
    };

    return {
      request,
      hostSnapshot: initial.hostSnapshot,
      journal: initial.journal,
      planningJournal: initial.planningJournal,
      config: initial.config,
      projectContext: initial.projectContext,
      trustedIdentity,
      taskPacket: initial.taskPacket,
      scopeBytes: initial.scopeBytes,
      acceptanceBytes: initial.acceptanceBytes,
      continuation: initial.continuation,
      successorReceipt: initial.successorReceipt,
      preparations: initial.preparations,
      workflowHostCapability,
      assertCurrent,
    };
  };
}

/** Build the trusted evidence for the Host-only TaskSource create issuer. */
function taskSourceMutationPolicyResolver(
  repositoryRoot: string,
  getStore: () => HostStateStore,
  getLedger: () => MastraSessionLedger,
): (input: {
  readonly request: TaskSourceMutationPolicyRequest;
  readonly operation: Readonly<Record<string, unknown>>;
  readonly stateVersion: StateVersion;
  readonly hostSnapshot: import('../host-state.js').HostStateSnapshot;
}) => Promise<import('./source-preflight-operations.js').TaskSourceMutationPolicyDecision> {
  const readEvidence = (request: TaskSourceMutationPolicyRequest, expectedIdentity: WorkIdentity, attempt: number) => {
    const store = getStore(),
      hostSnapshot = store.readHostStateSnapshot(expectedIdentity);

    const work = hostSnapshot.work;
    requireState(
      work !== null &&
        work.binding.lifecycle_work_id === request.work_id &&
        work.binding.config_digest === request.config_digest &&
        work.lease?.thread_id === request.thread_id &&
        canonicalJsonDigest(work.lease) === canonicalJsonDigest(request.lease),
      'task-source policy Host identity or lease differs',
    );
    const projectId = work.binding.project_ids.length === 1 ? work.binding.project_ids[0]! : null;
    requireState(projectId !== null && projectId !== '', 'task-source policy requires one admitted project');
    const admitted = readAdmittedSessionExecutionContext(repositoryRoot, store, projectId, request.work_id);

    const config = loadRuntimeConfig(repositoryRoot),
      projectContext = loadProjectSetContext(
        repositoryRoot,
        config,
        work.binding.repository_id,
        work.binding.project_ids,
      ),
      journal = getLedger().currentSnapshot(request.work_id);

    requireState(
      journal !== null &&
        journal.state.work_id === request.work_id &&
        journal.state.attempt === attempt &&
        request.scope_digest === work.binding.work_source_revision,
      'task-source policy requires the current Host journal',
    );

    const access = requireSafeRepositoryAccess(repositoryRoot);
    const admittedWorkItem = parsePolicyWorkItem(admitted.workItem);
    const workItem = admittedWorkItem.success ? admittedWorkItem.data : null;

    requireState(
      workItem?.schema === 'WorkItem/v1' &&
        workItem.id === request.work_id &&
        canonicalJsonDigest(admitted.workItem) === work.binding.work_item_digest,
      'task-source policy work item differs from Host',
    );

    const selection: WorkItemSelection = {
      team: work.binding.team_id,
      kind: workItem.canonical_kind,
      intent: workItem.intent,
      project: workItem.project_id,
      risk_flags: [...workItem.risk_flags],
      labels: [...workItem.labels],
    };

    const {
      packet: taskPacket,
      planningJournal: planning,
      scopeBytes,
      acceptanceBytes,
    } = buildAdmittedDevelopmentPacket(
      {
        repositoryRoot,
        config,
        host: hostSnapshot,
        sourceStore: store,
        ledger: journal,
        workItem,
        selection,
        configuredContext: null,
      },
      'capture',
    );

    const planningJournal = journal.state.corrective_execution ? planning : null;

    const preparationKinds = new Set([
      'source_plan',
      'platform_knowledge',
      'implementation_policy',
      'change_impact_pre',
      'documentation_validation',
    ]);

    const preparations = work.lifecycle.references
      .filter(
        (reference) =>
          preparationKinds.has(reference.kind) &&
          reference.artifact_schema === 'LifecyclePreparationObservation/v1' &&
          reference.disposition === 'current',
      )
      .map((reference) => ({ reference, bytes: access.readBytes(reference.path, 'task-source policy preparation') }));

    const authorizationReferences = work.lifecycle.references.filter((reference) =>
      isCurrentLocalSourceAuthorizationReference(reference),
    );

    requireState(
      authorizationReferences.length === 1,
      'task-source policy requires one current scoped Source authorization',
    );

    const sourceAuthorizationReference = authorizationReferences[0]!,
      sourceAuthorization = readLocalSourceWriteAuthorization(repositoryRoot, sourceAuthorizationReference.path),
      stageId = sourceAuthorization.authorization.stage_ids[0],
      stage = config.workflows[work.binding.workflow_id]?.stages.find((candidate) => candidate.id === stageId),
      assignment = stage?.assignments.find(
        (candidate) => config.agents.profiles[candidate.profile]?.mutation_scope === 'repository_source',
      );

    requireState(
      sourceAuthorization.sha256 === sourceAuthorizationReference.sha256 && assignment !== undefined,
      'task-source policy current Source authorization or assignment is invalid',
    );

    const continuation = sourcePreflightContinuation(store, expectedIdentity, journal.state.attempt),
      successorReceipt = store.readHistoricalCorrectiveSuccessor(expectedIdentity, journal.state.attempt);

    requireState(!(successorReceipt && continuation), 'multiple Host Source continuation records are ambiguous');

    return {
      hostSnapshot,
      journal,
      planningJournal,
      config,
      projectContext,
      workItem,
      taskPacket,
      scopeBytes,
      acceptanceBytes,
      preparations,
      continuation,
      successorReceipt,
      sourceAuthorizationReference,
      sourceAuthorization: sourceAuthorization.authorization,
      sourceAuthorizationSha256: sourceAuthorization.sha256,
      assignmentRole: assignment.role,
      projectId,
    };
  };

  return async ({ request, operation, stateVersion, hostSnapshot }) => {
    const originalRequest = isPlainRecord(operation.request) ? operation.request : null;
    const attempt = originalRequest?.attempt;
    requireState(
      isNumberValue(attempt) && Number.isSafeInteger(attempt) && attempt > 0,
      'task-source prepared operation attempt is invalid',
    );

    const identity: WorkIdentity = {
      repository_id: hostSnapshot.work!.binding.repository_id,
      project_ids: hostSnapshot.work!.binding.project_ids,
      integrations_digest: hostSnapshot.work!.binding.integrations_digest,
      work_id: request.work_id,
    };

    const initial = readEvidence(request, identity, attempt);
    requireState(
      canonicalJsonDigest(initial.hostSnapshot) === canonicalJsonDigest(hostSnapshot),
      'task-source policy received a stale Host snapshot',
    );

    const execution = await openAdmittedSessionExecution(
      repositoryRoot,
      getStore(),
      initial.projectId,
      request.work_id,
    );

    const authentication = execution.composition.authentication,
      workflowHostCapability = execution.composition.workflowHostCapability;

    requireState(
      workflowHostCapability !== null &&
        authentication.repositoryRoot === repositoryRoot &&
        authentication.repositoryId === hostSnapshot.work!.binding.repository_id &&
        canonicalJsonDigest(authentication.projectIds) ===
          canonicalJsonDigest(hostSnapshot.work!.binding.project_ids) &&
        authentication.principal === 'local-session:' + canonicalJsonDigest(request.thread_id) &&
        authentication.permittedOperations.includes('runtime.write'),
      'task-source trusted workflow capability is unavailable',
    );

    const trustedIdentity: TrustedProjectIdentity = {
      schema: 'TrustedProjectIdentity/v1',
      source: 'authenticated-context',
      principal: authentication.principal,
      role: initial.assignmentRole,
      tenant: initial.projectContext.repository_id,
      project: initial.projectId,
      registry_hash: initial.projectContext.registry_hash,
    };

    const preparedOperation: TaskSourcePreparedOperationBinding = {
      operation_id: request.operation_id,
      request_id: request.request_id,
      operation_hash: request.operation_hash,
      work_id: request.work_id,
      thread_id: request.thread_id,
      scope_digest: request.scope_digest,
      config_digest: request.config_digest,
      lease: request.lease,
      branch_ref: request.branch_ref,
      source_root: request.source_root,
      proposed_argv: request.proposed_argv,
    };

    const assertCurrent = async (): Promise<void> => {
      const current = readEvidence(request, identity, attempt);
      requireState(
        canonicalJsonDigest(current.hostSnapshot) === canonicalJsonDigest(initial.hostSnapshot) &&
          [canonicalJsonDigest(current.journal), canonicalJsonDigest(current.planningJournal)].join(':') ===
            [canonicalJsonDigest(initial.journal), canonicalJsonDigest(initial.planningJournal)].join(':') &&
          runtimeConfigDigest(current.config) === runtimeConfigDigest(initial.config) &&
          canonicalJsonDigest(current.projectContext) === canonicalJsonDigest(initial.projectContext) &&
          canonicalJsonDigest(current.taskPacket) === canonicalJsonDigest(initial.taskPacket) &&
          sourcePreflightContinuationDigest(current.continuation) ===
            sourcePreflightContinuationDigest(initial.continuation) &&
          current.scopeBytes.equals(initial.scopeBytes) &&
          current.acceptanceBytes.equals(initial.acceptanceBytes) &&
          canonicalJsonDigest(
            current.preparations.map(({ reference, bytes }) => ({
              reference,
              digest: createHash('sha256').update(bytes).digest('hex'),
            })),
          ) ===
            canonicalJsonDigest(
              initial.preparations.map(({ reference, bytes }) => ({
                reference,
                digest: createHash('sha256').update(bytes).digest('hex'),
              })),
            ) &&
          canonicalJsonDigest(current.successorReceipt ?? null) ===
            canonicalJsonDigest(initial.successorReceipt ?? null) &&
          current.sourceAuthorizationSha256 === initial.sourceAuthorizationSha256,
        'task-source policy inputs changed during asynchronous evaluation',
      );
      const stored = getStore().readHostStateSnapshot(identity);
      requireState(
        canonicalJsonDigest(stored) === canonicalJsonDigest(hostSnapshot),
        'task-source Host compare-and-swap changed during policy evaluation',
      );
    };

    const context: TaskSourceMutationPolicyContext = {
      repositoryRoot,
      taskSourceRequest: request,
      preparedOperation,
      preparedStateVersion: stateVersion,
      sourceAuthorizationReference: initial.sourceAuthorizationReference,
      sourceAuthorization: initial.sourceAuthorization,
      hostSnapshot: initial.hostSnapshot,
      journal: initial.journal,
      planningJournal: initial.planningJournal,
      config: initial.config,
      projectContext: initial.projectContext,
      trustedIdentity,
      taskPacket: initial.taskPacket,
      scopeBytes: initial.scopeBytes,
      acceptanceBytes: initial.acceptanceBytes,
      continuation: initial.continuation,
      successorReceipt: initial.successorReceipt,
      preparations: initial.preparations,
      workflowHostCapability,
      assertCurrent,
    };

    const { evaluateTaskSourceMutationPolicy } = await import('./source-preflight-operations.js');
    await assertCurrent();

    return evaluateTaskSourceMutationPolicy({ repositoryRoot, request, context });
  };
}

/** Bind exact selected source and initialization receipt before entering Host admission. */
export function configuredHostPreOpenValidator(repositoryRoot: string, config: AgentRuntimeConfig): () => undefined {
  const binding = capturedRuntimeConfigurationBinding(config);
  const { authority, bytes: receiptBytes } = captureRuntimeInitializationAuthority(repositoryRoot, config);
  requireState(
    authority.binding.repository_id === config.repository.repository_id &&
      authority.binding.workspace_id === deriveWorkspaceId(config.repository.repository_id, repositoryRoot) &&
      authority.binding.config_digest === runtimeConfigDigest(config) &&
      canonicalJsonDigest([...authority.binding.project_ids].sort()) ===
        canonicalJsonDigest(config.projects.map((project) => project.project_id).sort()),
    'runtime initialization binding is stale',
  );

  return () => {
    const current = loadRuntimeConfig(repositoryRoot);
    const currentBinding = capturedRuntimeConfigurationBinding(current);
    requireState(
      currentBinding.source === binding.source && currentBinding.source_digest === binding.source_digest,
      'runtime configuration source changed before Host open',
    );
    requireState(
      captureRuntimeInitializationAuthority(repositoryRoot, current).bytes.equals(receiptBytes),
      'runtime initialization receipt changed before Host open',
    );

    return undefined;
  };
}

/** Opens the same configured host SQLite file; no provider or session tool is invoked. */
export function openConfiguredSessionHandoffStore(repositoryRoot: string): PersistentSessionHandoffStore {
  const config = loadRuntimeConfig(repositoryRoot);
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot);
  const access = requireSafeRepositoryAccess(repositoryRoot);
  const validate = configuredHostPreOpenValidator(repositoryRoot, config);
  const databasePath = sessionHandoffDatabasePath(repositoryRoot, config);

  try {
    const stats = lstatSync(databasePath);
    requireState(
      stats.isFile() && !stats.isSymbolicLink() && stats.nlink === 1,
      'session handoff database path is unsafe',
    );
  } catch (error) {
    if (!hasNodeErrorCode(error)) throw error;
  }

  const database = openHostStateDatabase(
    repositoryRoot,
    sessionHandoffDatabaseRelativePath(config),
    workspaceId,
    () => {
      validate();
      access.ensureDirectory(config.control.work_root, 'session handoff state root');

      return undefined;
    },
  );

  try {
    new HostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, repositoryRoot);

    return new PersistentSessionHandoffStore(database, workspaceId, config, repositoryRoot);
  } catch (error) {
    finishWorkspaceDatabaseClose(
      database,
      { ok: false, error },
      closeWorkspaceDatabaseWithAdmission,
      'Session handoff construction and owned database close both failed',
    );
  }
}

/** Current-v1 advisory state; the caller must observe collaboration-tool results itself. */
export class PersistentSessionHandoffStore {
  readonly #database: Database;
  readonly #workspaceId: string;
  readonly #config: AgentRuntimeConfig;
  readonly #repositoryRoot: string | undefined;
  readonly #configDigest: string;
  readonly #operatorRunId = randomUUID();

  constructor(database: Database, workspaceId: string, config: AgentRuntimeConfig, repositoryRoot?: string) {
    requireState(
      database instanceof Database && SHA256_HEX.test(workspaceId),
      'session host database binding is invalid',
    );
    this.#database = database;
    this.#workspaceId = workspaceId;
    this.#config = config;
    this.#repositoryRoot = repositoryRoot;
    this.#configDigest = runtimeConfigDigest(config);
    database.exec('PRAGMA synchronous=FULL');
    database.exec(
      'CREATE TABLE IF NOT EXISTS agent_host_session_handoff (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id, work_id, attempt))',
    );
  }

  close(): void {
    closeWorkspaceDatabaseWithAdmission(this.#database);
  }

  #assertFreshConfig(): void {
    if (this.#repositoryRoot !== undefined)
      requireState(
        runtimeConfigDigest(loadRuntimeConfig(this.#repositoryRoot)) === this.#configDigest,
        'session root configuration changed during attempt',
      );
  }

  #read(workId: string, attempt: number): PersistentSessionSnapshot | null {
    this.#assertFreshConfig();

    const input = this.#database
      .query(
        'SELECT revision,digest,' +
          boundedWorkspacePayloadProjection +
          ' FROM agent_host_session_handoff WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .get(this.#workspaceId, workId, attempt);

    if (!input) return null;

    const row = snapshotWorkspaceSqlProjection(
      input,
      ['revision', 'digest', 'payload', 'raw_payload_bytes'],
      'agent_host_session_handoff',
    );

    const decoded = decodeWorkspaceSqlPayload(
      row.payload,
      row.raw_payload_bytes,
      'agent_host_session_handoff',
      this.#database,
    );

    const state = decoded.value;
    requireState(validSessionState(state), 'session state current-v1 schema is invalid');
    requireState(
      state.schema === 'PersistentSessionHandoffState/v1' &&
        state.workspace_id === this.#workspaceId &&
        state.work_id === workId &&
        state.attempt === attempt,
      'session state identity or schema is invalid',
    );
    requireState(
      JSON.stringify(Object.keys(state).sort()) ===
        JSON.stringify(['schema', 'workspace_id', 'work_id', 'attempt', 'handoff', 'issuances'].sort()),
      'session state fields are invalid',
    );
    requireState(
      isStringValue(row.digest) &&
        isNumberValue(row.revision) &&
        row.digest === canonicalJsonDigest(state) &&
        Number.isSafeInteger(row.revision) &&
        row.revision > 0,
      'session state digest or revision is invalid',
    );
    requireState(
      state.handoff.config_digest === runtimeConfigDigest(this.#config),
      'session configuration changed during attempt',
    );
    validateSessionWorkflowHandoffFromConfig(this.#config, state.handoff);
    requireState(
      state.handoff.context.work_id === workId && state.handoff.context.attempt === attempt,
      'session handoff context differs from state key',
    );
    requireState(
      state.issuances.every(
        (item) =>
          item &&
          isStringValue(item.action_id) &&
          isStringValue(item.issue_id) &&
          isStringValue(item.operator_run_id) &&
          Object.keys(item).sort().join(',') === 'action_id,issue_id,operator_run_id,report' &&
          state.handoff.actions.some((action) => action.action_id === item.action_id),
      ),
      'session issuance fields or action are invalid',
    );
    requireState(
      new Set(state.issuances.map((item) => item.action_id)).size === state.issuances.length &&
        new Set(state.issuances.map((item) => item.issue_id)).size === state.issuances.length,
      'session issuance identities contain duplicates',
    );

    for (const item of state.issuances.filter((entry) => entry.report !== null)) {
      requireState(item.report?.session_result?.issue_id === item.issue_id, 'session issuance report id differs');
      validateSessionAgentOutcome(
        state.handoff,
        state.handoff.actions.find((action) => action.action_id === item.action_id)!,
        item.report!,
      );
    }

    return freezeJsonValue({
      version: { revision: row.revision, digest: row.digest },
      state,
      resume_status: resumeStatus(state),
    });
  }

  resume(workId: string, attempt: number): PersistentSessionSnapshot | null {
    return this.#read(workId, attempt);
  }

  prepare(selection: WorkItemSelection, context: SessionHandoffContext): PersistentSessionSnapshot {
    requireState(!this.#database.inTransaction, 'nested session state transaction is forbidden');

    return this.#database
      .transaction(() => {
        this.#assertFreshConfig();
        const handoff = prepareSessionWorkflowHandoffFromConfig(this.#config, selection, context);

        const state: PersistentSessionHandoffState = {
          schema: 'PersistentSessionHandoffState/v1',
          workspace_id: this.#workspaceId,
          work_id: context.work_id,
          attempt: context.attempt,
          handoff,
          issuances: [],
        };

        const digest = canonicalJsonDigest(state);
        this.#assertFreshConfig();

        const result = this.#database
          .query(
            'INSERT INTO agent_host_session_handoff (workspace_id,work_id,attempt,revision,payload,digest) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING',
          )
          .run(this.#workspaceId, context.work_id, context.attempt, 1, canonicalJson(state), digest);

        requireState(result.changes === 1, 'session attempt already exists');

        return this.#read(context.work_id, context.attempt)!;
      })
      .immediate();
  }

  prepareOrResume(selection: WorkItemSelection, context: SessionHandoffContext) {
    const current = this.resume(context.work_id, context.attempt);

    if (current) {
      this.#assertRequestMatches(current, selection, context);

      return { snapshot: current, created: false };
    }

    try {
      return { snapshot: this.prepare(selection, context), created: true };
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'session attempt already exists') throw error;
      const raced = this.resume(context.work_id, context.attempt);
      requireState(raced !== null, 'session attempt race has no persisted state');
      this.#assertRequestMatches(raced, selection, context);

      return { snapshot: raced, created: false };
    }
  }

  #assertRequestMatches(
    snapshot: PersistentSessionSnapshot,
    selection: WorkItemSelection,
    context: SessionHandoffContext,
  ): void {
    requireState(
      sameJson(snapshot.state.handoff.selection, selection) && sameJson(snapshot.state.handoff.context, context),
      'session attempt request differs from persisted binding',
    );
  }

  #change(
    workId: string,
    attempt: number,
    expected: StateVersion,
    update: (state: PersistentSessionHandoffState) => PersistentSessionHandoffState,
  ): PersistentSessionSnapshot {
    requireState(!this.#database.inTransaction, 'nested session state transaction is forbidden');

    return this.#database
      .transaction(() => {
        this.#assertFreshConfig();
        const current = this.#read(workId, attempt);
        requireState(
          current !== null &&
            current.version.revision === expected.revision &&
            current.version.digest === expected.digest,
          'session state compare-and-swap conflict',
        );
        const next = update(current.state);
        this.#assertFreshConfig();
        const digest = canonicalJsonDigest(next);

        const result = this.#database
          .query(
            'UPDATE agent_host_session_handoff SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
          )
          .run(
            expected.revision + 1,
            canonicalJson(next),
            digest,
            this.#workspaceId,
            workId,
            attempt,
            expected.revision,
            expected.digest,
          );

        requireState(result.changes === 1, 'session state compare-and-swap conflict');

        return this.#read(workId, attempt)!;
      })
      .immediate();
  }

  /** Reserve the complete ready wave durably before any agent tool is called. */
  issueWave(workId: string, attempt: number, expected: StateVersion) {
    const snapshot = this.#change(workId, attempt, expected, (state) => {
      requireState(state.handoff.status === 'awaiting_agent_outcomes', 'session handoff is terminal');
      requireState(state.issuances.length === 0, 'session wave was already issued');
      requireState(state.handoff.actions.length > 0, 'session wave has no actions');
      requireState(
        new Set(state.handoff.actions.map((action) => action.action_id)).size === state.handoff.actions.length,
        'session wave action identities contain duplicates',
      );

      return {
        ...state,
        issuances: state.handoff.actions.map((action) => ({
          action_id: action.action_id,
          issue_id: randomUUID(),
          operator_run_id: this.#operatorRunId,
          report: null,
        })),
      };
    });

    return {
      snapshot,
      issuances: snapshot.state.issuances.map(({ action_id, issue_id }) => ({ action_id, issue_id })),
    };
  }

  /** Persist issuance before the operator calls a built-in agent tool. Never reissues an action. */
  issue(workId: string, attempt: number, expected: StateVersion, actionId: string) {
    const issueId = randomUUID();

    const snapshot = this.#change(workId, attempt, expected, (state) => {
      requireState(state.handoff.status === 'awaiting_agent_outcomes', 'session handoff is terminal');
      requireState(
        state.handoff.actions.some((action) => action.action_id === actionId),
        'session action is not in the current wave',
      );
      requireState(!state.issuances.some((item) => item.action_id === actionId), 'session action was already issued');
      requireState(
        !state.issuances.some((item) => item.report === null && item.operator_run_id !== this.#operatorRunId),
        'issued outcome is uncertain after restart',
      );

      return {
        ...state,
        issuances: [
          ...state.issuances,
          { action_id: actionId, issue_id: issueId, operator_run_id: this.#operatorRunId, report: null },
        ],
      };
    });

    return { snapshot, issue_id: issueId };
  }

  /** Record one observed report. Matching JSON does not authenticate the collaboration tool. */
  report(
    workId: string,
    attempt: number,
    expected: StateVersion,
    outcome: SessionAgentOutcome,
  ): PersistentSessionSnapshot {
    return this.#change(workId, attempt, expected, (state) => {
      const issuance = state.issuances.find((item) => item.action_id === outcome.action_id);
      requireState(
        issuance !== undefined && issuance.report === null && issuance.issue_id === outcome.session_result?.issue_id,
        'session report has no matching open issuance',
      );
      const action = state.handoff.actions.find((item) => item.action_id === outcome.action_id);
      requireState(action !== undefined, 'session report action is not in the current wave');
      validateSessionAgentOutcome(state.handoff, action, outcome);

      const historicalRef = state.handoff.outcomes.some(
        (item) => item.session_result.tool_call_ref === outcome.session_result.tool_call_ref,
      );

      const priorBatchReports = state.issuances.flatMap((entry) =>
        entry.report?.session_result.tool_call_ref === outcome.session_result.tool_call_ref ? [entry.report] : [],
      );

      const priorBatchEntry = state.issuances.find(
        (entry) => entry.report?.session_result.tool_call_ref === outcome.session_result.tool_call_ref,
      );

      const priorBatchAction =
        priorBatchEntry && state.handoff.actions.find((candidate) => candidate.action_id === priorBatchEntry.action_id);

      requireState(
        !historicalRef &&
          (priorBatchReports.length === 0 ||
            (priorBatchReports.length === 1 &&
              priorBatchEntry?.operator_run_id === issuance.operator_run_id &&
              priorBatchAction !== undefined &&
              sessionReportsCanShareInvocation(
                this.#config,
                state.handoff.workflow_id,
                priorBatchAction,
                priorBatchEntry.report!,
                action,
                outcome,
              ))),
        'session tool call reference was replayed outside an allowed configured slot batch',
      );

      const issuances = state.issuances.map((item) =>
        item.action_id === outcome.action_id ? { ...item, report: outcome } : item,
      );

      if (issuances.length < state.handoff.actions.length || issuances.some((item) => item.report === null))
        return { ...state, issuances };

      const reports = state.handoff.actions.map(
        (item) => issuances.find((entry) => entry.action_id === item.action_id)!.report!,
      );

      const handoff = advanceSessionWorkflowHandoffFromConfig(this.#config, state.handoff, reports);

      return { ...state, handoff, issuances: [] };
    });
  }
}

export function openConfiguredMastraSessionLedger(
  repositoryRoot: string,
  inspection: { readonly config: AgentRuntimeConfig },
): MastraSessionLedger | null;
export function openConfiguredMastraSessionLedger(repositoryRoot: string): MastraSessionLedger;
export function openConfiguredMastraSessionLedger(
  repositoryRoot: string,
  inspection?: { readonly config: AgentRuntimeConfig },
): MastraSessionLedger | null {
  const config = inspection?.config ?? loadRuntimeConfig(repositoryRoot);
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot);
  const access = requireSafeRepositoryAccess(repositoryRoot);
  const validate = configuredHostPreOpenValidator(repositoryRoot, config);
  const relative = sessionHandoffDatabaseRelativePath(config);

  if (inspection) {
    if (observeMissingWorkspaceDatabase(repositoryRoot, relative, workspaceId, validate)) return null;
  } else {
    const databasePath = sessionHandoffDatabasePath(repositoryRoot, config);

    try {
      const stats = lstatSync(databasePath);
      requireState(
        stats.isFile() && !stats.isSymbolicLink() && stats.nlink === 1,
        'Mastra session ledger database path is unsafe',
      );
    } catch (error) {
      if (!hasNodeErrorCode(error)) throw error;
    }
  }

  const database = inspection
    ? openAdmittedWorkspaceDatabase(repositoryRoot, relative, workspaceId, true, false, validate, 'existing')
    : openHostStateDatabase(repositoryRoot, relative, workspaceId, () => {
        validate();
        access.ensureDirectory(config.control.work_root, 'Mastra session ledger root');

        return undefined;
      });

  try {
    if (inspection) {
      const host = new HostStateStore(
        database,
        workspaceId,
        undefined,
        undefined,
        undefined,
        undefined,
        repositoryRoot,
        undefined,
        undefined,
        undefined,
        true,
      );

      return new MastraSessionLedger(database, workspaceId, config, repositoryRoot, host, true);
    }

    let hostState!: HostStateStore, ledger!: MastraSessionLedger;

    const approvalVerifier = createLocalSourceWriteApprovalVerifier(
      repositoryRoot,
      () => hostState,
      sourceWritePreflightResolver(
        repositoryRoot,
        () => hostState,
        () => ledger,
      ),
    );

    const reconciliationVerifier = createLocalSessionReconciliationVerifier(repositoryRoot);

    const taskSourceVerifier = {
      verify: taskSourceMutationPolicyResolver(
        repositoryRoot,
        () => hostState,
        () => ledger,
      ),
    };

    const historicalCorrectiveVerifier = createHistoricalCorrectiveSuccessorVerifier(repositoryRoot);
    hostState = new HostStateStore(
      database,
      workspaceId,
      reconciliationVerifier,
      undefined,
      approvalVerifier,
      undefined,
      repositoryRoot,
      undefined,
      taskSourceVerifier,
      undefined,
      false,
      historicalCorrectiveVerifier,
    );
    ledger = new MastraSessionLedger(database, workspaceId, config, repositoryRoot, hostState);

    return ledger;
  } catch (error) {
    finishWorkspaceDatabaseClose(
      database,
      { ok: false, error },
      closeWorkspaceDatabaseWithAdmission,
      'Mastra ledger construction and owned database close both failed',
    );
  }
}
