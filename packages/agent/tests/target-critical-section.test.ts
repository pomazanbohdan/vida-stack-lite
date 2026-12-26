import { expect, test } from 'bun:test';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isRecord } from '../src/contracts/forward-controller-values.js';
import { withTargetCriticalSection } from '../src/config/target-critical-section.js';

import { rejectionReason } from './helpers/expect-rejection.ts';

test('same-key operations finish in FIFO order despite inverted durations', async () => {
  const completionOrder: number[] = [];
  let active = 0;
  let peakActive = 0;
  const operations: Promise<void>[] = [];
  const gates = Array.from({ length: 12 }, () => Promise.withResolvers<void>());
  const firstEntered = Promise.withResolvers<void>();

  for (let position = 0; position < 12; position += 1) {
    operations.push(
      withTargetCriticalSection('single-target', async () => {
        active += 1;
        peakActive = Math.max(peakActive, active);

        try {
          if (position === 0) firstEntered.resolve();
          await gates[position]!.promise;
          completionOrder.push(position);
        } finally {
          active -= 1;
        }
      }),
    );
  }

  await firstEntered.promise;

  for (const gate of [...gates].reverse()) gate.resolve();
  await Promise.all(operations);

  expect(completionOrder).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect(peakActive).toBe(1);
});

test('distinct keys run concurrently while one key stays serialized', async () => {
  const entered: string[] = [];
  const keys = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'];
  const release = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();

  const track = async (label: string) => {
    entered.push(label);

    if (entered.length === keys.length + 1) ready.resolve();
    await release.promise;
  };

  const parallel = keys.map((key) => withTargetCriticalSection(key, () => track(key)));

  const serial = [0, 1, 2].map((position) =>
    withTargetCriticalSection('serial', () => track('serial:' + String(position))),
  );

  await ready.promise;
  const concurrent = [...entered];
  release.resolve();
  await Promise.all([...parallel, ...serial]);
  expect(concurrent.sort()).toEqual([...keys, 'serial:0'].sort());
  expect(entered.filter((label) => label.startsWith('serial:'))).toEqual(['serial:0', 'serial:1', 'serial:2']);
  expect(entered).toHaveLength(11);
});

test('rejections propagate unchanged and never poison the key queue', async () => {
  const marker = new Error('denied by design');
  const order: string[] = [];

  const first = withTargetCriticalSection('poison-key', async () => {
    order.push('first');
    throw marker;
  });

  const second = withTargetCriticalSection('poison-key', async () => {
    order.push('second');

    return 'second-result';
  });

  const third = withTargetCriticalSection('poison-key', async () => {
    order.push('third');

    return 'third-result';
  });

  expect(await rejectionReason(first)).toBe(marker);
  expect(await second).toBe('second-result');
  expect(await third).toBe('third-result');
  expect(order).toEqual(['first', 'second', 'third']);
});

test('O_EXCL backstop still decides concurrent exclusive creates queued on one target', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vida-async-g1-excl-'));
  const target = path.join(directory, 'custody-target');

  try {
    async function create(file: string, write: boolean) {
      const handle = await open(file, 'wx').catch((error) => {
        if (isRecord(error) && error.code === 'EEXIST') return null;
        throw error;
      });

      if (!handle) return 'denied';

      try {
        if (write) await handle.writeFile('custody');

        return 'created';
      } finally {
        await handle.close();
      }
    }

    const rawTarget = path.join(directory, 'raw-custody-target');

    for (const run of [
      () => withTargetCriticalSection(target, () => create(target, true)),
      () => create(rawTarget, false),
    ]) {
      const outcomes = await Promise.all(Array.from({ length: 24 }, run));
      expect(outcomes.filter((outcome) => outcome === 'created')).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome === 'denied')).toHaveLength(23);
    }

    expect(await readFile(target, 'utf8')).toBe('custody');
    expect(await readFile(rawTarget)).toHaveLength(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
