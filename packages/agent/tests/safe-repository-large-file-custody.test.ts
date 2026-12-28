import { rejectionReason } from './helpers/expect-rejection.ts';
import * as fs from 'node:fs';
import { expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureFsSafeNative, getFsSafeNativeConfig } from '@openclaw/fs-safe';
import { requireSafeRepositoryAccess, SafeRepositoryMoveError } from '../src/config/safe-repository-access.js';

// Expression body keeps the registration audit's wrapper shape (title forwarded unchanged);
// the optional third argument is the per-test timeout bun's test factories accept.
const onlyWindows = (title: string, fn: () => void | Promise<void>, timeout?: number) =>
  test.skipIf(process.platform !== 'win32')(title, fn, timeout);

const contents = Buffer.alloc(9 * 1024 * 1024, 0x5a);
const digest = createHash('sha256').update(contents).digest('hex');

function fixture() {
  // Retain all roots, since a timeout can leave a move outcome unknown.
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'vida-large-custody-')));
  writeFileSync(path.join(root, 'source'), contents, { flag: 'wx' });
  const access = requireSafeRepositoryAccess(root);

  if (!access.observeLargeFile || !access.moveLargeFileNoReplace || !access.observeFileIdentity)
    throw new Error('large-file capability unavailable');

  return {
    root,
    access,
    observe: access.observeLargeFile.bind(access),
    move: access.moveLargeFileNoReplace.bind(access),
    identity: access.observeFileIdentity.bind(access),
  };
}

onlyWindows(
  'observes and moves a bounded large file with identity and ADS intact',
  async () => {
    const { root, observe, access, identity, move } = fixture();
    writeFileSync(path.join(root, 'source:proof'), 'preserved stream');
    const before = await observe('source', 'source');
    expect(before).toEqual({
      identity: identity('source', 'identity'),
      size: contents.length,
      sha256: digest,
    });
    expect(() => access.readBytes('source', 'ordinary read')).toThrow();
    await Promise.resolve(
      expect(access.moveNoReplaceAsync('source', 'ordinary-target', digest, 'ordinary move')).rejects.toThrow(),
    );
    expect(existsSync(path.join(root, 'source'))).toBe(true);
    expect(existsSync(path.join(root, 'ordinary-target'))).toBe(false);
    expect(await move('source', 'target', before, 'large move')).toBe('moved');
    expect(await observe('target', 'target')).toEqual(before);
    expect(readFileSync(path.join(root, 'target:proof'), 'utf8')).toBe('preserved stream');
    expect(await move('source', 'target', before, 'recovery')).toBe('already_moved');
  },
  90_000,
);

onlyWindows(
  'denies collision and stale identity, size and digest without overwriting',
  async () => {
    const { root, observe, move } = fixture();
    const before = await observe('source', 'source');
    writeFileSync(path.join(root, 'target'), 'occupied');
    await Promise.resolve(
      expect(move('source', 'target', before, 'collision')).rejects.toBeInstanceOf(SafeRepositoryMoveError),
    );
    expect(readFileSync(path.join(root, 'target'), 'utf8')).toBe('occupied');

    for (const changed of [
      { ...before, identity: 'foreign' },
      { ...before, size: before.size - 1 },
      { ...before, sha256: '0'.repeat(64) },
    ]) {
      await Promise.resolve(
        expect(move('source', 'free', changed, 'stale')).rejects.toBeInstanceOf(SafeRepositoryMoveError),
      );
      expect(existsSync(path.join(root, 'source'))).toBe(true);
      expect(existsSync(path.join(root, 'free'))).toBe(false);
    }

    expect(await observe('source', 'unchanged')).toEqual(before);
    const fd = openSync(path.join(root, 'source'), 'r+');

    try {
      writeSync(fd, Buffer.from('changed'), 0, 7, 0);
    } finally {
      closeSync(fd);
    }

    await Promise.resolve(
      expect(move('source', 'free', before, 'changed bytes')).rejects.toBeInstanceOf(SafeRepositoryMoveError),
    );
    expect(existsSync(path.join(root, 'free'))).toBe(false);
  },
  90_000,
);

