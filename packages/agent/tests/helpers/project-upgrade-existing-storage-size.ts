import { expectRejection, expectReturned } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import { LibSQLStore } from '@mastra/libsql';
import { initializeHostDatabaseSchema } from '../../src/host-state.js';
import { type ClosedDatabaseImage } from '../../src/config/project-upgrade-existing-storage.js';
import * as images from './project-upgrade-existing-storage-images.ts';
import { deserializeDatabase } from './project-upgrade-existing-storage-native.ts';
import {
  loadFreshStorageImage,
  type PrepareUnifiedExistingStorageImage,
  prepareUnifiedExistingStorageImage,
  prepare,
  prepared,
  rejectHost,
} from './project-upgrade-existing-storage-api.ts';

export async function nameCollision() {
  const mastra = await images.makeMastra();

  const mastraDb = Database.deserialize(Buffer.from(mastra.bytes), {
    readonly: true,
    strict: true,
    safeIntegers: true,
  });

  let collisionName: string;

  try {
    collisionName =
      mastraDb
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name LIMIT 1",
        )
        .get()?.name ?? '';
  } finally {
    mastraDb.close(true);
  }

  if (!collisionName) throw new Error('initialized Mastra schema has no table to use for collision fixture');

  const host = images.buildImage((database) => {
    initializeHostDatabaseSchema(database);
    database.exec('CREATE TABLE "' + collisionName.replaceAll('"', '""') + '"(fixture_id TEXT)');
  });

  await expectRejection(prepare(host, mastra), /Host\/Mastra schema name collision/u);
}

export async function sentinel() {
  const host = images.buildImage((database) => {
    database.exec('CREATE TABLE vida_workspace_storage_migration(id INTEGER PRIMARY KEY)');
  }, images.makeHost());

  const mastra = await images.makeMastra();
  await expectRejection(prepare(host, mastra), /Host already uses the migration sentinel name/u);
}

export async function inputAtLimit() {
  const maximumBytes = 4 * 1024 * 1024;

  const host = images.buildImage((database) => {
    database.exec('PRAGMA page_size=4096');
    database.exec('CREATE TABLE boundary_row(id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
    database.query('INSERT INTO boundary_row VALUES(1,?)').run('kept');
    database.exec('CREATE TABLE capacity_padding(payload BLOB NOT NULL)');
    database.query('INSERT INTO capacity_padding VALUES(zeroblob(?))').run(maximumBytes - 4 * 4096 + 4);
    expect(database.query<{ page_size: bigint }, []>('PRAGMA page_size').get()?.page_size).toBe(4096n);
    expect(database.query<{ page_count: bigint }, []>('PRAGMA page_count').get()?.page_count).toBe(1024n);
    database.exec('DELETE FROM capacity_padding');
    expect(
      database.query<{ freelist_count: bigint }, []>('PRAGMA freelist_count').get()?.freelist_count,
    ).toBeGreaterThan(1000n);
  });

  expect(host.bytes.byteLength).toBe(maximumBytes);
  const before = Buffer.from(host.bytes);
  const mastra = await images.makeMastra();
  const initializing = spyOn(LibSQLStore.prototype, 'init');
  const closing = spyOn(LibSQLStore.prototype, 'close');
  let image: Awaited<ReturnType<PrepareUnifiedExistingStorageImage>>;

  try {
    image = await prepared(host, mastra);
    const initializedStores: readonly unknown[] = initializing.mock.contexts;
    const closedStores: readonly unknown[] = closing.mock.contexts;
    const ownedStores = new Set(initializedStores);
    expect(ownedStores.size).toBeGreaterThan(0);
    expect(closedStores.every((store) => ownedStores.has(store))).toBe(true);
    expect(new Set(closedStores).size).toBe(ownedStores.size);
    expect(closedStores).toHaveLength(ownedStores.size);
  } finally {
    closing.mockRestore();
    initializing.mockRestore();
  }

  expect(image.size).toBeLessThanOrEqual(maximumBytes);
  const { validateUnifiedDatabaseImage } = loadFreshStorageImage();
  expect(expectReturned(() => validateUnifiedDatabaseImage(image))).toEqual(image);
  expect(Buffer.from(host.bytes).equals(before)).toBe(true);
  images.inspectUnified(image, (merged) => {
    expect(merged.query('SELECT * FROM boundary_row').all()).toEqual([{ id: 1n, label: 'kept' }]);
    expect(merged.query('SELECT * FROM capacity_padding').all()).toEqual([]);
    expect(merged.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(
      merged.query<{ count: bigint }, []>('SELECT COUNT(*) AS count FROM mastra_threads').get()?.count,
    ).toBeGreaterThan(0n);
  });
}

export async function oversized() {
  const host = images.oversizedHostImage();
  const mastra = await images.makeMastra();
  const opening = spyOn(Database, 'deserialize');

  try {
    await expectRejection(prepare(host, mastra), /Host image size is unsupported/u);
    expect(opening).not.toHaveBeenCalled();
  } finally {
    opening.mockRestore();
  }
}

export async function invalidHeader(label: 'Host' | 'Mastra') {
  const validHost = images.makeHost();
  const validMastra = await images.makeMastra();
  const emptyBytes = Buffer.alloc(0);

  const emptyImage: ClosedDatabaseImage = {
    ...(label === 'Host' ? validHost : validMastra),
    size: emptyBytes.byteLength,
    sha256: images.sha256(emptyBytes),
    bytes: emptyBytes,
  };

  const host = label === 'Host' ? emptyImage : validHost;
  const mastra = label === 'Mastra' ? emptyImage : validMastra;
  const opening = spyOn(Database, 'deserialize');

  try {
    await expectRejection(
      prepare(host, mastra),
      new RegExp('^Existing storage merge: ' + label + ' image size is unsupported$', 'u'),
    );
    expect(opening).toHaveBeenCalledTimes(label === 'Host' ? 0 : 1);
  } finally {
    opening.mockRestore();
  }
}

export async function staleMetadata(label: 'Host' | 'Mastra', mismatch: 'digest' | 'size', expectedOpens: number) {
  const { host, mastra } = await images.sourcePair();
  const image = label === 'Host' ? host : mastra;
  const invalid = mismatch === 'size' ? { ...image, size: image.size + 1 } : { ...image, sha256: '0'.repeat(64) };
  const invalidHost = label === 'Host' ? invalid : host;
  const invalidMastra = label === 'Mastra' ? invalid : mastra;
  let opens = 0;

  const opening = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    opens++;

    return deserializeDatabase(bytes, options);
  });

  try {
    await expectRejection(
      prepareUnifiedExistingStorageImage(invalidHost, invalidMastra, images.binding(invalidHost, invalidMastra)),
      new RegExp(label + ' image digest differs', 'u'),
    );
    expect(opens).toBe(expectedOpens);
  } finally {
    opening.mockRestore();
  }
}

