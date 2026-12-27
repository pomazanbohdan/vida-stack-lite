import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  writeSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  rmdirSync,
  realpathSync,
  lstatSync,
  fsync as fsyncFdCallback,
  open as openFdCallback,
  read as readFdCallback,
  write as writeFdCallback,
  type BigIntStats,
} from 'node:fs';
import {
  mkdir as mkdirAsync,
  readFile as readFileAsync,
  readdir as readdirAsync,
  realpath as realpathAsync,
  rmdir as rmdirAsync,
  unlink as unlinkAsync,
} from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Result } from 'neverthrow';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { withTargetCriticalSection } from './target-critical-section.js';
import { isStaleLockAge, exceedsBoundedByteBudget } from './safe-repository-decision-core.js';
import { createDeferredAttestation } from './deferred-attestation.js';
import { root as createFsSafeRoot, type Root as FsSafeRoot } from '@openclaw/fs-safe';
import { getFsSafeNativeConfig } from '@openclaw/fs-safe/config';
import { assertNoSymlinkParentsSync, openRootFileSync, sameFileIdentity } from '@openclaw/fs-safe/advanced';
import { withFileLock } from '@openclaw/fs-safe/file-lock';
import { FsSafeError } from '@openclaw/fs-safe/errors';
import {
  fsSafeVersion,
  fsSafeIntegrity,
  fsSafePackageManifest,
  fsSafePackageTreeSha256ByNativeTarget,
} from './fs-safe-attestation.js';
import { isRecord as isRecordValue } from '../contracts/forward-controller-values.js';
import {
  isBigIntValue,
  isFunctionValue,
  isNumberValue,
  isObjectValue,
  isStringValue,
} from '../contracts/predicate-primitives.js';

type LinuxNativeBinding = {
  readonly cloneFileExclusive: (sourceFd: number, targetRootFd: number, targetRelPath: string) => number;
  readonly renameNoReplace: (
    sourceRootFd: number,
    sourceRelPath: string,
    targetRootFd: number,
    targetRelPath: string,
  ) => void;
  readonly renameReplace: (
    sourceRootFd: number,
    sourceRelPath: string,
    targetRootFd: number,
    targetRelPath: string,
  ) => void;
};

type WindowsNativeBinding = {
  readonly renameNoReplace: (
    sourceRootFd: number,
    sourceRelPath: string,
    targetRootFd: number,
    targetRelPath: string,
  ) => void;
  readonly renameReplace: (
    sourceRootFd: number,
    sourceRelPath: string,
    targetRootFd: number,
    targetRelPath: string,
  ) => void;
  readonly openBeneath: (
    rootFd: number,
    relPath: string,
    flags: number,
  ) => { readonly fd: number; readonly containment: string };
  readonly mkdirBeneath: (rootFd: number, relPath: string, mode: number) => void;
  readonly fstatIdentity: (fd: number) => {
    readonly dev: number;
    readonly ino: number;
    readonly mode: number;
    readonly nlink: number;
    readonly size: number;
    readonly isFile: boolean;
    readonly isDirectory: boolean;
    readonly isSymbolicLink: boolean;
  };
  readonly sha256File: (
    fd: number,
    maxBytes?: number,
    signal?: AbortSignal,
    ownsPosition?: boolean,
  ) => Promise<{ readonly bytes: number; readonly digest: string }>;
  // Optional identity-keyed removal under an anchored parent handle. These are
  // deliberately NOT part of windowsNativeMethods qualification pinning (that
  // list is pinned verbatim by the import-boundary tool); instead the exact
  // functions are captured from the attested binding at load and re-verified
  // by descriptor identity before every owned creation/removal, mirroring the
  // windowsDirectoryRename() capture below.
  readonly rootRemovalStat?: (
    parentFd: number,
    name: string,
  ) => {
    readonly dev: bigint;
    readonly ino: bigint;
    readonly directory: boolean;
    readonly symlink: boolean;
  };
  readonly rootRemovalUnlink?: (parentFd: number, name: string, dev: bigint, ino: bigint, directory: boolean) => void;
};

type WindowsRemovalStat = NonNullable<WindowsNativeBinding['rootRemovalStat']>;

type WindowsRemovalUnlink = NonNullable<WindowsNativeBinding['rootRemovalUnlink']>;

interface QualifiedWindowsRemoval {
  readonly removalStat: WindowsRemovalStat;
  readonly removalUnlink: WindowsRemovalUnlink;
}

type Thunk<T> = () => T;

const choose = <T>(condition: boolean, yes: Thunk<T>, no: Thunk<T>): T => [no, yes][Number(Boolean(condition))]!();
const all = (...values: readonly unknown[]): boolean => values.every(Boolean);
const any = (...values: readonly unknown[]): boolean => values.some(Boolean);

const reject = (condition: boolean, message: string): void =>
  choose(
    condition,
    () => fail(message),
    () => undefined,
  );

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- errno classification boundary: this is the parser the rule asks for (unknown Error -> code string or undefined).
function errnoCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && isStringValue(error.code) ? error.code : undefined;
}

const moduleRequire = createRequire(import.meta.url);
const fsSafePackageMaxBytes = 64 * 1024 * 1024;
const maxRepositoryReadBytes = 8 * 1024 * 1024;
const boundedReadChunkBytes = 64 * 1024;
const staleLockAgeMs = 30_000;
/** A read admission denial while a writer or reclaim owner holds the exact lock namespace. */

export class SafeRepositoryLockContentionError extends Error {
  readonly code: 'SAFE_REPOSITORY_LOCK_CONTENTION' | 'EEXIST';
  constructor(label: string, cause?: Error, message?: string) {
    super(message ?? cause?.message ?? `safe repository access unavailable: ${label} lock reclaim is in progress`, {
      cause,
    });
    this.name = 'SafeRepositoryLockContentionError';
    this.code = cause === undefined ? 'SAFE_REPOSITORY_LOCK_CONTENTION' : 'EEXIST';
  }
}

/** Observed quarantine does not establish whether its owner is active or interrupted. */
class SafeRepositoryLockPendingQuarantineError extends SafeRepositoryLockContentionError {
  constructor(label: string, quarantineName: string) {
    super(label);
    this.name = 'SafeRepositoryLockPendingQuarantineError';
    this.message = `safe repository access unavailable: ${label} quarantine ${quarantineName} is pending; custody retained`;
  }
}

/** An entered operation cannot classify retained release custody as admission contention. */
class SafeRepositoryLockReleaseError extends Error {
  readonly code = 'SAFE_REPOSITORY_LOCK_RELEASE_INCOMPLETE';
  constructor(lockName: string) {
    super(`safe repository access unavailable: ${lockName} release incomplete; exact lock custody retained`);
    this.name = 'SafeRepositoryLockReleaseError';
  }
}

/** Failed namespace restoration retains quarantined custody and never permits admission retry. */
class SafeRepositoryLockRestoreError extends Error {
  readonly code = 'SAFE_REPOSITORY_LOCK_RESTORE_INCOMPLETE';
  constructor(fromName: string, toName: string, cause: unknown) {
    super(`safe repository access unavailable: ${fromName} restore to ${toName} incomplete; quarantine retained`, {
      cause,
    });
    this.name = 'SafeRepositoryLockRestoreError';
  }
}

function fail(message: string): never {
  throw new Error(`safe repository access unavailable: ${message}`);
}

function readFsSafePackageFile(root: string, relative: string): Buffer {
  const opened = openRootFileSync({
    absolutePath: path.join(root, relative),
    rootPath: root,
    rootRealPath: root,
    boundaryLabel: 'fs-safe package attestation',
    maxBytes: fsSafePackageMaxBytes,
    rejectHardlinks: false,
    rejectSymlinks: true,
    allowedType: 'file',
  });

  if (!opened.ok) fail('fs-safe package file is unsafe: ' + relative);

  try {
    return readFileSync(opened.fd);
  } finally {
    closeSync(opened.fd);
  }
}

/** Shared fs-safe package metadata decoder: one JSON.parse site for the sync and async identity surfaces; identity checks stay at each caller. */
// oxlint-disable-next-line anti-slop/no-unknown-returns -- thin JSON.parse boundary: every caller immediately applies isRecordValue plus its own identity checks and fails closed.
function decodePackageMetadata(text: string): unknown {
  return JSON.parse(text);
}

function resolveFsSafePackageRoot(): string {
  const entry = realpathSync(moduleRequire.resolve('@openclaw/fs-safe'));
  const root = path.resolve(path.dirname(entry), '..');

  const metadataValue: unknown = decodePackageMetadata(readFsSafePackageFile(root, 'package.json').toString('utf8'));

  if (!isRecordValue(metadataValue)) fail('fs-safe package identity is invalid');
  const metadata = metadataValue;

  reject(
    any(metadata.name !== '@openclaw/fs-safe', metadata.version !== fsSafeVersion),
    'fs-safe package identity is invalid',
  );

  return root;
}

interface FsSafeNativeTargetMap {
  readonly [platformArch: string]: string;
}

function fsSafeNativeTarget(): string {
  const reportValue: unknown = process.platform === 'linux' ? process.report?.getReport?.() : undefined;

  const glibcVersionRuntime: unknown =
    isRecordValue(reportValue) && isRecordValue(reportValue.header)
      ? reportValue.header.glibcVersionRuntime
      : undefined;

  const libc = ['musl', 'gnu'][Number(Boolean(glibcVersionRuntime))]!;

  const targets: FsSafeNativeTargetMap = {
    'win32-x64': 'win32-x64-msvc',
    'linux-x64': 'linux-x64-' + libc,
    'linux-arm64': 'linux-arm64-' + libc,
  };

  const target = targets[process.platform + '-' + process.arch];
  reject(!target, 'fs-safe native target is unsupported');

  return target!;
}

function resolveFsSafeNativePackageRoot(root: string, nativeTarget: string): string {
  const name = '@openclaw/fs-safe-' + nativeTarget;
  const packageRequire = createRequire(path.join(root, 'dist', 'native.js'));
  const entry = realpathSync(packageRequire.resolve(name));
  const nativeRoot = path.dirname(entry);

  const metadataValue: unknown = decodePackageMetadata(
    readFsSafePackageFile(nativeRoot, 'package.json').toString('utf8'),
  );

  if (!isRecordValue(metadataValue)) fail('fs-safe native package identity is invalid');
  const metadata = metadataValue;

  reject(
    any(metadata.name !== name, metadata.version !== fsSafeVersion, metadata.main !== 'fs-safe-native.node'),
    'fs-safe native package identity is invalid',
  );
  reject(entry !== path.join(nativeRoot, 'fs-safe-native.node'), 'fs-safe native entry is invalid');

  return nativeRoot;
}

function windowsCheckReadRoot(directory: string, fd: number, label: string): void {
  assertAncestorChain(directory, label);
  const byPath = lstatSync(directory, { bigint: true });
  const byFd = fstatSync(fd, { bigint: true });
  reject(
    !byPath.isDirectory() ||
      byPath.isSymbolicLink() ||
      !byFd.isDirectory() ||
      byPath.dev === 0n ||
      byPath.ino === 0n ||
      byPath.birthtimeNs <= 0n ||
      !sameFileIdentity(byPath, byFd) ||
      byPath.birthtimeNs !== byFd.birthtimeNs,
    label + ' root changed',
  );
}

function fsSafePackageTreeHash(root: string, nativeTarget: string, binding?: WindowsNativeBinding): string {
  const nativeRoot = resolveFsSafeNativePackageRoot(root, nativeTarget);

  const files = [
    ...fsSafePackageManifest.map((relative) => ({ root, relative, logical: relative })),
    ...['package.json', 'fs-safe-native.node'].map((relative) => ({
      root: nativeRoot,
      relative,
      logical: 'native/' + nativeTarget + '/' + relative,
    })),
  ].sort((left, right) => (left.logical < right.logical ? -1 : Number(left.logical > right.logical)));

  const digest = createHash('sha256');
  let totalBytes = 0;
  const label = 'fs-safe package attestation';
  let packageFd: number | undefined;
  let nativeFd: number | undefined;

  try {
    if (binding) {
      assertAncestorChain(root, label);
      assertAncestorChain(nativeRoot, label);
      packageFd = windowsOpenRoot(root, label).fd;
      nativeFd = windowsOpenRoot(nativeRoot, label).fd;
    }

    files.forEach((file) => {
      let bytes: Buffer;

      if (!binding) {
        bytes = readFsSafePackageFile(file.root, file.relative);
      } else {
        const rootFd = file.root === root ? packageFd! : nativeFd!;
        bytes = windowsReadPinnedFile(file.root, rootFd, file.relative, binding, label, fsSafePackageMaxBytes, false);
      }

      totalBytes += bytes.byteLength;
      reject(totalBytes > fsSafePackageMaxBytes, 'fs-safe package size bound exceeded');
      const fileHash = createHash('sha256').update(bytes).digest('hex');
      digest.update('file\0' + file.logical + '\0' + bytes.byteLength + '\0' + fileHash + '\0');
    });

    if (binding) {
      windowsCheckReadRoot(root, packageFd!, label);
      windowsCheckReadRoot(nativeRoot, nativeFd!, label);
    }
  } finally {
    try {
      if (nativeFd !== undefined) closeSync(nativeFd);
    } finally {
      if (packageFd !== undefined) closeSync(packageFd);
    }
  }

  return digest.digest('hex');
}

/**
 * tsuka-async G6: fs-safe package attestation is deferred to first use. The former
 * module-load block (package root resolve + native target + full tree hash + binding
 * qualification) ran synchronously at import time (333 ms on the reference host);
 * the same qualification now runs exactly once per process inside the G1 deferred
 * seam, driven by the first entry point. Coordinator ruling: the async compute
 * publishes synchronously through markAttested and no sync-compute variant exists,
 * so every package read stays on async paths. Sync gates deny until attested
 * (unknown != attested, fail-closed); post-attestation drift sticks denied through
 * revalidate().
 */
interface FsSafeAttestationState {
  readonly root: string;
  readonly nativeTarget: string;
  readonly linuxBinding: LinuxNativeBinding | undefined;
  readonly windowsBinding: WindowsNativeBinding | undefined;
  readonly directoryRename: WindowsDirectoryRename | undefined;
  readonly removalStat: WindowsRemovalStat | undefined;
  readonly removalUnlink: WindowsRemovalUnlink | undefined;
}

let fsSafeAttestationSlots: FsSafeAttestationState | undefined;

const fsSafeAttestation = createDeferredAttestation(computeFsSafeAttestation);

function fsSafeAttestedSlots(): FsSafeAttestationState {
  const slots = fsSafeAttestationSlots;

  if (!fsSafeAttestation.observe() || !slots) fail('fs-safe package attestation is not established');

  return slots;
}

function fsSafePackageRoot(): string {
  return fsSafeAttestedSlots().root;
}

function fsSafePackageNativeTarget(): string {
  return fsSafeAttestedSlots().nativeTarget;
}

function fsSafePackageAttested(): boolean {
  return fsSafeAttestation.observe();
}

// tsuka-async G6 (DESIGN family 5): the sync entry points attest synchronously on first
// call — once per process, only when fs-safe is actually used. Unknown never reads as
// attested (fail-closed); a failed qualification throws exactly like the former
// module-load attestation and sticks denied for the process. The async variant remains
// ensureFsSafeAttestation(); the seam itself stays async-compute only.
let fsSafeSyncAttestationDenied = false;

function attestFsSafeRepositoryAccessSync(): void {
  if (fsSafeAttestation.observe() || fsSafeSyncAttestationDenied) return;

  try {
    const root = resolveFsSafePackageRoot();
    const nativeTarget = fsSafeNativeTarget();
    const expected = fsSafePackageTreeSha256ByNativeTarget[nativeTarget];

    if (expected === undefined) fail('fs-safe package attestation is not supported on this target');

    if (fsSafePackageTreeHash(root, nativeTarget) !== expected) fail('fs-safe package attestation drifted');

    fsSafeAttestationSlots = {
      root,
      nativeTarget,
      linuxBinding: undefined,
      windowsBinding: undefined,
      directoryRename: undefined,
      removalStat: undefined,
      removalUnlink: undefined,
    };
    // The sync publish path: identity qualification is complete, so the gated native
    // qualification loads below observe an attested state exactly like the async flow.
    fsSafeAttestation.markAttested();

    const linuxBinding = process.platform === 'linux' ? loadLinuxNativeBinding() : undefined;

    const windowsBinding =
      process.platform === 'win32' && getFsSafeNativeConfig().mode !== 'off'
        ? qualifyFsSafeWindowsCloseBridge(loadWindowsNativeBinding())
        : undefined;

    const directoryRenameDescriptor =
      windowsBinding && Object.getOwnPropertyDescriptor(windowsBinding, 'renameNoReplaceWithIdentity');

    const directoryRenameValue: unknown = directoryRenameDescriptor?.value;

    const removalStatDescriptor = windowsBinding && Object.getOwnPropertyDescriptor(windowsBinding, 'rootRemovalStat');

    const removalUnlinkDescriptor =
      windowsBinding && Object.getOwnPropertyDescriptor(windowsBinding, 'rootRemovalUnlink');

    const removalStatValue: unknown = removalStatDescriptor?.value;

    const removalUnlinkValue: unknown = removalUnlinkDescriptor?.value;

    fsSafeAttestationSlots = {
      root,
      nativeTarget,
      linuxBinding,
      windowsBinding,
      directoryRename: isWindowsDirectoryRename(directoryRenameValue) ? directoryRenameValue : undefined,
      removalStat: isWindowsRemovalStat(removalStatValue) ? removalStatValue : undefined,
      removalUnlink: isWindowsRemovalUnlink(removalUnlinkValue) ? removalUnlinkValue : undefined,
    };
  } catch (error) {
    // Fail-first stays fail-first: the denial sticks for the process, and nothing can
    // observe attested without a completed check (unknown is never attested).
    fsSafeSyncAttestationDenied = true;
    throw error;
  }
}

async function readFsSafePackageFileAsync(root: string, relative: string): Promise<Buffer> {
  const opened = openRootFileSync({
    absolutePath: path.join(root, relative),
    rootPath: root,
    rootRealPath: root,
    boundaryLabel: 'fs-safe package attestation',
    maxBytes: fsSafePackageMaxBytes,
    rejectHardlinks: false,
    rejectSymlinks: true,
    allowedType: 'file',
  });

  if (!opened.ok) fail('fs-safe package file is unsafe: ' + relative);

  try {
    // G2 async fd IO family: same bounded-read semantics as the sync reader
    // (0 = EOF, bound rejection, chunked buffer), probe-verified byte-exact on
    // openRootFileSync descriptors (D:\temp\tsuka-async-g6\probe-g6-attestation.ts).
    return await readBoundedBufferAsync(opened.fd, 'fs-safe package attestation', fsSafePackageMaxBytes);
  } finally {
    closeSync(opened.fd);
  }
}

async function resolveFsSafePackageRootAsync(): Promise<string> {
  const entry = realpathSync(moduleRequire.resolve('@openclaw/fs-safe'));
  const root = path.resolve(path.dirname(entry), '..');

  const metadataValue: unknown = decodePackageMetadata(
    (await readFsSafePackageFileAsync(root, 'package.json')).toString('utf8'),
  );

  if (!isRecordValue(metadataValue)) fail('fs-safe package identity is invalid');
  const metadata = metadataValue;

  reject(
    any(metadata.name !== '@openclaw/fs-safe', metadata.version !== fsSafeVersion),
    'fs-safe package identity is invalid',
  );

  return root;
}

async function resolveFsSafeNativePackageRootAsync(root: string, nativeTarget: string): Promise<string> {
  const name = '@openclaw/fs-safe-' + nativeTarget;
  const packageRequire = createRequire(path.join(root, 'dist', 'native.js'));
  const entry = realpathSync(packageRequire.resolve(name));
  const nativeRoot = path.dirname(entry);

  const metadataValue: unknown = decodePackageMetadata(
    (await readFsSafePackageFileAsync(nativeRoot, 'package.json')).toString('utf8'),
  );

  if (!isRecordValue(metadataValue)) fail('fs-safe native package identity is invalid');
  const metadata = metadataValue;

  reject(
    any(metadata.name !== name, metadata.version !== fsSafeVersion, metadata.main !== 'fs-safe-native.node'),
    'fs-safe native package identity is invalid',
  );
  reject(entry !== path.join(nativeRoot, 'fs-safe-native.node'), 'fs-safe native entry is invalid');

  return nativeRoot;
}

/**
 * Async mirror of fsSafePackageTreeHash. The unbound branch reads through
 * readFsSafePackageFileAsync (BIA-clear); the bound branch keeps the recipe-pinned
 * sync native reader — a binding-mediated read deeper than the scanner's synchronous
 * chain horizon, unchanged from the pre-conversion async exposure.
 */
async function fsSafePackageTreeHashAsync(
  root: string,
  nativeTarget: string,
  binding?: WindowsNativeBinding,
): Promise<string> {
  const nativeRoot = await resolveFsSafeNativePackageRootAsync(root, nativeTarget);

  const files = [
    ...fsSafePackageManifest.map((relative) => ({ root, relative, logical: relative })),
    ...['package.json', 'fs-safe-native.node'].map((relative) => ({
      root: nativeRoot,
      relative,
      logical: 'native/' + nativeTarget + '/' + relative,
    })),
  ].sort((left, right) => (left.logical < right.logical ? -1 : Number(left.logical > right.logical)));

  const digest = createHash('sha256');
  let totalBytes = 0;
  const label = 'fs-safe package attestation';
  let packageFd: number | undefined;
  let nativeFd: number | undefined;

  try {
    if (binding) {
      assertAncestorChain(root, label);
      assertAncestorChain(nativeRoot, label);
      packageFd = windowsOpenRoot(root, label).fd;
      nativeFd = windowsOpenRoot(nativeRoot, label).fd;
    }

    for (const file of files) {
      let bytes: Buffer;

      if (!binding) {
        bytes = await readFsSafePackageFileAsync(file.root, file.relative);
      } else {
        const rootFd = file.root === root ? packageFd! : nativeFd!;
        bytes = await windowsReadPinnedFileAsync(
          file.root,
          rootFd,
          file.relative,
          binding,
          label,
          fsSafePackageMaxBytes,
          false,
        );
      }

      totalBytes += bytes.byteLength;
      reject(totalBytes > fsSafePackageMaxBytes, 'fs-safe package size bound exceeded');
      const fileHash = createHash('sha256').update(bytes).digest('hex');
      digest.update('file\0' + file.logical + '\0' + bytes.byteLength + '\0' + fileHash + '\0');
    }

    if (binding) {
      windowsCheckReadRoot(root, packageFd!, label);
      windowsCheckReadRoot(nativeRoot, nativeFd!, label);
    }
  } finally {
    try {
      if (nativeFd !== undefined) closeSync(nativeFd);
    } finally {
      if (packageFd !== undefined) closeSync(packageFd);
    }
  }

  return digest.digest('hex');
}

async function matchesAttestedNativeBindingAsync(
  binding: unknown,
  packageStillAttested: boolean,
  root: string,
  nativeTarget: string,
): Promise<boolean> {
  if (!packageStillAttested || !binding) return false;
  const nativeRoot = await resolveFsSafeNativePackageRootAsync(root, nativeTarget);

  return binding === moduleRequire(path.join(nativeRoot, 'fs-safe-native.node'));
}

async function loadLinuxNativeBindingAttestation(
  root: string,
  nativeTarget: string,
): Promise<LinuxNativeBinding | undefined> {
  const requiredNativeModule: unknown = moduleRequire(path.join(root, 'dist', 'native.js'));

  const linuxGetterValue: unknown = isRecordValue(requiredNativeModule)
    ? requiredNativeModule.getNativeBinding
    : undefined;

  const isLinuxGetter = (value: unknown): value is () => LinuxNativeBinding | undefined => isFunctionValue(value);

  const binding = isLinuxGetter(linuxGetterValue) ? linuxGetterValue() : undefined;
  const expected = fsSafePackageTreeSha256ByNativeTarget[nativeTarget];

  const packageStillAttested =
    expected !== undefined && (await fsSafePackageTreeHashAsync(root, nativeTarget)) === expected;

  const available = all(
    process.platform === 'linux',
    packageStillAttested,
    await matchesAttestedNativeBindingAsync(binding, packageStillAttested, root, nativeTarget),
    isFunctionValue(binding?.cloneFileExclusive),
    isFunctionValue(binding?.renameNoReplace),
    isFunctionValue(binding?.renameReplace),
  );

  return [undefined, binding][Number(available)];
}

