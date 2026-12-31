import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { CoordinationLedger } from '../src/contracts/envelopes.ts';
import { canonicalJson } from '../src/contracts/public-ingress.ts';
import { selectLinkedPausedLocalOwner } from '../src/orchestration/resume-paused-local-work.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { installLedgerRolloverSchemaOnCopy } from '../src/config/host-ledger-rollover-schema.ts';
import { bookkeepingReleaseVerifier } from '../src/config/host-ledger-archive.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { acquireRolloverFence, rolloverStore, writeFixtureLedger } from './helpers/ledger-rollover-fixture.ts';
import {
  approveProfilePlan,
  checkedCliObject,
  configureProfile,
  databaseState,
  fence,
  profileOperation,
  historicalFixture,
  json,
  profileEffectArgs,
  profilePlanArgs,
  registerRuntimeConfigFixtureCleanup,
  run,
  seedHistoricalResearchLineage,
  withDatabase,
} from './helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

async function expectPlanRefusal(f: Parameters<typeof databaseState>[0], reason: RegExp) {
  const frozen = databaseState(f);
  await expectRejection(configureProfile(profilePlanArgs(f.root, 'proposed.yaml')), reason);
  expect(databaseState(f)).toEqual(frozen);
}

async function rejectReusedTicket(
  db: Database,
  f: Parameters<typeof databaseState>[0],
  ledger: CoordinationLedger,
  ticket: CoordinationLedger['tickets'][number],
) {
  const file = ticket.exclusive_resources.find((resource) => resource.startsWith('file:'));

  if (!file) throw Error('missing archived file resource');
  const alias = 'file:' + file.slice(5).toUpperCase();
  expect(ticket.exclusive_resources).not.toContain(alias);

  for (const resources of [ticket.exclusive_resources, [alias]]) {
    writeFixtureLedger(db, {
      ...ledger,
      next_sequence: ledger.next_sequence + 1,
      tickets: [
        {
          ...ticket,
          work_id: 'competing-work',
          thread_id: 'competing-thread',
          sequence: ledger.next_sequence,
          status: 'blocked',
          claim_ids: [],
          active_resources: [],
          exclusive_resources: [...resources],
          blocked_resources: [...resources],
          expires_at: null,
        },
      ],
    });
    await expectPlanRefusal(f, /scope has a current overlapping owner/);
  }

  writeFixtureLedger(db, ledger);
}

async function verifyProfileReplay(
  f: Parameters<typeof databaseState>[0],
  verifyStaleAcquisition: (connection: Database) => void,
) {
  const before = databaseState(f);
  const engine = path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite');
  const engineBefore = readFileSync(engine);
  const approval = await approveProfilePlan(f.root);
  expect(databaseState(f)).toEqual(before);

  const applied = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'apply', approval)),
    'archived rebind',
  );

  expect(applied.status).toBe('applied');
  const after = databaseState(f);
  expect(await configureProfile(profileEffectArgs(f.root, 'resume', approval))).toEqual(applied);
  expect(fence(f)).toMatchObject({ status: 'released', binding: { operation_id: profileOperation } });
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(after.agent_host_ledger_archive).toHaveLength(2);
  expect(after.agent_host_ledger_archive).toEqual(before.agent_host_ledger_archive);
  expect(after.agent_host_ledger_archive_locator).toEqual(before.agent_host_ledger_archive_locator);
  expect(databaseState(f)).toEqual(after);
  withDatabase(f, verifyStaleAcquisition);

  expect(databaseState(f)).toEqual(after);
  expect(readFileSync(engine)).toEqual(engineBefore);
}

async function prepareBookkeeping() {
  const { f, request, args, state } = historicalFixture('readonly_bookkeeping');
  seedHistoricalResearchLineage(f, request, state, { pendingIndex: 1 });
  const inspected = await run(args('inspect'));
  f.put('release.json', json(inspected.request));
  await run(args('apply'));
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  f.put('proposed.yaml', f.target);

  return { f, request };
}

