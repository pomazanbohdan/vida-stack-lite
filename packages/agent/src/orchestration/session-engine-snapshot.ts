import type { Database } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AgentRuntimeConfig, WorkItemSelection } from '../config/runtime-config.js';
import type { HostStateSnapshot, WorkState } from '../host-state-types.js';
import { runtimeConfigDigest } from '../config/runtime-config.js';
import {
  finishWorkspaceDatabaseClose,
  workspaceDatabaseFileIdentity,
  type DatabaseWorkOutcome,
  type WorkspaceDatabaseFileIdentity,
} from '../config/workspace-database-raw.js';
import {
  openAdmittedWorkspaceDatabase,
  closeWorkspaceDatabaseWithAdmission,
} from '../config/storage-read-admission.js';
import { deriveWorkspaceId } from '../workspace-identity.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { readRetainedUnissuedOriginalIntakeSelection } from '../config/intake-payload-boundary.js';
import { sessionBridgeDatabaseRelativePath } from '../config/project-paths.js';
import { isRecord as unknownRecord } from '../contracts/forward-controller-values.js';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRequest,
  parseSessionBridgeObservation,
  parseSessionBridgeRunState,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import { configuredContextForStage } from './configured-context.js';
import type { SessionBridgeSnapshot } from './mastra-session-bridge.js';
import type { SessionHandoffContext } from './session-handoff.js';
import { createSessionActionProjector, sessionActionsForWave } from './session-handoff.js';
import { assertCanonicalJsonValue, canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import { compileDevelopmentWorkflow, type WorkflowLifecycleRisk } from './workflow-plan.js';
import { correctiveExecutionSchema, type CorrectiveExecution } from './corrective-execution-contract.js';
import type { QualifiedRuntimeCodeContinuationReceipt } from './qualified-runtime-code-continuation.js';
import type { MastraSessionLedgerSnapshot, MastraSessionLedgerState } from './persistent-session-handoff.js';
import { parseScopedSourceSnapshot } from './scoped-source-snapshot.js';
import { projectConfiguredPrewriterContinuationRequests } from './delivered-work-continuation.js';
import type { ConfiguredFrontierReceipt } from './delivered-work-continuation-repair.js';
import { effectiveConfiguredFrontier } from './failed-prewriter-transition.js';
import {
  validateInitialSourceContinuationReceipt,
  type InitialSourceContinuationReceipt,
} from './initial-source-receipt-validation.js';
import type { InitialSourceFrontierCodeRebindReceipt } from './initial-source-frontier-code-rebind.js';
import { validateInitialSourceContinuationLineage } from './admitted-development-packet.js';
import {
  validateCompletedSourceReportRecoveryCurrentWorkJoin,
  type CompletedSourceReportRecoveryReceipt,
} from './completed-source-report-recovery.js';
import { isNumberValue, isObjectValue, isStringValue } from '../contracts/predicate-primitives.js';
import { SHA256_HEX, sha256Hex } from '../contracts/check-primitives.js';

interface UntrustedMastraStep extends Record<string, unknown> {
  readonly status?: unknown;
  readonly payload?: unknown;
  readonly output?: unknown;
  readonly suspendPayload?: { readonly requests?: readonly unknown[] };
  readonly resumePayload?: { readonly observations?: readonly unknown[] };
}

interface SessionEngineSnapshotRow {
  readonly workflow_name: string;
  readonly run_id: string;
  readonly snapshot: string;
}

interface UntrustedMastraSnapshot {
  readonly runId: unknown;
  readonly status: SessionBridgeSnapshot['status'];
  readonly result: unknown;
  readonly context: Record<string, unknown>;
  readonly suspendedPaths: Record<string, unknown>;
}

function unknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function validUntrustedMastraStep(value: Record<string, unknown>): value is UntrustedMastraStep {
  const suspendPayload = value.suspendPayload,
    resumePayload = value.resumePayload;

  return (
    (suspendPayload === undefined ||
      (unknownRecord(suspendPayload) &&
        (suspendPayload.requests === undefined || unknownArray(suspendPayload.requests)))) &&
    (resumePayload === undefined ||
      (unknownRecord(resumePayload) &&
        (resumePayload.observations === undefined || unknownArray(resumePayload.observations))))
  );
}

function normalizeCorrectiveExecution(value: CorrectiveExecution): CorrectiveExecution {
  assertCanonicalJsonValue(value, '$.correctiveExecution');
  const detached: Record<string, CanonicalJsonValue> = {};
  Object.setPrototypeOf(detached, null);
  Object.assign(detached, value);

  if (unknownRecord(detached.authorization)) {
    const authorization: Record<string, CanonicalJsonValue> = {};
    Object.setPrototypeOf(authorization, null);
    Object.assign(authorization, detached.authorization);
    detached.authorization = authorization;
  }

  return correctiveExecutionSchema.parse(detached);
}

function isEntrySequence(value: unknown): boolean {
  return Array.isArray(value);
}

function snapshotStatus(value: unknown): value is SessionBridgeSnapshot['status'] {
  return ['success', 'failed', 'canceled', 'suspended', 'unknown'].some((status) => status === value);
}

function decodeMastraSnapshot(text: string): UntrustedMastraSnapshot {
  const value: unknown = JSON.parse(text);
  requireEngine(
    unknownRecord(value) && unknownRecord(value.context) && snapshotStatus(value.status),
    'persisted snapshot object, context or status is invalid',
  );
  requireEngine(
    value.suspendedPaths === undefined || unknownRecord(value.suspendedPaths),
    'persisted suspension map is invalid',
  );

  return {
    runId: value.runId,
    status: value.status,
    result: value.result,
    context: value.context,
    suspendedPaths: value.suspendedPaths ?? {},
  };
}

function decodeMastraStep(value: unknown) {
  if (value === undefined) return undefined;
  requireEngine(unknownRecord(value), 'persisted step is not an object');

  requireEngine(validUntrustedMastraStep(value) === true, 'persisted step report or request container is invalid');

  return value;
}

export interface SessionEngineBinding {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly selection: WorkItemSelection;
  readonly context: SessionHandoffContext;
  readonly workflowId: string;
  readonly runId: string;
  readonly lifecycleRisk?: WorkflowLifecycleRisk;
  readonly correctiveExecution?: CorrectiveExecution | undefined;
}

function isSessionEngineSnapshotRow(value: unknown): value is SessionEngineSnapshotRow {
  return (
    unknownRecord(value) &&
    isStringValue(value.workflow_name) &&
    isStringValue(value.run_id) &&
    isStringValue(value.snapshot)
  );
}

function isSessionEngineSnapshotRows(value: unknown): value is SessionEngineSnapshotRow[] {
  return unknownArray(value) && value.every(isSessionEngineSnapshotRow);
}

function isSessionEngineCensus(value: unknown): value is { readonly count: number; readonly bytes: number } {
  return unknownRecord(value) && isNumberValue(value.count) && isNumberValue(value.bytes);
}

function isDecodedSessionEngineCensus(value: unknown): value is { readonly invalid: number; readonly bytes: number } {
  return unknownRecord(value) && isNumberValue(value.invalid) && isNumberValue(value.bytes);
}

const snapshotRowLimit = 256;
const snapshotByteLimit = 8 * 1024 * 1024;

function requireSnapshotLimit(value: number, limit: number, message: string): void {
  requireEngine(Number.isSafeInteger(value) && value >= 0 && value <= limit, message);
}

function assertSnapshotHistory(
  database: Database,
  errors: Readonly<Record<'corrupt' | 'schema' | 'count' | 'stored' | 'encoding' | 'decoded', string>>,
): void {
  const integrity = database.query('PRAGMA quick_check').values();
  requireEngine(integrity.length === 1, errors.corrupt);
  requireEngine(
    integrity.every(([status]) => status === 'ok'),
    errors.corrupt,
  );
  const columns = database.query('PRAGMA table_info(mastra_workflow_snapshot)').all().filter(unknownRecord);
  requireEngine(
    ['workflow_name', 'run_id', 'snapshot'].every((name) => columns.some((column) => column.name === name)),
    errors.schema,
  );

  // One extra row proves overflow without measuring every remaining payload.
  const stored = database
    .query(
      'SELECT count(*) AS count, coalesce(sum(size),0) AS bytes FROM ' +
        '(SELECT length(CAST(snapshot AS BLOB)) AS size FROM mastra_workflow_snapshot LIMIT ?)',
    )
    .get(snapshotRowLimit + 1);

  requireEngine(isSessionEngineCensus(stored) === true, errors.count);
  requireSnapshotLimit(stored.count, snapshotRowLimit, errors.count);
  requireSnapshotLimit(stored.bytes, snapshotByteLimit, errors.stored);

  // Materialize only bounded byte counts so both aggregates share one strict JSON check per row.
  const decoded = database
    .query(
      'WITH sizes(bytes) AS MATERIALIZED (' +
        'SELECT CASE WHEN json_valid(snapshot,9)=1 THEN length(CAST(json(snapshot) AS BLOB)) END ' +
        'FROM mastra_workflow_snapshot) ' +
        'SELECT count(*) - count(bytes) AS invalid, coalesce(sum(bytes),0) AS bytes FROM sizes',
    )
    .get();

  requireEngine(isDecodedSessionEngineCensus(decoded) && decoded.invalid === 0, errors.encoding);
  requireSnapshotLimit(decoded.bytes, snapshotByteLimit, errors.decoded);
}

/** Positive absence proof for unstarted preparation, called under the Host producer fence.
 * A missing file, correction or unidentified row is not an absence proof.
 */
export function assertUnpreparedSessionEngineAbsent(input: {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly hostDatabase: Database;
  readonly workspaceId: string;
  readonly work: WorkState;
  readonly attempt: number;
}): void {
  const { repositoryRoot, config, hostDatabase, workspaceId, work, attempt } = input;
  const workId = work.binding.lifecycle_work_id;
  requireEngine(Number.isSafeInteger(attempt) && attempt > 0, 'preparation attempt invalid');

  const historyTable = hostDatabase
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_corrective_recovery'")
    .get();

  const history = historyTable
    ? hostDatabase
        .query('SELECT 1 FROM agent_host_corrective_recovery WHERE workspace_id=? AND work_id=? LIMIT 1')
        .get(workspaceId, workId)
    : null;

  requireEngine(
    !history && work.lifecycle.assurance.correction_count === 0,
    'corrected preparation is outside recovery scope',
  );
  const access = requireSafeRepositoryAccess(repositoryRoot);
  const relative = sessionBridgeDatabaseRelativePath(config);
  requireEngine(access.fileExists(relative, 'existing preparation engine'), 'preparation engine unavailable');
  const target = path.join(repositoryRoot, relative);
  const database = openAdmittedWorkspaceDatabase(repositoryRoot, relative, workspaceId, true);
  const before = workspaceDatabaseFileIdentity(database);
  let readOutcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

  try {
    assertSnapshotHistory(database, {
      corrupt: 'preparation engine corrupt',
      schema: 'preparation engine schema missing',
      count: 'preparation engine census exceeds bound',
      stored: 'preparation engine census bytes exceed bound',
      encoding: 'preparation engine snapshot encoding invalid',
      decoded: 'preparation engine decoded census bytes exceed bound',
    });

    const rows = database
      .query('SELECT workflow_name,run_id,json(snapshot) AS snapshot FROM mastra_workflow_snapshot')
      .all();

    requireEngine(isSessionEngineSnapshotRows(rows) === true, 'preparation engine row identity differs');

    requirePreparationAbsent(rows, work, workId);
  } catch (error) {
    readOutcome = { ok: false, error };
    throw error;
  } finally {
    finishSessionEngineRead(database, readOutcome, access, target, before, 'preparation engine substituted');
  }
}

function requirePreparationAbsent(rows: readonly SessionEngineSnapshotRow[], work: WorkState, workId: string) {
  let bytes = 0;

  for (const row of rows) {
    bytes += Buffer.byteLength(row.snapshot);
    requireEngine(bytes <= snapshotByteLimit, 'preparation engine census bytes exceed bound');

    const persisted = decodeMastraSnapshot(row.snapshot),
      state = parseSessionBridgeRunState(persisted.context?.input);

    requireEngine(
      persisted.runId === row.run_id &&
        ['success', 'failed', 'canceled', 'suspended'].includes(persisted.status) &&
        state.workflow_id === row.workflow_name &&
        Number.isSafeInteger(state.attempt) &&
        state.attempt > 0 &&
        isStringValue(state.work_id) &&
        state.work_id.length > 0,
      'preparation engine row identity differs',
    );
    requireEngine(
      row.run_id !== work.execution.run_id && state.work_id !== workId,
      'preparation has a surviving engine run',
    );
  }
}

function finishSessionEngineRead(
  database: Database,
  outcome: DatabaseWorkOutcome<void>,
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  target: string,
  before: WorkspaceDatabaseFileIdentity,
  substitutedMessage: string,
): void {
  finishWorkspaceDatabaseClose(
    database,
    outcome,
    (owner) => {
      closeWorkspaceDatabaseWithAdmission(owner);
      const after = lstatSync(target, { bigint: true });
      requireEngine(
        after.isFile() &&
          !after.isSymbolicLink() &&
          after.nlink === 1n &&
          after.dev === before.dev &&
          after.ino === before.ino,
        substitutedMessage,
      );
    },
    'Session engine read and owned close or freshness check both failed',
  );
}

function requireEngine(value: unknown, message: string): asserts value {
  if (!value) throw new Error('Session engine: ' + message);
}

function hasExactKeys(value: unknown, expected: string): boolean {
  return (
    value !== null &&
    isObjectValue(value) &&
    !isEntrySequence(value) &&
    Object.keys(value).sort().join(',') === expected
  );
}

function validRetainedSourceScope(value: unknown): value is NonNullable<MastraSessionLedgerState['source_scope']> {
  try {
    parseScopedSourceSnapshot(value);

    return true;
  } catch {
    return false;
  }
}

/** Read-only persisted evidence for the retained engine reader; this grants no Host rights. */
export interface RetainedSessionEngineWorkEvidence {
  readonly schema: WorkState['schema'];
  readonly workspace_id: WorkState['workspace_id'];
  readonly binding: Readonly<
    Pick<
      WorkState['binding'],
      | 'config_digest'
      | 'workflow_id'
      | 'lifecycle_work_id'
      | 'work_source_revision'
      | 'project_ids'
      | 'work_item_digest'
      | 'team_id'
    >
  >;
  readonly execution: Readonly<Pick<WorkState['execution'], 'run_id'>>;
  readonly lifecycle: Readonly<Pick<WorkState['lifecycle'], 'risk'>>;
  readonly artifacts: readonly Readonly<
    Pick<WorkState['artifacts'][number], 'artifact_id' | 'schema' | 'path' | 'sha256'>
  >[];
}

type RetainedEvidence = Parameters<typeof readRetainedUnissuedSessionEngineSnapshot>[1];

function requireRetainedRun(retained: RetainedEvidence) {
  const { work, journal } = retained,
    oldConfigDigest = work.binding.config_digest,
    oldRunId = journal.run_id,
    oldWorkflowId = work.binding.workflow_id;

  requireEngine(
    work.schema === 'WorkState/v1' &&
      journal.schema === 'MastraSessionLedger/v1' &&
      work.workspace_id === journal.workspace_id &&
      isStringValue(work.execution.run_id) &&
      work.execution.run_id === oldRunId &&
      isStringValue(oldRunId) &&
      oldRunId.length > 0 &&
      isStringValue(oldWorkflowId) &&
      oldWorkflowId.length > 0 &&
      SHA256_HEX.test(oldConfigDigest),
    'retained unissued Host/Journal binding differs',
  );
}

function requireRetainedJournal(binding: SessionEngineBinding, retained: RetainedEvidence) {
  const { work, journal } = retained;
  requireEngine(
    journal.work_id === work.binding.lifecycle_work_id &&
      journal.attempt === binding.context.attempt &&
      binding.context.work_id === work.binding.lifecycle_work_id &&
      binding.context.scope_digest === journal.source_scope?.digest &&
      binding.workflowId === work.binding.workflow_id &&
      binding.runId === journal.run_id,
    'retained unissued Host/Journal binding differs',
  );
}

function retainedPlan(binding: SessionEngineBinding, retained: RetainedEvidence) {
  requireRetainedRun(retained);
  requireRetainedJournal(binding, retained);

  const { work, journal } = retained,
    scope = journal.source_scope,
    oldConfigDigest = work.binding.config_digest,
    oldRunId = journal.run_id,
    oldWorkflowId = work.binding.workflow_id;

  requireEngine(
    journal.corrective_execution == null &&
      binding.correctiveExecution == null &&
      journal.research_wave_exposure === undefined &&
      isStringValue(journal.step_id) &&
      isEntrySequence(journal.items) &&
      journal.items.length > 0 &&
      isEntrySequence(journal.completed),
    'retained unissued Host/Journal binding differs',
  );
  requireEngine(
    validRetainedSourceScope(scope) && work.binding.work_source_revision === scope.digest,
    'retained unissued source scope differs',
  );

  const access = requireSafeRepositoryAccess(binding.repositoryRoot),
    oldSelection = readRetainedUnissuedOriginalIntakeSelection(access, work, binding.selection);

  const frontierWaveIndex = retainedWaveIndex(journal, journal.step_id);

  return {
    access,
    oldSelection,
    work,
    journal,
    scope,
    oldConfigDigest,
    oldRunId,
    oldWorkflowId,
    stepId: journal.step_id,
    frontierWaveIndex,
  };
}

type RetainedPlan = ReturnType<typeof retainedPlan>;

function retainedWaveIndex(journal: MastraSessionLedgerState, stepId: string) {
  const stepMatch = /^wave-(0|[1-9]\d*)$/.exec(stepId);
  requireEngine(stepMatch, 'retained unissued developer step identity is invalid');
  const frontierWaveIndex = Number(stepMatch[1]);
  requireEngine(Number.isSafeInteger(frontierWaveIndex), 'retained unissued developer step index is invalid');
  const previousWaveIndexes: number[] = [];

  for (const [position, wave] of journal.completed.entries()) {
    const match = /^wave-(0|[1-9]\d*)$/.exec(wave.step_id),
      index = match ? Number(match[1]) : Number.NaN;

    requireEngine(
      match &&
        Number.isSafeInteger(index) &&
        index < frontierWaveIndex &&
        (position === 0 || index > previousWaveIndexes[position - 1]!),
      'retained unissued completed wave order differs',
    );
    previousWaveIndexes.push(index);
  }

  return frontierWaveIndex;
}

function requireUnissuedItems(journal: MastraSessionLedgerState) {
  requireEngine(
    journal.items.every(
      (entry) =>
        entry.issue_id === null &&
        entry.observation === null &&
        entry.host_reservation === undefined &&
        entry.research_activation === undefined &&
        entry.research_normalization === undefined &&
        entry.request.corrective_execution === undefined,
    ),
    'retained unissued frontier contains issued, observed, reserved, or corrective work',
  );
}

function readRetainedSnapshot(database: Database, plan: RetainedPlan) {
  const { oldRunId, oldWorkflowId } = plan;
  assertSnapshotHistory(database, {
    corrupt: 'retained unissued engine corrupt',
    schema: 'retained unissued snapshot table is missing or malformed',
    count: 'retained unissued engine census exceeds bound',
    stored: 'retained unissued engine census bytes exceed bound',
    encoding: 'retained unissued engine snapshot encoding invalid',
    decoded: 'retained unissued engine decoded census exceeds bound',
  });

  const rows = database
    .query('SELECT workflow_name,run_id,json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?')
    .all(oldRunId);

  requireEngine(
    isSessionEngineSnapshotRows(rows) &&
      rows.length === 1 &&
      rows[0]!.workflow_name === oldWorkflowId &&
      rows[0]!.run_id === oldRunId,
    'retained unissued engine identity is missing or ambiguous',
  );
  requireEngine(Buffer.byteLength(rows[0]!.snapshot) <= snapshotByteLimit, 'retained unissued snapshot exceeds bound');
  const persisted = decodeMastraSnapshot(rows[0]!.snapshot);
  requireEngine(
    persisted &&
      persisted.runId === oldRunId &&
      persisted.status === 'suspended' &&
      persisted.context &&
      isObjectValue(persisted.context) &&
      !isEntrySequence(persisted.context),
    'retained original run is not a suspended snapshot',
  );

  return persisted;
}

function retainedRequestVerifier(plan: RetainedPlan) {
  const { oldRunId, oldWorkflowId, oldConfigDigest, scope, work, journal } = plan;
  const expectedActionIds = new Set<string>();

  const verifyRequests = (
    candidates: readonly unknown[],
    waveIndex: number,
    priorState: RunState,
    developer: boolean,
  ) => {
    const requests = candidates.map((candidate) => {
      const parsed = parseSessionBridgeRequest(candidate);
      requireEngine(
        canonicalJson(parsed) === canonicalJson(candidate),
        'retained unissued request body is not canonical',
      );
      requireEngine(
        parsed.run_id === oldRunId &&
          parsed.workflow_id === oldWorkflowId &&
          parsed.wave_index === waveIndex &&
          parsed.config_digest === oldConfigDigest &&
          parsed.scope_digest === scope.digest &&
          parsed.corrective_execution === undefined &&
          parsed.bindings_manifest_ref ===
            canonicalJsonDigest({
              config_digest: oldConfigDigest,
              scope_digest: scope.digest,
              work_id: work.binding.lifecycle_work_id,
              attempt: journal.attempt,
              action_id: parsed.action_id,
              stage_id: parsed.stage_id,
              configured_context_digest: parsed.configured_context_digest ?? null,
              wave_index: waveIndex,
              prior_results: priorState.observations.map((observation) => observation.output_digest),
            }) &&
          (!developer || parsed.role === 'developer-orchestrator'),
        'retained unissued request binding or hash differs',
      );
      requireEngine(
        expectedActionIds.has(parsed.action_id) === false,
        'retained unissued action identity is duplicated',
      );
      expectedActionIds.add(parsed.action_id);

      return parsed;
    });

    return requests;
  };

  return verifyRequests;
}

function retainedReports(wave: MastraSessionLedgerState['completed'][number]) {
  return wave.items.map((entry: MastraSessionLedgerState['completed'][number]['items'][number]) => {
    requireEngine(
      entry.issue_id !== null &&
        entry.observation !== null &&
        entry.host_reservation === undefined &&
        entry.request.corrective_execution === undefined,
      'retained unissued completed prefix contains unresolved or corrective actions',
    );
    const observation = parseSessionBridgeObservation(entry.observation);
    requireEngine(
      canonicalJson(observation) === canonicalJson(entry.observation) &&
        observation.issue_id === entry.issue_id &&
        observation.action_id === entry.request.action_id &&
        observation.status === 'reported_complete' &&
        observation.output_digest === canonicalJsonDigest(observation.summary),
      'retained unissued completed observation differs from Journal',
    );

    return observation;
  });
}

function replayRetainedWave(
  wave: MastraSessionLedgerState['completed'][number],
  persisted: UntrustedMastraSnapshot,
  state: RunState,
  parsePriorState: ReturnType<typeof boundStateParser>,
  verifyRequests: ReturnType<typeof retainedRequestVerifier>,
) {
  const waveIndex = Number(wave.step_id.slice(5)),
    row = decodeMastraStep(persisted.context[wave.step_id]);

  requireEngine(
    row?.status === 'success' &&
      isEntrySequence(wave.items) &&
      wave.items.length > 0 &&
      isDeepStrictEqual(parsePriorState(row.payload), state),
    'retained unissued completed wave or input differs',
  );

  const requests = verifyRequests(
      wave.items.map((entry: MastraSessionLedgerState['completed'][number]['items'][number]) => entry.request),
      waveIndex,
      state,
      false,
    ),
    persistedRequests = row.suspendPayload?.requests;

  requireEngine(
    persistedRequests === undefined ||
      (isEntrySequence(persistedRequests) &&
        isDeepStrictEqual(persistedRequests.map(parseSessionBridgeRequest), requests)),
    'retained unissued completed request bodies differ from Journal',
  );

  const observations = retainedReports(wave);
  requireEngine(
    unknownArray(row.resumePayload?.observations) &&
      isDeepStrictEqual(row.resumePayload.observations.map(parseSessionBridgeObservation), observations),
    'retained unissued completed resume bodies differ from Journal',
  );

  const output = parsePriorState(row.output),
    expectedOutput = { ...state, observations: [...state.observations, ...observations] };

  requireEngine(
    observations.length === wave.items.length && isDeepStrictEqual(output, expectedOutput),
    'retained unissued completed output differs from Journal',
  );

  return output;
}

function retainedPrefix(
  plan: RetainedPlan,
  persisted: UntrustedMastraSnapshot,
  parsePriorState: ReturnType<typeof boundStateParser>,
  verifyRequests: ReturnType<typeof retainedRequestVerifier>,
) {
  const { journal, stepId } = plan;
  const input = parsePriorState(persisted.context.input);
  requireEngine(input.observations.length === 0, 'retained unissued initial observations are not empty');
  const waveIds = Object.keys(persisted.context).filter((key) => key.startsWith('wave-'));
  const expectedWaveIds = [...journal.completed.map((wave) => wave.step_id), stepId];
  requireEngine(
    waveIds.length === expectedWaveIds.length &&
      [...waveIds]
        .sort((left, right) => Number(left.slice(5)) - Number(right.slice(5)))
        .every((id, index) => /^wave-\d+$/.test(id) && id === expectedWaveIds[index]),
    'retained unissued wave count or prefix differs from Journal',
  );
  let state = input;

  for (const wave of journal.completed)
    state = replayRetainedWave(wave, persisted, state, parsePriorState, verifyRequests);

  return state;
}

function retainedFrontier(plan: RetainedPlan, persisted: UntrustedMastraSnapshot): SessionBridgeSnapshot {
  const { work, journal, oldRunId, oldWorkflowId, oldConfigDigest, oldSelection, scope, frontierWaveIndex, stepId } =
    plan;

  const parsePriorState = boundStateParser(
    work.binding.lifecycle_work_id,
    journal.attempt,
    oldWorkflowId,
    oldConfigDigest,
    scope.digest,
    oldSelection,
    'retained unissued run context differs',
  );

  const verifyRequests = retainedRequestVerifier(plan);
  const state = retainedPrefix(plan, persisted, parsePriorState, verifyRequests);

  const frontier = decodeMastraStep(persisted.context[stepId]),
    waveIndex = frontierWaveIndex,
    requests = verifyRequests(
      journal.items.map((entry) => entry.request),
      waveIndex,
      state,
      true,
    ),
    persistedRequests = frontier?.suspendPayload?.requests,
    paths = persisted.suspendedPaths;

  requireEngine(
    frontier?.status === 'suspended' &&
      isDeepStrictEqual(parsePriorState(frontier.payload), state) &&
      !Object.hasOwn(frontier, 'resumePayload') &&
      !Object.hasOwn(frontier, 'output') &&
      requests.length === 1 &&
      unknownArray(persistedRequests) &&
      isDeepStrictEqual(persistedRequests.map(parseSessionBridgeRequest), requests),
    'retained unissued suspended developer step differs from Journal',
  );
  requireEngine(
    isDeepStrictEqual(paths, { [stepId]: [journal.completed.length] }),
    'retained unissued suspended path differs',
  );
  requireEngine(
    isDeepStrictEqual(
      state.observations,
      journal.completed.flatMap((wave: MastraSessionLedgerState['completed'][number]) =>
        wave.items.map((item) => parseSessionBridgeObservation(item.observation)),
      ),
    ),
    'retained unissued observation count differs from Journal prefix',
  );

  return {
    run_id: oldRunId,
    status: 'suspended',
    step_id: stepId,
    requests,
    observations: state.observations,
  };
}

/**
 * Read a retained, suspended prewriter run using its protected Work and Journal.
 * The supplied config identifies only the current storage location: the old
 * run's identity and behavior are checked against Work, Journal, and SQLite.
 */
export function readRetainedUnissuedSessionEngineSnapshot(
  binding: SessionEngineBinding,
  retained: { readonly work: RetainedSessionEngineWorkEvidence; readonly journal: MastraSessionLedgerState },
): SessionBridgeSnapshot {
  const plan = retainedPlan(binding, retained);
  const { access, journal } = plan;
  requireUnissuedItems(journal);
  const relative = sessionBridgeDatabaseRelativePath(binding.config);
  requireEngine(access.fileExists(relative, 'retained unissued engine'), 'retained unissued engine unavailable');
  const target = path.join(binding.repositoryRoot, relative);
  const workspaceId = deriveWorkspaceId(binding.config.repository.repository_id, binding.repositoryRoot);
  const database = openAdmittedWorkspaceDatabase(binding.repositoryRoot, relative, workspaceId, true);
  const before = workspaceDatabaseFileIdentity(database);
  let readOutcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

  try {
    return retainedFrontier(plan, readRetainedSnapshot(database, plan));
  } catch (error) {
    readOutcome = { ok: false, error };
    throw error;
  } finally {
    finishSessionEngineRead(database, readOutcome, access, target, before, 'database was substituted');
  }
}

function requireConfiguredReceipt(receipt: ConfiguredFrontierReceipt) {
  requireEngine(
    receipt?.schema === 'DeliveredWorkContinuationReceipt/v1' &&
      receipt.status === 'action_ready' &&
      receipt.rights_granted === false &&
      receipt.accepted_result === false &&
      receipt.runtime_acceptance === false &&
      receipt.historical_capture === null &&
      receipt.request?.schema === 'DeliveredWorkContinuationRequest/v1' &&
      receipt.request_digest === canonicalJsonDigest(receipt.request),
    'configured continuation receipt identity or integrity binding differs',
  );
  requireConfiguredAuthorization(receipt);
}

function requireConfiguredAuthorization(receipt: ConfiguredFrontierReceipt) {
  requireEngine(
    receipt.authorization?.request_digest === receipt.request_digest &&
      receipt.authorization.action_digest === canonicalJsonDigest(receipt.request.action) &&
      receipt.authorization.transition_digest === receipt.request.sourceTransition.transition_digest &&
      receipt.attempt === receipt.request.attempt &&
      receipt.frontier_snapshot !== undefined &&
      hasExactKeys(receipt.frontier_snapshot, 'snapshot_bytes_base64,snapshot_sha256') &&
      isStringValue(receipt.frontier_snapshot.snapshot_bytes_base64) &&
      SHA256_HEX.test(receipt.frontier_snapshot.snapshot_sha256),
    'configured continuation receipt identity or integrity binding differs',
  );
}

function configuredPriorScope(binding: SessionEngineBinding, receipt: ConfiguredFrontierReceipt, boundaryWave: number) {
  const { prior_work: priorWork, prior_journal: priorJournal } = receipt;
  const priorScope = priorJournal.source_scope;
  requireEngine(
    priorWork.execution.run_id === priorJournal.run_id &&
      priorWork.binding.work_source_revision === priorScope?.digest &&
      validRetainedSourceScope(priorScope) &&
      priorJournal.corrective_execution == null &&
      binding.correctiveExecution == null &&
      priorJournal.research_wave_exposure === undefined &&
      Number.isSafeInteger(boundaryWave) &&
      boundaryWave >= 0 &&
      priorJournal.completed.length === boundaryWave,
    'configured continuation Host, run or graph binding differs',
  );

  return priorScope;
}

function configuredPlan(
  binding: SessionEngineBinding,
  receipt: ConfiguredFrontierReceipt,
  runtimeCodeContinuations?: readonly QualifiedRuntimeCodeContinuationReceipt[],
) {
  requireConfiguredReceipt(receipt);
  const frontierView: Parameters<typeof effectiveConfiguredFrontier>[0] = { original: receipt };

  if (runtimeCodeContinuations !== undefined) Object.assign(frontierView, { runtimeCodeContinuations });
  const effective = effectiveConfiguredFrontier(frontierView);

  const request = receipt.request;
  requireEngine(request.action.kind === 'configured_frontier', 'configured continuation action differs');

  const action = request.action,
    priorWork = receipt.prior_work,
    priorJournal = receipt.prior_journal,
    oldRunId = priorWork.execution.run_id,
    boundaryWave = action.request.wave_index,
    boundaryStep = 'wave-' + boundaryWave,
    currentScope = effective.currentSourceScope,
    currentConfigDigest = runtimeConfigDigest(binding.config);

  requireEngine(
    isStringValue(oldRunId) &&
      oldRunId.length > 0 &&
      binding.runId === oldRunId &&
      binding.context.work_id === request.identity.work_id &&
      binding.context.attempt === receipt.attempt &&
      binding.context.scope_digest === currentScope.digest &&
      binding.workflowId === action.workflow_id &&
      currentConfigDigest === request.targetConfigDigest &&
      priorWork.binding.config_digest === request.priorConfigDigest,
    'configured continuation Host, run or graph binding differs',
  );
  const priorScope = configuredPriorScope(binding, receipt, boundaryWave);

  const priorBinding: SessionEngineBinding = {
    ...binding,
    context: { work_id: request.identity.work_id, attempt: receipt.attempt, scope_digest: priorScope.digest },
    workflowId: action.workflow_id,
    runId: oldRunId,
    lifecycleRisk: priorWork.lifecycle.risk,
  };

  return {
    receipt,
    binding,
    action,
    priorWork,
    priorJournal,
    priorScope,
    oldRunId,
    boundaryStep,
    boundaryWave,
    currentScope,
    currentConfigDigest,
    request,
    effective,
    priorBinding,
  };
}

type ConfiguredPlan = ReturnType<typeof configuredPlan>;

function configuredBeforeImage(plan: ConfiguredPlan) {
  const { receipt, oldRunId, boundaryStep, action } = plan;
  const beforeImageBytes = Buffer.from(receipt.frontier_snapshot.snapshot_bytes_base64, 'base64');
  requireEngine(
    beforeImageBytes.toString('base64') === receipt.frontier_snapshot.snapshot_bytes_base64 &&
      sha256Hex(beforeImageBytes) === receipt.frontier_snapshot.snapshot_sha256,
    'configured continuation immutable beforeimage encoding or digest differs',
  );

  const beforeImageText = beforeImageBytes.toString('utf8'),
    beforeImageValue: unknown = JSON.parse(beforeImageText);

  requireEngine(
    unknownRecord(beforeImageValue) &&
      canonicalJson(beforeImageValue) === beforeImageText &&
      hasExactKeys(beforeImageValue, 'observations,requests,run_id,status,step_id') &&
      beforeImageValue.run_id === oldRunId &&
      beforeImageValue.status === 'suspended' &&
      beforeImageValue.step_id === boundaryStep &&
      unknownArray(beforeImageValue.requests) &&
      unknownArray(beforeImageValue.observations),
    'configured continuation immutable beforeimage is not a normalized suspended snapshot',
  );

  const normalizedBeforeImage: SessionBridgeSnapshot = {
    run_id: oldRunId,
    status: 'suspended',
    step_id: boundaryStep,
    requests: beforeImageValue.requests.map((entry) => {
      const parsed = parseSessionBridgeRequest(entry);
      requireEngine(isDeepStrictEqual(parsed, entry), 'configured continuation beforeimage request is not canonical');

      return parsed;
    }),
    observations: beforeImageValue.observations.map((entry) => {
      const parsed = parseSessionBridgeObservation(entry);
      requireEngine(
        isDeepStrictEqual(parsed, entry),
        'configured continuation beforeimage observation is not canonical',
      );

      return parsed;
    }),
  };

  requireEngine(
    isDeepStrictEqual(normalizedBeforeImage, beforeImageValue) &&
      canonicalJsonDigest(normalizedBeforeImage) === action.engine_snapshot_digest,
    'configured continuation beforeimage digest differs from its action',
  );

  return normalizedBeforeImage;
}

function readConfiguredPersistence(plan: ConfiguredPlan) {
  const { binding, oldRunId, action } = plan;

  const access = requireSafeRepositoryAccess(binding.repositoryRoot),
    relative = sessionBridgeDatabaseRelativePath(binding.config);

  requireEngine(
    access.fileExists(relative, 'configured continuation engine'),
    'configured continuation engine unavailable',
  );
  const target = path.join(binding.repositoryRoot, relative);
  const workspaceId = deriveWorkspaceId(binding.config.repository.repository_id, binding.repositoryRoot);
  const database = openAdmittedWorkspaceDatabase(binding.repositoryRoot, relative, workspaceId, true);
  const before = workspaceDatabaseFileIdentity(database);
  let readOutcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };
  let persisted: UntrustedMastraSnapshot;

  try {
    assertSnapshotHistory(database, {
      corrupt: 'configured continuation engine is corrupt',
      schema: 'configured continuation snapshot table is missing or malformed',
      count: 'configured continuation engine census exceeds bound',
      stored: 'configured continuation engine census exceeds bound',
      encoding: 'configured continuation engine snapshot encoding or census differs',
      decoded: 'configured continuation engine snapshot encoding or census differs',
    });

    const rows = database
      .query('SELECT workflow_name,run_id,json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?')
      .all(oldRunId);

    requireEngine(
      isSessionEngineSnapshotRows(rows) &&
        rows.length === 1 &&
        rows[0]!.workflow_name === action.workflow_id &&
        rows[0]!.run_id === oldRunId &&
        Buffer.byteLength(rows[0]!.snapshot) <= snapshotByteLimit,
      'configured continuation original engine run is missing or ambiguous',
    );
    persisted = decodeMastraSnapshot(rows[0]!.snapshot);
    requireEngine(
      persisted &&
        persisted.runId === oldRunId &&
        persisted.context &&
        isObjectValue(persisted.context) &&
        !isEntrySequence(persisted.context),
      'configured continuation original engine snapshot identity differs',
    );
  } catch (error) {
    readOutcome = { ok: false, error };
    throw error;
  } finally {
    finishSessionEngineRead(
      database,
      readOutcome,
      access,
      target,
      before,
      'configured continuation database was substituted',
    );
  }

  return persisted;
}

