import { projectConfiguredRuntimeCodeAncestor } from './failed-prewriter-transition.js';
import {
  loadRuntimeConfig,
  readRuntimePackageResourceBytes,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
} from '../config/runtime-config.js';
import { loadProjectSetContext } from '../config/project-context.js';
import { readAdmittedSessionIntakeForWork } from '../config/intake-payload-boundary.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { sameCoordinationStrings } from '../contracts/envelopes.js';
import type {
  HostStateStore,
  TaskSourceWriterReport,
  TaskSourceWriterReportSnapshot,
  WorkIdentity,
  WorkState,
} from '../host-state.js';
import {
  completeWorkflowAssignmentForSession,
  createTrustedLocalSessionComposition,
  requireLiveLocalSessionAdmission,
  type WorkflowSessionReservation,
} from '../runtime-kernel.js';
import { snapshotRuntimePackageSources } from './scoped-source-snapshot.js';
import { resolveTaskSourceFileRoot, type TaskSourceBinding } from './task-source-binding.js';
import { validateConfiguredFrontierReceiptStructure } from './delivered-work-continuation-repair.js';
import { validateInitialSourceContinuationLineage } from './admitted-development-packet.js';
import { validateCompletedSourceReportRecoveryCurrentWorkJoin } from './completed-source-report-recovery.js';
import { isObjectValue } from '../contracts/predicate-primitives.js';
import { sha256Hex } from '../contracts/check-primitives.js';

export { readAdmittedSessionIntakeForWork };

