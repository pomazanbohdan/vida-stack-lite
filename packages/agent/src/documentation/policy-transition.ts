import { sharedValidator } from '../contracts/schema-registry.js';
import {
  parseDocumentationPolicyTransitionEnvelope,
  type DocumentationPolicyTransitionEnvelope,
  type DocumentationTransitionMap,
} from './transition-proof.js';
import eventSchema from '../../schemas/documentation-change-event.v1.schema.json' with { type: 'json' };
import {
  checkpointSuffix,
  validateDocumentationClearCheckpointSchema as validCheckpoint,
} from './clear-checkpoint-validator.js';
import type { DocumentationClearCheckpoint } from './clear.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { loadRuntimeConfig, runtimeConfigDigest } from '../config/runtime-config.js';
import { sessionHandoffDatabaseRelativePath } from '../config/project-paths.js';
import { deriveWorkspaceId } from '../workspace-identity.js';
import {
  openAdmittedWorkspaceDatabase,
  closeWorkspaceDatabaseWithAdmission,
} from '../config/storage-read-admission.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { sha256Hex as sha } from '../contracts/check-primitives.js';

type RecordValue = Record<string, unknown>;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`documentation policy transition: ${message}`);
}

const validEvent = sharedValidator<RecordValue>(eventSchema, {
  strict: true,
  allErrors: true,
  formats: { 'date-time': true },
});

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => isStringValue(item));
}

export function documentationPolicyTransitionPath(workId: string): string {
  assert(/^[a-z0-9][a-z0-9._-]{0,127}$/u.test(workId), 'work identity invalid');

  return `.agent/work/${workId}/documentation-policy-transition.v1.json`;
}

/** Registration may add maps only; policy ownership and every other field stay exact. */
export function validatePolicyMapAddition(beforeBytes: string, afterBytes: string): string[] {
  const before: unknown = JSON.parse(beforeBytes);
  const after: unknown = JSON.parse(afterBytes);
  assert(isPlainRecord(before), 'map paths missing');
  assert(isPlainRecord(after), 'map paths missing');
  assert(isStringList(before.map_paths) && isStringList(after.map_paths), 'map paths missing');

  const oldMaps = before.map_paths;
  const existing = new Set(oldMaps);
  const newMaps = after.map_paths;
  const proposed = new Set(newMaps);

  assert(proposed.size === newMaps.length && oldMaps.every((file) => proposed.has(file)), 'map removal or duplicate');
  assert(
    canonicalJsonDigest({ ...after, map_paths: oldMaps }) === canonicalJsonDigest(before),
    'non-map policy field changed',
  );
  const added = newMaps.filter((file) => !existing.has(file)).sort();
  assert(
    added.length > 0 &&
      canonicalJsonDigest(newMaps.filter((file) => existing.has(file))) === canonicalJsonDigest(oldMaps),
    'empty addition or existing map order changed',
  );

  return added;
}

export function parseDocumentationPolicyTransition(bytes: Uint8Array): DocumentationPolicyTransitionEnvelope {
  return parseDocumentationPolicyTransitionEnvelope(bytes);
}

export function documentationPolicyTransitionFence(plan: RecordValue) {
  const { fence_binding: _binding, ...body } = plan;
  const digest = canonicalJsonDigest(body);

  return {
    schema: 'MaintenanceFenceBinding/v1',
    project_ids: plan.project_ids,
    operation_id: plan.operation_id,
    manifest_digest: digest,
    request_digest: digest,
    bindings_digest: plan.state_digest,
    closure_digest: canonicalJsonDigest({
      baseline: plan.baseline_digest,
      target: plan.target_policy_bytes,
    }),
    bundle_digest: plan.bundle_digest,
  };
}

type TransitionInput = {
  repository_root: string;
  repository_id: string;
  project_id: string;
  work_id: string;
  source_revision: string;
  scope_paths: string[];
  baseline_path?: string;
};

type Access = ReturnType<typeof requireSafeRepositoryAccess>;

type RuntimeConfig = ReturnType<typeof loadRuntimeConfig>;

function assertBaselineAuthority(
  plan: RecordValue,
  baseline: DocumentationClearCheckpoint,
  currentPolicyBytes: Uint8Array,
) {
  assert(
    plan.project_context_digest === baseline.project_context_digest &&
      plan.baseline_digest === baseline.digest &&
      plan.policy_path === baseline.policy_path &&
      sha(Buffer.from(String(plan.old_policy_bytes))) === baseline.policy_digest &&
      sha(currentPolicyBytes) === sha(Buffer.from(String(plan.target_policy_bytes))),
    'baseline/current policy authority differs',
  );
}

