import { expect, test } from 'bun:test';
import { completeOwnedCleanup, withOwnedHandle } from '../tooling/owned-cleanup-completion.js';
import { rejectionReason } from './helpers/expect-rejection.ts';

function cleanupFailure(action: () => void) {
  try {
    action();
  } catch (error) {
    if (!(error instanceof AggregateError)) throw error;
    expect(error.message).toContain('unresolved owned staging cleanup');

    const errors: readonly unknown[] = error.errors;

    return errors;
  }

  throw new Error('Expected cleanup failure');
}

test('closes an owned handle once and preserves the result or both failures in order', async () => {
  const readError = new Error('read failed');
  const closeError = new Error('close failed');
  let closed = 0;

  const handle = {
    async close() {
      closed++;
    },
  };

  const broken = {
    async close() {
      closed++;
      throw closeError;
    },
  };

  const read = () => Promise.reject(readError);

  expect(await withOwnedHandle(handle, () => Promise.resolve(42))).toBe(42);
  expect(closed).toBe(1);
  expect(await rejectionReason(withOwnedHandle(handle, read))).toBe(readError);
  expect(closed).toBe(2);
  expect(await rejectionReason(withOwnedHandle(broken, () => Promise.resolve(42)))).toBe(closeError);
  expect(closed).toBe(3);

  for (const failure of [readError, undefined]) {
    const error = await rejectionReason(withOwnedHandle(broken, () => Promise.reject(failure)));

    expect(error).toBeInstanceOf(AggregateError);

    if (!(error instanceof AggregateError)) throw error;
    expect(error.cause).toBe(failure);
    expect(error.errors).toHaveLength(2);
    expect(error.errors[0]).toBe(failure);
    expect(error.errors[1]).toBe(closeError);
  }

  expect(closed).toBe(5);
});

test('preserves the primary failure and attempts every cleanup when custody is uncertain', () => {
  const primary = new Error('publication verification failed');
  const secondary = new Error('descriptor close failed');
  const calls: string[] = [];

  const failures = cleanupFailure(() =>
    completeOwnedCleanup(
      [
        () => {
          calls.push('publication');

          return 'identity-mismatch';
        },
        () => {
          calls.push('workspace');
          throw secondary;
        },
      ],
      { error: primary },
    ),
  );

  expect(failures).toHaveLength(3);
  expect(failures[0]).toBe(primary);
  expect(failures[1]).toEqual(new Error('Owned staging cleanup did not complete: identity-mismatch'));
  expect(failures[2]).toBe(secondary);
  expect(calls).toEqual(['publication', 'workspace']);
});

test('rejects indeterminate and failed cleanup even after an otherwise successful operation', () => {
  expect(() => completeOwnedCleanup([() => 'indeterminate'])).toThrow(/unresolved owned staging cleanup/u);
  expect(() => completeOwnedCleanup([() => 'cleanup-failed'])).toThrow(/unresolved owned staging cleanup/u);
  expect(() => completeOwnedCleanup([() => 'removed', () => 'missing', () => undefined])).not.toThrow();
});

test('retains thrown undefined with close and diagnostic failures while attempting both', () => {
  const close = new Error('ledger close failed');
  const diagnostic = new Error('diagnostic retention failed');
  const calls: string[] = [];

  const failures = cleanupFailure(() =>
    completeOwnedCleanup(
      [
        () => {
          calls.push('close');
          throw close;
        },
        () => {
          calls.push('diagnostic');
          throw diagnostic;
        },
      ],
      { error: undefined },
    ),
  );

  expect(failures).toHaveLength(3);
  expect(failures[0]).toBeUndefined();
  expect(failures[1]).toBe(close);
  expect(failures[2]).toBe(diagnostic);
  expect(calls).toEqual(['close', 'diagnostic']);
});
