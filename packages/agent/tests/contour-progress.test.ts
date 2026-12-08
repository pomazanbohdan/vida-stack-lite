import { expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  contourAttempts,
  contourAttemptMaximum,
  contourCoverageSatisfied,
  matchingContourProofs,
  mergeContourProgress,
  nativeMutationAttempt,
  renderContourProgress,
  serializeContourProgress,
  selectContourCampaign,
  reviewedDataOnlyClosure,
} from '../tooling/contour-progress.ts';
import type { NativeMutationProjection } from '../tooling/contour-progress.ts';
import {
  recordContourReport,
  runContourProgress,
  runContourProgressWithNative,
  readContourArtifact,
  repackContourProgressSnapshot,
} from '../tooling/contour-progress-cli.ts';
import { campaignReportArguments } from '../tooling/contour-campaign.ts';
import { mutationPartitions } from '../tooling/mutation-partitions.ts';
import { expectAsyncReturned, expectRejection } from './helpers/expect-rejection.ts';
import { canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import { crapApplicabilityReceiptFixture } from './helpers/crap-applicability-fixture.ts';
import { labelCoverageTestCases } from '../tooling/captured-module-contents.ts';
import { captureCoverageTestCases, readCoverageTestCases } from '../tooling/coverage-test-cases.ts';
import type { CoverageProducerOutcome } from '../tooling/run-bun-coverage.ts';
import { testRegistrationSites } from '../tooling/test-function-audit.ts';
import { fuzzResultFile, fuzzTerminalReceipt } from '../tooling/fuzz-evidence.ts';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';

const activeCount = mutationPartitions().filter((row) => row.environment !== 'static').length;
const oneOfActive = '**1/' + activeCount + '**';
const zeroOfActive = '**0/' + activeCount + '**';

// Projection-only fixture subjects; these are not production coverage or confirmed mutation evidence.
const digest = (file: string, hash = 'a') => ({ path: file, sha256: hash.repeat(64) });
const receipt = {
  artifact: '/retained/report.json',
  commit: 'fixture-commit',
  recorded_at: '2026-10-15T00:00:00.000Z',
};
const empty = { schema: 'VidaContourProgress/v1', attempts: [] };

test('native case outcomes bind dynamic, parameterized, and same-line tests to their own AST sites', async () => {
  const source = [
    'import { describe, test as run } from "bun:test";',
    'for (const item of [1, 2]) run(`repeated ${item % 1}`, () => {});',
    'run.each([[1], [2]])("row %d", () => {});',
    'run("same line", () => {}); run("same line", () => {});',
    'run.skip("skipped", () => {});',
    'run("failed", () => { throw new Error("fixture failure"); });',
    "const alias = run; alias('unbound &quot; \"<&>', () => {});",
    'function shadow(run: (name: string) => void) { run("shadowed"); }',
    'shadow(() => {});',
    'const fixture = (title: string, grouped: boolean) => {',
    '  if (grouped) describe(() => { run(title, () => {}); });',
    '  else run(title, () => {});',
    '};',
    'fixture("wrapped", true); fixture("wrapped", true); fixture("ungrouped", false);',
    'function hidden(fixture: (title: string) => void) { fixture("hidden"); }',
    'hidden(() => {});',
    'const rewritten = (title: string) => run(title.toUpperCase(), () => {});',
    'rewritten("rewritten");',
    'const changed = (title: string) => { title = "changed"; run(title, () => {}); };',
    'changed("renamed");',
  ].join('\n');
  const root = mkdtempSync(path.join(tmpdir(), 'contour-case-results-'));
  const file = 'case.test.ts';
  const runId = 'case-evidence';
  const captured = digest(file);
  const sites = testRegistrationSites(source, file).map((site, index) => ({ ...site, id: index + 1 }));
  expect(sites).toHaveLength(11);
  const plan = { [file]: { ...captured, sites } };
  let passed = false;
  try {
    const labeled = labelCoverageTestCases(source, runId, plan[file]);
    expect(labeled.split('\n')).toHaveLength(source.split('\n').length);
    writeFileSync(path.join(root, file), labeled);
    const processResult = spawnSync(
      process.execPath,
      ['test', '--no-env-file', '--reporter=junit', '--reporter-outfile=suite.junit.xml', './' + file],
      { cwd: root, timeout: 4_000, windowsHide: true, encoding: 'utf8' },
    );
    expect(processResult.error).toBeUndefined();
    expect(processResult.status).toBe(1);
    const manifestSha256 = 'b'.repeat(64);
    const junit = {
      path: 'coverage/bun-unified/diagnostics/runs/' + runId + '/processes/suite.junit.xml',
      tests: [file],
      bytes: readFileSync(path.join(root, 'suite.junit.xml')),
    };
    const outcome: CoverageProducerOutcome = {
      shard_id: 'completed',
      status: processResult.status,
      signal: processResult.signal,
      error: null,
      unknown: false,
      producer_pid: processResult.pid,
      launch_attempted: true,
      producerTerminalKnown: true,
      directProducerAccounted: true,
      resourceSafeToAdvance: false,
    };
    const input = { runId, manifestSha256, plan, outcomes: [outcome], readReport: () => junit };
    const observed = await captureCoverageTestCases(input);
    if (!observed) throw new Error('Completed case fixture must produce observed results.');
    const sitesFor = (pattern: RegExp) => observed.cases.filter((row) => pattern.test(row.name)).map((row) => row.site);
    expect(sitesFor(/^repeated 0$/u)).toEqual([1, 1]);
    expect(sitesFor(/^row [12]$/u)).toEqual([2, 2]);
    expect(new Set(sitesFor(/^same line$/u))).toEqual(new Set([3, 4]));
    const origins = new Map(sites.map(({ id, start, end }) => [id, source.slice(start, end)]));
    const wrapped = sitesFor(/^(?:wrapped|ungrouped)$/u);
    expect(wrapped).toHaveLength(3);
    expect(new Set(wrapped).size).toBe(3);
    for (const site of wrapped) expect(origins.get(site!)).toStartWith('fixture(');
    const rewritten = sitesFor(/^(?:REWRITTEN|changed)$/u);
    expect(rewritten).toHaveLength(2);
    for (const site of rewritten) expect(origins.get(site!)).toStartWith('run(');
    expect(observed.cases).toContainEqual({ test_file: file, site: 5, name: 'skipped', outcome: 'skipped' });
    expect(observed.cases).toContainEqual({ test_file: file, site: 6, name: 'failed', outcome: 'failed' });
    expect(observed.cases).toContainEqual({
      test_file: file,
      site: null,
      name: 'unbound &quot; "<&>',
      outcome: 'passed',
    });
    expect(readCoverageTestCases(observed, runId, { manifest_sha256: manifestSha256, tests: [captured] })).toEqual(
      observed,
    );
    expect(() =>
      readCoverageTestCases(observed, runId, {
        manifest_sha256: manifestSha256,
        tests: [digest(file, 'e')],
      }),
    ).toThrow('diagnostic input binding');
    const foreign = Buffer.from(junit.bytes.toString('utf8').replace(':case-evidence:1]', ':case-evidence:100]'));
    await expectRejection(
      captureCoverageTestCases({ ...input, readReport: () => ({ ...junit, bytes: foreign }) }),
      'marker does not bind',
    );
    const pendingFile = digest('pending.test.ts');
    const pending: CoverageProducerOutcome = {
      ...outcome,
      shard_id: 'timed-out',
      status: null,
      signal: 'SIGKILL',
      producer_pid: processResult.pid + 1,
      unknown: true,
      timeout_observed: true,
    };
    const reads: string[] = [];
    const partial = await captureCoverageTestCases({
      ...input,
      plan: { ...plan, [pendingFile.path]: { ...pendingFile, sites: [] } },
      outcomes: [pending, outcome, { ...outcome, shard_id: 'unaccounted', directProducerAccounted: false }],
      readReport(shardId) {
        reads.push(shardId);
        return junit;
      },
    });
    expect(reads).toEqual(['completed']);
    expect(partial).toEqual(observed);
    expect(() =>
      readCoverageTestCases(partial, runId, { manifest_sha256: manifestSha256, tests: [captured, pendingFile] }),
    ).toThrow('diagnostic input binding');
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true });
  }
});

test('shared contour reads bound native allocation even for a huge sparse artifact', () => {
  const deadline = performance.now() + 5_000;
  const root = mkdtempSync(path.join(tmpdir(), 'contour-bounded-artifact-'));
  const file = path.join(root, 'artifact');
  let passed = false;
  try {
    const exact = Buffer.from([0, 1, 255]);
    writeFileSync(file, exact);
    expect(readContourArtifact(file, exact.length)).toEqual(exact);
    writeFileSync(file, '');
    truncateSync(file, 1024 ** 3);
    const allocate = Buffer.allocUnsafe.bind(Buffer);
    const allocations: number[] = [];
    const allocating = spyOn(Buffer, 'allocUnsafe').mockImplementation((size) => {
      allocations.push(size);
      return allocate(size);
    });
    let failure: { error: unknown } | undefined;
    try {
      readContourArtifact(file, 16);
    } catch (error) {
      failure = { error };
    } finally {
      allocating.mockRestore();
    }
    expect(failure?.error).toBeInstanceOf(Error);
    expect(String(failure?.error)).toMatch(/limit/u);
    expect(allocations.length).toBeGreaterThan(0);
    expect(allocations.every((size) => size <= 17)).toBe(true);
    passed = true;
  } finally {
    if (passed && performance.now() < deadline) rmSync(root, { recursive: true });
    else console.error('Retained bounded contour artifact fixture: ' + root);
  }
});

function dataOnlyProjectionFixture() {
  const applicability = crapApplicabilityReceiptFixture();
  const { read } = nativeProjectionFixture();
  const report = {
    ...coverage(),
    run_id: applicability.run_id,
    manifest_sha256: applicability.manifest_sha256,
    sources: applicability.sources,
    test_inputs: applicability.test_inputs,
    tool_inputs: applicability.tool_inputs,
    module_inputs: applicability.module_inputs,
    test_selection: applicability.test_selection,
    metrics: [
      {
        file: applicability.sources[0]!.path,
        functions: [],
        coverage: {
          functions: { covered: 0, total: 0 },
          branches: { covered: 0, total: 0 },
          lines: { covered: 4, total: 4 },
          statements: { covered: 4, total: 4 },
        },
      },
    ],
  };
  read.report.binding.partition = applicability.contour;
  read.report.binding.partition_sources = applicability.sources;
  read.report.tests = applicability.test_selection.tests;
  read.proof.binding = structuredClone(read.report.binding);
  read.descriptor = {
    test_inputs: applicability.test_inputs,
    tool_inputs: applicability.tool_inputs,
    partition_source_inputs: applicability.sources,
  };
  read.context.source_inputs = applicability.module_inputs;
  const native = nativeMutationAttempt(read, receipt);
  return mergeContourProgress(empty, [
    ...contourAttempts(report, receipt, applicability.coverage_report_sha256),
    ...contourAttempts(applicability, receipt),
    native,
  ]);
}

test('reviewed data-only closure remains separate from numeric maxima and triples', () => {
  const snapshot = dataOnlyProjectionFixture();
  const closure = reviewedDataOnlyClosure(
    snapshot.attempts.filter((row) => row.lane === 'coverage'),
    snapshot.attempts.filter((row) => row.lane === 'native-mutation'),
    snapshot.attempts.filter((row) => row.lane === 'crap-applicability'),
  );
  expect(closure).toHaveLength(3);
  expect(contourAttemptMaximum(closure![0])).toBe(false);
  expect(contourAttemptMaximum(closure![2])).toBe(false);
  const report = renderContourProgress(snapshot);
  expect(report).toContain('full native closures: **1**; excluded from numeric triples');
  expect(report).toContain(`local triples with scoped frozen CRAP: ${zeroOfActive}`);
  expect(
    selectContourCampaign(snapshot, 'unclosed', receipt.commit).some((row) => row.name === 'bun-fs-safe-attestation'),
  ).toBe(false);
});

test.each([
  'missing native',
  'partial native',
  'unknown native',
  'legacy native',
  'coverage hash',
  'manifest hash',
  'tools',
  'tests',
  'module',
  'selection',
  'function',
  'branch',
  'uncovered',
  'empty data',
  'numeric NA',
])('reviewed data-only closure rejects incompatible %s evidence', (scenario) => {
  const snapshot = dataOnlyProjectionFixture();
  const current = snapshot.attempts.find((row) => row.lane === 'coverage')!;
  const native = snapshot.attempts.find((row) => row.lane === 'native-mutation')!;
  const applicability = snapshot.attempts.find((row) => row.lane === 'crap-applicability')!;
  switch (scenario) {
    case 'missing native':
      break;
    case 'partial native':
      native.killed = 1;
      break;
    case 'unknown native':
      native.status = 'UNKNOWN';
      break;
    case 'legacy native':
      native.lane = 'mutation';
      break;
    case 'coverage hash':
      applicability.coverage_binding!.report_sha256 = 'f'.repeat(64);
      break;
    case 'manifest hash':
      applicability.coverage_binding!.manifest_sha256 = 'f'.repeat(64);
      break;
    case 'tools':
      applicability.tools = [digest('foreign-tool')];
      break;
    case 'tests':
      applicability.tests = [digest('foreign-test')];
      break;
    case 'module':
      applicability.closure = [digest('foreign-module')];
      break;
    case 'selection':
      applicability.selected_tests = [digest('foreign-test')];
      break;
    case 'function':
      current.coverage!.functions = { total: 1, covered: 1 };
      break;
    case 'branch':
      current.coverage!.branches = { total: 1, covered: 1 };
      break;
    case 'uncovered':
      current.coverage!.lines.covered--;
      break;
    case 'empty data':
      current.coverage!.lines = { total: 0, covered: 0 };
      break;
    case 'numeric NA':
      applicability.max_cc = applicability.max_entry_crap = 0;
      break;
  }
  expect(
    reviewedDataOnlyClosure([current], scenario === 'missing native' ? [] : [native], [applicability]),
  ).toBeUndefined();
});
const nativeArtifact = (file: string, hash = 'e') => ({ file, bytes: 1, sha256: hash.repeat(64) });
function nativeProjectionFixture() {
  const c = coverage();
  const partition = mutationPartitions().find((row) => row.name === 'main-runtime-timing')!;
  const source = digest('src/runtime-timing.ts');
  const testRows = partition.tests!.map((file) => digest(file));
  const toolRows = [digest('bun.lock')];
  const binding = {
    run_id: 'native-run-1',
    partition: partition.name,
    input_fingerprint: 'a'.repeat(64),
    source_fingerprint: 'b'.repeat(64),
    test_fingerprint: 'c'.repeat(64),
    tool_fingerprint: 'd'.repeat(64),
    partition_sources: [source],
  };
  const read: NativeMutationProjection = {
    report: {
      binding,
      tests: partition.tests!,
      schema: 'CandidateNativeMutationReport/v1',
      producer_kind: 'native-instrumenter-batches/v1',
      qualification_scope: 'partition',
      full_qualification: false,
      status: 'pilot-pass',
      required_effective_score: 1,
      non_killed: [],
      unknown_mutants: [],
      killed: 2,
      mutants: 2,
      effective_score: 1,
      native_partition_proof: nativeArtifact('proof.json'),
    },
    proof: {
      schema: 'NativeMutationPartitionProof/v1',
      binding: structuredClone(binding),
      qualification_scope: 'partition',
      full_qualification: false,
      mutants: ['1', '2'].map((local_id) => ({
        identity: 'fixture#mutant-' + local_id,
        local_id,
        outcome: 'assertion-confirmed-killed' as const,
        runner_receipt: nativeArtifact('runner-' + local_id + '.json'),
        launcher_receipt: nativeArtifact('launcher-' + local_id + '.json'),
      })),
      universe_sha256: 'f'.repeat(64),
    },
    validation_context: nativeArtifact('context.json', 'a'),
    descriptor: { test_inputs: testRows, tool_inputs: toolRows, partition_source_inputs: [source] },
    context: { source_inputs: [source, digest('src/runtime-config.ts')] },
  };
  c.run_id = 'native-coverage-1';
  c.test_selection.contour = partition.name;
  c.test_selection.tests = partition.tests!;
  c.test_inputs = testRows;
  c.tool_inputs = toolRows;
  c.sources = [source];
  c.module_inputs = [source, digest('src/runtime-config.ts')];
  c.metrics[0]!.file = source.path;
  return { c, read, partition };
}

