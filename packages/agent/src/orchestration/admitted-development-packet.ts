import { sharedValidator } from '../contracts/schema-registry.js';
import scopeSchema from '../../schemas/implementation-scope.v1.schema.json' with { type: 'json' };
import { validateAcceptanceManifestSchema as validAcceptance } from '../contracts/acceptance-manifest-schema.js';
import {
  assertLoadedRuntimeConfig,
  runtimeConfigDigest,
  selectWorkflow,
  type AgentRuntimeConfig,
  type WorkItemSelection,
} from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import type { CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { coordinationLedgerDigest } from '../contracts/envelopes.js';
import type { HostStateStore } from '../host-state.js';
import type {
  HostStateSnapshot,
  WorkIdentity,
  WorkState,
  InitialSourceBindingCheckpoint,
} from '../host-state-types.js';
import { type DeliveredWorkContinuationReceipt } from './mastra-session-ledger.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import {
  projectQualifiedRuntimeCodeAncestor,
  type QualifiedRuntimeCodeContinuationReceipt,
} from './qualified-runtime-code-continuation.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import { isRecord as isPacketRecord } from '../contracts/forward-controller-values.js';

import {
  projectConfiguredRuntimeCodeAncestor,
  type ConfiguredFrontierRecoveryView,
} from './failed-prewriter-transition.js';
import {
  validateInitialSourceContinuationReceipt,
  type InitialSourceContinuationReceipt,
} from './initial-source-receipt-validation.js';
import {
  validateInitialSourceFrontierCodeRebindReceipt,
  type InitialSourceFrontierCodeRebindReceipt,
} from './initial-source-frontier-code-rebind.js';
import {
  validateCompletedSourceReportRecoveryCurrentWorkJoin,
  validateCompletedSourceReportRecoveryReceipt,
  type CompletedSourceReportRecoveryReceipt,
} from './completed-source-report-recovery.js';
import {
  validateConfiguredFrontierReceiptStructure,
  type ConfiguredFrontierReceipt,
} from './delivered-work-continuation-repair.js';
import {
  validateResearchResult,
  validateResearchSynthesis,
  validateSynthesisReferencesForResults,
  type ResearchResult,
  type ResearchSynthesis,
} from '../research-decision.js';
import type { LocalWorkAdmissionInput } from './local-work-admission.js';
import type { MastraSessionLedgerSnapshot, MastraSessionLedgerState } from './persistent-session-handoff.js';
import { buildConfiguredContext, type ConfiguredContext } from './configured-context.js';
import { buildDevelopmentTaskPacket, type DevelopmentTaskPacket } from './mastra-boundary.js';
import { snapshotAdmittedTaskSources, snapshotDeclaredSources } from './scoped-source-snapshot.js';
import {
  validateWorkSessionBinding,
  readCorrectivePacketJournals,
  selectCorrectiveEvidence,
} from './final-assurance.js';
import { parseObservedTesterVerdict, parseObservedValidatorVerdict } from './observed-verdicts.js';
import { observedReceiptEvidenceReference } from './observed-receipt-evidence.js';
import { historicalCorrectiveFreshSuccessorJoin } from './historical-corrective-rebind.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';
import { sha256Hex as sha256, SHA256_HEX } from '../contracts/check-primitives.js';

const validScope = sharedValidator<Scope>(scopeSchema, { strict: true, allErrors: true });

interface Scope {
  readonly scope_id: string;
  readonly work_id: string;
  readonly source_revision: string;
  readonly ac_ids: readonly string[];
  readonly allowed_paths: readonly string[];
  readonly implementation_paths: readonly string[];
  readonly documentation_paths?: readonly string[];
  readonly changed_symbols: readonly string[];
  readonly non_goals: readonly string[];
  readonly test_trace: readonly string[];
  readonly attribution: { readonly thread_id: string };
}

interface Acceptance {
  readonly scope: string;
  readonly source_revision: string;
  readonly ac_ids: readonly string[];
  readonly contracts: readonly {
    readonly id: string;
    readonly definition: string;
    readonly sr: string;
    readonly evidence: readonly string[];
  }[];
}

export interface AdmittedDevelopmentPacketInput {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly host: HostStateSnapshot;
  readonly sourceStore?: Pick<HostStateStore, 'snapshotCurrentTaskSourceSources'> &
    Partial<
      Pick<
        HostStateStore,
        | 'readDeliveredWorkContinuationReceipt'
        | 'readInitialSourceContinuationLineageView'
        | 'readInitialSourceContinuationReceipt'
        | 'readInitialSourceFrontierCodeRebindReceipt'
        | 'readCompletedSourceReportRecoveryReceipt'
        | 'readQualifiedRuntimeCodeContinuations'
        | 'readHistoricalCorrectiveSuccessor'
        | 'readStoppedSourceCaptureReceipt'
      >
    >;
  readonly ledger: MastraSessionLedgerSnapshot;
  readonly workItem: LocalWorkAdmissionInput['workItem'];
  readonly selection: WorkItemSelection;
  /** Earlier contract captures to compare with the current files when a caller already has them. */
  readonly scopeBytes?: Buffer;
  readonly acceptanceBytes?: Buffer;
  readonly configuredContext: ConfiguredContext | null;
}

interface AdmittedDevelopmentPacketCapture {
  readonly packet: DevelopmentTaskPacket;
  readonly planningJournal: MastraSessionLedgerState;
  readonly retained: ReturnType<typeof readCorrectivePacketJournals>['retained'];
  readonly scopeBytes: Buffer;
  readonly acceptanceBytes: Buffer;
}

/** The packet describes writer rights while the Journal retains the entire Source inventory. */
export function developmentPacketPaths(
  work: WorkState,
  implementationPaths?: readonly string[],
): Pick<DevelopmentTaskPacket, 'in_scope' | 'owned_paths'> {
  return {
    in_scope: [...(implementationPaths ?? work.binding.implementation_paths)],
    owned_paths: [...(implementationPaths ?? work.lifecycle.scope.allowed_paths)],
  };
}

function requirePacket(condition: {} | null | undefined, message: string): asserts condition {
  if (!condition) throw new Error(`admitted development packet: ${message}`);
}

export interface InitialSourceContinuationLineageView {
  readonly receipt: InitialSourceContinuationReceipt;
  readonly bindingCheckpoint?: InitialSourceBindingCheckpoint;
  readonly frontierCodeRebind: InitialSourceFrontierCodeRebindReceipt | null;
  readonly completedSourceReportRecovery: CompletedSourceReportRecoveryReceipt | null;
  readonly runtimeCodeContinuations?: readonly QualifiedRuntimeCodeContinuationReceipt[];
}

export type AcceptedSourceContinuation =
  | ConfiguredFrontierRecoveryView
  | InitialSourceContinuationReceipt
  | InitialSourceContinuationLineageView;

function isMastraSessionLedgerState(value: unknown): value is MastraSessionLedgerState {
  return (
    isPacketRecord(value) &&
    value.schema === 'MastraSessionLedger/v1' &&
    isStringValue(value.workspace_id) &&
    isStringValue(value.work_id) &&
    isNumberValue(value.attempt) &&
    isStringValue(value.run_id) &&
    Array.isArray(value.items) &&
    Array.isArray(value.completed) &&
    value.completed.every((wave) => isPacketRecord(wave) && Array.isArray(wave.items))
  );
}

function requireMastraSessionLedgerState(value: unknown): MastraSessionLedgerState {
  requirePacket(isMastraSessionLedgerState(value), 'current initial continuation Journal is invalid');

  return value;
}

function isConfiguredFrontierReceipt(
  value: DeliveredWorkContinuationReceipt | null | undefined,
): value is ConfiguredFrontierReceipt {
  return value !== null && value !== undefined && value.request.action.kind === 'configured_frontier';
}

function samePacket(left: unknown, right: unknown, digest = canonicalJsonDigest): boolean {
  try {
    return digest(left) === digest(right);
  } catch {
    return false;
  }
}

function initialContinuationBindingCore(binding: WorkState['binding']) {
  const result: Partial<WorkState['binding']> = { ...binding };
  delete result.work_source_revision;
  delete result.runtime_source_revision;
  delete result.runtime_code_digest;

  return result;
}

function intakeReference(work: WorkState) {
  const references = work.artifacts.filter(
    (item) => item.artifact_id === 'local-session-intake' && item.schema === 'VidaLocalSessionIntake/v1',
  );

  return references.length === 1 ? references[0] : null;
}

function sourceAuthorizationReferences(work: WorkState) {
  return work.lifecycle.references.filter(
    (reference) =>
      reference.kind === 'execution_approval' &&
      reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      reference.decision === 'approved' &&
      reference.disposition === 'current',
  );
}

