import { expect, mock, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.js';
import { readRepositoryTextImage, requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import {
  MAX_RUNTIME_PACKAGE_RESOURCE_BYTES,
  snapshotDeclaredSources,
  snapshotRuntimePackageSources,
} from '../src/orchestration/scoped-source-snapshot.js';

function unexpectedRead(): never {
  throw new Error('snapshot reopened a fallback reader');
}

const stableOnly = { fileExists: unexpectedRead, readBytes: unexpectedRead };

test('source snapshots use one stable read per canonical path and retain absent entries', () => {
  const calls: string[] = [];

  const reader = {
    ...stableOnly,
    readStableBytes(target: string): Buffer | null {
      calls.push(target);

      return target === 'absent.ts' ? null : Buffer.from('source bytes');
    },
  };

  const result = snapshotDeclaredSources(reader, ['present.ts', 'absent.ts']);
  expect(calls).toEqual(['absent.ts', 'present.ts']);
  expect(result.entries[0]).toEqual({ path: 'absent.ts', exists: false, bytes: null, sha256: null });
  expect(result.entries[1]).toMatchObject({ path: 'present.ts', exists: true, bytes: 12 });
  expect(result.digest).toBe(canonicalJsonDigest({ schema: 'ScopedSourceSnapshot/v1', entries: result.entries }));
  expect(Object.isFrozen(result.entries[0])).toBe(true);
  const present = result.entries[1];

  if (present?.exists !== true) throw new Error('present captured entry is unavailable');
  expect(present.sha256).toMatch(/^[a-f0-9]{64}$/u);
  expect(Object.isFrozen(present)).toBe(true);
  expect(Object.isFrozen(result.entries)).toBe(true);
  expect(Object.isFrozen(result)).toBe(true);
  const digest = result.digest;
  expect(Reflect.set(present, 'sha256', null)).toBe(false);
  expect(Reflect.set(present, 'exists', false)).toBe(false);
  expect(Reflect.set(result.entries, '0', present)).toBe(false);
  expect(Reflect.set(result, 'digest', 'changed')).toBe(false);
  expect(result.entries[0]?.exists).toBe(false);
  expect(result.entries[1]?.exists).toBe(true);
  expect(result.digest).toBe(digest);
  expect(result.digest).toBe(canonicalJsonDigest({ schema: result.schema, entries: result.entries }));
});

test('stable source snapshots retain exact per-file aggregate and canonical path bounds', () => {
  const bytes = Buffer.alloc(8 * 1024 * 1024);
  const reader = { fileExists: () => true, readBytes: () => bytes, readStableBytes: () => bytes };
  expect(snapshotDeclaredSources(reader, ['boundary.ts']).entries[0]?.bytes).toBe(bytes.length);
  expect(() =>
    snapshotDeclaredSources({ ...reader, readStableBytes: () => Buffer.alloc(bytes.length + 1) }, ['too-large.ts']),
  ).toThrow('per-file byte limit');
  const paths = Array.from({ length: 8 }, (_, index) => index + '.ts');
  expect(snapshotDeclaredSources(reader, paths).entries).toHaveLength(8);
  expect(() => snapshotDeclaredSources(reader, [...paths, 'extra.ts'])).toThrow('total byte limit');
  expect(() => snapshotDeclaredSources(reader, ['boundary.ts', 'boundary.ts'])).toThrow('duplicates');
  expect(() => snapshotDeclaredSources(reader, ['../foreign.ts'])).toThrow('canonical repository-relative');
});

function retainedFixture(label: string, run: (root: string) => void) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'vida-' + label + '-'));

  try {
    run(root);
  } catch (error) {
    process.stderr.write('Retained failed or uncertain ' + label + ' fixture: ' + root + '\n');
    throw error;
  }

  fs.rmSync(root, { recursive: true, force: true });
}

const windowsTest = test.skipIf(process.platform !== 'win32');

