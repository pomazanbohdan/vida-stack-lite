import { lstatSync } from 'node:fs';
import path from 'node:path';
import {
  capturedRuntimeConfigurationBinding,
  runtimeConfigYamlSourceDigest,
  loadRuntimeConfig,
  runtimeConfigDigest,
  selectWorkflow,
  type WorkItemSelection,
} from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { sessionHandoffDatabaseRelativePath } from '../config/project-paths.js';
import {
  openAdmittedWorkspaceDatabase,
  closeWorkspaceDatabaseWithAdmission,
} from '../config/storage-read-admission.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { validateResearchJournalItem, type MastraSessionLedgerState } from './persistent-session-handoff.js';
import { parseMastraSessionLedgerState } from './mastra-session-ledger-codec.js';
import { correctiveExecutionSchema } from './final-assurance.js';
import { parseSessionBridgeRequest, parseSessionBridgeObservation } from './mastra-session-bridge-contract.js';
import { readSessionEngineSnapshot } from './session-engine-snapshot.js';
import type { WorkflowLifecycleRisk } from './workflow-plan.js';
import { withHostStateExclusiveTransaction } from '../host-state.js';
import { validateHostOperationReservation } from '../governance/edictum-boundary.js';
import { deriveWorkspaceId } from '../workspace-identity.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { SHA256_HEX, sha256Hex } from '../contracts/check-primitives.js';

export interface StagedRuntimeWitness {
  readonly schema: 'VidaStagedRuntimeWitness/v1';
  readonly payload_manifest_sha256: string;
  readonly config_sha256: string;
  readonly config_yaml: string;
  readonly config_digest: string;
  readonly workflow_id: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly run_id: string;
  readonly ledger_revision: number;
  readonly ledger_digest: string;
  readonly ledger_state: MastraSessionLedgerState;
  readonly mastra_status: 'success';
  readonly mastra_observations_digest: string;
  readonly digest: string;
}

function requireWitness(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`staged runtime witness: ${message}`);
}

type WitnessInput = {
  readonly repositoryRoot: string;
  readonly payloadManifestSha256: string;
  readonly workId: string;
  readonly attempt: number;
  readonly lifecycleRisk: WorkflowLifecycleRisk;
  readonly selection: WorkItemSelection;
};

function requireSettledProducers(database: ReturnType<typeof openAdmittedWorkspaceDatabase>, workspaceId: string) {
  const governance = database
    .query<{ record_key: string; revision: number; payload: string; digest: string }, string>(
      "SELECT record_key,revision,payload,digest FROM agent_host_governance WHERE workspace_id=? AND store_id='vida-session-producers' AND kind='operation'",
    )
    .all(workspaceId);

  for (const row of governance) {
    const record = validateHostOperationReservation(JSON.parse(row.payload));
    requireWitness(
      record.store_id === 'vida-session-producers' &&
        record.operation_key === row.record_key &&
        canonicalJsonDigest({
          workspace_id: workspaceId,
          store_id: record.store_id,
          kind: 'operation',
          record_key: row.record_key,
          revision: row.revision,
          payload: record,
        }) === row.digest &&
        record.status === 'applied' &&
        row.revision === 3,
      'engine producer is unknown or invalid',
    );
  }
}

function requireJournalLineage(state: MastraSessionLedgerState) {
  if (state.corrective_execution)
    requireWitness(
      correctiveExecutionSchema.parse(state.corrective_execution).engine_run_id === state.run_id,
      'corrective engine differs',
    );

  if (state.source_scope)
    requireWitness(
      state.source_scope.schema === 'ScopedSourceSnapshot/v1' &&
        state.source_scope.digest ===
          canonicalJsonDigest({ schema: state.source_scope.schema, entries: state.source_scope.entries }),
      'source scope is invalid',
    );
}

