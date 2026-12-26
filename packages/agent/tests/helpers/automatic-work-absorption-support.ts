import { lazyValidator } from '../../src/contracts/schema-registry.ts';
import { createAutomaticWorkAdmissionFixture as createFixture } from './automatic-work-admission-fixture.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import acceptanceSchema from '../../schemas/acceptance-manifest.v1.schema.json' with { type: 'json' };
import workStateSchema from '../../schemas/work-state.v1.schema.json' with { type: 'json' };
import runtimeConfigSchema from '../../schemas/agent-runtime-config.v1.schema.json' with { type: 'json' };
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { parseScopedSourceSnapshot } from '../../src/orchestration/scoped-source-snapshot.ts';
import {
  HostStateStore,
  type CoordinationLedger,
  type CoordinationTicket,
  type AssignmentAttempt,
  type WorkflowAttemptReceipt,
  type WorkIdentity,
  type StateVersion,
  type WorkArtifactReference,
  type WorkState,
  inspectHostWorkspaceDatabase,
} from '../../src/host-state.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import type { ProjectContext } from '../../src/config/project-context.ts';
import {
  admitLocalSessionWork as admitLocalSessionWorkSource,
  acquireLocalSourceWriterLease as acquireLocalSourceWriterLeaseSource,
} from '../../src/orchestration/local-work-admission.ts';
import type { SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  type MastraSessionLedgerSnapshot,
  type MastraSessionLedgerState,
  type MastraLedgerItem,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { parse as parseYaml } from 'yaml';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { validateCoordinationLedgerV1 } from '../../src/contracts/envelopes.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { validateImplementationScope } from '../../src/contracts/implementation-scope.ts';
import type { ScopedSourceSnapshot } from '../../src/orchestration/scoped-source-snapshot.ts';
import { parseMastraSessionLedgerState } from '../../src/orchestration/mastra-session-ledger-codec.ts';
import { parseWorkflowSessionReservationData } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import type {
  TrustedWorkflowAssignment,
  WorkflowAssignmentRequest,
  WorkflowApprovalAction,
  WorkflowSessionReservation,
  WorkExecutionContext,
} from '../../src/runtime-kernel.ts';
import { workflowWorkItemSchema } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

export const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const validateWorkState = lazyValidator(() => new Ajv2020({ strict: true }).compile<WorkState>(workStateSchema));

const validateAcceptanceManifest = lazyValidator(() => new Ajv2020({ strict: true }).compile(acceptanceSchema));

const validateAgentRuntimeConfig = lazyValidator(() =>
  new Ajv2020({ strict: true }).compile<AgentRuntimeConfig>(runtimeConfigSchema),
);

export function parseImplementationScopeJson(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);

  if (!isPlainRecord(value) || !validateImplementationScope(value))
    throw new Error('fixture payload is not a current ImplementationScope/v1 record');

  return value;
}

export function parseScopedSourceSnapshotJson(text: string): ScopedSourceSnapshot {
  const value: unknown = JSON.parse(text);

  return parseScopedSourceSnapshot(value);
}

export function parseAcceptanceManifestJson(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);

  if (!isPlainRecord(value) || !validateAcceptanceManifest(value))
    throw new Error('fixture payload is not a current AcceptanceManifest/v1 record');

  return value;
}

export function parseMastraSessionLedgerJson(text: string): MastraSessionLedgerState {
  const value: unknown = JSON.parse(text);

  return parseMastraSessionLedgerState(value);
}

export function parseJsonRecord(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);

  if (!isPlainRecord(value)) throw new Error('fixture JSON value is not a record');

  return value;
}

export function requireRecordField(record: Record<string, unknown>, field: string): Record<string, unknown> {
  const value = record[field];

  if (!isPlainRecord(value)) throw new Error(`fixture JSON field ${field} is not a record`);

  return value;
}

export function requireHostWork(snapshot: ReturnType<HostStateStore['readHostStateSnapshot']>): WorkState {
  if (!snapshot.work) throw new Error('Host snapshot has no persisted Work');

  return snapshot.work;
}