function requireExecution(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Read the one bound current-v1 intake; historical ownership cleanup grants no executable freshness. */
export function readAdmittedSessionIntake(
  repositoryRoot: string,
  store: HostStateStore,
  identity: WorkIdentity,
): { work_item: unknown; runtime_code_paths: string[]; native_session_handle: string } {
  const work = store.readHostStateSnapshot(identity).work;
  requireExecution(work, 'admitted local session work is unavailable');

  return readAdmittedSessionIntakeForWork(repositoryRoot, work);
}

function intakeReference(work: WorkState) {
  return work.artifacts.find(
    (ref) => ref.artifact_id === 'local-session-intake' && ref.schema === 'VidaLocalSessionIntake/v1',
  );
}

function currentRuntimeSchemaDigest(access: ReturnType<typeof runtimePackageAccess>) {
  return sha256Hex(
    readRuntimePackageResourceBytes(access, 'schemas/agent-runtime-config.v1.schema.json', 'current runtime schema'),
  );
}

interface HistoricalAdmission {
  receipt: NonNullable<ReturnType<HostStateStore['readHistoricalCorrectiveSuccessor']>>;
  journal: ReturnType<HostStateStore['readWorkSessionSnapshot']>['journal'];
  identity: WorkIdentity;
  work: WorkState;
  intake: ReturnType<typeof readAdmittedSessionIntakeForWork>;
  config: ReturnType<typeof loadRuntimeConfig>;
  packageAccess: ReturnType<typeof runtimePackageAccess>;
}

function matchesHistoricalOwner({ journal, receipt, identity, work, intake }: HistoricalAdmission) {
  return (
    journal !== null &&
    receipt.attempt === journal.attempt &&
    canonicalJsonDigest(receipt.identity) === canonicalJsonDigest(identity) &&
    canonicalJsonDigest(receipt.successor_binding) === canonicalJsonDigest(work.binding) &&
    receipt.prior_work.execution.run_id === work.execution.run_id &&
    receipt.prior_work.binding.lifecycle_work_id === identity.work_id &&
    receipt.native_session_handle === intake.native_session_handle
  );
}

function assertHistoricalSuccessor(input: HistoricalAdmission) {
  const { receipt, work, config, packageAccess } = input;
  const intakeRef = intakeReference(work);
  const priorIntakeRef = intakeReference(receipt.prior_work);
  const historicalSchemaDigest = currentRuntimeSchemaDigest(packageAccess);
  const mismatch = 'historical corrective successor does not bind the protected intake and successor endpoint';
  requireExecution(matchesHistoricalOwner(input), mismatch);
  requireExecution(
    intakeRef !== undefined &&
      priorIntakeRef !== undefined &&
      priorIntakeRef.path === intakeRef.path &&
      priorIntakeRef.sha256 === intakeRef.sha256 &&
      receipt.target_config_digest === work.binding.config_digest &&
      receipt.target_runtime_code_digest === work.binding.runtime_code_digest &&
      receipt.target_schema_digest === work.binding.schema_digest &&
      receipt.target_config_digest === runtimeConfigDigest(config) &&
      receipt.target_schema_digest === historicalSchemaDigest &&
      historicalSchemaDigest === work.binding.schema_digest,
    mismatch,
  );
}

type RuntimeSession = ReturnType<HostStateStore['readWorkSessionSnapshot']>;

type RuntimeViews = ReturnType<HostStateStore['readRuntimeContinuationViews']>;

type InitialView = NonNullable<RuntimeViews['initial']>;

type ConfiguredReceipt = NonNullable<RuntimeViews['configured']>['original'];

type RuntimeAdmission = Omit<HistoricalAdmission, 'receipt'> & { repositoryRoot: string; host: RuntimeSession['host'] };

function runtimeContinuations(store: HostStateStore, identity: WorkIdentity, journal: RuntimeSession['journal']) {
  if (!journal) return null;
  const { initial, configured } = store.readRuntimeContinuationViews(identity, journal.attempt);
  const historical = store.readHistoricalCorrectiveSuccessor?.(identity, journal.attempt);
  requireExecution(
    [initial?.receipt, configured, historical].filter(Boolean).length <= 1,
    'multiple Host runtime continuation records are ambiguous',
  );

  return { initial, configured, historical };
}

function initialRuntimeEndpoint(
  { host, work, journal }: RuntimeAdmission,
  initialView: InitialView,
  currentPaths: readonly string[],
) {
  requireExecution(journal, 'initial Source continuation requires a journal');
  const completedRecovery = initialView.completedSourceReportRecovery;

  const receipt = validateInitialSourceContinuationLineage(
    work,
    initialView.receipt,
    journal.state,
    initialView.frontierCodeRebind,
    completedRecovery,
    initialView.runtimeCodeContinuations,
    initialView.bindingCheckpoint,
  );

  if (completedRecovery) {
    validateCompletedSourceReportRecoveryCurrentWorkJoin(
      host,
      { version: journal.version, state: journal.state },
      receipt,
      initialView.frontierCodeRebind,
      completedRecovery,
    );
  }

  const adoptedCode = initialView.runtimeCodeContinuations?.at(-1)?.request;

  const expectedCurrentCode =
    adoptedCode?.currentRuntimeCodeDigest ??
    completedRecovery?.record.request.currentRuntimeCodeDigest ??
    initialView.frontierCodeRebind?.current_runtime_code_digest ??
    receipt.request.currentRuntimeCodeDigest;

  const expectedCurrentPaths =
    adoptedCode?.currentRuntimeCodePaths ?? completedRecovery?.record.request.currentRuntimeCodePaths ?? currentPaths;

  return { digest: expectedCurrentCode, paths: expectedCurrentPaths };
}

function matchesConfiguredIntake({ work, intake }: RuntimeAdmission, receipt: ConfiguredReceipt) {
  const { request } = receipt;

  if (request.sourceTransition.status !== 'closed_config_rebind_proven') return false;
  const transition = request.sourceTransition.transition;
  const intakeRef = intakeReference(work);

  return (
    intakeRef &&
    'original_intake_ref' in transition &&
    transition.original_intake_ref === intakeRef.path &&
    transition.original_intake_sha256 === intakeRef.sha256 &&
    request.nativeSessionHandle === intake.native_session_handle &&
    receipt.prior_work.execution.run_id === work.execution.run_id &&
    receipt.prior_work.binding.runtime_code_digest === request.priorRuntimeCodeDigest &&
    receipt.prior_work.binding.config_digest === request.priorConfigDigest
  );
}

function assertConfiguredRuntime(input: RuntimeAdmission, receipt: ConfiguredReceipt | undefined) {
  const { repositoryRoot, host, work, config, identity, packageAccess } = input;
  requireExecution(
    receipt &&
      receipt.request.sourceTransition.status === 'closed_config_rebind_proven' &&
      receipt.historical_capture === null &&
      receipt.frontier_snapshot !== undefined,
    'admitted runtime inventory differs; qualified runtime repair/rebind is required',
  );
  validateConfiguredFrontierReceiptStructure({ receipt });

  const request = receipt.request;
  const project = loadProjectSetContext(repositoryRoot, config, identity.repository_id, identity.project_ids);
  const schemaDigest = currentRuntimeSchemaDigest(packageAccess);
  requireExecution(
    matchesConfiguredIntake(input, receipt) &&
      request.targetRuntimeCodeDigest ===
        projectConfiguredRuntimeCodeAncestor(work, host.runtimeCodeContinuations, receipt).binding
          .runtime_code_digest &&
      request.targetConfigDigest === runtimeConfigDigest(config) &&
      request.targetConfigDigest === work.binding.config_digest &&
      request.targetSchemaDigest === schemaDigest &&
      schemaDigest === work.binding.schema_digest &&
      request.targetProjectContextDigest === project.project_context_digest,
    'admitted runtime continuation does not bind the protected intake and current endpoint',
  );
}

function resolveRuntimeEndpoint(
  input: RuntimeAdmission,
  views: ReturnType<typeof runtimeContinuations>,
  currentPaths: readonly string[],
) {
  if (views?.initial?.receipt) return initialRuntimeEndpoint(input, views.initial, currentPaths);

  if (sameCoordinationStrings(currentPaths, input.intake.runtime_code_paths)) return;

  if (views?.historical) assertHistoricalSuccessor({ ...input, receipt: views.historical });
  else assertConfiguredRuntime(input, views?.configured?.original);
}

/** Check the canonical package closure before issuing any native action. */
export function assertAdmittedRuntimeCodeCurrent(
  repositoryRoot: string,
  store: HostStateStore,
  identity: WorkIdentity,
) {
  const { host, journal } = store.readWorkSessionSnapshot(identity);
  const work = host.work;
  requireExecution(work, 'admitted local session work is unavailable');
  const intake = readAdmittedSessionIntakeForWork(repositoryRoot, work);
  const config = loadRuntimeConfig(repositoryRoot);
  const packageAccess = runtimePackageAccess();
  const currentPaths = runtimePackageCodePaths(config.runtime.bundle, packageAccess);

  const views = runtimeContinuations(store, identity, journal);

  const initialEndpoint = resolveRuntimeEndpoint(
    { repositoryRoot, host, work, journal, identity, intake, config, packageAccess },
    views,
    currentPaths,
  );

  const current = snapshotRuntimePackageSources(packageAccess, config.runtime.bundle, currentPaths);

  if (initialEndpoint) {
    requireExecution(
      current.digest === work.binding.runtime_code_digest &&
        current.digest === initialEndpoint.digest &&
        (currentPaths === initialEndpoint.paths || sameCoordinationStrings(currentPaths, initialEndpoint.paths)),
      'initial Source continuation does not bind the canonical runtime inventory and protected intake paths',
    );
  } else requireExecution(current.digest === work.binding.runtime_code_digest, 'admitted runtime code changed');

  return { work_item: intake.work_item, native_session_handle: intake.native_session_handle };
}

/** Fresh admitted data checks; no kernel construction or capability issuance. */
export function readAdmittedSessionExecutionContext(
  repositoryRoot: string,
  store: HostStateStore,
  projectId: string,
  workId: string,
) {
  return readSessionExecutionContext(repositoryRoot, store, projectId, workId);
}

function readSessionExecutionContext(
  repositoryRoot: string,
  store: HostStateStore,
  projectId: string,
  workId: string,
  reportBinding?: TaskSourceBinding,
) {
  const config = loadRuntimeConfig(repositoryRoot);
  const project = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [projectId]);

  const identity: WorkIdentity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: workId,
  };

  const state = store.readHostStateSnapshot(identity);
  const work = state.work;
  requireExecution(
    work?.lease && work.execution.status === 'active',
    'admitted local session work or lease is unavailable',
  );

  const currentProjectContext = loadProjectSetContext(
    repositoryRoot,
    config,
    work.binding.repository_id,
    work.binding.project_ids,
  );

  requireExecution(
    work.binding.config_digest === runtimeConfigDigest(config) &&
      work.binding.repository_id === config.repository.repository_id &&
      work.binding.project_ids.length === 1 &&
      work.binding.integrations_digest === currentProjectContext.integrations_digest,
    'admitted local session configuration or project differs',
  );
  const taskSourceBinding = reportBinding ?? store.readCurrentTaskSourceBinding(identity, work.lease.thread_id);

  const sourceFileRoot = resolveTaskSourceFileRoot({
    canonicalHostRoot: repositoryRoot,
    binding: taskSourceBinding,
    identity,
    attempt: taskSourceBinding?.attempt ?? 1,
    threadId: work.lease.thread_id,
    configDigest: runtimeConfigDigest(config),
    projectContextDigest: currentProjectContext.project_context_digest,
    sourceScopeDigest: work.binding.work_source_revision,
  });

  requireLiveLocalSessionAdmission({ repositoryRoot, identity, store, nativeSessionHandle: work.lease.thread_id });
  const intake = assertAdmittedRuntimeCodeCurrent(repositoryRoot, store, identity);

  const successorBound = work.execution.assignment_attempts.some(
    (attempt) =>
      attempt.status === 'no_effect' &&
      attempt.lease.thread_id === intake.native_session_handle &&
      canonicalJsonDigest(attempt.reconciliation?.retry_lease) === canonicalJsonDigest(work.lease),
  );

  requireExecution(
    canonicalJsonDigest(intake.work_item) === work.binding.work_item_digest &&
      (intake.native_session_handle === work.lease.thread_id || successorBound),
    'admitted local session work item or thread differs',
  );

  return { identity, workItem: intake.work_item, work, sourceFileRoot };
}

