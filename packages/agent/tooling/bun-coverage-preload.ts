import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createPreparedReadCapture } from './coverage-cli-prepared-inputs.ts';
import type { CoverageTestCasePlan } from './coverage-test-cases.ts';
import { parsePublishedFixtureIdentity } from './published-coverage-inputs.js';
import {
  capturedModuleAbsolutePath,
  capturedModuleInputs,
  capturedModuleRequestPath,
  canonicalCapturedModulePath,
  coverageEnvironmentSha256,
  repositoryRootForPackage,
} from './bun-coverage-evidence.ts';
import {
  maxInstrumentedArtifactsBytes,
  parseInstrumentedSourceDigests,
  readInstrumentedArtifact,
  type InstrumentedSourceDigest,
} from './coverage-instrumented-sources.ts';
import {
  cliCoverageFiles,
  createCliCoverageObserver,
  preparedCliInputRoles,
  issueCliInputRoles,
  focusedCliCoverage,
  readCliCoverageLaunch,
  writeCliCoverageReceipt,
  type CliCoverageContext,
} from './coverage-cli-child.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.js';

type FileCoverageData = import('istanbul-lib-instrument').FileCoverageData;

type SourceDigest = { path: string; sha256: string };

type RunManifest = {
  schema: string;
  run_id: string;
  snapshot_directory: string;
  source_fingerprint: string;
  test_fingerprint: string;
  test_selection: import('./bun-coverage-evidence.ts').CoverageInputs['test_selection'];
  tests: string[];
  tool_fingerprint: string;
  runtime_executable_sha256: string;
  module_inputs: SourceDigest[];
  active_argv: string[];
  test_inputs: SourceDigest[];
  tool_inputs: SourceDigest[];
  execution_scope: Record<string, unknown> & { test_case_plan?: CoverageTestCasePlan };
  sources: SourceDigest[];
  source_maps: Record<string, FileCoverageData>;
  instrumented_sources: InstrumentedSourceDigest[];
  coverage_plan?: import('./coverage-shard-plan.ts').CoverageShardPlan;
  assignment_plan_sha256?: string;
  shard_invocations?: Array<{
    shard_id: string;
    argv: string[];
    cwd: string;
    environment_sha256: string;
    output_paths: {
      coverage_directory: string;
      junit_file: string;
      log_file: string;
      receipt_directory: string;
      temp_directory: string;
    };
  }>;
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => isStringValue(entry));
}

function isSourceDigestArray(value: unknown): value is SourceDigest[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => isRecord(entry) && isStringValue(entry.path) && isStringValue(entry.sha256))
  );
}

function isRunManifest(value: unknown): value is RunManifest {
  return (
    isRecord(value) &&
    isStringValue(value.schema) &&
    isStringValue(value.run_id) &&
    isStringValue(value.snapshot_directory) &&
    isStringValue(value.source_fingerprint) &&
    isStringValue(value.test_fingerprint) &&
    isRecord(value.test_selection) &&
    isStringArray(value.tests) &&
    isStringValue(value.tool_fingerprint) &&
    isStringValue(value.runtime_executable_sha256) &&
    isSourceDigestArray(value.module_inputs) &&
    isStringArray(value.active_argv) &&
    isSourceDigestArray(value.test_inputs) &&
    isSourceDigestArray(value.tool_inputs) &&
    isRecord(value.execution_scope) &&
    isSourceDigestArray(value.sources) &&
    isRecord(value.source_maps) &&
    Array.isArray(value.instrumented_sources) &&
    (value.coverage_plan === undefined || isRecord(value.coverage_plan)) &&
    (value.assignment_plan_sha256 === undefined || isStringValue(value.assignment_plan_sha256)) &&
    (value.shard_invocations === undefined || Array.isArray(value.shard_invocations))
  );
}

interface CoverageGlobal {
  __vidaAgentCoverage__?: Record<string, FileCoverageData>;
}

function isCoverageGlobal(value: unknown): value is CoverageGlobal {
  return isObjectValue(value) && value !== null;
}

function isFileCoverageData(value: unknown): value is FileCoverageData {
  return (
    isRecord(value) &&
    isStringValue(value.path) &&
    isRecord(value.statementMap) &&
    isRecord(value.fnMap) &&
    isRecord(value.branchMap) &&
    isRecord(value.s) &&
    isRecord(value.f) &&
    isRecord(value.b)
  );
}

function isCoverageRegistry(value: unknown): value is Record<string, FileCoverageData> {
  return isRecord(value) && Object.values(value).every((entry) => isFileCoverageData(entry));
}

const root = path.resolve(process.env.VIDA_BUN_COVERAGE_ROOT ?? process.cwd());
const repositoryRoot = repositoryRootForPackage(root);
const preloadPath = fileURLToPath(import.meta.url);
const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function environmentDigest(environment: NodeJS.ProcessEnv): string {
  return coverageEnvironmentSha256(environment);
}

