import type { Database } from 'bun:sqlite';
import { z } from 'zod';
import { canonicalJsonWithDigest } from '../contracts/canonical-json-core.js';
import { canonicalJson, canonicalJsonDigest, MAX_CANONICAL_BYTES } from '../contracts/public-ingress.js';
import {
  coordinationLedgerDigest,
  coordinationResourceOverlap,
  coordinationLedgerJson,
  validateCoordinationLedgerV1,
  type CoordinationLedger,
} from '../contracts/envelopes.js';
import { decodeWorkspaceSqlPayload, decodeWorkspaceSqlRow } from './host-persisted-row.js';
import { assertLedgerRolloverSchema, hasLedgerRolloverSchema } from './host-ledger-rollover-schema.js';
import { queryWorkspaceRowsUnknown } from './workspace-database-raw.js';
import { SHA256_HEX, sha256Hex } from '../contracts/check-primitives.js';

const digestSchema = z.string().regex(SHA256_HEX);
const revisionSchema = z.number().int().positive();
const headSchema = z.strictObject({ revision: revisionSchema, digest: digestSchema });
const archiveKeySchema = headSchema.extend({ workspace_id: digestSchema });

export type LedgerArchiveKey = Readonly<z.infer<typeof archiveKeySchema>>;

const receiptSchema = z.strictObject({
  schema: z.literal('LedgerRolloverReceipt/v2'),
  held_fence_digest: digestSchema,
  workspace_id: digestSchema,
  operation_id: z.string().min(1).max(2048),
  start_head: headSchema,
  archived_head: headSchema,
  new_head: headSchema,
  maintenance_generation: revisionSchema,
});

export type LedgerRolloverReceipt = Readonly<z.infer<typeof receiptSchema>>;

export function rolloverSuccessor(ledger: CoordinationLedger): CoordinationLedger {
  return {
    ...ledger,
    revision: ledger.revision + 1,
    open_generation: ledger.open_generation + 1,
    tickets: [],
    claims: [],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  };
}

const archiveSelect =
  'SELECT workspace_id,archived_revision,archived_digest,operation_id,receipt_digest,' +
  `CASE WHEN typeof(ledger_bytes)='blob' AND length(ledger_bytes)<=${MAX_CANONICAL_BYTES} THEN ledger_bytes END AS ledger_bytes,` +
  `CASE WHEN typeof(ledger_bytes)='blob' AND length(ledger_bytes)<=${MAX_CANONICAL_BYTES} THEN CAST(ledger_bytes AS TEXT) END AS ledger_text,` +
  `CASE WHEN length(CAST(receipt_payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN receipt_payload END AS receipt_payload,` +
  `CASE WHEN length(CAST(receipt_payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN CAST(receipt_payload AS BLOB) END AS receipt_bytes ` +
  'FROM main.agent_host_ledger_archive WHERE workspace_id=? ';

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

const textSchema = z.string().min(1).max(2048);
const versionSchema = z.strictObject({ revision: revisionSchema, digest: digestSchema });

const pausedReleaseLocatorSchema = z.strictObject({
  schema: z.literal('PausedReleaseArchiveLocator/v1'),
  identity: z.strictObject({
    repository_id: textSchema,
    project_ids: z.array(textSchema),
    integrations_digest: digestSchema,
    work_id: textSchema,
  }),
  attempt: revisionSchema,
  run_id: textSchema,
  work_version: versionSchema,
  journal_version: versionSchema,
  ticket_id: textSchema,
  claim_id: textSchema,
  release_operation_id: textSchema,
  operation_id: textSchema,
  archive: archiveKeySchema,
});

const stoppedReleaseLocatorSchema = pausedReleaseLocatorSchema
  .omit({ ticket_id: true, claim_id: true, release_operation_id: true })
  .extend({
    schema: z.literal('StoppedReleaseArchiveLocator/v1'),
    action_id: textSchema,
    capture_digest: digestSchema,
  });

