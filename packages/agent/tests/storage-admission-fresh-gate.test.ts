import { describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { deriveWorkspaceId } from '../src/workspace-identity.js';
import { loadRuntimeConfig } from '../src/config/runtime-config.js';
import {
  acquireStorageReadAdmission,
  assertOnlyStorageAdmissionGate,
  assertWorkspaceDatabaseAdmission,
  closeWorkspaceDatabaseWithAdmission,
  openAdmittedWorkspaceDatabase,
  openDatabaseWithStorageAdmission,
  openExistingWorkspaceDatabaseWithAdmission,
  type StorageReadAdmission,
  withExclusiveStorageAdmission,
  withExclusiveInitConfigAdmission,
  withExclusiveServiceOperationAdmission,
} from '../src/config/storage-read-admission.js';
import { inspectWorkspaceDatabaseSnapshot } from '../src/config/workspace-database.js';
import {
  closeNativeWorkspaceDatabase,
  openUnadmittedWorkspaceDatabase,
  retryPendingWorkspaceDatabaseCloses,
} from '../src/config/workspace-database-raw.js';
import { inspectClosedWorkspaceDatabaseImage } from '../src/config/project-upgrade-storage.js';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.js';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';

interface RepositoryFixture {
  readonly root: string;
  readonly workspaceId: string;
}

function spyOnNativeDatabaseMethod<Method extends 'close' | 'exec'>(method: Method) {
  const spy = spyOn(Database.prototype, method);
  const original = spy.getMockImplementation();

  if (original === undefined) {
    spy.mockRestore();
    throw new Error('Native SQLite method unavailable for the test: ' + method);
  }

  return { spy, original };
}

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

async function rejectedError(operation: Promise<unknown>): Promise<Error> {
  const reason = await rejectionReason(operation);

  if (!(reason instanceof Error)) throw new Error('Expected the operation to reject with an Error.');

  return reason;
}

function includesError(error: Error, target: Error): boolean {
  return countError(error, target) > 0;
}

function countError(error: Error, target: Error): number {
  if (error === target) return 1;

  if (!(error instanceof AggregateError)) return 0;
  const nestedErrors: unknown = Object.getOwnPropertyDescriptor(error, 'errors')?.value;

  if (!Array.isArray(nestedErrors)) return 0;
  const causes: readonly unknown[] = nestedErrors;
  let count = 0;

  for (const nested of causes) if (nested instanceof Error) count += countError(nested, target);

  return count;
}

function includesExpiredMessage(error: Error): boolean {
  if (/expired/u.test(error.message)) return true;

  if (!(error instanceof AggregateError)) return false;
  const nestedErrors: unknown = error.errors;

  if (!Array.isArray(nestedErrors)) return false;

  return nestedErrors.some((nested) => nested instanceof Error && includesExpiredMessage(nested));
}

test.each([
  ['missing', null, 'existing storage gate is unavailable'],
  ['empty', Buffer.alloc(0), 'existing storage gate is empty'],
] as const)('workspace inspection preserves a %s storage gate', (_kind, gateBefore, message) => {
  const fixture = openRepositoryFixture('read-only-existing-gate-');
  let passed = false;

  try {
    const directory = path.join(fixture.root, '.vida');
    const gate = path.join(directory, 'storage-admission.v1.sqlite');

    if (gateBefore) writeFileSync(gate, gateBefore, { flag: 'wx' });
    const relative = '.vida/source.sqlite';
    const source = path.join(fixture.root, relative);
    const database = new Database(source, { create: true });

    try {
      database.exec('CREATE TABLE proof (value INTEGER); INSERT INTO proof VALUES (1)');
    } finally {
      database.close(true);
    }

    const filesBefore = fs.readdirSync(directory);
    const sourceBefore = readFileSync(source);
    let observed = false;
    expect(() =>
      inspectWorkspaceDatabaseSnapshot(fixture.root, relative, fixture.workspaceId, () => {
        observed = true;
      }),
    ).toThrow(message);
    expect(observed).toBe(false);
    expect(readFileSync(source)).toEqual(sourceBefore);
    expect(fs.readdirSync(directory)).toEqual(filesBefore);
    expect(fs.existsSync(gate) ? readFileSync(gate) : null).toEqual(gateBefore);
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed read-only gate fixture: ' + fixture.root);
  }
});

test('init config exclusive admission holds across await and releases after throw', async () => {
  const fixture = openRepositoryFixture('init-config-exclusive-');
  let passed = false;
  let expired: (() => void) | undefined;

  try {
    const source = new Database(path.join(fixture.root, '.vida', 'source.sqlite'), { create: true });
    source.close(true);
    const failure = new Error('init operation failed');
    await Promise.resolve(
      expect(
        withExclusiveInitConfigAdmission(fixture.root, fixture.workspaceId, async ({ assertActive }) => {
          expired = assertActive;
          await Promise.resolve();
          assertActive();
          expect(() =>
            openAdmittedWorkspaceDatabase(fixture.root, '.vida/source.sqlite', fixture.workspaceId, true),
          ).toThrow();
          throw failure;
        }),
      ).rejects.toBe(failure),
    );
    expect(expired).toBeDefined();
    expect(() => expired?.()).toThrow('exclusive admission capability expired');
    const reader = openAdmittedWorkspaceDatabase(fixture.root, '.vida/source.sqlite', fixture.workspaceId, true);
    closeWorkspaceDatabaseWithAdmission(reader);
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed init config exclusive fixture: ' + fixture.root);
  }
});

test('pre-open validation rereads state under admission before database construction', () => {
  const fixture = openRepositoryFixture('init-config-preopen-');
  let passed = false;

  try {
    const marker = path.join(fixture.root, '.vida', 'pending');
    const target = path.join(fixture.root, '.vida', 'not-created.sqlite');
    writeFileSync(marker, 'old');
    const expected = readFileSync(marker, 'utf8');
    writeFileSync(marker, 'new');
    let opened = false;
    expect(() =>
      openDatabaseWithStorageAdmission(
        fixture.root,
        fixture.workspaceId,
        '.vida/not-created.sqlite',
        (capture) => {
          opened = true;
          const db = new Database(target, { create: true });
          capture(db);

          return db;
        },
        () => {
          if (readFileSync(marker, 'utf8') !== expected) throw new Error('stale configuration');
        },
      ),
    ).toThrow('stale configuration');
    expect(opened).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
    const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/not-created.sqlite');
    lease.close();
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed init config pre-open fixture: ' + fixture.root);
  }
});

test('pre-open validation rejects thenables before constructing the source database', () => {
  const fixture = openRepositoryFixture('init-config-async-validation-');
  let passed = false;

  try {
    const target = path.join(fixture.root, '.vida', 'not-created.sqlite');
    let opened = false;

    const open = (capture: (database: Database) => void) => {
      opened = true;
      const database = new Database(target, { create: true });
      capture(database);

      return database;
    };

    expect(() =>
      callWithUntrustedArguments(openDatabaseWithStorageAdmission, [
        fixture.root,
        fixture.workspaceId,
        '.vida/not-created.sqlite',
        open,
        () => Promise.resolve(),
      ]),
    ).toThrow('pre-open validation must be synchronous');
    expect(opened).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
    const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/not-created.sqlite');
    lease.close();
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed async pre-open fixture: ' + fixture.root);
  }
});

test('init admission creates only the gate on a fresh root', async () => {
  const fixture = openRepositoryFixture('init-config-fresh-root-');
  let passed = false;

  try {
    fs.rmdirSync(path.join(fixture.root, '.vida'));
    expect(fs.existsSync(path.join(fixture.root, '.vida'))).toBe(false);
    await withExclusiveInitConfigAdmission(fixture.root, fixture.workspaceId, async ({ assertActive }) => {
      await Promise.resolve();
      assertActive();
    });
    expect(fs.readdirSync(path.join(fixture.root, '.vida'))).toEqual(['storage-admission.v1.sqlite']);
    assertOnlyStorageAdmissionGate(fixture.root, fixture.workspaceId);
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed fresh init admission fixture: ' + fixture.root);
  }
});

test('storage sidecar observations avoid CAS writes and preserve retained contention evidence', () => {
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

      if (access.provider === 'linux-proc-fd') {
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

      if (target === relative) {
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

      expect(readFileSync(path.join(fixture.root, target))).toEqual(bytes);
    }

    expect(performance.now()).toBeLessThan(deadlineAt);
    passed = true;
  } finally {
    if (passed && performance.now() < deadlineAt) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed or expired sidecar observation fixture: ' + fixture.root);
  }
});

describe('fresh storage admission gate', () => {
  test('initializes the exact fresh zero-byte gate and retains a valid gate on reopen', () => {
    const fixture = openRepositoryFixture('fresh-storage-gate-');

    try {
      const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');
      const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      lease.close();
      const initialBytes = readFileSync(file);
      expect(initialBytes.length).toBeGreaterThan(0);
      const again = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      again.close();
      expect(readFileSync(file)).toEqual(initialBytes);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('rejects a non-reserved sqliteX user table from the closed gate schema without changing its state', () => {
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
      expect(mutation.query<{ id: string; payload: string }, []>('SELECT id,payload FROM sqliteXledger').get()).toEqual(
        { id: 'row-1', payload: 'preserve-me' },
      );
      expect(
        mutation.query<{ id: string; payload: string }, []>('SELECT id,payload FROM SQLiteXarchive').get(),
      ).toEqual({ id: 'row-2', payload: 'also-preserve' });
      mutation.close();
      mutation = undefined;
      const modifiedBytes = readFileSync(file);
      expect(modifiedBytes).not.toEqual(originalBytes);

      let acquireFailure: unknown;

      try {
        unexpectedAdmission = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      } catch (error) {
        acquireFailure = error;
      }

      if (unexpectedAdmission) {
        unexpectedAdmission.close();
        unexpectedAdmission = undefined;
      }

      expect(acquireFailure).toBeInstanceOf(Error);

      if (!(acquireFailure instanceof Error)) throw new Error('Expected acquisition to reject the extra gate table.');
      expect(acquireFailure.message).toBe(
        'Project storage admission: storage gate schema is not the package-owned closed schema',
      );

      let inspectionFailure: unknown;

      try {
        assertOnlyStorageAdmissionGate(fixture.root, fixture.workspaceId);
      } catch (error) {
        inspectionFailure = error;
      }

      expect(inspectionFailure).toBeInstanceOf(Error);

      if (!(inspectionFailure instanceof Error))
        throw new Error('Expected upgrade inspection to reject the extra gate table.');
      expect(inspectionFailure.message).toBe(
        'Project storage admission: storage gate schema is not the package-owned closed schema',
      );

      expect(readFileSync(file)).toEqual(modifiedBytes);
      inspection = new Database(file, { readonly: true });
      expect(
        inspection.query<{ id: string; payload: string }, []>('SELECT id,payload FROM sqliteXledger').get(),
      ).toEqual({ id: 'row-1', payload: 'preserve-me' });
      expect(
        inspection.query<{ id: string; payload: string }, []>('SELECT id,payload FROM SQLiteXarchive').get(),
      ).toEqual({ id: 'row-2', payload: 'also-preserve' });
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
  });

  test('matches exact large stat identities while initializing the real zero-byte gate', () => {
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
  });

  test('completes an existing exact zero-byte gate without recreating source storage', () => {
    const fixture = openRepositoryFixture('interrupted-storage-gate-');
    const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');

    try {
      writeFileSync(file, '', { flag: 'wx' });
      const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      lease.close();
      expect(readFileSync(file).length).toBeGreaterThan(0);
      expect(() => readFileSync(path.join(fixture.root, '.vida/unused.sqlite'))).toThrow();
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('denies a persisted one-page empty database without changing its bytes', () => {
    const fixture = openRepositoryFixture('malformed-storage-gate-');
    const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');

    try {
      const malformed = new Database(file);
      malformed.exec('CREATE TABLE transient_gate_probe(value TEXT); DROP TABLE transient_gate_probe;');
      malformed.close();
      const before = readFileSync(file);
      expect(() => acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite')).toThrow(
        /zero-byte gate preimage/u,
      );
      expect(readFileSync(file)).toEqual(before);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('denies a different workspace identity and gate sidecars', () => {
    const fixture = openRepositoryFixture('storage-gate-identity-');
    const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');

    try {
      const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      lease.close();
      const before = readFileSync(file);
      expect(() => acquireStorageReadAdmission(fixture.root, 'd'.repeat(64), '.vida/unused.sqlite')).toThrow(
        /gate identity differs/u,
      );
      expect(readFileSync(file)).toEqual(before);
      writeFileSync(file + '-wal', 'unexpected sidecar', { flag: 'wx' });
      expect(() => acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite')).toThrow(
        /gate sidecar is present/u,
      );
      expect(readFileSync(file)).toEqual(before);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('expires a closing read lease and retries its exact gate before a new read owner', () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-reader-close-retry-');
    const relative = '.vida/unused.sqlite';
    writeFileSync(path.join(fixture.root, relative), '', { flag: 'wx' });
    const admission = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
    const firstCloseError = new Error('injected reader close interruption');
    const secondCloseError = new Error('injected reader retry interruption');
    let gate: Database | undefined;
    let next: StorageReadAdmission | undefined;
    let closeAttempts = 0;
    let closed = false;
    let passed = false;
    let bodyError: unknown;
    const cleanupErrors: unknown[] = [];
    // Interrupt before native close, to qualify cleanup custody rather than native I/O failure.

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      // oxlint-disable-next-line typescript/no-this-alias -- Capture the exact native handle for cleanup custody.
      gate ??= this;

      if (this === gate) {
        closeAttempts += 1;

        if (closeAttempts === 1) throw firstCloseError;

        if (closeAttempts === 2) throw secondCloseError;
      }

      const result = originalClose.call(this, force);

      if (this === gate) closed = true;

      return result;
    });

    try {
      expect(() => admission.close()).toThrow(/cleanup custody/u);
      expect(closeAttempts).toBe(1);
      expect(() => openExistingWorkspaceDatabaseWithAdmission(fixture.root, relative, admission, false)).toThrow(
        /invalid or expired/u,
      );
      expect(readFileSync(path.join(fixture.root, relative))).toEqual(Buffer.alloc(0));
      expect(() => {
        next = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
      }).toThrow(/pending workspace database closes/u);
      expect(next).toBeUndefined();
      expect(closeAttempts).toBe(2);
      expect(closed).toBe(false);
      next = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
      expect(closed).toBe(true);
      expect(closeAttempts).toBe(3);
      expect(() => openExistingWorkspaceDatabaseWithAdmission(fixture.root, relative, admission, false)).toThrow(
        /invalid or expired/u,
      );
      next.close();
      expect(closeAttempts).toBe(3);
      passed = true;
    } catch (error) {
      bodyError = error;
    } finally {
      closeSpy.mockRestore();

      for (const owned of [admission, next]) {
        try {
          owned?.close();
        } catch (error) {
          cleanupErrors.push(error);
        }
      }

      if (passed && cleanupErrors.length === 0 && process.hrtime.bigint() - started < 5_000_000_000n) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained reader close fixture after cleanup failure: ${fixture.root}`);
        }
      } else console.error(`Retained failed or expired reader close fixture: ${fixture.root}`);
    }

    if (bodyError !== undefined && cleanupErrors.length)
      throw new AggregateError([bodyError, ...cleanupErrors], 'reader close test and cleanup failed');

    if (bodyError !== undefined) throw bodyError;

    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'reader close fixture cleanup failed');
  });

  test('retries a paired source and gate close once per cleanup pass before admitting a new reader', () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-paired-close-retry-');
    const relative = '.vida/paired.sqlite';
    writeFileSync(path.join(fixture.root, relative), '', { flag: 'wx' });
    let source: Database | undefined;
    const sourceCloseError = new Error('injected paired source close interruption');
    const gateCloseError = new Error('injected paired gate close interruption');
    let gate: Database | undefined;
    let sourceCloseAttempts = 0;
    let gateCloseAttempts = 0;
    let sourceClosed = false;
    let gateClosed = false;
    let reader: StorageReadAdmission | undefined;
    let passed = false;
    let bodyError: unknown;
    const cleanupErrors: unknown[] = [];
    const closeOrder: string[] = [];
    const deferredBegins: Database[] = [];
    // Inject before Bun's native close call to exercise paired cleanup ordering and custody.

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      if (this === source) {
        sourceCloseAttempts += 1;

        if (sourceCloseAttempts === 1) {
          closeOrder.push('source-interrupted');
          throw sourceCloseError;
        }
      }

      if (this === gate) {
        gateCloseAttempts += 1;

        if (gateCloseAttempts <= 2) {
          closeOrder.push(`gate-interrupted-${gateCloseAttempts}`);
          throw gateCloseError;
        }
      }

      const result = originalClose.call(this, force);

      if (this === source) {
        sourceClosed = true;
        closeOrder.push('source-closed');
      }

      if (this === gate) {
        gateClosed = true;
        closeOrder.push('gate-closed');
      }

      return result;
    });

    const { spy: execSpy, original: originalExec } = spyOnNativeDatabaseMethod('exec');
    execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
      if (sql.trim().toUpperCase() === 'BEGIN DEFERRED') {
        // oxlint-disable-next-line typescript/no-this-alias -- Capture the exact admission handle at BEGIN DEFERRED.
        gate ??= this;
        deferredBegins.push(this);
      }

      return originalExec.call(this, sql, ...bindings);
    });

    try {
      source = openAdmittedWorkspaceDatabase(fixture.root, relative, fixture.workspaceId, false);
      const ownedSource = source;
      expect(gate).toBeDefined();
      expect(deferredBegins).toHaveLength(1);
      expect(deferredBegins[0]).toBe(gate);
      let sourceFailure: unknown;

      try {
        closeWorkspaceDatabaseWithAdmission(source);
      } catch (error) {
        sourceFailure = error;
      }

      expect(sourceFailure).toBeInstanceOf(AggregateError);

      if (!(sourceFailure instanceof AggregateError))
        throw new Error('expected paired source close error', { cause: sourceFailure });
      expect(sourceFailure.errors).toContain(sourceCloseError);
      expect(sourceCloseAttempts).toBe(1);
      expect(sourceClosed).toBe(false);
      expect(gateCloseAttempts).toBe(0);
      expect(gateClosed).toBe(false);
      expect(gate!.inTransaction).toBe(true);
      expect(gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);
      expect(source.query<{ value: number }, []>('SELECT 1 AS value').get()?.value).toBe(1);
      expect(() => assertWorkspaceDatabaseAdmission(ownedSource, fixture.root, relative, fixture.workspaceId)).toThrow(
        /lacks a live paired admission lease/u,
      );

      const firstReaderBegins = deferredBegins.length;
      expect(() => {
        reader = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
      }).toThrow(/pending workspace database closes remain unresolved/u);
      expect(reader).toBeUndefined();
      expect(closeOrder).toEqual(['source-interrupted', 'source-closed', 'gate-interrupted-1']);
      expect(sourceCloseAttempts).toBe(2);
      expect(sourceClosed).toBe(true);
      expect(gateCloseAttempts).toBe(1);
      expect(gateClosed).toBe(false);
      expect(deferredBegins).toHaveLength(firstReaderBegins);
      expect(gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);

      expect(() => {
        reader = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
      }).toThrow(/pending workspace database closes remain unresolved/u);
      expect(reader).toBeUndefined();
      expect(closeOrder).toEqual(['source-interrupted', 'source-closed', 'gate-interrupted-1', 'gate-interrupted-2']);
      expect(sourceCloseAttempts).toBe(2);
      expect(gateCloseAttempts).toBe(2);
      expect(gateClosed).toBe(false);
      expect(deferredBegins).toHaveLength(firstReaderBegins);

      reader = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
      expect(closeOrder).toEqual([
        'source-interrupted',
        'source-closed',
        'gate-interrupted-1',
        'gate-interrupted-2',
        'gate-closed',
      ]);
      expect(sourceCloseAttempts).toBe(2);
      expect(gateCloseAttempts).toBe(3);
      expect(gateClosed).toBe(true);
      expect(deferredBegins).toHaveLength(firstReaderBegins + 1);
      reader.close();
      reader = undefined;
      expect(sourceCloseAttempts).toBe(2);
      expect(gateCloseAttempts).toBe(3);
      passed = true;
    } catch (error) {
      bodyError = error;
    } finally {
      closeSpy.mockRestore();
      execSpy.mockRestore();

      if (source || !gateClosed) {
        try {
          if (source) closeWorkspaceDatabaseWithAdmission(source);
          else if (gate) closeNativeWorkspaceDatabase(gate);
          gateClosed = true;
        } catch (error) {
          cleanupErrors.push(error);
        }
      }

      try {
        reader?.close();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (passed && cleanupErrors.length === 0 && process.hrtime.bigint() - started < 5_000_000_000n) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained paired close fixture after cleanup failure: ${fixture.root}`);
        }
      } else console.error(`Retained failed or expired paired close fixture: ${fixture.root}`);
    }

    if (bodyError !== undefined && cleanupErrors.length)
      throw new AggregateError([bodyError, ...cleanupErrors], 'paired close test and cleanup failed');

    if (bodyError !== undefined) throw bodyError;

    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'paired close fixture cleanup failed');
  });

  test('retains an exclusive gate handle after close faults and retries it before another owner', async () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-gate-close-retry-');
    const initialized = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
    initialized.close();

    const firstCloseError = new Error('injected first exclusive gate close interruption');
    const secondCloseError = new Error('injected second exclusive gate close interruption');
    const exclusiveBegins: Database[] = [];
    let gateHandle: Database | undefined;
    let armed = false;
    let gateCloseAttempts = 0;
    let gateClosed = false;
    let ownerChecks = 0;
    let operationCalls = 0;
    let savedProof: { readonly owner: string; assertActive(this: void): void } | undefined;
    let bodyError: unknown;
    const cleanupErrors: unknown[] = [];
    let passed = false;

    // This fault is injected before the native close call; it tests handle custody, not a native I/O close fault.

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      if (armed) {
        // oxlint-disable-next-line typescript/no-this-alias -- Capture the exact owned native handle after arming.
        if (!gateHandle) gateHandle = this;

        if (this === gateHandle) {
          gateCloseAttempts += 1;

          if (gateCloseAttempts === 1) throw firstCloseError;

          if (gateCloseAttempts === 2) throw secondCloseError;
        }
      }

      const result = originalClose.call(this, force);

      if (this === gateHandle) gateClosed = true;

      return result;
    });

    const { spy: execSpy, original: originalExec } = spyOnNativeDatabaseMethod('exec');
    execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
      if (sql.trim().toUpperCase() === 'BEGIN EXCLUSIVE') exclusiveBegins.push(this);

      return originalExec.call(this, sql, ...bindings);
    });

    const verifyOwner = () => {
      ownerChecks += 1;

      return 'held service-operation owner';
    };

    const invoke = (operation: () => Promise<void>) =>
      withExclusiveServiceOperationAdmission(fixture.root, fixture.workspaceId, verifyOwner, async (proof) => {
        operationCalls += 1;
        await operation();
        proof.assertActive();
      });

    try {
      const firstAttempt = withExclusiveServiceOperationAdmission(
        fixture.root,
        fixture.workspaceId,
        verifyOwner,
        async (proof) => {
          operationCalls += 1;
          savedProof = proof;
          armed = true;
        },
      );

      await expectRejection(firstAttempt, /injected first exclusive gate close interruption/u);
      expect(await rejectionReason(firstAttempt)).toBe(firstCloseError);
      expect(gateHandle).toBeDefined();
      expect(gateCloseAttempts).toBe(1);
      expect(gateClosed).toBe(false);
      expect(gateHandle!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);
      expect(() => savedProof!.assertActive()).toThrow(/capability expired/u);
      expect(exclusiveBegins).toHaveLength(1);
      expect(exclusiveBegins[0]).toBe(gateHandle);

      const ownerChecksBeforeRetry = ownerChecks;
      const callbacksBeforeRetry = operationCalls;
      const retryAttempt = invoke(async () => {});

      const retryReason = await rejectedError(retryAttempt);

      await expectRejection(retryAttempt, /pending.*(?:close|cleanup)|(?:close|cleanup).*pending/u);

      expect(includesError(retryReason, secondCloseError)).toBe(true);
      expect(gateCloseAttempts).toBe(2);
      expect(gateClosed).toBe(false);
      expect(ownerChecks).toBe(ownerChecksBeforeRetry);
      expect(operationCalls).toBe(callbacksBeforeRetry);
      expect(exclusiveBegins).toHaveLength(1);
      expect(exclusiveBegins[0]).toBe(gateHandle);
      expect(gateHandle!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);

      await invoke(async () => {
        expect(gateCloseAttempts).toBe(3);
        expect(gateClosed).toBe(true);
      });
      expect(gateCloseAttempts).toBe(3);
      expect(exclusiveBegins).toHaveLength(2);

      await invoke(async () => {
        expect(gateCloseAttempts).toBe(3);
      });
      expect(gateCloseAttempts).toBe(3);
      expect(exclusiveBegins).toHaveLength(3);
      passed = true;
    } catch (error) {
      bodyError = error;
    } finally {
      armed = false;
      closeSpy.mockRestore();
      execSpy.mockRestore();

      if (gateHandle && !gateClosed) {
        try {
          closeNativeWorkspaceDatabase(gateHandle);
          gateClosed = true;
        } catch (error) {
          cleanupErrors.push(error);
        }
      }

      const withinDeadline = process.hrtime.bigint() - started < 5_000_000_000n;

      if (passed && cleanupErrors.length === 0 && withinDeadline) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained storage gate fixture after cleanup failure: ${fixture.root}`);
        }
      } else {
        console.error(`Retained failed, expired, or unclosed storage gate fixture: ${fixture.root}`);
      }
    }

    if (bodyError !== undefined && cleanupErrors.length > 0)
      throw new AggregateError([bodyError, ...cleanupErrors], 'storage gate retry test and cleanup failed');

    if (bodyError !== undefined) throw bodyError;

    if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, 'storage gate retry fixture cleanup failed');
    expect(passed).toBe(true);
  });

  test('retains a captured source and its exact exclusive gate until source close retry succeeds', async () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-captured-source-close-retry-');
    const relative = '.vida/aux.sqlite';
    const auxPath = path.join(fixture.root, relative);
    const initialized = new Database(auxPath, { create: true, strict: true });
    initialized.exec('CREATE TABLE fixture(value INTEGER); INSERT INTO fixture VALUES (1);');
    initialized.close();
    const initializedGate = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
    initializedGate.close();

    const firstSourceCloseError = new Error('injected first captured source close interruption');
    const secondSourceCloseError = new Error('injected second captured source close interruption');
    const bodyError = new Error('injected captured source body failure');
    const sourceCloseOrder: string[] = [];
    const exclusiveBegins: Database[] = [];
    let source: Database | undefined;
    let sourceCloseAttempts = 0;
    let sourceClosed = false;
    let gate: Database | undefined;
    let gateClosed = false;
    let gateCloseAttempts = 0;
    let gateRollbackCount = 0;
    let verifierCalls = 0;
    let bodyCalls = 0;

    let verifiedOwner:
      | { readonly captureSource: (database: Database) => void; readonly closeSource: (database: Database) => void }
      | undefined;

    let bodyErrorObserved = false;
    let passed = false;
    let operationError: unknown;
    const cleanupErrors: unknown[] = [];

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      if (this === source) {
        sourceCloseAttempts += 1;

        if (sourceCloseAttempts === 1) {
          sourceCloseOrder.push('source-interrupted-1');
          throw firstSourceCloseError;
        }

        if (sourceCloseAttempts === 2) {
          sourceCloseOrder.push('source-interrupted-2');
          throw secondSourceCloseError;
        }
      }

      if (this === gate) gateCloseAttempts += 1;
      const result = originalClose.call(this, force);

      if (this === source) {
        sourceClosed = true;
        sourceCloseOrder.push('source-closed');
      }

      if (this === gate) {
        gateClosed = true;
        sourceCloseOrder.push('gate-closed');
      }

      return result;
    });

    const { spy: execSpy, original: originalExec } = spyOnNativeDatabaseMethod('exec');
    execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
      const normalized = sql.trim().toUpperCase();

      if (normalized === 'BEGIN EXCLUSIVE') {
        exclusiveBegins.push(this);
        gate = exclusiveBegins[0];
      }

      if (this === gate && normalized === 'ROLLBACK') {
        gateRollbackCount += 1;
        sourceCloseOrder.push('gate-rollback');
      }

      return originalExec.call(this, sql, ...bindings);
    });

    const invoke = () =>
      withExclusiveStorageAdmission(
        fixture.root,
        fixture.workspaceId,
        (sourceOwner) => {
          verifierCalls += 1;
          verifiedOwner = sourceOwner;

          const opened = openUnadmittedWorkspaceDatabase(
            fixture.root,
            relative,
            false,
            true,
            sourceOwner.captureSource,
          );

          source ??= opened;

          return 'held Host fence';
        },
        async (proof) => {
          bodyCalls += 1;

          if (!verifiedOwner) throw new Error('exclusive verifier did not provide its captured source owner');
          expect(proof.captureSource).toBe(verifiedOwner.captureSource);
          expect(proof.closeSource).toBe(verifiedOwner.closeSource);

          if (bodyCalls === 1) throw bodyError;
          proof.assertActive();
        },
      );

    try {
      const firstAttempt = invoke();

      const firstError = await rejectedError(firstAttempt);

      expect(firstError).toBeDefined();
      expect(includesError(firstError, bodyError)).toBe(true);
      expect(includesError(firstError, firstSourceCloseError)).toBe(true);
      bodyErrorObserved = true;
      expect(source).toBeDefined();
      expect(sourceCloseAttempts).toBe(1);
      let competingCloseError: unknown;

      try {
        closeNativeWorkspaceDatabase(source!);
      } catch (error) {
        competingCloseError = error;
      }

      expect(String(competingCloseError)).toMatch(/another cleanup owner/u);
      expect(sourceCloseAttempts).toBe(1);
      expect(sourceClosed).toBe(false);
      expect(source!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
      expect(gate).toBeDefined();
      expect(gate!.inTransaction).toBe(true);
      expect(gateRollbackCount).toBe(0);
      expect(gateCloseAttempts).toBe(0);
      expect(gateClosed).toBe(false);
      expect(exclusiveBegins).toHaveLength(1);
      expect(exclusiveBegins[0]).toBe(gate);

      const verifierCallsBeforeRetry = verifierCalls;
      const bodyCallsBeforeRetry = bodyCalls;
      const retryAttempt = invoke();

      const retryError = await rejectedError(retryAttempt);

      await expectRejection(retryAttempt, /pending.*(?:close|cleanup)|(?:close|cleanup).*pending/u);
      expect(includesError(retryError, secondSourceCloseError)).toBe(true);
      expect(sourceCloseAttempts).toBe(2);
      expect(sourceClosed).toBe(false);
      expect(source!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
      expect(gate!.inTransaction).toBe(true);
      expect(gateRollbackCount).toBe(0);
      expect(gateCloseAttempts).toBe(0);
      expect(verifierCalls).toBe(verifierCallsBeforeRetry);
      expect(bodyCalls).toBe(bodyCallsBeforeRetry);
      expect(exclusiveBegins).toHaveLength(1);

      await invoke();
      expect(sourceCloseAttempts).toBe(3);
      expect(sourceClosed).toBe(true);
      expect(gateRollbackCount).toBeGreaterThan(0);
      expect(gateCloseAttempts).toBeGreaterThan(0);
      expect(sourceCloseOrder.indexOf('source-closed')).toBeLessThan(sourceCloseOrder.indexOf('gate-rollback'));
      expect(sourceCloseOrder.indexOf('gate-rollback')).toBeLessThan(sourceCloseOrder.indexOf('gate-closed'));
      expect(exclusiveBegins).toHaveLength(2);
      passed = true;
    } catch (error) {
      operationError ??= error;
    } finally {
      closeSpy.mockRestore();
      execSpy.mockRestore();

      try {
        retryPendingWorkspaceDatabaseCloses();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (
        passed &&
        bodyErrorObserved &&
        cleanupErrors.length === 0 &&
        process.hrtime.bigint() - started < 5_000_000_000n
      ) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained captured source close fixture after cleanup failure: ${fixture.root}`);
        }
      } else console.error(`Retained failed or expired captured source close fixture: ${fixture.root}`);
    }

    if (operationError !== undefined && cleanupErrors.length > 0)
      throw new AggregateError([operationError, ...cleanupErrors], 'captured source close test and cleanup failed');

    if (operationError !== undefined) throw operationError;

    if (cleanupErrors.length > 0)
      throw new AggregateError(cleanupErrors, 'captured source close fixture cleanup failed');
    expect(passed).toBe(true);
  });

  test('retries captured sources once per pass and releases the gate after the last source closes', async () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-exclusive-two-source-retry-');
    const relatives = ['.vida/aux-a.sqlite', '.vida/aux-b.sqlite'] as const;

    for (const relative of relatives) {
      const initialized = new Database(path.join(fixture.root, relative), { create: true, strict: true });
      initialized.exec('CREATE TABLE fixture(value INTEGER); INSERT INTO fixture VALUES (1);');
      initialized.close();
    }

    const initializedGate = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relatives[0]);
    initializedGate.close();

    const sourceCloseError = new Error('injected second source close interruption');
    const gateCloseError = new Error('injected last-source gate close interruption');
    const captured: Database[] = [];
    const closed = new Set<Database>();
    const sourceCloseAttempts = new Map<Database, number>();
    const exclusiveBegins: Database[] = [];
    const closeOrder: string[] = [];
    let verifierCalls = 0;
    let bodyCalls = 0;
    let gateCloseAttempts = 0;
    let injectFaults = true;
    let passed = false;
    let bodyError: unknown;
    const cleanupErrors: unknown[] = [];

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      const sourceAttempts = captured.includes(this) ? (sourceCloseAttempts.get(this) ?? 0) + 1 : 0;

      if (captured.includes(this)) sourceCloseAttempts.set(this, sourceAttempts);

      if (injectFaults && this === captured[1] && sourceAttempts === 1) throw sourceCloseError;

      if (exclusiveBegins.includes(this)) {
        if (this === exclusiveBegins[0]) {
          gateCloseAttempts += 1;

          if (injectFaults && gateCloseAttempts === 1) {
            closeOrder.push('gate-close-interrupted');
            throw gateCloseError;
          }
        }
      }

      const result = originalClose.call(this, force);

      if (captured.includes(this)) closed.add(this);

      if (this === captured[1]) closeOrder.push('source-b-closed');

      if (exclusiveBegins.includes(this)) closed.add(this);

      if (this === exclusiveBegins[0]) closeOrder.push('gate-closed');

      return result;
    });

    const { spy: execSpy, original: originalExec } = spyOnNativeDatabaseMethod('exec');
    execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
      const normalized = sql.trim().toUpperCase();

      if (normalized === 'BEGIN EXCLUSIVE') exclusiveBegins.push(this);

      if (this === exclusiveBegins[0] && normalized === 'ROLLBACK') closeOrder.push('gate-rollback');

      return originalExec.call(this, sql, ...bindings);
    });

    const invoke = () =>
      withExclusiveStorageAdmission(
        fixture.root,
        fixture.workspaceId,
        (sourceOwner) => {
          verifierCalls += 1;

          for (const relative of relatives) {
            const source = openUnadmittedWorkspaceDatabase(fixture.root, relative, false, true, (database) => {
              captured.push(database);
              sourceOwner.captureSource(database);
            });

            expect(captured.at(-1)).toBe(source);
          }

          return 'held Host fence';
        },
        async (proof) => {
          bodyCalls += 1;
          proof.assertActive();
        },
      );

    try {
      const firstAttempt = invoke();

      const firstError = await rejectedError(firstAttempt);

      expect(includesError(firstError, sourceCloseError)).toBe(true);
      expect(captured).toHaveLength(2);
      const firstSource = captured[0]!;
      const lastSource = captured[1]!;
      const gate = exclusiveBegins[0];
      expect(gate).toBeDefined();
      expect(sourceCloseAttempts.get(firstSource)).toBe(1);
      expect(closed.has(firstSource)).toBe(true);
      expect(sourceCloseAttempts.get(lastSource)).toBe(1);
      expect(closed.has(lastSource)).toBe(false);
      expect(gate!.inTransaction).toBe(true);
      expect(closeOrder).not.toContain('gate-rollback');
      expect(gateCloseAttempts).toBe(0);

      const verifierCallsBeforeRetry = verifierCalls;
      const bodyCallsBeforeRetry = bodyCalls;
      const secondAttempt = invoke();

      const secondError = await rejectedError(secondAttempt);

      await expectRejection(secondAttempt, /pending.*(?:close|cleanup)|(?:close|cleanup).*pending/u);
      expect(includesError(secondError, gateCloseError)).toBe(true);
      expect(sourceCloseAttempts.get(firstSource)).toBe(1);
      expect(sourceCloseAttempts.get(lastSource)).toBe(2);
      expect(closed.has(lastSource)).toBe(true);
      expect(gate!.inTransaction).toBe(false);
      expect(gateCloseAttempts).toBe(1);
      expect(verifierCalls).toBe(verifierCallsBeforeRetry);
      expect(bodyCalls).toBe(bodyCallsBeforeRetry);
      expect(exclusiveBegins).toHaveLength(1);
      expect(closeOrder.indexOf('source-b-closed')).toBeLessThan(closeOrder.indexOf('gate-rollback'));
      expect(closeOrder.indexOf('gate-rollback')).toBeLessThan(closeOrder.indexOf('gate-close-interrupted'));

      await invoke();
      expect(exclusiveBegins).toHaveLength(2);
      expect(captured).toHaveLength(4);
      expect(sourceCloseAttempts.get(firstSource)).toBe(1);
      expect(sourceCloseAttempts.get(lastSource)).toBe(2);

      for (const source of captured.slice(2)) {
        expect(sourceCloseAttempts.get(source)).toBe(1);
        expect(closed.has(source)).toBe(true);
      }

      expect(gateCloseAttempts).toBe(2);
      expect(closeOrder.indexOf('gate-close-interrupted')).toBeLessThan(closeOrder.indexOf('gate-closed'));
      expect(verifierCalls).toBe(2);
      expect(bodyCalls).toBe(2);
      passed = true;
    } catch (error) {
      bodyError = error;
    } finally {
      injectFaults = false;
      closeSpy.mockRestore();
      execSpy.mockRestore();

      try {
        retryPendingWorkspaceDatabaseCloses();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (passed && cleanupErrors.length === 0 && process.hrtime.bigint() - started < 5_000_000_000n) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained two-source close fixture after cleanup failure: ${fixture.root}`);
        }
      } else console.error(`Retained failed or expired two-source close fixture: ${fixture.root}`);
    }

    if (bodyError !== undefined && cleanupErrors.length > 0)
      throw new AggregateError([bodyError, ...cleanupErrors], 'two-source close test and cleanup failed');

    if (bodyError !== undefined) throw bodyError;

    if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, 'two-source close fixture cleanup failed');
    expect(passed).toBe(true);
  });

  test('preserves nested body and captured-source close errors exactly once', async () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-exclusive-nested-close-error-');
    const relative = '.vida/aux.sqlite';
    const initialized = new Database(path.join(fixture.root, relative), { create: true, strict: true });
    initialized.exec('CREATE TABLE fixture(value INTEGER); INSERT INTO fixture VALUES (1);');
    initialized.close();
    const initializedGate = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
    initializedGate.close();

    const bodyError = new Error('original body error');
    const nativeCloseError = new Error('injected source close interruption');
    const nestedCloseError = new AggregateError([nativeCloseError], 'nested source close failure');
    const bodyAndCloseError = new AggregateError([bodyError, nestedCloseError], 'body and source close failed');
    let source: Database | undefined;
    let sourceCloseAttempts = 0;
    let sourceClosed = false;
    let gate: Database | undefined;
    const exclusiveBegins: Database[] = [];
    let gateClosed = false;
    let gateCloseAttempts = 0;
    let passed = false;
    let unexpectedError: unknown;
    const cleanupErrors: unknown[] = [];

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      if (this === source) {
        sourceCloseAttempts += 1;

        if (sourceCloseAttempts === 1) throw nativeCloseError;
      }

      if (this === gate) gateCloseAttempts += 1;
      const result = originalClose.call(this, force);

      if (this === source) sourceClosed = true;

      if (this === gate) gateClosed = true;

      return result;
    });

    const { spy: execSpy, original: originalExec } = spyOnNativeDatabaseMethod('exec');
    execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
      if (sql.trim().toUpperCase() === 'BEGIN EXCLUSIVE') {
        exclusiveBegins.push(this);
        gate = exclusiveBegins[0];
      }

      return originalExec.call(this, sql, ...bindings);
    });

    try {
      const attempt = withExclusiveStorageAdmission(
        fixture.root,
        fixture.workspaceId,
        (sourceOwner) => {
          const opened = openUnadmittedWorkspaceDatabase(
            fixture.root,
            relative,
            false,
            true,
            sourceOwner.captureSource,
          );

          source = opened;

          return 'held Host fence';
        },
        async (proof) => {
          try {
            proof.closeSource(source!);
          } catch {
            throw bodyAndCloseError;
          }
        },
      );

      const observedError = await rejectedError(attempt);

      expect(observedError).toBe(bodyAndCloseError);
      expect(bodyAndCloseError.errors).toHaveLength(2);
      expect(bodyAndCloseError.errors[0]).toBe(bodyError);
      expect(bodyAndCloseError.errors[1]).toBe(nestedCloseError);
      expect(nestedCloseError.errors).toEqual([nativeCloseError]);
      expect(countError(observedError, bodyError)).toBe(1);
      expect(countError(observedError, nativeCloseError)).toBe(1);
      expect(sourceCloseAttempts).toBe(1);
      expect(sourceClosed).toBe(false);
      expect(source!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
      expect(gate).toBeDefined();
      expect(gate!.inTransaction).toBe(true);
      expect(gateCloseAttempts).toBe(0);

      retryPendingWorkspaceDatabaseCloses();
      expect(sourceCloseAttempts).toBe(2);
      expect(sourceClosed).toBe(true);
      expect(gateCloseAttempts).toBe(1);
      expect(gateClosed).toBe(true);
      passed = true;
    } catch (error) {
      unexpectedError = error;
    } finally {
      closeSpy.mockRestore();
      execSpy.mockRestore();

      try {
        retryPendingWorkspaceDatabaseCloses();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (passed && cleanupErrors.length === 0 && process.hrtime.bigint() - started < 5_000_000_000n) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained nested source close fixture after cleanup failure: ${fixture.root}`);
        }
      } else console.error(`Retained failed or expired nested source close fixture: ${fixture.root}`);
    }

    if (unexpectedError !== undefined && cleanupErrors.length > 0)
      throw new AggregateError([unexpectedError, ...cleanupErrors], 'nested source close test and cleanup failed');

    if (unexpectedError !== undefined) throw unexpectedError;

    if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, 'nested source close fixture cleanup failed');
    expect(passed).toBe(true);
  });

  for (const failurePoint of ['verifier', 'body'] as const) {
    test(`closes a captured source when the ${failurePoint} throws`, async () => {
      const started = process.hrtime.bigint();
      const fixture = openRepositoryFixture(`storage-captured-source-${failurePoint}-failure-`);
      const relative = '.vida/aux.sqlite';
      const auxPath = path.join(fixture.root, relative);
      const initialized = new Database(auxPath, { create: true, strict: true });
      initialized.exec('CREATE TABLE fixture(value INTEGER); INSERT INTO fixture VALUES (1);');
      initialized.close();
      const initializedGate = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
      initializedGate.close();
      const expectedError = new Error(`injected captured source ${failurePoint} failure`);
      let source: Database | undefined;
      let sourceClosed = false;
      let gate: Database | undefined;
      const exclusiveBegins: Database[] = [];
      let gateClosed = false;
      let verifierCalls = 0;
      let bodyCalls = 0;
      let passed = false;
      let operationError: unknown;
      const cleanupErrors: unknown[] = [];
      const closeOrder: string[] = [];

      const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
      closeSpy.mockImplementation(function (this: Database, force?: boolean) {
        const result = originalClose.call(this, force);

        if (this === source) {
          sourceClosed = true;
          closeOrder.push('source-closed');
        }

        if (this === gate) {
          gateClosed = true;
          closeOrder.push('gate-closed');
        }

        return result;
      });

      const { spy: execSpy, original: originalExec } = spyOnNativeDatabaseMethod('exec');
      execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
        const normalized = sql.trim().toUpperCase();

        if (normalized === 'BEGIN EXCLUSIVE') {
          exclusiveBegins.push(this);
          gate = exclusiveBegins[0];
        }

        if (this === gate && normalized === 'ROLLBACK') closeOrder.push('gate-rollback');

        return originalExec.call(this, sql, ...bindings);
      });

      try {
        const attempt = withExclusiveStorageAdmission(
          fixture.root,
          fixture.workspaceId,
          (sourceOwner) => {
            verifierCalls += 1;

            const opened = openUnadmittedWorkspaceDatabase(
              fixture.root,
              relative,
              false,
              true,
              sourceOwner.captureSource,
            );

            source ??= opened;

            if (failurePoint === 'verifier') throw expectedError;

            return 'held Host fence';
          },
          async (proof) => {
            bodyCalls += 1;
            expect(proof.assertActive).toBeTypeOf('function');

            if (failurePoint === 'body') throw expectedError;
          },
        );

        await expectRejection(attempt, expectedError.message);

        const observedReason = await rejectedError(attempt);

        expect(observedReason).toBe(expectedError);
        expect(source).toBeDefined();
        expect(sourceClosed).toBe(true);
        expect(gate).toBeDefined();
        expect(gateClosed).toBe(true);
        expect(closeOrder.indexOf('source-closed')).toBeLessThan(closeOrder.indexOf('gate-rollback'));
        expect(closeOrder.indexOf('gate-rollback')).toBeLessThan(closeOrder.indexOf('gate-closed'));
        expect(verifierCalls).toBe(1);
        expect(bodyCalls).toBe(failurePoint === 'body' ? 1 : 0);
        passed = true;
      } catch (error) {
        operationError ??= error;
      } finally {
        closeSpy.mockRestore();
        execSpy.mockRestore();

        try {
          retryPendingWorkspaceDatabaseCloses();
        } catch (error) {
          cleanupErrors.push(error);
        }

        if (passed && cleanupErrors.length === 0 && process.hrtime.bigint() - started < 5_000_000_000n) {
          try {
            rmSync(fixture.root, { recursive: true, force: true });
          } catch (error) {
            cleanupErrors.push(error);
            console.error(`Retained captured source ${failurePoint} fixture after cleanup failure: ${fixture.root}`);
          }
        } else console.error(`Retained failed or expired captured source ${failurePoint} fixture: ${fixture.root}`);
      }

      if (operationError !== undefined && cleanupErrors.length > 0)
        throw new AggregateError(
          [operationError, ...cleanupErrors],
          `captured source ${failurePoint} test and cleanup failed`,
        );

      if (operationError !== undefined) throw operationError;

      if (cleanupErrors.length > 0)
        throw new AggregateError(cleanupErrors, `captured source ${failurePoint} fixture cleanup failed`);
      expect(passed).toBe(true);
    });
  }

  test('expires a captured source callback and retains only its exact failed source close', async () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-expired-source-capture-');
    const relative = '.vida/aux.sqlite';
    const auxPath = path.join(fixture.root, relative);
    const initialized = new Database(auxPath, { create: true, strict: true });
    initialized.exec('CREATE TABLE fixture(value INTEGER); INSERT INTO fixture VALUES (1);');
    initialized.close();
    const initializedGate = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
    initializedGate.close();

    const closeError = new Error('injected expired source close interruption');
    const closeAttempts: Database[] = [];
    let gate: Database | undefined;
    const exclusiveBegins: Database[] = [];
    let gateCloseAttempts = 0;
    let gateClosed = false;
    let capturedSource: Database | undefined;
    let sourceClosed = false;

    let savedProof:
      | {
          readonly captureSource: (database: Database) => void;
          readonly closeSource: (database: Database) => void;
          assertActive(this: void): void;
        }
      | undefined;

    let bodyError: unknown;
    let passed = false;
    const cleanupErrors: unknown[] = [];

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      if (this === gate) gateCloseAttempts += 1;

      if (this === capturedSource) {
        closeAttempts.push(this);

        if (closeAttempts.length === 1) throw closeError;
      }

      const result = originalClose.call(this, force);

      if (this === gate) gateClosed = true;

      if (this === capturedSource) sourceClosed = true;

      return result;
    });

    const { spy: execSpy, original: originalExec } = spyOnNativeDatabaseMethod('exec');
    execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
      if (sql.trim().toUpperCase() === 'BEGIN EXCLUSIVE') {
        exclusiveBegins.push(this);
        gate = exclusiveBegins[0];
      }

      return originalExec.call(this, sql, ...bindings);
    });

    try {
      await withExclusiveStorageAdmission(
        fixture.root,
        fixture.workspaceId,
        () => 'held Host fence',
        async (proof) => {
          savedProof = proof;
        },
      );

      if (!savedProof) throw new Error('successful exclusive operation did not expose a source proof');
      expect(gate).toBeDefined();
      expect(gateClosed).toBe(true);
      expect(gateCloseAttempts).toBe(1);

      let captureError: unknown;

      try {
        openUnadmittedWorkspaceDatabase(fixture.root, relative, false, true, (database) => {
          capturedSource = database;
          savedProof!.captureSource(database);
        });
      } catch (error) {
        captureError = error;
      }

      expect(captureError).toBeDefined();

      if (!(captureError instanceof Error))
        throw new Error('Expected captured source admission to fail with an Error.');

      expect(includesExpiredMessage(captureError)).toBe(true);
      expect(includesError(captureError, closeError)).toBe(true);
      expect(capturedSource).toBeDefined();
      expect(closeAttempts).toHaveLength(1);
      expect(closeAttempts[0]).toBe(capturedSource);
      expect(sourceClosed).toBe(false);
      expect(capturedSource!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
      expect(gateCloseAttempts).toBe(1);

      retryPendingWorkspaceDatabaseCloses();
      expect(closeAttempts).toHaveLength(2);
      expect(closeAttempts[1]).toBe(capturedSource);
      expect(sourceClosed).toBe(true);
      expect(gateCloseAttempts).toBe(1);
      expect(gateClosed).toBe(true);
      passed = true;
    } catch (error) {
      bodyError = error;
    } finally {
      closeSpy.mockRestore();
      execSpy.mockRestore();

      try {
        retryPendingWorkspaceDatabaseCloses();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (passed && cleanupErrors.length === 0 && process.hrtime.bigint() - started < 5_000_000_000n) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained expired source capture fixture after cleanup failure: ${fixture.root}`);
        }
      } else console.error(`Retained failed or expired source capture fixture: ${fixture.root}`);
    }

    if (bodyError !== undefined && cleanupErrors.length > 0)
      throw new AggregateError([bodyError, ...cleanupErrors], 'expired source capture test and cleanup failed');

    if (bodyError !== undefined) throw bodyError;

    if (cleanupErrors.length > 0)
      throw new AggregateError(cleanupErrors, 'expired source capture fixture cleanup failed');
    expect(passed).toBe(true);
  });

  test('preserves gate identity and close failures from read-only inspection', () => {
    const started = process.hrtime.bigint();
    const fixture = openRepositoryFixture('storage-gate-inspection-close-');
    const initial = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
    initial.close();
    const closeError = new Error('injected gate inspection close interruption');
    let gate: Database | undefined;
    let closeAttempts = 0;
    let gateClosed = false;
    let owner: StorageReadAdmission | undefined;
    let bodyError: unknown;
    const cleanupErrors: unknown[] = [];
    let passed = false;
    // This controlled boundary fault does not claim to simulate a native SQLite I/O failure.

    const { spy: closeSpy, original: originalClose } = spyOnNativeDatabaseMethod('close');
    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      // oxlint-disable-next-line typescript/no-this-alias -- Capture the exact inspection handle for cleanup custody.
      if (!gate) gate = this;

      if (this === gate) {
        closeAttempts += 1;

        if (closeAttempts === 1) throw closeError;
      }

      const result = originalClose.call(this, force);

      if (this === gate) gateClosed = true;

      return result;
    });

    try {
      let failure: unknown;

      try {
        assertOnlyStorageAdmissionGate(fixture.root, 'd'.repeat(64));
      } catch (error) {
        failure = error;
      }

      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError))
        throw new Error('expected inspection and close errors', { cause: failure });
      const errors: unknown[] = failure.errors;
      expect(errors).toHaveLength(2);
      const identityError = errors[0];

      if (!(identityError instanceof Error)) throw new Error('missing gate identity error', { cause: identityError });
      expect(identityError.message).toMatch(/gate identity differs/u);
      expect(errors[1]).toBe(closeError);
      expect(gate).toBeDefined();
      expect(closeAttempts).toBe(1);
      expect(gateClosed).toBe(false);
      expect(gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);

      owner = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      expect(closeAttempts).toBe(2);
      expect(gateClosed).toBe(true);
      expect(() => gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()).toThrow();
      owner.close();
      owner = undefined;
      passed = true;
    } catch (error) {
      bodyError = error;
    } finally {
      closeSpy.mockRestore();

      try {
        owner?.close();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (gate && !gateClosed) {
        try {
          closeNativeWorkspaceDatabase(gate);
          gateClosed = true;
        } catch (error) {
          cleanupErrors.push(error);
        }
      }

      if (passed && cleanupErrors.length === 0 && process.hrtime.bigint() - started < 5_000_000_000n) {
        try {
          rmSync(fixture.root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
          console.error(`Retained gate inspection fixture after cleanup failure: ${fixture.root}`);
        }
      } else console.error(`Retained failed or expired gate inspection fixture: ${fixture.root}`);
    }

    if (bodyError !== undefined && cleanupErrors.length)
      throw new AggregateError([bodyError, ...cleanupErrors], 'gate inspection test and cleanup failed');

    if (bodyError !== undefined) throw bodyError;

    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'gate inspection fixture cleanup failed');
  });
});

function openRepositoryFixture(prefix: string): RepositoryFixture {
  const root = mkdtempSync(path.join(tmpdir(), prefix));

  try {
    const repositoryRoot =
      process.env.AGENT_RUNTIME_TEST_REPOSITORY_ROOT ??
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

    for (const file of ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml'])
      copyFileSync(path.join(repositoryRoot, file), path.join(root, file));
    mkdirSync(path.join(root, '.vida'));
    const config = loadRuntimeConfig(root);

    return { root, workspaceId: deriveWorkspaceId(config.repository.repository_id, root) };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
