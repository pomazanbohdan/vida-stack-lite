import { expect, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../bin/run.ts';
import { archiveTerminalOwner } from './helpers/terminal-owner-rollover.ts';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.ts';
import {
  inspectTerminalOwnerWork,
  suspendTerminalOwnerWork,
  type TerminalOwnerSuspensionInput,
} from '../src/orchestration/suspend-local-work.ts';
import { registerRuntimeConfigFixtureCleanup, withDatabase } from './helpers/runtime-config-rebind-fixture.ts';
import { correctiveFixture, correctiveOwner, json } from './helpers/terminal-owner-corrective.ts';
import { type OrdinaryOwner, readonlyFixture, withOrdinaryOwner } from './helpers/terminal-owner-public.ts';

registerRuntimeConfigFixtureCleanup();

function record<T>(value: T) {
  if (!isPlainRecord(value)) throw Error('Expected a fixture result object');

  return value;
}

type Snapshot = ReturnType<OrdinaryOwner['snapshot']>;

function expectReleased(before: Snapshot, after: Snapshot) {
  expect(after.host.work?.lease).toBeNull();
  expect(after.host.work?.execution.status).toBe('suspended');
  expect(after.host.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
  expect(after.host.work?.execution.assignment_attempts).toEqual(before.host.work?.execution.assignment_attempts);
  expect(after.journal).toEqual(before.journal);
}

async function replay(subject: Pick<OrdinaryOwner, 'args' | 'snapshot'>, expected: Snapshot) {
  const result = record(await run(subject.args('apply')));
  expect(result.status).toBe('terminal_owner_release_replayed');
  expect(result.rights_granted).toBe(false);
  expect(subject.snapshot()).toEqual(expected);
}

for (const [status, history] of [
  ['completed', false],
  ['stopped', false],
  ['completed', true],
] as const) {
  test(`readonly terminal ${status}/${history ? 'history' : 'brief'} disposes once and preserves UNKNOWN`, async () => {
    const subject = readonlyFixture(status, history),
      before = subject.snapshot();

    const inspected = record(await run(subject.args('inspect')));
    expect(inspected.status).toBe('terminal_owner_release_inspected');
    expect(subject.snapshot()).toEqual(before);
    subject.f.put('terminal-release.json', json(inspected.request));

    const result = record(await run(subject.args('apply'))),
      after = subject.snapshot();

    expect(result.status).toBe('terminal_owner_released');
    expect(result.native_outcome).toBe('preserved_unknown');
    expect(result.rights_granted).toBe(false);
    expectReleased(before, after);
    expect(after.journal?.state.items[0]?.observation).toBeNull();
    await replay(subject, after);
    await archiveTerminalOwner(subject.f.root, subject.request.identity, 'terminal-release.json');
    const archived = subject.snapshot();
    await replay(subject, archived);

    const request = record(inspected.request),
      inspection = record(request.inspection),
      expectedLedger = { ...record(inspection.expectedLedger), revision: 999 };

    subject.f.put('terminal-release.json', json({ ...request, inspection: { ...inspection, expectedLedger } }));
    await assert.rejects(run(subject.args('apply')), /archived request differs/);
    expect(subject.snapshot()).toEqual(archived);
    subject.f.put('terminal-release.json', json({ ...request, userRequestPointer: 'fixture:substituted-request' }));
    await assert.rejects(run(subject.args('apply')));
    expect(subject.snapshot()).toEqual(archived);
  });
}

const taskDenials = [
  ['running', { status: 'running' }],
  ['wrong run', { childRunId: 'other-run' }],
  ['wrong node', { childNodeId: 'other-node' }],
  ['wrong task', { taskId: 'other-task' }],
  ['wrong model', { model: 'foreign-model' }],
  ['active child', { hasPendingChildRuns: true }],
  ['pending question', { hasPendingQuestion: true }],
  ['pending approval', { pendingApproval: {} }],
  ['unknown terminal', { latestTerminalStatus: 'unknown' }],
  ['missing result', { workState: 'working' }],
  ['timeout', { waitTimedOut: true }],
  ['substituted final', { summary: 'different final content' }],
] as const;

for (const [name, patch] of taskDenials) {
  test(`readonly terminal refuses ${name} without mutation`, async () => {
    const subject = readonlyFixture(),
      before = subject.snapshot();

    subject.rewrite('currentTask', json({ ...subject.task, ...patch }));
    await assert.rejects(run(subject.args('inspect')));
    expect(subject.snapshot()).toEqual(before);
  });
}

test('readonly terminal refuses foreign parent, active thread and unrelated brief', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot();

  for (const patch of [
    { status: 'failed' },
    { parentThreadId: 'other-parent' },
    { activeRunId: 'still-running' },
    { pendingRequestCount: 1 },
  ]) {
    subject.rewrite(
      'currentThread',
      json({ ...subject.threadRead, thread: { ...subject.threadRead.thread, ...patch } }),
    );
    await assert.rejects(run(subject.args('inspect')));
    expect(subject.snapshot()).toEqual(before);
  }

  subject.rewrite('currentThread', json(subject.threadRead));
  subject.rewrite('frozenBrief', '# Unrelated substituted brief\n');
  await assert.rejects(run(subject.args('inspect')), /brief/);
  expect(subject.snapshot()).toEqual(before);
});

for (const [name, historyInput, pattern, replacement] of [
  ['wrong attempt', true, /attempt1/, 'attempt 10'],
  ['fractional attempt', true, /attempt1/, 'attempt 1.5'],
  ['grouped attempt', false, /attempt1/, 'attempt 1,000'],
  ['wrong action', true, /action /, 'action foreign-'],
] as const) {
  test('readonly terminal refuses frozen input with ' + name, async () => {
    const subject = readonlyFixture('completed', historyInput),
      before = subject.snapshot(),
      history = readFileSync(path.join(subject.f.root, subject.base.evidence.frozenBrief.path), 'utf8');

    subject.rewrite('frozenBrief', history.replace(pattern, replacement));
    await assert.rejects(run(subject.args('inspect')), /brief/);
    expect(subject.snapshot()).toEqual(before);
  });
}

function readonlyEvidence(subject: ReturnType<typeof readonlyFixture>, key: keyof typeof subject.base.evidence) {
  const bytes = readFileSync(path.join(subject.f.root, subject.base.evidence[key].path), 'utf8');

  return record<unknown>(JSON.parse(bytes));
}

test('readonly terminal refuses substituted rights, native action, pending issue and egress', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot(),
    issue = readonlyEvidence(subject, 'originalIssue'),
    action = record(issue.action),
    profile = record(action.resolved_profile),
    writable = { ...profile, tools_policy: { ...record(profile.tools_policy), source_write: true } },
    egress = { ...record(profile.egress_policy), allowed_hosts: ['foreign.invalid'] },
    foreign = { ...profile, egress_policy: egress };

  for (const [patch, reason] of [
    [{ action: { ...action, resolved_profile: writable } }, /configured rights/],
    [{ action: { ...action, stage_id: 'foreign' } }, /native request/],
    [{ issue_id: 'foreign' }, /pending journal action/],
    [{ action: { ...action, resolved_profile: foreign } }, /egress policy/],
  ] as const) {
    subject.rewrite('originalIssue', json({ ...issue, ...patch }));
    await assert.rejects(run(subject.args('inspect')), reason);
    expect(subject.snapshot()).toEqual(before);
  }
});

