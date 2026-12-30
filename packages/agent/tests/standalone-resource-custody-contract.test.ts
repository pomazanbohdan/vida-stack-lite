import { fixtureSha256 as digest } from './helpers/fixture-sha256.ts';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { rejectionReason } from './helpers/expect-rejection.ts';
import { spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { materializeResources, readResource, verifyResourceTree } from '../bin/standalone-resources.ts';
import type { ResourceIndexEntry } from '../bin/standalone-resources.ts';
import { isNumberValue } from '../src/contracts/predicate-primitives.ts';

const originalFsExports = Object.freeze({ ...fs });

function fixture() {
  const cache = mkdtempSync(path.join(tmpdir(), 'vida-resource-custody-'));
  const bytes = Buffer.from('captured resource bytes');

  const index: [ResourceIndexEntry] = [{ path: 'instructions/owned.md', bytes: bytes.length, sha256: digest(bytes) }];

  return {
    cache,
    version: '0.1.2',
    payloadId: digest(JSON.stringify(index)),
    index,
    loadFiles: async () => new Map([['instructions/owned.md', new Blob([bytes])]]),
  };
}

function assertNoStagingFiles(cache: string) {
  const pending = readdirSync(cache).filter((name) => name.startsWith('.pending-') || name.endsWith('.lock'));
  assert.deepEqual(pending, []);
}

test('failed prepublication materialization drains writes and removes only its original stage', async () => {
  const value = fixture();
  const bytes = Buffer.from('captured resource bytes');

  const entries = [0, 1].map((id) => ({ ...value.index[0], path: `instructions/${id}.md` }));

  let slowWriteSettled = false;

  try {
    await assert.rejects(
      materializeResources({
        ...value,
        index: entries,
        payloadId: digest(JSON.stringify(entries)),
        loadFiles: async () => {
          const files = new Map(entries.map((entry) => [entry.path, new Blob([bytes])]));
          const first = entries[0];
          const second = entries[1];
          assert.ok(first && second);
          Object.defineProperty(files.get(first.path), 'arrayBuffer', {
            value: async () => {
              throw new Error('owned archive failure');
            },
          });
          Object.defineProperty(files.get(second.path), 'arrayBuffer', {
            value: async () => {
              // Let an early rejection propagate before the second reader can finish.
              await setImmediate();
              slowWriteSettled = true;

              return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
            },
          });

          return files;
        },
      }),
      /owned archive failure/,
    );
    assert.equal(slowWriteSettled, true);
    assertNoStagingFiles(value.cache);
  } finally {
    rmSync(value.cache, { recursive: true, force: true });
  }
});

test('prepublication cleanup retains a replaced stage and its foreign contents', async () => {
  for (const phase of ['loader-error', 'unpack', 'publish']) {
    const value = fixture();
    let stagePath: string | undefined;
    let replacement: string | undefined;

    try {
      await assert.rejects(
        materializeResources({
          ...value,
          onPhase(current) {
            if (current !== (phase === 'loader-error' ? 'unpack' : phase)) return;
            const stageName = readdirSync(value.cache).find((name) => name.startsWith('.pending-'));
            assert.ok(stageName);
            const stage = path.join(value.cache, stageName);
            stagePath = stage;
            replacement = path.join(value.cache, '.pending-foreign-replacement');
            renameSync(stage, replacement);
            mkdirSync(stage, { mode: 0o700 });
            writeFileSync(path.join(stage, 'foreign.txt'), 'foreign owner');

            if (phase === 'loader-error') throw new Error('loader stopped before publication');
          },
        }),
        phase === 'loader-error' ? /loader stopped before publication/ : /Resource staging directory changed/,
      );
      assert.ok(stagePath && replacement);
      assert.deepEqual(readdirSync(stagePath), ['foreign.txt']);
      assert.ok(!fs.existsSync(path.join(value.cache, value.version + '-' + value.payloadId)));
      assert.equal(readFileSync(path.join(stagePath, 'foreign.txt'), 'utf8'), 'foreign owner');
      assert.equal(readdirSync(value.cache).filter((name) => name.endsWith('.lock')).length, 0);
      assert.ok(lstatSync(stagePath).isDirectory());
      assert.ok(lstatSync(replacement).isDirectory());
    } finally {
      rmSync(value.cache, { recursive: true, force: true });
    }
  }
});

test('prepublication failures preserve falsy rejection values', async () => {
  const value = fixture();

  try {
    for (const reason of [undefined, null, 0, false, '']) {
      const actual = await rejectionReason(
        materializeResources({
          ...value,
          loadFiles: async () => {
            throw reason;
          },
        }),
      );

      assert.strictEqual(actual, reason);
      assertNoStagingFiles(value.cache);

      const blob = new Blob();
      Object.defineProperty(blob, 'arrayBuffer', { value: async () => Promise.reject(reason) });

      const writeFailure = await rejectionReason(
        materializeResources({ ...value, loadFiles: async () => new Map([[value.index[0].path, blob]]) }),
      );

      assert.strictEqual(writeFailure, reason);
      assertNoStagingFiles(value.cache);
    }
  } finally {
    rmSync(value.cache, { recursive: true, force: true });
  }
});

test('unknown stage identity and cleanup custody retains stages and locks', async () => {
  const uncertain = fixture();

  try {
    using sync = spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
      throw new Error('lock sync failed');
    });

    using closed = spyOn(fs, 'closeSync');
    await assert.rejects(materializeResources(uncertain), /lock sync failed/);
    assert.deepEqual(closed.mock.calls, sync.mock.calls);
    assert.deepEqual(readdirSync(uncertain.cache), [uncertain.version + '-' + uncertain.payloadId + '.lock']);
  } finally {
    rmSync(uncertain.cache, { recursive: true, force: true });
  }

  const identityFailure = fixture();
  let identityFailureRoot: string | undefined = identityFailure.cache;
  let cleanupFailureRoot: string | undefined;

  try {
    {
      // SAFETY: The spy delegates to the real overload except for the injected fixture fault.
      using _lstatSyncSpy = spyOn(fs, 'lstatSync').mockImplementation(((
        file: Parameters<typeof fs.lstatSync>[0],
        options: Parameters<typeof fs.lstatSync>[1],
      ) => {
        if (
          identityFailureRoot &&
          String(file).startsWith(identityFailureRoot + path.sep) &&
          path.basename(String(file)).startsWith('.pending-')
        )
          throw undefined;

        return originalFsExports.lstatSync(file, options);
      }) as typeof fs.lstatSync);

      using _rmSyncSpy = spyOn(fs, 'rmSync').mockImplementation(
        (file: Parameters<typeof fs.rmSync>[0], options: Parameters<typeof fs.rmSync>[1]) => {
          if (
            cleanupFailureRoot &&
            String(file).startsWith(cleanupFailureRoot + path.sep) &&
            path.basename(String(file)).startsWith('.pending-')
          )
            throw null;

          return originalFsExports.rmSync(file, options);
        },
      );

      assert.strictEqual(await rejectionReason(materializeResources(identityFailure)), undefined);
      const stageName = readdirSync(identityFailure.cache).find((name) => name.startsWith('.pending-'));
      assert.ok(stageName);
      assert.ok(originalFsExports.lstatSync(path.join(identityFailure.cache, stageName)).isDirectory());
      assert.equal(readdirSync(identityFailure.cache).filter((name) => name.endsWith('.lock')).length, 1);

      identityFailureRoot = undefined;
      const cleanupFailure = fixture();
      cleanupFailureRoot = cleanupFailure.cache;

      const materializationError = await rejectionReason(
        materializeResources({
          ...cleanupFailure,
          loadFiles: async () => {
            throw undefined;
          },
        }),
      );

      assert.ok(materializationError instanceof AggregateError);
      assert.deepEqual(materializationError.errors, [undefined, null]);
      assert.equal(readdirSync(cleanupFailure.cache).filter((name) => name.startsWith('.pending-')).length, 1);
      assert.equal(readdirSync(cleanupFailure.cache).filter((name) => name.endsWith('.lock')).length, 1);
      cleanupFailureRoot = undefined;
      originalFsExports.rmSync(cleanupFailure.cache, { recursive: true, force: true });
    }

    const restoredFs = await import('node:fs');
    assert.strictEqual(restoredFs.lstatSync, originalFsExports.lstatSync);
    assert.strictEqual(restoredFs.rmSync, originalFsExports.rmSync);
    assert.strictEqual(restoredFs.readFileSync, originalFsExports.readFileSync);
    const probe = path.join(identityFailure.cache, 'restored-fs-probe.txt');
    originalFsExports.writeFileSync(probe, 'original filesystem export');
    assert.equal(restoredFs.readFileSync(probe, 'utf8'), 'original filesystem export');
  } finally {
    if (cleanupFailureRoot) originalFsExports.rmSync(cleanupFailureRoot, { recursive: true, force: true });
    originalFsExports.rmSync(identityFailure.cache, { recursive: true, force: true });
  }
});

