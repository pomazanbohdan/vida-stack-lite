import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import type { SpawnSyncReturns } from 'node:child_process';
import type { createFixtureChildObserver } from './fixture-child-observation.ts';
import { openRootFileSync, readFileDescriptorBoundedSync } from '@openclaw/fs-safe/advanced';
import { sha256 } from './bun-coverage-evidence.ts';
import { completeOwnedCleanup } from './owned-cleanup-completion.ts';
import { observeOwnedProcessGroup } from './owned-process-group.ts';
import { cliCommandContracts } from '../bin/cli-command-contracts.ts';
import { cliMetadataResult } from '../bin/cli-metadata.ts';
import { installerContour, mutationPartitions } from './mutation-partitions.ts';
import { runOptionDetails } from '../bin/run-cli-options.ts';
import { validateIssueSqlConsumption } from './coverage-cli-sql-join.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import {
  parseCliChildLaunch,
  parseCliChildObservation,
  parseCliChildReceipt,
  parseCliCommandResult,
  parseCliInputPayload,
  parseCliInputStream,
  parseCliIntakeRecord,
  parseCliParentInputRow,
  parseCliPreparedActionRequest,
  parseCliPreparedBinding,
  parseCliProofRecord,
  parseCliScopeRecord,
  type CliChildCoverageCounters,
  type CliInputStreamProof,
  type CliPreparedBindingProof,
  type CliProofReference,
} from './coverage-cli-child-boundary.ts';

type Digest = { path: string; sha256: string };

export type CliCoverageManifest = {
  schema: string;
  run_id: string;
  sources: readonly Digest[];
  tests: readonly string[];
  test_selection: { mode: string; contour?: string; sources?: readonly string[]; tests: readonly string[] };
  source_fingerprint: string;
  test_fingerprint: string;
  tool_fingerprint: string;
  runtime_executable_sha256: string;
  module_inputs: readonly Digest[];
  tool_inputs: readonly Digest[];
  execution_scope?: unknown;
};

export type CliCoverageContext = {
  root: string;
  snapshot: string;
  directory: string;
  manifest: CliCoverageManifest;
  manifest_sha256: string;
};

type Reference = { path: string; sha256: string };

type Output = Reference & { bytes: number };

type CliChildObservation = {
  id: string;
  subject_role: string;
  parent_pid: number;
  pid: number;
  exit_code: number | null;
  signal: string | null;
  error_observed: boolean;
  complete: boolean;
  launch: Reference;
  receipt: Reference;
  terminal: Reference;
  stdout: Output;
  stderr: Output;
  process_group_state?: 'gone' | 'present' | 'unknown';
};

export type CliChildLaunch = {
  schema: 'VidaBunCoverageCliLaunch/v1';
  subject_role: string;
  id: string;
  run_id: string;
  parent_pid: number;
  executable: string;
  runtime_executable_sha256: string;
  entry: Digest;
  preload: Digest;
  original_argv: string[];
  effective_argv: string[];
  original_encoding: 'utf8';
  capture_encoding: 'buffer';
  cwd: string;
  environment_sha256: string;
  manifest_sha256: string;
  native_options: Record<string, unknown>;
  budget_ms: string | null;
  deadline_ms: string | null;
  prepared?: CliPreparedBinding;
  work_item_inputs?: Digest[];
};

type CliPreparedBinding = {
  id: string;
  argv: string[];
  inputs: Record<string, unknown>[];
  issue_targets?: CliPreparedIssueTarget[];
  launch: Reference;
  receipt: Reference;
  terminal: Reference;
  stdout: Output;
  prepared_output?: Record<string, unknown>;
};

type CliPreparedIssueTarget =
  | {
      role: 'intake';
      path: string;
      origin: {
        path: string;
        realpath: string;
        identity: Record<string, unknown>;
        bytes: number;
        sha256: string;
      };
    }
  | { role: 'runtime-config' | 'runtime-initialization' | 'selected-source'; path: string };

const source = 'bin/development-controller.ts';
const test = 'tests/development-controller.test.ts';
const publicSources = ['bin/repair-work-state.ts', 'bin/scope.ts', 'bin/vida-agent.ts'];

const publicTests = [
  'tests/scope-help-parity.test.ts',
  'tests/scoped-source-snapshot.test.ts',
  'tests/run-entrypoint.test.ts',
  'tests/automatic-work-absorption.test.ts',
  'tests/admitted-runtime-canonical-intake.test.ts',
];

const toolchainSources = ['bin/bun.ts'];
const toolchainTests = ['tests/bun-toolchain.test.ts', 'tests/bun-cache-routing.test.ts'];
const workItemEntrypoint = 'bin/vida-agent.ts';
const declaredWorkItemContour = 'bun-work-items';
const workItemSources = [workItemEntrypoint, 'bin/work-item.ts'];
const workItemTests = ['tests/work-item-cli.test.ts'];

const workItemCombinedSources = [
  ...workItemSources,
  'src/work-items/catalog.ts',
  'src/work-items/key.ts',
  'src/work-items/store.ts',
];

const workItemCombinedTests = [
  ...workItemTests,
  'tests/local-work-item-fixture-custody.test.ts',
  'tests/local-work-item-hardening.test.ts',
  'tests/local-work-item-recovery.test.ts',
  'tests/local-work-item-store.test.ts',
  'tests/work-item-catalog.test.ts',
];

const preload = 'tooling/bun-coverage-preload.ts';
const launchEnvironment = 'VIDA_BUN_COVERAGE_CLI_LAUNCH';
const maxProofBytes = 4 * 1024 * 1024;
const preparedChildTimeoutMs = 60_000;

export const preparedCliInputRoles = [
  'runtime-config',
  'runtime-initialization',
  'intake',
  'scope',
  'acceptance',
  'selected-source',
] as const;

export const issueCliInputRoles = ['runtime-config', 'runtime-initialization', 'intake', 'selected-source'] as const;
const runOperationRoles = new Set(['run-admission-prepared', 'run-issue-wave']);
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

const filePattern =
  /^cli\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/(?:launch\.json|receipt\.json|terminal\.json|stdout\.log|stderr\.log)$/u;

export function cliCoverageEnvironmentSha256(environment: NodeJS.ProcessEnv): string {
  return sha256(
    JSON.stringify(
      Object.entries(environment)
        .filter((entry) => typeof entry[1] === 'string')
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
  );
}

export function focusedControllerCliCoverage(manifest: CliCoverageManifest): boolean {
  return (
    manifest.schema === 'VidaBunCoverageRun/v2' &&
    manifest.test_selection.mode === 'focused-diagnostic' &&
    manifest.test_selection.contour === 'bun-development-controller' &&
    manifest.test_selection.sources?.length === 1 &&
    manifest.test_selection.sources[0] === source &&
    manifest.test_selection.tests.length === 1 &&
    manifest.test_selection.tests[0] === test &&
    manifest.sources.length === 1 &&
    manifest.sources[0]?.path === source &&
    manifest.tests.length === 1 &&
    manifest.tests[0] === test
  );
}

function samePaths(actual: readonly string[] | undefined, expected: readonly string[]): boolean {
  return (
    actual !== undefined &&
    actual.length === expected.length &&
    JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort())
  );
}

const documentationClearSources = [
  'src/documentation/clear.ts',
  'src/documentation/policy.ts',
  'src/documentation/clear-checkpoint-validator.ts',
  'bin/documentation-clear.ts',
];

const documentationClearTests = [
  'tests/documentation-clear.test.ts',
  'tests/documentation-transition-proof.test.ts',
  'tests/documentation-clear-boundary.test.ts',
];

type WorkItemScenario = {
  mode: 'inspect' | 'create' | 'reclassify' | 'reparent' | 'resolve' | 'resume';
  status: 'absent' | 'ready' | 'applied' | 'rejected' | 'found' | 'not_found' | 'already_applied' | 'blocked';
  project?: 'codex';
  duplicateProject?: true;
  escapedRequest?: true;
  pendingCleanInit?: true;
  message?: string;
};

type CliSubject = {
  role: string;
  source: string;
  argument?: string;
  exit_code: number;
  expired_clock?: true;
  workItem?: WorkItemScenario;
};

function workItemSubject(name: string, workItem: WorkItemScenario): CliSubject {
  return {
    role: 'work-item-' + name,
    source: workItemEntrypoint,
    exit_code: ['rejected', 'not_found', 'blocked'].includes(workItem.status) ? 1 : 0,
    workItem,
  };
}

const workItemSubjects = [
  workItemSubject('inspect-absent', { mode: 'inspect', status: 'absent' }),
  workItemSubject('create-disabled', { mode: 'create', status: 'rejected' }),
  workItemSubject('create-parent', { mode: 'create', status: 'applied' }),
  workItemSubject('create-child', { mode: 'create', status: 'applied' }),
  workItemSubject('reparent', { mode: 'reparent', status: 'applied' }),
  workItemSubject('reclassify', { mode: 'reclassify', status: 'applied' }),
  workItemSubject('resolve-alias', { mode: 'resolve', status: 'found' }),
  workItemSubject('resume', { mode: 'resume', status: 'already_applied' }),
  workItemSubject('reclassify-stale', { mode: 'reclassify', status: 'rejected', message: 'stale work item revision' }),
  workItemSubject('resolve-other-product', { mode: 'resolve', status: 'not_found', project: 'codex' }),
  workItemSubject('duplicate-project', {
    mode: 'inspect',
    status: 'blocked',
    duplicateProject: true,
    message: 'Duplicate work item option.',
  }),
  workItemSubject('escaped-request', { mode: 'resolve', status: 'blocked', escapedRequest: true }),
  workItemSubject('inspect-ready', { mode: 'inspect', status: 'ready' }),
  workItemSubject('pending-clean-init', {
    mode: 'create',
    status: 'blocked',
    pendingCleanInit: true,
    message: 'Clean initialization is pending',
  }),
];

const installerSubjects: CliSubject[] = [
  { role: 'installer-help', source: installerContour.source, argument: '--help', exit_code: 0 },
  { role: 'installer-usage', source: installerContour.source, argument: '--invalid', exit_code: 1 },
];

const cliProfiles = [
  {
    contour: installerContour.name,
    sources: [installerContour.source],
    tests: [installerContour.test],
    subject: installerSubjects[0]!,
  },
  {
    contour: 'bun-doc-clear',
    sources: documentationClearSources,
    tests: documentationClearTests,
    subject: { role: 'documentation-baseline', source: 'bin/documentation-clear.ts', exit_code: 0 },
  },
  {
    contour: 'bun-cli-toolchain',
    sources: toolchainSources,
    tests: toolchainTests,
    subject: { role: 'bun-version', source: 'bin/bun.ts', argument: '--version', exit_code: 0 },
  },
  {
    contour: 'bun-cli-public-entrypoints',
    sources: publicSources,
    tests: publicTests,
    subject: { role: 'agent-help', source: 'bin/vida-agent.ts', argument: '--help', exit_code: 0 },
  },
  {
    contour: 'bun-cli-run',
    sources: ['bin/run.ts'],
    tests: ['tests/run-entrypoint.test.ts', 'tests/bun-cache-routing.test.ts'],
    subject: { role: 'run-help', source: 'bin/run.ts', argument: '--help', exit_code: 0 },
  },
  { contour: 'work-item-cli', sources: workItemSources, tests: workItemTests, subject: workItemSubjects[0]! },
  {
    contour: 'work-item-source',
    sources: workItemCombinedSources,
    tests: workItemCombinedTests,
    subject: workItemSubjects[0]!,
  },
  {
    contour: declaredWorkItemContour,
    sources: workItemCombinedSources.filter((file) => file !== workItemEntrypoint),
    tests: workItemCombinedTests,
    subject: workItemSubjects[0]!,
  },
] as const;

