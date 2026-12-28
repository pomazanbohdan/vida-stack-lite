import { onTestFinished } from 'bun:test';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { WorkState } from '../../src/host-state.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import type {
  ActivationUse,
  ObservedActivationUseWritePlan,
  ObservedResearchRecordPlan,
  RecordInstructionActivation,
  ResearchResult,
  ResearchSourceRef,
  ResearchSynthesis,
} from '../../src/research-decision.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import {
  digest,
  controlledPacketSnapshot,
  requiredValue,
  requiredAt,
  packetSessionRequest,
  packetObservation,
  packetLedgerSnapshot,
  root,
  config,
} from './admitted-development-packet-snapshot.ts';

function artifactRecordId(record: { readonly result_id: string } | { readonly bundle_id: string }): string {
  return 'result_id' in record ? record.result_id : record.bundle_id;
}

export function addObservedSynthesis(input: ReturnType<typeof controlledPacketSnapshot>, completeWave = false) {
  const recordPrefix = 'packet-fixture-' + randomUUID();
  const workflow = config.workflows[input.selection.intent];

  if (!workflow) throw new Error(`configured packet workflow ${input.selection.intent} is missing`);

  const researchStage = requiredValue(
    workflow.stages.find((stage) => stage.produces.includes('ResearchResult/v1')),
    'research stage',
  );

  const synthesisStage = requiredValue(
    workflow.stages.find((stage) => stage.produces.includes('ResearchSynthesis/v1')),
    'synthesis stage',
  );

  const issueIds = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] satisfies readonly [
    string,
    string,
  ];

  const actionIds = ['f'.repeat(64), 'e'.repeat(64)] satisfies readonly [string, string];
  const timestamp = new Date(Date.now() - 60_000).toISOString();
  const sourceRevision = input.host.work.binding.work_source_revision;

  const activation: RecordInstructionActivation = {
    use_id: 'use-packet-synthesis',
    risk: 'medium',
    phase: 'trace',
    lane: 'documentation-researcher',
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: ['research-protocol'],
    registry_digest: 'a'.repeat(64),
    source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'b'.repeat(64) }],
  };

  const source: ResearchSourceRef = {
    source_id: 'source-1',
    source_kind: 'internal',
    locator: 'repository://current/source',
    title: 'Current source',
    version_or_date: 'current',
    claim: 'The admitted AC-1 requirement is supported by the current source.',
    retrieved_at: timestamp,
    independence_group: null,
    digest: null,
  };

  const recordContext = () => ({
    work_item_id: input.workItem.id,
    source_revision: sourceRevision,
    scope_id: 'packet-test-scope',
    br_ids: [],
    sr_ids: [],
    ac_ids: ['AC-1'],
    gap_ids: [],
    instruction_activation: activation,
    actor: 'fixture-agent',
    pointer: 'WORK.md',
    created_at: timestamp,
    updated_at: timestamp,
  });

  const resultBody = {
    schema: 'ResearchResult/v1',
    result_id: recordPrefix + '-research',
    ...recordContext(),
    contour: 'requirements',
    topic: 'Current source requirements',
    objective: 'Identify supported requirements.',
    question: 'What must be preserved?',
    source_refs: [source],
    findings: [
      {
        finding_id: 'research-finding',
        statement: 'Preserve the current file format.',
        source_ids: [source.source_id],
        evidence_class: 'Static',
        status: 'confirmed',
      },
    ],
    uncertainties: [],
    conflicts: [],
    evidence_classes: ['Static'],

    options: [
      {
        option_id: 'research-option',
        label: 'Preserve',
        description: 'Keep the current format.',
        evidence_refs: [source.source_id],
      },
    ],
    recommendation: {
      option_id: 'research-option',
      rationale: 'The source supports preserving the format.',
      evidence_refs: [source.source_id],
    },
    completeness: {
      status: 'blocked',
      required_questions: ['What must be preserved?'],
      answered_questions: [],
      missing_questions: ['What must be preserved?'],
      material_gaps: [],
      external_validation: {
        required: false,
        source_count: 0,
        minimum_sources: 0,
        status: 'not_required',
        live_check: false,
      },
    },
    readiness: 'blocked',
  } satisfies Omit<ResearchResult, 'digest'>;

  const result = { ...resultBody, digest: canonicalJsonDigest(resultBody) } satisfies ResearchResult;

  const plan = compileDevelopmentWorkflow(
    config,
    input.selection.team,
    input.selection.intent,
    input.selection.risk_flags,
  );

  const researchWave = plan.waves.findIndex((wave) => wave.some((stage) => stage.id === researchStage.id));

  const researchActions = sessionActionsForWave(
    config,
    input.selection,
    { work_id: input.workItem.id, attempt: 1, scope_digest: sourceRevision },
    input.selection.intent,
    researchWave,
    [],
  );

  const results = completeWave
    ? researchActions.map((_, index) => {
        const body = {
          ...resultBody,
          result_id: index === 0 ? resultBody.result_id : `${resultBody.result_id}-${index}`,
        };

        return { ...body, digest: canonicalJsonDigest(body) };
      })
    : [result];

  const synthesisBody = {
    schema: 'ResearchSynthesis/v1',
    bundle_id: recordPrefix + '-synthesis',
    ...recordContext(),
    topic: 'Current source requirements',
    result_refs: results.map((record) => ({ result_id: artifactRecordId(record), digest: record.digest })),
    findings: [
      {
        finding_id: 'synthesis-requirement',
        statement: 'Unique synthesis requirement: preserve the canonical file format.',
        source_refs: ['r0:source-1'],
        evidence_class: 'Static',
        status: 'confirmed',
      },
    ],
    uncertainties: [],
    conflicts: [],

    options: [
      {
        option_id: 'option-preserve',
        label: 'Preserve',
        description: 'Keep the format.',
        evidence_refs: ['r0:source-1'],
      },
    ],
    recommendation: {
      option_id: 'option-preserve',
      rationale: 'The source confirms this requirement.',
      evidence_refs: ['r0:source-1'],
    },
    completeness: {
      status: 'blocked',
      required_questions: [],
      answered_questions: [],
      missing_questions: [],
      material_gaps: ['Synthesis leaves one acceptance question open.'],
      external_validation: {
        required: false,
        source_count: 0,
        minimum_sources: 0,
        status: 'not_required',
        live_check: false,
      },
    },
    readiness: 'blocked',
  } satisfies Omit<ResearchSynthesis, 'digest'>;

  const synthesis = { ...synthesisBody, digest: canonicalJsonDigest(synthesisBody) } satisfies ResearchSynthesis;
  const recordsRoot = path.join(root, config.research_decision.paths.research_records);
  mkdirSync(recordsRoot, { recursive: true });

  const artifacts = [
    ...results.map((record, index) => ({
      record,
      stage: researchStage,
      schema: 'ResearchResult/v1',
      suffix: '.research.json',
      issue:
        index === 0
          ? requiredAt(issueIds, 0, 'first research issue id')
          : `${String(index + 3).repeat(8)}-${String(index + 3).repeat(4)}-4${String(index + 3).repeat(3)}-8${String(index + 3).repeat(3)}-${String(index + 3).repeat(12)}`,
      action: index === 0 ? requiredAt(actionIds, 0, 'first research action id') : String(index + 1).repeat(64),
      assignment_index: index,
    })),
    {
      record: synthesis,
      stage: synthesisStage,
      schema: 'ResearchSynthesis/v1',
      suffix: '.synthesis.json',
      issue: requiredAt(issueIds, 1, 'synthesis issue id'),
      action: requiredAt(actionIds, 1, 'synthesis action id'),
      assignment_index: 0,
    },
  ];

  const entries: WorkState['artifacts'][number][] = [];
  const completed: MastraSessionLedgerState['completed'][number][] = [];

  for (const fixtureArtifact of artifacts) {
    const bytes = Buffer.from(JSON.stringify(fixtureArtifact.record));
    const recordName = `${artifactRecordId(fixtureArtifact.record)}${fixtureArtifact.suffix}`;
    const fullPath = path.join(recordsRoot, recordName);
    writeFileSync(fullPath, bytes, { flag: 'wx' });
    onTestFinished(() => rmSync(fullPath, { force: true }));
    const recordPath = path.relative(root, fullPath).replaceAll('\\', '/');
    const changelogPath = `${recordPath}.jsonl`;
    const recordSha = digest(bytes);
    const sourceScope = requiredValue(input.ledger.state.source_scope, 'current source scope');

    const binding = {
      work_id: input.workItem.id,
      attempt: input.ledger.state.attempt,
      run_id: input.ledger.state.run_id,
      action_id: fixtureArtifact.action,
      issue_id: fixtureArtifact.issue,
      scope_id: 'packet-test-scope',
      scope_digest: sourceRevision,
      source_revision: sourceRevision,
      source_scope_digest: sourceScope.digest,
      config_digest: input.host.work.binding.config_digest,
      maintenance_generation: 0,
      lease_ticket_id: input.host.work.lease.ticket_id,
      lease_thread_id: input.host.work.lease.thread_id,
      lease_generation: input.host.work.lease.generation,
    };

    const observation = packetObservation(
      fixtureArtifact.issue,
      fixtureArtifact.action,
      `Observed ${fixtureArtifact.schema}`,
      [recordPath],
    );

    const activationUseBody = {
      schema: 'InstructionActivationUse/v1',
      use_id: `use-${fixtureArtifact.action.slice(0, 8)}`,
      work_item_id: input.workItem.id,
      source_revision: sourceRevision,
      scope_id: 'packet-test-scope',
      risk: 'medium',
      phase: 'trace',
      lane: 'documentation-researcher',
      trigger: 'research_intent',
      required_instruction_ids: [],
      instruction_ids: ['research-protocol'],
      registry_digest: 'a'.repeat(64),
      source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'b'.repeat(64) }],
      cache_status: 'cold',
      actor: 'fixture-agent',
      pointer: 'WORK.md',
      timestamp,
    } satisfies Omit<ActivationUse, 'digest'>;

    const activationUse: ActivationUse = { ...activationUseBody, digest: canonicalJsonDigest(activationUseBody) };

    const activationPlanBody = {
      schema: 'ObservedActivationUseWritePlan/v1',
      binding,
      use_digest: activationUse.digest,
      history_path: `${config.research_decision.paths.research_records}/packet-synthesis-instruction-activation-history.jsonl`,
      history_pre_sha256: null,
      history_sha256: digest(Buffer.from('')),
    } satisfies Omit<ObservedActivationUseWritePlan, 'digest'>;

    const activationPlan: ObservedActivationUseWritePlan = {
      ...activationPlanBody,
      digest: canonicalJsonDigest(activationPlanBody),
    };

    const planBody = {
      schema:
        fixtureArtifact.schema === 'ResearchSynthesis/v1'
          ? 'ObservedSynthesisRecordPlan/v1'
          : 'ObservedResearchRecordPlan/v1',
      binding,
      observation_digest: canonicalJsonDigest(observation),
      result_digest: fixtureArtifact.record.digest,
      record_path: recordPath,
      record_pre_sha256: null,
      record_sha256: recordSha,
      changelog_path: changelogPath,
      changelog_pre_sha256: null,
      changelog_sha256: digest(Buffer.from('')),
      before_digest: null,
    } satisfies Omit<ObservedResearchRecordPlan, 'digest'>;

    const plan: ObservedResearchRecordPlan = { ...planBody, digest: canonicalJsonDigest(planBody) };
    entries.push({
      artifact_id: artifactRecordId(fixtureArtifact.record),
      schema: fixtureArtifact.schema,
      stage_id: fixtureArtifact.stage.id,
      path: recordPath,
      sha256: recordSha,
      source_revision: sourceRevision,
      scope_id: 'packet-test-scope',
      ac_ids: ['AC-1'],
    });
    completed.push({
      step_id: fixtureArtifact.stage.id,
      items: [
        {
          request: packetSessionRequest(
            fixtureArtifact.stage.id,
            input.selection.intent,
            sourceRevision,
            input.host.work.binding.config_digest,
            fixtureArtifact.action,
            input.selection,
            fixtureArtifact.assignment_index,
          ),
          issue_id: fixtureArtifact.issue,
          observation,
          research_activation: { plan: activationPlan, use: activationUse },
          research_normalization: plan,
        },
      ],
    });
  }

  const work = { ...input.host.work, artifacts: entries };
  const host = { ...input.host, work };
  const state: MastraSessionLedgerState = { ...input.ledger.state, completed };

  return {
    ...input,
    host,
    ledger: packetLedgerSnapshot(input.ledger, state, 2),
    artifactPaths: artifacts.map((item) => path.join(recordsRoot, `${artifactRecordId(item.record)}${item.suffix}`)),
  };
}

