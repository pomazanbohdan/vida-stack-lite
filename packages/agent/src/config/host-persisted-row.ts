import type { Database } from 'bun:sqlite';
import { queryWorkspaceRowsUnknown, queryWorkspaceRowUnknown } from './workspace-database-raw.js';
import { coordinationLedgerDigest } from '../contracts/envelopes.js';
import { canonicalJsonDigest, isPlainRecord, MAX_CANONICAL_BYTES } from '../contracts/public-ingress.js';
import { MAX_CANONICAL_DEPTH, MAX_CANONICAL_NODES } from '../contracts/canonical-json-core.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';
import { z } from 'zod';

const sqlTextSchema = z.string();

// Legacy sqlPositiveInteger semantics: typeof number + safe integer + >= 1.
// z.number() already rejects NaN; refine adds the safe-integer/bound checks.
const sqlPositiveIntSchema = z.number().refine((n) => Number.isSafeInteger(n) && n >= 1);

// Payload primitives mirrored stage-wise (pilot 6): the text check fires before the
// code-unit budget, and the Uint8Array instance check fires before the byte budget.
// Issue mapping in decodePayload keeps the exact legacy messages in legacy order.
const sqlPayloadTextSchema = sqlTextSchema.refine((text) => text.length <= MAX_CANONICAL_BYTES);
const sqlPayloadBytesSchema = z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength <= MAX_CANONICAL_BYTES);

export type WorkspaceSqlTable = 'agent_host_state' | 'agent_host_mastra_session_ledger' | 'agent_host_governance';

interface WorkspaceSqlRowBase {
  readonly workspace_id: string;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
  readonly payloadBytes: Uint8Array;
  readonly value: unknown;
}

export interface WorkspaceStateSqlRow extends WorkspaceSqlRowBase {
  readonly table: 'agent_host_state';
  readonly kind: 'work' | 'ledger';
  readonly id: string;
}

export interface WorkspaceMastraSqlRow extends WorkspaceSqlRowBase {
  readonly table: 'agent_host_mastra_session_ledger';
  readonly work_id: string;
  readonly attempt: number;
}

export interface WorkspaceGovernanceSqlRow extends WorkspaceSqlRowBase {
  readonly table: 'agent_host_governance';
  readonly store_id: string;
  readonly kind: string;
  readonly record_key: string;
}

export type WorkspaceSqlRow = WorkspaceStateSqlRow | WorkspaceMastraSqlRow | WorkspaceGovernanceSqlRow;

type WorkspaceSqlColumns =
  | { readonly table: 'agent_host_state'; readonly kind: 'work' | 'ledger'; readonly id: string }
  | { readonly table: 'agent_host_mastra_session_ledger'; readonly work_id: string; readonly attempt: number }
  | {
      readonly table: 'agent_host_governance';
      readonly store_id: string;
      readonly kind: string;
      readonly record_key: string;
    };

interface DecodedPayload {
  readonly payload: string;
  readonly payloadBytes: Uint8Array;
  readonly value: unknown;
}

function expectedProjection(table: WorkspaceSqlTable): readonly string[] {
  const base = ['workspace_id', 'revision', 'payload', 'digest', 'raw_payload_bytes'];

  if (table === 'agent_host_state') return [...base, 'kind', 'id'];

  if (table === 'agent_host_mastra_session_ledger') return [...base, 'work_id', 'attempt'];

  if (table === 'agent_host_governance') return [...base, 'store_id', 'kind', 'record_key'];
  throw new Error('workspace SQL table is unsupported');
}

export function snapshotWorkspaceSqlProjection(input: unknown, expected: readonly string[], table: string) {
  if (!isPlainRecord(input)) throw new Error(`workspace SQL ${table} row is not a plain record`);

  // Legacy primitive the schema cannot express: Reflect.ownKeys exposes symbol keys,
  // which zod never sees. Re-invoked before the schema parse at the identical legacy
  // position, with the identical message.
  const keys = Reflect.ownKeys(input);

  if (keys.some((key) => !isStringValue(key))) throw new Error(`workspace SQL ${table} projection differs`);

  // Strict projection schema mirrors the legacy order-independent key-set equivalence:
  // every key-set mismatch (missing or unknown keys) maps to the exact legacy message.
  // Values stay unknown by design — the projection snapshots, it does not validate.
  const projectionSchema = z.strictObject(Object.fromEntries(expected.map((key) => [key, z.any()] as const)));
  const projectionParsed = projectionSchema.safeParse(input);

  if (!projectionParsed.success) throw new Error(`workspace SQL ${table} projection differs`);

  // Accessor semantics stay imperative after the parse (pilot 1 precedent: the schema
  // never decides accessor-vs-value). Note: zod reads through accessors during the parse
  // above; unreachable for real callers (SQLite rows / plain fixtures carry no getters).
  const row: Record<string, unknown> = {};

  for (const key of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);

    if (!descriptor || !Object.hasOwn(descriptor, 'value'))
      throw new Error(`workspace SQL ${table} projection contains an accessor`);
    row[key] = descriptor.value;
  }

  return row;
}

