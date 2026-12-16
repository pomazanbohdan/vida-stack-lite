import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  constants as fsConstants,
  closeSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRootFileSync, readFileDescriptorBoundedSync } from '@openclaw/fs-safe/advanced';
import {
  capturedModuleInputs,
  coverageEnvironmentSha256,
  coverageToolInputs,
  instrumentSource,
  sha256,
} from '../tooling/bun-coverage-evidence.ts';
import {
  cliCoverageChildMaps,
  cliCoverageEnvironmentSha256,
  createCliCoverageObserver,
  assertRunOperationModulesLoaded,
  focusedCliCoverage,
  focusedControllerCliCoverage,
  preparedCliInputRoles,
  readCliCoverageLaunch,
  preparedCliOutputHasRepositorySourceWriter,
  type CliCoverageContext,
} from '../tooling/coverage-cli-child.ts';
import { createPreparedReadCapture } from '../tooling/coverage-cli-prepared-inputs.ts';
import { createFixtureChildObserver } from '../tooling/fixture-child-observation.ts';
import { mutationPartitions } from '../tooling/mutation-partitions.ts';
import { mergeCoverageShardCounters } from '../tooling/coverage-shard-evidence.ts';
import { cliCommandContracts } from '../bin/cli-command-contracts.ts';
import { cliMetadataResult } from '../bin/cli-metadata.ts';
import { runOptionDetails } from '../bin/run-cli-options.ts';
import { isPlainRecord } from '../src/contracts/canonical-json-core.js';
import { z } from 'zod';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const capturedTools = new Map(coverageToolInputs.map((file) => [file, readFileSync(path.join(packageRoot, file))]));
const executableHash = sha256(readFileSync(process.execPath));
const sourceFile = 'bin/development-controller.ts';
const testFile = 'tests/development-controller.test.ts';
const jsonValueSchema = z.json();
const jsonObjectSchema = z.record(z.string(), jsonValueSchema);
const jsonObjectArraySchema = z.array(jsonObjectSchema);
const jsonValueArraySchema = z.array(jsonValueSchema);
const stringArraySchema = z.array(z.string());

type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

interface JsonObject {
  [key: string]: JsonValue | undefined;
}

type ObserverSpawn = Parameters<typeof createCliCoverageObserver>[1]['spawnSync'];

const stringValue = (value: unknown) => z.string().parse(value);
const numberValue = (value: unknown) => z.number().parse(value);

function isJsonObject(value: unknown): value is JsonObject {
  return jsonObjectSchema.safeParse(value).success;
}

function isJsonObjectArray(value: unknown): value is JsonObject[] {
  return jsonObjectArraySchema.safeParse(value).success;
}

function isJsonValueArray(value: unknown): value is JsonValue[] {
  return jsonValueArraySchema.safeParse(value).success;
}

function record(value: unknown): JsonObject {
  assert.ok(isJsonObject(value));

  return value;
}

function records(value: unknown): JsonObject[] {
  assert.ok(isJsonObjectArray(value));

  return value;
}

function jsonValues(value: unknown): JsonValue[] {
  assert.ok(isJsonValueArray(value));

  return value;
}

function parseJsonValue(text: string): JsonValue {
  const value: unknown = JSON.parse(text);

  return jsonValueSchema.parse(value);
}

function parseJsonObject(text: string): JsonObject {
  return record(parseJsonValue(text));
}

function observerLaunchPath(options: unknown): string | undefined {
  if (!isPlainRecord(options) || !isPlainRecord(options.env)) return;
  const launch = options.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;

  return isStringValue(launch) && launch.length > 0 ? launch : undefined;
}

test('prepared CLI writer classification follows action mutation scope', () => {
  assert.equal(
    preparedCliOutputHasRepositorySourceWriter({ next_actions: [{ action: { mutation_scope: 'none' } }] }),
    false,
  );
  assert.equal(
    preparedCliOutputHasRepositorySourceWriter({ next_actions: [{ action: { mutation_scope: 'repository_source' } }] }),
    true,
  );
  assert.throws(
    () =>
      preparedCliOutputHasRepositorySourceWriter({
        next_actions: [{ action: { mutation_scope: 'repository_source' } }, { action: { mutation_scope: 'unknown' } }],
      }),
    /Prepared CLI action mutation scope is invalid/u,
  );
});

test('issue-wave module loading requires admission only for source writers', () => {
  const noWriter = { next_actions: [{ action: { mutation_scope: 'none' } }] };
  const writer = { next_actions: [{ action: { mutation_scope: 'repository_source' } }] };
  const databaseOnly = new Set(['bin/workspace-database-cli.ts']);
  const writerModules = new Set([...databaseOnly, 'src/orchestration/local-work-admission.ts']);

  assertRunOperationModulesLoaded('run-issue-wave', noWriter, databaseOnly);
  expect(() => assertRunOperationModulesLoaded('run-issue-wave', writer, databaseOnly)).toThrow(
    'Prepared run operation module was not loaded (run-issue-wave): src/orchestration/local-work-admission.ts',
  );
  assertRunOperationModulesLoaded('run-issue-wave', writer, writerModules);
  expect(() => assertRunOperationModulesLoaded('run-admission-prepared', noWriter, databaseOnly)).toThrow(
    'Prepared run operation module was not loaded (run-admission-prepared): src/orchestration/local-work-admission.ts',
  );
});

function seedPreparedFixture(fixtureRoot: string, workId: string) {
  const admittedIntakeRelative = '.agent/work/' + workId + '/local-session-intake.v1.json';

  const admittedIntakeBytes = JSON.stringify({
    scope_path: 'scope.json',
    acceptance_path: 'acceptance.json',
    runtime_code_paths: ['src/host-state.ts'],
  });

  const fixtureInputs = new Map([
    ['agent-runtime.config.v1.yaml', 'inert protocol config'],
    ['.agent/runtime-initialization.v1.json', '{}'],
    [
      '.agent/work/' + workId + '/intake.json',
      JSON.stringify({ scope_path: 'scope.json', acceptance_path: 'acceptance.json' }),
    ],
    ['scope.json', JSON.stringify({ implementation_paths: ['selected.txt'] })],
    ['acceptance.json', '{}'],
    ['selected.txt', 'inert selected bytes'],
  ]);

  for (const [relative, bytes] of fixtureInputs) {
    const file = path.join(fixtureRoot, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }

  return { admittedIntakePath: admittedIntakeRelative, admittedIntakeBytes };
}

test('prepared input capture binds complete readFileSync bytes and rejects unsupported encodings', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-prepared-read-capture-'));
  const intake = path.join(root, '.agent/work/prepared/intake.json');

  const inputFiles = new Map([
    [path.join(root, 'agent-runtime.config.v1.yaml'), 'inert protocol config'],
    [path.join(root, '.agent/runtime-initialization.v1.json'), '{}'],
    [intake, JSON.stringify({ scope_path: 'scope.json', acceptance_path: 'acceptance.json' })],
    [path.join(root, 'scope.json'), JSON.stringify({ implementation_paths: ['selected.txt'] })],
    [path.join(root, 'acceptance.json'), '{}'],
    [path.join(root, 'selected.txt'), 'inert selected bytes'],
  ]);

  try {
    for (const [file, bytes] of inputFiles) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }

    const expected = inputFiles.get(intake)!;

    for (const method of ['path', 'descriptor'] as const) {
      const capture = createPreparedReadCapture(root, intake, [], undefined, ['intake'], preparedCliInputRoles);
      let actual: unknown;

      if (method === 'path') {
        actual = capture.apis.readFileSync(intake, 'utf8');
      } else {
        const fd = capture.apis.openSync(intake, 'r');
        actual = capture.apis.readFileSync(fd);
        capture.apis.closeSync(fd);
      }

      const bytes =
        method === 'path'
          ? Buffer.from(String(actual), 'utf8')
          : Buffer.isBuffer(actual)
            ? actual
            : assert.fail('Descriptor read did not return a Buffer.');

      assert.deepEqual(bytes, Buffer.from(expected));
      const evidence = capture.finish();
      assert.equal(evidence.complete, true, JSON.stringify(evidence.issues));
      assert.deepEqual(evidence.issues, []);
      assert.equal(evidence.streams.length, 1);
      assert.equal(evidence.streams[0]!.read_method, 'readFileSync');
      assert.equal(evidence.operations.length, 1);
      assert.equal(evidence.operations[0]!.read_method, 'readFileSync');
      assert.equal(evidence.operations[0]!.eof, true);
    }

    const rootFileCapture = createPreparedReadCapture(
      root,
      intake,
      [],
      undefined,
      ['runtime-config'],
      preparedCliInputRoles,
    );

    const runtimeConfig = path.join(root, 'agent-runtime.config.v1.yaml');

    const opened = openRootFileSync({
      absolutePath: runtimeConfig,
      rootPath: root,
      boundaryLabel: 'prepared input test',
      maxBytes: 1024,
    });

    assert.equal(opened.ok, true);

    if (!opened.ok) throw new Error('Root-bounded prepared input open failed.');
    rootFileCapture.observeRootFileOpen(opened.path, opened.fd);
    const rootFileBytes = rootFileCapture.wrapBoundedDescriptorRead(readFileDescriptorBoundedSync)(opened.fd, 1024);
    rootFileCapture.apis.closeSync(opened.fd);
    assert.equal(rootFileBytes.toString(), inputFiles.get(runtimeConfig));
    const rootFileEvidence = rootFileCapture.finish();
    assert.equal(rootFileEvidence.complete, true, JSON.stringify(rootFileEvidence.issues));
    assert.equal(rootFileEvidence.streams[0]!.read_method, 'readFileDescriptorBoundedSync');
    assert.equal(rootFileEvidence.operations[0]!.bytes_read, rootFileBytes.length);
    assert.equal(rootFileEvidence.operations[0]!.eof, false);
    assert.equal(rootFileEvidence.operations[0]!.complete_result, true);

    if (process.platform === 'linux') {
      const parentFd = openSync(root, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);

      const descriptorCapture = createPreparedReadCapture(
        root,
        intake,
        [],
        undefined,
        ['runtime-config'],
        preparedCliInputRoles,
      );

      const descriptorPath = `/proc/self/fd/${parentFd}/agent-runtime.config.v1.yaml`;

      const descriptorFd = descriptorCapture.apis.openSync(
        descriptorPath,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
      );

      const descriptorBuffer = Buffer.alloc(Buffer.byteLength(inputFiles.get(runtimeConfig)!));

      const descriptorBytes = descriptorCapture.apis.readSync(
        descriptorFd,
        descriptorBuffer,
        0,
        descriptorBuffer.length,
        null,
      );

      assert.equal(descriptorCapture.apis.readSync(descriptorFd, Buffer.alloc(1), 0, 1, null), 0);
      descriptorCapture.apis.closeSync(descriptorFd);
      closeSync(parentFd);
      assert.equal(descriptorBytes, descriptorBuffer.length);
      assert.equal(descriptorBuffer.toString(), inputFiles.get(runtimeConfig));
      const descriptorEvidence = descriptorCapture.finish();
      assert.equal(descriptorEvidence.complete, true, JSON.stringify(descriptorEvidence.issues));
      assert.equal(descriptorEvidence.streams[0]!.path, runtimeConfig);
      assert.equal(descriptorEvidence.operations.length, 2);
      assert.equal(descriptorEvidence.operations[1]!.eof, true);
    }

    const transient = path.join(root, 'unprepared-transient.txt');
    writeFileSync(transient, 'not a prepared input');
    const unrelatedCapture = createPreparedReadCapture(root, intake, [], undefined, [], []);
    const transientFd = unrelatedCapture.apis.openSync(transient, 'r');
    unlinkSync(transient);
    unrelatedCapture.observeRootFileOpen(transient, transientFd);
    unrelatedCapture.apis.closeSync(transientFd);
    assert.deepEqual(unrelatedCapture.finish().issues, []);

    const missingUnrelatedCapture = createPreparedReadCapture(
      root,
      intake,
      [],
      undefined,
      ['intake'],
      preparedCliInputRoles,
    );

    assert.throws(() => missingUnrelatedCapture.apis.readFileSync(transient, 'utf8'), { code: 'ENOENT' });
    assert.equal(missingUnrelatedCapture.apis.readFileSync(intake, 'utf8'), expected);
    const missingUnrelatedEvidence = missingUnrelatedCapture.finish();
    assert.equal(missingUnrelatedEvidence.complete, true);
    assert.deepEqual(missingUnrelatedEvidence.issues, []);
    assert.equal(missingUnrelatedEvidence.streams.length, 1);

    const acceptance = path.join(root, 'acceptance.json');
    writeFileSync(acceptance, Buffer.from([0xff]));

    const byteCapture = createPreparedReadCapture(
      root,
      intake,
      [{ path: acceptance, role: 'acceptance' }],
      undefined,
      ['acceptance'],
      preparedCliInputRoles,
    );

    assert.equal(byteCapture.apis.readFileSync(acceptance, 'utf8'), '\ufffd');
    const byteEvidence = byteCapture.finish();
    assert.equal(byteEvidence.complete, true, JSON.stringify(byteEvidence.issues));
    assert.deepEqual(Buffer.from(String(byteEvidence.payloads[0]!.bytes), 'base64'), Buffer.from([0xff]));

    const unsupportedCapture = createPreparedReadCapture(
      root,
      intake,
      [],
      undefined,
      ['intake'],
      preparedCliInputRoles,
    );

    unsupportedCapture.apis.readFileSync(intake, 'latin1');
    const unsupportedEvidence = unsupportedCapture.finish();
    assert.equal(unsupportedEvidence.complete, false);
    assert.ok(unsupportedEvidence.issues.includes('Prepared readFileSync options are unsupported.'));

    const failedCapture = createPreparedReadCapture(root, intake, [], () => false, ['intake'], preparedCliInputRoles);
    const failedResult = failedCapture.apis.readFileSync(intake, 'utf8');
    assert.equal(z.string().parse(failedResult), expected);
    assert.equal(failedCapture.finish().complete, false);

    let alias = path.join(root, 'intake-alias.json');

    if (process.platform === 'win32') {
      const linkedParent = path.join(root, 'intake-alias');
      symlinkSync(path.dirname(intake), linkedParent, 'junction');
      alias = path.join(linkedParent, path.basename(intake));
    } else {
      symlinkSync(intake, alias, 'file');
    }

    const aliasCapture = createPreparedReadCapture(root, intake, [], undefined, ['intake'], preparedCliInputRoles);
    assert.deepEqual(aliasCapture.apis.readFileSync(alias), Buffer.from(expected));
    const aliasEvidence = aliasCapture.finish();
    assert.equal(aliasEvidence.complete, false);
    assert.ok(aliasEvidence.issues.includes('Prepared readFileSync path is not canonical.'));

    const aliasOpenCapture = createPreparedReadCapture(root, intake, [], undefined, ['intake'], preparedCliInputRoles);
    const aliasFd = aliasOpenCapture.apis.openSync(alias, 'r');
    assert.deepEqual(aliasOpenCapture.apis.readFileSync(aliasFd), Buffer.from(expected));
    aliasOpenCapture.apis.closeSync(aliasFd);
    const aliasOpenEvidence = aliasOpenCapture.finish();
    assert.equal(aliasOpenEvidence.complete, false);
    assert.ok(aliasOpenEvidence.issues.includes('Prepared input open path is not canonical.'));

    const missingRequiredCapture = createPreparedReadCapture(
      root,
      intake,
      [],
      undefined,
      ['intake'],
      preparedCliInputRoles,
    );

    unlinkSync(intake);
    assert.throws(() => missingRequiredCapture.apis.readFileSync(intake, 'utf8'), { code: 'ENOENT' });
    const missingRequiredEvidence = missingRequiredCapture.finish();
    assert.equal(missingRequiredEvidence.complete, false);
    assert.ok(missingRequiredEvidence.issues.includes('Prepared readFileSync input identity could not be observed.'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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

test('documentation CLEAR CLI custody requires its complete focused selection', () => {
  const context = preparedObserverContext('/tmp');

  const sources = [
    'src/documentation/clear.ts',
    'src/documentation/policy.ts',
    'src/documentation/clear-checkpoint-validator.ts',
    'bin/documentation-clear.ts',
  ];

  const tests = [
    'tests/documentation-clear.test.ts',
    'tests/documentation-transition-proof.test.ts',
    'tests/documentation-clear-boundary.test.ts',
  ];

  const manifest = {
    ...context.manifest,
    sources: sources.map((source) => ({ path: source, sha256: '0'.repeat(64) })),
    tests,
    test_selection: { mode: 'focused-diagnostic', contour: 'bun-doc-clear', sources, tests },
  };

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
});

test('clean-init CLI counters require the exact registered focused contour', () => {
  const base = preparedObserverContext('/tmp');
  const partition = mutationPartitions().find((entry) => entry.name === 'bun-clean-initialization');
  assert.ok(partition?.sources && partition.tests);
  const sources = partition.sources;
  const tests = partition.tests;

  const manifest = {
    ...base.manifest,
    sources: sources.map((file) => ({ path: file, sha256: '0'.repeat(64) })),
    tests,
    test_selection: { mode: 'focused-diagnostic', contour: partition.name, sources, tests },
  };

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
});

test('clean-init CLI collector fences foreign, duplicate and incomplete launches', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'clean-cli-observer-'));
  let passed = false;

  try {
    const base = preparedObserverContext(directory);
    const partition = mutationPartitions().find((entry) => entry.name === 'bun-clean-initialization');
    assert.ok(partition?.sources && partition.tests);
    const sources = partition.sources;
    const tests = partition.tests;

    const manifest = {
      ...base.manifest,
      sources: sources.map((file) => ({ path: file, sha256: '0'.repeat(64) })),
      tests,
      test_selection: { mode: 'focused-diagnostic', contour: partition.name, sources, tests },
    };

    const context = { ...base, manifest };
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
      const entryIndex = originalArgv.indexOf(path.join(base.root, 'bin/clean-init.ts'));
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
        coverage: { [path.join(base.root, 'bin/clean-init.ts')]: {} },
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
      '--config=' + path.join(base.root, 'bunfig.toml'),
      path.join(base.root, 'bin/clean-init.ts'),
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
    const original = readFileSync(helpLaunch, 'utf8');
    const oldEnvironment = process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;

    try {
      process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH = helpLaunch;
      const launch = parseJsonObject(original);

      for (const changed of [
        { ...launch, subject_role: 'foreign' },
        { ...launch, original_argv: [...args, '--extra'] },
        { ...launch, entry: { path: 'bin/run.ts', sha256: '0'.repeat(64) } },
      ]) {
        writeFileSync(helpLaunch, JSON.stringify(changed));
        expect(() => readCliCoverageLaunch(context)).toThrow('Foreign focused CLI subject.');
      }

      writeFileSync(helpLaunch, JSON.stringify({ ...launch, native_options: { ...options, timeout: 1 } }));
      expect(() => readCliCoverageLaunch(context)).toThrow('Clean-init CLI native options differ.');
    } finally {
      writeFileSync(helpLaunch, original);

      if (oldEnvironment === undefined) delete process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;
      else process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH = oldEnvironment;
    }

    expect(() => observer.spawnSync(process.execPath, [...args, '--help'], options)).toThrow(
      'Duplicate focused CLI launch.',
    );
    expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
    observer.spawnSync(process.execPath, args, options);
    const children = observer.finish();
    expect(children.map((row) => row.subject_role)).toEqual(['clean-init-help', 'clean-init-no-mode']);

    const loaded = () =>
      new Set(['tooling/bun-coverage-preload.ts', 'tooling/coverage-cli-child.ts', 'bin/clean-init.ts']);

    const admit = (rows: unknown) => cliCoverageChildMaps(context, rows, process.pid, 0, loaded);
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
      receipt.coverage = { [path.join(base.root, 'bin/run.ts')]: {} };
      const encoded = Buffer.from(JSON.stringify(receipt));
      writeFileSync(receiptPath, encoded);
      help.receipt = { path: help.receipt.path, sha256: sha256(encoded) };
      expect(() => admit(changedCounter)).toThrow('Foreign or unloaded CLI Source counter.');
    } finally {
      writeFileSync(receiptPath, oldReceipt);
    }

    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Retained clean-init CLI observer fixture: ' + directory);
  }
});

