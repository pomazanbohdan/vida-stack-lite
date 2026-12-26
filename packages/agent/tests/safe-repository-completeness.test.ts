import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FsSafeError } from '@openclaw/fs-safe/errors';
import { __setFsSafeTestHooksForTest } from '@openclaw/fs-safe/test-hooks';
import * as realFsSafeAdvanced from '@openclaw/fs-safe/advanced';
import * as realFsSafeFileLock from '@openclaw/fs-safe/file-lock';
import type { FileLockAcquireOptions } from '@openclaw/fs-safe/file-lock';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { replacementBinding, type ReplacementBinding } from './helpers/fs-safe-native-binding.ts';

type LockFailureKind =
  | 'replacement'
  | 'identity-present'
  | 'junction'
  | 'hardlink'
  | 'permission'
  | 'wrong-syscall'
  | 'outside'
  | 'untyped'
  | 'root-replaced';

const windows = process.platform === 'win32';
const isolated = process.env.SAFE_REPOSITORY_COMPLETENESS_ISOLATED === '1';
const marker = 'BUN_TEST_SUITE_COMPLETE:safe repository access completeness';

if (windows && !isolated) {
  test('runs safe repository completeness in an isolated Bun process', () => {
    const child = spawnSync(process.execPath, ['test', 'tests/safe-repository-completeness.test.ts'], {
      cwd: process.cwd(),
      env: { ...process.env, SAFE_REPOSITORY_COMPLETENESS_ISOLATED: '1' },
      encoding: 'utf8',
      timeout: 120_000,
    });

    if (!child.error && !child.signal && Number.isInteger(child.status) && child.status !== 0)
      console.error(`${child.stdout}\n${child.stderr}`);
    expect(child.error).toBeUndefined();
    expect(child.signal).toBe(null);
    expect(child.status).toBe(0);
    expect(`${child.stdout ?? ''}\n${child.stderr ?? ''}`).toContain(marker);
  }, 180_000);
}

const roots: string[] = [];
let denyPackage = false;
let lockFault: { target: string; afterAcquisition?: () => () => void; afterRelease?: () => never } | undefined;
const realOpenRootFileSync = realFsSafeAdvanced.openRootFileSync;
const realWithFileLock = realFsSafeFileLock.withFileLock;

if (windows && isolated) {
  void mock.module('@openclaw/fs-safe/advanced', () => ({
    ...realFsSafeAdvanced,
    openRootFileSync: (options: Parameters<typeof realFsSafeAdvanced.openRootFileSync>[0]) => {
      if (denyPackage && options.boundaryLabel === 'fs-safe package attestation') return { ok: false };

      return realOpenRootFileSync(options);
    },
  }));
  void mock.module('@openclaw/fs-safe/file-lock', () => ({
    ...realFsSafeFileLock,
    withFileLock: async <T, Payload extends Record<string, unknown>>(
      target: string,
      options: FileLockAcquireOptions<Payload>,
      run: () => Promise<T>,
    ): Promise<T> => {
      const fault = lockFault?.target === target ? lockFault : undefined;

      const value = await realWithFileLock(target, options, async () => {
        const restore = fault?.afterAcquisition?.();

        try {
          return await run();
        } finally {
          restore?.();
        }
      });

      fault?.afterRelease?.();

      return value;
    },
  }));
}

const { detectSafeRepositoryAccess, requireSafeRepositoryAccess, safeRepositoryProviderAvailable } =
  await import('../src/config/safe-repository-access.ts');

const safeRepositorySuite = windows && !isolated ? describe.skip : describe;

function root(): string {
  const created = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-safe-')));
  roots.push(created);

  return created;
}

afterEach(() => {
  denyPackage = false;
  lockFault = undefined;
  __setFsSafeTestHooksForTest(undefined);

  for (const owned of roots.splice(0).reverse()) fs.rmSync(owned, { recursive: true, force: true });
});

function deleted(base: string) {
  return Object.assign(new Error('deleted opened file'), {
    code: 'EPERM',
    syscall: 'stat',
    path: path.join(path.parse(base).root, '$Extend', '$Deleted', 'fixture'),
  });
}

