import { expect, spyOn } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { rejectionReason } from './expect-rejection.ts';
import { stat } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { LibSQLStore } from '@mastra/libsql';
import * as libsql from '@mastra/libsql';
import { removeFixtureRoot } from '../../tooling/admission-gate-fixture.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runLibSqlSmoke } from '../../src/orchestration/mastra-engine.ts';
import { isObjectValue, isFunctionValue } from '../../src/contracts/predicate-primitives.ts';

function isConstructorHook(value: (implementation: never) => void): value is (implementation: () => never) => void {
  return isFunctionValue(value);
}

function storeMethods() {
  const { init, close } = Object.getOwnPropertyDescriptors(LibSQLStore.prototype);

  if (!init.value || !close.value) throw new Error('Expected LibSQL init and close methods');

  return { originalInit: init.value, originalClose: close.value };
}

export const libSqlCases = {
  async 'LibSQL constructor failure preserves its cause and removes the temporary root'() {
    const deadline = performance.now() + 5_000;
    const failure = new Error('injected LibSQL constructor failure');
    const originalConstructor = libsql.LibSQLStore;
    const rootObservation = observeLibSqlSmokeRoot();
    let observedRoot: string | undefined;

    try {
      const constructor = spyOn(libsql, 'LibSQLStore');

      try {
        // Bun types constructor spies as non-callable.
        const install = constructor.mockImplementation.bind(constructor);

        if (!isConstructorHook(install)) throw new Error('Expected a constructor spy');

        install(function failConstruction() {
          throw failure;
        });
        const rejected = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
        rootObservation.assertOneRoot();
        observedRoot = rootObservation.root();
        expect(rejected).toBe(failure);
        expect(constructor).toHaveBeenCalledTimes(1);
        expect(await libSqlSmokeRootExists(observedRoot)).toBe(false);
      } finally {
        constructor.mockRestore();
      }
    } catch (error) {
      if (observedRoot !== undefined) console.error(`Failed LibSQL constructor fixture root: ${observedRoot}`);
      throw error;
    } finally {
      rootObservation.restore();
    }

    expect(libsql.LibSQLStore).toBe(originalConstructor);
    expect(await runLibSqlSmoke()).toEqual({ reopened: true, persisted: true, cleanupDeferred: false });
    assertLibSqlSmokeDeadline(deadline, 'constructor failure and restored store');
  },

  async 'LibSQL cleanup retries the first store after its initial close fails'() {
    const deadline = performance.now() + 5_000;
    const { originalClose } = storeMethods();
    const rootObservation = observeLibSqlSmokeRoot();
    let closeCalls = 0;

    const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
      closeCalls += 1;

      if (closeCalls === 1) throw new Error('injected initial LibSQL close failure');
      await originalClose.call(this);
    });

    try {
      const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
      rootObservation.assertOneRoot();
      assertLibSqlSmokeDeadline(deadline, 'initial-close retry');
      expect(failure).toBeInstanceOf(Error);

      if (!(failure instanceof Error)) throw new Error('Expected LibSQL smoke to reject with an Error.');
      expect(failure.message).toBe('injected initial LibSQL close failure');
      expect(closeCalls).toBe(2);
    } finally {
      close.mockRestore();
      rootObservation.restore();
    }

    expect(await libSqlSmokeRootExists(rootObservation.root())).toBe(false);
    assertLibSqlSmokeDeadline(deadline, 'initial-close retry cleanup');
  },

  async 'LibSQL smoke preserves body and close failures and retains the root'() {
    const deadline = performance.now() + 5_000;
    const { originalInit, originalClose } = storeMethods();
    const rootObservation = observeLibSqlSmokeRoot();
    const bodyFailure = new Error('injected LibSQL smoke body failure');
    const closeFailure = new Error('injected LibSQL cleanup close failure');
    let closeCalls = 0;

    const init = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (this: LibSQLStore) {
      await originalInit.call(this);
      throw bodyFailure;
    });

    const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
      closeCalls += 1;
      await originalClose.call(this);
      throw closeFailure;
    });

    try {
      const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
      rootObservation.assertOneRoot();
      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('Expected LibSQL smoke to reject with AggregateError.');
      const errors: unknown[] = failure.errors;
      expect(errors[0]).toBe(bodyFailure);
      expect(errors[1]).toBeInstanceOf(AggregateError);
      const cleanupFailure = errors[1];

      if (!(cleanupFailure instanceof AggregateError))
        throw new Error('Expected LibSQL cleanup failure to be AggregateError.');
      expect(cleanupFailure.errors).toEqual([closeFailure]);

      const retainedRoot = retainedLibSqlSmokeRoot(failure);
      expect(retainedRoot).toBe(rootObservation.root());
      expect(await libSqlSmokeRootExists(retainedRoot)).toBe(true);
      expect(closeCalls).toBe(1);
      assertLibSqlSmokeDeadline(deadline, 'body and close failure assertions');
    } finally {
      close.mockRestore();
      init.mockRestore();
      rootObservation.restore();
    }

    await removeRetainedLibSqlSmokeRoot(rootObservation.root(), deadline);
  },

  async 'LibSQL smoke reports cleanup-only failure and retains the root'() {
    const deadline = performance.now() + 5_000;
    const { originalClose } = storeMethods();
    const rootObservation = observeLibSqlSmokeRoot();
    const closeFailure = new Error('injected final LibSQL close failure');
    let closeCalls = 0;

    const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
      closeCalls += 1;
      await originalClose.call(this);

      if (closeCalls === 2) throw closeFailure;
    });

    try {
      const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
      rootObservation.assertOneRoot();
      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('Expected LibSQL smoke to reject with AggregateError.');
      expect(failure.errors).toEqual([closeFailure]);

      const retainedRoot = retainedLibSqlSmokeRoot(failure);
      expect(retainedRoot).toBe(rootObservation.root());
      expect(await libSqlSmokeRootExists(retainedRoot)).toBe(true);
      expect(closeCalls).toBe(2);
      assertLibSqlSmokeDeadline(deadline, 'cleanup-only failure assertions');
    } finally {
      close.mockRestore();
      rootObservation.restore();
    }

    await removeRetainedLibSqlSmokeRoot(rootObservation.root(), deadline);
  },

  async 'LibSQL smoke preserves a thrown undefined body failure after successful cleanup'() {
    const deadline = performance.now() + 5_000;
    const { originalInit, originalClose } = storeMethods();
    const rootObservation = observeLibSqlSmokeRoot();
    let closeCalls = 0;

    const init = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (this: LibSQLStore) {
      await originalInit.call(this);
      throw undefined;
    });

    const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
      closeCalls += 1;
      await originalClose.call(this);
    });

    try {
      expect(await rejectionReason(rootObservation.run(() => runLibSqlSmoke()))).toBeUndefined();
      rootObservation.assertOneRoot();
      expect(closeCalls).toBe(1);
      expect(await libSqlSmokeRootExists(rootObservation.root())).toBe(false);
      assertLibSqlSmokeDeadline(deadline, 'thrown-undefined cleanup assertions');
    } finally {
      close.mockRestore();
      init.mockRestore();
      rootObservation.restore();
    }
  },

  async 'LibSQL smoke preserves a thrown undefined body failure and cleanup cause'() {
    const deadline = performance.now() + 5_000;
    const { originalInit, originalClose } = storeMethods();
    const rootObservation = observeLibSqlSmokeRoot();
    const closeFailure = new Error('injected LibSQL close failure after undefined body failure');

    const init = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (this: LibSQLStore) {
      await originalInit.call(this);
      throw undefined;
    });

    const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
      await originalClose.call(this);
      throw closeFailure;
    });

    try {
      const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
      rootObservation.assertOneRoot();
      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('Expected LibSQL smoke to reject with AggregateError.');
      const errors: unknown[] = failure.errors;
      expect(errors).toHaveLength(2);
      expect(errors[0]).toBeUndefined();
      expect(errors[1]).toBeInstanceOf(AggregateError);
      const cleanupFailure = errors[1];

      if (!(cleanupFailure instanceof AggregateError))
        throw new Error('Expected LibSQL cleanup failure to be AggregateError.');
      expect(cleanupFailure.errors).toEqual([closeFailure]);

      const retainedRoot = retainedLibSqlSmokeRoot(failure);
      expect(retainedRoot).toBe(rootObservation.root());
      expect(await libSqlSmokeRootExists(retainedRoot)).toBe(true);
      assertLibSqlSmokeDeadline(deadline, 'undefined body and cleanup failure assertions');
    } finally {
      close.mockRestore();
      init.mockRestore();
      rootObservation.restore();
    }

    await removeRetainedLibSqlSmokeRoot(rootObservation.root(), deadline);
  },

  async 'LibSQL smoke returns the public success shape after closing and removing its root'() {
    const deadline = performance.now() + 5_000;
    const { originalClose } = storeMethods();
    const rootObservation = observeLibSqlSmokeRoot();
    let closeCalls = 0;

    const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
      closeCalls += 1;
      await originalClose.call(this);
    });

    try {
      expect(await rootObservation.run(() => runLibSqlSmoke())).toEqual({
        reopened: true,
        persisted: true,
        cleanupDeferred: false,
      });
      rootObservation.assertOneRoot();
      expect(closeCalls).toBe(2);
      expect(await libSqlSmokeRootExists(rootObservation.root())).toBe(false);
      assertLibSqlSmokeDeadline(deadline, 'successful smoke cleanup assertions');
    } finally {
      close.mockRestore();
      rootObservation.restore();
    }
  },
};