function configuredEngine(plan: ConfiguredPlan) {
  const { binding, action, priorBinding, priorWork, priorJournal, boundaryStep, currentScope, effective, receipt } =
    plan;

  const normalizedBeforeImage = configuredBeforeImage(plan);
  const persisted = readConfiguredPersistence(plan);
  const beforeStep = decodeMastraStep(persisted.context[boundaryStep]);
  requireEngine(beforeStep, 'configured continuation boundary step is missing');

  if (beforeStep.status === 'suspended') {
    const retained = readRetainedUnissuedSessionEngineSnapshot(priorBinding, {
      work: priorWork,
      journal: priorJournal,
    });

    requireEngine(
      isDeepStrictEqual(retained, normalizedBeforeImage),
      'configured continuation actual prewriter boundary differs from its immutable beforeimage',
    );
  }

  const context: SessionHandoffContext = { ...binding.context, scope_digest: currentScope.digest };

  const currentRequests = projectConfiguredPrewriterContinuationRequests({
    repositoryRoot: binding.repositoryRoot,
    config: binding.config,
    selection: binding.selection,
    context,
    workflowId: action.workflow_id,
    engine: normalizedBeforeImage,
    journal: priorJournal,
    currentSourceScope: currentScope,
    lifecycleRisk: priorWork.lifecycle.risk,
  });

  requireEngine(
    receipt.successor_journal.step_id === boundaryStep &&
      effective.requests.length === currentRequests.length &&
      currentRequests.every((entry, index) => isDeepStrictEqual(entry, effective.requests[index])),
    'configured continuation receipt current prewriter requests differ',
  );

  return { normalizedBeforeImage, persisted, beforeStep, context, currentRequests };
}

