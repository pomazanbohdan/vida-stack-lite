import { expect, mock } from 'bun:test';
import path from 'node:path';
import { isNumberValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

const fsModule = await import('node:fs');

// Bun updates imported module namespaces when mock.module registers. Keep stable original callables.
export const actualFs = Object.freeze({ ...fsModule });
const { mkdtempSync, rmSync, fstatSync, readlinkSync } = actualFs;
const { tmpdir } = await import('node:os');
const roots: string[] = [];
export const completedRoots = new Set<string>();

export type CasAdmissionObservation = {
  readonly failure: Error;
  creates: number;
  lockPath?: string;
  guardPath?: string;
  parentFd?: number;
  cleanupFsyncAfterLock: boolean;
  parentCloseArmed: boolean;
};

type DescriptorIdentity = { readonly dev: bigint; readonly ino: bigint };

const outstandingCloseFailures = new Map<number, DescriptorIdentity>();

class Faults {
  payloadLockPath: string | undefined;
  payloadRootPath: string | undefined;
  reclaimGuardOwnerPath: string | undefined;
  activeCasAdmission: CasAdmissionObservation | undefined;
  failPayloadFsync = false;
  payloadFsyncCount = 0;
  failedPayloadFd: number | undefined;
  ownedLockFd: number | undefined;
  ownedParentFd: number | undefined;
  failReclaimGuardFsync = false;
  reclaimGuardFsyncCount = 0;
  reclaimGuardFsyncFailure: Error | undefined;
  releaseCallbackSettled = false;
  reclaimGuardFsyncSawSettledCallback = false;
  readonly payloadFailure = Object.assign(new Error('injected lock payload fsync failure'), { code: 'EIO' });
  readonly payloadCloseFailure = Object.assign(new Error('injected lock payload close failure'), { code: 'EIO' });
  payloadCloseValue: unknown = this.payloadCloseFailure;
  failPayloadClose = false;
  releaseCurrentLockFd: number | undefined;
  readonly ownedDescriptorIdentities = new Map<number, DescriptorIdentity>();
  readonly ownedLockCloseFailure = Object.assign(new Error('injected owned lock close failure'), { code: 'EIO' });
  readonly ownedParentCloseFailure = Object.assign(new Error('injected owned parent close failure'), { code: 'EIO' });
  failOwnedLockClose = false;
  failOwnedParentClose = false;
  ownedLockCloseValue: unknown = this.ownedLockCloseFailure;
  readonly ownedCloseAttempts: number[] = [];
  watchedReclaimGuardPath: string | undefined;
  watchReclaimGuardMkdir = false;
  watchedReclaimGuardMkdirAttempts = 0;
  postDeleteFsyncRoot: string | undefined;
  postDeleteFsyncQuarantine: { readonly prefix: string; readonly suffix: string } | undefined;
  postDeleteRemovalObserved = false;
  postDeleteFsyncFailure: unknown;
  postDeleteFsyncCount = 0;
}

let s = new Faults();

export function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-lock-payload-custody-'));
  roots.push(root);
  s = new Faults();
  const target = path.join(root, 'owner.lock.lock');
  s.payloadRootPath = root;
  s.payloadLockPath = target;

  return { root, s, target, guardPath: target + '.reclaim', access: requireSafeRepositoryAccess(root) };
}

function isWatchedReclaimGuardDirectory(directory: string | Buffer | URL): boolean {
  if (!s.watchedReclaimGuardPath || !isStringValue(directory)) return false;

  if (path.basename(directory) !== path.basename(s.watchedReclaimGuardPath)) return false;
  const parent = path.dirname(directory);

  if (parent === path.dirname(s.watchedReclaimGuardPath)) return true;

  try {
    return readlinkSync(parent) === path.dirname(s.watchedReclaimGuardPath);
  } catch {
    return false;
  }
}

function observeQuarantineRemoval(removedPath: string | Buffer | URL): void {
  if (!s.postDeleteFsyncRoot || !s.postDeleteFsyncQuarantine || !isStringValue(removedPath)) return;
  let parentPath = path.dirname(removedPath);

  try {
    parentPath = readlinkSync(parentPath);
  } catch {
    // A direct path already names its actual parent.
  }

  const basename = path.basename(removedPath);

  if (
    parentPath === s.postDeleteFsyncRoot &&
    basename.startsWith(s.postDeleteFsyncQuarantine.prefix) &&
    basename.endsWith(s.postDeleteFsyncQuarantine.suffix)
  )
    s.postDeleteRemovalObserved = true;
}

