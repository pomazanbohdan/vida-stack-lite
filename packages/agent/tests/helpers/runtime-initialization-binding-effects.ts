import { expect, mock } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bindRuntimeInitialization, RuntimeInitializationBindingError } from '../../src/runtime-initialization.ts';
import { PROJECT_UPGRADE_OPERATION_PATH } from '../../src/config/project-paths.js';
import {
  SafeRepositoryLockContentionError,
  type SafeRepositoryAccess,
} from '../../src/config/safe-repository-access.ts';
import { loadFreshRuntimeInitializationModule } from './fresh-runtime-initialization.ts';
import { RuntimeConfigError } from '../../src/config/runtime-config-error-boundary.ts';
import { expectAsyncReturned } from './expect-rejection.ts';
import type { Binding } from './runtime-initialization-binding-fixture.ts';
import { expectNoRetryDelay } from './runtime-initialization-binding-locks.ts';

const safeModuleUrl = new URL('../../src/config/safe-repository-access.ts', import.meta.url).href;
const originals = async () => Object.freeze({ ...(await import('../../src/config/safe-repository-access.ts')) });

async function install(
  root: string,
  original: Awaited<ReturnType<typeof originals>>,
  wrap: (access: SafeRepositoryAccess) => SafeRepositoryAccess,
) {
  await mock.module(safeModuleUrl, () => ({
    ...original,
    requireSafeRepositoryAccess: (requestedRoot: string) => {
      const access = original.requireSafeRepositoryAccess(requestedRoot);

      return path.resolve(requestedRoot) === path.resolve(root) ? wrap(access) : access;
    },
  }));
}

async function captureReplacementFailure(
  { root, store, receiptPath }: Binding,
  failureMode: 'undefined' | 'typed-contention' | 'real-guard-contention',
) {
  const receiptBytes = readFileSync(receiptPath);
  const guardPath = path.join(path.dirname(receiptPath), '.' + path.basename(receiptPath) + '.cas.lock.reclaim');
  expect(existsSync(guardPath)).toBe(false);
  await import('../../src/runtime-initialization.ts');

  const originalSafeExports = await originals();

  const injectedCause =
    failureMode === 'typed-contention' ? new Error('replacement owner still holds the receipt lock') : undefined;

  const injectedContention =
    injectedCause !== undefined
      ? new originalSafeExports.SafeRepositoryLockContentionError('bind runtime initialization', injectedCause)
      : undefined;

  let isolatedBindingError: typeof RuntimeInitializationBindingError | undefined;
  let replaceAttempts = 0;
  let guardIdentity: { readonly dev: number; readonly ino: number } | undefined;
  let caught: unknown;

  try {
    await install(root, originalSafeExports, (access) => {
      const replaceAtomic = access.replaceAtomicAsync;

      return {
        ...access,
        replaceAtomicAsync: async (...args: Parameters<typeof replaceAtomic>) => {
          replaceAttempts += 1;

          if (injectedContention !== undefined) throw injectedContention;

          if (failureMode === 'real-guard-contention') {
            mkdirSync(guardPath);
            const stats = lstatSync(guardPath);
            guardIdentity = { dev: stats.dev, ino: stats.ino };

            return replaceAtomic(...args);
          }

          throw undefined;
        },
      };
    });
    const isolatedInitialization = await loadFreshRuntimeInitializationModule();

    isolatedBindingError = isolatedInitialization.RuntimeInitializationBindingError;
    await expectNoRetryDelay(() => isolatedInitialization.bindRuntimeInitialization(root, store));
  } catch (error) {
    caught = error;
  } finally {
    await mock.module(safeModuleUrl, () => originalSafeExports);
  }

  if (isolatedBindingError === undefined)
    throw new Error('Fresh initialization module was not imported.', { cause: caught });
  expect(caught).toBeInstanceOf(isolatedBindingError);

  if (!(caught instanceof isolatedBindingError))
    throw new Error('Replacement failure was not wrapped as a runtime initialization binding error.', {
      cause: caught,
    });
  expect(caught).toMatchObject({ name: 'RuntimeInitializationBindingError', code: 'GAP-RUNTIME-INIT-BIND-001' });
  expect(replaceAttempts).toBe(1);
  expect(readFileSync(receiptPath)).toEqual(receiptBytes);

  return { caught, injectedContention, injectedCause, receiptBytes, guardIdentity };
}