type ConfiguredEngine = ReturnType<typeof configuredEngine>;

type RunState = ReturnType<typeof parseSessionBridgeRunState>;

function configuredStateParser(plan: ConfiguredPlan, configDigest: string, scopeDigest: string, message: string) {
  const { request, receipt, action, binding } = plan;

  return boundStateParser(
    request.identity.work_id,
    receipt.attempt,
    action.workflow_id,
    configDigest,
    scopeDigest,
    binding.selection,
    message,
  );
}

function boundStateParser(
  workId: string,
  attempt: number,
  workflowId: string,
  configDigest: string,
  scopeDigest: string,
  selection: SessionEngineBinding['selection'],
  message: string,
) {
  return (value: unknown): RunState => {
    const state = parseSessionBridgeRunState(value);
    requireEngine(
      isDeepStrictEqual(state, value) &&
        state.work_id === workId &&
        state.attempt === attempt &&
        state.workflow_id === workflowId &&
        state.config_digest === configDigest &&
        state.scope_digest === scopeDigest &&
        isDeepStrictEqual(state.selection, selection) &&
        state.observations.every(
          (observation) => observation.output_digest === canonicalJsonDigest(observation.summary),
        ) &&
        new Set(state.observations.map((observation) => observation.action_id)).size === state.observations.length,
      message,
    );

    return state;
  };
}

