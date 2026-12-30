import { installLedgerRolloverSchemaOnCopy } from '../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { acquireRolloverFence, rolloverStore } from './helpers/ledger-rollover-fixture.ts';
import { spawnSync } from 'node:child_process';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { readPausedLocator } from '../src/config/host-ledger-archive.ts';
import {
  createInitialSourceWorkFixture,
  hostDatabase,
  hostStore,
  hostLedger,
  currentJournal,
  admittedInput,
  completeHostState,
} from './helpers/initial-source-work-fixture.ts';
import { operation, prepareForwardCapture } from './helpers/forward-payload-fixture.ts';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { assertCliSubprocess } from '../tooling/mutation-cli-child.ts';
import { runCompletedReadOnlyCapture } from '../bin/capture-completed-readonly.ts';
import { preparedFixture } from './helpers/documentation-policy-fixture.ts';
import { rejectionReason } from './helpers/expect-rejection.ts';

async function deniedCapture(
  { f, baseline }: Awaited<ReturnType<typeof preparedFixture>>,
  input: Omit<Parameters<typeof runCompletedReadOnlyCapture>[0], 'root'>,
) {
  const snapshot = () =>
    ['.agent/work/session-handoff.v1.sqlite', baseline.path, f.policyPath].map((file) =>
      readFileSync(path.join(f.root, file)),
    );

  const before = snapshot();
  const phases: string[] = [];

  const failure = await rejectionReason(
    runCompletedReadOnlyCapture({ ...input, root: f.root }, { onPhase: (phase) => phases.push(phase) }),
  );

  expect(phases).toEqual([]);
  expect(snapshot()).toEqual(before);

  return failure;
}

test('completed readonly capture denies unadmitted source before observation or owner effects', async () => {
  const fixture = await preparedFixture();
  const { f } = fixture;
  const operationId = 'unapproved-capture';
  const admissionIntent = path.join(f.root, '.agent/cutover', operationId, 'forward-intent.v1.json');
  mkdirSync(path.dirname(admissionIntent), { recursive: true });
  expect(existsSync(admissionIntent)).toBe(false);
  const requestPath = '.agent/work/unapproved-capture/request.json';
  const report = '.agent/work/unapproved-capture/report.json';
  const reportPath = path.join(f.root, report);
  expect(existsSync(reportPath)).toBe(false);
  f.put(
    requestPath,
    f.json({
      work_id: f.work,
      project_ids: ['fixture-project'],
      attempt: 1,
      native_session_handle: 'fixture-session',
      user_request_pointer: 'TEST SETUP: authorized policy addition',
      expected_work: { revision: 1, digest: 'a'.repeat(64) },
      expected_ledger: { revision: 1, digest: 'b'.repeat(64) },
      expected_journal: { revision: 1, digest: 'c'.repeat(64) },
      reports: [report],
    }),
  );
  const failure = await deniedCapture(fixture, { payloadRoot: path.dirname(f.bundle), operationId, requestPath });
  expect(failure).toMatchObject({ code: 'ENOENT', path: admissionIntent });
  expect(existsSync(admissionIntent)).toBe(false);
  expect(existsSync(reportPath)).toBe(false);
  expect(readFileSync(path.join(f.root, f.policyPath), 'utf8')).toBe(f.json(f.oldPolicy));
}, 30000);

test('completed readonly capture rejects an invalid active selector before reading its request', async () => {
  const fixture = await preparedFixture();
  const { f } = fixture;
  f.put(
    '.agent/active-runtime-selector.v1.json',
    f.json({
      schema: 'ActiveRuntimeSelector/v1',
      generation: '../outside-selected-generation',
      payload_manifest_sha256: '1'.repeat(64),
    }),
  );
  const requestPath = '.agent/work/missing-capture-request.json';
  const entry = path.resolve(import.meta.dir, '../bin/capture-completed-readonly.ts');

  const args = [
    '--project-root',
    f.root,
    '--payload-root',
    f.bundle,
    '--forward-operation',
    'selector-boundary',
    '--capture-request',
    requestPath,
  ];

  for (const extra of [[], ['--dangling'], ['--unknown', 'other'], ['--project-root', f.root]]) {
    assertCliSubprocess(
      {
        executable: process.execPath,
        argv: ['--no-env-file', '--no-install', entry, ...args, ...extra],
        options: { encoding: 'utf8', windowsHide: true, timeout: 10000 },
      },
      (result) => {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
          extra.length ? 'capture arguments are malformed' : 'selected generation invalid',
        );
        expect(result.stdout).toBe('');
      },
    );
  }

  const failure = await deniedCapture(fixture, {
    payloadRoot: f.bundle,
    operationId: 'selector-boundary',
    requestPath,
  });

  expect(failure).toBeInstanceOf(Error);

  if (!(failure instanceof Error)) throw failure;
  expect(failure.message).toContain('selected generation invalid');
  expect(existsSync(path.join(f.root, requestPath))).toBe(false);
}, 30000);

