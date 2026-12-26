/**
 * Native validator contract owner; synthetic data only.
 * Every positive receipt remains UNTRUSTED SYNTHETIC VALIDATOR FIXTURE data:
 * acceptance demonstrates structural consistency only, never genuine producer
 * provenance, executed coverage, or numeric coverage qualification.
 */
import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { linkOutside } from '../tooling/admission-gate-fixture.js';
import path from 'node:path';
import {
  validateCoverageReport,
  validateFocusedCoverageReport,
  validateCapturedFocusedShardCounters,
  validateFocusedCoverageCounters,
} from '../tooling/bun-coverage-report-validator.ts';
import { focusedCoverageDiagnosticReport } from '../tooling/run-bun-coverage.ts';

import { expectRejection } from './helpers/expect-rejection.ts';
import * as synthetic from './helpers/coverage-synthetic-validator.ts';
import {
  sha256,
  capturedModuleAbsolutePath,
  canonicalCapturedModulePath,
  repositoryRootForPackage,
  repositoryToolingInputPrefix,
} from '../tooling/bun-coverage-evidence.ts';
import {
  syntheticFixtureSourcePaths as expectedFixtureSources,
  type SyntheticFixture,
} from './synthetic-coverage-fixture.ts';

import { isStringValue } from '../src/contracts/predicate-primitives.ts';

test('maps only the canonical repository tooling namespace to its checkout path', () => {
  const packageRoot = path.resolve('/synthetic/repository/packages/agent');
  const actual = path.resolve('/synthetic/repository/tooling/agent/release-assurance.ts');
  const logical = `${repositoryToolingInputPrefix}/release-assurance.ts`;
  expect(canonicalCapturedModulePath(packageRoot, actual)).toBe(logical);
  expect(capturedModuleAbsolutePath(packageRoot, logical)).toBe(actual);
  expect(
    canonicalCapturedModulePath(packageRoot, path.resolve('/synthetic/repository/tooling/sibling/escape.ts')),
  ).toBeNull();
  expect(
    canonicalCapturedModulePath(packageRoot, path.resolve(packageRoot, '_repository/tooling/agent/escape.ts')),
  ).toBeNull();
  expect(() => capturedModuleAbsolutePath(packageRoot, '_repository/tooling/sibling/escape.ts')).toThrow(
    /outside admitted roots/u,
  );
  const nonstandardPackageRoot = path.resolve('/synthetic/not-the-agent-package');
  expect(repositoryRootForPackage(nonstandardPackageRoot)).toBeNull();
  expect(() => capturedModuleAbsolutePath(nonstandardPackageRoot, logical)).toThrow(/outside admitted roots/u);
});

const badHash = '0'.repeat(64);

test('focused diagnostics reject foreign scope, historical admission, conflicting counters and stale custody', async () => {
  await synthetic.withFocusedFixture(async (fixture) => {
    const selection = await synthetic.bindSyntheticFocusedReport(fixture);
    const original = fixture.report;
    await synthetic.rejectsFocused(fixture, { ...selection, contour: 'different-contour' }, /Coverage input changed/u);
    const aggregate = structuredClone(original);
    const { counts, index } = synthetic.counter(aggregate);
    counts[index] = 0;
    const stale = structuredClone(original);
    synthetic.recordArray(stale.processes, 'processes')[0]!.sha256 = badHash;

    for (const [report, reason] of [
      [{ ...original, schema: 'VidaBunCoverageReport/v1' }, /focused diagnostic schema/u],
      [{ ...original, published_reference: { kind: 'measurement_admitted' } }, /cannot admit historical coverage/u],
      [aggregate, /Final counters do not equal merged process counters/u],
      [stale, /process receipt fingerprint mismatch/u],
    ] as const)
      await synthetic.rejectsFocused({ ...fixture, report }, selection, reason);
  });
});

test('keeps exact full coverage mandatory for focused diagnostics', async () => {
  await synthetic.withFocusedFixture(async (fixture) => {
    const selection = await synthetic.bindSyntheticFocusedReport(fixture);
    fixture.rewriteChildAndReceiptHash((child) => {
      const { counts, index } = synthetic.counter(child, 'f');
      counts[index] = 0;
    });
    await synthetic.rejectsFocused(fixture, selection, /Coverage is not exact 100%/u);
  });
});

