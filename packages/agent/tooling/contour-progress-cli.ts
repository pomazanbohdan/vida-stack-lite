import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  contourAttempts,
  compatibleFrozenCrap,
  fuzzContourAttempt,
  contourRecord,
  matchingContourProofs,
  mergeContourProgress,
  nativeMutationAttempt,
  renderContourProgress,
  serializeContourProgress,
} from './contour-progress.ts';
import { verifyScopedBudget } from './crap-gate.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { canonicalJson, structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { completeOwnedCleanup } from './owned-cleanup-completion.ts';
import { readBoundedMutationArtifact, mutationArtifactByteLimit } from './mutation-artifact-reader.ts';
import { mutationPartitions, mutationPartitionSources, type MutationPartition } from './mutation-partitions.ts';
import { validateFocusedCoverageCounters } from './bun-coverage-report-validator.ts';
import { functionInventory } from './function-inventory.ts';
import type { QualityExecutionImage } from './quality-execution-image.ts';
import { readNativeMutationPartitionProof } from './native-mutation-proof-reader.ts';
import { isMutationInputDescriptorSchema } from './mutation-command-runner.ts';
import { readFileDescriptorBoundedSync } from '@openclaw/fs-safe/advanced';
import { isFuzzRun, readRetainedFuzzRun } from './fuzz-evidence.ts';
import { readCoverageTestCases, type CoverageTestCases } from './coverage-test-cases.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';
import { sha256Hex, SHA256_HEX } from '../src/contracts/check-primitives.js';

const empty = { schema: 'VidaContourProgress/v1', attempts: [] };
const maximumBytes = 32 * 1024 * 1024;
const fatalDecoder = new TextDecoder('utf-8', { fatal: true });
/** Bounded diagnostic bytes only; native proof still uses its stricter persisted reader. */

export function readContourArtifact(file: string, byteLimit = maximumBytes): Buffer {
  const descriptor = openSync(file, 'r');
  let failure: { error: unknown } | undefined;

  try {
    return readFileDescriptorBoundedSync(descriptor, byteLimit);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeSync(descriptor);
        },
      ],
      failure,
    );
  }
}

function load(file: string): CanonicalJsonValue;
function load(file: string, withDigest: true): { value: CanonicalJsonValue; sha256: string };
function load(file: string, withDigest = false): CanonicalJsonValue {
  const bytes = readContourArtifact(file);
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  const value = structuredJsonValue(parsed);

  return withDigest ? { value, sha256: sha256Hex(bytes) } : value;
}

export function checkContourProgressSnapshot(file: string): void {
  mergeContourProgress(load(file), []);
}

function publishSnapshot(output: string, snapshot: ReturnType<typeof mergeContourProgress>): string {
  const document = renderContourProgress(snapshot);
  mkdirSync(output, { recursive: true });
  atomic(path.join(output, 'CONTOUR-STATUS.json'), JSON.stringify(serializeContourProgress(snapshot)) + '\n');
  const report = path.join(output, 'CONTOUR-STATUS.md');
  // JSON remains recoverable if the disposable Markdown publication is interrupted.
  atomic(report, document);

  return report;
}

/** Repack already admitted observations without scanning or importing producer artifacts. */
export function repackContourProgressSnapshot(output: string) {
  const snapshot = mergeContourProgress(load(path.join(output, 'CONTOUR-STATUS.json')), []);

  return { attempts: snapshot.attempts.length, report: publishSnapshot(output, snapshot) };
}

function outputRoot(root: string): string {
  return path.join(root, 'coverage/bun-unified/contours');
}

function atomic(file: string, text: string): void {
  if (Buffer.byteLength(text) > maximumBytes) throw new Error('Contour publication exceeds byte bound.');
  const temporary = file + '.tmp-' + randomUUID();
  const fd = openSync(temporary, 'wx', 0o600);
  let failure: { error: unknown } | undefined;

  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeSync(fd);
        },
      ],
      failure,
    );
  }

  renameSync(temporary, file);

  if (process.platform === 'win32') return;
  const directory = openSync(path.dirname(file), 'r');
  failure = undefined;

  try {
    fsyncSync(directory);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeSync(directory);
        },
      ],
      failure,
    );
  }
}

