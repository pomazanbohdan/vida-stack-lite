import { describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { type HostStateStore, runConsumerMigrationState } from '../../src/host-state.ts';
import { invokeUntrusted } from '../helpers/untrusted-call.ts';
import {
  consumerMigrationRow,
  runBaselineWrapperArc,
  runCloseFailureTriplet,
  runReleaseTamper,
} from '../helpers/consumer-migration-fixture.ts';
import {
  maintenanceBinding,
  maintenanceStore,
  parseJsonRecord,
  registerHostStateFixtureHooks,
  requiredValue,
  type ScalarCountRow,
  withFixtureCleanup,
  workspace,
} from '../helpers/host-state-test-shared.ts';

test('consumer migration rejects invalid inputs before resolving the repository', async () => {
  const input = { repositoryRoot: '', actor: 'fixture', operationId: 'fixture', mode: 'baseline' };

  for (const [request, callback, reason] of [
    [{ ...input, operationId: 123 }, () => {}, 'attribution'],
    [{ ...input, actor: 123 }, () => {}, 'attribution'],
    [{ ...input, mode: 'other' }, () => {}, 'operation'],
    [input, null, 'operation'],
  ] as const) {
    const result = invokeUntrusted(runConsumerMigrationState, [request, callback]);
    await expect(result).rejects.toThrow('consumer migration ' + reason + ' invalid');
  }
});

test.each(['baseline-restore', 'callback-retry', 'inflight-denial', 'absent-workflow'] as const)(
  'consumer migration wrapper %s preserves private workflow bytes and exact operation identity',
  async (mode) => {
    await runBaselineWrapperArc(mode);
  },
);

test.each(['close-error', 'close-undefined', 'close-return'] as const)(
  'consumer migration wrapper %s preserves private workflow bytes and exact operation identity',
  async (mode) => {
    await runCloseFailureTriplet(mode);
  },
);

test.each(['release-missing', 'release-digest', 'release-binding', 'release-status'] as const)(
  'consumer migration wrapper %s preserves private workflow bytes and exact operation identity',
  async (mode) => {
    await runReleaseTamper(mode);
  },
);

describe('Stored migration plan', () => {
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

  test('consumer migration rejects incomplete beforeimages before invoking the file callback', async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const migration = maintenanceStore();
    const fence = migration.acquireMaintenanceFence(maintenanceBinding());
    migration.consumerMigrationState(fence, 'baseline', () => undefined);

    const original = requiredValue(
      consumerMigrationRow(database, workspace, fence.fence.binding.operation_id),
      'migration beforeimage row',
    );

    const plan = parseJsonRecord(original.payload);
    const before = parseJsonRecord(JSON.stringify(plan.before));

    const malformed = [
      null,
      [],
      ...Object.keys(before).map((missing) =>
        Object.fromEntries(Object.entries(before).filter(([key]) => key !== missing)),
      ),
      { ...before, agent_host_state: {} },
      { ...before, unexpected_table: [] },
    ];

    const replace = database.query<never, [string, string, string, string, string]>(
      'UPDATE agent_host_consumer_migration SET payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND digest=?',
    );

    let calls = 0;

    for (const invalid of malformed) {
      const payload = JSON.stringify({ ...plan, before: invalid });
      const digest = createHash('sha256').update(payload).digest('hex');
      expect(replace.run(payload, digest, workspace, fence.fence.binding.operation_id, original.digest).changes).toBe(
        1,
      );
      await withFixtureCleanup(async () => {
        expect(() =>
          migration.consumerMigrationState(fence, 'restore', () => {
            calls++;
          }),
        ).toThrow('consumer migration beforeimage tables differ');
        expect(calls).toBe(0);
        expect(consumerMigrationRow(database, workspace, fence.fence.binding.operation_id)).toEqual({
          payload,
          digest,
        });
        expect(database.query<ScalarCountRow, []>('SELECT count(*) AS count FROM agent_host_state').get()?.count).toBe(
          0,
        );
      }, [
        () => {
          expect(
            replace.run(original.payload, original.digest, workspace, fence.fence.binding.operation_id, digest).changes,
          ).toBe(1);
        },
      ]);
    }

    expect(migration.consumerMigrationState(fence, 'restore', () => ++calls).status).toBe('restored');
    expect(calls).toBe(1);
    await migration.releaseMaintenanceFence(fence);
    preserveHostFixtureRoot = false;
  });
});
