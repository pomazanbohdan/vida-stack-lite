import { assertPublishedFixtureChildren, assertPublishedFixtureProcess } from './published-coverage-inputs.js';
import {
  historicalInventoryChildId,
  historicalReferenceJUnit,
  parseHistoricalReference,
} from './published-baseline-reference.js';
import coverageApi from 'istanbul-lib-coverage';
import type { QualityExecutionImage } from './quality-execution-image.ts';
import z from 'zod';
import { structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.js';
import { validateIstanbulFileCoverage as validateFileCoverage } from './coverage-counters.js';
import {
  cliCoverageChildMaps,
  focusedCliCoverage,
  type CliCoverageContext,
  type CliCoverageManifest,
} from './coverage-cli-child.ts';
import {
  decodeCoverageShardInvocations,
  decodeCoverageShardPlan,
  decodeCoverageShardProcessEvidence,
  validateCoverageShardOutputLayout,
  mergeCoverageShardCounters,
  validateCoverageShardEvidence,
  type CoverageShardInvocation,
  type CoverageShardProcessEvidence,
  type CoverageShardRunBinding,
  type CoverageShardTerminalEvidence,
} from './coverage-shard-evidence.js';
import type { CoverageShardPlan } from './coverage-shard-plan.js';
import {
  assertCoverageConsumerBinding,
  coverageImageTestContext,
  coverageImageConsumerEnvironment,
  assertCoverageImageTestContext,
} from './coverage-consumer-binding.ts';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parsePublishedFixtureIdentity } from './published-coverage-inputs.js';
import {
  canonicalJson,
  canonicalTestSelection,
  capturedModuleAbsolutePath,
  capturedModuleInputs,
  checkedImageProjection,
  coverageInputs,
  instrumentSource,
  isExternalModulePath,
  qualityInputProjections,
  readBunPin,
  readQualityInputs,
  sha256,
  testSelectionFingerprint,
  type FocusedDiagnosticSelection,
  type FinalQualityProjectionInputs,
} from './bun-coverage-evidence.ts';
import {
  maxInstrumentedArtifactBytes,
  maxInstrumentedArtifactsBytes,
  parseInstrumentedSourceDigests,
  readInstrumentedArtifact,
} from './coverage-instrumented-sources.ts';
import { isRecord as isObject } from '../src/contracts/forward-controller-values.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';
import { SHA256_HEX } from '../src/contracts/check-primitives.js';

type CoverageSummaryData = import('istanbul-lib-coverage').CoverageSummaryData;

type FileCoverageData = import('istanbul-lib-instrument').FileCoverageData;

type Digest = {
  path: string;
  sha256: string;
};

type ProcessReceipt = {
  file: string;
  pid: number;
  shard_id: string;
  sha256: string;
};

type RunManifest = {
  schema: string;
  run_id: string;
  bun_version: string;
  runtime_executable_sha256: string;
  snapshot_directory: string;
  source_fingerprint: string;
  test_fingerprint: string;
  test_selection: import('./bun-coverage-evidence.ts').CoverageInputs['test_selection'];
  tool_fingerprint: string;
  sources: Digest[];
  tests: string[];
  test_inputs: Digest[];
  tool_inputs: Digest[];
  module_inputs: Digest[];
  execution_scope: unknown;
  active_argv: unknown;
  source_maps: Record<string, FileCoverageData>;
  instrumented_sources?: unknown;
  coverage_plan?: CoverageShardPlan;
  assignment_plan_sha256?: string;
  shard_invocations?: import('./coverage-shard-evidence.js').CoverageShardInvocation[];
  shard_temporary_root?: unknown;
};

type SelectionMode = 'current' | 'published-baseline-bun-native';

type CoverageOptions = { requireFullCoverage?: boolean; reportBytes?: Uint8Array; testSelectionMode?: SelectionMode };

type CoverageInputs = import('./bun-coverage-evidence.ts').CoverageInputs;

type FinalProjections = FinalQualityProjectionInputs;

type InputProjections = Awaited<ReturnType<typeof qualityInputProjections>>;

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- the index stays unknown by design: ValidatedCoverageReport intersects source_maps: Record<string, FileCoverageData>, and FileCoverageData (tooling/istanbul-public-api.d.ts) is an interface whose members include Record<string, unknown>, so it is not assignable to CanonicalJsonObject; canonicalizing this index re-breaks that intersection (deferred-wave re-audit at base 5b123e9f5). The canonical fields below are narrowed.
type DecodedReport = Record<string, unknown> & {
  schema: 'VidaBunCoverageReport/v1' | 'VidaBunCoverageReport/v2' | 'VidaBunFocusedCoverageDiagnostic/v1';
  run_id: string;
  manifest_path: string;
  manifest_sha256: string;
  runtime_executable_sha256: string;
  sources: CanonicalJsonValue[];
  tests: CanonicalJsonValue[];
  test_inputs: CanonicalJsonValue[];
  tool_inputs: CanonicalJsonValue[];
  shards: CanonicalJsonValue[];
  processes: CanonicalJsonValue[];
};

type DecodedManifest = Record<string, CanonicalJsonValue> &
  Pick<RunManifest, 'schema' | 'run_id' | 'snapshot_directory' | 'runtime_executable_sha256'> & {
    sources: CanonicalJsonValue[];
    source_maps: object;
  };

type CoverageRun = Awaited<ReturnType<typeof readCoverageRun>>;

type ValidatedCoverageReport = DecodedReport & {
  source_maps: Record<string, FileCoverageData>;
  shards: z.infer<typeof reportShardsSchema>;
};

type CoverageResult = {
  report: ValidatedCoverageReport;
  report_sha256: string;
  manifest: DecodedManifest;
  inputs: CoverageInputs;
  maintained_sources: Digest[];
  tests: string[];
  processes: number;
  totals: CoverageSummaryData;
  files: Record<string, CoverageSummaryData>;
  /** Validator-owned canonical maps from the one checked process/shard merge. */
  coverage: Record<string, FileCoverageData>;
  /** Transient Source-generated maps; never substitute report-owned maps. */
  canonical_source_maps: Record<string, FileCoverageData>;
};

type CoverageResultWithInputs = CoverageResult & { input_projections: InputProjections };

const stringSchema = z.string();
const booleanSchema = z.boolean();
const numberSchema = z.number();
const stringArraySchema = z.array(stringSchema);

const canonicalJsonSchema: z.ZodType<CanonicalJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(canonicalJsonSchema),
    z.record(z.string(), canonicalJsonSchema),
  ]),
);

const unknownArraySchema = z.array(canonicalJsonSchema);
const runIdSchema = z.string().regex(/^[0-9a-f-]{36}$/u);
const sha256Schema = z.string().regex(SHA256_HEX);

const reportShardsSchema = z.array(
  z.object({
    shard_id: stringSchema,
    status: numberSchema.nullable(),
    signal: stringSchema.nullable(),
    error: stringSchema.nullable(),
    unknown: booleanSchema,
  }),
);

const publishedExecutionValuesSchema = z.object({
  env_file: stringSchema,
  config: stringSchema,
  randomize: booleanSchema,
  seed: numberSchema,
  env_expansion: booleanSchema,
  telemetry: booleanSchema,
  published_preload: stringSchema,
  active_preload: stringSchema,
  instrumentation_note: stringSchema,
  counter_trust_scope: stringSchema,
});

const { createCoverageMap } = coverageApi;
const metricNames = ['functions', 'lines', 'statements', 'branches'] as const;

const v2ReportKeys = [
  'schema',
  'run_id',
  'manifest_path',
  'manifest_sha256',
  'runtime_executable_sha256',
  'sources',
  'tests',
  'test_selection',
  'test_inputs',
  'tool_inputs',
  'module_inputs',
  'execution_scope',
  'active_argv',
  'source_maps',
  'source_fingerprint',
  'test_fingerprint',
  'tool_fingerprint',
  'shards',
  'processes',
]
  .sort()
  .join(',');

