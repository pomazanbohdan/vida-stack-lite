import { mock } from 'bun:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { FsSafeError } from '@openclaw/fs-safe/errors';
import { __setFsSafeTestHooksForTest } from '@openclaw/fs-safe/test-hooks';
import * as realFsSafeAdvanced from '@openclaw/fs-safe/advanced';
import * as realFsSafeFileLock from '@openclaw/fs-safe/file-lock';
import type { FileLockAcquireOptions } from '@openclaw/fs-safe/file-lock';
import { rejectionReason } from './expect-rejection.ts';
import type { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { replacementBinding, type ReplacementBinding } from './fs-safe-native-binding.ts';

export type LockFailureKind =
  | 'replacement'
  | 'identity-present'
  | 'junction'
  | 'hardlink'
  | 'permission'
  | 'wrong-syscall'
  | 'outside'
  | 'untyped'
  | 'root-replaced';

let denyPackage = false;
let lockFault: { target: string; afterAcquisition?: () => () => void; afterRelease?: () => never } | undefined;
const realOpenRootFileSync = realFsSafeAdvanced.openRootFileSync;
const realWithFileLock = realFsSafeFileLock.withFileLock;

export function installWindowsFaults() {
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

export function resetFaults() {
  denyPackage = false;
  lockFault = undefined;
  __setFsSafeTestHooksForTest(undefined);
}

export function denyAttestation() {
  denyPackage = true;
}

export function failAfterRelease(target: string, afterRelease: () => never) {
  lockFault = { target, afterRelease };
}

export function deleted(base: string) {
  return Object.assign(new Error('deleted opened file'), {
    code: 'EPERM',
    syscall: 'stat',
    path: path.join(path.parse(base).root, '$Extend', '$Deleted', 'fixture'),
  });
}

export function lockFixture(base: string, requireAccess: typeof requireSafeRepositoryAccess) {
  const access = requireAccess(base);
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

export const mismatch = () => new FsSafeError('path-mismatch', 'opened file disappeared');

export function lockFailure(kind: LockFailureKind, base: string, sidecar: string) {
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

export function inject(target: string, configure: (binding: ReplacementBinding, original: ReplacementBinding) => void) {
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