const manifestPath = process.env.VIDA_BUN_COVERAGE_MANIFEST;
const reportDirectory = process.env.VIDA_BUN_COVERAGE_REPORT_DIRECTORY;
const snapshotDirectory = process.env.VIDA_BUN_COVERAGE_SNAPSHOT_DIRECTORY;

if (!manifestPath || !reportDirectory || !snapshotDirectory)
  throw new Error('Bun coverage preload requires a run manifest, snapshot and report directory.');

const manifestBytes = readFileSync(manifestPath);
const manifestValue: unknown = JSON.parse(manifestBytes.toString('utf8'));

if (!isRecord(manifestValue)) throw new Error('Bun coverage manifest must be an object.');

if (!isRunManifest(manifestValue)) throw new Error('Bun coverage manifest fields are invalid.');

const manifest = manifestValue;
const preverifiedBootstrap = new Map<string, SourceDigest>();
let shardAssignedTests: readonly string[] = manifest.tests;

let coverageOutputPathsSha256ForReceipt:
  | ((paths: import('./coverage-shard-evidence.ts').CoverageShardInvocation['output_paths']) => string)
  | undefined;

if (
  !isStringValue(manifest.snapshot_directory) ||
  path.resolve(snapshotDirectory) !== path.resolve(root, ...manifest.snapshot_directory.split('/'))
)
  throw new Error('Bun coverage snapshot path differs from the run manifest.');

if (
  (manifest.schema !== 'VidaBunCoverageRun/v2' && manifest.schema !== 'VidaBunCoverageRun/v3') ||
  manifest.run_id !== process.env.VIDA_BUN_COVERAGE_RUN_ID ||
  manifest.source_fingerprint !== process.env.VIDA_BUN_COVERAGE_SOURCE_FINGERPRINT ||
  manifest.test_fingerprint !== process.env.VIDA_BUN_COVERAGE_TEST_FINGERPRINT ||
  !isRecord(manifest.test_selection) ||
  manifest.test_selection.mode !== process.env.VIDA_BUN_COVERAGE_TEST_SELECTION_MODE ||
  JSON.stringify(manifest.test_selection.tests) !== JSON.stringify(manifest.tests) ||
  manifest.tool_fingerprint !== process.env.VIDA_BUN_COVERAGE_TOOL_FINGERPRINT ||
  !/^[0-9a-f]{64}$/u.test(manifest.runtime_executable_sha256) ||
  manifest.runtime_executable_sha256 !== digest(readFileSync(process.execPath)) ||
  (manifest.schema === 'VidaBunCoverageRun/v2' &&
    JSON.stringify(manifest.active_argv) !== process.env.VIDA_BUN_COVERAGE_ACTIVE_ARGV)
)
  throw new Error('Bun coverage preload received stale or mismatched run identity.');

const serialEnvironment =
  manifest.schema === 'VidaBunCoverageRun/v2' && isRecord(manifest.execution_scope)
    ? manifest.execution_scope.serial_environment_sha256
    : undefined;

const observedSerialEnvironment = serialEnvironment === undefined ? undefined : environmentDigest(process.env);

if (
  serialEnvironment !== undefined &&
  (!isStringValue(serialEnvironment) ||
    !/^[0-9a-f]{64}$/u.test(serialEnvironment) ||
    (process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH === undefined && serialEnvironment !== observedSerialEnvironment))
)
  throw new Error('Coverage serial environment differs from its manifest.');