const bookkeepingLocatorSchema = pausedReleaseLocatorSchema.extend({
  schema: z.literal('ReadonlyBookkeepingArchiveLocator/v1'),
  lease_generation: revisionSchema,
  lease_thread_id: textSchema,
  release_operation_id: z.string().regex(/^readonly-bookkeeping-release-[a-f0-9]{40}$/),
});

const writerPostimageLocatorSchema = pausedReleaseLocatorSchema.extend({
  schema: z.literal('WriterPostimageArchiveLocator/v1'),
  release_operation_id: z.string().regex(/^(?:session|settled-writer)-release-[a-f0-9]{40}$/),
  writer: z.strictObject({ action_id: textSchema, source_digest: digestSchema, writer_ticket_id: textSchema }),
});

const terminalReleaseLocatorSchema = pausedReleaseLocatorSchema.extend({
  schema: z.literal('TerminalOwnerArchiveLocator/v1'),
  release_operation_id: z.string().regex(/^terminal-owner-release-[a-f0-9]{40}$/),
  terminal: z.strictObject({
    kind: z.enum([
      'corrective_source_frontier',
      'completed_source_workflow',
      'ordinary_completed_writer_failed_test',
      'observed_terminal_readonly',
    ]),
    requestIntent: z.enum(['linked_correction', 'next_work']),
    requestDigest: digestSchema,
    fromRevision: revisionSchema,
  }),
});

const releaseLocatorSchema = z.discriminatedUnion('schema', [
  pausedReleaseLocatorSchema,
  stoppedReleaseLocatorSchema,
  bookkeepingLocatorSchema,
  terminalReleaseLocatorSchema,
  writerPostimageLocatorSchema,
]);

const locatorKinds = {
  'PausedReleaseArchiveLocator/v1': 'paused_release',
  'StoppedReleaseArchiveLocator/v1': 'stopped_release',
  'ReadonlyBookkeepingArchiveLocator/v1': 'readonly_bookkeeping',
  'TerminalOwnerArchiveLocator/v1': 'terminal_owner',
  'WriterPostimageArchiveLocator/v1': 'writer_postimage',
} as const;

const locatorProjection = z.strictObject({
  kind: z.enum(Object.values(locatorKinds)),
  operation_id: textSchema,
  archived_revision: revisionSchema,
  archived_digest: digestSchema,
  payload: z.string(),
  payload_bytes: z.instanceof(Uint8Array),
  digest: digestSchema,
});

/** One exact pause of one Work run; no lookup by newest archive or release revision exists. */
export type PausedReleasePoint = Readonly<
  Pick<
    z.infer<typeof pausedReleaseLocatorSchema>,
    'identity' | 'attempt' | 'run_id' | 'work_version' | 'journal_version'
  >
>;

function matchesCanonicalPayload(
  value: LedgerRolloverReceipt | RolloverPause['locator'],
  payload: string,
  digest: string,
) {
  return canonicalJson(value) === payload && sha256Hex(payload) === digest;
}

/** Verifies only the locator row. Rollover must also check the referenced archive before reuse. */
export function readPausedLocator(database: Database, workspaceId: string, point: PausedReleasePoint) {
  const rows = queryWorkspaceRowsUnknown(
    database,
    'SELECT kind,operation_id,archived_revision,archived_digest,digest,' +
      `CASE WHEN length(CAST(payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN payload END AS payload,` +
      `CASE WHEN length(CAST(payload AS BLOB))<=${MAX_CANONICAL_BYTES} THEN CAST(payload AS BLOB) END AS payload_bytes ` +
      'FROM agent_host_ledger_archive_locator WHERE workspace_id=? ' +
      'AND work_id=? AND attempt=? AND run_id=? AND work_revision=? LIMIT 2',
    [workspaceId, point.identity.work_id, point.attempt, point.run_id, point.work_version.revision],
  );

  if (rows.length === 0) return undefined;

  if (rows.length !== 1) throw new Error('ambiguous release locator');
  const row = locatorProjection.parse(rows[0]);
  const decoded = decodeWorkspaceSqlPayload(row.payload, row.payload_bytes, 'paused release locator', database);
  const locator = releaseLocatorSchema.parse(decoded.value);
  const { identity, attempt, run_id, work_version, journal_version } = locator;

  if (
    row.kind !== locatorKinds[locator.schema] ||
    !matchesCanonicalPayload(locator, decoded.payload, row.digest) ||
    canonicalJsonDigest({ identity, attempt, run_id, work_version, journal_version }) !== canonicalJsonDigest(point) ||
    locator.operation_id !== row.operation_id ||
    locator.archive.revision !== row.archived_revision ||
    locator.archive.digest !== row.archived_digest
  )
    throw new Error('paused release locator differs from this exact pause');

  return locator;
}

