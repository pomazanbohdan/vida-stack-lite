import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { inspectHostWorkspaceDatabase } from '../../src/host-state.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';
import {
  withNormalizedCorrectionStage,
  type NormalizedCorrectionStage,
} from '../helpers/correction-repair-normalize-stages.ts';
import { journalModeRow, sqliteCatalogRows } from '../helpers/host-state-sql-readers.ts';
import {
  commitHostState,
  databasePath,
  failedFinalHostCaseTimeoutMs,
  firstOf,
  fixture,
  governanceRows,
  identity,
  readFixtureHostRows,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  requiredValue,
  root,
  type ScalarCountRow,
  type SqliteNameRow,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { quiescentJournal, type OwnerRecoveryContext } from '../helpers/owner-recovery-fixture.ts';
import { hostStateRowsByWorkspace } from '../helpers/session-ledger-readers.ts';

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

function rejectInvalidCandidates(stage: NormalizedCorrectionStage) {
  const { f, governanceRows, inspection, journals, replaceJournal } = stage;
  const { request, retainedGovernance, retainedJournal, retainedJournals } = stage;
  const { retainedRows, rows, schema, terminalAuthorizationJournal, unboundJournal } = stage;

  for (const candidate of [
    unboundJournal,
    { ...unboundJournal, corrective_execution: { schema: 'InvalidFixtureExecution/v1' } },
    terminalAuthorizationJournal,
    stage.mismatchedGenerationJournal,
  ]) {
    const unboundPayload = canonicalJson(candidate),
      unboundDigest = canonicalJsonDigest(candidate);

    let unboundInstalled = false;
    let inspectionFailure: { error: unknown } | undefined;

    try {
      const installed = replaceJournal.run(
        unboundPayload,
        unboundDigest,
        retainedJournal.workspace_id,
        retainedJournal.work_id,
        retainedJournal.attempt,
        retainedJournal.revision,
        retainedJournal.payload,
        retainedJournal.digest,
      );

      unboundInstalled = installed.changes === 1;
      expect(installed.changes).toBe(1);

      if (candidate === unboundJournal) {
        const unboundInspection = f.store.repairCorrectionGeneration({ ...request, mode: 'inspect' });
        expect(unboundInspection.status).toBe('repairable_current_v1');
        expect(unboundInspection.changed_work).toEqual(inspection.changed_work);
        expect(unboundInspection.changed_journals).toBe(1);
      } else if (candidate === stage.mismatchedGenerationJournal) {
        expect(() => f.store.repairCorrectionGeneration({ ...request, mode: 'inspect' })).toThrow(
          'repair authorization receipt differs from its reservation',
        );
      } else if (candidate === terminalAuthorizationJournal) {
        expect(() => f.store.repairCorrectionGeneration({ ...request, mode: 'inspect' })).toThrow(
          'repair reservation is not an exact terminal or retained unknown Host attempt',
        );
      } else {
        expect(() => f.store.repairCorrectionGeneration({ ...request, mode: 'inspect' })).toThrow(
          'CorrectiveExecution/v1',
        );
      }

      expect(rows()).toEqual(retainedRows);
      expect(journals()).toEqual(
        retainedJournals.map((row) =>
          row === retainedJournal ? { ...row, payload: unboundPayload, digest: unboundDigest } : row,
        ),
      );
      expect(governanceRows()).toEqual(retainedGovernance);
      expect(sqliteCatalogRows(f.database)).toEqual(schema);
      expect(f.database.inTransaction).toBe(false);
    } catch (error) {
      inspectionFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            if (unboundInstalled)
              expect(
                replaceJournal.run(
                  retainedJournal.payload,
                  retainedJournal.digest,
                  retainedJournal.workspace_id,
                  retainedJournal.work_id,
                  retainedJournal.attempt,
                  retainedJournal.revision,
                  unboundPayload,
                  unboundDigest,
                ).changes,
              ).toBe(1);
            expect(journals()).toEqual(retainedJournals);
          },
        ],
        inspectionFailure,
      );
    }
  }
}

