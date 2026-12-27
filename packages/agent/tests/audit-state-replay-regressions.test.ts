import { test, expect, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { openHostStateDatabase, HostStateStore } from '../src/host-state.ts';
import { MastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { parseMastraSessionLedgerState } from '../src/orchestration/mastra-session-ledger-codec.ts';
import {
  parseSessionBridgeRequest,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from '../src/orchestration/mastra-session-bridge.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'audit-state-replay-'));

  const template = readFileSync(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
    .replaceAll('{{REPOSITORY}}', 'replay-consumer')
    .replaceAll('{{REPOSITORY_PREFIX}}', 'REPLAYCONSUMER')
    .replaceAll('{{PROJECT}}', 'sample')
    .replaceAll('{{PRODUCT_PREFIX}}', 'SAMPLE')
    .replaceAll('{{BUNDLE}}', 'vida-agent');

  writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), template);
  writeFileSync(path.join(root, 'AGENTS.md'), 'TEST-SETUP policy');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'TEST-SETUP source map');

  const config = loadRuntimeConfig(root),
    db = openHostStateDatabase(root, 'fixture.sqlite', 'a'.repeat(64)),
    workspace = 'a'.repeat(64);

  const digest = runtimeConfigDigest(config);
  const ledger = new MastraSessionLedger(db, workspace, config, root, new HostStateStore(db, workspace));

  const request = (id: string, index = 0): SessionBridgeRequest =>
    parseSessionBridgeRequest({
      schema: 'VidaSessionRequest/v1',
      run_id: 'run-test',
      workflow_id: 'task_execution',
      wave_index: index,
      action_id: id.repeat(64),
      assignment_index: 0,
      stage_id: 'synthesize_task',
      role: 'research-synthesizer',
      config_digest: digest,
      scope_digest: 'b'.repeat(64),
      bindings_manifest_ref: 'c'.repeat(64),
    });

  return {
    root,
    db,
    workspace,
    ledger,
    request,
    [Symbol.dispose]() {
      ledger.close();
      const relative = path.relative(path.resolve(tmpdir()), root);

      if (relative.includes(path.sep) || !relative.startsWith('audit-state-replay-'))
        throw new Error('unsafe fixture cleanup');
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('pre-engine preparation stays blocked until a protected first wave replaces it', () => {
  using f = fixture();

  const prepared = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: f.workspace,
    work_id: 'test',
    attempt: 1,
    run_id: 'run-test',
    pre_engine_preparation: true,
    step_id: null,
    items: [],
    completed: [],
  };

  for (const invalid of [
    { pre_engine_preparation: false },
    { step_id: 'wave0' },
    { items: [{ request: f.request('1'), issue_id: null, observation: null }] },
    { completed: [{ step_id: 'wave0', items: [] }] },
    { corrective_execution: null },
    { research_wave_exposure: 'possible' },
  ])
    expect(() => parseMastraSessionLedgerState({ ...prepared, ...invalid })).toThrow(/preparation journal/u);

  const state = parseMastraSessionLedgerState(prepared);
  const version = { revision: 1, digest: canonicalJsonDigest(state) };
  f.db
    .query(
      'INSERT INTO agent_host_mastra_session_ledger (workspace_id,work_id,attempt,revision,payload,digest) VALUES (?,?,?,?,?,?)',
    )
    .run(f.workspace, 'test', 1, version.revision, canonicalJson(state), version.digest);

  const snapshot = { state, version, resume_status: 'blocked' } as const;
  expect(f.ledger.resume('test', 1)).toEqual(snapshot);
  expect(() => f.ledger.issueWave('test', 1, version)).toThrow(/no engine wave/u);
  expect(() =>
    f.ledger.report('test', 1, version, {
      schema: 'VidaSessionObservation/v1',
      action_id: f.request('1').action_id,
      issue_id: 'fixture-issue',
      agent_id: 'fixture-native-agent',
      tool_call_ref: 'fixture-call',
      status: 'reported_complete',
      summary: 'Fixture result',
      output_digest: canonicalJsonDigest('Fixture result'),
      evidence_refs: [],
    }),
  ).toThrow(/no engine wave/u);
  expect(() => f.ledger.sync('test', 1, 'run-test', null, [], null, 'success')).toThrow(/protected engine start/u);
  expect(() => f.ledger.sync('test', 1, 'run-test', 'wave0', [f.request('1')])).toThrow(/protected engine start/u);
  expect(f.ledger.resume('test', 1)).toEqual(snapshot);
});

test('exact reported observation retry survives lost ACK and wave advancement, while conflicting payload remains denied', () => {
  using f = fixture();

  let state = f.ledger.sync('test', 1, 'run-test', 'wave0', [f.request('1')]);
  state = f.ledger.issueWave('test', 1, state.version);

  const oldVersion = state.version,
    item = state.state.items[0],
    summary = 'Actual fixture terminal observation';

  if (!item || item.issue_id === null) throw new Error('issued fixture item is missing its issue ID');

  const report: SessionBridgeObservation = {
    schema: 'VidaSessionObservation/v1',
    action_id: item.request.action_id,
    issue_id: item.issue_id,
    agent_id: 'fixture-native-agent',
    tool_call_ref: 'fixture-call-one',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: ['fixture:source'],
  };

  const recorded = f.ledger.report('test', 1, oldVersion, report);
  expect(f.ledger.report('test', 1, oldVersion, report)).toEqual(recorded);
  const advanced = f.ledger.sync('test', 1, 'run-test', 'wave1', [f.request('1', 1)]);
  expect(f.ledger.retrieveReportedObservation('test', 1, report)?.snapshot).toEqual(advanced);
  expect(f.ledger.report('test', 1, oldVersion, report)).toEqual(advanced);
  expect(advanced.state.completed[0]?.items[0]?.observation).toEqual(report);
  const changed = { ...report, summary: 'Conflicting retry' };
  changed.output_digest = canonicalJsonDigest(changed.summary);
  expect(() => f.ledger.report('test', 1, advanced.version, changed)).toThrow(
    /observation retry differs from recorded terminal observation/,
  );
  expect(f.ledger.resume('test', 1)).toEqual(advanced);
});

test('an archived prewriter issue cannot settle or shadow its fresh issue', () => {
  using f = fixture();

  const request = parseSessionBridgeRequest({
    ...f.request('1'),
    stage_id: 'review_source_prewrite',
    role: 'source-planner',
  });

  const pending = f.ledger.sync('test', 1, 'run-test', 'wave0', [request]);
  const issued = f.ledger.issueWave('test', 1, pending.version);
  const item = issued.state.items[0];

  if (!item?.issue_id) throw new Error('missing fresh issuance');

  const prior: SessionBridgeObservation = {
    schema: 'VidaSessionObservation/v1',
    action_id: request.action_id,
    issue_id: '11111111-1111-4111-8111-111111111111',
    agent_id: 'planner',
    tool_call_ref: 'prior-call',
    status: 'reported_failed',
    summary: 'read failed',
    output_digest: canonicalJsonDigest('read failed'),
    evidence_refs: [],
  };

  const archive = { ...item, issue_id: prior.issue_id, observation: prior };

  const lookup = spyOn(f.ledger.hostState, 'findArchivedReportedObservation').mockImplementation(
    (work, attempt, value) => {
      if (work !== 'test' || attempt !== 1 || canonicalJsonDigest(value) !== canonicalJsonDigest(prior))
        throw new Error('archived failed prewriter report retry differs');

      return archive;
    },
  );

  try {
    const fresh: SessionBridgeObservation = {
      ...prior,
      issue_id: item.issue_id,
      tool_call_ref: 'fresh-call',
      status: 'reported_complete',
      summary: 'read succeeded',
      output_digest: canonicalJsonDigest('read succeeded'),
    };

    expect(f.ledger.retrieveReportedObservation('test', 1, fresh)).toBeNull();
    expect(f.ledger.report('test', 1, pending.version, prior)).toEqual(issued);
    expect(f.ledger.resume('test', 1)).toEqual(issued);
    const reported = f.ledger.report('test', 1, issued.version, fresh);
    expect(reported.state.items[0]?.observation).toEqual(fresh);
    expect(f.ledger.retrieveReportedObservation('test', 1, prior)).toEqual({ snapshot: reported, item: archive });
    const advanced = f.ledger.sync('test', 1, 'run-test', 'wave1', [f.request('2', 1)]);
    expect(f.ledger.report('test', 1, pending.version, prior)).toEqual(advanced);
    expect(() => f.ledger.report('test', 1, advanced.version, { ...prior, agent_id: 'other' })).toThrow(
      /retry differs/u,
    );
    expect(f.ledger.resume('test', 1)).toEqual(advanced);
  } finally {
    lookup.mockRestore();
  }
});

test('null suspended step requires the authoritative Mastra success status', () => {
  using f = fixture();

  let state = f.ledger.sync('test', 1, 'run-test', 'wave0', [f.request('1')]);
  state = f.ledger.issueWave('test', 1, state.version);

  const item = state.state.items[0],
    summary = 'Observed terminal fixture';

  if (!item || item.issue_id === null) throw new Error('issued fixture item is missing its issue ID');
  f.ledger.report('test', 1, state.version, {
    schema: 'VidaSessionObservation/v1',
    action_id: item.request.action_id,
    issue_id: item.issue_id,
    agent_id: 'fixture',
    tool_call_ref: 'fixture-terminal',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: ['fixture:terminal'],
  });

  for (const status of ['failed', 'canceled', 'unknown'] as const)
    expect(f.ledger.sync('test', 1, 'run-test', null, [], null, status).resume_status).toBe('blocked');
  expect(f.ledger.sync('test', 1, 'run-test', null, [], null, 'success').resume_status).toBe('complete');
  expect(f.ledger.resume('test', 1)?.resume_status).toBe('blocked');
});

test('failed research observation is durable without a successful result or resume gate', () => {
  using f = fixture();

  let state = f.ledger.sync('test', 1, 'run-test', 'wave0', [f.request('1'), f.request('2'), f.request('3')]);
  state = f.ledger.issueWave('test', 1, state.version);

  for (const [index, item] of state.state.items.entries()) {
    if (item.issue_id === null) throw new Error('issued fixture item is missing its issue ID');
    const summary = index === 2 ? 'Observed failure' : 'Observed completion';

    const report: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: item.issue_id,
      agent_id: 'fixture-' + index,
      tool_call_ref: 'fixture-failed-wave-' + index,
      status: index === 2 ? 'reported_failed' : 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['fixture:wave'],
    };

    state = f.ledger.report('test', 1, state.version, report);
  }

  expect(state.resume_status).toBe('blocked');
  expect(f.ledger.resume('test', 1)?.state.items.map((item) => item.observation?.status)).toEqual([
    'reported_complete',
    'reported_complete',
    'reported_failed',
  ]);
  expect(state.state.items.some((item) => item.research_normalization)).toBe(false);
});
