import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliWorkspaceDatabase,
  assertCliWorkspaceDatabaseFile,
} from './workspace-database-cli.ts';
import {
  hasExpectedRecoveryEnvelopeKeys,
  hasRecoveryApplyVersions,
  hasRecoveryOwner,
  isRecoveryText,
  parseRecoveryArguments,
} from './recovery-request-fields.ts';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.ts';
import type { CanonicalJsonObject } from '../src/contracts/canonical-json-core.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
} from '../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { sessionHandoffDatabasePath } from '../src/config/project-paths.ts';
import { readAdmittedSessionIntakeForWork } from '../src/orchestration/admitted-session-execution.ts';
import { readLocalSourceWriteAuthorization } from '../src/orchestration/local-source-authorization.ts';
import { validateFailedPrewriterRecoveryBasis } from '../src/orchestration/failed-prewriter-recovery.ts';
import type { StateVersion, WorkIdentity, WorkState } from '../src/host-state.ts';
import type { MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { snapshotDeclaredSources, snapshotRuntimePackageSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { readSessionEngineSnapshot } from '../src/orchestration/session-engine-snapshot.ts';
import { buildSessionBridgeRequest, sessionBridgeRunId } from '../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../src/orchestration/configured-context.ts';
import { createSessionActionProjector, type SessionHandoffContext } from '../src/orchestration/session-handoff.ts';
import type { SessionBridgeSnapshot } from '../src/orchestration/mastra-session-bridge.ts';
import { parseWorkItemSelection } from './continue-initial-source.ts';

type RecoveryBase = {
  readonly schema: 'FailedPrewriterOwnerRecoveryRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly nativeSessionHandle: string;
};

type InspectRecoveryRequest = RecoveryBase & { readonly mode: 'inspect' };

type ApplyRecoveryRequest = RecoveryBase & {
  readonly mode: 'apply';
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
};

type RecoveryRequest = InspectRecoveryRequest | ApplyRecoveryRequest;

function requireRecovery(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(`failed prewriter owner recovery: ${message}`);
}

function same(left: unknown, right: unknown): boolean {
  return canonicalJsonDigest(left) === canonicalJsonDigest(right);
}

function hasRecoveryBaseFields(value: CanonicalJsonObject): value is CanonicalJsonObject & RecoveryBase {
  return (
    value.schema === 'FailedPrewriterOwnerRecoveryRequest/v1' &&
    hasRecoveryOwner(value) &&
    isRecoveryText(value.nativeSessionHandle, 256)
  );
}

function parseRecoveryRequest(value: unknown, mode: 'inspect' | 'apply'): RecoveryRequest {
  const expectedKeys =
    mode === 'inspect'
      ? 'attempt,identity,nativeSessionHandle,schema'
      : 'attempt,expectedJournal,expectedLedger,expectedMaintenanceGeneration,expectedWork,identity,nativeSessionHandle,schema';

  requireRecovery(
    hasExpectedRecoveryEnvelopeKeys(value, expectedKeys) && hasRecoveryBaseFields(value),
    'request shape or owner invalid',
  );

  const base: RecoveryBase = {
    schema: value.schema,
    identity: value.identity,
    attempt: value.attempt,
    nativeSessionHandle: value.nativeSessionHandle,
  };

  if (mode === 'inspect') return { ...base, mode: 'inspect' };

  if (!hasRecoveryApplyVersions(value))
    throw Error('failed prewriter owner recovery: expected Host and Journal versions invalid');

  return {
    ...base,
    mode: 'apply',
    expectedWork: value.expectedWork,
    expectedLedger: value.expectedLedger,
    expectedJournal: value.expectedJournal,
    expectedMaintenanceGeneration: value.expectedMaintenanceGeneration,
  };
}

function retainedSourceApproval(work: WorkState, intake: unknown) {
  const approvals = work.lifecycle.references.filter(
    (item) =>
      item.kind === 'execution_approval' &&
      item.disposition === 'current' &&
      item.decision === 'approved' &&
      item.artifact_schema === 'LocalSourceWriteAuthorization/v1',
  );

  const [approval] = approvals;
  requireRecovery(
    approvals.length === 1 &&
      approval !== undefined &&
      isPlainRecord(intake) &&
      approval.path === intake.source_authorization_path &&
      approval.scope_id === work.binding.scope_id &&
      approval.source_revision === work.binding.work_source_revision,
    'retained human Source authority differs from the protected intake',
  );

  return approval;
}

function recoveryRequestEnvelope<T extends RecoveryRequest>(request: T): Omit<T, 'mode'> {
  const { mode: _mode, ...envelope } = request;

  return envelope;
}

type RecoveryOwner = Pick<RecoveryBase, 'identity' | 'attempt' | 'nativeSessionHandle'>;

type RecoveryContext = ReturnType<typeof recoveryContext>;

function recoveryContext(root: string, request: RecoveryOwner, projectDigest: string, work: WorkState) {
  const { identity, nativeSessionHandle } = request;
  const { binding } = work;
  const config = loadRuntimeConfig(root);
  const project = loadProjectSetContext(root, config, identity.repository_id, identity.project_ids);
  const intake = readAdmittedSessionIntakeForWork(root, work);
  const selection = parseWorkItemSelection(intake.work_item, binding.team_id);
  requireRecovery(
    runtimeConfigDigest(config) === binding.config_digest &&
      project.project_context_digest === projectDigest &&
      project.integrations_digest === identity.integrations_digest &&
      same(project.project_ids, [selection.project]) &&
      deriveWorkspaceId(project.repository_id, root) === work.workspace_id &&
      intake.native_session_handle === nativeSessionHandle,
    'original context or current configuration differs',
  );

  return { config, selection, intake };
}

function verifyRetainedPermission(
  root: string,
  request: RecoveryOwner,
  work: WorkState,
  intake: RecoveryContext['intake'],
) {
  const { identity, attempt, nativeSessionHandle } = request;
  const { binding } = work;
  const approval = retainedSourceApproval(work, intake);
  const retained = readLocalSourceWriteAuthorization(root, approval.path);
  const authority = retained.authorization;
  const mismatch = 'retained human permission, owner or exact Source scope differs';
  requireRecovery(
    retained.sha256 === approval.sha256 &&
      authority.action === 'source.write' &&
      authority.work_id === identity.work_id &&
      authority.attempt === attempt &&
      authority.native_session_handle === nativeSessionHandle,
    mismatch,
  );
  requireRecovery(
    authority.scope_digest === binding.work_source_revision &&
      authority.config_digest === binding.config_digest &&
      authority.workflow_id === binding.workflow_id &&
      authority.user_instruction_ref === approval.record_id &&
      approval.principal === `local-session:${canonicalJsonDigest(nativeSessionHandle)}` &&
      same([...authority.implementation_paths].sort(), [...binding.implementation_paths].sort()),
    mismatch,
  );
}

function verifySourceContracts(root: string, work: WorkState, journal: MastraSessionLedgerState) {
  const { binding } = work;
  const access = requireSafeRepositoryAccess(root);
  const { scope, acceptance } = work.contracts;
  const source = snapshotDeclaredSources(access, work.lifecycle.scope.allowed_paths);
  requireRecovery(
    scope.sha256 === binding.scope_contract_digest &&
      acceptance.sha256 === binding.acceptance_manifest_digest &&
      sha256Hex(access.readBytes(scope.path, 'accepted scope')) === scope.sha256 &&
      sha256Hex(access.readBytes(acceptance.path, 'accepted manifest')) === acceptance.sha256 &&
      source.digest === binding.work_source_revision &&
      same(source, journal.source_scope),
    'accepted contracts or current Source differ',
  );

  return source.digest;
}

function verifyRuntimeInventory({ config, intake }: RecoveryContext, binding: WorkState['binding']) {
  const packageAccess = runtimePackageAccess();
  const bundle = config.runtime.bundle;
  const paths = runtimePackageCodePaths(bundle, packageAccess);
  const runtime = snapshotRuntimePackageSources(packageAccess, bundle, paths);
  requireRecovery(
    same(
      runtime.entries.map((entry) => entry.path),
      intake.runtime_code_paths,
    ) &&
      runtime.digest === binding.runtime_code_digest &&
      runtime.digest === binding.runtime_source_revision &&
      runtime.entries.find((entry) => entry.path === bundle + '/schemas/agent-runtime-config.v1.schema.json')
        ?.sha256 === binding.schema_digest,
    'admitted runtime inventory or bytes differ',
  );
}

function verifyCompletedWaves(
  root: string,
  { config, selection }: RecoveryContext,
  work: WorkState,
  journal: MastraSessionLedgerState,
  context: SessionHandoffContext,
  engine: SessionBridgeSnapshot,
) {
  const { binding } = work;
  const projector = createSessionActionProjector(config, selection, binding.workflow_id, work.lifecycle.risk);
  const waves = projector.executableWaveIndices();
  requireRecovery(engine.step_id === 'wave-' + waves[journal.completed.length], 'completed wave count differs');
  let offset = 0;

  for (const [position, wave] of journal.completed.entries()) {
    const waveIndex = waves[position];
    requireRecovery(waveIndex !== undefined && wave.step_id === 'wave-' + waveIndex, 'completed wave order differs');
    const actions = projector.actionsForWave(context, waveIndex, []);
    const priorResults = engine.observations.slice(0, offset);
    requireRecovery(actions.length > 0 && actions.length === wave.items.length, 'completed assignments differ');

    for (const [index, action] of actions.entries()) {
      const item = wave.items[index]!;

      const expected = buildSessionBridgeRequest({
        runId: engine.run_id,
        workflowId: binding.workflow_id,
        configDigest: binding.config_digest,
        context,
        waveIndex,
        action,
        configuredContext: configuredContextForStage(root, config, binding.workflow_id, action.stage_id, context),
        priorResults,
      });

      requireRecovery(
        same(item.request, expected) &&
          item.observation?.action_id === expected.action_id &&
          item.observation.issue_id === item.issue_id,
        'completed Mastra request or issuance differs',
      );
    }

    offset += actions.length;
  }
}

export function verifyFailedPrewriterCurrent(
  root: string,
  request: RecoveryOwner,
  projectDigest: string,
  work: WorkState,
  journal: MastraSessionLedgerState,
): void {
  const current = recoveryContext(root, request, projectDigest, work);
  verifyRetainedPermission(root, request, work, current.intake);
  const scopeDigest = verifySourceContracts(root, work, journal);
  verifyRuntimeInventory(current, work.binding);
  const { config, selection } = current;
  const { binding } = work;
  const context = { work_id: request.identity.work_id, attempt: request.attempt, scope_digest: scopeDigest };

  const engine = readSessionEngineSnapshot({
    repositoryRoot: root,
    config,
    selection,
    context,
    workflowId: binding.workflow_id,
    runId: sessionBridgeRunId(work.workspace_id, context, binding.workflow_id),
    lifecycleRisk: work.lifecycle.risk,
  });

  requireRecovery(
    engine?.status === 'suspended' &&
      engine.run_id === journal.run_id &&
      engine.step_id === journal.step_id &&
      same(
        engine.requests,
        journal.items.map((item) => item.request),
      ) &&
      same(
        engine.observations,
        journal.completed.flatMap((wave) => wave.items.map((item) => item.observation)),
      ),
    'suspended Mastra run or prewriter history differs',
  );

  verifyCompletedWaves(root, current, work, journal, context, engine);
}

export function recoverFailedPrewriterOwner(args: readonly string[]) {
  const { mode, root, requestPath } = parseRecoveryArguments(args, requireRecovery);
  const access = requireSafeRepositoryAccess(root);
  const bytes = access.readBytes(requestPath, 'failed prewriter owner recovery request');
  requireRecovery(bytes.length > 0 && bytes.length <= 32768, 'request exceeds bound');
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  const request = parseRecoveryRequest(parsed, mode);
  const config = loadRuntimeConfig(root);
  const project = loadProjectSetContext(root, config, request.identity.repository_id, request.identity.project_ids);

  if (
    !same(request.identity, {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: request.identity.work_id,
    })
  )
    throw Error('failed prewriter owner recovery: project identity differs');
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const file = sessionHandoffDatabasePath(root, config);
  assertCliWorkspaceDatabaseFile(access, file);
  const database = openCliWorkspaceDatabase(root, file, workspaceId, request.mode === 'inspect');

  try {
    const store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root);

    const verifyCurrent = (work: WorkState, journal: MastraSessionLedgerState): void => {
      verifyFailedPrewriterCurrent(root, request, project.project_context_digest, work, journal);
      requireRecovery(access.readBytes(requestPath, 'recovery request stability').equals(bytes), 'request changed');
    };

    if (request.mode === 'inspect') {
      const captured = store.readWorkSessionSnapshot(request.identity, request.attempt);
      const host = captured.host;
      const journal = captured.journal;
      requireRecovery(
        host.work && host.ledger && host.workVersion && host.ledgerVersion && journal,
        'original work unavailable',
      );
      validateFailedPrewriterRecoveryBasis({
        identity: request.identity,
        attempt: request.attempt,
        work: host.work,
        ledger: host.ledger,
        journal: journal.state,
        nativeSessionHandle: request.nativeSessionHandle,
        now: Date.now(),
      });
      verifyCurrent(host.work, journal.state);

      return {
        status: 'failed_prewriter_owner_recovery_ready',
        request: {
          ...recoveryRequestEnvelope(request),
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          expectedJournal: journal.version,
          expectedMaintenanceGeneration: host.maintenanceGeneration,
        },
        rights_granted: false,
        runtime_accepted: false,
      };
    }

    const result = store.recoverFailedPrewriterOwner({ ...recoveryRequestEnvelope(request), verifyCurrent });

    return {
      status: 'failed_prewriter_owner_recovered',
      work_version: result.workVersion,
      ledger_version: result.ledgerVersion,
      journal_version: result.journalVersion,
      failed_reports_preserved: true,
      source_bindings_changed: false,
      rights_granted: false,
      runtime_accepted: false,
    };
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}
