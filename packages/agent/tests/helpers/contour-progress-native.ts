import path from 'node:path';
import { expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  contourAttempts as observe,
  contourAttemptMaximum,
  contourCoverageSatisfied,
  matchingContourProofs,
  mergeContourProgress as merge,
  nativeMutationAttempt,
  renderContourProgress as render,
  selectContourCampaign as select,
  reviewedDataOnlyClosure,
  type NativeMutationProjection,
} from '../../tooling/contour-progress.ts';
import { runContourProgress as run, runContourProgressWithNative } from '../../tooling/contour-progress-cli.ts';
import { mutationPartitions } from '../../tooling/mutation-partitions.ts';
import { expectAsyncReturned, expectRejection } from './expect-rejection.ts';
import { crapApplicabilityReceiptFixture } from './crap-applicability-fixture.ts';
import * as data from './contour-progress-fixture.ts';

const { receipt, digest, empty, coverage, boundCoverage, frozenCrap } = data;

const runtimeTiming = mutationPartitions().find((row) => row.name === 'main-runtime-timing')!;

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

  return merge(empty, [
    ...observe(report, receipt, applicability.coverage_report_sha256),
    ...observe(applicability, receipt),
    native,
  ]);
}

export function incompatible(scenario: string) {
  const snapshot = dataOnlyProjectionFixture();
  const current = snapshot.attempts.find((row) => row.lane === 'coverage')!;
  const native = snapshot.attempts.find((row) => row.lane === 'native-mutation')!;
  const applicability = snapshot.attempts.find((row) => row.lane === 'crap-applicability')!;

  if (scenario === 'partial native') native.killed = 1;
  else if (scenario === 'unknown native') native.status = 'UNKNOWN';
  else if (scenario === 'legacy native') native.lane = 'mutation';
  else if (scenario === 'coverage hash') applicability.coverage_binding!.report_sha256 = 'f'.repeat(64);
  else if (scenario === 'manifest hash') applicability.coverage_binding!.manifest_sha256 = 'f'.repeat(64);
  else if (scenario === 'tools') applicability.tools = [digest('foreign-tool')];
  else if (scenario === 'tests') applicability.tests = [digest('foreign-test')];
  else if (scenario === 'module') applicability.closure = [digest('foreign-module')];
  else if (scenario === 'selection') applicability.selected_tests = [digest('foreign-test')];
  else if (scenario === 'function') current.coverage!.functions = { total: 1, covered: 1 };
  else if (scenario === 'branch') current.coverage!.branches = { total: 1, covered: 1 };
  else if (scenario === 'uncovered') current.coverage!.lines.covered--;
  else if (scenario === 'empty data') current.coverage!.lines = { total: 0, covered: 0 };
  else if (scenario === 'numeric NA') applicability.max_cc = applicability.max_entry_crap = 0;
  expect(
    reviewedDataOnlyClosure([current], scenario === 'missing native' ? [] : [native], [applicability]),
  ).toBeUndefined();
}

const nativeArtifact = (file: string, hash = 'e') => ({ file, bytes: 1, sha256: hash.repeat(64) });

