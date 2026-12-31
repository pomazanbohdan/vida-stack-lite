import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import {
  CanonicalByteLimitError,
  canonicalJsonImageWithNodeLimit,
  canonicalJsonWithNodeLimit,
  MAX_CANONICAL_NODES,
  MAX_CANONICAL_BYTES,
} from './canonical-json-core.js';
import coordinationLedgerSchema from '../../schemas/coordination-ledger.v1.schema.json' with { type: 'json' };
import envelopeSchema from '../../schemas/runtime-envelope.v1.schema.json' with { type: 'json' };
import { Result } from 'neverthrow';
import z from 'zod';
import { canonicalJsonDigest, rfc3339TimestampMilliseconds } from './public-ingress.js';
import { errorMessage } from './forward-controller-values.js';
import { isStringValue } from './predicate-primitives.js';
import { sha256Hex } from './check-primitives.js';

export interface RuntimeEnvelope<TPayload = unknown> {
  readonly schema: 'RuntimeEnvelope/v1';
  readonly kind: string;
  readonly operation: string;
  readonly sourceRevision: string;
  readonly expectedRevision: number;
  readonly payload: TPayload;
}

export interface RuntimeEnvelopeRevisionBinding {
  readonly sourceRevision: string;
  readonly currentRevision: number;
}

const envelopeSchemaSnapshot = structuredClone(envelopeSchema);
const coordinationLedgerSchemaSnapshot = structuredClone(coordinationLedgerSchema);
let compiledEnvelopeValidator: ValidateFunction<RuntimeEnvelope> | undefined;

type CoordinationNoticeSemanticRecord = {
  readonly notice_id: string;
  readonly owner_ticket_id: string;
  readonly contender_ticket_id: string;
  readonly resources: readonly string[];
  readonly status: 'open' | 'acknowledged' | 'resolved';
  readonly acknowledgements: readonly { readonly actor: string }[];
};

type CoordinationDispositionSemanticRecord = {
  readonly disposition_id: string;
  readonly subject_kind: 'notice' | 'claim';
  readonly subject_id: string;
};

type CoordinationContourSemanticRecord = {
  readonly schema: 'ReleaseContour/v1';
  readonly contour_id: string;
  readonly generation: number;
  readonly work_ids: readonly string[];
  readonly ticket_ids: readonly string[];
  readonly frozen: true;
  readonly created_at: string;
  readonly contour_digest: string;
};

type CoordinationBatchSemanticRecord = {
  readonly batch_id: string;
  readonly contour_id: string;
  readonly generation: number;
  readonly work_ids: readonly string[];
  readonly operations: readonly { readonly order: number; readonly source: string }[];
  readonly do_not_deploy: readonly string[];
  readonly post_deployment_checks: readonly { readonly id: string }[];
  readonly status: 'ready_for_user_testing' | 'accepted' | 'feedback' | 'rejected';
};

type CoordinationRebindSemanticRecord = {
  readonly rebind_id: string;
  readonly ticket_id: string;
  readonly resources: readonly string[];
  readonly claimed_resources?: readonly string[];
  readonly retired_claim_ids: readonly string[];
  readonly from_ledger_revision: number;
  readonly to_ledger_revision: number;
};

type CoordinationReleaseOperationSemanticRecord = {
  readonly operation_id: string;
  readonly kind: 'release';
  readonly ticket_id: string;
  readonly work_id: string;
  readonly thread_id: string;
  readonly source_revision: string;
  readonly resources: readonly string[];
  readonly from_ledger_revision: number;
  readonly to_ledger_revision: number;
};

type CoordinationAssuranceOperationSemanticRecord = {
  readonly operation_id: string;
  readonly kind: 'contour_assurance';
  readonly contour_id: string;
  readonly contour_digest: string;
  readonly from_ledger_revision: number;
  readonly to_ledger_revision: number;
};

type CoordinationRetirementSemanticRecord = {
  readonly retirement_id: string;
  readonly ticket_id: string;
  readonly superseding_ticket_id: string;
  readonly resources: readonly string[];
  readonly from_revision: number;
  readonly to_revision: number;
  readonly from_ledger_revision: number;
  readonly to_ledger_revision: number;
};

type CoordinationLedgerSemanticView = Omit<
  CoordinationLedger,
  'notices' | 'dispositions' | 'contours' | 'batches' | 'rebinds' | 'operations' | 'retirements'
> & {
  readonly notices: readonly CoordinationNoticeSemanticRecord[];
  readonly dispositions: readonly CoordinationDispositionSemanticRecord[];
  readonly contours: readonly CoordinationContourSemanticRecord[];
  readonly batches: readonly CoordinationBatchSemanticRecord[];
  readonly rebinds: readonly CoordinationRebindSemanticRecord[];
  readonly operations: readonly (
    | CoordinationReleaseOperationSemanticRecord
    | CoordinationAssuranceOperationSemanticRecord
  )[];
  readonly retirements: readonly CoordinationRetirementSemanticRecord[];
};

let ledgerValidator: ValidateFunction<CoordinationLedgerSemanticView> | undefined;

function reject(conditions: readonly boolean[], message: string): void {
  conditions.filter(Boolean).forEach(() => {
    throw new Error(message);
  });
}

function rejectCanonical(cause: unknown): never {
  throw new Error('runtime envelope rejected: ' + errorMessage(cause), { cause });
}

const canonicalAttempt = Result.fromThrowable(canonicalJsonImageWithNodeLimit);

function assertDataOnlyJson(value: unknown): RuntimeEnvelope {
  const image: unknown = canonicalAttempt(value, 0, MAX_CANONICAL_NODES).mapErr(rejectCanonical)._unsafeUnwrap().image;

  const runtimeEnvelopeValidator = (compiledEnvelopeValidator ??= new Ajv2020({
    allErrors: true,
  }).compile<RuntimeEnvelope>(envelopeSchemaSnapshot));

  if (!runtimeEnvelopeValidator(image)) {
    const errors = runtimeEnvelopeValidator.errors;
    rejectCanonical(errors?.map((error) => error.message).join('; ') ?? 'envelope schema validation failed');
  }

  return image;
}