function sqlCounter(value: unknown, label: string): number {
  if (isNumberValue(value) && Number.isSafeInteger(value) && value >= 0) return value;

  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  throw new Error(`workspace SQL ${label} is invalid`);
}

function preflightPersistedJson(database: Database, payload: string, table: string, maxNodes: number): void {
  const summary = snapshotWorkspaceSqlProjection(
    queryWorkspaceRowUnknown(
      database,
      'WITH RECURSIVE raw(id,parent) AS MATERIALIZED (' +
        'SELECT id,parent FROM json_tree(?) LIMIT ?' +
        '), walk(id,parent,depth) AS (' +
        'SELECT id,parent,0 FROM raw WHERE parent IS NULL ' +
        'UNION ALL ' +
        'SELECT child.id,child.parent,walk.depth+1 FROM raw AS child ' +
        'JOIN walk ON child.parent=walk.id WHERE walk.depth<=? LIMIT ?' +
        ') ' +
        'SELECT (SELECT count(*) FROM raw) AS node_count,coalesce(max(depth),0) AS max_depth FROM walk',
      [payload, maxNodes + 1, MAX_CANONICAL_DEPTH, maxNodes + 1],
    ),
    ['node_count', 'max_depth'],
    `${table} JSON structure`,
  );

  const nodeCount = sqlCounter(summary.node_count, `${table}.node_count`);
  const maxDepth = sqlCounter(summary.max_depth, `${table}.max_depth`);

  if (nodeCount > maxNodes || maxDepth > MAX_CANONICAL_DEPTH)
    throw new Error(`workspace SQL ${table} JSON structural budget exceeded`);
}

function decodePayload(
  payloadValue: unknown,
  bytesValue: unknown,
  table: string,
  database?: Database,
  maxNodes = MAX_CANONICAL_NODES,
): DecodedPayload {
  const textParsed = sqlPayloadTextSchema.safeParse(payloadValue);

  if (!textParsed.success) {
    // Ordered issue mapping keeps the legacy order and messages: the string check fires
    // before the budget refinement, so a 'custom' issue means the budget failed.
    const budgetFailed = textParsed.error.issues.some((issue) => issue.code === 'custom');

    throw new Error(
      budgetFailed ? `workspace SQL ${table} payload text is oversized` : `workspace SQL ${table}.payload must be text`,
    );
  }

  const payload = textParsed.data;
  const bytesParsed = sqlPayloadBytesSchema.safeParse(bytesValue);

  if (!bytesParsed.success) throw new Error(`workspace SQL ${table} payload bytes are invalid or oversized`);

  // The schema never decides identity (pilot 1 precedent): the parse returns the same
  // reference as the input, so the fresh copy stays at its identical legacy position.
  const payloadBytes = new Uint8Array(bytesParsed.data);
  let decodedText: string;

  try {
    decodedText = new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes);
  } catch {
    throw new Error(`workspace SQL ${table} payload UTF-8 is invalid`);
  }

  const encodedText = new TextEncoder().encode(payload);

  if (
    decodedText !== payload ||
    encodedText.byteLength !== payloadBytes.byteLength ||
    !encodedText.every((byte, index) => byte === payloadBytes[index])
  )
    throw new Error(`workspace SQL ${table} payload bytes differ from text`);

  if (database) preflightPersistedJson(database, decodedText, table, maxNodes);
  const value: unknown = JSON.parse(decodedText);

  return { payload, payloadBytes, value };
}

export function decodeWorkspaceSqlPayload(
  payloadValue: unknown,
  bytesValue: unknown,
  table: string,
  database?: Database,
): DecodedPayload {
  return decodePayload(payloadValue, bytesValue, table, database);
}