function capturedCliEntry(manifest: CliCoverageManifest, subject: CliSubject): Digest {
  const selected = manifest.sources.find((entry) => entry.path === subject.source);

  if (selected) return selected;
  assert.ok(
    subject.workItem &&
      subject.source === workItemEntrypoint &&
      manifest.test_selection.contour === declaredWorkItemContour,
    'CLI entry is absent from selected sources.',
  );
  const module = manifest.module_inputs.find((entry) => entry.path === subject.source);
  const tool = manifest.tool_inputs.find((entry) => entry.path === subject.source);
  assert.ok(
    module && tool?.sha256 === module.sha256,
    'WorkItem CLI launcher is not bound to matching module and tool inputs.',
  );

  return module;
}

function cliSubject(manifest: CliCoverageManifest): CliSubject | undefined {
  if (focusedControllerCliCoverage(manifest))
    return { role: 'controller-inspect', source, argument: 'inspect', exit_code: 1 };

  if (manifest.schema !== 'VidaBunCoverageRun/v2' || manifest.test_selection.mode !== 'focused-diagnostic')
    return undefined;

  if (manifest.test_selection.contour === 'bun-clean-initialization') {
    const partition = mutationPartitions().find((entry) => entry.name === 'bun-clean-initialization');

    if (
      partition?.sources?.includes('bin/clean-init.ts') &&
      partition.tests?.includes('tests/clean-initialization-cli.test.ts') &&
      samePaths(
        manifest.sources.map((row) => row.path),
        partition.sources,
      ) &&
      samePaths(manifest.test_selection.sources, partition.sources) &&
      samePaths(manifest.tests, partition.tests) &&
      samePaths(manifest.test_selection.tests, partition.tests)
    )
      return { role: 'clean-init-help', source: 'bin/clean-init.ts', argument: '--help', exit_code: 0 };

    return undefined;
  }

  for (const profile of cliProfiles)
    if (
      manifest.test_selection.contour === profile.contour &&
      samePaths(
        manifest.sources.map((row) => row.path),
        profile.sources,
      ) &&
      samePaths(manifest.test_selection.sources, profile.sources) &&
      samePaths(manifest.tests, profile.tests) &&
      samePaths(manifest.test_selection.tests, profile.tests)
    ) {
      if (profile.contour === declaredWorkItemContour) capturedCliEntry(manifest, profile.subject);

      return profile.subject;
    }

  return undefined;
}

function cliSubjects(manifest: CliCoverageManifest): CliSubject[] {
  const subject = cliSubject(manifest);

  if (!subject) return [];

  if (subject.role === 'clean-init-help')
    return [subject, { role: 'clean-init-no-mode', source: subject.source, exit_code: 1 }];

  if (subject.workItem) return workItemSubjects;

  if (subject.source === installerContour.source) return installerSubjects;

  if (subject.source === 'bin/documentation-clear.ts')
    return [
      subject,
      { role: 'documentation-invalid-mode', source: subject.source, exit_code: 1 },
      { role: 'documentation-help', source: subject.source, exit_code: 0 },
    ];

  if (subject.source === 'bin/bun.ts')
    return [
      subject,
      {
        role: 'bun-expired-clock',
        source: subject.source,
        argument: 'tooling/run-bun-coverage.ts',
        exit_code: 1,
        expired_clock: true,
      },
    ];

  return subject.source === 'bin/vida-agent.ts'
    ? [
        subject,
        { role: 'scope-missing-options', source: 'bin/scope.ts', exit_code: 1 },
        { role: 'repair-missing-options', source: 'bin/repair-work-state.ts', exit_code: 1 },
      ]
    : subject.role === 'run-help'
      ? [
          subject,
          { role: 'run-admission-prepared', source: 'bin/run.ts', exit_code: 0 },
          { role: 'run-issue-wave', source: 'bin/run.ts', exit_code: 0 },
        ]
      : [subject];
}

function subjectKey(subject: CliSubject): string {
  return subject.role;
}

export function focusedCliCoverage(manifest: CliCoverageManifest): boolean {
  return cliSubject(manifest) !== undefined;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string');
}

function checkedStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('CLI spawn argv must be an array.');
  const result: string[] = [];

  for (const entry of value) {
    if (typeof entry !== 'string') throw new Error('CLI spawn argv entries must be strings.');
    result.push(entry);
  }

  return result;
}

function isDigest(value: unknown): value is Digest {
  return isRecord(value) && typeof value.path === 'string' && typeof value.sha256 === 'string';
}

function isOutputReference(value: unknown): value is Output {
  return isDigest(value) && 'bytes' in value && typeof value.bytes === 'number';
}

function isCliPreparedBinding(value: unknown): value is CliPreparedBinding {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    isStringArray(value.argv) &&
    Array.isArray(value.inputs) &&
    value.inputs.every((entry: unknown) => isRecord(entry)) &&
    (value.issue_targets === undefined || Array.isArray(value.issue_targets)) &&
    isDigest(value.launch) &&
    isDigest(value.receipt) &&
    isDigest(value.terminal) &&
    isOutputReference(value.stdout) &&
    (value.prepared_output === undefined || isRecord(value.prepared_output))
  );
}

function isCliChildLaunch(value: unknown): value is CliChildLaunch {
  return (
    isRecord(value) &&
    value.schema === 'VidaBunCoverageCliLaunch/v1' &&
    typeof value.subject_role === 'string' &&
    typeof value.id === 'string' &&
    typeof value.run_id === 'string' &&
    typeof value.parent_pid === 'number' &&
    Number.isSafeInteger(value.parent_pid) &&
    typeof value.executable === 'string' &&
    typeof value.runtime_executable_sha256 === 'string' &&
    isDigest(value.entry) &&
    isDigest(value.preload) &&
    isStringArray(value.original_argv) &&
    isStringArray(value.effective_argv) &&
    value.original_encoding === 'utf8' &&
    value.capture_encoding === 'buffer' &&
    typeof value.cwd === 'string' &&
    typeof value.environment_sha256 === 'string' &&
    typeof value.manifest_sha256 === 'string' &&
    isRecord(value.native_options) &&
    (typeof value.budget_ms === 'string' || value.budget_ms === null) &&
    (typeof value.deadline_ms === 'string' || value.deadline_ms === null) &&
    (value.prepared === undefined || isCliPreparedBinding(value.prepared)) &&
    (value.work_item_inputs === undefined ||
      (Array.isArray(value.work_item_inputs) && value.work_item_inputs.every((entry: unknown) => isDigest(entry))))
  );
}

type SpawnSyncCallable = (this: unknown, ...args: unknown[]) => SpawnSyncReturns<string | Buffer>;

function isSpawnSyncCallable(value: unknown): value is SpawnSyncCallable {
  return typeof value === 'function';
}

function isSpawnSyncResult(value: unknown): value is SpawnSyncReturns<string | Buffer> {
  return isRecord(value) && 'status' in value && 'output' in value && Array.isArray(value.output);
}

function checkedProcessEnvironment(value: unknown): NodeJS.ProcessEnv {
  if (!isRecord(value)) throw new Error('CLI spawn environment must be an object.');
  const environment: NodeJS.ProcessEnv = {};

  for (const [key, entry] of Object.entries(value)) Reflect.set(environment, key, entry);

  return environment;
}

function validPreparedArgv(context: CliCoverageContext, value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length !== 25) return false;
  const args: string[] = [];

  for (const entry of value) {
    if (typeof entry !== 'string') return false;
    args.push(entry);
  }

  if (args[0] !== path.join(context.root, 'bin/run.ts')) return false;
  const options = new Map<string, string>();

  for (let index = 1; index < args.length; index += 2) {
    const flag = args[index];
    const argument = args[index + 1];

    if (!flag?.startsWith('--') || argument === undefined || options.has(flag)) return false;
    options.set(flag, argument);
  }

  const root = options.get('--project-root');
  const intake = options.get('--intake');

  return Boolean(
    root &&
    path.isAbsolute(root) &&
    intake &&
    path.isAbsolute(intake) &&
    path.dirname(intake) === path.join(root, '.agent', 'work', options.get('--work-id') ?? '') &&
    options.get('--repository') &&
    options.get('--project') &&
    options.get('--work-path') &&
    /^mutation-run-[a-f0-9-]{36}$/u.test(options.get('--work-id') ?? '') &&
    options.get('--attempt') === '1' &&
    /^[a-f0-9]{64}$/u.test(options.get('--scope-digest') ?? '') &&
    options.get('--team') === 'default-development' &&
    options.get('--kind') === 'research' &&
    options.get('--intent') === 'information_research' &&
    options.get('--workflow') === 'information_research_light' &&
    options.size === 12,
  );
}

function validIssueArgv(context: CliCoverageContext, value: unknown, prepared: unknown): value is string[] {
  if (!Array.isArray(value) || value.length !== 29) return false;
  const argv: string[] = [];

  for (const entry of value) {
    if (typeof entry !== 'string') return false;
    argv.push(entry);
  }

  if (!isRecord(prepared) || !validPreparedArgv(context, prepared.argv)) return false;

  return (
    isDeepStrictEqual(argv.slice(0, 23), prepared.argv.slice(0, 23)) &&
    argv[23] === '--expected-revision' &&
    /^(?:0|[1-9]\d*)$/u.test(argv[24]!) &&
    Number.isSafeInteger(Number(argv[24])) &&
    argv[25] === '--expected-digest' &&
    /^[a-f0-9]{64}$/u.test(argv[26]!) &&
    argv[27] === '--issue-wave' &&
    argv[28] === 'true'
  );
}

function cliTemporaryRoot(context: CliCoverageContext): string {
  const scope = context.manifest.execution_scope;
  const captured = isRecord(scope) ? scope.cli_fixture_temporary_root : undefined;

  if (captured === undefined) return path.resolve(tmpdir());
  assert.ok(
    typeof captured === 'string' && path.isAbsolute(captured) && path.resolve(captured) === captured,
    'CLI fixture temporary root is not canonical.',
  );

  return captured;
}

function workItemFixtureRoot(context: CliCoverageContext): string {
  assert.match(context.manifest.run_id, idPattern);

  return path.join(cliTemporaryRoot(context), 'vida-work-item-cli-' + context.manifest.run_id);
}

function workItemArgv(context: CliCoverageContext, scenario: WorkItemScenario): string[] {
  const args = [
    'work-item',
    scenario.mode,
    '--project-root',
    workItemFixtureRoot(context),
    '--repository',
    'vida-agent',
    '--project',
    scenario.project ?? 'agent',
  ];

  if (scenario.duplicateProject) args.push('--project', 'codex');

  if (scenario.mode !== 'inspect') args.push('--request', scenario.escapedRequest ? '../request.json' : 'request.json');

  return args;
}

function workItemNativeOptions(cwd: string): Record<string, unknown> {
  return { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 25_000 };
}

function nativeArgv(
  context: CliCoverageContext,
  subject: CliSubject | undefined = cliSubject(context.manifest),
): string[] {
  assert.ok(subject, 'CLI coverage requires an exact supported selection.');

  if (subject.source === 'bin/documentation-clear.ts') {
    assert.match(context.manifest.run_id, idPattern);

    if (subject.role === 'documentation-help') return [path.join(context.root, subject.source), '--help'];

    return [
      path.join(context.root, subject.source),
      '--mode',
      subject.role === 'documentation-baseline' ? 'baseline' : 'invalid',
      '--project-root',
      path.join(cliTemporaryRoot(context), 'vida-clear-coverage-' + context.manifest.run_id),
      '--repository',
      'creatio-sample-repository',
      '--project',
      'refactoring',
      '--work-id',
      'doc-clear-test',
      '--source-revision',
      'revision-one',
    ];
  }

  return [
    '--no-env-file',
    '--no-install',
    '--config=' + path.join(context.root, 'bunfig.toml'),
    path.join(context.root, subject.source),
    ...(subject.workItem
      ? workItemArgv(context, subject.workItem)
      : subject.argument === undefined
        ? []
        : [subject.argument]),
  ];
}