test('WorkItem CLI custody rejects a partial selection and unexpected operation before launching', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'work-item-cli-observer-'));
  let passed = false;

  try {
    const base = preparedObserverContext(directory);
    const sources = ['bin/vida-agent.ts', 'bin/work-item.ts'];
    const tests = ['tests/work-item-cli.test.ts'];

    const manifest = {
      ...base.manifest,
      sources: sources.map((file) => ({ path: file, sha256: '0'.repeat(64) })),
      tests,
      test_selection: { mode: 'focused-diagnostic', contour: 'work-item-cli', sources, tests },
    };

    expect(focusedCliCoverage(manifest)).toBe(true);
    expect(focusedCliCoverage({ ...manifest, sources: manifest.sources.slice(1) })).toBe(false);
    expect(focusedCliCoverage({ ...manifest, tests: [...tests, 'tests/unrelated.test.ts'] })).toBe(false);

    const combinedSources = [
      ...sources,
      'src/work-items/catalog.ts',
      'src/work-items/key.ts',
      'src/work-items/store.ts',
    ];

    const combinedTests = [
      ...tests,
      'tests/local-work-item-fixture-custody.test.ts',
      'tests/local-work-item-hardening.test.ts',
      'tests/local-work-item-recovery.test.ts',
      'tests/local-work-item-store.test.ts',
      'tests/work-item-catalog.test.ts',
    ];

    const combined = {
      ...manifest,
      sources: combinedSources.map((file) => ({ path: file, sha256: '0'.repeat(64) })),
      tests: combinedTests,
      test_selection: {
        ...manifest.test_selection,
        contour: 'work-item-source',
        sources: combinedSources,
        tests: combinedTests,
      },
    };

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
    expect(() => observer.spawnSync(process.execPath, [...prefix, '--help'], options)).toThrow(
      'ordinary child dispatch',
    );
    expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
    expect(readdirSync(directory)).toEqual([]);
    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Retained WorkItem CLI observer fixture: ' + directory);
  }
});

test('documentation CLEAR observer collects only its three exact native roles', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'clear-observer-'));
  let passed = false;

  try {
    const base = preparedObserverContext(directory);

    const sources = [
      'src/documentation/clear.ts',
      'src/documentation/policy.ts',
      'src/documentation/clear-checkpoint-validator.ts',
      'bin/documentation-clear.ts',
    ];

    const tests = [
      'tests/documentation-clear.test.ts',
      'tests/documentation-transition-proof.test.ts',
      'tests/documentation-clear-boundary.test.ts',
    ];

    const manifest = {
      ...base.manifest,
      sources: sources.map((source) => ({ path: source, sha256: '0'.repeat(64) })),
      tests,
      test_selection: { mode: 'focused-diagnostic', contour: 'bun-doc-clear', sources, tests },
    };

    const context = { ...base, manifest };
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
    const originalLaunch = readFileSync(baselineLaunch, 'utf8');
    const oldLaunchEnvironment = process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;

    try {
      process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH = baselineLaunch;
      const original = parseJsonObject(originalLaunch);

      for (const changed of [
        { ...original, subject_role: 'documentation-invalid-mode' },
        { ...original, subject_role: 'foreign' },
        { ...original, original_argv: [...args('baseline'), '--extra'] },
        { ...original, original_argv: args('invalid') },
        { ...original, entry: { path: 'bin/run.ts', sha256: '0'.repeat(64) } },
      ]) {
        writeFileSync(baselineLaunch, JSON.stringify(changed));
        expect(() => readCliCoverageLaunch(context)).toThrow('Foreign focused CLI subject.');
      }

      writeFileSync(baselineLaunch, JSON.stringify({ ...original, native_options: { ...options, timeout: 1 } }));
      expect(() => readCliCoverageLaunch(context)).toThrow('CLEAR CLI native options differ.');
    } finally {
      writeFileSync(baselineLaunch, originalLaunch);

      if (oldLaunchEnvironment === undefined) delete process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;
      else process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH = oldLaunchEnvironment;
    }

    expect(() => observer.spawnSync(process.execPath, args('baseline'), options)).toThrow(
      'Duplicate focused CLI launch.',
    );
    expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
    observer.spawnSync(process.execPath, args('invalid'), options);
    expect(matched).toBe(2);
    expect(() => observer.spawnSync(process.execPath, args('invalid'), options)).toThrow(
      'Duplicate focused CLI launch.',
    );
    expect(() => observer.finish()).toThrow('Focused CLI launches were not all observed.');
    observer.spawnSync(process.execPath, [path.join(context.root, 'bin/documentation-clear.ts'), '--help'], options);
    expect(matched).toBe(3);
    expect(observer.finish().map((row) => row.subject_role)).toEqual([
      'documentation-baseline',
      'documentation-invalid-mode',
      'documentation-help',
    ]);
    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Preserved failed CLEAR observer fixture at ' + directory);
  }
});

test('CLI environment binding preserves absent variables and ignores only non-string entries', () => {
  expect(cliCoverageEnvironmentSha256({})).not.toBe(cliCoverageEnvironmentSha256({ NODE_ENV: 'test' }));
  expect(cliCoverageEnvironmentSha256({})).not.toBe(cliCoverageEnvironmentSha256({ TZ: 'Etc/UTC' }));
  expect(cliCoverageEnvironmentSha256({ A: '1', B: '2' })).toBe(cliCoverageEnvironmentSha256({ B: '2', A: '1' }));
  expect(cliCoverageEnvironmentSha256({ A: undefined })).toBe(cliCoverageEnvironmentSha256({}));
});

test('prepared run CLI arming is collector-owned, one-shot and required at finish', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-prepared-arm-'));
  let passed = false;

  try {
    const runSource = { path: 'bin/run.ts', sha256: '0'.repeat(64) };

    const manifest = {
      schema: 'VidaBunCoverageRun/v2',
      run_id: randomUUID(),
      sources: [runSource],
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
      module_inputs: [runSource],
      tool_inputs: ['tooling/bun-coverage-preload.ts'].map((file) => ({
        path: file,
        sha256: sha256(capturedTools.get(file)!),
      })),
    };

    const context: CliCoverageContext = {
      root: path.resolve(packageRoot),
      snapshot: directory,
      directory,
      manifest,
      manifest_sha256: sha256(JSON.stringify(manifest)),
    };

    const fixtureObserver = createFixtureChildObserver(await import('node:child_process'), {
      runId: manifest.run_id,
      parentPid: process.pid,
      fixtureFingerprint: 'a'.repeat(64),
      maxOutputBytes: 1024,
    });

    const composed = createCliCoverageObserver(context, { spawnSync }, fixtureObserver);

    const unrelated = composed.spawnSync(process.execPath, ['-e', 'process.exitCode=0'], {
      encoding: 'utf8',
    });

    expect({ status: unrelated.status, stderr: unrelated.stderr, error: unrelated.error?.message }).toEqual({
      status: 0,
      stderr: '',
      error: undefined,
    });
    expect(unrelated.stdout).toBe('');
    expect(fixtureObserver.finish().launch_count).toBe(1);
    expect(fixtureObserver.finish().complete).toBe(true);
    expect(() => composed.finish()).toThrow('not all observed');
    let selectedLaunches = 0;

    const selectedObserver = createCliCoverageObserver(
      context,
      {
        spawnSync: ((): SpawnSyncReturns<string | Buffer> => {
          selectedLaunches++;

          return { pid: 123, status: 0, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), output: [] };
        }) satisfies ObserverSpawn,
      },
      fixtureObserver,
    );

    expect(() =>
      selectedObserver.spawnSync(
        process.execPath,
        [
          '--no-env-file',
          '--no-install',
          '--config=' + path.join(packageRoot, 'bunfig.toml'),
          path.join(packageRoot, 'bin/run.ts'),
          '--help',
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 4000 },
      ),
    ).toThrow();
    expect(selectedLaunches).toBe(1);
    expect(fixtureObserver.finish().launch_count).toBe(1);
    let forwarded = 0;

    const observer = createCliCoverageObserver(context, {
      spawnSync: ((): SpawnSyncReturns<string | Buffer> => {
        forwarded++;

        return {
          pid: 123,
          status: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          output: [null, Buffer.alloc(0), Buffer.alloc(0)],
        };
      }) satisfies ObserverSpawn,
    });

    const workId = 'mutation-run-' + randomUUID();

    const preparedArgs = [
      path.join(packageRoot, 'bin/run.ts'),
      '--project-root',
      path.join(directory, 'fixture'),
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
      path.join(directory, 'fixture', '.agent', 'work', workId, 'intake.json'),
    ];

    expect(
      observer.spawnSync(process.execPath, preparedArgs, { encoding: 'utf8', windowsHide: true, timeout: 4000 }).status,
    ).toBe(0);
    expect(forwarded).toBe(1);
    observer.armPrepared();
    expect(() => observer.armPrepared()).toThrow('already armed or active');
    expect(() =>
      observer.spawnSync(process.execPath, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 }),
    ).toThrow('foreign command or argv');
    expect(() => observer.finish()).toThrow('not all observed');
    const missing = createCliCoverageObserver(context, { spawnSync });
    expect(() => missing.finish()).toThrow('not all observed');
    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Preserved failed prepared CLI arming controls at ' + directory);
  }
});

