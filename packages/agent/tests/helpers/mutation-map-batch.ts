import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { collectNativeMutationBatch } from '../../tooling/mutation-batch-pilot.ts';
import { CampaignResourceError } from '../../tooling/contour-campaign.ts';

// Controlled collector observations qualify bookkeeping only, never mutation kills.

function pair() {
  return { identities: ['a', 'b'], local_ids: ['1', '2'] };
}

export async function storage() {
  const calls: string[] = [];
  const progress: number[] = [];

  const result = await collectNativeMutationBatch(
    pair(),
    () => 1000,
    async (id) => {
      calls.push(id);

      if (id === '2') throw new CampaignResourceError('/owned', '2147033088');

      return { status: 'killed' };
    },
    (_row, completed) => {
      progress.push(completed);
    },
  );

  expect(calls).toEqual(['1', '2']);
  expect(progress).toEqual([1]);
  expect(result.results).toEqual([{ identity: 'a', local_id: '1', status: 'killed' }]);
  expect(result.resourceBlocked).toEqual({ observed_path: '/owned', available_bytes: '2147033088' });
  expect(result.budgetExhausted).toBe(false);
  expect(result.failure).toBeUndefined();
}

function expectExhausted(result: Awaited<ReturnType<typeof collectNativeMutationBatch>>) {
  expect(result.results).toEqual([{ identity: 'a', local_id: '1', status: 'survived' }]);
  expect(result.budgetExhausted).toBe(true);
  expect(result.resourceBlocked).toBeUndefined();
  expect(result.failure).toBeUndefined();
}

export async function exhausted() {
  let checks = 0;
  const calls: string[] = [];

  const result = await collectNativeMutationBatch(
    pair(),
    () => {
      if (++checks === 2) throw new Error('budget spent');

      return 1000;
    },
    async (id) => {
      calls.push(id);

      return { status: 'passed' };
    },
    () => undefined,
  );

  expect(calls).toEqual(['1']);
  expectExhausted(result);
}

export async function truncated() {
  const calls: Array<{ id: string; allowance: number }> = [];
  const minimumAllowance = 20_000;

  const result = await collectNativeMutationBatch(
    pair(),
    () => (calls.length === 0 ? minimumAllowance : minimumAllowance - 1),
    async (id, allowance) => {
      calls.push({ id, allowance });

      return { status: 'passed' };
    },
    () => undefined,
    minimumAllowance,
  );

  expect(calls).toEqual([{ id: '1', allowance: minimumAllowance }]);
  expectExhausted(result);
}

export async function minimum() {
  let calls = 0;

  const invoke = async () => {
    calls++;

    return { status: 'passed' as const };
  };

  for (const invalid of [0, -1, 1.5, Infinity, NaN])
    await expectRejection(
      collectNativeMutationBatch(
        { identities: ['a'], local_ids: ['1'] },
        () => 10_000,
        invoke,
        () => undefined,
        invalid,
      ),
      'minimum allowance is invalid',
    );

  const result = await collectNativeMutationBatch(
    { identities: ['a'], local_ids: ['1'] },
    () => 9_999,
    invoke,
    () => undefined,
    10_000,
  );

  expect(calls).toBe(0);
  expect(result.results).toEqual([]);
  expect(result.budgetExhausted).toBe(true);
  expect(result.failure).toBeUndefined();
}

export async function throwUndefined() {
  const result = await collectNativeMutationBatch(
    pair(),
    () => 1000,
    async (id) => {
      if (id === '2') throw undefined;

      return { status: 'passed' };
    },
    () => undefined,
  );

  expect(result.results).toEqual([{ identity: 'a', local_id: '1', status: 'survived' }]);
  expect(result.failure).toEqual({ error: undefined });
  expect(result.resourceBlocked).toBeUndefined();
  expect(result.budgetExhausted).toBe(false);
}

export async function publication() {
  const error = new Error('progress capture failed');
  let calls = 0;

  const result = await collectNativeMutationBatch(
    pair(),
    () => 1000,
    async () => {
      calls++;

      return { status: 'killed' };
    },
    () => {
      throw error;
    },
  );

  expect(calls).toBe(1);
  expect(result.results).toEqual([{ identity: 'a', local_id: '1', status: 'killed' }]);
  expect(result.failure?.error).toBe(error);
}

export async function unknownOutcome() {
  const calls: string[] = [];

  const result = await collectNativeMutationBatch(
    { identities: ['a', 'b', 'c'], local_ids: ['1', '2', '3'] },
    () => 1000,
    async (id) => {
      calls.push(id);

      return id === '2' ? { status: 'unknown', reason: 'runtime error' } : { status: 'passed' };
    },
    () => undefined,
  );

  expect(calls).toEqual(['1', '2']);
  expect(result.results).toEqual([
    { identity: 'a', local_id: '1', status: 'survived' },
    { identity: 'b', local_id: '2', status: 'unknown', reason: 'runtime error' },
  ]);
  expect(result.failure).toBeUndefined();
  expect(result.budgetExhausted).toBe(false);
}

export async function brokenIdentity() {
  let calls = 0;
  await expectRejection(
    collectNativeMutationBatch(
      { identities: ['a'], local_ids: ['1', '2'] },
      () => 1000,
      async () => {
        calls++;

        return { status: 'passed' };
      },
      () => undefined,
    ),
    'identity pairing',
  );
  expect(calls).toBe(0);
}