function assertCliProcessArguments(
  context: CliCoverageContext,
  launch: CliChildLaunch,
  argv: readonly string[],
  execArgv: readonly string[],
) {
  const entry = launch.original_argv.indexOf(path.join(context.root, launch.entry.path));
  assert.ok(entry >= 0, 'CLI launch argv is missing the bound entry.');
  assert.deepEqual(argv, [launch.executable, ...launch.original_argv.slice(entry)]);
  assert.deepEqual(execArgv, launch.effective_argv.slice(0, 2 + entry));
}

function proofPath(
  id: string,
  file: 'launch.json' | 'receipt.json' | 'terminal.json' | 'stdout.log' | 'stderr.log',
): string {
  assert.match(id, idPattern, 'CLI launch ID is invalid.');

  return `cli/${id}/${file}`;
}

function proofBytes(directory: string, relative: string): Buffer {
  assert.match(relative, filePattern, 'CLI proof path is not canonical.');

  return boundedCliFile(directory, relative, maxProofBytes, 'CLI proof');
}

function boundedCliFile(directory: string, relative: string, maximum: number, label: string): Buffer {
  const opened = openRootFileSync({
    rootPath: directory,
    absolutePath: path.join(directory, relative),
    boundaryLabel: label,
    maxBytes: maximum,
    rejectHardlinks: true,
    rejectSymlinks: true,
    allowedType: 'file',
  });

  assert.ok(opened.ok, label + ' is not a bounded regular owned file.');
  let failure: { error: unknown } | undefined;

  try {
    return readFileDescriptorBoundedSync(opened.fd, maximum);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeSync(opened.fd);
        },
      ],
      failure,
    );
  }
}

function workItemInputPaths(scenario: WorkItemScenario): string[] {
  const files = ['agent-runtime.config.v1.yaml', '.agent/runtime-initialization.v1.json'];

  if (scenario.mode !== 'inspect' && !scenario.escapedRequest) files.push('request.json');

  if (scenario.pendingCleanInit) files.push('.agent/consumer-clean-initialization.pending.v1.json');

  return files;
}

function captureWorkItemInputs(cwd: string, scenario: WorkItemScenario): Digest[] {
  assert.equal(realpathSync(cwd), cwd, 'WorkItem CLI fixture root is not canonical.');

  return workItemInputPaths(scenario).map((file) => ({
    path: file,
    sha256: sha256(boundedCliFile(cwd, file, file === 'request.json' ? 32_768 : maxProofBytes, 'WorkItem CLI input')),
  }));
}

function assertWorkItemInputs(value: unknown, scenario: WorkItemScenario): void {
  assert.ok(Array.isArray(value), 'WorkItem CLI input evidence is missing.');
  const inputs = value.map(parseCliProofRecord);
  assert.deepEqual(
    inputs.map((row) => row.path),
    workItemInputPaths(scenario),
  );

  for (const input of inputs) {
    assert.equal(typeof input.sha256, 'string');
    assert.match(String(input.sha256), /^[a-f0-9]{64}$/u);
  }
}

function writeProof(context: CliCoverageContext, relative: string, bytes: Buffer): Reference {
  assert.ok(bytes.length <= maxProofBytes, 'CLI proof exceeds its byte limit.');
  assert.match(relative, filePattern);
  writeFileSync(path.join(context.directory, relative), bytes, { flag: 'wx', mode: 0o600 });

  return { path: relative, sha256: sha256(bytes) };
}

function jsonBytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value) + '\n');
}

function checkedLaunch(context: CliCoverageContext, value: unknown, subjects = cliSubjects(context.manifest)) {
  assert.ok(subjects.length, 'CLI counters require an exact supported focused selection.');
  const row = parseCliProofRecord(value);
  assert.equal(row.schema, 'VidaBunCoverageCliLaunch/v1');
  assert.equal(typeof row.subject_role, 'string');
  assert.equal(typeof row.id, 'string');
  parseCliChildLaunch(row);
  assert.match(String(row.id), idPattern);
  assert.ok(Number.isSafeInteger(row.parent_pid) && Number(row.parent_pid) > 0);
  assert.equal(row.run_id, context.manifest.run_id);
  assert.equal(row.executable, process.execPath);
  assert.equal(row.runtime_executable_sha256, context.manifest.runtime_executable_sha256);
  assert.equal(row.manifest_sha256, context.manifest_sha256);
  const subject = subjects.find((candidate) => candidate.role === row.subject_role);
  assert.ok(subject && subject.source === parseCliProofRecord(row.entry).path, 'Foreign focused CLI subject.');
  assert.deepEqual(row.entry, capturedCliEntry(context.manifest, subject));
  const expectedPreload = context.manifest.tool_inputs.find((item) => item.path === preload);
  assert.ok(expectedPreload, 'CLI preload is absent from captured tools.');
  assert.deepEqual(row.preload, expectedPreload);
  const originalArgv = row.original_argv;
  assert.ok(Array.isArray(originalArgv), 'Foreign focused CLI subject.');
  const args: readonly unknown[] = originalArgv;
  const argvValue: unknown = args;

  const validArgv =
    subject.role === 'run-issue-wave'
      ? validIssueArgv(context, argvValue, row.prepared)
      : subject.role === 'run-admission-prepared'
        ? validPreparedArgv(context, argvValue)
        : isDeepStrictEqual(args, nativeArgv(context, subject));

  assert.ok(validArgv, 'Foreign focused CLI subject.');

  const checkedPrepared =
    subject.role === 'run-issue-wave'
      ? checkedPreparedBinding(context, row.prepared, String(row.id), subjects)
      : undefined;

  assert.deepEqual(row.effective_argv, ['--preload', path.join(context.snapshot, preload), ...args]);
  assert.equal(row.original_encoding, 'utf8');
  assert.equal(row.capture_encoding, 'buffer');
  assert.equal(row.cwd, subject.workItem ? workItemFixtureRoot(context) : context.root);
  assert.equal(typeof row.environment_sha256, 'string');
  assert.match(String(row.environment_sha256), /^[a-f0-9]{64}$/u);
  assert.ok(isRecord(row.native_options));

  if (subject.workItem) {
    assert.deepEqual(row.native_options, workItemNativeOptions(String(row.cwd)));
    assertWorkItemInputs(row.work_item_inputs, subject.workItem);
  } else assert.equal(row.work_item_inputs, undefined);

  if (subject.source === 'bin/clean-init.ts')
    assert.ok(
      isDeepStrictEqual(row.native_options, { encoding: 'utf8', windowsHide: true, timeout: 4000 }),
      'Clean-init CLI native options differ.',
    );

  if (subject.source === 'bin/documentation-clear.ts')
    assert.ok(
      isDeepStrictEqual(row.native_options, { cwd: context.root, encoding: 'utf8', timeout: 30_000 }),
      'CLEAR CLI native options differ.',
    );

  if (runOperationRoles.has(subject.role)) {
    assert.ok(typeof row.native_options.detached === 'boolean');
    assert.deepEqual(row.native_options, {
      cwd: context.root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: row.native_options.timeout,
      killSignal: 'SIGKILL',
      detached: row.native_options.detached,
    });
    assert.ok(
      Number.isSafeInteger(row.native_options.timeout) &&
        Number(row.native_options.timeout) > 0 &&
        Number(row.native_options.timeout) <= preparedChildTimeoutMs,
      'Prepared CLI timeout exceeds its bounded native contract.',
    );
    assert.equal(row.budget_ms, String(row.native_options.timeout));
    assert.match(String(row.deadline_ms), /^[1-9]\d*$/u);
    assert.ok(Number.isSafeInteger(Number(row.deadline_ms)));
  } else {
    assert.equal(row.budget_ms, null);
    assert.equal(row.deadline_ms, null);
  }

  const launchCandidate: unknown = row;

  if (!isCliChildLaunch(launchCandidate)) throw new Error('Checked CLI launch does not satisfy its typed contract.');
  const checkedRow = launchCandidate;
  const launch = checkedPrepared ? { ...checkedRow, prepared: checkedPrepared } : checkedRow;

  return { launch, subject };
}

export function preparedCliOutputHasRepositorySourceWriter(value: unknown): boolean {
  const preparedOutput = parseCliProofRecord(value);
  const nextActions = preparedOutput.next_actions;
  assert.ok(Array.isArray(nextActions), 'Prepared CLI ready actions are invalid.');
  let hasRepositorySourceWriter = false;

  for (const value of nextActions) {
    const nextAction = parseCliProofRecord(value);
    const action = parseCliProofRecord(nextAction.action);
    assert.ok(
      action.mutation_scope === 'none' || action.mutation_scope === 'repository_source',
      'Prepared CLI action mutation scope is invalid.',
    );
    hasRepositorySourceWriter ||= action.mutation_scope === 'repository_source';
  }

  return hasRepositorySourceWriter;
}

export function assertRunOperationModulesLoaded(
  role: string,
  preparedOutput: unknown,
  loaded: ReadonlySet<string>,
): void {
  const operationModules = ['bin/workspace-database-cli.ts'];

  if (
    role === 'run-admission-prepared' ||
    (role === 'run-issue-wave' && preparedCliOutputHasRepositorySourceWriter(preparedOutput))
  )
    operationModules.push('src/orchestration/local-work-admission.ts');

  for (const file of operationModules)
    assert.ok(loaded.has(file), `Prepared run operation module was not loaded (${role}): ${file}`);
}

