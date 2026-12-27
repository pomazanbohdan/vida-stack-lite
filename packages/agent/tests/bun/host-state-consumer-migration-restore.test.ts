import { expect, mock, spyOn, test } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as persistedRows from '../../src/config/host-persisted-row.ts';
import { MAX_CANONICAL_NODES } from '../../src/contracts/canonical-json-core.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { validateHostOperationReservation } from '../../src/governance/edictum-boundary.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { consumerMigrationRow } from '../helpers/consumer-migration-fixture.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';
import { currentConfigHostFixture } from '../helpers/host-state-config-fixture.ts';
import { sqliteSchemaRows, type PayloadSqlRow } from '../helpers/host-state-sql-readers.ts';
import { commitHostState, databasePath, fixture, firstOf, governanceRows } from '../helpers/host-state-test-shared.ts';
import { handles, identity, includeExistingLedger, invokeUnknownFunction } from '../helpers/host-state-test-shared.ts';
import { maintenanceBinding, maintenanceStore, parseJsonRecord } from '../helpers/host-state-test-shared.ts';
import { quiesceImportedState, registerHostStateFixtureHooks } from '../helpers/host-state-test-shared.ts';
import { requiredValue, root, type GovernanceSqlRow, type ScalarCountRow } from '../helpers/host-state-test-shared.ts';
import { type SessionLedgerSqlRow, withFixtureCleanup, workspace } from '../helpers/host-state-test-shared.ts';
import { failedFinalHostCaseTimeoutMs, writerFixture } from '../helpers/host-state-test-shared.ts';
import { completedRecoveryJournal, issuedCurrentWorkflowJournal } from '../helpers/owner-recovery-fixture.ts';
import {
  governanceCount,
  hostStateRows,
  hostStateRowsByWorkspace,
  replaceSessionLedgerRow,
  sessionLedgerRow,
} from '../helpers/session-ledger-readers.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

registerHostStateFixtureHooks({
  getStore: () => store,
  setStore: (value) => (store = value),
  getDatabase: () => database,
  setDatabase: (value) => (database = value),
  getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
  setPreserveHostFixtureRoot: (value) => (preserveHostFixtureRoot = value),
});

