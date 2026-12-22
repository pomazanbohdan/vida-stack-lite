import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { suspendPresent } from '../helpers/continuation-fixture.ts';
import {
  atIndex,
  commitHostState,
  fixture,
  firstClaim,
  firstJournalItem,
  firstOf,
  firstTicket,
  identity,
  includeExistingLedger,
  invokeUnknownFunction,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  requiredLease,
  requiredValue,
  root,
  setFixtureField,
  sourceLeaseConfig,
  workspace,
  writerFixture,
} from '../helpers/host-state-test-shared.ts';
import {
  ownerRecoveryPreviewJournal,
  ownerRecoveryPreviewRequest,
  type OwnerRecoveryContext,
  persistJournalFixture,
  quiescentJournal,
} from '../helpers/owner-recovery-fixture.ts';
import {
  type ReadonlyReleaseContext,
  readyFrozenContour,
  unknownReadonlyFixture,
  writerAcquire,
} from '../helpers/readonly-release-fixture.ts';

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

test('lazy ownership: execution-only intake admits and configured writer acquires exact claims', async () => {
  const ctx = { root, sourceLeaseConfig, store, identity };
  const { seed } = await writerFixture();
  const initial = commitHostState(seed);
  expect(firstClaim(initial.ledger).resources).toEqual(['execution:work']);
  expect(Date.parse(requiredValue(firstTicket(initial.ledger).expires_at, 'initial ticket expiry'))).toBeGreaterThan(
    Date.now(),
  );
  const active = writerAcquire(initial, ctx);
  expect(requiredLease(active.work).ticket_id).not.toBe(requiredLease(initial.work).ticket_id);
  expect(firstTicket(active.ledger).status).toBe('released');
  expect(firstTicket(active.ledger).exclusive_resources).toEqual(['execution:work']);
  expect(
    requiredValue(
      active.ledger.claims.find((claim) => claim.status === 'active'),
      'active contour claim',
    ).resources,
  ).toEqual(['execution:work', 'file:src/task.ts']);
  expect(writerAcquire(active, ctx).workVersion).toEqual(active.workVersion);
});

test('lazy ownership: source drift and readonly assignment cannot acquire a writer claim', async () => {
  const ctx = { root, sourceLeaseConfig, store, identity };
  const { seed } = await writerFixture();
  const initial = commitHostState(seed);
  expect(() =>
    acquireLocalSourceWriterLease({
      repositoryRoot: root,
      config: sourceLeaseConfig,
      store,
      identity,
      nativeSessionHandle: 'thread',
      stageId: 'research_bug',
      assignmentIndex: 0,
      expectedWork: initial.workVersion,
      expectedLedger: initial.ledgerVersion,
    }),
  ).toThrow('not a source writer');
  await writeFile(path.join(root, 'src/task.ts'), 'changed');
  expect(() => writerAcquire(initial, ctx)).toThrow('declared source changed');
  expect(readPresentSnapshot(store, identity).workVersion).toEqual(initial.workVersion);
});

test('lazy ownership: same-file writers queue FIFO while disjoint project writer proceeds', async () => {
  const ctx = { root, sourceLeaseConfig, store, identity };
  const first = writerAcquire(commitHostState((await writerFixture()).seed), ctx);
  const secondSeed = (await writerFixture('second')).seed;
  includeExistingLedger(secondSeed, first.ledger);
  secondSeed.expectedLedger = first.ledgerVersion;
  const second = commitHostState(secondSeed);
  expect(() => writerAcquire(second, ctx)).toThrow('queued');
  const queued = readPresentSnapshot(store, { ...identity, work_id: 'second' });
  expect(
    requiredValue(
      queued.ledger.tickets.find((ticket) => ticket.work_id === 'second' && ticket.status === 'queued'),
      'queued second ticket',
    ).blocked_resources,
  ).toEqual(['execution:second', 'file:src/task.ts']);
  expect(requiredLease(queued.work).ticket_id).toBe(requiredLease(second.work).ticket_id);
  const disjointSeed = (await writerFixture('disjoint', 'file:src/disjoint.ts')).seed;
  includeExistingLedger(disjointSeed, queued.ledger);
  disjointSeed.expectedLedger = queued.ledgerVersion;
  const disjoint = writerAcquire(commitHostState(disjointSeed), ctx);
  expect(
    requiredValue(
      disjoint.ledger.claims.find((claim) => claim.work_id === 'disjoint' && claim.status === 'active'),
      'disjoint active claim',
    ).resources,
  ).toEqual(['execution:disjoint', 'file:src/disjoint.ts']);
});