test('synthetic reader projection forms an exact local native pair and replays immutably', async () => {
  const { c, read } = nativeProjectionFixture();
  const attempt = nativeMutationAttempt(read, { ...receipt, artifact: '/retained/native-report.json' });
  expect(attempt).toMatchObject({
    lane: 'native-mutation',
    producer_schema: 'CandidateNativeMutationReport/v1',
    status: 'pilot-pass',
    accepted: true,
    killed: 2,
    mutants: 2,
    native_provenance: { universe_sha256: 'f'.repeat(64) },
  });
  const coverageAttempt = boundCoverage(c)[0]!;
  const crap = frozenCrap(c);
  crap.contour = 'main-runtime-timing';
  crap.original_sources = [digest('src/runtime-timing.ts')];
  const snapshot = mergeContourProgress(empty, [coverageAttempt, attempt, ...contourAttempts(crap, receipt)]);
  expect(mergeContourProgress(snapshot, [attempt])).toEqual(snapshot);
  expect(matchingContourProofs(coverageAttempt, snapshot).mutation).toEqual([
    {
      run_id: attempt.run_id,
      artifact: attempt.artifact,
      status: 'pilot-pass',
      accepted: true,
      confirmed_killed: 2,
      mutants: 2,
    },
  ]);
  expect(renderContourProgress(snapshot)).toContain(
    '2/2 (pilot-pass; reader-validated native assertion-confirmed partition proof; local only)',
  );
  expect(renderContourProgress(snapshot)).toContain(
    'Historical complete coverage + assertion-confirmed mutation pair closures: **1/' + activeCount + '**',
  );
  expect(renderContourProgress(snapshot)).toContain(
    'Separate same-coverage-run local triples with scoped frozen CRAP: **1/' + activeCount + '**.',
  );
  const foreignReceipt = { ...receipt, commit: 'other-commit' };
  const hostCoverage = coverage();
  const mixed = mergeContourProgress(snapshot, [
    ...boundCoverage(hostCoverage, foreignReceipt),
    ...contourAttempts(retiredCoverage(), receipt),
    ...contourAttempts(mutation(), foreignReceipt),
    ...contourAttempts(frozenCrap(hostCoverage), foreignReceipt),
  ]);
  const currentUnclosed = selectContourCampaign(mixed, 'unclosed', receipt.commit).map((row) => row.name);
  expect(currentUnclosed).not.toContain('main-runtime-timing');
  expect(currentUnclosed).toContain('main-host');
  const foreignUnclosed = selectContourCampaign(mixed, 'unclosed', foreignReceipt.commit).map((row) => row.name);
  expect(foreignUnclosed).toContain('main-runtime-timing');
  expect(foreignUnclosed).not.toContain('main-host');
  expect(selectContourCampaign(mixed, 'all', receipt.commit)).toHaveLength(activeCount);
  const mixedReport = renderContourProgress(mixed);
  expect(mixedReport).toContain('main-contracts (retired)');
  expect(mixedReport).toContain(
    'Separate same-coverage-run local triples with scoped frozen CRAP: **2/' + activeCount + '**.',
  );
  for (const foreignLane of ['coverage', 'mutation'] as const) {
    const splitCommit = mergeContourProgress(empty, [
      ...boundCoverage(hostCoverage, foreignLane === 'coverage' ? foreignReceipt : receipt),
      ...contourAttempts(mutation(), foreignLane === 'mutation' ? foreignReceipt : receipt),
      ...contourAttempts(frozenCrap(hostCoverage), receipt),
    ]);
    for (const commit of [receipt.commit, foreignReceipt.commit])
      expect(selectContourCampaign(splitCommit, 'unclosed', commit).map((row) => row.name)).toContain('main-host');
  }
  const sameRunStryker = {
    ...attempt,
    lane: 'mutation' as const,
    producer_schema: 'CandidateMutationReport/v4',
  };
  delete sameRunStryker.native_provenance;
  const split = mergeContourProgress(snapshot, [sameRunStryker]);
  expect(split.attempts.filter((row) => row.contour === attempt.contour && row.run_id === attempt.run_id)).toHaveLength(
    2,
  );
  for (const change of ['binding', 'proof', 'context', 'universe', 'closure'] as const) {
    const changed = structuredClone(attempt);
    if (change === 'binding') changed.native_provenance!.binding_fingerprints.input_fingerprint = '0'.repeat(64);
    if (change === 'proof') changed.native_provenance!.proof_artifact.sha256 = '0'.repeat(64);
    if (change === 'context') changed.native_provenance!.context_artifact.sha256 = '0'.repeat(64);
    if (change === 'universe') changed.native_provenance!.universe_sha256 = '0'.repeat(64);
    if (change === 'closure') changed.closure[0]!.sha256 = '0'.repeat(64);
    await expectRejection(
      Promise.resolve().then(() => mergeContourProgress(snapshot, [changed])),
      /Conflicting contour run/,
    );
  }
  const splitBinding = structuredClone(read);
  Object.assign(splitBinding.proof.binding, { input_fingerprint: '0'.repeat(64) });
  expect(() => nativeMutationAttempt(splitBinding, { ...receipt, artifact: '/retained/native-report.json' })).toThrow(
    'Native mutation projection does not preserve the reader-validated partition pilot contract.',
  );
  const changedStatus = structuredClone(read);
  Object.assign(changedStatus.report, { status: 'unknown' });
  expect(() => nativeMutationAttempt(changedStatus, { ...receipt, artifact: '/retained/native-report.json' })).toThrow(
    'Native mutation projection does not preserve the reader-validated partition pilot contract.',
  );
});

