import { afterAll } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import type { CoordinationLedger } from '../../src/contracts/envelopes.ts';
import type { HostStateSnapshot, WorkState } from '../../src/host-state.ts';
import type { LocalWorkAdmissionInput } from '../../src/orchestration/local-work-admission.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import type {
  SessionBridgeObservation,
  SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredTestContext } from '../configured-context.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { buildAdmittedDevelopmentPacket } from '../../src/orchestration/admitted-development-packet.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';

export const { repositoryRoot: root, config } = configuredTestContext();
const selectedProject = config.projects[0];

if (!selectedProject) throw new Error('configured packet fixture requires a selected project');

const projectId = selectedProject.project_id;
const scratchRoot = path.join(root, '.planning', 'agent-flow');

mkdirSync(scratchRoot, { recursive: true });

const fixture = mkdtempSync(path.join(scratchRoot, 'packet-adapter-'));
export const ownedResearchPaths = new Set<string>();

afterAll(() => {
  for (const file of ownedResearchPaths) rmSync(file, { force: true });

  if (!fixture.startsWith(scratchRoot + path.sep)) throw new Error('unsafe packet fixture cleanup');
  rmSync(fixture, { recursive: true, force: true });
});

export const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
let fixtureNumber = 0;

export function controlledPacketSnapshot(
  intent: WorkItemSelection['intent'] = 'task_execution',
  lifecycleRisk: WorkState['lifecycle']['risk'] = 'medium',
  configDigest: string = runtimeConfigDigest(config),
) {
  const directory = path.join(fixture, String(++fixtureNumber));
  mkdirSync(directory);
  const relative = (name: string): string => path.relative(root, path.join(directory, name)).replaceAll('\\', '/');
  const selectedKind: WorkItemSelection['kind'] = intent === 'task_execution' ? 'task' : 'story';

  const workItem = {
    schema: 'WorkItem/v1',
    id: 'packet-test-work',
    provider: 'local',
    provider_type: 'Task',
    canonical_kind: selectedKind,
    intent,
    project_id: projectId,
    title: 'Add one scoped file',
    description: 'Create the agreed scoped file and verify its acceptance.',
    risk_flags: [],
    labels: [],
  } satisfies LocalWorkAdmissionInput['workItem'];

  const selection = {
    team: 'default-development',
    kind: workItem.canonical_kind,
    intent,
    project: projectId,
    risk_flags: [],
    labels: [],
  } satisfies WorkItemSelection;

  const target = relative('new-file.ts');
  const contextPath = 'packages/agent/TESTING.md';
  const allowedPaths = [target, contextPath].sort();
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), allowedPaths);

  const scope = {
    schema: 'ImplementationScope/v1',
    scope_id: 'packet-test-scope',
    work_id: workItem.id,
    source_revision: source.digest,
    ac_ids: ['AC-1'],
    allowed_paths: allowedPaths,
    implementation_paths: [target],
    documentation_paths: [],
    changed_symbols: [],
    non_goals: [],
    acceptance_trace: ['AC-1'],
    behavior_trace: ['Create the scoped file.'],
    test_trace: ['Run the focused acceptance check.'],
    diagnostic_trace: ['Observe the file result.'],
    attribution: { thread_id: 'packet-test-thread', pointer: 'local:packet-test' },
    owner: 'packet-test-owner',
    created_at: '2026-09-25T00:00:00.000Z',
  };

  const acceptance = {
    schema: 'AcceptanceManifest/v1',
    id: 'packet-test-acceptance',
    version: 1,
    ac_ids: ['AC-1'],
    source: 'local:packet-test',
    scope: scope.scope_id,
    source_revision: source.digest,
    contracts: [
      {
        id: 'AC-1',
        definition: 'The scoped file is created.',
        sr: 'Create only the admitted file.',
        evidence: ['focused acceptance check'],
      },
    ],
  };

  const scopePath = relative('scope.json');
  const acceptancePath = relative('acceptance.json');
  writeFileSync(path.join(root, scopePath), JSON.stringify(scope));
  writeFileSync(path.join(root, acceptancePath), JSON.stringify(acceptance));
  const scopeBytes = readFileSync(path.join(root, scopePath));
  const acceptanceBytes = readFileSync(path.join(root, acceptancePath));
  const expiry = new Date(Date.now() + 60_000).toISOString();
  const workflowId = intent;

  const binding = {
    repository_id: config.repository.repository_id,
    project_ids: [projectId],
    integrations_digest: loadProjectSetContext(root, config, config.repository.repository_id, [projectId])
      .integrations_digest,
    lifecycle_work_id: workItem.id,
    provider_work_item_id: workItem.id,
    work_item_digest: canonicalJsonDigest(workItem),
    team_id: selection.team,
    workflow_id: workflowId,
    config_digest: configDigest,
    scope_id: scope.scope_id,
    scope_contract_digest: digest(scopeBytes),
    acceptance_manifest_digest: digest(acceptanceBytes),
    ac_ids: scope.ac_ids,
    implementation_paths: scope.implementation_paths,
    allowed_resources: [
      `execution:${workItem.id}`,
      ...scope.implementation_paths.map((entry) => `file:${entry}`),
    ].sort(),
    work_source_revision: source.digest,
    runtime_source_revision: 'e'.repeat(64),
    schema_digest: 'd'.repeat(64),
    runtime_code_digest: 'f'.repeat(64),
  };

  const work = {
    schema: 'WorkState/v1',
    workspace_id: 'a'.repeat(64),
    revision: 1,
    binding,
    contracts: {
      scope: { schema: 'ImplementationScope/v1', path: scopePath, sha256: digest(scopeBytes) },
      acceptance: { schema: 'AcceptanceManifest/v1', path: acceptancePath, sha256: digest(acceptanceBytes) },
      decisions: [],
    },
    lease: { ticket_id: 'packet-test-ticket', thread_id: 'packet-test-thread', generation: 1 },
    execution: {
      run_id: 'packet-test-run',
      input_digest: 'c'.repeat(64),
      phase: 'execute',
      status: 'active',
      assignment_attempts: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'EXECUTE',
      source_revision: source.digest,
      next_action: 'Build the admitted packet.',
      route: 'R2',
      risk: lifecycleRisk,
      change_kind: 'feature',
      config_binding: {
        config_digest: configDigest,
        schema_digest: 'd'.repeat(64),
        runtime_code_digest: 'e'.repeat(64),
      },
      scope: {
        scope_id: scope.scope_id,
        allowed_paths: scope.allowed_paths,
        fingerprint_paths: scope.allowed_paths,
        implementation_paths: scope.implementation_paths,
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'packet-test-epoch',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [],
    },
    artifacts: [],
  } satisfies WorkState;

  const coordinationLedger = {
    schema: 'CoordinationLedger/v1',
    workspace_id: 'a'.repeat(64),
    revision: 1,
    open_generation: 1,
    next_sequence: 2,
    claims: [
      {
        schema: 'WorkstreamClaim/v1',
        claim_id: 'packet-test-claim',
        ticket_id: 'packet-test-ticket',
        work_id: workItem.id,
        thread_id: 'packet-test-thread',
        generation: 1,
        resources: [],
        status: 'active',
        lease_expires_at: expiry,
        created_at: new Date().toISOString(),
        renewed_at: new Date().toISOString(),
      },
    ],
    tickets: [
      {
        schema: 'CoordinationTicket/v1',
        ticket_id: 'packet-test-ticket',
        repository_id: config.repository.repository_id,
        project_ids: [projectId],
        integrations_digest: 'b'.repeat(64),
        work_id: workItem.id,
        thread_id: 'packet-test-thread',
        source_revision: source.digest,
        generation: 1,
        sequence: 1,
        contour_keys: [],
        exclusive_resources: [],
        status: 'active',
        claim_ids: ['packet-test-claim'],
        expires_at: expiry,
        active_resources: [],
        blocked_resources: [],
        created_at: new Date().toISOString(),
      },
    ],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  } satisfies CoordinationLedger;

  const host = {
    work,
    ledger: coordinationLedger,
    workVersion: null,
    ledgerVersion: null,
    maintenanceGeneration: 0,
  } satisfies HostStateSnapshot;

  const workflow = config.workflows[workflowId];

  if (!workflow) throw new Error(`configured packet workflow ${workflowId} is missing`);

  const taskSynthesisStage = requiredValue(
    workflow.stages.find((stage) => stage.produces.includes('DevelopmentTaskPacket/v1')),
    `configured packet synthesis stage for ${workflowId}`,
  );

  const taskSummary = 'Baseline task synthesis summary for the admitted fixture.';

  const completed: MastraSessionLedgerState['completed'] =
    intent === 'task_execution'
      ? [
          {
            step_id: taskSynthesisStage.id,
            items: [
              {
                request: packetSessionRequest(
                  taskSynthesisStage.id,
                  workflowId,
                  source.digest,
                  binding.config_digest,
                  'd'.repeat(64),
                  selection,
                ),
                issue_id: '11111111-1111-4111-8111-111111111111',
                observation: packetObservation('11111111-1111-4111-8111-111111111111', 'd'.repeat(64), taskSummary),
              },
            ],
          },
        ]
      : [];

  const state: MastraSessionLedgerState = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: 'a'.repeat(64),
    work_id: workItem.id,
    attempt: 1,
    run_id: 'packet-test-run',
    step_id: 'develop',
    source_scope: source,
    items: [],
    completed,
  } satisfies MastraSessionLedgerState;

  const ledger = {
    version: { revision: 1, digest: canonicalJsonDigest(state) },
    state,
    resume_status: 'ready',
  } satisfies Parameters<typeof buildAdmittedDevelopmentPacket>[0]['ledger'];

  return {
    repositoryRoot: root,
    config,
    host,
    ledger,
    workItem,
    selection,
    scopeBytes,
    acceptanceBytes,
    configuredContext: null,
    target,
    allowedPaths,
  } satisfies Parameters<typeof buildAdmittedDevelopmentPacket>[0] & {
    target: string;
    allowedPaths: string[];
  };
}