function checkedPreparedBinding(
  context: CliCoverageContext,
  value: unknown,
  issueId: string,
  subjects: CliSubject[],
): CliPreparedBinding {
  const binding = parseCliProofRecord(value);

  assert.equal(typeof binding.id, 'string');
  const id = String(binding.id);
  assert.match(id, idPattern);
  assert.notEqual(id, issueId, 'An issue cannot use itself as preparation.');
  assert.ok(validPreparedArgv(context, binding.argv));

  const rawLaunch = parseCliProofRecord(
    JSON.parse(referencedBytes(context, binding.launch, proofPath(id, 'launch.json')).toString('utf8')),
  );

  assert.equal(rawLaunch.subject_role, 'run-admission-prepared');
  const { launch } = checkedLaunch(context, rawLaunch, subjects);
  assert.equal(launch.id, id);
  assert.deepEqual(binding.argv, launch.original_argv);

  const terminal = parseCliProofRecord(
    JSON.parse(referencedBytes(context, binding.terminal, proofPath(id, 'terminal.json')).toString('utf8')),
  );

  assert.equal(terminal.id, id);
  assert.equal(terminal.subject_role, 'run-admission-prepared');
  assert.equal(terminal.parent_pid, launch.parent_pid);
  assert.equal(terminal.exit_code, 0);
  assert.equal(terminal.signal, null);
  assert.equal(terminal.error, null);
  assert.equal(terminal.error_observed, false);
  assert.equal(terminal.complete, true);
  assert.equal(terminal.capture_available, true);
  assert.equal(terminal.process_group_state, 'gone');
  assert.deepEqual(binding.stdout, terminal.stdout, 'Prepared CLI output reference differs from its terminal receipt.');
  const stdoutBytes = referencedBytes(context, binding.stdout, proofPath(id, 'stdout.log'));
  assert.equal(parseCliProofRecord(binding.stdout).bytes, stdoutBytes.length);
  const preparedOutput = parseCliProofRecord(JSON.parse(stdoutBytes.toString('utf8')));
  assert.equal(preparedOutput.schema, 'VidaAgentRunResult/v1');
  assert.equal(preparedOutput.status, 'prepared');
  assert.ok(Array.isArray(preparedOutput.next_actions) && preparedOutput.next_actions.length > 0);
  preparedCliOutputHasRepositorySourceWriter(preparedOutput);
  const readyActionIds: string[] = [];

  for (const value of preparedOutput.next_actions) {
    const action = parseCliProofRecord(value);
    const request = parseCliProofRecord(action.request);

    assert.equal(typeof request.action_id, 'string');
    readyActionIds.push(String(request.action_id));
  }

  assert.equal(new Set(readyActionIds).size, readyActionIds.length, 'Prepared CLI ready-wave action IDs repeat.');
  assert.deepEqual(terminal.parent_inputs_before, terminal.parent_inputs_after);
  assert.deepEqual(binding.inputs, terminal.parent_inputs_after);
  assert.ok(Array.isArray(binding.inputs) && binding.inputs.length === preparedCliInputRoles.length);
  const inputs = binding.inputs.map(parseCliProofRecord);
  assert.deepEqual(
    inputs.map((row) => String(row.role)).sort((left, right) => left.localeCompare(right)),
    [...preparedCliInputRoles].sort((left, right) => left.localeCompare(right)),
  );
  assert.equal(new Set(inputs.map((row) => row.path)).size, inputs.length);

  const receipt = parseCliProofRecord(
    JSON.parse(referencedBytes(context, binding.receipt, proofPath(id, 'receipt.json')).toString('utf8')),
  );

  assert.equal(receipt.id, id);
  assert.equal(receipt.subject_role, 'run-admission-prepared');
  assert.equal(receipt.run_id, context.manifest.run_id);
  assert.equal(receipt.manifest_sha256, context.manifest_sha256);
  assert.equal(receipt.parent_pid, launch.parent_pid);
  assert.equal(receipt.exit_code, 0);
  assert.equal(parseCliProofRecord(receipt.consumed_inputs).complete, true);
  const bindingArgv: unknown = binding.argv;

  if (!validPreparedArgv(context, bindingArgv)) throw new Error('Prepared CLI binding argv is invalid.');
  const issueTargets = preparedIssueTargets(bindingArgv, inputs);
  assert.ok(Array.isArray(binding.issue_targets));
  assert.deepEqual(binding.issue_targets, issueTargets, 'Prepared issue targets differ from the checked work binding.');

  const bindingCandidate: unknown = binding;

  if (!isCliPreparedBinding(bindingCandidate))
    throw new Error('Prepared CLI binding does not satisfy its typed contract.');

  parseCliPreparedBinding(binding);

  for (const value of preparedOutput.next_actions) parseCliPreparedActionRequest(parseCliProofRecord(value).request);

  return {
    ...bindingCandidate,
    issue_targets: issueTargets,
    prepared_output: preparedOutput,
  };
}

export function readCliCoverageLaunch(context: CliCoverageContext): CliChildLaunch | undefined {
  const file = process.env[launchEnvironment];

  if (file === undefined) return undefined;
  const relative = path.relative(context.directory, file).replaceAll(path.sep, '/');
  const raw = parseCliProofRecord(JSON.parse(proofBytes(context.directory, relative).toString('utf8')));

  if (
    runOperationRoles.has(String(raw.subject_role)) &&
    (process.platform === 'win32' || !isRecord(raw.native_options) || raw.native_options.detached !== true)
  )
    return undefined;
  const { launch, subject } = checkedLaunch(context, raw);
  assert.equal(relative, proofPath(launch.id, 'launch.json'));
  assert.equal(launch.parent_pid, process.ppid);
  assertCliProcessArguments(context, launch, process.argv, process.execArgv);
  assert.equal(process.cwd(), launch.cwd);
  assert.equal((process.env.BUN_OPTIONS ?? '').trim(), '');
  assert.equal(cliCoverageEnvironmentSha256(process.env), launch.environment_sha256);

  if (subject.workItem)
    assert.deepEqual(
      captureWorkItemInputs(launch.cwd, subject.workItem),
      launch.work_item_inputs,
      'WorkItem CLI fixture inputs changed before child startup.',
    );

  if (runOperationRoles.has(subject.role)) {
    assert.equal(process.env.VIDA_PINNED_COMMAND_BUDGET_MS, launch.budget_ms);
    assert.equal(process.env.VIDA_PINNED_COMMAND_DEADLINE_MS, launch.deadline_ms);
    assert.ok(Number(launch.deadline_ms) > Date.now());
  }

  if (subject.expired_clock) {
    assert.equal(process.env.VIDA_PINNED_COMMAND_BUDGET_MS, '4000');
    assert.equal(process.env.VIDA_PINNED_COMMAND_DEADLINE_MS, '1');
  }

  return launch;
}

function cliCoverageSources(context: CliCoverageContext, launch: CliChildLaunch): string[] {
  return launch.work_item_inputs ? context.manifest.sources.map((source) => source.path) : [launch.entry.path];
}

export function cliCoverageFiles(context: CliCoverageContext, launch: CliChildLaunch): string[] {
  return cliCoverageSources(context, launch).map((file) => path.join(context.root, file));
}

export function writeCliCoverageReceipt(
  context: CliCoverageContext,
  launch: CliChildLaunch,
  captured: {
    loaded_inputs: Digest[];
    external_module_inputs: unknown[];
    coverage: Record<string, unknown>;
    consumed_inputs?: unknown;
    consumed_sql?: unknown;
    consumption_limits?: unknown;
  },
  exitCode: number,
): void {
  assert.deepEqual(
    Object.keys(captured.coverage),
    cliCoverageFiles(context, launch),
    'CLI Source was not instrumented.',
  );

  const receipt = {
    schema: 'VidaBunCoverageCliChild/v1',
    subject_role: launch.subject_role,
    id: launch.id,
    run_id: context.manifest.run_id,
    pid: process.pid,
    parent_pid: process.ppid,
    exit_code: exitCode,
    argv: process.argv,
    exec_argv: process.execArgv,
    runtime_executable_sha256: context.manifest.runtime_executable_sha256,
    source_fingerprint: context.manifest.source_fingerprint,
    test_fingerprint: context.manifest.test_fingerprint,
    tool_fingerprint: context.manifest.tool_fingerprint,
    module_inputs: context.manifest.module_inputs,
    manifest_sha256: context.manifest_sha256,
    environment_sha256: launch.environment_sha256,
  };

  if (launch.work_item_inputs) Object.assign(receipt, { work_item_inputs: launch.work_item_inputs });

  if (runOperationRoles.has(launch.subject_role))
    Object.assign(receipt, {
      pinned_budget_ms: process.env.VIDA_PINNED_COMMAND_BUDGET_MS,
      pinned_deadline_ms: process.env.VIDA_PINNED_COMMAND_DEADLINE_MS,
    });

  Object.assign(receipt, captured);
  writeProof(context, proofPath(launch.id, 'receipt.json'), jsonBytes(receipt));
}

function preparedInputSnapshot(
  argv: readonly string[],
  root: string,
  targets?: readonly CliPreparedIssueTarget[],
): Record<string, unknown>[] {
  assert.equal(realpathSync(root), root);
  const captured = new Map<string, { bytes: Buffer; row: Record<string, unknown> }>();

  const identity = (stat: import('node:fs').BigIntStats) => ({
    dev: String(stat.dev),
    ino: String(stat.ino),
    size: String(stat.size),
    mode: String(stat.mode),
    nlink: String(stat.nlink),
    mtime: String(stat.mtimeNs),
    ctime: String(stat.ctimeNs),
  });

  let totalBytes = 0;

  const capture = (role: string, file: string) => {
    const relative = path.relative(root, file);
    assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
    assert.ok(!captured.has(role));
    assert.ok(![...captured.values()].some(({ row }) => row.path === file));

    const opened = openRootFileSync({
      rootPath: root,
      absolutePath: file,
      boundaryLabel: 'Prepared CLI input',
      maxBytes: maxProofBytes,
      rejectHardlinks: true,
      rejectSymlinks: true,
      allowedType: 'file',
    });

    assert.ok(opened.ok, 'Prepared input is not a bounded regular owned file.');
    let failure: { error: unknown } | undefined;

    try {
      const before = identity(fstatSync(opened.fd, { bigint: true }));
      const bytes = readFileDescriptorBoundedSync(opened.fd, maxProofBytes);
      assert.deepEqual(identity(fstatSync(opened.fd, { bigint: true })), before);
      assert.deepEqual(identity(lstatSync(file, { bigint: true })), before);
      assert.equal(realpathSync(file), file);
      assert.ok(bytes.length > 0 && String(bytes.length) === before.size);
      totalBytes += bytes.length;
      assert.ok(totalBytes <= maxProofBytes, 'Prepared input byte bound exceeded.');
      const row = { role, path: file, realpath: file, identity: before, bytes: bytes.length, sha256: sha256(bytes) };
      captured.set(role, { bytes, row });

      return bytes;
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            closeSync(opened.fd);
          },
        ],
        failure,
      );
    }
  };

  const resolved = (value: unknown) => {
    assert.equal(typeof value, 'string');
    const relative = String(value);

    assert.ok(!path.isAbsolute(relative));

    return path.resolve(root, relative);
  };

  if (targets) {
    assert.equal(targets.length, issueCliInputRoles.length);
    assert.deepEqual(
      targets.map((row) => String(row.role)).sort((left, right) => left.localeCompare(right)),
      [...issueCliInputRoles].sort((left, right) => left.localeCompare(right)),
    );

    for (const target of targets) {
      assert.equal(typeof target.path, 'string');
      capture(String(target.role), String(target.path));
    }

    return [...captured.values()].map(({ row }) => row);
  }

  const intakePath = valueAfterArg(argv, '--intake');
  assert.ok(intakePath && path.isAbsolute(intakePath));
  const intake = parseCliProofRecord(JSON.parse(capture('intake', intakePath).toString('utf8')));
  const scope = parseCliProofRecord(JSON.parse(capture('scope', resolved(intake.scope_path)).toString('utf8')));

  assert.ok(Array.isArray(scope.implementation_paths) && scope.implementation_paths.length === 1);
  capture('acceptance', resolved(intake.acceptance_path));
  capture('selected-source', resolved(scope.implementation_paths[0]));
  capture('runtime-config', path.join(root, 'agent-runtime.config.v1.yaml'));
  capture('runtime-initialization', path.join(root, '.agent', 'runtime-initialization.v1.json'));
  parseCliIntakeRecord(intake);
  parseCliScopeRecord(scope);

  return [...captured.values()].map(({ row }) => row);
}

function valueAfterArg(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);

  return index < 0 ? undefined : argv[index + 1];
}

