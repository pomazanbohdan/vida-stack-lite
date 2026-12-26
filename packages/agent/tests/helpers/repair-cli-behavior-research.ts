import path from 'node:path';
import { timestamp, json, sha, sealed, fixture, openRepairDatabase } from './repair-cli-behavior-fixture.ts';
import { type persisted } from './repair-cli-behavior-ledger.ts';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { type ActivationUse, type ResearchSynthesisConflict } from '../../src/research-decision.ts';
import { type WorkArtifactReference, type WorkState } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { observationSchema, requestSchema } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  type MastraLedgerItem,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.ts';

export const activation = {
  use_id: 'use-repair',
  risk: 'medium',
  phase: 'trace',
  lane: 'researcher',
  trigger: 'research_intent',
  required_instruction_ids: [],
  instruction_ids: ['research-protocol'],
  registry_digest: 'b'.repeat(64),
  source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'c'.repeat(64) }],
} satisfies Pick<
  ActivationUse,
  | 'use_id'
  | 'risk'
  | 'phase'
  | 'lane'
  | 'trigger'
  | 'required_instruction_ids'
  | 'instruction_ids'
  | 'registry_digest'
  | 'source_digests'
>;

const completeness = {
  status: 'pass',
  required_questions: ['Which source?'],
  answered_questions: ['Which source?'],
  missing_questions: [],
  material_gaps: [],
  external_validation: {
    required: false,
    source_count: 0,
    minimum_sources: 0,
    status: 'not_required',
    live_check: null,
  },
};

export function research(context: ReturnType<typeof fixture>, id: string, locator: string, workId = 'work-repair') {
  return sealed({
    schema: 'ResearchResult/v1',
    result_id: id,
    work_item_id: workId,
    source_revision: context.source.digest,
    scope_id: 'scope-repair',
    contour: 'scope-repair',
    topic: 'Source identity',
    objective: 'Resolve exact source provenance',
    question: 'Which source?',
    source_refs: [
      {
        source_id: 'shared',
        source_kind: 'internal',
        locator,
        title: 'Current source',
        version_or_date: '2026-09-30',
        claim: 'AC-1 SR-1 evidence.',
        retrieved_at: timestamp,
        independence_group: locator,
        digest: 'd'.repeat(64),
      },
      {
        source_id: 'related',
        source_kind: 'internal',
        // Keep the corroborating identity stable so the pair contains exactly one
        // source-ID provenance conflict: the intended `shared` identity above.
        locator: 'shared-related-source.md',
        title: 'Related source',
        version_or_date: '2026-09-30',
        claim: 'AC-1 SR-1 corroborating evidence.',
        retrieved_at: timestamp,
        independence_group: 'shared-related-source',
        digest: 'e'.repeat(64),
      },
    ],
    findings: [
      {
        finding_id: 'finding-1',
        statement: 'Current evidence.',
        source_ids: ['shared'],
        evidence_class: 'Static',
        status: 'confirmed',
      },
    ],
    uncertainties: [],
    conflicts: [
      {
        conflict_id: 'conflict-1',
        statement: 'Sources require reconciliation.',
        source_ids: ['shared', 'related'],
        status: 'reconciled',
      },
    ],
    evidence_classes: ['Static'],
    br_ids: ['BR-1'],
    sr_ids: ['SR-1'],
    ac_ids: ['AC-1'],
    gap_ids: [],
    options: [
      { option_id: 'option-1', label: 'Use source', description: 'Use scoped evidence.', evidence_refs: ['shared'] },
    ],
    recommendation: { option_id: 'option-1', rationale: 'Current evidence.', evidence_refs: ['shared'] },
    completeness,
    readiness: 'ready',
    instruction_activation: activation,
    actor: 'test-setup',
    pointer: 'TEST-SETUP',
    created_at: timestamp,
    updated_at: timestamp,
  });
}

export function writeResearch(context: ReturnType<typeof fixture>, results: ReturnType<typeof research>[]): string[] {
  return results.map((result) => {
    const relative = `${context.records}/${result.result_id}.research.json`;
    writeFileSync(path.join(context.root, relative), json(result));

    return relative;
  });
}

export const planning = (context: ReturnType<typeof fixture>, mode: string, extra: string[] = []): string[] => [
  '--mode',
  mode,
  '--project-root',
  context.root,
  '--repair-id',
  'repair-test',
  '--actor',
  'test-setup',
  '--timestamp',
  timestamp,
  ...extra,
];

export function researchIdentityRepairFixture() {
  const context = fixture();
  const results = researchPair(context);
  const paths = writeResearch(context, results);
  const recordsFile = path.join(context.root, 'records.json');
  writeFileSync(recordsFile, json(paths));
  const beforeRecords = paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'));

  return { context, results, paths, recordsFile, beforeRecords };
}

export function repairApplyArgs(root: string): string[] {
  return ['--mode', 'apply', '--project-root', root, '--repair-id', 'repair-test'];
}

export function synthesis(
  context: ReturnType<typeof fixture>,
  results: ReturnType<typeof research>[],
  workId = 'work-repair',
  bundleId = 'synthesis-test',
  conflicts: readonly ResearchSynthesisConflict[] = [],
) {
  return sealed({
    schema: 'ResearchSynthesis/v1',
    bundle_id: bundleId,
    work_item_id: workId,
    source_revision: context.source.digest,
    scope_id: 'scope-repair',
    topic: 'Source provenance',
    result_refs: results.map(({ result_id, digest }) => ({ result_id, digest })),
    findings: [
      {
        finding_id: 'finding-1',
        statement: 'Current evidence.',
        source_refs: ['shared'],
        evidence_class: 'Static',
        status: 'confirmed',
      },
    ],
    uncertainties: [],
    conflicts,
    br_ids: ['BR-1'],
    sr_ids: ['SR-1'],
    ac_ids: ['AC-1'],
    gap_ids: [],
    options: [
      { option_id: 'option-1', label: 'Use source', description: 'Use current source.', evidence_refs: ['shared'] },
    ],
    recommendation: { option_id: 'option-1', rationale: 'Current source.', evidence_refs: ['shared'] },
    completeness,
    readiness: 'ready',
    instruction_activation: activation,
    actor: 'test-setup',
    pointer: 'TEST-SETUP',
    created_at: timestamp,
    updated_at: timestamp,
  });
}

