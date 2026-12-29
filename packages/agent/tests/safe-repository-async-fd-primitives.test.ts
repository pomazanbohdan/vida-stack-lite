import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as fs from 'node:fs';
import * as promises from 'node:fs/promises';
import { rejectionReason } from './helpers/expect-rejection.ts';
import { expect, spyOn, test } from 'bun:test';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function withRepository(
  check: (access: ReturnType<typeof requireSafeRepositoryAccess>, root: string) => Promise<void>,
) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-async-fd-'));

  try {
    await check(requireSafeRepositoryAccess(root), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('Linux releases the opened root when descriptor path resolution fails', () =>
  withRepository(async (access, root) => {
    if (process.platform !== 'linux') return;

    const fault = new Error('root lookup failed');

    const probe = new Proxy(fs.realpathSync, {
      apply() {
        throw fault;
      },
    });

    const sync = spyOn(fs, 'realpathSync').mockImplementationOnce(probe);
    const pending = spyOn(promises, 'realpath').mockRejectedValueOnce(fault);
    let paths: string[];

    try {
      expect(() => access.directoryIdentity('.', 'root')).toThrow(fault);
      expect(await rejectionReason(access.writeExclusiveAsync('note.txt', 'data', 'write'))).toBe(fault);
      paths = [String(sync.mock.calls[0]?.[0]), String(pending.mock.calls[0]?.[0])];
    } finally {
      sync.mockRestore();
      pending.mockRestore();
    }

    for (const file of paths) {
      expect(file).toMatch(/^\/proc\/self\/fd\/\d+$/);
      expect(() => fs.fstatSync(Number(path.basename(file)))).toThrow(/EBADF/);
    }

    expect(fs.readdirSync(root)).toEqual([]);

    const cleanup = new Error('root close failed');
    const close = fs.closeSync;
    const lookup = spyOn(promises, 'realpath').mockRejectedValueOnce(fault);

    const release = spyOn(fs, 'closeSync').mockImplementationOnce((fd) => {
      close(fd);
      throw cleanup;
    });

    try {
      const failure = await rejectionReason(access.writeExclusiveAsync('note.txt', 'data', 'write'));
      expect(failure).toBeInstanceOf(AggregateError);
      expect(failure).toMatchObject({ cause: fault, errors: [fault, cleanup] });
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      lookup.mockRestore();
      release.mockRestore();
    }
  }));

test('writeExclusiveBytesAsync publishes complete bytes through the async seam', () =>
  withRepository(async (access, root) => {
    await access.writeExclusiveBytesAsync('payload.bin', Buffer.from([0, 255, 4, 7]), 'bytes');

    expect([...readFileSync(path.join(root, 'payload.bin'))]).toEqual([0, 255, 4, 7]);
  }));

test('writeExclusiveAsync round-trips string contents', () =>
  withRepository(async (access, root) => {
    await access.writeExclusiveAsync('note.txt', 'first write', 'note');

    expect(readFileSync(path.join(root, 'note.txt'), 'utf8')).toBe('first write');
  }));

test('writeExclusiveBytesAsync denies replacing an existing target (O_EXCL fail-closed)', () =>
  withRepository(async (access, root) => {
    await access.writeExclusiveBytesAsync('once.bin', Buffer.from([1]), 'once');

    await expect(access.writeExclusiveBytesAsync('once.bin', Buffer.from([2]), 'once-again')).rejects.toThrow();
    expect([...readFileSync(path.join(root, 'once.bin'))]).toEqual([1]);
  }));

test('ensureDirectoryAsync creates nested directories', () =>
  withRepository(async (access, root) => {
    await access.ensureDirectoryAsync('deep/nested/dir', 'nested');

    expect(statSync(path.join(root, 'deep/nested/dir')).isDirectory()).toBe(true);
    expect(access.fileExists('deep/nested/dir', 'nested')).toBe(true);
  }));

test('replaceAtomicAsync replaces on a matching hash and denies on a mismatch', () =>
  withRepository(async (access, root) => {
    await access.writeExclusiveAsync('state.json', 'initial', 'state');

    const multiChunk = 'a'.repeat(64 * 1024) + 'b';
    const identity = access.directoryIdentity('.', 'state root');
    await withRepository(async (other, otherRoot) => {
      fs.writeFileSync(path.join(otherRoot, 'state.json'), 'initial');
      expect(other.directoryIdentity('.', 'other root')).not.toBe(identity);
      await expect(
        other.replaceAtomicAsync('state.json', sha256('initial'), multiChunk, 'wrong root', identity),
      ).rejects.toThrow('repository root identity differs');
      expect(readFileSync(path.join(otherRoot, 'state.json'), 'utf8')).toBe('initial');
      expect(fs.readdirSync(otherRoot)).toEqual(['state.json']);
      await refuseChangedRootDescriptor(root, otherRoot, () =>
        access.replaceAtomicAsync('state.json', sha256('initial'), 'unexpected', 'opened root', identity),
      );
    });
    await access.replaceAtomicAsync('state.json', sha256('initial'), multiChunk, 'state-grow', identity);
    expect(readFileSync(path.join(root, 'state.json'), 'utf8')).toBe(multiChunk);
    await access.replaceAtomicAsync('state.json', sha256(multiChunk), 'replaced', 'state-replace');
    expect(readFileSync(path.join(root, 'state.json'), 'utf8')).toBe('replaced');

    await expect(access.replaceAtomicAsync('state.json', sha256('stale'), 'again', 'state-stale')).rejects.toThrow();
    expect(readFileSync(path.join(root, 'state.json'), 'utf8')).toBe('replaced');
  }));

test('concurrent writeExclusiveBytesAsync on one target publishes exactly one writer', () =>
  withRepository(async (access, root) => {
    const outcomes = await Promise.allSettled([
      access.writeExclusiveBytesAsync('race.bin', Buffer.from([1]), 'race-a'),
      access.writeExclusiveBytesAsync('race.bin', Buffer.from([2]), 'race-b'),
    ]);

    expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    const winner = outcomes[0].status === 'fulfilled' ? 1 : 2;
    expect([...readFileSync(path.join(root, 'race.bin'))]).toEqual([winner]);
  }));

type Replace = () => Promise<void>;

async function refuseChangedRootDescriptor(root: string, otherRoot: string, replace: Replace) {
  const initial = statSync(root, { bigint: true });
  const other = statSync(otherRoot, { bigint: true });
  const read = fs.fstatSync;

  const probe = new Proxy(read, {
    apply(stat, _receiver, args: Parameters<typeof fs.fstatSync>) {
      const current = read(args[0], { bigint: true });

      return current.dev === initial.dev && current.ino === initial.ino ? other : stat(...args);
    },
  });

  const spy = spyOn(fs, 'fstatSync').mockImplementation(probe);

  try {
    await expect(replace()).rejects.toThrow('opened root repository root identity differs');
  } finally {
    spy.mockRestore();
  }

  expect(readFileSync(path.join(root, 'state.json'), 'utf8')).toBe('initial');
  expect(fs.readdirSync(root)).toEqual(['state.json']);
}

async function failFirstObservation(file: string, replace: Replace) {
  const initial = statSync(file, { bigint: true });
  const read = fs.fstatSync;
  const fault = new Error('initial observation failed');
  let failed: number | undefined;

  const probe = new Proxy(read, {
    apply(stat, _receiver, args: Parameters<typeof fs.fstatSync>) {
      const current = read(args[0], { bigint: true });

      if (failed === undefined && current.dev === initial.dev && current.ino === initial.ino) {
        failed = args[0];
        throw fault;
      }

      return stat(...args);
    },
  });

  const spy = spyOn(fs, 'fstatSync').mockImplementation(probe);

  try {
    expect(await rejectionReason(replace())).toBe(fault);
  } finally {
    spy.mockRestore();
  }

  if (failed === undefined) throw new Error('target was never observed');

  const retired = failed;

  expect(() => read(retired)).toThrow(/EBADF/);
  expect(readFileSync(file, 'utf8')).toBe('initial');
}

async function failAfterRename(file: string, replace: Replace) {
  const initial = statSync(file, { bigint: true });
  const close = fs.closeSync;
  const fault = new Error('staged descriptor close failed');
  let retired: number | undefined;
  let reused: number | undefined;

  const spy = spyOn(fs, 'closeSync').mockImplementation((fd) => {
    const target =
      fs.readlinkSync('/proc/self/fd/' + fd) === file && fs.fstatSync(fd, { bigint: true }).ino !== initial.ino;

    close(fd);

    if (target && retired === undefined) {
      retired = fd;
      reused = fs.openSync('/dev/null', 'r');
      throw fault;
    }
  });

  try {
    expect(await rejectionReason(replace())).toBe(fault);
    expect(reused).toBe(retired);

    if (reused === undefined) throw new Error('close after rename was not observed');
    expect(fs.fstatSync(reused).isCharacterDevice()).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('replaced');
  } finally {
    spy.mockRestore();

    if (reused !== undefined && fs.existsSync('/proc/self/fd/' + reused)) close(reused);
  }
}

test('atomic replacement closes failed observations and never retries a retired descriptor', () =>
  withRepository(async (access, root) => {
    const file = path.join(root, 'state.json');
    const args = ['state.json', sha256('initial'), 'replaced', 'replace'] as const;
    const replace = () => access.replaceAtomicAsync(...args);

    fs.writeFileSync(file, 'initial');
    await failFirstObservation(file, replace);

    if (process.platform === 'linux') {
      const sync = async () => access.replaceAtomic(...args);

      await failFirstObservation(file, sync);
      await failAfterRename(file, sync);
      fs.writeFileSync(file, 'initial');
      await failAfterRename(file, replace);
      fs.writeFileSync(file, 'initial');
    }

    await replace();
    expect(readFileSync(file, 'utf8')).toBe('replaced');
    expect(fs.readdirSync(root)).toEqual(['state.json']);
  }));