export function isInitialSourceContinuationReceipt(value: unknown): value is InitialSourceContinuationReceipt {
  return isPacketRecord(value) && value.schema === 'InitialSourceContinuationReceipt/v1';
}

function validLineageContinuations(view: AcceptedSourceContinuation) {
  return (
    !('runtimeCodeContinuations' in view) ||
    view.runtimeCodeContinuations === undefined ||
    Array.isArray(view.runtimeCodeContinuations)
  );
}

export function isInitialSourceContinuationLineageView(
  value: AcceptedSourceContinuation | null | undefined,
): value is InitialSourceContinuationLineageView {
  return (
    isPacketRecord(value) &&
    [
      'completedSourceReportRecovery,frontierCodeRebind,receipt',
      'completedSourceReportRecovery,frontierCodeRebind,receipt,runtimeCodeContinuations',
      'bindingCheckpoint,completedSourceReportRecovery,frontierCodeRebind,receipt',
      'bindingCheckpoint,completedSourceReportRecovery,frontierCodeRebind,receipt,runtimeCodeContinuations',
    ].includes(Object.keys(value).sort().join(',')) &&
    validLineageContinuations(value) &&
    isInitialSourceContinuationReceipt(value.receipt) &&
    (value.frontierCodeRebind === null ||
      (isPacketRecord(value.frontierCodeRebind) &&
        value.frontierCodeRebind.schema === 'InitialSourceFrontierCodeRebindReceipt/v1')) &&
    (value.completedSourceReportRecovery === null ||
      (isPacketRecord(value.completedSourceReportRecovery) &&
        value.completedSourceReportRecovery.schema === 'CompletedSourceReportRecoveryReceipt/v1'))
  );
}

function initialSourceContinuationParts(
  value: AcceptedSourceContinuation | null | undefined,
): InitialSourceContinuationLineageView | null {
  if (isInitialSourceContinuationLineageView(value)) return value;

  return isInitialSourceContinuationReceipt(value)
    ? { receipt: value, frontierCodeRebind: null, completedSourceReportRecovery: null }
    : null;
}

/** Join the immutable initial receipt to the optional current Host-validated code-only descendant. */
export function readInitialSourceContinuationLineageView(
  sourceStore: Partial<
    Pick<
      HostStateStore,
      | 'readInitialSourceContinuationLineageView'
      | 'readInitialSourceContinuationReceipt'
      | 'readInitialSourceFrontierCodeRebindReceipt'
      | 'readCompletedSourceReportRecoveryReceipt'
      | 'readQualifiedRuntimeCodeContinuations'
    >
  >,
  identity: WorkIdentity,
  attempt: number,
): InitialSourceContinuationLineageView | null {
  if (sourceStore.readInitialSourceContinuationLineageView)
    return sourceStore.readInitialSourceContinuationLineageView(identity, attempt);
  const readInitial = sourceStore.readInitialSourceContinuationReceipt;

  if (!readInitial) return null;
  const initial = readInitial.call(sourceStore, identity, attempt);

  if (!initial) return null;
  const receipt = validateInitialSourceContinuationReceipt(initial);

  const frontierCodeRebind =
    sourceStore.readInitialSourceFrontierCodeRebindReceipt?.call(
      sourceStore,
      identity,
      attempt,
      receipt.continuation_id,
    ) ?? null;

  const completedSourceReportRecovery =
    sourceStore.readCompletedSourceReportRecoveryReceipt?.call(sourceStore, identity, attempt) ?? null;

  const result: InitialSourceContinuationLineageView = {
    receipt,
    frontierCodeRebind,
    completedSourceReportRecovery: completedSourceReportRecovery
      ? validateCompletedSourceReportRecoveryReceipt(completedSourceReportRecovery)
      : null,
  };

  if (sourceStore.readQualifiedRuntimeCodeContinuations)
    Object.assign(result, {
      runtimeCodeContinuations: sourceStore.readQualifiedRuntimeCodeContinuations(identity, attempt),
    });

  return result;
}

function initialFrontierCodeRebindWorkCore(work: WorkState) {
  const { revision: _workRevision, ...core } = work;

  const {
    runtime_code_digest: _bindingCodeDigest,
    runtime_source_revision: _bindingSourceRevision,
    ...binding
  } = work.binding;

  const { revision: _lifecycleRevision, ...lifecycle } = work.lifecycle;
  const { runtime_code_digest: _configCodeDigest, ...configBinding } = work.lifecycle.config_binding;

  return {
    ...core,
    binding,
    lifecycle: { ...lifecycle, config_binding: configBinding },
  };
}

type FrontierRecord = InitialSourceFrontierCodeRebindReceipt['record'];

function matchesFrontierAdmission(
  { request, prior_work: work, prior_journal: journal }: FrontierRecord,
  initial: InitialSourceContinuationReceipt,
) {
  return (
    request.nativeSessionHandle === initial.request.nativeSessionHandle &&
    work.lease?.thread_id === request.nativeSessionHandle &&
    work.lease.generation === request.leaseGeneration &&
    request.configDigest === work.binding.config_digest &&
    request.sourceScopeDigest === initial.request.currentSourceScope.digest &&
    request.sourceScopeDigest === journal.source_scope?.digest &&
    journal.workspace_id === work.workspace_id &&
    journal.work_id === request.identity.work_id &&
    journal.attempt === request.attempt
  );
}

function matchesFrontierAction({ request, prior_journal: journal }: FrontierRecord) {
  const item = journal.items[0];

  return (
    journal.items.length === 1 &&
    item?.request.action_id === request.actionId &&
    item.request.config_digest === request.configDigest &&
    item.request.scope_digest === request.sourceScopeDigest &&
    item.issue_id === null &&
    item.observation === null &&
    item.research_activation === undefined &&
    item.research_normalization === undefined &&
    item.host_reservation === undefined
  );
}

function matchesFrontierReceipt(
  receipt: InitialSourceFrontierCodeRebindReceipt,
  initial: InitialSourceContinuationReceipt,
) {
  const { record } = receipt;
  const currentDigest = record.request.newRuntimeCodeDigest;

  return (
    receipt.original_receipt_id === initial.continuation_id &&
    receipt.current_runtime_code_digest === currentDigest &&
    receipt.rights_granted === false &&
    receipt.accepted_result === false &&
    receipt.runtime_acceptance === false &&
    receipt.status === 'rebound'
  );
}

function matchesFrontierOrigin(record: FrontierRecord, initial: InitialSourceContinuationReceipt) {
  return (
    record.original_receipt_id === initial.continuation_id &&
    record.attempt === initial.request.attempt &&
    samePacket(record.identity, initial.request.identity) &&
    record.request.attempt === initial.request.attempt &&
    samePacket(record.request.identity, initial.request.identity) &&
    record.request.initialContinuationId === initial.continuation_id &&
    record.request.initialContinuationRequestDigest === initial.request_digest &&
    record.request.oldRuntimeCodeDigest === initial.request.currentRuntimeCodeDigest
  );
}

function matchesFrontierVersions(record: FrontierRecord, initial: InitialSourceContinuationReceipt) {
  return (
    record.prior_work_version.revision === initial.work_version.revision &&
    samePacket(record.prior_work_version, initial.work_version) &&
    record.prior_ledger_version.revision === initial.ledger_version.revision &&
    samePacket(record.prior_ledger_version, initial.ledger_version) &&
    record.prior_journal_version.revision > initial.journal_version.revision &&
    samePacket(record.prior_work, initial.successor_work) &&
    samePacket(record.prior_ledger, initial.successor_ledger, coordinationLedgerDigest) &&
    record.prior_journal.run_id === initial.successor_journal.run_id
  );
}

function completedInitialRequest(record: FrontierRecord, initial: InitialSourceContinuationReceipt) {
  return record.prior_journal.completed.some((wave) =>
    wave.items.some(
      (item) =>
        samePacket(item.request, initial.request.currentInitialRequest) &&
        item.issue_id !== null &&
        item.observation?.status === 'reported_complete' &&
        item.observation.issue_id === item.issue_id &&
        item.observation.action_id === item.request.action_id &&
        item.observation.output_digest === canonicalJsonDigest(item.observation.summary),
    ),
  );
}

function matchesFrontierSuccessor(record: FrontierRecord, work: WorkState) {
  const currentDigest = record.request.newRuntimeCodeDigest;

  return (
    samePacket(record.successor_work.binding, work.binding) &&
    record.successor_work.binding.runtime_code_digest === currentDigest &&
    record.successor_work.binding.runtime_source_revision === currentDigest &&
    record.work_version.revision <= work.revision &&
    record.rights_granted === false &&
    record.accepted_result === false &&
    record.runtime_acceptance === false &&
    record.status === 'rebound'
  );
}