type BookkeepingRows = Pick<CoordinationLedger, 'tickets' | 'claims' | 'operations'>;

function bookkeepingIndex(ledger: CoordinationLedger) {
  return {
    tickets: Map.groupBy(ledger.tickets, (ticket) => ticket.ticket_id),
    claims: Map.groupBy(ledger.claims, (claim) => claim.ticket_id),
    operations: Map.groupBy(ledger.operations, (operation) => operation.ticket_id),
  };
}

// One verifier per immutable ledger segment. Keep duplicates for exact cardinality checks.
export function bookkeepingReleaseVerifier(ledger: CoordinationLedger) {
  let index: ReturnType<typeof bookkeepingIndex> | undefined;

  return (locator: z.infer<typeof bookkeepingLocatorSchema>) => {
    index ??= bookkeepingIndex(ledger);
    const id = locator.ticket_id;
    assertBookkeepingRelease(
      {
        tickets: index.tickets.get(id) ?? [],
        claims: index.claims.get(id) ?? [],
        operations: index.operations.get(id) ?? [],
      },
      locator,
    );
  };
}

function matchesBookkeepingOwner(ledger: BookkeepingRows, locator: z.infer<typeof bookkeepingLocatorSchema>) {
  const tickets = ledger.tickets.filter((ticket) => ticket.ticket_id === locator.ticket_id);
  const claims = ledger.claims.filter((claim) => claim.ticket_id === locator.ticket_id);
  const ticket = tickets[0];

  return (
    tickets.length === 1 &&
    ticket !== undefined &&
    ticket.work_id === locator.identity.work_id &&
    ticket.status === 'released' &&
    ticket.generation === locator.lease_generation &&
    ticket.thread_id === locator.lease_thread_id &&
    claims.length === 1 &&
    claims[0]?.claim_id === locator.claim_id
  );
}

function assertBookkeepingRelease(ledger: BookkeepingRows, locator: z.infer<typeof bookkeepingLocatorSchema>) {
  const releases = ledger.operations.filter((op) => op.kind === 'release' && op.ticket_id === locator.ticket_id);
  const op = releases[0];

  if (
    !matchesBookkeepingOwner(ledger, locator) ||
    releases.length !== 1 ||
    !op ||
    op.operation_id !== locator.release_operation_id ||
    op.thread_id !== locator.lease_thread_id ||
    op.decided_by !== op.thread_id ||
    !['next_work', 'linked_correction'].some(
      (requestIntent) =>
        op.operation_id ===
        'readonly-bookkeeping-release-' +
          canonicalJsonDigest({
            work_id: locator.identity.work_id,
            nativeSessionHandle: op.thread_id,
            userRequestPointer: op.decision_pointer,
            requestIntent,
            journal: locator.journal_version.digest,
          }).slice(0, 40),
    )
  )
    throw new Error('readonly bookkeeping locator differs from its archived release');
}

export function readBookkeepingArchive(database: Database, workspaceId: string, point: PausedReleasePoint) {
  if (!hasLedgerRolloverSchema(database)) return undefined;
  const locator = readPausedLocator(database, workspaceId, point);

  if (!locator) return undefined;

  if (locator.schema !== 'ReadonlyBookkeepingArchiveLocator/v1')
    throw new Error('readonly bookkeeping locator required');
  const { receipt, ledger } = readVerifiedLedgerArchive(database, workspaceId, locator.archive);

  if (receipt.operation_id !== locator.operation_id) throw new Error('readonly bookkeeping archive rollover differs');
  assertBookkeepingRelease(ledger, locator);

  return { ledger, locator };
}

