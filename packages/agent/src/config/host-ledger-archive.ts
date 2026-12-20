import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalJson, canonicalJsonDigest, MAX_CANONICAL_BYTES } from '../contracts/public-ingress.js';
import { validateCoordinationLedgerV1 } from '../contracts/envelopes.js';
import { decodeWorkspaceSqlPayload, decodeWorkspaceSqlRow } from './host-persisted-row.js';
import { queryWorkspaceRowsUnknown } from './workspace-database-raw.js';

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const revisionSchema = z.number().int().positive();
const headSchema = z.strictObject({ revision: revisionSchema, digest: digestSchema });
const archiveKeySchema = headSchema.extend({ workspace_id: digestSchema });

export type LedgerArchiveKey = Readonly<z.infer<typeof archiveKeySchema>>;

const receiptSchema = z.strictObject({
  schema: z.literal('LedgerRolloverReceipt/v1'),
  workspace_id: digestSchema,
  operation_id: z.string().min(1).max(2048),
  start_head: headSchema,
  archived_head: headSchema,
  new_head: headSchema,
  maintenance_generation: revisionSchema,
});

const archiveProjection = z.strictObject({
  workspace_id: digestSchema,
  archived_revision: revisionSchema,
  archived_digest: digestSchema,
  operation_id: z.string().min(1).max(2048),
  ledger_text: z.string(),
  ledger_bytes: z.instanceof(Uint8Array),
  receipt_payload: z.string(),
  receipt_bytes: z.instanceof(Uint8Array),
  receipt_digest: digestSchema,
});

export function readWorkspaceLedgerArchive(database: Database, workspaceId: string, locator: LedgerArchiveKey) {
  const key = archiveKeySchema.parse(locator);

  if (key.workspace_id !== workspaceId) throw new Error('historical Ledger key belongs to another workspace');

  const rows = queryWorkspaceRowsUnknown(
    database,
    'SELECT workspace_id,archived_revision,archived_digest,operation_id,receipt_digest,' +
      `CASE WHEN typeof(ledger_bytes)='blob' AND length(ledger_bytes)<=${MAX_CANONICAL_BYTES} THEN ledger_bytes END AS ledger_bytes,` +
      `CASE WHEN typeof(ledger_bytes)='blob' AND length(ledger_bytes)<=${MAX_CANONICAL_BYTES} THEN CAST(ledger_bytes AS TEXT) END AS ledger_text,` +
      `CASE WHEN length(CAST(receipt_payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN receipt_payload END AS receipt_payload,` +
      `CASE WHEN length(CAST(receipt_payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN CAST(receipt_payload AS BLOB) END AS receipt_bytes ` +
      'FROM agent_host_ledger_archive WHERE workspace_id=? AND archived_revision=? AND archived_digest=? LIMIT 2',
    [workspaceId, key.revision, key.digest],
  );

  if (rows.length !== 1) throw new Error('historical Ledger key does not identify exactly one archive row');
  const row = archiveProjection.parse(rows[0]);

  if (
    row.workspace_id !== workspaceId ||
    row.archived_revision !== key.revision ||
    row.archived_digest !== key.digest ||
    createHash('sha256').update(row.ledger_bytes).digest('hex') !== key.digest
  )
    throw new Error('historical Ledger archive identity or canonical byte digest differs');

  const receiptPayload = decodeWorkspaceSqlPayload(
    row.receipt_payload,
    row.receipt_bytes,
    'Ledger rollover receipt',
    database,
  );

  const receipt = receiptSchema.parse(receiptPayload.value);

  if (
    receipt.workspace_id !== workspaceId ||
    receipt.operation_id !== row.operation_id ||
    receipt.archived_head.revision !== key.revision ||
    receipt.archived_head.digest !== key.digest ||
    receipt.start_head.revision > key.revision ||
    (receipt.start_head.revision === key.revision && receipt.start_head.digest !== key.digest) ||
    receipt.new_head.revision !== key.revision + 1 ||
    canonicalJson(receipt) !== receiptPayload.payload ||
    canonicalJsonDigest(receipt) !== row.receipt_digest
  )
    throw new Error('historical Ledger rollover receipt differs from its exact archive key');

  const decoded = decodeWorkspaceSqlRow(
    'agent_host_state',
    {
      workspace_id: workspaceId,
      kind: 'ledger',
      id: 'shared',
      revision: key.revision,
      digest: key.digest,
      payload: row.ledger_text,
      raw_payload_bytes: row.ledger_bytes,
    },
    workspaceId,
    database,
  );

  const result = validateCoordinationLedgerV1(decoded.value);

  if (!result.ok || result.ledger.workspace_id !== workspaceId || result.ledger.revision !== key.revision)
    throw new Error('historical Ledger payload identity or schema differs');

  if (
    result.ledger.tickets.some((ticket) => ticket.status !== 'released' && ticket.status !== 'read_only') ||
    result.ledger.claims.some((claim) => claim.status === 'active')
  )
    throw new Error('historical Ledger still contains live coordination rights');

  return result.ledger;
}
