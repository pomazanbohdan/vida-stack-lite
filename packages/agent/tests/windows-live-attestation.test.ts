import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import fs, { existsSync, fstatSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fsSafePackageManifest } from '../src/config/fs-safe-attestation.js';
import { createWindowsLiveFsProbes, instrumentWindowsAttestation } from './helpers/windows-live-fs-probes.ts';
import {
  nativeModule,
  nativeBinding,
  cachedWindowsModule,
  withNativeDisabled,
  withForeignBinding,
  withChangedMethod,
} from './helpers/windows-live-native.ts';

// Capture concrete functions before mock.module can rebind node:fs exports.
const realFs = { ...fs };
const probes = createWindowsLiveFsProbes(realFs);
const instrumentAttestation = instrumentWindowsAttestation.bind(null, probes, fsSafePackageManifest);

const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.js');

afterAll(() => {
  probes.activeFstat = probes.realFstat;
  probes.activeLstat = probes.realLstat;
  probes.activeRead = probes.realRead;

  if (process.platform === 'win32') void mock.module('node:fs', () => ({ ...realFs, default: realFs }));
});

// Forward the title unchanged so registration audits can identify both wrappers.
const windowsTest = (title: string, fn: () => void | Promise<void>, timeout?: number) =>
  test.skipIf(process.platform !== 'win32')(title, fn, timeout);

const windowsTestEach = <T extends readonly string[]>(
  title: string,
  fn: (which: T[number]) => void | Promise<void>,
  cases: T,
  timeout?: number,
) => test.skipIf(process.platform !== 'win32').each(cases)(title, fn, timeout);

async function withFixture(run: (root: string) => void | Promise<void>): Promise<void> {
  const root = realFs.realpathSync(realFs.mkdtempSync(path.join(tmpdir(), 'vida-windows-live-attestation-')));
  let completed = false;

  try {
    await run(root);
    completed = true;
  } finally {
    if (completed) realFs.rmSync(root, { recursive: true, force: false });
    else console.error(`Retained failed Windows attestation fixture: ${root}`);
  }
}

windowsTest('Windows rejects a junction above 64 stable directory levels on a subsequent read', async () => {
  await withFixture(async (root) => {
    const original = path.join(root, 'a');
    const moved = path.join(root, 'b');
    const nested = path.resolve(original, 'd/'.repeat(65));
    realFs.mkdirSync(nested, { recursive: true });
    realFs.writeFileSync(path.join(nested, 'value'), 'same');
    const access = requireSafeRepositoryAccess(nested);
    expect(access.readCapturedBytes('value', 'before')).toEqual(Buffer.from('same'));
    realFs.renameSync(original, moved);
    realFs.symlinkSync(moved, original, 'junction');
    expect(() => access.readCapturedBytes('value', 'after')).toThrow('unsafe ancestor');
  });
});

windowsTest('Windows read-only paths capture current single-link fixture bytes', async () => {
  await withFixture(async (root) => {
    const access = requireSafeRepositoryAccess(root);
    const capture = access.readVerifiedCaptureBytes;

    if (!capture) throw new Error('Verified capture unavailable');
    const target = path.join(root, 'value');
    realFs.writeFileSync(target, 'first');
    expect(access.readText('value', 'text')).toBe('first');
    expect(access.readBytes('value', 'bytes')).toEqual(Buffer.from('first'));
    expect(access.readCapturedBytes('value', 'capture', 5)).toEqual(Buffer.from('first'));
    expect(capture('value', 'verified')).toEqual(Buffer.from('first'));
    expect(() => access.readCapturedBytes('value', 'small limit', 4)).toThrow();
    realFs.writeFileSync(target, 'second');
    expect(capture('value', 'fresh')).toEqual(Buffer.from('second'));
    realFs.linkSync(target, path.join(root, 'alias'));

    for (const read of [
      () => access.readText('value', 'hardlink'),
      () => access.readBytes('value', 'hardlink'),
      () => access.readCapturedBytes('value', 'hardlink'),
      () => capture('value', 'hardlink'),
    ])
      expect(read).toThrow();
  });
});

windowsTest('Windows read-only path denies disabled, foreign and changed live bindings', async () => {
  await withFixture(async (root) => {
    realFs.writeFileSync(path.join(root, 'value'), 'preserved');
    const access = requireSafeRepositoryAccess(root);
    expect(access.readText('value', 'baseline')).toBe('preserved');

    const denyRead = (label: string) => () => {
      expect(() => access.readBytes('value', label)).toThrow();
    };

    await withNativeDisabled(denyRead('disabled'));
    await withForeignBinding(denyRead('foreign'));
    await withChangedMethod(denyRead('changed method'));
    expect(access.readText('value', 'restored binding')).toBe('preserved');
  });
});

