import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from '../../tooling/bun-coverage-evidence.ts';
import {
  cliCoverageChildMaps,
  createCliCoverageObserver,
  focusedCliCoverage,
  readCliCoverageLaunch,
  type CliCoverageContext,
} from '../../tooling/coverage-cli-child.ts';
import { mutationPartitions } from '../../tooling/mutation-partitions.ts';
import { cliMetadataResult } from '../../bin/cli-metadata.ts';
import {
  packageRoot,
  executableHash,
  capturedTools,
  type JsonObject,
  parseJsonObject,
  observerLaunchPath,
  stringArraySchema,
  type ObserverSpawn,
} from './cli-probe-inputs.ts';

function preparedInputFiles(root: string, intake: string) {
  return new Map([
    [path.join(root, 'agent-runtime.config.v1.yaml'), 'inert protocol config'],
    [path.join(root, '.agent/runtime-initialization.v1.json'), '{}'],
    [intake, JSON.stringify({ scope_path: 'scope.json', acceptance_path: 'acceptance.json' })],
    [path.join(root, 'scope.json'), JSON.stringify({ implementation_paths: ['selected.txt'] })],
    [path.join(root, 'acceptance.json'), '{}'],
    [path.join(root, 'selected.txt'), 'inert selected bytes'],
  ]);
}

function writePreparedInputs(files: ReadonlyMap<string, string>) {
  for (const [file, bytes] of files) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
}

function seedPreparedFixture(fixtureRoot: string, workId: string) {
  const admittedIntakeRelative = '.agent/work/' + workId + '/local-session-intake.v1.json';

  const admittedIntakeBytes = JSON.stringify({
    scope_path: 'scope.json',
    acceptance_path: 'acceptance.json',
    runtime_code_paths: ['src/host-state.ts'],
  });

  writePreparedInputs(
    preparedInputFiles(fixtureRoot, path.join(fixtureRoot, '.agent/work/' + workId + '/intake.json')),
  );

  return { admittedIntakePath: admittedIntakeRelative, admittedIntakeBytes };
}

function preparedCliArguments(fixtureRoot: string, workId: string): string[] {
  return [
    path.join(packageRoot, 'bin/run.ts'),
    '--project-root',
    fixtureRoot,
    '--repository',
    'fixture-repository',
    '--project',
    'fixture-project',
    '--work-path',
    'agent-runtime-new',
    '--work-id',
    workId,
    '--attempt',
    '1',
    '--scope-digest',
    'a'.repeat(64),
    '--team',
    'default-development',
    '--kind',
    'research',
    '--intent',
    'information_research',
    '--workflow',
    'information_research_light',
    '--intake',
    path.join(fixtureRoot, '.agent', 'work', workId, 'intake.json'),
  ];
}

function preparedCliOptions(timeout: number) {
  return {
    cwd: path.resolve(packageRoot),
    encoding: 'utf8',
    windowsHide: true,
    timeout,
    killSignal: 'SIGKILL',
    detached: true,
    env: {
      ...process.env,
      BUN_OPTIONS: '',
      VIDA_PINNED_COMMAND_BUDGET_MS: String(timeout),
      VIDA_PINNED_COMMAND_DEADLINE_MS: String(Date.now() + timeout),
    },
  };
}

function preparedObserverContext(directory: string): CliCoverageContext {
  const source = { path: 'bin/run.ts', sha256: '0'.repeat(64) };

  const manifest = {
    schema: 'VidaBunCoverageRun/v2',
    run_id: randomUUID(),
    sources: [source],
    tests: ['tests/run-entrypoint.test.ts', 'tests/bun-cache-routing.test.ts'],
    test_selection: {
      mode: 'focused-diagnostic',
      contour: 'bun-cli-run',
      sources: ['bin/run.ts'],
      tests: ['tests/run-entrypoint.test.ts', 'tests/bun-cache-routing.test.ts'],
    },
    source_fingerprint: '1'.repeat(64),
    test_fingerprint: '2'.repeat(64),
    tool_fingerprint: '3'.repeat(64),
    runtime_executable_sha256: executableHash,
    module_inputs: [source],
    tool_inputs: ['tooling/bun-coverage-preload.ts'].map((file) => ({
      path: file,
      sha256: sha256(capturedTools.get(file)!),
    })),
  };

  return {
    root: path.resolve(packageRoot),
    snapshot: directory,
    directory,
    manifest,
    manifest_sha256: sha256(JSON.stringify(manifest)),
  };
}

