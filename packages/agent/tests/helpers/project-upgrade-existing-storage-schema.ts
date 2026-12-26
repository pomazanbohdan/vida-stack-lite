import { rejectionReason } from './expect-rejection.ts';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import * as images from './project-upgrade-existing-storage-images.ts';
import * as native from './project-upgrade-existing-storage-native.ts';
import {
  type PrepareUnifiedExistingStorageImage,
  prepare,
  preserveMergeFixture,
  prepared,
} from './project-upgrade-existing-storage-api.ts';

export async function missingInputs(
  _label: string,
  faultSql: string,
  faultMethod: 'get' | 'all',
  faultValue: null | readonly [],
  faultOccurrence: number,
  expectedMessage: string,
  targetOnly: boolean,
) {
  const { host, mastra } = await images.sourcePair();
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);
  const opened = new Set<Database>();
  let finalTarget: Database | undefined;
  const occurrences = new Map<Database, number>();
  const faultDatabases = new Set<Database>();
  let faultReached = false;

  const locatingDatabases = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    const database = native.deserializeDatabase(bytes, options);
    opened.add(database);

    if (opened.size === 5) finalTarget = database;

    return database;
  });

  const injectingMissingRow = spyOn(Database.prototype, 'query').mockImplementation(function <
    Row,
    Bindings extends SQLQueryBindings | SQLQueryBindings[],
  >(this: Database, sql: string) {
    const statement = native.queryDatabase<Row, Bindings>(this, sql);

    if (sql !== faultSql || (targetOnly && this !== finalTarget)) return statement;
    const occurrence = (occurrences.get(this) ?? 0) + 1;
    occurrences.set(this, occurrence);

    if (occurrence !== faultOccurrence) return statement;
    faultDatabases.add(this);
    faultReached = true;

    return new Proxy(statement, {
      get(target, property) {
        if (property === faultMethod) return () => faultValue;

        return native.nativeStatementMember(target, property);
      },
    });
  });

  try {
    const failure = await rejectionReason(prepare(host, mastra));
    expect(faultReached).toBe(true);
    expect(faultDatabases.size).toBe(1);
    expect([...faultDatabases].every((database) => opened.has(database))).toBe(true);
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('Expected the configured SQLite query failure.');

    expect(failure.message).toBe(expectedMessage);
    images.expectUnchanged(host, mastra, hostBefore, mastraBefore);
    expect(opened.size).toBeGreaterThan(0);

    for (const database of opened) expect(() => database.query('SELECT 1').get()).toThrow();
  } finally {
    injectingMissingRow.mockRestore();
    locatingDatabases.mockRestore();

    for (const database of opened) {
      try {
        database.close(true);
      } catch {}
    }
  }
}

export async function hiddenColumns() {
  const { host, mastra } = await images.sourcePair();
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);
  const occurrences = new Map<Database, number>();
  const observed = { hostHiddenRow: 0, mastraImportHiddenRows: 0 };
  let sourceHost: Database | undefined;
  let sourceMastra: Database | undefined;
  let readonlyInputs = 0;

  const locatingInputs = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    const database = native.deserializeDatabase(bytes, options);

    if (options !== true && options !== false && options?.readonly === true) {
      readonlyInputs++;

      if (readonlyInputs === 1) sourceHost = database;

      if (readonlyInputs === 2) sourceMastra = database;
    }

    return database;
  });

  const injectingHiddenColumns = spyOn(Database.prototype, 'query').mockImplementation(function <
    Row,
    Bindings extends SQLQueryBindings | SQLQueryBindings[],
  >(this: Database, sql: string) {
    const statement = native.queryDatabase<Row, Bindings>(this, sql);
    let injected: { readonly name: string; readonly hidden: number }[] | undefined;

    if (this === sourceHost && sql === 'PRAGMA table_xinfo("agent_host_state")') {
      observed.hostHiddenRow++;
      injected = [{ name: '__injected_hidden_host_column__', hidden: 1 }];
    } else if (this === sourceMastra && sql === 'PRAGMA table_xinfo("mastra_threads")') {
      const occurrence = (occurrences.get(this) ?? 0) + 1;
      occurrences.set(this, occurrence);

      if (occurrence === 2) {
        observed.mastraImportHiddenRows++;
        injected = [1, 2, 3].map((hidden) => ({
          name: '__injected_hidden_mastra_column_' + hidden + '__',
          hidden,
        }));
      }
    }

    if (injected === undefined) return statement;
    const extraRows = injected;

    return new Proxy(statement, {
      get(target, property) {
        if (property === 'all')
          return (...args: Parameters<typeof target.all>) => {
            const rows = target.all(...args);

            if (!Array.isArray(rows)) throw new Error('Native table_xinfo result is not an array');
            const nativeRows: readonly unknown[] = rows;

            return [...nativeRows, ...extraRows];
          };

        return native.nativeStatementMember(target, property);
      },
    });
  });

  let image: Awaited<ReturnType<PrepareUnifiedExistingStorageImage>>;

  try {
    image = await prepared(host, mastra);
  } finally {
    injectingHiddenColumns.mockRestore();
    locatingInputs.mockRestore();
  }

  expect(observed.hostHiddenRow).toBe(1);
  expect(observed.mastraImportHiddenRows).toBe(1);

  if (sourceMastra === undefined) throw new Error('Expected the readonly Mastra input database.');

  expect(occurrences.get(sourceMastra)).toBe(2);
  expect(image).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: images.binding(host, mastra) });
  images.expectUnchanged(host, mastra, hostBefore, mastraBefore);
  images.inspectUnified(image, (merged) => {
    expect(
      merged.query<{ id: string }, [string]>('SELECT id FROM mastra_threads WHERE id=?').get('merge-thread-1'),
    ).toEqual({ id: 'merge-thread-1' });
    expect(merged.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  });
}