const consumerMigrationRestoreStage = async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const deadline = performance.now() + 5_000;
  const prepared = await writerFixture();
  const initial = prepared.seed;
  quiesceImportedState([initial.nextWork], initial.nextLedger);
  const first = commitHostState(initial);
  const second = fixture('second', 'file:src/other.ts');
  quiesceImportedState([second.nextWork], second.nextLedger);
  includeExistingLedger(second, first.ledger);
  second.expectedLedger = first.ledgerVersion;
  commitHostState(second);

  const journal = completedRecoveryJournal(
    { store, identity, root, database, workspace },
    identity.work_id,
    requiredValue(initial.nextWork.execution.run_id, 'migration retained run id'),
    prepared.source,
  );

  const journalRows = database.query<SessionLedgerSqlRow, []>(
    'SELECT workspace_id,work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt',
  );

  const retainedJournal = journalRows.all();
  const before = store.readWorkspaceSnapshot();
  const consumerFile = path.join(root, 'consumer-source.txt');
  const originalBytes = Buffer.from('original consumer source\n');
  writeFileSync(consumerFile, originalBytes);
  const competingHandle = new Database(databasePath, { strict: true });
  handles.push(competingHandle);
  const competing = new HostStateStore(competingHandle, workspace);

  const migration = maintenanceStore(),
    fence = migration.acquireMaintenanceFence(maintenanceBinding());

  expect(() => competing.recordAdmissionAttempt('held-fence', 1, { valid: 'fixture' })).toThrow(/maintenance fence/);
  expect(
    database.query<ScalarCountRow, []>('SELECT count(*) AS count FROM agent_host_admission_attempt').get()?.count,
  ).toBe(0);
  const counts = { callbacks: 0, ledgerReads: 0 };
  const originalReadStateRow = persistedRows.readWorkspaceStateSqlRow;

  const rowObserver = spyOn(persistedRows, 'readWorkspaceStateSqlRow').mockImplementation((...args) => {
    if (args[0] === database && args[1] === workspace && args[2] === 'ledger' && args[3] === 'shared')
      counts.ledgerReads++;

    return originalReadStateRow(...args);
  });

  const baseline = (() => {
    try {
      return migration.consumerMigrationState(fence, 'baseline', () => {
        counts.callbacks++;
        expect(() => store.recordAdmissionAttempt('blocked', 1, { valid: 'fixture' })).toThrow(/maintenance|nested/);

        return 'files archived';
      });
    } finally {
      rowObserver.mockRestore();
    }
  })();

  const planRow = requiredValue(
    consumerMigrationRow(database, workspace, fence.fence.binding.operation_id),
    'populated migration beforeimage',
  );

  const plan = parseJsonRecord(planRow.payload);
  const beforeRows = parseJsonRecord(JSON.stringify(plan.before));

  if (!Array.isArray(beforeRows.agent_host_state)) throw new Error('migration fixture state rows missing');
  const stateRows: readonly unknown[] = beforeRows.agent_host_state;
  const originalStateRow = parseJsonRecord(JSON.stringify(firstOf(beforeRows.agent_host_state, 'migration state row')));

  const corruptBeforeimages = [
    {
      ...beforeRows,
      agent_host_state: [{ ...originalStateRow, workspace_id: 'foreign-workspace' }, ...stateRows.slice(1)],
    },
    { ...beforeRows, agent_host_state: [...stateRows, originalStateRow] },
  ];

  return {
    baseline,
    before,
    competing,
    consumerFile,
    corruptBeforeimages,
    counts,
    deadline,
    fence,
    journal,
    journalRows,
    migration,
    originalBytes,
    plan,
    planRow,
    retainedJournal,
  };
};