test('readonly terminal refuses duplicate originating messages before choosing a brief', async () => {
  const subject = readonlyFixture('completed', true),
    before = subject.snapshot(),
    history = readonlyEvidence(subject, 'frozenBrief');

  if (!Array.isArray(history.items)) throw Error('Expected frozen history');

  const items: unknown[] = history.items;

  subject.rewrite('frozenBrief', json({ ...history, items: [...items, { ...record(items[0]), text: 'foreign' }] }));
  await assert.rejects(run(subject.args('inspect')), /complete issued thread input/);
  expect(subject.snapshot()).toEqual(before);
});

test('readonly terminal refuses matching empty dispatch identifiers', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot(),
    dispatch = readonlyEvidence(subject, 'originalDispatch');

  subject.rewrite('originalDispatch', json({ ...dispatch, taskId: '' }));
  subject.rewrite('currentTask', json({ ...subject.task, taskId: '' }));
  await assert.rejects(run(subject.args('inspect')), /provenance/);
  expect(subject.snapshot()).toEqual(before);
});

test('readonly terminal refuses missing models even when all observations agree', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot(),
    issue = readonlyEvidence(subject, 'originalIssue');

  subject.rewrite('originalIssue', json({ ...issue, action: { ...record(issue.action), model: undefined } }));
  subject.rewrite('currentTask', json({ ...subject.task, model: undefined }));
  subject.rewrite(
    'currentThread',
    json({
      ...subject.threadRead,
      thread: { ...subject.threadRead.thread, model: undefined },
    }),
  );
  await assert.rejects(run(subject.args('inspect')), /provenance/);
  expect(subject.snapshot()).toEqual(before);
});

