import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configuredTestRepositoryRoot } from '../configured-context.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { buildObservedResearchResult } from '../../src/orchestration/observed-research-result.ts';
import type { SessionBridgeObservation, SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge.ts';
import type { WorkState } from '../../src/host-state.ts';
import {
  digest,
  resolveInstructionActivation,
  type ActivationUse,
  type ObservedActivationUseWritePlan,
  type ObservedResearchBinding,
  type ObservedResearchRecordPlan,
  type ResearchResult,
  type ResearchSourceRef,
} from '../../src/research-decision.ts';
import { lifecycleFor } from './delivered-work-continuation-fixture.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';

type FixtureWorkItem = Parameters<typeof buildObservedResearchResult>[0]['workItem'];

type HistoricalResearchFixtureOptions = {
  readonly onRoot?: (root: string) => void;
  readonly config?: ReturnType<typeof loadRuntimeConfig>;
  readonly feature?: ReturnType<typeof loadRuntimeConfig>['research_decision'];
  readonly binding?: Partial<ObservedResearchBinding>;
  readonly issueId?: string;
  readonly request?: SessionBridgeRequest;
  readonly workItem?: FixtureWorkItem;
  readonly scopeBytes?: Uint8Array;
  readonly acceptanceBytes?: Uint8Array;
  readonly activationUse?: ActivationUse;
  readonly topic?: string;
  readonly result?: ResearchResult;
};

type HistoricalResearchActivationMode = 'research' | 'synthesis';

type HistoricalResearchFixtureFoundation = {
  readonly root: string;
  readonly config: ReturnType<typeof loadRuntimeConfig>;
  readonly feature: ReturnType<typeof loadRuntimeConfig>['research_decision'];
  readonly binding: ObservedResearchBinding;
  readonly work: WorkState;
  readonly workItem: FixtureWorkItem;
  readonly request: SessionBridgeRequest;
  readonly activationUse: ActivationUse;
  readonly activationPlan: ObservedActivationUseWritePlan;
  readonly scopeBytes: Buffer;
  readonly acceptanceBytes: Buffer;
  readonly historyPath: string;
  readonly historyBytes: string;
  readonly write: (relative: string, bytes: string | Uint8Array) => void;
  readonly dispose: () => void;
};

type HistoricalResearchReportFixture = HistoricalResearchFixtureFoundation & {
  readonly observation: SessionBridgeObservation;
  readonly withRationale: (rationale: string) => { result: ResearchResult; observation: SessionBridgeObservation };
  readonly result: ResearchResult;
  readonly plan: ObservedResearchRecordPlan;
  readonly recordPath: string;
  readonly recordBytes: string;
  readonly changelogPath: string;
  readonly changelogBytes: string;
};

const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');

function createHistoricalResearchFixtureInternal(
  overrides: HistoricalResearchFixtureOptions,
  activationMode: 'research',
): HistoricalResearchReportFixture;
function createHistoricalResearchFixtureInternal(
  overrides: HistoricalResearchFixtureOptions,
  activationMode: 'synthesis',
): HistoricalResearchFixtureFoundation;
function createHistoricalResearchFixtureInternal(
  overrides: HistoricalResearchFixtureOptions,
  activationMode: HistoricalResearchActivationMode,
): HistoricalResearchFixtureFoundation | HistoricalResearchReportFixture {
  const repositoryRoot = configuredTestRepositoryRoot();
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-historical-research-'));
  overrides.onRoot?.(root);
  writeFileSync(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    readFileSync(path.join(repositoryRoot, 'agent-runtime.config.v1.yaml')),
  );
  writeFileSync(path.join(root, 'AGENTS.md'), '# Synthetic test policy\n');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), '# Synthetic test source map\n');

  const config = overrides.config ?? loadRuntimeConfig(root),
    sourceRevision = overrides.binding?.source_revision ?? 'b'.repeat(64),
    actionId = overrides.request?.action_id ?? overrides.binding?.action_id ?? 'a'.repeat(64),
    issueId = overrides.issueId ?? overrides.binding?.issue_id ?? '11111111-1111-4111-8111-111111111111',
    timestamp = new Date(Date.now() - 60_000).toISOString(),
    workId = overrides.binding?.work_id ?? 'work-1',
    scopeId = overrides.binding?.scope_id ?? 'scope-1',
    threadId = overrides.binding?.lease_thread_id ?? 'thread-1',
    workflowId = overrides.request?.workflow_id ?? 'information_research_light';

  const firstProject = config.projects[0];

  if (!firstProject) throw new Error('historical research fixture requires a configured project');

  const workItem: FixtureWorkItem = overrides.workItem ?? {
    schema: 'WorkItem/v1',
    id: workId,
    canonical_kind: 'research',
    intent: 'information_research',
    project_id: firstProject.project_id,
    title: 'Inspect bounded sources',
    description: 'Research one scoped question.',
    risk_flags: [],
    labels: [],
    provider: 'internal',
    provider_type: 'local',
  };

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: scopeId,
    work_id: workId,
    source_revision: sourceRevision,
    ac_ids: ['AC-1'],
    allowed_paths: ['docs/research.md'],
    implementation_paths: ['docs/research.md'],
    changed_symbols: [],
    non_goals: [],
    acceptance_trace: ['AC-1'],
    behavior_trace: ['SR-1'],
    test_trace: ['source audit'],
    diagnostic_trace: ['bounded fixture'],
    attribution: { thread_id: threadId, pointer: 'WORK.md' },
    owner: 'fixture-owner',
    created_at: timestamp,
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: 'acceptance-1',
    version: 1,
    ac_ids: ['AC-1'],
    source: 'fixture',
    scope: scopeId,
    source_revision: sourceRevision,
    contracts: [{ id: 'AC-1', definition: 'Answer the research question.', sr: 'SR-1', evidence: ['source audit'] }],
  };

  const scopeBytes = overrides.scopeBytes ? Buffer.from(overrides.scopeBytes) : Buffer.from(JSON.stringify(scope)),
    acceptanceBytes = overrides.acceptanceBytes
      ? Buffer.from(overrides.acceptanceBytes)
      : Buffer.from(JSON.stringify(acceptance));

  const binding: ObservedResearchBinding = {
    work_id: workId,
    attempt: 1,
    run_id: 'run-1',
    action_id: actionId,
    issue_id: issueId,
    scope_id: scopeId,
    scope_digest: sourceRevision,
    source_revision: sourceRevision,
    source_scope_digest: sourceRevision,
    config_digest: runtimeConfigDigest(config),
    maintenance_generation: 0,
    lease_ticket_id: 'ticket-1',
    lease_thread_id: threadId,
    lease_generation: 1,
    ...overrides.binding,
  };

  const workBinding = {
    repository_id: config.repository.repository_id,
    project_ids: config.projects.map((project) => project.project_id),
    integrations_digest: canonicalJsonDigest(config.integrations),
    team_id: 'default-development',
    provider_work_item_id: workItem.id,
    work_item_digest: canonicalJsonDigest(workItem),
    workflow_id: workflowId,
    config_digest: binding.config_digest,
    work_source_revision: sourceRevision,
    scope_id: scopeId,
    lifecycle_work_id: workId,
    scope_contract_digest: sha(scopeBytes),
    acceptance_manifest_digest: sha(acceptanceBytes),
    ac_ids: ['AC-1'],
    implementation_paths: ['docs/research.md'],
    allowed_resources: ['file:docs/research.md'],
    runtime_source_revision: 'a'.repeat(64),
    runtime_code_digest: 'a'.repeat(64),
    schema_digest: 'c'.repeat(64),
  };

  const work: WorkState = {
    schema: 'WorkState/v1',
    workspace_id: deriveWorkspaceId(config.repository.repository_id, root),
    revision: 1,
    lease: { ticket_id: binding.lease_ticket_id, thread_id: threadId, generation: 1 },
    execution: {
      run_id: binding.run_id,
      status: 'active',
      input_digest: canonicalJsonDigest(workItem),
      phase: 'research',
      assignment_attempts: [],
    },
    contracts: {
      scope: { schema: 'ImplementationScope/v1', path: 'scope.json', sha256: sha(scopeBytes) },
      acceptance: { schema: 'AcceptanceManifest/v1', path: 'acceptance.json', sha256: sha(acceptanceBytes) },
      decisions: [],
    },
    binding: workBinding,
    lifecycle: {
      ...lifecycleFor(workBinding),
      scope: {
        scope_id: scopeId,
        allowed_paths: ['docs/research.md'],
        fingerprint_paths: ['docs/research.md'],
        implementation_paths: ['docs/research.md'],
        documentation_paths: [],
      },
    },
    artifacts: [],
  };

  const feature = overrides.feature ?? config.research_decision,
    activationPhase = activationMode === 'synthesis' ? 'plan' : 'trace',
    activationLane = activationMode === 'synthesis' ? 'synthesizer' : 'researcher',
    activationArtifactKind = activationMode === 'synthesis' ? 'synthesis' : 'research';

  const resolved = resolveInstructionActivation(
    {
      intent: 'research_intent',
      risk: 'medium',
      lane: activationLane,
      phase: activationPhase,
      lifecycle_phase: activationPhase,
      contour: scopeId,
      scope_id: scopeId,
      work_item_id: workId,
      source_revision: sourceRevision,
      artifact_kind: activationArtifactKind,
      triggers: ['research_intent'],
      required_instruction_ids: [],
    },
    { root, write_cache: false },
  );

  const activationInputBody: Omit<ActivationUse, 'digest'> = {
    schema: 'InstructionActivationUse/v1',
    use_id: `use-${actionId.slice(0, 40)}`,
    work_item_id: workId,
    source_revision: sourceRevision,
    scope_id: scopeId,
    risk: 'medium',
    phase: activationPhase,
    lane: activationLane,
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: resolved.deterministic_order,
    registry_digest: resolved.registry_digest,
    source_digests: resolved.bindings.map((entry) => ({
      instruction_id: entry.instruction_id,
      source_sha256: entry.source_sha256,
    })),
    cache_status: resolved.cache_status,
    actor: 'fixture-host',
    pointer: 'WORK.md',
    timestamp,
  };

  const defaultActivationUse: ActivationUse = {
    ...activationInputBody,
    digest: canonicalJsonDigest(activationInputBody),
  };

  const activationUse = overrides.activationUse ?? defaultActivationUse;

  const request: SessionBridgeRequest = overrides.request ?? {
    schema: 'VidaSessionRequest/v1',
    run_id: binding.run_id,
    workflow_id: workflowId,
    wave_index: 0,
    action_id: actionId,
    assignment_index: 0,
    stage_id: 'research_parallel',
    role: 'documentation-researcher',
    config_digest: binding.config_digest,
    scope_digest: sourceRevision,
    bindings_manifest_ref: 'e'.repeat(64),
  };

  const historyPath = path.posix.join(feature.paths.activation_history, workId, 'instruction-activation-history.jsonl'),
    historyBytes = canonicalJson(activationUse) + '\n',
    activationBody: Omit<ObservedActivationUseWritePlan, 'digest'> = {
      schema: 'ObservedActivationUseWritePlan/v1',
      binding,
      use_digest: activationUse.digest,
      history_path: historyPath,
      history_pre_sha256: null,
      history_sha256: sha(historyBytes),
    },
    activationPlan: ObservedActivationUseWritePlan = {
      ...activationBody,
      digest: canonicalJsonDigest(activationBody),
    };

  const write = (relative: string, bytes: string | Uint8Array): void => {
    const target = path.join(root, ...relative.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  };

  if (activationMode === 'synthesis') {
    write(historyPath, historyBytes);

    return {
      root,
      config,
      feature,
      binding,
      work,
      workItem,
      request,
      activationUse,
      activationPlan,
      scopeBytes,
      acceptanceBytes,
      historyPath,
      historyBytes,
      write,
      dispose: () => rmSync(root, { recursive: true, force: true }),
    };
  }

  const sourceRefs: readonly ResearchSourceRef[] = [
    {
      source_id: 'source-one',
      source_kind: 'external',
      locator: 'https://example.test/one',
      title: 'Primary one',
      version_or_date: '2026-09-20',
      claim: 'BR-1, SR-1 and AC-1 are supported.',
      retrieved_at: timestamp,
      independence_group: 'one',
      digest: null,
    },
    {
      source_id: 'source-two',
      source_kind: 'external',
      locator: 'https://example.test/two',
      title: 'Primary two',
      version_or_date: '2026-09-20',
      claim: 'Independent BR-1 and SR-1 support.',
      retrieved_at: timestamp,
      independence_group: 'two',
      digest: null,
    },
  ];

  const output = {
    schema: 'VidaResearchObservationOutput/v1',
    topic: overrides.topic ?? 'bounded research',
    objective: 'answer one question',
    question: 'Which source is current?',
    source_refs: sourceRefs,
    findings: [
      {
        finding_id: 'finding-1',
        statement: 'The sources agree.',
        source_ids: ['source-one', 'source-two'],
        evidence_class: 'Static',
        status: 'confirmed',
      },
    ],
    uncertainties: [],
    conflicts: [],
    evidence_classes: ['Static'],
    br_ids: ['BR-1'],
    sr_ids: ['SR-1'],
    ac_ids: ['AC-1'],
    gap_ids: [],
    options: [
      {
        option_id: 'option-1',
        label: 'Use evidence',
        description: 'Current evidence.',
        evidence_refs: ['source-one', 'source-two'],
      },
    ],
    recommendation: {
      option_id: 'option-1',
      rationale: 'Both sources support it.',
      evidence_refs: ['source-one', 'source-two'],
    },
    completeness: {
      status: 'pass',
      required_questions: ['Which source is current?'],
      answered_questions: ['Which source is current?'],
      missing_questions: [],
      material_gaps: [],
      external_validation: { required: true, source_count: 2, minimum_sources: 2, status: 'pass', live_check: true },
    },
    readiness: 'ready',
  };

  const summary = JSON.stringify(output),
    observation: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: actionId,
      issue_id: issueId,
      agent_id: 'fixture-agent',
      tool_call_ref: 'fixture-research-call',
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: sourceRefs.map((entry) => entry.source_id),
    };

  const buildResult = (current: SessionBridgeObservation) =>
    buildObservedResearchResult({
      config,
      observation: current,
      request,
      issueId,
      activationUse,
      work,
      scopeBytes,
      acceptanceBytes,
      workItem,
    });

  const result = overrides.result ?? buildResult(observation);

  function withRationale(rationale: string) {
    const summary = JSON.stringify({ ...output, recommendation: { ...output.recommendation, rationale } });
    const updated = { ...observation, summary, output_digest: canonicalJsonDigest(summary) };

    return { result: buildResult(updated), observation: updated };
  }

  const topicSlug = String(result.topic)
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 100),
    safeTopic = /^[a-z0-9][a-z0-9._-]{0,127}$/.test(topicSlug)
      ? topicSlug
      : 'research-' + digest(result.topic).slice(0, 16),
    recordPath = path.posix.join(
      feature.paths.research_records,
      `${safeTopic}--${digest({ work_item_id: result.work_item_id, scope_id: result.scope_id, source_revision: result.source_revision }).slice(0, 16)}.research.json`,
    );

  const canonicalResult: unknown = JSON.parse(canonicalJson(result));

  const recordBytes = JSON.stringify(canonicalResult, null, 2) + '\n',
    recordSha = sha(recordBytes);

  const eventBody = {
    work_item_id: workId,
    logical_edit_id: 'ResearchResult/v1:' + recordPath,
    operation: 'init',
    before: null,
    after: recordSha,
  };

  const event = {
    schema: 'DocumentationChangeEvent/v1',
    event_id: 'documentation-event-' + digest(eventBody),
    logical_edit_id: eventBody.logical_edit_id,
    work_id: workId,
    source_revision: sourceRevision,
    operation: 'init',
    document_id: result.result_id,
    path_before: null,
    path_after: recordPath,
    before_sha256: '0'.repeat(64),
    after_sha256: recordSha,
    actor: result.actor,
    pointer: result.pointer,
    timestamp: result.updated_at,
  };

  const changelogBytes = canonicalJson(event) + '\n';

  const researchBody: Omit<ObservedResearchRecordPlan, 'digest'> = {
    schema: 'ObservedResearchRecordPlan/v1',
    binding,
    observation_digest: canonicalJsonDigest(observation),
    result_digest: result.digest,
    record_path: recordPath,
    record_pre_sha256: null,
    record_sha256: recordSha,
    changelog_path: feature.paths.changelog,
    changelog_pre_sha256: null,
    changelog_sha256: sha(changelogBytes),
    before_digest: null,
  };

  const plan: ObservedResearchRecordPlan = { ...researchBody, digest: canonicalJsonDigest(researchBody) };
  write(recordPath, recordBytes);
  write(plan.changelog_path, changelogBytes);
  write(historyPath, historyBytes);

  return {
    root,
    config,
    feature,
    binding,
    work,
    workItem,
    request,
    observation,
    withRationale,
    activationUse,
    result,
    plan,
    activationPlan,
    scopeBytes,
    acceptanceBytes,
    recordPath,
    recordBytes,
    historyPath,
    historyBytes,
    changelogPath: plan.changelog_path,
    changelogBytes,
    write,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function createHistoricalResearchFixture(overrides: HistoricalResearchFixtureOptions = {}) {
  return createHistoricalResearchFixtureInternal(overrides, 'research');
}

export function createHistoricalResearchActivationFixture(overrides: HistoricalResearchFixtureOptions = {}) {
  return createHistoricalResearchFixtureInternal(overrides, 'synthesis');
}
