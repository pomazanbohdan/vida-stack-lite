import { expect, test } from 'bun:test';

import { invokeUntrusted } from '../helpers/untrusted-call.ts';
import { withFrontierJournalFixture } from '../helpers/configured-frontier-host-fixture.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  nativeHostWorkflowCaseTimeoutMs,
  readFixtureHostRows,
  requiredValue,
  type RevisionPayloadDigestSqlRow,
} from '../helpers/host-state-test-shared.ts';

import { withCompletedWriter, retryCompletedWriter, type CompletedWriter } from '../helpers/completed-writer-host.ts';
import { verifyCommittedWriter } from '../helpers/completed-writer-commit.ts';

function verifyRollback({ f, issued, host, db, changedPath, recovery }: CompletedWriter) {
  const persistedBefore = readFixtureHostRows(db);

  let calls = 0;

  const asynchronous = async () => {
    calls += 1;
  };

  const commit = host.commitCompletedSourceReportRecovery.bind(host);

  for (const invalid of [null, asynchronous]) {
    expect(() => invokeUntrusted(commit, [recovery.request, invalid])).toThrow(
      'completed Source report recovery verifier or transaction invalid',
    );
  }

  expect(calls).toBe(0);
  expect(readFixtureHostRows(db)).toEqual(persistedBefore);

  const journalRow = requiredValue(
    db
      .query<RevisionPayloadDigestSqlRow, [string, string]>(
        'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .get(host.workspaceId, f.identity.work_id),
    'Report recovery original Journal row',
  );

  const malformed = {
    ...issued.journal.state,
    items: [],
    completed: [
      ...issued.journal.state.completed,
      {
        step_id: requiredValue(issued.journal.state.step_id, 'Writer wave step'),
        items: issued.journal.state.items,
      },
    ],
  };

  const historicalItem = requiredValue(
    issued.journal.state.completed.flatMap((wave) => wave.items)[0],
    'Actual prior readonly item for refused current-wave corruption',
  );

  expect(historicalItem.request.action_id).not.toBe(recovery.request.actionId);

  const differentChangedPath = requiredValue(
    f.documents.find((file) => file !== changedPath),
    'Different declared Source path for refusal',
  );

  for (const corrupt of [
    {
      journal: malformed,
      nextJournal: {
        ...recovery.request.nextJournal,
        items: [],
        completed: [
          ...issued.journal.state.completed,
          {
            step_id: requiredValue(issued.journal.state.step_id, 'Writer wave step'),
            items: recovery.request.nextJournal.items,
          },
        ],
      },
      changedPaths: recovery.request.changedPaths,
      error: 'successor Journal does not preserve its completed prefix',
      verifierCalls: 1,
    },
    {
      journal: { ...issued.journal.state, items: [...issued.journal.state.items, historicalItem] },
      nextJournal: {
        ...recovery.request.nextJournal,
        items: [...recovery.request.nextJournal.items, historicalItem],
      },
      changedPaths: [differentChangedPath],
      error: 'completed Source report recovery source-scope diff differs from original ownership',
      verifierCalls: 0,
    },
  ]) {
    withFrontierJournalFixture(
      { db, workspaceId: host.workspaceId, identity: f.identity, root: f.root },
      journalRow,
      corrupt.journal,
      (expectedJournal) => {
        const corruptRows = readFixtureHostRows(db);
        const schema = () => db.query('SELECT name,sql FROM sqlite_master ORDER BY name').all();
        const beforeSchema = schema();

        const receiptRows = () =>
          db.query('SELECT name FROM sqlite_master WHERE name=?').get('agent_host_completed_source_report_recovery')
            ? db.query('SELECT * FROM agent_host_completed_source_report_recovery').all()
            : [];

        const beforeReceipts = receiptRows();

        const governance = () =>
          db.query('SELECT * FROM agent_host_governance ORDER BY workspace_id,store_id,kind,record_key').all();

        const beforeGovernance = governance();
        let verifierCalls = 0;
        expect(() =>
          host.commitCompletedSourceReportRecovery(
            {
              ...recovery.request,
              expectedJournal,
              nextJournal: corrupt.nextJournal,
              changedPaths: corrupt.changedPaths,
            },
            (...args) => {
              verifierCalls += 1;

              return recovery.verifyCurrent(...args);
            },
          ),
        ).toThrow(corrupt.error);
        expect(verifierCalls).toBe(corrupt.verifierCalls);
        expect(readFixtureHostRows(db)).toEqual(corruptRows);
        expect(receiptRows()).toEqual(beforeReceipts);
        expect(schema()).toEqual(beforeSchema);
        expect(governance()).toEqual(beforeGovernance);
        expect(db.inTransaction).toBe(false);
      },
    );
    expect(readFixtureHostRows(db)).toEqual(persistedBefore);
  }

  db.exec(
    "CREATE TRIGGER fixture_recovery_journal_fault BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'fixture recovery Journal fault'); END",
  );
  let faultFailure: { error: unknown } | undefined;

  try {
    expect(() => host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toThrow(
      'fixture recovery Journal fault',
    );
    expect(readFixtureHostRows(db)).toEqual(persistedBefore);
    expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toBeNull();
  } catch (error) {
    faultFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          db.exec('DROP TRIGGER fixture_recovery_journal_fault');

          return undefined;
        },
      ],
      faultFailure,
    );
  }
}

test.each(['rollback', 'terminal-history', 'commit'] as const)(
  'completed Source report Host recovery %s preserves genuine writer lineage',
  async (mode) =>
    withCompletedWriter(mode, async (writer) => {
      if (mode === 'commit') return verifyCommittedWriter(writer);

      if (mode === 'rollback') verifyRollback(writer);
      await retryCompletedWriter(writer, mode);
    }),
  nativeHostWorkflowCaseTimeoutMs,
);
