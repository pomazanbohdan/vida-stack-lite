import { lstatSync } from 'node:fs';
import path from 'node:path';
import { sharedValidator } from '../contracts/schema-registry.js';
import {
  checkpointSuffix,
  validateDocumentationClearCheckpointSchema as validCheckpoint,
} from './clear-checkpoint-validator.js';
import eventSchema from '../../schemas/documentation-change-event.v1.schema.json' with { type: 'json' };
import { canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { loadRuntimeConfig, runtimeConfigDigest } from '../config/runtime-config.js';
import { loadProjectContext, projectBindingFor } from '../config/project-context.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { documentationPolicyTransitionPreimages } from './policy-transition.js';
import {
  documentationRelativePath as relative,
  validateDocumentationPolicy,
  type DocumentationPolicy as Policy,
} from '../config/policy.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { sha256Hex as sha256, SHA256_HEX } from '../contracts/check-primitives.js';

type RecordValue = Record<string, unknown>;

type DocumentHash = { path: string; sha256: string; size: number };

export type DocumentationClearCheckpoint = {
  schema: 'DocumentationClearCheckpoint/v1';
  clear_id: string;
  work_id: string;
  source_revision: string;
  repository_id: string;
  project_id: string;
  project_context_digest: string;
  config_digest: string;
  scope_digest: string;
  policy_id: string;
  policy_path: string;
  policy_digest: string;
  inventory_digest: string;
  documents: DocumentHash[];
  baseline_path: string | null;
  baseline_digest: string | null;
  phase: 'baseline' | 'closeout';
  status: 'pass' | 'blocked' | 'not_required';
  required: boolean;
  gaps: string[];
  created_at: string;
  digest: string;
};

export type DocumentationClearInput = {
  repository_root: string;
  repository_id: string;
  project_id: string;
  work_id: string;
  source_revision: string;
  scope_paths: string[];
  phase: 'baseline' | 'closeout';
  baseline?: DocumentationClearCheckpoint;
  baseline_path?: string;
  cycle?: number;
};

const validEvent = sharedValidator(eventSchema, { strict: true, allErrors: true, formats: { 'date-time': true } });

export const within = (file: string, root: string): boolean => file === root || file.startsWith(root + '/');

const asRecord = (value: unknown): RecordValue => {
  if (!isPlainRecord(value)) throw new Error('documentation record invalid');

  return value;
};

const same = (left: unknown, right: unknown): boolean => canonicalJsonDigest(left) === canonicalJsonDigest(right);

function assertCheckpointDigest<T>(value: T): asserts value is DocumentationClearCheckpoint & T {
  if (!validCheckpoint(value)) throw new Error('documentation CLEAR checkpoint schema invalid');
  const { digest, ...body } = value;

  if (!SHA256_HEX.test(digest) || canonicalJsonDigest(body) !== digest)
    throw new Error('documentation CLEAR checkpoint digest invalid');

  if (Number.isNaN(Date.parse(value.created_at))) throw new Error('documentation CLEAR checkpoint timestamp invalid');
}

function assertBaselineCycle(baseline: DocumentationClearCheckpoint, file: string, workId: string, cycle = 1): void {
  assertCheckpointDigest(baseline);
  const suffix = checkpointSuffix(file, workId, 'baseline');

  if (Number(suffix) !== cycle || baseline.clear_id !== `documentation-clear-${baseline.work_id}-baseline-${suffix}`)
    throw new Error('documentation baseline cycle invalid');
}

function loadBoundPolicy(
  repositoryRoot: string,
  configuredPath: string,
  repositoryId: string,
  projectId: string,
  configId: string,
) {
  const access = requireSafeRepositoryAccess(repositoryRoot);
  const policyPath = relative(configuredPath);
  const raw = access.readBytes(policyPath, 'project documentation policy');

  const policy = validateDocumentationPolicy(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)),
    policyPath,
  );

  const projectIdentities = [projectId, repositoryId, configId];

  if (!projectIdentities.includes(String(policy.project_id)) && !String(policy.project_id).endsWith('/' + projectId))
    throw new Error('documentation policy project identity differs from current project');

  return { policy, digest: sha256(raw) };
}

