import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore, WorkState } from '../../src/host-state.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { suspendPresent } from '../helpers/continuation-fixture.ts';
import {
  atIndex,
  clone,
  commitHostState,
  type DeepMutable,
  firstClaim,
  firstJournalItem,
  firstTicket,
  fixture,
  identity,
  includeExistingLedger,
  next,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  root,
  setFixtureField,
  type TestJournal,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import {
  ownerRecoveryPreviewExpired,
  ownerRecoveryPreviewJournal,
  ownerRecoveryPreviewRequest,
  type OwnerRecoveryContext,
  persistJournalFixture,
  previewHostStateStore,
} from '../helpers/owner-recovery-fixture.ts';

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

test('owner recovery preview: expired unissued owner releases once and admits a distinct fresh successor', () => {
  const initial = commitHostState(fixture());
  const request = ownerRecoveryPreviewRequest(ownerRecoveryContext, initial);
  ownerRecoveryPreviewExpired(() => {
    const released = suspendPresent(request);
    expect(released.work.lease).toBeNull();
    expect(released.work.execution.status).toBe('suspended');
    expect(released.work.lifecycle).toEqual({
      ...initial.work.lifecycle,
      revision: 2,
      next_action: released.work.lifecycle.next_action,
    });
    expect(released.work.binding).toEqual(initial.work.binding);
    expect(firstTicket(released.ledger).status).toBe('released');
    expect(firstClaim(released.ledger).status).toBe('released');
    expect(firstClaim(released.ledger).generation).toBe(1);
    expect(released.ledger.operations).toHaveLength(1);
    expect(suspendLocalWork(request)).toEqual(released);
    const successor = includeExistingLedger(fixture('fresh-successor'), released.ledger);
    successor.expectedLedger = released.ledgerVersion;
    const admitted = commitHostState(successor);
    expect(admitted.work.binding.lifecycle_work_id).toBe('fresh-successor');
    expect(admitted.work.execution.run_id).toBe('run-fresh-successor');
    expect(readPresentSnapshot(store, identity).work.execution.status).toBe('suspended');
    expect(admitted.ledger.claims.filter((claim) => claim.status === 'active')).toHaveLength(1);
  });
});

test('owner recovery preview: expired issued, observed, reserved, activation and unknown journals stay unchanged', () => {
  const initial = commitHostState(fixture());

  const mutations: readonly ((journal: TestJournal) => void)[] = [
    (journal) => {
      firstJournalItem(journal).issue_id = 'original-unknown-issue';
      journal.resume_status = 'issued_outcome_uncertain';
    },
    (journal) => {
      const item = firstJournalItem(journal);
      item.issue_id = 'completed-issue';
      setFixtureField(item, 'observation', { status: 'reported_complete' });
    },
    (journal) => {
      setFixtureField(firstJournalItem(journal), 'observation', { status: 'reported_complete' });
    },
    (journal) => {
      setFixtureField(firstJournalItem(journal), 'host_reservation', {});
    },
    (journal) => {
      setFixtureField(firstJournalItem(journal), 'research_activation', {});
    },
    (journal) => {
      setFixtureField(firstJournalItem(journal), 'research_normalization', {});
    },
    (journal) => {
      journal.resume_status = 'blocked';
    },
    (journal) => {
      journal.state.completed = [{ step_id: 'prior-wave', items: [] }];
    },
    (journal) => {
      const scope = journal.state.source_scope;

      if (!scope) throw new Error('preview source scope fixture is missing');
      scope.digest = 'drift';
    },
    (journal) => {
      firstJournalItem(journal).request.config_digest = 'drift';
    },
    (journal) => {
      firstJournalItem(journal).request.run_id = 'foreign-run';
    },
  ];

  for (const mutate of mutations) {
    const journal = ownerRecoveryPreviewJournal(ownerRecoveryContext);
    mutate(journal);
    ownerRecoveryPreviewExpired(() =>
      expect(() => suspendLocalWork(ownerRecoveryPreviewRequest(ownerRecoveryContext, initial, journal))).toThrow(),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
  }
});

test('owner recovery preview: current terminal actor does not turn original readonly UNKNOWN into completion', () => {
  const initial = commitHostState(fixture());
  const journal = ownerRecoveryPreviewJournal(ownerRecoveryContext);
  journal.resume_status = 'issued_outcome_uncertain';
  firstJournalItem(journal).issue_id = 'original-unknown-readonly';
  journal.version.digest = canonicalJsonDigest(journal.state);
  // SuspensionInput has no configured-rights/terminal-actor verifier. A role name cannot authorize release.
  const original = clone(journal);
  ownerRecoveryPreviewExpired(() =>
    expect(() => suspendLocalWork(ownerRecoveryPreviewRequest(ownerRecoveryContext, initial, journal))).toThrow(
      'uncertain',
    ),
  );
  expect(journal).toEqual(original);
  expect(firstJournalItem(journal).observation).toBeNull();
  expect(store.readHostStateSnapshot(identity)).toEqual(initial);
});

test('owner recovery preview: expired owner rejects foreign identity and stale versions', () => {
  const initial = commitHostState(fixture());
  const request = ownerRecoveryPreviewRequest(ownerRecoveryContext, initial);

  for (const changes of [
    { nativeSessionHandle: 'foreign' },
    { expectedWork: { ...initial.workVersion, revision: 0 } },
    { expectedLedger: { ...initial.ledgerVersion, revision: 0 } },
    { identity: { ...identity, project_ids: ['other'] } },
  ]) {
    ownerRecoveryPreviewExpired(() => expect(() => suspendLocalWork({ ...request, ...changes })).toThrow());
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
  }
});

test('owner recovery preview: release preserves a newer queued waiter and is idempotent', () => {
  const initial = commitHostState(fixture());
  const queued = fixture('other');
  queued.nextWork.lease = null;
  Object.assign(firstTicket(queued.nextLedger), {
    status: 'queued',
    active_resources: [],
    blocked_resources: ['file:src/task.ts'],
    expires_at: null,
  });
  firstClaim(queued.nextLedger).status = 'recovered';
  queued.expectedLedger = initial.ledgerVersion;
  includeExistingLedger(queued, initial.ledger);
  commitHostState(queued);
  const before = readPresentSnapshot(store, identity);
  const request = ownerRecoveryPreviewRequest(ownerRecoveryContext, before);
  ownerRecoveryPreviewExpired(() => {
    const released = suspendPresent(request);
    expect(released.work.lease).toBeNull();
    expect(released.work.execution.status).toBe('suspended');
    expect(firstTicket(released.ledger).status).toBe('released');
    expect(firstClaim(released.ledger).status).toBe('released');
    expect(atIndex(released.ledger.tickets, 1, 'released ticket')).toEqual(
      atIndex(before.ledger.tickets, 1, 'prior ticket'),
    );
    expect(atIndex(released.ledger.tickets, 1, 'released ticket').status).toBe('queued');
    expect(atIndex(released.ledger.claims, 1, 'released claim')).toEqual(
      atIndex(before.ledger.claims, 1, 'prior claim'),
    );
    expect(released.ledger.operations).toHaveLength(1);
    expect(suspendLocalWork(request)).toEqual(released);
  });
});

test('owner recovery preview: earlier FIFO blocker and foreign active claim still deny release', () => {
  const initial = commitHostState(fixture());
  const older = fixture('older');
  Object.assign(firstTicket(older.nextLedger), {
    sequence: 1,
    status: 'queued',
    active_resources: [],
    blocked_resources: ['file:src/task.ts'],
    expires_at: null,
  });
  firstClaim(older.nextLedger).status = 'recovered';
  const foreign = fixture('foreign');
  firstTicket(foreign.nextLedger).sequence = 3;

  for (const contender of [older, foreign]) {
    // Exercise read-side guards without manufacturing a competing claim in a live store.
    const host = clone(initial);
    firstTicket(host.ledger).sequence = 2;
    host.ledger.tickets.push(firstTicket(contender.nextLedger));
    host.ledger.claims.push(firstClaim(contender.nextLedger));

    const request: Parameters<typeof suspendLocalWork>[0] = {
      ...ownerRecoveryPreviewRequest(ownerRecoveryContext, initial),
      store: previewHostStateStore(ownerRecoveryContext, host),
    };

    ownerRecoveryPreviewExpired(() => expect(() => suspendLocalWork(request)).toThrow('same-thread lease'));
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
  }
});

test('owner recovery preview: sealed, completed-phase or host-assigned owner is not unissued preparation', () => {
  const initial = commitHostState(fixture());
  // Read-only test double varies persisted evidence without mutating the scratch database.

  const alterations: readonly ((work: DeepMutable<WorkState>) => void)[] = [
    (work) => {
      work.lifecycle.phase = 'COMPLETE';
    },
    (work) => {
      setFixtureField(work.lifecycle, 'seal', {});
    },
    (work) => {
      setFixtureField(work.execution, 'assignment_attempts', [{ status: 'completed' }]);
    },
    (work) => {
      work.lifecycle.assurance.review_generation = 1;
    },
    (work) => {
      work.lifecycle.assurance.delivery_cycle_id = 'prior-delivery';
    },
  ];

  for (const alter of alterations) {
    const host = clone(initial);
    alter(host.work);

    const request: Parameters<typeof suspendLocalWork>[0] = {
      ...ownerRecoveryPreviewRequest(ownerRecoveryContext, initial),
      store: previewHostStateStore(ownerRecoveryContext, host),
    };

    ownerRecoveryPreviewExpired(() => expect(() => suspendLocalWork(request)).toThrow('expired'));
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
  }
});

test('owner recovery preview: expired writer ticket releases behind settled completed waves', () => {
  const initial = commitHostState(fixture());
  const journal = ownerRecoveryPreviewJournal(ownerRecoveryContext);
  const settled = clone(firstJournalItem(journal));
  settled.issue_id = 'settled-prewrite-issue';
  settled.request.action_id = 'settled-prewrite-action';
  settled.request.stage_id = 'review_source_prewrite';
  settled.observation = {
    schema: 'VidaSessionObservation/v1',
    action_id: 'settled-prewrite-action',
    issue_id: 'settled-prewrite-issue',
    agent_id: 'fixture-prewriter',
    tool_call_ref: 'fixture-settled-prewrite',
    status: 'reported_complete',
    summary: 'Observed settled prewrite completion.',
    output_digest: 'b'.repeat(64),
    evidence_refs: ['fixture:settled-prewrite'],
  };
  journal.state.completed = [{ step_id: 'wave-1', items: [settled] }];
  journal.version = { revision: 2, digest: '0'.repeat(64) };
  persistJournalFixture(ownerRecoveryContext, journal);
  const request = ownerRecoveryPreviewRequest(ownerRecoveryContext, initial, journal);
  ownerRecoveryPreviewExpired(() => {
    const released = suspendPresent(request);
    expect(released.work.lease).toBeNull();
    expect(released.work.execution.status).toBe('suspended');
    expect(firstTicket(released.ledger).status).toBe('released');
    expect(firstClaim(released.ledger).status).toBe('released');
    expect(released.ledger.operations).toHaveLength(1);
    expect(suspendLocalWork(request)).toEqual(released);
  });
});

test('owner recovery preview: expired writer ticket stays fenced by unsettled completed history', () => {
  const initial = commitHostState(fixture());

  const mutations: readonly ((journal: TestJournal) => void)[] = [
    (journal) => {
      const settled = clone(firstJournalItem(journal));
      settled.issue_id = 'pending-prewrite-issue';
      journal.state.completed = [{ step_id: 'wave-1', items: [settled] }];
    },
    (journal) => {
      const settled = clone(firstJournalItem(journal));
      settled.issue_id = 'mismatched-issue';
      settled.observation = {
        schema: 'VidaSessionObservation/v1',
        action_id: 'other-action',
        issue_id: 'mismatched-issue',
        agent_id: 'fixture-prewriter',
        tool_call_ref: 'fixture-mismatched',
        status: 'reported_complete',
        summary: 'Observed mismatched completion.',
        output_digest: 'c'.repeat(64),
        evidence_refs: ['fixture:mismatched'],
      };
      journal.state.completed = [{ step_id: 'wave-1', items: [settled] }];
    },
    (journal) => {
      journal.state.completed = [{ step_id: 'wave-1', items: [] }];
    },
  ];

  for (const mutate of mutations) {
    const journal = ownerRecoveryPreviewJournal(ownerRecoveryContext);
    mutate(journal);
    journal.version = { revision: 2, digest: '0'.repeat(64) };
    persistJournalFixture(ownerRecoveryContext, journal);
    ownerRecoveryPreviewExpired(() =>
      expect(() => suspendLocalWork(ownerRecoveryPreviewRequest(ownerRecoveryContext, initial, journal))).toThrow(),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
  }
});

test('owner recovery preview: expired post-INTAKE owner releases its own queued writer ticket', () => {
  const seed = fixture();
  seed.nextWork.lifecycle.phase = 'TRACE';
  const initial = commitHostState(seed);
  const journal = ownerRecoveryPreviewJournal(ownerRecoveryContext);
  const settled = clone(firstJournalItem(journal));
  settled.issue_id = 'settled-prewrite-issue';
  settled.request.action_id = 'settled-prewrite-action';
  settled.request.stage_id = 'review_source_prewrite';
  settled.observation = {
    schema: 'VidaSessionObservation/v1',
    action_id: 'settled-prewrite-action',
    issue_id: 'settled-prewrite-issue',
    agent_id: 'fixture-prewriter',
    tool_call_ref: 'fixture-settled-prewrite',
    status: 'reported_complete',
    summary: 'Observed settled prewrite completion.',
    output_digest: 'b'.repeat(64),
    evidence_refs: ['fixture:settled-prewrite'],
  };
  journal.state.completed = [{ step_id: 'wave-1', items: [settled] }];
  journal.version = { revision: 2, digest: '0'.repeat(64) };
  persistJournalFixture(ownerRecoveryContext, journal);
  const withQueued = next(initial);

  const queuedTicket = {
    ...clone(firstTicket(withQueued.nextLedger)),
    ticket_id: 'writer-ticket-queued',
    sequence: withQueued.nextLedger.next_sequence,
    status: 'queued' as const,
    claim_ids: [],
    expires_at: null,
    active_resources: [],
    blocked_resources: [...clone(firstTicket(withQueued.nextLedger)).exclusive_resources],
  };

  withQueued.nextLedger.tickets.push(queuedTicket);
  withQueued.nextLedger.next_sequence += 1;
  const queuedState = commitHostState(withQueued);
  const request = ownerRecoveryPreviewRequest(ownerRecoveryContext, queuedState, journal);
  ownerRecoveryPreviewExpired(() => {
    const released = suspendPresent(request);
    expect(released.work.lease).toBeNull();
    expect(released.work.execution.status).toBe('suspended');
    expect(firstTicket(released.ledger).status).toBe('released');
    expect(firstClaim(released.ledger).status).toBe('released');
    const writer = released.ledger.tickets.find((ticket) => ticket.ticket_id === 'writer-ticket-queued');
    expect(writer?.status).toBe('released');
    expect(writer?.active_resources).toEqual([]);
    expect(writer?.blocked_resources).toEqual([]);
    expect(writer?.expires_at).toBeNull();
    expect(released.ledger.claims.filter((claim) => claim.ticket_id === 'writer-ticket-queued')).toEqual([]);
    expect(released.ledger.operations).toHaveLength(2);
    expect(suspendLocalWork(request)).toEqual(released);
  });
});

test('owner recovery preview: expired post-INTAKE owner stays fenced by issued-unobserved and ambiguous queued effects', () => {
  const seed = fixture();
  seed.nextWork.lifecycle.phase = 'TRACE';
  const initial = commitHostState(seed);
  const withQueued = next(initial);

  const queuedTicket = {
    ...clone(firstTicket(withQueued.nextLedger)),
    ticket_id: 'writer-ticket-queued',
    sequence: withQueued.nextLedger.next_sequence,
    status: 'queued' as const,
    claim_ids: [],
    expires_at: null,
    active_resources: [],
    blocked_resources: [...clone(firstTicket(withQueued.nextLedger)).exclusive_resources],
  };

  withQueued.nextLedger.tickets.push(queuedTicket);
  withQueued.nextLedger.next_sequence += 1;
  const queuedState = commitHostState(withQueued);
  const journal = ownerRecoveryPreviewJournal(ownerRecoveryContext);
  const issued = ownerRecoveryPreviewRequest(ownerRecoveryContext, queuedState, journal);
  firstJournalItem(journal).issue_id = 'issued-unobserved';
  journal.resume_status = 'issued_outcome_uncertain';
  journal.version = { revision: 2, digest: '0'.repeat(64) };
  persistJournalFixture(ownerRecoveryContext, journal);
  ownerRecoveryPreviewExpired(() => expect(() => suspendLocalWork({ ...issued, journal })).toThrow('uncertain'));
  expect(store.readHostStateSnapshot(identity)).toEqual(queuedState);
  const ambiguous = clone(queuedState);
  const queued = ambiguous.ledger.tickets.find((ticket) => ticket.ticket_id === 'writer-ticket-queued');

  if (!queued) throw new Error('queued writer ticket fixture is missing');
  queued.claim_ids = ['writer-claim-queued'];
  queued.active_resources = [...queued.exclusive_resources];

  const ambiguousRequest: Parameters<typeof suspendLocalWork>[0] = {
    ...ownerRecoveryPreviewRequest(ownerRecoveryContext, queuedState),
    store: previewHostStateStore(ownerRecoveryContext, ambiguous),
  };

  ownerRecoveryPreviewExpired(() =>
    expect(() => suspendLocalWork(ambiguousRequest)).toThrow('ambiguous active effects'),
  );
  expect(store.readHostStateSnapshot(identity)).toEqual(queuedState);
});