if (manifest.schema === 'VidaBunCoverageRun/v3') {
  if ((process.env.BUN_OPTIONS ?? '').trim().length > 0)
    throw new Error('Ambient BUN_OPTIONS are unsupported for versioned coverage.');

  if (
    (manifest.test_selection.mode !== 'full-current-test-set' &&
      manifest.test_selection.mode !== 'focused-diagnostic') ||
    !manifest.coverage_plan ||
    !manifest.shard_invocations ||
    !Array.isArray(manifest.coverage_plan.waves)
  )
    throw new Error('Versioned coverage preload requires a current test assignment plan.');
  const shardId = process.env.VIDA_BUN_COVERAGE_SHARD_ID;
  const invocation = manifest.shard_invocations.find((entry) => entry.shard_id === shardId);
  const assignedRaw = process.env.VIDA_BUN_COVERAGE_ASSIGNED_TESTS;
  const assignedValue: unknown = assignedRaw ? JSON.parse(assignedRaw) : null;

  if (!isStringValue(shardId) || shardId.length === 0)
    throw new Error('Versioned coverage preload has no shard identity.');

  if (process.env.BUN_TEST_WORKER_ID !== '1' || process.env.JEST_WORKER_ID !== '1')
    throw new Error('Versioned serial coverage preload requires worker identity 1.');

  if (!invocation) throw new Error('Versioned coverage preload has no sealed shard invocation.');

  if (JSON.stringify(invocation.argv) !== process.env.VIDA_BUN_COVERAGE_ACTIVE_ARGV)
    throw new Error('Versioned coverage preload argv differs from the sealed shard invocation.');

  if (invocation.cwd !== process.cwd())
    throw new Error('Versioned coverage preload cwd differs from the sealed shard invocation.');

  if (invocation.environment_sha256 !== environmentDigest(process.env))
    throw new Error('Versioned coverage preload environment differs from the sealed shard invocation.');

  if (
    invocation.output_paths.receipt_directory !== reportDirectory ||
    invocation.output_paths.coverage_directory !== process.env.VIDA_BUN_COVERAGE_OUTPUT_COVERAGE_DIRECTORY ||
    invocation.output_paths.junit_file !== process.env.VIDA_BUN_COVERAGE_JUNIT_FILE ||
    invocation.output_paths.log_file !== process.env.VIDA_BUN_COVERAGE_LOG_FILE ||
    invocation.output_paths.temp_directory !== process.env.VIDA_BUN_COVERAGE_TEMP_DIRECTORY
  )
    throw new Error('Versioned coverage preload outputs differ from the sealed shard invocation.');

  if (!Array.isArray(assignedValue)) throw new Error('Versioned coverage preload assigned tests are malformed.');
  const assignedTests: string[] = [];

  for (const entry of assignedValue) {
    if (!isStringValue(entry)) throw new Error('Versioned coverage preload assigned tests are malformed.');
    assignedTests.push(entry);
  }

  shardAssignedTests = Object.freeze(assignedTests);

  if (!Array.isArray(manifest.tool_inputs)) throw new Error('Versioned coverage tooling custody is missing.');

  for (const file of ['tooling/coverage-shard-evidence.ts', 'tooling/coverage-counters.ts']) {
    const expected = manifest.tool_inputs.find((entry) => entry.path === file)?.sha256;

    if (!expected) throw new Error('Versioned coverage bootstrap input is absent: ' + file);
    const bytes = readFileSync(path.join(path.resolve(snapshotDirectory), ...file.split('/')));

    if (digest(bytes) !== expected) throw new Error('Versioned coverage bootstrap bytes differ: ' + file);
    preverifiedBootstrap.set(file, { path: file, sha256: expected });
  }

  const shardEvidence = await import('./coverage-shard-evidence.ts');
  coverageOutputPathsSha256ForReceipt = shardEvidence.coverageOutputPathsSha256;
  const validateCoverageShardPreloadAssignment = shardEvidence.validateCoverageShardPreloadAssignment;
  validateCoverageShardPreloadAssignment({
    run: {
      schema: 'VidaBunCoverageRun/v3',
      run_id: manifest.run_id,
      source_fingerprint: manifest.source_fingerprint,
      test_fingerprint: manifest.test_fingerprint,
      tool_fingerprint: manifest.tool_fingerprint,
      runtime_executable_sha256: manifest.runtime_executable_sha256,
      assignment_plan_sha256: manifest.assignment_plan_sha256 ?? '',
      tests: manifest.tests,
      selected_test_inputs: manifest.test_inputs.filter((entry) => manifest.tests.includes(entry.path)),
      shard_invocations: manifest.shard_invocations,
      snapshot_directory: path.resolve(root, ...manifest.snapshot_directory.split('/')),
    },
    plan: manifest.coverage_plan,
    shard_id: shardId,
    assigned_tests: shardAssignedTests,
    shard_selection_sha256: process.env.VIDA_BUN_COVERAGE_SHARD_SELECTION_SHA256 ?? '',
  });
}

if (!Array.isArray(manifest.sources) || manifest.sources.length === 0 || !Array.isArray(manifest.module_inputs))
  throw new Error('Bun coverage source manifest is empty.');

const declaredModuleRoots = ['src', 'bin', 'tests', 'tooling'];

const expected = new Map(
  manifest.sources.map((entry) => {
    if (!isRecord(entry) || !isStringValue(entry.path) || !isStringValue(entry.sha256))
      throw new Error('Bun coverage source identity is invalid.');

    return [path.resolve(root, entry.path), entry.sha256];
  }),
);

if (expected.size !== manifest.sources.length) throw new Error('Bun coverage source manifest contains duplicates.');

const capturedInputPaths = new Set(
  [...manifest.sources, ...manifest.test_inputs, ...manifest.tool_inputs].map((entry) => entry.path),
);

