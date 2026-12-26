import { expect } from 'bun:test';
import path from 'node:path';
import {
  fixture,
  actualFs,
  completedRoots,
  descriptorIdentity,
  expectClosedWithEbadf,
  closeOnlyCapturedDescriptor,
} from './lock-payload-custody-fs.ts';

const { lstatSync, readFileSync, readlinkSync } = actualFs;

type Observation = ReturnType<typeof fixture>;

export function capture(run: () => void) {
  try {
    run();
  } catch (error) {
    if (error !== undefined && !(error instanceof Error)) throw error;

    return error;
  }

  throw new Error('Expected a thrown outcome');
}

export function aggregate(error: Error | undefined) {
  expect(error).toBeInstanceOf(AggregateError);

  if (!(error instanceof AggregateError)) throw new Error('Expected an aggregate failure');

  return error;
}

export function ordered(error: Error | undefined, ...errors: Error[]) {
  const observed = aggregate(error);
  expect(observed.errors).toEqual(errors);
  expect(observed.cause).toBe(errors[0]);
}

function descriptors({ s }: Observation) {
  const { ownedLockFd: lockFd, ownedParentFd: parentFd } = s;
  expect(lockFd).toBeDefined();
  expect(parentFd).toBeDefined();

  if (lockFd === undefined || parentFd === undefined) throw new Error('owned descriptors were not captured');

  return { lockFd, parentFd };
}

export function expectClosed(obs: Observation) {
  const { lockFd, parentFd } = descriptors(obs);
  expect(lockFd).not.toBe(parentFd);
  expectClosedWithEbadf(lockFd);
  expectClosedWithEbadf(parentFd);
}

export function lockBytes(label: string) {
  return Buffer.from(JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: process.pid, label }));
}

export function expectAdmission(
  obs: Observation,
  label: string,
  parentFails: boolean,
  target = obs.target,
  guardPath = obs.guardPath,
) {
  const { root, s } = obs;
  expect(s.postDeleteFsyncCount).toBe(1);
  expect(actualFs.existsSync(guardPath)).toBe(false);
  const expectedBytes = lockBytes(label);
  expect(readFileSync(target)).toEqual(expectedBytes);
  const { lockFd, parentFd } = descriptors(obs);
  const lockIdentity = s.ownedDescriptorIdentities.get(lockFd);
  expect(lockIdentity).toBeDefined();

  if (!lockIdentity) throw new Error('admission lock identity was not captured');
  const retained = lstatSync(target, { bigint: true });
  expect(retained.dev).toBe(lockIdentity.dev);
  expect(retained.ino).toBe(lockIdentity.ino);
  expect(readFileSync(target)).toEqual(expectedBytes);
  expectClosedWithEbadf(lockFd);

  if (!parentFails) {
    expectClosedWithEbadf(parentFd);

    return;
  }

  const parentIdentity = s.ownedDescriptorIdentities.get(parentFd);

  if (parentIdentity === undefined) throw new Error('admission parent identity was not captured');
  expect(descriptorIdentity(parentFd)).toEqual(parentIdentity);

  if (s.activeCasAdmission) {
    expect(s.activeCasAdmission.parentFd).toBe(parentFd);
    expect(readlinkSync('/proc/self/fd/' + String(parentFd))).toBe(root);
  }

  closeOnlyCapturedDescriptor(parentFd, root);
}

export function expectRemoved(obs: Observation) {
  expect(actualFs.existsSync(obs.target)).toBe(false);
  expect(actualFs.existsSync(obs.guardPath)).toBe(false);
}

export function expectReadClose(obs: Observation, removalFailed: boolean) {
  const { s, target } = obs;
  expect(s.failPayloadClose).toBe(false);
  const { lockFd } = descriptors(obs);
  const currentFd = s.failedPayloadFd;
  expect(currentFd).toBeDefined();

  if (currentFd === undefined) throw new Error('release close descriptor was not captured');

  if (removalFailed) {
    expect(currentFd).not.toBe(lockFd);

    if (s.releaseCurrentLockFd === undefined) throw new Error('release read descriptor was not captured');
    expect(currentFd).toBe(s.releaseCurrentLockFd);
  }

  expectClosed(obs);
  const identity = s.ownedDescriptorIdentities.get(lockFd);

  if (!identity) throw new Error('release lock identity was not captured');
  expect(descriptorIdentity(currentFd)).toEqual(identity);
  expectRemoved(obs);
  closeOnlyCapturedDescriptor(currentFd, target);
}

