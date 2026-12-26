import { expect, spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bindRuntimeInitialization, RuntimeInitializationBindingError } from '../../src/runtime-initialization.ts';
import { SafeRepositoryLockContentionError } from '../../src/config/safe-repository-access.ts';
import { expectAsyncReturned } from './expect-rejection.ts';
import type { Binding } from './runtime-initialization-binding-fixture.ts';

export async function expectNoRetryDelay<T>(action: () => Promise<T>): Promise<T> {
  let retrySleeps = 0;
  let result!: T;
  let failure: { readonly error: unknown } | undefined;

  const sleepSpy = spyOn(Bun, 'sleep').mockImplementation(() => {
    retrySleeps += 1;
    throw new Error('Initialization scheduled a forbidden retry delay');
  });

  try {
    try {
      result = await action();
    } catch (error) {
      failure = { error };
    }
  } finally {
    sleepSpy.mockRestore();
  }
  // Preserve a primary assertion, but always reject an attempted forbidden retry.

  if (!failure || retrySleeps !== 0) expect(retrySleeps).toBe(0);

  if (failure) throw failure.error;

  return result;
}

async function expectAdmissionExpiry<T>(
  action: () => Promise<T>,
  assertRetainedState: () => void,
  label: string,
): Promise<RuntimeInitializationBindingError | undefined> {
  const originalNow = Date.now;
  const startedWallTime = originalNow();
  const deadline = startedWallTime + 5_000;
  let caught: unknown;
  let bindingSettled = false;
  let clockAdvanced = false;
  Date.now = () => startedWallTime;
  let binding: Promise<T>;

  try {
    binding = action();
  } catch (error) {
    Date.now = originalNow;
    throw error;
  }

  const observedBinding = binding.then(
    () => {
      bindingSettled = true;

      return { status: 'fulfilled' as const };
    },
    (error) => {
      bindingSettled = true;

      const rejection: unknown = error;

      return { status: 'rejected' as const, error: rejection };
    },
  );

  let bodyFailure: { readonly error: unknown } | undefined;
  let drainFailure: { readonly error: unknown } | undefined;

  try {
    const firstAttempt = await Promise.race([
      observedBinding.then(({ status }) => status),
      new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 25)),
    ]);

    expect(firstAttempt).toBe('pending');
    expect(originalNow()).toBeLessThan(deadline);
    assertRetainedState();

    Date.now = () => deadline;
    clockAdvanced = true;
    expect(Date.now()).toBe(deadline);

    try {
      await expectNoRetryDelay(() => binding);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RuntimeInitializationBindingError);

    if (caught instanceof RuntimeInitializationBindingError)
      expect(caught.cause).toBeInstanceOf(SafeRepositoryLockContentionError);
  } catch (error) {
    bodyFailure = { error };
  } finally {
    try {
      if (!bindingSettled) {
        Date.now = () => deadline;
        clockAdvanced = true;
        const drained = await expectNoRetryDelay(() => observedBinding);

        if (
          drained.status === 'fulfilled' ||
          !(drained.error instanceof RuntimeInitializationBindingError) ||
          !(drained.error.cause instanceof SafeRepositoryLockContentionError)
        )
          drainFailure = {
            error:
              drained.status === 'fulfilled'
                ? new Error(`${label} binding unexpectedly completed while draining`)
                : drained.error,
          };
      } else if (!clockAdvanced && bodyFailure !== undefined) {
        const settled = await observedBinding;
        drainFailure = {
          error:
            settled.status === 'fulfilled'
              ? new Error(`${label} binding unexpectedly completed before expiry`)
              : settled.error,
        };
      }
    } catch (error) {
      drainFailure = { error };
    } finally {
      Date.now = originalNow;
    }
  }

  if (bodyFailure !== undefined && drainFailure !== undefined)
    throw new AggregateError([bodyFailure.error, drainFailure.error], `${label} assertion and binding drain failed`, {
      cause: bodyFailure.error,
    });

  if (bodyFailure !== undefined) throw bodyFailure.error;

  if (drainFailure !== undefined) throw drainFailure.error;

  if (!(caught instanceof RuntimeInitializationBindingError))
    throw new Error(`${label} binding did not fail with a binding error`);

  return caught;
}

function activationGuard(root: string) {
  const vida = path.join(root, '.vida');
  mkdirSync(vida, { recursive: true });
  expect(existsSync(path.join(vida, 'activation.v1.json'))).toBe(false);

  return path.join(vida, '.activation.v1.json.cas.lock.reclaim');
}

const identity = (file: string, original: { dev: number; ino: number }) => {
  const retained = lstatSync(file);
  expect(retained.dev).toBe(original.dev);
  expect(retained.ino).toBe(original.ino);

  return retained;
};

async function expectPending(binding: Promise<unknown>) {
  const firstAttempt = await Promise.race([
    binding.then(
      () => 'fulfilled',
      () => 'rejected',
    ),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 25)),
  ]);

  expect(firstAttempt).toBe('pending');
}