windowsTestEach(
  'Windows capture and creation deny missing or replaced %s cache entries without loading',
  async (which) => {
    await withFixture(async (root) => {
      realFs.writeFileSync(path.join(root, 'value'), 'preserved');
      const access = requireSafeRepositoryAccess(root);
      const creator = await access.prepareExclusiveCreation();
      expect(access.readText('value', 'baseline')).toBe('preserved');
      const { cache, key, original } = cachedWindowsModule(which);

      try {
        for (const state of ['missing', 'replaced'] as const) {
          const replacement = state === 'missing' ? undefined : { ...original };

          if (replacement) cache[key] = replacement;
          else delete cache[key];

          const label = state + ' cache';
          expect(() => access.readBytes('value', label)).toThrow();
          expect(cache[key]).toBe(replacement);
          await Promise.resolve(expect(creator.writeExclusive(state, 'denied bytes', label)).rejects.toThrow());
          expect(cache[key]).toBe(replacement);
        }
      } finally {
        cache[key] = original;
      }

      expect(realFs.readdirSync(root)).toEqual(['value']);
      expect(access.readText('value', 'restored cache')).toBe('preserved');
    });
  },
  ['js', 'native'] as const,
);

windowsTest('unit guard: read-only module validation never invokes an accessor descriptor', async () => {
  await withFixture(async (root) => {
    realFs.writeFileSync(path.join(root, 'value'), 'preserved');
    const access = requireSafeRepositoryAccess(root);
    const native = nativeModule();
    const originalDescriptor = Object.getOwnPropertyDescriptor;
    let accessorCalls = 0;

    const descriptor = spyOn(Object, 'getOwnPropertyDescriptor').mockImplementation((target, key) => {
      if (target === native && key === 'getNativeBinding')
        return {
          configurable: true,
          enumerable: true,
          get() {
            accessorCalls++;

            return native.getNativeBinding;
          },
        };

      return originalDescriptor(target, key);
    });

    try {
      expect(() => access.readBytes('value', 'accessor descriptor')).toThrow();
      expect(descriptor).toHaveBeenCalled();
      expect(accessorCalls).toBe(0);
    } finally {
      descriptor.mockRestore();
    }

    expect(access.readText('value', 'restored descriptor')).toBe('preserved');
  });
});

windowsTest('Windows qualified operations reject an accessor in place of a native method', async () => {
  await withFixture(async (root) => {
    realFs.writeFileSync(path.join(root, 'value'), 'preserved');
    const access = requireSafeRepositoryAccess(root);
    const creator = await access.prepareExclusiveCreation();
    const binding = nativeBinding();
    const open = binding.openBeneath;
    const original = Object.getOwnPropertyDescriptor(binding, 'openBeneath');

    if (!original?.configurable || original.value !== open) throw new Error('Expected a native data method');
    let calls = 0;
    Object.defineProperty(binding, 'openBeneath', {
      configurable: original.configurable,
      enumerable: original.enumerable === true,
      get() {
        calls++;

        return open;
      },
    });

    try {
      const outcomes = await Promise.allSettled([
        Promise.resolve().then(() => access.readText('value', 'accessor capture')),
        creator.writeExclusive('denied', 'new value', 'accessor create'),
      ]);

      expect({ statuses: outcomes.map(({ status }) => status), calls }).toEqual({
        statuses: ['rejected', 'rejected'],
        calls: 0,
      });
      expect(realFs.readdirSync(root)).toEqual(['value']);
    } finally {
      Object.defineProperty(binding, 'openBeneath', original);
    }

    expect(access.readText('value', 'restored native method')).toBe('preserved');
  });
});

windowsTest('unchanged qualified package supports repeated live creation checks', async () => {
  await withFixture(async (root) => {
    const access = requireSafeRepositoryAccess(root);
    expect(access.attested).toBe(true);
    const creator = await access.prepareExclusiveCreation();
    await creator.writeExclusive('first', 'one', 'first');
    await creator.writeExclusive('second', 'two', 'second');
    expect(readdirSync(root).sort()).toEqual(['first', 'second']);
    expect(realFs.readFileSync(path.join(root, 'first'), 'utf8')).toBe('one');
    expect(realFs.readFileSync(path.join(root, 'second'), 'utf8')).toBe('two');
  });
});