/** Legacy terminal summaries omitted executed test paths; reuse their captured descriptor, never today's registry as evidence. */
function withSelections(value: CanonicalJsonValue, selections: { file: string; value: unknown }[]) {
  if (!isRecord(value) || !Array.isArray(value.partition_source_bindings)) return value;

  return {
    ...value,
    partition_source_bindings: value.partition_source_bindings.map((binding: CanonicalJsonValue) => {
      if (!isRecord(binding) || Array.isArray(binding.tests)) return binding;
      const matches = selections.filter((item) => isRecord(item.value) && item.value.partition === binding.partition);

      if (!matches.length) return binding;

      if (matches.length !== 1) throw new Error('Ambiguous captured mutation selection.');
      const selected = matches[0]!;
      const descriptor = selected.value;

      if (
        !isRecord(descriptor) ||
        !isMutationInputDescriptorSchema(descriptor.schema) ||
        ['input_fingerprint', 'test_fingerprint', 'tool_fingerprint'].some((key) => descriptor[key] !== value[key]) ||
        descriptor.partition_source_fingerprint !== binding.source_fingerprint ||
        canonicalJson(descriptor.partition_source_inputs) !== canonicalJson(binding.source_inputs) ||
        canonicalJson(descriptor.test_inputs) !== canonicalJson(value.test_inputs) ||
        canonicalJson(descriptor.tool_inputs) !== canonicalJson(value.tool_inputs)
      )
        throw new Error('Captured mutation selection differs from its terminal report.');

      return { ...binding, tests: descriptor.tests, test_selection_artifact: selected.file };
    }),
  };
}

/** Read a retained diagnostic/outcome pair without rescanning Source or promoting operation status. */
function coverageRun(file: string, report: CanonicalJsonValue) {
  if (
    !isRecord(report) ||
    report.schema !== 'VidaBunFocusedCoverageDiagnostic/v1' ||
    !isStringValue(report.run_id) ||
    !/^[a-zA-Z0-9_-]+$/u.test(report.run_id) ||
    !isRecord(report.test_selection)
  )
    throw new Error('Expected a focused coverage diagnostic with a safe run identity.');
  const outcomeFile = path.join(path.dirname(file), 'operation-outcomes', report.run_id + '.json');
  const outcome = load(outcomeFile);
  const fingerprints = isRecord(outcome) ? outcome.input_fingerprints : undefined;

  if (
    !isRecord(outcome) ||
    outcome.schema !== 'VidaBunCoverageOperationOutcome/v1' ||
    outcome.run_id !== report.run_id ||
    !isRecord(outcome.selection) ||
    outcome.selection.contour !== report.test_selection.contour ||
    !isRecord(fingerprints) ||
    !['source', 'test', 'tool'].every((name) => {
      const fingerprint = report[name + '_fingerprint'];
      const key = name === 'source' ? 'source' : name + 's';

      return isStringValue(fingerprint) && SHA256_HEX.test(fingerprint) && fingerprints[key] === fingerprint;
    }) ||
    outcome.selection.fingerprint !== report.test_fingerprint
  )
    throw new Error('Coverage operation outcome differs from its diagnostic.');

  return { file: outcomeFile, value: outcome, runId: report.run_id };
}

/** Retain only function measurements from already parsed local reports. */
function measurementRows(value: CanonicalJsonValue, lane: 'coverage' | 'frozen-crap') {
  const report = contourRecord(value);
  const entries = lane === 'coverage' ? report.metrics : report.functions;

  if (!Array.isArray(entries)) throw new Error('Contour measurements require an array.');

  const measurement = (row: Record<string, CanonicalJsonValue>, identity: 'identity' | 'current_identity') => ({
    identity: row[identity],
    complexity: row.complexity,
    coverage: isNumberValue(row.coverage) ? row.coverage : null,
    crap: row.crap,
  });

  return entries.flatMap((value: CanonicalJsonValue) => {
    const row = contourRecord(value);

    if (lane === 'frozen-crap') return row.kind === 'removed' ? [] : [measurement(row, 'current_identity')];

    if (!Array.isArray(row.functions)) throw new Error('Coverage function measurements require an array.');

    return row.functions.map((entry: CanonicalJsonValue) => measurement(contourRecord(entry), 'identity'));
  });
}

