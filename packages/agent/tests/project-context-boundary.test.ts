import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  loadProjectContext,
  loadProjectSetContext,
  normalizeProjectIds,
  PathProfileError,
  pathProfileGap,
  projectBindingFor,
  resolvePathProfile,
  validateProjectContext,
  validateProjectContextBinding,
  validateResolvedPathProfile,
  projectMayScopeRepositoryPath as mayScope,
  resolveProjectForRepositoryPath as lookup,
  resolveProjectPathMembership as membership,
  resolveSelectedProjectForRepositoryPath as select,
  type ProjectPathResolutionEntry as Entry,
} from '../src/config/project-context.ts';
import {
  runtimeConfigDigest,
  resolveAgentRoleProfile,
  resolveProviderWorkItemKind,
  validateConfiguredRepositoryAccess,
  validateRuntimeConfig,
  type PathProfileKey,
} from '../src/config/runtime-config.ts';
import { configuredTestContext } from './configured-context.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import {
  projectId,
  secondProjectId,
  issue,
  binding,
  boundary,
  disposeBoundary,
  restoreBoundary,
  required,
  watchStats,
} from './helpers/project-context-boundary-fixture.ts';
import * as check from './helpers/project-context-boundary-contracts.ts';

afterEach(restoreBoundary);

afterAll(disposeBoundary);

const nestedRoots = (): Entry[] => [
  { project_id: 'parent', project_root: 'products' },
  { project_id: 'foreign', project_root: 'products/foreign' },
];

const foreignPath = 'products/foreign/src/main.ts';

