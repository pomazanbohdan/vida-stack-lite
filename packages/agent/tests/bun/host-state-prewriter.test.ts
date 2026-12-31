import { withDispositionHistory, writeFixtureLedger } from '../helpers/ledger-rollover-fixture.ts';
import { attachIssuedPrewriter, makePrewriterHostFixture } from '../helpers/binding-case-prewriter.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { expect, test } from 'bun:test';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import {
  failedFinalHostCaseTimeoutMs,
  readFixtureHostRows,
  withFixtureCleanup,
} from '../helpers/host-state-test-shared.ts';
import { currentJournal as initialSourceJournal } from '../helpers/initial-source-work-fixture.ts';
import {
  buildRebindRequest,
  prepareReadonlyReplacement,
  runRebindDenialAndCommit,
  runResumeAndApprovals,
  withReadonlyReplacementStage,
} from '../helpers/prewriter-stages.ts';
import {
  pauseReadonlyDispatchHostFixture,
  withReadonlyDispatchHostFixture,
} from '../helpers/readonly-dispatch-host-fixture.ts';
import { readonlyDispatchRepairRows } from '../helpers/host-state-sql-readers.ts';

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

test('prewriter issuance stops on missing release capacity before a drain marker exists', () => {
  const owner = makePrewriterHostFixture();

  try {
    const db = owner.database;
    const ledger = owner.store.readHostStateSnapshot(owner.workIdentity).ledger!;
    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    writeFixtureLedger(db, withDispositionHistory(ledger, 4094));
    const journal = owner.ledger.resume(owner.workId, 1)!;
    const issue = () => owner.ledger.issueWave(owner.workId, 1, journal.version);
    const before = readFixtureHostRows(db);
    expect(() => issue()).toThrow(/release record capacity/);
    expect(owner.store.isLedgerDraining()).toBe(true);
    expect(readFixtureHostRows(db)).toEqual(before);
    expect(owner.ledger.resume(owner.workId, 1)).toEqual(journal);
    expect(issue).toThrow(/admission stopped until rollover/);
  } finally {
    owner.close();
  }
});

test("a second prewriter wave cannot spend the first owner's pending preparation revisions", () => {
  const second = makePrewriterHostFixture();

  try {
    const ledger = second.store.readHostStateSnapshot(second.workIdentity).ledger!;
    const db = second.database;

    const issue = (owner: typeof second) =>
      owner.ledger.issueWave(owner.workId, 1, owner.ledger.resume(owner.workId, 1)!.version);

    const { stage } = attachIssuedPrewriter(db, ledger);

    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    stage(10);
    const before = readFixtureHostRows(db);
    const writer = second.ledger.sessionProducerBinding().database;
    writer.exec(
      'CREATE TEMP TRIGGER skip_stop BEFORE INSERT ON agent_host_ledger_drain BEGIN SELECT RAISE(IGNORE); END',
    );
    const image = db.serialize();
    expect(() => issue(second)).toThrow(/drain marker missing/);
    expect(db.serialize()).toEqual(image);
    writer.exec('DROP TRIGGER skip_stop');
    expect(() => issue(second)).toThrow(/release revision capacity/);
    expect(readFixtureHostRows(db)).toEqual(before);
    expect(db.query('SELECT workspace_id FROM agent_host_ledger_drain').all()).toEqual([
      { workspace_id: ledger.workspace_id },
    ]);

    // Restoring capacity alone cannot reopen admission. Clear only the fixture marker for the exact-boundary probe.
    stage(11);
    const stopped = db.serialize();
    expect(() => issue(second)).toThrow(/admission stopped until rollover/);
    expect(db.serialize()).toEqual(stopped);
    db.query('DELETE FROM agent_host_ledger_drain WHERE workspace_id=?').run(ledger.workspace_id);
    // Two sets of four preparation writes, two releases and the archive.
    expect(issue(second).state.items.every((item) => item.issue_id !== null)).toBe(true);
  } finally {
    second.close();
  }
});