export { assertDataOnlyJson as validateRuntimeEnvelope };

/** Consumes the envelope revision pair at a mutation boundary. Schema shape
 * alone is insufficient: both revisions must match the authority that is
 * about to perform the operation. */
export function consumeRuntimeEnvelope(value: unknown, binding: RuntimeEnvelopeRevisionBinding): RuntimeEnvelope {
  const envelope = assertDataOnlyJson(value);
  const sourceRevision = binding?.sourceRevision;
  const currentRevision = binding?.currentRevision;
  reject([!isStringValue(sourceRevision), !sourceRevision], 'runtime envelope source revision binding is required');
  reject(
    [!Number.isSafeInteger(currentRevision), currentRevision < 1],
    'runtime envelope current revision binding is invalid',
  );
  reject([envelope.sourceRevision !== sourceRevision], 'runtime envelope source revision is stale');
  reject([envelope.expectedRevision !== currentRevision], 'runtime envelope expected revision is stale');

  return envelope;
}

export const localToolEnvelope = z
  .object({
    tool: z.string().min(1),
    tenant: z.string().min(1),
    project: z.string().min(1),
    input: z.record(z.string(), z.unknown()),
  })
  .strict();

/** A typed ledger has record/resource limits, not the node budget of one ingress message. */
export function coordinationLedgerJson(value: unknown, depth = 0): string {
  return encodedLedger(canonicalJsonImageWithNodeLimit(value, depth, MAX_CANONICAL_BYTES)).payload;
}

function encodedLedger(capture: ReturnType<typeof canonicalJsonImageWithNodeLimit>) {
  const { image, json: payload } = capture;
  const bytes = Buffer.byteLength(payload);
  reject([bytes > MAX_CANONICAL_BYTES], 'coordination ledger byte budget exceeded');
  const result = validateCoordinationLedgerImageV1(image, {});

  if (!result.ok)
    throw new Error('coordination ledger rejected: ' + result.issues.map((issue) => issue.message).join('; '));

  return { payload, bytes, ledger: result.ledger };
}

/** Internal components selected from a validated ledger retain its byte/depth bounds. */
export function coordinationComponentJson(value: unknown, depth = 0): string {
  // Each encoded JSON node consumes at least one byte. The encoded component cap
  // therefore bounds traversal independently of the schema's collection limits.
  const payload = canonicalJsonWithNodeLimit(value, depth, MAX_CANONICAL_BYTES);
  reject([Buffer.byteLength(payload) > MAX_CANONICAL_BYTES], 'coordination ledger byte budget exceeded');

  return payload;
}

export function coordinationLedgerDigest(value: unknown): string {
  return sha256Hex(coordinationLedgerJson(value));
}

/** Order-sensitive comparison of string lists after their domain boundary validation. */
export function sameCoordinationStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export interface CoordinationTicket {
  readonly schema: 'CoordinationTicket/v1';
  readonly ticket_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly integrations_digest: string;
  readonly work_id: string;
  readonly thread_id: string;
  readonly source_revision: string;
  readonly generation: number;
  readonly sequence: number;
  readonly contour_keys: readonly string[];
  readonly exclusive_resources: readonly string[];
  readonly status: 'queued' | 'active' | 'ready_for_handoff' | 'released' | 'read_only' | 'blocked';
  readonly claim_ids: readonly string[];
  readonly expires_at: string | null;
  readonly active_resources: readonly string[];
  readonly blocked_resources: readonly string[];
  readonly created_at: string;
}

export interface CoordinationClaim {
  readonly schema: 'WorkstreamClaim/v1';
  readonly claim_id: string;
  readonly ticket_id: string;
  readonly work_id: string;
  readonly thread_id: string;
  readonly generation: number;
  readonly resources: readonly string[];
  readonly lease_expires_at: string;
  readonly status: 'active' | 'released' | 'recovered';
  readonly created_at: string;
  readonly renewed_at: string;
}

// Ledger history members stay open records: captureCoordinationLedgerV1 and coordinationLedgerJson
// canonicalize input before CoordinationLedger/v1 schema validation, and the semantic view below narrows
// each family for validation reads, so the runtime contract is guarded at the boundary. The declared value
// type is genuinely non-assignable to CanonicalJsonValue and canonicalizing re-breaks consumers
// (readonly-array members in the semantic records and construction literals cannot flow to its mutable
// array branch; four consumer reads narrow through Array.isArray's any[] permissiveness into
// sameCoordinationStrings; DeepMutable/MutableFixture fixture helpers degrade when the value domain
// recurses) - bz141/bz150 adjudication.
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- open ledger history records; canonicalizing re-breaks consumers - bz141/bz150
type CoordinationLedgerHistoryRecord = Readonly<Record<string, unknown>>;

export interface CoordinationLedger {
  readonly schema: 'CoordinationLedger/v1';
  readonly workspace_id: string;
  readonly revision: number;
  readonly open_generation: number;
  readonly next_sequence: number;
  readonly tickets: readonly CoordinationTicket[];
  readonly claims: readonly CoordinationClaim[];
  readonly notices: readonly CoordinationLedgerHistoryRecord[];
  readonly dispositions: readonly CoordinationLedgerHistoryRecord[];
  readonly contours: readonly CoordinationLedgerHistoryRecord[];
  readonly batches: readonly CoordinationLedgerHistoryRecord[];
  readonly rebinds: readonly CoordinationLedgerHistoryRecord[];
  readonly operations: readonly CoordinationLedgerHistoryRecord[];
  readonly retirements: readonly CoordinationLedgerHistoryRecord[];
}

interface CoordinationLedgerValidationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export type CoordinationLedgerValidationResult =
  | { readonly ok: true; readonly ledger: CoordinationLedger; readonly issues: readonly [] }
  | { readonly ok: false; readonly ledger: null; readonly issues: readonly CoordinationLedgerValidationIssue[] };

class CoordinationValidationFailure extends Error {
  constructor(readonly issue: CoordinationLedgerValidationIssue) {
    super(issue.message);
  }
}