const parseRequests = (
  values: readonly unknown[] | undefined,
  expected: readonly SessionBridgeRequest[],
  message: string,
  completed = false,
) => {
  if (completed && values === undefined) return;
  requireEngine(Array.isArray(values), message);

  const parsed = values.map((entry) => {
    const value = parseSessionBridgeRequest(entry);
    requireEngine(isDeepStrictEqual(value, entry), message);

    return value;
  });

  requireEngine(isDeepStrictEqual(parsed, expected), message);

  return parsed;
};

const parseCompleteObservations = (
  values: readonly unknown[] | undefined,
  expected: readonly SessionBridgeRequest[],
  message: string,
) => {
  requireEngine(Array.isArray(values) && values.length === expected.length, message);

  const parsed = values.map((entry) => {
    const value = parseSessionBridgeObservation(entry);
    requireEngine(isDeepStrictEqual(value, entry), message);

    return value;
  });

  const expectedIds = new Set(expected.map((entry) => entry.action_id));
  requireEngine(
    new Set(parsed.map((entry) => entry.action_id)).size === expected.length &&
      parsed.every(
        (entry) =>
          expectedIds.has(entry.action_id) &&
          entry.status === 'reported_complete' &&
          entry.output_digest === canonicalJsonDigest(entry.summary),
      ),
    message,
  );

  return parsed;
};

