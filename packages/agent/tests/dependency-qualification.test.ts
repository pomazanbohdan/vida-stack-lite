import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/canonical-json-core.js';
import {
  detectSafeRepositoryAccess,
  SafeRepositoryLockContentionError,
  safeRepositoryProviderAvailable,
} from '../src/config/safe-repository-access.js';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

test('canonical wire bytes preserve Unicode ordering, number boundaries, and rejection semantics', () => {
  const value = { '\ufffd': 'replacement', '\ud83d\ude00': 'astral', a: [1e-7, 0.25, Number.MAX_SAFE_INTEGER] };
  const wire = '{"a":[1e-7,0.25,9007199254740991],"😀":"astral","�":"replacement"}';
  expect(canonicalJson(value)).toBe(wire);
  expect(canonicalJsonDigest(value)).toBe(sha256(wire));
  const parsedWire: unknown = JSON.parse(wire);
  expect(canonicalJson(parsedWire)).toBe(wire);
  expect(() => canonicalJson('\ud800')).toThrow(/surrogate/i);
  expect(() => canonicalJson({ '\udfff': 'invalid key' })).toThrow(/surrogate/i);
});

test('upgraded native provider preserves exclusive creation, CAS failure, lock ownership, and atomic publication', async () => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'vida-dependency-qualification-')));
  let verified = false;

  try {
    expect(safeRepositoryProviderAvailable).toBe(true);
    const access = detectSafeRepositoryAccess(root);
    access.assertAvailable();
    const state = () => readFileSync(path.join(root, 'state.json'), 'utf8');
    await access.writeExclusiveAtomicAsync('state.json', 'before', 'dependency qualification');
    await rejects(access.writeExclusiveAtomicAsync('state.json', 'overwrite', 'exclusive contender'));
    expect(state()).toBe('before');
    const image = Uint8Array.of(0, 0xff, 0x80, 0x0d, 0x0a, 0);
    await access.writeExclusiveAtomicAsync('workflow.sqlite', image, 'workflow image');
    await rejects(access.writeExclusiveAtomicAsync('workflow.sqlite', Uint8Array.of(1, 2, 3), 'binary competitor'));
    expect(readFileSync(path.join(root, 'workflow.sqlite'))).toEqual(Buffer.from(image));
    await rejects(
      access.replaceAtomicAsync('state.json', sha256('wrong'), 'after', 'stale CAS'),
      /hash|content change/i,
    );
    expect(state()).toBe('before');
    await access.withExclusiveLockAsync('state.json', 'owner', async () => {
      if (process.platform === 'win32') {
        await rejects(
          access.withExclusiveLockAsync('state.json', 'contender', async () => undefined),
          /EEXIST|file lock timeout|already held/,
        );
      } else {
        // Linux queues async contenders behind this owner. Probe the live lock synchronously.
        expect(() => access.withExclusiveLock('state.json', 'contender', () => undefined)).toThrow(
          SafeRepositoryLockContentionError,
        );
      }
    });
    expect(readdirSync(root).sort()).toEqual(['state.json', 'workflow.sqlite']);
    expect(await access.withExclusiveLockAsync('state.json', 'reacquire', async () => 'held')).toBe('held');

    if (process.platform === 'win32') {
      await access.replaceAtomicAsync('state.json', sha256('before'), 'after', 'matching CAS');
    } else {
      const receipt = access.compareReserveReplace('state.json', sha256('before'), 'after', 'matching CAS');
      expect(receipt.status).toBe('applied');
      expect(receipt.result_hash).toBe(sha256('after'));
    }

    expect(state()).toBe('after');
    expect(readFileSync(path.join(root, 'workflow.sqlite'))).toEqual(Buffer.from(image));
    expect(readdirSync(root).sort()).toEqual(['state.json', 'workflow.sqlite']);
    verified = true;
  } finally {
    if (verified) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Unverified dependency fixture preserved: ${root}\n`);
  }
}, 30_000);
