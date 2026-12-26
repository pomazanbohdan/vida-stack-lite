import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { coordinationLedgerDigest, type CoordinationLedger } from '../../src/contracts/envelopes.ts';
import type { SessionBridgeSnapshot } from '../../src/orchestration/mastra-session-bridge.ts';
import { parseMastraSessionLedgerState } from '../../src/orchestration/mastra-session-ledger-codec.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import {
  projectConfiguredFrontierContinuationAction,
  validateClosedConfigTransitionProof,
  validateDeliveredWorkContinuationRequest,
  type ClosedConfigTransitionProof,
} from '../../src/orchestration/delivered-work-continuation.ts';
import type { WorkState } from '../../src/host-state.ts';
import type { ConfiguredFrontierReceipt } from '../../src/orchestration/delivered-work-continuation-repair.ts';
import type { DeliveredWorkContinuationRequest } from '../../src/orchestration/delivered-work-continuation.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import type { ScopedSourceSnapshot } from '../../src/orchestration/scoped-source-snapshot.ts';

function scope(
  entries: readonly { path: string; exists: boolean; bytes: number; sha256: string }[],
): ScopedSourceSnapshot {
  const body: Pick<ScopedSourceSnapshot, 'schema' | 'entries'> = { schema: 'ScopedSourceSnapshot/v1', entries };

  return { ...body, digest: canonicalJsonDigest(body) };
}

export function acceptedContinuation(root: string) {
  const config = loadRuntimeConfig(root),
    configuredProject = config.projects[0];

  if (!configuredProject) throw new Error('fixture project is missing');

  const project = configuredProject.project_id,
    workId = 'continuation-work',
    attempt = 4,
    workflowId = 'task_execution',
    runId = 'vida-original-configured-run',
    priorConfigDigest = '1'.repeat(64),
    targetConfigDigest = runtimeConfigDigest(config),
    originalScope = scope([{ path: 'src/example.ts', exists: true, bytes: 10, sha256: '2'.repeat(64) }]),
    currentScope = scope([{ path: 'src/example.ts', exists: true, bytes: 11, sha256: '3'.repeat(64) }]),
    selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'task',
      intent: 'task_execution',
      project,
      risk_flags: ['high'],
      labels: [],
    };

  const workItem = {
      schema: 'WorkItem/v1',
      id: workId,
      provider: 'fixture',
      provider_type: 'fixture',
      canonical_kind: selection.kind,
      intent: selection.intent,
      project_id: project,
      title: 'Continuation reader fixture',
      description: '',
      labels: [],
      risk_flags: ['high'],
    },
    intake = {
      schema: 'VidaLocalSessionIntake/v1',
      native_session_handle: 'fixture-session',
      risk: 'high',
      work_item: workItem,
      runtime_code_paths: [],
    },
    intakeBytes = Buffer.from(JSON.stringify(intake));

  writeFileSync(path.join(root, 'accepted-intake.json'), intakeBytes);

  const work: WorkState = {
    schema: 'WorkState/v1',
    workspace_id: deriveWorkspaceId(config.repository.repository_id, root),
    revision: 1,
    binding: {
      repository_id: config.repository.repository_id,
      project_ids: [project],
      integrations_digest: '3'.repeat(64),
      team_id: selection.team,
      workflow_id: workflowId,
      provider_work_item_id: workId,
      lifecycle_work_id: workId,
      work_item_digest: canonicalJsonDigest(workItem),
      work_source_revision: originalScope.digest,
      scope_id: 'continuation-scope',
      scope_contract_digest: '8'.repeat(64),
      acceptance_manifest_digest: '9'.repeat(64),
      ac_ids: [],
      implementation_paths: ['src/example.ts'],
      allowed_resources: ['file:src/example.ts'],
      config_digest: priorConfigDigest,
      runtime_source_revision: 'd'.repeat(64),
      schema_digest: 'a'.repeat(64),
      runtime_code_digest: 'b'.repeat(64),
    },
    contracts: {
      scope: { schema: 'ImplementationScope/v1', path: 'scope.json', sha256: '8'.repeat(64) },
      acceptance: { schema: 'AcceptanceManifest/v1', path: 'acceptance.json', sha256: '9'.repeat(64) },
      decisions: [],
    },
    lease: null,
    execution: {
      run_id: runId,
      input_digest: '4'.repeat(64),
      phase: 'execute',
      status: 'active',
      assignment_attempts: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'INTAKE',
      source_revision: originalScope.digest,
      next_action: 'Continue the accepted workflow.',
      route: 'R1',
      risk: 'high',
      change_kind: 'fix',
      config_binding: {
        config_digest: priorConfigDigest,
        schema_digest: 'a'.repeat(64),
        runtime_code_digest: 'b'.repeat(64),
      },
      scope: {
        scope_id: 'continuation-scope',
        allowed_paths: ['src/example.ts'],
        fingerprint_paths: ['src/example.ts'],
        implementation_paths: ['src/example.ts'],
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'continuation-epoch',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [],
    },
    artifacts: [
      {
        artifact_id: 'local-session-intake',
        schema: 'VidaLocalSessionIntake/v1',
        path: 'accepted-intake.json',
        sha256: createHash('sha256').update(intakeBytes).digest('hex'),
        stage_id: 'intake',
        source_revision: originalScope.digest,
        scope_id: 'continuation-scope',
        ac_ids: [],
      },
    ],
  };

  return {
    work,
    config,
    project,
    workId,
    attempt,
    workflowId,
    runId,
    priorConfigDigest,
    targetConfigDigest,
    originalScope,
    currentScope,
    selection,
  };
}