function assertMatchingMeasurements(
  coverage: ReturnType<typeof measurementRows>,
  scoped: ReturnType<typeof measurementRows>,
): void {
  const byIdentity = new Map(coverage.map((row) => [row.identity, row]));

  if (
    byIdentity.size !== coverage.length ||
    scoped.length !== byIdentity.size ||
    scoped.some((row) => {
      const measured = byIdentity.get(row.identity);

      return (
        !measured ||
        measured.complexity !== row.complexity ||
        measured.coverage !== row.coverage ||
        measured.crap !== row.crap
      );
    })
  )
    throw new Error('Scoped CRAP measurements differ from bound coverage.');
}

function coverageFileObservation(
  file: string,
  report: CanonicalJsonValue,
  attempt: ReturnType<typeof contourAttempts>[number],
  operationStatus: string,
  testCases?: CoverageTestCases,
) {
  const source = attempt.sources.find((row) => row.path === file);

  if (!source) return null;

  if (!attempt.coverage_binding) throw new Error('File inspection requires bound coverage bytes.');
  const binding = { ...attempt.coverage_binding, source_sha256: source.sha256 };
  const { metrics, source_fingerprint, test_fingerprint, tool_fingerprint } = contourRecord(report);
  const counts = Array.isArray(metrics) && metrics.map(contourRecord).find((row) => row.file === file);

  if (!counts || !Array.isArray(counts.functions))
    throw new Error('Coverage metrics do not contain the requested file.');

  const functions = attempt.accepted
    ? counts.functions.map((value: CanonicalJsonValue) => {
        const { identity, complexity, coverage, crap } = contourRecord(value);

        if (
          !isStringValue(identity) ||
          !identity.startsWith(file + '#') ||
          identity.length <= file.length + 1 ||
          !isNumberValue(complexity) ||
          (coverage !== 0 && coverage !== 1) ||
          !isNumberValue(crap)
        )
          throw new Error('Coverage function does not bind to the requested file.');

        return { identity, complexity, coverage, crap };
      })
    : [];

  const observation = {
    contour: attempt.contour,
    run_id: attempt.run_id,
    commit: attempt.commit,
    binding,
    input_fingerprints: { source: source_fingerprint, tests: test_fingerprint, tools: tool_fingerprint },
    operation_status: operationStatus,
    coverage_status: attempt.status,
    coverage: attempt.accepted ? counts.coverage : null,
    functions,
  };

  if (testCases) Object.assign(observation, { test_cases: testCases });

  return observation;
}

/** Producer output only: independent per-run files avoid a shared writer during frozen/parallel execution. */
// KEEP (unknown parameter): outermost producer boundary; callers pass non-canonical domain shapes
// (run-bun-coverage.ts finalReport is Record<string, unknown> and buildCoverageRunOutcome returns the
// named CoverageRunOutcome; mutation-gate.ts passes a summary literal; tests pass literals), and the
// parsing owner contourAttempts still declares unknown (KEEP at contour-progress.ts).
export function recordContourReport(root: string, report: unknown, artifact: string, artifactSha256?: string): void {
  const attempts = contourAttempts(
    report,
    { artifact, commit: 'not-captured', recorded_at: new Date().toISOString() },
    artifactSha256,
  );

  const snapshot = mergeContourProgress(empty, attempts);
  const directory = path.join(outputRoot(root), 'observations');
  mkdirSync(directory, { recursive: true });

  for (const attempt of snapshot.attempts) {
    const name = [attempt.contour, attempt.lane, attempt.run_id].join('.');

    if (!/^[a-zA-Z0-9_.-]+$/u.test(name)) throw new Error('Unsafe contour observation identity.');
    const file = path.join(directory, name + '.json');
    // An identical replay is harmless; changed producer evidence for the same run is rejected.
    const before = existsSync(file) ? load(file) : empty;
    const merged = mergeContourProgress(before, [attempt]);

    if (canonicalJson(before) === canonicalJson(merged)) continue;
    atomic(file, JSON.stringify(merged) + '\n');
  }
}

