import assert from 'node:assert/strict';
import { createPublishedReleaseReadClient } from '../../../../tooling/agent/release-ci-publisher.ts';
import { isFunctionValue, isStringValue, isUndefinedValue } from '../../src/contracts/predicate-primitives.ts';
import { callWithUntrustedArguments } from './untrusted-call.ts';

export function storage(
  path: string,
  reply: (init: RequestInit | undefined, url: string) => Response | Promise<Response>,
  token = 'token',
  onApi?: (init: RequestInit | undefined) => void,
) {
  return createPublishedReleaseReadClient(token, async (input, init) => {
    const url = isStringValue(input) ? input : input instanceof URL ? input.href : input.url;

    if (!url.startsWith('https://api.github.com/')) return reply(init, url);
    onApi?.(init);

    return new Response(null, {
      status: 302,
      headers: { location: 'https://release-assets.githubusercontent.com/' + path },
    });
  });
}

export function chunk(body: Buffer<ArrayBuffer> | string, range: string) {
  return new Response(body, { status: 206, headers: { 'content-range': range } });
}

export function firstChunk() {
  return chunk(Buffer.alloc(2 * 1024 * 1024), 'bytes 0-2097151/2097153');
}

async function single(path: string, id: number, reply: () => Response, expected?: Buffer | RegExp, token = 'token') {
  let calls = 0;

  const client = storage(
    path,
    () => {
      calls++;

      return reply();
    },
    token,
  );

  if (expected instanceof RegExp) await assert.rejects(() => client.download(id), expected);
  else if (expected) assert.deepEqual(await client.download(id), expected);
  else await assert.rejects(() => client.download(id));
  assert.equal(calls, 1);
}

export async function readOnly() {
  let calls = 0;

  const api = createPublishedReleaseReadClient('token', async () => {
    calls++;
    throw new Error('unexpected fetch');
  });

  assert.ok(isFunctionValue(api.json));
  const json = api.json.bind(api);

  for (const [method, suffix] of [
    ['POST', '/releases'],
    ['PATCH', '/releases/1'],
  ]) {
    await assert.rejects(() => {
      const result = callWithUntrustedArguments(json, [method, suffix, {}]);
      assert.ok(result instanceof Promise);

      return result;
    });
  }

  assert.ok(isUndefinedValue('upload' in api ? api.upload : undefined));
  assert.equal(calls, 0);
}

export async function ranges() {
  const storageUrl = 'https://release-assets.githubusercontent.com/download?signature=secret';
  const data = Buffer.alloc(2 * 1024 * 1024 + 3, 0x5a);
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

  const api = createPublishedReleaseReadClient('secret-token', async (input, init) => {
    const url = isStringValue(input) ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });

    if (url === 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/releases/assets/42')
      return new Response(null, { status: 302, headers: { location: storageUrl } });
    const range = new Headers(init?.headers).get('range');

    if (range === 'bytes=0-2097151') return chunk(data.subarray(0, 2 * 1024 * 1024), 'bytes 0-2097151/' + data.length);

    if (range === 'bytes=2097152-2097154')
      return chunk(data.subarray(2 * 1024 * 1024), `bytes 2097152-${data.length - 1}/${data.length}`);
    throw new Error(`unexpected range ${range}`);
  });

  assert.deepEqual(await api.download(42), data);
  assert.equal(calls.length, 3);
  assert.equal(calls[1]?.url, storageUrl);
  assert.equal(calls[2]?.url, storageUrl);
  assert.equal(new Headers(calls[0]?.init?.headers).get('authorization'), 'Bearer secret-token');

  for (const call of calls.slice(1)) {
    assert.equal(new Headers(call.init?.headers).get('authorization'), null);
    assert.equal(call.init?.redirect, 'error');
    assert.equal(call.init?.signal, calls[1]?.init?.signal);
  }
}

export async function bodies() {
  const direct = Buffer.from('direct-api-body');
  let directCalls = 0;

  const directClient = createPublishedReleaseReadClient('secret-token', async () => {
    directCalls++;

    return new Response(direct, { status: 200 });
  });

  assert.deepEqual(await directClient.download(43), direct);
  assert.equal(directCalls, 1);

  const stored = Buffer.from('storage-full-body');
  let calls = 0;

  const client = storage(
    'full?signature=secret',
    (init) => {
      calls++;
      assert.equal(new Headers(init?.headers).get('range'), 'bytes=0-2097151');

      return new Response(stored, { status: 200 });
    },
    'secret-token',
    () => {
      calls++;
    },
  );

  assert.deepEqual(await client.download(44), stored);
  assert.equal(calls, 2);
}

