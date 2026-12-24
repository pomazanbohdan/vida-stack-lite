import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'bun:test';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';

/**
 * Await-safe fd primitive family coverage (tsuka-async G2): the converted async
 * seams must preserve the sync surface's fail-closed behavior end to end through
 * the public members. Platform-gated Linux primitives keep their coverage in the
 * existing Linux simulation suites (DESIGN §risks: Windows host is the test bed).
 */
function createRepositoryFixture(): string {
  return mkdtempSync(path.join(tmpdir(), 'vida-async-fd-'));
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

test('writeExclusiveBytesAsync publishes complete bytes through the async seam', async () => {
  const root = createRepositoryFixture();

  try {
    const access = requireSafeRepositoryAccess(root);
    await access.writeExclusiveBytesAsync('payload.bin', Buffer.from([0, 255, 4, 7]), 'bytes');

    expect([...readFileSync(path.join(root, 'payload.bin'))]).toEqual([0, 255, 4, 7]);
  } finally {
    cleanup(root);
  }
});

test('writeExclusiveAsync round-trips string contents', async () => {
  const root = createRepositoryFixture();

  try {
    const access = requireSafeRepositoryAccess(root);
    await access.writeExclusiveAsync('note.txt', 'first write', 'note');

    expect(readFileSync(path.join(root, 'note.txt'), 'utf8')).toBe('first write');
  } finally {
    cleanup(root);
  }
});

test('writeExclusiveBytesAsync denies replacing an existing target (O_EXCL fail-closed)', async () => {
  const root = createRepositoryFixture();

  try {
    const access = requireSafeRepositoryAccess(root);
    await access.writeExclusiveBytesAsync('once.bin', Buffer.from([1]), 'once');

    await expect(access.writeExclusiveBytesAsync('once.bin', Buffer.from([2]), 'once-again')).rejects.toThrow();
    expect([...readFileSync(path.join(root, 'once.bin'))]).toEqual([1]);
  } finally {
    cleanup(root);
  }
});

test('ensureDirectoryAsync creates nested directories', async () => {
  const root = createRepositoryFixture();

  try {
    const access = requireSafeRepositoryAccess(root);
    await access.ensureDirectoryAsync('deep/nested/dir', 'nested');

    expect(access.fileExists('deep/nested/dir', 'nested')).toBe(true);
  } finally {
    cleanup(root);
  }
});

test('replaceAtomicAsync replaces on a matching hash and denies on a mismatch', async () => {
  const root = createRepositoryFixture();

  try {
    const access = requireSafeRepositoryAccess(root);
    await access.writeExclusiveAsync('state.json', 'initial', 'state');

    await access.replaceAtomicAsync('state.json', sha256('initial'), 'replaced', 'state-replace');
    expect(readFileSync(path.join(root, 'state.json'), 'utf8')).toBe('replaced');

    await expect(access.replaceAtomicAsync('state.json', sha256('stale'), 'again', 'state-stale')).rejects.toThrow();
    expect(readFileSync(path.join(root, 'state.json'), 'utf8')).toBe('replaced');
  } finally {
    cleanup(root);
  }
});

test('concurrent writeExclusiveBytesAsync on one target publishes exactly one writer', async () => {
  const root = createRepositoryFixture();

  try {
    const access = requireSafeRepositoryAccess(root);

    const outcomes = await Promise.allSettled([
      access.writeExclusiveBytesAsync('race.bin', Buffer.from([1]), 'race-a'),
      access.writeExclusiveBytesAsync('race.bin', Buffer.from([2]), 'race-b'),
    ]);

    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    expect(fulfilled.length).toBe(1);

    expect(outcomes.filter((outcome) => outcome.status === 'rejected').length).toBe(1);
    expect([...readFileSync(path.join(root, 'race.bin'))].length).toBe(1);
  } finally {
    cleanup(root);
  }
});
