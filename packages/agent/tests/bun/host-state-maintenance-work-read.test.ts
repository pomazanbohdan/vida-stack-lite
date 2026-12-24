import { describe, expect, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { fixture, maintenanceBinding, maintenanceStore, workspace } from '../helpers/host-state-test-shared.ts';
import { registerHostStateFixtureHooks } from '../helpers/host-state-test-shared.ts';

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
function persistWorks(count: number, faults: Readonly<Record<number, Fault>> = {}): void {
  for (let index = 0; index < count; index += 1) {
    const work = fixture(workId(index)).nextWork;
    const fault = faults[index];
    work.lease = null;
    work.execution.status = 'suspended';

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