function checkedSelectionMode(options: CoverageOptions): SelectionMode {
  const mode = options.testSelectionMode ?? 'current';

  if (mode !== 'current' && mode !== 'published-baseline-bun-native')
    throw new Error('Unsupported coverage report test selection mode.');

  return mode;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- comparison guard entry: both sides are already boundary-validated coverage data compared by canonical JSON equality; the helper is representation-agnostic by design and parses nothing (readonly PublishedFixtureIdentity.inputs and noUncheckedIndexedAccess keep the flowing union outside CanonicalJsonValue).
function sameCoverageInput(key: string, actual: unknown, expected: unknown) {
  if (key === 'test_selection') return sameTestSelection(actual, expected);

  return JSON.stringify(actual) === JSON.stringify(expected);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- comparison guard entry: canonicalTestSelection is representation-agnostic by design and parses nothing; both sides arrive boundary-validated (see sameCoverageInput).
function sameTestSelection(actual: unknown, expected: unknown) {
  return canonicalTestSelection(actual) === canonicalTestSelection(expected);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- comparison guard entry: both sides are already boundary-validated coverage data compared by canonical selection equality; the helper is representation-agnostic by design and parses nothing.
function requireSameTestSelection(actual: unknown, expected: unknown) {
  if (!sameTestSelection(actual, expected)) throw new Error('Coverage process belongs to another test selection.');
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- canonicalization boundary: this is the isObject + structuredJsonValue gate itself; callers hand it raw JSON.parse output (readCoverageReport, readProcessReceipt) or already-decoded values, and it is the parser the rule asks for at the boundary.
function record(value: unknown, label: string): Record<string, CanonicalJsonValue> {
  if (!isObject(value)) throw new Error(`Invalid record: ${label}`);
  const canonical = structuredJsonValue(value);

  if (!isObject(canonical)) throw new Error(`Invalid record: ${label}`);

  return canonical;
}

function requireFull(
  metric: keyof CoverageSummaryData,
  value: CoverageSummaryData[keyof CoverageSummaryData],
  file: string,
) {
  if (
    !Number.isSafeInteger(value.total) ||
    !Number.isSafeInteger(value.covered) ||
    value.total < 0 ||
    value.covered < 0 ||
    value.covered > value.total ||
    (metric !== 'branches' && value.total < 1) ||
    value.covered !== value.total ||
    value.pct !== 100
  )
    throw new Error(`Coverage is not exact 100%: ${file}.${String(metric)}`);
}

function isRunManifest(value: unknown): value is DecodedManifest {
  if (!isObject(value)) return false;

  return (
    (value.schema === 'VidaBunCoverageRun/v1' ||
      value.schema === 'VidaBunCoverageRun/v2' ||
      value.schema === 'VidaBunCoverageRun/v3') &&
    stringSchema.safeParse(value.run_id).success &&
    stringSchema.safeParse(value.snapshot_directory).success &&
    Array.isArray(value.sources) &&
    (isObject(value.source_maps) || Array.isArray(value.source_maps)) &&
    stringSchema.safeParse(value.runtime_executable_sha256).success
  );
}

function readCoverageReport(reportPath: string, reportBytes?: Uint8Array, allowFocused = false) {
  const bytes = reportBytes ?? readFileSync(reportPath);

  const { report, coverage } = decodeCoverageReport(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    allowFocused,
  );

  return { report, coverage, reportSha256: sha256(bytes) };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- outermost report boundary: callers hand it raw JSON.parse output (readCoverageReport) or the exported captured-report entry (validateCapturedFocusedShardCounters); record() canonicalizes inside before typed use.
function decodeCoverageReport(value: unknown, allowFocused = false) {
  const report = record(value, 'coverage report');
  const schema = report.schema;
  const focused = schema === 'VidaBunFocusedCoverageDiagnostic/v1';
  const runId = runIdSchema.safeParse(report.run_id);
  const manifestPath = stringSchema.safeParse(report.manifest_path);
  const manifestSha256 = sha256Schema.safeParse(report.manifest_sha256);
  const runtimeExecutableSha256 = stringSchema.safeParse(report.runtime_executable_sha256);

  if (allowFocused && !focused) throw new Error('Expected the focused diagnostic schema.');

  if (
    (schema !== 'VidaBunCoverageReport/v1' && schema !== 'VidaBunCoverageReport/v2' && (!focused || !allowFocused)) ||
    !runId.success ||
    !manifestPath.success ||
    !manifestSha256.success ||
    !runtimeExecutableSha256.success
  )
    throw new Error('Coverage report schema or run identity is invalid.');

  const sourceRows = unknownArraySchema.safeParse(report.sources);
  const testRows = unknownArraySchema.safeParse(report.tests);
  const testInputRows = unknownArraySchema.safeParse(report.test_inputs);
  const toolInputRows = unknownArraySchema.safeParse(report.tool_inputs);
  const shardRows = unknownArraySchema.safeParse(report.shards);
  const processRows = unknownArraySchema.safeParse(report.processes);

  if (!sourceRows.success) throw new Error('Coverage report sources are missing.');

  if (!testRows.success) throw new Error('Coverage report tests are missing.');

  if (!testInputRows.success) throw new Error('Coverage report test_inputs are missing.');

  if (!toolInputRows.success) throw new Error('Coverage report tool_inputs are missing.');

  if (!shardRows.success) throw new Error('Coverage report shards are missing.');

  if (!processRows.success) throw new Error('Coverage report processes are missing.');
  let coverage: Record<string, CanonicalJsonValue> | undefined;

  if (schema === 'VidaBunCoverageReport/v1' || focused) {
    coverage = record(report.coverage, 'coverage report counters');
  } else {
    if (Object.hasOwn(report, 'coverage')) throw new Error('Aggregate counters are forbidden in coverage report v2.');

    if (Object.hasOwn(report, 'published_reference'))
      throw new Error('Historical reference admission is forbidden in coverage report v2.');

    if (Object.keys(report).sort().join(',') !== v2ReportKeys)
      throw new Error('Coverage report v2 contains unknown or missing fields.');
  }

  const decodedReport: DecodedReport = {
    ...report,
    schema,
    run_id: runId.data,
    manifest_path: manifestPath.data,
    manifest_sha256: manifestSha256.data,
    runtime_executable_sha256: runtimeExecutableSha256.data,
    sources: sourceRows.data,
    tests: testRows.data,
    test_inputs: testInputRows.data,
    tool_inputs: toolInputRows.data,
    shards: shardRows.data,
    processes: processRows.data,
  };

  return { report: decodedReport, coverage };
}

function coverageRunPath(report: Pick<DecodedReport, 'schema' | 'run_id'>, ...parts: string[]): string {
  const output = report.schema === 'VidaBunFocusedCoverageDiagnostic/v1' ? 'diagnostics/runs' : 'runs';

  return path.posix.join('coverage/bun-unified', output, report.run_id, ...parts);
}

function readCoverageManifest(root: string, report: DecodedReport) {
  const expectedManifestPath = coverageRunPath(report, 'manifest.json');

  if (report.manifest_path !== expectedManifestPath) throw new Error('Coverage manifest path is not canonical.');
  const manifestPath = path.join(root, ...expectedManifestPath.split('/'));
  const manifestBytes = readFileSync(manifestPath);

  if (sha256(manifestBytes) !== report.manifest_sha256) throw new Error('Coverage manifest fingerprint mismatch.');
  const manifestValue: unknown = JSON.parse(manifestBytes.toString('utf8'));

  if (!isRunManifest(manifestValue) || manifestValue.run_id !== report.run_id)
    throw new Error('Coverage manifest identity mismatch.');

  return manifestValue;
}

async function assertHistoricalRuntimeArtifact(
  root: string,
  report: DecodedReport,
  manifest: DecodedManifest,
  historicalRuntimeExecutablePath: string,
): Promise<string> {
  const absolutePath = path.resolve(historicalRuntimeExecutablePath);
  const runtimeStat = lstatSync(absolutePath);

  if (!runtimeStat.isFile() || runtimeStat.isSymbolicLink())
    throw new Error('Historical runtime artifact must be an owned regular file, not a symlink.');
  const runtimeExecutableSha256 = sha256(readFileSync(absolutePath));
  const historicalPin = await readBunPin(root);

  if (
    manifest.bun_version !== historicalPin ||
    !isStringValue(manifest.runtime_executable_sha256) ||
    !SHA256_HEX.test(manifest.runtime_executable_sha256) ||
    manifest.runtime_executable_sha256 !== runtimeExecutableSha256 ||
    report.runtime_executable_sha256 !== runtimeExecutableSha256
  )
    throw new Error('Historical coverage report is not bound to its retained package-pinned Bun runtime.');

  return runtimeExecutableSha256;
}

async function validateRuntimeBinding(
  root: string,
  report: DecodedReport,
  manifest: DecodedManifest,
  historicalRuntimeExecutablePath?: string,
) {
  if (historicalRuntimeExecutablePath !== undefined)
    return assertHistoricalRuntimeArtifact(root, report, manifest, historicalRuntimeExecutablePath);
  const runtimeExecutableSha256 = sha256(readFileSync(process.execPath));

  if (
    manifest.bun_version !== (await readBunPin(root)) ||
    process.versions.bun !== manifest.bun_version ||
    !SHA256_HEX.test(manifest.runtime_executable_sha256) ||
    manifest.runtime_executable_sha256 !== runtimeExecutableSha256 ||
    report.runtime_executable_sha256 !== runtimeExecutableSha256
  )
    throw new Error('Coverage report was not collected by the package-pinned Bun runtime.');

  return runtimeExecutableSha256;
}

async function readCoverageRun(
  reportPath: string,
  root: string,
  reportBytes?: Uint8Array,
  historicalRuntimeExecutablePath?: string,
  allowFocused = false,
) {
  const { report, coverage, reportSha256 } = readCoverageReport(reportPath, reportBytes, allowFocused);
  const manifest = readCoverageManifest(root, report);
  const runtimeExecutableSha256 = await validateRuntimeBinding(root, report, manifest, historicalRuntimeExecutablePath);

  return { report, coverage, reportSha256, manifest, runtimeExecutableSha256 };
}

async function captureRunInputs(
  root: string,
  report: DecodedReport,
  manifest: DecodedManifest,
  selectionMode: SelectionMode | FocusedDiagnosticSelection,
) {
  const current = await coverageInputs(root, selectionMode);
  verifyInputBindings(report, manifest, current);
  verifySnapshotFiles(root, report, manifest, current);

  return current;
}

async function historicalSnapshotInputs(
  root: string,
  report: DecodedReport,
  manifest: DecodedManifest,
): Promise<CoverageInputs> {
  // A historical consumer must use the producer's frozen input closure. Calling
  // qualityInputs here would rediscover files with today's inventory code and
  // fail when the archived producer's tooling implementation is absent.
  const readDigests = (value: CanonicalJsonValue | undefined, label: string): Digest[] => {
    if (!Array.isArray(value)) throw new Error(`Historical coverage ${label} are missing.`);
    const seen = new Set<string>();

    return value.map((item) => {
      const entry = record(item, `historical ${label} entry`);
      const file = entry.path;
      const digest = entry.sha256;

      if (!isStringValue(file) || !isStringValue(digest) || !SHA256_HEX.test(digest) || seen.has(file))
        throw new Error(`Historical coverage ${label} entry is invalid.`);
      seen.add(file);

      return { path: file, sha256: digest };
    });
  };

  const sources = readDigests(manifest.sources, 'sources');
  const testInputs = readDigests(manifest.test_inputs, 'test inputs');
  const toolInputs = readDigests(manifest.tool_inputs, 'tool inputs');
  const tests = stringArray(manifest.tests, 'tests');
  const rawSelection = manifest.test_selection;

  if (canonicalTestSelection(rawSelection) === null) throw new Error('Historical coverage test selection is invalid.');
  const selection = record(rawSelection, 'test selection');
  const selectionTests = stringArray(selection.tests, 'test selection');

  const selectionKeys = [
    'mode',
    'tests',
    'baseline_ref',
    'package_script',
    'native_runner',
    'published_contract_inputs',
    'published_fixture',
    'published_execution',
  ];

  if (selection.mode !== 'published-baseline-bun-native' || JSON.stringify(selectionTests) !== JSON.stringify(tests))
    throw new Error('Historical coverage test selection is invalid.');

  const parsedSelection: CoverageInputs['test_selection'] = {
    mode: 'published-baseline-bun-native',
    tests: selectionTests,
  };

  const parsedFixture =
    selection.published_fixture === undefined ? undefined : parsePublishedFixtureIdentity(selection.published_fixture);

  const parsedContractInputs =
    selection.published_contract_inputs === undefined
      ? undefined
      : readDigests(selection.published_contract_inputs, 'published contract inputs');

  const baselineRef = selection.baseline_ref;
  const packageScript = selection.package_script;
  const nativeRunner = selection.native_runner;

  if (baselineRef !== undefined) {
    const parsedBaselineRef = stringSchema.safeParse(baselineRef);

    if (!parsedBaselineRef.success) throw new Error('Historical coverage test selection is invalid.');
    parsedSelection.baseline_ref = parsedBaselineRef.data;
  }

  if (packageScript !== undefined) {
    const parsedPackageScript = stringSchema.safeParse(packageScript);

    if (!parsedPackageScript.success) throw new Error('Historical coverage test selection is invalid.');
    parsedSelection.package_script = parsedPackageScript.data;
  }

  if (nativeRunner !== undefined) {
    const parsedNativeRunner = stringSchema.safeParse(nativeRunner);

    if (!parsedNativeRunner.success) throw new Error('Historical coverage test selection is invalid.');
    parsedSelection.native_runner = parsedNativeRunner.data;
  }

  if (parsedFixture) parsedSelection.published_fixture = parsedFixture;

  if (parsedContractInputs) parsedSelection.published_contract_inputs = parsedContractInputs;

  if (selection.published_execution !== undefined) {
    const execution = record(selection.published_execution, 'published execution');

    const executionKeys = [
      'argv',
      'published_argv',
      'env_file',
      'env',
      'config',
      'randomize',
      'seed',
      'env_expansion',
      'telemetry',
      'published_preload',
      'active_preload',
      'instrumentation_note',
      'counter_trust_scope',
    ];

    const argv = stringArray(execution.argv, 'published execution argv');
    const publishedArgv = stringArray(execution.published_argv, 'published execution argv');
    const rawEnvironment = record(execution.env, 'published execution environment');
    const environment: Record<string, string> = {};

    for (const [key, entry] of Object.entries(rawEnvironment)) {
      const parsedEntry = stringSchema.safeParse(entry);

      if (!parsedEntry.success) throw new Error('Historical coverage published execution is malformed.');
      Object.defineProperty(environment, key, {
        value: parsedEntry.data,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }

    const parsedExecutionValues = publishedExecutionValuesSchema.safeParse({
      env_file: execution.env_file,
      config: execution.config,
      randomize: execution.randomize,
      seed: execution.seed,
      env_expansion: execution.env_expansion,
      telemetry: execution.telemetry,
      published_preload: execution.published_preload,
      active_preload: execution.active_preload,
      instrumentation_note: execution.instrumentation_note,
      counter_trust_scope: execution.counter_trust_scope,
    });

    if (!parsedExecutionValues.success) throw new Error('Historical coverage published execution is malformed.');

    const parsedExecution: NonNullable<CoverageInputs['test_selection']['published_execution']> = {
      argv,
      published_argv: publishedArgv,
      env_file: parsedExecutionValues.data.env_file,
      env: environment,
      config: parsedExecutionValues.data.config,
      randomize: parsedExecutionValues.data.randomize,
      seed: parsedExecutionValues.data.seed,
      env_expansion: parsedExecutionValues.data.env_expansion,
      telemetry: parsedExecutionValues.data.telemetry,
      published_preload: parsedExecutionValues.data.published_preload,
      active_preload: parsedExecutionValues.data.active_preload,
      instrumentation_note: parsedExecutionValues.data.instrumentation_note,
      counter_trust_scope: parsedExecutionValues.data.counter_trust_scope,
    };

    for (const [key, entry] of Object.entries(execution)) {
      if (executionKeys.includes(key)) continue;
      Object.defineProperty(parsedExecution, key, {
        value: entry,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }

    parsedSelection.published_execution = parsedExecution;
  }

  for (const [key, entry] of Object.entries(selection)) {
    if (selectionKeys.includes(key)) continue;
    Object.defineProperty(parsedSelection, key, { value: entry, enumerable: true, configurable: true, writable: true });
  }

  const parsedFingerprints = z
    .object({
      source_fingerprint: sha256Schema,
      test_fingerprint: sha256Schema,
      tool_fingerprint: sha256Schema,
    })
    .safeParse({
      source_fingerprint: manifest.source_fingerprint,
      test_fingerprint: manifest.test_fingerprint,
      tool_fingerprint: manifest.tool_fingerprint,
    });

  if (!parsedFingerprints.success) throw new Error('Historical coverage input fingerprints are invalid.');

  const {
    source_fingerprint: sourceFingerprint,
    test_fingerprint: testFingerprint,
    tool_fingerprint: toolFingerprint,
  } = parsedFingerprints.data;

  const sourceJson = canonicalJson(sources);
  const toolJson = canonicalJson(toolInputs);
  // The producer fingerprints insertion order. Keep the validated wire order, including nested metadata.
  const wireSelection = { ...selection, mode: selection.mode, tests: selectionTests } as const;

  if (
    sourceJson === undefined ||
    toolJson === undefined ||
    sourceFingerprint !== sha256(sourceJson) ||
    testFingerprint !== testSelectionFingerprint(wireSelection, testInputs) ||
    toolFingerprint !== sha256(toolJson)
  )
    throw new Error('Historical coverage input fingerprints are invalid.');
  const expectedModules = capturedModuleInputs({ sources, test_inputs: testInputs, tool_inputs: toolInputs });

  const snapshotRelative = coverageRunPath(report, 'snapshot');

  if (manifest.snapshot_directory !== snapshotRelative) throw new Error('Coverage snapshot path is not canonical.');
  const snapshotDigests = new Map<string, string>();

  for (const entry of [...sources, ...testInputs, ...toolInputs]) {
    const prior = snapshotDigests.get(entry.path);

    if (prior !== undefined && prior !== entry.sha256)
      throw new Error(`Historical coverage input digest conflicts across categories: ${entry.path}`);
    snapshotDigests.set(entry.path, entry.sha256);
  }

  for (const entry of parsedFixture?.inputs ?? []) {
    const file = `${parsedFixture?.directory}/${entry.path}`;
    const prior = snapshotDigests.get(file);

    if (prior !== undefined && prior !== entry.sha256)
      throw new Error(`Historical fixture input digest conflicts with measurement inputs: ${file}`);
    snapshotDigests.set(file, entry.sha256);
  }

  for (const entry of parsedContractInputs ?? []) {
    const bound = [...sources, ...testInputs, ...toolInputs].find((input) => input.path === entry.path);

    if (!bound || bound.sha256 !== entry.sha256)
      throw new Error(`Historical published contract input is not bound by the tool closure: ${entry.path}`);
  }

  const snapshotRoot = path.join(root, ...snapshotRelative.split('/'));
  const snapshotBytes = await readQualityInputs(snapshotRoot, [...snapshotDigests.keys()], 'snapshot');
  const inputBytes: Record<string, Buffer> = {};

  for (const [file, digest] of snapshotDigests) {
    const bytes = snapshotBytes.get(file);

    if (!bytes) throw new Error(`Coverage input is missing from its snapshot: ${file}`);

    if (sha256(bytes) !== digest) throw new Error(`Coverage input differs from its snapshot: ${file}`);
    inputBytes[file] = bytes;
  }

  return {
    sources,
    source_fingerprint: sourceFingerprint,
    tests,
    test_selection: parsedSelection,
    test_inputs: testInputs,
    test_fingerprint: testFingerprint,
    tool_inputs: toolInputs,
    tool_fingerprint: toolFingerprint,
    module_inputs: expectedModules,
    input_bytes: inputBytes,
  };
}

function matchesSourceMaps(
  observed: unknown,
  expected: Record<string, FileCoverageData>,
): observed is Record<string, FileCoverageData> {
  return isObject(observed) && JSON.stringify(observed) === JSON.stringify(expected);
}

function assertReportShards(shards: readonly unknown[]): asserts shards is z.infer<typeof reportShardsSchema> {
  if (!reportShardsSchema.safeParse(shards).success) throw new Error('Coverage shard terminal receipt is malformed.');
}

function validatedCoverageSummary(
  root: string,
  run: CoverageRun,
  current: CoverageInputs,
  requireFullCoverage: boolean,
) {
  const { maps: sourceMaps, code } = expectedSourceInstrumentation(root, current);
  validateInstrumentedArtifacts(root, run, current, code);
  const reportedSourceMaps = run.report.source_maps;

  if (
    JSON.stringify(run.manifest.source_maps) !== JSON.stringify(sourceMaps) ||
    !matchesSourceMaps(reportedSourceMaps, sourceMaps)
  )
    throw new Error('Coverage initialization maps do not match pinned Istanbul output.');
  const merged = mergeProcessCoverage(root, run.report, run.manifest, current, sourceMaps, run.runtimeExecutableSha256);

  if (
    run.manifest.schema === 'VidaBunCoverageRun/v3' &&
    run.report.schema !== 'VidaBunCoverageReport/v2' &&
    JSON.stringify(merged.toJSON()) !== JSON.stringify(run.coverage)
  )
    throw new Error('Final counters do not equal the checked global shard merge.');
  const summary = merged.getCoverageSummary().toJSON();
  const perFile: Record<string, CoverageSummaryData> = {};

  for (const source of current.sources)
    perFile[source.path] = merged.fileCoverageFor(path.resolve(root, source.path)).toSummary().toJSON();

  if (requireFullCoverage) requireCompleteCoverage(current, summary, perFile);

  return { summary, perFile, sourceMaps, reportedSourceMaps, coverage: merged.toJSON() };
}

function requireCompleteCoverage(
  current: CoverageInputs,
  summary: CoverageSummaryData,
  perFile: Record<string, CoverageSummaryData>,
) {
  for (const source of current.sources) {
    const fileSummary = perFile[source.path];

    if (!fileSummary) throw new Error(`Coverage summary is missing: ${source.path}`);

    for (const metric of metricNames) requireFull(metric, fileSummary[metric], source.path);
  }

  for (const metric of metricNames) requireFull(metric, summary[metric], 'total');
}

function verifyInputBindings(report: DecodedReport, manifest: DecodedManifest, current: CoverageInputs) {
  for (const key of [
    'sources',
    'source_fingerprint',
    'tests',
    'test_selection',
    'test_inputs',
    'test_fingerprint',
    'tool_inputs',
    'tool_fingerprint',
    'module_inputs',
  ] as const) {
    const expected = current[key];

    if (!sameCoverageInput(key, manifest[key], expected) || !sameCoverageInput(key, report[key], expected))
      throw new Error(`Coverage input changed since collection: ${key}`);
  }

  if (
    JSON.stringify(report.execution_scope) !== JSON.stringify(manifest.execution_scope) ||
    JSON.stringify(report.active_argv) !== JSON.stringify(manifest.active_argv)
  )
    throw new Error('Coverage snapshot execution metadata differs from its manifest.');
}

function verifySnapshotFiles(root: string, report: DecodedReport, manifest: DecodedManifest, current: CoverageInputs) {
  const snapshotRelative = coverageRunPath(report, 'snapshot');

  if (manifest.snapshot_directory !== snapshotRelative) throw new Error('Coverage snapshot path is not canonical.');
  const snapshotDirectory = path.join(root, ...snapshotRelative.split('/'));
  assertCoverageSnapshotBytes(snapshotDirectory, current.input_bytes);
}

/** Compare the already captured bytes; no new inventory or hash pass. */
export function assertCoverageSnapshotBytes(
  snapshotDirectory: string,
  inputBytes: Readonly<Record<string, Uint8Array>>,
): void {
  for (const [file, bytes] of Object.entries(inputBytes)) {
    const snapshotBytes = readFileSync(path.join(snapshotDirectory, ...file.split('/')));

    if (!Buffer.from(bytes).equals(snapshotBytes)) throw new Error(`Coverage input differs from its snapshot: ${file}`);
  }
}

function expectedSourceInstrumentation(root: string, current: CoverageInputs) {
  const maps: Record<string, FileCoverageData> = {};
  const code: Record<string, Buffer> = {};

  for (const source of current.sources) {
    const absolute = path.resolve(root, source.path);
    const bytes = current.input_bytes[source.path];

    if (!bytes) throw new Error(`Coverage source bytes are missing: ${source.path}`);
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const transformed = instrumentSource(absolute, content);
    maps[absolute] = transformed.fileCoverage;
    code[source.path] = Buffer.from(transformed.code, 'utf8');
  }

  return { maps, code };
}

function validateInstrumentedArtifacts(
  root: string,
  run: CoverageRun,
  current: CoverageInputs,
  canonicalCode: Record<string, Buffer>,
) {
  if (run.manifest.schema === 'VidaBunCoverageRun/v1') {
    if (run.manifest.instrumented_sources !== undefined)
      throw new Error('Coverage instrumented-source metadata requires a v2 manifest.');

    return;
  }

  const captured = new Set(
    [...current.sources, ...current.test_inputs, ...current.tool_inputs].map((entry) => entry.path),
  );

  const rows = parseInstrumentedSourceDigests(run.manifest.instrumented_sources, current.sources, captured);
  const snapshotRoot = path.join(root, ...run.manifest.snapshot_directory.split('/'));
  let total = 0;

  for (const row of rows) {
    const actual = readInstrumentedArtifact(snapshotRoot, row);
    total += actual.length;

    if (actual.length > maxInstrumentedArtifactBytes || total > maxInstrumentedArtifactsBytes)
      throw new Error('Coverage instrumented artifacts exceed configured byte limits.');

    if (sha256(actual) !== row.artifact_sha256)
      throw new Error('Coverage instrumented artifact digest differs: ' + row.path);
    const expected = canonicalCode[row.path];

    if (expected === undefined || !actual.equals(expected))
      throw new Error('Coverage instrumented artifact differs from canonical instrumentation: ' + row.path);
  }
}

function verifyLoadedInputs(
  root: string,
  child: Record<string, CanonicalJsonValue>,
  current: CoverageInputs,
  manifest: DecodedManifest,
  report: DecodedReport,
) {
  const actualModulePaths = new Set<string>();

  for (const entry of current.module_inputs) {
    const absolute = capturedModuleAbsolutePath(root, entry.path);

    if (actualModulePaths.has(absolute)) throw new Error('Captured module paths alias the same runtime file.');
    actualModulePaths.add(absolute);
  }

  const sourcePaths = Object.keys(record(child.coverage, 'process coverage counters')).map((file) =>
    path.relative(root, path.resolve(file)).replaceAll('\\', '/'),
  );

  assertPublishedFixtureProcess(current.test_selection.published_fixture, child, [...current.tests, ...sourcePaths]);
  assertPublishedFixtureChildren(
    current.test_selection.published_fixture,
    child,
    current.test_selection.published_fixture
      ? path.join(root, manifest.snapshot_directory, current.test_selection.published_fixture.directory)
      : undefined,
  );
  verifyLoadedIdentity(child, current, manifest, report);
  verifyExternalModules(child.external_module_inputs);
  const observed = loadedInputPaths(child.loaded_inputs, inputDigests(current));

  for (const source of sourcePaths)
    if (!observed.has(source)) throw new Error('Coverage process counters include an unloaded Source: ' + source);

  const requiredTests =
    manifest.schema === 'VidaBunCoverageRun/v3'
      ? stringArray(child.assigned_tests, 'coverage process assigned tests')
      : current.tests;

  for (const test of requiredTests)
    if (!observed.has(test)) throw new Error('Selected test did not execute from captured bytes: ' + test);

  if (manifest.schema === 'VidaBunCoverageRun/v3') assertNoSiblingTestLoads(observed, current.tests, requiredTests);
  let evidenceProvider = 'tooling/bun-coverage-evidence.ts';

  if (current.test_selection.mode === 'published-baseline-bun-native') {
    const providers = current.tool_inputs.filter(
      (entry) => entry.path === evidenceProvider || entry.path === 'tooling/bun-coverage-evidence.mjs',
    );

    if (providers.length !== 1) throw new Error('Coverage bootstrap role is missing or ambiguous: coverage evidence');
    evidenceProvider = providers[0]!.path;
  }

  for (const required of [
    'tooling/bun-coverage-preload.ts',
    evidenceProvider,
    ...(manifest.schema !== 'VidaBunCoverageRun/v1' ? ['tooling/coverage-instrumented-sources.ts'] : []),
    'tooling/source-instrumentation.ts',
    'tooling/maintained-source-inventory.ts',
    ...(manifest.schema === 'VidaBunCoverageRun/v3'
      ? ['tooling/coverage-shard-evidence.ts', 'tooling/coverage-counters.ts']
      : []),
  ])
    if (!observed.has(required)) throw new Error('Snapshot bootstrap dependency was not attested: ' + required);
}

function inputDigests(current: CoverageInputs): Map<string, string> {
  return new Map(
    [...current.sources, ...current.test_inputs, ...current.tool_inputs].map((entry) => [entry.path, entry.sha256]),
  );
}

function stringArray(value: CanonicalJsonValue | undefined, label: string): string[] {
  const result = stringArraySchema.safeParse(value);

  if (!result.success) throw new Error(`Coverage ${label} are malformed.`);

  return result.data;
}

function verifyLoadedIdentity(
  child: Record<string, CanonicalJsonValue>,
  current: CoverageInputs,
  manifest: DecodedManifest,
  report: DecodedReport,
) {
  let shardInvocation: CoverageShardInvocation | undefined;

  if (manifest.schema === 'VidaBunCoverageRun/v3') {
    const invocations = decodeCoverageShardInvocations(manifest.shard_invocations);

    if (!invocations || !isStringValue(child.shard_id))
      throw new Error('Versioned coverage process invocation binding is malformed.');
    shardInvocation = invocations.find((entry) => entry.shard_id === child.shard_id);

    if (!shardInvocation) throw new Error('Versioned coverage process has no shard invocation binding.');
  }

  const expectedArgv = shardInvocation?.argv ?? manifest.active_argv;

  const serialScope =
    manifest.schema === 'VidaBunCoverageRun/v2' && isObject(manifest.execution_scope)
      ? manifest.execution_scope
      : undefined;

  if (
    JSON.stringify(child.module_inputs) !== JSON.stringify(current.module_inputs) ||
    JSON.stringify(child.execution_scope) !== JSON.stringify(manifest.execution_scope) ||
    JSON.stringify(child.active_argv) !== JSON.stringify(expectedArgv) ||
    (serialScope?.serial_environment_sha256 !== undefined &&
      (!isStringValue(serialScope.serial_environment_sha256) ||
        !SHA256_HEX.test(serialScope.serial_environment_sha256) ||
        child.environment_sha256 !== serialScope.serial_environment_sha256)) ||
    (manifest.schema === 'VidaBunCoverageRun/v3' &&
      (child.cwd !== shardInvocation?.cwd || child.environment_sha256 !== shardInvocation?.environment_sha256)) ||
    JSON.stringify(child.module_inputs) !== JSON.stringify(report.module_inputs)
  )
    throw new Error('Coverage process snapshot metadata differs from the captured run.');
  const preload = current.tool_inputs.find((entry) => entry.path === 'tooling/bun-coverage-preload.ts');

  if (
    JSON.stringify(child.preload_input) !==
    JSON.stringify({ path: 'tooling/bun-coverage-preload.ts', sha256: preload?.sha256 })
  )
    throw new Error('Coverage process preload bytes differ from captured tooling.');
}

function verifyExternalModules(values: CanonicalJsonValue | undefined) {
  if (!Array.isArray(values)) throw new Error('Coverage process external-module receipt is missing.');
  const seen = new Set<string>();

  for (const value of values) {
    const entry = record(value, 'external local module');

    if (
      !isStringValue(entry.path) ||
      !isStringValue(entry.sha256) ||
      !SHA256_HEX.test(entry.sha256) ||
      entry.classification !== 'live-generated-local-module' ||
      seen.has(entry.path) ||
      !isExternalModulePath(entry.path)
    )
      throw new Error('Coverage process external-module classification is invalid.');
    seen.add(entry.path);
  }
}

function loadedInputPaths(values: CanonicalJsonValue | unknown[] | undefined, expected: Map<string, string>) {
  if (!Array.isArray(values)) throw new Error('Coverage process loaded-input receipt is missing.');
  const observed = new Set<string>();

  for (const value of values) {
    const entry = record(value, 'loaded snapshot input');

    if (
      !isStringValue(entry.path) ||
      !isStringValue(entry.sha256) ||
      observed.has(entry.path) ||
      expected.get(entry.path) !== entry.sha256
    )
      throw new Error('Coverage process loaded an unbound local input.');
    observed.add(entry.path);
  }

  return observed;
}

function assertNoSiblingTestLoads(loaded: Set<string>, selected: readonly string[], assigned: readonly string[]) {
  const assignedSet = new Set(assigned);

  for (const test of selected)
    if (!assignedSet.has(test) && loaded.has(test))
      throw new Error('Coverage shard loaded a sibling test outside its assignment: ' + test);
}

function processCoverage(
  root: string,
  child: Record<string, CanonicalJsonValue>,
  report: DecodedReport,
  receipt: ProcessReceipt,
  current: CoverageInputs,
  runtimeExecutableSha256: string,
  manifest: DecodedManifest,
) {
  const identities = [
    ['schema', 'VidaBunCoverageProcess/v1'],
    ['run_id', report.run_id],
    ['shard_id', 'bun-test'],
    ['source_fingerprint', current.source_fingerprint],
    ['test_fingerprint', current.test_fingerprint],
    ['tool_fingerprint', current.tool_fingerprint],
    ['runtime_executable_sha256', runtimeExecutableSha256],
  ] as const;

  for (const [key, expected] of identities)
    if (child[key] !== expected) throw new Error('Coverage process belongs to another run or input set.');
  requireSameTestSelection(child.test_selection, current.test_selection);
  verifyLoadedInputs(root, child, current, manifest, report);

  if (
    !isNumberValue(child.pid) ||
    !Number.isSafeInteger(child.pid) ||
    child.pid < 1 ||
    child.pid !== receipt.pid ||
    JSON.stringify(child.sources) !== JSON.stringify(current.sources)
  )
    throw new Error('Coverage process identity is invalid.');

  return record(child.coverage, 'process coverage counters');
}

function requireCleanShard(report: DecodedReport, historical: boolean) {
  if (report.shards.length !== 1) throw new Error('Coverage shard receipt is missing or duplicated.');
  const shard = report.shards[0];
  const checkedShard = record(shard, 'coverage shard receipt');

  const fields: Array<[string, unknown]> = Object.entries({
    shard_id: 'bun-test',
    status: historical ? 1 : 0,
    signal: null,
    error: null,
    unknown: false,
  });

  for (const [key, expected] of fields)
    if (checkedShard[key] !== expected)
      throw new Error('The Bun Test shard did not finish with a clean terminal result.');
}

function hasReceiptFields(
  value: Record<string, CanonicalJsonValue>,
): value is Record<string, CanonicalJsonValue> & ProcessReceipt {
  return (
    isStringValue(value.file) &&
    isNumberValue(value.pid) &&
    Number.isSafeInteger(value.pid) &&
    value.pid > 0 &&
    isStringValue(value.sha256) &&
    SHA256_HEX.test(value.sha256) &&
    isStringValue(value.shard_id) &&
    /^[A-Za-z0-9_-]+$/u.test(value.shard_id)
  );
}

function readProcessReceipt(
  root: string,
  report: DecodedReport,
  value: CanonicalJsonValue,
  receiptNames: Set<string>,
  receiptPids: Set<number>,
  versioned = false,
) {
  const raw = record(value, 'process receipt');

  if (!hasReceiptFields(raw)) throw new Error('Coverage process receipt identity is invalid.');

  const expectedFilename = versioned
    ? new RegExp(`^${raw.shard_id}/${report.run_id}\\.${raw.shard_id}\\.${raw.pid}\\.[0-9a-f-]{36}\\.json$`, 'u')
    : new RegExp('^' + report.run_id + '\\.bun-test\\.\\d+\\.[0-9a-f-]{36}\\.json$', 'u');

  if (
    receiptNames.has(raw.file) ||
    !expectedFilename.test(raw.file) ||
    (!versioned && path.basename(raw.file) !== raw.file) ||
    (versioned && (raw.file.includes('\\') || path.posix.normalize(raw.file) !== raw.file))
  )
    throw new Error('Coverage process receipt filename is invalid or duplicated.');

  if (receiptPids.has(raw.pid)) throw new Error('Duplicate coverage process identity.');
  const receipt: ProcessReceipt = raw;
  receiptNames.add(receipt.file);
  receiptPids.add(receipt.pid);
  const processPath = path.join(root, coverageRunPath(report, 'processes', receipt.file));
  const processBytes = readFileSync(processPath);

  if (sha256(processBytes) !== receipt.sha256) throw new Error('Coverage process receipt fingerprint mismatch.');
  const child = record(JSON.parse(processBytes.toString('utf8')), `${receipt.file} report`);

  return { receipt, child };
}

function mergeChildCoverage(
  merged: import('istanbul-lib-coverage').CoverageMap,
  coverage: Record<string, CanonicalJsonValue>,
  expectedPaths: string[],
  expectedSourceMaps: Record<string, FileCoverageData>,
) {
  const observedPaths = [];

  for (const file of Object.keys(coverage)) observedPaths.push(path.resolve(file));
  observedPaths.sort();

  for (const absolute of observedPaths) {
    const expected = expectedSourceMaps[absolute];

    if (!expected || !expectedPaths.includes(absolute))
      throw new Error(`Coverage process source is outside maintained inventory: ${absolute}`);
    validateFileCoverage(absolute, coverage[absolute], expected);
  }

  merged.merge(coverage);
}

function validateHistoricalReference(
  root: string,
  report: DecodedReport,
  manifest: DecodedManifest,
  current: CoverageInputs,
) {
  if (report.published_reference === undefined) {
    if (current.test_selection.mode === 'published-baseline-bun-native')
      throw new Error('Historical baseline report has no typed measurement admission.');

    return undefined;
  }

  const fixture = current.test_selection.published_fixture;

  if (current.test_selection.mode !== 'published-baseline-bun-native' || !fixture)
    throw new Error('Current coverage cannot adopt historical reference admission.');
  const historical = parseHistoricalReference(report.published_reference, report.run_id);
  const bytes = readFileSync(path.join(root, ...historical.junit.path.split('/')));

  if (bytes.length !== historical.junit.bytes || sha256(bytes) !== historical.junit.sha256)
    throw new Error('Historical reference JUnit fingerprint differs.');
  const reporter = '--reporter-outfile=' + path.join(root, ...historical.junit.path.split('/'));

  if (
    !Array.isArray(manifest.active_argv) ||
    manifest.active_argv.filter((arg) => arg === '--reporter=junit').length !== 1 ||
    manifest.active_argv.filter((arg) => arg === reporter).length !== 1
  )
    throw new Error('Historical reference reporter invocation differs.');
  historicalReferenceJUnit(bytes, path.join(root, manifest.snapshot_directory, fixture.directory), current.tests);

  return historical;
}

function mergeProcessCoverage(
  root: string,
  report: DecodedReport,
  manifest: DecodedManifest,
  current: CoverageInputs,
  expectedSourceMaps: Record<string, FileCoverageData>,
  runtimeExecutableSha256: string,
) {
  const historical = validateHistoricalReference(root, report, manifest, current);

  if (manifest.schema === 'VidaBunCoverageRun/v3') {
    const currentSelection =
      current.test_selection.mode === 'full-current-test-set' || current.test_selection.mode === 'focused-diagnostic';

    if (report.schema === 'VidaBunCoverageReport/v2' && !currentSelection)
      throw new Error('Coverage report v2 is current-selection only.');

    if (!currentSelection) throw new Error('Versioned coverage shard evidence is current-selection only.');

    if (historical) throw new Error('Historical coverage cannot use versioned shard evidence.');
    const plan = decodeCoverageShardPlan(manifest.coverage_plan);
    const invocations = decodeCoverageShardInvocations(manifest.shard_invocations);

    if (!plan || !isStringValue(manifest.assignment_plan_sha256) || !invocations)
      throw new Error('Versioned coverage manifest has no assignment plan or invocation bindings.');
    const selectedTestSet = new Set(current.tests);
    const selectedTestInputs = current.test_inputs.filter(({ path: file }) => selectedTestSet.has(file));

    const binding: CoverageShardRunBinding = {
      schema: 'VidaBunCoverageRun/v3',
      run_id: report.run_id,
      source_fingerprint: current.source_fingerprint,
      test_fingerprint: current.test_fingerprint,
      tool_fingerprint: current.tool_fingerprint,
      runtime_executable_sha256: runtimeExecutableSha256,
      assignment_plan_sha256: manifest.assignment_plan_sha256,
      tests: current.tests,
      selected_test_inputs: selectedTestInputs,
      shard_invocations: invocations,
      snapshot_directory: path.resolve(root, ...manifest.snapshot_directory.split('/')),
    };

    if (manifest.shard_temporary_root !== undefined && !isStringValue(manifest.shard_temporary_root))
      throw new Error('Coverage shard temporary root is malformed.');
    validateCoverageShardOutputLayout(binding, root, manifest.shard_temporary_root);
    const processes: CoverageShardProcessEvidence[] = [];
    const terminals: CoverageShardTerminalEvidence[] = [];
    const receiptNames = new Set<string>();
    const receiptPids = new Set<number>();

    for (const rawReceipt of report.processes) {
      const { receipt, child } = readProcessReceipt(root, report, rawReceipt, receiptNames, receiptPids, true);

      if (child.cli_children !== undefined) throw new Error('Coverage shards cannot carry serial CLI child counters.');
      requireSameTestSelection(child.test_selection, current.test_selection);

      if (JSON.stringify(child.sources) !== JSON.stringify(current.sources))
        throw new Error('Coverage process source inventory differs from the captured source inventory.');
      verifyLoadedInputs(root, child, current, manifest, report);
      const processEvidence = decodeCoverageShardProcessEvidence(child);

      if (!processEvidence) throw new Error('Versioned coverage process receipt fields are malformed.');

      if (processEvidence.pid !== receipt.pid || processEvidence.shard_id !== receipt.shard_id)
        throw new Error('Coverage process receipt does not join its shard and PID.');
      processes.push(processEvidence);
    }

    for (const value of report.shards) {
      const terminal = record(value, 'coverage shard terminal receipt');

      if (
        !isStringValue(terminal.run_id) ||
        !isStringValue(terminal.shard_id) ||
        !isNumberValue(terminal.pid) ||
        !Number.isSafeInteger(terminal.pid) ||
        (!isNumberValue(terminal.status) && terminal.status !== null) ||
        (!isStringValue(terminal.signal) && terminal.signal !== null) ||
        (!isStringValue(terminal.error) && terminal.error !== null) ||
        !isBooleanValue(terminal.unknown)
      )
        throw new Error('Coverage shard terminal receipt is malformed.');
      terminals.push({
        run_id: terminal.run_id,
        shard_id: terminal.shard_id,
        pid: terminal.pid,
        status: terminal.status,
        signal: terminal.signal,
        error: terminal.error,
        unknown: terminal.unknown,
      });
    }

    validateCoverageShardEvidence({ run: binding, plan, processes, terminals });
    const sparseMaps = processes.map((entry) => record(entry.coverage, `coverage shard ${entry.shard_id} counters`));
    const mergedMaps = mergeCoverageShardCounters(expectedSourceMaps, sparseMaps);

    return createCoverageMap(mergedMaps);
  }

  if (report.schema === 'VidaBunCoverageReport/v2')
    throw new Error('Coverage report v2 requires a versioned current manifest.');
  requireCleanShard(report, historical !== undefined);

  if (!report.processes.length) throw new Error('Coverage process receipts are missing.');

  const expectedPaths = [];

  for (const entry of current.sources) expectedPaths.push(path.resolve(root, entry.path));
  expectedPaths.sort();
  const merged = createCoverageMap(structuredClone(expectedSourceMaps));
  const receiptNames = new Set<string>();
  const receiptPids = new Set<number>();

  const cliManifest: CliCoverageManifest = {
    schema: manifest.schema,
    run_id: manifest.run_id,
    sources: current.sources,
    tests: current.tests,
    test_selection: current.test_selection,
    source_fingerprint: current.source_fingerprint,
    test_fingerprint: current.test_fingerprint,
    tool_fingerprint: current.tool_fingerprint,
    runtime_executable_sha256: manifest.runtime_executable_sha256,
    module_inputs: current.module_inputs,
    tool_inputs: current.tool_inputs,
    execution_scope: manifest.execution_scope,
  };

  const cliContext: CliCoverageContext | undefined =
    manifest.schema === 'VidaBunCoverageRun/v2' && current.test_selection.mode === 'focused-diagnostic'
      ? {
          root,
          snapshot: path.join(root, manifest.snapshot_directory),
          directory: path.join(root, coverageRunPath(report, 'processes')),
          manifest: cliManifest,
          manifest_sha256: String(report.manifest_sha256),
        }
      : undefined;

  const cliInputs = cliContext && focusedCliCoverage(cliContext.manifest) ? inputDigests(current) : undefined;

  if (cliInputs && report.processes.length !== 1)
    throw new Error('Focused CLI counters require exactly one parent coverage process.');
  let historicalObserved = false;

  for (const rawReceipt of report.processes) {
    const { receipt, child } = readProcessReceipt(root, report, rawReceipt, receiptNames, receiptPids);
    const childCoverage = processCoverage(root, child, report, receipt, current, runtimeExecutableSha256, manifest);

    if (historical) {
      const fixture = current.test_selection.published_fixture;

      if (
        !fixture ||
        historicalObserved ||
        receipt.file !== historical.inventory.process_file ||
        receipt.pid !== historical.inventory.pid ||
        historicalInventoryChildId(child, fixture, path.join(root, manifest.snapshot_directory, fixture.directory)) !==
          historical.inventory.child_id
      )
        throw new Error('Historical reference inventory process binding differs.');
      historicalObserved = true;
    }

    if (cliContext && cliInputs) {
      for (const coverage of cliCoverageChildMaps(cliContext, child.cli_children, receipt.pid, 0, (rows) =>
        loadedInputPaths(rows, cliInputs),
      ))
        mergeChildCoverage(merged, coverage, expectedPaths, expectedSourceMaps);
    } else if (child.cli_children !== undefined)
      throw new Error('Unselected coverage cannot carry CLI child counters.');
    mergeChildCoverage(merged, childCoverage, expectedPaths, expectedSourceMaps);
  }

  if (historical && !historicalObserved) throw new Error('Historical reference inventory process is missing.');
  const mergedPaths = [];

  for (const file of merged.files()) mergedPaths.push(path.resolve(file));
  mergedPaths.sort();

  if (JSON.stringify(mergedPaths) !== JSON.stringify(expectedPaths))
    throw new Error('Merged coverage source cardinality differs.');

  if (JSON.stringify(merged.toJSON()) !== JSON.stringify(record(report.coverage, 'coverage report counters')))
    throw new Error('Final counters do not equal merged process counters.');

  return merged;
}

function validateCoverageReportInternal(
  reportPath: string,
  root: string,
  options: CoverageOptions,
): Promise<CoverageResult>;
function validateCoverageReportInternal(
  reportPath: string,
  root: string,
  options: CoverageOptions,
  finalProjections: undefined,
  historicalRuntimeExecutablePath: undefined,
  focusedSelection: FocusedDiagnosticSelection,
  image?: QualityExecutionImage,
): Promise<CoverageResult>;
function validateCoverageReportInternal(
  reportPath: string,
  root: string,
  options: CoverageOptions,
  finalProjections: FinalProjections,
): Promise<CoverageResultWithInputs>;
function validateCoverageReportInternal(
  reportPath: string,
  root: string,
  options: CoverageOptions,
  finalProjections: undefined,
  historicalRuntimeExecutablePath: string,
): Promise<CoverageResult>;
async function validateCoverageReportInternal(
  reportPath: string,
  root: string,
  options: CoverageOptions,
  finalProjections?: FinalProjections,
  historicalRuntimeExecutablePath?: string,
  focusedSelection?: FocusedDiagnosticSelection,
  image?: QualityExecutionImage,
) {
  const selectionMode = checkedSelectionMode(options);

  if (focusedSelection) {
    if (selectionMode !== 'current' || finalProjections || historicalRuntimeExecutablePath)
      throw new Error('Focused diagnostic validation cannot use historical or projected input modes.');
  }

  if (finalProjections && selectionMode !== 'current')
    throw new Error('Final quality input projections require the current test selection.');

  const run = await readCoverageRun(
    reportPath,
    root,
    options.reportBytes,
    historicalRuntimeExecutablePath,
    focusedSelection !== undefined,
  );

  if (focusedSelection) validateFocusedReportQualifiers(run.report, focusedSelection);
  else if (run.report.schema === 'VidaBunFocusedCoverageDiagnostic/v1')
    throw new Error('Focused diagnostic reports require the focused coverage validator.');
  const inputProjections = finalProjections ? await qualityInputProjections(root, finalProjections) : undefined;

  const imageInputs = image
    ? await (await import('./quality-execution-image.ts')).readQualityExecutionImageInputs(image)
    : undefined;

  if (imageInputs) {
    if (root !== image?.packageRoot || !focusedSelection) throw new Error('Invalid focused coverage image root.');
    checkedImageProjection(imageInputs, [], focusedSelection);
  }

  const current =
    imageInputs ??
    inputProjections?.coverage ??
    (historicalRuntimeExecutablePath
      ? await historicalSnapshotInputs(root, run.report, run.manifest)
      : await captureRunInputs(root, run.report, run.manifest, focusedSelection ?? selectionMode));

  if (inputProjections || imageInputs) {
    verifyInputBindings(run.report, run.manifest, current);
    verifySnapshotFiles(root, run.report, run.manifest, current);
  } else if (historicalRuntimeExecutablePath) {
    // Historical closure reconstruction binds original declared inputs while
    // preserving the common report/manifest input agreement guard.
    verifyInputBindings(run.report, run.manifest, current);
  }

  if (selectionMode === 'current') {
    const scope = record(run.manifest.execution_scope, 'execution scope');
    const requiresConsumer = current.test_inputs.some((entry) => entry.path === 'tests/configured-context.ts');

    if (requiresConsumer || Object.hasOwn(scope, 'consumer_configuration')) {
      const imageContext = coverageImageTestContext(
        root,
        run.report.run_id,
        focusedSelection !== undefined,
        current,
        process.env,
      );

      await assertCoverageImageTestContext(imageContext, current);
      await assertCoverageConsumerBinding(
        scope.consumer_configuration,
        root,
        coverageImageConsumerEnvironment(imageContext, process.env),
      );
    }
  }

  const { summary, perFile, sourceMaps, reportedSourceMaps, coverage } = validatedCoverageSummary(
    root,
    run,
    current,
    options.requireFullCoverage ?? true,
  );

  const shards = run.report.shards;
  assertReportShards(shards);

  const result = {
    report: { ...run.report, source_maps: reportedSourceMaps, shards },
    report_sha256: run.reportSha256,
    manifest: run.manifest,
    inputs: current,
    maintained_sources: current.sources,
    tests: current.tests,
    processes: run.report.processes.length,
    totals: summary,
    files: perFile,
    coverage,
    canonical_source_maps: sourceMaps,
  };

  return inputProjections ? { ...result, input_projections: inputProjections } : result;
}

export async function validateCoverageReport(reportPath: string, root: string, options: CoverageOptions = {}) {
  return validateCoverageReportInternal(reportPath, root, options);
}

export function validateCapturedFocusedShardCounters(
  root: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- outermost exported boundary: the consumer (tooling/run-bun-coverage.ts) hands the captured final report object unparsed; decodeCoverageReport canonicalizes inside before typed use.
  value: unknown,
  inputs: CoverageInputs,
  sourceMaps: Record<string, FileCoverageData>,
): Record<string, FileCoverageData> {
  const { report: raw } = decodeCoverageReport(value);

  if (raw.schema !== 'VidaBunCoverageReport/v2' || inputs.test_selection.mode !== 'focused-diagnostic')
    throw new Error('Captured focused shard counters require a focused v2 receipt report.');
  const report: DecodedReport = { ...raw, schema: 'VidaBunFocusedCoverageDiagnostic/v1' };
  const manifest = readCoverageManifest(root, report);

  if (manifest.schema !== 'VidaBunCoverageRun/v3')
    throw new Error('Captured focused shard counters require a v3 manifest.');

  if (report.runtime_executable_sha256 !== manifest.runtime_executable_sha256)
    throw new Error('Captured focused shard runtime binding differs from the manifest.');
  verifyInputBindings(report, manifest, inputs);

  if (
    JSON.stringify(manifest.source_maps) !== JSON.stringify(sourceMaps) ||
    JSON.stringify(report.source_maps) !== JSON.stringify(sourceMaps)
  )
    throw new Error('Captured focused shard maps differ from the producer maps.');

  return mergeProcessCoverage(root, report, manifest, inputs, sourceMaps, manifest.runtime_executable_sha256).toJSON();
}

function validateFocusedReportQualifiers(report: DecodedReport, selection: FocusedDiagnosticSelection): void {
  if (report.schema !== 'VidaBunFocusedCoverageDiagnostic/v1')
    throw new Error('Expected the focused diagnostic schema.');

  if (
    report.qualification_scope !== 'focused-diagnostic' ||
    report.full_qualification !== false ||
    report.frozen_budget_qualification !== 'pending' ||
    report.function_coverage_kind !== 'function-entry-binary' ||
    !Array.isArray(report.metrics)
  )
    throw new Error('Focused diagnostic qualification metadata is invalid.');

  if (Object.hasOwn(report, 'published_reference'))
    throw new Error('Focused diagnostic cannot admit historical coverage.');

  if (selection.mode !== 'focused-diagnostic') throw new Error('Focused diagnostic selection mode is invalid.');
}

/** Validate a focused diagnostic using the full current-input and receipt chain, without global admission. */
export async function validateFocusedCoverageReport(
  reportPath: string,
  root: string,
  selection: FocusedDiagnosticSelection,
) {
  return validateCoverageReportInternal(reportPath, root, {}, undefined, undefined, selection);
}

/** Full provenance/map/counter validation without numeric admission; applicability stays with its reviewed owner. */
export async function validateFocusedCoverageCounters(
  reportPath: string,
  root: string,
  selection: FocusedDiagnosticSelection,
  image?: QualityExecutionImage,
) {
  const validated = await validateCoverageReportInternal(
    reportPath,
    root,
    { requireFullCoverage: false },
    undefined,
    undefined,
    selection,
    image,
  );

  return { ...validated, numeric_coverage_admission: false as const };
}

/** Consume an already admitted historical measurement while current tools remain the admission authority. */
export async function validateHistoricalBaselineCoverageReport(
  reportPath: string,
  historicalPackageRoot: string,
  historicalRuntimeExecutablePath: string,
  options: CoverageOptions = {},
) {
  if (options.testSelectionMode !== undefined && options.testSelectionMode !== 'published-baseline-bun-native')
    throw new Error('Historical baseline consumer cannot use the current test selection.');

  return validateCoverageReportInternal(
    reportPath,
    historicalPackageRoot,
    { ...options, testSelectionMode: 'published-baseline-bun-native' },
    undefined,
    historicalRuntimeExecutablePath,
  );
}

export async function validateCurrentCoverageReportWithInputs(
  reportPath: string,
  root: string,
  projections: FinalProjections,
) {
  return validateCoverageReportInternal(reportPath, root, {}, projections);
}
