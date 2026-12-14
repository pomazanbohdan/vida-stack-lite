import {
  coordinationLedgerDigest,
  coordinationLedgerJson,
  sameCoordinationStrings,
  validateCoordinationLedgerV1,
  type CoordinationLedger,
} from '../contracts/envelopes.js';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { z } from 'zod';
import {
  canonicalJsonAtDepth,
  canonicalJsonDigest,
  freezeJsonValue,
  isPlainRecord,
} from '../contracts/public-ingress.js';
import { runtimeConfigDigest, type AgentRuntimeConfig, type WorkItemSelection } from '../config/runtime-config.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import { canonicalJsonComponents } from '../contracts/canonical-json-core.js';
import type { LifecycleArtifactReference } from '../lifecycle/lifecycle-state.js';
import type { StateVersion, WorkArtifactReference, WorkIdentity, WorkState } from '../host-state.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRequest,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import { parseMastraSessionLedgerState } from './mastra-session-ledger-codec.js';
import { configuredContextForStage } from './configured-context.js';
import { type SessionBridgeSnapshot } from './mastra-session-bridge.js';
import {
  compareScopedSourceSnapshots,
  parseScopedSourceSnapshot,
  type ScopedSourceChange,
  type ScopedSourceSnapshot,
} from './scoped-source-snapshot.js';
import { sessionActionsForWave } from './session-handoff.js';

const digestPattern = /^[a-f0-9]{64}$/;
const receiptByteLimit = 64 * 1024 * 1024;

/** Preserve each retained component's domain bounds and actual envelope depth. */
function serializeInitialSourceContinuationReceipt(receipt: InitialSourceContinuationReceipt, depth = 0): string {
  canonicalJsonAtDepth(null, depth);
  requireInitial(isPlainRecord(receipt) && hasEnvelopeKeys(receipt, receiptKeys), 'receipt envelope keys differ');

  const payload = canonicalJsonComponents(receipt, depth, (value, at, key) =>
    key === 'prior_ledger' || key === 'successor_ledger'
      ? coordinationLedgerJson(value, at)
      : canonicalJsonAtDepth(value, at),
  );

  requireInitial(Buffer.byteLength(payload, 'utf8') <= receiptByteLimit, 'receipt exceeds its 64 MiB envelope limit');

  return payload;
}

export function initialSourceContinuationRecord(receipt: InitialSourceContinuationReceipt) {
  const payload = serializeInitialSourceContinuationReceipt(receipt);

  return { payload, digest: createHash('sha256').update(payload).digest('hex') };
}

export function readInitialSourceContinuationRecord(payload: string, digest: string): InitialSourceContinuationReceipt {
  requireInitial(
    typeof payload === 'string' && Buffer.byteLength(payload, 'utf8') <= receiptByteLimit && digestPattern.test(digest),
    'stored receipt record exceeds its bound or has an invalid digest',
  );
  let parsed: unknown;

  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error('initial source continuation: stored receipt JSON is invalid');
  }

  const receipt = validateInitialSourceContinuationReceipt(parsed),
    encoded = initialSourceContinuationRecord(receipt);

  requireInitial(encoded.payload === payload && encoded.digest === digest, 'stored receipt checksum differs');

  return receipt;
}

export function snapshotInitialSourceContinuationReceipt(
  receipt: InitialSourceContinuationReceipt,
): InitialSourceContinuationReceipt {
  const snapshot: unknown = JSON.parse(serializeInitialSourceContinuationReceipt(receipt));
  requireInitial(isInitialSourceContinuationReceipt(snapshot), 'receipt fields are invalid');

  return freezeJsonValue(snapshot);
}

export interface InitialSourceContinuationRequest {
  readonly schema: 'InitialSourceContinuationRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly nativeSessionHandle: string;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly configDigest: string;
  readonly priorRuntimeCodeDigest: string;
  readonly currentRuntimeCodeDigest: string;
  readonly currentSourceScope: ScopedSourceSnapshot;
  readonly authorizedSourceChanges: readonly ScopedSourceChange[];
  readonly sourceAuthorizationReference: LifecycleArtifactReference;
  readonly sourceAuthorizationSha256: string;
  readonly priorEngineSnapshot: SessionBridgeSnapshot;
  readonly currentInitialRequest: SessionBridgeRequest;
}

export interface InitialSourceContinuationReceipt {
  readonly schema: 'InitialSourceContinuationReceipt/v1';
  readonly continuation_id: string;
  readonly request_digest: string;
  readonly request: InitialSourceContinuationRequest;
  readonly prior_work: WorkState;
  readonly prior_ledger: CoordinationLedger;
  readonly prior_journal: MastraSessionLedgerState;
  readonly prior_work_version: StateVersion;
  readonly prior_ledger_version: StateVersion;
  readonly prior_journal_version: StateVersion;
  readonly successor_work: WorkState;
  readonly successor_ledger: CoordinationLedger;
  readonly successor_journal: MastraSessionLedgerState;
  readonly work_version: StateVersion;
  readonly ledger_version: StateVersion;
  readonly journal_version: StateVersion;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
  readonly status: 'initial_request_ready';
}

