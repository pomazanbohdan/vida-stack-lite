import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { coordinationLedgerDigest, type CoordinationLedger } from '../../src/contracts/envelopes.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { computeEdictumWorkflowApprovalEvidenceDigest } from '../../src/governance/edictum-boundary.ts';
import {
  canonicalHostSourceWriteApproval,
  type HostStateSnapshot,
  type WorkState,
  type WorkflowAttemptApprovalRequest,
} from '../../src/host-state.ts';
import type { SourceWritePreflightInput } from '../../src/orchestration/source-preflight.ts';
import type {
  MastraLedgerItem,
  MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import type { DevelopmentTaskPacket } from '../../src/orchestration/mastra-boundary.ts';
import {
  correctiveExecutionSchema,
  lifecyclePreparationObservationSchema,
} from '../../src/orchestration/final-assurance.ts';
import { configuredTestContext } from '../configured-context.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

type MutablePreflightInput = { -readonly [K in keyof SourceWritePreflightInput]: SourceWritePreflightInput[K] };

export interface FixtureOptions {
  corrective?: boolean;
  highRisk?: boolean;
  lifecycleRisk?: 'high' | 'low' | 'medium';
  taskRiskFlags?: string[];
  includeSecurityObservation?: boolean;
  writerCanWrite?: boolean;
  reviewerConfigured?: boolean;
  reviewerLocation?: 'prewrite' | 'postwrite';
  withPreparations?: boolean;
  configuredProjectId?: string;
}

export interface PreflightFixture {
  input: MutablePreflightInput;
  writerEvidenceRef: string;
  reviewerEvidenceRef: string;
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const now = (): string => new Date().toISOString();

export function clone<T>(value: T): T {
  return structuredClone(value);
}

export function setProperty<Target extends object, Value>(target: Target, key: string, value: Value): void {
  if (!Reflect.set(target, key, value)) throw new Error(`Unable to set fixture property ${key}.`);
}

export type FixtureJsonRecord = Record<string, CanonicalJsonValue | undefined>;

function isFixtureJsonRecord<Value>(value: Value): value is Value & FixtureJsonRecord {
  return isRecord(value);
}

export function record<Value>(value: Value, label: string): FixtureJsonRecord {
  if (!isFixtureJsonRecord(value)) throw new Error(`${label} must be an object`);

  return value;
}

export function observationRecords<Value>(value: Value): FixtureJsonRecord[] {
  assert.ok(Array.isArray(value), 'preparation observations must be an array');

  return value.map((item) => record(item, 'preparation observation'));
}

export function workOf(fixtureValue: PreflightFixture): NonNullable<SourceWritePreflightInput['hostSnapshot']['work']> {
  const work = fixtureValue.input.hostSnapshot.work;
  assert.ok(work, 'fixture Host snapshot contains Work');

  return work;
}

export function fixture(options: FixtureOptions = {}): PreflightFixture {
  const {
    corrective = false,
    highRisk = false,
    lifecycleRisk: lifecycleRiskOverride,
    taskRiskFlags: taskRiskFlagsOverride,
    includeSecurityObservation = true,
    writerCanWrite = true,
    reviewerConfigured = true,
    reviewerLocation = 'prewrite',
    withPreparations = true,
    configuredProjectId = 'agent',
  } = options;

  const lifecycleRisk = lifecycleRiskOverride ?? (highRisk ? 'high' : 'low');
  const taskRiskFlags = taskRiskFlagsOverride ?? (highRisk ? ['security'] : []);
  const workspaceId = sha(Buffer.from('workspace-1'));

  const securityRequired =
    lifecycleRisk === 'high' ||
    taskRiskFlags.some((flag) => ['security', 'data_loss', 'migration', 'high'].includes(flag));

  const ids = ['AC-1'],
    allowedPaths = ['packages/agent/src'],
    implementationPaths = ['packages/agent/src/orchestration'],
    lease = { ticket_id: 'ticket-1', thread_id: 'thread-1', generation: 2 },
    configured = configuredTestContext(),
    identity = {
      repository_id: configured.context.repository_id,
      project_ids: [...configured.context.project_ids],
      integrations_digest: configured.context.integrations_digest,
      work_id: 'work-1',
    };

  const config = clone(configured.config);
  const workflowId = 'implementation_change';
  const workflow = config.workflows[workflowId];

  if (!workflow) throw new Error('Current config lacks implementation_change workflow.');
  const sourceStage = workflow.stages.find((stage) => stage.id === 'develop_change');
  const prewriterStage = workflow.stages.find((stage) => stage.id === 'review_source_prewrite');
  const postwriterStage = workflow.stages.find((stage) => stage.id === 'validate_parallel');
  const writerAssignment = sourceStage?.assignments[0];

  const reviewerAssignmentIndex = prewriterStage?.assignments.findIndex(
    (assignment) => assignment.role === 'security-prewriter',
  );

  if (
    !sourceStage ||
    !prewriterStage ||
    !postwriterStage ||
    !writerAssignment ||
    reviewerAssignmentIndex === undefined ||
    reviewerAssignmentIndex < 0
  )
    throw new Error('Current config lacks the Source writer or configured prewriter reviewer.');
  const reviewerAssignment = prewriterStage.assignments[reviewerAssignmentIndex];

  if (!reviewerAssignment) throw new Error('Current config lacks the configured prewriter assignment.');
  const teamId = 'default-development';
  const reviewerRole = reviewerLocation === 'postwrite' ? 'security-data-validator' : reviewerAssignment.role;
  const reviewerStageId = reviewerLocation === 'postwrite' ? postwriterStage.id : prewriterStage.id;

  const reviewerIndex =
    reviewerLocation === 'postwrite'
      ? postwriterStage.assignments.findIndex((assignment) => assignment.role === reviewerRole)
      : reviewerAssignmentIndex;

  if (reviewerIndex < 0) throw new Error('Current config lacks the postwrite security reviewer.');
  const profile = config.agents.profiles[writerAssignment.profile];
  const writerPolicy = profile && config.agents.tool_policies[profile.tools_policy];

  if (!profile || !writerPolicy) throw new Error('Current Source writer profile is incomplete.');

  if (!writerCanWrite) setProperty(writerPolicy, 'source_write', false);

  if (!reviewerConfigured) {
    const securityProfile = config.agents.profiles[reviewerAssignment.profile];

    if (!securityProfile) throw new Error('Current prewriter reviewer profile is unavailable.');
    setProperty(securityProfile, 'mutation_scope', 'repository_source');
  }

  const project = config.projects.find((candidate) => candidate.project_id === 'agent');

  if (!project) throw new Error(`Current config lacks project ${configuredProjectId}.`);

  if (configuredProjectId !== project.project_id) setProperty(project, 'project_id', configuredProjectId);
  const configDigest = runtimeConfigDigest(config);
  const projectId = identity.project_ids[0];

  if (!projectId) throw new Error('Current ProjectContext has no project identity.');
  const baseRunId = 'run-1';

  const correctiveExecution = corrective
    ? correctiveExecutionSchema.parse({
        schema: 'CorrectiveExecution/v1',
        base_run_id: baseRunId,
        engine_run_id: '33333333-3333-4333-8333-333333333333',
        correction_generation: 1,
        stage_ids: [sourceStage.id],
        authorization: {
          schema: 'CorrectiveAssignmentAuthorization/v1',
          path: '.agent/corrective-authority.json',
          sha256: '9'.repeat(64),
        },
      })
    : null;

  const runId = correctiveExecution?.engine_run_id ?? baseRunId;
  const writerActionId = 'e'.repeat(64);
  const reviewerActionId = 'f'.repeat(64);

  const makeJournalItem = (
    actionId: string,
    role: string,
    stageId: string,
    assignmentIndex: number,
    summary: string,
  ): MastraLedgerItem => {
    const outputDigest = canonicalJsonDigest(summary);

    const issueId =
      actionId === writerActionId ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222';

    const journalRequest: MastraLedgerItem['request'] = {
      schema: 'VidaSessionRequest/v1',
      action_id: actionId,
      run_id: runId,
      workflow_id: workflowId,
      wave_index: 1,
      bindings_manifest_ref: 'a'.repeat(64),
      config_digest: configDigest,
      scope_digest: 'source-1',
      role,
      stage_id: stageId,
      assignment_index: assignmentIndex,
    };

    if (correctiveExecution) Object.assign(journalRequest, { corrective_execution: correctiveExecution });

    return {
      request: journalRequest,
      issue_id: issueId,
      observation: {
        schema: 'VidaSessionObservation/v1',
        action_id: actionId,
        issue_id: issueId,
        agent_id: role,
        tool_call_ref: 'source-preflight-fixture',
        output_digest: outputDigest,
        summary,
        status: 'reported_complete',
        evidence_refs: [],
      },
    };
  };

  const writerItem = makeJournalItem(
    writerActionId,
    writerAssignment.role,
    sourceStage.id,
    0,
    'source preparation observed',
  );

  const reviewerItem =
    reviewerLocation === 'postwrite'
      ? makeJournalItem(reviewerActionId, reviewerRole, reviewerStageId, reviewerIndex, 'security review observed')
      : makeJournalItem(reviewerActionId, reviewerRole, reviewerStageId, reviewerIndex, 'security review observed');

  const journalItems = securityRequired && includeSecurityObservation ? [writerItem, reviewerItem] : [writerItem];

  const journalState: Omit<MastraSessionLedgerSnapshot['state'], 'completed' | 'items'> = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspaceId,
    work_id: identity.work_id,
    attempt: 1,
    run_id: runId,
    step_id: null,
  };

  if (correctiveExecution) Object.assign(journalState, { corrective_execution: correctiveExecution });

  const completedJournalState: MastraSessionLedgerSnapshot['state'] = Object.assign(journalState, {
    items: [],
    completed: journalItems.map((item) => ({ step_id: item.request.stage_id, items: [item] })),
  });

  const journal = {
    version: { revision: 1, digest: '' },
    state: completedJournalState,
    resume_status: 'ready',
  } satisfies MastraSessionLedgerSnapshot;

  setProperty(journal.version, 'digest', canonicalJsonDigest(journal.state));
  const writerObservation = writerItem.observation;
  const reviewerObservation = reviewerItem.observation;

  if (!writerObservation || !reviewerObservation) {
    throw new Error('Fixture journal items must include their observations.');
  }

  const writerEvidenceRef = `artifact://session-observation/${runId}/${writerActionId}/${writerObservation.output_digest}`;
  const reviewerEvidenceRef = `artifact://session-observation/${runId}/${reviewerActionId}/${reviewerObservation.output_digest}`;

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: 'scope-1',
    work_id: identity.work_id,
    source_revision: 'source-1',
    ac_ids: ids,
    allowed_paths: allowedPaths,
    implementation_paths: implementationPaths,
    attribution: { thread_id: lease.thread_id },
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    scope: 'scope-1',
    source_revision: 'source-1',
    ac_ids: ids,
    contracts: [{ id: 'AC-1', definition: 'A source change is authorized', sr: 'scope-1', evidence: ['test'] }],
  };

  const scopeBytes = Buffer.from(JSON.stringify(scope));
  const acceptanceBytes = Buffer.from(JSON.stringify(acceptance));

  const binding = {
    repository_id: identity.repository_id,
    project_ids: identity.project_ids,
    integrations_digest: identity.integrations_digest,
    team_id: teamId,
    provider_work_item_id: identity.work_id,
    lifecycle_work_id: identity.work_id,
    work_item_digest: canonicalJsonDigest({ schema: 'WorkItem/v1', id: identity.work_id }),
    workflow_id: workflowId,
    work_source_revision: 'source-1',
    scope_id: 'scope-1',
    scope_contract_digest: sha(scopeBytes),
    acceptance_manifest_digest: sha(acceptanceBytes),
    ac_ids: ids,
    implementation_paths: implementationPaths,
    allowed_resources: allowedPaths,
    config_digest: configDigest,
    runtime_source_revision: 'source-1',
    schema_digest: 'schema-1',
    runtime_code_digest: 'runtime-1',
  } satisfies WorkState['binding'];

  const projectContext = clone(configured.context);
  setProperty(projectContext, 'config_digest', configDigest);

  const trustedIdentity = {
    schema: 'TrustedProjectIdentity/v1',
    source: 'authenticated-context',
    principal: 'human-1',
    role: 'operator',
    tenant: identity.repository_id,
    project: projectId,
    registry_hash: projectContext.registry_hash,
  } satisfies SourceWritePreflightInput['trustedIdentity'];

  const operation: Omit<WorkflowAttemptApprovalRequest, 'schema' | 'operation_hash'> = {
    store_id: 'store-1',
    action: 'source.write',
    identity,
    config_digest: configDigest,
    workflow_id: binding.workflow_id,
    stage_id: sourceStage.id,
    assignment_id: canonicalJsonDigest({
      binding,
      run_id: runId,
      input_digest: 'd'.repeat(64),
      stage_id: sourceStage.id,
      assignment_index: 0,
    }),
    assignment_index: 0,
    request_digest: 'b'.repeat(64),
    attempt_id: '',
    lease,
  };

  setProperty(
    operation,
    'attempt_id',
    canonicalJsonDigest({
      assignment_id: operation.assignment_id,
      request_digest: operation.request_digest,
      lease,
      previous_attempt_id: null,
    }),
  );

  const request = {
    schema: 'WorkflowAttemptApprovalRequest/v1',
    ...operation,
    operation_hash: canonicalJsonDigest(operation),
  } satisfies WorkflowAttemptApprovalRequest;

  const mechanics = [
    ['source_plan', ['scope_acceptance_trace', 'verification_rollback']],
    ['platform_knowledge', ['platform_contracts', 'official_reference_lookup']],
    [
      'implementation_policy',
      [
        'root_cause_owner',
        'affected_callers',
        'existing_primitives',
        ...(securityRequired && includeSecurityObservation ? ['prewriter_security_gate'] : []),
      ],
    ],
    ['change_impact_pre', ['affected_paths', 'invalidation', 'rollback']],
    ['documentation_validation', ['current_inventory', 'current_clear']],
  ] as const;

  const preparations = withPreparations
    ? mechanics.map(([kind, names]) => {
        const observations = names.map((mechanic) => {
          const evidenceRef = mechanic === 'prewriter_security_gate' ? reviewerEvidenceRef : writerEvidenceRef;

          return { mechanic, actual: 'Observed current evidence', evidence_ref: evidenceRef };
        });

        const record = lifecyclePreparationObservationSchema.parse({
          schema: 'LifecyclePreparationObservation/v1',
          record_id: `${kind}-1`,
          kind,
          work_id: identity.work_id,
          attempt: 1,
          source_revision: 'source-1',
          scope_id: 'scope-1',
          config_digest: configDigest,
          ac_ids: ids,
          observed_at: now(),
          observer_id: 'observer-1',
          status: 'pass',
          evidence_refs: [...new Set(observations.map((item) => item.evidence_ref))],
          observations,
          gaps: [],
        });

        const bytes = Buffer.from(JSON.stringify(record));

        const reference = {
          schema: 'LifecycleArtifactReference/v1',
          kind,
          artifact_schema: 'LifecyclePreparationObservation/v1',
          record_id: record.record_id,
          path: `.agent/preparations/${kind}.json`,
          sha256: sha(bytes),
          source_revision: 'source-1',
          scope_id: 'scope-1',
          ac_ids: ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current',
        } satisfies SourceWritePreflightInput['preparations'][number]['reference'];

        return { reference, bytes } satisfies SourceWritePreflightInput['preparations'][number];
      })
    : [];

  const work = {
    schema: 'WorkState/v1',
    workspace_id: workspaceId,
    revision: 1,
    binding,
    contracts: {
      scope: { schema: 'ContractReference/v1', path: '.agent/scope.json', sha256: sha(scopeBytes) },
      acceptance: {
        schema: 'ContractReference/v1',
        path: '.agent/acceptance.json',
        sha256: sha(acceptanceBytes),
      },
      decisions: [],
    },
    lease,
    execution: {
      run_id: baseRunId,
      input_digest: 'd'.repeat(64),
      phase: 'execute',
      status: 'active',
      assignment_attempts: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'EXECUTE',
      source_revision: 'source-1',
      next_action: 'source.write',
      route: 'R1',
      risk: lifecycleRisk,
      change_kind: 'fix',
      config_binding: { config_digest: configDigest, schema_digest: 'schema-1', runtime_code_digest: 'runtime-1' },
      scope: {
        scope_id: 'scope-1',
        allowed_paths: allowedPaths,
        fingerprint_paths: allowedPaths,
        implementation_paths: implementationPaths,
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'epoch-1',
        review_generation: 0,
        correction_count: corrective ? 1 : 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: preparations.map((item) => item.reference),
    },
    artifacts: [],
  } satisfies WorkState;

  const ledger = {
    schema: 'CoordinationLedger/v1',
    workspace_id: work.workspace_id,
    revision: 1,
    open_generation: 1,
    next_sequence: 1,
    tickets: [],
    claims: [],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  } satisfies CoordinationLedger;

  const hostSnapshot = {
    work,
    ledger,
    workVersion: { revision: work.revision, digest: canonicalJsonDigest(work) },
    ledgerVersion: { revision: ledger.revision, digest: coordinationLedgerDigest(ledger) },
    maintenanceGeneration: 0,
  } satisfies HostStateSnapshot;

  const unsignedPacket: Omit<DevelopmentTaskPacket, 'digest'> = {
    schema: 'DevelopmentTaskPacket/v1',
    packet_id: 'packet-1',
    work_item_id: identity.work_id,
    team_id: teamId,
    workflow_id: binding.workflow_id,
    work_item: {
      kind: 'task',
      intent: 'bug_fix',
      project: projectId,
      risk_flags: taskRiskFlags,
      labels: [],
    },
    attempt: 1,
    risk_flags: taskRiskFlags,
    objective: 'Implement source change',
    acceptance: ['AC-1: A source change is authorized'],
    in_scope: implementationPaths,
    out_of_scope: [],
    owned_paths: corrective ? implementationPaths : allowedPaths,
    affected_symbols: [],
    skill_refs: [],
    documentation_refs: [],
    code_evidence_refs: [],
    research_artifact_refs: [],
    diagnostics: [],
    failed_approaches: [],
    prohibited_patterns: [],
    implementation_constraints: [],
    security_constraints: [],
    expected_tests: [],
    delivery_conditions: [],
    source_revision: 'source-1',
    lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
  };

  const taskPacket = { ...unsignedPacket, digest: canonicalJsonDigest(unsignedPacket) } satisfies DevelopmentTaskPacket;

  const authorization = {
    decision: 'allow',
    diagnostics: [],
    receipt: {
      schema: 'AuthorizationReceipt/v1',
      source: 'cedar',
      decision: 'allow',
      decision_id: 'cedar-1',
      principal: trustedIdentity.principal,
      role: trustedIdentity.role,
      action: 'write',
      tenant: trustedIdentity.tenant,
      project: trustedIdentity.project,
      resourceTenant: trustedIdentity.tenant,
      resourceProject: trustedIdentity.project,
      registry_hash: trustedIdentity.registry_hash,
      operation_hash: request.operation_hash,
      issued_at: now(),
    },
  } satisfies SourceWritePreflightInput['authorization'];

  const hostApprovalPrincipal = 'trusted-host-local-source-write';

  const approvalFields = {
    schema: 'EdictumWorkflowApproval/v1',
    stage_id: request.stage_id,
    approval_id: 'approval-1',
    approver: hostApprovalPrincipal,
    operation_hash: request.operation_hash,
    tenant: trustedIdentity.tenant,
    project: trustedIdentity.project,
    approved_at: new Date(Date.now() - 1000).toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  } satisfies Parameters<typeof computeEdictumWorkflowApprovalEvidenceDigest>[0];

  const hostApprovalReceipt = {
    ...approvalFields,
    evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(approvalFields),
  };

  const hostApproval = canonicalHostSourceWriteApproval(request, hostApprovalPrincipal, hostApprovalReceipt);

  const edictumOperation = {
    operation_hash: request.operation_hash,
    tenant: trustedIdentity.tenant,
    project: trustedIdentity.project,
  };

  const edictumEvaluation = {
    action: 'pending_approval',
    reason: 'configured workflow requires host-local approval',
    stageId: 'governed-write-approval',
    records: [],
    audit: null,
    events: [],
  } satisfies SourceWritePreflightInput['edictumEvaluation'];

  return {
    input: {
      hostSnapshot,
      journal,
      request,
      config,
      projectContext,
      trustedIdentity,
      authorization,
      edictumOperation,
      edictumEvaluation,
      hostApprovalPrincipal,
      hostApproval,
      taskPacket,
      scopeBytes,
      acceptanceBytes,
      preparations,
    },
    writerEvidenceRef,
    reviewerEvidenceRef,
  };
}

export function replacePreparationRecord(
  fixtureValue: PreflightFixture,
  kind: string,
  change: (record: FixtureJsonRecord) => void,
) {
  const entry = fixtureValue.input.preparations.find((item) => item.reference.kind === kind);
  assert.ok(entry, `preparation record ${kind} exists`);

  if (!entry) throw new Error(`preparation record ${kind} is missing`);
  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry.bytes));
  assert.ok(isRecord(parsed));
  const preparation = record(parsed, `preparation record ${kind}`);
  change(preparation);
  const serialized = JSON.stringify(preparation);

  if (serialized === undefined) throw new Error(`Unable to serialize preparation record ${kind}.`);
  const nextBytes = Buffer.from(serialized);
  const nextReference = { ...entry.reference, sha256: sha(nextBytes) };
  setProperty(entry, 'bytes', nextBytes);
  setProperty(entry, 'reference', nextReference);
  const work = workOf(fixtureValue);
  setProperty(
    work.lifecycle,
    'references',
    work.lifecycle.references.map((reference) => (reference.kind === kind ? entry.reference : reference)),
  );
  const workVersion = fixtureValue.input.hostSnapshot.workVersion;
  assert.ok(workVersion, 'fixture Host snapshot contains the Work version');
  setProperty(fixtureValue.input.hostSnapshot, 'workVersion', {
    ...workVersion,
    digest: canonicalJsonDigest(work),
  });

  return entry;
}

