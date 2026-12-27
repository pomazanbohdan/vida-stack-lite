import { structuredJsonValue, type CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import type { AgentRuntimeConfig } from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import type { WorkState } from '../host-state-types.js';
import { qualifiedResearchSourceCatalog, resolveQualifiedResearchSource } from '../research-source-catalog.js';
import {
  validateResearchResult,
  validateResearchSynthesis,
  validateSynthesisExternalValidationForResults,
  validateSynthesisReferencesForResults,
  type ResearchResult,
  type ResearchSynthesis,
} from '../research-journal-contract.js';
import type { MastraSessionLedgerSnapshot } from './persistent-session-handoff.js';
import { validateResearchJournalItem } from './mastra-session-ledger-codec.js';
import {
  admitObservedReport,
  observedProvenance,
  parseObservedSummary,
  requireObserved,
  sha256,
  type ObservedReportInput,
} from './observed-research-result.js';
import { isStringValue } from '../contracts/predicate-primitives.js';

const substantiveKeys = [
  'schema',
  'topic',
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
] as const;

export const synthesisObservationOutputContract = Object.freeze({
  schema: 'VidaSynthesisObservationOutputContract/v1',
  summary_json_schema: 'VidaSynthesisObservationOutput/v1',
  required_fields: substantiveKeys,
  evidence_refs:
    'Cite only the supplied qualified source keys r<sorted result index>:<local source ID>. The observation evidence_refs must equal the distinct keys cited in synthesis findings, conflicts, options and recommendation.',
  result_refs:
    'The host binds every completed admitted predecessor ResearchResult; the agent must not supply result_refs.',
});

function requireSynthesis(condition: {} | null | undefined, message: string): asserts condition {
  requireObserved('synthesis', condition, message);
}

function observedCitations(entries: unknown, field: 'source_refs' | 'evidence_refs'): readonly unknown[] {
  if (entries === null || entries === undefined) return [];

  requireSynthesis(Array.isArray(entries), 'synthesis evidence entries must be an array');

  return entries.flatMap((entry: unknown): readonly unknown[] => {
    requireSynthesis(isPlainRecord(entry), 'synthesis evidence entry is invalid');
    const refs = entry[field];

    if (refs === null || refs === undefined) return [];

    requireSynthesis(Array.isArray(refs), 'synthesis evidence references must be an array');

    return refs;
  });
}

export interface ObservedSynthesisResultInput extends ObservedReportInput {
  readonly researchResults: readonly ResearchResult[];
}

type ResearchJournalItem = MastraSessionLedgerSnapshot['state']['items'][number];

type CapturedResearchReference = { readonly result_id: string; readonly digest: string };

function admittedResearchArtifactForItem(work: WorkState, item: ResearchJournalItem) {
  const plan = item.research_normalization;

  return (
    plan &&
    work.artifacts.find(
      (entry) =>
        entry.schema === 'ResearchResult/v1' &&
        entry.stage_id === item.request.stage_id &&
        entry.path === plan.record_path &&
        entry.sha256 === plan.record_sha256,
    )
  );
}

function researchResultMatchesWork(result: ResearchResult, work: WorkState): boolean {
  return (
    result.work_item_id === work.binding.lifecycle_work_id &&
    result.source_revision === work.binding.work_source_revision &&
    result.scope_id === work.binding.scope_id &&
    canonicalJsonDigest(result.ac_ids) === canonicalJsonDigest(work.binding.ac_ids)
  );
}

function readAdmittedResearchResult(
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  work: WorkState,
  item: ResearchJournalItem,
): ResearchResult {
  const plan = item.research_normalization;
  const artifact = admittedResearchArtifactForItem(work, item);
  requireSynthesis(
    plan &&
      artifact &&
      item.research_activation &&
      plan.binding.action_id === item.request.action_id &&
      plan.binding.issue_id === item.issue_id &&
      plan.observation_digest === canonicalJsonDigest(item.observation),
    'research predecessor has no exact admitted canonical artifact',
  );
  const bytes = access.readBytes(artifact.path, 'synthesis admitted research result');
  requireSynthesis(
    bytes.length <= 64 * 1024 && sha256(bytes) === artifact.sha256,
    'admitted predecessor bytes changed',
  );
  // SAFETY: artifact bytes passed the sha256 recheck above and are JSON text by construction; validateResearchResult rechecks shape and canonical membership.
  const result = validateResearchResult(JSON.parse(bytes.toString('utf8')) as CanonicalJsonValue);
  requireSynthesis(
    result.result_id === artifact.artifact_id &&
      result.digest === plan.result_digest &&
      researchResultMatchesWork(result, work),
    'admitted predecessor is foreign or stale',
  );

  return result;
}

function capturedResearchRequestMatches(item: ResearchJournalItem, work: WorkState): boolean {
  return (
    item.request.workflow_id === work.binding.workflow_id &&
    item.request.run_id === work.execution.run_id &&
    item.request.config_digest === work.binding.config_digest &&
    item.request.scope_digest === work.binding.work_source_revision
  );
}

function capturedResearchObservationMatches(item: ResearchJournalItem): boolean {
  const observation = item.observation;

  return (
    observation !== null &&
    observation.status === 'reported_complete' &&
    item.issue_id !== null &&
    observation.issue_id === item.issue_id &&
    observation.action_id === item.request.action_id &&
    item.host_reservation === undefined
  );
}

function capturedResearchPredecessorId(
  item: ResearchJournalItem,
  input: {
    readonly journal: MastraSessionLedgerSnapshot['state'];
    readonly work: WorkState;
    readonly refs: readonly CapturedResearchReference[];
  },
): string {
  requireSynthesis(
    capturedResearchRequestMatches(item, input.work) &&
      capturedResearchObservationMatches(item) &&
      validateResearchJournalItem(item, input.journal),
    'captured research predecessor observation or binding differs',
  );
  const plan = item.research_normalization;
  const artifact = admittedResearchArtifactForItem(input.work, item);
  requireSynthesis(
    plan?.schema === 'ObservedResearchRecordPlan/v1' && artifact && item.research_activation,
    'captured research predecessor has no admitted normalization',
  );
  const ref = input.refs.find((entry) => entry.result_id === artifact.artifact_id);
  requireSynthesis(ref?.digest === plan.result_digest, 'captured research predecessor reference differs');

  return artifact.artifact_id;
}

/** Stored capture history binds admitted predecessor facts; it does not replay their write plans. */
export function capturedResearchPredecessors(input: {
  readonly journal: MastraSessionLedgerSnapshot['state'];
  readonly work: WorkState;
  readonly refs: readonly CapturedResearchReference[];
  readonly required: boolean;
}): ReadonlySet<ResearchJournalItem> {
  const items = input.journal.completed
    .flatMap((wave) => wave.items)
    .filter((item) => item.research_activation !== undefined || item.research_normalization !== undefined);

  if (items.length === 0 && !input.required) return new Set();
  requireSynthesis(
    items.length === 2 && input.refs.length === 2 && new Set(input.refs.map((ref) => ref.result_id)).size === 2,
    'captured research predecessor set is not exact',
  );
  const matched = new Set<string>();

  for (const item of items) {
    const resultId = capturedResearchPredecessorId(item, input);
    requireSynthesis(!matched.has(resultId), 'captured research predecessor reference differs');
    matched.add(resultId);
  }

  return new Set(items);
}

/** Current effects additionally verify the admitted canonical records through the bound repository. */
export function assertCapturedResearchPredecessorRecords(
  repositoryRoot: string,
  work: WorkState,
  items: ReadonlySet<ResearchJournalItem>,
): void {
  if (items.size === 0) return;
  const access = requireSafeRepositoryAccess(repositoryRoot);

  for (const item of items) readAdmittedResearchResult(access, work, item);
}

/** Reconstruct the exact completed predecessor set from the journal and admitted artifacts. */
export function admittedResearchResultsForSynthesis(input: {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly journal: MastraSessionLedgerSnapshot;
  readonly work: WorkState;
  readonly workflowId: string;
}): readonly ResearchResult[] {
  const stages =
    input.config.workflows[input.workflowId]?.stages.filter((stage) => stage.produces.includes('ResearchResult/v1')) ??
    [];

  const stageIds = new Set(stages.map((stage) => stage.id));
  requireSynthesis(stages.length > 0, 'configured synthesis has no predecessor ResearchResult stage');

  const items = input.journal.state.completed
    .flatMap((wave) => wave.items)
    .filter((item) => stageIds.has(item.request.stage_id));

  requireSynthesis(
    items.length > 0 &&
      new Set(items.map((item) => item.request.action_id)).size === items.length &&
      items.every(
        (item) =>
          item.request.workflow_id === input.workflowId &&
          item.request.run_id === input.journal.state.run_id &&
          item.issue_id !== null &&
          item.observation?.status === 'reported_complete' &&
          item.observation.issue_id === item.issue_id &&
          item.observation.action_id === item.request.action_id,
      ),
    'configured predecessor research set is incomplete or mismatched',
  );
  const access = requireSafeRepositoryAccess(input.repositoryRoot);
  const results = items.map((item) => readAdmittedResearchResult(access, input.work, item));
  requireSynthesis(
    new Set(results.map((result) => result.result_id)).size === results.length,
    'admitted predecessor result IDs are duplicate',
  );

  return results.sort((left, right) =>
    left.result_id < right.result_id ? -1 : left.result_id > right.result_id ? 1 : 0,
  );
}

/** Issue the compact catalog together with its immutable, sorted predecessor binding. */
export function synthesisSourceCatalog(results: readonly ResearchResult[]) {
  const result_refs = results
    .map((result) => ({ result_id: result.result_id, digest: result.digest }))
    .sort((left, right) => (left.result_id < right.result_id ? -1 : left.result_id > right.result_id ? 1 : 0));

  const sources = qualifiedResearchSourceCatalog(result_refs, results).map(({ key, source }) => ({
    key,
    locator: source.locator,
    claim: source.claim,
    source_kind: source.source_kind,
  }));

  return { result_refs, sources };
}

/** Bind agent synthesis to every admitted predecessor result and current issued action. */
export function buildObservedSynthesisResult(input: ObservedSynthesisResultInput): ResearchSynthesis {
  const { config, request } = input;

  const { observation, activation, scope, binding } = admitObservedReport(
    'synthesis',
    input,
    (stage, use) =>
      stage.kind === 'synthesize' &&
      stage.produces.includes('ResearchSynthesis/v1') &&
      use.phase === 'plan' &&
      use.lane === 'synthesizer',
  );

  const output = parseObservedSummary('synthesis', observation.summary, {
    name: 'summary',
    keys: substantiveKeys,
    schema: 'VidaSynthesisObservationOutput/v1',
  });

  requireSynthesis(
    input.researchResults.length > 0 &&
      new Set(input.researchResults.map((result) => result.result_id)).size === input.researchResults.length &&
      input.researchResults.every(
        (result) =>
          result.schema === 'ResearchResult/v1' &&
          result.work_item_id === binding.lifecycle_work_id &&
          result.source_revision === binding.work_source_revision &&
          result.scope_id === binding.scope_id,
      ),
    'synthesis predecessor results are missing, duplicate or foreign',
  );
  const sourceCatalog = synthesisSourceCatalog(input.researchResults);
  const sourceRows = qualifiedResearchSourceCatalog(sourceCatalog.result_refs, input.researchResults);

  const cited = [
    ...observedCitations(output.findings, 'source_refs'),
    ...observedCitations(output.conflicts, 'source_refs'),
    ...observedCitations(output.options, 'evidence_refs'),
    ...observedCitations(output.recommendation == null ? [] : [output.recommendation], 'evidence_refs'),
  ];

  requireSynthesis(
    cited.every((id): id is string => {
      if (!isStringValue(id)) return false;

      try {
        resolveQualifiedResearchSource(sourceRows, id);

        return true;
      } catch {
        return false;
      }
    }) &&
      canonicalJsonDigest([...new Set(cited)].sort()) ===
        canonicalJsonDigest([...new Set(observation.evidence_refs)].sort()),
    'synthesis evidence references differ from admitted research sources',
  );
  requireSynthesis(Array.isArray(output.ac_ids), 'synthesis AC IDs must be an array');
  const acIds: readonly unknown[] = output.ac_ids;
  requireSynthesis(
    acIds.every((id): id is string => isStringValue(id)),
    'synthesis AC IDs must be strings',
  );
  requireSynthesis(
    canonicalJsonDigest([...acIds].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))) ===
      canonicalJsonDigest([...scope.ac_ids].sort()) &&
      acIds.every((id) =>
        input.researchResults.some(
          (result) => result.ac_ids.includes(id) && result.source_refs.some((source) => source.claim.includes(id)),
        ),
      ),
    'synthesis AC IDs must exactly match accepted scope and be source-backed',
  );

  for (const key of ['br_ids', 'sr_ids', 'gap_ids'] as const) {
    const supported = new Set(input.researchResults.flatMap((result) => [...result[key]]));
    requireSynthesis(
      Array.isArray(output[key]) && output[key].every((id) => isStringValue(id) && supported.has(id)),
      `synthesis ${key} are unsupported by admitted research`,
    );
  }

  const provenance = observedProvenance('synthesis', config, activation, observation);

  const body = {
    schema: 'ResearchSynthesis/v1' as const,
    bundle_id: `synthesis-${request.action_id.slice(0, 40)}`,
    work_item_id: binding.lifecycle_work_id,
    source_revision: binding.work_source_revision,
    scope_id: binding.scope_id,
    topic: output.topic,
    result_refs: sourceCatalog.result_refs,
    findings: output.findings,
    uncertainties: output.uncertainties,
    conflicts: output.conflicts,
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
  // validateResearchSynthesis then owns the whole-record contract.
  const synthesis = validateResearchSynthesis(structuredJsonValue({ ...body, digest: canonicalJsonDigest(body) }));
  validateSynthesisReferencesForResults(synthesis, input.researchResults);
  validateSynthesisExternalValidationForResults(synthesis, input.researchResults);

  return synthesis;
}
