import { expect, spyOn } from 'bun:test';
import type { BufferView, NonSharedBuffer } from 'node:buffer';
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.js';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

type Restore = { mockRestore(): void };

type Track = (spy: Restore) => void;

export function withRepository(run: (root: string, track: Track) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-safe-read-bounds-'));
  const spies: Restore[] = [];

  try {
    run(root, (spy) => {
      spies.push(spy);
    });
  } catch (error) {
    console.error('safe-read fixture retained at ' + root);

    if (existsSync(root + '.owned')) console.error('original root retained at ' + root + '.owned');
    throw error;
  } finally {
    for (const spy of spies.reverse()) spy.mockRestore();
  }

  rmSync(root, { recursive: true, force: true });
}

export function observeOpens(
  root: string,
  track: Track,
  after?: (file: string) => void,
  missing?: (file: string) => void,
  before?: (file: string) => void,
) {
  const original = fs.openSync;
  let rootOpens = 0;
  track(
    spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      const file = args[0];

      if (file === root) rootOpens++;

      if (isStringValue(file)) before?.(file);
      let fd: number;

      try {
        fd = original(...args);
      } catch (error) {
        if (isStringValue(file) && error instanceof Error && 'code' in error && error.code === 'ENOENT')
          missing?.(file);
        throw error;
      }

      if (isStringValue(file)) after?.(file);

      return fd;
    }),
  );

  return () => rootOpens;
}
// Inject only the owned regular file's syscall. CAS lock-owner reads and
// descriptor cleanup keep their actual filesystem behavior.

export function interceptTargetRead(
  target: string,
  fault: (read: (limit?: number) => number, buffer: NodeJS.ArrayBufferView) => number,
) {
  const originalRead = fs.readSync;
  const originalStat = fs.fstatSync;
  const identity = fs.statSync(target);

  return spyOn(fs, 'readSync').mockImplementation(
    (
      fd: number,
      buffer: NodeJS.ArrayBufferView,
      offsetOrOptions?: number | fs.ReadOptions,
      length?: number,
      position?: fs.ReadPosition | null,
    ): number => {
      const read = (limit?: number): number => {
        if (isNumberValue(offsetOrOptions))
          return originalRead(
            fd,
            buffer,
            offsetOrOptions,
            Math.min(length ?? buffer.byteLength - offsetOrOptions, limit ?? Infinity),
            position ?? null,
          );
        const options = offsetOrOptions ?? {};

        return originalRead(fd, buffer, {
          ...options,
          length: Math.min(options.length ?? buffer.byteLength - (options.offset ?? 0), limit ?? Infinity),
        });
      };

      const descriptor = originalStat(fd);

      return descriptor.dev === identity.dev && descriptor.ino === identity.ino ? fault(read, buffer) : read();
    },
  );
}

function staleOwner(owner: string, pid: number, label: string) {
  writeFileSync(owner, JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: pid, label }));
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(owner, old, old);
}

export function observeRemoval(root: string, track: Track, stale: boolean) {
  const resource = stale ? 'stale-resource' : 'owned-resource';
  const owner = path.join(root, resource + '.lock');
  let ownerReads = 0;
  let quarantineOpens = 0;

  function watchOwner() {
    track(
      interceptTargetRead(owner, (read) => {
        ownerReads++;

        return read();
      }),
    );
  }

  if (stale) {
    staleOwner(owner, 2147483647, 'dead owner');
    watchOwner();
  }

  const original = fs.openSync;
  track(
    spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      if (isStringValue(args[0]) && /[.](?:owned|stale)-resource[.]lock[.][0-9a-f-]{36}[.]reclaimed$/.test(args[0]))
        quarantineOpens++;

      return original(...args);
    }),
  );
  const access = requireSafeRepositoryAccess(root);

  if (stale) expect(access.withExclusiveLock(resource, 'stale removal fixture', () => 'reclaimed')).toBe('reclaimed');
  else access.withExclusiveLock(resource, 'owned removal fixture', watchOwner);

  return { ownerReads, quarantineOpens };
}