export interface InitialSourceContinuationState {
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly journal: MastraSessionLedgerState;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
  readonly journalVersion: StateVersion;
  readonly maintenanceGeneration: number;
}

export interface InitialSourceContinuationVerifiedCurrent {
  readonly configDigest: string;
  readonly currentRuntimeCodeDigest: string;
  readonly currentSourceScope: ScopedSourceSnapshot;
  readonly sourceAuthorizationReference: LifecycleArtifactReference;
  readonly sourceAuthorizationSha256: string;
  readonly intakeReference: WorkArtifactReference;
  readonly intakeSha256: string;
  readonly priorEngineSnapshot: SessionBridgeSnapshot;
  readonly currentInitialRequest: SessionBridgeRequest;
}

type InitialContinuationComparable =
  | WorkIdentity
  | StateVersion
  | WorkState['binding']
  | WorkState['contracts']
  | WorkState['artifacts']
  | WorkState['lifecycle']
  | WorkState['lifecycle']['config_binding']
  | WorkState['lifecycle']['references']
  | WorkState['execution']['assignment_attempts']
  | ScopedSourceSnapshot
  | ScopedSourceChange
  | LifecycleArtifactReference
  | SessionBridgeRequest
  | null
  | undefined;

function sameInitialContinuationValue(
  left: InitialContinuationComparable,
  right: InitialContinuationComparable,
): boolean {
  return canonicalJsonDigest(left) === canonicalJsonDigest(right);
}

function requireInitial(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error('initial source continuation: ' + message);
}

function hasEnvelopeKeys(value: Record<string, unknown>, expectedKeys: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === expectedKeys.length &&
    expectedKeys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
    })
  );
}

function rawEnvelope<T extends object>(schema: z.ZodType<T>, keys: readonly string[]): z.ZodType<T> {
  return z.custom<T>((candidate) => {
    try {
      return isPlainRecord(candidate) && hasEnvelopeKeys(candidate, keys) && schema.safeParse(candidate).success;
    } catch {
      return false;
    }
  });
}

const digestSchema = z.string().regex(digestPattern);

const receiptKeys = Object.freeze([
  'schema',
  'continuation_id',
  'request_digest',
  'request',
  'prior_work',
  'prior_ledger',
  'prior_journal',
  'prior_work_version',
  'prior_ledger_version',
  'prior_journal_version',
  'successor_work',
  'successor_ledger',
  'successor_journal',
  'work_version',
  'ledger_version',
  'journal_version',
  'rights_granted',
  'accepted_result',
  'runtime_acceptance',
  'status',
]);

const requestKeys = Object.freeze([
  'schema',
  'identity',
  'attempt',
  'nativeSessionHandle',
  'expectedWork',
  'expectedLedger',
  'expectedJournal',
  'expectedMaintenanceGeneration',
  'configDigest',
  'priorRuntimeCodeDigest',
  'currentRuntimeCodeDigest',
  'currentSourceScope',
  'authorizedSourceChanges',
  'sourceAuthorizationReference',
  'sourceAuthorizationSha256',
  'priorEngineSnapshot',
  'currentInitialRequest',
]);

const sourceEntryKeys = Object.freeze(['path', 'exists', 'bytes', 'sha256']);

const stateVersionSchema = rawEnvelope(
  z.object({ revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), digest: digestSchema }).strict(),
  ['revision', 'digest'],
);

const workIdentitySchema = rawEnvelope(
  z
    .object({
      repository_id: z.string(),
      project_ids: z.array(z.string()),
      integrations_digest: digestSchema,
      work_id: z.string(),
    })
    .strict(),
  ['repository_id', 'project_ids', 'integrations_digest', 'work_id'],
);

const scopedPathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (path) =>
      !path.includes('\\') &&
      !path.startsWith('/') &&
      !path.endsWith('/') &&
      !/^[A-Za-z]:/.test(path) &&
      !Array.from(path).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) &&
      path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
  );

const presentSourceEntrySchema = rawEnvelope(
  z
    .object({
      path: scopedPathSchema,
      exists: z.literal(true),
      bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      sha256: digestSchema,
    })
    .strict(),
  sourceEntryKeys,
);

const absentSourceEntrySchema = rawEnvelope(
  z.object({ path: scopedPathSchema, exists: z.literal(false), bytes: z.null(), sha256: z.null() }).strict(),
  sourceEntryKeys,
);

const scopedSourceEntrySchema = z.union([presentSourceEntrySchema, absentSourceEntrySchema]);

const scopedSourceSnapshotSchema = z.custom<ScopedSourceSnapshot>((candidate) => {
  try {
    parseScopedSourceSnapshot(candidate);

    return true;
  } catch {
    return false;
  }
});