function inventoryEntry(file: string) {
  try {
    return lstatSync(file);
  } catch (cause) {
    throw new Error('documentation inventory contains an unsupported path', { cause });
  }
}

function inventory(repositoryRoot: string, policy: Policy, access: ClearAccess) {
  const maps = new Set(policy.map_paths);
  const mapBodies = new Map<string, string>();
  const paths = new Set<string>([policy.source_path, ...policy.map_paths]);

  const visit = (directory: string): void => {
    const names = access.listFiles(directory, 'documentation inventory').slice().sort();

    for (const name of names) {
      const file = `${directory}/${name}`;
      const stat = inventoryEntry(path.join(repositoryRoot, file));

      if (stat.isSymbolicLink()) throw new Error('documentation inventory contains a reparse point');

      if (stat.isDirectory()) visit(file);
      else if (stat.isFile()) paths.add(file);
      else throw new Error('documentation inventory contains an unsupported path');
    }
  };

  for (const root of policy.canonical_roots) {
    access.assertDirectory(root, 'documentation canonical root');
    visit(root);
  }

  const documents: DocumentHash[] = [];

  for (const file of [...paths].sort()) {
    if (isExcluded(file, policy)) continue;
    const bytes = access.readBytes(file, 'documentation inventory file');

    if (maps.has(file)) mapBodies.set(file, bytes.toString('utf8'));
    documents.push({ path: file, sha256: sha256(bytes), size: bytes.byteLength });
  }

  return { documents, mapBodies };
}

type ClearAccess = ReturnType<typeof requireSafeRepositoryAccess>;

type ClearContext = ReturnType<typeof loadClearContext>;

function loadClearContext(input: DocumentationClearInput) {
  const config = loadRuntimeConfig(input.repository_root);

  if (config.repository.repository_id !== input.repository_id)
    throw new Error('documentation repository binding invalid');
  const context = loadProjectContext(input.repository_root, config, input.repository_id, input.project_id);
  const project = projectBindingFor(context, input.project_id);

  if (!project) throw new Error('documentation project binding missing');
  const policyPath = project.path_profile.paths.documentation_policy_path;

  const { policy, digest: policyDigest } = loadBoundPolicy(
    input.repository_root,
    policyPath,
    input.repository_id,
    input.project_id,
    config.config_id,
  );

  const scoped = [...new Set(input.scope_paths.map(relative))].sort();

  const binding = {
    work_id: input.work_id,
    source_revision: input.source_revision,
    repository_id: input.repository_id,
    project_id: input.project_id,
    project_context_digest: context.project_context_digest,
    config_digest: runtimeConfigDigest(config),
    scope_digest: canonicalJsonDigest(scoped),
    policy_id: policy.policy_id,
    policy_path: policyPath,
    policy_digest: policyDigest,
  };

  const roots = [...policy.canonical_roots, ...policy.map_paths, policy.source_path];
  const governed = scoped.filter((file) => roots.some((root) => within(file, root)));

  return { binding, policy, governed };
}

function isExcluded(file: string, policy: Policy) {
  return file === policy.changelog_path || policy.excluded_roots.some((root) => within(file, root));
}

function hasMapTarget(resolved: string, policy: Policy, knownPaths: ReadonlySet<string>, access: ClearAccess) {
  if (!policy.canonical_roots.some((root) => within(resolved, root))) return true;

  if (!isExcluded(resolved, policy)) return knownPaths.has(resolved);

  try {
    access.readBytes(resolved, 'excluded documentation map target');

    return true;
  } catch {
    return false;
  }
}