export function requiredValue<T>(value: T | null | undefined, label: string): T {
  if (value === undefined || value === null) throw new Error(`packet fixture is missing ${label}`);

  return value;
}

export function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  return requiredValue(values[index], label);
}

export function packetSessionRequest(
  stageId: string,
  workflowId: WorkItemSelection['intent'],
  scopeDigest: string,
  configDigest: string,
  actionId: string,
  selection: WorkItemSelection | null = null,
  assignmentIndex: number = 0,
): SessionBridgeRequest {
  const plan = selection ? compileDevelopmentWorkflow(config, selection.team, workflowId, selection.risk_flags) : null;
  const waveIndex = plan?.waves.findIndex((wave) => wave.some((stage) => stage.id === stageId)) ?? 0;

  const action = selection
    ? requiredValue(
        sessionActionsForWave(
          config,
          selection,
          { work_id: 'packet-test-work', attempt: 1, scope_digest: scopeDigest },
          workflowId,
          waveIndex,
          [],
        ).find((candidate) => candidate.stage_id === stageId && candidate.assignment_index === assignmentIndex),
        'configured packet session action',
      )
    : null;

  return {
    schema: 'VidaSessionRequest/v1',
    run_id: 'packet-test-run',
    workflow_id: workflowId,
    wave_index: waveIndex,
    action_id: actionId,
    assignment_index: assignmentIndex,
    stage_id: stageId,
    role: action?.role ?? 'packet-fixture-agent',
    config_digest: configDigest,
    scope_digest: scopeDigest,
    bindings_manifest_ref: canonicalJsonDigest({ stageId, workflowId, scopeDigest, configDigest, actionId }),
  };
}

