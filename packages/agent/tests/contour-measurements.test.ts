import { expect, test } from 'bun:test';
import { focusedMeasurements } from '../tooling/contour-progress.ts';

test('focused counts cannot trade missing hits between files or misstate entry risk', () => {
  const full = { total: 1, covered: 1 };
  const missed = { total: 1, covered: 0 };
  const coverage = { functions: full, lines: full, statements: full, branches: full };
  const hit = { identity: 'hit', complexity: 3, coverage: 1, crap: 3 };
  const miss = { identity: 'miss', complexity: 3, coverage: 0, crap: 12 };
  const a = { coverage, functions: [hit] };
  const b = { coverage: { ...coverage, functions: missed }, functions: [miss] };
  const both = { total: 2, covered: 2 };
  expect(focusedMeasurements([a, b])).toEqual({
    coverage: { functions: { total: 2, covered: 1 }, lines: both, statements: both, branches: both },
    functions: [hit, miss],
  });
  expect(() => focusedMeasurements([a, a])).toThrow('Duplicate coverage function identity');
  expect(() => focusedMeasurements([{ ...a, functions: [{ ...hit, coverage: 0.5 }] }])).toThrow(
    'Invalid binary function coverage',
  );
  expect(() =>
    focusedMeasurements([
      { ...a, functions: [miss] },
      { ...b, functions: [hit] },
    ]),
  ).toThrow('inventory');
  expect(() => focusedMeasurements([{ ...b, functions: [{ ...miss, crap: 3 }] }])).toThrow('CRAP');

  for (const covered of [2, 0.5, -1]) {
    expect(() => focusedMeasurements([{ ...a, coverage: { ...coverage, lines: { total: 1, covered } } }])).toThrow(
      covered < 0 ? 'Invalid contour number' : 'Invalid file coverage counter: lines',
    );
  }
});
