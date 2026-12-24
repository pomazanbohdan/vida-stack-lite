/**
 * In-memory Host + pinned-Mastra schema merge. Repository access, the genuine Host
 * fence, admission gate, journaling, and no-replace publication stay in the two
 * project-upgrade coordinator modules; this file only accepts bounded closed images.
 */
import { Database } from 'bun:sqlite';
import { LibSQLStore } from '@mastra/libsql';
import { canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
import { canonicalJsonWithNodeLimit, MAX_CANONICAL_BYTES } from '../contracts/canonical-json-core.js';
import { createInMemoryBunSqliteClient } from '../orchestration/bun-sqlite-client.js';
import {
  assertServiceOperationCustodyReady,
  initializeServiceOperationCustodySchema,
} from './service-operation-custody.js';
import { z } from 'zod';
import { finishWorkspaceDatabaseClose, type DatabaseWorkOutcome } from './workspace-database-raw.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';
import { SHA256_HEX } from '../contracts/check-primitives.js';

const maxInputBytes = 4 * 1024 * 1024;
const maxRows = 100_000;
const maxTables = 128;
const migrationTable = 'vida_workspace_storage_migration';
const sqliteOptions = Object.freeze({ strict: true, safeIntegers: true } as const);
const readonlySqliteOptions = Object.freeze({ ...sqliteOptions, readonly: true } as const);

export interface ClosedDatabaseImage {
  /** The caller has already proved same device/inode, one link, no symlink, no sidecars, and a successful close. */
  readonly device: string;
  readonly inode: string;
  readonly size: number;
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

export interface ExistingMergeBinding {
  readonly schema: 'VidaExistingStorageMerge/v1';
  readonly operation_id: string;
  readonly workspace_id: string;
  readonly plan_digest: string;
  readonly held_fence_token_digest: string;
  readonly source_host_digest: string;
  readonly source_mastra_digest: string;
}

export interface UnifiedDatabaseImage {
  readonly schema: 'VidaUnifiedWorkspaceImage/v1';
  readonly binding: ExistingMergeBinding;
  readonly size: number;
  readonly sha256: string;
  readonly bytes_base64: string;
  readonly schema_digest: string;
  readonly host_rows_digest: string;
  readonly mastra_rows_digest: string;
}

const hash = z.string().regex(SHA256_HEX);

const existingMergeBindingSchema = z.strictObject({
  schema: z.literal('VidaExistingStorageMerge/v1'),
  operation_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u),
  workspace_id: hash,
  plan_digest: hash,
  held_fence_token_digest: hash,
  source_host_digest: hash,
  source_mastra_digest: hash,
});

export const unifiedDatabaseImageSchema = z.strictObject({
  schema: z.literal('VidaUnifiedWorkspaceImage/v1'),
  binding: existingMergeBindingSchema,
  size: z.number().int().positive().max(maxInputBytes),
  sha256: hash,
  bytes_base64: z
    .string()
    .min(1)
    .max(6 * 1024 * 1024),
  schema_digest: hash,
  host_rows_digest: hash,
  mastra_rows_digest: hash,
});

export const workspaceBootstrapBindingSchema = z.strictObject({
  schema: z.literal('VidaWorkspaceBootstrap/v1'),
  operation_id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u),
  workspace_id: hash,
  plan_digest: hash,
  bundle_digest: hash,
  input_digest: hash,
  authority_digest: hash,
  token_digest: hash,
});

export type WorkspaceBootstrapBinding = z.infer<typeof workspaceBootstrapBindingSchema>;

export const initialWorkspaceImageSchema = z.strictObject({
  schema: z.literal('VidaInitialWorkspaceImage/v1'),
  binding: workspaceBootstrapBindingSchema,
  size: z
    .number()
    .int()
    .positive()
    .max(4 * 1024 * 1024),
  sha256: hash,
  bytes_base64: z
    .string()
    .min(1)
    .max(6 * 1024 * 1024),
  database_schema: z
    .array(
      z.strictObject({
        type: z.enum(['table', 'index', 'view', 'trigger']),
        name: z.string().min(1),
        table_name: z.string().min(1),
        sql: z.string().nullable(),
      }),
    )
    .min(1)
    .max(1024),
});

