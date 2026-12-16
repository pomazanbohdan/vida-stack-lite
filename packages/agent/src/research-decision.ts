import { createHash } from 'node:crypto';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import observedEventSchema from '../schemas/documentation-change-event.v1.schema.json' with { type: 'json' };

const validObservedResearchChangeEvent = new Ajv2020({
  strict: true,
  allErrors: true,
  formats: { 'date-time': true },
}).compile(observedEventSchema);

import {
  loadRuntimeConfig,
  type AgentRuntimeConfig,
  type InstructionRegistry,
  type ResearchDecisionConfig,
} from './config/runtime-config.js';
import type { SafeRepositoryAccess } from './config/safe-repository-access.js';
import type { HostStateStore } from './host-state.js';
import type { StateVersion, WorkIdentity } from './host-state-types.js';
import {
  COMPLETENESS_STATUSES,
  DECISION_ACTIVATION_TRIGGERS,
  DIGEST,
  EVIDENCE_CLASSES,
  EXTERNAL_STATUSES,
  READINESS_STATUSES,
  RESULT_ID,
  ResearchDecisionError,
  asRecord,
  assertDigest,
  date,
  enumValue,
  exactKeys,
  fail,
  hash,
  id,
  optionalSchema,
  recordDigest,
  safeActor,
  safePointer,
  strings,
  text,
  validateActivationUse,
  validateObservedActivationUseWritePlan,
  validateObservedBinding,
  validateObservedResearchRecordPlan,
  CLASS_ORDER,
  MAX_JSON_BYTES,
  OPTION_STATUSES,
  RECORD_KEYS,
  activationHistoryRelative,
  activationMatches,
  cloneJson,
  compareIdentifiers,
  contextValue,
  currentResearchFeature,
  denseArray,
  digest,
  ensureDirectory,
  hasErrorCode,
  isRegisteredHostStateStore,
  mandatoryInstructionIds,
  optionIds,
  optionalText,
  rawSha256,
  readActivationHistory,
  readJson,
  repositoryAccess,
  requireResearchWriteGate,
  requireStableResearchPath,
  requiredResearchRoot,
  researchConfigSnapshot,
  resolveInstructionActivation,
  restoreResearchFiles,
  safeSegment,
  scalarText,
  sha256,
  validateRecordInstructionActivation,
  validateResult,
  validateSynthesis,
  validateSynthesisExternalValidationForResults,
  validateSynthesisReferencesForResults,
  withLock,
  writeAtomic,
  type ActivationUse,
  type ExternalValidation,
  type ObservedActivationUseWritePlan,
  type ObservedResearchBinding,
  type ObservedResearchRecordPlan,
  type RecordInstructionActivation,
  type ResearchCompleteness,
  type ResearchConflict,
  type ResearchDecisionEvidenceClass,
  type ResearchFinding,
  type ResearchOption,
  type ResearchRecommendation,
  type ResearchResult,
  type ResearchResultReadiness,
  type ResearchResultRef,
  type ResearchSourceRef,
  type ResearchSynthesis,
  type ResearchSynthesisConflict,
  type ResearchSynthesisFinding,
  type ResearchUncertainty,
  type DecisionValidationContext,
  type JsonRecord,
  type ResearchDecisionRecordOptions,
} from './research-journal-contract.js';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
} from './orchestration/mastra-session-bridge-contract.js';

import {
  canonicalJson,
  canonicalJsonDigest,
  freezeJsonValue,
  isPlainRecord,
  rfc3339TimestampMilliseconds,
} from './contracts/public-ingress.js';
import { isStringValue } from './contracts/predicate-primitives.js';
import { structuredJsonValue } from './contracts/canonical-json-core.js';

export {
  COMPLETENESS_STATUSES,
  EVIDENCE_CLASSES,
  EXTERNAL_STATUSES,
  READINESS_STATUSES,
  ResearchDecisionError,
  validateActivationUse,
  validateObservedActivationUseWritePlan,
  validateObservedResearchRecordPlan,
  digest,
  resolveInstructionActivation,
  sha256,
  validateSynthesisExternalValidationForResults,
  validateSynthesisReferencesForResults,
};

export type {
  ActivationUse,
  ExternalValidation,
  ObservedActivationUseWritePlan,
  ObservedResearchBinding,
  ObservedResearchRecordPlan,
  RecordInstructionActivation,
  ResearchCompleteness,
  ResearchConflict,
  ResearchDecisionEvidenceClass,
  ResearchFinding,
  ResearchOption,
  ResearchRecommendation,
  ResearchResult,
  ResearchResultReadiness,
  ResearchResultRef,
  ResearchSourceRef,
  ResearchSynthesis,
  ResearchSynthesisConflict,
  ResearchSynthesisFinding,
  ResearchUncertainty,
  ResearchDecisionRecordOptions,
};

export {
  registryDigest,
  validateInstructionRegistry,
  validateResearchResult,
  validateResearchSynthesis,
} from './research-journal-contract.js';

export type {
  ActivationContext,
  ActivationContextInput,
  InstructionActivationCompletenessGap,
  InstructionActivationGap,
  InstructionActivationMissingGap,
  InstructionActivationResolution,
  InstructionBinding,
  ResearchDecisionActivationClass,
} from './research-journal-contract.js';

const MAX_DIRECTORY_ENTRIES = 4096;
const MAX_CHANGELOG_EVENTS = 4096;

const DECISION_STATUSES = ['proposed', 'accepted', 'rejected', 'deferred', 'superseded'] as const;

const DECISION_EVIDENCE_KEYS = new Set(['kind', 'id', 'digest', 'pointer']);

const AUTHORITY_KEYS = new Set([
  'kind',
  'actor',
  'pointer',
  'proof',
  'evidence_digest',
  'checkpoint_revision',
  'checkpoint_digest',
]);

const REVISIT_KEYS = new Set(['trigger', 'condition']);

const DECISION_ACTIVATION_TRIGGER_SET: ReadonlySet<string> = new Set(DECISION_ACTIVATION_TRIGGERS);

export type ResearchDecisionStatus = (typeof DECISION_STATUSES)[number];

export type ResearchDecisionOptionStatus = (typeof OPTION_STATUSES)[number];

export interface DecisionOption extends ResearchOption {
  readonly status: ResearchDecisionOptionStatus;
}

export interface DecisionEvidenceRef {
  readonly kind: ResearchDecisionEvidenceClass;
  readonly id: string;
  readonly digest: string;
  readonly pointer: string;
}

export interface DecisionAuthority {
  readonly kind: 'user' | 'owner' | 'runtime_architect' | 'architect' | 'agent';
  readonly actor: string;
  readonly pointer: string;
  readonly proof: string;
  readonly evidence_digest?: string | null;
  readonly checkpoint_revision?: number;
  readonly checkpoint_digest?: string | null;
}

export interface DecisionRevisit {
  readonly trigger: string;
  readonly condition: string;
}

export interface DecisionRecord {
  readonly $schema?: string;
  readonly schema: 'DecisionRecord/v1';
  readonly decision_id: string;
  readonly work_item_id: string;
  readonly source_revision: string;
  readonly scope_id: string;
  readonly decision_type: 'business' | 'technical';
  readonly statement: string;
  readonly context: string;
  readonly options: readonly DecisionOption[];
  readonly selected_option_id: string | null;
  readonly rationale: string;
  readonly evidence_refs: readonly DecisionEvidenceRef[];
  readonly br_ids: readonly string[];
  readonly sr_ids: readonly string[];
  readonly ac_ids: readonly string[];
  readonly gap_ids: readonly string[];
  readonly authority: DecisionAuthority;
  readonly status: ResearchDecisionStatus;
  readonly supersedes: string | null;
  readonly revisit: DecisionRevisit | null;
  readonly instruction_activation: RecordInstructionActivation;
  readonly actor: string;
  readonly pointer: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly digest: string;
}

export interface ActivationUseResult {
  readonly recorded: boolean;
  readonly replay: boolean;
  readonly use: ActivationUse;
  readonly path: string;
}

export interface DocumentationChangeEvent {
  readonly schema: 'DocumentationChangeEvent/v1';
  readonly event_id: string;
  readonly logical_edit_id: string;
  readonly work_id: string;
  readonly source_revision: string;
  readonly operation: 'init' | 'finalize';
  readonly document_id: string;
  readonly path_before: string | null;
  readonly path_after: string;
  readonly before_sha256: string;
  readonly after_sha256: string;
  readonly actor: string;
  readonly pointer: string;
  readonly timestamp: string;
}

type RecordKind = 'research' | 'synthesis' | 'decision';

type CanonicalRecord = ResearchResult | ResearchSynthesis | DecisionRecord;

function directoryEntries(root: string, relative: string, label: string): readonly string[] {
  const access = repositoryAccess(root);

  if (!access.fileExists(relative, label)) return [];
  const entries = [...access.listFiles(relative, label)];

  if (entries.length > MAX_DIRECTORY_ENTRIES)
    fail(label + ' exceeds directory entry bound', 'GAP-RESEARCH-DECISION-DIRECTORY-BOUND-001');

  return entries;
}

function withOrderedLocks<T>(root: string, relatives: readonly string[], callback: () => T): T {
  const ordered = [...new Set(relatives)].sort(compareIdentifiers);

  const run = (index: number): T =>
    index >= ordered.length ? callback() : withLock(root, ordered[index]!, () => run(index + 1));

  return run(0);
}

function validateDecisionEvidence(input: unknown): DecisionEvidenceRef[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 128) fail('decision evidence_refs invalid');
  const seen = new Set<string>();
  const evidenceRefs: DecisionEvidenceRef[] = [];

  input.forEach((item) => {
    const evidence = asRecord(item, 'decision evidence ref');
    exactKeys(evidence, DECISION_EVIDENCE_KEYS, 'decision evidence ref');
    const kind = enumValue(evidence.kind, EVIDENCE_CLASSES, 'decision evidence kind');

    if (kind === 'Runtime')
      fail('decision Runtime evidence requires an attributable host receipt', 'GAP-RESEARCH-EVIDENCE-PROVENANCE-001');
    const idValue = text(evidence.id, 'decision evidence id', 512);
    const digestValue = hash(evidence.digest, 'decision evidence digest');
    const pointer = safePointer(evidence.pointer, 'decision evidence pointer');
    const identity = kind + ':' + idValue + ':' + digestValue + ':' + pointer;

    if (seen.has(identity)) fail('decision evidence refs contain duplicates');
    seen.add(identity);
    evidenceRefs.push({ kind, id: idValue, digest: digestValue, pointer });
  });

  return evidenceRefs;
}