function observeOpen(fd: number, file: string | Buffer | URL, flags: number | string) {
  const descriptorPath = readlinkSync(`/proc/self/fd/${fd}`);
  const cas = s.activeCasAdmission;

  if (
    cas &&
    s.payloadRootPath &&
    isNumberValue(flags) &&
    (flags & actualFs.constants.O_CREAT) !== 0 &&
    (flags & actualFs.constants.O_EXCL) !== 0 &&
    path.basename(descriptorPath) === 'owner.json' &&
    path.dirname(path.dirname(descriptorPath)) === s.payloadRootPath
  ) {
    cas.guardPath = path.dirname(descriptorPath);
    s.reclaimGuardOwnerPath = descriptorPath;
    s.postDeleteFsyncRoot = s.payloadRootPath;
    s.postDeleteFsyncQuarantine = {
      prefix: '.' + path.basename(cas.guardPath) + '.',
      suffix: '.released',
    };
    s.postDeleteRemovalObserved = false;
    s.postDeleteFsyncCount = 0;
    s.postDeleteFsyncFailure = cas.failure;
  }

  if (
    cas &&
    s.payloadRootPath &&
    isNumberValue(flags) &&
    (flags & actualFs.constants.O_CREAT) !== 0 &&
    (flags & actualFs.constants.O_EXCL) !== 0 &&
    path.dirname(descriptorPath) === s.payloadRootPath
  ) {
    const parentMatch = isStringValue(file) ? /^\/proc\/self\/fd\/(\d+)\//.exec(file) : null;

    if (!parentMatch) throw new Error('CAS O_EXCL lock create did not expose its descriptor-relative parent');
    const parentFd = Number(parentMatch[1]);

    if (readlinkSync(`/proc/self/fd/${parentFd}`) !== s.payloadRootPath)
      throw new Error('Observed CAS lock parent descriptor does not name the test root');
    cas.parentFd = parentFd;
    s.ownedParentFd = parentFd;
    s.ownedDescriptorIdentities.set(parentFd, descriptorIdentity(parentFd));
    s.payloadLockPath = descriptorPath;
    cas.lockPath = descriptorPath;
    cas.creates += 1;
  }

  if (s.payloadLockPath && descriptorPath === s.payloadLockPath && s.ownedLockFd === undefined) {
    s.ownedLockFd = fd;
    s.ownedDescriptorIdentities.set(fd, descriptorIdentity(fd));
  }

  if (
    s.payloadRootPath &&
    descriptorPath === s.payloadRootPath &&
    actualFs.fstatSync(fd).isDirectory() &&
    s.ownedParentFd === undefined
  ) {
    s.ownedParentFd = fd;
    s.ownedDescriptorIdentities.set(fd, descriptorIdentity(fd));
  }

  if (
    s.failPayloadClose &&
    s.releaseCallbackSettled &&
    s.payloadLockPath &&
    descriptorPath === s.payloadLockPath &&
    fd !== s.ownedLockFd
  )
    s.releaseCurrentLockFd = fd;
}

function observeFsync(fd: number) {
  const descriptorPath = readlinkSync(`/proc/self/fd/${fd}`);

  if (s.postDeleteFsyncRoot && descriptorPath === s.postDeleteFsyncRoot && s.postDeleteRemovalObserved) {
    s.postDeleteFsyncCount += 1;
    s.postDeleteRemovalObserved = false;
    const cas = s.activeCasAdmission;

    if (cas) {
      if (
        cas.creates !== 1 ||
        cas.guardPath === undefined ||
        cas.parentFd === undefined ||
        s.ownedParentFd !== cas.parentFd
      )
        throw new Error('CAS parent-close fault reached before observed lock admission cleanup');
      cas.cleanupFsyncAfterLock = true;
      s.failOwnedParentClose = true;
      cas.parentCloseArmed = true;
    }

    throw s.postDeleteFsyncFailure;
  }

  if (s.reclaimGuardOwnerPath && descriptorPath === s.reclaimGuardOwnerPath) {
    s.reclaimGuardFsyncCount += 1;

    if (s.failReclaimGuardFsync && s.releaseCallbackSettled) {
      s.failReclaimGuardFsync = false;
      s.reclaimGuardFsyncSawSettledCallback = s.releaseCallbackSettled;
      const error = s.reclaimGuardFsyncFailure;

      if (!error) throw new Error('release fsync fault was armed without its error');
      throw error;
    }
  }

  if (s.payloadLockPath && descriptorPath === s.payloadLockPath) {
    s.payloadFsyncCount += 1;

    if (s.failPayloadFsync) {
      s.failPayloadFsync = false;
      s.failedPayloadFd = fd;
      throw s.payloadFailure;
    }
  }
}