function matchesRuntimeDigest(work: WorkState, digest: string) {
  return (
    work.binding.runtime_code_digest === digest &&
    work.binding.runtime_source_revision === digest &&
    work.lifecycle.config_binding.runtime_code_digest === digest
  );
}

function validateInitialSourceFrontierCodeRebindJoin(
  work: WorkState,
  initial: InitialSourceContinuationReceipt,
  receipt: InitialSourceFrontierCodeRebindReceipt | null,
): void {
  if (!receipt) return;
  const record = receipt.record;
  requirePacket(
    matchesFrontierReceipt(receipt, initial) &&
      matchesFrontierOrigin(record, initial) &&
      matchesFrontierVersions(record, initial) &&
      matchesFrontierAdmission(record, initial) &&
      matchesFrontierAction(record) &&
      completedInitialRequest(record, initial) &&
      matchesFrontierSuccessor(record, work) &&
      matchesRuntimeDigest(work, record.request.newRuntimeCodeDigest) &&
      samePacket(
        initialFrontierCodeRebindWorkCore(record.prior_work),
        initialFrontierCodeRebindWorkCore(record.successor_work),
      ),
    'Host code rebind does not prove the exact initial-receipt descendant or code-only Work projection',
  );
}

/** A Host-validated read checkpoint proves only this exact current-to-initial resource join. */
function initialSourceCurrentBindingMatches(
  currentWork: WorkState,
  projectedWork: WorkState,
  receipt: InitialSourceContinuationReceipt,
  checkpoint?: InitialSourceBindingCheckpoint,
): boolean {
  if (!checkpoint)
    return samePacket(
      initialContinuationBindingCore(receipt.prior_work.binding),
      initialContinuationBindingCore(projectedWork.binding),
    );
  requirePacket(
    samePacket(checkpoint, {
      schema: 'InitialSourceBindingCheckpoint/v1',
      continuation_id: receipt.continuation_id,
      request_digest: receipt.request_digest,
      work_version: { revision: currentWork.revision, digest: canonicalJsonDigest(currentWork) },
      boundary_binding_digest: canonicalJsonDigest(receipt.successor_work.binding),
    }),
    'initial Source binding checkpoint is stale, foreign or corrupt',
  );

  return samePacket(
    initialContinuationBindingCore(receipt.prior_work.binding),
    initialContinuationBindingCore({
      ...projectedWork.binding,
      allowed_resources: receipt.successor_work.binding.allowed_resources,
    }),
  );
}

type InitialLineage = {
  work: WorkState;
  receipt: InitialSourceContinuationReceipt;
  frontierCodeRebind: InitialSourceFrontierCodeRebindReceipt | null;
  completedSourceReportRecovery: CompletedSourceReportRecoveryReceipt | null;
};

function matchesInitialIdentity({ work, receipt }: InitialLineage) {
  const { request, prior_work: original, successor_work: successor } = receipt;
  const identity = work.binding;

  return (
    original.schema === 'WorkState/v1' &&
    successor.schema === 'WorkState/v1' &&
    request.identity.repository_id === identity.repository_id &&
    samePacket(request.identity.project_ids, identity.project_ids) &&
    request.identity.integrations_digest === identity.integrations_digest &&
    request.identity.work_id === identity.lifecycle_work_id
  );
}

function matchesInitialVersions({ receipt }: InitialLineage) {
  const { request } = receipt;

  return (
    request.attempt === receipt.prior_journal.attempt &&
    request.attempt === receipt.successor_journal.attempt &&
    samePacket(receipt.prior_work_version, request.expectedWork) &&
    samePacket(receipt.prior_ledger_version, request.expectedLedger) &&
    samePacket(receipt.prior_journal_version, request.expectedJournal)
  );
}

function unissuedInitialItem(journal: MastraSessionLedgerState) {
  const item = journal.items[0];

  if (journal.step_id !== 'wave-0' || journal.completed.length !== 0 || journal.items.length !== 1 || !item)
    return null;

  return item.issue_id === null && item.observation === null && item.host_reservation === undefined ? item : null;
}

function matchesInitialJournals({ receipt }: InitialLineage) {
  const { request } = receipt;
  const prior = unissuedInitialItem(receipt.prior_journal);
  const successor = unissuedInitialItem(receipt.successor_journal);

  return (
    prior !== null &&
    successor !== null &&
    prior.research_activation === undefined &&
    prior.research_normalization === undefined &&
    prior.request.action_id === request.priorEngineSnapshot.requests[0]!.action_id &&
    samePacket(successor.request, request.currentInitialRequest)
  );
}

function matchesInitialExecution({ work, receipt }: InitialLineage) {
  const { prior_work: original, successor_work: successor } = receipt;

  return (
    original.workspace_id === work.workspace_id &&
    successor.workspace_id === work.workspace_id &&
    original.execution.run_id !== null &&
    original.execution.run_id === successor.execution.run_id &&
    original.execution.run_id === work.execution.run_id &&
    original.execution.input_digest === successor.execution.input_digest &&
    original.execution.input_digest === work.execution.input_digest
  );
}

function matchesInitialLease({ work, receipt }: InitialLineage) {
  const { request, prior_work: original, successor_work: successor } = receipt;

  return (
    request.nativeSessionHandle === original.lease?.thread_id &&
    request.nativeSessionHandle === successor.lease?.thread_id &&
    request.nativeSessionHandle === work.lease?.thread_id &&
    samePacket(initialContinuationBindingCore(original.binding), initialContinuationBindingCore(successor.binding))
  );
}

function matchesInitialRuntime({ work, receipt, frontierCodeRebind, completedSourceReportRecovery }: InitialLineage) {
  const { request, prior_work: original, successor_work: successor } = receipt;
  const recoveryRequest = completedSourceReportRecovery?.record.request;

  const currentRuntimeCodeDigest =
    recoveryRequest?.currentRuntimeCodeDigest ??
    frontierCodeRebind?.current_runtime_code_digest ??
    request.currentRuntimeCodeDigest;

  const initialDigest = request.currentRuntimeCodeDigest;

  if (
    request.priorRuntimeCodeDigest !== original.binding.runtime_code_digest ||
    !matchesRuntimeDigest(successor, initialDigest) ||
    !matchesRuntimeDigest(work, currentRuntimeCodeDigest)
  )
    return false;

  if (frontierCodeRebind) return matchesRuntimeDigest(frontierCodeRebind.record.prior_work, initialDigest);

  if (recoveryRequest) return initialDigest === recoveryRequest.oldRuntimeCodeDigest;

  return matchesRuntimeDigest(work, initialDigest);
}

function matchesInitialSource({ work, receipt }: InitialLineage) {
  const { request, prior_work: original, successor_work: successor } = receipt;

  return (
    original.lifecycle.source_revision === original.binding.work_source_revision &&
    request.currentSourceScope.digest === successor.binding.work_source_revision &&
    request.currentSourceScope.digest === successor.lifecycle.source_revision &&
    request.currentSourceScope.digest === work.binding.work_source_revision &&
    request.currentSourceScope.digest === work.lifecycle.source_revision &&
    request.currentSourceScope.digest !== original.binding.work_source_revision &&
    original.lifecycle.config_binding.config_digest === work.lifecycle.config_binding.config_digest &&
    original.lifecycle.config_binding.schema_digest === work.lifecycle.config_binding.schema_digest
  );
}

function matchesInitialRequest({ work, receipt }: InitialLineage) {
  const { request } = receipt;

  return (
    request.currentInitialRequest.workflow_id === work.binding.workflow_id &&
    request.currentInitialRequest.run_id === work.execution.run_id &&
    request.currentInitialRequest.config_digest === work.binding.config_digest &&
    request.currentInitialRequest.scope_digest === work.binding.work_source_revision &&
    request.currentInitialRequest.wave_index === 0
  );
}

function matchesInitialContracts({ work, receipt }: InitialLineage) {
  const { prior_work: original, successor_work: successor } = receipt;

  return (
    samePacket(original.contracts, successor.contracts) &&
    samePacket(original.contracts, work.contracts) &&
    samePacket(original.lifecycle.scope, successor.lifecycle.scope) &&
    samePacket(original.lifecycle.scope, work.lifecycle.scope) &&
    samePacket(original.binding.scope_contract_digest, work.binding.scope_contract_digest) &&
    samePacket(original.binding.acceptance_manifest_digest, work.binding.acceptance_manifest_digest) &&
    samePacket(original.binding.ac_ids, work.binding.ac_ids) &&
    samePacket(original.binding.implementation_paths, work.binding.implementation_paths)
  );
}

