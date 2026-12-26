import path from 'node:path';
import { timestamp, json, sha, sealed, databases, fixture } from './repair-cli-behavior-fixture.ts';
import { firstItem } from './repair-cli-behavior-plans.ts';
import {
  activation,
  research,
  writeResearch,
  synthesis,
  asCanonicalJsonValue,
  insert,
} from './repair-cli-behavior-research.ts';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import {
  validateResearchSynthesis,
  type ActivationUse,
  type ObservedActivationUseWritePlan,
  type ObservedResearchRecordPlan,
} from '../../src/research-decision.ts';
import {
  HostStateStore,
  openHostStateDatabase,
  type WorkArtifactReference,
  type WorkState,
} from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { validateCoordinationLedgerV1, type CoordinationLedger } from '../../src/contracts/envelopes.ts';
import {
  observationSchema,
  requestSchema,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  type MastraLedgerItem,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.ts';

export function persisted(
  context: ReturnType<typeof fixture>,
  results: ReturnType<typeof research>[],
  record: ReturnType<typeof synthesis> | null,
  normalized = true,
  projectIds: readonly string[] = ['agent'],
) {
  const database = openHostStateDatabase(
    context.root,
    sessionHandoffDatabaseRelativePath(context.config),
    context.workspace,
  );

  databases.push(database);
  new HostStateStore(database, context.workspace);
  database.exec(
    'CREATE TABLE IF NOT EXISTS agent_host_mastra_session_ledger (workspace_id TEXT, work_id TEXT, attempt INTEGER, revision INTEGER, payload TEXT, digest TEXT, PRIMARY KEY(workspace_id,work_id,attempt))',
  );

  const project = loadProjectSetContext(
    context.root,
    context.config,
    context.config.repository.repository_id,
    projectIds,
  );

  const binding = {
    repository_id: project.repository_id,
    project_ids: [...projectIds],
    integrations_digest: project.integrations_digest,
    lifecycle_work_id: 'work-repair',
    work_source_revision: context.source.digest,
    scope_id: 'scope-repair',
    ac_ids: ['AC-1'],
    config_digest: runtimeConfigDigest(context.config),
    team_id: 'default-development',
    workflow_id: 'implementation_change',
    provider_work_item_id: 'work-repair',
    work_item_digest: '1'.repeat(64),
    scope_contract_digest: '2'.repeat(64),
    acceptance_manifest_digest: '3'.repeat(64),
    implementation_paths: ['packages/agent/TESTING.md'],
    allowed_resources: ['file:packages/agent/TESTING.md'],
    runtime_source_revision: 'test-setup',
    schema_digest: '4'.repeat(64),
    runtime_code_digest: '5'.repeat(64),
  } satisfies WorkState['binding'];

  const identityKey = JSON.stringify([
    binding.repository_id,
    projectIds,
    binding.integrations_digest,
    binding.lifecycle_work_id,
  ]);

  const pathToRecord = `${context.records}/synthesis-test.synthesis.json`;

  if (record) validateResearchSynthesis(asCanonicalJsonValue(record));

  const observationSummary = record
    ? JSON.stringify(record)
    : JSON.stringify({ schema: 'VidaSynthesisObservationOutput/v1' });

  const observation = observationSchema.parse({
    schema: 'VidaSessionObservation/v1',
    action_id: 'e'.repeat(64),
    issue_id: randomUUID(),
    agent_id: 'test-setup',
    tool_call_ref: 'TEST-SETUP',
    status: 'reported_complete',
    summary: observationSummary,
    output_digest: canonicalJsonDigest(observationSummary),
    evidence_refs: ['shared'],
  });

  const workflowId = 'implementation_change';
  const workflow = context.config.workflows[workflowId];

  if (!workflow) throw new Error('synthesis fixture workflow is missing');
  const stage = workflow.stages.find((entry) => entry.kind === 'synthesize');

  if (!stage) throw new Error('synthesis fixture stage is missing');
  const synthesisAssignment = firstItem(stage.assignments, 'synthesis assignments');

  type RepairableLedgerItem = {
    request: SessionBridgeRequest;
    issue_id: string;
    observation: SessionBridgeObservation;
    research_activation?: NonNullable<MastraLedgerItem['research_activation']>;
    research_normalization?: NonNullable<MastraLedgerItem['research_normalization']>;
  };

  const item: RepairableLedgerItem = {
    request: requestSchema.parse({
      schema: 'VidaSessionRequest/v1',
      action_id: observation.action_id,
      workflow_id: workflowId,
      stage_id: stage.id,
      wave_index: 0,
      assignment_index: 0,
      role: synthesisAssignment.role,
      run_id: 'run-repair',
      config_digest: binding.config_digest,
      scope_digest: context.source.digest,
      bindings_manifest_ref: '7'.repeat(64),
    }),
    issue_id: observation.issue_id,
    observation,
  };

  const artifacts: WorkArtifactReference[] = [];

  const work: WorkState = {
    schema: 'WorkState/v1',
    workspace_id: context.workspace,
    revision: 1,
    binding,
    lease: null,
    contracts: {
      scope: { schema: 'ImplementationScope/v1', path: '.agent/scope.json', sha256: binding.scope_contract_digest },
      acceptance: {
        schema: 'AcceptanceManifest/v1',
        path: '.agent/acceptance.json',
        sha256: binding.acceptance_manifest_digest,
      },
      decisions: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      phase: 'INTAKE',
      revision: 1,
      source_revision: binding.work_source_revision,
      next_action: 'Test scoped repair',
      route: 'R3',
      risk: 'medium',
      change_kind: 'migration',
      config_binding: {
        config_digest: binding.config_digest,
        schema_digest: binding.schema_digest,
        runtime_code_digest: binding.runtime_code_digest,
      },
      scope: {
        scope_id: binding.scope_id,
        allowed_paths: binding.implementation_paths,
        fingerprint_paths: binding.implementation_paths,
        implementation_paths: binding.implementation_paths,
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'epoch-test',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [],
    },
    execution: {
      run_id: 'run-repair',
      input_digest: '6'.repeat(64),
      phase: 'implementation',
      status: 'suspended',
      assignment_attempts: [],
    },
    artifacts,
  };

  const completed: MastraSessionLedgerState['completed'][number][] = [];

  const state: MastraSessionLedgerState = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: context.workspace,
    work_id: 'work-repair',
    attempt: 1,
    run_id: 'run-repair',
    step_id: 'step-synthesis',
    source_scope: context.source,
    items: [item],
    completed,
  };

  const observedBinding = (actionId: string, issueId: string) => ({
    work_id: state.work_id,
    attempt: state.attempt,
    run_id: state.run_id,
    action_id: actionId,
    issue_id: issueId,
    scope_id: binding.scope_id,
    scope_digest: context.source.digest,
    source_revision: binding.work_source_revision,
    source_scope_digest: context.source.digest,
    config_digest: binding.config_digest,
    maintenance_generation: 0,
    lease_ticket_id: 'ticket-test',
    lease_thread_id: 'thread-test',
    lease_generation: 1,
  });

  const activated = (request: {
    action_id: string;
    issue_id: string;
  }): NonNullable<typeof item.research_activation> => {
    const use = sealed({
      schema: 'InstructionActivationUse/v1',
      ...activation,
      work_item_id: state.work_id,
      source_revision: binding.work_source_revision,
      scope_id: binding.scope_id,
      cache_status: 'cold',
      actor: 'test-setup',
      pointer: 'TEST-SETUP',
      timestamp,
    } satisfies Omit<ActivationUse, 'digest'>);

    const plan = sealed({
      schema: 'ObservedActivationUseWritePlan/v1',
      binding: observedBinding(request.action_id, request.issue_id),
      use_digest: use.digest,
      history_path: '.agent/work/work-repair/instruction-activation-history.jsonl',
      history_pre_sha256: null,
      history_sha256: sha(canonicalJson(use) + '\n'),
    } satisfies Omit<ObservedActivationUseWritePlan, 'digest'>);

    return {
      use,
      plan,
    };
  };

  item.research_activation = activated({ action_id: item.request.action_id, issue_id: item.issue_id });

  const normalizedPlan = (
    recordPath: string,
    recordSha: string,
    result: ReturnType<typeof research> | ReturnType<typeof synthesis>,
    observed: { action_id: string; issue_id: string },
  ): ObservedResearchRecordPlan => {
    const plan: Omit<ObservedResearchRecordPlan, 'digest'> = {
      schema:
        result.schema === 'ResearchResult/v1' ? 'ObservedResearchRecordPlan/v1' : 'ObservedSynthesisRecordPlan/v1',
      binding: observedBinding(observed.action_id, observed.issue_id),
      observation_digest: canonicalJsonDigest(observed),
      result_digest: result.digest,
      record_path: recordPath,
      record_pre_sha256: null,
      record_sha256: recordSha,
      changelog_path: context.changelog,
      changelog_pre_sha256: null,
      changelog_sha256: sha('\n'),
      before_digest: null,
    };

    return sealed(plan);
  };

  const releasedTicketId = 'ticket-test-released';
  const releasedClaimId = 'claim-test-released';
  const releasedResources = ['execution:work-repair'];

  const coordinationLedger: CoordinationLedger = {
    schema: 'CoordinationLedger/v1',
    workspace_id: context.workspace,
    revision: normalized ? 1 : 2,
    open_generation: 1,
    next_sequence: normalized ? 1 : 2,
    tickets: normalized
      ? []
      : [
          {
            schema: 'CoordinationTicket/v1',
            ticket_id: releasedTicketId,
            repository_id: binding.repository_id,
            project_ids: binding.project_ids,
            integrations_digest: binding.integrations_digest,
            work_id: binding.lifecycle_work_id,
            thread_id: 'thread-test',
            source_revision: binding.work_source_revision,
            generation: 1,
            sequence: 1,
            contour_keys: releasedResources,
            exclusive_resources: releasedResources,
            status: 'released',
            claim_ids: [releasedClaimId],
            expires_at: null,
            active_resources: [],
            blocked_resources: [],
            created_at: timestamp,
          },
        ],
    claims: normalized
      ? []
      : [
          {
            schema: 'WorkstreamClaim/v1',
            claim_id: releasedClaimId,
            ticket_id: releasedTicketId,
            work_id: binding.lifecycle_work_id,
            thread_id: 'thread-test',
            generation: 1,
            resources: releasedResources,
            lease_expires_at: timestamp,
            status: 'released',
            created_at: timestamp,
            renewed_at: timestamp,
          },
        ],
    operations: normalized
      ? []
      : [
          {
            schema: 'CoordinationOperation/v1',
            operation_id: 'operation-test-released',
            kind: 'release',
            ticket_id: releasedTicketId,
            work_id: binding.lifecycle_work_id,
            thread_id: 'thread-test',
            source_revision: binding.work_source_revision,
            resources: releasedResources,
            from_ledger_revision: 1,
            to_ledger_revision: 2,
            decided_by: 'thread-test',
            decision_pointer: 'TEST-SETUP-release',
            created_at: timestamp,
          },
        ],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    retirements: [],
  };

  const checkedCoordinationLedger = validateCoordinationLedgerV1(coordinationLedger);

  if (!checkedCoordinationLedger.ok) throw new Error('repair fixture CoordinationLedger is invalid');
  writeResearch(context, results);

  if (record && normalized) {
    writeFileSync(path.join(context.root, pathToRecord), json(record));
    const recordSha = sha(json(record));
    item.research_normalization = normalizedPlan(pathToRecord, recordSha, record, observation);
    artifacts.push({
      schema: 'ResearchSynthesis/v1',
      artifact_id: record.bundle_id,
      stage_id: stage.id,
      path: pathToRecord,
      sha256: recordSha,
      source_revision: binding.work_source_revision,
      scope_id: binding.scope_id,
      ac_ids: binding.ac_ids,
    });
  }

  const researchStage = workflow.stages.find((entry) => entry.produces.includes('ResearchResult/v1'));

  if (!researchStage) throw new Error('research fixture stage is missing');
  const researchAssignment = firstItem(researchStage.assignments, 'research assignments');
  completed.push({
    step_id: researchStage.id,
    items: results.map((result, index) => {
      const recordPath = `${context.records}/${result.result_id}.research.json`;
      const recordSha = sha(json(result));
      const researchSummary = 'Completed research fixture observation.';

      const researchObservation = observationSchema.parse({
        schema: 'VidaSessionObservation/v1',
        action_id: String(index + 1).repeat(64),
        issue_id: randomUUID(),
        agent_id: 'test-setup',
        tool_call_ref: `TEST-SETUP-research-${index}`,
        status: 'reported_complete',
        summary: researchSummary,
        output_digest: canonicalJsonDigest(researchSummary),
        evidence_refs: ['shared'],
      });

      artifacts.push({
        schema: 'ResearchResult/v1',
        artifact_id: result.result_id,
        stage_id: researchStage.id,
        path: recordPath,
        sha256: recordSha,
        source_revision: binding.work_source_revision,
        scope_id: binding.scope_id,
        ac_ids: binding.ac_ids,
      });

      return {
        request: requestSchema.parse({
          schema: 'VidaSessionRequest/v1',
          action_id: researchObservation.action_id,
          run_id: state.run_id,
          workflow_id: workflowId,
          stage_id: researchStage.id,
          wave_index: 0,
          assignment_index: index,
          role: researchAssignment.role,
          scope_digest: context.source.digest,
          config_digest: binding.config_digest,
          bindings_manifest_ref: '7'.repeat(64),
        }),
        issue_id: researchObservation.issue_id,
        observation: researchObservation,
        research_activation: activated(researchObservation),
        research_normalization: normalizedPlan(recordPath, recordSha, result, researchObservation),
      };
    }),
  });
  const ledger: CoordinationLedger = coordinationLedger;

  const writeRows = () => {
    database.exec('DELETE FROM agent_host_state; DELETE FROM agent_host_mastra_session_ledger');

    const rows: readonly [string, string, number, unknown][] = [
      ['work', identityKey, work.revision, work],
      ['ledger', 'shared', ledger.revision, ledger],
    ];

    for (const [kind, id, revision, value] of rows)
      insert(
        database,
        'agent_host_state',
        ['workspace_id', 'kind', 'id', 'revision', 'payload', 'digest'],
        [context.workspace, kind, id, revision, canonicalJson(value), canonicalJsonDigest(value)],
      );
    insert(
      database,
      'agent_host_mastra_session_ledger',
      ['workspace_id', 'work_id', 'attempt', 'revision', 'payload', 'digest'],
      [context.workspace, 'work-repair', 1, 1, canonicalJson(state), canonicalJsonDigest(state)],
    );
  };

  writeRows();
  closeWorkspaceDatabaseWithAdmission(database);

  return { item, work, state, ledger, identityKey, pathToRecord };
}
