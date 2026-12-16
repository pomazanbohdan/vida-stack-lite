import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  loadProjectContext,
  loadProjectSetContext,
  normalizeProjectIds,
  issueTestTrustedPathProfileOverride,
  PathProfileError,
  pathProfileGap,
  requireAbsoluteRepositoryRoot,
  projectMayScopeRepositoryPath,
  projectBindingFor,
  resolvePathProfile,
  resolveProjectPathMembership,
  resolveProjectForRepositoryPath,
  resolveSelectedProjectForRepositoryPath,
  validateProjectContext,
  validateProjectContextBinding,
  validateResolvedPathProfile,
  type ProjectContext,
  type ProjectContextProjectBinding,
  type PathProfileResolutionOptions,
} from '../src/config/project-context.ts';
import { configuredTestContext } from './configured-context.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import {
  runtimeConfigDigest,
  resolveAgentRoleProfile,
  resolveProviderWorkItemKind,
  selectWorkflow,
  validateCandidateIsolation,
  validateConfiguredRepositoryAccess,
  validateWorkflowConfiguration,
  validateRuntimeConfig,
} from '../src/config/runtime-config.ts';
import { RuntimeConfigError } from '../src/config/runtime-config-error-boundary.ts';
import * as projectContext from '../src/config/project-context.ts';
import * as fs from 'node:fs';
import {
  loadRuntimeConfig,
  type AgentRuntimeConfig,
  type PathProfileKey,
  type PathProfileOverride,
} from '../src/config/runtime-config.ts';
import { writeLegacyConfigurationFixture } from './helpers/legacy-configuration-fixture.ts';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

type UnknownCallable = (this: unknown, ...args: unknown[]) => unknown;

function isUnknownCallable(value: unknown): value is UnknownCallable {
  return typeof value === 'function';
}

const projectId = 'sample';
const secondProjectId = 'second';

type PathProfileResolutionEntry = Parameters<typeof resolveProjectPathMembership>[0][number];

type LstatSyncInterception = (path: fs.PathLike, options: fs.StatOptions | undefined) => void;

type BigIntStatInterception = (path: fs.PathLike, options: fs.StatOptions | undefined, stats: fs.BigIntStats) => void;

function interceptLstatSync(
  originalStat: typeof fs.lstatSync,
  interception?: LstatSyncInterception,
  onBigIntStat?: BigIntStatInterception,
): typeof fs.lstatSync {
  function implementation(path: fs.PathLike): fs.Stats;
  function implementation(
    path: fs.PathLike,
    options?: fs.StatOptions & {
      bigint?: false | undefined;
      throwIfNoEntry?: true | undefined;
    },
  ): fs.Stats;
  function implementation(
    path: fs.PathLike,
    options: fs.StatOptions & {
      bigint: true;
      throwIfNoEntry?: true | undefined;
    },
  ): fs.BigIntStats;
  function implementation(
    path: fs.PathLike,
    options: fs.StatOptions & {
      bigint?: false | undefined;
      throwIfNoEntry: false;
    },
  ): fs.Stats | undefined;
  function implementation(
    path: fs.PathLike,
    options: fs.StatOptions & {
      bigint: true;
      throwIfNoEntry: false;
    },
  ): fs.BigIntStats | undefined;
  function implementation(
    path: fs.PathLike,
    options: fs.StatOptions & {
      throwIfNoEntry?: true | undefined;
    },
  ): fs.Stats | fs.BigIntStats;
  function implementation(path: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined;
  function implementation(path: fs.PathLike, options?: fs.StatOptions): ReturnType<typeof fs.lstatSync> {
    interception?.(path, options);

    if (options?.bigint === true) {
      const observed =
        options.throwIfNoEntry === false
          ? originalStat(path, { ...options, bigint: true, throwIfNoEntry: false })
          : originalStat(path, { ...options, bigint: true, throwIfNoEntry: true });

      if (observed !== undefined) onBigIntStat?.(path, options, observed);

      return observed;
    }

    return options === undefined ? originalStat(path) : originalStat(path, options);
  }

  return implementation;
}

let repositoryRoot: string;
let config: AgentRuntimeConfig;
let project: ProjectContext;
let scopeId: string;
let runtimeConfigPath: string;
let initialRuntimeConfig: string;
const temporaryRoots: string[] = [];
let boundaryFixtureReady = false;

function binding(context: ProjectContext, selectedProjectId: string): ProjectContextProjectBinding {
  const result = projectBindingFor(context, selectedProjectId);

  if (result === null) throw new Error('project binding fixture is missing: ' + selectedProjectId);

  return result;
}

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(label + ' fixture is missing');

  return value;
}

function ensureBoundaryFixture(): void {
  if (boundaryFixtureReady) return;
  const root = mkdtempSync(path.join(tmpdir(), 'project-context-boundary-'));

  try {
    mkdirSync(path.join(root, 'products', projectId), { recursive: true });
    mkdirSync(path.join(root, 'products', secondProjectId), { recursive: true });

    const fixture = writeLegacyConfigurationFixture({
      projectRoot: root,
      repository: 'project-context-fixture',
      projectMappings: [`${projectId}=products/${projectId}`, `${secondProjectId}=products/${secondProjectId}`],
    });

    runtimeConfigPath = fixture.configPath;
    initialRuntimeConfig = fixture.configText;
    mkdirSync(path.join(root, '.agent', 'work'), { recursive: true });
    config = legacyFixture(expectReturned(() => loadRuntimeConfig(root)));
    project = expectReturned(() => loadProjectContext(root, config, config.repository.repository_id, projectId));
    scopeId = expectReturned(() => binding(project, projectId).path_profile.scope_id);
    repositoryRoot = root;
    boundaryFixtureReady = true;
  } catch (error) {
    process.stderr.write(`Retained failed boundary fixture: ${root}\n`);
    throw error;
  }
}

function relative(value: string): string {
  return path.relative(repositoryRoot, value).split(path.sep).join('/');
}

