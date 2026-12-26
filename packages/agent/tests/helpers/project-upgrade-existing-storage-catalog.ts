import { expectRejection, rejectionReason } from './expect-rejection.ts';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import { type ClosedDatabaseImage } from '../../src/config/project-upgrade-existing-storage.js';
import { callWithUntrustedArguments } from './untrusted-call.ts';
import * as images from './project-upgrade-existing-storage-images.ts';
import * as native from './project-upgrade-existing-storage-native.ts';
import { prepareUnifiedExistingStorageImage, prepare } from './project-upgrade-existing-storage-api.ts';

type InventoryMode = 'empty' | 'exact-bound' | 'over-bound' | 'native';

async function queryInventory(
  host: ClosedDatabaseImage,
  mastra: ClosedDatabaseImage,
  failSchemaQuery: boolean,
  failClose: boolean,
  inventoryMode: InventoryMode,
  bodyError: Error | undefined,
  closeError: Error,
) {
  const schemaQuery =
    'SELECT type,name,tbl_name AS table_name,sql FROM sqlite_master ' +
    "WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name";

  const observed: native.InventoryDatabaseObservation = {};
  let inventoryBytes: Buffer | undefined;
  let catalog: Database | undefined;
  let schemaQueryReached = false;
  let catalogCloseReached = false;
  let originalCatalogRows: unknown;

  const locatingBuilder = spyOn(Database.prototype, 'query').mockImplementation(function <
    Row,
    Bindings extends SQLQueryBindings | SQLQueryBindings[],
  >(this: Database, sql: string) {
    if (observed.inventoryBuilder === undefined && sql === 'PRAGMA database_list') observed.inventoryBuilder = this;

    if (this === catalog && sql === schemaQuery) {
      const statement = native.queryDatabase<Row, Bindings>(this, sql);

      return new Proxy(statement, {
        get(target, property) {
          if (property === 'all')
            return (...args: Parameters<typeof target.all>) => {
              const rows = target.all(...args);
              schemaQueryReached = true;
              originalCatalogRows = rows;

              if (failSchemaQuery) throw bodyError;

              if (inventoryMode === 'empty') return [];

              if (inventoryMode === 'exact-bound' || inventoryMode === 'over-bound') {
                if (rows.length === 0)
                  throw new Error('Expected native pinned catalog rows for the controlled-bound fixture.');
                const nativeRows: readonly unknown[] = rows;
                const rowCount = inventoryMode === 'exact-bound' ? 1024 : 1025;

                return Array.from({ length: rowCount }, (_, index) => nativeRows[index % nativeRows.length]);
              }

              return rows;
            };

          return native.nativeStatementMember(target, property);
        },
      });
    }

    return native.queryDatabase<Row, Bindings>(this, sql);
  });

  const capturingInventoryBytes = spyOn(Database.prototype, 'serialize').mockImplementation(function (
    this: Database,
    ...args
  ) {
    const bytes = native.serializeDatabase(this, ...args);

    if (this === observed.inventoryBuilder) inventoryBytes = Buffer.from(bytes);

    return bytes;
  });

  const locatingCatalog = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    const database = native.deserializeDatabase(bytes, options);

    if (
      inventoryBytes !== undefined &&
      options !== true &&
      options !== false &&
      options?.readonly === true &&
      native.serializedBytesEqual(bytes, inventoryBytes)
    )
      catalog = database;

    return database;
  });

  const failingCatalogClose = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args) {
    const result = native.closeDatabase(this, ...args);

    if (this === catalog) {
      catalogCloseReached = true;

      if (failClose) throw closeError;
    }

    return result;
  });

  let failure: unknown;

  try {
    failure = await rejectionReason(prepare(host, mastra));
  } finally {
    failingCatalogClose.mockRestore();
    locatingCatalog.mockRestore();
    capturingInventoryBytes.mockRestore();
    locatingBuilder.mockRestore();
  }

  return { failure, observed, inventoryBytes, catalog, schemaQueryReached, catalogCloseReached, originalCatalogRows };
}

