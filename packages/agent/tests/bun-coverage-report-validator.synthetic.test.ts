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
  isRecordArray,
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
import { isRecord as isFixtureRecord } from '../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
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
    (fixture) => {
      fixture.report.schema = 'VidaBunCoverageReport/v1';
    },
    /focused diagnostic schema/u,
  ],
  [
    'rejects historical admission metadata on focused diagnostics',
    (fixture) => {
      fixture.report.published_reference = { kind: 'measurement_admitted' };
    },
    /cannot admit historical coverage/u,
  ],
  [
    'keeps exact full coverage mandatory for focused diagnostics',
    (fixture) => {
      fixture.rewriteChildAndReceiptHash((child) => {
        const files = record(child.coverage, 'synthetic coverage');
        const file = record(Object.values(files)[0], 'synthetic file');
        const functions = record(file.f, 'synthetic functions');
        const first = Object.keys(functions)[0];

        if (!first) throw new Error('Focused fixture requires a genuine function denominator.');
        functions[first] = 0;
      });
    },
    /Coverage is not exact 100%/u,
  ],
  [
    'rejects focused aggregate counters that differ from checked process counters',
    (fixture) => {
      const maps = record(fixture.report.coverage, 'synthetic focused counters');
      const firstFile = record(Object.values(maps)[0], 'synthetic focused file');
      const statements = record(firstFile.s, 'synthetic focused statements');
      const firstStatement = Object.keys(statements)[0];

      if (!firstStatement) throw new Error('Synthetic focused file has no statement counter.');
      statements[firstStatement] = 0;
    },
    /Final counters do not equal merged process counters/u,
  ],
  [
    'rejects focused reports with a faulted process receipt fingerprint',
    (fixture) => {
      const receipt = record(
        unknownArray(fixture.report.processes, 'synthetic processes')[0],
        'synthetic process receipt',
      );

      receipt.sha256 = '0'.repeat(64);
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

function firstStatement(fixture: SyntheticFixture, kind: 'Serial' | 'Versioned') {
  const childCoverage = record(fixture.child.coverage, 'synthetic child coverage');
  const hitFile = Object.keys(childCoverage)[0];

  if (!hitFile) throw new Error(kind + ' fixture has no observed Source map.');

  const statementCounts = record(
    record(childCoverage[hitFile], 'synthetic child Source').s,
    'synthetic statement counts',
  );

  const hitStatement = Object.keys(statementCounts)[0];

  return { childCoverage, hitFile, statementCounts, hitStatement };
}

test('accepts an UNTRUSTED v3 run with two exact v2 shard receipts and one sparse checked merge', async () => {
  await withVersionedFixture(async (fixture) => {
    const { hitFile, statementCounts, hitStatement } = firstStatement(fixture, 'Versioned');

    if (!hitStatement || statementCounts[hitStatement] !== 0)
      throw new Error('Versioned fixture has no zero-seeded statement.');

    const bytes = fixture.rewriteChildAndReceiptHash(() => {
      statementCounts[hitStatement] = 2;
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
    const counters = record(fixture.child.coverage, 'focused shard counters');
    const hitFile = Object.keys(counters)[0]!;
    const hit = record(counters[hitFile], 'focused Source');
    const statements = record(hit.s, 'statement counters');
    const statement = Object.keys(statements)[0]!;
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
    assert.throws(() => check({ runtime_executable_sha256: '0'.repeat(64) }), /runtime binding/u);
    expect(() => check({ source_fingerprint: '0'.repeat(64) })).toThrow(/Coverage input changed/u);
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
    const processReceipt = record(unknownArray(fixture.report.processes, 'synthetic processes')[0], 'process receipt');
    processReceipt.sha256 = '0'.repeat(64);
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
  const { hitFile, childCoverage, hitStatement, statementCounts } = firstStatement(fixture, kind);
  const logicalSource = path.relative(fixture.root, hitFile).replaceAll(path.sep, '/');
  const loaded = copyUnknownArray(fixture.child.loaded_inputs);

  if (!hitStatement || statementCounts[hitStatement] !== 0 || !loaded)
    throw new Error(kind + ' fixture has no zero-seeded Source counter or loaded-input receipt.');
  const sourceIndex = loaded.findIndex((entry) => record(entry, 'loaded input').path === logicalSource);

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
  [
    'rejects unknown report v2 wire fields',
    (fixture) => {
      fixture.report.legacy_coverage = {};
    },
    /unknown or missing fields/u,
  ],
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

test('rejects report v2 historical metadata and historical selection', async () => {
  await withVersionedFixture(async (fixture) => {
    fixture.report.published_reference = { schema: 'PublishedBaselineReference/v1', kind: 'measurement_admitted' };
    await rejects(fixture, fixture.reportBytes(), /Historical reference admission is forbidden in coverage report v2/u);
  });
  await withVersionedFixture(async (fixture) => {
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
    const selected = copyUnknownArray(fixture.report.tests);

    if (!selected || selected.length !== 2 || !isStringValue(selected[0]) || !isStringValue(selected[1]))
      throw new Error('Versioned synthetic fixture needs exactly two selected tests.');

    const bytes = fixture.rewriteChildAndReceiptHash((child) => {
      const assigned = copyUnknownArray(child.assigned_tests)?.[0];
      const sibling = selected.find((test) => test !== assigned);
      const inputs = copyUnknownArray(fixture.manifest.test_inputs);

      if (mode === 'claim' && (!isStringValue(assigned) || !sibling || !inputs))
        throw new Error('Versioned synthetic sibling-claim fixture is malformed.');
      const loaded = copyUnknownArray(child.loaded_inputs);
      const digest = inputs?.find((entry) => record(entry, 'global selected test digest').path === sibling);

      if (!loaded || !digest || !isStringValue(assigned) || !sibling)
        throw new Error(
          mode === 'claim'
            ? 'Versioned synthetic sibling test digest is missing.'
            : 'Versioned synthetic sibling-load fixture is malformed.',
        );
      const row = { path: sibling, sha256: record(digest, 'sibling digest').sha256 };

      if (mode === 'claim') {
        child.assigned_tests = [sibling];
        const index = loaded.findIndex((entry) => record(entry, 'loaded test input').path === assigned);

        if (index < 0) throw new Error('Versioned synthetic sibling test digest is missing.');
        loaded[index] = row;
      } else loaded.push(row);
      child.loaded_inputs = loaded;
    });

    await rejects(fixture, bytes, diagnostic);
  });
});

function copyUnknownArray(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: readonly unknown[] = value;

  return [...entries];
}

function rebindManifest(fixture: SyntheticFixture) {
  const bytes = Buffer.from(JSON.stringify(fixture.manifest));
  writeFileSync(path.join(fixture.root, String(fixture.report.manifest_path)), bytes);
  fixture.report.manifest_sha256 = sha256(bytes);
}

function manifestBytes(fixture: SyntheticFixture) {
  rebindManifest(fixture);

  return fixture.reportBytes();
}

// Producer: fixture.manifest.instrumented_sources, built by the synthetic fixture helper as string-valued
// rows (source path, digests, artifact path) that round-trip through JSON.parse in the validator.
function instrumentedRows(fixture: SyntheticFixture): Array<Record<string, CanonicalJsonValue>> {
  const rows = fixture.manifest.instrumented_sources;

  if (!Array.isArray(rows)) throw new Error('Synthetic instrumented source rows are missing.');

  if (rows.length === 0) throw new Error('Synthetic instrumented source rows are empty.');

  if (!isRecordArray(rows)) throw new Error('Missing fixture record: instrumented source row');

  return rows;
}

// Producer: the instrumentedRows gate above; members are structural canonical values.
function artifactPath(fixture: SyntheticFixture, row: Record<string, CanonicalJsonValue>): string {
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
        rows[0]!.source_sha256 = '0'.repeat(64);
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
  for (const change of changes) {
    await withFixture(async (fixture) => {
      change(instrumentedRows(fixture));
      await rejects(fixture, manifestBytes(fixture), /instrumented-source|instrumented artifact/u);
    });
  }
});

test('rejects missing, truncated, tampered, and symlinked v2 instrumented artifacts', async () => {
  for (const mode of ['missing', 'truncated', 'tampered', 'symlink'] as const) {
    await withFixture(async (fixture) => {
      const target = artifactPath(fixture, instrumentedRows(fixture)[0]!);

      if (mode === 'missing') {
        rmSync(target);
      } else if (mode === 'symlink') {
        const outsideDirectory = path.join(fixture.root, 'outside-instrumented');
        const outside = path.join(outsideDirectory, 'outside-instrumented.ts');
        mkdirSync(outsideDirectory, { recursive: true });
        writeFileSync(outside, 'export const outside = true;\n');
        rmSync(target);
        linkOutside(outside, target);
      } else {
        const bytes = readFileSync(target);
        writeFileSync(
          target,
          mode === 'truncated'
            ? bytes.subarray(0, Math.max(0, bytes.length - 1))
            : Buffer.concat([bytes, Buffer.from('\n/* tampered */')]),
        );
      }

      await rejects(fixture, fixture.reportBytes(), /instrumented artifact/u);
    });
  }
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
      const sources = fixture.report.sources;

      if (!Array.isArray(sources)) throw new Error('Synthetic report sources are missing.');
      fixture.report.sources = sources.slice(1);
    },
    /Coverage input changed since collection: sources/u,
  ],
  [
    'rejects live Source changes after the UNTRUSTED synthetic capture',
    (fixture) => {
      const sources = fixture.report.sources;

      if (!Array.isArray(sources) || sources.length === 0) throw new Error('Synthetic report sources are missing.');
      const firstSource = record(sources[0], 'first source');

      if (!isStringValue(firstSource.path)) throw new Error('Synthetic source path is missing.');
      writeFileSync(path.join(fixture.root, firstSource.path), 'export const changedAfterCapture = true;\n');
    },
    /Coverage input changed since collection: sources/u,
  ],
  [
    'rejects snapshot drift for an otherwise unchanged UNTRUSTED synthetic run',
    (fixture) => {
      const tests = fixture.report.tests;

      if (!Array.isArray(tests) || !isStringValue(tests[0])) throw new Error('Synthetic selected test is missing.');
      const selectedTest = tests[0];
      const driftedPath = path.join(fixture.snapshotDirectory, selectedTest);
      mkdirSync(path.dirname(driftedPath), { recursive: true });
      writeFileSync(driftedPath, 'snapshot drift after synthetic capture\n');
    },
    /Coverage input differs from its snapshot:/u,
  ],
  [
    'routes malformed hash-rebound synthetic counters through shared Istanbul validation',
    (fixture) => {
      const childCoverage = record(fixture.child.coverage, 'child coverage');
      const absoluteSource = Object.keys(childCoverage)[0];

      if (!absoluteSource) throw new Error('Synthetic child coverage is empty.');
      const sourceCoverage = record(childCoverage[absoluteSource], 'first source coverage');
      const counters = record(sourceCoverage.s, 'statement counters');
      const firstCounter = Object.keys(counters)[0];

      if (!firstCounter) throw new Error('Minimal instrumented Source did not produce a statement counter.');

      return fixture.rewriteChildAndReceiptHash(() => {
        counters[firstCounter] = -1;
      });
    },
    /Invalid counter:/u,
  ],
  [
    'current synthetic coverage rejects historical reference metadata even with otherwise coherent custody',
    (fixture) => {
      fixture.report.published_reference = { schema: 'PublishedBaselineReference/v1', kind: 'measurement_admitted' };
    },
    /Current coverage cannot adopt historical reference admission/u,
  ],
  [
    'current synthetic coverage rejects a known failed suite without historical metadata',
    (fixture) => {
      fixture.report.shards = [{ shard_id: 'bun-test', status: 1, signal: null, error: null, unknown: false }];
    },
    /did not finish with a clean terminal result/u,
  ],
  [
    'shared public entrypoint denies altered process receipt custody',
    (fixture) => {
      const receipts = fixture.report.processes;

      if (!Array.isArray(receipts) || !isFixtureRecord(receipts[0]))
        throw new Error('Synthetic process receipt is missing.');
      Reflect.set(receipts[0], 'file', 'foreign-process.json');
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