test('contour resources: disjoint same-project handoff freezes independently', () => {
  const first = commitHostState(fixture());
  const secondSeed = includeExistingLedger(fixture('other', 'file:src/other.ts'), first.ledger);
  secondSeed.expectedLedger = first.ledgerVersion;
  commitHostState(secondSeed);
  const freeze = readyFrozenContour({ store, identity });
  const frozen = commitHostState(freeze);
  expect(atIndex(frozen.ledger.contours, 0, 'frozen contour').work_ids).toEqual(['work']);
  expect(atIndex(frozen.ledger.tickets, 1, 'active frozen contour ticket').status).toBe('active');
});

test('contour resources: explicit shared resource and three queued file aliases preserve FIFO component', () => {
  const first = commitHostState(fixture());
  let current = first;

  for (const id of ['second', 'third']) {
    const seed = fixture(id, 'file:src/task.ts');
    seed.nextWork.lease = null;
    const ticket = firstTicket(seed.nextLedger);
    ticket.status = 'queued';
    ticket.active_resources = [];
    ticket.blocked_resources = ['file:src/task.ts'];
    ticket.claim_ids = [];
    ticket.expires_at = null;
    seed.nextLedger.claims = [];
    includeExistingLedger(seed, current.ledger);
    seed.expectedLedger = current.ledgerVersion;
    current = commitHostState(seed);
  }

  const freeze = readyFrozenContour({ store, identity });
  expect(() => commitHostState(freeze)).toThrow('frozen prior-generation contour');
});

test('contour resources: explicitly claimed shared nonfile resource keeps joined handoff', () => {
  const firstSeed = fixture();
  firstSeed.nextWork.binding.allowed_resources.push('service:exclusive-report');
  firstTicket(firstSeed.nextLedger).exclusive_resources.push('service:exclusive-report');
  firstTicket(firstSeed.nextLedger).active_resources.push('service:exclusive-report');
  firstTicket(firstSeed.nextLedger).contour_keys.push('service:exclusive-report');
  firstClaim(firstSeed.nextLedger).resources.push('service:exclusive-report');
  const first = commitHostState(firstSeed);
  const seed = fixture('later', 'file:src/later.ts');
  seed.nextWork.lease = null;
  seed.nextWork.binding.allowed_resources.push('service:exclusive-report');
  const ticket = firstTicket(seed.nextLedger);
  ticket.status = 'queued';
  ticket.exclusive_resources.push('service:exclusive-report');
  ticket.active_resources = [];
  ticket.blocked_resources = [...ticket.exclusive_resources];
  ticket.contour_keys.push('service:exclusive-report');
  ticket.claim_ids = [];
  ticket.expires_at = null;
  seed.nextLedger.claims = [];
  includeExistingLedger(seed, first.ledger);
  seed.expectedLedger = first.ledgerVersion;
  commitHostState(seed);
  const freeze = readyFrozenContour({ store, identity });
  expect(() => commitHostState(freeze)).toThrow('frozen prior-generation contour');
});

test('lazy ownership: queued writer activates after owner release without changing FIFO history', async () => {
  const ctx = { root, sourceLeaseConfig, store, identity };
  const first = writerAcquire(commitHostState((await writerFixture()).seed), ctx);
  const seed = (await writerFixture('second')).seed;
  includeExistingLedger(seed, first.ledger);
  seed.expectedLedger = first.ledgerVersion;
  const second = commitHostState(seed);
  expect(() => writerAcquire(second, ctx)).toThrow('queued');
  const queued = readPresentSnapshot(store, { ...identity, work_id: 'second' });

  const queuedTicket = requiredValue(
    queued.ledger.tickets.find((ticket) => ticket.work_id === 'second' && ticket.status === 'queued'),
    'queued second writer ticket',
  );

  const firstCurrent = readPresentSnapshot(store, identity);
  suspendLocalWork(
    ownerRecoveryPreviewRequest(ownerRecoveryContext, firstCurrent, quiescentJournal(ownerRecoveryContext)),
  );
  const current = readPresentSnapshot(store, { ...identity, work_id: 'second' });
  const active = writerAcquire(current, ctx);

  const activated = requiredValue(
    active.ledger.tickets.find((ticket) => ticket.ticket_id === queuedTicket.ticket_id),
    'activated writer ticket',
  );

  expect(activated.sequence).toBe(queuedTicket.sequence);
  expect(activated.status).toBe('active');
  expect(activated.exclusive_resources).toEqual(queuedTicket.exclusive_resources);
});

