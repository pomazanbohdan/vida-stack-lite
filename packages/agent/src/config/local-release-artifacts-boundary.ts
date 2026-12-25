/**
 * Boundary for the local-release-artifacts helpers migrated verbatim
 * from bin/local-release-artifacts.ts (pilots B-E20bp, B-E20br, B-E20bt,
 * B-E20bu). Each symbol keeps its legacy body, rejection message, and
 * declaration order byte-for-byte; the bin and its repair/preparation
 * consumers import them single-owner from here. The moved set is the
 * effect-free helper family (version parsing, the release assertion, the
 * unknown-array predicate, the release file identity number guard, the
 * relative-path validator, the stable release JSON serializer, the
 * SHA-256 digest helper) plus the B-E20bt FS-observer subfamily: the
 * releasePath observer walk, the bounded descriptor read, the
 * descriptor-owned byte-read layer, the same-image identity predicate,
 * and readReleaseBytes. B-E20bu adds the source-scan/path remainder: the
 * repository-root locator, the named-walk capture entry, the directory
 * materializer, and the excluded/scratch scan constants. B-E20bz adds
 * the pack-parse subset: the release pack metadata parser, its private
 * file-member parser, and their two direct record types; the isRecord
 * guard resolves to the verified src owner forward-controller-values.
 * The remainder of the pack-integrity family stays until its bin-private
 * helper layer moves (B-E20bn STOP).
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants as fileConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BigIntStats } from 'node:fs';
import { isRecord } from '../contracts/forward-controller-values.js';
import { withWorkspaceDatabaseClose } from './workspace-database-raw.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';
import { STABLE_VERSION } from '../contracts/check-primitives.js';

type ReleaseAssertion = (value: unknown, message: string) => asserts value;

export function parseReleaseVersion(value: unknown): { major: number; minor: number; patch: number } | null {
  const match = isStringValue(value) && STABLE_VERSION.exec(value);

  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  return [major, minor, patch].every(Number.isSafeInteger) ? { major, minor, patch } : null;
}

export const requireRelease: ReleaseAssertion = (value, message) => {
  if (!value) throw Error('Local release: ' + message);
};

export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function finiteReleaseIdentityNumber(value: unknown): number {
  requireRelease(isNumberValue(value) && Number.isFinite(value), 'release file identity number invalid');

  return value;
}

/**
 * A device or file id. Exact ids are decimal strings. A number remains only for a saved record
 * whose id was already rounded: it can be read, but it never equals an observed file.
 */
export type ReleaseFileId = string | number;

export type ReleaseFileIdentity = readonly [ReleaseFileId, ReleaseFileId, number, number, number];

const DECIMAL_FILE_ID = /^(0|[1-9][0-9]{0,38})$/;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- I/O boundary parser for one saved file id.
export function parseReleaseFileId(value: unknown): ReleaseFileId {
  if (isStringValue(value)) {
    requireRelease(DECIMAL_FILE_ID.test(value), 'release file identity number invalid');

    return value;
  }

  const saved = finiteReleaseIdentityNumber(value);

  // A saved safe integer was never rounded; anything at or above 2^53 may have been.
  return Number.isSafeInteger(saved) && saved >= 0 ? String(saved) : saved;
}

// Same arithmetic as the runtime's number-valued mtimeMs and ctimeMs, so saved times stay comparable.
const statMilliseconds = (value: bigint): number =>
  Number(value / 1_000_000_000n) * 1e3 + Number(value % 1_000_000_000n) / 1e6;

export function releaseStatIdentity(stat: BigIntStats): ReleaseFileIdentity {
  return [
    String(stat.dev),
    String(stat.ino),
    Number(stat.size),
    statMilliseconds(stat.mtimeNs),
    statMilliseconds(stat.ctimeNs),
  ];
}