test(
  'correction-generation repair plans the normalization and rolls back a controlled journal write denial',
  async () => {
    await withNormalizedCorrectionStage((stage) => {
      const { f, inspection, journals, request, retainedJournals, retainedRows, rows } = stage;

      expect(inspection.changed_work).toHaveLength(1);
      expect(inspection.changed_journals).toBe(1);
      expect(rows()).toEqual(retainedRows);
      expect(journals()).toEqual(retainedJournals);
      rejectInvalidCandidates(stage);

      const planned = f.store.repairCorrectionGeneration({
        ...request,
        mode: 'plan',
        actor: 'fixture:terminal-journal-repair-owner',
      });

      expect(planned.status).toBe('planned');
      f.database.exec(
        "CREATE TEMP TRIGGER deny_generation_journal BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT, 'controlled generation journal failure'); END",
      );

      try {
        expect(() => f.store.repairCorrectionGeneration({ ...request, mode: 'apply' })).toThrow(
          'controlled generation journal failure',
        );
        expect(rows()).toEqual(retainedRows);
        expect(journals()).toEqual(retainedJournals);
      } finally {
        f.database.exec('DROP TRIGGER deny_generation_journal');
      }

      expect(f.database.inTransaction).toBe(false);
      expect(f.store.repairCorrectionGeneration({ ...request, mode: 'apply' }).status).toBe('applied');
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'correction-generation repair atomically normalizes genuine terminal Host and Journal receipts',
  async () => {
    await withNormalizedCorrectionStage((stage) => {
      const { before, f, journal, releasedLedger, request } = stage;

      const planned = f.store.repairCorrectionGeneration({
        ...request,
        mode: 'plan',
        actor: 'fixture:terminal-journal-repair-owner',
      });

      expect(planned.status).toBe('planned');
      const applied = f.store.repairCorrectionGeneration({ ...request, mode: 'apply' });
      expect(applied.status).toBe('applied');
      const after = readPresentSnapshot(f.store, f.identity);
      expect(after.work.execution.assignment_attempts).toEqual(before.work.execution.assignment_attempts);
      expect(after.work.execution.status).toBe('suspended');
      expect(after.work.lease).toBeNull();
      expect(after.ledger).toEqual(releasedLedger);
      const appliedJournal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'terminal journal');
      expect(appliedJournal.state).toEqual(journal.state);
      expect(appliedJournal.version.revision).toBe(journal.version.revision + 1);
      expect(f.store.repairCorrectionGeneration({ ...request, mode: 'resume' })).toEqual(applied);
      const restored = f.store.repairCorrectionGeneration({ ...request, mode: 'restore' });
      expect(restored.status).toBe('restored');
      expect(readPresentSnapshot(f.store, f.identity).work.execution).toEqual(after.work.execution);
      const restoredJournal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'terminal journal');
      expect(restoredJournal.state).toEqual(journal.state);
      expect(restoredJournal.version.revision).toBe(journal.version.revision + 2);
      expect(f.store.repairCorrectionGeneration({ ...request, mode: 'restore' })).toEqual(restored);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test('readonly canonical workspace inspection reports an empty database without changing bytes or schema', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const deadline = performance.now() + 5_000;

  const emptyBytes = await readFile(databasePath);
  const emptyCatalog = sqliteCatalogRows(database);
  expect(inspectHostWorkspaceDatabase(root, 'authority.db', workspace)).toEqual({
    schema: 'HostWorkspaceInspection/v1',
    workspace_id: workspace,
    work: [],
    ledger: null,
    ledger_version: null,
    journals: [],
    governance: [],
    admission_attempts: [],
  });
  expect(await readFile(databasePath)).toEqual(emptyBytes);
  expect(sqliteCatalogRows(database)).toEqual(emptyCatalog);

  if (performance.now() >= deadline)
    throw new Error('Readonly workspace inspection fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test('readonly canonical workspace inspection preserves populated governance and database bytes', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const deadline = performance.now() + 5_000;
  const original = commitHostState(fixture());

  const ordinaryJournal = quiescentJournal(
    ownerRecoveryContext,
    identity.work_id,
    requiredValue(original.work.execution.run_id, 'ordinary inspection run id'),
  );

  const ordinaryRows = readFixtureHostRows(database);
  const operation = reserveRequiredOperation(store, 'inspection', '1'.repeat(64), '2'.repeat(64));
  store.transitionOperation(operation, 'commit_unknown');
  store.transitionOperation(operation, 'applied', '3'.repeat(64));
  const bytes = await readFile(databasePath);
  const schema = sqliteCatalogRows(database);
  const journalMode = journalModeRow(database);
  const observed = inspectHostWorkspaceDatabase(root, 'authority.db', workspace);
  expect(observed.schema).toBe('HostWorkspaceInspection/v1');
  expect(firstOf(observed.work, 'inspected Host work').state).toEqual(original.work);
  expect(observed.ledger_version).toEqual(original.ledgerVersion);
  expect(firstOf(observed.journals, 'ordinary inspected Journal').state).toEqual(ordinaryJournal.state);
  expect(observed.governance).toHaveLength(1);
  expect(firstOf(observed.governance, 'inspected governance operation').state.status).toBe('applied');
  expect(readFixtureHostRows(database)).toEqual(ordinaryRows);
  expect(await readFile(databasePath)).toEqual(bytes);
  expect(sqliteCatalogRows(database)).toEqual(schema);
  expect(journalModeRow(database)).toEqual(journalMode);
  expect(store.readHostStateSnapshot(identity)).toEqual(original);

  const admissionSql = requiredValue(
    requiredValue(
      schema.find((row) => row.name === 'agent_host_admission_attempt'),
      'admission table definition',
    ).sql,
    'admission table SQL',
  );

  expect(
    database.query<ScalarCountRow, []>('SELECT COUNT(*) AS count FROM agent_host_admission_attempt').get()?.count,
  ).toBe(0);

  if (schema.some((row) => row.name === 'agent_host_consumer_migration'))
    expect(database.query('SELECT * FROM agent_host_consumer_migration WHERE workspace_id=?').all(workspace)).toEqual(
      [],
    );

  const rows = () => ({
    host: hostStateRowsByWorkspace(database),
    governance: governanceRows(),
  });

  const originalRows = rows();
  database.exec('DROP TABLE agent_host_admission_attempt');
  let primaryFailure: { error: unknown } | undefined;

  try {
    const variantBytes = await readFile(databasePath);
    const variantSchema = sqliteCatalogRows(database);
    const withoutAdmissions = inspectHostWorkspaceDatabase(root, 'authority.db', workspace);
    expect(withoutAdmissions.admission_attempts).toEqual([]);
    expect(withoutAdmissions).toEqual(observed);
    expect(await readFile(databasePath)).toEqual(variantBytes);
    expect(sqliteCatalogRows(database)).toEqual(variantSchema);
    expect(journalModeRow(database)).toEqual(journalMode);
    expect(rows()).toEqual(originalRows);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          expect(
            database
              .query<SqliteNameRow, []>("SELECT name FROM sqlite_master WHERE name='agent_host_admission_attempt'")
              .get(),
          ).toBeNull();
          database.exec(admissionSql);
          expect(sqliteCatalogRows(database)).toEqual(schema);
          expect(rows()).toEqual(originalRows);
        },
      ],
      primaryFailure,
    );
  }

  expect(store.readHostStateSnapshot(identity)).toEqual(original);
  const missing = path.join(root, 'missing.sqlite');
  expect(existsSync(missing)).toBe(false);
  expect(() => inspectHostWorkspaceDatabase(root, 'missing.sqlite', workspace)).toThrow();
  expect(existsSync(missing)).toBe(false);

  if (performance.now() >= deadline)
    throw new Error('Readonly workspace inspection fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});
