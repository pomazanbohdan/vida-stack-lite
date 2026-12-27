import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliWorkspaceDatabase,
} from './workspace-database-cli.js';
import type { SafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import type { AgentRuntimeConfig } from '../src/config/runtime-config.js';
import type { HostStateSnapshot, HostStateStore, StateVersion, WorkIdentity, WorkState } from '../src/host-state.js';
import type { InitialSourceContinuationLineageView as InitialLineage } from '../src/orchestration/admitted-development-packet.js';
import type { ConfiguredFrontierRecoveryView as ConfiguredLineage } from '../src/orchestration/failed-prewriter-transition.js';
import type { QualifiedRuntimeCodeContinuationRequest as QualifiedRequest } from '../src/orchestration/qualified-runtime-code-continuation.js';
import type { MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.js';
import type { SessionEngineBinding } from '../src/orchestration/session-engine-snapshot.js';
import { Buffer } from 'node:buffer';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.js';
import { loadRuntimeConfig, runtimePackageCodePaths } from '../src/config/runtime-config.js';
import { loadProjectSetContext } from '../src/config/project-context.js';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';

import { deriveWorkspaceId } from '../src/workspace-identity.js';
import { sessionHandoffDatabasePath } from '../src/config/project-paths.js';
import { finishWorkspaceDatabaseClose } from '../src/config/workspace-database-raw.js';
import type { DatabaseWorkOutcome } from '../src/config/workspace-database-raw.js';
import { readAdmittedSessionIntakeForWork } from '../src/orchestration/admitted-session-execution.js';
import {
  readInitialSourceContinuationLineageView,
  validateInitialSourceContinuationLineage,
  acceptedSourceAuthorizationRevision,
} from '../src/orchestration/admitted-development-packet.js';
import { readLocalSourceWriteAuthorization } from '../src/orchestration/local-source-authorization.js';
import { mastraLedgerStatus } from '../src/orchestration/persistent-session-handoff.js';
import {
  snapshotDeclaredSources,
  snapshotRuntimeManifestSources,
} from '../src/orchestration/scoped-source-snapshot.js';
import { validateCompletedSourceReportRecoveryCurrentWorkJoin } from '../src/orchestration/completed-source-report-recovery.js';
import {
  readInitialSourceContinuationSessionEngineSnapshot,
  readConfiguredContinuationSessionEngineSnapshot,
} from '../src/orchestration/session-engine-snapshot.js';
import {
  validateQualifiedRuntimeCodeContinuationRequest,
  validateQualifiedRuntimeCodeContinuationState,
  validateQualifiedRuntimeCodeEndpoints,
  refreshQualifiedRuntimeCodePreparedPlan,
} from '../src/orchestration/qualified-runtime-code-continuation.js';
import { verifyOrdinaryTerminalCodeAdoptionEvidence } from '../src/orchestration/terminal-assurance-evidence.js';
import { currentNativeSelfAttestation } from './runtime-config-rebind.ts';
import { verifyQualifiedRuntimeCodeEndpoints } from './recover-completed-source-report.ts';
import { runtimeManifestExecutableInventory } from '../tooling/maintained-source-inventory.js';
import { parseWorkItemSelection } from './continue-initial-source.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

const requireContinuation: (value: unknown, message: string) => asserts value = (value, message) => {
  if (!value) throw new Error('qualified runtime code continuation: ' + message);
};

const same = (left: unknown, right: unknown) => canonicalJsonDigest(left) === canonicalJsonDigest(right);
const sha = (bytes: string | Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

function requiredOption(values: Record<string, string>, key: string): string {
  const value = values[key];
  requireContinuation(isStringValue(value) && value.length > 0, `missing ${key}`);

  return value;
}

function json(access: SafeRepositoryAccess, ref: string, label: string) {
  const bytes = access.readBytes(ref, label);
  requireContinuation(bytes.length > 0 && bytes.length <= 64 * 1024 * 1024, 'reference size invalid');
  const value: unknown = JSON.parse(bytes.toString('utf8'));

  return { bytes, value };
}

function nativeManifestInputs(value: unknown): readonly unknown[] {
  requireContinuation(
    isPlainRecord(value) && Array.isArray(value.inputs),
    'native manifest input inventory is invalid',
  );

  return value.inputs;
}

function systemUpdateOperationId(value: unknown): string {
  requireContinuation(
    isPlainRecord(value) && isStringValue(value.operation_id),
    'system update operation ID is invalid',
  );

  return value.operation_id;
}

function state(store: HostStateStore, identity: WorkIdentity, attempt: number) {
  const snapshot = store.readWorkSessionSnapshot(identity, attempt);

  return { host: snapshot.host, journal: snapshot.journal };
}

function acceptedSourceOrigin(
  work: WorkState,
  journal: MastraSessionLedgerState,
  authorityRef: NonNullable<HostStateSnapshot['work']>['lifecycle']['references'][number],
  initial: InitialLineage | null,
  configured: ConfiguredLineage | null,
) {
  if (initial) return acceptedSourceAuthorizationRevision(work, journal, authorityRef, initial);
  requireContinuation(configured, 'configured continuation evidence unavailable');

  return acceptedSourceAuthorizationRevision(work, journal, authorityRef, configured);
}

function requireStableQualifiedRequest(
  candidate: QualifiedRequest,
  request: QualifiedRequest,
  planBytes: Buffer | undefined,
  access: SafeRepositoryAccess,
  relative: string,
): void {
  requireContinuation(
    same(candidate, request) && (!planBytes || access.readBytes(relative, 'frozen plan stability').equals(planBytes)),
    'frozen code adoption request changed',
  );
}

function verifyContinuationEngineSnapshot(
  binding: SessionEngineBinding,
  journal: { readonly version: StateVersion; readonly state: MastraSessionLedgerState },
  host: HostStateSnapshot,
  work: WorkState,
  initial: InitialLineage | null,
  configured: ConfiguredLineage | null,
): void {
  if (initial) {
    requireContinuation(initial.completedSourceReportRecovery, 'completed original Source report unavailable');
    validateInitialSourceContinuationLineage(
      work,
      initial.receipt,
      journal.state,
      initial.frontierCodeRebind,
      initial.completedSourceReportRecovery,
      initial.runtimeCodeContinuations,
    );
    validateCompletedSourceReportRecoveryCurrentWorkJoin(
      host,
      journal,
      initial.receipt,
      initial.frontierCodeRebind,
      initial.completedSourceReportRecovery,
    );
    readInitialSourceContinuationSessionEngineSnapshot(
      binding,
      initial.receipt,
      { ...journal, resume_status: mastraLedgerStatus(journal.state) },
      host,
      initial.frontierCodeRebind,
      initial.completedSourceReportRecovery,
    );

    return;
  }

  requireContinuation(configured, 'configured continuation evidence unavailable');
  readConfiguredContinuationSessionEngineSnapshot(binding, configured.original, configured.runtimeCodeContinuations);
}

/** Existing code-rebind owner; adoption never starts or reissues a workflow action. */
export async function runQualifiedRuntimeCodeContinuation(values: Record<string, string>) {
  if (requiredOption(values, '--mode') === 'inspect') return runQualifiedRuntimeCodeContinuationLocked(values);

  const access = requireSafeRepositoryAccess(requiredOption(values, '--project-root')),
    directory = '.agent/work/' + requiredOption(values, '--repair-id');

  if (requiredOption(values, '--mode') === 'plan') access.ensureDirectory(directory, 'qualified code plan owner');
  else access.assertDirectory(directory, 'existing qualified code plan owner');

  return access.withExclusiveLockAsync(
    directory + '/.qualified-code-plan-owner',
    'qualified code plan/apply owner',
    () => runQualifiedRuntimeCodeContinuationLocked(values),
  );
}

function qualifiedOldRuntimePaths(
  endpoint:
    | QualifiedRequest
    | import('../src/orchestration/completed-source-report-recovery.js').CompletedSourceReportRecoveryRequest
    | undefined,
  configured: ConfiguredLineage | null,
  config: AgentRuntimeConfig,
  parentManifest: unknown,
  parentManifestRef: string,
  parentInstallRef: string,
): readonly string[] {
  if (endpoint) return endpoint.currentRuntimeCodePaths;

  if (configured) {
    const sourceTransition = configured.original.request.sourceTransition.transition;

    requireContinuation(
      sourceTransition.schema === 'ConfiguredRuntimeEndpointTransition/v1' &&
        sourceTransition.successor_manifest_ref === parentManifestRef &&
        sourceTransition.system_update_ref === parentInstallRef,
      'configured parent native endpoint differs',
    );
  }

  return runtimeManifestExecutableInventory(nativeManifestInputs(parentManifest))
    .map((file) => config.runtime.bundle + '/' + file)
    .sort();
}

type CommitVerifier = Parameters<HostStateStore['commitQualifiedRuntimeCodeContinuation']>[1];

type CommitLineage = Parameters<CommitVerifier>[3];

interface ContinuationHistory {
  readonly initial: InitialLineage | null;
  readonly configured: ConfiguredLineage | null;
}

function continuationHistory(
  host: HostStateSnapshot,
  lineage: CommitLineage | undefined,
  cached: ContinuationHistory,
): ContinuationHistory {
  if (!lineage) return cached;

  const initial = lineage.initial
    ? {
        receipt: lineage.initial,
        frontierCodeRebind: lineage.frontier,
        completedSourceReportRecovery: lineage.completed,
      }
    : null;

  if (initial && host.runtimeCodeContinuations)
    Object.assign(initial, { runtimeCodeContinuations: host.runtimeCodeContinuations });

  const configured = lineage.configured ? { ...lineage.configured } : null;

  if (configured && host.runtimeCodeContinuations)
    Object.assign(configured, { runtimeCodeContinuations: host.runtimeCodeContinuations });

  return { initial, configured };
}

function assertOrdinaryHistory(
  store: HostStateStore,
  candidate: QualifiedRequest,
  lineage: CommitLineage | undefined,
): void {
  const historical = lineage
    ? lineage.delivered || lineage.completed
    : store.readDeliveredWorkContinuationReceipt(candidate.identity, candidate.attempt) ||
      store.readCompletedSourceReportRecoveryReceipt(candidate.identity, candidate.attempt);

  requireContinuation(!historical, 'ordinary terminal Work has a historical continuation');
}

function verifyParentEndpoint(
  candidate: QualifiedRequest,
  host: HostStateSnapshot,
  { initial, configured }: ContinuationHistory,
  config: AgentRuntimeConfig,
  access: SafeRepositoryAccess,
): void {
  const endpoint =
    host.runtimeCodeContinuations?.findLast((receipt) => receipt.request.attempt === candidate.attempt)?.request ??
    initial?.completedSourceReportRecovery?.record.request;

  if (endpoint) {
    requireContinuation(
      endpoint.currentManifestRef === candidate.oldManifestRef &&
        endpoint.currentManifestDigest === candidate.oldManifestDigest &&
        endpoint.currentInstallRef === candidate.oldInstallRef &&
        same(endpoint.currentRuntimeCodePaths, candidate.oldRuntimeCodePaths),
      'parent endpoint differs from adopted history',
    );
  } else {
    const parent = json(access, candidate.oldManifestRef, 'parent native manifest');
    requireContinuation(
      sha(parent.bytes) === candidate.oldManifestDigest &&
        same(
          qualifiedOldRuntimePaths(
            endpoint,
            configured,
            config,
            parent.value,
            candidate.oldManifestRef,
            candidate.oldInstallRef,
          ),
          candidate.oldRuntimeCodePaths,
        ),
      'parent inventory differs from the qualified request',
    );
  }
}

function verifySourceAuthority(
  root: string,
  candidate: QualifiedRequest,
  work: WorkState,
  journal: MastraSessionLedgerState,
  { initial, configured }: ContinuationHistory,
  ordinary: boolean,
): void {
  const authorityRefs = work.lifecycle.references.filter(
    (ref) =>
      ref.kind === 'execution_approval' &&
      ref.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      ref.disposition === 'current' &&
      ref.decision === 'approved',
  );

  const authorityRef = authorityRefs[0];
  requireContinuation(
    authorityRef && (!ordinary || authorityRefs.length === 1),
    'original human Source authority unavailable',
  );

  const retained = readLocalSourceWriteAuthorization(root, authorityRef.path),
    authority = retained.authorization;

  const origin = ordinary
    ? work.binding.work_source_revision
    : acceptedSourceOrigin(work, journal, authorityRef, initial, configured);

  requireContinuation(
    retained.sha256 === authorityRef.sha256 &&
      authority.scope_digest === origin &&
      authority.work_id === candidate.identity.work_id &&
      authority.attempt === candidate.attempt &&
      authority.native_session_handle === candidate.nativeSessionHandle &&
      same([...authority.implementation_paths].sort(), [...work.binding.implementation_paths].sort()),
    'original human permission or implementation scope differs',
  );
}

function buildQualifiedRequest(
  values: Record<string, string>,
  root: string,
  config: AgentRuntimeConfig,
  access: SafeRepositoryAccess,
  store: HostStateStore,
): QualifiedRequest {
  const project = loadProjectSetContext(
    root,
    config,
    config.repository.repository_id,
    requiredOption(values, '--projects').split(','),
  );

  const identity = {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: requiredOption(values, '--work-id'),
    },
    attempt = Number(requiredOption(values, '--attempt'));

  const current = state(store, identity, attempt),
    work = current.host.work;

  requireContinuation(work?.lease && current.journal, 'original owner and Journal unavailable');
  requireContinuation(current.journal.state.source_scope, 'original Journal Source scope unavailable');

  const parent = json(access, requiredOption(values, '--parent-manifest'), 'parent native manifest'),
    target = json(access, requiredOption(values, '--successor-manifest'), 'current native manifest'),
    self = currentNativeSelfAttestation();

  requireContinuation(self, 'current native self-attestation unavailable');

  const history = store.readQualifiedRuntimeCodeContinuations(identity, attempt),
    initial = readInitialSourceContinuationLineageView(store, identity, attempt),
    configured = store.readConfiguredFrontierRecoveryView(identity, attempt);

  const endpoint = history.at(-1)?.request ?? initial?.completedSourceReportRecovery?.record.request,
    oldPaths = qualifiedOldRuntimePaths(
      endpoint,
      configured,
      config,
      parent.value,
      requiredOption(values, '--parent-manifest'),
      requiredOption(values, '--parent-install'),
    );

  requireContinuation(
    !initial || initial.completedSourceReportRecovery,
    'completed original Source report unavailable',
  );
  const currentPaths = [...runtimePackageCodePaths(config.runtime.bundle)].sort();
  const update = json(access, requiredOption(values, '--system-update'), 'current system update').value;

  return validateQualifiedRuntimeCodeContinuationRequest({
    schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
    identity,
    attempt,
    nativeSessionHandle: work.lease.thread_id,
    leaseGeneration: work.lease.generation,
    expectedWork: current.host.workVersion,
    expectedLedger: current.host.ledgerVersion,
    expectedJournal: current.journal.version,
    expectedMaintenanceGeneration: current.host.maintenanceGeneration,
    originalSourceScopeDigest: work.binding.work_source_revision,
    journalSourceScopeDigest: current.journal.state.source_scope.digest,
    oldRuntimeCodeDigest: work.binding.runtime_code_digest,
    currentRuntimeCodeDigest: snapshotRuntimeManifestSources(target.value, config.runtime.bundle, currentPaths).digest,
    oldRuntimeCodePaths: [...oldPaths].sort(),
    currentRuntimeCodePaths: currentPaths,
    oldManifestRef: requiredOption(values, '--parent-manifest'),
    oldManifestDigest: sha(parent.bytes),
    oldInstallRef: requiredOption(values, '--parent-install'),
    currentManifestRef: requiredOption(values, '--successor-manifest'),
    currentManifestDigest: sha(target.bytes),
    currentInstallRef: requiredOption(values, '--system-update'),
    systemUpdateRef: requiredOption(values, '--system-update'),
    systemUpdateOperationId: systemUpdateOperationId(update),
    nativeSelfAttestationDigest: canonicalJsonDigest(self),
  });
}

function qualifiedContinuationResult(
  store: HostStateStore,
  request: QualifiedRequest,
  mode: string,
  repairId: string,
  adopted: boolean,
) {
  const current = state(store, request.identity, request.attempt);
  requireContinuation(current.journal, 'current Journal unavailable');

  const planned = ['plan', 'refresh'].includes(mode);

  return {
    schema: 'QualifiedRuntimeCodeContinuationResult/v1',
    status: adopted
      ? 'qualified_runtime_code_adopted'
      : planned
        ? 'qualified_runtime_code_planned'
        : 'qualified_runtime_code_ready',
    request_id: canonicalJsonDigest(request),
    work_version: current.host.workVersion,
    ledger_version: current.host.ledgerVersion,
    journal_version: current.journal.version,
    next_action: adopted
      ? { kind: 'inspect', work_id: request.identity.work_id, attempt: request.attempt }
      : planned
        ? { kind: 'apply', repair_id: repairId }
        : { kind: 'plan', repair_id: repairId },
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  };
}

async function runQualifiedRuntimeCodeContinuationLocked(values: Record<string, string>) {
  const root = requiredOption(values, '--project-root'),
    mode = requiredOption(values, '--mode'),
    repairId = requiredOption(values, '--repair-id');

  const config = loadRuntimeConfig(root),
    access = requireSafeRepositoryAccess(root);

  const applying = mode === 'apply',
    refreshing = mode === 'refresh',
    database = openCliWorkspaceDatabase(
      root,
      sessionHandoffDatabasePath(root, config),
      deriveWorkspaceId(config.repository.repository_id, root),
      !applying && !refreshing,
    );

  const relative = '.agent/work/' + repairId + '/qualified-runtime-code-continuation-plan.v1.json';
  let outcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

  try {
    const store = createCliHostStateStore(
      database,
      deriveWorkspaceId(config.repository.repository_id, root),
      undefined,
      undefined,
      undefined,
      undefined,
      root,
    );

    let request: QualifiedRequest;
    let planBytes: Buffer | undefined;

    if (applying) {
      const saved = json(access, relative, 'frozen qualified code continuation plan');
      planBytes = saved.bytes;
      request = validateQualifiedRuntimeCodeContinuationRequest(saved.value);
    } else {
      request = buildQualifiedRequest(values, root, config, access, store);
    }

    const project = loadProjectSetContext(root, config, request.identity.repository_id, request.identity.project_ids);
    requireContinuation(
      same(request.identity, {
        repository_id: project.repository_id,
        project_ids: project.project_ids,
        integrations_digest: project.integrations_digest,
        work_id: request.identity.work_id,
      }),
      'project context differs',
    );

    const cached = {
      initial: readInitialSourceContinuationLineageView(store, request.identity, request.attempt),
      configured: store.readConfiguredFrontierRecoveryView(request.identity, request.attempt),
    };

    const ordinarySourceRoot = () =>
      store.readCurrentTaskSourceBinding(request.identity, request.nativeSessionHandle, request.attempt)?.source_root ??
      root;

    const verify = (
      candidate: QualifiedRequest,
      host: HostStateSnapshot,
      journal: { readonly version: StateVersion; readonly state: MastraSessionLedgerState },
      lineage: CommitLineage | undefined,
      sourceRoot: string,
    ) => {
      requireStableQualifiedRequest(candidate, request, planBytes, access, relative);

      const work = validateQualifiedRuntimeCodeContinuationState(candidate, host, journal);

      const history = continuationHistory(host, lineage, cached);
      const { initial, configured } = history;
      requireContinuation(!initial || !configured, 'exact historical continuation unavailable');
      const ordinary = !initial && !configured;

      if (ordinary) assertOrdinaryHistory(store, candidate, lineage);
      verifyParentEndpoint(candidate, host, history, config, access);
      verifySourceAuthority(root, candidate, work, journal.state, history, ordinary);

      if (ordinary) {
        const endpoints = validateQualifiedRuntimeCodeEndpoints(
          verifyQualifiedRuntimeCodeEndpoints(root, config, access, candidate),
          candidate,
        );

        verifyOrdinaryTerminalCodeAdoptionEvidence(
          {
            repositoryRoot: root,
            sourceRoot,
            identity: candidate.identity,
            current: { host, journal: { ...journal, attempt: candidate.attempt } },
          },
          endpoints,
        );

        return endpoints;
      }

      const intake = readAdmittedSessionIntakeForWork(root, work),
        item = parseWorkItemSelection(intake.work_item, work.binding.team_id);

      const runId = work.execution.run_id;
      requireContinuation(isStringValue(runId) && runId.length > 0, 'original workflow run ID unavailable');

      const binding = {
        repositoryRoot: root,
        config,
        selection: {
          team: work.binding.team_id,
          kind: item.kind,
          intent: item.intent,
          project: item.project,
          risk_flags: item.risk_flags,
          labels: item.labels,
        },
        context: {
          work_id: candidate.identity.work_id,
          attempt: candidate.attempt,
          scope_digest: work.binding.work_source_revision,
        },
        workflowId: work.binding.workflow_id,
        runId,
        lifecycleRisk: work.lifecycle.risk,
      };

      verifyContinuationEngineSnapshot(binding, journal, host, work, initial, configured);
      requireContinuation(journal.state.source_scope, 'Journal Source scope unavailable');
      requireContinuation(
        same(
          snapshotDeclaredSources(
            access,
            journal.state.source_scope.entries.map((entry) => entry.path),
          ),
          journal.state.source_scope,
        ),
        'Source drift requires separate adoption',
      );

      return validateQualifiedRuntimeCodeEndpoints(
        verifyQualifiedRuntimeCodeEndpoints(root, config, access, candidate),
        candidate,
      );
    };

    let receipt = null;

    if (applying) receipt = store.commitQualifiedRuntimeCodeContinuation(request, verify);
    else {
      const current = state(store, request.identity, request.attempt);
      requireContinuation(current.journal, 'current Journal unavailable');
      const sourceRoot = cached.initial || cached.configured ? root : ordinarySourceRoot();
      verify(request, current.host, current.journal, undefined, sourceRoot);

      if (refreshing) {
        await refreshQualifiedRuntimeCodePreparedPlan({
          access,
          store,
          relative,
          request,
          expectedRequestId: requiredOption(values, '--expected-request-id'),
          verifyCurrent: () => {
            requireContinuation(current.journal, 'current Journal unavailable');
            requireContinuation(current.journal.state.source_scope, 'current Journal Source scope unavailable');

            const source = snapshotDeclaredSources(
              requireSafeRepositoryAccess(sourceRoot),
              current.journal.state.source_scope.entries.map((entry) => entry.path),
            );

            requireContinuation(
              same(source, current.journal.state.source_scope),
              'prepared refresh Source changed before replacement',
            );
            validateQualifiedRuntimeCodeEndpoints(
              verifyQualifiedRuntimeCodeEndpoints(root, config, access, request),
              request,
            );
          },
        });
      }

      if (mode === 'plan') {
        const encoded = JSON.stringify(request, null, 2) + '\n';

        if (access.fileExists(relative, 'qualified code plan presence'))
          requireContinuation(
            access.readBytes(relative, 'existing code plan').equals(Buffer.from(encoded)),
            'plan exists with different inputs',
          );
        else {
          access.ensureDirectory(path.posix.dirname(relative), 'qualified code plan owner');
          access.writeExclusive(relative, encoded, 'freeze qualified code continuation');
        }
      }
    }

    return qualifiedContinuationResult(store, request, mode, repairId, Boolean(receipt));
  } catch (error) {
    outcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      database,
      outcome,
      closeWorkspaceDatabaseWithAdmission,
      'Qualified runtime code continuation and admitted database close failed',
    );
  }
}