/** Reconstruct a fresh opaque kernel capability only for actual capability consumers. */
export async function openAdmittedSessionExecution(
  repositoryRoot: string,
  store: HostStateStore,
  projectId: string,
  workId: string,
) {
  return openSessionExecution(repositoryRoot, store, projectId, workId);
}

/** Consume a split-root report without returning a capability for other effects. */
export async function completeAdmittedTaskSourceWriterReport(
  repositoryRoot: string,
  store: HostStateStore,
  projectId: string,
  reservation: WorkflowSessionReservation,
  report: TaskSourceWriterReport,
  captured: TaskSourceWriterReportSnapshot,
): Promise<void> {
  const { composition, identity } = await openSessionExecution(
    repositoryRoot,
    store,
    projectId,
    reservation.receipt.identity.work_id,
    { report, captured },
  );

  const prior = store
    .readHostStateSnapshot(identity)
    .work?.execution.assignment_attempts.find((item) => item.attempt_id === report.observation.host_attempt_id);

  if (prior?.status === 'started') {
    const capability = composition.workflowExecutionCapability;
    requireExecution(capability, 'admitted local session workflow capability is unavailable');
    await completeWorkflowAssignmentForSession(capability, reservation, report.observation);
  } else {
    requireExecution(
      prior?.status === 'completed' && prior.result_digest === canonicalJsonDigest(report.observation),
      'Native host attempt needs explicit reconciliation.',
    );
  }
}

