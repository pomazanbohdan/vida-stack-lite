import path from 'node:path';
import {
  assertCanonicalJsonValue,
  canonicalJson,
  canonicalJsonDigest,
  freezeJsonValue,
  isPlainRecord,
  rfc3339TimestampMilliseconds,
} from './contracts/public-ingress.js';
import {
  loadRuntimeConfig,
  resolveConfigPath,
  runtimeConfigDigest,
  type InstructionRegistry,
  type ResearchDecisionConfig,
  type ResearchDecisionInstruction,
} from './config/runtime-config.js';
import { requireSafeRepositoryAccess, type SafeRepositoryAccess } from './config/safe-repository-access.js';
import { qualifiedResearchSourceCatalog, resolveQualifiedResearchSource } from './research-source-catalog.js';
import type { HostStateStore } from './host-state.js';
import { isBooleanValue, isNumberValue, isObjectValue, isStringValue } from './contracts/predicate-primitives.js';
import { structuredJsonValue, type CanonicalJsonValue } from './contracts/canonical-json-core.js';
import { z } from 'zod';
import { sha256Hex, SHA256_HEX } from './contracts/check-primitives.js';

export const DIGEST = SHA256_HEX;
const JSON_SCHEMA_URI = 'https://json-schema.org/draft/2020-12/schema';
export const RESULT_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
export const USE_ID = /^[a-z0-9][a-z0-9._:-]{0,255}$/;
const CACHE_STATUSES = ['cold', 'hit', 'refreshed'] as const;

export const ACTIVATION_PHASES = [
  'intake',
  'trace',
  'plan',
  'execute',
  'verify',
  'delivery',
  'closeout',
  'complete',
] as const;

export const RESEARCH_ACTIVATION_TRIGGERS = [
  'research_intent',
  'domain_question',
  'external_fact',
  'api_assumption',
  'provider_change',
] as const;

export const DECISION_ACTIVATION_TRIGGERS = [
  'option_selection',
  'decision_needed',
  'conflict',
  'material_gap',
  'supersession',
  'correction',
  'closeout',
] as const;

const ACTIVATION_USE_KEYS = new Set([
  '$schema',
  'schema',
  'use_id',
  'work_item_id',
  'source_revision',
  'scope_id',
  'risk',
  'phase',
  'lane',
  'trigger',
  'required_instruction_ids',
  'instruction_ids',
  'registry_digest',
  'source_digests',
  'cache_status',
  'actor',
  'pointer',
  'timestamp',
  'digest',
]);

const OBSERVED_PLAN_KEYS = new Set([
  'schema',
  'binding',
  'observation_digest',
  'result_digest',
  'record_path',
  'record_pre_sha256',
  'record_sha256',
  'changelog_path',
  'changelog_pre_sha256',
  'changelog_sha256',
  'before_digest',
  'digest',
]);

const OBSERVED_BINDING_KEYS = new Set([
  'work_id',
  'attempt',
  'run_id',
  'action_id',
  'issue_id',
  'scope_id',
  'scope_digest',
  'source_revision',
  'source_scope_digest',
  'config_digest',
  'maintenance_generation',
  'lease_ticket_id',
  'lease_thread_id',
  'lease_generation',
]);

const ACTIVATION_WRITE_PLAN_KEYS = new Set([
  'schema',
  'binding',
  'use_digest',
  'history_path',
  'history_pre_sha256',
  'history_sha256',
  'digest',
]);

export type JsonRecord = Record<string, CanonicalJsonValue>;

export class ResearchDecisionError extends Error {
  readonly code: string;

  constructor(message: string, code = 'GAP-RESEARCH-DECISION-001') {
    super(message);
    this.name = 'ResearchDecisionError';
    this.code = code;
  }
}