function readPrelaunchStageOutcome(
  file: string,
  commit: string,
  recorded_at: string,
): ReturnType<typeof contourAttempts> {
  const directory = path.dirname(file);
  const report = contourRecord(load(file));
  const request = contourRecord(load(path.join(directory, 'request.json')));

  const bindings: readonly (readonly [unknown, unknown])[] = [
    [report.schema, 'VidaContourStagePrelaunchResourceRefusal/v1'],
    [report.run_id, path.basename(directory)],
    [report.directory, directory],
    [report.source_commit, request.commit],
    [commit, request.commit],
    [report.boot, request.boot],
    [report.contour, request.contour],
    [report.lane, request.lane],
  ];

  if (
    bindings.some(([observed, expected]) => observed !== expected) ||
    !isStringValue(report.resource_path) ||
    !path.isAbsolute(report.resource_path) ||
    existsSync(path.join(directory, 'launch.json')) ||
    existsSync(path.join(directory, 'execution.json'))
  )
    throw new Error('Prelaunch refusal differs from its retained request or includes a launch.');

  return contourAttempts(report, { artifact: file, commit, recorded_at });
}

/** Bind outcomes to a retained request or to actual launch and terminal execution. */
function readStageOutcome(file: string, commit: string, recorded_at: string): ReturnType<typeof contourAttempts> {
  if (path.basename(file) === 'prelaunch-resource-refusal.json')
    return readPrelaunchStageOutcome(file, commit, recorded_at);

  if (path.basename(file) !== 'publication-error.json')
    throw new Error('Stage outcome must name publication-error.json.');
  const directory = path.dirname(file);
  const run_id = path.basename(directory);

  if (!/^contour-stage-[a-zA-Z0-9_-]+$/u.test(run_id)) throw new Error('Invalid retained stage run identity.');
  const rawReport = contourRecord(load(file));
  const launch = contourRecord(load(path.join(directory, 'launch.json')));
  const execution = contourRecord(load(path.join(directory, 'execution.json')));

  const report =
    rawReport.schema === undefined && rawReport.run_id === undefined
      ? { ...rawReport, schema: 'VidaContourStagePublicationError/v1', run_id }
      : rawReport;

  const diagnostic = contourRecord(rawReport.diagnostic);
  const result = contourRecord(execution.result);
  const custody = result.processCustody === null ? {} : contourRecord(result.processCustody);
  const capture = result.output_capture === undefined ? {} : contourRecord(result.output_capture);

  if (launch.runtime_root !== undefined) {
    if (
      JSON.stringify(launch.runtime_root) !== JSON.stringify(execution.runtime_root) ||
      JSON.stringify(launch.runtime_root) !== JSON.stringify(diagnostic.runtime_root) ||
      diagnostic.runtime_inputs_unchanged !== execution.runtime_inputs_unchanged ||
      diagnostic.namespace_termination_observed !== execution.namespace_termination_observed ||
      JSON.stringify(diagnostic.native_namespace_status) !== JSON.stringify(execution.native_namespace_status) ||
      !isBooleanValue(execution.runtime_inputs_unchanged)
    )
      throw new Error('Stage outcome differs from its retained runtime inputs.');

    if (
      report.accepted === true &&
      (execution.runtime_inputs_unchanged !== true || execution.namespace_termination_observed !== true)
    )
      throw new Error('Stage runtime inputs changed before publication.');
  }

  const observations: readonly (readonly [unknown, unknown])[] = [
    [report.run_id, run_id],
    [diagnostic.directory, directory],
    [report.source_commit, launch.commit],
    [report.source_commit, execution.commit],
    [commit, launch.commit],
    [diagnostic.contour, launch.contour],
    [diagnostic.contour, execution.contour],
    [diagnostic.lane, launch.lane],
    [diagnostic.lane, execution.lane],
    [diagnostic.exit_code, result.exitCode],
    [diagnostic.signal, result.signal],
    [diagnostic.timed_out, result.timedOut],
    [diagnostic.spawn_error, result.spawnError],
    [diagnostic.capture_complete, capture.complete === true],
    [diagnostic.group_closed, custody.processGroupTerminationObserved === true],
    [diagnostic.boot_unchanged, execution.boot_after === launch.boot],
    ...(diagnostic.schema === 'VidaContourStageOutcome/v2'
      ? ([
          [diagnostic.source_commit, launch.commit],
          [JSON.stringify(diagnostic.execution_image), JSON.stringify(launch.execution_image)],
          [JSON.stringify(diagnostic.execution_image), JSON.stringify(execution.execution_image)],
          [diagnostic.image_inputs_unchanged, execution.image_inputs_unchanged],
        ] as const)
      : ([
          [diagnostic.commit_unchanged, execution.commit_after === launch.commit],
          [diagnostic.clean_inputs, execution.tracked_status_after === ''],
        ] as const)),
    [diagnostic.elapsed_ms, execution.elapsed_ms],
  ];

  if (observations.some(([observed, expected]) => observed !== expected))
    throw new Error('Stage outcome differs from its retained scope or terminal custody.');

  return contourAttempts(report, { artifact: file, commit, recorded_at });
}

