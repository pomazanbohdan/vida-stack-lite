import { expect, test } from 'bun:test';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isRecord } from '../src/contracts/forward-controller-values.js';
import { withTargetCriticalSection } from '../src/config/target-critical-section.js';

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

test('same-key operations finish in FIFO order despite inverted durations', async () => {
  const completionOrder: number[] = [];
  let active = 0;
  let peakActive = 0;
  const operations: Promise<void>[] = [];

  for (let position = 0; position < 12; position += 1) {
    operations.push(
      withTargetCriticalSection('single-target', async () => {
        active += 1;
        peakActive = Math.max(peakActive, active);

        try {
          await sleep((12 - position) * 4);
          completionOrder.push(position);
        } finally {
          active -= 1;
        }
      }),
    );
  }

  await Promise.all(operations);

  expect(completionOrder).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect(peakActive).toBe(1);
});

test('distinct keys run concurrently while one key stays serialized', async () => {
  const entered: string[] = [];
  let active = 0;
  let peakActive = 0;

  const track = async (label: string, durationMs: number): Promise<void> => {
    entered.push(label);
    active += 1;
    peakActive = Math.max(peakActive, active);

    try {
      await sleep(durationMs);
    } finally {
      active -= 1;
    }
  };

  const parallel = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'].map((key) =>
    withTargetCriticalSection(key, () => track(key, 6)),
  );

  const serial = [0, 1, 2].map((position) =>
    withTargetCriticalSection('serial', () => track('serial:' + String(position), 2)),
  );

  await Promise.all([...parallel, ...serial]);

  expect(peakActive).toBeGreaterThan(1);
  expect(entered.filter((entry) => entry.startsWith('serial:'))).toEqual(['serial:0', 'serial:1', 'serial:2']);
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

  let rejectedWith: Error | undefined = undefined;

  try {
    await first;
  } catch (error) {
    rejectedWith = error instanceof Error ? error : undefined;
  }

  expect(rejectedWith).toBe(marker);
  expect(await second).toBe('second-result');
  expect(await third).toBe('third-result');
  expect(order).toEqual(['first', 'second', 'third']);
});

test('O_EXCL backstop still decides concurrent exclusive creates queued on one target', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vida-async-g1-excl-'));
  const target = path.join(directory, 'custody-target');

  try {
    const queued = await Promise.all(
      Array.from({ length: 24 }, () =>
        withTargetCriticalSection(target, async () => {
          try {
            const handle = await open(target, 'wx');
            await handle.writeFile('custody');
            await handle.close();

            return 'created' as const;
          } catch (error) {
            if (isRecord(error) && error.code === 'EEXIST') return 'denied' as const;

            throw error;
          }
        }),
      ),
    );

    expect(queued.filter((outcome) => outcome === 'created')).toHaveLength(1);
    expect(queued.filter((outcome) => outcome === 'denied')).toHaveLength(23);

    const raw = await Promise.all(
      Array.from({ length: 24 }, async () => {
        try {
          const handle = await open(path.join(directory, 'raw-custody-target'), 'wx');
          await handle.close();

          return 'created' as const;
        } catch (error) {
          return isRecord(error) && error.code === 'EEXIST' ? ('denied' as const) : ('unknown' as const);
        }
      }),
    );

    expect(raw.filter((outcome) => outcome === 'created')).toHaveLength(1);
    expect(raw.filter((outcome) => outcome === 'denied')).toHaveLength(23);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