// Require the actual end of a segment: `$` also matches before a final Unicode line separator.
const invalidPathSegmentSyntax = /(?:^|^\.[gG][iI][tT]|[. ])(?![\s\S])|\p{Cc}|[<>|"?*]/u;

const reservedPathSegment =
  /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.[\s\S]*)?(?![\s\S])/i;

function invalidPathSegment(segment: string): boolean {
  return invalidPathSegmentSyntax.test(segment) || reservedPathSegment.test(segment);
}

export function safeWorkflowOwnedPath(value: string): boolean {
  if (!isStringValue(value)) return false;

  return ![
    !value,
    !value.isWellFormed(),
    path.isAbsolute(value),
    value.startsWith('~'),
    value.includes('\\'),
    value.includes(':'),
    value.split('/').some(invalidPathSegment),
  ].some(Boolean);
}

export function safeHistoricalWorkflowOwnedPath(value: string): boolean {
  if (!isStringValue(value)) return false;
  const pathProbe = value.replace(/[*?[\]{}]/g, 'x');

  return safeWorkflowOwnedPath(pathProbe);
}

function ledgerFail(code: string, path: string, message: string): never {
  throw new CoordinationValidationFailure({ code, path, message });
}

function ledgerRequire(
  condition: {} | null | undefined,
  code: string,
  path: string,
  message: string,
): asserts condition {
  if (!condition) ledgerFail(code, path, message);
}

function uniqueLedgerValues(values: readonly string[], code: string, path: string, label: string): void {
  ledgerRequire(
    new Set(values).size === values.length,
    code,
    path,
    label + ' contains aliases or duplicate identifiers',
  );
}

function ledgerTimestamp(value: string, path: string): number {
  const parsed = rfc3339TimestampMilliseconds(value);
  ledgerRequire(parsed !== null, 'TIMESTAMP_INVALID', path, 'lease expiry is invalid');

  return parsed;
}

type ClaimLeaseOrderingValue = {
  readonly claim: Pick<CoordinationClaim, 'lease_expires_at'>;
  readonly leaseExpiry: number;
  readonly leaseFraction: number;
};

function compareClaimLeaseExpiry(left: ClaimLeaseOrderingValue, right: ClaimLeaseOrderingValue): number {
  return (
    left.leaseExpiry - right.leaseExpiry ||
    left.leaseFraction - right.leaseFraction ||
    (left.claim.lease_expires_at < right.claim.lease_expires_at
      ? -1
      : Number(left.claim.lease_expires_at > right.claim.lease_expires_at))
  );
}

function resourceKeyOrIssue(resource: string, path: string): string | CoordinationLedgerValidationIssue {
  if (resource.trim() !== resource || /\p{Cc}/u.test(resource))
    return { code: 'RESOURCE_KEY_INVALID', path, message: 'resource key is invalid' };

  if (!resource.startsWith('file:')) return resource;

  if (!safeWorkflowOwnedPath(resource.slice(5)))
    return { code: 'RESOURCE_PATH_UNSAFE', path, message: 'resource file path is unsafe' };

  return resource.toLowerCase();
}

// Compare validated Ledger resources for conflicts only. Grants still require exact membership.
export function coordinationResourceOverlap(resources: readonly string[]) {
  const key = (resource: string) => (resource.startsWith('file:') ? resource.toLowerCase() : resource);
  const keys = new Set(resources.map(key));

  return (candidate: string) => keys.has(key(candidate));
}

function ledgerResourceKey(resource: string, path: string): string {
  const key = resourceKeyOrIssue(resource, path);

  if (!isStringValue(key)) throw new CoordinationValidationFailure(key);

  return key;
}

function ledgerHistoricalResourceKey(resource: string, path: string): string {
  ledgerRequire(
    resource.trim() === resource && !/\p{Cc}/u.test(resource),
    'RESOURCE_KEY_INVALID',
    path,
    'resource key is invalid',
  );

  if (!resource.startsWith('file:')) return resource;
  ledgerRequire(
    safeHistoricalWorkflowOwnedPath(resource.slice(5)),
    'RESOURCE_PATH_UNSAFE',
    path,
    'resource file path is unsafe',
  );

  return resource.toLowerCase();
}

function releaseOperationMatchesTicketIdentity(
  operation: CoordinationReleaseOperationSemanticRecord,
  ticket: CoordinationTicket,
): boolean {
  return (
    operation.work_id === ticket.work_id &&
    operation.thread_id === ticket.thread_id &&
    operation.source_revision === ticket.source_revision
  );
}

function participatesInFifo(ticket: CoordinationTicket): boolean {
  return ticket.status === 'queued' || ticket.status === 'active' || ticket.status === 'ready_for_handoff';
}

function failFifo(index: number): never {
  return ledgerFail(
    'FIFO_VIOLATION',
    `$.tickets.${index}.active_resources`,
    'resource activation violates coordination FIFO',
  );
}

// Keep the valid prefix so a match before a malformed key still wins in wire order.
function ticketResourceRow(ticket: CoordinationTicket, index: number) {
  const keys: string[] = [];

  for (const resource of [...ticket.active_resources, ...ticket.blocked_resources]) {
    const key = resourceKeyOrIssue(resource, `$.tickets.${index}.resources.${keys.length}`);

    if (!isStringValue(key)) return { ticket, keys, issue: key };
    keys.push(key);
  }

  return { ticket, keys, issue: undefined };
}

type TicketResourceRow = ReturnType<typeof ticketResourceRow>;

// Only reached when a lower sequence has a malformed key. Either the first
// active key conflicts before that error, or the FIFO scan reports the error.
function rejectMalformedQueue(rows: readonly TicketResourceRow[], index: number): never {
  const current = rows[index]!;

  for (const { ticket, keys, issue } of rows) {
    if (ticket.sequence >= current.ticket.sequence || !participatesInFifo(ticket)) continue;

    if (keys.includes(current.keys[0]!)) failFifo(index);

    if (issue) ledgerFail(issue.code, '$.tickets', issue.message);
  }

  throw new Error('Missing malformed FIFO ticket');
}

