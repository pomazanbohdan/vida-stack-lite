import { expect, spyOn } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';
import { openRepositoryFixture, type RepositoryFixture } from './storage-admission-fresh-gate-fixture.ts';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import {
  acquireStorageReadAdmission,
  assertOnlyStorageAdmissionGate,
  type StorageReadAdmission,
} from '../../src/config/storage-read-admission.js';
import { inspectClosedWorkspaceDatabaseImage } from '../../src/config/project-upgrade-storage.js';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.js';

function nativePathString(file: fs.PathLike): string | undefined {
  if (file instanceof URL) return undefined;

  if (Buffer.isBuffer(file)) return undefined;

  return file;
}

function readSyncWithObserver(original: typeof fs.readSync, observe: (fd: number) => void): typeof fs.readSync {
  return function readSync(
    fd: number,
    buffer: NodeJS.ArrayBufferView,
    ...args: [options?: fs.ReadOptions | undefined] | [offset: number, length: number, position: number | bigint | null]
  ) {
    observe(fd);

    if (args.length === 3) {
      const [offset, length, position] = args;

      return original(fd, buffer, offset, length, position);
    }

    return original(fd, buffer, ...args);
  };
}

function lstatSyncWithIdentity(
  original: typeof fs.lstatSync,
  target: fs.PathLike,
  expectedDev: bigint,
  expectedIno: bigint,
): typeof fs.lstatSync {
  function lstatSync(file: fs.PathLike): fs.Stats;
  function lstatSync(
    file: fs.PathLike,
    options?: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry?: true | undefined },
  ): fs.Stats;
  function lstatSync(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry?: true | undefined },
  ): fs.BigIntStats;
  function lstatSync(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry: false },
  ): fs.Stats | undefined;
  function lstatSync(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry: false },
  ): fs.BigIntStats | undefined;
  function lstatSync(
    file: fs.PathLike,
    options: fs.StatOptions & { throwIfNoEntry?: true | undefined },
  ): fs.Stats | fs.BigIntStats;
  function lstatSync(file: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined;
  function lstatSync(file: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined {
    const stats = original(file, options);

    if (stats !== undefined && file === target && options?.bigint === true) {
      Object.defineProperties(stats, {
        dev: { configurable: true, enumerable: true, value: expectedDev, writable: true },
        ino: { configurable: true, enumerable: true, value: expectedIno, writable: true },
      });
    }

    return stats;
  }

  return lstatSync;
}

function nativeOpenFlagBits(flags: string | number): number | undefined {
  if (!Number.isSafeInteger(flags)) return undefined;

  return Number(flags);
}

type Access = ReturnType<typeof requireSafeRepositoryAccess>;

function checkObservation(
  fixture: RepositoryFixture,
  target: string,
  inspect: () => void,
  bytes: Buffer<ArrayBuffer>,
  access: Access,
) {
  let sidecarCasCreates = 0;
  const originalOpen = fs.openSync;

  const open = spyOn(fs, 'openSync').mockImplementation((file, flags, mode) => {
    const filePath = nativePathString(file);
    const flagBits = nativeOpenFlagBits(flags);

    if (
      filePath !== undefined &&
      /\.sqlite-(?:wal|shm|journal)\.cas\.lock$/u.test(filePath) &&
      flagBits !== undefined &&
      (flagBits & fs.constants.O_CREAT) !== 0
    )
      sidecarCasCreates++;

    return originalOpen(file, flags, mode);
  });

  try {
    if (access.provider === 'linux-proc-fd') {
      expect(access.fileExists(target + '-wal', 'CAS creation positive control')).toBe(false);
      expect(sidecarCasCreates).toBeGreaterThan(0);
      sidecarCasCreates = 0;
    }

    inspect();
    expect(sidecarCasCreates).toBe(0);

    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = path.join(fixture.root, target + suffix);
      writeFileSync(sidecar, 'retained SQLite sidecar', { flag: 'wx' });
      expect(inspect).toThrow(/sidecar (?:is present|remains)/u);
      expect(readFileSync(sidecar, 'utf8')).toBe('retained SQLite sidecar');
      expect(readFileSync(path.join(fixture.root, target))).toEqual(bytes);
      rmSync(sidecar);
    }

    expect(sidecarCasCreates).toBe(0);
  } finally {
    open.mockRestore();
  }
}

function checkWriter(fixture: RepositoryFixture, target: string, inspect: () => void, access: Access) {
  const sidecar = target + '-wal';
  const resource = path.posix.join(path.posix.dirname(sidecar), '.' + path.posix.basename(sidecar) + '.cas');
  access.withExclusiveLock(resource, 'retained sidecar writer', () => {
    const lock = path.join(fixture.root, resource + '.lock');
    const before = readFileSync(lock);
    expect(inspect).toThrow('active CAS writer');
    expect(readFileSync(lock)).toEqual(before);
  });
  const reclaim = path.join(fixture.root, resource + '.lock.reclaim');
  mkdirSync(reclaim);
  const owner = path.join(reclaim, 'owner.json');
  writeFileSync(owner, 'retained reclaim owner');
  expect(inspect).toThrow('CAS reclaim is active');
  expect(readFileSync(owner, 'utf8')).toBe('retained reclaim owner');
  rmSync(reclaim, { recursive: true });

  const quarantine = path.join(
    fixture.root,
    path.posix.dirname(resource),
    '.' + path.posix.basename(resource) + '.lock.' + randomUUID() + '.reclaimed',
  );

  writeFileSync(quarantine, 'retained sidecar quarantine');
  expect(inspect).toThrow('quarantine');
  expect(readFileSync(quarantine, 'utf8')).toBe('retained sidecar quarantine');
  rmSync(quarantine);
}

