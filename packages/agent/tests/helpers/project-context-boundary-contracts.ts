import {
  resolveProjectForRepositoryPath as lookup,
  resolveSelectedProjectForRepositoryPath as select,
  projectMayScopeRepositoryPath as mayScope,
  loadProjectContext,
  resolvePathProfile,
  type ProjectContext,
  PathProfileError,
} from '../../src/config/project-context.ts';
import { selectWorkflow, validateCandidateIsolation } from '../../src/config/runtime-config.ts';
import { RuntimeConfigError } from '../../src/config/runtime-config-error-boundary.ts';
import { watchStats } from './project-context-boundary-fixture.ts';
import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import path from 'node:path';
import {
  loadProjectSetContext,
  issueTestTrustedPathProfileOverride,
  pathProfileGap,
  resolveProjectPathMembership,
  validateProjectContext,
  validateProjectContextBinding,
  validateResolvedPathProfile,
  requireAbsoluteRepositoryRoot,
  type ProjectPathResolutionEntry,
} from '../../src/config/project-context.ts';
import {
  resolveAgentRoleProfile,
  resolveProviderWorkItemKind,
  validateRuntimeConfig,
  validateWorkflowConfiguration,
  type AgentRuntimeConfig,
} from '../../src/config/runtime-config.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { binding, boundary, issue, projectId, required, secondProjectId } from './project-context-boundary-fixture.ts';

export function invalidRoots() {
  const empty = 'must be a non-empty relative path';
  const relative = 'must be repository-relative';
  const unsafe = 'contains an unsafe path segment';

  for (const [diagnostic, values] of [
    [empty, ['', 42, true, {}, { length: 1 }, ['services']]],
    [relative, ['/absolute', 'a\\b']],
    [unsafe, ['a/..', 'a/.', './a', 'a//b', 'a/con', 'a/b.', 'a/b ', 'a/\u0001b']],
  ] as const) {
    for (const value of values) {
      const entry: ProjectPathResolutionEntry = isStringValue(value)
        ? { project_id: 'billing', project_root: value }
        : { project_id: 'billing' };

      if (!isStringValue(value)) Object.defineProperty(entry, 'project_root', { value });
      assert.throws(() => resolveProjectPathMembership([entry], '.'), {
        name: 'PathProfileError',
        code: pathProfileGap,
        message: pathProfileGap + ': project root ' + diagnostic,
      });
    }
  }
}

export function secondaryBindings() {
  const { load, config, project } = boundary();
  const second = load(secondProjectId);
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
}

export function rejectForgedProfiles() {
  const { repositoryRoot, project, resolve } = boundary();
  const primaryBinding = binding(project, projectId);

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

  const invalid = Object.defineProperty({ root: '' }, 'root', { value: null });
  expect(() => requireAbsoluteRepositoryRoot(invalid.root)).toThrow('trusted repository root must be absolute');
  expect(() => requireAbsoluteRepositoryRoot('.')).toThrow('trusted repository root must be absolute');
  expect(() => requireAbsoluteRepositoryRoot(repositoryRoot + path.sep + '.')).toThrow(
    'trusted repository root must be canonical',
  );
  assert.throws(() => resolve({ work_root: 'a/../b' }), {
    name: 'PathProfileError',
    code: pathProfileGap,
    message: `${pathProfileGap}: $trusted_override.paths.work_root contains an unsafe path segment`,
  });
}

export function selectedContext() {
  const { load, repositoryRoot, config, repositoryId } = boundary();
  const ids = [projectId, secondProjectId];

  const trusted_overrides = Object.fromEntries(
    ids.map((id) => [id, issue(binding(load(id), id).path_profile.scope_id, { project_root: 'products/' + id })]),
  );

  return loadProjectSetContext(repositoryRoot, config, repositoryId, ids, { trusted_overrides });
}

export function optionalConfig(config: AgentRuntimeConfig) {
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
}

export function invalidWorkflows(config: AgentRuntimeConfig) {
  for (const duplicate of [false, true]) {
    const sample = structuredClone(config);

    if (!duplicate)
      Object.defineProperty(sample.agents.role_instructions, 'fake', {
        configurable: true,
        enumerable: true,
        value: {
          description: 'fake',
          consumes: ['DevelopmentTaskPacket/v1'],
          produces: ['ImplementationResult/v1'],
          rules: ['fake'],
        },
      });

    const workflow = required(sample.workflows.implementation_new, 'implementation_new workflow');
    Object.defineProperty(workflow, 'stages', {
      value: workflow.stages.map((stage) => {
        if (stage.kind !== 'develop') return stage;

        const assignments = duplicate
          ? [...stage.assignments, ...stage.assignments]
          : [{ ...stage.assignments[0], role: 'fake' }];

        return { ...stage, assignments };
      }),
    });
    expect(() => validateWorkflowConfiguration(sample)).toThrow(/developer-orchestrator/);
  }
}

export const unsafePaths = [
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
];