export async function contention(f: Binding) {
  const { receiptPath } = f;
  const { caught, injectedContention, injectedCause } = await captureReplacementFailure(f, 'typed-contention');
  expect(injectedContention).toBeInstanceOf(SafeRepositoryLockContentionError);
  expect(injectedCause).toBeInstanceOf(Error);

  if (injectedContention === undefined || injectedCause === undefined)
    throw new Error('Typed replacement contention fixture was not created.');
  expect(injectedContention.cause).toBe(injectedCause);
  expect(injectedCause.message).toBe('replacement owner still holds the receipt lock');
  expect(caught.cause).toBe(injectedContention);
  const realContention = await captureReplacementFailure(f, 'real-guard-contention');
  expect(realContention.caught.cause).toBeInstanceOf(SafeRepositoryLockContentionError);
  expect(readFileSync(receiptPath)).toEqual(realContention.receiptBytes);
  const guardIdentity = realContention.guardIdentity;

  if (guardIdentity === undefined) throw new Error('real replacement contention did not create a reclaim guard');
  const guardPath = path.join(path.dirname(receiptPath), '.' + path.basename(receiptPath) + '.cas.lock.reclaim');
  const retainedGuard = lstatSync(guardPath);
  expect(retainedGuard.dev).toBe(guardIdentity.dev);
  expect(retainedGuard.ino).toBe(guardIdentity.ino);
  const currentGuard = lstatSync(guardPath);

  if (currentGuard.dev === retainedGuard.dev && currentGuard.ino === retainedGuard.ino) rmdirSync(guardPath);
}

export async function undefinedFailure(f: Binding) {
  const { receiptPath, receipt, store, root } = f;
  const { caught, receiptBytes } = await captureReplacementFailure(f, 'undefined');
  expect(caught.message).toBe('runtime initialization binding failed: undefined');
  expect(Object.hasOwn(caught, 'cause')).toBe(true);
  expect(caught.cause).toBeUndefined();
  expect(readFileSync(receiptPath)).toEqual(receiptBytes);

  const bound = await expectAsyncReturned(() => bindRuntimeInitialization(root, store));
  expect(bound).toEqual({ ...receipt, workspace_binding_status: 'bound' });
  const boundBytes = readFileSync(receiptPath);
  expect(JSON.parse(boundBytes.toString('utf8'))).toEqual(bound);
  expect(await expectAsyncReturned(() => bindRuntimeInitialization(root, store))).toEqual(bound);
  expect(readFileSync(receiptPath)).toEqual(boundBytes);
}