windowsTest('verified capture reads nested regular files and rejects a directory leaf', () => {
  retainedFixture('windows-verified-capture', (root) => {
    fs.mkdirSync(path.join(root, 'nested'));
    fs.writeFileSync(path.join(root, 'nested/source.txt'), 'verified bytes');
    const access = requireSafeRepositoryAccess(root);
    expect(access.provider).toBe('fs-safe-windows');
    const read = access.readVerifiedCaptureBytes;

    if (!read) throw new Error('Windows verified capture capability is unavailable');
    expect(read.call(access, 'nested/source.txt', 'verified capture')).toEqual(Buffer.from('verified bytes'));
    expect(() => read.call(access, 'nested', 'directory capture')).toThrow();
    expect(fs.readdirSync(path.join(root, 'nested'))).toEqual(['source.txt']);
    expect(fs.readFileSync(path.join(root, 'nested/source.txt'), 'utf8')).toBe('verified bytes');
  });
});

windowsTest('verified capture rejects symlink leaves and ancestors without changing their targets', () => {
  retainedFixture('windows-verified-links', (root) => {
    retainedFixture('windows-verified-outside', (outside) => {
      fs.mkdirSync(path.join(root, 'nested'));
      fs.writeFileSync(path.join(root, 'nested/source.txt'), 'owned bytes');
      fs.writeFileSync(path.join(outside, 'foreign.txt'), 'foreign bytes');
      const access = requireSafeRepositoryAccess(root);
      const read = access.readVerifiedCaptureBytes;

      if (!read) throw new Error('Windows verified capture capability is unavailable');
      expect(read.call(access, 'nested/source.txt', 'regular control')).toEqual(Buffer.from('owned bytes'));
      fs.symlinkSync(outside, path.join(root, 'linked-directory'), 'junction');
      expect(() => read.call(access, 'linked-directory', 'linked leaf')).toThrow(
        'must not traverse symlinked directory',
      );
      expect(() => read.call(access, 'linked-directory/foreign.txt', 'linked ancestor')).toThrow(
        'must not traverse symlinked directory',
      );
      expect(fs.readFileSync(path.join(root, 'nested/source.txt'), 'utf8')).toBe('owned bytes');
      expect(fs.readFileSync(path.join(outside, 'foreign.txt'), 'utf8')).toBe('foreign bytes');
    });
  });
});

const linuxTest = test.skipIf(process.platform !== 'linux');

function withNativeFixture(operation: (root: string, read: (target: string) => Buffer | null) => void): void {
  retainedFixture('stable-source-read', (root) => {
    const access = requireSafeRepositoryAccess(root);
    expect(access.provider).toBe('linux-proc-fd');
    const readStable = access.readStableBytes;

    if (!readStable) throw new Error('Linux stable read capability is unavailable');
    operation(root, (target) => readStable.call(access, target, 'native stable Source read'));
  });
}

