import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import type { CoordinationLedger } from '../../src/contracts/envelopes.ts';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import { openHostStateDatabase, type HostStateStore, type StateVersion as Version } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { suspendPresent } from '../helpers/continuation-fixture.ts';
import {
  firstOf,
  identity,
  invokeUnknownFunction,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  root,
  sourceLeaseConfig,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import {
  ownerRecoveryPreviewJournal,
  ownerRecoveryPreviewRequest,
  type OwnerRecoveryContext,
  persistJournalFixture,
} from '../helpers/owner-recovery-fixture.ts';
import {
  acquireRolloverFence,
  rolloverStore,
  withWriterHandoffs,
  writeFixtureLedger,
} from '../helpers/ledger-rollover-fixture.ts';
import { type ReadonlyReleaseContext, unknownReadonlyFixture } from '../helpers/readonly-release-fixture.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

registerHostStateFixtureHooks({
  getStore: () => store,
  setStore: (value) => {
    store = value;
  },
  getDatabase: () => database,
  setDatabase: (value) => {
    database = value;
  },
  getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
  setPreserveHostFixtureRoot: (value) => {
    preserveHostFixtureRoot = value;
  },
});

const ownerRecoveryContext: OwnerRecoveryContext = {
  get store() {
    return store;
  },
  get identity() {
    return identity;
  },
  get root() {
    return root;
  },
  get database() {
    return database;
  },
  get workspace() {
    return workspace;
  },
};

async function pausedWork() {
  const context: ReadonlyReleaseContext = {
    store,
    identity,
    root,
    sourceLeaseConfig,
    ownerRecovery: {
      previewJournal: () => {
        // The real Host reads this Journal back during rollover, so its action identity must be canonical.
        const preview = ownerRecoveryPreviewJournal(ownerRecoveryContext);

        firstOf(preview.state.items, 'preview item').request.action_id = 'a'.repeat(64);

        return preview;
      },
      previewRequest: (initial, journal) => ownerRecoveryPreviewRequest(ownerRecoveryContext, initial, journal),
      persist: (journal) => persistJournalFixture(ownerRecoveryContext, journal),
    },
  };

  const { initial, journal, request } = await unknownReadonlyFixture(context, true);
  const paused = suspendPresent(request);

  return { initial, journal, paused };
}

type Paused = Awaited<ReturnType<typeof pausedWork>>;

const writeActiveLedger = (ledger: CoordinationLedger) => writeFixtureLedger(database, ledger);

function assertLocator(
  value: unknown,
): asserts value is { readonly work_version: Version; readonly journal_version: Version } {
  expect(value).toMatchObject({ schema: 'PausedReleaseArchiveLocator/v1' });
}

function installSchema() {
  installLedgerRolloverSchemaOnCopy(database, sha256Hex(database.serialize()));
}

/** Disposable fixture: the rollover commit under a real held fence, then release and reopen. */
function rollOver({ paused }: Paused, operationId = 'rollover-fixture') {
  const maintenance = rolloverStore(database, identity.project_ids);
  const receipt = acquireRolloverFence(maintenance, operationId, identity.project_ids);
  const rollover = maintenance.commitLedgerRollover(receipt, paused.ledgerVersion);
  const row = database.query<{ payload: string }, []>('SELECT payload FROM agent_host_ledger_archive_locator').get();

  const locator: unknown = JSON.parse(row!.payload);
  assertLocator(locator);

  return { maintenance, receipt, rollover, locator };
}

async function rolledOver(paused: Paused) {
  installSchema();
  const result = rollOver(paused);

  await result.maintenance.releaseMaintenanceFence(result.receipt);

  const successor = readPresentSnapshot(result.maintenance, identity).ledger;

  return { ...result, successor, ticket: firstOf(paused.paused.ledger.tickets, 'paused ticket') };
}

function resume({ initial, journal, paused }: Paused) {
  const current = readPresentSnapshot(store, identity);

  return invokeUnknownFunction(resumePausedLocalWork, undefined, [
    {
      store,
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
  const before = database.serialize();

  expect(() => resume(paused)).toThrow(message);
  expect(database.serialize()).toEqual(before);
}

test('paused resume reacquires rights from the exact archived release under active CAS', async () => {
  const paused = await pausedWork();
  const { successor, ticket } = await rolledOver(paused);

  expect(resume(paused)).toMatchObject({ status: 'resumed' });
  const host = readPresentSnapshot(store, identity);

  expect(host.ledger.revision).toBe(successor.revision + 1);
  expect(host.ledger.next_sequence).toBe(successor.next_sequence + 1);
  expect(host.ledger.tickets).toEqual([
    expect.objectContaining({
      status: 'active',
      sequence: successor.next_sequence,
      exclusive_resources: ticket.exclusive_resources,
    }),
  ]);
  expect(host.ledger.claims.map((claim) => claim.status)).toEqual(['active']);
});

test('paused resume refuses a missing locator for an archived release without effects', async () => {
  const paused = await pausedWork();
  await rolledOver(paused);
  database.exec('DELETE FROM agent_host_ledger_archive_locator');

  expectRefusalWithoutEffects(paused, /no exact owner-attributed released ticket is available/u);
});

test('paused resume refuses a locator of another pause, ticket or rollover without effects', async () => {
  const paused = await pausedWork();
  const { locator } = await rolledOver(paused);
  const write = database.query('UPDATE agent_host_ledger_archive_locator SET payload=?,digest=?');

  for (const [drift, message] of [
    [{ journal_version: { ...locator.journal_version, digest: 'd'.repeat(64) } }, /locator differs/u],
    [{ work_version: { ...locator.work_version, digest: 'd'.repeat(64) } }, /locator differs/u],
    [{ identity: { ...identity, project_ids: ['foreign'] } }, /locator differs/u],
    [{ operation_id: 'foreign-rollover' }, /locator differs/u],
    [{ ticket_id: 'foreign-ticket' }, /no exact owner-attributed released ticket is available/u],
    [{ claim_id: 'foreign-claim' }, /locator differs/u],
    [{ release_operation_id: 'foreign-release' }, /locator differs/u],
  ] as const) {
    const payload = canonicalJson({ ...locator, ...drift });
    write.run(payload, sha256Hex(payload));
    expectRefusalWithoutEffects(paused, message);
  }

  write.run(canonicalJson(locator), 'd'.repeat(64));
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

function rolloverRows() {
  return {
    archive: database.query('SELECT * FROM agent_host_ledger_archive').all(),
    locator: database.query('SELECT * FROM agent_host_ledger_archive_locator').all(),
    state: database.query('SELECT * FROM agent_host_state ORDER BY kind,id').all(),
  };
}

test('rollover commits archive, locator and empty successor, and repeats without a second write', async () => {
  const paused = await pausedWork();
  installSchema();
  const closed = paused.paused.ledger;
  const { maintenance, receipt, rollover, locator } = rollOver(paused);
  const committed = rolloverRows();

  expect(() =>
    maintenance.commitLedgerRollover({ ...receipt, token: crypto.randomUUID() }, paused.paused.ledgerVersion),
  ).toThrow(/forged/u);
  expect(() => maintenance.assertMaintenanceFence(receipt)).toThrow(/forged/u);
  expect(() => maintenance.acquireMaintenanceFenceWithRecordedToken(receipt.fence.binding, receipt.token)).toThrow(
    /forged/u,
  );
  expect(maintenance.commitLedgerRollover(receipt, paused.paused.ledgerVersion)).toEqual(rollover);
  expect(rolloverRows()).toEqual(committed);
  await maintenance.releaseMaintenanceFence(receipt);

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
  expect(rolloverRows().archive).toEqual(committed.archive);
});

test('rollover rolls every row back when a write inside the commit fails', async () => {
  const paused = await pausedWork();
  installSchema();
  const maintenance = rolloverStore(database, identity.project_ids);
  const receipt = acquireRolloverFence(maintenance, 'interrupted', identity.project_ids);
  const head = paused.paused.ledgerVersion;
  const pending = () => database.query('SELECT * FROM agent_host_ledger_rollover_pending').all();
  const before = rolloverRows();
  const racingRelease = maintenance.releaseMaintenanceFence(receipt);

  for (const [name, event] of [
    ['fault_locator', 'BEFORE INSERT ON agent_host_ledger_archive_locator'],
    ['fault_ledger', 'BEFORE UPDATE ON agent_host_state'],
    ['fault_pending', 'BEFORE DELETE ON agent_host_ledger_rollover_pending'],
  ] as const) {
    database.exec(`CREATE TEMP TRIGGER ${name} ${event} BEGIN SELECT RAISE(ABORT, '${name}'); END`);

    expect(() => maintenance.commitLedgerRollover(receipt, head)).toThrow(name);
    expect(rolloverRows()).toEqual(before);
    database.exec(`DROP TRIGGER temp.${name}`);
    expect(pending()).toHaveLength(1);
  }

  const intent = pending();
  await expect(racingRelease).rejects.toThrow(/rollover pending/i);
  expect(JSON.stringify(intent)).not.toContain(receipt.token);
  await expect(maintenance.releaseMaintenanceFence(receipt)).rejects.toThrow(/rollover pending/i);
  expect(() => maintenance.consumerMigrationState(receipt, 'baseline', () => {})).toThrow(/rollover pending/i);
  expect(() => maintenance.commitLedgerRollover({ ...receipt, token: crypto.randomUUID() }, head)).toThrow(/forged/);
  const row = database.query<{ payload: string }, []>('SELECT payload FROM agent_host_ledger_rollover_pending').get()!;
  const changed = row.payload.replace('interrupted', 'different');
  expect(changed).not.toBe(row.payload);
  const replace = database.query('UPDATE agent_host_ledger_rollover_pending SET payload=?, digest=?');
  replace.run(changed, sha256Hex(changed));
  const mismatched = pending();
  expect(() => maintenance.commitLedgerRollover(receipt, head)).toThrow(/rollover pending record/i);
  expect(pending()).toEqual(mismatched);
  expect(rolloverRows()).toEqual(before);
  replace.run(row.payload, sha256Hex(row.payload));
  expect(pending()).toEqual(intent);
  expect(rolloverRows()).toEqual(before);

  const reopened = openHostStateDatabase(root, 'authority.db', workspace);

  try {
    const recovery = rolloverStore(reopened, identity.project_ids);
    const { binding } = receipt.fence;
    const prior = recovery.preflightLedgerRolloverFence(binding);
    const resumed = recovery.acquireLedgerRolloverFence(binding, receipt.token, prior);
    const result = recovery.commitLedgerRollover(resumed, head);
    expect(pending()).toEqual([]);
    expect(rolloverRows().archive).toHaveLength(1);
    expect(rolloverRows().locator).toHaveLength(1);
    await recovery.releaseMaintenanceFence(resumed);
    expect(maintenance.commitLedgerRollover(receipt, head)).toEqual(result);
    database
      .query('INSERT INTO agent_host_ledger_rollover_pending VALUES (?,?,?,?)')
      .run(workspace, head.revision, row.payload, sha256Hex(row.payload));
    expect(() => maintenance.commitLedgerRollover(receipt, head)).toThrow(/rollover pending/i);
  } finally {
    closeWorkspaceDatabaseWithAdmission(reopened);
  }
});

test('rollover refuses a stale Ledger version, an ambiguous pause and an unlinked pause', async () => {
  const paused = await pausedWork();
  installSchema();
  const maintenance = rolloverStore(database, identity.project_ids);
  const receipt = acquireRolloverFence(maintenance, 'refused', identity.project_ids);
  const closed = paused.paused.ledger;
  const ticket = firstOf(closed.tickets, 'paused ticket');
  const claim = firstOf(closed.claims, 'paused claim');
  const release = firstOf(closed.operations, 'pause release');

  const refuse = (message: RegExp, version: { revision: number; digest: string }) => {
    const before = rolloverRows();

    expect(() => maintenance.commitLedgerRollover(receipt, version)).toThrow(message);
    expect(rolloverRows()).toEqual(before);
    expect(database.query('SELECT * FROM agent_host_ledger_rollover_pending').all()).toEqual([]);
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
  installSchema();
  const maintenance = rolloverStore(database, identity.project_ids);
  const receipt = acquireRolloverFence(maintenance, 'writer-chain', identity.project_ids);

  for (const index of [0, 1, 2, 3, 4]) {
    const operations = chain.operations.map((operation, i) =>
      i === index ? { ...operation, operation_id: operation.operation_id + '-drift' } : operation,
    );

    const version = writeActiveLedger({ ...chain, operations });
    const before = rolloverRows();

    expect(() => maintenance.commitLedgerRollover(receipt, version)).toThrow(/exactly one released ticket/);
    expect(rolloverRows()).toEqual(before);
  }

  const head = writeActiveLedger(chain);
  maintenance.commitLedgerRollover(receipt, head);
  await maintenance.releaseMaintenanceFence(receipt);
  expect(resume(paused)).toMatchObject({ status: 'resumed' });
});

test('a later rollover keeps the exact earlier locator of a still paused Work', async () => {
  const paused = await pausedWork();
  const { locator, receipt: prior, rollover } = await rolledOver(paused);
  const before = rolloverRows();
  const maintenance = rolloverStore(database, identity.project_ids);
  const next = { ...prior.fence.binding, operation_id: 'rollover-later' };
  const released = maintenance.readMaintenanceFence();
  const wrongToken = { ...prior, token: crypto.randomUUID() };

  expect(() => maintenance.preflightLedgerRolloverFence(next)).toThrow(/previous held receipt and token required/u);
  expect(() => maintenance.preflightLedgerRolloverFence(next, wrongToken)).toThrow(/forged/u);
  const digest = maintenance.preflightLedgerRolloverFence(next, prior);
  const token = crypto.randomUUID();

  const rewrite = database.query('UPDATE agent_host_ledger_archive SET receipt_payload=?,receipt_digest=?');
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

  const current = database
    .query<{ revision: number; digest: string }, []>("SELECT revision,digest FROM agent_host_state WHERE kind='ledger'")
    .get()!;

  const write = database.query('UPDATE agent_host_ledger_archive_locator SET payload=?, digest=?');

  for (const field of ['ticket_id', 'claim_id', 'release_operation_id']) {
    const changed = canonicalJson({ ...locator, [field]: 'substituted' });

    write.run(changed, sha256Hex(changed));
    const altered = rolloverRows();

    expect(() => maintenance.commitLedgerRollover(receipt, current)).toThrow(/locator differs/u);
    expect(database.query('SELECT * FROM agent_host_ledger_rollover_pending').all()).toEqual([]);
    expect(rolloverRows()).toEqual(altered);
  }

  const original = canonicalJson(locator);
  write.run(original, sha256Hex(original));
  const wrong = canonicalJson({ ...locator, claim_id: 'substituted-claim' });
  database.exec('CREATE TEMP TABLE replacement (payload TEXT, digest TEXT)');
  database.query('INSERT INTO replacement VALUES (?,?)').run(wrong, sha256Hex(wrong));
  database.exec(`CREATE TEMP TRIGGER substitute_locator AFTER INSERT ON agent_host_ledger_archive
    BEGIN
      UPDATE agent_host_ledger_archive_locator SET (payload,digest)=(SELECT payload,digest FROM replacement);
    END`);

  expect(() => maintenance.commitLedgerRollover(receipt, current)).toThrow(/locator differs/u);
  expect(rolloverRows()).toEqual(before);
  database.exec('DROP TRIGGER temp.substitute_locator');
  database.exec(`CREATE TEMP TRIGGER remove_successor AFTER UPDATE ON agent_host_state
    WHEN NEW.kind='ledger' BEGIN
      DELETE FROM agent_host_state WHERE workspace_id=NEW.workspace_id AND kind='ledger' AND id='shared';
    END`);

  expect(() => maintenance.commitLedgerRollover(receipt, current)).toThrow(/compare-and-swap/u);
  expect(rolloverRows()).toEqual(before);
  database.exec('DROP TRIGGER temp.remove_successor');
  maintenance.commitLedgerRollover(receipt, current);
  await maintenance.releaseMaintenanceFence(receipt);

  expect(() => maintenance.preflightLedgerRolloverFence(prior.fence.binding, receipt)).toThrow(/already committed/u);
  expect(maintenance.commitLedgerRollover(prior, paused.paused.ledgerVersion)).toEqual(rollover);
  expect(rolloverRows().archive).toHaveLength(2);
  expect(rolloverRows().locator).toEqual(before.locator);
  expect(resume(paused)).toMatchObject({ status: 'resumed' });

  const third = { ...next, operation_id: 'third' };
  const old = canonicalJson(released);

  database
    .query('UPDATE agent_host_maintenance SET revision=?,payload=?,digest=?')
    .run(released!.revision, old, sha256Hex(old));
  expect(() => maintenance.preflightLedgerRolloverFence(third, prior)).toThrow(/newer archive/u);
  expect(() => maintenance.acquireLedgerRolloverFence(third, crypto.randomUUID(), digest, prior)).toThrow(
    /newer archive/u,
  );
  database.exec('DELETE FROM agent_host_maintenance');
  expect(() => maintenance.preflightLedgerRolloverFence(third)).toThrow(/fence missing/u);
});