test('CLI observer preserves terminal and capture failures before refusing absent receipts', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-failures-'));
  let passed = false;

  try {
    const sourceDigest = { path: sourceFile, sha256: '0'.repeat(64) };

    const manifest = {
      schema: 'VidaBunCoverageRun/v2',
      run_id: randomUUID(),
      sources: [sourceDigest],
      tests: [testFile],
      test_selection: {
        mode: 'focused-diagnostic',
        contour: 'bun-development-controller',
        sources: [sourceFile],
        tests: [testFile],
      },
      source_fingerprint: '1'.repeat(64),
      test_fingerprint: '2'.repeat(64),
      tool_fingerprint: '3'.repeat(64),
      runtime_executable_sha256: executableHash,
      module_inputs: [sourceDigest],
      tool_inputs: [{ path: 'tooling/bun-coverage-preload.ts', sha256: '4'.repeat(64) }],
    };

    const context: CliCoverageContext = {
      root: path.resolve(packageRoot),
      snapshot: path.join(directory, 'snapshot'),
      directory,
      manifest,
      manifest_sha256: sha256(JSON.stringify(manifest)),
    };

    const args = [
      '--no-env-file',
      '--no-install',
      '--config=' + path.join(packageRoot, 'bunfig.toml'),
      path.join(packageRoot, sourceFile),
      'inspect',
    ];

    const options = { encoding: 'utf8', windowsHide: true, timeout: 4000 };

    for (const mode of ['timeout', 'signal', 'null-capture', 'throw', 'missing-receipt', 'native-invalid-utf8']) {
      const evidence = path.join(directory, mode);
      mkdirSync(evidence);

      const child: SpawnSyncReturns<Buffer> = {
        pid: 123,
        status: mode === 'timeout' || mode === 'signal' ? null : 1,
        signal: mode === 'signal' ? 'SIGTERM' : null,
        output: [null, Buffer.alloc(0), Buffer.alloc(0)],
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
      };

      if (mode === 'timeout') Object.assign(child, { error: new Error('synthetic timeout') });

      if (mode === 'null-capture') Reflect.set(child, 'stdout', null);

      const actual = {
        spawnSync: ((...call: unknown[]) => {
          expect(call[1]).toEqual([
            '--preload',
            path.join(context.snapshot, 'tooling/bun-coverage-preload.ts'),
            ...args,
          ]);
          const launchOptions = record(call[2]);
          expect(launchOptions.timeout).toBe(options.timeout);
          expect(launchOptions.encoding).toBe('buffer');
          expect(launchOptions).not.toHaveProperty('shell');

          if (mode === 'throw') throw new Error('synthetic launch failure');

          if (mode === 'native-invalid-utf8')
            return spawnSync(
              process.execPath,
              [
                '--no-env-file',
                '--no-install',
                '-e',
                'process.stdout.write(Buffer.from([255])); process.exitCode = 1;',
              ],
              { encoding: 'buffer', timeout: 1000, maxBuffer: 1024 * 1024 },
            );

          return child;
        }) satisfies ObserverSpawn,
      };

      const observer = createCliCoverageObserver({ ...context, directory: evidence }, actual);
      expect(() => observer.spawnSync(process.execPath, args, options)).toThrow();
      expect(() => observer.finish()).toThrow();
      const ids = readdirSync(path.join(evidence, 'cli'));
      expect(ids).toHaveLength(1);
      const proofDirectory = path.join(evidence, 'cli', ids[0]!);
      const terminal = parseJsonObject(readFileSync(path.join(proofDirectory, 'terminal.json'), 'utf8'));
      expect(terminal).toMatchObject({
        schema: 'VidaBunCoverageCliTerminal/v1',
        parent_pid: process.pid,
        complete: mode === 'missing-receipt' || mode === 'native-invalid-utf8',
        capture_available: mode !== 'throw' && mode !== 'null-capture',
      });

      if (mode !== 'throw') {
        expect(readFileSync(path.join(proofDirectory, 'stdout.log'))).toEqual(
          mode === 'native-invalid-utf8' ? Buffer.from([255]) : Buffer.alloc(0),
        );
        expect(readFileSync(path.join(proofDirectory, 'stderr.log'), 'utf8')).toBe('');
        expect(terminal.exit_code).toBe(mode === 'native-invalid-utf8' ? 1 : child.status);
        expect(terminal.signal).toBe(child.signal);
        expect(terminal.error_observed).toBe(mode === 'timeout');
      }
    }

    let delegated = 0;

    const unchanged: SpawnSyncReturns<string> = {
      pid: 123,
      status: 0,
      signal: null,
      output: [null, 'unchanged', ''],
      stdout: 'unchanged',
      stderr: '',
    };

    const observer = createCliCoverageObserver(context, {
      spawnSync: ((...call: unknown[]) => {
        expect(call).toEqual([process.execPath, ['--version'], options]);
        delegated++;

        return unchanged;
      }) satisfies ObserverSpawn,
    });

    expect(observer.spawnSync(process.execPath, ['--version'], options)).toBe(unchanged);
    expect(delegated).toBe(1);

    for (const extra of [{ env: {} }, { cwd: '/' }, { timeout: 5000 }, { shell: true }, { stdio: 'inherit' }])
      expect(() =>
        createCliCoverageObserver(context, { spawnSync }).spawnSync(process.execPath, args, { ...options, ...extra }),
      ).toThrow();
    passed = true;
  } finally {
    if (passed) rmSync(directory, { recursive: true, force: true });
    else console.error('Preserved failed CLI observer controls at ' + directory);
  }
});

test.skipIf(process.platform === 'win32')(
  'prepared CLI input snapshot failures retain the native result before propagation',
  () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-prepared-snapshot-'));
    let passed = false;
    const nativeKill = Object.getOwnPropertyDescriptor(process, 'kill');
    assert.ok(nativeKill);

    try {
      const beforeDirectory = path.join(directory, 'before');
      mkdirSync(beforeDirectory);
      const beforeContext = preparedObserverContext(beforeDirectory);
      const missingRoot = path.join(directory, 'missing-root');
      const missingArgs = preparedCliArguments(missingRoot, 'mutation-run-' + randomUUID());
      let beforeDelegated = 0;

      const beforeObserver = createCliCoverageObserver(beforeContext, {
        spawnSync: (() => {
          beforeDelegated++;

          return assert.fail('Missing prepared inputs must fail before native dispatch.');
        }) satisfies ObserverSpawn,
      });

      beforeObserver.armPrepared();
      expect(() => beforeObserver.spawnSync(process.execPath, missingArgs, preparedCliOptions(4000))).toThrow(
        'Prepared CLI input snapshot failed before dispatch.',
      );
      expect(beforeDelegated).toBe(0);
      expect(beforeObserver.preparedNativeResult()).toBeUndefined();
      expect(readdirSync(beforeDirectory)).toEqual([]);

      const afterDirectory = path.join(directory, 'after');
      mkdirSync(afterDirectory);
      const afterContext = preparedObserverContext(afterDirectory);
      const fixtureRoot = path.join(directory, 'fixture');
      const workId = 'mutation-run-' + randomUUID();
      seedPreparedFixture(fixtureRoot, workId);

      const nativeResult: SpawnSyncReturns<Buffer<ArrayBuffer>> = {
        pid: 123,
        status: 0,
        signal: null,
        output: [null, Buffer.from('prepared stdout'), Buffer.from('prepared stderr')],
        stdout: Buffer.from('prepared stdout'),
        stderr: Buffer.from('prepared stderr'),
      };

      const afterObserver = createCliCoverageObserver(afterContext, {
        spawnSync: ((): SpawnSyncReturns<string | Buffer> => {
          rmSync(path.join(fixtureRoot, 'selected.txt'));

          return nativeResult;
        }) satisfies ObserverSpawn,
      });

      afterObserver.armPrepared();
      Reflect.set(process, 'kill', (pid: number, signal?: number | NodeJS.Signals) => {
        expect(pid).toBe(-nativeResult.pid);
        expect(signal).toBe(0);
        const error = new Error('Synthetic process group is gone.');
        Reflect.set(error, 'code', 'ESRCH');
        throw error;
      });
      expect(() =>
        afterObserver.spawnSync(process.execPath, preparedCliArguments(fixtureRoot, workId), preparedCliOptions(4000)),
      ).toThrow('Prepared CLI input snapshot failed after native call.');
      expect(afterObserver.preparedNativeResult()).toBe(nativeResult);
      expect(afterObserver.preparedProcessGroupState()).toBe('gone');
      const ids = readdirSync(path.join(afterDirectory, 'cli'));
      expect(ids).toHaveLength(1);
      const proofDirectory = path.join(afterDirectory, 'cli', ids[0]!);
      const terminal = parseJsonObject(readFileSync(path.join(proofDirectory, 'terminal.json'), 'utf8'));
      expect(terminal.prepared_input_error).toBe('Prepared CLI input snapshot failed after native call.');
      expect(terminal.capture_available).toBe(true);
      expect(readFileSync(path.join(proofDirectory, 'stdout.log'))).toEqual(nativeResult.stdout);
      expect(readFileSync(path.join(proofDirectory, 'stderr.log'))).toEqual(nativeResult.stderr);
      passed = true;
    } finally {
      Object.defineProperty(process, 'kill', nativeKill);

      if (passed) rmSync(directory, { recursive: true, force: true });
      else console.error('Preserved failed prepared CLI snapshot controls at ' + directory);
    }
  },
);

// The documentation fixture allows 30 seconds for each of three sequential CLI probes.
const documentationFixtureTimeout = 100_000;

