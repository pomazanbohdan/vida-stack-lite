import { prepareInitialWorkspaceDatabaseImage } from '../../src/config/project-upgrade-storage.js';
import { closeNativeWorkspaceDatabase } from '../../src/config/workspace-database-raw.js';
import { expect, spyOn } from 'bun:test';
import { Database, type Changes, type SQLQueryBindings } from 'bun:sqlite';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { isRecord } from '../../src/contracts/forward-controller-values.js';

const testBudgetNs = 5_000_000_000n;
const closeCallableSchema = z.function();
const inodeSchema = z.bigint();

interface ExistingDatabaseFixture {
  readonly root: string;
  readonly file: string;
}

type FixtureCleanup = () => void;

interface CapturableStorageAdmission {
  readonly schema: 'VidaStorageReadAdmission/v1';
  close(): void;
}

function isCapturableStorageAdmission<T>(value: T): value is T & CapturableStorageAdmission {
  return (
    isRecord(value) &&
    value.schema === 'VidaStorageReadAdmission/v1' &&
    closeCallableSchema.safeParse(value.close).success
  );
}

type AddCleanup = (cleanup: FixtureCleanup) => void;

function withLstatSyncImplementation(
  nativeStat: typeof fs.lstatSync,
  inspect: (
    file: fs.PathLike,
    options: fs.StatOptions | undefined,
    observed: fs.Stats | fs.BigIntStats | undefined,
  ) => fs.Stats | fs.BigIntStats | undefined,
): typeof fs.lstatSync {
  function inspectedStat(file: fs.PathLike): fs.Stats;
  function inspectedStat(
    file: fs.PathLike,
    options?: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry?: true | undefined },
  ): fs.Stats;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry?: true | undefined },
  ): fs.BigIntStats;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry: false },
  ): fs.Stats | undefined;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry: false },
  ): fs.BigIntStats | undefined;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { throwIfNoEntry?: true | undefined },
  ): fs.Stats | fs.BigIntStats;
  function inspectedStat(file: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined;
  function inspectedStat(file: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined {
    return inspect(file, options, nativeStat(file, options));
  }

  return inspectedStat;
}

export function withExistingDatabaseFixture(
  prefix: string,
  body: (fixture: ExistingDatabaseFixture, addCleanup: AddCleanup) => void,
  relative = 'db/workspace.sqlite',
) {
  const started = process.hrtime.bigint();
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  const cleanups: FixtureCleanup[] = [];
  const failures: unknown[] = [];
  let bodyFailed = false;

  const attempt = (cleanup: FixtureCleanup) => {
    try {
      cleanup();
    } catch (error) {
      failures.push(error);
    }
  };

  try {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '', { flag: 'wx' });
    body({ root, file }, (cleanup) => cleanups.push(cleanup));
  } catch (error) {
    bodyFailed = true;
    failures.push(error);
  }

  for (const cleanup of cleanups) attempt(cleanup);

  const expired = process.hrtime.bigint() - started >= testBudgetNs;

  if (!expired && !failures.length) attempt(() => rmSync(root, { recursive: true, force: true }));

  if (expired || failures.length) console.error(`Retained failed or expired workspace database fixture: ${root}`);

  if (bodyFailed && failures.length === 1) throw failures[0];

  if (failures.length)
    throw new AggregateError(
      failures,
      `workspace database fixture ${bodyFailed ? 'body and ' : ''}cleanup failed; retained root: ${root}`,
    );
}

// Observe the receiver before injection, and record completion only after the native close returns.
export function traceCloses(
  addCleanup: AddCleanup,
  matches: (database: Database) => boolean,
  inject?: (attempt: number) => void,
) {
  const handles: Database[] = [],
    closed = new Set<Database>();

  const spy = spyOn(Database.prototype, 'close');
  const native = spy.getMockImplementation();
  const restore = registerRestore(addCleanup, () => spy.mockRestore());

  if (!native) throw new Error('native SQLite close implementation was unavailable');
  spy.mockImplementation(function (this: Database, force?: boolean) {
    const tracked = matches(this);

    if (tracked) {
      handles.push(this);
      inject?.(handles.length);
    }

    const result = native.call(this, force);

    if (tracked) closed.add(this);

    return result;
  });

  return { handles, closed, restore, native };
}

export function traceGates(addCleanup: AddCleanup, root?: string) {
  const handles: Database[] = [];
  const spy = spyOn(Database.prototype, 'exec');
  const native = spy.getMockImplementation();
  const restore = registerRestore(addCleanup, () => spy.mockRestore());

  if (!native) throw new Error('native SQLite exec implementation was unavailable');
  const gatePath = root && path.join(root, '.vida/storage-admission.v1.sqlite');
  spy.mockImplementation(function <ParamsType extends SQLQueryBindings[]>(
    this: Database,
    sql: string,
    ...bindings: ParamsType[]
  ): Changes {
    if ((!gatePath || path.resolve(this.filename) === gatePath) && sql.trim().toUpperCase() === 'BEGIN DEFERRED')
      handles.push(this);

    return native.call(this, sql, ...bindings);
  });

  return { handles, restore };
}