function focusedManifest(
  base: CliCoverageContext['manifest'],
  contour: string,
  sources: readonly string[],
  tests: readonly string[],
) {
  return {
    ...base,
    sources: sources.map((file) => ({ path: file, sha256: '0'.repeat(64) })),
    tests,
    test_selection: { mode: 'focused-diagnostic', contour, sources, tests },
  };
}

function clearObserverContext(directory: string) {
  const base = preparedObserverContext(directory);

  const sources = [
    'src/documentation/clear.ts',
    'src/config/policy.ts',
    'src/documentation/clear-checkpoint-validator.ts',
    'bin/documentation-clear.ts',
  ];

  const tests = [
    'tests/documentation-clear.test.ts',
    'tests/documentation-transition-proof.test.ts',
    'tests/documentation-clear-boundary.test.ts',
  ];

  return { ...base, manifest: focusedManifest(base.manifest, 'bun-doc-clear', sources, tests) };
}

function cleanObserverContext(directory: string) {
  const base = preparedObserverContext(directory);
  const partition = mutationPartitions().find((entry) => entry.name === 'bun-clean-initialization');
  assert.ok(partition?.sources && partition.tests);

  return { ...base, manifest: focusedManifest(base.manifest, partition.name, partition.sources, partition.tests) };
}

function expectExactSelection({ manifest }: ReturnType<typeof clearObserverContext>) {
  const { sources, tests } = manifest.test_selection;
  expect(focusedCliCoverage(manifest)).toBe(true);

  for (const changed of [
    { ...manifest, test_selection: { ...manifest.test_selection, contour: 'foreign' } },
    { ...manifest, test_selection: { ...manifest.test_selection, mode: 'full-current-test-set' } },
    { ...manifest, test_selection: { ...manifest.test_selection, sources: sources.slice(1) } },
    { ...manifest, test_selection: { ...manifest.test_selection, tests: tests.slice(1) } },
    { ...manifest, sources: manifest.sources.slice(1) },
    { ...manifest, tests: tests.slice(1) },
  ])
    expect(focusedCliCoverage(changed)).toBe(false);
}

const clearSelection = () => {
  expectExactSelection(clearObserverContext('/tmp'));
};

const cleanCounters = () => {
  expectExactSelection(cleanObserverContext('/tmp'));
};

function withCollectorDirectory(prefix: string, failure: string, check: (directory: string) => void) {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  let passed = false;

  try {
    check(directory);
    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error(failure + directory);
  }
}

function checkLaunchTampering(
  context: CliCoverageContext,
  file: string,
  options: { timeout: number },
  errorMessage: string,
  variants: (original: JsonObject) => readonly JsonObject[],
) {
  const bytes = readFileSync(file, 'utf8');
  const previous = process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;

  try {
    process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH = file;
    const original = parseJsonObject(bytes);

    for (const changed of variants(original)) {
      writeFileSync(file, JSON.stringify(changed));
      expect(() => readCliCoverageLaunch(context)).toThrow('Foreign focused CLI subject.');
    }

    writeFileSync(file, JSON.stringify({ ...original, native_options: { ...options, timeout: 1 } }));
    expect(() => readCliCoverageLaunch(context)).toThrow(errorMessage);
  } finally {
    writeFileSync(file, bytes);

    if (previous === undefined) delete process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;
    else process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH = previous;
  }
}

const cleanCollector = () => {
  withCollectorDirectory('clean-cli-observer-', 'Retained clean-init CLI observer fixture: ', checkCleanCollector);
};

