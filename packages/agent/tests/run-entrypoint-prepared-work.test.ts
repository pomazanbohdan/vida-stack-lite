import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../bin/run.ts';
import { sessionBridgeDatabaseRelativePath, sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { selectWorkflow } from '../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { inspectHostWorkspaceDatabase } from '../src/host-state.ts';
import { admitLocalSessionWork } from '../src/orchestration/local-work-admission.ts';
import { MastraSessionBridge } from '../src/orchestration/mastra-session-bridge.ts';
import { MastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { writeControlledRuntimeInitializationReceipt } from './helpers/controlled-runtime-initialization-fixture.js';
import {
  createAutomaticWorkAdmissionFixture,
  withAutomaticWorkAdmissionCase,
} from './helpers/automatic-work-admission-fixture.js';
import { parseTestRunPayload, requireRecord } from './helpers/run-entrypoint-test-support.ts';
import { expectRejection } from './helpers/expect-rejection.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function preparedWorkFixture(createFixture: typeof createAutomaticWorkAdmissionFixture) {
  const f = createFixture(false, true);
  writeFileSync(
    path.join(f.root, 'docs/agent-instructions/documentation-policy.v1.json'),
    readFileSync(path.resolve(packageRoot, '../../docs/agent-instructions/documentation-policy.v1.json')),
  );
  writeControlledRuntimeInitializationReceipt(f.root, f.config);

  const id = 'public-prepared-work',
    admission = f.prepare(id, 'fixture:public-preparation'),
    intakePath = `.agent/work/${id}/intake.json`,
    intake = {
      schema: 'VidaLocalSessionIntake/v1',
      native_session_handle: admission.nativeSessionHandle,
      work_item: admission.workItem,
      scope_path: admission.scopePath,
      acceptance_path: admission.acceptancePath,
      runtime_code_paths: admission.runtimeCodePaths,
      route: admission.route,
      risk: admission.risk,
      change_kind: admission.changeKind,
    };

  writeFileSync(path.join(f.root, intakePath), JSON.stringify(intake));
  const { host } = admitLocalSessionWork({ ...admission, intakePath });

  if (!(host.work && host.workVersion && host.ledgerVersion)) throw Error('Preparation fixture admission is missing.');

  const work = host.work,
    workflow = selectWorkflow(f.config, admission.selection).workflow_id,
    identity = {
      repository_id: work.binding.repository_id,
      project_ids: [...work.binding.project_ids],
      integrations_digest: work.binding.integrations_digest,
      work_id: id,
    },
    ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store),
    bridge = await MastraSessionBridge.open({
      repositoryRoot: f.root,
      config: f.config,
      ledger,
      projectIds: ['sample'],
      selection: admission.selection,
      context: admission.context,
      workflowId: workflow,
      workspaceId: f.store.workspaceId,
    });

  try {
    expect(await bridge.snapshot()).toBeNull();
  } finally {
    await bridge.close();
  }

  const baseArgs = [
    '--project-root',
    f.root,
    '--repository',
    f.config.repository.repository_id,
    '--project',
    'sample',
    '--work-path',
    'AGENT.sidecar.md',
    '--work-id',
    id,
    '--attempt',
    '1',
    '--scope-digest',
    admission.context.scope_digest,
    '--team',
    admission.selection.team,
    '--kind',
    admission.selection.kind,
    '--intent',
    admission.selection.intent,
    '--workflow',
    workflow,
  ];

  return {
    f,
    id,
    intake,
    intakePath: path.join(f.root, intakePath),
    intakeArgs: [...baseArgs, '--intake', path.join(f.root, intakePath)],
    baseArgs,
    workflow,
    identity,
    host,
    workspaceId: f.store.workspaceId,
    databaseRelativePath: sessionHandoffDatabaseRelativePath(f.config),
    engineFile: path.join(f.root, sessionBridgeDatabaseRelativePath(f.config)),
    engineBytes: readFileSync(path.join(f.root, sessionBridgeDatabaseRelativePath(f.config))),
  };
}

