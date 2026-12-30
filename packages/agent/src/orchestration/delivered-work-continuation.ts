import { sameCoordinationStrings } from '../contracts/envelopes.js';
import {
  canonicalJsonImageWithNodeLimit,
  MAX_CANONICAL_NODES,
  type CanonicalJsonValue,
} from '../contracts/canonical-json-core.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { isRecord as isObjectRecord } from '../contracts/forward-controller-values.js';
import {
  assertLoadedRuntimeConfig,
  runtimeConfigDigest,
  type AgentRuntimeConfig,
  type WorkItemSelection,
} from '../config/runtime-config.js';
import type { HostStateSnapshot, StateVersion, WorkIdentity, WorkState } from '../host-state-types.js';
import type { CoordinationLedger } from '../contracts/envelopes.js';
import {
  parseSessionBridgeRequest,
  buildSessionBridgeRequest,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import { configuredContextForStage } from './configured-context.js';
import { type SessionBridgeSnapshot } from './mastra-session-bridge.js';
import {
  parseScopedSourceSnapshot,
  validPersistedScopeBytes,
  type ScopedSourceChange,
  type ScopedSourceEntry,
  type ScopedSourceSnapshot,
} from './scoped-source-snapshot.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { sessionActionsForWave, type SessionHandoffContext } from './session-handoff.js';
import { compileDevelopmentWorkflow, type WorkflowLifecycleRisk } from './workflow-plan.js';
import type {
  DeliveredWorkContinuationAuthorization,
  DeliveredWorkContinuationRequest,
} from './mastra-session-ledger.js';
import { checkedMaintenanceFence, type MaintenanceFence } from './maintenance-fence.js';
import { HostStateError } from './host-state-error.js';
import {
  hasExactKeys,
  isBooleanValue,
  isNumberValue,
  isObjectValue,
  isStringValue,
} from '../contracts/predicate-primitives.js';

export type {
  DeliveredWorkContinuationAuthorization,
  DeliveredWorkContinuationRequest,
} from './mastra-session-ledger.js';

import { SHA256_HEX, hasPositiveStateVersionFields } from '../contracts/check-primitives.js';

interface RuntimeConfigDeliveryTransition {
  readonly schema: 'RuntimeConfigDeliveryTransition/v1';
  readonly operation_path: string;
  readonly operation_sha256: string;
  readonly operation_plan_digest: string;
  readonly request_id: string;
  readonly request_digest: string;
  readonly report_digest: string;
  readonly source_snapshot_digest: string;
  readonly target_config_digest: string;
  readonly target_yaml_sha256: string;
  readonly receipt_path: string;
  readonly receipt_sha256: string;
  readonly fence: MaintenanceFence;
  readonly native_self_attestation_digest: string;
  readonly runtime_accepted: false;
}

/** Output from the Source-owned repair-transition inspection. It carries no Host rights. */
export interface ClosedConfigTransitionProof {
  readonly status: 'closed_config_transition_proven';
  readonly operation_id: string;
  readonly baseline_config_digest: string;
  readonly transition: RuntimeConfigDeliveryTransition;
  readonly transition_digest: string;
  readonly caller_owner_cas_required: true;
  readonly runtime_accepted: false;
  readonly writes_host_state: false;
}

/** Exact normal config operation and native endpoint references; never a delivery fence. */
export interface ConfiguredRuntimeEndpointTransition {
  readonly schema: 'ConfiguredRuntimeEndpointTransition/v1';
  readonly workspace_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly operation_path: string;
  readonly operation_sha256: string;
  readonly operation_plan_digest: string;
  readonly operation_release_digest: string;
  readonly target_config_digest: string;
  readonly target_schema_digest: string;
  readonly target_yaml_sha256: string;
  readonly receipt_path: string;
  readonly receipt_sha256: string;
  readonly prior_runtime_code_digest: string;
  readonly target_runtime_code_digest: string;
  readonly parent_manifest_digest: string;
  readonly successor_manifest_digest: string;
  readonly parent_manifest_ref: string;
  readonly successor_manifest_ref: string;
  readonly system_update_operation_id: string;
  readonly system_update_ref: string;
  readonly system_update_sha256: string;
  readonly source_correction_ref: string;
  readonly source_correction_sha256: string;
  readonly native_self_attestation_digest: string;
  readonly original_intake_ref: string;
  readonly original_intake_sha256: string;
  readonly runtime_accepted: false;
}

export interface ClosedConfigRebindProof extends Omit<ClosedConfigTransitionProof, 'status' | 'transition'> {
  readonly status: 'closed_config_rebind_proven';
  readonly transition: ConfiguredRuntimeEndpointTransition;
}

export type DeliveredContinuationProof = ClosedConfigTransitionProof | ClosedConfigRebindProof;

export interface ConfiguredFrontierContinuationAction {
  readonly schema: 'DeliveredWorkContinuationAction/v1';
  readonly kind: 'configured_frontier';
  readonly workflow_id: string;
  readonly run_id: string;
  readonly step_id: string;
  readonly engine_snapshot_digest: string;
  readonly source_scope_digest: string;
  readonly target_config_digest: string;
  readonly request: SessionBridgeRequest;
}

/** A historical result is reviewed from its retained Host receipt; its old issue is never replayed. */
export interface HistoricalTerminalReviewAction {
  readonly schema: 'DeliveredWorkContinuationAction/v1';
  readonly kind: 'historical_terminal_review';
  readonly workflow_id: string;
  readonly source_scope_digest: string;
  readonly target_config_digest: string;
  readonly capture: {
    readonly action_id: string;
    readonly issue_id: string;
    readonly receipt_digest: string;
    readonly body_sha256: string;
    readonly body_ref: string;
  };
  readonly original_request_pointer: string;
  /** A current-config Core review request. It is a new action and never replays synthesis. */
  readonly request: SessionBridgeRequest;
}

export type DeliveredWorkContinuationAction = ConfiguredFrontierContinuationAction | HistoricalTerminalReviewAction;

export interface DeliveredWorkContinuationVerifier {
  readonly principal: string;
  readonly verify: (
    request: DeliveredWorkContinuationRequest,
    state: HostStateSnapshot,
  ) => DeliveredWorkContinuationAuthorization | null | Promise<DeliveredWorkContinuationAuthorization | null>;
}

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const pathPattern = /^[^\\\0\r\n]+$/;

function requireContinuation(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`delivered work continuation: ${message}`);
}

type FrontierOwner = {
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly identity: WorkIdentity;
  readonly nativeSessionHandle: string;
};

type FrontierTicket = CoordinationLedger['tickets'][number];

type FrontierOperation = CoordinationLedger['operations'][number];

const releaseDenial = 'configured frontier original release, resources or FIFO changed; denied without any CAS write';

