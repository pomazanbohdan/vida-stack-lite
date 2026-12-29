import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { RetainedSessionEngineWorkEvidence } from '../../src/orchestration/session-engine-snapshot.ts';
import { parseMastraSessionLedgerState } from '../../src/orchestration/mastra-session-ledger-codec.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  buildSessionBridgeRequest,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import { createSessionActionProjector } from '../../src/orchestration/session-handoff.ts';
import type { CorrectiveExecution } from '../../src/orchestration/corrective-execution-contract.ts';

type MutableScopeFixture = {
  schema: 'ScopedSourceSnapshot/v1';
  digest: string;
  entries: Array<{ path: string; exists: boolean; bytes: number | null; sha256: string | null }>;
};

type FrontierItem = {
  request: SessionBridgeRequest;
  issue_id: string | null;
  observation: SessionBridgeObservation | null;
};

type MutableJournalFixture = {
  schema: 'MastraSessionLedger/v1';
  workspace_id: string;
  work_id: string;
  attempt: number;
  run_id: string;
  source_scope: MutableScopeFixture;
  step_id: string;
  items: FrontierItem[];
  completed: Array<{ step_id: string; items: FrontierItem[] }>;
};

const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const template = readFileSync(path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
  .replaceAll('{{REPOSITORY}}', 'frontier-fixture')
  .replaceAll('{{REPOSITORY_PREFIX}}', 'FRONTIERFIXTURE')
  .replaceAll('{{PROJECT}}', 'sample')
  .replaceAll('{{PRODUCT_PREFIX}}', 'SAMPLE')
  .replaceAll('{{BUNDLE}}', 'vida-agent')
  .replaceAll('.agent/work', '.agent/current-work');

export function withDatabase<T>(file: string, operate: (database: Database) => T, readonly = false) {
  const database = new Database(file, { strict: true, readonly, create: !readonly });

  try {
    return operate(database);
  } finally {
    database.close(readonly);
  }
}

export function exceedSnapshotLimit(databasePath: string, limit: 'rows' | 'bytes') {
  withDatabase(databasePath, (database) => {
    if (limit === 'bytes') {
      database
        .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,?)')
        .run('unrelated', 'unrelated', 'x'.repeat(8 * 1024 * 1024 + 1));

      return;
    }

    const insert = database.query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))');

    for (let index = 0; index < 256; index += 1) {
      insert.run('unrelated-workflow', `unrelated-run-${index}`, JSON.stringify({ padding: index }));
    }
  });
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-session-engine-frontier-'));
  writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), template);
  writeFileSync(path.join(root, 'AGENTS.md'), 'Fixture policy');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Fixture source map');
  mkdirSync(path.join(root, 'docs', 'agent-instructions'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'agent-instructions', 'documentation-policy.v1.json'), '{}');

  const config = loadRuntimeConfig(root),
    project = config.projects[0]!.project_id,
    workId = 'frontier-work',
    attempt = 4,
    workflowId = 'old-configured-workflow',
    runId = 'vida-old-frontier-run',
    oldConfigDigest = '1'.repeat(64),
    scope: MutableScopeFixture = {
      schema: 'ScopedSourceSnapshot/v1',
      digest: '',
      entries: [{ path: 'src/example.ts', exists: true, bytes: 10, sha256: '2'.repeat(64) }],
    };

  scope.digest = canonicalJsonDigest({ schema: scope.schema, entries: scope.entries });

  const workItem = {
      schema: 'WorkItem/v1',
      id: workId,
      provider: 'fixture',
      provider_type: 'fixture',
      canonical_kind: 'bug' as const,
      intent: 'bug_fix' as const,
      project_id: project,
      title: 'Retained frontier fixture',
      description: '',
      labels: [],
      risk_flags: [],
    },
    intake = {
      schema: 'VidaLocalSessionIntake/v1',
      native_session_handle: 'fixture-session',
      risk: 'high',
      work_item: workItem,
      runtime_code_paths: [],
    },
    intakeBytes = Buffer.from(JSON.stringify(intake));

  writeFileSync(path.join(root, 'accepted-intake.json'), intakeBytes);

  const selection: WorkItemSelection = {
    team: 'default-development',
    kind: workItem.canonical_kind,
    intent: workItem.intent,
    project,
    risk_flags: workItem.risk_flags,
    labels: workItem.labels,
  };

  const work = {
    schema: 'WorkState/v1' as const,
    workspace_id: 'workspace-fixture',
    revision: 1,
    binding: {
      repository_id: config.repository.repository_id,
      project_ids: [project],
      integrations_digest: '3'.repeat(64),
      team_id: selection.team,
      workflow_id: workflowId,
      provider_work_item_id: workId,
      lifecycle_work_id: workId,
      work_item_digest: canonicalJsonDigest(workItem),
      work_source_revision: scope.digest,
      scope_id: 'fixture-scope',
      scope_contract_digest: '4'.repeat(64),
      acceptance_manifest_digest: '5'.repeat(64),
      ac_ids: [],
      implementation_paths: [],
      allowed_resources: [],
      config_digest: oldConfigDigest,
      runtime_source_revision: 'fixture-runtime-revision',
      schema_digest: '6'.repeat(64),
      runtime_code_digest: '7'.repeat(64),
    },
    execution: {
      run_id: runId,
      input_digest: '8'.repeat(64),
      phase: 'execute',
      status: 'active',
      assignment_attempts: [],
    },
    lease: null,
    lifecycle: { risk: 'high' as const },
    artifacts: [
      {
        artifact_id: 'local-session-intake',
        schema: 'VidaLocalSessionIntake/v1',
        path: 'accepted-intake.json',
        sha256: createHash('sha256').update(intakeBytes).digest('hex'),
      },
    ],
  };

  const retainedWorkEvidence = work satisfies RetainedSessionEngineWorkEvidence;

  const context = { work_id: workId, attempt, scope_digest: scope.digest };
  const input = { ...context, workflow_id: workflowId, config_digest: oldConfigDigest, selection, observations: [] };

  const request = (
    waveIndex: number,
    actionId: string,
    stageId: string,
    role: string,
    priorResults: string[],
  ): SessionBridgeRequest => ({
    schema: 'VidaSessionRequest/v1',
    run_id: runId,
    workflow_id: workflowId,
    wave_index: waveIndex,
    action_id: actionId,
    assignment_index: 0,
    stage_id: stageId,
    role,
    config_digest: oldConfigDigest,
    scope_digest: scope.digest,
    bindings_manifest_ref: canonicalJsonDigest({
      config_digest: oldConfigDigest,
      ...context,
      action_id: actionId,
      stage_id: stageId,
      configured_context_digest: null,
      wave_index: waveIndex,
      prior_results: priorResults,
    }),
  });

  const prefixRequest = request(0, 'a'.repeat(64), 'research_code', 'code-researcher', []),
    prefixObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: prefixRequest.action_id,
      issue_id: randomUUID(),
      agent_id: 'code-researcher',
      tool_call_ref: 'fixture-prefix-call',
      status: 'reported_complete',
      summary: 'Retained successful research result',
      output_digest: canonicalJsonDigest('Retained successful research result'),
      evidence_refs: [],
    } satisfies SessionBridgeObservation,
    prefixOutput = { ...input, observations: [prefixObservation] },
    frontierRequest = request(3, 'b'.repeat(64), 'develop_change', 'developer-orchestrator', [
      prefixObservation.output_digest,
    ]);

  const journal: MutableJournalFixture = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: work.workspace_id,
    work_id: workId,
    attempt,
    run_id: runId,
    source_scope: scope,
    step_id: 'wave-3',
    items: [{ request: frontierRequest, issue_id: null, observation: null }],
    completed: [
      {
        step_id: 'wave-0',
        items: [{ request: prefixRequest, issue_id: prefixObservation.issue_id, observation: prefixObservation }],
      },
    ],
  } satisfies MastraSessionLedgerState;

  const snapshot = {
    runId,
    status: 'suspended',
    context: {
      input,
      'wave-0': {
        status: 'success',
        payload: input,
        suspendPayload: { requests: [prefixRequest] },
        resumePayload: { observations: [prefixObservation] },
        output: prefixOutput,
      },
      'wave-3': {
        status: 'suspended',
        payload: prefixOutput,
        suspendPayload: { requests: [frontierRequest] },
      },
    },
    suspendedPaths: { 'wave-3': [1] },
  };

  const storageRoot = path.join(root, config.control.work_root);
  mkdirSync(storageRoot, { recursive: true });

  const databasePath = path.join(storageRoot, 'mastra-workflows.v1.sqlite');
  withDatabase(databasePath, (database) => {
    database.exec('CREATE TABLE mastra_workflow_snapshot (workflow_name TEXT,run_id TEXT,snapshot BLOB)');
    database
      .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))')
      .run(workflowId, runId, JSON.stringify(snapshot));
  });
  const oldStorageRoot = path.join(root, '.agent', 'work');
  mkdirSync(oldStorageRoot, { recursive: true });
  writeFileSync(path.join(oldStorageRoot, 'mastra-workflows.v1.sqlite'), 'decoy old-config database');

  const binding = {
    repositoryRoot: root,
    config,
    selection,
    context,
    workflowId,
    runId,
  };

  return {
    root,
    databasePath,
    binding,
    work: retainedWorkEvidence,
    journal,
    snapshot,
    runId,
    frontierRequest,
    prefixObservation,
    prefixOutput,
  };
}