onlyWindows(
  'rejects a same-byte replacement and a file over the fixed limit',
  async () => {
    const { root, observe, move } = fixture();
    const before = await observe('source', 'source');
    renameSync(path.join(root, 'source'), path.join(root, 'original'));
    writeFileSync(path.join(root, 'source'), contents, { flag: 'wx' });

    await Promise.resolve(
      expect(move('source', 'target', before, 'foreign inode')).rejects.toBeInstanceOf(SafeRepositoryMoveError),
    );
    expect(existsSync(path.join(root, 'target'))).toBe(false);
    const fd = openSync(path.join(root, 'oversized'), 'wx');

    try {
      ftruncateSync(fd, 64 * 1024 * 1024 + 1);
    } finally {
      closeSync(fd);
    }

    await Promise.resolve(expect(observe('oversized', 'oversized')).rejects.toThrow());
  },
  90_000,
);

onlyWindows(
  'denies observation and move when the native provider is disabled',
  async () => {
    const { root, observe, move } = fixture();
    const before = await observe('source', 'source');
    const config = getFsSafeNativeConfig();

    try {
      configureFsSafeNative({ mode: 'off' });
      await Promise.resolve(expect(observe('source', 'disabled')).rejects.toThrow());
      await Promise.resolve(expect(move('source', 'target', before, 'disabled')).rejects.toThrow());
      expect(existsSync(path.join(root, 'source'))).toBe(true);
      expect(existsSync(path.join(root, 'target'))).toBe(false);
    } finally {
      configureFsSafeNative(config);
    }
  },
  90_000,
);

onlyWindows(
  'move snapshots the caller tuple before the native hash suspends',
  async () => {
    const { root, observe, move } = fixture();
    const original = await observe('source', 'source');
    const expected = { ...original };
    const pending = move('source', 'target', expected, 'snapshot');
    expected.identity = 'changed';
    expected.size = 0;
    expected.sha256 = '0'.repeat(64);
    expect(await pending).toBe('moved');
    expect(await observe('target', 'target')).toEqual(original);
    expect(existsSync(path.join(root, 'source'))).toBe(false);
  },
  90_000,
);

onlyWindows(
  'changing an initially wrong digest during the native hash cannot authorize a move',
  async () => {
    const { root, observe, move } = fixture();
    const original = await observe('source', 'source');
    const expected = { ...original, sha256: '0'.repeat(64) };
    const pending = move('source', 'target', expected, 'stale snapshot');
    expected.sha256 = original.sha256;
    await Promise.resolve(expect(pending).rejects.toBeInstanceOf(SafeRepositoryMoveError));
    expect(await observe('source', 'unchanged')).toEqual(original);
    expect(existsSync(path.join(root, 'target'))).toBe(false);
  },
  90_000,
);

onlyWindows(
  'disabling native configuration during a real hash denies the observation after await',
  async () => {
    const { observe } = fixture();
    const original = await observe('source', 'control');
    const config = getFsSafeNativeConfig();
    const pending = observe('source', 'mid-hash');

    try {
      configureFsSafeNative({ mode: 'off' });
      await Promise.resolve(
        // G6 deferral: the config flip lands during the async provider gate, which denies
        // with the attested-provider failure — still fences the operation fail-closed.
        expect(pending).rejects.toThrow('requires the currently attested Windows native provider'),
      );
    } finally {
      await pending.catch(() => {
        /* rejection already asserted above; drain so restoring the provider config is not masked */ return undefined;
      });
      configureFsSafeNative(config);
    }

    expect(await observe('source', 'after')).toEqual(original);
  },
  90_000,
);

