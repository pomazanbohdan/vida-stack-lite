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
import { functionInventory } from '../tooling/function-inventory.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import {
  bindSyntheticFocusedReport,
  record,
  recordArray,
  rejects,
  rejectsFocused,
  unknownArray,
  withFocusedFixture,
  withFixture,
  withVersionedFixture,
} from './helpers/coverage-synthetic-validator.ts';
import {
  sha256,
  capturedModuleAbsolutePath,
  canonicalCapturedModulePath,
  repositoryRootForPackage,
  repositoryToolingInputPrefix,
} from '../tooling/bun-coverage-evidence.ts';
import {
  createSyntheticCoverageFixture,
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

test('rejects focused reports from the default global validator', async () => {
  await withFocusedFixture(async (fixture) => {
    await bindSyntheticFocusedReport(fixture);
    await rejects(fixture, fixture.reportBytes(), /schema or run identity is invalid/u);
  });
});

const badHash = '0'.repeat(64);

function receipt({ report }: SyntheticFixture) {
  return recordArray(report.processes, 'processes')[0]!;
}

function counter(owner: SyntheticFixture['report'], key: 's' | 'f' = 's') {
  const childCoverage = record(owner.coverage, 'coverage');
  const hitFile = Object.keys(childCoverage)[0];

  if (!hitFile) throw new Error('Expected a Source map.');
  const hit = record(childCoverage[hitFile], 'Source');
  const counts = record(hit[key], 'counter map');
  const index = Object.keys(counts)[0];

  if (!index) throw new Error('Expected a counter.');

  return { childCoverage, hitFile, hit, counts, index };
}

function patchReport(fields: SyntheticFixture['report']) {
  return ({ report }: SyntheticFixture) => {
    Object.assign(report, fields);
  };
}

type Selection = Awaited<ReturnType<typeof bindSyntheticFocusedReport>>;

type FocusedFault = [string, (fixture: SyntheticFixture, selection: Selection) => Selection | void, RegExp];

test.each<FocusedFault>([
  [
    'rejects a focused report bound to another requested contour',
    (_fixture, selection) => ({ ...selection, contour: 'different-contour' }),
    /Coverage input changed/u,
  ],
  [
    'rejects focused reports with the ordinary report schema',
    patchReport({ schema: 'VidaBunCoverageReport/v1' }),
    /focused diagnostic schema/u,
  ],
  [
    'rejects historical admission metadata on focused diagnostics',
    patchReport({ published_reference: { kind: 'measurement_admitted' } }),
    /cannot admit historical coverage/u,
  ],
  [
    'keeps exact full coverage mandatory for focused diagnostics',
    (fixture) => {
      fixture.rewriteChildAndReceiptHash((child) => {
        const { counts, index } = counter(child, 'f');
        counts[index] = 0;
      });
    },
    /Coverage is not exact 100%/u,
  ],
  [
    'rejects focused aggregate counters that differ from checked process counters',
    (fixture) => {
      const { counts, index } = counter(fixture.report);
      counts[index] = 0;
    },
    /Final counters do not equal merged process counters/u,
  ],
  [
    'rejects focused reports with a faulted process receipt fingerprint',
    (fixture) => {
      receipt(fixture).sha256 = badHash;
    },
    /process receipt fingerprint mismatch/u,
  ],
])('%s', async (_title, change, diagnostic) => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);
    await rejectsFocused(fixture, change(fixture, selection) ?? selection, diagnostic);
  });
});

test('validates exact UNTRUSTED focused fixture custody in its diagnostic namespace only', async () => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);
    const result = await validateFocusedCoverageReport(fixture.reportPath, fixture.root, selection);
    expect(result.report.schema).toBe('VidaBunFocusedCoverageDiagnostic/v1');
    expect(result.totals.functions).toMatchObject({ covered: 6, total: 6, pct: 100 });
    expect(result.report_sha256).toBe(sha256(readFileSync(fixture.reportPath)));
    await rejects(fixture, fixture.reportBytes(), /schema or run identity is invalid/u);
  });
});

type ReportFault = [string, (fixture: SyntheticFixture) => Uint8Array | void, RegExp];

function validate(fixture: SyntheticFixture, reportBytes = fixture.reportBytes()) {
  return validateCoverageReport(fixture.reportPath, fixture.root, { reportBytes, requireFullCoverage: false });
}

