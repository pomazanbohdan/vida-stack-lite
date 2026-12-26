import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { writeFixtureFile } from '../tooling/admission-gate-fixture.js';
import {
  type Capture,
  isolated,
  verifyChild,
  withControl,
  readCapture,
  runChild,
} from './helpers/runtime-config-rebind-fixture-child.ts';
import * as lifecycle from './helpers/runtime-config-rebind-lifecycle.ts';
import * as cleanup from './helpers/runtime-config-rebind-cleanup-controls.ts';
import { captureSourceBeforeimages } from './helpers/source-beforeimage-fixture.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

test('source beforeimage fixture reuses one stable read with canonical ordering and receiver', () => {
  const calls: string[] = [];

  const reader: Parameters<typeof captureSourceBeforeimages>[0] = {
    fileExists: () => {
      throw Error('stable capture must not use the fallback existence probe');
    },
    readBytes: () => {
      throw Error('stable capture must not reread bytes');
    },
    readStableBytes(target, label) {
      expect(this).toBe(reader);
      calls.push(`${target}:${label}`);

      return Buffer.from(target);
    },
  };

  const capture = captureSourceBeforeimages(reader, ['b.ts', 'a.ts']);
  expect(calls).toEqual(['a.ts:scoped source stable read', 'b.ts:scoped source stable read']);
  expect(capture.beforeimages).toEqual(
    ['a.ts', 'b.ts'].map((path) => ({ path, bytes_base64: Buffer.from(path).toString('base64') })),
  );
  expect(capture.source.entries.map((entry) => entry.path)).toEqual(['a.ts', 'b.ts']);
});

test('source beforeimage fixture preserves both fallback reads without a serialization reread', () => {
  let reads = 0;
  let probes = 0;

  const reader: Parameters<typeof captureSourceBeforeimages>[0] = {
    fileExists() {
      expect(this).toBe(reader);
      probes++;

      return true;
    },
    readBytes() {
      expect(this).toBe(reader);
      reads++;

      return Buffer.from('same');
    },
  };

  const capture = captureSourceBeforeimages(reader, ['a.ts']);
  expect(reads).toBe(2);
  expect(probes).toBe(2);
  expect(capture.beforeimages).toEqual([{ path: 'a.ts', bytes_base64: Buffer.from('same').toString('base64') }]);
  expect(capture.source.entries[0]?.bytes).toBe(4);
});

test('source beforeimage fixture rejects changed fallback bytes before publication', () => {
  let reads = 0;
  let published = false;
  expect(() => {
    captureSourceBeforeimages(
      { fileExists: () => true, readBytes: () => Buffer.from(++reads === 1 ? 'first' : 'second') },
      ['a.ts'],
    );
    published = true;
  }).toThrow('scoped source changed during snapshot');
  expect(reads).toBe(2);
  expect(published).toBe(false);
});

test('source beforeimage fixture rejects absent stable and fallback entries', () => {
  let probes = 0;

  const readBytes = () => {
    throw Error('absent source must not be read');
  };

  expect(() =>
    captureSourceBeforeimages({ fileExists: () => false, readBytes, readStableBytes: () => null }, ['a.ts']),
  ).toThrow('Source beforeimage capture requires every file.');
  expect(() =>
    captureSourceBeforeimages(
      {
        fileExists: () => {
          probes++;

          return false;
        },
        readBytes,
      },
      ['a.ts'],
    ),
  ).toThrow('Source beforeimage capture requires every file.');
  expect(probes).toBe(2);
});

test('source beforeimage fixture makes independent captures of changed bytes and membership', () => {
  const files = new Map([['a.ts', Buffer.from('before')]]);
  let reads = 0;

  const reader = {
    fileExists: () => true,
    readBytes: () => {
      throw Error('unexpected fallback');
    },
    readStableBytes: (target: string) => {
      reads++;

      return files.get(target) ?? null;
    },
  };

  const first = captureSourceBeforeimages(reader, [...files.keys()]);
  files.set('a.ts', Buffer.from('after'));
  files.set('b.ts', Buffer.from('added'));
  const second = captureSourceBeforeimages(reader, [...files.keys()]);
  expect(reads).toBe(3);
  expect(first.beforeimages).toEqual([{ path: 'a.ts', bytes_base64: Buffer.from('before').toString('base64') }]);
  expect(second.beforeimages).toEqual([
    { path: 'a.ts', bytes_base64: Buffer.from('after').toString('base64') },
    { path: 'b.ts', bytes_base64: Buffer.from('added').toString('base64') },
  ]);
  expect(second.source.digest).not.toBe(first.source.digest);
  expect(first.source.entries.map((entry) => entry.path)).toEqual(['a.ts']);
  expect(second.source.entries.map((entry) => entry.path)).toEqual(['a.ts', 'b.ts']);
});