export function releaseRelative(value: unknown): string {
  requireRelease(
    isStringValue(value) &&
      value.length > 0 &&
      value.length <= 1024 &&
      !/[\\\p{Cc}]/u.test(value) &&
      !value.startsWith('/') &&
      value
        .split('/')
        .every(
          (part) =>
            part &&
            part !== '.' &&
            part !== '..' &&
            !/[<>:"|?*]/.test(part) &&
            !/[. ]$/.test(part) &&
            !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
        ),
    'invalid relative path',
  );

  return value;
}

export const releaseJSON = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

export const releaseDigest = (bytes: Parameters<ReturnType<typeof createHash>['update']>[0]): string =>
  createHash('sha256').update(bytes).digest('hex');

export function sameReleaseFileImage(left: BigIntStats, right: BigIntStats | undefined): boolean {
  return (
    right !== undefined &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs &&
    right.nlink === 1n &&
    right.isFile()
  );
}

export function readBoundedReleaseDescriptor(descriptor: number, size: number): Buffer {
  const buffer = Buffer.alloc(size + 1);
  let length = 0;

  while (length < buffer.length) {
    const count = readSync(descriptor, buffer, length, buffer.length - length, null);

    if (count === 0) break;
    length += count;
  }

  requireRelease(length === size, 'release file changed during read');

  return buffer.subarray(0, length);
}
/** One descriptor-owned, bounded byte image. Operation-specific authorization stays with the caller.
 */

export function readReleaseBytes(root: string, relative: string, limit = 8 * 1024 * 1024): Buffer {
  const file = releasePath(root, relative);

  return readReleaseFileBytes(file, limit, () => observeReleasePath(root, relative).stat);
}

export function readReleaseFileBytes(
  file: string,
  limit: number,
  currentStat: () => BigIntStats | undefined,
  observed?: BigIntStats,
): Buffer {
  requireRelease(
    Number.isSafeInteger(limit) && limit > 0 && limit <= 512 * 1024 * 1024,
    'release read byte bound invalid',
  );
  const descriptor = openSync(file, fileConstants.O_RDONLY | (fileConstants.O_NOFOLLOW ?? 0));

  return withWorkspaceDatabaseClose(
    descriptor,
    () => {
      const before = fstatSync(descriptor, { bigint: true });
      requireRelease(
        before.isFile() && before.nlink === 1n && before.size <= BigInt(limit),
        'release file unsafe or oversized',
      );
      requireRelease(
        observed === undefined || sameReleaseFileImage(observed, before),
        'release file changed before read',
      );
      const bytes = readBoundedReleaseDescriptor(descriptor, Number(before.size));
      requireRelease(
        sameReleaseFileImage(before, fstatSync(descriptor, { bigint: true })) &&
          sameReleaseFileImage(before, currentStat()),
        'release file changed during read',
      );

      return bytes;
    },
    closeSync,
    'Release byte read and descriptor close both failed',
  );
}

/**
 * The shared release namespace; no Host ledger or installation state is created here.
 */
export function releasePath(root: string, relative: string, allowMissing = false): string {
  return observeReleasePath(root, relative, allowMissing).file;
}

export function observeReleasePath(root: string, relative: string, allowMissing = false) {
  requireRelease(path.isAbsolute(root), 'absolute root required');
  const base = realpathSync(root);
  requireRelease(!lstatSync(root).isSymbolicLink(), 'linked root');
  let current = base;
  let stat: BigIntStats | undefined;

  for (const part of releaseRelative(relative).split('/')) {
    current = path.join(current, part);
    stat = lstatSync(current, { bigint: true, throwIfNoEntry: false });

    if (!stat) {
      requireRelease(allowMissing, 'path missing');
      continue;
    }

    requireRelease(
      !stat.isSymbolicLink() && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1n)),
      'linked or non-regular path',
    );
  }

  return { file: current, stat };
}

// Repository-root locator; one extra '..' level than the bin-file anchor because this module sits one directory deeper.
export const releaseRootDefault = fileURLToPath(new URL('../../../../', import.meta.url));

/** Reuse the named walk only for an immediate read during the same synchronous inventory. */
export function captureReleaseEntry(root: string, relative: string) {
  const current = () => observeReleasePath(root, relative);
  const { file, stat } = current();
  requireRelease(stat, 'path missing');

  return {
    stat,
    read(limit: number): Buffer {
      const exactIdentity = stat.dev !== 0n && stat.ino !== 0n;

      const bytes = readReleaseFileBytes(exactIdentity ? file : current().file, limit, () => current().stat, stat);
      requireRelease(sameReleaseFileImage(stat, current().stat), 'repair input changed during read');

      return bytes;
    },
  };
}

export function releaseDirectory(root: string, relative: string): string {
  requireRelease(
    path.isAbsolute(root) && lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink(),
    'root must be a real directory',
  );
  let current = realpathSync(root);

  for (const part of releaseRelative(relative).split('/')) {
    current = path.join(current, part);

    if (!existsSync(current)) mkdirSync(current);
    requireRelease(lstatSync(current).isDirectory() && !lstatSync(current).isSymbolicLink(), 'linked directory');
  }

  return current;
}

export const excluded = new Set(['node_modules', 'dist', 'coverage', '.pack-inspect']);

export const scratch = new Set([
  '.tmp',
  '.agent',
  'packages/agent/.tmp',
  'packages/agent/.agent',
  'packages/codex/.tmp',
]);

type ReleasePackFile = Record<string, unknown> & { path: string; size: number };

type ReleasePackEntry = Record<string, unknown> & { filename: string; files: ReleasePackFile[] };

/** Data-only projection; it grants no release or installation authority.
 */
export function parseReleasePackMetadata(value: unknown): [ReleasePackEntry] {
  requireRelease(isUnknownArray(value) && value.length === 1, 'release pack metadata invalid');
  const entry: unknown = value[0];
  requireRelease(
    isRecord(entry) && isStringValue(entry.filename) && isUnknownArray(entry.files),
    'release pack metadata invalid',
  );
  const files = entry.files.map(parseReleasePackFile);

  return [{ ...entry, filename: entry.filename, files }];
}

function parseReleasePackFile(value: unknown): ReleasePackFile {
  requireRelease(
    isRecord(value) &&
      isStringValue(value.path) &&
      isNumberValue(value.size) &&
      Number.isSafeInteger(value.size) &&
      value.size >= 0,
    'release pack file metadata invalid',
  );

  return { ...value, path: value.path, size: value.size };
}