function options(paths: PathProfileOverride = {}): PathProfileResolutionOptions {
  return {
    processing_scope: 'selected_project',
    repository_id: config.repository.repository_id,
    project_id: projectId,
    trusted_override: issueTestTrustedPathProfileOverride({
      schema: 'TrustedPathProfileOverride/v1',
      scope_id: scopeId,
      paths,
    }),
  };
}

function resolve(paths: PathProfileOverride = {}) {
  return resolvePathProfile(repositoryRoot, config, options(paths));
}

function resolveUntrustedOptions(value: unknown): void {
  const resolve: unknown = resolvePathProfile;

  if (!isUnknownCallable(resolve)) throw new Error('resolvePathProfile is unavailable');
  resolve.call(undefined, repositoryRoot, config, value);
}

function legacyFixture(value: AgentRuntimeConfig): AgentRuntimeConfig {
  if (value.schema !== 'AgentRuntimeConfig/v1') throw new Error('Expected a legacy v1 boundary fixture');

  return value;
}

function loadConfigFixture(value: AgentRuntimeConfig): AgentRuntimeConfig {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) throw new Error('runtime config fixture could not be serialized');
  // JSON is valid YAML and keeps the fixture bytes deterministic.
  writeFileSync(runtimeConfigPath, serialized + '\n');

  return legacyFixture(loadRuntimeConfig(repositoryRoot));
}

function tempRoot(): string {
  const value = realpathSync(
    mkdtempSync(path.join(repositoryRoot, '.agent', 'work', 'agent-runtime-project-context-')),
  );

  temporaryRoots.push(value);

  return value;
}

function expectPathFailure(value: unknown): void {
  const override = issueTestTrustedPathProfileOverride({
    schema: 'TrustedPathProfileOverride/v1',
    scope_id: scopeId,
    paths: { work_root: value },
  });

  expect(
    () => {
      const resolve: unknown = resolvePathProfile;

      if (!isUnknownCallable(resolve)) throw new Error('resolvePathProfile is unavailable');
      resolve.call(undefined, repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: projectId,
        trusted_override: override,
      });
    },
    'unsafe path accepted: ' + JSON.stringify(value),
  ).toThrow(PathProfileError);
}

afterEach(() => {
  if (!boundaryFixtureReady) return;
  writeFileSync(runtimeConfigPath, initialRuntimeConfig);

  while (temporaryRoots.length) {
    const root = temporaryRoots.pop();

    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  }
});

afterAll(() => {
  if (boundaryFixtureReady) rmSync(repositoryRoot, { recursive: true, force: true });
});