test('source beforeimage fixture preserves each file when the reader reuses its buffer', () => {
  const shared = Buffer.alloc(6);

  const capture = captureSourceBeforeimages(
    {
      fileExists: () => true,
      readBytes: () => {
        throw Error('unexpected fallback');
      },
      readStableBytes(target) {
        shared.write(target === 'a.ts' ? 'first!' : 'second');

        return shared;
      },
    },
    ['a.ts', 'b.ts'],
  );

  expect(capture.source.entries[0]?.sha256).toBe(new Bun.CryptoHasher('sha256').update('first!').digest('hex'));
  expect(capture.beforeimages).toEqual([
    { path: 'a.ts', bytes_base64: Buffer.from('first!').toString('base64') },
    { path: 'b.ts', bytes_base64: Buffer.from('second').toString('base64') },
  ]);
});

test('source beforeimage fixture preserves canonical path denial before reads', () => {
  const reader = {
    fileExists: () => {
      throw Error('invalid path reached a reader');
    },
    readBytes: () => {
      throw Error('invalid path reached a reader');
    },
  };

  expect(() => captureSourceBeforeimages(reader, ['../a.ts'])).toThrow('scoped source path is not canonical');
  expect(() => captureSourceBeforeimages(reader, ['a.ts', 'a.ts'])).toThrow('scoped source paths contain duplicates');
});

test(
  'continuation helper import defers repository configuration loading until its seed is requested',
  () => isolated('import', lifecycle.lazyImport, (stderr) => expect(stderr).toContain('1 pass')),
  45_000,
);

test(
  'fixture case custody retains elapsed and failed bodies while allowing timely cleanup',
  () =>
    isolated('custody', lifecycle.custody, (stderr, resultPath) => {
      expect(stderr).toContain('6 pass');
      const capture: unknown = JSON.parse(readFileSync(resultPath, 'utf8'));

      if (!Array.isArray(capture) || capture.length !== 5) throw Error('Fixture custody control is incomplete');

      const modes: string[] = [];

      for (const row of capture) {
        if (!isRecord(row) || !isStringValue(row.root) || !isStringValue(row.mode))
          throw Error('Fixture custody control row is invalid');
        modes.push(row.mode);
        expect(row.retained).toBe(row.mode !== 'timely');

        if (row.retained) console.warn(`Retained deadline/failure custody control: ${row.root}`);
      }

      expect(modes.sort((a, b) => a.localeCompare(b))).toEqual([
        'cleanup-expiry',
        'deadline',
        'failure',
        'pending',
        'timely',
      ]);
    }),
  45_000,
);

test(
  'native timed-out fixture body retains its root before asynchronous settlement',
  () =>
    isolated(
      'timeout',
      lifecycle.timeout,
      (stderr, resultPath) => {
        expect(stderr).toContain('timed out after 300ms');
        expect(stderr).toContain('1 fail');
        const capture: unknown = JSON.parse(readFileSync(resultPath, 'utf8'));

        if (!isRecord(capture) || !isStringValue(capture.root))
          throw Error('Native timeout custody control is incomplete');
        expect(capture.rootExists).toBe(true);
        expect(capture.bodySettled).toBe(false);
        expect(stderr).toContain(`Retained fixture with an unresolved operation: ${capture.root}`);
        console.warn(`Retained native timed-out case control: ${capture.root}`);
      },
      1,
    ),
  45_000,
);