const scopedSourceChangeSchema = rawEnvelope(
  z
    .object({
      path: scopedPathSchema,
      kind: z.enum(['changed', 'appeared', 'disappeared']),
      before: scopedSourceEntrySchema,
      after: scopedSourceEntrySchema,
    })
    .strict()
    .superRefine((change, context) => {
      const before = change.before;
      const after = change.after;

      const valid =
        change.path === before.path &&
        change.path === after.path &&
        ((change.kind === 'appeared' && before.exists === false && after.exists === true) ||
          (change.kind === 'disappeared' && before.exists === true && after.exists === false) ||
          (change.kind === 'changed' &&
            before.exists === true &&
            after.exists === true &&
            (before.bytes !== after.bytes || before.sha256 !== after.sha256)));

      if (!valid) context.addIssue({ code: 'custom', message: 'source change does not bind two distinct entries' });
    }),
  ['path', 'kind', 'before', 'after'],
);

const lifecycleArtifactReferenceSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('LifecycleArtifactReference/v1'),
      kind: z.enum([
        'source_plan',
        'acceptance_manifest',
        'implementation_scope',
        'scope_snapshot',
        'execution_approval',
        'platform_knowledge',
        'implementation_policy',
        'change_impact_pre',
        'change_impact_post',
        'documentation_validation',
        'documentation_clear',
        'implementation_result',
        'validation_receipt',
        'test_receipt',
        'review_packet',
        'review_receipt',
        'reverse_validation',
        'dispatch_reservation',
        'dispatch_attestation',
        'architect_decision',
        'delivery_manifest',
        'delivery_receipt',
        'runtime_receipt',
        'user_testing_receipt',
        'feedback',
        'feedback_consumption',
        'correction_authorization',
        'decision',
        'recovery',
      ]),
      artifact_schema: z.string(),
      record_id: z.string(),
      path: z.string(),
      sha256: z.string(),
      source_revision: z.string(),
      scope_id: z.string(),
      ac_ids: z.array(z.string()),
      generation: z.number().nullable(),
      implementation_fingerprint: z.string().nullable(),
      delivery_cycle_id: z.string().nullable(),
      principal: z.string().nullable(),
      decision: z.union([
        z.literal(null),
        z.enum(['pass', 'fail', 'approved', 'accepted', 'feedback', 'rejected', 'unknown']),
      ]),
      disposition: z.enum(['current', 'consumed', 'retired']),
    })
    .strict(),
  [
    'schema',
    'kind',
    'artifact_schema',
    'record_id',
    'path',
    'sha256',
    'source_revision',
    'scope_id',
    'ac_ids',
    'generation',
    'implementation_fingerprint',
    'delivery_cycle_id',
    'principal',
    'decision',
    'disposition',
  ],
);

const rawSessionBridgeRequestSchema = z.custom<SessionBridgeRequest>((candidate) => {
  try {
    const digest = canonicalJsonDigest(candidate);

    return canonicalJsonDigest(parseSessionBridgeRequest(candidate)) === digest;
  } catch {
    return false;
  }
});

const sessionBridgeSnapshotSchema = rawEnvelope(
  z
    .object({
      run_id: z.string().min(1),
      status: z.literal('suspended'),
      step_id: z.literal('wave-0'),
      requests: z.array(rawSessionBridgeRequestSchema).length(1),
      observations: z.array(z.never()).length(0),
    })
    .strict(),
  ['run_id', 'status', 'step_id', 'requests', 'observations'],
);

const rawWorkStateSchema = z.custom<WorkState>((candidate) => {
  try {
    canonicalJsonDigest(candidate);

    return validateWorkState(candidate);
  } catch {
    return false;
  }
});

const rawCoordinationLedgerSchema = z.custom<CoordinationLedger>((candidate) => {
  try {
    return validateCoordinationLedgerV1(candidate).ok;
  } catch {
    return false;
  }
});

const rawMastraSessionLedgerSchema = z.custom<MastraSessionLedgerState>((candidate) => {
  try {
    parseMastraSessionLedgerState(candidate);

    return true;
  } catch {
    return false;
  }
});

const initialSourceContinuationRequestSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('InitialSourceContinuationRequest/v1'),
      identity: workIdentitySchema,
      attempt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      nativeSessionHandle: z.string().min(1),
      expectedWork: stateVersionSchema,
      expectedLedger: stateVersionSchema,
      expectedJournal: stateVersionSchema,
      expectedMaintenanceGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      configDigest: digestSchema,
      priorRuntimeCodeDigest: digestSchema,
      currentRuntimeCodeDigest: digestSchema,
      currentSourceScope: scopedSourceSnapshotSchema,
      authorizedSourceChanges: z.array(scopedSourceChangeSchema).min(1),
      sourceAuthorizationReference: lifecycleArtifactReferenceSchema,
      sourceAuthorizationSha256: digestSchema,
      priorEngineSnapshot: sessionBridgeSnapshotSchema,
      currentInitialRequest: rawSessionBridgeRequestSchema,
    })
    .strict()
    .superRefine((request, context) => {
      if (request.sourceAuthorizationSha256 !== request.sourceAuthorizationReference.sha256)
        context.addIssue({ code: 'custom', message: 'source authorization checksum differs' });
    }),
  requestKeys,
);