async function loadLinuxNativeBindingAsync(): Promise<LinuxNativeBinding | undefined> {
  if (!(await fsSafeAttestation.ensure()) || process.platform !== 'linux') return undefined;
  const root = fsSafePackageRoot();
  const nativeTarget = fsSafePackageNativeTarget();
  const binding = await loadLinuxNativeBindingAttestation(root, nativeTarget);

  if (binding === undefined) {
    // Degraded qualification re-checks the package bytes; drift sticks denied (DESIGN family 5).
    const expected = fsSafePackageTreeSha256ByNativeTarget[nativeTarget];
    const still = expected !== undefined && (await fsSafePackageTreeHashAsync(root, nativeTarget)) === expected;

    if (!still) await fsSafeAttestation.revalidate();
  }

  return binding;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- the binding arrives as the unvalidated native module namespace; every field is parsed below (isRecordValue checks) before use.
function matchesAttestedNativeBinding(binding: unknown, packageStillAttested: boolean): boolean {
  if (!packageStillAttested || !binding) return false;
  const nativeRoot = resolveFsSafeNativePackageRoot(fsSafePackageRoot(), fsSafePackageNativeTarget());

  return binding === moduleRequire(path.join(nativeRoot, 'fs-safe-native.node'));
}

function loadLinuxNativeBinding(): LinuxNativeBinding | undefined {
  if (!fsSafePackageAttested() || process.platform !== 'linux') return undefined;

  const requiredNativeModule: unknown = moduleRequire(path.join(fsSafePackageRoot(), 'dist', 'native.js'));

  const linuxGetterValue: unknown = isRecordValue(requiredNativeModule)
    ? requiredNativeModule.getNativeBinding
    : undefined;

  const isLinuxGetter = (value: unknown): value is () => LinuxNativeBinding | undefined => isFunctionValue(value);

  const binding = isLinuxGetter(linuxGetterValue) ? linuxGetterValue() : undefined;
  const expected = fsSafePackageTreeSha256ByNativeTarget[fsSafePackageNativeTarget()];

  const packageStillAttested =
    expected !== undefined && fsSafePackageTreeHash(fsSafePackageRoot(), fsSafePackageNativeTarget()) === expected;

  const available = all(
    process.platform === 'linux',
    packageStillAttested,
    matchesAttestedNativeBinding(binding, packageStillAttested),
    isFunctionValue(binding?.cloneFileExclusive),
    isFunctionValue(binding?.renameNoReplace),
    isFunctionValue(binding?.renameReplace),
  );

  return [undefined, binding][Number(available)];
}

const windowsNativeMethods = [
  'renameNoReplace',
  'renameReplace',
  'openBeneath',
  'mkdirBeneath',
  'fstatIdentity',
  'sha256File',
] as const satisfies readonly (keyof WindowsNativeBinding)[];

type WindowsNativeMethodValue = WindowsNativeBinding[keyof WindowsNativeBinding] | undefined;

function isWindowsNativeMethod(value: unknown): value is WindowsNativeBinding[keyof WindowsNativeBinding] {
  return isFunctionValue(value);
}

function windowsNativeMethodValues(binding: WindowsNativeBinding): readonly WindowsNativeMethodValue[] {
  return windowsNativeMethods.map((key): WindowsNativeMethodValue => {
    const value: unknown = Object.getOwnPropertyDescriptor(binding, key)?.value;

    return isWindowsNativeMethod(value) ? value : undefined;
  });
}

let qualifiedWindowsBinding: WindowsNativeBinding | undefined;
let qualifiedWindowsMethods: readonly WindowsNativeMethodValue[] | undefined;

interface QualifiedWindowsModules {
  readonly jsKey: string;
  readonly nativeKey: string;
  readonly jsEntry: NodeModule;
  readonly nativeEntry: NodeModule;
  readonly exports: { getNativeBinding?: () => WindowsNativeBinding | undefined };
  readonly getter: () => WindowsNativeBinding | undefined;
}

let qualifiedWindowsModules: QualifiedWindowsModules | undefined;

function windowsModuleEntriesCurrent(modules: QualifiedWindowsModules): boolean {
  return (
    moduleRequire.cache[modules.jsKey] === modules.jsEntry &&
    moduleRequire.cache[modules.nativeKey] === modules.nativeEntry &&
    modules.jsEntry.exports === modules.exports &&
    modules.nativeEntry.exports === qualifiedWindowsBinding &&
    Object.getOwnPropertyDescriptor(modules.exports, 'getNativeBinding')?.value === modules.getter
  );
}

function matchesWindowsNativeBinding(
  binding: WindowsNativeBinding,
  modules: QualifiedWindowsModules | undefined,
): boolean {
  if (modules === undefined) return matchesAttestedNativeBinding(binding, true);
  const nativeRoot = resolveFsSafeNativePackageRoot(fsSafePackageRoot(), fsSafePackageNativeTarget());

  return path.join(nativeRoot, 'fs-safe-native.node') === modules.nativeKey && windowsModuleEntriesCurrent(modules);
}

async function matchesWindowsNativeBindingAsync(
  binding: WindowsNativeBinding,
  modules: QualifiedWindowsModules | undefined,
  root: string,
  nativeTarget: string,
): Promise<boolean> {
  if (modules === undefined) return matchesAttestedNativeBindingAsync(binding, true, root, nativeTarget);
  const nativeRoot = await resolveFsSafeNativePackageRootAsync(root, nativeTarget);

  return path.join(nativeRoot, 'fs-safe-native.node') === modules.nativeKey && windowsModuleEntriesCurrent(modules);
}

function windowsNativeUnavailable(): boolean {
  return !fsSafePackageAttested() || process.platform !== 'win32' || getFsSafeNativeConfig().mode === 'off';
}

function windowsLiveIdentityChanged(
  binding: WindowsNativeBinding,
  modules: QualifiedWindowsModules,
  expectedMethods: readonly WindowsNativeMethodValue[],
): boolean {
  return (
    windowsNativeMethodValues(binding).some((method, index) => method !== expectedMethods[index]) ||
    !windowsModuleEntriesCurrent(modules) ||
    getFsSafeNativeConfig().mode === 'off'
  );
}

function liveQualifiedWindowsBinding(): WindowsNativeBinding | undefined {
  const expectedMethods = qualifiedWindowsMethods;

  if (windowsNativeUnavailable() || !qualifiedWindowsBinding || !expectedMethods || !qualifiedWindowsModules)
    return undefined;
  const modules = qualifiedWindowsModules;

  if (!windowsModuleEntriesCurrent(modules)) return undefined;
  const binding = modules.getter.call(modules.exports);

  if (!binding || binding !== qualifiedWindowsBinding) return undefined;

  if (windowsLiveIdentityChanged(binding, modules, expectedMethods)) return undefined;

  // Recheck the same identities after the first pass reads the live configuration.
  return windowsLiveIdentityChanged(binding, modules, expectedMethods) ? undefined : binding;
}

// Sync consumers (config reads, initialization, repair) reach fs-safe without passing
// detectSafeRepositoryAccess, so this shared gate is their first use. It stays outside
// liveQualifiedWindowsBinding, whose declaration the forward admission pins verbatim.
function firstUseWindowsBinding(): WindowsNativeBinding | undefined {
  if (process.platform === 'win32') attestFsSafeRepositoryAccessSync();

  return liveQualifiedWindowsBinding();
}

interface WindowsBindingCandidate {
  readonly modules: QualifiedWindowsModules | undefined;
  readonly nativeModule: QualifiedWindowsModules['exports'];
  readonly getter: QualifiedWindowsModules['getter'];
  readonly binding: WindowsNativeBinding;
  readonly methods: readonly WindowsNativeMethodValue[];
}

function windowsCandidateMethods(binding: WindowsNativeBinding): readonly WindowsNativeMethodValue[] | undefined {
  const methods = windowsNativeMethodValues(binding);

  if (methods.some((method) => !isFunctionValue(method))) return undefined;

  if (
    qualifiedWindowsBinding &&
    (binding !== qualifiedWindowsBinding || methods.some((method, index) => method !== qualifiedWindowsMethods![index]))
  )
    return undefined;

  return methods;
}

function windowsBindingCandidate(root: Thunk<string>): WindowsBindingCandidate | undefined {
  const modules = qualifiedWindowsModules;

  if (modules !== undefined && !windowsModuleEntriesCurrent(modules)) return undefined;

  const requiredNativeModule: unknown = modules?.exports ?? moduleRequire(path.join(root(), 'dist', 'native.js'));

  const isNativeModuleExports = (value: unknown): value is QualifiedWindowsModules['exports'] =>
    isRecordValue(value) &&
    (!('getNativeBinding' in value) || value.getNativeBinding === undefined || isFunctionValue(value.getNativeBinding));

  if (!isNativeModuleExports(requiredNativeModule)) return undefined;
  const nativeModule = requiredNativeModule;
  const getterValue: unknown = Object.getOwnPropertyDescriptor(nativeModule, 'getNativeBinding')?.value;
  const isNativeGetter = (value: unknown): value is QualifiedWindowsModules['getter'] => isFunctionValue(value);
  const getter = modules?.getter ?? (isNativeGetter(getterValue) ? getterValue : undefined);

  if (!isFunctionValue(getter)) return undefined;
  const binding = getter.call(nativeModule);

  if (!binding) return undefined;
  const methods = windowsCandidateMethods(binding);

  if (!methods) return undefined;

  return { modules, nativeModule, getter, binding, methods };
}

function windowsCandidateUnchanged(candidate: WindowsBindingCandidate): boolean {
  const { modules, binding, methods } = candidate;

  return (
    !windowsNativeMethodValues(binding).some((method, index) => method !== methods[index]) &&
    (modules === undefined || windowsModuleEntriesCurrent(modules))
  );
}

function rememberWindowsModules(candidate: WindowsBindingCandidate, jsKey: string, nativeKey: string): void {
  const { nativeModule, getter, binding } = candidate;
  const jsEntry = moduleRequire.cache[jsKey];
  const nativeEntry = moduleRequire.cache[nativeKey];

  if (
    Object.getOwnPropertyDescriptor(nativeModule, 'getNativeBinding')?.value === getter &&
    jsEntry?.exports === nativeModule &&
    nativeEntry?.exports === binding
  )
    qualifiedWindowsModules = { jsKey, nativeKey, jsEntry, nativeEntry, exports: nativeModule, getter };
}

function retainWindowsBinding(candidate: WindowsBindingCandidate): WindowsNativeBinding {
  const { binding, methods } = candidate;
  qualifiedWindowsBinding ??= binding;
  qualifiedWindowsMethods ??= methods;

  return binding;
}

function windowsPackageCurrent(candidate: WindowsBindingCandidate): boolean {
  const { binding, modules } = candidate;

  if (qualifiedWindowsBinding && !matchesWindowsNativeBinding(binding, modules)) return false;
  const expected = fsSafePackageTreeSha256ByNativeTarget[fsSafePackageNativeTarget()];

  const packageStillAttested =
    expected !== undefined &&
    fsSafePackageTreeHash(
      fsSafePackageRoot(),
      fsSafePackageNativeTarget(),
      qualifiedWindowsBinding ? binding : undefined,
    ) === expected;

  return (
    packageStillAttested &&
    getFsSafeNativeConfig().mode !== 'off' &&
    matchesWindowsNativeBinding(binding, modules) &&
    windowsCandidateUnchanged(candidate)
  );
}

function rememberWindowsModulesSync(candidate: WindowsBindingCandidate): void {
  if (qualifiedWindowsBinding) return;

  // Only loaded module identities are retained; this does not attest current package bytes.
  try {
    const jsKey = moduleRequire.resolve(path.join(fsSafePackageRoot(), 'dist', 'native.js'));
    const nativeRoot = resolveFsSafeNativePackageRoot(fsSafePackageRoot(), fsSafePackageNativeTarget());
    const nativeKey = moduleRequire.resolve(path.join(nativeRoot, 'fs-safe-native.node'));
    rememberWindowsModules(candidate, jsKey, nativeKey);
  } catch {
    // An unavailable cache identity denies read-only use without changing mutation qualification.
  }
}

function loadWindowsNativeBinding(): WindowsNativeBinding | undefined {
  if (windowsNativeUnavailable()) return undefined;
  const candidate = windowsBindingCandidate(fsSafePackageRoot);

  if (!candidate || !windowsPackageCurrent(candidate)) return undefined;
  rememberWindowsModulesSync(candidate);

  return retainWindowsBinding(candidate);
}

/**
 * Async mirror of loadWindowsNativeBinding for async consumers (tsuka-async G6).
 * Shares the retained module-qualification state with the sync loader; the tree
 * hash and module-identity checks read through the async surface.
 */
async function loadWindowsNativeBindingAttestation(
  root: string,
  nativeTarget: string,
): Promise<WindowsNativeBinding | undefined> {
  if (getFsSafeNativeConfig().mode === 'off') return undefined;
  const candidate = windowsBindingCandidate(() => root);

  if (!candidate) return undefined;
  const { binding, modules } = candidate;

  if (qualifiedWindowsBinding && !(await matchesWindowsNativeBindingAsync(binding, modules, root, nativeTarget)))
    return undefined;

  return attestWindowsCandidateAsync(candidate, root, nativeTarget);
}

async function attestWindowsCandidateAsync(
  candidate: WindowsBindingCandidate,
  root: string,
  nativeTarget: string,
): Promise<WindowsNativeBinding | undefined> {
  const { binding, modules } = candidate;
  const expected = fsSafePackageTreeSha256ByNativeTarget[nativeTarget];

  const packageStillAttested =
    expected !== undefined &&
    (await fsSafePackageTreeHashAsync(root, nativeTarget, qualifiedWindowsBinding ? binding : undefined)) === expected;

  if (
    !packageStillAttested ||
    getFsSafeNativeConfig().mode === 'off' ||
    !(await matchesWindowsNativeBindingAsync(binding, modules, root, nativeTarget)) ||
    !windowsCandidateUnchanged(candidate)
  )
    return undefined;

  if (!qualifiedWindowsBinding) {
    // Only loaded module identities are retained; this does not attest current package bytes.
    try {
      const jsKey = moduleRequire.resolve(path.join(root, 'dist', 'native.js'));
      const nativeRoot = await resolveFsSafeNativePackageRootAsync(root, nativeTarget);
      const nativeKey = moduleRequire.resolve(path.join(nativeRoot, 'fs-safe-native.node'));
      rememberWindowsModules(candidate, jsKey, nativeKey);
    } catch {
      // An unavailable cache identity denies read-only use without changing mutation qualification.
    }
  }

  return retainWindowsBinding(candidate);
}

async function loadWindowsNativeBindingAsync(): Promise<WindowsNativeBinding | undefined> {
  if (!(await fsSafeAttestation.ensure()) || process.platform !== 'win32' || getFsSafeNativeConfig().mode === 'off')
    return undefined;
  const root = fsSafePackageRoot();
  const nativeTarget = fsSafePackageNativeTarget();
  const binding = await loadWindowsNativeBindingAttestation(root, nativeTarget);

  if (binding === undefined) {
    // Degraded qualification re-checks the package bytes; drift sticks denied (DESIGN family 5).
    const expected = fsSafePackageTreeSha256ByNativeTarget[nativeTarget];
    const still = expected !== undefined && (await fsSafePackageTreeHashAsync(root, nativeTarget)) === expected;

    if (!still) await fsSafeAttestation.revalidate();
  }

  return binding;
}

// Bun 1.5 removed the host libuv `uv_fs_close` on Windows, which fs-safe's
// closeOwnedFd calls for native-owned descriptors. Close through Bun's own
// descriptor table instead; fail closed if the export cannot be replaced.
const windowsCloseBridgeMarker = Symbol.for('vida.fs-safe.windows-close-bridge');

// tsuka-ignore[pass-through]: the wrapper carries the fail-closed Bun 1.5 close-bridge
// marker (cdd6df5cf) so qualifyFsSafeWindowsCloseBridge can prove the binding's
// closeOwnedFd slot was replaced; marking the shared node:fs closeSync would leak the
// bridge check to every consumer instead of failing closed.
function closeFsSafeWindowsOwnedFd(fd: number): void {
  closeSync(fd);
}

Object.defineProperty(closeFsSafeWindowsOwnedFd, windowsCloseBridgeMarker, {
  configurable: false,
  enumerable: false,
  value: true,
  writable: false,
});

function qualifyFsSafeWindowsCloseBridge(binding: WindowsNativeBinding | undefined): WindowsNativeBinding | undefined {
  if (binding === undefined || process.platform !== 'win32' || !isStringValue(process.versions.bun)) return binding;

  const descriptor = Object.getOwnPropertyDescriptor(binding, 'closeOwnedFd');

  if (
    descriptor === undefined ||
    !('value' in descriptor) ||
    !isFunctionValue(descriptor.value) ||
    descriptor.get !== undefined ||
    descriptor.set !== undefined
  )
    return undefined;

  if (Object.getOwnPropertyDescriptor(descriptor.value, windowsCloseBridgeMarker)?.value === true) return binding;

  try {
    Object.defineProperty(binding, 'closeOwnedFd', {
      configurable: false,
      enumerable: descriptor.enumerable === true,
      value: closeFsSafeWindowsOwnedFd,
      writable: false,
    });

    return binding;
  } catch {
    return undefined;
  }
}

function assertFsSafeNativeCreateEnabled(label: string): void {
  reject(
    getFsSafeNativeConfig().mode === 'off',
    label + ' requires the pinned fs-safe native provider to remain enabled',
  );
}

function assertLinuxNativeProviderCurrent(label: string): void {
  reject(
    !linuxNativeBinding() || loadLinuxNativeBinding() !== linuxNativeBinding(),
    label + ' requires the currently attested Linux native provider',
  );
}

async function assertLinuxNativeProviderCurrentAsync(label: string): Promise<void> {
  const current = await loadLinuxNativeBindingAsync();
  reject(
    !current || current !== linuxNativeBinding(),
    label + ' requires the currently attested Linux native provider',
  );
}

export interface ExclusiveRepositoryCreation {
  readonly ensureDirectory: (target: string, label: string) => Promise<string>;
  readonly writeExclusive: (target: string, contents: string, label: string) => Promise<void>;
}

export interface LargeFileObservation {
  readonly identity: string;
  readonly size: number;
  readonly sha256: string;
}

export interface VerifiedFileObservation {
  readonly size: number;
  readonly sha256: string;
  readonly version: string;
}

type CaptureFile = (target: string, label: string, maxBytes?: number) => Buffer;

type ConsumeCaptureChunk = (bytes: Buffer) => void;

type PinnedCapture<T> = {
  readonly read: (fd: number, before: BigIntStats) => T;
  readonly accept?: (result: T, after: BigIntStats) => void;
};

/** Async mirror of PinnedCapture: the read callback may suspend; accept stays sync. */
type PinnedCaptureAsync<T> = {
  readonly read: (fd: number, before: BigIntStats) => T | Promise<T>;
  readonly accept?: (result: T, after: BigIntStats) => void;
};

type VerifiedCaptureFile = CaptureFile & {
  /** Reuse one verified root only while the synchronous capture callback runs. */
  readonly withRoot?: <T>(use: (read: CaptureFile) => T) => T;
};

/** Outcome of an ownership-bound removal: only the recorded object may be removed. */
export type OwnedFileRemoval = 'removed' | 'absent' | 'foreign';

export interface SafeRepositoryAccess {
  readonly schema: 'SafeRepositoryAccess/v1';
  readonly provider: 'linux-proc-fd' | 'fs-safe-windows' | 'unavailable';
  readonly platform: NodeJS.Platform;
  readonly repository_root: string;
  readonly attested: boolean;
  readonly ancestor_binding: 'directory-handle' | 'root-identity' | 'unavailable';
  readonly atomic_replace: 'unsupported' | 'fsync-temp-rename' | 'native-rename-replace';
  readonly directory_sync?: 'supported' | 'unsupported' | 'unknown';
  readonly containment?: 'kernel-atomic' | 'best-effort' | 'unavailable';
  readonly assurance_profile?: 'linux-kernel-atomic-v1' | 'windows-best-effort-v1';
  readonly filesystem?: 'linux-native' | 'ntfs' | 'refs' | 'unknown';
  readonly package?: {
    readonly name: '@openclaw/fs-safe';
    readonly version: typeof fsSafeVersion;
    readonly integrity: string;
  };
  readonly residual_risks?: readonly string[];
  readonly compareReserveReplace: (
    target: string,
    expectedHash: string,
    contents: string,
    label: string,
  ) => NativeCompareReserveReplace;
  readonly assertAvailable: () => void;
  readonly prepareExclusiveCreation: () => Promise<ExclusiveRepositoryCreation>;
  readonly readText: (target: string, label: string) => string;
  readonly readBytes: (target: string, label: string) => Buffer;
  /** No-follow bounded byte capture without CAS locks or writes; not a stable or multi-file snapshot. */
  readonly readCapturedBytes: (target: string, label: string, maxBytes?: number) => Buffer;
  /** Optional verified one-file observation without writes; not CAS ownership or a multi-file snapshot. */
  readonly readVerifiedCaptureBytes?: VerifiedCaptureFile;
  readonly readVerifiedCapturePrefix?: (target: string, label: string, length: number) => Buffer;
  /** Consume each borrowed chunk synchronously. The observation becomes valid after the final path checks. */
  readonly observeVerifiedCaptureFile?: (
    target: string,
    label: string,
    consume?: ConsumeCaptureChunk,
  ) => VerifiedFileObservation;
  /** Optional cooperative stable read under one per-file CAS lock; null is twice-observed absence. */
  readonly readStableBytes?: (target: string, label: string) => Buffer | null;
  /** Windows best-effort, single-file observation; fixed 64 MiB maximum. */
  readonly observeLargeFile?: (target: string, label: string) => Promise<LargeFileObservation>;
  /** Qualified no-write metadata observations for the read-only view. */
  readonly observeReadOnlyLargeFile?: (target: string, label: string) => Promise<LargeFileObservation>;
  readonly observeReadOnlyFileIdentity?: (target: string, label: string) => string;
  /** Windows no-replace custody; caller owns recovery from UNKNOWN. */
  readonly moveLargeFileNoReplace?: (
    source: string,
    target: string,
    expected: LargeFileObservation,
    label: string,
  ) => Promise<'moved' | 'already_moved'>;
  readonly fileExists: (target: string, label: string) => boolean;
  readonly listFiles: (target: string, label: string) => readonly string[];
  /** No-write path observation. Linux checks the target CAS namespace before and after the observation. */
  readonly observeFileExists?: (target: string, label: string) => boolean;
  /** No-write directory observation. Linux verifies the opened directory and stable entry listing. */
  readonly observeListFiles?: (target: string, label: string) => readonly string[];
  readonly removeFile: (target: string, label: string) => void;
  /**
   * Exclusive create that reports the created object's identity (file
   * dev/ino/birthtime plus the creation parent's identity) synchronously
   * inside the writer, immediately after exclusive create and before any
   * write/sync, via `onCreated`; returns that identity. If the writer throws
   * after create, the callback has already fired, so a caller tracking inside
   * the callback owns the partial file. No callback fires when create itself
   * fails. If identity observation fails after create but before the
   * callback, the writer first attempts contained parent-bound removal of
   * the just-created entry; only when that removal cannot be verified does
   * it throw an unresolved outcome naming the affected target.
   */
  readonly writeExclusiveOwned?: (
    target: string,
    contents: string,
    label: string,
    onCreated: (identity: string) => void,
  ) => string;
  /**
   * Remove only the object at `target` whose identity equals `identity` (and whose
   * bytes hash to `expectedHash` when non-null), bound to the creation parent
   * recorded in that identity under an anchored parent handle — Linux
   * additionally under the target CAS lock with a pinned rename-to-quarantine
   * identity recheck before unlink. Returns 'foreign' (leaving the entry
   * untouched) when identity/bytes do not match, 'absent' only when the entry
   * is absent beneath the recorded creation parent, and 'removed' only when
   * the recorded object was unlinked. Byte equality alone never authorizes
   * removal; a same-bytes replacement is foreign. If the pathname parent no
   * longer denotes the creation parent, the removal throws a parent-drift
   * unresolved outcome naming the target instead of reporting 'absent'.
   * Genuine removal failures throw.
   */
  readonly removeOwnedFile?: (
    target: string,
    identity: string,
    expectedHash: string | null,
    label: string,
  ) => OwnedFileRemoval;
  readonly moveNoReplaceAsync: (
    source: string,
    target: string,
    expectedHash: string,
    label: string,
  ) => Promise<'moved' | 'already_moved'>;
  readonly assertDirectory: (target: string, label: string) => void;
  readonly directoryIdentity: (target: string, label: string) => string;
  readonly moveDirectoryNoReplaceAsync?: (
    source: string,
    target: string,
    expectedDirectoryIdentity: string,
    label: string,
  ) => Promise<'moved' | 'already_moved'>;
  /** Native file identity observation; absence or incomplete identity is a denial. */
  readonly observeFileIdentity?: (target: string, label: string) => string;
  readonly ensureDirectory: (target: string, label: string) => string;
  readonly ensureDirectoryAsync: (target: string, label: string) => Promise<string>;
  readonly writeExclusive: (target: string, contents: string, label: string) => void;
  readonly writeExclusiveAsync: (target: string, contents: string, label: string) => Promise<void>;
  /** Publish complete bytes with the pinned Root.create no-replace contract. */
  readonly writeExclusiveAtomicAsync: (target: string, contents: string | Uint8Array, label: string) => Promise<void>;
  readonly writeExclusiveBytesAsync: (target: string, contents: Uint8Array, label: string) => Promise<void>;
  readonly replaceAtomic: (target: string, expectedHash: string, contents: string, label: string) => void;
  readonly replaceAtomicAsync: (target: string, expectedHash: string, contents: string, label: string) => Promise<void>;
  // The target is a resource; locking uses its `.lock` sidecar without changing resource bytes.
  readonly withExclusiveLock: <T>(target: string, label: string, operation: () => T) => T;
  readonly withExclusiveLockAsync: <T>(target: string, label: string, operation: () => Promise<T>) => Promise<T>;
}

/** Read-only repository view. It cannot create or modify repository state. */
export interface SafeRepositoryObservation {
  readonly repository_root: string;
  readonly observeLargeFile?: (target: string, label: string) => Promise<LargeFileObservation>;
  readonly observeFileIdentity?: (target: string, label: string) => string;
  readonly fileExists: (target: string, label: string) => boolean;
  readonly listFiles: (target: string, label: string) => readonly string[];
  readonly readText: (target: string, label: string) => string;
  readonly readBytes: (target: string, label: string) => Buffer;
}

/** Create a read-only view whose Linux reads reject active CAS/reclaim owners without creating sidecars. */
export function repositoryReadOnlyObservation(access: SafeRepositoryAccess): SafeRepositoryObservation {
  const observeFileExists = access.observeFileExists;
  const observeListFiles = access.observeListFiles;
  const verifiedCapture = access.readVerifiedCaptureBytes;

  if (observeFileExists === undefined || observeListFiles === undefined || verifiedCapture === undefined)
    fail('safe repository provider does not expose verified read-only observation');
  const readBytes = (target: string, label: string) => verifiedCapture(target, label);

  const observation = {
    repository_root: access.repository_root,
  };

  if (access.observeReadOnlyLargeFile)
    Object.assign(observation, { observeLargeFile: access.observeReadOnlyLargeFile });

  if (access.observeReadOnlyFileIdentity)
    Object.assign(observation, { observeFileIdentity: access.observeReadOnlyFileIdentity });

  const completedObservation: SafeRepositoryObservation = Object.assign(observation, {
    fileExists: observeFileExists,
    listFiles: observeListFiles,
    readBytes,
    readText: (target: string, label: string) => readBytes(target, label).toString('utf8'),
  });

  return Object.freeze(completedObservation);
}

export class SafeRepositoryMoveError extends Error {
  readonly code: 'SAFE_REPOSITORY_MOVE_NOT_APPLIED' | 'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN';

  constructor(
    code: 'SAFE_REPOSITORY_MOVE_NOT_APPLIED' | 'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'SafeRepositoryMoveError';
    this.code = code;
  }
}

export interface NativeCompareReserveReplace {
  readonly schema: 'NativeCompareReserveReplace/v1';
  readonly provider: 'linux-proc-fd' | 'fs-safe-windows';
  readonly containment: 'kernel-atomic' | 'best-effort';
  readonly target: string;
  readonly expected_hash: string;
  readonly result_hash: string;
  readonly status: 'applied';
}

const noFollow = choose(
  Boolean(fsConstants.O_NOFOLLOW),
  () => fsConstants.O_NOFOLLOW!,
  () => 0,
);

const directoryFlag = choose(
  Boolean(fsConstants.O_DIRECTORY),
  () => fsConstants.O_DIRECTORY!,
  () => 0,
);

const rawNonBlockingFlag = Number(fsConstants.O_NONBLOCK);
const nonBlockingFlag = [0, rawNonBlockingFlag][Number(Number.isFinite(rawNonBlockingFlag))]!;

/**
 * The deferred qualification itself (tsuka-async G6): the exact work the module-load
 * block used to run — package root, native target, tree hash, both platform binding
 * qualifications and the captured native references — performed once per process on
 * the async surface. A false result (or a throw) settles the seam denied; sync gates
 * deny until then.
 */
async function computeFsSafeAttestation(): Promise<boolean> {
  const root = await resolveFsSafePackageRootAsync();
  const nativeTarget = fsSafeNativeTarget();
  const expected = fsSafePackageTreeSha256ByNativeTarget[nativeTarget];

  if (expected === undefined) return false;

  if ((await fsSafePackageTreeHashAsync(root, nativeTarget)) !== expected) return false;

  const linuxBinding =
    process.platform === 'linux' ? await loadLinuxNativeBindingAttestation(root, nativeTarget) : undefined;

  const windowsBinding =
    process.platform === 'win32' && getFsSafeNativeConfig().mode !== 'off'
      ? qualifyFsSafeWindowsCloseBridge(await loadWindowsNativeBindingAttestation(root, nativeTarget))
      : undefined;

  // Exact native references captured from the attested binding once at attestation,
  // mirroring the former module-load captures below.
  const directoryRenameDescriptor =
    windowsBinding && Object.getOwnPropertyDescriptor(windowsBinding, 'renameNoReplaceWithIdentity');

  const directoryRenameValue: unknown = directoryRenameDescriptor?.value;

  const removalStatDescriptor = windowsBinding && Object.getOwnPropertyDescriptor(windowsBinding, 'rootRemovalStat');

  const removalUnlinkDescriptor =
    windowsBinding && Object.getOwnPropertyDescriptor(windowsBinding, 'rootRemovalUnlink');

  const removalStatValue: unknown = removalStatDescriptor?.value;

  const removalUnlinkValue: unknown = removalUnlinkDescriptor?.value;

  fsSafeAttestationSlots = {
    root,
    nativeTarget,
    linuxBinding,
    windowsBinding,
    directoryRename: isWindowsDirectoryRename(directoryRenameValue) ? directoryRenameValue : undefined,
    removalStat: isWindowsRemovalStat(removalStatValue) ? removalStatValue : undefined,
    removalUnlink: isWindowsRemovalUnlink(removalUnlinkValue) ? removalUnlinkValue : undefined,
  };

  return true;
}

function linuxNativeBinding(): LinuxNativeBinding | undefined {
  return fsSafeAttestation.observe() ? fsSafeAttestationSlots?.linuxBinding : undefined;
}

function windowsNativeBinding(): WindowsNativeBinding | undefined {
  return fsSafeAttestation.observe() ? fsSafeAttestationSlots?.windowsBinding : undefined;
}

type WindowsDirectoryRename = (
  sourceParentFd: number,
  sourceRel: string,
  targetParentFd: number,
  targetRel: string,
  dev: bigint,
  ino: bigint,
) => void;

const isWindowsDirectoryRename = (value: unknown): value is WindowsDirectoryRename => isFunctionValue(value);

function windowsDirectoryRename(): WindowsDirectoryRename | undefined {
  return fsSafeAttestation.observe() ? fsSafeAttestationSlots?.directoryRename : undefined;
}

// Exact native removal functions captured from the attested binding at attestation,
// mirroring windowsDirectoryRename() above. Owned writers/removers invoke only
// these captured references after re-verifying descriptor identity against
// them, never the mutable binding properties. On this host every native
// export is writable/configurable, so identity pinning — not descriptor
// writability — is the qualification, exactly as for the core pinned methods
// in liveQualifiedWindowsBinding.
const isWindowsRemovalStat = (value: unknown): value is WindowsRemovalStat => isFunctionValue(value);

function windowsQualifiedRemovalStat(): WindowsRemovalStat | undefined {
  return fsSafeAttestation.observe() ? fsSafeAttestationSlots?.removalStat : undefined;
}

const isWindowsRemovalUnlink = (value: unknown): value is WindowsRemovalUnlink => isFunctionValue(value);

function windowsQualifiedRemovalUnlink(): WindowsRemovalUnlink | undefined {
  return fsSafeAttestation.observe() ? fsSafeAttestationSlots?.removalUnlink : undefined;
}

function linuxHandleProvider(): boolean {
  return all(
    process.platform === 'linux',
    fsSafePackageAttested(),
    noFollow !== 0,
    directoryFlag !== 0,
    existsSync('/proc/self/fd'),
    fsSafeAttestationSlots?.linuxBinding !== undefined,
  );
}

const fsSafeWindowsPackage = {
  name: '@openclaw/fs-safe' as const,
  version: fsSafeVersion,
  integrity: fsSafeIntegrity,
};

function lockOwnerPayload(fd: number, label: string): void {
  writeFileSync(fd, JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: process.pid, label }), 'utf8');
  fsyncSync(fd);
}

function publishOwnedLockPayload(fd: number, label: string): void {
  try {
    lockOwnerPayload(fd, label);
  } catch (error) {
    // The caller has not received this descriptor. Retain the uncertain sidecar, but close its owned handle.
    try {
      closeSync(fd);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Lock owner payload and descriptor close failed', {
        cause: cleanupError,
      });
    }

    throw error;
  }
}

/** Async mirror of lockOwnerPayload: same bounded payload write, same fsync-before-return order. */
async function lockOwnerPayloadAsync(fd: number, label: string): Promise<void> {
  await writeDescriptorAsync(
    fd,
    Buffer.from(JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: process.pid, label }), 'utf8'),
    label,
  );
  await fsyncAsync(fd);
}

/** Async mirror of publishOwnedLockPayload: same retain-sidecar-and-close-on-failure discipline, same AggregateError shape. */
async function publishOwnedLockPayloadAsync(fd: number, label: string): Promise<void> {
  try {
    await lockOwnerPayloadAsync(fd, label);
  } catch (error) {
    // The caller has not received this descriptor. Retain the uncertain sidecar, but close its owned handle.
    try {
      closeSync(fd);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Lock owner payload and descriptor close failed', {
        cause: cleanupError,
      });
    }

    throw error;
  }
}

/** Shared lock-owner payload decoder: one JSON.parse site for the sync and async surfaces; malformed or wrong-schema stays null. */
function decodeLockOwnerPid(text: string): number | null {
  const value: unknown = JSON.parse(text);

  if (
    !isRecordValue(value) ||
    value.schema !== 'SafeRepositoryAccessLock/v1' ||
    !isNumberValue(value.owner_pid) ||
    !Number.isInteger(value.owner_pid) ||
    value.owner_pid <= 0
  )
    return null;

  return value.owner_pid;
}

function lockOwnerPid(fd: number): number | null {
  return decodeLockOwnerPid(readBoundedBuffer(fd, 'lock owner', maxRepositoryReadBytes, true).toString('utf8'));
}

/** Async mirror of lockOwnerPid: same bounded read, same schema/PID validation, unknown or malformed stays null. */
async function lockOwnerPidAsync(fd: number): Promise<number | null> {
  return decodeLockOwnerPid(
    (await readBoundedBufferAsync(fd, 'lock owner', maxRepositoryReadBytes, true)).toString('utf8'),
  );
}
// Linux proc stat field 3 is the state; comm may itself contain spaces and ')'.
// Only the complete, PID-bound 52-field ABI record proves zombie exit.
// Unknown ABI extensions and malformed terminators remain alive/unknown.

function isExitedLinuxProcess(pid: number, value: string): boolean {
  const prefix = `${pid} (`;
  const boundary = value.lastIndexOf(') ');

  return (
    value.length <= 8192 &&
    value.startsWith(prefix) &&
    boundary >= prefix.length &&
    /^Z(?: -?\d+){49}\n?(?![\s\S])/u.test(value.slice(boundary + 2))
  );
}

function linuxProcessIsAlive(pid: number): boolean {
  try {
    return !isExitedLinuxProcess(pid, readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ENOENT');
  }
}

function processIsAlive(pid: number): boolean {
  if (process.platform === 'linux') return linuxProcessIsAlive(pid);

  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return errnoCode(error) !== 'ESRCH';
  }
}

/** Async mirror of linuxProcessIsAlive: the PID-bound 52-field ABI record decides zombie exit; an unreadable or unknown record stays alive/unknown (fail-closed unchanged). */
async function linuxProcessIsAliveAsync(pid: number): Promise<boolean> {
  try {
    return !isExitedLinuxProcess(pid, (await readFileAsync(`/proc/${pid}/stat`)).toString('utf8'));
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ENOENT');
  }
}

/** Async mirror of processIsAlive: the Linux /proc stat read awaits; the non-Linux liveness probe is a fast non-fs syscall and stays sync. */
async function processIsAliveAsync(pid: number): Promise<boolean> {
  if (process.platform === 'linux') return linuxProcessIsAliveAsync(pid);

  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return errnoCode(error) !== 'ESRCH';
  }
}

type ReclaimGuardOwner = { readonly owner_pid: number; readonly owner_token: string };

type ReclaimGuardOwnerState = {
  readonly present: boolean;
  readonly owner: ReclaimGuardOwner | null;
  readonly mtimeMs: number;
};

type ReclaimGuard = {
  readonly parentFd: number;
  readonly guardName: string;
  readonly ownerToken: string;
};

type LockRemovalPredicate = (stats: BigIntStats, ownerPid: number | null) => boolean;

const reclaimGuardOwnerFile = 'owner.json';
const reclaimGuardSchema = 'SafeRepositoryAccessReclaimGuard/v1';

function reclaimGuardOwnerPath(guardPath: string): string {
  return guardPath + '/' + reclaimGuardOwnerFile;
}

function statMtimeMilliseconds(stats: BigIntStats): number {
  const wholeMilliseconds = stats.mtimeNs / 1_000_000n;
  const fractionalNanoseconds = stats.mtimeNs % 1_000_000n;
  const safeBound = BigInt(Number.MAX_SAFE_INTEGER);
  reject(
    wholeMilliseconds > safeBound || wholeMilliseconds < -safeBound,
    'file timestamp exceeds the safe millisecond range',
  );

  return Number(wholeMilliseconds) + Number(fractionalNanoseconds) / 1_000_000;
}

function reclaimGuardStats(parentFd: number, guardName: string, label: string): BigIntStats | null {
  try {
    const stats = lstatSync(childPath(parentFd, guardName), { bigint: true });
    reject(any(stats.isSymbolicLink(), !stats.isDirectory()), label + ' reclaim guard is unsafe');

    return stats;
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null;
    throw error;
  }
}

