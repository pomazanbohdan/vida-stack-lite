import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { coordinationLedgerJson, type CoordinationLedger } from '../../src/contracts/envelopes.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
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
      previewJournal: () => ownerRecoveryPreviewJournal(ownerRecoveryContext),
      previewRequest: (initial, journal) => ownerRecoveryPreviewRequest(ownerRecoveryContext, initial, journal),
      persist: (journal) => persistJournalFixture(ownerRecoveryContext, journal),
    },
  };

  const { initial, journal, request } = await unknownReadonlyFixture(context, true);
  const paused = suspendPresent(request);

  return { initial, journal, paused };
}

type Paused = Awaited<ReturnType<typeof pausedWork>>;

function writeActiveLedger(ledger: CoordinationLedger) {
  const payload = coordinationLedgerJson(ledger);

  database
    .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger'")
    .run(ledger.revision, payload, sha256Hex(payload), ledger.workspace_id);
}

/** Fixture for the rollover commit, which has no Source writer yet: archive, locator and empty successor. */
function rollOver({ journal, paused }: Paused) {
  const closed = paused.ledger;
  const ticket = firstOf(closed.tickets, 'paused ticket');
  const release = firstOf(closed.operations, 'pause release');
  const bytes = coordinationLedgerJson(closed);
  const archive = { workspace_id: closed.workspace_id, revision: closed.revision, digest: sha256Hex(bytes) };

  const successor: CoordinationLedger = {
    ...closed,
    revision: closed.revision + 1,
    tickets: [],
    claims: [],
    operations: [],
  };

  const receipt = {
    schema: 'LedgerRolloverReceipt/v1',
    workspace_id: closed.workspace_id,
    operation_id: 'rollover-fixture',
    start_head: { revision: archive.revision, digest: archive.digest },
    archived_head: { revision: archive.revision, digest: archive.digest },
    new_head: { revision: successor.revision, digest: sha256Hex(coordinationLedgerJson(successor)) },
    maintenance_generation: 1,
  };

  const locator = {
    schema: 'PausedReleaseArchiveLocator/v1',
    identity,
    attempt: 1,
    run_id: paused.work.execution.run_id!,
    work_version: paused.workVersion,
    journal_version: journal.version,
    ticket_id: ticket.ticket_id,
    claim_id: ticket.claim_ids[0]!,
    release_operation_id: release.operation_id,
    operation_id: receipt.operation_id,
    archive,
  };

  installLedgerRolloverSchemaOnCopy(database, sha256Hex(database.serialize()));
  database
    .query('INSERT INTO agent_host_ledger_archive VALUES (?,?,?,?,?,?,?)')
    .run(
      archive.workspace_id,
      archive.revision,
      archive.digest,
      receipt.operation_id,
      Buffer.from(bytes),
      canonicalJson(receipt),
      canonicalJsonDigest(receipt),
    );
  database
    .query('INSERT INTO agent_host_ledger_archive_locator VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(
      archive.workspace_id,
      'paused_release',
      identity.work_id,
      1,
      locator.run_id,
      paused.work.revision,
      receipt.operation_id,
      archive.revision,
      archive.digest,
      canonicalJson(locator),
      canonicalJsonDigest(locator),
    );
  writeActiveLedger(successor);

  return { locator, successor, ticket };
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
  const { successor, ticket } = rollOver(paused);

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
  rollOver(paused);
  database.exec('DELETE FROM agent_host_ledger_archive_locator');

  expectRefusalWithoutEffects(paused, /no exact owner-attributed released ticket is available/u);
});

test('paused resume refuses a locator of another pause, ticket or rollover without effects', async () => {
  const paused = await pausedWork();
  const { locator } = rollOver(paused);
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
  const { successor, ticket } = rollOver(paused);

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
