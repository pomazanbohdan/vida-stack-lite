import { isRecord } from './run-request-fields.ts';
import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliWorkspaceDatabase,
} from './workspace-database-cli.ts';
import { reconcileCliContracts, reconcileExpectedOptions } from './reconcile-cli-contracts.ts';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import scopeSchema from '../schemas/implementation-scope.v1.schema.json' with { type: 'json' };
import policySchema from '../schemas/documentation-policy.v1.schema.json' with { type: 'json' };
import {
  checkpointSuffix,
  validateDocumentationClearCheckpointSchema as validBaseline,
} from '../src/documentation/clear-checkpoint-validator.ts';
import eventSchema from '../schemas/documentation-change-event.v1.schema.json' with { type: 'json' };
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { loadProjectContext, projectBindingFor } from '../src/config/project-context.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';

import { currentState } from './runtime-config-rebind.ts';
import { hasForwardOverlay, verifyForwardCandidateAdmission } from './forward-candidate-admission.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { executeDocumentationClearFromWork, within as withinDocumentationRoot } from '../src/documentation/clear.ts';
import {
  documentationPolicyTransitionPath,
  buildTransitionEvent,
  validatePolicyMapAddition,
  parseDocumentationPolicyTransition,
  documentationPolicyTransitionFence,
} from '../src/documentation/policy-transition.ts';
import type { Database as SqliteDatabase } from 'bun:sqlite';
import type { MaintenanceFenceBinding as FenceBinding } from '../src/host-state.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { SHA256_HEX } from '../src/contracts/check-primitives.ts';

type CliValues = Record<string, string> & {
  '--mode': string;
  '--project-root': string;
  '--repair-id': string;
  '--kind': string;
  '--work-id': string;
  '--repository': string;
  '--project': string;
  '--actor'?: string;
  '--instruction-ref'?: string;
  '--baseline'?: string;
  '--timestamp'?: string;
  '--target-policy'?: string;
  '--forward-operation'?: string;
  '--payload-root'?: string;
};

type PlanningCliValues = CliValues &
  Required<Pick<CliValues, '--actor' | '--instruction-ref' | '--baseline' | '--timestamp'>>;

type AddedMap = { readonly path: string; readonly sha256: string; readonly bytes: string; readonly size: number };

type TransitionEvent = { readonly path: string; readonly bytes: string };

type TransitionCloseout = { readonly path: string; readonly sha256: string; readonly checkpoint_digest: string };

/** Sealed operation body: constructed pre-seal (no digest yet) or carried post-parse with the digest seal itself added. */
type TransitionOperationBody = TransitionOperation & { readonly operation_digest?: string };

type TransitionChanges = Partial<Pick<TransitionOperation, 'phase' | 'maintenance_released' | 'events' | 'closeout'>>;

type ForwardAdmission = ReturnType<typeof verifyForwardCandidateAdmission>;

type VerifiedForwardAdmission = ForwardAdmission & {
  readonly payload_root: string;
  readonly target_path: string;
  readonly operation_id: string;
};

type TransitionPlan = {
  readonly operation_id: string;
  readonly repository_root: string;
  readonly repository_id: string;
  readonly project_ids: string[];
  readonly project_id: string;
  readonly work_id: string;
  readonly source_revision: string;
  readonly scope_digest: string;
  readonly scope_file_digest: string;
  readonly project_context_digest: string;
  readonly config_digest: string;
  readonly baseline_path: string;
  readonly baseline_digest: string;
  readonly baseline_file_digest: string;
  readonly policy_path: string;
  readonly old_policy_bytes: string;
  readonly target_policy_bytes: string;
  readonly added_maps: AddedMap[];
  readonly changelog_path: string;
  readonly changelog_preimage: string;
  readonly actor: string;
  readonly instruction_ref: string;
  readonly created_at: string;
  readonly workspace_id: string;
  readonly state_digest: string;
  readonly selector_digest: string;
  readonly bundle_digest: string;
  readonly source_admission: VerifiedForwardAdmission | null;
  readonly token: string;
  readonly fence_binding: FenceBinding;
};

type TransitionPlanBase = Omit<TransitionPlan, 'fence_binding'>;

type TransitionOperation = {
  readonly schema: 'DocumentationPolicyTransition/v1';
  readonly revision: number;
  readonly phase: string;
  readonly maintenance_released: boolean;
  readonly plan: TransitionPlan;
  readonly plan_digest: string;
  readonly events: TransitionEvent[];
  readonly closeout: TransitionCloseout | null;
};

type ScopeEvidence = {
  readonly work_id: string;
  readonly owner: string;
  readonly attribution: { readonly pointer: string };
  readonly allowed_paths: string[];
  readonly documentation_paths: string[];
  readonly source_revision: string;
};