export function continuationReceipt(
  seed: ReturnType<typeof acceptedContinuation>,
  journal: MastraSessionLedgerState,
  beforeEngine: SessionBridgeSnapshot,
  currentRequests: SessionBridgeSnapshot['requests'],
): ConfiguredFrontierReceipt {
  const { work, config, project, workId, attempt, priorConfigDigest, targetConfigDigest, originalScope, currentScope } =
    seed;

  const beforeEntry = originalScope.entries[0],
    afterEntry = currentScope.entries[0];

  if (!beforeEntry || !afterEntry) throw new Error('fixture source scope entry is missing');

  const ledger: CoordinationLedger = {
    schema: 'CoordinationLedger/v1',
    workspace_id: work.workspace_id,
    revision: 1,
    open_generation: 1,
    next_sequence: 1,
    tickets: [],
    claims: [],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  };

  const successorLedger: CoordinationLedger = { ...ledger, revision: ledger.revision + 1 };

  const identity = {
      repository_id: config.repository.repository_id,
      project_ids: [project],
      integrations_digest: '3'.repeat(64),
      work_id: workId,
    },
    action = projectConfiguredFrontierContinuationAction({
      engine: beforeEngine,
      journal,
      targetConfigDigest,
      currentSourceScope: currentScope,
    }),
    transition: ClosedConfigTransitionProof['transition'] = {
      schema: 'RuntimeConfigDeliveryTransition/v1',
      operation_path: '.agent/work/config-transition/operation.json',
      operation_sha256: 'a'.repeat(64),
      operation_plan_digest: 'b'.repeat(64),
      request_id: 'continuation-request',
      request_digest: 'c'.repeat(64),
      report_digest: 'd'.repeat(64),
      source_snapshot_digest: 'e'.repeat(64),
      target_config_digest: targetConfigDigest,
      target_yaml_sha256: 'f'.repeat(64),
      receipt_path: '.agent/work/config-transition/receipt.json',
      receipt_sha256: '0'.repeat(64),
      fence: {
        schema: 'MaintenanceFence/v1',
        workspace_id: work.workspace_id,
        revision: 1,
        generation: 1,
        status: 'released',
        binding: {
          schema: 'MaintenanceFenceBinding/v1',
          project_ids: [project],
          operation_id: 'continuation-operation',
          manifest_digest: '1'.repeat(64),
          request_digest: '2'.repeat(64),
          bindings_digest: '3'.repeat(64),
          closure_digest: '4'.repeat(64),
          bundle_digest: '5'.repeat(64),
        },
        token_digest: '6'.repeat(64),
      },
      native_self_attestation_digest: '7'.repeat(64),
      runtime_accepted: false,
    },
    sourceTransition = validateClosedConfigTransitionProof({
      status: 'closed_config_transition_proven',
      operation_id: 'continuation-operation',
      baseline_config_digest: priorConfigDigest,
      transition,
      transition_digest: canonicalJsonDigest(transition),
      caller_owner_cas_required: true,
      runtime_accepted: false,
      writes_host_state: false,
    }),
    request: DeliveredWorkContinuationRequest = validateDeliveredWorkContinuationRequest({
      schema: 'DeliveredWorkContinuationRequest/v1',
      identity,
      attempt,
      nativeSessionHandle: 'fixture-session',
      expectedWork: { revision: work.revision, digest: canonicalJsonDigest(work) },
      expectedLedger: { revision: ledger.revision, digest: coordinationLedgerDigest(ledger) },
      expectedJournal: { revision: 1, digest: canonicalJsonDigest(journal) },
      expectedMaintenanceGeneration: 1,
      priorConfigDigest,
      targetConfigDigest,
      targetSchemaDigest: '9'.repeat(64),
      targetProjectContextDigest: 'a'.repeat(64),
      priorRuntimeCodeDigest: 'b'.repeat(64),
      targetRuntimeCodeDigest: 'c'.repeat(64),
      forwardOperationId: sourceTransition.operation_id,
      parentManifestDigest: transition.fence.binding.manifest_digest,
      successorManifestDigest: transition.fence.binding.bundle_digest,
      currentSourceScope: currentScope,
      authorizedSourceChanges: [
        {
          path: 'src/example.ts',
          kind: 'changed',
          before: beforeEntry,
          after: afterEntry,
        },
      ],
      sourceTransition,
      action,
      originalRequestPointer: 'fixture:continuation-request',
    }),
    beforeBytes = Buffer.from(canonicalJson(beforeEngine)),
    successorJournal: MastraSessionLedgerState = {
      ...journal,
      source_scope: currentScope,
      items: currentRequests.map((item) => ({ request: item, issue_id: null, observation: null })),
    },
    successorWork: WorkState = {
      ...work,
      revision: work.revision + 1,
      binding: {
        ...work.binding,
        work_source_revision: currentScope.digest,
        config_digest: targetConfigDigest,
        runtime_source_revision: 'c'.repeat(64),
        runtime_code_digest: 'c'.repeat(64),
      },
      lifecycle: {
        ...work.lifecycle,
        revision: work.lifecycle.revision + 1,
        source_revision: currentScope.digest,
        config_binding: {
          ...work.lifecycle.config_binding,
          config_digest: targetConfigDigest,
          runtime_code_digest: 'c'.repeat(64),
        },
      },
    },
    workVersion = { revision: successorWork.revision, digest: canonicalJsonDigest(successorWork) },
    ledgerVersion = { revision: successorLedger.revision, digest: coordinationLedgerDigest(successorLedger) },
    journalVersion = { revision: 2, digest: canonicalJsonDigest(successorJournal) },
    requestDigest = canonicalJsonDigest(request);

  return {
    schema: 'DeliveredWorkContinuationReceipt/v1',
    continuation_id: canonicalJsonDigest({
      identity: request.identity,
      attempt,
      action_id: action.request.action_id,
      transition_digest: request.sourceTransition.transition_digest,
    }),
    attempt,
    request_digest: requestDigest,
    authorization: {
      schema: 'VidaDeliveredWorkContinuationAuthorization/v1',
      request_digest: requestDigest,
      principal: 'fixture-read-only-projector',
      action_digest: canonicalJsonDigest(action),
      transition_digest: request.sourceTransition.transition_digest,
    },
    request,
    prior_work: work,
    prior_ledger: ledger,
    prior_journal: parseMastraSessionLedgerState(journal),
    prior_work_version: request.expectedWork,
    prior_ledger_version: request.expectedLedger,
    prior_journal_version: request.expectedJournal,
    historical_capture: null,
    frontier_snapshot: {
      snapshot_bytes_base64: beforeBytes.toString('base64'),
      snapshot_sha256: createHash('sha256').update(beforeBytes).digest('hex'),
    },
    successor_work: successorWork,
    successor_ledger: successorLedger,
    successor_binding: successorWork.binding,
    successor_journal: successorJournal,
    work_version: workVersion,
    ledger_version: ledgerVersion,
    journal_version: journalVersion,
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
    status: 'action_ready',
  };
}