const instrumentedSources = parseInstrumentedSourceDigests(
  manifest.instrumented_sources,
  manifest.sources,
  capturedInputPaths,
);

const instrumentedBySource = new Map(instrumentedSources.map((entry) => [entry.path, entry] as const));
const instrumentedContents = new Map<string, string>();
let loadedArtifactBytes = 0;

function instrumentedCode(sourcePath: string) {
  const entry = instrumentedBySource.get(sourcePath);

  if (!entry) throw new Error('Coverage source has no paired instrumented artifact: ' + sourcePath);
  const cached = instrumentedContents.get(sourcePath);

  if (cached !== undefined) return cached;
  const artifact = readInstrumentedArtifact(snapshotRoot, entry);

  if (digest(artifact) !== entry.artifact_sha256)
    throw new Error('Coverage instrumented artifact digest differs: ' + sourcePath);
  loadedArtifactBytes += artifact.length;

  if (loadedArtifactBytes > maxInstrumentedArtifactsBytes)
    throw new Error('Coverage instrumented artifacts exceed total byte limit.');
  const code = new TextDecoder('utf-8', { fatal: true }).decode(artifact);
  instrumentedContents.set(sourcePath, code);

  return code;
}

const snapshotRoot = path.resolve(snapshotDirectory);

const fixture =
  manifest.test_selection.mode === 'published-baseline-bun-native'
    ? parsePublishedFixtureIdentity(manifest.test_selection.published_fixture)
    : undefined;

if (!fixture && manifest.test_selection.published_fixture !== undefined)
  throw new Error('Current coverage cannot adopt a published fixture root.');

const fixtureRoot = fixture ? path.join(snapshotRoot, fixture.directory) : undefined;
const fixtureModules = new Map(fixture?.inputs.map((entry) => [entry.path, entry.sha256]) ?? []);
const loadedFixtureInputs = new Map<string, string>();

function snapshotBytes(relative: string, expected: string) {
  const absolute = path.join(snapshotRoot, ...relative.split('/'));
  const bytes = readFileSync(absolute);

  if (digest(bytes) !== expected) throw new Error('Private snapshot bytes differ from manifest: ' + relative);

  return bytes;
}

const toolDigests = new Map(manifest.tool_inputs.map((entry) => [entry.path, entry.sha256]));

const capturedInputDigests = new Map(
  [...manifest.sources, ...manifest.test_inputs, ...manifest.tool_inputs].map((entry) => [entry.path, entry.sha256]),
);

const preloadDigest = toolDigests.get('tooling/bun-coverage-preload.ts');

if (!preloadDigest || path.resolve(preloadPath) !== path.join(snapshotRoot, 'tooling', 'bun-coverage-preload.ts'))
  throw new Error('Coverage preload was not loaded from its private snapshot path.');

snapshotBytes('tooling/bun-coverage-preload.ts', preloadDigest);

preverifiedBootstrap.set('tooling/bun-coverage-preload.ts', {
  path: 'tooling/bun-coverage-preload.ts',
  sha256: preloadDigest,
});

const bootstrapInputs = [
  'tooling/bun-coverage-preload.ts',
  'tooling/bun-coverage-evidence.ts',
  'tooling/coverage-instrumented-sources.ts',
  'tooling/source-instrumentation.ts',
  'tooling/captured-json-module.ts',
  'tooling/captured-module-contents.ts',
  'tooling/maintained-source-inventory.ts',
  'tooling/published-coverage-inputs.ts',
  'tooling/fixture-child-observation.ts',
  'tooling/coverage-cli-child.ts',
  'tooling/coverage-cli-prepared-inputs.ts',
  'tooling/owned-process-group.ts',
  'bin/cli-command-contracts.ts',
  'bin/run-cli-options.ts',
  ...(manifest.schema === 'VidaBunCoverageRun/v3'
    ? ['tooling/coverage-shard-evidence.ts', 'tooling/coverage-counters.ts']
    : []),
].map((file) => {
  const expectedHash = capturedInputDigests.get(file);

  if (!expectedHash) throw new Error('Coverage bootstrap dependency is absent from captured inputs: ' + file);

  if (!preverifiedBootstrap.has(file)) snapshotBytes(file, expectedHash);

  return { path: file, sha256: expectedHash };
});

const cliContext: CliCoverageContext = {
  root,
  snapshot: snapshotRoot,
  directory: reportDirectory,
  manifest,
  manifest_sha256: digest(manifestBytes),
};

const cliLaunch = readCliCoverageLaunch(cliContext);

if (serialEnvironment !== undefined && process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH !== undefined && !cliLaunch)
  throw new Error('Coverage CLI launch is not a validated serial child.');

const consumptionIssues: string[] = [];
let consumptionOperations = 0;
let consumptionBytes = 0;