function readAttributedArchive(database: Database, workspaceId: string, point: PausedReleasePoint, label: string) {
  if (!hasLedgerRolloverSchema(database)) return undefined;
  const locator = readPausedLocator(database, workspaceId, point);

  if (!locator) return undefined;
  const { receipt, ledger } = readVerifiedLedgerArchive(database, workspaceId, locator.archive);

  if (receipt.operation_id !== locator.operation_id) throw Error(label + ' rollover differs');

  return { locator, ledger };
}

export function readWriterPostimageArchive(database: Database, workspaceId: string, point: PausedReleasePoint) {
  const archive = readAttributedArchive(database, workspaceId, point, 'writer postimage');

  if (!archive) return undefined;
  const { locator, ledger } = archive;

  if (locator.schema !== 'WriterPostimageArchiveLocator/v1') throw Error('writer postimage locator differs');

  return { locator, ledger };
}

export function readTerminalOwnerArchive(database: Database, workspaceId: string, point: PausedReleasePoint) {
  const archive = readAttributedArchive(database, workspaceId, point, 'terminal release');

  if (!archive) return undefined;
  const { locator, ledger } = archive;

  if (locator.schema !== 'TerminalOwnerArchiveLocator/v1') throw Error('terminal release locator differs');

  return { locator, ledger };
}

export function readWorkspacePausedReleaseArchive(database: Database, workspaceId: string, point: PausedReleasePoint) {
  if (!hasLedgerRolloverSchema(database)) return undefined;
  const locator = readPausedLocator(database, workspaceId, point);

  if (!locator) return undefined;

  if (locator.schema === 'WriterPostimageArchiveLocator/v1')
    throw Error('writer postimage cannot resume through an ordinary pause');

  if (locator.schema === 'TerminalOwnerArchiveLocator/v1') throw Error('terminal release cannot resume');

  if (locator.schema === 'ReadonlyBookkeepingArchiveLocator/v1') throw new Error('readonly bookkeeping cannot resume');

  if (locator.schema !== 'PausedReleaseArchiveLocator/v1')
    throw new Error('stopped release requires writer correction');
  const archived = readVerifiedLedgerArchive(database, workspaceId, locator.archive);

  if (archived.receipt.operation_id !== locator.operation_id)
    throw new Error('paused release locator differs from its archive rollover');

  return { ledger: archived.ledger, locator };
}

export function readStoppedCaptureKeys(database: Database, workspaceId: string, workId: string) {
  return database
    .query<{ attempt: number; action_id: string }, [string, string]>(
      'SELECT attempt,action_id FROM agent_host_stopped_source_capture WHERE workspace_id=? AND work_id=? LIMIT 2',
    )
    .all(workspaceId, workId);
}

export function readStoppedReleaseLedger(
  database: Database,
  workspaceId: string,
  point: PausedReleasePoint,
  actionId: string,
  captureDigest: string,
) {
  if (!hasLedgerRolloverSchema(database)) return undefined;
  const locator = readPausedLocator(database, workspaceId, point);

  if (!locator) return undefined;

  if (
    locator.schema !== 'StoppedReleaseArchiveLocator/v1' ||
    locator.action_id !== actionId ||
    locator.capture_digest !== captureDigest
  )
    throw new Error('stopped release locator differs from its capture');
  const captures = readStoppedCaptureKeys(database, workspaceId, point.identity.work_id);

  if (captures.length !== 1 || captures[0]?.attempt !== point.attempt || captures[0].action_id !== actionId)
    throw new Error('missing or ambiguous stopped capture for archived release');
  const archived = readVerifiedLedgerArchive(database, workspaceId, locator.archive);

  if (archived.receipt.operation_id !== locator.operation_id)
    throw new Error('stopped release locator differs from its archive rollover');

  return archived.ledger;
}