function latestOwnerTicket({ work, ledger, identity, nativeSessionHandle }: FrontierOwner) {
  let latest: FrontierTicket | undefined;
  let tied = false;

  for (const ticket of ledger.tickets) {
    if (
      ticket.work_id !== identity.work_id ||
      ticket.thread_id !== nativeSessionHandle ||
      ticket.source_revision !== work.binding.work_source_revision
    )
      continue;

    if (!latest || ticket.sequence > latest.sequence) {
      latest = ticket;
      tied = false;
    } else if (ticket.sequence === latest.sequence) tied = true;
  }

  requireContinuation(latest !== undefined && !tied && Number.isSafeInteger(latest.sequence), releaseDenial);

  return latest;
}

function matchesReleasedTicket(ticket: FrontierTicket, identity: WorkIdentity, resources: readonly string[]) {
  return (
    ticket.schema === 'CoordinationTicket/v1' &&
    ticket.status === 'released' &&
    ticket.repository_id === identity.repository_id &&
    canonicalJsonDigest(ticket.project_ids) === canonicalJsonDigest(identity.project_ids) &&
    ticket.integrations_digest === identity.integrations_digest &&
    ticket.expires_at === null &&
    ticket.active_resources.length === 0 &&
    ticket.blocked_resources.length === 0 &&
    sameCoordinationStrings(ticket.exclusive_resources, resources)
  );
}

function releasedOwnerClaim(
  { ledger, identity, nativeSessionHandle }: FrontierOwner,
  ticket: FrontierTicket,
  resources: readonly string[],
) {
  const claims = ledger.claims.filter((claim) => claim.ticket_id === ticket.ticket_id);
  const claim = claims[0];
  requireContinuation(claim !== undefined && claims.length === 1, releaseDenial);
  requireContinuation(
    ticket.claim_ids.length === 1 &&
      ticket.claim_ids[0] === claim.claim_id &&
      claim.schema === 'WorkstreamClaim/v1' &&
      claim.status === 'released' &&
      claim.generation === ticket.generation &&
      claim.work_id === identity.work_id &&
      claim.thread_id === nativeSessionHandle &&
      sameCoordinationStrings(claim.resources, resources),
    releaseDenial,
  );

  return claim;
}

function hasReleaseAttribution(release: FrontierOperation) {
  return (
    isStringValue(release.operation_id) &&
    release.operation_id.length > 0 &&
    Array.from(release.operation_id).length <= 2048 &&
    isStringValue(release.decided_by) &&
    release.decided_by.trim().length > 0 &&
    isStringValue(release.created_at) &&
    Number.isFinite(Date.parse(release.created_at)) &&
    isStringValue(release.decision_pointer) &&
    release.decision_pointer.trim().length > 0
  );
}

function requireReleaseInterval(release: FrontierOperation, ledger: CoordinationLedger, ticket: FrontierTicket) {
  const releaseToLedgerRevision = release.to_ledger_revision;
  requireContinuation(
    isNumberValue(release.from_ledger_revision) &&
      Number.isSafeInteger(release.from_ledger_revision) &&
      release.from_ledger_revision >= 1 &&
      isNumberValue(releaseToLedgerRevision) &&
      Number.isSafeInteger(releaseToLedgerRevision) &&
      releaseToLedgerRevision === release.from_ledger_revision + 1 &&
      releaseToLedgerRevision <= ledger.revision,
    releaseDenial,
  );
  requireFinalRelease(ledger, ticket, release, releaseToLedgerRevision);
}

function requireFinalRelease(
  ledger: CoordinationLedger,
  ticket: FrontierTicket,
  release: FrontierOperation,
  releaseToLedgerRevision: number,
) {
  let matches = 0;

  for (const operation of ledger.operations) {
    if (operation.operation_id === release.operation_id) matches++;

    if (operation.ticket_id === ticket.ticket_id)
      requireContinuation(
        isNumberValue(operation.to_ledger_revision) && operation.to_ledger_revision <= releaseToLedgerRevision,
        releaseDenial,
      );
  }

  requireContinuation(matches === 1, releaseDenial);
}

function originalOwnerRelease(
  { ledger, identity, nativeSessionHandle, work }: FrontierOwner,
  ticket: FrontierTicket,
  resources: readonly string[],
) {
  const releases = ledger.operations.filter(
    (operation) => operation.ticket_id === ticket.ticket_id && operation.kind === 'release',
  );

  const release = releases[0];
  requireContinuation(releases.length === 1 && release !== undefined, releaseDenial);
  requireContinuation(
    release.schema === 'CoordinationOperation/v1' &&
      hasReleaseAttribution(release) &&
      release.work_id === identity.work_id &&
      release.thread_id === nativeSessionHandle &&
      release.source_revision === work.binding.work_source_revision &&
      Array.isArray(release.resources) &&
      sameCoordinationStrings(release.resources, resources),
    releaseDenial,
  );
  requireReleaseInterval(release, ledger, ticket);

  return release;
}

/** Current CAS is independent from the recorded original owner disposition. */
export function validateConfiguredFrontierOwnerRelease(input: FrontierOwner) {
  const { work, ledger, identity } = input;

  const resources = [
    `execution:${identity.work_id}`,
    ...work.binding.implementation_paths.map((path) => `file:${path}`),
  ].sort();

  const ticket = latestOwnerTicket(input);
  requireContinuation(
    resources.length === new Set(resources).size &&
      resources.every((resource) => work.binding.allowed_resources.includes(resource)) &&
      matchesReleasedTicket(ticket, identity, resources),
    releaseDenial,
  );
  const claim = releasedOwnerClaim(input, ticket, resources);
  const release = originalOwnerRelease(input, ticket, resources);
  requireContinuation(
    !ledger.tickets.some(
      (other) =>
        other.ticket_id !== ticket.ticket_id &&
        ['active', 'queued', 'ready_for_handoff', 'blocked'].includes(other.status) &&
        other.exclusive_resources.some((resource) => resources.includes(resource)),
    ),
    releaseDenial,
  );

  return { ticket, claim, release, resources };
}

/** Scope maintenance is not a grant: implementation, documentation and evidence stay distinct. */
export function validateContinuationSourceChangePaths(work: WorkState, changes: readonly ScopedSourceChange[]): void {
  const allowed = new Set(work.lifecycle.scope.allowed_paths),
    implementation = work.binding.implementation_paths,
    documentation = work.lifecycle.scope.documentation_paths ?? [];

  requireContinuation(
    implementation.every((relative) => allowed.has(relative)) &&
      documentation.every((relative) => allowed.has(relative)),
    'continuation mutation paths differ from the accepted scope',
  );
  const maintained = new Set([...implementation, ...documentation]);
  requireContinuation(
    changes.every((change) => maintained.has(change.path)),
    'continuation Source changes are outside accepted implementation or documentation paths',
  );
}

type CanonicalContinuationJson =
  | string
  | number
  | boolean
  | null
  | readonly CanonicalContinuationJson[]
  | { readonly [key: string]: CanonicalContinuationJson };

