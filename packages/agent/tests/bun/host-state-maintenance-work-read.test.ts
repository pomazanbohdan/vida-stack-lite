import { describe, expect, spyOn, test } from 'bun:test';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import {
  insertSharedLedger,
  acquireRolloverFence,
  rolloverStore,
  withRolloverReadBudget,
} from '../helpers/ledger-rollover-fixture.ts';
import { canonicalJson, canonicalJsonDigest, MAX_CANONICAL_BYTES } from '../../src/contracts/public-ingress.ts';
import { fixture, maintenanceBinding, maintenanceStore, workspace } from '../helpers/host-state-test-shared.ts';
import { registerHostStateFixture } from '../helpers/host-state-fixture.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';

const suite = registerHostStateFixture();

type Fault = 'foreign project' | 'corrupt digest' | 'foreign key';

const workId = (index: number) => 'work-' + String(index).padStart(3, '0');

/** Persisted quiescent Works, written directly so each case can place one bad row anywhere. */
function persistWorks(
  count: number,
  faults: Readonly<Record<number, Fault>> = {},
  status: 'active' | 'suspended' = 'suspended',
): void {
  for (let index = 0; index < count; index += 1) {
    const work = fixture(workId(index)).nextWork;
    const fault = faults[index];
    work.lease = null;
    work.execution.status = status;

    // Keys sort by repository id before project ids, so this keeps the rows in index order.
    work.binding.repository_id = 'repository-' + workId(index);

    if (fault === 'foreign project') work.binding.project_ids = ['foreign'];

    const { repository_id, project_ids, integrations_digest, lifecycle_work_id } = work.binding;

    const id = JSON.stringify([
      repository_id,
      project_ids,
      integrations_digest,
      fault === 'foreign key' ? lifecycle_work_id + '-other' : lifecycle_work_id,
    ]);

    suite.database
      .query("INSERT INTO agent_host_state(workspace_id,kind,id,revision,payload,digest) VALUES(?,'work',?,1,?,?)")
      .run(workspace, id, canonicalJson(work), fault === 'corrupt digest' ? '0'.repeat(64) : canonicalJsonDigest(work));
  }
}