export function replaceSynthesisScope(input: ReturnType<typeof addObservedSynthesis>) {
  const synthesisPath = requiredValue(
    input.artifactPaths.find((entry) => entry.endsWith('.synthesis.json')),
    'synthesis artifact path',
  );

  const originalSynthesisBytes = readFileSync(synthesisPath);
  const parsedForeignRecord: unknown = JSON.parse(originalSynthesisBytes.toString('utf8'));

  if (!isRecord(parsedForeignRecord)) throw new Error('Expected a synthesis artifact record');
  const { digest: _originalRecordDigest, ...unsignedForeignRecord } = parsedForeignRecord;

  const foreignRecordBody = { ...unsignedForeignRecord, scope_id: 'foreign-scope' };
  const foreignRecord = { ...foreignRecordBody, digest: canonicalJsonDigest(foreignRecordBody) };
  const foreignBytes = Buffer.from(JSON.stringify(foreignRecord));
  writeFileSync(synthesisPath, foreignBytes);
  const foreignSha = digest(foreignBytes);

  const synthesisItem = requiredValue(
    input.ledger.state.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.request.stage_id === 'synthesize_task'),
    'synthesis ledger item',
  );

  const normalization = requiredValue(synthesisItem.research_normalization, 'synthesis normalization plan');

  const { digest: _priorPlanDigest, ...prior } = normalization;

  const unsignedForeignPlan = {
    ...prior,
    record_sha256: foreignSha,
    result_digest: foreignRecord.digest,
  };

  const foreignPlan = { ...unsignedForeignPlan, digest: canonicalJsonDigest(unsignedForeignPlan) };

  const foreignState = {
    ...input.ledger.state,
    completed: input.ledger.state.completed.map((wave) => ({
      ...wave,
      items: wave.items.map((item) =>
        item === synthesisItem ? { ...item, research_normalization: foreignPlan } : item,
      ),
    })),
  };

  const foreignInput = {
    ...input,
    host: {
      ...input.host,
      work: {
        ...input.host.work,
        artifacts: input.host.work.artifacts.map((entry) =>
          entry.schema === 'ResearchSynthesis/v1' ? { ...entry, sha256: foreignSha } : entry,
        ),
      },
    },
    ledger: packetLedgerSnapshot(input.ledger, foreignState, 3),
  };

  return { synthesisPath, originalSynthesisBytes, foreignInput };
}