test('accepts an UNTRUSTED v3 run with two exact v2 shard receipts and one sparse checked merge', async () => {
  await withVersionedFixture(async (fixture) => {
    const { hitFile, counts, index: hitStatement } = counter(fixture.child);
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
      record(record(record(fixture.report.source_maps, 'sealed maps')[hitFile], 'sealed Source').s, 'sealed counts')[
        hitStatement
      ],
    ).toBe(0);
    expect(result.coverage).not.toBe(fixture.report.source_maps);
    expect(JSON.stringify(result.canonical_source_maps)).toBe(JSON.stringify(fixture.report.source_maps));
  });
});

test('projects focused v3 shard receipts through the serial diagnostic contract without trusting zero templates', async () => {
  const fixture = await createSyntheticCoverageFixture({ focused: true, versionedShards: true });
  let passed = false;

  try {
    fixture.report.schema = 'VidaBunCoverageReport/v2';

    for (const key of [
      'qualification_scope',
      'full_qualification',
      'frozen_budget_qualification',
      'function_coverage_kind',
      'metrics',
    ])
      delete fixture.report[key];
    const sourceMaps = fixture.manifest.source_maps;
    const { hitFile, hit, counts: statements, index: statement } = counter(fixture.child);
    fixture.rewriteChildAndReceiptHash(() => {
      statements[statement] = 2;
      const counts = record(hit.f, 'function counters');

      for (const key of Object.keys(counts)) counts[key] = 1;
    });

    const check = (changes: SyntheticFixture['report']) =>
      validateCapturedFocusedShardCounters(fixture.root, { ...fixture.report, ...changes }, fixture.inputs, sourceMaps);

    const coverage = validateCapturedFocusedShardCounters(fixture.root, fixture.report, fixture.inputs, sourceMaps);
    expect(coverage[hitFile]?.s[statement]).toBe(2);
    expect(sourceMaps[hitFile]?.s[statement]).toBe(0);
    assert.throws(() => check({ runtime_executable_sha256: badHash }), /runtime binding/u);
    expect(() => check({ source_fingerprint: badHash })).toThrow(/Coverage input changed/u);
    const terminals = recordArray(fixture.report.shards, 'synthetic report shards');

    expect(() => check({ shards: [] })).toThrow();

    for (const change of [{ status: 1 }, { run_id: '0'.repeat(36) }, { pid: 999999 }]) {
      const shards = terminals.map((terminal, index) => (index === 0 ? { ...terminal, ...change } : terminal));
      expect(() => check({ shards })).toThrow();
    }

    const functions = new Map(
      fixture.inputs.sources.map(({ path: file }) => [
        file,
        functionInventory(fixture.inputs.input_bytes[file]!.toString('utf8'), file),
      ]),
    );

    const diagnostic = focusedCoverageDiagnosticReport({
      root: fixture.root,
      report: fixture.report,
      coverage,
      inputs: fixture.inputs,
      sourceMaps,
      functions,
    });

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
    receipt(fixture).sha256 = badHash;
    expect(() =>
      validateCapturedFocusedShardCounters(fixture.root, fixture.report, fixture.inputs, sourceMaps),
    ).toThrow(/process receipt fingerprint mismatch/u);
    passed = true;
  } finally {
    if (passed) fixture.remove();
    else console.error(`Preserved failed focused shard fixture at ${fixture.root}`);
  }
});

test.each(['VidaBunCoverageReport/v2', 'VidaBunCoverageReport/v1'] as const)(
  'rejects %s counters for a Source absent from that shard loaded-input receipt',
  async (schema) => {
    await withVersionedFixture(async (fixture) => {
      const { childCoverage, hitFile, bytes } = removeLoadedSource(fixture, 'Versioned');

      if (schema === 'VidaBunCoverageReport/v1') {
        fixture.report.schema = schema;
        const aggregate = structuredClone(record(fixture.report.source_maps, 'sealed source maps'));
        aggregate[hitFile] = structuredClone(childCoverage[hitFile]!);
        fixture.report.coverage = aggregate;
      }

      await rejects(
        fixture,
        schema === 'VidaBunCoverageReport/v1' ? fixture.reportBytes() : bytes,
        /Coverage process counters include an unloaded Source/u,
      );
    });
  },
);