export async function preEntry(
  { root, store, database, receiptPath }: Binding,
  collisions: readonly { code: 'EEXIST' | 'file_lock_timeout' }[],
) {
  const originalSafeExports = await originals();
  const receiptRelative = path.relative(root, receiptPath).replaceAll('\\', '/');
  const receiptBytes = readFileSync(receiptPath);
  const hostBefore = database.query('SELECT * FROM agent_host_state').all();
  let lockAttempts = 0;
  let callbackEntries = 0;
  let replacements = 0;
  const receiptLockCalls: Array<{ readonly target: string; readonly label: string }> = [];
  const fileExistsCalls: Array<{ readonly target: string; readonly label: string }> = [];
  const replacementCalls: Array<Parameters<SafeRepositoryAccess['replaceAtomicAsync']>> = [];

  const expectCalls = (locks: number, entries: number, writes: number) => {
    expect({ lockAttempts, callbackEntries, replacements }).toEqual({
      lockAttempts: locks,
      callbackEntries: entries,
      replacements: writes,
    });
    expect(receiptLockCalls).toEqual(
      Array.from({ length: locks }, () => ({ target: receiptRelative, label: 'bind runtime initialization' })),
    );
    expect(fileExistsCalls).toEqual(
      Array.from({ length: entries }, () => ({ target: receiptRelative, label: 'runtime initialization receipt' })),
    );
  };

  try {
    await install(root, originalSafeExports, (access) => {
      return {
        ...access,
        withExclusiveLockAsync: async <T>(target: string, label: string, operation: () => Promise<T>) => {
          if (target !== receiptRelative) return access.withExclusiveLockAsync(target, label, operation);
          receiptLockCalls.push({ target, label });
          lockAttempts++;

          if (lockAttempts <= collisions.length) throw collisions[lockAttempts - 1];

          return access.withExclusiveLockAsync(target, label, async () => {
            callbackEntries++;

            return operation();
          });
        },
        fileExists: (target: string, label: string) => {
          if (target === receiptRelative) fileExistsCalls.push({ target, label });

          return access.fileExists(target, label);
        },
        replaceAtomicAsync: async (...args: Parameters<typeof access.replaceAtomicAsync>) => {
          replacements++;
          replacementCalls.push(args);

          return access.replaceAtomicAsync(...args);
        },
      };
    });
    const isolated = await loadFreshRuntimeInitializationModule();

    const upgradeMarkerPath = path.join(root, PROJECT_UPGRADE_OPERATION_PATH);
    mkdirSync(path.dirname(upgradeMarkerPath), { recursive: true });
    const upgradeMarkerBytes = Buffer.from('controlled incomplete project-upgrade barrier fixture\n');
    writeFileSync(upgradeMarkerPath, upgradeMarkerBytes, { flag: 'wx' });
    const upgradeMarkerIdentity = lstatSync(upgradeMarkerPath);
    let upgradeDenied: unknown;

    try {
      await expectNoRetryDelay(() => isolated.bindRuntimeInitialization(root, store));
    } catch (error) {
      upgradeDenied = error;
    }

    expect(upgradeDenied).toBeInstanceOf(isolated.RuntimeInitializationBindingError);
    expect(upgradeDenied).toMatchObject({
      name: 'RuntimeInitializationBindingError',
      code: 'GAP-RUNTIME-INIT-BIND-001',
      message:
        'runtime initialization binding failed: Project activation is missing while current .vida outputs remain; recover the existing upgrade before configuration access.',
    });

    if (upgradeDenied instanceof isolated.RuntimeInitializationBindingError) {
      expect(upgradeDenied.cause).toBeInstanceOf(RuntimeConfigError);
      expect(upgradeDenied.cause).toMatchObject({
        code: 'GAP-RUNTIME-CONFIG-001',
        message:
          'Project activation is missing while current .vida outputs remain; recover the existing upgrade before configuration access.',
      });
    }

    expectCalls(0, 0, 0);
    expect(replacementCalls).toEqual([]);
    expect(readFileSync(receiptPath)).toEqual(receiptBytes);
    expect(database.query('SELECT * FROM agent_host_state').all()).toEqual(hostBefore);
    expect(readFileSync(upgradeMarkerPath)).toEqual(upgradeMarkerBytes);
    const retainedUpgradeMarker = lstatSync(upgradeMarkerPath);
    expect(retainedUpgradeMarker.dev).toBe(upgradeMarkerIdentity.dev);
    expect(retainedUpgradeMarker.ino).toBe(upgradeMarkerIdentity.ino);
    unlinkSync(upgradeMarkerPath);

    const bound = await expectAsyncReturned(() => isolated.bindRuntimeInitialization(root, store));
    expect(readFileSync(receiptPath, 'utf8')).toBe(JSON.stringify(bound, null, 2) + '\n');

    expectCalls(collisions.length + 1, 1, 1);
    expect(replacementCalls).toEqual([
      [
        receiptRelative,
        createHash('sha256').update(receiptBytes).digest('hex'),
        JSON.stringify(bound, null, 2) + '\n',
        'bind runtime initialization',
      ],
    ]);
    const boundBytes = readFileSync(receiptPath);
    expect(await expectAsyncReturned(() => isolated.bindRuntimeInitialization(root, store))).toEqual(bound);
    expect(readFileSync(receiptPath)).toEqual(boundBytes);

    expectCalls(collisions.length + 2, 2, 1);
    expect(replacementCalls).toHaveLength(1);
    expect(database.query('SELECT * FROM agent_host_state').all()).toEqual(hostBefore);

    return bound;
  } finally {
    await mock.module(safeModuleUrl, () => originalSafeExports);
  }
}