export function verifyOwned(obs: Observation, check: (lockFd: number, parentFd: number) => void) {
  const { root, s, target } = obs;

  try {
    const { lockFd, parentFd } = descriptors(obs);
    expect(s.ownedCloseAttempts).toEqual([lockFd, parentFd]);
    check(lockFd, parentFd);
  } finally {
    closeOnlyCapturedDescriptor(s.ownedLockFd, target);
    closeOnlyCapturedDescriptor(s.ownedParentFd, root);
  }

  completedRoots.add(root);
}

function expectRetainedLock(
  root: string,
  label: string,
  beforeBytes: Buffer | undefined,
  beforeIdentity: { readonly dev: bigint; readonly ino: bigint } | undefined,
): void {
  const target = path.join(root, 'owner.lock.lock');
  const bytes = readFileSync(target);
  expect(bytes).toEqual(
    Buffer.from(JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: process.pid, label })),
  );
  expect(beforeBytes).toBeDefined();
  expect(beforeIdentity).toBeDefined();

  if (!beforeBytes || !beforeIdentity) throw new Error('owned lock beforeimage was not captured');
  expect(Buffer.from(bytes)).toEqual(Buffer.from(beforeBytes));
  const afterIdentity = lstatSync(target, { bigint: true });
  expect(afterIdentity.dev).toBe(beforeIdentity.dev);
  expect(afterIdentity.ino).toBe(beforeIdentity.ino);
}

export async function verifyRelease(mode: 'sync' | 'async', label: string, failCallback: boolean) {
  const obs = fixture();
  const { s, root, target, access, guardPath } = obs;
  expect(access.provider).toBe('linux-proc-fd');
  s.reclaimGuardOwnerPath = path.join(guardPath, 'owner.json');
  const releaseError = Object.assign(new Error('injected reclaim guard owner fsync failure'), { code: 'EIO' });
  s.reclaimGuardFsyncFailure = releaseError;
  s.failReclaimGuardFsync = true;
  const callbackError = new Error(mode + ' operation sentinel');
  const bothClose = mode === 'async' && failCallback;
  let calls = 0;
  let beforeBytes: Buffer | undefined;
  let beforeIdentity: { readonly dev: bigint; readonly ino: bigint } | undefined;

  function settle() {
    beforeBytes = readFileSync(target);
    beforeIdentity = lstatSync(target, { bigint: true });
    s.releaseCallbackSettled = true;
    s.failOwnedLockClose = bothClose;
    s.failOwnedParentClose = bothClose;

    if (failCallback) throw callbackError;

    return mode + ' callback complete';
  }

  let observed: Error | undefined;

  try {
    if (mode === 'sync')
      access.withExclusiveLock('owner.lock', label, () => {
        calls++;

        return settle();
      });
    else
      await access.withExclusiveLockAsync('owner.lock', label, async () => {
        calls++;
        await Promise.resolve();

        return settle();
      });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    observed = error;
  }

  try {
    if (bothClose) ordered(observed, callbackError, releaseError, s.ownedLockCloseFailure, s.ownedParentCloseFailure);
    else if (failCallback) {
      const { errors } = aggregate(observed);
      expect(errors).toHaveLength(2);
      expect(errors.some((error) => error === callbackError)).toBe(true);
      expect(errors.some((error) => error === releaseError)).toBe(true);
    } else expect(observed).toBe(releaseError);
    expect(calls).toBe(1);
    expect(s.reclaimGuardFsyncCount).toBe(2);
    expect(s.reclaimGuardFsyncSawSettledCallback).toBe(true);

    if (bothClose) {
      const { lockFd, parentFd } = descriptors(obs);
      expect(s.ownedCloseAttempts).toEqual([lockFd, parentFd]);
    } else expectClosed(obs);
    expectRetainedLock(root, label, beforeBytes, beforeIdentity);
  } finally {
    closeOnlyCapturedDescriptor(s.ownedLockFd, target);
    closeOnlyCapturedDescriptor(s.ownedParentFd, root);
  }

  completedRoots.add(root);
}