function indexTicketResources(tickets: readonly CoordinationTicket[]) {
  const rows = tickets.map(ticketResourceRow);
  const earliest = new Map<string, number>();
  let firstInvalid = Infinity;

  for (const { ticket, keys, issue } of rows) {
    if (!participatesInFifo(ticket)) continue;

    if (issue) firstInvalid = Math.min(firstInvalid, ticket.sequence);

    for (const key of keys) earliest.set(key, Math.min(earliest.get(key) ?? Infinity, ticket.sequence));
  }

  function checkFifo(index: number): void {
    const { ticket, keys } = rows[index]!;
    const count = ticket.active_resources.length;

    if (count && firstInvalid < ticket.sequence) rejectMalformedQueue(rows, index);

    for (let i = 0; i < count; i++) if ((earliest.get(keys[i]!) ?? Infinity) < ticket.sequence) failFifo(index);
  }

  return { rows, checkFifo };
}

const ledgerRecordLimit = 4096;

function remainingLedgerRecords(ledger: CoordinationLedger | CoordinationLedgerSemanticView): number {
  return (
    ledgerRecordLimit -
    (ledger.tickets.length +
      ledger.claims.length +
      ledger.notices.length +
      ledger.dispositions.length +
      ledger.contours.length +
      ledger.batches.length +
      ledger.rebinds.length +
      ledger.operations.length +
      ledger.retirements.length)
  );
}

function referenceHeadroom(
  ledger: CoordinationLedger | CoordinationLedgerSemanticView,
  reservePromotions: boolean,
): number {
  let remaining = 65_536;

  for (const ticket of ledger.tickets) {
    const resources = ticket.exclusive_resources.length;
    remaining -= ticket.contour_keys.length + resources + ticket.claim_ids.length;

    // Promotion replaces blocked references with active resources and adds one claim and its resources.
    if (reservePromotions && ticket.status === 'queued') remaining -= 2 * resources + 1;
    else remaining -= ticket.active_resources.length + ticket.blocked_resources.length;
  }

  for (const claim of ledger.claims) remaining -= claim.resources.length;

  return remaining;
}

export class LedgerAdmissionRefusal extends Error {}

// Revision-only steps leave every live ticket to release and one final rollover.
export function assertLedgerRevisions(ledger: CoordinationLedger, steps: number) {
  if (!Number.isSafeInteger(steps) || steps < 1) throw new RangeError('invalid Ledger revision count');

  const available = Number.MAX_SAFE_INTEGER - ledger.revision - steps - 1;

  if (available >= ledger.tickets.length) return;

  if (available < 0 || releaseCapacity(ledger).revisions <= steps)
    throw new LedgerAdmissionRefusal('coordination ledger lacks release revision capacity');
}

function releaseCapacity(ledger: CoordinationLedger) {
  let records = remainingLedgerRecords(ledger);
  const empty = records === ledgerRecordLimit;
  let revisions = Number.MAX_SAFE_INTEGER - ledger.revision;

  for (const ticket of ledger.tickets) {
    if (!participatesInFifo(ticket)) continue;

    // Promotion replaces two pending releases with a predecessor release, a claim and a final release.
    records -= ticket.status === 'queued' ? 2 : 1;
    revisions--;
  }

  // Only an empty successor may consume the final counter values. It cannot admit more work.
  const generations = Number.MAX_SAFE_INTEGER - ledger.open_generation;

  if (!empty && revisions < 1) throw new LedgerCapacityError('coordination ledger lacks release revision capacity');

  if (!empty && generations < 1)
    throw new LedgerCapacityError('coordination ledger lacks rollover generation capacity');

  return { records, revisions, exhausted: revisions <= 1 || generations <= 1 };
}

export class LedgerCapacityError extends Error {}

/** Check live writes only. Allow an existing deficit to drain without admitting another owner. */
export function requireLedgerWriteCapacity(
  ledger: CoordinationLedger,
  prior: CoordinationLedger | null = null,
): boolean {
  const { records, exhausted } = releaseCapacity(ledger);
  const references = referenceHeadroom(ledger, true);

  const draining =
    prior && ledger.tickets.length <= prior.tickets.length && ledger.claims.length <= prior.claims.length;

  if (records < 0 && !(draining && records >= releaseCapacity(prior).records))
    throw new LedgerCapacityError('coordination ledger lacks release record capacity');

  if (references < 0 && !(draining && references >= referenceHeadroom(prior, true)))
    throw new LedgerCapacityError('coordination ledger lacks promotion reference capacity');

  return exhausted || Math.min(records, references) <= 0;
}

export function ticketReleaseId(prefix: string, ticketId: string): string {
  const id = prefix + ticketId;

  return id.length <= coordinationLedgerSchemaSnapshot.$defs.text.maxLength
    ? id
    : 'ticket-release-' + canonicalJsonDigest([prefix, ticketId]);
}

// Budget the unshortened suffix. A shorter prefix may still fit when the longest would be hashed.
const suspensionId = 'historical-terminal-synthesis-capture-' + '0'.repeat(40);

// Recovery releases include the entire request digest. Interrupted Source
// retirement requires an active file claim. Unprepared intake does not.
const intakeReleaseId = 'unprepared-release-' + '0'.repeat(64);
const retirementReleaseId = 'interrupted-source-release-' + '0'.repeat(64);

function suspensionOperationId(ticket: CoordinationTicket) {
  if (ticket.status === 'queued') return suspensionId + '-' + ticket.ticket_id;

  return ticket.exclusive_resources.some((resource) => resource.startsWith('file:'))
    ? retirementReleaseId
    : intakeReleaseId;
}

function suspensionBytes(ticket: CoordinationTicket): number {
  const operation = {
    schema: 'CoordinationOperation/v1',
    operation_id: suspensionOperationId(ticket),
    kind: 'release',
    ticket_id: ticket.ticket_id,
    work_id: ticket.work_id,
    thread_id: ticket.thread_id,
    source_revision: ticket.source_revision,
    resources: ticket.exclusive_resources,
    from_ledger_revision: Number.MAX_SAFE_INTEGER - 1,
    to_ledger_revision: Number.MAX_SAFE_INTEGER,
    decided_by: ticket.thread_id,
    decision_pointer: '',
    created_at: '2000-01-01T00:00:00.000Z',
  };

  // Six JSON bytes per pointer unit, a separator and two bytes for active/queued to released.
  // Do not credit array removal. The shared revision is budgeted once for all owners.
  return (
    Buffer.byteLength(coordinationComponentJson(operation)) +
    6 * coordinationLedgerSchemaSnapshot.$defs.text.maxLength +
    3
  );
}