async function expectDeniedCreation(root: string, label: string, withFault: typeof withNativeDisabled) {
  const creator = await requireSafeRepositoryAccess(root).prepareExclusiveCreation();
  await withFault(async () => {
    await Promise.resolve(expect(creator.writeExclusive('denied', 'data', label)).rejects.toThrow());
    expect(existsSync(path.join(root, 'denied'))).toBe(false);
  });
  expect(realFs.readdirSync(root)).toEqual([]);
}

windowsTest('foreign live binding is denied before its native reader is called', async () => {
  await withFixture((root) => expectDeniedCreation(root, 'foreign binding', withForeignBinding));
});

windowsTest('disabled live configuration denies a cached creator without output', async () => {
  await withFixture((root) => expectDeniedCreation(root, 'disabled', withNativeDisabled));
});

windowsTest('replaced native method is denied before the replacement can open a file', async () => {
  await withFixture((root) => expectDeniedCreation(root, 'replaced method', withChangedMethod));
});

function checkNestedRead(root: string, fault: Parameters<typeof instrumentAttestation>[0]) {
  realFs.mkdirSync(path.join(root, 'nested'));
  realFs.writeFileSync(path.join(root, 'nested/value'), 'fixture bytes');
  const access = requireSafeRepositoryAccess(root);
  const probe = instrumentAttestation(fault, { root, relative: 'nested/value' });

  try {
    if (fault === 'parent-identity') expect(() => access.readBytes('nested/value', 'partial admission')).toThrow();
    else expect(() => access.readCapturedBytes('nested/value', 'fixture fault')).toThrow();
  } finally {
    probe.restore();
  }

  const { injected, leafFd, directoryFds } = probe.observed();
  expect(injected).toBe(true);
  expect(directoryFds).toHaveLength(2);

  if (fault === 'parent-identity') expect(leafFd).toBeUndefined();
  else {
    if (leafFd === undefined) throw new Error('Fixture leaf FD was not observed');
    expect(() => fstatSync(leafFd)).toThrow();
  }

  for (const directory of directoryFds) expect(() => fstatSync(directory)).toThrow();
}

windowsTestEach(
  'unit guard: fixture read rejects %s and closes root, parent and leaf FDs',
  async (fault) => {
    await withFixture((root) => checkNestedRead(root, fault));
  },
  ['short-eof', 'leaf-identity', 'root-identity', 'postread', 'growth', 'truncation', 'oversize', 'hardlink'] as const,
);

windowsTest(
  'unit guard: parent admission failure closes both opened directory FDs before a leaf is opened',
  async () => {
    await withFixture((root) => checkNestedRead(root, 'parent-identity'));
  },
);

windowsTest('Windows mutation refuses native cache loss during package attestation', async () => {
  await withFixture(async (root) => {
    const creator = await requireSafeRepositoryAccess(root).prepareExclusiveCreation();
    const { cache, key, original } = cachedWindowsModule('native');
    let removed = false;

    const probe = instrumentAttestation('observe', undefined, () => {
      if (removed) return;
      delete cache[key];
      removed = true;
    });

    try {
      await Promise.resolve(
        expect(creator.writeExclusive('denied', 'new value', 'during cache loss')).rejects.toThrow(),
      );
      expect(removed).toBe(true);
      expect(probe.observed().reads).toBeGreaterThan(0);
      expect(cache[key]).toBeUndefined();
      expect(realFs.readdirSync(root)).toEqual([]);
    } finally {
      probe.restore();
      cache[key] = original;
    }
  });
});

windowsTest('unit guard: each repeated qualified check reads current attested leaf bytes', async () => {
  await withFixture(async (root) => {
    const creator = await requireSafeRepositoryAccess(root).prepareExclusiveCreation();
    const probe = instrumentAttestation('observe');

    try {
      await creator.writeExclusive('first', 'one', 'first');
      const first = probe.observed().reads;
      await creator.writeExclusive('second', 'two', 'second');
      expect(first).toBeGreaterThan(0);
      expect(probe.observed().reads).toBeGreaterThan(first);
    } finally {
      probe.restore();
    }
  });
});