async function readCampaignNative(file: string, packageRoot: string) {
  const bytes = await readBoundedMutationArtifact(path.dirname(file), path.basename(file), mutationArtifactByteLimit);
  const report: unknown = JSON.parse(fatalDecoder.decode(bytes));

  if (!isRecord(report) || !isRecord(report.binding) || !isStringValue(report.binding.partition))
    throw new Error('Native report does not bind a declared partition.');
  const partitionName = report.binding.partition;
  const partition = mutationPartitions().find((row) => row.name === partitionName);

  if (!partition || partition.environment === 'static' || partition.environment === 'retired')
    throw new Error('Native report does not bind an active executable partition.');

  return readNativeMutationPartitionProof({
    packageRoot,
    artifactDirectory: path.dirname(file),
    report,
    expectedPartition: partition,
  });
}

async function verifyCampaignMetrics(
  root: string,
  validated: Awaited<ReturnType<typeof validateFocusedCoverageCounters>>,
  digest: string,
) {
  if (validated.report_sha256 !== digest) throw new Error('Campaign coverage bytes changed during validation.');
  const { focusedCoverageDiagnosticReport } = await import('./run-bun-coverage.ts');
  const { inputs, report, coverage, canonical_source_maps: sourceMaps } = validated;

  const functions = new Map(
    inputs.sources.map(({ path: file }) => [file, functionInventory(inputs.input_bytes[file]!.toString('utf8'), file)]),
  );

  const projected = focusedCoverageDiagnosticReport({ root, inputs, report, coverage, sourceMaps, functions });

  if (canonicalJson(structuredJsonValue(projected.metrics)) !== canonicalJson(structuredJsonValue(report.metrics)))
    throw new Error('Campaign metrics differ from validated shard counters and Source.');
}