function matchesInitialPermission({ work, receipt }: InitialLineage) {
  const { request, prior_work: original, successor_work: successor } = receipt;
  const permission = request.sourceAuthorizationReference;
  const originalPermission = sourceAuthorizationReferences(original);
  const successorPermission = sourceAuthorizationReferences(successor);
  const currentPermission = sourceAuthorizationReferences(work);

  return (
    originalPermission.length === 1 &&
    successorPermission.length === 1 &&
    currentPermission.length === 1 &&
    samePacket(originalPermission[0], permission) &&
    samePacket(successorPermission[0], permission) &&
    samePacket(currentPermission[0], permission) &&
    permission.scope_id === original.binding.scope_id &&
    permission.source_revision === original.binding.work_source_revision &&
    permission.sha256 === request.sourceAuthorizationSha256
  );
}

function matchesInitialIntake({ work, receipt }: InitialLineage) {
  const { prior_work: original, successor_work: successor } = receipt;
  const originalIntake = intakeReference(original);
  const successorIntake = intakeReference(successor);
  const currentIntake = intakeReference(work);

  return (
    originalIntake !== null &&
    successorIntake !== null &&
    currentIntake !== null &&
    samePacket(originalIntake, successorIntake) &&
    samePacket(originalIntake, currentIntake)
  );
}

function matchesInitialRecovery({ work, receipt, frontierCodeRebind, completedSourceReportRecovery }: InitialLineage) {
  if (!completedSourceReportRecovery) return true;
  const { request } = receipt;
  const recoveryRequest = completedSourceReportRecovery.record.request;

  return (
    completedSourceReportRecovery.identity.work_id === request.identity.work_id &&
    completedSourceReportRecovery.attempt === request.attempt &&
    recoveryRequest.initialContinuationId === receipt.continuation_id &&
    recoveryRequest.initialContinuationRequestDigest === receipt.request_digest &&
    recoveryRequest.oldRuntimeCodeDigest ===
      (frontierCodeRebind?.current_runtime_code_digest ?? request.currentRuntimeCodeDigest) &&
    recoveryRequest.currentRuntimeCodeDigest === work.binding.runtime_code_digest
  );
}

function matchesInitialOwner(
  lineage: InitialLineage,
  currentWork: WorkState,
  bindingCheckpoint?: InitialSourceBindingCheckpoint,
) {
  return (
    matchesInitialIdentity(lineage) &&
    matchesInitialVersions(lineage) &&
    matchesInitialJournals(lineage) &&
    matchesInitialExecution(lineage) &&
    matchesInitialLease(lineage) &&
    initialSourceCurrentBindingMatches(currentWork, lineage.work, lineage.receipt, bindingCheckpoint)
  );
}

function preservesInitialAuthority(lineage: InitialLineage) {
  return (
    matchesInitialRuntime(lineage) &&
    matchesInitialSource(lineage) &&
    matchesInitialRequest(lineage) &&
    matchesInitialContracts(lineage) &&
    matchesInitialPermission(lineage) &&
    matchesInitialIntake(lineage) &&
    matchesInitialRecovery(lineage)
  );
}

type InitialRequest = InitialSourceContinuationReceipt['request'];

type JournalItem = MastraSessionLedgerState['items'][number];

function completedSourcePaths(
  work: WorkState,
  item: JournalItem,
  request: InitialRequest,
  changedPaths: readonly string[],
  currentScopePaths: ReadonlySet<string>,
) {
  const canonicalPaths = [...new Set(changedPaths)].sort();
  requirePacket(
    completedSourceJournalObservationMatches(work, item) &&
      item.observation?.action_id === item.request.action_id &&
      item.request.run_id === work.execution.run_id &&
      item.request.scope_digest === request.currentSourceScope.digest &&
      item.request.config_digest === work.binding.config_digest &&
      canonicalPaths.length === changedPaths.length &&
      samePacket(changedPaths, canonicalPaths) &&
      canonicalPaths.every((path) => currentScopePaths.has(path)),
    'evolved Journal contains a Source result without its completed Host attempt proof',
  );

  return canonicalPaths;
}

function requireReportedChanges(
  work: WorkState,
  request: InitialRequest,
  scope: NonNullable<MastraSessionLedgerState['source_scope']>,
  currentItems: readonly JournalItem[],
) {
  const sourceChanges = compareScopedSourceSnapshots(request.currentSourceScope, scope);
  const currentScopePaths = new Set(request.currentSourceScope.entries.map((entry) => entry.path));
  const netChangedPaths = new Set(sourceChanges.map((change) => change.path));
  const reportedPaths = new Set<string>();

  for (const item of currentItems) {
    const reservation = item.host_reservation,
      observation = item.observation;

    if (
      reservation?.approvalAction !== 'source.write' ||
      observation?.status !== 'reported_complete' ||
      !Array.isArray(observation.changed_paths) ||
      !observation.changed_paths.some((path) => netChangedPaths.has(path))
    )
      continue;
    const changedPaths = observation.changed_paths;
    const canonicalPaths = completedSourcePaths(work, item, request, changedPaths, currentScopePaths);

    for (const changedPath of canonicalPaths) reportedPaths.add(changedPath);
  }

  requirePacket(
    sourceChanges.every((change) => reportedPaths.has(change.path)),
    'current Journal Source evolution is not covered by completed Host Source reports',
  );
}

function requireInitialJournal(work: WorkState, request: InitialRequest, journal: MastraSessionLedgerState) {
  requirePacket(
    journal.workspace_id === work.workspace_id &&
      journal.work_id === work.binding.lifecycle_work_id &&
      journal.attempt === request.attempt &&
      journal.run_id === work.execution.run_id &&
      journal.source_scope !== undefined &&
      journal.source_scope !== null,
    'current Journal no longer binds the retained run or Source snapshot',
  );
  const currentItems = [...journal.completed.flatMap((wave) => wave.items), ...journal.items];
  const reprojected = currentItems.filter((item) => item.request.action_id === request.currentInitialRequest.action_id);

  requirePacket(
    reprojected.length === 1 &&
      samePacket(reprojected[0]!.request, request.currentInitialRequest) &&
      (reprojected[0]!.issue_id !== null || reprojected[0]!.observation === null),
    'current Journal does not retain the exact reprojected initial request',
  );
  requireReportedChanges(work, request, journal.source_scope, currentItems);
}
/** Validate the receipt lineage while retaining the original contract, intake and permission bytes. */

export function validateInitialSourceContinuationLineage(
  work: WorkState,
  value: unknown,
  journalValue?: unknown,
  frontierCodeRebindValue?: unknown,
  completedSourceReportRecoveryValue?: unknown,
  runtimeCodeContinuations?: readonly QualifiedRuntimeCodeContinuationReceipt[],
  bindingCheckpoint?: InitialSourceBindingCheckpoint,
): InitialSourceContinuationReceipt {
  const currentWork = work;
  const receipt = validateInitialSourceContinuationReceipt(value);

  const completedSourceReportRecovery =
    completedSourceReportRecoveryValue === undefined || completedSourceReportRecoveryValue === null
      ? null
      : validateCompletedSourceReportRecoveryReceipt(completedSourceReportRecoveryValue);

  const frontierCodeRebind =
    frontierCodeRebindValue === undefined || frontierCodeRebindValue === null
      ? null
      : validateInitialSourceFrontierCodeRebindReceipt(frontierCodeRebindValue);

  work = projectQualifiedRuntimeCodeAncestor(
    currentWork,
    runtimeCodeContinuations,
    completedSourceReportRecovery?.record.work_version.revision ??
      frontierCodeRebind?.record.work_version.revision ??
      receipt.work_version.revision,
  );
  validateInitialSourceFrontierCodeRebindJoin(
    completedSourceReportRecovery?.record.prior_work ?? work,
    receipt,
    frontierCodeRebind,
  );
  const lineage = { work, receipt, frontierCodeRebind, completedSourceReportRecovery };
  requirePacket(
    matchesInitialOwner(lineage, currentWork, bindingCheckpoint) && preservesInitialAuthority(lineage),
    'initial continuation does not preserve the original Work, contracts, intake, permission or endpoint',
  );

  if (journalValue !== undefined) {
    requirePacket(isPacketRecord(journalValue), 'current initial continuation Journal is invalid');
    requirePacket(
      isMastraSessionLedgerState(journalValue),
      'current Journal no longer binds the retained run or Source snapshot',
    );
    requireInitialJournal(work, receipt.request, journalValue);
  }

  return receipt;
}

