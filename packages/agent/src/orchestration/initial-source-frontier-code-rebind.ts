import { Buffer } from 'node:buffer';
import {
  canonicalJsonAtDepth,
  canonicalJsonDigest,
  freezeJsonValue,
  isPlainRecord,
} from '../contracts/public-ingress.js';
import {
  coordinationLedgerJson,
  coordinationLedgerDigest,
  validateCoordinationLedgerV1,
  type CoordinationLedger,
} from '../contracts/envelopes.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import type { HostStateSnapshot, StateVersion, WorkIdentity, WorkState } from '../host-state-types.js';
import type { InitialSourceContinuationReceipt } from './initial-source-continuation.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { workIdentity } from './completed-source-journal.js';
import { parseMastraSessionLedgerState } from './mastra-session-ledger-codec.js';
import { parseRuntimeRebindStateVersion } from './runtime-code-rebind-contract.js';
import { z } from 'zod';
import { SHA256_HEX, sha256Hex } from '../contracts/check-primitives.js';

const byteLimit = 64 * 1024 * 1024;

const textSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));

const digestSchema = z.string().regex(SHA256_HEX);
const positiveSafeIntegerSchema = z.number().min(1).refine(Number.isSafeInteger);
const nonnegativeSafeIntegerSchema = z.number().min(0).refine(Number.isSafeInteger);

const requestKeys = [
  'schema',
  'identity',
  'attempt',
  'actionId',
  'nativeSessionHandle',
  'leaseGeneration',
  'expectedWork',
  'expectedLedger',
  'expectedJournal',
  'expectedMaintenanceGeneration',
  'initialContinuationId',
  'initialContinuationRequestDigest',
  'configDigest',
  'sourceScopeDigest',
  'oldRuntimeCodeDigest',
  'newRuntimeCodeDigest',
  'runtimeCodePaths',
  'parentManifestRef',
  'parentManifestDigest',
  'successorManifestRef',
  'successorManifestDigest',
  'systemUpdateRef',
  'systemUpdateOperationId',
  'nativeSelfAttestationDigest',
] as const;

const proofKeys = [
  'runtimeCodePaths',
  'oldRuntimeCodeDigest',
  'newRuntimeCodeDigest',
  'parentManifestRef',
  'parentManifestDigest',
  'successorManifestRef',
  'successorManifestDigest',
  'systemUpdateRef',
  'systemUpdateOperationId',
  'nativeSelfAttestationDigest',
] as const;

const recordKeys = [
  'schema',
  'identity',
  'attempt',
  'original_receipt_id',
  'request',
  'request_digest',
  'prior_work',
  'prior_work_version',
  'prior_ledger',
  'prior_ledger_version',
  'prior_journal',
  'prior_journal_version',
  'successor_work',
  'work_version',
  'endpoint_proof',
  'rights_granted',
  'accepted_result',
  'runtime_acceptance',
  'status',
] as const;

const receiptKeys = [
  'schema',
  'record',
  'record_digest',
  'original_receipt_id',
  'current_runtime_code_digest',
  'rights_granted',
  'accepted_result',
  'runtime_acceptance',
  'status',
] as const;

const workIdentitySchema = z
  .object({
    repository_id: textSchema,
    project_ids: z
      .array(textSchema)
      .min(1)
      .refine((projectIds) => new Set(projectIds).size === projectIds.length),
    integrations_digest: digestSchema,
    work_id: textSchema,
  })
  .strict();

function requireFrontier(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error('initial-source frontier code rebind: ' + message);
}

function same<Value>(left: Value, right: Value): boolean {
  return canonicalJsonDigest(left) === canonicalJsonDigest(right);
}

function assertExactEnvelope<Envelope>(
  value: Envelope,
  keys: readonly string[],
  label: string,
): asserts value is Envelope & Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error('initial-source frontier code rebind: ' + label + ' fields differ');

  const ownKeys = Reflect.ownKeys(value);
  requireFrontier(
    ownKeys.length === keys.length && ownKeys.every((key) => keys.some((expected) => expected === key)),
    label + ' fields differ',
  );

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    requireFrontier(
      descriptor !== undefined &&
        descriptor.enumerable === true &&
        Object.hasOwn(descriptor, 'value') &&
        descriptor.get === undefined &&
        descriptor.set === undefined,
      label + ' fields must be data properties',
    );
  }
}

