import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureFsSafeNative, getFsSafeNativeConfig } from '@openclaw/fs-safe';
import { repositoryReadOnlyObservation, requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { expectRejection } from './helpers/expect-rejection.ts';

const windows = test.skipIf(process.platform !== 'win32');
const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function fixture() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'vida-directory-custody-')));
  roots.push(root);
  const access = requireSafeRepositoryAccess(root);

  if (!access.moveDirectoryNoReplaceAsync) throw new Error('directory capability absent');

  return { root, access, move: access.moveDirectoryNoReplaceAsync };
}

const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

const identity = (file: string) => {
  const s = lstatSync(file, { bigint: true });

  return [s.dev, s.ino, s.birthtimeNs, s.mode].map(String);
};

function checkDirectoryReads({ root, access }: ReturnType<typeof fixture>) {
  const observed = repositoryReadOnlyObservation(access);
  const directory = path.join(root, 'data');
  mkdirSync(path.join(directory, 'child'), { recursive: true });
  symlinkSync(directory, path.join(root, 'alias'), 'junction');

  expect(access.assertDirectory('.', 'root')).toBeUndefined();
  expect(access.listFiles('.', 'root')).toContain('data');
  expect(observed.listFiles('data', 'nested')).toEqual(['child']);
  expect(access.directoryIdentity('.', 'root')).not.toBe(access.directoryIdentity('data', 'nested'));

  for (const target of ['alias', 'alias/child']) {
    expect(() => access.assertDirectory(target, 'directory')).toThrow();
    expect(() => access.directoryIdentity(target, 'identity')).toThrow();
    expect(() => access.listFiles(target, 'list')).toThrow();
    expect(() => observed.listFiles(target, 'observe')).toThrow();
  }
}

windows(
  'moves the exact directory and preserves descendants and supported streams',
  async () => {
    const { root, access, move } = fixture();
    const source = path.join(root, 'source');
    mkdirSync(path.join(source, 'nested', 'empty'), { recursive: true });
    const file = path.join(source, 'nested', 'leaf');
    writeFileSync(file, Buffer.alloc(9 * 1024 * 1024, 0x5a));
    const streams: string[] = [];

    for (const entry of [source, file]) {
      try {
        writeFileSync(entry + ':custody', 'stream');
        streams.push(path.relative(root, entry));
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || !isStringValue(error.code)) throw error;
        const code = error.code;

        if (!['ENOTSUP', 'EOPNOTSUPP', 'EINVAL', 'ENOSYS'].includes(code)) throw error;
        console.log('ADS unsupported', entry, code);
      }
    }

    const entries = ['source', 'source/nested', 'source/nested/empty', 'source/nested/leaf'];
    const before = entries.map((entry) => identity(path.join(root, entry)));
    const hash = digest(file);
    const expected = access.directoryIdentity('source', 'source');
    expect(await move('source', 'target', expected, 'move')).toBe('moved');
    expect(existsSync(source)).toBe(false);
    expect(entries.map((entry) => identity(path.join(root, entry.replace(/^source/, 'target'))))).toEqual(before);
    expect(digest(path.join(root, 'target/nested/leaf'))).toBe(hash);

    for (const entry of streams)
      expect(readFileSync(path.join(root, entry.replace(/^source/, 'target')) + ':custody', 'utf8')).toBe('stream');
    expect(await move('source', 'target', expected, 'recovery')).toBe('already_moved');
  },
  90_000,
);

windows(
  'refuses collisions, stale identities and overlapping paths',
  async () => {
    const { root, access, move } = fixture();
    mkdirSync(path.join(root, 'source', 'nested'), { recursive: true });
    mkdirSync(path.join(root, 'foreign'));
    mkdirSync(path.join(root, 'target'));
    writeFileSync(path.join(root, 'source', 'data'), 'same');
    writeFileSync(path.join(root, 'foreign', 'data'), 'same');
    writeFileSync(path.join(root, 'target', 'data'), 'foreign');
    const expected = access.directoryIdentity('source', 'source');
    const foreign = access.directoryIdentity('foreign', 'foreign');

    const inventory = () =>
      ['source', 'source/nested', 'target', 'foreign'].map((entry) => identity(path.join(root, entry)));

    const before = inventory();

    for (const [target, expectedIdentity, label] of [
      ['target', expected, 'collision'],
      ['free', foreign, 'stale'],
      ['source/nested', expected, 'overlap'],
      ['SOURCE', expected, 'casefold'],
    ] as const) {
      await expectRejection(move('source', target, expectedIdentity, label));
      expect(inventory(), label).toEqual(before);
    }

    expect(readFileSync(path.join(root, 'target', 'data'), 'utf8')).toBe('foreign');
    expect(readFileSync(path.join(root, 'source', 'data'), 'utf8')).toBe('same');
    expect(existsSync(path.join(root, 'free'))).toBe(false);
  },
  90_000,
);

windows(
  'disabled provider refuses before effects and ordinary access remains available',
  async () => {
    const repository = fixture();
    const { root, access, move } = repository;
    mkdirSync(path.join(root, 'source'));
    writeFileSync(path.join(root, 'ordinary'), 'ordinary');
    const expected = access.directoryIdentity('source', 'source');
    const previous = getFsSafeNativeConfig();

    try {
      configureFsSafeNative({ mode: 'off' });
      await expectRejection(move('source', 'target', expected, 'disabled'));
    } finally {
      configureFsSafeNative(previous);
    }

    expect(existsSync(path.join(root, 'source'))).toBe(true);
    expect(existsSync(path.join(root, 'target'))).toBe(false);
    expect(access.directoryIdentity('source', 'after refusal')).toEqual(expected);
    expect(access.readText('ordinary', 'ordinary')).toBe('ordinary');
    checkDirectoryReads(repository);
  },
  90_000,
);