test('lazy ownership: suspending queued B releases its writer intent so C acquires after A releases', async () => {
  const ctx = { root, sourceLeaseConfig, store, identity };
  const first = writerAcquire(commitHostState((await writerFixture()).seed), ctx);
  const seed = (await writerFixture('second')).seed;
  includeExistingLedger(seed, first.ledger);
  seed.expectedLedger = first.ledgerVersion;
  const second = commitHostState(seed);
  expect(() => writerAcquire(second, ctx)).toThrow(/queued/);
  const queued = readPresentSnapshot(store, { ...identity, work_id: 'second' });

  const intent = requiredValue(
    queued.ledger.tickets.find((ticket) => ticket.work_id === 'second' && ticket.status === 'queued'),
    'queued writer intent',
  );

  const request = ownerRecoveryPreviewRequest(
    ownerRecoveryContext,
    queued,
    quiescentJournal(ownerRecoveryContext, 'second', 'run-second'),
  );

  setFixtureField(request.identity, 'work_id', 'second');
  setFixtureField(request.documentationContext, 'work_id', 'second');
  const released = suspendPresent(request);
  expect(
    requiredValue(
      released.ledger.tickets.find((ticket) => ticket.ticket_id === intent.ticket_id),
      'released writer intent',
    ).status,
  ).toBe('released');
  expect(
    released.ledger.operations.some(
      (operation) => operation.ticket_id === intent.ticket_id && operation.kind === 'release',
    ),
  ).toBe(true);
  expect(released.ledger.tickets.find((ticket) => ticket.work_id === 'work' && ticket.status === 'active')).toEqual(
    queued.ledger.tickets.find((ticket) => ticket.work_id === 'work' && ticket.status === 'active'),
  );
  const thirdSeed = (await writerFixture('third')).seed;
  includeExistingLedger(thirdSeed, released.ledger);
  thirdSeed.expectedLedger = released.ledgerVersion;
  const third = commitHostState(thirdSeed);
  expect(() => writerAcquire(third, ctx)).toThrow(/queued/);
  suspendLocalWork(
    ownerRecoveryPreviewRequest(
      ownerRecoveryContext,
      readPresentSnapshot(store, identity),
      quiescentJournal(ownerRecoveryContext),
    ),
  );
  const current = readPresentSnapshot(store, { ...identity, work_id: 'third' });
  const active = writerAcquire(current, ctx);
  expect(
    active.ledger.tickets.filter((ticket) => ticket.work_id === 'third' && ticket.status === 'active'),
  ).toHaveLength(1);
  expect(active.ledger.tickets.find((ticket) => ticket.ticket_id === intent.ticket_id)).toEqual(
    released.ledger.tickets.find((ticket) => ticket.ticket_id === intent.ticket_id),
  );
});

test('lazy ownership: paused execution-only work resumes with execution rights and no file rights', async () => {
  const ctx: ReadonlyReleaseContext = {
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

  const { initial, journal, request } = await unknownReadonlyFixture(ctx, true);
  const suspended = suspendPresent(request);
  const fakeLedger = { resume: () => journal };

  const resumed: unknown = await invokeUnknownFunction(resumePausedLocalWork, undefined, [
    {
      store,
      ledger: fakeLedger,
      identity,
      attempt: 1,
      expectedWork: suspended.workVersion,
      expectedLedger: suspended.ledgerVersion,
      expectedJournal: journal.version,
      nativeSessionHandle: 'thread',
      configDigest: initial.work.binding.config_digest,
      sourceDigest: initial.work.binding.work_source_revision,
    },
  ]);

  const host = readPresentSnapshot(store, identity);

  if (!isPlainRecord(resumed)) throw new Error('paused resume result fixture is malformed');
  expect(resumed.status).toBe('resumed');
  expect(
    firstOf(
      host.ledger.claims.filter((claim) => claim.status === 'active'),
      'active claim',
    ).resources,
  ).toEqual(['execution:work']);
  expect(
    Date.parse(
      requiredValue(
        host.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(host.work).ticket_id),
        'resumed ticket',
      ).expires_at ?? '',
    ),
  ).toBeGreaterThan(Date.now());
  expect(firstJournalItem(journal).observation).toBeNull();
});
