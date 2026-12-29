import { lstatSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import {
  PATH_PROFILE_KEYS,
  loadRuntimeConfig,
  productModelForRuntimeConfig,
  runtimeConfigDigest,
  type AgentRuntimeConfig,
  type PathProfileKey,
  type PathProfileOverride,
  type ProcessingScope,
  type RepositoryMode,
  type TrustedPathProfileOverride,
} from './runtime-config.js';
import type { ProductDefinition, ProductModelDefinition } from './product-model.js';
import { canonicalJsonDigest, freezeJsonValue } from '../contracts/public-ingress.js';
import { isRecord } from '../contracts/forward-controller-values.js';
import { isStringValue } from '../contracts/predicate-primitives.js';

export const pathProfileGap = 'GAP-RTNEW-PATH-PROFILE-001' as const;

export class PathProfileError extends Error {
  readonly code = pathProfileGap;
  constructor(message: string) {
    super(message);
    this.name = 'PathProfileError';
  }
}

export type PathProfileLayer = 'root-config' | 'tenant-config' | 'project-config' | 'trusted-override';

export interface PathProfileProvenance {
  readonly layer: PathProfileLayer;
  readonly pointer: string;
}

export interface ResolvedPathProfile {
  readonly schema: 'ResolvedPathProfile/v1';
  readonly repository_root: string;
  readonly repository_mode: RepositoryMode;
  readonly processing_scope: ProcessingScope;
  readonly scope_id: string;
  readonly registry_hash: string | null;
  readonly path_config_hash: string;
  readonly path_identities: Readonly<Record<PathProfileKey, string | null>>;
  readonly paths: Readonly<Record<PathProfileKey, string>>;
  readonly resolved_paths: Readonly<Record<PathProfileKey, string>>;
  readonly provenance: Readonly<Record<PathProfileKey, PathProfileProvenance>>;
  readonly digest: string;
}

export interface ProjectPathBindings {
  readonly schema: 'ProjectPathBindings/v1';
  readonly repository_root: string;
  readonly contour: string;
  readonly provider: 'agent-runtime.config.v1.yaml';
  readonly repository_mode: RepositoryMode;
  readonly processing_scope: ProcessingScope;
  readonly digest: string;
  readonly paths: readonly {
    readonly kind: PathProfileKey;
    readonly relative: string;
    readonly resolved: string;
    readonly expected_type: 'directory' | 'file' | 'file-parent';
    readonly source: PathProfileLayer;
    readonly source_pointer: string;
  }[];
}

export interface ProjectContext {
  readonly schema: 'ProjectContext/v1';
  readonly source: 'runtime-config';
  readonly config_digest: string;
  readonly registry_hash: string;
  readonly integrations_digest: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly repository_title: string;
  readonly product_model?: ProductModelDefinition;
  /** Every selected project is represented; there is no implicit primary project. */
  readonly project_bindings: readonly ProjectContextProjectBinding[];
  readonly integration_bindings: readonly ProjectIntegrationBinding[];
  readonly path_profiles: readonly ResolvedPathProfile[];
  readonly path_bindings: readonly ProjectPathBindings[];
  readonly project_context_digest: string;
  readonly path_bindings_digest: string;
}

export interface ProjectContextProjectBinding {
  readonly schema: 'ProjectContextProjectBinding/v1';
  readonly project_id: string;
  readonly project_title: string;
  readonly task_prefix: string;
  readonly code_selectors: readonly string[];
  readonly delivery_group: string;
  readonly project_root: string;
  readonly product_definition?: ProductDefinition;
  readonly integration_binding: ProjectIntegrationBinding;
  readonly path_profile: ResolvedPathProfile;
  readonly path_bindings: ProjectPathBindings;
}

interface ProjectIntegrationBinding {
  readonly schema: 'ProjectIntegrationBinding/v1';
  readonly project_id: string;
  readonly provider_id: string;
  readonly provider: string;
  readonly tenant_id: string;
  readonly namespace: string;
  readonly digest: string;
}

export interface PathProfileResolutionOptions {
  readonly processing_scope?: ProcessingScope;
  readonly repository_id?: string;
  readonly project_id?: string;
  readonly trusted_override?: TrustedPathProfileOverrideInput | undefined;
}

export interface ProjectSetContextOptions {
  readonly trusted_overrides?: Readonly<Record<string, TrustedPathProfileOverrideInput | undefined>>;
}

/**
 * The project registry is deliberately path based.  Provider tenant or
 * namespace values do not participate in repository project identity.
 */
export interface ProjectPathResolutionEntry {
  readonly project_id: string;
  readonly project_root?: string;
  readonly path_overrides?: Readonly<{ project_root?: string }>;
  readonly product_paths?: readonly string[];
}

export interface ProjectPathResolutionOptions {
  readonly platform?: 'win32' | 'posix';
  /** Resolve an equal-deepest shared root for this explicitly selected member. */
  readonly selected_project_id?: string;
}

export interface ProjectPathResolution {
  readonly project_id: string;
  readonly project_root: string;
  readonly specificity: number;
}

export interface ProjectPathMembership {
  readonly project_ids: readonly string[];
  readonly project_root: string | null;
  readonly specificity: number;
}

const PATH_KEYS: readonly PathProfileKey[] = Object.freeze([...PATH_PROFILE_KEYS]);
const HARD_LINK_CHECK_KINDS = new Set(['file', 'file-parent']);
const TRUSTED_PROJECT_CONTEXTS = new WeakSet<object>();
const TRUSTED_PATH_PROFILE_OVERRIDES = new WeakMap<object, PathProfileOverridePayload>();
const TRUSTED_PATH_PROFILES = new WeakSet<object>();
const testTrustedPathProfileOverride = Symbol('testTrustedPathProfileOverride');

interface TestTrustedPathProfileOverride {
  readonly [testTrustedPathProfileOverride]: true;
}

interface PathProfileOverridePayload {
  readonly schema?: unknown;
  readonly scope_id?: unknown;
  readonly paths?: unknown;
}

type TrustedPathProfileOverrideInput = TrustedPathProfileOverride | TestTrustedPathProfileOverride;

type AncestorState = { readonly current: string };

type SelectedProject = { readonly repositoryId?: string; readonly projectId?: string };

const noop = (): void => undefined;

function all(...conditions: readonly boolean[]): boolean {
  return conditions.every(Boolean);
}

function any(...conditions: readonly boolean[]): boolean {
  return conditions.some(Boolean);
}

function mapPathProfileKeys<T>(create: (key: PathProfileKey) => T): Record<PathProfileKey, T> {
  const record: Partial<Record<PathProfileKey, T>> = {};
  PATH_KEYS.forEach((key) => {
    record[key] = create(key);
  });

  if (!hasEveryPathProfileKey(record)) failPath('path profile record is incomplete');

  return record;
}

function hasEveryPathProfileKey<T>(value: Partial<Record<PathProfileKey, T>>): value is Record<PathProfileKey, T> {
  return PATH_KEYS.every((key) => Object.hasOwn(value, key));
}

function choose<T>(condition: boolean, whenTrue: () => T, whenFalse: () => T): T {
  return condition ? whenTrue() : whenFalse();
}

function invalidPathSegment(segment: string): boolean {
  return [
    !segment,
    segment.includes(':'),
    /[. ]$/.test(segment),
    /~[0-9]+(?:[.][^/]*)?$/i.test(segment),
    /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(segment),
  ].some(Boolean);
}

function failPath(message: string): never {
  throw new PathProfileError(pathProfileGap + ': ' + message);
}

function normalizeProjectRoot(value: string | undefined, label: string): string {
  const root = value === undefined ? '.' : value;
  enforce(isStringValue(root) && root.length > 0, label + ' must be a non-empty relative path');
  enforce(!path.posix.isAbsolute(root) && !root.includes('\\'), label + ' must be repository-relative');
  const normalized = root === '.' ? '.' : root.replace(/\/+$/, '');
  enforce(
    normalized === '.' ||
      normalized.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..'),
    label + ' contains an unsafe path segment',
  );
  enforce(
    normalized === '.' ||
      normalized.split('/').every((segment) => !invalidPathSegment(segment) && !/\p{Cc}/u.test(segment)),
    label + ' contains an unsafe path segment',
  );

  return normalized;
}

function normalizeRepositoryPath(value: string): string {
  enforce(isStringValue(value) && value.length > 0, 'repository path must be a non-empty relative path');
  enforce(!path.posix.isAbsolute(value) && !value.includes('\\'), 'repository path must be relative');
  const normalized = value.replace(/\/+$/, '');
  enforce(
    normalized === '.' ||
      normalized
        .split('/')
        .every(
          (segment) =>
            segment.length > 0 &&
            segment !== '.' &&
            segment !== '..' &&
            !invalidPathSegment(segment) &&
            !/\p{Cc}/u.test(segment),
        ),
    'repository path contains an unsafe path segment',
  );

  return normalized;
}

const nativePathPlatform = process.platform === 'win32' ? 'win32' : 'posix';

type PathCandidate = Required<Pick<ProjectPathResolutionEntry, 'project_id' | 'project_root' | 'product_paths'>> & {
  readonly specificity: number;
};

function configuredRoot(project: ProjectPathResolutionEntry): string | undefined {
  return project.project_root ?? project.path_overrides?.project_root;
}

/** Resolve membership at the deepest matching configured project root. */
export function resolveProjectPathMembership(
  projects: readonly ProjectPathResolutionEntry[],
  repositoryPath: string,
  options: ProjectPathResolutionOptions = {},
): ProjectPathMembership {
  return resolvePathIndex(projects, repositoryPath, options).membership;
}

function configuredProductPaths(project: ProjectPathResolutionEntry): string[] {
  return (project.product_paths ?? []).map((entry) => normalizeProjectRoot(entry, 'product path'));
}

function resolvePathIndex(
  projects: readonly ProjectPathResolutionEntry[],
  repositoryPath: string,
  options: ProjectPathResolutionOptions,
) {
  enforce(projects.length > 0, 'projects must be non-empty');
  const platform = options.platform ?? nativePathPlatform;
  const fold = (value: string): string => (platform === 'win32' ? value.toLowerCase() : value);
  const roots = new Map<string, string>();

  const candidates = projects.map((project) => {
    const id = identity(project.project_id, 'project id');
    enforce(!roots.has(id), 'project id is duplicated: ' + id);
    const configured = configuredRoot(project);
    enforce(configured !== undefined || projects.length === 1, 'multi-project entries require explicit project roots');
    const root = normalizeProjectRoot(configured, 'project root');
    roots.set(id, root);

    return {
      project_id: id,
      configured,
      project_root: root,
      specificity: root === '.' ? 0 : root.split('/').length,
      product_paths: configuredProductPaths(project),
    };
  });

  const target = fold(normalizeRepositoryPath(repositoryPath));
  const hasProductPaths = candidates.some((candidate) => candidate.product_paths.length > 0);

  const membership = hasProductPaths
    ? productMembership(candidates, target, platform)
    : rootMembership(candidates, target, fold);

  enforce(projects.length === candidates.length, 'projects changed during membership resolution');
  candidates.forEach((candidate, index) => {
    const project = projects[index];
    enforce(project !== undefined, 'selected project is not configured');
    const paths = configuredProductPaths(project);
    enforce(
      paths.length === candidate.product_paths.length && paths.every((path, i) => path === candidate.product_paths[i]),
      'product paths changed during membership resolution',
    );
    enforce(project.project_id === candidate.project_id, 'selected project is not configured');
    enforce(configuredRoot(project) === candidate.configured, 'project root changed during membership resolution');
  });

  return { membership, roots };
}

function rootMembership(
  candidates: readonly PathCandidate[],
  target: string,
  fold: (value: string) => string,
): ProjectPathMembership {
  const matches = candidates.filter((candidate) => {
    const root = fold(candidate.project_root);

    return root === '.' || target === root || target.startsWith(root + '/');
  });

  if (matches.length === 0)
    return Object.freeze({ project_ids: Object.freeze([]), project_root: null, specificity: -1 });
  const deepest = Math.max(...matches.map((candidate) => candidate.specificity));
  const selected = matches.filter((candidate) => candidate.specificity === deepest);

  return Object.freeze({
    project_ids: Object.freeze(selected.map((candidate) => candidate.project_id).sort()),
    project_root: selected[0]!.project_root,
    specificity: deepest,
  });
}

function productMembership(
  projects: readonly PathCandidate[],
  target: string,
  platform: 'win32' | 'posix',
): ProjectPathMembership {
  const ids = new Set<string>();
  const roots = new Set<string>();
  let specificity = -1;

  projects.forEach((project) => {
    for (const value of [project.project_root, ...project.product_paths]) {
      const depth = value === '.' ? 0 : value.split('/').length;

      if (!repositoryPathMatches(target, value, platform)) continue;
      ids.add(project.project_id);
      roots.add(project.project_root);
      specificity = Math.max(specificity, depth);
    }
  });

  return Object.freeze({
    project_ids: Object.freeze([...ids].sort()),
    project_root: roots.size === 1 ? roots.values().next().value! : null,
    specificity,
  });
}

function repositoryPathMatches(target: string, selector: string, platform: 'win32' | 'posix'): boolean {
  if (selector === '.') return true;

  if (/[?*]/.test(selector)) return productGlob(selector).test(target);
  const literal = platform === 'win32' ? selector.toLowerCase() : selector;

  return target === literal || target.startsWith(literal + '/');
}

function productGlob(normalized: string): RegExp {
  let expression = '^';

  for (let index = 0; index < normalized.length; index++) {
    const character = normalized[index]!;
    const next = normalized[index + 1];

    if (character === '*' && next === '*') {
      if (normalized[index + 2] === '/') {
        expression += '(?:[^/]+/)*';
        index += 2;
      } else {
        expression += '.*';
        index++;
      }
    } else if (character === '*') expression += '[^/]*';
    else if (character === '?') expression += '[^/]';
    else expression += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
  }

  return new RegExp(expression + '$');
}

/** A path is eligible for this selected project when it belongs to its deepest root or is repository-shared. */
export function projectMayScopeRepositoryPath(
  projects: readonly ProjectPathResolutionEntry[],
  repositoryPath: string,
  projectId: string,
  options: ProjectPathResolutionOptions = {},
): boolean {
  const { membership, roots } = resolvePathIndex(projects, repositoryPath, options);
  enforce(roots.has(projectId), 'selected project is not configured');

  return membership.project_ids.length === 0 || membership.project_ids.includes(projectId);
}

/** Resolve a work path from the explicit selected set, failing closed on multiple eligible projects. */
export function resolveSelectedProjectForRepositoryPath(
  projects: readonly ProjectPathResolutionEntry[],
  repositoryPath: string,
  selectedProjectIds: readonly string[],
  options: ProjectPathResolutionOptions = {},
): ProjectPathResolution {
  const ids = normalizeProjectIds(selectedProjectIds);
  const { membership, roots } = resolvePathIndex(projects, repositoryPath, options);
  enforce(
    ids.every((projectId) => roots.has(projectId)),
    'selected project is not configured',
  );

  const members = new Set(membership.project_ids);
  const candidates = members.size === 0 ? ids : ids.filter((projectId) => members.has(projectId));

  enforce(candidates.length > 0, 'repository path is outside the selected projects');
  enforce(candidates.length === 1, 'repository path has ambiguous selected project membership');

  return selectedPath(candidates[0]!, roots, membership.specificity);
}

/** Resolve the deepest project root, requiring an explicit member for shared equal-depth roots. */
export function resolveProjectForRepositoryPath(
  projects: readonly ProjectPathResolutionEntry[],
  repositoryPath: string,
  options: ProjectPathResolutionOptions = {},
): ProjectPathResolution {
  const { membership, roots } = resolvePathIndex(projects, repositoryPath, options);
  enforce(membership.project_ids.length > 0, 'repository path is not covered by a configured project');
  const selectedProjectId = options.selected_project_id;

  const candidates =
    selectedProjectId === undefined
      ? membership.project_ids
      : membership.project_ids.filter((projectId) => projectId === selectedProjectId);

  enforce(candidates.length === 1, 'repository path has ambiguous project roots at equal specificity');

  return selectedPath(candidates[0]!, roots, membership.specificity);
}

function selectedPath(
  project_id: string,
  roots: ReadonlyMap<string, string>,
  specificity: number,
): ProjectPathResolution {
  const project_root = roots.get(project_id);
  enforce(project_root !== undefined, 'selected project is not configured');

  return Object.freeze({ project_id, project_root, specificity });
}

/** Canonical project membership for task and maintenance bindings. */
export function normalizeProjectIds(projectIds: readonly string[]): readonly string[] {
  enforce(Array.isArray(projectIds) && projectIds.length > 0, 'project ids must be non-empty');

  const values = projectIds.map((id) => identity(id, 'project id'));

  return Object.freeze([...new Set(values)].sort());
}

function enforce(condition: boolean, message: string): asserts condition {
  choose(condition, noop, () => failPath(message));
}

function issueTrustedPathProfileOverride(input: TrustedPathProfileOverride): TrustedPathProfileOverride {
  const issuedOverride = freezeJsonValue(input);
  TRUSTED_PATH_PROFILE_OVERRIDES.set(issuedOverride, issuedOverride);

  return issuedOverride;
}

/** @internal Test-only capability issuer; never re-export from the package root. */
export function issueTestTrustedPathProfileOverride(input: unknown): TestTrustedPathProfileOverride {
  if (!objectLike(input)) failPath('trusted path override must be an object');

  const issuedOverride = Object.freeze<TestTrustedPathProfileOverride>({ [testTrustedPathProfileOverride]: true });
  TRUSTED_PATH_PROFILE_OVERRIDES.set(issuedOverride, freezeJsonValue(input));

  return issuedOverride;
}

function objectLike(value: unknown): value is PathProfileOverridePayload {
  return isRecord(value);
}

function isPathProfileKey(value: string): value is PathProfileKey {
  return PATH_KEYS.some((key) => key === value);
}

function issued(value: unknown, registry: WeakSet<object>): boolean {
  return objectLike(value) && registry.has(value);
}

function isIssuedPathProfile(value: unknown): value is ResolvedPathProfile {
  return issued(value, TRUSTED_PATH_PROFILES);
}

function isIssuedProjectContext(value: unknown): value is ProjectContext {
  return issued(value, TRUSTED_PROJECT_CONTEXTS);
}

export function requireAbsoluteRepositoryRoot(repositoryRoot: string): string {
  enforce(isStringValue(repositoryRoot), 'trusted repository root must be absolute');
  enforce(path.isAbsolute(repositoryRoot), 'trusted repository root must be absolute');
  const resolved = path.resolve(repositoryRoot);
  enforce(resolved === repositoryRoot, 'trusted repository root must be canonical');

  return resolved;
}

function normalizeRelativePath(value: unknown, label: string): string {
  if (!isStringValue(value) || value.length === 0) failPath(label + ' must be a non-empty relative path');
  const relative = value;
  enforce(
    !any(/\p{Cc}/u.test(relative), /[<>"|?*]/.test(relative), path.isAbsolute(relative), relative.includes('\\')),
    label + ' is not a safe repository-relative path',
  );
  const normalized = path.posix.normalize(relative.replaceAll('\\', '/'));
  const parts = relative === '.' ? [] : relative.split('/');
  enforce(!parts.some((part) => part.toLowerCase() === '.git'), label + ' may not target .git');
  enforce(
    all(normalized !== '..', !normalized.startsWith('../'), relative === '.' || normalized !== '.'),
    label + ' contains an unsafe path segment',
  );
  enforce(!parts.some((part) => invalidPathSegment(part)), label + ' contains an unsafe path segment');

  return normalized;
}

function containedPath(repositoryRoot: string, relative: string): string {
  const root = requireAbsoluteRepositoryRoot(repositoryRoot);

  return path.resolve(root, relative);
}

function inspectAncestor(state: AncestorState, segment: string, target: string, label: string): AncestorState {
  const current = path.join(state.current, segment);
  const stat = lstatSync(current, { throwIfNoEntry: false });

  return choose<AncestorState>(
    stat === undefined,
    () => ({ current }),
    () => {
      enforce(
        all(!stat!.isSymbolicLink(), any(current === target, stat!.isDirectory())),
        label + ' contains a reparse or non-directory ancestor',
      );

      return { current };
    },
  );
}

function assertNoReparseAncestors(repositoryRoot: string, target: string, label: string): void {
  const root = requireAbsoluteRepositoryRoot(repositoryRoot);
  const relative = path.relative(root, target);
  const segments = relative.split(path.sep);
  segments.unshift('');
  segments.reduce((state, segment) => inspectAncestor(state, segment, target, label), { current: root });
}

function expectedType(key: PathProfileKey): 'directory' | 'file' | 'file-parent' {
  const file = any(
    key === 'documentation_policy_path',
    key === 'documentation_map_path',
    key === 'documentation_index_path',
  );

  return choose(
    key === 'wiki_path',
    () => 'file-parent' as const,
    () =>
      choose(
        file,
        () => 'file' as const,
        () => 'directory' as const,
      ),
  );
}

function validatePresentTarget(
  target: string,
  kind: 'directory' | 'file' | 'file-parent',
  label: string,
  stat: BigIntStats,
) {
  enforce(
    choose(
      kind === 'directory',
      () => stat.isDirectory(),
      () => stat.isFile(),
    ),
    choose(
      kind === 'directory',
      () => label + ' must be a directory',
      () => label + ' must be a file',
    ),
  );
  enforce(!HARD_LINK_CHECK_KINDS.has(kind) || !(stat.nlink > 1n), label + ' must not be hard-linked');

  return { resolved: target, identity: String(stat.dev) + ':' + String(stat.ino) };
}

function validatePathTarget(
  repositoryRoot: string,
  relative: string,
  kind: 'directory' | 'file' | 'file-parent',
  required: boolean,
  label: string,
): { readonly resolved: string; readonly identity: string | null } {
  const target = containedPath(repositoryRoot, relative);
  assertNoReparseAncestors(repositoryRoot, target, label);
  const stat = lstatSync(target, { throwIfNoEntry: false, bigint: true });

  return choose<{ readonly resolved: string; readonly identity: string | null }>(
    stat === undefined,
    () =>
      choose(
        required,
        () => failPath(label + ' is unavailable: ' + relative),
        () => ({ resolved: target, identity: null }),
      ),
    () => validatePresentTarget(target, kind, label, stat!),
  );
}

function currentConfig(repositoryRoot: string, supplied: AgentRuntimeConfig): AgentRuntimeConfig {
  const current = loadRuntimeConfig(repositoryRoot);
  enforce(runtimeConfigDigest(current) === runtimeConfigDigest(supplied), 'runtime config snapshot is stale or forged');

  return current;
}

function projectCatalogDigest(config: AgentRuntimeConfig): string {
  return canonicalJsonDigest(config.projects);
}

function pathConfigurationHash(config: AgentRuntimeConfig): string {
  return canonicalJsonDigest({
    schema: 'PathProfileConfig/v1',
    config_id: config.config_id,
    config_revision: config.config_revision,
    paths: config.paths,
    projects: config.projects,
  });
}

function identity(value: unknown, label: string): string {
  enforce(isStringValue(value), label + ' is invalid');
  enforce(/^[a-z0-9][a-z0-9-]{0,63}$/.test(value), label + ' is invalid');

  return value;
}

function assignPath(
  values: Record<PathProfileKey, string>,
  provenance: Record<PathProfileKey, PathProfileProvenance>,
  key: PathProfileKey,
  value: unknown,
  layer: PathProfileLayer,
  pointer: string,
): void {
  values[key] = normalizeRelativePath(value, pointer);
  provenance[key] = { layer, pointer };
}

function applyOverrides(
  values: Record<PathProfileKey, string>,
  provenance: Record<PathProfileKey, PathProfileProvenance>,
  override: unknown,
  layer: PathProfileLayer,
  pointer: string,
): void {
  if (override === undefined) return;

  if (!objectLike(override)) failPath(pointer + ' must be an object');
  Object.entries(override).forEach(([key, value]) => {
    if (key === 'repository_root' || !isPathProfileKey(key))
      failPath(pointer + ' contains an unknown path key: ' + key);
    assignPath(values, provenance, key, value, layer, pointer + '.' + key);
  });
}

function applyTrustedOverride(
  values: Record<PathProfileKey, string>,
  provenance: Record<PathProfileKey, PathProfileProvenance>,
  override: TrustedPathProfileOverrideInput | undefined,
  scope: string,
): void {
  if (override === undefined) return;

  const payload = TRUSTED_PATH_PROFILE_OVERRIDES.get(override);

  if (payload === undefined) failPath('trusted path override capability is invalid');

  enforce(
    all(payload.schema === 'TrustedPathProfileOverride/v1', payload.scope_id === scope),
    'trusted path override is not bound to the selected scope',
  );
  applyOverrides(values, provenance, payload.paths, 'trusted-override', '$trusted_override.paths');
}

function applyProjectFields(
  values: Record<PathProfileKey, string>,
  provenance: Record<PathProfileKey, PathProfileProvenance>,
  source: AgentRuntimeConfig['projects'][number],
  layer: 'tenant-config' | 'project-config',
  pointer: string,
): void {
  applyOverrides(values, provenance, source.path_overrides, layer, pointer + '.path_overrides');
  assignPath(values, provenance, 'project_root', source.project_root, layer, pointer + '.project_root');
  assignPath(values, provenance, 'wiki_root', source.documents.root, layer, pointer + '.documents.root');
  assignPath(values, provenance, 'documentation_root', source.documents.root, layer, pointer + '.documents.root');
  assignPath(values, provenance, 'wiki_output_root', source.documents.root, layer, pointer + '.documents.root');
  assignPath(values, provenance, 'wiki_path', source.documents.index, layer, pointer + '.documents.index');
  assignPath(
    values,
    provenance,
    'internal_root',
    source.documents.requirements.root,
    layer,
    pointer + '.documents.requirements.root',
  );
  assignPath(
    values,
    provenance,
    'internal_requirements_root',
    source.documents.requirements.root,
    layer,
    pointer + '.documents.requirements.root',
  );
  assignPath(
    values,
    provenance,
    'ledger_root',
    source.work_items.storage_root,
    layer,
    pointer + '.work_items.storage_root',
  );
}

function configuredProject(config: AgentRuntimeConfig, repositoryId: string, projectId: string) {
  const project = config.projects.find((entry) => entry.project_id === projectId);
  enforce(project !== undefined, 'project identity is not configured: ' + repositoryId + '/' + projectId);

  return project!;
}

function selectProject(
  config: AgentRuntimeConfig,
  processingScope: ProcessingScope,
  options: PathProfileResolutionOptions,
  values: Record<PathProfileKey, string>,
  provenance: Record<PathProfileKey, PathProfileProvenance>,
): SelectedProject {
  return choose(
    processingScope === 'selected_project',
    () => {
      const repositoryId = identity(options.repository_id, 'repository id');
      const projectId = identity(options.project_id, 'project id');
      enforce(
        repositoryId === config.repository.repository_id,
        'repository identity is not configured: ' + repositoryId,
      );
      const project = configuredProject(config, repositoryId, projectId);
      applyProjectFields(values, provenance, project, 'project-config', '$.projects[' + projectId + ']');

      return { repositoryId, projectId };
    },
    () => ({}),
  );
}

function scopeId(
  config: AgentRuntimeConfig,
  processingScope: ProcessingScope,
  repositoryId?: string,
  projectId?: string,
): string {
  const repositoryScope = 'repository:' + config.config_id;

  return [repositoryScope, 'repository:' + repositoryId + '/project:' + projectId][
    Number(processingScope === 'selected_project')
  ]!;
}

function profileDigest(
  repositoryRoot: string,
  repositoryMode: RepositoryMode,
  processingScope: ProcessingScope,
  scope: string,
  registryHash: string,
  pathConfigHash: string,
  values: Readonly<Record<PathProfileKey, string>>,
  identities: Readonly<Record<PathProfileKey, string | null>>,
  provenance: Readonly<Record<PathProfileKey, PathProfileProvenance>>,
): string {
  return canonicalJsonDigest({
    schema: 'ResolvedPathProfile/v1',
    repository_root: repositoryRoot,
    repository_mode: repositoryMode,
    processing_scope: processingScope,
    scope_id: scope,
    registry_hash: registryHash,
    path_config_hash: pathConfigHash,
    path_identities: identities,
    paths: values,
    provenance,
  });
}

function buildBindings(profile: ResolvedPathProfile): ProjectPathBindings {
  const paths = PATH_KEYS.map((key) => ({
    kind: key,
    relative: profile.paths[key],
    resolved: profile.resolved_paths[key],
    expected_type: expectedType(key),
    source: profile.provenance[key].layer,
    source_pointer: profile.provenance[key].pointer,
  }));

  return freezeJsonValue({
    schema: 'ProjectPathBindings/v1' as const,
    repository_root: profile.repository_root,
    contour: profile.scope_id,
    provider: 'agent-runtime.config.v1.yaml' as const,
    repository_mode: profile.repository_mode,
    processing_scope: profile.processing_scope,
    digest: canonicalJsonDigest(paths),
    paths,
  });
}

export function resolvePathProfile(
  repositoryRoot: string,
  suppliedConfig: AgentRuntimeConfig,
  options: PathProfileResolutionOptions = {},
): ResolvedPathProfile {
  const root = requireAbsoluteRepositoryRoot(repositoryRoot);
  const config = currentConfig(root, suppliedConfig);

  return resolvePathProfileFromCurrentConfig(root, config, options);
}

function resolvePathProfileFromCurrentConfig(
  root: string,
  config: AgentRuntimeConfig,
  options: PathProfileResolutionOptions,
): ResolvedPathProfile {
  const processingScope =
    options.processing_scope === undefined ? config.paths.processing_scope : options.processing_scope;

  enforce(['whole_repository', 'selected_project'].includes(processingScope), 'processing_scope is invalid');
  enforce(
    any(
      processingScope !== 'whole_repository',
      all(options.repository_id === undefined, options.project_id === undefined),
    ),
    'whole_repository scope cannot include project identity',
  );

  const values = mapPathProfileKeys((key) =>
    normalizeRelativePath(config.paths.defaults[key], '$.paths.defaults.' + key),
  );

  const provenance = mapPathProfileKeys<PathProfileProvenance>((key) => ({
    layer: 'root-config',
    pointer: '$.paths.defaults.' + key,
  }));

  const selected = selectProject(config, processingScope, options, values, provenance);
  const scope = scopeId(config, processingScope, selected.repositoryId, selected.projectId);
  applyTrustedOverride(values, provenance, options.trusted_override, scope);

  const checkedPaths = mapPathProfileKeys((key) => {
    const required = any(
      key === 'documentation_policy_path',
      key === 'documentation_map_path',
      key === 'documentation_index_path',
    );

    return validatePathTarget(root, values[key], expectedType(key), required, 'path ' + key);
  });

  const resolved = mapPathProfileKeys((key) => checkedPaths[key].resolved);
  const identities = mapPathProfileKeys((key) => checkedPaths[key].identity);
  const registryHash = [null, projectCatalogDigest(config)][Number(config.paths.repository_mode === 'monorepo')]!;
  const pathConfigHash = pathConfigurationHash(config);

  const digest = profileDigest(
    root,
    config.paths.repository_mode,
    processingScope,
    scope,
    registryHash,
    pathConfigHash,
    values,
    identities,
    provenance,
  );

  const profile = freezeJsonValue({
    schema: 'ResolvedPathProfile/v1' as const,
    repository_root: root,
    repository_mode: config.paths.repository_mode,
    processing_scope: processingScope,
    scope_id: scope,
    registry_hash: registryHash,
    path_config_hash: pathConfigHash,
    path_identities: identities,
    paths: values,
    resolved_paths: resolved,
    provenance,
    digest,
  });

  TRUSTED_PATH_PROFILES.add(profile);

  return profile;
}

function selectedProfileOptions(profile: ResolvedPathProfile): PathProfileResolutionOptions {
  const base = choose<PathProfileResolutionOptions>(
    profile.processing_scope === 'selected_project',
    () => {
      const [repositoryPart, projectId] = profile.scope_id.split('/project:');

      if (repositoryPart === undefined) failPath('repository id is invalid');

      if (projectId === undefined) failPath('project id is invalid');

      return {
        processing_scope: profile.processing_scope,
        repository_id: repositoryPart.replace(/^repository:/, ''),
        project_id: projectId,
      };
    },
    () => ({ processing_scope: 'whole_repository' as const }),
  );

  const trustedPaths: PathProfileOverride = {};
  PATH_KEYS.filter(
    (key): key is Exclude<PathProfileKey, 'repository_root'> =>
      key !== 'repository_root' && profile.provenance[key].layer === 'trusted-override',
  ).forEach((key) => {
    trustedPaths[key] = profile.paths[key];
  });

  return choose(
    Object.keys(trustedPaths).length === 0,
    () => base,
    () => ({
      ...base,
      trusted_override: issueTrustedPathProfileOverride({
        schema: 'TrustedPathProfileOverride/v1',
        scope_id: profile.scope_id,
        paths: trustedPaths,
      }),
    }),
  );
}

export function validateResolvedPathProfile(input: unknown, trustedRepositoryRoot: string): ResolvedPathProfile {
  if (!isIssuedPathProfile(input)) failPath('resolved path profile must be issued by resolvePathProfile');
  const profile = input;
  const root = requireAbsoluteRepositoryRoot(trustedRepositoryRoot);
  enforce(profile.repository_root === root, 'resolved path profile identity is invalid');
  const config = loadRuntimeConfig(root);
  validateResolvedPathProfileAgainstConfig(profile, root, config);
  assertCurrentConfigSnapshot(root, config, 'runtime config changed during path profile validation');

  return profile;
}

function validateResolvedPathProfileAgainstConfig(
  input: unknown,
  root: string,
  config: AgentRuntimeConfig,
): ResolvedPathProfile {
  if (!isIssuedPathProfile(input)) failPath('resolved path profile must be issued by resolvePathProfile');
  const profile = input;
  enforce(profile.repository_root === root, 'resolved path profile identity is invalid');
  enforce(profile.path_config_hash === pathConfigurationHash(config), 'resolved path profile config is stale');
  const expected = resolvePathProfileFromCurrentConfig(root, config, selectedProfileOptions(profile));
  enforce(expected.digest === profile.digest, 'resolved path profile is stale or forged');

  return profile;
}

function assertCurrentConfigSnapshot(root: string, config: AgentRuntimeConfig, message: string): void {
  enforce(runtimeConfigDigest(loadRuntimeConfig(root)) === runtimeConfigDigest(config), message);
}

function integrationBinding(config: AgentRuntimeConfig, projectId: string): ProjectIntegrationBinding {
  const provider = config.integrations.providers.find((entry) => entry.project_id === projectId);
  enforce(provider !== undefined, 'project integration binding is not configured: ' + projectId);

  return freezeJsonValue({
    schema: 'ProjectIntegrationBinding/v1' as const,
    project_id: projectId,
    provider_id: provider!.id,
    provider: provider!.provider,
    tenant_id: provider!.tenant_id,
    namespace: provider!.namespace,
    digest: canonicalJsonDigest(provider),
  });
}

function projectContextDigest(
  config: AgentRuntimeConfig,
  repositoryId: string,
  projectIds: readonly string[],
  integrationsDigest: string,
  pathBindingsDigest: string,
  productModel: ProductModelDefinition,
): string {
  const binding = {
    schema: 'ProjectContext/v1',
    repository_id: repositoryId,
    project_ids: projectIds,
    config_digest: runtimeConfigDigest(config),
    registry_hash: projectCatalogDigest(config),
    integrations_digest: integrationsDigest,
    path_bindings_digest: pathBindingsDigest,
    product_model: productModel,
  };

  return canonicalJsonDigest(binding);
}

/**
 * Binds an exact configured project set.  The caller cannot widen a context by
 * passing a path, a tenant, or a duplicate project id: membership is normalized
 * first and every selected project receives an independent path profile.
 */
export function loadProjectSetContext(
  repositoryRoot: string,
  suppliedConfig: AgentRuntimeConfig,
  repositoryId: string,
  projectIds: readonly string[],
  options: ProjectSetContextOptions = {},
): ProjectContext {
  const root = requireAbsoluteRepositoryRoot(repositoryRoot);
  const config = currentConfig(root, suppliedConfig);
  const ids = prepareProjectSetContext(config, repositoryId, projectIds, options);

  const profiles = ids.map((projectId) => {
    const profileOptions: PathProfileResolutionOptions = {
      processing_scope: 'selected_project',
      repository_id: repositoryId,
      project_id: projectId,
    };

    if (options.trusted_overrides?.[projectId] !== undefined)
      Object.assign(profileOptions, { trusted_override: options.trusted_overrides[projectId] });

    return resolvePathProfileFromCurrentConfig(root, config, profileOptions);
  });

  const context = buildProjectSetContext(config, repositoryId, ids, profiles);
  assertCurrentConfigSnapshot(root, config, 'project context configuration changed during construction');

  return context;
}

function prepareProjectSetContext(
  config: AgentRuntimeConfig,
  repositoryId: string,
  projectIds: readonly string[],
  options: ProjectSetContextOptions,
): readonly string[] {
  enforce(repositoryId === config.repository.repository_id, 'project context repository identity is invalid');
  enforce(config.paths.repository_mode === 'monorepo', 'project context requires monorepo mode');
  const ids = normalizeProjectIds(projectIds);
  const overrideKeys = Object.keys(options.trusted_overrides ?? {}).sort();
  enforce(
    overrideKeys.length === 0 || canonicalJsonDigest(overrideKeys) === canonicalJsonDigest(ids),
    'trusted project overrides must bind exactly the selected project set',
  );

  return ids;
}

function buildProjectSetContext(
  config: AgentRuntimeConfig,
  repositoryId: string,
  ids: readonly string[],
  profiles: readonly ResolvedPathProfile[],
): ProjectContext {
  const productModel = productModelForRuntimeConfig(config);
  const productById = new Map(productModel.projects.map((product) => [product.project_id, product]));

  const project_bindings = ids.map((projectId, index) => {
    const project = configuredProject(config, repositoryId, projectId);
    const integration_binding = integrationBinding(config, projectId);
    const profile = profiles[index];
    enforce(profile !== undefined, 'project context path profile is unavailable: ' + projectId);

    const binding = {
      schema: 'ProjectContextProjectBinding/v1' as const,
      project_id: projectId,
      project_title: project.title,
      task_prefix: project.prefix,
      code_selectors: [...project.code_selectors],
      delivery_group: project.delivery_group,
      project_root: project.project_root,
    };

    if (productById.get(projectId) !== undefined)
      Object.assign(binding, { product_definition: productById.get(projectId)! });

    const completedBinding = Object.assign(binding, {
      integration_binding,
      path_profile: profile!,
      path_bindings: buildBindings(profile!),
    });

    return freezeJsonValue(completedBinding);
  });

  const integration_bindings = project_bindings.map((binding) => binding.integration_binding);
  const path_profiles = project_bindings.map((binding) => binding.path_profile);
  const path_bindings = project_bindings.map((binding) => binding.path_bindings);
  const integrations_digest = canonicalJsonDigest(integration_bindings);
  const path_bindings_digest = canonicalJsonDigest(path_bindings.map((binding) => binding.digest));
  const registryHash = projectCatalogDigest(config);

  const context = freezeJsonValue({
    schema: 'ProjectContext/v1' as const,
    source: 'runtime-config' as const,
    config_digest: runtimeConfigDigest(config),
    registry_hash: registryHash,
    repository_id: config.repository.repository_id,
    project_ids: ids,
    integrations_digest,
    repository_title: config.repository.title,
    project_bindings,
    integration_bindings,
    path_profiles,
    path_bindings,
    path_bindings_digest,
    product_model: productModel,
    project_context_digest: projectContextDigest(
      config,
      repositoryId,
      ids,
      integrations_digest,
      path_bindings_digest,
      productModel,
    ),
  });

  TRUSTED_PROJECT_CONTEXTS.add(context);

  return context;
}

/** Single-project compatibility entrypoint implemented through the exact-set factory. */
export function loadProjectContext(
  repositoryRoot: string,
  suppliedConfig: AgentRuntimeConfig,
  repositoryId: string,
  projectId: string,
  options: Omit<PathProfileResolutionOptions, 'processing_scope' | 'repository_id' | 'project_id'> = {},
): ProjectContext {
  return loadProjectSetContext(repositoryRoot, suppliedConfig, repositoryId, [projectId], {
    trusted_overrides: options.trusted_override === undefined ? {} : { [projectId]: options.trusted_override },
  });
}

export function projectBindingFor(context: ProjectContext, projectId: string): ProjectContextProjectBinding | null {
  return context.project_bindings.find((binding) => binding.project_id === projectId) ?? null;
}

/** Collect declared product paths without resolving identity or granting authority. */
export function productDefinitionPaths(product: ProductDefinition): readonly string[] {
  return Object.freeze([
    product.project_root,
    ...product.code_selectors,
    product.documents.root,
    product.documents.index,
    product.documents.requirements.root,
    ...Object.values(product.documents.requirements.areas).flatMap((area) => Object.values(area)),
    product.documents.research,
    product.documents.decisions,
    product.work_items.storage_root,
  ]);
}

export function validateProjectContextBinding(value: unknown, trustedRepositoryRoot: string): ProjectContext {
  const context = issuedProjectContext(value);
  const root = requireAbsoluteRepositoryRoot(trustedRepositoryRoot);
  const config = loadRuntimeConfig(root);
  validateProjectContextBindingAgainstConfig(context, root, config);
  assertCurrentConfigSnapshot(root, config, 'runtime config changed during project context validation');

  return context;
}

function issuedProjectContext(value: unknown): ProjectContext {
  if (!isIssuedProjectContext(value)) failPath('project context must be issued by loadProjectSetContext');

  return value;
}

function validateProjectContextBindingAgainstConfig(
  context: ProjectContext,
  root: string,
  config: AgentRuntimeConfig,
): ResolvedPathProfile[] {
  enforce(
    canonicalJsonDigest(context.project_ids) === canonicalJsonDigest(normalizeProjectIds(context.project_ids)),
    'project context project set is not canonical',
  );
  enforce(
    context.project_bindings.length === context.project_ids.length,
    'project context project bindings are incomplete',
  );
  enforce(
    context.integration_bindings.length === context.project_ids.length,
    'project context integrations are incomplete',
  );
  enforce(context.path_profiles.length === context.project_ids.length, 'project context path profiles are incomplete');
  enforce(context.path_bindings.length === context.project_ids.length, 'project context path bindings are incomplete');
  const profiles: ResolvedPathProfile[] = [];

  for (const projectId of context.project_ids) {
    const binding = projectBindingFor(context, projectId);
    enforce(binding !== null, 'project context project binding is unavailable: ' + projectId);
    enforce(binding!.integration_binding.project_id === projectId, 'project context integration membership is invalid');
    profiles.push(validateResolvedPathProfileAgainstConfig(binding!.path_profile, root, config));
  }

  return profiles;
}

export function validateProjectContext(value: unknown, trustedRepositoryRoot: string): ProjectContext {
  const context = issuedProjectContext(value);
  const root = requireAbsoluteRepositoryRoot(trustedRepositoryRoot);
  const config = loadRuntimeConfig(root);
  const profiles = validateProjectContextBindingAgainstConfig(context, root, config);
  enforce(context.config_digest === runtimeConfigDigest(config), 'project context configuration is stale');
  const expected = buildProjectSetContext(config, context.repository_id, context.project_ids, profiles);
  enforce(context.integrations_digest === expected.integrations_digest, 'project context integrations are stale');
  enforce(context.path_bindings_digest === expected.path_bindings_digest, 'project context paths are stale');
  enforce(context.project_context_digest === expected.project_context_digest, 'project context binding is stale');
  assertCurrentConfigSnapshot(root, config, 'project context configuration changed during validation');

  return context;
}