test('ordinary run prepares, replays and later starts one proved pre-engine Journal', async () => {
  await withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const s = await preparedWorkFixture(createFixture),
      { f, identity, host, engineFile, engineBytes } = s,
      rows = () => inspectHostWorkspaceDatabase(f.root, s.databaseRelativePath, s.workspaceId),
      raw = requireRecord(await run(s.intakeArgs), 'preparation result'),
      prepared = parseTestRunPayload(raw);

    expect(raw).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'prepared',
      workflow: s.workflow,
      mastra_step_id: null,
      next_actions: [],
      issued_actions: [],
    });
    expect(prepared.state_version?.revision).toBe(1);
    expect(prepared.state_version?.digest).toBe(
      canonicalJsonDigest(requireRecord(f.store.readWorkSessionJournal(identity)?.state, 'prepared Journal state')),
    );
    expect(f.store.readWorkSessionJournal(identity)).toMatchObject({
      attempt: 1,
      version: prepared.state_version,
      state: { pre_engine_preparation: true, step_id: null, items: [], completed: [] },
    });
    const journal = f.store.readWorkSessionJournal(identity);
    expect(journal?.state.work_id).toBe(s.id);
    expect(journal?.state.attempt).toBe(1);
    expect(journal?.state.run_id ?? null).toBe(host.work?.execution.run_id ?? null);
    expect(f.store.readHostStateSnapshot(identity)).toEqual(host);
    expect(readFileSync(engineFile)).toEqual(engineBytes);

    const replayed = parseTestRunPayload(await run(s.intakeArgs));
    expect(replayed).toEqual(prepared);
    expect(f.store.readWorkSessionJournal(identity)).toEqual(journal);
    expect(f.store.readHostStateSnapshot(identity)).toEqual(host);
    expect(readFileSync(engineFile)).toEqual(engineBytes);

    const mismatchPath = path.join(f.root, `.agent/work/${s.id}/mismatched-intake.json`);
    writeFileSync(mismatchPath, JSON.stringify({ ...s.intake, risk: 'high' }));
    const refusedRows = rows();
    await expectRejection(run([...s.baseArgs, '--intake', mismatchPath]), /requested intake differs/u);
    expect(rows()).toEqual(refusedRows);
    expect(f.store.readWorkSessionJournal(identity)).toEqual(journal);
    expect(readFileSync(engineFile)).toEqual(engineBytes);

    const changedScope = s.baseArgs.map((value, index) =>
      s.baseArgs[index - 1] === '--scope-digest' ? 'b'.repeat(64) : value,
    );

    await expectRejection(run([...changedScope, '--intake', s.intakePath]), /selection, project or scope differs/u);
    await expectRejection(
      run([...s.intakeArgs, '--scope-path', 'another.txt']),
      /selection, project or scope differs/u,
    );
    expect(rows()).toEqual(refusedRows);
    expect(f.store.readWorkSessionJournal(identity)).toEqual(journal);
    expect(readFileSync(engineFile)).toEqual(engineBytes);

    const startedRaw = requireRecord(await run(s.baseArgs), 'prepared start result'),
      started = parseTestRunPayload(startedRaw),
      afterStart = f.store.readWorkSessionJournal(identity),
      hostAfter = f.store.readHostStateSnapshot(identity),
      engineAfter = readFileSync(engineFile);

    expect(started.status).toBe('prepared');
    expect(started.state_version?.revision).toBe(2);
    expect(started.issued_actions).toEqual([]);
    expect(Array.isArray(started.next_actions) && started.next_actions.length > 0).toBe(true);
    expect(afterStart?.state.pre_engine_preparation).toBeUndefined();
    expect(afterStart?.state.step_id).not.toBeNull();
    expect(afterStart?.state.items.map((item) => item.request)).toEqual(
      started.next_actions?.map((item) => item.request),
    );
    expect(hostAfter).toEqual(host);
    expect(engineAfter).not.toEqual(engineBytes);

    const resumed = parseTestRunPayload(await run(s.intakeArgs));
    expect(resumed.state_version).toEqual(started.state_version);
    expect(resumed.next_actions?.map((item) => item.request)).toEqual(
      started.next_actions?.map((item) => item.request),
    );
    expect(f.store.readWorkSessionJournal(identity)).toEqual(afterStart);
    expect(f.store.readHostStateSnapshot(identity)).toEqual(hostAfter);
    expect(readFileSync(engineFile)).toEqual(engineAfter);
  }, 30_000);
}, 30_000);
