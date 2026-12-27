import { expect, spyOn } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as nodeFs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { ownedArtifactCase, sameOpenedFile } from './stopped-capture-writer.ts';
import { isNativeBindingGetter } from './stopped-capture-contracts.ts';

const ownedRemoval = ownedArtifactCase('vida-owned-artifact-', ({ access, absolute, relative }) => {
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

  expect(access.writeExclusiveOwned).toBeInstanceOf(Function);
  expect(access.removeOwnedFile).toBeInstanceOf(Function);

  let identity = '';

  const returned = access.writeExclusiveOwned!(relative, 'owned bytes\n', 'owned probe', (created) => {
    identity = created;
  });

  expect(returned).toBe(identity);

  const ownedBytes = readFileSync(absolute);

  // Same bytes in a new object: foreign, and left byte-for-byte intact.
  nodeFs.rmSync(absolute);
  writeFileSync(absolute, ownedBytes);
  expect(access.removeOwnedFile!(relative, identity, digest(ownedBytes), 'owned probe')).toBe('foreign');
  expect(readFileSync(absolute)).toEqual(ownedBytes);

  // Same object modified in place: digest mismatch is foreign too; identity
  // alone (null digest, the partial-write case) still removes it.
  nodeFs.rmSync(absolute);
  const secondIdentity = access.writeExclusiveOwned!(relative, 'second\n', 'owned probe', () => undefined);

  writeFileSync(absolute, 'tampered\n');
  expect(access.removeOwnedFile!(relative, secondIdentity, digest(Buffer.from('second\n')), 'owned probe')).toBe(
    'foreign',
  );
  expect(readFileSync(absolute, 'utf8')).toBe('tampered\n');
  expect(access.removeOwnedFile!(relative, secondIdentity, null, 'owned probe')).toBe('removed');
  expect(access.removeOwnedFile!(relative, secondIdentity, null, 'owned probe')).toBe('absent');

  // Failure after exclusive create: identity was already reported inside the
  // writer, so the partial file is tracked and removable by identity.
  let partialIdentity = '';

  expect(() =>
    access.writeExclusiveOwned!(relative, 'partial\n', 'owned probe', (created) => {
      partialIdentity = created;
      throw new Error('failure after create');
    }),
  ).toThrow('failure after create');
  expect(existsSync(absolute)).toBe(true);
  expect(access.removeOwnedFile!(relative, partialIdentity, null, 'owned probe')).toBe('removed');
  expect(existsSync(absolute)).toBe(false);
});

const parentDrift = ownedArtifactCase('vida-owned-parent-', ({ root, access, absolute, relative }) => {
  const identity = access.writeExclusiveOwned!(relative, 'owned bytes\n', 'owned probe', () => undefined);
  const createdBytes = readFileSync(absolute);

  // Replace the creation parent directory wholesale: the pathname parent
  // now denotes a different directory that holds no entry at this name.
  nodeFs.renameSync(path.join(root, 'probe'), path.join(root, 'probe-original'));
  mkdirSync(path.join(root, 'probe'));

  expect(() => access.removeOwnedFile!(relative, identity, null, 'owned probe')).toThrow(/parent drift/u);
  expect(readFileSync(path.join(root, 'probe-original', 'owned.txt'))).toEqual(createdBytes);
  expect(existsSync(absolute)).toBe(false);
});

const identityFailure = ownedArtifactCase('vida-owned-observation-', ({ access, absolute, relative }) => {
  const realFstat = nodeFs.fstatSync;

  let injected = false,
    created = false;

  // Fail only the writer's initial identity observation (the first
  // fstatSync on the just-created fd). The writer must then contain the
  // leak itself: re-observe and remove the created entry beneath the
  // anchored parent, fire no creation callback, and propagate the
  // original observation failure with no file left behind.
  function fstatSyncProbe(fd: number): nodeFs.Stats;
  function fstatSyncProbe(fd: number, options: { bigint: true }): nodeFs.BigIntStats;
  function fstatSyncProbe(fd: number, options?: { bigint?: boolean }): nodeFs.Stats | nodeFs.BigIntStats {
    if (!injected && sameOpenedFile(fd, absolute, realFstat)) {
      injected = true;
      throw new Error('injected initial identity observation failure');
    }

    return options === undefined ? realFstat(fd) : realFstat(fd, options);
  }

  const probe = spyOn(nodeFs, 'fstatSync').mockImplementation(fstatSyncProbe);

  try {
    expect(() =>
      access.writeExclusiveOwned!(relative, 'partial\n', 'owned probe', () => {
        created = true;
      }),
    ).toThrow('injected initial identity observation failure');
  } finally {
    probe.mockRestore();
  }

  expect(injected).toBe(true);
  expect(created).toBe(false);
  expect(existsSync(absolute)).toBe(false);
});