export async function guard({ root, receiptPath, store, receipt }: Binding, mode: 'wait' | 'activation' | 'receipt') {
  const atReceipt = mode === 'receipt';
  const guardPath = atReceipt ? receiptPath + '.lock.reclaim' : activationGuard(root);
  mkdirSync(guardPath);
  const guardIdentity = lstatSync(guardPath);
  const receiptBytes = readFileSync(receiptPath);

  const receiptIdentity = atReceipt ? lstatSync(receiptPath) : undefined;
  const databasePath = path.join(root, '.agent/host.sqlite');
  const hostSnapshot = atReceipt ? readFileSync(databasePath) : undefined;

  const retained = () => {
    expect(readFileSync(receiptPath)).toEqual(receiptBytes);

    if (receiptIdentity && hostSnapshot) {
      identity(receiptPath, receiptIdentity);
      expect(readFileSync(databasePath)).toEqual(hostSnapshot);
    }

    identity(guardPath, guardIdentity);
  };

  const clear = () => {
    const currentGuard = lstatSync(guardPath);

    if (currentGuard.dev === guardIdentity.dev && currentGuard.ino === guardIdentity.ino) rmdirSync(guardPath);
  };

  const bind = () => bindRuntimeInitialization(root, store);

  if (mode === 'wait') {
    const binding = bind();

    try {
      await expectPending(binding);
      retained();
    } finally {
      clear();
    }

    expect(await expectAsyncReturned(() => binding)).toEqual({ ...receipt, workspace_binding_status: 'bound' });

    return;
  }

  const caught = await expectAdmissionExpiry(
    bind,
    retained,
    atReceipt ? 'receipt lock admission' : 'read-only preflight',
  );

  expect(caught).toBeInstanceOf(RuntimeInitializationBindingError);

  if (caught instanceof RuntimeInitializationBindingError)
    expect(caught.cause).toBeInstanceOf(SafeRepositoryLockContentionError);

  retained();
  clear();
}

export async function unsafe({ root, store, receiptPath }: Binding) {
  const guardPath = activationGuard(root);
  const target = mkdtempSync(path.join(tmpdir(), 'vida-init-unsafe-guard-'));
  symlinkSync(target, guardPath, 'dir');
  const guardIdentity = lstatSync(guardPath);
  const receiptBytes = readFileSync(receiptPath);
  let caught: unknown;

  try {
    await expectNoRetryDelay(() => bindRuntimeInitialization(root, store));
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(RuntimeInitializationBindingError);

  if (caught instanceof RuntimeInitializationBindingError) {
    expect(caught.cause).toBeInstanceOf(Error);
    expect(caught.cause).not.toBeInstanceOf(SafeRepositoryLockContentionError);
  }

  expect(readFileSync(receiptPath)).toEqual(receiptBytes);

  identity(guardPath, guardIdentity);
  unlinkSync(guardPath);
  rmSync(target, { recursive: true, force: true });
}

export async function quarantine({ root, receipt, store, receiptPath }: Binding, orphan: boolean) {
  const vida = path.join(root, '.vida');
  mkdirSync(vida, { recursive: true });
  const lockName = '.activation.v1.json.cas.lock';
  const quarantinePath = path.join(vida, `.${lockName}.${randomUUID()}.reclaimed`);

  const quarantineBytes = Buffer.from((orphan ? 'orphan' : 'owned') + ' activation lock quarantine fixture\n');
  writeFileSync(quarantinePath, quarantineBytes, { flag: 'wx' });
  const quarantineIdentity = lstatSync(quarantinePath);
  const receiptBytes = readFileSync(receiptPath);
  const receiptIdentity = lstatSync(receiptPath);
  const databasePath = path.join(root, '.agent/host.sqlite');
  const hostSnapshot = readFileSync(databasePath);

  const retained = () => {
    expect(readFileSync(receiptPath)).toEqual(receiptBytes);
    identity(receiptPath, receiptIdentity);

    if (orphan) expect(readFileSync(databasePath)).toEqual(hostSnapshot);
    expect(readFileSync(quarantinePath)).toEqual(quarantineBytes);

    return identity(quarantinePath, quarantineIdentity);
  };

  const bind = () => bindRuntimeInitialization(root, store);

  if (orphan) {
    const caught = await expectAdmissionExpiry(bind, retained, 'orphan lock quarantine');
    expect(caught).toBeInstanceOf(RuntimeInitializationBindingError);

    if (caught instanceof RuntimeInitializationBindingError)
      expect(caught.cause).toBeInstanceOf(SafeRepositoryLockContentionError);

    retained();

    return;
  }

  const binding = bind();
  await expectPending(binding);
  const retainedQuarantine = retained();

  if (retainedQuarantine.dev === quarantineIdentity.dev && retainedQuarantine.ino === quarantineIdentity.ino)
    unlinkSync(quarantinePath);
  const bound = await expectAsyncReturned(() => binding);
  expect(bound).toEqual({ ...receipt, workspace_binding_status: 'bound' });
  const boundBytes = readFileSync(receiptPath);
  expect(boundBytes).not.toEqual(receiptBytes);
  expect(await expectAsyncReturned(() => bindRuntimeInitialization(root, store))).toEqual(bound);
  expect(readFileSync(receiptPath)).toEqual(boundBytes);
  expect(readFileSync(databasePath)).toEqual(hostSnapshot);
}
