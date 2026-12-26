import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'bun:test';
import { createLocalWorkItemFixture, withLocalWorkItemFixtureCase } from './helpers/local-work-item-fixture.js';

interface MarkedFixture {
  readonly root: string;
  readonly markerPath: string;
}

// Filesystem backing: UNKNOWN; these checks establish current OS-temp bytes only.
const markerBytes = Buffer.from('task2-fixture-custody/v1 owned marker');

async function createMarkedFixture(): Promise<MarkedFixture> {
  const { root } = await createLocalWorkItemFixture();
  const markerPath = path.join(root, 'task2-custody.marker');
  await writeFile(markerPath, markerBytes, { flag: 'wx' });

  return { root, markerPath };
}

async function assertRetained(fixture: MarkedFixture): Promise<void> {
  expect((await stat(fixture.root)).isDirectory()).toBe(true);
  expect(await readFile(fixture.markerPath)).toEqual(markerBytes);
}

async function runWithOutcome<TResult>(outcome: TResult): Promise<TResult> {
  let fixture!: MarkedFixture;

  const actual = await withLocalWorkItemFixtureCase(async () => {
    fixture = await createMarkedFixture();

    return outcome;
  });

  await assertRetained(fixture);

  return actual;
}

async function captureThrown<T>(
  operation: () => Promise<T>,
): Promise<{ readonly didThrow: boolean; readonly error: unknown }> {
  try {
    await operation();

    return { didThrow: false, error: undefined };
  } catch (error) {
    return { didThrow: true, error };
  }
}

function controlledClock(values: readonly number[]) {
  let index = 0;

  return {
    now: () => {
      const value = values[Math.min(index, values.length - 1)]!;
      index += 1;

      return value;
    },
    calls: () => index,
  };
}

test('retains the actual root after a successful body', async () => {
  expect(await runWithOutcome({ status: 'success' })).toEqual({ status: 'success' });
});

test('retains false and expected non-applied body outcomes', async () => {
  const outcomes = [
    false,
    { status: 'rejected', reason: 'expected' },
    { status: 'busy' },
    { status: 'needs_reconciliation' },
  ] as const;

  for (const outcome of outcomes) expect(await runWithOutcome(outcome)).toEqual(outcome);
});

test('preserves thrown error identity and thrown undefined while retaining roots', async () => {
  for (const sentinel of [new Error('owned body failure'), undefined]) {
    let fixture!: MarkedFixture;

    const result = await captureThrown(() =>
      withLocalWorkItemFixtureCase(async () => {
        fixture = await createMarkedFixture();
        throw sentinel;
      }),
    );

    expect(result.didThrow).toBe(true);
    expect(result.error).toBe(sentinel);
    await assertRetained(fixture);
  }
});

async function checkDeadline(bodyEnd: number, bodyResult: string) {
  const clock = controlledClock([0, bodyEnd, 5000]);
  let fixture!: MarkedFixture;

  const result = await captureThrown(() =>
    withLocalWorkItemFixtureCase(
      async () => {
        fixture = await createMarkedFixture();

        return bodyResult;
      },
      { monotonic_now: clock.now },
    ),
  );

  expect(result.didThrow).toBe(true);
  expect(result.error).toBeInstanceOf(Error);

  if (!(result.error instanceof Error)) throw result.error;
  expect(result.error.message).toContain('exceeded its monotonic deadline');
  expect(clock.calls()).toBe(3);
  await assertRetained(fixture);
}

test('a body at its deadline cannot qualify success', async () => {
  await checkDeadline(5000, 'late body result');
});

test('checks the same deadline after owned cleanup completes', async () => {
  await checkDeadline(4999, 'body completed before deadline');
});

test('keeps an unsettled case active until its body settles', async () => {
  const bodyGate = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  let fixture: MarkedFixture | undefined;

  const first = withLocalWorkItemFixtureCase(async () => {
    try {
      fixture = await createMarkedFixture();
    } finally {
      ready.resolve();
    }

    await bodyGate.promise;

    return 'settled';
  });

  const firstOutcome = Promise.allSettled([first]);

  await ready.promise;
  const overlap = await captureThrown(() => withLocalWorkItemFixtureCase(async () => 'overlap must not run'));
  bodyGate.resolve();

  expect(overlap.didThrow).toBe(true);
  expect(overlap.error).toBeInstanceOf(Error);

  if (!(overlap.error instanceof Error)) throw overlap.error;
  expect(overlap.error.message).toContain('cannot overlap');
  expect(await firstOutcome).toEqual([{ status: 'fulfilled', value: 'settled' }]);
  expect(fixture).toBeDefined();
  await assertRetained(fixture!);
});