type BaselineEvidence = {
  readonly repository_id: string;
  readonly project_id: string;
  readonly policy_id: string;
  readonly digest: string;
  readonly phase: string;
  readonly status: string;
  readonly work_id: string;
  readonly source_revision: string;
  readonly scope_digest: string;
  readonly config_digest: string;
  readonly project_context_digest: string;
  readonly policy_path: string;
  readonly policy_digest: string;
  readonly documents: Array<{ readonly path: string; readonly sha256: string }>;
  readonly created_at: string;
};

type PolicyEvidence = {
  readonly policy_id: string;
  readonly source_path: string;
  readonly changelog_required: boolean;
  readonly changelog_path: string;
  readonly excluded_roots: string[];
};

type ActiveSelectorEvidence = { readonly schema: 'ActiveRuntimeSelector/v1'; readonly payload_manifest_sha256: string };

function isCliValues(value: Record<string, string>): value is CliValues {
  return ['--mode', '--project-root', '--repair-id', '--kind', '--work-id', '--repository', '--project'].every((key) =>
    isStringValue(value[key]),
  );
}

function isPlanningCliValues(value: CliValues): value is PlanningCliValues {
  return ['--actor', '--instruction-ref', '--baseline', '--timestamp'].every((key) => isStringValue(value[key]));
}

function checkedCliValues(value: Record<string, string>): CliValues {
  if (!isCliValues(value)) throw Error('documentation policy transition: required option absent');

  return value;
}

function isForwardAdmission(value: unknown): value is VerifiedForwardAdmission {
  return (
    isRecord(value) &&
    isStringValue(value.payload_root) &&
    isStringValue(value.target_path) &&
    isStringValue(value.operation_id)
  );
}

function isFenceBinding(value: unknown): value is FenceBinding {
  return (
    isRecord(value) &&
    value.schema === 'MaintenanceFenceBinding/v1' &&
    Array.isArray(value.project_ids) &&
    value.project_ids.every((entry) => isStringValue(entry)) &&
    isStringValue(value.operation_id) &&
    isStringValue(value.manifest_digest) &&
    isStringValue(value.request_digest) &&
    isStringValue(value.bindings_digest) &&
    isStringValue(value.closure_digest) &&
    isStringValue(value.bundle_digest)
  );
}

function requiredTargetPath(value: string | undefined): string {
  if (!isStringValue(value) || !value) throw Error('documentation policy transition: target policy path is required');

  return value;
}

function requiredAdmissionString(value: string | undefined, field: string): string {
  requireTransition(isStringValue(value) && value.length > 0, 'forward admission ' + field + ' is required');

  return value;
}

function isScopeEvidence(value: unknown): value is ScopeEvidence {
  return (
    isRecord(value) &&
    isStringValue(value.work_id) &&
    isStringValue(value.owner) &&
    isRecord(value.attribution) &&
    isStringValue(value.attribution.pointer) &&
    Array.isArray(value.allowed_paths) &&
    value.allowed_paths.every((entry) => isStringValue(entry)) &&
    Array.isArray(value.documentation_paths) &&
    value.documentation_paths.every((entry) => isStringValue(entry)) &&
    isStringValue(value.source_revision)
  );
}

function isBaselineEvidence(value: unknown): value is BaselineEvidence {
  if (!isRecord(value)) return false;

  // SAFETY: readBaselineEvidence feeds this gate only JSON.parse output, so every member is a structural
  // canonical JSON value (canonical-json-core domain); the isRecord gate cannot narrow further, so assert
  // canonical membership once here for the shape predicates below.
  const record = value as Record<string, CanonicalJsonValue>;

  return hasBaselineIdentity(record) && hasBaselineDocuments(record);
}

function hasBaselineIdentity(value: Record<string, CanonicalJsonValue>): boolean {
  return hasBaselineDigestFields(value) && hasBaselineScopeFields(value) && hasBaselinePolicyFields(value);
}

function hasBaselineDigestFields(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    isStringValue(value.digest) &&
    isStringValue(value.phase) &&
    isStringValue(value.status) &&
    isStringValue(value.work_id)
  );
}

function hasBaselineScopeFields(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    isStringValue(value.source_revision) &&
    isStringValue(value.scope_digest) &&
    isStringValue(value.config_digest) &&
    isStringValue(value.project_context_digest)
  );
}

function hasBaselinePolicyFields(value: Record<string, CanonicalJsonValue>): boolean {
  return isStringValue(value.policy_path) && isStringValue(value.policy_digest) && isStringValue(value.created_at);
}