function matchesHostReservation(item: MastraSessionLedgerState['items'][number], state: MastraSessionLedgerState) {
  const reservation = item.host_reservation;

  if (!reservation) return true;
  const attempt = reservation.receipt.attempt;

  return (
    reservation.schema === 'WorkflowSessionReservation/v1' &&
    reservation.request.workItemId === state.work_id &&
    reservation.request.stageId === item.request.stage_id &&
    reservation.request.assignmentIndex === item.request.assignment_index &&
    attempt.correction_generation === (state.corrective_execution?.correction_generation ?? 0) &&
    canonicalJsonDigest(attempt.correction_authorization ?? null) ===
      canonicalJsonDigest(state.corrective_execution?.authorization ?? null)
  );
}

function requireJournalItems(observed: MastraSessionLedgerState['items'], state: MastraSessionLedgerState) {
  const correctiveDigest = canonicalJsonDigest(state.corrective_execution ?? null);

  for (const item of observed) {
    parseSessionBridgeRequest(item.request);

    if (item.observation) parseSessionBridgeObservation(item.observation);
    requireWitness(
      validateResearchJournalItem(item, state) &&
        canonicalJsonDigest(item.request.corrective_execution ?? null) === correctiveDigest &&
        item.observation?.host_attempt_id === item.host_reservation?.receipt.attempt.attempt_id &&
        matchesHostReservation(item, state),
      'journal item binding differs',
    );
  }
}

type JournalIdentity = Pick<WitnessInput, 'repositoryRoot' | 'workId' | 'attempt'>;

function requireJournalIdentity(
  state: MastraSessionLedgerState,
  input: JournalIdentity,
  workspaceId: string,
  digest: string,
) {
  requireWitness(
    state.workspace_id === workspaceId &&
      state.work_id === input.workId &&
      state.attempt === input.attempt &&
      canonicalJsonDigest(state) === digest &&
      state.items.length === 0 &&
      state.completed.every((wave) => wave.items.length > 0) &&
      new Set(state.completed.map((wave) => wave.step_id)).size === state.completed.length,
    'journal identity or checksum differs',
  );
}