function readReclaimGuardOwner(guardPath: string, label: string): ReclaimGuardOwnerState {
  const ownerPath = reclaimGuardOwnerPath(guardPath);
  let ownerStats: BigIntStats;

  try {
    ownerStats = lstatSync(ownerPath, { bigint: true });
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return { present: false, owner: null, mtimeMs: 0 };
    throw error;
  }

  reject(
    any(ownerStats.isSymbolicLink(), !ownerStats.isFile(), ownerStats.nlink !== 1n, ownerStats.size > 4096n),
    label + ' reclaim guard owner is unsafe',
  );
  const fd = openSync(ownerPath, fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

  try {
    const opened = fstatSync(fd, { bigint: true });
    reject(!sameFileIdentity(ownerStats, opened), label + ' reclaim guard owner identity changed');

    try {
      const owner = decodeReclaimGuardOwner(readBoundedText(fd, label + ' reclaim guard owner'));

      return {
        present: true,
        owner,
        mtimeMs: statMtimeMilliseconds(ownerStats),
      };
    } catch (error) {
      if (error instanceof SyntaxError)
        return { present: true, owner: null, mtimeMs: statMtimeMilliseconds(ownerStats) };
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

/** Shared reclaim-guard owner decoder: one JSON.parse site for the sync and async surfaces; malformed owner JSON throws SyntaxError for the caller's fail-closed null-owner arm. */
function decodeReclaimGuardOwner(text: string): ReclaimGuardOwner | null {
  const value: unknown = JSON.parse(text);

  return isRecordValue(value) &&
    value.schema === reclaimGuardSchema &&
    isNumberValue(value.owner_pid) &&
    Number.isInteger(value.owner_pid) &&
    value.owner_pid > 0 &&
    isStringValue(value.owner_token) &&
    value.owner_token.length === 36
    ? { owner_pid: value.owner_pid, owner_token: value.owner_token }
    : null;
}

/** Async mirror of readReclaimGuardOwner: same no-follow open, identity recheck, bounded read and schema validation; malformed owner JSON still yields a present record with a null owner (fail-closed unchanged). */
async function readReclaimGuardOwnerAsync(guardPath: string, label: string): Promise<ReclaimGuardOwnerState> {
  const ownerPath = reclaimGuardOwnerPath(guardPath);
  let ownerStats: BigIntStats;

  try {
    ownerStats = lstatSync(ownerPath, { bigint: true });
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return { present: false, owner: null, mtimeMs: 0 };
    throw error;
  }

  reject(
    any(ownerStats.isSymbolicLink(), !ownerStats.isFile(), ownerStats.nlink !== 1n, ownerStats.size > 4096n),
    label + ' reclaim guard owner is unsafe',
  );
  const fd = await openDescriptorAsync(ownerPath, fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

  try {
    const opened = fstatSync(fd, { bigint: true });
    reject(!sameFileIdentity(ownerStats, opened), label + ' reclaim guard owner identity changed');

    try {
      const owner = decodeReclaimGuardOwner(await readBoundedTextAsync(fd, label + ' reclaim guard owner'));

      return {
        present: true,
        owner,
        mtimeMs: statMtimeMilliseconds(ownerStats),
      };
    } catch (error) {
      if (error instanceof SyntaxError)
        return { present: true, owner: null, mtimeMs: statMtimeMilliseconds(ownerStats) };
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

function restoreReclaimedEntry(native: LinuxNativeBinding, parentFd: number, fromName: string, toName: string): void {
  Result.fromThrowable(() => native.renameNoReplace(parentFd, fromName, parentFd, toName))().mapErr((error) => {
    throw new SafeRepositoryLockRestoreError(fromName, toName, error);
  });
}

function withReclaimedEntryCleanup<T>(operation: () => T, cleanup: () => void): T {
  const result = Result.fromThrowable(operation)();
  const cleaned = Result.fromThrowable(cleanup)();

  if (result.isErr() && cleaned.isErr()) {
    const failures = new AggregateError([result.error, cleaned.error], 'Owned entry operation and cleanup failed', {
      cause: result.error,
    });

    throw cleaned.error instanceof SafeRepositoryLockRestoreError
      ? new SafeRepositoryLockRestoreError('quarantined entry', 'original namespace', failures)
      : failures;
  }

  if (cleaned.isErr()) throw cleaned.error;

  if (result.isErr()) throw result.error;

  return result.value;
}

/** Async mirror of withReclaimedEntryCleanup: cleanup still runs on every path and the AggregateError/restore-error precedence shapes are unchanged; only the operation awaits. */
async function withReclaimedEntryCleanupAsync<T>(
  operation: () => Promise<T>,
  cleanup: () => void | Promise<void>,
): Promise<T> {
  let resultOk = false;
  let result: T | undefined;
  let resultError: unknown;

  try {
    result = await operation();
    resultOk = true;
  } catch (error) {
    resultError = error;
  }

  let cleanedOk = false;
  let cleanedError: unknown;

  try {
    await cleanup();
    cleanedOk = true;
  } catch (error) {
    cleanedError = error;
  }

  if (!resultOk && !cleanedOk) {
    const failures = new AggregateError([resultError, cleanedError], 'Owned entry operation and cleanup failed', {
      cause: resultError,
    });

    throw cleanedError instanceof SafeRepositoryLockRestoreError
      ? new SafeRepositoryLockRestoreError('quarantined entry', 'original namespace', failures)
      : failures;
  }

  if (!cleanedOk) throw cleanedError;

  if (!resultOk) throw resultError;

  return result!;
}

type ReclaimGuardPhase = 'admission' | 'release';

function denyReclaimGuard(name: string, label: string, phase: ReclaimGuardPhase, quarantineName?: string): never {
  if (phase === 'release') throw new SafeRepositoryLockReleaseError(name);

  if (quarantineName !== undefined) throw new SafeRepositoryLockPendingQuarantineError(label, quarantineName);
  throw new SafeRepositoryLockContentionError(label);
}

function rejectRetainedLockQuarantine(parentFd: number, name: string, label: string, phase: ReclaimGuardPhase): void {
  const prefix = '.' + name + '.';
  const suffix = /^(?:[a-f0-9-]{36}[.]reclaimed|reclaim[.][a-f0-9-]{36}[.](?:reclaimed|released))$/u;

  const retained = readdirSync(childPath(parentFd, '.')).find(
    (entry) => entry.startsWith(prefix) && suffix.test(entry.slice(prefix.length)),
  );

  if (retained !== undefined) denyReclaimGuard(name, label, phase, retained);
}

/** Async mirror of rejectRetainedLockQuarantine: same retained-quarantine regexes and the same admission/release denial (deny-first, unchanged). */
async function rejectRetainedLockQuarantineAsync(
  parentFd: number,
  name: string,
  label: string,
  phase: ReclaimGuardPhase,
): Promise<void> {
  const prefix = '.' + name + '.';
  const suffix = /^(?:[a-f0-9-]{36}[.]reclaimed|reclaim[.][a-f0-9-]{36}[.](?:reclaimed|released))$/u;

  const entries = await readdirAsync(childPath(parentFd, '.'));
  const retained = entries.find((entry) => entry.startsWith(prefix) && suffix.test(entry.slice(prefix.length)));

  if (retained !== undefined) denyReclaimGuard(name, label, phase, retained);
}

function staleReclaimGuardStats(parentFd: number, name: string, label: string): BigIntStats | null {
  const guardName = name + '.reclaim';
  const current = reclaimGuardStats(parentFd, guardName, label);

  if (!current) return null;
  const guardPath = childPath(parentFd, guardName);
  let guardFd = -1;

  try {
    guardFd = openSync(guardPath, fsConstants.O_RDONLY | directoryFlag | noFollow);
    const opened = fstatSync(guardFd, { bigint: true });

    if (!sameFileIdentity(current, opened)) return null;
    const pinnedGuardPath = childPath(guardFd, '.');
    const entries = readdirSync(pinnedGuardPath);

    if (entries.some((entry) => entry !== reclaimGuardOwnerFile)) return null;
    const ownerState = readReclaimGuardOwner(pinnedGuardPath, label);
    const referenceTime = Math.max(statMtimeMilliseconds(opened), ownerState.mtimeMs);

    if (
      !ownerState.owner ||
      !isStaleLockAge(referenceTime, Date.now(), staleLockAgeMs) ||
      processIsAlive(ownerState.owner.owner_pid)
    )
      return null;

    return current;
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null;
    throw error;
  } finally {
    if (guardFd >= 0) closeSync(guardFd);
  }
}

/** Async mirror of staleReclaimGuardStats: same guard open, identity recheck, owner-only listing, age and owner-alive denials; a missing or unsafe guard still yields null (fail-closed unchanged). */
async function staleReclaimGuardStatsAsync(parentFd: number, name: string, label: string): Promise<BigIntStats | null> {
  const guardName = name + '.reclaim';
  const current = reclaimGuardStats(parentFd, guardName, label);

  if (!current) return null;
  const guardPath = childPath(parentFd, guardName);
  let guardFd = -1;

  try {
    guardFd = await openDescriptorAsync(guardPath, fsConstants.O_RDONLY | directoryFlag | noFollow);
    const opened = fstatSync(guardFd, { bigint: true });

    if (!sameFileIdentity(current, opened)) return null;
    const pinnedGuardPath = childPath(guardFd, '.');
    const entries = await readdirAsync(pinnedGuardPath);

    if (entries.some((entry) => entry !== reclaimGuardOwnerFile)) return null;
    const ownerState = await readReclaimGuardOwnerAsync(pinnedGuardPath, label);
    const referenceTime = Math.max(statMtimeMilliseconds(opened), ownerState.mtimeMs);

    if (
      !ownerState.owner ||
      !isStaleLockAge(referenceTime, Date.now(), staleLockAgeMs) ||
      (await processIsAliveAsync(ownerState.owner.owner_pid))
    )
      return null;

    return current;
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null;
    throw error;
  } finally {
    if (guardFd >= 0) closeSync(guardFd);
  }
}

function reclaimStaleReclaimGuard(parentFd: number, name: string, label: string): boolean {
  const guardName = name + '.reclaim';
  const current = staleReclaimGuardStats(parentFd, name, label);

  if (!current) return false;
  const native = linuxNativeBinding();
  reject(!native, label + ' requires the bundled Linux no-replace rename primitive');
  const quarantineName = '.' + guardName + '.' + randomUUID() + '.reclaimed';
  let moved = false;
  let removed = false;

  return withReclaimedEntryCleanup(
    () => {
      try {
        native!.renameNoReplace(parentFd, guardName, parentFd, quarantineName);
        moved = true;
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return false;
        throw error;
      }

      const quarantinePath = childPath(parentFd, quarantineName);
      const movedStats = reclaimGuardStats(parentFd, quarantineName, label);

      if (!movedStats || !sameFileIdentity(current, movedStats)) return false;
      const entries = readdirSync(quarantinePath);

      if (entries.some((entry) => entry !== reclaimGuardOwnerFile)) return false;
      const ownerState = readReclaimGuardOwner(quarantinePath, label);
      const referenceTime = Math.max(statMtimeMilliseconds(movedStats), ownerState.mtimeMs);

      if (
        !ownerState.owner ||
        !isStaleLockAge(referenceTime, Date.now(), staleLockAgeMs) ||
        processIsAlive(ownerState.owner.owner_pid)
      )
        return false;
      unlinkSync(reclaimGuardOwnerPath(quarantinePath));
      rmdirSync(quarantinePath);
      removed = true;
      fsyncSync(parentFd);

      return true;
    },
    () => {
      choose(
        all(moved, !removed),
        () => restoreReclaimedEntry(native!, parentFd, quarantineName, guardName),
        () => undefined,
      );
    },
  );
}

/** Async mirror of reclaimStaleReclaimGuard: same rename-before-verify-before-remove order, same identity/age/owner-alive denials, same restore-on-failure cleanup; only the listing, owner read, removal and fsync await. */
async function reclaimStaleReclaimGuardAsync(parentFd: number, name: string, label: string): Promise<boolean> {
  const guardName = name + '.reclaim';
  const current = await staleReclaimGuardStatsAsync(parentFd, name, label);

  if (!current) return false;
  const native = linuxNativeBinding();
  reject(!native, label + ' requires the bundled Linux no-replace rename primitive');
  const quarantineName = '.' + guardName + '.' + randomUUID() + '.reclaimed';
  let moved = false;
  let removed = false;

  return withReclaimedEntryCleanupAsync(
    async () => {
      try {
        native!.renameNoReplace(parentFd, guardName, parentFd, quarantineName);
        moved = true;
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return false;
        throw error;
      }

      const quarantinePath = childPath(parentFd, quarantineName);
      const movedStats = reclaimGuardStats(parentFd, quarantineName, label);

      if (!movedStats || !sameFileIdentity(current, movedStats)) return false;
      const entries = await readdirAsync(quarantinePath);

      if (entries.some((entry) => entry !== reclaimGuardOwnerFile)) return false;
      const ownerState = await readReclaimGuardOwnerAsync(quarantinePath, label);
      const referenceTime = Math.max(statMtimeMilliseconds(movedStats), ownerState.mtimeMs);

      if (
        !ownerState.owner ||
        !isStaleLockAge(referenceTime, Date.now(), staleLockAgeMs) ||
        (await processIsAliveAsync(ownerState.owner.owner_pid))
      )
        return false;
      await unlinkAsync(reclaimGuardOwnerPath(quarantinePath));
      await rmdirAsync(quarantinePath);
      removed = true;
      await fsyncAsync(parentFd);

      return true;
    },
    () => {
      choose(
        all(moved, !removed),
        () => restoreReclaimedEntry(native!, parentFd, quarantineName, guardName),
        () => undefined,
      );
    },
  );
}

function mkdirReclaimGuard(parentFd: number, guardName: string): boolean {
  try {
    mkdirSync(childPath(parentFd, guardName), 0o700);

    return true;
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return false;
    throw error;
  }
}

/** Async mirror of mkdirReclaimGuard: same 0o700 exclusive mkdir, same EEXIST-as-contention classification. */
async function mkdirReclaimGuardAsync(parentFd: number, guardName: string): Promise<boolean> {
  try {
    await mkdirAsync(childPath(parentFd, guardName), 0o700);

    return true;
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') return false;
    throw error;
  }
}

function acquireReclaimGuard(
  parentFd: number,
  name: string,
  label: string,
  phase: ReclaimGuardPhase,
): ReclaimGuard | null {
  rejectRetainedLockQuarantine(parentFd, name, label, phase);
  const guardName = name + '.reclaim';

  if (!mkdirReclaimGuard(parentFd, guardName)) {
    if (!reclaimStaleReclaimGuard(parentFd, name, label) || !mkdirReclaimGuard(parentFd, guardName)) return null;
  }

  const guardPath = childPath(parentFd, guardName);
  const ownerPath = reclaimGuardOwnerPath(guardPath);
  const ownerToken = randomUUID();
  let ownerFd = -1;
  let ownerCreated = false;

  try {
    ownerFd = openSync(ownerPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow, 0o600);
    ownerCreated = true;
    writeFileSync(
      ownerFd,
      JSON.stringify({
        schema: reclaimGuardSchema,
        owner_pid: process.pid,
        owner_token: ownerToken,
        acquired_at: new Date().toISOString(),
      }),
      'utf8',
    );
    fsyncSync(ownerFd);
    closeSync(ownerFd);
    ownerFd = -1;
    const guardFd = openSync(guardPath, fsConstants.O_RDONLY | directoryFlag | noFollow);

    try {
      fsyncSync(guardFd);
    } finally {
      closeSync(guardFd);
    }

    fsyncSync(parentFd);

    return { parentFd, guardName, ownerToken };
  } catch (error) {
    choose(
      ownerFd >= 0,
      () => closeSync(ownerFd),
      () => undefined,
    );
    choose(
      ownerCreated,
      () =>
        Result.fromThrowable(
          () => unlinkSync(ownerPath),
          () => undefined,
        )(),
      () => undefined,
    );
    Result.fromThrowable(
      () => rmdirSync(guardPath),
      () => undefined,
    )();
    throw error;
  }
}

/** Async mirror of acquireReclaimGuard: quarantine-deny first, stale-guard reclaim before the second mkdir attempt, same O_EXCL owner creation, same payload+fsync order, same guard/parent fsync order and same best-effort failure cleanup (close propagates, unlink/rmdir are retained-on-failure denials). */
async function acquireReclaimGuardAsync(
  parentFd: number,
  name: string,
  label: string,
  phase: ReclaimGuardPhase,
): Promise<ReclaimGuard | null> {
  await rejectRetainedLockQuarantineAsync(parentFd, name, label, phase);
  const guardName = name + '.reclaim';

  if (!(await mkdirReclaimGuardAsync(parentFd, guardName))) {
    if (
      !(await reclaimStaleReclaimGuardAsync(parentFd, name, label)) ||
      !(await mkdirReclaimGuardAsync(parentFd, guardName))
    )
      return null;
  }

  const guardPath = childPath(parentFd, guardName);
  const ownerPath = reclaimGuardOwnerPath(guardPath);
  const ownerToken = randomUUID();
  let ownerFd = -1;
  let ownerCreated = false;

  try {
    ownerFd = await openDescriptorAsync(
      ownerPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );
    ownerCreated = true;
    await writeDescriptorAsync(
      ownerFd,
      Buffer.from(
        JSON.stringify({
          schema: reclaimGuardSchema,
          owner_pid: process.pid,
          owner_token: ownerToken,
          acquired_at: new Date().toISOString(),
        }),
        'utf8',
      ),
      label,
    );
    await fsyncAsync(ownerFd);
    closeSync(ownerFd);
    ownerFd = -1;
    const guardFd = await openDescriptorAsync(guardPath, fsConstants.O_RDONLY | directoryFlag | noFollow);

    try {
      await fsyncAsync(guardFd);
    } finally {
      closeSync(guardFd);
    }

    await fsyncAsync(parentFd);

    return { parentFd, guardName, ownerToken };
  } catch (error) {
    if (ownerFd >= 0) closeSync(ownerFd);

    if (ownerCreated)
      try {
        await unlinkAsync(ownerPath);
      } catch {
        // Best-effort cleanup: a retained partial owner file denies the next admission (fail-closed).
      }

    try {
      await rmdirAsync(guardPath);
    } catch {
      // Best-effort cleanup: a retained failed guard directory denies admission instead of retrying.
    }

    throw error;
  }
}

function releaseReclaimGuard(guard: ReclaimGuard, label: string): void {
  const current = reclaimGuardStats(guard.parentFd, guard.guardName, label);

  if (!current) return;
  const native = linuxNativeBinding();
  reject(!native, label + ' requires the bundled Linux no-replace rename primitive');
  const quarantineName = '.' + guard.guardName + '.' + randomUUID() + '.released';
  let moved = false;
  let removed = false;

  return withReclaimedEntryCleanup(
    () => {
      try {
        native!.renameNoReplace(guard.parentFd, guard.guardName, guard.parentFd, quarantineName);
        moved = true;
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return;
        throw error;
      }

      const quarantinePath = childPath(guard.parentFd, quarantineName);
      const movedStats = reclaimGuardStats(guard.parentFd, quarantineName, label);

      if (!movedStats || !sameFileIdentity(current, movedStats)) return;
      const entries = readdirSync(quarantinePath);

      if (entries.some((entry) => entry !== reclaimGuardOwnerFile)) return;
      const ownerState = readReclaimGuardOwner(quarantinePath, label);

      if (
        !ownerState.owner ||
        ownerState.owner.owner_pid !== process.pid ||
        ownerState.owner.owner_token !== guard.ownerToken
      )
        return;
      unlinkSync(reclaimGuardOwnerPath(quarantinePath));
      rmdirSync(quarantinePath);
      removed = true;
      fsyncSync(guard.parentFd);
    },
    () => {
      choose(
        all(moved, !removed),
        () => restoreReclaimedEntry(native!, guard.parentFd, quarantineName, guard.guardName),
        () => undefined,
      );
    },
  );
}

/** Async mirror of releaseReclaimGuard: same owner-token identity check before quarantine removal, same rename-before-remove order, same restore-on-failure cleanup; only the listing, owner read, removal and fsync await. */
async function releaseReclaimGuardAsync(guard: ReclaimGuard, label: string): Promise<void> {
  const current = reclaimGuardStats(guard.parentFd, guard.guardName, label);

  if (!current) return;
  const native = linuxNativeBinding();
  reject(!native, label + ' requires the bundled Linux no-replace rename primitive');
  const quarantineName = '.' + guard.guardName + '.' + randomUUID() + '.released';
  let moved = false;
  let removed = false;

  return withReclaimedEntryCleanupAsync(
    async () => {
      try {
        native!.renameNoReplace(guard.parentFd, guard.guardName, guard.parentFd, quarantineName);
        moved = true;
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return;
        throw error;
      }

      const quarantinePath = childPath(guard.parentFd, quarantineName);
      const movedStats = reclaimGuardStats(guard.parentFd, quarantineName, label);

      if (!movedStats || !sameFileIdentity(current, movedStats)) return;
      const entries = await readdirAsync(quarantinePath);

      if (entries.some((entry) => entry !== reclaimGuardOwnerFile)) return;
      const ownerState = await readReclaimGuardOwnerAsync(quarantinePath, label);

      if (
        !ownerState.owner ||
        ownerState.owner.owner_pid !== process.pid ||
        ownerState.owner.owner_token !== guard.ownerToken
      )
        return;
      await unlinkAsync(reclaimGuardOwnerPath(quarantinePath));
      await rmdirAsync(quarantinePath);
      removed = true;
      await fsyncAsync(guard.parentFd);
    },
    () => {
      choose(
        all(moved, !removed),
        () => restoreReclaimedEntry(native!, guard.parentFd, quarantineName, guard.guardName),
        () => undefined,
      );
    },
  );
}

function requireReclaimGuard(parentFd: number, name: string, label: string, phase: ReclaimGuardPhase): ReclaimGuard {
  return acquireReclaimGuard(parentFd, name, label, phase) ?? denyReclaimGuard(name, label, phase);
}

/** Async mirror of requireReclaimGuard: same acquisition, same contention/pending-quarantine/release denial when the guard is unavailable. */
async function requireReclaimGuardAsync(
  parentFd: number,
  name: string,
  label: string,
  phase: ReclaimGuardPhase,
): Promise<ReclaimGuard> {
  return (await acquireReclaimGuardAsync(parentFd, name, label, phase)) ?? denyReclaimGuard(name, label, phase);
}

function lockReclaimGuardExists(parentFd: number, name: string, label: string): boolean {
  rejectRetainedLockQuarantine(parentFd, name, label, 'admission');

  if (reclaimStaleReclaimGuard(parentFd, name, label)) return false;

  return reclaimGuardStats(parentFd, name + '.reclaim', label) !== null;
}

/** Async mirror of lockReclaimGuardExists: same quarantine-deny-first admission, same stale reclaim, same existence verdict. */
async function lockReclaimGuardExistsAsync(parentFd: number, name: string, label: string): Promise<boolean> {
  await rejectRetainedLockQuarantineAsync(parentFd, name, label, 'admission');

  if (await reclaimStaleReclaimGuardAsync(parentFd, name, label)) return false;

  return reclaimGuardStats(parentFd, name + '.reclaim', label) !== null;
}

function withPinnedLockRead<T>(
  quarantinePath: string,
  pinnedReadFd: number | undefined,
  operation: (fd: number) => T,
): T {
  // A borrowed descriptor stays with its caller; this scope closes only its own read.
  const fd = pinnedReadFd ?? openSync(quarantinePath, fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

  try {
    return operation(fd);
  } finally {
    if (pinnedReadFd === undefined) closeSync(fd);
  }
}

/** Async mirror of withPinnedLockRead: a borrowed descriptor still stays with its caller; this scope closes only its own read. */
async function withPinnedLockReadAsync<T>(
  quarantinePath: string,
  pinnedReadFd: number | undefined,
  operation: (fd: number) => Promise<T>,
): Promise<T> {
  // A borrowed descriptor stays with its caller; this scope closes only its own read.
  const fd =
    pinnedReadFd ?? (await openDescriptorAsync(quarantinePath, fsConstants.O_RDONLY | noFollow | nonBlockingFlag));

  try {
    return await operation(fd);
  } finally {
    if (pinnedReadFd === undefined) closeSync(fd);
  }
}

function moveAndRemovePinnedLock(
  parentFd: number,
  name: string,
  label: string,
  expected: BigIntStats,
  predicate: LockRemovalPredicate,
  readOwner: boolean,
  pinnedReadFd?: number,
): boolean {
  const native = linuxNativeBinding();
  reject(!native, label + ' requires the bundled Linux no-replace rename primitive');

  const quarantineStem =
    Buffer.byteLength(name, 'utf8') <= 207
      ? name
      : 'vida-quarantine-' + createHash('sha256').update(name, 'utf8').digest('hex');

  const quarantineName = '.' + quarantineStem + '.' + randomUUID() + '.reclaimed';
  let moved = false;
  let removed = false;

  return withReclaimedEntryCleanup(
    () => {
      try {
        native!.renameNoReplace(parentFd, name, parentFd, quarantineName);
        moved = true;
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return false;
        throw error;
      }

      const quarantinePath = childPath(parentFd, quarantineName);

      return withPinnedLockRead(quarantinePath, pinnedReadFd, (quarantineFd) => {
        const movedStats = fstatSync(quarantineFd, { bigint: true });
        const pathStats = lstatSync(quarantinePath, { bigint: true });
        const owner = readOwner ? lockOwnerPid(quarantineFd) : null;

        const stillPinned = all(
          sameFileIdentity(expected, movedStats),
          sameFileIdentity(movedStats, pathStats),
          !pathStats.isSymbolicLink(),
          movedStats.nlink === 1n,
          predicate(movedStats, owner),
        );

        if (!stillPinned) return false;
        const beforeUnlink = lstatSync(quarantinePath, { bigint: true });

        if (!all(sameFileIdentity(movedStats, beforeUnlink), beforeUnlink.nlink === 1n, !beforeUnlink.isSymbolicLink()))
          return false;
        unlinkSync(quarantinePath);
        removed = true;
        fsyncSync(parentFd);

        return true;
      });
    },
    () => {
      choose(
        all(moved, !removed),
        () => restoreReclaimedEntry(native!, parentFd, quarantineName, name),
        () => undefined,
      );
    },
  );
}

/** Async mirror of moveAndRemovePinnedLock: same rename-before-verify-before-unlink order, same pinned identity/age/owner rechecks and restore-on-failure cleanup; only the owner read, unlink and parent fsync await. */
async function moveAndRemovePinnedLockAsync(
  parentFd: number,
  name: string,
  label: string,
  expected: BigIntStats,
  predicate: (stats: BigIntStats, ownerPid: number | null) => boolean | Promise<boolean>,
  readOwner: boolean,
  pinnedReadFd?: number,
): Promise<boolean> {
  const native = linuxNativeBinding();
  reject(!native, label + ' requires the bundled Linux no-replace rename primitive');

  const quarantineStem =
    Buffer.byteLength(name, 'utf8') <= 207
      ? name
      : 'vida-quarantine-' + createHash('sha256').update(name, 'utf8').digest('hex');

  const quarantineName = '.' + quarantineStem + '.' + randomUUID() + '.reclaimed';
  let moved = false;
  let removed = false;

  return withReclaimedEntryCleanupAsync(
    async () => {
      try {
        native!.renameNoReplace(parentFd, name, parentFd, quarantineName);
        moved = true;
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return false;
        throw error;
      }

      const quarantinePath = childPath(parentFd, quarantineName);

      return withPinnedLockReadAsync(quarantinePath, pinnedReadFd, async (quarantineFd) => {
        const movedStats = fstatSync(quarantineFd, { bigint: true });
        const pathStats = lstatSync(quarantinePath, { bigint: true });
        const owner = readOwner ? await lockOwnerPidAsync(quarantineFd) : null;

        const stillPinned = all(
          sameFileIdentity(expected, movedStats),
          sameFileIdentity(movedStats, pathStats),
          !pathStats.isSymbolicLink(),
          movedStats.nlink === 1n,
          await predicate(movedStats, owner),
        );

        if (!stillPinned) return false;
        const beforeUnlink = lstatSync(quarantinePath, { bigint: true });

        if (!all(sameFileIdentity(movedStats, beforeUnlink), beforeUnlink.nlink === 1n, !beforeUnlink.isSymbolicLink()))
          return false;
        await unlinkAsync(quarantinePath);
        removed = true;
        await fsyncAsync(parentFd);

        return true;
      });
    },
    () => {
      choose(
        all(moved, !removed),
        () => restoreReclaimedEntry(native!, parentFd, quarantineName, name),
        () => undefined,
      );
    },
  );
}

function reclaimStaleLock(parentFd: number, name: string, label: string, removal: Thunk<boolean>): boolean {
  const guard = requireReclaimGuard(parentFd, name, label, 'admission');

  return withReclaimedEntryCleanup(removal, () => releaseReclaimGuard(guard, label));
}

/** Async mirror of reclaimStaleLock: the guard-wrapped removal runs inside the caller's critical section; guard acquisition and release keep their exact order around it. */
async function reclaimStaleLockAsync(
  parentFd: number,
  name: string,
  label: string,
  removal: () => Promise<boolean>,
): Promise<boolean> {
  const guard = await requireReclaimGuardAsync(parentFd, name, label, 'admission');

  return withReclaimedEntryCleanupAsync(removal, () => releaseReclaimGuardAsync(guard, label));
}

function removeStaleLock(parentFd: number, name: string, label: string): boolean {
  const target = childPath(parentFd, name);
  let before: BigIntStats;

  try {
    before = lstatSync(target, { bigint: true });
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  }

  return choose(
    all(
      before.isFile(),
      before.nlink === 1n,
      isStaleLockAge(statMtimeMilliseconds(before), Date.now(), staleLockAgeMs),
    ),
    () => {
      const fd = openSync(target, fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

      try {
        const opened = fstatSync(fd, { bigint: true });
        const owner = lockOwnerPid(fd);
        reject(!sameFileIdentity(before, opened), 'lock identity changed');
        reject(owner === null || processIsAlive(owner), 'lock owner is alive');
        // Only eligible dead-owner candidates contend for the reclaim namespace.
        // Quarantine still rechecks the pinned identity, age and owner before removal.

        return reclaimStaleLock(parentFd, name, label, () =>
          moveAndRemovePinnedLock(
            parentFd,
            name,
            label,
            opened,
            (stats, ownerPid) =>
              all(
                stats.isFile(),
                stats.nlink === 1n,
                isStaleLockAge(statMtimeMilliseconds(stats), Date.now(), staleLockAgeMs),
                ownerPid !== null && !processIsAlive(ownerPid),
              ),
            true,
            fd,
          ),
        );
      } finally {
        closeSync(fd);
      }
    },
    () => false,
  );
}

/** Async mirror of removeStaleLock: same stale-age eligibility, same dead-owner requirement, same guard-wrapped pinned removal; only the open, owner read, liveness probe and removal await. */
async function removeStaleLockAsync(parentFd: number, name: string, label: string): Promise<boolean> {
  const target = childPath(parentFd, name);
  let before: BigIntStats;

  try {
    before = lstatSync(target, { bigint: true });
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  }

  return choose(
    all(
      before.isFile(),
      before.nlink === 1n,
      isStaleLockAge(statMtimeMilliseconds(before), Date.now(), staleLockAgeMs),
    ),
    async () => {
      const fd = await openDescriptorAsync(target, fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

      try {
        const opened = fstatSync(fd, { bigint: true });
        const owner = await lockOwnerPidAsync(fd);
        reject(!sameFileIdentity(before, opened), 'lock identity changed');
        reject(owner === null || (await processIsAliveAsync(owner)), 'lock owner is alive');
        // Only eligible dead-owner candidates contend for the reclaim namespace.
        // Quarantine still rechecks the pinned identity, age and owner before removal.

        // The reclaim callback borrows fd until its final identity check completes.
        return await reclaimStaleLockAsync(parentFd, name, label, () =>
          moveAndRemovePinnedLockAsync(
            parentFd,
            name,
            label,
            opened,
            async (stats, ownerPid) =>
              all(
                stats.isFile(),
                stats.nlink === 1n,
                isStaleLockAge(statMtimeMilliseconds(stats), Date.now(), staleLockAgeMs),
                ownerPid !== null && !(await processIsAliveAsync(ownerPid)),
              ),
            true,
            fd,
          ),
        );
      } finally {
        closeSync(fd);
      }
    },
    async () => false,
  );
}

type OpenedExclusiveLock = { fd: number; parentFd: number; name: string };

function openExclusiveLockAt(parentFd: number, name: string, label: string): OpenedExclusiveLock {
  const target = childPath(parentFd, name);
  choose(
    lockReclaimGuardExists(parentFd, name, label),
    () => {
      throw new SafeRepositoryLockContentionError(label);
    },
    () => undefined,
  );
  choose(
    existsSync(target),
    () => {
      choose(
        removeStaleLock(parentFd, name, label),
        () => undefined,
        () => {
          throw new SafeRepositoryLockContentionError(label);
        },
      );
    },
    () => undefined,
  );
  const guard = requireReclaimGuard(parentFd, name, label, 'admission');
  let ownedFd: number | undefined;

  const fd = withReclaimedEntryCleanup(
    () => {
      let createdFd: number;

      try {
        createdFd = openSync(target, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow, 0o600);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
          throw new SafeRepositoryLockContentionError(label, error);
        throw error;
      }

      ownedFd = createdFd;

      try {
        publishOwnedLockPayload(createdFd, label);
      } catch (error) {
        ownedFd = undefined;
        throw error;
      }

      return createdFd;
    },
    () => {
      const released = Result.fromThrowable(() => releaseReclaimGuard(guard, label))();

      if (released.isErr()) {
        if (ownedFd === undefined) throw released.error;
        const fdToClose = ownedFd;
        const closed = Result.fromThrowable(() => closeSync(fdToClose))();
        ownedFd = undefined;

        if (closed.isErr())
          throw new AggregateError([released.error, closed.error], 'Lock guard release and descriptor close failed', {
            cause: released.error,
          });
        throw released.error;
      }
    },
  );

  ownedFd = undefined;

  return { fd, parentFd, name };
}

/** Async mirror of openExclusiveLockAt: same guard-exists denial, same stale-lock recovery, same O_EXCL create with EEXIST-as-contention, same payload publish and same guard-release cleanup (close failure still aggregates with the release failure). The critical-section key belongs to the caller. */
async function openExclusiveLockAtAsync(parentFd: number, name: string, label: string): Promise<OpenedExclusiveLock> {
  const target = childPath(parentFd, name);
  await choose(
    await lockReclaimGuardExistsAsync(parentFd, name, label),
    async () => {
      throw new SafeRepositoryLockContentionError(label);
    },
    async () => undefined,
  );
  await choose(
    existsSync(target),
    async () => {
      await choose(
        await removeStaleLockAsync(parentFd, name, label),
        async () => undefined,
        async () => {
          throw new SafeRepositoryLockContentionError(label);
        },
      );
    },
    async () => undefined,
  );
  const guard = await requireReclaimGuardAsync(parentFd, name, label, 'admission');
  let ownedFd: number | undefined;

  const fd = await withReclaimedEntryCleanupAsync(
    async () => {
      let createdFd: number;

      try {
        createdFd = await openDescriptorAsync(
          target,
          fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
          0o600,
        );
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
          throw new SafeRepositoryLockContentionError(label, error);
        throw error;
      }

      ownedFd = createdFd;

      try {
        await publishOwnedLockPayloadAsync(createdFd, label);
      } catch (error) {
        ownedFd = undefined;
        throw error;
      }

      return createdFd;
    },
    async () => {
      let releaseError: unknown;
      let releaseOk = false;

      try {
        await releaseReclaimGuardAsync(guard, label);
        releaseOk = true;
      } catch (error) {
        releaseError = error;
      }

      if (releaseOk) return;

      if (ownedFd === undefined) throw releaseError;
      const fdToClose = ownedFd;
      let closedOk = false;
      let closeError: unknown;

      try {
        closeSync(fdToClose);
        closedOk = true;
      } catch (error) {
        closeError = error;
      }

      ownedFd = undefined;

      if (!closedOk)
        throw new AggregateError([releaseError, closeError], 'Lock guard release and descriptor close failed', {
          cause: releaseError,
        });
      throw releaseError;
    },
  );

  ownedFd = undefined;

  return { fd, parentFd, name };
}

function openExclusiveLock(root: string, target: string, label: string): OpenedExclusiveLock {
  const parent = openParent(root, safeRelative(root, target, label), label);
  const opened = { succeeded: false };

  return withReclaimedEntryCleanup(
    () => {
      const lockName = resourceLockName(parent.name);
      const lock = openExclusiveLockAt(parent.fd, lockName, label);
      opened.succeeded = true;

      return lock;
    },
    () =>
      choose(
        opened.succeeded,
        () => undefined,
        () => closeSync(parent.fd),
      ),
  );
}

/** Async mirror of openExclusiveLock: the lock lifecycle awaits through the G3 async twins; the critical-section key belongs to the caller (withExclusiveLockAsync owns the whole acquire-to-release span). */
async function openExclusiveLockAsync(root: string, target: string, label: string): Promise<OpenedExclusiveLock> {
  const parent = await openParentAsync(root, safeRelative(root, target, label), label);
  const opened = { succeeded: false };

  return withReclaimedEntryCleanupAsync(
    async () => {
      const lockName = resourceLockName(parent.name);
      const lock = await openExclusiveLockAtAsync(parent.fd, lockName, label);
      opened.succeeded = true;

      return lock;
    },
    () =>
      choose(
        opened.succeeded,
        () => undefined,
        () => closeSync(parent.fd),
      ),
  );
}

function resourceLockName(resourceName: string): string {
  // Leave 56 bytes for the longest reclaim-guard quarantine component.
  const sidecar = resourceName + '.lock';

  return Buffer.byteLength(sidecar, 'utf8') <= 199
    ? sidecar
    : '.vida-resource-lock-' + createHash('sha256').update(resourceName, 'utf8').digest('hex') + '.lock';
}

function releaseExclusiveLock(parentFd: number, name: string, fd: number): void {
  const guard = requireReclaimGuard(parentFd, name, 'exclusive lock release', 'release');

  return withReclaimedEntryCleanup(
    () => {
      const owner = fstatSync(fd, { bigint: true });
      let currentFd: number;

      try {
        currentFd = openSync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
        throw error;
      }

      withReclaimedEntryCleanup(
        () =>
          choose(
            all(
              sameFileIdentity(owner, fstatSync(currentFd, { bigint: true })),
              lockOwnerPid(currentFd) === process.pid,
            ),
            () => {
              moveAndRemovePinnedLock(
                parentFd,
                name,
                'exclusive lock release',
                owner,
                (_stats, ownerPid) => ownerPid === process.pid,
                true,
                currentFd,
              );
            },
            () => undefined,
          ),
        () => closeSync(currentFd),
      );
    },
    () => releaseReclaimGuard(guard, 'exclusive lock release'),
  );
}

/** Async mirror of releaseExclusiveLock: same release-phase guard, same owner-identity recheck before quarantine removal, same guard release in the outer cleanup; only the open, owner read and removal await. */
async function releaseExclusiveLockAsync(parentFd: number, name: string, fd: number): Promise<void> {
  const guard = await requireReclaimGuardAsync(parentFd, name, 'exclusive lock release', 'release');

  return withReclaimedEntryCleanupAsync(
    async () => {
      const owner = fstatSync(fd, { bigint: true });
      let currentFd: number;

      try {
        currentFd = await openDescriptorAsync(
          childPath(parentFd, name),
          fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
        );
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
        throw error;
      }

      const ownerMatches = all(
        sameFileIdentity(owner, fstatSync(currentFd, { bigint: true })),
        (await lockOwnerPidAsync(currentFd)) === process.pid,
      );

      await withReclaimedEntryCleanupAsync(
        async () =>
          choose(
            ownerMatches,
            async () => {
              await moveAndRemovePinnedLockAsync(
                parentFd,
                name,
                'exclusive lock release',
                owner,
                (_stats, ownerPid) => ownerPid === process.pid,
                true,
                currentFd,
              );
            },
            async () => undefined,
          ),
        () => closeSync(currentFd),
      );
    },
    () => releaseReclaimGuardAsync(guard, 'exclusive lock release'),
  );
}

function readBoundedBuffer(
  fd: number,
  label: string,
  limit = maxRepositoryReadBytes,
  positional = false,
  initialSize = boundedReadChunkBytes - 1,
): Buffer {
  // Size is an allocation hint only: continue to EOF to include growth and
  // retain the one-byte overflow probe after accepting exactly the bound.
  let buffer = Buffer.allocUnsafe(Math.min(boundedReadChunkBytes, limit + 1, Math.max(1, initialSize + 1)));
  const chunks: Buffer[] = [];
  let total = 0;
  let used = 0;

  while (true) {
    const bytesRead = readSync(fd, buffer, used, buffer.length - used, positional ? total : null);
    total += bytesRead;
    used += bytesRead;
    reject(exceedsBoundedByteBudget(total, limit), label + ' exceeds the bounded repository read size');

    if (bytesRead === 0) {
      if (used > 0) chunks.push(buffer.subarray(0, used));

      return Buffer.concat(chunks, total);
    }

    if (used === buffer.length) {
      chunks.push(buffer);
      buffer = Buffer.allocUnsafe(Math.min(boundedReadChunkBytes, limit - total + 1));
      used = 0;
    }
  }
}

// Await-safe fd lifecycle family (tsuka-async DESIGN §3.3-f2): async mirrors of the
// no-follow/bounded primitives. node:fs/promises exposes no read/write/fsync, so the
// async fd IO promisifies the standard node:fs callback API (Node-compatible; probe
// evidence D:\temp\tsuka-async-g2\probe-promisify.ts, Bun 1.5.0: read -> {bytesRead},
// write -> {bytesWritten}, fsync(file fd) OK, fsync(dir fd) EPERM on Windows).
// Neither return shape is assumed and an unknown shape denies (fail-closed).
// Open follows the same callback shape for descriptor correctness: fs.promises.open
// hands back a FileHandle whose GC finalizer closes the descriptor when the handle is
// collected (an error on Bun 1.5), racing any in-flight use of the raw fd. G3 Linux
// probe evidence D:\temp\tsuka-async-g3\probe-g3-serialization.ts: concurrent lock
// load produced EBADF closes and /proc/self/fd ENOENT under the handle form.
// Re-entrancy is a discipline rule, not guarded: an async custody entry point owns
// its withTargetCriticalSection key; the composed helpers below must never re-queue
// the same key, or they would wait on themselves forever.
const readAsync = promisify(readFdCallback);
const writeAsync = promisify(writeFdCallback);
const fsyncAsync = promisify(fsyncFdCallback);

/** Named IO-count union: the Node callback API resolves {bytesRead}/{bytesWritten} on both runtimes (probe-verified); any other shape denies (fail-closed). */
type DescriptorIoCount = { readonly bytesRead?: number } | { readonly bytesWritten?: number };

function asyncIoCount(result: DescriptorIoCount, label: string): number {
  if (isRecordValue(result) && 'bytesRead' in result && isNumberValue(result.bytesRead)) return result.bytesRead;

  if (isRecordValue(result) && 'bytesWritten' in result && isNumberValue(result.bytesWritten))
    return result.bytesWritten;

  fail(label + ' received an unreadable runtime IO result');
}

async function writeDescriptorAsync(fd: number, bytes: Buffer, label: string): Promise<void> {
  let offset = 0;

  while (offset < bytes.byteLength) {
    const written = asyncIoCount(
      await writeAsync(fd, bytes, offset, bytes.byteLength - offset, offset),
      label + ' write',
    );

    reject(written <= 0, label + ' write made no progress');
    offset += written;
  }
}

/** Exact async mirror of readBoundedBuffer: same allocation hint, same total > limit bound, same one-byte overflow probe, same positional semantics and 0=EOF termination. */
async function readBoundedBufferAsync(
  fd: number,
  label: string,
  limit = maxRepositoryReadBytes,
  positional = false,
  initialSize = boundedReadChunkBytes - 1,
): Promise<Buffer> {
  let buffer = Buffer.allocUnsafe(Math.min(boundedReadChunkBytes, limit + 1, Math.max(1, initialSize + 1)));
  const chunks: Buffer[] = [];
  let total = 0;
  let used = 0;

  while (true) {
    const bytesRead = asyncIoCount(
      await readAsync(fd, buffer, used, buffer.length - used, positional ? total : null),
      label,
    );

    total += bytesRead;
    used += bytesRead;
    reject(exceedsBoundedByteBudget(total, limit), label + ' exceeds the bounded repository read size');

    if (bytesRead === 0) {
      if (used > 0) chunks.push(buffer.subarray(0, used));

      return Buffer.concat(chunks, total);
    }

    if (used === buffer.length) {
      chunks.push(buffer);
      buffer = Buffer.allocUnsafe(Math.min(boundedReadChunkBytes, limit - total + 1));
      used = 0;
    }
  }
}

function digestPinnedFile(
  fd: number,
  before: BigIntStats,
  label: string,
  consume?: ConsumeCaptureChunk,
): VerifiedFileObservation {
  const size = Number(before.size);
  reject(before.size < 0n || !Number.isSafeInteger(size), label + ' file size is unsupported');
  const buffer = Buffer.allocUnsafe(boundedReadChunkBytes);
  const hash = createHash('sha256');
  let offset = 0;

  while (offset < size) {
    const count = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), null);
    reject(count === 0, label + ' ended before the observed file size');
    const chunk = buffer.subarray(0, count);
    hash.update(chunk);
    consume?.(chunk);
    offset += count;
  }

  reject(readSync(fd, buffer, 0, 1, null) !== 0, label + ' file grew during capture');

  return {
    size,
    sha256: hash.digest('hex'),
    version: [before.dev, before.ino, before.nlink, before.size, before.mtimeNs, before.ctimeNs].join('/'),
  };
}

function readExactPrefix(fd: number, label: string, length: number): Buffer {
  const prefix = Buffer.allocUnsafe(captureReadLimit(length));
  let offset = 0;

  while (offset < prefix.length) {
    const read = readSync(fd, prefix, offset, prefix.length - offset, null);
    reject(read === 0, label + ' prefix is shorter than requested');
    offset += read;
  }

  return prefix;
}

/** Async mirror of readExactPrefix: same exact prefix, same short-prefix denial. */
async function readExactPrefixAsync(fd: number, label: string, length: number): Promise<Buffer> {
  const prefix = Buffer.allocUnsafe(captureReadLimit(length));
  let offset = 0;

  while (offset < prefix.length) {
    const read = asyncIoCount(await readAsync(fd, prefix, offset, prefix.length - offset, null), label);
    reject(read === 0, label + ' prefix is shorter than requested');
    offset += read;
  }

  return prefix;
}

function readBoundedText(fd: number, label: string): string {
  return readBoundedBuffer(fd, label).toString('utf8');
}

/** Async mirror of readBoundedText: same bounded read, same UTF-8 decoding. */
async function readBoundedTextAsync(fd: number, label: string): Promise<string> {
  return (await readBoundedBufferAsync(fd, label)).toString('utf8');
}

function assertAncestorChain(root: string, label: string): void {
  const maxDepth = process.platform === 'win32' ? Number.POSITIVE_INFINITY : 64;
  let ancestor = path.dirname(path.resolve(root));

  for (let depth = 0; depth < maxDepth; depth += 1) {
    const stats = lstatSync(ancestor);

    if (stats.isSymbolicLink() || !stats.isDirectory()) fail(label + ' has an unsafe ancestor: ' + ancestor);
    const parent = path.dirname(ancestor);

    if (parent === ancestor) return;
    ancestor = parent;
  }
}

function safeRelative(root: string, target: string, label: string): string[] {
  reject(any(/[<>"|?*]/.test(root), /[<>"|?*]/.test(target)), label + ' contains Win32-forbidden filename characters');
  reject(any(/\p{Cc}/u.test(root), /\p{Cc}/u.test(target)), label + ' contains control characters');
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(resolvedRoot, target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  reject(
    any(!relative, relative === '..', relative.startsWith('..' + path.sep), path.isAbsolute(relative)),
    label + ' escapes repository root',
  );
  const segments = relative.split(path.sep);
  reject(
    segments.some((segment) =>
      any(
        !segment,
        segment === '.',
        segment === '..',
        segment.toLowerCase() === '.git',
        segment.includes('\\'),
        all(process.platform === 'win32', segment.includes(':')),
      ),
    ),
    label + ' contains an unsafe path segment',
  );

  return segments;
}

function regularFile(stats: BigIntStats, label: string): void {
  reject(any(!stats.isFile(), stats.nlink !== 1n), `${label} must be a regular single-link file`);
}

function boundedStatSize(stats: BigIntStats, limit: number, label: string): number {
  const maximum = BigInt(limit);
  reject(stats.size > maximum, label + ' exceeds the bounded repository read size');

  return Number(stats.size);
}

function directoryHandle(root: string, label: string): number {
  reject(!linuxHandleProvider(), `${label} requires a native directory-handle no-follow provider`);
  assertAncestorChain(root, label);
  const fd = openSync(root, fsConstants.O_RDONLY | directoryFlag | noFollow);

  try {
    reject(
      realpathSync(`/proc/self/fd/${fd}`) !== path.resolve(root),
      `${label} root identity changed during no-follow open`,
    );

    return fd;
  } finally {
    choose(
      realpathSync(`/proc/self/fd/${fd}`) !== path.resolve(root),
      () => closeSync(fd),
      () => undefined,
    );
  }
}

/** Raw-descriptor open for the async family: the handle wrapper is discarded; every close stays closeSync (bridge contract). */
/** Async mirror of openSync semantics: callback open returns the raw descriptor with no FileHandle, so no GC finalizer can close it mid-use; same flags and mode, same descriptor the sync surface holds. */
async function openDescriptorAsync(target: string, flags: number, mode?: number): Promise<number> {
  return new Promise((resolve, rejectDescriptor) => {
    const settled = (error: Error | null, fd: number) => (error ? rejectDescriptor(error) : resolve(fd));

    if (mode === undefined) openFdCallback(target, flags, settled);
    else openFdCallback(target, flags, mode, settled);
  });
}

/** Async mirror of directoryHandle: identical no-follow open and /proc/self/fd identity recheck; a mismatch still closes and fails (fail-closed unchanged). The ancestor-chain lstat walk stays sync: bounded stat syscalls are shared with the sync surface. */
async function directoryHandleAsync(root: string, label: string): Promise<number> {
  reject(!linuxHandleProvider(), `${label} requires a native directory-handle no-follow provider`);
  assertAncestorChain(root, label);
  const fd = await openDescriptorAsync(root, fsConstants.O_RDONLY | directoryFlag | noFollow);

  try {
    reject(
      (await realpathAsync(`/proc/self/fd/${fd}`)) !== path.resolve(root),
      `${label} root identity changed during no-follow open`,
    );

    return fd;
  } finally {
    choose(
      (await realpathAsync(`/proc/self/fd/${fd}`)) !== path.resolve(root),
      () => closeSync(fd),
      () => undefined,
    );
  }
}

function childPath(fd: number, segment: string): string {
  return `/proc/self/fd/${fd}/${segment}`;
}

function openParent(root: string, segments: readonly string[], label: string) {
  reject(segments.length < 1, `${label} target is empty`);

  const fd = walkDirectories(root, segments.slice(0, -1), label, (parentFd, segment) =>
    openSync(childPath(parentFd, segment), fsConstants.O_RDONLY | directoryFlag | noFollow),
  );

  return { fd, name: segments.at(-1)! };
}

/** Async mirror of openParent: same empty-target denial, same per-segment no-follow directory walk. */
async function openParentAsync(root: string, segments: readonly string[], label: string) {
  reject(segments.length < 1, `${label} target is empty`);

  const fd = await walkDirectoriesAsync(root, segments.slice(0, -1), label, (parentFd, segment) =>
    openDescriptorAsync(childPath(parentFd, segment), fsConstants.O_RDONLY | directoryFlag | noFollow),
  );

  return { fd, name: segments.at(-1)! };
}

function walkDirectories(
  root: string,
  segments: readonly string[],
  label: string,
  openNext: (parentFd: number, segment: string) => number,
): number {
  let currentFd = directoryHandle(root, label);

  try {
    for (const segment of segments) {
      let nextFd = -1;

      try {
        nextFd = openNext(currentFd, segment);
        closeSync(currentFd);
      } catch (error) {
        if (nextFd >= 0) closeSync(nextFd);
        throw error;
      }

      currentFd = nextFd;
    }

    const result = currentFd;
    currentFd = -1;

    return result;
  } finally {
    if (currentFd >= 0) closeSync(currentFd);
  }
}

/** Async mirror of walkDirectories: identical hand-off order (open next, close predecessor), identical failure closes and finally guard. */
async function walkDirectoriesAsync(
  root: string,
  segments: readonly string[],
  label: string,
  openNext: (parentFd: number, segment: string) => Promise<number>,
): Promise<number> {
  let currentFd = await directoryHandleAsync(root, label);

  try {
    for (const segment of segments) {
      let nextFd = -1;

      try {
        nextFd = await openNext(currentFd, segment);
        closeSync(currentFd);
      } catch (error) {
        if (nextFd >= 0) closeSync(nextFd);
        throw error;
      }

      currentFd = nextFd;
    }

    const result = currentFd;
    currentFd = -1;

    return result;
  } finally {
    if (currentFd >= 0) closeSync(currentFd);
  }
}

function openFile(
  root: string,
  segments: readonly string[],
  label: string,
  flags: number,
  mode: number,
  nonBlocking = false,
) {
  const parent = openParent(root, segments, label);
  const extra = Number(nonBlocking) * nonBlockingFlag;
  const opened = { fd: -1, parentFd: parent.fd };

  try {
    opened.fd = openSync(childPath(parent.fd, parent.name), flags | noFollow | extra, mode);

    return opened;
  } finally {
    choose(
      opened.fd < 0,
      () => closeSync(parent.fd),
      () => undefined,
    );
  }
}

/** Async mirror of openFile: same flags/extra composition, same parent-closure-on-failure discipline. */
async function openFileAsync(
  root: string,
  segments: readonly string[],
  label: string,
  flags: number,
  mode: number,
  nonBlocking = false,
) {
  const parent = await openParentAsync(root, segments, label);
  const extra = Number(nonBlocking) * nonBlockingFlag;
  const opened = { fd: -1, parentFd: parent.fd };

  try {
    opened.fd = await openDescriptorAsync(childPath(parent.fd, parent.name), flags | noFollow | extra, mode);

    return opened;
  } finally {
    choose(
      opened.fd < 0,
      () => closeSync(parent.fd),
      () => undefined,
    );
  }
}

type CaptureFileIdentity = Pick<BigIntStats, 'dev' | 'ino' | 'mode' | 'nlink' | 'size' | 'ctimeNs' | 'mtimeNs'>;

type CaptureDirectoryIdentity = Pick<BigIntStats, 'dev' | 'ino' | 'mode'>;

const captureFileFields = [
  'dev',
  'ino',
  'mode',
  'nlink',
  'size',
  'ctimeNs',
  'mtimeNs',
] as const satisfies readonly (keyof CaptureFileIdentity)[];

const captureDirectoryFields = ['dev', 'ino', 'mode'] as const satisfies readonly (keyof CaptureDirectoryIdentity)[];

function sameCaptureMetadata<Field extends keyof BigIntStats>(
  left: Pick<BigIntStats, Field>,
  right: Pick<BigIntStats, Field>,
  fields: readonly Field[],
): boolean {
  return fields.every((field) => left[field] === right[field]);
}

function observedFileIdentity(stats: BigIntStats, label: string): string {
  reject(!stats.isFile() || stats.isSymbolicLink(), label + ' must be a regular file');
  reject(
    !isBigIntValue(stats.dev) || !isBigIntValue(stats.ino) || !isBigIntValue(stats.birthtimeNs),
    label + ' identity is incomplete',
  );
  reject(
    stats.ino === 0n || (process.platform === 'win32' && stats.dev === 0n) || stats.birthtimeNs <= 0n,
    label + ' identity is unavailable',
  );

  return JSON.stringify({ birthtime_ns: String(stats.birthtimeNs), dev: String(stats.dev), ino: String(stats.ino) });
}

function assertObservedFileIdentity(expected: string, stats: BigIntStats, label: string): void {
  reject(observedFileIdentity(stats, label) !== expected, label + ' file identity changed');
}

function linuxObserveFileIdentity(root: string, target: string, label: string): string {
  assertFsSafeNativeCreateEnabled(label);
  assertLinuxNativeProviderCurrent(label);
  const segments = safeRelative(root, target, label);
  const beforeChain = captureDirectoryChain(root, segments.slice(0, -1), label);
  const parent = openParent(root, segments, label);
  let fd = -1;

  try {
    const parentStats = fstatSync(parent.fd, { bigint: true });
    assertCaptureIdle(parent.fd, parent.name, label);
    fd = openSync(childPath(parent.fd, parent.name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
    const identity = observedFileIdentity(fstatSync(fd, { bigint: true }), label);
    assertObservedFileIdentity(identity, lstatSync(childPath(parent.fd, parent.name), { bigint: true }), label);
    assertObservedFileIdentity(identity, fstatSync(fd, { bigint: true }), label);
    assertObservedFileIdentity(identity, lstatSync(childPath(parent.fd, parent.name), { bigint: true }), label);
    assertCaptureIdle(parent.fd, parent.name, label);
    const afterChain = captureDirectoryChain(root, segments.slice(0, -1), label);
    reject(
      beforeChain.length !== afterChain.length ||
        beforeChain.some((item, i) => !sameCaptureMetadata(item, afterChain[i]!, captureDirectoryFields)) ||
        !sameCaptureMetadata(parentStats, afterChain.at(-1)!, captureDirectoryFields),
      label + ' root or parent-chain identity changed',
    );
    assertFsSafeNativeCreateEnabled(label);
    assertLinuxNativeProviderCurrent(label);

    return identity;
  } finally {
    try {
      if (fd >= 0) closeSync(fd);
    } finally {
      closeSync(parent.fd);
    }
  }
}

function captureDirectoryChain(
  root: string,
  directories: readonly string[],
  label: string,
): CaptureDirectoryIdentity[] {
  const chain: CaptureDirectoryIdentity[] = [];
  let rootRecorded = false;

  const finalFd = walkDirectories(root, directories, label, (parentFd, segment) => {
    if (!rootRecorded) {
      const rootStat = fstatSync(parentFd, { bigint: true });
      reject(!rootStat.isDirectory(), label + ' root must be a directory');
      chain.push(rootStat);
      rootRecorded = true;
    }

    const childFd = openSync(childPath(parentFd, segment), fsConstants.O_RDONLY | directoryFlag | noFollow);

    try {
      const stats = fstatSync(childFd, { bigint: true });
      reject(!stats.isDirectory(), label + ' ancestor must be a directory');
      chain.push(stats);

      return childFd;
    } catch (error) {
      closeSync(childFd);
      throw error;
    }
  });

  try {
    if (!rootRecorded) {
      const rootStat = fstatSync(finalFd, { bigint: true });
      reject(!rootStat.isDirectory(), label + ' root must be a directory');
      chain.push(rootStat);
    }

    return chain;
  } finally {
    closeSync(finalFd);
  }
}

function assertCaptureIdle(parentFd: number, targetName: string, label: string): void {
  const lockName = linuxCasLockName(targetName);

  if (linuxFileExistsAtParent(parentFd, lockName))
    throw new SafeRepositoryLockContentionError(
      label,
      undefined,
      `safe repository access unavailable: ${label} has an active CAS writer`,
    );

  if (reclaimGuardStats(parentFd, lockName + '.reclaim', label) !== null)
    throw new SafeRepositoryLockContentionError(
      label,
      undefined,
      `safe repository access unavailable: ${label} CAS reclaim is active`,
    );
  rejectRetainedLockQuarantine(parentFd, lockName, label, 'admission');
  rejectLinuxOrphanBackups(parentFd, targetName, label);
}

function linuxCaptureVerifiedFile<T>(root: string, target: string, label: string, capture: PinnedCapture<T>): T {
  reject(!linuxHandleProvider(), label + ' requires a native directory-handle no-follow provider');
  const segments = safeRelative(root, target, label);
  const beforeChain = captureDirectoryChain(root, segments.slice(0, -1), label);
  const parent = openParent(root, segments, label);
  let fd = -1;

  try {
    const openedParent = fstatSync(parent.fd, { bigint: true });
    assertCaptureIdle(parent.fd, parent.name, label);
    fd = openSync(childPath(parent.fd, parent.name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
    const beforeFd = fstatSync(fd, { bigint: true });
    const beforePath = lstatSync(childPath(parent.fd, parent.name), { bigint: true });
    regularFile(beforeFd, label);
    regularFile(beforePath, label);
    reject(!sameCaptureMetadata(beforeFd, beforePath, captureFileFields), label + ' pathname changed before capture');
    const captured = capture.read(fd, beforeFd);
    const afterFd = fstatSync(fd, { bigint: true });
    const afterPath = lstatSync(childPath(parent.fd, parent.name), { bigint: true });
    regularFile(afterFd, label);
    regularFile(afterPath, label);
    reject(
      !sameCaptureMetadata(beforeFd, afterFd, captureFileFields) ||
        !sameCaptureMetadata(beforePath, afterPath, captureFileFields),
      label + ' changed during capture',
    );
    capture.accept?.(captured, afterFd);
    reject(!sameFileIdentity(afterFd, afterPath), label + ' pathname no longer names the captured file');
    assertCaptureIdle(parent.fd, parent.name, label);
    const afterChain = captureDirectoryChain(root, segments.slice(0, -1), label);
    reject(
      beforeChain.length !== afterChain.length ||
        beforeChain.some((item, i) => !sameCaptureMetadata(item, afterChain[i]!, captureDirectoryFields)) ||
        !sameCaptureMetadata(openedParent, afterChain.at(-1)!, captureDirectoryFields),
      label + ' root or parent-chain identity changed during capture',
    );

    return captured;
  } finally {
    try {
      if (fd >= 0) closeSync(fd);
    } finally {
      closeSync(parent.fd);
    }
  }
}

function linuxReadVerifiedCaptureBytes(
  root: string,
  target: string,
  label: string,
  limit = maxRepositoryReadBytes,
  prefixLength?: number,
): Buffer {
  const maximum = captureReadLimit(limit);

  return linuxCaptureVerifiedFile(root, target, label, {
    read: (fd, before) =>
      prefixLength === undefined
        ? readBoundedBuffer(fd, label, maximum, false, boundedStatSize(before, maximum, label))
        : readExactPrefix(fd, label, prefixLength),
    accept: (bytes, after) => {
      if (prefixLength === undefined) {
        reject(bytes.length !== Number(after.size), label + ' did not reach the exact file EOF');
      }
    },
  });
}

function readBytesUnlocked(root: string, target: string, label: string, limit = maxRepositoryReadBytes): Buffer {
  const parent = openParent(root, safeRelative(root, target, label), label);

  try {
    return readBytesAtParent(parent.fd, parent.name, label, { limit });
  } finally {
    closeSync(parent.fd);
  }
}

function readBytesAtParent(
  parentFd: number,
  name: string,
  label: string,
  options?: { limit?: number; allowMissing?: false },
): Buffer;
function readBytesAtParent(
  parentFd: number,
  name: string,
  label: string,
  options: { limit?: number; allowMissing: true },
): Buffer | null;
function readBytesAtParent(
  parentFd: number,
  name: string,
  label: string,
  { limit = maxRepositoryReadBytes, allowMissing = false }: { limit?: number; allowMissing?: boolean } = {},
): Buffer | null {
  let fd: number;

  try {
    fd = openSync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
  } catch (error) {
    if (allowMissing && errnoCode(error) === 'ENOENT') return null;
    throw error;
  }

  try {
    const stats = fstatSync(fd, { bigint: true });
    regularFile(stats, label);

    return readBoundedBuffer(fd, label, limit, false, boundedStatSize(stats, limit, label));
  } finally {
    closeSync(fd);
  }
}

/** Async mirror of readBytesAtParent: same no-follow/non-blocking open, same regular-file guard and bounded read; missing-with-allowMissing still yields null. */
function readBytesAtParentAsync(
  parentFd: number,
  name: string,
  label: string,
  options?: { limit?: number; allowMissing?: false },
): Promise<Buffer>;
function readBytesAtParentAsync(
  parentFd: number,
  name: string,
  label: string,
  options: { limit?: number; allowMissing: true },
): Promise<Buffer | null>;
async function readBytesAtParentAsync(
  parentFd: number,
  name: string,
  label: string,
  { limit = maxRepositoryReadBytes, allowMissing = false }: { limit?: number; allowMissing?: boolean } = {},
): Promise<Buffer | null> {
  let fd: number;

  try {
    fd = await openDescriptorAsync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
  } catch (error) {
    if (allowMissing && errnoCode(error) === 'ENOENT') return null;
    throw error;
  }

  try {
    const stats = fstatSync(fd, { bigint: true });
    regularFile(stats, label);

    return await readBoundedBufferAsync(fd, label, limit, false, boundedStatSize(stats, limit, label));
  } finally {
    closeSync(fd);
  }
}

/** Async mirror of readBytesUnlocked over the async parent walk and bounded read. */
async function readBytesUnlockedAsync(
  root: string,
  target: string,
  label: string,
  limit = maxRepositoryReadBytes,
): Promise<Buffer> {
  const parent = await openParentAsync(root, safeRelative(root, target, label), label);

  try {
    return await readBytesAtParentAsync(parent.fd, parent.name, label, { limit });
  } finally {
    closeSync(parent.fd);
  }
}

function linuxCasLockName(targetName: string): string {
  return resourceLockName('.' + targetName + '.cas');
}

function linuxCasSiblingStem(targetName: string): string {
  // Reserve UUID, suffix and the longest cleanup quarantine component.
  return Buffer.byteLength(targetName, 'utf8') <= 153
    ? targetName
    : 'vida-cas-' + createHash('sha256').update(targetName, 'utf8').digest('hex');
}

function linuxOrphanBackupNames(parentFd: number, targetName: string): string[] {
  const siblingStem = linuxCasSiblingStem(targetName);
  const candidates: Array<readonly [string, string]> = [[targetName, 'cas-old']];

  if (siblingStem !== targetName) candidates.push([siblingStem, 'cas-old-hashed']);

  const patterns = candidates.map(([stem, suffix]) => {
    const escaped = stem.replace(/[\^$.*+?()[\]{}|]/g, '\\$&');

    return new RegExp('^[.]' + escaped + '[.][0-9a-f-]{36}[.]' + suffix + '$');
  });

  return readdirSync(childPath(parentFd, '.')).filter((name) => patterns.some((pattern) => pattern.test(name)));
}

function rejectLinuxOrphanBackups(parentFd: number, targetName: string, label: string): void {
  reject(
    linuxOrphanBackupNames(parentFd, targetName).length > 0,
    label + ' is blocked by an unresolved private backup; target recovery is required',
  );
}

/** Async mirror of linuxOrphanBackupNames: the same candidate stems, escaping and private-backup regexes; only the directory listing awaits. */
async function linuxOrphanBackupNamesAsync(parentFd: number, targetName: string): Promise<string[]> {
  const siblingStem = linuxCasSiblingStem(targetName);
  const candidates: Array<readonly [string, string]> = [[targetName, 'cas-old']];

  if (siblingStem !== targetName) candidates.push([siblingStem, 'cas-old-hashed']);

  const patterns = candidates.map(([stem, suffix]) => {
    const escaped = stem.replace(/[\^$.*+?()[\]{}|]/g, '\\$&');

    return new RegExp('^[.]' + escaped + '[.][0-9a-f-]{36}[.]' + suffix + '$');
  });

  return (await readdirAsync(childPath(parentFd, '.'))).filter((name) =>
    patterns.some((pattern) => pattern.test(name)),
  );
}

/** Async mirror of rejectLinuxOrphanBackups: same deny-first admission before any create, same quarantine-blocked message; only the listing awaits. */
async function rejectLinuxOrphanBackupsAsync(parentFd: number, targetName: string, label: string): Promise<void> {
  reject(
    (await linuxOrphanBackupNamesAsync(parentFd, targetName)).length > 0,
    label + ' is blocked by an unresolved private backup; target recovery is required',
  );
}

type LinuxCasLock = {
  readonly parentFd: number;
  readonly name: string;
  readonly lockName: string;
  readonly lockFd: number;
};

function acquireLinuxCasLock(root: string, target: string, label: string): LinuxCasLock {
  const parent = openParent(root, safeRelative(root, target, label), label);
  const opened = { succeeded: false };

  return withReclaimedEntryCleanup(
    () => {
      const lockName = linuxCasLockName(parent.name);
      const lockFd = openExclusiveLockAt(parent.fd, lockName, label).fd;
      opened.succeeded = true;

      return { parentFd: parent.fd, name: parent.name, lockName, lockFd };
    },
    () =>
      choose(
        opened.succeeded,
        () => undefined,
        () => closeSync(parent.fd),
      ),
  );
}

/** Async mirror of acquireLinuxCasLock: the parent walk and the exclusive lock create await; the critical-section key belongs to the caller (withLinuxCasLocksAsync owns the acquire and release phases). */
async function acquireLinuxCasLockAsync(root: string, target: string, label: string): Promise<LinuxCasLock> {
  const parent = await openParentAsync(root, safeRelative(root, target, label), label);
  const opened = { succeeded: false };

  return withReclaimedEntryCleanupAsync(
    async () => {
      const lockName = linuxCasLockName(parent.name);
      const lockFd = (await openExclusiveLockAtAsync(parent.fd, lockName, label)).fd;
      opened.succeeded = true;

      return { parentFd: parent.fd, name: parent.name, lockName, lockFd };
    },
    () =>
      choose(
        opened.succeeded,
        () => undefined,
        () => closeSync(parent.fd),
      ),
  );
}

function releaseLinuxCasLock(lock: LinuxCasLock): void {
  finalizeOwnedLock(lock.parentFd, lock.lockName, lock.lockFd, []);
}

/** Async mirror of releaseLinuxCasLock: same finalize shape, only the release awaits. */
async function releaseLinuxCasLockAsync(lock: LinuxCasLock): Promise<void> {
  await finalizeOwnedLockAsync(lock.parentFd, lock.lockName, lock.lockFd, []);
}

function finalizeOwnedLock(parentFd: number, name: string, lockFd: number, failures: unknown[]): void {
  try {
    releaseExclusiveLock(parentFd, name, lockFd);
  } catch (error) {
    failures.push(error);
  }

  for (const fd of [lockFd, parentFd]) {
    try {
      closeSync(fd);
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) {
    throw new AggregateError(failures, 'Owned lock operation or cleanup failed', { cause: failures[0] });
  }
}

/** Async mirror of finalizeOwnedLock: same release attempt, same descriptor-closure collection and single/aggregate failure shapes; only the release awaits. */
async function finalizeOwnedLockAsync(
  parentFd: number,
  name: string,
  lockFd: number,
  failures: unknown[],
): Promise<void> {
  try {
    await releaseExclusiveLockAsync(parentFd, name, lockFd);
  } catch (error) {
    failures.push(error);
  }

  for (const fd of [lockFd, parentFd]) {
    try {
      closeSync(fd);
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) {
    throw new AggregateError(failures, 'Owned lock operation or cleanup failed', { cause: failures[0] });
  }
}

function withLinuxCasLocks<T>(
  root: string,
  targets: readonly { readonly target: string; readonly label: string }[],
  operation: (locks: readonly LinuxCasLock[]) => T,
): T {
  const ordered = targets
    .map((item) => ({ ...item, key: safeRelative(root, item.target, item.label).join('/') }))
    .sort((left, right) => left.key.localeCompare(right.key));

  const locks: LinuxCasLock[] = [];
  const lockKeys = new Set<string>();
  const failures: unknown[] = [];
  let result!: T;

  try {
    for (const item of ordered) {
      if (lockKeys.has(item.key)) continue;
      const lock = acquireLinuxCasLock(root, item.target, item.label);
      locks.push(lock);
      lockKeys.add(item.key);
      rejectLinuxOrphanBackups(lock.parentFd, lock.name, item.label);
    }

    result = operation(locks);
  } catch (error) {
    failures.push(error);
  }

  for (const lock of locks.reverse()) {
    try {
      releaseLinuxCasLock(lock);
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) {
    const primary = failures[0];
    const cleanup = failures[1];

    // The primary failure (for owned creation, the named unresolved effect
    // naming its target path) stays the top-level message; a CAS release
    // failure must not silently replace it. The cleanup failure is chained
    // as the aggregate cause and retained in the ordered errors list.
    throw new AggregateError(
      failures,
      primary instanceof Error
        ? primary.message
        : cleanup instanceof Error
          ? cleanup.message
          : 'Linux CAS lock cleanup failed',
      { cause: cleanup },
    );
  }

  return result;
}

/** Exact async mirror of withLinuxCasLocks: same sorted acquisition, deny-first ordering, release order and AggregateError shapes; each lock's acquire and release sequence runs in that lock's critical section while the operation itself awaits between sections (the O_EXCL'd lock file serializes holders across the gap). */
async function withLinuxCasLocksAsync<T>(
  root: string,
  targets: readonly { readonly target: string; readonly label: string }[],
  operation: (locks: readonly LinuxCasLock[]) => Promise<T>,
): Promise<T> {
  const ordered = targets
    .map((item) => {
      const segments = safeRelative(root, item.target, item.label);

      return { ...item, key: segments.join('/'), lockName: linuxCasLockName(segments.at(-1)!) };
    })
    .sort((left, right) => left.key.localeCompare(right.key));

  const locks: LinuxCasLock[] = [];
  const lockKeys = new Set<string>();
  const failures: unknown[] = [];
  let result!: T;

  try {
    for (const item of ordered) {
      if (lockKeys.has(item.key)) continue;

      // Lock-lifecycle critical section (DESIGN §3.1/§3.3-f1): the acquire sequence is one
      // FIFO section keyed on the provider, repository root and canonical lock name.
      // Re-entrancy discipline: acquireLinuxCasLockAsync and below must never re-queue it.
      const lock = await withTargetCriticalSection(`linux-proc-fd|${root}|${item.lockName}`, () =>
        acquireLinuxCasLockAsync(root, item.target, item.label),
      );

      locks.push(lock);
      lockKeys.add(item.key);
      // The orphan-backup admission scan awaits in the same documented gap as the sync
      // surface's post-acquire check: the O_EXCL'd lock file still serializes holders.
      await rejectLinuxOrphanBackupsAsync(lock.parentFd, lock.name, item.label);
    }

    result = await operation(locks);
  } catch (error) {
    failures.push(error);
  }

  for (const lock of locks.reverse()) {
    try {
      // The release sequence (release-phase guard, quarantine and guard removal) shares the
      // lock's section key; the operation above already finished, so no section is held across it.
      await withTargetCriticalSection(`linux-proc-fd|${root}|${lock.lockName}`, () => releaseLinuxCasLockAsync(lock));
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) {
    const primary = failures[0];
    const cleanup = failures[1];

    throw new AggregateError(
      failures,
      primary instanceof Error
        ? primary.message
        : cleanup instanceof Error
          ? cleanup.message
          : 'Linux CAS lock cleanup failed',
      { cause: cleanup },
    );
  }

  return result;
}

function readText(root: string, target: string, label: string): string {
  return readBytes(root, target, label).toString('utf8');
}

function readBytes(root: string, target: string, label: string): Buffer {
  return withLinuxCasLocks(root, [{ target, label }], (locks) => {
    // The single target is acquired before invoking the callback; acquisition failure never calls it.
    const lock = locks[0]!;

    return readBytesAtParent(lock.parentFd, lock.name, label);
  });
}

function linuxReadStableBytes(root: string, target: string, label: string): Buffer | null {
  let acquired = false;

  try {
    return withLinuxCasLocks(root, [{ target, label }], (locks) => {
      acquired = true;
      const lock = locks[0]!;
      const first = readBytesAtParent(lock.parentFd, lock.name, label, { allowMissing: true });

      if (first === null) {
        reject(linuxFileExistsAtParent(lock.parentFd, lock.name), 'scoped source appeared during snapshot');

        return null;
      }

      const second = readBytesAtParent(lock.parentFd, lock.name, label, { allowMissing: true });

      if (second === null) fail('scoped source disappeared during snapshot');
      reject(!first.equals(second), 'scoped source changed during snapshot');

      return first;
    });
  } catch (error) {
    // An absent parent cannot own a lock. Probe its safe chain twice, never translate a read failure.
    if (!acquired && error !== null && isObjectValue(error) && 'code' in error && error.code === 'ENOENT') {
      reject(
        linuxFileExists(root, target, label) || linuxFileExists(root, target, label),
        'scoped source appeared during snapshot',
      );

      return null;
    }

    throw error;
  }
}

function openOrCreateDirectoryAt(parentFd: number, segment: string): number {
  const target = childPath(parentFd, segment);

  try {
    return openSync(target, fsConstants.O_RDONLY | directoryFlag | noFollow);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error;

    try {
      mkdirSync(target, 0o700);
    } catch (mkdirError) {
      if (errnoCode(mkdirError) !== 'EEXIST') throw mkdirError;
    }

    fsyncSync(parentFd);

    return openSync(target, fsConstants.O_RDONLY | directoryFlag | noFollow);
  }
}

/** Async mirror of openOrCreateDirectoryAt: identical ENOENT-tolerant mkdir, parent fsync and reopen. */
async function openOrCreateDirectoryAtAsync(parentFd: number, segment: string): Promise<number> {
  const target = childPath(parentFd, segment);

  try {
    return await openDescriptorAsync(target, fsConstants.O_RDONLY | directoryFlag | noFollow);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error;

    try {
      await mkdirAsync(target, 0o700);
    } catch (mkdirError) {
      if (errnoCode(mkdirError) !== 'EEXIST') throw mkdirError;
    }

    await fsyncAsync(parentFd);

    return await openDescriptorAsync(target, fsConstants.O_RDONLY | directoryFlag | noFollow);
  }
}

function ensureDirectory(root: string, target: string, label: string): string {
  reject(!linuxHandleProvider(), label + ' requires a native directory-handle no-follow provider');
  const segments = safeRelative(root, target, label);
  const fd = walkDirectories(root, segments, label, openOrCreateDirectoryAt);
  closeSync(fd);

  return path.resolve(root, target);
}

// Directory-custody critical section (DESIGN §3.1): the whole no-follow
// mkdir/fsync/open walk is one section keyed on the provider, repository root and
// canonical target, so concurrent async custody converges instead of interleaving.
// Re-entrancy discipline: this entry point owns the key; walkDirectoriesAsync and
// openOrCreateDirectoryAtAsync must never re-queue it.
async function ensureDirectoryAsync(root: string, target: string, label: string): Promise<string> {
  reject(!linuxHandleProvider(), label + ' requires a native directory-handle no-follow provider');
  const segments = safeRelative(root, target, label);

  return withTargetCriticalSection(`linux-proc-fd|${root}|${segments.join('/')}`, async () => {
    const fd = await walkDirectoriesAsync(root, segments, label, openOrCreateDirectoryAtAsync);
    closeSync(fd);

    return path.resolve(root, target);
  });
}

function openDirectory(root: string, target: string, label: string): number {
  const segments = target === '.' ? [] : safeRelative(root, target, label);

  return walkDirectories(root, segments, label, (parentFd, segment) =>
    openSync(childPath(parentFd, segment), fsConstants.O_RDONLY | directoryFlag | noFollow),
  );
}

/** Async mirror of openDirectory: read-only no-follow walk; identity re-verification stays the guard, no queue (custody belongs to mutating entries). */
async function openDirectoryAsync(root: string, target: string, label: string): Promise<number> {
  const segments = target === '.' ? [] : safeRelative(root, target, label);

  return walkDirectoriesAsync(root, segments, label, (parentFd, segment) =>
    openDescriptorAsync(childPath(parentFd, segment), fsConstants.O_RDONLY | directoryFlag | noFollow),
  );
}

function linuxDirectoryIdentity(root: string, target: string, label: string): string {
  const fd = openDirectory(root, target, label);

  try {
    const stats = fstatSync(fd, { bigint: true });
    reject(any(!stats.isDirectory(), stats.isSymbolicLink()), `${label} must be a real directory`);

    return JSON.stringify({
      birthtime_ns: String(stats.birthtimeNs),
      dev: String(stats.dev),
      ino: String(stats.ino),
      mode: String(stats.mode),
    });
  } finally {
    closeSync(fd);
  }
}

/** Async root-identity mirror of linuxDirectoryIdentity: every async call site verifies the repository root '.', identical to the sync surface's root checks. */
async function linuxDirectoryIdentityAsync(root: string, label: string): Promise<string> {
  const fd = await openDirectoryAsync(root, '.', label);

  try {
    const stats = fstatSync(fd, { bigint: true });
    reject(any(!stats.isDirectory(), stats.isSymbolicLink()), `${label} must be a real directory`);

    return JSON.stringify({
      birthtime_ns: String(stats.birthtimeNs),
      dev: String(stats.dev),
      ino: String(stats.ino),
      mode: String(stats.mode),
    });
  } finally {
    closeSync(fd);
  }
}

function windowsDirectoryIdentity(root: string, target: string, label: string): string {
  const absolute = target === '.' ? root : fsSafeAbsolute(root, target, label);
  assertNoSymlinkParentsSync({
    rootDir: root,
    targetPath: absolute,
    allowMissing: false,
    requireDirectories: true,
    messagePrefix: label,
  });
  const stats = lstatSync(absolute, { bigint: true });
  reject(any(!stats.isDirectory(), stats.isSymbolicLink()), `${label} must be a real directory`);

  return JSON.stringify({
    birthtime_ns: String(stats.birthtimeNs),
    dev: String(stats.dev),
    ino: String(stats.ino),
    mode: String(stats.mode),
  });
}

function directoryIdentity(root: string, target: string, label: string): string {
  return choose(
    linuxHandleProvider(),
    () => linuxDirectoryIdentity(root, target, label),
    () => windowsDirectoryIdentity(root, target, label),
  );
}

function repositoryContentBytes(contents: string | Uint8Array, label: string): Buffer {
  reject(!isStringValue(contents) && !(contents instanceof Uint8Array), label + ' content type is invalid');

  return isStringValue(contents) ? Buffer.from(contents, 'utf8') : Buffer.from(contents);
}

function boundedContentBytes(contents: string | Uint8Array, label: string): Buffer {
  const bytes = repositoryContentBytes(contents, label);
  reject(
    bytes.length > maxRepositoryReadBytes,
    label + ' replacement content exceeds the bounded repository read size',
  );

  return bytes;
}

function writeExclusiveUnlocked(root: string, target: string, contents: string | Uint8Array, label: string): void {
  const bytes = boundedContentBytes(contents, label);

  const opened = openFile(
    root,
    safeRelative(root, target, label),
    label,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
    0o600,
  );

  try {
    writeFileSync(opened.fd, bytes);
    fsyncSync(opened.fd);
    fsyncSync(opened.parentFd);
  } finally {
    closeSync(opened.fd);
    closeSync(opened.parentFd);
  }
}

function writeExclusive(root: string, target: string, contents: string | Uint8Array, label: string): void {
  withLinuxCasLocks(root, [{ target, label }], () => writeExclusiveUnlocked(root, target, contents, label));
}

/** Async mirror of writeExclusiveUnlocked: same bounded content, same exclusive-create flags, same file+parent fsync order, same dual close. */
async function writeExclusiveUnlockedAsync(
  root: string,
  target: string,
  contents: string | Uint8Array,
  label: string,
): Promise<void> {
  const bytes = boundedContentBytes(contents, label);

  const opened = await openFileAsync(
    root,
    safeRelative(root, target, label),
    label,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
    0o600,
  );

  try {
    await writeDescriptorAsync(opened.fd, bytes, label);
    await fsyncAsync(opened.fd);
    await fsyncAsync(opened.parentFd);
  } finally {
    closeSync(opened.fd);
    closeSync(opened.parentFd);
  }
}

// Exclusive-create custody section (DESIGN §3.1): one FIFO section per target so
// concurrent async creates serialize instead of widening the in-process TOCTOU.
// The O_EXCL backstop still decides the winner — the queue never converts a denial
// into a retry (Rule 2): a late writer still meets EEXIST and denies. Re-entrancy
// discipline: withLinuxCasLocksAsync and below must never re-queue this key.
async function writeExclusiveEntryAsync(
  root: string,
  target: string,
  contents: string | Uint8Array,
  label: string,
): Promise<void> {
  return withTargetCriticalSection(`linux-proc-fd|${root}|${target}`, () =>
    withLinuxCasLocksAsync(root, [{ target, label }], async () =>
      writeExclusiveUnlockedAsync(root, target, contents, label),
    ),
  );
}

function writeExclusiveOwnedUnlocked(
  lock: LinuxCasLock,
  target: string,
  contents: string | Uint8Array,
  label: string,
  onCreated: (identity: string) => void,
): string {
  const bytes = boundedContentBytes(contents, label);
  // The creation parent is the lock's anchored parent: the write is bound to
  // the same directory the CAS lock was taken in, never a freshly reopened
  // pathname parent that could denote a replacement directory.
  const parentIdentity = ownedParentIdentity(fstatSync(lock.parentFd, { bigint: true }), label);
  let fd = -1;
  let identity: string | undefined;
  let primaryError: unknown;
  let hasPrimaryError = false;

  try {
    fd = openSync(
      childPath(lock.parentFd, lock.name),
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );

    let fileIdentity: string;

    try {
      // Identity is captured on the writer fd at exclusive-create time, before
      // any byte is written, so a mid-write failure still reports the object.
      fileIdentity = observedFileIdentity(fstatSync(fd, { bigint: true }), label);
    } catch (observationError) {
      linuxCleanupCreatedAfterObservationFailure(lock.parentFd, lock.name, fd, target, label, observationError);
      throw observationError;
    }

    identity = ownedCreatedIdentity(fileIdentity, parentIdentity);

    onCreated(identity);
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    fsyncSync(lock.parentFd);
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  }

  // Descriptor closure must not replace a primary failure: for a just-created
  // object that failure is the named unresolved effect naming its target
  // path, with the close failure chained as cause/suppressed in the ordered
  // aggregate instead.
  const cleanupFailures: unknown[] = [];

  if (fd >= 0) {
    try {
      closeSync(fd);
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  if (hasPrimaryError) {
    if (cleanupFailures.length === 0) throw primaryError;

    throw new AggregateError(
      [primaryError, ...cleanupFailures],
      primaryError instanceof Error
        ? primaryError.message
        : label + ' descriptor close failed after created-file failure',
      { cause: cleanupFailures[0] },
    );
  }

  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, label + ' descriptor close failed', { cause: cleanupFailures[0] });

  return identity!;
}

function writeExclusiveOwned(
  root: string,
  target: string,
  contents: string | Uint8Array,
  label: string,
  onCreated: (identity: string) => void,
): string {
  // Fail before creation when the ownership-bound removal capability is not
  // currently qualified; a created file must never lack its remover.
  assertLinuxNativeProviderCurrent(label);

  return withLinuxCasLocks(root, [{ target, label }], (locks) =>
    writeExclusiveOwnedUnlocked(locks[0]!, target, contents, label, onCreated),
  );
}

function ownedParentIdentity(stats: BigIntStats, label: string): string {
  reject(
    any(!stats.isDirectory(), stats.isSymbolicLink()),
    label + ' owned-file creation parent must be a real directory',
  );
  reject(
    any(
      !isBigIntValue(stats.dev),
      !isBigIntValue(stats.ino),
      !isBigIntValue(stats.birthtimeNs),
      stats.ino === 0n,
      process.platform === 'win32' && stats.dev === 0n,
      stats.birthtimeNs <= 0n,
    ),
    label + ' owned-file creation parent identity is unavailable',
  );

  return JSON.stringify({ birthtime_ns: String(stats.birthtimeNs), dev: String(stats.dev), ino: String(stats.ino) });
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- identity-record parser: this is the parser the rule asks for (isRecordValue + field checks at the boundary).
function parseStringIdentityRecord(value: unknown) {
  if (
    !isRecordValue(value) ||
    !isStringValue(value.birthtime_ns) ||
    !isStringValue(value.dev) ||
    !isStringValue(value.ino)
  )
    fail('owned-file identity is invalid');

  return { birthtime_ns: value.birthtime_ns, dev: value.dev, ino: value.ino };
}

function ownedCreatedIdentity(fileIdentity: string, parentIdentity: string): string {
  const fileValue: unknown = JSON.parse(fileIdentity);
  const parentValue: unknown = JSON.parse(parentIdentity);
  const file = parseStringIdentityRecord(fileValue);
  const parent = parseStringIdentityRecord(parentValue);

  return JSON.stringify({
    birthtime_ns: file.birthtime_ns,
    dev: file.dev,
    ino: file.ino,
    parent: { birthtime_ns: parent.birthtime_ns, dev: parent.dev, ino: parent.ino },
  });
}

type ParsedOwnedCreatedIdentity = {
  readonly fileIdentity: string;
  readonly parentIdentity: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly devText: string;
  readonly inoText: string;
};

function parseOwnedCreatedIdentity(identity: string, label: string): ParsedOwnedCreatedIdentity {
  let parsed: unknown;

  try {
    parsed = JSON.parse(identity);
  } catch {
    fail(label + ' owned-file identity is invalid');
  }

  if (!isRecordValue(parsed)) fail(label + ' owned-file identity is invalid');
  const record = parsed;
  const parentValue: unknown = record.parent;

  if (!isRecordValue(parentValue)) fail(label + ' owned-file identity is invalid');
  const parent = parentValue;

  if (
    !isStringValue(record.dev) ||
    !isStringValue(record.ino) ||
    !isStringValue(record.birthtime_ns) ||
    !/^-?\d+$/u.test(record.dev) ||
    !/^-?\d+$/u.test(record.ino) ||
    !isStringValue(parent.dev) ||
    !isStringValue(parent.ino) ||
    !isStringValue(parent.birthtime_ns) ||
    !/^-?\d+$/u.test(parent.dev) ||
    !/^-?\d+$/u.test(parent.ino)
  )
    fail(label + ' owned-file identity is invalid');

  const devText = record.dev;
  const inoText = record.ino;

  return {
    fileIdentity: JSON.stringify({ birthtime_ns: record.birthtime_ns, dev: devText, ino: inoText }),
    parentIdentity: JSON.stringify({
      birthtime_ns: parent.birthtime_ns,
      dev: parent.dev,
      ino: parent.ino,
    }),
    dev: BigInt(devText),
    ino: BigInt(inoText),
    devText,
    inoText,
  };
}

function ownedCreatedCleanupUnresolved(
  target: string,
  label: string,
  observationError: unknown,
  cleanupError: unknown,
): Error {
  return new Error(
    label +
      ' created file at ' +
      target +
      ' could not be identity-observed after exclusive create and contained cleanup did not verify removal; ' +
      'unresolved storage effect remains at: ' +
      target +
      '; reconcile that invocation-created path before retry; cleanup failure: ' +
      (cleanupError instanceof Error ? cleanupError.message : String(cleanupError)),
    { cause: observationError },
  );
}

function linuxCleanupCreatedAfterObservationFailure(
  parentFd: number,
  name: string,
  fd: number,
  target: string,
  label: string,
  observationError: unknown,
): void {
  try {
    const stats = fstatSync(fd, { bigint: true });

    reject(
      any(!stats.isFile(), stats.isSymbolicLink(), stats.nlink !== 1n),
      label + ' created file is unsafe for contained cleanup',
    );

    let entry: BigIntStats;

    try {
      entry = lstatSync(childPath(parentFd, name), { bigint: true });
    } catch (error) {
      // A missing basename before any removal by this helper proves nothing
      // about the bound object: the still-linked writer object may have been
      // moved away from the basename. Only a removal actually performed on
      // the identity-bound object below verifies cleanup, so this is
      // unverified and surfaces as the named unresolved effect.
      if (errnoCode(error) === 'ENOENT')
        fail(
          label +
            ' created file basename is absent under its creation parent before contained removal; bound object removal is unverified',
        );
      throw error;
    }

    reject(
      any(
        entry.dev !== stats.dev,
        entry.ino !== stats.ino,
        !entry.isFile(),
        entry.isSymbolicLink(),
        entry.nlink !== 1n,
      ),
      label + ' created file identity changed before contained cleanup',
    );
    reject(
      !moveAndRemovePinnedLock(
        parentFd,
        name,
        label,
        stats,
        (movedStats) => all(movedStats.isFile(), movedStats.nlink === 1n),
        false,
      ),
      label + ' contained cleanup removal did not verify',
    );

    // Absence is re-verified through the creation parent after the
    // identity-bound removal above actually performed the unlink.
    let stillPresent = false;

    try {
      lstatSync(childPath(parentFd, name), { bigint: true });
      stillPresent = true;
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT') throw error;
    }

    reject(stillPresent, label + ' contained cleanup removal did not verify absence under the creation parent');
  } catch (cleanupError) {
    throw ownedCreatedCleanupUnresolved(target, label, observationError, cleanupError);
  }
}

function assertOwnedFileHash(expectedHash: string | null, label: string): void {
  reject(
    expectedHash !== null && !/^[a-f0-9]{64}$/u.test(expectedHash),
    label + ' owned-file expected hash is invalid',
  );
}

function observedIdentityOrNull(fd: number, label: string): string | null {
  try {
    return observedFileIdentity(fstatSync(fd, { bigint: true }), label);
  } catch {
    return null;
  }
}

function linuxRemoveOwnedFile(
  root: string,
  target: string,
  identity: string,
  expectedHash: string | null,
  label: string,
): OwnedFileRemoval {
  assertOwnedFileHash(expectedHash, label);

  return withLinuxCasLocks(root, [{ target, label }], (locks) => {
    const lock = locks[0]!;
    const parsed = parseOwnedCreatedIdentity(identity, label);
    const currentParentIdentity = ownedParentIdentity(fstatSync(lock.parentFd, { bigint: true }), label);

    // Absence is only meaningful beneath the creation parent. A replaced
    // pathname parent is drift: surface it unresolved, never clean-absent,
    // even when the replacement directory holds no entry at this name.
    reject(
      currentParentIdentity !== parsed.parentIdentity,
      label +
        ' owned-file parent drift at ' +
        target +
        ': current parent identity ' +
        currentParentIdentity +
        ' differs from creation parent identity ' +
        parsed.parentIdentity +
        '; unresolved storage effect remains at: ' +
        target,
    );
    let fd = -1;

    try {
      try {
        fd = openSync(childPath(lock.parentFd, lock.name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return 'absent';
        throw error;
      }

      const stats = fstatSync(fd, { bigint: true });

      if (any(!stats.isFile(), stats.isSymbolicLink(), stats.nlink !== 1n)) return 'foreign';

      if (observedIdentityOrNull(fd, label) !== parsed.fileIdentity) return 'foreign';

      if (expectedHash !== null && rawHash(readBoundedBuffer(fd, label)) !== expectedHash) return 'foreign';

      // The pinned rename moves whatever entry currently names the file to a
      // unique quarantine name under the same anchored parent, re-verifies the
      // moved object's identity against `stats`, and only then unlinks it;
      // on mismatch it renames the entry back. A foreign replacement therefore
      // survives under its original name.
      const removed = moveAndRemovePinnedLock(
        lock.parentFd,
        lock.name,
        label,
        stats,
        (movedStats) => all(movedStats.isFile(), movedStats.nlink === 1n),
        false,
      );

      return removed ? 'removed' : 'foreign';
    } finally {
      if (fd >= 0) closeSync(fd);
    }
  });
}

function withExclusiveLock<T>(root: string, target: string, label: string, operation: () => T): T {
  const opened = openExclusiveLock(root, target, label);
  const failures: unknown[] = [];
  let result!: T;

  try {
    result = operation();
  } catch (error) {
    failures.push(error);
  }

  finalizeOwnedLock(opened.parentFd, opened.name, opened.fd, failures);

  return result;
}

async function withExclusiveLockAsync<T>(
  root: string,
  target: string,
  label: string,
  operation: () => Promise<T>,
): Promise<T> {
  // Lock-lifecycle critical section (DESIGN §3.1/§3.3-f1): the whole acquire -> operation ->
  // release span is one FIFO section keyed on the provider, repository root and canonical lock
  // name, so concurrent async holders converge instead of interleaving mid-sequence; the user
  // operation() awaits inside the section under Rule 1(a): no other in-process op can hold this
  // key. Re-entrancy discipline: this entry point owns the key; openExclusiveLockAtAsync,
  // releaseExclusiveLockAsync and the guard helpers must never re-queue it.
  const lockName = resourceLockName(safeRelative(root, target, label).at(-1)!);

  return withTargetCriticalSection(`linux-proc-fd|${root}|${lockName}`, async () => {
    const opened = await openExclusiveLockAsync(root, target, label);
    const failures: unknown[] = [];
    let result!: T;

    try {
      result = await operation();
    } catch (error) {
      failures.push(error);
    }

    await finalizeOwnedLockAsync(opened.parentFd, opened.name, opened.fd, failures);

    return result;
  });
}

function rawHash(value: string | Buffer): string {
  const bytes: Buffer = isStringValue(value) ? Buffer.from(value, 'utf8') : value;

  return createHash('sha256').update(bytes).digest('hex');
}

function writeCopiedChunk(fd: number, buffer: Buffer, bytes: number, position: number, label: string): void {
  let written = 0;

  while (written < bytes) {
    const count = writeSync(fd, buffer, written, bytes - written, position + written);
    reject(count <= 0, label + ' exclusive copy made no write progress');
    written += count;
  }
}

/** Async mirror of writeCopiedChunk: the same explicit-position partial-write loop, same byte count and same no-progress denial; only each write awaits. */
async function writeCopiedChunkAsync(
  fd: number,
  buffer: Buffer,
  bytes: number,
  position: number,
  label: string,
): Promise<void> {
  let written = 0;

  while (written < bytes) {
    const count = asyncIoCount(
      await writeAsync(fd, buffer, written, bytes - written, position + written),
      label + ' exclusive copy',
    );

    reject(count <= 0, label + ' exclusive copy made no write progress');
    written += count;
  }
}

function copyBoundedDescriptors(sourceFd: number, targetFd: number, label: string): void {
  let position = 0;
  const buffer = Buffer.allocUnsafe(boundedReadChunkBytes);

  while (true) {
    const bytes = readSync(
      sourceFd,
      buffer,
      0,
      Math.min(buffer.length, maxRepositoryReadBytes - position + 1),
      position,
    );

    reject(
      position + bytes > maxRepositoryReadBytes,
      label + ' exclusive copy exceeds the bounded repository read size',
    );

    if (bytes === 0) return;
    writeCopiedChunk(targetFd, buffer, bytes, position, label);
    position += bytes;
  }
}

/** Exact async mirror of copyBoundedDescriptors: the same chunk buffer, the same one-byte overflow probe read size, the same position + bytes bound denial and 0=EOF termination; only the bounded reads and chunk writes await. */
async function copyBoundedDescriptorsAsync(sourceFd: number, targetFd: number, label: string): Promise<void> {
  let position = 0;
  const buffer = Buffer.allocUnsafe(boundedReadChunkBytes);

  while (true) {
    const bytes = asyncIoCount(
      await readAsync(sourceFd, buffer, 0, Math.min(buffer.length, maxRepositoryReadBytes - position + 1), position),
      label,
    );

    reject(
      position + bytes > maxRepositoryReadBytes,
      label + ' exclusive copy exceeds the bounded repository read size',
    );

    if (bytes === 0) return;
    await writeCopiedChunkAsync(targetFd, buffer, bytes, position, label);
    position += bytes;
  }
}

function copyFileExclusiveAt(sourceFd: number, parentFd: number, name: string, label: string): number {
  const sourceStats = fstatSync(sourceFd, { bigint: true });
  regularFile(sourceStats, label + ' copy source');
  boundedStatSize(sourceStats, maxRepositoryReadBytes, label + ' copy source');

  const fd = openSync(
    childPath(parentFd, name),
    fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
    0o600,
  );

  const created = fstatSync(fd, { bigint: true });

  try {
    regularFile(created, label + ' copy target');
    copyBoundedDescriptors(sourceFd, fd, label);
    fsyncSync(fd);

    return fd;
  } catch (error) {
    try {
      moveAndRemovePinnedLock(
        parentFd,
        name,
        label + ' failed copy cleanup',
        created,
        (stats) => all(stats.isFile(), stats.nlink === 1n),
        false,
      );
    } finally {
      closeSync(fd);
    }

    throw error;
  }
}

/** Exact async mirror of copyFileExclusiveAt: the same bounded source stat gate, the same O_EXCL|no-follow 0o600 exclusive create, the same bounded copy then target fsync before the descriptor is returned, and the same quarantine cleanup before the close and rethrow on failure; only the copy, fsync and cleanup await. */
async function copyFileExclusiveAtAsync(
  sourceFd: number,
  parentFd: number,
  name: string,
  label: string,
): Promise<number> {
  const sourceStats = fstatSync(sourceFd, { bigint: true });
  regularFile(sourceStats, label + ' copy source');
  boundedStatSize(sourceStats, maxRepositoryReadBytes, label + ' copy source');

  const fd = await openDescriptorAsync(
    childPath(parentFd, name),
    fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
    0o600,
  );

  const created = fstatSync(fd, { bigint: true });

  try {
    regularFile(created, label + ' copy target');
    await copyBoundedDescriptorsAsync(sourceFd, fd, label);
    await fsyncAsync(fd);

    return fd;
  } catch (error) {
    try {
      await moveAndRemovePinnedLockAsync(
        parentFd,
        name,
        label + ' failed copy cleanup',
        created,
        (stats) => all(stats.isFile(), stats.nlink === 1n),
        false,
      );
    } finally {
      closeSync(fd);
    }

    throw error;
  }
}

function readableClonedFile(fd: number, parentFd: number, name: string, label: string): number {
  let opened = -1;

  try {
    const cloned = fstatSync(fd, { bigint: true });
    regularFile(cloned, label + ' clone target');
    fsyncSync(fd);
    opened = openSync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
    const current = fstatSync(opened, { bigint: true });
    regularFile(current, label + ' clone target');
    reject(!sameFileIdentity(cloned, current), label + ' clone target identity changed');

    return opened;
  } catch (error) {
    if (opened >= 0) closeSync(opened);
    throw error;
  } finally {
    closeSync(fd);
  }
}

/** Exact async mirror of readableClonedFile: the same clone-target regular-file gate, the fsync before the no-follow re-open, the identity recheck and the close discipline (clone closed, opened closed on failure); only the fsync and the re-open await. */
async function readableClonedFileAsync(fd: number, parentFd: number, name: string, label: string): Promise<number> {
  let opened = -1;

  try {
    const cloned = fstatSync(fd, { bigint: true });
    regularFile(cloned, label + ' clone target');
    await fsyncAsync(fd);
    opened = await openDescriptorAsync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
    const current = fstatSync(opened, { bigint: true });
    regularFile(current, label + ' clone target');
    reject(!sameFileIdentity(cloned, current), label + ' clone target identity changed');

    return opened;
  } catch (error) {
    if (opened >= 0) closeSync(opened);
    throw error;
  } finally {
    closeSync(fd);
  }
}

function cloneOrCopyExclusive(
  native: LinuxNativeBinding,
  sourceFd: number,
  parentFd: number,
  name: string,
  label: string,
): number {
  let clonedFd: number;

  try {
    clonedFd = native.cloneFileExclusive(sourceFd, parentFd, name);
  } catch (error) {
    // fs-safe treats reflink as optional acceleration; all copies retain exclusive descriptor-bound creation.
    const unavailable = ['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'];

    if (!unavailable.includes(errnoCode(error) ?? '')) throw error;

    return copyFileExclusiveAt(sourceFd, parentFd, name, label);
  }

  return readableClonedFile(clonedFd, parentFd, name, label);
}

/** Exact async mirror of cloneOrCopyExclusive: the same reflink-optional acceleration with the same unavailable-errno list and exclusive copy fallback, and the same readable clone on success. The native cloneFileExclusive stays a sync fast syscall (DESIGN §3.3: native renames/clones are not flagged); the caller owns the critical section, so the await points here are Rule 1(a)-legal. */
async function cloneOrCopyExclusiveAsync(
  native: LinuxNativeBinding,
  sourceFd: number,
  parentFd: number,
  name: string,
  label: string,
): Promise<number> {
  let clonedFd: number;

  try {
    clonedFd = native.cloneFileExclusive(sourceFd, parentFd, name);
  } catch (error) {
    // fs-safe treats reflink as optional acceleration; all copies retain exclusive descriptor-bound creation.
    const unavailable = ['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'];

    if (!unavailable.includes(errnoCode(error) ?? '')) throw error;

    return await copyFileExclusiveAtAsync(sourceFd, parentFd, name, label);
  }

  return await readableClonedFileAsync(clonedFd, parentFd, name, label);
}

function verifyLinuxTargetPath(
  parentFd: number,
  name: string,
  label: string,
  expectedHashes: readonly string[],
  expectedIdentity?: BigIntStats,
): void {
  const target = childPath(parentFd, name);
  const fd = openSync(target, fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

  try {
    const opened = fstatSync(fd, { bigint: true });
    const pathStats = lstatSync(target, { bigint: true });
    regularFile(opened, label + ' restored target');
    const contentHash = rawHash(readBoundedBuffer(fd, label));
    reject(
      any(
        !sameFileIdentity(opened, pathStats),
        expectedIdentity !== undefined && !sameFileIdentity(expectedIdentity, opened),
        !expectedHashes.includes(contentHash),
      ),
      label + ' restored target path or content changed before backup retirement',
    );
  } finally {
    closeSync(fd);
  }
}

function replaceAtomicLinux(root: string, target: string, expectedHash: string, contents: string, label: string): void {
  const native = linuxNativeBinding();

  if (!native) fail(label + ' requires the attested Linux descriptor-bound replacement primitive');
  const desiredBytes = boundedContentBytes(contents, label);
  const desiredHash = rawHash(desiredBytes);
  const parent = openParent(root, safeRelative(root, target, label), label);
  const name = parent.name;
  const lockName = linuxCasLockName(name);
  const siblingStem = linuxCasSiblingStem(name);
  const tempName = '.' + siblingStem + '.' + randomUUID() + '.tmp';
  const backupName = '.' + siblingStem + '.' + randomUUID() + (siblingStem === name ? '.cas-old' : '.cas-old-hashed');
  let tempFd = -1;
  let tempIdentity: BigIntStats | undefined;
  let backupIdentity: BigIntStats | undefined;
  let lockFd = -1;
  let operationFailed = false;
  let operationError: unknown;
  let recoveryError: unknown;

  try {
    lockFd = openExclusiveLockAt(parent.fd, lockName, label).fd;
    recoverLinuxOrphanBackup(native, parent.fd, name, expectedHash, desiredHash, label);
    const currentFd = openSync(childPath(parent.fd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
    const initialStats = fstatSync(currentFd, { bigint: true });

    try {
      const stats = initialStats;
      regularFile(stats, label);
      const initialSize = boundedStatSize(stats, maxRepositoryReadBytes, label);
      reject(
        rawHash(readBoundedBuffer(currentFd, label, maxRepositoryReadBytes, false, initialSize)) !== expectedHash,
        label + ' expected content hash is stale',
      );
      const backupFd = cloneOrCopyExclusive(native, currentFd, parent.fd, backupName, label);

      try {
        backupIdentity = fstatSync(backupFd, { bigint: true });
        regularFile(backupIdentity, label + ' private backup');
        reject(
          rawHash(readBoundedBuffer(backupFd, label)) !== expectedHash,
          label + ' private backup content differs from the expected original',
        );
      } finally {
        closeSync(backupFd);
      }

      fsyncSync(parent.fd);
    } finally {
      closeSync(currentFd);
    }

    tempFd = openSync(
      childPath(parent.fd, tempName),
      fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );
    tempIdentity = fstatSync(tempFd, { bigint: true });
    regularFile(tempIdentity, label + ' staged replacement');
    writeFileSync(tempFd, desiredBytes);
    fsyncSync(tempFd);
    reject(!tempIdentity, label + ' staged replacement identity is unavailable');
    verifyLinuxTargetPath(parent.fd, name, label, [expectedHash], initialStats);
    verifyLinuxTargetPath(parent.fd, tempName, label + ' staged replacement', [desiredHash], tempIdentity);
    native.renameReplace(parent.fd, tempName, parent.fd, name);
    closeSync(tempFd);
    tempFd = -1;
    fsyncSync(parent.fd);
    const afterFd = openSync(childPath(parent.fd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

    try {
      const afterStats = fstatSync(afterFd, { bigint: true });
      regularFile(afterStats, label);
      reject(!sameFileIdentity(tempIdentity, afterStats), label + ' post-commit identity or hash verification failed');
      reject(
        rawHash(readBoundedBuffer(afterFd, label)) !== desiredHash,
        label + ' post-commit identity or hash verification failed',
      );
    } finally {
      closeSync(afterFd);
    }

    reject(
      !backupIdentity ||
        !moveAndRemovePinnedLock(
          parent.fd,
          backupName,
          label + ' private backup cleanup',
          backupIdentity,
          (stats) => all(stats.isFile(), stats.nlink === 1n),
          false,
        ),
      label + ' private backup identity changed before cleanup',
    );
    fsyncSync(parent.fd);
  } catch (error) {
    operationFailed = true;
    operationError = error;
  } finally {
    let recoveryComplete = lockFd < 0;

    if (lockFd >= 0) {
      try {
        if (tempFd >= 0) {
          try {
            if (existsSync(childPath(parent.fd, tempName))) {
              reject(
                !tempIdentity ||
                  !moveAndRemovePinnedLock(
                    parent.fd,
                    tempName,
                    label + ' staged replacement recovery cleanup',
                    tempIdentity,
                    (stats) => all(stats.isFile(), stats.nlink === 1n),
                    false,
                  ),
                label + ' staged replacement identity is unknown or changed during recovery',
              );
            }
          } catch (error) {
            recoveryError = error;
          } finally {
            closeSync(tempFd);
            tempFd = -1;
          }
        }

        if (linuxOrphanBackupNames(parent.fd, name).length > 0) {
          try {
            recoverLinuxOrphanBackup(native, parent.fd, name, expectedHash, desiredHash, label);
          } catch (error) {
            recoveryError ??= error;
          }
        }

        recoveryComplete =
          recoveryError === undefined &&
          linuxOrphanBackupNames(parent.fd, name).length === 0 &&
          !existsSync(childPath(parent.fd, tempName));
      } catch (error) {
        recoveryError ??= error;
      } finally {
        try {
          if (recoveryComplete) releaseExclusiveLock(parent.fd, lockName, lockFd);
        } catch (error) {
          recoveryError ??= error;
        } finally {
          try {
            closeSync(lockFd);
          } finally {
            closeSync(parent.fd);
          }
        }
      }
    } else {
      closeSync(parent.fd);
    }
  }

  if (operationFailed && recoveryError !== undefined)
    throw new AggregateError(
      [operationError, recoveryError],
      recoveryError instanceof Error ? recoveryError.message : label + ' recovery failed',
      { cause: operationError },
    );

  if (operationFailed) throw operationError;

  if (recoveryError !== undefined) throw recoveryError;
}

/** Async mirror of verifyLinuxTargetPath: same no-follow re-open, identity/hash re-checks and close discipline; only the bounded read awaits. */
async function verifyLinuxTargetPathAsync(
  parentFd: number,
  name: string,
  label: string,
  expectedHashes: readonly string[],
  expectedIdentity?: BigIntStats,
): Promise<void> {
  const target = childPath(parentFd, name);
  const fd = await openDescriptorAsync(target, fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

  try {
    const opened = fstatSync(fd, { bigint: true });
    const pathStats = lstatSync(target, { bigint: true });
    regularFile(opened, label + ' restored target');
    const contentHash = rawHash(await readBoundedBufferAsync(fd, label));
    reject(
      any(
        !sameFileIdentity(opened, pathStats),
        expectedIdentity !== undefined && !sameFileIdentity(expectedIdentity, opened),
        !expectedHashes.includes(contentHash),
      ),
      label + ' restored target path or content changed before backup retirement',
    );
  } finally {
    closeSync(fd);
  }
}

/** Async mirror of recoverLinuxOrphanBackup: same ambiguity denials, same restore-then-retire order; the Result.fromThrowable ENOENT-tolerant probe becomes the identical try/catch (fail-closed unchanged). */
async function recoverLinuxOrphanBackupAsync(
  native: LinuxNativeBinding,
  parentFd: number,
  targetName: string,
  expectedHash: string,
  desiredHash: string,
  label: string,
): Promise<void> {
  let restoredTargetIdentity: BigIntStats | undefined;
  const names = await linuxOrphanBackupNamesAsync(parentFd, targetName);
  await choose(
    names.length === 0,
    async () => undefined,
    async () => {
      reject(names.length > 1, label + ' has multiple private backups and recovery is ambiguous');
      const backupName = names[0]!;

      const backupFd = await openDescriptorAsync(
        childPath(parentFd, backupName),
        fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
      );

      try {
        const backupIdentity = fstatSync(backupFd, { bigint: true });
        regularFile(backupIdentity, label + ' private backup');
        const backupSize = boundedStatSize(backupIdentity, maxRepositoryReadBytes, label + ' private backup');

        const checkFd = await openDescriptorAsync(
          childPath(parentFd, backupName),
          fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
        );

        try {
          reject(
            any(
              !sameFileIdentity(backupIdentity, fstatSync(checkFd, { bigint: true })),
              rawHash(await readBoundedBufferAsync(checkFd, label, maxRepositoryReadBytes, false, backupSize)) !==
                expectedHash,
            ),
            label + ' private backup content is not the expected original',
          );
        } finally {
          closeSync(checkFd);
        }

        let targetHash: string | null = null;

        try {
          const targetFd = await openDescriptorAsync(
            childPath(parentFd, targetName),
            fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
          );

          try {
            const targetStats = fstatSync(targetFd, { bigint: true });
            regularFile(targetStats, label);

            targetHash = rawHash(await readBoundedBufferAsync(targetFd, label));
          } finally {
            closeSync(targetFd);
          }
        } catch (error) {
          if (errnoCode(error) === 'ENOENT') targetHash = null;
          else throw error;
        }

        reject(
          all(targetHash !== null, targetHash !== expectedHash, targetHash !== desiredHash),
          label + ' orphan backup recovery is ambiguous; the target is not the expected or committed content',
        );
        await choose(
          targetHash === null,
          async () => {
            const restoredFd = await cloneOrCopyExclusiveAsync(native, backupFd, parentFd, targetName, label);

            try {
              await fsyncAsync(restoredFd);
              const restoredStats = fstatSync(restoredFd, { bigint: true });
              regularFile(restoredStats, label);
              reject(
                rawHash(await readBoundedBufferAsync(restoredFd, label)) !== expectedHash,
                label + ' orphan backup restore content verification failed',
              );
              restoredTargetIdentity = restoredStats;
              await fsyncAsync(parentFd);
            } finally {
              closeSync(restoredFd);
            }
          },
          async () => undefined,
        );

        const currentBackupFd = await openDescriptorAsync(
          childPath(parentFd, backupName),
          fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
        );

        try {
          reject(
            !sameFileIdentity(backupIdentity, fstatSync(currentBackupFd, { bigint: true })),
            label + ' private backup identity changed during recovery',
          );
          await verifyLinuxTargetPathAsync(
            parentFd,
            targetName,
            label,
            [expectedHash, desiredHash],
            restoredTargetIdentity,
          );
          reject(
            !(await moveAndRemovePinnedLockAsync(
              parentFd,
              backupName,
              label + ' private backup recovery cleanup',
              backupIdentity,
              (stats) => all(stats.isFile(), stats.nlink === 1n),
              false,
            )),
            label + ' private backup identity changed before recovery cleanup',
          );
          await fsyncAsync(parentFd);
        } finally {
          closeSync(currentBackupFd);
        }
      } finally {
        closeSync(backupFd);
      }
    },
  );
}

/** Async mirror of replaceAtomicLinux: same CAS lock, orphan-backup recovery, stage/verify/commit/verify order and recovery finally-block; all data IO, fsync and the lock lifecycle await. */
async function replaceAtomicLinuxAsync(
  root: string,
  target: string,
  expectedHash: string,
  contents: string,
  label: string,
): Promise<void> {
  const native = linuxNativeBinding();

  if (!native) fail(label + ' requires the attested Linux descriptor-bound replacement primitive');
  const desiredBytes = boundedContentBytes(contents, label);
  const desiredHash = rawHash(desiredBytes);
  const segments = safeRelative(root, target, label);

  // Lock-lifecycle critical section (DESIGN §3.1/§3.3-f1, family 3): the whole CAS lock
  // acquire -> stage/verify/commit -> recovery -> release span is one FIFO section keyed on
  // the provider, repository root and canonical .cas lock name, so the queue makes the lock
  // internal and in-process-complete. Re-entrancy discipline: this entry point owns the key;
  // the lock lifecycle helpers below must never re-queue it.
  return withTargetCriticalSection(`linux-proc-fd|${root}|${linuxCasLockName(segments.at(-1)!)}`, async () => {
    const parent = await openParentAsync(root, segments, label);
    const name = parent.name;
    const lockName = linuxCasLockName(name);
    const siblingStem = linuxCasSiblingStem(name);
    const tempName = '.' + siblingStem + '.' + randomUUID() + '.tmp';
    const backupName = '.' + siblingStem + '.' + randomUUID() + (siblingStem === name ? '.cas-old' : '.cas-old-hashed');
    let tempFd = -1;
    let tempIdentity: BigIntStats | undefined;
    let backupIdentity: BigIntStats | undefined;
    let lockFd = -1;
    let operationFailed = false;
    let operationError: unknown;
    let recoveryError: unknown;

    try {
      lockFd = (await openExclusiveLockAtAsync(parent.fd, lockName, label)).fd;
      await recoverLinuxOrphanBackupAsync(native, parent.fd, name, expectedHash, desiredHash, label);

      const currentFd = await openDescriptorAsync(
        childPath(parent.fd, name),
        fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
      );

      const initialStats = fstatSync(currentFd, { bigint: true });

      try {
        const stats = initialStats;
        regularFile(stats, label);
        const initialSize = boundedStatSize(stats, maxRepositoryReadBytes, label);
        reject(
          rawHash(await readBoundedBufferAsync(currentFd, label, maxRepositoryReadBytes, false, initialSize)) !==
            expectedHash,
          label + ' expected content hash is stale',
        );
        const backupFd = await cloneOrCopyExclusiveAsync(native, currentFd, parent.fd, backupName, label);

        try {
          backupIdentity = fstatSync(backupFd, { bigint: true });
          regularFile(backupIdentity, label + ' private backup');
          reject(
            rawHash(await readBoundedBufferAsync(backupFd, label)) !== expectedHash,
            label + ' private backup content differs from the expected original',
          );
        } finally {
          closeSync(backupFd);
        }

        await fsyncAsync(parent.fd);
      } finally {
        closeSync(currentFd);
      }

      tempFd = await openDescriptorAsync(
        childPath(parent.fd, tempName),
        fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
        0o600,
      );
      tempIdentity = fstatSync(tempFd, { bigint: true });
      regularFile(tempIdentity, label + ' staged replacement');
      await writeDescriptorAsync(tempFd, desiredBytes, label + ' staged replacement');
      await fsyncAsync(tempFd);
      reject(!tempIdentity, label + ' staged replacement identity is unavailable');
      await verifyLinuxTargetPathAsync(parent.fd, name, label, [expectedHash], initialStats);
      await verifyLinuxTargetPathAsync(parent.fd, tempName, label + ' staged replacement', [desiredHash], tempIdentity);
      native.renameReplace(parent.fd, tempName, parent.fd, name);
      closeSync(tempFd);
      tempFd = -1;
      await fsyncAsync(parent.fd);

      const afterFd = await openDescriptorAsync(
        childPath(parent.fd, name),
        fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
      );

      try {
        const afterStats = fstatSync(afterFd, { bigint: true });
        regularFile(afterStats, label);
        reject(
          !sameFileIdentity(tempIdentity, afterStats),
          label + ' post-commit identity or hash verification failed',
        );
        reject(
          rawHash(await readBoundedBufferAsync(afterFd, label)) !== desiredHash,
          label + ' post-commit identity or hash verification failed',
        );
      } finally {
        closeSync(afterFd);
      }

      reject(
        !backupIdentity ||
          !(await moveAndRemovePinnedLockAsync(
            parent.fd,
            backupName,
            label + ' private backup cleanup',
            backupIdentity,
            (stats) => all(stats.isFile(), stats.nlink === 1n),
            false,
          )),
        label + ' private backup identity changed before cleanup',
      );
      await fsyncAsync(parent.fd);
    } catch (error) {
      operationFailed = true;
      operationError = error;
    } finally {
      let recoveryComplete = lockFd < 0;

      if (lockFd >= 0) {
        try {
          if (tempFd >= 0) {
            try {
              if (existsSync(childPath(parent.fd, tempName))) {
                reject(
                  !tempIdentity ||
                    !(await moveAndRemovePinnedLockAsync(
                      parent.fd,
                      tempName,
                      label + ' staged replacement recovery cleanup',
                      tempIdentity,
                      (stats) => all(stats.isFile(), stats.nlink === 1n),
                      false,
                    )),
                  label + ' staged replacement identity is unknown or changed during recovery',
                );
              }
            } catch (error) {
              recoveryError = error;
            } finally {
              closeSync(tempFd);
              tempFd = -1;
            }
          }

          if ((await linuxOrphanBackupNamesAsync(parent.fd, name)).length > 0) {
            try {
              await recoverLinuxOrphanBackupAsync(native, parent.fd, name, expectedHash, desiredHash, label);
            } catch (error) {
              recoveryError ??= error;
            }
          }

          recoveryComplete =
            recoveryError === undefined &&
            (await linuxOrphanBackupNamesAsync(parent.fd, name)).length === 0 &&
            !existsSync(childPath(parent.fd, tempName));
        } catch (error) {
          recoveryError ??= error;
        } finally {
          try {
            if (recoveryComplete) await releaseExclusiveLockAsync(parent.fd, lockName, lockFd);
          } catch (error) {
            recoveryError ??= error;
          } finally {
            try {
              closeSync(lockFd);
            } finally {
              closeSync(parent.fd);
            }
          }
        }
      } else {
        closeSync(parent.fd);
      }
    }

    if (operationFailed && recoveryError !== undefined)
      throw new AggregateError(
        [operationError, recoveryError],
        recoveryError instanceof Error ? recoveryError.message : label + ' recovery failed',
        { cause: operationError },
      );

    if (operationFailed) throw operationError;

    if (recoveryError !== undefined) throw recoveryError;
  });
}

function recoverLinuxOrphanBackup(
  native: LinuxNativeBinding,
  parentFd: number,
  targetName: string,
  expectedHash: string,
  desiredHash: string,
  label: string,
): void {
  let restoredTargetIdentity: BigIntStats | undefined;
  const names = linuxOrphanBackupNames(parentFd, targetName);
  choose(
    names.length === 0,
    () => undefined,
    () => {
      reject(names.length > 1, label + ' has multiple private backups and recovery is ambiguous');
      const backupName = names[0]!;
      const backupFd = openSync(childPath(parentFd, backupName), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

      try {
        const backupIdentity = fstatSync(backupFd, { bigint: true });
        regularFile(backupIdentity, label + ' private backup');
        const backupSize = boundedStatSize(backupIdentity, maxRepositoryReadBytes, label + ' private backup');
        const checkFd = openSync(childPath(parentFd, backupName), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

        try {
          reject(
            any(
              !sameFileIdentity(backupIdentity, fstatSync(checkFd, { bigint: true })),
              rawHash(readBoundedBuffer(checkFd, label, maxRepositoryReadBytes, false, backupSize)) !== expectedHash,
            ),
            label + ' private backup content is not the expected original',
          );
        } finally {
          closeSync(checkFd);
        }

        const targetHash = Result.fromThrowable(
          () => {
            const targetFd = openSync(
              childPath(parentFd, targetName),
              fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
            );

            try {
              const targetStats = fstatSync(targetFd, { bigint: true });
              regularFile(targetStats, label);

              return rawHash(readBoundedBuffer(targetFd, label));
            } finally {
              closeSync(targetFd);
            }
          },
          (error) => error,
        )().match(
          (value) => value,
          (error) =>
            choose(
              errnoCode(error) === 'ENOENT',
              () => null,
              () => {
                throw error;
              },
            ),
        );

        reject(
          all(targetHash !== null, targetHash !== expectedHash, targetHash !== desiredHash),
          label + ' orphan backup recovery is ambiguous; the target is not the expected or committed content',
        );
        choose(
          targetHash === null,
          () => {
            const restoredFd = cloneOrCopyExclusive(native, backupFd, parentFd, targetName, label);

            try {
              fsyncSync(restoredFd);
              const restoredStats = fstatSync(restoredFd, { bigint: true });
              regularFile(restoredStats, label);
              reject(
                rawHash(readBoundedBuffer(restoredFd, label)) !== expectedHash,
                label + ' orphan backup restore content verification failed',
              );
              restoredTargetIdentity = restoredStats;
              fsyncSync(parentFd);
            } finally {
              closeSync(restoredFd);
            }
          },
          () => undefined,
        );

        const currentBackupFd = openSync(
          childPath(parentFd, backupName),
          fsConstants.O_RDONLY | noFollow | nonBlockingFlag,
        );

        try {
          reject(
            !sameFileIdentity(backupIdentity, fstatSync(currentBackupFd, { bigint: true })),
            label + ' private backup identity changed during recovery',
          );
          verifyLinuxTargetPath(parentFd, targetName, label, [expectedHash, desiredHash], restoredTargetIdentity);
          reject(
            !moveAndRemovePinnedLock(
              parentFd,
              backupName,
              label + ' private backup recovery cleanup',
              backupIdentity,
              (stats) => all(stats.isFile(), stats.nlink === 1n),
              false,
            ),
            label + ' private backup identity changed before recovery cleanup',
          );
          fsyncSync(parentFd);
        } finally {
          closeSync(currentBackupFd);
        }
      } finally {
        closeSync(backupFd);
      }
    },
  );
}

function fsSafeRelative(root: string, target: string, label: string): string {
  return safeRelative(root, target, label).join(path.sep);
}

function fsSafeAbsolute(root: string, target: string, label: string): string {
  return path.resolve(root, fsSafeRelative(root, target, label));
}

function fsSafeOpen(root: string, target: string, label: string, limit = maxRepositoryReadBytes) {
  const opened = openRootFileSync({
    absolutePath: fsSafeAbsolute(root, target, label),
    rootPath: root,
    boundaryLabel: label,
    maxBytes: limit,
    rejectHardlinks: true,
    rejectSymlinks: true,
    allowedType: 'file',
  });

  if (!opened.ok) fail(`${label} fs-safe boundary rejected the target (${opened.reason})`);

  return { fd: opened.fd, stat: opened.stat };
}

/** Async fs-safe bounded read: the fs-safe entry checks stay sync (bounded, non-blocking fast syscalls); only the bounded read awaits. */
async function fsSafeReadBytesAsync(
  root: string,
  target: string,
  label: string,
  limit = maxRepositoryReadBytes,
): Promise<Buffer> {
  const opened = fsSafeOpen(root, target, label, limit);

  try {
    return await readBoundedBufferAsync(opened.fd, label, limit);
  } finally {
    closeSync(opened.fd);
  }
}

function sameFsSafeCaptureMetadata(left: BigIntStats, right: BigIntStats): boolean {
  return (
    sameFileIdentity(left, right) &&
    left.mode === right.mode &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.ctimeNs === right.ctimeNs &&
    left.mtimeNs === right.mtimeNs
  );
}

function windowsCapturePinnedFile<T>(
  root: string,
  rootFd: number,
  relative: string,
  binding: WindowsNativeBinding,
  label: string,
  singleLink: boolean,
  capture: PinnedCapture<T>,
): T {
  const absolute = path.join(root, relative);

  const checkPath = () => {
    windowsCheckReadRoot(root, rootFd, label);
    assertNoSymlinkParentsSync({
      rootDir: root,
      targetPath: absolute,
      allowMissing: false,
      requireDirectories: false,
      messagePrefix: label,
    });
  };

  checkPath();
  let parentFd = rootFd;
  let fileFd: number | undefined;
  const parentRelative = path.dirname(relative);

  try {
    if (singleLink && parentRelative !== '.') {
      parentFd = binding.openBeneath(rootFd, parentRelative, windowsNativeOpenFlags(fsConstants.O_RDONLY)).fd;
      windowsCheckReadRoot(path.dirname(absolute), parentFd, label);
    }

    fileFd = binding.openBeneath(
      parentFd,
      parentFd === rootFd ? relative : path.basename(relative),
      windowsNativeOpenFlags(fsConstants.O_RDONLY),
    ).fd;
    const before = fstatSync(fileFd, { bigint: true });
    const byPath = lstatSync(absolute, { bigint: true });
    reject(
      !before.isFile() ||
        !byPath.isFile() ||
        byPath.isSymbolicLink() ||
        before.dev === 0n ||
        before.ino === 0n ||
        (singleLink && before.nlink !== 1n) ||
        !sameFsSafeCaptureMetadata(before, byPath) ||
        before.size < 0n,
      label + ' file is unsafe: ' + relative,
    );
    const captured = capture.read(fileFd, before);
    const after = fstatSync(fileFd, { bigint: true });
    checkPath();

    if (parentFd !== rootFd) windowsCheckReadRoot(path.dirname(absolute), parentFd, label);
    const afterPath = lstatSync(absolute, { bigint: true });
    reject(
      !after.isFile() ||
        !afterPath.isFile() ||
        afterPath.isSymbolicLink() ||
        !sameFsSafeCaptureMetadata(before, after) ||
        !sameFsSafeCaptureMetadata(before, afterPath),
      label + ' file changed: ' + relative,
    );
    capture.accept?.(captured, after);

    return captured;
  } finally {
    try {
      if (fileFd !== undefined) closeSync(fileFd);
    } finally {
      if (parentFd !== rootFd) closeSync(parentFd);
    }
  }
}

/** Async mirror of windowsCapturePinnedFile: identical checks, suspending read. */
async function windowsCapturePinnedFileAsync<T>(
  root: string,
  rootFd: number,
  relative: string,
  binding: WindowsNativeBinding,
  label: string,
  singleLink: boolean,
  capture: PinnedCaptureAsync<T>,
): Promise<T> {
  const absolute = path.join(root, relative);

  const checkPath = () => {
    windowsCheckReadRoot(root, rootFd, label);
    assertNoSymlinkParentsSync({
      rootDir: root,
      targetPath: absolute,
      allowMissing: false,
      requireDirectories: false,
      messagePrefix: label,
    });
  };

  checkPath();
  let parentFd = rootFd;
  let fileFd: number | undefined;
  const parentRelative = path.dirname(relative);

  try {
    if (singleLink && parentRelative !== '.') {
      parentFd = binding.openBeneath(rootFd, parentRelative, windowsNativeOpenFlags(fsConstants.O_RDONLY)).fd;
      windowsCheckReadRoot(path.dirname(absolute), parentFd, label);
    }

    fileFd = binding.openBeneath(
      parentFd,
      parentFd === rootFd ? relative : path.basename(relative),
      windowsNativeOpenFlags(fsConstants.O_RDONLY),
    ).fd;
    const before = fstatSync(fileFd, { bigint: true });
    const byPath = lstatSync(absolute, { bigint: true });
    reject(
      !before.isFile() ||
        !byPath.isFile() ||
        byPath.isSymbolicLink() ||
        before.dev === 0n ||
        before.ino === 0n ||
        (singleLink && before.nlink !== 1n) ||
        !sameFsSafeCaptureMetadata(before, byPath) ||
        before.size < 0n,
      label + ' file is unsafe: ' + relative,
    );
    const captured = await capture.read(fileFd, before);
    const after = fstatSync(fileFd, { bigint: true });
    checkPath();

    if (parentFd !== rootFd) windowsCheckReadRoot(path.dirname(absolute), parentFd, label);
    const afterPath = lstatSync(absolute, { bigint: true });
    reject(
      !after.isFile() ||
        !afterPath.isFile() ||
        afterPath.isSymbolicLink() ||
        !sameFsSafeCaptureMetadata(before, after) ||
        !sameFsSafeCaptureMetadata(before, afterPath),
      label + ' file changed: ' + relative,
    );
    capture.accept?.(captured, after);

    return captured;
  } finally {
    try {
      if (fileFd !== undefined) closeSync(fileFd);
    } finally {
      if (parentFd !== rootFd) closeSync(parentFd);
    }
  }
}

function windowsReadPinnedFile(
  root: string,
  rootFd: number,
  relative: string,
  binding: WindowsNativeBinding,
  label: string,
  limit: number,
  singleLink: boolean,
  prefixLength?: number,
): Buffer {
  return windowsCapturePinnedFile(root, rootFd, relative, binding, label, singleLink, {
    read: (fd, before) => {
      if (prefixLength !== undefined) return readExactPrefix(fd, label, prefixLength);
      reject(before.size > BigInt(limit), label + ' file is unsafe: ' + relative);

      return readBoundedBuffer(fd, label, limit, false, Number(before.size));
    },
    accept: (bytes, after) => {
      reject(
        BigInt(bytes.length) !== (prefixLength === undefined ? after.size : BigInt(prefixLength)),
        label + ' file changed: ' + relative,
      );
    },
  });
}

/** Async mirror of windowsReadPinnedFile: bounded reads suspend instead of blocking. */
function windowsReadPinnedFileAsync(
  root: string,
  rootFd: number,
  relative: string,
  binding: WindowsNativeBinding,
  label: string,
  limit: number,
  singleLink: boolean,
  prefixLength?: number,
): Promise<Buffer> {
  return windowsCapturePinnedFileAsync(root, rootFd, relative, binding, label, singleLink, {
    read: async (fd, before) => {
      if (prefixLength !== undefined) return readExactPrefixAsync(fd, label, prefixLength);
      reject(before.size > BigInt(limit), label + ' file is unsafe: ' + relative);

      return readBoundedBufferAsync(fd, label, limit, false, Number(before.size));
    },
    accept: (bytes, after) => {
      reject(
        BigInt(bytes.length) !== (prefixLength === undefined ? after.size : BigInt(prefixLength)),
        label + ' file changed: ' + relative,
      );
    },
  });
}

function withWindowsReadRoot<T>(
  root: string,
  target: string,
  label: string,
  use: (rootFd: number, relative: string, binding: WindowsNativeBinding) => T,
): T {
  const relative = safeRelative(root, target, label).join('/');
  const binding = firstUseWindowsBinding();

  if (!binding) fail(label + ' requires the live qualified Windows native provider');
  assertAncestorChain(root, label);
  const rootFd = windowsOpenRoot(root, label).fd;

  try {
    const result = use(rootFd, relative, binding);
    reject(firstUseWindowsBinding() !== binding, label + ' Windows native provider changed during read');

    return result;
  } finally {
    closeSync(rootFd);
  }
}

function windowsReadBytes(
  root: string,
  target: string,
  label: string,
  limit = maxRepositoryReadBytes,
  prefixLength?: number,
): Buffer {
  return withWindowsReadRoot(root, target, label, (fd, relative, binding) =>
    windowsReadPinnedFile(root, fd, relative, binding, label, limit, true, prefixLength),
  );
}

function withWindowsVerifiedCaptureReader<T>(root: string, use: (read: CaptureFile) => T): T {
  const label = 'verified capture sequence';
  const binding = firstUseWindowsBinding();

  if (!binding) fail(label + ' requires the live qualified Windows native provider');
  assertAncestorChain(root, label);
  const rootFd = windowsOpenRoot(root, label).fd;
  let active = true;

  try {
    const result = use((target, purpose, limit = maxRepositoryReadBytes) => {
      reject(!active || firstUseWindowsBinding() !== binding, purpose + ' verified capture is unavailable');
      const relative = safeRelative(root, target, purpose).join('/');
      const bytes = windowsReadPinnedFile(root, rootFd, relative, binding, purpose, captureReadLimit(limit), true);
      reject(firstUseWindowsBinding() !== binding, purpose + ' Windows native provider changed during read');

      return bytes;
    });

    windowsCheckReadRoot(root, rootFd, label);

    return result;
  } finally {
    active = false;
    closeSync(rootFd);
  }
}

function fsSafeAssertDirectory(root: string, target: string, label: string): void {
  const absolutePath = target === '.' ? root : fsSafeAbsolute(root, target, label);
  assertNoSymlinkParentsSync({
    rootDir: root,
    targetPath: absolutePath,
    allowMissing: false,
    requireDirectories: true,
    messagePrefix: label,
  });
  const stats = lstatSync(absolutePath);
  reject(any(!stats.isDirectory(), stats.isSymbolicLink()), `${label} must be a real directory`);
}

function windowsNativeOpenFlags(flags: number): number {
  const cloexecValue: unknown = Object.getOwnPropertyDescriptor(fsConstants, 'O_CLOEXEC')?.value;

  return flags | (isNumberValue(cloexecValue) ? cloexecValue : 0);
}

function windowsOpenRoot(root: string, label: string) {
  const opened = openRootFileSync({
    absolutePath: root,
    rootPath: root,
    boundaryLabel: label,
    rejectHardlinks: true,
    rejectSymlinks: true,
    allowedType: 'directory',
  });

  if (!opened.ok) fail(label + ' root boundary rejected: ' + opened.reason);

  return { fd: opened.fd, stat: opened.stat };
}

function windowsNativeRelative(root: string, target: string, label: string): string {
  return safeRelative(root, target, label).join('/');
}

function windowsOpenParent(root: string, target: string, label: string) {
  const segments = safeRelative(root, target, label);
  reject(segments.length < 1, label + ' target is empty');
  const rootHandle = windowsOpenRoot(root, label);
  let parentFd = rootHandle.fd;
  const parentRelative = segments.slice(0, -1).join('/');

  try {
    if (parentRelative.length > 0)
      parentFd = windowsNativeBinding()!.openBeneath(
        rootHandle.fd,
        parentRelative,
        windowsNativeOpenFlags(fsConstants.O_RDONLY),
      ).fd;

    return { rootFd: rootHandle.fd, parentFd, parentRelative, basename: segments.at(-1)! };
  } catch (error) {
    if (parentFd !== rootHandle.fd) closeSync(parentFd);
    closeSync(rootHandle.fd);
    throw error;
  }
}

function windowsCloseParent(opened: { readonly rootFd: number; readonly parentFd: number }): void {
  try {
    if (opened.parentFd !== opened.rootFd) closeSync(opened.parentFd);
  } finally {
    closeSync(opened.rootFd);
  }
}

const maxLargeFileBytes = 64 * 1024 * 1024;

function windowsLargeProvider(label: string): WindowsNativeBinding {
  assertFsSafeNativeCreateEnabled(label);
  const binding = loadWindowsNativeBinding();

  if (!binding || binding !== windowsNativeBinding())
    fail(label + ' requires the currently attested Windows native provider');

  return binding;
}

async function windowsLargeProviderAsync(label: string): Promise<WindowsNativeBinding> {
  assertFsSafeNativeCreateEnabled(label);
  const binding = await loadWindowsNativeBindingAsync();

  if (!binding || binding !== windowsNativeBinding())
    fail(label + ' requires the currently attested Windows native provider');

  return binding;
}

function windowsReadOnlyMetadataProvider(label: string): WindowsNativeBinding {
  assertFsSafeNativeCreateEnabled(label);
  const binding = firstUseWindowsBinding();

  if (!binding || binding !== windowsNativeBinding())
    fail(label + ' requires the live qualified Windows native provider');

  return binding;
}

function windowsLargeChain(root: string, target: string, label: string): readonly string[] {
  const segments = safeRelative(root, target, label);
  const directories: string[] = [];
  let cursor = path.resolve(root);

  while (true) {
    directories.push(cursor);
    const next = path.dirname(cursor);

    if (next === cursor) break;
    cursor = next;
  }

  cursor = path.resolve(root);

  for (const segment of segments.slice(0, -1)) {
    cursor = path.join(cursor, segment);
    directories.push(cursor);
  }

  return directories.map((directory) => {
    const stats = lstatSync(directory, { bigint: true });
    reject(
      !stats.isDirectory() || stats.isSymbolicLink() || stats.dev === 0n || stats.ino === 0n || stats.birthtimeNs <= 0n,
      label + ' directory identity unavailable',
    );

    return JSON.stringify([
      directory,
      String(stats.dev),
      String(stats.ino),
      String(stats.birthtimeNs),
      String(stats.mode),
    ]);
  });
}

function sameLargeChain(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

async function windowsDirectoryProviderAsync(label: string) {
  const binding = await windowsLargeProviderAsync(label);
  const descriptor = Object.getOwnPropertyDescriptor(binding, 'renameNoReplaceWithIdentity');
  const capturedRename = windowsDirectoryRename();

  if (!capturedRename || !descriptor || descriptor.value !== capturedRename)
    fail(label + ' requires the original qualified directory rename capability');

  return { binding, rename: capturedRename };
}

function windowsDirectoryStatIdentity(stats: BigIntStats, label: string): string {
  reject(
    !stats.isDirectory() || stats.isSymbolicLink() || stats.dev === 0n || stats.ino === 0n || stats.birthtimeNs <= 0n,
    label + ' directory identity unavailable',
  );

  return JSON.stringify({
    birthtime_ns: String(stats.birthtimeNs),
    dev: String(stats.dev),
    ino: String(stats.ino),
    mode: String(stats.mode),
  });
}

function windowsDirectoryEntry(root: string, target: string, label: string): string | null {
  const absolute = fsSafeAbsolute(root, target, label);

  try {
    lstatSync(absolute, { bigint: true });
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null;
    throw error;
  }

  return windowsDirectoryIdentity(root, target, label);
}

async function windowsMoveDirectoryNoReplace(
  root: string,
  source: string,
  target: string,
  expected: string,
  label: string,
): Promise<'moved' | 'already_moved'> {
  const provider = await windowsDirectoryProviderAsync(label);
  reject(!isStringValue(expected) || expected.length === 0, label + ' expected identity is invalid');
  const fromPath = windowsNativeRelative(root, source, label);
  const toPath = windowsNativeRelative(root, target, label);
  const fromFolded = fromPath.toLowerCase();
  const toFolded = toPath.toLowerCase();
  reject(
    !fromPath ||
      !toPath ||
      fromFolded === toFolded ||
      fromFolded.startsWith(toFolded + '/') ||
      toFolded.startsWith(fromFolded + '/'),
    label + ' source and target overlap',
  );
  let attempted = false;
  let completed = false;

  try {
    const sourceBefore = windowsDirectoryEntry(root, fromPath, label);
    const targetBefore = windowsDirectoryEntry(root, toPath, label);

    if (sourceBefore === null && targetBefore === expected) {
      const sourceChain = windowsLargeChain(root, fromPath, label);
      const targetChain = windowsLargeChain(root, toPath, label);
      const parent = windowsOpenParent(root, toPath, label);
      let recoveryFd: number | undefined;

      try {
        const rootStat = fstatSync(parent.rootFd, { bigint: true });
        const parentStat = fstatSync(parent.parentFd, { bigint: true });
        recoveryFd = provider.binding.openBeneath(
          parent.parentFd,
          parent.basename,
          windowsNativeOpenFlags(fsConstants.O_RDONLY),
        ).fd;
        const native = provider.binding.fstatIdentity(recoveryFd);
        reject(
          !native.isDirectory ||
            native.isSymbolicLink ||
            windowsDirectoryStatIdentity(fstatSync(recoveryFd, { bigint: true }), label) !== expected ||
            windowsDirectoryEntry(root, fromPath, label) !== null ||
            windowsDirectoryEntry(root, toPath, label) !== expected ||
            !sameLargeChain(sourceChain, windowsLargeChain(root, fromPath, label)) ||
            !sameLargeChain(targetChain, windowsLargeChain(root, toPath, label)) ||
            !sameFileIdentity(rootStat, lstatSync(root, { bigint: true })) ||
            !sameFileIdentity(
              parentStat,
              lstatSync(path.dirname(fsSafeAbsolute(root, toPath, label)), { bigint: true }),
            ),
          label + ' recovery changed',
        );
        await windowsDirectoryProviderAsync(label);

        return 'already_moved';
      } finally {
        try {
          if (recoveryFd !== undefined) closeSync(recoveryFd);
        } finally {
          windowsCloseParent(parent);
        }
      }
    }

    reject(sourceBefore !== expected || targetBefore !== null, label + ' source/target conflict');
    const fromChain = windowsLargeChain(root, fromPath, label);
    const toChain = windowsLargeChain(root, toPath, label);
    const from = windowsOpenParent(root, fromPath, label);
    let to: ReturnType<typeof windowsOpenParent> | undefined;
    let fd: number | undefined;
    let targetFd: number | undefined;

    try {
      to = windowsOpenParent(root, toPath, label);
      const fromRoot = fstatSync(from.rootFd, { bigint: true });
      const fromParent = fstatSync(from.parentFd, { bigint: true });
      const toRoot = fstatSync(to.rootFd, { bigint: true });
      const toParent = fstatSync(to.parentFd, { bigint: true });
      fd = provider.binding.openBeneath(from.parentFd, from.basename, windowsNativeOpenFlags(fsConstants.O_RDONLY)).fd;
      const stat = fstatSync(fd, { bigint: true });
      const native = provider.binding.fstatIdentity(fd);

      const check = (): void => {
        reject(
          !native.isDirectory ||
            native.isSymbolicLink ||
            windowsDirectoryStatIdentity(stat, label) !== expected ||
            windowsDirectoryStatIdentity(fstatSync(fd!, { bigint: true }), label) !== expected ||
            windowsDirectoryEntry(root, fromPath, label) !== expected ||
            !sameLargeChain(fromChain, windowsLargeChain(root, fromPath, label)) ||
            !sameLargeChain(toChain, windowsLargeChain(root, toPath, label)) ||
            !sameFileIdentity(fromRoot, fstatSync(from.rootFd, { bigint: true })) ||
            !sameFileIdentity(toRoot, fstatSync(to!.rootFd, { bigint: true })) ||
            !sameFileIdentity(fromParent, fstatSync(from.parentFd, { bigint: true })) ||
            !sameFileIdentity(toParent, fstatSync(to!.parentFd, { bigint: true })) ||
            !sameFileIdentity(fromRoot, lstatSync(root, { bigint: true })) ||
            !sameFileIdentity(toRoot, lstatSync(root, { bigint: true })) ||
            !sameFileIdentity(
              fromParent,
              lstatSync(path.dirname(fsSafeAbsolute(root, fromPath, label)), { bigint: true }),
            ) ||
            !sameFileIdentity(
              toParent,
              lstatSync(path.dirname(fsSafeAbsolute(root, toPath, label)), { bigint: true }),
            ) ||
            stat.dev !== toParent.dev ||
            windowsDirectoryEntry(root, toPath, label) !== null,
          label + ' directory or parent changed',
        );
      };

      check();
      const current = await windowsDirectoryProviderAsync(label);
      reject(current.binding !== provider.binding || current.rename !== provider.rename, label + ' provider changed');
      check();
      attempted = true;
      await Promise.resolve(
        provider.rename.call(
          provider.binding,
          from.parentFd,
          from.basename,
          to.parentFd,
          to.basename,
          stat.dev,
          stat.ino,
        ),
      );
      completed = true;
      await windowsDirectoryProviderAsync(label);
      targetFd = provider.binding.openBeneath(
        to.parentFd,
        to.basename,
        windowsNativeOpenFlags(fsConstants.O_RDONLY),
      ).fd;
      reject(
        !sameLargeChain(fromChain, windowsLargeChain(root, fromPath, label)) ||
          !sameLargeChain(toChain, windowsLargeChain(root, toPath, label)) ||
          !sameFileIdentity(fromParent, fstatSync(from.parentFd, { bigint: true })) ||
          !sameFileIdentity(toParent, fstatSync(to.parentFd, { bigint: true })) ||
          !sameFileIdentity(fromRoot, fstatSync(from.rootFd, { bigint: true })) ||
          !sameFileIdentity(toRoot, fstatSync(to.rootFd, { bigint: true })) ||
          windowsDirectoryEntry(root, fromPath, label) !== null ||
          windowsDirectoryEntry(root, toPath, label) !== expected ||
          windowsDirectoryStatIdentity(fstatSync(targetFd, { bigint: true }), label) !== expected ||
          windowsDirectoryStatIdentity(fstatSync(fd, { bigint: true }), label) !== expected,
        label + ' post-move proof failed',
      );
      await windowsDirectoryProviderAsync(label);

      return 'moved';
    } finally {
      try {
        if (targetFd !== undefined) closeSync(targetFd);
      } finally {
        try {
          if (fd !== undefined) closeSync(fd);
        } finally {
          try {
            if (to) windowsCloseParent(to);
          } finally {
            windowsCloseParent(from);
          }
        }
      }
    }
  } catch (error) {
    if (!attempted) {
      try {
        await windowsDirectoryProviderAsync(label);
        const fromChain = windowsLargeChain(root, fromPath, label);
        const toChain = windowsLargeChain(root, toPath, label);

        if (
          windowsDirectoryEntry(root, fromPath, label) === expected &&
          windowsDirectoryEntry(root, toPath, label) === null &&
          sameLargeChain(fromChain, windowsLargeChain(root, fromPath, label)) &&
          sameLargeChain(toChain, windowsLargeChain(root, toPath, label)) &&
          windowsDirectoryEntry(root, fromPath, label) === expected &&
          windowsDirectoryEntry(root, toPath, label) === null
        )
          throw new SafeRepositoryMoveError(
            'SAFE_REPOSITORY_MOVE_NOT_APPLIED',
            label + ' rename was not issued; revalidate before retry',
            { cause: error },
          );
      } catch (probeError) {
        if (probeError instanceof SafeRepositoryMoveError && probeError.code === 'SAFE_REPOSITORY_MOVE_NOT_APPLIED')
          throw probeError;
      }
    }

    throw new SafeRepositoryMoveError(
      'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
      label + (attempted || completed ? ' move requires reconciliation' : ' state requires reconciliation'),
      { cause: error },
    );
  }
}

async function windowsWithLargeFile<T>(
  root: string,
  target: string,
  label: string,
  use: (
    observation: LargeFileObservation,
    parent: ReturnType<typeof windowsOpenParent>,
    fd: number,
    stats: BigIntStats,
    chain: readonly string[],
  ) => T | Promise<T>,
  provider: (label: string) => WindowsNativeBinding | Promise<WindowsNativeBinding> = windowsLargeProviderAsync,
): Promise<T> {
  // tsuka-async G6: the provider always resolves through the async gate (an attested
  // state settles without recomputation); sync reads stay off async-reachable paths.
  const binding = await provider(label);
  const absolute = fsSafeAbsolute(root, target, label);
  const chain = windowsLargeChain(root, target, label);
  const parent = windowsOpenParent(root, target, label);
  let fd: number | undefined;

  try {
    const rootStats = fstatSync(parent.rootFd, { bigint: true });
    const parentStats = fstatSync(parent.parentFd, { bigint: true });
    reject(
      !sameFileIdentity(rootStats, lstatSync(root, { bigint: true })) ||
        !sameFileIdentity(parentStats, lstatSync(path.dirname(absolute), { bigint: true })),
      label + ' opened directory changed',
    );
    fd = binding.openBeneath(parent.parentFd, parent.basename, windowsNativeOpenFlags(fsConstants.O_RDONLY)).fd;
    const before = fstatSync(fd, { bigint: true });
    const pathBefore = lstatSync(absolute, { bigint: true });
    regularFile(before, label);
    regularFile(pathBefore, label);
    const identity = observedFileIdentity(before, label);
    reject(before.size < 0n || before.size > BigInt(maxLargeFileBytes), label + ' exceeds large-file limit');
    reject(
      !sameCaptureMetadata(before, pathBefore, captureFileFields) ||
        observedFileIdentity(pathBefore, label) !== identity,
      label + ' pathname changed before hashing',
    );
    const native = binding.fstatIdentity(fd);
    reject(
      !native.isFile || native.isSymbolicLink || native.nlink !== 1 || native.size !== Number(before.size),
      label + ' native file metadata mismatch',
    );
    const digest = await binding.sha256File(fd, maxLargeFileBytes, undefined, true);
    reject((await provider(label)) !== binding, label + ' provider changed during hashing');
    const after = fstatSync(fd, { bigint: true });
    const pathAfter = lstatSync(absolute, { bigint: true });
    regularFile(after, label);
    regularFile(pathAfter, label);
    reject(
      !sameCaptureMetadata(before, after, captureFileFields) ||
        !sameCaptureMetadata(before, pathAfter, captureFileFields) ||
        observedFileIdentity(after, label) !== identity ||
        observedFileIdentity(pathAfter, label) !== identity ||
        digest.bytes !== Number(before.size) ||
        !/^[a-f0-9]{64}$/u.test(digest.digest),
      label + ' changed during hashing or failed exact EOF',
    );
    reject(
      !sameLargeChain(chain, windowsLargeChain(root, target, label)) ||
        !sameFileIdentity(rootStats, fstatSync(parent.rootFd, { bigint: true })) ||
        !sameFileIdentity(parentStats, fstatSync(parent.parentFd, { bigint: true })) ||
        !sameFileIdentity(rootStats, lstatSync(root, { bigint: true })) ||
        !sameFileIdentity(parentStats, lstatSync(path.dirname(absolute), { bigint: true })),
      label + ' directory changed during hashing',
    );

    const observed = await use(
      { identity, size: Number(before.size), sha256: digest.digest },
      parent,
      fd,
      before,
      chain,
    );

    return observed;
  } finally {
    try {
      if (fd !== undefined) closeSync(fd);
    } finally {
      windowsCloseParent(parent);
    }
  }
}

function sameLargeObservation(actual: LargeFileObservation, expected: LargeFileObservation): boolean {
  return actual.identity === expected.identity && actual.size === expected.size && actual.sha256 === expected.sha256;
}

async function windowsMoveLargeFileNoReplace(
  root: string,
  source: string,
  target: string,
  expected: LargeFileObservation,
  label: string,
): Promise<'moved' | 'already_moved'> {
  // tsuka-async G6: the caller tuple is snapshotted before any suspension, so caller
  // mutation after the call cannot widen the guarded window. The provider pre-check
  // only attests through the async path when unattested (an attested state settles
  // without recomputation); the guarded section re-verifies per use.
  if (!fsSafePackageAttested()) await windowsLargeProviderAsync(label);

  if (!expected) fail(label + ' invalid expected observation');
  const { identity, size, sha256 } = expected;
  reject(
    !isStringValue(identity) ||
      !identity ||
      !isNumberValue(size) ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > maxLargeFileBytes ||
      !isStringValue(sha256) ||
      !/^[a-f0-9]{64}$/u.test(sha256),
    label + ' invalid expected observation',
  );
  const snapshot: LargeFileObservation = { identity, size, sha256 };
  const fromPath = windowsNativeRelative(root, source, label);
  const toPath = windowsNativeRelative(root, target, label);
  reject(fromPath.toLowerCase() === toPath.toLowerCase(), label + ' source and target must differ');
  let effectAttempted = false;
  let effectCompleted = false;

  try {
    const fromExists = fsSafeFileExists(root, fromPath, label);
    const toExists = fsSafeFileExists(root, toPath, label);

    if (!fromExists && toExists) {
      const result = await windowsWithLargeFile(root, toPath, label, (observation) => observation);
      reject(
        !sameLargeObservation(result, snapshot) || fsSafeFileExists(root, fromPath, label),
        label + ' recovery identity conflict',
      );
      await windowsLargeProviderAsync(label);

      return 'already_moved';
    }

    reject(!fromExists || toExists, label + ' source/target state is conflicting');
    await windowsWithLargeFile(root, fromPath, label, async (observation, from, fd, before, chain) => {
      reject(!sameLargeObservation(observation, snapshot), label + ' source observation differs');
      const toChain = windowsLargeChain(root, toPath, label);
      const to = windowsOpenParent(root, toPath, label);

      try {
        const targetParent = fstatSync(to.parentFd, { bigint: true });
        const targetRoot = fstatSync(to.rootFd, { bigint: true });
        const absolute = fsSafeAbsolute(root, fromPath, label);
        reject(
          !sameCaptureMetadata(before, fstatSync(fd, { bigint: true }), captureFileFields) ||
            !sameCaptureMetadata(before, lstatSync(absolute, { bigint: true }), captureFileFields) ||
            !sameLargeChain(chain, windowsLargeChain(root, fromPath, label)) ||
            !sameLargeChain(toChain, windowsLargeChain(root, toPath, label)) ||
            !sameFileIdentity(targetRoot, lstatSync(root, { bigint: true })) ||
            !sameFileIdentity(
              targetParent,
              lstatSync(path.dirname(fsSafeAbsolute(root, toPath, label)), { bigint: true }),
            ) ||
            fsSafeFileExists(root, toPath, label),
          label + ' source or destination changed before rename',
        );
        const binding = await windowsLargeProviderAsync(label);
        effectAttempted = true;
        binding.renameNoReplace(from.parentFd, from.basename, to.parentFd, to.basename);
        effectCompleted = true;
      } finally {
        windowsCloseParent(to);
      }
    });
    const after = await windowsWithLargeFile(root, toPath, label, (observation) => observation);
    reject(
      !sameLargeObservation(after, snapshot) || fsSafeFileExists(root, fromPath, label),
      label + ' post-move verification failed',
    );
    await windowsLargeProviderAsync(label);

    return 'moved';
  } catch (error) {
    try {
      if (!effectCompleted && !fsSafeFileExists(root, toPath, label) && fsSafeFileExists(root, fromPath, label)) {
        const current = await windowsWithLargeFile(root, fromPath, label, (observation) => observation);

        if (sameLargeObservation(current, snapshot) && !fsSafeFileExists(root, toPath, label)) {
          await windowsLargeProviderAsync(label);
          throw new SafeRepositoryMoveError(
            'SAFE_REPOSITORY_MOVE_NOT_APPLIED',
            label + ' move did not occur; revalidate before retry',
            { cause: error },
          );
        }
      }
    } catch (probeError) {
      if (probeError instanceof SafeRepositoryMoveError && probeError.code === 'SAFE_REPOSITORY_MOVE_NOT_APPLIED')
        throw probeError;
    }

    throw new SafeRepositoryMoveError(
      'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
      label +
        (effectAttempted ? ' move effect requires reconciliation' : ' source/target state requires reconciliation'),
      { cause: error },
    );
  }
}

function windowsObserveFileIdentity(
  root: string,
  target: string,
  label: string,
  provider: (label: string) => WindowsNativeBinding = windowsLargeProvider,
): string {
  const binding = provider(label);
  const absolute = fsSafeAbsolute(root, target, label);

  const checkParents = () => {
    assertAncestorChain(root, label);
    assertNoSymlinkParentsSync({
      rootDir: root,
      targetPath: absolute,
      allowMissing: false,
      requireDirectories: false,
      messagePrefix: label,
    });
  };

  const directoryKey = (stats: BigIntStats): string => {
    reject(
      !stats.isDirectory() || stats.isSymbolicLink() || stats.dev === 0n || stats.ino === 0n || stats.birthtimeNs <= 0n,
      label + ' directory identity is unavailable',
    );

    return JSON.stringify([String(stats.dev), String(stats.ino), String(stats.birthtimeNs)]);
  };

  checkParents();
  const opened = windowsOpenParent(root, target, label);
  let fd: number | undefined;

  try {
    const rootKey = directoryKey(fstatSync(opened.rootFd, { bigint: true }));
    const parentKey = directoryKey(fstatSync(opened.parentFd, { bigint: true }));
    reject(
      rootKey !== directoryKey(lstatSync(root, { bigint: true })) ||
        parentKey !== directoryKey(lstatSync(path.dirname(absolute), { bigint: true })),
      label + ' root or parent changed',
    );
    fd = binding.openBeneath(opened.parentFd, opened.basename, windowsNativeOpenFlags(fsConstants.O_RDONLY)).fd;
    const identity = observedFileIdentity(fstatSync(fd, { bigint: true }), label);
    assertObservedFileIdentity(identity, lstatSync(absolute, { bigint: true }), label);
    assertObservedFileIdentity(identity, fstatSync(fd, { bigint: true }), label);
    checkParents();
    assertObservedFileIdentity(identity, lstatSync(absolute, { bigint: true }), label);
    reject(
      rootKey !== directoryKey(fstatSync(opened.rootFd, { bigint: true })) ||
        rootKey !== directoryKey(lstatSync(root, { bigint: true })) ||
        parentKey !== directoryKey(fstatSync(opened.parentFd, { bigint: true })) ||
        parentKey !== directoryKey(lstatSync(path.dirname(absolute), { bigint: true })),
      label + ' root or parent changed',
    );
    reject(provider(label) !== binding, label + ' provider changed during identity observation');

    return identity;
  } finally {
    try {
      if (fd !== undefined) closeSync(fd);
    } finally {
      windowsCloseParent(opened);
    }
  }
}

function windowsWriteAll(fd: number, bytes: Buffer): void {
  let offset = 0;

  while (offset < bytes.byteLength) {
    const written = writeSync(fd, bytes, offset, bytes.byteLength - offset);
    reject(written <= 0, 'native Windows write made no progress');
    offset += written;
  }
}

// Await-safe mirror of windowsWriteAll (tsuka-async DESIGN §3.3-f4): the same
// positional loop and the same no-progress denial, over the promisified node:fs
// callback API (G2 fd-io discipline: raw descriptors only, no FileHandle). Probe
// evidence D:\temp\tsuka-async-g5\probe-g5-write-fsync.ts (Bun 1.5.0 Windows):
// 3 MiB positional write byte-identical to the sync loop, empty-content no-op,
// no fd-table leak across 50 create/fsync/close cycles.
async function windowsWriteAllAsync(fd: number, bytes: Buffer, label: string): Promise<void> {
  let offset = 0;

  while (offset < bytes.byteLength) {
    const written = asyncIoCount(
      await writeAsync(fd, bytes, offset, bytes.byteLength - offset, offset),
      label + ' write',
    );

    reject(written <= 0, 'native Windows write made no progress');
    offset += written;
  }
}

function windowsEnsureDirectory(root: string, target: string, label: string): string {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');

  if (path.resolve(root, target) === path.resolve(root)) {
    assertAncestorChain(root, label);

    return path.resolve(root);
  }

  const relative = windowsNativeRelative(root, target, label);
  const opened = windowsOpenRoot(root, label);

  try {
    if (relative.length > 0) windowsNativeBinding()!.mkdirBeneath(opened.fd, relative, 0o700);
    windowsDirectoryIdentity(root, target, label);

    return path.resolve(root, target);
  } finally {
    closeSync(opened.fd);
  }
}

function windowsWriteExclusive(root: string, target: string, contents: string | Uint8Array, label: string): void {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
  const bytes = boundedContentBytes(contents, label);
  const opened = windowsOpenParent(root, target, label);
  let fd: number | undefined;

  try {
    fd = windowsNativeBinding()!.openBeneath(
      opened.parentFd,
      opened.basename,
      windowsNativeOpenFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL),
    ).fd;
    windowsWriteAll(fd, bytes);
    fsyncSync(fd);
    const stat = windowsNativeBinding()!.fstatIdentity(fd);
    reject(!stat.isFile || stat.nlink !== 1, label + ' target is not a private regular file');
  } finally {
    if (fd !== undefined) closeSync(fd);
    windowsCloseParent(opened);
  }
}

// Await-safe mirror of windowsWriteExclusive (tsuka-async DESIGN §3.3-f4): the exact
// step order (O_EXCL create -> write -> fsync -> single-link identity verify ->
// close) with awaits only after the synchronous native create, at operation
// boundaries between already-ordered steps (DESIGN §3.1 Rules 1/3). No
// target-critical-section queue: the O_EXCL create is one synchronous native call
// with no check-await-create shape, and a late writer still meets EEXIST and
// denies (Rule 2: the queue never converts a denial into a retry). The close side
// is untouched — closeSync under the cdd6df5cf bridge contract. Directory fsync is
// deliberately absent: the Windows best-effort contract never syncs the parent,
// and directory-fd fsync is EPERM on Bun 1.5 Windows (G5 probe case P6, recorded
// in .agent/work/tsuka-async-g5/WORK.md); directory sync stays sync-side.
async function windowsWriteExclusiveAsync(
  root: string,
  target: string,
  contents: string | Uint8Array,
  label: string,
): Promise<void> {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
  const bytes = boundedContentBytes(contents, label);
  const opened = windowsOpenParent(root, target, label);
  let fd: number | undefined;

  try {
    fd = windowsNativeBinding()!.openBeneath(
      opened.parentFd,
      opened.basename,
      windowsNativeOpenFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL),
    ).fd;
    await windowsWriteAllAsync(fd, bytes, label);
    await fsyncAsync(fd);
    const stat = windowsNativeBinding()!.fstatIdentity(fd);
    reject(!stat.isFile || stat.nlink !== 1, label + ' target is not a private regular file');
  } finally {
    if (fd !== undefined) closeSync(fd);
    windowsCloseParent(opened);
  }
}

function windowsQualifiedRemovalCapability(label: string): QualifiedWindowsRemoval {
  assertFsSafeNativeCreateEnabled(label);
  // Module-cache qualification is performed inside the pinned loader
  // (loadWindowsNativeBinding); this function must not reference the retained
  // module state directly, or forward candidate admission rejects it as an
  // extra reference outside the pinned recipe.
  const binding = loadWindowsNativeBinding();
  const removalStat = windowsQualifiedRemovalStat();
  const removalUnlink = windowsQualifiedRemovalUnlink();

  // The exact functions captured from the attested binding at load must still
  // be the binding's current exports. A mutated export fails closed here,
  // before any creation; callers invoke only the captured references.
  reject(
    any(
      !binding,
      binding !== windowsNativeBinding(),
      !removalStat,
      !removalUnlink,
      (binding ? Object.getOwnPropertyDescriptor(binding, 'rootRemovalStat')?.value : undefined) !== removalStat,
      (binding ? Object.getOwnPropertyDescriptor(binding, 'rootRemovalUnlink')?.value : undefined) !== removalUnlink,
      getFsSafeNativeConfig().mode === 'off',
      (binding ? Object.getOwnPropertyDescriptor(binding, 'rootRemovalStat')?.value : undefined) !== removalStat,
      (binding ? Object.getOwnPropertyDescriptor(binding, 'rootRemovalUnlink')?.value : undefined) !== removalUnlink,
    ),
    label + ' requires the qualified pinned native identity-bound removal primitive',
  );

  return { removalStat: removalStat!, removalUnlink: removalUnlink! };
}

function windowsCleanupCreatedAfterObservationFailure(
  parentFd: number,
  basename: string,
  fd: number,
  target: string,
  label: string,
  capability: QualifiedWindowsRemoval,
  observationError: unknown,
): void {
  try {
    const stats = fstatSync(fd, { bigint: true });

    reject(
      any(!stats.isFile(), stats.isSymbolicLink(), stats.nlink !== 1n),
      label + ' created file is unsafe for contained cleanup',
    );

    const observeEntry = (): WindowsRemovalEntry | null => {
      try {
        return capability.removalStat(parentFd, basename);
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return null;
        throw error;
      }
    };

    const entry = observeEntry();

    // A missing basename before any removal by this helper proves nothing
    // about the bound object: the still-linked writer object may have been
    // moved away from the basename. Only the identity-keyed unlink below,
    // with absence re-verified under this parent, verifies cleanup, so this
    // is unverified and surfaces as the named unresolved effect.
    if (entry === null)
      fail(
        label +
          ' created file basename is absent under its creation parent before contained removal; bound object removal is unverified',
      );
    reject(
      any(
        entry.directory,
        entry.symlink,
        String(entry.dev) !== String(stats.dev),
        String(entry.ino) !== String(stats.ino),
      ),
      label + ' created file identity changed before contained cleanup',
    );
    capability.removalUnlink(parentFd, basename, stats.dev, stats.ino, false);
    reject(observeEntry() !== null, label + ' contained cleanup removal did not take effect');
  } catch (cleanupError) {
    throw ownedCreatedCleanupUnresolved(target, label, observationError, cleanupError);
  }
}

function windowsWriteExclusiveOwned(
  root: string,
  target: string,
  contents: string | Uint8Array,
  label: string,
  onCreated: (identity: string) => void,
): string {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
  // Qualified removal capability is verified before creation: a file this
  // writer creates must always have its ownership-bound remover available.
  const capability = windowsQualifiedRemovalCapability(label);
  const bytes = boundedContentBytes(contents, label);
  const opened = windowsOpenParent(root, target, label);
  let fd: number | undefined;
  let identity: string | undefined;
  let primaryError: unknown;
  let hasPrimaryError = false;

  try {
    const parentIdentity = ownedParentIdentity(fstatSync(opened.parentFd, { bigint: true }), label);

    fd = windowsNativeBinding()!.openBeneath(
      opened.parentFd,
      opened.basename,
      windowsNativeOpenFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL),
    ).fd;

    let fileIdentity: string;

    try {
      // Identity is captured on the writer fd at exclusive-create time, before
      // any byte is written, so a mid-write failure still reports the object.
      fileIdentity = observedFileIdentity(fstatSync(fd, { bigint: true }), label);
    } catch (observationError) {
      windowsCleanupCreatedAfterObservationFailure(
        opened.parentFd,
        opened.basename,
        fd,
        target,
        label,
        capability,
        observationError,
      );
      throw observationError;
    }

    identity = ownedCreatedIdentity(fileIdentity, parentIdentity);

    onCreated(identity);
    windowsWriteAll(fd, bytes);
    fsyncSync(fd);
    const stat = windowsNativeBinding()!.fstatIdentity(fd);
    reject(!stat.isFile || stat.nlink !== 1, label + ' target is not a private regular file');
    reject(observedIdentityOrNull(fd, label) !== fileIdentity, label + ' created file identity changed during write');
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  }

  // Descriptor closure must not replace a primary failure: for a just-created
  // object that failure is the named unresolved effect naming its target
  // path, with any close failure chained as cause/suppressed in the ordered
  // aggregate instead.
  const cleanupFailures: unknown[] = [];

  if (fd !== undefined) {
    try {
      closeSync(fd);
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    windowsCloseParent(opened);
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (hasPrimaryError) {
    if (cleanupFailures.length === 0) throw primaryError;

    throw new AggregateError(
      [primaryError, ...cleanupFailures],
      primaryError instanceof Error
        ? primaryError.message
        : label + ' descriptor close failed after created-file failure',
      { cause: cleanupFailures[0] },
    );
  }

  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, label + ' descriptor close failed', { cause: cleanupFailures[0] });

  return identity!;
}

/** Async Windows CAS replacement: same pinned-native opens, same staged/committed verification order; bounded reads and staging write/fsync await, descriptor-bound native ops stay sync. */
async function windowsReplaceAtomicUnlockedAsync(
  root: string,
  target: string,
  expectedHash: string,
  contents: string,
  label: string,
): Promise<void> {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
  const bytes = boundedContentBytes(contents, label);
  const opened = windowsOpenParent(root, target, label);
  const tempName = '.' + opened.basename + '.' + randomUUID() + '.native.tmp';
  let tempFd: number | undefined;

  try {
    const currentFd = windowsNativeBinding()!.openBeneath(
      opened.parentFd,
      opened.basename,
      windowsNativeOpenFlags(fsConstants.O_RDONLY),
    ).fd;

    let currentIdentity: BigIntStats;

    try {
      currentIdentity = fstatSync(currentFd, { bigint: true });
      reject(
        !currentIdentity.isFile() || currentIdentity.nlink !== 1n,
        label + ' target must be a regular single-link file',
      );
      reject(
        rawHash(await readBoundedBufferAsync(currentFd, label)) !== expectedHash,
        label + ' expected content hash is stale',
      );
    } finally {
      closeSync(currentFd);
    }

    tempFd = windowsNativeBinding()!.openBeneath(
      opened.parentFd,
      tempName,
      windowsNativeOpenFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL),
    ).fd;
    await writeDescriptorAsync(tempFd, bytes, label);
    await fsyncAsync(tempFd);
    const stagedIdentity = fstatSync(tempFd, { bigint: true });
    reject(
      !stagedIdentity.isFile() || stagedIdentity.nlink !== 1n,
      label + ' staging must be a regular single-link file',
    );
    const inputChanged = label + ' replacement input identity or content changed';

    for (const [name, identity] of [
      [opened.basename, currentIdentity],
      [tempName, stagedIdentity],
    ] as const) {
      const fd = windowsNativeBinding()!.openBeneath(
        opened.parentFd,
        name,
        windowsNativeOpenFlags(fsConstants.O_RDONLY),
      ).fd;

      try {
        const actual = fstatSync(fd, { bigint: true });
        reject(
          !actual.isFile() || actual.nlink !== 1n || actual.dev !== identity.dev || actual.ino !== identity.ino,
          inputChanged,
        );
        const observed = await readBoundedBufferAsync(fd, label);
        const matches = name === tempName ? observed.equals(bytes) : rawHash(observed) === expectedHash;
        reject(!matches, inputChanged);
      } finally {
        closeSync(fd);
      }
    }

    try {
      windowsNativeBinding()!.renameReplace(opened.parentFd, tempName, opened.parentFd, opened.basename);
    } catch (error) {
      throw new Error(
        `${label} replacement outcome unknown; retry prohibited until authoritative reconciliation: ${String(error)}`,
        { cause: error },
      );
    }

    try {
      const resultFd = windowsNativeBinding()!.openBeneath(
        opened.parentFd,
        opened.basename,
        windowsNativeOpenFlags(fsConstants.O_RDONLY),
      ).fd;

      try {
        const resultIdentity = fstatSync(resultFd, { bigint: true });
        reject(
          !resultIdentity.isFile() ||
            resultIdentity.nlink !== 1n ||
            resultIdentity.dev !== stagedIdentity.dev ||
            resultIdentity.ino !== stagedIdentity.ino ||
            !(await readBoundedBufferAsync(resultFd, label)).equals(bytes),
          label + ' replacement verification failed',
        );
      } finally {
        closeSync(resultFd);
      }
    } catch (error) {
      throw new Error(
        `${label} replacement outcome unknown; retry prohibited until authoritative reconciliation: ${String(error)}`,
        { cause: error },
      );
    }
  } finally {
    if (tempFd !== undefined) closeSync(tempFd);
    // Retain staging after failure; a path-based cleanup could delete a substituted file.
    windowsCloseParent(opened);
  }
}

function windowsReplaceAtomic(
  root: string,
  target: string,
  expectedHash: string,
  contents: string,
  label: string,
): void {
  fail(label + ' synchronous replacement unavailable on Windows: safe lock cleanup requires an async root handle');
}

async function windowsReplaceAtomicAsync(
  root: string,
  target: string,
  expectedHash: string,
  contents: string,
  label: string,
  lockRoot: FsSafeRoot,
): Promise<void> {
  // Serialize cooperating writers around the expected-hash check and native
  // rename. The provider has no compare-and-swap rename primitive; the lock
  // closes the check/replace race for all bundle-owned writers.
  await windowsWithExclusiveLockAsync(
    root,
    target + '.cas.lock',
    label + ' CAS',
    async () => windowsReplaceAtomicUnlockedAsync(root, target, expectedHash, contents, label),
    lockRoot,
  );
}

function windowsRemoveFile(root: string, target: string, label: string): void {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
  fail(label + ' is unavailable on Windows: pinned native provider has no parent-handle delete primitive');
}

type WindowsRemovalEntry = {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly directory: boolean;
  readonly symlink: boolean;
};

function windowsRemoveOwnedFile(
  root: string,
  target: string,
  identity: string,
  expectedHash: string | null,
  label: string,
): OwnedFileRemoval {
  const binding = windowsNativeBinding();
  reject(!binding, label + ' requires the pinned native provider');
  const capability = windowsQualifiedRemovalCapability(label);
  assertOwnedFileHash(expectedHash, label);
  const expected = parseOwnedCreatedIdentity(identity, label);
  const opened = windowsOpenParent(root, target, label);
  let fd: number | undefined;

  try {
    const currentParentIdentity = ownedParentIdentity(fstatSync(opened.parentFd, { bigint: true }), label);

    // Absence is only meaningful beneath the creation parent. A replaced
    // pathname parent is drift: surface it unresolved, never clean-absent,
    // even when the replacement directory holds no entry at this name.
    reject(
      currentParentIdentity !== expected.parentIdentity,
      label +
        ' owned-file parent drift at ' +
        target +
        ': current parent identity ' +
        currentParentIdentity +
        ' differs from creation parent identity ' +
        expected.parentIdentity +
        '; unresolved storage effect remains at: ' +
        target,
    );

    const observeEntry = (): WindowsRemovalEntry | null => {
      try {
        return capability.removalStat(opened.parentFd, opened.basename);
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return null;
        throw error;
      }
    };

    const entryIsOwned = (entry: WindowsRemovalEntry): boolean =>
      all(
        !entry.directory,
        !entry.symlink,
        String(entry.dev) === expected.devText,
        String(entry.ino) === expected.inoText,
      );

    const before = observeEntry();

    if (before === null) return 'absent';

    if (!entryIsOwned(before)) return 'foreign';

    fd = binding!.openBeneath(opened.parentFd, opened.basename, windowsNativeOpenFlags(fsConstants.O_RDONLY)).fd;
    const stats = fstatSync(fd, { bigint: true });

    if (any(!stats.isFile(), stats.isSymbolicLink(), stats.nlink !== 1n)) return 'foreign';

    if (observedIdentityOrNull(fd, label) !== expected.fileIdentity) return 'foreign';

    if (expectedHash !== null && rawHash(readBoundedBuffer(fd, label)) !== expectedHash) return 'foreign';

    const rechecked = observeEntry();

    if (rechecked === null) return 'absent';

    if (!entryIsOwned(rechecked)) return 'foreign';

    try {
      // Identity-keyed unlink under the anchored parent handle: the native
      // primitive unlinks the named entry only while it still denotes the
      // recorded dev/ino, so a replacement between check and unlink survives.
      capability.removalUnlink(opened.parentFd, opened.basename, expected.dev, expected.ino, false);
    } catch (error) {
      const after = observeEntry();

      if (after === null) return 'absent';

      if (!entryIsOwned(after)) return 'foreign';
      throw error;
    }

    reject(observeEntry() !== null, label + ' owned-file removal did not take effect');

    return 'removed';
  } finally {
    if (fd !== undefined) closeSync(fd);
    windowsCloseParent(opened);
  }
}

function windowsWithExclusiveLock<T>(root: string, target: string, label: string, _operation: () => T): T {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
  fail(label + ' synchronous lock unavailable on Windows: safe cleanup requires an async root handle');
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- disappearance classifier: parses the error into a boolean verdict; no other consumption.
function windowsLockDisappearanceError(error: unknown): boolean {
  if (error instanceof FsSafeError) return error.code === 'path-mismatch';

  const denial: { readonly code?: unknown; readonly syscall?: unknown; readonly path?: unknown } | null =
    error !== null && isObjectValue(error) ? error : null;

  return all(
    denial?.code === 'EPERM',
    denial?.syscall === 'stat',
    isStringValue(denial?.path) && /^[a-z]:\\\$Extend\\\$Deleted\\[^\\]+$/i.test(denial.path),
  );
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- the error is handed straight to windowsLockDisappearanceError, which is the boundary parser.
async function windowsLockIsAbsent(root: FsSafeRoot, relative: string, error: unknown): Promise<boolean> {
  if (!windowsLockDisappearanceError(error)) return false;

  try {
    return !(await root.exists(relative + '.lock'));
  } catch {
    return false;
  }
}

async function windowsWithExclusiveLockAsync<T>(
  root: string,
  target: string,
  label: string,
  operation: () => Promise<T>,
  lockRoot: FsSafeRoot,
): Promise<T> {
  reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
  const relative = windowsNativeRelative(root, target, label);
  const parentRelative = path.posix.dirname(relative);
  windowsEnsureDirectory(root, parentRelative === '.' ? '.' : parentRelative, label + ' parent');
  const absolute = path.join(root, ...relative.split('/'));
  assertNoSymlinkParentsSync({
    rootDir: root,
    targetPath: path.dirname(absolute),
    allowMissing: false,
    requireDirectories: true,
    messagePrefix: label + ' lock acquisition',
  });

  let entered = false;

  try {
    return await withFileLock(
      absolute,
      {
        payload: async () => ({
          schema: 'SafeRepositoryAccessLock/v1',
          owner_pid: process.pid,
          label,
        }),
        staleRecovery: 'fail-closed',
        timeoutMs: 0,
        lockRoot,
      },
      async () => {
        entered = true;

        return await operation();
      },
    );
  } catch (error) {
    if (!entered && (await windowsLockIsAbsent(lockRoot, relative, error)))
      throw Object.assign(new Error(label + ' lock disappeared before acquisition', { cause: error }), {
        code: 'file_lock_timeout',
      });
    throw error;
  }
}

function windowsMoveNoReplaceAsync(
  root: string,
  source: string,
  target: string,
  expectedHash: string,
  label: string,
): Promise<'moved' | 'already_moved'> {
  return (async () => {
    reject(!windowsNativeBinding(), label + ' requires the pinned native provider');
    reject(!/^[a-f0-9]{64}$/u.test(expectedHash), label + ' source digest is invalid');
    const sourcePath = windowsNativeRelative(root, source, label + ' source');
    const targetPath = windowsNativeRelative(root, target, label + ' target');
    reject(sourcePath === targetPath, label + ' source and target must differ');

    const probe = async (): Promise<'source' | 'target' | 'conflict'> => {
      const sourceExists = fsSafeFileExists(root, sourcePath, label + ' source probe');
      const targetExists = fsSafeFileExists(root, targetPath, label + ' target probe');

      if (sourceExists && !targetExists)
        return rawHash(await fsSafeReadBytesAsync(root, sourcePath, label + ' source probe')) === expectedHash
          ? 'source'
          : 'conflict';

      if (!sourceExists && targetExists)
        return rawHash(await fsSafeReadBytesAsync(root, targetPath, label + ' target probe')) === expectedHash
          ? 'target'
          : 'conflict';

      return 'conflict';
    };

    const before = await probe();

    if (before === 'target') return 'already_moved';

    if (before !== 'source')
      throw new SafeRepositoryMoveError(
        'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
        label + ' source/target state is conflicting',
      );
    const from = windowsOpenParent(root, sourcePath, label + ' source');
    const to = windowsOpenParent(root, targetPath, label + ' target');
    let sourceFd: number | undefined;
    let targetFd: number | undefined;

    try {
      sourceFd = windowsNativeBinding()!.openBeneath(
        from.parentFd,
        from.basename,
        windowsNativeOpenFlags(fsConstants.O_RDONLY),
      ).fd;
      const sourceIdentity = fstatSync(sourceFd, { bigint: true });
      reject(
        !sourceIdentity.isFile() || sourceIdentity.nlink !== 1n,
        label + ' source must be a regular single-link file',
      );
      reject(
        rawHash(await readBoundedBufferAsync(sourceFd, label + ' source')) !== expectedHash,
        label + ' source digest changed',
      );

      try {
        windowsNativeBinding()!.renameNoReplace(from.parentFd, from.basename, to.parentFd, to.basename);
      } catch (error) {
        const after = await probe();

        if (after === 'target')
          throw new SafeRepositoryMoveError(
            'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
            label + ' move may have occurred, but destination identity was not verified; reconcile before retry',
            { cause: error },
          );

        if (after === 'source')
          throw new SafeRepositoryMoveError(
            'SAFE_REPOSITORY_MOVE_NOT_APPLIED',
            label + ' move did not occur; retry only after revalidation',
            { cause: error },
          );
        throw new SafeRepositoryMoveError(
          'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
          label + ' move outcome is unknown; reconcile hashes before retry',
          { cause: error },
        );
      }

      targetFd = windowsNativeBinding()!.openBeneath(
        to.parentFd,
        to.basename,
        windowsNativeOpenFlags(fsConstants.O_RDONLY),
      ).fd;
      const targetIdentity = fstatSync(targetFd, { bigint: true });
      reject(
        !targetIdentity.isFile() ||
          targetIdentity.nlink !== 1n ||
          targetIdentity.dev !== sourceIdentity.dev ||
          targetIdentity.ino !== sourceIdentity.ino ||
          rawHash(await readBoundedBufferAsync(targetFd, label + ' target')) !== expectedHash,
        label + ' moved target failed source identity or digest verification',
      );

      return 'moved';
    } catch (error) {
      if (error instanceof SafeRepositoryMoveError) throw error;
      const after = await probe();

      if (after === 'source')
        throw new SafeRepositoryMoveError(
          'SAFE_REPOSITORY_MOVE_NOT_APPLIED',
          label + ' move did not occur; retry only after revalidation',
          { cause: error },
        );
      throw new SafeRepositoryMoveError(
        'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
        after === 'target'
          ? label + ' move occurred but post-move verification failed; reconcile hashes before retry'
          : label + ' move outcome is unknown; reconcile hashes before retry',
        { cause: error },
      );
    } finally {
      if (targetFd !== undefined) closeSync(targetFd);

      if (sourceFd !== undefined) closeSync(sourceFd);
      windowsCloseParent(from);
      windowsCloseParent(to);
    }
  })();
}

function fsSafeFileExists(root: string, target: string, label: string): boolean {
  const absolute = path.resolve(root, target);
  const relative = path.relative(root, absolute);
  const absolutePath = relative.toLowerCase() === '.git' ? absolute : fsSafeAbsolute(root, target, label);
  assertNoSymlinkParentsSync({
    rootDir: root,
    targetPath: path.dirname(absolutePath),
    allowMissing: true,
    requireDirectories: true,
    messagePrefix: label,
  });

  try {
    const stats = lstatSync(absolutePath);
    reject(stats.isSymbolicLink(), label + ' target is a symlink');

    return true;
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  }
}

function fsSafeListFiles(root: string, target: string, label: string): readonly string[] {
  // The already-qualified repository root is a valid read-only listing target.
  const absolutePath = target === '.' ? root : fsSafeAbsolute(root, target, label);
  assertNoSymlinkParentsSync({
    rootDir: root,
    targetPath: absolutePath,
    allowMissing: false,
    requireDirectories: true,
    messagePrefix: label,
  });
  const stats = lstatSync(absolutePath);
  reject(any(!stats.isDirectory(), stats.isSymbolicLink()), label + ' must be a real directory');

  return readdirSync(absolutePath);
}

function linuxFileExistsAtParent(parentFd: number, name: string): boolean {
  let fd = -1;

  try {
    fd = openSync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);

    return true;
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

function linuxFileExistsUnlocked(root: string, target: string, label: string): boolean {
  const absolute = path.resolve(root, target);
  const relative = path.relative(root, absolute);
  const segments = relative.toLowerCase() === '.git' ? ['.git'] : safeRelative(root, target, label);
  let parentFd = -1;

  try {
    const parent = openParent(root, segments, label);
    parentFd = parent.fd;

    return linuxFileExistsAtParent(parent.fd, parent.name);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  } finally {
    if (parentFd >= 0) closeSync(parentFd);
  }
}

/** Async mirror of linuxFileExistsUnlocked: same .git spelling tolerance, same ENOENT=false, same parent-closure discipline. */
async function linuxFileExistsUnlockedAsync(root: string, target: string, label: string): Promise<boolean> {
  const absolute = path.resolve(root, target);
  const relative = path.relative(root, absolute);
  const segments = relative.toLowerCase() === '.git' ? ['.git'] : safeRelative(root, target, label);
  let parentFd = -1;

  try {
    const parent = await openParentAsync(root, segments, label);
    parentFd = parent.fd;

    return await linuxFileExistsAtParentAsync(parent.fd, parent.name);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  } finally {
    if (parentFd >= 0) closeSync(parentFd);
  }
}

/** Async mirror of linuxFileExistsAtParent: identical no-follow open probe and ENOENT=false. */
async function linuxFileExistsAtParentAsync(parentFd: number, name: string): Promise<boolean> {
  try {
    const fd = await openDescriptorAsync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
    closeSync(fd);

    return true;
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  }
}

function linuxFileExists(root: string, target: string, label: string): boolean {
  // The canonical root marker is advisory metadata, never a product CAS target.
  // Probe it without writing a sidecar; all metadata byte/descendant access stays denied.
  if (target === '.git') return linuxFileExistsUnlocked(root, target, label);

  try {
    return withLinuxCasLocks(root, [{ target, label }], (locks) => {
      const lock = locks[0]!;

      return linuxFileExistsAtParent(lock.parentFd, lock.name);
    });
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  }
}

function linuxListFiles(root: string, target: string, label: string): readonly string[] {
  if (target === '.') return linuxObserveListFiles(root, target, label);
  const segments = safeRelative(root, target, label);
  const parent = openParent(root, segments, label);
  let directoryFd = -1;

  try {
    directoryFd = openSync(childPath(parent.fd, parent.name), fsConstants.O_RDONLY | directoryFlag | noFollow);

    return readdirSync('/proc/self/fd/' + directoryFd);
  } finally {
    if (directoryFd >= 0) closeSync(directoryFd);
    closeSync(parent.fd);
  }
}

function linuxObserveEntry(parentFd: number, name: string, label: string): BigIntStats | null {
  let fd = -1;

  try {
    try {
      fd = openSync(childPath(parentFd, name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return null;
      throw error;
    }

    const opened = fstatSync(fd, { bigint: true });
    const named = lstatSync(childPath(parentFd, name), { bigint: true });
    reject(!sameFileIdentity(opened, named), label + ' pathname changed during observation');

    return opened;
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

function sameObservedEntry(left: BigIntStats | null, right: BigIntStats | null): boolean {
  return left === null || right === null ? left === right : sameCaptureMetadata(left, right, captureFileFields);
}

function sameDirectoryEntries(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const first = [...left].sort();
  const second = [...right].sort();

  return first.every((entry, index) => entry === second[index]);
}

function linuxObserveFileExists(root: string, target: string, label: string): boolean {
  const segments = target === '.git' ? ['.git'] : safeRelative(root, target, label);
  let beforeChain: CaptureDirectoryIdentity[];
  let parent: { fd: number; name: string };

  try {
    beforeChain = captureDirectoryChain(root, segments.slice(0, -1), label);
    parent = openParent(root, segments, label);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return false;
    throw error;
  }

  try {
    const openedParent = fstatSync(parent.fd, { bigint: true });

    if (target !== '.git') assertCaptureIdle(parent.fd, parent.name, label);
    const before = linuxObserveEntry(parent.fd, parent.name, label);
    const after = linuxObserveEntry(parent.fd, parent.name, label);
    reject(!sameObservedEntry(before, after), label + ' changed during observation');

    if (target !== '.git') assertCaptureIdle(parent.fd, parent.name, label);
    const afterChain = captureDirectoryChain(root, segments.slice(0, -1), label);
    reject(
      beforeChain.length !== afterChain.length ||
        beforeChain.some((item, index) => !sameCaptureMetadata(item, afterChain[index]!, captureDirectoryFields)) ||
        !sameCaptureMetadata(openedParent, afterChain.at(-1)!, captureDirectoryFields),
      label + ' root or parent-chain identity changed during observation',
    );

    return before !== null;
  } finally {
    closeSync(parent.fd);
  }
}

function linuxObserveListFiles(root: string, target: string, label: string): readonly string[] {
  const observeRoot = target === '.';
  const segments = observeRoot ? ['.'] : safeRelative(root, target, label);
  const beforeChain = captureDirectoryChain(root, segments.slice(0, -1), label);
  const parent = openParent(root, segments, label);
  let directoryFd = -1;

  try {
    const openedParent = fstatSync(parent.fd, { bigint: true });

    if (!observeRoot) assertCaptureIdle(parent.fd, parent.name, label);
    directoryFd = openSync(childPath(parent.fd, parent.name), fsConstants.O_RDONLY | directoryFlag | noFollow);
    const before = fstatSync(directoryFd, { bigint: true });
    reject(!before.isDirectory(), label + ' must be a real directory');
    const beforePath = lstatSync(childPath(parent.fd, parent.name), { bigint: true });
    reject(!sameFileIdentity(before, beforePath), label + ' directory changed before observation');
    const entries = readdirSync(childPath(directoryFd, '.'));
    const repeatedEntries = readdirSync(childPath(directoryFd, '.'));
    const after = fstatSync(directoryFd, { bigint: true });
    const afterPath = lstatSync(childPath(parent.fd, parent.name), { bigint: true });
    reject(
      !sameCaptureMetadata(before, after, captureFileFields) ||
        !sameCaptureMetadata(beforePath, afterPath, captureFileFields) ||
        !sameFileIdentity(after, afterPath) ||
        !sameDirectoryEntries(entries, repeatedEntries),
      label + ' directory entries changed during observation',
    );

    if (!observeRoot) assertCaptureIdle(parent.fd, parent.name, label);
    const afterChain = captureDirectoryChain(root, segments.slice(0, -1), label);
    reject(
      beforeChain.length !== afterChain.length ||
        beforeChain.some((item, index) => !sameCaptureMetadata(item, afterChain[index]!, captureDirectoryFields)) ||
        !sameCaptureMetadata(openedParent, afterChain.at(-1)!, captureDirectoryFields),
      label + ' root or parent-chain identity changed during observation',
    );

    return entries;
  } finally {
    if (directoryFd >= 0) closeSync(directoryFd);
    closeSync(parent.fd);
  }
}

function linuxRemoveFile(root: string, target: string, label: string): void {
  const segments = safeRelative(root, target, label);
  let parentFd = -1;

  try {
    const parent = openParent(root, segments, label);
    parentFd = parent.fd;
    const lockName = linuxCasLockName(parent.name);
    let lockFd = -1;

    try {
      lockFd = openExclusiveLockAt(parent.fd, lockName, label).fd;
      rejectLinuxOrphanBackups(parent.fd, parent.name, label);
      let targetFd = -1;

      try {
        targetFd = openSync(childPath(parent.fd, parent.name), fsConstants.O_RDONLY | noFollow | nonBlockingFlag);
        const stats = fstatSync(targetFd, { bigint: true });
        regularFile(stats, label + ' remove target');
        reject(
          !moveAndRemovePinnedLock(
            parent.fd,
            parent.name,
            label,
            stats,
            (movedStats) => all(movedStats.isFile(), movedStats.nlink === 1n),
            false,
          ),
          label + ' remove target changed during removal',
        );
      } catch (error) {
        if (errnoCode(error) !== 'ENOENT') throw error;
      } finally {
        if (targetFd >= 0) closeSync(targetFd);
      }
    } finally {
      if (lockFd >= 0) {
        releaseExclusiveLock(parent.fd, lockName, lockFd);
        closeSync(lockFd);
      }
    }
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw error;
  } finally {
    if (parentFd >= 0) closeSync(parentFd);
  }
}

async function linuxMoveNoReplaceAsync(
  root: string,
  source: string,
  target: string,
  expectedHash: string,
  label: string,
): Promise<'moved' | 'already_moved'> {
  reject(!linuxNativeBinding(), label + ' requires the attested Linux no-replace rename primitive');
  reject(!/^[a-f0-9]{64}$/u.test(expectedHash), label + ' source digest is invalid');
  const sourceSegments = safeRelative(root, source, label + ' source');
  const targetSegments = safeRelative(root, target, label + ' target');
  reject(sourceSegments.join('/') === targetSegments.join('/'), label + ' source and target must differ');

  return withLinuxCasLocksAsync(
    root,
    [
      { target: source, label: label + ' source' },
      { target, label: label + ' target' },
    ],
    async () => {
      const probe = async (candidate: string): Promise<string | null> => {
        if (!(await linuxFileExistsUnlockedAsync(root, candidate, label + ' hash probe'))) return null;

        return rawHash(await readBytesUnlockedAsync(root, candidate, label + ' hash probe'));
      };

      const sourceBefore = await probe(source);
      const targetBefore = await probe(target);

      if (sourceBefore === null && targetBefore === expectedHash) return 'already_moved';

      if (sourceBefore !== expectedHash || targetBefore !== null)
        throw new SafeRepositoryMoveError(
          'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
          label + ' source/target state is conflicting',
        );
      const from = await openParentAsync(root, sourceSegments, label + ' source');
      const to = await openParentAsync(root, targetSegments, label + ' target');
      let sourceFd = -1;
      let targetFd = -1;

      try {
        sourceFd = await openDescriptorAsync(childPath(from.fd, from.name), fsConstants.O_RDONLY | noFollow);
        const sourceStats = fstatSync(sourceFd, { bigint: true });
        regularFile(sourceStats, label + ' source');
        reject(
          rawHash(await readBoundedBufferAsync(sourceFd, label + ' source')) !== expectedHash,
          label + ' source digest changed',
        );

        try {
          linuxNativeBinding()!.renameNoReplace(from.fd, from.name, to.fd, to.name);
        } catch (error) {
          const sourceAfter = await probe(source);
          const targetAfter = await probe(target);

          if (sourceAfter === null && targetAfter === expectedHash)
            throw new SafeRepositoryMoveError(
              'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
              label + ' move may have occurred, but destination identity was not verified; reconcile before retry',
              { cause: error },
            );

          if (sourceAfter === expectedHash && targetAfter === null)
            throw new SafeRepositoryMoveError(
              'SAFE_REPOSITORY_MOVE_NOT_APPLIED',
              label + ' move did not occur; retry only after revalidation',
              { cause: error },
            );
          throw new SafeRepositoryMoveError(
            'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
            label + ' move outcome is unknown; reconcile hashes before retry',
            { cause: error },
          );
        }

        targetFd = await openDescriptorAsync(childPath(to.fd, to.name), fsConstants.O_RDONLY | noFollow);
        const targetStats = fstatSync(targetFd, { bigint: true });
        regularFile(targetStats, label + ' target');
        reject(
          !sameFileIdentity(sourceStats, targetStats),
          label + ' moved target identity differs from opened source',
        );
        reject(
          rawHash(await readBoundedBufferAsync(targetFd, label + ' target')) !== expectedHash,
          label + ' moved target digest differs',
        );
        await fsyncAsync(from.fd);

        if (!sameFileIdentity(fstatSync(from.fd, { bigint: true }), fstatSync(to.fd, { bigint: true })))
          await fsyncAsync(to.fd);

        return 'moved';
      } catch (error) {
        if (error instanceof SafeRepositoryMoveError) throw error;
        const sourceAfter = await probe(source);
        const targetAfter = await probe(target);

        if (sourceAfter === null && targetAfter === expectedHash)
          throw new SafeRepositoryMoveError(
            'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
            label + ' move occurred but post-move verification or durability failed',
            { cause: error },
          );

        if (sourceAfter === expectedHash && targetAfter === null)
          throw new SafeRepositoryMoveError(
            'SAFE_REPOSITORY_MOVE_NOT_APPLIED',
            label + ' move did not occur; retry only after revalidation',
            { cause: error },
          );
        throw new SafeRepositoryMoveError(
          'SAFE_REPOSITORY_MOVE_OUTCOME_UNKNOWN',
          label + ' move outcome is unknown; reconcile hashes before retry',
          { cause: error },
        );
      } finally {
        if (targetFd >= 0) closeSync(targetFd);

        if (sourceFd >= 0) closeSync(sourceFd);
        closeSync(from.fd);
        closeSync(to.fd);
      }
    },
  );
}

function windowsAccess(root: string): SafeRepositoryAccess {
  let initialIdentity: string | undefined;
  let handle: Promise<FsSafeRoot> | undefined;

  const checkCreateCapability = async (): Promise<void> => {
    reject(
      !(await loadWindowsNativeBindingAsync()),
      'Windows exclusive creation requires the live pinned native provider',
    );
    assertAncestorChain(root, 'exclusive-create root');
    const identity = windowsDirectoryIdentity(root, '.', 'exclusive-create root');
    reject(initialIdentity !== undefined && identity !== initialIdentity, 'exclusive-create root identity changed');
    initialIdentity ??= identity;
  };

  const createHandle = async (): Promise<FsSafeRoot> => {
    if (!handle) {
      await checkCreateCapability();
      handle = createFsSafeRoot(root, {
        symlinks: 'reject',
        hardlinks: 'reject',
        mkdir: false,
        mode: 0o600,
      });
    }

    return handle;
  };

  const checkParents = (target: string, label: string): string => {
    const relative = fsSafeRelative(root, target, label);
    assertNoSymlinkParentsSync({
      rootDir: root,
      targetPath: path.resolve(root, relative),
      allowMissing: true,
      requireDirectories: false,
      messagePrefix: label,
    });

    return relative;
  };

  const repositoryAccess: Omit<
    SafeRepositoryAccess,
    | 'fileExists'
    | 'listFiles'
    | 'observeFileExists'
    | 'observeListFiles'
    | 'removeFile'
    | 'writeExclusiveOwned'
    | 'removeOwnedFile'
    | 'moveNoReplaceAsync'
    | 'assertDirectory'
    | 'directoryIdentity'
    | 'observeFileIdentity'
    | 'ensureDirectory'
    | 'ensureDirectoryAsync'
    | 'writeExclusive'
    | 'writeExclusiveAsync'
    | 'writeExclusiveAtomicAsync'
    | 'writeExclusiveBytesAsync'
    | 'replaceAtomic'
    | 'replaceAtomicAsync'
    | 'withExclusiveLock'
    | 'withExclusiveLockAsync'
    | 'compareReserveReplace'
    | 'moveDirectoryNoReplaceAsync'
  > = {
    schema: 'SafeRepositoryAccess/v1',
    provider: 'fs-safe-windows',
    platform: process.platform,
    repository_root: root,
    attested: true,
    ancestor_binding: 'root-identity',
    atomic_replace: 'native-rename-replace',
    directory_sync: 'unsupported',
    containment: 'best-effort',
    assurance_profile: 'windows-best-effort-v1',
    filesystem: 'unknown',
    package: fsSafeWindowsPackage,
    residual_risks: [
      'Windows reparse containment is best-effort and requires supported-host NTFS/ReFS evidence.',
      'Directory-entry crash durability is unavailable because Windows directory synchronization is not exposed by the pinned provider.',
      'The fs-safe package does not provide the runtime revision/fence CAS; the candidate kernel retains that responsibility.',
      'Async exclusive creation assumes trusted in-process native configuration; it does not attest directory durability or general host persistence.',
    ],
    assertAvailable: () => undefined,
    prepareExclusiveCreation: async () => {
      await createHandle();
      await checkCreateCapability();

      return Object.freeze({
        ensureDirectory: async (target: string, label: string) => {
          const opened = await createHandle();
          const relative = checkParents(target, label);
          await checkCreateCapability();
          await opened.mkdir(relative);
          await checkCreateCapability();
          fsSafeAssertDirectory(root, target, label);

          return path.resolve(root, relative);
        },
        writeExclusive: async (target: string, contents: string, label: string) => {
          const bytes = boundedContentBytes(contents, label);
          const opened = await createHandle();
          const relative = checkParents(target, label);
          await checkCreateCapability();
          await opened.create(relative, bytes, { mkdir: false, mode: 0o600 });
          await checkCreateCapability();
        },
      });
    },
    readText: (target, label) => windowsReadBytes(root, target, label).toString('utf8'),
    readBytes: (target, label) => windowsReadBytes(root, target, label),
    readCapturedBytes: (target, label, limit = maxRepositoryReadBytes) =>
      windowsReadBytes(root, target, label, captureReadLimit(limit)),
    readVerifiedCaptureBytes: Object.assign(
      (target: string, label: string, limit = maxRepositoryReadBytes) =>
        windowsReadBytes(root, target, label, captureReadLimit(limit)),
      { withRoot: <T>(use: (read: CaptureFile) => T) => withWindowsVerifiedCaptureReader(root, use) },
    ),
    readVerifiedCapturePrefix: (target, label, length) =>
      windowsReadBytes(root, target, label, maxRepositoryReadBytes, length),
    observeVerifiedCaptureFile: (target, label, consume) =>
      withWindowsReadRoot(root, target, label, (rootFd, relative, binding) =>
        windowsCapturePinnedFile(root, rootFd, relative, binding, label, true, {
          read: (fd, before) => digestPinnedFile(fd, before, label, consume),
        }),
      ),
    observeLargeFile: (target, label) => windowsWithLargeFile(root, target, label, (observation) => observation),
    observeReadOnlyLargeFile: (target, label) =>
      windowsWithLargeFile(root, target, label, (observation) => observation, windowsReadOnlyMetadataProvider),
    observeReadOnlyFileIdentity: (target, label) =>
      windowsObserveFileIdentity(root, target, label, windowsReadOnlyMetadataProvider),
    moveLargeFileNoReplace: (source, target, expected, label) =>
      windowsMoveLargeFileNoReplace(root, source, target, expected, label),
  };

  if (windowsDirectoryRename())
    Object.assign(repositoryAccess, {
      moveDirectoryNoReplaceAsync: (source: string, target: string, expected: string, label: string) =>
        windowsMoveDirectoryNoReplace(root, source, target, expected, label),
    });

  const remainingRepositoryAccess: Omit<
    SafeRepositoryAccess,
    keyof typeof repositoryAccess | 'writeExclusiveOwned' | 'removeOwnedFile'
  > = {
    fileExists: (target, label) => fsSafeFileExists(root, target, label),
    listFiles: (target, label) => fsSafeListFiles(root, target, label),
    observeFileExists: (target, label) => fsSafeFileExists(root, target, label),
    observeListFiles: (target, label) => fsSafeListFiles(root, target, label),
    removeFile: (target, label) => windowsRemoveFile(root, target, label),
    moveNoReplaceAsync: (source, target, expectedHash, label) =>
      windowsMoveNoReplaceAsync(root, source, target, expectedHash, label),
    assertDirectory: (target, label) => fsSafeAssertDirectory(root, target, label),
    directoryIdentity: (target, label) => directoryIdentity(root, target, label),
    observeFileIdentity: (target, label) => windowsObserveFileIdentity(root, target, label),
    ensureDirectory: (target, label) => windowsEnsureDirectory(root, target, label),
    ensureDirectoryAsync: async (target, label) => windowsEnsureDirectory(root, target, label),
    writeExclusive: (target, contents, label) => windowsWriteExclusive(root, target, contents, label),
    writeExclusiveAsync: (target, contents, label) => windowsWriteExclusiveAsync(root, target, contents, label),
    writeExclusiveAtomicAsync: async (target, contents, label) => {
      assertFsSafeNativeCreateEnabled(label);
      reject(!windowsNativeBinding(), label + ' requires the pinned native atomic create provider');
      const opened = await createHandle();
      const relative = checkParents(target, label);
      assertFsSafeNativeCreateEnabled(label);
      await checkCreateCapability();
      await opened.create(relative, boundedContentBytes(contents, label), { mkdir: false, mode: 0o600 });
      assertFsSafeNativeCreateEnabled(label);
      await checkCreateCapability();
    },
    writeExclusiveBytesAsync: (target, contents, label) => windowsWriteExclusiveAsync(root, target, contents, label),
    replaceAtomic: (target, expectedHash, contents, label) =>
      windowsReplaceAtomic(root, target, expectedHash, contents, label),
    replaceAtomicAsync: async (target, expectedHash, contents, label) => {
      assertFsSafeNativeCreateEnabled(label);
      const opened = await createHandle();
      await checkCreateCapability();

      return windowsReplaceAtomicAsync(root, target, expectedHash, contents, label, opened);
    },
    withExclusiveLock: (target, label, operation) => windowsWithExclusiveLock(root, target, label, operation),
    withExclusiveLockAsync: async (target, label, operation) => {
      assertFsSafeNativeCreateEnabled(label);
      const opened = await createHandle();
      await checkCreateCapability();

      return windowsWithExclusiveLockAsync(root, target, label, operation, opened);
    },
    compareReserveReplace: (target, expectedHash, contents, label) => {
      windowsReplaceAtomic(root, target, expectedHash, contents, label);

      return {
        schema: 'NativeCompareReserveReplace/v1',
        provider: 'fs-safe-windows',
        containment: 'best-effort',
        target,
        expected_hash: expectedHash,
        result_hash: rawHash(contents),
        status: 'applied',
      };
    },
  };

  // Owned primitives are exposed only when the exact native removal
  // functions were captured from the attested binding at attestation; the
  // Host capability preflight then fails closed before any creation when the
  // removal methods are unavailable. Writers/removers re-verify the
  // qualified capability live before creation/use.
  if (windowsQualifiedRemovalStat() && windowsQualifiedRemovalUnlink())
    Object.assign(repositoryAccess, {
      writeExclusiveOwned: (target: string, contents: string, label: string, onCreated: (identity: string) => void) =>
        windowsWriteExclusiveOwned(root, target, contents, label, onCreated),
      removeOwnedFile: (target: string, identity: string, expectedHash: string | null, label: string) =>
        windowsRemoveOwnedFile(root, target, identity, expectedHash, label),
    });

  const completedRepositoryAccess: SafeRepositoryAccess = Object.assign(repositoryAccess, remainingRepositoryAccess);

  return completedRepositoryAccess;
}

function compareReserveReplace(
  provider: 'linux-proc-fd' | 'fs-safe-windows',
  containment: 'kernel-atomic' | 'best-effort',
  target: string,
  expectedHash: string,
  contents: string,
  replace: () => void,
): NativeCompareReserveReplace {
  replace();

  return {
    schema: 'NativeCompareReserveReplace/v1',
    provider,
    containment,
    target,
    expected_hash: expectedHash,
    result_hash: rawHash(contents),
    status: 'applied',
  };
}

function captureReadLimit(limit: number): number {
  reject(
    !Number.isSafeInteger(limit) || limit <= 0 || limit > maxRepositoryReadBytes,
    'capture read bound must be a positive safe integer no greater than 8 MiB',
  );

  return limit;
}

function canonicalRepositoryRoot(repositoryRoot: string): string {
  reject(
    any(!isStringValue(repositoryRoot), !path.isAbsolute(repositoryRoot)),
    'safe repository access requires an absolute repository root',
  );
  const resolved = path.resolve(repositoryRoot);
  reject(resolved !== repositoryRoot, 'safe repository access requires a canonical repository root');

  return resolved;
}

function linuxAccess(root: string): SafeRepositoryAccess {
  return {
    schema: 'SafeRepositoryAccess/v1',
    provider: 'linux-proc-fd',
    platform: process.platform,
    repository_root: root,
    attested: true,
    ancestor_binding: 'directory-handle',
    atomic_replace: 'fsync-temp-rename',
    residual_risks: [
      'Linux readText, readBytes, ordinary fileExists, writeExclusive, replaceAtomic, removeFile, and moveNoReplaceAsync coordinate through the target .cas.lock; the canonical root .git existence marker and listFiles remain advisory.',
      'The attested descriptor-relative renameReplace publishes a synced sibling temp atomically, so raw readers see complete old or new bytes on successful replacement; they do not wait for recovery and may see private siblings in directory listings.',
      'The pinned native binding has no conditional replace keyed to the displaced inode; target compare-and-swap therefore requires cooperative .cas.lock writers, and uncooperative same-privilege mutation between the final identity check and rename is outside that guarantee.',
    ],
    assertAvailable: () => undefined,
    prepareExclusiveCreation: async () => {
      await linuxDirectoryIdentityAsync(root, 'exclusive-create root');

      return Object.freeze({
        ensureDirectory: async (target: string, label: string) => ensureDirectoryAsync(root, target, label),
        writeExclusive: async (target: string, contents: string, label: string) =>
          writeExclusiveEntryAsync(root, target, contents, label),
      });
    },
    readText: (target, label) => readText(root, target, label),
    readBytes: (target, label) => readBytes(root, target, label),
    readCapturedBytes: (target, label, limit = maxRepositoryReadBytes) =>
      readBytesUnlocked(root, target, label, captureReadLimit(limit)),
    readVerifiedCaptureBytes: (target, label, limit = maxRepositoryReadBytes) =>
      linuxReadVerifiedCaptureBytes(root, target, label, limit),
    readVerifiedCapturePrefix: (target, label, length) =>
      linuxReadVerifiedCaptureBytes(root, target, label, maxRepositoryReadBytes, length),
    observeVerifiedCaptureFile: (target, label, consume) =>
      linuxCaptureVerifiedFile(root, target, label, {
        read: (fd, before) => digestPinnedFile(fd, before, label, consume),
      }),
    readStableBytes: (target, label) => linuxReadStableBytes(root, target, label),
    fileExists: (target, label) => linuxFileExists(root, target, label),
    listFiles: (target, label) => linuxListFiles(root, target, label),
    observeFileExists: (target, label) => linuxObserveFileExists(root, target, label),
    observeListFiles: (target, label) => linuxObserveListFiles(root, target, label),
    removeFile: (target, label) => linuxRemoveFile(root, target, label),
    writeExclusiveOwned: (target, contents, label, onCreated) =>
      writeExclusiveOwned(root, target, contents, label, onCreated),
    removeOwnedFile: (target, identity, expectedHash, label) =>
      linuxRemoveOwnedFile(root, target, identity, expectedHash, label),
    moveNoReplaceAsync: (source, target, expectedHash, label) =>
      linuxMoveNoReplaceAsync(root, source, target, expectedHash, label),
    assertDirectory: (target, label) => {
      linuxDirectoryIdentity(root, target, label);
    },
    directoryIdentity: (target, label) => directoryIdentity(root, target, label),
    observeFileIdentity: (target, label) => linuxObserveFileIdentity(root, target, label),
    ensureDirectory: (target, label) => ensureDirectory(root, target, label),
    ensureDirectoryAsync: async (target, label) => ensureDirectoryAsync(root, target, label),
    writeExclusive: (target, contents, label) => writeExclusive(root, target, contents, label),
    writeExclusiveAsync: async (target, contents, label) => writeExclusiveEntryAsync(root, target, contents, label),
    writeExclusiveAtomicAsync: async (target, contents, label) => {
      assertFsSafeNativeCreateEnabled(label);
      await assertLinuxNativeProviderCurrentAsync(label);
      const identity = await linuxDirectoryIdentityAsync(root, label);
      const bytes = boundedContentBytes(contents, label);

      const opened = await createFsSafeRoot(root, {
        symlinks: 'reject',
        hardlinks: 'reject',
        mkdir: false,
        mode: 0o600,
      });

      reject(
        (await linuxDirectoryIdentityAsync(root, label)) !== identity,
        label + ' root changed during atomic-create setup',
      );
      const relative = fsSafeRelative(root, target, label);
      assertFsSafeNativeCreateEnabled(label);
      await assertLinuxNativeProviderCurrentAsync(label);
      await opened.create(relative, bytes, { mkdir: false, mode: 0o600 });
      assertFsSafeNativeCreateEnabled(label);
      await assertLinuxNativeProviderCurrentAsync(label);
      reject(
        (await linuxDirectoryIdentityAsync(root, label)) !== identity,
        label + ' root changed during atomic publication',
      );
      reject(
        rawHash(await fsSafeReadBytesAsync(root, target, label)) !== rawHash(bytes),
        label + ' atomic publication afterimage differs',
      );
    },
    writeExclusiveBytesAsync: async (target, contents, label) =>
      writeExclusiveEntryAsync(root, target, contents, label),
    replaceAtomic: (target, expectedHash, contents, label) =>
      replaceAtomicLinux(root, target, expectedHash, contents, label),
    replaceAtomicAsync: async (target, expectedHash, contents, label) =>
      replaceAtomicLinuxAsync(root, target, expectedHash, contents, label),
    withExclusiveLock: (target, label, operation) => withExclusiveLock(root, target, label, operation),
    withExclusiveLockAsync: (target, label, operation) => withExclusiveLockAsync(root, target, label, operation),
    compareReserveReplace: (target, expectedHash, contents, label) =>
      compareReserveReplace('linux-proc-fd', 'kernel-atomic', target, expectedHash, contents, () =>
        replaceAtomicLinux(root, target, expectedHash, contents, label),
      ),
  };
}

export function detectSafeRepositoryAccess(repositoryRoot: string): SafeRepositoryAccess {
  const root = canonicalRepositoryRoot(repositoryRoot);
  // tsuka-async G6 (DESIGN family 5): the sync entry points attest synchronously on
  // first call (once per process, only when fs-safe is actually used); unknown is
  // never attested (fail-closed) and the async variant is ensureFsSafeAttestation.
  attestFsSafeRepositoryAccessSync();
  reject(!safeRepositoryProviderAvailable, 'a native component-wise no-follow provider is not available on this host');
  reject(!fsSafePackageAttested(), 'fs-safe package attestation is not established');

  const linux = linuxHandleProvider();
  reject(
    !linux && process.platform !== 'win32',
    'a native component-wise no-follow provider is not available on this host',
  );

  const provider = linux ? 'linux-proc-fd' : 'fs-safe-windows';
  const factories = { 'fs-safe-windows': windowsAccess, 'linux-proc-fd': linuxAccess };

  return factories[provider](root);
}

export function requireSafeRepositoryAccess(repositoryRoot: string): SafeRepositoryAccess {
  const access = detectSafeRepositoryAccess(repositoryRoot);
  access.assertAvailable();

  return access;
}
/** Nullable exact text image for CAS/dependency capture; invalid UTF-8 is never substituted. */

export function readRepositoryTextImage(access: SafeRepositoryAccess, target: string, label: string): string | null {
  const bytes = access.readStableBytes
    ? access.readStableBytes(target, label)
    : access.fileExists(target, label)
      ? access.readBytes(target, label)
      : null;

  return bytes === null ? null : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

/**
 * Static platform capability (tsuka-async G6): whether this host can support a
 * component-wise no-follow provider at all. Attestation gating lives on the access
 * path (detect/require and operations), so import-time consumers keep the exact
 * boolean contract they had on healthy hosts; an unhealthy (drifted or incomplete)
 * host now fails closed at the access path instead of flipping this flag.
 */
export const safeRepositoryProviderAvailable =
  (process.platform === 'linux' && noFollow !== 0 && directoryFlag !== 0 && existsSync('/proc/self/fd')) ||
  (process.platform === 'win32' && isFunctionValue(openRootFileSync) && isFunctionValue(withFileLock));

/** Async variant of the attestation gate (DESIGN §3.3-f5): await before sync-only consumption. */
export async function ensureFsSafeAttestation(): Promise<boolean> {
  return fsSafeAttestation.ensure();
}
