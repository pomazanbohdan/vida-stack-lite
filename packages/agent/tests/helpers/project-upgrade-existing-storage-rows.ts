import canonicalize from 'canonicalize';
import { expectRejection } from './expect-rejection.ts';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import { initializeHostDatabaseSchema } from '../../src/host-state.js';
import * as images from './project-upgrade-existing-storage-images.ts';
import { queryDatabase, nativeStatementMember } from './project-upgrade-existing-storage-native.ts';
import {
  prepareUnifiedExistingStorageImage,
  expectPreparedImage,
  prepare,
  preserveMergeFixture,
  prepared,
} from './project-upgrade-existing-storage-api.ts';

export async function preserveRows() {
  const { host, mastra } = await images.sourcePair();
  const expectedBinding = images.binding(host, mastra);
  const image = await prepared(host, mastra, expectedBinding);

  expect(image).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: expectedBinding });
  expect(image.schema).toBe('VidaUnifiedWorkspaceImage/v1');
  expect(image.binding).toEqual(expectedBinding);
  expect(image.size).toBeGreaterThan(0);
  expect(image.sha256).toBe(images.sha256(Buffer.from(image.bytes_base64, 'base64')));
  expect(image.host_rows_digest).toMatch(/^[0-9a-f]{64}$/u);
  expect(image.mastra_rows_digest).toMatch(/^[0-9a-f]{64}$/u);
  expect(image.schema_digest).toMatch(/^[0-9a-f]{64}$/u);

  images.inspectUnified(image, (merged) => {
    preserveMergeFixture(merged);

    const migrationRows = merged
      .query<{ id: number | bigint; payload: string; digest: string }, []>(
        'SELECT id,payload,digest FROM vida_workspace_storage_migration',
      )
      .all();

    expect(migrationRows).toHaveLength(1);
    const migrationRow = migrationRows[0];
    expect(migrationRow).toBeDefined();

    if (migrationRow === undefined) throw new Error('expected one migration ledger row');
    expect(migrationRow.id).toBe(1n);

    const expectedMigrationPayload = canonicalize({
      ...expectedBinding,
      host_rows_digest: image.host_rows_digest,
      mastra_rows_digest: image.mastra_rows_digest,
    });

    if (expectedMigrationPayload === undefined)
      throw new Error('expected migration ledger payload could not be canonicalized');
    expect(migrationRow.payload).toBe(expectedMigrationPayload);
    expect(migrationRow.digest).toBe(images.sha256(Buffer.from(expectedMigrationPayload, 'utf8')));

    const schema = merged
      .query<{ type: string; name: string; table_name: string; sql: string | null }, []>(
        'SELECT type,name,tbl_name AS table_name,sql FROM sqlite_master ' +
          "WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
      )
      .all();

    const serializedSchema = canonicalize(schema);

    if (serializedSchema === undefined) throw new Error('reopened unified schema could not be canonicalized');
    expect(image.schema_digest).toBe(images.sha256(Buffer.from(serializedSchema, 'utf8')));
  });
}

export async function largeIntegers() {
  const firstHost = images.makeHost();

  const secondHost = images.buildImage((changedDatabase) => {
    changedDatabase.query('UPDATE merge_sequence_fixture SET ordinal=? WHERE id=1').run(9007199254740997n);
  }, firstHost);

  const mastra = await images.makeMastra();

  const first = await expectPreparedImage(() =>
    prepareUnifiedExistingStorageImage(firstHost, mastra, images.binding(firstHost, mastra)),
  );

  const second = await expectPreparedImage(() =>
    prepareUnifiedExistingStorageImage(secondHost, mastra, images.binding(secondHost, mastra)),
  );

  expect(firstHost.sha256).not.toBe(secondHost.sha256);
  expect(first.host_rows_digest).not.toBe(second.host_rows_digest);

  for (const [image, expectedOrdinal] of [
    [first, 9007199254740993n],
    [second, 9007199254740997n],
  ] as const) {
    images.inspectUnified(image, (merged) => {
      const row = merged
        .query<{ ordinal: number | bigint }, []>('SELECT ordinal FROM merge_sequence_fixture WHERE id=1')
        .get();

      expect(row?.ordinal).toBe(expectedOrdinal);
    });
  }
}

