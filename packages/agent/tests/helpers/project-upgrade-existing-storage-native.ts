import { Database, type SQLQueryBindings, type Statement } from 'bun:sqlite';
import { expect } from 'bun:test';
import { LibSQLStore } from '@mastra/libsql';

const nativeDeserialize = Database.deserialize.bind(Database);

function ownMethod<T extends typeof Database.prototype | typeof LibSQLStore.prototype, K extends keyof T>(
  owner: T,
  key: K,
): T[K] {
  const method = owner[key];

  if (Object.getOwnPropertyDescriptor(owner, key)?.value !== method)
    throw new Error('Native method unavailable: ' + String(key));

  return method;
}

const nativeMethods = {
  initStore: ownMethod(LibSQLStore.prototype, 'init'),
  closeStore: ownMethod(LibSQLStore.prototype, 'close'),
  query: ownMethod(Database.prototype, 'query'),
  serialize: ownMethod(Database.prototype, 'serialize'),
  closeDatabase: ownMethod(Database.prototype, 'close'),
  exec: ownMethod(Database.prototype, 'exec'),
};

export function serializeDatabase(database: Database, ...args: Parameters<typeof Database.prototype.serialize>) {
  return nativeMethods.serialize.apply(database, args);
}

export function closeDatabase(database: Database, ...args: Parameters<typeof Database.prototype.close>) {
  return nativeMethods.closeDatabase.apply(database, args);
}

export function execDatabase(database: Database, ...args: Parameters<typeof Database.prototype.exec>) {
  return nativeMethods.exec.apply(database, args);
}

export function initializeStore(store: LibSQLStore, ...args: Parameters<typeof LibSQLStore.prototype.init>) {
  return nativeMethods.initStore.apply(store, args);
}

export function closeStore(store: LibSQLStore, ...args: Parameters<typeof LibSQLStore.prototype.close>) {
  return nativeMethods.closeStore.apply(store, args);
}

export function queryDatabase<Row, Bindings extends SQLQueryBindings | SQLQueryBindings[]>(
  database: Database,
  sql: string,
): ReturnType<typeof Database.prototype.query<Row, Bindings>> {
  const query = nativeMethods.query<Row, Bindings>;

  return query.call(database, sql);
}

export function deserializeDatabase(
  bytes: Parameters<typeof Database.deserialize>[0],
  options: boolean | Parameters<typeof Database.deserialize>[1],
): Database {
  if (options === true || options === false) return nativeDeserialize(bytes, options);

  return nativeDeserialize(bytes, options);
}

export function serializedBytesEqual(bytes: Parameters<typeof Database.deserialize>[0], expected: Uint8Array): boolean {
  const view = ArrayBuffer.isView(bytes)
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes);

  return Buffer.from(view).equals(expected);
}

export function nativeStatementMember<Row, Bindings extends SQLQueryBindings[]>(
  statement: Statement<Row, Bindings>,
  property: PropertyKey,
) {
  switch (property) {
    case 'all':
      return statement.all.bind(statement);
    case 'get':
      return statement.get.bind(statement);
    case 'iterate':
      return statement.iterate.bind(statement);
    case 'raw':
      return statement.raw.bind(statement);
    case 'run':
      return statement.run.bind(statement);
    case 'values':
      return statement.values.bind(statement);
    case 'finalize':
      return statement.finalize.bind(statement);
    default:
      throw new Error('Unexpected native SQLite statement member: ' + String(property));
  }
}

export type SetupDatabaseObservation = { database?: Database };

export type InventoryDatabaseObservation = { inventoryBuilder?: Database };

export type CloneDatabaseObservation = { clone?: Database };

export type TargetDatabaseObservation = { target?: Database };

export function closeProbe(db: Database) {
  const statement = db.prepare<{ value: number | bigint }, []>('SELECT 1 AS value UNION ALL SELECT 2 AS value');
  const cursor = statement.iterate();

  return {
    first: cursor.next(),
    next: () => cursor.next(),
    all: () => statement.all(),
    finalize: () => statement.finalize(),
  };
}

export type CloseProbe = ReturnType<typeof closeProbe>;

export function expectClosed(probes: CloseProbe[]) {
  for (const probe of probes) {
    expect(probe.first).toEqual({ value: { value: 1n }, done: false });
    expect(probe.next).toThrow('Database has closed');
    expect(probe.all).toThrow('Database has closed');
  }
}
