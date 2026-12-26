import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  capturedModuleInputs,
  coverageEnvironmentSha256,
  coverageToolInputs,
  instrumentSource,
  sha256,
} from '../../tooling/bun-coverage-evidence.ts';
import { planCoverageShards } from '../../tooling/coverage-shard-plan.ts';

import { coverageAssignmentPlanSha256 } from '../../tooling/coverage-shard-evidence.ts';
import { linkCoverageDependencies } from './coverage-fixture.ts';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const capturedTools = new Map(coverageToolInputs.map((file) => [file, readFileSync(path.join(packageRoot, file))]));

export function preloadInputs() {
  return new Map(capturedTools);
}

export function withPreload(prefix: string, check: (root: string) => void) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-preload-' + prefix + '-'));

  try {
    check(root);
  } catch (error) {
    console.error('Preserved failed preload fixture at ' + root);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
}

export function capture(
  root: string,
  inputs: ReturnType<typeof preloadInputs>,
  sourceFiles: string[],
  tests: string[],
) {
  const runId = randomUUID();
  const snapshotRelative = `coverage/bun-unified/runs/${runId}/snapshot`;
  const snapshot = path.join(root, snapshotRelative);

  for (const [file, bytes] of inputs) {
    for (const directory of [root, snapshot]) {
      const target = path.join(directory, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
  }

  writeFileSync(path.join(root, 'bunfig.toml'), '[test]\n');
  linkCoverageDependencies(root, packageRoot);

  const digests = (files: readonly string[]) =>
    files.map((file) => {
      const bytes = inputs.get(file);

      if (!bytes) throw new Error('Missing owned lifecycle input: ' + file);

      return { path: file, sha256: sha256(bytes) };
    });

  const sources = digests(sourceFiles);
  const testInputs = digests(tests);
  const toolInputs = digests(coverageToolInputs);
  const manifestPath = path.join(root, 'manifest.json');

  const instrumentedSources = sources.map(({ path: sourcePath, sha256: sourceHash }) => {
    const sourceText = inputs.get(sourcePath)!.toString('utf8');
    const instrumented = instrumentSource(path.join(root, sourcePath), sourceText);
    const artifactPath = `__coverage_instrumented__/${sourcePath}`;
    const artifactBytes = Buffer.from(instrumented.code);
    const target = path.join(snapshot, artifactPath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, artifactBytes);

    return {
      row: {
        path: sourcePath,
        source_sha256: sourceHash,
        artifact_path: artifactPath,
        artifact_sha256: sha256(artifactBytes),
      },
      fileCoverage: instrumented.fileCoverage,
    };
  });

  const base = {
    run_id: runId,
    snapshot_directory: snapshotRelative,
    source_fingerprint: sha256(JSON.stringify(sources)),
    test_fingerprint: sha256(JSON.stringify(testInputs)),
    tool_fingerprint: sha256(JSON.stringify(toolInputs)),
    runtime_executable_sha256: sha256(readFileSync(process.execPath)),
    sources,
    tests,
    test_inputs: testInputs,
    tool_inputs: toolInputs,
    module_inputs: capturedModuleInputs({ sources, test_inputs: testInputs, tool_inputs: toolInputs }),
    instrumented_sources: instrumentedSources.map(({ row }) => row),
    source_maps: Object.fromEntries(
      instrumentedSources.map(({ row, fileCoverage }) => [path.join(root, row.path), fileCoverage]),
    ),
  };

  return { base, snapshot, manifestPath, runDirectory: path.dirname(snapshot) };
}

type Capture = ReturnType<typeof capture>;

type Mode = 'full-current-test-set' | 'focused-diagnostic';

function environmentFor(
  root: string,
  { manifestPath, snapshot, base }: Capture,
  argv: string[],
  reports: string,
  shard: string,
  mode: Mode,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    BUN_OPTIONS: '',
    VIDA_BUN_COVERAGE_ROOT: root,
    VIDA_BUN_COVERAGE_MANIFEST: manifestPath,
    VIDA_BUN_COVERAGE_REPORT_DIRECTORY: reports,
    VIDA_BUN_COVERAGE_SNAPSHOT_DIRECTORY: snapshot,
    VIDA_BUN_COVERAGE_RUN_ID: base.run_id,
    VIDA_BUN_COVERAGE_SOURCE_FINGERPRINT: base.source_fingerprint,
    VIDA_BUN_COVERAGE_TEST_FINGERPRINT: base.test_fingerprint,
    VIDA_BUN_COVERAGE_TOOL_FINGERPRINT: base.tool_fingerprint,
    VIDA_BUN_COVERAGE_TEST_SELECTION_MODE: mode,
    VIDA_BUN_COVERAGE_ACTIVE_ARGV: JSON.stringify(argv),

    VIDA_BUN_COVERAGE_SHARD_ID: shard,
    BUN_TEST_WORKER_ID: '1',
    JEST_WORKER_ID: '1',
  };
}

function run(root: string, argv: string[], env: NodeJS.ProcessEnv, timeout: number) {
  return spawnSync(process.execPath, argv, { cwd: root, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024, env });
}

export function serialPreload(root: string, outcome: string) {
  const reports = path.join(root, 'processes');
  const source = 'export function hit() { return 1; }\nexport const identity = {};\n';
  const inputs = new Map(capturedTools);
  inputs.set('src/fixture.ts', Buffer.from(source));
  const otherSource = 'export function hit() { return 2; }\nexport const identity = {};\n';
  inputs.set('src/other.ts', Buffer.from(otherSource));
  const tests = ['tests/first.test.ts', 'tests/last.test.ts'];

  for (const [index, file] of tests.entries()) {
    inputs.set(
      file,
      Buffer.from(
        "import { test, expect, afterAll } from 'bun:test';\n" +
          "import { hit } from '../src/fixture.ts';\n" +
          'afterAll(() => { hit(); });\n' +
          (outcome === 'query-import'
            ? `test('file ${index}', async () => { const first = await import('../src/fixture.ts?fresh=${index}-a/../other.ts'); const second = await import('../src/fixture.ts?fresh=${index}-b'); expect(first.identity).not.toBe(second.identity); expect(first.hit()).toBe(1); });\n`
            : outcome === 'uncaptured-query'
              ? `test('file ${index}', async () => { await import('../src/unbound.ts?fresh=${index}/../other.ts'); });\n`
              : `test('file ${index}', () => { expect(hit()).toBe(${(outcome === 'assertion-failure' && index === 1) || (outcome === 'bail-assertion-failure' && index === 0) ? 2 : 1}); });\n`),
      ),
    );
  }

  const captured = capture(root, inputs, ['src/fixture.ts', 'src/other.ts'], tests);
  const { snapshot, manifestPath, base } = captured;

  if (outcome === 'uncaptured-query')
    writeFileSync(path.join(root, 'src/unbound.ts'), 'export const unbound = true;\n');

  if (outcome === 'report-write-failure') writeFileSync(reports, 'owned obstruction');

  const argv = [
    'test',
    ...(outcome === 'bail-assertion-failure' ? ['--bail=1'] : []),
    '--parallel=1',
    '--no-isolate',
    '--preload',
    path.join(snapshot, 'tooling/bun-coverage-preload.ts'),
    ...tests.map((file) => './' + file),
  ];

  const manifest = {
    schema: 'VidaBunCoverageRun/v2',
    ...base,
    test_selection: { mode: 'full-current-test-set', tests },
    active_argv: argv,
    execution_scope: { qualification: 'isolated-lifecycle-owner-only' },
  };

  const childEnvironment = environmentFor(root, captured, argv, reports, 'bun-test', 'full-current-test-set');
  childEnvironment.VIDA_TEST_ENVIRONMENT_CONTROL = 'expected';
  const environmentHash = coverageEnvironmentSha256(childEnvironment);

  if (outcome === 'pass' || outcome === 'environment-mismatch')
    Object.assign(manifest.execution_scope, { serial_environment_sha256: environmentHash });
  writeFileSync(manifestPath, JSON.stringify(manifest));

  if (outcome === 'query-import')
    writeFileSync(
      path.join(root, 'src/fixture.ts'),
      'export function hit() { return 99; }\nexport const identity = {};\n',
    );

  const childSpawnEnvironment = { ...childEnvironment };

  if (outcome === 'environment-mismatch')
    Object.assign(childSpawnEnvironment, { VIDA_TEST_ENVIRONMENT_CONTROL: 'changed' });

  const result = run(root, argv, childSpawnEnvironment, 20_000);
  writeFileSync(path.join(root, 'child.stdout.log'), result.stdout ?? '');
  writeFileSync(path.join(root, 'child.stderr.log'), result.stderr ?? '');

  return { result, reports, environmentHash, manifest };
}

function seedSibling(inputs: ReturnType<typeof preloadInputs>, testFiles: string[], siblingMarker: string) {
  inputs.set(
    testFiles[0]!,
    Buffer.from(
      "import { test, expect } from 'bun:test';\n" +
        "test('assigned test requests an unassigned sibling', async () => {\n" +
        "  await import('./two.test.ts');\n" +
        '  expect(true).toBe(true);\n' +
        '});\n',
    ),
  );
  inputs.set(
    testFiles[1]!,
    Buffer.from(
      "import { test, expect } from 'bun:test';\n" +
        "import { writeFileSync } from 'node:fs';\n" +
        `writeFileSync(${JSON.stringify(siblingMarker)}, 'loaded');\n` +
        "test('unassigned sibling effect', () => expect(true).toBe(true));\n",
    ),
  );
  const bootstrap = inputs.get('tooling/coverage-shard-evidence.ts');

  if (!bootstrap) throw new Error('Captured v3 bootstrap input is absent.');
  inputs.set(
    'tooling/coverage-shard-evidence.ts',
    Buffer.concat([
      Buffer.from(`process.env.VIDA_BUN_COVERAGE_ASSIGNED_TESTS = ${JSON.stringify(JSON.stringify(testFiles))};\n`),
      bootstrap,
    ]),
  );
}

export function assignedPreload(root: string, fileCount: number, mode: Mode, sibling = false) {
  const siblingMarker = path.join(root, 'sibling-loaded.marker');
  const testFiles = ['tests/one.test.ts', 'tests/two.test.ts'].slice(0, fileCount);
  const inputs = new Map(capturedTools);
  inputs.set('src/fixture.ts', Buffer.from('export function hit() { return 1; }\n'));

  if (sibling) seedSibling(inputs, testFiles, siblingMarker);
  else {
    for (const [index, testFile] of testFiles.entries())
      inputs.set(
        testFile,
        Buffer.from(
          `import { test, expect, afterAll } from 'bun:test';\nimport { hit } from '../src/fixture.ts';\n` +
            `test('v3 assigned test ${index + 1}', () => expect(1).toBe(1));\nafterAll(() => hit());\n`,
        ),
      );
  }

  const captured = capture(root, inputs, ['src/fixture.ts'], testFiles);
  const { base, manifestPath, snapshot, runDirectory: outputRoot } = captured;
  const { test_inputs: testInputs } = base;

  const selection =
    mode === 'focused-diagnostic'
      ? { mode, contour: 'focused-preload-lifecycle', sources: ['src/fixture.ts'], tests: testFiles }
      : { mode, tests: testFiles };

  const reviewScope = (sibling ? 'c' : 'a').repeat(64);
  const sharedResource = `lifecycle:${'b'.repeat(64)}`;

  const reviews = testInputs.map((entry) => ({
    test_file: entry.path,
    test_sha256: entry.sha256,
    review_scope_sha256: reviewScope,
    shared_resources: sibling ? [] : [sharedResource],
    exclusive_run: false,
    reviewer_ref: sibling ? 'synthetic-sibling-guard-control' : 'synthetic-lifecycle-control',
  }));

  const assignmentPlan = planCoverageShards(testInputs, reviews, 2, reviewScope);
  const assignments = assignmentPlan.waves[0]!.assignments;

  const makeInvocation = (assignment: (typeof assignments)[number]) => {
    const outputPaths = {
      coverage_directory: path.join(outputRoot, 'shards', assignment.shard_id, 'coverage'),
      junit_file: path.join(outputRoot, 'shards', assignment.shard_id, 'suite.junit.xml'),
      log_file: path.join(outputRoot, 'shards', assignment.shard_id, 'child.log'),
      receipt_directory: path.join(outputRoot, 'processes', assignment.shard_id),
      temp_directory: path.join(outputRoot, 'shards', assignment.shard_id, 'tmp'),
    };

    const argv = [
      'test',
      '--timeout',
      '5000',
      '--parallel=1',
      '--no-isolate',
      '--config=' + path.join(snapshot, 'bunfig.toml'),
      '--preload',
      path.join(snapshot, 'tooling/bun-coverage-preload.ts'),
      ...assignment.tests.map((file) => './' + file),
    ];

    const environment: NodeJS.ProcessEnv = {
      ...environmentFor(root, captured, argv, outputPaths.receipt_directory, assignment.shard_id, mode),
      VIDA_BUN_COVERAGE_ASSIGNED_TESTS: JSON.stringify(assignment.tests),
      VIDA_BUN_COVERAGE_SHARD_SELECTION_SHA256: assignment.selection_sha256,
      VIDA_BUN_COVERAGE_OUTPUT_COVERAGE_DIRECTORY: outputPaths.coverage_directory,
      VIDA_BUN_COVERAGE_JUNIT_FILE: outputPaths.junit_file,
      VIDA_BUN_COVERAGE_LOG_FILE: outputPaths.log_file,
      VIDA_BUN_COVERAGE_TEMP_DIRECTORY: outputPaths.temp_directory,
      AGENT_RUNTIME_NATIVE_COVERAGE_MAIN: '1',
    };

    delete environment.BUN_OPTIONS;

    const invocation = {
      shard_id: assignment.shard_id,
      argv,
      cwd: root,
      environment_sha256: coverageEnvironmentSha256(environment),
      output_paths: outputPaths,
    };

    return { invocation, environment, assignment };
  };

  const launches = assignments.map(makeInvocation);
  const invocations = launches.map(({ invocation }) => invocation);

  const manifest = {
    schema: 'VidaBunCoverageRun/v3',
    ...base,
    test_selection: selection,
    active_argv: [],
    execution_scope: {
      qualification: sibling ? 'isolated-v3-sibling-guard-lifecycle-only' : 'isolated-v3-preload-lifecycle-only',
    },
    coverage_plan: assignmentPlan,
    assignment_plan_sha256: coverageAssignmentPlanSha256(assignmentPlan, invocations),
    shard_invocations: invocations,
  };

  const selected = launches.find(({ assignment }) => assignment.tests.includes(testFiles[0]!));

  if (!selected) throw new Error('Global v3 plan omitted the assigned test.');
  const { invocation, environment, assignment } = selected;

  const launch = () => {
    writeFileSync(manifestPath, JSON.stringify(manifest));

    return run(root, invocation.argv, environment, sibling ? 5_000 : 20_000);
  };

  return { assignments, assignment, manifest, invocation, siblingMarker, launch };
}
