import { Database } from 'bun:sqlite';
import { closeSync, lstatSync, mkdtempSync, openSync, readSync, rmSync, rmdirSync, writeSync } from 'node:fs';
import { endianness, tmpdir } from 'node:os';
import path from 'node:path';
import {
  repositoryReadOnlyObservation,
  requireSafeRepositoryAccess,
  type VerifiedFileObservation,
} from './safe-repository-access.js';
import { openAdmittedWorkspaceDatabase, withWorkspaceDatabaseReadAdmission } from './storage-read-admission.js';
import {
  assertWorkspaceDatabaseRelativePath,
  closeNativeWorkspaceDatabase,
  queryWorkspaceRowUnknown,
  queryWorkspaceRowsUnknown,
  withWorkspaceDatabaseClose,
} from './workspace-database-raw.js';
import { isBooleanValue } from '../contracts/predicate-primitives.js';

export { assertWorkspaceDatabaseRelativePath, queryWorkspaceRowUnknown, queryWorkspaceRowsUnknown };

/** Every package caller supplies the exact workspace before opening an existing file. */
export function openExistingWorkspaceDatabase(
  repositoryRoot: string,
  relative: string,
  workspaceId: string,
  readonly: boolean,
  safeIntegers = false,
): Database {
  assertWorkspaceDatabaseRelativePath(relative);

  if (!isBooleanValue(readonly) || !isBooleanValue(safeIntegers))
    throw new Error('Workspace database: explicit boolean open options required');

  return openAdmittedWorkspaceDatabase(repositoryRoot, relative, workspaceId, readonly, safeIntegers);
}

const label = 'Workspace database inspection';
const indexPrefixLength = 96;
const nativeLittleEndian = endianness() === 'LE';

function requireSnapshot(condition: {} | null | undefined, message: string): asserts condition {
  if (!condition) throw new Error(label + ': ' + message);
}

function u32(bytes: Buffer, offset: number, littleEndian = nativeLittleEndian): number {
  return littleEndian ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
}

function walChecksum(bytes: Buffer, littleEndian: boolean): [number, number] {
  let first = 0;
  let second = 0;

  for (let offset = 0; offset < bytes.length; offset += 8) {
    first = (first + u32(bytes, offset, littleEndian) + second) >>> 0;
    second = (second + u32(bytes, offset + 4, littleEndian) + first) >>> 0;
  }

  return [first, second];
}

type WalCommit = { frames: number; identity: Buffer };

function requireWalCommitPages(prefix: Buffer): void {
  const encodedPageSize = nativeLittleEndian ? prefix.readUInt16LE(14) : prefix.readUInt16BE(14);
  const pageSize = encodedPageSize === 1 ? 65536 : encodedPageSize;
  requireSnapshot(
    pageSize >= 512 && (pageSize & (pageSize - 1)) === 0 && u32(prefix, 20) > 0,
    'WAL index commit shape differs',
  );
}

function walCommit(prefix: Buffer | null): WalCommit | null {
  if (prefix === null) return null;
  requireSnapshot(prefix.length === indexPrefixLength, 'WAL index prefix length differs');

  if (prefix.every((byte) => byte === 0)) return null;
  requireSnapshot(prefix.subarray(0, 48).equals(prefix.subarray(48)), 'WAL index headers disagree');
  requireSnapshot(
    u32(prefix, 0) === 3007000 && u32(prefix, 4) === 0 && prefix[12] === 1 && prefix[13]! <= 1,
    'WAL index header is unsupported',
  );
  const [first, second] = walChecksum(prefix.subarray(0, 40), nativeLittleEndian);
  requireSnapshot(first === u32(prefix, 40) && second === u32(prefix, 44), 'WAL index checksum differs');
  const frames = u32(prefix, 16);

  if (frames !== 0) requireWalCommitPages(prefix);
  // Scratch recovery has its own change counter. The committed extent, page
  // shape, checksum, and salt must still describe the captured WAL.

  return { frames, identity: prefix.subarray(13, 40) };
}

function requireRecoveredCommit(original: WalCommit | null, recovered: WalCommit | null): void {
  if (original === null) return;
  requireSnapshot((recovered?.frames ?? 0) === original.frames, 'WAL recovery differs from committed endpoint');

  if (original.frames !== 0) {
    requireSnapshot(recovered && recovered.identity.equals(original.identity), 'WAL recovery commit identity differs');
  }
}