/** Return the original permission revision only when the Host receipt proves its lineage. */
export function acceptedSourceAuthorizationRevision(
  work: WorkState,
  journalValue: unknown,
  reference: InitialSourceContinuationReceipt['request']['sourceAuthorizationReference'],
  continuation?: AcceptedSourceContinuation | null,
): string {
  const current = sourceAuthorizationReferences(work);
  requirePacket(
    current.length === 1 && samePacket(current[0], reference),
    'current scoped Source authorization reference is missing or ambiguous',
  );
  const initial = initialSourceContinuationParts(continuation);

  const sourceRevision = initial
    ? validateInitialSourceContinuationLineage(
        work,
        initial.receipt,
        journalValue,
        initial.frontierCodeRebind,
        initial.completedSourceReportRecovery,
        initial.runtimeCodeContinuations,
        initial.bindingCheckpoint,
      ).prior_work.binding.work_source_revision
    : continuation && 'original' in continuation
      ? acceptedContractSourceRevision(work, { state: requireMastraSessionLedgerState(journalValue) }, continuation)
      : work.binding.work_source_revision;

  requirePacket(
    reference.scope_id === work.binding.scope_id &&
      reference.source_revision === sourceRevision &&
      SHA256_HEX.test(reference.sha256),
    'Source authorization reference is outside its accepted source lineage',
  );

  return sourceRevision;
}

function matchesConfiguredRun(
  work: WorkState,
  ledger: Pick<MastraSessionLedgerSnapshot, 'state'>,
  original: ConfiguredFrontierReceipt,
) {
  return (
    original.attempt === ledger.state.attempt &&
    original.request.identity.work_id === work.binding.lifecycle_work_id &&
    original.prior_work.workspace_id === work.workspace_id &&
    ledger.state.workspace_id === work.workspace_id &&
    ledger.state.work_id === work.binding.lifecycle_work_id &&
    ledger.state.run_id === work.execution.run_id &&
    original.prior_work.execution.run_id === work.execution.run_id
  );
}

/** Resolve immutable accepted contracts against a trusted current Host/journal and continuation view. */
export function acceptedContractSourceRevision(
  work: WorkState,
  ledger: Pick<MastraSessionLedgerSnapshot, 'state'>,
  view?: AcceptedSourceContinuation | null,
): string {
  if (!view) return work.binding.work_source_revision;
  const initial = initialSourceContinuationParts(view);

  if (initial) {
    const receipt = validateInitialSourceContinuationLineage(
      work,
      initial.receipt,
      ledger.state,
      initial.frontierCodeRebind,
      initial.completedSourceReportRecovery,
      initial.runtimeCodeContinuations,
      initial.bindingCheckpoint,
    );

    return receipt.prior_work.binding.work_source_revision;
  }

  requirePacket('original' in view, 'configured continuation view is missing');
  const { original } = view;
  validateConfiguredFrontierReceiptStructure({ receipt: original });

  work = projectConfiguredRuntimeCodeAncestor(work, view.runtimeCodeContinuations, original);
  requirePacket(
    matchesConfiguredRun(work, ledger, original) &&
      canonicalJsonDigest(original.successor_binding) === canonicalJsonDigest(work.binding) &&
      canonicalJsonDigest(original.prior_work.contracts) === canonicalJsonDigest(work.contracts) &&
      canonicalJsonDigest(ledger.state.completed.slice(0, original.prior_journal.completed.length)) ===
        canonicalJsonDigest(original.prior_journal.completed),
    'continued packet original admission or completed prefix differs',
  );

  return original.prior_work.binding.work_source_revision;
}

function completedItemDigests(journal: MastraSessionLedgerState) {
  const digests = new Set<string>();

  for (const wave of journal.completed) {
    for (const item of wave.items) digests.add(canonicalJsonDigest(item));
  }

  return digests;
}

function uniqueSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

/** Cited confirmed findings retain their evidence identity without inventing a diagnostic class. */
export function citedResearchConstraints(
  result: Pick<ResearchResult, 'result_id' | 'source_refs' | 'findings'>,
): readonly string[] {
  const sources = new Set(result.source_refs.map((source) => source.source_id));

  return result.findings
    .filter((finding) => finding.status === 'confirmed')
    .map((finding) => {
      requirePacket(
        finding.source_ids.length > 0 && finding.source_ids.every((id) => sources.has(id)),
        'confirmed research finding has no matching cited source',
      );

      return `Research ${result.result_id}/${finding.finding_id} [${finding.source_ids.join(', ')}]: ${finding.statement}`;
    });
}

/** Project only decision-relevant, validated synthesis into the bounded developer packet. */
export function citedSynthesisConstraints(synthesis: ResearchSynthesis): readonly string[] {
  const findings = synthesis.findings
    .filter((finding) => finding.status === 'confirmed')
    .map((finding) => {
      requirePacket(finding.source_refs.length > 0, 'confirmed synthesis finding has no matching cited source');

      return `Synthesis ${synthesis.bundle_id}/${finding.finding_id} [${finding.source_refs.join(', ')}]: ${finding.statement}`;
    });

  const uncertainty = synthesis.uncertainties
    .filter((entry) => entry.material)
    .map((entry) => `Synthesis uncertainty ${entry.uncertainty_id}: ${entry.statement}`);

  const conflicts = synthesis.conflicts
    .filter((entry) => entry.status === 'open' || entry.status === 'accepted_unknown')
    .map((entry) => `Synthesis conflict ${entry.conflict_id} (${entry.status}): ${entry.statement}`);

  const options = synthesis.options.map(
    (entry) => `Synthesis option ${entry.option_id}: ${entry.label} — ${entry.description}`,
  );

  const recommendation = synthesis.recommendation
    ? [`Synthesis recommendation ${synthesis.recommendation.option_id}: ${synthesis.recommendation.rationale}`]
    : [];

  const gaps = synthesis.completeness.material_gaps.map((entry) => `Synthesis completeness gap: ${entry}`);
  const projection = [...new Set([...findings, ...uncertainty, ...conflicts, ...options, ...recommendation, ...gaps])];
  requirePacket(
    projection.length <= 32 &&
      projection.every((entry) => Buffer.byteLength(entry, 'utf8') <= 1024) &&
      projection.reduce((total, entry) => total + Buffer.byteLength(entry, 'utf8'), 0) <= 8192,
    'synthesis consumer projection exceeds its bounded packet budget',
  );

  return projection;
}

function requireCorrectiveBudget(diagnostics: readonly { message: string }[], failedApproaches: readonly string[]) {
  requirePacket(
    diagnostics.length <= 32 &&
      diagnostics.reduce((total, entry) => total + Buffer.byteLength(entry.message, 'utf8'), 0) <= 8192 &&
      failedApproaches.length <= 32 &&
      failedApproaches.every((entry) => Buffer.byteLength(entry, 'utf8') <= 4096),
    'corrective evidence exceeds packet budget',
  );
}

/** Project only current corrective validator/tester observations into the next packet. */
export function correctivePacketEvidence(
  journal: Parameters<typeof selectCorrectiveEvidence>[0],
  workflow: AgentRuntimeConfig['workflows'][string],
  writerCapture?: Parameters<typeof selectCorrectiveEvidence>[2],
) {
  const { failed } = selectCorrectiveEvidence(journal, workflow, writerCapture);

  const stageById = new Map(workflow.stages.map((stage) => [stage.id, stage]));

  if (writerCapture)
    requirePacket(
      failed.some(
        (item) =>
          item.request.action_id === writerCapture.actionId && stageById.get(item.request.stage_id)?.kind === 'develop',
      ),
      'writer capture binding has no failed writer action',
    );
  const snapshot = { state: journal };
  const diagnostics: { error_class: string; log_ref: string; message: string }[] = [];
  const failedApproaches: string[] = [];
  const securityConstraints: string[] = [];

  for (const item of failed) {
    const observation = item.observation!;
    const stage = stageById.get(item.request.stage_id);
    const kind = stage?.kind;
    const logRef = observedReceiptEvidenceReference(snapshot, item.request.action_id, observation.output_digest);

    if (kind === 'develop') {
      diagnostics.push({
        error_class: 'writer_failure',
        log_ref: logRef,
        message: 'Prior writer reported failure; inspect its bound observation evidence.',
      });
      failedApproaches.push(`Failed writer observation ${item.request.action_id}/${observation.output_digest}`);
    } else if (kind === 'validate' && stage?.produces.includes('ValidationReceipt/v1')) {
      const verdict = parseObservedValidatorVerdict(observation);

      for (const finding of verdict.findings) {
        requirePacket(Buffer.byteLength(finding, 'utf8') <= 1024, 'corrective validator finding exceeds packet budget');
        diagnostics.push({ error_class: 'validator_failure', log_ref: logRef, message: finding });

        if (item.request.role === 'security-data-validator')
          securityConstraints.push(`Prior validator security finding: ${finding}`);
      }

      failedApproaches.push(
        `Failed validator observation ${item.request.action_id}/${observation.output_digest}: ${verdict.findings.join('; ')}`,
      );
    } else if (kind === 'test') {
      parseObservedTesterVerdict(observation);
      diagnostics.push({
        error_class: 'tester_failure',
        log_ref: logRef,
        message: 'Prior tester reported failure; inspect its bound observation evidence.',
      });
      failedApproaches.push(`Failed tester observation ${item.request.action_id}/${observation.output_digest}`);
    }
  }

  requireCorrectiveBudget(diagnostics, failedApproaches);

  return { diagnostics, failed_approaches: failedApproaches, security_constraints: securityConstraints };
}