export async function catalogFailures(
  _label: string,
  failSchemaQuery: boolean,
  failClose: boolean,
  inventoryMode: InventoryMode,
  bodyFailure: 'undefined' | 'error',
) {
  const { host, mastra } = await images.sourcePair();
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);
  const bodyError = bodyFailure === 'error' ? new Error('pinned catalog body failure') : undefined;
  const closeError = new Error('pinned catalog close acknowledgement failed');

  const { failure, observed, inventoryBytes, catalog, schemaQueryReached, catalogCloseReached, originalCatalogRows } =
    await queryInventory(host, mastra, failSchemaQuery, failClose, inventoryMode, bodyError, closeError);

  expect(observed.inventoryBuilder).toBeDefined();
  expect(inventoryBytes).toBeDefined();
  expect(catalog).toBeDefined();
  expect(schemaQueryReached).toBe(true);
  expect(catalogCloseReached).toBe(true);

  if (inventoryMode !== 'native') {
    expect(Array.isArray(originalCatalogRows)).toBe(true);

    if (!Array.isArray(originalCatalogRows)) throw new Error('Expected native pinned catalog rows.');
    expect(originalCatalogRows.length).toBeGreaterThan(0);
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('Expected pinned inventory bound denial.');
    expect(failure.message).toBe(
      inventoryMode === 'exact-bound'
        ? 'Existing storage merge: Mastra schema differs from pinned empty-init inventory'
        : 'Existing storage merge: pinned inventory exceeds bounds',
    );
  } else if (failSchemaQuery && failClose) {
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('Expected the catalog query and close causes.');
    expect(failure.errors).toHaveLength(2);
    expect(failure.message).toBe('pinned inventory catalog and close failed');
    expect(failure.errors[0]).toBe(bodyError);
    expect(failure.errors[1]).toBe(closeError);
  } else expect(failure).toBe(failSchemaQuery ? bodyError : closeError);
  images.expectUnchanged(host, mastra, hostBefore, mastraBefore);
  expect(() => catalog?.query('SELECT 1').get()).toThrow();
}

export async function extraTable() {
  const { host, mastra } = await images.sourcePair();
  const setupDatabases = new Set<Database>();
  const observed: native.CloneDatabaseObservation = {};
  let insertedExtraTable = false;

  const observing = spyOn(Database.prototype, 'query').mockImplementation(function (this: Database, sql: string) {
    if (sql === 'PRAGMA database_list' && !setupDatabases.has(this)) {
      setupDatabases.add(this);

      if (setupDatabases.size === 2) {
        observed.clone = this;
        native.execDatabase(this, 'CREATE TABLE unexpected_host_clone_fixture(id INTEGER PRIMARY KEY)');
        insertedExtraTable = true;
      }
    }

    return native.queryDatabase(this, sql);
  });

  try {
    await expectRejection(prepare(host, mastra), /cloned Host plus pinned schema closure differs/u);
  } finally {
    observing.mockRestore();
  }

  expect(observed.clone).toBeDefined();
  expect(insertedExtraTable).toBe(true);
  expect(() => observed.clone?.query('SELECT 1').get()).toThrow();
}

export async function outerClose() {
  const { host, mastra } = await images.sourcePair();
  const closeError = new Error('unified target close acknowledgement failed');
  const opened: Database[] = [];
  const targets = new Set<Database>();
  let targetCloseReached = false;

  const opening = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    const database = native.deserializeDatabase(bytes, options);
    opened.push(database);

    return database;
  });

  const executing = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, ...args) {
    const result = native.execDatabase(this, ...args);

    if (String(args[0]).includes('CREATE TABLE vida_workspace_storage_migration')) targets.add(this);

    return result;
  });

  const closing = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args) {
    native.closeDatabase(this, ...args);

    if (targets.has(this)) {
      targetCloseReached = true;
      throw closeError;
    }
  });

  let failure: unknown;

  try {
    failure = await rejectionReason(prepare(host, mastra));
  } finally {
    closing.mockRestore();
    executing.mockRestore();
    opening.mockRestore();
  }

  expect(targets.size).toBe(1);
  expect(targetCloseReached).toBe(true);
  expect(opened.length).toBeGreaterThan(0);
  expect(failure).toBeInstanceOf(AggregateError);

  if (!(failure instanceof AggregateError)) throw new Error('Expected the close acknowledgement error.');
  expect(failure.message).toBe('existing merge database close failed');
  expect(failure.errors).toEqual([closeError]);

  for (const database of opened) expect(() => database.query('SELECT 1').get()).toThrow();
}

export async function unsupportedBinding() {
  const { host, mastra } = await images.sourcePair();
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);
  const opening = spyOn(Database, 'deserialize');

  try {
    await expectRejection(
      Promise.resolve().then(() =>
        callWithUntrustedArguments(prepareUnifiedExistingStorageImage, [
          host,
          mastra,
          {
            ...images.binding(host, mastra),
            schema: 'VidaExistingStorageMerge/v0',
          },
        ]),
      ),
      /Existing storage merge: unsupported binding/u,
    );
    expect(opening).not.toHaveBeenCalled();
    images.expectUnchanged(host, mastra, hostBefore, mastraBefore);
  } finally {
    opening.mockRestore();
  }
}
