import path from 'node:path';
import { structuredJsonValue } from '../contracts/canonical-json-core.js';
import { validateAcceptanceManifestSchema as validAcceptance } from '../contracts/acceptance-manifest-schema.js';
import { validateImplementationScope as validScope } from '../contracts/implementation-scope.js';
import { runtimeConfigDigest, type AgentRuntimeConfig } from '../config/runtime-config.js';
import { sessionHandoffDatabaseRelativePath } from '../config/project-paths.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import type { WorkState } from '../host-state.js';
import {
  validateActivationUse,
  validateResearchResult,
  type ActivationUse,
  type ResearchResult,
} from '../research-decision.js';
import type { LocalWorkAdmissionInput } from './local-work-admission.js';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { sha256Hex } from '../contracts/check-primitives.js';

const substantiveKeys = [
  'schema',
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
] as const;

/** Include this structured output contract in the issued research next_action. */
export const researchObservationOutputContract = Object.freeze({
  schema: 'VidaResearchObservationOutputContract/v1',
  summary_json_schema: 'VidaResearchObservationOutput/v1',
  required_fields: substantiveKeys,
  evidence_refs: 'The observation evidence_refs must equal the source_refs source_id set.',
});

/** Selects the error-message prefix of the builder that uses these shared checks. */
type ObservedResultLabel = 'research' | 'synthesis';

type ConfiguredStage = AgentRuntimeConfig['workflows'][string]['stages'][number];

export interface ObservedReportInput {
  readonly config: AgentRuntimeConfig;
  readonly observation: SessionBridgeObservation;
  readonly request: SessionBridgeRequest;
  readonly issueId: string;
  readonly activationUse: ActivationUse;
  readonly work: WorkState;
  readonly scopeBytes: Buffer;
  readonly acceptanceBytes: Buffer;
  readonly workItem: LocalWorkAdmissionInput['workItem'];
}

export const sha256 = (bytes: Buffer): string => sha256Hex(bytes);

export function requireObserved(
  label: ObservedResultLabel,
  condition: {} | null | undefined,
  message: string,
): asserts condition {
  if (!condition) throw new Error(`observed ${label} result: ${message}`);
}

function parseAccepted<T extends object>(
  label: ObservedResultLabel,
  bytes: Buffer,
  valid: (value: unknown) => value is T,
  name: string,
): T {
  let value: unknown;

  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`observed ${label} result: ${name} is not JSON`);
  }

  requireObserved(label, valid(value) && isPlainRecord(value), `${name} schema is invalid`);

  return value;
}

/** Admit one persisted native report against its Host work, contracts and configured stage. */
export function admitObservedReport(
  label: ObservedResultLabel,
  input: ObservedReportInput,
  stageAdmits: (stage: ConfiguredStage, activation: ActivationUse) => boolean,
) {
  const { config, request, issueId, work, workItem } = input;
  const observation = parseSessionBridgeObservation(input.observation);
  const activation = validateActivationUse(input.activationUse);
  const scopeBytes = Buffer.from(input.scopeBytes);
  const scope = parseAccepted(label, scopeBytes, validScope, 'accepted scope');
  const acceptanceBytes = Buffer.from(input.acceptanceBytes);
  const acceptance = parseAccepted(label, acceptanceBytes, validAcceptance, 'accepted acceptance');

  const binding = work.binding;
  const stage = config.workflows[request.workflow_id]?.stages.find((item) => item.id === request.stage_id);
  const assignment = stage?.assignments[request.assignment_index];
  const lease = work.lease;

  const matchesWork = () =>
    work.schema === 'WorkState/v1' &&
    !!lease &&
    work.execution.run_id === request.run_id &&
    work.execution.status === 'active' &&
    workItem.id === binding.provider_work_item_id &&
    canonicalJsonDigest(workItem) === binding.work_item_digest &&
    request.workflow_id === binding.workflow_id &&
    request.config_digest === runtimeConfigDigest(config) &&
    request.config_digest === binding.config_digest;

  const matchesScope = () =>
    request.scope_digest === binding.work_source_revision &&
    request.scope_digest === scope.source_revision &&
    request.scope_digest === acceptance.source_revision &&
    scope.schema === 'ImplementationScope/v1' &&
    acceptance.schema === 'AcceptanceManifest/v1' &&
    scope.scope_id === binding.scope_id &&
    acceptance.scope === scope.scope_id &&
    scope.work_id === binding.lifecycle_work_id;

  const matchesContracts = () => {
    const scopeDigest = sha256(scopeBytes);

    if (scopeDigest !== work.contracts.scope.sha256 || scopeDigest !== binding.scope_contract_digest) return false;
    const acceptanceDigest = sha256(acceptanceBytes);

    if (
      acceptanceDigest !== work.contracts.acceptance.sha256 ||
      acceptanceDigest !== binding.acceptance_manifest_digest
    )
      return false;
    const ids = canonicalJsonDigest(scope.ac_ids);

    return (
      ids === canonicalJsonDigest(acceptance.ac_ids) &&
      ids === canonicalJsonDigest(binding.ac_ids) &&
      scope.attribution?.thread_id === lease?.thread_id
    );
  };

  const matchesObservation = () =>
    observation.status === 'reported_complete' &&
    observation.action_id === request.action_id &&
    observation.issue_id === issueId &&
    observation.output_digest === canonicalJsonDigest(observation.summary) &&
    activation.work_item_id === binding.lifecycle_work_id &&
    activation.source_revision === binding.work_source_revision &&
    activation.scope_id === binding.scope_id;

  requireObserved(
    label,
    matchesWork() &&
      matchesScope() &&
      matchesContracts() &&
      stage !== undefined &&
      stageAdmits(stage, activation) &&
      assignment?.role === request.role &&
      matchesObservation(),
    `native report is outside the admitted ${label} action`,
  );

  return { config, observation, activation, scope, binding };
}

