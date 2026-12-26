import assert from 'node:assert/strict';
import { chunk, firstChunk, storage } from './release-github-publication-read.ts';

function ranged(reply: Parameters<typeof storage>[1]) {
  return storage('range?signature=secret', reply, 'secret-token');
}

export async function later200() {
  let storageCalls = 0;

  const client = ranged(() =>
    ++storageCalls === 1 ? firstChunk() : new Response(Buffer.from('fallback'), { status: 200 }),
  );

  await assert.rejects(() => client.download(46));
  assert.equal(storageCalls, 2);
}

export async function deadline() {
  const signals: AbortSignal[] = [];
  await withTimer(async (controller, durations) => {
    let storageCalls = 0;

    const client = ranged((init) => {
      storageCalls++;
      assert.ok(init?.signal instanceof AbortSignal);
      signals.push(init.signal);

      if (storageCalls === 1) return firstChunk();
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });

    await assert.rejects(() => client.download(47));
    assert.equal(storageCalls, 2);
    assert.equal(durations.length, 2);
    assert.deepEqual(durations, [300000, 300000]);
    assert.equal(signals[0]?.aborted, true);
    assert.equal(signals[1], signals[0]);
  });
}

async function withTimer(check: (timer: AbortController, durations: number[]) => Promise<void>) {
  const controller = new AbortController();
  const original = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  const durations: number[] = [];
  Object.defineProperty(AbortSignal, 'timeout', {
    configurable: true,
    writable: true,
    value: (ms: number) => {
      durations.push(ms);

      return durations.length === 1 ? new AbortController().signal : controller.signal;
    },
  });

  try {
    await check(controller, durations);
  } finally {
    if (original) Object.defineProperty(AbortSignal, 'timeout', original);
    else Reflect.deleteProperty(AbortSignal, 'timeout');
  }
}

export async function oversize() {
  const cases = [
    { contentRange: 'bytes 0-2097151/268435457', encoding: null, body: Buffer.alloc(0) },
    { contentRange: 'bytes 0-2097151/2097152', encoding: 'gzip', body: Buffer.alloc(0) },
    { contentRange: 'bytes 0-2097151/2097152', encoding: null, body: Buffer.alloc(2 * 1024 * 1024 - 1) },
  ];

  for (const [index, entry] of cases.entries()) {
    let storageCalls = 0;

    const client = ranged(() => {
      storageCalls++;

      const responseHeaders = { 'content-range': entry.contentRange };

      if (entry.encoding !== null) Object.assign(responseHeaders, { 'content-encoding': entry.encoding });

      return new Response(entry.body, {
        status: 206,
        headers: responseHeaders,
      });
    });

    await assert.rejects(() => client.download(48 + index));
    assert.equal(storageCalls, 1);
  }
}

export async function abort() {
  const signals: AbortSignal[] = [];

  const client = storage('rejected', (init) => {
    assert.ok(init?.signal instanceof AbortSignal);
    signals.push(init.signal);

    return new Response(Buffer.from('untrusted'), { status: 206 });
  });

  await assert.rejects(() => client.download(50), /release asset range missing/);
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, true);
}

export async function consume() {
  const signals: AbortSignal[] = [];
  let pulls = 0;

  const client = storage('full-body', (init) => {
    assert.ok(init?.signal instanceof AbortSignal);
    signals.push(init.signal);

    return new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          assert.equal(signals[0]?.aborted, false);
          pulls++;
          controller.enqueue(Buffer.from(pulls === 1 ? 'first' : 'last'));

          if (pulls === 2) controller.close();
        },
      }),
    );
  });

  assert.deepEqual(await client.download(51), Buffer.from('firstlast'));
  assert.equal(pulls, 2);
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, true);
}

export async function bodyAbort() {
  const reason = new DOMException('body deadline', 'TimeoutError');
  let storageCalls = 0;
  let pulls = 0;
  await withTimer(async (timer, durations) => {
    const client = storage('body-abort', (init) => {
      storageCalls++;
      assert.ok(init?.signal instanceof AbortSignal);
      const signal = init.signal;

      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          },
          pull(controller) {
            pulls++;

            if (pulls === 1) controller.enqueue(Buffer.from('a'));
            else timer.abort(reason);
          },
        }),
        { status: 206, headers: { 'content-range': 'bytes 0-2/3' } },
      );
    });

    await assert.rejects(
      () => client.download(52),
      (error) => error === reason,
    );
    assert.equal(durations.length, 2);
    assert.equal(storageCalls, 1);
    assert.equal(pulls, 2);
  });
}

export async function later() {
  const first = Buffer.alloc(2 * 1024 * 1024);

  for (const contentRange of [
    'bytes 2097152-2097153/2097154',
    'bytes 2097151-2097154/2097155',
    'bytes 2097152-2097153/2097155',
  ]) {
    let storageCalls = 0;

    const client = storage('later-proof', () => {
      storageCalls++;

      return storageCalls === 1
        ? new Response(first, { status: 206, headers: { 'content-range': 'bytes 0-2097151/2097155' } })
        : new Response(Buffer.from('abc'), { status: 206, headers: { 'content-range': contentRange } });
    });

    await assert.rejects(() => client.download(53), /release asset range (total changed|offset rejected)/);
    assert.equal(storageCalls, 2);
  }
}

export async function concurrency() {
  const partSize = 2 * 1024 * 1024;
  const total = 9 * partSize + 3;

  const expected = Buffer.concat([
    ...Array.from({ length: 9 }, (_, index) => Buffer.alloc(partSize, index)),
    Buffer.from('end'),
  ]);

  const requested: number[] = [];
  const completed: number[] = [];
  let active = 0;
  let peak = 0;

  const client = storage('parallel', async (init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.has('authorization'), false);
    const requestedRange = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range') ?? '');
    assert.ok(requestedRange);
    const start = Number(requestedRange[1]);
    const end = Number(requestedRange[2]);
    const part = start / partSize;
    assert.equal(end, Math.min(start + partSize, total) - 1);
    requested.push(part);
    peak = Math.max(peak, ++active);

    if (part > 0 && part < 8) await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    completed.push(part);

    return new Response(expected.subarray(start, end + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${end}/${total}` },
    });
  });

  assert.ok((await client.download(54)).equals(expected));
  assert.deepEqual(
    requested,
    Array.from({ length: 10 }, (_, index) => index),
  );
  assert.equal(peak, 8);
  assert.equal(active, 0);
  assert.ok(completed.indexOf(8) < completed.indexOf(1));
}

export async function cancel() {
  const signals: AbortSignal[] = [];
  let siblingClosed = false;

  const client = storage('cancel-batch', async (init) => {
    assert.ok(init?.signal instanceof AbortSignal);
    const signal = init.signal;
    signals.push(signal);

    if (signals.length === 1) return chunk(Buffer.alloc(2 * 1024 * 1024), 'bytes 0-2097151/4194305');

    if (signals.length === 2) return new Response(null, { status: 200 });

    try {
      await new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    } finally {
      await Bun.sleep(1);
      siblingClosed = true;
    }

    throw Error('unexpected sibling completion');
  });

  await assert.rejects(() => client.download(55), /release asset range status rejected/);
  assert.equal(signals.length, 3);
  assert.ok(signals.every((signal) => signal === signals[0] && signal.aborted));
  assert.ok(siblingClosed);
}
