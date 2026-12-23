import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  requireSafeRepositoryAccess,
  SafeRepositoryLockContentionError,
  type ExclusiveRepositoryCreation,
  type SafeRepositoryAccess,
} from '../src/config/safe-repository-access.js';
import { isFunctionValue, isObjectValue } from '../src/contracts/predicate-primitives.js';

type Fixture = {
  readonly root: string;
  readonly access: SafeRepositoryAccess;
};

const roots: string[] = [];
const windowsOnlyTest = process.platform === 'win32' ? test : test.skip;

function fixture(): Fixture {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'runtime-exclusive-')));
  roots.push(root);

  return { root, access: requireSafeRepositoryAccess(root) };
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('exclusive creation preserves collisions and arbitrates competing creators', async () => {
  const { root, access } = fixture();
  expect(access.attested).toBe(true);
  const creator: ExclusiveRepositoryCreation = await access.prepareExclusiveCreation();
  await creator.ensureDirectory('nested/data', 'nested data');

  const results = await Promise.allSettled([
    creator.writeExclusive('nested/data/value.txt', 'one', 'value'),
    creator.writeExclusive('nested/data/value.txt', 'two', 'value'),
  ]);

  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const value = readFileSync(path.join(root, 'nested/data/value.txt'), 'utf8');
  expect(['one', 'two']).toContain(value);
  await Promise.resolve(
    expect(creator.writeExclusive('nested/data/value.txt', 'replacement', 'value')).rejects.toThrow(),
  );
  expect(readFileSync(path.join(root, 'nested/data/value.txt'), 'utf8')).toBe(value);
});

windowsOnlyTest('Windows no-replace move verifies the opened source and destination descriptors', async () => {
  const { root, access } = fixture();
  expect(access.attested).toBe(true);
  access.ensureDirectory('move', 'move directory');
  access.writeExclusive('move/source.bin', 'payload', 'move source');
  const expectedHash = createHash('sha256').update('payload').digest('hex');

  expect(await access.moveNoReplaceAsync('move/source.bin', 'move/target.bin', expectedHash, 'identity move')).toBe(
    'moved',
  );
  expect(existsSync(path.join(root, 'move/source.bin'))).toBe(false);
  expect(readFileSync(path.join(root, 'move/target.bin'), 'utf8')).toBe('payload');
  expect(await access.moveNoReplaceAsync('move/source.bin', 'move/target.bin', expectedHash, 'identity move')).toBe(
    'already_moved',
  );
});

test('exclusive creation and atomic replacement complete through the native descriptor closer', async () => {
  const { root, access } = fixture();
  const creator = await access.prepareExclusiveCreation();
  await creator.ensureDirectory('bridge/data', 'bridge data');
  await creator.writeExclusive('bridge/data/value.txt', 'first', 'bridge value');
  const firstHash = createHash('sha256').update('first').digest('hex');

  await access.replaceAtomicAsync('bridge/data/value.txt', firstHash, 'second', 'bridge replace');
  expect(readFileSync(path.join(root, 'bridge/data/value.txt'), 'utf8')).toBe('second');

  if (process.platform === 'win32') {
    const request = createRequire(import.meta.url);
    const nativeRequest = createRequire(realpathSync(request.resolve('@openclaw/fs-safe')));
    const binding: unknown = nativeRequest(nativeRequest.resolve('@openclaw/fs-safe-win32-x64-msvc'));

    if (!isObjectValue(binding)) throw new Error('fs-safe native binding is not an object');
    const descriptor = Object.getOwnPropertyDescriptor(binding, 'closeOwnedFd');
    expect(descriptor).toMatchObject({ configurable: false, writable: false });
    expect(isFunctionValue(descriptor?.value)).toBe(true);
  }
});