function lockFixture() {
  const base = root();
  const access = requireSafeRepositoryAccess(base);
  const sidecar = path.join(base, 'resource.lock');
  const calls = mock(async () => 1);
  const acquire = () => access.withExclusiveLockAsync('resource', 'fixture', calls);
  fs.writeFileSync(sidecar, '{}');

  function deny(failure: Error, change?: () => void) {
    __setFsSafeTestHooksForTest({
      afterOpen(file) {
        if (path.resolve(file) !== sidecar) return;
        change?.();
        throw failure;
      },
    });

    return rejectionReason(acquire());
  }

  return { base, sidecar, acquire, calls, deny };
}

const mismatch = () => new FsSafeError('path-mismatch', 'opened file disappeared');

function lockFailure(kind: LockFailureKind, base: string, sidecar: string) {
  if (kind === 'identity-present') return mismatch();

  if (kind === 'outside') return new FsSafeError('outside-workspace', 'outside');

  if (kind === 'untyped') return Object.assign(new Error('untyped'), { code: 'path-mismatch' });

  if (kind === 'permission' || kind === 'wrong-syscall')
    return Object.assign(new Error(kind), {
      code: 'EPERM',
      syscall: kind === 'permission' ? 'stat' : 'open',
      path: sidecar,
    });

  return deleted(base);
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const read = (base: string, file: string) => fs.readFileSync(path.join(base, file), 'utf8');

type Drift = 'root' | 'attestation';

function race(drift: Drift) {
  const fixture = root();
  const directory = drift === 'root' ? path.join(fixture, 'root') : fixture;
  const original = drift === 'root' ? path.join(fixture, 'moved') : fixture;

  if (drift === 'root') fs.mkdirSync(directory);
  const access = requireSafeRepositoryAccess(directory);

  function interrupt() {
    if (drift === 'attestation') {
      denyPackage = true;

      return;
    }

    expect(path.dirname(path.resolve(directory))).toBe(fixture);
    expect(path.dirname(path.resolve(original))).toBe(fixture);
    fs.renameSync(directory, original);
    fs.mkdirSync(directory);
  }

  function absent(...files: string[]) {
    for (const base of new Set([directory, original]))
      for (const file of files) expect(fs.existsSync(path.join(base, file))).toBe(false);
  }

  const error =
    drift === 'root'
      ? /root.*(changed|identity)/
      : /fs-safe package (?:file is unsafe|attestation root boundary rejected)/;

  return { access, directory, original, interrupt, absent, error };
}

async function creatorDenial(mode: 'write' | 'mkdir', drift: Drift) {
  if (!windows) return;

  const { access, interrupt, absent, error } = race(drift);
  const creator = await access.prepareExclusiveCreation();

  if (drift === 'attestation') interrupt();
  const target = mode === 'write' ? 'target.txt' : 'target';

  const pending =
    mode === 'write'
      ? creator.writeExclusive(target, 'owned fixture', 'owned file')
      : creator.ensureDirectory(target, 'owned directory');

  if (drift === 'root') queueMicrotask(interrupt);
  await expectRejection(pending, error);
  absent(target);
}

async function cachedDenial(mode: 'create' | 'lock' | 'replace', drift: Drift) {
  if (!windows) return;

  const { access, directory, original, interrupt, absent, error } = race(drift);
  const payload = path.join(directory, 'payload.txt');

  if (drift === 'root') fs.writeFileSync(payload, 'before');
  await access.prepareExclusiveCreation();

  if (drift === 'attestation') fs.writeFileSync(payload, 'before');
  let calls = 0;

  const pending = {
    create: () => access.writeExclusiveAtomicAsync('created.txt', 'after', 'owned create'),
    lock: () => access.withExclusiveLockAsync('resource', 'owned lock', async () => ++calls),
    replace: () => access.replaceAtomicAsync('payload.txt', sha('before'), 'after', 'owned CAS'),
  }[mode]();

  queueMicrotask(interrupt);
  await expectRejection(pending, error);
  expect(calls).toBe(0);
  expect(read(original, 'payload.txt')).toBe('before');
  absent('created.txt', 'resource.lock', 'payload.txt.cas.lock.lock');

  if (drift === 'root') expect(fs.existsSync(payload)).toBe(false);
}

safeRepositorySuite('safe repository access completeness', () => {
  afterAll(() => process.stdout.write(marker + '\n'));
  test('Windows reused creator retains exclusive writes and collision denial', async () => {
    if (!windows) return;

    const base = root(),
      creator = await requireSafeRepositoryAccess(base).prepareExclusiveCreation();

    await creator.ensureDirectory('data', 'owned directory');
    await creator.writeExclusive('data/one.txt', 'one', 'owned first file');
    await creator.writeExclusive('data/two.txt', 'two', 'owned second file');
    await expectRejection(creator.writeExclusive('data/one.txt', 'changed', 'existing file'));
    expect(read(base, 'data/one.txt')).toBe('one');
    expect(read(base, 'data/two.txt')).toBe('two');
  });

  test.each(['write', 'mkdir'] as const)('Windows cached-await root replacement denies %s before effects', (mode) =>
    creatorDenial(mode, 'root'),
  );

  test.each(['write', 'mkdir'] as const)(
    'Windows reused creator denies unavailable package attestation before %s',
    (mode) => creatorDenial(mode, 'attestation'),
  );

  test.each(['create', 'lock', 'replace'] as const)('Windows cached %s denies attestation drift during await', (mode) =>
    cachedDenial(mode, 'attestation'),
  );

  test.each(['create', 'lock', 'replace'] as const)('Windows cached %s denies root replacement during await', (mode) =>
    cachedDenial(mode, 'root'),
  );

  test.each(['deleted', 'identity'] as const)(
    'Windows missing %s lock is contention before callback entry',
    async (kind) => {
      if (!windows) return;

      const { base, sidecar, calls, acquire, deny } = lockFixture();
      const failure = kind === 'identity' ? mismatch() : deleted(base);
      fs.writeFileSync(path.join(base, 'resource'), 'protected payload');
      expect(await deny(failure, () => fs.unlinkSync(sidecar))).toMatchObject({
        code: 'file_lock_timeout',
        cause: failure,
      });
      expect(calls).not.toHaveBeenCalled();
      __setFsSafeTestHooksForTest(undefined);
      expect(await acquire()).toBe(1);
      expect(calls).toHaveBeenCalledTimes(1);
      expect(read(base, 'resource')).toBe('protected payload');
    },
  );

  test.each<LockFailureKind>([
    'replacement',
    'identity-present',
    'junction',
    'hardlink',
    'permission',
    'wrong-syscall',
    'outside',
    'untyped',
    'root-replaced',
  ])('Windows %s lock failure remains denied', async (kind) => {
    if (!windows) return;

    const { base, sidecar, calls, deny } = lockFixture();
    const other = path.join(base, 'other');
    const moved = base + '-moved';
    const failure = lockFailure(kind, base, sidecar);
    fs.writeFileSync(other, 'other payload');

    const observed = await deny(failure, () => {
      if (kind !== 'identity-present') fs.unlinkSync(sidecar);

      if (kind === 'replacement') fs.writeFileSync(sidecar, 'replacement');

      if (kind === 'junction') {
        const directory = path.join(base, 'linked-directory');
        fs.mkdirSync(directory);
        fs.symlinkSync(directory, sidecar, 'junction');
      }

      if (kind === 'hardlink') fs.linkSync(other, sidecar);

      if (kind === 'root-replaced') {
        expect(path.dirname(moved)).toBe(path.dirname(base));
        expect(fs.existsSync(moved)).toBe(false);
        fs.renameSync(base, moved);
        roots.push(moved);
        fs.mkdirSync(base);
      }
    });

    expect(observed).toBe(failure);
    expect(calls).not.toHaveBeenCalled();
    expect(read(kind === 'root-replaced' ? moved : base, 'other')).toBe('other payload');
  });

  test.each(['callback', 'release'] as const)(
    'Windows %s errors never become acquisition contention',
    async (stage) => {
      if (!windows) return;

      const base = root();
      const target = path.join(base, 'resource');
      const failure = deleted(base);

      const callback = mock(async () => {
        if (stage === 'callback') throw failure;

        return 'effect occurred';
      });

      if (stage === 'release') {
        lockFault = {
          target,
          afterRelease: () => {
            expect(fs.existsSync(target + '.lock')).toBe(false);
            throw failure;
          },
        };
      }

      const pending = requireSafeRepositoryAccess(base).withExclusiveLockAsync('resource', 'fixture', callback);
      expect(await rejectionReason(pending)).toBe(failure);
      expect(callback).toHaveBeenCalledTimes(1);
    },
  );

  function remove(access: ReturnType<typeof detectSafeRepositoryAccess>, file: string, before: string) {
    if (windows) {
      expect(() => access.removeFile(file, 'file')).toThrow(/parent-handle delete/);
      expect(access.readText(file, 'file')).toBe(before);
    } else {
      access.removeFile(file, 'file');
      expect(access.fileExists(file, 'file')).toBe(false);
    }
  }

  test('provider exposes its native binding and truthful platform assurance', async () => {
    const base = root();
    const access = requireSafeRepositoryAccess(base);
    expect(safeRepositoryProviderAvailable).toBe(true);
    expect(access).toMatchObject({
      schema: 'SafeRepositoryAccess/v1',
      repository_root: base,
      attested: true,
      ...(windows
        ? {
            provider: 'fs-safe-windows',
            containment: 'best-effort',
            filesystem: 'unknown',
            directory_sync: 'unsupported',
          }
        : { provider: 'linux-proc-fd', ancestor_binding: 'directory-handle', atomic_replace: 'fsync-temp-rename' }),
    });
    expect(access.assertAvailable()).toBeUndefined();

    fs.writeFileSync(path.join(base, 'value.txt'), 'before');
    expect(access.readText('value.txt', 'value file')).toBe('before');
    expect(access.readBytes('value.txt', 'value file').toString('utf8')).toBe('before');
    expect(access.fileExists('value.txt', 'value file')).toBe(true);
    expect(access.fileExists('missing.txt', 'missing file')).toBe(false);

    expect(await access.ensureDirectoryAsync('data', 'data directory')).toBeDefined();
    expect(await access.writeExclusiveAsync('data/value.txt', 'after', 'value file')).toBeUndefined();
    expect(await access.withExclusiveLockAsync('data/async.lock', 'async lock', async () => 'result')).toBe('result');
    expect(() => access.ensureDirectory('data', 'data directory')).not.toThrow();

    remove(access, 'data/value.txt', 'after');

    expect(access.readText('value.txt', 'value file')).toBe('before');
  });

  test('native CAS replaces only the expected bytes', async () => {
    const base = root();
    const access = requireSafeRepositoryAccess(base);
    fs.writeFileSync(path.join(base, 'race.txt'), 'original');

    const replace = (value: string) => access.replaceAtomicAsync('race.txt', sha('original'), value, 'race file');
    expect(await replace('replacement')).toBeUndefined();
    expect(access.readText('race.txt', 'race file')).toBe('replacement');
    await expectRejection(replace('second'), /stale/);
    expect(access.readText('race.txt', 'race file')).toBe('replacement');
  });

  function replacement(file: string) {
    const base = root();
    const access = requireSafeRepositoryAccess(base);
    const target = path.join(base, file);
    fs.writeFileSync(target, 'before');
    const replace = () => access.replaceAtomicAsync(file, sha('before'), 'after', 'fixture CAS');

    return { base, access, target, replace };
  }

  function inject(target: string, configure: (binding: ReplacementBinding, original: ReplacementBinding) => void) {
    const binding = replacementBinding();
    const original = { openBeneath: binding.openBeneath, renameReplace: binding.renameReplace };
    lockFault = {
      target: target + '.cas.lock',
      afterAcquisition: () => {
        configure(binding, original);

        return () => {
          Object.assign(binding, original);
        };
      },
    };
  }

  test('Windows rename exceptions after native commit are non-retryable unknown outcomes', async () => {
    if (!windows) return;
    const { target, access, replace } = replacement('fault.txt');
    inject(target, (binding, { renameReplace }) => {
      binding.renameReplace = (...args) => {
        renameReplace(...args);
        throw new Error('injected post-rename fault');
      };
    });
    await expectRejection(replace(), /outcome unknown.*retry prohibited.*injected post-rename fault/);
    expect(access.readText('fault.txt', 'fault file')).toBe('after');
  });

  test('Windows replacement rejects a hardlinked target without changing either name', async () => {
    if (!windows) return;
    const { base, target, replace } = replacement('original.txt');
    fs.linkSync(target, path.join(base, 'alias.txt'));
    await expectRejection(replace(), /single-link/);
    expect(read(base, 'original.txt')).toBe('before');
    expect(read(base, 'alias.txt')).toBe('before');
  });

  test.each([
    ['target', 'identity'],
    ['staging', 'identity'],
    ['result', 'identity'],
    ['staging', 'content'],
    ['result', 'content'],
  ] as const)('Windows replacement rejects %s %s drift', async (surface, fault) => {
    if (!windows) return;

    const { base, target, replace } = replacement('race.txt');

    let stageOpens = 0,
      injected = false;

    const changeFile = (file: string): void => {
      if (fault === 'identity') {
        const bytes = fs.readFileSync(file);
        fs.renameSync(file, file + '.retained');
        fs.writeFileSync(file, bytes);
      } else {
        const before = fs.statSync(file, { bigint: true });
        fs.writeFileSync(file, 'drift');
        const after = fs.statSync(file, { bigint: true });
        expect([after.dev, after.ino, after.size]).toEqual([before.dev, before.ino, before.size]);
      }

      injected = true;
    };

    inject(target, (binding, original) => {
      binding.openBeneath = (fd, relative, flags) => {
        if (/^\.race\.txt\.[^.]+\.native\.tmp$/.test(relative)) {
          stageOpens++;

          if (surface === 'target' && stageOpens === 1) changeFile(target);

          if (surface === 'staging' && stageOpens === 2) changeFile(path.join(base, relative));
        }

        return original.openBeneath(fd, relative, flags);
      };

      binding.renameReplace = (...args) => {
        original.renameReplace(...args);

        if (surface === 'result') changeFile(target);
      };
    });

    const message =
      surface === 'result' ? /outcome unknown.*replacement verification failed/ : /identity or content changed/;

    await expectRejection(replace(), message);
    expect(injected).toBe(true);
    const expected = fault === 'identity' ? 'after' : 'drift';
    expect(fs.readFileSync(target, 'utf8')).toBe(surface === 'result' ? expected : 'before');
  });

  test('provider preserves safe reads and rejects unsafe paths', async () => {
    const base = root();
    const access = detectSafeRepositoryAccess(base);
    fs.writeFileSync(path.join(base, 'new.txt'), 'x');
    expect(access.readText('new.txt', 'file')).toBe('x');
    expect(access.fileExists('new.txt', 'file')).toBe(true);
    expect(access.fileExists('missing.txt', 'file')).toBe(false);
    fs.mkdirSync(path.join(base, 'list'));
    fs.writeFileSync(path.join(base, 'list', 'new.txt'), 'x');
    expect(access.listFiles('list', 'repository list')).toContain('new.txt');
    expect(await access.ensureDirectoryAsync('new', 'directory')).toBeDefined();
    await expectRejection(access.writeExclusiveAsync('new.txt', 'x', 'file'));
    expect(() => access.readText('../outside.txt', 'escape')).toThrow(/escapes/);
    expect(() => access.readText('.git/config', 'repository metadata')).toThrow(/unsafe path segment/);
    expect(() => access.readBytes('', 'empty')).toThrow(/escapes/);
    expect(() => access.assertDirectory('missing', 'missing')).toThrow();

    remove(access, 'new.txt', 'x');

    fs.writeFileSync(path.join(base, 'ordinary.txt'), 'file');
    expect(() => access.assertDirectory('ordinary.txt', 'ordinary')).toThrow(/director/);
  });

  test('provider treats the repository Git directory as a marker only', () => {
    const base = root();
    const access = detectSafeRepositoryAccess(base);
    expect(access.fileExists('.git', 'repository marker')).toBe(false);
    expect(() => access.readText('.git/config', 'repository metadata')).toThrow(/unsafe path segment/);
    expect(() => access.fileExists('.git/config', 'repository metadata')).toThrow(/unsafe path segment/);
  });

  test('repository root must be absolute and canonical', () => {
    expect(() => detectSafeRepositoryAccess('relative')).toThrow(/absolute/);
    expect(() => detectSafeRepositoryAccess(`${root()}${path.sep}child${path.sep}..`)).toThrow(/canonical/);
  });
});