function readAdmittedPacketContracts(
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  work: WorkState,
  expected: Pick<AdmittedDevelopmentPacketInput, 'scopeBytes' | 'acceptanceBytes'>,
) {
  const maxContractBytes = 64 * 1024;

  const bounded = (bytes: Buffer | undefined) =>
    bytes === undefined || (Buffer.isBuffer(bytes) && bytes.length <= maxContractBytes);

  requirePacket(
    bounded(expected.scopeBytes) && bounded(expected.acceptanceBytes),
    'scope and acceptance bytes must be bounded',
  );
  const scopeBytes = access.readBytes(work.contracts.scope.path, 'packet current scope');
  requirePacket(
    expected.scopeBytes === undefined || expected.scopeBytes.equals(scopeBytes),
    'scope or acceptance bytes differ from admission',
  );
  const acceptanceBytes = access.readBytes(work.contracts.acceptance.path, 'packet current acceptance');
  requirePacket(
    scopeBytes.length <= maxContractBytes && acceptanceBytes.length <= maxContractBytes,
    'scope and acceptance bytes must be bounded',
  );
  requirePacket(
    (expected.acceptanceBytes === undefined || expected.acceptanceBytes.equals(acceptanceBytes)) &&
      sha256(scopeBytes) === work.binding.scope_contract_digest &&
      sha256(acceptanceBytes) === work.binding.acceptance_manifest_digest,
    'scope or acceptance bytes differ from admission',
  );

  return { scopeBytes, acceptanceBytes };
}

function packetLeaseExpiry(work: WorkState, ledger: NonNullable<HostStateSnapshot['ledger']>) {
  const matchesLease = (entry: Pick<NonNullable<WorkState['lease']>, 'ticket_id' | 'thread_id' | 'generation'>) =>
    entry.ticket_id === work.lease!.ticket_id &&
    entry.thread_id === work.lease!.thread_id &&
    entry.generation === work.lease!.generation;

  const claim = ledger.claims.find(matchesLease);
  const ticket = ledger.tickets.find(matchesLease);
  requirePacket(
    claim?.status === 'active' &&
      ticket?.status === 'active' &&
      isStringValue(ticket.expires_at) &&
      Date.parse(claim.lease_expires_at) > Date.now() &&
      Date.parse(ticket.expires_at) > Date.now(),
    'current active ticket and claim are required',
  );

  return new Date(Math.min(Date.parse(claim.lease_expires_at), Date.parse(ticket.expires_at))).toISOString();
}

function packetAdmission(input: AdmittedDevelopmentPacketInput) {
  const { repositoryRoot: root, config, host, ledger, workItem, selection, configuredContext } = input;
  assertLoadedRuntimeConfig(config, root);
  const work = host.work;
  requirePacket(
    work?.schema === 'WorkState/v1' && host.ledger !== null && work.lease !== null,
    'current admitted work and lease are required',
  );
  const binding = work.binding;
  const workflowId = selectWorkflow(config, selection).workflow_id;

  const matchesSelection = () =>
    workItem.project_id === selection.project &&
    workItem.intent === selection.intent &&
    workItem.canonical_kind === selection.kind &&
    canonicalJsonDigest(workItem.risk_flags) === canonicalJsonDigest(selection.risk_flags) &&
    canonicalJsonDigest(workItem.labels) === canonicalJsonDigest(selection.labels) &&
    binding.config_digest === runtimeConfigDigest(config);

  requirePacket(
    binding.lifecycle_work_id === workItem.id &&
      binding.provider_work_item_id === workItem.id &&
      binding.work_item_digest === canonicalJsonDigest(workItem) &&
      binding.team_id === selection.team &&
      binding.workflow_id === workflowId &&
      binding.project_ids.includes(selection.project) &&
      matchesSelection(),
    'work item, workflow or configuration differs from admission',
  );

  const leaseExpiresAt = packetLeaseExpiry(work, host.ledger);

  return {
    root,
    config,
    host,
    ledger,
    workItem,
    selection,
    configuredContext,
    work,
    binding,
    workflowId,
    leaseExpiresAt,
  };
}

type PacketAdmission = ReturnType<typeof packetAdmission>;

function packetContinuation(input: AdmittedDevelopmentPacketInput, admission: PacketAdmission) {
  const { work, binding, ledger } = admission;

  const identity: WorkIdentity = {
    repository_id: binding.repository_id,
    project_ids: binding.project_ids,
    integrations_digest: binding.integrations_digest,
    work_id: binding.lifecycle_work_id,
  };

  const continuation = input.sourceStore?.readDeliveredWorkContinuationReceipt?.(identity, ledger.state.attempt);

  const original = isConfiguredFrontierReceipt(continuation) ? continuation : null;

  const initial = readInitialSourceContinuationLineageView(input.sourceStore ?? {}, identity, ledger.state.attempt);

  if (initial?.completedSourceReportRecovery) {
    validateCompletedSourceReportRecoveryCurrentWorkJoin(
      input.host,
      ledger,
      initial.receipt,
      initial.frontierCodeRebind,
      initial.completedSourceReportRecovery,
    );
  }

  // A historical corrective successor is exclusive with both continuation routes.
  const successorReceipt =
    input.sourceStore?.readHistoricalCorrectiveSuccessor?.(identity, ledger.state.attempt) ?? null;

  requirePacket(
    !(original && initial) && !(successorReceipt && (original || initial)),
    'multiple Host Source continuation records are ambiguous',
  );

  const configuredView = () =>
    original
      ? {
          original,
          runtimeCodeContinuations:
            input.sourceStore?.readQualifiedRuntimeCodeContinuations?.(identity, ledger.state.attempt) ??
            input.host.runtimeCodeContinuations ??
            [],
        }
      : null;

  const acceptedContinuation = initial ?? configuredView();
  const acceptedSourceRevision = acceptedContractSourceRevision(work, ledger, acceptedContinuation);

  return { identity, original, successorReceipt, acceptedSourceRevision };
}

function packetContracts(input: AdmittedDevelopmentPacketInput, admission: PacketAdmission) {
  const { root, work, binding, workItem } = admission;
  const access = requireSafeRepositoryAccess(root);
  const { scopeBytes, acceptanceBytes } = readAdmittedPacketContracts(access, work, input);
  const scopeValue: unknown = JSON.parse(scopeBytes.toString('utf8'));
  const acceptanceValue: unknown = JSON.parse(acceptanceBytes.toString('utf8'));

  const continuation = packetContinuation(input, admission);
  const { acceptedSourceRevision } = continuation;

  const matchesScope = (scopeValue: Scope, acceptanceValue: Acceptance) =>
    canonicalJsonDigest(scopeValue.ac_ids) === canonicalJsonDigest(binding.ac_ids) &&
    canonicalJsonDigest(acceptanceValue.ac_ids) === canonicalJsonDigest(scopeValue.ac_ids) &&
    canonicalJsonDigest(scopeValue.implementation_paths) === canonicalJsonDigest(binding.implementation_paths) &&
    scopeValue.source_revision === acceptedSourceRevision &&
    acceptanceValue.source_revision === acceptedSourceRevision;

  requirePacket(
    validScope(scopeValue) &&
      validAcceptance(acceptanceValue) &&
      scopeValue.work_id === workItem.id &&
      scopeValue.scope_id === binding.scope_id &&
      scopeValue.attribution.thread_id === work.lease!.thread_id &&
      acceptanceValue.scope === scopeValue.scope_id &&
      matchesScope(scopeValue, acceptanceValue),
    'scope, acceptance or thread binding differs from admitted work',
  );

  const scope = scopeValue;
  const acceptance: Acceptance = acceptanceValue;

  return { scope, acceptance, access, scopeBytes, acceptanceBytes, continuation };
}

type PacketContracts = ReturnType<typeof packetContracts>;

