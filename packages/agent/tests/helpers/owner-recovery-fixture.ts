import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, type WorkIdentity } from '../../src/host-state.ts';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeObservation,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  MastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import {
  prepareSessionWorkflowHandoffFromConfig,
  type SessionAgentAction,
} from '../../src/orchestration/session-handoff.ts';
import type { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import {
  clone,
  firstJournalItem,
  firstOf,
  presentSnapshot,
  requiredValue,
  type HostSnapshot,
  type HostStateWrite,
  type PresentHostSnapshot,
  type TestJournal,
} from './host-state-test-shared.ts';

export interface OwnerRecoveryContext {
  readonly store: HostStateStore;
  readonly identity: WorkIdentity;
  readonly root: string;
  readonly database: Database;
  readonly workspace: string;
}

export function quiescentJournal(ctx: OwnerRecoveryContext, workId = 'work', runId = 'run-work'): TestJournal {
  const { workspace } = ctx;

  const journal: TestJournal = {
    version: { revision: 1, digest: '9'.repeat(64) },
    resume_status: 'complete',
    state: {
      schema: 'MastraSessionLedger/v1',
      workspace_id: workspace,
      work_id: workId,
      attempt: 1,
      run_id: runId,
      source_scope: null,
      step_id: null,
      items: [],
      completed: [],
    },
  };

  persistJournalFixture(ctx, journal);

  return journal;
}

export function persistJournalFixture(ctx: OwnerRecoveryContext, journal: TestJournal): void {
  const { database, workspace } = ctx;
  journal.version.digest = canonicalJsonDigest(journal.state);
  database.exec(
    'CREATE TABLE IF NOT EXISTS agent_host_mastra_session_ledger (workspace_id TEXT NOT NULL,work_id TEXT NOT NULL,attempt INTEGER NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(workspace_id,work_id,attempt))',
  );
  database
    .query<never, SQLQueryBindings[]>(
      'INSERT INTO agent_host_mastra_session_ledger VALUES (?,?,?,?,?,?) ON CONFLICT(workspace_id,work_id,attempt) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,digest=excluded.digest',
    )
    .run(
      workspace,
      journal.state.work_id,
      journal.state.attempt,
      journal.version.revision,
      canonicalJson(journal.state),
      journal.version.digest,
    );
}

export function issuedCurrentWorkflowJournal(ctx: OwnerRecoveryContext, workId = 'work', runId = 'run-work') {
  const { database, identity, root, store, workspace } = ctx;
  const config = loadRuntimeConfig(root);
  const host = presentSnapshot(store.readHostStateSnapshot({ ...identity, work_id: workId }));
  const context = { work_id: workId, attempt: 1, scope_digest: host.work.binding.work_source_revision };

  const selection = {
    team: 'default-development',
    kind: 'bug',
    intent: 'bug_fix',
    project: firstOf(identity.project_ids, 'journal fixture project'),
    risk_flags: [],
    labels: [],
  } as const;

  const handoff = prepareSessionWorkflowHandoffFromConfig(config, selection, context);

  if (host.work.binding.workflow_id !== handoff.workflow_id)
    throw new Error('typed session fixture workflow differs from Host binding');

  const requests = handoff.actions.map((action) =>
    buildSessionBridgeRequest({
      runId,
      workflowId: handoff.workflow_id,
      configDigest: host.work.binding.config_digest,
      context,
      waveIndex: 0,
      action,
      configuredContext: null,
      priorResults: [],
    }),
  );

  const ledger = new MastraSessionLedger(database, workspace, config, root, store);
  const prepared = ledger.sync(workId, context.attempt, runId, handoff.actions[0]!.stage_id, requests);

  return { ledger, journal: ledger.issueWave(workId, context.attempt, prepared.version) };
}

export function fixtureSourceScope(
  ctx: OwnerRecoveryContext,
): NonNullable<MastraSessionLedgerSnapshot['state']['source_scope']> {
  const { root } = ctx;
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src/task.ts'), 'typed host fixture source\n');

  return snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']);
}

/** A trusted legacy caller supplies a complete typed observation without claiming current research activation. */
export function completedCurrentWorkflowJournal(
  ctx: OwnerRecoveryContext,
  sourceScope = fixtureSourceScope(ctx),
  workId = 'work',
  runId = 'run-work',
): TestJournal {
  const { identity, root, store, workspace } = ctx;
  const config = loadRuntimeConfig(root);
  const host = presentSnapshot(store.readHostStateSnapshot({ ...identity, work_id: workId }));
  const context = { work_id: workId, attempt: 1, scope_digest: sourceScope.digest };

  const handoff = prepareSessionWorkflowHandoffFromConfig(
    config,
    {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: firstOf(identity.project_ids, 'completed journal fixture project'),
      risk_flags: [],
      labels: [],
    },
    context,
  );

  const action = requiredValue(handoff.actions[0], 'completed journal workflow action');

  if (host.work.binding.workflow_id !== handoff.workflow_id)
    throw new Error('completed session fixture workflow differs from Host binding');

  const request = buildSessionBridgeRequest({
    runId,
    workflowId: handoff.workflow_id,
    configDigest: host.work.binding.config_digest,
    context,
    waveIndex: action.wave_index,
    action,
    configuredContext: null,
    priorResults: [],
  });

  const issueId = randomUUID();
  const summary = 'Observed completed legacy readonly fixture result.';

  const observation = parseSessionBridgeObservation({
    schema: 'VidaSessionObservation/v1',
    action_id: request.action_id,
    issue_id: issueId,
    agent_id: 'fixture-agent',
    tool_call_ref: 'local:fixture/readonly-completion',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: ['local://fixture/readonly-completion'],
  });

  const journal: TestJournal = {
    version: { revision: 1, digest: '0'.repeat(64) },
    resume_status: 'complete',
    state: {
      schema: 'MastraSessionLedger/v1',
      workspace_id: workspace,
      work_id: workId,
      attempt: 1,
      run_id: runId,
      source_scope: { ...sourceScope, entries: sourceScope.entries.map((entry) => ({ ...entry })) },
      step_id: action.stage_id,
      items: [{ request, issue_id: issueId, observation }],
      completed: [],
    },
  };

  persistJournalFixture(ctx, journal);

  return journal;
}

/** A completed predecessor and an unissued current action preserve recovery's retained-work contract. */
export function completedRecoveryJournal(
  ctx: OwnerRecoveryContext,
  workId: string,
  runId: string,
  sourceScope: NonNullable<MastraSessionLedgerSnapshot['state']['source_scope']>,
): TestJournal {
  const { identity, root, store } = ctx;
  const journal = completedCurrentWorkflowJournal(ctx, sourceScope, workId, runId);
  const completed = clone(firstJournalItem(journal));
  const config = loadRuntimeConfig(root);
  const context = { work_id: workId, attempt: 1, scope_digest: sourceScope.digest };

  const handoff = prepareSessionWorkflowHandoffFromConfig(
    config,
    {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: firstOf(identity.project_ids, 'recovery journal fixture project'),
      risk_flags: [],
      labels: [],
    },
    context,
  );

  const predecessorAction = requiredValue(handoff.actions[0], 'recovery journal predecessor action');

  const nextAction: SessionAgentAction = {
    ...predecessorAction,
    action_id: canonicalJsonDigest({ workId, runId, stage: 'synthesize_task' }),
    wave_index: predecessorAction.wave_index + 1,
    action_order: 0,
    assignment_index: 0,
    stage_id: 'synthesize_task',
    stage_kind: 'synthesize',
    stage_mode: 'single',
    required_after: [predecessorAction.stage_id],
    role: 'research-synthesizer',
    resolved_profile: { ...predecessorAction.resolved_profile, profile_id: 'researcher' },
    role_description: 'Synthesize the completed research result.',
    consumes: ['ResearchResult/v1'],
    produces: ['ResearchSynthesis/v1', 'DevelopmentTaskPacket/v1'],
    prior_outcomes: [],
  };

  const host = presentSnapshot(store.readHostStateSnapshot({ ...identity, work_id: workId }));

  const request = buildSessionBridgeRequest({
    runId,
    workflowId: handoff.workflow_id,
    configDigest: host.work.binding.config_digest,
    context,
    waveIndex: nextAction.wave_index,
    action: nextAction,
    configuredContext: null,
    priorResults: [requiredValue(completed.observation, 'completed recovery observation')],
  });

  journal.state.completed = [{ step_id: completed.request.stage_id, items: [completed] }];
  journal.state.items = [{ request, issue_id: null, observation: null }];
  journal.state.step_id = nextAction.stage_id;
  journal.resume_status = 'ready';
  journal.version.revision++;
  journal.version.digest = canonicalJsonDigest(journal.state);
  persistJournalFixture(ctx, journal);

  return journal;
}

export function ownerRecoveryPreviewJournal(ctx: OwnerRecoveryContext): TestJournal {
  const journal = clone(quiescentJournal(ctx));
  journal.resume_status = 'ready';
  journal.state.step_id = 'wave-0';
  journal.state.source_scope = { schema: 'ScopedSourceSnapshot/v1', entries: [], digest: 'source' };
  journal.state.items = [
    {
      issue_id: null,
      observation: null,
      request: {
        schema: 'VidaSessionRequest/v1',
        action_id: 'preview-action',
        assignment_index: 0,
        bindings_manifest_ref: '8'.repeat(64),
        config_digest: 'e'.repeat(64),
        role: 'diagnostics-researcher',
        run_id: 'run-work',
        scope_digest: 'source',
        stage_id: 'research_bug',
        wave_index: 0,
        workflow_id: 'bug_fix',
      },
    },
  ];

  return journal;
}

class PreviewHostStateStore extends HostStateStore {
  readonly #snapshot: HostSnapshot;

  constructor(snapshot: HostSnapshot, database: Database, workspace: string) {
    super(database, workspace);
    this.#snapshot = snapshot;
  }

  override readHostStateSnapshot(_workIdentity: WorkIdentity): HostSnapshot {
    return this.#snapshot;
  }

  override compareAndSwapHostState(_request: HostStateWrite): HostSnapshot {
    throw new Error('unexpected write');
  }
}

export function previewHostStateStore(ctx: OwnerRecoveryContext, snapshot: HostSnapshot): PreviewHostStateStore {
  return new PreviewHostStateStore(snapshot, ctx.database, ctx.workspace);
}

export function ownerRecoveryPreviewRequest(
  ctx: OwnerRecoveryContext,
  initial: PresentHostSnapshot,
  journal?: TestJournal,
): Parameters<typeof suspendLocalWork>[0] {
  const { identity, root, store } = ctx;

  if (journal === undefined) {
    journal = ownerRecoveryPreviewJournal(ctx);
    persistJournalFixture(ctx, journal);
  }

  const request: Parameters<typeof suspendLocalWork>[0] = {
    store,
    identity: { ...identity },
    journal,
    expectedWork: initial.workVersion,
    expectedLedger: initial.ledgerVersion,
    nativeSessionHandle: 'thread',
    userRequestPointer: 'user:nonapplied-owner-recovery-preview',
    requestIntent: 'next_work',
    documentationContext: {
      repository_root: root,
      repository_id: identity.repository_id,
      project_id: 'project',
      work_id: 'work',
    },
  };

  return request;
}

export function ownerRecoveryPreviewExpired(callback: () => void): void {
  const originalNow = Date.now;
  Date.now = () => originalNow() + 7200_000;

  try {
    callback();
  } finally {
    Date.now = originalNow;
  }
}
