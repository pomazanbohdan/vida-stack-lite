import { functionInventory } from '../../tooling/function-inventory.ts';
import { expect } from 'bun:test';
import path from 'node:path';
import { sha256 } from '../../tooling/bun-coverage-evidence.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { validateCoverageReport, validateFocusedCoverageReport } from '../../tooling/bun-coverage-report-validator.ts';
import type { FocusedDiagnosticSelection } from '../../tooling/bun-coverage-evidence.ts';
import {
  createSyntheticCoverageFixture,
  syntheticFixtureTestPath,
  type SyntheticFixture,
} from '../synthetic-coverage-fixture.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

// Producer: the file-local synthetic receipt gate below; callers feed fixture.report/fixture.manifest/
// fixture.child dictionary members and nested reads of already-gated records. Every receipt member is a
// JSON.parse-representable value and the receipts round-trip through JSON.parse in the validator
// (canonical-json-core domain).
export function record(value: unknown, label: string): Record<string, CanonicalJsonValue> {
  if (!isFixtureRecord(value)) throw new Error(`Missing fixture record: ${label}`);

  // SAFETY: the isFixtureRecord gate cannot narrow to canonical, so assert at this single producer gate for
  // the coverage-map, counter-map and receipt readers below.
  return value as Record<string, CanonicalJsonValue>;
}

// Producer: the record gate above over synthetic report arrays; members are structural canonical values.
export function recordArray(value: unknown, label: string): Array<Record<string, CanonicalJsonValue>> {
  if (!Array.isArray(value)) throw new Error(`Missing fixture record array: ${label}`);

  return value.map((entry) => record(entry, label));
}

function unknownArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Missing fixture array: ${label}`);

  return value;
}

export async function rejects(fixture: SyntheticFixture, bytes: Uint8Array, expected: RegExp): Promise<void> {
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

export async function withFixture(
  action: (fixture: SyntheticFixture) => Promise<void>,
  options: Parameters<typeof createSyntheticCoverageFixture>[0] = {},
): Promise<void> {
  const fixture = await createSyntheticCoverageFixture(options);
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

export const withFocusedFixture = (action: (fixture: SyntheticFixture) => Promise<void>) =>
  withFixture(action, { focused: true });

export const withVersionedFixture = (action: (fixture: SyntheticFixture) => Promise<void>) =>
  withFixture(action, { versionedShards: true });

export async function bindSyntheticFocusedReport(fixture: SyntheticFixture): Promise<FocusedDiagnosticSelection> {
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

export async function rejectsFocused(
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

export function receipt({ report }: SyntheticFixture) {
  return recordArray(report.processes, 'processes')[0]!;
}

export function counter(owner: SyntheticFixture['report'], key: 's' | 'f' = 's') {
  const childCoverage = record(owner.coverage, 'coverage');
  const hitFile = Object.keys(childCoverage)[0];

  if (!hitFile) throw new Error('Expected a Source map.');
  const hit = record(childCoverage[hitFile], 'Source');
  const counts = record(hit[key], 'counter map');
  const index = Object.keys(counts)[0];

  if (!index) throw new Error('Expected a counter.');

  return { childCoverage, hitFile, hit, counts, index };
}

export function patchReport(fields: SyntheticFixture['report']) {
  return ({ report }: SyntheticFixture) => {
    Object.assign(report, fields);
  };
}

export function removeLoadedSource(fixture: SyntheticFixture, kind: 'Serial' | 'Versioned') {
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

function rebindManifest(fixture: SyntheticFixture) {
  if (!isStringValue(fixture.report.manifest_path)) throw new Error('Synthetic manifest path is malformed.');
  const bytes = Buffer.from(JSON.stringify(fixture.manifest));
  writeFileSync(path.join(fixture.root, String(fixture.report.manifest_path)), bytes);
  fixture.report.manifest_sha256 = sha256(bytes);
}

export function manifestBytes(fixture: SyntheticFixture) {
  rebindManifest(fixture);

  return fixture.reportBytes();
}

export function instrumentedRows(fixture: SyntheticFixture) {
  const rows = recordArray(fixture.manifest.instrumented_sources, 'instrumented sources');

  if (!rows.length) throw new Error('Empty instrumented sources.');

  return rows;
}

export function artifactPath(fixture: SyntheticFixture, row: Rows[number]): string {
  if (!isStringValue(row.artifact_path)) throw new Error('Synthetic artifact path is missing.');

  return path.join(fixture.root, String(fixture.manifest.snapshot_directory), row.artifact_path);
}

export type Rows = ReturnType<typeof instrumentedRows>;

export function rewriteSibling(fixture: SyntheticFixture, mode: 'claim' | 'load') {
  const selected = unknownArray(fixture.report.tests, 'selected tests');
  expect(selected).toHaveLength(2);

  return fixture.rewriteChildAndReceiptHash((child) => {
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
}

export function swapArtifacts(fixture: SyntheticFixture) {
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
}

export function rewriteArtifact(fixture: SyntheticFixture) {
  const row = instrumentedRows(fixture)[0]!;
  const target = artifactPath(fixture, row);
  const rewritten = Buffer.from('export const attackerControlled = true;\n');
  writeFileSync(target, rewritten);
  row.artifact_sha256 = sha256(rewritten);

  return manifestBytes(fixture);
}

export function changeLiveSource(fixture: SyntheticFixture) {
  const firstSource = recordArray(fixture.report.sources, 'sources')[0]!;

  if (!isStringValue(firstSource.path)) throw new Error('Synthetic source path is missing.');
  writeFileSync(path.join(fixture.root, firstSource.path), 'export const changedAfterCapture = true;\n');
}

export function changeSnapshotTest(fixture: SyntheticFixture) {
  const selectedTest = unknownArray(fixture.report.tests, 'selected tests')[0];

  if (!isStringValue(selectedTest)) throw new Error('Missing selected test.');
  const driftedPath = path.join(fixture.snapshotDirectory, selectedTest);
  mkdirSync(path.dirname(driftedPath), { recursive: true });
  writeFileSync(driftedPath, 'snapshot drift after synthetic capture\n');
}

export function prepareFocusedShards(fixture: SyntheticFixture) {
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

  const functions = new Map(
    fixture.inputs.sources.map(({ path: file }) => [
      file,
      functionInventory(fixture.inputs.input_bytes[file]!.toString('utf8'), file),
    ]),
  );

  return { sourceMaps, hitFile, statement, functions };
}

export function bindSerialEnvironment(fixture: SyntheticFixture) {
  const scope = {
    ...record(fixture.manifest.execution_scope, 'execution scope'),
    serial_environment_sha256: 'a'.repeat(64),
  };

  fixture.manifest.execution_scope = scope;
  fixture.report.execution_scope = scope;
  rebindManifest(fixture);

  return fixture.rewriteChildAndReceiptHash((child) => {
    child.execution_scope = scope;
    child.environment_sha256 = 'a'.repeat(64);
  });
}