test(
  'a shared cached fixture registers cleanup for each no-isolate test file',
  () =>
    withControl('hooks', async (root) => {
      const testDir = path.join(root, 'tests');
      const captureDir = path.join(root, 'captures');

      const makeTest = (id: string): string => `
    import { registerCleanup, state } from '../fixture.ts';
    registerCleanup();
    import { afterAll, test } from 'bun:test';
    import { writeFileSync } from 'node:fs';
    afterAll(() => writeFileSync(new URL('../captures/${id}.json', import.meta.url), JSON.stringify(state)));
    test(${JSON.stringify(`fixture ${id}`)}, () => { state.pending.push(${JSON.stringify(id)}); });
  `;

      const helperSource = `
    import { afterEach } from 'bun:test';
    type SharedState = { pending: string[]; cleaned: string[] };
    const key = Symbol.for('vida.runtime-config-rebind.lifecycle-control');
    const host = globalThis as typeof globalThis & { [key]?: SharedState };
    export const state = host[key] ??= { pending: [], cleaned: [] };
    export function registerCleanup(): void {
      afterEach(() => { state.cleaned.push(...state.pending.splice(0)); });
    }
    process.on('beforeExit', () => process.stdout.write(JSON.stringify(state)));
  `;

      mkdirSync(testDir, { recursive: true });
      mkdirSync(captureDir, { recursive: true });
      writeFixtureFile(root, 'fixture.ts', helperSource);
      writeFixtureFile(testDir, 'a.test.ts', makeTest('a'));
      writeFixtureFile(testDir, 'b.test.ts', makeTest('b'));

      await runChild(root, ['./tests/a.test.ts', './tests/b.test.ts'], { timeoutMs: 15_000 });
      const state = readCapture(path.join(captureDir, 'b.json'));
      expect(Array.isArray(state.pending)).toBe(true);
      expect(Array.isArray(state.cleaned)).toBe(true);

      if (!Array.isArray(state.pending) || !Array.isArray(state.cleaned))
        throw Error('Lifecycle child produced invalid pending or cleaned arrays');
      expect(state.pending).toEqual([]);
      expect(state.cleaned.sort((left, right) => String(left).localeCompare(String(right)))).toEqual(['a', 'b']);
    }),
  45_000,
);

function restored(capture: Capture) {
  expect(capture.runtimeValue).toBeNull();
  expect(capture.previousPath).toBeUndefined();
  expect(capture.baselinePath).toBeTypeOf('string');
  expect(capture.path).toBe(capture.baselinePath);
}

function retained(capture: Capture) {
  expect(capture.rootExists).toBe(true);

  if (!isStringValue(capture.root)) throw Error('Missing retained fixture path');
  expect(existsSync(capture.root)).toBe(true);
}

for (const [name, label, source, check, failure] of [
  [
    'an unresolved fixture call retains its root and shared native state',
    'pending-control',
    lifecycle.pending,
    (capture: Capture) => {
      retained(capture);
      expect(capture.runtimeValue).toEqual({ root: 'controlled-root', executable: 'controlled-executable' });
      expect(capture.previousPath).toBe('prior-path-value');
      expect(capture.path).toBe('controlled-path-value');
      expect(capture.blockedCaseRan).toBe(false);
    },
    'prior fixture call is unresolved',
  ],
  [
    'a settled fixture call preserves its result and performs normal cleanup',
    'settled-control',
    lifecycle.settled,
    (capture: Capture) => {
      expect(capture.rootExists).toBe(false);
      restored(capture);
    },
    undefined,
  ],
  [
    'native PATH setup restores an originally absent PATH in an isolated fixture child',
    'absent-path',
    lifecycle.absentPath,
    (capture: Capture) => {
      expect(capture.expectedTempPath).toBeTypeOf('string');
      expect(capture.capturedPreviousPath).toBeNull();
      expect(capture.tempPath).toBe(capture.expectedTempPath);
      expect(capture.pathPresentAfterCleanup).toBe(false);
      expect(capture.pathAfterCleanup).toBeNull();
    },
    undefined,
  ],
  [
    'a fixture callback and native close failure preserve both errors and retain its root',
    'db-close-control',
    lifecycle.close,
    retained,
    undefined,
  ],
  [
    'a missing fixture-call tracker explicitly retains its root',
    'missing-tracker-control',
    lifecycle.tracker,
    retained,
    undefined,
  ],
] as const)
  test(name, () => verifyChild(label, source, check, failure), 45_000);