/** A rollover clears tickets and contours. Each later admission consumes one sequence and each freeze one generation. */
function followsArchive(prior: CoordinationLedger, next: CoordinationLedger) {
  return (
    next.revision > prior.revision &&
    next.next_sequence === prior.next_sequence + next.tickets.length &&
    next.tickets.every((ticket, index) => ticket.sequence === prior.next_sequence + index) &&
    next.open_generation === prior.open_generation + 1 + next.contours.length &&
    next.contours.every(
      (contour, index) => contour.generation === prior.open_generation + 1 + index && contour.frozen === true,
    ) &&
    (next.revision !== prior.revision + 1 ||
      coordinationLedgerJson(next) === coordinationLedgerJson(rolloverSuccessor(prior)))
  );
}

export function assertLedgerFollowsArchive(prior: CoordinationLedger, live: CoordinationLedger | null) {
  if (!live || !followsArchive(prior, live)) throw new Error('Ledger rollover archive continuity differs');
}

/** Only detect gaps. Never use the preceding segment to select a release or confer rights. */
export function assertRolloverContinuity(
  database: Database,
  workspace: string,
  live: CoordinationLedger | null,
  publishedHead?: LedgerRolloverReceipt['archived_head'],
) {
  const [value] = queryWorkspaceRowsUnknown(
    database,
    archiveSelect + 'AND NOT (archived_revision IS ? AND archived_digest IS ?) ORDER BY archived_revision DESC LIMIT 1',
    [workspace, publishedHead?.revision ?? null, publishedHead?.digest ?? null],
  );

  if (value === undefined) return;
  const row = archiveProjection.parse(value);

  const prior = verifyArchiveRow(database, workspace, row, {
    revision: row.archived_revision,
    digest: row.archived_digest,
  });

  assertLedgerFollowsArchive(prior.ledger, live);

  return prior;
}

export function assertStoppedReleaseContinuity(
  database: Database,
  workspaceId: string,
  first: CoordinationLedger,
  live: CoordinationLedger,
  retryResources?: readonly string[],
  inspect?: (archive: ReturnType<typeof readVerifiedLedgerArchive>) => void,
  publishedHead?: LedgerRolloverReceipt['archived_head'],
) {
  let prior = first;
  const overlaps = retryResources && coordinationResourceOverlap(retryResources);

  function advance(next: CoordinationLedger) {
    if (!followsArchive(prior, next)) throw new Error('stopped release archive continuity differs');

    if (overlaps && next.claims.some((claim) => claim.resources.some(overlaps)))
      throw new Error('stopped-source capture retry follows newer scope grant');
    prior = next;
  }

  // Only final readback has verified the closing segment. Exclude its exact key before loading the blobs.
  const rows = database.query<unknown, [string, number, number | null, string | null]>(
    archiveSelect +
      'AND archived_revision>? AND NOT (archived_revision IS ? AND archived_digest IS ?) ORDER BY archived_revision',
  );

  for (const value of rows.iterate(
    workspaceId,
    first.revision,
    publishedHead?.revision ?? null,
    publishedHead?.digest ?? null,
  )) {
    const row = archiveProjection.parse(value);

    if (row.archived_revision >= live.revision) throw new Error('stopped release archive continuity differs');

    const archived = verifyArchiveRow(database, workspaceId, row, {
      revision: row.archived_revision,
      digest: row.archived_digest,
    });

    advance(archived.ledger);
    inspect?.(archived);
  }

  advance(live);
}

export type RolloverPause = {
  readonly point: PausedReleasePoint;
  readonly locator: Readonly<z.infer<typeof releaseLocatorSchema>>;
  readonly insert: boolean;
};