function preparedIssueTargets(
  argv: readonly string[],
  inputs: readonly Record<string, unknown>[],
): CliPreparedIssueTarget[] {
  const root = valueAfterArg(argv, '--project-root');
  const workId = valueAfterArg(argv, '--work-id');
  assert.ok(root && path.isAbsolute(root) && path.resolve(root) === root);
  assert.ok(workId && /^mutation-run-[a-f0-9-]{36}$/u.test(workId));
  const intake = inputs.find((row) => row.role === 'intake');

  if (!intake) assert.fail('Prepared intake input is missing.');
  const intakePathValue: unknown = intake.path;
  const intakeRealpathValue: unknown = intake.realpath;
  const intakeIdentityValue: unknown = intake.identity;
  const intakeBytesValue: unknown = intake.bytes;
  const intakeSha256Value: unknown = intake.sha256;
  assert.ok(typeof intakePathValue === 'string');
  assert.ok(typeof intakeRealpathValue === 'string');
  assert.ok(isRecord(intakeIdentityValue));
  assert.ok(Number.isSafeInteger(intakeBytesValue) && Number(intakeBytesValue) > 0);
  assert.ok(typeof intakeSha256Value === 'string' && /^[a-f0-9]{64}$/u.test(intakeSha256Value));
  const canonicalIntakePath = path.join(root, '.agent', 'work', workId, 'local-session-intake.v1.json');

  return issueCliInputRoles.map((role) => {
    if (role === 'intake')
      return {
        role,
        path: canonicalIntakePath,
        origin: {
          path: intakePathValue,
          realpath: intakeRealpathValue,
          identity: intakeIdentityValue,
          bytes: Number(intakeBytesValue),
          sha256: intakeSha256Value,
        },
      };
    const input = inputs.find((row) => row.role === role);
    assert.ok(input && typeof input.path === 'string');

    return { role, path: input.path };
  });
}

function nextWorkItemSubject(context: CliCoverageContext, args: unknown, index: number): CliSubject | undefined {
  if (!Array.isArray(args)) return undefined;
  const entry = args.indexOf(path.join(context.root, 'bin/vida-agent.ts'));

  if (entry < 0 || args[entry + 1] !== 'work-item') return undefined;

  if (args.length === entry + 3 && args[entry + 2] === '--help') return undefined;
  const subject = workItemSubjects[index];
  assert.ok(subject && isDeepStrictEqual(args, nativeArgv(context, subject)), 'Unexpected WorkItem CLI scenario.');

  return subject;
}

export function createCliCoverageObserver(
  context: CliCoverageContext,
  actual: {
    spawnSync:
      | typeof import('node:child_process').spawnSync
      | ((...call: unknown[]) => SpawnSyncReturns<string | Buffer>);
  },
  fixtureObserver?: Pick<ReturnType<typeof createFixtureChildObserver>, 'apis'>,
) {
  const subjects = cliSubjects(context.manifest);
  assert.ok(subjects.length > 0);
  assert.equal(
    cliTemporaryRoot(context),
    path.resolve(tmpdir()),
    'CLI fixture temporary root differs from launch environment.',
  );
  const original = actual.spawnSync;
  const otherSpawn = fixtureObserver?.apis.spawnSync ?? original;
  const observations: CliChildObservation[] = [];
  const launches = new Set<string>();
  let preparedArmed: 'run-admission-prepared' | 'run-issue-wave' | false = false;
  let preparedActive = false;
  let preparedProcessGroupState: 'gone' | 'present' | 'unknown' | undefined;
  let preparedNativeResult: SpawnSyncReturns<string | Buffer> | undefined;
  let preparedBinding: CliPreparedBinding | undefined;

  function spawnSync(...call: unknown[]): SpawnSyncReturns<string | Buffer> {
    const [command, args, settings] = call;
    const prepared = preparedArmed;
    const callArgv: unknown = args;

    if (prepared) {
      assert.ok(!preparedActive, 'Nested prepared CLI launch.');
      preparedArmed = false;
      preparedActive = true;
    }

    let preparedInputFailure: Error | undefined;

    try {
      const subject = subjects[0]?.workItem
        ? command === process.execPath
          ? nextWorkItemSubject(context, args, observations.length)
          : undefined
        : subjects.find(
            (candidate) =>
              command === process.execPath &&
              Array.isArray(args) &&
              (runOperationRoles.has(candidate.role)
                ? prepared === candidate.role &&
                  (candidate.role === 'run-admission-prepared'
                    ? validPreparedArgv(context, callArgv)
                    : validIssueArgv(context, callArgv, preparedBinding))
                : candidate.source === source
                  ? args.includes(path.join(context.root, source))
                  : JSON.stringify(args) === JSON.stringify(nativeArgv(context, candidate))),
          );

      if (!subject) {
        if (prepared) {
          preparedActive = false;
          throw new Error('Armed prepared CLI launch has a foreign command or argv.');
        }

        if (!isSpawnSyncCallable(otherSpawn)) throw new Error('Foreign CLI spawn is not callable.');
        const applied: unknown = otherSpawn.call(actual, ...call);

        if (!isSpawnSyncResult(applied)) throw new Error('Foreign CLI spawn did not return a spawn result.');

        return applied;
      }

      const key = subjectKey(subject);
      assert.ok(!launches.has(key), 'Duplicate focused CLI launch.');
      launches.add(key);

      if (!runOperationRoles.has(subject.role)) assert.deepEqual(args, nativeArgv(context, subject));
      const options = parseCliProofRecord(settings);
      const { env: requestedEnvironment, ...nativeOptions } = options;
      assert.deepEqual(
        nativeOptions,
        runOperationRoles.has(subject.role)
          ? {
              cwd: path.resolve(context.root),
              encoding: 'utf8',
              windowsHide: true,
              timeout: options.timeout,
              killSignal: 'SIGKILL',
              detached: process.platform !== 'win32',
            }
          : subject.workItem
            ? workItemNativeOptions(workItemFixtureRoot(context))
            : subject.source === 'bin/documentation-clear.ts'
              ? { cwd: context.root, encoding: 'utf8', timeout: 30_000 }
              : { encoding: 'utf8', windowsHide: true, timeout: 4000 },
        'CLI observation requires the unchanged bounded native invocation.',
      );

      if (runOperationRoles.has(subject.role)) {
        assert.ok(
          Number.isSafeInteger(options.timeout) &&
            Number(options.timeout) > 0 &&
            Number(options.timeout) <= preparedChildTimeoutMs,
        );
      }

      const expectedEnvironment = subject.expired_clock
        ? { ...process.env, VIDA_PINNED_COMMAND_BUDGET_MS: '4000', VIDA_PINNED_COMMAND_DEADLINE_MS: '1' }
        : undefined;

      if (runOperationRoles.has(subject.role)) {
        assert.ok(isRecord(requestedEnvironment));
        assert.equal(requestedEnvironment.VIDA_PINNED_COMMAND_BUDGET_MS, String(options.timeout));
        assert.match(String(requestedEnvironment.VIDA_PINNED_COMMAND_DEADLINE_MS), /^[1-9]\d*$/u);
        assert.ok(Number(requestedEnvironment.VIDA_PINNED_COMMAND_DEADLINE_MS) > Date.now());
      } else {
        assert.ok(
          isDeepStrictEqual(requestedEnvironment, expectedEnvironment),
          'CLI observation requires the exact scenario environment.',
        );
      }

      let preparedBefore: Record<string, unknown>[] | undefined;
      let preparedAfter: Record<string, unknown>[] | undefined;

      const issueTargets =
        subject.role === 'run-issue-wave'
          ? preparedBinding && preparedIssueTargets(preparedBinding.argv, preparedBinding.inputs)
          : undefined;

      if (runOperationRoles.has(subject.role)) {
        try {
          const stringArgs = checkedStringArray(args);
          preparedBefore = preparedInputSnapshot(
            stringArgs,
            String(valueAfterArg(stringArgs, '--project-root')),
            issueTargets,
          );

          if (subject.role === 'run-issue-wave') {
            assert.ok(preparedBinding && issueTargets);
            assert.deepEqual(
              preparedBefore.map(({ role, path }) => ({ role, path })),
              issueTargets.map(({ role, path }) => ({ role, path })),
              'Issue target snapshot differs from its prepared work binding.',
            );
          }
        } catch (error) {
          throw new Error('Prepared CLI input snapshot failed before dispatch.', { cause: error });
        }
      }

      const cwd = typeof options.cwd === 'string' ? options.cwd : process.cwd();
      const workItemInputs = subject.workItem && captureWorkItemInputs(cwd, subject.workItem);
      const id = randomUUID();
      mkdirSync(path.join(context.directory, 'cli', id), { recursive: true, mode: 0o700 });

      const effectiveEnvironment: NodeJS.ProcessEnv = runOperationRoles.has(subject.role)
        ? checkedProcessEnvironment(requestedEnvironment)
        : (expectedEnvironment ?? process.env);

      const env: NodeJS.ProcessEnv = {
        ...effectiveEnvironment,
        [launchEnvironment]: path.join(context.directory, proofPath(id, 'launch.json')),
      };

      assert.equal((env.BUN_OPTIONS ?? '').trim(), '');
      const tool = context.manifest.tool_inputs.find((item) => item.path === preload);
      assert.ok(tool);
      const originalArgv = checkedStringArray(args);

      const launchValue = {
        schema: 'VidaBunCoverageCliLaunch/v1' as const,
        id,
        run_id: context.manifest.run_id,
        parent_pid: process.pid,
        executable: process.execPath,
        runtime_executable_sha256: context.manifest.runtime_executable_sha256,
        entry: capturedCliEntry(context.manifest, subject),
        preload: tool,
        original_argv: originalArgv,
        effective_argv: ['--preload', path.join(context.snapshot, preload), ...originalArgv],
        original_encoding: 'utf8' as const,
        capture_encoding: 'buffer' as const,
        cwd,
        subject_role: subject.role,
        environment_sha256: cliCoverageEnvironmentSha256(env),
        manifest_sha256: context.manifest_sha256,
        native_options: nativeOptions,
        budget_ms: runOperationRoles.has(subject.role) ? String(env.VIDA_PINNED_COMMAND_BUDGET_MS) : null,
        deadline_ms: runOperationRoles.has(subject.role) ? String(env.VIDA_PINNED_COMMAND_DEADLINE_MS) : null,
      };

      if (subject.role === 'run-issue-wave' && preparedBinding && issueTargets)
        Object.assign(launchValue, { prepared: { ...preparedBinding, issue_targets: issueTargets } });

      if (workItemInputs) Object.assign(launchValue, { work_item_inputs: workItemInputs });

      const launch: CliChildLaunch = launchValue;

      if (subject.role !== 'run-admission-prepared') checkedLaunch(context, launch, subjects);
      const launchReference = writeProof(context, proofPath(id, 'launch.json'), jsonBytes(launch));
      let result: SpawnSyncReturns<string | Buffer>;

      try {
        if (!isSpawnSyncCallable(original)) throw new Error('CLI spawn is not callable.');

        const applied: unknown = original.call(actual, command, launch.effective_argv, {
          ...options,
          encoding: launch.capture_encoding,
          env,
        });

        if (!isSpawnSyncResult(applied)) throw new Error('CLI spawn did not return a spawn result.');
        result = applied;

        if (runOperationRoles.has(subject.role)) preparedNativeResult = result;
      } catch (error) {
        try {
          writeProof(
            context,
            proofPath(id, 'terminal.json'),
            jsonBytes({
              schema: 'VidaBunCoverageCliTerminal/v1',
              id,
              parent_pid: process.pid,
              pid: null,
              exit_code: null,
              signal: null,
              error_observed: true,
              complete: false,
              error: String(error),
              capture_available: false,
            }),
          );
        } catch (evidenceError) {
          throw new AggregateError([error, evidenceError], 'Native CLI launch and terminal evidence failed.', {
            cause: evidenceError,
          });
        }

        throw error;
      }

      if (runOperationRoles.has(subject.role)) {
        try {
          const stringArgs = checkedStringArray(args);
          preparedAfter = preparedInputSnapshot(
            stringArgs,
            String(valueAfterArg(stringArgs, '--project-root')),
            issueTargets,
          );
          assert.deepEqual(preparedAfter, preparedBefore, 'Prepared fixture inputs changed during the native call.');
        } catch (error) {
          preparedInputFailure = new Error('Prepared CLI input snapshot failed after native call.', { cause: error });
        }
      }

      const processGroupState =
        runOperationRoles.has(subject.role) &&
        nativeOptions.detached === true &&
        Number.isSafeInteger(result.pid) &&
        Number(result.pid) > 1
          ? observeOwnedProcessGroup(Number(result.pid))
          : runOperationRoles.has(subject.role)
            ? 'unknown'
            : undefined;

      if (runOperationRoles.has(subject.role)) preparedProcessGroupState = processGroupState;
      const captureAvailable = Buffer.isBuffer(result.stdout) && Buffer.isBuffer(result.stderr);
      const stdout = Buffer.from(result.stdout ?? '');
      const stderr = Buffer.from(result.stderr ?? '');

      const output = (file: 'stdout.log' | 'stderr.log', bytes: Buffer): Output => ({
        ...writeProof(context, proofPath(id, file), bytes),
        bytes: bytes.length,
      });

      const stdoutReference = output('stdout.log', stdout);
      const stderrReference = output('stderr.log', stderr);

      const terminalValue = {
        schema: 'VidaBunCoverageCliTerminal/v1',
        id,
        subject_role: subject.role,
        parent_pid: process.pid,
        pid: result.pid,
        exit_code: result.status,
        signal: result.signal,
        error_observed: result.error !== undefined,
        process_group_state: processGroupState,
      };

      if (preparedBefore) Object.assign(terminalValue, { parent_inputs_before: preparedBefore });

      if (preparedAfter) Object.assign(terminalValue, { parent_inputs_after: preparedAfter });

      if (preparedInputFailure) Object.assign(terminalValue, { prepared_input_error: preparedInputFailure.message });

      const terminal = Object.assign(terminalValue, {
        complete:
          captureAvailable &&
          result.error === undefined &&
          result.signal === null &&
          result.status === subject.exit_code,
        capture_available: captureAvailable,
        error: result.error?.message ?? null,
        stdout: stdoutReference,
        stderr: stderrReference,
      });

      const terminalReference = writeProof(context, proofPath(id, 'terminal.json'), jsonBytes(terminal));

      if (preparedInputFailure) throw preparedInputFailure;
      const receiptPath = proofPath(id, 'receipt.json');

      const childObservation: CliChildObservation = {
        id,
        subject_role: subject.role,
        parent_pid: process.pid,
        pid: result.pid,
        exit_code: result.status,
        signal: result.signal,
        error_observed: result.error !== undefined,
        complete: terminal.complete,
        launch: launchReference,
        receipt: { path: receiptPath, sha256: sha256(proofBytes(context.directory, receiptPath)) },
        terminal: terminalReference,
        stdout: stdoutReference,
        stderr: stderrReference,
      };

      if (processGroupState !== undefined) Object.assign(childObservation, { process_group_state: processGroupState });

      observations.push(childObservation);

      if (subject.role === 'run-admission-prepared') {
        assert.ok(terminal.complete && processGroupState === 'gone' && preparedBefore);
        preparedBinding = {
          id,
          argv: [...originalArgv],
          inputs: preparedBefore,
          launch: launchReference,
          terminal: terminalReference,
          receipt: observations.at(-1)!.receipt,
          stdout: observations.at(-1)!.stdout,
        };
      }

      return {
        ...result,
        stdout: Buffer.isBuffer(result.stdout) ? result.stdout.toString('utf8') : result.stdout,
        stderr: Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : result.stderr,
        output: result.output.map((value) => (Buffer.isBuffer(value) ? value.toString('utf8') : value)),
      };
    } catch (error) {
      if (preparedInputFailure && error !== preparedInputFailure)
        throw new AggregateError([preparedInputFailure, error], 'Prepared CLI diagnostics and evidence failed.', {
          cause: error,
        });
      throw error;
    } finally {
      if (prepared) preparedActive = false;
    }
  }

  const armPrepared = () => {
    assert.ok(subjects.some((subject) => subject.role === 'run-admission-prepared'));
    assert.ok(!preparedArmed && !preparedActive, 'Prepared CLI observation is already armed or active.');
    preparedNativeResult = undefined;
    preparedProcessGroupState = undefined;
    assert.ok(!launches.has('run-admission-prepared'), 'Duplicate focused CLI launch.');
    preparedArmed = 'run-admission-prepared';
  };

  const armIssue = () => {
    assert.ok(subjects.some((subject) => subject.role === 'run-issue-wave'));
    assert.ok(preparedBinding, 'Issue CLI coverage requires the observed preparation.');
    assert.ok(!preparedArmed && !preparedActive, 'Run CLI observation is already armed or active.');
    assert.ok(!launches.has('run-issue-wave'), 'Duplicate focused CLI issue launch.');
    preparedNativeResult = undefined;
    preparedProcessGroupState = undefined;
    preparedArmed = 'run-issue-wave';
  };

  Object.assign(
    spawnSync,
    subjects.some((subject) => subject.role === 'run-admission-prepared')
      ? {
          armPrepared,
          armIssue,
          preparedProcessGroupState: () => preparedProcessGroupState,
          preparedNativeResult: () => preparedNativeResult,
        }
      : {},
  );

  return {
    spawnSync,
    armPrepared,
    armIssue,
    preparedProcessGroupState: () => preparedProcessGroupState,
    preparedNativeResult: () => preparedNativeResult,
    finish: () => {
      assert.equal(preparedArmed, false, 'Prepared CLI observation remained armed.');
      assert.equal(preparedActive, false, 'Prepared CLI observation did not settle.');
      assert.equal(launches.size, subjects.length, 'Focused CLI launches were not all observed.');
      assert.equal(observations.length, subjects.length, 'Focused CLI observation is incomplete.');

      return subjects.map((subject) => {
        const observation = observations.find((row) => row.subject_role === subject.role);
        assert.ok(observation, 'Focused CLI subject observation is missing: ' + subject.role);

        return observation;
      });
    },
  };
}

