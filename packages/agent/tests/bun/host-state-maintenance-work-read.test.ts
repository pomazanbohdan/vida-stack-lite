import { describe, expect, spyOn, test } from 'bun:test';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { coordinationLedgerJson } from '../../src/contracts/envelopes.ts';
import { acquireRolloverFence, rolloverStore, withRolloverReadBudget } from '../helpers/ledger-rollover-fixture.ts';
import type { Database } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest, MAX_CANONICAL_BYTES } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { fixture, maintenanceBinding, maintenanceStore, workspace } from '../helpers/host-state-test-shared.ts';
import { registerHostStateFixtureHooks } from '../helpers/host-state-test-shared.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';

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

    database
      .query("INSERT INTO agent_host_state(workspace_id,kind,id,revision,payload,digest) VALUES(?,'work',?,1,?,?)")
      .run(workspace, id, canonicalJson(work), fault === 'corrupt digest' ? '0'.repeat(64) : canonicalJsonDigest(work));
  }
}

describe('maintenance fence Work read', () => {
  for (const count of [0, 1, 100])
    test(`acquisition reads ${count} Works with one query`, () => {
      store = maintenanceStore();
      persistWorks(count);
      const query = spyOn(database, 'query');

      try {
        expect(store.acquireMaintenanceFence(maintenanceBinding()).fence.status).toBe('held');
        const reads = query.mock.calls.map(([sql]) => String(sql)).filter((sql) => /FROM agent_host_state\b/.test(sql));

        expect(reads.filter((sql) => sql.includes("kind='work'"))).toHaveLength(1);
        // The one remaining keyed read is the shared Ledger.
        expect(reads).toHaveLength(2);
      } finally {
        query.mockRestore();
      }
    });

  function prepareRollover() {
    const { nextLedger } = fixture();
    nextLedger.tickets = [];
    nextLedger.claims = [];
    const payload = coordinationLedgerJson(nextLedger);
    const head = { revision: nextLedger.revision, digest: sha256Hex(payload) };
    database
      .query("INSERT INTO agent_host_state VALUES(?,'ledger','shared',?,?,?)")
      .run(workspace, head.revision, payload, head.digest);
    installLedgerRolloverSchemaOnCopy(database, sha256Hex(database.serialize()));
    store = rolloverStore(database, ['project']);
    const fence = acquireRolloverFence(store, 'catalog-read', ['project']);
    const commit = () => store.commitLedgerRollover(fence, head);

    return { commit, head };
  }

  test('an empty stopped capture table still requires the locator columns', () => {
    persistWorks(1, {}, 'active');
    const { commit } = prepareRollover();
    database.exec('DROP TABLE IF EXISTS agent_host_stopped_source_capture');
    database.exec('CREATE TABLE agent_host_stopped_source_capture(workspace_id TEXT,work_id TEXT)');
    const before = sha256Hex(database.serialize());
    expect(commit).toThrow(/no such column/);
    expect(sha256Hex(database.serialize())).toBe(before);
  });

  test('duplicate stopped captures refuse a suspended Work before resolving its Journal', () => {
    persistWorks(1);
    const { commit } = prepareRollover();
    database.exec(
      'CREATE TABLE IF NOT EXISTS agent_host_stopped_source_capture(workspace_id TEXT,work_id TEXT,attempt INTEGER,action_id TEXT)',
    );
    database
      .query(
        "INSERT INTO agent_host_stopped_source_capture(workspace_id,work_id,attempt,action_id) VALUES(?,?,1,'a'),(?,?,1,'b')",
      )
      .run(workspace, workId(0), workspace, workId(0));
    expect(commit).toThrow(/no archive locator/);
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

    database.exec(
      'CREATE TABLE IF NOT EXISTS agent_host_stopped_source_capture (workspace_id TEXT,work_id TEXT,attempt INTEGER,action_id TEXT)',
    );

    const stopped = database.query(
      'INSERT INTO agent_host_stopped_source_capture(workspace_id,work_id,attempt,action_id) VALUES(?,?,1,?)',
    );

    stopped.run('foreign', last, 'other');
    stopped.run(workspace, workId(count), 'outside');
    stopped.run(workspace, last, 'a');
    stopped.run(workspace, last, 'b');
    const duplicate = sha256Hex(database.serialize());
    expect(commit).toThrow(/no archive locator/);
    expect(sha256Hex(database.serialize())).toBe(duplicate);
    database
      .query('DELETE FROM agent_host_stopped_source_capture WHERE workspace_id=? AND work_id=?')
      .run(workspace, last);
    database.exec('CREATE TABLE agent_host_historical_terminal_synthesis_capture (workspace_id TEXT,work_id TEXT)');
    database.query('INSERT INTO agent_host_historical_terminal_synthesis_capture VALUES(?,?)').run(workspace, last);
    const before = sha256Hex(database.serialize());
    expect(commit).toThrow(/no archive locator/);
    expect(sha256Hex(database.serialize())).toBe(before);
    database.exec("UPDATE agent_host_historical_terminal_synthesis_capture SET workspace_id='foreign'");
    expect(withRolloverReadBudget(database, commit, reads).archived_head).toEqual(head);
  }

  test('maintenance streams governance once and verifies each store generation in every scan', async () => {
    store = maintenanceStore();

    for (const id of ['alpha', 'beta']) {
      for (let i = 0; i < 12; i++) {
        const token = reserveRequiredOperation(store, id, sha256Hex('operation-' + i), sha256Hex('request-' + i));
        store.transitionOperation(token, 'commit_unknown');
        store.transitionOperation(token, 'applied', sha256Hex('result-' + i));
      }
    }

    const query = spyOn(database, 'query');
    const binding = maintenanceBinding();

    try {
      const held = store.acquireMaintenanceFence(binding);
      const reads = query.mock.calls.map(([sql]) => String(sql));

      // Two producer checks plus one workspace scan.
      expect(reads.filter((sql) => sql.includes(' FROM agent_host_governance WHERE'))).toHaveLength(3);
      expect(reads.filter((sql) => sql.includes(' FROM agent_host_governance_stores WHERE'))).toHaveLength(2);
      await store.releaseMaintenanceFence(held);
    } finally {
      query.mockRestore();
    }

    const original = database
      .query<{ digest: string }, []>("SELECT digest FROM agent_host_governance_stores WHERE store_id='beta'")
      .get()!;

    const update = database.query("UPDATE agent_host_governance_stores SET digest=? WHERE store_id='beta'");
    update.run('0'.repeat(64));
    const before = sha256Hex(database.serialize());
    expect(() => store.acquireMaintenanceFence(binding)).toThrow(/governance store identity mismatch/);
    expect(sha256Hex(database.serialize())).toEqual(before);
    update.run(original.digest);

    const last = database
      .query<{ record_key: string; payload: string }, []>(
        "SELECT record_key,payload FROM agent_host_governance WHERE store_id='beta' ORDER BY record_key DESC LIMIT 1",
      )
      .get()!;

    const replace = database.query("UPDATE agent_host_governance SET payload=? WHERE store_id='beta' AND record_key=?");
    replace.run('{}', last.record_key);
    expect(() => store.acquireMaintenanceFence(binding)).toThrow(/row integrity differs/);
    replace.run('x'.repeat(MAX_CANONICAL_BYTES + 1), last.record_key);
    expect(() => store.acquireMaintenanceFence(binding)).toThrow(/payload must be text/);
    replace.run(last.payload, last.record_key);
    expect(store.acquireMaintenanceFence(binding).fence.status).toBe('held');
  });

  const denials: Readonly<Record<Fault, RegExp>> = {
    'foreign project': /maintenance scope excludes persisted project/,
    'corrupt digest': /row integrity differs/,
    'foreign key': /stored work key mismatch/,
  };

  for (const fault of ['foreign project', 'corrupt digest', 'foreign key'] as const)
    for (const position of [0, 2, 4])
      test(`denies a ${fault} at row ${position} of 5 and writes no fence`, () => {
        store = maintenanceStore();
        persistWorks(5, { [position]: fault });

        expect(() => store.acquireMaintenanceFence(maintenanceBinding())).toThrow(denials[fault]);
        expect(store.readMaintenanceFence()).toBeNull();
      });

  for (const [first, second] of [
    ['foreign project', 'corrupt digest'],
    ['corrupt digest', 'foreign project'],
  ] as const)
    test(`reports the earlier ${first} before a later ${second}`, () => {
      store = maintenanceStore();
      persistWorks(3, { 1: first, 2: second });

      expect(() => store.acquireMaintenanceFence(maintenanceBinding())).toThrow(denials[first]);
    });
});