test('readResource preserves primary and close failures after the native descriptor is closed', async () => {
  const value = fixture();
  const directory = path.join(value.cache, 'instructions');
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'owned.md'), 'resource bytes');
  const closeError = new Error('injected close wrapper failure');

  const primary = new Error('injected resource read failure');
  let fault: { error: Error | undefined } | undefined;
  let failClose = false;
  let descriptor: number | undefined;
  let closeAttempts = 0;

  try {
    using _openSyncSpy = spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      descriptor = originalFsExports.openSync(...args);

      return descriptor;
    });

    // SAFETY: The spy delegates to the real overload except for the injected fixture fault.
    using _readFileSyncSpy = spyOn(fs, 'readFileSync').mockImplementation(((
      ...args: Parameters<typeof fs.readFileSync>
    ) => {
      if (isNumberValue(args[0]) && fault) throw fault.error;

      return originalFsExports.readFileSync(...args);
    }) as typeof fs.readFileSync);

    using _closeSyncSpy = spyOn(fs, 'closeSync').mockImplementation((fd: number) => {
      closeAttempts++;
      originalFsExports.closeSync(fd);

      if (failClose) throw closeError;
    });

    for (fault of [{ error: primary }, { error: undefined }, undefined]) {
      for (failClose of [true, false]) {
        descriptor = undefined;
        closeAttempts = 0;
        const read = () => readResource(value.cache, 'instructions/owned.md');

        if (fault || failClose) {
          assert.throws(read, (error) => {
            if (!fault) return error === closeError;

            if (!failClose) return error === fault.error;
            assert.ok(error instanceof AggregateError);
            assert.equal(error.errors.length, 2);
            assert.strictEqual(error.errors[0], fault.error);
            assert.strictEqual(error.errors[1], closeError);

            return true;
          });
        } else assert.deepEqual(read(), Buffer.from('resource bytes'));
        assert.equal(closeAttempts, 1);
        const fd = descriptor;
        assert.ok(isNumberValue(fd));
        assert.throws(() => originalFsExports.fstatSync(fd));
      }
    }
  } finally {
    originalFsExports.rmSync(value.cache, { recursive: true, force: true });
    const restoredFs = await import('node:fs');
    assert.strictEqual(restoredFs.closeSync, originalFsExports.closeSync);
    assert.strictEqual(restoredFs.readFileSync, originalFsExports.readFileSync);
  }
});

