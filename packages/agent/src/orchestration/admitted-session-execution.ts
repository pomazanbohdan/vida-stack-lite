import { createHash } from 'node:crypto';
import { projectRecoveryRuntimeCodeAncestor } from './failed-prewriter-transition.js';
import {
  loadRuntimeConfig,
  readRuntimePackageResourceBytes,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
} from '../config/runtime-config.js';
import { loadProjectSetContext } from '../config/project-context.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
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

/** Read protected intake bytes from an already checked Host snapshot, including inside its transaction. */
export function readAdmittedSessionIntakeForWork(
  repositoryRoot: string,
  work: WorkState,
): { work_item: unknown; runtime_code_paths: string[]; native_session_handle: string } {
  const access = requireSafeRepositoryAccess(repositoryRoot);

  const intakeRef = work.artifacts.find(
    (item) => item.artifact_id === 'local-session-intake' && item.schema === 'VidaLocalSessionIntake/v1',
  );

  requireExecution(intakeRef, 'admitted local session intake reference is missing');
  const intakeBytes = access.readBytes(intakeRef.path, 'local session intake');
  requireExecution(
    intakeBytes.length <= 32768 && createHash('sha256').update(intakeBytes).digest('hex') === intakeRef.sha256,
    'admitted local session intake changed',
  );

  const parsedIntake: unknown = JSON.parse(intakeBytes.toString('utf8'));

  requireExecution(
    isPlainRecord(parsedIntake),
    'admitted local session intake identity or protected runtime path inventory differs',
  );
  const workItem: unknown = parsedIntake.work_item;
  const nativeSessionHandle: unknown = parsedIntake.native_session_handle;
  const runtimeCodePathsValue: unknown = parsedIntake.runtime_code_paths;

  requireExecution(
    canonicalJsonDigest(workItem) === work.binding.work_item_digest &&
      typeof nativeSessionHandle === 'string' &&
      nativeSessionHandle.length > 0 &&
      Array.isArray(runtimeCodePathsValue) &&
      runtimeCodePathsValue.every(
        (entry: unknown) =>
          typeof entry === 'string' &&
          entry.length > 0 &&
          !entry.includes('\\') &&
          !entry.startsWith('/') &&
          entry.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
      ),
    'admitted local session intake identity or protected runtime path inventory differs',
  );
  const runtimeCodePaths: string[] = [];

  for (const entry of runtimeCodePathsValue) {
    if (typeof entry !== 'string')
      throw new Error('admitted local session intake identity or protected runtime path inventory differs');
    runtimeCodePaths.push(entry);
  }

  requireExecution(
    canonicalJsonDigest(runtimeCodePaths) === canonicalJsonDigest([...new Set(runtimeCodePaths)].sort()),
    'admitted local session intake identity or protected runtime path inventory differs',
  );

  return { work_item: workItem, runtime_code_paths: runtimeCodePaths, native_session_handle: nativeSessionHandle };
}