export function requireHostLedger(snapshot: ReturnType<HostStateStore['readHostStateSnapshot']>): CoordinationLedger {
  if (!snapshot.ledger) throw new Error('Host snapshot has no persisted coordination Ledger');

  return snapshot.ledger;
}

export function requireJournalVersion(journal: ReturnType<HostStateStore['readWorkSessionJournal']>): StateVersion {
  if (!journal) throw new Error('work session Journal is missing');

  return journal.version;
}

export function requireSessionJournal(snapshot: MastraSessionLedgerSnapshot | null): MastraSessionLedgerSnapshot {
  if (!snapshot) throw new Error('persisted Mastra session Journal is missing');

  return snapshot;
}

export function requireIssueId(item: MastraSessionLedgerState['items'][number] | undefined): string {
  if (!item?.issue_id) throw new Error('issued Mastra session item has no issue id');

  return item.issue_id;
}

export function requireWorkLease(work: WorkState): NonNullable<WorkState['lease']> {
  if (!work.lease) throw new Error(`Work ${work.binding.lifecycle_work_id} has no active lease`);

  return work.lease;
}

export function requireWorkRunId(work: WorkState): string {
  const runId = work.execution.run_id;

  if (!runId) throw new Error(`Work ${work.binding.lifecycle_work_id} has no execution run id`);

  return runId;
}

export function requireRequestTransition(work: WorkState): NonNullable<WorkState['request_transition']> {
  if (!work.request_transition) throw new Error(`Work ${work.binding.lifecycle_work_id} has no request transition`);

  return work.request_transition;
}

export function requireTicket(ledger: CoordinationLedger, ticketId: string): CoordinationTicket {
  const ticket = ledger.tickets.find((entry) => entry.ticket_id === ticketId);

  if (!ticket) throw new Error(`coordination Ledger has no ticket ${ticketId}`);

  return ticket;
}

export function requireTicketValue(ticket: CoordinationTicket | undefined): CoordinationTicket {
  if (!ticket) throw new Error('expected coordination ticket is missing');

  return ticket;
}

export function requireArrayItem<T>(items: readonly T[], index: number, label: string): T {
  const item = items[index];

  if (item === undefined) throw new Error(`${label} is missing at index ${index}`);

  return item;
}

type LegacyCorrectionAssignmentAttempt = Omit<AssignmentAttempt, 'correction_generation' | 'correction_authorization'> &
  Partial<Pick<AssignmentAttempt, 'correction_generation' | 'correction_authorization'>>;

export type LegacyCorrectionWorkState = Omit<WorkState, 'execution'> & {
  readonly execution: Omit<WorkState['execution'], 'assignment_attempts'> & {
    readonly assignment_attempts: readonly LegacyCorrectionAssignmentAttempt[];
  };
};

export type LegacyCorrectionReservation = Omit<WorkflowSessionReservation, 'receipt'> & {
  readonly receipt: Omit<WorkflowAttemptReceipt, 'attempt'> & { readonly attempt: LegacyCorrectionAssignmentAttempt };
};

export type LegacyCorrectionJournalItem = Omit<MastraLedgerItem, 'host_reservation'> & {
  readonly host_reservation?: LegacyCorrectionReservation;
};

export type LegacyCorrectionJournal = Omit<MastraSessionLedgerState, 'items' | 'completed'> & {
  readonly items: readonly LegacyCorrectionJournalItem[];
  readonly completed: readonly { readonly step_id: string; readonly items: readonly LegacyCorrectionJournalItem[] }[];
};