test('raw native reports remain rejected by the ordinary --report CLI route', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-native-raw-report-'));
  try {
    const file = path.join(root, 'native-report.json');
    writeFileSync(file, JSON.stringify({ schema: 'CandidateNativeMutationReport/v1' }));
    expect(() => runContourProgress(['--report', file, '--output', path.join(root, 'out')], root)).toThrow(
      'Native mutation reports require the validated --native-report route.',
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('native report CLI routes the candidate through the bounded proof reader and rejects an invalid envelope', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-native-reader-route-'));
  try {
    const file = path.join(root, 'candidate.json');
    writeFileSync(
      file,
      JSON.stringify({ schema: 'CandidateNativeMutationReport/v1', binding: { partition: 'main-host' } }),
    );
    await expectRejection(
      runContourProgressWithNative(['--native-report', file, '--output', path.join(root, 'out')], root),
      /Candidate report is not an exact native partition pilot report/,
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('native CLI adapter uses the synchronous publisher last-value semantics for singleton metadata', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-native-cli-options-'));
  try {
    const report = path.join(root, 'coverage.json');
    const output = path.join(root, 'out');
    writeFileSync(report, JSON.stringify(coverage()));
    const later = '2026-10-15T02:00:00.000Z';
    await expectAsyncReturned(() =>
      runContourProgressWithNative(
        [
          '--report',
          report,
          '--commit',
          'earlier',
          '--at',
          receipt.recorded_at,
          '--commit',
          'later',
          '--at',
          later,
          '--output',
          output,
        ],
        root,
      ),
    );
    const snapshot = mergeContourProgress(
      JSON.parse(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')) as unknown,
      [],
    );
    expect(snapshot.attempts[0]).toMatchObject({ commit: 'later', recorded_at: later });
  } finally {
    rmSync(root, { recursive: true });
  }
});
function coverage() {
  return {
    schema: 'VidaBunFocusedCoverageDiagnostic/v1',
    qualification_scope: 'focused-diagnostic',
    full_qualification: false,
    function_coverage_kind: 'function-entry-binary',
    run_id: 'coverage-1',
    module_inputs: [digest('src/config/host-capability.ts'), digest('src/contracts/envelopes.ts')],
    test_selection: { contour: 'main-host', tests: ['tests/host-capability-boundary.test.ts'] },
    sources: [digest('src/config/host-capability.ts')],
    test_inputs: [digest('tests/host-capability-boundary.test.ts')],
    tool_inputs: [digest('bun.lock')],
    tool_fingerprint: 'b'.repeat(64),
    shards: [{ status: 0, signal: null, error: null, unknown: false }],
    metrics: [
      {
        file: 'src/config/host-capability.ts',
        coverage: Object.fromEntries(
          ['functions', 'lines', 'statements', 'branches'].map((name) => [name, { covered: 1, total: 1 }]),
        ),
        functions: [{ identity: 'fixture#function', complexity: 2, coverage: 1, crap: 2 }],
      },
    ],
  };
}

test.each(['PASS', 'FAIL', 'UNKNOWN', 'BLOCKED'])(
  'coverage-run imports the bound pair and preserves actual %s operation status',
  (status) => {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-run-pair-'));
    let passed = false;
    try {
      const report = {
        ...coverage(),
        source_fingerprint: 'c'.repeat(64),
        test_fingerprint: 'd'.repeat(64),
        manifest_sha256: 'e'.repeat(64),
      };
      const sourceFile = report.sources[0]!.path;
      const identity = sourceFile + '#fixture';
      report.metrics[0]!.functions[0]!.identity = identity;
      const reportBytes = JSON.stringify(report);
      const file = path.join(root, 'coverage.json');
      mkdirSync(path.join(root, 'operation-outcomes'));
      writeFileSync(file, reportBytes);
      const selected = report.test_inputs[0]!;
      const testCases =
        status === 'BLOCKED'
          ? {
              manifest_sha256: report.manifest_sha256,
              junit: [digest(`coverage/bun-unified/diagnostics/runs/${report.run_id}/processes/suite.junit.xml`)],
              files: [{ ...selected, sites: [{ id: 1, start: 20, end: 52, line: 3, column: 1 }] }],
              cases: [{ test_file: selected.path, site: 1, name: 'one case', outcome: 'passed' }],
            }
          : undefined;
      const outcomeFile = path.join(root, 'operation-outcomes', report.run_id + '.json');
      const outcome = {
        schema: 'VidaBunCoverageOperationOutcome/v1',
        run_id: report.run_id,
        status,
        selection: { contour: report.test_selection.contour, fingerprint: report.test_fingerprint },
        input_fingerprints: {
          source: report.source_fingerprint,
          tests: report.test_fingerprint,
          tools: report.tool_fingerprint,
        },
        ...(testCases ? { test_cases: testCases } : {}),
      };
      writeFileSync(outcomeFile, JSON.stringify(outcome));
      const output = path.join(root, 'published');
      const args = [
        ...campaignReportArguments([{ file, lane: 'coverage' }]),
        '--output',
        output,
        '--commit',
        receipt.commit,
      ];
      if (status === 'PASS')
        expect(
          campaignReportArguments([
            { file: 'coverage.json', lane: 'coverage' },
            { file: 'frozen.json', lane: 'frozen-crap' },
            { file: 'mutation.json', lane: 'mutation' },
          ]),
        ).toEqual(['--coverage-run', 'coverage.json', '--report', 'frozen.json', '--report', 'mutation.json']);
      runContourProgress(args, root);
      const bytes = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
      const snapshot = mergeContourProgress(JSON.parse(bytes) as unknown, []);
      expect(snapshot.attempts).toHaveLength(2);
      expect(snapshot.attempts.find((row) => row.lane === 'coverage-outcome')).toMatchObject({
        status,
        accepted: false,
      });
      expect(snapshot.attempts.find((row) => row.lane === 'coverage')).toMatchObject({
        coverage: { functions: { covered: 1, total: 1 } },
        commit: receipt.commit,
      });
      runContourProgress(args, root);
      expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(bytes);
      const unrelated = path.join(root, 'coverage/bun-unified/contours/observations');
      mkdirSync(unrelated, { recursive: true });
      writeFileSync(path.join(unrelated, 'unrelated.json'), 'not a diagnostic');
      const published = path.join(output, 'CONTOUR-STATUS.json');
      const inspect = [...args, '--file', sourceFile];
      const view = JSON.parse(runContourProgress(inspect, root)) as unknown;
      expect(view).toMatchObject({
        schema: 'VidaContourFileView/v1',
        file: sourceFile,
        observations: [
          {
            operation_status: status,
            coverage_status: 'focused-diagnostic',
            binding: { manifest_sha256: report.manifest_sha256, source_sha256: report.sources[0]!.sha256 },
            functions: [{ identity, complexity: 2, coverage: 1, crap: 2 }],
            ...(testCases ? { test_cases: testCases } : {}),
          },
        ],
      });
      expect(readFileSync(published, 'utf8')).toBe(bytes);
      if (testCases) {
        writeFileSync(
          outcomeFile,
          JSON.stringify({
            ...outcome,
            test_cases: { ...testCases, manifest_sha256: 'f'.repeat(64) },
          }),
        );
        expect(() => runContourProgress(inspect, root)).toThrow('diagnostic input binding');
        writeFileSync(outcomeFile, JSON.stringify(outcome));
      }
      const frozen = path.join(root, 'frozen.json');
      const mutations = path.join(root, 'mutation.json');
      const proof = {
        ...frozenCrap(report),
        coverage_report_sha256: new Bun.CryptoHasher('sha256').update(reportBytes).digest('hex'),
        manifest_sha256: report.manifest_sha256,
        functions: [{ ...frozenCrap(report).functions[0]!, current_identity: identity }],
      };
      writeFileSync(frozen, JSON.stringify(proof));
      writeFileSync(mutations, JSON.stringify(mutation()));
      const paired = [...inspect, '--report', frozen, '--report', mutations];
      expect(JSON.parse(runContourProgress(paired, root))).toMatchObject({
        observations: [
          {
            contour_proofs: {
              frozen_crap: [{ run_id: proof.run_id, status: 'scoped-proof-pass', accepted: true }],
              mutation: [{ run_id: 'mutation-1', mutants: 3, confirmed_killed: null }],
            },
          },
        ],
      });
      writeFileSync(
        frozen,
        JSON.stringify({
          ...proof,
          functions: [{ ...proof.functions[0]!, complexity: 1, crap: 1 }],
        }),
      );
      expect(() => runContourProgress(paired, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
      expect(() => runContourProgress(['--report', frozen, ...inspect], root)).toThrow(
        'Scoped CRAP measurements differ from bound coverage.',
      );
      writeFileSync(
        frozen,
        JSON.stringify({
          ...proof,
          functions: [{ ...proof.functions[0]!, current_identity: `${sourceFile}#foreign` }],
        }),
      );
      expect(() => runContourProgress(paired, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
      expect(readFileSync(published, 'utf8')).toBe(bytes);
      const rejectedCoverage = { ...report, qualification_scope: 'unknown' };
      const rejectedBytes = JSON.stringify(rejectedCoverage);
      writeFileSync(file, rejectedBytes);
      const rejectedProof = {
        ...proof,
        coverage_report_sha256: new Bun.CryptoHasher('sha256').update(rejectedBytes).digest('hex'),
      };
      writeFileSync(frozen, JSON.stringify(rejectedProof));
      expect(JSON.parse(runContourProgress(paired, root))).toMatchObject({
        observations: [{ coverage_status: 'unknown', contour_proofs: { frozen_crap: [] } }],
      });
      writeFileSync(
        frozen,
        JSON.stringify({
          ...rejectedProof,
          functions: [{ ...proof.functions[0]!, complexity: 1, crap: 1 }],
        }),
      );
      expect(() => runContourProgress(paired, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
      rmSync(path.join(unrelated, 'unrelated.json'));
      expect(() => runContourProgress([...args, '--report', frozen], root)).toThrow(
        'Scoped CRAP measurements differ from bound coverage.',
      );
      expect(readFileSync(published, 'utf8')).toBe(bytes);
      writeFileSync(file, reportBytes);
      for (const changedValue of [{ coverage: 0 }, { crap: 1 }]) {
        const changedCoverage = structuredClone(report);
        Object.assign(changedCoverage.metrics[0]!.functions[0]!, changedValue);
        const changedBytes = JSON.stringify(changedCoverage);
        writeFileSync(file, changedBytes);
        writeFileSync(
          frozen,
          JSON.stringify({
            ...proof,
            coverage_report_sha256: new Bun.CryptoHasher('sha256').update(changedBytes).digest('hex'),
          }),
        );
        expect(() => runContourProgress(paired, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
      }
      writeFileSync(file, reportBytes);
      writeFileSync(
        frozen,
        JSON.stringify({
          ...proof,
          tool_inputs: [digest('bun.lock', 'f')],
          functions: [{ ...proof.functions[0]!, complexity: 1, crap: 1 }],
        }),
      );
      expect(JSON.parse(runContourProgress(paired, root))).toMatchObject({
        observations: [{ contour_proofs: { frozen_crap: [] } }],
      });
      writeFileSync(frozen, JSON.stringify({ ...proof, manifest_sha256: 'f'.repeat(64) }));
      expect(JSON.parse(runContourProgress(paired, root))).toMatchObject({
        observations: [{ contour_proofs: { frozen_crap: [] } }],
      });
      expect(() => runContourProgress([...inspect, '--file', 'bin/install.ts'], root)).toThrow(
        'matching --coverage-run',
      );
      report.metrics[0]!.functions[0]!.identity = 'bin/install.ts#foreign';
      writeFileSync(file, JSON.stringify(report));
      expect(() => runContourProgress(inspect, root)).toThrow('Coverage function does not bind');
      expect(readFileSync(published, 'utf8')).toBe(bytes);
      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true });
    }
  },
);

test('paired scoped CRAP ignores removed roles but checks every current function', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-scoped-rows-'));
  let passed = false;
  try {
    const report = {
      ...coverageWithTwoFunctions(),
      source_fingerprint: 'c'.repeat(64),
      test_fingerprint: 'd'.repeat(64),
      manifest_sha256: 'e'.repeat(64),
    };
    const sourceFile = report.sources[0]!.path;
    report.metrics[0]!.functions = [
      { identity: `${sourceFile}#retained`, complexity: 3, coverage: 1, crap: 3 },
      { identity: `${sourceFile}#new-function`, complexity: 2, coverage: 1, crap: 2 },
    ];
    const reportBytes = JSON.stringify(report);
    const coverageFile = path.join(root, 'coverage.json');
    const scopedFile = path.join(root, 'scoped.json');
    mkdirSync(path.join(root, 'operation-outcomes'));
    writeFileSync(coverageFile, reportBytes);
    writeFileSync(
      path.join(root, 'operation-outcomes', `${report.run_id}.json`),
      JSON.stringify({
        schema: 'VidaBunCoverageOperationOutcome/v1',
        run_id: report.run_id,
        status: 'PASS',
        selection: { contour: report.test_selection.contour, fingerprint: report.test_fingerprint },
        input_fingerprints: {
          source: report.source_fingerprint,
          tests: report.test_fingerprint,
          tools: report.tool_fingerprint,
        },
      }),
    );
    const proof = {
      ...frozenCrapV2(report),
      coverage_report_sha256: new Bun.CryptoHasher('sha256').update(reportBytes).digest('hex'),
      manifest_sha256: report.manifest_sha256,
    };
    writeFileSync(scopedFile, JSON.stringify(proof));
    const output = path.join(root, 'published');
    const args = ['--coverage-run', coverageFile, '--report', scopedFile, '--output', output];
    runContourProgress(args, root);
    const snapshot = readFileSync(path.join(output, 'CONTOUR-STATUS.json'));
    const markdown = readFileSync(path.join(output, 'CONTOUR-STATUS.md'));
    expect(JSON.parse(runContourProgress([...args, '--file', sourceFile], root))).toMatchObject({
      observations: [{ contour_proofs: { frozen_crap: [{ accepted: true }] } }],
    });
    const changed = structuredClone(proof);
    Object.assign(changed.functions[1]!, { complexity: 1, crap: 1 });
    writeFileSync(scopedFile, JSON.stringify(changed));
    expect(() => runContourProgress(args, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'))).toEqual(snapshot);
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'))).toEqual(markdown);
    expect(() => runContourProgress([...args, '--file', sourceFile], root)).toThrow(
      'Scoped CRAP measurements differ from bound coverage.',
    );
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true });
  }
});

test.each(['missing', 'schema', 'run', 'contour', 'source', 'tests', 'tools', 'selection', 'unsafe'])(
  'coverage-run rejects %s binding before publication',
  (kind) => {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-run-denial-'));
    let passed = false;
    try {
      const report = {
        ...coverage(),
        source_fingerprint: 'c'.repeat(64),
        test_fingerprint: 'd'.repeat(64),
      };
      const outcome = {
        schema: 'VidaBunCoverageOperationOutcome/v1',
        run_id: report.run_id,
        status: 'BLOCKED',
        selection: { contour: report.test_selection.contour, fingerprint: report.test_fingerprint },
        input_fingerprints: {
          source: report.source_fingerprint,
          tests: report.test_fingerprint,
          tools: report.tool_fingerprint,
        },
      };
      if (kind === 'schema') outcome.schema = 'foreign';
      if (kind === 'run') outcome.run_id = 'foreign';
      if (kind === 'contour') outcome.selection.contour = 'main-core';
      if (kind === 'source' || kind === 'tests' || kind === 'tools') outcome.input_fingerprints[kind] = 'e'.repeat(64);
      if (kind === 'selection') outcome.selection.fingerprint = 'e'.repeat(64);
      if (kind === 'unsafe') report.run_id = '../foreign';
      const file = path.join(root, 'coverage.json');
      mkdirSync(path.join(root, 'operation-outcomes'));
      writeFileSync(file, JSON.stringify(report));
      if (kind !== 'missing')
        writeFileSync(path.join(root, 'operation-outcomes/coverage-1.json'), JSON.stringify(outcome));
      const output = path.join(root, 'published');
      runContourProgress(['--output', output], root);
      const before = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
      const markdownBefore = readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8');
      const args = [...campaignReportArguments([{ file, lane: 'coverage' }]), '--output', output];
      expect(() => runContourProgress(args, root)).toThrow();
      expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(before);
      expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8')).toBe(markdownBefore);
      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true });
    }
  },
);
function mutation() {
  return {
    source_inputs: [digest('src/config/host-capability.ts'), digest('src/contracts/envelopes.ts')],
    schema: 'CandidateMutationPilotReport/v2',
    run_id: 'mutation-1',
    selected_partitions: ['main-host'],
    test_inputs: [digest('tests/host-capability-boundary.test.ts'), digest('tests/other.test.ts')],
    tool_inputs: [digest('bun.lock')],
    tool_fingerprint: 'c'.repeat(64),
    partition_source_bindings: [
      {
        partition: 'main-host',
        tests: ['tests/host-capability-boundary.test.ts'],
        source_inputs: [digest('src/config/host-capability.ts')],
      },
    ],
    partition_statuses: { 'main-host': { Killed: 3 } },
    effective_score: 1,
    status: 'pilot-pass',
    provenance_errors: [],
    source_mismatches: [],
    baseline_errors: [],
    unknown_mutants: [],
    report_errors: [],
    empty_partitions: [],
    missing_partition_sources: [],
    extra_partition_sources: [],
    missing_package_sources: [],
    missing_sources: [],
    extra_sources: [],
    non_killed: [],
    runner_processes: [
      {
        partition: 'main-host',
        observed_exit_code: 0,
        signal: null,
        timed_out: false,
        spawn_error: null,
        output_complete: true,
        process_custody: { terminationObserved: true, processGroupTerminationObserved: true },
      },
    ],
  };
}
function unknownMutation() {
  return {
    ...mutation(),
    status: 'unknown',
    effective_score: 719 / 744,
    partition_statuses: { 'main-host': { Killed: 722, Survived: 22 } },
    killed: 719,
    mutants: 744,
    unknown_mutants: ['778', '791', '803'].map((mutant_id) => ({ partition: 'main-host', mutant_id })),
  };
}

test('unknown mutation projects confirmed counts without admitting raw kills or closing the contour', () => {
  const attempt = contourAttempts(unknownMutation(), receipt)[0]!;
  expect(attempt).toMatchObject({ accepted: false, killed: 722, confirmed_killed: 719, mutants: 744 });
  const document = renderContourProgress(mergeContourProgress(empty, [attempt]));
  expect(document).toContain('719/744 (unknown; assertion-confirmed count; raw runner Killed 722; unqualified)');
  expect(document).toContain(zeroOfActive);
  expect(document).not.toContain('local triple recorded');
});

test('same-run confirmed counts enrich legacy rows in either order and reject contradictions', () => {
  const confirmed = contourAttempts(unknownMutation(), receipt)[0]!;
  const legacy = { ...confirmed };
  delete legacy.confirmed_killed;
  for (const attempts of [
    [legacy, confirmed],
    [confirmed, legacy],
  ]) {
    const first = mergeContourProgress(empty, [attempts[0]!]);
    const enriched = mergeContourProgress(first, [attempts[1]!]);
    expect(enriched.attempts[0]).toMatchObject({ accepted: false, killed: 722, confirmed_killed: 719, mutants: 744 });
    expect(() => mergeContourProgress(enriched, [{ ...confirmed, confirmed_killed: 718 }])).toThrow(
      'Conflicting confirmed mutation count',
    );
  }
  expect(() => mergeContourProgress(empty, [{ ...confirmed, accepted: true }])).toThrow(
    'Accepted mutation count differs from raw runner count',
  );
  expect(() => mergeContourProgress(empty, [{ ...confirmed, confirmed_killed: 723 }])).toThrow(
    'Invalid confirmed mutation count',
  );
  expect(() =>
    mergeContourProgress(empty, [{ ...contourAttempts(coverage(), receipt)[0]!, confirmed_killed: 0 }]),
  ).toThrow('Invalid confirmed mutation count');
});

test('single-partition producer counters cannot contradict its raw denominator or accepted result', () => {
  for (const counters of [
    { killed: 4, mutants: 3 },
    { killed: -1, mutants: 3 },
    { killed: 2, mutants: 4 },
  ]) {
    expect(() => contourAttempts({ ...mutation(), ...counters }, receipt)).toThrow(
      'Mutation producer counts differ from the sole partition',
    );
  }
  expect(() => contourAttempts({ ...mutation(), killed: 2, mutants: 3 }, receipt)).toThrow(
    'Accepted mutation count differs from raw runner count',
  );
});

test('multi-partition producer totals are never copied onto individual contours', () => {
  const original = mutation();
  const report = {
    ...unknownMutation(),
    selected_partitions: ['main-host', 'main-runtime-timing'],
    partition_statuses: { 'main-host': { Killed: 722, Survived: 22 }, 'main-runtime-timing': { Killed: 1 } },
    killed: 720,
    mutants: 745,
    partition_source_bindings: [
      ...original.partition_source_bindings,
      { partition: 'main-runtime-timing', source_inputs: [] },
    ],
    runner_processes: [],
  };
  const attempts = contourAttempts(report, receipt);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({ contour: 'main-host', killed: 722, mutants: 744 });
  expect(attempts[1]).toMatchObject({ contour: 'main-runtime-timing', killed: 1, mutants: 1 });
  for (const attempt of attempts) expect(attempt.confirmed_killed).toBeUndefined();
});

function frozenCrap(c = coverage()) {
  return {
    schema: 'VidaScopedCrapBudgetReport/v1',
    status: 'scoped-proof-pass',
    contour: 'main-host',
    qualification_scope: 'declared-contour-original-source-lower-bound',
    full_qualification: false,
    historical_measurement_admitted: false,
    historical_coverage_runtime_artifacts: 'not-consumed/not-admitted',
    baseline_ref: 'b549951',
    baseline_commit: 'e'.repeat(40),
    budget_commit: 'f'.repeat(40),
    budget_file: '.agent/work/crap.json',
    budget_sha256: 'd'.repeat(64),
    original_sources: [digest('src/config/host-capability.ts')],
    run_id: c.run_id,
    coverage_run_id: c.run_id,
    coverage_report: '/retained/coverage.json',
    coverage_report_sha256: 'a'.repeat(64),
    manifest_sha256: 'b'.repeat(64),
    sources: structuredClone(c.sources),
    test_inputs: structuredClone(c.test_inputs),
    tool_inputs: structuredClone(c.tool_inputs),
    module_inputs: structuredClone(c.module_inputs),
    test_selection: {
      ...structuredClone(c.test_selection),
      mode: 'focused-diagnostic',
      sources: c.sources.map((row) => row.path),
    },
    functions: [
      {
        identity: 'original#function',
        current_identity: 'current#function',
        original_source_complexity: 2,
        maximum_complexity: 2,
        maximum_crap: 2,
        conservative_crap_ceiling: 2,
        complexity: 2,
        coverage: 1,
        crap: 2,
        rationale: 'Scoped owner proof row.',
      },
    ],
    limits: 'Local proof only.',
  };
}

test('scoped CRAP v1 rejects measurements that contradict their original Source ceilings', () => {
  const cases = [
    { original_source_complexity: 3 },
    { maximum_complexity: 3 },
    { conservative_crap_ceiling: 3 },
    { maximum_crap: 1 },
    { maximum_crap: 2.5 },
    { complexity: 3, crap: 3 },
    { complexity: 1, crap: 2 },
    { complexity: 1.5, crap: 1.5 },
  ];
  for (const changed of cases) {
    const report = frozenCrap();
    Object.assign(report.functions[0]!, changed);
    expect(() => contourAttempts(report, receipt)).toThrow(
      'Scoped CRAP v1 measurements exceed their original Source ceilings.',
    );
  }
  const valid = frozenCrap();
  valid.functions[0]!.maximum_crap = 12;
  expect(contourAttempts(valid, receipt)).toHaveLength(1);
  valid.functions[0]!.rationale = '   ';
  expect(() => contourAttempts(valid, receipt)).toThrow('Scoped CRAP v1 rationale is empty.');
});

function boundCoverage(c = coverage(), context = receipt) {
  return contourAttempts({ ...c, manifest_sha256: 'b'.repeat(64) }, context, 'a'.repeat(64));
}

function coverageWithTwoFunctions() {
  const c = coverage();
  c.metrics[0]!.coverage.functions = { covered: 2, total: 2 };
  c.metrics[0]!.functions.push({ identity: 'fixture#second', complexity: 2, coverage: 1, crap: 2 });
  return c;
}
test('data-only coverage retains observed counters without inventing function complexity or closure', () => {
  const c = coverage();
  const source = 'src/config/fs-safe-attestation.ts';
  const selected = 'tests/fs-safe-attestation.test.ts';
  c.test_selection = { contour: 'bun-fs-safe-attestation', tests: [selected] };
  c.sources = [digest(source)];
  c.module_inputs = [digest(source)];
  c.test_inputs = [digest(selected)];
  c.metrics[0]!.file = source;
  c.metrics[0]!.functions = [];
  c.metrics[0]!.coverage.functions = { covered: 0, total: 0 };
  c.metrics[0]!.coverage.branches = { covered: 0, total: 0 };
  c.metrics[0]!.coverage.lines = { covered: 4, total: 4 };
  c.metrics[0]!.coverage.statements = { covered: 4, total: 4 };
  const attempts = contourAttempts(c, receipt);
  const snapshot = mergeContourProgress(empty, attempts);
  expect(snapshot.attempts).toHaveLength(1);
  const observed = snapshot.attempts[0]!;
  expect(observed.accepted).toBe(true);
  expect(observed.coverage?.functions).toEqual({ covered: 0, total: 0 });
  expect(observed.max_cc).toBeNull();
  expect(observed.max_entry_crap).toBeNull();
  expect(contourAttemptMaximum(observed)).toBe(false);
  const document = renderContourProgress(snapshot);
  expect(document).toContain('0/0 · 4/4 · 4/4 · 0/0');
  expect(document).toContain('N/A: no callable functions (coverage inventory)');
  expect(document).toContain(zeroOfActive);
  expect(() => mergeContourProgress(empty, [{ ...observed, max_cc: 1, max_entry_crap: 1 }])).toThrow();
  c.metrics[0]!.coverage.functions = { covered: 1, total: 1 };
  expect(() => contourAttempts(c, receipt)).toThrow('Coverage function inventory differs.');
});

test('coverage-only treats only the source-reviewed data-only contour as N/A without numeric closure', () => {
  const sourceBound = dataOnlyProjectionFixture().attempts.find((row) => row.lane === 'coverage')!;
  const snapshot = mergeContourProgress(empty, [sourceBound]);
  const target = 'bun-fs-safe-attestation';

  expect(contourAttemptMaximum(sourceBound)).toBe(false);
  expect(contourCoverageSatisfied(sourceBound)).toBe(true);
  expect(
    selectContourCampaign(snapshot, 'unclosed', receipt.commit, 'coverage-only').some((row) => row.name === target),
  ).toBe(false);
  expect(selectContourCampaign(snapshot, 'unclosed', receipt.commit).some((row) => row.name === target)).toBe(true);

  const changedSource = structuredClone(sourceBound);
  changedSource.sources[0]!.sha256 = 'f'.repeat(64);
  const missingRegression = structuredClone(sourceBound);
  missingRegression.selected_tests = missingRegression.selected_tests.filter(
    (row) => row.path !== 'tests/fs-safe-attestation.test.ts',
  );
  const uncoveredLines = structuredClone(sourceBound);
  uncoveredLines.coverage!.lines.covered--;
  const numericCallable = structuredClone(sourceBound);
  numericCallable.coverage!.functions = { total: 1, covered: 1 };
  const missingBinding = structuredClone(sourceBound);
  delete missingBinding.coverage_binding;

  for (const candidate of [changedSource, missingRegression, uncoveredLines, numericCallable, missingBinding])
    expect(contourCoverageSatisfied(candidate)).toBe(false);
});

function frozenCrapV2(c = coverage()) {
  const previous = frozenCrap(c);
  const originalPath = 'src/config/legacy-host-capability.ts';
  return {
    ...previous,
    schema: 'VidaScopedCrapBudgetReport/v2',
    qualification_scope: 'declared-contour-reviewed-function-budgets',
    original_sources: [digest(originalPath, 'd')],
    source_mappings: [
      {
        original_path: originalPath,
        current_path: 'src/config/host-capability.ts',
        rationale: 'Reviewed source move for this projection fixture.',
      },
    ],
    functions: [
      {
        kind: 'retained',
        identity: `${originalPath}#retained`,
        current_identity: 'src/config/host-capability.ts#retained',
        original_source_complexity: 4,
        maximum_complexity: 4,
        maximum_crap: 4,
        complexity: 3,
        coverage: 1,
        crap: 3,
        rationale: 'Retained function within its reviewed budget.',
      },
      {
        kind: 'new',
        identity: 'src/config/host-capability.ts#new-function',
        current_identity: 'src/config/host-capability.ts#new-function',
        maximum_complexity: 2,
        maximum_crap: 3,
        complexity: 2,
        coverage: 1,
        crap: 2,
        rationale: 'New function has an explicit reviewed budget.',
      },
      {
        kind: 'removed',
        identity: `${originalPath}#removed-function`,
        file: originalPath,
        rationale: 'Removed function has no current measurement.',
      },
    ],
  };
}
function frozenCrapV3() {
  const base = frozenCrapV2();
  const partition = mutationPartitions().find((row) => row.name === 'main-config')!;
  const originals = ['src/config/runtime-config.ts', 'src/config/legacy-project-context.ts'];
  const currents = ['src/config/runtime-config.ts', 'src/config/project-context.ts'];
  const kept = (identity: string, current_identity: string, originalComplexity: number) => ({
    kind: 'retained',
    identity,
    current_identity,
    original_source_complexity: originalComplexity,
    maximum_complexity: originalComplexity,
    maximum_crap: originalComplexity,
    complexity: 1,
    coverage: 1,
    crap: 1,
    rationale: 'Explicit reviewed implementation responsibility.',
  });
  const functions: Record<string, unknown>[] = [
    kept('src/config/runtime-config.ts#old-runtime', 'src/config/runtime-config.ts#runtime', 2),
    kept('src/config/runtime-config.ts#old-project', 'src/config/project-context.ts#project', 4),
    kept('src/config/legacy-project-context.ts#old-other', 'src/config/project-context.ts#other', 6),
  ];
  const identityReuses: Record<string, unknown>[] = [];
  const newSourcePaths: string[] = [],
    removedSourcePaths: string[] = [];
  return {
    ...base,
    schema: 'VidaScopedCrapBudgetReport/v3',
    contour: partition.name,
    source_mapping_kind: 'reviewed-pairs',
    identity_reuses: identityReuses,
    new_source_paths: newSourcePaths,
    removed_source_paths: removedSourcePaths,
    original_sources: originals.map((file) => digest(file, 'd')),
    sources: currents.map((file) => digest(file)),
    module_inputs: currents.map((file) => digest(file)),
    test_inputs: partition.tests!.map((file) => digest(file)),
    test_selection: {
      ...base.test_selection,
      contour: partition.name,
      sources: currents,
      tests: [...partition.tests!],
    },
    source_mappings: [
      { original_path: originals[0]!, current_path: currents[0]!, rationale: 'Reviewed retained runtime module.' },
      {
        original_path: originals[0]!,
        current_path: currents[1]!,
        rationale: 'Reviewed project implementation extraction.',
      },
      {
        original_path: originals[1]!,
        current_path: currents[1]!,
        rationale: 'Reviewed merge of other project responsibility.',
      },
    ],
    functions,
  };
}

function frozenCrapV4() {
  const report = frozenCrapV3();
  const stem = 'src/config/runtime-config.ts#predicate';
  Object.assign(report.functions[0]!, { identity: `${stem}3`, current_identity: `${stem}2` });
  Object.assign(report.functions[2]!, { identity: `${stem}4`, current_identity: `${stem}3` });
  report.functions.push({
    kind: 'removed',
    identity: `${stem}2`,
    file: 'src/config/runtime-config.ts',
    rationale: 'Retired predicate has no successor or transferred allowance.',
  });
  const edges: Record<string, unknown>[] = [
    {
      identity: `${stem}2`,
      current_owner_original_identity: `${stem}3`,
      rationale: 'Existing result predicate owns the occupied identity.',
    },
    {
      identity: `${stem}3`,
      current_owner_original_identity: `${stem}4`,
      rationale: 'Existing stage predicate owns the occupied identity.',
    },
  ];
  return { ...report, schema: 'VidaScopedCrapBudgetReport/v4', cross_role_identity_reuses: edges };
}

test.each(['v3', 'v4'] as const)('paired scoped CRAP %s compares split-source current identities', (version) => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-scoped-split-'));
  let passed = false;
  try {
    const proof = version === 'v3' ? frozenCrapV3() : frozenCrapV4();
    const current = proof.functions.filter((row) => row.kind !== 'removed');
    const metrics = proof.sources.map(({ path: file }) => {
      const functions = current
        .filter((row) => typeof row.current_identity === 'string' && row.current_identity.startsWith(`${file}#`))
        .map((row) => ({
          identity: row.current_identity,
          complexity: row.complexity,
          coverage: row.coverage,
          crap: row.crap,
        }));
      return {
        file,
        functions,
        coverage: {
          functions: { covered: functions.length, total: functions.length },
          lines: { covered: 1, total: 1 },
          statements: { covered: 1, total: 1 },
          branches: { covered: 1, total: 1 },
        },
      };
    });
    const report = {
      ...coverage(),
      sources: proof.sources,
      module_inputs: proof.module_inputs,
      test_inputs: proof.test_inputs,
      test_selection: proof.test_selection,
      metrics,
      source_fingerprint: 'c'.repeat(64),
      test_fingerprint: 'd'.repeat(64),
      manifest_sha256: 'e'.repeat(64),
    };
    const reportBytes = JSON.stringify(report);
    const coverageFile = path.join(root, 'coverage.json');
    const scopedFile = path.join(root, 'scoped.json');
    mkdirSync(path.join(root, 'operation-outcomes'));
    writeFileSync(coverageFile, reportBytes);
    writeFileSync(
      path.join(root, 'operation-outcomes', `${report.run_id}.json`),
      JSON.stringify({
        schema: 'VidaBunCoverageOperationOutcome/v1',
        run_id: report.run_id,
        status: 'PASS',
        selection: { contour: report.test_selection.contour, fingerprint: report.test_fingerprint },
        input_fingerprints: {
          source: report.source_fingerprint,
          tests: report.test_fingerprint,
          tools: report.tool_fingerprint,
        },
      }),
    );
    const bound = {
      ...proof,
      coverage_report_sha256: new Bun.CryptoHasher('sha256').update(reportBytes).digest('hex'),
      manifest_sha256: report.manifest_sha256,
    };
    writeFileSync(scopedFile, JSON.stringify(bound));
    const args = ['--coverage-run', coverageFile, '--report', scopedFile, '--file', proof.sources[0]!.path];
    expect(JSON.parse(runContourProgress(args, root))).toMatchObject({
      observations: [{ contour_proofs: { frozen_crap: [{ accepted: true }] } }],
    });
    const changed = structuredClone(bound);
    Object.assign(changed.functions[0]!, { complexity: 2, crap: 2 });
    writeFileSync(scopedFile, JSON.stringify(changed));
    expect(() => runContourProgress(args, root)).toThrow('Scoped CRAP measurements differ from bound coverage.');
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true });
  }
});

test('v4 projects exhaustive cross-role ownership without changing retained budgets or snapshot evidence', () => {
  const [attempt] = contourAttempts(frozenCrapV4(), receipt);
  expect(attempt).toMatchObject({
    producer_schema: 'VidaScopedCrapBudgetReport/v4',
    accepted: true,
    function_count: 3,
  });
  const snapshot = mergeContourProgress(empty, [attempt!]);
  expect(mergeContourProgress(snapshot, []).attempts).toHaveLength(1);
});

test.each([
  'missing-field',
  'malformed-list',
  'missing-edge',
  'duplicate',
  'foreign',
  'wrong-owner',
  'removed-owner',
  'surplus',
  'extra-field',
  'inherited-field',
  'cap-transfer',
  'uncovered',
  'legacy-version',
] as const)('v4 projection rejects %s cross-role proof', (kind) => {
  const report = frozenCrapV4();
  const malformed: Record<string, unknown> = report;
  const first = report.cross_role_identity_reuses[0]!;
  if (kind === 'missing-field') delete malformed.cross_role_identity_reuses;
  if (kind === 'malformed-list') malformed.cross_role_identity_reuses = {};
  if (kind === 'missing-edge') report.cross_role_identity_reuses.pop();
  if (kind === 'duplicate') report.cross_role_identity_reuses.push({ ...first });
  if (kind === 'foreign') first.identity = 'src/foreign.ts#role';
  if (kind === 'wrong-owner') first.current_owner_original_identity = 'src/config/runtime-config.ts#predicate4';
  if (kind === 'removed-owner') first.current_owner_original_identity = first.identity;
  if (kind === 'surplus')
    report.cross_role_identity_reuses.push({ ...first, identity: 'src/config/runtime-config.ts#predicate4' });
  if (kind === 'extra-field') first.unreviewed_claim = true;
  if (kind === 'inherited-field') {
    Object.setPrototypeOf(first, { rationale: first.rationale });
    Reflect.deleteProperty(first, 'rationale');
    first.unreviewed_claim = true;
  }
  if (kind === 'cap-transfer') report.functions[0]!.maximum_complexity = 6;
  if (kind === 'uncovered') report.functions[0]!.coverage = 0;
  if (kind === 'legacy-version') report.schema = 'VidaScopedCrapBudgetReport/v3';
  expect(() => contourAttempts(report, receipt)).toThrow();
});

function frozenCrapV3WithAdapter() {
  const report = frozenCrapV3();
  report.functions.push({
    kind: 'new',
    identity: 'src/config/runtime-config.ts#old-project',
    current_identity: 'src/config/runtime-config.ts#old-project',
    maximum_complexity: 1,
    maximum_crap: 1,
    complexity: 1,
    coverage: 1,
    crap: 1,
    rationale: 'Independently capped new adapter with the old name.',
  });
  report.identity_reuses.push({
    original_identity: 'src/config/runtime-config.ts#old-project',
    successor_identity: 'src/config/project-context.ts#project',
    rationale: 'Implementation moved; the old name belongs to a new thin adapter.',
  });
  return report;
}

test('v3 projects reviewed source splits and merges and preserves its snapshot schema', () => {
  const [attempt] = contourAttempts(frozenCrapV3(), receipt);
  expect(attempt).toMatchObject({
    producer_schema: 'VidaScopedCrapBudgetReport/v3',
    accepted: true,
    function_count: 3,
  });
  const snapshot = mergeContourProgress(empty, [attempt!]);
  expect(mergeContourProgress(snapshot, []).attempts).toHaveLength(1);
  const legacy: Record<string, unknown> = { ...frozenCrapV3(), schema: 'VidaScopedCrapBudgetReport/v2' };
  delete legacy.source_mapping_kind;
  delete legacy.identity_reuses;
  delete legacy.new_source_paths;
  delete legacy.removed_source_paths;
  expect(() => contourAttempts(legacy, receipt)).toThrow('one-to-one');
});

test.each([
  'duplicate-edge',
  'foreign-edge',
  'missing-pair',
  'cap-transfer',
  'duplicate-function',
  'missing-kind',
  'missing-reuses',
  'extra-field',
] as const)('v3 rejects %s proof claims', (kind) => {
  const report = frozenCrapV3();
  const malformed: Record<string, unknown> = report;
  if (kind === 'duplicate-edge') report.source_mappings.push({ ...report.source_mappings[0]! });
  if (kind === 'foreign-edge')
    report.source_mappings.push({
      original_path: 'src/foreign.ts',
      current_path: 'src/config/runtime-config.ts',
      rationale: 'Foreign source endpoint.',
    });
  if (kind === 'missing-pair') report.source_mappings.splice(1, 1);
  if (kind === 'cap-transfer') report.functions[2]!.maximum_complexity = 4;
  if (kind === 'duplicate-function') report.functions.push({ ...report.functions[0]! });
  if (kind === 'missing-kind') delete malformed.source_mapping_kind;
  if (kind === 'missing-reuses') delete malformed.identity_reuses;
  if (kind === 'extra-field') malformed.unreviewed_claim = true;
  expect(() => contourAttempts(malformed, receipt)).toThrow();
});

test('v3 admits a reviewed implementation successor and independently capped reused adapter name', () => {
  expect(contourAttempts(frozenCrapV3WithAdapter(), receipt)[0]).toMatchObject({
    accepted: true,
    function_count: 4,
    producer_schema: 'VidaScopedCrapBudgetReport/v3',
  });
});

test('v3 requires explicit Source addition/removal paths even when every function has a disposition', () => {
  const report = frozenCrapV3();
  report.source_mappings = [report.source_mappings[0]!];
  report.functions = [
    report.functions[0]!,
    {
      kind: 'removed',
      identity: 'src/config/runtime-config.ts#old-project',
      file: 'src/config/runtime-config.ts',
      rationale: 'Reviewed removal of the original project role.',
    },
    {
      kind: 'removed',
      identity: 'src/config/legacy-project-context.ts#old-other',
      file: 'src/config/legacy-project-context.ts',
      rationale: 'Reviewed retirement of the original module.',
    },
    {
      kind: 'new',
      identity: 'src/config/project-context.ts#new-project',
      current_identity: 'src/config/project-context.ts#new-project',
      maximum_complexity: 1,
      maximum_crap: 1,
      complexity: 1,
      coverage: 1,
      crap: 1,
      rationale: 'Independent new implementation with its own cap.',
    },
  ];
  expect(() => contourAttempts(report, receipt)).toThrow('Source paths');
  report.new_source_paths = ['src/config/project-context.ts'];
  report.removed_source_paths = ['src/config/legacy-project-context.ts'];
  expect(contourAttempts(report, receipt)[0]).toMatchObject({ accepted: true, function_count: 2 });
});

test.each([
  'missing-new',
  'missing-removed',
  'mapped-new',
  'mapped-removed',
  'duplicate-inventory',
  'downgrade',
] as const)('v3 rejects %s source disposition', (kind) => {
  const report = frozenCrapV3();
  const malformed: Record<string, unknown> = report;
  if (kind === 'missing-new') delete malformed.new_source_paths;
  if (kind === 'missing-removed') delete malformed.removed_source_paths;
  if (kind === 'mapped-new') report.new_source_paths.push('src/config/project-context.ts');
  if (kind === 'mapped-removed') report.removed_source_paths.push('src/config/runtime-config.ts');
  if (kind === 'duplicate-inventory') report.sources.push({ ...report.sources[0]! });
  if (kind === 'downgrade') malformed.schema = 'VidaScopedCrapBudgetReport/v2';
  expect(() => contourAttempts(malformed, receipt)).toThrow();
});

test('v3 identity reuse is independent of new/retained/removed row ordering', () => {
  const report = frozenCrapV3WithAdapter();
  const removed = {
    kind: 'removed',
    identity: 'src/config/runtime-config.ts#discarded',
    file: 'src/config/runtime-config.ts',
    rationale: 'Reviewed removal does not transfer a ceiling.',
  };
  report.functions = [report.functions[3]!, removed, ...report.functions.slice(0, 3)];
  expect(contourAttempts(report, receipt)[0]).toMatchObject({ accepted: true, function_count: 4 });
  const overlap = frozenCrapV3WithAdapter();
  overlap.functions.push({
    kind: 'removed',
    identity: 'src/config/runtime-config.ts#old-project',
    file: 'src/config/runtime-config.ts',
    rationale: 'The retained original cannot also be removed.',
  });
  expect(() => contourAttempts(overlap, receipt)).toThrow();
});

test('session scope evolution preserves historical reports and rejects incomplete successor selection', () => {
  const registry = mutationPartitions({ includeRetired: true });
  const previous = registry.find((row) => row.name === 'bun-session-handoff')!;
  const v2 = registry.find((row) => row.name === 'bun-session-handoff-v2')!;
  const current = mutationPartitions().find((row) => row.name === 'bun-session-handoff-v3')!;
  const recovery = registry.find((row) => row.name === 'bun-orchestration-recovery-contracts')!;
  const recoveryV2 = mutationPartitions().find((row) => row.name === 'bun-orchestration-recovery-contracts-v2')!;
  const codec = 'src/orchestration/mastra-session-ledger-codec.ts';
  const codecTest = 'tests/mastra-ledger-codec.property.test.ts';
  expect(recovery.environment).toBe('retired');
  expect(recovery.report).toBe('mutation-bun-orchestration-recovery-contracts.json');
  expect(recovery.sources).toEqual([
    'bin/continue-initial-source.ts',
    'bin/historical-normalization-resume.ts',
    'bin/historical-terminal-synthesis-capture.ts',
    'bin/qualified-runtime-code-continuation.ts',
    'bin/recover-completed-source-report.ts',
    'bin/recover-failed-prewriter-owner.ts',
    'bin/transition-failed-prewriter.ts',
    'src/orchestration/bun-sqlite-client.ts',
    'src/orchestration/completed-source-report-recovery.ts',
    'src/orchestration/corrective-execution-contract.ts',
    'src/orchestration/delivered-work-continuation-repair.ts',
    'src/orchestration/delivered-work-continuation.ts',
    'src/orchestration/failed-prewriter-recovery.ts',
    'src/orchestration/failed-prewriter-transition.ts',
    'src/orchestration/initial-source-continuation.ts',
    'src/orchestration/initial-source-frontier-code-rebind.ts',
    'src/orchestration/mastra-session-bridge-contract.ts',
    'src/orchestration/mastra-session-ledger-codec.ts',
    'src/orchestration/qualified-runtime-code-continuation.ts',
    'src/orchestration/runtime-code-rebind-contract.ts',
    'src/orchestration/session-engine-snapshot.ts',
    'src/orchestration/workflow-session-reservation-contract.ts',
  ]);
  expect(recovery.tests).toEqual([
    'tests/completed-source-report-recovery-cli.test.ts',
    'tests/bun-sqlite-client.test.ts',
    'tests/session-bridge-contract.test.ts',
    'tests/initial-source-continuation.test.ts',
    'tests/delivered-work-continuation.test.ts',
    'tests/historical-terminal-synthesis-capture.test.ts',
    'tests/historical-normalization-resume.test.ts',
    'tests/session-engine-frontier.test.ts',
    'tests/mastra-continuation-bridge.test.ts',
    'tests/mastra-ledger-codec.property.test.ts',
  ]);
  expect(recoveryV2.environment).toBe('bun');
  expect(recoveryV2.report).toBe('mutation-bun-orchestration-recovery-contracts-v2.json');
  expect([...recoveryV2.sources!].sort()).toEqual(
    [
      ...recovery.sources!.filter((file) => file !== codec),
      'bin/recover-issued-source-report.ts',
      'src/orchestration/expired-issued-source-report-recovery.ts',
    ].sort(),
  );
  expect([...recoveryV2.tests!].sort()).toEqual(
    [...recovery.tests!.filter((file) => file !== codecTest), 'tests/recover-issued-source-report-cli.test.ts'].sort(),
  );
  expect(recovery.sources!.filter((file) => file === codec)).toHaveLength(1);
  expect(recovery.tests!.filter((file) => file === codecTest)).toHaveLength(1);
  expect(
    mutationPartitions()
      .filter((row) => row.sources?.includes(codec))
      .map((row) => row.name),
  ).toEqual([current.name]);
  expect(previous.environment).toBe('retired');
  expect(previous.sources).toEqual([
    'src/orchestration/persistent-session-handoff.ts',
    'src/orchestration/session-handoff.ts',
    'src/orchestration/workflow-plan.ts',
  ]);
  expect(previous.tests).toEqual(['tests/session-handoff.test.ts', 'tests/bun/persistent-session-handoff.test.ts']);
  expect(v2.environment).toBe('retired');
  expect(v2.sources).toEqual(['src/orchestration/local-source-authorization-reference.ts', ...previous.sources!]);
  expect(v2.tests).toEqual(previous.tests);
  expect(previous.report).toBe('mutation-bun-session-handoff.json');
  expect(v2.report).toBe('mutation-bun-session-handoff-v2.json');
  expect(current.environment).toBe('bun');
  expect(current.report).toBe('mutation-bun-session-handoff-v3.json');
  expect(current.sources).toEqual([...v2.sources!, 'src/orchestration/mastra-session-ledger-codec.ts']);
  expect(current.tests).toEqual([
    ...v2.tests!,
    'tests/reconcile-readonly-dispatch.test.ts',
    'tests/mastra-ledger-codec.property.test.ts',
  ]);
  expect(mutationPartitions().some((row) => row.name === previous.name || row.name === v2.name)).toBe(false);
  const reportFor = (partition: typeof previous) => {
    const base = coverage();
    return {
      ...base,
      run_id: 'scope-' + partition.name,
      manifest_sha256: 'c'.repeat(64),
      sources: partition.sources!.map((file) => digest(file)),
      module_inputs: partition.sources!.map((file) => digest(file)),
      test_inputs: partition.tests!.map((file) => digest(file)),
      test_selection: { contour: partition.name, tests: partition.tests! },
      metrics: partition.sources!.map((file) => ({
        ...base.metrics[0]!,
        file,
        functions: [{ ...base.metrics[0]!.functions[0]!, identity: file + '#fixture' }],
      })),
    };
  };
  const recoveryReport = reportFor(recovery);
  const recoveryHistory = contourAttempts(recoveryReport, receipt, 'a'.repeat(64));
  expect(recoveryHistory).toHaveLength(1);
  expect(recoveryHistory[0]!.contour).toBe(recovery.name);
  expect(() =>
    contourAttempts(
      { ...recoveryReport, test_selection: { ...recoveryReport.test_selection, contour: recoveryV2.name } },
      receipt,
    ),
  ).toThrow('Contour Source selection differs');
  const prior = reportFor(previous);
  const v2Report = reportFor(v2);
  const historical = mergeContourProgress(
    mergeContourProgress(empty, contourAttempts(prior, receipt, 'd'.repeat(64))),
    contourAttempts(v2Report, receipt, 'f'.repeat(64)),
  );
  expect(mergeContourProgress(historical, []).attempts).toEqual(historical.attempts);
  expect(renderContourProgress(historical)).toContain('bun-session-handoff (retired)');
  expect(renderContourProgress(historical)).toContain('bun-session-handoff-v2 (retired)');
  expect(renderContourProgress(historical)).toContain('| bun-session-handoff-v3 | unknown');
  expect(
    selectContourCampaign(historical, 'unclosed', receipt.commit, 'coverage-only').map((row) => row.name),
  ).toContain(current.name);
  expect(() =>
    contourAttempts({ ...prior, test_selection: { ...prior.test_selection, contour: current.name } }, receipt),
  ).toThrow('Contour Source selection differs');
  expect(() =>
    contourAttempts({ ...v2Report, test_selection: { ...v2Report.test_selection, contour: current.name } }, receipt),
  ).toThrow('Contour Source selection differs');
  const successor = reportFor(current);
  expect(() =>
    contourAttempts({ ...successor, test_selection: { ...successor.test_selection, contour: previous.name } }, receipt),
  ).toThrow('Contour Source selection differs');
  const complete = mergeContourProgress(historical, contourAttempts(successor, receipt, 'e'.repeat(64)));
  expect(complete.attempts).toHaveLength(3);
  expect(
    selectContourCampaign(complete, 'unclosed', receipt.commit, 'coverage-only').map((row) => row.name),
  ).not.toContain(current.name);
  expect(mergeContourProgress(complete, contourAttempts(successor, receipt, 'e'.repeat(64)))).toEqual(complete);
  expect(() =>
    mergeContourProgress(complete, [
      { ...complete.attempts.find((row) => row.contour === current.name)!, status: 'changed' },
    ]),
  ).toThrow('Conflicting contour run');
});

test('retired governance observations survive the split without closing the new active contour', () => {
  const prior = coverage();
  const old = mutationPartitions({ includeRetired: true }).find((row) => row.name === 'main-governance')!;
  const source = 'src/governance/edictum-boundary.ts';
  prior.test_selection = { contour: old.name, tests: [...old.tests!] };
  prior.sources = [digest(source)];
  prior.module_inputs = [digest(source)];
  prior.test_inputs = old.tests!.map((file) => digest(file));
  prior.metrics[0]!.file = source;
  const attempts = contourAttempts(prior, receipt);
  const snapshot = mergeContourProgress(empty, attempts);
  expect(snapshot.attempts[0]?.accepted).toBe(true);
  const rendered = renderContourProgress(snapshot);
  expect(rendered).toContain('main-governance (retired)');
  expect(rendered).toContain('| main-governance-validation | unknown');
  expect(rendered).toContain(zeroOfActive);
  expect(() =>
    mergeContourProgress(empty, [
      {
        ...attempts[0]!,
        sources: [digest(source), digest('src/governance/workflow-approval-consumption-contract.ts')],
      },
    ]),
  ).toThrow('Contour Source selection differs');
  const owners = mutationPartitions().filter((row) =>
    row.sources?.includes('src/governance/workflow-approval-consumption-contract.ts'),
  );
  expect(owners.map((row) => row.name)).toEqual(['main-governance-validation']);
});

test('installer and release have disjoint active scopes and preserve the original observation', () => {
  const active = mutationPartitions();
  const installer = active.find((row) => row.name === 'bun-cli-installer')!;
  const release = active.find((row) => row.name === 'bun-cli-release')!;
  const original = mutationPartitions({ includeRetired: true }).find(
    (row) => row.name === 'bun-cli-release-and-installation',
  )!;
  expect(installer.sources).toEqual(['bin/install.ts']);
  expect(installer.tests).toEqual(['tests/install-toolchain.test.ts']);
  expect(release.tests).toEqual(original.tests);
  expect(original.sources).toEqual([...installer.sources!, ...release.sources!]);
  expect(active.filter((row) => row.sources?.includes('bin/install.ts')).map((row) => row.name)).toEqual([
    installer.name,
  ]);

  const previous = coverage();
  previous.test_selection = { contour: original.name, tests: original.tests! };
  previous.sources = original.sources!.map((file) => digest(file));
  previous.module_inputs = previous.sources;
  previous.test_inputs = original.tests!.map((file) => digest(file));
  previous.metrics = original.sources!.map((file) => ({
    ...previous.metrics[0]!,
    file,
    functions: [{ ...previous.metrics[0]!.functions[0]!, identity: file + '#fixture' }],
  }));
  const snapshot = mergeContourProgress(empty, contourAttempts(previous, receipt));
  expect(renderContourProgress(snapshot)).toContain('bun-cli-release-and-installation (retired)');
  expect(selectContourCampaign(snapshot, 'unclosed', receipt.commit, 'coverage-only').map((row) => row.name)).toContain(
    installer.name,
  );
  expect(() =>
    contourAttempts({ ...previous, test_selection: { contour: installer.name, tests: installer.tests! } }, receipt),
  ).toThrow('Contour Source selection differs');
});

test.each([
  'missing',
  'duplicate',
  'foreign',
  'same-identity',
  'wrong-successor',
  'no-adapter',
  'uncapped-adapter',
  'extra-field',
] as const)('v3 rejects %s adapter identity reuse', (kind) => {
  const report = frozenCrapV3WithAdapter();
  if (kind === 'missing') report.identity_reuses = [];
  if (kind === 'duplicate') report.identity_reuses.push({ ...report.identity_reuses[0]! });
  if (kind === 'foreign') report.identity_reuses[0]!.original_identity = 'src/foreign.ts#caller';
  if (kind === 'same-identity')
    report.identity_reuses[0]!.successor_identity = report.identity_reuses[0]!.original_identity;
  if (kind === 'wrong-successor') report.identity_reuses[0]!.successor_identity = 'src/config/project-context.ts#other';
  if (kind === 'no-adapter') report.functions.pop();
  if (kind === 'uncapped-adapter') report.functions[3]!.maximum_complexity = 11;
  if (kind === 'extra-field') report.identity_reuses[0]!.unreviewed_claim = true;
  expect(() => contourAttempts(report, receipt)).toThrow();
});

function projected(c = coverage(), m = mutation()) {
  return mergeContourProgress(empty, [...contourAttempts(c, receipt), ...contourAttempts(m, receipt)]);
}

test('zero evidence keeps canonical static and executable contours visible as unknown', () => {
  const report = renderContourProgress(mergeContourProgress(empty, []));
  const partitions = mutationPartitions();
  for (const partition of partitions) expect(report).toContain('| ' + partition.name + ' |');
  expect(report).toContain('**0/' + partitions.filter((row) => row.environment !== 'static').length + '**');
  expect(report).toContain('N/A: static exports');
  expect(report).toContain('exact coverage qualification');
});

test('contract and fuzz scenarios are selected by their source owners', () => {
  const active = mutationPartitions();
  const config = active.find((row) => row.name === 'main-config');
  const publicIngress = active.find((row) => row.name === 'main-public-ingress');
  const envelopes = active.find((row) => row.name === 'main-envelopes');
  const cedar = active.find((row) => row.name === 'main-cedar');
  const governance = active.find((row) => row.name === 'bun-governance-and-public-contracts');
  const hostState = active.find((row) => row.name === 'bun-host-state');
  expect(config?.tests).toContain('tests/fuzz-config.test.ts');
  expect(publicIngress).toMatchObject({
    sources: ['src/contracts/public-ingress.ts'],
    tests: [
      'tests/public-ingress-boundary.test.ts',
      'tests/fuzz-public-ingress.test.ts',
      'tests/public-ingress-error-fallback.test.ts',
    ],
  });
  expect(envelopes).toMatchObject({
    sources: ['src/contracts/envelopes.ts'],
    tests: ['tests/envelopes-boundary.test.ts', 'tests/fuzz-envelopes.test.ts', 'tests/zombies.test.ts'],
  });
  expect(cedar?.tests).toContain('tests/fuzz-authorization.test.ts');
  expect(governance?.tests).toContain('tests/fuzz-public-ingress.test.ts');
  expect(governance?.tests).toContain('tests/fuzz-envelopes.test.ts');
  expect(hostState).toMatchObject({
    sources: ['src/host-state.ts', 'src/trusted-host.ts', 'src/contracts/work-state-schema.ts'],
    tests: [
      'tests/automatic-work-absorption.test.ts',
      'tests/bun/host-state.test.ts',
      'tests/bun/task-source-writer-report.test.ts',
      'tests/bun/terminal-assurance-atomic.test.ts',
      'tests/bun/terminal-assurance-authorized.test.ts',
      'tests/bun/terminal-assurance-evidence.test.ts',
      'tests/stopped-source-capture.test.ts',
    ],
  });
  expect(active.flatMap((row) => row.tests ?? [])).not.toContain('tests/fuzz.test.ts');
  expect(active.some((row) => row.name === 'main-contracts')).toBe(false);
  expect(mutationPartitions({ includeRetired: true }).find((row) => row.name === 'main-contracts')).toMatchObject({
    environment: 'retired',
    sources: ['src/contracts/public-ingress.ts', 'src/contracts/envelopes.ts'],
    tests: [
      'tests/public-ingress-boundary.test.ts',
      'tests/envelopes-boundary.test.ts',
      'tests/fuzz.test.ts',
      'tests/zombies.test.ts',
    ],
  });
  const owners = active.flatMap((row) => (row.sources ?? []).map((source) => [source, row.name] as const));
  expect(
    owners
      .filter(([source]) => ['src/contracts/public-ingress.ts', 'src/contracts/envelopes.ts'].includes(source))
      .sort(([left], [right]) => left.localeCompare(right)),
  ).toEqual([
    ['src/contracts/envelopes.ts', 'main-envelopes'],
    ['src/contracts/public-ingress.ts', 'main-public-ingress'],
  ]);
});

function retiredCoverage() {
  const c = coverage();
  const sources = [digest('src/contracts/public-ingress.ts'), digest('src/contracts/envelopes.ts')];
  const tests = [
    'tests/public-ingress-boundary.test.ts',
    'tests/envelopes-boundary.test.ts',
    // Historical report fixture: preserve the recorded v1 test path as old evidence.
    'tests/fuzz.test.ts',
    'tests/zombies.test.ts',
  ];
  return {
    ...c,
    sources,
    module_inputs: sources,
    test_selection: { contour: 'main-contracts', tests },
    test_inputs: tests.map((file) => digest(file)),
    metrics: sources.map(({ path: file }) => ({
      ...structuredClone(c.metrics[0]!),
      file,
      functions: [{ identity: file + '#fixture', complexity: 2, coverage: 1, crap: 2 }],
    })),
  };
}

test('retired coverage retains its owner status and is idempotent historical evidence', () => {
  const original = contourAttempts(retiredCoverage(), receipt);
  expect(original).toHaveLength(1);
  expect(original[0]).toMatchObject({ contour: 'main-contracts', status: 'focused-diagnostic', accepted: true });
  const before = structuredClone(original);
  const snapshot = mergeContourProgress(empty, original);
  const replay = mergeContourProgress(snapshot, contourAttempts(retiredCoverage(), receipt));
  expect(replay).toEqual(snapshot);
  expect(replay.attempts).toEqual(before);
  const report = renderContourProgress(replay);
  expect(report).toContain('main-contracts (retired)');
  expect(report).toContain('focused-diagnostic; owner accepted locally');
  expect(report).toContain('Child results never synthesize a parent result');
  expect(report).toContain(zeroOfActive);
  const conflict = structuredClone(before);
  conflict[0]!.status = 'changed';
  expect(() => mergeContourProgress(snapshot, conflict)).toThrow(/Conflicting/);
});

function retainedRunObservation() {
  const [attempt] = contourAttempts(coverage(), receipt);
  const sources = [digest('bin/run.ts')];
  const tests = ['tests/bun-cache-routing.test.ts', 'tests/run-entrypoint.test.ts'].map((file) => digest(file));
  const tools = [
    {
      path: 'tooling/mutation-partitions.ts',
      sha256: '1208186ac2f4db19f91811e675ebf54223aed63bb4a0bdcebe889ada1a52ba2b',
    },
  ];
  return {
    ...attempt!,
    contour: 'bun-cli-run',
    sources,
    tests,
    tools,
    closure: [...sources, ...tests, ...tools],
    selected_tests: tests,
    coverage_binding: { report_sha256: 'b'.repeat(64), manifest_sha256: 'c'.repeat(64) },
  };
}

test('a historical full selection cannot close the expanded Host coverage campaign', () => {
  const host = mutationPartitions().find(({ name }) => name === 'bun-host-state');
  if (!host?.tests || !host.sources) throw new Error('Host contour is missing.');
  const [record] = boundCoverage(coverage());
  if (!record) throw new Error('Coverage fixture is missing.');
  const sources = host.sources.map((file) => digest(file)),
    tests = ['tests/bun/host-state.test.ts', 'tests/stopped-source-capture.test.ts'].map((file) => digest(file)),
    prior = {
      ...record,
      contour: host.name,
      sources,
      tests,
      closure: [...sources, ...tests, ...record.tools],
      selected_tests: tests,
      selection_complete: true,
    },
    history = mergeContourProgress(empty, [prior]);
  expect(history.attempts).toEqual([prior]);
  expect(selectContourCampaign(history, 'unclosed', receipt.commit, 'coverage-only').map(({ name }) => name)).toContain(
    host.name,
  );

  const currentTests = host.tests.map((file) => digest(file));
  const finished = mergeContourProgress(history, [
    {
      ...prior,
      run_id: 'expanded-host-run',
      tests: currentTests,
      closure: [...sources, ...currentTests, ...prior.tools],
      selected_tests: currentTests,
    },
  ]);
  expect(
    selectContourCampaign(finished, 'unclosed', receipt.commit, 'coverage-only').map(({ name }) => name),
  ).not.toContain(host.name);
});

test('snapshot import retains the old selection of a reused contour name without closing its current campaign', () => {
  const attempt = retainedRunObservation();
  const root = mkdtempSync(path.join(tmpdir(), 'contour-history-'));
  try {
    const input = path.join(root, 'retained.json');
    writeFileSync(input, JSON.stringify({ ...empty, attempts: [attempt] }));
    const output = path.join(root, 'published');
    const args = ['--snapshot', input, '--output', output];
    runContourProgress(args, root);
    const json = path.join(output, 'CONTOUR-STATUS.json');
    const markdown = path.join(output, 'CONTOUR-STATUS.md');
    const bytes = readFileSync(json, 'utf8');
    const report = readFileSync(markdown, 'utf8');
    const snapshot = mergeContourProgress(JSON.parse(bytes), []);
    expect(snapshot.attempts).toEqual([attempt]);
    expect(report.endsWith('\n\n')).toBe(false);
    expect(report).toContain('bun-cli-run-retired (retired)');
    expect(report).toContain('| bun-cli-run | unknown |');
    expect(report).toContain(zeroOfActive);
    expect(
      selectContourCampaign(snapshot, 'unclosed', receipt.commit, 'coverage-only').map(({ name }) => name),
    ).toContain('bun-cli-run');
    runContourProgress(args, root);
    expect(readFileSync(json, 'utf8')).toBe(bytes);
    expect(readFileSync(markdown, 'utf8')).toBe(report);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('a reused contour name cannot import mismatched historical registry, Source, or executed-test bindings', () => {
  const attempt = retainedRunObservation();
  const currentSources = [...attempt.sources, digest('src/documentation/forward-journal.ts')];
  const currentTools = [digest('tooling/mutation-partitions.ts', 'd')];
  expect(() => mergeContourProgress(empty, [{ ...attempt, tools: currentTools }])).toThrow(/executed tests differ/);
  expect(() => mergeContourProgress(empty, [{ ...attempt, sources: currentSources }])).toThrow(/Source selection/);
  expect(() => mergeContourProgress(empty, [{ ...attempt, selected_tests: attempt.tests.slice(1) }])).toThrow(
    /executed tests differ/,
  );
  expect(() => mergeContourProgress(empty, [{ ...attempt, tests: attempt.tests.slice(1) }])).toThrow(
    /executed test digest differs/,
  );
  expect(() =>
    mergeContourProgress(empty, [
      {
        ...attempt,
        tests: [{ ...attempt.tests[0]!, sha256: 'f'.repeat(64) }, ...attempt.tests.slice(1)],
      },
    ]),
  ).toThrow(/executed test digest differs/);

  const currentTests = [...attempt.tests, digest('tests/terminal-owner-release.test.ts')];
  const current = {
    ...attempt,
    run_id: 'current-run',
    tests: currentTests,
    selected_tests: currentTests,
    tools: currentTools,
    closure: [...attempt.sources, ...currentTests, ...currentTools],
  };
  const mixed = mergeContourProgress(empty, [attempt, current]);
  expect(mixed.attempts).toHaveLength(2);
  expect(
    selectContourCampaign(mixed, 'unclosed', receipt.commit, 'coverage-only').map(({ name }) => name),
  ).not.toContain('bun-cli-run');
  expect(renderContourProgress(mixed)).toContain(oneOfActive);
});

test('a retired complete pair and frozen proof never close either active child', () => {
  const c = retiredCoverage();
  const m = mutation();
  m.source_inputs = structuredClone(c.sources);
  m.selected_partitions = ['main-contracts'];
  m.test_inputs = structuredClone(c.test_inputs);
  m.partition_source_bindings = [
    {
      partition: 'main-contracts',
      tests: [...c.test_selection.tests],
      source_inputs: structuredClone(c.sources),
    },
  ];
  const legacy = {
    ...m,
    partition_statuses: { 'main-contracts': { Killed: 3 } },
    runner_processes: m.runner_processes.map((row) => ({ ...row, partition: 'main-contracts' })),
  };
  const frozen = frozenCrap(c);
  const crap = {
    ...frozen,
    contour: 'main-contracts',
    original_sources: structuredClone(c.sources),
    functions: [
      ...frozen.functions,
      { ...frozen.functions[0]!, identity: 'original#second', current_identity: 'current#second' },
    ],
  };
  const observations = [
    ...contourAttempts(c, receipt),
    ...contourAttempts(legacy, receipt),
    ...contourAttempts(crap, receipt),
  ];
  expect(observations.every((row) => row.accepted)).toBe(true);
  const snapshot = mergeContourProgress(empty, observations);
  expect(mergeContourProgress(snapshot, observations)).toEqual(snapshot);
  const report = renderContourProgress(snapshot);
  expect(report).toContain(zeroOfActive);
  expect(report).toContain('scoped-proof-pass; owner accepted locally');
  expect(report).toContain('pilot-pass; owner accepted locally');
  expect(report).not.toContain('local triple recorded');
  const unknown = { ...legacy, run_id: 'mutation-unknown', status: 'unknown', effective_score: 0 };
  const failed = contourAttempts(unknown, receipt);
  expect(failed[0]).toMatchObject({ status: 'unknown', accepted: false });
  const after = mergeContourProgress(snapshot, failed);
  expect(after.attempts.slice(0, observations.length)).toEqual(snapshot.attempts);
  expect(renderContourProgress(after)).toContain('3/3 (unknown; raw runner Killed; unqualified)');
});

test('compatible complete observations record a local maximum without claiming frozen or freshness acceptance', () => {
  const snapshot = projected();
  const report = renderContourProgress(snapshot);
  expect(report).toContain(oneOfActive);
  expect(report).toContain('1/1 · 1/1 · 1/1 · 1/1');
  expect(report).toContain('2 / 2');
  expect(report).toContain('3/3 (pilot-pass; assertion-confirmed)');
  expect(report).toContain('Current freshness: unverified');
  expect(report).toContain('qualification: pending');
  expect(snapshot.attempts.map((row) => row.tool_fingerprint)).toEqual(['b'.repeat(64), 'c'.repeat(64)]);
});

test('coverage and mutation pair remains recorded when the scoped frozen CRAP receipt is absent', () => {
  const report = renderContourProgress(projected());
  expect(report).toContain('Historical contours with exact F/L/S/B coverage: **1/' + activeCount + '**.');
  expect(report).toContain(
    'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **0/' + activeCount + '**.',
  );
  expect(report).toContain(
    'Historical complete coverage + assertion-confirmed mutation pair closures: **1/' + activeCount + '**',
  );
  expect(report).toContain(
    'Separate same-coverage-run local triples with scoped frozen CRAP: **0/' + activeCount + '**',
  );
});

test.each(['coverage-run', 'source', 'test', 'tool', 'closure', 'functions'] as const)(
  'scoped frozen CRAP with mismatched %s cannot complete a local triple',
  (kind) => {
    const c = coverage();
    const crap = frozenCrap(c);
    if (kind === 'coverage-run') {
      crap.run_id = 'coverage-other';
      crap.coverage_run_id = 'coverage-other';
    }
    if (kind === 'source') {
      crap.sources[0]!.sha256 = 'd'.repeat(64);
      for (const input of crap.module_inputs) if (input.path === crap.sources[0]!.path) input.sha256 = 'd'.repeat(64);
    }
    if (kind === 'test') crap.test_inputs[0]!.sha256 = 'd'.repeat(64);
    if (kind === 'tool') crap.tool_inputs[0]!.sha256 = 'd'.repeat(64);
    if (kind === 'closure') crap.module_inputs.push(digest('src/extra-dependency.ts', 'd'));
    if (kind === 'functions')
      crap.functions.push({ ...crap.functions[0]!, identity: 'original#extra', current_identity: 'current#extra' });
    const snapshot = mergeContourProgress(empty, [
      ...boundCoverage(c),
      ...contourAttempts(mutation(), receipt),
      ...contourAttempts(crap, receipt),
    ]);
    const report = renderContourProgress(snapshot);
    expect(report).toContain(
      'Historical complete coverage + assertion-confirmed mutation pair closures: **1/' + activeCount + '**',
    );
    expect(report).toContain(
      'Separate same-coverage-run local triples with scoped frozen CRAP: **0/' + activeCount + '**',
    );
    expect(report).toContain(
      'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **0/' + activeCount + '**.',
    );
  },
);

test.each(['coverage_report_sha256', 'manifest_sha256'] as const)(
  'same-run frozen CRAP cannot bind to measured coverage with a different %s',
  (field) => {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-frozen-binding-'));
    let passed = false;
    try {
      const measured = {
        ...coverage(),
        manifest_sha256: 'b'.repeat(64),
        source_fingerprint: 'c'.repeat(64),
        test_fingerprint: 'd'.repeat(64),
      };
      const coverageFile = path.join(root, 'coverage.json');
      const frozenFile = path.join(root, 'frozen.json');
      const mutationFile = path.join(root, 'mutation.json');
      const output = path.join(root, 'published');
      const measuredBytes = JSON.stringify(measured) + '\n';
      writeFileSync(coverageFile, measuredBytes);
      const scoped = {
        ...frozenCrap(measured),
        coverage_report_sha256: new Bun.CryptoHasher('sha256').update(measuredBytes).digest('hex'),
      };
      scoped[field] = (scoped[field][0] === 'f' ? 'e' : 'f') + scoped[field].slice(1);
      writeFileSync(frozenFile, JSON.stringify(scoped));
      writeFileSync(mutationFile, JSON.stringify(mutation()));
      mkdirSync(path.join(root, 'operation-outcomes'));
      writeFileSync(
        path.join(root, 'operation-outcomes', measured.run_id + '.json'),
        JSON.stringify({
          schema: 'VidaBunCoverageOperationOutcome/v1',
          run_id: measured.run_id,
          status: 'PASS',
          selection: { contour: measured.test_selection.contour, fingerprint: measured.test_fingerprint },
          input_fingerprints: {
            source: measured.source_fingerprint,
            tests: measured.test_fingerprint,
            tools: measured.tool_fingerprint,
          },
        }),
      );

      runContourProgress(
        [
          '--coverage-run',
          coverageFile,
          '--report',
          frozenFile,
          '--report',
          mutationFile,
          '--commit',
          receipt.commit,
          '--output',
          output,
        ],
        root,
      );
      const snapshot = mergeContourProgress(
        JSON.parse(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')) as unknown,
        [],
      );
      const displayed = readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8');
      expect(snapshot.attempts).toHaveLength(4);
      expect(displayed).toContain(
        'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **0/' + activeCount + '**.',
      );
      expect(displayed).toContain(
        'Separate same-coverage-run local triples with scoped frozen CRAP: **0/' + activeCount + '**.',
      );
      expect(selectContourCampaign(snapshot, 'unclosed', receipt.commit).map((row) => row.name)).toContain('main-host');
      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true });
    }
  },
);

test('compatible exact coverage, scoped frozen CRAP and assertion-confirmed mutation form a separate local triple', () => {
  const c = coverage();
  const snapshot = mergeContourProgress(empty, [
    ...boundCoverage(c),
    ...contourAttempts(mutation(), receipt),
    ...contourAttempts(frozenCrap(c), receipt),
  ]);
  const report = renderContourProgress(snapshot);
  expect(selectContourCampaign(snapshot, 'all', receipt.commit)).toHaveLength(activeCount);
  expect(selectContourCampaign(snapshot, 'unclosed', receipt.commit).map((row) => row.name)).not.toContain('main-host');
  expect(selectContourCampaign(snapshot, 'unclosed', 'a-new-source-commit')).toHaveLength(activeCount);
  expect(
    selectContourCampaign(snapshot, 'all', receipt.commit).some((row) =>
      ['static', 'retired'].includes(row.environment ?? ''),
    ),
  ).toBe(false);
  expect(report).toContain(
    'Historical complete coverage + assertion-confirmed mutation pair closures: **1/' + activeCount + '**',
  );
  expect(report).toContain(
    'Separate same-coverage-run local triples with scoped frozen CRAP: **1/' + activeCount + '**',
  );
  expect(report).toContain('Historical contours with exact F/L/S/B coverage: **1/' + activeCount + '**.');
  expect(report).toContain(
    'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **1/' + activeCount + '**.',
  );
  expect(report).toContain(
    'Historical complete local coverage + mutation + frozen CRAP closure: `coverage-1` + `mutation-1` + `coverage-1`.',
  );
  expect(report).toContain('Current freshness: unverified');
  expect(report).toContain('qualification: pending');
});

test('historic unbound frozen proof is retained and enriched only by reimporting the same exact evidence', () => {
  const coverageReport = coverage();
  const proof = frozenCrap(coverageReport);
  const [oldProof] = contourAttempts(proof, receipt);
  delete oldProof!.coverage_binding;
  const historic = mergeContourProgress(empty, [...contourAttempts(coverageReport, receipt), oldProof!]);
  expect(historic.attempts).toHaveLength(2);
  expect(renderContourProgress(historic)).toContain(
    'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **0/' + activeCount + '**.',
  );

  const observed = [...boundCoverage(coverageReport), ...contourAttempts(proof, receipt)];
  const recovered = mergeContourProgress(serializeContourProgress(historic), observed);
  expect(recovered.attempts).toHaveLength(2);
  expect(renderContourProgress(recovered)).toContain(
    'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **1/' + activeCount + '**.',
  );
  expect(mergeContourProgress(serializeContourProgress(recovered), observed)).toEqual(recovered);
  expect(() =>
    mergeContourProgress(recovered, contourAttempts({ ...proof, manifest_sha256: 'f'.repeat(64) }, receipt)),
  ).toThrow('Conflicting coverage report/manifest binding');
});

test('coverage and same-run frozen proof are visible while mutation remains open', () => {
  const c = coverage();
  const snapshot = mergeContourProgress(empty, [...boundCoverage(c), ...contourAttempts(frozenCrap(c), receipt)]);
  const report = renderContourProgress(snapshot);
  expect(report).toContain('Historical contours with exact F/L/S/B coverage: **1/' + activeCount + '**.');
  expect(report).toContain(
    'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **1/' + activeCount + '**.',
  );
  expect(report).toContain(
    'Separate same-coverage-run local triples with scoped frozen CRAP: **0/' + activeCount + '**',
  );
});

test('v2 projects retained and new measurements while excluding removed roles from current maxima', () => {
  const c = coverageWithTwoFunctions();
  const crap = frozenCrapV2(c);
  const [attempt] = contourAttempts(crap, receipt);
  expect(attempt).toBeDefined();
  if (!attempt) throw new Error('v2 CRAP projection missing');
  expect(attempt.producer_schema).toBe('VidaScopedCrapBudgetReport/v2');
  expect(attempt.lane).toBe('frozen-crap');
  expect(attempt.function_count).toBe(2);
  expect(attempt.max_cc).toBe(3);
  expect(attempt.max_entry_crap).toBe(3);
  expect(attempt.accepted).toBe(true);
  const snapshot = mergeContourProgress(empty, [
    ...boundCoverage(c),
    ...contourAttempts(mutation(), receipt),
    ...contourAttempts(crap, receipt),
  ]);
  const report = renderContourProgress(snapshot);
  expect(report).toContain(
    'Separate same-coverage-run local triples with scoped frozen CRAP: **1/' + activeCount + '**',
  );
  expect(report).toContain('Current freshness: unverified');
  expect(report).toContain('qualification: pending');
});

test('v2 accepts a pure original Source removal with no function row for that file', () => {
  const crap = frozenCrapV2();
  crap.original_sources.push(digest('src/config/retired-empty.ts', 'e'));
  const [attempt] = contourAttempts(crap, receipt);
  expect(attempt?.accepted).toBe(true);
  expect(attempt?.function_count).toBe(2);
});

test('v2 accepts a pure current Source addition with no original Source mapping', () => {
  const crap = frozenCrapV2();
  crap.original_sources = [];
  crap.source_mappings = [];
  crap.functions = [
    {
      kind: 'new',
      identity: 'src/config/host-capability.ts#new-function',
      current_identity: 'src/config/host-capability.ts#new-function',
      maximum_complexity: 2,
      maximum_crap: 3,
      complexity: 2,
      coverage: 1,
      crap: 2,
      rationale: 'New source has a bounded reviewed function.',
    },
  ];
  const [attempt] = contourAttempts(crap, receipt);
  expect(attempt?.accepted).toBe(true);
  expect(attempt?.function_count).toBe(1);
});

test.each([
  'new-original-field',
  'removed-current-field',
  'budget-bound',
  'non-integer-complexity',
  'non-integer-original-complexity',
  'non-integer-budget',
  'nonpositive-crap-budget',
  'nonfinite-crap',
  'crap-budget-bound',
  'retained-crap-mismatch',
  'new-crap-mismatch',
  'new-cap-too-high',
  'new-crap-cap-too-high',
  'new-cap-noninteger',
  'incomplete-coverage',
  'source-map',
  'source-overlap',
  'function-overlap',
  'shared-identity-reset',
  'short-rationale',
] as const)('v2 rejects %s', (kind) => {
  const crap = frozenCrapV2(coverageWithTwoFunctions());
  if (kind === 'new-original-field') Object.assign(crap.functions[1]!, { original_source_complexity: 1 });
  if (kind === 'removed-current-field') Object.assign(crap.functions[2]!, { complexity: 1 });
  if (kind === 'budget-bound') Object.assign(crap.functions[0]!, { maximum_complexity: 2 });
  if (kind === 'non-integer-complexity') Object.assign(crap.functions[0]!, { complexity: 2.5 });
  if (kind === 'non-integer-original-complexity')
    Object.assign(crap.functions[0]!, { original_source_complexity: 4.5 });
  if (kind === 'non-integer-budget') Object.assign(crap.functions[0]!, { maximum_complexity: 2.5 });
  if (kind === 'nonpositive-crap-budget') Object.assign(crap.functions[0]!, { maximum_crap: 0 });
  if (kind === 'nonfinite-crap') Object.assign(crap.functions[0]!, { crap: Number.POSITIVE_INFINITY });
  if (kind === 'crap-budget-bound') Object.assign(crap.functions[0]!, { maximum_crap: 2 });
  if (kind === 'retained-crap-mismatch') Object.assign(crap.functions[0]!, { crap: 2 });
  if (kind === 'new-crap-mismatch') Object.assign(crap.functions[1]!, { crap: 1 });
  if (kind === 'new-cap-too-high') Object.assign(crap.functions[1]!, { maximum_complexity: 11 });
  if (kind === 'new-crap-cap-too-high') Object.assign(crap.functions[1]!, { maximum_crap: 11 });
  if (kind === 'new-cap-noninteger') Object.assign(crap.functions[1]!, { maximum_crap: 2.5 });
  if (kind === 'incomplete-coverage') Object.assign(crap.functions[1]!, { coverage: 0.5 });
  if (kind === 'source-map') crap.source_mappings[0]!.current_path = 'src/other.ts';
  if (kind === 'source-overlap') crap.source_mappings.push({ ...crap.source_mappings[0]! });
  if (kind === 'function-overlap') {
    const retainedCurrent = String((crap.functions[0]! as Record<string, unknown>).current_identity);
    Object.assign(crap.functions[1]!, { identity: retainedCurrent, current_identity: retainedCurrent });
  }
  if (kind === 'shared-identity-reset') {
    const file = 'src/config/host-capability.ts';
    crap.original_sources.push(digest(file, 'e'));
    crap.functions.push({
      kind: 'removed',
      identity: `${file}#new-function`,
      file,
      rationale: 'A shared identity must not reset its retained ceiling.',
    });
  }
  if (kind === 'short-rationale') Object.assign(crap.functions[1]!, { rationale: 'short' });
  expect(() => contourAttempts(crap, receipt)).toThrow();
});

test.each(['malformed', 'global-claim', 'selection-mode'] as const)(
  'scoped CRAP %s metadata is rejected instead of becoming frozen evidence',
  (kind) => {
    const crap = frozenCrap();
    if (kind === 'malformed') crap.full_qualification = true;
    else if (kind === 'selection-mode') crap.test_selection.mode = 'full-current-test-set';
    else Object.assign(crap, { global_qualification_accepted: true });
    expect(() => contourAttempts(crap, receipt)).toThrow();
  },
);

test.each(['source', 'test', 'tool', 'missing-test', 'missing-tool', 'dependency'] as const)(
  'incompatible %s closure cannot assemble a synthetic maximum',
  (kind) => {
    const m = mutation();
    if (kind === 'source') {
      m.partition_source_bindings[0]!.source_inputs[0]!.sha256 = 'd'.repeat(64);
      m.source_inputs[0]!.sha256 = 'd'.repeat(64);
    }
    if (kind === 'dependency') m.source_inputs[1]!.sha256 = 'd'.repeat(64);
    if (kind === 'test') m.test_inputs[0]!.sha256 = 'd'.repeat(64);
    if (kind === 'tool') m.tool_inputs[0]!.sha256 = 'd'.repeat(64);
    if (kind === 'missing-test') {
      m.test_inputs = [];
      m.partition_source_bindings[0]!.tests = [];
    }
    if (kind === 'missing-tool') m.tool_inputs = [];
    expect(renderContourProgress(projected(coverage(), m))).toContain(zeroOfActive);
  },
);

test.each(['timeout', 'signal', 'output', 'custody', 'runtime', 'survivor', 'provenance'] as const)(
  'later %s does not erase a historical maximum or count as a confirmed kill',
  (kind) => {
    const before = projected();
    const m = mutation();
    m.run_id = 'mutation-2';
    const process = m.runner_processes[0]!;
    if (kind === 'timeout') process.timed_out = true;
    if (kind === 'signal') Object.assign(process, { signal: 'SIGKILL' });
    if (kind === 'output') process.output_complete = false;
    if (kind === 'custody') process.process_custody.processGroupTerminationObserved = false;
    if (kind === 'runtime') process.observed_exit_code = 1;
    if (kind === 'survivor')
      Object.assign(m, {
        status: 'fail',
        effective_score: 0.5,
        partition_statuses: { 'main-host': { Killed: 2, Survived: 1 } },
      });
    if (kind === 'provenance') Object.assign(m, { provenance_errors: ['unconfirmed assertion'] });
    const after = mergeContourProgress(
      before,
      contourAttempts(m, { ...receipt, recorded_at: '2026-10-15T01:00:00.000Z' }),
    );
    expect(after.attempts.at(-1)!.accepted).toBe(false);
    const report = renderContourProgress(after);
    expect(report).toContain(oneOfActive);
    expect(report).toContain('unqualified');
    expect(report).toContain('mutation-1');
    expect(report).toContain('mutation-2');
  },
);

test('partial coverage retains its denominator and cannot supply missing branches from another Source', () => {
  const c = coverage();
  c.metrics[0]!.coverage.branches = { covered: 0, total: 1 };
  const report = renderContourProgress(projected(c));
  expect(report).toContain('1/1 · 1/1 · 1/1 · 0/1');
  expect(report).toContain(zeroOfActive);
});

test('captured tests outside the declared executed selection do not establish contour completion', () => {
  const c = coverage();
  c.test_inputs.push(digest('tests/other.test.ts'));
  c.test_selection.tests = ['tests/other.test.ts'];
  expect(renderContourProgress(projected(c))).toContain(zeroOfActive);
});

test('a dependency may be classified as a focused tool and campaign Source with the same captured bytes', () => {
  const c = coverage();
  c.tool_inputs.push(digest('src/contracts/envelopes.ts'));
  expect(renderContourProgress(projected(c))).toContain(oneOfActive);
});

test('UNKNOWN with no executed mutants or process receipt retains historical completion and an unknown denominator', () => {
  const report = mutation();
  Object.assign(report, {
    run_id: 'mutation-not-launched',
    status: 'unknown',
    effective_score: null,
    runner_processes: [],
    partition_statuses: {},
    partition_source_bindings: [{ partition: 'main-host', source_inputs: [] }],
  });
  const snapshot = mergeContourProgress(
    projected(),
    contourAttempts(report, { ...receipt, recorded_at: '2026-10-15T02:00:00.000Z' }),
  );
  expect(snapshot.attempts.at(-1)!.mutants).toBeNull();
  expect(renderContourProgress(snapshot)).toContain('unknown (unknown)');
  expect(renderContourProgress(snapshot)).toContain(oneOfActive);
});

test.each(['FAIL', 'UNKNOWN', 'BLOCKED'])(
  'parent %s has no metrics and cannot overwrite a numeric observation',
  (status) => {
    const attempt = contourAttempts(
      { schema: 'VidaBunCoverageOperationOutcome/v1', run_id: 'parent-1', selection: { contour: 'main-host' }, status },
      { ...receipt, recorded_at: '2026-10-15T03:00:00.000Z' },
    );
    const snapshot = mergeContourProgress(projected(), attempt);
    expect(snapshot.attempts.at(-1)!.coverage).toBeNull();
    expect(snapshot.attempts.at(-1)!.accepted).toBe(false);
    const document = renderContourProgress(snapshot);
    expect(document).toContain(oneOfActive);
    expect(document).toContain('1/1 · 1/1 · 1/1 · 1/1');
    expect(document).toContain('| ' + status + ' | local maximum recorded');
  },
);

test('merge is deterministic, idempotent and rejects changed results for an existing run', () => {
  const snapshot = projected();
  expect(mergeContourProgress(snapshot, snapshot.attempts)).toEqual(snapshot);
  expect(mergeContourProgress(empty, [...snapshot.attempts].reverse())).toEqual(snapshot);
  const changed = structuredClone(snapshot.attempts[0]!);
  changed.max_cc = 99;
  expect(() => mergeContourProgress(snapshot, [changed])).toThrow('Conflicting contour run');
  const missingCommit = { ...snapshot.attempts[0]!, commit: 'not-captured' };
  const imported = mergeContourProgress(empty, [missingCommit]);
  expect(mergeContourProgress(imported, [snapshot.attempts[0]!]).attempts[0]!.commit).toBe('fixture-commit');
  expect(mergeContourProgress(snapshot, [missingCommit])).toEqual(snapshot);
  expect(() => mergeContourProgress(snapshot, [{ ...snapshot.attempts[0]!, commit: 'other' }])).toThrow(
    'Conflicting contour commit',
  );
});

test('publication interruption after JSON commit is repaired by regenerating Markdown from the snapshot', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-publication-'));
  try {
    recordContourReport(root, coverage(), '/retained/coverage.json');
    recordContourReport(root, mutation(), '/retained/mutation.json');
    const output = path.join(root, 'published');
    const document = path.join(output, 'CONTOUR-STATUS.md');
    mkdirSync(document, { recursive: true });
    expect(() => runContourProgress(['--output', output], root)).toThrow();
    const committed = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
    rmSync(document, { recursive: true });
    runContourProgress(['--output', output], root);
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(committed);
    expect(readFileSync(document, 'utf8')).toContain(oneOfActive);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('bounded publisher normalizes repeated immutable digests and reloads every over-limit attempt', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-compact-publication-'));
  try {
    const base = contourAttempts({ ...coverage(), run_id: 'large-0' }, receipt)[0]!;
    const sharedDigests = Array.from({ length: 224 }, (_, index) => ({
      path: `packages/agent/tooling/contour-fixture/shared-input-${String(index).padStart(4, '0')}.typescript.ts`,
      sha256: 'a'.repeat(64),
    }));
    const attempts = Array.from({ length: 720 }, (_, index) => ({
      ...base,
      run_id: `large-${index}`,
      artifact: `/retained/coverage-${index}.json`,
      tools: sharedDigests,
      closure: sharedDigests,
    }));
    const legacyBytes = Buffer.byteLength(JSON.stringify({ schema: 'VidaContourProgress/v1', attempts }));
    expect(legacyBytes).toBeGreaterThan(32 * 1024 * 1024);

    runContourProgress([], root, attempts);

    const publishedFile = path.join(root, 'coverage/bun-unified/contours/CONTOUR-STATUS.json');
    const publishedBytes = readContourArtifact(publishedFile);
    expect(publishedBytes.byteLength).toBeLessThanOrEqual(32 * 1024 * 1024);
    const persisted: unknown = JSON.parse(publishedBytes.toString('utf8'));
    expect(persisted).toMatchObject({ schema: 'VidaContourProgress/v3' });
    const reloaded = mergeContourProgress(persisted, []);
    expect(reloaded.attempts).toHaveLength(attempts.length);
    expect(reloaded.attempts[0]!.tools).toEqual(sharedDigests);
    expect(reloaded.attempts[0]!.closure).toEqual(sharedDigests);
    expect(reloaded.attempts.find((attempt) => attempt.run_id === 'large-719')).toMatchObject({
      run_id: 'large-719',
      artifact: '/retained/coverage-719.json',
      tools: sharedDigests,
      closure: sharedDigests,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('compact contour snapshots reject modified catalog content and missing references', () => {
  const attempt = contourAttempts(coverage(), receipt)[0]!;
  const compact = serializeContourProgress(mergeContourProgress(empty, [attempt]));
  const catalogId = Object.keys(compact.digest_catalog)[0]!;
  expect(compact.digest_catalog[catalogId]!.length).toBeGreaterThan(0);

  const changedContent = structuredClone(compact);
  changedContent.digest_entries[changedContent.digest_catalog[catalogId]![0]!]!.sha256 = 'f'.repeat(64);
  expect(() => mergeContourProgress(changedContent, [])).toThrow(
    'Contour digest catalog content does not match its identity.',
  );

  const missingReference = structuredClone(compact);
  delete missingReference.digest_catalog[catalogId];
  expect(() => mergeContourProgress(missingReference, [])).toThrow(
    'Compact contour attempt has unresolved digest references.',
  );
});

test('compact contour snapshots intern near-equal lists and preserve all attempts across v1/v2/v3', () => {
  const base = contourAttempts(coverage(), receipt)[0]!;
  const shared = Array.from({ length: 64 }, (_, index) => digest(`shared-${String(index).padStart(3, '0')}.ts`));
  const attempts = Array.from({ length: 96 }, (_, index) => ({
    ...base,
    run_id: `near-${String(index).padStart(3, '0')}`,
    tools: [...shared, { path: 'variant.ts', sha256: index.toString(16).padStart(64, '0') }],
    closure: [...shared, { path: 'variant.ts', sha256: index.toString(16).padStart(64, '0') }],
  }));
  const expected = mergeContourProgress(empty, attempts);
  const packed = serializeContourProgress(expected);
  const legacy = {
    schema: 'VidaContourProgress/v2',
    digest_catalog: Object.fromEntries(
      Object.entries(packed.digest_catalog).map(([id, indices]) => [
        id,
        indices.map((index) => packed.digest_entries[index]!),
      ]),
    ),
    attempts: packed.attempts,
  };
  expect(packed.digest_entries.filter((entry) => entry.path.startsWith('shared-'))).toEqual(shared);
  expect(packed.digest_entries.filter((entry) => entry.path === 'variant.ts')).toHaveLength(attempts.length);
  expect(mergeContourProgress(packed, [])).toEqual(expected);
  expect(mergeContourProgress(legacy, [])).toEqual(expected);
  expect(serializeContourProgress(mergeContourProgress(legacy, []))).toEqual(packed);
  expect(serializeContourProgress(mergeContourProgress(expected, []))).toEqual(packed);
});

test('compact snapshot repacking preserves admitted attempts without rescanning observation artifacts', () => {
  const deadline = performance.now() + 5_000;
  const root = mkdtempSync(path.join(tmpdir(), 'contour-snapshot-repack-'));
  let passed = false;
  try {
    const output = path.join(root, 'coverage/bun-unified/contours');
    const observations = path.join(output, 'observations');
    mkdirSync(observations, { recursive: true });
    writeFileSync(path.join(observations, 'unadmitted.json'), 'not an admitted observation');
    const expected = mergeContourProgress(empty, contourAttempts(coverage(), receipt));
    const target = path.join(output, 'CONTOUR-STATUS.json');
    writeFileSync(target, JSON.stringify(expected));
    expect(repackContourProgressSnapshot(output)).toEqual({
      attempts: expected.attempts.length,
      report: path.join(output, 'CONTOUR-STATUS.md'),
    });
    const encoded: unknown = JSON.parse(readFileSync(target, 'utf8'));
    expect(encoded).toMatchObject({ schema: 'VidaContourProgress/v3' });
    expect(mergeContourProgress(encoded, [])).toEqual(expected);
    const beforeJson = readFileSync(target);
    const beforeMarkdown = readFileSync(path.join(output, 'CONTOUR-STATUS.md'));
    repackContourProgressSnapshot(output);
    expect(readFileSync(target)).toEqual(beforeJson);
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'))).toEqual(beforeMarkdown);
    expect(() => runContourProgress([], root)).toThrow();
    expect(readFileSync(target)).toEqual(beforeJson);
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'))).toEqual(beforeMarkdown);
    passed = true;
  } finally {
    if (passed && performance.now() < deadline) rmSync(root, { recursive: true });
    else console.error('Retained contour snapshot repack fixture: ' + root);
  }
});

test('compact contour v3 rejects malformed indices, entries, references and noncanonical lists', () => {
  const packed = serializeContourProgress(mergeContourProgress(empty, contourAttempts(coverage(), receipt)));
  const catalogId = Object.keys(packed.digest_catalog).find((id) => packed.digest_catalog[id]!.length > 1)!;
  const firstIndex = packed.digest_catalog[catalogId]![0]!;
  for (const invalid of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, packed.digest_entries.length]) {
    const changed = structuredClone(packed);
    changed.digest_catalog[catalogId]![0] = invalid;
    expect(() => mergeContourProgress(changed, [])).toThrow();
  }
  const duplicateIndex = structuredClone(packed);
  duplicateIndex.digest_catalog[catalogId]!.push(firstIndex);
  expect(() => mergeContourProgress(duplicateIndex, [])).toThrow('Duplicate contour input.');
  const unsorted = structuredClone(packed);
  unsorted.digest_catalog[catalogId]!.reverse();
  expect(() => mergeContourProgress(unsorted, [])).toThrow(
    'Contour digest catalog content does not match its identity.',
  );
  const extraEntry = structuredClone(packed);
  extraEntry.digest_entries.push(digest('unreferenced.ts'));
  expect(() => mergeContourProgress(extraEntry, [])).toThrow('Packed contour snapshot has unreferenced entries.');
  const duplicateEntry = structuredClone(packed);
  duplicateEntry.digest_entries.push({ ...duplicateEntry.digest_entries[firstIndex]! });
  expect(() => mergeContourProgress(duplicateEntry, [])).toThrow('Packed contour digest entries are duplicated.');
  const malformedEntry = structuredClone(packed);
  Object.assign(malformedEntry.digest_entries[firstIndex]!, { extra: true });
  expect(() => mergeContourProgress(malformedEntry, [])).toThrow('Invalid packed contour snapshot.');
  const invalidHash = structuredClone(packed);
  invalidHash.digest_entries[firstIndex]!.sha256 = 'not-a-digest';
  expect(() => mergeContourProgress(invalidHash, [])).toThrow('Invalid packed contour snapshot.');
  const missingField = structuredClone(packed);
  Reflect.deleteProperty(missingField.attempts[0]!.digest_refs, 'tools');
  expect(() => mergeContourProgress(missingField, [])).toThrow(
    'Compact contour attempt has unresolved digest references.',
  );
  const extraField = structuredClone(packed);
  Object.assign(extraField.attempts[0]!.digest_refs, { extra: catalogId });
  expect(() => mergeContourProgress(extraField, [])).toThrow(
    'Compact contour attempt has unresolved digest references.',
  );
  const extraCatalog = structuredClone(packed);
  extraCatalog.digest_catalog[canonicalJsonDigest([])] = [];
  expect(() => mergeContourProgress(extraCatalog, [])).toThrow('Compact contour snapshot has unreferenced evidence.');
});

test('compact contour publication preserves both prior files when packed output exceeds the byte bound', () => {
  const deadline = performance.now() + 5_000;
  const root = mkdtempSync(path.join(tmpdir(), 'contour-packed-publication-bound-'));
  let passed = false;
  try {
    const attempt = contourAttempts(coverage(), receipt)[0]!;
    runContourProgress([], root, [attempt]);
    const output = path.join(root, 'coverage/bun-unified/contours');
    const json = path.join(output, 'CONTOUR-STATUS.json');
    const markdown = path.join(output, 'CONTOUR-STATUS.md');
    const beforeJson = readFileSync(json);
    const beforeMarkdown = readFileSync(markdown);
    const oversized = { ...attempt, run_id: 'over-limit', artifact: '/retained/' + 'x'.repeat(32 * 1024 * 1024) };
    expect(() => runContourProgress([], root, [oversized])).toThrow('Contour publication exceeds byte bound.');
    expect(readFileSync(json)).toEqual(beforeJson);
    expect(readFileSync(markdown)).toEqual(beforeMarkdown);
    expect(mergeContourProgress(JSON.parse(beforeJson.toString('utf8')), [])).toEqual(
      mergeContourProgress(empty, [attempt]),
    );
    passed = true;
  } finally {
    if (passed && performance.now() < deadline) rmSync(root, { recursive: true });
    else console.error('Retained packed contour publication fixture: ' + root);
  }
});

test('legacy mutation summary needs its captured descriptor and rejects a foreign descriptor without losing the snapshot', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-selection-'));
  try {
    const raw = mutation();
    const binding = raw.partition_source_bindings[0]!;
    const legacy = {
      ...raw,
      input_fingerprint: 'e'.repeat(64),
      test_fingerprint: 'f'.repeat(64),
      partition_source_bindings: [
        { partition: binding.partition, source_inputs: binding.source_inputs, source_fingerprint: 'd'.repeat(64) },
      ],
    };
    const descriptor = {
      schema: 'MutationInputDescriptor/v3',
      partition: binding.partition,
      tests: binding.tests,
      input_fingerprint: legacy.input_fingerprint,
      test_fingerprint: legacy.test_fingerprint,
      tool_fingerprint: legacy.tool_fingerprint,
      partition_source_fingerprint: 'd'.repeat(64),
      partition_source_inputs: binding.source_inputs,
      test_inputs: legacy.test_inputs,
      tool_inputs: legacy.tool_inputs,
    };
    const report = path.join(root, 'report.json'),
      selection = path.join(root, 'selection.json');
    writeFileSync(report, JSON.stringify(legacy));
    writeFileSync(selection, JSON.stringify(descriptor));
    recordContourReport(root, coverage(), '/retained/coverage.json');
    const output = path.join(root, 'published');
    runContourProgress(['--output', output, '--report', report], root);
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8')).toContain(zeroOfActive);
    runContourProgress(['--output', output, '--report', report, '--selection', selection], root);
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8')).toContain(oneOfActive);
    const before = readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8');
    writeFileSync(selection, JSON.stringify({ ...descriptor, input_fingerprint: '0'.repeat(64) }));
    expect(() => runContourProgress(['--output', output, '--report', report, '--selection', selection], root)).toThrow(
      'selection differs',
    );
    expect(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8')).toBe(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(['schema', 'static', 'foreign', 'duplicate', 'inventory', 'counter', 'date', 'digest'] as const)(
  'rejects malformed %s without replacing previous observations',
  (kind) => {
    const c = coverage();
    if (kind === 'schema') c.schema = 'foreign';
    if (kind === 'static') c.test_selection.contour = 'main-exports';
    if (kind === 'foreign') c.sources[0]!.path = '../foreign.ts';
    if (kind === 'duplicate') c.test_inputs.push(c.test_inputs[0]!);
    if (kind === 'inventory') c.metrics[0]!.functions = [];
    if (kind === 'counter') c.metrics[0]!.coverage.lines = { covered: 2, total: 1 };
    if (kind === 'digest') c.sources[0]!.sha256 = 'bad';
    expect(() =>
      mergeContourProgress(
        empty,
        contourAttempts(c, { ...receipt, recorded_at: kind === 'date' ? 'bad' : receipt.recorded_at }),
      ),
    ).toThrow();
  },
);

test('file adapter merges independent producer outputs, publishes a snapshot and preserves it after input failure', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-progress-'));
  try {
    recordContourReport(root, coverage(), '/retained/coverage.json');
    recordContourReport(root, mutation(), '/retained/mutation.json');
    const observation = path.join(
      root,
      'coverage/bun-unified/contours/observations',
      [coverage().test_selection.contour, 'coverage', coverage().run_id].join('.') + '.json',
    );
    const observationBefore = statSync(observation);
    const observationBytes = readFileSync(observation, 'utf8');
    recordContourReport(root, coverage(), '/retained/coverage.json');
    expect(statSync(observation).ino).toBe(observationBefore.ino);
    expect(readFileSync(observation, 'utf8')).toBe(observationBytes);
    const conflicting = coverage();
    conflicting.metrics[0]!.coverage.lines = { covered: 0, total: 1 };
    expect(() => recordContourReport(root, conflicting, '/retained/changed.json')).toThrow('Conflicting contour run');
    expect(readFileSync(observation, 'utf8')).toBe(observationBytes);
    expect(statSync(observation).ino).toBe(observationBefore.ino);
    const output = path.join(root, 'published');
    runContourProgress(['--output', output], root);
    const json = path.join(output, 'CONTOUR-STATUS.json');
    const markdown = path.join(output, 'CONTOUR-STATUS.md');
    const before = readFileSync(json, 'utf8');
    const parsed: unknown = JSON.parse(before);
    expect(renderContourProgress(mergeContourProgress(parsed, []))).toBe(readFileSync(markdown, 'utf8'));
    expect(readFileSync(markdown, 'utf8')).toContain(oneOfActive);
    runContourProgress(['--output', output], root);
    expect(readFileSync(json, 'utf8')).toBe(before);
    const bad = path.join(root, 'bad.json');
    writeFileSync(bad, '{}');
    expect(() => runContourProgress(['--output', output, '--report', bad], root)).toThrow();
    expect(readFileSync(json, 'utf8')).toBe(before);
    expect(() => runContourProgress(['--unknown', 'value'], root)).toThrow('Unknown contour option');
    expect(() => runContourProgress(['--report'], root)).toThrow('Expected');
    expect(() => runContourProgress(['--output', output, '--snapshot', path.join(root, 'missing.json')], root)).toThrow(
      'Missing explicit contour snapshot',
    );
    expect(readFileSync(json, 'utf8')).toBe(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fuzz receipts retain exact property observations and show differing input bindings', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'contour-fuzz-results-'));
  const runId = 'fuzz-proof-1';
  const contour = 'bun-cli-installer';
  const source = digest('bin/install.ts');
  const selected = digest('tests/fuzz-install-toolchain.test.ts');
  const tools = [digest('bun.lock')];
  let passed = false;
  try {
    const run = path.join(root, 'runs', runId);
    const directory = path.join(run, 'processes');
    const outcomes = path.join(root, 'operation-outcomes');
    mkdirSync(directory, { recursive: true });
    mkdirSync(outcomes);
    const fingerprints = {
      source_fingerprint: 'a'.repeat(64),
      test_fingerprint: 'b'.repeat(64),
      tool_fingerprint: 'c'.repeat(64),
    };
    const manifest = JSON.stringify({
      schema: 'VidaBunCoverageRun/v2',
      run_id: runId,
      tests: [selected.path],
      test_selection: { mode: 'focused-diagnostic', contour, sources: [source.path], tests: [selected.path] },
      sources: [source],
      test_inputs: [selected],
      tool_inputs: tools,
      module_inputs: [source, selected],
      ...fingerprints,
    });
    const manifestSha256 = sha256(manifest);
    const xml = [
      '<testsuites tests="1" assertions="1" failures="0" skipped="0">',
      '<testsuite tests="1" assertions="1" failures="0" skipped="0" name="' +
        selected.path +
        '" file="' +
        selected.path +
        '">',
      '<testcase name="[vida-test-case:' +
        runId +
        ':1] fixture fuzz case" file="' +
        selected.path +
        '" assertions="1" />',
      '</testsuite></testsuites>',
    ].join('');
    const junit = path.join(directory, 'suite.junit.xml');
    writeFileSync(junit, xml);
    const outcome = {
      schema: 'VidaBunCoverageOperationOutcome/v1',
      run_id: runId,
      status: 'BLOCKED',
      phase: 'complete',
      execution_complete: true,
      selection: { contour, fingerprint: fingerprints.test_fingerprint },
      input_fingerprints: {
        source: fingerprints.source_fingerprint,
        tests: fingerprints.test_fingerprint,
        tools: fingerprints.tool_fingerprint,
      },
      producer_outcomes: [
        {
          shard_id: 'bun-test',
          status: 0,
          signal: null,
          error: null,
          unknown: false,
          producerTerminalKnown: true,
          directProducerAccounted: true,
        },
      ],
      test_cases: {
        manifest_sha256: manifestSha256,
        junit: [
          {
            path: 'coverage/bun-unified/diagnostics/runs/' + runId + '/processes/suite.junit.xml',
            sha256: sha256(xml),
          },
        ],
        files: [{ ...selected, sites: [{ id: 1, start: 20, end: 52, line: 3, column: 1 }] }],
        cases: [{ test_file: selected.path, site: 1, name: 'fixture fuzz case', outcome: 'passed' }],
      },
    };
    const outcomeBytes = JSON.stringify(outcome);
    const property = {
      seed: 20260830,
      requested: 7,
      runs: 7,
      skips: 2,
      shrinks: 0,
      failed: false,
      interrupted: false,
      replay: false,
      counterexample_path: null,
    };
    const propertyBytes = (change: Partial<typeof property> = {}) =>
      Buffer.from(JSON.stringify({ ...property, ...change }) + '\n');
    const input = { runId, contour, manifestSha256, tests: [selected], outcome, outcomeBytes };
    const resultBytes = propertyBytes();
    const { report: fuzz } = fuzzTerminalReceipt({ ...input, resultBytes });
    expect(fuzz).toMatchObject({
      status: 'PASS',
      test_cases: 1,
      measured: { properties: 1, trials: 7, skips: 2, seeds: [20260830] },
    });
    expect(fuzzTerminalReceipt({ ...input, resultBytes: propertyBytes({ runs: 6 }) }).report.status).toBe('UNKNOWN');
    expect(fuzzTerminalReceipt({ ...input, resultBytes: propertyBytes({ replay: true }) }).report.status).toBe(
      'UNKNOWN',
    );
    expect(fuzzTerminalReceipt({ ...input, resultBytes: propertyBytes({ failed: true }) }).report.status).toBe('FAIL');
    writeFileSync(path.join(run, 'manifest.json'), manifest);
    writeFileSync(path.join(outcomes, runId + '.json'), outcomeBytes);
    const propertyLog = path.join(directory, fuzzResultFile);
    writeFileSync(propertyLog, resultBytes);
    const file = path.join(root, runId + '.fuzz.json');
    writeFileSync(file, JSON.stringify(fuzz));
    const output = path.join(root, 'published');
    runContourProgress(['--report', file, '--output', output], root);
    const snapshot = path.join(output, 'CONTOUR-STATUS.json');
    const published = readFileSync(snapshot, 'utf8');
    const imported = mergeContourProgress(JSON.parse(published) as unknown, []);
    expect(imported.attempts).toHaveLength(1);
    expect(imported.attempts[0]).toMatchObject({ lane: 'fuzz', status: 'PASS', accepted: true });
    expect(renderContourProgress(imported)).toContain('7 trials across 1 properties');
    runContourProgress(['--report', file, '--output', output], root);
    expect(readFileSync(snapshot, 'utf8')).toBe(published);
    const checkCoverage = (tool: string) => {
      const fixture = coverage();
      fixture.test_selection = { contour, tests: ['tests/install-toolchain.test.ts'] };
      fixture.sources = [source];
      fixture.module_inputs = [source];
      fixture.test_inputs = [digest('tests/install-toolchain.test.ts')];
      fixture.tool_inputs = [digest('bun.lock', tool)];
      fixture.metrics[0]!.file = source.path;
      fixture.metrics[0]!.functions[0]!.identity = source.path + '#fixture';
      const measured = { ...fixture, ...fingerprints, manifest_sha256: 'e'.repeat(64) };
      const coverageFile = path.join(root, 'coverage.json');
      writeFileSync(coverageFile, JSON.stringify(measured));
      writeFileSync(
        path.join(outcomes, measured.run_id + '.json'),
        JSON.stringify({
          schema: 'VidaBunCoverageOperationOutcome/v1',
          run_id: measured.run_id,
          status: 'BLOCKED',
          selection: outcome.selection,
          input_fingerprints: outcome.input_fingerprints,
        }),
      );
      const inspect = ['--coverage-run', coverageFile, '--file', source.path];
      const fromSnapshot = runContourProgress(['--snapshot', snapshot, ...inspect], root);
      const sameOutput = ['--output', output, '--snapshot', snapshot, ...inspect];
      expect(runContourProgress(sameOutput, root)).toBe(fromSnapshot);
      expect(JSON.parse(runContourProgress(['--output', output, ...inspect], root))).toMatchObject({
        observations: [{ contour_proofs: { fuzz: [] } }],
      });
      expect(readFileSync(snapshot, 'utf8')).toBe(published);
      writeFileSync(snapshot, '{}');
      expect(() => runContourProgress(sameOutput, root)).toThrow('Invalid contour snapshot');
      expect(readFileSync(snapshot, 'utf8')).toBe('{}');
      writeFileSync(snapshot, published);
      const report: unknown = JSON.parse(fromSnapshot);
      return report;
    };
    for (const [tool, inputsMatch] of [
      ['a', true],
      ['f', false],
    ] as const) {
      expect(checkCoverage(tool)).toMatchObject({
        observations: [
          {
            contour_proofs: {
              fuzz: [
                {
                  run_id: runId,
                  inputs_match: inputsMatch,
                  measured: { trials: 7 },
                  cases: { cases: [{ name: 'fixture fuzz case', site: 1, outcome: 'passed' }] },
                },
              ],
            },
          },
        ],
      });
    }
    const publish = () => runContourProgress(['--report', file, '--output', output], root);
    writeFileSync(propertyLog, propertyBytes({ runs: 6 }));
    expect(publish).toThrow('Fuzz receipt differs from retained results');
    writeFileSync(propertyLog, resultBytes);
    writeFileSync(junit, xml.replace('assertions="1"', 'assertions="2"'));
    expect(publish).toThrow('Fuzz JUnit differs from captured test cases');
    writeFileSync(junit, xml);
    const changedCase = {
      ...outcome,
      test_cases: {
        ...outcome.test_cases,
        cases: [{ ...outcome.test_cases.cases[0]!, name: 'misbound case' }],
      },
    };
    const changedOutcome = JSON.stringify(changedCase);
    const { report: changedProof } = fuzzTerminalReceipt({
      ...input,
      outcome: changedCase,
      outcomeBytes: changedOutcome,
      resultBytes,
    });
    writeFileSync(path.join(outcomes, runId + '.json'), changedOutcome);
    writeFileSync(file, JSON.stringify(changedProof));
    expect(publish).toThrow('Fuzz JUnit case results differ from the operation');
    writeFileSync(path.join(outcomes, runId + '.json'), outcomeBytes);
    writeFileSync(file, JSON.stringify(fuzz));
    writeFileSync(path.join(run, 'manifest.json'), manifest.replace(selected.path, 'tests/other.test.ts'));
    expect(publish).toThrow('Fuzz manifest differs from the maintained selection');
    expect(readFileSync(snapshot, 'utf8')).toBe(published);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true });
  }
});