export async function campaignEvidence(
  attempts: ReturnType<typeof contourAttempts>,
  packageRoot: string,
  retainedImage: (partition: MutationPartition) => Promise<QualityExecutionImage>,
) {
  const measured = new Map<string, ReturnType<typeof measurementRows>>();

  for (const row of attempts) {
    if (row.lane !== 'coverage') continue;
    const { value, sha256 } = load(row.artifact, true);
    const receipt = { commit: row.commit, artifact: row.artifact, recorded_at: row.recorded_at };
    const [observed] = contourAttempts(value, receipt, sha256);

    if (!observed || canonicalJson(observed) !== canonicalJson(row))
      throw new Error('Campaign coverage differs from retained evidence.');
    const outcome = coverageRun(row.artifact, value);
    const terminal = contourRecord(outcome.value);

    if (
      terminal.status !== 'BLOCKED' ||
      terminal.phase !== 'complete' ||
      terminal.execution_complete !== true ||
      terminal.reservation_safe_to_release !== true ||
      terminal.report_rejected !== false ||
      terminal.report_validated !== null ||
      terminal.quality_complete !== false ||
      terminal.original_error_diagnostic !== null
    )
      throw new Error('Campaign coverage outcome is not a completed focused diagnostic.');

    const partition = mutationPartitions().find((entry) => entry.name === row.contour);

    if (!partition?.tests) throw new Error('Unregistered campaign coverage selection.');
    const root = path.resolve(path.dirname(row.artifact), '../../..');

    const expected = path.join(
      root,
      'coverage',
      'bun-unified',
      'diagnostics',
      outcome.runId + '.focused-coverage.json',
    );

    if (path.resolve(row.artifact) !== expected) throw new Error('Campaign coverage path is not canonical.');
    const image = root === packageRoot ? undefined : await retainedImage(partition);

    if (image && root !== image.packageRoot) throw new Error('Campaign coverage path differs from retained image.');

    const validated = await validateFocusedCoverageCounters(
      expected,
      root,
      {
        mode: 'focused-diagnostic',
        contour: partition.name,
        sources: mutationPartitionSources(partition),
        tests: partition.tests,
      },
      image,
    );

    await verifyCampaignMetrics(root, validated, sha256);
    measured.set(sha256, measurementRows(value, 'coverage'));
  }

  for (const row of attempts) {
    if (row.lane === 'coverage') continue;
    const receipt = { commit: row.commit, artifact: row.artifact, recorded_at: row.recorded_at };

    if (row.lane === 'native-mutation') {
      const native = nativeMutationAttempt(await readCampaignNative(row.artifact, packageRoot), receipt);

      if (canonicalJson(native) !== canonicalJson(row)) throw new Error('Campaign native proof differs.');
      continue;
    }

    const value = load(row.artifact);
    const observed = contourAttempts(value, receipt);

    if (!observed.some((attempt) => canonicalJson(attempt) === canonicalJson(row)))
      throw new Error('Campaign proof differs from retained evidence.');

    if (row.lane !== 'frozen-crap') continue;
    const paired = row.coverage_binding && measured.get(row.coverage_binding.report_sha256);

    if (!paired) throw new Error('Campaign CRAP lacks matching coverage.');
    verifyScopedBudget(
      contourRecord(value),
      path.resolve(packageRoot, '../..'),
      row.sources.map((source) => source.path),
    );
    assertMatchingMeasurements(paired, measurementRows(value, 'frozen-crap'));
  }
}