function referencedBytes(context: CliCoverageContext, value: unknown, relative: string): Buffer {
  const reference = parseCliProofRecord(value);

  assert.equal(reference.path, relative);
  const bytes = proofBytes(context.directory, relative);
  assert.equal(reference.sha256, sha256(bytes), 'CLI proof bytes differ from the parent observation.');

  return bytes;
}

export function cliCoverageChildMaps(
  context: CliCoverageContext,
  raw: unknown,
  parentPid: number,
  parentSuiteExitCode: number,
  validateLoaded: (rows: unknown[]) => Set<string>,
): CliChildCoverageCounters[] {
  const subjects = cliSubjects(context.manifest);

  if (subjects.length === 0) {
    assert.equal(raw, undefined, 'Unselected coverage cannot carry CLI child counters.');

    return [];
  }

  assert.equal(parentSuiteExitCode, 0, 'CLI counters require a passing parent suite.');
  assert.ok(Array.isArray(raw) && raw.length === subjects.length, 'Focused CLI proof must be unique and complete.');
  const admittedSubjects = new Set<string>();
  const admittedIds = new Set<string>();

  return raw.map((value) => {
    const observation = parseCliProofRecord(value);

    assert.equal(typeof observation.id, 'string');
    const id = String(observation.id);
    assert.ok(!admittedIds.has(id), 'Duplicate focused CLI proof.');
    admittedIds.add(id);

    const { launch, subject } = checkedLaunch(
      context,
      JSON.parse(referencedBytes(context, observation.launch, proofPath(id, 'launch.json')).toString('utf8')),
      subjects,
    );

    const key = subjectKey(subject);
    assert.ok(!admittedSubjects.has(key), 'Duplicate focused CLI subject.');
    admittedSubjects.add(key);
    assert.equal(observation.subject_role, subject.role);
    assert.equal(observation.parent_pid, parentPid);
    assert.ok(Number.isSafeInteger(observation.pid) && Number(observation.pid) > 0 && observation.pid !== parentPid);
    assert.equal(observation.exit_code, subject.exit_code);
    assert.equal(observation.signal, null);
    assert.equal(observation.error_observed, false);
    assert.equal(observation.complete, true);
    parseCliChildObservation(observation);

    const terminal = parseCliProofRecord(
      JSON.parse(referencedBytes(context, observation.terminal, proofPath(id, 'terminal.json')).toString('utf8')),
    );

    assert.equal(terminal.schema, 'VidaBunCoverageCliTerminal/v1');

    for (const key of [
      'id',
      'subject_role',
      'parent_pid',
      'pid',
      'exit_code',
      'signal',
      'error_observed',
      'complete',
      'stdout',
      'stderr',
      'process_group_state',
    ])
      assert.deepEqual(terminal[key], observation[key], 'CLI terminal and parent receipt differ.');
    assert.equal(terminal.error, null);
    assert.equal(terminal.capture_available, true);

    const receipt = parseCliProofRecord(
      JSON.parse(referencedBytes(context, observation.receipt, proofPath(id, 'receipt.json')).toString('utf8')),
    );

    if (runOperationRoles.has(subject.role)) {
      assert.equal(
        receipt.pinned_budget_ms,
        launch.budget_ms,
        'Prepared CLI budget differs from native child observation.',
      );
      assert.equal(
        receipt.pinned_deadline_ms,
        launch.deadline_ms,
        'Prepared CLI deadline differs from native child observation.',
      );
      assert.equal(terminal.prepared_input_error, undefined);
      assert.deepEqual(terminal.parent_inputs_after, terminal.parent_inputs_before);
      const parentInputs = terminal.parent_inputs_before;
      assert.ok(Array.isArray(parentInputs) && parentInputs.length === (subject.role === 'run-issue-wave' ? 4 : 6));
      const inputEvidence = parseCliProofRecord(receipt.consumed_inputs);
      assert.equal(
        inputEvidence.complete,
        true,
        'Prepared CLI input capture is incomplete: ' + JSON.stringify(inputEvidence.issues),
      );
      assert.deepEqual(inputEvidence.issues, []);
      assert.ok(Array.isArray(inputEvidence.streams) && Array.isArray(inputEvidence.payloads));
      assert.ok(inputEvidence.streams.length > 0 && inputEvidence.streams.length <= 4096);
      assert.ok(inputEvidence.payloads.length > 0);
      const limits = parseCliProofRecord(inputEvidence.limits);
      assert.ok(
        Number.isSafeInteger(limits.operations) &&
          Number(limits.operations) > 0 &&
          Number(limits.operations) <= 4096 &&
          limits.max_operations === 4096,
      );
      assert.ok(
        Number.isSafeInteger(limits.unique_bytes) &&
          Number(limits.unique_bytes) <= 4 * 1024 * 1024 &&
          limits.max_bytes === 4 * 1024 * 1024,
      );
      const payloads = new Map<string, { path: string; bytes: Buffer; sha256: string }>();
      const payloadKeys = new Set<string>();
      let uniqueBytes = 0;

      for (const value of inputEvidence.payloads) {
        const payload = parseCliProofRecord(value);

        assert.equal(typeof payload.id, 'string');
        assert.equal(typeof payload.path, 'string');
        assert.equal(typeof payload.sha256, 'string');
        assert.equal(typeof payload.bytes, 'string');
        assert.match(String(payload.id), /^p(?:0|[1-9]\d*)$/u);
        const bytes = Buffer.from(String(payload.bytes), 'base64');
        assert.equal(bytes.toString('base64'), payload.bytes);
        parseCliInputPayload(payload);
        assert.equal(sha256(bytes), payload.sha256);
        assert.ok(!payloads.has(String(payload.id)));
        const key = String(payload.path) + '\0' + String(payload.sha256);
        assert.ok(!payloadKeys.has(key));
        payloadKeys.add(key);
        uniqueBytes += bytes.length;
        assert.ok(uniqueBytes <= maxProofBytes);
        payloads.set(String(payload.id), { path: String(payload.path), bytes, sha256: String(payload.sha256) });
      }

      assert.equal(uniqueBytes, limits.unique_bytes);

      const requiredRoles: readonly string[] =
        subject.role === 'run-issue-wave' ? issueCliInputRoles : preparedCliInputRoles;

      const rows = parentInputs.map((value) => parseCliProofRecord(value));

      const byRole = new Map(rows.map((row) => [String(row.role), row]));
      assert.deepEqual([...byRole.keys()].sort(), [...requiredRoles].sort());

      if (subject.role === 'run-issue-wave') {
        const issueTargets = launch.prepared!.issue_targets;
        assert.ok(Array.isArray(issueTargets));
        assert.deepEqual(
          rows.map(({ role, path }) => ({ role, path })),
          issueTargets.map(({ role, path }) => ({ role, path })),
          'Issue snapshots do not match their exact prepared targets.',
        );
      }

      const streams = new Map<string, { row: CliInputStreamProof; bytes: Buffer }>();

      for (const streamValue of inputEvidence.streams) {
        const stream = parseCliProofRecord(streamValue);
        const id = String(stream.id);
        assert.match(id, /^s(?:0|[1-9]\d*)$/u);
        assert.ok(Number.isSafeInteger(stream.fd) && Number(stream.fd) >= 0);
        const role = String(stream.role);
        const readMethod = stream.read_method;
        assert.ok(
          readMethod === 'readSync' || readMethod === 'readFileSync' || readMethod === 'readFileDescriptorBoundedSync',
        );
        const parent = byRole.get(role);
        assert.ok(parent && requiredRoles.includes(role));
        assert.ok(!streams.has(id));
        assert.equal(stream.complete, true);
        assert.equal(stream.path, parent.path);
        assert.equal(stream.identity && isDeepStrictEqual(stream.identity, parent.identity), true);
        assert.equal(stream.bytes, parent.bytes);
        assert.equal(typeof stream.payload_ids === 'object' && Array.isArray(stream.payload_ids), true);

        const payloadIds: unknown[] = [];

        if (Array.isArray(stream.payload_ids))
          for (const payloadId of stream.payload_ids) {
            const entry: unknown = payloadId;
            payloadIds.push(entry);
          }

        const chunks = payloadIds.map((payloadId) => {
          const payload = payloads.get(String(payloadId));
          assert.ok(payload && payload.path === stream.path);

          return payload.bytes;
        });

        const bytes = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
        assert.equal(bytes.length, stream.bytes);

        const hash = chunks.length === 1 ? payloads.get(String(payloadIds[0]))!.sha256 : sha256(bytes);

        assert.equal(hash, stream.sha256);
        assert.equal(stream.sha256, parent.sha256);
        parseCliInputStream(stream);
        streams.set(id, { row: stream, bytes });
      }

      assert.ok(Array.isArray(inputEvidence.operations));
      assert.equal(inputEvidence.operations.length, limits.operations);
      const usedPayloads = new Set<string>();
      const readState = new Map<string, { next: number; payloadIds: string[]; eof: boolean }>();

      for (let index = 0; index < inputEvidence.operations.length; index++) {
        const operation = parseCliProofRecord(inputEvidence.operations[index]);
        assert.equal(operation.sequence, index + 1);
        const streamId = String(operation.stream_id);
        const stream = streams.get(streamId);
        assert.ok(stream);
        assert.equal(operation.fd, stream.row.fd);
        assert.equal(operation.path, stream.row.path);
        assert.equal(operation.role, stream.row.role);
        assert.equal(operation.read_method, stream.row.read_method);
        let state = readState.get(streamId);

        if (!state) {
          state = { next: 0, payloadIds: [], eof: false };
          readState.set(streamId, state);
        }

        assert.equal(state.eof, false);
        assert.equal(operation.file_position, state.next, 'Prepared CLI read position is discontinuous.');
        assert.ok(
          operation.requested_position === null || operation.requested_position === state.next,
          'Prepared CLI requested read position is inconsistent.',
        );
        assert.equal(Number.isSafeInteger(operation.buffer_offset) && Number(operation.buffer_offset) >= 0, true);
        assert.equal(Number.isSafeInteger(operation.bytes_read) && Number(operation.bytes_read) >= 0, true);
        assert.ok(Number.isSafeInteger(operation.requested_count) && Number(operation.requested_count) >= 0);

        if (stream.row.read_method === 'readFileSync' || stream.row.read_method === 'readFileDescriptorBoundedSync') {
          assert.equal(state.next, 0, 'Prepared readFileSync input was partially consumed before the full read.');
          assert.equal(operation.requested_position, null);
          assert.equal(operation.buffer_offset, 0);

          if (stream.row.read_method === 'readFileSync') assert.equal(operation.requested_count, stream.row.bytes);
          else
            assert.ok(
              Number.isSafeInteger(operation.requested_count) &&
                Number(operation.requested_count) >= Number(stream.row.bytes),
              'Prepared bounded descriptor read limit is below its complete result.',
            );
          assert.equal(
            operation.bytes_read,
            stream.row.bytes,
            'Prepared CLI read byte count differs from its payload.',
          );

          if (stream.row.read_method === 'readFileSync') assert.equal(operation.eof, true);
          else {
            assert.equal(operation.eof, false);
            assert.equal(operation.complete_result, true);
          }

          const payloadId = String(operation.payload_id);
          const payload = payloads.get(payloadId);
          assert.ok(
            payload && payload.path === operation.path,
            'Prepared CLI read payload differs from its input path.',
          );
          assert.equal(payload.bytes.length, stream.row.bytes);
          state.next = Number(stream.row.bytes);
          state.payloadIds.push(payloadId);
          usedPayloads.add(payloadId);
          state.eof = true;
          continue;
        }

        assert.ok(Number(operation.requested_count) >= Number(operation.bytes_read));

        if (operation.bytes_read === 0) {
          assert.equal(operation.eof, true);
          assert.equal(operation.payload_id, null);
          assert.equal(state.next, stream.row.bytes);
          state.eof = true;
        } else {
          assert.equal(operation.eof, false);
          const payloadId = String(operation.payload_id);
          const payload = payloads.get(payloadId);
          assert.ok(
            payload && payload.path === operation.path,
            'Prepared CLI read payload differs from its input path.',
          );
          assert.equal(
            payload.bytes.length,
            operation.bytes_read,
            'Prepared CLI read byte count differs from its payload.',
          );
          state.next += Number(operation.bytes_read);
          state.payloadIds.push(payloadId);
          usedPayloads.add(payloadId);
        }
      }

      for (const [id, stream] of streams) {
        const state = readState.get(id);
        assert.ok(state?.eof);
        assert.deepEqual(state.payloadIds, stream.row.payload_ids);
        assert.equal(state.next, stream.row.bytes);
      }

      assert.deepEqual([...usedPayloads].sort(), [...payloads.keys()].sort());

      for (const role of requiredRoles)
        assert.ok(
          [...streams.values()].some(({ row }) => row.role === role),
          'Prepared CLI consumed input role is missing.',
        );
      const consumed = new Map([...streams.values()].map(({ row, bytes }) => [String(row.role), bytes]));
      const root = valueAfterArg(launch.original_argv, '--project-root');
      assert.ok(root && path.isAbsolute(root) && path.resolve(root) === root);

      const rolePath = (role: string) => {
        const row = byRole.get(role);

        assert.ok(row && typeof row.path === 'string');
        assert.equal(row.realpath, row.path);
        const relative = path.relative(root, row.path);
        assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
        assert.equal(path.resolve(root, relative), row.path);
        const identity = parseCliProofRecord(row.identity);
        assert.equal(identity.nlink, '1');
        assert.equal(identity.size, String(row.bytes));
        assert.ok(Number.isSafeInteger(row.bytes) && Number(row.bytes) > 0);
        parseCliParentInputRow(row);

        return row.path;
      };

      const selectedPath = (value: unknown) => {
        assert.equal(typeof value, 'string');
        const relative = String(value);

        assert.ok(!path.isAbsolute(relative));

        return path.resolve(root, relative);
      };

      assert.equal(
        rolePath('runtime-config'),
        path.join(root, 'agent-runtime.config.v1.yaml'),
        'Prepared CLI runtime-config path differs from its fixed role.',
      );
      assert.equal(rolePath('runtime-initialization'), path.join(root, '.agent', 'runtime-initialization.v1.json'));
      assert.equal(
        rolePath('intake'),
        subject.role === 'run-issue-wave'
          ? launch.prepared!.issue_targets?.find((row) => row.role === 'intake')?.path
          : valueAfterArg(launch.original_argv, '--intake'),
      );

      if (subject.role === 'run-issue-wave') {
        assert.ok(
          raw.some(
            (candidate) =>
              isRecord(candidate) &&
              candidate.id === launch.prepared!.id &&
              candidate.subject_role === 'run-admission-prepared' &&
              isDeepStrictEqual(candidate.launch, launch.prepared!.launch) &&
              isDeepStrictEqual(candidate.receipt, launch.prepared!.receipt) &&
              isDeepStrictEqual(candidate.terminal, launch.prepared!.terminal),
          ),
          'Issue ancestry is not the independently admitted prepared observation.',
        );
      }

      const intake = parseCliProofRecord(JSON.parse(consumed.get('intake')!.toString('utf8')));

      if (subject.role === 'run-admission-prepared') {
        const scope = parseCliProofRecord(JSON.parse(consumed.get('scope')!.toString('utf8')));

        assert.equal(rolePath('scope'), selectedPath(intake.scope_path));
        assert.equal(rolePath('acceptance'), selectedPath(intake.acceptance_path));
        assert.ok(Array.isArray(scope.implementation_paths) && scope.implementation_paths.length === 1);
        assert.equal(rolePath('selected-source'), selectedPath(scope.implementation_paths[0]));
        parseCliScopeRecord(scope);
      } else {
        for (const [role, field] of [
          ['scope', 'scope_path'],
          ['acceptance', 'acceptance_path'],
        ] as const) {
          const ancestor = launch.prepared!.inputs.find((row) => row.role === role);
          assert.equal(ancestor?.path, selectedPath(intake[field]));
        }

        assert.equal(
          rolePath('selected-source'),
          launch.prepared!.inputs.find((row) => row.role === 'selected-source')?.path,
        );
      }

      parseCliIntakeRecord(intake);
      assert.equal(observation.process_group_state, 'gone', 'Prepared CLI owned process group is not gone.');
      assert.equal(terminal.process_group_state, 'gone');
      assert.equal(launch.native_options.detached, true);
    }

    assert.equal(launch.id, id);
    assert.equal(launch.parent_pid, parentPid);
    assert.equal(receipt.schema, 'VidaBunCoverageCliChild/v1');
    assert.equal(receipt.subject_role, subject.role);
    assert.equal(receipt.id, id);
    assert.equal(receipt.run_id, context.manifest.run_id);
    assert.equal(receipt.pid, observation.pid);
    assert.equal(receipt.parent_pid, parentPid);
    assert.equal(receipt.exit_code, observation.exit_code);
    assert.equal(receipt.manifest_sha256, context.manifest_sha256);
    assert.equal(receipt.runtime_executable_sha256, context.manifest.runtime_executable_sha256);
    assert.equal(receipt.source_fingerprint, context.manifest.source_fingerprint);
    assert.equal(receipt.test_fingerprint, context.manifest.test_fingerprint);
    assert.equal(receipt.tool_fingerprint, context.manifest.tool_fingerprint);
    assert.deepEqual(receipt.module_inputs, context.manifest.module_inputs);
    assert.equal(receipt.environment_sha256, launch.environment_sha256);
    // SAFETY: assertCliProcessArguments only deep-compares argv values (type-agnostic at runtime); receipt.argv/exec_argv are tier-validated by parseCliChildReceipt at the end of this block before any other typed use.
    assertCliProcessArguments(
      context,
      launch,
      receipt.argv as readonly string[],
      receipt.exec_argv as readonly string[],
    );
    assert.deepEqual(receipt.work_item_inputs, launch.work_item_inputs, 'WorkItem CLI input evidence differs.');
    const stdout = referencedBytes(context, observation.stdout, proofPath(id, 'stdout.log'));
    const stderr = referencedBytes(context, observation.stderr, proofPath(id, 'stderr.log'));
    assert.equal(parseCliProofRecord(observation.stdout).bytes, stdout.length);
    assert.equal(parseCliProofRecord(observation.stderr).bytes, stderr.length);

    if (subject.workItem) {
      const blocked = subject.workItem.status === 'blocked';
      assert.equal((blocked ? stdout : stderr).length, 0);
      const result = parseCliProofRecord(JSON.parse((blocked ? stderr : stdout).toString('utf8')));
      assert.equal(result.status, subject.workItem.status, 'WorkItem CLI result differs from its scenario.');

      if (subject.workItem.message) {
        const detail = blocked ? result.message : result.reason;
        assert.equal(detail, subject.workItem.message, 'WorkItem CLI result detail differs from its scenario.');
      }
    } else if (subject.source === source) {
      assert.equal(stdout.length, 0);
      assert.deepEqual(JSON.parse(stderr.toString('utf8')), {
        status: 'blocked',
        code: 'GAP-DEVELOPMENT-CONTROLLER-001',
        message: 'Required controller option is missing.',
      });
    } else if (subject.source === 'bin/vida-agent.ts') {
      assert.equal(stderr.length, 0);
      const help = parseCliProofRecord(JSON.parse(stdout.toString('utf8')));

      assert.equal(help.schema, 'VidaAgentCommandResult/v1');
      assert.equal(help.status, 'help');
      assert.ok(
        Array.isArray(help.commands) &&
          help.commands.length > 0 &&
          help.commands.every((command) => typeof command === 'string'),
      );
      parseCliCommandResult(help);
    } else if (subject.source === 'bin/run.ts' && subject.role === 'run-help') {
      assert.equal(stderr.length, 0);
      const help = parseCliProofRecord(JSON.parse(stdout.toString('utf8')));

      assert.equal(help.schema, 'VidaAgentCommandResult/v1');
      assert.equal(help.status, 'help');
      assert.equal(help.command, 'run');
      assert.equal(help.syntax, cliCommandContracts.run.syntax);
      assert.deepEqual(help.options, runOptionDetails());
      parseCliCommandResult(help);
    } else if (subject.role === 'clean-init-help') {
      assert.equal(stderr.length, 0);
      assert.deepEqual(stdout, Buffer.from(JSON.stringify(cliMetadataResult(['clean-init', '--help'], {})) + '\n'));
    } else if (subject.role === 'clean-init-no-mode') {
      assert.equal(stdout.length, 0);
      assert.deepEqual(
        stderr,
        Buffer.from(
          JSON.stringify({
            schema: 'VidaAgentCommandResult/v1',
            status: 'blocked',
            message: 'Invalid clean-init mode',
          }) + '\n',
        ),
      );
    } else if (subject.role === 'installer-help') {
      assert.equal(stderr.length, 0);
      assert.deepEqual(JSON.parse(stdout.toString('utf8')), cliMetadataResult(['install', '--help'], {}));
    } else if (subject.role === 'installer-usage') {
      assert.equal(stdout.length, 0);
      assert.deepEqual(stderr, Buffer.from('Usage: ' + cliCommandContracts.install.syntax + '\n'));
    } else if (subject.role === 'run-admission-prepared') {
      assert.equal(stderr.length, 0);
      const prepared = parseCliProofRecord(JSON.parse(stdout.toString('utf8')));
      assert.equal(prepared.schema, 'VidaAgentRunResult/v1');
      assert.equal(prepared.status, 'prepared');
    } else if (subject.role === 'run-issue-wave') {
      assert.equal(stderr.length, 0);
      const issued = parseCliProofRecord(JSON.parse(stdout.toString('utf8')));
      assert.equal(issued.schema, 'VidaAgentRunResult/v1');
      assert.equal(issued.status, 'wave_issued');
      const limits = parseCliProofRecord(receipt.consumption_limits);
      assert.equal(limits.max_bytes, maxProofBytes);
      assert.equal(limits.max_operations, 4096);
      assert.deepEqual(limits.issues, []);
      const sql = parseCliProofRecord(receipt.consumed_sql);
      const inputs = parseCliProofRecord(receipt.consumed_inputs);
      assert.ok(Array.isArray(sql.operations) && Array.isArray(sql.host_opens) && Array.isArray(inputs.operations));

      const statCount = sql.host_opens.reduce((sum: number, value) => {
        const host = parseCliProofRecord(value);
        assert.ok(Array.isArray(host.stat_observations));

        return sum + host.stat_observations.length;
      }, 0);

      assert.equal(limits.operations, inputs.operations.length + sql.operations.length + statCount);
      assert.ok(
        Number.isSafeInteger(limits.operations) && Number(limits.operations) > 0 && Number(limits.operations) <= 4096,
      );
      assert.ok(
        Number.isSafeInteger(limits.bytes) && Number(limits.bytes) > 0 && Number(limits.bytes) <= maxProofBytes,
      );
      assert.ok(
        jsonBytes({ consumed_inputs: inputs, consumed_sql: sql, consumption_limits: limits }).length <= maxProofBytes,
        'Combined issue consumption exceeds the unchanged proof bound.',
      );
      const parentInputs = terminal.parent_inputs_before;
      assert.ok(Array.isArray(parentInputs));
      const intakeInput = parentInputs.map((value) => parseCliProofRecord(value)).find((row) => row.role === 'intake');
      assert.ok(intakeInput);
      validateIssueSqlConsumption(sql, {
        argv: launch.original_argv,
        output: issued,
        preparedOutput: launch.prepared!.prepared_output!,
        root: valueAfterArg(launch.original_argv, '--project-root')!,
        preparedInputs: launch.prepared!.inputs,
        intakeInput,
      });
    } else if (subject.role === 'documentation-baseline') {
      assert.equal(stderr.length, 0);
      const clear = parseCliProofRecord(JSON.parse(stdout.toString('utf8')));
      assert.deepEqual(Object.keys(clear).sort(), ['checkpoint_digest', 'path', 'sha256', 'status']);
      assert.equal(clear.status, 'pass');
      assert.equal(clear.path, '.agent/work/doc-clear-test/documentation-baseline-0001.v1.json');
      assert.match(String(clear.sha256), /^[a-f0-9]{64}$/u);
      assert.match(String(clear.checkpoint_digest), /^[a-f0-9]{64}$/u);
    } else if (subject.role === 'documentation-help') {
      assert.equal(stderr.length, 0);
      assert.deepEqual(JSON.parse(stdout.toString('utf8')), cliMetadataResult(['documentation-clear', '--help'], {}));
    } else if (subject.role === 'documentation-invalid-mode') {
      assert.equal(stdout.length, 0);
      assert.deepEqual(stderr, Buffer.from('documentation CLEAR mode invalid\n'));
    } else if (subject.source === 'bin/bun.ts') {
      if (subject.expired_clock) {
        assert.equal(stdout.length, 0);
        assert.deepEqual(stderr, Buffer.from('Execution budget exhausted before child launch.\n'));
      } else {
        assert.equal(stderr.length, 0);
        const pinInput = context.manifest.tool_inputs.find((entry) => entry.path === '.bun-version');
        assert.ok(pinInput, 'Captured Bun pin is missing.');
        const pinBytes = readFileSync(path.join(context.snapshot, '.bun-version'));
        assert.equal(sha256(pinBytes), pinInput.sha256, 'Captured Bun pin bytes differ.');
        const pin = pinBytes.toString('utf8').trim();
        assert.match(pin, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u);
        assert.deepEqual(stdout, Buffer.from(pin + '\n'));
      }
    } else {
      assert.equal(stdout.length, 0);
      assert.deepEqual(
        JSON.parse(stderr.toString('utf8')),
        subject.source === 'bin/scope.ts'
          ? {
              schema: 'VidaAgentCommandResult/v1',
              status: 'blocked',
              code: 'GAP-VIDA-SCOPE-001',
              message: cliCommandContracts.scope.syntax,
            }
          : { status: 'blocked', message: 'vida work-state repair: kind, mode or absolute project root missing' },
      );
    }

    const expectedExternalInputs =
      subject.role === 'run-issue-wave'
        ? [
            {
              path: path
                .relative(context.root, path.join(context.snapshot, 'tooling/coverage-cli-sqlite.ts'))
                .replaceAll(path.sep, '/'),
              sha256: context.manifest.tool_inputs.find((entry) => entry.path === 'tooling/coverage-cli-sqlite.ts')
                ?.sha256,
            },
          ]
        : [];

    assert.deepEqual(receipt.external_module_inputs, expectedExternalInputs);
    assert.ok(Array.isArray(receipt.loaded_inputs));
    const loaded = validateLoaded(receipt.loaded_inputs);

    for (const test of context.manifest.tests)
      assert.ok(!loaded.has(test), 'CLI child loaded a selected Bun Test file: ' + test);
    assert.ok(loaded.has(preload) && loaded.has('tooling/coverage-cli-child.ts'));
    const sources = cliCoverageSources(context, launch);

    for (const file of sources) assert.ok(loaded.has(file), 'CLI counter Source was not loaded: ' + file);

    if (subject.role === 'documentation-help')
      for (const file of [
        'bin/cli-metadata.ts',
        'bin/run-cli-options.ts',
        'bin/cli-command-contracts.ts',
        'bin/reconcile-cli-contracts.ts',
      ])
        assert.ok(loaded.has(file), 'Documentation help metadata module was not loaded: ' + file);

    if (subject.role === 'run-help') {
      for (const file of ['bin/cli-metadata.ts', 'bin/run-cli-options.ts', 'bin/cli-command-contracts.ts'])
        assert.ok(loaded.has(file), 'Run help metadata module was not loaded: ' + file);
      assert.ok(!loaded.has('bin/workspace-database-cli.ts'), 'Run help loaded operation-only runtime modules.');
    }

    if (runOperationRoles.has(subject.role))
      assertRunOperationModulesLoaded(subject.role, launch.prepared?.prepared_output, loaded);

    if (subject.role === 'run-issue-wave')
      for (const file of ['src/host-state.ts', 'src/config/workspace-database-raw.ts'])
        assert.ok(loaded.has(file), 'Issue SQL observation module was not captured: ' + file);
    parseCliProofRecord(receipt.coverage);
    parseCliChildReceipt(receipt);
    const coverage = receipt.coverage;

    assert.deepEqual(
      Object.keys(coverage),
      sources.map((file) => path.join(context.root, file)),
      'Foreign or unloaded CLI Source counter.',
    );

    return coverage;
  });
}