export function persistedReservationFixture(input: {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly identity: WorkIdentity;
  readonly host: CompleteHostSnapshot;
  readonly receipt: ReturnType<HostStateStore['claimWorkflowAttempt']>;
  readonly selection: FixtureAdmissionInput['selection'];
  readonly workItem: FixtureAdmissionInput['workItem'];
  readonly request: SessionBridgeRequest;
  readonly approvalAction: WorkflowApprovalAction | null;
  readonly projectContext?: ProjectContext;
}): WorkflowSessionReservation {
  // This is complete persisted fixture data only; it is never passed to a runtime capability or treated as authority.
  const { config, host, identity, request } = input,
    work = host.work,
    lease = requireWorkLease(work),
    workflow = config.workflows[request.workflow_id];

  if (!workflow) throw new Error(`fixture config has no workflow ${request.workflow_id}`);
  const stage = workflow.stages.find((entry) => entry.id === request.stage_id);

  if (!stage) throw new Error(`fixture config has no stage ${request.stage_id}`);
  const assignment = stage.assignments[request.assignment_index];

  if (!assignment) throw new Error(`fixture config has no assignment ${request.assignment_index}`);

  if (assignment.role !== request.role) throw new Error(`fixture request role differs from stage ${stage.id}`);

  const operation = config.operations.registry.find(
      (entry) => entry.profile === config.orchestration.mastra.default_profile && entry.tool === 'runtime.read',
    ),
    profile = operation && config.agents.profiles[operation.profile],
    roleInstruction = config.agents.role_instructions[request.role];

  if (!operation || !profile || !roleInstruction) throw new Error('fixture invocation config is incomplete');

  const project =
    input.projectContext ??
    loadProjectSetContext(input.repositoryRoot, config, identity.repository_id, identity.project_ids);

  if (
    project.repository_id !== identity.repository_id ||
    project.config_digest !== runtimeConfigDigest(config) ||
    project.project_ids.join('\0') !== [...identity.project_ids].sort().join('\0')
  )
    throw new Error('fixture ProjectContext differs from reservation identity');

  const workItem = workflowWorkItemSchema.parse(input.workItem),
    workContextDigest = canonicalJsonDigest({ binding: work.binding, permit: lease }),
    assignmentRequest: WorkflowAssignmentRequest = {
      repositoryRoot: input.repositoryRoot,
      configDigest: runtimeConfigDigest(config),
      teamId: input.selection.team,
      workflowId: request.workflow_id,
      stageId: request.stage_id,
      assignmentIndex: request.assignment_index,
      workItemId: identity.work_id,
      workItemDigest: work.binding.work_item_digest,
      workContextDigest,
      input: request,
    },
    ticket = requireTicket(host.ledger, lease.ticket_id),
    workContext: WorkExecutionContext = {
      schema: 'WorkExecutionContext/v1',
      binding: { ...work.binding, project_ids: [...work.binding.project_ids] },
      permit: {
        context_digest: workContextDigest,
        checkpoint_revision: work.revision,
        checkpoint_digest: host.workVersion.digest,
        runtime_current_revision: 1,
        stage_id: request.stage_id,
        assignment_index: request.assignment_index,
        dispatch_authorized: false,
        lease: {
          thread_id: lease.thread_id,
          ticket_id: lease.ticket_id,
          generation: lease.generation,
          ledger_revision: host.ledger.revision,
          expires_at: requireTicketExpiry(host.ledger, lease.ticket_id),
          active_resources: [...ticket.active_resources],
          blocked_resources: [...ticket.blocked_resources],
        },
      },
    },
    invocation: TrustedWorkflowAssignment = {
      operation,
      authentication: {
        schema: 'TrustedHostAuthentication/v1',
        repositoryRoot: input.repositoryRoot,
        repositoryId: identity.repository_id,
        projectIds: [...identity.project_ids].sort(),
        integrationsDigest: identity.integrations_digest,
        principal: 'fixture:persisted-session-data-only',
        configRevision: config.config_revision,
        permittedOperations: [],
      },
      configDigest: runtimeConfigDigest(config),
      project,
      teamId: input.selection.team,
      workflowId: request.workflow_id,
      stage,
      assignment,
      assignmentIndex: request.assignment_index,
      attempt: input.receipt.attempt,
      profile,
      roleInstruction,
      roleInstructionDigest: canonicalJsonDigest(roleInstruction),
      riskFlags: input.selection.risk_flags,
      workItem,
      workContext,
      input: request,
    };

  const reservation = {
    schema: 'WorkflowSessionReservation/v1',
    request: assignmentRequest,
    invocation,
    receipt: input.receipt,
    requestDigest: canonicalJsonDigest(assignmentRequest),
    approvalAction: input.approvalAction,
    authorization: null,
  };

  const persistedReservation: unknown = JSON.parse(JSON.stringify(reservation));

  return parseWorkflowSessionReservationData(persistedReservation);
}

