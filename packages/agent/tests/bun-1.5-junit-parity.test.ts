import { expect, test } from 'bun:test';
import path from 'node:path';
import { historicalReferenceJUnit } from '../tooling/published-baseline-reference.js';
import { junitOutcome, observeJUnitCases, type MutationBodyEvent } from '../tooling/mutation-evidence.js';

// Synthetic Bun 1.5-shape decoder units only. The XML strings below mirror the
// reporter shape observed from `bun test --reporter=junit` on the pinned
// Bun 1.5.0 host (new suite/case attributes, uncaught-failure records,
// flaky records). They are never accepted producer provenance, historical
// coverage, frozen budgets, or mutation Killed.
//
// profile-workload.ts consumers (regex `<testcase …>`, `file || classname`)
// are attribute-order independent and stay tolerant; the strict parsers are
// the contract pinned here.

const selected = [
  'tests/bun/host-state.test.mjs',
  'tests/bun/lifecycle-state.test.mjs',
  'tests/bun/persistent-session-handoff.test.mjs',
  'tests/bun-coverage.test.mjs',
];

const fixtureRoot = path.resolve('/tmp/synthetic-published-reference/published-fixture');

const failureName = 'mutation inventory assigns every maintained source, including production CLIs, to a partition';
const skipName = 'Bun native coverage finalizes a durable report after the exact four-file command';
const failureMessage = 'Expected values to be strictly equal:&#10;&#10;1 !== 0&#10;';

// Attributes a real 1.5 reporter adds to suites: hostname/timestamp/time plus
// the nested-suite `line` binding. Pinned Bun omits a zero errors attribute.
const suiteExtra = 'hostname="" timestamp="2026-12-24T00:28:12.343Z"';