test('validates exact UNTRUSTED focused fixture custody in its diagnostic namespace only', async () => {
  await synthetic.withFocusedFixture(async (fixture) => {
    const selection = await synthetic.bindSyntheticFocusedReport(fixture);
    const result = await validateFocusedCoverageReport(fixture.reportPath, fixture.root, selection);
    expect(result.report.schema).toBe('VidaBunFocusedCoverageDiagnostic/v1');
    expect(result.totals.functions).toMatchObject({ covered: 6, total: 6, pct: 100 });
    expect(result.report_sha256).toBe(sha256(readFileSync(fixture.reportPath)));
    await synthetic.rejects(fixture, fixture.reportBytes(), /schema or run identity is invalid/u);
  });
});

type ReportFault = [string, (fixture: SyntheticFixture) => Uint8Array | void, RegExp];

function validate(fixture: SyntheticFixture, reportBytes = fixture.reportBytes()) {
  return validateCoverageReport(fixture.reportPath, fixture.root, { reportBytes, requireFullCoverage: false });
}

test('accepts an UNTRUSTED v3 run with two exact v2 shard receipts and one sparse checked merge', async () => {
  await synthetic.withVersionedFixture(async (fixture) => {
    const { hitFile, counts, index: hitStatement } = synthetic.counter(fixture.child);
    expect(counts[hitStatement]).toBe(0);

    const bytes = fixture.rewriteChildAndReceiptHash(() => {
      counts[hitStatement] = 2;
    });

    const result = await validate(fixture, bytes);

    expect(result.manifest.schema).toBe('VidaBunCoverageRun/v3');
    expect(result.processes).toBe(2);
    expect(fixture.report.tests).toEqual(fixture.manifest.tests);
    expect(fixture.report.schema).toBe('VidaBunCoverageReport/v2');
    expect(Object.hasOwn(fixture.report, 'coverage')).toBe(false);
    expect(result.coverage[hitFile]?.s[hitStatement]).toBe(2);
    expect(
      synthetic.record(
        synthetic.record(synthetic.record(fixture.report.source_maps, 'sealed maps')[hitFile], 'sealed Source').s,
        'sealed counts',
      )[hitStatement],
    ).toBe(0);
    expect(result.coverage).not.toBe(result.canonical_source_maps);
    expect(JSON.stringify(result.canonical_source_maps)).toBe(JSON.stringify(fixture.report.source_maps));
  });
});

test('projects focused v3 shard receipts through the serial diagnostic contract without trusting zero templates', async () => {
  await synthetic.withFixture(
    async (fixture) => {
      const { sourceMaps, hitFile, statement, functions } = synthetic.prepareFocusedShards(fixture);

      const check = (changes: SyntheticFixture['report']) =>
        validateCapturedFocusedShardCounters(
          fixture.root,
          { ...fixture.report, ...changes },
          fixture.inputs,
          sourceMaps,
        );

      const coverage = validateCapturedFocusedShardCounters(fixture.root, fixture.report, fixture.inputs, sourceMaps);
      expect(coverage[hitFile]?.s[statement]).toBe(2);
      expect(sourceMaps[hitFile]?.s[statement]).toBe(0);
      assert.throws(() => check({ runtime_executable_sha256: badHash }), /runtime binding/u);
      expect(() => check({ source_fingerprint: badHash })).toThrow(/Coverage input changed/u);
      const terminals = synthetic.recordArray(fixture.report.shards, 'synthetic report shards');

      expect(() => check({ shards: [] })).toThrow();

      for (const change of [{ status: 1 }, { run_id: '0'.repeat(36) }, { pid: 999999 }]) {
        const shards = terminals.map((terminal, index) => (index === 0 ? { ...terminal, ...change } : terminal));
        expect(() => check({ shards })).toThrow();
      }

      const { root, report, inputs } = fixture;
      const diagnostic = focusedCoverageDiagnosticReport({ root, report, coverage, inputs, sourceMaps, functions });
      expect(diagnostic.schema).toBe('VidaBunFocusedCoverageDiagnostic/v1');
      expect(diagnostic.full_qualification).toBe(false);
      expect(
        diagnostic.metrics.find(({ file }) => path.resolve(fixture.root, file) === hitFile)?.coverage.functions.covered,
      ).toBe(1);
      expect(diagnostic.metrics.reduce((sum, row) => sum + row.coverage.functions.total, 0)).toBe(6);
      writeFileSync(fixture.reportPath, JSON.stringify(diagnostic));
      const selection = fixture.inputs.test_selection;

      if (selection.mode !== 'focused-diagnostic') throw new Error('Expected focused fixture.');
      const checked = await validateFocusedCoverageCounters(fixture.reportPath, fixture.root, selection);
      expect(checked.numeric_coverage_admission).toBe(false);
      expect(checked.processes).toBe(2);
      expect(checked.coverage[hitFile]?.s[statement]).toBe(2);
      await expectRejection(
        validateFocusedCoverageReport(fixture.reportPath, fixture.root, selection),
        /Coverage is not exact 100%/u,
      );
      diagnostic.coverage[hitFile]!.s[statement] = 0;
      writeFileSync(fixture.reportPath, JSON.stringify(diagnostic));
      await expectRejection(
        validateFocusedCoverageCounters(fixture.reportPath, fixture.root, selection),
        /checked global shard merge/u,
      );
      synthetic.receipt(fixture).sha256 = badHash;
      expect(() =>
        validateCapturedFocusedShardCounters(fixture.root, fixture.report, fixture.inputs, sourceMaps),
      ).toThrow(/process receipt fingerprint mismatch/u);
    },
    { focused: true, versionedShards: true },
  );
});

