import { setSystemTime } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { completedOwnerArgs, failedTesterOwner } from './terminal-owner-rollover.ts';
import { createFailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import { historicalFixture, withDatabase } from './runtime-config-rebind-fixture.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import { json, sha } from './terminal-owner-corrective.ts';

const requestFile = 'terminal-release.json';

const releaseArgs = (root: string, owner: string) => (mode: 'inspect' | 'apply') =>
  completedOwnerArgs(root, mode, owner, requestFile);
/** Cooperative disposable Host/T3 fixture; no provider authentication or native TestEvidence. */

export function readonlyFixture(status = 'completed', history = false) {
  const { f, state, request } = historicalFixture('unknown_readonly', { officialDocs: true });

  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  const item = state.items[0];

  if (!item?.issue_id) throw Error('Pending readonly fixture issue is missing');
  const config = loadRuntimeConfig(f.root);

  const action = sessionActionsForWave(
    config,
    {
      team: 'default-development',
      kind: 'task',
      intent: 'task_execution',
      project: 'agent',
      risk_flags: [],
      labels: [],
    },
    { work_id: request.identity.work_id, attempt: 1, scope_digest: item.request.scope_digest },
    item.request.workflow_id,
    item.request.wave_index,
    [],
  )[0];

  if (!action || action.action_id !== item.request.action_id) throw Error('Fixture action projection differs');
  const prefix = '.agent/work/' + request.identity.work_id;

  const launch = {
    taskId: 'fixture-task',
    childThreadId: 'fixture-child',
    childRunId: 'fixture-run',
    childNodeId: 'fixture-node',
    providerInstanceId: 'codex',
  };

  const summary =
    status === 'stopped' ? 'Stopped on a safety refusal; no artifact accepted.' : 'Completed readonly fixture result.';

  const task = {
    ...launch,
    model: action.model,
    status,
    workState: 'result_available',
    hasPendingChildRuns: false,
    latestTerminalRunId: launch.childRunId,
    latestTerminalStatus: status,
    hasPendingQuestion: false,
    pendingApproval: null,
    waitTimedOut: false,
    summary,
  };

  const thread = {
    threadId: launch.childThreadId,
    parentThreadId: 'fixture-thread',
    latestRunId: launch.childRunId,
    providerInstanceId: launch.providerInstanceId,
    model: action.model,
    status,
    activeRunId: null,
    pendingRequestCount: 0,
  };

  const threadRead = {
    thread,
    hasMore: false,
    items: [{ type: 'assistant_message', runId: launch.childRunId, text: summary }],
  };

  const brief = `# Actual issued bounded synthesis\n\nIssue ${item.issue_id}; action ${item.request.action_id}; work ${request.identity.work_id}; attempt1. Readonly only.\n`;

  const frozen = history
    ? json({
        thread: { ...thread, status: 'completed' },
        hasMore: false,
        items: [
          {
            type: 'user_message',
            position: 0,
            sourceThreadId: launch.childThreadId,
            senderThreadId: 'fixture-thread',
            runId: launch.childRunId,
            textTruncated: false,
            text: brief,
          },
        ],
      })
    : brief;

  const save = (file: string, bytes: string | Buffer) => {
    f.put(file, bytes);

    return { path: file, sha256: sha(Buffer.from(bytes)) };
  };

  const evidence = {
    originalIssue: save(prefix + '/issue.json', json({ request: item.request, issue_id: item.issue_id, action })),
    originalDispatch: save(prefix + '/dispatch.json', json(launch)),
    frozenBrief: save(prefix + '/brief.txt', frozen),
    currentTask: save(prefix + '/current-task.json', json(task)),
    currentThread: save(prefix + '/current-thread.json', json(threadRead)),
  };

  const base = {
    schema: 'TerminalOwnerReleaseRequest/v1',
    kind: 'observed_terminal_readonly',
    identity: request.identity,
    attempt: 1,
    userRequestPointer: 'fixture:terminal-owner',
    requestIntent: 'next_work',
    evidence,
  };

  f.put('terminal-release.json', json(base));

  const snapshot = () =>
    withDatabase(f, (db) => new HostStateStore(db, f.workspace).readWorkSessionSnapshot(request.identity, 1));

  const rewrite = (key: keyof typeof evidence, bytes: string | Buffer) => {
    evidence[key] = save(evidence[key].path, bytes);
    f.put(requestFile, json(base));
  };

  return { f, request, args: releaseArgs(f.root, 'fixture-thread'), snapshot, base, task, threadRead, rewrite };
}

async function ordinaryOwner(rollback: boolean) {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });

  try {
    const owner = failedTesterOwner(f);
    const snapshot = () => f.store.readWorkSessionSnapshot(f.identity, 1);
    const requestPath = path.join(f.root, requestFile);
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const pointer = 'fixture:ordinary-terminal-release';
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: rollback ? pointer + '-rollback' : pointer,
        requestIntent: 'next_work',
      }),
    );
    const columns = rollback ? 'CAST(payload AS BLOB) AS payload, CAST(digest AS BLOB) AS digest' : 'payload,digest';

    const statement = f.database.query(
      'SELECT ' + columns + ' FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
    );

    const rawJournal = () => statement.get(f.store.workspaceId, f.identity.work_id);
    let held = false;

    const expire = () => {
      setSystemTime(new Date(owner.expiredAt));
      held = true;
    };

    const close = (completed: boolean) => {
      if (held) setSystemTime();
      f.close(completed);
    };

    return { f, ...owner, requestPath, rawJournal, expire, close, args: releaseArgs(f.root, 'session'), snapshot };
  } catch (error) {
    f.close(false);
    throw error;
  }
}

export type OrdinaryOwner = Awaited<ReturnType<typeof ordinaryOwner>>;

export async function withOrdinaryOwner(rollback: boolean, body: (subject: OrdinaryOwner) => Promise<void>) {
  const subject = await ordinaryOwner(rollback);
  let completed = false;

  try {
    await body(subject);
    completed = true;
  } finally {
    subject.close(completed);
  }
}
