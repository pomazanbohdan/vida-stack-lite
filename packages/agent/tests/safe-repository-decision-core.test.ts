import { expect, test } from 'bun:test';
import { exceedsBoundedByteBudget, isStaleLockAge } from '../src/config/safe-repository-decision-core.js';

test('lock staleness uses the inclusive elapsed-age threshold', () => {
  expect(isStaleLockAge(1_000, 31_000, 30_000)).toBe(true);
  expect(isStaleLockAge(1_001, 31_000, 30_000)).toBe(false);
  expect(isStaleLockAge(31_000, 31_000, 30_000)).toBe(false);
  expect(isStaleLockAge(40_000, 31_000, 30_000)).toBe(false);
});

test('the bounded byte budget denies only totals above the limit', () => {
  expect(exceedsBoundedByteBudget(0, 8 * 1024 * 1024)).toBe(false);
  expect(exceedsBoundedByteBudget(8 * 1024 * 1024, 8 * 1024 * 1024)).toBe(false);
  expect(exceedsBoundedByteBudget(8 * 1024 * 1024 + 1, 8 * 1024 * 1024)).toBe(true);
  expect(exceedsBoundedByteBudget(-1, 0)).toBe(false);
});
