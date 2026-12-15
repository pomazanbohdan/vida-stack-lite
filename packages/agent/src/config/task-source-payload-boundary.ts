// oxlint-disable-next-line import/no-cycle -- HostStateError is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError } from '../orchestration/mastra-session-ledger.js';
import { canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
import { isRecord } from '../contracts/forward-controller-values.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import operationPayloadSchema from '../../schemas/task-source-operation-payload.v1.schema.json' with { type: 'json' };

/**
 * Typed boundary for the persisted task source operation/action rows decoded
 * by host-state.ts (anti-slop campaign B-E18b, the task-source domain slice
 * of the B-E18 payload-seam inventory).
 *
 * Extraction record (B-E18 inventory evidence, decoder windows read only):
 *
 * - Legacy assert #1 `assertTaskSourceActionRow` and assert #2
 *   `assertTaskSourceOperationRow` are raw typeof column guards over the
 *   decoded row, each throwing the single HostStateError message recorded
 *   below (host-state.ts's local requireState, which the legacy guards
 *   called). They
 *   run after `decodeHostOwnedSqlPayloadRow` (projection plus
 *   payload decode) and before any payload read: columns-before-payload is
 *   the invariant this boundary preserves.
 * - The operation payload shape is owned by
 *   `schemas/task-source-operation-payload.v1.schema.json`; the action
 *   payload shape is owned by
 *   `schemas/task-source-action-payload.v1.schema.json`. Both mirror the
 *   `validateTaskSourceActionPair` guard set field for field with the
 *   divergences flagged in their descriptions (owner validators keep their
 *   deep shapes: `validateTaskSourceBindingRequest`,
 *   `validateTaskSourceBindingExchange`; digest and cross-column bindings
 *   are not JSON-Schema-expressible).
 *
 * Per-consumer order analysis (B-E7 lesson: tier parsers after legacy
 * validation, or errors mapped to legacy messages in legacy order):
 *
 * - Action rows: eager payload-shape enforcement is order-UNSAFE at every
 *   consumer. The first action-payload read today is inside
 *   `validateTaskSourceActionPair`, which runs its operation-side checks
 *   (and, at some consumers, the operation column guard and null checks)
 *   first; enforcing the action shape at decode time would surface
 *   `diagnostics.action` ahead of those messages for doubly defective rows.
 *   The action column guard below is therefore verbatim, and the action
 *   payload schema has no runtime consumer in this lane; the pair validator
 *   remains its enforcement owner until a follow-on lane wires a
 *   order-safe position.
 * - Operation rows at the pair consumers (readTaskSourceActionResult,
 *   readAction, the report path): the pair validator's operation-side block
 *   is the next statement after the column guard with only a null-presence
 *   check between, so eager shape enforcement mapped to
 *   `diagnostics.preparation` is order- and message-safe
 *   (`assertTaskSourceOperationPayloadForPair`).
 * - Operation rows at readTaskSourceOperations: its own flow checks payload
 *   objecthood with 'task source operation payload invalid' and then
 *   `validateTaskSourceBindingRequest` without a key-set gate, so the full
 *   shape is NOT order-safe there; only the verbatim column guard is
 *   migrated for that consumer.
 *
 * B-E18f extension (Seam B operation-side raw sites, rows 6, 7 and 10 of the
 * B-E18 inventory): the three remaining decoded-operation gates in
 * host-state.ts validated the prepared task source binding operation record
 * with raw inline keyset conjunctions. All three sites are task-source
 * operation domain (the agent_host_task_source_binding_operation table and
 * the TaskSourceBindingOperation/v1 payload), so they extend this module
 * rather than the repair-family boundary; no site is repair-owned. Each
 * conjunction is mirrored verbatim - same conditions, same left-to-right
 * order, same single message - so short-circuit evaluation and any
 * canonicalJsonDigest throw timing stay identical; digests computed against
 * caller inputs are evaluated inside the boundary at their legacy
 * conjunction position rather than precomputed at the call site. The exact
 * key set is identical at all three legacy sites and is mirrored once below.
 * No JSON schema is introduced: the column, digest and sameJson comparisons
 * are not schema-expressible and eager schema enforcement would risk message
 * drift (the same order-safety conclusion as the pair-consumer analysis
 * above). Per-site extraction records are on each function.
 */

/**
 * Structural mirror of the private `TaskSourceActionRow` type in
 * host-state.ts: the row fields assert #1 narrows after the projection and
 * payload decode. Identical fields; the boundary cannot import the private
 * host-state type without a cycle.
 */
export interface TaskSourceActionRow {
  readonly operation_id: string;
  readonly request_id: string;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
  readonly value: unknown;
}

/**
 * Structural mirror of the private `TaskSourceOperationRow` type in
 * host-state.ts: the row fields assert #2 narrows after the projection and
 * payload decode. Identical fields; see above for the cycle note.
 */
export interface TaskSourceOperationRow {
  readonly operation_id: string;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
  readonly request_id: string;
  readonly request_digest: string;
  readonly value: unknown;
}

/** Field-shape mirror of `schemas/task-source-operation-payload.v1.schema.json`. */
interface TaskSourceOperationPayload {
  readonly schema: 'TaskSourceBindingOperation/v1';
  readonly operation_id: string;
  readonly request_id: string;
  readonly request_digest: string;
  readonly request: object;
  readonly authority: object;
  readonly status: 'prepared';
  readonly revision: number;
  readonly created_at: string;
}

/**
 * Verbatim column guard for one decoded action row (legacy assert #1):
 * the same conditions in the same order, the same single message, thrown as
 * the same HostStateError the legacy local requireState threw. Payload shape is deliberately not enforced here;
 * see the module order analysis above.
 */
export function assertTaskSourceActionRow(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- decoded row arrives unparsed at this boundary; the guard mirrors the verbatim host-state column checks (B-E18b byte-exact scope).
  value: Record<string, unknown> & { readonly value: unknown },
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- narrowing target mirrors the verbatim host-state column-checked row fields (B-E18b byte-exact scope).
): asserts value is Record<string, unknown> & TaskSourceActionRow {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim column guard migrated byte-exact from host-state assert #1 (B-E18b): the same typeof conditions in the same order, one message.
  requireTaskSourceRowIntegrity(
    typeof value.operation_id === 'string' &&
      typeof value.request_id === 'string' &&
      typeof value.revision === 'number' &&
      Number.isSafeInteger(value.revision) &&
      typeof value.payload === 'string' &&
      typeof value.digest === 'string',
    'task source action row integrity differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Verbatim column guard for one decoded operation row (legacy assert #2):
 * the same conditions in the same order, the same single message, thrown as
 * the same HostStateError the legacy local requireState threw.
 */
export function assertTaskSourceOperationRow(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- decoded row arrives unparsed at this boundary; the guard mirrors the verbatim host-state column checks (B-E18b byte-exact scope).
  value: Record<string, unknown> & { readonly value: unknown },
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- narrowing target mirrors the verbatim host-state column-checked row fields (B-E18b byte-exact scope).
): asserts value is Record<string, unknown> & TaskSourceOperationRow {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim column guard migrated byte-exact from host-state assert #2 (B-E18b): the same typeof conditions in the same order, one message.
  requireTaskSourceRowIntegrity(
    typeof value.operation_id === 'string' &&
      typeof value.revision === 'number' &&
      Number.isSafeInteger(value.revision) &&
      typeof value.payload === 'string' &&
      typeof value.digest === 'string' &&
      typeof value.request_id === 'string' &&
      typeof value.request_digest === 'string',
    'task source operation row integrity differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Exact key set of a prepared task source binding operation record. The
 * comma-joined sorted literal is identical at all three legacy B-E18f sites
 * (rows 6, 7 and 10): each compared Object.keys(operation).sort().join(',')
 * against this exact string.
 */
const TASK_SOURCE_OPERATION_EXACT_KEY_SET =
  'authority,created_at,operation_id,request,request_digest,request_id,revision,schema,status';

/** Verbatim mirror of host-state's local sameJson at its default encode. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of host-state's local sameJson default-encode comparison: both sides arrive unparsed at the boundary; the conjunction positions and evaluation order bind the comparison itself (B-E18f byte-exact scope).
function sameTaskSourceJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

/**
 * Seam B row 6 (readRecord closure inside prepareTaskSourceBindingOperation,
 * ~:10743 pre-B-E18f): the legacy gate pair migrated verbatim - the isRecord
 * objectness gate (host-state's isObjectRecord) and the conjunction, both
 * under the single message 'task source operation record integrity differs',
 * the same conditions in the same order. The caller keeps the decoded-row
 * projection and payload decode before this assert and the narrowed record
 * after it, exactly where the legacy requireState pair returned. The
 * asserts target restores the Record<string, unknown> narrowing the caller
 * needs; no caller-visible field narrowing (created_at) was depended on
 * after the legacy pair.
 */
export function assertTaskSourceOperationRecordForPreparation(
  value: unknown,
  expected: {
    readonly operationId: string;
    readonly revision: unknown;
    readonly requestId: unknown;
    readonly requestDigest: unknown;
    readonly digest: unknown;
  },
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- narrowing target mirrors the record the legacy objectness gate produced at the caller (B-E18f byte-exact scope).
): asserts value is Record<string, unknown> {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim gate pair migrated byte-exact from host-state readRecord (B-E18f): the same conditions in the same order, one message per gate group.
  if (!isRecord(value)) throw new HostStateError('task source operation record integrity differs');
  const operation = value;
  requireTaskSourceRowIntegrity(
    Object.keys(operation).sort().join(',') === TASK_SOURCE_OPERATION_EXACT_KEY_SET &&
      operation.schema === 'TaskSourceBindingOperation/v1' &&
      operation.status === 'prepared' &&
      typeof operation.created_at === 'string' &&
      Number.isFinite(Date.parse(operation.created_at)) &&
      operation.revision === expected.revision &&
      operation.operation_id === expected.operationId &&
      operation.request_id === expected.requestId &&
      operation.request_digest === expected.requestDigest &&
      canonicalJsonDigest(operation) === expected.digest,
    'task source operation record integrity differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Seam B row 7 (inspectTaskSourceBindingOperation, ~:11053 pre-B-E18f): the
 * legacy gate pair migrated verbatim under the single message 'task source
 * inspection request or current authority differs' - the same prefix as row
 * 6 (key set, schema literal, status, created_at string and finite-date
 * checks, then the decoded-row column comparisons) plus three tail
 * comparisons in legacy order: operation.request_digest against
 * canonicalJsonDigest(request), sameJson against the validated request and
 * sameJson against the verified authority. Digest and sameJson arguments are
 * evaluated at their legacy conjunction positions.
 */
export function assertTaskSourceOperationRecordForInspection(
  value: unknown,
  expected: {
    readonly operationId: string;
    readonly revision: unknown;
    readonly requestId: unknown;
    readonly requestDigest: unknown;
    readonly digest: unknown;
    readonly request: unknown;
    readonly authority: unknown;
  },
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- narrowing target mirrors the record the legacy objectness gate produced at the caller (B-E18f byte-exact scope).
): asserts value is Record<string, unknown> {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim gate pair migrated byte-exact from host-state inspectTaskSourceBindingOperation (B-E18f): the same conditions in the same order, one message per gate group.
  if (!isRecord(value)) throw new HostStateError('task source inspection request or current authority differs');
  const operation = value;
  requireTaskSourceRowIntegrity(
    Object.keys(operation).sort().join(',') === TASK_SOURCE_OPERATION_EXACT_KEY_SET &&
      operation.schema === 'TaskSourceBindingOperation/v1' &&
      operation.status === 'prepared' &&
      typeof operation.created_at === 'string' &&
      Number.isFinite(Date.parse(operation.created_at)) &&
      operation.revision === expected.revision &&
      operation.operation_id === expected.operationId &&
      operation.request_id === expected.requestId &&
      operation.request_digest === expected.requestDigest &&
      canonicalJsonDigest(operation) === expected.digest &&
      operation.request_digest === canonicalJsonDigest(expected.request) &&
      sameTaskSourceJson(operation.request, expected.request) &&
      sameTaskSourceJson(operation.authority, expected.authority),
    'task source inspection request or current authority differs',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Seam B row 10 columns-first guard (issueTaskSourceBindingOperation
 * prepared transaction, ~:11839 pre-B-E18f): the legacy raw typeof column
 * gate over the nullable decoded row, verbatim under 'task source prepared
 * operation is stale or changed' - the same typeof conditions in the same
 * order. The caller keeps it inside its `if (rowValue)` null branch at the
 * original position, before the null check and the record gate.
 */
export function assertTaskSourcePreparedOperationRowColumns(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry (B-E18f): the decoded row arrives unparsed; this guard is the column check itself (B-E18f byte-exact scope).
  row: Record<string, unknown>,
): void {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim column guard migrated byte-exact from host-state issue path (B-E18f): the same typeof conditions in the same order, one message.
  requireTaskSourceRowIntegrity(
    typeof row.revision === 'number' &&
      typeof row.digest === 'string' &&
      typeof row.request_id === 'string' &&
      typeof row.request_digest === 'string' &&
      typeof row.payload === 'string',
    'task source prepared operation is stale or changed',
  );
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Seam B row 10 record gate (issueTaskSourceBindingOperation prepared
 * transaction, ~:11852 pre-B-E18f): the legacy gate pair migrated verbatim
 * under the single message 'task source prepared operation is stale or
 * changed' - the objectness gate and a conjunction whose prefix drops the
 * created_at checks (the issue path never tested created_at) and whose tail
 * compares row.request_digest against canonicalJsonDigest(request) and
 * sameJson against the validated request, in legacy operand order.
 */
export function assertTaskSourceOperationRecordForIssue(
  value: unknown,
  expected: {
    readonly operationId: string;
    readonly revision: unknown;
    readonly requestId: unknown;
    readonly requestDigest: unknown;
    readonly digest: unknown;
    readonly request: unknown;
  },
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- narrowing target mirrors the record the legacy objectness gate produced at the caller (B-E18f byte-exact scope).
): asserts value is Record<string, unknown> {
  if (!isRecord(value)) throw new HostStateError('task source prepared operation is stale or changed');
  const operation = value;
  requireTaskSourceRowIntegrity(
    Object.keys(operation).sort().join(',') === TASK_SOURCE_OPERATION_EXACT_KEY_SET &&
      operation.schema === 'TaskSourceBindingOperation/v1' &&
      operation.status === 'prepared' &&
      operation.revision === expected.revision &&
      operation.operation_id === expected.operationId &&
      operation.request_id === expected.requestId &&
      operation.request_digest === expected.requestDigest &&
      canonicalJsonDigest(operation) === expected.digest &&
      expected.requestDigest === canonicalJsonDigest(expected.request) &&
      sameTaskSourceJson(operation.request, expected.request),
    'task source prepared operation is stale or changed',
  );
}

/**
 * Seam B row 10 trailing post-validation re-check, first gate (issueTaskSourceBindingOperation
 * prepared transaction return, ~:11893 pre-B-E18g): the left operand of the legacy
 * requireState conjunction 'typeof rowRevision === number && typeof rowDigest ===
 * string', verbatim under the single message 'task source prepared operation is
 * stale or changed'. The digest gate follows beside it in legacy operand order; the
 * caller's two asserts forms preserve the narrowing the legacy pair performed for the
 * transaction return exactly.
 */
export function assertTaskSourcePreparedOperationRowRevision(rowRevision: unknown): asserts rowRevision is number {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim trailing re-check migrated byte-exact from host-state issue path (B-E18g): the same typeof condition in the same order, one message.
  if (typeof rowRevision !== 'number') throw new HostStateError('task source prepared operation is stale or changed');
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Seam B row 10 trailing post-validation re-check, second gate (same legacy gate as
 * the revision gate above): the right operand of the legacy requireState conjunction,
 * evaluated after the revision gate exactly as the legacy && did, under the same
 * single message 'task source prepared operation is stale or changed'.
 */
export function assertTaskSourcePreparedOperationRowDigest(rowDigest: unknown): asserts rowDigest is string {
  // oxlint-disable anti-slop/no-runtime-typeof -- verbatim trailing re-check migrated byte-exact from host-state issue path (B-E18g): the same typeof condition in the same order, one message.
  if (typeof rowDigest !== 'string') throw new HostStateError('task source prepared operation is stale or changed');
  // oxlint-enable anti-slop/no-runtime-typeof
}

/**
 * Operation column guard plus eager owner-shape enforcement for the pair
 * consumers, mapped to the legacy preparation message in legacy order
 * (columns first, then payload shape). `preparationMessage` is the caller's
 * `validateTaskSourceActionPair` diagnostics.preparation value, so every
 * mapped rejection carries the exact message the pair validator would have
 * thrown for the same defective row at the next statement.
 */
export function assertTaskSourceOperationPayloadForPair(
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- decoded row arrives unparsed at this boundary; the guard mirrors the verbatim host-state column checks (B-E18b byte-exact scope).
  value: Record<string, unknown> & { readonly value: unknown },
  preparationMessage: string,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- narrowing target mirrors the verbatim host-state column-checked row fields (B-E18b byte-exact scope).
): asserts value is Record<string, unknown> & TaskSourceOperationRow {
  assertTaskSourceOperationRow(value);

  const validate = compileOperationPayloadValidator();

  if (!validate(value.value))
    throw new HostStateError(operationPayloadRejectionMessage(validate.errors ?? [], preparationMessage));
}

function requireTaskSourceRowIntegrity(condition: boolean, message: string): void {
  if (!condition) throw new HostStateError(message);
}

const capturedOperationPayloadSchema = structuredClone(operationPayloadSchema);
let operationPayloadValidator: ValidateFunction<TaskSourceOperationPayload> | undefined;

function compileOperationPayloadValidator(): ValidateFunction<TaskSourceOperationPayload> {
  operationPayloadValidator ??= new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  }).compile<TaskSourceOperationPayload>(
    /** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (capturedOperationPayloadSchema),
  );

  return operationPayloadValidator;
}

interface OperationPayloadRejectionCheck {
  readonly resolves: (preparationMessage: string) => string;
  readonly matches: (error: ErrorObject) => boolean;
}

/**
 * The legacy pair-validator preparation block checked the operation payload
 * in this order and threw one message per block (`preparationMessage`), then
 * the request owner validator threw its own message; the mapping below
 * reproduces that order over the compiled validator's error list, so
 * rejection is observable-identical (B-E3 intake-check pattern).
 */
const OPERATION_PAYLOAD_REJECTION_CHECKS: readonly OperationPayloadRejectionCheck[] = Object.freeze([
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '' && error.keyword === 'type',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '' && error.keyword === 'required',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '' && error.keyword === 'additionalProperties',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '/schema',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '/status',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '/created_at',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '/operation_id',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '/request_id',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '/request_digest',
  },
  {
    resolves: (preparationMessage) => preparationMessage,
    matches: (error) => error.instancePath === '/revision',
  },
  {
    resolves: () => 'task source request must be an object',
    matches: (error) => error.instancePath === '/request' && error.keyword === 'type',
  },
]);

function operationPayloadRejectionMessage(errors: readonly ErrorObject[], preparationMessage: string): string {
  for (const check of OPERATION_PAYLOAD_REJECTION_CHECKS)
    if (errors.some(check.matches)) return check.resolves(preparationMessage);

  // Unreachable while the schema mirrors the pair-validator guard set field
  // for field; kept fail-closed so a future schema divergence still rejects
  // with structured detail instead of a borrowed legacy message.
  return (
    'task source operation payload does not match its strict schema: ' +
    errors.map((error) => error.instancePath + ' ' + (error.message ?? '')).join('; ')
  );
}
