import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type AgentRuntimeConfig, runtimePackageCodePaths } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { type StateVersion } from '../../src/host-state.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.js';
import { parseTestRunPayload, requireStateVersion } from './run-entrypoint-test-support.ts';
import {
  bindConfiguredFrontierCurrentRuntimeEndpoint,
  seedFrontierHostFixture,
  withConfiguredFrontierHostFixture,
} from './configured-frontier-host-fixture.ts';
import type { DeliveredWorkContinuationRequest } from '../../src/orchestration/delivered-work-continuation.ts';
import type { LocalWorkAdmissionInput } from '../../src/orchestration/local-work-admission.ts';
import { record, requireTypedFunction, runSuccessfully } from './run-entrypoint-shared.ts';

export function repositoryRelative(root: string, file: string): string {
  return path.relative(root, file).replaceAll('\\', '/');
}

export const observeOwnedDatabaseLifetime = async (databasePath: string) => {
  const openedHandles = new Set<Database>();
  const closedHandles = new Set<Database>();
  const rawDatabase = await import('../../src/config/workspace-database-raw.ts');
  const hostDatabase = await import('../../src/host-state.ts');

  const track = (database: Database) => {
    if (path.resolve(database.filename) === databasePath) openedHandles.add(database);

    return database;
  };

  const originalOpen = rawDatabase.openUnadmittedWorkspaceDatabase;

  const openSpy = spyOn(rawDatabase, 'openUnadmittedWorkspaceDatabase').mockImplementation(
    (...parameters: Parameters<typeof originalOpen>) => track(originalOpen(...parameters)),
  );

  const originalHostOpen = hostDatabase.openHostStateDatabase;

  const hostOpenSpy = spyOn(hostDatabase, 'openHostStateDatabase').mockImplementation(
    (...parameters: Parameters<typeof originalHostOpen>) => track(originalHostOpen(...parameters)),
  );

  const originalClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

  requireTypedFunction<Database['close']>(originalClose, 'SQLite close method is unavailable');

  const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
    this: Database,
    ...parameters: Parameters<Database['close']>
  ) {
    originalClose.call(this, ...parameters);

    if (openedHandles.has(this)) closedHandles.add(this);
  });

  return {
    assertAllClosed(): void {
      expect(openedHandles.size).toBeGreaterThan(0);
      expect(closedHandles.size).toBe(openedHandles.size);
      expect([...openedHandles].every((database) => closedHandles.has(database))).toBe(true);
    },
    restore: (): void => {
      const errors: unknown[] = [];

      for (const spy of [closeSpy, openSpy, hostOpenSpy]) {
        try {
          spy.mockRestore();
        } catch (error) {
          errors.push(error);
        }
      }

      if (errors.length === 1) throw errors[0];

      if (errors.length > 1) throw new AggregateError(errors, 'Database lifetime observers could not both restore');
    },
  };
};

export const prepareMutationIntake = (
  args: readonly string[],
  config: AgentRuntimeConfig,
  options: { readonly sourcePath?: string; readonly risk?: 'low' | 'medium' | 'high' } = {},
) => {
  const valueAfter = (flag: string) => {
    const index = args.indexOf(flag);
    const value = args[index + 1];

    if (index < 0 || !value) throw new Error(`Mutation fixture is missing ${flag}.`);

    return value;
  };

  const root = valueAfter('--project-root');
  const workId = valueAfter('--work-id');
  const projectId = valueAfter('--project');
  const project = config.projects.find((candidate) => candidate.project_id === projectId);

  if (!project) throw new Error(`Mutation fixture project is missing: ${projectId}`);
  const projectRoot = path.resolve(root, project.project_root);

  const sourcePath =
    options.sourcePath ?? repositoryRelative(root, path.join(projectRoot, 'mutation-fixture-source.md'));

  const sourceAbsolutePath = path.resolve(root, sourcePath);

  if (!sourceAbsolutePath.startsWith(`${path.resolve(root)}${path.sep}`))
    throw new Error('Mutation fixture source must be inside the repository root.');
  mkdirSync(path.dirname(sourceAbsolutePath), { recursive: true });

  if (!existsSync(sourceAbsolutePath)) writeFileSync(sourceAbsolutePath, '# Public CLI mutation fixture source\n');
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), [sourcePath]);
  const sourceEntry = source.entries[0];

  if (!sourceEntry) throw new Error('Mutation fixture source snapshot entry is missing');
  const workDir = path.join(root, '.agent', 'work', workId);
  mkdirSync(workDir, { recursive: true });
  const relative = (name: string) => `.agent/work/${workId}/${name}`;
  const runtimePaths = runtimePackageCodePaths(config.runtime.bundle);

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: `scope-${workId}`,
    work_id: workId,
    source_revision: source.digest,
    ac_ids: ['AC-CLI-1'],
    allowed_paths: [sourcePath],
    implementation_paths: [sourcePath],
    documentation_paths: [],
    changed_symbols: [],
    non_goals: ['Source mutation'],
    acceptance_trace: ['AC-CLI-1'],
    behavior_trace: ['SR-CLI-1'],
    test_trace: ['Public CLI mutation fixture'],
    diagnostic_trace: ['Fixture'],
    attribution: { thread_id: 'mutation-native-session', pointer: relative('intake.json') },
    owner: 'fixture',
    created_at: new Date().toISOString(),
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: `acceptance-${workId}`,
    version: 1,
    ac_ids: scope.ac_ids,
    source: sourcePath,
    scope: scope.scope_id,
    source_revision: source.digest,
    contracts: [
      {
        id: 'AC-CLI-1',
        definition: 'Keep public CLI state and report handling bound to this admitted attempt.',
        sr: 'SR-CLI-1',
        evidence: ['fixture'],
      },
    ],
  };

  const workItem: LocalWorkAdmissionInput['workItem'] = {
    schema: 'WorkItem/v1',
    id: workId,
    provider: 'local',
    provider_type: 'Research',
    canonical_kind: 'research',
    intent: 'information_research',
    project_id: projectId,
    title: 'Public CLI mutation fixture',
    description: 'Exercise the public CLI with explicitly admitted work.',
    risk_flags: [],
    labels: [],
  };

  const intake = {
    schema: 'VidaLocalSessionIntake/v1',
    native_session_handle: 'mutation-native-session',
    work_item: workItem,
    scope_path: relative('scope.json'),
    acceptance_path: relative('acceptance.json'),
    runtime_code_paths: runtimePaths,
    route: 'R2',
    risk: options.risk ?? 'low',
    change_kind: 'fix',
  };

  writeFileSync(path.join(workDir, 'scope.json'), record(scope));
  writeFileSync(path.join(workDir, 'acceptance.json'), record(acceptance));
  const intakePath = path.join(workDir, 'intake.json');
  writeFileSync(intakePath, record(intake));
  const admittedArgs = args.map((value, index) => (args[index - 1] === '--scope-digest' ? source.digest : value));

  return {
    args: admittedArgs,
    admissionArgs: [...admittedArgs, '--intake', intakePath],
    nativeSessionHandle: intake.native_session_handle,
    sourceEntry,
    runtimePaths,
  };
};