function originalWaveRequests(
  plan: ConfiguredPlan,
  wave: MastraSessionLedgerState['completed'][number],
  waveIndex: number,
  oldState: RunState,
  originalActionIds: Set<string>,
) {
  const { oldRunId, action, request, priorScope, receipt } = plan;

  return wave.items.map((item) => {
    const parsed = parseSessionBridgeRequest(item.request);
    requireEngine(
      canonicalJson(parsed) === canonicalJson(item.request) &&
        parsed.run_id === oldRunId &&
        parsed.workflow_id === action.workflow_id &&
        parsed.wave_index === waveIndex &&
        parsed.config_digest === request.priorConfigDigest &&
        parsed.scope_digest === priorScope.digest &&
        parsed.bindings_manifest_ref ===
          canonicalJsonDigest({
            config_digest: request.priorConfigDigest,
            scope_digest: priorScope.digest,
            work_id: request.identity.work_id,
            attempt: receipt.attempt,
            action_id: parsed.action_id,
            stage_id: parsed.stage_id,
            configured_context_digest: parsed.configured_context_digest ?? null,
            wave_index: waveIndex,
            prior_results: oldState.observations.map((entry) => entry.output_digest),
          }) &&
        !originalActionIds.has(parsed.action_id),
      'configured continuation original prefix request binding differs',
    );
    originalActionIds.add(parsed.action_id);

    return parsed;
  });
}

function originalWaveObservations(wave: MastraSessionLedgerState['completed'][number]) {
  requireEngine(
    wave.items.every(
      (item) =>
        item.issue_id !== null &&
        item.observation !== null &&
        item.host_reservation === undefined &&
        item.research_activation === undefined &&
        item.research_normalization === undefined &&
        item.request.corrective_execution === undefined,
    ),
    'configured continuation original prefix contains unresolved actions',
  );

  return wave.items.map((item) => {
    const parsed = parseSessionBridgeObservation(item.observation);
    requireEngine(
      canonicalJson(parsed) === canonicalJson(item.observation) &&
        parsed.issue_id === item.issue_id &&
        parsed.action_id === item.request.action_id &&
        parsed.status === 'reported_complete' &&
        parsed.output_digest === canonicalJsonDigest(parsed.summary),
      'configured continuation original prefix observation differs',
    );

    return parsed;
  });
}

function configuredPrefix(plan: ConfiguredPlan, engine: ConfiguredEngine) {
  const { priorJournal, request, priorScope } = plan;
  const { persisted, beforeStep } = engine;

  const parseOldState = configuredStateParser(
    plan,
    request.priorConfigDigest,
    priorScope.digest,
    'configured continuation original input or prefix state differs',
  );

  const originalInput = parseOldState(persisted.context.input);
  requireEngine(
    originalInput.observations.length === 0,
    'configured continuation original input observations are not empty',
  );
  let oldState = originalInput;
  const originalActionIds = new Set<string>();

  for (const [position, wave] of priorJournal.completed.entries()) {
    const waveIndex = position,
      waveStep = 'wave-' + waveIndex,
      row = decodeMastraStep(persisted.context[waveStep]);

    requireEngine(
      wave.step_id === waveStep && row?.status === 'success' && isDeepStrictEqual(parseOldState(row.payload), oldState),
      'configured continuation original successful prefix differs',
    );

    const expected = originalWaveRequests(plan, wave, waveIndex, oldState, originalActionIds);
    parseRequests(
      row.suspendPayload?.requests,
      expected,
      'configured continuation original prefix requests differ',
      true,
    );
    const observations = originalWaveObservations(wave);
    requireEngine(
      isDeepStrictEqual(row.resumePayload?.observations?.map(parseSessionBridgeObservation), observations),
      'configured continuation original prefix resume reports differ',
    );

    const output = parseOldState(row.output),
      expectedOutput: RunState = { ...oldState, observations: [...oldState.observations, ...observations] };

    requireEngine(isDeepStrictEqual(output, expectedOutput), 'configured continuation original prefix output differs');
    oldState = output;
  }

  requireEngine(
    isDeepStrictEqual(parseOldState(beforeStep.payload), oldState),
    'configured continuation prewriter input differs from the original prefix',
  );

  return oldState;
}

function configuredBoundaryOutput(
  plan: ConfiguredPlan,
  engine: ConfiguredEngine,
  parseCurrentState: ReturnType<typeof configuredStateParser>,
) {
  const { currentConfigDigest, currentScope } = plan;
  const { beforeStep, currentRequests } = engine;
  const oldState = configuredPrefix(plan, engine);
  parseRequests(
    beforeStep.suspendPayload?.requests,
    currentRequests,
    'configured continuation current prewriter requests differ',
    true,
  );

  const boundaryObservations = parseCompleteObservations(
      beforeStep.resumePayload?.observations,
      currentRequests,
      'configured continuation current prewriter reports are partial or invalid',
    ),
    expectedBoundaryOutput: RunState = {
      ...oldState,
      config_digest: currentConfigDigest,
      scope_digest: currentScope.digest,
      observations: [...oldState.observations, ...boundaryObservations],
    },
    currentBoundaryOutput = parseCurrentState(beforeStep.output);

  requireEngine(
    isDeepStrictEqual(currentBoundaryOutput, expectedBoundaryOutput),
    'configured continuation current prewriter output or context binding differs',
  );

  return currentBoundaryOutput;
}

function configuredSuffix(plan: ConfiguredPlan, engine: ConfiguredEngine) {
  const { binding, action, priorWork, boundaryWave, oldRunId, currentConfigDigest } = plan;
  const { context, persisted } = engine;

  const actionProjector = createSessionActionProjector(
      binding.config,
      binding.selection,
      action.workflow_id,
      priorWork.lifecycle.risk,
    ),
    executedWaves = actionProjector.executableWaveIndices(),
    currentExecuted = executedWaves.filter((index) => index > boundaryWave);

  requireEngine(
    currentExecuted.length > 0 &&
      currentExecuted[0] === boundaryWave + 1 &&
      actionProjector.waveHasStageKind(currentExecuted[0]!, 'develop'),
    'configured continuation current developer suffix is missing',
  );

  const expectedCurrentRequests = (waveIndex: number, state: RunState): SessionBridgeRequest[] => {
    const actions = actionProjector.actionsForWave(context, waveIndex, []);
    requireEngine(actions.length > 0, 'configured continuation current suffix wave has no assignments');

    return actions.map((currentAction) =>
      buildSessionBridgeRequest({
        runId: oldRunId,
        workflowId: action.workflow_id,
        configDigest: currentConfigDigest,
        context,
        waveIndex,
        action: currentAction,
        configuredContext: configuredContextForStage(
          binding.repositoryRoot,
          binding.config,
          action.workflow_id,
          currentAction.stage_id,
          context,
        ),
        priorResults: state.observations,
      }),
    );
  };

  const waveIds = Object.keys(persisted.context).filter((key) => key.startsWith('wave-'));
  requireEngine(
    waveIds.every((key) => /^wave-(0|[1-9][0-9]*)$/.test(key)),
    'configured continuation wave identity is malformed',
  );
  const presentIndexes = waveIds.map((key) => Number(key.slice(5))).sort((left, right) => left - right);

  const suffixRows = currentExecuted.map((index) => ({
    index,
    row: decodeMastraStep(persisted.context['wave-' + index]),
  }));

  return { suffixRows, presentIndexes, expectedCurrentRequests, executedWaves };
}

function replayConfiguredSuffix(plan: ConfiguredPlan, engine: ConfiguredEngine) {
  const { currentConfigDigest, currentScope, priorJournal, boundaryWave } = plan;
  const { persisted } = engine;

  const parseCurrentState = configuredStateParser(
    plan,
    currentConfigDigest,
    currentScope.digest,
    'configured continuation current state differs',
  );

  const currentBoundaryOutput = configuredBoundaryOutput(plan, engine, parseCurrentState);
  const { suffixRows, presentIndexes, expectedCurrentRequests, executedWaves } = configuredSuffix(plan, engine);

  let state = currentBoundaryOutput,
    frontier: { readonly index: number; readonly requests: readonly SessionBridgeRequest[] } | null = null,
    processedSuffix = 0;

  for (const { index, row } of suffixRows) {
    if (!row) break;
    requireEngine(
      isDeepStrictEqual(parseCurrentState(row.payload), state),
      'configured continuation current suffix input chain differs',
    );
    const expected = expectedCurrentRequests(index, state);

    if (row.status === 'suspended') {
      requireEngine(
        persisted.status === 'suspended' &&
          index === suffixRows[processedSuffix]!.index &&
          !Object.hasOwn(row, 'resumePayload') &&
          !Object.hasOwn(row, 'output'),
        'configured continuation current suffix frontier is not the final suspended step',
      );
      parseRequests(row.suspendPayload?.requests, expected, 'configured continuation current suffix requests differ');
      frontier = { index, requests: expected };
      processedSuffix++;
      break;
    }

    requireEngine(row.status === 'success', 'configured continuation current suffix contains a failed step');
    parseRequests(
      row.suspendPayload?.requests,
      expected,
      'configured continuation current suffix requests differ',
      true,
    );

    const observations = parseCompleteObservations(
        row.resumePayload?.observations,
        expected,
        'configured continuation current suffix reports are partial or invalid',
      ),
      output = parseCurrentState(row.output),
      expectedOutput: RunState = { ...state, observations: [...state.observations, ...observations] };

    requireEngine(isDeepStrictEqual(output, expectedOutput), 'configured continuation current suffix output differs');
    state = output;
    processedSuffix++;
  }

  const expectedIndexes = [
    ...priorJournal.completed.map((_, index) => index),
    boundaryWave,
    ...suffixRows.slice(0, processedSuffix).map(({ index }) => index),
  ];

  requireEngine(
    isDeepStrictEqual(presentIndexes, expectedIndexes),
    'configured continuation current graph wave sequence differs',
  );

  return { state, frontier, executedWaves, processedSuffix, suffixRows, parseCurrentState };
}

function requireConfiguredPath(paths: UntrustedMastraSnapshot['suspendedPaths'], index: number, pathIndex: number) {
  requireEngine(
    pathIndex >= 0 &&
      paths &&
      isObjectValue(paths) &&
      !isEntrySequence(paths) &&
      Object.keys(paths).length === 1 &&
      Object.keys(paths)[0] === 'wave-' + index &&
      isEntrySequence(paths['wave-' + index]) &&
      isDeepStrictEqual(paths['wave-' + index], [pathIndex]),
    'configured continuation current suspended path differs',
  );
}

function configuredResult(plan: ConfiguredPlan, engine: ConfiguredEngine): SessionBridgeSnapshot {
  const { oldRunId } = plan;
  const { persisted } = engine;

  const { state, frontier, executedWaves, processedSuffix, suffixRows, parseCurrentState } = replayConfiguredSuffix(
    plan,
    engine,
  );

  if (frontier) {
    requireConfiguredPath(persisted.suspendedPaths, frontier.index, executedWaves.indexOf(frontier.index));

    return {
      run_id: oldRunId,
      status: 'suspended',
      step_id: 'wave-' + frontier.index,
      requests: frontier.requests,
      observations: state.observations,
    };
  }

  requireEngine(
    persisted.status === 'success' &&
      processedSuffix === suffixRows.length &&
      isDeepStrictEqual(parseCurrentState(persisted.result), state) &&
      isDeepStrictEqual(persisted.suspendedPaths ?? {}, {}),
    'configured continuation terminal current graph result differs',
  );

  return {
    run_id: oldRunId,
    status: 'success',
    step_id: null,
    requests: [],
    observations: state.observations,
  };
}