function checkCleanCollector(directory: string) {
  const context = cleanObserverContext(directory);
  const { manifest } = context;
  let launched = 0;
  let helpLaunch = '';

  const native = ((...call: unknown[]) => {
    const launch = observerLaunchPath(call[2]);

    if (!launch) throw new Error('ordinary unobserved child');
    launched++;

    const childLaunch = parseJsonObject(readFileSync(launch, 'utf8'));
    const originalArgv = stringArraySchema.parse(childLaunch.original_argv);
    const effectiveArgv = stringArraySchema.parse(childLaunch.effective_argv);

    const role = childLaunch.subject_role;
    const isHelp = role === 'clean-init-help';

    if (isHelp) helpLaunch = launch;
    const entryIndex = originalArgv.indexOf(path.join(context.root, 'bin/clean-init.ts'));
    assert.ok(entryIndex >= 0);
    const stdout = Buffer.from(isHelp ? JSON.stringify(cliMetadataResult(['clean-init', '--help'], {})) + '\n' : '');

    const stderr = Buffer.from(
      isHelp
        ? ''
        : JSON.stringify({
            schema: 'VidaAgentCommandResult/v1',
            status: 'blocked',
            message: 'Invalid clean-init mode',
          }) + '\n',
    );

    const status = isHelp ? 0 : 1;

    const receipt = {
      schema: 'VidaBunCoverageCliChild/v1',
      subject_role: role,
      id: childLaunch.id,
      run_id: manifest.run_id,
      pid: 42,
      parent_pid: process.pid,
      exit_code: status,
      manifest_sha256: context.manifest_sha256,
      runtime_executable_sha256: manifest.runtime_executable_sha256,
      source_fingerprint: manifest.source_fingerprint,
      test_fingerprint: manifest.test_fingerprint,
      tool_fingerprint: manifest.tool_fingerprint,
      module_inputs: manifest.module_inputs,
      environment_sha256: childLaunch.environment_sha256,
      argv: [process.execPath, ...originalArgv.slice(entryIndex)],
      exec_argv: effectiveArgv.slice(0, 2 + entryIndex),
      loaded_inputs: [],
      external_module_inputs: [],
      coverage: { [path.join(context.root, 'bin/clean-init.ts')]: {} },
    };

    writeFileSync(path.join(path.dirname(launch), 'receipt.json'), JSON.stringify(receipt));

    return {
      pid: 42,
      status,
      signal: null,
      stdout,
      stderr,
      output: [null, stdout, stderr],
    };
  }) satisfies ObserverSpawn;

  const args = [
    '--no-env-file',
    '--no-install',
    '--config=' + path.join(context.root, 'bunfig.toml'),
    path.join(context.root, 'bin/clean-init.ts'),
  ];

  const options = { encoding: 'utf8', windowsHide: true, timeout: 4000 };
  const observer = createCliCoverageObserver(context, { spawnSync: native });
  expect(() => observer.spawnSync(process.execPath, [...args, '--unexpected'], options)).toThrow(
    'ordinary unobserved child',
  );
  expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
  const invalid = createCliCoverageObserver(context, { spawnSync: native });
  expect(() => invalid.spawnSync(process.execPath, [...args, '--help'], { ...options, env: {} })).toThrow(
    'CLI observation requires the exact scenario environment.',
  );
  expect(launched).toBe(0);
  observer.spawnSync(process.execPath, [...args, '--help'], options);
  expect(launched).toBe(1);
  checkLaunchTampering(context, helpLaunch, options, 'Clean-init CLI native options differ.', (launch) => [
    { ...launch, subject_role: 'foreign' },
    { ...launch, original_argv: [...args, '--extra'] },
    { ...launch, entry: { path: 'bin/run.ts', sha256: '0'.repeat(64) } },
  ]);

  expect(() => observer.spawnSync(process.execPath, [...args, '--help'], options)).toThrow(
    'Duplicate focused CLI launch.',
  );
  expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
  observer.spawnSync(process.execPath, args, options);
  const children = observer.finish();
  expect(children.map((row) => row.subject_role)).toEqual(['clean-init-help', 'clean-init-no-mode']);

  const loaded = () =>
    new Set(['tooling/bun-coverage-preload.ts', 'tooling/coverage-cli-child.ts', 'bin/clean-init.ts']);

  const admit = <T>(rows: T) => cliCoverageChildMaps(context, rows, process.pid, 0, loaded);
  expect(admit(children)).toHaveLength(2);
  expect(() => admit([children[0]])).toThrow();
  expect(() => admit([children[0], children[0]])).toThrow('Duplicate focused CLI');
  expect(() => admit([{ ...children[0], complete: false }, children[1]])).toThrow();
  expect(() =>
    cliCoverageChildMaps(
      context,
      children,
      process.pid,
      0,
      () => new Set(['tooling/bun-coverage-preload.ts', 'tooling/coverage-cli-child.ts']),
    ),
  ).toThrow('CLI counter Source was not loaded: bin/clean-init.ts');

  const changedOutput = structuredClone(children);
  const missing = changedOutput[1]!;
  const stderrPath = path.join(directory, missing.stderr.path);
  const terminalPath = path.join(directory, missing.terminal.path);
  const oldStderr = readFileSync(stderrPath);
  const oldTerminal = readFileSync(terminalPath);

  try {
    const bytes = Buffer.from(
      JSON.stringify({ schema: 'VidaAgentCommandResult/v1', status: 'blocked', message: 'Invalid clean-init mode' }),
    );

    writeFileSync(stderrPath, bytes);
    missing.stderr = { path: missing.stderr.path, bytes: bytes.length, sha256: sha256(bytes) };
    const terminal = parseJsonObject(oldTerminal.toString('utf8'));
    terminal.stderr = missing.stderr;
    const encoded = Buffer.from(JSON.stringify(terminal));
    writeFileSync(terminalPath, encoded);
    missing.terminal = { path: missing.terminal.path, sha256: sha256(encoded) };
    expect(() => admit(changedOutput)).toThrow();
  } finally {
    writeFileSync(stderrPath, oldStderr);
    writeFileSync(terminalPath, oldTerminal);
  }

  const changedCounter = structuredClone(children);
  const help = changedCounter[0]!;
  const receiptPath = path.join(directory, help.receipt.path);
  const oldReceipt = readFileSync(receiptPath);

  try {
    const receipt = parseJsonObject(oldReceipt.toString('utf8'));
    receipt.coverage = { [path.join(context.root, 'bin/run.ts')]: {} };
    const encoded = Buffer.from(JSON.stringify(receipt));
    writeFileSync(receiptPath, encoded);
    help.receipt = { path: help.receipt.path, sha256: sha256(encoded) };
    expect(() => admit(changedCounter)).toThrow('Foreign or unloaded CLI Source counter.');
  } finally {
    writeFileSync(receiptPath, oldReceipt);
  }
}