/** The summary must be one JSON object with exactly the issued output keys and schema. */
export function parseObservedSummary(
  label: ObservedResultLabel,
  summary: string,
  expected: { readonly name: string; readonly keys: readonly string[]; readonly schema: string },
) {
  let content: unknown;

  try {
    content = JSON.parse(summary);
  } catch {
    throw new Error(`observed ${label} result: ${expected.name} is not structured JSON`);
  }

  requireObserved(
    label,
    isPlainRecord(content) &&
      Object.keys(content).length === expected.keys.length &&
      expected.keys.every((key) => Object.hasOwn(content, key)) &&
      content.schema === expected.schema,
    `${label} summary has unsupported or missing fields`,
  );

  return content;
}

/** Host-bound provenance fields of the produced record; agent output never supplies them. */
export function observedProvenance(
  label: ObservedResultLabel,
  config: AgentRuntimeConfig,
  activation: ActivationUse,
  observation: SessionBridgeObservation,
) {
  const pointer = sessionHandoffDatabaseRelativePath(config);
  requireObserved(
    label,
    !path.posix.isAbsolute(pointer) && !pointer.includes('..') && !pointer.includes('\\') && !pointer.includes(':'),
    'persisted observation pointer is unsafe',
  );

  return {
    instruction_activation: {
      use_id: activation.use_id,
      risk: activation.risk,
      phase: activation.phase,
      lane: activation.lane,
      trigger: activation.trigger,
      required_instruction_ids: activation.required_instruction_ids,
      instruction_ids: activation.instruction_ids,
      registry_digest: activation.registry_digest,
      source_digests: activation.source_digests,
    },
    actor: observation.agent_id,
    pointer,
    created_at: activation.timestamp,
    updated_at: activation.timestamp,
  };
}

function requireResearch(condition: unknown, message: string): asserts condition {
  requireObserved('research', condition, message);
}

function sorted(values: readonly string[]): readonly string[] {
  return [...values].sort();
}

export type ObservedResearchResultInput = ObservedReportInput;

/** Convert one persisted native research report; only substantive fields come from the agent. */
export function buildObservedResearchResult(input: ObservedResearchResultInput): ResearchResult {
  const { config, observation, activation, scope, binding } = admitObservedReport(
    'research',
    input,
    (stage) => stage.kind === 'research',
  );

  const output = parseObservedSummary('research', observation.summary, {
    name: 'research summary',
    keys: substantiveKeys,
    schema: 'VidaResearchObservationOutput/v1',
  });

  const sourceRefs: unknown = output.source_refs;
  requireResearch(
    Array.isArray(sourceRefs) &&
      sourceRefs.every(
        (source: unknown): source is { source_id: string; claim?: unknown } =>
          isPlainRecord(source) && isStringValue(source.source_id),
      ) &&
      canonicalJsonDigest(sorted(sourceRefs.map((source) => source.source_id))) ===
        canonicalJsonDigest(sorted(observation.evidence_refs)),
    'research sources differ from observed evidence refs',
  );

  const supportsClaim = (id: string): boolean =>
    sourceRefs.some((source) => isStringValue(source.claim) && source.claim.includes(id));

  const acIds: unknown = output.ac_ids;
  requireResearch(
    Array.isArray(acIds) &&
      acIds.every((id: unknown): id is string => isStringValue(id)) &&
      canonicalJsonDigest(sorted(acIds)) === canonicalJsonDigest(sorted(scope.ac_ids)) &&
      acIds.every(supportsClaim),
    'research AC IDs must exactly match accepted scope and be source-backed',
  );

  for (const key of ['br_ids', 'sr_ids', 'gap_ids'] as const) {
    const ids = output[key];
    requireResearch(
      Array.isArray(ids) && ids.every((id: unknown) => isStringValue(id) && supportsClaim(id)),
      `research ${key} lack source claim support`,
    );
  }

  const provenance = observedProvenance('research', config, activation, observation);

  const body = {
    schema: 'ResearchResult/v1' as const,
    result_id: `research-${observation.action_id.slice(0, 40)}`,
    work_item_id: binding.lifecycle_work_id,
    source_revision: binding.work_source_revision,
    scope_id: binding.scope_id,
    contour: binding.scope_id,
    topic: output.topic,
    objective: output.objective,
    question: output.question,
    source_refs: output.source_refs,
    findings: output.findings,
    uncertainties: output.uncertainties,
    conflicts: output.conflicts,
    evidence_classes: output.evidence_classes,
    br_ids: output.br_ids,
    sr_ids: output.sr_ids,
    ac_ids: output.ac_ids,
    gap_ids: output.gap_ids,
    options: output.options,
    recommendation: output.recommendation,
    completeness: output.completeness,
    readiness: output.readiness,
    ...provenance,
  };

  // structuredJsonValue rebuilds the body as canonical JSON exactly as the validator's own shape gate does;
  // validateResearchResult then owns the whole-record contract.
  return validateResearchResult(structuredJsonValue({ ...body, digest: canonicalJsonDigest(body) }));
}
