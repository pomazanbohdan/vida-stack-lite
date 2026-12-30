import { sharedValidator } from '../contracts/schema-registry.js';
import canonicalize from 'canonicalize';
import transitionSchema from '../../schemas/documentation-policy-transition.v1.schema.json' with { type: 'json' };
import scopeSchema from '../../schemas/implementation-scope.v1.schema.json' with { type: 'json' };
import policySchema from '../../schemas/documentation-policy.v1.schema.json' with { type: 'json' };
import eventSchema from '../../schemas/documentation-change-event.v1.schema.json' with { type: 'json' };
import { validateDocumentationClearCheckpointSchema as validCheckpoint } from './clear-checkpoint-validator.js';
import { sha256Hex as sha } from '../contracts/check-primitives.js';

type RecordValue = Record<string, unknown>;

type ScopeProjection = RecordValue & { documentation_paths?: readonly string[] };

type PolicyProjection = RecordValue & {
  schema: 'DocumentationPolicy/v1';
  source_path: string;
  map_paths: readonly string[];
};

interface DocumentationTransitionFile {
  path: string;
  bytes: string;
}

export interface DocumentationTransitionMap extends DocumentationTransitionFile {
  sha256: string;
  size: number;
}

export interface DocumentationPolicyTransitionEnvelope extends RecordValue {
  plan: RecordValue & {
    added_maps: DocumentationTransitionMap[];
    source_admission: RecordValue | null;
  };
  events: DocumentationTransitionFile[];
  closeout: { path: string; sha256: string; checkpoint_digest: string } | null;
}

const compareStrings = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const digest = (value: unknown): string => sha(canonicalize(value)!);

const validScope = sharedValidator<ScopeProjection>(scopeSchema, { strict: true, allErrors: true });

const validPolicy = sharedValidator<PolicyProjection>(policySchema, {
  strict: true,
  allErrors: true,
  formats: { 'date-time': true },
});

const validTransition = sharedValidator<DocumentationPolicyTransitionEnvelope>(transitionSchema, {
  strict: true,
  allErrors: true,
});

const validEvent = sharedValidator<RecordValue>(eventSchema, {
  strict: true,
  allErrors: true,
  formats: { 'date-time': true },
});

function requireProof(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error('forward documentation proof: ' + message);
}

/** Pure current-v1 integrity check shared by transition readers and committed-forward proof. */
export function parseDocumentationPolicyTransitionEnvelope(bytes: Uint8Array): DocumentationPolicyTransitionEnvelope {
  requireProof(bytes.byteLength <= 16 * 1024 * 1024, 'operation exceeds bound');
  const operation: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  requireProof(validTransition(operation), 'operation schema invalid');
  const { operation_digest, ...body } = operation;
  requireProof(operation_digest === digest(body), 'whole operation integrity differs');
  requireProof(operation.plan_digest === digest(operation.plan), 'frozen plan integrity differs');
  const { fence_binding, ...planBody } = operation.plan;
  const planDigest = digest(planBody);
  requireProof(
    digest(fence_binding) ===
      digest({
        schema: 'MaintenanceFenceBinding/v1',
        project_ids: operation.plan.project_ids,
        operation_id: operation.plan.operation_id,
        manifest_digest: planDigest,
        request_digest: planDigest,
        bindings_digest: operation.plan.state_digest,
        closure_digest: digest({
          baseline: operation.plan.baseline_digest,
          target: operation.plan.target_policy_bytes,
        }),
        bundle_digest: operation.plan.bundle_digest,
      }),
    'fence does not bind frozen preimages',
  );

  return operation;
}

export function parseForwardClearCheckpoint(bytes: Uint8Array) {
  const checkpoint: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  requireProof(validCheckpoint(checkpoint), 'CLEAR checkpoint schema invalid');
  const { digest: expected, ...body } = checkpoint;
  requireProof(expected === digest(body) && checkpoint.status === 'pass', 'CLEAR checkpoint integrity/status differs');

  return checkpoint;
}

export function parseForwardDocumentationEvent(bytes: Uint8Array): RecordValue {
  const event: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  requireProof(validEvent(event), 'documentation event schema invalid');

  return event;
}

