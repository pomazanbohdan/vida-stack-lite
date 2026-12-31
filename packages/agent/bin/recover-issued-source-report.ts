import { ledgerDrainActive } from '../src/config/host-ledger-rollover-schema.ts';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
} from '../src/orchestration/mastra-session-bridge-contract.ts';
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
import { cliErrorResult } from './cli-metadata.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import type { CanonicalJsonObject } from '../src/contracts/canonical-json-core.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { sessionHandoffDatabasePath } from '../src/config/project-paths.ts';
import { parseScopedSourceSnapshot, snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { compareScopedSourceSnapshots } from '../src/orchestration/scoped-source-snapshot-comparison.ts';
import { resolveCurrentTaskSourceFileRoot } from '../src/orchestration/task-source-binding.ts';
import type {
  ExpiredIssuedSourceReportRecoveryRequest,
  ExpiredIssuedSourceReportRecoveryState,
} from '../src/orchestration/expired-issued-source-report-recovery.ts';
import type { WorkIdentity } from '../src/host-state.ts';

type RecoveryBase = {
  readonly schema: 'IssuedSourceReportRecoveryRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly hostAttemptId: string;
  readonly nativeSessionHandle: string;
  readonly leaseGeneration: number;
  readonly reportPath: string;
  readonly decisionPointer: string;
};

type InspectRecoveryRequest = RecoveryBase;

type ApplyRecoveryRequest = RecoveryBase & {
  readonly expectedWork: { readonly revision: number; readonly digest: string };
  readonly expectedLedger: { readonly revision: number; readonly digest: string };
  readonly expectedJournal: { readonly revision: number; readonly digest: string };
  readonly expectedMaintenanceGeneration: number;
};

type RecoveryRequest = InspectRecoveryRequest | ApplyRecoveryRequest;

function isApplyRecoveryRequest(value: RecoveryRequest): value is ApplyRecoveryRequest {
  return 'expectedWork' in value;
}

function requireRecovery(condition: boolean, message: string): asserts condition {
  if (!condition) throw Error(`issued Source report recovery: ${message}`);
}

type Comparable = WorkIdentity | ApplyRecoveryRequest['expectedWork'] | SessionBridgeObservation | string | null;

function same(left: Comparable, right: Comparable): boolean {
  return canonicalJsonDigest(left) === canonicalJsonDigest(right);
}

function isRecoveryReportPath(reportPath: CanonicalJsonObject[string] | undefined): boolean {
  return (
    isRecoveryText(reportPath, 512) &&
    !reportPath.includes('\\') &&
    !reportPath.startsWith('/') &&
    !/^[A-Za-z]:/.test(reportPath) &&
    reportPath.split('/').every((part: string) => part.length > 0 && part !== '.' && part !== '..')
  );
}

function hasRecoveryBaseFields(value: CanonicalJsonObject): value is CanonicalJsonObject & RecoveryBase {
  return (
    value.schema === 'IssuedSourceReportRecoveryRequest/v1' &&
    hasRecoveryOwner(value) &&
    isRecoveryText(value.actionId, 256) &&
    isRecoveryText(value.issueId, 256) &&
    isRecoveryText(value.hostAttemptId, 256) &&
    isRecoveryText(value.nativeSessionHandle, 256) &&
    Number.isSafeInteger(value.leaseGeneration) &&
    Number(value.leaseGeneration) >= 0 &&
    isRecoveryReportPath(value.reportPath) &&
    isRecoveryText(value.decisionPointer, 2048)
  );
}

function parseRecoveryRequest(text: string, mode: 'inspect' | 'apply'): RecoveryRequest {
  const value: unknown = JSON.parse(text);

  const expectedKeys =
    mode === 'inspect'
      ? 'actionId,attempt,decisionPointer,hostAttemptId,identity,issueId,leaseGeneration,nativeSessionHandle,reportPath,schema'
      : 'actionId,attempt,decisionPointer,expectedJournal,expectedLedger,expectedMaintenanceGeneration,expectedWork,hostAttemptId,identity,issueId,leaseGeneration,nativeSessionHandle,reportPath,schema';

  requireRecovery(
    hasExpectedRecoveryEnvelopeKeys(value, expectedKeys) && hasRecoveryBaseFields(value),
    'request shape or owner invalid',
  );

  const base = recoveryRequestEnvelope(value);

  if (mode === 'inspect') return base;
  requireRecovery(hasRecoveryApplyVersions(value), 'expected Host and Journal versions invalid');

  return {
    ...base,
    expectedWork: value.expectedWork,
    expectedLedger: value.expectedLedger,
    expectedJournal: value.expectedJournal,
    expectedMaintenanceGeneration: value.expectedMaintenanceGeneration,
  };
}

function recoveryRequestEnvelope(request: RecoveryBase): RecoveryBase {
  return {
    schema: request.schema,
    identity: request.identity,
    attempt: request.attempt,
    actionId: request.actionId,
    issueId: request.issueId,
    hostAttemptId: request.hostAttemptId,
    nativeSessionHandle: request.nativeSessionHandle,
    leaseGeneration: request.leaseGeneration,
    reportPath: request.reportPath,
    decisionPointer: request.decisionPointer,
  };
}

function recoverySnapshot(store: ReturnType<typeof createCliHostStateStore>, request: RecoveryBase) {
  const captured = store.readWorkSessionSnapshot(request.identity, request.attempt);
  const host = captured.host;
  const journal = captured.journal;
  requireRecovery(
    host.work !== null && host.ledger !== null && journal !== null && journal.state.source_scope != null,
    'original work or journal Source scope unavailable',
  );

  return { host, journal, paused: host.work.lease === null };
}

function recoveryInput(
  request: RecoveryBase,
  report: SessionBridgeObservation,
  sourceScope: ReturnType<typeof parseScopedSourceSnapshot>,
  draining: boolean,
) {
  return {
    schema: 'ExpiredIssuedSourceReportRecoveryRequest/v1' as const,
    identity: request.identity,
    attempt: request.attempt,
    actionId: request.actionId,
    issueId: request.issueId,
    hostAttemptId: request.hostAttemptId,
    nativeSessionHandle: request.nativeSessionHandle,
    leaseGeneration: request.leaseGeneration,
    observation: report,
    sourceScope,
    // Commit the entire CLI envelope, including report path and preimage digests, in the bounded release pointer.
    decisionPointer: draining
      ? 'issued-source-apply:sha256:' + canonicalJsonDigest({ request, report })
      : request.decisionPointer,
  };
}

function recoveredResult(
  result: ReturnType<ReturnType<typeof createCliHostStateStore>['commitExpiredIssuedSourceReport']>,
  changedPaths: string[],
) {
  return {
    status: 'issued_source_report_recovered',
    work_version: result.workVersion,
    ledger_version: result.ledgerVersion,
    journal_version: result.journalVersion,
    changed_paths: changedPaths.sort(),
    rights_granted: false,
    runtime_accepted: false,
  };
}

function replayPausedReport(
  store: ReturnType<typeof createCliHostStateStore>,
  request: RecoveryRequest,
  report: SessionBridgeObservation,
  scope: ReturnType<typeof parseScopedSourceSnapshot>,
  configDigest: string,
) {
  requireRecovery(isApplyRecoveryRequest(request), 'original work or journal Source scope unavailable');

  const result = store.readPausedIssuedSourceReport({
    ...recoveryInput(request, report, scope, true),
    expectedWork: request.expectedWork,
    expectedLedger: request.expectedLedger,
    expectedJournal: request.expectedJournal,
    expectedMaintenanceGeneration: request.expectedMaintenanceGeneration,
  });

  requireRecovery(result.work?.binding.config_digest === configDigest, 'paused report configuration differs');

  requireRecovery(report.changed_paths !== undefined, 'paused report paths unavailable');

  return recoveredResult(result, [...report.changed_paths]);
}

export function recoverIssuedSourceReport(args: readonly string[]) {
  const { mode, root, requestPath } = parseRecoveryArguments(args, requireRecovery);
  const access = requireSafeRepositoryAccess(root);
  const bytes = access.readBytes(requestPath, 'issued Source report recovery request');
  requireRecovery(bytes.length > 0 && bytes.length <= 32768, 'request exceeds bound');
  const request = parseRecoveryRequest(bytes.toString('utf8'), mode);
  const config = loadRuntimeConfig(root);
  const project = loadProjectSetContext(root, config, request.identity.repository_id, request.identity.project_ids);
  requireRecovery(
    same(request.identity, {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: request.identity.work_id,
    }),
    'project identity differs',
  );
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const file = sessionHandoffDatabasePath(root, config);
  assertCliWorkspaceDatabaseFile(
    access,
    file,
    'issued Source report recovery: configured Host database must be an existing regular single-link file',
  );
  const reportBytes = access.readBytes(request.reportPath, 'issued Source report artifact');
  requireRecovery(reportBytes.length > 0 && reportBytes.length <= 65536, 'report artifact exceeds bound');
  const report = parseSessionBridgeObservation(JSON.parse(reportBytes.toString('utf8')));
  const database = openCliWorkspaceDatabase(root, file, workspaceId, mode === 'inspect');

  try {
    const store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root);
    const { host, journal, paused } = recoverySnapshot(store, request);

    if (paused)
      return replayPausedReport(
        store,
        request,
        report,
        parseScopedSourceSnapshot(journal.state.source_scope),
        runtimeConfigDigest(config),
      );

    const draining = ledgerDrainActive(database, workspaceId);

    const sourceRoot = resolveCurrentTaskSourceFileRoot({
      store,
      host,
      canonicalHostRoot: root,
      attempt: request.attempt,
    });

    const sourceAccess = requireSafeRepositoryAccess(sourceRoot);
    const priorScope = parseScopedSourceSnapshot(journal.state.source_scope);

    const sourceScope = snapshotDeclaredSources(
      sourceAccess,
      priorScope.entries.map((entry) => entry.path),
    );

    const verifyCurrent = (
      _request: ExpiredIssuedSourceReportRecoveryRequest,
      state: ExpiredIssuedSourceReportRecoveryState,
    ) => {
      const work = state.host.work;
      requireRecovery(work !== null, 'recovery Work unavailable');
      const mismatch = 'current configuration, Source scope, or report artifact differs';
      requireRecovery(runtimeConfigDigest(loadRuntimeConfig(root)) === work.binding.config_digest, mismatch);
      const scope = state.journal.state.source_scope;
      requireRecovery(scope != null, mismatch);
      const currentScope = parseScopedSourceSnapshot(scope);
      requireRecovery(
        draining === ledgerDrainActive(database, workspaceId) &&
          same(currentScope.digest, priorScope.digest) &&
          same(
            snapshotDeclaredSources(
              sourceAccess,
              currentScope.entries.map((entry) => entry.path),
            ).digest,
            sourceScope.digest,
          ) &&
          same(
            parseSessionBridgeObservation(
              JSON.parse(access.readBytes(request.reportPath, 'report stability').toString('utf8')),
            ),
            report,
          ),
        mismatch,
      );

      return {
        schema: 'IssuedSourceReportRecoveryProof/v1',
        config_digest: work.binding.config_digest,
        report_digest: canonicalJsonDigest(report),
        source_scope_digest: sourceScope.digest,
      };
    };

    const base = recoveryInput(request, report, sourceScope, draining && isApplyRecoveryRequest(request));

    if (mode === 'inspect') {
      const inspection = store.inspectExpiredIssuedSourceReport(base);

      return {
        status: 'issued_source_report_recovery_ready',
        inspection,
        request: {
          ...recoveryRequestEnvelope(request),
          expectedWork: inspection.expected_work,
          expectedLedger: inspection.expected_ledger,
          expectedJournal: inspection.expected_journal,
          expectedMaintenanceGeneration: inspection.expected_maintenance_generation,
        },
        rights_granted: false,
        runtime_accepted: false,
      };
    }

    if (isApplyRecoveryRequest(request)) {
      const applyRequest = request;
      requireRecovery(
        same(applyRequest.expectedWork, host.workVersion) &&
          same(applyRequest.expectedLedger, host.ledgerVersion) &&
          same(applyRequest.expectedJournal, journal.version) &&
          applyRequest.expectedMaintenanceGeneration === host.maintenanceGeneration,
        'expected Host or Journal versions differ',
      );
      // The retained Host attempt must already hold the unmarked native outcome;
      // this route only records the marked Journal observation and never seeds it.

      const result = store.commitExpiredIssuedSourceReport(
        {
          ...base,
          expectedWork: applyRequest.expectedWork,
          expectedLedger: applyRequest.expectedLedger,
          expectedJournal: applyRequest.expectedJournal,
          expectedMaintenanceGeneration: applyRequest.expectedMaintenanceGeneration,
        },
        verifyCurrent,
      );

      return recoveredResult(
        result,
        compareScopedSourceSnapshots(priorScope, sourceScope).map((change) => change.path),
      );
    }

    throw Error('issued Source report recovery: mode invalid');
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}

if (import.meta.main) {
  try {
    const [option, signal, ...args] = process.argv.slice(2);

    if (option !== '--recover-issued-source-report' || signal !== 'true')
      throw Error('Issued Source report recovery requires its exact separate signal');
    process.stdout.write(JSON.stringify(recoverIssuedSourceReport(args)) + '\n');
  } catch (error: unknown) {
    process.stderr.write(JSON.stringify(cliErrorResult(error)) + '\n');
    process.exitCode = 1;
  }
}