const workItem = () => {
  withCollectorDirectory('work-item-cli-observer-', 'Retained WorkItem CLI observer fixture: ', checkWorkItemCollector);
};

function checkWorkItemCollector(directory: string) {
  const base = preparedObserverContext(directory);
  const sources = ['bin/vida-agent.ts', 'bin/work-item.ts'];
  const tests = ['tests/work-item-cli.test.ts'];

  const manifest = focusedManifest(base.manifest, 'work-item-cli', sources, tests);

  expect(focusedCliCoverage(manifest)).toBe(true);
  expect(focusedCliCoverage({ ...manifest, sources: manifest.sources.slice(1) })).toBe(false);
  expect(focusedCliCoverage({ ...manifest, tests: [...tests, 'tests/unrelated.test.ts'] })).toBe(false);

  const combinedSources = [...sources, 'src/work-items/catalog.ts', 'src/work-items/key.ts', 'src/work-items/store.ts'];

  const combinedTests = [
    ...tests,
    'tests/local-work-item-fixture-custody.test.ts',
    'tests/local-work-item-hardening.test.ts',
    'tests/local-work-item-recovery.test.ts',
    'tests/local-work-item-store.test.ts',
    'tests/work-item-catalog.test.ts',
  ];

  const combined = focusedManifest(manifest, 'work-item-source', combinedSources, combinedTests);

  expect(focusedCliCoverage(combined)).toBe(true);
  expect(focusedCliCoverage({ ...combined, tests: combinedTests.slice(1) })).toBe(false);
  const [launcher, ...declaredSources] = combined.sources;

  if (!launcher) throw new Error('Missing WorkItem launcher test input');

  const declared = {
    ...combined,
    sources: declaredSources,
    module_inputs: [...combined.module_inputs, launcher],
    tool_inputs: [...combined.tool_inputs, launcher],
    test_selection: {
      ...combined.test_selection,
      contour: 'bun-work-items',
      sources: declaredSources.map((entry) => entry.path),
    },
  };

  expect(focusedCliCoverage(declared)).toBe(true);
  expect(focusedCliCoverage({ ...declared, sources: combined.sources })).toBe(false);
  expect(() => focusedCliCoverage({ ...declared, module_inputs: combined.module_inputs })).toThrow(
    'WorkItem CLI launcher is not bound to matching module and tool inputs.',
  );
  expect(() =>
    focusedCliCoverage({
      ...declared,
      tool_inputs: [...combined.tool_inputs, { ...launcher, sha256: 'a'.repeat(64) }],
    }),
  ).toThrow('WorkItem CLI launcher is not bound to matching module and tool inputs.');
  expect(
    focusedCliCoverage({
      ...combined,
      test_selection: { ...combined.test_selection, sources: [...combinedSources, 'src/foreign.ts'] },
    }),
  ).toBe(false);

  const observer = createCliCoverageObserver(
    { ...base, manifest: combined },
    {
      spawnSync: () => {
        throw new Error('ordinary child dispatch');
      },
    },
  );

  const root = path.join(os.tmpdir(), 'vida-work-item-cli-' + manifest.run_id);

  const prefix = [
    '--no-env-file',
    '--no-install',
    '--config=' + path.join(base.root, 'bunfig.toml'),
    path.join(base.root, 'bin', 'vida-agent.ts'),
    'work-item',
  ];

  const args = [...prefix, 'inspect', '--project-root', root, '--repository', 'vida-agent', '--project', 'agent'];

  const options = {
    cwd: directory,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 25000,
  };

  expect(() => observer.spawnSync(process.execPath, [...args, '--unexpected'], options)).toThrow(
    'Unexpected WorkItem CLI scenario.',
  );
  expect(() => observer.spawnSync(process.execPath, args, options)).toThrow(
    'CLI observation requires the unchanged bounded native invocation.',
  );
  expect(() => observer.spawnSync(process.execPath, [...prefix, '--help'], options)).toThrow('ordinary child dispatch');
  expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
  expect(readdirSync(directory)).toEqual([]);
}

