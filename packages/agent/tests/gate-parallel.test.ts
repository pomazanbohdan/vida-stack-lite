import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { interferenceCanaryPair, selectedGateFiles, targetedIsolationPlan } from '../tooling/gate-isolation.js';
import { selectedTestsRequireSdkArtifacts } from '../tooling/bun-coverage-evidence.ts';
import {
  discoverTestFiles,
  gateFiles,
  gateReportCases,
  parallelPlan,
  readShardPlan,
  shardCoverageFailures,
  shardPatterns,
} from '../tooling/gate-parallel.js';

const manifest = readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8');

const discovered = discoverTestFiles();

const { excluded } = readShardPlan();

test('focused gates resolve SDK consumers before launch and keep broad selections conservative', () => {
  const sdk = 'tests/scoped-source-snapshot.test.ts';
  const pure = 'tests/gate-parallel.test.ts';
  const exact = selectedGateFiles(['--timeout', '5000', './' + pure, '-t', 'one case']);

  expect(exact).toEqual([pure]);
  expect(selectedTestsRequireSdkArtifacts(exact ?? [])).toBe(false);

  const installer = 'tests/linux-release-install.test.ts';
  const reporter = '--reporter=junit';
  const output = '--reporter-outfile=/tmp/test results.xml';
  const focused = selectedGateFiles(Object.freeze([installer, reporter, output]));
  expect(focused).toEqual([installer]);
  expect(selectedTestsRequireSdkArtifacts(focused ?? [])).toBe(false);
  expect(targetedIsolationPlan([...interferenceCanaryPair, reporter, output])).toBeUndefined();
  expect(selectedTestsRequireSdkArtifacts(['tests/runtime-package-access-reuse.test.ts'])).toBe(true);
  expect(selectedTestsRequireSdkArtifacts(['tests/bun/host-state-correction-repair-normalize.test.ts'])).toBe(true);

  const continuation = discovered.filter((file) => file.startsWith('tests/initial-source-continuation-'));
  expect(continuation).toContain('tests/initial-source-continuation-recovery-none.test.ts');

  for (const file of continuation) expect(selectedTestsRequireSdkArtifacts([file]), file).toBe(true);

  for (const name of [
    'audit-core-regressions',
    'coordination-writer-entrypoint',
    'run-entrypoint-fast-checks',
    'run-entrypoint-recovery',
  ]) {
    const copiedBundle = selectedGateFiles([`./tests/${name}.test.ts`]);
    expect(selectedTestsRequireSdkArtifacts(copiedBundle ?? [])).toBe(true);
  }

  for (const file of ['./' + sdk, sdk.replaceAll('/', '\\'), path.resolve(import.meta.dirname, '..', sdk)]) {
    const mixed = selectedGateFiles([pure, file]);

    expect(mixed).toEqual([pure, sdk]);
    expect(selectedGateFiles(['--reporter-outfile=C:\\logs\\run.xml', pure, reporter, file])).toEqual([pure, sdk]);
    expect(selectedTestsRequireSdkArtifacts(mixed ?? [])).toBe(true);
  }

  for (const selection of [
    [],
    ['./tests'],
    ['scoped-source'],
    [pure, 'tests/bun/'],
    ['./tests/*.test.ts'],
    [sdk, '--', '--help'],
    [pure, reporter],
    [pure, output],
    [pure, reporter, '--reporter-outfile='],
    [pure, reporter, output, '--reporter-outfile=other.xml'],
    [pure, reporter, reporter, output],
    [pure, '--reporter=unknown', output],
    [pure, reporter, '--reporter-outfile', sdk],
    [pure, reporter, output, './tests/*.test.ts'],
    [pure, reporter, output, '--unknown'],
  ])
    expect(selectedGateFiles(selection)).toBeUndefined();
});

test('every test file on disk is scheduled unless it is excluded with a reason', () => {
  const files = gateFiles(manifest, discovered, excluded);

  expect(discovered).toContain('tests/gate-parallel.test.ts');
  expect(discovered.some((file) => file.startsWith('../../tests/agent/'))).toBe(true);
  expect([...files, ...Object.keys(excluded)].sort()).toEqual([...discovered]);
  expect(gateFiles(manifest, [...discovered, 'tests/brand-new.test.ts'], excluded)).toContain(
    'tests/brand-new.test.ts',
  );
  expect(() => gateFiles(manifest, discovered, { 'tests/removed.test.ts': 'gone' })).toThrow('do not exist');
});

