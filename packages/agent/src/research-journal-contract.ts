import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord, rfc3339TimestampMilliseconds } from './contracts/public-ingress.js';

export const DIGEST = /^[a-f0-9]{64}$/;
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

type JsonRecord = Record<string, unknown>;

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

export function asRecord(value: unknown, name: string): JsonRecord {
  if (!isPlainRecord(value)) fail(name + ' must be a plain object', 'GAP-RESEARCH-DECISION-SCHEMA-001');

  return value;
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

export function text(value: unknown, name: string, maximum = 4096): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\r\n]/.test(value))
    fail(name + ' invalid');

  if (sensitiveMaterial(value)) fail(name + ' contains sensitive material', 'GAP-RESEARCH-DECISION-PRIVACY-001');

  return value;
}

export function optionalSchema(value: unknown, name: string): void {
  if (value !== undefined && value !== JSON_SCHEMA_URI)
    fail(name + ' metadata is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
}

export function id(value: unknown, name = 'id', pattern = RESULT_ID): string {
  if (typeof value !== 'string' || !pattern.test(value)) fail(name + ' invalid');

  return value;
}

export function hash(value: unknown, name = 'digest'): string {
  if (typeof value !== 'string' || !DIGEST.test(value)) fail(name + ' invalid');

  return value;
}

export function date(value: unknown, name: string): string {
  const result = text(value, name, 64);
  const timestamp = rfc3339TimestampMilliseconds(result);

  if (timestamp === null) fail(name + ' invalid');

  if (timestamp > Date.now() + 300_000) fail(name + ' is in the future', 'GAP-RESEARCH-DECISION-TIMESTAMP-001');

  return result;
}

export function strings(
  value: unknown,
  name: string,
  maximum = 128,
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
        typeof item === 'string' &&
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
  value: unknown,
  allowed: readonly T[],
  name: string,
  errorCode = 'GAP-RESEARCH-DECISION-001',
): T {
  const matched = typeof value === 'string' ? allowed.find((candidate) => candidate === value) : undefined;

  if (matched === undefined) fail(name + ' invalid', errorCode);

  return matched;
}

export function exactKeys(value: unknown, allowed: ReadonlySet<string>, name: string): void {
  const record = asRecord(value, name);

  if (Object.keys(record).some((key) => !allowed.has(key)))
    fail(name + ' contains unsupported fields', 'GAP-RESEARCH-DECISION-SCHEMA-001');
}

export function safePointer(value: unknown, name = 'pointer'): string {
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

export function safeActor(value: unknown, name = 'actor'): string {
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

export function validateActivationUse(input: unknown): ActivationUse {
  const value = asRecord(input, 'InstructionActivationUse');

  if (value.schema !== 'InstructionActivationUse/v1') fail('InstructionActivationUse schema invalid');
  exactKeys(value, ACTIVATION_USE_KEYS, 'InstructionActivationUse');
  optionalSchema(value.$schema, 'InstructionActivationUse');
  const useId = id(value.use_id, 'use_id', USE_ID);
  const workItemId = text(value.work_item_id, 'use work_item_id', 256);
  const sourceRevision = text(value.source_revision, 'use source_revision', 2048);
  const scopeId = text(value.scope_id, 'use scope_id', 512);
  const risk = enumValue(value.risk, ['low', 'medium', 'high'], 'use risk');
  const phase = enumValue(value.phase, ACTIVATION_PHASES, 'use phase', 'GAP-INSTRUCTION-USE-001');
  const lane = text(value.lane, 'use lane', 128);

  const trigger = enumValue(
    value.trigger,
    [...RESEARCH_ACTIVATION_TRIGGERS, ...DECISION_ACTIVATION_TRIGGERS],
    'use trigger',
  );

  const requiredInstructionIds = strings(value.required_instruction_ids, 'use required_instruction_ids', 64, 0, 128);

  requiredInstructionIds.forEach((item) => {
    id(item, 'use required instruction_id');
  });
  const instructionIds = strings(value.instruction_ids, 'use instruction_ids', 64, 1, 128);
  const registryDigest = hash(value.registry_digest, 'use registry_digest');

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
  const sourceDigests: { readonly instruction_id: string; readonly source_sha256: string }[] = [];

  sourceDigestValues.forEach((item) => {
    const source = asRecord(item, 'use source digest');
    exactKeys(source, new Set(['instruction_id', 'source_sha256']), 'use source digest');
    const instructionId = id(source.instruction_id, 'use source instruction_id');

    if (sourceIds.has(instructionId)) fail('use source_digests contains duplicates');

    if (!instructionIds.includes(instructionId))
      fail('use source_digests contains an unselected instruction', 'GAP-INSTRUCTION-USE-BINDING-001');
    sourceIds.add(instructionId);
    const sourceSha256 = hash(source.source_sha256, 'use source_sha256');

    sourceDigests.push({ instruction_id: instructionId, source_sha256: sourceSha256 });
  });

  if (sourceIds.size !== instructionIds.length)
    fail('use source_digests are incomplete', 'GAP-INSTRUCTION-USE-BINDING-001');
  const cacheStatus = enumValue(value.cache_status, CACHE_STATUSES, 'use cache_status');
  const actor = safeActor(value.actor, 'use actor');
  const pointer = safePointer(value.pointer, 'use pointer');
  const timestamp = date(value.timestamp, 'use timestamp');
  const digestValue = hash(value.digest, 'InstructionActivationUse digest');

  assertDigest(value, 'InstructionActivationUse');

  const schemaReference: ActivationUseSchemaReference = {};

  if (typeof value.$schema === 'string') schemaReference.$schema = value.$schema;

  return {
    ...schemaReference,
    schema: 'InstructionActivationUse/v1',
    use_id: useId,
    work_item_id: workItemId,
    source_revision: sourceRevision,
    scope_id: scopeId,
    risk,
    phase,
    lane,
    trigger,
    required_instruction_ids: requiredInstructionIds,
    instruction_ids: instructionIds,
    registry_digest: registryDigest,
    source_digests: sourceDigests,
    cache_status: cacheStatus,
    actor,
    pointer,
    timestamp,
    digest: digestValue,
  };
}

export function validateObservedBinding(value: unknown): ObservedResearchBinding {
  const binding = asRecord(value, 'observed binding');

  if (
    Object.keys(binding).length !== OBSERVED_BINDING_KEYS.size ||
    Object.keys(binding).some((key) => !OBSERVED_BINDING_KEYS.has(key))
  )
    fail('observed binding shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const workId = id(binding.work_id, 'observed work_id');
  const runId = id(binding.run_id, 'observed run_id', USE_ID);
  const scopeId = id(binding.scope_id, 'observed scope_id', USE_ID);
  const leaseTicketId = id(binding.lease_ticket_id, 'observed lease ticket_id', USE_ID);
  const leaseThreadId = text(binding.lease_thread_id, 'observed lease thread_id', 256);
  const sourceRevision = text(binding.source_revision, 'observed source_revision', 2048);
  const issueIdValue: unknown = binding.issue_id;

  if (
    !Number.isSafeInteger(binding.attempt) ||
    Number(binding.attempt) < 1 ||
    !Number.isSafeInteger(binding.maintenance_generation) ||
    Number(binding.maintenance_generation) < 0 ||
    !Number.isSafeInteger(binding.lease_generation) ||
    Number(binding.lease_generation) < 1 ||
    typeof issueIdValue !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(issueIdValue)
  )
    fail('observed binding is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');

  const actionId = hash(binding.action_id, 'observed action_id');
  const scopeDigest = hash(binding.scope_digest, 'observed scope_digest');
  const sourceScopeDigest = hash(binding.source_scope_digest, 'observed source_scope_digest');
  const configDigest = hash(binding.config_digest, 'observed config_digest');

  return {
    work_id: workId,
    attempt: Number(binding.attempt),
    run_id: runId,
    action_id: actionId,
    issue_id: issueIdValue,
    scope_id: scopeId,
    scope_digest: scopeDigest,
    source_revision: sourceRevision,
    source_scope_digest: sourceScopeDigest,
    config_digest: configDigest,
    maintenance_generation: Number(binding.maintenance_generation),
    lease_ticket_id: leaseTicketId,
    lease_thread_id: leaseThreadId,
    lease_generation: Number(binding.lease_generation),
  };
}

/** Shape and digest check only; the persisted ledger and host must still prove authority. */
export function validateObservedResearchRecordPlan(value: unknown): ObservedResearchRecordPlan {
  const plan = asRecord(value, 'observed research plan');
  const binding = validateObservedBinding(plan.binding);

  if (
    Object.keys(plan).length !== OBSERVED_PLAN_KEYS.size ||
    Object.keys(plan).some((key) => !OBSERVED_PLAN_KEYS.has(key)) ||
    !['ObservedResearchRecordPlan/v1', 'ObservedSynthesisRecordPlan/v1'].includes(String(plan.schema))
  )
    fail('observed research plan shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');

  const observationDigest = hash(plan.observation_digest, 'observed observation_digest');
  const resultDigest = hash(plan.result_digest, 'observed result_digest');
  const recordSha256 = hash(plan.record_sha256, 'observed record_sha256');
  const changelogSha256 = hash(plan.changelog_sha256, 'observed changelog_sha256');
  const digestValue = hash(plan.digest, 'observed digest');
  const recordPreSha256Value: unknown = plan.record_pre_sha256;

  const recordPreSha256 =
    recordPreSha256Value === null ? null : hash(recordPreSha256Value, 'observed record_pre_sha256');

  const changelogPreSha256Value: unknown = plan.changelog_pre_sha256;

  const changelogPreSha256 =
    changelogPreSha256Value === null ? null : hash(changelogPreSha256Value, 'observed changelog_pre_sha256');

  const beforeDigestValue: unknown = plan.before_digest;
  const beforeDigest = beforeDigestValue === null ? null : hash(beforeDigestValue, 'observed before_digest');

  if ((recordPreSha256 === null) !== (beforeDigest === null))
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
    observation_digest: observationDigest,
    result_digest: resultDigest,
    record_path: recordPath,
    record_pre_sha256: recordPreSha256,
    record_sha256: recordSha256,
    changelog_path: changelogPath,
    changelog_pre_sha256: changelogPreSha256,
    changelog_sha256: changelogSha256,
    before_digest: beforeDigest,
    digest: digestValue,
  };
}

export function validateObservedActivationUseWritePlan(value: unknown): ObservedActivationUseWritePlan {
  const plan = asRecord(value, 'observed activation use write plan');

  if (
    Object.keys(plan).length !== ACTIVATION_WRITE_PLAN_KEYS.size ||
    Object.keys(plan).some((key) => !ACTIVATION_WRITE_PLAN_KEYS.has(key)) ||
    plan.schema !== 'ObservedActivationUseWritePlan/v1'
  )
    fail('observed activation write plan shape is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const binding = validateObservedBinding(plan.binding);
  const useDigest = hash(plan.use_digest, 'observed use_digest');
  const historySha256 = hash(plan.history_sha256, 'observed history_sha256');
  const digestValue = hash(plan.digest, 'observed digest');
  const historyPreSha256Value: unknown = plan.history_pre_sha256;

  const historyPreSha256 =
    historyPreSha256Value === null ? null : hash(historyPreSha256Value, 'observed history preimage');

  const historyPath = safePointer(plan.history_path, 'observed activation history path');

  if (!historyPath.endsWith('instruction-activation-history.jsonl'))
    fail('observed activation history path is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const { digest: supplied, ...body } = plan;

  if (supplied !== canonicalJsonDigest(body))
    fail('observed activation write plan digest is invalid', 'GAP-RESEARCH-DECISION-DIGEST-001');

  return {
    schema: 'ObservedActivationUseWritePlan/v1',
    binding,
    use_digest: useDigest,
    history_path: historyPath,
    history_pre_sha256: historyPreSha256,
    history_sha256: historySha256,
    digest: digestValue,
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