function encodeEnvelope<Envelope extends object>(
  value: Envelope,
  keys: readonly (keyof Envelope & string)[],
  depth: number,
): string {
  canonicalJsonAtDepth(null, depth);

  return (
    '{' +
    [...keys]
      .sort()
      .map((key) => {
        const field = value[key];

        return (
          JSON.stringify(key) +
          ':' +
          (key === 'prior_ledger' ? coordinationLedgerJson(field, depth + 1) : canonicalJsonAtDepth(field, depth + 1))
        );
      })
      .join(',') +
    '}'
  );
}

const stateVersionSchema = z.unknown().transform(parseRuntimeRebindStateVersion);

const workStateSchema = z.unknown().transform((value) => {
  if (!validateWorkState(value)) throw new Error('stored Work is invalid');

  return value;
});

const coordinationLedgerSchema = z.unknown().transform((value) => {
  const result = validateCoordinationLedgerV1(value);

  if (!result.ok || result.ledger === null) throw new Error('stored prior Ledger is invalid');

  return result.ledger;
});

const mastraSessionLedgerSchema = z.unknown().transform(parseMastraSessionLedgerState);

const runtimeCodePathsSchema = z
  .array(textSchema)
  .min(1)
  .refine((paths) => same(paths, [...paths].sort()) && new Set(paths).size === paths.length);

const requestEnvelopeSchema = z
  .object({
    schema: z.literal('InitialSourceFrontierCodeRebindRequest/v1'),
    identity: workIdentitySchema,
    attempt: positiveSafeIntegerSchema,
    actionId: textSchema,
    nativeSessionHandle: textSchema,
    leaseGeneration: positiveSafeIntegerSchema,
    expectedWork: stateVersionSchema,
    expectedLedger: stateVersionSchema,
    expectedJournal: stateVersionSchema,
    expectedMaintenanceGeneration: nonnegativeSafeIntegerSchema,
    initialContinuationId: digestSchema,
    initialContinuationRequestDigest: digestSchema,
    configDigest: digestSchema,
    sourceScopeDigest: digestSchema,
    oldRuntimeCodeDigest: digestSchema,
    newRuntimeCodeDigest: digestSchema,
    runtimeCodePaths: runtimeCodePathsSchema,
    parentManifestRef: textSchema,
    parentManifestDigest: digestSchema,
    successorManifestRef: textSchema,
    successorManifestDigest: digestSchema,
    systemUpdateRef: textSchema,
    systemUpdateOperationId: textSchema,
    nativeSelfAttestationDigest: digestSchema,
  })
  .strict()
  .refine((request) => request.newRuntimeCodeDigest !== request.oldRuntimeCodeDigest);

const proofEnvelopeSchema = z
  .object({
    runtimeCodePaths: z.array(textSchema),
    oldRuntimeCodeDigest: digestSchema,
    newRuntimeCodeDigest: digestSchema,
    parentManifestRef: textSchema,
    parentManifestDigest: digestSchema,
    successorManifestRef: textSchema,
    successorManifestDigest: digestSchema,
    systemUpdateRef: textSchema,
    systemUpdateOperationId: textSchema,
    nativeSelfAttestationDigest: digestSchema,
  })
  .strict();

const recordEnvelopeSchema = z
  .object({
    schema: z.literal('InitialSourceFrontierCodeRebindRecord/v1'),
    identity: workIdentitySchema,
    attempt: positiveSafeIntegerSchema,
    original_receipt_id: digestSchema,
    request: requestEnvelopeSchema,
    request_digest: digestSchema,
    prior_work: workStateSchema,
    prior_work_version: stateVersionSchema,
    prior_ledger: coordinationLedgerSchema,
    prior_ledger_version: stateVersionSchema,
    prior_journal: mastraSessionLedgerSchema,
    prior_journal_version: stateVersionSchema,
    successor_work: workStateSchema,
    work_version: stateVersionSchema,
    endpoint_proof: proofEnvelopeSchema,
    rights_granted: z.literal(false),
    accepted_result: z.literal(false),
    runtime_acceptance: z.literal(false),
    status: z.literal('rebound'),
  })
  .strict();

const receiptEnvelopeSchema = z
  .object({
    schema: z.literal('InitialSourceFrontierCodeRebindReceipt/v1'),
    record: z.unknown(),
    record_digest: digestSchema,
    original_receipt_id: digestSchema,
    current_runtime_code_digest: digestSchema,
    rights_granted: z.literal(false),
    accepted_result: z.literal(false),
    runtime_acceptance: z.literal(false),
    status: z.literal('rebound'),
  })
  .strict();