function canonicalContinuationJson(value: CanonicalJsonValue): CanonicalContinuationJson {
  if (Array.isArray(value)) return value.map((item) => canonicalContinuationJson(item));

  if (value === null || isStringValue(value) || isNumberValue(value) || isBooleanValue(value)) return value;

  if (isObjectValue(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, item]): [string, CanonicalContinuationJson] => [
        key,
        canonicalContinuationJson(item),
      ]),
    );

  throw new Error('continuation data is not a canonical JSON image');
}

// Boundary: raw validator input (unknown); canonicalized before shape validation.
function captureContinuationData(value: unknown) {
  return canonicalContinuationJson(canonicalJsonImageWithNodeLimit(value, 0, MAX_CANONICAL_NODES).image);
}

// Boundary: raw record field (unknown); validated by this parser.
function parseVersion(value: unknown): StateVersion | null {
  if (!hasExactKeys(value, ['revision', 'digest'])) return null;

  const fields = { revision: value.revision, digest: value.digest };

  return hasPositiveStateVersionFields(fields) ? fields : null;
}

// Boundary: raw record field (unknown); validated by this parser.
function parseDigest(value: unknown): string | null {
  return isStringValue(value) && SHA256_HEX.test(value) ? value : null;
}

// Boundary: raw record field (unknown); validated by this parser.
function parseIdentifier(value: unknown, domain: 'endpoint' | 'work' = 'endpoint'): string | null {
  if (!isStringValue(value)) return null;

  return (domain === 'work' ? value.length > 0 : identifierPattern.test(value)) ? value : null;
}

// Boundary: raw record field (unknown); validated by this parser.
function parseIdentifiers(value: unknown, domain: 'endpoint' | 'work'): readonly string[] | null {
  if (!Array.isArray(value) || value.length === 0 || (domain === 'endpoint' && value.length > 64)) return null;
  const identifiers: string[] = [];

  for (const candidate of value) {
    const identifier = parseIdentifier(candidate, domain),
      previous = identifiers.at(-1);

    if (identifier === null || (previous !== undefined && previous >= identifier)) return null;
    identifiers.push(identifier);
  }

  return identifiers;
}

// Boundary: raw record field (unknown); validated by this parser.
function parsePath(value: unknown): string | null {
  return isStringValue(value) && pathPattern.test(value) ? value : null;
}

function parseRelativePath(path: string | null): string | null {
  if (path === null || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;

  return path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..') ? path : null;
}

// Boundary: raw record field (unknown); validated by this parser.
function parseRelativeReference(value: unknown): string | null {
  const path = parseRelativePath(parsePath(value));

  return path !== null && path.length <= 512 && !/\p{Cc}/u.test(path) ? path : null;
}

// Boundary: raw record field (unknown); validated by this parser.
function parseContinuationScope(value: unknown): ScopedSourceSnapshot | null {
  try {
    return parseScopedSourceSnapshot(value);
  } catch {
    return null;
  }
}

function validScope(value: ScopedSourceSnapshot | null | undefined): value is ScopedSourceSnapshot {
  return parseContinuationScope(value) !== null;
}

// Boundary: raw record field (unknown); validated by this parser.
function parseScopedSourceEntry(value: unknown, path: string): ScopedSourceEntry | null {
  if (!hasExactKeys(value, ['path', 'exists', 'bytes', 'sha256'])) return null;

  if (value.path !== path) return null;

  if (value.exists === false && value.bytes === null && value.sha256 === null)
    return { path, exists: false, bytes: null, sha256: null };

  const bytes = value.bytes,
    sha256 = parseDigest(value.sha256);

  if (value.exists !== true || !validPersistedScopeBytes(bytes) || sha256 === null) return null;

  return { path, exists: true, bytes, sha256 };
}

function sourceChangeKind(before: ScopedSourceEntry, after: ScopedSourceEntry): ScopedSourceChange['kind'] | null {
  if (!before.exists) return after.exists ? 'appeared' : null;

  if (!after.exists) return 'disappeared';

  return before.bytes !== after.bytes || before.sha256 !== after.sha256 ? 'changed' : null;
}

// Boundary: raw canonical change data; validated by this parser (feeds hasExactKeys).
function parseScopedSourceChange(value: unknown): ScopedSourceChange | null {
  if (!hasExactKeys(value, ['path', 'kind', 'before', 'after'])) return null;

  const path = parseRelativePath(parsePath(value.path));

  if (path === null) return null;

  const before = parseScopedSourceEntry(value.before, path),
    after = parseScopedSourceEntry(value.after, path);

  if (before === null || after === null) return null;

  const kind = sourceChangeKind(before, after);

  return kind !== null && kind === value.kind ? { path, kind, before, after } : null;
}

// Boundary: mixed callers — typed bridge changes (validateCurrentSourceScopeBridge)
// and raw request field (validateDeliveredWorkContinuationRequest); re-validated here.
function parseScopedSourceChanges(value: unknown): readonly ScopedSourceChange[] | null {
  if (!Array.isArray(value)) return null;

  const changes: ScopedSourceChange[] = [],
    paths = new Set<string>();

  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return null;

    const candidate: unknown = descriptor.value;
    const change = parseScopedSourceChange(captureContinuationData(candidate));

    if (change === null || paths.has(change.path)) return null;
    paths.add(change.path);
    changes.push(change);
  }

  return changes;
}