export async function healthySchema() {
  const host = images.buildImage((database) => {
    database.exec(
      Array.from(
        { length: 20 },
        (_, index) =>
          'CREATE INDEX merge_capacity_fixture_index_' +
          String(index).padStart(2, '0') +
          ' ON merge_sequence_fixture(group_id)',
      ).join(';'),
    );
  }, images.makeHost());

  const mastra = await images.makeMastra();
  const expectedBinding = images.binding(host, mastra);
  const image = await prepared(host, mastra, expectedBinding);
  expect(image).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: expectedBinding });
  images.inspectUnified(image, (merged) => {
    const schemaObjectCount = merged
      .query<{ count: number | bigint }, []>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'",
      )
      .get()?.count;

    expect(schemaObjectCount).toBeDefined();
    expect(Number(schemaObjectCount)).toBeGreaterThan(16);
    expect(Number(schemaObjectCount)).toBeLessThanOrEqual(1024);
    expect(
      merged
        .query<{ count: number | bigint }, []>(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='index' AND name GLOB 'merge_capacity_fixture_index_*'",
        )
        .get()?.count,
    ).toBe(20n);
    preserveMergeFixture(merged);
  });
}

export async function exactBound() {
  let expectedViewCount = 0n;

  const host = images.buildImage((database) => {
    const initialCount = database
      .query<{ count: number | bigint }, []>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'",
      )
      .get()?.count;

    if (initialCount === undefined) throw new Error('Host schema object count is unavailable');
    const missingObjects = 1024 - Number(initialCount);

    if (!Number.isInteger(missingObjects) || missingObjects <= 0)
      throw new Error('Host fixture does not leave room for the 1024-object boundary');
    database.transaction(() => {
      for (let index = 0; index < missingObjects; index++) {
        database.exec(
          'CREATE VIEW merge_capacity_boundary_' +
            String(index).padStart(4, '0') +
            ' AS SELECT group_id FROM merge_sequence_fixture',
        );
      }
    })();

    const schemaCount = database
      .query<{ count: number | bigint }, []>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'",
      )
      .get()?.count;

    expect(schemaCount).toBe(1024n);
    expectedViewCount = BigInt(missingObjects);
  }, images.makeHost());

  const mastra = await images.makeMastra();
  expect(host.size).toBeLessThan(4 * 1024 * 1024);
  expect(mastra.size).toBeLessThan(4 * 1024 * 1024);
  const expectedBinding = images.binding(host, mastra);
  const image = await prepared(host, mastra, expectedBinding);
  expect(image.schema).toBe('VidaUnifiedWorkspaceImage/v1');
  expect(image.binding).toEqual(expectedBinding);
  expect(image.size).toBeLessThan(4 * 1024 * 1024);
  images.inspectUnified(image, (merged) => {
    const boundaryViews = merged
      .query<{ count: number | bigint }, []>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='view' AND name GLOB 'merge_capacity_boundary_*'",
      )
      .get()?.count;

    expect(boundaryViews).toBe(expectedViewCount);
    expect(
      merged
        .query<{ group_id: string }, []>('SELECT group_id FROM merge_capacity_boundary_0000 ORDER BY group_id')
        .all(),
    ).toEqual([{ group_id: 'same-group' }, { group_id: 'same-group' }]);
    expect(merged.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  });
}