// A heartbeat normalizes wire timestamps to UTC milliseconds. Reserve only growth
// still possible, so repeated renewals spend no additional headroom.
function heartbeatGrowth(timestamp: string): number {
  return Math.max(0, 24 - timestamp.length);
}

function suspensionHeadroom(ledger: CoordinationLedger, bytes: number): number {
  let remaining = MAX_CANONICAL_BYTES - bytes;
  let open = false;

  for (const ticket of ledger.tickets) {
    if (!participatesInFifo(ticket)) continue;
    open = true;
    remaining -= suspensionBytes(ticket);

    if (ticket.expires_at !== null) remaining -= heartbeatGrowth(ticket.expires_at);
  }

  if (open) remaining -= String(Number.MAX_SAFE_INTEGER).length - String(ledger.revision).length;

  for (const claim of ledger.claims) {
    if (claim.status !== 'active') continue;
    // Active to released adds two bytes, even after the final heartbeat.
    remaining -= 2 + heartbeatGrowth(claim.lease_expires_at) + heartbeatGrowth(claim.renewed_at);
  }

  return remaining;
}

// Check the proposed handoff before validating it as a writable Ledger. A full
// segment may only fit the owner's release, even when it predates the drain marker.
export function fitsLedgerHandoff(candidate: CoordinationLedger): boolean {
  try {
    requireLedgerWriteCapacity(candidate);
    const payload = canonicalJsonWithNodeLimit(candidate, 0, MAX_CANONICAL_BYTES);

    return suspensionHeadroom(candidate, Buffer.byteLength(payload)) >= 0;
  } catch (error) {
    if (error instanceof LedgerCapacityError || error instanceof CanonicalByteLimitError) return false;

    throw error;
  }
}

export function coordinationLedgerWrite(next: CoordinationLedger, prior: CoordinationLedger | null) {
  const { ledger, payload, bytes } = encodedLedger(canonicalJsonImageWithNodeLimit(next, 0, MAX_CANONICAL_BYTES));
  const exhausted = requireLedgerWriteCapacity(ledger, prior);
  const available = suspensionHeadroom(ledger, bytes);

  if (available >= 0) return { payload, exhausted: exhausted || available === 0 };

  if (
    prior &&
    ledger.tickets.length <= prior.tickets.length &&
    ledger.claims.length <= prior.claims.length &&
    available >= suspensionHeadroom(prior, Buffer.byteLength(coordinationLedgerJson(prior)))
  )
    return { payload, exhausted: true };

  throw new LedgerCapacityError('coordination ledger lacks release byte capacity');
}