describe('project context path boundary', () => {
  test('resolves deepest project membership and requires a selected member for shared roots', () => {
    const projects: PathProfileResolutionEntry[] = [
      { project_id: 'root', project_root: '.' },
      { project_id: 'services', project_root: 'services' },
      { project_id: 'billing', project_root: 'services/billing' },
    ];

    expect(resolveProjectForRepositoryPath(projects, '.')).toMatchObject({ project_id: 'root', specificity: 0 });
    expect(resolveProjectForRepositoryPath(projects, 'services/billing/src')).toMatchObject({
      project_id: 'billing',
      project_root: 'services/billing',
      specificity: 2,
    });
    expect(resolveProjectForRepositoryPath(projects, 'services/other')).toMatchObject({ project_id: 'services' });

    for (const [projectRoot, diagnostic] of [
      ['', 'must be a non-empty relative path'],
      ['/absolute', 'must be repository-relative'],
      ['a\\b', 'must be repository-relative'],
      ['a/..', 'contains an unsafe path segment'],
      ['a/.', 'contains an unsafe path segment'],
      ['./a', 'contains an unsafe path segment'],
      ['a//b', 'contains an unsafe path segment'],
      ['a/con', 'contains an unsafe path segment'],
      ['a/b.', 'contains an unsafe path segment'],
      ['a/b ', 'contains an unsafe path segment'],
      ['a/\u0001b', 'contains an unsafe path segment'],
    ] as const) {
      assert.throws(() => resolveProjectPathMembership([{ project_id: 'billing', project_root: projectRoot }], '.'), {
        name: 'PathProfileError',
        code: pathProfileGap,
        message: `${pathProfileGap}: project root ${diagnostic}`,
      });
    }

    for (const projectRoot of [42, true, {}, { length: 1 }, ['services']]) {
      const entry: PathProfileResolutionEntry = { project_id: 'billing' };
      Object.defineProperty(entry, 'project_root', { value: projectRoot });
      assert.throws(() => resolveProjectPathMembership([entry], '.'), {
        name: 'PathProfileError',
        code: pathProfileGap,
        message: `${pathProfileGap}: project root must be a non-empty relative path`,
      });
    }

    const equalRoots: PathProfileResolutionEntry[] = [
      { project_id: 'aa', project_root: 'packages/a' },
      { project_id: 'bb', project_root: 'packages/a' },
    ];

    expect(resolveProjectPathMembership(equalRoots, 'packages/a/src')).toEqual({
      project_ids: ['aa', 'bb'],
      project_root: 'packages/a',
      specificity: 2,
    });
    expect(() => resolveProjectForRepositoryPath(equalRoots, 'packages/a/src')).toThrow(/ambiguous project roots/);
    expect(resolveProjectForRepositoryPath(equalRoots, 'packages/a/src', { selected_project_id: 'bb' })).toMatchObject({
      project_id: 'bb',
      project_root: 'packages/a',
      specificity: 2,
    });
    expect(resolveSelectedProjectForRepositoryPath(equalRoots, 'packages/a/src', ['bb'])).toEqual({
      project_id: 'bb',
      project_root: 'packages/a',
      specificity: 2,
    });
    expect(() => resolveSelectedProjectForRepositoryPath(equalRoots, 'packages/a/src', ['aa', 'bb'])).toThrow(
      /ambiguous selected project membership/,
    );
    expect(projectMayScopeRepositoryPath(equalRoots, 'packages/a/src', 'aa')).toBe(true);
    expect(projectMayScopeRepositoryPath(equalRoots, 'packages/a/src', 'bb')).toBe(true);
    expect(projectMayScopeRepositoryPath(equalRoots, 'wiki/skills/guide.md', 'aa')).toBe(true);
    expect(resolveSelectedProjectForRepositoryPath(equalRoots, 'wiki/skills/guide.md', ['aa'])).toMatchObject({
      project_id: 'aa',
      specificity: -1,
    });
    expect(() => resolveSelectedProjectForRepositoryPath(equalRoots, 'wiki/skills/guide.md', ['aa', 'bb'])).toThrow(
      /ambiguous selected project membership/,
    );
    expect(() => resolveSelectedProjectForRepositoryPath(equalRoots, 'packages/a/src', ['aa', 'ghost'])).toThrow(
      /selected project is not configured/,
    );

    const nestedRoots: PathProfileResolutionEntry[] = [
      { project_id: 'parent', project_root: 'products' },
      { project_id: 'foreign', project_root: 'products/foreign' },
    ];

    expect(resolveProjectPathMembership(nestedRoots, 'products/foreign/src/main.ts').project_ids).toEqual(['foreign']);
    expect(projectMayScopeRepositoryPath(nestedRoots, 'products/foreign/src/main.ts', 'parent')).toBe(false);
    expect(projectMayScopeRepositoryPath(nestedRoots, 'products/foreign/src/main.ts', 'foreign')).toBe(true);
    expect(() =>
      resolveSelectedProjectForRepositoryPath(nestedRoots, 'products/foreign/src/main.ts', ['parent']),
    ).toThrow(/outside the selected projects/);
    expect(
      resolveProjectPathMembership(nestedRoots, 'products/foreign/src/main.ts', { platform: 'win32' }).project_ids,
    ).toEqual(['foreign']);
    expect(
      resolveProjectPathMembership(nestedRoots, 'PRODUCTS/FOREIGN/src/main.ts', { platform: 'win32' }).project_ids,
    ).toEqual(['foreign']);
    expect(
      resolveProjectPathMembership(nestedRoots, 'PRODUCTS/FOREIGN/src/main.ts', { platform: 'posix' }).project_ids,
    ).toEqual([]);
    const implicitRoot: PathProfileResolutionEntry[] = [{ project_id: 'implicit' }];
    expect(resolveProjectPathMembership(implicitRoot, 'src/main.ts')).toEqual({
      project_ids: ['implicit'],
      project_root: '.',
      specificity: 0,
    });

    const overrideRoots: PathProfileResolutionEntry[] = [
      { project_id: 'root', project_root: '.' },
      { project_id: 'nested', path_overrides: { project_root: 'services/nested///' } },
    ];

    expect(
      resolveSelectedProjectForRepositoryPath(overrideRoots, 'services/nested/src/main.ts///', ['nested']),
    ).toEqual({
      project_id: 'nested',
      project_root: 'services/nested',
      specificity: 2,
    });
    const missingRoots: PathProfileResolutionEntry[] = [{ project_id: 'first' }, { project_id: 'second' }];
    expect(() => resolveProjectPathMembership(missingRoots, 'src/main.ts')).toThrow(
      'multi-project entries require explicit project roots',
    );
    expect(() => resolveProjectPathMembership(implicitRoot, '///')).toThrow('repository path must be relative');
    expect(() => resolveProjectForRepositoryPath(projects, 'outside/../root')).toThrow(/unsafe path segment/);
    expect(() => resolveProjectPathMembership(equalRoots, 'packages/a/../foreign')).toThrow(/unsafe path segment/);
  });

  test('keeps a nested project boundary when both ancestor and descendant are selected', () => {
    const projects: PathProfileResolutionEntry[] = [
      { project_id: 'parent', project_root: 'products' },
      { project_id: 'foreign', project_root: 'products/foreign' },
    ];

    const selected = expectReturned(() =>
      resolveSelectedProjectForRepositoryPath(projects, 'products/foreign/src/main.ts', ['parent', 'foreign']),
    );

    expect(selected).toEqual({ project_id: 'foreign', project_root: 'products/foreign', specificity: 2 });
  });

  test('does not treat a sibling path prefix as project membership', () => {
    const projects: PathProfileResolutionEntry[] = [{ project_id: 'billing', project_root: 'services/bill' }];
    const membership = expectReturned(() => resolveProjectPathMembership(projects, 'services/billing/src/index.ts'));
    expect(membership).toEqual({ project_ids: [], project_root: null, specificity: -1 });
    expect(() => resolveProjectForRepositoryPath(projects, 'services/billing/src/index.ts')).toThrow(
      /not covered by a configured project/,
    );
  });

  test('canonicalizes task project ids without changing project identity', () => {
    expect(normalizeProjectIds(['billing', 'root', 'billing'])).toEqual(['billing', 'root']);
    expect(() => normalizeProjectIds([])).toThrow(/project ids must be non-empty/);
    expect(() => normalizeProjectIds(['billing', ''])).toThrow(/project id is invalid/);
  });

  test('denies a caller-owned project identity that drifts after membership admission', () => {
    let reads = 0;

    const projects: PathProfileResolutionEntry[] = [
      {
        get project_id() {
          // Membership and configured-ID admission see the same identity; final lookup sees drift.
          return ++reads <= 7 ? 'selected' : 'drifted';
        },
        project_root: 'products',
      },
    ];

    assert.throws(
      () => resolveSelectedProjectForRepositoryPath(projects, 'products/src/main.ts', ['selected']),
      (error: unknown) =>
        error instanceof PathProfileError && error.message === pathProfileGap + ': selected project is not configured',
    );
    assert.ok(reads > 7, 'the caller-owned identity must actually drift after configured-ID admission');
  });

  test('binds an exact multi-project context without a primary project', () => {
    ensureBoundaryFixture();
    expect(projectBindingFor(project, 'missing-project')).toBeNull();

    const first = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [
      secondProjectId,
      projectId,
    ]);

    const reordered = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [
      projectId,
      secondProjectId,
    ]);

    expect(first.project_ids).toEqual([projectId, secondProjectId]);
    expect(
      loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [projectId, projectId])
        .project_ids,
    ).toEqual([projectId]);
    expect(first.project_context_digest).toBe(reordered.project_context_digest);
    expect(first.integrations_digest).toBe(reordered.integrations_digest);
    expect(first.path_bindings_digest).toBe(reordered.path_bindings_digest);
    expect(first.project_bindings.map((entry) => entry.project_id)).toEqual([projectId, secondProjectId]);
    expect(first.integration_bindings.map((entry) => entry.project_id)).toEqual([projectId, secondProjectId]);
    expect(first).not.toHaveProperty('integration_binding');
    expect(() => loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [])).toThrow(
      /project ids must be non-empty/,
    );
    expect(() =>
      loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [projectId, 'missing']),
    ).toThrow(/project identity is not configured/);
    expect(() =>
      loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [projectId], {
        trusted_overrides: {
          [secondProjectId]: issueTestTrustedPathProfileOverride({
            schema: 'TrustedPathProfileOverride/v1',
            scope_id: 'repository:' + config.repository.repository_id + '/project:' + secondProjectId,
            paths: {},
          }),
        },
      }),
    ).toThrow(/exactly the selected project set/);
  });

  test('rejects unsafe repository-relative path forms', () => {
    ensureBoundaryFixture();
    expect(() => resolve({ work_root: '' })).toThrow(/work_root must be a non-empty relative path/);
    expect(() =>
      resolveUntrustedOptions({
        ...options(),
        trusted_override: issueTestTrustedPathProfileOverride({
          schema: 'TrustedPathProfileOverride/v1',
          scope_id: scopeId,
          paths: { work_root: null },
        }),
      }),
    ).toThrow(/work_root must be a non-empty relative path/);

    for (const value of [1, {}, true]) expectPathFailure(value);

    for (const value of [
      'a/\u0000b',
      'a/*',
      '/absolute',
      '\\\\server',
      'a\\b',
      'C:relative',
      'a/..',
      'a/.',
      'a//b',
      'a:b',
      'a/b.',
      'a/b ',
      'a/~1',
      'a/~12.txt',
      'a/con',
      'a/con.txt',
      'a/prn',
      'a/aux',
      'a/nul',
      'a/clock$',
      'a/conin$',
      'a/conout$',
      'a/com1',
      'a/com1.txt',
      'a/lpt1',
      'a/lpt1.txt',
      'a/com¹',
      'a/lpt³',
    ])
      expectPathFailure(value);
    expect(() => resolve({ work_root: '/absolute' })).toThrow(/not a safe repository-relative path/);

    for (const value of ['.git', '.GIT', 'a/.GIT/hooks'])
      expect(() => resolve({ work_root: value })).toThrow(/may not target .git/);
    expect(() => resolve({ work_root: 'a/..' })).toThrow(/work_root contains an unsafe path segment/);
    expect(resolve({ work_root: 'a/~1x' }).paths.work_root).toBe('a/~1x');
    expect(resolve({ work_root: 'a/conx' }).paths.work_root).toBe('a/conx');
    expect(resolve({ work_root: 'a/xcon' }).paths.work_root).toBe('a/xcon');
  });
  test('rejects unissued caller path overrides', () => {
    ensureBoundaryFixture();

    const forged = {
      schema: 'TrustedPathProfileOverride/v1',
      scope_id: binding(project, projectId).path_profile.scope_id,
      paths: { work_root: 'agent-runtime-new' },
    };

    expect(() => resolveUntrustedOptions({ ...options(), trusted_override: forged })).toThrow(/capability/);
    expect(() => {
      const load: unknown = loadProjectContext;

      if (!isUnknownCallable(load)) throw new Error('loadProjectContext is unavailable');
      load.call(undefined, repositoryRoot, config, config.repository.repository_id, projectId, {
        trusted_override: forged,
      });
    }).toThrow(/capability/);
  });
  test('rejects selector and snapshot violations', () => {
    ensureBoundaryFixture();
    expect(() =>
      resolveUntrustedOptions({
        processing_scope: 'selected_project',
        repository_id: undefined,
        project_id: projectId,
      }),
    ).toThrow(/repository id is invalid/);
    expect(() =>
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: 'bad!',
        project_id: projectId,
      }),
    ).toThrow(/repository id is invalid/);
    expect(() =>
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: '!crmbx',
        project_id: projectId,
      }),
    ).toThrow(/repository id is invalid/);
    expect(() =>
      resolveUntrustedOptions({
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: undefined,
      }),
    ).toThrow(/project id is invalid/);
    expect(() =>
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: 'bad!',
      }),
    ).toThrow(/project id is invalid/);
    expect(() =>
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: 'a',
      }),
    ).toThrow(/project identity is not configured/);
    expect(() =>
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: 'missing',
      }),
    ).toThrow('project identity is not configured: ' + config.repository.repository_id + '/missing');
    expect(
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: secondProjectId,
      }).scope_id,
    ).toContain('project:' + secondProjectId);
    expect(
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: projectId,
      }).scope_id,
    ).toContain('project:' + projectId);
    expect(() =>
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'selected_project',
        repository_id: 'missing',
        project_id: projectId,
      }),
    ).toThrow('repository identity is not configured: missing');
    expect(() =>
      resolvePathProfile(repositoryRoot, config, {
        processing_scope: 'whole_repository',
        repository_id: config.repository.repository_id,
      }),
    ).toThrow(/whole_repository scope cannot include project identity/);
    expect(() =>
      resolvePathProfile(repositoryRoot, config, { processing_scope: 'whole_repository', project_id: projectId }),
    ).toThrow(/whole_repository scope cannot include project identity/);
    const stale: AgentRuntimeConfig = { ...structuredClone(config), config_revision: config.config_revision + 1 };
    expect(() => resolvePathProfile(repositoryRoot, stale, {})).toThrow(/runtime config snapshot is stale or forged/);
    expect(() => loadProjectContext(repositoryRoot, config, 'missing', projectId)).toThrow(
      'project context repository identity is invalid',
    );
    expect(() => loadProjectContext(repositoryRoot, config, config.repository.repository_id, 'missing')).toThrow(
      'project identity is not configured: ' + config.repository.repository_id + '/missing',
    );
    expect(loadProjectContext(repositoryRoot, config, config.repository.repository_id, projectId).project_ids).toEqual([
      projectId,
    ]);
  });

  test('rejects wrong target types, hard links, blocked ancestors, and reparses', () => {
    ensureBoundaryFixture();
    const root = tempRoot();
    const directory = path.join(root, 'directory');
    const file = path.join(root, 'file.txt');
    const hardLink = path.join(root, 'hard-link.txt');
    const blocked = path.join(root, 'blocked.txt');
    const symlink = path.join(root, 'directory-link');
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, 'file');
    writeFileSync(blocked, 'blocked');
    linkSync(file, hardLink);
    expect(() => resolve({ work_root: relative(file) })).toThrow(/directory/);
    expect(resolve({ work_root: relative(directory) }).paths.work_root).toBe(relative(directory));
    expect(() => resolve({ documentation_policy_path: relative(directory) })).toThrow(/file/);
    expect(() => resolve({ wiki_path: relative(directory) })).toThrow(/file/);
    expect(() => resolve({ documentation_policy_path: relative(hardLink) })).toThrow(
      'path documentation_policy_path must not be hard-linked',
    );
    expect(() => resolve({ wiki_path: relative(hardLink) })).toThrow('path wiki_path must not be hard-linked');
    expect(() => resolve({ work_root: relative(blocked) + '/child' })).toThrow(/reparse|non-directory/);
    const missing = relative(path.join(root, 'missing.txt'));

    const requiredFilePaths: PathProfileKey[] = [
      'documentation_policy_path',
      'documentation_map_path',
      'documentation_index_path',
    ];

    for (const key of requiredFilePaths) {
      expect(() => resolve({ [key]: missing })).toThrow('path ' + key + ' is unavailable: ' + missing);
    }

    expect(resolve({ wiki_path: missing }).path_identities.wiki_path).toBeNull();
    expect(resolve({ work_root: missing + '/nested' }).path_identities.work_root).toBeNull();
    symlinkSync(directory, symlink, 'junction');
    expect(() => resolve({ work_root: relative(symlink) })).toThrow(
      'path work_root contains a reparse or non-directory ancestor',
    );
  });

  test('path profile identities preserve large stat values exactly', () => {
    ensureBoundaryFixture();
    const expectedDev = 9_007_199_254_740_992n;
    const expectedIno = 9_007_199_254_740_993n;
    const originalStat = fs.lstatSync;

    const stats = spyOn(fs, 'lstatSync').mockImplementation(
      interceptLstatSync(originalStat, undefined, (statPath, options, exact) => {
        if (statPath === repositoryRoot && options?.bigint === true && options.throwIfNoEntry === false) {
          exact.dev = expectedDev;
          exact.ino = expectedIno;
        }
      }),
    );

    try {
      const profile = resolvePathProfile(repositoryRoot, config, { processing_scope: 'whole_repository' });
      expect(profile.path_identities.repository_root).toBe(`${expectedDev}:${expectedIno}`);
    } finally {
      stats.mockRestore();
    }
  });

  test('issues canonical profiles and validates bindings, identities, and path kinds', () => {
    ensureBoundaryFixture();
    const whole = resolvePathProfile(repositoryRoot, config, { processing_scope: 'whole_repository' });
    expect(whole.schema).toBe('ResolvedPathProfile/v1');
    expect(whole.scope_id).toBe('repository:' + config.config_id);
    expect(whole.processing_scope).toBe('whole_repository');
    expect(whole.path_identities.repository_root).not.toBeNull();
    const primaryBinding = binding(project, projectId);
    expect(primaryBinding.path_bindings.schema).toBe('ProjectPathBindings/v1');
    expect(primaryBinding.path_bindings.repository_root).toBe(repositoryRoot);
    expect(primaryBinding.path_bindings.contour).toBe(primaryBinding.path_profile.scope_id);
    expect(primaryBinding.path_bindings.provider).toBe('agent-runtime.config.v1.yaml');
    expect(
      required(
        primaryBinding.path_bindings.paths.find((entry) => entry.kind === 'wiki_path'),
        'wiki path',
      ).expected_type,
    ).toBe('file-parent');
    expect(
      required(
        primaryBinding.path_bindings.paths.find((entry) => entry.kind === 'documentation_policy_path'),
        'documentation policy path',
      ).expected_type,
    ).toBe('file');
    expect(
      required(
        primaryBinding.path_bindings.paths.find((entry) => entry.kind === 'work_root'),
        'work root',
      ).expected_type,
    ).toBe('directory');
    const overridden = resolve({ work_root: '.' });
    expect(overridden.provenance.work_root).toEqual({
      layer: 'trusted-override',
      pointer: '$trusted_override.paths.work_root',
    });
    expect(validateResolvedPathProfile(primaryBinding.path_profile, repositoryRoot)).toBe(primaryBinding.path_profile);
    expect(validateResolvedPathProfile(whole, repositoryRoot)).toBe(whole);
    expect(validateProjectContextBinding(project, repositoryRoot)).toBe(project);
    expect(validateProjectContext(project, repositoryRoot)).toBe(project);
    const second = loadProjectContext(repositoryRoot, config, config.repository.repository_id, secondProjectId);
    const secondBinding = binding(second, secondProjectId);

    const secondProjectConfig = required(
      config.projects.find((entry) => entry.project_id === secondProjectId),
      'second project config',
    );

    expect(secondBinding.integration_binding.tenant_id).toBe(
      required(
        config.integrations.providers.find((entry) => entry.project_id === secondProjectId),
        'second project integration provider',
      ).tenant_id,
    );
    expect(project.repository_title).toBe(config.repository.title);
    expect(second.repository_title).toBe(config.repository.title);
    expect(second.repository_title).not.toBe(secondBinding.project_title);
    expect(secondBinding.project_title).toBe(secondProjectConfig.title);
    expect(secondBinding.code_selectors).toEqual(secondProjectConfig.code_selectors);
    expect(secondBinding.path_profile.provenance.wiki_root).toEqual({
      layer: 'project-config',
      pointer: '$.projects[' + secondProjectId + '].documents.root',
    });
    expect(secondBinding.path_bindings.schema).toBe('ProjectPathBindings/v1');
    expect(secondBinding.path_bindings.paths).toHaveLength(21);
    expect(
      secondBinding.path_bindings.paths.every(
        (entry) =>
          isStringValue(entry.kind) &&
          isStringValue(entry.relative) &&
          isStringValue(entry.resolved) &&
          isStringValue(entry.source) &&
          isStringValue(entry.source_pointer),
      ),
    ).toBe(true);

    for (const value of [[], {}, () => undefined, 1, null])
      expect(() => validateResolvedPathProfile(value, repositoryRoot)).toThrow(
        'resolved path profile must be issued by resolvePathProfile',
      );
    expect(() => validateProjectContextBinding([], repositoryRoot)).toThrow(
      'project context must be issued by loadProjectSetContext',
    );
    expect(() => validateProjectContext({ ...project }, repositoryRoot)).toThrow(
      'project context must be issued by loadProjectSetContext',
    );
    expect(() =>
      validateResolvedPathProfile(primaryBinding.path_profile, path.join(repositoryRoot, 'agent-runtime-new')),
    ).toThrow('resolved path profile identity is invalid');
    expect(() => {
      const requireRoot: unknown = requireAbsoluteRepositoryRoot;

      if (!isUnknownCallable(requireRoot)) throw new Error('requireAbsoluteRepositoryRoot is unavailable');
      requireRoot.call(undefined, null);
    }).toThrow('trusted repository root must be absolute');
    expect(() => requireAbsoluteRepositoryRoot('.')).toThrow('trusted repository root must be absolute');
    expect(() => requireAbsoluteRepositoryRoot(repositoryRoot + path.sep + '.')).toThrow(
      'trusted repository root must be canonical',
    );
    assert.throws(() => resolve({ work_root: 'a/../b' }), {
      name: 'PathProfileError',
      code: pathProfileGap,
      message: `${pathProfileGap}: $trusted_override.paths.work_root contains an unsafe path segment`,
    });
  });

  test('validates each selected project path profile with one filesystem scan', () => {
    ensureBoundaryFixture();

    const trusted_overrides = Object.fromEntries(
      [projectId, secondProjectId].map((id) => {
        const base = loadProjectContext(repositoryRoot, config, config.repository.repository_id, id);

        return [
          id,
          issueTestTrustedPathProfileOverride({
            schema: 'TrustedPathProfileOverride/v1',
            scope_id: binding(base, id).path_profile.scope_id,
            paths: { project_root: 'products/' + id },
          }),
        ];
      }),
    );

    const context = loadProjectSetContext(
      repositoryRoot,
      config,
      config.repository.repository_id,
      [projectId, secondProjectId],
      { trusted_overrides },
    );

    const targets = new Map(
      context.project_bindings.map((entry) => [entry.path_profile.resolved_paths.project_root, 0]),
    );

    const expectedTargetReads = [...targets.keys()].map(
      (target) =>
        context.path_profiles
          .flatMap((profile) => Object.values(profile.resolved_paths))
          .filter((value) => value === target).length,
    );

    const originalStat = fs.lstatSync;

    const stats = spyOn(fs, 'lstatSync').mockImplementation(
      interceptLstatSync(originalStat, (statPath, options) => {
        const target = path.resolve(String(statPath));

        if (targets.has(target) && options?.bigint === true) targets.set(target, (targets.get(target) ?? 0) + 1);
      }),
    );

    try {
      expect(validateProjectContext(context, repositoryRoot)).toBe(context);
      expect(targets.size).toBe(2);
      expect([...targets.values()]).toEqual(expectedTargetReads);
    } finally {
      stats.mockRestore();
    }
  });

  test('rejects unissued and foreign-root profiles before reading runtime configuration', () => {
    ensureBoundaryFixture();
    writeFileSync(runtimeConfigPath, 'not a runtime config');
    expect(() => validateResolvedPathProfile({}, repositoryRoot)).toThrow(
      'resolved path profile must be issued by resolvePathProfile',
    );
    expect(() =>
      validateResolvedPathProfile(binding(project, projectId).path_profile, path.join(repositoryRoot, 'missing')),
    ).toThrow('resolved path profile identity is invalid');
  });

  test('rejects a runtime config change during project path validation', () => {
    ensureBoundaryFixture();
    const target = binding(project, projectId).path_profile.resolved_paths.project_root;
    const originalStat = fs.lstatSync;
    let changed = false;

    const stats = spyOn(fs, 'lstatSync').mockImplementation(
      interceptLstatSync(originalStat, (statPath) => {
        if (!changed && path.resolve(String(statPath)) === target) {
          changed = true;
          writeFileSync(
            runtimeConfigPath,
            JSON.stringify({
              ...structuredClone(config),
              control: { ...config.control, checkpoint_name: config.control.checkpoint_name + '-changed' },
            }) + '\n',
          );
        }
      }),
    );

    try {
      expect(() => validateProjectContext(project, repositoryRoot)).toThrow();
      expect(changed).toBe(true);
    } finally {
      stats.mockRestore();
    }
  });

  test('rejects a runtime config change during the final selected project profile scan', () => {
    ensureBoundaryFixture();

    const selected = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [
      secondProjectId,
      projectId,
    ]);

    const finalProfile = selected.path_profiles.at(-1);

    if (finalProfile === undefined) throw new Error('final selected project profile is missing');
    const target = finalProfile.resolved_paths.project_root;
    const originalStat = fs.lstatSync;

    const isTargetProfileStat = (statPath: fs.PathLike, options: fs.StatOptions | undefined): boolean =>
      path.resolve(String(statPath)) === target && options?.bigint === true;

    let expectedTargetStats = 0;

    const warmStats = spyOn(fs, 'lstatSync').mockImplementation(
      interceptLstatSync(originalStat, (statPath, options) => {
        if (isTargetProfileStat(statPath, options)) expectedTargetStats += 1;
      }),
    );

    try {
      loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [secondProjectId, projectId]);
    } finally {
      warmStats.mockRestore();
    }

    expect(expectedTargetStats).toBeGreaterThan(0);

    let observedTargetStats = 0;
    let changed = false;

    const stats = spyOn(fs, 'lstatSync').mockImplementation(
      interceptLstatSync(originalStat, (statPath, options) => {
        if (isTargetProfileStat(statPath, options)) {
          observedTargetStats += 1;

          if (!changed && observedTargetStats === expectedTargetStats) {
            changed = true;
            writeFileSync(
              runtimeConfigPath,
              JSON.stringify({
                ...structuredClone(config),
                control: { ...config.control, checkpoint_name: config.control.checkpoint_name + '-changed' },
              }) + '\n',
            );
          }
        }
      }),
    );

    try {
      expect(() =>
        loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [secondProjectId, projectId]),
      ).toThrow();
    } finally {
      stats.mockRestore();
    }

    expect(changed).toBe(true);
    expect(observedTargetStats).toBe(expectedTargetStats);
  });

  test('binds current-v1 repository and project contours', () => {
    ensureBoundaryFixture();
    expect.assertions(13);

    const repositoryConfig = loadConfigFixture({
      ...structuredClone(config),
      paths: {
        ...config.paths,
        processing_scope: 'whole_repository',
        defaults: { ...config.paths.defaults, work_root: '.' },
      },
    });

    let activeConfig: AgentRuntimeConfig = repositoryConfig;
    const isolated = projectContext;
    const resolved = isolated.resolvePathProfile(repositoryRoot, repositoryConfig);
    expect(resolved.scope_id).toBe('repository:' + config.config_id);
    expect(resolved.registry_hash).toMatch(/^[a-f0-9]{64}$/);

    const repositoryProfile = isolated.resolvePathProfile(repositoryRoot, repositoryConfig, {
      trusted_override: isolated.issueTestTrustedPathProfileOverride({
        schema: 'TrustedPathProfileOverride/v1',
        scope_id: 'repository:' + config.config_id,
        paths: { work_root: '.' },
      }),
    });

    expect(repositoryProfile.paths.work_root).toBe('.');
    expect(isolated.validateResolvedPathProfile(repositoryProfile, repositoryRoot)).toBe(repositoryProfile);
    expect(() =>
      isolated.loadProjectContext(repositoryRoot, repositoryConfig, 'unconfigured-repository', projectId),
    ).toThrow('project context repository identity is invalid');
    let scopeMismatch: unknown;

    try {
      isolated.resolvePathProfile(repositoryRoot, repositoryConfig, {
        processing_scope: 'selected_project',
        repository_id: config.repository.repository_id,
        project_id: projectId,
        trusted_override: isolated.issueTestTrustedPathProfileOverride({
          schema: 'TrustedPathProfileOverride/v1',
          scope_id: 'repository:' + config.config_id,
          paths: { work_root: '.' },
        }),
      });
    } catch (error) {
      scopeMismatch = error;
    }

    expect(
      scopeMismatch instanceof PathProfileError &&
        scopeMismatch.message ===
          'GAP-RTNEW-PATH-PROFILE-001: trusted path override is not bound to the selected scope',
    ).toBe(true);

    const partialConfig = loadConfigFixture({
      ...structuredClone(config),
      projects: config.projects.map(({ path_overrides, ...entry }) => {
        if (entry.project_id === projectId) return entry;

        const restoredEntry: (typeof config.projects)[number] = { ...entry };

        if (path_overrides !== undefined) Object.assign(restoredEntry, { path_overrides });

        return restoredEntry;
      }),
    });

    activeConfig = partialConfig;

    const partialProfile = isolated.resolvePathProfile(repositoryRoot, partialConfig, {
      processing_scope: 'selected_project',
      repository_id: config.repository.repository_id,
      project_id: projectId,
    });

    expect(partialProfile.paths.project_root).toBe(
      required(
        partialConfig.projects.find((entry) => entry.project_id === projectId),
        'partial project config',
      ).project_root,
    );
    activeConfig = loadConfigFixture(structuredClone(config));

    const context = isolated.loadProjectContext(
      repositoryRoot,
      activeConfig,
      config.repository.repository_id,
      projectId,
    );

    const overrideRoot = tempRoot();
    activeConfig = loadConfigFixture({
      ...activeConfig,
      projects: activeConfig.projects.map((entry) =>
        entry.project_id === projectId
          ? { ...entry, path_overrides: { ...entry.path_overrides, work_root: relative(overrideRoot) } }
          : entry,
      ),
    });

    const overriddenContext = isolated.loadProjectContext(
      repositoryRoot,
      activeConfig,
      config.repository.repository_id,
      projectId,
    );

    expect(binding(overriddenContext, projectId).path_profile.paths.work_root).toBe(relative(overrideRoot));
    expect(binding(overriddenContext, projectId).path_profile.resolved_paths.work_root).toBe(overrideRoot);
    expect(binding(overriddenContext, projectId).path_profile.provenance.work_root.layer).toBe('project-config');
    activeConfig = loadConfigFixture({
      ...activeConfig,
      paths: {
        ...activeConfig.paths,
        defaults: { ...activeConfig.paths.defaults, work_root: activeConfig.paths.defaults.work_root + '/changed' },
      },
    });
    expect(() => isolated.validateProjectContextBinding(context, repositoryRoot)).toThrow(
      'resolved path profile config is stale',
    );
    activeConfig = loadConfigFixture({
      ...config,
      control: { ...activeConfig.control, checkpoint_name: activeConfig.control.checkpoint_name + '-changed' },
    });
    expect(() => isolated.validateProjectContext(context, repositoryRoot)).toThrow(
      'project context configuration is stale',
    );
    const profileRoot = tempRoot();
    activeConfig = loadConfigFixture({
      ...config,
      projects: activeConfig.projects.map((entry) =>
        entry.project_id === projectId
          ? { ...entry, path_overrides: { ...entry.path_overrides, work_root: relative(profileRoot) } }
          : entry,
      ),
    });

    const profile = isolated.resolvePathProfile(repositoryRoot, activeConfig, {
      processing_scope: 'selected_project',
      repository_id: config.repository.repository_id,
      project_id: projectId,
    });

    rmSync(profileRoot, { recursive: true, force: true });
    expect(() => isolated.validateResolvedPathProfile(profile, repositoryRoot)).toThrow(
      'resolved path profile is stale or forged',
    );
  });
});