function validateDecision(
  value: JsonRecord,
  context?: DecisionValidationContext,
): asserts value is DecisionRecord & JsonRecord {
  if (value.schema !== 'DecisionRecord/v1') fail('DecisionRecord schema invalid');
  exactKeys(value, RECORD_KEYS.decision, 'DecisionRecord');
  optionalSchema(value.$schema, 'DecisionRecord');
  denseArray(value.options, 'decision options');
  denseArray(value.evidence_refs, 'decision evidence_refs');

  if (!Object.hasOwn(value, 'supersedes') || !Object.hasOwn(value, 'revisit'))
    fail('DecisionRecord required supersession/revisit fields missing', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  id(value.decision_id, 'decision_id');
  const workItemId = text(value.work_item_id, 'work_item_id', 256);
  const sourceRevision = text(value.source_revision, 'source_revision', 2048);
  const scopeId = text(value.scope_id, 'scope_id', 512);
  const decisionType = enumValue(value.decision_type, ['business', 'technical'], 'decision_type');
  const statement = text(value.statement, 'decision statement', 4096);
  text(value.context, 'decision context', 4096);
  text(value.rationale, 'decision rationale', 8192);
  validateRecordInstructionActivation(value, context);
  const options = optionIds(value.options, 'decision options', true);

  if (!Object.hasOwn(value, 'selected_option_id'))
    fail('selected_option_id is required', 'GAP-RESEARCH-DECISION-SCHEMA-001');
  const selectedOption = optionalText(value.selected_option_id, 'selected_option_id', 128);

  if (selectedOption !== null) {
    id(selectedOption, 'selected_option_id');

    if (!options.has(selectedOption)) fail('selected option missing');
  }

  const evidenceRefs = validateDecisionEvidence(value.evidence_refs);
  const brIds = strings(value.br_ids, 'decision br_ids', 32, 0, 512);
  const srIds = strings(value.sr_ids, 'decision sr_ids', 32, 0, 512);
  const acIds = strings(value.ac_ids, 'decision ac_ids', 32, 0, 512);
  strings(value.gap_ids, 'decision gap_ids', 32, 0, 512);
  const authority = validateAuthority(value.authority);
  const decisionActor = safeActor(value.actor, 'decision actor');
  safePointer(value.pointer, 'decision pointer');
  const created = date(value.created_at, 'decision created_at');
  const updated = date(value.updated_at, 'decision updated_at');
  const updatedTimestamp = rfc3339TimestampMilliseconds(updated);
  const createdTimestamp = rfc3339TimestampMilliseconds(created);

  if (updatedTimestamp === null || createdTimestamp === null || updatedTimestamp < createdTimestamp)
    fail('decision updated_at precedes created_at');
  enumValue(value.status, DECISION_STATUSES, 'decision status');
  optionalText(value.supersedes, 'supersedes', 128);

  if (value.supersedes !== null && value.supersedes !== undefined) id(value.supersedes, 'supersedes');
  validateRevisit(value.revisit);

  const optionValues: readonly unknown[] = Array.isArray(value.options) ? value.options : [];

  const selectedOptions = optionValues.flatMap((item) => {
    const option = asRecord(item, 'decision option');

    return option.status === 'selected' ? [option] : [];
  });

  if (
    selectedOptions.length > 1 ||
    (selectedOption !== null && selectedOptions.length === 1 && selectedOptions[0]?.option_id !== selectedOption)
  )
    fail('decision option selection is inconsistent', 'GAP-DECISION-SELECTION-001');

  if (value.status === 'superseded' && !value.supersedes) fail('superseded decision must identify superseded record');

  if (value.status === 'accepted') {
    if (context && evidenceRefs.some((item) => canonicalEvidenceRelative(item.pointer, context.feature) === null))
      fail('accepted decision evidence must use canonical records', 'GAP-DECISION-EVIDENCE-CANONICAL-001');

    if (selectedOption === null || selectedOptions.length !== 1)
      fail('accepted decision must select one option', 'GAP-DECISION-SELECTION-001');

    if (brIds.length === 0 || srIds.length === 0 || acIds.length === 0)
      fail('accepted decision requires BR/SR/AC bindings', 'GAP-DECISION-TRACE-001');

    if (
      authority.kind === 'agent' ||
      /^(?:agent|researcher|synthesizer|web-researcher|codebase-mapper)(?:[:.-]|$)/i.test(decisionActor) ||
      /^(?:agent|researcher|synthesizer|web-researcher|codebase-mapper)(?:[:.-]|$)/i.test(authority.actor)
    )
      fail('agent recommendation cannot become accepted', 'GAP-DECISION-AGENT-ACCEPT-001');
    const allowed = value.decision_type === 'business' ? ['user', 'owner'] : ['runtime_architect', 'architect'];

    if (!allowed.includes(authority.kind))
      fail('decision authority is not allowed for accepted decision', 'GAP-DECISION-AUTHORITY-001');

    const authorityPrefix =
      value.decision_type === 'business'
        ? authority.kind === 'user'
          ? 'user:'
          : 'owner:'
        : authority.kind === 'runtime_architect'
          ? 'runtime:'
          : 'architect:';

    if (!authority.actor.toLowerCase().startsWith(authorityPrefix))
      fail('decision authority actor is not attributable to its authority kind', 'GAP-DECISION-AUTHORITY-001');
    const authorityEvidence = authority.pointer + ' ' + authority.proof;
    const required = value.decision_type === 'business' ? /QuestionCandidate|HumanAnswer/i : /ArchitectDecision/i;

    if (!required.test(authorityEvidence))
      fail('accepted decision lacks attributable authority evidence', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

    if (context)
      validateAcceptedAuthorityEvidence(
        context.root,
        context.feature,
        {
          decision_type: decisionType,
          work_item_id: workItemId,
          source_revision: sourceRevision,
          scope_id: scopeId,
          statement,
          selected_option_id: selectedOption,
          br_ids: brIds,
          sr_ids: srIds,
          ac_ids: acIds,
        },
        authority,
        context.authority_checkpoint_path,
      );
  }

  if (context)
    resolveCanonicalEvidence(
      context.root,
      context.feature,
      {
        evidence_refs: evidenceRefs,
        work_item_id: workItemId,
        source_revision: sourceRevision,
        scope_id: scopeId,
      },
      context.evidence_stack,
      context,
    );
  assertDigest(value, 'DecisionRecord');
}

function validateAuthority(value: unknown): DecisionAuthority {
  const authority = asRecord(value, 'decision authority');
  exactKeys(authority, AUTHORITY_KEYS, 'decision authority');

  const kind = enumValue(
    authority.kind,
    ['user', 'owner', 'runtime_architect', 'architect', 'agent'],
    'authority.kind',
  );

  const actor = safeActor(authority.actor, 'authority.actor');
  const pointer = safePointer(authority.pointer, 'authority.pointer');
  const proof = text(authority.proof, 'authority.proof', 2048);

  if (Object.hasOwn(authority, 'evidence_digest')) hash(authority.evidence_digest, 'authority evidence_digest');

  if (
    authority.checkpoint_revision !== undefined &&
    (!Number.isInteger(authority.checkpoint_revision) || Number(authority.checkpoint_revision) < 1)
  )
    fail('authority checkpoint_revision invalid', 'GAP-DECISION-AUTHORITY-001');

  if (Object.hasOwn(authority, 'checkpoint_digest')) hash(authority.checkpoint_digest, 'authority checkpoint_digest');

  const validatedAuthority: DecisionAuthority = {
    kind,
    actor,
    pointer,
    proof,
  };

  if (authority.evidence_digest !== undefined)
    Object.assign(validatedAuthority, {
      evidence_digest: isStringValue(authority.evidence_digest) ? authority.evidence_digest : null,
    });

  if (authority.checkpoint_revision !== undefined)
    Object.assign(validatedAuthority, { checkpoint_revision: Number(authority.checkpoint_revision) });

  if (authority.checkpoint_digest !== undefined)
    Object.assign(validatedAuthority, {
      checkpoint_digest: isStringValue(authority.checkpoint_digest) ? authority.checkpoint_digest : null,
    });

  return validatedAuthority;
}

function authorityFragment(value: string, schemaName: string, name: string): string {
  const prefix = schemaName + '#';

  if (!value.startsWith(prefix)) fail(name + ' must point to ' + schemaName, 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
  const fragment = value.slice(prefix.length);

  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(fragment))
    fail(name + ' fragment invalid', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

  return fragment;
}

function authorityCheckpointRelative(
  feature: ResearchDecisionConfig,
  record: Pick<DecisionRecord, 'work_item_id'>,
  configuredPath?: string,
): string {
  const canonical = path.posix.join(
    feature.paths.activation_history,
    safeSegment(record.work_item_id, 'authority work_item_id'),
    'resume.json',
  );

  if (configuredPath !== undefined && configuredPath !== canonical)
    fail('authority checkpoint path must be the current work checkpoint', 'GAP-DECISION-AUTHORITY-001');

  return canonical;
}

function authorityCheckpoint(
  root: string,
  feature: ResearchDecisionConfig,
  record: Pick<DecisionRecord, 'work_item_id'>,
  configuredPath?: string,
): JsonRecord {
  const relative = authorityCheckpointRelative(feature, record, configuredPath);

  try {
    return readJson(root, relative);
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) fail('authority checkpoint is missing', 'GAP-DECISION-AUTHORITY-001');
    throw error;
  }
}

function checkpointScopeId(checkpoint: JsonRecord): string | null {
  const candidate: unknown =
    checkpoint.scope_id !== undefined
      ? checkpoint.scope_id
      : isPlainRecord(checkpoint.scope_contract) && checkpoint.scope_contract.scope_id !== undefined
        ? checkpoint.scope_contract.scope_id
        : isPlainRecord(checkpoint.acceptance_manifest) && checkpoint.acceptance_manifest.scope !== undefined
          ? checkpoint.acceptance_manifest.scope
          : null;

  return isStringValue(candidate) ? candidate : null;
}

function validateAuthorityQuestionCandidates(
  checkpoint: JsonRecord,
  record: Pick<DecisionRecord, 'work_item_id' | 'source_revision'>,
): void {
  const candidates = checkpoint.question_candidates;

  if (!Array.isArray(candidates) || candidates.length > 256)
    fail('authority checkpoint questions are missing', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
  denseArray(candidates, 'authority checkpoint questions');
  const ids = new Set<string>();
  candidates.forEach((item) => {
    const question = asRecord(item, 'authority question candidate');

    if (question.schema !== 'QuestionCandidate/v1')
      fail('authority question candidate schema is invalid', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
    const questionId = text(question.question_id, 'authority question_id', 256);

    if (ids.has(questionId))
      fail('authority checkpoint contains duplicate questions', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
    ids.add(questionId);

    if (question.work_id !== record.work_item_id || question.source_revision !== record.source_revision)
      fail('authority question candidate binding is stale or foreign', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
    strings(question.targets, 'authority question targets', 64, 1, 512);
    const status = enumValue(question.status, ['open', 'answered'], 'authority question status');
    const answerValue = question.answer;

    if (answerValue === null || answerValue === undefined) {
      if (status === 'answered')
        fail('answered authority question has no answer', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

      return;
    }

    const answer = asRecord(answerValue, 'authority human answer');
    const outcome = enumValue(answer.outcome, ['decision', 'cannot_answer', 'defer'], 'authority answer outcome');
    strings(answer.selected ?? [], 'authority answer selected', 64, 0, 256);
    text(answer.quote, 'authority answer quote', 4096);
    safePointer(answer.pointer, 'authority answer pointer');
    date(answer.answered_at, 'authority answer timestamp');

    if (answer.actor !== undefined) safeActor(answer.actor, 'authority answer actor');

    if ((status === 'answered' && outcome !== 'decision') || (status === 'open' && outcome === 'decision'))
      fail('authority question answer status is inconsistent', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
  });
}

function validateAuthorityCheckpointIdentity(
  checkpoint: JsonRecord,
  record: Pick<DecisionRecord, 'work_item_id' | 'source_revision' | 'scope_id'>,
  authority: DecisionAuthority,
): void {
  if (
    checkpoint.schema !== 'WorkCheckpoint/v2' ||
    checkpoint.work_id !== record.work_item_id ||
    checkpoint.source_revision !== record.source_revision ||
    !Number.isInteger(checkpoint.revision) ||
    Number(checkpoint.revision) < 1 ||
    checkpoint.protocol_version !== 'agent-development-runtime/v4' ||
    !isStringValue(checkpoint.lifecycle_state) ||
    !['INTAKE', 'TRACE', 'PLAN', 'EXECUTE', 'VERIFY', 'DELIVERY', 'COMPLETE'].includes(checkpoint.lifecycle_state)
  )
    fail('authority checkpoint is not a current WorkCheckpoint/v2', 'GAP-DECISION-AUTHORITY-001');

  if (checkpoint.lifecycle_state === 'COMPLETE')
    fail('authority checkpoint is already complete', 'GAP-DECISION-AUTHORITY-001');

  if (checkpointScopeId(checkpoint) !== record.scope_id)
    fail('authority checkpoint scope is stale or foreign', 'GAP-DECISION-AUTHORITY-001');

  if (!Number.isInteger(authority.checkpoint_revision) || authority.checkpoint_revision !== Number(checkpoint.revision))
    fail('authority checkpoint revision is missing or stale', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

  if (authority.checkpoint_digest !== digest(checkpoint))
    fail('authority checkpoint digest is missing or stale', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
  validateAuthorityQuestionCandidates(checkpoint, record);
}

function validateAcceptedAuthorityEvidence(
  root: string,
  feature: ResearchDecisionConfig,
  record: Pick<
    DecisionRecord,
    | 'decision_type'
    | 'work_item_id'
    | 'source_revision'
    | 'scope_id'
    | 'statement'
    | 'selected_option_id'
    | 'br_ids'
    | 'sr_ids'
    | 'ac_ids'
  >,
  authority: DecisionAuthority,
  configuredPath?: string,
): void {
  const checkpoint = authorityCheckpoint(root, feature, record, configuredPath);
  validateAuthorityCheckpointIdentity(checkpoint, record, authority);

  if (record.decision_type === 'business') {
    if (
      !['user', 'owner'].includes(authority.kind) ||
      !new RegExp('^' + authority.kind + ':', 'i').test(authority.actor)
    )
      fail('business authority actor is not attributable', 'GAP-DECISION-AUTHORITY-001');
    const questionId = authorityFragment(authority.pointer, 'QuestionCandidate/v1', 'authority pointer');
    const answerId = authorityFragment(authority.proof, 'HumanAnswer/v1', 'authority proof');

    const questionCandidates: readonly unknown[] = Array.isArray(checkpoint.question_candidates)
      ? checkpoint.question_candidates
      : [];

    const question =
      questionCandidates.find(
        (item): item is JsonRecord =>
          isPlainRecord(item) && item.schema === 'QuestionCandidate/v1' && item.question_id === questionId,
      ) ?? null;

    const answerValue = question?.answer;
    const answer = isPlainRecord(answerValue) ? answerValue : null;
    const targetsValue = question?.targets;
    const targets = Array.isArray(targetsValue) ? targetsValue : [];
    const trace = [...record.br_ids, ...record.sr_ids, ...record.ac_ids];

    if (
      !question ||
      question.work_id !== record.work_item_id ||
      question.source_revision !== record.source_revision ||
      question.status !== 'answered' ||
      question.decision_owner !== 'user' ||
      !targets.some((target) => isStringValue(target) && trace.includes(target)) ||
      !answer ||
      answer.outcome !== 'decision'
    )
      fail(
        'authority QuestionCandidate/HumanAnswer is missing or foreign to the decision trace',
        'GAP-DECISION-AUTHORITY-EVIDENCE-001',
      );
    const selected = Array.isArray(answer?.selected) ? answer.selected : [];

    if (selected.length !== 1 || selected[0] !== record.selected_option_id)
      fail('authority HumanAnswer selection does not match the decision option', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
    const answerPointer = isStringValue(answer?.pointer) ? answer.pointer : '';

    if (
      !(
        answerPointer === answerId ||
        answerPointer.endsWith('#' + answerId) ||
        answerPointer.endsWith('/' + answerId) ||
        answerPointer.endsWith(':' + answerId)
      )
    )
      fail('authority HumanAnswer pointer does not match checkpoint answer', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

    if (!answer || answer.actor !== authority.actor)
      fail('authority HumanAnswer actor does not match the approving actor', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

    if (authority.evidence_digest !== digest(question))
      fail('authority QuestionCandidate digest is missing or stale', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

    return;
  }

  const architect = isPlainRecord(checkpoint.architect_decision) ? checkpoint.architect_decision : null;
  const decisionId = authorityFragment(authority.pointer, 'ArchitectDecision/v1', 'authority pointer');
  const proofId = authorityFragment(authority.proof, 'ArchitectDecision/v1', 'authority proof');

  if (proofId !== decisionId)
    fail('authority ArchitectDecision proof does not match pointer', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

  if (
    !architect ||
    architect.schema !== 'ArchitectDecision/v1' ||
    architect.decision_id !== decisionId ||
    architect.work_id !== record.work_item_id ||
    architect.source_revision !== record.source_revision ||
    architect.architect_id !== authority.actor
  )
    fail('authority ArchitectDecision is missing or foreign', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');

  if (architect.decision !== record.statement)
    fail(
      'authority ArchitectDecision statement does not match the decision record',
      'GAP-DECISION-AUTHORITY-EVIDENCE-001',
    );

  if (!/^(?:architect|runtime):/i.test(authority.actor))
    fail('technical authority actor is not attributable', 'GAP-DECISION-AUTHORITY-001');

  if (authority.evidence_digest !== digest(architect))
    fail('authority ArchitectDecision digest is missing or stale', 'GAP-DECISION-AUTHORITY-EVIDENCE-001');
}

function canonicalEvidenceRelative(pointer: string, feature: ResearchDecisionConfig): string | null {
  if (pointer.includes('#') || pointer.includes('\\')) return null;
  const relative = pointer;
  const normalized = path.posix.normalize(relative);

  if (!relative || normalized !== relative || relative.startsWith('./') || relative.includes('//')) return null;

  const suffix = ['.research.json', '.synthesis.json', '.decision.json'].find((candidate) =>
    relative.endsWith(candidate),
  );

  if (!suffix) return null;
  const underResearch = relative.startsWith(feature.paths.research_records + '/');
  const underDecision = relative.startsWith(feature.paths.decision_records + '/');

  if ((suffix === '.research.json' || suffix === '.synthesis.json') && !underResearch) return null;

  if (suffix === '.decision.json' && !underDecision) return null;

  return relative;
}

function recordKindForRelative(relative: string): RecordKind | null {
  if (relative.endsWith('.research.json')) return 'research';

  if (relative.endsWith('.synthesis.json')) return 'synthesis';

  if (relative.endsWith('.decision.json')) return 'decision';

  return null;
}

function canonicalRecordPaths(feature: ResearchDecisionConfig, kind: RecordKind, value: JsonRecord): readonly string[] {
  const primary = recordPath(feature, kind, value);

  return kind === 'research' ? [primary, researchCollisionPath(feature, value)] : [primary];
}

function canonicalEvidenceClasses(kind: RecordKind, evidence: JsonRecord): ReadonlySet<string> {
  if (kind === 'decision') return new Set(['Decision']);

  if (kind === 'research') {
    return new Set(
      Array.isArray(evidence.evidence_classes)
        ? evidence.evidence_classes.filter((item): item is string => isStringValue(item))
        : [],
    );
  }

  return new Set(
    Array.isArray(evidence.findings)
      ? evidence.findings.flatMap((item) =>
          isPlainRecord(item) && isStringValue(item.evidence_class) ? [item.evidence_class] : [],
        )
      : [],
  );
}

function resolveCanonicalEvidence(
  root: string,
  feature: ResearchDecisionConfig,
  record: Pick<DecisionRecord, 'evidence_refs' | 'work_item_id' | 'source_revision' | 'scope_id'>,
  seen: ReadonlySet<string> = new Set(),
  context?: DecisionValidationContext,
): void {
  const stack = new Set(seen);

  if (context?.current_record_path) stack.add(context.current_record_path);
  record.evidence_refs.forEach((reference) => {
    const relative = canonicalEvidenceRelative(reference.pointer, feature);

    if (relative === null)
      fail('decision evidence pointer is not canonical: ' + reference.pointer, 'GAP-DECISION-EVIDENCE-CANONICAL-001');

    if (stack.has(relative)) fail('decision evidence cycle detected: ' + relative, 'GAP-RESEARCH-EVIDENCE-001');
    const kind = recordKindForRelative(relative);

    if (kind === null)
      fail('decision evidence suffix is not canonical: ' + relative, 'GAP-DECISION-EVIDENCE-CANONICAL-001');
    let evidence: JsonRecord;

    try {
      evidence = readJson(root, relative);
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) fail('decision evidence is missing: ' + relative, 'GAP-RESEARCH-EVIDENCE-001');
      throw error;
    }

    const schema =
      kind === 'research' ? 'ResearchResult/v1' : kind === 'synthesis' ? 'ResearchSynthesis/v1' : 'DecisionRecord/v1';

    if (evidence.schema !== schema)
      fail('decision evidence schema does not match its suffix: ' + relative, 'GAP-RESEARCH-EVIDENCE-001');

    if (!canonicalRecordPaths(feature, kind, evidence).includes(relative))
      fail('decision evidence path is not canonical: ' + relative, 'GAP-DECISION-EVIDENCE-CANONICAL-001');

    if (evidence.digest !== reference.digest)
      fail('decision evidence digest is stale: ' + relative, 'GAP-RESEARCH-EVIDENCE-001');

    if (
      evidence.work_item_id !== record.work_item_id ||
      evidence.source_revision !== record.source_revision ||
      evidence.scope_id !== record.scope_id
    )
      fail('decision evidence is foreign or stale: ' + relative, 'GAP-RESEARCH-EVIDENCE-001');
    const identityField = kind === 'research' ? 'result_id' : kind === 'synthesis' ? 'bundle_id' : 'decision_id';
    const identity = evidence[identityField];

    if (!isStringValue(identity) || reference.id !== identity)
      fail('decision evidence identity does not match: ' + relative, 'GAP-RESEARCH-EVIDENCE-001');

    if (!canonicalEvidenceClasses(kind, evidence).has(reference.kind))
      fail(
        'decision evidence class is not proven by the canonical record: ' + relative,
        'GAP-RESEARCH-EVIDENCE-PROVENANCE-001',
      );
    const nextSeen = new Set(stack);
    nextSeen.add(relative);

    const evidenceContext = context
      ? { ...context, current_record_path: relative, evidence_stack: nextSeen }
      : {
          root,
          feature,
          authority_checkpoint_path: undefined,
          current_record_path: relative,
          evidence_stack: nextSeen,
        };

    if (kind === 'research') validateResult(evidence, evidenceContext);
    else if (kind === 'synthesis') {
      validateSynthesis(evidence, evidenceContext);
      validateSynthesisReferences(root, feature, evidence);
      validateSynthesisExternalValidation(root, feature, evidence);
    } else validateDecision(evidence, evidenceContext);
  });
}

function validateRevisit(value: unknown): void {
  if (value === null || value === undefined) return;
  const revisit = asRecord(value, 'decision revisit');
  exactKeys(revisit, REVISIT_KEYS, 'decision revisit');
  text(revisit.trigger, 'revisit trigger', 256);
  text(revisit.condition, 'revisit condition', 2048);
}

function settings(root: string): ResearchDecisionConfig {
  const config: AgentRuntimeConfig = loadRuntimeConfig(root);

  return config.research_decision;
}

function normalizeActivationUse(input: unknown): JsonRecord {
  const value = cloneJson(isPlainRecord(input) ? input : {});
  const suppliedDigest = value.digest;

  if (!value.schema) value.schema = 'InstructionActivationUse/v1';

  if (!value.use_id) value.use_id = 'use-' + (scalarText(value.work_item_id) ?? 'work') + '-' + Date.now();

  if (!value.timestamp) value.timestamp = new Date().toISOString();
  delete value.digest;
  const computedDigest = recordDigest(value);

  if (suppliedDigest !== undefined && suppliedDigest !== computedDigest)
    fail('InstructionActivationUse digest mismatch', 'GAP-RESEARCH-DECISION-DIGEST-001');
  value.digest = computedDigest;

  return value;
}

function validateActivationUseRegistry(value: ActivationUse, registry: InstructionRegistry): void {
  if (value.registry_digest !== registry.digest)
    fail('activation use registry digest is stale', 'GAP-INSTRUCTION-USE-REGISTRY-001');

  const context = contextValue({
    intent: value.trigger,
    risk: value.risk,
    lane: value.lane,
    phase: value.phase,
    lifecycle_phase: value.phase,
    contour: value.scope_id,
    scope_id: value.scope_id,
    work_item_id: value.work_item_id,
    source_revision: value.source_revision,
    artifact_kind: DECISION_ACTIVATION_TRIGGER_SET.has(value.trigger)
      ? 'decision'
      : value.phase === 'plan' && value.lane === 'synthesizer'
        ? 'synthesis'
        : 'research',
    triggers: [value.trigger],
    required_instruction_ids: value.required_instruction_ids,
  });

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
  const required = [...new Set([...mandatoryInstructionIds(context), ...context.required_instruction_ids])];

  if (required.some((instructionId) => !selected.some((instruction) => instruction.instruction_id === instructionId)))
    fail('activation use is missing a mandatory instruction', 'GAP-INSTRUCTION-USE-REGISTRY-001');
  const expectedIds = selected.map((instruction) => instruction.instruction_id);

  const expectedSourceDigests = selected.map((instruction) => ({
    instruction_id: instruction.instruction_id,
    source_sha256: instruction.source_sha256,
  }));

  if (
    canonicalJson(value.required_instruction_ids) !== canonicalJson(context.required_instruction_ids) ||
    canonicalJson(value.instruction_ids) !== canonicalJson(expectedIds) ||
    canonicalJson(value.source_digests) !== canonicalJson(expectedSourceDigests)
  )
    fail('activation use does not match deterministic registry resolution', 'GAP-INSTRUCTION-USE-REGISTRY-001');
}

function activationCheckpointRevision(root: string, feature: ResearchDecisionConfig, workItemId: string): number {
  const relative = path.posix.join(
    feature.paths.activation_history,
    safeSegment(workItemId, 'activation work_item_id'),
    'resume.json',
  );

  if (!repositoryAccess(root).fileExists(relative, 'activation checkpoint'))
    fail('activation use expected revision cannot be verified', 'GAP-INSTRUCTION-USE-CAS-001');
  const checkpoint = readJson(root, relative);
  const revision = checkpoint.revision ?? checkpoint.checkpoint_revision;

  if (!Number.isInteger(revision) || Number(revision) < 1)
    fail('activation checkpoint revision is invalid', 'GAP-INSTRUCTION-USE-CAS-001');

  return Number(revision);
}

export function recordInstructionActivationUse(
  input: unknown,
  options: ResearchDecisionRecordOptions = {},
): ActivationUseResult {
  const root = requiredResearchRoot(options);
  const gate = requireResearchWriteGate(options, root);
  const value = validateActivationUse(normalizeActivationUse(input));
  safeSegment(value.work_item_id, 'use work_item_id');

  if (
    options.expectedRevision !== undefined &&
    (!Number.isInteger(options.expectedRevision) || options.expectedRevision < 1)
  )
    fail('activation use expected revision invalid', 'GAP-INSTRUCTION-USE-CAS-001');
  const snapshot = researchConfigSnapshot(root);
  const feature = snapshot.feature;
  const relative = activationHistoryRelative(feature, value.work_item_id);
  let undo: string | null | undefined;

  const write = () =>
    withLock(root, relative, () => {
      const currentFeature = currentResearchFeature(root, snapshot.digest);
      requireStableResearchPath(
        relative,
        activationHistoryRelative(currentFeature, value.work_item_id),
        'activation history',
      );
      validateActivationUseRegistry(value, currentFeature.registry);

      if (
        options.expectedRevision !== undefined &&
        activationCheckpointRevision(root, currentFeature, value.work_item_id) !== options.expectedRevision
      )
        fail('activation use expected revision is stale', 'GAP-INSTRUCTION-USE-CAS-001');
      const history = readActivationHistory(root, currentFeature, value.work_item_id);
      const same = history.find((candidate) => candidate.use_id === value.use_id);

      if (same) {
        validateActivationUseRegistry(same, currentFeature.registry);

        if (same.digest !== value.digest)
          fail('activation use replay digest mismatch', 'GAP-INSTRUCTION-USE-REPLAY-001');

        return { recorded: false, replay: true, use: same, path: relative };
      }

      const activationContext = contextValue({
        intent: value.trigger,
        risk: value.risk,
        lane: value.lane,
        phase: value.phase,
        lifecycle_phase: value.phase,
        contour: value.scope_id,
        scope_id: value.scope_id,
        work_item_id: value.work_item_id,
        source_revision: value.source_revision,
        artifact_kind: DECISION_ACTIVATION_TRIGGER_SET.has(value.trigger) ? 'decision' : 'research',
        triggers: [value.trigger],
        required_instruction_ids: value.required_instruction_ids,
      });

      const resolution = resolveInstructionActivation(activationContext, { root, write_cache: false });
      const blocking = resolution.gaps.filter((gap) => gap.blocking === true);

      if (blocking.length > 0)
        fail('activation use has a blocking resolver gap: ' + blocking[0]!.code, 'GAP-INSTRUCTION-USE-REGISTRY-001');
      // A resolver that refreshes the cache reports "refreshed" to its caller.
      // The independent validation lookup necessarily observes that persisted
      // cache as "hit". Treat the two states as one successful handoff.

      const cacheStatusMatches =
        value.cache_status === resolution.cache_status ||
        (value.cache_status === 'refreshed' && resolution.cache_status === 'hit');

      if (!cacheStatusMatches)
        fail('activation use cache_status does not match current resolution', 'GAP-INSTRUCTION-USE-CACHE-001');
      ensureDirectory(root, path.posix.dirname(relative));
      const access = repositoryAccess(root);

      const previous = access.fileExists(relative, 'activation history')
        ? access.readText(relative, 'activation history')
        : null;

      undo = previous;
      const prior = previous ?? '';
      writeAtomic(root, relative, prior + JSON.stringify(value) + '\n');
      currentResearchFeature(root, snapshot.digest);

      return { recorded: true, replay: false, use: value, path: relative };
    });

  const result = gate.store.withWorkingMutation(
    root,
    gate.generation,
    () =>
      options.expectedRevision !== undefined
        ? withOrderedLocks(
            root,
            [
              path.posix.join(
                feature.paths.activation_history,
                safeSegment(value.work_item_id, 'activation work_item_id'),
                'resume.json',
              ),
            ],
            write,
          )
        : write(),
    () => {
      if (undo !== undefined) restoreResearchFiles(root, [[relative, undo]]);
    },
  );

  currentResearchFeature(root, snapshot.digest);

  return result;
}

function slug(value: unknown, defaultValue: string): string {
  const normalized = scalarText(value) ?? '';

  const candidate = normalized
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);

  return RESULT_ID.test(candidate) ? candidate : defaultValue;
}

function topicSlug(value: unknown, prefix: string): string {
  const source = scalarText(value) ?? '';

  return slug(source, prefix + '-' + digest(source).slice(0, 16));
}

function recordContourDigest(value: JsonRecord): string {
  return digest({
    work_item_id: value.work_item_id,
    scope_id: value.scope_id,
    source_revision: value.source_revision,
  }).slice(0, 16);
}

function recordPath(feature: ResearchDecisionConfig, kind: RecordKind, value: JsonRecord): string {
  const contour = recordContourDigest(value);

  if (kind === 'research')
    return path.posix.join(
      feature.paths.research_records,
      safeSegment(topicSlug(value.topic, 'research') + '--' + contour, 'research topic') + '.research.json',
    );

  if (kind === 'synthesis')
    return path.posix.join(
      feature.paths.research_records,
      safeSegment(topicSlug(value.topic, 'synthesis') + '--' + contour, 'synthesis topic') + '.synthesis.json',
    );

  return path.posix.join(
    feature.paths.decision_records,
    safeSegment(scalarText(value.decision_id) ?? 'decision', 'decision id') + '.decision.json',
  );
}

function recordId(value: JsonRecord, kind: RecordKind): string {
  if (kind === 'research') return scalarText(value.result_id) ?? '';

  if (kind === 'synthesis') return scalarText(value.bundle_id) ?? '';

  return scalarText(value.decision_id) ?? '';
}

function canonicalDirectoryRecords(
  root: string,
  feature: ResearchDecisionConfig,
  kind: 'research',
  context?: DecisionValidationContext,
): readonly { readonly path: string; readonly value: ResearchResult }[];
function canonicalDirectoryRecords(
  root: string,
  feature: ResearchDecisionConfig,
  kind: 'synthesis',
  context?: DecisionValidationContext,
): readonly { readonly path: string; readonly value: ResearchSynthesis }[];
function canonicalDirectoryRecords(
  root: string,
  feature: ResearchDecisionConfig,
  kind: 'decision',
  context?: DecisionValidationContext,
): readonly { readonly path: string; readonly value: DecisionRecord }[];
function canonicalDirectoryRecords(
  root: string,
  feature: ResearchDecisionConfig,
  kind: RecordKind,
  context?: DecisionValidationContext,
): readonly { readonly path: string; readonly value: CanonicalRecord }[] {
  const relative = kind === 'decision' ? feature.paths.decision_records : feature.paths.research_records;
  const suffix = kind === 'research' ? '.research.json' : kind === 'synthesis' ? '.synthesis.json' : '.decision.json';

  const schema =
    kind === 'research' ? 'ResearchResult/v1' : kind === 'synthesis' ? 'ResearchSynthesis/v1' : 'DecisionRecord/v1';

  return directoryEntries(root, relative, kind + ' records')
    .filter((file) => file.endsWith(suffix))
    .sort(compareIdentifiers)
    .map((file) => {
      const recordRelative = path.posix.join(relative, file);
      const raw = readJson(root, recordRelative);

      if (raw.schema !== schema)
        fail('record schema does not match its suffix: ' + recordRelative, 'GAP-RESEARCH-DECISION-SOURCE-001');

      let value: CanonicalRecord;

      if (kind === 'research') {
        validateResult(raw, context);
        value = raw;
      } else if (kind === 'synthesis') {
        validateSynthesis(raw, context);
        value = raw;
      } else {
        validateDecision(raw, context);
        value = raw;
      }

      if (!canonicalRecordPaths(feature, kind, raw).includes(recordRelative))
        fail('record path is not canonical: ' + recordRelative, 'GAP-RESEARCH-DECISION-PATH-001');

      return { path: recordRelative, value };
    });
}

function existingRecord(root: string, relative: string): JsonRecord | null {
  if (!repositoryAccess(root).fileExists(relative, 'record path')) return null;

  return readJson(root, relative);
}

function ensureScope(existing: JsonRecord | null, current: JsonRecord, kind: RecordKind): void {
  if (!existing) return;

  if (
    existing.work_item_id !== current.work_item_id ||
    existing.source_revision !== current.source_revision ||
    existing.scope_id !== current.scope_id
  )
    fail(kind + ' record belongs to another work scope', 'GAP-RESEARCH-DECISION-SCOPE-001');
}

function assertReadScope(value: JsonRecord, options: ResearchDecisionRecordOptions): void {
  for (const [key, name] of [
    ['work_item_id', 'work scope'],
    ['source_revision', 'source revision'],
    ['scope_id', 'scope'],
  ] as const) {
    const expected = options[key];

    if (expected !== undefined && expected !== value[key])
      fail(name + ' binding is foreign or stale', 'GAP-RESEARCH-DECISION-SCOPE-001');
  }
}

function researchChangeEvent(
  input: JsonRecord,
  operation: 'init' | 'finalize',
  before: string | null,
  after: string,
  relative: string,
): DocumentationChangeEvent {
  const kind =
    input.schema === 'ResearchResult/v1'
      ? 'research'
      : input.schema === 'ResearchSynthesis/v1'
        ? 'synthesis'
        : 'decision';

  const documentId = recordId(input, kind);

  const schema =
    kind === 'research' ? 'ResearchResult/v1' : kind === 'synthesis' ? 'ResearchSynthesis/v1' : 'DecisionRecord/v1';

  const logicalEditId = schema + ':' + relative;
  const workItemId = text(input.work_item_id, 'work_item_id', 256);
  const sourceRevision = text(input.source_revision, 'source_revision', 2048);
  const actor = safeActor(input.actor);
  const pointer = safePointer(input.pointer);
  const timestamp = date(input.updated_at, 'updated_at');

  const event: DocumentationChangeEvent = {
    schema: 'DocumentationChangeEvent/v1',
    event_id:
      'documentation-event-' +
      digest({ work_item_id: workItemId, logical_edit_id: logicalEditId, operation, before, after }),
    logical_edit_id: logicalEditId,
    work_id: workItemId,
    source_revision: sourceRevision,
    operation,
    document_id: documentId,
    path_before: before ? relative : null,
    path_after: relative,
    before_sha256: before ?? '0'.repeat(64),
    after_sha256: after,
    actor,
    pointer,
    timestamp,
  };

  return event;
}

function researchChangeEventFromBytes(
  input: JsonRecord,
  operation: 'init' | 'finalize',
  beforeBytes: string | null,
  afterBytes: string,
  relative: string,
): DocumentationChangeEvent {
  return researchChangeEvent(
    input,
    operation,
    beforeBytes === null ? null : sha256(beforeBytes),
    sha256(afterBytes),
    relative,
  );
}

function validateStoredRecord(
  value: JsonRecord,
  kind: RecordKind,
  context?: DecisionValidationContext,
): CanonicalRecord {
  if (kind === 'research') {
    validateResult(value, context);

    return value;
  }

  if (kind === 'synthesis') {
    validateSynthesis(value, context);

    return value;
  }

  validateDecision(value, context);

  return value;
}

function enforceRecordCas(
  prior: JsonRecord | null,
  value: JsonRecord,
  expectedDigest: string | undefined,
  kind: RecordKind,
  context?: DecisionValidationContext,
): void {
  if (!prior) {
    if (expectedDigest !== undefined)
      fail(kind + ' create expected an existing digest', 'GAP-RESEARCH-DECISION-CAS-001');

    return;
  }

  if (kind === 'research' && prior.result_id !== value.result_id)
    fail('one living research record is allowed per topic', 'GAP-RESEARCH-DUPLICATE-TOPIC-001');

  if (kind === 'synthesis' && prior.bundle_id !== value.bundle_id)
    fail('one living synthesis record is allowed per topic', 'GAP-RESEARCH-DUPLICATE-TOPIC-001');
  validateStoredRecord(prior, kind, context);

  if (kind === 'decision' && prior.digest === value.digest) return;

  if (expectedDigest !== undefined && prior.digest !== expectedDigest)
    fail(kind + ' record CAS digest is stale', 'GAP-RESEARCH-DECISION-CAS-001');

  if (expectedDigest === undefined && prior.digest !== value.digest)
    fail(kind + ' update requires expected digest', 'GAP-RESEARCH-DECISION-CAS-001');

  if (kind === 'decision' && (prior.status === 'accepted' || prior.status === 'superseded'))
    fail('accepted decision records are immutable; create a superseding record', 'GAP-DECISION-IMMUTABLE-001');
}

function synthesisResults(
  root: string,
  feature: ResearchDecisionConfig,
  value: ResearchSynthesis,
): readonly ResearchResult[] {
  const records = canonicalDirectoryRecords(root, feature, 'research');

  return value.result_refs.map((reference) => {
    const entry = records.find((candidate) => candidate.value.result_id === reference.result_id);

    if (!entry)
      fail('research synthesis references missing result: ' + reference.result_id, 'GAP-RESEARCH-REFERENCE-001');
    const result = entry.value;

    if (
      result.digest !== reference.digest ||
      result.work_item_id !== value.work_item_id ||
      result.source_revision !== value.source_revision ||
      result.scope_id !== value.scope_id
    )
      fail('research synthesis reference is stale or foreign: ' + reference.result_id, 'GAP-RESEARCH-REFERENCE-001');

    return result;
  });
}

function validateSynthesisReferences(root: string, feature: ResearchDecisionConfig, value: ResearchSynthesis): void {
  validateSynthesisReferencesForResults(value, synthesisResults(root, feature, value));
}

function validateSynthesisExternalValidation(
  root: string,
  feature: ResearchDecisionConfig,
  value: ResearchSynthesis,
): void {
  validateSynthesisExternalValidationForResults(value, synthesisResults(root, feature, value));
}

function validateSupersession(root: string, feature: ResearchDecisionConfig, value: DecisionRecord): void {
  if (!value.supersedes) return;

  if (value.supersedes === value.decision_id) fail('decision cannot supersede itself', 'GAP-DECISION-SUPERSESSION-001');
  const visited = new Set<string>([value.decision_id]);
  let supersededId: string | null = value.supersedes;

  for (let depth = 0; supersededId !== null; depth += 1) {
    if (depth >= 128) fail('decision supersession chain exceeds bound', 'GAP-DECISION-SUPERSESSION-001');

    if (visited.has(supersededId)) fail('decision supersession cycle detected', 'GAP-DECISION-SUPERSESSION-001');
    visited.add(supersededId);
    const relative = path.posix.join(feature.paths.decision_records, supersededId + '.decision.json');
    const prior = existingRecord(root, relative);

    if (!prior) fail('superseded decision is missing', 'GAP-DECISION-SUPERSESSION-001');

    if (!canonicalRecordPaths(feature, 'decision', prior).includes(relative))
      fail('superseded decision path is not canonical', 'GAP-DECISION-SUPERSESSION-001');

    validateDecision(prior, {
      root,
      feature,
      authority_checkpoint_path: undefined,
      current_record_path: relative,
      evidence_stack: new Set([relative]),
    });
    const priorDecision = prior;

    if (priorDecision.work_item_id !== value.work_item_id || priorDecision.scope_id !== value.scope_id)
      fail('superseded decision is outside current scope', 'GAP-DECISION-SCOPE-001');

    if (priorDecision.decision_type !== value.decision_type)
      fail('superseded decision type does not match', 'GAP-DECISION-SUPERSESSION-001');

    if (!['proposed', 'accepted', 'deferred'].includes(priorDecision.status))
      fail('superseded decision has an invalid target status', 'GAP-DECISION-SUPERSESSION-001');
    supersededId = priorDecision.supersedes;
  }
}

function researchCollisionPath(feature: ResearchDecisionConfig, value: JsonRecord): string {
  const topic = scalarText(value.topic) ?? '';

  return path.posix.join(
    feature.paths.research_records,
    safeSegment(
      topicSlug(topic, 'research') + '--' + recordContourDigest(value) + '-' + digest(topic).slice(0, 16),
      'research collision topic',
    ) + '.research.json',
  );
}

function validateSynthesisIdentity(
  root: string,
  feature: ResearchDecisionConfig,
  value: JsonRecord,
  relative: string,
): void {
  for (const entry of canonicalDirectoryRecords(root, feature, 'synthesis')) {
    if (entry.path === relative) continue;
    const prior = entry.value;

    if (prior.bundle_id === value.bundle_id)
      fail('research synthesis bundle_id already belongs to another canonical contour', 'GAP-RESEARCH-IDENTITY-001');
  }
}

function validateResearchIdentity(
  root: string,
  feature: ResearchDecisionConfig,
  value: JsonRecord,
  relative: string,
): void {
  for (const entry of canonicalDirectoryRecords(root, feature, 'research')) {
    if (entry.path === relative) continue;
    const prior = entry.value;

    if (prior.result_id === value.result_id)
      fail('research result_id already belongs to another topic', 'GAP-RESEARCH-IDENTITY-001');

    if (
      prior.work_item_id === value.work_item_id &&
      prior.scope_id === value.scope_id &&
      prior.source_revision === value.source_revision &&
      prior.topic === value.topic
    )
      fail(
        'one living research record is allowed per work/scope/source topic contour',
        'GAP-RESEARCH-DUPLICATE-TOPIC-001',
      );
  }
}

export function validateDecisionRecord(value: unknown, options: ResearchDecisionRecordOptions = {}): DecisionRecord {
  const record = asRecord(value, 'DecisionRecord');

  if (options.root === undefined) {
    validateDecision(record);

    return record;
  }

  const root = requiredResearchRoot(options);
  const feature = settings(root);
  const currentRecordPath = recordPath(feature, 'decision', record);

  const context: DecisionValidationContext = {
    root,
    feature,
    authority_checkpoint_path: options.authority_checkpoint_path,
    current_record_path: currentRecordPath,
    evidence_stack: new Set([currentRecordPath]),
  };

  validateDecision(record, context);

  return record;
}

export interface ObservedResearchRecordInput {
  readonly root: string;
  readonly result: ResearchResult | ResearchSynthesis;
  readonly observation: SessionBridgeObservation;
  readonly binding: ObservedResearchBinding;
  readonly host_state: HostStateStore;
  readonly readCurrent: () => ObservedResearchBinding;
}

export interface ObservedActivationUseWriteInput {
  readonly root: string;
  readonly use: ActivationUse;
  readonly binding: ObservedResearchBinding;
  readonly host_state: HostStateStore;
  readonly readCurrent: () => ObservedResearchBinding;
}

function activationWriteContext(input: ObservedActivationUseWriteInput) {
  const root = requiredResearchRoot({ root: input.root });
  const binding = validateObservedBinding(input.binding);

  const gate = requireResearchWriteGate(
    { root, host_state: input.host_state, expected_maintenance_generation: binding.maintenance_generation },
    root,
  );

  gate.store.withWorkingMutation(
    root,
    gate.generation,
    () => undefined,
    () => undefined,
  );
  const snapshot = researchConfigSnapshot(root);

  if (
    snapshot.digest !== binding.config_digest ||
    canonicalJsonDigest(input.readCurrent()) !== canonicalJsonDigest(binding)
  )
    fail('observed activation reservation is foreign or stale', 'GAP-INSTRUCTION-USE-CAS-001');
  const use = validateActivationUse(input.use);

  if (
    use.work_item_id !== binding.work_id ||
    use.scope_id !== binding.scope_id ||
    use.source_revision !== binding.source_revision
  )
    fail('observed activation use scope is foreign', 'GAP-INSTRUCTION-USE-BINDING-001');
  validateActivationUseRegistry(use, snapshot.feature.registry);

  const resolution = resolveInstructionActivation(
    {
      intent: use.trigger,
      risk: use.risk,
      lane: use.lane,
      phase: use.phase,
      lifecycle_phase: use.phase,
      contour: use.scope_id,
      scope_id: use.scope_id,
      work_item_id: use.work_item_id,
      source_revision: use.source_revision,
      artifact_kind: use.phase === 'plan' && use.lane === 'synthesizer' ? 'synthesis' : 'research',
      triggers: [use.trigger],
      required_instruction_ids: use.required_instruction_ids,
    },
    { root, write_cache: false },
  );

  if (
    resolution.gaps.some((gap) => gap.blocking) ||
    !(
      use.cache_status === resolution.cache_status ||
      (use.cache_status === 'refreshed' && resolution.cache_status === 'hit')
    )
  )
    fail('observed activation use differs from current instruction resolution', 'GAP-INSTRUCTION-USE-REGISTRY-001');

  return {
    root,
    feature: snapshot.feature,
    use,
    relative: activationHistoryRelative(snapshot.feature, use.work_item_id),
    access: repositoryAccess(root),
  };
}

/** Read-only plan for the issued instruction set; the host must CAS-persist it before dispatch. */
export async function prepareInstructionActivationUseWrite(
  input: ObservedActivationUseWriteInput,
): Promise<ObservedActivationUseWritePlan> {
  const context = activationWriteContext(input);
  const { access, relative, use } = context;

  const previous = access.fileExists(relative, 'activation history')
    ? access.readText(relative, 'activation history')
    : null;

  if (
    readActivationHistory(context.root, context.feature, use.work_item_id).some(
      (candidate) => candidate.use_id === use.use_id,
    )
  )
    fail('activation use already exists; prior durable reservation required', 'GAP-INSTRUCTION-USE-REPLAY-001');
  const next = (previous ?? '') + canonicalJson(use) + '\n';

  if (Buffer.byteLength(next, 'utf8') > MAX_JSON_BYTES)
    fail('activation history exceeds bound', 'GAP-INSTRUCTION-USE-BOUND-001');

  const body = {
    schema: 'ObservedActivationUseWritePlan/v1' as const,
    binding: input.binding,
    use_digest: use.digest,
    history_path: relative,
    history_pre_sha256: previous === null ? null : rawSha256(previous),
    history_sha256: rawSha256(next),
  };

  return validateObservedActivationUseWritePlan(freezeJsonValue({ ...body, digest: canonicalJsonDigest(body) }));
}

/** Persist an already-CAS-reserved use, or replay its exact completed history bytes. */
export async function applyInstructionActivationUseWriteAsync(
  input: ObservedActivationUseWriteInput & {
    readonly plan: ObservedActivationUseWritePlan;
  },
): Promise<{ readonly path: string; readonly sha256: string; readonly replay: boolean }> {
  const plan = validateObservedActivationUseWritePlan(input.plan);
  const root = requiredResearchRoot({ root: input.root });
  const access = repositoryAccess(root);
  ensureDirectory(root, path.posix.dirname(plan.history_path));

  return access.withExclusiveLockAsync(plan.history_path + '.lock', 'activation history lock', async () => {
    const context = activationWriteContext(input);

    if (
      context.relative !== plan.history_path ||
      plan.use_digest !== context.use.digest ||
      canonicalJsonDigest(plan.binding) !== canonicalJsonDigest(input.binding)
    )
      fail('activation write plan is foreign or stale', 'GAP-INSTRUCTION-USE-CAS-001');

    const before = access.fileExists(plan.history_path, 'activation history')
      ? access.readText(plan.history_path, 'activation history')
      : null;

    const currentHash = before === null ? null : rawSha256(before);
    const replay = currentHash === plan.history_sha256;

    if (!replay) {
      if (currentHash !== plan.history_pre_sha256)
        fail('activation history changed after reservation', 'GAP-INSTRUCTION-USE-CAS-001');
      const next = (before ?? '') + canonicalJson(context.use) + '\n';

      if (rawSha256(next) !== plan.history_sha256 || Buffer.byteLength(next, 'utf8') > MAX_JSON_BYTES)
        fail('activation write plan does not match current history', 'GAP-INSTRUCTION-USE-CAS-001');

      if (before === null) await access.writeExclusiveAsync(plan.history_path, next, 'activation history');
      else await access.replaceAtomicAsync(plan.history_path, plan.history_pre_sha256!, next, 'activation history');
    }

    activationWriteContext(input);

    if (rawSha256(access.readText(plan.history_path, 'activation history')) !== plan.history_sha256)
      fail('activation history changed after persistence', 'GAP-INSTRUCTION-USE-CAS-001');

    return { path: plan.history_path, sha256: plan.history_sha256, replay };
  });
}

interface ObservedResearchContext {
  readonly root: string;
  readonly feature: ResearchDecisionConfig;
  readonly value: JsonRecord;
  readonly kind: 'research' | 'synthesis';
  readonly relative: string;
  readonly access: SafeRepositoryAccess;
}

function observedResearchContext(input: ObservedResearchRecordInput): ObservedResearchContext {
  const root = requiredResearchRoot({ root: input.root });

  const gate = requireResearchWriteGate(
    { root, host_state: input.host_state, expected_maintenance_generation: input.binding.maintenance_generation },
    root,
  );

  gate.store.withWorkingMutation(
    root,
    gate.generation,
    () => undefined,
    () => undefined,
  );
  const config = researchConfigSnapshot(root);
  const binding = input.binding;
  const observation = parseSessionBridgeObservation(input.observation);

  if (
    !Number.isSafeInteger(binding.attempt) ||
    binding.attempt < 1 ||
    ![binding.action_id, binding.scope_digest, binding.source_scope_digest, binding.config_digest].every((value) =>
      DIGEST.test(value),
    ) ||
    !Number.isSafeInteger(binding.maintenance_generation) ||
    binding.maintenance_generation < 0 ||
    binding.config_digest !== config.digest ||
    canonicalJsonDigest(input.readCurrent()) !== canonicalJsonDigest(binding) ||
    observation.action_id !== binding.action_id ||
    observation.issue_id !== binding.issue_id ||
    observation.status !== 'reported_complete' ||
    observation.output_digest !== canonicalJsonDigest(observation.summary)
  )
    fail('observed research reservation is foreign or stale', 'GAP-RESEARCH-DECISION-CAS-001');
  const value = asRecord(input.result, 'observed research record');

  const kind =
    value.schema === 'ResearchResult/v1' ? 'research' : value.schema === 'ResearchSynthesis/v1' ? 'synthesis' : null;

  if (!kind) fail('observed research record schema is invalid', 'GAP-RESEARCH-DECISION-SCHEMA-001');

  if (
    value.work_item_id !== binding.work_id ||
    value.scope_id !== binding.scope_id ||
    value.source_revision !== binding.source_revision
  )
    fail('observed research result scope is foreign', 'GAP-RESEARCH-DECISION-SCOPE-001');
  const feature = config.feature;
  let relative = recordPath(feature, kind, value);
  const occupying = existingRecord(root, relative);

  if (kind === 'research' && occupying && occupying.topic !== value.topic)
    relative = researchCollisionPath(feature, value);

  const validation = {
    root,
    feature,
    authority_checkpoint_path: undefined,
    current_record_path: relative,
    activation_history_direct_read: true,
  };

  const recordValue: JsonRecord = value;

  if (kind === 'synthesis') {
    validateSynthesis(value, validation);
    validateSynthesisReferences(root, feature, value);
    validateSynthesisExternalValidation(root, feature, value);
  } else {
    validateResult(value, validation);
  }

  if (kind === 'research') validateResearchIdentity(root, feature, recordValue, relative);
  else validateSynthesisIdentity(root, feature, recordValue, relative);

  return { root, feature, kind, value, relative, access: repositoryAccess(root) };
}

function observedResearchBytes(
  input: ObservedResearchRecordInput,
  context: ReturnType<typeof observedResearchContext>,
) {
  const { root, feature, kind, value, relative, access } = context;
  const prior = existingRecord(root, relative);
  ensureScope(prior, value, kind);

  if (prior?.digest === value.digest)
    fail('identical research record requires its prior durable reservation', 'GAP-RESEARCH-DECISION-CAS-001');
  const priorDigest: string | undefined = isStringValue(prior?.digest) ? prior.digest : undefined;
  enforceRecordCas(prior, value, priorDigest, kind, {
    root,
    feature,
    authority_checkpoint_path: undefined,
    current_record_path: relative,
    activation_history_direct_read: true,
  });

  const recordBefore = access.fileExists(relative, 'research record')
    ? access.readText(relative, 'research record')
    : null;

  const changelogPath = feature.paths.changelog;

  const changelogBefore = access.fileExists(changelogPath, 'research changelog')
    ? access.readText(changelogPath, 'research changelog')
    : null;

  const recordAfter = JSON.stringify(JSON.parse(canonicalJson(value)), null, 2) + '\n';
  const event = researchChangeEventFromBytes(value, prior ? 'finalize' : 'init', recordBefore, recordAfter, relative);
  const changelogAfter = (changelogBefore ?? '') + canonicalJson(event) + '\n';
  const eventCount = changelogBefore ? changelogBefore.split(/\r?\n/).filter(Boolean).length : 0;

  if (
    eventCount >= MAX_CHANGELOG_EVENTS ||
    Buffer.byteLength(recordAfter, 'utf8') > MAX_JSON_BYTES ||
    Buffer.byteLength(changelogAfter, 'utf8') > MAX_JSON_BYTES
  )
    fail('research record or changelog exceeds bound', 'GAP-RESEARCH-DECISION-CHANGELOG-BOUND-001');

  return { recordBefore, changelogBefore, recordAfter, changelogAfter, event };
}

/** Read-only preparation. The host must CAS-persist the returned full plan before applying it. */
export async function prepareObservedResearchRecord(
  input: ObservedResearchRecordInput,
): Promise<ObservedResearchRecordPlan> {
  const context = observedResearchContext(input);
  const bytes = observedResearchBytes(input, context);

  const priorDigest =
    bytes.recordBefore === null
      ? null
      : hash(existingRecord(context.root, context.relative)?.digest, 'observed before_digest');

  const body = {
    schema:
      context.kind === 'synthesis'
        ? ('ObservedSynthesisRecordPlan/v1' as const)
        : ('ObservedResearchRecordPlan/v1' as const),
    binding: input.binding,
    observation_digest: canonicalJsonDigest(input.observation),
    result_digest: input.result.digest,
    record_path: context.relative,
    record_pre_sha256: bytes.recordBefore === null ? null : rawSha256(bytes.recordBefore),
    record_sha256: rawSha256(bytes.recordAfter),
    changelog_path: context.feature.paths.changelog,
    changelog_pre_sha256: bytes.changelogBefore === null ? null : rawSha256(bytes.changelogBefore),
    changelog_sha256: rawSha256(bytes.changelogAfter),
    before_digest: priorDigest,
  };

  return validateObservedResearchRecordPlan(freezeJsonValue({ ...body, digest: canonicalJsonDigest(body) }));
}

function observedResearchChangelogExtension(bytes: string | null, plan: ObservedResearchRecordPlan, value: JsonRecord) {
  const current = bytes ?? '';

  if (Buffer.byteLength(current, 'utf8') > MAX_JSON_BYTES || (current !== '' && !current.endsWith('\n')))
    fail('research changelog framing or bound changed', 'GAP-RESEARCH-DECISION-CAS-001');

  const event = researchChangeEvent(
    value,
    plan.record_pre_sha256 === null ? 'init' : 'finalize',
    plan.record_pre_sha256,
    plan.record_sha256,
    plan.record_path,
  );

  const eventLine = canonicalJson(event) + '\n';
  const lines = current.split('\n');

  if (lines.length - 1 > MAX_CHANGELOG_EVENTS)
    fail('research changelog exceeds bound', 'GAP-RESEARCH-DECISION-CHANGELOG-BOUND-001');
  let offset = 0;
  let present = false;
  let eventOffset = -1;
  const prefixHash = createHash('sha256');
  let anchor = -1;

  const matchPrefix = () => {
    const beforeMatches =
      plan.changelog_pre_sha256 === null ? offset === 0 : prefixHash.copy().digest('hex') === plan.changelog_pre_sha256;

    if (beforeMatches && prefixHash.copy().update(eventLine).digest('hex') === plan.changelog_sha256) anchor = offset;
  };

  matchPrefix();

  for (const line of lines.slice(0, -1)) {
    if (line !== '') {
      let entry: unknown;

      try {
        entry = JSON.parse(line);
      } catch {
        fail('research changelog event is invalid', 'GAP-RESEARCH-DECISION-CAS-001');
      }

      if (!validObservedResearchChangeEvent(entry))
        fail('research changelog event is invalid', 'GAP-RESEARCH-DECISION-CAS-001');

      if (!isPlainRecord(entry)) fail('research changelog event is invalid', 'GAP-RESEARCH-DECISION-CAS-001');
      structuredJsonValue(entry);
      // SAFETY: structuredJsonValue proved the changelog entry canonical-JSON; claimed JsonRecord below.
      const item = entry as JsonRecord;

      if (item.event_id === event.event_id) {
        if (present || canonicalJson(item) !== canonicalJson(event))
          fail('research changelog reserved event differs or is duplicated', 'GAP-RESEARCH-DECISION-CAS-001');
        present = true;
        eventOffset = offset;
      }
    }

    offset += line.length + 1;
    prefixHash.update(line + '\n');
    matchPrefix();
  }
  // Authenticate the immutable reservation's original prefix and event, while preserving unrelated suffix events.

  if (anchor < 0 || (present && eventOffset < anchor))
    fail('research changelog does not extend its reserved preimage', 'GAP-RESEARCH-DECISION-CAS-001');

  return { eventLine, present };
}
/** Read a committed activation prefix without granting write or execution rights. */

export function readHistoricalObservedActivationUse(input: {
  readonly root: string;
  readonly feature: ResearchDecisionConfig;
  readonly plan: ObservedActivationUseWritePlan;
  readonly use: ActivationUse;
}): ActivationUse {
  const activation = validateObservedActivationUseWritePlan(input.plan),
    use = validateActivationUse(input.use),
    root = requiredResearchRoot({ root: input.root }),
    access = repositoryAccess(root);

  if (
    activation.use_digest !== use.digest ||
    activation.history_path !== activationHistoryRelative(input.feature, activation.binding.work_id) ||
    use.work_item_id !== activation.binding.work_id ||
    use.scope_id !== activation.binding.scope_id ||
    use.source_revision !== activation.binding.source_revision
  )
    fail('historical activation binding differs', 'GAP-RESEARCH-DECISION-CAS-001');
  const historyBytes = access.readText(activation.history_path, 'historical activation history');

  const history = readActivationHistory(root, input.feature, activation.binding.work_id),
    lines = historyBytes.split('\n');

  if (lines.at(-1) !== '' || lines.length - 1 !== history.length)
    fail('historical activation history framing differs', 'GAP-RESEARCH-DECISION-CAS-001');

  let offset = 0,
    matched = 0;

  for (let index = 0; index < history.length; index += 1) {
    const prefix = historyBytes.slice(0, offset);
    offset += lines[index]!.length + 1;

    if (history[index]!.use_id !== use.use_id) continue;

    if (
      history[index]!.digest !== use.digest ||
      (activation.history_pre_sha256 === null ? prefix !== '' : rawSha256(prefix) !== activation.history_pre_sha256) ||
      rawSha256(historyBytes.slice(0, offset)) !== activation.history_sha256
    )
      fail('historical activation prefix differs', 'GAP-RESEARCH-DECISION-CAS-001');
    matched += 1;
  }

  if (
    matched !== 1 ||
    rawSha256(access.readText(activation.history_path, 'historical activation stability')) !== rawSha256(historyBytes)
  )
    fail('historical activation is missing or changed', 'GAP-RESEARCH-DECISION-CAS-001');

  return use;
}

/** Read an already admitted historical record; this proves lineage, never write authority or acceptance. */
export function readHistoricalObservedResearchLineage(input: {
  readonly root: string;
  readonly feature: ResearchDecisionConfig;
  readonly plan: ObservedResearchRecordPlan;
  readonly activation_plan: ObservedActivationUseWritePlan;
  readonly activation_use: ActivationUse;
}): ResearchResult | ResearchSynthesis {
  const plan = validateObservedResearchRecordPlan(input.plan),
    activation = validateObservedActivationUseWritePlan(input.activation_plan),
    root = requiredResearchRoot({ root: input.root }),
    access = repositoryAccess(root);

  if (
    canonicalJsonDigest(plan.binding) !== canonicalJsonDigest(activation.binding) ||
    plan.changelog_path !== input.feature.paths.changelog
  )
    fail('historical research activation binding differs', 'GAP-RESEARCH-DECISION-CAS-001');

  const historyBytes = access.readText(activation.history_path, 'historical activation history'),
    use = readHistoricalObservedActivationUse({
      root,
      feature: input.feature,
      plan: activation,
      use: input.activation_use,
    }),
    recordBytes = access.readText(plan.record_path, 'historical admitted research'),
    changelogBytes = access.readText(plan.changelog_path, 'historical research lineage');

  if (rawSha256(recordBytes) !== plan.record_sha256)
    fail('historical admitted record differs', 'GAP-RESEARCH-DECISION-CAS-001');
  const value = asRecord(JSON.parse(recordBytes), 'historical research record');

  if (!observedResearchChangelogExtension(changelogBytes, plan, value).present)
    fail('historical research reserved lineage is missing', 'GAP-RESEARCH-DECISION-CAS-001');

  const options = {
    root,
    feature: input.feature,
    authority_checkpoint_path: undefined,
    current_record_path: plan.record_path,
    activation_history_direct_read: true,
  };

  if (plan.schema === 'ObservedSynthesisRecordPlan/v1') validateSynthesis(value, options);
  else validateResult(value, options);
  const result: ResearchResult | ResearchSynthesis = value;

  if (
    result.digest !== plan.result_digest ||
    result.instruction_activation.use_id !== use.use_id ||
    rawSha256(access.readText(plan.record_path, 'historical record stability')) !== plan.record_sha256 ||
    rawSha256(access.readText(activation.history_path, 'historical activation stability')) !==
      rawSha256(historyBytes) ||
    rawSha256(access.readText(plan.changelog_path, 'historical lineage stability')) !== rawSha256(changelogBytes)
  )
    fail('historical research record or lineage changed', 'GAP-RESEARCH-DECISION-CAS-001');

  return result;
}

/** Apply a committed plan against its exact target and append-only changelog extension. */
export async function recordObservedResearchResultAsync(
  input: ObservedResearchRecordInput & {
    readonly plan: ObservedResearchRecordPlan;
  },
): Promise<{
  readonly recordPath: string;
  readonly recordSha256: string;
  readonly changelogPath: string;
  readonly changelogSha256: string;
  readonly replay: boolean;
}> {
  const root = requiredResearchRoot({ root: input.root });
  const feature = settings(root);
  const relative = input.plan.record_path;
  const access = repositoryAccess(root);
  const plan = validateObservedResearchRecordPlan(input.plan);

  if (
    canonicalJsonDigest(plan.binding) !== canonicalJsonDigest(input.binding) ||
    plan.observation_digest !== canonicalJsonDigest(input.observation) ||
    plan.result_digest !== input.result.digest ||
    plan.changelog_path !== feature.paths.changelog
  )
    fail('observed research plan is foreign or stale', 'GAP-RESEARCH-DECISION-CAS-001');
  ensureDirectory(root, path.posix.dirname(feature.paths.changelog));
  ensureDirectory(root, path.posix.dirname(relative));

  return access.withExclusiveLockAsync(feature.paths.changelog + '.lock', 'research record lock', async () => {
    const history = activationHistoryRelative(feature, input.binding.work_id);

    return access.withExclusiveLockAsync(history + '.lock', 'research activation history lock', async () => {
      const context = observedResearchContext(input);

      if (context.relative !== relative) fail('research record path changed', 'GAP-RESEARCH-DECISION-CAS-001');

      const recordBefore = access.fileExists(relative, 'research record')
        ? access.readText(relative, 'research record')
        : null;

      const changelogBefore = access.fileExists(feature.paths.changelog, 'research changelog')
        ? access.readText(feature.paths.changelog, 'research changelog')
        : null;

      const recordHash = recordBefore === null ? null : rawSha256(recordBefore);
      const changelogHash = changelogBefore === null ? null : rawSha256(changelogBefore);
      const extension = observedResearchChangelogExtension(changelogBefore, plan, context.value);
      const replay = recordHash === plan.record_sha256 && extension.present;

      if (!replay) {
        if (recordHash !== plan.record_pre_sha256 && recordHash !== plan.record_sha256)
          fail('research target changed after reservation', 'GAP-RESEARCH-DECISION-CAS-001');

        if (extension.present)
          fail('research changelog event exists without its reserved target', 'GAP-RESEARCH-DECISION-CAS-001');
        const recordAfter = JSON.stringify(JSON.parse(canonicalJson(context.value)), null, 2) + '\n';

        if (rawSha256(recordAfter) !== plan.record_sha256 || Buffer.byteLength(recordAfter, 'utf8') > MAX_JSON_BYTES)
          fail('research record plan differs from observed result', 'GAP-RESEARCH-DECISION-CAS-001');
        const next = (changelogBefore ?? '') + extension.eventLine;

        if (Buffer.byteLength(next, 'utf8') > MAX_JSON_BYTES || next.split('\n').length - 1 > MAX_CHANGELOG_EVENTS)
          fail('research changelog exceeds bound', 'GAP-RESEARCH-DECISION-CHANGELOG-BOUND-001');

        if (recordHash !== plan.record_sha256) {
          if (recordBefore === null) await access.writeExclusiveAsync(relative, recordAfter, 'research record');
          else await access.replaceAtomicAsync(relative, plan.record_pre_sha256!, recordAfter, 'research record');
        }

        if (changelogBefore === null)
          await access.writeExclusiveAsync(feature.paths.changelog, next, 'research changelog');
        else await access.replaceAtomicAsync(feature.paths.changelog, changelogHash!, next, 'research changelog');
      }

      observedResearchContext(input);
      const persistedLog = access.readText(feature.paths.changelog, 'research changelog');

      if (
        rawSha256(access.readText(relative, 'research record')) !== plan.record_sha256 ||
        !observedResearchChangelogExtension(persistedLog, plan, context.value).present
      )
        fail('research record pair changed after persistence', 'GAP-RESEARCH-DECISION-CAS-001');

      return {
        recordPath: relative,
        recordSha256: plan.record_sha256,
        changelogPath: feature.paths.changelog,
        changelogSha256: rawSha256(persistedLog),
        replay,
      };
    });
  });
}

/** Resume one reserved historical record under its changelog/history locks and exact Host CAS. */
export async function resumeHistoricalObservedResearchResult(input: {
  readonly root: string;
  readonly feature: ResearchDecisionConfig;
  readonly result: ResearchResult;
  readonly observation: SessionBridgeObservation;
  readonly binding: ObservedResearchBinding;
  readonly activation_use: ActivationUse;
  readonly activation_plan: ObservedActivationUseWritePlan;
  readonly plan: ObservedResearchRecordPlan;
  readonly host_state: HostStateStore;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
}): Promise<{
  readonly recordPath: string;
  readonly recordSha256: string;
  readonly changelogPath: string;
  readonly changelogSha256: string;
  readonly replay: boolean;
}> {
  const root = requiredResearchRoot({ root: input.root });
  const plan = validateObservedResearchRecordPlan(input.plan);

  if (!isRegisteredHostStateStore(input.host_state))
    fail('trusted HostStateStore required for historical publication', 'GAP-RESEARCH-DECISION-HOST-001');

  try {
    input.host_state.assertWorkingRepositoryRoot(root);
  } catch {
    fail('historical publication HostStateStore is bound to another repository', 'GAP-RESEARCH-DECISION-HOST-001');
  }

  const activation = validateObservedActivationUseWritePlan(input.activation_plan);
  const use = validateActivationUse(input.activation_use);
  const observation = parseSessionBridgeObservation(input.observation);
  const binding = validateObservedBinding(input.binding);
  const value = asRecord(input.result, 'historical observed research result');

  if (
    plan.schema !== 'ObservedResearchRecordPlan/v1' ||
    value.schema !== 'ResearchResult/v1' ||
    canonicalJsonDigest(plan.binding) !== canonicalJsonDigest(binding) ||
    canonicalJsonDigest(activation.binding) !== canonicalJsonDigest(binding) ||
    plan.observation_digest !== canonicalJsonDigest(observation) ||
    plan.result_digest !== input.result.digest ||
    activation.use_digest !== use.digest ||
    plan.changelog_path !== input.feature.paths.changelog ||
    observation.action_id !== binding.action_id ||
    observation.issue_id !== binding.issue_id ||
    observation.status !== 'reported_complete' ||
    observation.output_digest !== canonicalJsonDigest(observation.summary) ||
    value.work_item_id !== binding.work_id ||
    value.scope_id !== binding.scope_id ||
    value.source_revision !== binding.source_revision ||
    use.work_item_id !== binding.work_id ||
    use.scope_id !== binding.scope_id ||
    use.source_revision !== binding.source_revision
  )
    fail('historical research reservation or original binding differs', 'GAP-RESEARCH-DECISION-CAS-001');

  if (plan.record_pre_sha256 !== null && plan.changelog_pre_sha256 === null)
    fail(
      'historical research existing-record publication without a changelog beforeimage is unsupported',
      'GAP-RESEARCH-DECISION-CAS-001',
    );
  const feature = input.feature;
  const access = repositoryAccess(root);
  const relative = plan.record_path;

  const validateOriginal = (): ResearchResult => {
    let target = recordPath(feature, 'research', value);
    const occupying = existingRecord(root, target);

    if (occupying && occupying.topic !== value.topic) target = researchCollisionPath(feature, value);

    if (target !== relative) fail('historical research target path differs', 'GAP-RESEARCH-DECISION-CAS-001');

    const validation = {
      root,
      feature,
      authority_checkpoint_path: undefined,
      current_record_path: relative,
      activation_history_direct_read: true,
    };

    const recordValue: JsonRecord = value;

    validateResult(value, validation);
    validateResearchIdentity(root, feature, recordValue, relative);

    if (value.instruction_activation.use_id !== use.use_id)
      fail('historical research activation use differs', 'GAP-RESEARCH-DECISION-CAS-001');
    readHistoricalObservedActivationUse({ root, feature, plan: activation, use });

    return value;
  };

  validateOriginal();
  ensureDirectory(root, path.posix.dirname(feature.paths.changelog));
  ensureDirectory(root, path.posix.dirname(relative));
  const history = activationHistoryRelative(feature, binding.work_id);

  const decodeUtf8Exact = (bytes: Buffer, label: string): string => {
    const decoded = bytes.toString('utf8');

    if (!Buffer.from(decoded, 'utf8').equals(bytes))
      fail(`historical research ${label} is not exact UTF-8`, 'GAP-RESEARCH-DECISION-CAS-001');

    return decoded;
  };

  const restoreExact = async (file: string, before: string | null, candidate: string, label: string): Promise<void> => {
    const current = access.fileExists(file, label) ? access.readBytes(file, label) : null;
    const currentHash = current === null ? null : rawSha256(current);
    const beforeBytes = before === null ? null : Buffer.from(before, 'utf8');
    const beforeHash = beforeBytes === null ? null : rawSha256(beforeBytes);
    const candidateHash = rawSha256(Buffer.from(candidate, 'utf8'));

    if (currentHash === beforeHash) return;

    if (currentHash !== candidateHash)
      fail('historical research rollback found unexpected bytes', 'GAP-RESEARCH-DECISION-CAS-001');
    // A new exact candidate remains resumable custody; the portable access API has no safe delete on Windows.

    if (before !== null) await access.replaceAtomicAsync(file, candidateHash, before, label);
  };

  let result:
    | {
        recordPath: string;
        recordSha256: string;
        changelogPath: string;
        changelogSha256: string;
        replay: boolean;
      }
    | undefined;

  let undo = async (): Promise<void> => undefined;

  const publish = async (): Promise<void> => {
    const validated = validateOriginal();

    const recordBeforeBytes = access.fileExists(relative, 'research record')
      ? access.readBytes(relative, 'research record')
      : null;

    const changelogBeforeBytes = access.fileExists(feature.paths.changelog, 'research changelog')
      ? access.readBytes(feature.paths.changelog, 'research changelog')
      : null;

    const recordBefore = recordBeforeBytes === null ? null : decodeUtf8Exact(recordBeforeBytes, 'research record');

    const changelogBefore =
      changelogBeforeBytes === null ? null : decodeUtf8Exact(changelogBeforeBytes, 'research changelog');

    const recordHash = recordBeforeBytes === null ? null : rawSha256(recordBeforeBytes);
    const changelogHash = changelogBeforeBytes === null ? null : rawSha256(changelogBeforeBytes);

    const extension = observedResearchChangelogExtension(
      changelogBefore,
      plan,
      asRecord(validated, 'historical observed research result'),
    );

    const replay = recordHash === plan.record_sha256 && extension.present;
    const recordAfter = JSON.stringify(JSON.parse(canonicalJson(validated)), null, 2) + '\n';

    if (
      rawSha256(recordAfter) !== plan.record_sha256 ||
      Buffer.byteLength(recordAfter, 'utf8') > MAX_JSON_BYTES ||
      (recordHash !== plan.record_pre_sha256 && recordHash !== plan.record_sha256) ||
      (!replay && extension.present)
    )
      fail('historical research target differs from its reserved beforeimage', 'GAP-RESEARCH-DECISION-CAS-001');
    const changelogAfter = changelogBefore === null ? extension.eventLine : changelogBefore + extension.eventLine;

    if (
      Buffer.byteLength(changelogAfter, 'utf8') > MAX_JSON_BYTES ||
      changelogAfter.split('\n').length - 1 > MAX_CHANGELOG_EVENTS
    )
      fail('research changelog exceeds bound', 'GAP-RESEARCH-DECISION-CHANGELOG-BOUND-001');
    undo = async () => {
      await restoreExact(feature.paths.changelog, changelogBefore, changelogAfter, 'research changelog');
      await restoreExact(relative, recordBefore, recordAfter, 'research record');
    };

    if (!replay) {
      if (recordHash !== plan.record_sha256) {
        if (recordBefore === null) await access.writeExclusiveAsync(relative, recordAfter, 'research record');
        else await access.replaceAtomicAsync(relative, recordHash!, recordAfter, 'research record');
      }

      if (!extension.present) {
        if (changelogBefore === null)
          await access.writeExclusiveAsync(feature.paths.changelog, changelogAfter, 'research changelog');
        else
          await access.replaceAtomicAsync(
            feature.paths.changelog,
            changelogHash!,
            changelogAfter,
            'research changelog',
          );
      }
    }

    const persistedLogBytes = access.readBytes(feature.paths.changelog, 'research changelog');
    const persistedRecordBytes = access.readBytes(relative, 'research record');
    const persistedLog = decodeUtf8Exact(persistedLogBytes, 'research changelog');

    if (
      rawSha256(persistedRecordBytes) !== plan.record_sha256 ||
      !observedResearchChangelogExtension(
        persistedLog,
        plan,
        asRecord(validated, 'historical observed research result'),
      ).present
    )
      fail('historical research record/event pair changed after publication', 'GAP-RESEARCH-DECISION-CAS-001');
    result = {
      recordPath: relative,
      recordSha256: plan.record_sha256,
      changelogPath: feature.paths.changelog,
      changelogSha256: rawSha256(persistedLogBytes),
      replay,
    };
  };

  await access.withExclusiveLockAsync(feature.paths.changelog + '.lock', 'research record lock', async () =>
    access.withExclusiveLockAsync(history + '.lock', 'research activation history lock', async () =>
      input.host_state.withHistoricalNormalizationMutation({
        repositoryRoot: root,
        identity: input.identity,
        attempt: input.attempt,
        expectedWork: input.expectedWork,
        expectedLedger: input.expectedLedger,
        expectedJournal: input.expectedJournal,
        expectedMaintenanceGeneration: input.expectedMaintenanceGeneration,
        action: publish,
        rollback: () => undo(),
      }),
    ),
  );

  if (!result) fail('historical research publication did not complete', 'GAP-RESEARCH-DECISION-CAS-001');

  return result;
}

/** Read a completed observed pair through its current host binding and exact durable byte plan. */
export async function readObservedResearchResult(
  input: ObservedResearchRecordInput & {
    readonly plan: ObservedResearchRecordPlan;
    readonly activation_use: ActivationUse;
    readonly activation_plan: ObservedActivationUseWritePlan;
  },
): Promise<ResearchResult | ResearchSynthesis> {
  const plan = validateObservedResearchRecordPlan(input.plan);
  const activationPlan = validateObservedActivationUseWritePlan(input.activation_plan);
  const root = requiredResearchRoot({ root: input.root });
  const access = repositoryAccess(root);

  return access.withExclusiveLockAsync(plan.changelog_path + '.lock', 'research record lock', () =>
    access.withExclusiveLockAsync(
      activationPlan.history_path + '.lock',
      'research activation history lock',
      async () => {
        const context = observedResearchContext(input);
        const use = validateActivationUse(input.activation_use);
        const activationValue: unknown = context.value.instruction_activation;

        const activationUseId: unknown =
          isPlainRecord(activationValue) && isStringValue(activationValue.use_id) ? activationValue.use_id : undefined;

        if (
          context.relative !== plan.record_path ||
          context.feature.paths.changelog !== plan.changelog_path ||
          activationPlan.history_path !== activationHistoryRelative(context.feature, input.binding.work_id) ||
          canonicalJsonDigest(plan.binding) !== canonicalJsonDigest(input.binding) ||
          canonicalJsonDigest(activationPlan.binding) !== canonicalJsonDigest(input.binding) ||
          plan.observation_digest !== canonicalJsonDigest(input.observation) ||
          plan.result_digest !== input.result.digest ||
          activationPlan.use_digest !== use.digest ||
          activationUseId !== use.use_id
        )
          fail('observed research read plan is foreign or stale', 'GAP-RESEARCH-DECISION-CAS-001');
        const historyBytes = access.readText(activationPlan.history_path, 'activation history');
        const recordBytes = access.readText(plan.record_path, 'research record');
        const changelogBytes = access.readText(plan.changelog_path, 'research changelog');
        const history = readActivationHistory(context.root, context.feature, input.binding.work_id);
        const lines = historyBytes.split('\n');

        if (lines.at(-1) !== '' || lines.length - 1 !== history.length)
          fail('observed activation history framing changed', 'GAP-RESEARCH-DECISION-CAS-001');
        let offset = 0;
        let activationPrefixMatched = false;

        for (let index = 0; index < history.length; index += 1) {
          const before = historyBytes.slice(0, offset);
          offset += lines[index]!.length + 1;

          if (history[index]!.use_id !== use.use_id) continue;
          activationPrefixMatched =
            history[index]!.digest === use.digest &&
            (activationPlan.history_pre_sha256 === null
              ? before === ''
              : rawSha256(before) === activationPlan.history_pre_sha256) &&
            rawSha256(historyBytes.slice(0, offset)) === activationPlan.history_sha256;
        }

        if (!activationPrefixMatched)
          fail('observed activation history no longer extends its reserved write', 'GAP-RESEARCH-DECISION-CAS-001');
        const currentHistorySha256 = rawSha256(historyBytes);

        if (rawSha256(recordBytes) !== plan.record_sha256)
          fail('observed research record changed after persistence', 'GAP-RESEARCH-DECISION-CAS-001');

        if (!observedResearchChangelogExtension(changelogBytes, plan, context.value).present)
          fail('observed research changelog reserved event is missing', 'GAP-RESEARCH-DECISION-CAS-001');
        const currentChangelogSha256 = rawSha256(changelogBytes);
        const recordValue = asRecord(JSON.parse(recordBytes), 'observed research record');

        const validation = {
          root: context.root,
          feature: context.feature,
          authority_checkpoint_path: undefined,
          current_record_path: context.relative,
          activation_history_direct_read: true,
        };

        if (context.kind === 'research') validateResult(recordValue, validation);
        else validateSynthesis(recordValue, validation);
        const record: ResearchResult | ResearchSynthesis = recordValue;

        if (
          record.digest !== input.result.digest ||
          rawSha256(access.readText(activationPlan.history_path, 'activation history')) !== currentHistorySha256 ||
          rawSha256(access.readText(plan.record_path, 'research record')) !== plan.record_sha256 ||
          rawSha256(access.readText(plan.changelog_path, 'research changelog')) !== currentChangelogSha256
        )
          fail('observed research record pair changed during validation', 'GAP-RESEARCH-DECISION-CAS-001');

        return record;
      },
    ),
  );
}

function findRecord(
  root: string,
  relative: string,
  suffix: string,
  identifier: string,
  field: 'result_id' | 'bundle_id' | 'decision_id',
): JsonRecord {
  const kind = suffix === '.research.json' ? 'research' : suffix === '.synthesis.json' ? 'synthesis' : null;

  if (kind === null) fail('record suffix is unsupported', 'GAP-RESEARCH-REFERENCE-001');
  const feature = settings(root);
  const expectedRelative = kind === 'research' ? feature.paths.research_records : feature.paths.research_records;

  if (relative !== expectedRelative) fail('record lookup directory is not canonical', 'GAP-RESEARCH-DECISION-PATH-001');

  const entries =
    kind === 'research'
      ? canonicalDirectoryRecords(root, feature, 'research')
      : canonicalDirectoryRecords(root, feature, 'synthesis');

  const entry = entries.find((candidate) => asRecord(candidate.value, 'record')[field] === identifier);

  if (!entry) fail('record missing: ' + identifier, 'GAP-RESEARCH-REFERENCE-001');

  return asRecord(entry.value, 'record');
}

export function readResearchResult(resultId: string, options: ResearchDecisionRecordOptions = {}): ResearchResult {
  id(resultId, 'result_id');
  const root = requiredResearchRoot(options);
  const feature = settings(root);
  const value = findRecord(root, feature.paths.research_records, '.research.json', resultId, 'result_id');

  const recordValue: JsonRecord = value;

  validateResult(value, {
    root,
    feature,
    authority_checkpoint_path: options.authority_checkpoint_path,
  });

  assertReadScope(recordValue, options);

  return value;
}

export function readResearchSynthesis(
  bundleId: string,
  options: ResearchDecisionRecordOptions = {},
): ResearchSynthesis {
  id(bundleId, 'bundle_id');
  const root = requiredResearchRoot(options);
  const feature = settings(root);
  const value = findRecord(root, feature.paths.research_records, '.synthesis.json', bundleId, 'bundle_id');

  const recordValue: JsonRecord = value;

  validateSynthesis(value, {
    root,
    feature,
    authority_checkpoint_path: options.authority_checkpoint_path,
  });

  validateSynthesisReferences(root, feature, value);
  validateSynthesisExternalValidation(root, feature, value);
  assertReadScope(recordValue, options);

  return value;
}

export function readDecisionRecord(decisionId: string, options: ResearchDecisionRecordOptions = {}): DecisionRecord {
  id(decisionId, 'decision_id');
  const root = requiredResearchRoot(options);
  const feature = settings(root);
  const relative = path.posix.join(feature.paths.decision_records, decisionId + '.decision.json');

  if (!repositoryAccess(root).fileExists(relative, 'decision record'))
    fail('decision record missing: ' + decisionId, 'GAP-RESEARCH-REFERENCE-001');
  const rawRecord = readJson(root, relative);

  validateDecision(rawRecord);
  const raw: DecisionRecord = rawRecord;

  const decisionContext: DecisionValidationContext = {
    root,
    feature,
    authority_checkpoint_path: options.authority_checkpoint_path,
    current_record_path: relative,
  };

  const read = () => {
    const record = readJson(root, relative);
    const recordValue: JsonRecord = record;

    validateDecision(record, decisionContext);
    validateSupersession(root, feature, record);
    assertReadScope(recordValue, options);

    return record;
  };

  if (raw.status === 'accepted') {
    const checkpoint = authorityCheckpointRelative(feature, raw, options.authority_checkpoint_path);

    return withLock(root, checkpoint, read);
  }

  return read();
}

function listRecords(
  root: string,
  relative: string,
  suffix: string,
  validator: (value: JsonRecord, path: string) => CanonicalRecord,
): readonly (JsonRecord & { readonly path: string })[] {
  const kind =
    suffix === '.research.json'
      ? 'research'
      : suffix === '.synthesis.json'
        ? 'synthesis'
        : suffix === '.decision.json'
          ? 'decision'
          : null;

  if (kind === null) fail('record suffix is unsupported', 'GAP-RESEARCH-DECISION-PATH-001');
  const feature = settings(root);
  const expectedRelative = kind === 'decision' ? feature.paths.decision_records : feature.paths.research_records;

  if (relative !== expectedRelative)
    fail('record listing directory is not canonical', 'GAP-RESEARCH-DECISION-PATH-001');

  const entries: readonly { readonly path: string; readonly value: CanonicalRecord }[] =
    kind === 'research'
      ? canonicalDirectoryRecords(root, feature, 'research')
      : kind === 'synthesis'
        ? canonicalDirectoryRecords(root, feature, 'synthesis')
        : canonicalDirectoryRecords(root, feature, 'decision');

  return entries.map((entry) => {
    const value = asRecord(validator(asRecord(entry.value, 'record'), entry.path), 'record');

    return { path: entry.path, ...value };
  });
}

export function inspectResearchRecords(
  options: ResearchDecisionRecordOptions = {},
): readonly (JsonRecord & { readonly path: string })[] {
  const root = requiredResearchRoot(options);
  const feature = settings(root);

  return listRecords(root, feature.paths.research_records, '.research.json', (value) => {
    const recordValue: JsonRecord = value;

    validateResult(value, {
      root,
      feature,
      authority_checkpoint_path: options.authority_checkpoint_path,
    });

    assertReadScope(recordValue, options);

    return value;
  });
}

export function inspectResearchSyntheses(
  options: ResearchDecisionRecordOptions = {},
): readonly (JsonRecord & { readonly path: string })[] {
  const root = requiredResearchRoot(options);
  const feature = settings(root);

  return listRecords(root, feature.paths.research_records, '.synthesis.json', (value) => {
    const recordValue: JsonRecord = value;

    validateSynthesis(value, {
      root,
      feature,
      authority_checkpoint_path: options.authority_checkpoint_path,
    });

    validateSynthesisReferences(root, feature, value);
    validateSynthesisExternalValidation(root, feature, value);
    assertReadScope(recordValue, options);

    return value;
  });
}

export function inspectDecisionRecords(
  options: ResearchDecisionRecordOptions = {},
): readonly (JsonRecord & { readonly path: string })[] {
  const root = requiredResearchRoot(options);
  const feature = settings(root);

  return listRecords(root, feature.paths.decision_records, '.decision.json', (value, recordPath) => {
    const context: DecisionValidationContext = {
      root,
      feature,
      authority_checkpoint_path: options.authority_checkpoint_path,
      current_record_path: recordPath,
    };

    const recordValue: JsonRecord = value;

    validateDecision(value, context);
    validateSupersession(root, feature, value);
    assertReadScope(recordValue, options);

    return value;
  });
}