function hasBaselineDocuments(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    Array.isArray(value.documents) &&
    value.documents.every((entry) => isRecord(entry) && isStringValue(entry.path) && isStringValue(entry.sha256))
  );
}

function isPolicyEvidence(value: unknown): value is PolicyEvidence {
  return (
    isRecord(value) &&
    isStringValue(value.source_path) &&
    isBooleanValue(value.changelog_required) &&
    isStringValue(value.changelog_path) &&
    Array.isArray(value.excluded_roots) &&
    value.excluded_roots.every((entry) => isStringValue(entry))
  );
}

function readScopeEvidence(bytes: Uint8Array): ScopeEvidence {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));

  if (!isScopeEvidence(value)) throw Error('documentation policy transition: scope shape invalid');
  requireTransition(validScope(value), 'scope schema invalid');

  return value;
}

function readBaselineEvidence(bytes: Uint8Array) {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));

  if (!isBaselineEvidence(value)) throw Error('documentation policy transition: baseline shape invalid');
  requireTransition(validBaseline(value), 'baseline schema invalid');

  return value;
}

function readPolicyEvidence(bytes: Uint8Array): PolicyEvidence {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));

  if (!isPolicyEvidence(value)) throw Error('documentation policy transition: policy shape invalid');
  requireTransition(validPolicy(value), 'policy schema invalid');

  return value;
}

function isActiveSelector(value: unknown): value is ActiveSelectorEvidence {
  return (
    isRecord(value) &&
    value.schema === 'ActiveRuntimeSelector/v1' &&
    isStringValue(value.payload_manifest_sha256) &&
    SHA256_HEX.test(value.payload_manifest_sha256)
  );
}

function readActiveSelector(bytes: Uint8Array): ActiveSelectorEvidence {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'));

  if (!isActiveSelector(value)) throw Error('documentation policy transition: selected runtime invalid');

  return value;
}

function isTransitionPlan(value: unknown): value is TransitionPlan {
  const strings = [
    'operation_id',
    'repository_root',
    'repository_id',
    'project_id',
    'work_id',
    'source_revision',
    'scope_digest',
    'scope_file_digest',
    'project_context_digest',
    'config_digest',
    'baseline_path',
    'baseline_digest',
    'baseline_file_digest',
    'policy_path',
    'old_policy_bytes',
    'target_policy_bytes',
    'changelog_path',
    'changelog_preimage',
    'actor',
    'instruction_ref',
    'created_at',
    'workspace_id',
    'state_digest',
    'selector_digest',
    'bundle_digest',
    'token',
  ];

  return (
    isRecord(value) &&
    strings.every((key) => isStringValue(value[key])) &&
    Array.isArray(value.project_ids) &&
    value.project_ids.every((entry) => isStringValue(entry)) &&
    Array.isArray(value.added_maps) &&
    value.added_maps.every(
      (entry) =>
        isRecord(entry) &&
        isStringValue(entry.path) &&
        isStringValue(entry.sha256) &&
        isStringValue(entry.bytes) &&
        isNumberValue(entry.size),
    ) &&
    (value.source_admission === null || isForwardAdmission(value.source_admission)) &&
    isFenceBinding(value.fence_binding)
  );
}

function isTransitionOperation(value: unknown): value is TransitionOperation {
  if (!isRecord(value)) return false;

  // SAFETY: parseTransition feeds this gate only bytes that parseDocumentationPolicyTransition JSON.parses,
  // so every member is a structural canonical JSON value (canonical-json-core domain); the isRecord gate
  // cannot narrow further, so assert canonical membership once here for the shape predicates below.
  const record = value as Record<string, CanonicalJsonValue>;

  return (
    hasTransitionOperationFields(record) &&
    hasTransitionEvents(record) &&
    hasTransitionCloseout(record) &&
    isTransitionPlan(record.plan)
  );
}

function hasTransitionOperationFields(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    value.schema === 'DocumentationPolicyTransition/v1' &&
    isNumberValue(value.revision) &&
    Number.isSafeInteger(value.revision) &&
    isStringValue(value.phase) &&
    isBooleanValue(value.maintenance_released) &&
    isStringValue(value.plan_digest)
  );
}

function hasTransitionEvents(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    Array.isArray(value.events) &&
    value.events.every((event) => isRecord(event) && isStringValue(event.path) && isStringValue(event.bytes))
  );
}

function hasTransitionCloseout(value: Record<string, CanonicalJsonValue>): boolean {
  return (
    value.closeout === null ||
    (isRecord(value.closeout) &&
      isStringValue(value.closeout.path) &&
      isStringValue(value.closeout.sha256) &&
      isStringValue(value.closeout.checkpoint_digest))
  );
}