export interface InitialSourceFrontierCodeRebindRequest {
  readonly schema: 'InitialSourceFrontierCodeRebindRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly nativeSessionHandle: string;
  readonly leaseGeneration: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly initialContinuationId: string;
  readonly initialContinuationRequestDigest: string;
  readonly configDigest: string;
  readonly sourceScopeDigest: string;
  readonly oldRuntimeCodeDigest: string;
  readonly newRuntimeCodeDigest: string;
  readonly runtimeCodePaths: readonly string[];
  readonly parentManifestRef: string;
  readonly parentManifestDigest: string;
  readonly successorManifestRef: string;
  readonly successorManifestDigest: string;
  readonly systemUpdateRef: string;
  readonly systemUpdateOperationId: string;
  readonly nativeSelfAttestationDigest: string;
}

export interface InitialSourceFrontierCodeRebindVerifiedCurrent {
  readonly runtimeCodePaths: readonly string[];
  readonly oldRuntimeCodeDigest: string;
  readonly newRuntimeCodeDigest: string;
  readonly parentManifestRef: string;
  readonly parentManifestDigest: string;
  readonly successorManifestRef: string;
  readonly successorManifestDigest: string;
  readonly systemUpdateRef: string;
  readonly systemUpdateOperationId: string;
  readonly nativeSelfAttestationDigest: string;
}

export interface InitialSourceFrontierCodeRebindState {
  readonly host: HostStateSnapshot;
  readonly journal: { readonly version: StateVersion; readonly state: MastraSessionLedgerState };
  readonly initialReceipt: InitialSourceContinuationReceipt;
}

type InitialSourceFrontierCodeRebindWorkProjection = Omit<WorkState, 'revision' | 'binding' | 'lifecycle'> & {
  readonly binding: Omit<WorkState['binding'], 'runtime_code_digest' | 'runtime_source_revision'>;
  readonly lifecycle: Omit<WorkState['lifecycle'], 'revision' | 'config_binding'> & {
    readonly config_binding: Omit<WorkState['lifecycle']['config_binding'], 'runtime_code_digest'>;
  };
};

export interface InitialSourceFrontierCodeRebindEncodedRecord {
  readonly payload: string;
  readonly digest: string;
}

export type InitialSourceFrontierCodeRebindVerifyCurrent = (
  request: InitialSourceFrontierCodeRebindRequest,
  state: InitialSourceFrontierCodeRebindState,
) => InitialSourceFrontierCodeRebindVerifiedCurrent;

export interface InitialSourceFrontierCodeRebindRecord {
  readonly schema: 'InitialSourceFrontierCodeRebindRecord/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly original_receipt_id: string;
  readonly request: InitialSourceFrontierCodeRebindRequest;
  readonly request_digest: string;
  readonly prior_work: WorkState;
  readonly prior_work_version: StateVersion;
  readonly prior_ledger: CoordinationLedger;
  readonly prior_ledger_version: StateVersion;
  readonly prior_journal: MastraSessionLedgerState;
  readonly prior_journal_version: StateVersion;
  readonly successor_work: WorkState;
  readonly work_version: StateVersion;
  readonly endpoint_proof: InitialSourceFrontierCodeRebindVerifiedCurrent;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
  readonly status: 'rebound';
}

export interface InitialSourceFrontierCodeRebindReceipt {
  readonly schema: 'InitialSourceFrontierCodeRebindReceipt/v1';
  readonly record: InitialSourceFrontierCodeRebindRecord;
  readonly record_digest: string;
  readonly original_receipt_id: string;
  readonly current_runtime_code_digest: string;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
  readonly status: 'rebound';
}

export function validateInitialSourceFrontierCodeRebindRequest(value: unknown): InitialSourceFrontierCodeRebindRequest {
  assertExactEnvelope(value, requestKeys, 'request');
  const parsed = requestEnvelopeSchema.safeParse(value);
  requireFrontier(parsed.success, 'request values invalid');

  return parsed.data;
}

export function validateInitialSourceFrontierCodeRebindVerifiedCurrent(
  value: unknown,
  request: InitialSourceFrontierCodeRebindRequest,
): InitialSourceFrontierCodeRebindVerifiedCurrent {
  assertExactEnvelope(value, proofKeys, 'endpoint proof');
  const parsed = proofEnvelopeSchema.safeParse(value);
  requireFrontier(parsed.success, 'endpoint proof differs from request');
  requireMatchingEndpointProof(parsed.data, request);

  return parsed.data;
}