/** Visit each referenced segment once. A retained capture also needs the entire suffix, even segments without links. */
export function verifyRetainedArchives<T extends Pick<RolloverPause, 'locator'>>(
  database: Database,
  workspace: string,
  live: CoordinationLedger,
  links: readonly T[],
  verification:
    | { phase: 'readback'; plan: LedgerRolloverReceipt }
    | {
        phase: 'preflight';
        inspect: (group: readonly T[], archived: ReturnType<typeof readVerifiedLedgerArchive>) => void;
      },
) {
  const groups = Map.groupBy(links, ({ locator }) => canonicalJson(locator.archive));

  const first = links
    .filter(({ locator }) => locator.schema === 'StoppedReleaseArchiveLocator/v1')
    .sort((a, b) => a.locator.archive.revision - b.locator.archive.revision)[0]?.locator.archive;

  function visit(archived: ReturnType<typeof readVerifiedLedgerArchive>) {
    const key = canonicalJson({ workspace_id: workspace, ...archived.receipt.archived_head });
    const group = groups.get(key);

    if (!group) return;

    if (group.some(({ locator }) => locator.operation_id !== archived.receipt.operation_id))
      throw new Error('paused release locator differs from its archive rollover');

    if (verification.phase === 'preflight') verification.inspect(group, archived);
    groups.delete(key);
  }

  if (first) {
    const start = readVerifiedLedgerArchive(database, workspace, first);
    visit(start);
    assertStoppedReleaseContinuity(
      database,
      workspace,
      start.ledger,
      live,
      undefined,
      visit,
      verification.phase === 'readback' ? verification.plan.archived_head : undefined,
    );
  } else {
    const prior = assertRolloverContinuity(
      database,
      workspace,
      live,
      verification.phase === 'readback' ? verification.plan.archived_head : undefined,
    );

    if (prior) visit(prior);
  }

  for (const group of groups.values()) {
    const key = group[0]!.locator.archive;

    if (first && key.revision >= first.revision) throw new Error('stopped release archive continuity differs');
    visit(readVerifiedLedgerArchive(database, workspace, key));
  }
}

/** Recheck all links after the last write, independently of preflight. */
export function assertRolloverPublication(
  database: Database,
  plan: LedgerRolloverReceipt,
  pauses: readonly RolloverPause[],
): void {
  if (!database.inTransaction) throw new Error('Ledger rollover readback requires its publication transaction');
  const workspace = plan.workspace_id;
  const key = { workspace_id: workspace, ...plan.archived_head };
  const { receipt, ledger } = readVerifiedLedgerArchive(database, workspace, key);

  if (canonicalJson(receipt) !== canonicalJson(plan)) throw new Error('Ledger rollover receipt differs from plan');
  verifyRetainedArchives(
    database,
    workspace,
    ledger,
    pauses.filter((pause) => !pause.insert),
    { phase: 'readback', plan },
  );

  for (const { point, locator, insert } of pauses) {
    const actual = readPausedLocator(database, workspace, point);

    if (!actual || canonicalJson(actual) !== canonicalJson(locator))
      throw new Error('paused release locator differs from rollover plan');

    if (
      insert &&
      (canonicalJson(actual.archive) !== canonicalJson(key) || actual.operation_id !== receipt.operation_id)
    )
      throw new Error('paused release locator differs from its archive rollover');
  }
}

function hasPendingRollover(database: Database, workspaceId: string): boolean {
  return (
    database.query('SELECT 1 FROM main.agent_host_ledger_rollover_pending WHERE workspace_id=?').get(workspaceId) !==
    null
  );
}

function assertNoInstalledPending(database: Database, workspaceId: string): void {
  if (hasPendingRollover(database, workspaceId)) throw new Error('Ledger rollover pending under maintenance fence');
}

export function assertNoPendingRollover(database: Database, workspaceId: string): boolean {
  if (!hasLedgerRolloverSchema(database)) return false;

  assertNoInstalledPending(database, workspaceId);

  return true;
}

function assertNoOrphanLocator(database: Database, workspaceId: string, operationId: string) {
  const orphan = database
    .query(
      'SELECT 1 FROM main.agent_host_ledger_archive_locator WHERE workspace_id=? AND operation_id=? ' +
        'AND NOT EXISTS (SELECT 1 FROM main.agent_host_ledger_archive WHERE workspace_id=? AND operation_id=?) LIMIT 1',
    )
    .get(workspaceId, operationId, workspaceId, operationId);

  if (orphan) throw new Error('Ledger rollover locator references a missing archive');
}