function parseTransition(bytes: Uint8Array): TransitionOperation {
  const value = parseDocumentationPolicyTransition(bytes);

  if (!isTransitionOperation(value)) throw Error('documentation policy transition: parsed operation shape differs');

  return value;
}

const sha = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

const seal = (value: TransitionOperationBody) => {
  const { operation_digest: _digest, ...body } = value;

  return { ...body, operation_digest: canonicalJsonDigest(body) };
};

function requireTransition(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(`documentation policy transition: ${message}`);
}

const ajv = new Ajv2020({ strict: true, allErrors: true, formats: { 'date-time': true } });

const validScope = ajv.compile(scopeSchema),
  validPolicy = ajv.compile(policySchema),
  validEvent = ajv.compile(eventSchema);

function parse(args: string[]): CliValues {
  const values: Record<string, string> = {};
  requireTransition(args.length % 2 === 0, 'arguments must be paired');

  for (let i = 0; i < args.length; i += 2) {
    const key = args[i],
      value = args[i + 1];

    requireTransition(
      isStringValue(key) &&
        key.startsWith('--') &&
        isStringValue(value) &&
        value.length > 0 &&
        !Object.hasOwn(values, key),
      'invalid arguments',
    );
    values[key] = value;
  }

  const cliValues = checkedCliValues(values);

  const mode = cliValues['--mode'],
    projectRoot = cliValues['--project-root'],
    repairId = cliValues['--repair-id'];

  const keys = expectedOptionKeys(mode, cliValues);
  requireTransition(
    Object.keys(cliValues).sort().join('|') === keys.sort().join('|') &&
      cliValues['--kind'] === 'documentation-policy' &&
      path.isAbsolute(projectRoot) &&
      path.resolve(projectRoot) === projectRoot &&
      /^[a-z0-9][a-z0-9._-]{0,79}$/.test(repairId),
    'mode, root or arguments invalid',
  );

  return cliValues;
}

function expectedOptionKeys(mode: string, values: CliValues): string[] {
  const contract = reconcileCliContracts['documentation-policy'];
  requireTransition(contract !== undefined && contract.modes.includes(mode), 'CLI contract or mode is absent');

  return reconcileExpectedOptions('documentation-policy', mode, values) ?? [];
}

function planningBaseline(
  values: PlanningCliValues,
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  scope: ScopeEvidence,
  configDigest: string,
  projectContextDigest: string,
) {
  const workId = values['--work-id'];
  const baselinePath = values['--baseline'];
  const suffix = checkpointSuffix(baselinePath, workId, 'baseline');
  const baselineBytes = access.readBytes(baselinePath, 'genuine pre-edit baseline');
  const baseline = readBaselineEvidence(baselineBytes);
  const { digest, ...baselineBody } = baseline;
  const scopeDigest = canonicalJsonDigest([...new Set(scope.allowed_paths)].sort());
  requireTransition(
    baseline.clear_id === `documentation-clear-${workId}-baseline-${suffix}` &&
      digest === canonicalJsonDigest(baselineBody) &&
      baseline.phase === 'baseline' &&
      baseline.status === 'pass' &&
      canonicalJson([baseline.repository_id, baseline.project_id, baseline.work_id]) ===
        canonicalJson([values['--repository'], values['--project'], workId]) &&
      baseline.source_revision === scope.source_revision &&
      baseline.scope_digest === scopeDigest &&
      baseline.config_digest === configDigest &&
      baseline.project_context_digest === projectContextDigest,
    'baseline is not current actual authorized scope',
  );

  return { baseline, baselineBytes, baselinePath, scopeDigest };
}

function planningTarget(
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  authoredTargetPath: string | undefined,
  sourceAdmission: VerifiedForwardAdmission | null,
) {
  if (!sourceAdmission) return access.readBytes(requiredTargetPath(authoredTargetPath), 'authored target policy');
  const bytes = readFileSync(path.join(sourceAdmission.payload_root, sourceAdmission.target_path));
  requireTransition(sha(bytes) === sourceAdmission.target_sha256, 'admitted target policy bytes differ');

  return bytes;
}

function requirePolicyBaseline(
  baseline: BaselineEvidence,
  oldPolicy: PolicyEvidence,
  scope: ScopeEvidence,
  policyPath: string,
  oldBytes: Uint8Array,
) {
  requireTransition(
    canonicalJson([baseline.policy_id, baseline.policy_path]) === canonicalJson([oldPolicy.policy_id, policyPath]) &&
      sha(oldBytes) === baseline.policy_digest &&
      scope.allowed_paths.includes(policyPath) &&
      oldPolicy.source_path === policyPath &&
      oldPolicy.changelog_required &&
      oldPolicy.changelog_path,
    'policy schema/path/baseline differs',
  );
}