export function sharedRoots() {
  const equalRoots: ProjectPathResolutionEntry[] = [
    { project_id: 'aa', project_root: 'packages/a' },
    { project_id: 'bb', project_root: 'packages/a' },
  ];

  const src = 'packages/a/src';
  const guide = 'wiki/skills/guide.md';
  const both = ['aa', 'bb'];
  const location = { project_root: 'packages/a', specificity: 2 };
  const selected = { project_id: 'bb', ...location };
  expect(resolveProjectPathMembership(equalRoots, src)).toEqual({ ...location, project_ids: both });
  expect(() => lookup(equalRoots, src)).toThrow(/ambiguous project roots/);
  expect(lookup(equalRoots, src, { selected_project_id: 'bb' })).toMatchObject(selected);
  expect(select(equalRoots, src, ['bb'])).toEqual(selected);
  expect(mayScope(equalRoots, src, 'aa')).toBe(true);
  expect(mayScope(equalRoots, src, 'bb')).toBe(true);
  expect(mayScope(equalRoots, guide, 'aa')).toBe(true);
  expect(select(equalRoots, guide, ['aa'])).toMatchObject({ project_id: 'aa', specificity: -1 });

  for (const file of [src, guide])
    expect(() => select(equalRoots, file, both)).toThrow(/ambiguous selected project membership/);
  expect(() => select(equalRoots, src, ['aa', 'ghost'])).toThrow(/selected project is not configured/);

  expect(() => resolveProjectPathMembership(equalRoots, 'packages/a/../foreign')).toThrow(/unsafe path segment/);
}

export function repositoryDefaults() {
  const { repositoryRoot, config, selected, loadConfigFixture } = boundary();

  const repositoryConfig = loadConfigFixture({
    ...structuredClone(config),
    paths: {
      ...config.paths,
      processing_scope: 'whole_repository',
      defaults: { ...config.paths.defaults, work_root: '.' },
    },
  });

  const scope = 'repository:' + config.config_id;

  const withOverride = (paths: null | Record<string, string>) => () =>
    resolvePathProfile(repositoryRoot, repositoryConfig, { trusted_override: issue(scope, paths) });

  expect(() => issueTestTrustedPathProfileOverride(null)).toThrow('trusted path override must be an object');
  expect(withOverride(null)).toThrow('$trusted_override.paths must be an object');

  for (const key of ['repository_root', 'unexpected'])
    expect(withOverride({ [key]: '.' })).toThrow('$trusted_override.paths contains an unknown path key: ' + key);

  const resolved = resolvePathProfile(repositoryRoot, repositoryConfig);
  expect(resolved.scope_id).toBe(scope);
  expect(resolved.registry_hash).toMatch(/^[a-f0-9]{64}$/);
  const override = () => issue(scope, { work_root: '.' });
  const repositoryProfile = resolvePathProfile(repositoryRoot, repositoryConfig, { trusted_override: override() });
  expect(repositoryProfile.paths.work_root).toBe('.');
  expect(validateResolvedPathProfile(repositoryProfile, repositoryRoot)).toBe(repositoryProfile);
  expect(() => loadProjectContext(repositoryRoot, repositoryConfig, 'unconfigured-repository', projectId)).toThrow(
    'project context repository identity is invalid',
  );
  let scopeMismatch: unknown;

  try {
    resolvePathProfile(repositoryRoot, repositoryConfig, { ...selected, trusted_override: override() });
  } catch (error) {
    scopeMismatch = error;
  }

  expect(
    scopeMismatch instanceof PathProfileError &&
      scopeMismatch.message === 'GAP-RTNEW-PATH-PROFILE-001: trusted path override is not bound to the selected scope',
  ).toBe(true);

  const partialConfig = loadConfigFixture({
    ...structuredClone(config),
    projects: config.projects.map((entry) => {
      if (entry.project_id !== projectId) return entry;
      const { path_overrides: _omitted, ...partial } = entry;

      return partial;
    }),
  });

  const partialProfile = resolvePathProfile(repositoryRoot, partialConfig, selected);
  expect(partialProfile.paths.project_root).toBe(
    required(
      partialConfig.projects.find((entry) => entry.project_id === projectId),
      'partial project config',
    ).project_root,
  );
}

export function registrations(repositoryRoot: string, config: AgentRuntimeConfig) {
  const executor = resolveAgentRoleProfile(repositoryRoot, 'executor');
  expect(executor.model).toBeTypeOf('string');
  expect(executor).toBe(required(config.agents.profiles.executor, 'executor profile'));
  expect(() => resolveAgentRoleProfile(repositoryRoot, 'missing')).toThrow(
    /^agent role profile is not registered: missing$/,
  );
  expect(resolveProviderWorkItemKind(config, 'azure', 'Epic')).toBe('epic');
  expect(() => resolveProviderWorkItemKind(config, 'azure', 'Unknown')).toThrow(
    /^work item provider type is not registered: azure\/Unknown$/,
  );
  expect(() => resolveProviderWorkItemKind(config, 'missing', 'Epic')).toThrow(
    /^work item provider type is not registered: missing\/Epic$/,
  );
}

export function invalidSelectors(config: AgentRuntimeConfig, project: string) {
  const forged = {
    ...config,
    workflow_bindings: config.workflow_bindings.map((binding) => ({ ...binding, priority: binding.priority - 100 })),
  };

  expect(() =>
    selectWorkflow(forged, {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project,
      risk_flags: ['security'],
      labels: [],
    }),
  ).toThrow(/loadRuntimeConfig/);
  expect(() =>
    selectWorkflow(config, {
      team: 'missing',
      kind: 'task',
      intent: 'task_execution',
      project,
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
}

export function measureScan(target: string, scan: () => ProjectContext, changeConfig: () => void) {
  let reads = 0;
  let changed = false;

  function observe(stop?: number) {
    watchStats(
      () => {
        if (stop === undefined) scan();
        else expect(scan).toThrow();
      },
      (statPath, options) => {
        if (path.resolve(String(statPath)) !== target || options?.bigint !== true) return;
        reads++;

        if (!changed && reads === stop) {
          changed = true;
          changeConfig();
        }
      },
    );
  }

  observe();
  const expected = reads;
  expect(expected).toBeGreaterThan(0);
  reads = 0;
  observe(expected);
  expect(changed).toBe(true);
  expect(reads).toBe(expected);
}