const reserveConsumption = (operations: number, bytes: number): boolean => {
  if (
    !Number.isSafeInteger(operations) ||
    operations < 0 ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    consumptionOperations + operations > 4096 ||
    consumptionBytes + bytes > 4 * 1024 * 1024
  ) {
    if (!consumptionIssues.includes('Shared CLI consumption bound exceeded.'))
      consumptionIssues.push('Shared CLI consumption bound exceeded.');

    return false;
  }

  consumptionOperations += operations;
  consumptionBytes += bytes;

  return true;
};

const runOperation =
  cliLaunch?.subject_role === 'run-admission-prepared' || cliLaunch?.subject_role === 'run-issue-wave';

const issueOperation = cliLaunch?.subject_role === 'run-issue-wave';

const runArgument = (name: string, argv = process.argv) => {
  const index = argv.indexOf(name);

  return index < 0 ? undefined : argv[index + 1];
};

const preparedReadCapture = runOperation
  ? createPreparedReadCapture(
      runArgument('--project-root')!,
      issueOperation ? undefined : runArgument('--intake')!,
      issueOperation ? cliLaunch!.prepared!.issue_targets! : [],
      issueOperation ? reserveConsumption : undefined,
      issueOperation ? issueCliInputRoles : preparedCliInputRoles,
      preparedCliInputRoles,
    )
  : undefined;

const rejectedCliLaunch = process.env.VIDA_BUN_COVERAGE_CLI_LAUNCH !== undefined && !cliLaunch;
// Fixture children are subjects; observe direct APIs without granting counters
// or replacing any published command/input/environment.

const fixtureObserver = fixture
  ? (await import('./fixture-child-observation.js')).createFixtureChildObserver(await import('node:child_process'), {
      runId: manifest.run_id,
      parentPid: process.pid,
      fixtureFingerprint: digest(JSON.stringify(fixture)),
      maxOutputBytes: 32 * 1024 * 1024,
    })
  : undefined;

const cliObserver =
  !cliLaunch && !rejectedCliLaunch && focusedCliCoverage(manifest)
    ? createCliCoverageObserver(cliContext, await import('node:child_process'), fixtureObserver)
    : undefined;

if (fixtureObserver || cliObserver || preparedReadCapture) {
  const { mock } = await import('bun:test');

  if (fixtureObserver || cliObserver) {
    const actual = await import('node:child_process');
    const observed = { ...fixtureObserver?.apis };

    if (cliObserver) Object.assign(observed, { spawnSync: cliObserver.spawnSync });
    await mock.module('node:child_process', () => ({
      ...actual,
      ...observed,
      default: { ...actual.default, ...observed },
    }));
  }

  if (preparedReadCapture) {
    const actual = await import('node:fs');
    const observed = preparedReadCapture.apis;

    for (const name of ['openSync', 'readSync', 'closeSync', 'readFileSync'] as const)
      Object.defineProperty(actual.default, name, {
        configurable: true,
        enumerable: true,
        value: observed[name],
        writable: true,
      });
    await mock.module('node:fs', () => ({ ...actual, ...observed, default: actual.default }));
    const rootFileApi = await import('@openclaw/fs-safe/advanced');
    await mock.module('@openclaw/fs-safe/advanced', () => ({
      ...rootFileApi,
      readFileDescriptorBoundedSync: preparedReadCapture.wrapBoundedDescriptorRead(
        rootFileApi.readFileDescriptorBoundedSync,
      ),
    }));
  }
}
// Import the JSON adapter only after its captured bootstrap bytes have been verified.

const { capturedJsonModule } = await import('./captured-json-module.js');
const { capturedModuleContents, labelCoverageTestCases } = await import('./captured-module-contents.js');

const moduleInputs = new Map(
  manifest.module_inputs.map((entry) => {
    if (!isRecord(entry) || !isStringValue(entry.path) || !isStringValue(entry.sha256))
      throw new Error('Captured module input identity is invalid.');

    return [capturedModuleAbsolutePath(root, entry.path), { path: entry.path, sha256: entry.sha256 }];
  }),
);

if (moduleInputs.size !== manifest.module_inputs.length)
  throw new Error('Captured module inputs contain duplicate paths.');

const capturedPaths = new Set([
  ...moduleInputs.keys(),
  ...(fixtureRoot ? [...fixtureModules.keys()].map((file) => path.resolve(fixtureRoot, file)) : []),
]);

const expectedInputDigests = new Map(
  [...manifest.sources, ...manifest.test_inputs, ...manifest.tool_inputs].map((entry) => [entry.path, entry.sha256]),
);

const selectedTestPaths = new Set(manifest.tests);
const shardAssignedTestSet = new Set(shardAssignedTests);

const expectedModules = capturedModuleInputs({
  sources: manifest.sources,
  test_inputs: manifest.test_inputs,
  tool_inputs: manifest.tool_inputs,
});