test('indexed reads handle partial reads and refuse the wrong size before opening a resource', async () => {
  const value = fixture();
  const [entry] = value.index;
  const original = 'captured resource bytes';
  const directory = path.join(value.cache, 'instructions');
  const file = path.join(directory, 'owned.md');
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(file, original);
  let opens = 0;
  let reads = 0;
  let bytesRead = 0;
  let returnEof = false;

  try {
    using _openSyncSpy = spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      if (args[0] === file) opens++;

      return originalFsExports.openSync(...args);
    });

    // SAFETY: The spy delegates to the real overload except for the injected fixture fault.
    using _readSyncSpy = spyOn(fs, 'readSync').mockImplementation(((
      fd: number,
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number | null,
    ) => {
      reads++;

      if (returnEof) return 0;
      const count = originalFsExports.readSync(fd, buffer, offset, Math.min(length, 4), position);
      bytesRead += count;

      return count;
    }) as typeof fs.readSync);

    assert.equal(verifyResourceTree(value.cache, value.index), value.cache);
    assert.equal(opens, 1);
    assert.ok(reads > 1);
    assert.equal(bytesRead, entry.bytes);

    const completedReads = reads;
    writeFileSync(file, original + ' extra');
    assert.throws(() => verifyResourceTree(value.cache, value.index), /Resource payload differs/);
    assert.deepEqual({ opens, reads }, { opens: 1, reads: completedReads });

    writeFileSync(file, original);
    returnEof = true;
    assert.throws(() => verifyResourceTree(value.cache, value.index), /Resource changed during read/);
    assert.deepEqual({ opens, reads }, { opens: 2, reads: completedReads + 1 });
  } finally {
    originalFsExports.rmSync(value.cache, { recursive: true, force: true });
  }
});