function planningChangelog(access: ReturnType<typeof requireSafeRepositoryAccess>, oldPolicy: PolicyEvidence) {
  const changelog = access.readBytes(oldPolicy.changelog_path, 'changelog preimage');
  requireTransition(!changelog.length || changelog.at(-1) === 10, 'changelog preimage incomplete');
  requireTransition(
    changelog
      .toString('utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .every((line) => {
        const event: unknown = JSON.parse(line);

        return validEvent(event);
      }),
    'changelog schema invalid',
  );

  return changelog.toString('utf8');
}

function planning(
  values: CliValues,
  root: string,
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  config: ReturnType<typeof loadRuntimeConfig>,
  db: SqliteDatabase,
  sourceAdmission: VerifiedForwardAdmission | null,
): TransitionOperation {
  if (!isPlanningCliValues(values)) throw Error('documentation policy transition: planning inputs are absent');

  const workId = values['--work-id'],
    context = loadProjectContext(root, config, values['--repository'], values['--project']);

  const project = projectBindingFor(context, values['--project']);
  requireTransition(project, 'project binding absent');
  const scopeBytes = access.readBytes(`.agent/work/${workId}/scope.json`, 'accepted documentation scope');
  const scope = readScopeEvidence(scopeBytes);
  requireTransition(
    scope.work_id === workId &&
      scope.owner === values['--actor'] &&
      scope.attribution.pointer === values['--instruction-ref'] &&
      snapshotDeclaredSources(access, scope.allowed_paths).digest === scope.source_revision,
    'actual source scope/attribution differs',
  );
  const configDigest = runtimeConfigDigest(config);

  const { baseline, baselineBytes, baselinePath, scopeDigest } = planningBaseline(
    values,
    access,
    scope,
    configDigest,
    context.project_context_digest,
  );

  const policyPath = project.path_profile.paths.documentation_policy_path,
    oldBytes = access.readBytes(policyPath, 'old policy');

  const targetBytes = planningTarget(access, values['--target-policy'], sourceAdmission);

  const oldPolicy = readPolicyEvidence(oldBytes),
    target = readPolicyEvidence(targetBytes);

  requirePolicyBaseline(baseline, oldPolicy, scope, policyPath, oldBytes);
  const added = validatePolicyMapAddition(oldBytes.toString('utf8'), targetBytes.toString('utf8'));

  const governed = new Set(baseline.documents.map((entry) => entry.path));
  const approvedMaps = scope.documentation_paths.filter((file) => !governed.has(file)).sort();

  requireTransition(
    canonicalJsonDigest(added) === canonicalJsonDigest(approvedMaps),
    'target map additions differ from exact accepted documentation scope',
  );

  const allowed = new Set(scope.allowed_paths);

  const addedMaps = added.map((file) => {
    requireTransition(
      allowed.has(file) &&
        !governed.has(file) &&
        !target.excluded_roots.some((directory) => withinDocumentationRoot(file, directory)),
      'added map is outside scope or already governed/excluded',
    );
    const bytes = access.readBytes(file, 'new map pre-edit body');

    return { path: file, bytes: bytes.toString('utf8'), sha256: sha(bytes), size: bytes.length };
  });

  const changelog = planningChangelog(access, oldPolicy);
  const timestamp = Date.parse(values['--timestamp']);
  requireTransition(
    Number.isFinite(timestamp) && timestamp >= Date.parse(baseline.created_at) && timestamp <= Date.now(),
    'planning time predates baseline or is future',
  );
  const selectedBytes = access.readBytes('.agent/active-runtime-selector.v1.json', 'selected runtime');
  const selected = readActiveSelector(selectedBytes);
  const workspace = deriveWorkspaceId(config.repository.repository_id, root);

  const plan: TransitionPlanBase = {
    operation_id: values['--repair-id'],
    repository_root: root,
    repository_id: values['--repository'],
    project_ids: config.projects.map((entry) => entry.project_id).sort(),
    project_id: values['--project'],
    work_id: workId,
    source_revision: scope.source_revision,
    scope_digest: scopeDigest,
    scope_file_digest: sha(scopeBytes),
    project_context_digest: context.project_context_digest,
    config_digest: configDigest,
    baseline_path: baselinePath,
    baseline_digest: baseline.digest,
    baseline_file_digest: sha(baselineBytes),
    policy_path: policyPath,
    old_policy_bytes: oldBytes.toString('utf8'),
    target_policy_bytes: targetBytes.toString('utf8'),
    added_maps: addedMaps,
    changelog_path: oldPolicy.changelog_path,
    changelog_preimage: changelog,
    actor: values['--actor'],
    instruction_ref: values['--instruction-ref'],
    created_at: values['--timestamp'],
    workspace_id: workspace,
    state_digest: currentState(db, workspace, root, config),
    selector_digest: sha(selectedBytes),
    bundle_digest: selected.payload_manifest_sha256,
    source_admission: sourceAdmission,
    token: randomUUID(),
  };

  const generatedFenceBinding = documentationPolicyTransitionFence(plan);

  if (!isFenceBinding(generatedFenceBinding))
    throw Error('documentation policy transition: generated maintenance fence binding is malformed');
  const completePlan = { ...plan, fence_binding: generatedFenceBinding };

  const operation = seal({
    schema: 'DocumentationPolicyTransition/v1',
    revision: 1,
    phase: 'planned',
    maintenance_released: false,
    plan: completePlan,
    plan_digest: canonicalJsonDigest(completePlan),
    events: [],
    closeout: null,
  });

  return parseTransition(Buffer.from(json(operation)));
}