export async function mixedHeader(label: 'Host' | 'Mastra') {
  const { host, mastra } = await images.sourcePair();
  const original = label === 'Host' ? host : mastra;
  const bytes = Buffer.from(original.bytes);
  bytes[18] = 1;
  bytes[19] = 2;
  const before = Buffer.from(bytes);
  const mixed = { ...original, bytes, sha256: images.sha256(bytes) };
  const invalidHost = label === 'Host' ? mixed : host;
  const invalidMastra = label === 'Mastra' ? mixed : mastra;
  await expectRejection(
    prepareUnifiedExistingStorageImage(invalidHost, invalidMastra, images.binding(invalidHost, invalidMastra)),
  );
  expect(bytes.equals(before)).toBe(true);
}

export async function tooManyObjects() {
  await rejectHost(images.makeHostOverTableBound(), /schema inventory exceeds bound/u);
}

export async function mastraLimit(_label: string, targetCount: number) {
  const initializedMastra = await images.makeMastra();

  const mastra = images.buildImage((database) => {
    const table = database
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name LIMIT 1",
      )
      .get()?.name;

    if (table === undefined) throw new Error('Mastra fixture has no supported table for schema-bound indexes');

    const column = database
      .query<{ name: string }, []>('PRAGMA table_info("' + table.replaceAll('"', '""') + '")')
      .get()?.name;

    if (column === undefined) throw new Error('Mastra fixture table has no column for schema-bound indexes');
    const quotedTable = '"' + table.replaceAll('"', '""') + '"';
    const quotedColumn = '"' + column.replaceAll('"', '""') + '"';

    const initialCount = database
      .query<{ count: bigint }, []>("SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'")
      .get()?.count;

    expect(initialCount).toBeTypeOf('bigint');

    if (initialCount === undefined || initialCount >= BigInt(targetCount))
      throw new Error('Mastra fixture has no room for the exact schema boundary');
    database.exec(
      Array.from(
        { length: targetCount - Number(initialCount) },
        (_, index) =>
          'CREATE VIEW merge_mastra_schema_bound_fixture_' +
          index +
          ' AS SELECT ' +
          quotedColumn +
          ' FROM ' +
          quotedTable,
      ).join(';'),
    );

    const objectCount = database
      .query<{ count: bigint }, []>("SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'")
      .get()?.count;

    expect(objectCount).toBe(BigInt(targetCount));
  }, initializedMastra);

  const host = images.makeHost();
  expect(mastra.size).toBeLessThan(4 * 1024 * 1024);
  const before = Buffer.from(mastra.bytes);
  await expectRejection(
    prepare(host, mastra),
    targetCount === 1024
      ? /Mastra schema differs from pinned empty-init inventory/u
      : /schema inventory exceeds bound/u,
  );
  expect(Buffer.from(mastra.bytes).equals(before)).toBe(true);
}

export async function outputOverflow() {
  const hostDatabase = Database.deserialize(Buffer.from(images.makeHost().bytes), { strict: true, safeIntegers: true });
  let host: ClosedDatabaseImage;

  try {
    hostDatabase.exec('CREATE TABLE merge_output_size_host_fixture(payload BLOB NOT NULL)');
    hostDatabase.query('INSERT INTO merge_output_size_host_fixture(payload) VALUES(zeroblob(?))').run(2_300_000);
    host = images.closedImage(hostDatabase);
  } finally {
    hostDatabase.close(true);
  }

  const mastraDatabase = Database.deserialize(Buffer.from((await images.makeMastra()).bytes), {
    strict: true,
    safeIntegers: true,
  });

  let mastra: ClosedDatabaseImage;

  try {
    const updated = mastraDatabase
      .query('UPDATE mastra_threads SET metadata=? WHERE id=?')
      .run(JSON.stringify({ payload: 'm'.repeat(2_300_000) }), 'merge-thread-1');

    expect(updated.changes).toBe(1);
    mastra = images.closedImage(mastraDatabase);
  } finally {
    mastraDatabase.close(true);
  }

  expect(host.size).toBeLessThan(4 * 1024 * 1024);
  expect(mastra.size).toBeLessThan(4 * 1024 * 1024);
  expect(host.size + mastra.size).toBeGreaterThan(4 * 1024 * 1024);
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);
  await expectRejection(prepare(host, mastra), /unified image exceeds bounded journal capacity/u);
  images.expectUnchanged(host, mastra, hostBefore, mastraBefore);
}