export function assertNoAttemptMarker(fixtureValue: PreflightFixture): void {
  assert.equal(workOf(fixtureValue).execution.assignment_attempts.length, 0);
}

export function correctivePlanningFixture(): PreflightFixture {
  const value = fixture({ corrective: true, highRisk: true });
  const planning = clone(value.input.journal.state);
  const engineRunId = planning.run_id;
  setProperty(planning, 'run_id', workOf(value).execution.run_id);
  Reflect.deleteProperty(planning, 'corrective_execution');

  for (const wave of planning.completed) {
    for (const item of wave.items) {
      setProperty(item.request, 'run_id', planning.run_id);
      Reflect.deleteProperty(item.request, 'corrective_execution');
    }
  }

  setProperty(value.input, 'planningJournal', planning);
  setProperty(value.input.journal.state, 'completed', []);
  setProperty(value.input.journal.version, 'digest', canonicalJsonDigest(value.input.journal.state));

  for (const preparation of value.input.preparations) {
    replacePreparationRecord(value, preparation.reference.kind, (record) => {
      const bytes = JSON.stringify(record).replaceAll(
        `artifact://session-observation/${engineRunId}/`,
        `artifact://session-observation/${planning.run_id}/`,
      );

      const updated = lifecyclePreparationObservationSchema.parse(JSON.parse(bytes));
      setProperty(record, 'evidence_refs', updated.evidence_refs);
      setProperty(record, 'observations', updated.observations);
    });
  }

  return value;
}