if (JSON.stringify(expectedModules) !== JSON.stringify(manifest.module_inputs))
  throw new Error('Captured module input closure differs from manifest inputs.');

for (const entry of manifest.test_selection.tests) {
  const expectedHash = expectedInputDigests.get(entry);

  if (!expectedHash || moduleInputs.get(path.resolve(root, entry))?.sha256 !== expectedHash)
    throw new Error('Selected test is absent from the captured module closure: ' + entry);
}

const globalValue: unknown = globalThis;

if (!isCoverageGlobal(globalValue)) throw new Error('Bun coverage global registry is unavailable.');

const existingCoverage: unknown = globalValue.__vidaAgentCoverage__;
let coverage: Record<string, FileCoverageData>;

if (existingCoverage === undefined || existingCoverage === null) {
  coverage = {};
  globalValue.__vidaAgentCoverage__ = coverage;
} else if (isCoverageRegistry(existingCoverage)) {
  coverage = existingCoverage;
} else throw new Error('Bun coverage global registry is invalid.');

const sourceMaps = manifest.source_maps;

if (
  !sourceMaps ||
  !isObjectValue(sourceMaps) ||
  Array.isArray(sourceMaps) ||
  JSON.stringify(Object.keys(sourceMaps).sort()) !== JSON.stringify([...expected.keys()].sort())
)
  throw new Error('Coverage manifest source-map cardinality differs.');

for (const [file, fileCoverage] of Object.entries(sourceMaps)) coverage[file] = fileCoverage;

const loadedFiles = new Set<string>();
const externalModules = new Map<string, string>();
const loadedInputs = new Map(bootstrapInputs.map((entry) => [entry.path, entry.sha256]));

function moduleLoader(file: string): Bun.Loader {
  const extension = path.extname(file);

  const loaders = new Map<string, Bun.Loader>([
    ['.ts', 'ts'],
    ['.tsx', 'tsx'],
    ['.jsx', 'jsx'],
    ['.json', 'json'],
    ['.txt', 'text'],
    ['.js', 'js'],
    ['.mjs', 'js'],
    ['.cjs', 'js'],
    ['.mts', 'ts'],
    ['.cts', 'ts'],
    ['.yaml', 'yaml'],
    ['.yml', 'yaml'],
    ['.toml', 'toml'],
    ['.xml', 'xml'],
    ['.wasm', 'wasm'],
    ['.node', 'napi'],
    ['.svg', 'file'],
    ['.png', 'file'],
    ['.jpg', 'file'],
    ['.jpeg', 'file'],
    ['.webp', 'file'],
    ['.md', 'text'],
    ['.csv', 'text'],
  ]);

  const loader = loaders.get(extension);

  if (!loader) throw new Error('Unsupported captured local module type: ' + file);

  return loader;
}

function loadFixtureModule(file: string, relative: string) {
  const hash = fixtureModules.get(relative);

  if (!fixture || !hash) throw new Error('Uncaptured published fixture module: ' + file);
  const bytes = snapshotBytes(fixture.directory + '/' + relative, hash);
  loadedFixtureInputs.set(relative, hash);
  // Counter keys remain the canonical published source identities, independent of physical roots.
  const sourceFile = path.resolve(root, relative);
  const sourceHash = expected.get(sourceFile);

  if (sourceHash) {
    if (sourceHash !== hash) throw new Error('Published fixture source differs from measured bytes: ' + relative);
    const code = instrumentedCode(relative);
    loadedFiles.add(sourceFile);
    loadedInputs.set(relative, hash);

    return { contents: code, loader: moduleLoader(file), resolveDir: path.dirname(file) };
  }
  // Legacy logical input names are retained only where their byte binding is identical.

  if (expectedInputDigests.get(relative) === hash) loadedInputs.set(relative, hash);

  if (path.extname(file) === '.json') return capturedJsonModule(bytes);
  const loader = moduleLoader(file);

  return { contents: capturedModuleContents(bytes, loader), loader, resolveDir: path.dirname(file) };
}