// Boundary: raw record field (unknown); validated by this parser.
function parseWorkIdentity(value: unknown): WorkIdentity | null {
  if (!hasExactKeys(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id'])) return null;

  const repositoryId = parseIdentifier(value.repository_id, 'work'),
    projectIds = parseIdentifiers(value.project_ids, 'work'),
    integrationsDigest = parseDigest(value.integrations_digest),
    workId = parseIdentifier(value.work_id, 'work');

  if (repositoryId === null || projectIds === null || integrationsDigest === null || workId === null) return null;

  return {
    repository_id: repositoryId,
    project_ids: projectIds,
    integrations_digest: integrationsDigest,
    work_id: workId,
  };
}

/**
 * Bridge an original task scope to the exact current bytes only when every
 * changed entry is present in the accepted Source transition's before/after
 * change set. Unchanged entries must remain byte-identical. This carries no
 * Source or Runtime rights; HostState still performs the owner/CAS transition.
 */
export function validateCurrentSourceScopeBridge(input: {
  readonly original: ScopedSourceSnapshot;
  readonly current: ScopedSourceSnapshot;
  readonly authorizedChanges: readonly ScopedSourceChange[];
}): ScopedSourceSnapshot {
  requireContinuation(
    validScope(input.original) && validScope(input.current) && Array.isArray(input.authorizedChanges),
    'original, current or authorized Source scope is invalid',
  );
  const authorized = parseScopedSourceChanges(input.authorizedChanges);
  requireContinuation(authorized !== null, 'authorized Source change is invalid or duplicated');

  const changes = compareScopedSourceSnapshots(input.original, input.current),
    authorizedByPath = new Map(authorized.map((change) => [change.path, change]));

  requireContinuation(
    authorizedByPath.size === changes.length &&
      changes.every((change) => {
        const sourceChange = authorizedByPath.get(change.path);

        return sourceChange !== undefined && canonicalJsonDigest(sourceChange) === canonicalJsonDigest(change);
      }),
    'current task Source changed outside the accepted beforeimage bridge',
  );

  return input.current;
}

const invalidTransitionBinding = 'closed Source transition binding is invalid';

function requiredProofField(error: string) {
  return <T>(value: T | null): T => {
    requireContinuation(value !== null, error);

    return value;
  };
}

const transitionField = requiredProofField(invalidTransitionBinding);

// Keep the public projection independent of the input's property order.
function releasedTransitionFence(fence: MaintenanceFence): MaintenanceFence {
  requireContinuation(fence.status === 'released', invalidTransitionBinding);
  const { schema, workspace_id, revision, generation, status, binding, token_digest } = fence;

  const { project_ids, operation_id, manifest_digest, request_digest, bindings_digest, closure_digest, bundle_digest } =
    binding;

  return {
    schema,
    workspace_id,
    revision,
    generation,
    status,
    binding: {
      schema: binding.schema,
      project_ids,
      operation_id,
      manifest_digest,
      request_digest,
      bindings_digest,
      closure_digest,
      bundle_digest,
    },
    token_digest,
  };
}

// Boundary: raw transition record field (unknown); validated by this parser.
function validateTransition(value: unknown): RuntimeConfigDeliveryTransition {
  const keys = [
    'schema',
    'operation_path',
    'operation_sha256',
    'operation_plan_digest',
    'request_id',
    'request_digest',
    'report_digest',
    'source_snapshot_digest',
    'target_config_digest',
    'target_yaml_sha256',
    'receipt_path',
    'receipt_sha256',
    'fence',
    'native_self_attestation_digest',
    'runtime_accepted',
  ];

  requireContinuation(hasExactKeys(value, keys), 'closed Source transition fields are invalid');

  const transition = value,
    fenceValue = transition.fence;

  requireContinuation(
    hasExactKeys(fenceValue, ['schema', 'workspace_id', 'revision', 'generation', 'status', 'binding', 'token_digest']),
    invalidTransitionBinding,
  );
  const bindingValue = fenceValue.binding;
  requireContinuation(
    hasExactKeys(bindingValue, [
      'schema',
      'project_ids',
      'operation_id',
      'manifest_digest',
      'request_digest',
      'bindings_digest',
      'closure_digest',
      'bundle_digest',
    ]),
    invalidTransitionBinding,
  );

  // captureContinuationData already copied every nested value and rejected sparse arrays.
  let fence: MaintenanceFence;

  try {
    fence = checkedMaintenanceFence(fenceValue);
  } catch (error) {
    if (!(error instanceof HostStateError)) throw error;
    requireContinuation(false, invalidTransitionBinding);
  }

  requireContinuation(
    transition.schema === 'RuntimeConfigDeliveryTransition/v1' && transition.runtime_accepted === false,
    invalidTransitionBinding,
  );

  return {
    schema: 'RuntimeConfigDeliveryTransition/v1',
    operation_path: transitionField(parsePath(transition.operation_path)),
    operation_sha256: transitionField(parseDigest(transition.operation_sha256)),
    operation_plan_digest: transitionField(parseDigest(transition.operation_plan_digest)),
    request_id: transitionField(parseIdentifier(transition.request_id)),
    request_digest: transitionField(parseDigest(transition.request_digest)),
    report_digest: transitionField(parseDigest(transition.report_digest)),
    source_snapshot_digest: transitionField(parseDigest(transition.source_snapshot_digest)),
    target_config_digest: transitionField(parseDigest(transition.target_config_digest)),
    target_yaml_sha256: transitionField(parseDigest(transition.target_yaml_sha256)),
    receipt_path: transitionField(parsePath(transition.receipt_path)),
    receipt_sha256: transitionField(parseDigest(transition.receipt_sha256)),
    fence: releasedTransitionFence(fence),
    native_self_attestation_digest: transitionField(parseDigest(transition.native_self_attestation_digest)),
    runtime_accepted: false,
  };
}

const closedProofKeys = [
  'status',
  'operation_id',
  'baseline_config_digest',
  'transition',
  'transition_digest',
  'caller_owner_cas_required',
  'runtime_accepted',
  'writes_host_state',
];

// Boundary: raw proof value from callers (decoded receipts/snapshots); validated here.
export function validateClosedConfigTransitionProof(value: unknown): ClosedConfigTransitionProof {
  const captured = captureContinuationData(value);
  requireContinuation(hasExactKeys(captured, closedProofKeys), 'Source transition proof fields are invalid');

  const proof = captured,
    operationId = parseIdentifier(proof.operation_id),
    baselineConfigDigest = parseDigest(proof.baseline_config_digest),
    transitionDigest = parseDigest(proof.transition_digest),
    transition = validateTransition(proof.transition);

  requireContinuation(
    proof.status === 'closed_config_transition_proven' &&
      operationId !== null &&
      operationId === transition.fence.binding.operation_id &&
      baselineConfigDigest !== null &&
      transitionDigest !== null &&
      transitionDigest === canonicalJsonDigest(transition) &&
      proof.caller_owner_cas_required === true &&
      proof.runtime_accepted === false &&
      proof.writes_host_state === false,
    'Source transition proof is not a closed current transition',
  );

  return {
    status: 'closed_config_transition_proven',
    operation_id: operationId,
    baseline_config_digest: baselineConfigDigest,
    transition,
    transition_digest: transitionDigest,
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  };
}

const invalidEndpointBinding = 'normal config operation or runtime endpoints are invalid';

const endpointField = requiredProofField(invalidEndpointBinding);

// Boundary: raw proof value from callers (decoded receipts/snapshots); validated here.
export function validateClosedConfigRebindProof(value: unknown): ClosedConfigRebindProof {
  const captured = captureContinuationData(value);
  requireContinuation(hasExactKeys(captured, closedProofKeys), 'normal config proof fields are invalid');
  const proof = captured;

  const hashes = [
    'operation_sha256',
    'operation_plan_digest',
    'operation_release_digest',
    'target_config_digest',
    'target_schema_digest',
    'target_yaml_sha256',
    'receipt_sha256',
    'prior_runtime_code_digest',
    'target_runtime_code_digest',
    'parent_manifest_digest',
    'successor_manifest_digest',
    'system_update_sha256',
    'source_correction_sha256',
    'native_self_attestation_digest',
    'original_intake_sha256',
  ] as const;

  const refs = [
    'operation_path',
    'receipt_path',
    'parent_manifest_ref',
    'successor_manifest_ref',
    'system_update_ref',
    'source_correction_ref',
    'original_intake_ref',
  ] as const;

  const transitionKeys = [
    'schema',
    'workspace_id',
    'repository_id',
    'project_ids',
    'system_update_operation_id',
    'runtime_accepted',
    ...hashes,
    ...refs,
  ];

  requireContinuation(hasExactKeys(proof.transition, transitionKeys), 'normal config transition fields are invalid');

  const transition = proof.transition;
  const operationId = endpointField(parseIdentifier(proof.operation_id));
  const baselineConfigDigest = endpointField(parseDigest(proof.baseline_config_digest));
  const transitionDigest = endpointField(parseDigest(proof.transition_digest));

  requireContinuation(
    proof.status === 'closed_config_rebind_proven' &&
      transitionDigest === canonicalJsonDigest(transition) &&
      proof.caller_owner_cas_required === true &&
      proof.runtime_accepted === false &&
      proof.writes_host_state === false &&
      transition.schema === 'ConfiguredRuntimeEndpointTransition/v1' &&
      transition.runtime_accepted === false,
    invalidEndpointBinding,
  );

  const parsedTransition: ConfiguredRuntimeEndpointTransition = {
    schema: 'ConfiguredRuntimeEndpointTransition/v1',
    workspace_id: endpointField(parseDigest(transition.workspace_id)),
    repository_id: endpointField(parseIdentifier(transition.repository_id)),
    project_ids: endpointField(parseIdentifiers(transition.project_ids, 'endpoint')),
    operation_path: endpointField(parseRelativeReference(transition.operation_path)),
    operation_sha256: endpointField(parseDigest(transition.operation_sha256)),
    operation_plan_digest: endpointField(parseDigest(transition.operation_plan_digest)),
    operation_release_digest: endpointField(parseDigest(transition.operation_release_digest)),
    target_config_digest: endpointField(parseDigest(transition.target_config_digest)),
    target_schema_digest: endpointField(parseDigest(transition.target_schema_digest)),
    target_yaml_sha256: endpointField(parseDigest(transition.target_yaml_sha256)),
    receipt_path: endpointField(parseRelativeReference(transition.receipt_path)),
    receipt_sha256: endpointField(parseDigest(transition.receipt_sha256)),
    prior_runtime_code_digest: endpointField(parseDigest(transition.prior_runtime_code_digest)),
    target_runtime_code_digest: endpointField(parseDigest(transition.target_runtime_code_digest)),
    parent_manifest_digest: endpointField(parseDigest(transition.parent_manifest_digest)),
    successor_manifest_digest: endpointField(parseDigest(transition.successor_manifest_digest)),
    parent_manifest_ref: endpointField(parseRelativeReference(transition.parent_manifest_ref)),
    successor_manifest_ref: endpointField(parseRelativeReference(transition.successor_manifest_ref)),
    system_update_operation_id: endpointField(parseIdentifier(transition.system_update_operation_id)),
    system_update_ref: endpointField(parseRelativeReference(transition.system_update_ref)),
    system_update_sha256: endpointField(parseDigest(transition.system_update_sha256)),
    source_correction_ref: endpointField(parseRelativeReference(transition.source_correction_ref)),
    source_correction_sha256: endpointField(parseDigest(transition.source_correction_sha256)),
    native_self_attestation_digest: endpointField(parseDigest(transition.native_self_attestation_digest)),
    original_intake_ref: endpointField(parseRelativeReference(transition.original_intake_ref)),
    original_intake_sha256: endpointField(parseDigest(transition.original_intake_sha256)),
    runtime_accepted: false,
  };

  requireContinuation(
    parsedTransition.system_update_operation_id !== operationId &&
      parsedTransition.operation_path.endsWith(`/${operationId}/runtime-config-rebind-operation.v1.json`) &&
      parsedTransition.prior_runtime_code_digest !== parsedTransition.target_runtime_code_digest &&
      baselineConfigDigest !== parsedTransition.target_config_digest,
    invalidEndpointBinding,
  );

  return {
    status: 'closed_config_rebind_proven',
    operation_id: operationId,
    baseline_config_digest: baselineConfigDigest,
    transition: parsedTransition,
    transition_digest: transitionDigest,
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  };
}

/** Read only validated proof bindings. Normal config and native update identities stay separate. */
export function deliveredContinuationProofBinding(proof: DeliveredContinuationProof) {
  if (proof.status === 'closed_config_rebind_proven')
    return {
      workspace_id: proof.transition.workspace_id,
      project_ids: proof.transition.project_ids,
      forward_operation_id: proof.transition.system_update_operation_id,
      parent_manifest_digest: proof.transition.parent_manifest_digest,
      successor_manifest_digest: proof.transition.successor_manifest_digest,
      maintenance_generation: undefined,
    };

  return {
    workspace_id: proof.transition.fence.workspace_id,
    project_ids: proof.transition.fence.binding.project_ids,
    forward_operation_id: proof.operation_id,
    parent_manifest_digest: proof.transition.fence.binding.manifest_digest,
    successor_manifest_digest: proof.transition.fence.binding.bundle_digest,
    maintenance_generation: proof.transition.fence.generation,
  };
}

// Boundary: raw action value from callers (decoded receipts/snapshots); validated here.
export function validateDeliveredWorkContinuationAction(value: unknown): DeliveredWorkContinuationAction {
  const candidate = isObjectRecord(value) ? captureContinuationData(value) : value;
  requireContinuation(isObjectRecord(candidate), 'next action must be an object');

  if (candidate.kind === 'configured_frontier') return parseFrontierAction(candidate);
  requireContinuation(candidate.kind === 'historical_terminal_review', 'next action kind is unsupported');

  return parseHistoricalReview(candidate);
}

type ActionCandidate = { readonly kind?: unknown };

function parseFrontierAction(candidate: ActionCandidate): ConfiguredFrontierContinuationAction {
  requireContinuation(
    hasExactKeys(candidate, [
      'schema',
      'kind',
      'workflow_id',
      'run_id',
      'step_id',
      'engine_snapshot_digest',
      'source_scope_digest',
      'target_config_digest',
      'request',
    ]),
    'configured frontier action fields are invalid',
  );

  const workflowId = candidate.workflow_id,
    runId = candidate.run_id,
    stepId = candidate.step_id,
    engineSnapshotDigest = parseDigest(candidate.engine_snapshot_digest),
    sourceScopeDigest = parseDigest(candidate.source_scope_digest),
    targetConfigDigest = parseDigest(candidate.target_config_digest),
    request = parseSessionBridgeRequest(candidate.request);

  requireContinuation(
    candidate.schema === 'DeliveredWorkContinuationAction/v1' &&
      isStringValue(workflowId) &&
      isStringValue(runId) &&
      isStringValue(stepId) &&
      engineSnapshotDigest !== null &&
      sourceScopeDigest !== null &&
      targetConfigDigest !== null &&
      request.workflow_id === workflowId &&
      request.run_id === runId,
    'configured frontier action binding is invalid',
  );

  return {
    schema: 'DeliveredWorkContinuationAction/v1',
    kind: 'configured_frontier',
    workflow_id: workflowId,
    run_id: runId,
    step_id: stepId,
    engine_snapshot_digest: engineSnapshotDigest,
    source_scope_digest: sourceScopeDigest,
    target_config_digest: targetConfigDigest,
    request,
  };
}

const invalidReview = 'historical terminal review action binding is invalid';

function parseHistoricalReview(candidate: ActionCandidate): HistoricalTerminalReviewAction {
  requireContinuation(
    hasExactKeys(candidate, [
      'schema',
      'kind',
      'workflow_id',
      'source_scope_digest',
      'target_config_digest',
      'capture',
      'original_request_pointer',
      'request',
    ]),
    'historical review action fields are invalid',
  );
  const captureValue = candidate.capture;
  requireContinuation(
    hasExactKeys(captureValue, ['action_id', 'issue_id', 'receipt_digest', 'body_sha256', 'body_ref']),
    invalidReview,
  );

  const workflowId = candidate.workflow_id,
    sourceScopeDigest = parseDigest(candidate.source_scope_digest),
    targetConfigDigest = parseDigest(candidate.target_config_digest),
    originalRequestPointer = candidate.original_request_pointer,
    request = parseSessionBridgeRequest(candidate.request);

  requireContinuation(
    candidate.schema === 'DeliveredWorkContinuationAction/v1' &&
      isStringValue(workflowId) &&
      sourceScopeDigest !== null &&
      targetConfigDigest !== null,
    invalidReview,
  );
  const capture = parseReviewCapture(captureValue);
  requireContinuation(
    isStringValue(originalRequestPointer) &&
      originalRequestPointer.length > 0 &&
      originalRequestPointer.length <= 2048 &&
      originalRequestPointer.trim() === originalRequestPointer &&
      !/\p{Cc}/u.test(originalRequestPointer),
    invalidReview,
  );
  requireReviewRequest(request, workflowId, targetConfigDigest, sourceScopeDigest);

  return {
    schema: 'DeliveredWorkContinuationAction/v1',
    kind: 'historical_terminal_review',
    workflow_id: workflowId,
    source_scope_digest: sourceScopeDigest,
    target_config_digest: targetConfigDigest,
    capture,
    original_request_pointer: originalRequestPointer,
    request,
  };
}

function parseReviewCapture(capture: {
  readonly action_id: unknown;
  readonly issue_id: unknown;
  readonly receipt_digest: unknown;
  readonly body_sha256: unknown;
  readonly body_ref: unknown;
}) {
  const actionId = parseDigest(capture.action_id),
    issueId = capture.issue_id,
    receiptDigest = parseDigest(capture.receipt_digest),
    bodySha256 = parseDigest(capture.body_sha256),
    bodyRef = capture.body_ref;

  requireContinuation(
    actionId !== null &&
      isStringValue(issueId) &&
      issueId.length > 0 &&
      receiptDigest !== null &&
      bodySha256 !== null &&
      isStringValue(bodyRef) &&
      pathPattern.test(bodyRef) &&
      !bodyRef.startsWith('/') &&
      !/^[A-Za-z]:/.test(bodyRef) &&
      bodyRef.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
    invalidReview,
  );

  return {
    action_id: actionId,
    issue_id: issueId,
    receipt_digest: receiptDigest,
    body_sha256: bodySha256,
    body_ref: bodyRef,
  };
}

function requireReviewRequest(
  request: SessionBridgeRequest,
  workflowId: string,
  targetConfigDigest: string,
  sourceScopeDigest: string,
) {
  requireContinuation(
    request.workflow_id === workflowId &&
      request.config_digest === targetConfigDigest &&
      request.scope_digest === sourceScopeDigest &&
      request.stage_id === 'validate_parallel' &&
      request.assignment_index === 0 &&
      request.role === 'correctness-validator' &&
      request.corrective_execution === undefined,
    invalidReview,
  );
}

function matchesUnissuedFrontier(
  engine: SessionBridgeSnapshot,
  journal: MastraSessionLedgerState,
  priorScope: ScopedSourceSnapshot,
) {
  const request = engine.requests[0];
  const item = journal.items[0];

  if (!request || !item) return false;

  return (
    request.run_id === engine.run_id &&
    request.scope_digest === priorScope.digest &&
    item.issue_id === null &&
    item.observation === null &&
    !item.host_reservation &&
    !item.research_activation &&
    !item.research_normalization &&
    canonicalJsonDigest(item.request) === canonicalJsonDigest(request)
  );
}

/** Project an actually persisted, wholly unissued Mastra frontier without advancing its engine. */
export function projectConfiguredFrontierContinuationAction(input: {
  readonly engine: SessionBridgeSnapshot;
  readonly journal: MastraSessionLedgerState;
  readonly targetConfigDigest: string;
  readonly currentSourceScope: ScopedSourceSnapshot;
}): ConfiguredFrontierContinuationAction {
  const { engine, journal, targetConfigDigest, currentSourceScope } = input;
  const priorScope = journal.source_scope ?? currentSourceScope;

  requireContinuation(
    engine.status === 'suspended' &&
      engine.step_id !== null &&
      journal.run_id === engine.run_id &&
      journal.step_id === engine.step_id &&
      engine.requests.length === 1 &&
      SHA256_HEX.test(targetConfigDigest) &&
      validScope(currentSourceScope) &&
      validScope(priorScope),
    'configured continuation has no current suspended frontier',
  );
  requireContinuation(journal.items.length === 1, 'configured frontier is not one exact unissued journal action');
  requireContinuation(
    matchesUnissuedFrontier(engine, journal, priorScope),
    'configured frontier is already issued, observed, foreign or changed',
  );

  const action = validateDeliveredWorkContinuationAction({
    schema: 'DeliveredWorkContinuationAction/v1',
    kind: 'configured_frontier',
    workflow_id: engine.requests[0]!.workflow_id,
    run_id: engine.run_id,
    step_id: engine.step_id,
    engine_snapshot_digest: canonicalJsonDigest(engine),
    source_scope_digest: currentSourceScope.digest,
    target_config_digest: targetConfigDigest,
    request: engine.requests[0]!,
  });

  requireContinuation(action.kind === 'configured_frontier', 'configured frontier action fields are invalid');

  return action;
}

type PrewriterInput = {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly selection: WorkItemSelection;
  readonly context: SessionHandoffContext;
  readonly workflowId: string;
  readonly engine: SessionBridgeSnapshot;
  readonly journal: MastraSessionLedgerState;
  readonly currentSourceScope: ScopedSourceSnapshot;
  readonly lifecycleRisk?: WorkflowLifecycleRisk;
};

function requirePrewriterContext({ context, journal, currentSourceScope }: PrewriterInput) {
  requireContinuation(
    validScope(currentSourceScope) &&
      validScope(journal.source_scope) &&
      context.work_id === journal.work_id &&
      context.attempt === journal.attempt &&
      context.scope_digest === currentSourceScope.digest &&
      journal.corrective_execution == null &&
      journal.research_wave_exposure === undefined,
    'current prewriter context or original journal differs',
  );
}

function requirePrewriterWave(input: PrewriterInput, frontier: ConfiguredFrontierContinuationAction) {
  const { config, selection, workflowId } = input;

  const step = /^wave-(0|[1-9][0-9]*)$/.exec(frontier.step_id);
  const waveIndex = step ? Number(step[1]) : -1;

  const plan = compileDevelopmentWorkflow(
    config,
    selection.team,
    workflowId,
    selection.risk_flags,
    input.lifecycleRisk,
  );

  const wave = plan.waves[waveIndex];
  const developer = plan.waves[waveIndex + 1]?.find((stage) => stage.kind === 'develop');
  requireContinuation(
    frontier.workflow_id === workflowId &&
      developer?.id === frontier.request.stage_id &&
      frontier.request.role === 'developer-orchestrator' &&
      frontier.request.wave_index === waveIndex &&
      Number.isSafeInteger(waveIndex) &&
      wave?.length === 1 &&
      wave[0]!.id === 'review_source_prewrite' &&
      wave[0]!.kind !== 'develop',
    'current prewriter does not replace the exact unissued developer wave; denied without any CAS write — correct the current configuration to insert exactly one review_source_prewrite wave ahead of the developer and re-plan the corrected configuration (planner inspect is not presented as the diagnosis for this denial)',
  );

  return waveIndex;
}

type PriorWaveItem = MastraSessionLedgerState['completed'][number]['items'][number];

function isCompletedObservation(item: PriorWaveItem) {
  return (
    item.issue_id !== null &&
    item.observation?.status === 'reported_complete' &&
    item.observation.action_id === item.request.action_id &&
    item.observation.issue_id === item.issue_id &&
    item.observation.output_digest === canonicalJsonDigest(item.observation.summary)
  );
}

function requirePrewriterPrefix(
  input: PrewriterInput,
  frontier: ConfiguredFrontierContinuationAction,
  waveIndex: number,
) {
  const { journal, config, selection, context, workflowId, engine } = input;
  const priorObservations = journal.completed.flatMap((entry) => entry.items.map((item) => item.observation));
  requireContinuation(
    journal.completed.length === waveIndex &&
      journal.completed.every((entry, index) => {
        const actions = sessionActionsForWave(
          config,
          selection,
          context,
          workflowId,
          index,
          [],
          undefined,
          input.lifecycleRisk,
        );

        return (
          entry.step_id === 'wave-' + index &&
          entry.items.length === actions.length &&
          new Set(
            entry.items.map((item) =>
              canonicalJsonDigest({
                stage: item.request.stage_id,
                role: item.request.role,
                index: item.request.assignment_index,
              }),
            ),
          ).size === actions.length &&
          entry.items.every(
            (item) =>
              isCompletedObservation(item) &&
              item.request.run_id === engine.run_id &&
              item.request.workflow_id === workflowId &&
              item.request.config_digest === frontier.request.config_digest &&
              item.request.wave_index === index &&
              item.request.scope_digest === journal.source_scope!.digest &&
              actions.some(
                (action) =>
                  action.stage_id === item.request.stage_id &&
                  action.role === item.request.role &&
                  action.assignment_index === item.request.assignment_index,
              ),
          ) &&
          new Set(entry.items.map((item) => item.request.action_id)).size === actions.length
        );
      }) &&
      new Set(engine.observations.map((observation) => observation.action_id)).size === engine.observations.length &&
      canonicalJsonDigest(priorObservations) === canonicalJsonDigest(engine.observations),
    'current prewriter completed prefix differs',
  );
}

/** Derive read-only current reviewers; the retained developer frontier is never issued or completed here. */
export function projectConfiguredPrewriterContinuationRequests(input: PrewriterInput): readonly SessionBridgeRequest[] {
  const { repositoryRoot, config, selection, context, workflowId, engine, journal, currentSourceScope } = input;
  assertLoadedRuntimeConfig(config, repositoryRoot);
  requirePrewriterContext(input);
  const configDigest = runtimeConfigDigest(config);

  const frontier = projectConfiguredFrontierContinuationAction({
    engine,
    journal,
    targetConfigDigest: configDigest,
    currentSourceScope,
  });

  const waveIndex = requirePrewriterWave(input, frontier);
  requirePrewriterPrefix(input, frontier, waveIndex);

  const actions = sessionActionsForWave(
    config,
    selection,
    context,
    workflowId,
    waveIndex,
    [],
    undefined,
    input.lifecycleRisk,
  );

  requireContinuation(
    actions.length > 0 &&
      actions.every(
        (action) => action.stage_id === 'review_source_prewrite' && !action.resolved_profile.tools_policy.source_write,
      ),
    'current prewriter assignments are missing or permit Source writes',
  );

  return actions.map((action) =>
    buildSessionBridgeRequest({
      runId: engine.run_id,
      workflowId,
      configDigest,
      context,
      waveIndex,
      action,
      configuredContext: configuredContextForStage(repositoryRoot, config, workflowId, action.stage_id, context),
      priorResults: engine.observations,
    }),
  );
}

/** Construct the one permitted first action for a retained known-terminal synthesis body. */
export function projectHistoricalTerminalReviewAction(input: {
  readonly workflowId: string;
  readonly sourceScopeDigest: string;
  readonly targetConfigDigest: string;
  readonly capture: HistoricalTerminalReviewAction['capture'];
  readonly originalRequestPointer: string;
  readonly request: SessionBridgeRequest;
}): HistoricalTerminalReviewAction {
  const action = validateDeliveredWorkContinuationAction({
    schema: 'DeliveredWorkContinuationAction/v1',
    kind: 'historical_terminal_review',
    workflow_id: input.workflowId,
    source_scope_digest: input.sourceScopeDigest,
    target_config_digest: input.targetConfigDigest,
    capture: input.capture,
    original_request_pointer: input.originalRequestPointer,
    request: input.request,
  });

  requireContinuation(
    action.kind === 'historical_terminal_review',
    'historical terminal review action binding is invalid',
  );

  return action;
}

const invalidRequestBinding = 'continuation request identity, scope, transition or action binding is invalid';
const requestField = requiredProofField(invalidRequestBinding);

function requestText(value: CanonicalContinuationJson | undefined, limit: number, trimmed = true): string {
  requireContinuation(
    isStringValue(value) &&
      value.length > 0 &&
      value.length <= limit &&
      (!trimmed || value.trim() === value) &&
      !/\p{Cc}/u.test(value),
    invalidRequestBinding,
  );

  return value;
}

function requestCounter(value: CanonicalContinuationJson | undefined, minimum: number): number {
  requireContinuation(isNumberValue(value) && Number.isSafeInteger(value) && value >= minimum, invalidRequestBinding);

  return value;
}

function requestTransition(transitionCandidate: CanonicalContinuationJson | undefined) {
  const transitionStatus = isObjectRecord(transitionCandidate) ? transitionCandidate.status : undefined;

  return transitionStatus === 'closed_config_rebind_proven'
    ? validateClosedConfigRebindProof(transitionCandidate)
    : validateClosedConfigTransitionProof(transitionCandidate);
}

function requireRebindEndpoints(request: DeliveredWorkContinuationRequest) {
  const { sourceTransition: transition, action, identity } = request;
  requireContinuation(
    transition.status !== 'closed_config_rebind_proven' ||
      (action.kind === 'configured_frontier' &&
        transition.transition.repository_id === identity.repository_id &&
        transition.transition.prior_runtime_code_digest === request.priorRuntimeCodeDigest &&
        transition.transition.target_runtime_code_digest === request.targetRuntimeCodeDigest &&
        transition.transition.target_schema_digest === request.targetSchemaDigest),
    'normal config proof is not bound to the configured frontier and exact runtime endpoints',
  );
}

function requireDeliveryBinding(
  request: DeliveredWorkContinuationRequest,
  proofBinding: ReturnType<typeof deliveredContinuationProofBinding>,
) {
  const {
    sourceTransition: transition,
    identity,
    forwardOperationId,
    parentManifestDigest,
    successorManifestDigest,
    priorConfigDigest,
    targetConfigDigest,
  } = request;

  requireContinuation(
    proofBinding.maintenance_generation === undefined ||
      request.expectedMaintenanceGeneration === proofBinding.maintenance_generation,
    'delivered continuation maintenance fence differs',
  );
  requireContinuation(
    transition.operation_id.length > 0 &&
      forwardOperationId === proofBinding.forward_operation_id &&
      parentManifestDigest === proofBinding.parent_manifest_digest &&
      successorManifestDigest === proofBinding.successor_manifest_digest &&
      transition.transition.target_config_digest === targetConfigDigest &&
      transition.baseline_config_digest === priorConfigDigest &&
      canonicalJsonDigest(proofBinding.project_ids) === canonicalJsonDigest(identity.project_ids),
    invalidRequestBinding,
  );
}

function requireActionBinding(request: DeliveredWorkContinuationRequest) {
  const { action, currentSourceScope, originalRequestPointer, targetConfigDigest, priorConfigDigest } = request;
  requireContinuation(
    action.target_config_digest === targetConfigDigest &&
      action.source_scope_digest === currentSourceScope.digest &&
      (action.kind !== 'historical_terminal_review' || action.original_request_pointer === originalRequestPointer) &&
      (action.kind !== 'configured_frontier' || action.request.config_digest === priorConfigDigest) &&
      action.workflow_id.length > 0,
    invalidRequestBinding,
  );
}

// Boundary: raw request value from callers (decoded receipts/snapshots); validated here.
// (Mixed callers: typed re-validation in host-state.ts and raw receipt fields in repair.)
export function validateDeliveredWorkContinuationRequest(value: unknown): DeliveredWorkContinuationRequest {
  const keys = [
    'schema',
    'identity',
    'attempt',
    'nativeSessionHandle',
    'expectedWork',
    'expectedLedger',
    'expectedJournal',
    'expectedMaintenanceGeneration',
    'priorConfigDigest',
    'targetConfigDigest',
    'targetSchemaDigest',
    'targetProjectContextDigest',
    'priorRuntimeCodeDigest',
    'targetRuntimeCodeDigest',
    'forwardOperationId',
    'parentManifestDigest',
    'successorManifestDigest',
    'currentSourceScope',
    'authorizedSourceChanges',
    'sourceTransition',
    'action',
    'originalRequestPointer',
  ];

  const captured = captureContinuationData(value);
  requireContinuation(hasExactKeys(captured, keys), 'continuation request fields are invalid');

  const request = captured;
  requireContinuation(request.schema === 'DeliveredWorkContinuationRequest/v1', invalidRequestBinding);

  const parsed: DeliveredWorkContinuationRequest = {
    schema: request.schema,
    identity: requestField(parseWorkIdentity(request.identity)),
    attempt: requestCounter(request.attempt, 1),
    nativeSessionHandle: requestText(request.nativeSessionHandle, 256),
    expectedWork: requestField(parseVersion(request.expectedWork)),
    expectedLedger: requestField(parseVersion(request.expectedLedger)),
    expectedJournal: requestField(parseVersion(request.expectedJournal)),
    expectedMaintenanceGeneration: requestCounter(request.expectedMaintenanceGeneration, 0),
    priorConfigDigest: requestField(parseDigest(request.priorConfigDigest)),
    targetConfigDigest: requestField(parseDigest(request.targetConfigDigest)),
    targetSchemaDigest: requestField(parseDigest(request.targetSchemaDigest)),
    targetProjectContextDigest: requestField(parseDigest(request.targetProjectContextDigest)),
    priorRuntimeCodeDigest: requestField(parseDigest(request.priorRuntimeCodeDigest)),
    targetRuntimeCodeDigest: requestField(parseDigest(request.targetRuntimeCodeDigest)),
    forwardOperationId: requestText(request.forwardOperationId, 512, false),
    parentManifestDigest: requestField(parseDigest(request.parentManifestDigest)),
    successorManifestDigest: requestField(parseDigest(request.successorManifestDigest)),
    currentSourceScope: requestField(parseContinuationScope(request.currentSourceScope)),
    authorizedSourceChanges: requestField(parseScopedSourceChanges(request.authorizedSourceChanges)),
    originalRequestPointer: requestText(request.originalRequestPointer, 2048),
    sourceTransition: requestTransition(request.sourceTransition),
    action: validateDeliveredWorkContinuationAction(request.action),
  };

  requireRebindEndpoints(parsed);
  requireContinuation(
    parsed.priorConfigDigest !== parsed.targetConfigDigest &&
      parsed.priorRuntimeCodeDigest !== parsed.targetRuntimeCodeDigest,
    invalidRequestBinding,
  );
  requireDeliveryBinding(parsed, deliveredContinuationProofBinding(parsed.sourceTransition));
  requireActionBinding(parsed);

  return parsed;
}

// Boundary: raw authorization value from callers (verifier snapshots); validated here.
export function validateDeliveredWorkContinuationAuthorization(
  value: unknown,
  request: DeliveredWorkContinuationRequest,
  principal: string,
): DeliveredWorkContinuationAuthorization {
  requireContinuation(
    hasExactKeys(value, ['schema', 'request_digest', 'principal', 'transition_digest', 'action_digest']),
    'continuation authorization fields are invalid',
  );

  const authorization = value,
    requestDigest = parseDigest(authorization.request_digest),
    transitionDigest = parseDigest(authorization.transition_digest),
    actionDigest = parseDigest(authorization.action_digest);

  requireContinuation(
    authorization.schema === 'VidaDeliveredWorkContinuationAuthorization/v1' &&
      authorization.principal === principal &&
      requestDigest !== null &&
      requestDigest === canonicalJsonDigest(request) &&
      transitionDigest === request.sourceTransition.transition_digest &&
      actionDigest === canonicalJsonDigest(request.action),
    'continuation authorization differs from its request',
  );

  return {
    schema: 'VidaDeliveredWorkContinuationAuthorization/v1',
    request_digest: requestDigest,
    principal,
    transition_digest: transitionDigest,
    action_digest: actionDigest,
  };
}