function collectMapGaps(
  policy: Policy,
  knownPaths: ReadonlySet<string>,
  mapBodies: ReadonlyMap<string, string>,
  access: ClearAccess,
  gaps: string[],
) {
  for (const mapPath of policy.map_paths) {
    const body = mapBodies.get(mapPath) ?? access.readText(mapPath, 'documentation map');

    for (const match of body.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/gu)) {
      const target = match[1]!;

      if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith('#')) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(mapPath), target));

      if (!hasMapTarget(resolved, policy, knownPaths, access)) gaps.push('GAP-DOCUMENTATION-MAP-001');
    }
  }
}

function collectCoverageGaps(
  input: DocumentationClearInput,
  { policy, governed }: ClearContext,
  documents: DocumentHash[],
  mapBodies: ReadonlyMap<string, string>,
  access: ClearAccess,
) {
  const gaps: string[] = [];
  const knownPaths = new Set(documents.map((document) => document.path));

  if (input.phase === 'closeout' && governed.some((file) => !knownPaths.has(file)))
    gaps.push('GAP-DOCUMENTATION-SCOPE-001');

  collectMapGaps(policy, knownPaths, mapBodies, access, gaps);

  if (policy.changelog_required && governed.length && !policy.changelog_path)
    gaps.push('GAP-DOCUMENTATION-CHANGELOG-001');

  return gaps;
}

function consistentBaseline(baseline: DocumentationClearCheckpoint) {
  return (
    baseline.status === (baseline.required ? 'pass' : 'not_required') &&
    baseline.gaps.length === 0 &&
    baseline.baseline_path === null &&
    baseline.baseline_digest === null &&
    baseline.inventory_digest === canonicalJsonDigest(baseline.documents) &&
    Date.parse(baseline.created_at) <= Date.now()
  );
}

function matchesBaselineIdentity(baseline: DocumentationClearCheckpoint, current: ClearContext['binding']) {
  return (
    baseline.work_id === current.work_id &&
    baseline.source_revision === current.source_revision &&
    baseline.repository_id === current.repository_id &&
    baseline.project_id === current.project_id &&
    baseline.project_context_digest === current.project_context_digest &&
    baseline.config_digest === current.config_digest &&
    baseline.scope_digest === current.scope_digest &&
    baseline.policy_id === current.policy_id &&
    baseline.policy_path === current.policy_path
  );
}

function baselineTransitions(
  input: DocumentationClearInput,
  { binding }: ClearContext,
  access: ClearAccess,
  gaps: string[],
): DocumentHash[] {
  const { baseline, baseline_path: baselinePath } = input;

  if (!baseline || !baselinePath || baseline.phase !== 'baseline') {
    gaps.push('GAP-DOCUMENTATION-BASELINE-001');

    return [];
  }

  assertBaselineCycle(baseline, baselinePath, input.work_id, input.cycle);
  const currentPolicyBytes = access.readBytes(binding.policy_path, 'current documentation policy');

  if (sha256(currentPolicyBytes) !== binding.policy_digest)
    throw new Error('documentation policy changed during closeout');
  const maps = documentationPolicyTransitionPreimages(input, baseline, currentPolicyBytes);

  if (
    !consistentBaseline(baseline) ||
    !matchesBaselineIdentity(baseline, binding) ||
    (baseline.policy_digest !== binding.policy_digest && maps.length === 0)
  )
    gaps.push('GAP-DOCUMENTATION-BASELINE-STALE-001');

  return maps;
}

function matchesChangeOperation(event: RecordValue) {
  if (event.path_after === null) return event.operation === 'delete';

  if (event.path_before === null) return event.operation === 'init';

  return ['finalize', 'move', 'rename', 'migrate-links'].includes(String(event.operation));
}

