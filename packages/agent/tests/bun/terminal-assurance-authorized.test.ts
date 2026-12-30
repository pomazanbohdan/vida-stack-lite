import { captureMethod } from '../helpers/capture-method.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import { run } from '../../bin/run.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { coordinationLedgerDigest, coordinationLedgerJson } from '../../src/contracts/envelopes.ts';
import { HostStateStore, type ReconciliationGate } from '../../src/host-state.ts';
import { finalAssurancePreparationSchema } from '../../src/orchestration/final-assurance.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from '../helpers/failed-final-correction-fixture.ts';
import { withReleasedTicketHistory } from '../helpers/ledger-rollover-fixture.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

function seedWaiter(f: FailedFinalCorrectionFixture) {
  // Seed one legal, later waiter in the disposable DB; the active claim remains unchanged.
  const ledger = f.store.readHostStateSnapshot(f.identity).ledger;
  assert.ok(ledger);

  const activeTicket = ledger.tickets.find(
    (entry) => entry.status === 'active' && entry.active_resources.includes('execution:' + f.identity.work_id),
  );

  assert.ok(activeTicket && ledger.next_sequence > activeTicket.sequence);

  const queued = {
    ...activeTicket,
    ticket_id: 'later-terminal-assurance-waiter',
    thread_id: 'fixture-later-waiter',
    sequence: ledger.next_sequence,
    status: 'queued' as const,
    active_resources: [],
    blocked_resources: [...activeTicket.exclusive_resources],
    claim_ids: [],
    expires_at: null,
  };

  const withWaiter = withReleasedTicketHistory({
    ...ledger,
    revision: ledger.revision + 1,
    next_sequence: ledger.next_sequence + 1,
    tickets: [...ledger.tickets, queued],
  });

  expect(() => canonicalJson(withWaiter)).toThrow(/node budget/);

  const seeded = f.database
    .query(
      "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared'",
    )
    .run(
      withWaiter.revision,
      coordinationLedgerJson(withWaiter),
      coordinationLedgerDigest(withWaiter),
      ledger.workspace_id,
    );

  assert.equal(seeded.changes, 1);

  return ledger.workspace_id;
}

function pendingRequest(f: FailedFinalCorrectionFixture) {
  const workspaceId = seedWaiter(f);

  const before = f.store.readWorkSessionSnapshot(f.identity, 1),
    work = before.host.work,
    journal = before.journal;

  assert.ok(work?.lease && journal && before.host.workVersion && before.host.ledgerVersion);
  const lease = work.lease;
  const ticket = before.host.ledger?.tickets.find(({ ticket_id }) => ticket_id === lease.ticket_id);
  assert.ok(ticket?.expires_at);

  const request = {
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: lease.thread_id,
    generation: lease.generation,
    expectedWork: before.host.workVersion,
    expectedLedger: before.host.ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: before.host.maintenanceGeneration,
    preparationPath: f.preparationPath,
  };

  const readRows = nativeDatabaseSnapshotReader(f.database),
    rows = readRows();

  const unchanged = () => expect(readRows()).toEqual(rows);

  return { f, workspaceId, before, journal, lease, request, readRows, unchanged, expiresAt: ticket.expires_at };
}

type Pending = ReturnType<typeof pendingRequest>;