test.each(['reserved', 'commit_unknown'] as const)(
  'a settled fixture call retains its root when its governance operation remains %s',
  (status) =>
    verifyChild('unknown-control', lifecycle.governance(status), (capture) => {
      retained(capture);
      expect(capture.expectedOperationBytes).toBeTypeOf('string');
      expect(capture.actualOperationBytes).toBe(capture.expectedOperationBytes);
      const operation: unknown = JSON.parse(String(capture.actualOperationBytes));
      expect(isRecord(operation)).toBe(true);

      if (!isRecord(operation)) throw Error('Retained UNKNOWN operation payload is invalid');
      expect(operation.status).toBe(status);

      console.warn('Retained UNKNOWN governance control fixture: ' + String(capture.root));
    }),
  45_000,
);

function checkRoots(capture: Capture, failedIndex: number, checkBytes = false) {
  const { roots } = capture;
  expect(Array.isArray(roots)).toBe(true);

  if (!Array.isArray(roots)) throw Error('Missing fixture-root states');
  expect(roots).toHaveLength(3);

  for (const [index, state] of roots.entries()) {
    expect(isRecord(state)).toBe(true);

    if (!isRecord(state) || !isStringValue(state.root)) throw Error('Invalid root state');
    expect(state.exists).toBe(index === failedIndex);

    if (checkBytes)
      expect(state.evidence).toBe(
        index === failedIndex ? Buffer.from('retain these bytes after cleanup failure').toString('base64') : null,
      );
  }
}

for (const failedIndex of [0, 1, 2])
  test(
    `rebind fixture cleanup keeps custody and reaches roots after close failure at position ${failedIndex}`,
    () =>
      verifyChild('root-close-' + failedIndex, cleanup.rootClose(failedIndex), (capture) => {
        expect(capture.closeFaultInjected).toBe(true);
        expect(capture.aggregate).toBe(true);
        checkRoots(capture, failedIndex);
      }),
    45_000,
  );

for (const failedIndex of [0, 1, 2])
  test(
    `rebind fixture cleanup retains failed rmSync root and continues at position ${failedIndex}`,
    () =>
      verifyChild('rm-root-' + failedIndex, cleanup.remove(failedIndex), (capture) => {
        expect(capture.aggregate).toBe(true);
        restored(capture);
        checkRoots(capture, failedIndex, true);
      }),
    45_000,
  );

function trackedRoots(capture: Capture, count: number) {
  expect(Array.isArray(capture.roots)).toBe(true);

  if (!Array.isArray(capture.roots) || !capture.roots.every(isStringValue)) throw Error('Malformed tracked roots');
  expect(capture.roots).toHaveLength(count);

  return capture.roots;
}

for (const failedIndex of [0, 1, 2])
  test(
    `tracked filesystem-root cleanup retains native rm failure at position ${failedIndex}`,
    () =>
      verifyChild('tracked-native-rm-' + failedIndex, cleanup.native(failedIndex), (capture) => {
        const roots = trackedRoots(capture, 3);
        expect(capture.failedRoot).toBe(roots[failedIndex]);
        expect(roots.map((root) => existsSync(root))).toEqual(roots.map((_, i) => i === failedIndex));
      }),
    45_000,
  );

test(
  'tracked filesystem-root cleanup preserves a thrown undefined without retrying',
  () =>
    verifyChild('tracked-undefined', cleanup.thrown, (capture) => {
      expect(trackedRoots(capture, 2).every((root) => existsSync(root))).toBe(true);
    }),
  45_000,
);

test.each([0, 1, 2])(
  'continuation cleanup reaches roots after unsafe root at position %s',

  (failedIndex) =>
    verifyChild('continuation-root-' + failedIndex, cleanup.unsafe(failedIndex), (capture) => {
      expect(capture.destinationExists).toBe(true);
      checkRoots(capture, failedIndex);
    }),
  45_000,
);

test(
  'continuation fixture close remains retryable until the native close succeeds',
  () =>
    verifyChild('continuation-db-close', cleanup.retry, (capture) => {
      expect(capture.closeFaultInjected).toBe(true);
      expect(capture.rootExists).toBe(false);
    }),
  45_000,
);
