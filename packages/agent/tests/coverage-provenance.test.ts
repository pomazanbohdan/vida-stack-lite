/**
 * This test uses UNTRUSTED synthetic coverage receipts. It checks that current
 * input and process bindings deny stale reports; it does not qualify a producer.
 */
import assert from 'node:assert/strict';
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validateCoverageReport } from '../tooling/bun-coverage-report-validator.ts';
import { createSyntheticCoverageFixture, syntheticFixtureTestPath } from './synthetic-coverage-fixture.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

test('current coverage provenance binds test and configuration inputs and retains prior report bytes on stale process denial', async () => {
  const fixture = await createSyntheticCoverageFixture();
  let passed = false;

  try {
    const reportBytes = Buffer.from(fixture.reportBytes());
    const manifestRelative = fixture.report.manifest_path;

    if (!isStringValue(manifestRelative)) throw new Error('Synthetic manifest path is missing.');
    const manifestPath = path.join(fixture.root, ...manifestRelative.split('/'));
    const manifestBytes = readFileSync(manifestPath);
    const selectedTests = fixture.report.tests;

    if (!Array.isArray(selectedTests) || !selectedTests.includes(syntheticFixtureTestPath))
      throw new Error('Synthetic report omitted its selected Bun test.');

    writeFileSync(fixture.reportPath, reportBytes);
    const validate = () => validateCoverageReport(fixture.reportPath, fixture.root, { requireFullCoverage: false });
    const accepted = await validate();
    expect(accepted.tests).toContain(syntheticFixtureTestPath);

    for (const [file, suffix, message] of [
      [
        path.join(fixture.root, syntheticFixtureTestPath),
        '\n// changed after capture\n',
        /Coverage input changed since collection: test_inputs/u,
      ],
      [path.join(fixture.root, 'package.json'), '\n', /Coverage input changed since collection: tool_inputs/u],
      [fixture.processPath, ' ', /Coverage process receipt fingerprint mismatch/u],
    ] as const) {
      const original = readFileSync(file);
      writeFileSync(file, Buffer.concat([original, Buffer.from(suffix)]));
      await assert.rejects(validate, { name: 'Error', message });
      expect(readFileSync(fixture.reportPath)).toEqual(reportBytes);
      expect(readFileSync(manifestPath)).toEqual(manifestBytes);
      writeFileSync(file, original);
    }

    passed = true;
  } finally {
    if (passed) fixture.remove();
    else console.error(`Preserved failed synthetic coverage provenance fixture at ${fixture.root}`);
  }
});