async function inspectConsent({ f, request, unchanged, lease }: Pending) {
  const requestPath = '.agent/work/terminal-assurance-request.json';
  writeFileSync(
    path.join(f.root, requestPath),
    JSON.stringify({
      ...request,
      schema: 'ExpiredTerminalAssurancePreparationRequest/v1',
    }),
  );

  const command = ['--prepare-expired-terminal-assurance', 'true', '--project-root', f.root, '--request', requestPath];

  const exec = captureMethod(Database.prototype, 'exec');
  const writerConnections = new Set<Database>();

  const observe = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, sql, ...params) {
    if (this.filename === f.database.filename && sql === 'PRAGMA journal_mode=WAL') writerConnections.add(this);

    return exec.call(this, sql, ...params);
  });

  let checked;

  try {
    checked = await run([...command, '--mode', 'inspect']);
  } finally {
    observe.mockRestore();
  }

  expect(writerConnections.size).toBe(0);
  expect(checked).toMatchObject({ status: 'terminal_assurance_preparation_inspected', rights_granted: false });
  assert.ok(
    checked !== null && isObjectValue(checked) && 'requestDigest' in checked && isStringValue(checked.requestDigest),
  );
  const { requestDigest } = checked;
  unchanged();
  const approval = '.agent/work/terminal-assurance-approval.json';
  const approvalPath = path.join(f.root, approval);
  const prepare = () => run([...command, '--mode', 'apply', '--authorization', approval]);
  await assert.rejects(prepare());
  unchanged();

  const authorization = {
    schema: 'TerminalAssurancePreparationAuthorization/v1',
    action: 'assurance.prepare',
    owner_session_handle: lease.thread_id,
    owner_decision_ref: 'fixture:explicit-assurance-consent',
    request_digest: requestDigest,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };

  writeFileSync(approvalPath, JSON.stringify({ ...authorization, request_digest: 'f'.repeat(64) }));
  await assert.rejects(prepare(), /owner authorization differs or expired/u);
  unchanged();
  writeFileSync(approvalPath, JSON.stringify(authorization));

  return { prepare, requestDigest, decisionRef: authorization.owner_decision_ref };
}

type Prepare = Awaited<ReturnType<typeof inspectConsent>>['prepare'];

async function expectReconciliationDenial({ f, request, workspaceId, readRows, unchanged }: Pending, prepare: Prepare) {
  // An open gate belongs to reconciliation, even when it names the exact same work.

  const gate: ReconciliationGate = {
    schema: 'ReconciliationGate/v1',
    revision: 1,
    status: 'open',
    fencing_token: randomUUID(),
    closed_work_version: null,
    closed_ledger_version: null,
    binding: {
      schema: 'ReconciliationGateBinding/v1',
      operation_id: 'fixture-reconciliation',
      manifest_digest: '1'.repeat(64),
      request_digest: '2'.repeat(64),
      bindings_digest: '3'.repeat(64),
      closure_digest: '4'.repeat(64),
      work: [{ identity: f.identity, version: request.expectedWork }],
    },
  };

  f.database
    .query('INSERT INTO agent_host_reconciliation VALUES(?,?,?,?)')
    .run(workspaceId, gate.revision, canonicalJson(gate), canonicalJsonDigest(gate));

  try {
    const withGate = readRows();
    await assert.rejects(prepare(), /open reconciliation gate/u);
    expect(readRows()).toEqual(withGate);
  } finally {
    f.database
      .query('DELETE FROM agent_host_reconciliation WHERE workspace_id=? AND digest=?')
      .run(workspaceId, canonicalJsonDigest(gate));
  }

  unchanged();
}

