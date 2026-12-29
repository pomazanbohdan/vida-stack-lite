import path from 'node:path';
import z from 'zod';
import type { CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import { isPlainRecord, isStrictRfc3339Timestamp } from '../contracts/public-ingress.js';
import { RESERVATION_FENCING_TOKEN, WORKFLOW_STORE_ID_PATTERN } from './workflow-approval-consumption-contract.js';
import type { OperationReservation, WorkflowApprovalStoreIdentity } from './edictum-boundary.js';
import { SHA256_HEX } from '../contracts/check-primitives.js';

const OPERATION_RESERVATION_SCHEMA = 'OperationReservation/v1';
const WORKFLOW_STORE_IDENTITY_SCHEMA = 'EdictumWorkflowApprovalStoreIdentity/v1';

const operationKey = z.string().regex(SHA256_HEX);
const requestDigest = z.string().regex(SHA256_HEX);
const resultDigest = z.string().regex(SHA256_HEX);
const storeId = z.string().regex(WORKFLOW_STORE_ID_PATTERN);
const fencingToken = z.string().regex(RESERVATION_FENCING_TOKEN);
const createdAt = z.string().refine((value) => isStrictRfc3339Timestamp(value));

// The hand-written base guard used Number.isSafeInteger(revision) && revision > 0 with a
// typeof-number floor that never coerces (a valueOf probe must stay uncalled).
const revision = z.number().safe().positive();

/**
 * The durable reservation base envelope. The hand-written validator stripped
 * `terminal_revision`/`result_digest` and forced `status: 'reserved'` before the exact-key
 * check, so the original `status` value and the two optional keys pass through unvalidated
 * here; the status dispatch below applies the per-shape key sets.
 */
const reservationBaseEnvelope = z
  .object({
    schema: z.literal(OPERATION_RESERVATION_SCHEMA),
    operation_key: operationKey,
    store_id: storeId,
    revision,
    fencing_token: fencingToken,
    created_at: createdAt,
    request_digest: requestDigest,
    status: z.unknown().optional(),
    terminal_revision: z.unknown().optional(),
    result_digest: z.unknown().optional(),
  })
  .strict();

type ReservationBaseEnvelope = z.infer<typeof reservationBaseEnvelope>;

const reservedReservation = z
  .object({
    schema: z.literal(OPERATION_RESERVATION_SCHEMA),
    operation_key: operationKey,
    store_id: storeId,
    revision,
    fencing_token: fencingToken,
    status: z.literal('reserved'),
    created_at: createdAt,
    request_digest: requestDigest,
  })
  .strict();

/** Field equality against the already-parsed base record (the hand-written cross-checks). */
const matchingBaseFields = (base: OperationReservation) => ({
  schema: z.literal(OPERATION_RESERVATION_SCHEMA),
  operation_key: z.custom<string>((value) => value === base.operation_key),
  store_id: z.custom<string>((value) => value === base.store_id),
  revision: z.custom<number>((value) => value === base.revision),
  fencing_token: z.custom<string>((value) => value === base.fencing_token),
  created_at: z.custom<string>((value) => value === base.created_at),
  request_digest: z.custom<string>((value) => value === base.request_digest),
});

// The hand-written terminal guard checked typeof number + Number.isSafeInteger + the exact
// base.revision + 1 equality; the recovery guard only checked the equality against base.revision + 2.
const terminalRevision = (base: OperationReservation) =>
  z
    .number()
    .safe()
    .refine((value) => value === base.revision + 1);

const recoveryRevision = (base: OperationReservation) => z.number().refine((value) => value === base.revision + 2);

const terminalReservation = (base: OperationReservation) =>
  z.discriminatedUnion('status', [
    z
      .object({
        ...matchingBaseFields(base),
        status: z.literal('commit_unknown'),
        terminal_revision: terminalRevision(base),
      })
      .strict(),
    z
      .object({
        ...matchingBaseFields(base),
        status: z.literal('aborted'),
        terminal_revision: terminalRevision(base),
      })
      .strict(),
    z
      .object({
        ...matchingBaseFields(base),
        status: z.literal('applied'),
        terminal_revision: terminalRevision(base),
        result_digest: resultDigest,
      })
      .strict(),
  ]);

const recoveryReservation = (base: OperationReservation) =>
  z
    .object({
      ...matchingBaseFields(base),
      status: z.literal('applied'),
      terminal_revision: recoveryRevision(base),
      result_digest: resultDigest,
    })
    .strict();

const workflowStoreIdentity = z
  .object({
    schema: z.literal(WORKFLOW_STORE_IDENTITY_SCHEMA),
    repository_root: z.string().refine((value) => path.isAbsolute(value)),
    store_id: storeId,
    repository_root_identity: z.string().refine((value) => value.length > 0),
    store_root_identity: z.string().refine((value) => value.length > 0),
    generation: z.string().regex(RESERVATION_FENCING_TOKEN),
  })
  .strict();

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- schema owner: the reservation envelope schema runs inside this helper; callers pass raw boundary values by design.
const parseEnvelope = (value: unknown): ReservationBaseEnvelope => {
  if (!isPlainRecord(value)) throw new Error('durable reservation record is invalid');

  const parsed = reservationBaseEnvelope.safeParse(value);

  if (!parsed.success) throw new Error('durable reservation record is invalid');

  return parsed.data;
};

const toBaseReservation = (envelope: ReservationBaseEnvelope): OperationReservation => ({
  schema: OPERATION_RESERVATION_SCHEMA,
  operation_key: envelope.operation_key,
  store_id: envelope.store_id,
  revision: envelope.revision,
  fencing_token: envelope.fencing_token,
  status: 'reserved',
  created_at: envelope.created_at,
  request_digest: envelope.request_digest,
});

type TerminalReservation = z.infer<ReturnType<typeof terminalReservation>>;

type RecoveryReservation = z.infer<ReturnType<typeof recoveryReservation>>;

const toTerminalReservation = (base: OperationReservation, terminal: TerminalReservation): OperationReservation => {
  if (terminal.status === 'applied')
    return {
      ...base,
      status: 'applied',
      terminal_revision: terminal.terminal_revision,
      result_digest: terminal.result_digest,
    };

  return { ...base, status: terminal.status, terminal_revision: terminal.terminal_revision };
};

const toRecoveryReservation = (base: OperationReservation, recovery: RecoveryReservation): OperationReservation => ({
  ...base,
  status: 'applied',
  terminal_revision: recovery.terminal_revision,
  result_digest: recovery.result_digest,
});

/** Parses a workflow approval store identity record (post JSON.parse) into the typed identity. */
export function parseWorkflowStoreIdentityRecord(value: CanonicalJsonValue): WorkflowApprovalStoreIdentity {
  if (!isPlainRecord(value)) throw new Error('Edictum workflow approval store identity is invalid');

  const parsed = workflowStoreIdentity.safeParse(value);

  if (!parsed.success) throw new Error('Edictum workflow approval store identity is invalid');

  return parsed.data;
}

/**
 * Boundary entry for one durable operation reservation in any legal shape. Mirrors the
 * hand-written guard order exactly: plain-record gate, base envelope validation, then the
 * status dispatch (reserved recheck, applied recovery, terminal).
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: reservation records arrive from callers as unvalidated JSON or SQLite payloads; the owner schema validates before typed use.
export function parseHostOperationReservation(value: unknown): OperationReservation {
  if (!isPlainRecord(value)) throw new Error('host reservation record is invalid');

  const envelope = parseEnvelope(value);
  const base = toBaseReservation(envelope);

  if (envelope.status === 'reserved') {
    const parsed = reservedReservation.safeParse(value);

    if (!parsed.success) throw new Error('durable reservation record is invalid');

    return base;
  }

  if (envelope.status === 'applied' && envelope.terminal_revision === envelope.revision + 2) {
    const parsed = recoveryReservation(base).safeParse(value);

    if (!parsed.success) throw new Error('durable reservation recovery record is invalid');

    return toRecoveryReservation(base, parsed.data);
  }

  const parsed = terminalReservation(base).safeParse(value);

  if (!parsed.success) throw new Error('durable reservation terminal record is invalid');

  return toTerminalReservation(base, parsed.data);
}

/** Validates a durable reservation base record and builds the reserved base reservation. */
export function parseOperationReservationBase(value: CanonicalJsonValue): OperationReservation {
  const parsed = reservedReservation.safeParse(value);

  if (!parsed.success) throw new Error('durable reservation record is invalid');

  return parsed.data;
}

/** Validates an emitted durable terminal record against its base reservation. */
export function parseOperationReservationTerminal(
  base: OperationReservation,
  value: CanonicalJsonValue,
): OperationReservation {
  if (!isPlainRecord(value)) throw new Error('durable reservation terminal record is invalid');

  const parsed = terminalReservation(base).safeParse(value);

  if (!parsed.success) throw new Error('durable reservation terminal record is invalid');

  return toTerminalReservation(base, parsed.data);
}

/** Validates a commit-unknown recovery record against its base reservation. */
export function parseOperationReservationRecovery(
  base: OperationReservation,
  value: CanonicalJsonValue,
): OperationReservation {
  if (!isPlainRecord(value)) throw new Error('durable reservation recovery record is invalid');

  const parsed = recoveryReservation(base).safeParse(value);

  if (!parsed.success) throw new Error('durable reservation recovery record is invalid');

  return toRecoveryReservation(base, parsed.data);
}