function sqlColumns(
  table: 'agent_host_state',
  row: Record<string, unknown>,
): Extract<WorkspaceSqlColumns, { table: 'agent_host_state' }>;
function sqlColumns(
  table: 'agent_host_mastra_session_ledger',
  row: Record<string, unknown>,
): Extract<WorkspaceSqlColumns, { table: 'agent_host_mastra_session_ledger' }>;
function sqlColumns(
  table: 'agent_host_governance',
  row: Record<string, unknown>,
): Extract<WorkspaceSqlColumns, { table: 'agent_host_governance' }>;
function sqlColumns(table: WorkspaceSqlTable, row: Record<string, unknown>): WorkspaceSqlColumns;
function sqlColumns(table: WorkspaceSqlTable, row: Record<string, unknown>): WorkspaceSqlColumns {
  if (table === 'agent_host_state') {
    const kindParsed = z.enum(['work', 'ledger']).safeParse(row.kind);

    if (!kindParsed.success) throw new Error('workspace SQL Host state kind is invalid');
    const idParsed = sqlTextSchema.safeParse(row.id);

    if (!idParsed.success) throw new Error(`workspace SQL ${table}.id must be text`);

    return { table, kind: kindParsed.data, id: idParsed.data };
  }

  if (table === 'agent_host_mastra_session_ledger') {
    const workIdParsed = sqlTextSchema.safeParse(row.work_id);

    if (!workIdParsed.success) throw new Error(`workspace SQL ${table}.work_id must be text`);
    const attemptParsed = sqlPositiveIntSchema.safeParse(row.attempt);

    if (!attemptParsed.success) throw new Error(`workspace SQL ${table}.attempt must be a positive safe integer`);

    return { table, work_id: workIdParsed.data, attempt: attemptParsed.data };
  }

  const storeIdParsed = sqlTextSchema.safeParse(row.store_id);

  if (!storeIdParsed.success) throw new Error(`workspace SQL ${table}.store_id must be text`);
  const kindParsed = sqlTextSchema.safeParse(row.kind);

  if (!kindParsed.success) throw new Error(`workspace SQL ${table}.kind must be text`);
  const recordKeyParsed = sqlTextSchema.safeParse(row.record_key);

  if (!recordKeyParsed.success) throw new Error(`workspace SQL ${table}.record_key must be text`);

  return { table, store_id: storeIdParsed.data, kind: kindParsed.data, record_key: recordKeyParsed.data };
}

function integrityDigest(columns: WorkspaceSqlColumns, revision: number, workspaceId: string, value: unknown): string {
  if (columns.table === 'agent_host_state' && columns.kind === 'ledger') return coordinationLedgerDigest(value);

  if (columns.table === 'agent_host_governance')
    return canonicalJsonDigest({
      workspace_id: workspaceId,
      store_id: columns.store_id,
      kind: columns.kind,
      record_key: columns.record_key,
      revision,
      payload: value,
    });

  return canonicalJsonDigest(value);
}

function persistedNodeLimit(columns: WorkspaceSqlColumns): number {
  return columns.table === 'agent_host_state' && columns.kind === 'ledger' ? MAX_CANONICAL_BYTES : MAX_CANONICAL_NODES;
}

/** Decode persisted row bytes only. Domain eligibility and Host rights stay with their owners. */
export function decodeWorkspaceSqlRow(
  table: 'agent_host_state',
  input: unknown,
  expectedWorkspace: string,
  database?: Database,
): WorkspaceStateSqlRow;
export function decodeWorkspaceSqlRow(
  table: 'agent_host_mastra_session_ledger',
  input: unknown,
  expectedWorkspace: string,
  database?: Database,
): WorkspaceMastraSqlRow;
export function decodeWorkspaceSqlRow(
  table: 'agent_host_governance',
  input: unknown,
  expectedWorkspace: string,
  database?: Database,
): WorkspaceGovernanceSqlRow;
export function decodeWorkspaceSqlRow(
  table: WorkspaceSqlTable,
  input: unknown,
  expectedWorkspace: string,
  database?: Database,
): WorkspaceSqlRow;
export function decodeWorkspaceSqlRow(
  table: WorkspaceSqlTable,
  input: unknown,
  expectedWorkspace: string,
  database?: Database,
): WorkspaceSqlRow {
  const row = snapshotWorkspaceSqlProjection(input, expectedProjection(table), table);
  const workspaceIdParsed = sqlTextSchema.safeParse(row.workspace_id);

  if (!workspaceIdParsed.success) throw new Error(`workspace SQL ${table}.workspace_id must be text`);
  const workspaceId = workspaceIdParsed.data;

  if (workspaceId !== expectedWorkspace) throw new Error(`workspace SQL ${table} row belongs to another workspace`);
  const revisionParsed = sqlPositiveIntSchema.safeParse(row.revision);

  if (!revisionParsed.success) throw new Error(`workspace SQL ${table}.revision must be a positive safe integer`);
  const revision = revisionParsed.data;
  const columns = sqlColumns(table, row);
  const payload = decodePayload(row.payload, row.raw_payload_bytes, table, database, persistedNodeLimit(columns));
  const digestParsed = sqlTextSchema.safeParse(row.digest);

  if (!digestParsed.success) throw new Error(`workspace SQL ${table}.digest must be text`);
  const digest = digestParsed.data;

  if (digest !== integrityDigest(columns, revision, workspaceId, payload.value))
    throw new Error(`workspace SQL ${table} row integrity differs`);

  return { workspace_id: workspaceId, revision, digest, ...payload, ...columns };
}

