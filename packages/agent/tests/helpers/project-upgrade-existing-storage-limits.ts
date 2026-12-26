import { expectRejection, expectReturned, rejectionReason } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import { type ClosedDatabaseImage } from '../../src/config/project-upgrade-existing-storage.js';
import * as images from './project-upgrade-existing-storage-images.ts';
import * as native from './project-upgrade-existing-storage-native.ts';
import { loadFreshStorageImage, prepare, prepared, rejectHost } from './project-upgrade-existing-storage-api.ts';

export async function tooManyRows() {
  await rejectHost(images.makeHostOverSingleTableRowBound(), /table count is unsupported: merge_row_bound_fixture/u);
}

export async function exactTableCount() {
  await rejectHost(
    images.makeHostOverSingleTableRowBound(100000),
    /supported Host and Mastra tables exceed total row bound/u,
  );
}

export async function combinedLimit() {
  await rejectHost(images.makeHostOverCombinedRowBound(), /supported Host and Mastra tables exceed total row bound/u);
}

export async function exactRowCount() {
  const mastraDatabase = Database.deserialize(Buffer.from((await images.makeMastra()).bytes), {
    strict: true,
    safeIntegers: true,
  });

  let mastra: ClosedDatabaseImage;
  let mastraRowCount: bigint;

  try {
    mastraRowCount = images.countUserTableRows(mastraDatabase);
    mastra = images.closedImage(mastraDatabase);
  } finally {
    mastraDatabase.close(true);
  }

  const database = images.openHost();
  let host: ClosedDatabaseImage;
  let expectedBoundaryTableRows: bigint;

  try {
    // This case owns the real total-row bound; exact integer/BLOB values have
    // dedicated cases. Keep its repeated rows cheap under isolated mutation.
    database.exec('CREATE TABLE merge_exact_total_boundary(marker TEXT NOT NULL)');
    const existingHostRows = images.countUserTableRows(database);
    expectedBoundaryTableRows = 100_000n - existingHostRows - mastraRowCount;

    if (expectedBoundaryTableRows <= 0n || expectedBoundaryTableRows > 100_000n)
      throw new Error('Real Host and Mastra fixtures leave no valid exact-total row count');
    database
      .query(
        'WITH RECURSIVE rows(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM rows WHERE id<?) ' +
          'INSERT INTO merge_exact_total_boundary(marker) ' +
          "SELECT CASE WHEN id=1 THEN 'first' WHEN id=? THEN 'last' ELSE 'interior' END FROM rows",
      )
      .run(expectedBoundaryTableRows, expectedBoundaryTableRows);
    expect(images.countUserTableRows(database) + mastraRowCount).toBe(100_000n);
    host = images.closedImage(database);
  } finally {
    database.close(true);
  }

  expect(host.size).toBeLessThan(4 * 1024 * 1024);
  expect(mastra.size).toBeLessThan(4 * 1024 * 1024);
  const expectedBinding = images.binding(host, mastra);
  const image = await prepared(host, mastra, expectedBinding);
  expect(image).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: expectedBinding });
  expect(image.binding).toEqual(expectedBinding);
  expect(image.size).toBeLessThan(4 * 1024 * 1024);
  images.inspectUnified(image, (merged) => {
    expect(
      merged.query<{ count: number | bigint }, []>('SELECT COUNT(*) AS count FROM merge_exact_total_boundary').get()
        ?.count,
    ).toBe(expectedBoundaryTableRows);
    expect(
      merged
        .query<{ marker: string }, []>(
          "SELECT marker FROM merge_exact_total_boundary WHERE marker IN ('first','last') ORDER BY marker",
        )
        .all(),
    ).toEqual([{ marker: 'first' }, { marker: 'last' }]);
    expect(
      merged.query("SELECT COUNT(*) AS count FROM merge_exact_total_boundary WHERE marker='interior'").get(),
    ).toEqual({ count: expectedBoundaryTableRows - 2n });
    expect(merged.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  });
}

export async function foreignKey() {
  await rejectHost(images.makeHostWithForeignKeyViolation(), /merged rows violate a foreign key/u);
}

export async function checkConstraint() {
  await rejectHost(images.makeHostWithCheckConstraintViolation(), /an input image fails integrity_check/u);
}

export async function unownedSequence() {
  await rejectHost(images.makeHostWithUnownedSequenceRow(), /sqlite_sequence has an unowned table row/u);
}

