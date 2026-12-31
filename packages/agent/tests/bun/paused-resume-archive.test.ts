import { expect, test } from 'bun:test';
import { registerHostStateFixture } from '../helpers/host-state-fixture.ts';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import type { CoordinationLedger } from '../../src/contracts/envelopes.ts';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import { openHostStateDatabase } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { suspendPresent } from '../helpers/continuation-fixture.ts';
import {
  firstOf,
  identity,
  invokeUnknownFunction,
  readPresentSnapshot,
  reconciliationBinding,
  root,
  sourceLeaseConfig,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import {
  beginFixtureRollover,
  publishFixtureRollover,
  assertMissingArchiveRefused,
  assertPendingArtifactDenied,
  assertStaleIntentRefusals,
  readRolloverRows,
  assertReacquiredRights,
  pendingRolloverRows,
  interruptRolloverPublication,
  rolloverStore,
  withWriterHandoffs,
  writeFixtureLedger,
} from '../helpers/ledger-rollover-fixture.ts';
import { archiveReadonlyFixture, readonlyReleaseContext } from '../helpers/readonly-release-fixture.ts';

const suite = registerHostStateFixture();

async function pausedWork() {
  const { store, database } = suite;
  const context = readonlyReleaseContext({ store, database, identity, root, workspace, sourceLeaseConfig });
  const { initial, journal, request } = await archiveReadonlyFixture(context);
  const paused = suspendPresent(request);

  return { initial, journal, paused };
}

type Paused = Awaited<ReturnType<typeof pausedWork>>;

const writeActiveLedger = (ledger: CoordinationLedger) => writeFixtureLedger(suite.database, ledger);

const beginRollover = (operationId: string) => beginFixtureRollover(suite.database, identity.project_ids, operationId);

const rollOver = ({ paused }: Paused) =>
  publishFixtureRollover(suite.database, identity.project_ids, paused.ledgerVersion);

async function rolledOver(paused: Paused) {
  const result = rollOver(paused);

  await result.maintenance.releaseMaintenanceFence(result.receipt);

  const successor = readPresentSnapshot(result.maintenance, identity).ledger;

  return { ...result, successor, ticket: firstOf(paused.paused.ledger.tickets, 'paused ticket') };
}

function resume({ initial, journal, paused }: Paused) {
  const current = readPresentSnapshot(suite.store, identity);

  return invokeUnknownFunction(resumePausedLocalWork, undefined, [
    {
      store: suite.store,
      ledger: { resume: () => journal },
      identity,
      attempt: 1,
      expectedWork: paused.workVersion,
      expectedLedger: current.ledgerVersion,
      expectedJournal: journal.version,
      nativeSessionHandle: 'thread',
      configDigest: initial.work.binding.config_digest,
      sourceDigest: initial.work.binding.work_source_revision,
    },
  ]);
}

function expectRefusalWithoutEffects(paused: Paused, message: RegExp) {
  const before = suite.database.serialize();

  expect(() => resume(paused)).toThrow(message);
  expect(suite.database.serialize()).toEqual(before);
}

function writeLocator(payload: string, digest = sha256Hex(payload)) {
  const write = suite.database.query('UPDATE agent_host_ledger_archive_locator SET payload=?,digest=?');
  expect(write.run(payload, digest).changes).toBe(1);
}

test('paused resume denies a foreign release decision before reacquiring rights', async () => {
  const paused = await pausedWork();
  const ledger = paused.paused.ledger;

  const operations = ledger.operations.map((op) =>
    op.kind === 'release' ? { ...op, decided_by: 'foreign-thread' } : op,
  );

  writeActiveLedger({ ...ledger, operations });
  expectRefusalWithoutEffects(paused, /released owner provenance differs/u);
  writeActiveLedger(ledger);
  expect(resume(paused)).toMatchObject({ status: 'resumed' });
});

function assertResumedOwner(paused: Paused, successor: CoordinationLedger) {
  expect(resume(paused)).toMatchObject({ status: 'resumed' });
  const host = readPresentSnapshot(suite.store, identity);

  assertReacquiredRights(host.ledger, successor, firstOf(paused.paused.ledger.tickets, 'paused ticket'));
}

test('paused resume reacquires rights from the exact archived release under active CAS', async () => {
  const paused = await pausedWork();
  const { successor } = await rolledOver(paused);
  const version = paused.paused.workVersion;
  const stale = { ...paused.paused, workVersion: { ...version, revision: version.revision + 1 } };
  expectRefusalWithoutEffects({ ...paused, paused: stale }, /exact paused owner CAS tuple changed/);

  assertResumedOwner(paused, successor);
});

test('paused resume refuses a missing locator for an archived release without effects', async () => {
  const paused = await pausedWork();
  await rolledOver(paused);
  suite.database.exec('DELETE FROM agent_host_ledger_archive_locator');

  expectRefusalWithoutEffects(paused, /no exact owner-attributed released ticket is available/u);
});

test('paused resume refuses a locator of another pause, ticket or rollover without effects', async () => {
  const paused = await pausedWork();
  const { locator } = await rolledOver(paused);

  for (const [drift, message] of [
    [{ journal_version: { ...locator.journal_version, digest: 'd'.repeat(64) } }, /locator differs/u],
    [{ work_version: { ...locator.work_version, digest: 'd'.repeat(64) } }, /locator differs/u],
    [{ identity: { ...identity, project_ids: ['foreign'] } }, /locator differs/u],
    [{ operation_id: 'foreign-rollover' }, /locator differs/u],
    [{ ticket_id: 'foreign-ticket' }, /no exact owner-attributed released ticket is available/u],
    [{ claim_id: 'foreign-claim' }, /locator differs/u],
    [{ release_operation_id: 'foreign-release' }, /locator differs/u],
  ] as const) {
    writeLocator(canonicalJson({ ...locator, ...drift }));
    expectRefusalWithoutEffects(paused, message);
  }

  writeLocator(canonicalJson(locator), 'd'.repeat(64));
  expectRefusalWithoutEffects(paused, /locator differs/u);
});

test('paused resume keeps the contender check on the active Ledger', async () => {
  const paused = await pausedWork();
  const { successor, ticket } = await rolledOver(paused);

  writeActiveLedger({
    ...successor,
    next_sequence: successor.next_sequence + 1,
    tickets: [
      {
        ...ticket,
        ticket_id: 'live-contender',
        work_id: 'competing-work',
        thread_id: 'competing-thread',
        sequence: successor.next_sequence,
        status: 'queued',
        claim_ids: [],
        active_resources: [],
        blocked_resources: [...ticket.exclusive_resources],
        expires_at: null,
      },
    ],
  });

  expectRefusalWithoutEffects(paused, /overlapping earlier owner must be queued or reconciled/u);
});

const rolloverRows = () => readRolloverRows(suite.database);

test('rollover commits archive, locator and empty successor, and repeats without a second write', async () => {
  const paused = await pausedWork();
  const closed = paused.paused.ledger;
  installLedgerRolloverSchemaOnCopy(suite.database, sha256Hex(suite.database.serialize()));
  suite.database.query('INSERT INTO agent_host_ledger_drain VALUES (?), (?)').run(workspace, 'b'.repeat(64));

  const drain = () =>
    suite.database.query('SELECT workspace_id FROM agent_host_ledger_drain ORDER BY workspace_id').all();

  const { maintenance, receipt, rollover, locator } = rollOver(paused);
  const committed = rolloverRows();
  await assertMissingArchiveRefused(suite.database, maintenance, receipt, paused.paused.ledgerVersion);

  expect(() =>
    maintenance.commitLedgerRollover({ ...receipt, token: crypto.randomUUID() }, paused.paused.ledgerVersion),
  ).toThrow(/forged/u);
  expect(() => maintenance.assertMaintenanceFence(receipt)).toThrow(/forged/u);
  expect(() => maintenance.acquireMaintenanceFenceWithRecordedToken(receipt.fence.binding, receipt.token)).toThrow(
    /forged/u,
  );
  expect(maintenance.commitLedgerRollover(receipt, paused.paused.ledgerVersion)).toEqual(rollover);
  expect(rolloverRows()).toEqual(committed);
  expect(drain()).toEqual([{ workspace_id: workspace }, { workspace_id: 'b'.repeat(64) }]);
  await maintenance.releaseMaintenanceFence(receipt);
  expect(drain()).toEqual([{ workspace_id: 'b'.repeat(64) }]);

  expect(readPresentSnapshot(maintenance, identity).ledger).toMatchObject({
    revision: closed.revision + 1,
    open_generation: closed.open_generation + 1,
    next_sequence: closed.next_sequence,
    tickets: [],
    claims: [],
    operations: [],
  });
  expect(locator).toMatchObject({
    work_version: paused.paused.workVersion,
    journal_version: paused.journal.version,
    ticket_id: closed.tickets[0]!.ticket_id,
    operation_id: rollover.operation_id,
    archive: { revision: closed.revision, digest: paused.paused.ledgerVersion.digest },
  });

  expect(maintenance.commitLedgerRollover(receipt, paused.paused.ledgerVersion)).toEqual(rollover);
  expect(rolloverRows()).toEqual(committed);
});

test('paused resume reacquires one owner after interrupted publication and connection loss', async () => {
  const paused = await pausedWork();
  const { maintenance, receipt } = beginRollover('resume-after-reopen');
  const head = paused.paused.ledgerVersion;
  const interrupted = openHostStateDatabase(root, 'authority.db', workspace);

  try {
    const writer = rolloverStore(interrupted, identity.project_ids);

    await interruptRolloverPublication(interrupted, writer, receipt, head);
  } finally {
    closeWorkspaceDatabaseWithAdmission(interrupted);
  }

  expect(pendingRolloverRows(suite.database)).toHaveLength(1);
  expect(rolloverRows().archive).toHaveLength(0);
  expectRefusalWithoutEffects(paused, /maintenance|rollover pending/i);
  const recovered = maintenance.commitLedgerRollover(receipt, head);
  await maintenance.releaseMaintenanceFence(receipt);
  expect(maintenance.commitLedgerRollover(receipt, head)).toEqual(recovered);
  expect(pendingRolloverRows(suite.database)).toEqual([]);
  const rows = rolloverRows();
  expect(rows.archive).toHaveLength(1);
  expect(rows.locator).toHaveLength(1);
  assertResumedOwner(paused, readPresentSnapshot(suite.store, identity).ledger);
});

test('rollover rolls every row back when a write inside the commit fails', async () => {
  const paused = await pausedWork();
  const { maintenance, receipt } = beginRollover('interrupted');
  const head = paused.paused.ledgerVersion;
  const payload = await interruptRolloverPublication(suite.database, maintenance, receipt, head);
  const reopened = openHostStateDatabase(root, 'authority.db', workspace);

  try {
    const recovery = rolloverStore(reopened, identity.project_ids);
    const { binding } = receipt.fence;
    const prior = recovery.preflightLedgerRolloverFence(binding);
    const resumed = recovery.acquireLedgerRolloverFence(binding, receipt.token, prior);
    const result = recovery.commitLedgerRollover(resumed, head);
    expect(pendingRolloverRows(suite.database)).toEqual([]);
    const recovered = rolloverRows();
    expect(recovered.archive).toHaveLength(1);
    expect(recovered.locator).toHaveLength(1);
    await recovery.releaseMaintenanceFence(resumed);
    expect(maintenance.commitLedgerRollover(receipt, head)).toEqual(result);

    const gate = reconciliationBinding(paused.paused);
    const denied = () => expectRefusalWithoutEffects(paused, /rollover pending/i);
    assertStaleIntentRefusals(suite.database, maintenance, receipt, gate, head, payload, denied);
    await assertPendingArtifactDenied(suite.database, root, identity);
  } finally {
    closeWorkspaceDatabaseWithAdmission(reopened);
  }
});

test('rollover refuses a stale Ledger version, an ambiguous pause and an unlinked pause', async () => {
  const paused = await pausedWork();
  const closed = paused.paused.ledger;
  const ticket = firstOf(closed.tickets, 'paused ticket');
  const claim = firstOf(closed.claims, 'paused claim');
  const release = firstOf(closed.operations, 'pause release');

  const refuse = (message: RegExp, version: { revision: number; digest: string }) => {
    const { maintenance, receipt } = beginRollover('refused');
    const before = rolloverRows();

    expect(() => maintenance.commitLedgerRollover(receipt, version)).toThrow(message);
    expect(rolloverRows()).toEqual(before);
    expect(suite.database.query('SELECT * FROM agent_host_ledger_rollover_pending').all()).toEqual([]);
    suite.database.exec('DELETE FROM main.agent_host_maintenance');
  };

  refuse(/compare-and-swap/u, { ...paused.paused.ledgerVersion, digest: 'd'.repeat(64) });

  const ambiguous = writeActiveLedger({
    ...closed,
    next_sequence: closed.next_sequence + 1,
    tickets: [
      ticket,
      { ...ticket, ticket_id: 'second-release', sequence: closed.next_sequence, claim_ids: ['second-claim'] },
    ],
    claims: [claim, { ...claim, claim_id: 'second-claim', ticket_id: 'second-release' }],
    operations: [release, { ...release, operation_id: 'second-release-op', ticket_id: 'second-release' }],
  });

  refuse(/exactly one released ticket/u, ambiguous);
  const stale = { ...release, operation_id: 'session-release-' + '0'.repeat(40) };
  refuse(/exactly one released ticket/u, writeActiveLedger({ ...closed, operations: [stale] }));
  refuse(/exactly one released ticket/u, writeActiveLedger({ ...closed, operations: [] }));
});

test('rollover follows writer handoffs only to the Journal-bound pause', async () => {
  const paused = await pausedWork();
  const chain = withWriterHandoffs(paused.paused.ledger);

  for (const index of [0, 1, 2, 3, 4]) {
    const operations = chain.operations.map((operation, i) =>
      i === index ? { ...operation, operation_id: operation.operation_id + '-drift' } : operation,
    );

    const version = writeActiveLedger({ ...chain, operations });
    const { maintenance, receipt } = beginRollover('writer-chain');
    const before = rolloverRows();

    expect(() => maintenance.commitLedgerRollover(receipt, version)).toThrow(/exactly one released ticket/);
    expect(rolloverRows()).toEqual(before);
    suite.database.exec('DELETE FROM main.agent_host_maintenance');
  }

  const head = writeActiveLedger(chain);
  const { maintenance, receipt } = beginRollover('writer-chain');
  maintenance.commitLedgerRollover(receipt, head);
  await maintenance.releaseMaintenanceFence(receipt);
  expect(resume(paused)).toMatchObject({ status: 'resumed' });
});

test('a later rollover keeps the exact earlier locator of a still paused Work', async () => {
  const paused = await pausedWork();
  const { locator, receipt: prior, rollover } = await rolledOver(paused);
  const before = rolloverRows();
  const maintenance = rolloverStore(suite.database, identity.project_ids);
  const next = { ...prior.fence.binding, operation_id: 'rollover-later' };
  const released = maintenance.readMaintenanceFence();
  const wrongToken = { ...prior, token: crypto.randomUUID() };

  expect(() => maintenance.preflightLedgerRolloverFence(next)).toThrow(/previous held receipt and token required/u);
  expect(() => maintenance.preflightLedgerRolloverFence(next, wrongToken)).toThrow(/forged/u);
  const digest = maintenance.preflightLedgerRolloverFence(next, prior);
  const token = crypto.randomUUID();

  const rewrite = suite.database.query('UPDATE agent_host_ledger_archive SET receipt_payload=?,receipt_digest=?');
  const changedProof = canonicalJson({ ...rollover, held_fence_digest: '0'.repeat(64) });
  rewrite.run(changedProof, sha256Hex(changedProof));
  expect(() => maintenance.acquireLedgerRolloverFence(next, token, digest, prior)).toThrow(/forged/u);
  expect(() => maintenance.commitLedgerRollover(prior, paused.paused.ledgerVersion)).toThrow(/forged/u);
  const originalProof = canonicalJson(rollover);
  rewrite.run(originalProof, sha256Hex(originalProof));

  expect(() => maintenance.acquireLedgerRolloverFence(next, token, digest, wrongToken)).toThrow(/forged/u);
  expect(() => maintenance.acquireLedgerRolloverFence(next, token, null, prior)).toThrow(/changed/u);
  expect(maintenance.readMaintenanceFence()).toEqual(released);
  const receipt = maintenance.acquireLedgerRolloverFence(next, token, digest, prior);

  expect(receipt.fence.generation).toBe(prior.fence.generation + 1);

  const current = suite.database
    .query<{ revision: number; digest: string }, []>("SELECT revision,digest FROM agent_host_state WHERE kind='ledger'")
    .get()!;

  for (const field of ['ticket_id', 'claim_id', 'release_operation_id']) {
    writeLocator(canonicalJson({ ...locator, [field]: 'substituted' }));
    const altered = rolloverRows();

    expect(() => maintenance.commitLedgerRollover(receipt, current)).toThrow(/locator differs/u);
    expect(suite.database.query('SELECT * FROM agent_host_ledger_rollover_pending').all()).toEqual([]);
    expect(rolloverRows()).toEqual(altered);
  }

  writeLocator(canonicalJson(locator));
  const wrong = canonicalJson({ ...locator, claim_id: 'substituted-claim' });
  suite.database.exec('CREATE TEMP TABLE replacement (payload TEXT, digest TEXT)');
  suite.database.query('INSERT INTO replacement VALUES (?,?)').run(wrong, sha256Hex(wrong));
  suite.database.exec(`CREATE TEMP TRIGGER substitute_locator AFTER INSERT ON agent_host_ledger_archive
    BEGIN
      UPDATE agent_host_ledger_archive_locator SET (payload,digest)=(SELECT payload,digest FROM replacement);
    END`);

  expect(() => maintenance.commitLedgerRollover(receipt, current)).toThrow(/locator differs/u);
  expect(rolloverRows()).toEqual(before);
  suite.database.exec('DROP TRIGGER temp.substitute_locator');
  suite.database.exec(`CREATE TEMP TRIGGER remove_successor AFTER UPDATE ON agent_host_state
    WHEN NEW.kind='ledger' BEGIN
      DELETE FROM agent_host_state WHERE workspace_id=NEW.workspace_id AND kind='ledger' AND id='shared';
    END`);

  expect(() => maintenance.commitLedgerRollover(receipt, current)).toThrow(/compare-and-swap/u);
  expect(rolloverRows()).toEqual(before);
  suite.database.exec('DROP TRIGGER temp.remove_successor');
  maintenance.commitLedgerRollover(receipt, current);
  await maintenance.releaseMaintenanceFence(receipt);

  expect(() => maintenance.preflightLedgerRolloverFence(prior.fence.binding, receipt)).toThrow(/already committed/u);
  expect(maintenance.commitLedgerRollover(prior, paused.paused.ledgerVersion)).toEqual(rollover);
  const repeated = rolloverRows();
  expect(repeated.archive).toHaveLength(2);
  expect(repeated.locator).toEqual(before.locator);
  expect(resume(paused)).toMatchObject({ status: 'resumed' });

  const third = { ...next, operation_id: 'third' };
  const old = canonicalJson(released);

  suite.database
    .query('UPDATE agent_host_maintenance SET revision=?,payload=?,digest=?')
    .run(released!.revision, old, sha256Hex(old));
  expect(() => maintenance.preflightLedgerRolloverFence(third, prior)).toThrow(/newer archive/u);
  expect(() => maintenance.acquireLedgerRolloverFence(third, crypto.randomUUID(), digest, prior)).toThrow(
    /newer archive/u,
  );
  suite.database.exec('DELETE FROM agent_host_maintenance');
  expect(() => maintenance.preflightLedgerRolloverFence(third)).toThrow(/fence missing/u);
});

test('drain settlement skips a healthy Ledger and releases once across competing connections', async () => {
  const paused = await pausedWork();
  const { maintenance, receipt } = beginRollover('drain-race');
  const head = paused.paused.ledgerVersion;
  const settle = () => maintenance.settleLedgerDrain(receipt, head);
  expect(await settle()).toBeNull();
  expect(rolloverRows().archive).toHaveLength(0);
  expect(maintenance.readMaintenanceFence()).toEqual(receipt.fence);
  suite.database.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(workspace);
  const rival = openHostStateDatabase(root, 'authority.db', workspace);

  try {
    const other = rolloverStore(rival, identity.project_ids);
    const [first, second] = await Promise.all([settle(), other.settleLedgerDrain(receipt, head)]);
    expect(first?.operation_id).toBe('drain-race');
    expect(second).toEqual(first);
    expect(maintenance.readMaintenanceFence()).toMatchObject({
      status: 'released',
      revision: receipt.fence.revision + 1,
    });
    expect(rolloverRows().archive).toHaveLength(1);
    expect(await settle()).toEqual(first);
    expect(rolloverRows().archive).toHaveLength(1);
    assertResumedOwner(paused, readPresentSnapshot(suite.store, identity).ledger);
  } finally {
    closeWorkspaceDatabaseWithAdmission(rival);
  }
});

test('drain settlement recovers committed publication after release failure without another archive', async () => {
  const paused = await pausedWork();
  const { maintenance, receipt } = beginRollover('drain-recovery');
  const head = paused.paused.ledgerVersion;
  suite.database.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(workspace);
  suite.database.exec(
    "CREATE TEMP TRIGGER fail_release BEFORE DELETE ON agent_host_ledger_drain BEGIN SELECT RAISE(ABORT,'release failed'); END",
  );
  await Promise.resolve(expect(maintenance.settleLedgerDrain(receipt, head)).rejects.toThrow(/release failed/));
  suite.database.exec('DROP TRIGGER fail_release');
  suite.database.exec(
    'CREATE TEMP TRIGGER keep_stop AFTER DELETE ON agent_host_ledger_drain BEGIN INSERT INTO agent_host_ledger_drain VALUES (OLD.workspace_id); END',
  );
  await Promise.resolve(expect(maintenance.settleLedgerDrain(receipt, head)).rejects.toThrow(/drain marker remains/));
  suite.database.exec('DROP TRIGGER keep_stop');
  const committed = rolloverRows();
  expect(committed.archive).toHaveLength(1);
  expect(maintenance.readMaintenanceFence()).toEqual(receipt.fence);
  const reopened = openHostStateDatabase(root, 'authority.db', workspace);

  try {
    const recovery = rolloverStore(reopened, identity.project_ids);
    await Promise.resolve(
      expect(recovery.settleLedgerDrain({ ...receipt, token: crypto.randomUUID() }, head)).rejects.toThrow(/forged/),
    );
    expect(recovery.readMaintenanceFence()).toEqual(receipt.fence);
    expect((await recovery.settleLedgerDrain(receipt, head))?.operation_id).toBe('drain-recovery');
    expect(rolloverRows()).toEqual(committed);
    expect(suite.database.query('SELECT * FROM agent_host_ledger_drain').all()).toEqual([]);
    expect(recovery.readMaintenanceFence()?.status).toBe('released');
  } finally {
    closeWorkspaceDatabaseWithAdmission(reopened);
  }
});