function injectJournal(fixture: RepositoryFixture, relative: string, inspect: () => void) {
  const sidecar = path.join(fixture.root, relative + '-journal');
  const identity = fs.lstatSync(path.join(fixture.root, relative), { bigint: true });
  const originalRead = fs.readSync;
  let injected = false;

  const read = spyOn(fs, 'readSync').mockImplementation(
    readSyncWithObserver(originalRead, (fd) => {
      const actual = fs.fstatSync(fd, { bigint: true });

      if (!injected && actual.dev === identity.dev && actual.ino === identity.ino) {
        writeFileSync(sidecar, 'journal appeared during database read', { flag: 'wx' });
        injected = true;
      }
    }),
  );

  try {
    expect(inspect).toThrow('database sidecar remains');
    expect(injected).toBe(true);
    expect(readFileSync(sidecar, 'utf8')).toBe('journal appeared during database read');
  } finally {
    read.mockRestore();
  }

  rmSync(sidecar);
}

export function sidecarObservation() {
  const deadlineAt = performance.now() + 5000;
  const fixture = openRepositoryFixture('storage-sidecar-observation-');
  let passed = false;

  try {
    const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
    lease.close();
    const relative = '.vida/closed.sqlite';
    const database = new Database(path.join(fixture.root, relative), { create: true });

    try {
      database.exec("CREATE TABLE retained(value TEXT); INSERT INTO retained VALUES('preserve me')");
    } finally {
      database.close(true);
    }

    const access = requireSafeRepositoryAccess(fixture.root);

    const inspectors = [
      {
        target: '.vida/storage-admission.v1.sqlite',
        inspect: () => {
          const admission = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
          admission.close();
        },
      },
      { target: relative, inspect: () => inspectClosedWorkspaceDatabaseImage(fixture.root, relative) },
    ];

    for (const { target, inspect } of inspectors) {
      const bytes = readFileSync(path.join(fixture.root, target));

      checkObservation(fixture, target, inspect, bytes, access);

      if (access.provider === 'linux-proc-fd') checkWriter(fixture, target, inspect, access);

      if (target === relative) injectJournal(fixture, relative, inspect);
      expect(readFileSync(path.join(fixture.root, target))).toEqual(bytes);
    }

    expect(performance.now()).toBeLessThan(deadlineAt);
    passed = true;
  } finally {
    if (passed && performance.now() < deadlineAt) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed or expired sidecar observation fixture: ' + fixture.root);
  }
}

function checkTables(database: Database) {
  expect(database.query<{ id: string; payload: string }, []>('SELECT id,payload FROM sqliteXledger').get()).toEqual({
    id: 'row-1',
    payload: 'preserve-me',
  });
  expect(database.query<{ id: string; payload: string }, []>('SELECT id,payload FROM SQLiteXarchive').get()).toEqual({
    id: 'row-2',
    payload: 'also-preserve',
  });
}

function expectSchemaFailure(run: () => void) {
  let failure: unknown;

  try {
    run();
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(Error);

  if (!(failure instanceof Error)) throw new Error('Expected rejection of extra gate table.');
  expect(failure.message).toBe('Project storage admission: storage gate schema is not the package-owned closed schema');
}

export function rejectTables() {
  const fixture = openRepositoryFixture('sqlite-prefix-storage-gate-');
  const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');
  let mutation: Database | undefined;
  let inspection: Database | undefined;
  let unexpectedAdmission: StorageReadAdmission | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const initialAdmission = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
    initialAdmission.close();
    const originalBytes = readFileSync(file);

    mutation = new Database(file);
    mutation.exec('CREATE TABLE sqliteXledger(id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    mutation.query('INSERT INTO sqliteXledger(id,payload) VALUES(?,?)').run('row-1', 'preserve-me');
    mutation.exec('CREATE TABLE SQLiteXarchive(id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    mutation.query('INSERT INTO SQLiteXarchive(id,payload) VALUES(?,?)').run('row-2', 'also-preserve');

    checkTables(mutation);
    mutation.close();
    mutation = undefined;
    const modifiedBytes = readFileSync(file);
    expect(modifiedBytes).not.toEqual(originalBytes);

    expectSchemaFailure(() => {
      unexpectedAdmission = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
    });
    expectSchemaFailure(() => assertOnlyStorageAdmissionGate(fixture.root, fixture.workspaceId));
    expect(readFileSync(file)).toEqual(modifiedBytes);
    inspection = new Database(file, { readonly: true });

    checkTables(inspection);
    inspection.close();
    inspection = undefined;
    expect(readFileSync(file)).toEqual(modifiedBytes);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          unexpectedAdmission?.close();

          return undefined;
        },
        () => {
          inspection?.close(true);

          return undefined;
        },
        () => {
          mutation?.close(true);

          return undefined;
        },
        () => {
          if (completed) rmSync(fixture.root, { recursive: true, force: true });
          else console.error(`Retained failed sqlite-prefix storage gate fixture: ${fixture.root}`);

          return undefined;
        },
      ],
      primaryFailure,
    );
  }
}

export function largeIdentity() {
  const fixture = openRepositoryFixture('large-stat-storage-gate-');
  const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');
  const expectedDev = 9_007_199_254_740_992n;
  const expectedIno = 9_007_199_254_740_993n;
  const originalStat = fs.lstatSync;

  const stats = spyOn(fs, 'lstatSync').mockImplementation(
    lstatSyncWithIdentity(originalStat, file, expectedDev, expectedIno),
  );

  let passed = false;

  try {
    const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
    lease.close();
    expect(readFileSync(file).length).toBeGreaterThan(0);
    passed = true;
  } finally {
    stats.mockRestore();

    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error(`Retained large stat storage gate fixture: ${fixture.root}`);
  }
}