windowsTest('restoring an earlier Windows probe preserves the active fixture fault', async () => {
  await withFixture(async (root) => {
    realFs.writeFileSync(path.join(root, 'item'), 'preserved');
    const access = requireSafeRepositoryAccess(root);
    const earlier = instrumentAttestation('observe', { root, relative: 'item' });
    const current = instrumentAttestation('stat-error', { root, relative: 'item' });

    try {
      earlier.restore();
      expect(() => access.readCapturedBytes('item', 'current fixture fault')).toThrow('injected leaf metadata failure');
      expect(current.observed().injected).toBe(true);
    } finally {
      current.restore();
      earlier.restore();
    }

    expect(access.readText('item', 'after fixture restore')).toBe('preserved');
  });
});

windowsTest('Windows CAS closes the target descriptor when metadata capture fails', async () => {
  await withFixture(async (root) => {
    const access = requireSafeRepositoryAccess(root);
    realFs.writeFileSync(path.join(root, 'item'), 'before');
    const expected = new Bun.CryptoHasher('sha256').update('before').digest('hex');
    const probe = instrumentAttestation('stat-error', { root, relative: 'item' });

    try {
      await Promise.resolve(
        expect(access.replaceAtomicAsync('item', expected, 'after', 'replace item')).rejects.toThrow(
          'injected leaf metadata failure',
        ),
      );
    } finally {
      probe.restore();
    }

    const { injected, leafFd } = probe.observed();
    expect(injected).toBe(true);

    if (leafFd === undefined) throw new Error('Fixture leaf FD was not observed');
    expect(() => probes.realFstat(leafFd)).toThrow();
    expect(realFs.readFileSync(path.join(root, 'item'), 'utf8')).toBe('before');
    expect(realFs.readdirSync(root)).toEqual(['item']);
  });
});

windowsTest(
  'unit guard: a prepared Windows root freshly attests each write boundary once',
  async () => {
    await withFixture(async (root) => {
      const access = requireSafeRepositoryAccess(root);
      await access.prepareExclusiveCreation();
      const probe = instrumentAttestation('observe');

      try {
        await access.prepareExclusiveCreation();
        const perAttestation = probe.observed().leafStats;
        expect(perAttestation).toBeGreaterThan(0);

        await access.writeExclusiveAtomicAsync('item', 'before', 'create item');
        const afterCreate = probe.observed().leafStats;
        const expectedHash = new Bun.CryptoHasher('sha256').update('before').digest('hex');
        await access.replaceAtomicAsync('item', expectedHash, 'after', 'replace item');
        const afterReplace = probe.observed().leafStats;
        expect(await access.withExclusiveLockAsync('item', 'lock item', async () => 'locked')).toBe('locked');
        const afterLock = probe.observed().leafStats;

        expect({
          create: (afterCreate - perAttestation) / perAttestation,
          replace: (afterReplace - afterCreate) / perAttestation,
          lock: (afterLock - afterReplace) / perAttestation,
        }).toEqual({ create: 2, replace: 1, lock: 1 });
        expect(realFs.readFileSync(path.join(root, 'item'), 'utf8')).toBe('after');
        expect(realFs.readdirSync(root)).toEqual(['item']);
      } finally {
        probe.restore();
      }
    });
  },
  30_000,
);

windowsTestEach(
  'unit guard: %s attestation fault denies output and closes the leaf FD',
  async (fault) => {
    await withFixture(async (root) => {
      const creator = await requireSafeRepositoryAccess(root).prepareExclusiveCreation();
      const probe = instrumentAttestation(fault);

      try {
        await Promise.resolve(expect(creator.writeExclusive('denied', 'data', fault)).rejects.toThrow());
        expect(existsSync(path.join(root, 'denied'))).toBe(false);
      } finally {
        probe.restore();
      }

      const { injected, leafFd: fd } = probe.observed();
      expect(injected).toBe(true);

      if (fd === undefined) throw new Error('Attestation leaf FD was not observed');
      expect(() => fstatSync(fd)).toThrow();
    });
  },
  ['bytes', 'short-eof', 'leaf-identity', 'root-identity', 'postread', 'growth', 'truncation', 'oversize'] as const,
);

windowsTest('unit guard: consistent hardlink metadata remains allowed', async () => {
  await withFixture(async (root) => {
    const creator = await requireSafeRepositoryAccess(root).prepareExclusiveCreation();
    const probe = instrumentAttestation('hardlink');

    try {
      await creator.writeExclusive('allowed', 'data', 'hardlink metadata');
      expect(probe.observed().injected).toBe(true);
      expect(realFs.readFileSync(path.join(root, 'allowed'), 'utf8')).toBe('data');
    } finally {
      probe.restore();
    }
  });
});