/** Use only within the current transaction, before any callback or schema change. */
export function openRolloverReader(database: Database, workspaceId: string) {
  assertLedgerRolloverSchema(database);

  return {
    hasHistory: () =>
      database
        .query(
          'SELECT 1 FROM main.agent_host_ledger_archive WHERE workspace_id=? ' +
            'UNION ALL SELECT 1 FROM main.agent_host_ledger_archive_locator WHERE workspace_id=? LIMIT 1',
        )
        .get(workspaceId, workspaceId) !== null,
    hasPending: () => hasPendingRollover(database, workspaceId),
    assertNoOrphanLocator: (operationId: string) => assertNoOrphanLocator(database, workspaceId, operationId),
    assertNoPending: () => assertNoInstalledPending(database, workspaceId),
    readArchive: (operationId: string) => readWorkspaceLedgerRollover(database, workspaceId, operationId),
    readReceipt: (operationId: string) => readWorkspaceLedgerRollover(database, workspaceId, operationId)?.receipt,
  };
}

/** Compare with the freshly verified plan. Stored bytes alone never authorize a rollover. */
export function bindPendingRollover(
  database: Database,
  receipt: LedgerRolloverReceipt,
  phase: 'recover' | 'prepare' | 'publish',
): void {
  const plan = receiptSchema.parse(receipt);

  const payload = canonicalJson({
    schema: 'LedgerRolloverPending/v1',
    fence_digest: plan.held_fence_digest,
    plan,
  });

  const values = [plan.workspace_id, plan.start_head.revision, payload, sha256Hex(payload)] as const;

  if (phase === 'prepare' && !hasPendingRollover(database, plan.workspace_id))
    database.query('INSERT INTO main.agent_host_ledger_rollover_pending VALUES (?,?,?,?)').run(...values);

  const match = ' WHERE workspace_id=? AND revision=? AND payload=? AND digest=?';

  if (!database.query('SELECT 1 FROM main.agent_host_ledger_rollover_pending' + match).get(...values))
    throw new Error('Ledger rollover pending record missing or changed');

  if (phase === 'publish') {
    const removed = database.query('DELETE FROM main.agent_host_ledger_rollover_pending' + match).run(...values);

    if (removed.changes !== 1 || hasPendingRollover(database, plan.workspace_id))
      throw new Error('Ledger rollover pending compare-and-swap conflict');
  }
}

/** The committed receipt and Ledger verified together against the operation's archive row. */
function readWorkspaceLedgerRollover(database: Database, workspaceId: string, operationId: string) {
  const row = database
    .query<{ archived_revision: number; archived_digest: string }, [string, string]>(
      'SELECT archived_revision,archived_digest FROM agent_host_ledger_archive WHERE workspace_id=? AND operation_id=?',
    )
    .get(workspaceId, operationId);

  if (!row) {
    assertNoOrphanLocator(database, workspaceId, operationId);

    return undefined;
  }

  return readVerifiedLedgerArchive(database, workspaceId, {
    workspace_id: workspaceId,
    revision: row.archived_revision,
    digest: row.archived_digest,
  });
}

/** Inserts are exclusive: an existing row for the same archive or pause fails the caller's transaction. */
export function insertWorkspaceLedgerArchive(
  database: Database,
  ledgerBytes: Uint8Array,
  receipt: LedgerRolloverReceipt,
): void {
  const checked = receiptSchema.parse(receipt);

  const statement = database.query('INSERT INTO agent_host_ledger_archive VALUES (?,?,?,?,?,?,?)');
  const { json, digest } = canonicalJsonWithDigest(checked);
  statement.run(
    checked.workspace_id,
    checked.archived_head.revision,
    checked.archived_head.digest,
    checked.operation_id,
    ledgerBytes,
    json,
    digest,
  );
}