async function afterRestore({ root, store, receipt, receiptPath }: Binding) {
  const bound = await expectAsyncReturned(() => bindRuntimeInitialization(root, store));
  expect(bound).toEqual({ ...receipt, workspace_binding_status: 'bound' });
  expect(readFileSync(receiptPath, 'utf8')).toBe(JSON.stringify(bound, null, 2) + '\n');
}

export async function disagree(f: Binding) {
  const { root, receiptPath, database, store } = f;
  const pathsModuleUrl = new URL('../../src/config/project-paths.ts', import.meta.url).href;
  const originalPaths = Object.freeze({ ...(await import('../../src/config/project-paths.ts')) });
  const originalSafe = Object.freeze({ ...(await import('../../src/config/safe-repository-access.ts')) });
  const receiptBytes = readFileSync(receiptPath);
  const hostRows = database.query('SELECT * FROM agent_host_state').all();
  let injected = 0;
  let replacements = 0;

  try {
    await mock.module(pathsModuleUrl, () => ({
      ...originalPaths,
      runtimeConfigurationSourceFor: (config: Parameters<typeof originalPaths.runtimeConfigurationSourceFor>[0]) => {
        const source = originalPaths.runtimeConfigurationSourceFor(config);

        if (source === originalPaths.LEGACY_RUNTIME_CONFIGURATION_PATH && injected === 0) {
          injected++;

          return originalPaths.PROJECT_CONFIGURATION_PATHS.project;
        }

        return source;
      },
    }));

    await install(root, originalSafe, (access) => {
      return {
        ...access,
        replaceAtomicAsync: async (...args: Parameters<typeof access.replaceAtomicAsync>) => {
          replacements++;

          return access.replaceAtomicAsync(...args);
        },
      };
    });
    const isolated = await loadFreshRuntimeInitializationModule();

    let failure: unknown;

    try {
      await isolated.bindRuntimeInitialization(root, store);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(isolated.RuntimeInitializationBindingError);
    expect(failure).toHaveProperty('message', 'runtime configuration selection changed');
    expect({ injected, replacements }).toEqual({ injected: 1, replacements: 0 });
    expect(readFileSync(receiptPath)).toEqual(receiptBytes);
    expect(database.query('SELECT * FROM agent_host_state').all()).toEqual(hostRows);
  } finally {
    await mock.module(safeModuleUrl, () => originalSafe);
    await mock.module(pathsModuleUrl, () => originalPaths);
  }

  await afterRestore(f);
}

export async function generic(f: Binding) {
  const { root, receiptPath, store } = f;
  const receiptBytes = readFileSync(receiptPath);
  await import('../../src/runtime-initialization.ts');

  const originalSafeExports = await originals();
  const lockFailure = new Error('generic pre-entry lock failure');
  let isolatedBindingError: typeof RuntimeInitializationBindingError | undefined;
  let lockAttempts = 0;
  let caught: unknown;

  try {
    await install(root, originalSafeExports, (access) => {
      return {
        ...access,
        withExclusiveLockAsync: async () => {
          lockAttempts += 1;
          throw lockFailure;
        },
      };
    });
    const isolatedInitialization = await loadFreshRuntimeInitializationModule();

    isolatedBindingError = isolatedInitialization.RuntimeInitializationBindingError;
    await expectNoRetryDelay(() => isolatedInitialization.bindRuntimeInitialization(root, store));
  } catch (error) {
    caught = error;
  } finally {
    await mock.module(safeModuleUrl, () => originalSafeExports);
  }

  if (isolatedBindingError === undefined)
    throw new Error('Fresh initialization module was not imported.', { cause: caught });
  expect(caught).toBeInstanceOf(isolatedBindingError);
  expect(lockAttempts).toBe(1);

  if (caught instanceof isolatedBindingError) expect(caught.cause).toBe(lockFailure);
  expect(readFileSync(receiptPath)).toEqual(receiptBytes);

  await afterRestore(f);
}