async function applyWithPrerequisiteSwap({ f, unchanged }: Pending, prepare: Prepare) {
  const preparationPath = path.join(f.root, f.preparationPath);
  const beforePreparation = readFileSync(preparationPath);

  try {
    writeFileSync(preparationPath, Buffer.concat([beforePreparation, Buffer.from('\n')]));
    await assert.rejects(prepare(), /owner authorization differs or expired/u);
    unchanged();
  } finally {
    writeFileSync(preparationPath, beforePreparation);
  }

  const manifest = finalAssurancePreparationSchema.parse(JSON.parse(beforePreparation.toString('utf8')));
  const prerequisite = manifest.prerequisites.find(({ kind }) => kind === 'platform_knowledge');
  assert.ok(prerequisite);
  const prerequisitePath = path.join(f.root, prerequisite.path);
  const approvedBytes = readFileSync(prerequisitePath);
  const approvedDigest = createHash('sha256').update(approvedBytes).digest('hex');
  const approved: unknown = JSON.parse(approvedBytes.toString('utf8'));
  assert.ok(approved && isObjectValue(approved) && !Array.isArray(approved));
  const replacement = { ...approved, record_id: 'fixture-unapproved-prerequisite' };
  const originalRead = captureMethod(HostStateStore.prototype, 'readFinalAssurance');
  const originalTransition = captureMethod(HostStateStore.prototype, 'projectLifecycleTransition');

  const swap = spyOn(HostStateStore.prototype, 'readFinalAssurance').mockImplementationOnce(function (
    this: HostStateStore,
    ...args: Parameters<typeof originalRead>
  ) {
    writeFileSync(prerequisitePath, JSON.stringify(replacement));

    return originalRead.apply(this, args);
  });

  const restore = spyOn(HostStateStore.prototype, 'projectLifecycleTransition').mockImplementation(function (
    this: HostStateStore,
    ...args: Parameters<typeof originalTransition>
  ) {
    writeFileSync(prerequisitePath, approvedBytes);

    return originalTransition.apply(this, args);
  });

  let applied: Awaited<ReturnType<typeof prepare>>;

  try {
    applied = await prepare();
    expect(swap).toHaveBeenCalled();
    expect(restore).toHaveBeenCalled();
  } finally {
    swap.mockRestore();
    restore.mockRestore();
    writeFileSync(prerequisitePath, approvedBytes);
  }

  return { applied, approvedDigest };
}

test('exact expired-owner consent prepares assurance and preserves execution ownership', async () => {
  const f = await createFailedFinalCorrectionFixture('passing');
  let completed = false;
  let failure: { error: unknown } | undefined;

  try {
    const pending = pendingRequest(f);
    const { before, lease, journal, readRows, expiresAt } = pending;
    const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(expiresAt) + 1);

    try {
      const { prepare, requestDigest, decisionRef } = await inspectConsent(pending);
      await expectReconciliationDenial(pending, prepare);
      const { applied, approvedDigest } = await applyWithPrerequisiteSwap(pending, prepare);
      expect(applied).toMatchObject({
        status: 'terminal_assurance_prepared',
        rights_granted: false,
        runtime_acceptance: false,
      });
      assert.ok(
        applied !== null &&
          isObjectValue(applied) &&
          'assurance' in applied &&
          'decisionRef' in applied &&
          'requestDigest' in applied,
      );
      expect(applied.requestDigest).toEqual(requestDigest);
      expect(applied.decisionRef).toEqual(decisionRef);
      const assurance = f.store.readFinalAssurance(f.identity, 1);
      assert.ok(assurance);
      expect(assurance.version.revision).toBe(1);
      expect(applied.assurance).toEqual(assurance);
      const after = f.store.readWorkSessionSnapshot(f.identity, 1);
      expect(after.host.work?.lifecycle.phase).toBe('VERIFY');
      expect(
        after.host.work?.lifecycle.references.some(
          ({ kind, sha256 }) => kind === 'platform_knowledge' && sha256 === approvedDigest,
        ),
      ).toBe(true);
      expect(after.host.work?.lease).toEqual(lease);
      expect(after.host.ledger?.tickets).toEqual(before.host.ledger?.tickets);
      expect(after.host.ledger?.claims).toEqual(before.host.ledger?.claims);
      expect(after.journal).toEqual(journal);
      assert.ok(after.host.workVersion && after.host.ledgerVersion);
      const appliedRows = readRows();
      await assert.rejects(prepare(), /state compare-and-swap conflict/u);
      expect(() =>
        f.store.compareAndSwapFinalAssurance({
          identity: f.identity,
          attempt: 1,
          expected: assurance.version,
          expectedWork: after.host.workVersion!,
          expectedLedger: after.host.ledgerVersion!,
          next: assurance.state,
        }),
      ).toThrow('final assurance lease expired');
      expect(readRows()).toEqual(appliedRows);
    } finally {
      clock.mockRestore();
    }

    completed = true;
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          f.close(completed);

          return undefined;
        },
      ],
      failure,
    );
  }
}, 60_000);