function requireUnindexedWalTail(location: string, size: number, recoveredFrames: number): void {
  const walHeaderBytes = 32;
  const frameHeaderBytes = 24;
  const commitPrefixBytes = 16;
  requireSnapshot(size >= walHeaderBytes, 'unindexed WAL header is incomplete');
  const fd = openSync(location + '-wal', 'r');

  return withWorkspaceDatabaseClose(
    fd,
    () => {
      const header = Buffer.alloc(walHeaderBytes);
      requireSnapshot(
        readSync(fd, header, 0, header.length, 0) === header.length,
        'unindexed WAL header is incomplete',
      );
      const magic = header.readUInt32BE(0);
      requireSnapshot(
        (magic === 0x377f0682 || magic === 0x377f0683) && header.readUInt32BE(4) === 3007000,
        'unindexed WAL header is unsupported',
      );
      const pageSize = header.readUInt32BE(8);
      requireSnapshot(
        pageSize >= 512 && pageSize <= 65536 && (pageSize & (pageSize - 1)) === 0,
        'unindexed WAL page size is invalid',
      );
      const [first, second] = walChecksum(header.subarray(0, 24), magic === 0x377f0682);
      requireSnapshot(
        first === header.readUInt32BE(24) && second === header.readUInt32BE(28),
        'unindexed WAL header checksum differs',
      );
      const frameBytes = frameHeaderBytes + pageSize;
      const firstUnrecovered = walHeaderBytes + recoveredFrames * frameBytes;
      requireSnapshot(firstUnrecovered <= size, 'unindexed WAL recovered extent is invalid');
      const salt = header.subarray(16, 24);
      const prefix = Buffer.alloc(commitPrefixBytes);
      // SQLite recovery stops at the first invalid frame. Earlier-generation
      // frames can survive reset and are excluded by their salt.

      for (let offset = firstUnrecovered; offset + 8 <= size; offset += frameBytes) {
        const length = Math.min(prefix.length, size - offset);
        requireSnapshot(readSync(fd, prefix, 0, length, offset) === length, 'unindexed WAL frame prefix is incomplete');
        requireSnapshot(
          prefix.readUInt32BE(4) === 0 || (length === prefix.length && !prefix.subarray(8).equals(salt)),
          'unindexed WAL contains an unverified commit after recovery',
        );
      }
    },
    closeSync,
    'unindexed WAL observation and close failed',
  );
}

function sameMember(first: VerifiedFileObservation | null, next: VerifiedFileObservation | null): boolean {
  if (first === null || next === null) return first === next;

  return first.version === next.version && first.size === next.size && first.sha256 === next.sha256;
}

type SnapshotEvidence = {
  main: VerifiedFileObservation;
  wal: VerifiedFileObservation | null;
  rollback: VerifiedFileObservation | null;
  index: Buffer | null;
  indexIdentity: string | null;
};

function sameSnapshot(first: SnapshotEvidence, next: SnapshotEvidence): boolean {
  return (
    sameMember(first.main, next.main) &&
    sameMember(first.wal, next.wal) &&
    sameMember(first.rollback, next.rollback) &&
    first.indexIdentity === next.indexIdentity &&
    (first.index === null || next.index === null ? first.index === next.index : first.index.equals(next.index))
  );
}

function writeChunk(fd: number, bytes: Buffer): void {
  let offset = 0;

  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset, null);
    requireSnapshot(written > 0, 'scratch SQLite copy write was incomplete');
    offset += written;
  }
}

