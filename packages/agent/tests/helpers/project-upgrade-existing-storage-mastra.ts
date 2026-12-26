import { expectRejection, rejectionReason } from './expect-rejection.ts';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import { type ClosedDatabaseImage } from '../../src/config/project-upgrade-existing-storage.js';
import * as images from './project-upgrade-existing-storage-images.ts';
import * as native from './project-upgrade-existing-storage-native.ts';
import { prepare } from './project-upgrade-existing-storage-api.ts';

async function captureImport(
  host: ClosedDatabaseImage,
  mastra: ClosedDatabaseImage,
  failRowRead: boolean,
  failFinalize: boolean,
  bodyError: Error | undefined,
  finalizeError: Error,
) {
  const mastraBytes = Buffer.from(mastra.bytes);
  let sourceMastra: Database | undefined;
  let awaitingThreadInsert = false;
  let threadInsertPrepared = false;
  let targetStatementFinalized = false;
  let rowReadReached = false;
  let rowsRead = 0;
  const observed: native.TargetDatabaseObservation = {};

  const locatingMastra = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    const database = native.deserializeDatabase(bytes, options);

    if (
      options !== true &&
      options !== false &&
      options?.readonly === true &&
      native.serializedBytesEqual(bytes, mastraBytes)
    )
      sourceMastra = database;

    return database;
  });

  const interceptingStatements = spyOn(Database.prototype, 'query').mockImplementation(function <
    Row,
    Bindings extends SQLQueryBindings | SQLQueryBindings[],
  >(this: Database, sql: string) {
    if (this === sourceMastra && sql === 'PRAGMA table_xinfo("mastra_threads")') awaitingThreadInsert = true;

    if (this === sourceMastra && awaitingThreadInsert && sql.startsWith('SELECT ')) awaitingThreadInsert = false;
    const statement = native.queryDatabase<Row, Bindings>(this, sql);

    if (this !== sourceMastra && awaitingThreadInsert && sql.startsWith('INSERT INTO "mastra_threads"')) {
      awaitingThreadInsert = false;
      threadInsertPrepared = true;
      observed.target = this;

      return new Proxy(statement, {
        get(target, property) {
          if (property === 'finalize')
            return () => {
              target.finalize();
              targetStatementFinalized = true;

              if (failFinalize) throw finalizeError;
            };

          return native.nativeStatementMember(target, property);
        },
      });
    }

    if (
      this === sourceMastra &&
      threadInsertPrepared &&
      sql.startsWith('SELECT ') &&
      sql.includes(' FROM "mastra_threads"')
    )
      return new Proxy(statement, {
        get(target, property) {
          if (property === 'values')
            return (...args: Parameters<typeof target.values>) => {
              const rows = target.values(...args);
              rowsRead = Array.isArray(rows) ? rows.length : 0;
              rowReadReached = true;

              if (failRowRead) throw bodyError;

              return rows;
            };

          return native.nativeStatementMember(target, property);
        },
      });

    return statement;
  });

  let failure: unknown;

  try {
    failure = await rejectionReason(prepare(host, mastra));
  } finally {
    interceptingStatements.mockRestore();
    locatingMastra.mockRestore();
  }

  return { failure, sourceMastra, threadInsertPrepared, rowReadReached, rowsRead, targetStatementFinalized, observed };
}

