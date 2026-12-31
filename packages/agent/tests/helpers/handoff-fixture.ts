import { runSessionPrincipalRetry } from './session-principal-retry-fixture.ts';
import { expect, setSystemTime } from 'bun:test';
import { rm } from 'node:fs/promises';
import { Database } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { makeFreshRepository } from './project-upgrade-fixture.ts';
import { configuredTestContext } from '../configured-context.ts';
import { expectAsyncReturned } from './expect-rejection.ts';
import {
  createInitialSourceWorkFixture,
  currentJournal,
  hostStore,
  hostLedger,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  withInitialSourceCleanup,
  type InitialWorkFixture,
} from './initial-source-work-fixture.ts';
import type {
  MastraLedgerItem,
  MastraSessionLedgerSnapshot,
  MastraSessionLedgerState,
  PersistentSessionSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  buildSessionBridgeRequest,
  sessionBridgeRunId,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../../src/orchestration/configured-context.ts';
import type { SessionAgentAction, SessionAgentOutcome } from '../../src/orchestration/session-handoff.ts';
import {
  MastraSessionLedger,
  PersistentSessionHandoffStore,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { requireHostState } from './task-source-host-fixture.ts';
import { runPreparationFixtureInProcess } from './public-prewriter-fixture.ts';
import {
  bindControlledRuntimeInitialization,
  writeControlledRuntimeInitializationReceipt,
} from './controlled-runtime-initialization-fixture.ts';

type SessionResources = { scratch?: string | undefined; retainScratch: boolean; caseDeadline?: number | undefined };

const sessionResources: SessionResources = {
  retainScratch: false,
};

const handoffContext = configuredTestContext();
const root = handoffContext.repositoryRoot;
const config = handoffContext.config;
const workspaceId = 'a'.repeat(64);
const context = { work_id: 'new-work', attempt: 1, scope_digest: 'b'.repeat(64) };
const stores: PersistentSessionHandoffStore[] = [];
const mastraLedgers: MastraSessionLedger[] = [];

function scratchPath(): string {
  if (sessionResources.scratch === undefined) throw new Error('test scratch directory is not initialized');

  return sessionResources.scratch;
}

function actionAt(snapshot: PersistentSessionSnapshot, index: number): SessionAgentAction {
  const action = snapshot.state.handoff.actions[index];

  if (!action) throw new Error(`session handoff action ${index} is missing`);

  return action;
}

function mastraItemAt(snapshot: MastraSessionLedgerSnapshot, index: number): MastraLedgerItem {
  const item = snapshot.state.items[index];

  if (!item) throw new Error(`Mastra ledger item ${index} is missing`);

  return item;
}

function requestAt(requests: readonly SessionBridgeRequest[], index: number): SessionBridgeRequest {
  const request = requests[index];

  if (!request) throw new Error(`session bridge request ${index} is missing`);

  return request;
}

function requiredMastraSnapshot(snapshot: MastraSessionLedgerSnapshot | null): MastraSessionLedgerSnapshot {
  if (snapshot === null) throw new Error('Mastra ledger snapshot is missing');

  return snapshot;
}

function requiredPersistentSnapshot(snapshot: PersistentSessionSnapshot | null): PersistentSessionSnapshot {
  if (snapshot === null) throw new Error('persistent session handoff snapshot is missing');

  return snapshot;
}

function requiredValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(label + ' is missing');

  return value;
}

type PrincipalRetryReceipt = Awaited<ReturnType<typeof runSessionPrincipalRetry>>;

export function handoffStoreWithDatabase() {
  const database = openHostStateDatabase(scratchPath(), 'host.sqlite', workspaceId);
  const instance = new PersistentSessionHandoffStore(database, workspaceId, config);
  stores.push(instance);

  return { database, instance };
}

function store(): PersistentSessionHandoffStore {
  return handoffStoreWithDatabase().instance;
}

function selection(
  kind: WorkItemSelection['kind'],
  intent: WorkItemSelection['intent'],
  selectedConfig = config,
): WorkItemSelection {
  const team = selectedConfig.teams['default-development'];

  if (!team) throw new Error('default development team is not configured');
  const project = team.allowed_projects[0];

  if (project === undefined) throw new Error('default development team has no allowed project');

  return {
    team: 'default-development',
    kind,
    intent,
    project,
    risk_flags: [],
    labels: [],
  };
}

function observed(
  snapshot: PersistentSessionSnapshot,
  action: SessionAgentAction,
  issueId: string,
  options: { readonly agentId?: string; readonly toolCallRef?: string } = {},
): SessionAgentOutcome {
  const summary = `Simulated observed result for ${action.role}`;

  return {
    action_id: action.action_id,
    handoff_digest: snapshot.state.handoff.digest,
    work_id: action.work_id,
    attempt: action.attempt,
    scope_digest: action.scope_digest,
    wave_index: action.wave_index,
    action_order: action.action_order,
    stage_id: action.stage_id,
    role: action.role,
    status: 'reported_complete',
    summary,
    session_result: {
      issue_id: issueId,
      agent_id: options.agentId ?? `simulated-agent-${action.action_id}`,
      tool_call_ref: options.toolCallRef ?? `simulated-tool-${issueId}`,
      output_digest: canonicalJsonDigest(summary),
    },
    evidence_refs: [`simulated-evidence:${issueId}`],
  };
}

function mastraLedger(workId = 'mastra-work') {
  const database = openHostStateDatabase(scratchPath(), `host-${mastraLedgers.length}.sqlite`, workspaceId);
  const host = new HostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root);
  const instance = new MastraSessionLedger(database, workspaceId, config, root, host);
  mastraLedgers.push(instance);

  return { database, instance, workId };
}