test('the full run schedules every listed gate file once and keeps the canary pair ordered', () => {
  const files = gateFiles(manifest, discovered, excluded);
  const long = 'tests/stopped-source-capture.test.ts';
  const units = parallelPlan(files, { seconds: {}, shards: { [long]: [['a case']] }, exclusive: [long], excluded: {} });
  const scheduled = units.flatMap((unit) => (unit.shard?.startsWith('2/') ? [] : unit.files));

  expect([...scheduled].sort()).toEqual([...files].sort());
  expect(units.filter((unit) => unit.ordered).map((unit) => unit.files)).toEqual([interferenceCanaryPair]);
  expect(units.filter((unit) => unit.exclusive).map((unit) => unit.shard)).toEqual(['1/2', '2/2']);
});

test('each scheduled file needs JUnit registrations even when Bun exits successfully', () => {
  const file = 'tests/fixture.test.ts';
  const unit = { files: [file], ordered: false };
  const empty = '<testsuite file="tests/fixture.test.ts" tests="0" assertions="0" failures="0" skipped="0"/>';

  expect(() => gateReportCases(unit, empty)).toThrow(/No test cases registered/);

  const skipped = [
    '<testsuite file="tests/fixture.test.ts" tests="1" assertions="0" failures="0" skipped="1">',
    '<testcase name="platform" file="tests/fixture.test.ts" assertions="0"><skipped/></testcase>',
    '</testsuite>',
  ].join('');

  expect(gateReportCases(unit, skipped)).toMatchObject([{ executed: false }]);
  expect(gateReportCases(unit, skipped.replaceAll(file, './' + file))).toEqual(gateReportCases(unit, skipped));

  const pair = { ordered: true, files: interferenceCanaryPair };

  const suites = pair.files.map((name) => {
    const absolute = path.resolve(import.meta.dirname, '..', name);

    return [
      '<testsuite file="' + absolute + '" tests="1" assertions="1" failures="0" skipped="0">',
      '<testcase name="check" file="' + absolute + '" assertions="1"/>',
      '</testsuite>',
    ].join('');
  });

  const report = (rows: string[]) =>
    '<testsuites tests="' +
    rows.length +
    '" assertions="' +
    rows.length +
    '" failures="0" skipped="0">' +
    rows.join('') +
    '</testsuites>';

  expect(gateReportCases(pair, report(suites))).toHaveLength(2);
  expect(() => gateReportCases(pair, report(suites.slice(1)))).toThrow();
  expect(() => gateReportCases(pair, report(suites.toReversed()))).toThrow(/wrong order/);
});

test('name shards select each case exactly once, including a case nobody listed', () => {
  const patterns = shardPatterns([['slow (a)'], ['slow b']]).map((pattern) => new RegExp(pattern, 'u'));

  for (const name of ['slow (a)', 'slow b', 'new case', 'slow b extended'])
    expect(patterns.filter((pattern) => pattern.test(name))).toHaveLength(1);
});

test('shard reports are rejected when a case runs twice or inventories differ', () => {
  const ran = { id: 'case', executed: true };
  const skipped = { id: 'case', executed: false };

  expect(shardCoverageFailures('file', [[ran], [skipped]])).toEqual([]);
  expect(shardCoverageFailures('file', [[skipped], [skipped]])).toEqual([
    'file: case missing from shard execution: case',
  ]);

  const partial = [ran, skipped];
  const absent = [skipped, skipped];

  expect(shardCoverageFailures('file', [partial, absent])).toEqual(['file: incomplete registration group: case']);
  expect(shardCoverageFailures('file', [partial, partial])).toContain(
    'file: case executed in more than one shard: case',
  );
  expect(shardCoverageFailures('file', [[ran, ran], absent])).toEqual([]);
  expect(shardCoverageFailures('file', [[ran], [ran]])).toEqual(['file: case executed in more than one shard: case']);
  expect(shardCoverageFailures('file', [[ran], []])).toEqual(['file: shards reported different case inventories']);
});