export async function unknownTable(tableName: string) {
  const initializedMastra = await images.makeMastra();

  const mastra = images.buildImage((database) => {
    const quoted = '"' + tableName.replaceAll('"', '""') + '"';
    database.exec('CREATE TABLE ' + quoted + '(id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
    database.query('INSERT INTO ' + quoted + '(id,value) VALUES(?,?)').run(1, 'unplanned sentinel');
    expect(
      database
        .query<{ type: string; name: string }, [string]>(
          "SELECT type,name FROM sqlite_master WHERE type='table' AND name=?",
        )
        .all(tableName),
    ).toEqual([{ type: 'table', name: tableName }]);
    expect(database.query('SELECT id,value FROM ' + quoted).values()).toEqual([[1n, 'unplanned sentinel']]);
    expect(database.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  }, initializedMastra);

  const host = images.makeHost();
  const originalBytes = Buffer.from(mastra.bytes);
  await expectRejection(prepare(host, mastra), /Mastra schema differs from pinned empty-init inventory/u);
  expect(Buffer.from(mastra.bytes).equals(originalBytes)).toBe(true);
}

export async function emptyImage() {
  const mastra = images.buildImage((database) => {
    database.exec('VACUUM');

    const tableCount = database
      .query<{ count: number | bigint }, []>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*'",
      )
      .get()?.count;

    expect(tableCount).toBe(0n);
  });

  const host = images.makeHost();
  await expectRejection(prepare(host, mastra), /Mastra schema is empty/u);
}

export async function targetMutation(
  _label: string,
  mutationSql: string,
  observationSql: string,
  expectedCount: bigint,
  diagnostic: RegExp,
) {
  const { host, mastra } = await images.sourcePair();
  const observed: native.TargetDatabaseObservation = {};
  let changedState: number | bigint | undefined;

  const mutating = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, ...args) {
    const result = native.execDatabase(this, ...args);

    if (String(args[0]).includes('CREATE TABLE vida_workspace_storage_migration')) {
      observed.target = this;
      native.execDatabase(this, mutationSql);
      changedState = this.query<{ count: number | bigint }, []>(observationSql).get()?.count;
    }

    return result;
  });

  try {
    await expectRejection(prepare(host, mastra), diagnostic);
  } finally {
    mutating.mockRestore();
  }

  expect(observed.target).toBeDefined();
  expect(changedState).toBe(expectedCount);
  expect(() => observed.target?.query('SELECT 1').get()).toThrow();
}

export async function privateState(label: 'Host' | 'Mastra' | 'new service custody', diagnostic: RegExp) {
  const { host, mastra } = await images.sourcePair();
  const observed: native.TargetDatabaseObservation = {};
  let changedRows = 0;

  const mutating = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, ...args) {
    const result = native.execDatabase(this, ...args);

    if (String(args[0]).includes('CREATE TABLE vida_workspace_storage_migration')) {
      observed.target = this;
      changedRows =
        label === 'Host'
          ? this.query('UPDATE merge_sequence_fixture SET body=? WHERE id=1').run(Buffer.from([9, 8, 7])).changes
          : label === 'Mastra'
            ? this.query('UPDATE mastra_threads SET title=? WHERE id=?').run(
                'changed inside private merge target',
                'merge-thread-1',
              ).changes
            : this.query(
                "INSERT INTO agent_host_service_operation_custody(workspace_id,owner_kind,operation_id,request_digest,revision,phase,evidence_digest) VALUES(?,'release-pack-worker',?,?,1,'prepared',?)",
              ).run('e'.repeat(64), 'merge-fixture-operation', 'f'.repeat(64), 'a'.repeat(64)).changes;
    }

    return result;
  });

  try {
    await expectRejection(prepare(host, mastra), diagnostic);
  } finally {
    mutating.mockRestore();
  }

  expect(observed.target).toBeDefined();
  expect(changedRows).toBe(1);
  expect(() => observed.target?.query('SELECT 1').get()).toThrow();
}

export async function importCauses(
  _label: string,
  failRowRead: boolean,
  failFinalize: boolean,
  bodyFailure: 'undefined' | 'error',
) {
  const { host, mastra } = await images.sourcePair();
  const bodyError = bodyFailure === 'error' ? new Error('Mastra row import body failure') : undefined;
  const finalizeError = new Error('Mastra import statement finalization failed');

  const { failure, sourceMastra, threadInsertPrepared, rowReadReached, rowsRead, targetStatementFinalized, observed } =
    await captureImport(host, mastra, failRowRead, failFinalize, bodyError, finalizeError);

  expect(sourceMastra).toBeDefined();
  expect(threadInsertPrepared).toBe(true);
  expect(rowReadReached).toBe(true);
  expect(rowsRead).toBeGreaterThan(0);
  expect(targetStatementFinalized).toBe(true);
  expect(observed.target).toBeDefined();

  if (failRowRead && failFinalize) {
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('Expected the row-read and finalization causes.');
    expect(failure.errors).toHaveLength(2);
    expect(failure.message).toBe('Mastra row import and statement finalize failed');
    expect(failure.errors[0]).toBe(bodyError);
    expect(failure.errors[1]).toBe(finalizeError);
  } else expect(failure).toBe(failRowRead ? bodyError : finalizeError);
  expect(() => observed.target?.query('SELECT 1').get()).toThrow();
}