const initialSourceContinuationReceiptSchema = rawEnvelope(
  z
    .object({
      schema: z.literal('InitialSourceContinuationReceipt/v1'),
      continuation_id: digestSchema,
      request_digest: digestSchema,
      request: initialSourceContinuationRequestSchema,
      prior_work: rawWorkStateSchema,
      prior_ledger: rawCoordinationLedgerSchema,
      prior_journal: rawMastraSessionLedgerSchema,
      prior_work_version: stateVersionSchema,
      prior_ledger_version: stateVersionSchema,
      prior_journal_version: stateVersionSchema,
      successor_work: rawWorkStateSchema,
      successor_ledger: rawCoordinationLedgerSchema,
      successor_journal: rawMastraSessionLedgerSchema,
      work_version: stateVersionSchema,
      ledger_version: stateVersionSchema,
      journal_version: stateVersionSchema,
      rights_granted: z.literal(false),
      accepted_result: z.literal(false),
      runtime_acceptance: z.literal(false),
      status: z.literal('initial_request_ready'),
    })
    .strict()
    .superRefine((receipt, context) => {
      if (receipt.request_digest !== canonicalJsonDigest(receipt.request))
        context.addIssue({ code: 'custom', message: 'request digest differs from its raw request envelope' });
    }),
  receiptKeys,
);

function isInitialSourceContinuationRequest<Candidate>(
  candidate: Candidate,
): candidate is Candidate & InitialSourceContinuationRequest {
  return initialSourceContinuationRequestSchema.safeParse(candidate).success;
}

function isInitialSourceContinuationReceipt<Candidate>(
  candidate: Candidate,
): candidate is Candidate & InitialSourceContinuationReceipt {
  return initialSourceContinuationReceiptSchema.safeParse(candidate).success;
}

/**
 * Validate only the frozen same-attempt initial frontier. The caller supplies
 * fresh bytes/code snapshots; this function never admits a new Work or issues an action.
 */