function removeLoadedSource(fixture: SyntheticFixture, kind: 'Serial' | 'Versioned') {
  const { hitFile, childCoverage, index: hitStatement, counts: statementCounts } = counter(fixture.child);
  const logicalSource = path.relative(fixture.root, hitFile).replaceAll(path.sep, '/');
  const loaded = recordArray(fixture.child.loaded_inputs, 'loaded inputs');
  expect(statementCounts[hitStatement]).toBe(0);
  const sourceIndex = loaded.findIndex((entry) => entry.path === logicalSource);

  if (sourceIndex < 0) throw new Error(kind + ' fixture omitted its loaded Source input.');

  const bytes = fixture.rewriteChildAndReceiptHash(() => {
    if (kind === 'Versioned') statementCounts[hitStatement] = 2;
    loaded.splice(sourceIndex, 1);
    fixture.child.loaded_inputs = loaded;
  });

  return { bytes, childCoverage, hitFile };
}

test('rejects serial report/v1 zero-valued Source map absent from its loaded-input receipt', async () => {
  await withFixture(async (fixture) => {
    const { bytes } = removeLoadedSource(fixture, 'Serial');
    await rejects(fixture, bytes, /Coverage process counters include an unloaded Source/u);
  });
});

test.each([null, {}])('rejects v2 raw reports with forged aggregate field %j', async (aggregate) => {
  await withVersionedFixture(async (fixture) => {
    fixture.report.coverage = aggregate;
    await rejects(fixture, fixture.reportBytes(), /Aggregate counters are forbidden in coverage report v2/u);
  });
});