test('unsafe ancestors, outside targets and non-directory parents cannot receive writes', async () => {
  const { root, access } = fixture();
  const creator = await access.prepareExclusiveCreation();
  const outside = fixture().root;
  symlinkSync(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(path.join(root, 'parent-file'), 'preserve');

  for (const target of ['../escape.txt', '.git/config', 'linked/escape.txt', 'parent-file/value.txt']) {
    await Promise.resolve(expect(creator.writeExclusive(target, 'unsafe', 'unsafe target')).rejects.toThrow());
  }

  await Promise.resolve(expect(creator.ensureDirectory('linked/new', 'unsafe directory')).rejects.toThrow());
  expect(readdirSync(outside)).toEqual([]);
  expect(readFileSync(path.join(root, 'parent-file'), 'utf8')).toBe('preserve');
});

test('disabled live native capability fails before output even after provider creation', async () => {
  if (process.platform !== 'win32') return;
  const { root, access } = fixture();
  const creator = await access.prepareExclusiveCreation();
  const prior = process.env.FS_SAFE_NATIVE_MODE;
  process.env.FS_SAFE_NATIVE_MODE = 'off';

  try {
    await Promise.resolve(expect(access.prepareExclusiveCreation()).rejects.toThrow(/native provider/));
    await Promise.resolve(expect(creator.ensureDirectory('new', 'new directory')).rejects.toThrow(/native provider/));
    await Promise.resolve(
      expect(creator.writeExclusive('new.txt', 'new', 'new file')).rejects.toThrow(/native provider/),
    );
    expect(readdirSync(root)).toEqual([]);
  } finally {
    if (prior === undefined) delete process.env.FS_SAFE_NATIVE_MODE;
    else process.env.FS_SAFE_NATIVE_MODE = prior;
  }
});

test('oversized contents fail before destination creation', async () => {
  const { root, access } = fixture();
  const creator = await access.prepareExclusiveCreation();
  await Promise.resolve(
    expect(creator.writeExclusive('oversized.txt', 'x'.repeat(8 * 1024 * 1024 + 1), 'oversized')).rejects.toThrow(
      /bounded/,
    ),
  );
  expect(readdirSync(root)).toEqual([]);
});

test('resource sidecar locks preserve existing payloads and exclude concurrent holders', async () => {
  const { root, access } = fixture();
  const contender = requireSafeRepositoryAccess(root);
  const payload = '{"phase":"planned"}';
  access.writeExclusive('operation.json', payload, 'operation');
  let enter: () => void = () => undefined;
  let release: () => void = () => undefined;

  const enteredPromise = new Promise<void>((resolve) => {
    enter = resolve;
  });

  const releasePromise = new Promise<void>((resolve) => {
    release = resolve;
  });

  const holder = access.withExclusiveLockAsync('operation.json', 'operation', async () => {
    enter();
    await releasePromise;
    const expected = createHash('sha256').update(payload).digest('hex');
    await access.replaceAtomicAsync('operation.json', expected, '{"phase":"complete"}', 'operation');
  });

  await enteredPromise;

  try {
    expect(readFileSync(path.join(root, 'operation.json'), 'utf8')).toBe(payload);
    expect(existsSync(path.join(root, 'operation.json.lock'))).toBe(true);

    for (const caller of process.platform === 'win32' ? [access, contender] : [contender]) {
      await Promise.resolve(
        expect(
          caller.withExclusiveLockAsync('operation.json', 'contender', async () => {
            throw new Error('contender callback must not run');
          }),
        ).rejects.toThrow(
          process.platform === 'linux' ? SafeRepositoryLockContentionError : /EEXIST|file lock timeout|already held/,
        ),
      );
    }

    if (process.platform === 'linux') {
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          `
        const { requireSafeRepositoryAccess, SafeRepositoryLockContentionError } = await import('./src/config/safe-repository-access.ts');
        const access = requireSafeRepositoryAccess(process.argv[1]);
        try {
          await access.withExclusiveLockAsync('operation.json', 'child contender', async () => process.exit(9));
          process.exit(8);
        } catch (error) {
          if (!(error instanceof SafeRepositoryLockContentionError)) throw error;
        }
      `,
          root,
        ],
        { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 },
      );

      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
    }
  } finally {
    release();
    await holder;
  }

  expect(readFileSync(path.join(root, 'operation.json'), 'utf8')).toBe('{"phase":"complete"}');
  expect(existsSync(path.join(root, 'operation.json.lock'))).toBe(false);
  await Promise.resolve(
    expect(
      access.withExclusiveLockAsync('operation.json', 'throwing operation', async () => {
        throw new Error('operation failed');
      }),
    ).rejects.toThrow('operation failed'),
  );
  expect(existsSync(path.join(root, 'operation.json.lock'))).toBe(false);
  expect(readFileSync(path.join(root, 'operation.json'), 'utf8')).toBe('{"phase":"complete"}');
  await Promise.resolve(
    expect(contender.withExclusiveLockAsync('operation.json', 'new holder', async () => 'reacquired')).resolves.toBe(
      'reacquired',
    ),
  );
});