export function validateInitialSourceContinuationRequest<Candidate>(
  value: Candidate,
  state: InitialSourceContinuationState,
  config: AgentRuntimeConfig,
): InitialSourceContinuationRequest & Candidate {
  if (!isInitialSourceContinuationRequest(value))
    throw new Error('initial source continuation: request fields are invalid');
  const request = value;
  const { work, ledger, journal } = state;
  const ticket = ledger.tickets.find((entry) => entry.ticket_id === work.lease?.ticket_id);
  const claims = ledger.claims.filter((entry) => entry.ticket_id === ticket?.ticket_id && entry.status === 'active');

  const approvalRefs = work.lifecycle.references.filter(
    (reference) =>
      reference.kind === 'execution_approval' &&
      reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      reference.decision === 'approved' &&
      reference.disposition === 'current',
  );

  requireInitial(
    request.schema === 'InitialSourceContinuationRequest/v1' &&
      request.identity.work_id === work.binding.lifecycle_work_id &&
      request.identity.repository_id === work.binding.repository_id &&
      sameCoordinationStrings(request.identity.project_ids, work.binding.project_ids) &&
      request.identity.integrations_digest === work.binding.integrations_digest &&
      request.attempt === journal.attempt &&
      Number.isSafeInteger(request.attempt) &&
      request.attempt > 0 &&
      request.nativeSessionHandle === work.lease?.thread_id &&
      request.nativeSessionHandle.length > 0 &&
      canonicalJsonDigest(request.expectedWork) === canonicalJsonDigest(state.workVersion) &&
      canonicalJsonDigest(request.expectedLedger) === canonicalJsonDigest(state.ledgerVersion) &&
      canonicalJsonDigest(request.expectedJournal) === canonicalJsonDigest(state.journalVersion) &&
      request.expectedMaintenanceGeneration === state.maintenanceGeneration &&
      Number.isSafeInteger(request.expectedMaintenanceGeneration) &&
      request.expectedMaintenanceGeneration >= 0 &&
      request.configDigest === work.binding.config_digest &&
      request.configDigest === runtimeConfigDigest(config) &&
      digestPattern.test(request.priorRuntimeCodeDigest) &&
      request.priorRuntimeCodeDigest === work.binding.runtime_code_digest &&
      digestPattern.test(request.currentRuntimeCodeDigest) &&
      request.currentSourceScope.entries.map((entry) => entry.path).join('\0') ===
        [...work.lifecycle.scope.allowed_paths].sort().join('\0') &&
      request.authorizedSourceChanges.length > 0 &&
      request.sourceAuthorizationSha256 === request.sourceAuthorizationReference.sha256 &&
      digestPattern.test(request.sourceAuthorizationSha256) &&
      approvalRefs.length === 1 &&
      canonicalJsonDigest(request.sourceAuthorizationReference) === canonicalJsonDigest(approvalRefs[0]) &&
      request.sourceAuthorizationReference.source_revision === work.binding.work_source_revision &&
      request.sourceAuthorizationReference.scope_id === work.binding.scope_id &&
      request.priorEngineSnapshot.run_id === work.execution.run_id &&
      request.currentInitialRequest.workflow_id === work.binding.workflow_id &&
      request.currentInitialRequest.run_id === work.execution.run_id &&
      request.currentInitialRequest.config_digest === request.configDigest &&
      request.currentInitialRequest.scope_digest === request.currentSourceScope.digest &&
      request.currentInitialRequest.wave_index === 0 &&
      state.maintenanceGeneration >= 0,
    'request does not bind the original Work, permission, run, scope or code endpoint',
  );

  requireInitial(
    work.execution.status === 'active' &&
      work.execution.phase === 'implementation' &&
      work.execution.assignment_attempts.length === 0 &&
      work.lifecycle.phase === 'INTAKE' &&
      work.lifecycle.seal === null &&
      work.lifecycle.assurance.review_generation === 0 &&
      work.lifecycle.assurance.delivery_cycle_id === null &&
      work.lease !== null &&
      ticket?.status === 'active' &&
      ticket.thread_id === request.nativeSessionHandle &&
      ticket.generation === work.lease.generation &&
      ticket.generation === ledger.open_generation &&
      ticket.claim_ids.includes(claims[0]!.claim_id) &&
      ticket.expires_at !== null &&
      Date.parse(ticket.expires_at) <= Date.now() &&
      claims.length === 1 &&
      Date.parse(claims[0]!.lease_expires_at) <= Date.now() &&
      ticket.expires_at === claims[0]!.lease_expires_at &&
      sameCoordinationStrings(ticket.active_resources, ticket.exclusive_resources) &&
      ticket.blocked_resources.length === 0 &&
      sameCoordinationStrings(claims[0]!.resources, ticket.active_resources) &&
      claims[0]!.thread_id === request.nativeSessionHandle &&
      claims[0]!.generation === work.lease.generation &&
      sameCoordinationStrings(ticket.exclusive_resources, ['execution:' + request.identity.work_id]) &&
      journal.schema === 'MastraSessionLedger/v1' &&
      journal.workspace_id === work.workspace_id &&
      journal.work_id === request.identity.work_id &&
      journal.run_id === work.execution.run_id &&
      journal.step_id === 'wave-0' &&
      journal.completed.length === 0 &&
      journal.items.length === 1 &&
      journal.research_wave_exposure === undefined &&
      journal.source_scope?.digest === work.binding.work_source_revision &&
      journal.items[0]!.issue_id === null &&
      journal.items[0]!.observation === null &&
      journal.items[0]!.host_reservation === undefined &&
      journal.items[0]!.research_activation === undefined &&
      journal.items[0]!.research_normalization === undefined &&
      canonicalJsonDigest(parseSessionBridgeRequest(request.priorEngineSnapshot.requests[0]!)) ===
        canonicalJsonDigest(parseSessionBridgeRequest(journal.items[0]!.request)) &&
      request.priorEngineSnapshot.observations.length === 0,
    'Work is not the expired, execution-only, unissued first readonly wave',
  );

  const stage = config.workflows[work.binding.workflow_id]?.stages.find(
    (entry) => entry.id === journal.items[0]!.request.stage_id,
  );

  const assignment = stage?.assignments[journal.items[0]!.request.assignment_index];
  const profile = assignment && config.agents.profiles[assignment.profile];
  requireInitial(
    (stage?.kind === 'research' || stage?.kind === 'synthesize') &&
      assignment?.role === journal.items[0]!.request.role &&
      profile?.mutation_scope === 'none' &&
      journal.items[0]!.request.config_digest === request.configDigest &&
      journal.items[0]!.request.scope_digest === work.binding.work_source_revision &&
      journal.items[0]!.request.wave_index === 0 &&
      journal.items[0]!.request.run_id === journal.run_id,
    'initial request is not the configured readonly synthesis action',
  );

  const changes = compareScopedSourceSnapshots(journal.source_scope!, request.currentSourceScope);
  const documentationPaths = new Set(work.lifecycle.scope.documentation_paths);
  requireInitial(
    changes.length === request.authorizedSourceChanges.length &&
      changes.length > 0 &&
      changes.length <= documentationPaths.size &&
      changes.every(
        (change) =>
          documentationPaths.has(change.path) &&
          canonicalJsonDigest(request.authorizedSourceChanges.find((entry) => entry.path === change.path)) ===
            canonicalJsonDigest(change),
      ) &&
      request.currentInitialRequest.action_id !== journal.items[0]!.request.action_id &&
      request.currentInitialRequest.stage_id === journal.items[0]!.request.stage_id &&
      request.currentInitialRequest.role === journal.items[0]!.request.role &&
      !ledger.claims.some(
        (entry) =>
          entry.status === 'active' &&
          entry.ticket_id !== ticket.ticket_id &&
          entry.resources.includes('execution:' + request.identity.work_id),
      ) &&
      !ledger.tickets.some(
        (entry) =>
          entry.status === 'queued' &&
          entry.sequence < ledger.next_sequence &&
          entry.exclusive_resources.includes('execution:' + request.identity.work_id),
      ),
    'Source bridge changed paths, readonly action, ownership or FIFO',
  );

  return request;
}