function loadSnapshotModule(file: string) {
  const selectedTest = canonicalCapturedModulePath(root, file);

  if (manifest.schema === 'VidaBunCoverageRun/v3' && selectedTest && selectedTestPaths.has(selectedTest)) {
    if (!shardAssignedTestSet.has(selectedTest))
      throw new Error('Coverage shard requested a sibling test outside its assignment: ' + selectedTest);
  }

  if (fixtureRoot && file.startsWith(fixtureRoot + path.sep))
    return loadFixtureModule(file, path.relative(fixtureRoot, file).replaceAll('\\', '/'));
  const relative = path.relative(root, file).replaceAll('\\', '/');
  const sourceHash = expected.get(file);

  if (sourceHash) {
    snapshotBytes(relative, sourceHash);
    const code = instrumentedCode(relative);
    loadedFiles.add(file);
    loadedInputs.set(relative, sourceHash);

    return { contents: code, loader: moduleLoader(file), resolveDir: path.dirname(file) };
  }

  const captured = moduleInputs.get(file);

  if (captured) {
    const bytes = snapshotBytes(captured.path, captured.sha256);
    loadedInputs.set(captured.path, captured.sha256);

    if (path.extname(file) === '.json') return capturedJsonModule(bytes);
    const loader = moduleLoader(file);
    let contents = capturedModuleContents(bytes, loader);
    const casePlan = manifest.execution_scope.test_case_plan;

    if (!cliLaunch && casePlan && selectedTestPaths.has(captured.path)) {
      const test = casePlan[captured.path];

      if (!test || test.sha256 !== captured.sha256 || !isStringValue(contents))
        throw new Error('Coverage test case plan differs from its captured input: ' + captured.path);
      contents = labelCoverageTestCases(contents, manifest.run_id, test);
    }

    return { contents, loader, resolveDir: path.dirname(file) };
  }

  const repositoryLogicalPath = canonicalCapturedModulePath(root, file);
  const relativeToRepository = repositoryRoot ? path.relative(repositoryRoot, file) : '..';

  const isRepositoryPath =
    repositoryRoot !== null &&
    relativeToRepository !== '..' &&
    !relativeToRepository.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativeToRepository);

  const isOutsidePackage = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

  if (isOutsidePackage && isRepositoryPath && !repositoryLogicalPath?.startsWith('_repository/tooling/agent/'))
    throw new Error('Uncaptured repository module requested by test execution: ' + file);

  if (repositoryLogicalPath?.startsWith('_repository/tooling/agent/'))
    throw new Error('Uncaptured repository tooling module requested by test execution: ' + repositoryLogicalPath);
  const admitted = declaredModuleRoots.some((directory) => relative.startsWith(directory + '/'));

  if (admitted) throw new Error('Uncaptured declared module input requested by test execution: ' + file);
  const bytes = readFileSync(file);
  const hash = digest(bytes);
  const previous = externalModules.get(relative);

  if (previous && previous !== hash)
    throw new Error('Generated local module changed during test execution: ' + relative);
  externalModules.set(relative, hash);

  if (path.extname(file) === '.json') return capturedJsonModule(bytes);
  const loader = moduleLoader(file);

  return { contents: capturedModuleContents(bytes, loader), loader, resolveDir: path.dirname(file) };
}

const separatorPattern = String.raw`[/\\]`;
const escapedRoot = root.replace(/[|\\{}()[\]^$+?.*]/gu, '\\$&');

const packageModuleFilter = new RegExp(
  `^${escapedRoot}${separatorPattern}(?!.*${separatorPattern}node_modules${separatorPattern}).+`,
  'u',
);

const repositoryModuleFilter = repositoryRoot
  ? new RegExp(
      `^${repositoryRoot.replace(/[|\\{}()[\]^$+?.*]/gu, '\\$&')}${separatorPattern}(?!.*${separatorPattern}node_modules${separatorPattern}).+`,
      'u',
    )
  : packageModuleFilter;

Bun.plugin({
  name: 'vida-agent-unified-istanbul-snapshot',
  setup(build) {
    build.onLoad({ filter: repositoryModuleFilter }, (args) => {
      const file = capturedModuleRequestPath(args.path, capturedPaths);

      if (args.path.includes('?') && !capturedPaths.has(file))
        throw new Error('Uncaptured query-bearing module input requested by test execution: ' + args.path);

      return loadSnapshotModule(path.resolve(file));
    });
  },
});

const sqlCapture = issueOperation
  ? await (
      await import('./coverage-cli-sqlite.ts')
    ).createCliSqliteCapture({
      projectRoot: runArgument('--project-root')!,
      hostModulePath: path.join(root, 'src/host-state.ts'),
      rawModulePath: path.join(root, 'src/config/workspace-database-raw.ts'),
      reserve: reserveConsumption,
      incomplete: (message) => {
        if (!consumptionIssues.includes(message)) consumptionIssues.push(message);
      },
    })
  : undefined;