export async function insertionOrder() {
  const forwardHost = images.makeHostWithLogicalInsertionOrder(false);
  const reverseHost = images.makeHostWithLogicalInsertionOrder(true);
  const mastra = await images.makeMastra();

  const canonicalHostRows = canonicalize([
    {
      name: 'logical_order_fixture',
      columns: ['key', 'value'],
      rows: ['["alpha","first"]', '["bravo","second"]', '["charlie","third"]'].sort(),
    },
  ]);

  if (canonicalHostRows === undefined) throw new Error('logical Host fixture could not be canonicalized');
  const expectedHostRowsDigest = images.sha256(Buffer.from(canonicalHostRows, 'utf8'));
  expect(forwardHost.sha256).not.toBe(reverseHost.sha256);
  const forwardBinding = images.binding(forwardHost, mastra);
  const reverseBinding = images.binding(reverseHost, mastra);

  const forward = await expectPreparedImage(() =>
    prepareUnifiedExistingStorageImage(forwardHost, mastra, forwardBinding),
  );

  const reverse = await expectPreparedImage(() =>
    prepareUnifiedExistingStorageImage(reverseHost, mastra, reverseBinding),
  );

  expect(forward).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: forwardBinding });
  expect(reverse).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: reverseBinding });
  expect(forward.host_rows_digest).toBe(expectedHostRowsDigest);
  expect(reverse.host_rows_digest).toBe(expectedHostRowsDigest);
  expect(forward.schema_digest).toBe(reverse.schema_digest);
  expect(forward.binding.source_host_digest).toBe(forwardHost.sha256);
  expect(reverse.binding.source_host_digest).toBe(reverseHost.sha256);

  for (const image of [forward, reverse]) {
    images.inspectUnified(image, (merged) => {
      expect(
        merged
          .query<{ key: string; value: string }, []>('SELECT key,value FROM logical_order_fixture ORDER BY key')
          .all(),
      ).toEqual([
        { key: 'alpha', value: 'first' },
        { key: 'bravo', value: 'second' },
        { key: 'charlie', value: 'third' },
      ]);
    });
  }
}

export async function sqlitePrefix() {
  const names = ['sqliteXledger', 'SQLiteXarchive', 'merge_quote"fixture'] as const;

  const selectNamesSql =
    "SELECT type,name FROM sqlite_master WHERE type='table' AND name IN (" +
    names.map(() => '?').join(',') +
    ') ORDER BY name';

  const expectedTables = names
    .map((name) => ({ type: 'table', name }))
    .sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));

  const host = images.buildImage((database) => {
    for (const [index, name] of names.entries()) {
      const quoted = '"' + name.replaceAll('"', '""') + '"';
      database.exec('CREATE TABLE ' + quoted + '(id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
      database.query('INSERT INTO ' + quoted + '(id,payload) VALUES(?,?)').run('row-' + index, 'kept-' + name);
    }

    expect(database.query<{ type: string; name: string }, string[]>(selectNamesSql).all(...names)).toEqual(
      expectedTables,
    );
    expect(database.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  }, images.makeHost());

  const mastra = await images.makeMastra();
  const expectedBinding = images.binding(host, mastra);
  const image = await prepared(host, mastra, expectedBinding);
  expect(image).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: expectedBinding });
  images.inspectUnified(image, (merged) => {
    expect(merged.query<{ type: string; name: string }, string[]>(selectNamesSql).all(...names)).toEqual(
      expectedTables,
    );

    for (const [index, name] of names.entries()) {
      const quoted = '"' + name.replaceAll('"', '""') + '"';
      expect(merged.query('SELECT id,payload FROM ' + quoted).values()).toEqual([['row-' + index, 'kept-' + name]]);
    }

    expect(merged.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  });
}

export async function supportedEncoding(encoding: string) {
  const host = images.buildImage((database) => {
    database.exec("PRAGMA encoding='" + encoding + "'");
    initializeHostDatabaseSchema(database);
    database.exec('CREATE TABLE "xÿ"(payload TEXT NOT NULL); CREATE TABLE "xĀ"(payload TEXT NOT NULL)');
    database.query('INSERT INTO "xÿ" VALUES(?)').run('first Unicode row');
    database.query('INSERT INTO "xĀ" VALUES(?)').run('second Unicode row');
    expect(database.query('PRAGMA encoding').values()).toEqual([[encoding]]);
  });

  const mastra = await images.makeMastra();

  const image = await prepared(host, mastra);

  images.inspectUnified(image, (merged) => {
    expect(merged.query('PRAGMA encoding').values()).toEqual([[encoding]]);
    expect(merged.query('SELECT payload FROM "xÿ"').values()).toEqual([['first Unicode row']]);
    expect(merged.query('SELECT payload FROM "xĀ"').values()).toEqual([['second Unicode row']]);
    expect(merged.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  });
}

export async function unsupportedEncoding() {
  const { host, mastra } = await images.sourcePair();
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);

  const faultyEncodingQuery = function <Row, Bindings extends SQLQueryBindings | SQLQueryBindings[]>(
    this: Database,
    sql: string,
  ) {
    const statement = queryDatabase<Row, Bindings>(this, sql);

    if (sql !== 'PRAGMA encoding') return statement;

    return new Proxy(statement, {
      get(target, property) {
        if (property === 'get') return () => ({ encoding: 'UTF-32' });

        return nativeStatementMember(target, property);
      },
    });
  };

  const encodingFault = spyOn(Database.prototype, 'query').mockImplementation(faultyEncodingQuery);

  try {
    await expectRejection(prepare(host, mastra), /SQLite schema encoding is unsupported/u);
  } finally {
    encodingFault.mockRestore();
  }

  images.expectUnchanged(host, mastra, hostBefore, mastraBefore);

  const healthy = await prepared(host, mastra);

  expect(healthy.schema).toBe('VidaUnifiedWorkspaceImage/v1');
}