test.each<ReportFault>([
  ['rejects unknown report v2 wire fields', patchReport({ legacy_coverage: {} }), /unknown or missing fields/u],
  [
    'rejects report v2 when paired with a serial manifest',
    (fixture) => {
      fixture.manifest.schema = 'VidaBunCoverageRun/v2';

      return manifestBytes(fixture);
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
  await withVersionedFixture((fixture) => rejects(fixture, change(fixture) ?? fixture.reportBytes(), diagnostic));
});

const historicalReference = { schema: 'PublishedBaselineReference/v1', kind: 'measurement_admitted' };

test('rejects report v2 historical metadata and historical selection', async () => {
  await withVersionedFixture(async (fixture) => {
    fixture.report.published_reference = historicalReference;
    await rejects(fixture, fixture.reportBytes(), /Historical reference admission is forbidden in coverage report v2/u);
    delete fixture.report.published_reference;
    fixture.report.test_selection = { mode: 'published-baseline-bun-native', tests: [] };
    await rejects(fixture, fixture.reportBytes(), /test selection|test_selection|Coverage input changed/u);
  });
});

test('preserves aggregate-checked report v1 compatibility with a v3 manifest', async () => {
  await withVersionedFixture(async (fixture) => {
    fixture.report.schema = 'VidaBunCoverageReport/v1';
    fixture.report.coverage = structuredClone(fixture.report.source_maps);

    const result = await validate(fixture);

    expect(JSON.stringify(result.coverage)).toBe(JSON.stringify(fixture.report.coverage));
  });
});

test.each(['relative', 'inside-package'])('rejects a versioned manifest with %s temporary root', async (kind) => {
  await withVersionedFixture(async (fixture) => {
    fixture.manifest.shard_temporary_root = kind === 'relative' ? 'tmp' : path.join(fixture.root, 'tmp');

    if (!isStringValue(fixture.report.manifest_path)) throw new Error('Synthetic manifest path is malformed.');
    await rejects(fixture, manifestBytes(fixture), /temporary root must be canonical|outside/u);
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
  await withVersionedFixture(async (fixture) => {
    const selected = unknownArray(fixture.report.tests, 'selected tests');
    expect(selected).toHaveLength(2);

    const bytes = fixture.rewriteChildAndReceiptHash((child) => {
      const assigned = unknownArray(child.assigned_tests, 'assigned tests')[0];
      const sibling = selected.find((test) => test !== assigned);

      if (!isStringValue(assigned) || !isStringValue(sibling) || !selected.includes(assigned))
        throw new Error('Expected assigned and sibling test paths.');
      const digest = recordArray(fixture.manifest.test_inputs, 'test digests').find((entry) => entry.path === sibling);

      if (!digest || !isStringValue(digest.sha256)) throw new Error('Missing sibling digest.');
      const row = { path: sibling, sha256: digest.sha256 };
      const loaded = recordArray(child.loaded_inputs, 'loaded inputs');

      if (mode === 'claim') {
        child.assigned_tests = [sibling];
        const index = loaded.findIndex((entry) => entry.path === assigned);

        if (index < 0) throw new Error('Missing assigned test input.');
        loaded[index] = row;
      } else loaded.push(row);
      child.loaded_inputs = loaded;
    });

    await rejects(fixture, bytes, diagnostic);
  });
});

function rebindManifest(fixture: SyntheticFixture) {
  const bytes = Buffer.from(JSON.stringify(fixture.manifest));
  writeFileSync(path.join(fixture.root, String(fixture.report.manifest_path)), bytes);
  fixture.report.manifest_sha256 = sha256(bytes);
}

function manifestBytes(fixture: SyntheticFixture) {
  rebindManifest(fixture);

  return fixture.reportBytes();
}

function instrumentedRows(fixture: SyntheticFixture) {
  const rows = recordArray(fixture.manifest.instrumented_sources, 'instrumented sources');

  if (!rows.length) throw new Error('Empty instrumented sources.');

  return rows;
}

function artifactPath(fixture: SyntheticFixture, row: Rows[number]): string {
  if (!isStringValue(row.artifact_path)) throw new Error('Synthetic artifact path is missing.');

  return path.join(fixture.root, String(fixture.manifest.snapshot_directory), row.artifact_path);
}

test('accepts a coherent UNTRUSTED synthetic report with full coverage disabled', async () => {
  await withFixture(async (fixture) => {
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
    const canonicalMaps = record(result.canonical_source_maps, 'canonical Source maps');
    expect(canonicalMaps).toEqual(record(fixture.report.source_maps, 'serialized Source maps'));
    expect(canonicalMaps).not.toBe(result.report.source_maps);
    expect(canonicalMaps).not.toBe(result.manifest.source_maps);
    expect(Object.keys(canonicalMaps).sort()).toEqual(
      expectedFixtureSources.map((source) => path.resolve(fixture.root, source)).sort(),
    );
    // Deliberately make no percentage or coverage qualification assertion.
  });
});

test('serial environment binding rejects a changed child receipt', async () => {
  await withFixture(async (fixture) => {
    const scope = {
      ...record(fixture.manifest.execution_scope, 'execution scope'),
      serial_environment_sha256: 'a'.repeat(64),
    };

    fixture.manifest.execution_scope = scope;
    fixture.report.execution_scope = scope;
    rebindManifest(fixture);

    let bytes = fixture.rewriteChildAndReceiptHash((child) => {
      child.execution_scope = scope;
      child.environment_sha256 = 'a'.repeat(64);
    });

    await validate(fixture, bytes);

    for (const changed of [undefined, 'b'.repeat(64)]) {
      bytes = fixture.rewriteChildAndReceiptHash((child) => {
        if (changed === undefined) delete child.environment_sha256;
        else child.environment_sha256 = changed;
      });
      await rejects(fixture, bytes, /Coverage process snapshot metadata differs from the captured run/u);
    }
  });
});

type Rows = ReturnType<typeof instrumentedRows>;

test.each<[string, ((rows: Rows) => void)[]]>([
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
      ].map((file) => (rows: Rows) => {
        rows[0]!.artifact_path = file;
      }),
    ],
  ],
])('%s', async (_title, changes) => {
  await withFixture(async (fixture) => {
    const originals = instrumentedRows(fixture);

    for (const change of changes) {
      const rows = structuredClone(originals);
      change(rows);
      fixture.manifest.instrumented_sources = rows;
      await rejects(fixture, manifestBytes(fixture), /instrumented-source|instrumented artifact/u);
    }
  });
});

test('rejects missing, truncated, tampered, and symlinked v2 instrumented artifacts', async () => {
  await withFixture(async (fixture) => {
    const target = artifactPath(fixture, instrumentedRows(fixture)[0]!);
    const bytes = readFileSync(target);
    const denied = /instrumented artifact rejected/u;
    const changed = /instrumented artifact digest differs/u;
    const rejectArtifact = (reason: RegExp) => rejects(fixture, fixture.reportBytes(), reason);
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
    (fixture) => {
      const rows = instrumentedRows(fixture);
      const first = artifactPath(fixture, rows[0]!);
      const second = artifactPath(fixture, rows[1]!);
      const firstBytes = readFileSync(first);
      const secondBytes = readFileSync(second);
      writeFileSync(first, secondBytes);
      writeFileSync(second, firstBytes);
      rows[0]!.artifact_sha256 = sha256(secondBytes);
      rows[1]!.artifact_sha256 = sha256(firstBytes);

      return manifestBytes(fixture);
    },
    /instrumented artifact differs from canonical instrumentation/u,
  ],
  [
    'rejects coherently rewritten v2 artifact bytes against canonical Source transformation',
    (fixture) => {
      const row = instrumentedRows(fixture)[0]!;
      const target = artifactPath(fixture, row);
      const rewritten = Buffer.from('export const attackerControlled = true;\n');
      writeFileSync(target, rewritten);
      row.artifact_sha256 = sha256(rewritten);

      return manifestBytes(fixture);
    },
    /instrumented artifact differs from canonical instrumentation/u,
  ],
  [
    'rejects instrumented artifact metadata declared under a v1 manifest',
    (fixture) => {
      fixture.manifest.schema = 'VidaBunCoverageRun/v1';

      return manifestBytes(fixture);
    },
    /instrumented-source metadata requires a v2 manifest/u,
  ],
  [
    'rejects an UNTRUSTED synthetic report that omits a selected source binding',
    (fixture) => {
      fixture.report.sources = recordArray(fixture.report.sources, 'sources').slice(1);
    },
    /Coverage input changed since collection: sources/u,
  ],
  [
    'rejects live Source changes after the UNTRUSTED synthetic capture',
    (fixture) => {
      const firstSource = recordArray(fixture.report.sources, 'sources')[0]!;

      if (!isStringValue(firstSource.path)) throw new Error('Synthetic source path is missing.');
      writeFileSync(path.join(fixture.root, firstSource.path), 'export const changedAfterCapture = true;\n');
    },
    /Coverage input changed since collection: sources/u,
  ],
  [
    'rejects snapshot drift for an otherwise unchanged UNTRUSTED synthetic run',
    (fixture) => {
      const selectedTest = unknownArray(fixture.report.tests, 'selected tests')[0];

      if (!isStringValue(selectedTest)) throw new Error('Missing selected test.');
      const driftedPath = path.join(fixture.snapshotDirectory, selectedTest);
      mkdirSync(path.dirname(driftedPath), { recursive: true });
      writeFileSync(driftedPath, 'snapshot drift after synthetic capture\n');
    },
    /Coverage input differs from its snapshot:/u,
  ],
  [
    'routes malformed hash-rebound synthetic counters through shared Istanbul validation',
    (fixture) =>
      fixture.rewriteChildAndReceiptHash((child) => {
        const { counts, index } = counter(child);
        counts[index] = -1;
      }),
    /Invalid counter:/u,
  ],
  [
    'current synthetic coverage rejects historical reference metadata even with otherwise coherent custody',
    patchReport({ published_reference: historicalReference }),
    /Current coverage cannot adopt historical reference admission/u,
  ],
  [
    'current synthetic coverage rejects a known failed suite without historical metadata',
    patchReport({ shards: [{ shard_id: 'bun-test', status: 1, signal: null, error: null, unknown: false }] }),
    /did not finish with a clean terminal result/u,
  ],
  [
    'shared public entrypoint denies altered process receipt custody',
    (fixture) => {
      receipt(fixture).file = 'foreign-process.json';
    },
    /Coverage process receipt filename is invalid or duplicated/u,
  ],
];

test.each(artifactFaults)('%s', async (_title, change, diagnostic) => {
  await withFixture((fixture) => rejects(fixture, change(fixture) ?? fixture.reportBytes(), diagnostic));
});

test('accepts explicit v1 synthetic map-only reader compatibility as untrusted data', async () => {
  const fixture = await createSyntheticCoverageFixture({ legacyManifest: true });
  let passed = false;

  try {
    const result = await validate(fixture);

    expect(result.manifest.schema).toBe('VidaBunCoverageRun/v1');
    expect(result).toHaveProperty('canonical_source_maps', expect.any(Object));
    passed = true;
  } finally {
    if (passed) fixture.remove();
    else console.error(`Preserved failed synthetic legacy coverage fixture at ${fixture.root}`);
  }
});