/** Derive wave-0 again from the retained run identity, unchanged config and current Source digest. */
export function projectCurrentInitialSourceRequest(input: {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly selection: WorkItemSelection;
  readonly workId: string;
  readonly attempt: number;
  readonly workflowId: string;
  readonly runId: string;
  readonly currentSourceScope: ScopedSourceSnapshot;
}): SessionBridgeRequest {
  const context = {
    work_id: input.workId,
    attempt: input.attempt,
    scope_digest: input.currentSourceScope.digest,
  };

  const actions = sessionActionsForWave(input.config, input.selection, context, input.workflowId, 0, []);
  requireInitial(actions.length === 1, 'current config no longer has one initial assignment');
  const action = actions[0]!;

  const request = buildSessionBridgeRequest({
    runId: input.runId,
    workflowId: input.workflowId,
    configDigest: runtimeConfigDigest(input.config),
    context,
    waveIndex: 0,
    action,
    configuredContext: configuredContextForStage(
      input.repositoryRoot,
      input.config,
      input.workflowId,
      action.stage_id,
      context,
    ),
    priorResults: [],
  });

  return parseSessionBridgeRequest(request);
}

/** Receipt validator is used by retained-run readers before accepting old wave-0 input. */
export function validateInitialSourceContinuationReceipt<Candidate>(
  value: Candidate,
): InitialSourceContinuationReceipt & Candidate {
  if (!isInitialSourceContinuationReceipt(value))
    throw new Error('initial source continuation: receipt fields are invalid');
  const receipt = value;
  serializeInitialSourceContinuationReceipt(receipt);
  requireInitial(
    receipt.schema === 'InitialSourceContinuationReceipt/v1' &&
      digestPattern.test(receipt.continuation_id) &&
      digestPattern.test(receipt.request_digest) &&
      receipt.request_digest === canonicalJsonDigest(receipt.request) &&
      receipt.rights_granted === false &&
      receipt.accepted_result === false &&
      receipt.runtime_acceptance === false &&
      receipt.status === 'initial_request_ready' &&
      receipt.prior_journal.completed.length === 0 &&
      receipt.prior_journal.research_wave_exposure === undefined &&
      receipt.successor_journal.completed.length === 0 &&
      receipt.successor_journal.research_wave_exposure === undefined &&
      receipt.successor_journal.items.length === 1 &&
      receipt.successor_journal.items[0]!.issue_id === null &&
      receipt.successor_journal.items[0]!.observation === null &&
      receipt.successor_journal.items[0]!.host_reservation === undefined &&
      receipt.successor_journal.items[0]!.request.action_id === receipt.request.currentInitialRequest.action_id &&
      receipt.successor_work.execution.run_id === receipt.prior_work.execution.run_id &&
      receipt.successor_work.binding.config_digest === receipt.prior_work.binding.config_digest &&
      receipt.successor_work.binding.scope_contract_digest === receipt.prior_work.binding.scope_contract_digest &&
      receipt.successor_work.binding.acceptance_manifest_digest ===
        receipt.prior_work.binding.acceptance_manifest_digest &&
      receipt.successor_work.binding.work_source_revision === receipt.request.currentSourceScope.digest &&
      receipt.successor_work.binding.runtime_code_digest === receipt.request.currentRuntimeCodeDigest &&
      receipt.successor_work.lifecycle.references.some(
        (reference) =>
          canonicalJsonDigest(reference) === canonicalJsonDigest(receipt.request.sourceAuthorizationReference),
      ),
    'receipt changes the original run/contracts/permission or contains an issued action',
  );

  const request = receipt.request,
    original = receipt.prior_work,
    successor = receipt.successor_work,
    priorLedger = receipt.prior_ledger,
    successorLedger = receipt.successor_ledger,
    priorJournal = receipt.prior_journal,
    successorJournal = receipt.successor_journal,
    oldTicket = priorLedger.tickets.find((entry) => entry.ticket_id === original.lease?.ticket_id),
    oldClaims = priorLedger.claims.filter(
      (entry) => entry.ticket_id === oldTicket?.ticket_id && entry.status === 'active',
    ),
    successorOldTicket = successorLedger.tickets.find((entry) => entry.ticket_id === oldTicket?.ticket_id),
    newTicket = successorLedger.tickets.find((entry) => entry.ticket_id === successor.lease?.ticket_id),
    newClaims = successorLedger.claims.filter(
      (entry) => entry.ticket_id === newTicket?.ticket_id && entry.status === 'active',
    ),
    rebind = successorLedger.rebinds[priorLedger.rebinds.length],
    changed =
      priorJournal.source_scope && compareScopedSourceSnapshots(priorJournal.source_scope, request.currentSourceScope),
    intakeReferences = original.artifacts.filter(
      (entry) =>
        entry.artifact_id === 'local-session-intake' &&
        entry.schema === 'VidaLocalSessionIntake/v1' &&
        entry.stage_id === 'intake',
    ),
    sourcePermissions = original.lifecycle.references.filter(
      (reference) =>
        reference.kind === 'execution_approval' &&
        reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
        reference.disposition === 'current' &&
        reference.decision === 'approved',
    );

  requireInitial(
    sameInitialContinuationValue(request.identity, {
      repository_id: original.binding.repository_id,
      project_ids: original.binding.project_ids,
      integrations_digest: original.binding.integrations_digest,
      work_id: original.binding.lifecycle_work_id,
    }) &&
      request.attempt === priorJournal.attempt &&
      request.nativeSessionHandle === original.lease?.thread_id &&
      request.expectedWork.revision === receipt.prior_work_version.revision &&
      sameInitialContinuationValue(request.expectedWork, receipt.prior_work_version) &&
      sameInitialContinuationValue(request.expectedLedger, receipt.prior_ledger_version) &&
      sameInitialContinuationValue(request.expectedJournal, receipt.prior_journal_version) &&
      original.revision === receipt.prior_work_version.revision &&
      canonicalJsonDigest(original) === receipt.prior_work_version.digest &&
      priorLedger.revision === receipt.prior_ledger_version.revision &&
      coordinationLedgerDigest(priorLedger) === receipt.prior_ledger_version.digest &&
      priorJournal.workspace_id === original.workspace_id &&
      priorJournal.work_id === request.identity.work_id &&
      priorJournal.run_id === original.execution.run_id &&
      canonicalJsonDigest(priorJournal) === receipt.prior_journal_version.digest &&
      receipt.work_version.revision === receipt.prior_work_version.revision + 1 &&
      successor.revision === receipt.work_version.revision &&
      successor.lifecycle.revision === successor.revision &&
      canonicalJsonDigest(successor) === receipt.work_version.digest &&
      receipt.ledger_version.revision === receipt.prior_ledger_version.revision + 1 &&
      successorLedger.revision === receipt.ledger_version.revision &&
      coordinationLedgerDigest(successorLedger) === receipt.ledger_version.digest &&
      receipt.journal_version.revision === receipt.prior_journal_version.revision + 1 &&
      canonicalJsonDigest(successorJournal) === receipt.journal_version.digest &&
      successor.workspace_id === original.workspace_id &&
      sameInitialContinuationValue(successor.binding, {
        ...original.binding,
        work_source_revision: request.currentSourceScope.digest,
        runtime_code_digest: request.currentRuntimeCodeDigest,
        runtime_source_revision: request.currentRuntimeCodeDigest,
      }) &&
      successor.binding.config_digest === original.binding.config_digest &&
      successor.binding.scope_contract_digest === original.binding.scope_contract_digest &&
      successor.binding.acceptance_manifest_digest === original.binding.acceptance_manifest_digest &&
      sameInitialContinuationValue(successor.contracts, original.contracts) &&
      sameInitialContinuationValue(successor.artifacts, original.artifacts) &&
      sameInitialContinuationValue(successor.lifecycle.config_binding, {
        ...original.lifecycle.config_binding,
        runtime_code_digest: request.currentRuntimeCodeDigest,
      }) &&
      sameInitialContinuationValue(successor.lifecycle.references, original.lifecycle.references) &&
      successor.lifecycle.source_revision === request.currentSourceScope.digest &&
      sameInitialContinuationValue(
        {
          ...successor.lifecycle,
          revision: original.lifecycle.revision,
          source_revision: original.lifecycle.source_revision,
          config_binding: original.lifecycle.config_binding,
        },
        original.lifecycle,
      ) &&
      successor.execution.status === original.execution.status &&
      successor.execution.phase === original.execution.phase &&
      successor.execution.run_id === original.execution.run_id &&
      successor.execution.input_digest === original.execution.input_digest &&
      sameInitialContinuationValue(successor.execution.assignment_attempts, original.execution.assignment_attempts) &&
      priorJournal.completed.length === 0 &&
      priorJournal.items.length === 1 &&
      priorJournal.items[0]!.issue_id === null &&
      priorJournal.items[0]!.observation === null &&
      priorJournal.items[0]!.host_reservation === undefined &&
      canonicalJsonDigest(parseSessionBridgeRequest(priorJournal.items[0]!.request)) ===
        canonicalJsonDigest(parseSessionBridgeRequest(request.priorEngineSnapshot.requests[0]!)) &&
      successorJournal.workspace_id === priorJournal.workspace_id &&
      successorJournal.work_id === priorJournal.work_id &&
      successorJournal.attempt === priorJournal.attempt &&
      successorJournal.run_id === priorJournal.run_id &&
      successorJournal.step_id === 'wave-0' &&
      successorJournal.completed.length === 0 &&
      successorJournal.items.length === 1 &&
      sameInitialContinuationValue(successorJournal.source_scope, request.currentSourceScope) &&
      sameInitialContinuationValue(successorJournal.items[0]!.request, request.currentInitialRequest) &&
      successorJournal.items[0]!.issue_id === null &&
      successorJournal.items[0]!.observation === null &&
      successorJournal.items[0]!.host_reservation === undefined &&
      request.currentInitialRequest.action_id !== priorJournal.items[0]!.request.action_id &&
      request.currentInitialRequest.run_id === original.execution.run_id &&
      request.currentInitialRequest.config_digest === original.binding.config_digest &&
      request.currentInitialRequest.scope_digest === request.currentSourceScope.digest &&
      request.currentInitialRequest.wave_index === 0 &&
      Boolean(
        changed &&
        changed.length > 0 &&
        changed.length === request.authorizedSourceChanges.length &&
        changed.every(
          (change) =>
            original.lifecycle.scope.documentation_paths.includes(change.path) &&
            sameInitialContinuationValue(
              request.authorizedSourceChanges.find((entry) => entry.path === change.path),
              change,
            ),
        ),
      ) &&
      intakeReferences.length === 1 &&
      sourcePermissions.length === 1 &&
      sameInitialContinuationValue(request.sourceAuthorizationReference, sourcePermissions[0]) &&
      request.sourceAuthorizationSha256 === request.sourceAuthorizationReference.sha256 &&
      oldTicket !== undefined &&
      oldTicket.status === 'active' &&
      oldTicket.thread_id === request.nativeSessionHandle &&
      oldTicket.source_revision === original.binding.work_source_revision &&
      oldTicket.generation === priorLedger.open_generation &&
      oldTicket.expires_at !== null &&
      oldClaims.length === 1 &&
      oldClaims[0]!.thread_id === request.nativeSessionHandle &&
      oldClaims[0]!.lease_expires_at === oldTicket.expires_at &&
      newTicket !== undefined &&
      newTicket.status === 'active' &&
      newTicket.thread_id === request.nativeSessionHandle &&
      newTicket.source_revision === request.currentSourceScope.digest &&
      newTicket.expires_at !== null &&
      oldTicket.expires_at !== null &&
      Date.parse(oldTicket.expires_at) <= Date.parse(newTicket.created_at) &&
      newTicket.ticket_id === successor.lease?.ticket_id &&
      newTicket.generation === successor.lease?.generation &&
      newClaims.length === 1 &&
      newClaims[0]!.ticket_id === newTicket.ticket_id &&
      newClaims[0]!.lease_expires_at === newTicket.expires_at &&
      successorOldTicket?.status === 'read_only' &&
      oldClaims.every(
        (claim) => successorLedger.claims.find((entry) => entry.claim_id === claim.claim_id)?.status === 'recovered',
      ) &&
      Boolean(
        rebind &&
        rebind.schema === 'CoordinationScopeRebind/v1' &&
        rebind.previous_ticket_id === oldTicket.ticket_id &&
        rebind.previous_source_revision === oldTicket.source_revision &&
        rebind.ticket_id === newTicket.ticket_id &&
        rebind.source_revision === request.currentSourceScope.digest &&
        rebind.work_id === request.identity.work_id &&
        rebind.thread_id === request.nativeSessionHandle &&
        rebind.from_ledger_revision === priorLedger.revision &&
        rebind.to_ledger_revision === successorLedger.revision,
      ) &&
      priorLedger.open_generation === successorLedger.open_generation &&
      !priorLedger.claims.some(
        (claim) =>
          claim.status === 'active' &&
          claim.ticket_id !== oldTicket.ticket_id &&
          claim.resources.some((resource) => oldTicket.exclusive_resources.includes(resource)),
      ) &&
      !priorLedger.tickets.some(
        (ticket) =>
          ticket.status === 'queued' &&
          ticket.exclusive_resources.some((resource) => oldTicket.exclusive_resources.includes(resource)),
      ) &&
      successorLedger.next_sequence === priorLedger.next_sequence + 1 &&
      successorLedger.tickets.length === priorLedger.tickets.length + 1 &&
      successorLedger.claims.length === priorLedger.claims.length + 1 &&
      successorLedger.rebinds.length === priorLedger.rebinds.length + 1,
    'receipt does not preserve the full same-attempt Work, contract, authorization, lease, journal and coordination lineage',
  );

  return receipt;
}