/**
 * Read the configured-graph continuation while retaining the original Mastra
 * run. The old graph is accepted only as the persisted input and completed
 * prefix; the replacement prewriter wave and every later wave use the current
 * configuration and source scope.
 */
export function readConfiguredContinuationSessionEngineSnapshot(
  binding: SessionEngineBinding,
  receipt: ConfiguredFrontierReceipt,
  runtimeCodeContinuations?: readonly QualifiedRuntimeCodeContinuationReceipt[],
): SessionBridgeSnapshot {
  const plan = configuredPlan(binding, receipt, runtimeCodeContinuations);
  const { oldRunId, boundaryStep } = plan;
  const engine = configuredEngine(plan);
  const { beforeStep, persisted, currentRequests, normalizedBeforeImage } = engine;

  if (beforeStep.status === 'suspended') {
    requireEngine(persisted.status === 'suspended', 'configured continuation suspended beforewriter graph differs');

    return {
      run_id: oldRunId,
      status: 'suspended',
      step_id: boundaryStep,
      requests: currentRequests,
      observations: normalizedBeforeImage.observations,
    };
  }

  requireEngine(
    beforeStep.status === 'success' && persisted.status !== 'failed' && persisted.status !== 'canceled',
    'configured continuation current prewriter wave is partial or failed',
  );

  return configuredResult(plan, engine);
}

interface InitialSourceEngineContinuation {
  readonly receipt: InitialSourceContinuationReceipt;
  readonly journal: MastraSessionLedgerState;
}

function requireInitialRunBinding(binding: SessionEngineBinding, receipt: InitialSourceContinuationReceipt) {
  const { request, prior_work: prior, prior_journal: priorJournal } = receipt;
  requireEngine(
    request.identity.work_id === binding.context.work_id &&
      request.attempt === binding.context.attempt &&
      request.configDigest === runtimeConfigDigest(binding.config) &&
      request.configDigest === prior.binding.config_digest &&
      request.priorRuntimeCodeDigest === prior.binding.runtime_code_digest &&
      request.currentRuntimeCodeDigest === receipt.successor_work.binding.runtime_code_digest &&
      prior.execution.run_id === priorJournal.run_id &&
      prior.execution.run_id === binding.runId &&
      prior.binding.workflow_id === binding.workflowId,
    'initial-source receipt, current binding or journal differs',
  );
}

function requireInitialJournalBinding(
  binding: SessionEngineBinding,
  receipt: InitialSourceContinuationReceipt,
  journal: MastraSessionLedgerState,
) {
  const { request, prior_work: prior, prior_journal: priorJournal } = receipt;

  const currentScope = request.currentSourceScope,
    originalScope = priorJournal.source_scope,
    journalSource = journal.source_scope;

  requireEngine(
    binding.context.scope_digest === currentScope.digest &&
      originalScope?.digest === prior.binding.work_source_revision &&
      journal.schema === 'MastraSessionLedger/v1' &&
      journal.workspace_id === priorJournal.workspace_id &&
      journal.work_id === request.identity.work_id &&
      journal.attempt === request.attempt &&
      journal.run_id === prior.execution.run_id &&
      journalSource !== undefined &&
      journalSource !== null,
    'initial-source receipt, current binding or journal differs',
  );

  return journalSource;
}

function originalUnissuedRequest(receipt: InitialSourceContinuationReceipt) {
  const priorJournal = receipt.prior_journal;

  const originalItem = priorJournal.items[0],
    originalRequest = parseSessionBridgeRequest(originalItem?.request);

  requireEngine(
    originalItem &&
      priorJournal.step_id === 'wave-0' &&
      priorJournal.completed.length === 0 &&
      priorJournal.items.length === 1 &&
      originalItem.issue_id === null &&
      originalItem.observation === null &&
      originalItem.host_reservation === undefined &&
      originalItem.research_activation === undefined &&
      originalItem.research_normalization === undefined &&
      priorJournal.research_wave_exposure === undefined,
    'initial-source receipt does not retain the original wave-0 request',
  );

  return originalRequest;
}

function matchesInitialWave(
  candidate: SessionBridgeRequest,
  binding: SessionEngineBinding,
  configDigest: string,
  scopeDigest: string | undefined,
) {
  return (
    candidate.run_id === binding.runId &&
    candidate.workflow_id === binding.workflowId &&
    candidate.wave_index === 0 &&
    candidate.config_digest === configDigest &&
    candidate.scope_digest === scopeDigest &&
    candidate.corrective_execution === undefined
  );
}

function requireInitialActionPair(
  binding: SessionEngineBinding,
  receipt: InitialSourceContinuationReceipt,
  currentRequest: SessionBridgeRequest,
) {
  const { request, prior_work: prior, prior_journal: priorJournal } = receipt;
  const originalRequest = originalUnissuedRequest(receipt);
  requireEngine(
    matchesInitialWave(originalRequest, binding, prior.binding.config_digest, priorJournal.source_scope?.digest) &&
      matchesInitialWave(currentRequest, binding, request.configDigest, request.currentSourceScope.digest) &&
      originalRequest.assignment_index === currentRequest.assignment_index &&
      originalRequest.stage_id === currentRequest.stage_id &&
      originalRequest.role === currentRequest.role,
    'initial-source receipt does not retain the original wave-0 request',
  );

  const currentScope = request.currentSourceScope,
    initialContext: SessionHandoffContext = {
      work_id: request.identity.work_id,
      attempt: request.attempt,
      scope_digest: currentScope.digest,
    };

  const actions = sessionActionsForWave(
      binding.config,
      binding.selection,
      initialContext,
      binding.workflowId,
      0,
      [],
      undefined,
      prior.lifecycle.risk,
    ),
    action = actions[0];

  requireEngine(actions.length === 1 && action, 'current initial wave no longer has one readonly assignment');

  const expectedCurrentRequest = buildSessionBridgeRequest({
    runId: binding.runId,
    workflowId: binding.workflowId,
    configDigest: request.configDigest,
    context: initialContext,
    waveIndex: 0,
    action,
    configuredContext: configuredContextForStage(
      binding.repositoryRoot,
      binding.config,
      binding.workflowId,
      action.stage_id,
      initialContext,
    ),
    priorResults: [],
  });

  requireEngine(
    isDeepStrictEqual(currentRequest, expectedCurrentRequest) && currentRequest.action_id !== originalRequest.action_id,
    'receipt current initial request differs from current configured behavior',
  );
}

function matchesInitialObservation(
  item: MastraSessionLedgerState['items'][number],
  currentRequest: SessionBridgeRequest,
) {
  if (item.observation === null) return true;

  return (
    item.issue_id !== null &&
    item.observation.issue_id === item.issue_id &&
    item.observation.action_id === currentRequest.action_id &&
    (item.observation.status === 'reported_complete' || item.observation.status === 'reported_failed') &&
    item.observation.output_digest === canonicalJsonDigest(item.observation.summary)
  );
}

function requireRetainedInitialItem(journal: MastraSessionLedgerState, currentRequest: SessionBridgeRequest) {
  const firstCompleted = journal.completed[0],
    currentInitialItem =
      firstCompleted?.step_id === 'wave-0'
        ? firstCompleted.items[0]
        : journal.step_id === 'wave-0'
          ? journal.items[0]
          : undefined;

  requireEngine(currentInitialItem, 'current initial wave-0 journal item is missing');
  requireEngine(
    isDeepStrictEqual(parseSessionBridgeRequest(currentInitialItem.request), currentRequest) &&
      currentInitialItem.request.action_id === currentRequest.action_id &&
      matchesInitialObservation(currentInitialItem, currentRequest),
    'current initial request is not the retained wave-0 journal item',
  );

  if (firstCompleted) {
    requireEngine(
      firstCompleted.step_id === 'wave-0' &&
        firstCompleted.items.length === 1 &&
        currentInitialItem.issue_id !== null &&
        currentInitialItem.observation?.status === 'reported_complete',
      'initial-source completed prefix differs from its receipt',
    );

    return;
  }

  requireCurrentInitialFrontier(journal, currentRequest);
}

function requireCurrentInitialFrontier(journal: MastraSessionLedgerState, currentRequest: SessionBridgeRequest) {
  requireEngine(
    journal.completed.length === 0 &&
      journal.step_id === 'wave-0' &&
      journal.items.length === 1 &&
      journal.source_scope?.digest === currentRequest.scope_digest,
    'initial-source current frontier is not the retained wave-0 request',
  );
}

function initialWaveSuccessor(
  binding: SessionEngineBinding,
  receipt: InitialSourceContinuationReceipt,
  stepId: string,
) {
  const prior = receipt.prior_work;

  const currentWave = /^wave-(\d+)$/.exec(stepId),
    plannedWaves = [
      ...compileDevelopmentWorkflow(
        binding.config,
        binding.selection.team,
        binding.workflowId,
        binding.selection.risk_flags,
        binding.lifecycleRisk ?? prior.lifecycle.risk,
      ).waves.entries(),
    ].flatMap(([index, wave]) => (wave.every((stage) => stage.assignments.length === 0) ? [] : [index])),
    currentWaveIndex = currentWave ? Number(currentWave[1]) : -1,
    currentPosition = plannedWaves.indexOf(currentWaveIndex);

  requireEngine(
    currentPosition >= 0 && currentWave && 'wave-' + Number(currentWave[1]) === stepId,
    'initial-source journal step is not in the current workflow',
  );

  return plannedWaves[currentPosition + 1];
}

function hasCompletedReport(item: MastraSessionLedgerState['items'][number]) {
  return (
    item.issue_id !== null &&
    item.observation?.status === 'reported_complete' &&
    item.observation.issue_id === item.issue_id &&
    item.observation.action_id === item.request.action_id &&
    item.observation.output_digest === canonicalJsonDigest(item.observation.summary)
  );
}

function requireAdvancedInitialSnapshot(
  journal: MastraSessionLedgerState,
  snapshot: SessionBridgeSnapshot,
  completedObservations: SessionBridgeSnapshot['observations'],
  nextWaveIndex: number | undefined,
) {
  const currentObservations = journal.items.map((item) =>
      item.observation === null ? null : parseSessionBridgeObservation(item.observation),
    ),
    currentWaveComplete = journal.items.length > 0 && journal.items.every(hasCompletedReport),
    expectedStepId = nextWaveIndex === undefined ? null : 'wave-' + nextWaveIndex,
    expectedStatus = expectedStepId === null ? 'success' : 'suspended';

  requireEngine(
    currentWaveComplete &&
      snapshot.step_id === expectedStepId &&
      snapshot.status === expectedStatus &&
      isDeepStrictEqual(snapshot.observations, [...completedObservations, ...currentObservations]),
    'initial-source engine advanced beyond the current Host journal without its complete reported wave',
  );
}