function assertTransitionAuthority(
  input: TransitionInput,
  baseline: DocumentationClearCheckpoint,
  currentPolicyBytes: Uint8Array,
  operation: DocumentationPolicyTransitionEnvelope,
  config: RuntimeConfig,
) {
  const { plan } = operation;
  assert(['fenced', 'applied'].includes(String(operation.phase)), 'dependency is not fenced or applied');
  assert(
    plan.repository_root === input.repository_root &&
      plan.repository_id === input.repository_id &&
      plan.project_id === input.project_id &&
      plan.work_id === input.work_id &&
      plan.source_revision === input.source_revision &&
      plan.baseline_path === input.baseline_path &&
      plan.scope_digest === canonicalJsonDigest([...new Set(input.scope_paths)].sort()) &&
      plan.config_digest === runtimeConfigDigest(config) &&
      plan.config_digest === baseline.config_digest,
    'baseline/current policy authority differs',
  );
  assertBaselineAuthority(plan, baseline, currentPolicyBytes);
}

function transitionMaps(
  input: TransitionInput,
  baseline: DocumentationClearCheckpoint,
  plan: DocumentationPolicyTransitionEnvelope['plan'],
  access: Access,
) {
  const added = validatePolicyMapAddition(String(plan.old_policy_bytes), String(plan.target_policy_bytes));
  const entries = plan.added_maps;
  assert(
    canonicalJsonDigest(entries.map((entry) => entry.path)) === canonicalJsonDigest(added),
    'added map inventory differs',
  );

  const allowed = new Set(input.scope_paths);

  for (const entry of entries)
    assert(
      allowed.has(entry.path) &&
        sha(Buffer.from(entry.bytes)) === entry.sha256 &&
        Buffer.byteLength(entry.bytes) === entry.size,
      'map preimage differs from scope',
    );
  const scopeBytes = access.readBytes(`.agent/work/${input.work_id}/scope.json`, 'accepted transition scope');
  assert(sha(scopeBytes) === plan.scope_file_digest, 'accepted source scope changed');
  const scope: unknown = JSON.parse(scopeBytes.toString('utf8'));
  const knownPaths = new Set(baseline.documents.map((entry) => entry.path));
  assert(
    isPlainRecord(scope) &&
      isStringList(scope.documentation_paths) &&
      canonicalJsonDigest(added) ===
        canonicalJsonDigest(scope.documentation_paths.filter((file) => !knownPaths.has(file)).sort()),
    'map addition differs from accepted documentation target',
  );
  const baselineBytes = access.readBytes(String(plan.baseline_path), 'immutable transition baseline');
  assert(sha(baselineBytes) === plan.baseline_file_digest, 'baseline bytes changed');

  return entries;
}

export function buildTransitionEvent(plan: RecordValue, file: string, before: string, after: string) {
  const eventId = `documentation-transition-${canonicalJsonDigest({ work: plan.work_id, path: file, before, after })}`;

  return {
    schema: 'DocumentationChangeEvent/v1',
    event_id: eventId,
    logical_edit_id: eventId,
    work_id: plan.work_id,
    source_revision: plan.source_revision,
    operation: 'finalize',
    document_id: file,
    path_before: file,
    path_after: file,
    before_sha256: before,
    after_sha256: after,
    actor: plan.actor,
    pointer: plan.instruction_ref,
    timestamp: plan.created_at,
  };
}

function assertTransitionEvents(
  input: TransitionInput,
  baseline: DocumentationClearCheckpoint,
  operation: DocumentationPolicyTransitionEnvelope,
  access: Access,
) {
  const beforeEntries = [...baseline.documents, ...operation.plan.added_maps];

  const changed = beforeEntries.filter(
    (entry) => sha(access.readBytes(entry.path, 'current governed document')) !== entry.sha256,
  );

  const { events, plan } = operation;
  const allowed = new Set(input.scope_paths);
  const beforeByPath = new Map(beforeEntries.map((entry) => [entry.path, entry]));
  assert(beforeByPath.size === beforeEntries.length, 'duplicate document preimage');
  assert(
    changed.length > 0 &&
      canonicalJsonDigest(events.map((entry) => entry.path).sort()) ===
        canonicalJsonDigest(changed.map((entry) => entry.path).sort()),
    'actual changed document/event set differs',
  );

  for (const entry of events) {
    const event: unknown = JSON.parse(entry.bytes);
    const before = beforeByPath.get(entry.path);
    assert(
      validEvent(event) && entry.bytes === JSON.stringify(event) + '\n' && before && allowed.has(entry.path),
      'actual transition event binding differs',
    );
    const after = sha(access.readBytes(entry.path, 'audited document'));
    const expected = buildTransitionEvent(plan, entry.path, before.sha256, after);
    assert(canonicalJsonDigest(event) === canonicalJsonDigest(expected), 'actual transition event binding differs');
  }

  assert(
    access.readText(String(plan.changelog_path), 'actual transition lineage') ===
      String(plan.changelog_preimage) + events.map((entry) => entry.bytes).join(''),
    'transition event publication differs',
  );
}