function transitionTarget(plan: TransitionPlan, values: CliValues, root: string) {
  requireTransition(
    plan.operation_id === values['--repair-id'] &&
      plan.repository_root === root &&
      plan.work_id === values['--work-id'] &&
      plan.repository_id === values['--repository'] &&
      plan.project_id === values['--project'],
    'operation identity differs',
  );

  const input = {
    repository_root: root,
    repository_id: plan.repository_id,
    project_id: plan.project_id,
    work_id: plan.work_id,
    source_revision: plan.source_revision,
  };

  const suffix = checkpointSuffix(plan.baseline_path, plan.work_id, 'baseline');

  return { input, suffix, closeoutPath: `.agent/work/${plan.work_id}/documentation-closeout-${suffix}.v1.json` };
}

function transitionBaseline(
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  plan: TransitionPlan,
  suffix: string,
) {
  const bytes = access.readBytes(plan.baseline_path, 'immutable baseline');
  requireTransition(sha(bytes) === plan.baseline_file_digest, 'config/scope/baseline/selector/global versions changed');
  const baseline = readBaselineEvidence(bytes);
  const { digest, ...body } = baseline;
  requireTransition(
    baseline.clear_id === `documentation-clear-${plan.work_id}-baseline-${suffix}` &&
      baseline.work_id === plan.work_id &&
      baseline.phase === 'baseline' &&
      baseline.status === 'pass' &&
      digest === plan.baseline_digest &&
      digest === canonicalJsonDigest(body),
    'baseline cycle differs',
  );

  return baseline;
}

function transitionAdmission(
  values: CliValues,
  root: string,
  config: ReturnType<typeof loadRuntimeConfig>,
  saved: TransitionOperation | null,
) {
  const frozenAdmission = saved?.plan.source_admission ?? null;
  const admitted = values['--forward-operation'] || frozenAdmission;
  requireTransition(
    !hasForwardOverlay(root) || admitted,
    'forward maintenance requires sealed administrative admission',
  );

  if (!admitted) return null;
  const targetPath = requiredTargetPath(values['--target-policy'] ?? frozenAdmission?.target_path);
  const admittedContext = loadProjectContext(root, config, values['--repository'], values['--project']);
  requireTransition(
    targetPath ===
      projectBindingFor(admittedContext, values['--project'])?.path_profile.paths.documentation_policy_path,
    'admitted target differs from configured canonical policy',
  );

  const verifiedAdmission = verifyForwardCandidateAdmission({
    root,
    payloadRoot: requiredAdmissionString(values['--payload-root'] ?? frozenAdmission?.payload_root, 'payload root'),
    operationId: requiredAdmissionString(
      values['--forward-operation'] ?? frozenAdmission?.operation_id,
      'operation ID',
    ),
    moduleUrl: import.meta.url,
    targetPath,
  });

  if (!isForwardAdmission(verifiedAdmission))
    throw Error('documentation policy transition: forward admission evidence is malformed');

  requireTransition(
    !frozenAdmission || canonicalJsonDigest(verifiedAdmission) === canonicalJsonDigest(frozenAdmission),
    'frozen administrative source admission differs',
  );

  return verifiedAdmission;
}