export function fail(message: string, code = 'GAP-RESEARCH-DECISION-001'): never {
  throw new ResearchDecisionError(message, code);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- I/O boundary parser; it proves canonical JSON before any field is read.
export function asRecord(value: unknown, name: string): JsonRecord {
  if (!isPlainRecord(value)) fail(name + ' must be a plain object', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  structuredJsonValue(value);

  // SAFETY: structuredJsonValue proved the record canonical-JSON; the narrowed return type is exactly JsonRecord.
  return value as JsonRecord;
}

function sensitiveMaterial(value: string): boolean {
  return (
    /["']?(?:password|passphrase|secret|token|api[_-]?key|apikey|authorization|cookie|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key)["']?\s*[:=]\s*["']?[^&\s,"'}]+/i.test(
      value,
    ) ||
    /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(value) ||
    /-----BEGIN [^-]*PRIVATE KEY-----/i.test(value) ||
    /(?:[?&#]\s*|\s)(?:x-amz-(?:signature|credential|security-token)|oauth(?:[_-]?(?:token|code))?|client[_-]?secret|code|sig|signature|jwt|saml(?:response)?|session(?:id)?|state)\s*[=:]\s*[^&\s]+/i.test(
      value,
    ) ||
    /\/\/[^/\s:@]+:[^/\s@]+@/i.test(value) ||
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/i.test(value)
  );
}

export function text(value: CanonicalJsonValue | undefined, name: string, maximum = 4096): string {
  if (!isStringValue(value) || !value.trim() || value.length > maximum || /[\r\n]/.test(value)) fail(name + ' invalid');

  if (sensitiveMaterial(value)) fail(name + ' contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  return value;
}

export function optionalSchema(value: CanonicalJsonValue | undefined, name: string): void {
  if (value !== undefined && value !== JSON_SCHEMA_URI)
    fail(name + ' metadata is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
}

export function id(value: CanonicalJsonValue | undefined, name: string, pattern = RESULT_ID): string {
  if (!isStringValue(value) || !pattern.test(value)) fail(name + ' invalid');

  return value;
}

export function hash(value: CanonicalJsonValue | undefined, name: string): string {
  if (!isStringValue(value) || !DIGEST.test(value)) fail(name + ' invalid');

  return value;
}

export function date(value: CanonicalJsonValue | undefined, name: string): string {
  const result = text(value, name, 64);
  const timestamp = rfc3339TimestampMilliseconds(result);

  if (timestamp === null) fail(name + ' invalid');

  if (timestamp > Date.now() + 300_000) fail(name + ' is in the future', 'GAP-RESEARCH-DECISION-TIMESTAMP-001');

  return result;
}

export function strings(
  value: CanonicalJsonValue | undefined,
  name: string,
  maximum: number,
  minimum = 0,
  itemMaximum = 4096,
): readonly string[] {
  if (!Array.isArray(value)) fail(name + ' invalid');
  const entries: readonly unknown[] = value;

  if (
    entries.length < minimum ||
    entries.length > maximum ||
    !entries.every(
      (item): item is string =>
        isStringValue(item) &&
        item.trim().length > 0 &&
        item.length <= itemMaximum &&
        !/[\r\n]/.test(item) &&
        !sensitiveMaterial(item),
    ) ||
    Array.from({ length: entries.length }, (_, index) => index).some((index) => !Object.hasOwn(entries, index))
  )
    fail(name + ' invalid');

  if (new Set(entries).size !== entries.length) fail(name + ' contains duplicates');

  return entries;
}

export function enumValue<T extends string>(
  value: CanonicalJsonValue | undefined,
  allowed: readonly T[],
  name: string,
  errorCode = 'GAP-RESEARCH-DECISION-001',
): T {
  const matched = isStringValue(value) ? allowed.find((candidate) => candidate === value) : undefined;

  if (matched === undefined) fail(name + ' invalid', errorCode);

  return matched;
}

export function exactKeys(value: CanonicalJsonValue, allowed: ReadonlySet<string>, name: string): void {
  const record = asRecord(value, name);

  if (Object.keys(record).some((key) => !allowed.has(key)))
    fail(name + ' contains unsupported fields', 'GAP-RESEARCH-DECISION-SCHEMA-001');
}

export function safePointer(value: CanonicalJsonValue | undefined, name = 'pointer'): string {
  const result = text(value, name, 512);
  const segments = result.split('/');

  const unsafe =
    path.isAbsolute(result) ||
    result.includes('\\') ||
    result.includes(':') ||
    path.posix.normalize(result) !== result ||
    segments.some((part) => !part || part === '.' || part === '..' || part.startsWith('..'));

  if (unsafe) fail(name + ' unsafe', 'GAP-RESEARCH-DECISION-SECURITY-001');

  if (/(?:password|secret|token|apikey|authorization|bearer)\s*[:=]/i.test(result))
    fail(name + ' contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  return result;
}

export function safeActor(value: CanonicalJsonValue | undefined, name = 'actor'): string {
  const result = text(value, name, 256);

  if (/(?:password|secret|token|apikey|authorization|bearer)\s*[:=]/i.test(result))
    fail(name + ' contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  return result;
}

function withoutDigest(value: JsonRecord): JsonRecord {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'digest'));
}

export function recordDigest(value: JsonRecord): string {
  return canonicalJsonDigest(withoutDigest(value));
}

export function assertDigest(value: JsonRecord, name: string): void {
  hash(value.digest, name + ' digest');

  if (recordDigest(value) !== value.digest) fail(name + ' digest mismatch', 'GAP-RESEARCH-DECISION-DIGEST-001');
}

export interface ActivationUse {
  readonly $schema?: string;
  readonly schema: 'InstructionActivationUse/v1';
  readonly use_id: string;
  readonly work_item_id: string;
  readonly source_revision: string;
  readonly scope_id: string;
  readonly risk: 'low' | 'medium' | 'high';
  readonly phase: string;
  readonly lane: string;
  readonly trigger: string;
  readonly required_instruction_ids: readonly string[];
  readonly instruction_ids: readonly string[];
  readonly registry_digest: string;
  readonly source_digests: readonly { readonly instruction_id: string; readonly source_sha256: string }[];
  readonly cache_status: 'cold' | 'hit' | 'refreshed';
  readonly actor: string;
  readonly pointer: string;
  readonly timestamp: string;
  readonly digest: string;
}

/** The host reads these fields from its persisted report, work state and maintenance generation. */
export interface ObservedResearchBinding {
  readonly work_id: string;
  readonly attempt: number;
  readonly run_id: string;
  readonly action_id: string;
  readonly issue_id: string;
  readonly scope_id: string;
  readonly scope_digest: string;
  readonly source_revision: string;
  readonly source_scope_digest: string;
  readonly config_digest: string;
  readonly maintenance_generation: number;
  readonly lease_ticket_id: string;
  readonly lease_thread_id: string;
  readonly lease_generation: number;
}

export interface ObservedResearchRecordPlan {
  readonly schema: 'ObservedResearchRecordPlan/v1' | 'ObservedSynthesisRecordPlan/v1';
  readonly binding: ObservedResearchBinding;
  readonly observation_digest: string;
  readonly result_digest: string;
  readonly record_path: string;
  readonly record_pre_sha256: string | null;
  readonly record_sha256: string;
  readonly changelog_path: string;
  readonly changelog_pre_sha256: string | null;
  readonly changelog_sha256: string;
  readonly before_digest: string | null;
  readonly digest: string;
}

export interface ObservedActivationUseWritePlan {
  readonly schema: 'ObservedActivationUseWritePlan/v1';
  readonly binding: ObservedResearchBinding;
  readonly use_digest: string;
  readonly history_path: string;
  readonly history_pre_sha256: string | null;
  readonly history_sha256: string;
  readonly digest: string;
}

interface ActivationUseSchemaReference {
  $schema?: string;
}

const activationUseSchema = z.strictObject({
  $schema: z.string().optional(),
  schema: z.literal('InstructionActivationUse/v1'),
  use_id: z.string().regex(USE_ID),
  work_item_id: z
    .string()
    .max(256)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  source_revision: z
    .string()
    .max(2048)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  scope_id: z
    .string()
    .max(512)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  risk: z.enum(['low', 'medium', 'high']),
  phase: z.enum(ACTIVATION_PHASES),
  lane: z
    .string()
    .max(128)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  trigger: z.enum([...RESEARCH_ACTIVATION_TRIGGERS, ...DECISION_ACTIVATION_TRIGGERS]),
  required_instruction_ids: z
    .array(
      z
        .string()
        .max(128)
        .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
    )
    .max(64),
  instruction_ids: z
    .array(
      z
        .string()
        .max(128)
        .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
    )
    .min(1)
    .max(64),
  registry_digest: z.string().regex(DIGEST),
  source_digests: z
    .array(
      z.strictObject({
        instruction_id: z.string().regex(RESULT_ID),
        source_sha256: z.string().regex(DIGEST),
      }),
    )
    .min(1)
    .max(64),
  cache_status: z.enum(CACHE_STATUSES),
  actor: z
    .string()
    .max(256)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  pointer: z
    .string()
    .max(512)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  timestamp: z
    .string()
    .max(64)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  digest: z.string().regex(DIGEST),
});

function activationTextBasicValid(value: unknown, maximum: number): value is string {
  return isStringValue(value) && value.trim().length > 0 && value.length <= maximum && !/[\r\n]/u.test(value);
}

function failActivationTextField(name: string, secret: boolean): never {
  if (secret) fail(name + ' contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  fail(name + ' invalid');
}

export function validateActivationUse(input: CanonicalJsonValue | ActivationUse | undefined): ActivationUse {
  const value = asRecord(input, 'InstructionActivationUse');

  if (value.schema !== 'InstructionActivationUse/v1') fail('InstructionActivationUse schema invalid');
  exactKeys(value, ACTIVATION_USE_KEYS, 'InstructionActivationUse');
  optionalSchema(value.$schema, 'InstructionActivationUse');

  const parsed = activationUseSchema.safeParse(value);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('use_id')) fail('use_id invalid');

    const workItemSecret = activationTextBasicValid(value.work_item_id, 256) && sensitiveMaterial(value.work_item_id);

    if (failed.has('work_item_id') || workItemSecret) failActivationTextField('use work_item_id', workItemSecret);

    const sourceRevisionSecret =
      activationTextBasicValid(value.source_revision, 2048) && sensitiveMaterial(value.source_revision);

    if (failed.has('source_revision') || sourceRevisionSecret)
      failActivationTextField('use source_revision', sourceRevisionSecret);

    const scopeIdSecret = activationTextBasicValid(value.scope_id, 512) && sensitiveMaterial(value.scope_id);

    if (failed.has('scope_id') || scopeIdSecret) failActivationTextField('use scope_id', scopeIdSecret);

    if (failed.has('risk')) fail('use risk invalid');

    if (failed.has('phase')) fail('use phase invalid', 'GAP-INSTRUCTION-USE-001');

    const laneSecret = activationTextBasicValid(value.lane, 128) && sensitiveMaterial(value.lane);

    if (failed.has('lane') || laneSecret) failActivationTextField('use lane', laneSecret);

    if (failed.has('trigger')) fail('use trigger invalid');

    if (failed.has('required_instruction_ids')) fail('use required_instruction_ids invalid');

    const requiredInstructionIds = strings(value.required_instruction_ids, 'use required_instruction_ids', 64, 0, 128);

    requiredInstructionIds.forEach((item) => {
      id(item, 'use required instruction_id');
    });

    if (failed.has('instruction_ids')) fail('use instruction_ids invalid');

    const instructionIds = strings(value.instruction_ids, 'use instruction_ids', 64, 1, 128);

    if (failed.has('registry_digest')) fail('use registry_digest invalid');

    if (!Array.isArray(value.source_digests)) fail('use source_digests invalid');
    const sourceDigestValues: readonly unknown[] = value.source_digests;

    if (
      sourceDigestValues.length < 1 ||
      sourceDigestValues.length > 64 ||
      Array.from({ length: sourceDigestValues.length }, (_, index) => index).some(
        (index) => !Object.hasOwn(sourceDigestValues, index),
      )
    )
      fail('use source_digests invalid');
    const sourceIds = new Set<string>();

    sourceDigestValues.forEach((item) => {
      const source = asRecord(item, 'use source digest');
      exactKeys(source, new Set(['instruction_id', 'source_sha256']), 'use source digest');
      const instructionId = id(source.instruction_id, 'use source instruction_id');

      if (sourceIds.has(instructionId)) fail('use source_digests contains duplicates');

      if (!instructionIds.includes(instructionId))
        fail('use source_digests contains an unselected instruction', 'GAP-INSTRUCTION-USE-BINDING-001');
      sourceIds.add(instructionId);
      hash(source.source_sha256, 'use source_sha256');
    });

    if (sourceIds.size !== instructionIds.length)
      fail('use source_digests are incomplete', 'GAP-INSTRUCTION-USE-BINDING-001');

    if (failed.has('cache_status')) fail('use cache_status invalid');

    safeActor(value.actor, 'use actor');

    safePointer(value.pointer, 'use pointer');

    date(value.timestamp, 'use timestamp');

    assertDigest(value, 'InstructionActivationUse');

    // every schema issue maps above; this guard keeps the branch total
    fail('InstructionActivationUse schema invalid');
  }

  const data = parsed.data;

  // imperative checks the schema cannot express, in legacy field order
  if (sensitiveMaterial(data.work_item_id))
    fail('use work_item_id contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  if (sensitiveMaterial(data.source_revision))
    fail('use source_revision contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  if (sensitiveMaterial(data.scope_id))
    fail('use scope_id contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  if (sensitiveMaterial(data.lane)) fail('use lane contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  if (data.required_instruction_ids.some((item) => sensitiveMaterial(item)))
    fail('use required_instruction_ids invalid');

  if (new Set(data.required_instruction_ids).size !== data.required_instruction_ids.length)
    fail('use required_instruction_ids contains duplicates');

  data.required_instruction_ids.forEach((item) => {
    id(item, 'use required instruction_id');
  });

  if (data.instruction_ids.some((item) => sensitiveMaterial(item))) fail('use instruction_ids invalid');

  if (new Set(data.instruction_ids).size !== data.instruction_ids.length)
    fail('use instruction_ids contains duplicates');

  const sourceIds = new Set<string>();

  for (const source of data.source_digests) {
    if (sourceIds.has(source.instruction_id)) fail('use source_digests contains duplicates');

    if (!data.instruction_ids.includes(source.instruction_id))
      fail('use source_digests contains an unselected instruction', 'GAP-INSTRUCTION-USE-BINDING-001');

    sourceIds.add(source.instruction_id);
  }

  if (sourceIds.size !== data.instruction_ids.length)
    fail('use source_digests are incomplete', 'GAP-INSTRUCTION-USE-BINDING-001');

  safeActor(data.actor, 'use actor');
  safePointer(data.pointer, 'use pointer');
  date(data.timestamp, 'use timestamp');
  assertDigest(value, 'InstructionActivationUse');

  const schemaReference: ActivationUseSchemaReference = {};

  if (isStringValue(value.$schema)) schemaReference.$schema = value.$schema;

  return {
    ...schemaReference,
    schema: 'InstructionActivationUse/v1',
    use_id: data.use_id,
    work_item_id: data.work_item_id,
    source_revision: data.source_revision,
    scope_id: data.scope_id,
    risk: data.risk,
    phase: data.phase,
    lane: data.lane,
    trigger: data.trigger,
    required_instruction_ids: data.required_instruction_ids,
    instruction_ids: data.instruction_ids,
    registry_digest: data.registry_digest,
    source_digests: data.source_digests,
    cache_status: data.cache_status,
    actor: data.actor,
    pointer: data.pointer,
    timestamp: data.timestamp,
    digest: data.digest,
  };
}

const observedBindingSchema = z.strictObject({
  work_id: z.string().regex(RESULT_ID),
  attempt: z.number().refine((n) => Number.isSafeInteger(n) && n >= 1),
  run_id: z.string().regex(USE_ID),
  action_id: z.string().regex(DIGEST),
  issue_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu),
  scope_id: z.string().regex(USE_ID),
  scope_digest: z.string().regex(DIGEST),
  source_revision: z
    .string()
    .max(2048)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  source_scope_digest: z.string().regex(DIGEST),
  config_digest: z.string().regex(DIGEST),
  maintenance_generation: z.number().refine((n) => Number.isSafeInteger(n) && n >= 0),
  lease_ticket_id: z.string().regex(USE_ID),
  lease_thread_id: z
    .string()
    .max(256)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  lease_generation: z.number().refine((n) => Number.isSafeInteger(n) && n >= 1),
});

function bindingTextBasicValid(value: unknown, maximum: number): value is string {
  return isStringValue(value) && value.trim().length > 0 && value.length <= maximum && !/[\r\n]/u.test(value);
}

export function validateObservedBinding(
  value: CanonicalJsonValue | ObservedResearchBinding | undefined,
): ObservedResearchBinding {
  const binding = asRecord(value, 'observed binding');

  if (
    Object.keys(binding).length !== OBSERVED_BINDING_KEYS.size ||
    Object.keys(binding).some((key) => !OBSERVED_BINDING_KEYS.has(key))
  )
    fail('observed binding shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const parsed = observedBindingSchema.safeParse(binding);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    if (failed.has('work_id')) fail('observed work_id invalid');

    if (failed.has('run_id')) fail('observed run_id invalid');

    if (failed.has('scope_id')) fail('observed scope_id invalid');

    if (failed.has('lease_ticket_id')) fail('observed lease ticket_id invalid');

    if (
      failed.has('lease_thread_id') ||
      (bindingTextBasicValid(binding.lease_thread_id, 256) && sensitiveMaterial(binding.lease_thread_id))
    )
      fail(
        bindingTextBasicValid(binding.lease_thread_id, 256)
          ? 'observed lease thread_id contains sensitive material'
          : 'observed lease thread_id invalid',
        bindingTextBasicValid(binding.lease_thread_id, 256) ? 'GAP-RESEARCH-DECISION-PRIVACY-001' : undefined,
      );

    if (
      failed.has('source_revision') ||
      (bindingTextBasicValid(binding.source_revision, 2048) && sensitiveMaterial(binding.source_revision))
    )
      fail(
        bindingTextBasicValid(binding.source_revision, 2048)
          ? 'observed source_revision contains sensitive material'
          : 'observed source_revision invalid',
        bindingTextBasicValid(binding.source_revision, 2048) ? 'GAP-RESEARCH-DECISION-PRIVACY-001' : undefined,
      );

    if (
      failed.has('attempt') ||
      failed.has('maintenance_generation') ||
      failed.has('lease_generation') ||
      failed.has('issue_id')
    )
      fail('observed binding is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');

    if (failed.has('action_id')) fail('observed action_id invalid');

    if (failed.has('scope_digest')) fail('observed scope_digest invalid');

    if (failed.has('source_scope_digest')) fail('observed source_scope_digest invalid');

    fail('observed config_digest invalid');
  }

  if (sensitiveMaterial(parsed.data.lease_thread_id))
    fail('observed lease thread_id contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  if (sensitiveMaterial(parsed.data.source_revision))
    fail('observed source_revision contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  return parsed.data;
}

// the pre-parse gates own schema (the shape check enums it through String() coercion) and
// binding (validateObservedBinding); the strict schema keeps the remaining fields exact
const observedRecordPlanSchema = z.strictObject({
  schema: z.unknown(),
  binding: z.unknown(),
  observation_digest: z.string().regex(DIGEST),
  result_digest: z.string().regex(DIGEST),
  record_path: z
    .string()
    .max(512)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  record_pre_sha256: z.union([z.null(), z.string().regex(DIGEST)]),
  record_sha256: z.string().regex(DIGEST),
  changelog_path: z
    .string()
    .max(512)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  changelog_pre_sha256: z.union([z.null(), z.string().regex(DIGEST)]),
  changelog_sha256: z.string().regex(DIGEST),
  before_digest: z.union([z.null(), z.string().regex(DIGEST)]),
  digest: z.string().regex(DIGEST),
});

const researchKey = z.unknown().transform(String);

/** Shape and digest check only; the persisted ledger and host must still prove authority. */
export function validateObservedResearchRecordPlan(
  value: CanonicalJsonValue | ObservedResearchRecordPlan | undefined,
): ObservedResearchRecordPlan {
  const plan = asRecord(value, 'observed research plan');
  const binding = validateObservedBinding(plan.binding);

  if (
    Object.keys(plan).length !== OBSERVED_PLAN_KEYS.size ||
    Object.keys(plan).some((key) => !OBSERVED_PLAN_KEYS.has(key)) ||
    !['ObservedResearchRecordPlan/v1', 'ObservedSynthesisRecordPlan/v1'].includes(researchKey.parse(plan.schema))
  )
    fail('observed research plan shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');

  const parsed = observedRecordPlanSchema.safeParse(plan);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('observation_digest')) fail('observed observation_digest invalid');

    if (failed.has('result_digest')) fail('observed result_digest invalid');

    if (failed.has('record_sha256')) fail('observed record_sha256 invalid');

    if (failed.has('changelog_sha256')) fail('observed changelog_sha256 invalid');

    if (failed.has('digest')) fail('observed digest invalid');

    if (failed.has('record_pre_sha256')) fail('observed record_pre_sha256 invalid');

    if (failed.has('changelog_pre_sha256')) fail('observed changelog_pre_sha256 invalid');

    if (failed.has('before_digest')) fail('observed before_digest invalid');

    // path text failures map through the same guards; the compound pointer checks re-invoke in legacy order
    safePointer(plan.record_path, 'observed research record path');

    safePointer(plan.changelog_path, 'observed research changelog path');

    // every schema issue maps above; this guard keeps the branch total
    fail('observed research plan shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // imperative checks the schema cannot express, in legacy field order
  if ((parsed.data.record_pre_sha256 === null) !== (parsed.data.before_digest === null))
    fail('observed research before digest is inconsistent', 'GAP-RESEARCH-DECISION-SCHEMA-001');

  const recordPath = safePointer(plan.record_path, 'observed research record path');
  const changelogPath = safePointer(plan.changelog_path, 'observed research changelog path');
  const suffix = plan.schema === 'ObservedSynthesisRecordPlan/v1' ? '.synthesis.json' : '.research.json';

  if (recordPath === changelogPath || !recordPath.endsWith(suffix) || !changelogPath.endsWith('.jsonl'))
    fail('observed research paths are invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const { digest: supplied, ...body } = plan;

  if (supplied !== canonicalJsonDigest(body))
    fail('observed research plan digest is invalid', 'GAP-RESEARCH-DECISION-DIGEST-001');

  return {
    schema:
      plan.schema === 'ObservedSynthesisRecordPlan/v1'
        ? 'ObservedSynthesisRecordPlan/v1'
        : 'ObservedResearchRecordPlan/v1',
    binding,
    observation_digest: parsed.data.observation_digest,
    result_digest: parsed.data.result_digest,
    record_path: recordPath,
    record_pre_sha256: parsed.data.record_pre_sha256,
    record_sha256: parsed.data.record_sha256,
    changelog_path: changelogPath,
    changelog_pre_sha256: parsed.data.changelog_pre_sha256,
    changelog_sha256: parsed.data.changelog_sha256,
    before_digest: parsed.data.before_digest,
    digest: parsed.data.digest,
  };
}

// the pre-parse gates own the strict key set and the exact schema literal (plain equality);
// binding (validateObservedBinding) is validated after the shape gate; the strict schema keeps the remaining fields exact
const activationWritePlanSchema = z.strictObject({
  schema: z.unknown(),
  binding: z.unknown(),
  use_digest: z.string().regex(DIGEST),
  history_path: z
    .string()
    .max(512)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  history_pre_sha256: z.union([z.null(), z.string().regex(DIGEST)]),
  history_sha256: z.string().regex(DIGEST),
  digest: z.string().regex(DIGEST),
});

export function validateObservedActivationUseWritePlan(
  value: CanonicalJsonValue | ObservedActivationUseWritePlan | undefined,
): ObservedActivationUseWritePlan {
  const plan = asRecord(value, 'observed activation use write plan');

  if (
    Object.keys(plan).length !== ACTIVATION_WRITE_PLAN_KEYS.size ||
    Object.keys(plan).some((key) => !ACTIVATION_WRITE_PLAN_KEYS.has(key)) ||
    plan.schema !== 'ObservedActivationUseWritePlan/v1'
  )
    fail('observed activation write plan shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const binding = validateObservedBinding(plan.binding);
  const parsed = activationWritePlanSchema.safeParse(plan);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('use_digest')) fail('observed use_digest invalid');

    if (failed.has('history_sha256')) fail('observed history_sha256 invalid');

    if (failed.has('digest')) fail('observed digest invalid');

    if (failed.has('history_pre_sha256')) fail('observed history preimage invalid');

    // path text failures map through the same guard; the pointer checks re-invoke in legacy order
    safePointer(plan.history_path, 'observed activation history path');

    // every schema issue maps above; this guard keeps the branch total
    fail('observed activation write plan shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  const historyPath = safePointer(plan.history_path, 'observed activation history path');

  if (!historyPath.endsWith('instruction-activation-history.jsonl'))
    fail('observed activation history path is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const { digest: supplied, ...body } = plan;

  if (supplied !== canonicalJsonDigest(body))
    fail('observed activation write plan digest is invalid', 'GAP-RESEARCH-DECISION-DIGEST-001');

  return {
    schema: 'ObservedActivationUseWritePlan/v1',
    binding,
    use_digest: parsed.data.use_digest,
    history_path: historyPath,
    history_pre_sha256: parsed.data.history_pre_sha256,
    history_sha256: parsed.data.history_sha256,
    digest: parsed.data.digest,
  };
}

export const EVIDENCE_CLASSES = ['Decision', 'Code', 'Static', 'Runtime', 'GAP'] as const;
export const COMPLETENESS_STATUSES = ['pass', 'blocked'] as const;
export const READINESS_STATUSES = ['ready', 'blocked', 'informational'] as const;
export const EXTERNAL_STATUSES = ['pass', 'blocked', 'not_required'] as const;

export type ResearchDecisionEvidenceClass = (typeof EVIDENCE_CLASSES)[number];

export type ResearchResultReadiness = (typeof READINESS_STATUSES)[number];

export interface ResearchSourceRef {
  readonly source_kind: 'internal' | 'external';
  readonly source_id: string;
  readonly locator: string;
  readonly title: string;
  readonly version_or_date?: string | null;
  readonly claim: string;
  readonly retrieved_at: string;
  readonly independence_group?: string | null;
  readonly digest?: string | null;
}

export interface ResearchFinding {
  readonly finding_id: string;
  readonly statement: string;
  readonly source_ids: readonly string[];
  readonly evidence_class: ResearchDecisionEvidenceClass;
  readonly status: 'confirmed' | 'tentative' | 'unknown';
}

export interface ResearchSynthesisFinding {
  readonly finding_id: string;
  readonly statement: string;
  readonly source_refs: readonly string[];
  readonly evidence_class: ResearchDecisionEvidenceClass;
  readonly status: 'confirmed' | 'tentative' | 'unknown';
}

export interface ResearchUncertainty {
  readonly uncertainty_id: string;
  readonly statement: string;
  readonly material: boolean;
}

export interface ResearchConflict {
  readonly conflict_id: string;
  readonly statement: string;
  readonly source_ids: readonly string[];
  readonly status: 'open' | 'reconciled' | 'accepted_unknown';
}

export interface ResearchSynthesisConflict {
  readonly conflict_id: string;
  readonly statement: string;
  readonly source_refs: readonly string[];
  readonly status: 'open' | 'reconciled' | 'accepted_unknown';
}

export interface ResearchOption {
  readonly option_id: string;
  readonly label: string;
  readonly description: string;
  readonly evidence_refs: readonly string[];
}

export interface ResearchRecommendation {
  readonly option_id: string;
  readonly rationale: string;
  readonly evidence_refs: readonly string[];
}

export interface ExternalValidation {
  readonly required: boolean;
  readonly source_count: number;
  readonly minimum_sources: number;
  readonly status: (typeof EXTERNAL_STATUSES)[number];

  readonly live_check?: boolean | null;
}

export interface RecordInstructionActivation {
  readonly use_id: string;
  readonly risk: 'low' | 'medium' | 'high';
  readonly phase: string;
  readonly lane: string;
  readonly trigger: string;
  readonly required_instruction_ids: readonly string[];
  readonly instruction_ids: readonly string[];
  readonly registry_digest: string;
  readonly source_digests: readonly { readonly instruction_id: string; readonly source_sha256: string }[];
}

export interface ResearchCompleteness {
  readonly status: (typeof COMPLETENESS_STATUSES)[number];
  readonly required_questions: readonly string[];
  readonly answered_questions: readonly string[];
  readonly missing_questions: readonly string[];
  readonly material_gaps: readonly string[];
  readonly external_validation: ExternalValidation;
}

export interface ResearchResult {
  readonly $schema?: string;
  readonly schema: 'ResearchResult/v1';
  readonly result_id: string;
  readonly work_item_id: string;
  readonly source_revision: string;
  readonly scope_id: string;
  readonly contour: string;
  readonly topic: string;
  readonly objective: string;
  readonly question: string;
  readonly source_refs: readonly ResearchSourceRef[];
  readonly findings: readonly ResearchFinding[];
  readonly uncertainties: readonly ResearchUncertainty[];
  readonly conflicts: readonly ResearchConflict[];
  readonly evidence_classes: readonly ResearchDecisionEvidenceClass[];
  readonly br_ids: readonly string[];
  readonly sr_ids: readonly string[];
  readonly ac_ids: readonly string[];
  readonly gap_ids: readonly string[];
  readonly options: readonly ResearchOption[];
  readonly recommendation: ResearchRecommendation | null;
  readonly completeness: ResearchCompleteness;
  readonly readiness: ResearchResultReadiness;
  readonly instruction_activation: RecordInstructionActivation;
  readonly actor: string;
  readonly pointer: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly digest: string;
}

export interface ResearchResultRef {
  readonly result_id: string;
  readonly digest: string;
}

export interface ResearchSynthesis {
  readonly $schema?: string;
  readonly schema: 'ResearchSynthesis/v1';
  readonly bundle_id: string;
  readonly work_item_id: string;
  readonly source_revision: string;
  readonly scope_id: string;
  readonly topic: string;
  readonly result_refs: readonly ResearchResultRef[];
  readonly findings: readonly ResearchSynthesisFinding[];
  readonly uncertainties: readonly ResearchUncertainty[];
  readonly conflicts: readonly ResearchSynthesisConflict[];
  readonly br_ids: readonly string[];
  readonly sr_ids: readonly string[];
  readonly ac_ids: readonly string[];
  readonly gap_ids: readonly string[];
  readonly options: readonly ResearchOption[];
  readonly recommendation: ResearchRecommendation | null;
  readonly completeness: ResearchCompleteness;
  readonly readiness: ResearchResultReadiness;
  readonly instruction_activation: RecordInstructionActivation;
  readonly actor: string;
  readonly pointer: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly digest: string;
}

// Host-state brand registry (moved verbatim from orchestration/mastra-session-ledger.ts,
// pilot B-D8; relocated here by B-D16-retry so the moved research validator cluster can
// brand-check store instances without a ledger value edge). The ledger module re-exports
// both names for their existing consumers.
const hostStateStoreRegistry = new WeakSet<object>();

export function registerHostStateStoreInstance(value: HostStateStore): void {
  hostStateStoreRegistry.add(value);
}

export function isRegisteredHostStateStore(value: unknown): value is HostStateStore {
  return isObjectValue(value) && value !== null && hostStateStoreRegistry.has(value);
}

const SOURCE_ID = /^[a-z0-9][a-z0-9._:-]{0,127}$/;

export const MAX_JSON_BYTES = 4 * 1024 * 1024;

export const CLASS_ORDER: Readonly<Record<ResearchDecisionActivationClass, number>> = Object.freeze({
  always_on: 0,
  lane_entry: 1,
  triggered_domain: 2,
  closure_reflection: 3,
});

const ACTIVE_CLASSES = ['always_on', 'lane_entry', 'triggered_domain', 'closure_reflection'] as const;

export const OPTION_STATUSES = ['considered', 'selected', 'rejected', 'deferred'] as const;

export const RECORD_KEYS = {
  result: new Set([
    '$schema',
    'schema',
    'result_id',
    'work_item_id',
    'source_revision',
    'scope_id',
    'contour',
    'topic',
    'objective',
    'question',
    'source_refs',
    'findings',
    'uncertainties',
    'conflicts',
    'evidence_classes',
    'br_ids',
    'sr_ids',
    'ac_ids',
    'gap_ids',
    'options',
    'recommendation',
    'completeness',
    'readiness',
    'instruction_activation',
    'actor',
    'pointer',
    'created_at',
    'updated_at',
    'digest',
  ]),
  synthesis: new Set([
    '$schema',
    'schema',
    'bundle_id',
    'work_item_id',
    'source_revision',
    'scope_id',
    'topic',
    'result_refs',
    'findings',
    'uncertainties',
    'conflicts',
    'br_ids',
    'sr_ids',
    'ac_ids',
    'gap_ids',
    'options',
    'recommendation',
    'completeness',
    'readiness',
    'instruction_activation',
    'actor',
    'pointer',
    'created_at',
    'updated_at',
    'digest',
  ]),
  decision: new Set([
    '$schema',
    'schema',
    'decision_id',
    'work_item_id',
    'source_revision',
    'scope_id',
    'decision_type',
    'statement',
    'context',
    'options',
    'selected_option_id',
    'rationale',
    'evidence_refs',
    'br_ids',
    'sr_ids',
    'ac_ids',
    'gap_ids',
    'authority',
    'status',
    'supersedes',
    'revisit',
    'instruction_activation',
    'actor',
    'pointer',
    'created_at',
    'updated_at',
    'digest',
  ]),
  registry: new Set([
    '$schema',
    'schema',
    'registry_id',
    'revision',
    'source_revision',
    'instructions',
    'updated_at',
    'digest',
  ]),
} as const;

const SOURCE_KEYS = new Set([
  'source_id',
  'source_kind',
  'locator',
  'title',
  'version_or_date',
  'claim',
  'retrieved_at',
  'independence_group',
  'digest',
]);

const RESULT_FINDING_KEYS = new Set(['finding_id', 'statement', 'source_ids', 'evidence_class', 'status']);

const SYNTHESIS_FINDING_KEYS = new Set(['finding_id', 'statement', 'source_refs', 'evidence_class', 'status']);

const UNCERTAINTY_KEYS = new Set(['uncertainty_id', 'statement', 'material']);

const RESULT_CONFLICT_KEYS = new Set(['conflict_id', 'statement', 'source_ids', 'status']);

const SYNTHESIS_CONFLICT_KEYS = new Set(['conflict_id', 'statement', 'source_refs', 'status']);

const OPTION_KEYS = new Set(['option_id', 'label', 'description', 'evidence_refs']);

const DECISION_OPTION_KEYS = new Set(['option_id', 'label', 'description', 'status', 'evidence_refs']);

const RECOMMENDATION_KEYS = new Set(['option_id', 'rationale', 'evidence_refs']);

const COMPLETENESS_KEYS = new Set([
  'status',
  'required_questions',
  'answered_questions',
  'missing_questions',
  'material_gaps',
  'external_validation',
]);

const EXTERNAL_KEYS = new Set(['required', 'source_count', 'minimum_sources', 'status', 'live_check']);

const RESULT_REF_KEYS = new Set(['result_id', 'digest']);

const KNOWN_TRIGGERS: ReadonlySet<string> = new Set([...RESEARCH_ACTIVATION_TRIGGERS, ...DECISION_ACTIVATION_TRIGGERS]);

const RECORD_ACTIVATION_KEYS = new Set([
  'use_id',
  'risk',
  'phase',
  'lane',
  'trigger',
  'required_instruction_ids',
  'instruction_ids',
  'registry_digest',
  'source_digests',
]);

export type ResearchDecisionActivationClass = (typeof ACTIVE_CLASSES)[number];

export interface ActivationContextInput {
  readonly intent?: unknown;
  readonly risk?: unknown;
  readonly lane?: unknown;
  readonly lifecycle_phase?: unknown;
  readonly phase?: unknown;
  readonly contour?: unknown;
  readonly scope_id?: unknown;
  readonly work_item_id?: unknown;
  readonly source_revision?: unknown;
  readonly artifact_kind?: unknown;
  readonly triggers?: unknown;
  readonly closeout?: unknown;
  readonly source_bindings?: unknown;
  readonly required_instruction_ids?: unknown;
}

export interface ActivationContext {
  readonly intent: string;
  readonly risk: string;
  readonly lane: string;
  readonly phase: string;
  readonly contour: string;
  readonly scope_id: string;
  readonly work_item_id: string;
  readonly source_revision: string;
  readonly artifact_kind: string;
  readonly triggers: readonly string[];
  readonly source_bindings: Readonly<Record<string, string | readonly string[]>>;
  readonly required_instruction_ids: readonly string[];
}

export interface InstructionBinding {
  readonly instruction_id: string;
  readonly revision: number;
  readonly owner: string;
  readonly activation_class: ResearchDecisionActivationClass;
  readonly source_path: string;
  readonly source_sha256: string;
  readonly summary_sha256: string;
  readonly output_schema: string;
  readonly privacy: ResearchDecisionInstruction['privacy'];
  readonly reason: string;
  readonly pointer: string;
  readonly payload: string;
  readonly context: { readonly lane: string; readonly phase: string; readonly trigger: string };
}

export interface InstructionActivationMissingGap {
  readonly code: 'GAP-INSTRUCTION-MISSING-001';
  readonly instruction_id: string;
  readonly blocking: true;
}

export interface InstructionActivationCompletenessGap {
  readonly code: 'GAP-INSTRUCTION-COMPLETENESS-001';
  readonly triggers: readonly string[];
  readonly blocking: true;
}

export type InstructionActivationGap = InstructionActivationMissingGap | InstructionActivationCompletenessGap;

export interface InstructionActivationResolution {
  readonly schema: 'InstructionActivationResolution/v1';
  readonly registry_id: string;
  readonly registry_revision: number;
  readonly registry_digest: string;
  readonly context_digest: string;
  readonly context: ActivationContext;
  readonly bindings: readonly InstructionBinding[];
  readonly gaps: readonly InstructionActivationGap[];
  readonly cache_status: 'cold' | 'hit' | 'refreshed';
  readonly deterministic_order: readonly string[];
}

export interface ResearchDecisionRecordOptions {
  readonly root?: string;
  readonly host_state?: HostStateStore;
  readonly expected_maintenance_generation?: number;
  readonly expectedDigest?: string;
  readonly expected_digest?: string;
  readonly expectedRevision?: number;
  readonly work_item_id?: string;
  readonly source_revision?: string;
  readonly scope_id?: string;
  readonly authority_checkpoint_path?: string;
  readonly write_cache?: boolean;
}

export function requireResearchWriteGate(options: ResearchDecisionRecordOptions, root: string) {
  if (
    !isRegisteredHostStateStore(options.host_state) ||
    !Number.isSafeInteger(options.expected_maintenance_generation) ||
    options.expected_maintenance_generation! < 0
  )
    fail('trusted host working mutation binding required', 'GAP-RESEARCH-DECISION-HOST-001');

  try {
    options.host_state.assertWorkingRepositoryRoot(root);
  } catch {
    fail('trusted host repository binding is foreign', 'GAP-RESEARCH-DECISION-HOST-001');
  }

  return { store: options.host_state, generation: options.expected_maintenance_generation! };
}

export interface DecisionValidationContext {
  readonly root: string;
  readonly feature: ResearchDecisionConfig;
  readonly authority_checkpoint_path: string | undefined;
  readonly evidence_stack?: ReadonlySet<string>;
  readonly current_record_path?: string;
  readonly activation_history_direct_read?: boolean;
}

export function requiredResearchRoot(options: ResearchDecisionRecordOptions): string {
  if (!(isStringValue(options.root) && path.isAbsolute(options.root)))
    fail('research record root must be an absolute path', 'GAP-RESEARCH-ROOT-001');

  return path.resolve(options.root);
}

function cloneJson(value: InstructionRegistry): JsonRecord {
  assertCanonicalJsonValue(value);

  return asRecord(JSON.parse(canonicalJson(value)), 'value');
}

function frozen<T>(value: T): T {
  return freezeJsonValue(value);
}

export const digest = canonicalJsonDigest;

export const sha256 = sha256Hex;

export function optionalText(value: CanonicalJsonValue | undefined, name: string, maximum: number): string | null {
  return value === null || value === undefined ? null : text(value, name, maximum);
}

export function denseArray(value: CanonicalJsonValue | undefined, name: string): void {
  if (
    Array.isArray(value) &&
    Array.from({ length: value.length }, (_, index) => index).some((index) => !Object.hasOwn(value, index))
  )
    fail(name + ' contains sparse holes', 'GAP-RESEARCH-DECISION-ARRAY-001');
}

function uniqueIdentifier(seen: Set<string>, identifier: string, message: string): void {
  if (seen.has(identifier)) fail(message);
  seen.add(identifier);
}

function rejectUnprovenEvidenceClass(value: string, name: string): void {
  if (value === 'Runtime' || value === 'Decision')
    fail(name + ' requires an attributable canonical receipt', 'GAP-RESEARCH-EVIDENCE-PROVENANCE-001');
}

export function safeSegment(value: CanonicalJsonValue, name: string): string {
  const result = text(value, name, 256);

  const unsafe =
    path.isAbsolute(result) ||
    result.includes('/') ||
    result.includes('\\') ||
    result.includes(':') ||
    result === '.' ||
    result === '..' ||
    result.startsWith('..') ||
    /[. ]$/.test(result) ||
    /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(result);

  if (unsafe) fail(name + ' unsafe', 'GAP-RESEARCH-DECISION-PATH-001');

  return result;
}

export function rawSha256(value: string | Buffer): string {
  const bytes = isStringValue(value) ? Buffer.from(value, 'utf8') : value;

  return sha256Hex(bytes);
}

export function repositoryAccess(root: string): SafeRepositoryAccess {
  return requireSafeRepositoryAccess(path.resolve(root));
}

function containedPath(root: string, relative: string, label: string): string {
  const safeRoot = path.resolve(root);
  const target = resolveConfigPath(safeRoot, relative, label);
  const relativeTarget = path.relative(safeRoot, target);

  const escapes =
    relativeTarget === '..' || relativeTarget.startsWith('..' + path.sep) || path.isAbsolute(relativeTarget);

  if (escapes) fail(label + ' escapes repository root', 'GAP-RESEARCH-DECISION-PATH-001');

  return target;
}

export function ensureDirectory(root: string, relative: string): string {
  const normalized = relative === '.' ? '' : relative;
  repositoryAccess(root).ensureDirectory(normalized, 'record directory');

  return containedPath(root, relative, 'record directory');
}

function missingFile(relative: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = Object.assign(new Error('file is missing: ' + relative), { code: 'ENOENT' });

  return error;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- classifies a caught value, which has no type before this check.
export function hasErrorCode(error: unknown): boolean {
  return (
    ((isObjectValue(error) && error !== null) || error instanceof Function) &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

export function readJson(root: string, relative: string): JsonRecord {
  const access = repositoryAccess(root);

  if (!access.fileExists(relative, 'record path')) throw missingFile(relative);
  const content = access.readText(relative, 'record path');

  if (Buffer.byteLength(content, 'utf8') > MAX_JSON_BYTES)
    fail('invalid JSON source: ' + relative, 'GAP-RESEARCH-DECISION-SOURCE-001');

  try {
    return asRecord(JSON.parse(content), relative);
  } catch (error) {
    if (error instanceof ResearchDecisionError) throw error;
    fail('invalid JSON source: ' + relative, 'GAP-RESEARCH-DECISION-SOURCE-001');
  }
}

function writeAtomic(root: string, relative: string, content: string): void {
  if (Buffer.byteLength(content, 'utf8') > MAX_JSON_BYTES)
    fail('canonical JSON source exceeds byte bound', 'GAP-RESEARCH-DECISION-SOURCE-BOUND-001');
  const directory = path.posix.dirname(relative);
  ensureDirectory(root, directory === '.' ? '.' : directory);
  const access = repositoryAccess(root);

  if (access.fileExists(relative, 'record path')) {
    const expectedHash = rawSha256(access.readBytes(relative, 'record path'));
    access.replaceAtomic(relative, expectedHash, content, 'record path');
  } else {
    access.writeExclusive(relative, content, 'record path');
  }
}

function withLock<T>(root: string, relative: string, callback: () => T): T {
  const lockRelative = relative + '.lock';
  ensureDirectory(root, path.posix.dirname(lockRelative));

  return repositoryAccess(root).withExclusiveLock(lockRelative, 'record lock', callback);
}

export function optionIds(
  value: CanonicalJsonValue | undefined,
  name: string,
  decision: boolean,
  evidenceIds?: ReadonlySet<string>,
): Set<string> {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) fail(name + ' invalid');
  denseArray(value, name);
  const seen = new Set<string>();
  value.forEach((item) => {
    const option = asRecord(item, name + ' option');
    exactKeys(option, decision ? DECISION_OPTION_KEYS : OPTION_KEYS, name + ' option');
    const optionId = id(option.option_id, name + ' option_id');

    if (seen.has(optionId)) fail(name + ' contains duplicate option_id');
    seen.add(optionId);
    text(option.label, name + ' label', 256);
    text(option.description, name + ' description', 4096);

    if (!Object.hasOwn(option, 'evidence_refs'))
      fail(name + ' option evidence_refs is required', 'GAP-RESEARCH-DECISION-SCHEMA-001');
    const evidenceRefs = strings(option.evidence_refs, name + ' evidence_refs', 64, 0, 512);

    if (evidenceIds && evidenceRefs.some((sourceId) => !evidenceIds.has(sourceId)))
      fail(name + ' evidence_refs contains unknown source', 'GAP-RESEARCH-REFERENCE-001');

    if (decision) enumValue(option.status, OPTION_STATUSES, name + ' status');
  });

  return seen;
}

// the strict schema owns the own-field structure, staged by the imperative cross-field gates: the head fields
// (source_id, source_kind, locator) are proven before the whitespace/URL/independence gates, and the tail fields
// (title, claim, retrieved_at, version_or_date, digest) after the source_id uniqueness gate; the cross-field gates,
// the uniqueness gate and the privacy/date re-checks stay imperative at their legacy positions
function sourceRefTextFieldSchema(maximum: number) {
  return z
    .string()
    .max(maximum)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v));
}

const sourceRefHeadSchema = z.strictObject({
  source_id: z.string().regex(SOURCE_ID),
  source_kind: z.enum(['internal', 'external']),
  locator: sourceRefTextFieldSchema(2048),
  // the tail fields are not checked at the head stage; they carry through as optional unknowns so the strict key set holds
  title: z.unknown().optional(),
  version_or_date: z.unknown().optional(),
  claim: z.unknown().optional(),
  retrieved_at: z.unknown().optional(),
  independence_group: z.unknown().optional(),
  digest: z.unknown().optional(),
});

const sourceRefTailSchema = z.strictObject({
  source_id: z.unknown().optional(),
  source_kind: z.unknown().optional(),
  locator: z.unknown().optional(),
  title: sourceRefTextFieldSchema(512),
  version_or_date: sourceRefTextFieldSchema(256).nullish(),
  claim: sourceRefTextFieldSchema(4096),
  // the schema proves only the basic text shape; the compound date guards re-invoke for the timestamp and future gates
  retrieved_at: sourceRefTextFieldSchema(64),
  independence_group: z.unknown().optional(),
  digest: z.string().regex(DIGEST).nullish(),
});

function failSourceTextField(name: string, secret: boolean): never {
  if (secret) fail(name + ' contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  fail(name + ' invalid');
}

function validateSources(value: CanonicalJsonValue | undefined): Set<string> {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) fail('source_refs invalid');
  denseArray(value, 'source_refs');
  const ids = new Set<string>();
  const externalLocators = new Set<string>();
  const externalGroups = new Set<string>();
  value.forEach((item) => {
    const source = asRecord(item, 'source ref');
    exactKeys(source, SOURCE_KEYS, 'source ref');

    const head = sourceRefHeadSchema.safeParse(source);

    if (!head.success) {
      const failed = new Set(head.error.issues.map((issue) => String(issue.path[0])));

      // first issue by legacy field order maps to the legacy message and code
      if (failed.has('source_id')) fail('source_id invalid');

      if (failed.has('source_kind')) fail('source_kind invalid');

      const locatorSecret = bindingTextBasicValid(source.locator, 2048) && sensitiveMaterial(source.locator);

      if (failed.has('locator') || locatorSecret) failSourceTextField('source locator', locatorSecret);

      // every schema issue maps above; this guard keeps the branch total
      fail('source ref shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
    }

    const sourceId = head.data.source_id;
    const sourceKind = head.data.source_kind;
    const locator = head.data.locator;

    // the schema proved the head own-field basic text shape; the locator privacy gate re-invokes at its legacy position
    if (sensitiveMaterial(locator))
      fail('source locator contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

    if (locator !== locator.trim())
      fail('source locator contains surrounding whitespace', 'GAP-WVP-SOURCE-LOCATOR-001');
    const httpLocator = /^https?:\/\//i.test(locator);

    if (httpLocator && sourceKind !== 'external')
      fail('external URL source must be typed external', 'GAP-WVP-SOURCE-TYPE-001');

    if (sourceKind === 'external') {
      let parsed: URL | undefined;

      try {
        parsed = new URL(locator);
      } catch {
        parsed = undefined;
      }

      if (
        !parsed ||
        parsed.protocol.toLowerCase() !== 'https:' ||
        !parsed.hostname ||
        parsed.username ||
        parsed.password
      )
        fail('external source locator must be a valid HTTPS URL', 'GAP-WVP-SOURCE-LOCATOR-001');

      if (externalLocators.has(locator)) fail('external source locators must be distinct', 'GAP-WVP-INDEPENDENCE-001');
      externalLocators.add(locator);
      const group = optionalText(source.independence_group, 'source independence_group', 256);

      if (group === null) fail('external source independence_group is required', 'GAP-WVP-INDEPENDENCE-001');

      if (externalGroups.has(group))
        fail('external source independence groups must be distinct', 'GAP-WVP-INDEPENDENCE-001');
      externalGroups.add(group);
    } else {
      optionalText(source.independence_group, 'source independence_group', 256);
    }

    uniqueIdentifier(ids, sourceId, 'source refs contain duplicate source_id');

    const tail = sourceRefTailSchema.safeParse(source);

    if (!tail.success) {
      const failed = new Set(tail.error.issues.map((issue) => String(issue.path[0])));

      // first issue by legacy field order maps to the legacy message and code
      const titleSecret = bindingTextBasicValid(source.title, 512) && sensitiveMaterial(source.title);

      if (failed.has('title') || titleSecret) failSourceTextField('source title', titleSecret);

      const claimSecret = bindingTextBasicValid(source.claim, 4096) && sensitiveMaterial(source.claim);

      if (failed.has('claim') || claimSecret) failSourceTextField('source claim', claimSecret);

      if (failed.has('retrieved_at')) {
        const retrievedAtSecret =
          bindingTextBasicValid(source.retrieved_at, 64) && sensitiveMaterial(source.retrieved_at);

        if (retrievedAtSecret)
          fail('source retrieved_at contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

        fail('source retrieved_at invalid');
      }

      // the compound date guards re-invoke in legacy order; the schema proved only the basic text shape
      date(source.retrieved_at, 'source retrieved_at');

      const versionSecret =
        source.version_or_date !== null &&
        source.version_or_date !== undefined &&
        bindingTextBasicValid(source.version_or_date, 256) &&
        sensitiveMaterial(source.version_or_date);

      if (failed.has('version_or_date') || versionSecret) failSourceTextField('source version_or_date', versionSecret);

      if (failed.has('digest')) fail('source digest invalid');

      // every schema issue maps above; this guard keeps the branch total
      fail('source ref shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
    }

    // the schema proved the tail own-field structure; the privacy and date gates re-invoke at their legacy positions
    text(source.title, 'source title', 512);
    text(source.claim, 'source claim', 4096);
    date(source.retrieved_at, 'source retrieved_at');
    optionalText(source.version_or_date, 'source version_or_date', 256);
  });

  return ids;
}

// the strict schema owns the own-field structure, staged by the includeQuestion flag; the record is the
// wrapper's superset, so the projection carries the own-field key set and the schema selection stages it; the
// delegates re-invoke at their legacy positions for the checks the schema cannot express
function commonBindingsProjection(record: JsonRecord) {
  return {
    work_item_id: record.work_item_id,
    source_revision: record.source_revision,
    scope_id: record.scope_id,
    contour: record.contour,
    topic: record.topic,
    objective: record.objective,
    question: record.question,
    br_ids: record.br_ids,
    sr_ids: record.sr_ids,
    ac_ids: record.ac_ids,
    gap_ids: record.gap_ids,
    actor: record.actor,
    pointer: record.pointer,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

function commonBindingsTextFieldSchema(maximum: number) {
  return z
    .string()
    .max(maximum)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v));
}

const commonBindingsIdListSchema = z.array(commonBindingsTextFieldSchema(512)).max(32);

const commonBindingsBaseSchema = z.strictObject({
  work_item_id: commonBindingsTextFieldSchema(256),
  source_revision: commonBindingsTextFieldSchema(2048),
  scope_id: commonBindingsTextFieldSchema(512),
  // the question-stage fields are not checked at the false stage; the projection always carries the key set
  contour: z.unknown(),
  topic: commonBindingsTextFieldSchema(512),
  objective: z.unknown(),
  question: z.unknown(),
  br_ids: commonBindingsIdListSchema,
  sr_ids: commonBindingsIdListSchema,
  ac_ids: commonBindingsIdListSchema,
  gap_ids: commonBindingsIdListSchema,
  actor: commonBindingsTextFieldSchema(256),
  pointer: commonBindingsTextFieldSchema(512),
  created_at: commonBindingsTextFieldSchema(64),
  updated_at: commonBindingsTextFieldSchema(64),
});

const commonBindingsQuestionSchema = z.strictObject({
  work_item_id: commonBindingsTextFieldSchema(256),
  source_revision: commonBindingsTextFieldSchema(2048),
  scope_id: commonBindingsTextFieldSchema(512),
  contour: commonBindingsTextFieldSchema(512),
  topic: commonBindingsTextFieldSchema(512),
  objective: commonBindingsTextFieldSchema(4096),
  question: commonBindingsTextFieldSchema(4096),
  br_ids: commonBindingsIdListSchema,
  sr_ids: commonBindingsIdListSchema,
  ac_ids: commonBindingsIdListSchema,
  gap_ids: commonBindingsIdListSchema,
  actor: commonBindingsTextFieldSchema(256),
  pointer: commonBindingsTextFieldSchema(512),
  created_at: commonBindingsTextFieldSchema(64),
  updated_at: commonBindingsTextFieldSchema(64),
});

function failCommonBindingsTextField(name: string, secret: boolean): never {
  if (secret) fail(name + ' contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  fail(name + ' invalid');
}

// the strict schema proved the own-field structure; the failure branch maps the first issue by legacy field
// order and re-invokes the remaining delegates at their legacy positions; the success path re-invokes the
// same delegates unchanged
function validateCommonBindings(record: JsonRecord, includeQuestion: boolean): void {
  const parsed = includeQuestion
    ? commonBindingsQuestionSchema.safeParse(commonBindingsProjection(record))
    : commonBindingsBaseSchema.safeParse(commonBindingsProjection(record));

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('work_item_id')) fail('work_item_id invalid');

    const workItemSecret = bindingTextBasicValid(record.work_item_id, 256) && sensitiveMaterial(record.work_item_id);

    if (failed.has('work_item_id') || workItemSecret) failCommonBindingsTextField('work_item_id', workItemSecret);

    if (failed.has('source_revision')) fail('source_revision invalid');

    const sourceRevisionSecret =
      bindingTextBasicValid(record.source_revision, 2048) && sensitiveMaterial(record.source_revision);

    if (failed.has('source_revision') || sourceRevisionSecret)
      failCommonBindingsTextField('source_revision', sourceRevisionSecret);

    if (failed.has('scope_id')) fail('scope_id invalid');

    const scopeIdSecret = bindingTextBasicValid(record.scope_id, 512) && sensitiveMaterial(record.scope_id);

    if (failed.has('scope_id') || scopeIdSecret) failCommonBindingsTextField('scope_id', scopeIdSecret);

    if (includeQuestion) {
      if (failed.has('contour')) fail('contour invalid');

      const contourSecret = bindingTextBasicValid(record.contour, 512) && sensitiveMaterial(record.contour);

      if (failed.has('contour') || contourSecret) failCommonBindingsTextField('contour', contourSecret);

      if (failed.has('topic')) fail('topic invalid');

      const topicSecret = bindingTextBasicValid(record.topic, 512) && sensitiveMaterial(record.topic);

      if (failed.has('topic') || topicSecret) failCommonBindingsTextField('topic', topicSecret);

      if (failed.has('objective')) fail('objective invalid');

      const objectiveSecret = bindingTextBasicValid(record.objective, 4096) && sensitiveMaterial(record.objective);

      if (failed.has('objective') || objectiveSecret) failCommonBindingsTextField('objective', objectiveSecret);

      if (failed.has('question')) fail('question invalid');

      const questionSecret = bindingTextBasicValid(record.question, 4096) && sensitiveMaterial(record.question);

      if (failed.has('question') || questionSecret) failCommonBindingsTextField('question', questionSecret);
    } else {
      if (failed.has('topic')) fail('topic invalid');

      const topicSecret = bindingTextBasicValid(record.topic, 512) && sensitiveMaterial(record.topic);

      if (failed.has('topic') || topicSecret) failCommonBindingsTextField('topic', topicSecret);
    }

    // the id-list privacy and duplicate checks re-invoke at their legacy positions; bound issues map above
    if (failed.has('br_ids')) fail('br_ids invalid');
    strings(record.br_ids, 'br_ids', 32, 0, 512);

    if (failed.has('sr_ids')) fail('sr_ids invalid');
    strings(record.sr_ids, 'sr_ids', 32, 0, 512);

    if (failed.has('ac_ids')) fail('ac_ids invalid');
    strings(record.ac_ids, 'ac_ids', 32, 0, 512);

    if (failed.has('gap_ids')) fail('gap_ids invalid');
    strings(record.gap_ids, 'gap_ids', 32, 0, 512);

    if (failed.has('actor')) fail('actor invalid');
    safeActor(record.actor);

    if (failed.has('pointer')) fail('pointer invalid');
    safePointer(record.pointer);

    if (failed.has('created_at')) fail('created_at invalid');
    const created = date(record.created_at, 'created_at');

    if (failed.has('updated_at')) fail('updated_at invalid');
    const updated = date(record.updated_at, 'updated_at');

    const updatedTimestamp = rfc3339TimestampMilliseconds(updated);
    const createdTimestamp = rfc3339TimestampMilliseconds(created);

    if (updatedTimestamp === null || createdTimestamp === null || updatedTimestamp < createdTimestamp)
      fail('updated_at precedes created_at');

    // every schema issue maps above; this guard keeps the branch total
    fail('common bindings shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // the schema proved the own-field structure; the delegates re-invoke at their legacy positions
  text(record.work_item_id, 'work_item_id', 256);
  text(record.source_revision, 'source_revision', 2048);
  text(record.scope_id, 'scope_id', 512);

  if (includeQuestion) {
    text(record.contour, 'contour', 512);
    text(record.topic, 'topic', 512);
    text(record.objective, 'objective', 4096);
    text(record.question, 'question', 4096);
  } else {
    text(record.topic, 'topic', 512);
  }

  strings(record.br_ids, 'br_ids', 32, 0, 512);
  strings(record.sr_ids, 'sr_ids', 32, 0, 512);
  strings(record.ac_ids, 'ac_ids', 32, 0, 512);
  strings(record.gap_ids, 'gap_ids', 32, 0, 512);
  safeActor(record.actor);
  safePointer(record.pointer);
  const created = date(record.created_at, 'created_at');
  const updated = date(record.updated_at, 'updated_at');
  const updatedTimestamp = rfc3339TimestampMilliseconds(updated);
  const createdTimestamp = rfc3339TimestampMilliseconds(created);

  if (updatedTimestamp === null || createdTimestamp === null || updatedTimestamp < createdTimestamp)
    fail('updated_at precedes created_at');
}

// the pre-parse gates own the shape and the strict key set exactly as legacy runs them, and the live_check
// presence gate keeps its legacy position ahead of every field check; the strict schema then keeps the five
// own-field materials exact -- the required boolean, the two bounded integer counts, the status enum and the
// live_check null-or-boolean membership -- with each field mapped to its distinct legacy message in legacy field
// order; the evidence subtree (requirement, declared count, minimum sources, independence groups, live check)
// stays imperative at identical positions
const externalCountSchema = z.number().int().min(0).max(64);

const externalValidationSchema = z.strictObject({
  required: z.boolean(),
  source_count: externalCountSchema,
  minimum_sources: externalCountSchema,
  status: z.enum(EXTERNAL_STATUSES),
  live_check: z.union([z.null(), z.boolean()]),
});

function parseExternalValidation(external: CanonicalJsonValue | undefined) {
  const value = asRecord(external, 'external_validation');
  exactKeys(value, EXTERNAL_KEYS, 'external_validation');

  if (!Object.hasOwn(value, 'live_check'))
    fail('external_validation.live_check is required', 'GAP-RESEARCH-DECISION-SCHEMA-001');

  const parsed = externalValidationSchema.safeParse(value);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('required')) fail('external_validation bounds invalid');

    if (failed.has('source_count')) fail('external_validation bounds invalid');

    if (failed.has('minimum_sources')) fail('external_validation bounds invalid');

    if (failed.has('status')) fail('external_validation.status invalid');

    if (failed.has('live_check')) fail('external_validation.live_check invalid');

    // every schema issue maps above; this guard keeps the branch total
    fail('external_validation shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  const liveCheckValue: unknown = value.live_check;

  const externalValidation: ExternalValidation = {
    required: parsed.data.required,
    source_count: parsed.data.source_count,
    minimum_sources: parsed.data.minimum_sources,
    status: parsed.data.status,
    ...(liveCheckValue === null
      ? { live_check: null }
      : isBooleanValue(liveCheckValue)
        ? { live_check: liveCheckValue }
        : {}),
  };

  return { value, status: parsed.data.status, externalValidation };
}

function externalSourceRefs(record: JsonRecord): JsonRecord[] | null {
  return Array.isArray(record.source_refs) ? record.source_refs.map((source) => asRecord(source, 'source ref')) : null;
}

function externalActivationTrigger(record: JsonRecord): string {
  return isPlainRecord(record.instruction_activation) ? (scalarText(record.instruction_activation.trigger) ?? '') : '';
}

function externalTopic(record: JsonRecord, activationTrigger: string): string {
  return (
    text(record.topic, 'topic', 512) +
    ' ' +
    (optionalText(record.contour, 'contour', 512) ?? '') +
    ' ' +
    (optionalText(record.objective, 'objective', 4096) ?? '') +
    ' ' +
    (optionalText(record.question, 'question', 4096) ?? '') +
    ' ' +
    activationTrigger
  );
}

function countedExternalSources(
  sourceRefs: JsonRecord[] | null,
  externalSources: JsonRecord[],
  externalSignal: boolean,
): JsonRecord[] | null {
  return sourceRefs === null ? null : externalSignal ? externalSources : sourceRefs;
}

function externalValidationContext(record: JsonRecord) {
  const sourceRefs = externalSourceRefs(record);
  const externalSources = sourceRefs?.filter((source) => source.source_kind === 'external') ?? [];
  const activationTrigger = externalActivationTrigger(record);
  const topic = externalTopic(record, activationTrigger);

  const externalSignal =
    externalSources.length > 0 || ['external_fact', 'api_assumption', 'provider_change'].includes(activationTrigger);

  const countedSources = countedExternalSources(sourceRefs, externalSources, externalSignal);

  return { countedSources, activationTrigger, externalSignal, topic };
}

function assertExternalRequirement(
  value: JsonRecord,
  status: ExternalValidation['status'],
  externalSignal: boolean,
): void {
  if (externalSignal && (value.required !== true || status === 'not_required'))
    fail('external research requires web validation', 'GAP-WVP-REQUIRED-001');
}

function externalMinimum(value: JsonRecord, topic: string): number {
  return value.required
    ? /security|architecture|compliance/i.test(topic)
      ? 3
      : Math.max(2, Number(value.minimum_sources))
    : Number(value.minimum_sources);
}

function assertExternalDeclaredCount(value: JsonRecord, countedSources: JsonRecord[] | null): void {
  if (value.required && countedSources !== null && Number(value.source_count) !== countedSources.length)
    fail('external_validation source_count does not match counted sources', 'GAP-WVP-SOURCE-COUNT-001');
}

function passingRequiredExternal(value: JsonRecord, status: ExternalValidation['status']): boolean {
  return Boolean(value.required && status === 'pass');
}

function assertExternalMinimum(value: JsonRecord, countedSources: JsonRecord[] | null, minimum: number): void {
  const sourceCount = countedSources === null ? Number(value.source_count) : countedSources.length;

  if (sourceCount < minimum) fail('web validation requires more independent sources', 'GAP-WVP-SOURCE-COUNT-001');
}

function assertExternalGroups(countedSources: JsonRecord[], minimum: number): void {
  const groups = new Set(
    countedSources.map((source) => researchKey.parse(source.independence_group || source.source_id)),
  ).size;

  if (groups < minimum) fail('web validation requires independent source groups', 'GAP-WVP-INDEPENDENCE-001');
}

function assertPassingExternalEvidence(
  value: JsonRecord,
  status: ExternalValidation['status'],
  countedSources: JsonRecord[] | null,
  minimum: number,
): void {
  if (!passingRequiredExternal(value, status)) return;
  assertExternalMinimum(value, countedSources, minimum);

  if (countedSources !== null) assertExternalGroups(countedSources, minimum);
}

function assertExternalLiveCheck(
  value: JsonRecord,
  status: ExternalValidation['status'],
  activationTrigger: string,
): void {
  if (
    passingRequiredExternal(value, status) &&
    value.live_check !== true &&
    ['api_assumption', 'provider_change'].includes(activationTrigger)
  )
    fail('live API/provider check required', 'GAP-WVP-LIVE-CHECK-001');
}

function validateExternalEvidence(
  value: JsonRecord,
  status: ExternalValidation['status'],
  context: ReturnType<typeof externalValidationContext>,
): void {
  const { countedSources, activationTrigger, externalSignal, topic } = context;
  assertExternalRequirement(value, status, externalSignal);
  const minimum = externalMinimum(value, topic);
  assertExternalDeclaredCount(value, countedSources);
  assertPassingExternalEvidence(value, status, countedSources, minimum);
  assertExternalLiveCheck(value, status, activationTrigger);
}

function validateExternal(record: JsonRecord, external: CanonicalJsonValue | undefined): ExternalValidation {
  const { value, status, externalValidation } = parseExternalValidation(external);
  validateExternalEvidence(value, status, externalValidationContext(record));

  return externalValidation;
}

function assertRequiredResearchQuestion(record: JsonRecord, required: ReadonlySet<string>): void {
  if (record.schema === 'ResearchResult/v1' && !required.has(text(record.question, 'question', 4096)))
    fail('research result question is missing from completeness.required_questions', 'GAP-RESEARCH-COMPLETENESS-001');
}

function assertQuestionAccounting(
  required: ReadonlySet<string>,
  answered: ReadonlySet<string>,
  missing: readonly string[],
): void {
  if (
    [...answered].some((question) => missing.includes(question)) ||
    [...required].some((question) => !answered.has(question) && !missing.includes(question))
  )
    fail('completeness question coverage is incomplete', 'GAP-RESEARCH-COMPLETENESS-001');
}

function completenessQuestionCoverage(record: JsonRecord, completeness: JsonRecord) {
  const required = new Set(strings(completeness.required_questions, 'required_questions', 64, 0, 4096));
  assertRequiredResearchQuestion(record, required);
  const answered = new Set(strings(completeness.answered_questions, 'answered_questions', 64, 0, 4096));
  const missing = strings(completeness.missing_questions, 'missing_questions', 64, 0, 4096);
  const gaps = strings(completeness.material_gaps, 'material_gaps', 64, 0, 512);
  assertQuestionAccounting(required, answered, missing);

  return { missing, gaps };
}

function hasOpenConflict(record: JsonRecord): boolean {
  return (
    Array.isArray(record.conflicts) && record.conflicts.some((item) => isPlainRecord(item) && item.status === 'open')
  );
}

function hasUnknownEvidence(record: JsonRecord): boolean {
  return (
    (Array.isArray(record.findings) &&
      record.findings.some(
        (item) => isPlainRecord(item) && (item.status === 'unknown' || item.evidence_class === 'GAP'),
      )) ||
    (Array.isArray(record.uncertainties) &&
      record.uncertainties.some((item) => isPlainRecord(item) && item.material === true))
  );
}

function assertNoUnresolvedCompleteness(completeness: JsonRecord, unresolved: boolean): void {
  if (completeness.status === 'pass' && unresolved)
    fail('completeness pass contains unresolved gaps', 'GAP-RESEARCH-COMPLETENESS-001');
}

function completenessSupportsReadiness(completeness: JsonRecord, external: ExternalValidation): boolean {
  return completeness.status === 'pass' && (!external.required || external.status === 'pass');
}

function assertCompletenessReadiness(
  record: JsonRecord,
  completeness: JsonRecord,
  external: ExternalValidation,
  unresolved: boolean,
): void {
  assertNoUnresolvedCompleteness(completeness, unresolved);

  if (record.readiness === 'ready' && !completenessSupportsReadiness(completeness, external))
    fail('research readiness is not supported by completeness', 'GAP-RESEARCH-READINESS-001');
}

// the pre-parse gates own the record shape and the strict key set exactly as legacy runs them; the strict schema
// keeps the own-field material exact -- the status enum and the four bounded question/gap array shapes, each item
// matching the strings gate's trim, newline, length and sensitive-material rules; the strings gate re-invokes
// verbatim inside the question-coverage delegate for the uniqueness rule and its distinct duplicates message, and
// the accounting, external subtree, unresolved signal and readiness gate stay imperative at identical positions
const completenessQuestionSchema = z
  .string()
  .max(4096)
  .refine((value) => value.trim().length > 0 && !/[\r\n]/u.test(value) && !sensitiveMaterial(value));

const completenessGapSchema = z
  .string()
  .max(512)
  .refine((value) => value.trim().length > 0 && !/[\r\n]/u.test(value) && !sensitiveMaterial(value));

const completenessSchema = z.strictObject({
  status: z.enum(COMPLETENESS_STATUSES),
  required_questions: z.array(completenessQuestionSchema).max(64),
  answered_questions: z.array(completenessQuestionSchema).max(64),
  missing_questions: z.array(completenessQuestionSchema).max(64),
  material_gaps: z.array(completenessGapSchema).max(64),
  external_validation: z.unknown().optional(),
});

function validateCompleteness(record: JsonRecord): void {
  const completeness = asRecord(record.completeness, 'completeness');
  exactKeys(completeness, COMPLETENESS_KEYS, 'completeness');

  const parsed = completenessSchema.safeParse(completeness);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('status')) fail('completeness.status invalid');

    if (failed.has('required_questions')) fail('required_questions invalid');

    if (failed.has('answered_questions')) fail('answered_questions invalid');

    if (failed.has('missing_questions')) fail('missing_questions invalid');

    if (failed.has('material_gaps')) fail('material_gaps invalid');

    // every schema issue maps above; this guard keeps the branch total
    fail('completeness shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // the schema proved the own-field shape; the question-coverage accounting, external subtree, unresolved signal
  // and readiness gate re-invoke at their legacy positions
  const { missing, gaps } = completenessQuestionCoverage(record, completeness);
  const external = validateExternal(record, completeness.external_validation);
  const unresolved = missing.length > 0 || gaps.length > 0 || hasOpenConflict(record) || hasUnknownEvidence(record);
  assertCompletenessReadiness(record, completeness, external, unresolved);
}

// the readiness gate stays imperative at its legacy position: it owns the early return for every non-ready
// record exactly as legacy runs it; the strict schema keeps the three binding-list own-field checks exact
// (each list must be a non-empty array, elements unrestricted); all three issues share the single legacy
// message and code, so the failure branch maps unconditionally and stays total
const readyTraceBindingsSchema = z.strictObject({
  br_ids: z.array(z.unknown()).min(1),
  sr_ids: z.array(z.unknown()).min(1),
  ac_ids: z.array(z.unknown()).min(1),
});

function validateReadyTrace(record: JsonRecord): void {
  if (record.readiness !== 'ready') return;

  const parsed = readyTraceBindingsSchema.safeParse({
    br_ids: record.br_ids,
    sr_ids: record.sr_ids,
    ac_ids: record.ac_ids,
  });

  if (!parsed.success) fail('ready research requires BR/SR/AC bindings', 'GAP-RESEARCH-TRACE-001');
}

function activationUseMatchesResolution(
  use: ActivationUse,
  context: ActivationContext,
  resolution: InstructionActivationResolution,
): boolean {
  const expectedSourceDigests = resolution.bindings.map((binding) => ({
    instruction_id: binding.instruction_id,
    source_sha256: binding.source_sha256,
  }));

  return (
    use.work_item_id === context.work_item_id &&
    use.source_revision === context.source_revision &&
    use.scope_id === context.scope_id &&
    use.registry_digest === resolution.registry_digest &&
    use.risk === context.risk &&
    use.phase === context.phase &&
    use.lane === context.lane &&
    use.trigger === (context.triggers[0] ?? 'always_on') &&
    canonicalJson(use.required_instruction_ids) === canonicalJson(context.required_instruction_ids) &&
    canonicalJson(use.instruction_ids) === canonicalJson(resolution.deterministic_order) &&
    canonicalJson(use.source_digests) === canonicalJson(expectedSourceDigests)
  );
}

export function validateRecordInstructionActivation(
  record: JsonRecord,
  context?: DecisionValidationContext,
): asserts record is JsonRecord & { readonly instruction_activation: RecordInstructionActivation } {
  const activation = asRecord(record.instruction_activation, 'instruction activation');
  const isDecision = record.schema === 'DecisionRecord/v1';
  const label = isDecision ? 'decision instruction activation' : 'research instruction activation';
  exactKeys(activation, RECORD_ACTIVATION_KEYS, label);

  // the pre-parse gates own the record shape and the strict key set; the trigger enum is conditional on the
  // decision flag, so the strict schema is built per call; the strict schema keeps the own-field checks exact
  // (the use_id pattern, the three enums, the lane text shape, both id arrays' bounds, density and item shape,
  // and the registry digest); the strings gates re-invoke verbatim at their legacy positions for the uniqueness
  // and density rules and their distinct duplicates message, and the per-item id pattern delegates and the
  // source_digests composite gates stay imperative at their legacy positions
  const recordActivationSchema = z.strictObject({
    use_id: z.string().regex(USE_ID),
    risk: z.enum(['low', 'medium', 'high']),
    phase: z.enum(ACTIVATION_PHASES),
    lane: z
      .string()
      .max(128)
      .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
    trigger: z.enum([...(isDecision ? DECISION_ACTIVATION_TRIGGERS : RESEARCH_ACTIVATION_TRIGGERS)]),
    required_instruction_ids: z
      .array(
        z
          .string()
          .max(128)
          .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v) && !sensitiveMaterial(v)),
      )
      .max(64),
    instruction_ids: z
      .array(
        z
          .string()
          .max(128)
          .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v) && !sensitiveMaterial(v)),
      )
      .min(1)
      .max(64),
    registry_digest: z.string().regex(DIGEST),
    // the key is wholly owned by the imperative source_digests gates: optional keeps a missing key out of the
    // schema so the incomplete gate fires at its legacy position exactly as legacy runs it
    source_digests: z.unknown().optional(),
  });

  const parsed = recordActivationSchema.safeParse(activation);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('use_id')) fail(label + ' use_id invalid');

    if (failed.has('risk')) fail(label + ' risk invalid');

    if (failed.has('phase')) fail(label + ' phase invalid', 'GAP-RESEARCH-ACTIVATION-001');

    const laneSecret = activationTextBasicValid(activation.lane, 128) && sensitiveMaterial(activation.lane);

    if (failed.has('lane') || laneSecret) failActivationTextField(label + ' lane', laneSecret);

    if (failed.has('trigger')) fail(label + ' trigger invalid');

    if (failed.has('required_instruction_ids')) fail(label + ' required_instruction_ids invalid');

    // the strings gate re-invokes verbatim and the id-pattern delegate fires at the legacy position
    const requiredInstructionIds = strings(
      activation.required_instruction_ids,
      label + ' required_instruction_ids',
      64,
      0,
      128,
    );

    requiredInstructionIds.forEach((instructionId) => id(instructionId, label + ' required instruction_id'));

    if (failed.has('instruction_ids')) fail(label + ' instruction_ids invalid');

    const instructionIds = strings(activation.instruction_ids, label + ' instruction_ids', 64, 1, 128);

    instructionIds.forEach((instructionId) => id(instructionId, label + ' instruction_id'));

    if (failed.has('registry_digest')) fail(label + ' registry_digest invalid');

    // every schema issue maps above; this guard keeps the branch total
    fail(label + ' shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // the schema proved use_id, risk, phase, the lane shape, the conditional trigger, both id arrays and the
  // registry digest; the lane privacy gate and the strings gates re-invoke at their legacy positions
  if (sensitiveMaterial(parsed.data.lane)) failActivationTextField(label + ' lane', true);

  const requiredInstructionIds = strings(
    activation.required_instruction_ids,
    label + ' required_instruction_ids',
    64,
    0,
    128,
  );

  requiredInstructionIds.forEach((instructionId) => id(instructionId, label + ' required instruction_id'));
  const instructionIds = strings(activation.instruction_ids, label + ' instruction_ids', 64, 1, 128);
  instructionIds.forEach((instructionId) => id(instructionId, label + ' instruction_id'));

  if (!Array.isArray(activation.source_digests))
    fail(label + ' source_digests are incomplete', 'GAP-RESEARCH-ACTIVATION-001');
  const sourceDigests: readonly unknown[] = activation.source_digests;

  if (
    sourceDigests.length !== instructionIds.length ||
    Array.from({ length: sourceDigests.length }, (_, index) => index).some(
      (index) => !Object.hasOwn(sourceDigests, index),
    )
  )
    fail(label + ' source_digests are incomplete', 'GAP-RESEARCH-ACTIVATION-001');
  const sourceIds = new Set<string>();
  sourceDigests.forEach((item) => {
    const source = asRecord(item, label + ' source digest');
    exactKeys(source, new Set(['instruction_id', 'source_sha256']), label + ' source digest');
    const instructionId = id(source.instruction_id, label + ' source instruction_id');

    if (sourceIds.has(instructionId) || !instructionIds.includes(instructionId))
      fail(label + ' source binding is invalid', 'GAP-RESEARCH-ACTIVATION-001');
    sourceIds.add(instructionId);
    hash(source.source_sha256, label + ' source_sha256');
  });

  if (!context) return;

  const activationContext = {
    intent: activation.trigger,
    risk: activation.risk,
    lane: activation.lane,
    phase: activation.phase,
    lifecycle_phase: activation.phase,
    contour: scalarText(record.contour) ?? scalarText(record.scope_id) ?? 'unknown',
    scope_id: record.scope_id,
    work_item_id: record.work_item_id,
    source_revision: record.source_revision,
    artifact_kind: isDecision ? 'decision' : 'research',
    triggers: [activation.trigger],
    required_instruction_ids: requiredInstructionIds,
  } satisfies ActivationContextInput;

  const resolution = resolveInstructionActivation(activationContext, { root: context.root, write_cache: false });
  const blocking = resolution.gaps.filter((gap) => gap.blocking === true);

  if (blocking.length > 0)
    fail(label + ' has a blocking resolver gap: ' + blocking[0]!.code, 'GAP-RESEARCH-ACTIVATION-001');

  const expectedSourceDigests = resolution.bindings.map((binding) => ({
    instruction_id: binding.instruction_id,
    source_sha256: binding.source_sha256,
  }));

  if (
    activation.registry_digest !== resolution.registry_digest ||
    canonicalJson(instructionIds) !== canonicalJson(resolution.deterministic_order) ||
    canonicalJson(activation.source_digests) !== canonicalJson(expectedSourceDigests)
  )
    fail(label + ' is stale or does not match the current resolver', 'GAP-RESEARCH-ACTIVATION-001');

  const history = () =>
    readActivationHistory(context.root, context.feature, text(record.work_item_id, 'record work_item_id'));

  const use = (
    context.activation_history_direct_read
      ? history()
      : withLock(
          context.root,
          activationHistoryRelative(context.feature, text(record.work_item_id, 'record work_item_id')),
          history,
        )
  )
    .reverse()
    .find((candidate) => candidate.use_id === activation.use_id);

  if (!use || !activationUseMatchesResolution(use, resolution.context, resolution))
    fail(label + ' use is missing or stale', 'GAP-RESEARCH-ACTIVATION-001');
}

// the pre-parse gates own the strict key set, the exact schema literal (plain equality) and the dense-array gates;
// the delegates and the per-item blocks run at their legacy positions; the strict schema keeps the remaining own-field checks exact
const resultSchema = z.strictObject({
  $schema: z.string().optional(),
  schema: z.literal('ResearchResult/v1'),
  result_id: z.string().regex(RESULT_ID),
  work_item_id: z.unknown(),
  source_revision: z.unknown(),
  scope_id: z.unknown(),
  contour: z.unknown(),
  topic: z.unknown(),
  objective: z.unknown(),
  question: z.unknown(),
  source_refs: z.unknown(),
  findings: z.array(z.unknown()).max(128),
  uncertainties: z.array(z.unknown()).max(64),
  conflicts: z.array(z.unknown()).max(64),
  evidence_classes: z.unknown(),
  br_ids: z.unknown(),
  sr_ids: z.unknown(),
  ac_ids: z.unknown(),
  gap_ids: z.unknown(),
  options: z.unknown(),
  recommendation: z.unknown(),
  completeness: z.unknown(),
  readiness: z.enum(READINESS_STATUSES),
  instruction_activation: z.unknown(),
  actor: z.unknown(),
  pointer: z.unknown(),
  created_at: z.unknown(),
  updated_at: z.unknown(),
  digest: z.unknown(),
});

// the per-item blocks stay imperative at their legacy positions: the cross-reference membership and the
// per-array uniqueness checks cannot be expressed by the schema; the bound check re-invokes verbatim
function validateResultFindings(findings: CanonicalJsonValue | undefined, sourceIds: ReadonlySet<string>): void {
  if (!Array.isArray(findings) || findings.length > 128) fail('findings invalid');
  const findingIds = new Set<string>();
  findings.forEach((item) => {
    const finding = asRecord(item, 'finding');
    exactKeys(finding, RESULT_FINDING_KEYS, 'finding');
    const findingId = text(finding.finding_id, 'finding_id', 256);
    uniqueIdentifier(findingIds, findingId, 'findings contain duplicate finding_id');
    text(finding.statement, 'finding statement', 4096);
    const references = strings(finding.source_ids, 'finding source_ids', 64, 1, 128);
    references.forEach((source) => {
      if (!sourceIds.has(source)) fail('finding references unknown source');
    });
    const evidenceClass = enumValue(finding.evidence_class, EVIDENCE_CLASSES, 'finding evidence_class');
    rejectUnprovenEvidenceClass(evidenceClass, 'finding evidence_class');
    enumValue(finding.status, ['confirmed', 'tentative', 'unknown'], 'finding status');
  });
}

function validateResultUncertainties(uncertainties: CanonicalJsonValue | undefined): void {
  if (!Array.isArray(uncertainties) || uncertainties.length > 64) fail('uncertainties invalid');
  const uncertaintyIds = new Set<string>();
  uncertainties.forEach((item) => {
    const uncertainty = asRecord(item, 'uncertainty');
    exactKeys(uncertainty, UNCERTAINTY_KEYS, 'uncertainty');
    const uncertaintyId = text(uncertainty.uncertainty_id, 'uncertainty_id', 256);
    uniqueIdentifier(uncertaintyIds, uncertaintyId, 'uncertainties contain duplicate uncertainty_id');
    text(uncertainty.statement, 'uncertainty statement', 4096);

    if (!isBooleanValue(uncertainty.material)) fail('uncertainty material invalid');
  });
}

function validateResultConflicts(conflicts: CanonicalJsonValue | undefined, sourceIds: ReadonlySet<string>): void {
  if (!Array.isArray(conflicts) || conflicts.length > 64) fail('conflicts invalid');
  const conflictIds = new Set<string>();
  conflicts.forEach((item) => {
    const conflict = asRecord(item, 'conflict');
    exactKeys(conflict, RESULT_CONFLICT_KEYS, 'conflict');
    const conflictId = text(conflict.conflict_id, 'conflict_id', 256);
    uniqueIdentifier(conflictIds, conflictId, 'conflicts contain duplicate conflict_id');
    text(conflict.statement, 'conflict statement', 4096);
    const references = strings(conflict.source_ids, 'conflict source_ids', 64, 2, 128);
    references.forEach((source) => {
      if (!sourceIds.has(source)) fail('conflict references unknown source');
    });
    enumValue(conflict.status, ['open', 'reconciled', 'accepted_unknown'], 'conflict status');
  });
}

function validateResultEvidenceClasses(evidenceClasses: CanonicalJsonValue | undefined): void {
  const classes = strings(evidenceClasses, 'evidence_classes', 5);
  classes.forEach((item) => {
    const evidenceClass = enumValue(item, EVIDENCE_CLASSES, 'evidence class');
    rejectUnprovenEvidenceClass(evidenceClass, 'evidence class');
  });
}

export function validateResult(
  value: JsonRecord,
  context?: DecisionValidationContext,
): asserts value is ResearchResult & JsonRecord {
  if (value.schema !== 'ResearchResult/v1') fail('ResearchResult schema invalid');
  exactKeys(value, RECORD_KEYS.result, 'ResearchResult');
  optionalSchema(value.$schema, 'ResearchResult');
  denseArray(value.findings, 'findings');
  denseArray(value.uncertainties, 'uncertainties');
  denseArray(value.conflicts, 'conflicts');

  const parsed = resultSchema.safeParse(value);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('result_id')) fail('result_id invalid');

    // the delegates re-invoke at their legacy positions; they fire before the post-delegate schema issues
    validateCommonBindings(value, true);
    validateRecordInstructionActivation(value, context);
    const sourceIds = validateSources(value.source_refs);

    if (failed.has('findings')) fail('findings invalid');

    if (failed.has('uncertainties')) fail('uncertainties invalid');

    if (failed.has('conflicts')) fail('conflicts invalid');

    // the per-item blocks re-invoke at their legacy positions; missing-key shape issues surface below
    validateResultFindings(value.findings, sourceIds);
    validateResultUncertainties(value.uncertainties);
    validateResultConflicts(value.conflicts, sourceIds);
    validateResultEvidenceClasses(value.evidence_classes);

    validateRecommendation(value.options, value.recommendation, sourceIds);

    if (failed.has('readiness')) fail('readiness invalid');

    // the tail re-invokes so missing-key shape issues surface at their legacy positions
    validateCompleteness(value);
    validateReadyTrace(value);
    assertDigest(value, 'ResearchResult');

    // every schema issue maps above; this guard keeps the branch total
    fail('research result shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // the schema proved result_id, the array bounds and readiness; the delegates and the blocks run at their legacy positions
  validateCommonBindings(value, true);
  validateRecordInstructionActivation(value, context);
  const sourceIds = validateSources(value.source_refs);

  validateResultFindings(value.findings, sourceIds);
  validateResultUncertainties(value.uncertainties);
  validateResultConflicts(value.conflicts, sourceIds);
  validateResultEvidenceClasses(value.evidence_classes);

  validateRecommendation(value.options, value.recommendation, sourceIds);
  validateCompleteness(value);
  validateReadyTrace(value);
  assertDigest(value, 'ResearchResult');
}

// the pre-parse gates own the record shape and the strict key set, and the membership cross-field gate fires
// before the strict schema exactly as the legacy order runs it; the strict schema keeps the own-field
// structure exact (the option_id shape, the rationale text shape and the evidence_refs array-item shape);
// the strings gate re-invokes verbatim at its legacy position for the uniqueness and density rules and their
// distinct duplicates message, and the provenance gate stays imperative at its legacy position
const recommendationSchema = z.strictObject({
  option_id: z.string().regex(RESULT_ID),
  rationale: z
    .string()
    .max(4096)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  evidence_refs: z
    .array(
      z
        .string()
        .max(512)
        .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v) && !sensitiveMaterial(v)),
    )
    .max(64),
});

function validateRecommendation(
  options: CanonicalJsonValue | undefined,
  recommendation: CanonicalJsonValue | undefined,
  evidenceIds?: ReadonlySet<string>,
): void {
  const optionSet = optionIds(options, 'options', false, evidenceIds);

  if (recommendation === null) return;
  const value = asRecord(recommendation, 'recommendation');
  exactKeys(value, RECOMMENDATION_KEYS, 'recommendation');

  // the membership cross-field gate fires before the own-field shape checks, exactly as legacy
  if (!optionSet.has(researchKey.parse(value.option_id))) fail('recommendation option missing');

  const parsed = recommendationSchema.safeParse(value);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('option_id')) fail('recommendation option_id invalid');

    if (failed.has('rationale') || (bindingTextBasicValid(value.rationale, 4096) && sensitiveMaterial(value.rationale)))
      fail(
        bindingTextBasicValid(value.rationale, 4096)
          ? 'recommendation rationale contains sensitive material'
          : 'recommendation rationale invalid',
        bindingTextBasicValid(value.rationale, 4096) ? 'GAP-RESEARCH-DECISION-PRIVACY-001' : undefined,
      );

    if (failed.has('evidence_refs')) fail('recommendation evidence_refs invalid');

    // every schema issue maps above; this guard keeps the branch total
    fail('recommendation shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // the schema proved the own-field text shape; the rationale privacy gate re-invokes at its legacy position
  if (sensitiveMaterial(parsed.data.rationale))
    fail('recommendation rationale contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  // the strings gate re-invokes verbatim: the uniqueness rule cannot be expressed by the schema and keeps its
  // distinct duplicates message at the legacy position
  const evidenceRefs = strings(value.evidence_refs, 'recommendation evidence_refs', 64, 0, 512);

  if (evidenceIds && evidenceRefs.some((sourceId) => !evidenceIds.has(sourceId)))
    fail('recommendation evidence_refs contains unknown source', 'GAP-RESEARCH-REFERENCE-001');
}

// the pre-parse gates own the strict key set, the exact schema literal (plain equality) and the dense-array gates;
// the delegates and the per-item blocks run at their legacy positions; the strict schema keeps the remaining own-field checks exact
const synthesisSchema = z.strictObject({
  $schema: z.string().optional(),
  schema: z.literal('ResearchSynthesis/v1'),
  bundle_id: z.string().regex(RESULT_ID),
  work_item_id: z.unknown(),
  source_revision: z.unknown(),
  scope_id: z.unknown(),
  topic: z.unknown(),
  result_refs: z.array(z.unknown()).min(1).max(64),
  findings: z.array(z.unknown()).max(128),
  uncertainties: z.array(z.unknown()).max(64),
  conflicts: z.array(z.unknown()).max(64),
  br_ids: z.unknown(),
  sr_ids: z.unknown(),
  ac_ids: z.unknown(),
  gap_ids: z.unknown(),
  options: z.unknown(),
  recommendation: z.unknown(),
  completeness: z.unknown(),
  readiness: z.enum(READINESS_STATUSES),
  instruction_activation: z.unknown(),
  actor: z.unknown(),
  pointer: z.unknown(),
  created_at: z.unknown(),
  updated_at: z.unknown(),
  digest: z.unknown(),
});

// the per-item blocks stay imperative at their legacy positions: the per-array uniqueness checks and the
// evidence-class provenance rules cannot be expressed by the schema; the bound check re-invokes verbatim
function validateSynthesisResultRefs(resultRefs: CanonicalJsonValue | undefined): void {
  if (!Array.isArray(resultRefs) || resultRefs.length < 1 || resultRefs.length > 64) fail('result_refs invalid');
  const resultIds = new Set<string>();
  resultRefs.forEach((item) => {
    const reference = asRecord(item, 'result_ref');
    exactKeys(reference, RESULT_REF_KEYS, 'result_ref');
    const resultId = id(reference.result_id, 'result_ref.result_id');
    uniqueIdentifier(resultIds, resultId, 'result_refs contain duplicate result_id');
    hash(reference.digest, 'result_ref.digest');
  });
}

function validateSynthesisFindings(findings: CanonicalJsonValue | undefined): void {
  if (!Array.isArray(findings) || findings.length > 128) fail('synthesis findings invalid');
  const findingIds = new Set<string>();
  findings.forEach((item) => {
    const finding = asRecord(item, 'synthesis finding');
    exactKeys(finding, SYNTHESIS_FINDING_KEYS, 'synthesis finding');
    const findingId = text(finding.finding_id, 'synthesis finding_id', 256);
    uniqueIdentifier(findingIds, findingId, 'synthesis findings contain duplicate finding_id');
    text(finding.statement, 'synthesis finding statement', 4096);
    strings(finding.source_refs, 'synthesis source_refs', 64, 1, 512);
    const evidenceClass = enumValue(finding.evidence_class, EVIDENCE_CLASSES, 'synthesis evidence class');
    rejectUnprovenEvidenceClass(evidenceClass, 'synthesis evidence class');
    enumValue(finding.status, ['confirmed', 'tentative', 'unknown'], 'synthesis finding status');
  });
}

function validateSynthesisUncertainties(uncertainties: CanonicalJsonValue | undefined): void {
  if (!Array.isArray(uncertainties) || uncertainties.length > 64) fail('synthesis uncertainties invalid');
  const uncertaintyIds = new Set<string>();
  uncertainties.forEach((item) => {
    const uncertainty = asRecord(item, 'synthesis uncertainty');
    exactKeys(uncertainty, UNCERTAINTY_KEYS, 'synthesis uncertainty');
    const uncertaintyId = text(uncertainty.uncertainty_id, 'synthesis uncertainty_id', 256);
    uniqueIdentifier(uncertaintyIds, uncertaintyId, 'synthesis uncertainties contain duplicate uncertainty_id');
    text(uncertainty.statement, 'synthesis uncertainty statement', 4096);

    if (!isBooleanValue(uncertainty.material)) fail('synthesis uncertainty material invalid');
  });
}

function validateSynthesisConflicts(conflicts: CanonicalJsonValue | undefined): void {
  if (!Array.isArray(conflicts) || conflicts.length > 64) fail('synthesis conflicts invalid');
  const conflictIds = new Set<string>();
  conflicts.forEach((item) => {
    const conflict = asRecord(item, 'synthesis conflict');
    exactKeys(conflict, SYNTHESIS_CONFLICT_KEYS, 'synthesis conflict');
    const conflictId = text(conflict.conflict_id, 'synthesis conflict_id', 256);
    uniqueIdentifier(conflictIds, conflictId, 'synthesis conflicts contain duplicate conflict_id');
    text(conflict.statement, 'synthesis conflict statement', 4096);
    strings(conflict.source_refs, 'synthesis source_refs', 64, 2, 512);
    enumValue(conflict.status, ['open', 'reconciled', 'accepted_unknown'], 'synthesis conflict status');
  });
}

export function validateSynthesis(
  value: JsonRecord,
  context?: DecisionValidationContext,
): asserts value is ResearchSynthesis & JsonRecord {
  if (value.schema !== 'ResearchSynthesis/v1') fail('ResearchSynthesis schema invalid');
  exactKeys(value, RECORD_KEYS.synthesis, 'ResearchSynthesis');
  optionalSchema(value.$schema, 'ResearchSynthesis');
  denseArray(value.result_refs, 'result_refs');
  denseArray(value.findings, 'synthesis findings');
  denseArray(value.uncertainties, 'synthesis uncertainties');
  denseArray(value.conflicts, 'synthesis conflicts');

  const parsed = synthesisSchema.safeParse(value);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    if (failed.has('bundle_id')) fail('bundle_id invalid');

    // the delegates re-invoke at their legacy positions; they fire before the post-delegate schema issues
    validateCommonBindings(value, false);
    validateRecordInstructionActivation(value, context);

    // each array's bound issue and per-item block re-invoke at their legacy positions, one array at a time;
    // missing-key shape issues surface inside the blocks
    if (failed.has('result_refs')) fail('result_refs invalid');

    validateSynthesisResultRefs(value.result_refs);

    if (failed.has('findings')) fail('synthesis findings invalid');

    validateSynthesisFindings(value.findings);

    if (failed.has('uncertainties')) fail('synthesis uncertainties invalid');

    validateSynthesisUncertainties(value.uncertainties);

    if (failed.has('conflicts')) fail('synthesis conflicts invalid');

    validateSynthesisConflicts(value.conflicts);

    validateRecommendation(value.options, value.recommendation);

    if (failed.has('readiness')) fail('readiness invalid');

    // the tail re-invokes so missing-key shape issues surface at their legacy positions
    validateCompleteness(value);
    validateReadyTrace(value);
    assertDigest(value, 'ResearchSynthesis');

    // every schema issue maps above; this guard keeps the branch total
    fail('research synthesis shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // the schema proved bundle_id, the array bounds and readiness; the delegates and the blocks run at their legacy positions
  validateCommonBindings(value, false);
  validateRecordInstructionActivation(value, context);

  validateSynthesisResultRefs(value.result_refs);
  validateSynthesisFindings(value.findings);
  validateSynthesisUncertainties(value.uncertainties);
  validateSynthesisConflicts(value.conflicts);

  validateRecommendation(value.options, value.recommendation);
  validateCompleteness(value);
  validateReadyTrace(value);
  assertDigest(value, 'ResearchSynthesis');
}

// the strict schema keeps the entry own-field checks exact -- the revision integer floor, the candidate-authority
// source binding, the three slug lists' element pattern and bounds, the output schema reference and the
// max_bytes window -- with each field mapped to its distinct legacy message in legacy field order; the shape
// gate, the key set and the shared delegates (id, text, pointer, digest, enum, strings) stay imperative at
// identical positions, and the content composite gates need the normalized delegate values so they stay too
const INSTRUCTION_TRIGGER_PATTERN = /^[a-z][a-z0-9._-]{0,127}$/;

const INSTRUCTION_SOURCE_BINDING =
  /^agent-runtime\.config\.v1\.yaml#research_decision\.registry\.instructions\.[0-9]+$/;

const INSTRUCTION_OUTPUT_SCHEMA_PATTERN = /^[A-Za-z][A-Za-z0-9]+\/v1$/;

const instructionEntryListSchema = (maximum: number) =>
  z.array(z.string().regex(INSTRUCTION_TRIGGER_PATTERN)).max(maximum);

const instructionEntrySchema = z.strictObject({
  instruction_id: z.unknown(),
  owner: z.unknown(),
  revision: z.number().refine((n) => Number.isInteger(n) && n >= 1),
  source_path: z.string().regex(INSTRUCTION_SOURCE_BINDING),
  source_sha256: z.unknown(),
  summary_sha256: z.unknown(),
  activation_class: z.unknown(),
  triggers: instructionEntryListSchema(32),
  phases: instructionEntryListSchema(16),
  lanes: instructionEntryListSchema(16),
  output_schema: z.string().regex(INSTRUCTION_OUTPUT_SCHEMA_PATTERN),
  max_bytes: z
    .number()
    .int()
    .min(1024)
    .max(4 * 1024 * 1024),
  privacy: z.unknown(),
  status: z.unknown(),
  content: z.unknown(),
});

function validateInstructionEntry(value: CanonicalJsonValue): ResearchDecisionInstruction {
  const item = asRecord(value, 'instruction');

  const allowed = new Set([
    'instruction_id',
    'owner',
    'revision',
    'source_path',
    'source_sha256',
    'summary_sha256',
    'activation_class',
    'triggers',
    'phases',
    'lanes',
    'output_schema',
    'max_bytes',
    'privacy',
    'status',
    'content',
  ]);

  exactKeys(item, allowed, 'instruction');

  const parsed = instructionEntrySchema.safeParse(item);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code; the delegates the schema does
    // not own re-invoke at their legacy positions
    id(item.instruction_id, 'instruction_id');
    text(item.owner, 'instruction owner', 256);

    if (failed.has('revision')) fail('instruction revision invalid');

    const sourcePath = safePointer(item.source_path, 'instruction source_path');

    if (!INSTRUCTION_SOURCE_BINDING.test(sourcePath))
      fail('instruction source binding escapes candidate authority', 'GAP-INSTRUCTION-REGISTRY-SECURITY-001');

    const sourceDigest = hash(item.source_sha256, 'instruction source_sha256');
    const summaryDigest = hash(item.summary_sha256, 'instruction summary_sha256');

    enumValue(item.activation_class, ACTIVE_CLASSES, 'activation_class');

    const triggers = strings(item.triggers, 'instruction triggers', 32, 0, 128);

    triggers.forEach((trigger) => {
      if (!INSTRUCTION_TRIGGER_PATTERN.test(trigger)) fail('instruction trigger invalid');
    });
    const phases = strings(item.phases, 'instruction phases', 16, 0, 128);

    phases.forEach((phase) => {
      if (!INSTRUCTION_TRIGGER_PATTERN.test(phase)) fail('instruction phase invalid');
    });
    const lanes = strings(item.lanes, 'instruction lanes', 16, 0, 128);

    lanes.forEach((lane) => {
      if (!INSTRUCTION_TRIGGER_PATTERN.test(lane)) fail('instruction lane invalid');
    });
    const outputSchema = text(item.output_schema, 'instruction output_schema', 256);

    if (!INSTRUCTION_OUTPUT_SCHEMA_PATTERN.test(outputSchema)) fail('instruction output_schema invalid');

    if (failed.has('max_bytes')) fail('instruction max_bytes invalid');

    enumValue(item.privacy, ['public', 'internal', 'sensitive_redacted'], 'instruction privacy');
    enumValue(item.status, ['active', 'disabled'], 'instruction status');

    const content = text(item.content, 'instruction content', 65_536);

    if (Buffer.byteLength(content, 'utf8') > Number(item.max_bytes))
      fail('instruction content exceeds max_bytes', 'GAP-INSTRUCTION-SOURCE-BOUND-001');

    if (content.includes('/vida-'))
      fail('instruction content contains forbidden command alias', 'GAP-INSTRUCTION-REGISTRY-SECURITY-001');

    if (sha256(content) !== sourceDigest)
      fail('instruction source digest mismatch', 'GAP-INSTRUCTION-SOURCE-STALE-001');

    if (sha256(content.slice(0, 512)) !== summaryDigest)
      fail('instruction summary digest mismatch', 'GAP-INSTRUCTION-SOURCE-STALE-001');

    // every schema issue maps above; this guard keeps the branch total
    fail('instruction entry shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  // the schema proved the revision floor, the source binding, the three slug lists, the output schema
  // reference and the max_bytes window; the delegates re-invoke at their legacy positions and the content
  // composite gates stay imperative
  const instructionId = id(item.instruction_id, 'instruction_id');
  const owner = text(item.owner, 'instruction owner', 256);
  const sourcePath = safePointer(item.source_path, 'instruction source_path');
  const sourceDigest = hash(item.source_sha256, 'instruction source_sha256');
  const summaryDigest = hash(item.summary_sha256, 'instruction summary_sha256');
  const activationClass = enumValue(item.activation_class, ACTIVE_CLASSES, 'activation_class');
  const triggers = strings(item.triggers, 'instruction triggers', 32, 0, 128);
  const phases = strings(item.phases, 'instruction phases', 16, 0, 128);
  const lanes = strings(item.lanes, 'instruction lanes', 16, 0, 128);
  const outputSchema = text(item.output_schema, 'instruction output_schema', 256);
  const privacy = enumValue(item.privacy, ['public', 'internal', 'sensitive_redacted'], 'instruction privacy');
  const status = enumValue(item.status, ['active', 'disabled'], 'instruction status');
  const content = text(item.content, 'instruction content', 65_536);

  if (Buffer.byteLength(content, 'utf8') > Number(item.max_bytes))
    fail('instruction content exceeds max_bytes', 'GAP-INSTRUCTION-SOURCE-BOUND-001');

  if (content.includes('/vida-'))
    fail('instruction content contains forbidden command alias', 'GAP-INSTRUCTION-REGISTRY-SECURITY-001');

  if (sha256(content) !== sourceDigest) fail('instruction source digest mismatch', 'GAP-INSTRUCTION-SOURCE-STALE-001');

  if (sha256(content.slice(0, 512)) !== summaryDigest)
    fail('instruction summary digest mismatch', 'GAP-INSTRUCTION-SOURCE-STALE-001');

  return {
    instruction_id: instructionId,
    owner,
    revision: parsed.data.revision,
    source_path: sourcePath,
    source_sha256: sourceDigest,
    summary_sha256: summaryDigest,
    activation_class: activationClass,
    triggers,
    phases,
    lanes,
    output_schema: outputSchema,
    max_bytes: parsed.data.max_bytes,
    privacy,
    status,
    content,
  };
}

export function registryDigest(registry: InstructionRegistry): string {
  return digest(Object.fromEntries(Object.entries(registry).filter(([key]) => key !== 'digest')));
}

// the pre-parse gates own the strict key set and the exact schema literal (plain equality);
// instruction entries are validated by validateInstructionEntry after the shape gate; the strict schema keeps the remaining fields exact
const instructionRegistrySchema = z.strictObject({
  $schema: z.string().optional(),
  schema: z.literal('InstructionRegistry/v1'),
  registry_id: z
    .string()
    .max(256)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  revision: z.number().refine((n) => Number.isInteger(n) && n >= 1),
  source_revision: z
    .string()
    .max(2048)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  instructions: z.array(z.unknown()).min(1).max(64),
  updated_at: z
    .string()
    .max(64)
    .refine((v) => v.trim().length > 0 && !/[\r\n]/u.test(v)),
  digest: z.string().regex(DIGEST),
});

// the legacy gate rejects anything that is not a dense 1..64 array, so undefined (a missing key) fails identically to a non-array value
function validateRegistryInstructionEntries(
  instructions: CanonicalJsonValue | undefined,
): readonly ResearchDecisionInstruction[] {
  if (!Array.isArray(instructions) || instructions.length < 1 || instructions.length > 64)
    fail('registry instructions invalid');
  denseArray(instructions, 'registry instructions');
  const seen = new Set<string>();

  return instructions.map((item) => {
    const instruction = validateInstructionEntry(item);

    if (seen.has(instruction.instruction_id)) fail('registry contains duplicate instruction');
    seen.add(instruction.instruction_id);

    return instruction;
  });
}

export function validateInstructionRegistry(
  value: CanonicalJsonValue | InstructionRegistry | undefined,
): InstructionRegistry {
  const registry = asRecord(value, 'instruction registry');

  if (registry.schema !== 'InstructionRegistry/v1')
    fail('instruction registry schema invalid', 'GAP-INSTRUCTION-REGISTRY-001');
  exactKeys(registry, RECORD_KEYS.registry, 'instruction registry');
  optionalSchema(registry.$schema, 'InstructionRegistry');

  const parsed = instructionRegistrySchema.safeParse(registry);

  if (!parsed.success) {
    const failed = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));

    // first issue by legacy field order maps to the legacy message and code
    const registryIdSecret =
      activationTextBasicValid(registry.registry_id, 256) && sensitiveMaterial(registry.registry_id);

    if (failed.has('registry_id') || registryIdSecret) {
      if (registryIdSecret) fail('registry_id contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

      fail('registry_id invalid');
    }

    if (failed.has('revision')) fail('registry revision invalid');

    const sourceRevisionSecret =
      activationTextBasicValid(registry.source_revision, 2048) && sensitiveMaterial(registry.source_revision);

    if (failed.has('source_revision') || sourceRevisionSecret)
      failActivationTextField('registry source_revision', sourceRevisionSecret);

    // the compound date guards re-invoke in legacy order; the instructions block re-invokes below
    date(registry.updated_at, 'registry updated_at');

    if (failed.has('instructions')) fail('registry instructions invalid');

    validateRegistryInstructionEntries(registry.instructions);

    if (failed.has('digest')) fail('registry digest invalid');

    // every schema issue maps above; this guard keeps the branch total
    fail('instruction registry shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  }

  const data = parsed.data;

  // imperative checks the schema cannot express, in legacy field order
  if (sensitiveMaterial(data.registry_id))
    fail('registry_id contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  if (sensitiveMaterial(data.source_revision))
    fail('registry source_revision contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  date(data.updated_at, 'registry updated_at');

  const instructions = validateRegistryInstructionEntries(registry.instructions);

  const base = {
    schema: 'InstructionRegistry/v1' as const,
    registry_id: data.registry_id,
    revision: data.revision,
    source_revision: data.source_revision,
    instructions,
    updated_at: data.updated_at,
    digest: data.digest,
  };

  const result = registry.$schema === undefined ? base : { $schema: text(registry.$schema, '$schema', 2048), ...base };

  if (registryDigest(result) !== result.digest)
    fail('instruction registry digest mismatch', 'GAP-INSTRUCTION-REGISTRY-DIGEST-001');

  return result;
}

type ResearchConfigSnapshot = Readonly<{ feature: ResearchDecisionConfig; digest: string }>;

export function researchConfigSnapshot(root: string): ResearchConfigSnapshot {
  const config = loadRuntimeConfig(root);

  return { feature: config.research_decision, digest: runtimeConfigDigest(config) };
}

function currentResearchFeature(root: string, expectedDigest: string): ResearchDecisionConfig {
  const config = loadRuntimeConfig(root);

  if (runtimeConfigDigest(config) !== expectedDigest)
    fail('research decision configuration changed during persistence', 'GAP-RESEARCH-DECISION-CONFIG-001');

  return config.research_decision;
}

function requireStableResearchPath(expected: string, actual: string, label: string): void {
  if (expected !== actual)
    fail('research decision ' + label + ' path changed during persistence', 'GAP-RESEARCH-DECISION-CONFIG-001');
}

export function compareIdentifiers(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function activationTriggers(input: ActivationContextInput): readonly string[] {
  let explicit: readonly string[] = [];

  if (input.triggers !== undefined) {
    if (!Array.isArray(input.triggers)) fail('activation triggers invalid', 'GAP-INSTRUCTION-CONTEXT-001');
    denseArray(input.triggers, 'activation triggers');
    explicit = input.triggers.map((trigger: CanonicalJsonValue, index) =>
      enumValue(trigger, [...KNOWN_TRIGGERS], 'activation trigger ' + index, 'GAP-INSTRUCTION-CONTEXT-001'),
    );
  }

  const inferred = isStringValue(input.intent) && KNOWN_TRIGGERS.has(input.intent) ? [input.intent] : [];

  if (input.closeout !== undefined && !isBooleanValue(input.closeout))
    fail('activation closeout invalid', 'GAP-INSTRUCTION-CONTEXT-001');

  if (input.closeout === true) inferred.push('closeout');

  return [...new Set([...explicit, ...inferred])].sort(compareIdentifiers);
}

export function scalarText(value: CanonicalJsonValue | undefined): string | null {
  if (isStringValue(value)) return value;

  if (isNumberValue(value) || isBooleanValue(value)) return String(value);

  return null;
}

function contextSafeText(value: CanonicalJsonValue | undefined, name: string, maximum = 2048): string {
  if (
    !isStringValue(value) ||
    !value.trim() ||
    value.length > maximum ||
    /[\r\n]|(?:password|secret|token|apikey|authorization|bearer)/i.test(value)
  )
    fail(name + ' is unsafe', 'GAP-INSTRUCTION-CONTEXT-PRIVACY-001');

  return value;
}

function contextString(
  input: ActivationContextInput,
  keys: readonly (keyof ActivationContextInput)[],
  defaultValue: string,
): string {
  for (const key of keys) {
    const raw = input[key];

    if (raw !== undefined) {
      if (!isStringValue(raw)) fail('activation ' + key + ' must be a string', 'GAP-INSTRUCTION-CONTEXT-001');

      return contextSafeText(raw, 'activation ' + key);
    }
  }

  return defaultValue;
}

function sanitizeSourceBindings(
  value: CanonicalJsonValue | undefined,
): Readonly<Record<string, string | readonly string[]>> {
  if (!isPlainRecord(value)) return {};

  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, item]) =>
          /^(br|sr|ac|gap|source|record|scope|work|revision|digest|pointer|id)/i.test(key) &&
          (isStringValue(item) || Array.isArray(item)),
      )
      .map(([key, item]) => [
        key,
        Array.isArray(item)
          ? item
              .slice(0, 32)
              .map((entry, index) =>
                contextSafeText(entry, 'activation source binding ' + key + '[' + index + ']', 512),
              )
          : contextSafeText(item, 'activation source binding ' + key, 512),
      ]),
  );
}

export function contextValue(input: ActivationContextInput): ActivationContext {
  // SAFETY: scalarText accepts only primitives and returns null for every other caller-supplied value.
  const phaseAlias = scalarText(input.phase as CanonicalJsonValue | undefined);
  // SAFETY: as above.
  const lifecyclePhaseAlias = scalarText(input.lifecycle_phase as CanonicalJsonValue | undefined);

  if (phaseAlias && lifecyclePhaseAlias && phaseAlias !== lifecyclePhaseAlias)
    fail('activation phase aliases conflict', 'GAP-INSTRUCTION-CONTEXT-001');

  const requiredInstructionIds =
    input.required_instruction_ids === undefined
      ? []
      : // SAFETY: activation-context members are caller-supplied arbitrary values validated by strings() at this boundary; the undefined guard excludes missing keys.
        strings(input.required_instruction_ids as CanonicalJsonValue, 'required_instruction_ids', 64, 0, 128).map(
          (item) => id(item, 'required instruction_id'),
        );

  const value = {
    intent: contextString(input, ['intent'], 'unknown'),
    risk: contextString(input, ['risk'], 'low'),
    lane: contextString(input, ['lane'], 'runtime'),
    phase: enumValue(
      contextString(input, ['lifecycle_phase', 'phase'], 'trace'),
      ACTIVATION_PHASES,
      'activation phase',
      'GAP-INSTRUCTION-CONTEXT-001',
    ),
    contour: contextString(input, ['contour', 'scope_id'], 'unknown'),
    scope_id: contextString(input, ['scope_id', 'contour'], 'unknown'),
    work_item_id: contextString(input, ['work_item_id'], 'unknown'),
    source_revision: contextString(input, ['source_revision'], 'unknown'),
    artifact_kind: contextString(input, ['artifact_kind'], 'none'),
    triggers: activationTriggers(input),
    // SAFETY: sanitizeSourceBindings drops non-records and checks every retained entry as text.
    source_bindings: sanitizeSourceBindings(input.source_bindings as CanonicalJsonValue | undefined),
    required_instruction_ids: requiredInstructionIds,
  };

  if (!['low', 'medium', 'high'].includes(value.risk)) fail('activation risk invalid', 'GAP-INSTRUCTION-CONTEXT-001');

  return value;
}

function parseActivationContext(input: ActivationContextInput, maximum: number): ActivationContext {
  if (!isPlainRecord(input)) fail('instruction activation context required', 'GAP-INSTRUCTION-CONTEXT-001');

  const allowed = new Set([
    'intent',
    'risk',
    'lane',
    'lifecycle_phase',
    'phase',
    'contour',
    'scope_id',
    'work_item_id',
    'source_revision',
    'artifact_kind',
    'triggers',
    'closeout',
    'source_bindings',
    'required_instruction_ids',
  ]);

  if (Object.keys(input).some((key) => !allowed.has(key)))
    fail('activation context contains unsupported fields', 'GAP-INSTRUCTION-CONTEXT-001');
  const context = contextValue(input);

  if (Buffer.byteLength(canonicalJson(context), 'utf8') > maximum)
    fail('activation context exceeds byte bound', 'GAP-INSTRUCTION-CONTEXT-BOUND-001');

  return context;
}

export function activationMatches(
  instruction: ResearchDecisionInstruction,
  context: Pick<ActivationContext, 'phase' | 'lane' | 'triggers'>,
): boolean {
  const dimensionsMatch = (values: readonly string[], current: string): boolean =>
    values.length === 0 || values.includes(current) || values.includes('*');

  if (!dimensionsMatch(instruction.phases, context.phase) || !dimensionsMatch(instruction.lanes, context.lane))
    return false;

  if (instruction.activation_class === 'always_on') return true;

  return (
    instruction.triggers.some((trigger) => context.triggers.includes(trigger)) ||
    (instruction.activation_class === 'closure_reflection' &&
      ['verify', 'delivery', 'closeout'].includes(context.phase))
  );
}

export function mandatoryInstructionIds(context: ActivationContext): readonly string[] {
  const required = new Set<string>(['dynamic-instruction-activation']);

  if (context.triggers.some((trigger) => ['research_intent', 'domain_question'].includes(trigger)))
    required.add('research-protocol');

  if (context.triggers.some((trigger) => ['external_fact', 'api_assumption', 'provider_change'].includes(trigger)))
    required.add('web-validation-protocol');

  if (context.triggers.some((trigger) => ['option_selection', 'decision_needed'].includes(trigger)))
    required.add('decision-recording-protocol');

  if (
    context.triggers.some((trigger) => ['supersession', 'correction', 'closeout'].includes(trigger)) ||
    (['verify', 'delivery', 'closeout'].includes(context.phase) &&
      context.triggers.some((trigger) => ['conflict', 'material_gap'].includes(trigger)))
  )
    required.add('decision-closure-reflection');

  return [...required];
}

function completenessActivationGaps(
  context: ActivationContext,
  bindings: readonly InstructionBinding[],
): readonly InstructionActivationCompletenessGap[] {
  const triggers = context.triggers.filter((trigger) => ['conflict', 'material_gap'].includes(trigger));
  const closure = bindings.some((binding) => binding.activation_class === 'closure_reflection');

  return triggers.length > 0 && !closure
    ? [{ code: 'GAP-INSTRUCTION-COMPLETENESS-001', triggers, blocking: true }]
    : [];
}

function activationBinding(instruction: ResearchDecisionInstruction, context: ActivationContext): InstructionBinding {
  const payload = Buffer.from(instruction.content, 'utf8').subarray(0, instruction.max_bytes).toString('utf8');
  const matched = instruction.triggers.filter((trigger) => context.triggers.includes(trigger));

  const reason =
    instruction.activation_class === 'always_on'
      ? 'always_on trace and evidence contract'
      : 'typed trigger match: ' + (matched.join(',') || context.phase);

  return {
    instruction_id: instruction.instruction_id,
    revision: instruction.revision,
    owner: instruction.owner,
    activation_class: instruction.activation_class,
    source_path: instruction.source_path,
    source_sha256: instruction.source_sha256,
    summary_sha256: instruction.summary_sha256,
    output_schema: instruction.output_schema,
    privacy: instruction.privacy,
    reason,
    pointer: instruction.source_path + '#dynamic-activation',
    payload,
    context: {
      lane: context.lane,
      phase: context.phase,
      trigger: matched[0] ?? (instruction.activation_class === 'always_on' ? 'always_on' : context.phase),
    },
  };
}

interface ActivationCache {
  readonly schema: 'InstructionActivationCache/v1';
  readonly cache_key: string;
  readonly registry_digest: string;
  readonly registry_revision: number;
  readonly context_digest: string;
  readonly instruction_ids: readonly string[];
  readonly source_digests: readonly { readonly instruction_id: string; readonly source_sha256: string }[];
  readonly created_at: string;
}

function cacheRead(root: string, relative: string): ActivationCache | null {
  try {
    const value = readJson(root, relative);

    const cacheKeys = new Set([
      'schema',
      'cache_key',
      'registry_digest',
      'registry_revision',
      'context_digest',
      'instruction_ids',
      'source_digests',
      'created_at',
    ]);

    const cacheCreatedAt = isStringValue(value.created_at) ? rfc3339TimestampMilliseconds(value.created_at) : null;
    const sourceDigestKeys = new Set(['instruction_id', 'source_sha256']);
    const instructionIds = value.instruction_ids;
    const sourceDigests = value.source_digests;

    const validInstructionIds =
      Array.isArray(instructionIds) &&
      instructionIds.length <= 64 &&
      Array.from({ length: instructionIds.length }, (_, index) => index).every((index) =>
        Object.hasOwn(instructionIds, index),
      ) &&
      instructionIds.every((item) => isStringValue(item) && RESULT_ID.test(item));

    const validSourceDigests =
      Array.isArray(sourceDigests) &&
      sourceDigests.length <= 64 &&
      Array.from({ length: sourceDigests.length }, (_, index) => index).every((index) =>
        Object.hasOwn(sourceDigests, index),
      ) &&
      sourceDigests.every(
        (item) =>
          isPlainRecord(item) &&
          Object.keys(item).length === sourceDigestKeys.size &&
          Object.keys(item).every((key) => sourceDigestKeys.has(key)) &&
          isStringValue(item.instruction_id) &&
          RESULT_ID.test(item.instruction_id) &&
          isStringValue(item.source_sha256) &&
          DIGEST.test(item.source_sha256),
      );

    const valid =
      value.schema === 'InstructionActivationCache/v1' &&
      Object.keys(value).every((key) => cacheKeys.has(key)) &&
      isStringValue(value.cache_key) &&
      DIGEST.test(value.cache_key) &&
      isStringValue(value.registry_digest) &&
      DIGEST.test(value.registry_digest) &&
      Number.isInteger(value.registry_revision) &&
      Number(value.registry_revision) >= 1 &&
      isStringValue(value.context_digest) &&
      DIGEST.test(value.context_digest) &&
      validInstructionIds &&
      validSourceDigests &&
      cacheCreatedAt !== null &&
      cacheCreatedAt <= Date.now() + 300_000;

    if (!valid) return null;
    const instructionIdValues: readonly unknown[] = Array.isArray(instructionIds) ? instructionIds : [];
    const sourceDigestValues: readonly unknown[] = Array.isArray(sourceDigests) ? sourceDigests : [];

    return {
      schema: 'InstructionActivationCache/v1',
      cache_key: isStringValue(value.cache_key) ? value.cache_key : '',
      registry_digest: isStringValue(value.registry_digest) ? value.registry_digest : '',
      registry_revision: Number(value.registry_revision),
      context_digest: isStringValue(value.context_digest) ? value.context_digest : '',
      instruction_ids: instructionIdValues.filter((item): item is string => isStringValue(item)),
      source_digests: sourceDigestValues.flatMap((item) =>
        isPlainRecord(item) && isStringValue(item.instruction_id) && isStringValue(item.source_sha256)
          ? [{ instruction_id: item.instruction_id, source_sha256: item.source_sha256 }]
          : [],
      ),
      created_at: isStringValue(value.created_at) ? value.created_at : '',
    };
  } catch (error) {
    if (hasErrorCode(error) || error instanceof SyntaxError) return null;

    if (
      error instanceof ResearchDecisionError &&
      ['GAP-RESEARCH-DECISION-PATH-001', 'GAP-RESEARCH-DECISION-SOURCE-001'].includes(error.code)
    )
      return null;
    throw error;
  }
}

function cacheKey(registry: InstructionRegistry, context: ActivationContext): string {
  return digest({ registry_digest: registry.digest, revision: registry.revision, context });
}

function cacheWrite(
  root: string,
  relative: string,
  registry: InstructionRegistry,
  context: ActivationContext,
  bindings: readonly InstructionBinding[],
): ActivationCache {
  const value: ActivationCache = {
    schema: 'InstructionActivationCache/v1',
    cache_key: cacheKey(registry, context),
    registry_digest: registry.digest,
    registry_revision: registry.revision,
    context_digest: digest(context),
    instruction_ids: bindings.map((item) => item.instruction_id),
    source_digests: bindings.map((item) => ({
      instruction_id: item.instruction_id,
      source_sha256: item.source_sha256,
    })),
    created_at: new Date().toISOString(),
  };

  writeAtomic(root, relative, JSON.stringify(value, null, 2) + '\n');

  return value;
}

export function resolveInstructionActivation(
  input: ActivationContextInput,
  options: ResearchDecisionRecordOptions = {},
): InstructionActivationResolution {
  const root = requiredResearchRoot(options);
  const gate = options.write_cache === false ? null : requireResearchWriteGate(options, root);
  const snapshot = researchConfigSnapshot(root);
  const feature = snapshot.feature;
  const context = parseActivationContext(input, feature.limits.max_context_bytes);
  const registry = validateInstructionRegistry(cloneJson(feature.registry));
  const key = cacheKey(registry, context);
  const cache = cacheRead(root, feature.paths.cache);

  const selected = registry.instructions
    .filter((instruction) => instruction.status === 'active' && activationMatches(instruction, context))
    .sort(
      (left, right) =>
        CLASS_ORDER[left.activation_class] - CLASS_ORDER[right.activation_class] ||
        compareIdentifiers(left.instruction_id, right.instruction_id),
    );

  if (
    context.artifact_kind === 'synthesis' &&
    !selected.some((instruction) => instruction.output_schema === 'ResearchSynthesis/v1')
  )
    fail('synthesis activation has no supporting output instruction', 'GAP-INSTRUCTION-USE-REGISTRY-001');
  const bindings = selected.map((instruction) => activationBinding(instruction, context));
  const requiredIds = [...new Set([...mandatoryInstructionIds(context), ...context.required_instruction_ids])];

  const gaps: readonly InstructionActivationGap[] = [
    ...requiredIds.flatMap((instruction_id) =>
      !bindings.some((binding) => binding.instruction_id === instruction_id)
        ? [
            {
              code: 'GAP-INSTRUCTION-MISSING-001' as const,
              instruction_id,
              blocking: true as const,
            },
          ]
        : [],
    ),
    ...completenessActivationGaps(context, bindings),
  ];

  const cacheMatchesCurrent = (candidate: ActivationCache | null): boolean => {
    const candidateCreatedAt = candidate === null ? null : rfc3339TimestampMilliseconds(candidate.created_at);

    return (
      candidate !== null &&
      candidate.cache_key === key &&
      candidate.registry_digest === registry.digest &&
      candidate.registry_revision === registry.revision &&
      candidate.context_digest === digest(context) &&
      candidateCreatedAt !== null &&
      candidateCreatedAt <= Date.now() + 300_000 &&
      candidate.instruction_ids.join('|') === bindings.map((binding) => binding.instruction_id).join('|') &&
      candidate.source_digests.length === bindings.length &&
      candidate.source_digests.every(
        (item, index) =>
          item.instruction_id === bindings[index]?.instruction_id &&
          item.source_sha256 === bindings[index]?.source_sha256,
      )
    );
  };

  const cacheMatches = cacheMatchesCurrent(cache);
  let cacheStatus: 'hit' | 'cold' | 'refreshed' = cacheMatches ? 'hit' : 'cold';

  if (!cacheMatches && options.write_cache !== false) {
    let previousCache: string | null | undefined;
    let changed = false;
    gate!.store.withWorkingMutation(
      root,
      gate!.generation,
      () =>
        withLock(root, feature.paths.cache, () => {
          const access = repositoryAccess(root);
          previousCache = access.fileExists(feature.paths.cache, 'activation cache')
            ? access.readText(feature.paths.cache, 'activation cache')
            : null;
          {
            const currentFeature = currentResearchFeature(root, snapshot.digest);
            requireStableResearchPath(feature.paths.cache, currentFeature.paths.cache, 'cache');
            const lockedCache = cacheRead(root, feature.paths.cache);

            if (cacheMatchesCurrent(lockedCache)) cacheStatus = 'hit';
            else {
              changed = true;
              cacheWrite(root, feature.paths.cache, registry, context, bindings);
              cacheStatus = 'refreshed';
            }

            currentResearchFeature(root, snapshot.digest);
          }
        }),
      () => {
        if (changed && previousCache !== undefined) restoreResearchFiles(root, [[feature.paths.cache, previousCache]]);
      },
    );
  }

  currentResearchFeature(root, snapshot.digest);

  const result: InstructionActivationResolution = {
    schema: 'InstructionActivationResolution/v1',
    registry_id: registry.registry_id,
    registry_revision: registry.revision,
    registry_digest: registry.digest,
    context_digest: digest(context),
    context,
    bindings,
    gaps,
    cache_status: cacheStatus,
    deterministic_order: bindings.map((binding) => binding.instruction_id),
  };

  if (Buffer.byteLength(canonicalJson(result), 'utf8') > feature.limits.max_projection_bytes)
    fail('instruction activation projection exceeds byte bound', 'GAP-INSTRUCTION-CONTEXT-BOUND-001');

  return frozen(result);
}

export function activationHistoryRelative(feature: ResearchDecisionConfig, workItemId: string): string {
  return path.posix.join(
    feature.paths.activation_history,
    safeSegment(workItemId, 'activation work_item_id'),
    'instruction-activation-history.jsonl',
  );
}

export function readActivationHistory(
  root: string,
  feature: ResearchDecisionConfig,
  workItemId: string,
): ActivationUse[] {
  const relative = activationHistoryRelative(feature, workItemId);
  const access = repositoryAccess(root);

  if (!access.fileExists(relative, 'activation history')) return [];
  const content = access.readText(relative, 'activation history');

  if (Buffer.byteLength(content, 'utf8') > MAX_JSON_BYTES)
    fail('instruction activation history exceeds bound', 'GAP-INSTRUCTION-USE-BOUND-001');

  const uses = content
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => {
      let parsed: CanonicalJsonValue;

      try {
        // SAFETY: JSON.parse output is a JSON value by construction; validateActivationUse rechecks shape and canonical membership below.
        parsed = JSON.parse(line) as CanonicalJsonValue;
      } catch {
        fail('instruction activation history is corrupt', 'GAP-INSTRUCTION-USE-HISTORY-001');
      }

      return validateActivationUse(parsed);
    });

  const useIds = new Set<string>();

  for (const use of uses) {
    if (useIds.has(use.use_id))
      fail('instruction activation history contains duplicate use_id', 'GAP-INSTRUCTION-USE-HISTORY-001');
    useIds.add(use.use_id);
  }

  return uses;
}

export function validateSynthesisReferencesForResults(
  value: ResearchSynthesis,
  results: readonly ResearchResult[],
): void {
  let catalog: ReturnType<typeof qualifiedResearchSourceCatalog>;

  try {
    catalog = qualifiedResearchSourceCatalog(value.result_refs, results);
  } catch {
    fail('research synthesis predecessor catalog is invalid', 'GAP-RESEARCH-REFERENCE-001');
  }
  // Qualified aliases remain addressable across results; shared citations do not
  // create additional independent evidence. Per-result uniqueness is unchanged.

  const references = [
    ...value.findings.flatMap((finding) => finding.source_refs),
    ...value.conflicts.flatMap((conflict) => conflict.source_refs),
    ...value.options.flatMap((option) => option.evidence_refs),
    ...(value.recommendation?.evidence_refs ?? []),
  ];

  references.forEach((sourceId) => {
    try {
      resolveQualifiedResearchSource(catalog, sourceId);
    } catch {
      fail('research synthesis references an unknown or unqualified source', 'GAP-RESEARCH-REFERENCE-001');
    }
  });
}

export function validateSynthesisExternalValidationForResults(
  value: ResearchSynthesis,
  results: readonly ResearchResult[],
): void {
  const external = value.completeness.external_validation;
  const sourceValues = qualifiedResearchSourceCatalog(value.result_refs, results).map(({ source }) => source);
  const externalSourcesByLocator = new Map<string, (typeof sourceValues)[number]>();

  for (const source of sourceValues.filter((entry) => entry.source_kind === 'external')) {
    const prior = externalSourcesByLocator.get(source.locator);

    if (prior && prior.independence_group !== source.independence_group)
      fail('shared external locator has conflicting independence metadata', 'GAP-WVP-INDEPENDENCE-001');
    externalSourcesByLocator.set(source.locator, source);
  }

  const externalSources = [...externalSourcesByLocator.values()];
  const activationTrigger = value.instruction_activation.trigger;

  const externalSignal =
    externalSources.length > 0 || ['external_fact', 'api_assumption', 'provider_change'].includes(activationTrigger);

  const countedSources = externalSignal ? externalSources : sourceValues;

  if (externalSignal && (external.required !== true || external.status === 'not_required'))
    fail('external research requires web validation', 'GAP-WVP-REQUIRED-001');

  if (!external.required) return;

  if (countedSources.length !== external.source_count)
    fail('external_validation source_count does not match counted sources', 'GAP-WVP-SOURCE-COUNT-001');

  if (external.status !== 'pass') return;
  const topic = value.topic + ' ' + activationTrigger;
  const minimum = /security|architecture|compliance/i.test(topic) ? 3 : Math.max(2, external.minimum_sources);

  if (countedSources.length < minimum)
    fail('web validation requires more independent sources', 'GAP-WVP-SOURCE-COUNT-001');
  const groups = new Set(countedSources.map((source) => source.independence_group ?? source.source_id));

  if (groups.size < minimum) fail('web validation requires independent source groups', 'GAP-WVP-INDEPENDENCE-001');

  if (external.live_check !== true && ['api_assumption', 'provider_change'].includes(activationTrigger))
    fail('live API/provider check required', 'GAP-WVP-LIVE-CHECK-001');
}

function restoreAtomic(root: string, relative: string, content: string | null): void {
  if (content === null) {
    repositoryAccess(root).removeFile(relative, 'record path');

    return;
  }

  writeAtomic(root, relative, content);
}

function restoreResearchFiles(root: string, files: readonly (readonly [string, string | null])[]): void {
  files.forEach(([relative, content]) => restoreAtomic(root, relative, content));
}

export function validateResearchResult(value: CanonicalJsonValue | ResearchResult | undefined): ResearchResult {
  const record = asRecord(value, 'ResearchResult');

  validateResult(record);

  return record;
}

export function validateResearchSynthesis(
  value: CanonicalJsonValue | ResearchSynthesis | undefined,
): ResearchSynthesis {
  const record = asRecord(value, 'ResearchSynthesis');

  validateSynthesis(record);

  return record;
}