function observeLibSqlSmokeRoot() {
  const observedRoots: string[] = [];
  const scopeToken = Symbol('LibSQL smoke root observation');
  const scope = new AsyncLocalStorage<symbol>();
  const original = fsPromises.mkdtemp;
  const smokePrefix = path.join(tmpdir(), 'agent-runtime-new-libsql-');

  const observer = spyOn(fsPromises, 'mkdtemp').mockImplementation(
    new Proxy(original, {
      async apply(target, receiver, args: Parameters<typeof original>) {
        const root = await target.apply(receiver, args);

        if (scope.getStore() === scopeToken && args[0] === smokePrefix) observedRoots.push(root.toString());

        return root;
      },
    }),
  );

  return {
    assertOneRoot(): void {
      expect(observedRoots).toHaveLength(1);
    },
    restore(): void {
      observer.mockRestore();
    },
    root(): string {
      const [root] = observedRoots;

      if (root === undefined || observedRoots.length !== 1)
        throw new Error('Expected exactly one root from this LibSQL smoke invocation');

      return root;
    },
    run<T>(operation: () => Promise<T>): Promise<T> {
      return scope.run(scopeToken, operation);
    },
  };
}

async function libSqlSmokeRootExists(root: string): Promise<boolean> {
  try {
    await stat(root);

    return true;
  } catch (error) {
    if (isObjectValue(error) && error !== null && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

function assertLibSqlSmokeDeadline(deadline: number, stage: string): void {
  if (!Number.isFinite(deadline) || performance.now() >= deadline)
    throw new Error(`LibSQL smoke case deadline elapsed ${stage}`);
}

async function removeRetainedLibSqlSmokeRoot(root: string, deadline: number): Promise<void> {
  assertLibSqlSmokeDeadline(deadline, 'before retained-root cleanup');
  await removeFixtureRoot(root);
  assertLibSqlSmokeDeadline(deadline, 'after retained-root cleanup');

  if (await libSqlSmokeRootExists(root)) throw new Error(`LibSQL smoke root remained after cleanup: ${root}`);
  assertLibSqlSmokeDeadline(deadline, 'after retained-root cleanup verification');
}

function retainedLibSqlSmokeRoot(failure: AggregateError): string {
  const prefix = 'LibSQL smoke cleanup failed; retained temporary root: ';

  if (failure.message.startsWith(prefix)) return failure.message.slice(prefix.length);

  for (const error of failure.errors) {
    if (!(error instanceof AggregateError)) continue;

    try {
      return retainedLibSqlSmokeRoot(error);
    } catch {
      continue;
    }
  }

  throw new Error('LibSQL smoke error did not report retained root custody');
}