export function requireTicketExpiry(ledger: CoordinationLedger, ticketId: string): string {
  const expiresAt = requireTicket(ledger, ticketId).expires_at;

  if (expiresAt === null) throw new Error(`coordination ticket ${ticketId} has no expiry`);

  return expiresAt;
}

export type WorkspaceSnapshot = ReturnType<HostStateStore['readWorkspaceSnapshot']>;

type WorkspaceWorkRow = WorkspaceSnapshot['work'][number];

export type CompleteWorkspaceSnapshot = WorkspaceSnapshot & {
  readonly ledger: CoordinationLedger;
  readonly ledger_version: StateVersion;
};

export type CompleteWorkspaceWorkRow = Omit<WorkspaceWorkRow, 'work' | 'workVersion'> & {
  readonly work: WorkState;
  readonly workVersion: StateVersion;
};

export function requireWorkspaceRows(snapshot: WorkspaceSnapshot): readonly CompleteWorkspaceWorkRow[] {
  return snapshot.work.map((row) => {
    if (!row.work || !row.workVersion)
      throw new Error(`workspace snapshot row ${row.workVersion?.digest ?? 'unknown'} is incomplete`);

    return { ...row, work: row.work, workVersion: row.workVersion };
  });
}

export function assertCompleteWorkspaceSnapshot(
  snapshot: WorkspaceSnapshot,
): asserts snapshot is CompleteWorkspaceSnapshot {
  if (!snapshot.ledger || !snapshot.ledger_version) throw new Error('workspace snapshot omitted the shared Ledger');
}

export function requireInspectedWork(
  inspection: ReturnType<typeof inspectHostWorkspaceDatabase>,
  workId: string,
): WorkState {
  const row = inspection.work.find((entry) => entry.identity.work_id === workId);

  if (!row) throw new Error(`Host inspection is missing Work ${workId}`);

  return row.state;
}

export function parseWorkStateJson(text: string): WorkState {
  const value: unknown = JSON.parse(text);

  return parseWorkStateValue(value);
}

function parseWorkStateValue(value: unknown): WorkState {
  if (!validateWorkState(value)) throw new Error('fixture payload is not a current WorkState/v1 record');

  return value;
}

export function parseCoordinationLedgerJson(text: string): CoordinationLedger {
  const value: unknown = JSON.parse(text);
  const result = validateCoordinationLedgerV1(value);

  if (!result.ok)
    throw new Error(result.issues[0]?.message ?? 'fixture payload is not a current CoordinationLedger/v1 record');

  return result.ledger;
}

export function requireUnknownRecord(value: unknown, description: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error(`${description} is not a record`);

  return value;
}

export function requireUnknownRecordArray(value: unknown, description: string): readonly Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isPlainRecord)) throw new Error(`${description} is not a record array`);

  return value;
}

export function requireStateVersionValue(value: unknown): StateVersion {
  const record = requireUnknownRecord(value, 'state version'),
    revision = record.revision,
    digest = record.digest;

  if (!isNumberValue(revision) || !Number.isSafeInteger(revision) || !isStringValue(digest))
    throw new Error('state version fields are invalid');

  return { revision, digest };
}

export function requireCorrectiveExecution(value: unknown): CorrectiveExecution {
  const record = requireUnknownRecord(value, 'corrective execution');

  const schema = record.schema,
    baseRunId = record.base_run_id,
    engineRunId = record.engine_run_id,
    generation = record.correction_generation,
    rawStageIds = record.stage_ids,
    authorization = record.authorization;

  if (
    schema !== 'CorrectiveExecution/v1' ||
    !isStringValue(baseRunId) ||
    !isStringValue(engineRunId) ||
    !isNumberValue(generation) ||
    !Number.isSafeInteger(generation) ||
    !Array.isArray(rawStageIds) ||
    !isPlainRecord(authorization) ||
    authorization.schema !== 'CorrectiveAssignmentAuthorization/v1' ||
    !isStringValue(authorization.path) ||
    !isStringValue(authorization.sha256)
  )
    throw new Error('corrective execution fields are invalid');
  const stageIds: string[] = [];

  for (const stageId of rawStageIds) {
    if (!isStringValue(stageId)) throw new Error('corrective execution stage id is invalid');
    stageIds.push(stageId);
  }

  return {
    schema,
    base_run_id: baseRunId,
    engine_run_id: engineRunId,
    correction_generation: generation,
    stage_ids: stageIds,
    authorization: {
      schema: authorization.schema,
      path: authorization.path,
      sha256: authorization.sha256,
    },
  };
}

