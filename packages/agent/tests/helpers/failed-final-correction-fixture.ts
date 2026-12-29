import { readFileSync, writeFileSync } from 'node:fs';
import { spyOn } from 'bun:test';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { createAutomaticWorkAdmissionFixture } from './automatic-work-admission-fixture.js';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.js';
import { runPrewriterFixtureInProcess } from './public-prewriter-fixture.js';
import { markInitialSourceTimingPhase, runWithInitialSourceTiming } from './initial-source-run-timing-diagnostic.js';
import {
  admitLocalSessionWork,
  acquireLocalSourceWriterLease,
  type LocalWorkAdmissionInput,
} from '../../src/orchestration/local-work-admission.js';
import { runtimeConfigDigest } from '../../src/config/runtime-config.js';
import { snapshotDeclaredSources, type ScopedSourceSnapshot } from '../../src/orchestration/scoped-source-snapshot.js';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.js';
import { HostStateStore, type HostStateSnapshot, type WorkIdentity, type WorkState } from '../../src/host-state.js';
import { executeDocumentationClearOperation } from '../../src/documentation/clear.js';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.js';
import {
  createLocalSessionReconciliationVerifier,
  reconcileUnissuedLocalSessionAction,
} from '../../src/orchestration/local-session-reconciliation.js';
import { openAdmittedSessionExecution } from '../../src/orchestration/admitted-session-execution.js';
import {
  completeWorkflowAssignmentForSession,
  prepareWorkflowExecution,
  reserveWorkflowAssignmentForSession,
} from '../../src/runtime-kernel.js';
import {
  MastraSessionLedger,
  type MastraSessionLedgerSnapshot,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.js';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.js';
import { run } from '../../bin/run.ts';
import { createHistoricalCorrectiveSuccessorVerifier } from '../../src/orchestration/historical-corrective-rebind.js';
import type { RuntimeInitializationReceipt } from '../../src/config/initialization-record.js';
import type { SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.js';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(label + ' is malformed');

  return value;
}

function requireSnapshot(value: MastraSessionLedgerSnapshot | null): MastraSessionLedgerSnapshot {
  if (!value) throw new Error('Failed-final fixture journal is unavailable');

  return value;
}

function requireWork(snapshot: HostStateSnapshot): WorkState {
  if (!snapshot.work) throw new Error('Failed-final fixture Work is unavailable');

  return snapshot.work;
}

export interface FailedFinalCorrectionFixture {
  readonly root: string;
  readonly config: AgentRuntimeConfig;
  readonly store: HostStateStore;
  readonly ledger: MastraSessionLedger;
  readonly producerInput: Pick<
    Parameters<MastraSessionLedger['beginSessionProducer']>[0],
    'projectIds' | 'selection' | 'context' | 'workflowId'
  >;
  readonly database: ReturnType<typeof createAutomaticWorkAdmissionFixture>['database'];
  readonly identity: WorkIdentity;
  readonly journal: MastraSessionLedgerSnapshot;
  readonly admittedHost: HostStateSnapshot;
  readonly tracedHost: HostStateSnapshot | null;
  readonly tracedPlanHost: HostStateSnapshot | null;
  readonly plannedHost: HostStateSnapshot | null;
  readonly args: string[];
  readonly preparationPath: string;
  close(completed: boolean | (() => boolean)): void;
}

interface FailedFinalCorrectionFixtureOptions {
  readonly beforeAdmission?: (fixture: ReturnType<typeof createAutomaticWorkAdmissionFixture>) => Promise<void>;
  readonly capturePlanningTrace?: boolean;
  readonly preparationInputs?: false;
  readonly stopAfterDeliveryIssue?: boolean;
  readonly bindWriterSource?: (
    fixture: Pick<FailedFinalCorrectionFixture, 'root' | 'config' | 'store' | 'database' | 'identity' | 'journal'>,
  ) => Promise<string>;
  readonly verifyWriterReport?: (input: {
    readonly observation: SessionBridgeObservation;
    readonly submit: (candidate?: SessionBridgeObservation) => Promise<Awaited<ReturnType<typeof run>>>;
  }) => Promise<void>;
  readonly noEffectRetry?: 'same-slot' | 'next-writer' | 'two-slots';
  readonly noEffectRetries?: number;
  readonly verifyNoEffectReport?: (input: {
    readonly database: FailedFinalCorrectionFixture['database'];
    readonly store: HostStateStore;
    readonly ledger: MastraSessionLedger;
    readonly identity: WorkIdentity;
    readonly journal: MastraSessionLedgerSnapshot;
    readonly observation: SessionBridgeObservation;
    readonly source: ScopedSourceSnapshot;
    readonly preparePeerAdmission: (id: string) => LocalWorkAdmissionInput;
  }) => void | (() => boolean);
}

/** Write current, work-bound documentation and lifecycle inputs for a terminal failed-work correction. */
export async function writeFailedFinalPreparationInputs(input: {
  readonly root: string;
  readonly work: WorkState;
  readonly attempt: number;
  readonly policyId?: string;
}): Promise<{ readonly preparationPath: string; readonly clearPath: string }> {
  const { root, work, attempt, policyId = 'failed-final-correction-fixture' } = input,
    id = work.binding.lifecycle_work_id,
    projectId = work.binding.project_ids[0],
    policyPath = 'docs/agent-instructions/documentation-policy.v1.json';

  if (!projectId) throw new Error('Failed-final fixture has no bound project');
  writeFileSync(
    path.join(root, policyPath),
    JSON.stringify({
      schema: 'DocumentationPolicy/v1',
      policy_id: policyId,
      project_id: projectId,
      source_path: policyPath,
      owner: 'fixture',
      required: false,
      canonical_roots: ['docs'],
      map_paths: ['AGENT.sidecar.md'],
      excluded_roots: [],
      changelog_required: false,
      changelog_path: null,
      relations: ['documents'],
      updated_at: new Date().toISOString(),
    }),
  );

  const doc = {
    repository_root: root,
    repository_id: work.binding.repository_id,
    project_id: projectId,
    work_id: id,
    source_revision: work.binding.work_source_revision,
    scope_paths: [...work.lifecycle.scope.allowed_paths],
  };

  await executeDocumentationClearOperation(doc, 'baseline');
  const clear = await executeDocumentationClearOperation(doc, 'closeout');

  const mechanics = {
    source_plan: ['scope_acceptance_trace', 'verification_rollback'],
    platform_knowledge: ['platform_contracts', 'official_reference_lookup'],
    implementation_policy: ['root_cause_owner', 'affected_callers', 'existing_primitives'],
    change_impact_pre: ['affected_paths', 'invalidation', 'rollback'],
    documentation_validation: ['current_inventory', 'current_clear'],
  };

  const prerequisites = Object.entries(mechanics).map(([kind, labels]) => {
    const recordPath = `.agent/work/${id}/${kind}.json`;
    writeFileSync(
      path.join(root, recordPath),
      JSON.stringify({
        schema: 'LifecyclePreparationObservation/v1',
        record_id: kind,
        kind,
        work_id: id,
        attempt,
        source_revision: work.binding.work_source_revision,
        scope_id: work.binding.scope_id,
        config_digest: work.binding.config_digest,
        ac_ids: work.binding.ac_ids,
        observed_at: new Date().toISOString(),
        observer_id: 'synthetic-caller-report-fixture',
        status: 'pass',
        evidence_refs: ['local://fixture/current-source'],
        observations: labels.map((mechanic) => ({
          mechanic,
          actual: 'Synthetic typed fixture input; no native planning, research, or documentation observation occurred.',
          evidence_ref: 'local://fixture/current-source',
        })),
        gaps: [],
      }),
    );

    return { kind, path: recordPath };
  });

  const preparationPath = `.agent/work/${id}/preparation.json`;
  writeFileSync(
    path.join(root, preparationPath),
    JSON.stringify({
      schema: 'FinalAssurancePreparation/v1',
      work_id: id,
      attempt,
      prerequisites,
      documentation_precheck_path: clear.path,
      clear_path: clear.path,
      delivery_manifest_path: `.agent/work/${id}/delivery.json`,
    }),
  );

  return { preparationPath, clearPath: clear.path };
}

/** Persist the configured two-validator outcome through the caller's existing Journal report boundary. */
type FinalCorrectionOutcome = 'failed' | 'failed-tester' | 'passing';

export async function reportFailedFinalValidatorWave(input: {
  readonly journal: MastraSessionLedgerSnapshot;
  readonly outcome?: FinalCorrectionOutcome;
  readonly evidenceRef?: string;
  readonly report: (
    item: MastraSessionLedgerState['items'][number],
    summary: string,
    status: 'reported_failed' | 'reported_complete',
  ) => Promise<MastraSessionLedgerSnapshot>;
}): Promise<MastraSessionLedgerSnapshot> {
  let journal = input.journal;

  if (
    journal.state.items.length !== 2 ||
    journal.state.items.some((item) => item.request.stage_id !== 'validate_focused')
  )
    throw new Error('Expected the configured two-validator final assurance wave');

  for (const item of [...journal.state.items]) {
    const passing = input.outcome === 'passing' || input.outcome === 'failed-tester';

    const evidenceRef =
      input.evidenceRef ??
      `local://fixture/${passing ? 'synthetic-validator-caller-report' : 'failed-final-validator'}`;

    const summary = JSON.stringify({
      schema: 'VidaValidatorVerdict/v1',
      verdict: passing ? 'pass' : 'fail',
      findings: passing ? [] : ['Synthetic fixture correctness finding'],
      evidence_refs: [evidenceRef],
    });

    journal = await input.report(item, summary, passing ? 'reported_complete' : 'reported_failed');
  }

  return journal;
}

/** Build a real failed final-validation state through admission, Host CAS and persisted Journal report APIs. */
export function createFailedFinalCorrectionFixture(
  outcome: 'passing',
  options: Required<Pick<FailedFinalCorrectionFixtureOptions, 'bindWriterSource' | 'verifyWriterReport'>>,
): Promise<void>;
export function createFailedFinalCorrectionFixture(
  outcome: FinalCorrectionOutcome,
  options: FailedFinalCorrectionFixtureOptions & {
    readonly verifyWriterReport?: never;
    readonly noEffectRetry: NonNullable<FailedFinalCorrectionFixtureOptions['noEffectRetry']>;
    readonly verifyNoEffectReport: NonNullable<FailedFinalCorrectionFixtureOptions['verifyNoEffectReport']>;
  },
): Promise<void>;
export function createFailedFinalCorrectionFixture(
  outcome: FinalCorrectionOutcome,
  options: Omit<FailedFinalCorrectionFixtureOptions, 'verifyNoEffectReport'> & {
    readonly preparationInputs: false;
    readonly verifyWriterReport?: never;
    readonly verifyNoEffectReport?: never;
  },
): Promise<Omit<FailedFinalCorrectionFixture, 'preparationPath'>>;
export function createFailedFinalCorrectionFixture(
  outcome: FinalCorrectionOutcome,
  options: Omit<FailedFinalCorrectionFixtureOptions, 'preparationInputs' | 'verifyNoEffectReport'> & {
    readonly preparationInputs?: never;
    readonly verifyWriterReport?: never;
    readonly verifyNoEffectReport?: never;
  },
): Promise<FailedFinalCorrectionFixture>;
export function createFailedFinalCorrectionFixture(
  outcome?: FinalCorrectionOutcome,
): Promise<FailedFinalCorrectionFixture>;
export async function createFailedFinalCorrectionFixture(
  outcome: FinalCorrectionOutcome = 'failed',
  options?: FailedFinalCorrectionFixtureOptions,
): Promise<Omit<FailedFinalCorrectionFixture, 'preparationPath'> | FailedFinalCorrectionFixture | void> {
  const fixture = createAutomaticWorkAdmissionFixture(true, true);

  const validatorsPass = outcome !== 'failed',
    testerPasses = outcome === 'passing';

  let bridge: MastraSessionBridge | undefined;
  let fixtureClosed = false;

  const close = (completed: boolean | (() => boolean)) => {
    if (fixtureClosed) return;
    fixture.close({ retainRoot: typeof completed === 'function' ? () => !completed() : !completed });
    fixtureClosed = true;
  };

  try {
    await options?.beforeAdmission?.(fixture);

    const id = 'final-assurance-failed-' + randomUUID(),
      input = fixture.prepare(id, 'user:failed-final-correction');

    input.selection = { ...input.selection, kind: 'task', intent: 'task_execution' };
    input.workItem = { ...input.workItem, canonical_kind: 'task', intent: 'task_execution', provider_type: 'Task' };
    input.sourceAuthorizationPath = `.agent/work/${id}/authorization.json`;
    writeFileSync(
      path.join(fixture.root, input.sourceAuthorizationPath),
      JSON.stringify({
        schema: 'LocalSourceWriteAuthorization/v1',
        action: 'source.write',
        user_instruction_ref: 'fixture:actual-owner-directive',
        work_id: id,
        attempt: 1,
        scope_digest: input.context.scope_digest,
        config_digest: runtimeConfigDigest(fixture.config),
        workflow_id: 'task_execution',
        stage_ids: ['develop_task'],
        implementation_paths: ['AGENT.sidecar.md'],
        native_session_handle: 'session',
      }),
    );
    input.intakePath = `.agent/work/${id}/raw-intake.json`;
    writeFileSync(
      path.join(fixture.root, input.intakePath),
      JSON.stringify({
        schema: 'VidaLocalSessionIntake/v1',
        work_item: input.workItem,
        native_session_handle: input.nativeSessionHandle,
        scope_path: input.scopePath,
        acceptance_path: input.acceptancePath,
        source_authorization_path: input.sourceAuthorizationPath,
        runtime_code_paths: input.runtimeCodePaths,
        route: input.route,
        risk: input.risk,
        change_kind: input.changeKind,
      }),
    );
    markInitialSourceTimingPhase('fixture.admission.started');

    const admitted = admitLocalSessionWork(input),
      work = requireWork(admitted.host),
      identity: WorkIdentity = {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: id,
      };

    if (!admitted.host.workVersion || !admitted.host.ledgerVersion)
      throw new Error('Admitted fixture has no persisted Work and Ledger versions');

    const initialization = {
      schema: 'RuntimeInitialization/v1',
      version: 1,
      repository_id: fixture.config.repository.repository_id,
      project_ids: ['sample'],
      integrations_digest: canonicalJsonDigest(fixture.config.integrations),
      workspace_id: fixture.store.workspaceId,
      workspace_binding_status: 'pending',
      bundle: fixture.config.runtime.bundle,
      config_digest: runtimeConfigDigest(fixture.config),
      schema_sha256: createHash('sha256')
        .update(readFileSync(path.join(bundle, 'schemas/runtime-initialization.v1.schema.json')))
        .digest('hex'),
      templates: fixtureInitializationTemplates(fixture.root, bundle),
      created_at: new Date().toISOString(),
    } satisfies RuntimeInitializationReceipt;

    writeFileSync(path.join(fixture.root, '.agent/runtime-initialization.v1.json'), JSON.stringify(initialization));
    acquireLocalSourceWriterLease({
      repositoryRoot: fixture.root,
      config: fixture.config,
      store: fixture.store,
      identity,
      nativeSessionHandle: 'session',
      stageId: 'develop_task',
      assignmentIndex: 0,
      expectedWork: admitted.host.workVersion,
      expectedLedger: admitted.host.ledgerVersion,
    });

    const args = [
      '--project-root',
      fixture.root,
      '--repository',
      fixture.config.repository.repository_id,
      '--project',
      'sample',
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      id,
      '--attempt',
      '1',
      '--scope-digest',
      work.binding.work_source_revision,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      'task_execution',
    ];

    const source = snapshotDeclaredSources(
        requireSafeRepositoryAccess(fixture.root),
        work.lifecycle.scope.allowed_paths,
      ),
      host = new HostStateStore(
        fixture.database,
        fixture.store.workspaceId,
        options?.noEffectRetry ? createLocalSessionReconciliationVerifier(fixture.root) : undefined,
        undefined,
        undefined,
        undefined,
        fixture.root,
        undefined,
        undefined,
        undefined,
        false,
        createHistoricalCorrectiveSuccessorVerifier(fixture.root),
      ),
      ledger = new MastraSessionLedger(fixture.database, fixture.store.workspaceId, fixture.config, fixture.root, host),
      sync = () => requireSnapshot(ledger.resume(id, 1)),
      publicRun = async (runArgs: string[]) => {
        const canonicalArgs = runArgs.map((argument, index) =>
          runArgs[index - 1] === '--report' ? path.resolve(fixture.root, argument) : argument,
        );

        const result = await runWithInitialSourceTiming(runArgs, () => run(canonicalArgs));
        const record = requireRecord(result, 'In-process configured run result');

        if (record.status === 'blocked') throw new Error('Configured fixture run was blocked');

        return result;
      };

    const producerInput = {
      projectIds: [input.selection.project],
      selection: input.selection,
      context: input.context,
      workflowId: 'task_execution',
    };

    markInitialSourceTimingPhase('fixture.engine.started');
    bridge = await MastraSessionBridge.open({
      ...producerInput,
      ledger,
      repositoryRoot: fixture.root,
      config: fixture.config,
      workspaceId: fixture.store.workspaceId,
    });
    await bridge.start(source);
    let journal = sync();
    const verifyReport = options?.verifyNoEffectReport;

    const finishAtReport = verifyReport
      ? async (observation: SessionBridgeObservation, currentSource: ScopedSourceSnapshot) => {
          const completed = verifyReport({
            database: fixture.database,
            store: host,
            ledger,
            identity,
            journal,
            observation,
            source: currentSource,
            preparePeerAdmission: (peerId) => ({
              ...fixture.prepare(peerId, 'fixture:disjoint-admission-epoch', 'peer-session'),
              store: host,
            }),
          });

          await bridge?.close();
          bridge = undefined;
          close(completed ?? true);
        }
      : undefined;

    let completeNoEffectRetry: ((observation: SessionBridgeObservation) => Promise<void>) | undefined;
    let noEffectProofSequence = 0;

    const reconcileCurrentUnissuedItem = async (retryCount: number, reserveLastRetry: boolean) => {
      if (
        journal.state.items.length !== 1 ||
        journal.state.items[0]?.issue_id !== null ||
        journal.state.items[0]?.observation !== null
      )
        throw new Error('No-effect fixture requires the current unissued initial synthesis item');
      const item = journal.state.items[0]!;

      const reserveCurrentItem = async () => {
        const execution = await openAdmittedSessionExecution(fixture.root, host, 'sample', id);
        const capability = execution.composition.workflowExecutionCapability;

        if (!capability) throw new Error('No-effect fixture workflow capability is unavailable');

        const prepared = await prepareWorkflowExecution(capability, {
          repositoryRoot: fixture.root,
          configDigest: runtimeConfigDigest(fixture.config),
          teamId: 'default-development',
          workItemId: id,
        });

        const reservation = await reserveWorkflowAssignmentForSession(capability, {
          repositoryRoot: fixture.root,
          configDigest: runtimeConfigDigest(fixture.config),
          teamId: 'default-development',
          workflowId: item.request.workflow_id,
          stageId: item.request.stage_id,
          assignmentIndex: item.request.assignment_index,
          workItemId: id,
          workItemDigest: prepared.workItemDigest,
          workContextDigest: prepared.workContextDigest,
          input: { bindings_manifest_ref: item.request.bindings_manifest_ref },
        });

        if (reservation.approvalAction !== null || reservation.authorization !== null)
          throw new Error('No-effect fixture action unexpectedly entered an approval effect');

        return reservation;
      };

      if (!Number.isSafeInteger(retryCount) || retryCount < 1 || retryCount > 3)
        throw new Error('No-effect fixture retry count must be between one and three');
      let reservation = await reserveCurrentItem();

      for (let retryIndex = 0; retryIndex < retryCount; retryIndex += 1) {
        const noEffectAttempt = reservation.receipt.attempt;
        const hostBeforeProof = host.readHostStateSnapshot(identity);
        const boundWork = requireWork(hostBeforeProof);

        if (!boundWork.lease || !journal.state.source_scope)
          throw new Error('No-effect fixture has no current lease or Journal source binding');
        const inspectedAt = new Date().toISOString();
        const proofSuffix = String(++noEffectProofSequence);
        const decisionPath = `.agent/work/${id}/local-no-effect-decision-${proofSuffix}.json`;
        const proofPath = `.agent/work/${id}/local-no-effect-evidence-${proofSuffix}.json`;

        const proof = {
          schema: 'LocalSessionNoEffectEvidence/v1',
          work_id: id,
          attempt: 1,
          action_id: item.request.action_id,
          host_attempt_id: noEffectAttempt.attempt_id,
          request_digest: noEffectAttempt.request_digest,
          workflow_id: item.request.workflow_id,
          config_digest: runtimeConfigDigest(fixture.config),
          scope_digest: boundWork.binding.work_source_revision,
          source_snapshot_digest: journal.state.source_scope.digest,
          native_session_handle: noEffectAttempt.lease.thread_id,
          successor_session_handle: noEffectAttempt.lease.thread_id,
          ticket_id: noEffectAttempt.lease.ticket_id,
          lease_generation: noEffectAttempt.lease.generation,
          native_inspection_ref: 'fixture:no-provider-entry-after-local-reservation',
          decision_path: decisionPath,
          inspected_by: noEffectAttempt.lease.thread_id,
          inspected_at: inspectedAt,
          finding: 'confirmed_not_invoked_and_quiescent',
        };

        const proofBytes = Buffer.from(JSON.stringify(proof));

        const providerEvidence = {
          schema: proof.schema,
          path: proofPath,
          sha256: createHash('sha256').update(proofBytes).digest('hex'),
        };

        const decision = {
          schema: 'WorkflowAttemptRecoveryDecision/v1',
          work_id: id,
          work_item_id: boundWork.binding.provider_work_item_id,
          source_revision: boundWork.binding.work_source_revision,
          scope_id: boundWork.binding.scope_id,
          ac_ids: [...boundWork.binding.ac_ids],
          action_id: item.request.action_id,
          host_attempt_id: noEffectAttempt.attempt_id,
          provider_evidence: providerEvidence,
          outcome: 'no_effect',
          retry_lease: {
            ticket_id: noEffectAttempt.lease.ticket_id,
            thread_id: noEffectAttempt.lease.thread_id,
            generation: noEffectAttempt.lease.generation + 1,
          },
          decided_by: noEffectAttempt.lease.thread_id,
          decided_at: inspectedAt,
          reason: 'This fixture made no provider call after the approval-free local reservation.',
        };

        writeFileSync(path.join(fixture.root, proofPath), proofBytes, { flag: 'wx' });
        writeFileSync(path.join(fixture.root, decisionPath), JSON.stringify(decision), { flag: 'wx' });
        await reconcileUnissuedLocalSessionAction({
          root: fixture.root,
          proofPath,
          store: host,
          identity,
          journal,
          configDigest: runtimeConfigDigest(fixture.config),
        });

        if (!reserveLastRetry && retryIndex + 1 === retryCount) break;
        const retryReservation = await reserveCurrentItem();

        if (
          retryReservation.receipt.attempt.previous_attempt_id !== noEffectAttempt.attempt_id ||
          retryReservation.receipt.attempt.request_digest !== noEffectAttempt.request_digest ||
          retryReservation.receipt.attempt.lease.generation !== noEffectAttempt.lease.generation + 1
        )
          throw new Error('No-effect fixture retry differs from the exact current-action fence');
        reservation = retryReservation;
      }

      return { item, reservation };
    };

    if (options?.noEffectRetry) {
      const { item, reservation } = await reconcileCurrentUnissuedItem(
        options.noEffectRetries ?? 1,
        options.noEffectRetry === 'same-slot',
      );

      if (options.noEffectRetry === 'same-slot') {
        const finalRetryReservation = reservation;
        completeNoEffectRetry = async (observation) => {
          const execution = await openAdmittedSessionExecution(fixture.root, host, 'sample', id);
          const capability = execution.composition.workflowExecutionCapability;

          if (!capability) throw new Error('No-effect fixture retry completion capability is unavailable');
          await completeWorkflowAssignmentForSession(capability, finalRetryReservation, observation);
        };

        journal = requireSnapshot(
          ledger.issueWave(id, 1, journal.version, { [item.request.action_id]: finalRetryReservation }),
        );
      } else journal = requireSnapshot(ledger.issueWave(id, 1, journal.version));
    } else journal = requireSnapshot(ledger.issueWave(id, 1, journal.version));
    const suspendedStepId = journal.state.step_id;

    if (suspendedStepId === null) throw new Error('Initial fixture workflow has no suspended synthesis step');
    const suspendedObservations: SessionBridgeObservation[] = [];

    for (const item of journal.state.items) {
      if (!item.issue_id) throw new Error('Initial fixture synthesis issue ID is absent');
      const summary = 'Accepted isolated task synthesis prerequisite';

      const observation: SessionBridgeObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: item.issue_id,
        agent_id: 'fixture:' + item.request.role,
        tool_call_ref: 'fixture:failed-final-synthesis-' + item.request.action_id,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: [],
      };

      if (item.host_reservation)
        Object.assign(observation, {
          host_attempt_id: item.host_reservation.receipt.attempt.attempt_id,
          changed_paths: [],
        });

      if (
        item.host_reservation &&
        completeNoEffectRetry &&
        item.request.action_id === journal.state.items[0]?.request.action_id
      )
        await completeNoEffectRetry(observation);

      if (finishAtReport && options?.noEffectRetry === 'same-slot') {
        await finishAtReport(observation, source);

        return;
      }

      journal = requireSnapshot(ledger.report(id, 1, journal.version, observation, source));
      suspendedObservations.push(observation);
    }

    await bridge.resume(suspendedStepId, suspendedObservations, source);
    journal = sync();
    let tracedHost: HostStateSnapshot | null = null;

    if (!testerPasses) {
      const intake = host.readHostStateSnapshot(identity);

      if (!intake.ledger) throw new Error('Failed-final fixture has no admitted ledger');
      // Persist a real intermediate phase through the same transition/CAS owners,
      // before the public prewriter reports attach the plan references.
      tracedHost = host.compareAndSwapHostState({
        expectedWork: intake.workVersion,
        expectedLedger: intake.ledgerVersion,
        expectedMaintenanceGeneration: intake.maintenanceGeneration,
        expectedSessionJournal: { attempt: 1, version: journal.version },
        nextWork: host.projectLifecycleTransition(
          requireWork(intake),
          'TRACE',
          'Fixture begins accepted Source planning.',
        ),
        nextLedger: { ...intake.ledger, revision: intake.ledger.revision + 1 },
      });
    }

    if (options?.noEffectRetry === 'two-slots') await reconcileCurrentUnissuedItem(1, false);
    let tracedPlanHost: HostStateSnapshot | null = null;
    const projectPlanning = host.projectLifecycleTransition.bind(host);

    const planningObserver = options?.capturePlanningTrace
      ? spyOn(host, 'projectLifecycleTransition').mockImplementation((...args) => {
          if (args[1] === 'PLAN') tracedPlanHost = host.readHostStateSnapshot(identity);

          return projectPlanning(...args);
        })
      : undefined;

    let planningFailure: { readonly error: unknown } | undefined;

    try {
      journal = await runPrewriterFixtureInProcess(
        {
          args,
          publicRun,
          sync,
          repositoryRoot: fixture.root,
          workId: id,
          attempt: 1,
          work,
        },
        { ledger, bridge, source },
      );
    } catch (error) {
      planningFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            planningObserver?.mockRestore();

            return undefined;
          },
        ],
        planningFailure,
      );
    }

    const plannedHost = !testerPasses ? host.readHostStateSnapshot(identity) : null;

    const sourceRoot = options?.bindWriterSource
      ? await options.bindWriterSource({
          root: fixture.root,
          config: fixture.config,
          store: host,
          database: fixture.database,
          identity,
          journal,
        })
      : fixture.root;

    const issuedWriter = requireRecord(
      await publicRun([
        ...args,
        '--issue-wave',
        'true',
        '--expected-revision',
        String(journal.version.revision),
        '--expected-digest',
        journal.version.digest,
      ]),
      'Issued writer result',
    );

    const issuedActions = issuedWriter.issued_actions;

    if (!Array.isArray(issuedActions) || issuedActions.length !== 1)
      throw new Error('Expected one configured writer issue');
    journal = sync();
    const writer = journal.state.items[0];

    if (!writer?.host_reservation || !writer.issue_id)
      throw new Error('Writer issue has no persisted Host reservation');
    const attemptId = writer.host_reservation.receipt.attempt.attempt_id;

    if (validatorsPass) {
      const sourcePath = path.join(sourceRoot, 'AGENT.sidecar.md');
      writeFileSync(
        sourcePath,
        Buffer.concat([readFileSync(sourcePath), Buffer.from('\nSynthetic final-assurance fixture implementation.\n')]),
      );
    }

    const writerSummary = validatorsPass
      ? 'The admitted fixture writer updated its owned AGENT.sidecar.md.'
      : 'The admitted writer completed with no Source byte changes.';

    const writerObservation: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: writer.request.action_id,
      issue_id: writer.issue_id,
      agent_id: 'fixture:failed-final-writer',
      tool_call_ref: 'fixture:failed-final-writer-' + writer.issue_id,
      status: 'reported_complete',
      summary: writerSummary,
      output_digest: canonicalJsonDigest(writerSummary),
      evidence_refs: ['local://fixture/failed-final-writer'],
      host_attempt_id: attemptId,
      changed_paths: validatorsPass ? ['AGENT.sidecar.md'] : [],
    };

    const writerReport = `.agent/work/${id}/failed-final-writer.json`;

    if (finishAtReport && options?.noEffectRetry !== 'same-slot') {
      const execution = await openAdmittedSessionExecution(fixture.root, host, 'sample', id);
      const capability = execution.composition.workflowExecutionCapability;

      if (!capability) throw new Error('No-effect writer completion capability is unavailable');
      await completeWorkflowAssignmentForSession(capability, writer.host_reservation, writerObservation);
      await finishAtReport(
        writerObservation,
        snapshotDeclaredSources(requireSafeRepositoryAccess(fixture.root), work.lifecycle.scope.allowed_paths),
      );

      return;
    }

    const expectedWriterVersion = journal.version;

    const submitWriterReport = (candidate = writerObservation) => {
      writeFileSync(path.join(fixture.root, writerReport), JSON.stringify(candidate));

      return publicRun([
        ...args,
        '--report',
        writerReport,
        '--expected-revision',
        String(expectedWriterVersion.revision),
        '--expected-digest',
        expectedWriterVersion.digest,
      ]);
    };

    if (options?.verifyWriterReport) {
      await options.verifyWriterReport({ observation: writerObservation, submit: submitWriterReport });
      await bridge.close();
      bridge = undefined;
      close(true);

      return;
    }

    await submitWriterReport();
    journal = sync();
    journal = requireSnapshot(ledger.issueWave(id, 1, journal.version));

    const reportFocused = async (
      item: MastraSessionLedgerState['items'][number],
      summary: string,
      status: 'reported_failed' | 'reported_complete',
      evidenceRef: string,
      actor: string,
    ) => {
      if (!item.issue_id) throw new Error('Focused fixture issue ID is absent');

      const observation: SessionBridgeObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: item.issue_id,
        agent_id: actor,
        tool_call_ref: `${actor}-${item.issue_id}`,
        status,
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: [evidenceRef],
      };
      // These readonly unit reports use the existing native Journal/engine boundary.
      // Writer completion and delivery preparation retain their public CLI effects.

      if (item.request.stage_id === 'validate_focused' || item.request.stage_id === 'test_task') {
        if (item.host_reservation) throw new Error('Focused readonly report unexpectedly owns a Host assignment');

        const currentSource = snapshotDeclaredSources(
          requireSafeRepositoryAccess(sourceRoot),
          work.lifecycle.scope.allowed_paths,
        );

        journal = ledger.report(id, 1, journal.version, observation, currentSource);

        if (journal.resume_status === 'ready_to_resume') {
          if (!bridge || !journal.state.step_id) throw new Error('Focused report has no suspended native engine');
          await bridge.resume(
            journal.state.step_id,
            journal.state.items.map((entry) => {
              if (!entry.observation) throw new Error('Ready focused wave has an unreported action');

              return entry.observation;
            }),
            currentSource,
          );
          journal = sync();
        }

        return journal;
      }

      const reportPath = `.agent/work/${id}/focused-${item.request.action_id}.json`;
      writeFileSync(path.join(fixture.root, reportPath), JSON.stringify(observation));
      await publicRun([
        ...args,
        '--report',
        reportPath,
        '--expected-revision',
        String(journal.version.revision),
        '--expected-digest',
        journal.version.digest,
      ]);
      journal = sync();

      return journal;
    };

    journal = await reportFailedFinalValidatorWave({
      journal,
      outcome,
      report: (item, summary, status) =>
        reportFocused(
          item,
          summary,
          status,
          validatorsPass
            ? 'local://fixture/synthetic-validator-caller-report'
            : 'local://fixture/failed-final-validator',
          `fixture:${outcome}-final-validator-${item.request.assignment_index}`,
        ),
    });

    if (validatorsPass) {
      journal = requireSnapshot(ledger.issueWave(id, 1, journal.version));

      if (journal.state.items.length !== 1 || journal.state.items[0]?.request.stage_id !== 'test_task')
        throw new Error('Expected the configured single tester wave after validator completion');
      const tester = journal.state.items[0];
      const reportLabel = testerPasses ? 'synthetic-tester-caller-report' : 'failed-tester-caller-report';
      const evidenceRef = 'local://fixture/' + reportLabel;

      const summary = JSON.stringify({
        schema: 'VidaTesterVerdict/v1',
        status: testerPasses ? 'pass' : 'fail',
        evidence_refs: [evidenceRef],
      });

      await reportFocused(
        tester,
        summary,
        testerPasses ? 'reported_complete' : 'reported_failed',
        evidenceRef,
        'fixture:' + reportLabel,
      );

      if (testerPasses) {
        journal = requireSnapshot(ledger.issueWave(id, 1, journal.version));

        if (journal.state.items.length !== 1 || journal.state.items[0]?.request.stage_id !== 'prepare_delivery')
          throw new Error('Expected the configured single delivery proposal wave after tester completion');

        const delivery = journal.state.items[0],
          deliveryEvidence = 'local://fixture/synthetic-delivery-proposal';

        if (!options?.stopAfterDeliveryIssue)
          await reportFocused(
            delivery,
            JSON.stringify({
              schema: 'VidaDeliveryProposal/v1',
              created: [],
              modified: ['AGENT.sidecar.md'],
              deploy: ['AGENT.sidecar.md'],
              do_not_deploy: [],
              destination: 'isolated-fixture',
              order: ['AGENT.sidecar.md'],
              post_deployment_checks: ['Synthetic caller proposal only; no deployment or Runtime acceptance.'],
              evidence_refs: [deliveryEvidence],
            }),
            'reported_complete',
            deliveryEvidence,
            'fixture:synthetic-delivery-proposal',
          );
      }
    }

    await bridge.close();
    bridge = undefined;

    const result = {
      root: fixture.root,
      config: fixture.config,
      store: host,
      ledger,
      producerInput,
      database: fixture.database,
      identity,
      journal,
      args,
      admittedHost: admitted.host,
      tracedHost,
      tracedPlanHost,
      plannedHost,
      close,
    };

    markInitialSourceTimingPhase('fixture.engine.complete');

    if (options?.preparationInputs === false) return result;
    const { preparationPath } = await writeFailedFinalPreparationInputs({ root: fixture.root, work, attempt: 1 });
    markInitialSourceTimingPhase('fixture.ready');

    return { ...result, preparationPath };
  } catch (error) {
    const cleanupErrors: unknown[] = [];

    try {
      await bridge?.close();
    } catch (failure) {
      cleanupErrors.push(failure);
    }

    try {
      close(false);
    } catch (failure) {
      cleanupErrors.push(failure);
    }

    if (cleanupErrors.length)
      throw new AggregateError([error, ...cleanupErrors], 'Failed-final fixture setup and cleanup failed', {
        cause: error,
      });
    throw error;
  }
}