export function replaceOwner(track: Track) {
  const originalStat = fs.lstatSync;

  const foreignPayload = JSON.stringify({
    schema: 'SafeRepositoryAccessLock/v1',
    owner_pid: 2147483647,
    label: 'changed owner',
  });

  let changed = false;

  function changedOwnerLstat(filePath: fs.PathLike): fs.Stats;
  function changedOwnerLstat(
    filePath: fs.PathLike,
    options?: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry?: true | undefined },
  ): fs.Stats;
  function changedOwnerLstat(
    filePath: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry?: true | undefined },
  ): fs.BigIntStats;
  function changedOwnerLstat(
    filePath: fs.PathLike,
    options: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry: false },
  ): fs.Stats | undefined;
  function changedOwnerLstat(
    filePath: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry: false },
  ): fs.BigIntStats | undefined;
  function changedOwnerLstat(
    filePath: fs.PathLike,
    options: fs.StatOptions & { throwIfNoEntry?: true | undefined },
  ): fs.Stats | fs.BigIntStats;
  function changedOwnerLstat(filePath: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined;
  function changedOwnerLstat(filePath: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined {
    if (!changed && isStringValue(filePath) && /[.]owned-resource[.]lock[.][0-9a-f-]{36}[.]reclaimed$/.test(filePath)) {
      changed = true;
      writeFileSync(filePath, foreignPayload);
    }

    return originalStat(filePath, options);
  }

  track(spyOn(fs, 'lstatSync').mockImplementation(changedOwnerLstat));

  return () => ({ changed, foreignPayload });
}

export function fifoChild(root: string, scenario: string) {
  const child = spawnSync(
    process.execPath,
    [
      '--no-env-file',
      '--no-install',
      fileURLToPath(new URL('./lock-fifo-fixture.ts', import.meta.url)),
      root,
      scenario,
    ],
    {
      encoding: 'utf8',
      timeout: 2000,
      killSignal: 'SIGKILL',
      maxBuffer: 65536,
      env: { PATH: process.env.PATH ?? '' },
    },
  );

  if (child.error || child.signal || child.status !== 0)
    console.error(
      JSON.stringify({
        root,
        scenario,
        status: child.status,
        signal: child.signal,
        error: child.error?.message,
        stdout: child.stdout,
        stderr: child.stderr,
      }),
    );

  return child;
}

export function observedProcStat(state: string): string {
  return `${process.pid} (worker ) with spaces) ${state} ${Array<string>(49).fill('0').join(' ')}\n`;
}

export function withObservedProcState(
  outcome: string | Error,
  check: (root: string, owner: string, reads: () => number) => void,
): void {
  withRepository((root, track) => {
    const owner = path.join(root, 'proc-owner.lock');
    staleOwner(owner, process.pid, 'isolated proc owner');
    const originalRead = fs.readFileSync;
    let procReads = 0;
    function observedRead<T extends NodeJS.ArrayBufferView>(
      target: fs.PathOrFileDescriptor,
      options: fs.ReadFileSyncOptionsWithBuffer<T>,
    ): BufferView<T>;
    function observedRead(
      target: fs.PathOrFileDescriptor,
      options?: fs.ReadFileSyncOptionsWithBufferEncoding | null,
    ): NonSharedBuffer;
    function observedRead(
      target: fs.PathOrFileDescriptor,
      options: fs.ReadFileSyncOptionsWithStringEncoding | BufferEncoding,
    ): string;
    function observedRead(target: fs.PathOrFileDescriptor, options: fs.ReadFileSyncOptions): string | NonSharedBuffer;
    function observedRead(
      target: fs.PathOrFileDescriptor,
      options?: fs.ReadFileSyncOptions | BufferEncoding | null,
    ): string | Buffer {
      if (target === `/proc/${process.pid}/stat` && options === 'utf8') {
        procReads++;

        if (outcome instanceof Error) throw outcome;

        return outcome;
      }

      if (isStringValue(options)) return originalRead(target, options);

      if (options == null) return originalRead(target, options);

      return originalRead(target, options);
    }

    track(spyOn(fs, 'readFileSync').mockImplementation(observedRead));
    check(root, owner, () => procReads);
  });
}

export function namespaceRead(
  root: string,
  track: Track,
  present: boolean,
  method: 'readStableBytes' | 'readBytes' | 'readText' | 'fileExists',
) {
  const retainedRoot = root + '.owned';
  const target = 'namespace.bin';
  const ownedBytes = Buffer.from([0, 255, 17]);
  const replacementBytes = Buffer.from('replacement namespace');

  if (present) writeFileSync(path.join(root, target), ownedBytes);
  const access = requireSafeRepositoryAccess(root);
  const read: ((target: string, label: string) => string | Buffer | boolean | null) | undefined = access[method];

  if (!read) throw new Error('Linux stable read capability is unavailable');

  let targetOpens = 0;
  let replaced = false;

  const rootOpens = observeOpens(
    root,
    track,
    (file) => {
      if (!replaced && file.endsWith('/.' + target + '.cas.lock')) {
        replaced = true;
        // Actual directory descriptors retain the moved inode; only pathname consumers see the replacement.
        fs.renameSync(root, retainedRoot);
        fs.mkdirSync(root);
        writeFileSync(path.join(root, target), replacementBytes);
      }
    },
    undefined,
    (file) => {
      if (file.endsWith('/' + target)) targetOpens++;
    },
  );

  const result = read.call(access, target, 'locked namespace fixture');

  return { result, retainedRoot, target, ownedBytes, replacementBytes, rootOpens, targetOpens, replaced };
}

export function driftRead(
  root: string,
  track: Track,
  scenario: 'appeared' | 'disappeared' | 'changed' | 'read-error' | 'read-enoent',
) {
  const target = path.join(root, 'drift.bin');
  const initial = Buffer.from('protected');
  const changed = Buffer.from('changed!!');
  const readFailed = scenario === 'read-error' || scenario === 'read-enoent';

  const failure = Object.assign(new Error('stable target read failed'), {
    code: scenario === 'read-enoent' ? 'ENOENT' : 'EIO',
  });

  if (scenario !== 'appeared') writeFileSync(target, initial);

  let faulted = false;

  const rootOpens = observeOpens(root, track, undefined, (file) => {
    if (scenario === 'appeared' && !faulted && file.endsWith('/drift.bin')) {
      faulted = true;
      writeFileSync(target, changed);
    }
  });

  if (scenario !== 'appeared')
    track(
      interceptTargetRead(target, (read) => {
        const count = read();

        if (!faulted && count > 0) {
          faulted = true;

          if (scenario === 'disappeared') rmSync(target);
          else if (scenario === 'changed') writeFileSync(target, changed);
          else throw failure;
        }

        return count;
      }),
    );
  const access = requireSafeRepositoryAccess(root);
  const stableRead = access.readStableBytes;

  if (!stableRead) throw new Error('Linux stable read capability is unavailable');
  let caught: unknown;

  try {
    stableRead.call(access, 'drift.bin', 'same-parent stable fixture');
  } catch (error) {
    caught = error;
  }

  return { faulted, caught, readFailed, failure, initial, changed, target, rootOpens };
}

export function fragmentedRead(root: string, track: Track, file: string, size: number, chunk: number) {
  const target = path.join(root, file);
  const expected = Buffer.alloc(size, 0xa7);
  writeFileSync(target, expected);
  const backingStores = new Set<ArrayBufferLike>();
  let storageBytes = 0;
  let intercepted = 0;
  track(
    interceptTargetRead(target, (read, buffer) => {
      intercepted++;

      if (!backingStores.has(buffer.buffer)) {
        backingStores.add(buffer.buffer);
        storageBytes += buffer.buffer.byteLength;
        expect(storageBytes).toBeLessThanOrEqual(size + 65536);
      }

      return read(chunk);
    }),
  );
  const actual = requireSafeRepositoryAccess(root).readBytes(file, 'short syscall fixture');

  return { actual, expected, intercepted, storageBytes };
}

export function growingRead(track: Track, target: string, appended: Buffer, beforeRead: boolean) {
  let grew = false;
  let observedBytes = 0;
  track(
    interceptTargetRead(target, (read) => {
      const append = () => {
        fs.appendFileSync(target, appended);
        grew = true;
      };

      if (!grew && beforeRead) append();
      const count = read();
      observedBytes += count;

      if (!grew) append();

      return count;
    }),
  );

  return () => ({ grew, observedBytes });
}