void mock.module('node:fs', () => ({
  ...actualFs,
  unlinkSync(...args: Parameters<typeof actualFs.unlinkSync>): ReturnType<typeof actualFs.unlinkSync> {
    const result = actualFs.unlinkSync(...args);
    observeQuarantineRemoval(args[0]);

    return result;
  },
  rmdirSync(...args: Parameters<typeof actualFs.rmdirSync>): ReturnType<typeof actualFs.rmdirSync> {
    const result = actualFs.rmdirSync(...args);
    observeQuarantineRemoval(args[0]);

    return result;
  },
  mkdirSync(...args: Parameters<typeof actualFs.mkdirSync>): ReturnType<typeof actualFs.mkdirSync> {
    const [directory] = args;

    if (s.watchReclaimGuardMkdir && isWatchedReclaimGuardDirectory(directory)) s.watchedReclaimGuardMkdirAttempts += 1;

    return actualFs.mkdirSync(...args);
  },
  openSync(file: string | Buffer | URL, flags: number | string, mode?: number | string): number {
    const fd = actualFs.openSync(file, flags, mode);

    observeOpen(fd, file, flags);

    return fd;
  },
  // The async lock uses callback-based descriptors, then closes them synchronously.
  open(
    file: string,
    flags: number,
    mode: number | ((err: NodeJS.ErrnoException | null, fd: number) => void),
    callback?: (err: NodeJS.ErrnoException | null, fd: number) => void,
  ) {
    const done = isNumberValue(mode) ? callback : mode;

    if (!done) throw new Error('Missing open callback');

    const opened = (error: NodeJS.ErrnoException | null, fd: number) => {
      if (!error) observeOpen(fd, file, flags);
      done(error, fd);
    };

    if (isNumberValue(mode)) actualFs.open(file, flags, mode, opened);
    else actualFs.open(file, flags, opened);
  },
  fsync(fd: number, done: (error: NodeJS.ErrnoException | null) => void) {
    try {
      observeFsync(fd);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      done(error);

      return;
    }

    actualFs.fsync(fd, done);
  },
  closeSync(fd: number): void {
    if (fd === s.ownedLockFd || fd === s.ownedParentFd) {
      s.ownedCloseAttempts.push(fd);

      if (fd === s.ownedLockFd && s.failOwnedLockClose) {
        s.failOwnedLockClose = false;
        outstandingCloseFailures.set(fd, descriptorIdentity(fd));
        throw s.ownedLockCloseValue;
      }

      if (fd === s.ownedParentFd && s.failOwnedParentClose) {
        s.failOwnedParentClose = false;
        outstandingCloseFailures.set(fd, descriptorIdentity(fd));
        throw s.ownedParentCloseFailure;
      }
    }

    const descriptorPath = readlinkSync(`/proc/self/fd/${fd}`);

    if (
      s.payloadLockPath &&
      s.failPayloadClose &&
      (descriptorPath === s.payloadLockPath || fd === s.releaseCurrentLockFd)
    ) {
      s.failPayloadClose = false;
      s.failedPayloadFd = fd;
      outstandingCloseFailures.set(fd, descriptorIdentity(fd));
      const failure = s.payloadCloseValue;
      s.payloadCloseValue = s.payloadCloseFailure;
      throw failure;
    }

    actualFs.closeSync(fd);
  },
  fsyncSync(fd: number): void {
    observeFsync(fd);
    actualFs.fsyncSync(fd);
  },
}));

const { requireSafeRepositoryAccess, SafeRepositoryLockContentionError } =
  await import('../../src/config/safe-repository-access.js');

export function armPostDeleteFsync(root: string, quarantinePrefix: string, quarantineSuffix: string): Error {
  s.postDeleteFsyncRoot = root;
  s.postDeleteFsyncQuarantine = { prefix: quarantinePrefix, suffix: quarantineSuffix };
  s.postDeleteRemovalObserved = false;
  s.postDeleteFsyncCount = 0;

  const failure = Object.assign(new Error('injected parent fsync after quarantine removal'), {
    code: 'EIO',
  });

  s.postDeleteFsyncFailure = failure;

  return failure;
}

export function expectClosedWithEbadf(fd: number): void {
  let descriptorError: unknown;

  try {
    fstatSync(fd);
  } catch (error) {
    descriptorError = error;
  }

  const descriptorErrorCode =
    isObjectValue(descriptorError) && descriptorError !== null && 'code' in descriptorError
      ? descriptorError.code
      : undefined;

  expect(descriptorErrorCode).toBe('EBADF');
}