export function packetObservation(
  issueId: string,
  actionId: string,
  summary: string,
  evidenceRefs: readonly string[] = [],
): SessionBridgeObservation {
  return {
    schema: 'VidaSessionObservation/v1',
    issue_id: issueId,
    action_id: actionId,
    agent_id: 'packet-fixture-agent',
    tool_call_ref: `packet-fixture:${actionId}`,
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: [...evidenceRefs],
  };
}

export function packetLedgerSnapshot(
  previous: Parameters<typeof buildAdmittedDevelopmentPacket>[0]['ledger'],
  state: MastraSessionLedgerState,
  revision: number,
): Parameters<typeof buildAdmittedDevelopmentPacket>[0]['ledger'] {
  return { ...previous, version: { revision, digest: canonicalJsonDigest(state) }, state };
}

export function withObservationSummary(state: MastraSessionLedgerState, summary: string) {
  return {
    ...state,
    completed: state.completed.map((wave) => ({
      ...wave,
      items: wave.items.map((item) =>
        item.observation === null ? item : { ...item, observation: { ...item.observation, summary } },
      ),
    })),
  };
}

export const withSummary = (summary: string) => {
  const input = controlledPacketSnapshot();
  const wave = requiredAt(input.ledger.state.completed, 0, 'task synthesis wave');
  const item = requiredAt(wave.items, 0, 'task synthesis item');
  const priorObservation = requiredValue(item.observation, 'task synthesis observation');
  const observation = { ...priorObservation, summary, output_digest: canonicalJsonDigest(summary) };

  const state = {
    ...input.ledger.state,
    completed: [{ ...wave, items: [{ ...item, observation }] }],
  };

  return {
    input: { ...input, ledger: packetLedgerSnapshot(input.ledger, state, 2) },
    observation,
    item,
  };
};

export function packetWithDescription(input: ReturnType<typeof controlledPacketSnapshot>, description: string) {
  const workItem = { ...input.workItem, description };

  const hostWork = {
    ...input.host.work,
    binding: { ...input.host.work.binding, work_item_digest: canonicalJsonDigest(workItem) },
  };

  return { ...input, workItem, host: { ...input.host, work: hostWork } };
}