function packetSource(input: AdmittedDevelopmentPacketInput, admission: PacketAdmission, contracts: PacketContracts) {
  const { root, host, work, workItem, ledger } = admission;
  const { scope, access } = contracts;

  const source = input.sourceStore
    ? snapshotAdmittedTaskSources({
        store: input.sourceStore,
        host,
        canonicalHostRoot: root,
        paths: scope.allowed_paths,
        attempt: ledger.state.attempt,
      })
    : snapshotDeclaredSources(access, scope.allowed_paths);

  requirePacket(
    ledger.state.schema === 'MastraSessionLedger/v1' &&
      ledger.version.digest === canonicalJsonDigest(ledger.state) &&
      ledger.state.workspace_id === work.workspace_id &&
      ledger.state.work_id === workItem.id &&
      ledger.state.attempt >= 1,
    'persisted Mastra ledger differs from admitted work',
  );
  requirePacket(
    ledger.state.source_scope?.digest === source.digest &&
      canonicalJsonDigest(ledger.state.source_scope.entries) === canonicalJsonDigest(source.entries),
    'current scoped source differs from final observed snapshot',
  );

  return source;
}

function packetPlanning(input: AdmittedDevelopmentPacketInput, admission: PacketAdmission, contracts: PacketContracts) {
  const { config, workflowId, ledger, root, work, binding } = admission;

  const {
    scopeBytes,
    continuation: { successorReceipt, identity, original },
  } = contracts;

  const prerequisiteStages = new Set(
    config.workflows[workflowId]!.stages.filter(
      (stage) => stage.kind === 'research' || stage.kind === 'synthesize',
    ).map((stage) => stage.id),
  );

  const correctiveJournals = ledger.state.corrective_execution
    ? readCorrectivePacketJournals(
        root,
        work,
        ledger,
        config.workflows[workflowId],
        scopeBytes,
        successorReceipt
          ? {
              priorBinding: successorReceipt.prior_work.binding,
              successorBinding: successorReceipt.successor_binding,
            }
          : undefined,
        input.sourceStore?.readStoppedSourceCaptureReceipt
          ? (captureIdentity, attempt, actionId) =>
              input.sourceStore!.readStoppedSourceCaptureReceipt!(captureIdentity, attempt, actionId)
          : undefined,
      )
    : null;

  const planning = correctiveJournals?.planning ?? ledger.state;

  if (!correctiveJournals) validateWorkSessionBinding(work, planning, root);

  // Only the verified journal prefix may justify a prior binding for a fresh successor.
  const successorJoin = historicalCorrectiveFreshSuccessorJoin({
    receipt: successorReceipt,
    identity,
    attempt: ledger.state.attempt,
    work,
  });

  const successorPrefixDigests = correctiveJournals ? completedItemDigests(correctiveJournals.planning) : null;
  let originalDigests: Set<string> | undefined;

  type PlanningItem = (typeof ledger.state.items)[number];

  const matchesBinding = (item: PlanningItem, candidate: WorkState['binding']) =>
    item.request.scope_digest === candidate.work_source_revision &&
    item.request.config_digest === candidate.config_digest;

  const matchesSuccessorPrefix = (item: PlanningItem) =>
    successorJoin !== null &&
    successorPrefixDigests !== null &&
    successorPrefixDigests.has(canonicalJsonDigest(item)) &&
    matchesBinding(item, successorJoin.prior_work.binding);

  const currentOrOriginal = (item: PlanningItem): boolean =>
    matchesBinding(item, binding) ||
    (original !== null &&
      matchesBinding(item, original.prior_work.binding) &&
      (originalDigests ??= completedItemDigests(original.prior_journal)).has(canonicalJsonDigest(item))) ||
    matchesSuccessorPrefix(item);

  const observed = planning.completed
    .flatMap((wave) => wave.items)
    .filter((item) => prerequisiteStages.has(item.request.stage_id));

  requirePacket(
    observed.every(
      (item) =>
        item.issue_id !== null &&
        item.observation?.issue_id === item.issue_id &&
        item.observation.action_id === item.request.action_id &&
        item.observation.status === 'reported_complete' &&
        item.request.workflow_id === workflowId &&
        currentOrOriginal(item),
    ),
    'prior research or synthesis has an unobserved, failed or mismatched action',
  );

  return { correctiveJournals, planning, observed, currentOrOriginal };
}

type PacketPlanning = ReturnType<typeof packetPlanning>;

type ObservedPrerequisite = PacketPlanning['observed'][number];

function taskSynthesisEvidence(
  workflowId: string,
  items: ObservedPrerequisite[],
  currentOrOriginal: PacketPlanning['currentOrOriginal'],
) {
  const taskSynthesisConstraints: string[] = [];
  const coveredStages = new Set<string>();

  for (const item of items) {
    const summary = item.observation!.summary;
    requirePacket(
      item.request.workflow_id === workflowId &&
        currentOrOriginal(item) &&
        item.issue_id !== null &&
        item.observation!.issue_id === item.issue_id &&
        item.observation!.action_id === item.request.action_id &&
        item.observation!.status === 'reported_complete' &&
        item.observation!.output_digest === canonicalJsonDigest(summary) &&
        Buffer.byteLength(summary, 'utf8') > 0 &&
        Buffer.byteLength(summary, 'utf8') <= 3000,
      'task synthesis summary is missing, stale, mismatched or over budget',
    );
    coveredStages.add(item.request.stage_id);
    const packetSummary = summary.replace(/[\r\n\t]/g, ' ');
    taskSynthesisConstraints.push(
      `Observed task synthesis ${item.request.action_id}/${item.observation!.output_digest}: ${packetSummary}`,
    );
  }

  return { taskSynthesisConstraints, coveredStages };
}

function packetNormalization(item: ObservedPrerequisite, kind: 'research' | 'synthesis') {
  const plan = item.research_normalization;
  requirePacket(
    plan &&
      (kind === 'research' || plan.schema === 'ObservedSynthesisRecordPlan/v1') &&
      item.research_activation &&
      plan.binding.action_id === item.request.action_id &&
      plan.binding.issue_id === item.issue_id &&
      plan.observation_digest === canonicalJsonDigest(item.observation) &&
      canonicalJsonDigest(plan.binding) === canonicalJsonDigest(item.research_activation.plan.binding) &&
      item.research_activation.plan.use_digest === item.research_activation.use.digest,
    kind + ' action has no completed canonical normalization reservation',
  );

  return plan;
}

function packetArtifact(
  admission: PacketAdmission,
  access: PacketContracts['access'],
  item: ObservedPrerequisite,
  kind: 'research' | 'synthesis',
) {
  const { work, config } = admission;
  const plan = packetNormalization(item, kind);
  const schema = kind === 'research' ? 'ResearchResult/v1' : 'ResearchSynthesis/v1';

  const artifact = work.artifacts.find(
    (entry) =>
      entry.sha256 === plan.record_sha256 &&
      entry.path === plan.record_path &&
      entry.stage_id === item.request.stage_id &&
      entry.schema === schema &&
      entry.path.startsWith(config.research_decision.paths.research_records + '/') &&
      entry.path.endsWith('.' + kind + '.json'),
  );

  requirePacket(artifact !== undefined, kind + ' action has no current admitted typed artifact');
  const bytes = access.readBytes(artifact.path, 'packet observed ' + kind + ' artifact');
  requirePacket(
    bytes.length <= 64 * 1024 && sha256(bytes) === artifact.sha256,
    kind === 'research' ? 'research artifact bytes differ from observed digest' : 'synthesis artifact bytes changed',
  );
  // SAFETY: Each caller validates the decoded JSON with the corresponding research or synthesis schema before use.
  const record = JSON.parse(bytes.toString('utf8')) as CanonicalJsonValue;

  return { artifact, plan, record };
}

function packetResearch(admission: PacketAdmission, contracts: PacketContracts, item: ObservedPrerequisite) {
  const { scope, access } = contracts;
  const { workItem } = admission;
  const { artifact, plan, record } = packetArtifact(admission, access, item, 'research');
  const result = validateResearchResult(record);
  requirePacket(result.digest === plan.result_digest, 'research artifact bytes differ from observed digest');
  // This pair was validated before artifact admission. Later sanctioned writes may
  // advance the live source snapshot, while the admitted research bytes stay fixed.
  requirePacket(
    artifact.artifact_id === result.result_id &&
      canonicalJsonDigest(result) === canonicalJsonDigest(record) &&
      result.work_item_id === workItem.id &&
      result.scope_id === scope.scope_id &&
      result.source_revision === item.request.scope_digest &&
      canonicalJsonDigest(result.ac_ids) === canonicalJsonDigest(scope.ac_ids),
    'research result differs from admitted work',
  );

  return { artifact, result };
}