function validateLedgerSemantics(ledger: CoordinationLedgerSemanticView, currentTimeMs: number | null): void {
  ledgerRequire(
    remainingLedgerRecords(ledger) >= 0,
    'AGGREGATE_RECORD_LIMIT',
    '$',
    'coordination ledger aggregate record limit exceeded',
  );
  ledgerRequire(
    referenceHeadroom(ledger, false) >= 0,
    'AGGREGATE_RESOURCE_LIMIT',
    '$',
    'coordination ledger aggregate resource limit exceeded',
  );
  uniqueLedgerValues(
    ledger.tickets.map((ticket) => ticket.ticket_id),
    'TICKET_ID_DUPLICATE',
    '$.tickets',
    'ticket identifiers',
  );
  uniqueLedgerValues(
    ledger.tickets.map((ticket) => String(ticket.sequence)),
    'TICKET_SEQUENCE_DUPLICATE',
    '$.tickets',
    'ticket sequences',
  );
  uniqueLedgerValues(
    ledger.claims.map((claim) => claim.claim_id),
    'CLAIM_ID_DUPLICATE',
    '$.claims',
    'claim identifiers',
  );

  const requireUniqueHistory = (field: string, ids: readonly string[]): void =>
    uniqueLedgerValues(ids, 'HISTORY_ID_DUPLICATE', `$.${field}`, field + ' identifiers');

  requireUniqueHistory(
    'notices',
    ledger.notices.map((entry) => entry.notice_id),
  );
  requireUniqueHistory(
    'dispositions',
    ledger.dispositions.map((entry) => entry.disposition_id),
  );
  requireUniqueHistory(
    'contours',
    ledger.contours.map((entry) => entry.contour_id),
  );
  requireUniqueHistory(
    'batches',
    ledger.batches.map((entry) => entry.batch_id),
  );
  requireUniqueHistory(
    'rebinds',
    ledger.rebinds.map((entry) => entry.rebind_id),
  );
  requireUniqueHistory(
    'operations',
    ledger.operations.map((entry) => entry.operation_id),
  );
  requireUniqueHistory(
    'retirements',
    ledger.retirements.map((entry) => entry.retirement_id),
  );

  type ActiveClaim = ClaimLeaseOrderingValue & {
    readonly claim: CoordinationClaim;
    readonly resourceKeys: readonly string[];
  };

  const ownership = new Map<string, { ids: Set<string>; exclusive: Set<string>; active: ActiveClaim[] }>();

  const tickets = new Map(
    ledger.tickets.map((ticket) => {
      ownership.set(ticket.ticket_id, {
        ids: new Set(ticket.claim_ids),
        exclusive: new Set(ticket.exclusive_resources),
        active: [],
      });

      return [ticket.ticket_id, ticket];
    }),
  );

  const claims = new Map(ledger.claims.map((claim) => [claim.claim_id, claim]));
  ledger.claims.forEach((claim, index) => {
    const ticket = tickets.get(claim.ticket_id);
    ledgerRequire(ticket, 'CLAIM_TICKET_MISSING', `$.claims.${index}.ticket_id`, 'claim ticket is missing');
    const scope = ownership.get(claim.ticket_id)!;
    ledgerRequire(
      ticket.work_id === claim.work_id &&
        claim.generation <= ticket.generation &&
        (claim.status !== 'active' ||
          (claim.generation === ticket.generation && claim.thread_id === ticket.thread_id)) &&
        scope.ids.has(claim.claim_id),
      'CLAIM_AUTHORITY_INVALID',
      `$.claims.${index}`,
      'claim authority binding invalid',
    );

    const resourceKeys = claim.resources.map((resource, resourceIndex) =>
      claim.status === 'active'
        ? ledgerResourceKey(resource, `$.claims.${index}.resources.${resourceIndex}`)
        : ledgerHistoricalResourceKey(resource, `$.claims.${index}.resources.${resourceIndex}`),
    );

    uniqueLedgerValues(resourceKeys, 'CLAIM_RESOURCE_DUPLICATE', `$.claims.${index}.resources`, 'claim resources');

    if (claim.status === 'active') {
      ledgerRequire(
        claim.resources.every((resource) => scope.exclusive.has(resource)),
        'ACTIVE_CLAIM_SCOPE_INVALID',
        `$.claims.${index}.resources`,
        'active claim exceeds ticket resource scope',
      );
    }

    const leaseExpiry = ledgerTimestamp(claim.lease_expires_at, `$.claims.${index}.lease_expires_at`);
    ledgerTimestamp(claim.created_at, `$.claims.${index}.created_at`);
    ledgerTimestamp(claim.renewed_at, `$.claims.${index}.renewed_at`);

    if (claim.status === 'active') {
      scope.active.push({
        claim,
        resourceKeys,
        leaseExpiry,
        // Only compared after epoch milliseconds tie; the complete nine-digit
        // fraction preserves submillisecond order without another substring.
        leaseFraction: Number((/\.(\d+)/u.exec(claim.lease_expires_at)?.[1] ?? '').padEnd(9, '0')),
      });
    }
  });

  const resources = indexTicketResources(ledger.tickets);

  ledger.tickets.forEach((ticket, index) => {
    ledgerTimestamp(ticket.created_at, `$.tickets.${index}.created_at`);
    uniqueLedgerValues(
      ticket.contour_keys.map((resource, resourceIndex) =>
        ledgerHistoricalResourceKey(resource, `$.tickets.${index}.contour_keys.${resourceIndex}`),
      ),
      'TICKET_CONTOUR_DUPLICATE',
      `$.tickets.${index}.contour_keys`,
      'ticket contour keys',
    );
    uniqueLedgerValues(
      ticket.exclusive_resources.map((resource, resourceIndex) =>
        ledgerHistoricalResourceKey(resource, `$.tickets.${index}.exclusive_resources.${resourceIndex}`),
      ),
      'TICKET_RESOURCE_DUPLICATE',
      `$.tickets.${index}.exclusive_resources`,
      'ticket exclusive resources',
    );

    const { keys: ticketResourceKeys, issue } = resources.rows[index]!;

    if (issue) throw new CoordinationValidationFailure(issue);

    uniqueLedgerValues(
      ticketResourceKeys,
      'TICKET_ACTIVE_RESOURCE_DUPLICATE',
      `$.tickets.${index}`,
      'ticket resources',
    );
    ledgerRequire(
      ticket.sequence < ledger.next_sequence,
      'TICKET_SEQUENCE_INVALID',
      `$.tickets.${index}.sequence`,
      'ticket sequence is outside ledger order',
    );
    const { active: activeClaims, exclusive } = ownership.get(ticket.ticket_id)!;
    ledgerRequire(
      ticket.active_resources.every((resource) => exclusive.has(resource)) &&
        ticket.blocked_resources.every((resource) => exclusive.has(resource)),
      'TICKET_RESOURCE_SCOPE_INVALID',
      `$.tickets.${index}`,
      'ticket resources exceed exclusive scope',
    );
    ledgerRequire(
      ticket.claim_ids.every((claimId) => claims.has(claimId)),
      'TICKET_CLAIM_MISSING',
      `$.tickets.${index}.claim_ids`,
      'ticket references a missing claim',
    );
    ledgerRequire(
      ticket.claim_ids.every((claimId) => claims.get(claimId)?.ticket_id === ticket.ticket_id),
      'TICKET_CLAIM_BINDING_INVALID',
      `$.tickets.${index}.claim_ids`,
      'ticket references a claim owned by another ticket',
    );
    uniqueLedgerValues(
      activeClaims.flatMap((row) => row.resourceKeys),
      'ACTIVE_CLAIM_RESOURCE_DUPLICATE',
      `$.tickets.${index}.active_resources`,
      'active claim ownership',
    );
    const projected = activeClaims.flatMap((row) => row.claim.resources).sort();
    ledgerRequire(
      sameCoordinationStrings(projected, [...ticket.active_resources].sort()),
      'ACTIVE_RESOURCE_PROJECTION_INVALID',
      `$.tickets.${index}.active_resources`,
      'ticket active resource projection differs from claims',
    );
    const expiry = activeClaims.toSorted(compareClaimLeaseExpiry)[0]?.claim.lease_expires_at ?? null;
    ledgerRequire(
      ticket.expires_at === expiry,
      'TICKET_EXPIRY_PROJECTION_INVALID',
      `$.tickets.${index}.expires_at`,
      'ticket effective lease differs from claims',
    );
    ledgerRequire(
      ['queued', 'active', 'ready_for_handoff'].includes(ticket.status) || ticket.active_resources.length === 0,
      'INACTIVE_TICKET_OWNS_RESOURCE',
      `$.tickets.${index}.active_resources`,
      'inactive ticket cannot own resources',
    );
    ledgerRequire(
      !['released', 'read_only'].includes(ticket.status) || ticket.blocked_resources.length === 0,
      'CLOSED_TICKET_BLOCKED',
      `$.tickets.${index}.blocked_resources`,
      'closed ticket cannot request resources',
    );

    if (ticket.status === 'ready_for_handoff') {
      ledgerRequire(
        sameCoordinationStrings([...ticket.active_resources].sort(), [...ticket.exclusive_resources].sort()),
        'READY_OWNERSHIP_INCOMPLETE',
        `$.tickets.${index}`,
        'ready ticket requires complete current ownership',
      );

      if (currentTimeMs !== null)
        ledgerRequire(
          activeClaims.every((row) => row.leaseExpiry > currentTimeMs),
          'READY_LEASE_EXPIRED',
          `$.tickets.${index}`,
          'ready ticket requires complete current ownership',
        );
    }

    resources.checkFifo(index);
  });

  const notices = new Map(ledger.notices.map((entry) => [String(entry.notice_id), entry]));
  ledger.notices.forEach((notice, index) => {
    ledgerRequire(
      tickets.has(String(notice.owner_ticket_id)) && tickets.has(String(notice.contender_ticket_id)),
      'NOTICE_TICKET_MISSING',
      `$.notices.${index}`,
      'notice ticket is missing',
    );
    const resources = notice.resources;
    uniqueLedgerValues(
      resources.map((resource, resourceIndex) =>
        ledgerResourceKey(resource, `$.notices.${index}.resources.${resourceIndex}`),
      ),
      'NOTICE_RESOURCE_DUPLICATE',
      `$.notices.${index}.resources`,
      'notice resources',
    );
    uniqueLedgerValues(
      notice.acknowledgements.map((entry) => String(entry.actor)),
      'NOTICE_ACKNOWLEDGEMENT_DUPLICATE',
      `$.notices.${index}.acknowledgements`,
      'notice acknowledgement actors',
    );

    if (notice.status === 'acknowledged')
      ledgerRequire(
        notice.acknowledgements.length > 0,
        'NOTICE_ACKNOWLEDGEMENT_MISSING',
        `$.notices.${index}.acknowledgements`,
        'acknowledged notice requires an acknowledgement',
      );

    if (notice.status === 'resolved')
      ledgerRequire(
        ledger.dispositions.some((entry) => entry.subject_kind === 'notice' && entry.subject_id === notice.notice_id),
        'NOTICE_DISPOSITION_MISSING',
        `$.notices.${index}`,
        'resolved notice requires a disposition',
      );
  });
  ledger.dispositions.forEach((disposition, index) => {
    const kind = String(disposition.subject_kind);
    const id = String(disposition.subject_id);
    ledgerRequire(
      (kind === 'notice' && notices.has(id)) || (kind === 'claim' && claims.has(id)),
      'DISPOSITION_SUBJECT_MISSING',
      `$.dispositions.${index}`,
      'disposition subject is missing',
    );
  });

  const contours = new Map(ledger.contours.map((entry) => [String(entry.contour_id), entry]));
  ledger.contours.forEach((contour, index) => {
    const contourTickets = contour.ticket_ids.map((id) => tickets.get(id));
    const foundContourTickets = contourTickets.filter((ticket) => ticket !== undefined);
    ledgerRequire(
      foundContourTickets.length === contourTickets.length,
      'CONTOUR_TICKET_MISSING',
      `$.contours.${index}`,
      'contour ticket is missing',
    );
    ledgerRequire(
      foundContourTickets.every((ticket) => ticket.generation === contour.generation) &&
        canonicalJsonDigest(contour.work_ids) ===
          canonicalJsonDigest(foundContourTickets.map((ticket) => ticket.work_id)),
      'CONTOUR_TICKET_BINDING_INVALID',
      `$.contours.${index}`,
      'contour ticket binding invalid',
    );

    const identity = {
      schema: contour.schema,
      contour_id: contour.contour_id,
      generation: contour.generation,
      work_ids: contour.work_ids,
      ticket_ids: contour.ticket_ids,
      frozen: contour.frozen,
      created_at: contour.created_at,
    };

    ledgerRequire(
      contour.contour_digest === canonicalJsonDigest(identity),
      'CONTOUR_DIGEST_INVALID',
      `$.contours.${index}.contour_digest`,
      'contour digest binding invalid',
    );
  });
  ledger.batches.forEach((batch, index) => {
    const contour = contours.get(String(batch.contour_id));
    ledgerRequire(
      contour &&
        batch.generation === contour.generation &&
        canonicalJsonDigest(batch.work_ids) === canonicalJsonDigest(contour.work_ids),
      'BATCH_CONTOUR_BINDING_INVALID',
      `$.batches.${index}`,
      'release batch contour binding invalid',
    );
    uniqueLedgerValues(
      batch.operations.map((entry) => String(entry.order)),
      'BATCH_OPERATION_ORDER_DUPLICATE',
      `$.batches.${index}.operations`,
      'release batch operation orders',
    );

    for (const [operationIndex, operation] of batch.operations.entries())
      ledgerRequire(
        safeWorkflowOwnedPath(String(operation.source)),
        'BATCH_SOURCE_PATH_UNSAFE',
        `$.batches.${index}.operations.${operationIndex}.source`,
        'release batch source path is unsafe',
      );

    for (const [excludedIndex, excludedPath] of batch.do_not_deploy.entries())
      ledgerRequire(
        safeWorkflowOwnedPath(excludedPath),
        'BATCH_EXCLUDED_PATH_UNSAFE',
        `$.batches.${index}.do_not_deploy.${excludedIndex}`,
        'release batch excluded path is unsafe',
      );
    uniqueLedgerValues(
      batch.post_deployment_checks.map((entry) => String(entry.id)),
      'POST_DEPLOYMENT_CHECK_DUPLICATE',
      `$.batches.${index}.post_deployment_checks`,
      'post-deployment check identifiers',
    );

    if (batch.status !== 'ready_for_user_testing') {
      const contourTickets = contour.ticket_ids.map((id) => tickets.get(id));
      const foundContourTickets = contourTickets.filter((ticket) => ticket !== undefined);
      ledgerRequire(
        foundContourTickets.length === contourTickets.length,
        'CONTOUR_TICKET_MISSING',
        `$.batches.${index}`,
        'contour ticket is missing',
      );

      if (batch.status === 'accepted')
        ledgerRequire(
          foundContourTickets.every((ticket) => ticket.status === 'released'),
          'ACCEPTED_BATCH_NOT_RELEASED',
          `$.batches.${index}`,
          'accepted release batch must atomically release contour tickets',
        );
      else
        ledgerRequire(
          foundContourTickets.every((ticket) => ticket.status === 'queued'),
          'RETURNED_BATCH_NOT_QUEUED',
          `$.batches.${index}`,
          'returned release batch must atomically queue contour tickets',
        );
    }
  });
  ledger.operations.forEach((operation, index) => {
    ledgerRequire(
      operation.to_ledger_revision === Number(operation.from_ledger_revision) + 1 &&
        Number(operation.to_ledger_revision) <= ledger.revision,
      'OPERATION_REVISION_INVALID',
      `$.operations.${index}`,
      'coordination operation revision binding invalid',
    );

    if (operation.kind === 'release') {
      const ticket = tickets.get(String(operation.ticket_id));
      ledgerRequire(
        ticket,
        'RELEASE_TICKET_MISSING',
        `$.operations.${index}.ticket_id`,
        'release operation ticket is missing',
      );
      ledgerRequire(
        releaseOperationMatchesTicketIdentity(operation, ticket),
        'RELEASE_TICKET_BINDING_INVALID',
        `$.operations.${index}`,
        'release operation identity differs from its ticket',
      );
      const resources = operation.resources;
      ledgerRequire(
        resources.length > 0,
        'RELEASE_RESOURCE_EMPTY',
        `$.operations.${index}.resources`,
        'release operation requires resources',
      );
      resources.forEach((resource, resourceIndex) =>
        ledgerHistoricalResourceKey(resource, `$.operations.${index}.resources.${resourceIndex}`),
      );
    } else {
      const contour = contours.get(String(operation.contour_id));
      ledgerRequire(
        contour?.contour_digest === operation.contour_digest,
        'ASSURANCE_CONTOUR_BINDING_INVALID',
        `$.operations.${index}`,
        'assurance operation contour binding invalid',
      );
    }
  });
  ledger.batches.forEach((batch, index) =>
    ledgerRequire(
      ledger.operations.some(
        (operation) => operation.kind === 'contour_assurance' && operation.contour_id === batch.contour_id,
      ),
      'BATCH_ASSURANCE_MISSING',
      `$.batches.${index}`,
      'release batch requires contour assurance',
    ),
  );
  ledger.retirements.forEach((retirement, index) => {
    const target = tickets.get(String(retirement.ticket_id));
    const superseding = tickets.get(String(retirement.superseding_ticket_id));
    ledgerRequire(
      target && superseding,
      'RETIREMENT_TICKET_MISSING',
      `$.retirements.${index}`,
      'retirement ticket is missing',
    );
    ledgerRequire(
      Number(retirement.to_ledger_revision) === Number(retirement.from_ledger_revision) + 1 &&
        Number(retirement.to_ledger_revision) <= ledger.revision &&
        Number(retirement.to_revision) === Number(retirement.from_revision) + 1,
      'RETIREMENT_REVISION_INVALID',
      `$.retirements.${index}`,
      'retirement revision binding invalid',
    );
    retirement.resources.forEach((resource, resourceIndex) =>
      ledgerHistoricalResourceKey(resource, `$.retirements.${index}.resources.${resourceIndex}`),
    );
  });
  ledger.rebinds.forEach((rebind, index) => {
    const retiredClaimIds = rebind.retired_claim_ids;
    ledgerRequire(
      tickets.has(String(rebind.ticket_id)),
      'REBIND_TICKET_MISSING',
      `$.rebinds.${index}`,
      'coordination rebind ticket is missing',
    );
    const resources = rebind.resources;
    const claimedResources = rebind.claimed_resources ?? [];
    ledgerRequire(
      claimedResources.every((resource) => resources.includes(resource)) &&
        retiredClaimIds.every((id) => {
          const claim = claims.get(id);

          return Boolean(claim && claim.status !== 'active');
        }) &&
        Number(rebind.to_ledger_revision) === Number(rebind.from_ledger_revision) + 1 &&
        Number(rebind.to_ledger_revision) <= ledger.revision,
      'REBIND_REFERENCE_INVALID',
      `$.rebinds.${index}`,
      'coordination rebind binding invalid',
    );
    resources.forEach((resource, resourceIndex) =>
      ledgerHistoricalResourceKey(resource, `$.rebinds.${index}.resources.${resourceIndex}`),
    );
  });
}