/** Single final-check owner publishes after terminal producers; never called by build/install or a Git hook. */
export function runContourProgress(
  args: string[],
  root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  qualifiedNativeAttempts: ReturnType<typeof contourAttempts> = [],
): string {
  let output = outputRoot(root);
  let snapshotPath: string | undefined;
  let inspectedFile: string | undefined;
  let commit = 'not-captured';
  let recordedAt = new Date().toISOString();
  const reports: { file: string; pair: boolean }[] = [];
  const selections: { file: string; value: unknown }[] = [];

  for (let index = 0; index < args.length; index++) {
    const name = args[index];
    const value = args[++index];

    if (!value)
      throw new Error(
        'Expected --report, --coverage-run, --selection, --snapshot, --output, --commit, --file or --at with a value.',
      );

    if (name === '--report' || name === '--coverage-run')
      reports.push({ file: path.resolve(value), pair: name === '--coverage-run' });
    else if (name === '--selection') selections.push({ file: path.resolve(value), value: load(path.resolve(value)) });
    else if (name === '--snapshot') snapshotPath = path.resolve(value);
    else if (name === '--output') output = path.resolve(value);
    else if (name === '--commit') commit = value;
    else if (name === '--file') inspectedFile = value;
    else if (name === '--at') recordedAt = value;
    else throw new Error('Unknown contour option: ' + name);
  }

  const target = path.join(output, 'CONTOUR-STATUS.json');

  if (snapshotPath && !existsSync(snapshotPath)) throw new Error('Missing explicit contour snapshot: ' + snapshotPath);
  const readTarget = snapshotPath === target || (!inspectedFile && existsSync(target));
  let snapshot = mergeContourProgress(readTarget ? load(target) : empty, []);

  if (snapshotPath && snapshotPath !== target)
    snapshot = mergeContourProgress(snapshot, mergeContourProgress(load(snapshotPath), []).attempts);
  const incoming: ReturnType<typeof contourAttempts> = [...qualifiedNativeAttempts];
  const observations = path.join(outputRoot(root), 'observations');

  if (!inspectedFile && existsSync(observations)) {
    const names = readdirSync(observations)
      .filter((name) => name.endsWith('.json'))
      .sort();

    if (names.length > 10000) throw new Error('Contour observation count exceeds bound.');

    for (const name of names) {
      const observation = mergeContourProgress(load(path.join(observations, name)), []);
      incoming.push(...observation.attempts);
    }
  }

  const coverageRuns: unknown[] = [];
  const testRuns: unknown[] = [];
  const mayCompareMeasurements = reports.some(({ pair }) => pair) && reports.some(({ pair }) => !pair);

  const coverageMeasurements: {
    attempt: ReturnType<typeof contourAttempts>[number];
    rows: ReturnType<typeof measurementRows>;
  }[] = [];

  const scopedMeasurements: typeof coverageMeasurements = [];

  const fileObservations: {
    attempt: ReturnType<typeof contourAttempts>[number];
    observation: NonNullable<ReturnType<typeof coverageFileObservation>>;
  }[] = [];

  for (const { file, pair } of reports) {
    const { value, sha256 } = pair ? load(file, true) : { value: load(file), sha256: undefined };

    if (!pair && isFuzzRun(value)) {
      incoming.push(
        fuzzContourAttempt(readRetainedFuzzRun(file, value), { artifact: file, commit, recorded_at: recordedAt }),
      );
      continue;
    }

    const attempts = contourAttempts(
      withSelections(value, selections),
      {
        artifact: file,
        commit,
        recorded_at: recordedAt,
      },
      sha256,
    );

    incoming.push(...attempts);

    if (mayCompareMeasurements && !pair && attempts.some((attempt) => attempt.lane === 'frozen-crap')) {
      const rows = measurementRows(value, 'frozen-crap');

      for (const attempt of attempts) {
        if (attempt.lane === 'frozen-crap') scopedMeasurements.push({ attempt, rows });
      }
    }

    if (
      !pair &&
      isRecord(value) &&
      value.schema === 'VidaBunCoverageOperationOutcome/v1' &&
      isStringValue(value.run_id)
    ) {
      const testCases = readCoverageTestCases(value.test_cases, value.run_id);

      if (testCases) testRuns.push({ run_id: value.run_id, operation_status: value.status, test_cases: testCases });
    }

    if (pair) {
      const outcome = coverageRun(file, value);

      const outcomeAttempts = contourAttempts(outcome.value, {
        artifact: outcome.file,
        commit,
        recorded_at: recordedAt,
      });

      incoming.push(...outcomeAttempts);
      const rows = mayCompareMeasurements ? measurementRows(value, 'coverage') : [];

      for (const attempt of attempts) {
        if (mayCompareMeasurements) coverageMeasurements.push({ attempt, rows });
        const operationStatus = outcomeAttempts[0]!.status;

        const testCases = readCoverageTestCases(outcome.value.test_cases, attempt.run_id, {
          manifest_sha256: attempt.coverage_binding?.manifest_sha256,
          tests: attempt.selected_tests,
        });

        if (inspectedFile) {
          const observation = coverageFileObservation(inspectedFile, value, attempt, operationStatus, testCases);

          if (observation) fileObservations.push({ attempt, observation });
          continue;
        }

        const coverageRun = {
          contour: attempt.contour,
          run_id: attempt.run_id,
          coverage: attempt.coverage,
          max_cc: attempt.max_cc,
          max_entry_crap: attempt.max_entry_crap,
          operation_status: operationStatus,
        };

        if (testCases) Object.assign(coverageRun, { test_cases: testCases });
        coverageRuns.push(coverageRun);
      }
    }
  }

  for (const coverage of coverageMeasurements) {
    for (const scoped of scopedMeasurements) {
      if (coverage.attempt.contour === scoped.attempt.contour && compatibleFrozenCrap(coverage.attempt, scoped.attempt))
        assertMatchingMeasurements(coverage.rows, scoped.rows);
    }
  }

  snapshot = mergeContourProgress(snapshot, incoming);

  if (inspectedFile) {
    if (!fileObservations.length) throw new Error('File inspection requires a matching --coverage-run.');

    const observations = fileObservations.map(({ attempt, observation }) => ({
      ...observation,
      contour_proofs: matchingContourProofs(attempt, snapshot),
    }));

    return JSON.stringify({ schema: 'VidaContourFileView/v1', file: inspectedFile, observations }) + '\n';
  }

  const report = publishSnapshot(output, snapshot);

  const summary = {
    schema: snapshot.schema,
    attempts: snapshot.attempts.length,
    report,
  };

  if (coverageRuns.length) Object.assign(summary, { coverage_runs: coverageRuns });

  if (testRuns.length) Object.assign(summary, { test_runs: testRuns });

  return JSON.stringify(summary) + '\n';
}