function packetSynthesis(
  admission: PacketAdmission,
  contracts: PacketContracts,
  item: ObservedPrerequisite,
  admittedResearchResults: ResearchResult[],
) {
  const { scope, access } = contracts;
  const { workItem } = admission;
  const { artifact, plan, record } = packetArtifact(admission, access, item, 'synthesis');
  const synthesis = validateResearchSynthesis(record);
  requirePacket(
    synthesis.bundle_id === artifact.artifact_id &&
      synthesis.digest === plan.result_digest &&
      synthesis.work_item_id === workItem.id &&
      synthesis.scope_id === scope.scope_id &&
      synthesis.source_revision === item.request.scope_digest &&
      canonicalJsonDigest(synthesis.ac_ids) === canonicalJsonDigest(scope.ac_ids),
    'synthesis differs from admitted work',
  );
  requirePacket(
    admittedResearchResults.length > 0,
    'synthesis has no admitted research predecessors in the development packet',
  );
  validateSynthesisReferencesForResults(synthesis, admittedResearchResults);

  return { artifact, synthesis };
}

function packetEvidence(admission: PacketAdmission, contracts: PacketContracts, history: PacketPlanning) {
  const { workflowId, config } = admission;
  const { observed, currentOrOriginal } = history;

  const researchStageIds = new Set<string>();
  const taskSynthesisStageIds = new Set<string>();
  const synthesisStageIds = new Set<string>();

  for (const stage of config.workflows[workflowId]!.stages) {
    if (stage.produces.includes('ResearchResult/v1')) researchStageIds.add(stage.id);

    if (stage.kind === 'synthesize' && stage.produces.includes('DevelopmentTaskPacket/v1'))
      taskSynthesisStageIds.add(stage.id);

    if (stage.produces.includes('ResearchSynthesis/v1')) synthesisStageIds.add(stage.id);
  }

  const researchRefs: string[] = [];
  const researchConstraints: string[] = [];
  const admittedResearchResults: ResearchResult[] = [];

  const { taskSynthesisConstraints, coveredStages } = taskSynthesisEvidence(
    workflowId,
    observed.filter((entry) => taskSynthesisStageIds.has(entry.request.stage_id)),
    currentOrOriginal,
  );

  for (const item of observed.filter((entry) => researchStageIds.has(entry.request.stage_id))) {
    const { artifact, result } = packetResearch(admission, contracts, item);
    researchRefs.push(`artifact://research/${result.result_id}/${artifact.sha256}`);
    researchConstraints.push(...citedResearchConstraints(result));
    admittedResearchResults.push(result);
  }

  requirePacket(
    researchStageIds.size === 0 || researchRefs.length > 0,
    'research workflow needs a completed typed research artifact',
  );
  const synthesisRefs: string[] = [];
  const synthesisConstraints: string[] = [];

  for (const item of observed.filter((entry) => synthesisStageIds.has(entry.request.stage_id))) {
    const { artifact, synthesis } = packetSynthesis(admission, contracts, item, admittedResearchResults);
    synthesisRefs.push(`artifact://research/${synthesis.bundle_id}/${artifact.sha256}`);
    synthesisConstraints.push(...citedSynthesisConstraints(synthesis));
  }

  requirePacket(
    synthesisStageIds.size === 0 || synthesisRefs.length > 0,
    'synthesis workflow needs a completed typed artifact',
  );
  requirePacket(
    coveredStages.size === taskSynthesisStageIds.size,
    'task synthesis workflow needs one current observed summary per configured stage',
  );

  return { researchRefs, synthesisRefs, researchConstraints, synthesisConstraints, taskSynthesisConstraints };
}

function validatePacketContext(admission: PacketAdmission, scope: Scope, acceptance: Acceptance) {
  const { root, config, configuredContext, workItem, ledger } = admission;

  if (configuredContext !== null) {
    requirePacket(
      configuredContext.work_id === workItem.id &&
        configuredContext.attempt === ledger.state.attempt &&
        configuredContext.digest ===
          buildConfiguredContext(root, config, {
            work_id: workItem.id,
            attempt: ledger.state.attempt,
            source_ids: configuredContext.entries.filter((entry) => entry.kind !== 'skill').map((entry) => entry.id),
            skill_refs: configuredContext.entries
              .filter((entry) => entry.kind === 'skill')
              .map((entry) => entry.location),
          }).digest,
      'configured context is stale',
    );
  }

  const contracts = acceptance.contracts;
  requirePacket(
    contracts.length === scope.ac_ids.length &&
      canonicalJsonDigest(uniqueSorted(contracts.map((entry) => entry.id))) ===
        canonicalJsonDigest(uniqueSorted(scope.ac_ids)),
    'acceptance contracts do not cover admitted ACs',
  );

  return contracts;
}

/** Builds a packet only from admitted, current and observed local evidence. */
export function buildAdmittedDevelopmentPacket(
  input: AdmittedDevelopmentPacketInput,
  output: 'capture',
): AdmittedDevelopmentPacketCapture;
export function buildAdmittedDevelopmentPacket(input: AdmittedDevelopmentPacketInput): DevelopmentTaskPacket;
export function buildAdmittedDevelopmentPacket(
  input: AdmittedDevelopmentPacketInput,
  output?: 'capture',
): DevelopmentTaskPacket | AdmittedDevelopmentPacketCapture {
  const admission = packetAdmission(input);

  const { work, workItem, workflowId, config, binding, ledger, selection, configuredContext, leaseExpiresAt } =
    admission;

  const admitted = packetContracts(input, admission);
  const { scope, acceptance, scopeBytes, acceptanceBytes } = admitted;
  const source = packetSource(input, admission, admitted);
  const history = packetPlanning(input, admission, admitted);
  const { planning, correctiveJournals, observed } = history;

  const { researchRefs, synthesisRefs, researchConstraints, synthesisConstraints, taskSynthesisConstraints } =
    packetEvidence(admission, admitted, history);

  const correction = correctiveJournals
    ? correctivePacketEvidence(
        correctiveJournals.predecessor,
        config.workflows[workflowId]!,
        correctiveJournals.writerCapture ?? undefined,
      )
    : { diagnostics: [], failed_approaches: [], security_constraints: [] };

  const contracts = validatePacketContext(admission, scope, acceptance);

  const packetId =
    'packet-' +
    canonicalJsonDigest({
      work: workItem.id,
      attempt: ledger.state.attempt,
      scope: binding.scope_contract_digest,
      acceptance: binding.acceptance_manifest_digest,
      prerequisite_observations: observed.map((item) =>
        canonicalJsonDigest({
          request: item.request,
          issue_id: item.issue_id,
          observation: item.observation,
        }),
      ),
    }).slice(0, 40);

  const implementationPaths = new Set(scope.implementation_paths);

  const codeRefs = source.entries
    .filter((entry) => entry.exists && implementationPaths.has(entry.path))
    .map((entry) => entry.path);

  const documentationRefs =
    configuredContext?.entries.filter((entry) => entry.kind === 'local').map((entry) => entry.location) ?? [];

  const packetPaths = developmentPacketPaths(work, correctiveJournals?.implementationPaths);

  const packet = buildDevelopmentTaskPacket(config, {
    packet_id: packetId,
    work_item_id: workItem.id,
    team_id: selection.team,
    workflow_id: workflowId,
    work_item: {
      kind: selection.kind,
      intent: selection.intent,
      project: selection.project,
      risk_flags: [...selection.risk_flags],
      labels: [...selection.labels],
    },
    attempt: ledger.state.attempt,
    risk_flags: [...selection.risk_flags],
    objective: (workItem.description.trim() || workItem.title).replace(/[\r\n\t]/g, ' '),
    acceptance: contracts.map((entry) => `${entry.id}: ${entry.definition}`),
    ...packetPaths,
    out_of_scope: [...scope.non_goals],
    affected_symbols: [...scope.changed_symbols],
    skill_refs:
      configuredContext?.entries.filter((entry) => entry.kind === 'skill').map((entry) => entry.location) ?? [],
    documentation_refs: uniqueSorted([...documentationRefs, ...(scope.documentation_paths ?? [])]),
    code_evidence_refs: codeRefs,
    research_artifact_refs: [...researchRefs, ...synthesisRefs],
    diagnostics: [...correction.diagnostics],
    failed_approaches: [...correction.failed_approaches],
    prohibited_patterns: [],
    implementation_constraints: [
      `Modify only admitted implementation paths: ${packetPaths.in_scope.join(', ')}`,
      ...researchConstraints,
      ...synthesisConstraints,
      ...taskSynthesisConstraints,
    ],
    security_constraints: [...correction.security_constraints],
    expected_tests: [...scope.test_trace],
    delivery_conditions: contracts.map(
      (entry) => `Current evidence required for ${entry.id}: ${entry.evidence.join(', ')}`,
    ),
    source_revision: binding.work_source_revision,
    lease_expires_at: leaseExpiresAt,
  });

  return output === 'capture'
    ? { packet, planningJournal: planning, retained: correctiveJournals?.retained ?? null, scopeBytes, acceptanceBytes }
    : packet;
}