function validateCoordinationLedgerImageV1(
  value: unknown,
  options: { readonly currentTimeMs?: number | null },
): CoordinationLedgerValidationResult {
  const validator = (ledgerValidator ??= new Ajv2020({
    allErrors: true,
    messages: true,
  }).compile<CoordinationLedgerSemanticView>(coordinationLedgerSchemaSnapshot));

  if (!validator(value))
    return {
      ok: false,
      ledger: null,
      // Synchronous Ajv failure supplies errors; messages are enabled above.
      issues: (validator.errors ?? []).map((error) => ({
        code: 'SCHEMA_INVALID',
        path: '$' + error.instancePath.replaceAll('/', '.'),
        message: 'ledger record must match current CoordinationLedger/v1: ' + String(error.message),
      })),
    };

  try {
    validateLedgerSemantics(value, options.currentTimeMs ?? null);

    return { ok: true, ledger: value, issues: [] };
  } catch (error) {
    if (error instanceof CoordinationValidationFailure) return { ok: false, ledger: null, issues: [error.issue] };
    throw error;
  }
}

/** Validate one owned descriptor image; later caller mutation cannot change
 * what schema and semantic checks observed. History keeps immutable bindings;
 * host lease freshness is checked only when currentTimeMs is supplied. */
function captureCoordinationLedgerV1(
  value: unknown,
  options: { readonly currentTimeMs?: number | null } = {},
): CoordinationLedgerValidationResult {
  const captured = canonicalAttempt(value, 0, MAX_CANONICAL_BYTES);

  if (captured.isErr() || Buffer.byteLength(captured.value.json) > MAX_CANONICAL_BYTES)
    return {
      ok: false,
      ledger: null,
      issues: [
        {
          code: 'SCHEMA_INVALID',
          path: '$',
          message: 'ledger record must match current CoordinationLedger/v1: canonical JSON input is invalid',
        },
      ],
    };

  return validateCoordinationLedgerImageV1(captured.value.image, options);
}

export { captureCoordinationLedgerV1 as validateCoordinationLedgerV1 };