/** Owner authors policy; this command publishes only audit/checkpoints and its owned fence. */
export async function runDocumentationPolicyTransition(
  args: string[],
  { onPhase }: { readonly onPhase?: (phase: string) => void } = {},
): Promise<Record<string, CanonicalJsonValue>> {
  const values = parse(args),
    root = values['--project-root'],
    access = requireSafeRepositoryAccess(root),
    config = loadRuntimeConfig(root);

  const operationPath = documentationPolicyTransitionPath(values['--work-id']);

  const saved = ['inspect', 'plan'].includes(values['--mode'])
    ? null
    : parseTransition(access.readBytes(operationPath, 'policy transition admission'));

  const sourceAdmission = transitionAdmission(values, root, config, saved);

  const databasePath = sessionHandoffDatabaseRelativePath(config);
  access.readBytes(databasePath, 'existing host database');

  const db = openCliWorkspaceDatabase(
    root,
    path.join(root, databasePath),
    deriveWorkspaceId(config.repository.repository_id, root),
    ['inspect', 'plan'].includes(values['--mode']),
  );

  try {
    if (['inspect', 'plan'].includes(values['--mode'])) {
      const operation = planning(values, root, access, config, db, sourceAdmission);

      if (values['--mode'] === 'plan')
        access.writeExclusive(operationPath, json(operation), 'policy transition operation');

      return {
        status: values['--mode'] === 'plan' ? 'planned' : 'inspect_ready_unauthorized',
        operation_path: operationPath,
        writes_policy: false,
      };
    }

    return await access.withExclusiveLockAsync(operationPath, 'policy transition', async () => {
      let bytes = access.readBytes(operationPath, 'policy transition'),
        operation = parseTransition(bytes);

      const plan = operation.plan;
      const { input, suffix, closeoutPath } = transitionTarget(plan, values, root);

      const verifyCloseout = async () => {
        const result = await executeDocumentationClearFromWork(input, 'verify');
        requireTransition(result.path === closeoutPath, 'closeout cycle differs');

        return result;
      };

      const save = async (changes: TransitionChanges): Promise<void> => {
        const next = seal({ ...operation, ...changes, revision: operation.revision + 1 });
        const parsedNext = parseTransition(Buffer.from(json(next)));
        await access.replaceAtomicAsync(operationPath, sha(bytes), json(next), 'policy transition phase');
        bytes = Buffer.from(json(next));
        operation = parsedNext;
      };

      const context = () => {
        requireTransition(
          runtimeConfigDigest(loadRuntimeConfig(root)) === plan.config_digest &&
            sha(access.readBytes(`.agent/work/${plan.work_id}/scope.json`, 'accepted scope')) ===
              plan.scope_file_digest &&
            sha(access.readBytes('.agent/active-runtime-selector.v1.json', 'selector')) === plan.selector_digest &&
            currentState(db, plan.workspace_id, root, config) === plan.state_digest,
          'config/scope/baseline/selector/global versions changed',
        );
        transitionBaseline(access, plan, suffix);
        const policy = access.readText(plan.policy_path, 'authored policy');
        requireTransition(
          policy === plan.old_policy_bytes || policy === plan.target_policy_bytes,
          'third policy bytes',
        );
        const expectedChangelog = plan.changelog_preimage + operation.events.map((event) => event.bytes).join('');
        const actual = access.readText(plan.changelog_path, 'current changelog');
        requireTransition(
          actual === plan.changelog_preimage || actual === expectedChangelog,
          'changelog preimage/suffix differs',
        );

        return { old: policy === plan.old_policy_bytes, expectedChangelog, actual };
      };

      const verifier: import('../src/host-state.ts').MaintenanceReleaseVerifier = {
        principal: 'vida-agent-documentation-policy-transition',
        projectIds: plan.project_ids,
        verify: async (held) => {
          const current = context();

          if (canonicalJsonDigest(held.binding) !== canonicalJsonDigest(plan.fence_binding)) return null;

          if (operation.phase === 'abandoned_no_effect') {
            if (!current.old || current.actual !== plan.changelog_preimage) return null;
          } else if (operation.phase === 'applied') {
            if (current.old || current.actual !== current.expectedChangelog) return null;
            await verifyCloseout();
          } else return null;

          return {
            schema: 'MaintenanceReleaseAuthorization/v1',
            principal: verifier.principal,
            fence_digest: canonicalJsonDigest(held),
            closure_digest: plan.fence_binding.closure_digest,
            bundle_digest: plan.bundle_digest,
          };
        },
      };

      const store = createCliHostStateStore(db, plan.workspace_id, undefined, undefined, undefined, verifier, root);
      const current = context();

      const restore = values['--mode'] === 'restore';

      const assertNoEffect = () => {
        requireTransition(
          current.old &&
            current.actual === plan.changelog_preimage &&
            operation.events.length === 0 &&
            operation.closeout === null,
          'actual rollback forbidden; resume forward',
        );
      };

      if (restore) assertNoEffect();

      if (operation.maintenance_released) {
        requireTransition(['applied', 'abandoned_no_effect'].includes(operation.phase), 'terminal phase differs');

        if (operation.phase === 'applied') await verifyCloseout();

        return { status: operation.phase, rollback_performed: false, writes_policy: false };
      }

      const held = store.readMaintenanceFence();
      const own = held && canonicalJsonDigest(held.binding) === canonicalJsonDigest(plan.fence_binding);

      const release = async () => {
        requireTransition(held !== null, 'maintenance fence is unavailable for release');

        if (held.status === 'held') await store.releaseMaintenanceFence({ fence: held, token: plan.token });
        else requireTransition(held.status === 'released', 'release state differs');
        onPhase?.('released');
        await save({ maintenance_released: true });

        return { status: operation.phase, rollback_performed: false, writes_policy: false };
      };

      const abandon = async () => {
        requireTransition(
          plan.added_maps.every((entry) => sha(access.readBytes(entry.path, 'unchanged map')) === entry.sha256),
          'actual rollback forbidden; resume forward',
        );

        if (access.fileExists(closeoutPath, 'no-effect closeout absence'))
          throw Error('documentation policy transition: closeout exists; cleanup is not no-effect');
        requireTransition(!held || held.status === 'released' || own, 'foreign fence');
        await save({ phase: 'abandoned_no_effect', maintenance_released: !own });

        if (!own) return { status: 'abandoned_no_effect', rollback_performed: false, writes_policy: false };

        return release();
      };

      const acquire = async () => {
        requireTransition(
          current.old &&
            plan.added_maps.every((entry) => sha(access.readBytes(entry.path, 'pre-edit map')) === entry.sha256),
          'policy/maps edited before fence',
        );
        store.acquireMaintenanceFenceWithRecordedToken(plan.fence_binding, plan.token);
        onPhase?.('fence_acquired');
        await save({ phase: 'fenced' });
        onPhase?.('fenced');

        return { status: 'author_policy_required', maintenance_held: true, writes_policy: false };
      };

      const publish = async () => {
        if (!operation.events.length) {
          const baseline = transitionBaseline(access, plan, suffix);

          const scope = readScopeEvidence(
            Buffer.from(access.readText(`.agent/work/${plan.work_id}/scope.json`, 'scope')),
          );

          const before = [...baseline.documents, ...plan.added_maps];

          const events = before.flatMap((entry) => {
            const after = sha(access.readBytes(entry.path, 'governed current document'));

            if (after === entry.sha256) return [];
            requireTransition(scope.allowed_paths.includes(entry.path), 'unscoped documentation mutation');
            const event = buildTransitionEvent(plan, entry.path, entry.sha256, after);
            requireTransition(validEvent(event), 'event schema invalid');

            return [{ path: entry.path, bytes: JSON.stringify(event) + '\n' }];
          });

          requireTransition(
            events.some((event) => event.path === plan.policy_path),
            'policy change event absent',
          );
          await save({ events });
          onPhase?.('events_frozen');
        }

        await access.withExclusiveLockAsync(`${plan.changelog_path}.lock`, 'policy transition changelog', async () => {
          const latest = context();

          if (latest.actual === plan.changelog_preimage)
            await access.replaceAtomicAsync(
              plan.changelog_path,
              sha(Buffer.from(latest.actual)),
              latest.expectedChangelog,
              'documentation transition events',
            );
        });
        onPhase?.('events_published');

        if (!access.fileExists(closeoutPath, 'actual closeout'))
          await executeDocumentationClearFromWork(input, 'closeout');
        const result = await verifyCloseout();
        const closeout = { path: result.path, sha256: result.sha256, checkpoint_digest: result.checkpoint_digest };
        requireTransition(
          !operation.closeout || canonicalJsonDigest(operation.closeout) === canonicalJsonDigest(closeout),
          'closeout replay differs',
        );
        await save({ phase: 'applied', closeout });
        onPhase?.('applied');
      };

      const resume = async () => {
        requireTransition(held !== null, 'owned maintenance fence is unavailable');
        requireTransition(
          own && (held.status === 'held' || (held.status === 'released' && operation.phase === 'applied')),
          'own held fence or applied release required',
        );

        if (held.status === 'released') {
          await verifyCloseout();
          await save({ maintenance_released: true });

          return { status: 'applied', writes_policy: false, rollback_performed: false };
        }

        store.assertMaintenanceFence({ fence: held, token: plan.token });

        if (current.old) return { status: 'author_policy_required', maintenance_held: true, writes_policy: false };

        await publish();

        return release();
      };

      if (restore) return abandon();

      if (operation.phase === 'planned') return acquire();

      return resume();
    });
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}
