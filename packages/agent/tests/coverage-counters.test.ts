import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { instrumentSource } from '../tooling/bun-coverage-evidence.ts';
import { exactFullCoverage } from '../tooling/coverage-math.ts';
import { validateIstanbulFileCoverage } from '../tooling/coverage-counters.ts';

const file = '/tmp/coverage-counters-fixture.ts';

const source = `export function choose(flag: boolean): string {
  if (flag) return 'yes';
  return 'no';
}
`;

const expected = instrumentSource(file, source).fileCoverage;

function freshCoverage() {
  return structuredClone(expected);
}

function firstKey<T>(map: Readonly<Record<string, T>>, label: string): string {
  const key = Object.keys(map)[0];

  if (key === undefined) throw new Error(`fixture must contain a ${label}`);

  return key;
}

test('Istanbul validator accepts complete maps and structurally valid one-sided branch counters', () => {
  const complete = freshCoverage();
  const branchId = firstKey(complete.branchMap, 'branch');
  const branch = complete.branchMap[branchId];
  assert.ok(branch instanceof Object && 'locations' in branch);
  assert.ok(Array.isArray(branch.locations));
  assert.equal(branch.locations.length, 2);
  complete.b[branchId] = [1, 1];
  assert.doesNotThrow(() => validateIstanbulFileCoverage(file, complete, expected));

  const oneSided = freshCoverage();
  oneSided.b[branchId] = [1, 0];
  assert.doesNotThrow(() => validateIstanbulFileCoverage(file, oneSided, expected));
  const branchCounters = oneSided.b[branchId];
  assert.ok(branchCounters);
  const covered = branchCounters.filter((count) => count > 0).length;
  assert.throws(
    () =>
      exactFullCoverage(
        {
          branches: {
            total: branchCounters.length,
            covered,
            pct: (covered / branchCounters.length) * 100,
          },
        },
        'branches',
        file,
      ),
    /Coverage is not exact 100%/u,
  );
});

test('Istanbul validator rejects wrong file identity and changed source maps', () => {
  const wrongPath = freshCoverage();
  wrongPath.path = `${file}.other`;
  assert.throws(() => validateIstanbulFileCoverage(file, wrongPath, expected), /file identity mismatch/u);

  const changedMap = freshCoverage();
  const statementId = firstKey(changedMap.statementMap, 'statement');
  changedMap.statementMap[statementId] = { start: { line: 99, column: 0 }, end: { line: 99, column: 1 } };
  assert.throws(() => validateIstanbulFileCoverage(file, changedMap, expected), /source map changed/u);
});

test('Istanbul validator requires exact map and counter key sets', () => {
  for (const key of ['s', 'f', 'b'] as const) {
    const missing = freshCoverage();
    delete missing[key][firstKey<unknown>(missing[key], key)];
    const extra = freshCoverage();

    if (key === 'b') extra.b.extra = [0, 0];
    else extra[key].extra = 1;

    for (const invalid of [missing, extra])
      assert.throws(() => validateIstanbulFileCoverage(file, invalid, expected), {
        message: 'Istanbul map/counters differ: ' + file + '.' + key,
      });
  }
});

test('Istanbul validator rejects branch counter arrays with the wrong arm cardinality', () => {
  const branchId = firstKey(expected.branchMap, 'branch');

  for (const arms of [[1], [1, 0, 1], null]) {
    const invalid = { ...expected, b: { ...expected.b, [branchId]: arms } };
    assert.throws(
      () => validateIstanbulFileCoverage(file, invalid, expected),
      arms === null ? /Branch locations or counters are missing/u : /branch cardinality differs/u,
    );
  }
});

const malformed: unknown[] = ['1', 0.5, -1, Number.MAX_SAFE_INTEGER + 1, [1], null];

test('Istanbul validator rejects malformed statement counters without coercion', () => {
  for (const key of ['s', 'f'] as const) {
    const id = firstKey(expected[key], key);

    for (const value of malformed) {
      const invalid = { ...expected, [key]: { ...expected[key], [id]: value } };
      assert.throws(() => validateIstanbulFileCoverage(file, invalid, expected), {
        message: 'Invalid counter: ' + file + '.' + key + '.' + id,
      });
    }
  }
});

test('Istanbul validator rejects malformed, sparse branch arm counters', () => {
  const branchId = firstKey(expected.branchMap, 'branch');

  for (const value of malformed) {
    const coverage = { ...expected, b: { ...expected.b, [branchId]: [value, 0] } };
    assert.throws(() => validateIstanbulFileCoverage(file, coverage, expected), /Invalid counter: .*\.b\./u);
  }

  const sparse = freshCoverage();
  const arms = [1, 0];
  assert.equal(Reflect.deleteProperty(arms, '0'), true);
  sparse.b[branchId] = arms;
  assert.throws(() => validateIstanbulFileCoverage(file, sparse, expected), /Invalid counter: .*\.b\./u);
});