test('rejects v1 and v2 counters for a Source absent from that shard loaded-input receipt', async () => {
  await synthetic.withVersionedFixture(async (fixture) => {
    const { childCoverage, hitFile, bytes } = synthetic.removeLoadedSource(fixture, 'Versioned');
    const denial = /Coverage process counters include an unloaded Source/u;
    await synthetic.rejects(fixture, bytes, denial);
    fixture.report.schema = 'VidaBunCoverageReport/v1';
    const aggregate = structuredClone(synthetic.record(fixture.report.source_maps, 'sealed source maps'));
    aggregate[hitFile] = structuredClone(childCoverage[hitFile]!);
    fixture.report.coverage = aggregate;
    await synthetic.rejects(fixture, fixture.reportBytes(), denial);
  });
});

test('rejects serial report/v1 zero-valued Source map absent from its loaded-input receipt', async () => {
  await synthetic.withFixture(async (fixture) => {
    const { bytes } = synthetic.removeLoadedSource(fixture, 'Serial');
    await synthetic.rejects(fixture, bytes, /Coverage process counters include an unloaded Source/u);
  });
});

test.each<ReportFault>([
  [
    'rejects unknown report v2 wire fields',
    synthetic.patchReport({ legacy_coverage: {} }),
    /unknown or missing fields/u,
  ],
  [
    'rejects report v2 when paired with a serial manifest',
    (fixture) => {
      fixture.manifest.schema = 'VidaBunCoverageRun/v2';

      return synthetic.manifestBytes(fixture);
    },
    /Coverage report v2 requires a versioned current manifest/u,
  ],
  [
    'rejects a v3 child with a foreign source inventory while retaining its valid sibling receipt',
    (fixture) =>
      fixture.rewriteChildAndReceiptHash((child) => {
        child.sources = [];
      }),
    /source inventory differs/u,
  ],
])('%s', async (_title, change, diagnostic) => {
  await synthetic.withVersionedFixture((fixture) =>
    synthetic.rejects(fixture, change(fixture) ?? fixture.reportBytes(), diagnostic),
  );
});

const historicalReference = { schema: 'PublishedBaselineReference/v1', kind: 'measurement_admitted' };

test('rejects report v2 forged aggregate fields and historical admission', async () => {
  await synthetic.withVersionedFixture(async (fixture) => {
    const aggregate = /Aggregate counters are forbidden in coverage report v2/u;

    for (const [fields, reason] of [
      [{ coverage: null }, aggregate],
      [{ coverage: {} }, aggregate],
      [
        { published_reference: historicalReference },
        /Historical reference admission is forbidden in coverage report v2/u,
      ],
      [
        { test_selection: { mode: 'published-baseline-bun-native', tests: [] } },
        /test selection|test_selection|Coverage input changed/u,
      ],
    ] as const)
      await synthetic.rejects(fixture, Buffer.from(JSON.stringify({ ...fixture.report, ...fields })), reason);
  });
});

test('preserves aggregate-checked report v1 compatibility with a v3 manifest', async () => {
  await synthetic.withVersionedFixture(async (fixture) => {
    fixture.report.schema = 'VidaBunCoverageReport/v1';
    fixture.report.coverage = structuredClone(fixture.report.source_maps);

    const result = await validate(fixture);

    expect(JSON.stringify(result.coverage)).toBe(JSON.stringify(fixture.report.coverage));
  });
});