export async function complete() {
  const data = Buffer.from('complete');
  let storageCalls = 0;

  const client = storage(
    'one?signature=secret',
    (init) => {
      storageCalls++;
      assert.equal(new Headers(init?.headers).get('range'), 'bytes=0-2097151');

      return chunk(data, `bytes 0-${data.length - 1}/${data.length}`);
    },
    'secret-token',
    (init) => assert.equal(init?.redirect, 'manual'),
  );

  assert.deepEqual(await client.download(49), data);
  assert.equal(storageCalls, 1);
}

export async function boundary(total: number) {
  const chunkSize = 2 * 1024 * 1024;
  const data = Buffer.alloc(total, 0x35);
  data[total - 1] = 0x7a;
  const ranges: string[] = [];

  const client = storage('boundary', (init) => {
    const start = ranges.length * chunkSize;
    const end = Math.min(start + chunkSize, total);
    const requested = new Headers(init?.headers).get('range');
    assert.equal(requested, `bytes=${start}-${start === 0 ? chunkSize - 1 : end - 1}`);
    assert.ok(requested);
    ranges.push(requested);

    return new Response(data.subarray(start, end), {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${end - 1}/${total}`, 'content-length': String(end - start) },
    });
  });

  assert.deepEqual(await client.download(60), data);
  assert.equal(ranges.length, Math.ceil(total / chunkSize));
}

export async function empty(mode: string) {
  const storage = mode === 'storage';
  let calls = 0;

  const client = createPublishedReleaseReadClient('token', async (_input, init) => {
    calls++;

    if (storage && calls === 1)
      return new Response(null, {
        status: 302,
        headers: { location: 'https://release-assets.githubusercontent.com/empty' },
      });

    if (storage) assert.equal(new Headers(init?.headers).get('authorization'), null);

    return new Response(Buffer.alloc(0), { status: 200 });
  });

  assert.deepEqual(await client.download(61), Buffer.alloc(0));
  assert.equal(calls, storage ? 2 : 1);
}

export async function rangeFailure(_label: string | null, contentRange: string | null) {
  const headers = contentRange === null ? new Headers() : { 'content-range': contentRange };

  return single(
    'range?signature=secret',
    45,
    () => new Response(Buffer.from('abcd'), { status: 206, headers }),
    undefined,
    'secret-token',
  );
}

export async function lengthFailure(_label: string, body: string, contentLength: string) {
  const headers = { 'content-range': 'bytes 0-3/4', 'content-length': contentLength };

  return single(
    'length',
    62,
    () => new Response(body, { status: 206, headers }),
    /response exceeds size limit|release asset range length invalid/,
  );
}

export async function status(phase: string, status: number) {
  const later = phase === 'later';
  let storageCalls = 0;

  const client = storage('status', (init, url) => {
    storageCalls++;
    assert.equal(url, 'https://release-assets.githubusercontent.com/status');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), null);

    if (later && storageCalls === 1) return firstChunk();

    return new Response(null, { status, headers: { location: 'https://foreign.invalid/denied' } });
  });

  await assert.rejects(() => client.download(63), /release asset range status rejected/);
  assert.equal(storageCalls, later ? 2 : 1);
}

export async function location(location: string | null) {
  let calls = 0;

  const client = createPublishedReleaseReadClient('token', async (input) => {
    calls++;
    const url = isStringValue(input) ? input : input instanceof URL ? input.href : input.url;
    assert.equal(url, 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/releases/assets/64');

    return new Response(null, { status: 302, headers: location === null ? {} : { location } });
  });

  await assert.rejects(() => client.download(64), /artifact redirect/);
  assert.equal(calls, 1);
}

export async function encoding(encoding: string) {
  const headers = { 'content-range': 'bytes 0-3/4', 'content-length': '4', 'content-encoding': encoding };

  return single('identity', 65, () => new Response('abcd', { status: 206, headers }), Buffer.from('abcd'));
}

export async function invalidId() {
  let calls = 0;

  const client = createPublishedReleaseReadClient('secret-token', async () => {
    calls++;

    return new Response(null, { status: 200 });
  });

  await assert.rejects(() => client.download(Number.MAX_SAFE_INTEGER + 1));
  await assert.rejects(() => client.download(0));
  assert.equal(calls, 0);
}
