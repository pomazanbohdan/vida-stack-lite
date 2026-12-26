import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { HostStateStore } from '../../src/host-state.ts';
import type { WorkState } from '../../src/host-state.ts';
import {
  attemptRequest,
  commitHostState,
  databasePath,
  firstClaim,
  firstTicket,
  fixture,
  governanceRows,
  handles,
  identity,
  invokeUnknownFunction,
  next,
  protectedInvocation,
  readPresentSnapshot,
  revokeTicket,
  workspace,
  writerFixture,
  type HostStateSqlRow,
  type SessionLedgerSqlRow,
} from './host-state-test-shared.ts';
import { hostFixture, database, store } from './host-state-current-v1-context.ts';

export const attemptCases = {
  'attempt write failure preserves the pair and can be retried before any external effect'() {
    const initial = commitHostState(fixture());
    database.exec(
      "CREATE TRIGGER fail_attempt BEFORE UPDATE ON agent_host_state WHEN OLD.kind='work' BEGIN SELECT RAISE(ABORT, 'injected attempt failure'); END",
    );
    expect(() => store.claimWorkflowAttempt(attemptRequest(initial))).toThrow(/injected attempt failure/);
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    database.exec('DROP TRIGGER fail_attempt');
    expect(store.claimWorkflowAttempt(attemptRequest(initial)).attempt.status).toBe('started');
  },
  'attempt start and completion write only work; completed replay survives reopening without another write'() {
    const initial = commitHostState(fixture());
    const started = store.claimWorkflowAttempt(attemptRequest(initial));
    expect(started.attempt.status).toBe('started');
    expect(readPresentSnapshot(store, identity).ledgerVersion).toEqual(initial.ledgerVersion);
    const completed = store.completeWorkflowAttempt(started, { answer: 'persisted' });
    expect(completed.attempt.status).toBe('completed');
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);
    const other = new HostStateStore(reopened, workspace);
    const replay = other.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(other, identity)));
    expect(replay).toEqual(completed);
    expect(readPresentSnapshot(other, identity).ledgerVersion).toEqual(initial.ledgerVersion);
  },
  'started and uncertain outcomes cannot redispatch; independent assignments keep their own receipts'() {
    commitHostState(fixture());
    const first = store.claimWorkflowAttempt(attemptRequest());
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/reconciliation/);
    const second = store.claimWorkflowAttempt(attemptRequest(undefined, 1));
    invokeUnknownFunction(store.completeWorkflowAttempt.bind(store), undefined, [second, null]);
    store.markWorkflowAttemptUncertain(first);
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/reconciliation/);
    expect(() => store.completeWorkflowAttempt(first, {})).toThrow(/completion binding/);
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts.map((x) => x.status)).toEqual([
      'uncertain',
      'completed',
    ]);
  },
  'attempt admission rejects stale CAS, wrong lease, changed replay input and unversioned v1 state'() {
    hostFixture.setPreserveHostFixtureRoot('case failed or timed out');
    const input = fixture();
    const hostRows = database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id');

    const catalog = database.query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>(
      'SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name',
    );

    const before = hostRows.all();
    const catalogBefore = catalog.all();

    const invalidIdentities: readonly [WorkState, string][] = [
      [
        { ...input.nextWork, binding: { ...input.nextWork.binding, project_ids: ['zz-foreign', 'aa-foreign'] } },
        'work project identity must be an exact sorted set',
      ],
      [
        {
          ...input.nextWork,
          request_transition: {
            schema: 'WorkRequestTransition/v1',
            request_pointer: 'fixture:unsorted-predecessors',
            native_session_handle: 'fixture:transition-owner',
            predecessor_work_ids: ['zz-predecessor', 'aa-predecessor'],
            successor_work_id: null,
          },
        },
        'request transition identity invalid',
      ],
    ];

    for (const [nextWork, reason] of invalidIdentities) {
      expect(() => commitHostState({ ...input, nextWork })).toThrow(reason);
      expect(hostRows.all()).toEqual(before);
      expect(catalog.all()).toEqual(catalogBefore);
      expect(database.inTransaction).toBe(false);
    }

    expect(Reflect.deleteProperty(input.nextWork.execution, 'assignment_attempts')).toBe(true);
    expect(() => commitHostState(input)).toThrow(/current WorkState/);
    const initial = commitHostState(fixture());
    const stale = attemptRequest(initial);
    expect(() => store.claimWorkflowAttempt({ ...stale, lease: { ...stale.lease, generation: 2 } })).toThrow(
      /lease binding/,
    );
    const receipt = store.claimWorkflowAttempt(stale);
    expect(() => store.claimWorkflowAttempt(stale)).toThrow(/compare-and-swap/);
    store.completeWorkflowAttempt(receipt, {});
    expect(() => store.claimWorkflowAttempt({ ...attemptRequest(), requestDigest: '6'.repeat(64) })).toThrow(
      /request changed/,
    );
    hostFixture.setPreserveHostFixtureRoot(false);
  },
  async 'Host progress preserves an unresolved readonly attempt and its execution-only ownership'() {
    hostFixture.setPreserveHostFixtureRoot('case failed or timed out');
    const { seed } = await writerFixture();
    const initial = commitHostState(seed);
    expect(firstTicket(initial.ledger).exclusive_resources).toEqual(['execution:work']);
    expect(firstClaim(initial.ledger).resources).toEqual(['execution:work']);
    const started = store.claimWorkflowAssignment(protectedInvocation(initial), '5'.repeat(64));
    expect(started.attempt.status).toBe('started');
    const before = readPresentSnapshot(store, identity);

    const journalRows = () =>
      database
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_mastra_session_ledger'")
        .get()
        ? database
            .query<SessionLedgerSqlRow, []>(
              'SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt',
            )
            .all()
        : null;

    const journal = journalRows();
    expect(() => store.readWorkSessionJournal(identity)).toThrow('journal missing for retained host effects');
    const approvals = governanceRows();
    const advanced = commitHostState(next(before));
    expect(advanced.work.execution.assignment_attempts).toEqual([started.attempt]);
    expect(advanced.work.lease).toEqual(before.work.lease);
    expect(advanced.work.revision).toBe(before.work.revision + 1);
    expect(advanced.work.lifecycle.revision).toBe(before.work.lifecycle.revision + 1);
    expect(advanced.ledger).toEqual({ ...before.ledger, revision: before.ledger.revision + 1 });
    expect(readPresentSnapshot(store, identity)).toEqual(advanced);
    expect(journalRows()).toEqual(journal);
    expect(() => store.readWorkSessionJournal(identity)).toThrow('journal missing for retained host effects');
    expect(governanceRows()).toEqual(approvals);
    hostFixture.setPreserveHostFixtureRoot(false);
  },
  'completion after expiry preserves unresolved file ownership until every result is terminal'() {
    commitHostState(fixture());
    const first = store.claimWorkflowAttempt(attemptRequest());
    const second = store.claimWorkflowAttempt(attemptRequest(undefined, 1));
    const now = Date.now;

    try {
      Date.now = () => now() + 7200000;
      expect(() => store.claimWorkflowAttempt(attemptRequest(undefined, 2))).toThrow(/expired/);
      const completed = store.completeWorkflowAttempt(first, 'observed');
      expect(completed.attempt.status).toBe('completed');
      const expiredSnapshot = readPresentSnapshot(store, identity);
      expect(store.claimWorkflowAttempt(attemptRequest(expiredSnapshot))).toEqual(completed);
      expect(store.readHostStateSnapshot(identity)).toEqual(expiredSnapshot);
    } finally {
      Date.now = now;
    }

    const revoke = next();
    revoke.nextWork.lease = null;
    const ticket = firstTicket(revoke.nextLedger);
    ticket.generation++;
    revokeTicket(revoke.nextLedger, ticket);
    const beforeRevocation = readPresentSnapshot(store, identity);
    expect(() => commitHostState(revoke)).toThrow(/unresolved Source attempt/);
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeRevocation);
    const revokedCompletion = store.completeWorkflowAttempt(second, 'finished');
    expect(revokedCompletion.attempt.status).toBe('completed');
    const terminalRevoke = next();
    terminalRevoke.nextWork.lease = null;
    firstTicket(terminalRevoke.nextLedger).generation++;
    revokeTicket(terminalRevoke.nextLedger, firstTicket(terminalRevoke.nextLedger));
    commitHostState(terminalRevoke);
    const revokedSnapshot = readPresentSnapshot(store, identity);

    const replay = {
      ...attemptRequest(beforeRevocation, 1),
      expectedWork: revokedSnapshot.workVersion,
      expectedLedger: revokedSnapshot.ledgerVersion,
      lease: second.attempt.lease,
    };

    expect(store.claimWorkflowAttempt(replay).attempt).toEqual(revokedCompletion.attempt);
    expect(() => store.claimWorkflowAttempt({ ...replay, lease: { ...replay.lease, generation: 99 } })).toThrow(
      /completed replay lease binding/,
    );
    expect(() => store.claimWorkflowAttempt({ ...replay, requestDigest: '6'.repeat(64) })).toThrow(/request changed/);
    expect(store.readHostStateSnapshot(identity)).toEqual(revokedSnapshot);
    expect(() =>
      store.claimWorkflowAttempt({
        ...attemptRequest(beforeRevocation, 2),
        expectedWork: revokedSnapshot.workVersion,
        expectedLedger: revokedSnapshot.ledgerVersion,
        lease: first.attempt.lease,
      }),
    ).toThrow(/active leased/);
  },
};
