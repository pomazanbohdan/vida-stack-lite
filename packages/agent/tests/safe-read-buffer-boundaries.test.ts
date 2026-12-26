import { randomUUID } from 'node:crypto';
import { expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import path from 'node:path';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';

import * as fixture from './helpers/safe-read-buffer-fixture.ts';
import { withCapture, capture, expectRejectedWith, raceCapture } from './helpers/safe-read-buffer-capture.ts';

const { withRepository, observedProcStat, withObservedProcState } = fixture;

const maximumReadBytes = 8 * 1024 * 1024;
const linuxTest = test.skipIf(process.platform !== 'linux');

linuxTest('locked readBytes reuses its owned parent descriptor for target capture', () =>
  withRepository((root, track) => {
    fs.writeFileSync(path.join(root, 'owned-parent.bin'), Buffer.from([0, 255, 4]));
    const rootOpens = fixture.observeOpens(root, track);
    const access = requireSafeRepositoryAccess(root);
    const actual = access.readBytes('owned-parent.bin', 'owned parent fixture');
    expect(actual).toEqual(Buffer.from([0, 255, 4]));
    expect(rootOpens()).toBe(1);
    expect(fs.readdirSync(root)).toEqual(['owned-parent.bin']);
    const ownerPath = path.join(root, '.owned-parent.bin.cas.lock');
    access.withExclusiveLock('.owned-parent.bin.cas', 'retained read owner fixture', () => {
      const ownerBytes = fs.readFileSync(ownerPath);
      expect(() => access.readBytes('owned-parent.bin', 'competing read fixture')).toThrow();
      expect(fs.readFileSync(ownerPath)).toEqual(ownerBytes);
      expect([...fs.readFileSync(path.join(root, 'owned-parent.bin'))]).toEqual([...actual]);
    });
    const backup = path.join(root, '.owned-parent.bin.00000000-0000-4000-8000-000000000001.cas-old');
    fs.writeFileSync(backup, 'unresolved owned backup');
    expect(() => access.readBytes('owned-parent.bin', 'unresolved read fixture')).toThrow('unresolved private backup');
    expect(fs.readFileSync(backup, 'utf8')).toBe('unresolved owned backup');
    expect(fs.existsSync(ownerPath)).toBe(false);
    fs.rmSync(backup);
    expect(access.readBytes('owned-parent.bin', 'released read fixture')).toEqual(actual);
  }),
);

for (const scenario of [
  { method: 'readStableBytes', present: true },
  { method: 'readStableBytes', present: false },
  { method: 'readBytes', present: true },
  { method: 'readText', present: true },
  { method: 'fileExists', present: true },
  { method: 'fileExists', present: false },
] as const) {
  const { method, present } = scenario;

  linuxTest(
    `${method} retains its locked namespace when the root is replaced (${present ? 'present' : 'absent'})`,
    () =>
      withRepository((root, track) => {
        const { result, retainedRoot, target, ownedBytes, replacementBytes, rootOpens, targetOpens, replaced } =
          fixture.namespaceRead(root, track, present, method);

        expect(replaced).toBe(true);
        expect(result).toEqual(
          method === 'fileExists'
            ? present
            : method === 'readText'
              ? ownedBytes.toString('utf8')
              : present
                ? ownedBytes
                : null,
        );
        expect(rootOpens()).toBe(1);
        expect(targetOpens).toBe(method === 'readStableBytes' ? 2 : 1);
        expect(fs.readFileSync(path.join(root, target))).toEqual(replacementBytes);
        expect(fs.readdirSync(root)).toEqual([target]);
        expect(fs.readdirSync(retainedRoot)).toEqual(present ? [target] : []);

        if (present) expect(fs.readFileSync(path.join(retainedRoot, target))).toEqual(ownedBytes);

        fs.rmSync(retainedRoot, { recursive: true, force: true });
      }),
  );
}

for (const scenario of ['appeared', 'disappeared', 'changed', 'read-error', 'read-enoent'] as const) {
  linuxTest(`stable read rejects same-parent ${scenario} without losing custody`, () =>
    withRepository((root, track) => {
      const { faulted, caught, readFailed, failure, initial, changed, target, rootOpens } = fixture.driftRead(
        root,
        track,
        scenario,
      );

      expect(faulted).toBe(true);

      if (readFailed) expect(caught).toBe(failure);
      else {
        expect(caught).toBeInstanceOf(Error);

        if (!(caught instanceof Error)) throw new Error('stable read did not reject the drift');
        expect(caught.message).toContain(`scoped source ${scenario} during snapshot`);
      }

      expect(rootOpens()).toBe(1);
      expect(fs.readdirSync(root)).toEqual(scenario === 'disappeared' ? [] : ['drift.bin']);

      if (scenario !== 'disappeared') expect(fs.readFileSync(target)).toEqual(readFailed ? initial : changed);
    }),
  );
}

function checkRemoval(stale: boolean) {
  withRepository((root, track) => {
    const { ownerReads, quarantineOpens } = fixture.observeRemoval(root, track, stale);
    expect(quarantineOpens).toBe(0);
    // Both pre-rename and post-rename owner captures read the payload and EOF.
    expect(ownerReads).toBe(4);
    expect(fs.readdirSync(root)).toEqual([]);
  });
}

linuxTest('owned lock removal reuses its read descriptor and rereads the owner after rename', () =>
  checkRemoval(false),
);

linuxTest('borrowed lock descriptor rereads changed ownership after quarantine rename', () =>
  withRepository((root, track) => {
    const observed = fixture.replaceOwner(track);
    const access = requireSafeRepositoryAccess(root);
    expect(access.withExclusiveLock('owned-resource', 'changed ownership fixture', () => 'completed')).toBe(
      'completed',
    );

    const { changed, foreignPayload } = observed();
    expect(changed).toBe(true);
    expect(fs.readFileSync(path.join(root, 'owned-resource.lock'), 'utf8')).toBe(foreignPayload);
    expect(fs.readdirSync(root)).toEqual(['owned-resource.lock']);
  }),
);

linuxTest('stale lock reclamation reuses its pinned read descriptor', () => checkRemoval(true));

for (const scenario of ['release', 'stale', 'guard'])
  linuxTest(`lock ${scenario} denies actual FIFO replacement without blocking`, () =>
    withRepository((root) => {
      const child = fixture.fifoChild(root, scenario);
      expect(child.error).toBeUndefined();
      expect(child.signal).toBeNull();
      expect(child.status).toBe(0);
      expect(child.stderr).toBe('');
      expect(JSON.parse(child.stdout.trimEnd().split('\n').at(-1) ?? '')).toEqual({
        schema: 'LockFifoDenied/v1',
        scenario,
        denied: true,
        replacement_kind: 'fifo',
        original_payload_preserved: true,
        guard_released: scenario !== 'guard',
      });
    }),
  );

function checkFragmented(file: string, size: number, chunk: number) {
  withRepository((root, track) => {
    const { actual, expected, intercepted, storageBytes } = fixture.fragmentedRead(root, track, file, size, chunk);
    expect(actual.byteLength).toBe(size);
    expect(actual).toEqual(expected);
    expect(intercepted).toBeGreaterThan(size / chunk);
    expect(storageBytes).toBeLessThanOrEqual(size + 65536);
    expect(fs.readdirSync(root)).toEqual([file]);
  });
}

linuxTest('readBytes bounds backing storage through fragmented actual syscalls', () =>
  checkFragmented('fragmented-storage.bin', 256 * 1024, 16),
);

linuxTest('Git marker probes remain advisory and deny metadata access', () =>
  withRepository((root) => {
    const marker = path.join(root, '.git');
    const access = requireSafeRepositoryAccess(root);
    expect(access.fileExists('.git', 'absent Git marker')).toBe(false);
    fs.writeFileSync(marker, 'gitdir: fixture-only');
    expect(access.fileExists('.git', 'worktree Git marker')).toBe(true);
    expect(() => access.readText('.git', 'marker bytes')).toThrow('unsafe path segment');
    expect(fs.readdirSync(root)).toEqual(['.git']);
    fs.rmSync(marker);
    fs.mkdirSync(marker);
    fs.writeFileSync(path.join(marker, 'config'), 'private metadata');
    expect(access.fileExists('.git', 'directory Git marker')).toBe(true);
    expect(() => access.fileExists('.git/config', 'metadata existence')).toThrow('unsafe path segment');
    expect(() => access.readText('.git/config', 'metadata bytes')).toThrow('unsafe path segment');
    expect(() => access.fileExists('.GIT/config', 'mixed case metadata')).toThrow('unsafe path segment');
    expect(fs.readdirSync(root)).toEqual(['.git']);
    expect(fs.readFileSync(path.join(marker, 'config'), 'utf8')).toBe('private metadata');
    fs.rmSync(marker, { recursive: true });
    fs.mkdirSync(path.join(root, 'foreign-marker'));
    fs.symlinkSync(path.join(root, 'foreign-marker'), marker);
    expect(() => access.fileExists('.git', 'symlink marker')).toThrow();
    expect(fs.lstatSync(marker).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(root).sort()).toEqual(['.git', 'foreign-marker']);
    fs.writeFileSync(path.join(root, 'ordinary.txt'), 'ordinary payload');
    access.withExclusiveLock('.ordinary.txt.cas', 'ordinary probe owner', () => {
      const owner = path.join(root, '.ordinary.txt.cas.lock');
      const ownerBytes = fs.readFileSync(owner);
      expect(() => access.fileExists('ordinary.txt', 'contended ordinary probe')).toThrow();
      expect(fs.readFileSync(owner)).toEqual(ownerBytes);
      expect(fs.readFileSync(path.join(root, 'ordinary.txt'), 'utf8')).toBe('ordinary payload');
    });
    expect(access.fileExists('ordinary.txt', 'released ordinary probe')).toBe(true);
  }),
);

linuxTest('readBytes reaches EOF through thousands of actual short syscalls', () =>
  checkFragmented('short-syscalls.bin', maximumReadBytes, 1024),
);

function checkGrowth(over: boolean) {
  withRepository((root, track) => {
    const file = over ? 'growing-over-cap.bin' : 'growing.bin';
    const target = path.join(root, file);
    const initial = over ? Buffer.alloc(maximumReadBytes, 0x25) : Buffer.alloc(65536 + 17, 0x91);
    const appended = over ? Buffer.from([0x26]) : Buffer.from([0, 255, 31, 0, 7]);
    fs.writeFileSync(target, initial);

    const observed = fixture.growingRead(track, target, appended, over);
    const access = requireSafeRepositoryAccess(root);

    if (over) {
      expect(() => access.readBytes(file, 'growing cap fixture')).toThrow(
        'growing cap fixture exceeds the bounded repository read size',
      );
      expect(fs.statSync(target).size).toBe(maximumReadBytes + 1);
    } else expect(access.readBytes(file, 'growth fixture')).toEqual(Buffer.concat([initial, appended]));
    expect(observed().grew).toBe(true);
  });
}

linuxTest('readBytes includes growth after its initial size inspection', () => checkGrowth(false));

linuxTest('readBytes denies growth beyond the cap after its initial size inspection', () => checkGrowth(true));

linuxTest('readBytes propagates an error after a real read and releases its custody', () =>
  withRepository((root, track) => {
    const target = path.join(root, 'read-error.bin');
    const expected = Buffer.alloc(65536 + 17, 0x58);
    fs.writeFileSync(target, expected);
    const failure = Object.assign(new Error('injected target read failure'), { code: 'EIO' });
    let readCount = 0;

    const reads = fixture.interceptTargetRead(target, (read) => {
      readCount += 1;

      if (readCount === 2) throw failure;

      return read();
    });

    track(reads);
    const access = requireSafeRepositoryAccess(root);
    let caught: unknown;

    try {
      access.readBytes('read-error.bin', 'read failure fixture');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(failure);
    expect(readCount).toBe(2);
    reads.mockRestore();
    expect(access.readBytes('read-error.bin', 'read recovery fixture').equals(expected)).toBe(true);
    expect(fs.readdirSync(root)).toEqual(['read-error.bin']);
  }),
);

function multiChunk() {
  const expected = Buffer.alloc(2 * 65536 + 37);

  for (let offset = 0; offset < expected.length; offset += 1) expected[offset] = (offset * 131 + 17) & 0xff;

  return expected;
}

function checkBytes(file: string, expected: Buffer) {
  withRepository((root) => {
    fs.writeFileSync(path.join(root, file), expected);
    const actual = requireSafeRepositoryAccess(root).readBytes(file, 'binary boundary fixture');
    expect(Buffer.isBuffer(actual)).toBe(true);
    expect(actual.byteLength).toBe(expected.byteLength);
    expect(actual).toEqual(expected);
  });
}

linuxTest('readBytes returns an empty file as an empty Buffer', () => checkBytes('empty.bin', Buffer.alloc(0)));

linuxTest('readBytes preserves short binary files byte for byte', () =>
  checkBytes('short.bin', Buffer.from([0, 1, 0, 127, 128, 254, 255, 42])),
);

linuxTest('readBytes preserves binary content across multiple 65536-byte read boundaries', () =>
  checkBytes('multichunk.bin', multiChunk()),
);

linuxTest('readBytes admits a file exactly at the 8 MiB bound', () =>
  checkBytes('exact-limit.bin', Buffer.alloc(maximumReadBytes, 0xa5)),
);

linuxTest('readBytes denies a file one byte over 8 MiB with its bounded-read label', () =>
  withRepository((root) => {
    const label = 'over-limit boundary fixture';
    const file = 'over-limit.bin';
    fs.writeFileSync(path.join(root, file), Buffer.alloc(maximumReadBytes + 1, 0x5a));
    expect(() => requireSafeRepositoryAccess(root).readBytes(file, label)).toThrow(
      label + ' exceeds the bounded repository read size',
    );
  }),
);

linuxTest('read-only capture enforces its smaller bound after opened-file growth', () =>
  withRepository((root, track) => {
    const target = path.join(root, 'capture-growth.bin');
    const limit = 1024;
    fs.writeFileSync(target, Buffer.alloc(limit, 0xa7));

    const observed = fixture.growingRead(track, target, Buffer.alloc(limit, 0xa7), true);
    const access = requireSafeRepositoryAccess(root);
    expect(() => access.readCapturedBytes('capture-growth.bin', 'capture growth', limit)).toThrow(
      'bounded repository read size',
    );

    const { grew, observedBytes } = observed();
    expect(grew).toBe(true);
    expect(observedBytes).toBe(limit + 1);
    expect(fs.readdirSync(root)).toEqual(['capture-growth.bin']);
    expect(fs.statSync(target).size).toBe(limit * 2);
  }),
);

linuxTest('stale lock reclamation treats a confirmed zombie as exited and rechecks its state', () => {
  withObservedProcState(observedProcStat('Z'), (root, _owner, reads) => {
    let calls = 0;
    expect(
      requireSafeRepositoryAccess(root).withExclusiveLock('proc-owner', 'zombie state fixture', () => ++calls),
    ).toBe(1);
    expect(calls).toBe(1);
    expect(reads()).toBeGreaterThanOrEqual(2);
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

linuxTest('stale lock retains live or unknown proc owners without entering the callback', () => {
  const denied = [
    ...['R', 'S', 'D', 'T', 'I', '?'].map(observedProcStat),
    '',
    `${process.pid} (truncated) Z 0`,
    observedProcStat('Z').replace('\n', ' 0\n'),
    observedProcStat('Z') + '\n',
    observedProcStat('Z').replace(`${process.pid} (`, '2147483647 ('),
    Object.assign(new Error('proc lookup denied'), { code: 'EACCES' }),
    Object.assign(new Error('proc read failed'), { code: 'EIO' }),
  ];

  for (const outcome of denied) {
    withObservedProcState(outcome, (root, owner) => {
      const bytes = fs.readFileSync(owner);
      const identity = fs.statSync(owner, { bigint: true });
      let calls = 0;
      expect(() =>
        requireSafeRepositoryAccess(root).withExclusiveLock('proc-owner', 'denied proc fixture', () => ++calls),
      ).toThrow('lock owner is alive');
      expect(calls).toBe(0);
      expect(fs.readFileSync(owner)).toEqual(bytes);
      const after = fs.statSync(owner, { bigint: true });
      expect(after.dev).toBe(identity.dev);
      expect(after.ino).toBe(identity.ino);
      expect(fs.readdirSync(root)).toEqual(['proc-owner.lock']);
    });
  }
});

linuxTest('verified capture returns BOM-identical bytes, accepts 8 MiB, rejects overflow, and leaves no sidecars', () =>
  withCapture((root) => {
    const expected = Buffer.from('\uFEFFУкраїна', 'utf8');
    const edge = Buffer.alloc(8 * 1024 * 1024, 0x5a);
    const oversize = Buffer.alloc(edge.length + 1, 0x6b);
    fs.writeFileSync(path.join(root, 'module.ts'), expected);
    fs.writeFileSync(path.join(root, 'edge.bin'), edge);
    fs.writeFileSync(path.join(root, 'oversize.bin'), oversize);
    const before = fs.readdirSync(root).sort();
    const syncs = spyOn(fs, 'fsyncSync');
    const writes = spyOn(fs, 'writeSync');

    try {
      expect(capture(root, 'module.ts')).toEqual(expected);
      expect(capture(root, 'edge.bin')).toEqual(edge);
      expectRejectedWith(root, 'edge.bin', 'exceeds the bounded repository read size', edge.length - 1);
      expectRejectedWith(root, 'oversize.bin', 'exceeds the bounded repository read size');
      expect(fs.readdirSync(root).sort()).toEqual(before);
      expect(syncs).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
    } finally {
      syncs.mockRestore();
      writes.mockRestore();
    }
  }),
);

linuxTest('candidate rejects FIFO, symbolic link, hard link, missing ancestor, and oversize', () =>
  withCapture((root) => {
    fs.writeFileSync(path.join(root, 'source.ts'), 'protected');
    fs.writeFileSync(path.join(root, 'bounded.ts'), 'source');
    fs.symlinkSync(path.join(root, 'source.ts'), path.join(root, 'symbolic.ts'));
    fs.linkSync(path.join(root, 'source.ts'), path.join(root, 'hard.ts'));
    const fifo = path.join(root, 'pipe.ts');
    const made = spawnSync('mkfifo', [fifo], { encoding: 'utf8', timeout: 1000, killSignal: 'SIGKILL' });
    expect(made.error).toBeUndefined();
    expect(made.status).toBe(0);
    expectRejectedWith(root, 'pipe.ts', 'regular single-link file');
    expectRejectedWith(root, 'symbolic.ts', 'ELOOP');
    expectRejectedWith(root, 'hard.ts', 'regular single-link file');
    expectRejectedWith(root, 'missing/child.ts', 'ENOENT');
    expectRejectedWith(root, 'bounded.ts', 'exceeds the bounded repository read size', 5);
    expect(fs.readFileSync(path.join(root, 'source.ts'), 'utf8')).toBe('protected');
  }),
);

function identity(file: string) {
  const { dev, ino, mode } = fs.lstatSync(file, { bigint: true });

  return { dev, ino, mode };
}

function checkFence(kind: 'writer' | 'backup' | 'guard' | 'quarantine', reason: string) {
  return withCapture((root) => {
    const source = path.join(root, 'source.ts');
    fs.writeFileSync(source, 'protected');
    const lock = path.join(root, '.source.ts.cas.lock');

    function check(owner: string) {
      const bytes = fs.readFileSync(owner);
      const before = identity(owner);
      const entries = fs.readdirSync(root).sort();
      expectRejectedWith(root, 'source.ts', reason);
      expect(fs.readFileSync(owner)).toEqual(bytes);
      expect(identity(owner)).toEqual(before);
      expect(fs.readFileSync(source, 'utf8')).toBe('protected');
      expect(fs.readdirSync(root).sort()).toEqual(entries);
    }

    if (kind === 'writer') {
      requireSafeRepositoryAccess(root).withExclusiveLock('.source.ts.cas', 'candidate writer fence', () =>
        check(lock),
      );
      expect(fs.existsSync(lock)).toBe(false);
    } else if (kind === 'guard') {
      const guard = lock + '.reclaim';
      fs.mkdirSync(guard);
      const owner = path.join(guard, 'owner.json');
      fs.writeFileSync(owner, '{"schema":"retained candidate owner"}');
      const before = identity(guard);
      check(owner);
      expect(identity(guard)).toEqual(before);
      expect(fs.readdirSync(root).sort()).toEqual(['.source.ts.cas.lock.reclaim', 'source.ts']);
    } else {
      const file =
        kind === 'backup'
          ? path.join(root, '.source.ts.' + randomUUID() + '.cas-old')
          : path.join(root, '..source.ts.cas.lock.' + randomUUID() + '.reclaimed');

      fs.writeFileSync(file, kind === 'backup' ? 'unresolved private bytes' : 'retained lock quarantine bytes');
      check(file);
      expect(fs.readdirSync(root).sort()).toEqual([path.basename(file), 'source.ts'].sort());
    }
  });
}

linuxTest('candidate rejects an actual exclusive CAS writer without changing its lock', () =>
  checkFence('writer', 'active CAS writer'),
);

linuxTest('candidate rejects orphan backup and leaves its bytes and identity unchanged', () =>
  checkFence('backup', 'unresolved private backup'),
);

linuxTest('candidate rejects a reclaim directory and preserves its identity and owner bytes', () =>
  checkFence('guard', 'CAS reclaim is active'),
);

linuxTest('candidate rejects a retained lock quarantine and preserves its bytes and identity', () =>
  checkFence('quarantine', 'quarantine'),
);

for (const race of ['rename', 'inplace', 'ancestor', 'root'] as const) {
  linuxTest('candidate rejects controlled ' + race + ' drift in an isolated module-mocked child', async () =>
    withCapture(async (root) => {
      const directory = race === 'ancestor' ? path.join(root, 'nested') : root;

      if (race === 'ancestor') fs.mkdirSync(directory);
      const file = path.join(directory, 'module.ts');
      fs.writeFileSync(file, Buffer.alloc(256 * 1024, 0x41));
      const originalInode = fs.lstatSync(file, { bigint: true }).ino;
      const result = await raceCapture(root, race);

      const reason =
        race === 'rename' || race === 'inplace'
          ? 'changed during capture'
          : 'root or parent-chain identity changed during capture';

      expect(result).toMatchObject({ schema: 'VerifiedCaptureRace/v1', race, denied: true, mutation_applied: true });
      expect(result.denial_message).toContain(reason);

      expect(fs.readFileSync(file)).toEqual(Buffer.alloc(256 * 1024, 0x42));

      if (race === 'inplace') expect(fs.lstatSync(file, { bigint: true }).ino).toBe(originalInode);
      else {
        const original =
          race === 'rename'
            ? path.join(root, 'renamed-original.ts')
            : race === 'ancestor'
              ? path.join(root, 'nested-moved/module.ts')
              : path.join(root + '-retained', 'module.ts');

        expect(fs.readFileSync(original)).toEqual(Buffer.alloc(256 * 1024, 0x41));
      }
    }),
  );
}