export function requireCorrectionPlan(value: unknown) {
  const record = requireUnknownRecord(value, 'correction-generation repair plan');
  const changes = requireUnknownRecordArray(record.work_changes, 'correction-generation Work changes');

  return {
    work_changes: changes.map((change) => ({ after: parseWorkStateValue(change.after) })),
  };
}

export function parseAgentRuntimeConfigYaml(text: string): AgentRuntimeConfig {
  const value: unknown = parseYaml(text);

  if (!validateAgentRuntimeConfig(value)) throw new Error('fixture YAML is not a current AgentRuntimeConfig/v1 record');

  return value;
}

export type AdmissionResult = ReturnType<typeof admitLocalSessionWorkSource>;

export type PersistedAdmission = AdmissionResult & {
  readonly host: Omit<AdmissionResult['host'], 'work' | 'ledger' | 'workVersion' | 'ledgerVersion'> & {
    readonly work: WorkState;
    readonly ledger: CoordinationLedger;
    readonly workVersion: StateVersion;
    readonly ledgerVersion: StateVersion;
  };
};

export type CompleteHostSnapshot = ReturnType<HostStateStore['readHostStateSnapshot']> & {
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
};

export type CorrectiveExecution = ReturnType<HostStateStore['authorizeCorrectiveExecution']>;

type FixtureInstance = ReturnType<typeof createFixture>;

export type FixtureAdmissionInput = ReturnType<FixtureInstance['prepare']>;

export type TypedFixtureInstance = Omit<FixtureInstance, 'admit'> & {
  admit(input: FixtureAdmissionInput): PersistedAdmission;
};

export function fixture(...args: Parameters<typeof createFixture>): TypedFixtureInstance {
  const original = createFixture(...args);

  return {
    ...original,
    admit(input) {
      const result = original.admit(input);
      assertPersistedAdmission(result);

      return result;
    },
  };
}

export function assertCompleteHostSnapshot(
  result: ReturnType<HostStateStore['readHostStateSnapshot']>,
): asserts result is CompleteHostSnapshot {
  if (!result.work || !result.ledger || !result.workVersion || !result.ledgerVersion)
    throw new Error('expected a complete persisted Host snapshot');
}

export function assertPersistedAdmission(result: AdmissionResult): asserts result is PersistedAdmission {
  if (!result.host.work || !result.host.ledger || !result.host.workVersion || !result.host.ledgerVersion)
    throw new Error('successful admission did not return complete persisted Host state');
}

export function admitLocalSessionWork(input: Parameters<typeof admitLocalSessionWorkSource>[0]): PersistedAdmission {
  const result = admitLocalSessionWorkSource(input);
  assertPersistedAdmission(result);

  return result;
}

export function acquireLocalSourceWriterLease(
  input: Parameters<typeof acquireLocalSourceWriterLeaseSource>[0],
): CompleteHostSnapshot {
  const result = acquireLocalSourceWriterLeaseSource(input);
  assertCompleteHostSnapshot(result);

  return result;
}

export function requireWorkArtifact(work: WorkState, artifactId: string): WorkArtifactReference {
  const artifact = work.artifacts.find((entry) => entry.artifact_id === artifactId);

  if (!artifact) throw new Error(`persisted work is missing artifact ${artifactId}`);

  return artifact;
}

export function member<Target extends object, Key extends keyof Target>(target: Target, key: Key): Target[Key] {
  return target[key];
}