function historical15Fixture(): string {
  const suites = selected
    .map((file, suiteIndex) => {
      const special = suiteIndex === 3;
      const absolute = path.join(fixtureRoot, file);

      const cases = Array.from({ length: 72 }, (_, index) => {
        const name = special && index === 0 ? failureName : special && index === 1 ? skipName : `synthetic ${index}`;

        const child =
          special && index === 0
            ? `<failure type="AssertionError" message="${failureMessage}">AssertionError</failure>`
            : special && index === 1
              ? '<skipped />'
              : '';

        return `<testcase name="${name}" classname="synthetic describe" time="0.0001" file="${absolute}" line="${index + 1}" assertions="0">${child}</testcase>`;
      }).join('');

      const nested = `<testsuite name="synthetic describe" file="${absolute}" line="3" tests="72" assertions="0" failures="0" skipped="0" time="0" ${suiteExtra}>${cases}</testsuite>`;
      const content = special ? cases : nested;

      return `<testsuite name="${file}" file="${absolute}" tests="72" assertions="0" failures="${Number(special)}" skipped="${Number(special)}" time="0.0027164" ${suiteExtra}>${content}</testsuite>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test" tests="288" assertions="0" failures="1" skipped="1" time="0.0140176">${suites}</testsuites>`;
}

test('historical JUnit accepts the real Bun 1.5 XML shape with new attributes and nested line bindings', () => {
  expect(historicalReferenceJUnit(Buffer.from(historical15Fixture()), fixtureRoot, selected)).toEqual({
    tests: 288,
    passed: 286,
    failed: 1,
    skipped: 1,
  });
});

test('historical JUnit rejects Bun 1.5 uncaught, flaky and unknown records fail-closed', () => {
  const xml = historical15Fixture();

  for (const changed of [
    // 1.5 records an unhandled rejection as a non-assertion failure record.
    xml.replace(
      `<failure type="AssertionError" message="${failureMessage}">AssertionError</failure>`,
      '<failure type="Error" message="probe-unhandled" uncaught="true">Error: probe-unhandled&#10;</failure>',
    ),
    // Retries are not configured in this repo; a flaky record is unknown here.
    xml.replace('<skipped />', '<skipped /><flakyFailure type="Error" retries="1" />'),
    xml.replace('<testsuites', '<testsuites><system-out>noise</system-out>'),
    // 1.5 counter drift must still reconcile fail-closed.
    xml.replace('tests="288"', 'tests="287"'),
  ]) {
    expect(changed).not.toBe(xml);
    expect(() => historicalReferenceJUnit(Buffer.from(changed), fixtureRoot, selected)).toThrow();
  }
});

const probeFile = 'tests/probe.test.ts';

// Exact 1.5 reporter shape for one file: describe nesting, an assertion
// failure, a skip and an unhandled-rejection failure record (1.5 never emits
// <error> for it; it fails the case with type="Error" uncaught="true").
function mutation15Fixture(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="4" assertions="2" failures="2" skipped="1" time="0.0140176">
  <testsuite name="probe.test.ts" file="${probeFile}" tests="4" assertions="2" failures="2" skipped="1" time="0.0027164" hostname="" timestamp="2026-12-24T00:28:12.343Z">
    <testsuite name="group one" file="${probeFile}" line="3" tests="3" assertions="2" failures="1" skipped="1" time="0" hostname="" timestamp="2026-12-24T00:28:12.343Z">
      <testcase name="passes" classname="group one" time="0.00003" file="${probeFile}" line="4" assertions="1" />
      <testcase name="fails" classname="group one" time="0.000395" file="${probeFile}" line="7" assertions="1">
        <failure type="AssertionError" message="expect(received).toBe(expected)&#10;&#10;Expected: 2&#10;Received: 1&#10;">AssertionError: expect(received).toBe(expected)&#10;</failure>
      </testcase>
      <testcase name="skipped one" classname="group one" time="0" file="${probeFile}" line="10" assertions="0">
        <skipped />
      </testcase>
    </testsuite>
    <testcase name="unhandled probe" classname="" time="0.000522" file="${probeFile}" line="13" assertions="0">
      <failure type="Error" message="probe-unhandled" uncaught="true">Error: probe-unhandled&#10;</failure>
    </testcase>
  </testsuite>
</testsuites>`;
}

test('mutation JUnit counts Bun 1.5 shape outcomes and tolerates its new attributes', () => {
  const observed: string[] = [];

  const totals = observeJUnitCases(mutation15Fixture(), [probeFile], (row) => {
    observed.push(`${row.name}:${row.outcome}`);
  });

  // The parser counts a file suite's direct cases before its nested suites.
  expect(observed).toEqual(['unhandled probe:failed', 'passes:passed', 'fails:failed', 'skipped one:skipped']);
  expect(totals).toMatchObject({ tests: 4, assertions: 2, failures: 2, errors: 0, skipped: 1 });
});

test('mutation JUnit denies 1.5 uncaught failures and proves a body-killed outcome', () => {
  // An unhandled-rejection record is not a proven Bun assertion failure.
  const xml = mutation15Fixture();
  expect(() => junitOutcome(xml, [probeFile])).toThrow(/not proven to be a Bun assertion failure/u);

  // Assertion failures without body proof stay unproven (1.5 shape, no uncaught record).
  const noUncaught = xml.replace(
    '<failure type="Error" message="probe-unhandled" uncaught="true">Error: probe-unhandled&#10;</failure>',
    '<failure type="AssertionError" message="m">AssertionError: m</failure>',
  );

  expect(junitOutcome(noUncaught, [probeFile]).outcome).toBe('unproven');

  const killed = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="1" skipped="0" time="0.01">
  <testsuite name="probe.test.ts" file="${probeFile}" tests="1" assertions="1" failures="1" skipped="0" hostname="" timestamp="2026-12-24T00:28:12.343Z">
    <testcase name="[mutation-body:1] mutated probe" classname="" time="0.0005" file="${probeFile}" line="3" assertions="1">
      <failure type="AssertionError" message="m">AssertionError: m</failure>
    </testcase>
  </testsuite>
</testsuites>`;

  const bodyEvents: MutationBodyEvent[] = [
    {
      schema: 'MutationBodyEvent/v1',
      test_file: probeFile,
      kind: 'body',
      body_id: 1,
      assertion_cause: true,
      assertion_source: 'bun-expect',
      activation: { mutant_id: 'mutant-1', hit_count: 1 },
    },
  ];

  expect(junitOutcome(killed, [probeFile]).outcome).toBe('unproven');
  expect(junitOutcome(killed, [probeFile], [], bodyEvents).outcome).toBe('killed');
});