function requireMatchingEndpointProof(
  proof: InitialSourceFrontierCodeRebindVerifiedCurrent,
  request: InitialSourceFrontierCodeRebindRequest,
): void {
  requireFrontier(
    same(proof.runtimeCodePaths, request.runtimeCodePaths) &&
      proof.oldRuntimeCodeDigest === request.oldRuntimeCodeDigest &&
      proof.newRuntimeCodeDigest === request.newRuntimeCodeDigest &&
      proof.parentManifestRef === request.parentManifestRef &&
      proof.parentManifestDigest === request.parentManifestDigest &&
      proof.successorManifestRef === request.successorManifestRef &&
      proof.successorManifestDigest === request.successorManifestDigest &&
      proof.systemUpdateRef === request.systemUpdateRef &&
      proof.systemUpdateOperationId === request.systemUpdateOperationId &&
      proof.nativeSelfAttestationDigest === request.nativeSelfAttestationDigest,
    'endpoint proof differs from request',
  );
}

export function initialSourceFrontierCodeRebindWorkProjection(
  work: WorkState,
): InitialSourceFrontierCodeRebindWorkProjection {
  const {
    revision: _revision,
    binding: { runtime_code_digest: _runtimeCodeDigest, runtime_source_revision: _runtimeSourceRevision, ...binding },
    lifecycle: {
      revision: _lifecycleRevision,
      config_binding: { runtime_code_digest: _configRuntimeCodeDigest, ...configBinding },
      ...lifecycle
    },
    ...projection
  } = work;

  return { ...projection, binding, lifecycle: { ...lifecycle, config_binding: configBinding } };
}

function serializeInitialSourceFrontierCodeRebindRecord(
  record: InitialSourceFrontierCodeRebindRecord,
  depth = 0,
): string {
  assertExactEnvelope(record, recordKeys, 'record');

  return encodeEnvelope(record, recordKeys, depth);
}

export function initialSourceFrontierCodeRebindRecord(
  record: InitialSourceFrontierCodeRebindRecord,
): InitialSourceFrontierCodeRebindEncodedRecord {
  const payload = serializeInitialSourceFrontierCodeRebindRecord(record);
  requireFrontier(Buffer.byteLength(payload, 'utf8') <= byteLimit, 'record exceeds its 64 MiB limit');

  return { payload, digest: sha256Hex(payload) };
}

function matchesRebindRequest(record: InitialSourceFrontierCodeRebindRecord): boolean {
  const { request } = record;

  return (
    same(record.identity, request.identity) &&
    record.attempt === request.attempt &&
    record.original_receipt_id === request.initialContinuationId &&
    record.request_digest === canonicalJsonDigest(request) &&
    same(record.prior_work_version, request.expectedWork) &&
    same(record.prior_ledger_version, request.expectedLedger) &&
    same(record.prior_journal_version, request.expectedJournal)
  );
}

function matchesPriorFrontier(record: InitialSourceFrontierCodeRebindRecord): boolean {
  return (
    same(record.identity, workIdentity(record.prior_work)) &&
    record.prior_journal.work_id === record.identity.work_id &&
    record.prior_journal.attempt === record.attempt &&
    record.prior_work.schema === 'WorkState/v1' &&
    record.prior_work.revision === record.prior_work_version.revision &&
    canonicalJsonDigest(record.prior_work) === record.prior_work_version.digest &&
    record.prior_ledger.revision === record.prior_ledger_version.revision &&
    coordinationLedgerDigest(record.prior_ledger) === record.prior_ledger_version.digest &&
    canonicalJsonDigest(record.prior_journal) === record.prior_journal_version.digest
  );
}

function isCodeOnlySuccessor(record: InitialSourceFrontierCodeRebindRecord): boolean {
  return (
    record.successor_work.schema === 'WorkState/v1' &&
    record.work_version.revision === record.prior_work_version.revision + 1 &&
    record.successor_work.revision === record.work_version.revision &&
    record.successor_work.lifecycle.revision === record.prior_work.lifecycle.revision + 1 &&
    canonicalJsonDigest(record.successor_work) === record.work_version.digest &&
    same(
      initialSourceFrontierCodeRebindWorkProjection(record.prior_work),
      initialSourceFrontierCodeRebindWorkProjection(record.successor_work),
    )
  );
}

export function matchesRuntimeDigest(work: WorkState, digest: string): boolean {
  return (
    work.binding.runtime_code_digest === digest &&
    work.binding.runtime_source_revision === digest &&
    work.lifecycle.config_binding.runtime_code_digest === digest
  );
}

