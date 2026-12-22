import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { suspendCompletedReadOnlyWork, suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { suspendPresent } from '../helpers/continuation-fixture.ts';
import {
  atIndex,
  clone,
  cloneRuntimeConfig,
  commitHostState,
  firstClaim,
  firstJournalItem,
  firstOf,
  firstTicket,
  fixture,
  identity,
  includeExistingLedger,
  invokeUnknownFunction,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  requiredRuntimeWorkflow,
  root,
  setFixtureField,
  sourceLeaseConfig,
  type TestJournal,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import {
  ownerRecoveryPreviewExpired,
  ownerRecoveryPreviewJournal,
  ownerRecoveryPreviewRequest,
  type OwnerRecoveryContext,
  persistJournalFixture,
} from '../helpers/owner-recovery-fixture.ts';
import { type ReadonlyReleaseContext, unknownReadonlyFixture } from '../helpers/readonly-release-fixture.ts';
import { sessionLedgerRow } from '../helpers/session-ledger-readers.ts';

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

test.each(['reported_complete', 'reported_failed'])(
  'journal-backed suspension refuses concurrently changed %s evidence before releasing ownership',
  async (status) => {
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

    const { initial, journal, request } = await unknownReadonlyFixture(ctx);
    journal.resume_status = 'complete';
    setFixtureField(firstJournalItem(journal), 'observation', { status });
    journal.version = { revision: 2, digest: canonicalJsonDigest(journal.state) };
    database
      .query<never, [number, string, string]>(
        'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=?',
      )
      .run(2, canonicalJson(journal.state), journal.version.digest);
    const stale = clone(journal);
    const observed = firstJournalItem(journal).observation;

    if (!observed) throw new Error('terminal observation fixture is missing');
    observed.summary = 'Concurrent terminal evidence';
    database
      .query<never, [number, string, string]>(
        'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=?',
      )
      .run(3, canonicalJson(journal.state), canonicalJsonDigest(journal.state));
    const beforeRow = sessionLedgerRow(database);
    const suspendRequest = { ...request, journal: stale };
    Reflect.deleteProperty(suspendRequest, 'config');

    if (status === 'reported_complete')
      expect(() => suspendCompletedReadOnlyWork(suspendRequest)).toThrow('session journal CAS changed');
    else expect(() => suspendLocalWork(suspendRequest)).toThrow('session journal CAS changed');
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    expect(sessionLedgerRow(database)).toEqual(beforeRow);
  },
);

test('issued readonly release: expired exact owner retires claims and preserves unknown journal bytes', async () => {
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

  const { initial, journal, request } = await unknownReadonlyFixture(ctx);
  const row = sessionLedgerRow(database);
  ownerRecoveryPreviewExpired(() => {
    const released = suspendPresent(request);
    expect(released.work.lease).toBeNull();
    expect(released.work.execution.status).toBe('suspended');
    expect(released.work.lifecycle.phase).toBe(initial.work.lifecycle.phase);
    expect(released.work.binding).toEqual(initial.work.binding);
    expect(firstTicket(released.ledger).status).toBe('released');
    expect(firstClaim(released.ledger).status).toBe('released');
    expect(firstJournalItem(journal).issue_id).toBe('old-issued-unknown');
    expect(firstJournalItem(journal).observation).toBeNull();
    expect(sessionLedgerRow(database)).toEqual(row);
    expect(suspendLocalWork(request).workVersion).toEqual(released.workVersion);
  });
});

test('issued readonly release: execution-only owner releases without file ownership', async () => {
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

  const { request } = await unknownReadonlyFixture(ctx, true);
  const released = suspendPresent(request);
  expect(released.ledger.claims.every((claim) => claim.status === 'released')).toBe(true);
  expect(released.work.lease).toBeNull();
  expect(firstOf(released.ledger.operations, 'release operation').resources).toEqual(['execution:work']);
});

test('issued readonly release: stale journal CAS, reservation, second unknown and foreign thread deny without writes', async () => {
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

  const { initial, journal, request } = await unknownReadonlyFixture(ctx);

  type OwnerRecoveryRequest = Parameters<typeof suspendLocalWork>[0] & { journal: TestJournal };

  const modifications: readonly ((value: OwnerRecoveryRequest) => void)[] = [
    (value: OwnerRecoveryRequest) => {
      setFixtureField(value.journal.version, 'digest', 'f'.repeat(64));
    },
    (value: OwnerRecoveryRequest) => {
      setFixtureField(firstJournalItem(value.journal), 'host_reservation', {});
    },
    (value: OwnerRecoveryRequest) => {
      value.journal.state.items.push(clone(firstJournalItem(value.journal)));
    },
    (value: OwnerRecoveryRequest) => {
      setFixtureField(value, 'nativeSessionHandle', 'foreign');
    },
    (value: OwnerRecoveryRequest) => {
      setFixtureField(firstJournalItem(value.journal), 'research_normalization', {});
    },
  ];

  for (const modify of modifications) {
    const candidate = { ...request, journal: clone(journal) };
    modify(candidate);
    ownerRecoveryPreviewExpired(() => expect(() => suspendLocalWork(candidate)).toThrow());
    expect(readPresentSnapshot(store, identity).workVersion).toEqual(initial.workVersion);
  }
});

test('issued readonly release: configured source-writing or egress rights remain blocked', async () => {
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

  const { initial, journal, request } = await unknownReadonlyFixture(ctx);
  const writingJournal = clone(journal);
  firstJournalItem(writingJournal).request.stage_id = 'develop_fix';
  firstJournalItem(writingJournal).request.role = 'developer';
  writingJournal.version.digest = canonicalJsonDigest(writingJournal.state);
  ownerRecoveryPreviewExpired(() =>
    expect(() => suspendLocalWork({ ...request, journal: writingJournal })).toThrow('uncertain'),
  );
  const wrongConfig = cloneRuntimeConfig(sourceLeaseConfig);
  const mapperProfile = wrongConfig.agents.profiles['codebase-mapper'];

  if (!mapperProfile) throw new Error('canonical codebase-mapper profile is missing');
  Reflect.set(mapperProfile, 'egress_policy', 'official_docs');
  ownerRecoveryPreviewExpired(() =>
    expect(() => suspendLocalWork({ ...request, config: wrongConfig })).toThrow('uncertain'),
  );
  expect(readPresentSnapshot(store, identity).workVersion).toEqual(initial.workVersion);
});

test('issued readonly release: source drift does not block relinquishment or accept stale evidence', async () => {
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

  const { initial, request } = await unknownReadonlyFixture(ctx);
  await writeFile(path.join(root, 'src/task.ts'), 'changed accepted source');
  const released = suspendPresent(request);
  expect(released.work.lease).toBeNull();
  expect(released.work.binding).toEqual(initial.work.binding);
  expect(firstJournalItem(request.journal).observation).toBeNull();
  const sourceScope = request.journal.state.source_scope;

  if (!sourceScope) throw new Error('owner recovery source scope fixture is missing');
  expect(sourceScope.digest).toBe(initial.work.binding.work_source_revision);
});

test('issued readonly release: later queued waiter survives owner relinquishment', async () => {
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

  const { initial, request } = await unknownReadonlyFixture(ctx);
  const seed = fixture('later');
  seed.nextWork.lease = null;
  const ticket = firstTicket(seed.nextLedger);
  ticket.status = 'queued';
  ticket.active_resources = [];
  ticket.blocked_resources = ['file:src/task.ts'];
  ticket.claim_ids = [];
  ticket.expires_at = null;
  seed.nextLedger.claims = [];
  includeExistingLedger(seed, initial.ledger);
  seed.expectedLedger = initial.ledgerVersion;
  const queued = commitHostState(seed);
  const before = readPresentSnapshot(store, identity);

  const released = suspendPresent({
    ...request,
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
  });

  expect(released.ledger.tickets.find((item) => item.work_id === 'later')).toEqual(
    queued.ledger.tickets.find((item) => item.work_id === 'later'),
  );
  expect(released.work.lease).toBeNull();
});

test('issued readonly release: completed official-docs predecessor does not block pending no-egress owner', async () => {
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

  const config = cloneRuntimeConfig(sourceLeaseConfig);
  const webProfile = config.agents.profiles['web-researcher'];

  if (!webProfile) throw new Error('canonical web-researcher profile is missing');
  Reflect.set(config.agents.profiles, 'web', structuredClone(webProfile));

  const docsStage = structuredClone(
    firstOf(requiredRuntimeWorkflow(config, 'information_research_light').stages, 'research stage'),
  );

  Reflect.set(docsStage, 'id', 'research_docs');
  invokeUnknownFunction(Array.prototype.push, requiredRuntimeWorkflow(config, 'bug_fix').stages, [docsStage]);
  const { initial, journal, request } = await unknownReadonlyFixture(ctx, false, config);
  const prior = clone(firstJournalItem(journal));
  prior.issue_id = 'actual-completed-docs-issue';
  prior.request.action_id = 'completed-docs-action';
  prior.request.stage_id = 'research_docs';
  prior.request.role = 'documentation-researcher';
  prior.observation = {
    schema: 'VidaSessionObservation/v1',
    action_id: prior.request.action_id,
    issue_id: prior.issue_id,
    agent_id: 'fixture-docs-researcher',
    tool_call_ref: 'fixture-docs-completion',
    status: 'reported_complete',
    summary: 'Observed docs research completion.',
    output_digest: 'a'.repeat(64),
    evidence_refs: ['fixture:completed-docs'],
  };
  journal.state.completed.push({ step_id: 'completed-docs', items: [prior] });
  journal.version = { revision: 2, digest: canonicalJsonDigest(journal.state) };
  database
    .query<never, [number, string, string]>('UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=?')
    .run(2, canonicalJson(journal.state), journal.version.digest);
  const beforeRow = sessionLedgerRow(database);
  const failed = clone(journal);
  const completedStep = atIndex(failed.state.completed, 0, 'completed docs step');
  const completedItem = atIndex(completedStep.items, 0, 'completed docs item');

  if (!isPlainRecord(completedItem.observation)) throw new Error('completed docs observation fixture is missing');
  setFixtureField(completedItem.observation, 'status', 'reported_failed');
  setFixtureField(failed.version, 'digest', canonicalJsonDigest(failed.state));
  expect(() => suspendLocalWork({ ...request, journal: failed })).toThrow('uncertain');
  expect(readPresentSnapshot(store, identity).workVersion).toEqual(initial.workVersion);
  ownerRecoveryPreviewExpired(() => {
    const released = suspendPresent({ ...request, journal });
    expect(released.work.lease).toBeNull();
    expect(firstJournalItem(journal).observation).toBeNull();
    expect(atIndex(atIndex(journal.state.completed, 0, 'completed docs step').items, 0, 'completed docs item')).toEqual(
      prior,
    );
    expect(sessionLedgerRow(database)).toEqual(beforeRow);
  });
});
