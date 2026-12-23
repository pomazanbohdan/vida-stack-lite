import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import {
  failedFinalHostCaseTimeoutMs,
  readFixtureHostRows,
  registerHostStateFixtureHooks,
  withFixtureCleanup,
} from '../helpers/host-state-test-shared.ts';
import { currentJournal as initialSourceJournal } from '../helpers/initial-source-work-fixture.ts';
import {
  buildRebindRequest,
  prepareReadonlyReplacement,
  runArchiveCorpus,
  runCasAndProofDenials,
  runEngineAndArchiveLoops,
  runHappyTransition,
  runInvalidVerifiersAndTrigger,
  runRebindDenialAndCommit,
  runRecoveryFields,
  runRecoveryViews,
  runResumeAndApprovals,
  runStaleRetryDenial,
  withPrewriterStage,
  withReadonlyReplacementStage,
} from '../helpers/prewriter-stages.ts';
import {
  pauseReadonlyDispatchHostFixture,
  withReadonlyDispatchHostFixture,
} from '../helpers/readonly-dispatch-host-fixture.ts';
import { readonlyDispatchRepairRows } from '../helpers/host-state-sql-readers.ts';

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

test(
  'failed prewriter transition fences stale CAS expectations and synchronous proof failures without persisting recovery',
  async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    await withPrewriterStage((stage) => {
      runCasAndProofDenials(stage);
    });
    preserveHostFixtureRoot = false;
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'failed prewriter transition rolls back a controlled journal write and persists the exact recovery view',
  async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    await withPrewriterStage(async (stage) => {
      const denials = runCasAndProofDenials(stage);

      await runInvalidVerifiersAndTrigger(stage, denials);
      runHappyTransition(stage);

      runRecoveryViews(stage);
    });
    preserveHostFixtureRoot = false;
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'failed prewriter transition retains the archived failure corpus and exact recovery receipt fields',
  async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    await withPrewriterStage(async (stage) => {
      const denials = runCasAndProofDenials(stage);

      await runInvalidVerifiersAndTrigger(stage, denials);
      const result = runHappyTransition(stage);
      const views = runRecoveryViews(stage);

      runArchiveCorpus(stage, views);
      runRecoveryFields(stage, views, result);
    });
    preserveHostFixtureRoot = false;
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'Host failed prewriter transition atomically retains failed reports and original receipt while binding fresh requests',
  async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    await withPrewriterStage(async (stage) => {
      const denials = runCasAndProofDenials(stage);

      await runInvalidVerifiersAndTrigger(stage, denials);
      const result = runHappyTransition(stage);
      const views = runRecoveryViews(stage);

      runArchiveCorpus(stage, views);
      runRecoveryFields(stage, views, result);
      runEngineAndArchiveLoops(stage, views);
      runStaleRetryDenial(stage, denials);
    });
    preserveHostFixtureRoot = false;
  },
  failedFinalHostCaseTimeoutMs,
);

test('native readonly dispatch repair retains its issued UNKNOWN through deterministic intent and exact retry', async () => {
  await withReadonlyDispatchHostFixture(async (current, deadline) => {
    const { store, item, issueId, paused, journal, plan, db } = pauseReadonlyDispatchHostFixture(current);
    const persistedBefore = readFixtureHostRows(db);

    const repairRows = () =>
      db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_readonly_dispatch_repair'")
        .get() === null
        ? []
        : readonlyDispatchRepairRows(db);

    expect(repairRows()).toEqual([]);

    for (const [denied, error] of [
      [
        { ...plan, work_version: { ...plan.work_version, revision: plan.work_version.revision + 1 } },
        'state compare-and-swap conflict',
      ],
      [
        { ...plan, ledger_version: { ...plan.ledger_version, revision: plan.ledger_version.revision + 1 } },
        'state compare-and-swap conflict',
      ],
      [
        { ...plan, mastra_version: { ...plan.mastra_version, revision: plan.mastra_version.revision + 1 } },
        'state compare-and-swap conflict',
      ],
      [
        { ...plan, maintenance_generation: plan.maintenance_generation + 1 },
        'maintenance generation is stale or missing',
      ],
      [
        { ...plan, config_digest: '0'.repeat(64) },
        'read-only dispatch repair plan is stale or differs from deterministic current state',
      ],
    ] as const) {
      expect(() => store.commitReadOnlyDispatchRepair(denied)).toThrow(error);
      expect(readFixtureHostRows(db)).toEqual(persistedBefore);
      expect(repairRows()).toEqual([]);
    }

    expect(() => db.transaction(() => store.commitReadOnlyDispatchRepair(plan)).deferred()).toThrow(
      'nested read-only dispatch repair transaction forbidden',
    );
    expect(readFixtureHostRows(db)).toEqual(persistedBefore);
    expect(repairRows()).toEqual([]);
    expect(store.commitReadOnlyDispatchRepair(plan)).toEqual(plan);
    expect(store.commitReadOnlyDispatchRepair(plan)).toEqual(plan);
    const rows = db.query('SELECT generation,payload,digest FROM agent_host_readonly_dispatch_repair');
    const originalRows = [{ generation: 1, payload: canonicalJson(plan), digest: plan.digest }];
    expect(rows.all()).toEqual(originalRows);

    for (const corrupted of [
      { column: 'payload', value: 'conflicting payload' },
      { column: 'digest', value: 'conflicting digest' },
      { column: 'payload', value: new Uint8Array([0]) },
      { column: 'digest', value: new Uint8Array([0]) },
    ] as const) {
      await withFixtureCleanup(async () => {
        expect(
          db.query(`UPDATE agent_host_readonly_dispatch_repair SET ${corrupted.column}=?`).run(corrupted.value).changes,
        ).toBe(1);
        const conflictingRows = rows.all();
        expect(() => store.commitReadOnlyDispatchRepair(plan)).toThrow(
          'existing read-only dispatch repair generation differs',
        );
        expect(rows.all()).toEqual(conflictingRows);
        expect(readFixtureHostRows(db)).toEqual(persistedBefore);
      }, [
        () => {
          expect(
            db
              .query('UPDATE agent_host_readonly_dispatch_repair SET payload=?,digest=?')
              .run(canonicalJson(plan), plan.digest).changes,
          ).toBe(1);
        },
      ]);
    }

    expect(rows.all()).toEqual(originalRows);
    expect(plan).toMatchObject({ prior_outcome: 'unknown', replacement_generation: 1, status: 'prepared' });
    expect(plan.prior_issue_id).toBe(issueId);
    expect(plan.replacement_issue_id).not.toBe(issueId);
    expect(store.readHostStateSnapshot(current.identity)).toEqual(paused);
    expect(initialSourceJournal(current)).toEqual(journal);
    expect(initialSourceJournal(current).state.items[0]).toEqual(item);
    expect(performance.now()).toBeLessThan(deadline);
  });
});

test(
  'native readonly replacement activation resumes the paused owner and admits one current source approval',
  async () => {
    await withReadonlyReplacementStage((stage) => {
      const prepared = prepareReadonlyReplacement(stage);

      runResumeAndApprovals(prepared);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'native readonly replacement runtime rebind retires only its admitted source approval and retains UNKNOWN history',
  async () => {
    await withReadonlyReplacementStage(async (stage) => {
      const prepared = prepareReadonlyReplacement(stage);
      const resumed = runResumeAndApprovals(prepared);
      const rebind = buildRebindRequest(resumed);

      await runRebindDenialAndCommit(rebind);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