describe('maintenance fence Work read', () => {
  for (const count of [0, 1, 100])
    test(`acquisition reads ${count} Works with one query`, () => {
      suite.store = maintenanceStore();
      persistWorks(count);

      if (count === 100) {
        const last = suite.database
          .query<{ id: string; digest: string }, [string]>(
            "SELECT id,digest FROM agent_host_state WHERE workspace_id=? AND kind='work' ORDER BY id DESC LIMIT 1",
          )
          .get(workspace)!;

        const update = suite.database.query(
          "UPDATE agent_host_state SET digest=? WHERE workspace_id=? AND kind='work' AND id=?",
        );

        update.run('0'.repeat(64), workspace, last.id);
        expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow(/row integrity differs/);
        expect(suite.store.readMaintenanceFence()).toBeNull();
        update.run(last.digest, workspace, last.id);
      }

      const query = spyOn(suite.database, 'query');

      try {
        expect(suite.store.acquireMaintenanceFence(maintenanceBinding()).fence.status).toBe('held');
        const reads = query.mock.calls.map(([sql]) => String(sql)).filter((sql) => /FROM agent_host_state\b/.test(sql));

        expect(reads.filter((sql) => sql.includes("kind='work'"))).toHaveLength(1);
        // The one remaining keyed read is the shared Ledger.
        expect(reads).toHaveLength(2);
      } finally {
        query.mockRestore();
      }
    });

  function prepareSegment() {
    const { nextLedger } = fixture();
    nextLedger.tickets = [];
    nextLedger.claims = [];
    const head = insertSharedLedger(suite.database, nextLedger);
    installLedgerRolloverSchemaOnCopy(suite.database, sha256Hex(suite.database.serialize()));
    suite.store = rolloverStore(suite.database, ['project']);

    return head;
  }

  function prepareRollover() {
    const head = prepareSegment();
    const fence = acquireRolloverFence(suite.store, 'catalog-read', ['project']);
    const commit = () => suite.store.commitLedgerRollover(fence, head);

    return { commit, head };
  }

  test('an empty stopped capture table still requires the locator columns', () => {
    persistWorks(1, {}, 'active');
    const { commit } = prepareRollover();
    suite.database.exec('DROP TABLE IF EXISTS agent_host_stopped_source_capture');
    suite.database.exec('CREATE TABLE agent_host_stopped_source_capture(workspace_id TEXT,work_id TEXT)');
    const before = sha256Hex(suite.database.serialize());
    expect(commit).toThrow(/no such column/);
    expect(sha256Hex(suite.database.serialize())).toBe(before);
  });

  test('duplicate stopped captures refuse a suspended Work before resolving its Journal', () => {
    persistWorks(1);
    prepareSegment();

    const acquire = () => acquireRolloverFence(suite.store, 'catalog-read', ['project']);

    expect(acquire).toThrow(/no Journal/);
    expect(suite.store.readMaintenanceFence()).toBeNull();
    suite.database.exec(
      'CREATE TABLE IF NOT EXISTS agent_host_stopped_source_capture(workspace_id TEXT,work_id TEXT,attempt INTEGER,action_id TEXT)',
    );
    suite.database
      .query(
        "INSERT INTO agent_host_stopped_source_capture(workspace_id,work_id,attempt,action_id) VALUES(?,?,1,'a'),(?,?,1,'b')",
      )
      .run(workspace, workId(0), workspace, workId(0));
    expect(acquire).toThrow(/no archive locator/);
    expect(suite.store.readMaintenanceFence()).toBeNull();
  });

  test('rollover checks capture tables once per phase for 100 unleased Works and observes schema changes', () => {
    checkCaptureReads(100, 2);
  });

  test('rollover checks the last Work in a second capture batch', () => {
    checkCaptureReads(257, 4);
  });

  function checkCaptureReads(count: number, reads: number) {
    persistWorks(count, {}, 'active');
    const last = workId(count - 1);
    const { commit, head } = prepareRollover();

    suite.database.exec(
      'CREATE TABLE IF NOT EXISTS agent_host_stopped_source_capture (workspace_id TEXT,work_id TEXT,attempt INTEGER,action_id TEXT)',
    );

    const stopped = suite.database.query(
      'INSERT INTO agent_host_stopped_source_capture(workspace_id,work_id,attempt,action_id) VALUES(?,?,1,?)',
    );

    stopped.run('foreign', last, 'other');
    stopped.run(workspace, workId(count), 'outside');
    stopped.run(workspace, last, 'a');
    stopped.run(workspace, last, 'b');
    const duplicate = sha256Hex(suite.database.serialize());
    expect(commit).toThrow(/no archive locator/);
    expect(sha256Hex(suite.database.serialize())).toBe(duplicate);
    suite.database
      .query('DELETE FROM agent_host_stopped_source_capture WHERE workspace_id=? AND work_id=?')
      .run(workspace, last);
    suite.database.exec(
      'CREATE TABLE agent_host_historical_terminal_synthesis_capture (workspace_id TEXT,work_id TEXT)',
    );
    suite.database
      .query('INSERT INTO agent_host_historical_terminal_synthesis_capture VALUES(?,?)')
      .run(workspace, last);
    const before = sha256Hex(suite.database.serialize());
    expect(commit).toThrow(/no archive locator/);
    expect(sha256Hex(suite.database.serialize())).toBe(before);
    suite.database.exec("UPDATE agent_host_historical_terminal_synthesis_capture SET workspace_id='foreign'");
    expect(withRolloverReadBudget(suite.database, commit, reads).archived_head).toEqual(head);
  }

  test('maintenance streams governance once and verifies each store generation in every scan', async () => {
    suite.store = maintenanceStore();

    for (const id of ['alpha', 'beta']) {
      for (let i = 0; i < 12; i++) {
        const token = reserveRequiredOperation(suite.store, id, sha256Hex('operation-' + i), sha256Hex('request-' + i));
        suite.store.transitionOperation(token, 'commit_unknown');
        suite.store.transitionOperation(token, 'applied', sha256Hex('result-' + i));
      }
    }

    const query = spyOn(suite.database, 'query');
    const binding = maintenanceBinding();

    try {
      const held = suite.store.acquireMaintenanceFence(binding);
      const reads = query.mock.calls.map(([sql]) => String(sql));

      // Two producer checks plus one workspace scan.
      expect(reads.filter((sql) => sql.includes(' FROM agent_host_governance WHERE'))).toHaveLength(3);
      expect(reads.filter((sql) => sql.includes(' FROM agent_host_governance_stores WHERE'))).toHaveLength(2);
      await suite.store.releaseMaintenanceFence(held);
    } finally {
      query.mockRestore();
    }

    const original = suite.database
      .query<{ digest: string }, []>("SELECT digest FROM agent_host_governance_stores WHERE store_id='beta'")
      .get()!;

    const update = suite.database.query("UPDATE agent_host_governance_stores SET digest=? WHERE store_id='beta'");
    update.run('0'.repeat(64));
    const before = sha256Hex(suite.database.serialize());
    expect(() => suite.store.acquireMaintenanceFence(binding)).toThrow(/governance store identity mismatch/);
    expect(sha256Hex(suite.database.serialize())).toEqual(before);
    update.run(original.digest);

    const last = suite.database
      .query<{ record_key: string; payload: string }, []>(
        "SELECT record_key,payload FROM agent_host_governance WHERE store_id='beta' ORDER BY record_key DESC LIMIT 1",
      )
      .get()!;

    const replace = suite.database.query(
      "UPDATE agent_host_governance SET payload=? WHERE store_id='beta' AND record_key=?",
    );

    replace.run('{}', last.record_key);
    expect(() => suite.store.acquireMaintenanceFence(binding)).toThrow(/row integrity differs/);
    replace.run('x'.repeat(MAX_CANONICAL_BYTES + 1), last.record_key);
    expect(() => suite.store.acquireMaintenanceFence(binding)).toThrow(/payload must be text/);
    replace.run(last.payload, last.record_key);
    expect(suite.store.acquireMaintenanceFence(binding).fence.status).toBe('held');
  });

  const denials: Readonly<Record<Fault, RegExp>> = {
    'foreign project': /maintenance scope excludes persisted project/,
    'corrupt digest': /row integrity differs/,
    'foreign key': /stored work key mismatch/,
  };

  for (const fault of ['foreign project', 'corrupt digest', 'foreign key'] as const)
    for (const position of [0, 2, 4])
      test(`denies a ${fault} at row ${position} of 5 and writes no fence`, () => {
        suite.store = maintenanceStore();
        persistWorks(5, { [position]: fault });

        expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow(denials[fault]);
        expect(suite.store.readMaintenanceFence()).toBeNull();
      });

  for (const [first, second] of [
    ['foreign project', 'corrupt digest'],
    ['corrupt digest', 'foreign project'],
  ] as const)
    test(`reports the earlier ${first} before a later ${second}`, () => {
      suite.store = maintenanceStore();
      persistWorks(3, { 1: first, 2: second });

      expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow(denials[first]);
    });
});