export function descriptorIdentity(fd: number): DescriptorIdentity {
  const stats = actualFs.fstatSync(fd, { bigint: true });

  return { dev: stats.dev, ino: stats.ino };
}

export function closeOnlyCapturedDescriptor(fd: number | undefined, expectedPath: string): void {
  if (fd === undefined) return;
  let actualPath: string;

  try {
    actualPath = readlinkSync(`/proc/self/fd/${fd}`);
  } catch (error) {
    const code = isObjectValue(error) && error !== null && 'code' in error ? error.code : undefined;

    if (code === 'EBADF' || code === 'ENOENT') return;
    throw error;
  }

  const retainedIdentity = outstandingCloseFailures.get(fd);

  if (retainedIdentity) {
    const current = descriptorIdentity(fd);

    if (current.dev !== retainedIdentity.dev || current.ino !== retainedIdentity.ino) {
      throw new Error('Captured fixture descriptor inode changed before cleanup');
    }
  } else if (actualPath !== expectedPath && actualPath !== expectedPath + ' (deleted)') {
    throw new Error('Captured fixture descriptor path changed before cleanup');
  }

  actualFs.closeSync(fd);
  outstandingCloseFailures.delete(fd);
}

export function cleanup() {
  void mock.module('node:fs', () => actualFs);
  outstandingCloseFailures.forEach((identity, fd) => {
    const current = descriptorIdentity(fd);

    if (current.dev !== identity.dev || current.ino !== identity.ino) {
      throw new Error('Retained fixture descriptor identity changed before final cleanup');
    }

    actualFs.closeSync(fd);
    outstandingCloseFailures.delete(fd);
  });
  roots.forEach((root) => {
    if (completedRoots.has(root)) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed lock payload custody fixture at ${root}`);
  });
  process.stdout.write('BUN_TEST_SUITE_COMPLETE:lock payload custody\n');
}

export { SafeRepositoryLockContentionError };

export function prepareGuard(
  root: string,
  guardPath: string,
  entry: { owner: string; aged: boolean; extraEntry: boolean },
) {
  const ownerPath = path.join(guardPath, 'owner.json');
  actualFs.mkdirSync(guardPath, 0o700);

  const ownerBytes =
    entry.owner === 'malformed'
      ? '{malformed'
      : JSON.stringify({
          schema: 'SafeRepositoryAccessReclaimGuard/v1',
          owner_pid: entry.owner === 'live' ? process.pid : 2_147_483_647,
          owner_token: '00000000-0000-4000-8000-000000000000',
          acquired_at: new Date().toISOString(),
        });

  actualFs.writeFileSync(ownerPath, ownerBytes);

  if (entry.extraEntry) actualFs.writeFileSync(path.join(guardPath, 'retain.txt'), 'retained');

  if (entry.aged) {
    actualFs.utimesSync(ownerPath, new Date(0), new Date(0));
    actualFs.utimesSync(guardPath, new Date(0), new Date(0));
  }

  // A successful quarantine rename changes the parent's mtime even when cleanup restores the same inode.
  const stableParentTime = new Date(1_600_000_000_000);
  actualFs.utimesSync(root, stableParentTime, stableParentTime);
  const parentBefore = actualFs.statSync(root, { bigint: true });
  const guardBefore = actualFs.lstatSync(guardPath, { bigint: true });

  return { guardBefore, parentBefore, ownerBytes, ownerPath };
}

export function prepareStale(guard: boolean, guardPath: string, target: string) {
  if (guard) {
    const ownerPath = path.join(guardPath, 'owner.json');
    actualFs.mkdirSync(guardPath, 0o700);
    actualFs.writeFileSync(
      ownerPath,
      JSON.stringify({
        schema: 'SafeRepositoryAccessReclaimGuard/v1',
        owner_pid: 2_147_483_647,
        owner_token: '00000000-0000-4000-8000-000000000000',
        acquired_at: new Date(0).toISOString(),
      }),
    );
    actualFs.utimesSync(ownerPath, new Date(0), new Date(0));
    actualFs.utimesSync(guardPath, new Date(0), new Date(0));
  } else {
    actualFs.writeFileSync(
      target,
      JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: 2_147_483_647, label: 'stale lock' }),
    );
    actualFs.utimesSync(target, new Date(0), new Date(0));
  }

  return guard ? guardPath : target;
}