function readWitnessJournal(input: JournalIdentity, databasePath: string, workspaceId: string) {
  const { repositoryRoot, workId, attempt } = input;
  const database = openAdmittedWorkspaceDatabase(repositoryRoot, databasePath, workspaceId, true);

  try {
    requireSettledProducers(database, workspaceId);

    const row = database
      .query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
        'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .get(workspaceId, workId, attempt);

    requireWitness(row && Number.isSafeInteger(row.revision) && row.revision > 0, 'persisted journal is absent');
    const state = parseMastraSessionLedgerState(JSON.parse(row.payload));
    requireJournalIdentity(state, input, workspaceId, row.digest);
    requireJournalLineage(state);
    const observed = state.completed.flatMap((wave) => wave.items);
    requireJournalItems(observed, state);
    requireWitness(
      state.step_id === null && state.run_id.length > 0 && row.digest === canonicalJsonDigest(state),
      'persisted journal identity or digest is invalid',
    );

    return { state, observed, version: { revision: row.revision, digest: row.digest } };
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}

function completedScopeDigest(
  snapshot: ReturnType<typeof readWitnessJournal>,
  workflowId: string,
  configDigest: string,
) {
  const { observed } = snapshot;
  requireWitness(
    observed.length > 0 &&
      observed.every(
        (item) =>
          item.issue_id !== null &&
          item.observation?.issue_id === item.issue_id &&
          item.observation.action_id === item.request.action_id &&
          item.observation.status === 'reported_complete' &&
          item.observation.output_digest === canonicalJsonDigest(item.observation.summary) &&
          item.request.run_id === snapshot.state.run_id &&
          item.request.workflow_id === workflowId &&
          item.request.config_digest === configDigest,
      ),
    'persisted journal lacks matching completed workflow observations',
  );
  const scopeDigest = observed[0]!.request.scope_digest;
  requireWitness(
    observed.every((item) => item.request.scope_digest === scopeDigest),
    'persisted journal scope differs between actions',
  );

  return scopeDigest;
}

/** A local controller export from the validated config and persisted Mastra journal. */
export async function createStagedRuntimeWitness(input: WitnessInput): Promise<StagedRuntimeWitness> {
  const { repositoryRoot, payloadManifestSha256, workId, attempt, lifecycleRisk, selection } = input;
  requireWitness(
    isStringValue(payloadManifestSha256) && SHA256_HEX.test(payloadManifestSha256),
    'payload digest is invalid',
  );
  requireWitness(
    isStringValue(workId) && workId.length > 0 && Number.isSafeInteger(attempt) && attempt >= 1,
    'work attempt is invalid',
  );
  const config = loadRuntimeConfig(repositoryRoot);
  const binding = capturedRuntimeConfigurationBinding(config);
  const workflowId = selectWorkflow(config, selection).workflow_id;
  const access = requireSafeRepositoryAccess(repositoryRoot);
  const databasePath = sessionHandoffDatabaseRelativePath(config);
  requireWitness(
    access.fileExists(databasePath, 'staged witness persisted journal'),
    'persisted Mastra journal is absent',
  );
  const configBytes = access.readBytes('agent-runtime.config.v1.yaml', 'staged witness config');
  requireWitness(
    runtimeConfigYamlSourceDigest(configBytes) === binding.source_digest,
    'configuration changed during inspection',
  );

  const physical = path.join(repositoryRoot, databasePath),
    before = lstatSync(physical, { bigint: true });

  requireWitness(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n, 'journal database path is unsafe');
  requireWitness(
    Buffer.from(configBytes.toString('utf8'), 'utf8').equals(configBytes),
    'staged configuration is not UTF-8',
  );
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot);

  return withHostStateExclusiveTransaction({ repositoryRoot, databaseRelativePath: databasePath, workspaceId }, () => {
    const snapshot = readWitnessJournal({ repositoryRoot, workId, attempt }, databasePath, workspaceId);
    const configDigest = runtimeConfigDigest(config);
    const scopeDigest = completedScopeDigest(snapshot, workflowId, configDigest);

    const mastra = readSessionEngineSnapshot({
      repositoryRoot,
      config,
      selection,
      context: { work_id: workId, attempt, scope_digest: scopeDigest },
      workflowId,
      runId: snapshot.state.run_id,
      lifecycleRisk,
      correctiveExecution: snapshot.state.corrective_execution ?? undefined,
    });

    const observationsDigest = canonicalJsonDigest(snapshot.observed.map((item) => item.observation));
    requireWitness(
      mastra?.status === 'success' &&
        mastra.run_id === snapshot.state.run_id &&
        mastra.step_id === null &&
        mastra.requests.length === 0 &&
        canonicalJsonDigest(mastra.observations) === observationsDigest,
      'persisted Mastra run is not the same successful completed journal',
    );

    const body = {
      schema: 'VidaStagedRuntimeWitness/v1' as const,
      payload_manifest_sha256: payloadManifestSha256,
      config_sha256: sha256Hex(configBytes),
      config_yaml: configBytes.toString('utf8'),
      config_digest: configDigest,
      workflow_id: workflowId,
      work_id: workId,
      attempt,
      run_id: snapshot.state.run_id,
      ledger_revision: snapshot.version.revision,
      ledger_digest: snapshot.version.digest,
      ledger_state: snapshot.state,
      mastra_status: 'success' as const,
      mastra_observations_digest: observationsDigest,
    };

    requireWitness(
      access.readBytes('agent-runtime.config.v1.yaml', 'staged witness final config').equals(configBytes),
      'configuration changed during inspection',
    );
    const after = lstatSync(physical, { bigint: true });
    requireWitness(
      after.isFile() &&
        !after.isSymbolicLink() &&
        after.nlink === 1n &&
        after.ino === before.ino &&
        after.dev === before.dev,
      'journal database was substituted',
    );

    return { ...body, digest: canonicalJsonDigest(body) };
  });
}