test('readonly terminal refuses truncated final content', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot();

  subject.rewrite(
    'currentThread',
    json({
      ...subject.threadRead,
      items: subject.threadRead.items.map((item) => ({ ...item, textTruncated: true })),
    }),
  );
  await assert.rejects(run(subject.args('inspect')), /final content/);
  expect(subject.snapshot()).toEqual(before);

  subject.rewrite(
    'currentThread',
    json({
      ...subject.threadRead,
      items: [...subject.threadRead.items, { ...subject.threadRead.items[0], text: 'later result' }],
    }),
  );
  await assert.rejects(run(subject.args('inspect')), /final content/);
  expect(subject.snapshot()).toEqual(before);
});

test('readonly terminal binds evidence bytes, owner generation and fresh CAS before apply', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot();

  const inspected = record(await run(subject.args('inspect'))),
    request = record(inspected.request);

  const inspection = record(request.inspection);
  const expectedLedger = { ...record(inspection.expectedLedger), revision: 999 };

  for (const patch of [{ ownerGeneration: 999 }, { expectedLedger }]) {
    subject.f.put('terminal-release.json', json({ ...request, inspection: { ...inspection, ...patch } }));
    await assert.rejects(run(subject.args('apply')), /fresh CAS binding changed/);
    expect(subject.snapshot()).toEqual(before);
  }

  subject.f.put('terminal-release.json', json(request));
  subject.f.put(subject.base.evidence.currentTask.path, json({ ...subject.task, hasPendingChildRuns: true }));
  await assert.rejects(run(subject.args('apply')), /digest|bytes/);
  expect(subject.snapshot()).toEqual(before);
});

test('terminal request rejects oversized, invalid UTF-8, unknown-key and unsafe-path input before effects', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot();

  for (const bytes of [
    Buffer.alloc(65537, 32),
    Buffer.from([0xff]),
    Buffer.from(json({ ...subject.base, extra: true })),
  ]) {
    subject.f.put('terminal-release.json', bytes);
    await assert.rejects(run(subject.args('inspect')));
    expect(subject.snapshot()).toEqual(before);
  }

  subject.f.put('terminal-release.json', json(subject.base));
  const args = subject.args('inspect');
  args[args.length - 1] = '../escape.json';
  await assert.rejects(run(args), /path/);
  expect(subject.snapshot()).toEqual(before);
});

test('terminal request rejects arrays in place of kind or intent before loading the baseline', async () => {
  const subject = readonlyFixture();
  const before = subject.snapshot();
  const args = subject.args('inspect');
  args[args.indexOf('--baseline-config') + 1] = 'absent-baseline.yaml';

  for (const request of [
    { ...subject.base, kind: [subject.base.kind], evidence: undefined },
    { ...subject.base, requestIntent: [subject.base.requestIntent] },
  ]) {
    subject.f.put('terminal-release.json', json(request));
    await assert.rejects(run(args), /Terminal owner release request shape is invalid/);
    expect(subject.snapshot()).toEqual(before);
  }
});