type FileChange = {
  path: string;
  old_sha256: string | null;
  new_sha256: string;
  old_size: number | null;
  new_size: number;
};

type LeafProof = {
  operationBytes: Uint8Array;
  baselineBytes: Uint8Array;
  closeoutBytes: Uint8Array;
  changelogBytes: Uint8Array;
  scopeBytes: Uint8Array;
  priorFiles: { path: string; sha256: string; size: number }[];
  successorFiles: { path: string; sha256: string; size: number }[];
  operationId: string;
  parentSelectorDigest: string;
  parentManifestDigest: string;
  successorManifestDigest: string;
  intentDigest: string;
  authorizationDigest: string;
  changes: FileChange[];
};

type TransitionPlan = DocumentationPolicyTransitionEnvelope['plan'];

type ClearCheckpoint = ReturnType<typeof parseForwardClearCheckpoint>;

function requireLeafAdmission(input: LeafProof, plan: TransitionPlan, admission: RecordValue) {
  requireProof(
    admission.operation_id === input.operationId &&
      admission.parent_selector_sha256 === input.parentSelectorDigest &&
      admission.parent_manifest_sha256 === input.parentManifestDigest &&
      admission.successor_manifest_sha256 === input.successorManifestDigest &&
      admission.intent_sha256 === input.intentDigest &&
      admission.authorization_sha256 === input.authorizationDigest &&
      admission.target_path === plan.policy_path &&
      plan.operation_id === input.operationId,
    'selected policy source admission differs from committed forward',
  );
}

function leafPolicyPreimages(input: LeafProof, plan: TransitionPlan, admission: RecordValue) {
  const policyPath = String(plan.policy_path);
  const change = input.changes.find((entry) => entry.path === policyPath);

  const beforeBytes = String(plan.old_policy_bytes),
    afterBytes = String(plan.target_policy_bytes);

  requireProof(
    change &&
      sha(beforeBytes) === change.old_sha256 &&
      Buffer.byteLength(beforeBytes) === change.old_size &&
      sha(afterBytes) === change.new_sha256 &&
      Buffer.byteLength(afterBytes) === change.new_size &&
      admission.target_sha256 === change.new_sha256,
    'policy preimages differ from committed manifests',
  );

  return { policyPath, change, beforeBytes, afterBytes };
}

function acceptedMapAdditions(input: LeafProof, plan: TransitionPlan, baseline: ClearCheckpoint) {
  const scope: unknown = JSON.parse(Buffer.from(input.scopeBytes).toString('utf8'));
  requireProof(
    validScope(scope) &&
      scope.documentation_paths !== undefined &&
      sha(input.scopeBytes) === plan.scope_file_digest &&
      scope.work_id === plan.work_id &&
      scope.source_revision === plan.source_revision,
    'durable accepted scope differs',
  );

  const addedMaps = plan.added_maps;
  const addedPaths = addedMaps.map((entry) => entry.path).sort(compareStrings);
  const oldDocuments = new Set(baseline.documents.map((entry) => entry.path));
  requireProof(
    digest(addedPaths) ===
      digest(scope.documentation_paths.filter((file) => !oldDocuments.has(file)).sort(compareStrings)),
    'policy addition differs from accepted documentation target',
  );

  return addedPaths;
}

function requireMapPreimages(input: LeafProof, plan: TransitionPlan, closeout: ClearCheckpoint) {
  const documents = new Map(closeout.documents.map((entry) => [entry.path, entry]));

  for (const entry of plan.added_maps) {
    const successor = input.successorFiles.find((file) => file.path === entry.path);
    const prior = input.priorFiles.find((file) => file.path === entry.path);
    requireProof(
      sha(entry.bytes) === entry.sha256 &&
        Buffer.byteLength(entry.bytes) === entry.size &&
        prior?.sha256 === entry.sha256 &&
        prior?.size === entry.size &&
        successor,
      'added map preimage differs from committed manifests',
    );
    const document = documents.get(entry.path);
    requireProof(
      document && document.sha256 === successor.sha256 && document.size === successor.size,
      'added map successor differs from CLEAR closeout',
    );
  }
}

