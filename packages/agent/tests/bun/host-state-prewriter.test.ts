import { makePrewriterHostFixture } from '../helpers/binding-case-prewriter.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { writeFixtureLedger } from '../helpers/ledger-rollover-fixture.ts';
import { expect, test } from 'bun:test';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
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

test("a second prewriter wave cannot spend the first owner's pending preparation revisions", () => {
  const first = makePrewriterHostFixture();
  const second = makePrewriterHostFixture();

  try {
    const active = first.store.readHostStateSnapshot(first.workIdentity);
    const ledger = second.store.readHostStateSnapshot(second.workIdentity).ledger!;
    const workspace = ledger.workspace_id;
    const db = second.database;

    const issue = (owner: typeof first) =>
      owner.ledger.issueWave(owner.workId, 1, owner.ledger.resume(owner.workId, 1)!.version);

    // Co-locate an already issued sibling on a disjoint resource in this SQLite copy.
    const journal = { ...issue(first).state, workspace_id: workspace };
    const ticket = active.ledger!.tickets[0]!;
    const id = JSON.stringify([ticket.repository_id, ticket.project_ids, ticket.integrations_digest, ticket.work_id]);
    const ticketId = 'sibling-ticket';
    const work = { ...active.work!, workspace_id: workspace, lease: { ...active.work!.lease!, ticket_id: ticketId } };
    db.query("INSERT INTO agent_host_state VALUES(?,'work',?,?,?,?)").run(
      workspace,
      id,
      work.revision,
      canonicalJson(work),
      canonicalJsonDigest(work),
    );
    db.query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)').run(
      workspace,
      first.workId,
      1,
      2,
      canonicalJson(journal),
      canonicalJsonDigest(journal),
    );

    const resources = ['file:src/sibling.ts'];
    const claim = { ...active.ledger!.claims[0]!, claim_id: 'sibling-claim', ticket_id: ticketId, resources };

    const sibling = {
      ...ticket,
      ticket_id: ticketId,
      sequence: 2,
      contour_keys: resources,
      exclusive_resources: resources,
      active_resources: resources,
      claim_ids: [claim.claim_id],
    };

    const stage = (remaining: number) =>
      writeFixtureLedger(db, {
        ...ledger,
        tickets: [...ledger.tickets, sibling],
        claims: [...ledger.claims, claim],
        next_sequence: 3,
        revision: Number.MAX_SAFE_INTEGER - remaining,
      });

    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    stage(10);
    const before = db.serialize();
    expect(() => issue(second)).toThrow(/release revision capacity/);
    expect(db.serialize()).toEqual(before);
    // Two sets of four preparation writes, two releases and the archive.
    stage(11);
    expect(issue(second).state.items.every((item) => item.issue_id !== null)).toBe(true);
  } finally {
    first.close();
    second.close();
  }
});
