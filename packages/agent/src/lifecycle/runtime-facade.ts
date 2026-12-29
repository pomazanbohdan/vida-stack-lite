import {
  canonicalJson,
  canonicalJsonImageWithNodeLimit,
  isCanonicalJsonNumber,
  MAX_CANONICAL_NODES,
} from '../contracts/canonical-json-core.js';
import { isRecord } from '../contracts/forward-controller-values.js';
import { freezeJsonValue } from '../contracts/public-ingress.js';
import { isObjectValue, isStringValue } from '../contracts/predicate-primitives.js';
import { SHA256_HEX as digestPattern, sha256Hex as digest } from '../contracts/check-primitives.js';

const assuranceSchema = 'RuntimeAssuranceContext/v1';
const deltaSchema = 'RuntimeStatusDelta/v1';

type JsonObject = Record<string, unknown>;

export interface RuntimeAssuranceContextInput extends JsonObject {}

export interface RuntimeAssuranceContext extends JsonObject {
  readonly schema: typeof assuranceSchema;
  readonly context_id: string;
  readonly work_id: string;
  readonly revision?: number | null;
  readonly source_revision: string;
  readonly lifecycle_state: string;
  readonly next_action: string;
  readonly authority: 'derived_non_authoritative';
}

export interface RuntimeStatusDelta extends JsonObject {
  readonly schema: typeof deltaSchema;
  readonly status: 'changed' | 'unchanged';
  readonly work_id: string;
  readonly from_revision: number | null;
  readonly to_revision: number | null;
  readonly context_id: string;
  readonly changed: readonly { readonly field: string; readonly value: unknown }[];
  readonly next_action: string;
  readonly watermark: { readonly context_id: string; readonly revision: number | null };
}

function fail(message: string): never {
  throw Object.assign(new Error(message), { code: 'GATE_BLOCKED' });
}

export function stable(value: unknown): string {
  return canonicalJson(value);
}

function text(value: unknown, name: string): string {
  if (!isStringValue(value) || !value.trim()) fail(`${name} missing`);

  return value.trim();
}