const movedBasename = ownedArtifactCase('vida-owned-unverified-', ({ root, access, absolute, relative }) => {
  const movedAbsolute = path.join(root, 'probe', 'moved.txt'),
    realFstat = nodeFs.fstatSync;

  let injected = false,
    created = false,
    moved = false;

  let targetDev: bigint | undefined, targetIno: bigint | undefined;

  // The first writer-fd fstat throws the injected observation failure.
  // Contained cleanup then re-observes the still-open writer fd; on that
  // re-observation the created entry is moved away from its basename
  // (it stays linked, nlink 1, under the moved name). A missing basename
  // at that point is indistinguishable from verified removal in the old
  // code, which returned success and propagated the observation error
  // alone while the object survived untracked. The writer must instead
  // surface the named unresolved effect for the target, with the
  // observation failure as cause, and leave the moved object in place.
  function fstatSyncProbe(fd: number): nodeFs.Stats;
  function fstatSyncProbe(fd: number, options: { bigint: true }): nodeFs.BigIntStats;
  function fstatSyncProbe(fd: number, options?: { bigint?: boolean }): nodeFs.Stats | nodeFs.BigIntStats {
    if (injected && !moved && targetDev !== undefined && targetIno !== undefined) {
      try {
        const stats = realFstat(fd, { bigint: true });

        if (stats.dev === targetDev && stats.ino === targetIno) {
          moved = true;
          nodeFs.renameSync(absolute, movedAbsolute);
        }
      } catch {
        // Fall through to the real observation below; the assertions on
        // `moved` and the thrown error surface any failure to move.
      }
    }

    if (!injected && sameOpenedFile(fd, absolute, realFstat)) {
      try {
        const stats = realFstat(fd, { bigint: true });

        targetDev = stats.dev;
        targetIno = stats.ino;
      } catch {
        // Identity capture for the move trigger is best-effort here; the
        // injected throw below is the load-bearing behavior.
      }

      injected = true;
      throw new Error('injected initial identity observation failure');
    }

    return options === undefined ? realFstat(fd) : realFstat(fd, options);
  }

  const probe = spyOn(nodeFs, 'fstatSync').mockImplementation(fstatSyncProbe);

  let thrown: unknown;

  try {
    try {
      access.writeExclusiveOwned!(relative, 'partial\n', 'owned probe', () => {
        created = true;
      });
    } catch (error) {
      thrown = error;
    }
  } finally {
    probe.mockRestore();
  }

  expect(injected).toBe(true);
  expect(moved).toBe(true);
  expect(created).toBe(false);
  expect(thrown).toBeInstanceOf(Error);

  const message = thrown instanceof Error ? thrown.message : '';

  expect(message).toContain('could not be identity-observed after exclusive create');
  expect(message).toContain('unresolved storage effect remains at: ' + relative);

  const chain: unknown[] = [thrown];

  if (thrown instanceof Error) chain.push(thrown.cause);

  if (thrown instanceof AggregateError) {
    for (const entry of thrown.errors) {
      chain.push(entry);

      if (entry instanceof Error) chain.push(entry.cause);
    }
  }

  const chainText = chain.map((entry) => (entry instanceof Error ? entry.message : String(entry))).join(' | ');

  expect(chainText).toContain('injected initial identity observation failure');
  expect(existsSync(absolute)).toBe(false);
  expect(existsSync(movedAbsolute)).toBe(true);
});

const windowsRemoval = ownedArtifactCase(
  'vida-owned-qualification-',
  async ({ access, absolute, relative }) => {
    expect(access.writeExclusiveOwned).toBeInstanceOf(Function);
    expect(access.removeOwnedFile).toBeInstanceOf(Function);

    const { createRequire } = await import('node:module');
    const moduleRequire = createRequire(import.meta.url);
    const packageRoot = path.resolve(path.dirname(moduleRequire.resolve('@openclaw/fs-safe')), '..');

    const nativeModule: unknown = moduleRequire(path.join(packageRoot, 'dist', 'native.js'));
    const getNativeBinding: unknown = isRecord(nativeModule) ? nativeModule.getNativeBinding : undefined;
    const binding = isNativeBindingGetter(getNativeBinding) ? getNativeBinding() : undefined;

    expect(binding).toBeTruthy();
    const original = binding!['rootRemovalUnlink'];

    expect(original).toBeTypeOf('function');

    let created = false;

    binding!['rootRemovalUnlink'] = () => {
      throw new Error('tampered removal export');
    };

    try {
      expect(() =>
        access.writeExclusiveOwned!(relative, 'owned\n', 'owned probe', () => {
          created = true;
        }),
      ).toThrow(/qualified pinned native/u);
      expect(created).toBe(false);
      expect(existsSync(absolute)).toBe(false);
      expect(() =>
        access.removeOwnedFile!(
          relative,
          '{"birthtime_ns":"1","dev":"1","ino":"1","parent":{"birthtime_ns":"1","dev":"1","ino":"1"}}',
          null,
          'owned probe',
        ),
      ).toThrow(/qualified pinned native/u);
    } finally {
      binding!['rootRemovalUnlink'] = original;
    }

    const identity = access.writeExclusiveOwned!(relative, 'owned\n', 'owned probe', () => undefined);

    expect(access.removeOwnedFile!(relative, identity, null, 'owned probe')).toBe('removed');
    expect(existsSync(absolute)).toBe(false);
  },
  true,
);

export { ownedRemoval, parentDrift, identityFailure, movedBasename, windowsRemoval };
