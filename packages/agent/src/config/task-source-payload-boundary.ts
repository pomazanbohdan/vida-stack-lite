// oxlint-disable-next-line import/no-cycle -- HostStateError is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError } from '../orchestration/mastra-session-ledger.js';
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