export async function targetIntegrity() {
  const host = images.makeHostWithCheckFixture();
  const mastra = await images.makeMastra();
  const observed: native.TargetDatabaseObservation = {};

  const observingExec = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, ...args) {
    const result = native.execDatabase(this, ...args);

    if (String(args[0]).includes('CREATE TABLE vida_workspace_storage_migration')) observed.target = this;

    return result;
  });

  const corruptingFinalCheck = spyOn(Database.prototype, 'query').mockImplementation(function (
    this: Database,
    sql: string,
  ) {
    if (this === observed.target && sql === 'PRAGMA integrity_check') {
      native.execDatabase(this, 'PRAGMA ignore_check_constraints=ON');
      native.queryDatabase(this, 'UPDATE final_integrity_fixture SET value=-1').run();
      native.execDatabase(this, 'PRAGMA ignore_check_constraints=OFF');
    }

    return native.queryDatabase(this, sql);
  });

  try {
    await expectRejection(prepare(host, mastra), /integrity check failed/u);
  } finally {
    corruptingFinalCheck.mockRestore();
    observingExec.mockRestore();
  }

  expect(observed.target).toBeDefined();
  expect(() => observed.target?.query('SELECT 1').get()).toThrow();
}

export async function mergeAndClose() {
  const { host, mastra } = await images.sourcePair();
  const bodyError = new Error('private target body fault');
  const closeError = new Error('private target close fault');
  const observed: native.TargetDatabaseObservation = {};

  const failingBody = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, ...args) {
    const result = native.execDatabase(this, ...args);

    if (String(args[0]).includes('CREATE TABLE vida_workspace_storage_migration')) {
      observed.target = this;
      throw bodyError;
    }

    return result;
  });

  const failingClose = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args) {
    const result = native.closeDatabase(this, ...args);

    if (this === observed.target) throw closeError;

    return result;
  });

  let failure: unknown;

  try {
    failure = await rejectionReason(prepare(host, mastra));
  } finally {
    failingClose.mockRestore();
    failingBody.mockRestore();
  }

  expect(failure).toBeInstanceOf(AggregateError);

  if (!(failure instanceof AggregateError)) throw new Error('Expected the body and target-close failures.');
  expect(failure.message).toBe('existing merge and database close failed');
  expect(failure.errors).toHaveLength(2);
  expect(failure.errors[0]).toBe(bodyError);
  expect(failure.errors[1]).toBe(closeError);
  expect(observed.target).toBeDefined();
  expect(() => observed.target?.query('SELECT 1').get()).toThrow();
}

export async function serializedContract() {
  const { validateUnifiedDatabaseImage } = loadFreshStorageImage();
  const { host, mastra } = await images.sourcePair();
  const expectedBinding = images.binding(host, mastra);
  const image = await prepared(host, mastra, expectedBinding);
  expect(image).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: expectedBinding });
  expect(expectReturned(() => validateUnifiedDatabaseImage(image))).toEqual({
    schema: 'VidaUnifiedWorkspaceImage/v1',
    binding: expectedBinding,
    size: image.size,
    sha256: images.sha256(Buffer.from(image.bytes_base64, 'base64')),
    bytes_base64: image.bytes_base64,
    schema_digest: image.schema_digest,
    host_rows_digest: image.host_rows_digest,
    mastra_rows_digest: image.mastra_rows_digest,
  });
  expect(() => validateUnifiedDatabaseImage({ ...image, schema_digest: 'x' + image.schema_digest })).toThrow();
  expect(() => validateUnifiedDatabaseImage({ ...image, schema_digest: image.schema_digest + 'x' })).toThrow();
  expect(() =>
    validateUnifiedDatabaseImage({
      ...image,
      binding: { ...image.binding, operation_id: '!' + image.binding.operation_id },
    }),
  ).toThrow();
  expect(() =>
    validateUnifiedDatabaseImage({
      ...image,
      binding: { ...image.binding, operation_id: image.binding.operation_id + '\n' },
    }),
  ).toThrow();
  expect(() =>
    validateUnifiedDatabaseImage({
      ...image,
      binding: { ...image.binding, operation_id: image.binding.operation_id + '!' },
    }),
  ).toThrow();
  const oneByte = Buffer.from([1]);
  expect(() =>
    validateUnifiedDatabaseImage({
      ...image,
      size: oneByte.byteLength,
      sha256: images.sha256(oneByte),
      bytes_base64: 'AR==',
    }),
  ).toThrow('Existing storage merge: unified image encoding is not canonical');
  expect(() => validateUnifiedDatabaseImage({ ...image, bytes_base64: image.bytes_base64 + '!' })).toThrow();
  expect(() => validateUnifiedDatabaseImage({ ...image, size: image.size + 1 })).toThrow(/bytes or digest differ/u);
  expect(() => validateUnifiedDatabaseImage({ ...image, sha256: '0'.repeat(64) })).toThrow(/bytes or digest differ/u);
  expect(() => validateUnifiedDatabaseImage({ ...image, extra: true })).toThrow();
}