test('consumer migration restore rolls back corrupted beforeimages and interrupted file publication', async () => {
  const stage = await consumerMigrationRestoreStage();
  const { competing, consumerFile, fence, journalRows, migration, originalBytes, plan, planRow } = stage;

  for (const corruptBeforeimage of stage.corruptBeforeimages) {
    const corruptPayload = JSON.stringify({ ...plan, before: corruptBeforeimage });
    const corruptDigest = createHash('sha256').update(corruptPayload).digest('hex');

    const restoringDigest = createHash('sha256')
      .update(JSON.stringify({ ...plan, before: corruptBeforeimage, status: 'restoring' }))
      .digest('hex');

    const replacePlan = database.query<never, [string, string, string, string, string, string]>(
      'UPDATE agent_host_consumer_migration SET payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND digest IN (?,?)',
    );

    expect(
      replacePlan.run(
        corruptPayload,
        corruptDigest,
        workspace,
        fence.fence.binding.operation_id,
        planRow.digest,
        planRow.digest,
      ).changes,
    ).toBe(1);
    let corruptCallbacks = 0;
    await withFixtureCleanup(async () => {
      expect(() =>
        migration.consumerMigrationState(fence, 'restore', () => {
          corruptCallbacks++;
        }),
      ).toThrow(/another workspace|UNIQUE constraint/);
      expect(corruptCallbacks).toBe(0);
      expect(journalRows.all()).toEqual([]);
      expect(migration.readWorkspaceSnapshot().work).toEqual([]);
    }, [
      () => {
        expect(
          replacePlan.run(
            planRow.payload,
            planRow.digest,
            workspace,
            fence.fence.binding.operation_id,
            corruptDigest,
            restoringDigest,
          ).changes,
        ).toBe(1);
      },
    ]);
  }

  writeFileSync(consumerFile, 'deterministic initialization failure output');
  expect(() =>
    migration.consumerMigrationState(fence, 'restore', () => {
      writeFileSync(consumerFile, originalBytes);
      throw Error('interrupted restore after exact file publication');
    }),
  ).toThrow(/interrupted restore/);
  expect(readFileSync(consumerFile)).toEqual(originalBytes);
  expect(database.inTransaction).toBe(false);
  expect(journalRows.all()).toEqual([]);
  expect(migration.readWorkspaceSnapshot().work).toHaveLength(0);
  expect(() => competing.recordAdmissionAttempt('interrupted-fence', 1, { valid: 'fixture' })).toThrow(
    /maintenance fence/,
  );

  const interrupted = requiredValue(
    consumerMigrationRow(database, workspace, fence.fence.binding.operation_id),
    'interrupted migration',
  );

  expect(parseJsonRecord(interrupted.payload).status).toBe('restoring');

  const retry = migration.consumerMigrationState(fence, 'restore', () => {
    expect(readFileSync(consumerFile)).toEqual(originalBytes);

    return 'files already restored';
  });

  expect(retry).toMatchObject({ status: 'restored', result: 'files already restored' });
  expect(journalRows.all()).toEqual(stage.retainedJournal);
  await migration.releaseMaintenanceFence(fence);

  if (performance.now() >= stage.deadline) throw new Error('Host migration history fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test('consumer migration keeps canonical SQLite in place, clears active rows and restores exact state under its held fence', async () => {
  const stage = await consumerMigrationRestoreStage();

  const { baseline, before, consumerFile, fence, journal, journalRows, migration, originalBytes, retainedJournal } =
    stage;

  expect(journal.state.completed).toHaveLength(1);
  expect(firstOf(firstOf(journal.state.completed, 'retained wave').items, 'retained item').observation?.status).toBe(
    'reported_complete',
  );
  expect(before.work).toHaveLength(2);
  expect(stage.counts.ledgerReads).toBe(1);
  expect(baseline.status).toBe('baseline');
  const cleared = migration.readWorkspaceSnapshot();
  expect(cleared.work).toHaveLength(0);
  expect(cleared.ledger).toBeNull();
  expect(journalRows.all()).toEqual([]);

  let restoreStateSnapshots = 0;
  const nativeQuery = database.query.bind(database);

  const observedRestoreQuery: typeof database.query = (sql) => {
    if (sql.includes(' FROM agent_host_state WHERE workspace_id=? ORDER BY rowid')) restoreStateSnapshots++;

    return nativeQuery(sql);
  };

  const restoreObserver = spyOn(database, 'query').mockImplementation(observedRestoreQuery);

  const restored = (() => {
    try {
      return migration.consumerMigrationState(fence, 'restore', () => {
        stage.counts.callbacks++;
        expect(() => store.recordAdmissionAttempt('blocked', 1, { valid: 'fixture' })).toThrow(/maintenance|nested/);
        expect(readFileSync(consumerFile)).toEqual(originalBytes);

        return 'files restored';
      });
    } finally {
      restoreObserver.mockRestore();
    }
  })();

  expect(restoreStateSnapshots).toBe(4);
  expect(restored.status).toBe('restored');
  expect(journalRows.all()).toEqual(retainedJournal);
  await migration.releaseMaintenanceFence(fence);
  const after = migration.readWorkspaceSnapshot();
  expect(after).toEqual({
    ...before,
    work: before.work.map((row) => ({ ...row, maintenanceGeneration: fence.fence.generation })),
  });
  expect(firstOf(after.work, 'restored consumer work').maintenanceGeneration).toBeGreaterThan(
    firstOf(before.work, 'baseline consumer work').maintenanceGeneration,
  );
  expect(stage.counts.callbacks).toBe(2);
  expect(readFileSync(consumerFile)).toEqual(originalBytes);

  if (performance.now() >= stage.deadline) throw new Error('Host migration history fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test(
  'consumer migration archives individually bounded governance rows beyond the aggregate ingress node budget',
  async () => {
    const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
    preserveHostFixtureRoot = 'case failed or timed out';
    const operation = reserveRequiredOperation(store, 'archive', '1'.repeat(64), '2'.repeat(64));
    store.transitionOperation(operation, 'commit_unknown');
    store.transitionOperation(operation, 'applied', '3'.repeat(64));

    const template = database
      .query<GovernanceSqlRow, []>("SELECT * FROM agent_host_governance WHERE kind='operation'")
      .get();

    if (!template) throw new Error('operation fixture row is missing');
    const basePayload = validateHostOperationReservation(parseJsonRecord(template.payload));
    const rowNodes = Object.keys(template).length + 1;
    const rowCount = Math.floor((MAX_CANONICAL_NODES - 1) / rowNodes) + 1;
    const insert = database.query<never, SQLQueryBindings[]>('INSERT INTO agent_host_governance VALUES(?,?,?,?,?,?,?)');
    const { kind, revision, store_id } = template;
    database
      .transaction(() => {
        for (let index = 1; index < rowCount; index++) {
          const key = createHash('sha256')
            .update('archive-operation-' + index)
            .digest('hex');

          const payload = { ...basePayload, operation_key: key };

          const digest = canonicalJsonDigest({
            workspace_id: workspace,
            store_id,
            kind,
            record_key: key,
            revision,
            payload,
          });

          insert.run(workspace, store_id, kind, key, revision, canonicalJson(payload), digest);
        }
      })
      .immediate();

    const rows = database
      .query<GovernanceSqlRow, [string]>('SELECT * FROM agent_host_governance WHERE workspace_id=? ORDER BY rowid')
      .all(workspace);

    expect(rows).toHaveLength(rowCount);
    expect(() => canonicalJsonDigest(rows.slice(0, -1))).not.toThrow();
    expect(() => canonicalJsonDigest(rows)).toThrow(/node budget/);

    const migration = maintenanceStore(),
      fence = migration.acquireMaintenanceFence(maintenanceBinding());

    let governanceDecodes = 0;
    const originalDecodeRow = persistedRows.decodeWorkspaceSqlRow;

    const decoderObserver = spyOn(persistedRows, 'decodeWorkspaceSqlRow').mockImplementation(
      new Proxy(originalDecodeRow, {
        // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Proxy apply trap forwards the receiver and validated args to the original decoder.
        apply(target, receiver: unknown, args: unknown[]) {
          if (args[0] === 'agent_host_governance' && args[2] === workspace && args[3] === database) governanceDecodes++;
          const result: unknown = invokeUnknownFunction(target, receiver, args);

          return result;
        },
      }),
    );

    try {
      expect(migration.consumerMigrationState(fence, 'baseline', () => undefined).status).toBe('baseline');
    } finally {
      decoderObserver.mockRestore();
    }

    expect(governanceDecodes).toBeGreaterThanOrEqual(rows.length);
    expect(governanceDecodes).toBeLessThanOrEqual(rows.length * 2);
    expect(governanceCount(database)).toBe(0);
    expect(migration.consumerMigrationState(fence, 'restore', () => undefined).status).toBe('restored');
    expect(
      database
        .query<GovernanceSqlRow, [string]>('SELECT * FROM agent_host_governance WHERE workspace_id=? ORDER BY rowid')
        .all(workspace),
    ).toEqual(rows);
    await migration.releaseMaintenanceFence(fence);

    if (performance.now() < deadline) preserveHostFixtureRoot = false;
  },
  failedFinalHostCaseTimeoutMs,
);

test('consumer migration restore refuses a prepared admission even when no WorkState was created', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const deadline = performance.now() + 5_000;

  const migration = maintenanceStore(),
    binding = maintenanceBinding();

  const first = migration.acquireMaintenanceFence(binding);
  migration.consumerMigrationState(first, 'baseline', () => undefined);
  await migration.releaseMaintenanceFence(first);
  const request = { minimum_valid_identity: 'fixture' };
  migration.recordAdmissionAttempt('failed-before-work', 1, request);

  const rows = () => ({
    admissions: database
      .query('SELECT * FROM agent_host_admission_attempt ORDER BY workspace_id,generation,work_id,attempt')
      .all(),
    host: hostStateRowsByWorkspace(database),
    governance: governanceRows(),
    schema: sqliteSchemaRows(database),
  });

  const beforeRetry = rows();
  expect(beforeRetry.admissions).toEqual([
    {
      workspace_id: workspace,
      generation: first.fence.generation,
      work_id: 'failed-before-work',
      attempt: 1,
      request_digest: canonicalJsonDigest(request),
    },
  ]);
  migration.recordAdmissionAttempt('failed-before-work', 1, request);
  expect(rows()).toEqual(beforeRetry);
  expect(() =>
    migration.recordAdmissionAttempt('failed-before-work', 1, { minimum_valid_identity: 'changed' }),
  ).toThrow('admission attempt retry differs');
  expect(rows()).toEqual(beforeRetry);
  const second = migration.acquireMaintenanceFence(binding);
  const files = mock(() => undefined);
  expect(() => migration.consumerMigrationState(second, 'restore', files)).toThrow(/new admission/);
  expect(files).not.toHaveBeenCalled();
  expect(migration.readWorkspaceSnapshot().work).toHaveLength(0);

  if (performance.now() >= deadline) throw new Error('Admission retry fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test('consumer migration rejects issued unknown journals before baseline filesystem effects', () => {
  const initial = currentConfigHostFixture();
  quiesceImportedState([initial.nextWork], initial.nextLedger);
  commitHostState(initial);

  const journal = issuedCurrentWorkflowJournal(
    { store, identity, root, database, workspace },
    identity.work_id,
    requiredValue(initial.nextWork.execution.run_id, 'migration run id'),
  ).journal;

  expect(journal.state.items.length).toBeGreaterThan(0);
  expect(journal.state.items.every((item) => item.issue_id !== null && item.observation === null)).toBe(true);
  const before = hostStateRows(database);

  const migration = maintenanceStore(),
    fence = migration.acquireMaintenanceFence(maintenanceBinding());

  const files = mock(() => undefined);

  const refuse = (payload: string) => {
    expect(() => migration.consumerMigrationState(fence, 'baseline', files)).toThrow(/outcome remains unknown/);
    expect(files).not.toHaveBeenCalled();
    expect(hostStateRows(database)).toEqual(before);
    expect(sessionLedgerRow(database)?.payload).toBe(payload);
  };

  refuse(canonicalJson(journal.state));
  const { items, step_id } = journal.state;
  const completed = [{ step_id: requiredValue(step_id, 'issued step'), items }];
  const payload = canonicalJson({ ...journal.state, step_id: null, items: [], completed });
  const digest = createHash('sha256').update(payload).digest('hex');
  const { revision, digest: prior } = journal.version;
  expect(replaceSessionLedgerRow(database, payload, digest, workspace, identity.work_id, revision, prior).changes).toBe(
    1,
  );
  refuse(payload);
});

test('consumer migration rejects foreign canonical rows appearing after its baseline', () => {
  const migration = maintenanceStore(),
    fence = migration.acquireMaintenanceFence(maintenanceBinding());

  migration.consumerMigrationState(fence, 'baseline', () => undefined);
  const foreign = fixture('foreign').nextWork;

  const key = JSON.stringify([
    foreign.binding.repository_id,
    foreign.binding.project_ids,
    foreign.binding.integrations_digest,
    foreign.binding.lifecycle_work_id,
  ]);

  database
    .query<never, SQLQueryBindings[]>('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
    .run(workspace, 'work', key, foreign.revision, canonicalJson(foreign), canonicalJsonDigest(foreign));
  const files = mock(() => undefined);
  expect(() => migration.consumerMigrationState(fence, 'restore', files)).toThrow(
    /new admission|changed canonical state/,
  );
  expect(files).not.toHaveBeenCalled();
  const storedRow = database.query<PayloadSqlRow, [string]>('SELECT payload FROM agent_host_state WHERE id=?').get(key);

  if (!storedRow) throw new Error('foreign host state row fixture is missing');
  expect(storedRow.payload).toBe(canonicalJson(foreign));
});