// Bridge helper: the sealed fixture types some members readonly, which is not comparable to the mutable CanonicalJsonValue union.
export function asCanonicalJsonValue(value: ReturnType<typeof synthesis>): CanonicalJsonValue {
  // SAFETY: callers pass JSON-shaped fixture records; the receiving validators recheck shape and canonical membership at the boundary.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- double assertion is the only TS-legal route past the readonly-member mismatch (see SAFETY above).
  return value as unknown as CanonicalJsonValue;
}

export function insert(
  database: Database,
  table: string,
  columns: readonly string[],
  values: readonly (string | number | bigint | boolean | null | Uint8Array)[],
): void {
  database
    .query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
    .run(...values);
}

export function addSecondSynthesisRepairTarget(
  context: ReturnType<typeof fixture>,
  stored: ReturnType<typeof persisted>,
  results: ReturnType<typeof research>[],
  sourceRecord: ReturnType<typeof synthesis>,
): string {
  const workId = 'work-repair-2';
  writeResearch(context, results);
  const record = sourceRecord;
  const relativePath = `${context.records}/${record.bundle_id}.synthesis.json`;
  const recordBytes = json(record);
  writeFileSync(path.join(context.root, relativePath), recordBytes);
  const actionId = sha(`${workId}:${record.bundle_id}`);
  const issueId = randomUUID();

  const observation = observationSchema.parse({
    schema: 'VidaSessionObservation/v1',
    action_id: actionId,
    issue_id: issueId,
    agent_id: 'test-setup',
    tool_call_ref: 'TEST-SETUP-second-synthesis',
    status: 'reported_complete',
    summary: JSON.stringify(record),
    output_digest: canonicalJsonDigest(JSON.stringify(record)),
    evidence_refs: ['shared'],
  });

  const request = requestSchema.parse({
    ...stored.item.request,
    action_id: actionId,
    run_id: 'run-repair-2',
  });

  const normalization = sealed({
    schema: 'ObservedSynthesisRecordPlan/v1' as const,
    binding: {
      work_id: workId,
      attempt: 1,
      run_id: request.run_id,
      action_id: actionId,
      issue_id: issueId,
      scope_id: stored.work.binding.scope_id,
      scope_digest: context.source.digest,
      source_revision: stored.work.binding.work_source_revision,
      source_scope_digest: context.source.digest,
      config_digest: stored.work.binding.config_digest,
      maintenance_generation: 0,
      lease_ticket_id: 'ticket-test',
      lease_thread_id: 'thread-test',
      lease_generation: 1,
    },
    observation_digest: canonicalJsonDigest(observation),
    result_digest: record.digest,
    record_path: relativePath,
    record_pre_sha256: null,
    record_sha256: sha(recordBytes),
    changelog_path: context.changelog,
    changelog_pre_sha256: null,
    changelog_sha256: sha('\n'),
    before_digest: null,
  });

  const item: MastraLedgerItem = { request, issue_id: issueId, observation, research_normalization: normalization };

  const state: MastraSessionLedgerState = {
    ...stored.state,
    work_id: workId,
    run_id: request.run_id,
    items: [item],
    completed: [],
  };

  const artifact: WorkArtifactReference = {
    schema: 'ResearchSynthesis/v1',
    artifact_id: record.bundle_id,
    stage_id: request.stage_id,
    path: relativePath,
    sha256: sha(recordBytes),
    source_revision: context.source.digest,
    scope_id: stored.work.binding.scope_id,
    ac_ids: stored.work.binding.ac_ids,
  };

  const work: WorkState = {
    ...stored.work,
    binding: {
      ...stored.work.binding,
      lifecycle_work_id: workId,
      provider_work_item_id: workId,
      work_item_digest: sha(workId),
    },
    execution: { ...stored.work.execution, run_id: request.run_id },
    artifacts: [artifact],
  };

  const identityKey = JSON.stringify([
    work.binding.repository_id,
    work.binding.project_ids,
    work.binding.integrations_digest,
    workId,
  ]);

  const database = openRepairDatabase(context);
  insert(
    database,
    'agent_host_state',
    ['workspace_id', 'kind', 'id', 'revision', 'payload', 'digest'],
    [context.workspace, 'work', identityKey, work.revision, canonicalJson(work), canonicalJsonDigest(work)],
  );
  insert(
    database,
    'agent_host_mastra_session_ledger',
    ['workspace_id', 'work_id', 'attempt', 'revision', 'payload', 'digest'],
    [context.workspace, workId, 1, 1, canonicalJson(state), canonicalJsonDigest(state)],
  );
  closeWorkspaceDatabaseWithAdmission(database);

  return relativePath;
}

export function researchPair(context: ReturnType<typeof fixture>, sameSource = false) {
  return [
    research(context, 'research-a', sameSource ? 'same-source.md' : 'source-a.md'),
    research(context, 'research-b', sameSource ? 'same-source.md' : 'source-b.md'),
  ];
}

export function qualificationArgs(root: string, mode: 'apply' | 'resume' = 'apply') {
  return ['--kind', 'synthesis-qualification', '--mode', mode, '--project-root', root, '--repair-id', 'repair-test'];
}