const clearObserver = () => {
  withCollectorDirectory('clear-observer-', 'Preserved failed CLEAR observer fixture at ', checkClearCollector);
};

function checkClearCollector(directory: string) {
  const context = clearObserverContext(directory);
  const { manifest } = context;
  let matched = 0;
  let baselineLaunch = '';

  const native = ((...call: unknown[]) => {
    const launch = observerLaunchPath(call[2]);

    if (launch) {
      matched++;

      if (matched === 1) baselineLaunch = launch;
      writeFileSync(path.join(path.dirname(launch), 'receipt.json'), '{}');
    }

    const stdout = Buffer.from('');
    const stderr = Buffer.from('');

    return { pid: 42, status: 0, signal: null, stdout, stderr, output: [null, stdout, stderr] };
  }) satisfies ObserverSpawn;

  const observer = createCliCoverageObserver(context, { spawnSync: native });
  const root = path.join(os.tmpdir(), 'vida-clear-coverage-' + manifest.run_id);

  const args = (mode: string) => [
    path.join(context.root, 'bin/documentation-clear.ts'),
    '--mode',
    mode,
    '--project-root',
    root,
    '--repository',
    'creatio-sample-repository',
    '--project',
    'refactoring',
    '--work-id',
    'doc-clear-test',
    '--source-revision',
    'revision-one',
  ];

  const options = { cwd: context.root, encoding: 'utf8', timeout: 30_000 };
  observer.spawnSync(process.execPath, [...args('baseline'), '--extra'], options);
  observer.spawnSync(process.execPath, args('verify'), options);
  expect(matched).toBe(0);
  expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
  observer.spawnSync(process.execPath, args('baseline'), options);
  expect(matched).toBe(1);
  checkLaunchTampering(context, baselineLaunch, options, 'CLEAR CLI native options differ.', (original) => [
    { ...original, subject_role: 'documentation-invalid-mode' },
    { ...original, subject_role: 'foreign' },
    { ...original, original_argv: [...args('baseline'), '--extra'] },
    { ...original, original_argv: args('invalid') },
    { ...original, entry: { path: 'bin/run.ts', sha256: '0'.repeat(64) } },
  ]);

  const expectDuplicate = (mode: string) => {
    expect(() => observer.spawnSync(process.execPath, args(mode), options)).toThrow('Duplicate focused CLI launch.');
    expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
  };

  expectDuplicate('baseline');
  observer.spawnSync(process.execPath, args('invalid'), options);
  expect(matched).toBe(2);
  expectDuplicate('invalid');
  observer.spawnSync(process.execPath, [path.join(context.root, 'bin/documentation-clear.ts'), '--help'], options);
  expect(matched).toBe(3);
  expect(observer.finish().map((row) => row.subject_role)).toEqual([
    'documentation-baseline',
    'documentation-invalid-mode',
    'documentation-help',
  ]);
}

export {
  clearSelection,
  cleanCounters,
  cleanCollector,
  workItem,
  clearObserver,
  preparedInputFiles,
  writePreparedInputs,
  preparedObserverContext,
  preparedCliArguments,
  preparedCliOptions,
  seedPreparedFixture,
};
