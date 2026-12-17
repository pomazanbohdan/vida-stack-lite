/**
 * Native validator contract owner; synthetic data only.
 * Every positive receipt remains UNTRUSTED SYNTHETIC VALIDATOR FIXTURE data:
 * acceptance demonstrates structural consistency only, never genuine producer
 * provenance, executed coverage, or numeric coverage qualification.
 */
import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';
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
  capturedModuleAbsolutePath,
  canonicalCapturedModulePath,
  repositoryRootForPackage,
  repositoryToolingInputPrefix,
  type FocusedDiagnosticSelection,
} from '../tooling/bun-coverage-evidence.ts';
import {
  createSyntheticCoverageFixture,
  syntheticFixtureSourcePaths,
  syntheticFixtureTestPath,
  type SyntheticFixture,
} from './synthetic-coverage-fixture.ts';
import { isRecord as isFixtureRecord } from '../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

const expectedFixtureSources = syntheticFixtureSourcePaths;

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

// Producer: the file-local synthetic receipt gate below; callers feed fixture.report/fixture.manifest/
// fixture.child dictionary members and nested reads of already-gated records. Every receipt member is a
// JSON.parse-representable value and the receipts round-trip through JSON.parse in the validator
// (canonical-json-core domain).
function record(value: unknown, label: string): Record<string, CanonicalJsonValue> {
  if (!isFixtureRecord(value)) throw new Error(`Missing fixture record: ${label}`);

  // SAFETY: the isFixtureRecord gate cannot narrow to canonical, so assert at this single producer gate for
  // the coverage-map, counter-map and receipt readers below.
  return value as Record<string, CanonicalJsonValue>;
}

// Producer: the record gate above over synthetic report arrays; members are structural canonical values.
function recordArray(value: unknown, label: string): Array<Record<string, CanonicalJsonValue>> {
  if (!Array.isArray(value)) throw new Error(`Missing fixture record array: ${label}`);

  return value.map((entry) => record(entry, label));
}

// Producer: the same synthetic receipt arrays as recordArray above; members are structural canonical values.
function isRecordArray(value: unknown): value is Array<Record<string, CanonicalJsonValue>> {
  return Array.isArray(value) && value.every((entry) => isFixtureRecord(entry));
}

function unknownArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Missing fixture array: ${label}`);

  return value;
}

async function rejects(fixture: SyntheticFixture, bytes: Uint8Array, expected: RegExp): Promise<void> {
  let caught: unknown;

  try {
    await validateCoverageReport(fixture.reportPath, fixture.root, {
      reportBytes: bytes,
      requireFullCoverage: false,
    });
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(Error);

  if (!(caught instanceof Error)) return;
  expect(caught.message).toMatch(expected);
}

async function withFixture(action: (fixture: SyntheticFixture) => Promise<void>, focused = false): Promise<void> {
  const fixture = await createSyntheticCoverageFixture({ focused });
  let passed = false;

  try {
    await action(fixture);
    passed = true;
  } finally {
    // Keep failed artifacts available for root's diagnosis.
    if (passed) fixture.remove();
    else console.error(`Preserved failed synthetic coverage fixture at ${fixture.root}`);
  }
}

const withFocusedFixture = (action: (fixture: SyntheticFixture) => Promise<void>) => withFixture(action, true);

async function withVersionedFixture(action: (fixture: SyntheticFixture) => Promise<void>): Promise<void> {
  const fixture = await createSyntheticCoverageFixture({ versionedShards: true });
  let passed = false;

  try {
    await action(fixture);
    passed = true;
  } finally {
    if (passed) fixture.remove();
    else console.error(`Preserved failed versioned synthetic coverage fixture at ${fixture.root}`);
  }
}

async function bindSyntheticFocusedReport(fixture: SyntheticFixture): Promise<FocusedDiagnosticSelection> {
  const selection: FocusedDiagnosticSelection = {
    mode: 'focused-diagnostic',
    contour: 'synthetic-validator-contour',
    sources: recordArray(fixture.report.sources, 'synthetic report sources').map((source) => {
      if (!isStringValue(source.path)) throw new Error('Synthetic report source path is missing.');

      return source.path;
    }),
    tests: [syntheticFixtureTestPath],
  };

  fixture.rewriteChildAndReceiptHash((childRecord) => {
    for (const key of ['s', 'f', 'b'] as const) {
      const maps = record(childRecord.coverage, 'synthetic focused coverage');

      for (const source of Object.values(maps)) {
        const sourceRecord = record(source, 'synthetic focused source');
        const counterValues = sourceRecord[key];

        if (counterValues === undefined) throw new Error('Synthetic focused counter map is missing.');

        const counters = record(counterValues, 'synthetic focused counters');

        for (const [counter, value] of Object.entries(counters)) {
          const isCounterValue =
            isNumberValue(value) || (Array.isArray(value) && value.every((entry) => isNumberValue(entry)));

          if (!isCounterValue) throw new Error('Synthetic focused counter value is invalid.');

          counters[counter] = Array.isArray(value) ? value.map(() => 1) : 1;
        }
      }
    }
  });
  await Bun.write(fixture.reportPath, JSON.stringify(fixture.report));

  return selection;
}

async function rejectsFocused(
  fixture: SyntheticFixture,
  selection: FocusedDiagnosticSelection,
  expected: RegExp,
): Promise<void> {
  let caught: unknown;

  try {
    writeFileSync(fixture.reportPath, JSON.stringify(fixture.report));
    await validateFocusedCoverageReport(fixture.reportPath, fixture.root, selection);
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(Error);

  if (caught instanceof Error) expect(caught.message).toMatch(expected);
}

test('rejects focused reports from the default global validator', async () => {
  await withFocusedFixture(async (fixture) => {
    await bindSyntheticFocusedReport(fixture);
    await rejects(fixture, fixture.reportBytes(), /schema or run identity is invalid/u);
  });
});

test('rejects a focused report bound to another requested contour', async () => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);
    await rejectsFocused(fixture, { ...selection, contour: 'different-contour' }, /Coverage input changed/u);
  });
});

test('rejects focused reports with the ordinary report schema', async () => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);
    fixture.report.schema = 'VidaBunCoverageReport/v1';
    await rejectsFocused(fixture, selection, /focused diagnostic schema/u);
  });
});

test('rejects historical admission metadata on focused diagnostics', async () => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);
    fixture.report.published_reference = { kind: 'measurement_admitted' };
    await rejectsFocused(fixture, selection, /cannot admit historical coverage/u);
  });
});

test('keeps exact full coverage mandatory for focused diagnostics', async () => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);
    fixture.rewriteChildAndReceiptHash((child) => {
      const files = record(child.coverage, 'synthetic coverage');
      const file = record(Object.values(files)[0], 'synthetic file');
      const functions = record(file.f, 'synthetic functions');
      const first = Object.keys(functions)[0];

      if (!first) throw new Error('Focused fixture requires a genuine function denominator.');
      functions[first] = 0;
    });
    await rejectsFocused(fixture, selection, /Coverage is not exact 100%/u);
  });
});

test('rejects focused aggregate counters that differ from checked process counters', async () => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);
    const maps = record(fixture.report.coverage, 'synthetic focused counters');
    const firstFile = record(Object.values(maps)[0], 'synthetic focused file');
    const statements = record(firstFile.s, 'synthetic focused statements');
    const firstStatement = Object.keys(statements)[0];

    if (!firstStatement) throw new Error('Synthetic focused file has no statement counter.');
    statements[firstStatement] = 0;
    await rejectsFocused(fixture, selection, /Final counters do not equal merged process counters/u);
  });
});

test('rejects focused reports with a faulted process receipt fingerprint', async () => {
  await withFocusedFixture(async (fixture) => {
    const selection = await bindSyntheticFocusedReport(fixture);

    const receipt = record(
      unknownArray(fixture.report.processes, 'synthetic processes')[0],
      'synthetic process receipt',
    );

    receipt.sha256 = '0'.repeat(64);
    await rejectsFocused(fixture, selection, /process receipt fingerprint mismatch/u);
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

test('accepts an UNTRUSTED v3 run with two exact v2 shard receipts and one sparse checked merge', async () => {
  await withVersionedFixture(async (fixture) => {
    const childCoverage = record(fixture.child.coverage, 'synthetic child coverage');
    const hitFile = Object.keys(childCoverage)[0];

    if (!hitFile) throw new Error('Versioned fixture has no observed Source map.');

    const statementCounts = record(
      record(childCoverage[hitFile], 'synthetic child Source').s,
      'synthetic statement counts',
    );

    const hitStatement = Object.keys(statementCounts)[0];

    if (!hitStatement || statementCounts[hitStatement] !== 0)
      throw new Error('Versioned fixture has no zero-seeded statement.');

    const bytes = fixture.rewriteChildAndReceiptHash(() => {
      statementCounts[hitStatement] = 2;
    });

    const result = await validateCoverageReport(fixture.reportPath, fixture.root, {
      reportBytes: bytes,
      requireFullCoverage: false,
    });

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
    const hitFile = Object.keys(record(fixture.child.coverage, 'focused shard counters'))[0]!;
    const hit = record(record(fixture.child.coverage, 'focused shard counters')[hitFile], 'focused Source');
    const statement = Object.keys(record(hit.s, 'statement counters'))[0]!;
    fixture.rewriteChildAndReceiptHash(() => {
      record(hit.s, 'statement counters')[statement] = 2;

      for (const key of Object.keys(record(hit.f, 'function counters'))) record(hit.f, 'function counters')[key] = 1;
    });
    const coverage = validateCapturedFocusedShardCounters(fixture.root, fixture.report, fixture.inputs, sourceMaps);
    expect(coverage[hitFile]?.s[statement]).toBe(2);
    expect(sourceMaps[hitFile]?.s[statement]).toBe(0);
    assert.throws(
      () =>
        validateCapturedFocusedShardCounters(
          fixture.root,
          { ...fixture.report, runtime_executable_sha256: '0'.repeat(64) },
          fixture.inputs,
          sourceMaps,
        ),
      /runtime binding/u,
    );
    expect(() =>
      validateCapturedFocusedShardCounters(
        fixture.root,
        { ...fixture.report, source_fingerprint: '0'.repeat(64) },
        fixture.inputs,
        sourceMaps,
      ),
    ).toThrow(/Coverage input changed/u);
    const terminals = recordArray(fixture.report.shards, 'synthetic report shards');

    for (const shards of [
      [],
      terminals.map((terminal, index) => (index === 0 ? { ...terminal, status: 1 } : terminal)),
      terminals.map((terminal, index) => (index === 0 ? { ...terminal, run_id: '0'.repeat(36) } : terminal)),
      terminals.map((terminal, index) => (index === 0 ? { ...terminal, pid: 999999 } : terminal)),
    ]) {
      expect(() =>
        validateCapturedFocusedShardCounters(fixture.root, { ...fixture.report, shards }, fixture.inputs, sourceMaps),
      ).toThrow();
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
      const childCoverage = record(fixture.child.coverage, 'synthetic child coverage');
      const hitFile = Object.keys(childCoverage)[0];

      if (!hitFile) throw new Error('Versioned fixture has no observed Source map.');
      const logicalSource = path.relative(fixture.root, hitFile).replaceAll(path.sep, '/');

      const statementCounts = record(
        record(childCoverage[hitFile], 'synthetic child Source').s,
        'synthetic statement counts',
      );

      const hitStatement = Object.keys(statementCounts)[0];
      const loaded = copyUnknownArray(fixture.child.loaded_inputs);

      if (!hitStatement || statementCounts[hitStatement] !== 0 || !loaded)
        throw new Error('Versioned fixture has no zero-seeded Source counter or loaded-input receipt.');
      const sourceIndex = loaded.findIndex((entry) => record(entry, 'loaded input').path === logicalSource);

      if (sourceIndex < 0) throw new Error('Versioned fixture omitted its loaded Source input.');

      const bytes = fixture.rewriteChildAndReceiptHash(() => {
        // Keep the map canonical and all other receipt evidence while removing
        // only the corresponding loaded-Source row.
        statementCounts[hitStatement] = 2;
        loaded.splice(sourceIndex, 1);
        fixture.child.loaded_inputs = loaded;
      });

      if (schema === 'VidaBunCoverageReport/v1') {
        fixture.report.schema = schema;
        const aggregate = structuredClone(record(fixture.report.source_maps, 'sealed source maps'));
        // hitFile is an observed childCoverage key (Object.keys above), so the indexed map row exists.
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

test('rejects serial report/v1 zero-valued Source map absent from its loaded-input receipt', async () => {
  await withFixture(async (fixture) => {
    const childCoverage = record(fixture.child.coverage, 'synthetic child coverage');
    const hitFile = Object.keys(childCoverage)[0];

    if (!hitFile) throw new Error('Serial fixture has no observed Source map.');
    const logicalSource = path.relative(fixture.root, hitFile).replaceAll(path.sep, '/');

    const statementCounts = record(
      record(childCoverage[hitFile], 'synthetic child Source').s,
      'synthetic statement counts',
    );

    const hitStatement = Object.keys(statementCounts)[0];
    const loaded = copyUnknownArray(fixture.child.loaded_inputs);

    if (!hitStatement || statementCounts[hitStatement] !== 0 || !loaded)
      throw new Error('Serial fixture has no zero-seeded Source counter or loaded-input receipt.');
    const sourceIndex = loaded.findIndex((entry) => record(entry, 'loaded input').path === logicalSource);

    if (sourceIndex < 0) throw new Error('Serial fixture omitted its loaded Source input.');

    const bytes = fixture.rewriteChildAndReceiptHash(() => {
      loaded.splice(sourceIndex, 1);
      fixture.child.loaded_inputs = loaded;
    });

    await rejects(fixture, bytes, /Coverage process counters include an unloaded Source/u);
  });
});

test.each([null, {}])('rejects v2 raw reports with forged aggregate field %j', async (aggregate) => {
  await withVersionedFixture(async (fixture) => {
    fixture.report.coverage = aggregate;
    await rejects(fixture, fixture.reportBytes(), /Aggregate counters are forbidden in coverage report v2/u);
  });
});

test('rejects unknown report v2 wire fields', async () => {
  await withVersionedFixture(async (fixture) => {
    fixture.report.legacy_coverage = {};
    await rejects(fixture, fixture.reportBytes(), /unknown or missing fields/u);
  });
});

test('rejects report v2 when paired with a serial manifest', async () => {
  await withVersionedFixture(async (fixture) => {
    fixture.manifest.schema = 'VidaBunCoverageRun/v2';
    await rejects(fixture, manifestBytes(fixture), /Coverage report v2 requires a versioned current manifest/u);
  });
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

    const result = await validateCoverageReport(fixture.reportPath, fixture.root, {
      reportBytes: fixture.reportBytes(),
      requireFullCoverage: false,
    });

    expect(JSON.stringify(result.coverage)).toBe(JSON.stringify(fixture.report.coverage));
  });
});

test.each(['relative', 'inside-package'])('rejects a versioned manifest with %s temporary root', async (kind) => {
  await withVersionedFixture(async (fixture) => {
    fixture.manifest.shard_temporary_root = kind === 'relative' ? 'tmp' : path.join(fixture.root, 'tmp');
    const manifestBytes = Buffer.from(JSON.stringify(fixture.manifest));
    const manifestPath = fixture.report.manifest_path;

    if (!isStringValue(manifestPath)) throw new Error('Synthetic manifest path is malformed.');
    writeFileSync(path.join(fixture.root, manifestPath), manifestBytes);
    fixture.report.manifest_sha256 = sha256(manifestBytes);
    await rejects(fixture, fixture.reportBytes(), /temporary root must be canonical|outside/u);
  });
});

test('rejects a v3 child that claims its sibling test while retaining both shard receipts', async () => {
  await withVersionedFixture(async (fixture) => {
    const selected = copyUnknownArray(fixture.report.tests);

    if (!selected || selected.length !== 2 || !isStringValue(selected[0]) || !isStringValue(selected[1]))
      throw new Error('Versioned synthetic fixture needs exactly two selected tests.');

    const bytes = fixture.rewriteChildAndReceiptHash((child) => {
      const claimed = copyUnknownArray(child.assigned_tests);
      const digestRows = copyUnknownArray(fixture.manifest.test_inputs);
      const childTest = claimed?.[0];
      const siblingTest = selected.find((test) => test !== childTest);

      if (!isStringValue(childTest) || !siblingTest || !digestRows)
        throw new Error('Versioned synthetic sibling-claim fixture is malformed.');
      child.assigned_tests = [siblingTest];
      const loaded = copyUnknownArray(child.loaded_inputs);
      const loadedIndex = loaded?.findIndex((entry) => record(entry, 'loaded test input').path === childTest) ?? -1;

      const siblingDigest = digestRows.find(
        (entry) => record(entry, 'global selected test digest').path === siblingTest,
      );

      if (!loaded || loadedIndex < 0 || !siblingDigest)
        throw new Error('Versioned synthetic sibling test digest is missing.');
      loaded[loadedIndex] = { path: siblingTest, sha256: record(siblingDigest, 'sibling digest').sha256 };
      child.loaded_inputs = loaded;
    });

    await rejects(fixture, bytes, /assigned test claim differs/u);
  });
});

test('rejects a v3 child that loads its sibling test while retaining its assigned claim and sibling receipt', async () => {
  await withVersionedFixture(async (fixture) => {
    const selected = copyUnknownArray(fixture.report.tests);

    if (!selected || selected.length !== 2 || !isStringValue(selected[0]) || !isStringValue(selected[1]))
      throw new Error('Versioned synthetic fixture needs exactly two selected tests.');

    const bytes = fixture.rewriteChildAndReceiptHash((child) => {
      const claimed = copyUnknownArray(child.assigned_tests);
      const loaded = copyUnknownArray(child.loaded_inputs);
      const digestRows = copyUnknownArray(fixture.manifest.test_inputs);
      const assignedTest = claimed?.[0];
      const siblingTest = selected.find((test) => test !== assignedTest);

      const siblingDigest = digestRows?.find(
        (entry) => record(entry, 'global selected test digest').path === siblingTest,
      );

      if (!isStringValue(assignedTest) || !siblingTest || !loaded || !siblingDigest)
        throw new Error('Versioned synthetic sibling-load fixture is malformed.');
      loaded.push({ path: siblingTest, sha256: record(siblingDigest, 'sibling digest').sha256 });
      child.loaded_inputs = loaded;
    });

    await rejects(fixture, bytes, /Coverage shard loaded a sibling test outside its assignment/u);
  });
});

function copyUnknownArray(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: unknown[] = [];

  for (let index = 0; index < value.length; index++) {
    const entry: unknown = value[index];
    entries.push(entry);
  }

  return entries;
}

test('rejects a v3 child with a foreign source inventory while retaining its valid sibling receipt', async () => {
  await withVersionedFixture(async (fixture) => {
    const bytes = fixture.rewriteChildAndReceiptHash((child) => {
      child.sources = [];
    });

    await rejects(fixture, bytes, /source inventory differs/u);
  });
});

function manifestBytes(fixture: SyntheticFixture): Uint8Array {
  const bytes = Buffer.from(JSON.stringify(fixture.manifest));
  writeFileSync(path.join(fixture.root, String(fixture.report.manifest_path)), bytes);
  fixture.report.manifest_sha256 = sha256(bytes);

  return fixture.reportBytes();
}

// Producer: fixture.manifest.instrumented_sources, built by the synthetic fixture helper as string-valued
// rows (source path, digests, artifact path) that round-trip through JSON.parse in the validator.
function instrumentedRows(fixture: SyntheticFixture): Array<Record<string, CanonicalJsonValue>> {
  const rows: unknown = fixture.manifest.instrumented_sources;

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
    const result = await validateCoverageReport(fixture.reportPath, fixture.root, {
      reportBytes: fixture.reportBytes(),
      requireFullCoverage: false,
    });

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
    const manifestFile = path.join(fixture.root, String(fixture.report.manifest_path));
    const manifestBytes = Buffer.from(JSON.stringify(fixture.manifest));
    writeFileSync(manifestFile, manifestBytes);
    fixture.report.manifest_sha256 = sha256(manifestBytes);

    let bytes = fixture.rewriteChildAndReceiptHash((child) => {
      child.execution_scope = scope;
      child.environment_sha256 = 'a'.repeat(64);
    });

    await validateCoverageReport(fixture.reportPath, fixture.root, { reportBytes: bytes, requireFullCoverage: false });

    for (const changed of [undefined, 'b'.repeat(64)]) {
      bytes = fixture.rewriteChildAndReceiptHash((child) => {
        if (changed === undefined) delete child.environment_sha256;
        else child.environment_sha256 = changed;
      });
      await rejects(fixture, bytes, /Coverage process snapshot metadata differs from the captured run/u);
    }
  });
});

test('rejects missing, extra, reordered, or duplicate v2 instrumented source rows', async () => {
  // Producer: the instrumentedRows gate above; each mutator perturbs exactly these synthetic manifest rows.
  for (const mutate of [
    (_fixture: SyntheticFixture, rows: Array<Record<string, CanonicalJsonValue>>) => rows.splice(0, 1),
    (_fixture: SyntheticFixture, rows: Array<Record<string, CanonicalJsonValue>>) => rows.push({ ...rows[0]! }),
    (_fixture: SyntheticFixture, rows: Array<Record<string, CanonicalJsonValue>>) => rows.reverse(),
    (_fixture: SyntheticFixture, rows: Array<Record<string, CanonicalJsonValue>>) => (rows[1] = { ...rows[0]! }),
  ]) {
    await withFixture(async (fixture) => {
      mutate(fixture, instrumentedRows(fixture));
      await rejects(fixture, manifestBytes(fixture), /instrumented-source|instrumented artifact/u);
    });
  }
});

test('rejects v2 rows bound to a wrong Source digest or noncanonical artifact path', async () => {
  // Producer: the instrumentedRows gate above; each mutator rebinds exactly these synthetic manifest fields.
  for (const mutate of [
    (row: Record<string, CanonicalJsonValue>) => (row.source_sha256 = '0'.repeat(64)),
    (row: Record<string, CanonicalJsonValue>) => (row.artifact_path = '../src/host-state.ts'),
    (row: Record<string, CanonicalJsonValue>) => (row.artifact_path = '__coverage_instrumented__/src/alias.ts'),
    (row: Record<string, CanonicalJsonValue>) => (row.artifact_path = '__coverage_instrumented__/src/./host-state.ts'),
    (row: Record<string, CanonicalJsonValue>) =>
      (row.artifact_path = '__coverage_instrumented__/src/../src/host-state.ts'),
  ]) {
    await withFixture(async (fixture) => {
      mutate(instrumentedRows(fixture)[0]!);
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
        const outside = path.join(fixture.root, 'outside-instrumented.ts');
        writeFileSync(outside, 'export const outside = true;\n');
        rmSync(target);
        symlinkSync(outside, target);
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

test('rejects cross-swapped instrumented artifacts even when row and manifest hashes are rebound', async () => {
  await withFixture(async (fixture) => {
    const rows = instrumentedRows(fixture);
    const first = artifactPath(fixture, rows[0]!);
    const second = artifactPath(fixture, rows[1]!);
    const firstBytes = readFileSync(first);
    const secondBytes = readFileSync(second);
    writeFileSync(first, secondBytes);
    writeFileSync(second, firstBytes);
    rows[0]!.artifact_sha256 = sha256(secondBytes);
    rows[1]!.artifact_sha256 = sha256(firstBytes);
    await rejects(fixture, manifestBytes(fixture), /instrumented artifact differs from canonical instrumentation/u);
  });
});

test('rejects coherently rewritten v2 artifact bytes against canonical Source transformation', async () => {
  await withFixture(async (fixture) => {
    const row = instrumentedRows(fixture)[0]!;
    const target = artifactPath(fixture, row);
    const rewritten = Buffer.from('export const attackerControlled = true;\n');
    writeFileSync(target, rewritten);
    row.artifact_sha256 = sha256(rewritten);
    await rejects(fixture, manifestBytes(fixture), /instrumented artifact differs from canonical instrumentation/u);
  });
});

test('accepts explicit v1 synthetic map-only reader compatibility as untrusted data', async () => {
  const fixture = await createSyntheticCoverageFixture({ legacyManifest: true });
  let passed = false;

  try {
    const result = await validateCoverageReport(fixture.reportPath, fixture.root, {
      reportBytes: fixture.reportBytes(),
      requireFullCoverage: false,
    });

    expect(result.manifest.schema).toBe('VidaBunCoverageRun/v1');
    expect(result).toHaveProperty('canonical_source_maps', expect.any(Object));
    passed = true;
  } finally {
    if (passed) fixture.remove();
    else console.error(`Preserved failed synthetic legacy coverage fixture at ${fixture.root}`);
  }
});

test('rejects instrumented artifact metadata declared under a v1 manifest', async () => {
  await withFixture(async (fixture) => {
    fixture.manifest.schema = 'VidaBunCoverageRun/v1';
    await rejects(fixture, manifestBytes(fixture), /instrumented-source metadata requires a v2 manifest/u);
  });
});

test('rejects an UNTRUSTED synthetic report that omits a selected source binding', async () => {
  await withFixture(async (fixture) => {
    const sources = fixture.report.sources;

    if (!Array.isArray(sources)) throw new Error('Synthetic report sources are missing.');
    fixture.report.sources = sources.slice(1);
    await rejects(fixture, fixture.reportBytes(), /Coverage input changed since collection: sources/u);
  });
});

test('rejects live Source changes after the UNTRUSTED synthetic capture', async () => {
  await withFixture(async (fixture) => {
    const sources = fixture.report.sources;

    if (!Array.isArray(sources) || sources.length === 0) throw new Error('Synthetic report sources are missing.');
    const firstSource = record(sources[0], 'first source');

    if (!isStringValue(firstSource.path)) throw new Error('Synthetic source path is missing.');
    writeFileSync(path.join(fixture.root, firstSource.path), 'export const changedAfterCapture = true;\n');
    await rejects(fixture, fixture.reportBytes(), /Coverage input changed since collection: sources/u);
  });
});

test('rejects snapshot drift for an otherwise unchanged UNTRUSTED synthetic run', async () => {
  await withFixture(async (fixture) => {
    const tests = fixture.report.tests;

    if (!Array.isArray(tests) || !isStringValue(tests[0])) throw new Error('Synthetic selected test is missing.');
    const selectedTest = tests[0];
    const driftedPath = path.join(fixture.snapshotDirectory, selectedTest);
    mkdirSync(path.dirname(driftedPath), { recursive: true });
    writeFileSync(driftedPath, 'snapshot drift after synthetic capture\n');
    await rejects(fixture, fixture.reportBytes(), /Coverage input differs from its snapshot:/u);
  });
});

test('routes malformed hash-rebound synthetic counters through shared Istanbul validation', async () => {
  await withFixture(async (fixture) => {
    const childCoverage = record(fixture.child.coverage, 'child coverage');
    const absoluteSource = Object.keys(childCoverage)[0];

    if (!absoluteSource) throw new Error('Synthetic child coverage is empty.');
    const sourceCoverage = record(childCoverage[absoluteSource], 'first source coverage');
    const counters = record(sourceCoverage.s, 'statement counters');
    const firstCounter = Object.keys(counters)[0];

    if (!firstCounter) throw new Error('Minimal instrumented Source did not produce a statement counter.');

    const bytes = fixture.rewriteChildAndReceiptHash((child) => {
      const coverage = record(child.coverage, 'child coverage');
      const source = record(coverage[absoluteSource], 'first source coverage');
      const statementCounters = record(source.s, 'statement counters');
      statementCounters[firstCounter] = -1;
    });
    // This writes the child bytes, updates their receipt SHA, and matches final counters.

    await rejects(fixture, bytes, /Invalid counter:/u);
  });
});

test('current synthetic coverage rejects historical reference metadata even with otherwise coherent custody', async () => {
  await withFixture(async (fixture) => {
    fixture.report.published_reference = { schema: 'PublishedBaselineReference/v1', kind: 'measurement_admitted' };
    await rejects(fixture, fixture.reportBytes(), /Current coverage cannot adopt historical reference admission/u);
  });
});

test('current synthetic coverage rejects a known failed suite without historical metadata', async () => {
  await withFixture(async (fixture) => {
    fixture.report.shards = [{ shard_id: 'bun-test', status: 1, signal: null, error: null, unknown: false }];
    await rejects(fixture, fixture.reportBytes(), /did not finish with a clean terminal result/u);
  });
});

test('shared public entrypoint denies altered process receipt custody', async () => {
  await withFixture(async (fixture) => {
    const receipts = fixture.report.processes;

    if (!Array.isArray(receipts) || !isFixtureRecord(receipts[0]))
      throw new Error('Synthetic process receipt is missing.');
    Reflect.set(receipts[0], 'file', 'foreign-process.json');
    await rejects(fixture, fixture.reportBytes(), /Coverage process receipt filename is invalid or duplicated/u);
  });
});