async function openSessionExecution(
  repositoryRoot: string,
  store: HostStateStore,
  projectId: string,
  workId: string,
  writerReport?: { readonly report: TaskSourceWriterReport; readonly captured: TaskSourceWriterReportSnapshot },
) {
  const { identity, workItem, work, sourceFileRoot } = readSessionExecutionContext(
    repositoryRoot,
    store,
    projectId,
    workId,
    writerReport?.captured.binding,
  );

  const runtimeSource = () => {
    assertAdmittedRuntimeCodeCurrent(repositoryRoot, store, identity);

    return { sourceRevision: work.binding.runtime_code_digest, currentRevision: 1 };
  };

  const composition = await createTrustedLocalSessionComposition({
    repositoryRoot,
    repositoryId: work.binding.repository_id,
    projectIds: work.binding.project_ids,
    nativeSessionHandle: work.lease!.thread_id,
    admittedWork: { workId, store },
    services: {
      governanceCapability: store.governanceCapability,
      resolveWorkflowWorkItem: (requestedId) => {
        requireExecution(requestedId === workId, 'local session requested foreign work');

        return workItem;
      },
      resolveWorkExecutionContext: (request, current) => {
        requireExecution(request.workItem.id === workId, 'local session requested foreign work');
        requireExecution(current, 'local session execution has no live admitted Host snapshot');
        const leased = current.work?.lease;
        const ticket = current.ledger?.tickets.find((item) => item.ticket_id === leased?.ticket_id);
        requireExecution(
          current.work && leased && ticket && ticket.expires_at,
          'local session lease or ticket is unavailable',
        );

        return {
          schema: 'WorkExecutionContext/v1' as const,
          binding: current.work.binding,
          permit: {
            context_digest: canonicalJsonDigest(current.work.binding),
            checkpoint_revision: current.workVersion!.revision,
            checkpoint_digest: current.workVersion!.digest,
            runtime_current_revision: 1,
            stage_id: request.stageId,
            assignment_index: request.assignmentIndex,
            dispatch_authorized: true,
            lease: {
              thread_id: leased.thread_id,
              ticket_id: leased.ticket_id,
              generation: leased.generation,
              ledger_revision: current.ledgerVersion!.revision,
              expires_at: ticket.expires_at,
              active_resources: ticket.active_resources,
              blocked_resources: ticket.blocked_resources,
            },
          },
        };
      },
      resolveIdentity: () => null,
      verifyApproval: () => null,
      runtimeRevision: runtimeSource,
      casWriter: () => {
        throw new Error('native session writes require observed assignment results');
      },
      dispatchWorkflowAssignment: () => {
        throw new Error('native session tools are only available in the active caller session');
      },
      validateWorkflowAssignmentResult: (_invocation, result) => {
        requireExecution(
          result !== null && isObjectValue(result) && 'status' in result && result.status === 'reported_complete',
          'native session result is not a successful observation',
        );

        if (writerReport) {
          const fresh = store.readTaskSourceWriterReport(identity, writerReport.report);
          requireExecution(
            fresh &&
              canonicalJsonDigest(result) === canonicalJsonDigest(writerReport.report.observation) &&
              canonicalJsonDigest(fresh.binding) === canonicalJsonDigest(writerReport.captured.binding) &&
              fresh.source.digest === writerReport.captured.source.digest,
            'task source writer report changed before native completion',
          );
        }
      },
    },
  });

  requireExecution(
    composition.workflowExecutionCapability !== null,
    'admitted local session workflow capability is unavailable',
  );

  return { composition, workItem, identity, sourceFileRoot };
}