export type InitialWorkspaceDatabaseImage = z.infer<typeof initialWorkspaceImageSchema>;

export function validateUnifiedDatabaseImage(value: unknown): UnifiedDatabaseImage {
  const image = unifiedDatabaseImageSchema.parse(JSON.parse(canonicalJson(value)));
  const bytes = Buffer.from(image.bytes_base64, 'base64');
  requireMerge(bytes.toString('base64') === image.bytes_base64, 'unified image encoding is not canonical');
  requireMerge(
    bytes.byteLength === image.size && digest(bytes) === image.sha256,
    'unified image bytes or digest differ',
  );

  return Object.freeze(image);
}

type SchemaObject = { type: string; name: string; table_name: string; sql: string | null };

type SqlValue = null | string | number | bigint | Uint8Array;

function requireMerge(ok: boolean, message: string): asserts ok {
  if (!ok) throw new Error('Existing storage merge: ' + message);
}

function quoteSqlIdentifier(value: string): string {
  return '"' + value.replaceAll('"', '""') + '"';
}

function canonicalIntegerValue(value: number | bigint) {
  requireMerge(typeof value === 'bigint' || Number.isSafeInteger(value), 'SQLite integer is not safely representable');

  return { integer_decimal: BigInt(value).toString() };
}

function digest(bytes: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

function openImage(image: ClosedDatabaseImage, label: string): Database {
  requireMerge(
    image.bytes.byteLength > 0 && image.bytes.byteLength <= maxInputBytes,
    label + ' image size is unsupported',
  );
  requireMerge(
    image.size === image.bytes.byteLength && digest(image.bytes) === image.sha256,
    label + ' image digest differs',
  );
  const copy = Buffer.from(image.bytes);
  // sqlite3_deserialize requires rollback-mode headers. Keep the bound raw image unchanged.
  // https://www.sqlite.org/c3ref/deserialize.html
  // A WAL read version under a rollback write version is a damaged header that SQLite may still open.
  requireMerge(copy[18] !== 1 || copy[19] !== 2, label + ' image journal header is mixed');

  if (copy[18] === 2 && copy[19] === 2) {
    copy[18] = 1;
    copy[19] = 1;
  }

  return Database.deserialize(copy, readonlySqliteOptions);
}

function schema(database: Database): SchemaObject[] {
  return database
    .query<SchemaObject, []>(
      'SELECT type,name,tbl_name AS table_name,sql FROM sqlite_master ' +
        "WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
    )
    .all();
}

function tableNames(objects: readonly SchemaObject[]): string[] {
  return objects.flatMap((object) => (object.type === 'table' ? [object.name] : []));
}

function isSqlValue(value: unknown): value is SqlValue {
  return (
    value === null ||
    isStringValue(value) ||
    isNumberValue(value) ||
    typeof value === 'bigint' ||
    value instanceof Uint8Array
  );
}

function requireSqlValueRows(value: unknown): SqlValue[][] {
  if (!Array.isArray(value) || !value.every((row) => Array.isArray(row) && row.every(isSqlValue)))
    throw new Error('Existing storage merge: SQLite row values are invalid');

  return value;
}

function canonicalSqlValues(values: readonly SqlValue[]): unknown[] {
  return values.map((value) => {
    if (value instanceof Uint8Array) return { blob_base64: Buffer.from(value).toString('base64') };

    if (typeof value === 'bigint') return canonicalIntegerValue(value);

    return value;
  });
}

function canonicalSequenceRows(rows: readonly SequenceRow[]): unknown[] {
  return rows.map(({ name, seq }) => ({ name, seq: canonicalIntegerValue(seq) }));
}

/** Stable logical closure, including exact BLOB bytes, integer values, and row multiplicity. */
function rowsDigest(database: Database, names: readonly string[]): string {
  const parts: unknown[] = [];

  for (const name of names) {
    const quoted = quoteSqlIdentifier(name);

    const columns = database
      .query<{ name: string; hidden: number | bigint }, []>('PRAGMA table_xinfo(' + quoted + ')')
      .all()
      .filter((column) => BigInt(column.hidden) !== 1n)
      .map((c) => c.name);

    requireMerge(columns.length > 0, 'table has no columns: ' + name);

    const selected = requireSqlValueRows(
      database.query('SELECT ' + columns.map(quoteSqlIdentifier).join(',') + ' FROM ' + quoted).values(),
    );

    const ordered = selected.map((row) => canonicalJson(canonicalSqlValues(row))).sort();
    parts.push({ name, columns, rows: ordered });
  }
  // Rows have already passed their own canonicalization and native count bounds.
  // The aggregate is not one public ingress document; retain the common byte cap.

  return digest(Buffer.from(canonicalJsonWithNodeLimit(parts, 0, MAX_CANONICAL_BYTES), 'utf8'));
}

function insertSql(table: string, columns: readonly string[]): string {
  return (
    'INSERT INTO ' +
    quoteSqlIdentifier(table) +
    ' (' +
    columns.map(quoteSqlIdentifier).join(',') +
    ') VALUES (' +
    columns.map(() => '?').join(',') +
    ')'
  );
}

function tableColumns(database: Database, table: string): string[] {
  const quoted = quoteSqlIdentifier(table);

  const columns = database
    .query<{ name: string; hidden: number | bigint }, []>('PRAGMA table_xinfo(' + quoted + ')')
    .all()
    .filter((column) => BigInt(column.hidden) === 0n)
    .map((column) => column.name);

  requireMerge(columns.length > 0, 'table has no insertable columns: ' + table);

  return columns;
}

function sequenceRows(
  database: Database,
  tables: readonly string[],
): { readonly name: string; readonly seq: number | bigint }[] {
  const exists = database.query("SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'").get();

  if (!exists) return [];
  const all = database.query<{ name: string; seq: number | bigint }, []>('SELECT name,seq FROM sqlite_sequence').all();
  const selected = new Set(tables);
  requireMerge(
    all.every((row) => selected.has(row.name)),
    'sqlite_sequence has an unowned table row',
  );

  return all.sort((a, b) => a.name.localeCompare(b.name));
}

type SequenceRow = ReturnType<typeof sequenceRows>[number];

function assertNoSchemaCollision(host: readonly SchemaObject[], mastra: readonly SchemaObject[]): void {
  const names = new Set(host.map((object) => object.name.toLocaleLowerCase('en-US')));

  for (const object of mastra)
    requireMerge(
      !names.has(object.name.toLocaleLowerCase('en-US')),
      'Host/Mastra schema name collision: ' + object.name,
    );
  requireMerge(!names.has(migrationTable), 'Host already uses the migration sentinel name');
}

interface ExistingMergeInventory {
  readonly hostSchema: SchemaObject[];
  readonly pinned: SchemaObject[];
  readonly hostTables: string[];
  readonly mastraTables: string[];
  readonly hostRowsDigest: string;
  readonly mastraRowsDigest: string;
  readonly hostSequences: SequenceRow[];
  readonly mastraSequences: SequenceRow[];
}

async function inspectExistingMergeInputs(host: Database, mastra: Database): Promise<ExistingMergeInventory> {
  const hostSchema = schema(host);
  const mastraSchema = schema(mastra);
  requireMerge(
    hostSchema.length <= maxTables * 8 && mastraSchema.length <= maxTables * 8,
    'schema inventory exceeds bound',
  );
  requireMerge(tableNames(mastraSchema).length > 0, 'Mastra schema is empty');
  assertNoSchemaCollision(hostSchema, mastraSchema);
  const pinned = await capturePinnedMastraInventoryAsync();
  requireMerge(
    canonicalJson(pinned) === canonicalJson(mastraSchema),
    'Mastra schema differs from pinned empty-init inventory',
  );
  const mastraTables = tableNames(pinned);
  const hostTables = tableNames(hostSchema);
  const hostCounts = hostTables.map((table) => ({ table, count: tableCount(host, table) }));
  const sourceCounts = mastraTables.map((table) => ({ table, count: tableCount(mastra, table) }));
  requireMerge(
    [...hostCounts, ...sourceCounts].reduce((sum, entry) => sum + entry.count, 0) <= maxRows,
    'supported Host and Mastra tables exceed total row bound',
  );
  requireMerge(integrityOk(host) && integrityOk(mastra), 'an input image fails integrity_check');

  return {
    hostSchema,
    pinned,
    hostTables,
    mastraTables,
    hostRowsDigest: rowsDigest(host, hostTables),
    mastraRowsDigest: rowsDigest(mastra, mastraTables),
    hostSequences: sequenceRows(host, hostTables),
    mastraSequences: sequenceRows(mastra, mastraTables),
  };
}

async function addPinnedSchemaToHostClone(
  prepared: Database,
  storageId: string,
  aggregateMessage: string,
): Promise<{ ok: true; value: Uint8Array } | { ok: false; error: unknown }> {
  const errors: unknown[] = [];
  let outcome: { ok: true; value: Uint8Array } | { ok: false; error: unknown };
  let storage: LibSQLStore | undefined;

  try {
    const client = createInMemoryBunSqliteClient(prepared);
    storage = new LibSQLStore({ id: storageId, client });
    await storage.init();
    await client.settle();
    requireMerge(!prepared.inTransaction, 'pinned initializer left a transaction open');
    outcome = { ok: true, value: Buffer.from(prepared.serialize()) };
  } catch (error) {
    outcome = { ok: false, error };
  } finally {
    if (storage !== undefined) {
      try {
        await storage.close();
      } catch (error) {
        errors.push(error);
      }
    }

    try {
      prepared.close(true);
    } catch (error) {
      errors.push(error);
    }
  }

  if (!outcome.ok) {
    if (errors.length === 0) return outcome;

    return { ok: false, error: new AggregateError([outcome.error, ...errors], aggregateMessage) };
  }

  if (errors.length > 0)
    return { ok: false, error: errors.length === 1 ? errors[0] : new AggregateError(errors, aggregateMessage) };

  return outcome;
}

function importMastraRows(
  target: Database,
  mastra: Database,
  tables: readonly string[],
  sequences: readonly SequenceRow[],
  binding: ExistingMergeBinding,
  hostRowsDigest: string,
  mastraRowsDigest: string,
): void {
  target.exec('PRAGMA defer_foreign_keys=ON');
  target.transaction(() => {
    for (const table of tables) {
      const columns = tableColumns(mastra, table);
      const quoted = quoteSqlIdentifier(table);
      const statement = target.query(insertSql(table, columns));
      let outcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

      try {
        const selected = columns.map(quoteSqlIdentifier).join(',');

        for (const row of requireSqlValueRows(mastra.query('SELECT ' + selected + ' FROM ' + quoted).values())) {
          statement.run(...row);
        }
      } catch (error) {
        outcome = { ok: false, error };
      } finally {
        finishWorkspaceDatabaseClose(
          statement,
          outcome,
          (ownedStatement) => ownedStatement.finalize(),
          'Mastra row import and statement finalize failed',
        );
      }
    }

    if (target.query("SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'").get()) {
      const sequenceByName = new Map(sequences.map((entry) => [entry.name, entry.seq]));

      for (const table of tables) {
        target.query('DELETE FROM sqlite_sequence WHERE name=?').run(table);
        const seq = sequenceByName.get(table);

        if (seq !== undefined) target.query('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)').run(table, seq);
      }
    }

    target.exec(
      'CREATE TABLE ' +
        migrationTable +
        '(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL,digest TEXT NOT NULL)',
    );

    const payload = canonicalJson({
      ...binding,
      host_rows_digest: hostRowsDigest,
      mastra_rows_digest: mastraRowsDigest,
    });

    target
      .query('INSERT INTO ' + migrationTable + ' VALUES(1,?,?)')
      .run(payload, canonicalJsonDigest(JSON.parse(payload)));
    requireMerge(target.query('PRAGMA foreign_key_check').all().length === 0, 'merged rows violate a foreign key');
  })();
}

function assertEmptyServiceOperationCustody(database: Database): void {
  const count = database
    .query<{ count: number | bigint }, []>('SELECT COUNT(*) AS count FROM agent_host_service_operation_custody')
    .get()?.count;

  requireMerge(count !== undefined && BigInt(count) === 0n, 'new service custody table contains operational rows');
}

function assertMergedRowsAndSchema(target: Database, inventory: ExistingMergeInventory): SchemaObject[] {
  requireMerge(
    rowsDigest(target, inventory.hostTables) === inventory.hostRowsDigest,
    'Host logical rows changed during merge',
  );
  requireMerge(
    rowsDigest(target, inventory.mastraTables) === inventory.mastraRowsDigest,
    'Mastra logical rows differ after import',
  );
  const targetSequences = sequenceRows(target, [...inventory.hostTables, ...inventory.mastraTables]);

  const expectedSequences = [...inventory.hostSequences, ...inventory.mastraSequences].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  requireMerge(
    canonicalJson(canonicalSequenceRows(targetSequences)) === canonicalJson(canonicalSequenceRows(expectedSequences)),
    'Host and Mastra ID sequences changed during merge',
  );
  requireMerge(integrityOk(target), 'integrity check failed');
  const finalSchema = schema(target);

  const hostOnlyNames = new Set([
    ...inventory.pinned.map((entry) => entry.name),
    'agent_host_service_operation_custody',
  ]);

  const hostOnly = finalSchema.filter((object) => object.name !== migrationTable && !hostOnlyNames.has(object.name));
  requireMerge(canonicalJson(hostOnly) === canonicalJson(inventory.hostSchema), 'Host schema changed during merge');
  assertServiceOperationCustodyReady(target);
  assertEmptyServiceOperationCustody(target);

  return finalSchema;
}

/**
 * Build a unified image in memory only. The root upgrade coordinator must re-verify the
 * closed inputs after this returns and before staging, then journal the returned exact image.
 */
export async function prepareUnifiedExistingStorageImage(
  hostImage: ClosedDatabaseImage,
  mastraImage: ClosedDatabaseImage,
  binding: ExistingMergeBinding,
): Promise<UnifiedDatabaseImage> {
  requireMerge(binding.schema === 'VidaExistingStorageMerge/v1', 'unsupported binding');
  requireMerge(binding.source_host_digest === hostImage.sha256, 'Host source binding differs');
  requireMerge(binding.source_mastra_digest === mastraImage.sha256, 'Mastra source binding differs');
  let host: Database | undefined;
  let mastra: Database | undefined;
  let target: Database | undefined;
  let outcome: { ok: true; value: UnifiedDatabaseImage } | { ok: false; error: unknown };
  const closeErrors: unknown[] = [];

  try {
    host = openImage(hostImage, 'Host');
    mastra = openImage(mastraImage, 'Mastra');
    const inventory = await inspectExistingMergeInputs(host, mastra);
    const hostClone = Database.deserialize(Buffer.from(host.serialize()), sqliteOptions);

    const pinned = await addPinnedSchemaToHostClone(
      hostClone,
      'vida-existing-storage-schema-merge',
      'pinned schema initialization and close failed',
    );

    if (!pinned.ok) throw pinned.error;
    const withPinnedSchema = pinned.value;
    target = Database.deserialize(Buffer.from(withPinnedSchema), sqliteOptions);
    const schemaEncoding = target.query<{ encoding: string }, []>('PRAGMA encoding').get()?.encoding;
    requireMerge(
      schemaEncoding === 'UTF-8' || schemaEncoding === 'UTF-16le' || schemaEncoding === 'UTF-16be',
      'SQLite schema encoding is unsupported',
    );
    const bufferEncoding = schemaEncoding === 'UTF-8' ? 'utf8' : 'utf16le';

    const expectedCloneSchema = [...inventory.hostSchema, ...inventory.pinned].sort((a, b) => {
      const left = Buffer.from(a.type + '\0' + a.name, bufferEncoding);
      const right = Buffer.from(b.type + '\0' + b.name, bufferEncoding);

      if (schemaEncoding === 'UTF-16be') {
        left.swap16();
        right.swap16();
      }

      return Buffer.compare(left, right);
    });

    requireMerge(
      canonicalJson(schema(target)) === canonicalJson(expectedCloneSchema),
      'cloned Host plus pinned schema closure differs',
    );
    initializeServiceOperationCustodySchema(target);
    importMastraRows(
      target,
      mastra,
      inventory.mastraTables,
      inventory.mastraSequences,
      binding,
      inventory.hostRowsDigest,
      inventory.mastraRowsDigest,
    );
    const finalSchema = assertMergedRowsAndSchema(target, inventory);
    const finalBytes = Buffer.from(target.serialize());
    requireMerge(finalBytes.byteLength <= maxInputBytes, 'unified image exceeds bounded journal capacity');

    const image: UnifiedDatabaseImage = Object.freeze({
      schema: 'VidaUnifiedWorkspaceImage/v1',
      binding: Object.freeze({ ...binding }),
      size: finalBytes.byteLength,
      sha256: digest(finalBytes),
      bytes_base64: finalBytes.toString('base64'),
      schema_digest: canonicalJsonDigest(finalSchema),
      host_rows_digest: inventory.hostRowsDigest,
      mastra_rows_digest: inventory.mastraRowsDigest,
    });

    outcome = { ok: true, value: image };
  } catch (error) {
    outcome = { ok: false, error };
  } finally {
    closeDatabase(target, closeErrors);
    closeDatabase(host, closeErrors);
    closeDatabase(mastra, closeErrors);
  }

  if (!outcome.ok) {
    if (closeErrors.length > 0)
      throw new AggregateError([outcome.error, ...closeErrors], 'existing merge and database close failed');
    throw outcome.error;
  }

  if (closeErrors.length > 0) throw new AggregateError(closeErrors, 'existing merge database close failed');

  return outcome.value;
}

function closeDatabase(database: Database | undefined, errors: unknown[]): void {
  try {
    database?.close(true);
  } catch (error) {
    errors.push(error);
  }
}

async function capturePinnedMastraInventoryAsync(): Promise<SchemaObject[]> {
  const database = new Database(undefined, sqliteOptions);

  const outcome = await addPinnedSchemaToHostClone(
    database,
    'vida-pinned-mastra-inventory',
    'pinned inventory preparation and close failed',
  );

  if (!outcome.ok) throw outcome.error;
  const closed = Database.deserialize(Buffer.from(outcome.value), readonlySqliteOptions);
  let catalogOutcome: DatabaseWorkOutcome<SchemaObject[]>;

  try {
    const objects = schema(closed);
    requireMerge(objects.length <= maxTables * 8 && tableNames(objects).length > 0, 'pinned inventory exceeds bounds');
    catalogOutcome = { ok: true, value: objects };
  } catch (error) {
    catalogOutcome = { ok: false, error };
  }

  return finishWorkspaceDatabaseClose(
    closed,
    catalogOutcome,
    (database) => database.close(true),
    'pinned inventory catalog and close failed',
  );
}

function tableCount(database: Database, table: string): number {
  const quoted = quoteSqlIdentifier(table);
  const row = database.query<{ count: number | bigint }, []>('SELECT COUNT(*) AS count FROM ' + quoted).get();
  requireMerge(row !== null, 'table count unavailable: ' + table);
  const count = BigInt(row.count);
  requireMerge(count <= BigInt(maxRows), 'table count is unsupported: ' + table);

  return Number(count);
}

function integrityOk(database: Database): boolean {
  return database.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get()?.integrity_check === 'ok';
}
