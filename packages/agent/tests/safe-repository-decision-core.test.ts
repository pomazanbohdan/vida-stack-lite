import { expect, test } from 'bun:test';
import { exceedsBoundedByteBudget, isStaleLockAge } from '../src/config/safe-repository-decision-core.js';

test('lock staleness uses the inclusive elapsed-age threshold', () => {
  const now = 31_000;

  for (const [mtime, stale] of [
    [999, true],
    [1000, true],
    [1001, false],
    [now, false],
    [40000, false],
  ] as const)
    expect(isStaleLockAge(mtime, now, 30_000)).toBe(stale);
  expect(isStaleLockAge(now, now, 0)).toBe(true);
});

test('the bounded byte budget denies only totals above the limit', () => {
  const limit = 8 * 1024 * 1024;

  for (const total of [0, limit - 1, limit]) expect(exceedsBoundedByteBudget(total, limit)).toBe(false);
  expect(exceedsBoundedByteBudget(limit + 1, limit)).toBe(true);
  expect(exceedsBoundedByteBudget(-1, 0)).toBe(false);
  expect(exceedsBoundedByteBudget(1, 0)).toBe(true);
});