function prepareIssuedCapture(w: Awaited<ReturnType<typeof createInitialSourceWorkFixture>>) {
  const { root, identity } = w;
  const { put, json, bundle, payload } = prepareForwardCapture(root);
  const state = () => completeHostState(hostStore(w).readHostStateSnapshot(identity));
  const host = state();
  const journal = hostLedger(w).issueWave(identity.work_id, 1, currentJournal(w).version);

  const reports = journal.state.items.map(({ request, issue_id }, i) => {
    const file = '.agent/work/report-' + i + '.json';
    const summary = 'Completed readonly review';
    put(
      file,
      json({
        schema: 'VidaSessionObservation/v1',
        action_id: request.action_id,
        issue_id,
        agent_id: 'fixture-agent',
        tool_call_ref: 'local:fixture/readonly-completion',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['local://fixture/readonly-completion'],
      }),
    );

    return file;
  });

  const requestPath = '.agent/work/capture.json';

  const input = {
    work_id: identity.work_id,
    project_ids: identity.project_ids,
    attempt: 1,
    native_session_handle: admittedInput(w).nativeSessionHandle,
    user_request_pointer: 'user:capture',
    expected_work: host.workVersion,
    expected_ledger: host.ledgerVersion,
    expected_journal: journal.version,
    reports,
  };

  put(requestPath, json(input));

  const cli = () =>
    spawnSync(
      process.execPath,
      [
        path.join(bundle, 'bin/capture-completed-readonly.ts'),
        '--project-root',
        root,
        '--payload-root',
        payload,
        '--forward-operation',
        operation,
        '--capture-request',
        requestPath,
      ],
      { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000 },
    );

  return { state, cli, input, requestPath, put, json, journal };
}

test('completed readonly capture replays the exact execution release without another write', async () => {
  const w = await createInitialSourceWorkFixture();

  try {
    const { root, identity } = w;
    const { state, cli, input, requestPath, put, json, journal } = prepareIssuedCapture(w);
    const { reports } = input;

    const first = cli();
    expect(first.status, first.stderr).toBe(0);
    const after = state();
    const recorded = currentJournal(w);
    expect(after.work.lease).toBeNull();
    expect(after.work.execution.status).toBe('suspended');
    expect(recorded.version.revision).toBe(journal.version.revision + reports.length);
    expect(after.ledger.operations.filter((entry) => entry.kind === 'release')).toMatchObject([
      { resources: ['execution:' + identity.work_id] },
    ]);
    expect(JSON.parse(first.stdout)).toEqual({
      status: 'captured_normalization_pending',
      work_id: identity.work_id,
      attempt: 1,
      journal_version: recorded.version,
      work_version: after.workVersion,
      ledger_version: after.ledgerVersion,
      owner_released: true,
      canonical_acceptance: false,
      native_calls: 0,
      runtime_acceptance: false,
    });
    const again = cli();
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toBe(first.stdout);
    put(requestPath, json({ ...input, user_request_pointer: 'user:other' }));
    const changed = cli();
    expect(changed.status).toBe(1);
    expect(changed.stderr).toContain('exact owner release proof is missing');
    expect(state()).toEqual(after);
    expect(currentJournal(w)).toEqual(recorded);
    put(requestPath, json(input));
    const database = hostDatabase(w);
    installLedgerRolloverSchemaOnCopy(database, sha256Hex(database.serialize()));
    const store = rolloverStore(database, identity.project_ids, root);
    const fence = acquireRolloverFence(store, 'capture-first', identity.project_ids);
    store.commitLedgerRollover(fence, after.ledgerVersion);
    await store.releaseMaintenanceFence(fence);
    const firstHead = state().ledgerVersion;
    const next = { ...fence.fence.binding, operation_id: 'capture-second' };
    const digest = store.preflightLedgerRolloverFence(next, fence);
    const second = store.acquireLedgerRolloverFence(next, crypto.randomUUID(), digest, fence);
    store.commitLedgerRollover(second, firstHead);
    await store.releaseMaintenanceFence(second);
    const rotated = state();
    expect(rotated.ledger.tickets).toEqual([]);
    const before = sha256Hex(database.serialize());
    const retry = cli();
    expect(retry.status, retry.stderr).toBe(0);
    expect(JSON.parse(retry.stdout)).toEqual({ ...JSON.parse(first.stdout), ledger_version: rotated.ledgerVersion });
    expect(sha256Hex(database.serialize())).toBe(before);

    const locator = readPausedLocator(database, store.workspaceId, {
      identity: { ...identity, project_ids: [...identity.project_ids] },
      attempt: 1,
      run_id: recorded.state.run_id,
      work_version: after.workVersion,
      journal_version: recorded.version,
    });

    if (locator?.schema !== 'PausedReleaseArchiveLocator/v1') throw Error('missing capture locator');
    const altered = canonicalJson({ ...locator, claim_id: 'foreign-claim' });
    expect(
      database.query('UPDATE agent_host_ledger_archive_locator SET payload=?,digest=?').run(altered, sha256Hex(altered))
        .changes,
    ).toBe(1);
    const tampered = sha256Hex(database.serialize());
    const refused = cli();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('terminal capture archive release differs');
    expect(sha256Hex(database.serialize())).toBe(tampered);
  } finally {
    await w.close();
  }
}, 90000);