export function insertWorkspacePausedReleaseLocator(database: Database, locator: RolloverPause['locator']): void {
  const checked = releaseLocatorSchema.parse(locator);

  const statement = database.query('INSERT INTO agent_host_ledger_archive_locator VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const { json, digest } = canonicalJsonWithDigest(checked);
  statement.run(
    checked.archive.workspace_id,
    locatorKinds[checked.schema],
    checked.identity.work_id,
    checked.attempt,
    checked.run_id,
    checked.work_version.revision,
    checked.operation_id,
    checked.archive.revision,
    checked.archive.digest,
    json,
    digest,
  );
}

/**
 * Carry an exact pause link across a Journal write that keeps the pause open. The caller's transaction
 * must hold that write; without a locator there is nothing to carry.
 */
export function transferWorkspacePausedReleaseLocator(
  database: Database,
  workspaceId: string,
  from: PausedReleasePoint,
  journalVersion: PausedReleasePoint['journal_version'],
): void {
  if (!database.inTransaction) throw new Error('paused release transfer requires its Journal transaction');

  const current = readWorkspacePausedReleaseArchive(database, workspaceId, from);

  if (!current) return;

  const next = pausedReleaseLocatorSchema.parse({ ...current.locator, journal_version: journalVersion });

  const statement = database.query(
    "UPDATE agent_host_ledger_archive_locator SET payload=?,digest=? WHERE workspace_id=? AND kind='paused_release' " +
      'AND work_id=? AND attempt=? AND run_id=? AND work_revision=? AND digest=?',
  );

  const { json, digest } = canonicalJsonWithDigest(next);

  const changed = statement.run(
    json,
    digest,
    workspaceId,
    from.identity.work_id,
    from.attempt,
    from.run_id,
    from.work_version.revision,
    canonicalJsonDigest(current.locator),
  );

  if (changed.changes !== 1) throw new Error('paused release locator transfer conflict');
}

export function readWorkspaceLedgerArchive(database: Database, workspaceId: string, locator: LedgerArchiveKey) {
  return readVerifiedLedgerArchive(database, workspaceId, locator).ledger;
}

function readVerifiedLedgerArchive(database: Database, workspaceId: string, locator: LedgerArchiveKey) {
  const key = archiveKeySchema.parse(locator);

  if (key.workspace_id !== workspaceId) throw new Error('historical Ledger key belongs to another workspace');

  const rows = queryWorkspaceRowsUnknown(
    database,
    archiveSelect + 'AND archived_revision=? AND archived_digest=? LIMIT 2',
    [workspaceId, key.revision, key.digest],
  );

  if (rows.length !== 1) throw new Error('historical Ledger key does not identify exactly one archive row');

  return verifyArchiveRow(database, workspaceId, archiveProjection.parse(rows[0]), key);
}

function verifyArchiveRow(
  database: Database,
  workspaceId: string,
  row: z.infer<typeof archiveProjection>,
  key: LedgerRolloverReceipt['archived_head'],
) {
  if (
    row.workspace_id !== workspaceId ||
    row.archived_revision !== key.revision ||
    row.archived_digest !== key.digest ||
    sha256Hex(row.ledger_bytes) !== key.digest
  )
    throw new Error('historical Ledger archive identity or canonical byte digest differs');

  const receipt = readArchiveReceipt(database, workspaceId, row, key);
  const ledger = readClosedLedger(database, workspaceId, row, key);

  if (receipt.new_head.digest !== coordinationLedgerDigest(rolloverSuccessor(ledger)))
    throw new Error('historical Ledger rollover receipt differs from its expected successor');

  return { ledger, receipt };
}

function readArchiveReceipt(
  database: Database,
  workspaceId: string,
  row: z.infer<typeof archiveProjection>,
  key: LedgerRolloverReceipt['archived_head'],
) {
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
    !matchesCanonicalPayload(receipt, receiptPayload.payload, row.receipt_digest)
  )
    throw new Error('historical Ledger rollover receipt differs from its exact archive key');

  return receipt;
}

function readClosedLedger(
  database: Database,
  workspaceId: string,
  row: z.infer<typeof archiveProjection>,
  key: LedgerRolloverReceipt['archived_head'],
) {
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