function bridgeRequest({
  actionId,
  workflowId,
  stageId,
  assignmentIndex,
  waveIndex = 0,
  runId = 'run-1',
}: {
  readonly actionId: string;
  readonly workflowId: string;
  readonly stageId: string;
  readonly assignmentIndex: number;
  readonly waveIndex?: number;
  readonly runId?: string;
}): SessionBridgeRequest {
  const workflow = config.workflows[workflowId];

  if (!workflow) throw new Error(`configured workflow ${workflowId} is missing`);
  const stage = workflow.stages.find((entry) => entry.id === stageId);

  if (!stage) throw new Error(`configured stage ${stageId} is missing from ${workflowId}`);
  const assignment = stage.assignments[assignmentIndex];

  if (!assignment) throw new Error(`configured assignment ${assignmentIndex} is missing from ${stageId}`);

  return {
    schema: 'VidaSessionRequest/v1',
    run_id: runId,
    workflow_id: workflowId,
    wave_index: waveIndex,
    action_id: actionId,
    assignment_index: assignmentIndex,
    stage_id: stageId,
    role: assignment.role,
    config_digest: runtimeConfigDigest(config),
    scope_digest: 'b'.repeat(64),
    bindings_manifest_ref: 'e'.repeat(64),
  };
}

function actualFocusedValidatorRequests(
  workId: string,
  input: {
    readonly repositoryRoot: string;
    readonly config: ReturnType<typeof loadRuntimeConfig>;
    readonly workspaceId: string;
  } = { repositoryRoot: root, config, workspaceId },
) {
  const workflowId = 'task_execution';
  const { repositoryRoot: requestRoot, config: requestConfig, workspaceId: requestWorkspaceId } = input;
  const selected = selection('task', workflowId, requestConfig);
  const requestContext = { ...context, work_id: workId };
  const compiled = compileDevelopmentWorkflow(requestConfig, selected.team, workflowId, selected.risk_flags);
  const waveIndex = compiled.waves.findIndex((wave) => wave.some((stage) => stage.id === 'validate_focused'));

  if (waveIndex < 0) throw new Error('focused validator wave is not configured');
  const actions = sessionActionsForWave(requestConfig, selected, requestContext, workflowId, waveIndex, []);
  const runId = sessionBridgeRunId(requestWorkspaceId, requestContext, workflowId);

  const requests = actions
    .filter((action) => action.stage_id === 'validate_focused')
    .map((action) =>
      buildSessionBridgeRequest({
        runId,
        workflowId,
        configDigest: runtimeConfigDigest(requestConfig),
        context: requestContext,
        waveIndex,
        action,
        configuredContext: configuredContextForStage(
          requestRoot,
          requestConfig,
          workflowId,
          action.stage_id,
          requestContext,
        ),
        priorResults: [],
      }),
    );

  return { requestContext, runId, waveIndex, requests };
}