export async function writeContourOutput(
  stream: 'stdout' | 'stderr',
  text: string,
  write: (target: typeof Bun.stdout, value: string) => Promise<number> = async (target, value) =>
    Bun.write(target, value),
): Promise<void> {
  // An empty Bun.write truncates its target, which a Windows pipe rejects with EINVAL.
  if (text === '') return;

  if ((await write(stream === 'stdout' ? Bun.stdout : Bun.stderr, text)) !== Buffer.byteLength(text))
    throw new Error(`Incomplete contour ${stream} output.`);
}

/** Native reports enter the synchronous publisher only after persisted-reader qualification. */
export async function runContourProgressWithNative(
  args: string[],
  root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  options: { onPublished?: () => void; writeOutput?: typeof writeContourOutput } = {},
): Promise<void> {
  const nativeFiles: string[] = [];
  const stageOutcomeFiles: string[] = [];
  const ordinary: string[] = [];

  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--native-report' || args[index] === '--stage-outcome') {
      const option = args[index]!;
      const file = args[++index];

      if (!file) throw new Error('Expected ' + option + ' with a value.');
      (option === '--native-report' ? nativeFiles : stageOutcomeFiles).push(path.resolve(file));
    } else ordinary.push(args[index]!);
  }

  const commitIndex = ordinary.lastIndexOf('--commit');
  const atIndex = ordinary.lastIndexOf('--at');
  const commit = commitIndex >= 0 ? (ordinary[commitIndex + 1] ?? 'not-captured') : 'not-captured';
  const recorded_at = atIndex >= 0 ? (ordinary[atIndex + 1] ?? new Date().toISOString()) : new Date().toISOString();
  const packageRoot = root;
  const attempts: ReturnType<typeof contourAttempts> = [];

  for (const file of stageOutcomeFiles) attempts.push(...readStageOutcome(file, commit, recorded_at));

  for (const file of nativeFiles) {
    attempts.push(
      nativeMutationAttempt(await readCampaignNative(file, packageRoot), { artifact: file, commit, recorded_at }),
    );
  }

  const output = runContourProgress(ordinary, root, attempts);
  options.onPublished?.();
  await (options.writeOutput ?? writeContourOutput)('stdout', output);
}

if (import.meta.main) await runContourProgressWithNative(process.argv.slice(2));
