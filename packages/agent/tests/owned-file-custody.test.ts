import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';

test('owned removal retains the observation error and closes its ancestors after leaf close fails', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'owned-close-')));

  try {
    const dir = path.join(root, 'probe');
    fs.mkdirSync(dir);
    const access = requireSafeRepositoryAccess(root);
    const relative = 'probe/item';
    const file = path.join(root, relative);
    const identity = access.writeExclusiveOwned!(relative, 'owned', 'create', () => undefined);

    const stat = fs.fstatSync,
      close = fs.closeSync;

    const leaf = fs.statSync(file, { bigint: true });
    const observed = new Error('leaf observation failed');
    const closed = new Error('leaf close failed');
    const released: bigint[] = [];
    let failedFd: number | undefined;
    let failure: unknown;

    function observe(fd: number): fs.Stats;
    function observe(fd: number, options: { bigint: true }): fs.BigIntStats;
    function observe(fd: number, options?: { bigint?: boolean }) {
      const current = stat(fd, { bigint: true });

      if (current.dev === leaf.dev && current.ino === leaf.ino) {
        failedFd = fd;
        throw observed;
      }

      return options === undefined ? stat(fd) : stat(fd, options);
    }

    const observation = spyOn(fs, 'fstatSync').mockImplementation(observe);

    const closure = spyOn(fs, 'closeSync').mockImplementation((fd) => {
      const current = stat(fd, { bigint: true });
      close(fd);

      if (failedFd !== undefined) {
        released.push(current.ino);

        if (fd === failedFd && current.ino === leaf.ino) throw closed;
      }
    });

    try {
      access.removeOwnedFile!(relative, identity, null, 'remove');
    } catch (error) {
      failure = error;
    } finally {
      closure.mockRestore();
      observation.mockRestore();
    }

    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw failure;
    expect(failure.errors).toEqual([observed, closed]);
    expect(failure.cause).toBe(closed);
    expect(released.filter((ino) => ino === leaf.ino)).toHaveLength(1);
    expect(released).toContain(fs.statSync(dir, { bigint: true }).ino);

    if (process.platform === 'win32')
      expect(released).toEqual([
        leaf.ino,
        fs.statSync(dir, { bigint: true }).ino,
        fs.statSync(root, { bigint: true }).ino,
      ]);
    expect(fs.readFileSync(file, 'utf8')).toBe('owned');
    expect(access.removeOwnedFile!(relative, identity, null, 'retry')).toBe('removed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('owned cleanup rejects malformed file and parent numbers and preserves the exact recorded spelling', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'owned-identity-')));

  try {
    const access = requireSafeRepositoryAccess(root);
    const file = 'item';
    const identity = access.writeExclusiveOwned!(file, 'original', 'create', () => undefined);
    const remove = (value: string) => access.removeOwnedFile!(file, value, null, 'cleanup');
    const parent = identity.indexOf('"parent":');

    expect(parent).toBeGreaterThan(0);

    for (const start of [0, parent]) {
      for (const key of ['dev', 'ino']) {
        const invalid = identity.slice(0, start) + identity.slice(start).replace('"' + key + '":"', '"' + key + '":"x');

        expect(() => remove(invalid)).toThrow('cleanup owned-file identity is invalid');
      }
    }

    const padded = identity.replace(/"ino":"-?/u, (prefix) => prefix + '0');

    expect(remove(padded)).toBe('foreign');
    expect(fs.readFileSync(path.join(root, file), 'utf8')).toBe('original');
    expect(remove(identity)).toBe('removed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
