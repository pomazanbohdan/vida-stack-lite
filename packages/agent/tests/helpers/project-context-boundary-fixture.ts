import { spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  loadRuntimeConfig,
  type AgentRuntimeConfig,
  type PathProfileOverride,
} from '../../src/config/runtime-config.ts';
import {
  issueTestTrustedPathProfileOverride,
  loadProjectContext,
  loadProjectSetContext,
  projectBindingFor,
  resolvePathProfile,
  type ProjectContext,
  type ProjectContextProjectBinding,
} from '../../src/config/project-context.ts';
import { writeLegacyConfigurationFixture } from './legacy-configuration-fixture.ts';
import { expectReturned } from './expect-rejection.ts';

export const projectId = 'sample';
export const secondProjectId = 'second';

export function binding(context: ProjectContext, selectedProjectId: string): ProjectContextProjectBinding {
  const result = projectBindingFor(context, selectedProjectId);

  if (result === null) throw new Error('project binding fixture is missing: ' + selectedProjectId);

  return result;
}

export function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(label + ' fixture is missing');

  return value;
}

function legacyFixture(value: AgentRuntimeConfig): AgentRuntimeConfig {
  if (value.schema !== 'AgentRuntimeConfig/v1') throw new Error('Expected a legacy v1 boundary fixture');

  return value;
}

export function issue<T>(scope_id: string, paths: T) {
  return issueTestTrustedPathProfileOverride({ schema: 'TrustedPathProfileOverride/v1', scope_id, paths });
}

function createBoundary() {
  const root = mkdtempSync(path.join(tmpdir(), 'project-context-boundary-'));

  try {
    mkdirSync(path.join(root, 'products', projectId), { recursive: true });
    mkdirSync(path.join(root, 'products', secondProjectId), { recursive: true });

    const fixture = writeLegacyConfigurationFixture({
      projectRoot: root,
      repository: 'project-context-fixture',
      projectMappings: [`${projectId}=products/${projectId}`, `${secondProjectId}=products/${secondProjectId}`],
    });

    const { configPath: runtimeConfigPath, configText: initialRuntimeConfig } = fixture;
    const temporaryRoots: string[] = [];
    mkdirSync(path.join(root, '.agent', 'work'), { recursive: true });
    const config = legacyFixture(expectReturned(() => loadRuntimeConfig(root)));
    const repositoryId = config.repository.repository_id;
    const project = expectReturned(() => loadProjectContext(root, config, repositoryId, projectId));
    const scopeId = expectReturned(() => binding(project, projectId).path_profile.scope_id);

    const selected = {
      processing_scope: 'selected_project',
      repository_id: repositoryId,
      project_id: projectId,
    } as const;

    const load = (id: string, current = config) => loadProjectContext(root, current, repositoryId, id);
    const set = (ids: string[]) => loadProjectSetContext(root, config, repositoryId, ids);

    const resolve = (paths: PathProfileOverride = {}) =>
      resolvePathProfile(root, config, { ...selected, trusted_override: issue(scopeId, paths) });

    const relative = (value: string) => path.relative(root, value).split(path.sep).join('/');

    function loadConfigFixture(value: AgentRuntimeConfig): AgentRuntimeConfig {
      const serialized = JSON.stringify(value);

      if (serialized === undefined) throw new Error('runtime config fixture could not be serialized');
      // JSON is valid YAML and keeps the fixture bytes deterministic.
      writeFileSync(runtimeConfigPath, serialized + '\n');

      return legacyFixture(loadRuntimeConfig(root));
    }

    function tempRoot(): string {
      const value = realpathSync(mkdtempSync(path.join(root, '.agent', 'work', 'agent-runtime-project-context-')));

      temporaryRoots.push(value);

      return value;
    }

    function changeConfig() {
      const control = { ...config.control, checkpoint_name: config.control.checkpoint_name + '-changed' };
      writeFileSync(runtimeConfigPath, JSON.stringify({ ...structuredClone(config), control }) + '\n');
    }

    function restore() {
      writeFileSync(runtimeConfigPath, initialRuntimeConfig);

      while (temporaryRoots.length) {
        const directory = temporaryRoots.pop();

        if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
      }
    }

    return {
      repositoryRoot: root,
      config,
      project,
      repositoryId,
      scopeId,
      selected,
      load,
      set,
      resolve,
      relative,
      loadConfigFixture,
      tempRoot,
      changeConfig,
      restore,
      runtimeConfigPath,
    };
  } catch (error) {
    process.stderr.write('Retained failed boundary fixture: ' + root + '\n');
    throw error;
  }
}

let current: ReturnType<typeof createBoundary> | undefined;

export function boundary() {
  return (current ??= createBoundary());
}

export function restoreBoundary() {
  current?.restore();
}

export function disposeBoundary() {
  if (current) rmSync(current.repositoryRoot, { recursive: true, force: true });
  current = undefined;
}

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

export function watchStats(run: () => void, before?: LstatSyncInterception, onBigInt?: BigIntStatInterception) {
  const implementation = interceptLstatSync(fs.lstatSync, before, onBigInt);
  const stats = spyOn(fs, 'lstatSync').mockImplementation(implementation);

  try {
    run();
  } finally {
    stats.mockRestore();
  }
}