function nativeProjectionFixture() {
  const c = coverage();
  const partition = { ...runtimeTiming, tests: [...runtimeTiming.tests!] };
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

function validatePartition(read: NativeMutationProjection) {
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
}

function compareCommits(snapshot: ReturnType<typeof merge>) {
  const foreignReceipt = { ...receipt, commit: 'other-commit' };
  const hostCoverage = coverage();

  const mixed = merge(snapshot, [
    ...boundCoverage(hostCoverage, foreignReceipt),
    ...observe(data.retiredCoverage(), receipt),
    ...observe(data.mutation(), foreignReceipt),
    ...observe(frozenCrap(hostCoverage), foreignReceipt),
  ]);

  const currentUnclosed = select(mixed, 'unclosed', receipt.commit).map((row) => row.name);
  expect(currentUnclosed).not.toContain('main-runtime-timing');
  expect(currentUnclosed).toContain('main-host');
  const foreignUnclosed = select(mixed, 'unclosed', foreignReceipt.commit).map((row) => row.name);
  expect(foreignUnclosed).toContain('main-runtime-timing');
  expect(foreignUnclosed).not.toContain('main-host');
  expect(select(mixed, 'all', receipt.commit)).toHaveLength(data.activeCount);
  const mixedReport = render(mixed);
  expect(mixedReport).toContain('main-contracts (retired)');
  expect(mixedReport).toContain(data.frozenTriples(2) + '.');

  for (const foreignLane of ['coverage', 'mutation'] as const) {
    const splitCommit = merge(empty, [
      ...boundCoverage(hostCoverage, foreignLane === 'coverage' ? foreignReceipt : receipt),
      ...observe(data.mutation(), foreignLane === 'mutation' ? foreignReceipt : receipt),
      ...observe(frozenCrap(hostCoverage), receipt),
    ]);

    for (const commit of [receipt.commit, foreignReceipt.commit])
      expect(select(splitCommit, 'unclosed', commit).map((row) => row.name)).toContain('main-host');
  }
}

export const cases = {
  'reviewed data-only closure remains separate from numeric maxima and triples'() {
    const snapshot = dataOnlyProjectionFixture();

    const closure = reviewedDataOnlyClosure(
      snapshot.attempts.filter((row) => row.lane === 'coverage'),
      snapshot.attempts.filter((row) => row.lane === 'native-mutation'),
      snapshot.attempts.filter((row) => row.lane === 'crap-applicability'),
    );

    expect(closure).toHaveLength(3);
    expect(contourAttemptMaximum(closure![0])).toBe(false);
    expect(contourAttemptMaximum(closure![2])).toBe(false);
    const report = render(snapshot);
    expect(report).toContain('full native closures: **1**; excluded from numeric triples');
    expect(report).toContain(`local triples with scoped frozen CRAP: ${data.zeroOfActive}`);
    expect(select(snapshot, 'unclosed', receipt.commit).some((row) => row.name === 'bun-fs-safe-attestation')).toBe(
      false,
    );
  },
  async 'synthetic reader projection forms an exact local native pair and replays immutably'() {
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
    const snapshot = merge(empty, [coverageAttempt, attempt, ...observe(crap, receipt)]);
    expect(merge(snapshot, [attempt])).toEqual(snapshot);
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
    const report = render(snapshot);
    expect(report).toContain(
      '2/2 (pilot-pass; reader-validated native assertion-confirmed partition proof; local only)',
    );
    expect(report).toContain(data.successfulPairs(1));
    expect(report).toContain(data.frozenTriples(1) + '.');
    compareCommits(snapshot);

    const sameRunStryker = {
      ...attempt,
      lane: 'mutation' as const,
      producer_schema: 'CandidateMutationReport/v4',
    };

    delete sameRunStryker.native_provenance;
    const split = merge(snapshot, [sameRunStryker]);
    expect(
      split.attempts.filter((row) => row.contour === attempt.contour && row.run_id === attempt.run_id),
    ).toHaveLength(2);

    for (const change of ['binding', 'proof', 'context', 'universe', 'closure'] as const) {
      const changed = structuredClone(attempt);

      if (change === 'binding') changed.native_provenance!.binding_fingerprints.input_fingerprint = '0'.repeat(64);

      if (change === 'proof') changed.native_provenance!.proof_artifact.sha256 = '0'.repeat(64);

      if (change === 'context') changed.native_provenance!.context_artifact.sha256 = '0'.repeat(64);

      if (change === 'universe') changed.native_provenance!.universe_sha256 = '0'.repeat(64);

      if (change === 'closure') changed.closure[0]!.sha256 = '0'.repeat(64);
      await expectRejection(
        Promise.resolve().then(() => merge(snapshot, [changed])),
        /Conflicting contour run/,
      );
    }

    validatePartition(read);
  },
  'raw native reports remain rejected by the ordinary --report CLI route'() {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-native-raw-report-'));

    try {
      const file = path.join(root, 'native-report.json');
      data.jsonFile(file, { schema: 'CandidateNativeMutationReport/v1' });
      expect(() => run(['--report', file, '--output', path.join(root, 'out')], root)).toThrow(
        'Native mutation reports require the validated --native-report route.',
      );
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  async 'native report CLI routes the candidate through the bounded proof reader and rejects an invalid envelope'() {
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
  },
  async 'native CLI adapter uses the synchronous publisher last-value semantics for singleton metadata'() {
    const root = mkdtempSync(path.join(tmpdir(), 'contour-native-cli-options-'));

    try {
      const report = path.join(root, 'coverage.json');
      const output = path.join(root, 'out');
      data.jsonFile(report, coverage());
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

      const persisted: unknown = JSON.parse(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8'));
      const snapshot = merge(persisted, []);

      expect(snapshot.attempts[0]).toMatchObject({ commit: 'later', recorded_at: later });
    } finally {
      rmSync(root, { recursive: true });
    }
  },
  'data-only coverage retains observed counters without inventing function complexity or closure'() {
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
    const attempts = observe(c, receipt);
    const snapshot = merge(empty, attempts);
    expect(snapshot.attempts).toHaveLength(1);
    const observed = snapshot.attempts[0]!;
    expect(observed.accepted).toBe(true);
    expect(observed.coverage?.functions).toEqual({ covered: 0, total: 0 });
    expect(observed.max_cc).toBeNull();
    expect(observed.max_entry_crap).toBeNull();
    expect(contourAttemptMaximum(observed)).toBe(false);
    const document = render(snapshot);
    expect(document).toContain('0/0 · 4/4 · 4/4 · 0/0');
    expect(document).toContain('N/A: no callable functions (coverage inventory)');
    expect(document).toContain(data.zeroOfActive);
    expect(() => merge(empty, [{ ...observed, max_cc: 1, max_entry_crap: 1 }])).toThrow();
    c.metrics[0]!.coverage.functions = { covered: 1, total: 1 };
    expect(() => observe(c, receipt)).toThrow('Coverage function inventory differs.');
  },
  'coverage-only treats only the source-reviewed data-only contour as N/A without numeric closure'() {
    const sourceBound = dataOnlyProjectionFixture().attempts.find((row) => row.lane === 'coverage')!;
    const snapshot = merge(empty, [sourceBound]);
    const target = 'bun-fs-safe-attestation';

    expect(contourAttemptMaximum(sourceBound)).toBe(false);
    expect(contourCoverageSatisfied(sourceBound)).toBe(true);
    expect(select(snapshot, 'unclosed', receipt.commit, 'coverage-only').some((row) => row.name === target)).toBe(
      false,
    );
    expect(select(snapshot, 'unclosed', receipt.commit).some((row) => row.name === target)).toBe(true);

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
  },
};