export const configuredFrontierRunArgs = (root: string, request: DeliveredWorkContinuationRequest, inspect = true) => {
  const sourcePaths = request.currentSourceScope.entries.map((entry) => entry.path);
  const workPath = sourcePaths[0];
  const projectId = request.identity.project_ids[0];

  if (!workPath || !projectId) throw new Error('Configured frontier is missing its current Source or project path');

  return {
    sourcePaths,
    args: [
      '--project-root',
      root,
      '--repository',
      request.identity.repository_id,
      '--project',
      projectId,
      '--work-path',
      workPath,
      '--work-id',
      request.identity.work_id,
      '--attempt',
      String(request.attempt),
      '--scope-digest',
      request.currentSourceScope.digest,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      request.action.workflow_id,
      ...(inspect ? ['--inspect', 'true'] : []),
    ],
  };
};

type ConfiguredFrontierHostAction = Parameters<typeof withConfiguredFrontierHostFixture>[0];

type ConfiguredFrontierRunFixture = Parameters<ConfiguredFrontierHostAction>[0];

type ConfiguredFrontierRunSetup = Parameters<ConfiguredFrontierHostAction>[1];

export const issueConfiguredFrontierWave = async (
  fixture: ConfiguredFrontierRunFixture,
  setup: ConfiguredFrontierRunSetup,
) => {
  const { root, config, input, intakePath } = setup;
  const { request } = bindConfiguredFrontierCurrentRuntimeEndpoint(input, { root, config, intakePath });
  seedFrontierHostFixture(fixture, input);
  await bindControlledRuntimeInitialization(root, config, fixture.store);

  const { args } = configuredFrontierRunArgs(root, request, false),
    expected = (version: StateVersion) => [
      '--expected-revision',
      String(version.revision),
      '--expected-digest',
      version.digest,
    ],
    issued = parseTestRunPayload(
      await runSuccessfully([
        ...args,
        ...expected(requireStateVersion(input.receipt.journal_version)),
        '--issue-wave',
        'true',
      ]),
    ),
    initial = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

  if (!initial) throw new Error('Configured-frontier issue did not persist its native continuation');
  expect(issued.status).toBe('issued');
  expect(initial.action_status).toBe('issued');
  expect(initial.items.length).toBeGreaterThan(0);

  return {
    request,
    initial,
    successorWork: input.receipt.successor_work,
    reportArgs: (version: StateVersion, reportPath: string) => [...args, ...expected(version), '--report', reportPath],
    stateVersion: requireStateVersion(issued.state_version),
  };
};

/** Public CLI arguments for the fixture research Work. */
export const mutationRunArguments = (repositoryRoot: string): string[] => [
  '--project-root',
  repositoryRoot,
  '--repository',
  'fixture-repository',
  '--project',
  'fixture-project',
  '--work-path',
  'agent-runtime-new',
  '--work-id',
  'work-17',
  '--attempt',
  '2',
  '--scope-digest',
  'a'.repeat(64),
  '--team',
  'default-development',
  '--kind',
  'research',
  '--intent',
  'information_research',
];