function seedMastraLedger(database: Database, state: MastraSessionLedgerState): void {
  database.exec(
    'CREATE TABLE IF NOT EXISTS agent_host_mastra_session_ledger (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  const payload = canonicalJson(state);
  database
    .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
    .run(workspaceId, state.work_id, state.attempt, 1, payload, canonicalJsonDigest(state));
}

function mastraState(
  workId: string,
  requests: readonly SessionBridgeRequest[],
  items?: readonly MastraLedgerItem[],
  overrides: Partial<MastraSessionLedgerState> = {},
): MastraSessionLedgerState {
  const firstRequest = requests[0];

  if (firstRequest === undefined) throw new Error('Mastra ledger fixture requires at least one request');

  return {
    schema: 'MastraSessionLedger/v1',
    workspace_id: workspaceId,
    work_id: workId,
    attempt: 1,
    run_id: firstRequest.run_id,
    step_id: firstRequest.stage_id,
    items: items ?? requests.map((request) => ({ request, issue_id: null, observation: null })),
    completed: [],
    ...overrides,
  };
}

function mastraObservation(
  request: SessionBridgeRequest,
  issueId: string | null,
  toolCallRef: string,
  summary = `result-${request.assignment_index}`,
  agentId = `agent-${request.assignment_index}`,
): SessionBridgeObservation {
  if (issueId === null) throw new Error(`issue identifier is missing for ${request.action_id}`);

  return {
    schema: 'VidaSessionObservation/v1',
    action_id: request.action_id,
    issue_id: issueId,
    agent_id: agentId,
    tool_call_ref: toolCallRef,
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: [],
  };
}

async function closeSessionFixture() {
  try {
    completeOwnedCleanup([
      ...[...mastraLedgers.splice(0), ...stores.splice(0)].map((instance) => () => {
        instance.close();

        return undefined;
      }),
    ]);

    if (sessionResources.caseDeadline !== undefined && performance.now() >= sessionResources.caseDeadline) {
      sessionResources.retainScratch = true;
      throw new Error('Mastra lifecycle cleanup exhausted its monotonic case deadline');
    }

    if (sessionResources.scratch && !sessionResources.retainScratch)
      await rm(sessionResources.scratch, { recursive: true, force: true });
  } catch (error) {
    sessionResources.retainScratch = true;
    throw error;
  } finally {
    if (sessionResources.scratch && sessionResources.retainScratch)
      console.error(`Retained failed session handoff fixture root: ${sessionResources.scratch}`);
    sessionResources.scratch = undefined;
    sessionResources.retainScratch = false;
    sessionResources.caseDeadline = undefined;
  }
}

async function configuredFactoryFixture(name: string): Promise<string> {
  const repositoryRoot = await makeFreshRepository(`session-handoff-${name}-`);
  sessionResources.scratch = repositoryRoot;
  writeControlledRuntimeInitializationReceipt(repositoryRoot, loadRuntimeConfig(repositoryRoot));

  return repositoryRoot;
}

async function prepareAdmittedWriter(fixture: InitialWorkFixture) {
  const host = hostStore(fixture);
  const admitted = host.readHostStateSnapshot(fixture.identity);
  requireHostState(admitted);
  await bindControlledRuntimeInitialization(fixture.root, fixture.config, host);
  await runPreparationFixtureInProcess(
    {
      args: [],
      publicRun: () => {
        throw new Error('Writer fixture must not enter public CLI');
      },
      sync: () => currentJournal(fixture),
      repositoryRoot: fixture.root,
      workId: fixture.identity.work_id,
      attempt: 1,
      work: admitted.work,
    },
    {
      ledger: hostLedger(fixture),
      bridge: requiredValue(fixture.bridge, 'Native preparation bridge'),
      source: fixture.originalSource,
    },
  );
}

async function withAdmittedHandoffFixture(
  body: (fixture: InitialWorkFixture) => void | Promise<void>,
  options: Parameters<typeof createInitialSourceWorkFixture>[0] & { readonly holdExpiredOwnerClock?: boolean } = {},
  timeoutMs: 5_000 | 20_000 | 30_000 = 5_000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  sessionResources.caseDeadline = deadline;
  let fixture: InitialWorkFixture | undefined, ownedRoot: string | undefined;
  const { holdExpiredOwnerClock = false, ...fixtureOptions } = options;
  let clockHeld = false;
  await withInitialSourceCleanup(
    async () => {
      fixture = await expectAsyncReturned(() =>
        createInitialSourceWorkFixture({
          ...fixtureOptions,
          onRoot: (allocated) => {
            ownedRoot = allocated;
            console.info('Admitted handoff fixture root: ' + allocated);
          },
        }),
      );

      if (performance.now() >= deadline) throw new Error('Admitted handoff setup exhausted its deadline');

      if (holdExpiredOwnerClock) {
        setSystemTime(new Date(initialSourceExpiredOwnerTime(fixture)));
        clockHeld = true;
      }

      await body(fixture);
      expect(performance.now()).toBeLessThan(deadline);
    },
    async () => {
      try {
        if (fixture) await fixture.close();
      } finally {
        if (clockHeld) setSystemTime();

        if (ownedRoot) console.info('Retained admitted handoff fixture: ' + ownedRoot);
      }

      if (performance.now() >= deadline) throw new Error('Admitted handoff cleanup exhausted its deadline');
    },
    'Admitted handoff fixture',
  );
}

export {
  closeSessionFixture,
  sessionResources,
  root,
  config,
  configuredFactoryFixture,
  store,
  selection,
  context,
  observed,
  requiredPersistentSnapshot,
  actionAt,
  stores,
  scratchPath,
  actualFocusedValidatorRequests,
  mastraLedgers,
  workspaceId,
  mastraLedger,
  bridgeRequest,
  mastraObservation,
  mastraState,
  seedMastraLedger,
  requiredMastraSnapshot,
  mastraItemAt,
  requestAt,
  withAdmittedHandoffFixture,
  prepareAdmittedWriter,
  requiredValue,
  type PrincipalRetryReceipt,
};