function createObserver(root: string, relative: string) {
  const access = requireSafeRepositoryAccess(root);
  const observation = repositoryReadOnlyObservation(access);
  const capture = access.observeVerifiedCaptureFile;
  const prefix = access.readVerifiedCapturePrefix;
  requireSnapshot(capture && prefix, 'provider lacks verified streaming and prefix reads');
  const parentRelative = path.posix.dirname(relative);
  const parent = access.directoryIdentity(parentRelative, label);
  const walPath = relative + '-wal';
  const shmPath = relative + '-shm';
  const journalPath = relative + '-journal';

  function identity(target: string): string {
    const stat = lstatSync(path.join(access.repository_root, target), { bigint: true });
    requireSnapshot(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n, 'unsafe original SQLite member');

    return [stat.dev, stat.ino, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
  }

  function member(target: string, destination?: string): VerifiedFileObservation {
    if (!destination) return capture!(target, label);
    const fd = openSync(destination, 'wx', 0o600);

    return withWorkspaceDatabaseClose(
      fd,
      () => capture!(target, label, (chunk) => writeChunk(fd, chunk)),
      closeSync,
      'workspace SQLite copy and file close failed',
    );
  }

  function rollbackJournal(): VerifiedFileObservation | null {
    if (!observation.fileExists(journalPath, label)) return null;
    const journal = member(journalPath);

    if (journal.size === 0) return journal;
    requireSnapshot(journal.size >= 28, 'rollback journal header is incomplete');
    const header = prefix!(journalPath, label, 28);
    requireSnapshot(identity(journalPath) === journal.version, 'rollback journal identity changed');
    requireSnapshot(
      header.every((byte) => byte === 0),
      'rollback journal remains active or unknown',
    );

    return journal;
  }

  function index(): Pick<SnapshotEvidence, 'index' | 'indexIdentity'> {
    if (!observation.fileExists(shmPath, label)) return { index: null, indexIdentity: null };
    const indexIdentity = identity(shmPath);
    const index = prefix!(shmPath, label, indexPrefixLength);
    requireSnapshot(identity(shmPath) === indexIdentity, 'WAL index identity changed');

    return { index, indexIdentity };
  }

  function requireMember(target: string, expected: string | null): void {
    requireSnapshot(observation.fileExists(target, label) === (expected !== null), 'SQLite member presence changed');

    if (expected !== null) requireSnapshot(identity(target) === expected, 'SQLite member identity changed');
  }

  return {
    capture(destination?: string): SnapshotEvidence {
      let evidence: SnapshotEvidence;

      if (destination) {
        const rollback = rollbackJournal();
        const main = member(relative, destination);
        const wal = observation.fileExists(walPath, label) ? member(walPath, destination + '-wal') : null;
        evidence = { main, wal, rollback, ...index() };
      } else {
        const seenIndex = index();
        const wal = observation.fileExists(walPath, label) ? member(walPath) : null;
        evidence = { main: member(relative), wal, rollback: rollbackJournal(), ...seenIndex };
      }

      requireSnapshot(access.directoryIdentity(parentRelative, label) === parent, 'SQLite parent changed');
      requireMember(relative, evidence.main.version);
      requireMember(walPath, evidence.wal?.version ?? null);
      requireMember(shmPath, evidence.indexIdentity);
      requireMember(journalPath, evidence.rollback?.version ?? null);

      return evidence;
    },
  };
}

function recoveredCommit(location: string): WalCommit | null {
  const index = location + '-shm';

  if (!lstatSync(index, { throwIfNoEntry: false })) return null;
  const fd = openSync(index, 'r');

  return withWorkspaceDatabaseClose(
    fd,
    () => {
      const prefix = Buffer.alloc(indexPrefixLength);
      requireSnapshot(
        readSync(fd, prefix, 0, prefix.length, 0) === prefix.length,
        'recovered WAL index prefix is incomplete',
      );

      return walCommit(prefix);
    },
    closeSync,
    'recovered WAL index observation and close failed',
  );
}

function removeScratch(directory: string): void {
  const base = path.join(directory, 'snapshot.sqlite');

  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(base + suffix, { force: true });
  rmdirSync(directory);
}

/** Read the complete Workspace projection from a private SQLite copy. */
export function inspectWorkspaceDatabaseSnapshot<T>(
  root: string,
  relative: string,
  workspaceId: string,
  inspect: (database: Database) => T,
): T {
  return withWorkspaceDatabaseReadAdmission(root, workspaceId, relative, () => {
    const observer = createObserver(root, relative);
    const scratch = mkdtempSync(path.join(tmpdir(), 'vida-host-inspection-'));

    return withWorkspaceDatabaseClose(
      scratch,
      () => {
        const location = path.join(scratch, 'snapshot.sqlite');
        const first = observer.capture(location);
        const committed = walCommit(first.index);
        requireSnapshot(sameSnapshot(first, observer.capture()), 'SQLite image changed before projection');
        const copy = new Database(location, { create: false, readonly: true, readwrite: false, strict: true });

        return withWorkspaceDatabaseClose(
          copy,
          () => {
            const result = copy
              .transaction(() => {
                const checked = copy.query<{ quick_check: string }, []>('PRAGMA quick_check').all();
                requireSnapshot(
                  checked.length === 1 && checked[0]?.quick_check === 'ok',
                  'SQLite integrity check failed',
                );
                const recovered = recoveredCommit(location);

                if (committed === null && first.wal && first.wal.size > 0) {
                  requireUnindexedWalTail(location, first.wal.size, recovered?.frames ?? 0);
                } else {
                  requireRecoveredCommit(committed, recovered);
                }

                return inspect(copy);
              })
              .deferred();

            requireSnapshot(sameSnapshot(first, observer.capture()), 'SQLite image changed during projection');

            return result;
          },
          closeNativeWorkspaceDatabase,
          'workspace SQLite inspection and private database close failed',
        );
      },
      removeScratch,
      'workspace SQLite inspection and scratch cleanup failed',
    );
  });
}