describe('project context path boundary', () => {
  test('resolves deepest project membership and requires a selected member for shared roots', () => {
    const projects: Entry[] = [
      { project_id: 'root', project_root: '.' },
      { project_id: 'services', project_root: 'services' },
      { project_id: 'billing', project_root: 'services/billing' },
    ];

    expect(lookup(projects, '.')).toMatchObject({ project_id: 'root', specificity: 0 });
    expect(lookup(projects, 'services/billing/src')).toMatchObject({
      project_id: 'billing',
      project_root: 'services/billing',
      specificity: 2,
    });
    expect(lookup(projects, 'services/other')).toMatchObject({ project_id: 'services' });

    check.invalidRoots();

    check.sharedRoots();
    const nested = nestedRoots();
    expect(membership(nested, foreignPath).project_ids).toEqual(['foreign']);
    expect(mayScope(nested, foreignPath, 'parent')).toBe(false);
    expect(mayScope(nested, foreignPath, 'foreign')).toBe(true);
    expect(() => select(nested, foreignPath, ['parent'])).toThrow(/outside the selected projects/);
    const upper = 'PRODUCTS/FOREIGN/src/main.ts';

    for (const file of [foreignPath, upper])
      expect(membership(nested, file, { platform: 'win32' }).project_ids).toEqual(['foreign']);
    expect(membership(nested, upper, { platform: 'posix' }).project_ids).toEqual([]);
    const implicitRoot: Entry[] = [{ project_id: 'implicit' }];
    expect(membership(implicitRoot, 'src/main.ts')).toEqual({
      project_ids: ['implicit'],
      project_root: '.',
      specificity: 0,
    });

    const overrideRoots: Entry[] = [
      { project_id: 'root', project_root: '.' },
      { project_id: 'nested', path_overrides: { project_root: 'services/nested///' } },
    ];

    expect(select(overrideRoots, 'services/nested/src/main.ts///', ['nested'])).toEqual({
      project_id: 'nested',
      project_root: 'services/nested',
      specificity: 2,
    });
    const missingRoots: Entry[] = [{ project_id: 'first' }, { project_id: 'second' }];
    expect(() => membership(missingRoots, 'src/main.ts')).toThrow(
      'multi-project entries require explicit project roots',
    );
    expect(() => membership(implicitRoot, '///')).toThrow('repository path must be relative');
    expect(() => lookup(projects, 'outside/../root')).toThrow(/unsafe path segment/);
  });

  test('keeps a nested project boundary when both ancestor and descendant are selected', () => {
    const projects = nestedRoots();
    const selected = expectReturned(() => select(projects, 'products/foreign/src/main.ts', ['parent', 'foreign']));

    expect(selected).toEqual({ project_id: 'foreign', project_root: 'products/foreign', specificity: 2 });
  });

  test('does not treat a sibling path prefix as project membership', () => {
    const projects: Entry[] = [{ project_id: 'billing', project_root: 'services/bill' }];
    const result = expectReturned(() => membership(projects, 'services/billing/src/index.ts'));
    expect(result).toEqual({ project_ids: [], project_root: null, specificity: -1 });
    expect(() => lookup(projects, 'services/billing/src/index.ts')).toThrow(/not covered by a configured project/);
  });

  test('canonicalizes task project ids without changing project identity', () => {
    expect(normalizeProjectIds(['billing', 'root', 'billing'])).toEqual(['billing', 'root']);
    expect(() => normalizeProjectIds([])).toThrow(/project ids must be non-empty/);
    expect(() => normalizeProjectIds(['billing', ''])).toThrow(/project id is invalid/);
  });

  test('denies a caller-owned project identity that drifts after membership admission', () => {
    let reads = 0;

    const projects: Entry[] = [
      {
        get project_id() {
          // Membership and configured-ID admission see the same identity; final lookup sees drift.
          return ++reads <= 7 ? 'selected' : 'drifted';
        },
        project_root: 'products',
      },
    ];

    assert.throws(
      () => select(projects, 'products/src/main.ts', ['selected']),
      (error) =>
        error instanceof PathProfileError && error.message === pathProfileGap + ': selected project is not configured',
    );
    assert.ok(reads > 7, 'the caller-owned identity must actually drift after configured-ID admission');
  });

  test('binds an exact multi-project context without a primary project', () => {
    const { project, set, repositoryRoot, repositoryId, config } = boundary();
    expect(projectBindingFor(project, 'missing-project')).toBeNull();
    const ids = [projectId, secondProjectId];
    const first = set([secondProjectId, projectId]);
    const reordered = set([...ids]);
    expect(reordered.project_ids).toEqual(ids);
    expect(first.project_ids).toEqual(ids);
    expect(set([projectId, projectId]).project_ids).toEqual([projectId]);

    for (const key of ['project_context_digest', 'integrations_digest', 'path_bindings_digest'] as const)
      expect(first[key]).toBe(reordered[key]);
    expect(first.project_bindings.map((entry) => entry.project_id)).toEqual(ids);
    expect(first.integration_bindings.map((entry) => entry.project_id)).toEqual(ids);
    expect(first).not.toHaveProperty('integration_binding');
    expect(() => set([])).toThrow(/project ids must be non-empty/);
    expect(() => set([projectId, 'missing'])).toThrow(/project identity is not configured/);
    const other = issue('repository:' + repositoryId + '/project:' + secondProjectId, {});
    expect(() =>
      loadProjectSetContext(repositoryRoot, config, repositoryId, [projectId], {
        trusted_overrides: { [secondProjectId]: other },
      }),
    ).toThrow(/exactly the selected project set/);
  });

  test('rejects unsafe repository-relative path forms', () => {
    const { resolve, scopeId, selected, repositoryRoot, config } = boundary();

    const invalid = (work_root: string | number | Record<string, never> | boolean | null) => {
      const trusted_override = issue(scopeId, { work_root });

      return () => resolvePathProfile(repositoryRoot, config, { ...selected, trusted_override });
    };

    expect(() => resolve({ work_root: '' })).toThrow(/work_root must be a non-empty relative path/);
    expect(invalid(null)).toThrow(/work_root must be a non-empty relative path/);

    for (const value of [1, {}, true, ...check.unsafePaths])
      expect(invalid(value), 'unsafe path accepted: ' + JSON.stringify(value)).toThrow(PathProfileError);
    expect(() => resolve({ work_root: '/absolute' })).toThrow(/not a safe repository-relative path/);

    for (const value of ['.git', '.GIT', 'a/.GIT/hooks'])
      expect(() => resolve({ work_root: value })).toThrow(/may not target .git/);
    expect(() => resolve({ work_root: 'a/..' })).toThrow(/work_root contains an unsafe path segment/);

    for (const work_root of ['a/~1x', 'a/conx', 'a/xcon'])
      expect(resolve({ work_root }).paths.work_root).toBe(work_root);
  });
  test('rejects unissued caller path overrides', () => {
    const { repositoryRoot, config, project, selected, repositoryId } = boundary();

    const forged = {
      schema: 'TrustedPathProfileOverride/v1',
      scope_id: binding(project, projectId).path_profile.scope_id,
      paths: { work_root: 'agent-runtime-new' },
    };

    const options = Object.defineProperty({ ...selected }, 'trusted_override', { value: forged, enumerable: true });
    expect(() => resolvePathProfile(repositoryRoot, config, options)).toThrow(/capability/);
    const overrides = Object.defineProperty({}, 'trusted_override', { value: forged, enumerable: true });
    expect(() => loadProjectContext(repositoryRoot, config, repositoryId, projectId, overrides)).toThrow(/capability/);
  });

  test('rejects selector and snapshot violations', () => {
    const { repositoryRoot, config, repositoryId, selected, load } = boundary();

    const profile = (project_id: string, repository_id = repositoryId) =>
      resolvePathProfile(repositoryRoot, config, { ...selected, repository_id, project_id });

    for (const [field, reason] of [
      ['repository_id', /repository id is invalid/],
      ['project_id', /project id is invalid/],
    ] as const) {
      const forged = Object.defineProperty({ ...selected }, field, { value: undefined });
      expect(() => resolvePathProfile(repositoryRoot, config, forged)).toThrow(reason);
    }

    for (const id of ['bad!', '!crmbx']) expect(() => profile(projectId, id)).toThrow(/repository id is invalid/);
    expect(() => profile('bad!')).toThrow(/project id is invalid/);
    expect(() => profile('a')).toThrow(/project identity is not configured/);
    const missing = 'project identity is not configured: ' + repositoryId + '/missing';
    expect(() => profile('missing')).toThrow(missing);

    for (const id of [secondProjectId, projectId]) expect(profile(id).scope_id).toContain('project:' + id);
    expect(() => profile(projectId, 'missing')).toThrow('repository identity is not configured: missing');

    for (const identity of [{ repository_id: repositoryId }, { project_id: projectId }])
      expect(() =>
        resolvePathProfile(repositoryRoot, config, { processing_scope: 'whole_repository', ...identity }),
      ).toThrow(/whole_repository scope cannot include project identity/);
    const stale = { ...structuredClone(config), config_revision: config.config_revision + 1 };
    expect(() => resolvePathProfile(repositoryRoot, stale, {})).toThrow(/runtime config snapshot is stale or forged/);
    expect(() => loadProjectContext(repositoryRoot, config, 'missing', projectId)).toThrow(
      'project context repository identity is invalid',
    );
    expect(() => load('missing')).toThrow(missing);
    expect(load(projectId).project_ids).toEqual([projectId]);
  });

  test('rejects wrong target types, hard links, blocked ancestors, and reparses', () => {
    const { tempRoot, relative, resolve } = boundary();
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
    const { repositoryRoot, config } = boundary();
    const expectedDev = 9_007_199_254_740_992n;
    const expectedIno = 9_007_199_254_740_993n;

    watchStats(
      () => {
        const profile = resolvePathProfile(repositoryRoot, config, { processing_scope: 'whole_repository' });
        expect(profile.path_identities.repository_root).toBe(`${expectedDev}:${expectedIno}`);
      },
      undefined,
      (statPath, options, exact) => {
        if (statPath === repositoryRoot && options?.bigint === true && options.throwIfNoEntry === false) {
          exact.dev = expectedDev;
          exact.ino = expectedIno;
        }
      },
    );
  });

  test('issues canonical profiles and validates bindings, identities, and path kinds', () => {
    const { repositoryRoot, config, project, resolve } = boundary();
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

    for (const [kind, type] of [
      ['wiki_path', 'file-parent'],
      ['documentation_policy_path', 'file'],
      ['work_root', 'directory'],
    ] as const) {
      const entry = required(
        primaryBinding.path_bindings.paths.find((row) => row.kind === kind),
        kind,
      );

      expect(entry.expected_type).toBe(type);
    }

    const overridden = resolve({ work_root: '.' });
    expect(overridden.provenance.work_root).toEqual({
      layer: 'trusted-override',
      pointer: '$trusted_override.paths.work_root',
    });
    expect(validateResolvedPathProfile(primaryBinding.path_profile, repositoryRoot)).toBe(primaryBinding.path_profile);
    expect(validateResolvedPathProfile(whole, repositoryRoot)).toBe(whole);
    expect(validateProjectContextBinding(project, repositoryRoot)).toBe(project);
    expect(validateProjectContext(project, repositoryRoot)).toBe(project);

    check.secondaryBindings();
    check.rejectForgedProfiles();
  });

  test('validates each selected project path profile with one filesystem scan', () => {
    const { repositoryRoot } = boundary();
    const context = check.selectedContext();

    const targets = new Map(
      context.project_bindings.map((entry) => [entry.path_profile.resolved_paths.project_root, 0]),
    );

    const expectedTargetReads = [...targets.keys()].map(
      (target) =>
        context.path_profiles
          .flatMap((profile) => Object.values(profile.resolved_paths))
          .filter((value) => value === target).length,
    );

    watchStats(
      () => {
        expect(validateProjectContext(context, repositoryRoot)).toBe(context);
        expect(targets.size).toBe(2);
        expect([...targets.values()]).toEqual(expectedTargetReads);
      },
      (statPath, options) => {
        const target = path.resolve(String(statPath));

        if (targets.has(target) && options?.bigint === true) targets.set(target, (targets.get(target) ?? 0) + 1);
      },
    );
  });

  test('rejects unissued and foreign-root profiles before reading runtime configuration', () => {
    const { repositoryRoot, runtimeConfigPath, project } = boundary();
    writeFileSync(runtimeConfigPath, 'not a runtime config');
    expect(() => validateResolvedPathProfile({}, repositoryRoot)).toThrow(
      'resolved path profile must be issued by resolvePathProfile',
    );
    expect(() =>
      validateResolvedPathProfile(binding(project, projectId).path_profile, path.join(repositoryRoot, 'missing')),
    ).toThrow('resolved path profile identity is invalid');
  });

  test('rejects a runtime config change during project path validation', () => {
    const { project, repositoryRoot, changeConfig } = boundary();
    const target = binding(project, projectId).path_profile.resolved_paths.project_root;
    let changed = false;
    watchStats(
      () => {
        expect(() => validateProjectContext(project, repositoryRoot)).toThrow();
        expect(changed).toBe(true);
      },
      (statPath) => {
        if (!changed && path.resolve(String(statPath)) === target) {
          changed = true;
          changeConfig();
        }
      },
    );
  });

  test('rejects a runtime config change during the final selected project profile scan', () => {
    const { set, changeConfig } = boundary();
    const scan = () => set([secondProjectId, projectId]);
    const target = required(scan().path_profiles.at(-1), 'final selected project profile').resolved_paths.project_root;
    check.measureScan(target, scan, changeConfig);
  });

  test('binds current-v1 repository and project contours', () => {
    const { repositoryRoot, config, selected, relative, tempRoot, loadConfigFixture, load } = boundary();
    expect.assertions(13);

    check.repositoryDefaults();
    const active = loadConfigFixture(structuredClone(config));
    const context = load(projectId, active);

    function withRoot(source: typeof config, root: string) {
      return loadConfigFixture({
        ...source,
        projects: source.projects.map((entry) =>
          entry.project_id === projectId
            ? { ...entry, path_overrides: { ...entry.path_overrides, work_root: relative(root) } }
            : entry,
        ),
      });
    }

    const overrideRoot = tempRoot();
    const overridden = withRoot(active, overrideRoot);
    const profile = binding(load(projectId, overridden), projectId).path_profile;
    expect(profile.paths.work_root).toBe(relative(overrideRoot));
    expect(profile.resolved_paths.work_root).toBe(overrideRoot);
    expect(profile.provenance.work_root.layer).toBe('project-config');
    const { paths } = overridden;

    const stale = loadConfigFixture({
      ...overridden,
      paths: { ...paths, defaults: { ...paths.defaults, work_root: paths.defaults.work_root + '/changed' } },
    });

    expect(() => validateProjectContextBinding(context, repositoryRoot)).toThrow(
      'resolved path profile config is stale',
    );

    const changed = loadConfigFixture({
      ...config,
      control: { ...stale.control, checkpoint_name: stale.control.checkpoint_name + '-changed' },
    });

    expect(() => validateProjectContext(context, repositoryRoot)).toThrow('project context configuration is stale');
    const profileRoot = tempRoot();

    const final = resolvePathProfile(
      repositoryRoot,
      withRoot({ ...config, projects: changed.projects }, profileRoot),
      selected,
    );

    rmSync(profileRoot, { recursive: true, force: true });
    expect(() => validateResolvedPathProfile(final, repositoryRoot)).toThrow(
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

  check.optionalConfig(config);

  check.invalidSelectors(config, projectBinding.project_id);
  check.invalidWorkflows(config);
  const whole = resolvePathProfile(repositoryRoot, config, { processing_scope: 'whole_repository' });
  expect(validateResolvedPathProfile(whole, repositoryRoot)).toBe(whole);
  expect(() => validateResolvedPathProfile({ ...whole }, repositoryRoot)).toThrow(/issued/);
  expect(validateConfiguredRepositoryAccess(repositoryRoot).attested).toBe(true);
  expect(validateProjectContext(project, repositoryRoot)).toBe(project);
  expect(() => validateProjectContext({ ...project }, repositoryRoot)).toThrow(/issued/);
});