function indexChangelog(
  changelog: string,
  input: DocumentationClearInput,
  baseline: DocumentationClearCheckpoint,
  gaps: string[],
) {
  const changes = new Set<string>();
  const since = Date.parse(baseline.created_at);

  if (!changelog) return changes;

  for (const line of changelog.split(/\r?\n/u)) {
    const event = asRecord(JSON.parse(line));

    if (!validEvent(event)) {
      gaps.push('GAP-DOCUMENTATION-CHANGELOG-001');
      continue;
    }

    if (
      event.work_id === input.work_id &&
      event.source_revision === input.source_revision &&
      matchesChangeOperation(event) &&
      isStringValue(event.timestamp) &&
      Date.parse(event.timestamp) >= since
    ) {
      changes.add(JSON.stringify([event.path_before, event.path_after, event.before_sha256, event.after_sha256]));
    }
  }

  return changes;
}

function collectChangelogGaps(
  input: DocumentationClearInput,
  baseline: DocumentationClearCheckpoint,
  documents: DocumentHash[],
  transitionMaps: DocumentHash[],
  changelog: string,
  gaps: string[],
) {
  const changes = indexChangelog(changelog, input, baseline, gaps);
  const beforeByPath = new Map(baseline.documents.map((entry) => [entry.path, entry]));

  for (const entry of transitionMaps) {
    if (beforeByPath.has(entry.path)) throw new Error('policy transition map was already governed');
    beforeByPath.set(entry.path, { path: entry.path, sha256: entry.sha256, size: entry.size });
  }

  const afterByPath = new Map(documents.map((entry) => [entry.path, entry]));

  for (const file of new Set([...beforeByPath.keys(), ...afterByPath.keys()])) {
    const before = beforeByPath.get(file);
    const after = afterByPath.get(file);

    if (before?.sha256 === after?.sha256) continue;

    const key = JSON.stringify([
      before ? file : null,
      after ? file : null,
      before?.sha256 ?? '0'.repeat(64),
      after?.sha256 ?? '0'.repeat(64),
    ]);

    if (!changes.has(key)) {
      gaps.push('GAP-DOCUMENTATION-CHANGELOG-001');

      return;
    }
  }
}

function collectCloseoutGaps(
  input: DocumentationClearInput,
  context: ClearContext,
  documents: DocumentHash[],
  access: ClearAccess,
  gaps: string[],
) {
  const { policy } = context;
  const transitionMaps = baselineTransitions(input, context, access, gaps);

  if (input.baseline && policy.changelog_required && policy.changelog_path) {
    const changelog = access.readText(policy.changelog_path, 'documentation changelog').trim();
    collectChangelogGaps(input, input.baseline, documents, transitionMaps, changelog, gaps);
  }
}

export function produceDocumentationClearCheckpoint(input: DocumentationClearInput): DocumentationClearCheckpoint {
  const context = loadClearContext(input);
  const { policy, binding } = context;
  const access = requireSafeRepositoryAccess(input.repository_root);
  const { documents, mapBodies } = inventory(input.repository_root, policy, access);
  const gaps = collectCoverageGaps(input, context, documents, mapBodies, access);

  if (input.phase === 'closeout') collectCloseoutGaps(input, context, documents, access, gaps);

  const required = policy.required;
  const status: DocumentationClearCheckpoint['status'] = gaps.length ? 'blocked' : required ? 'pass' : 'not_required';

  const body = {
    schema: 'DocumentationClearCheckpoint/v1' as const,
    clear_id: `documentation-clear-${input.work_id}-${input.phase}-${String(input.cycle ?? 1).padStart(4, '0')}`,
    ...binding,
    inventory_digest: canonicalJsonDigest(documents),
    documents,
    baseline_path:
      input.phase === 'closeout' && input.baseline_path !== undefined ? relative(input.baseline_path) : null,
    baseline_digest: input.phase === 'closeout' ? (input.baseline?.digest ?? null) : null,
    phase: input.phase,
    status,
    required,
    gaps: [...new Set(gaps)].sort(),
    created_at: new Date().toISOString(),
  };

  const checkpoint = { ...body, digest: canonicalJsonDigest(body) };
  assertCheckpointDigest(checkpoint);

  return checkpoint;
}

