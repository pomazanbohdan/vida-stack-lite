import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { LibSQLStore } from '@mastra/libsql';
import canonicalize from 'canonicalize';
import { initializeHostDatabaseSchema, initializeTaskSourceBindingWorkProjectionSchema } from '../src/host-state.js';
import type { ClosedDatabaseImage, ExistingMergeBinding } from '../src/config/project-upgrade-existing-storage.js';
import { prepareUnifiedExistingStorageImage } from '../src/config/project-upgrade-existing-storage.js';
import { prepareInitialWorkspaceDatabaseImage } from '../src/config/project-upgrade-storage.js';
import { createInMemoryBunSqliteClient } from '../src/orchestration/bun-sqlite-client.js';
import { serviceOperationCustodySchemaSql } from '../src/config/service-operation-custody.js';
import { expectRejection } from './helpers/expect-rejection.js';
import { isBigIntValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

const operationTable = 'agent_host_task_source_binding_operation';
const projectionIndex = 'agent_host_task_source_binding_operation_work';
const custodyTable = 'agent_host_service_operation_custody';
const workspaceId = 'a'.repeat(64);
const requestDigest = 'b'.repeat(64);
const ownerDomain = "owner_kind IN ('release-pack-worker','release-worker')";
const phaseDomain = "phase IN ('launching','in_flight','unknown','prepared','terminal')";

interface SchemaObject {
  readonly type: string;
  readonly name: string;
  readonly table_name: string;
  readonly sql: string | null;
}

interface TableColumn {
  readonly name: string;
  readonly type: string;
  readonly notnull: number | bigint;
  readonly pk: number | bigint;
}

interface TableIndex {
  readonly name: string;
  readonly unique: number | bigint;
  readonly partial: number | bigint;
}

interface IndexKey {
  readonly name: string | null;
  readonly seqno: number | bigint;
  readonly desc: number | bigint;
  readonly coll: string;
  readonly key: number | bigint;
}

function rowCount(database: Database, table: string) {
  const quoted = table.replaceAll('"', '""');
  const row = database.query<{ count: number | bigint }, []>(`SELECT COUNT(*) AS count FROM "${quoted}"`).get();

  return BigInt(row?.count ?? -1);
}

type ExpectedColumn = readonly [name: string, type: 'TEXT' | 'INTEGER', notNull: bigint, primaryKey: bigint];

function expectColumns(database: Database, table: string, expected: readonly ExpectedColumn[]) {
  const columns = database.query<TableColumn, []>(`PRAGMA table_info(${table})`).all();
  expect(columns.map((c) => c.name)).toEqual(expected.map(([name]) => name));
  expect(columns.map((c) => c.type)).toEqual(expected.map(([, type]) => type));
  expect(columns.map((c) => BigInt(c.notnull))).toEqual(expected.map(([, , required]) => required));
  expect(columns.map((c) => BigInt(c.pk))).toEqual(expected.map(([, , , key]) => key));
}

function schemaSnapshot(database: Database): SchemaObject[] {
  return database
    .query<SchemaObject, []>(
      "SELECT type,name,tbl_name AS table_name,sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
    )
    .all();
}

function expectFreshOperationContract(database: Database): void {
  expectColumns(database, operationTable, [
    ['workspace_id', 'TEXT', 1n, 1n],
    ['operation_id', 'TEXT', 1n, 2n],
    ['request_id', 'TEXT', 1n, 0n],
    ['request_digest', 'TEXT', 1n, 0n],
    ['work_id', 'TEXT', 1n, 0n],
    ['revision', 'INTEGER', 1n, 0n],
    ['payload', 'TEXT', 1n, 0n],
    ['digest', 'TEXT', 1n, 0n],
  ]);

  const indexes = database.query<TableIndex, []>(`PRAGMA index_list(${operationTable})`).all();
  const workIndex = indexes.find((index) => index.name === projectionIndex);
  expect(workIndex).toBeDefined();

  if (!workIndex) throw new Error('fresh projection index is missing');
  expect(BigInt(workIndex.unique)).toBe(0n);
  expect(BigInt(workIndex.partial)).toBe(0n);

  const workKeys = database
    .query<IndexKey, []>(`PRAGMA index_xinfo(${projectionIndex})`)
    .all()
    .filter((column) => BigInt(column.key) === 1n);

  expect(workKeys.map((column) => column.name)).toEqual(['workspace_id', 'work_id', 'operation_id']);
  expect(workKeys.map((column) => BigInt(column.seqno))).toEqual([0n, 1n, 2n]);
  expect(workKeys.every((column) => BigInt(column.desc) === 0n && column.coll === 'BINARY')).toBe(true);

  const requestUnique = indexes.find((index) => {
    if (BigInt(index.unique) !== 1n || BigInt(index.partial) !== 0n) return false;
    const name = index.name.replaceAll('"', '""');
    const keys = database.query<Pick<IndexKey, 'name'>, []>(`PRAGMA index_info("${name}")`).all();

    return keys.map((column) => column.name).join(',') === 'workspace_id,request_id';
  });

  expect(requestUnique).toBeDefined();
  expect(rowCount(database, operationTable)).toBe(0n);
}

function expectFreshServiceCustodyContract(database: Database): void {
  const actual = schemaSnapshot(database).filter((entry) => entry.type === 'table' && entry.name === custodyTable);
  expect(actual).toEqual([
    { type: 'table', name: custodyTable, table_name: custodyTable, sql: serviceOperationCustodySchemaSql() },
  ]);
  expectColumns(database, custodyTable, [
    ['workspace_id', 'TEXT', 1n, 1n],
    ['owner_kind', 'TEXT', 1n, 0n],
    ['operation_id', 'TEXT', 1n, 2n],
    ['request_digest', 'TEXT', 1n, 0n],
    ['owner_token', 'TEXT', 0n, 0n],
    ['revision', 'INTEGER', 1n, 0n],
    ['phase', 'TEXT', 1n, 0n],
    ['evidence_digest', 'TEXT', 0n, 0n],
    ['launch_pid', 'INTEGER', 0n, 0n],
    ['handoff_digest', 'TEXT', 0n, 0n],
    ['handoff_from_kind', 'TEXT', 0n, 0n],
    ['handoff_from_phase', 'TEXT', 0n, 0n],
    ['handoff_from_request_digest', 'TEXT', 0n, 0n],
    ['handoff_from_revision', 'INTEGER', 0n, 0n],
    ['handoff_from_evidence_digest', 'TEXT', 0n, 0n],
  ]);
  expect(actual[0]?.sql).toContain("owner_kind IN ('release-pack-worker','release-worker')");
  expect(actual[0]?.sql).toContain(ownerDomain);
  expect(actual[0]?.sql).toContain(phaseDomain);
}

function expectProjectionDenial(workColumn: 'missing' | 'nullable') {
  const database = new Database(':memory:', { strict: true, safeIntegers: true });

  try {
    const column = workColumn === 'missing' ? '' : 'work_id TEXT,';
    database.exec(
      `CREATE TABLE ${operationTable} (` +
        'workspace_id TEXT NOT NULL,operation_id TEXT NOT NULL,request_id TEXT NOT NULL,' +
        `request_digest TEXT NOT NULL,${column}revision INTEGER NOT NULL,payload TEXT NOT NULL,` +
        'digest TEXT NOT NULL,PRIMARY KEY(workspace_id,operation_id),UNIQUE(workspace_id,request_id))',
    );
    const before = schemaSnapshot(database);
    const initialize = () => initializeTaskSourceBindingWorkProjectionSchema(database);

    if (workColumn === 'missing') expect(initialize).toThrow();
    else expect(initialize).toThrow(/projection column/u);
    expect(schemaSnapshot(database)).toEqual(before);
  } finally {
    database.close(true);
  }
}

describe('fresh task-source work projection schema contract', () => {
  test('prepares an empty fresh image with the exact projection table and required indexes', async () => {
    const image = await prepareInitialWorkspaceDatabaseImage({
      schema: 'VidaWorkspaceBootstrap/v1',
      operation_id: 'fresh-projection-001',
      workspace_id: '0'.repeat(64),
      plan_digest: '1'.repeat(64),
      bundle_digest: '2'.repeat(64),
      input_digest: '3'.repeat(64),
      authority_digest: '4'.repeat(64),
      token_digest: '5'.repeat(64),
    });

    const database = deserialize(image.bytes_base64);

    try {
      expectFreshOperationContract(database);
      expectFreshServiceCustodyContract(database);

      for (const entry of image.database_schema.filter((item) => item.type === 'table')) {
        expect(rowCount(database, entry.name)).toBe(entry.name === 'vida_workspace_bootstrap' ? 1n : 0n);
      }
    } finally {
      database.close(true);
    }
  });

  test('denies an existing legacy operation table without silently rewriting it', () => {
    expectProjectionDenial('missing');
  });

  test('rejects a malformed projection and rolls back any attempted index creation', () => {
    expectProjectionDenial('nullable');
  });
});

interface TableRowsSnapshot {
  readonly table: string;
  readonly columns: string[];
  readonly rows: unknown[][];
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function closedImage(database: Database): ClosedDatabaseImage {
  const bytes = Buffer.from(database.serialize());

  return { device: 'fixture-device', inode: 'fixture-inode', size: bytes.byteLength, sha256: sha256(bytes), bytes };
}

function rowsSnapshot(database: Database, schema: readonly SchemaObject[]): TableRowsSnapshot[] {
  const tables = schema.flatMap((entry) => (entry.type === 'table' ? [entry.name] : []));

  return tables.map((table) => {
    const quoted = '"' + table.replaceAll('"', '""') + '"';

    const columns = database
      .query<{ name: string; hidden: number | bigint }, []>('PRAGMA table_xinfo(' + quoted + ')')
      .all()
      .filter((column) => BigInt(column.hidden) === 0n)
      .map((column) => column.name);

    const projection = columns.map((column) => '"' + column.replaceAll('"', '""') + '"').join(',');
    const rawRows: unknown = database.query(`SELECT ${projection} FROM ${quoted}`).values();

    if (!Array.isArray(rawRows) || !rawRows.every((row) => Array.isArray(row)))
      throw new Error('SQLite fixture rows are not row arrays');
    const rows: unknown[][] = rawRows;

    const encoded = rows.map((row) =>
      row.map((value) => {
        if (value instanceof Uint8Array) return { blob_base64: Buffer.from(value).toString('base64') };

        if (isBigIntValue(value)) return { integer_decimal: value.toString() };

        if (value === null || isStringValue(value) || isNumberValue(value)) return value;

        throw new Error('SQLite fixture row value is outside the fixture contract');
      }),
    );

    return { table, columns, rows: encoded };
  });
}

function canonicalRows(value: readonly unknown[], label: 'row' | 'table rows') {
  const serialized = canonicalize(value);

  if (serialized === undefined) throw new Error('captured ' + label + ' could not be canonicalized');

  return serialized;
}

function logicalRowsDigest(snapshots: readonly TableRowsSnapshot[]): string {
  const parts = snapshots.map((snapshot) => ({
    name: snapshot.table,
    columns: snapshot.columns,
    rows: snapshot.rows.map((row) => canonicalRows(row, 'row')).sort(),
  }));

  return sha256(Buffer.from(canonicalRows(parts, 'table rows'), 'utf8'));
}

function captureImage(database: Database) {
  const schema = schemaSnapshot(database);
  const rows = rowsSnapshot(database, schema);

  return { image: closedImage(database), schema, rows, rowsDigest: logicalRowsDigest(rows) };
}

async function makeMastraImage() {
  const database = new Database(':memory:', { strict: true, safeIntegers: true });
  const client = createInMemoryBunSqliteClient(database);
  const storage = new LibSQLStore({ id: 'service-custody-producer-fixture', client });

  try {
    await storage.init();
    await client.settle();
    const memory = await storage.getStore('memory');

    if (!memory) throw new Error('Mastra memory store is unavailable');
    await memory.saveThread({
      thread: {
        id: 'producer-mastra-thread',
        resourceId: 'producer-mastra-resource',
        title: 'producer preservation fixture',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
        updatedAt: new Date('2026-01-02T03:04:06.000Z'),
        metadata: { fixture: 'service-custody-producer' },
      },
    });
    await client.settle();
    const captured = captureImage(database);
    const { rows } = captured;
    expect(rows.some((table) => table.rows.some((row) => row.includes('producer-mastra-thread')))).toBe(true);
    expect(rows.some((table) => table.rows.length > 0)).toBe(true);

    return captured;
  } finally {
    await storage.close();
    database.close(true);
  }
}

function makeHostImage(serviceTable: 'absent' | 'malformed' | 'populated' | 'corrupt' = 'absent') {
  const database = new Database(':memory:', { strict: true, safeIntegers: true });

  try {
    initializeHostDatabaseSchema(database);
    database
      .query('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
      .run(workspaceId, 'producer-fixture', 'host-row', 7, '{"record":"host"}', requestDigest);
    database.exec(
      'CREATE TABLE producer_blob_integer_fixture (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL CHECK(ordinal>0), body BLOB NOT NULL)',
    );
    database
      .query('INSERT INTO producer_blob_integer_fixture VALUES(?,?,?)')
      .run('blob-row', 9007199254740993n, Buffer.from([0, 1, 127, 128, 255]));

    if (serviceTable === 'corrupt') {
      database.exec('PRAGMA ignore_check_constraints=ON');
      database.exec('UPDATE producer_blob_integer_fixture SET ordinal=-1');
    }

    if (serviceTable === 'malformed') {
      database.exec('CREATE TABLE ' + custodyTable + '(workspace_id TEXT NOT NULL,phase TEXT NOT NULL)');
    } else if (serviceTable === 'populated') {
      database.exec(serviceOperationCustodySchemaSql());
      custodyInsert(database).run(...custodyValues('already-owned', 'prepared', 'c'.repeat(64)));
    }

    return captureImage(database);
  } finally {
    database.close(true);
  }
}

function binding(host: ClosedDatabaseImage, mastra: ClosedDatabaseImage): ExistingMergeBinding {
  return {
    schema: 'VidaExistingStorageMerge/v1',
    operation_id: 'service-custody-producer-merge',
    workspace_id: workspaceId,
    plan_digest: 'd'.repeat(64),
    held_fence_token_digest: 'e'.repeat(64),
    source_host_digest: host.sha256,
    source_mastra_digest: mastra.sha256,
  };
}

function deserialize(bytesBase64: string): Database {
  return Database.deserialize(Buffer.from(bytesBase64, 'base64'), { strict: true, safeIntegers: true });
}

function custodyInsert(database: Database) {
  return database.query(`INSERT INTO ${custodyTable} VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
}

function custodyValues(operation: string, phase: 'prepared' | 'launching', evidence: string | null) {
  const handoff = [null, null, null, null, null, null] as const;

  return [workspaceId, 'release-worker', operation, requestDigest, null, 1, phase, evidence, null, ...handoff] as const;
}

function expectCustodyChecksAndRestoreEmpty(database: Database): void {
  const insert = custodyInsert(database);
  const control = custodyValues('check-valid-control', 'launching', null);

  insert.run(...control);
  expect(rowCount(database, custodyTable)).toBe(1n);

  const violations = [
    ['workspace length', 0, 'short-workspace', 'length(workspace_id)=64'],
    ['request digest length', 3, 'c'.repeat(63), 'length(request_digest)=64'],
    ['owner kind domain', 1, 'unsupported-worker', ownerDomain],
    ['phase domain', 6, 'queued', phaseDomain],
    ['positive revision', 5, 0, 'revision>0'],
    ['positive launch PID', 8, 0, 'launch_pid IS NULL OR launch_pid>0'],
  ] as const;

  for (const [label, index, value, expectedError] of violations) {
    const invalid: (string | number | null)[] = [...control];
    invalid[2] = 'check-invalid-' + label.replaceAll(' ', '-');
    invalid[index] = value;
    database.exec('SAVEPOINT custody_check_case');

    try {
      let caught: unknown;

      try {
        insert.run(...invalid);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);

      if (!(caught instanceof Error)) throw new Error('Custody check rejection is not an Error');
      expect(caught.message).toBe('CHECK constraint failed: ' + expectedError);
    } finally {
      database.exec('ROLLBACK TO custody_check_case');
      database.exec('RELEASE custody_check_case');
    }

    expect(rowCount(database, custodyTable)).toBe(1n);
  }

  database.query('DELETE FROM ' + custodyTable + ' WHERE operation_id=?').run('check-valid-control');
  expect(rowCount(database, custodyTable)).toBe(0n);
}

async function expectRejectedMerge(mode: Parameters<typeof makeHostImage>[0], expectedError: string) {
  const host = makeHostImage(mode);
  const mastra = await makeMastraImage();
  const hostBefore = Buffer.from(host.image.bytes);
  const mastraBefore = Buffer.from(mastra.image.bytes);
  await expectRejection(
    prepareUnifiedExistingStorageImage(host.image, mastra.image, binding(host.image, mastra.image)),
    expectedError,
  );
  expect(Buffer.from(host.image.bytes)).toEqual(hostBefore);
  expect(Buffer.from(mastra.image.bytes)).toEqual(mastraBefore);
}

describe('existing storage service custody producer', () => {
  test('rejects a correctly hashed image with violated SQLite constraints and preserves both inputs', async () => {
    await expectRejectedMerge('corrupt', 'Existing storage merge: an input image fails integrity_check');
  });

  test('preserves populated Host and Mastra images and adds the exact empty service table', async () => {
    const host = makeHostImage();
    const mastra = await makeMastraImage();
    const hostBefore = Buffer.from(host.image.bytes);
    const mastraBefore = Buffer.from(mastra.image.bytes);

    const unified = await prepareUnifiedExistingStorageImage(
      host.image,
      mastra.image,
      binding(host.image, mastra.image),
    );

    expect(Buffer.from(host.image.bytes)).toEqual(hostBefore);
    expect(Buffer.from(mastra.image.bytes)).toEqual(mastraBefore);

    const merged = deserialize(unified.bytes_base64);

    try {
      const mergedSchema = schemaSnapshot(merged);
      expect(
        mergedSchema.filter((entry) =>
          host.schema.some((source) => source.name === entry.name && source.type === entry.type),
        ),
      ).toEqual(host.schema);

      for (const source of [host, mastra]) expect(rowsSnapshot(merged, source.schema)).toEqual(source.rows);

      expect(unified.host_rows_digest).toBe(host.rowsDigest);
      expect(unified.mastra_rows_digest).toBe(mastra.rowsDigest);
      expectFreshServiceCustodyContract(merged);
      expectCustodyChecksAndRestoreEmpty(merged);

      const sentinel = merged
        .query<{ payload: string; digest: string }, []>(
          'SELECT payload,digest FROM vida_workspace_storage_migration WHERE id=1',
        )
        .get();

      const sentinelPayload = canonicalize({
        ...binding(host.image, mastra.image),
        host_rows_digest: host.rowsDigest,
        mastra_rows_digest: mastra.rowsDigest,
      });

      if (sentinelPayload === undefined)
        throw new Error('independent migration sentinel payload is not canonicalizable');
      expect(sentinel).toEqual({ payload: sentinelPayload, digest: sha256(Buffer.from(sentinelPayload, 'utf8')) });
    } finally {
      merged.close(true);
    }
  });

  test.each([
    ['malformed service table', 'malformed', 'Service operation custody: owned service table is absent or differs'],
    ['pre-populated service table', 'populated', 'Service operation custody: prepared service table must be empty'],
  ] as const)('rejects a %s and leaves the exact source images untouched', async (_label, mode, expectedError) => {
    await expectRejectedMerge(mode, expectedError);
  });
});