function loadedInputReceipt(): SourceDigest[] {
  return [...loadedInputs]
    .map(([file, sha256]) => ({ path: file, sha256 }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

function requireSelectedTestsLoaded() {
  for (const test of shardAssignedTests)
    if (!loadedInputs.has(test)) throw new Error('Selected test was not loaded from the private snapshot: ' + test);
}

let finalized = false;

if (cliLaunch) {
  process.once('exit', (code) => {
    const cliReceipt = { loaded_inputs: loadedInputReceipt() };

    if (preparedReadCapture) Object.assign(cliReceipt, { consumed_inputs: preparedReadCapture.finish() });

    if (sqlCapture)
      Object.assign(cliReceipt, {
        consumed_sql: sqlCapture.finish(),
        consumption_limits: {
          max_bytes: 4 * 1024 * 1024,
          max_operations: 4096,
          operations: consumptionOperations,
          bytes: consumptionBytes,
          issues: consumptionIssues,
        },
      });

    const completedCliReceipt: Parameters<typeof writeCliCoverageReceipt>[2] = Object.assign(cliReceipt, {
      external_module_inputs: [...externalModules].map(([file, sha256]) => ({ path: file, sha256 })),
      coverage: Object.fromEntries(
        cliCoverageFiles(cliContext, cliLaunch)
          .filter((file) => loadedFiles.has(file))
          .map((file) => [file, coverage[file]]),
      ),
    });

    writeCliCoverageReceipt(cliContext, cliLaunch, completedCliReceipt, code);
  });
} else if (!rejectedCliLaunch) {
  // Bun test skips process exit listeners; a preload hook runs after all files.
  const { afterAll } = await import('bun:test');
  afterAll(() => {
    if (finalized) return;
    finalized = true;

    try {
      mkdirSync(reportDirectory, { recursive: true });
      const shardId = process.env.VIDA_BUN_COVERAGE_SHARD_ID;

      if (!shardId) throw new Error('Coverage child has no shard identity.');
      const fileName = `${manifest.run_id}.${shardId}.${process.pid}.${randomUUID()}.json`;
      const target = path.join(reportDirectory, fileName);
      const temporary = target + '.tmp';
      requireSelectedTestsLoaded();

      const invocation =
        manifest.schema === 'VidaBunCoverageRun/v3'
          ? manifest.shard_invocations?.find((entry) => entry.shard_id === shardId)
          : undefined;

      const assignedTests = manifest.schema === 'VidaBunCoverageRun/v3' ? shardAssignedTests : undefined;

      const report = {
        schema: manifest.schema === 'VidaBunCoverageRun/v3' ? 'VidaBunCoverageProcess/v2' : 'VidaBunCoverageProcess/v1',
        run_id: manifest.run_id,
        shard_id: shardId,
        pid: process.pid,
        source_fingerprint: manifest.source_fingerprint,
        test_fingerprint: manifest.test_fingerprint,
        test_selection: manifest.test_selection,
        tool_fingerprint: manifest.tool_fingerprint,
        module_inputs: manifest.module_inputs,
      };

      if (cliObserver) Object.assign(report, { cli_children: cliObserver.finish() });

      Object.assign(report, { loaded_inputs: loadedInputReceipt() });

      if (fixture)
        Object.assign(report, {
          published_fixture: fixture,
          fixture_children: fixtureObserver?.finish(),
          loaded_fixture_inputs: [...loadedFixtureInputs]
            .map(([file, sha256]) => ({ root_id: 'published_fixture', path: file, sha256 }))
            .sort((left, right) => left.path.localeCompare(right.path)),
        });

      Object.assign(report, {
        external_module_inputs: [...externalModules]
          .map(([file, sha256]) => ({ path: file, sha256, classification: 'live-generated-local-module' }))
          .sort((left, right) => left.path.localeCompare(right.path)),
        preload_input: { path: 'tooling/bun-coverage-preload.ts', sha256: preloadDigest },
        active_argv: invocation?.argv ?? manifest.active_argv,
        execution_scope: manifest.execution_scope,
        runtime_executable_sha256: manifest.runtime_executable_sha256,
      });

      if (observedSerialEnvironment !== undefined)
        Object.assign(report, { environment_sha256: observedSerialEnvironment });

      if (manifest.schema === 'VidaBunCoverageRun/v3')
        Object.assign(report, {
          assignment_plan_sha256: manifest.assignment_plan_sha256,
          assigned_tests: assignedTests,
          shard_selection_sha256: process.env.VIDA_BUN_COVERAGE_SHARD_SELECTION_SHA256,
          cwd: process.cwd(),
          environment_sha256: invocation?.environment_sha256,
          output_paths_sha256:
            invocation && coverageOutputPathsSha256ForReceipt
              ? coverageOutputPathsSha256ForReceipt(invocation.output_paths)
              : undefined,
        });

      Object.assign(report, {
        sources: manifest.sources,
        coverage: Object.fromEntries([...loadedFiles].sort().map((file) => [file, coverage[file]])),
      });

      writeFileSync(temporary, JSON.stringify(report) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temporary, target);
    } catch (error) {
      process.stderr.write('Bun coverage child report failed: ' + String(error) + '\n');
      throw error;
    }
  });
}