/** SQL rejects oversized bodies before Bun materializes TEXT and raw bytes. */
export const boundedWorkspacePayloadProjection =
  `CASE WHEN length(CAST(payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN payload ELSE NULL END AS payload,` +
  `CASE WHEN length(CAST(payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN CAST(payload AS BLOB) ELSE NULL END AS raw_payload_bytes`;

/** One primary-key read and exact byte decoder; callers retain domain and authority checks. */
export function readWorkspaceMastraSqlRow(
  database: Database,
  workspaceId: string,
  workId: string,
  attempt: number,
): WorkspaceMastraSqlRow | null {
  const row = queryWorkspaceRowUnknown(
    database,
    'SELECT workspace_id,work_id,attempt,revision,digest,' +
      boundedWorkspacePayloadProjection +
      ' FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
    [workspaceId, workId, attempt],
  );

  return row === null ? null : decodeWorkspaceSqlRow('agent_host_mastra_session_ledger', row, workspaceId, database);
}

/** Latest-row selection stays an indexed query inside the caller's existing snapshot. */
export function readLatestWorkspaceMastraSqlRow(
  database: Database,
  workspaceId: string,
  workId: string,
): WorkspaceMastraSqlRow | null {
  const row = queryWorkspaceRowUnknown(
    database,
    'SELECT workspace_id,work_id,attempt,revision,digest,' +
      boundedWorkspacePayloadProjection +
      ' FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? ORDER BY attempt DESC LIMIT 1',
    [workspaceId, workId],
  );

  return row === null ? null : decodeWorkspaceSqlRow('agent_host_mastra_session_ledger', row, workspaceId, database);
}

/** An explicit attempt stays exact; omitted attempts retain indexed latest selection. */
export function readSelectedWorkspaceMastraSqlRow(
  database: Database,
  workspaceId: string,
  workId: string,
  attempt?: number,
): WorkspaceMastraSqlRow | null {
  if (attempt === undefined) return readLatestWorkspaceMastraSqlRow(database, workspaceId, workId);

  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('workspace SQL session attempt is invalid');

  return readWorkspaceMastraSqlRow(database, workspaceId, workId, attempt);
}

/** Exact current state row; its decoder owns canonical integrity once. */
export function readWorkspaceStateSqlRow(
  database: Database,
  workspaceId: string,
  kind: 'work' | 'ledger',
  id: string,
): WorkspaceStateSqlRow | null {
  const row = queryWorkspaceRowUnknown(
    database,
    'SELECT workspace_id,kind,id,revision,digest,' +
      boundedWorkspacePayloadProjection +
      ' FROM agent_host_state WHERE workspace_id=? AND kind=? AND id=?',
    [workspaceId, kind, id],
  );

  return row === null ? null : decodeWorkspaceSqlRow('agent_host_state', row, workspaceId, database);
}

/** One query for every Work row; each row is decoded only as the caller reaches it. */
export function* readWorkspaceWorkSqlRows(database: Database, workspaceId: string): Generator<WorkspaceStateSqlRow> {
  const rows = queryWorkspaceRowsUnknown(
    database,
    'SELECT workspace_id,kind,id,revision,digest,' +
      boundedWorkspacePayloadProjection +
      " FROM agent_host_state WHERE workspace_id=? AND kind='work' ORDER BY id",
    [workspaceId],
  );

  for (const row of rows) yield decodeWorkspaceSqlRow('agent_host_state', row, workspaceId, database);
}