test('terminal evidence rejects oversized, invalid UTF-8 and malformed JSON before effects', async () => {
  const subject = readonlyFixture(),
    before = subject.snapshot();

  for (const bytes of [Buffer.alloc(1024 * 1024 + 1, 32), Buffer.from([0xff]), Buffer.from('{not-json')]) {
    subject.rewrite('currentTask', bytes);
    await assert.rejects(run(subject.args('inspect')));
    expect(subject.snapshot()).toEqual(before);
  }

  expect(readFileSync(path.join(subject.f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(subject.f.oldYaml);
});

for (const passing of [true, false]) {
  test(`corrective Source frontier retains tester ${passing ? 'PASS' : 'FAIL'} and releases without delivery`, async () => {
    const subject = correctiveFixture(passing);
    withDatabase(subject.f, (database) => {
      const { store, before, input } = correctiveOwner(subject, database, 'fixture:terminal-corrective-release');

      const requestDigest = canonicalJsonDigest({
        fixture: 'corrective-disposal',
        work: subject.identity.work_id,
        passing,
      });

      const standaloneHostRead = spyOn(store, 'readHostStateSnapshot');

      try {
        inspectTerminalOwnerWork(input, requestDigest);
        expect(standaloneHostRead).not.toHaveBeenCalled();
      } finally {
        standaloneHostRead.mockRestore();
      }

      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(before);
      suspendTerminalOwnerWork(input, requestDigest);
      const after = store.readWorkSessionSnapshot(subject.identity, 1);
      expect(after.host.work?.lease).toBeNull();
      expect(after.host.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
      expect(after.journal).toEqual(before.journal);
      expect(after.host.work?.execution.assignment_attempts).toEqual(before.host.work?.execution.assignment_attempts);
      suspendTerminalOwnerWork(input, requestDigest);
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(after);
    });
  });
}

test('corrective terminal owner refuses foreign binding, stale CAS, changed engine and authority bytes', async () => {
  const subject = correctiveFixture(false);
  withDatabase(subject.f, (database) => {
    const { store, before, input, engineSnapshot } = correctiveOwner(
      subject,
      database,
      'fixture:denied-corrective-release',
    );

    const requestDigest = canonicalJsonDigest('corrective refusal controls');

    const changes: Partial<TerminalOwnerSuspensionInput>[] = [
      { nativeSessionHandle: 'foreign-actor' },
      { ownerGeneration: input.ownerGeneration + 1 },
      { expectedWork: { ...input.expectedWork, revision: input.expectedWork.revision + 1 } },
      { expectedMaintenanceGeneration: input.expectedMaintenanceGeneration + 1 },
      { engineSnapshot: { ...engineSnapshot, run_id: 'foreign-engine' } },
      { engineSnapshot: { ...engineSnapshot, observations: [] } },
      {
        journal: {
          ...input.journal,
          version: { ...input.journal.version, revision: input.journal.version.revision + 1 },
        },
      },
    ];

    for (const change of changes) {
      expect(() => inspectTerminalOwnerWork({ ...input, ...change }, requestDigest)).toThrow();
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(before);
    }

    const raw = () => ({
      host: database.query('SELECT * FROM agent_host_state ORDER BY kind,id').all(),
      journal: database.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY work_id,attempt').all(),
    });

    const rows = raw();
    const authorityPath = path.join(subject.f.root, subject.execution.authorization.path);
    writeFileSync(authorityPath, Buffer.concat([readFileSync(authorityPath), Buffer.from(' ')]));
    expect(() => inspectTerminalOwnerWork(input, requestDigest)).toThrow(/authority bytes/);
    expect(raw()).toEqual(rows);
  });
});

async function releaseOrdinary(
  subject: OrdinaryOwner,
  before: Snapshot,
  beforeJournalBytes: ReturnType<OrdinaryOwner['rawJournal']>,
) {
  const { args, ticket, claim, snapshot, rawJournal } = subject;
  const result = record(await run(args('apply')));
  expect(result.status).toBe('terminal_owner_released');
  expect(result.native_outcome).toBe('ordinary_completed_writer_failed_test');
  expect(result.rights_granted).toBe(false);
  const after = snapshot();
  expectReleased(before, after);
  expect(rawJournal()).toEqual(beforeJournalBytes);
  expect(after.host.ledger?.tickets.find((entry) => entry.ticket_id === ticket.ticket_id)?.status).toBe('released');
  expect(after.host.ledger?.claims.find((entry) => entry.claim_id === claim.claim_id)?.status).toBe('released');
  expect(after.host.ledger?.tickets.filter((entry) => entry.ticket_id !== ticket.ticket_id)).toEqual(
    before.host.ledger?.tickets.filter((entry) => entry.ticket_id !== ticket.ticket_id),
  );
  expect(after.host.ledger?.claims.filter((entry) => entry.claim_id !== claim.claim_id)).toEqual(
    before.host.ledger?.claims.filter((entry) => entry.claim_id !== claim.claim_id),
  );
  await replay(subject, after);
  expect(rawJournal()).toEqual(beforeJournalBytes);
}

test('ordinary failed tester public release binds scoped drift and replays only the original owner', async () => {
  await withOrdinaryOwner(false, async (subject) => {
    const { f, args, journal, snapshot, rawJournal, requestPath } = subject;
    const sourcePath = path.join(f.root, 'AGENT.sidecar.md');
    const historicalBytes = readFileSync(sourcePath);
    const inspectedBytes = Buffer.concat([historicalBytes, Buffer.from('\nSource drift before inspection.\n')]);
    writeFileSync(sourcePath, inspectedBytes);

    const before = snapshot(),
      beforeJournalBytes = rawJournal();

    await assert.rejects(run(args('inspect')), /ordinary failed tester requires the exact expired execution ticket/);
    expect(snapshot()).toEqual(before);
    subject.expire();
    const inspected = record(await run(args('inspect')));
    expect(inspected.status).toBe('terminal_owner_release_inspected');
    expect(inspected.rights_granted).toBe(false);
    expect(snapshot()).toEqual(before);
    const evidence = record(inspected.sourceEvidence);
    expect(evidence.historicalSourceDigest).toBe(journal.state.source_scope?.digest);
    expect(evidence.currentSourceDigest).not.toBe(evidence.historicalSourceDigest);
    expect(evidence.drift).toEqual([expect.objectContaining({ path: 'AGENT.sidecar.md', kind: 'changed' })]);
    writeFileSync(requestPath, json(inspected.request));
    writeFileSync(sourcePath, Buffer.concat([inspectedBytes, Buffer.from('changed after inspection\n')]));
    await assert.rejects(run(args('apply')), /Terminal owner request, evidence, owner or fresh CAS binding changed/);
    expect(snapshot()).toEqual(before);
    writeFileSync(sourcePath, inspectedBytes);
    await releaseOrdinary(subject, before, beforeJournalBytes);
    await archiveTerminalOwner(f.root, f.identity, 'terminal-release.json');
    const archived = snapshot();
    await replay(subject, archived);
    writeFileSync(requestPath, json({ ...record(inspected.request), userRequestPointer: 'fixture:changed-intent' }));
    await assert.rejects(run(args('apply')));
    expect(snapshot()).toEqual(archived);
    writeFileSync(requestPath, json(inspected.request));
    writeFileSync(sourcePath, historicalBytes);
    await assert.rejects(run(args('apply')), /binding changed/);
    expect(snapshot()).toEqual(archived);
  });
}, 120_000);

test('ordinary failed tester public release rolls back a ledger commit fault with unchanged Source', async () => {
  await withOrdinaryOwner(true, async (subject) => {
    const { f, args, snapshot, rawJournal, requestPath, journal } = subject;
    const initial = snapshot();
    expect(subject.ticket.status).toBe('active');
    subject.expire();
    const inspected = record(await run(args('inspect')));
    expect(inspected.status).toBe('terminal_owner_release_inspected');
    expect(inspected.rights_granted).toBe(false);
    const evidence = record(inspected.sourceEvidence);
    expect(evidence.historicalSourceDigest).toBe(journal.state.source_scope?.digest);
    expect(evidence.currentSourceDigest).toBe(evidence.historicalSourceDigest);
    expect(evidence.drift).toEqual([]);

    const before = snapshot(),
      beforeRawJournal = rawJournal();

    expect(before).toEqual(initial);
    expect(beforeRawJournal).toBeTruthy();
    writeFileSync(requestPath, json(inspected.request));
    f.database.exec(
      "CREATE TRIGGER fixture_terminal_release_commit_fault BEFORE UPDATE ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT,'fixture terminal release SQL commit fault'); END",
    );

    try {
      await assert.rejects(run(args('apply')), /fixture terminal release SQL commit fault/);
      const rolledBack = snapshot();
      expect(rolledBack).toEqual(before);
      expect(rolledBack.host.work?.lease).toEqual(before.host.work?.lease);
      expect(rawJournal()).toEqual(beforeRawJournal);
    } finally {
      f.database.exec('DROP TRIGGER fixture_terminal_release_commit_fault');
    }

    await releaseOrdinary(subject, before, beforeRawJournal);
  });
}, 120_000);