for (const variant of ['controller', 'public', 'toolchain', 'run', 'doc'] as const) {
  test.skipIf(variant === 'run' && process.platform === 'win32')(
    `focused ${variant} CLI counters require native custody and canonical counter validation`,
    () => {
      const entry =
        variant === 'controller'
          ? sourceFile
          : variant === 'doc'
            ? 'bin/documentation-clear.ts'
            : variant === 'toolchain'
              ? 'bin/bun.ts'
              : variant === 'run'
                ? 'bin/run.ts'
                : 'bin/vida-agent.ts';

      const selectedSources =
        variant === 'doc'
          ? [
              'src/documentation/clear.ts',
              'src/documentation/policy.ts',
              'src/documentation/clear-checkpoint-validator.ts',
              entry,
            ]
          : variant === 'public'
            ? ['bin/repair-work-state.ts', 'bin/scope.ts', entry]
            : [entry];

      const selectedTests =
        variant === 'controller'
          ? [testFile]
          : variant === 'doc'
            ? [
                'tests/documentation-clear.test.ts',
                'tests/documentation-transition-proof.test.ts',
                'tests/documentation-clear-boundary.test.ts',
              ]
            : variant === 'toolchain'
              ? ['tests/bun-toolchain.test.ts', 'tests/bun-cache-routing.test.ts']
              : variant === 'run'
                ? ['tests/run-entrypoint.test.ts', 'tests/bun-cache-routing.test.ts']
                : [
                    'tests/scope-help-parity.test.ts',
                    'tests/scoped-source-snapshot.test.ts',
                    'tests/run-entrypoint.test.ts',
                    'tests/automatic-work-absorption.test.ts',
                    'tests/admitted-runtime-canonical-intake.test.ts',
                  ];

      const expectedExit = variant === 'controller' ? 1 : 0;
      const argument = variant === 'controller' ? 'inspect' : variant === 'toolchain' ? '--version' : '--help';

      const expectedOutput =
        variant === 'controller'
          ? {
              status: 'blocked',
              code: 'GAP-DEVELOPMENT-CONTROLLER-001',
              message: 'Required controller option is missing.',
            }
          : variant === 'toolchain'
            ? Bun.version
            : variant === 'run'
              ? {
                  schema: 'VidaAgentCommandResult/v1',
                  status: 'help',
                  command: 'run',
                  syntax: cliCommandContracts.run.syntax,
                  options: runOptionDetails(),
                }
              : { schema: 'VidaAgentCommandResult/v1', status: 'help', commands: ['help'] };

      const subjects: { entry: string; args: string[]; exit: number; output: unknown }[] = [
        { entry, args: [argument], exit: expectedExit, output: expectedOutput },
        ...(variant === 'doc'
          ? [
              { entry, args: [], exit: 1, output: 'documentation CLEAR mode invalid\n' },
              { entry, args: ['--help'], exit: 0, output: cliMetadataResult(['documentation-clear', '--help'], {}) },
            ]
          : []),
        ...(variant === 'run'
          ? [
              { entry, args: [], exit: 0, output: { schema: 'VidaAgentRunResult/v1', status: 'prepared' } },
              { entry, args: [], exit: 0, output: { schema: 'VidaAgentRunResult/v1', status: 'wave_issued' } },
            ]
          : []),
        ...(variant === 'toolchain'
          ? [
              {
                entry,
                args: ['tooling/run-bun-coverage.ts'],
                exit: 1,
                output: 'Execution budget exhausted before child launch.\n',
              },
            ]
          : []),
        ...(variant !== 'public'
          ? []
          : [
              {
                entry: 'bin/scope.ts',
                args: [],
                exit: 1,
                output: {
                  schema: 'VidaAgentCommandResult/v1',
                  status: 'blocked',
                  code: 'GAP-VIDA-SCOPE-001',
                  message: cliCommandContracts.scope.syntax,
                },
              },
              {
                entry: 'bin/repair-work-state.ts',
                args: [],
                exit: 1,
                output: {
                  status: 'blocked',
                  message: 'vida work-state repair: kind, mode or absolute project root missing',
                },
              },
            ]),
      ];

      const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-cli-child-'));
      let passed = false;
      let runFixtureRoot: string | undefined;

      try {
        const runId = randomUUID();

        if (variant === 'doc') {
          const fixture = path.join(os.tmpdir(), 'vida-clear-coverage-' + runId);

          const args = (mode: string) => [
            '--mode',
            mode,
            '--project-root',
            fixture,
            '--repository',
            'creatio-sample-repository',
            '--project',
            'refactoring',
            '--work-id',
            'doc-clear-test',
            '--source-revision',
            'revision-one',
          ];

          subjects[0]!.args = args('baseline');
          subjects[0]!.output = {
            status: 'pass',
            path: '.agent/work/doc-clear-test/documentation-baseline-0001.v1.json',
            sha256: 'a'.repeat(64),
            checkpoint_digest: 'b'.repeat(64),
          };
          subjects[1]!.args = args('invalid');
        }

        const fixtureRoot = path.resolve(root, '..', path.basename(root) + '-prepared-fixture');
        const workId = 'mutation-run-' + runId;
        let runFixture: JsonObject | undefined;

        if (variant === 'run') {
          runFixtureRoot = fixtureRoot;
          const fixtureRelativeToEvidence = path.relative(root, fixtureRoot);
          assert.ok(
            !path.isAbsolute(fixtureRelativeToEvidence) &&
              (fixtureRelativeToEvidence === '..' || fixtureRelativeToEvidence.startsWith('..' + path.sep)),
            'Consumer project fixture must be outside the CLI evidence root.',
          );
          const prepared = subjects[1];
          const issue = subjects[2];
          assert.ok(prepared);
          assert.ok(issue);
          const workspaceId = sha256(Buffer.from('workspace-' + runId));
          const actionId = 'action-' + runId;
          const issueId = 'issue-' + actionId;
          const priorActionId = 'prior-action-' + runId;
          const priorIssueId = 'prior-issue-' + priorActionId;
          const scopeBytes = JSON.stringify({ implementation_paths: ['selected.txt'] });
          const acceptanceBytes = '{}';
          const scopePath = path.join(fixtureRoot, 'scope.json');
          const acceptancePath = path.join(fixtureRoot, 'acceptance.json');
          const request = { action_id: actionId, stage_id: 'research', assignment_index: 0 };
          const priorRequest = { action_id: priorActionId, stage_id: 'research', assignment_index: 1 };

          const initialJournal = {
            schema: 'MastraSessionLedger/v1',
            workspace_id: workspaceId,
            work_id: workId,
            attempt: 1,
            run_id: 'fixture-run-' + runId,
            step_id: 'fixture-step',
            items: [
              { request: priorRequest, issue_id: priorIssueId, observation: null },
              { request, issue_id: null, observation: null },
            ],
          };

          const initialJournalPayload = JSON.stringify(initialJournal);
          const initialJournalDigest = sha256(Buffer.from(initialJournalPayload));

          const finalJournal = {
            ...initialJournal,
            items: initialJournal.items.map((item) => ({ ...item, issue_id: item.issue_id ?? issueId })),
          };

          const finalJournalDigest = sha256(Buffer.from(JSON.stringify(finalJournal)));
          // A lease renewal advances the Journal CAS without changing the prepared payload digest.

          const preparedOutput = {
            schema: 'VidaAgentRunResult/v1',
            status: 'prepared',
            state_version: { revision: 1, digest: initialJournalDigest },
            next_actions: [{ request, action: { mutation_scope: 'none' } }],
            issued_actions: [],
          };

          const admittedIntake = seedPreparedFixture(fixtureRoot, workId);
          prepared.output = preparedOutput;
          issue.output = {
            schema: 'VidaAgentRunResult/v1',
            status: 'wave_issued',
            state_version: { revision: 3, digest: finalJournalDigest },
            next_actions: [],
            issued_actions: [
              { request: priorRequest, issue_id: priorIssueId },
              { request, issue_id: issueId },
            ],
          };
          runFixture = {
            workspaceId,
            actionId,
            issueId,
            scopePath,
            acceptancePath,
            admittedIntakePath: admittedIntake.admittedIntakePath,
            admittedIntakeBytes: admittedIntake.admittedIntakeBytes,
            admittedIntakeSha256: sha256(Buffer.from(admittedIntake.admittedIntakeBytes)),
            scopeBytes,
            acceptanceBytes,
            request,
            initialJournal,
            initialJournalPayload,
            initialJournalDigest,
            finalJournal,
            finalJournalDigest,
            preparedOutput,
            scopeSha256: sha256(Buffer.from(scopeBytes)),
            acceptanceSha256: sha256(Buffer.from(acceptanceBytes)),
            issuedOutput: record(issue.output),
          };
          prepared.args = [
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
          issue.args = [
            ...prepared.args.slice(0, 22),
            '--expected-revision',
            '2',
            '--expected-digest',
            initialJournalDigest,
            '--issue-wave',
            'true',
          ];
        }

        const snapshotRelative = `coverage/bun-unified/runs/${runId}/snapshot`;
        const snapshot = path.join(root, snapshotRelative);
        const directory = path.join(root, 'processes');

        const hostModuleSource = [
          'import { Database } from "bun:sqlite";',
          'import { lstatSync } from "node:fs";',
          'import path from "node:path";',
          'export function openHostStateDatabase(root, relative) {',
          '  const file=path.resolve(root,relative); const db=new Database(file);',
          '  db.query("PRAGMA database_list").all();',
          '  lstatSync(file,{bigint:true}); lstatSync(file,{bigint:true});',
          '  return db;',
          '}',
        ].join('\n');

        const rawModuleSource = [
          'import { lstatSync } from "node:fs";',
          'export function workspaceDatabaseFileIdentity(database) {',
          '  const main=database.query("PRAGMA database_list").all().find((row)=>row.name==="main");',
          '  if (!main || typeof main.file!=="string") return null;',
          '  const stat=lstatSync(main.file,{bigint:true}); return {dev:String(stat.dev),ino:String(stat.ino)};',
          '}',
        ].join('\n');

        const sourceText =
          variant === 'controller'
            ? [
                'export function hit() { return 7; }',
                'if (import.meta.main) {',
                '  try { throw new Error("Required controller option is missing."); }',
                '  catch (error) {',
                '    console.error(JSON.stringify({status:"blocked",code:"GAP-DEVELOPMENT-CONTROLLER-001",message:error.message}));',
                '    process.exitCode = 1;',
                '  }',
                '}',
              ].join('\n')
            : variant === 'toolchain'
              ? [
                  'export function hit() { return 7; }',
                  'if (import.meta.main) {',
                  '  if (process.argv[2] === "tooling/run-bun-coverage.ts") {',
                  '    if (process.env.VIDA_PINNED_COMMAND_BUDGET_MS !== "4000" || process.env.VIDA_PINNED_COMMAND_DEADLINE_MS !== "1") throw new Error("Wrong clock witness startup environment");',
                  '    console.error("Execution budget exhausted before child launch."); process.exitCode = 1;',
                  '  } else console.log(Bun.version);',
                  '}',
                ].join('\n')
              : variant === 'doc'
                ? [
                    'import "../src/documentation/clear.ts";',
                    'import "../src/documentation/policy.ts";',
                    'import "../src/documentation/clear-checkpoint-validator.ts";',
                    'import { cliMetadataResult } from "./cli-metadata.ts";',
                    'export function hit() { return 7; }',
                    'if (import.meta.main) {',
                    '  if (process.argv[2] === "--help") console.log(JSON.stringify(cliMetadataResult(["documentation-clear", "--help"], {})));',
                    '  else if (process.argv[3] === "invalid") { console.error("documentation CLEAR mode invalid"); process.exitCode = 1; }',
                    `  else console.log(${JSON.stringify(JSON.stringify(subjects[0]!.output))});`,
                    '}',
                  ].join('\n')
                : variant === 'run'
                  ? [
                      'import { help } from "./cli-metadata.ts";',
                      'import { openSync, readSync, closeSync, readFileSync, writeFileSync } from "node:fs";',
                      'import { Database } from "bun:sqlite";',
                      'import { createHash } from "node:crypto";',
                      'import path from "node:path";',
                      `const fixture=${JSON.stringify(runFixture ?? {})};`,
                      'export function hit() { return 7; }',
                      'function read(file) { if(file.endsWith("selected.txt")) { const fd=openSync(file,"r"); const chunks=[]; const buffer=Buffer.alloc(65536); try { while(true) { const n=readSync(fd,buffer,0,buffer.length,null); if(!n)break; chunks.push(Buffer.from(buffer.subarray(0,n))); } return Buffer.concat(chunks); } finally { closeSync(fd); } } return readFileSync(file); }',
                      'function digest(value) { return createHash("sha256").update(value).digest("hex"); }',
                      'function seedDatabase(root) {',
                      '  writeFileSync(path.join(root,fixture.admittedIntakePath),fixture.admittedIntakeBytes);',
                      '  const db=new Database(path.join(root,".agent/host-state.sqlite"));',
                      '  db.exec("CREATE TABLE agent_host_state (workspace_id TEXT, kind TEXT, id TEXT, revision INTEGER, payload TEXT, digest TEXT, raw_payload_bytes BLOB)");',
                      '  db.exec("CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT, work_id TEXT, attempt INTEGER, revision INTEGER, payload TEXT, digest TEXT, raw_payload_bytes BLOB)");',
                      '  const putState=db.prepare("INSERT INTO agent_host_state VALUES (?,?,?,?,?,?,?)");',
                      '  const putJournal=db.prepare("INSERT INTO agent_host_mastra_session_ledger VALUES (?,?,?,?,?,?,?)");',
                      '  const work={schema:"WorkState/v1",workspace_id:fixture.workspaceId,revision:1,binding:{lifecycle_work_id:fixture.initialJournal.work_id,work_source_revision:"a".repeat(64),scope_contract_digest:fixture.scopeSha256,acceptance_manifest_digest:fixture.acceptanceSha256},contracts:{scope:{path:path.relative(root,fixture.scopePath),sha256:fixture.scopeSha256},acceptance:{path:path.relative(root,fixture.acceptancePath),sha256:fixture.acceptanceSha256}},lease:{ticket_id:"ticket-"+fixture.actionId,thread_id:"thread-"+fixture.actionId,generation:1},execution:{run_id:fixture.initialJournal.run_id},artifacts:[{artifact_id:"local-session-intake",schema:"VidaLocalSessionIntake/v1",path:fixture.admittedIntakePath,sha256:fixture.admittedIntakeSha256}]};',
                      '  const claimId="claim-"+fixture.actionId; const secondClaimId="claim-secondary-"+fixture.actionId;',
                      '  const ledger={schema:"CoordinationLedger/v1",workspace_id:fixture.workspaceId,revision:1,tickets:[{ticket_id:work.lease.ticket_id,work_id:fixture.initialJournal.work_id,thread_id:work.lease.thread_id,generation:1,status:"active",claim_ids:[claimId,secondClaimId]}],claims:[{claim_id:claimId,ticket_id:work.lease.ticket_id,work_id:fixture.initialJournal.work_id,thread_id:work.lease.thread_id,generation:1,status:"active"},{claim_id:secondClaimId,ticket_id:work.lease.ticket_id,work_id:fixture.initialJournal.work_id,thread_id:work.lease.thread_id,generation:1,status:"active"}]};',
                      '  for (const [kind,id,value] of [["work",fixture.initialJournal.work_id,work],["ledger","shared",ledger]]) { const payload=JSON.stringify(value); putState.run(fixture.workspaceId,kind,id,1,payload,digest(payload),Buffer.from(payload)); }',
                      '  putJournal.run(fixture.workspaceId,fixture.initialJournal.work_id,1,2,fixture.initialJournalPayload,fixture.initialJournalDigest,Buffer.from(fixture.initialJournalPayload));',
                      '  db.close();',
                      '}',
                      'async function hostRead(root,workId) {',
                      '  const { openHostStateDatabase }=await import("../src/host-state.ts");',
                      '  const db=openHostStateDatabase(root,".agent/host-state.sqlite");',
                      '  const work=db.query("SELECT workspace_id,kind,id,revision,payload,digest,raw_payload_bytes FROM agent_host_state WHERE workspace_id = ? AND kind = ? AND id = ?").get(fixture.workspaceId,"work",workId);',
                      '  const ledger=db.query("SELECT workspace_id,kind,id,revision,payload,digest,raw_payload_bytes FROM agent_host_state WHERE workspace_id = ? AND kind = ? AND id = ?").get(fixture.workspaceId,"ledger","shared");',
                      '  const journal=db.query("SELECT workspace_id,work_id,attempt,revision,payload,digest,raw_payload_bytes FROM agent_host_mastra_session_ledger WHERE workspace_id = ? AND work_id = ? AND attempt = ?").get(fixture.workspaceId,workId,1);',
                      '  const other=openHostStateDatabase(root,".agent/host-state.sqlite"); other.close();',
                      '  const changed=db.query("UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?").run(3,JSON.stringify(fixture.finalJournal),fixture.finalJournalDigest,fixture.workspaceId,workId,1,2,fixture.initialJournalDigest);',
                      '  db.close(); return {work,ledger,journal,changed};',
                      '}',
                      'if (import.meta.main) {',
                      '  if (process.argv.includes("--issue-wave")) {',
                      '    await import("./workspace-database-cli.ts");',
                      '    if(fixture.preparedOutput.next_actions.some((row)=>row.action.mutation_scope==="repository_source")) await import("../src/orchestration/local-work-admission.ts");',
                      '    const root=process.argv[process.argv.indexOf("--project-root")+1]; const workId=process.argv[process.argv.indexOf("--work-id")+1];',
                      '    read(path.join(root,"agent-runtime.config.v1.yaml")); read(path.join(root,".agent/runtime-initialization.v1.json"));',
                      '    const intake=JSON.parse(read(path.join(root,".agent/work",workId,"local-session-intake.v1.json")).toString()); read(path.join(root,"selected.txt"));',
                      '    const state=await hostRead(root,workId); if(state.changed.changes!==1) throw new Error("Synthetic journal compare-and-swap failed");',
                      '    console.log(JSON.stringify(fixture.issuedOutput));',
                      '  } else if (!process.argv.includes("--intake")) console.log(JSON.stringify(help()));',
                      '  else {',
                      '    await import("./workspace-database-cli.ts"); await import("../src/orchestration/local-work-admission.ts");',
                      '    const root=process.argv[process.argv.indexOf("--project-root")+1];',
                      '    seedDatabase(root);',
                      '    const config=path.join(root,"agent-runtime.config.v1.yaml");',
                      '    for(let i=0;i<7;i++)closeSync(openSync(config,"r"));',
                      '    read(config); read(path.join(root,".agent/runtime-initialization.v1.json"));',
                      '    const intake=JSON.parse(read(process.argv[process.argv.indexOf("--intake")+1]).toString());',
                      '    const scope=JSON.parse(read(path.join(root,intake.scope_path)).toString());',
                      '    read(path.join(root,intake.acceptance_path)); read(path.join(root,scope.implementation_paths[0]));',
                      '    console.log(JSON.stringify(fixture.preparedOutput));',
                      '  }',
                      '}',
                    ].join('\n')
                  : 'export function hit() { return 7; }\nif (import.meta.main) console.log(' +
                    JSON.stringify(JSON.stringify(expectedOutput)) +
                    ');\n';

        const inputs = new Map(capturedTools);

        // bun-coverage-preload.ts imports isRecord from src/contracts/forward-controller-values.ts (since 6ab67d100);
        // the static coverageToolInputs list does not include it, so the snapshot child cannot resolve it
        inputs.set(
          'src/contracts/forward-controller-values.ts',
          readFileSync(path.join(packageRoot, 'src/contracts/forward-controller-values.ts')),
        );

        // Staged coverage tooling (bun-coverage-preload.ts, coverage-cli-prepared-inputs.ts,
        // coverage-cli-child-boundary.ts) imports isStringValue/isObjectValue from
        // src/contracts/predicate-primitives.ts (since 109408bcd Track-A wave 1); the static
        // coverageToolInputs list does not include it, so the snapshot child cannot resolve it.
        inputs.set(
          'src/contracts/predicate-primitives.ts',
          readFileSync(path.join(packageRoot, 'src/contracts/predicate-primitives.ts')),
        );

        for (const file of ['bin/cli-metadata.ts', 'bin/reconcile-cli-contracts.ts'])
          inputs.set(file, readFileSync(path.join(packageRoot, file)));

        if (variant === 'run') {
          assert.ok(runFixture);
          inputs.set('src/host-state.ts', Buffer.from(hostModuleSource));
          inputs.set('src/config/workspace-database-raw.ts', Buffer.from(rawModuleSource));
        }

        if (variant === 'run')
          inputs.set(
            'bin/cli-metadata.ts',
            Buffer.from(
              [
                'import { runOptionDetails } from "./run-cli-options.ts";',
                'import { cliCommandContracts } from "./cli-command-contracts.ts";',
                'export function cliMetadataResult() { throw new Error("unused in run fixture"); }',
                'export function help() { return {schema:"VidaAgentCommandResult/v1",status:"help",command:"run",syntax:cliCommandContracts.run.syntax,options:runOptionDetails()}; }',
              ].join('\n'),
            ),
          );

        if (variant === 'run') {
          inputs.set('bin/workspace-database-cli.ts', Buffer.from('export const inert = true;\n'));
          inputs.set('src/orchestration/local-work-admission.ts', Buffer.from('export const inert = true;\n'));
        }

        for (const selected of selectedSources) {
          const subject = subjects.find((row) => row.entry === selected);
          assert.ok(subject || variant === 'doc');
          inputs.set(
            selected,
            Buffer.from(
              selected === entry
                ? sourceText
                : 'export function hit() { return 7; }\nif (import.meta.main) { console.error(' +
                    JSON.stringify(JSON.stringify(subject?.output)) +
                    '); process.exitCode = 1; }\n',
            ),
          );
        }

        for (const selected of selectedTests.slice(1))
          inputs.set(
            selected,
            Buffer.from(
              'import {test,expect} from "bun:test"; test("assigned inert file",()=>expect(true).toBe(true));\n',
            ),
          );
        inputs.set(
          selectedTests[0]!,
          Buffer.from(
            [
              'import { expect, test } from "bun:test";',
              'import { spawnSync } from "node:child_process";',
              ...(variant === 'run'
                ? [
                    'import { readdirSync, readFileSync, writeFileSync } from "node:fs";',
                    'import path from "node:path";',
                    'import { createHash } from "node:crypto";',
                  ]
                : []),
              `import { hit } from "../${entry}";`,
              'test("native denial", () => {',
              '  expect(hit()).toBe(7);',
              ...subjects.flatMap((subject, index) => [
                ...(variant === 'run' && index === 1
                  ? ['  spawnSync.armPrepared();']
                  : variant === 'run' && index === 2
                    ? ['  spawnSync.armIssue();']
                    : []),
                `  const child${index} = spawnSync(process.execPath, ${JSON.stringify([
                  ...(variant === 'doc' || (variant === 'run' && (index === 1 || index === 2))
                    ? []
                    : ['--no-env-file', '--no-install', '--config=' + path.join(root, 'bunfig.toml')]),
                  path.join(root, subject.entry),
                  ...subject.args,
                ])}, ${variant === 'doc' ? '{encoding:"utf8",timeout:30000,cwd:' + JSON.stringify(root) + '}' : '{encoding:"utf8",windowsHide:true,timeout:4000' + (variant === 'run' && (index === 1 || index === 2) ? ',cwd:' + JSON.stringify(root) + ',killSignal:"SIGKILL",detached:true,env:{...process.env,VIDA_PINNED_COMMAND_BUDGET_MS:"4000",VIDA_PINNED_COMMAND_DEADLINE_MS:String(Date.now()+4000)}' : variant === 'toolchain' && subject.exit === 1 ? ',env:{...process.env,VIDA_PINNED_COMMAND_BUDGET_MS:"4000",VIDA_PINNED_COMMAND_DEADLINE_MS:"1"}' : '') + '}'});`,
                `  expect(child${index}.error).toBeUndefined(); expect(child${index}.signal).toBeNull(); expect(child${index}.status).toBe(${subject.exit});`,
                `  expect(child${index}.${subject.exit === 1 ? 'stdout' : 'stderr'}).toBe("");`,
                variant === 'toolchain' || (variant === 'doc' && subject.exit === 1)
                  ? `  expect(child${index}.${subject.exit === 0 ? 'stdout' : 'stderr'}).toBe(${JSON.stringify(subject.exit === 0 ? Bun.version + '\n' : subject.output)});`
                  : `  expect(JSON.parse(child${index}.${subject.exit === 1 ? 'stderr' : 'stdout'})).toEqual(${JSON.stringify(subject.output)});`,
              ]),
              ...(variant === 'run'
                ? [
                    `  const proofRoot = ${JSON.stringify(directory)};`,
                    '  const first = readdirSync(path.join(proofRoot,"cli")).map(id => path.join(proofRoot,"cli",id,"launch.json")).find(file => JSON.parse(readFileSync(file,"utf8")).subject_role === "run-help");',
                    '  expect(first).toBeDefined(); const original=readFileSync(first); const launch=JSON.parse(original.toString("utf8"));',
                    '  const baseEnv={...process.env,VIDA_BUN_COVERAGE_CLI_LAUNCH:first}; const envRows=Object.entries(baseEnv).filter(([,value])=>typeof value==="string").sort(([left],[right])=>left.localeCompare(right)); expect(createHash("sha256").update(JSON.stringify(envRows)).digest("hex")).toBe(launch.environment_sha256);',
                    '  const runChild = (file, extra={}) => spawnSync(process.execPath,launch.effective_argv,{cwd:launch.cwd,encoding:"utf8",windowsHide:true,timeout:4000,env:{...process.env,VIDA_BUN_COVERAGE_CLI_LAUNCH:file,...extra}});',
                    '  const forged=runChild(path.join(proofRoot,"cli","00000000-0000-4000-8000-000000000000","launch.json"));',
                    '  expect(forged.status).toBe(1); expect(forged.stderr).toContain("CLI proof is not a bounded regular owned file");',
                    '  const mismatched=runChild(first,{VIDA_TEST_CHILD_ENV_OVERRIDE:"foreign"});',
                    '  expect(mismatched.status).toBe(1); expect(mismatched.stderr).toContain("AssertionError");',
                    '  try { writeFileSync(first,JSON.stringify({...launch,run_id:"stale-run"})); const stale=runChild(first); expect(stale.status).toBe(1); expect(stale.stderr).toContain("AssertionError"); } finally { writeFileSync(first,original); }',
                  ]
                : []),
              '});',
            ].join('\n'),
          ),
        );

        for (const [file, bytes] of inputs) {
          for (const base of [root, snapshot]) {
            const target = path.join(base, file);
            mkdirSync(path.dirname(target), { recursive: true });
            writeFileSync(target, bytes);
          }
        }

        writeFileSync(path.join(root, 'bunfig.toml'), '[test]\n');
        symlinkSync(
          path.join(packageRoot, 'node_modules'),
          path.join(root, 'node_modules'),
          process.platform === 'win32' ? 'junction' : 'dir',
        );

        const digests = (files: readonly string[]) =>
          files.map((file) => {
            const bytes = inputs.get(file);
            assert.ok(bytes);

            return { path: file, sha256: sha256(bytes) };
          });

        const sources = digests(selectedSources);
        const tests = selectedTests;
        const testInputs = digests(tests);

        const toolInputs = digests([
          ...coverageToolInputs,
          'src/contracts/forward-controller-values.ts',
          'src/contracts/predicate-primitives.ts',
          'bin/cli-metadata.ts',
          'bin/reconcile-cli-contracts.ts',
          ...(variant === 'run'
            ? [
                'bin/workspace-database-cli.ts',
                'src/orchestration/local-work-admission.ts',
                'src/host-state.ts',
                'src/config/workspace-database-raw.ts',
              ]
            : []),
        ]);

        const moduleInputs = capturedModuleInputs({ sources, test_inputs: testInputs, tool_inputs: toolInputs });

        if (variant === 'run') {
          assert.ok(moduleInputs.some((input) => input.path === 'src/host-state.ts'));
          assert.ok(moduleInputs.some((input) => input.path === 'src/config/workspace-database-raw.ts'));
        }

        const instrumentedSources = sources.map((source) => {
          const bytes = inputs.get(source.path)!;
          const instrumented = instrumentSource(path.join(root, source.path), bytes.toString('utf8'));
          const artifactPath = '__coverage_instrumented__/' + source.path;
          mkdirSync(path.dirname(path.join(snapshot, artifactPath)), { recursive: true });
          writeFileSync(path.join(snapshot, artifactPath), instrumented.code);

          return {
            row: {
              path: source.path,
              source_sha256: source.sha256,
              artifact_path: artifactPath,
              artifact_sha256: sha256(instrumented.code),
            },
            fileCoverage: instrumented.fileCoverage,
          };
        });

        const sourceMaps = Object.fromEntries(
          instrumentedSources.map(({ row, fileCoverage }) => [path.join(root, row.path), fileCoverage]),
        );

        const argv = [
          'test',
          '--parallel=1',
          '--no-isolate',
          '--preload',
          path.join(snapshot, 'tooling/bun-coverage-preload.ts'),
          ...tests.map((file) => './' + file),
        ];

        const manifest = {
          schema: 'VidaBunCoverageRun/v2',
          run_id: runId,
          snapshot_directory: snapshotRelative,
          source_fingerprint: sha256(JSON.stringify(sources)),
          test_fingerprint: sha256(JSON.stringify(testInputs)),
          tool_fingerprint: sha256(JSON.stringify(toolInputs)),
          runtime_executable_sha256: executableHash,
          sources,
          tests,
          test_inputs: testInputs,
          tool_inputs: toolInputs,
          module_inputs: moduleInputs,
          test_selection: {
            mode: 'focused-diagnostic',
            contour:
              variant === 'controller'
                ? 'bun-development-controller'
                : variant === 'doc'
                  ? 'bun-doc-clear'
                  : variant === 'toolchain'
                    ? 'bun-cli-toolchain'
                    : variant === 'run'
                      ? 'bun-cli-run'
                      : 'bun-cli-public-entrypoints',
            sources: selectedSources,
            tests,
          },
          active_argv: argv,
          execution_scope: { qualification: 'isolated-cli-protocol-only' },
          instrumented_sources: instrumentedSources.map(({ row }) => row),
          source_maps: sourceMaps,
        };

        const manifestPath = path.join(root, 'manifest.json');

        const childEnvironment: NodeJS.ProcessEnv = {
          ...process.env,
          BUN_OPTIONS: '',
          VIDA_BUN_COVERAGE_ROOT: root,
          VIDA_BUN_COVERAGE_MANIFEST: manifestPath,
          VIDA_BUN_COVERAGE_REPORT_DIRECTORY: directory,
          VIDA_BUN_COVERAGE_SNAPSHOT_DIRECTORY: snapshot,
          VIDA_BUN_COVERAGE_RUN_ID: runId,
          VIDA_BUN_COVERAGE_SOURCE_FINGERPRINT: manifest.source_fingerprint,
          VIDA_BUN_COVERAGE_TEST_FINGERPRINT: manifest.test_fingerprint,
          VIDA_BUN_COVERAGE_TOOL_FINGERPRINT: manifest.tool_fingerprint,
          VIDA_BUN_COVERAGE_TEST_SELECTION_MODE: manifest.test_selection.mode,
          VIDA_BUN_COVERAGE_ACTIVE_ARGV: JSON.stringify(argv),
          VIDA_BUN_COVERAGE_SHARD_ID: 'bun-test',
        };

        if (variant === 'run') Object.assign(childEnvironment, { BUN_TEST_WORKER_ID: '1', JEST_WORKER_ID: '1' });

        if (variant === 'run')
          Object.assign(manifest.execution_scope, {
            serial_environment_sha256: coverageEnvironmentSha256(childEnvironment),
          });
        const manifestBytes = Buffer.from(JSON.stringify(manifest));
        expect(focusedCliCoverage(manifest)).toBe(true);
        expect(focusedControllerCliCoverage(manifest)).toBe(variant === 'controller');
        writeFileSync(manifestPath, manifestBytes);

        const result = spawnSync(process.execPath, argv, {
          cwd: root,
          encoding: 'utf8',
          timeout: variant === 'doc' ? documentationFixtureTimeout : 4000,
          maxBuffer: 1024 * 1024,
          env: childEnvironment,
        });

        writeFileSync(path.join(root, 'child.stdout.log'), result.stdout ?? '');
        writeFileSync(path.join(root, 'child.stderr.log'), result.stderr ?? '');
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toContain(
          variant === 'controller'
            ? 'Ran 1 test across 1 file.'
            : variant === 'doc'
              ? 'Ran 3 tests across 3 files.'
              : variant === 'toolchain' || variant === 'run'
                ? 'Ran 2 tests across 2 files.'
                : 'Ran 5 tests across 5 files.',
        );
        const reportFiles = readdirSync(directory).filter((file) => file.endsWith('.json'));
        expect(reportFiles).toHaveLength(1);
        const report = parseJsonObject(readFileSync(path.join(directory, reportFiles[0]!), 'utf8'));

        if (variant === 'run') expect(report.environment_sha256).toBe(coverageEnvironmentSha256(childEnvironment));
        expect(report.pid).toBe(result.pid);

        for (const testInput of testInputs) expect(report.loaded_inputs).toContainEqual(testInput);

        const context: CliCoverageContext = {
          root,
          snapshot,
          directory,
          manifest,
          manifest_sha256: sha256(manifestBytes),
        };

        const expectedInputs = new Map(manifest.module_inputs.map((row) => [row.path, row.sha256]));

        const validateLoaded: Parameters<typeof cliCoverageChildMaps>[4] = (rows) => {
          const loaded = new Set<string>();

          for (const value of rows) {
            const row = record(value);
            const file = z.string().parse(row.path);
            assert.equal(row.sha256, expectedInputs.get(file));
            assert.ok(!loaded.has(file));
            loaded.add(file);
          }

          return loaded;
        };

        const admit = (ctx: CliCoverageContext, raw: unknown, exitCode = 0) =>
          cliCoverageChildMaps(ctx, raw, result.pid, exitCode, validateLoaded);

        const maps = admit(context, report.cli_children);
        expect(maps).toHaveLength(subjects.length);
        const merged = mergeCoverageShardCounters(sourceMaps, [record(report.coverage), ...maps]);
        const parent = record(record(report.coverage)[path.join(root, entry)]);
        const parentStatements = record(parent.s);
        const mergedStatements = merged[path.join(root, entry)]!.s;
        expect(Object.entries(parentStatements).some(([key, count]) => count === 0 && mergedStatements[key]! > 0)).toBe(
          true,
        );
        const children = records(report.cli_children);
        const child = children[0]!;

        if (variant === 'run')
          for (const row of children) {
            const launch = parseJsonObject(
              readFileSync(path.join(directory, stringValue(record(row.launch).path)), 'utf8'),
            );

            const receipt = parseJsonObject(
              readFileSync(path.join(directory, stringValue(record(row.receipt).path)), 'utf8'),
            );

            expect(receipt.environment_sha256).toBe(launch.environment_sha256);
            expect(receipt.manifest_sha256).toBe(context.manifest_sha256);
          }

        if (variant === 'doc')
          for (const row of children) {
            const receipt = parseJsonObject(
              readFileSync(path.join(directory, stringValue(record(row.receipt).path)), 'utf8'),
            );

            for (const source of sources) expect(receipt.loaded_inputs).toContainEqual(source);
            expect(Object.keys(record(receipt.coverage))).toEqual([path.join(root, entry)]);
          }

        const siblings = children.slice(1);

        const childReceipt = parseJsonObject(
          readFileSync(path.join(directory, stringValue(record(child.receipt).path)), 'utf8'),
        );

        expect(childReceipt.loaded_inputs).not.toContainEqual(testInputs[0]);
        expect(childReceipt).not.toHaveProperty('assigned_tests');
        expect(() => admit(context, report.cli_children, 1)).toThrow();
        expect(() => admit(context, undefined)).toThrow();
        expect(() => admit(context, [])).toThrow();
        expect(() => admit(context, [child, child])).toThrow();

        if (subjects.length > 1) {
          for (const length of variant === 'public' || variant === 'run' || variant === 'doc' ? [1, 2, 4] : [1, 3])
            expect(() =>
              admit(
                context,
                Array.from({ length }, (_, index) => children[index % children.length]),
              ),
            ).toThrow();

          if (variant === 'public')
            expect(() => admit(context, [child, child, children[2]])).toThrow('Duplicate focused CLI');
        }

        for (const [key, value] of Object.entries({
          parent_pid: result.pid + 1,
          pid: result.pid,
          exit_code: expectedExit === 1 ? 0 : 1,
          signal: 'SIGTERM',
          error_observed: true,
          complete: false,
          id: '../escape',
        })) {
          expect(() => admit(context, [{ ...child, [key]: value }, ...siblings]), key).toThrow();
        }

        for (const selection of [
          { ...manifest, schema: 'VidaBunCoverageRun/v3' },
          { ...manifest, test_selection: { ...manifest.test_selection, mode: 'full-current-test-set' } },
          { ...manifest, test_selection: { ...manifest.test_selection, contour: 'foreign' } },
          { ...manifest, test_selection: { ...manifest.test_selection, sources: [] } },
          { ...manifest, tests: [] },
        ]) {
          const unselected = { ...context, manifest: selection };
          expect(focusedCliCoverage(selection)).toBe(false);
          expect(focusedControllerCliCoverage(selection)).toBe(false);
          expect(admit(unselected, undefined)).toEqual([]);
          expect(() => admit(unselected, report.cli_children)).toThrow();
        }

        const proofFiles = ['launch.json', 'receipt.json', 'terminal.json', 'stdout.log', 'stderr.log'];

        const negative = (
          label: string,
          mutate: (ctx: CliCoverageContext, row: JsonObject) => void,
          checkCounters = false,
          subjectIndex = 0,
          expectedError?: string,
        ) => {
          const negativeDirectory = path.join(root, 'negative', label);
          const copyContext = { ...context, directory: negativeDirectory };
          const row = structuredClone(children[subjectIndex]!);

          for (const original of children) {
            const targetDirectory = path.join(negativeDirectory, 'cli', stringValue(original.id));
            mkdirSync(targetDirectory, { recursive: true });

            for (const file of proofFiles)
              copyFileSync(
                path.join(directory, 'cli', stringValue(original.id), file),
                path.join(targetDirectory, file),
              );
          }

          mutate(copyContext, row);
          expect(() => {
            const maps = admit(
              copyContext,
              children.map((original, index) => (index === subjectIndex ? row : original)),
            );

            if (checkCounters) mergeCoverageShardCounters(sourceMaps, maps);
          }, label).toThrow(expectedError);
        };

        const rewrite = (
          ctx: CliCoverageContext,
          row: JsonObject,
          key: string,
          change: (proof: JsonObject) => void,
        ) => {
          const ref = record(row[key]);
          const file = path.join(ctx.directory, stringValue(ref.path));
          const proof = parseJsonObject(readFileSync(file, 'utf8'));
          change(proof);
          const bytes = Buffer.from(JSON.stringify(proof));
          writeFileSync(file, bytes);
          ref.sha256 = sha256(bytes);
        };

        const rewriteWorkState = (ctx: CliCoverageContext, row: JsonObject, change: (work: JsonObject) => void) =>
          rewrite(ctx, row, 'receipt', (proof) => {
            const sql = record(proof.consumed_sql);
            const operations = records(sql.operations);

            const workRead = operations.find((operation) => {
              const bindings = operation.arguments;

              return (
                operation.method === 'Statement.get' &&
                Array.isArray(bindings) &&
                bindings[1] === 'work' &&
                bindings[2] === workId &&
                /\bfrom agent_host_state\b/iu.test(stringValue(operation.sql))
              );
            });

            assert.ok(workRead);
            const workRow = record(workRead.result);
            const rawBytes = record(workRow.raw_payload_bytes);
            const payloadId = numberValue(rawBytes.ref);
            const oldPayload = stringValue(workRow.payload);
            const decoded = parseJsonObject(oldPayload);
            change(decoded);
            const bytes = Buffer.from(JSON.stringify(decoded));

            const payload = records(sql.payloads).find((candidate) => candidate.payload_id === payloadId);

            assert.ok(payload);
            payload.byte_length = bytes.length;
            payload.base64 = bytes.toString('base64');

            for (const operation of operations) {
              const results = Array.isArray(operation.result)
                ? jsonValues(operation.result)
                : operation.result === null || operation.result === undefined
                  ? []
                  : [operation.result];

              for (const value of results) {
                if (!isJsonObject(value)) continue;
                const resultRow = value;

                if (!Object.hasOwn(resultRow, 'raw_payload_bytes')) continue;
                const resultBytes = record(resultRow.raw_payload_bytes);

                if (resultBytes.ref !== payloadId || resultRow.payload !== oldPayload) continue;
                resultRow.payload = bytes.toString('utf8');
                resultRow.digest = sha256(bytes);
                resultBytes.byte_length = bytes.length;
              }
            }
          });

        const rewriteWorkArtifact = (
          ctx: CliCoverageContext,
          row: JsonObject,
          change: (artifact: JsonObject) => void,
        ) =>
          rewriteWorkState(ctx, row, (work) => {
            const artifacts = records(work.artifacts);
            const intakeArtifact = artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');
            assert.ok(intakeArtifact);
            change(intakeArtifact);
          });

        if (variant === 'run') {
          const preparedChild = children.find((row) => row.subject_role === 'run-admission-prepared');
          const issueChildIndex = children.findIndex((row) => row.subject_role === 'run-issue-wave');
          assert.ok(preparedChild);
          assert.ok(issueChildIndex >= 0);

          const preparedReceipt = parseJsonObject(
            readFileSync(path.join(directory, stringValue(record(preparedChild.receipt).path)), 'utf8'),
          );

          const issueChild = children[issueChildIndex]!;

          const issueReceipt = parseJsonObject(
            readFileSync(path.join(directory, stringValue(record(issueChild.receipt).path)), 'utf8'),
          );

          const issueInputs = record(issueReceipt.consumed_inputs);

          const issueIntakeStream = records(issueInputs.streams).find((stream) => stream.role === 'intake');

          assert.ok(issueIntakeStream);
          expect(issueIntakeStream.path).toBe(path.join(fixtureRoot, stringValue(runFixture!.admittedIntakePath)));
          expect(issueIntakeStream.sha256).toBe(runFixture!.admittedIntakeSha256);

          const issueLaunch = parseJsonObject(
            readFileSync(path.join(directory, stringValue(record(issueChild.launch).path)), 'utf8'),
          );

          const preparedBinding = record(issueLaunch.prepared);
          const issueTargets = records(preparedBinding.issue_targets);
          const issueIntakeTarget = issueTargets.find((target) => target.role === 'intake');
          assert.ok(issueIntakeTarget);
          expect(issueIntakeTarget.path).toBe(issueIntakeStream.path);
          const origin = record(issueIntakeTarget.origin);

          const preparedIntakeStream = records(record(preparedReceipt.consumed_inputs).streams).find(
            (stream) => stream.role === 'intake',
          );

          assert.ok(preparedIntakeStream);
          expect(origin.path).toBe(preparedIntakeStream.path);
          expect(origin.sha256).toBe(preparedIntakeStream.sha256);
          expect(issueIntakeStream.sha256).not.toBe(preparedIntakeStream.sha256);
          const evidence = record(preparedReceipt.consumed_inputs);
          const streams = records(evidence.streams);
          const operations = records(evidence.operations);
          expect(streams).toHaveLength(6);
          expect(operations).toHaveLength(7);
          expect(preparedReceipt.pinned_budget_ms).toBe('4000');
          expect(preparedReceipt.pinned_deadline_ms).toBe(
            parseJsonObject(readFileSync(path.join(directory, stringValue(record(preparedChild.launch).path)), 'utf8'))
              .deadline_ms,
          );

          for (const stream of streams) {
            const streamOperations = operations.filter((operation) => operation.stream_id === stream.id);

            if (stream.read_method === 'readFileSync' || stream.read_method === 'readFileDescriptorBoundedSync') {
              expect(streamOperations).toHaveLength(1);
              expect(streamOperations[0]!.read_method).toBe(stream.read_method);
              expect(streamOperations[0]!.bytes_read).toBe(stream.bytes);

              if (stream.read_method === 'readFileSync') expect(streamOperations[0]!.eof).toBe(true);
              else {
                expect(streamOperations[0]!.eof).toBe(false);
                expect(streamOperations[0]!.complete_result).toBe(true);
              }
            } else {
              expect(stream.read_method).toBe('readSync');
              expect(streamOperations.filter((operation) => numberValue(operation.bytes_read) > 0)).toHaveLength(1);
              expect(
                streamOperations.filter(
                  (operation) => numberValue(operation.bytes_read) === 0 && operation.eof === true,
                ),
              ).toHaveLength(1);
            }
          }

          const runtimeConfigStream = streams.find((stream) => stream.role === 'runtime-config');
          assert.ok(runtimeConfigStream);
          expect(operations.filter((operation) => operation.stream_id === runtimeConfigStream.id)).toHaveLength(1);
          expect(
            operations.every(
              (operation) =>
                operation.requested_position === null || operation.requested_position === operation.file_position,
            ),
          ).toBe(true);
          const operationPayloads = records(evidence.payloads);
          expect(operationPayloads).toHaveLength(6);
          const unread = records(evidence.opens_without_observed_reads);
          expect(unread).toHaveLength(7);
          expect(unread.every((row) => row.closed === true)).toBe(true);
          const unreadIds = new Set(unread.map((row) => row.id));
          expect(operations.some((row) => unreadIds.has(row.stream_id))).toBe(false);

          negative(
            'issue-target-cannot-fall-back-to-original-intake',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                const prepared = record(proof.prepared);
                const targets = records(prepared.issue_targets);
                const intake = targets.find((target) => target.role === 'intake');
                assert.ok(intake);
                const preparedArgv = stringArraySchema.parse(prepared.argv);
                const intakeIndex = preparedArgv.indexOf('--intake');
                intake.path = preparedArgv[intakeIndex + 1];
              }),
            false,
            issueChildIndex,
            'Prepared issue targets differ from the checked work binding.',
          );
          negative(
            'issue-work-artifact-path-must-match-consumed-canonical-intake',
            (ctx, row) =>
              rewriteWorkArtifact(ctx, row, (artifact) => {
                artifact.path = '.agent/work/' + workId + '/intake.json';
              }),
            false,
            issueChildIndex,
            'Work local-session-intake artifact differs from the observed issue input.',
          );
          negative(
            'issue-work-artifact-digest-must-match-consumed-canonical-intake',
            (ctx, row) =>
              rewriteWorkArtifact(ctx, row, (artifact) => {
                artifact.sha256 = 'f'.repeat(64);
              }),
            false,
            issueChildIndex,
            'Work local-session-intake artifact differs from the observed issue input.',
          );
          negative(
            'issue-work-source-revision-must-match-argv',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const binding = record(work.binding);
                binding.work_source_revision = 'b'.repeat(64);
              }),
            false,
            issueChildIndex,
            'Work source revision differs from argv',
          );
          negative(
            'issue-work-scope-contract-path-must-be-project-relative',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const contracts = record(work.contracts);
                const scope = record(contracts.scope);
                scope.path = '../scope.json';
              }),
            false,
            issueChildIndex,
            'Work scope contract path escapes the project root',
          );
          negative(
            'issue-work-scope-contract-path-must-not-be-absolute',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const contracts = record(work.contracts);
                const scope = record(contracts.scope);
                scope.path = '/scope.json';
              }),
            false,
            issueChildIndex,
            'Work scope contract path must be relative to the project root',
          );
          negative(
            'issue-work-scope-contract-digest-must-match-captured-input',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const contracts = record(work.contracts);
                const scope = record(contracts.scope);
                scope.sha256 = 'b'.repeat(64);
              }),
            false,
            issueChildIndex,
            'Work scope contract does not match one parent-preparation metadata row',
          );
          negative(
            'issue-work-scope-binding-must-match-captured-contract',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const binding = record(work.binding);
                binding.scope_contract_digest = 'b'.repeat(64);
              }),
            false,
            issueChildIndex,
            'Work scope binding differs from its captured contract',
          );
          negative(
            'issue-work-acceptance-contract-path-must-stay-within-project-root',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const contracts = record(work.contracts);
                const acceptance = record(contracts.acceptance);
                acceptance.path = '../acceptance.json';
              }),
            false,
            issueChildIndex,
            'Work acceptance contract path escapes the project root',
          );
          negative(
            'issue-work-acceptance-contract-digest-must-match-captured-input',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const contracts = record(work.contracts);
                const acceptance = record(contracts.acceptance);
                acceptance.sha256 = 'b'.repeat(64);
              }),
            false,
            issueChildIndex,
            'Work acceptance contract does not match one parent-preparation metadata row',
          );
          negative(
            'issue-work-acceptance-binding-must-match-captured-contract',
            (ctx, row) =>
              rewriteWorkState(ctx, row, (work) => {
                const binding = record(work.binding);
                binding.acceptance_manifest_digest = 'b'.repeat(64);
              }),
            false,
            issueChildIndex,
            'Work acceptance binding differs from its captured contract',
          );
          negative(
            'issue-delete-returning-is-not-a-work-read',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const operations = records(record(proof.consumed_sql).operations);

                const workRead = operations.find((operation) => {
                  const bindings = z.array(jsonValueSchema).safeParse(operation.arguments);

                  return (
                    operation.method === 'Statement.get' &&
                    bindings.success &&
                    bindings.data[1] === 'work' &&
                    /\bfrom agent_host_state\b/iu.test(stringValue(operation.sql))
                  );
                });

                assert.ok(workRead);
                workRead.sql =
                  'DELETE FROM agent_host_state WHERE workspace_id = ? AND kind = ? AND id = ? RETURNING workspace_id,kind,id,revision,payload,digest,raw_payload_bytes';
              }),
            false,
            issueChildIndex,
            'no exact Work read row observed',
          );
          negative(
            'issue-duplicate-ledger-claim-cannot-hide-a-missing-claim',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const sql = record(proof.consumed_sql);
                const operations = records(sql.operations);

                const ledgerRead = operations.find((operation) => {
                  const bindings = z.array(jsonValueSchema).safeParse(operation.arguments);

                  return (
                    operation.method === 'Statement.get' &&
                    bindings.success &&
                    bindings.data[1] === 'ledger' &&
                    /\bfrom agent_host_state\b/iu.test(stringValue(operation.sql))
                  );
                });

                assert.ok(ledgerRead);
                const ledgerRow = record(ledgerRead.result);
                const ledgerPayload = parseJsonObject(stringValue(ledgerRow.payload));
                const claims = records(ledgerPayload.claims);
                assert.equal(claims.length, 2);
                const first = record(claims[0]);
                const second = record(claims[1]);
                assert.notEqual(first.claim_id, second.claim_id);
                ledgerPayload.claims = [first, { ...first }];

                const bytes = Buffer.from(JSON.stringify(ledgerPayload));
                const payloads = records(sql.payloads);
                const payloadId = payloads.length + 1;
                payloads.push({ payload_id: payloadId, byte_length: bytes.length, base64: bytes.toString('base64') });
                ledgerRow.payload = bytes.toString('utf8');
                ledgerRow.digest = sha256(bytes);
                ledgerRow.raw_payload_bytes = { type: 'blob', ref: payloadId, byte_length: bytes.length };
              }),
            false,
            issueChildIndex,
            'current ticket claim does not join exactly one active ledger row',
          );
          negative(
            'issue-work-read-from-unwitnessed-same-file-connection',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const sql = record(proof.consumed_sql);
                const connections = records(sql.connections);
                const operations = records(sql.operations);
                const witnessed = record(connections[0]);
                const foreignId = 'unwitnessed-same-file-connection';
                connections.push({ connection_id: foreignId, file_identity: witnessed.file_identity });

                for (const operation of operations)
                  if (
                    operation.method === 'Statement.get' &&
                    /\bfrom agent_host_state\b/iu.test(stringValue(operation.sql))
                  )
                    operation.connection_id = foreignId;
              }),
            false,
            issueChildIndex,
            'no exact Work read row observed',
          );
          negative(
            'issue-journal-cas-on-different-host-connection',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const sql = record(proof.consumed_sql);
                const host = records(sql.host_opens);
                const operations = records(sql.operations);

                const cas = operations.find(
                  (operation) =>
                    operation.method === 'Statement.run' &&
                    stringValue(operation.sql).startsWith('UPDATE agent_host_mastra_session_ledger'),
                );

                assert.ok(cas);
                cas.connection_id = host[1]!.connection_id;
              }),
            false,
            issueChildIndex,
            'Journal CAS changed connection from its initial Host Journal read',
          );
          negative(
            'issue-output-must-match-new-journal-issue',
            (ctx, row) => {
              const stdout = record(row.stdout);
              const outputPath = path.join(ctx.directory, stringValue(stdout.path));
              const output = parseJsonObject(readFileSync(outputPath, 'utf8'));
              const issued = records(output.issued_actions);
              const newest = issued.at(-1);
              assert.ok(newest);
              newest.issue_id = 'unrelated-prior-issue';
              const bytes = Buffer.from(JSON.stringify(output));
              writeFileSync(outputPath, bytes);
              stdout.sha256 = sha256(bytes);
              stdout.bytes = bytes.length;
              rewrite(ctx, row, 'terminal', (proof) => {
                proof.stdout = row.stdout;
              });
            },
            false,
            issueChildIndex,
            'CLI issue differs from final Journal payload',
          );

          negative(
            'run-prepared-read-position-discontinuous',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const receiptEvidence = record(proof.consumed_inputs);
                const reads = records(receiptEvidence.operations);
                reads.find((operation) => numberValue(operation.bytes_read) > 0)!.file_position = 1;
              }),
            false,
            1,
            'Prepared CLI read position is discontinuous.',
          );
          negative(
            'run-prepared-read-requested-position',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const reads = records(record(proof.consumed_inputs).operations);
                reads[0]!.requested_position = numberValue(reads[0]!.file_position) + 1;
              }),
            false,
            1,
            'Prepared CLI requested read position is inconsistent.',
          );
          negative(
            'run-prepared-read-byte-count',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const receiptEvidence = record(proof.consumed_inputs);
                const reads = records(receiptEvidence.operations);
                const operation = reads.find((candidate) => numberValue(candidate.bytes_read) > 0)!;
                operation.bytes_read = numberValue(operation.bytes_read) - 1;
              }),
            false,
            1,
            'Prepared CLI read byte count differs from its payload.',
          );
          negative(
            'run-prepared-read-payload-path',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const receiptEvidence = record(proof.consumed_inputs);
                const payloads = records(receiptEvidence.payloads);
                const reads = records(receiptEvidence.operations);
                const operation = reads.find((candidate) => numberValue(candidate.bytes_read) > 0)!;
                operation.payload_id = payloads.find((payload) => payload.id !== operation.payload_id)!.id;
              }),
            false,
            1,
            'Prepared CLI read payload differs from its input path.',
          );
          negative(
            'run-prepared-wrong-in-root-role-path',
            (ctx, row) => {
              const wrongPath = path.join(fixtureRoot, 'selected.txt');
              rewrite(ctx, row, 'terminal', (proof) => {
                for (const key of ['parent_inputs_before', 'parent_inputs_after']) {
                  const parentInputs = records(proof[key]);
                  const runtimeConfig = parentInputs.find((input) => input.role === 'runtime-config');
                  assert.ok(runtimeConfig);
                  runtimeConfig.path = wrongPath;
                  runtimeConfig.realpath = wrongPath;
                }
              });
              rewrite(ctx, row, 'receipt', (proof) => {
                const receiptEvidence = record(proof.consumed_inputs);

                for (const stream of records(receiptEvidence.streams))
                  if (stream.role === 'runtime-config') stream.path = wrongPath;

                for (const payload of records(receiptEvidence.payloads))
                  if (payload.path === path.join(fixtureRoot, 'agent-runtime.config.v1.yaml')) payload.path = wrongPath;

                for (const operation of records(receiptEvidence.operations))
                  if (operation.role === 'runtime-config') operation.path = wrongPath;
              });
            },
            false,
            1,
            'Prepared CLI runtime-config path differs from its fixed role.',
          );
          negative(
            'run-prepared-read-missing-scope-role',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const receiptEvidence = record(proof.consumed_inputs);
                const allStreams = records(receiptEvidence.streams);

                const removedPayloadIds = new Set(
                  allStreams
                    .filter((stream) => stream.role === 'scope')
                    .flatMap((stream) => stringArraySchema.parse(stream.payload_ids)),
                );

                receiptEvidence.streams = allStreams.filter((stream) => stream.role !== 'scope');
                const allOperations = records(receiptEvidence.operations);
                const operations = allOperations.filter((operation) => operation.role !== 'scope');
                operations.forEach((operation, index) => {
                  operation.sequence = index + 1;
                });
                receiptEvidence.operations = operations;
                const payloads = records(receiptEvidence.payloads);
                const keptPayloads = payloads.filter((payload) => !removedPayloadIds.has(stringValue(payload.id)));
                receiptEvidence.payloads = keptPayloads;
                const limits = record(receiptEvidence.limits);
                limits.operations = operations.length;
                limits.unique_bytes = keptPayloads.reduce(
                  (total, payload) => total + Buffer.from(stringValue(payload.bytes), 'base64').length,
                  0,
                );
              }),
            false,
            1,
            'Prepared CLI consumed input role is missing.',
          );

          for (const state of ['present', 'unknown', 'missing'] as const)
            negative(
              'run-prepared-group-' + state,
              (ctx, row) => {
                if (state === 'missing') delete row.process_group_state;
                else row.process_group_state = state;
                rewrite(ctx, row, 'terminal', (proof) => {
                  if (state === 'missing') delete proof.process_group_state;
                  else proof.process_group_state = state;
                });
              },
              false,
              1,
              'Prepared CLI owned process group is not gone.',
            );
          negative(
            'run-prepared-clock-receipt-mismatch',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                const nativeOptions = record(proof.native_options);
                nativeOptions.timeout = 5000;
                proof.budget_ms = '5000';
                proof.deadline_ms = String(Number(stringValue(proof.deadline_ms)) + 1000);
              }),
            false,
            1,
            'Prepared CLI budget differs from native child observation.',
          );
          negative(
            'run-prepared-deadline-receipt-mismatch',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                proof.deadline_ms = String(Number(stringValue(proof.deadline_ms)) + 1000);
              }),
            false,
            1,
            'Prepared CLI deadline differs from native child observation.',
          );
          negative(
            'run-prepared-clock-limit',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                const nativeOptions = record(proof.native_options);
                nativeOptions.timeout = 60_001;
                proof.budget_ms = '60001';
                proof.deadline_ms = String(Number(stringValue(proof.deadline_ms)) + 56_001);
              }),
            false,
            1,
            'Prepared CLI timeout exceeds its bounded native contract.',
          );
          negative(
            'run-prepared-distinct-id-duplicate-subject',
            (ctx, row) => {
              const duplicate = structuredClone(child);
              const id = randomUUID();
              const targetDirectory = path.join(ctx.directory, 'cli', id);
              mkdirSync(targetDirectory, { recursive: true });
              const sourceLaunchPath = path.join(ctx.directory, stringValue(record(child.launch).path));
              const launch = parseJsonObject(readFileSync(sourceLaunchPath, 'utf8'));
              launch.id = id;
              const bytes = Buffer.from(JSON.stringify(launch));
              const launchPath = path.join(targetDirectory, 'launch.json');
              writeFileSync(launchPath, bytes);
              duplicate.id = id;
              duplicate.launch = { path: 'cli/' + id + '/launch.json', sha256: sha256(bytes) };
              Object.assign(row, duplicate);
            },
            false,
            1,
            'Duplicate focused CLI subject.',
          );
        }

        for (const [key, value] of Object.entries({
          run_id: randomUUID(),
          parent_pid: result.pid + 1,
          pid: result.pid,
          exit_code: expectedExit === 1 ? 0 : 1,
          manifest_sha256: '0'.repeat(64),
          runtime_executable_sha256: '0'.repeat(64),
          source_fingerprint: '0'.repeat(64),
          test_fingerprint: '0'.repeat(64),
          tool_fingerprint: '0'.repeat(64),
          module_inputs: [],
          environment_sha256: '0'.repeat(64),
          argv: [],
          exec_argv: [],
          external_module_inputs: [{}],
          loaded_inputs: [],
          coverage: {},
        }))
          negative('receipt-' + key, (ctx, row) =>
            rewrite(ctx, row, 'receipt', (proof) => {
              proof[key] = value;
            }),
          );

        for (const [key, value] of Object.entries({
          original_argv: [],
          effective_argv: [],
          cwd: '/',
          entry: {},
          preload: {},
          manifest_sha256: '0'.repeat(64),
          environment_sha256: '0'.repeat(64),
        }))
          negative('launch-' + key, (ctx, row) =>
            rewrite(ctx, row, 'launch', (proof) => {
              proof[key] = value;
            }),
          );
        negative('capture-unavailable', (ctx, row) =>
          rewrite(ctx, row, 'terminal', (proof) => {
            proof.capture_available = false;
          }),
        );

        for (const counter of ['missing', 'negative', 'unsafe'])
          negative(
            'counter-' + counter,
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const file = record(record(proof.coverage)[path.join(root, entry)]);
                const statements = record(file.s);
                const key = Object.keys(statements)[0]!;

                if (counter === 'missing') delete statements[key];
                else statements[key] = counter === 'negative' ? -1 : Number.MAX_SAFE_INTEGER + 1;
              }),
            true,
          );
        negative('missing-output', (ctx, row) =>
          rmSync(path.join(ctx.directory, stringValue(record(row.stderr).path))),
        );
        negative('changed-output', (ctx, row) =>
          writeFileSync(path.join(ctx.directory, stringValue(record(row.stderr).path)), '{}'),
        );

        if (variant === 'doc') {
          negative(
            'documentation-missing-entry-counter',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                delete record(proof.coverage)[path.join(root, entry)];
              }),
            false,
            0,
            'Foreign or unloaded CLI Source counter.',
          );
          negative(
            'documentation-extra-source-counter',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                const maps = record(proof.coverage);
                maps[path.join(root, selectedSources[0]!)] = maps[path.join(root, entry)];
              }),
            false,
            0,
            'Foreign or unloaded CLI Source counter.',
          );

          const replaceOutput = (
            ctx: CliCoverageContext,
            row: JsonObject,
            stream: 'stdout' | 'stderr',
            bytes: Buffer,
          ) => {
            const reference = record(row[stream]);
            writeFileSync(path.join(ctx.directory, stringValue(reference.path)), bytes);
            row[stream] = { ...reference, sha256: sha256(bytes), bytes: bytes.length };
            rewrite(ctx, row, 'terminal', (proof) => {
              proof[stream] = row[stream];
            });
          };

          for (const [key, value] of Object.entries({
            status: 'blocked',
            path: 'foreign',
            sha256: 'invalid',
            checkpoint_digest: 'invalid',
          }))
            negative(
              'documentation-baseline-' + key,
              (ctx, row) => {
                const output = parseJsonObject(
                  readFileSync(path.join(ctx.directory, stringValue(record(row.stdout).path)), 'utf8'),
                );

                output[key] = value;
                replaceOutput(ctx, row, 'stdout', Buffer.from(JSON.stringify(output) + '\n'));
              },
              false,
              0,
              String(value),
            );
          negative(
            'documentation-baseline-extra-field',
            (ctx, row) => {
              const output = parseJsonObject(
                readFileSync(path.join(ctx.directory, stringValue(record(row.stdout).path)), 'utf8'),
              );

              output.foreign = true;
              replaceOutput(ctx, row, 'stdout', Buffer.from(JSON.stringify(output) + '\n'));
            },
            false,
            0,
            'foreign',
          );
          negative(
            'documentation-baseline-stderr',
            (ctx, row) => replaceOutput(ctx, row, 'stderr', Buffer.from('foreign\n')),
            false,
            0,
          );

          for (const [key, value] of Object.entries({
            command: 'foreign',
            syntax: 'foreign',
            options: [],
            status: 'blocked',
            schema: 'foreign',
          }))
            negative(
              'documentation-help-' + key,
              (ctx, row) => {
                const output = parseJsonObject(
                  readFileSync(path.join(ctx.directory, stringValue(record(row.stdout).path)), 'utf8'),
                );

                output[key] = value;
                replaceOutput(ctx, row, 'stdout', Buffer.from(JSON.stringify(output) + '\n'));
              },
              false,
              2,
            );
          negative(
            'documentation-help-stderr',
            (ctx, row) => replaceOutput(ctx, row, 'stderr', Buffer.from('foreign\n')),
            false,
            2,
          );
          negative(
            'documentation-help-missing-metadata',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                proof.loaded_inputs = records(proof.loaded_inputs).filter(
                  (input) => input.path !== 'bin/cli-metadata.ts',
                );
              }),
            false,
            2,
            'Documentation help metadata module was not loaded: bin/cli-metadata.ts',
          );
          negative(
            'documentation-help-foreign-argv',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                proof.original_argv = [...subjects[2]!.args, '--extra'];
              }),
            false,
            2,
            'Foreign focused CLI subject.',
          );

          negative(
            'documentation-invalid-stdout',
            (ctx, row) => replaceOutput(ctx, row, 'stdout', Buffer.from('foreign\n')),
            false,
            1,
          );
          negative(
            'documentation-invalid-stderr',
            (ctx, row) => replaceOutput(ctx, row, 'stderr', Buffer.from('documentation CLEAR mode invalid extra\n')),
            false,
            1,
          );
          negative(
            'documentation-swapped-role',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                proof.subject_role = 'documentation-invalid-mode';
              }),
            false,
            0,
            'Foreign focused CLI subject.',
          );
          negative(
            'documentation-invalid-foreign-argv',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                proof.original_argv = [...subjects[1]!.args, '--extra'];
              }),
            false,
            1,
            'Foreign focused CLI subject.',
          );
        }

        if (variant === 'run') {
          for (const [key, value] of Object.entries({
            command: 'scope',
            syntax: 'foreign',
            options: [],
            status: 'blocked',
            schema: 'foreign',
          }))
            negative('run-help-' + key, (ctx, row) => {
              const reference = record(row.stdout);
              const file = path.join(ctx.directory, stringValue(reference.path));
              const output = parseJsonObject(readFileSync(file, 'utf8'));
              output[key] = value;
              const bytes = Buffer.from(JSON.stringify(output));
              writeFileSync(file, bytes);
              row.stdout = { ...reference, sha256: sha256(bytes), bytes: bytes.length };
              rewrite(ctx, row, 'terminal', (proof) => {
                proof.stdout = row.stdout;
              });
            });
          negative(
            'run-prepared-parent-input-drift',
            (ctx, row) =>
              rewrite(ctx, row, 'terminal', (proof) => {
                const inputs = records(proof.parent_inputs_after);
                inputs[0] = { ...inputs[0], sha256: '0'.repeat(64) };
              }),
            false,
            1,
          );
          negative(
            'run-prepared-role-foreign-argv',
            (ctx, row) =>
              rewrite(ctx, row, 'launch', (proof) => {
                proof.original_argv = ['--help'];
              }),
            false,
            1,
          );
          negative(
            'run-metadata-unloaded',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                assert.ok(Array.isArray(proof.loaded_inputs));
                proof.loaded_inputs = proof.loaded_inputs.filter(
                  (input) => record(input).path !== 'bin/cli-metadata.ts',
                );
              }),
            false,
            0,
            'Run help metadata module was not loaded: bin/cli-metadata.ts',
          );
          negative(
            'run-operation-loaded',
            (ctx, row) =>
              rewrite(ctx, row, 'receipt', (proof) => {
                assert.ok(Array.isArray(proof.loaded_inputs));

                const operation = manifest.module_inputs.find(
                  (input) => input.path === 'bin/workspace-database-cli.ts',
                );

                assert.ok(operation);
                const loadedInputs = records(proof.loaded_inputs);
                proof.loaded_inputs = [...loadedInputs, operation];
              }),
            false,
            0,
            'Run help loaded operation-only runtime modules.',
          );
        }

        if (variant === 'toolchain') {
          negative(
            'duplicate-clock-profile',
            (ctx, row) => {
              const clock = children[1]!;

              const clockLaunch = parseJsonObject(
                readFileSync(path.join(ctx.directory, stringValue(record(clock.launch).path)), 'utf8'),
              );

              const clockReceipt = parseJsonObject(
                readFileSync(path.join(ctx.directory, stringValue(record(clock.receipt).path)), 'utf8'),
              );

              row.exit_code = 1;
              row.subject_role = clock.subject_role;
              rewrite(ctx, row, 'launch', (proof) => {
                for (const key of ['subject_role', 'original_argv', 'effective_argv', 'environment_sha256'])
                  proof[key] = clockLaunch[key];
              });
              rewrite(ctx, row, 'receipt', (proof) => {
                proof.exit_code = 1;
                proof.subject_role = clock.subject_role;

                for (const key of ['argv', 'exec_argv', 'environment_sha256']) proof[key] = clockReceipt[key];
              });

              for (const [key, bytes] of [
                ['stdout', Buffer.alloc(0)],
                ['stderr', Buffer.from('Execution budget exhausted before child launch.\n')],
              ] as const) {
                const ref = record(row[key]);
                writeFileSync(path.join(ctx.directory, stringValue(ref.path)), bytes);
                ref.sha256 = sha256(bytes);
                ref.bytes = bytes.length;
              }

              rewrite(ctx, row, 'terminal', (proof) => {
                proof.exit_code = 1;
                proof.subject_role = clock.subject_role;
                proof.stdout = row.stdout;
                proof.stderr = row.stderr;
              });
            },
            false,
            0,
            'Duplicate focused CLI subject.',
          );
          negative('noncanonical-version-line', (ctx, row) => {
            const ref = record(row.stdout);
            const bytes = Buffer.from(Bun.version + '\nextra\n');
            writeFileSync(path.join(ctx.directory, stringValue(ref.path)), bytes);
            ref.sha256 = sha256(bytes);
            ref.bytes = bytes.length;
            rewrite(ctx, row, 'terminal', (proof) => {
              proof.stdout = ref;
            });
          });
          negative(
            'noncanonical-clock-denial',
            (ctx, row) => {
              const ref = record(row.stderr);
              const bytes = Buffer.from('Wrong rejection.\n');
              writeFileSync(path.join(ctx.directory, stringValue(ref.path)), bytes);
              ref.sha256 = sha256(bytes);
              ref.bytes = bytes.length;
              rewrite(ctx, row, 'terminal', (proof) => {
                proof.stderr = ref;
              });
            },
            false,
            1,
          );

          const clockArguments = [
            '--no-env-file',
            '--no-install',
            '--config=' + path.join(root, 'bunfig.toml'),
            path.join(root, entry),
            'tooling/run-bun-coverage.ts',
          ];

          for (const deadline of [undefined, '2']) {
            const observer = createCliCoverageObserver(context, {
              spawnSync: () => assert.fail('Wrong environment launched'),
            });

            expect(() =>
              observer.spawnSync(process.execPath, clockArguments, {
                encoding: 'utf8',
                windowsHide: true,
                timeout: 4000,
                env: {
                  ...process.env,
                  VIDA_PINNED_COMMAND_BUDGET_MS: '4000',
                  VIDA_PINNED_COMMAND_DEADLINE_MS: deadline,
                },
              }),
            ).toThrow('exact scenario environment');
          }

          const withoutPin = {
            ...context,
            manifest: { ...manifest, tool_inputs: manifest.tool_inputs.filter((item) => item.path !== '.bun-version') },
          };

          expect(() => admit(withoutPin, report.cli_children)).toThrow('Captured Bun pin is missing.');
        }

        const originalReceipt = path.join(directory, stringValue(record(child.receipt).path));

        if (process.platform === 'win32') {
          const linkedProofRoot = path.join(root, 'negative', 'junction');
          mkdirSync(linkedProofRoot, { recursive: true });
          symlinkSync(path.join(directory, 'cli'), path.join(linkedProofRoot, 'cli'), 'junction');
          expect(() => admit({ ...context, directory: linkedProofRoot }, report.cli_children)).toThrow();
        } else {
          negative('symlink', (ctx, row) => {
            const target = path.join(ctx.directory, stringValue(record(row.receipt).path));
            rmSync(target);
            symlinkSync(originalReceipt, target, 'file');
          });
        }

        negative('hardlink', (ctx, row) => {
          const target = path.join(ctx.directory, stringValue(record(row.receipt).path));
          rmSync(target);
          linkSync(originalReceipt, target);
        });
        negative('oversized', (ctx, row) =>
          writeFileSync(
            path.join(ctx.directory, stringValue(record(row.receipt).path)),
            Buffer.alloc(4 * 1024 * 1024 + 1),
          ),
        );
        passed = true;
      } finally {
        if (passed) {
          rmSync(root, { recursive: true, force: true });

          if (runFixtureRoot) rmSync(runFixtureRoot, { recursive: true, force: true });
        } else {
          console.error(
            'Preserved failed CLI coverage protocol fixture at ' +
              root +
              (runFixtureRoot ? ' and consumer fixture at ' + runFixtureRoot : ''),
          );
        }
      }
    },
    variant === 'doc' ? documentationFixtureTimeout + 20_000 : undefined,
  );
}
