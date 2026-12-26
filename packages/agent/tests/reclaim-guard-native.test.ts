import { expect, test } from 'bun:test';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  requireSafeRepositoryAccess,
  SafeRepositoryLockContentionError,
  safeRepositoryProviderAvailable,
} from '../src/config/safe-repository-access.js';

const linuxTest = test.skipIf(process.platform !== 'linux' || !safeRepositoryProviderAvailable);
const staleTime = new Date(Date.now() - 60_000);
const lockBytes = JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: 2_147_483_647, label: 'fixture' });

function identity(file: string) {
  const { dev, ino } = lstatSync(file, { bigint: true });

  return { dev, ino };
}

function snapshot(lock: string) {
  const guard = lock + '.reclaim';
  const owner = path.join(guard, 'owner.json');

  return {
    lock: identity(lock),
    bytes: readFileSync(lock),
    guard: identity(guard),
    entries: readdirSync(guard).sort(),
    owner: lstatSync(owner, { throwIfNoEntry: false }) ? { ...identity(owner), bytes: readFileSync(owner) } : null,
  };
}

function age(filePath: string, when = staleTime): void {
  utimesSync(filePath, when, when);
}

function guardOwner(pid: number, token: string, when = staleTime) {
  return {
    schema: 'SafeRepositoryAccessReclaimGuard/v1',
    owner_pid: pid,
    owner_token: token.repeat(36),
    acquired_at: when.toISOString(),
  };
}

const deadOwner = (when = staleTime) => JSON.stringify(guardOwner(2_147_483_647, '1', when));

function exerciseNativeReclaimGuard(rootParent: string, prefix: string): void {
  const root = mkdtempSync(path.join(rootParent, prefix));
  let completed = false;

  try {
    const access = requireSafeRepositoryAccess(root);
    access.ensureDirectory('data', 'reclaim guard fixture data');
    const directory = path.join(root, 'data');

    const seed = (name: string, contents: string | undefined, when = staleTime) => {
      const lock = path.join(directory, name + '.lock');
      const guard = lock + '.reclaim';
      const owner = path.join(guard, 'owner.json');
      writeFileSync(lock, lockBytes);
      age(lock);
      mkdirSync(guard);

      if (contents !== undefined) {
        writeFileSync(owner, contents);
        age(owner, when);
      }

      age(guard, when);

      return { lock, guard, owner };
    };

    const { lock, guard, owner } = seed('probe.lock', deadOwner());

    for (const entry of [lock, guard, owner]) expect(lstatSync(entry).mtimeMs).toBeLessThan(Date.now() - 30_000);
    expect(access.withExclusiveLock('data/probe.lock', 'stale lock fixture', () => 'reclaimed')).toBe('reclaimed');
    expect(lstatSync(lock, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(guard, { throwIfNoEntry: false })).toBeUndefined();
    const young = new Date();

    for (const [name, contents, when] of [
      ['young-guard.lock', deadOwner(young), young],
      ['live-owner.lock', JSON.stringify(guardOwner(process.pid, '2')), staleTime],
      ['malformed-owner.lock', '{invalid json', staleTime],
      ['ownerless.lock', undefined, staleTime],
    ] as const) {
      const target = seed(name, contents, when);
      const before = snapshot(target.lock);
      expect(before.owner?.bytes.toString()).toBe(contents);
      expect(() => access.withExclusiveLock('data/' + name, 'preserved guard fixture', () => undefined)).toThrow(
        /reclaim/,
      );
      expect(snapshot(target.lock)).toEqual(before);
    }

    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else console.error(`native reclaim guard fixture retained at ${root}`);
  }
}

function exerciseNativeReleaseGuardCollision(rootParent: string, prefix: string): void {
  const root = mkdtempSync(path.join(rootParent, prefix));
  const access = requireSafeRepositoryAccess(root);
  access.ensureDirectory('data', 'release guard collision fixture data');
  const lock = path.join(root, 'data', 'release-collision.lock');
  const guard = lock + '.reclaim';
  const owner = path.join(guard, 'owner.json');
  const liveOwner = guardOwner(process.pid, '3');
  const liveOwnerBytes = JSON.stringify(liveOwner);
  const captured: ReturnType<typeof snapshot>[] = [];
  let returned = false;
  let releaseError: unknown;
  let result: string | undefined;

  try {
    try {
      result = access.withExclusiveLock('data/release-collision', 'release guard collision fixture', () => {
        const before = readFileSync(lock);
        const lockIdentity = identity(lock);
        mkdirSync(guard, { mode: 0o700 });
        writeFileSync(owner, liveOwnerBytes, { mode: 0o600 });
        age(guard);
        age(owner);
        const state = snapshot(lock);
        expect(state.bytes).toEqual(before);
        expect(state.lock).toEqual(lockIdentity);
        captured.push(state);

        return 'must not be returned';
      });
      returned = true;
    } catch (error) {
      releaseError = error;
    }

    expect(captured).toHaveLength(1);
    expect(returned).toBe(false);
    expect(result).toBeUndefined();
    expect(releaseError).toBeInstanceOf(Error);
    expect(releaseError).not.toBeInstanceOf(SafeRepositoryLockContentionError);
    expect(releaseError).toMatchObject({ code: 'SAFE_REPOSITORY_LOCK_RELEASE_INCOMPLETE' });
    const retained = snapshot(lock);
    expect(captured).toEqual([retained]);
    expect(JSON.parse(retained.bytes.toString())).toMatchObject({ owner_pid: process.pid });
    expect(retained.owner?.bytes.toString()).toBe(liveOwnerBytes);
    expect(JSON.parse(readFileSync(owner, 'utf8'))).toEqual(liveOwner);
  } finally {
    if (lstatSync(lock, { throwIfNoEntry: false }) === undefined) rmSync(root, { recursive: true, force: true });
    else console.error(`native release guard collision fixture retained with unresolved lock at ${root}`);
  }
}

linuxTest(
  'reclaims a stale native Linux lock in a /tmp fixture only with valid stale dead-owner guard evidence',
  () => {
    exerciseNativeReclaimGuard(tmpdir(), 'vida-reclaim-guard-native-');
  },
);

const packageTemp = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.tmp');

linuxTest(
  'reclaims a stale native Linux lock in writable package scratch only with valid stale dead-owner guard evidence',
  () => {
    mkdirSync(packageTemp, { recursive: true });
    exerciseNativeReclaimGuard(packageTemp, 'vida-reclaim-guard-native-');
  },
);

linuxTest('fails an owned native Linux lock release when its exact reclaim guard has a live owner', () => {
  exerciseNativeReleaseGuardCollision(tmpdir(), 'vida-release-guard-collision-');
});