test('Linux resource locks recover only dead stale sidecars and preserve unsafe collisions', async () => {
  if (process.platform !== 'linux') return;
  const { root, access } = fixture();
  access.writeExclusive('operation.json', '{"phase":"planned"}', 'operation');
  const payload = readFileSync(path.join(root, 'operation.json'));
  const sidecar = path.join(root, 'operation.json.lock');
  const old = new Date(Date.now() - 60_000);
  writeFileSync(sidecar, JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: 2_147_483_647 }));
  utimesSync(sidecar, old, old);
  await Promise.resolve(
    expect(access.withExclusiveLockAsync('operation.json', 'stale operation', async () => 'recovered')).resolves.toBe(
      'recovered',
    ),
  );
  expect(existsSync(sidecar)).toBe(false);
  writeFileSync(sidecar, JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: process.pid }));
  utimesSync(sidecar, old, old);
  await Promise.resolve(
    expect(access.withExclusiveLockAsync('operation.json', 'live owner', async () => undefined)).rejects.toThrow(
      /owner is alive/,
    ),
  );
  rmSync(sidecar);
  const outside = fixture().root;
  const sentinel = path.join(outside, 'sentinel');
  writeFileSync(sentinel, 'preserve');
  symlinkSync(sentinel, sidecar);
  await Promise.resolve(
    expect(access.withExclusiveLockAsync('operation.json', 'symlink sidecar', async () => undefined)).rejects.toThrow(),
  );
  expect(readFileSync(sentinel, 'utf8')).toBe('preserve');
  rmSync(sidecar);
  linkSync(sentinel, sidecar);
  await Promise.resolve(
    expect(
      access.withExclusiveLockAsync('operation.json', 'hardlink sidecar', async () => undefined),
    ).rejects.toThrow(),
  );
  expect(readFileSync(sentinel, 'utf8')).toBe('preserve');
  rmSync(sidecar);
  symlinkSync(outside, path.join(root, 'linked'), 'dir');

  for (const target of ['../escape', '.git', '.git/config', 'linked/escape']) {
    await Promise.resolve(
      expect(access.withExclusiveLockAsync(target, 'unsafe resource', async () => undefined)).rejects.toThrow(),
    );
  }

  expect(readdirSync(outside)).toEqual(['sentinel']);
  expect(readFileSync(path.join(root, 'operation.json'))).toEqual(payload);
});

test('Linux resource locks preserve legal long UTF-8 basenames through release and reacquisition', async () => {
  if (process.platform !== 'linux') return;
  const { root, access } = fixture();

  for (const name of ['x'.repeat(194), 'x'.repeat(195), 'x'.repeat(239), 'x'.repeat(255), 'я'.repeat(127)]) {
    writeFileSync(path.join(root, name), 'preserved');
    await Promise.resolve(
      access.withExclusiveLockAsync(name, 'long resource', async () => {
        await Promise.resolve(
          expect(access.withExclusiveLockAsync(name, 'contender', async () => undefined)).rejects.toThrow(),
        );
        expect(readFileSync(path.join(root, name), 'utf8')).toBe('preserved');
      }),
    );
    expect(access.withExclusiveLock(name, 'reacquire', () => 'held')).toBe('held');
    expect(readdirSync(root)).toEqual([name]);
    rmSync(path.join(root, name));
  }
});
