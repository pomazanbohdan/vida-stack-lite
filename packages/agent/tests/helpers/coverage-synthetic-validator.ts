import { expect } from 'bun:test';
import { writeFileSync } from 'node:fs';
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

// Producer: the same synthetic receipt arrays as recordArray above; members are structural canonical values.
export function isRecordArray(value: unknown): value is Array<Record<string, CanonicalJsonValue>> {
  return Array.isArray(value) && value.every((entry) => isFixtureRecord(entry));
}

export function unknownArray(value: unknown, label: string): unknown[] {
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
  focused = false,
): Promise<void> {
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

export const withFocusedFixture = (action: (fixture: SyntheticFixture) => Promise<void>) => withFixture(action, true);

export async function withVersionedFixture(action: (fixture: SyntheticFixture) => Promise<void>): Promise<void> {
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
