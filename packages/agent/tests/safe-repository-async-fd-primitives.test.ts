import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'bun:test';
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

    await access.replaceAtomicAsync('state.json', sha256('initial'), 'replaced', 'state-replace');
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