function requireCurrentCheckpoint(checkpoint: DocumentationClearCheckpoint, current: DocumentationClearCheckpoint) {
  for (const key of [
    'clear_id',
    'work_id',
    'source_revision',
    'repository_id',
    'project_id',
    'project_context_digest',
    'config_digest',
    'scope_digest',
    'policy_id',
    'policy_path',
    'policy_digest',
    'inventory_digest',
    'documents',
    'required',
    'status',
    'baseline_path',
    'baseline_digest',
  ] as const)
    if (!same(checkpoint[key], current[key])) throw new Error(`documentation CLEAR ${key} is stale`);
}

export function validateDocumentationClearCheckpoint(
  checkpoint: unknown,
  input: Omit<DocumentationClearInput, 'phase' | 'baseline'>,
): DocumentationClearCheckpoint {
  assertCheckpointDigest(checkpoint);

  if (checkpoint.phase !== 'closeout' || checkpoint.status === 'blocked')
    throw new Error('documentation CLEAR checkpoint is not ready');

  if (!checkpoint.baseline_path || !checkpoint.baseline_digest) throw new Error('documentation baseline missing');
  const suffix = checkpointSuffix(checkpoint.baseline_path, input.work_id, 'baseline');

  if (input.cycle !== undefined && input.cycle !== Number(suffix))
    throw new Error('documentation baseline cycle invalid');
  const access = requireSafeRepositoryAccess(input.repository_root);

  const baseline: unknown = JSON.parse(access.readText(relative(checkpoint.baseline_path), 'documentation baseline'));

  assertCheckpointDigest(baseline);

  if (
    baseline.digest !== checkpoint.baseline_digest ||
    Date.parse(baseline.created_at) > Date.parse(checkpoint.created_at)
  )
    throw new Error('documentation baseline binding stale');

  const current = produceDocumentationClearCheckpoint({
    ...input,
    phase: 'closeout',
    baseline,
    baseline_path: checkpoint.baseline_path,
    cycle: Number(suffix),
  });

  requireCurrentCheckpoint(checkpoint, current);

  return checkpoint;
}

type ClearMode = 'baseline' | 'closeout' | 'verify';

function selectCycle(names: readonly string[], mode: ClearMode): number {
  const baselines: number[] = [];
  const closed = new Set<number>();

  for (const name of names) {
    const match = /^documentation-(baseline|closeout)-(\d{4})\.v1\.json$/u.exec(name);

    if (!match) continue;
    const cycle = Number(match[2]);

    if (match[1] === 'baseline') baselines.push(cycle);
    else closed.add(cycle);
  }

  if (mode === 'verify') return Math.max(0, ...closed);

  if (mode === 'baseline') return Math.max(0, ...baselines) + 1;

  return baselines.reduce((latest, cycle) => (closed.has(cycle) ? latest : Math.max(latest, cycle)), 0);
}

function attachBaseline(access: ClearAccess, baselinePath: string, checkpointInput: DocumentationClearInput) {
  const baseline: unknown = JSON.parse(access.readText(baselinePath, 'documentation baseline'));

  if (validCheckpoint(baseline)) {
    checkpointInput.baseline = baseline;
    checkpointInput.baseline_path = baselinePath;
  } else if (isPlainRecord(baseline) && baseline.phase === 'baseline')
    throw new Error('documentation CLEAR checkpoint schema invalid');
}