test('rejects versioned manifests with relative or inside-package temporary roots', async () => {
  await synthetic.withVersionedFixture(async (fixture) => {
    for (const root of ['tmp', path.join(fixture.root, 'tmp')]) {
      fixture.manifest.shard_temporary_root = root;
      await synthetic.rejects(fixture, synthetic.manifestBytes(fixture), /temporary root must be canonical|outside/u);
    }
  });
});

test.each<[string, 'claim' | 'load', RegExp]>([
  [
    'rejects a v3 child that claims its sibling test while retaining both shard receipts',
    'claim',
    /assigned test claim differs/u,
  ],
  [
    'rejects a v3 child that loads its sibling test while retaining its assigned claim and sibling receipt',
    'load',
    /Coverage shard loaded a sibling test outside its assignment/u,
  ],
])('%s', async (_title, mode, diagnostic) => {
  await synthetic.withVersionedFixture(async (fixture) => {
    const bytes = synthetic.rewriteSibling(fixture, mode);
    await synthetic.rejects(fixture, bytes, diagnostic);
  });
});

test('accepts a coherent UNTRUSTED synthetic report with full coverage disabled', async () => {
  await synthetic.withFixture(async (fixture) => {
    const result = await validate(fixture);

    const expectedRunId = fixture.report.run_id;

    if (!isStringValue(expectedRunId)) throw new Error('Synthetic run identity is missing.');
    expect(result.report.run_id).toBe(expectedRunId);
    expect(result.manifest.schema).toBe('VidaBunCoverageRun/v2');
    expect(result.processes).toBe(1);
    expect(result.maintained_sources.map(({ path: source }) => source)).toEqual(expectedFixtureSources);
    // The downstream gate receives Source-generated maps, never a decoded
    // report-owned object. This is map custody, not executed coverage evidence.
    expect(result).toHaveProperty('canonical_source_maps', expect.any(Object));
    const canonicalMaps = synthetic.record(result.canonical_source_maps, 'canonical Source maps');
    expect(canonicalMaps).toEqual(synthetic.record(fixture.report.source_maps, 'serialized Source maps'));
    expect(canonicalMaps).not.toBe(result.report.source_maps);
    expect(canonicalMaps).not.toBe(result.manifest.source_maps);
    expect(Object.keys(canonicalMaps).sort()).toEqual(
      expectedFixtureSources.map((source) => path.resolve(fixture.root, source)).sort(),
    );
    // Deliberately make no percentage or coverage qualification assertion.
  });
});

test('serial environment binding rejects a changed child receipt', async () => {
  await synthetic.withFixture(async (fixture) => {
    let bytes = synthetic.bindSerialEnvironment(fixture);
    await validate(fixture, bytes);

    for (const changed of [undefined, 'b'.repeat(64)]) {
      bytes = fixture.rewriteChildAndReceiptHash((child) => {
        if (changed === undefined) delete child.environment_sha256;
        else child.environment_sha256 = changed;
      });
      await synthetic.rejects(fixture, bytes, /Coverage process snapshot metadata differs from the captured run/u);
    }
  });
});

test.each<[string, ((rows: synthetic.Rows) => void)[]]>([
  [
    'rejects missing, extra, reordered, or duplicate v2 instrumented source rows',
    [
      (rows) => rows.splice(0, 1),
      (rows) => rows.push({ ...rows[0]! }),
      (rows) => rows.reverse(),
      (rows) => {
        rows[1] = { ...rows[0]! };
      },
    ],
  ],
  [
    'rejects v2 rows bound to a wrong Source digest or noncanonical artifact path',
    [
      (rows) => {
        rows[0]!.source_sha256 = badHash;
      },
      ...[
        '../src/host-state.ts',
        '__coverage_instrumented__/src/alias.ts',
        '__coverage_instrumented__/src/./host-state.ts',
        '__coverage_instrumented__/src/../src/host-state.ts',
      ].map((file) => (rows: synthetic.Rows) => {
        rows[0]!.artifact_path = file;
      }),
    ],
  ],
])('%s', async (_title, changes) => {
  await synthetic.withFixture(async (fixture) => {
    const originals = synthetic.instrumentedRows(fixture);

    for (const change of changes) {
      const rows = structuredClone(originals);
      change(rows);
      fixture.manifest.instrumented_sources = rows;
      await synthetic.rejects(fixture, synthetic.manifestBytes(fixture), /instrumented-source|instrumented artifact/u);
    }
  });
});