/** Check the canonical package closure before issuing any native action. */
export function assertAdmittedRuntimeCodeCurrent(
  repositoryRoot: string,
  store: HostStateStore,
  identity: WorkIdentity,
): { work_item: unknown; native_session_handle: string } {
  const { host, journal } = store.readWorkSessionSnapshot(identity);
  const work = host.work;
  requireExecution(work, 'admitted local session work is unavailable');
  const intake = readAdmittedSessionIntakeForWork(repositoryRoot, work);
  const config = loadRuntimeConfig(repositoryRoot);
  const packageAccess = runtimePackageAccess();
  const currentPaths = runtimePackageCodePaths(config.runtime.bundle, packageAccess);
  const continuations = journal ? store.readRuntimeContinuationViews(identity, journal.attempt) : null;
  const initialView = continuations?.initial;
  const initialReceipt = initialView?.receipt ?? null;
  const configuredContinuation = continuations?.configured;
  // Historical corrective successor join: the Host-stored successor receipt
  // joins the unchanged protected intake (inventory A) to the successor
  // binding (inventory B) for corrective frontiers, which cannot obtain a
  // configured-frontier continuation receipt. It is a third exclusive join.

  const historicalSuccessor = journal
    ? (store.readHistoricalCorrectiveSuccessor?.(identity, journal.attempt) ?? null)
    : null;

  requireExecution(
    !(initialReceipt && configuredContinuation) && !(historicalSuccessor && (initialReceipt || configuredContinuation)),
    'multiple Host runtime continuation records are ambiguous',
  );
  let initialEndpoint: { digest: string; paths: readonly string[] } | undefined;

  if (initialReceipt) {
    const completedRecovery = initialView?.completedSourceReportRecovery ?? null;

    const receipt = validateInitialSourceContinuationLineage(
      work,
      initialReceipt,
      journal!.state,
      initialView?.frontierCodeRebind,
      completedRecovery,
      initialView?.runtimeCodeContinuations,
      initialView?.bindingCheckpoint,
    );

    if (completedRecovery) {
      validateCompletedSourceReportRecoveryCurrentWorkJoin(
        host,
        { version: journal!.version, state: journal!.state },
        receipt,
        initialView?.frontierCodeRebind ?? null,
        completedRecovery,
      );
    }

    const adoptedCode = initialView?.runtimeCodeContinuations?.at(-1)?.request;

    const expectedCurrentCode =
      adoptedCode?.currentRuntimeCodeDigest ??
      completedRecovery?.record.request.currentRuntimeCodeDigest ??
      initialView?.frontierCodeRebind?.current_runtime_code_digest ??
      receipt.request.currentRuntimeCodeDigest;

    const expectedCurrentPaths =
      adoptedCode?.currentRuntimeCodePaths ?? completedRecovery?.record.request.currentRuntimeCodePaths ?? currentPaths;

    initialEndpoint = { digest: expectedCurrentCode, paths: expectedCurrentPaths };
  } else if (canonicalJsonDigest(intake.runtime_code_paths) !== canonicalJsonDigest(currentPaths)) {
    if (historicalSuccessor && !configuredContinuation) {
      const receipt = historicalSuccessor,
        intakeRef = work.artifacts.find(
          (ref) => ref.artifact_id === 'local-session-intake' && ref.schema === 'VidaLocalSessionIntake/v1',
        ),
        priorIntakeRef = receipt.prior_work.artifacts.find(
          (ref) => ref.artifact_id === 'local-session-intake' && ref.schema === 'VidaLocalSessionIntake/v1',
        ),
        historicalSchemaDigest = createHash('sha256')
          .update(
            readRuntimePackageResourceBytes(
              packageAccess,
              'schemas/agent-runtime-config.v1.schema.json',
              'current runtime schema',
            ),
          )
          .digest('hex');
      // The stored receipt joins A intake to B binding on every plane; the
      // final digest check below binds the live bundle snapshot to the same
      // successor code digest, so post-successor bundle drift still denies.

      requireExecution(
        journal !== null &&
          receipt.attempt === journal.attempt &&
          canonicalJsonDigest(receipt.identity) === canonicalJsonDigest(identity) &&
          canonicalJsonDigest(receipt.successor_binding) === canonicalJsonDigest(work.binding) &&
          receipt.prior_work.execution.run_id === work.execution.run_id &&
          receipt.prior_work.binding.lifecycle_work_id === identity.work_id &&
          receipt.native_session_handle === intake.native_session_handle &&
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
        'historical corrective successor does not bind the protected intake and successor endpoint',
      );
    } else {
      const receipt = configuredContinuation?.original;
      requireExecution(
        receipt &&
          receipt.request.sourceTransition.status === 'closed_config_rebind_proven' &&
          receipt.historical_capture === null &&
          receipt.frontier_snapshot !== undefined,
        'admitted runtime inventory differs; qualified runtime repair/rebind is required',
      );
      validateConfiguredFrontierReceiptStructure({ receipt });
      const recovery = configuredContinuation?.recovery ?? null;

      const request = receipt.request,
        transition = recovery?.request.sourceTransition.transition ?? request.sourceTransition.transition,
        intakeRef = work.artifacts.find(
          (ref) => ref.artifact_id === 'local-session-intake' && ref.schema === 'VidaLocalSessionIntake/v1',
        ),
        project = loadProjectSetContext(repositoryRoot, config, identity.repository_id, identity.project_ids),
        schemaDigest = createHash('sha256')
          .update(
            readRuntimePackageResourceBytes(
              packageAccess,
              'schemas/agent-runtime-config.v1.schema.json',
              'current runtime schema',
            ),
          )
          .digest('hex');

      requireExecution(
        intakeRef &&
          'original_intake_ref' in transition &&
          transition.original_intake_ref === intakeRef.path &&
          transition.original_intake_sha256 === intakeRef.sha256 &&
          request.nativeSessionHandle === intake.native_session_handle &&
          receipt.prior_work.execution.run_id === work.execution.run_id &&
          receipt.prior_work.binding.runtime_code_digest === request.priorRuntimeCodeDigest &&
          receipt.prior_work.binding.config_digest === request.priorConfigDigest &&
          (recovery?.successor_work.binding.runtime_code_digest ?? request.targetRuntimeCodeDigest) ===
            projectRecoveryRuntimeCodeAncestor(
              work,
              host.runtimeCodeContinuations,
              recovery?.work_version.revision ?? receipt.work_version.revision,
              recovery,
              receipt,
            ).binding.runtime_code_digest &&
          request.targetConfigDigest === runtimeConfigDigest(config) &&
          request.targetConfigDigest === work.binding.config_digest &&
          (recovery?.successor_work.binding.schema_digest ?? request.targetSchemaDigest) === schemaDigest &&
          schemaDigest === work.binding.schema_digest &&
          (recovery?.request.targetProjectContextDigest ?? request.targetProjectContextDigest) ===
            project.project_context_digest,
        'admitted runtime continuation does not bind the protected intake and current endpoint',
      );
    }
  }

  const current = snapshotRuntimePackageSources(packageAccess, config.runtime.bundle, currentPaths);

  if (initialEndpoint) {
    requireExecution(
      current.digest === work.binding.runtime_code_digest &&
        current.digest === initialEndpoint.digest &&
        canonicalJsonDigest(currentPaths) === canonicalJsonDigest(initialEndpoint.paths),
      'initial Source continuation does not bind the canonical runtime inventory and protected intake paths',
    );
  }

  requireExecution(current.digest === work.binding.runtime_code_digest, 'admitted runtime code changed');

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
          result !== null && typeof result === 'object' && 'status' in result && result.status === 'reported_complete',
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