test('configuration and project selectors cover valid and invalid interfaces', () => {
  const { repositoryRoot, config, context: project } = configuredTestContext();
  const projectBinding = required(project.project_bindings[0], 'a configured project binding');
  expect(runtimeConfigDigest(validateRuntimeConfig(config, repositoryRoot))).toBe(runtimeConfigDigest(config));
  expect(resolveAgentRoleProfile(repositoryRoot, 'executor').model).toBeTypeOf('string');
  expect(() => resolveAgentRoleProfile(repositoryRoot, 'missing')).toThrow(/not registered/);
  expect(resolveProviderWorkItemKind(config, 'azure', 'Epic')).toBe('epic');
  expect(() => resolveProviderWorkItemKind(config, 'missing', 'missing')).toThrow(/not registered/);
  expect(validateRuntimeConfig(config).schema).toBe(config.schema);
  const optionalContours = structuredClone(config);
  const firstProject = optionalContours.projects[0];
  const defaultTeam = optionalContours.teams['default-development'];

  if (!firstProject || !defaultTeam) throw new Error('Expected default configuration entries.');
  Object.defineProperty(firstProject, 'path_overrides', {
    value: { work_root: 'agent-runtime-new' },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(defaultTeam, 'stage_overrides', {
    value: { develop_fix: 'executor' },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  expect(validateRuntimeConfig(optionalContours).schema).toBe(optionalContours.schema);

  const forged = {
    ...config,
    workflow_bindings: config.workflow_bindings.map((binding) => ({ ...binding, priority: binding.priority - 100 })),
  };

  expect(() =>
    selectWorkflow(forged, {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: projectBinding.project_id,
      risk_flags: ['security'],
      labels: [],
    }),
  ).toThrow(/loadRuntimeConfig/);
  expect(() =>
    selectWorkflow(config, {
      team: 'missing',
      kind: 'task',
      intent: 'task_execution',
      project: projectBinding.project_id,
      risk_flags: [],
      labels: [],
    }),
  ).toThrow();
  let bundleIsolationFailure: unknown;

  try {
    validateCandidateIsolation({ ...config, runtime: { ...config.runtime, bundle: 'other' } });
  } catch (error) {
    bundleIsolationFailure = error;
  }

  expect(
    bundleIsolationFailure instanceof RuntimeConfigError &&
      bundleIsolationFailure.message === 'GAP-RTNEW-ISOLATION-001: runtime roots do not match the bundle',
  ).toBe(true);

  for (const rootKey of ['schema_root', 'instruction_root', 'tooling_root']) {
    expect(() =>
      validateCandidateIsolation({ ...config, runtime: { ...config.runtime, [rootKey]: 'agent-runtime' } }),
    ).toThrow(/GAP-RTNEW-ISOLATION/);
  }

  const malformedWorkflow = structuredClone(config);
  Object.defineProperty(malformedWorkflow.agents.role_instructions, 'fake', {
    configurable: true,
    enumerable: true,
    value: {
      description: 'fake',
      consumes: ['DevelopmentTaskPacket/v1'],
      produces: ['ImplementationResult/v1'],
      rules: ['fake'],
    },
  });

  const implementationWorkflow = required(
    malformedWorkflow.workflows.implementation_new,
    'implementation_new workflow',
  );

  Object.defineProperty(implementationWorkflow, 'stages', {
    value: implementationWorkflow.stages.map((stage) =>
      stage.kind === 'develop' ? { ...stage, assignments: [{ ...stage.assignments[0], role: 'fake' }] } : stage,
    ),
  });
  expect(() => validateWorkflowConfiguration(malformedWorkflow)).toThrow(/developer-orchestrator/);
  const duplicateDeveloper = structuredClone(config);
  const duplicateWorkflow = required(duplicateDeveloper.workflows.implementation_new, 'implementation_new workflow');
  Object.defineProperty(duplicateWorkflow, 'stages', {
    value: duplicateWorkflow.stages.map((stage) =>
      stage.kind === 'develop' ? { ...stage, assignments: [...stage.assignments, ...stage.assignments] } : stage,
    ),
  });
  expect(() => validateWorkflowConfiguration(duplicateDeveloper)).toThrow(/developer-orchestrator/);
  const whole = resolvePathProfile(repositoryRoot, config, { processing_scope: 'whole_repository' });
  expect(validateResolvedPathProfile(whole, repositoryRoot)).toBe(whole);
  expect(() => validateResolvedPathProfile({ ...whole }, repositoryRoot)).toThrow(/issued/);
  expect(validateConfiguredRepositoryAccess(repositoryRoot).attested).toBe(true);
  expect(validateProjectContext(project, repositoryRoot)).toBe(project);
  expect(() => validateProjectContext({ ...project }, repositoryRoot)).toThrow(/issued/);
});