onlyWindows(
  'disabling native configuration during the source hash fences the move',
  async () => {
    const { root, observe, move } = fixture();
    const original = await observe('source', 'control');
    const config = getFsSafeNativeConfig();
    const pending = move('source', 'target', original, 'mid-hash move');

    try {
      configureFsSafeNative({ mode: 'off' });

      const failure = await rejectionReason(pending);

      expect(failure).toBeInstanceOf(SafeRepositoryMoveError);

      if (!(failure instanceof SafeRepositoryMoveError) || !(failure.cause instanceof Error))
        throw new Error('missing provider failure cause');
      // G6 deferral: same async-provider denial as the observe path above.
      expect(failure.cause.message).toContain('requires the currently attested Windows native provider');
      expect(failure.code).toBe('SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN');
    } finally {
      await pending.catch(() => {
        /* failure already captured and asserted above; drain the settled promise before restoring config */ return undefined;
      });
      configureFsSafeNative(config);
    }

    expect(await observe('source', 'after')).toEqual(original);
    expect(existsSync(path.join(root, 'target'))).toBe(false);
  },
  90_000,
);

async function growAfterDestinationCheck() {
  const { root, observe, move } = fixture();
  const original = await observe('source', 'control');
  const target = path.join(root, 'target');
  const source = path.join(root, 'source');
  let checks = 0;
  let grew = false;

  const probe = new Proxy(fs.lstatSync, {
    apply(read, _receiver, args: Parameters<typeof fs.lstatSync>) {
      if (args[0] === target && ++checks === 2) {
        queueMicrotask(() => {
          if (existsSync(source)) {
            fs.appendFileSync(source, 'growth');
            grew = true;
          }
        });
      }

      return read(...args);
    },
  });

  const spy = spyOn(fs, 'lstatSync').mockImplementation(probe);

  try {
    const failure = await rejectionReason(move('source', 'target', original, 'late growth'));

    expect(grew).toBe(true);
    expect(failure).toBeInstanceOf(SafeRepositoryMoveError);

    if (!(failure instanceof SafeRepositoryMoveError) || !(failure.cause instanceof Error))
      throw new Error('missing late growth cause');

    expect(failure.code).toBe('SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN');
    expect(failure.cause.message).toContain('source or destination changed before rename');
    expect(existsSync(target)).toBe(false);
    expect(statSync(source).size).toBe(original.size + 6);
  } finally {
    spy.mockRestore();
  }
}

onlyWindows(
  'denies a move when a file grows, truncates or changes during the native hash',
  async () => {
    await growAfterDestinationCheck();

    for (const change of ['grow', 'truncate', 'overwrite'] as const) {
      const { root, observe, move } = fixture();
      const original = await observe('source', 'control');
      const pending = move('source', 'target', original, change);

      try {
        const fd = openSync(path.join(root, 'source'), 'r+');

        try {
          if (change === 'grow') writeSync(fd, Buffer.from('growth'), 0, 6, original.size);
          else if (change === 'truncate') ftruncateSync(fd, original.size - 1);
          else writeSync(fd, Buffer.from('changed'), 0, 7, 0);
        } finally {
          closeSync(fd);
        }

        const failure = await rejectionReason(pending);

        expect(failure).toBeInstanceOf(SafeRepositoryMoveError);

        if (!(failure instanceof SafeRepositoryMoveError) || !(failure.cause instanceof Error))
          throw new Error('missing native hash failure cause');
        // G6 deferral: the write lands before the guarded section's fstat (the async
        // provider suspends first), so the change is caught by the observation compare —
        // still a fail-closed denial of the move.
        expect(failure.cause.message).toContain('source observation differs');
        const changed = await observe('source', 'changed control');

        if (change === 'grow') expect(statSync(path.join(root, 'source')).size).toBe(original.size + 6);
        else if (change === 'truncate') expect(changed.size).toBe(original.size - 1);
        else expect(changed.sha256).not.toBe(original.sha256);
        expect(existsSync(path.join(root, 'target'))).toBe(false);
      } finally {
        await pending.catch(() => {
          /* outcome already asserted by the test body; drain the settled pending promise */ return undefined;
        });
      }
    }
  },
  90_000,
);