function registeredLeafPolicy(
  beforeBytes: string,
  afterBytes: string,
  policyPath: string,
  addedPaths: readonly string[],
) {
  const before: unknown = JSON.parse(beforeBytes);
  const after: unknown = JSON.parse(afterBytes);
  requireProof(validPolicy(before) && validPolicy(after), 'selected policy must add only accepted map registration');
  const previous = new Set(before.map_paths);
  requireProof(
    before.source_path === policyPath &&
      after.source_path === policyPath &&
      new Set(after.map_paths).size === after.map_paths.length &&
      digest(after.map_paths.filter((file) => previous.has(file))) === digest(before.map_paths) &&
      digest(after.map_paths.filter((file) => !previous.has(file)).sort(compareStrings)) === digest(addedPaths) &&
      digest({ ...after, map_paths: before.map_paths }) === digest(before),
    'selected policy must add only accepted map registration',
  );

  return after;
}

function matchesLeafCheckpoint(
  checkpoint: ClearCheckpoint,
  plan: TransitionPlan,
  change: FileChange,
  phase: 'baseline' | 'closeout',
) {
  return (
    checkpoint.phase === phase &&
    checkpoint.work_id === plan.work_id &&
    checkpoint.source_revision === plan.source_revision &&
    checkpoint.policy_path === change.path &&
    checkpoint.policy_digest === (phase === 'baseline' ? change.old_sha256 : change.new_sha256) &&
    (['repository_id', 'project_id', 'project_context_digest', 'config_digest', 'scope_digest'] as const).every(
      (field) => checkpoint[field] === plan[field],
    )
  );
}

function requireLeafCheckpoints(
  input: LeafProof,
  plan: TransitionPlan,
  baseline: ClearCheckpoint,
  closeout: ClearCheckpoint,
  reference: NonNullable<DocumentationPolicyTransitionEnvelope['closeout']>,
  change: FileChange,
) {
  requireProof(
    matchesLeafCheckpoint(baseline, plan, change, 'baseline') &&
      matchesLeafCheckpoint(closeout, plan, change, 'closeout') &&
      baseline.digest === plan.baseline_digest &&
      sha(input.baselineBytes) === plan.baseline_file_digest &&
      closeout.baseline_digest === baseline.digest &&
      closeout.digest === reference.checkpoint_digest &&
      sha(input.closeoutBytes) === reference.sha256,
    'actual leaf CLEAR binding differs',
  );
}

function requireLeafEvents(
  input: LeafProof,
  operation: DocumentationPolicyTransitionEnvelope,
  policyPath: string,
  after: PolicyProjection,
) {
  const { plan } = operation;
  const events = operation.events;
  const policyEvent = events.find((entry) => entry.path === policyPath);
  requireProof(policyEvent, 'actual policy event missing');

  for (const entry of events) {
    const event = parseForwardDocumentationEvent(Buffer.from(entry.bytes));
    requireProof(
      event.work_id === plan.work_id &&
        event.source_revision === plan.source_revision &&
        event.operation === 'finalize' &&
        event.path_before === entry.path &&
        event.path_after === entry.path,
      'leaf event work/source differs',
    );
    const fileChange = input.changes.find((item) => item.path === entry.path);
    requireProof(
      fileChange && event.before_sha256 === fileChange.old_sha256 && event.after_sha256 === fileChange.new_sha256,
      'leaf event differs from committed changed bytes',
    );
  }

  requireProof(
    after.changelog_path === plan.changelog_path &&
      Buffer.from(input.changelogBytes)
        .toString('utf8')
        .startsWith(String(plan.changelog_preimage) + events.map((entry) => entry.bytes).join('')),
    'actual leaf event publication differs',
  );
}

/** New leaf changes require their actual applied dependency, never an ancestor fallback. */
export function verifySelectedForwardPolicyProof(input: LeafProof): string {
  const operation = parseDocumentationPolicyTransitionEnvelope(input.operationBytes);
  const { plan, closeout: reference } = operation;
  const admission = plan.source_admission;
  const baseline = parseForwardClearCheckpoint(input.baselineBytes);
  const closeout = parseForwardClearCheckpoint(input.closeoutBytes);
  requireProof(
    operation.phase === 'applied' && operation.maintenance_released === true && admission && reference,
    'selected policy leaf has no applied transition closure',
  );
  requireLeafAdmission(input, plan, admission);
  const { policyPath, change, beforeBytes, afterBytes } = leafPolicyPreimages(input, plan, admission);
  const addedPaths = acceptedMapAdditions(input, plan, baseline);
  requireMapPreimages(input, plan, closeout);
  const after = registeredLeafPolicy(beforeBytes, afterBytes, policyPath, addedPaths);
  requireLeafCheckpoints(input, plan, baseline, closeout, reference, change);
  requireLeafEvents(input, operation, policyPath, after);

  return policyPath;
}