test('rejects missing, truncated, tampered, and symlinked v2 instrumented artifacts', async () => {
  await synthetic.withFixture(async (fixture) => {
    const target = synthetic.artifactPath(fixture, synthetic.instrumentedRows(fixture)[0]!);
    const bytes = readFileSync(target);
    const denied = /instrumented artifact rejected/u;
    const changed = /instrumented artifact digest differs/u;
    const rejectArtifact = (reason: RegExp) => synthetic.rejects(fixture, fixture.reportBytes(), reason);
    rmSync(target);
    await rejectArtifact(denied);
    writeFileSync(target, bytes.subarray(0, -1));
    await rejectArtifact(changed);
    const tampered = Buffer.from(bytes);
    tampered[0] = bytes[0]! ^ 1;
    writeFileSync(target, tampered);
    await rejectArtifact(changed);
    const outsideDirectory = path.join(fixture.root, 'outside-instrumented');
    const outside = path.join(outsideDirectory, 'outside-instrumented.ts');
    mkdirSync(outsideDirectory, { recursive: true });
    writeFileSync(outside, bytes);
    rmSync(target);
    linkOutside(outside, target);
    await rejectArtifact(denied);
  });
});

const artifactFaults: ReportFault[] = [
  [
    'rejects cross-swapped instrumented artifacts even when row and manifest hashes are rebound',
    synthetic.swapArtifacts,
    /instrumented artifact differs from canonical instrumentation/u,
  ],
  [
    'rejects coherently rewritten v2 artifact bytes against canonical Source transformation',
    synthetic.rewriteArtifact,
    /instrumented artifact differs from canonical instrumentation/u,
  ],
  [
    'rejects instrumented artifact metadata declared under a v1 manifest',
    (fixture) => {
      fixture.manifest.schema = 'VidaBunCoverageRun/v1';

      return synthetic.manifestBytes(fixture);
    },
    /instrumented-source metadata requires a v2 manifest/u,
  ],
  [
    'rejects live Source changes after the UNTRUSTED synthetic capture',
    synthetic.changeLiveSource,
    /Coverage input changed since collection: sources/u,
  ],
  [
    'rejects snapshot drift for an otherwise unchanged UNTRUSTED synthetic run',
    synthetic.changeSnapshotTest,
    /Coverage input differs from its snapshot:/u,
  ],
  [
    'routes malformed hash-rebound synthetic counters through shared Istanbul validation',
    (fixture) =>
      fixture.rewriteChildAndReceiptHash((child) => {
        const { counts, index } = synthetic.counter(child);
        counts[index] = -1;
      }),
    /Invalid counter:/u,
  ],
];

test('serial report rejects missing bindings, historical admission, failed suites and altered receipt paths', async () => {
  await synthetic.withFixture(async (fixture) => {
    const { report } = fixture;
    const processes = structuredClone(synthetic.recordArray(report.processes, 'processes'));
    processes[0]!.file = 'foreign-process.json';

    for (const [patch, reason] of [
      [
        { sources: synthetic.recordArray(report.sources, 'sources').slice(1) },
        /Coverage input changed since collection: sources/u,
      ],
      [{ published_reference: historicalReference }, /Current coverage cannot adopt historical reference admission/u],
      [
        { shards: [{ shard_id: 'bun-test', status: 1, signal: null, error: null, unknown: false }] },
        /did not finish with a clean terminal result/u,
      ],
      [{ processes }, /Coverage process receipt filename is invalid or duplicated/u],
    ] as const)
      await synthetic.rejects(fixture, Buffer.from(JSON.stringify({ ...report, ...patch })), reason);
  });
});

test.each(artifactFaults)('%s', async (_title, change, diagnostic) => {
  await synthetic.withFixture((fixture) =>
    synthetic.rejects(fixture, change(fixture) ?? fixture.reportBytes(), diagnostic),
  );
});

test('accepts explicit v1 synthetic map-only reader compatibility as untrusted data', async () => {
  await synthetic.withFixture(
    async (fixture) => {
      const result = await validate(fixture);

      expect(result.manifest.schema).toBe('VidaBunCoverageRun/v1');
      expect(result).toHaveProperty('canonical_source_maps', expect.any(Object));
    },
    { legacyManifest: true },
  );
});