test('embedded inventory is prepared once per cold or warm materialization', async () => {
  const value = fixture();
  const body = 'captured resource bytes';
  const entries = [value.index[0], { ...value.index[0], path: 'instructions/second.md' }];
  let traversals = 0;
  let loads = 0;

  Object.defineProperty(entries, Symbol.iterator, {
    value() {
      traversals++;

      return entries.values();
    },
  });

  const options = {
    ...value,
    index: entries,
    payloadId: digest(JSON.stringify(entries)),
    loadFiles: async () => {
      loads++;

      return new Map(entries.map((entry) => [entry.path, new Blob([body])]));
    },
  };

  try {
    const root = await materializeResources(options);
    assert.equal(traversals, 1, 'cold inventory traversals');
    assert.equal(await materializeResources(options), root);
    assert.equal(traversals, 2, 'warm inventory traversals');
    writeFileSync(path.join(root, value.index[0].path), Buffer.alloc(body.length));
    await assert.rejects(materializeResources(options), /Resource payload differs/);
    assert.equal(traversals, 3);
    assert.equal(loads, 1);
  } finally {
    rmSync(value.cache, { recursive: true, force: true });
  }
});

test('nested cache revalidates warm resources and rejects altered inventories', async () => {
  const value = fixture();
  const cache = path.join(value.cache, 'nested', 'cache');
  const options = { ...value, cache, privateRoot: value.cache };

  try {
    const destination = await materializeResources(options);
    assert.equal(
      await materializeResources({
        ...options,
        loadFiles: async () => {
          throw Error('unexpected reload');
        },
      }),
      destination,
    );
    const file = path.join(destination, 'instructions', 'owned.md');
    const original = readFileSync(file);
    writeFileSync(file, 'tampered');
    await assert.rejects(materializeResources(options), /Resource payload differs/);
    assert.equal(readFileSync(file, 'utf8'), 'tampered');
    rmSync(file);
    await assert.rejects(materializeResources(options), /Resource tree is partial/);
    writeFileSync(file, original);
    const foreign = path.join(destination, 'unmanaged.txt');
    writeFileSync(foreign, 'foreign');
    await assert.rejects(materializeResources(options), /Resource tree contains an unknown file/);
    assert.equal(readFileSync(foreign, 'utf8'), 'foreign');
    rmSync(foreign);
    assert.equal(await materializeResources(options), destination);
  } finally {
    rmSync(value.cache, { recursive: true, force: true });
  }
});

test('nested cache rejects substituted cache and ancestor at admission', async () => {
  const value = fixture();
  const ancestor = path.join(value.cache, 'nested');
  const cache = path.join(ancestor, 'cache');
  const options = { ...value, cache, privateRoot: value.cache };

  try {
    const destination = await materializeResources(options);

    for (const component of [cache, ancestor]) {
      const retained = component + '-retained';
      renameSync(component, retained);

      try {
        writeFileSync(component, 'foreign replacement');
        await assert.rejects(materializeResources(options), /Resource directory is linked or missing/);
        assert.equal(readFileSync(component, 'utf8'), 'foreign replacement');
      } finally {
        rmSync(component, { force: true });
        renameSync(retained, component);
      }

      assert.equal(await materializeResources(options), destination);
    }
  } finally {
    rmSync(value.cache, { recursive: true, force: true });
  }
});
