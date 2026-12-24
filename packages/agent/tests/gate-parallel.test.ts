import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { interferenceCanaryPair } from '../tooling/gate-isolation.js';
import { gateFiles, parallelPlan, shardCoverageFailures, shardPatterns } from '../tooling/gate-parallel.js';

const manifest = readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8');

test('the full run schedules every listed gate file once and keeps the canary pair ordered', () => {
  const files = gateFiles(manifest);
  const long = 'tests/stopped-source-capture.test.ts';
  const units = parallelPlan(files, { seconds: {}, shards: { [long]: [['a case']] }, exclusive: [long] });
  const scheduled = units.flatMap((unit) => (unit.shard?.startsWith('2/') ? [] : unit.files));

  expect([...scheduled].sort()).toEqual([...files].sort());
  expect(units.filter((unit) => unit.ordered).map((unit) => unit.files)).toEqual([interferenceCanaryPair]);
  expect(units.filter((unit) => unit.exclusive).map((unit) => unit.shard)).toEqual(['1/2', '2/2']);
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
  expect(shardCoverageFailures('file', [[ran], [ran]])).toEqual(['file: case executed in more than one shard: case']);
  expect(shardCoverageFailures('file', [[ran], []])).toEqual(['file: shards reported different case inventories']);
});