export function inspectStats(addCleanup: AddCleanup, inspect: Parameters<typeof withLstatSyncImplementation>[1]) {
  const spy = spyOn(fs, 'lstatSync');
  addCleanup(() => spy.mockRestore());
  const native = spy.getMockImplementation();

  if (!native) throw new Error('native filesystem stat implementation was unavailable');
  spy.mockImplementation(withLstatSyncImplementation(native, inspect));
}

export function replaceGateAtAdmission(root: string, addCleanup: AddCleanup) {
  const gatePath = path.join(root, '.vida/storage-admission.v1.sqlite');
  let replaced = false;

  if (process.platform === 'win32') {
    // An open SQLite handle prevents a physical rename on Windows.
    inspectStats(addCleanup, (file, _options, observed) => {
      if (!replaced || file !== gatePath || observed === undefined) return observed;
      const inode = inodeSchema.safeParse(observed.ino);

      return inode.success ? Object.assign(observed, { ino: inode.data + 1n }) : observed;
    });
  }

  let closeAdmission: (() => void) | undefined;
  const spy = spyOn(Object, 'freeze');
  addCleanup(() => spy.mockRestore());
  const native = spy.getMockImplementation();

  if (!native) throw new Error('native freeze implementation was unavailable');
  spy.mockImplementation(<T>(value: T): Readonly<T> => {
    const frozen = native(value);

    if (isCapturableStorageAdmission(frozen)) {
      closeAdmission = () => frozen.close();

      if (process.platform === 'win32') replaced = true;
      else {
        renameSync(gatePath, gatePath + '.captured');
        writeFileSync(gatePath, '', { flag: 'wx' });
      }
    }

    return frozen;
  });
  addCleanup(() => closeAdmission?.());

  return () => closeAdmission;
}

const bootstrapBinding = {
  schema: 'VidaWorkspaceBootstrap/v1' as const,
  operation_id: 'close-custody-inspection-001',
  workspace_id: '0'.repeat(64),
  plan_digest: '1'.repeat(64),
  bundle_digest: '2'.repeat(64),
  input_digest: '3'.repeat(64),
  authority_digest: '4'.repeat(64),
  token_digest: '5'.repeat(64),
};

export async function mismatchedImage(failurePoint: 'schema' | 'sentinel') {
  const image = await prepareInitialWorkspaceDatabaseImage(bootstrapBinding);

  const expected =
    failurePoint === 'schema'
      ? {
          ...image,
          database_schema: image.database_schema.map((entry, index) =>
            index === 0 ? { ...entry, sql: (entry.sql ?? '') + ' /* changed */' } : entry,
          ),
        }
      : {
          ...image,
          binding: { ...image.binding, operation_id: image.binding.operation_id + '-foreign' },
        };

  return { image, expected };
}

export function checkAggregate<Failure>(failure: Failure, causes: readonly unknown[]) {
  expect(failure).toBeInstanceOf(AggregateError);

  if (!(failure instanceof AggregateError)) throw new Error('expected close failures', { cause: failure });
  expect(failure.errors).toHaveLength(causes.length);

  for (const [index, cause] of causes.entries()) expect(failure.errors[index]).toBe(cause);
}

export const closeCases = [
  ['success', false, false],
  ['body only', true, false],
  ['close only', false, true],
  ['body and close', true, true],
] as const;

export function closeCase(mode: 'sync' | 'async', [name, bodyFails, closeFails]: (typeof closeCases)[number]) {
  const database = new Database(':memory:');

  const bodyError = new Error(mode + ' body failed'),
    closeError = new Error(mode + ' close failed');

  let attempts = 0;

  const work = () => {
    if (bodyFails) throw bodyError;

    return 'native result';
  };

  const close = (owned: Database) => {
    expect(owned).toBe(database);
    attempts++;

    if (closeFails) throw closeError;
    closeNativeWorkspaceDatabase(owned);
  };

  const verify = (result: { ok: true; value: string } | { ok: false; error: unknown }) => {
    expect(attempts).toBe(1);
    expect(result.ok).toBe(!bodyFails && !closeFails);

    if (result.ok) expect(result.value).toBe('native result');
    else if (bodyFails && closeFails) checkAggregate(result.error, [bodyError, closeError]);
    else expect(result.error).toBe(bodyFails ? bodyError : closeError);

    if (closeFails) {
      expect(database.query<{ value: number | bigint }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
      closeNativeWorkspaceDatabase(database);
    }

    expect(() => database.query('SELECT 1').get()).toThrow();
  };

  return { database, work, close, verify, message: mode + ' ' + name };
}

export function flattenErrors<T>(value: T, seen = new Set<unknown>()): unknown[] {
  if (!(value instanceof AggregateError) || seen.has(value)) return [value];
  seen.add(value);

  return value.errors.flatMap((error) => flattenErrors(error, seen));
}

export function thrownBy<T>(work: () => T) {
  try {
    work();
  } catch (error) {
    return error;
  }

  throw new Error('expected operation to fail');
}

export async function outcomeOf<T>(work: () => Promise<T>) {
  try {
    return { ok: true as const, value: await work() };
  } catch (error) {
    return { ok: false as const, error };
  }
}

function registerRestore(addCleanup: AddCleanup, reset: FixtureCleanup) {
  let restored = false;

  const restore = () => {
    if (!restored) reset();
    restored = true;
  };

  addCleanup(restore);

  return restore;
}