function isNullish(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

function optionalText(value: unknown, name: string): string | null {
  if (isNullish(value)) return null;

  return text(value, name);
}

function integerOrNull(value: unknown, name: string): number | null {
  if (isNullish(value)) return null;

  if (!isCanonicalJsonNumber(value) || !Number.isSafeInteger(value) || value < 1) fail(`${name} invalid`);

  return value;
}

function digestOrNull(value: unknown, name: string): string | null {
  if (isNullish(value)) return null;

  if (!isStringValue(value) || !digestPattern.test(value)) fail(`${name} invalid`);

  return value;
}

function objectOrEmpty(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

function pick(input: JsonObject, key: string, defaultValue: unknown): unknown {
  return input[key] === undefined ? defaultValue : input[key];
}

interface RuntimeAssuranceIdentity {
  readonly work_id: string;
  readonly revision: number | null;
  readonly source_revision: string;
  readonly lifecycle_state: string;
  readonly sealed_revision: number | null;
  readonly implementation_fingerprint: string | null;
  readonly packet_id: string | null;
  readonly packet_version: number | null;
  readonly wave: number | null;
  readonly generation: number | null;
  readonly review_mode: string | null;
  readonly requested_reviewers: number | null;
  readonly capability_epoch: string | null;
  readonly lease_expires_at: string | null;
  readonly platform_knowledge_context_id: string | null;
  readonly platform_knowledge_digest: string | null;
  readonly documentation_skill_validation_status: unknown;
  documentation_clear_id?: string | null;
  documentation_inventory_digest?: string | null;
  current_documentation_artifact?: unknown;
}

function identity(input: JsonObject): RuntimeAssuranceIdentity {
  const packet = objectOrEmpty(input.packet);

  const value: RuntimeAssuranceIdentity = {
    work_id: text(input.work_id, 'assurance context work id'),
    revision: integerOrNull(input.revision, 'assurance context revision'),
    source_revision: text(input.source_revision, 'assurance context source revision'),
    lifecycle_state: text(input.lifecycle_state, 'assurance context lifecycle state'),
    sealed_revision: integerOrNull(
      pick(input, 'sealed_revision', packet.sealed_revision),
      'assurance context sealed revision',
    ),
    implementation_fingerprint: digestOrNull(
      pick(input, 'implementation_fingerprint', packet.implementation_fingerprint),
      'assurance context fingerprint',
    ),
    packet_id: optionalText(pick(input, 'packet_id', packet.packet_id), 'assurance context packet id'),
    packet_version: integerOrNull(
      pick(input, 'packet_version', packet.packet_version),
      'assurance context packet version',
    ),
    wave: integerOrNull(pick(input, 'wave', packet.wave), 'assurance context wave'),
    generation: integerOrNull(pick(input, 'generation', packet.generation), 'assurance context generation'),
    review_mode: optionalText(input.review_mode, 'assurance context review mode'),
    requested_reviewers: integerOrNull(input.requested_reviewers, 'assurance context reviewer count'),
    capability_epoch: optionalText(input.capability_epoch, 'assurance context capability epoch'),
    lease_expires_at: optionalText(input.lease_expires_at, 'assurance context lease expiry'),
    platform_knowledge_context_id: optionalText(input.platform_knowledge_context_id, 'assurance context knowledge id'),
    platform_knowledge_digest: digestOrNull(input.platform_knowledge_digest, 'assurance context knowledge digest'),
    documentation_skill_validation_status:
      input.documentation_skill_validation_status === undefined ? null : input.documentation_skill_validation_status,
  };

  if (
    Object.hasOwn(input, 'documentation_clear_id') ||
    Object.hasOwn(input, 'documentation_inventory_digest') ||
    Object.hasOwn(input, 'current_documentation_artifact')
  ) {
    value.documentation_clear_id = optionalText(
      input.documentation_clear_id,
      'assurance context documentation CLEAR id',
    );
    value.documentation_inventory_digest = digestOrNull(
      input.documentation_inventory_digest,
      'assurance context documentation inventory digest',
    );
    value.current_documentation_artifact =
      input.current_documentation_artifact === undefined ? null : input.current_documentation_artifact;
  }

  return value;
}

const documentationStatuses = new Set<unknown>(['pass', 'warning', 'changes_required']);

function validateDocumentationStatus(value: unknown): void {
  if (!isNullish(value) && !documentationStatuses.has(value))
    fail('assurance context documentation validation status invalid');
}

export function buildRuntimeAssuranceContext(
  input: RuntimeAssuranceContextInput = {},
): RuntimeAssuranceContext & Pick<RuntimeAssuranceIdentity, 'revision'> {
  if (!input || !isObjectValue(input)) fail('assurance context input required');
  validateDocumentationStatus(input.documentation_skill_validation_status);
  const source = identity(input);
  const captured = canonicalJsonImageWithNodeLimit(source, 0, MAX_CANONICAL_NODES);

  if (!isRecord(captured.image)) fail('assurance context identity invalid');
  const values = freezeJsonValue(captured.image);
  const nextAction = text(input.next_action, 'assurance context next action');

  const value = {
    schema: assuranceSchema,
    context_id: digest(captured.json),
    ...values,
    work_id: source.work_id,
    revision: source.revision,
    source_revision: source.source_revision,
    lifecycle_state: source.lifecycle_state,
    next_action: nextAction,
    authority: 'derived_non_authoritative',
  } satisfies RuntimeAssuranceContext;

  return Object.freeze(value);
}

function assertRuntimeAssuranceContext(value: unknown): asserts value is RuntimeAssuranceContext {
  if (!isRecord(value) || value.schema !== assuranceSchema) fail('assurance context schema invalid');
  validateDocumentationStatus(value.documentation_skill_validation_status);
  const expected = digest(stable(identity(value)));
  const contextId = value.context_id;

  if (contextId !== expected || !digestPattern.test(contextId)) fail('assurance context digest invalid');
  text(value.next_action, 'assurance context next action');

  if (value.authority !== 'derived_non_authoritative') fail('assurance context authority invalid');
}

export function validateRuntimeAssuranceContext(value: unknown): RuntimeAssuranceContext {
  assertRuntimeAssuranceContext(value);

  return value;
}

/** A bounded status projection; validation keeps its digest and authority tied to the full context. */
export function compactRuntimeAssuranceContext(value: unknown) {
  const context = validateRuntimeAssuranceContext(value);

  return {
    schema: context.schema,
    context_id: context.context_id,
    work_id: context.work_id,
    revision: context.revision,
    source_revision: context.source_revision,
    lifecycle_state: context.lifecycle_state,
    sealed_revision: context.sealed_revision,
    implementation_fingerprint: context.implementation_fingerprint,
    packet_id: context.packet_id,
    packet_version: context.packet_version,
    wave: context.wave,
    generation: context.generation,
    review_mode: context.review_mode,
    requested_reviewers: context.requested_reviewers,
    capability_epoch: context.capability_epoch,
    lease_expires_at: context.lease_expires_at,
    documentation_clear_id: context.documentation_clear_id,
    documentation_inventory_digest: context.documentation_inventory_digest,
    current_documentation_artifact: context.current_documentation_artifact,
    next_action: context.next_action,
  };
}

const deltaFields = [
  'revision',
  'source_revision',
  'lifecycle_state',
  'sealed_revision',
  'implementation_fingerprint',
  'packet_id',
  'packet_version',
  'wave',
  'generation',
  'review_mode',
  'requested_reviewers',
  'capability_epoch',
  'lease_expires_at',
  'platform_knowledge_context_id',
  'platform_knowledge_digest',
  'documentation_skill_validation_status',
  'documentation_clear_id',
  'documentation_inventory_digest',
  'current_documentation_artifact',
  'next_action',
] as const;

function statusRevision(context: RuntimeAssuranceContext): number | null {
  return context.revision ?? null;
}

export function statusDelta(previous: RuntimeAssuranceContext, current: RuntimeAssuranceContext): RuntimeStatusDelta {
  validateRuntimeAssuranceContext(previous);
  validateRuntimeAssuranceContext(current);

  if (previous.work_id !== current.work_id) fail('assurance status work id mismatch');

  const changed = deltaFields.flatMap((field) =>
    stable([previous[field] === undefined, pick(previous, field, null)]) !==
    stable([current[field] === undefined, pick(current, field, null)])
      ? [{ field, value: pick(current, field, null) }]
      : [],
  );

  return Object.freeze({
    schema: deltaSchema,
    status: changed.length ? 'changed' : 'unchanged',
    work_id: current.work_id,
    from_revision: statusRevision(previous),
    to_revision: statusRevision(current),
    context_id: current.context_id,
    changed,
    next_action: current.next_action,
    watermark: { context_id: current.context_id, revision: statusRevision(current) },
  });
}

function exactFields<Input>(value: Input, fields: readonly string[]): value is Input & JsonObject {
  return (
    isRecord(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}

function validateDeltaIdentity(delta: JsonObject): void {
  const fields = [
    'schema',
    'status',
    'work_id',
    'from_revision',
    'to_revision',
    'context_id',
    'changed',
    'next_action',
    'watermark',
  ];

  if (!exactFields(delta, fields)) fail('assurance status delta fields invalid');
  text(delta.work_id, 'assurance status delta work id');

  if (delta.from_revision === undefined || delta.to_revision === undefined)
    fail('assurance status delta revisions invalid');
  integerOrNull(delta.from_revision, 'assurance status delta from revision');
  integerOrNull(delta.to_revision, 'assurance status delta to revision');

  if (digestOrNull(delta.context_id, 'assurance status delta context id') === null)
    fail('assurance status delta context id invalid');
}

function validateDeltaChanges(delta: JsonObject): number {
  if (!Array.isArray(delta.changed)) fail('assurance status delta changes invalid');
  const changes: readonly unknown[] = delta.changed;
  const remaining = new Set<string>(deltaFields);

  for (const change of changes) {
    if (!exactFields(change, ['field', 'value'])) fail('assurance status delta change invalid');
    const rawField = change.field;
    const field = text(rawField, 'assurance status delta change field');

    if (field !== rawField || !remaining.delete(field)) fail('assurance status delta change field invalid');
    stable(change.value);
  }

  return changes.length;
}

function validateDeltaWatermark(delta: JsonObject): void {
  const watermark = delta.watermark;

  if (!exactFields(watermark, ['context_id', 'revision'])) fail('assurance status delta watermark invalid');

  if (watermark.context_id !== delta.context_id || watermark.revision !== delta.to_revision)
    fail('assurance status delta watermark mismatch');
}

function assertStatusDelta(value: unknown): asserts value is RuntimeStatusDelta {
  if (!isRecord(value) || value.schema !== deltaSchema || (value.status !== 'changed' && value.status !== 'unchanged'))
    fail('assurance status delta invalid');
  const status = value.status;

  validateDeltaIdentity(value);
  const changeCount = validateDeltaChanges(value);

  if (status === 'changed' && changeCount === 0) fail('assurance status changed delta has no changes');

  if (status === 'unchanged' && changeCount > 0) fail('assurance status unchanged delta has changes');
  text(value.next_action, 'assurance status delta next action');
  validateDeltaWatermark(value);
}

export function validateStatusDelta(value: unknown): RuntimeStatusDelta {
  assertStatusDelta(value);

  return value;
}