test('archived readonly bookkeeping keeps the pending issue UNKNOWN through profile rebind and replay', async () => {
  const { f, request } = await prepareBookkeeping();
  const db = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });
  let verifyStaleAcquisition: (connection: Database) => void;

  try {
    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    const store = rolloverStore(db, request.identity.project_ids);
    const host = store.readHostStateSnapshot(request.identity);
    const receipt = acquireRolloverFence(store, 'bookkeeping-first', request.identity.project_ids);
    store.commitLedgerRollover(receipt, host.ledgerVersion!);
    await store.releaseMaintenanceFence(receipt);
    const { host: current, journal } = store.readWorkSessionSnapshot(request.identity, 1);
    expect(current.ledger?.tickets).toEqual([]);

    if (!current.work || !current.ledger || !current.workVersion || !journal) throw Error('missing archived fixture');

    const point = {
      identity: { ...request.identity, project_ids: [...request.identity.project_ids] },
      attempt: 1,
      run_id: journal.state.run_id,
      work_version: current.workVersion,
      journal_version: journal.version,
    };

    expect(() => store.readPausedReleaseArchive(point)).toThrow(/bookkeeping cannot resume/);
    const archive = store.readReadonlyBookkeepingArchive(point);

    if (!archive) throw Error('missing bookkeeping archive');
    const { locator } = archive;
    const verify = bookkeepingReleaseVerifier(archive.ledger);
    verify(locator);
    expect(() => verify({ ...locator, claim_id: 'foreign' })).toThrow(/bookkeeping locator differs/);

    for (const field of ['tickets', 'claims', 'operations'] as const) {
      const rows = archive.ledger[field];
      const duplicate = { ...archive.ledger, [field]: [...rows, ...rows] };
      expect(() => bookkeepingReleaseVerifier(duplicate)(locator)).toThrow(/bookkeeping locator differs/);
    }

    const next = { ...receipt.fence.binding, operation_id: 'bookkeeping-second' };
    const observed = store.preflightLedgerRolloverFence(next, receipt);
    const second = store.acquireLedgerRolloverFence(next, crypto.randomUUID(), observed, receipt);
    store.commitLedgerRollover(second, current.ledgerVersion!);
    await store.releaseMaintenanceFence(second);
    expect(store.readReadonlyBookkeepingArchive(point)).toEqual(archive);

    const active = store.readHostStateSnapshot(request.identity).ledger!;
    const originalTicket = archive.ledger.tickets.find((ticket) => ticket.ticket_id === locator.ticket_id)!;
    await rejectReusedTicket(db, f, active, originalTicket);

    const third = { ...next, operation_id: 'bookkeeping-third' };
    const prior = store.preflightLedgerRolloverFence(third, second);

    verifyStaleAcquisition = (connection) => {
      const reopened = rolloverStore(connection, request.identity.project_ids);
      expect(() => reopened.preflightLedgerRolloverFence(third, second)).toThrow(
        /prior operation has no committed rollover/,
      );
      expect(() => reopened.acquireLedgerRolloverFence(third, crypto.randomUUID(), prior, second)).toThrow(
        /prior operation has no committed rollover/,
      );
    };

    const relabelled = canonicalJson({
      ...point,
      schema: 'PausedReleaseArchiveLocator/v1',
      ticket_id: locator.ticket_id,
      claim_id: locator.claim_id,
      release_operation_id: locator.release_operation_id,
      operation_id: locator.operation_id,
      archive: locator.archive,
    });

    const update = db.query('UPDATE agent_host_ledger_archive_locator SET kind=?,payload=?,digest=?');
    update.run('paused_release', relabelled, sha256Hex(relabelled));
    const generic = store.readPausedReleaseArchive(point);

    const { work, ledger } = current;

    const owner = {
      identity: request.identity,
      nativeSessionHandle: locator.lease_thread_id,
      sourceDigest: work.binding.work_source_revision,
    };

    expect(() => selectLinkedPausedLocalOwner(work, ledger, owner, generic, journal.state)).toThrow(
      /pending research cannot resume/,
    );
    await expectPlanRefusal(f, /readonly bookkeeping locator required/);
    const original = canonicalJson(locator);
    update.run('readonly_bookkeeping', original, sha256Hex(original));
  } finally {
    db.close();
  }

  await verifyProfileReplay(f, verifyStaleAcquisition);
}, 60000);

test('archived settled research verifies the original lease only after fresh inspection', async () => {
  const { f, request, args, state } = historicalFixture('settled_research');
  seedHistoricalResearchLineage(f, request, state);
  await verifyArchivedRelease({ f, request, args });
}, 60000);

test('unissued owner cancels its queued ticket and replays after rollover without issuing work', async () => {
  const { f, request, args } = historicalFixture('unissued_prepared');

  withDatabase(f, (db) => {
    const store = rolloverStore(db, request.identity.project_ids);
    const ledger = store.readHostStateSnapshot(request.identity).ledger!;
    const owner = ledger.tickets[0]!;

    const queued = {
      ...owner,
      ticket_id: 'prepared-queue',
      sequence: ledger.next_sequence,
      status: 'queued' as const,
      active_resources: [],
      blocked_resources: owner.exclusive_resources,
      claim_ids: [],
      expires_at: null,
    };

    writeFixtureLedger(db, {
      ...ledger,
      tickets: [...ledger.tickets, queued],
      next_sequence: ledger.next_sequence + 1,
    });
  });
  await verifyArchivedRelease({ f, request, args });
}, 60000);

async function verifyArchivedRelease({
  f,
  request,
  args,
}: Pick<ReturnType<typeof historicalFixture>, 'f' | 'request' | 'args'>) {
  const inspected = await run(args('inspect'));
  f.put('release.json', json(inspected.request));
  const released = await run(args('apply'));
  const db = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    const store = rolloverStore(db, request.identity.project_ids);
    const host = store.readHostStateSnapshot(request.identity);

    if (request.predicate === 'unissued_prepared') {
      expect(host.ledger?.tickets.map((ticket) => ticket.status)).toEqual(['released', 'released']);
      expect(host.ledger?.operations.map((op) => op.ticket_id)).toContain('prepared-queue');
    }

    const receipt = acquireRolloverFence(store, 'historical-release', request.identity.project_ids);
    store.commitLedgerRollover(receipt, host.ledgerVersion!);
    await store.releaseMaintenanceFence(receipt);
    expect(store.readHostStateSnapshot(request.identity).ledger?.tickets).toEqual([]);
  } finally {
    db.close();
  }

  const before = databaseState(f);
  await expectRejection(run(args('apply')), /maintenance CAS changed/);
  f.put('release.json', json(request));
  const fresh = await run(args('inspect'));
  f.put('release.json', json(fresh.request));
  const replay = await run(args('apply'));
  expect(replay.work_version).toEqual(released.work_version);
  expect(replay.rights_granted).toBe(false);
  expect(replay.runtime_acceptance).toBe(false);
  expect(databaseState(f)).toEqual(before);

  withDatabase(f, (connection) => {
    connection.run('UPDATE agent_host_ledger_archive_locator SET digest = lower(hex(zeroblob(32)))');
  });

  const damaged = databaseState(f);
  await expectRejection(run(args('apply')), /locator/);
  expect(databaseState(f)).toEqual(damaged);
}
