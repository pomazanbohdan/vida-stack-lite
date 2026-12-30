import { afterEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  HostStateStore,
  type CoordinationLedger,
  type MaintenanceFenceBinding,
  type MaintenanceReleaseVerifier,
} from '../src/host-state.ts';
import { canonicalJson as json, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { run } from '../bin/run.ts';
import {
  captureInput,
  closeFixtures,
  expectAlteredReceiptsRefused,
  expectForeignSynthesisDenied,
  fixture,
  hostSnapshot,
  identity,
  parseJournalPayload,
  queueTicket,
  readJournalRow,
  readOnlyStore,
  required,
  requireHostSnapshot,
  terminalRoot,
  workspace,
  type Fixture,
} from './helpers/historical-terminal-fixture.ts';

afterEach(closeFixtures);

type PublicCaptureMode = (typeof publicCaptureCases)[number][0];

function publicCaptureFixture(mode: PublicCaptureMode) {
  const root = terminalRoot('historical-terminal-cli-');
  mkdirSync(path.join(root, '.git'));
  mkdirSync(path.join(root, '.tmp'));
  writeFileSync(path.join(root, 'AGENTS.md'), 'Synthetic isolated fixture.\n');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic source map.\n');

  const base = {
      schema: 'HistoricalTerminalSynthesisCaptureRequest/v1',
      identity: { ...identity, integrations_digest: '8'.repeat(64) },
      attempt: 1,
      action_id: 'fixture-action',
      issue_id: 'fixture-issue',
      body_ref: '.tmp/body.json',
      input_ref: '.tmp/input.json',
      report_ref: '.tmp/report.json',
      followup_ref: 'fixture:followup',
      userRequestPointer: 'fixture:human-request',
      requestIntent: 'linked_correction',
    },
    summary = JSON.stringify({
      schema: 'VidaSynthesisObservationOutput/v1',
      readiness: mode === 'not_blocked' ? 'ready' : 'blocked',
      completeness: { status: 'blocked', material_gaps: ['GAP-VIDA-RUN-EXECUTION-001'] },
    }),
    bodyData = {
      schema: 'VidaSessionObservation/v1',
      action_id: base.action_id,
      issue_id: base.issue_id,
      agent_id: 'fixture:research-synthesizer',
      tool_call_ref: base.followup_ref,
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: [],
    },
    inputData = { status: bodyData.status, agent_id: bodyData.agent_id, tool_call_ref: bodyData.tool_call_ref },
    denialData = {
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: mode === 'denial' ? 'GAP-FOREIGN' : 'GAP-VIDA-RUN-EXECUTION-001',
      message: 'The requested run was blocked by runtime validation.',
    },
    reportData = {
      exit_code: 1,
      input_path: path.resolve(root, base.input_ref),
      command: [
        'vida-agent',
        '--report',
        path.resolve(root, '.tmp/report-body.json'),
        ...(mode === 'duplicate_report' ? ['--report', path.resolve(root, '.tmp/other.json')] : []),
      ],
      stderr: JSON.stringify(denialData),
    };

  const reportBody =
    mode === 'report_body_mismatch' ? { ...bodyData, evidence_refs: ['different-evidence'] } : bodyData;

  const body =
    mode === 'invalid_utf8' ? Buffer.from([0xff]) : mode === 'oversize' ? Buffer.alloc(65537, 32) : json(bodyData);

  const files = [
    ['.tmp/request.json', json(mode === 'unsafe_reference' ? { ...base, body_ref: '../outside.json' } : base)],
    [base.body_ref, body],
    [base.input_ref, json(inputData)],
    [base.report_ref, json(reportData)],
    ['.tmp/report-body.json', mode === 'oversize_report_body' ? json(reportBody).padEnd(65537) : json(reportBody)],
  ] as const;

  for (const [relative, bytes] of files) writeFileSync(path.join(root, relative), bytes);

  return { root, readFiles: () => files.map(([relative]) => readFileSync(path.join(root, relative))) };
}

const publicCaptureCases = [
  ['invalid_utf8', /not valid UTF-8/],
  ['unsafe_reference', /references/],
  ['oversize', /exceeds bound/],
  ['oversize_report_body', /original report body exceeds bound/],
  ['duplicate_report', /exactly one --report/],
  ['not_blocked', /not a blocked unaccepted candidate/],
  ['denial', /original report denial differs/],
  ['report_body_mismatch', /retained synthesis body, follow-up or report body differs/],
] as const;

test.each(publicCaptureCases)(
  'public capture CLI denies %s before Host effects',
  async (mode, expected) => {
    const f = publicCaptureFixture(mode);
    const before = f.readFiles();

    await Promise.resolve(
      expect(
        run([
          '--capture-historical-terminal-synthesis',
          'true',
          '--mode',
          'inspect',
          '--project-root',
          f.root,
          '--native-session-handle',
          'fixture-thread',
          '--baseline-config',
          'baseline.yaml',
          '--request',
          '.tmp/request.json',
        ]),
      ).rejects.toThrow(expected),
    );
    expect(f.readFiles()).toEqual(before);
    expect(existsSync(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'))).toBe(false);
  },
  30000,
);

function captureAttempt(f: Fixture) {
  const input = captureInput(f);
  const before = hostSnapshot(f);
  const journal = readJournalRow(f.db);

  function expectUnchanged() {
    expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
    expect(readJournalRow(f.db)).toEqual(journal);
    expect(f.store.readHistoricalTerminalSynthesisCapture(identity, 1, input.actionId)).toBeNull();
  }

  return { input, expectUnchanged };
}

test('known-terminal custody and original-owner release commit atomically and exact retry preserves rights', () => {
  const f = fixture();

  const input = captureInput(f),
    receipt = f.store.captureHistoricalTerminalSynthesisAndRelease(input).receipt,
    after = hostSnapshot(f),
    journalAfter = readJournalRow(f.db);

  expect(receipt.terminal_status).toBe('known_terminal_unaccepted');
  expect(receipt.task_status).toBe('unfinished');
  expect(receipt.body_base64).toBe(Buffer.from(input.bodyBytes).toString('base64'));
  expect(Buffer.from(receipt.body_base64, 'base64')).toEqual(Buffer.from(input.bodyBytes));
  expect(receipt.rights_granted).toBe(false);
  expect(receipt.accepted_result).toBe(false);
  expect(receipt.runtime_acceptance).toBe(false);
  expect(after.work.lease).toBeNull();
  expect(after.work.execution.status).toBe('suspended');
  expect(after.work.execution.assignment_attempts).toEqual(f.initial.work.execution.assignment_attempts);
  expect(after.work.binding).toEqual(f.initial.work.binding);
  expect(after.work.artifacts).toEqual(f.initial.work.artifacts);
  expect(after.work.lifecycle.phase).toBe(f.initial.work.lifecycle.phase);
  expect(after.ledger.tickets.at(0)?.status).toBe('released');
  expect(after.ledger.claims.at(0)?.status).toBe('released');
  expect(journalAfter.revision).toBe(input.expectedJournal.revision);
  expect(journalAfter.digest).toBe(input.expectedJournal.digest);
  expect(parseJournalPayload(journalAfter.payload)).toEqual(input.journal);
  expect(f.store.readHistoricalTerminalSynthesisCapture(identity, 1, input.actionId)).toEqual(receipt);
  const replay = f.store.captureHistoricalTerminalSynthesisAndRelease(input);
  expect(replay.receipt).toEqual(receipt);
  expect(f.store.readHostStateSnapshot(identity)).toEqual(after);
  expect(readJournalRow(f.db)).toEqual(journalAfter);
  expect(() =>
    f.store.captureHistoricalTerminalSynthesisAndRelease({
      ...input,
      bodyBytes: Buffer.from('{"changed":true}\n'),
    }),
  ).toThrow(/exact retry differs/);
  expect(f.store.readHostStateSnapshot(identity)).toEqual(after);
  expect(readJournalRow(f.db)).toEqual(journalAfter);

  expectAlteredReceiptsRefused(f, receipt);
  expect(f.store.readHostStateSnapshot(identity)).toEqual(after);
  expect(readJournalRow(f.db)).toEqual(journalAfter);
});

test('exact terminal synthesis receipt verification is read-only and binds all request bytes', () => {
  const f = fixture();

  const input = captureInput(f),
    receipt = f.store.captureHistoricalTerminalSynthesisAndRelease(input).receipt,
    hostBefore = hostSnapshot(f),
    journalBefore = readJournalRow(f.db),
    reader = readOnlyStore(f),
    verified = reader.readHistoricalTerminalSynthesisCaptureForRequest(input);

  expect(verified?.receipt).toEqual(receipt);
  expect(verified?.snapshot).toEqual(hostBefore);
  expectForeignSynthesisDenied(reader, input);
  expect(() =>
    reader.readHistoricalTerminalSynthesisCaptureForRequest({
      ...input,
      bodyBytes: Buffer.from('changed terminal body'),
    }),
  ).toThrow(/exact retry differs/);
  expect(() =>
    reader.readHistoricalTerminalSynthesisCaptureForRequest({
      ...input,
      bodyBytes: new Uint8Array(65537),
    }),
  ).toThrow(/body is invalid or oversized/);

  expect(hostSnapshot(f)).toEqual(hostBefore);
  expect(readJournalRow(f.db)).toEqual(journalBefore);

  const advancedLedger = { ...hostBefore.ledger, revision: hostBefore.ledger.revision + 1 },
    ledgerPayload = json(advancedLedger);

  f.db
    .query(
      "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared'",
    )
    .run(advancedLedger.revision, ledgerPayload, canonicalJsonDigest(advancedLedger), workspace);
  expect(() => reader.readHistoricalTerminalSynthesisCaptureForRequest(input)).toThrow(
    /dependent Host or Journal write/,
  );
  expect(hostSnapshot(f).work.lease).toBeNull();
  expect(readJournalRow(f.db)).toEqual(journalBefore);
  expect(f.store.readHistoricalTerminalSynthesisCapture(identity, 1, input.actionId)).toEqual(receipt);
});

test('read-only terminal synthesis verification preserves pending and UNKNOWN producer custody', () => {
  const statuses: readonly ('reserved' | 'commit_unknown')[] = ['reserved', 'commit_unknown'];

  for (const status of statuses) {
    const f = fixture(),
      input = captureInput(f),
      receipt = f.store.captureHistoricalTerminalSynthesisAndRelease(input).receipt;

    const marker = {
      schema: 'OperationReservation/v1',
      store_id: 'vida-session-producers',
      operation_key: 'b'.repeat(64),
      request_digest: 'c'.repeat(64),
      revision: 1,
      fencing_token: randomUUID(),
      status,
      created_at: new Date().toISOString(),
    };

    if (status === 'commit_unknown') Object.assign(marker, { terminal_revision: 2 });

    const generation = randomUUID(),
      revision = status === 'reserved' ? 1 : 2;

    f.db.query('INSERT INTO agent_host_governance_stores VALUES(?,?,?,?)').run(
      workspace,
      marker.store_id,
      generation,
      canonicalJsonDigest({
        workspace_id: workspace,
        store_id: marker.store_id,
        kind: 'store',
        record_key: generation,
        revision: 1,
        payload: null,
      }),
    );
    f.db.query('INSERT INTO agent_host_governance VALUES(?,?,?,?,?,?,?)').run(
      workspace,
      marker.store_id,
      'operation',
      marker.operation_key,
      revision,
      json(marker),
      canonicalJsonDigest({
        workspace_id: workspace,
        store_id: marker.store_id,
        kind: 'operation',
        record_key: marker.operation_key,
        revision,
        payload: marker,
      }),
    );

    const before = hostSnapshot(f),
      markersBefore = f.db.query('SELECT * FROM agent_host_governance ORDER BY store_id,record_key').all(),
      reader = readOnlyStore(f),
      journalBefore = readJournalRow(f.db);

    expect(() => reader.readHistoricalTerminalSynthesisCaptureForRequest(input)).toThrow(/pending or unknown/);
    expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
    expect(readJournalRow(f.db)).toEqual(journalBefore);
    expect(f.db.query('SELECT * FROM agent_host_governance ORDER BY store_id,record_key').all()).toEqual(markersBefore);
    expect(f.store.readHistoricalTerminalSynthesisCapture(identity, 1, input.actionId)).toEqual(receipt);
  }
});

test('terminal synthesis releases only the original owner and preserves same-owner queued tickets and operations', () => {
  const f = fixture();

  queueTicket(f, 'same');

  const before = hostSnapshot(f),
    input = captureInput(f),
    queued = required(
      before.ledger.tickets.find((ticket) => ticket.status === 'queued'),
      'queued ticket',
    ),
    priorOperations = before.ledger.operations,
    owner = required(before.work.lease, 'original lease').ticket_id;

  const result = f.store.captureHistoricalTerminalSynthesisAndRelease(input),
    after = requireHostSnapshot(result.snapshot),
    retainedQueued = after.ledger.tickets.find((entry) => entry.ticket_id === queued.ticket_id);

  expect(after.work.lease).toBeNull();
  expect(after.ledger.tickets.find((entry) => entry.ticket_id === owner)?.status).toBe('released');
  expect(retainedQueued).toEqual(queued);
  expect([...after.ledger.operations.slice(0, priorOperations.length)]).toEqual([...priorOperations]);
  expect(after.ledger.operations).toHaveLength(priorOperations.length + 1);
  expect(after.ledger.operations.at(-1)?.ticket_id).toBe(owner);
});

test('terminal synthesis exact retry denies after a completed maintenance generation without changing Host or Journal', async () => {
  const f = fixture();

  const input = captureInput(f),
    receipt = f.store.captureHistoricalTerminalSynthesisAndRelease(input).receipt,
    hostRows = () =>
      f.db
        .query('SELECT kind,id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? ORDER BY kind,id')
        .all(workspace),
    hostBeforeMaintenance = hostRows(),
    journalBeforeMaintenance = readJournalRow(f.db),
    verifier: MaintenanceReleaseVerifier = {
      principal: 'fixture:maintenance-host',
      projectIds: ['agent'],
      verify: (fence) => ({
        schema: 'MaintenanceReleaseAuthorization/v1',
        principal: 'fixture:maintenance-host',
        fence_digest: canonicalJsonDigest(fence),
        closure_digest: fence.binding.closure_digest,
        bundle_digest: fence.binding.bundle_digest,
      }),
    },
    maintenance = new HostStateStore(f.db, workspace, undefined, undefined, undefined, verifier),
    binding: MaintenanceFenceBinding = {
      schema: 'MaintenanceFenceBinding/v1',
      project_ids: ['agent'],
      operation_id: 'terminal-synthesis-maintenance-cycle',
      manifest_digest: '8'.repeat(64),
      request_digest: '9'.repeat(64),
      bindings_digest: 'a'.repeat(64),
      closure_digest: 'b'.repeat(64),
      bundle_digest: 'c'.repeat(64),
    },
    fence = maintenance.acquireMaintenanceFence(binding);

  await maintenance.releaseMaintenanceFence(fence);
  const releasedFence = maintenance.readMaintenanceFence();

  if (!releasedFence) throw new Error('Historical terminal maintenance fixture lost its released fence.');
  expect(releasedFence.generation).toBe(input.expectedMaintenanceGeneration + 1);
  expect(() => f.store.captureHistoricalTerminalSynthesisAndRelease(input)).toThrow(
    /maintenance generation is stale or missing/,
  );
  expect(hostRows()).toEqual(hostBeforeMaintenance);
  expect(readJournalRow(f.db)).toEqual(journalBeforeMaintenance);
  expect(f.store.readHistoricalTerminalSynthesisCapture(identity, 1, input.actionId)).toEqual(receipt);
});

test.each(['changed queued ticket', 'extra release operation'])(
  'Host rejects terminal synthesis release with %s without effects',
  (change: 'changed queued ticket' | 'extra release operation') => {
    const f = fixture();

    queueTicket(f, 'same');

    const { input, expectUnchanged } = captureAttempt(f);
    const ledger = input.nextLedger;

    const nextLedger: CoordinationLedger =
      change === 'changed queued ticket'
        ? {
            ...ledger,
            tickets: ledger.tickets.map((entry) =>
              entry.ticket_id === 'ticket-queued-same-owner'
                ? { ...entry, status: 'released', blocked_resources: [], expires_at: null }
                : entry,
            ),
          }
        : {
            ...ledger,
            operations: [
              ...ledger.operations,
              { ...required(ledger.operations.at(-1), 'release operation'), operation_id: 'extra-release' },
            ],
          };

    expect(() => f.store.captureHistoricalTerminalSynthesisAndRelease({ ...input, nextLedger })).toThrow(
      /historical synthesis custody release operation is incomplete/,
    );
    expectUnchanged();
  },
);

test('stale Work, Ledger, Journal or maintenance versions and foreign owner deny before effects', () => {
  const f = fixture();

  const { input, expectUnchanged } = captureAttempt(f);
  const conflict = /state compare-and-swap conflict/u;

  for (const [change, reason] of [
    [{ expectedWork: { ...input.expectedWork, revision: input.expectedWork.revision + 1 } }, conflict],
    [{ expectedLedger: { ...input.expectedLedger, revision: input.expectedLedger.revision + 1 } }, conflict],
    [
      { expectedJournal: { ...input.expectedJournal, revision: input.expectedJournal.revision + 1 } },
      /Journal CAS differs/u,
    ],
    [
      { expectedMaintenanceGeneration: input.expectedMaintenanceGeneration + 1 },
      /maintenance generation is stale or missing/u,
    ],
    [{ nativeSessionHandle: 'foreign-thread' }, /original owner release/u],
  ] as const) {
    expect(() => f.store.captureHistoricalTerminalSynthesisAndRelease({ ...input, ...change })).toThrow(reason);
    expectUnchanged();
  }
});

test('queued overlapping FIFO ownership blocks terminal custody release without effects', () => {
  const f = fixture();

  queueTicket(f, 'overlap');
  const { input, expectUnchanged } = captureAttempt(f);
  expect(() => f.store.captureHistoricalTerminalSynthesisAndRelease(input)).toThrow(/FIFO release differs/);
  expectUnchanged();
});

test('invalid terminal provenance or predecessor bindings deny before Host or Journal effects', () => {
  const f = fixture();

  const { input, expectUnchanged } = captureAttempt(f);
  const first = required(input.provenance.predecessor_refs[0], 'first predecessor');
  const second = required(input.provenance.predecessor_refs[1], 'second predecessor');

  for (const invalid of [
    { denial_reason_gap: 'GAP-FOREIGN' },
    { predecessor_refs: [first, first] },
    { predecessor_refs: [{ ...first, digest: 'invalid' }, second] },
  ]) {
    const request = { ...input };
    expect(Reflect.set(request, 'provenance', { ...input.provenance, ...invalid })).toBe(true);
    expect(() => f.store.captureHistoricalTerminalSynthesisAndRelease(request)).toThrow(
      /historical synthesis provenance invalid/,
    );
    expectUnchanged();
  }
});

test('Host transaction rolls back owner release when immutable custody publication fails, then exact request can resume', () => {
  const f = fixture();

  const { input, expectUnchanged } = captureAttempt(f);
  f.db.exec(
    "CREATE TABLE agent_host_historical_terminal_synthesis_capture (workspace_id TEXT,work_id TEXT,attempt INTEGER,action_id TEXT,payload TEXT,digest TEXT,PRIMARY KEY(workspace_id,work_id,attempt,action_id)); CREATE TRIGGER fail_historical_terminal_capture BEFORE INSERT ON agent_host_historical_terminal_synthesis_capture BEGIN SELECT RAISE(FAIL,'injected custody publication fault'); END;",
  );
  expect(() => f.store.captureHistoricalTerminalSynthesisAndRelease(input)).toThrow(
    /injected custody publication fault/,
  );
  expectUnchanged();
  f.db.exec('DROP TRIGGER fail_historical_terminal_capture');
  const result = f.store.captureHistoricalTerminalSynthesisAndRelease(input);
  expect(result.receipt.terminal_status).toBe('known_terminal_unaccepted');
  expect(hostSnapshot(f).work.lease).toBeNull();
});