function requireInitialEngineProgress(
  binding: SessionEngineBinding,
  receipt: InitialSourceContinuationReceipt,
  journal: MastraSessionLedgerState,
  currentRequest: SessionBridgeRequest,
  snapshot: SessionBridgeSnapshot,
) {
  const completedObservations = journal.completed.flatMap((wave) =>
    wave.items.map((item) => parseSessionBridgeObservation(item.observation)),
  );

  if (journal.step_id === null) {
    requireEngine(
      journal.items.length === 0 &&
        snapshot.step_id === null &&
        ['success', 'failed', 'canceled'].includes(snapshot.status) &&
        isDeepStrictEqual(snapshot.observations, completedObservations),
      'initial-source terminal engine result differs from current Host journal',
    );

    return;
  }

  const nextWaveIndex = initialWaveSuccessor(binding, receipt, journal.step_id);

  if (snapshot.step_id === journal.step_id) {
    requireEngine(
      snapshot.status === 'suspended' &&
        isDeepStrictEqual(
          snapshot.requests,
          journal.step_id === 'wave-0'
            ? [currentRequest]
            : journal.items.map((item) => parseSessionBridgeRequest(item.request)),
        ) &&
        isDeepStrictEqual(snapshot.observations, completedObservations),
      'initial-source engine frontier differs from current Host journal',
    );

    return;
  }

  requireAdvancedInitialSnapshot(journal, snapshot, completedObservations, nextWaveIndex);
}

/**
 * Read the same run after an expired, execution-only initial-source continuation.
 * Only the receipt-proven wave-0 input is allowed to retain its old Source digest;
 * all current requests and later states are validated against current bindings.
 */
export function readInitialSourceContinuationSessionEngineSnapshot(
  binding: SessionEngineBinding,
  value: InitialSourceContinuationReceipt,
  journalSnapshot: MastraSessionLedgerSnapshot,
  hostSnapshot: HostStateSnapshot,
  frontierCodeRebind?: InitialSourceFrontierCodeRebindReceipt | null,
  completedSourceReportRecovery?: CompletedSourceReportRecoveryReceipt | null,
): SessionBridgeSnapshot {
  const journal = journalSnapshot.state;
  const work = hostSnapshot.work;
  const receipt = validateInitialSourceContinuationReceipt(value);
  const currentRequest = parseSessionBridgeRequest(receipt.request.currentInitialRequest);
  requireInitialRunBinding(binding, receipt);
  const journalSource = requireInitialJournalBinding(binding, receipt, journal);

  if (
    work ||
    frontierCodeRebind ||
    completedSourceReportRecovery ||
    journalSource.digest !== receipt.request.currentSourceScope.digest
  ) {
    requireEngine(work, 'evolved initial-source Journal requires trusted current Host Work');
    validateInitialSourceContinuationLineage(
      work,
      receipt,
      journal,
      frontierCodeRebind,
      completedSourceReportRecovery,
      hostSnapshot.runtimeCodeContinuations,
      hostSnapshot.initialSourceBindingCheckpoints?.find((value) => value.continuation_id === receipt.continuation_id),
    );
  }

  if (completedSourceReportRecovery) {
    validateCompletedSourceReportRecoveryCurrentWorkJoin(
      hostSnapshot,
      journalSnapshot,
      receipt,
      frontierCodeRebind ?? null,
      completedSourceReportRecovery,
    );
  }

  requireInitialActionPair(binding, receipt, currentRequest);
  requireRetainedInitialItem(journal, currentRequest);
  const snapshot = readSessionEngineSnapshotInternal(binding, { receipt, journal });
  requireEngine(snapshot, 'initial-source retained engine snapshot is missing');
  requireInitialEngineProgress(binding, receipt, journal, currentRequest, snapshot);

  return snapshot;
}

/** Existing-file inspection only; never constructs LibSQL, initializes tables or creates a run. */
export function readSessionEngineSnapshot(binding: SessionEngineBinding): SessionBridgeSnapshot | null {
  return readSessionEngineSnapshotInternal(binding);
}

function engineDecoders(binding: SessionEngineBinding, initial: InitialSourceEngineContinuation | undefined) {
  const { selection, context, workflowId } = binding;
  const configDigest = runtimeConfigDigest(binding.config);

  const parseState = (value: unknown) => {
    const state = parseSessionBridgeRunState(value);
    requireEngine(
      isDeepStrictEqual(state, value) &&
        state.work_id === context.work_id &&
        state.attempt === context.attempt &&
        state.workflow_id === workflowId &&
        state.scope_digest === context.scope_digest &&
        state.config_digest === configDigest &&
        isDeepStrictEqual(state.selection, selection),
      'run context differs',
    );

    return state;
  };

  const parseInitialInput = (value: unknown) => {
    if (!initial) throw new Error('Session engine: initial-source input lacks its Host receipt');

    const state = parseSessionBridgeRunState(value),
      receipt = initial.receipt,
      priorScope = receipt.prior_journal.source_scope;

    requireEngine(
      isDeepStrictEqual(state, value) &&
        state.work_id === receipt.request.identity.work_id &&
        state.attempt === receipt.request.attempt &&
        state.workflow_id === receipt.prior_work.binding.workflow_id &&
        state.scope_digest === priorScope?.digest &&
        state.config_digest === receipt.prior_work.binding.config_digest &&
        isDeepStrictEqual(state.selection, selection) &&
        state.observations.length === 0,
      'retained initial-source input differs from its receipt',
    );

    return state;
  };

  return { parseState, parseInitialInput, configDigest };
}

type EngineDecoders = ReturnType<typeof engineDecoders>;

function requireInitialEngineStep(
  binding: SessionEngineBinding,
  persisted: UntrustedMastraSnapshot,
  initial: InitialSourceEngineContinuation,
  decoders: EngineDecoders,
  input: RunState,
) {
  const { parseInitialInput } = decoders;

  const receipt = initial.receipt,
    originalRequest = parseSessionBridgeRequest(receipt.prior_journal.items[0]?.request),
    beforeimage: SessionBridgeSnapshot = {
      run_id: receipt.prior_work.execution.run_id!,
      status: 'suspended',
      step_id: 'wave-0',
      requests: [originalRequest],
      observations: [],
    },
    originalStep = decodeMastraStep(persisted.context['wave-0']);

  requireEngine(
    receipt.request.priorEngineSnapshot &&
      isDeepStrictEqual(receipt.request.priorEngineSnapshot, beforeimage) &&
      originalStep &&
      isDeepStrictEqual(parseInitialInput(originalStep.payload), input) &&
      originalRequest.run_id === binding.runId &&
      originalRequest.wave_index === 0,
    'actual initial-source input or old wave-0 request differs from the frozen beforeimage',
  );

  if (originalStep.status === 'suspended') {
    requireFrozenSuspension(persisted, originalStep, originalRequest);

    return;
  }

  requireInitialStepOutput(initial, originalStep, decoders, input);
}

function requireFrozenSuspension(
  persisted: UntrustedMastraSnapshot,
  originalStep: UntrustedMastraStep,
  originalRequest: SessionBridgeRequest,
) {
  requireEngine(
    persisted.status === 'suspended' &&
      unknownArray(originalStep.suspendPayload?.requests) &&
      isDeepStrictEqual(originalStep.suspendPayload.requests.map(parseSessionBridgeRequest), [originalRequest]) &&
      !Object.hasOwn(originalStep, 'resumePayload') &&
      !Object.hasOwn(originalStep, 'output') &&
      Object.keys(persisted.context)
        .filter((key) => /^wave-\d+$/.test(key))
        .join(',') === 'wave-0',
    'initial-source beforeimage has a completed prefix or changed suspension',
  );
}

function requireInitialStepOutput(
  initial: InitialSourceEngineContinuation,
  originalStep: UntrustedMastraStep,
  decoders: EngineDecoders,
  input: RunState,
) {
  const { parseState } = decoders;
  const { request } = initial.receipt;

  const currentInitialItems = [
    ...initial.journal.completed.flatMap((wave) => wave.items),
    ...initial.journal.items,
  ].filter((item) => item.request.action_id === request.currentInitialRequest.action_id);

  requireEngine(
    originalStep.status === 'success' && currentInitialItems.length === 1,
    'successful initial-source wave-0 step has no unique Host item',
  );
  const currentInitialItem = currentInitialItems[0]!;
  requireEngine(
    isDeepStrictEqual(parseSessionBridgeRequest(currentInitialItem.request), request.currentInitialRequest) &&
      currentInitialItem.issue_id !== null &&
      currentInitialItem.observation !== null,
    'successful initial-source wave-0 step lacks its current issued Host result',
  );

  const observation = parseSessionBridgeObservation(currentInitialItem.observation),
    resumeValues = originalStep.resumePayload?.observations;

  requireEngine(
    isDeepStrictEqual(observation, { ...currentInitialItem.observation }) &&
      hasCompletedReport(currentInitialItem) &&
      unknownArray(resumeValues) &&
      resumeValues.length === 1 &&
      isDeepStrictEqual(parseSessionBridgeObservation(resumeValues[0]), observation) &&
      isDeepStrictEqual(parseState(originalStep.output), {
        ...input,
        config_digest: request.currentInitialRequest.config_digest,
        scope_digest: request.currentInitialRequest.scope_digest,
        observations: [observation],
      }),
    'successful initial-source wave-0 output differs from its complete current Host observation',
  );
}

function suspendedEngineStep(persisted: UntrustedMastraSnapshot) {
  const suspended = Object.entries(persisted.context).filter(
    ([key, step]) => /^wave-\d+$/.test(key) && unknownRecord(step) && step.status === 'suspended',
  );

  const terminal = ['success', 'failed', 'canceled'].includes(persisted.status);
  requireEngine(
    terminal ? suspended.length === 0 : persisted.status === 'suspended' && suspended.length === 1,
    'frontier is unknown or inconsistent',
  );
  const step = suspended[0];

  const frontier = decodeMastraStep(step?.[1]);

  return { terminal, step, frontier };
}

function requireEnginePaths(
  persisted: UntrustedMastraSnapshot,
  step: ReturnType<typeof suspendedEngineStep>['step'],
  terminal: boolean,
) {
  const paths = persisted.suspendedPaths ?? {};
  const suspendedIndexes = step ? paths[step[0]] : undefined;
  requireEngine(
    terminal
      ? Object.keys(paths).length === 0
      : Object.keys(paths).length === 1 &&
          Object.keys(paths)[0] === step![0] &&
          unknownArray(suspendedIndexes) &&
          suspendedIndexes.length === 1 &&
          Number.isSafeInteger(suspendedIndexes[0]),
    'suspended path differs',
  );
}

