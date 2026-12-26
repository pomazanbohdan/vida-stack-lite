import { expectReturned } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { expect } from 'bun:test';
import { LibSQLStore } from '@mastra/libsql';
import { initializeHostDatabaseSchema } from '../../src/host-state.js';
import {
  type ClosedDatabaseImage,
  type ExistingMergeBinding,
  type UnifiedDatabaseImage,
} from '../../src/config/project-upgrade-existing-storage.js';
import { createInMemoryBunSqliteClient } from '../../src/orchestration/bun-sqlite-client.js';

const workspaceId = 'a'.repeat(64);
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function closedImage(database: Database): ClosedDatabaseImage {
  const bytes = Buffer.from(database.serialize());

  return { device: 'fixture-device', inode: 'fixture-inode', size: bytes.byteLength, sha256: sha256(bytes), bytes };
}

export function countUserTableRows(database: Database): bigint {
  const tables = database
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
    )
    .all();

  return tables.reduce((total, { name }) => {
    const quoted = '"' + name.replaceAll('"', '""') + '"';

    const count = database
      .query<{ count: number | bigint }, []>('SELECT COUNT(*) AS count FROM ' + quoted)
      .get()?.count;

    if (count === undefined) throw new Error('SQLite row count is unavailable for table ' + name);

    return total + BigInt(count);
  }, 0n);
}

export function buildImage(configure: (database: Database) => void, source?: ClosedDatabaseImage): ClosedDatabaseImage {
  const options = { strict: true, safeIntegers: true };

  const database = source
    ? Database.deserialize(Buffer.from(source.bytes), options)
    : new Database(':memory:', options);

  try {
    configure(database);

    return closedImage(database);
  } finally {
    database.close(true);
  }
}

let hostTemplate: ClosedDatabaseImage | undefined;

export function makeHost(sequenceValue?: bigint | number | string) {
  if (sequenceValue !== undefined) return createHost(sequenceValue);
  hostTemplate ??= createHost(9007199254740993n);

  return { ...hostTemplate, bytes: Buffer.from(hostTemplate.bytes) };
}