export type FrontierFixture = ReturnType<typeof fixture>;

export function withFixture(
  callback: (value: ReturnType<typeof fixture>) => void,
  options: { readonly disposeWhen?: () => boolean } = {},
): void {
  const value = fixture();
  let completed = false;

  try {
    callback(value);
    completed = true;
  } finally {
    if (completed && (options.disposeWhen?.() ?? true)) rmSync(value.root, { recursive: true, force: true });
    else console.error(`Retained failed or expired session engine frontier fixture: ${value.root}`);
  }
}

export function persist({ databasePath, runId, snapshot }: FrontierFixture) {
  withDatabase(databasePath, (db) =>
    db
      .query('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?')
      .run(JSON.stringify(snapshot), runId),
  );
}

export function correctiveFixture({ binding: originalBinding, databasePath, runId: originalRunId }: FrontierFixture) {
  const { config, context } = originalBinding,
    { work_id: workId, attempt } = context,
    workflowId = 'task_execution',
    engineRunId = randomUUID(),
    baseRunId = 'vida-corrective-base-run',
    configDigest = runtimeConfigDigest(config),
    selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'task',
      intent: 'task_execution',
      project: config.projects[0]!.project_id,
      risk_flags: ['high'],
      labels: [],
    },
    correctiveExecution: CorrectiveExecution = {
      schema: 'CorrectiveExecution/v1',
      base_run_id: baseRunId,
      engine_run_id: engineRunId,
      correction_generation: 1,
      stage_ids: ['develop_task', 'validate_focused', 'test_task'],
      authorization: {
        schema: 'CorrectiveAssignmentAuthorization/v1',
        path: `.agent/work/${workId}/correction-authorization.json`,
        sha256: 'a'.repeat(64),
      },
    },
    projector = createSessionActionProjector(config, selection, workflowId, 'high'),
    waveIndex = projector.executableWaveIndices(correctiveExecution.stage_ids)[0];

  if (waveIndex === undefined) throw new Error('configured correction has no executable wave');

  const actions = projector.actionsForWave(context, waveIndex, [], correctiveExecution),
    action = actions.find((entry) => entry.stage_id === 'develop_task');

  if (!action) throw new Error('configured corrective develop action is missing');

  const request = buildSessionBridgeRequest({
      runId: engineRunId,
      workflowId,
      configDigest,
      context,
      waveIndex,
      action,
      configuredContext: null,
      priorResults: [],
      correctiveExecution,
    }),
    input = { ...context, workflow_id: workflowId, config_digest: configDigest, selection, observations: [] },
    stepId = `wave-${waveIndex}`,
    snapshot = {
      runId: engineRunId,
      status: 'suspended',
      context: {
        input,
        [stepId]: {
          status: 'suspended',
          payload: input,
          suspendPayload: { requests: [request] },
        },
      },
      suspendedPaths: { [stepId]: [0] },
    },
    journal = parseMastraSessionLedgerState({
      schema: 'MastraSessionLedger/v1',
      workspace_id: 'workspace-fixture',
      work_id: workId,
      attempt,
      run_id: engineRunId,
      step_id: stepId,
      items: [{ request, issue_id: null, observation: null }],
      completed: [],
      corrective_execution: correctiveExecution,
    }),
    parsedCorrection = journal.corrective_execution;

  if (!parsedCorrection) throw new Error('codec-parsed corrective request omitted its authority');
  withDatabase(databasePath, (database) =>
    database
      .query('UPDATE mastra_workflow_snapshot SET workflow_name=?,run_id=?,snapshot=jsonb(?) WHERE run_id=?')
      .run(workflowId, engineRunId, JSON.stringify(snapshot), originalRunId),
  );

  const currentBinding = {
    ...originalBinding,
    config,
    selection,
    context,
    workflowId,
    runId: engineRunId,
    lifecycleRisk: 'high' as const,
    correctiveExecution: parsedCorrection,
  };

  function substituteStages() {
    const altered = { ...request, corrective_execution: { ...request.corrective_execution, stage_ids: ['test_task'] } };

    const changed = {
      ...snapshot,
      context: { input, [stepId]: { status: 'suspended', payload: input, suspendPayload: { requests: [altered] } } },
    };

    withDatabase(databasePath, (db) =>
      db
        .query('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?')
        .run(JSON.stringify(changed), engineRunId),
    );
  }

  return { actions, request, engineRunId, stepId, parsedCorrection, currentBinding, substituteStages };
}