function validateInitialSourceFrontierCodeRebindRecord(value: unknown): InitialSourceFrontierCodeRebindRecord {
  assertExactEnvelope(value, recordKeys, 'record');
  assertExactEnvelope(value.request, requestKeys, 'request');
  assertExactEnvelope(value.endpoint_proof, proofKeys, 'endpoint proof');
  encodeEnvelope(value, recordKeys, 0);
  const parsed = recordEnvelopeSchema.safeParse(value);
  requireFrontier(parsed.success, 'record binding differs');
  const record = parsed.data;
  const request = record.request;
  requireMatchingEndpointProof(record.endpoint_proof, request);

  requireFrontier(
    matchesRebindRequest(record) &&
      matchesPriorFrontier(record) &&
      isCodeOnlySuccessor(record) &&
      matchesRuntimeDigest(record.prior_work, request.oldRuntimeCodeDigest) &&
      matchesRuntimeDigest(record.successor_work, request.newRuntimeCodeDigest),
    'record binding differs',
  );

  return record;
}

function serializeInitialSourceFrontierCodeRebindReceipt(receipt: InitialSourceFrontierCodeRebindReceipt): string {
  assertExactEnvelope(receipt, receiptKeys, 'receipt');
  canonicalJsonAtDepth(null, 0);

  const payload =
    '{' +
    [...receiptKeys]
      .sort()
      .map(
        (key) =>
          JSON.stringify(key) +
          ':' +
          (key === 'record'
            ? serializeInitialSourceFrontierCodeRebindRecord(receipt.record, 1)
            : canonicalJsonAtDepth(receipt[key], 1)),
      )
      .join(',') +
    '}';

  requireFrontier(Buffer.byteLength(payload, 'utf8') <= byteLimit, 'receipt exceeds its 64 MiB limit');

  return payload;
}

export function initialSourceFrontierCodeRebindReceiptRecord(
  receipt: InitialSourceFrontierCodeRebindReceipt,
): InitialSourceFrontierCodeRebindEncodedRecord {
  const payload = serializeInitialSourceFrontierCodeRebindReceipt(receipt);
  requireFrontier(Buffer.byteLength(payload, 'utf8') <= byteLimit, 'receipt exceeds its 64 MiB limit');

  return { payload, digest: sha256Hex(payload) };
}

export function validateInitialSourceFrontierCodeRebindReceipt(value: unknown): InitialSourceFrontierCodeRebindReceipt {
  assertExactEnvelope(value, receiptKeys, 'receipt');
  const parsedEnvelope = receiptEnvelopeSchema.safeParse(value);
  requireFrontier(parsedEnvelope.success, 'receipt values invalid');
  const parsed = parsedEnvelope.data;
  const record = validateInitialSourceFrontierCodeRebindRecord(parsed.record);
  requireFrontier(
    parsed.record_digest === initialSourceFrontierCodeRebindRecord(record).digest &&
      parsed.original_receipt_id === record.original_receipt_id &&
      parsed.current_runtime_code_digest === record.request.newRuntimeCodeDigest,
    'receipt values invalid',
  );

  const receipt: InitialSourceFrontierCodeRebindReceipt = {
    schema: 'InitialSourceFrontierCodeRebindReceipt/v1',
    record,
    record_digest: parsed.record_digest,
    original_receipt_id: parsed.original_receipt_id,
    current_runtime_code_digest: parsed.current_runtime_code_digest,
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
    status: 'rebound',
  };

  serializeInitialSourceFrontierCodeRebindReceipt(receipt);

  return receipt;
}

export function readInitialSourceFrontierCodeRebindReceiptRecord(
  payload: string,
  recordDigest: string,
): InitialSourceFrontierCodeRebindReceipt {
  const parsedPayload = z.string().safeParse(payload);
  requireFrontier(
    parsedPayload.success &&
      Buffer.byteLength(parsedPayload.data, 'utf8') <= byteLimit &&
      digestSchema.safeParse(recordDigest).success,
    'stored receipt exceeds its bound or has an invalid digest',
  );
  let parsed: unknown;

  try {
    parsed = JSON.parse(parsedPayload.data);
  } catch (cause) {
    throw new Error('initial-source frontier code rebind: stored receipt JSON is invalid', { cause });
  }

  const receipt = validateInitialSourceFrontierCodeRebindReceipt(parsed),
    encoded = initialSourceFrontierCodeRebindReceiptRecord(receipt);

  requireFrontier(encoded.payload === payload && encoded.digest === recordDigest, 'stored receipt checksum differs');

  return receipt;
}

export function snapshotInitialSourceFrontierCodeRebindReceipt(
  receipt: InitialSourceFrontierCodeRebindReceipt,
): InitialSourceFrontierCodeRebindReceipt {
  const parsed: unknown = JSON.parse(serializeInitialSourceFrontierCodeRebindReceipt(receipt));

  return freezeJsonValue(validateInitialSourceFrontierCodeRebindReceipt(parsed));
}