type ParentProof = {
  baselineBytes: Uint8Array;
  closeoutBytes: Uint8Array;
  baselinePath: string;
  policyEventBytes: Uint8Array;
  documentEventBytes: Uint8Array;
  changes: FileChange[];
};

function requireParentCheckpoints(input: ParentProof, baseline: ClearCheckpoint, closeout: ClearCheckpoint) {
  requireProof(
    baseline.phase === 'baseline' &&
      closeout.phase === 'closeout' &&
      closeout.baseline_path === input.baselinePath &&
      closeout.baseline_digest === baseline.digest &&
      (
        [
          'work_id',
          'source_revision',
          'repository_id',
          'project_id',
          'project_context_digest',
          'config_digest',
          'scope_digest',
          'policy_path',
          'policy_id',
        ] as const
      ).every((field) => baseline[field] === closeout[field]),
    'committed parent CLEAR pair differs',
  );
}

function requireParentEvent(event: RecordValue, change: FileChange, baseline: ClearCheckpoint) {
  requireProof(
    event.work_id === baseline.work_id &&
      event.source_revision === baseline.source_revision &&
      event.operation === 'finalize' &&
      event.path_before === change.path &&
      event.path_after === change.path &&
      event.before_sha256 === change.old_sha256 &&
      event.after_sha256 === change.new_sha256,
    'committed parent event differs from work/source/manifests',
  );
}

function requireParentDocument(baseline: ClearCheckpoint, closeout: ClearCheckpoint, documentChange: FileChange) {
  const before = baseline.documents.find((entry) => entry.path === documentChange.path);
  const after = closeout.documents.find((entry) => entry.path === documentChange.path);
  requireProof(
    before?.sha256 === documentChange.old_sha256 &&
      before?.size === documentChange.old_size &&
      after?.sha256 === documentChange.new_sha256 &&
      after?.size === documentChange.new_size,
    'committed parent document CLEAR bytes differ',
  );
}

/** Observes an already committed parent. It grants no new policy-effect authority. */
export function verifyCommittedParentPolicyProof(input: ParentProof): string {
  const baseline = parseForwardClearCheckpoint(input.baselineBytes);
  const closeout = parseForwardClearCheckpoint(input.closeoutBytes);
  const policyEvent = parseForwardDocumentationEvent(input.policyEventBytes);
  const documentEvent = parseForwardDocumentationEvent(input.documentEventBytes);
  const policyPath = String(baseline.policy_path);
  const policyChange = input.changes.find((entry) => entry.path === policyPath);
  const documentChange = input.changes.find((entry) => entry.path === documentEvent.path_after);
  requireParentCheckpoints(input, baseline, closeout);
  requireProof(
    policyChange &&
      documentChange &&
      policyPath !== documentChange.path &&
      baseline.policy_digest === policyChange.new_sha256 &&
      closeout.policy_digest === policyChange.new_sha256,
    'committed parent policy/CLEAR identity differs',
  );
  requireParentEvent(policyEvent, policyChange, baseline);
  requireParentEvent(documentEvent, documentChange, baseline);
  requireProof(
    policyEvent.actor === documentEvent.actor && policyEvent.pointer === documentEvent.pointer,
    'committed parent event attribution differs',
  );
  requireParentDocument(baseline, closeout, documentChange);
  // The historical baseline already saw the target policy. No additive-policy
  // comparison or pre-edit policy-body claim follows from its digest alone.

  return policyPath;
}

/** Current canonical identity locates retained lineage; it does not reinterpret old configuration. */
export function parseForwardPolicyIdentity(bytes: Uint8Array, expectedPath: string): RecordValue {
  const policy: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));
  requireProof(validPolicy(policy) && policy.source_path === expectedPath, 'canonical policy identity differs');

  return policy;
}