function engineFrontier(
  persisted: UntrustedMastraSnapshot,
  initial: InitialSourceEngineContinuation | undefined,
  decoders: EngineDecoders,
) {
  const { parseState, parseInitialInput } = decoders;
  const { terminal, step, frontier } = suspendedEngineStep(persisted);
  const initialBoundarySuspended = !!initial && step?.[0] === 'wave-0' && frontier?.status === 'suspended';

  const stateValue = persisted.status === 'success' ? persisted.result : (frontier?.payload ?? persisted.context.input);

  const state = initialBoundarySuspended ? parseInitialInput(stateValue) : parseState(stateValue);
  const persistedRequests = frontier?.suspendPayload?.requests?.map(parseSessionBridgeRequest) ?? [];
  const requests = initialBoundarySuspended ? [initial!.receipt.request.currentInitialRequest] : persistedRequests;
  requireEnginePaths(persisted, step, terminal);

  return { state, step, terminal, requests, initialBoundarySuspended, persistedRequests };
}

type EngineFrontier = ReturnType<typeof engineFrontier>;

function requireEngineRequests(
  binding: SessionEngineBinding,
  frontier: EngineFrontier,
  initial: InitialSourceEngineContinuation | undefined,
  configDigest: string,
) {
  const { runId, workflowId, context } = binding;
  const { requests, terminal, initialBoundarySuspended, persistedRequests } = frontier;

  if (initialBoundarySuspended) {
    const originalRequest = parseSessionBridgeRequest(initial!.receipt.prior_journal.items[0]?.request);
    requireEngine(
      !terminal && persistedRequests.length === 1 && isDeepStrictEqual(persistedRequests, [originalRequest]),
      'initial-source persisted request is not the frozen original wave-0 boundary',
    );
  }

  requireEngine(terminal ? requests.length === 0 : requests.length > 0, 'suspended requests are missing');
  requireEngine(
    requests.every(
      (request) =>
        request.run_id === runId &&
        request.workflow_id === workflowId &&
        request.config_digest === configDigest &&
        request.scope_digest === context.scope_digest,
    ),
    'request context differs',
  );
}

function executionGraph(binding: SessionEngineBinding, persisted: UntrustedMastraSnapshot) {
  const { config, selection, workflowId } = binding;

  const correction =
      binding.correctiveExecution === undefined ? undefined : normalizeCorrectiveExecution(binding.correctiveExecution),
    actionProjector = createSessionActionProjector(config, selection, workflowId, binding.lifecycleRisk),
    executedWaves = actionProjector.executableWaveIndices(correction?.stage_ids);

  const waveIds = new Set(Object.keys(persisted.context).filter((key) => key.startsWith('wave-')));
  const presentWaves = executedWaves.slice(0, waveIds.size);
  requireEngine(
    waveIds.size <= executedWaves.length && presentWaves.every((index) => waveIds.has('wave-' + index)),
    'configured execution prefix differs',
  );

  return { correction, actionProjector, executedWaves, presentWaves, context: binding.context };
}

type ExecutionGraph = ReturnType<typeof executionGraph>;

function completedWaveOutput(
  graph: ExecutionGraph,
  waveIndex: number,
  prior: RunState,
  recorded: UntrustedMastraStep,
  decoders: EngineDecoders,
) {
  const { actionProjector, context, correction } = graph;
  const { parseState } = decoders;
  const output = parseState(recorded.output);
  const appended = output.observations.slice(prior.observations.length);
  const actions = actionProjector.actionsForWave(context, waveIndex, [], correction);
  const actionIds = new Set(appended.map((observation) => observation.action_id));
  requireEngine(
    isDeepStrictEqual(output.observations.slice(0, prior.observations.length), prior.observations) &&
      appended.length === actions.length &&
      actionIds.size === actions.length &&
      actions.every((action) => actionIds.has(action.action_id)) &&
      appended.every(
        (observation) =>
          observation.status === 'reported_complete' &&
          observation.output_digest === canonicalJsonDigest(observation.summary),
      ) &&
      isDeepStrictEqual(recorded.resumePayload?.observations, appended),
    'completed wave observations differ',
  );

  return output;
}

function replayEngineGraph(
  graph: ExecutionGraph,
  persisted: UntrustedMastraSnapshot,
  input: RunState,
  decoders: EngineDecoders,
  initial: InitialSourceEngineContinuation | undefined,
) {
  const { presentWaves } = graph;
  const { parseState, parseInitialInput } = decoders;
  let prior = input;
  let incomplete: string | null = null;

  for (const [position, waveIndex] of presentWaves.entries()) {
    const id = 'wave-' + waveIndex;
    const recorded = decodeMastraStep(persisted.context[id]);
    requireEngine(recorded, 'recorded wave is missing');

    const recordedInput =
      initial && waveIndex === 0 ? parseInitialInput(recorded.payload) : parseState(recorded.payload);

    requireEngine(isDeepStrictEqual(recordedInput, prior), 'wave payload chain differs');

    if (recorded.status !== 'success') {
      requireEngine(
        position === presentWaves.length - 1 && recorded.status === persisted.status,
        'prior wave is not successful',
      );
      incomplete = id;
      continue;
    }

    prior = completedWaveOutput(graph, waveIndex, prior, recorded, decoders);
  }

  return { prior, incomplete };
}

function requireGraphResult(
  graph: ExecutionGraph,
  persisted: UntrustedMastraSnapshot,
  frontier: EngineFrontier,
  result: ReturnType<typeof replayEngineGraph>,
) {
  const { incomplete, prior } = result;
  const { step, state } = frontier;
  const { presentWaves, executedWaves } = graph;
  requireEngine(
    persisted.status === 'success'
      ? incomplete === null && presentWaves.length === executedWaves.length && isDeepStrictEqual(state, prior)
      : persisted.status === 'suspended'
        ? incomplete === step![0] && isDeepStrictEqual(state, prior)
        : incomplete !== null || presentWaves.length === 0,
    'terminal result or execution frontier differs',
  );
}

function requireFrontierActions(graph: ExecutionGraph, persisted: UntrustedMastraSnapshot, frontier: EngineFrontier) {
  const { state, step, requests } = frontier;
  const { context, executedWaves, actionProjector, correction } = graph;
  const paths = persisted.suspendedPaths;

  if (step) {
    const waveIndex = Number(step[0].slice(5));
    const executionIndex = executedWaves.indexOf(waveIndex);
    requireEngine(
      executionIndex >= 0 && isDeepStrictEqual(paths[step[0]], [executionIndex]),
      'configured suspended execution path differs',
    );
    const actions = actionProjector.actionsForWave(context, waveIndex, [], correction);
    requireEngine(
      actions.length === requests.length &&
        actions.every((action, index) => {
          const request = requests[index]!;

          return (
            request.wave_index === waveIndex &&
            request.action_id === action.action_id &&
            request.stage_id === action.stage_id &&
            request.assignment_index === action.assignment_index &&
            request.role === action.role &&
            isDeepStrictEqual(request.corrective_execution, correction) &&
            request.bindings_manifest_ref ===
              canonicalJsonDigest({
                config_digest: state.config_digest,
                scope_digest: context.scope_digest,
                work_id: context.work_id,
                attempt: context.attempt,
                action_id: action.action_id,
                stage_id: action.stage_id,
                configured_context_digest: request.configured_context_digest ?? null,
                wave_index: waveIndex,
                prior_results: state.observations.map((observation) => observation.output_digest),
              })
          );
        }),
      'configured frontier requests differ',
    );
  }
}

function validatedEngineSnapshot(
  binding: SessionEngineBinding,
  persisted: UntrustedMastraSnapshot,
  initial: InitialSourceEngineContinuation | undefined,
): SessionBridgeSnapshot {
  const { runId } = binding;
  const decoders = engineDecoders(binding, initial);
  const { parseState, parseInitialInput } = decoders;
  const input = initial ? parseInitialInput(persisted.context.input) : parseState(persisted.context.input);

  if (initial) requireInitialEngineStep(binding, persisted, initial, decoders, input);
  requireEngine(input.observations.length === 0, 'initial observations are not empty');
  const frontier = engineFrontier(persisted, initial, decoders);
  const { state, step, requests } = frontier;
  requireEngine(
    state.observations.every((observation) => observation.output_digest === canonicalJsonDigest(observation.summary)) &&
      new Set(state.observations.map((observation) => observation.action_id)).size === state.observations.length,
    'observations differ or are duplicated',
  );
  requireEngineRequests(binding, frontier, initial, decoders.configDigest);
  const graph = executionGraph(binding, persisted);
  requireGraphResult(graph, persisted, frontier, replayEngineGraph(graph, persisted, input, decoders, initial));
  requireFrontierActions(graph, persisted, frontier);

  return {
    run_id: runId,
    status: persisted.status,
    step_id: step?.[0] ?? null,
    requests,
    observations: state.observations,
  };
}

function readSessionEngineSnapshotInternal(binding: SessionEngineBinding, initial?: InitialSourceEngineContinuation) {
  const { repositoryRoot, config, workflowId, runId } = binding;
  const relative = sessionBridgeDatabaseRelativePath(config);
  const access = requireSafeRepositoryAccess(repositoryRoot);

  if (!access.fileExists(relative, 'persisted session engine')) {
    return null;
  }

  const target = path.join(repositoryRoot, relative);
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot);
  const database = openAdmittedWorkspaceDatabase(repositoryRoot, relative, workspaceId, true);
  const before = workspaceDatabaseFileIdentity(database);
  let readOutcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

  try {
    requireEngine(
      database.query("SELECT name FROM sqlite_master WHERE name='mastra_workflow_snapshot' AND type='table'").get(),
      'snapshot table is missing',
    );

    const rows = database
      .query('SELECT workflow_name,run_id,json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?')
      .all(runId);

    if (rows.length === 0) return null;
    requireEngine(
      isSessionEngineSnapshotRows(rows) && rows.length === 1 && rows[0]!.workflow_name === workflowId,
      'run identity is ambiguous or foreign',
    );
    const persisted = decodeMastraSnapshot(rows[0]!.snapshot);
    requireEngine(
      persisted && persisted.runId === runId && persisted.context && !isEntrySequence(persisted.context),
      'snapshot identity is invalid',
    );

    return validatedEngineSnapshot(binding, persisted, initial);
  } catch (error) {
    readOutcome = { ok: false, error };
    throw error;
  } finally {
    finishSessionEngineRead(database, readOutcome, access, target, before, 'database was substituted');
  }
}