function appliedCheckpoint(
  access: Access,
  reference: NonNullable<DocumentationPolicyTransitionEnvelope['closeout']>,
  input: TransitionInput,
  suffix: string,
) {
  const bytes = access.readBytes(reference.path, 'actual transition closeout');
  const checkpoint: unknown = JSON.parse(bytes.toString('utf8'));
  assert(validCheckpoint(checkpoint), 'actual applied closeout differs');
  const { digest, ...body } = checkpoint;
  assert(
    digest === canonicalJsonDigest(body) &&
      sha(bytes) === reference.sha256 &&
      digest === reference.checkpoint_digest &&
      checkpoint.status === 'pass' &&
      checkpoint.phase === 'closeout' &&
      checkpoint.clear_id === `documentation-clear-${input.work_id}-closeout-${suffix}` &&
      checkpoint.baseline_path === input.baseline_path,
    'actual applied closeout differs',
  );

  return checkpoint;
}

function assertClosureOwner(
  checkpoint: DocumentationClearCheckpoint,
  baseline: DocumentationClearCheckpoint,
  input: TransitionInput,
) {
  assert(
    checkpoint.repository_id === input.repository_id &&
      checkpoint.project_id === input.project_id &&
      checkpoint.project_context_digest === baseline.project_context_digest &&
      checkpoint.policy_id === baseline.policy_id &&
      checkpoint.policy_path === baseline.policy_path &&
      checkpoint.work_id === input.work_id &&
      checkpoint.source_revision === input.source_revision,
    'actual applied closeout differs',
  );
}

function assertTransitionClosure(
  input: TransitionInput,
  baseline: DocumentationClearCheckpoint,
  currentPolicyBytes: Uint8Array,
  operation: DocumentationPolicyTransitionEnvelope,
  access: Access,
) {
  if (operation.phase === 'applied') {
    const { plan, closeout: reference } = operation;
    const suffix = checkpointSuffix(String(plan.baseline_path), input.work_id, 'baseline');
    assert(
      reference !== null && reference.path === `.agent/work/${input.work_id}/documentation-closeout-${suffix}.v1.json`,
      'applied closeout reference missing',
    );
    const checkpoint = appliedCheckpoint(access, reference, input, suffix);
    assertClosureOwner(checkpoint, baseline, input);
    assert(
      checkpoint.baseline_digest === baseline.digest &&
        checkpoint.policy_digest === sha(currentPolicyBytes) &&
        checkpoint.config_digest === plan.config_digest &&
        checkpoint.scope_digest === plan.scope_digest,
      'actual applied closeout differs',
    );
  } else
    assert(
      operation.closeout === null && operation.maintenance_released === false,
      'intermediate phase has forged closure',
    );
}

function assertTransitionFence(
  input: TransitionInput,
  config: RuntimeConfig,
  operation: DocumentationPolicyTransitionEnvelope,
  access: Access,
) {
  // Read-only database access verifies the real fence; a caller's phase/token is insufficient.
  const databasePath = sessionHandoffDatabaseRelativePath(config);
  access.readBytes(databasePath, 'existing transition fence database');
  const workspaceId = deriveWorkspaceId(input.repository_id, input.repository_root);
  const db = openAdmittedWorkspaceDatabase(input.repository_root, databasePath, workspaceId, true);

  try {
    const row = db
      .query<unknown, [string]>('SELECT payload,digest FROM agent_host_maintenance WHERE workspace_id=?')
      .get(workspaceId);

    assert(row !== null, 'maintenance fence missing');
    assert(isPlainRecord(row) && isStringValue(row.payload), 'maintenance fence binding differs');
    const fence: unknown = JSON.parse(row.payload);
    assert(
      isPlainRecord(fence) &&
        row.digest === canonicalJsonDigest(fence) &&
        canonicalJsonDigest(fence.binding) === canonicalJsonDigest(operation.plan.fence_binding),
      'maintenance fence binding differs',
    );
    assert(
      fence.status === 'held' || (operation.phase === 'applied' && fence.status === 'released'),
      'maintenance status differs',
    );
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}

/** Optional dependency is discovered by exact work identity, never by filesystem guessing. */
export function documentationPolicyTransitionPreimages(
  input: TransitionInput,
  baseline: DocumentationClearCheckpoint,
  currentPolicyBytes: Uint8Array,
): DocumentationTransitionMap[] {
  const access = requireSafeRepositoryAccess(input.repository_root);
  const file = documentationPolicyTransitionPath(input.work_id);

  if (!access.fileExists(file, 'policy transition dependency')) return [];
  const operation = parseDocumentationPolicyTransition(access.readBytes(file, 'policy transition dependency'));
  const config = loadRuntimeConfig(input.repository_root);
  assertTransitionAuthority(input, baseline, currentPolicyBytes, operation, config);
  const entries = transitionMaps(input, baseline, operation.plan, access);
  assertTransitionEvents(input, baseline, operation, access);
  assertTransitionClosure(input, baseline, currentPolicyBytes, operation, access);
  assertTransitionFence(input, config, operation, access);

  return entries;
}