export async function executeDocumentationClearOperation(
  input: Omit<DocumentationClearInput, 'phase' | 'baseline' | 'baseline_path'>,
  mode: ClearMode,
): Promise<{ status: string; path: string; sha256: string; checkpoint_digest: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(input.work_id)) throw new Error('documentation work id invalid');
  const workPath = `.agent/work/${input.work_id}`;
  const access = requireSafeRepositoryAccess(input.repository_root);
  const names = access.listFiles(workPath, 'documentation checkpoint directory');

  const cycle = selectCycle(names, mode);

  if (cycle < 1 || cycle > 9999) throw new Error('documentation checkpoint cycle missing or exhausted');
  const suffix = String(cycle).padStart(4, '0');
  const baselinePath = `${workPath}/documentation-baseline-${suffix}.v1.json`;
  const closeoutPath = `${workPath}/documentation-closeout-${suffix}.v1.json`;

  if (mode === 'verify') {
    const bytes = access.readBytes(closeoutPath, 'documentation closeout');
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const checkpoint = validateDocumentationClearCheckpoint(parsed, { ...input, cycle });

    return { status: 'verified', path: closeoutPath, sha256: sha256(bytes), checkpoint_digest: checkpoint.digest };
  }

  const checkpointInput: DocumentationClearInput = {
    ...input,
    cycle,
    phase: mode,
  };

  if (mode === 'closeout') attachBaseline(access, baselinePath, checkpointInput);

  const checkpoint = produceDocumentationClearCheckpoint(checkpointInput);

  if (checkpoint.status === 'blocked') throw new Error(`documentation CLEAR blocked: ${checkpoint.gaps.join(', ')}`);
  const target = mode === 'baseline' ? baselinePath : closeoutPath;
  const content = JSON.stringify(checkpoint, null, 2) + '\n';
  const bytes = Buffer.from(content);
  const creator = await access.prepareExclusiveCreation();
  await creator.ensureDirectory('.agent', 'documentation state root');
  await creator.ensureDirectory('.agent/work', 'documentation work root');
  await creator.ensureDirectory(workPath, 'documentation work');
  await creator.writeExclusive(target, content, 'documentation checkpoint');

  return { status: checkpoint.status, path: target, sha256: sha256(bytes), checkpoint_digest: checkpoint.digest };
}

export async function executeDocumentationClearFromWork(
  input: Omit<DocumentationClearInput, 'phase' | 'baseline' | 'baseline_path' | 'scope_paths'>,
  mode: ClearMode,
): Promise<{ status: string; path: string; sha256: string; checkpoint_digest: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(input.work_id)) throw new Error('documentation work id invalid');
  const access = requireSafeRepositoryAccess(input.repository_root);
  const scope = asRecord(JSON.parse(access.readText(`.agent/work/${input.work_id}/scope.json`, 'accepted work scope')));
  const paths = scope.allowed_paths;

  if (
    scope.schema !== 'ImplementationScope/v1' ||
    scope.work_id !== input.work_id ||
    scope.source_revision !== input.source_revision ||
    !Array.isArray(paths) ||
    !paths.every((entry: unknown): entry is string => isStringValue(entry))
  )
    throw new Error('documentation work scope binding invalid');

  return executeDocumentationClearOperation({ ...input, scope_paths: paths }, mode);
}

export function verifyDocumentationClearReference(
  input: Omit<DocumentationClearInput, 'phase' | 'baseline' | 'baseline_path'> & {
    readonly reference_path: string;
    readonly reference_sha256: string;
    readonly reference_id: string;
    readonly expected_cycle: number;
  },
): DocumentationClearCheckpoint {
  const suffix = checkpointSuffix(input.reference_path, input.work_id, 'closeout');

  if (Number(suffix) !== input.expected_cycle) throw new Error('documentation CLEAR reference generation invalid');
  const access = requireSafeRepositoryAccess(input.repository_root);
  const bytes = access.readBytes(input.reference_path, 'documentation CLEAR reference');

  if (sha256(bytes) !== input.reference_sha256) throw new Error('documentation CLEAR reference bytes changed');

  const checkpoint = asRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));

  if (checkpoint.clear_id !== input.reference_id) throw new Error('documentation CLEAR reference identity invalid');

  if (
    checkpoint.baseline_path !== `.agent/work/${input.work_id}/documentation-baseline-${suffix}.v1.json` ||
    checkpoint.clear_id !== `documentation-clear-${input.work_id}-closeout-${suffix}`
  )
    throw new Error('documentation CLEAR reference cycle invalid');

  return validateDocumentationClearCheckpoint(checkpoint, input);
}