function createHost(sequenceValue: bigint | number | string): ClosedDatabaseImage {
  return buildImage((database) => {
    initializeHostDatabaseSchema(database);
    database
      .query('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
      .run(workspaceId, 'merge-fixture', 'row-1', 1, '{"state":"kept"}', 'b'.repeat(64));
    database.exec(
      'CREATE TABLE merge_sequence_fixture(id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, ordinal INTEGER NOT NULL, body BLOB NOT NULL)',
    );
    const insert = database.query('INSERT INTO merge_sequence_fixture(group_id,ordinal,body) VALUES(?,?,?)');
    insert.run('same-group', 9007199254740993n, Buffer.from([0, 1, 127, 128, 255]));
    insert.run('same-group', 9007199254740993n, Buffer.from([0, 1, 127, 128, 255]));
    insert.run('same-group', 9007199254740995n, Buffer.from([255, 128, 127, 1, 0]));
    database.query('DELETE FROM merge_sequence_fixture WHERE id=3').run();
    database.query("UPDATE sqlite_sequence SET seq=? WHERE name='merge_sequence_fixture'").run(sequenceValue);
    database.exec(
      'CREATE TABLE merge_sequence_secondary_fixture(id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL)',
    );
    database.query('INSERT INTO merge_sequence_secondary_fixture(label) VALUES(?)').run('secondary-sequence');
    database.query("UPDATE sqlite_sequence SET seq=? WHERE name='merge_sequence_secondary_fixture'").run(41);
  });
}

export function makeHostWithLogicalInsertionOrder(reverse: boolean): ClosedDatabaseImage {
  return buildImage((database) => {
    database.exec('CREATE TABLE logical_order_fixture(key TEXT PRIMARY KEY, value TEXT NOT NULL)');

    const rows = [
      { key: 'alpha', value: 'first' },
      { key: 'bravo', value: 'second' },
      { key: 'charlie', value: 'third' },
    ];

    const insert = database.query('INSERT INTO logical_order_fixture(key,value) VALUES(?,?)');

    for (const row of reverse ? [...rows].reverse() : rows) insert.run(row.key, row.value);
  });
}

export function makeHostWithForeignKeyViolation(): ClosedDatabaseImage {
  return buildImage((database) => {
    initializeHostDatabaseSchema(database);
    database.exec('PRAGMA foreign_keys=OFF');
    database.exec('CREATE TABLE merge_fk_parent(id TEXT PRIMARY KEY)');
    database.exec(
      'CREATE TABLE merge_fk_child(id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES merge_fk_parent(id))',
    );
    database.query('INSERT INTO merge_fk_child VALUES(?,?)').run('orphan', 'missing-parent');
  });
}

export function makeHostWithCheckConstraintViolation(): ClosedDatabaseImage {
  return buildImage((database) => {
    initializeHostDatabaseSchema(database);
    database.exec('CREATE TABLE merge_integrity_fixture(id INTEGER CHECK(id > 0))');
    database.exec('PRAGMA ignore_check_constraints=ON');
    database.query('INSERT INTO merge_integrity_fixture VALUES(?)').run(-1);
    database.exec('PRAGMA ignore_check_constraints=OFF');
  });
}

export function makeHostWithUnownedSequenceRow(): ClosedDatabaseImage {
  return buildImage((database) => {
    database.query('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)').run('unowned_sequence_fixture', 9);
  }, makeHost());
}

export function makeHostWithCheckFixture(): ClosedDatabaseImage {
  return buildImage((database) => {
    database.exec('CREATE TABLE final_integrity_fixture(value INTEGER NOT NULL CHECK(value > 0))');
    database.query('INSERT INTO final_integrity_fixture VALUES(1)').run();
  }, makeHost());
}

export function makeHostOverTableBound(): ClosedDatabaseImage {
  return buildImage((database) => {
    database.exec('PRAGMA page_size=512');
    initializeHostDatabaseSchema(database);
    database.exec('CREATE TABLE merge_schema_bound_fixture(id INTEGER PRIMARY KEY, indexed_value INTEGER NOT NULL)');
    database.exec(
      Array.from(
        { length: 1025 },
        (_, index) =>
          'CREATE INDEX merge_schema_bound_fixture_index_' + index + ' ON merge_schema_bound_fixture(indexed_value)',
      ).join(';'),
    );
  });
}

export function makeHostOverSingleTableRowBound(rowCount = 100001): ClosedDatabaseImage {
  return buildImage((database) => {
    initializeHostDatabaseSchema(database);
    database.exec('CREATE TABLE merge_row_bound_fixture(id INTEGER PRIMARY KEY)');
    database.exec(
      'WITH RECURSIVE rows(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM rows WHERE id<' +
        rowCount +
        ') ' +
        'INSERT INTO merge_row_bound_fixture SELECT id FROM rows',
    );
  });
}

export function makeHostOverCombinedRowBound(): ClosedDatabaseImage {
  return buildImage((database) => {
    initializeHostDatabaseSchema(database);
    database.exec('CREATE TABLE merge_combined_row_fixture_a(id INTEGER PRIMARY KEY)');
    database.exec('CREATE TABLE merge_combined_row_fixture_b(id INTEGER PRIMARY KEY)');
    database.exec(
      'WITH RECURSIVE rows(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM rows WHERE id<50001) ' +
        'INSERT INTO merge_combined_row_fixture_a SELECT id FROM rows',
    );
    database.exec(
      'WITH RECURSIVE rows(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM rows WHERE id<50001) ' +
        'INSERT INTO merge_combined_row_fixture_b SELECT id FROM rows',
    );
  });
}

export function oversizedHostImage(): ClosedDatabaseImage {
  return buildImage((database) => {
    database.exec('CREATE TABLE oversized_fixture(payload BLOB NOT NULL)');
    database.query('INSERT INTO oversized_fixture(payload) VALUES(zeroblob(?))').run(4 * 1024 * 1024);
  });
}

let mastraFixtureTemplate: ClosedDatabaseImage | undefined;

export async function makeMastra(): Promise<ClosedDatabaseImage> {
  if (mastraFixtureTemplate === undefined) {
    const database = new Database(':memory:', { strict: true, safeIntegers: true });
    const client = createInMemoryBunSqliteClient(database);
    const storage = new LibSQLStore({ id: 'existing-storage-merge-test', client });
    let initialized: ClosedDatabaseImage | undefined;

    try {
      await storage.init();
      await client.settle();
      const memory = await storage.getStore('memory');

      if (!memory) throw new Error('Mastra memory store is unavailable');
      await memory.saveThread({
        thread: {
          id: 'merge-thread-1',
          resourceId: 'merge-resource-1',
          title: 'merge preservation fixture',
          createdAt: new Date('2026-02-03T04:05:06.000Z'),
          updatedAt: new Date('2026-02-03T04:05:07.000Z'),
          metadata: { fixture: 'existing-storage-merge' },
        },
      });
      await client.settle();
      initialized = closedImage(database);
    } finally {
      await storage.close();
      database.close(true);
    }

    if (initialized === undefined) throw new Error('Mastra fixture initialization produced no closed image');

    mastraFixtureTemplate = initialized;
  }

  return { ...mastraFixtureTemplate, bytes: Buffer.from(mastraFixtureTemplate.bytes) };
}

export function binding(host: ClosedDatabaseImage, mastra: ClosedDatabaseImage): ExistingMergeBinding {
  return {
    schema: 'VidaExistingStorageMerge/v1',
    operation_id: 'merge-fixture-001',
    workspace_id: workspaceId,
    plan_digest: 'c'.repeat(64),
    held_fence_token_digest: 'd'.repeat(64),
    source_host_digest: host.sha256,
    source_mastra_digest: mastra.sha256,
  };
}

function openUnified(bytesBase64: string): Database {
  return expectReturned(() =>
    Database.deserialize(Buffer.from(bytesBase64, 'base64'), { strict: true, safeIntegers: true }),
  );
}

export function openHost() {
  return Database.deserialize(Buffer.from(makeHost().bytes), { strict: true, safeIntegers: true });
}

export async function sourcePair() {
  return { host: makeHost(), mastra: await makeMastra() };
}

export function inspectUnified(image: UnifiedDatabaseImage, inspect: (database: Database) => void) {
  const database = openUnified(image.bytes_base64);

  try {
    inspect(database);
  } finally {
    database.close(true);
  }
}

export function inputSnapshot(host: ClosedDatabaseImage, mastra: ClosedDatabaseImage) {
  return { hostBefore: Buffer.from(host.bytes), mastraBefore: Buffer.from(mastra.bytes) };
}

export function expectUnchanged(
  host: ClosedDatabaseImage,
  mastra: ClosedDatabaseImage,
  hostBefore: Buffer,
  mastraBefore: Buffer,
) {
  expect(Buffer.from(host.bytes).equals(hostBefore)).toBe(true);
  expect(Buffer.from(mastra.bytes).equals(mastraBefore)).toBe(true);
}