test('native capture reads are bounded without CAS sidecars and deny unsafe aliases', () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'vida-read-only-capture-'));
  const outside = fs.mkdtempSync(path.join(tmpdir(), 'vida-read-only-outside-'));

  try {
    fs.writeFileSync(path.join(root, 'subject.txt'), 'exact bytes');
    fs.writeFileSync(path.join(outside, 'foreign.txt'), 'foreign bytes');
    const linkedTarget = process.platform === 'win32' ? outside : path.join(outside, 'foreign.txt');
    fs.symlinkSync(linkedTarget, path.join(root, 'link.txt'), process.platform === 'win32' ? 'junction' : 'file');
    fs.symlinkSync(outside, path.join(root, 'linked-directory'), process.platform === 'win32' ? 'junction' : 'dir');
    const access = requireSafeRepositoryAccess(root);
    const before = fs.readdirSync(root).sort();
    expect(access.readCapturedBytes('subject.txt', 'read-only capture', 11)).toEqual(Buffer.from('exact bytes'));
    expect(() => access.readCapturedBytes('subject.txt', 'bounded capture', 10)).toThrow();

    if (process.platform === 'win32')
      expect(() => access.readCapturedBytes('link.txt/foreign.txt', 'linked capture')).toThrow(
        'must not traverse symlinked directory',
      );
    else expect(() => access.readCapturedBytes('link.txt', 'linked capture')).toThrow();
    expect(() => access.readCapturedBytes('linked-directory/foreign.txt', 'ancestor capture')).toThrow();
    expect(() => access.readCapturedBytes('../foreign.txt', 'escaped capture')).toThrow();

    for (const invalid of [0, 8388609, 1.5])
      expect(() => access.readCapturedBytes('subject.txt', 'invalid bound', invalid)).toThrow();
    expect(fs.readdirSync(root).sort()).toEqual(before);
    expect(fs.readFileSync(path.join(root, 'subject.txt'), 'utf8')).toBe('exact bytes');
    expect(fs.readFileSync(path.join(outside, 'foreign.txt'), 'utf8')).toBe('foreign bytes');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

linuxTest(
  'native text images use one stable operation and preserve exact Unicode absence and invalid UTF-8 denial',
  () => {
    withNativeFixture((root) => {
      const access = requireSafeRepositoryAccess(root);
      const stable = access.readStableBytes;

      if (!stable) throw new Error('Linux stable read capability is unavailable');
      const contents = '\uFEFFУкраїна';
      fs.writeFileSync(path.join(root, 'text.txt'), contents);
      fs.writeFileSync(path.join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
      const calls: string[] = [];

      const observed = {
        ...access,
        ...stableOnly,
        readStableBytes(target: string, label: string): Buffer | null {
          expect(this).toBe(observed);
          calls.push(target);

          return stable.call(access, target, label);
        },
      };

      expect(readRepositoryTextImage(observed, 'text.txt', 'native text image')).toBe(contents);
      expect(readRepositoryTextImage(observed, 'absent-parent/text.txt', 'native text image')).toBeNull();
      expect(() => readRepositoryTextImage(observed, 'invalid.txt', 'native text image')).toThrow();
      expect(calls).toEqual(['text.txt', 'absent-parent/text.txt', 'invalid.txt']);
      expect(fs.readFileSync(path.join(root, 'invalid.txt'))).toEqual(Buffer.from([0xc3, 0x28]));
    });
  },
);

linuxTest('native text image fallback retains existence byte reads empty text and invalid UTF-8 denial', () => {
  withNativeFixture((root) => {
    const access = requireSafeRepositoryAccess(root);
    const { readStableBytes, ...fallback } = access;
    expect(readStableBytes).toBeDefined();
    fs.writeFileSync(path.join(root, 'empty.txt'), '');
    fs.writeFileSync(path.join(root, 'text.txt'), '\uFEFFУкраїна');
    fs.writeFileSync(path.join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
    expect(readRepositoryTextImage(fallback, 'absent.txt', 'native fallback')).toBeNull();
    expect(readRepositoryTextImage(fallback, 'empty.txt', 'native fallback')).toBe('');
    expect(readRepositoryTextImage(fallback, 'text.txt', 'native fallback')).toBe('\uFEFFУкраїна');
    expect(() => readRepositoryTextImage(fallback, 'invalid.txt', 'native fallback')).toThrow();
  });
});

linuxTest('native stable Source reader retains existing nested and absent bytes and releases its locks', () => {
  withNativeFixture((root, read) => {
    fs.mkdirSync(path.join(root, 'nested'));
    fs.writeFileSync(path.join(root, 'nested/source.ts'), 'owned Source bytes');
    expect(read('nested/source.ts')).toEqual(Buffer.from('owned Source bytes'));
    expect(read('nested/absent.ts')).toBeNull();
    expect(read('absent-parent/source.ts')).toBeNull();
    expect(fs.existsSync(path.join(root, 'nested/.source.ts.cas.lock'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'nested/.absent.ts.cas.lock'))).toBe(false);
    const access = requireSafeRepositoryAccess(root);
    expect(snapshotDeclaredSources(access, ['nested/source.ts', 'nested/absent.ts']).entries).toEqual(
      snapshotDeclaredSources({ fileExists: access.fileExists, readBytes: access.readBytes }, [
        'nested/source.ts',
        'nested/absent.ts',
      ]).entries,
    );
  });
});

linuxTest('native stable Source reader rejects unsafe links and unresolved backups without changing bytes', () => {
  withNativeFixture((root, read) => {
    const source = path.join(root, 'source.ts');
    fs.writeFileSync(source, 'protected');
    fs.symlinkSync(source, path.join(root, 'linked.ts'));
    expect(() => read('linked.ts')).toThrow();
    fs.linkSync(source, path.join(root, 'hard.ts'));
    expect(() => read('hard.ts')).toThrow();
    fs.rmSync(path.join(root, 'hard.ts'));
    const backup = path.join(root, '.source.ts.' + randomUUID() + '.cas-old');
    fs.writeFileSync(backup, 'unresolved private bytes');
    expect(() => read('source.ts')).toThrow('unresolved private backup');
    expect(fs.readFileSync(backup, 'utf8')).toBe('unresolved private bytes');
    expect(fs.readFileSync(source, 'utf8')).toBe('protected');
    expect(fs.existsSync(path.join(root, '.source.ts.cas.lock'))).toBe(false);
  });
});

linuxTest('native stable Source reader preserves an API-owned live CAS lock and succeeds only after release', () => {
  withNativeFixture((root, read) => {
    fs.writeFileSync(path.join(root, 'source.ts'), 'protected');
    const access = requireSafeRepositoryAccess(root);
    const ownerPath = path.join(root, '.source.ts.cas.lock');
    access.withExclusiveLock('.source.ts.cas', 'actual retained CAS owner', () => {
      const ownerBytes = fs.readFileSync(ownerPath);
      const owner = fs.lstatSync(ownerPath);
      expect(() => read('source.ts')).toThrow();
      expect(fs.readFileSync(ownerPath)).toEqual(ownerBytes);
      expect(fs.lstatSync(ownerPath).ino).toBe(owner.ino);
      expect(fs.readFileSync(path.join(root, 'source.ts'), 'utf8')).toBe('protected');
    });
    expect(fs.existsSync(ownerPath)).toBe(false);
    expect(read('source.ts')).toEqual(Buffer.from('protected'));
  });
});

test('runtime snapshots retain logical bundle identities while forwarding stable physical reads', () => {
  const calls: string[] = [];

  const reader = {
    ...stableOnly,
    readStableBytes(target: string): Buffer {
      calls.push(target);

      return Buffer.from(target);
    },
  };

  const result = snapshotRuntimePackageSources(reader, 'runtime-package', ['runtime-package/bin/a.ts']);
  expect(calls).toEqual(['bin/a.ts']);
  expect(result.entries[0]).toMatchObject({ path: 'runtime-package/bin/a.ts', exists: true, bytes: 8 });
  expect(() => snapshotRuntimePackageSources(reader, 'runtime-package', ['foreign/bin/a.ts'])).toThrow(
    'outside the configured package identity',
  );
  expect(calls).toEqual(['bin/a.ts']);
});

test('runtime snapshots prefer a fresh verified package read and bind it to the runtime reader', () => {
  const calls: string[] = [];
  let contents = Buffer.from('first package bytes');

  const reader = {
    ...stableOnly,
    readStableBytes: mock(() => Buffer.from(contents)),
    readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
      expect(this).toBe(reader);
      calls.push(`${target}:${label}:${maxBytes ?? 'default'}`);

      return contents;
    },
  };

  const first = snapshotRuntimePackageSources(reader, 'runtime-package', ['runtime-package/bin/a.ts']);
  contents = Buffer.from('changed package bytes');
  const second = snapshotRuntimePackageSources(reader, 'runtime-package', ['runtime-package/bin/a.ts']);

  expect(reader.readStableBytes).not.toHaveBeenCalled();
  expect(calls).toEqual([
    `bin/a.ts:scoped source stable read:${MAX_RUNTIME_PACKAGE_RESOURCE_BYTES}`,
    `bin/a.ts:scoped source stable read:${MAX_RUNTIME_PACKAGE_RESOURCE_BYTES}`,
  ]);
  expect(first.entries[0]).toMatchObject({ path: 'runtime-package/bin/a.ts', exists: true, bytes: 19 });
  expect(second.entries[0]).toMatchObject({ path: 'runtime-package/bin/a.ts', exists: true, bytes: 21 });
  expect(second.entries[0]?.sha256).not.toBe(first.entries[0]?.sha256);
  expect(second.digest).not.toBe(first.digest);
});

test('declared source snapshots keep cooperative stable-read behavior when verified capture is available', () => {
  const calls: string[] = [];

  const reader = {
    fileExists: () => true,
    readBytes: () => Buffer.from('mutable bytes'),
    readStableBytes(target: string): Buffer {
      calls.push(target);

      return Buffer.from('stable bytes');
    },
    readVerifiedCaptureBytes(): Buffer {
      throw new Error('declared source snapshot must not use runtime verified capture');
    },
  };

  const result = snapshotDeclaredSources(reader, ['task/source.ts']);
  expect(calls).toEqual(['task/source.ts']);
  expect(result.entries[0]).toMatchObject({ path: 'task/source.ts', exists: true, bytes: 12 });
});

test('runtime verified capture propagates missing and unsafe errors without mutable fallback', () => {
  const calls: string[] = [];

  const reader = {
    fileExists: mock(() => false),
    readBytes: mock(() => Buffer.from('fallback')),
    readStableBytes: mock(() => null),
    readVerifiedCaptureBytes(target: string): Buffer {
      calls.push(target);
      throw new Error(target === 'absent.ts' ? 'ENOENT verified absence' : 'unsafe verified capture');
    },
  };

  expect(() => snapshotRuntimePackageSources(reader, 'runtime-package', ['runtime-package/absent.ts'])).toThrow(
    'ENOENT verified absence',
  );
  expect(() => snapshotRuntimePackageSources(reader, 'runtime-package', ['runtime-package/link.ts'])).toThrow(
    'unsafe verified capture',
  );
  expect(calls).toEqual(['absent.ts', 'link.ts']);
  expect(reader.fileExists).not.toHaveBeenCalled();
  expect(reader.readBytes).not.toHaveBeenCalled();
  expect(reader.readStableBytes).not.toHaveBeenCalled();
});

test('runtime package verified reads retain per-file byte bounds', () => {
  const tooLarge = Buffer.alloc(8 * 1024 * 1024 + 1);
  const reader = { fileExists: () => true, readBytes: () => tooLarge, readVerifiedCaptureBytes: mock(() => tooLarge) };

  expect(() => snapshotRuntimePackageSources(reader, 'runtime-package', ['runtime-package/large.ts'])).toThrow(
    'per-file byte limit',
  );
  expect(reader.readVerifiedCaptureBytes).toHaveBeenCalledTimes(1);
});

linuxTest('runtime package verified reads are read-only and fail closed around retained CAS recovery state', () => {
  retainedFixture('runtime-verified-capture', (root) => {
    const sourceBytes = Buffer.from('retained exact bytes');

    fs.writeFileSync(path.join(root, 'module.ts'), sourceBytes);
    const access = requireSafeRepositoryAccess(root);

    if (!access.readVerifiedCaptureBytes) throw new Error('Linux verified capture capability is unavailable');
    const limits: Array<number | undefined> = [];

    const reader = {
      ...access,
      ...stableOnly,
      readStableBytes: unexpectedRead,
      readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
        limits.push(maxBytes);

        return access.readVerifiedCaptureBytes!.call(access, target, label, maxBytes);
      },
    };

    const capture = () => snapshotRuntimePackageSources(reader, 'runtime-package', ['runtime-package/module.ts']);
    const snapshot = capture();
    expect(snapshot.entries[0]).toMatchObject({
      path: 'runtime-package/module.ts',
      exists: true,
      bytes: sourceBytes.length,
    });
    const rootEntries = fs.readdirSync(root).sort();
    const writes = spyOn(fs, 'writeSync');
    const syncs = spyOn(fs, 'fsyncSync');

    try {
      expect(() => capture()).not.toThrow();
      expect(writes).not.toHaveBeenCalled();
      expect(syncs).not.toHaveBeenCalled();
      expect(fs.readdirSync(root).sort()).toEqual(rootEntries);

      function assertRetained(target: string, diagnostic: string, directory?: string) {
        const bytes = fs.readFileSync(target);

        const identities = (directory ? [directory, target] : [target]).map((file) => ({
          file,
          before: fs.lstatSync(file, { bigint: true }),
        }));

        expect(capture).toThrow(diagnostic);
        expect(fs.readFileSync(target)).toEqual(bytes);

        for (const { file, before } of identities) {
          const after = fs.lstatSync(file, { bigint: true });
          expect(after.dev).toBe(before.dev);
          expect(after.ino).toBe(before.ino);
        }
      }

      access.withExclusiveLock('.module.ts.cas', 'runtime capture retained active owner', () => {
        assertRetained(path.join(root, '.module.ts.cas.lock'), 'active CAS writer');
      });

      const guard = path.join(root, '.module.ts.cas.lock.reclaim');
      fs.mkdirSync(guard);
      const owner = path.join(guard, 'owner.json');
      fs.writeFileSync(owner, '{"schema":"retained"}');
      assertRetained(owner, 'CAS reclaim is active', guard);
      fs.rmSync(guard, { recursive: true });

      const backup = path.join(root, '.module.ts.' + randomUUID() + '.cas-old');
      fs.writeFileSync(backup, 'retained backup bytes');
      assertRetained(backup, 'unresolved private backup');
      fs.rmSync(backup);

      const quarantine = path.join(root, '..module.ts.cas.lock.' + randomUUID() + '.reclaimed');
      fs.writeFileSync(quarantine, 'retained quarantine bytes');
      assertRetained(quarantine, 'quarantine');
      expect(fs.readFileSync(path.join(root, 'module.ts'))).toEqual(sourceBytes);
      expect(limits.length).toBeGreaterThan(0);
      expect(limits.every((limit) => limit === MAX_RUNTIME_PACKAGE_RESOURCE_BYTES)).toBe(true);
    } finally {
      writes.mockRestore();
      syncs.mockRestore();
    }
  });
});

test('source snapshot fallback preserves appearance disappearance and byte drift rejection', () => {
  for (const [presentOn, contents, message] of [
    [2, 'unused', 'appeared during snapshot'],
    [1, 'first', 'disappeared during snapshot'],
  ] as const) {
    let checks = 0;
    const reader = { fileExists: () => ++checks === presentOn, readBytes: () => Buffer.from(contents) };
    expect(() => snapshotDeclaredSources(reader, ['source.ts'])).toThrow(message);
    expect(checks).toBe(2);
  }

  let reads = 0;
  const reader = { fileExists: () => true, readBytes: () => Buffer.from(++reads === 1 ? 'before' : 'after') };
  expect(() => snapshotDeclaredSources(reader, ['source.ts'])).toThrow('changed during snapshot');
  expect(reads).toBe(2);
});

test('source snapshot fallback rejects drift when its reader reuses the first buffer', () => {
  const shared = Buffer.from('before');
  let reads = 0;

  const reader = {
    fileExists: () => true,
    readBytes() {
      if (++reads === 2) shared.write('after!');

      return shared;
    },
  };

  expect(() => snapshotDeclaredSources(reader, ['source.ts'])).toThrow('changed during snapshot');
  expect(reads).toBe(2);
});
