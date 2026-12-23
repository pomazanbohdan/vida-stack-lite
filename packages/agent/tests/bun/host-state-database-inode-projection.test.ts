import { expect, mock, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { LibSQLStore } from '@mastra/libsql';
import { captureMethod } from '../helpers/capture-method.js';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import { isNumberValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import {
  admittedHostDatabases,
  databasePath,
  failedProducerRoots,
  handles,
  identity,
  invokeUnknownFunction,
  maintenanceBinding,
  maintenanceStore,
  parseJsonRecord,
  registerHostStateFixtureHooks,
  root,
  trustedTaskSourcePolicy,
  withFixtureCleanup,
  withProducerFixtureCustody,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { taskSourceBindingOperationRows } from '../helpers/host-state-sql-readers.ts';
import { hostStateRowsByWorkspace } from '../helpers/session-ledger-readers.ts';
import {
  createProjectedTaskSourceHostFixture,
  runProjectionDenialBattery,
  runProjectionDigestRetryArc,
  runProjectionRepairBackfill,
  seedLegacyProjectionFixture,
} from '../helpers/task-source-host-fixture.ts';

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

// Keep a stable export snapshot because Bun updates live builtin namespaces when
// a scoped module mock is registered.

const originalFsExports = { ...nodeFs };

function readPropertyValue(target: unknown, key: string | symbol, receiver: unknown): unknown {
  let current: unknown = target;

  while (current !== null && (isObjectValue(current) || typeof current === 'function')) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;

      return descriptor.get?.call(receiver);
    }

    current = Object.getPrototypeOf(current);
  }

  return undefined;
}

function isLstatResult(value: unknown): value is { nlink: number | bigint } {
  return (
    isObjectValue(value) &&
    value !== null &&
    'nlink' in value &&
    (isNumberValue(value.nlink) || typeof value.nlink === 'bigint')
  );
}

test.each([
  { label: 'adjacent large inode is rejected', afterInode: 9_007_199_254_740_993n, rejects: true },
  { label: 'unchanged large inode is accepted', afterInode: 9_007_199_254_740_992n, rejects: false },
])('Host database opener identity: $label', async ({ afterInode, rejects }) => {
  const relative = 'opener-identity.db';
  const target = path.join(root, relative);
  let directIdentityReads = 0;
  await mock.module('node:fs', () => ({
    ...originalFsExports,
    lstatSync: (...args: Parameters<typeof nodeFs.lstatSync>) => {
      const actual: unknown = invokeUnknownFunction(originalFsExports.lstatSync, originalFsExports, args);

      const bigint =
        args[1] !== undefined && isObjectValue(args[1]) && readPropertyValue(args[1], 'bigint', args[1]) === true;

      if (actual === undefined || args[0] !== target || !bigint) return actual;
      // The opener's two bigint identity observations are the only such reads for
      // this unique target. Match the observable call contract, not Source lines.
      directIdentityReads += 1;
      const inode = directIdentityReads === 1 ? 9_007_199_254_740_992n : afterInode;
      const exact: Record<string, unknown> = {};
      Object.setPrototypeOf(exact, actual);
      Reflect.set(exact, 'dev', 17n);
      Reflect.set(exact, 'ino', inode);

      return exact;
    },
  }));
  let opened: Database | undefined;
  let failure: unknown;

  try {
    try {
      const loadedFreshHostState: unknown = await import(`../../src/host-state.ts?identity=${randomUUID()}`);

      const isOpenableHostStateModule = (value: unknown): value is typeof import('../../src/host-state.ts') =>
        isObjectValue(value) &&
        value !== null &&
        'openHostStateDatabase' in value &&
        typeof value.openHostStateDatabase === 'function';

      if (!isOpenableHostStateModule(loadedFreshHostState))
        throw new Error('isolated host-state module shape is invalid');
      const freshHostState = loadedFreshHostState;

      opened = freshHostState.openHostStateDatabase(root, relative, workspace);
    } catch (error) {
      failure = error;
    }

    if (opened) {
      admittedHostDatabases.add(opened);
      handles.push(opened);
    }

    expect(directIdentityReads).toBe(2);

    if (rejects) {
      expect(opened).toBeUndefined();
      expect(String(failure)).toContain('Host database identity changed during initialization');
    } else {
      expect(failure).toBeUndefined();

      if (!opened) throw new Error('Expected unchanged Host database identity to open');
      expect(opened.filename).toBe(target);
      expect(opened.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    }
  } finally {
    try {
      await mock.module('node:fs', () => originalFsExports);
    } finally {
      mock.restore();
    }
  }
});

test('HostState database guard distinguishes adjacent synthetic large inode identities', () => {
  const originalLstat = nodeFs.lstatSync;
  let inode = 9_007_199_254_740_992n;

  // SAFETY: spy delegates to the original lstatSync and only synthesizes stats for the targeted path; the overloaded signature cannot express the synthetic return.
  const observed = spyOn(nodeFs, 'lstatSync').mockImplementation(((...args: Parameters<typeof nodeFs.lstatSync>) => {
    const actual: unknown = invokeUnknownFunction(originalLstat, nodeFs, args);

    if (actual === undefined || args[0] !== databasePath) return actual;

    if (!isLstatResult(actual)) return actual;
    // Keep this real fixture's file shape and synthesize adjacent inode values only at lstat.
    const exact: Record<string, unknown> = {};
    Object.setPrototypeOf(exact, actual);

    const bigint =
      args[1] !== undefined && isObjectValue(args[1]) && readPropertyValue(args[1], 'bigint', args[1]) === true;

    Reflect.set(exact, 'dev', bigint ? 17n : 17);
    Reflect.set(exact, 'ino', bigint ? inode : Number(inode));
    Reflect.set(exact, 'nlink', bigint ? BigInt(actual.nlink) : Number(actual.nlink));

    return exact;
  }) as typeof nodeFs.lstatSync);

  try {
    const guarded = new HostStateStore(database, workspace, undefined, undefined, undefined, undefined, root);
    expect(() => guarded.assertWorkspaceDatabasePath(root, 'authority.db')).not.toThrow();

    inode += 1n;
    expect(() => guarded.assertWorkspaceDatabasePath(root, 'authority.db')).toThrow(
      /configured Host database was substituted/u,
    );
  } finally {
    observed.mockRestore();
  }
});

test.each([
  { label: 'adjacent large inode is rejected', observedInode: 9_007_199_254_740_993n, rejects: true },
  { label: 'unchanged large inode is accepted', observedInode: 9_007_199_254_740_992n, rejects: false },
])('Mastra engine guard: $label', async ({ observedInode, rejects }) => {
  await withProducerFixtureCustody(async (f) => {
    let engineInitialized = false;

    const isLibSQLInit = (value: unknown): value is InstanceType<typeof LibSQLStore>['init'] =>
      typeof value === 'function';

    const rawInitialize: unknown = captureMethod(LibSQLStore.prototype, 'init');

    if (!isLibSQLInit(rawInitialize)) throw new Error('LibSQLStore.prototype.init is unavailable');

    const initialize = rawInitialize;

    const initialization = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (this: LibSQLStore) {
      const engineWasPublished = existsSync(f.enginePath);
      await initialize.call(this);

      if (engineWasPublished) engineInitialized = true;
    });

    const originalLstat = nodeFs.lstatSync;

    // SAFETY: spy delegates to the original lstatSync and only synthesizes stats for the targeted path; the overloaded signature cannot express the synthetic return.
    const observed = spyOn(nodeFs, 'lstatSync').mockImplementation(((...args: Parameters<typeof nodeFs.lstatSync>) => {
      const actual: unknown = invokeUnknownFunction(originalLstat, nodeFs, args);

      if (actual === undefined || args[0] !== f.enginePath) return actual;
      const bridgeIdentityCall = new Error().stack?.includes('workflowDatabaseIdentity') ?? false;

      if (!bridgeIdentityCall) return actual;

      if (!isLstatResult(actual)) return actual;
      // The bridge's seed and pre-init checks share a baseline; other consumers keep physical metadata.
      const inode = engineInitialized ? observedInode : 9_007_199_254_740_992n;
      const exact: Record<string, unknown> = {};
      Object.setPrototypeOf(exact, actual);

      const bigint =
        args[1] !== undefined && isObjectValue(args[1]) && readPropertyValue(args[1], 'bigint', args[1]) === true;

      Reflect.set(exact, 'dev', bigint ? 17n : 17);
      Reflect.set(exact, 'ino', bigint ? inode : Number(inode));
      Reflect.set(exact, 'nlink', bigint ? BigInt(actual.nlink) : Number(actual.nlink));

      return exact;
    }) as typeof nodeFs.lstatSync);

    let bridge: MastraSessionBridge | undefined;
    let openError: unknown;

    try {
      bridge = await MastraSessionBridge.open(f.args).then(
        (opened) => opened,
        (error: unknown) => {
          openError = error;

          return undefined;
        },
      );
      expect(engineInitialized).toBe(true);

      if (rejects) {
        expect(bridge).toBeUndefined();
        expect(openError).toBeInstanceOf(Error);
        expect(String(openError)).toContain('Mastra database was substituted during initialization');
        const rows = f.rows();
        expect(rows).toHaveLength(1);
        expect(rows[0]?.revision).toBe(2);
        expect(parseJsonRecord(rows[0]?.payload ?? '').status).toBe('commit_unknown');
        failedProducerRoots.add(f.args.repositoryRoot);
      } else {
        expect(openError).toBeUndefined();

        if (!bridge) throw new Error('Expected unchanged workflow storage identity to open');
        await bridge.close();
        bridge = undefined;
      }
    } finally {
      try {
        if (bridge) await bridge.close();
      } finally {
        observed.mockRestore();
        initialization.mockRestore();
      }
    }
  });
});

test('TaskSource projection repair feeds a public issued resource receipt from a reopened Host', async () => {
  const deadline = performance.now() + 5_000;

  const policy = trustedTaskSourcePolicy();

  const f = await createProjectedTaskSourceHostFixture({ policyVerifier: policy });
  await withFixtureCleanup(async () => {
    expect(f.initial.maintenanceGeneration).toBeGreaterThan(0);
    expect(
      f.database
        .query("SELECT name FROM pragma_table_info('agent_host_task_source_binding_operation') WHERE name='work_id'")
        .get(),
    ).toEqual({ name: 'work_id' });
    expect(f.prepare().status).toBe('prepared');
    const workspaceId = deriveWorkspaceId(f.identity.repository_id, f.root);
    expect(
      f.database
        .query<{ work_id: string }, [string, string]>(
          'SELECT work_id FROM agent_host_task_source_binding_operation WHERE workspace_id=? AND operation_id=?',
        )
        .get(workspaceId, f.request.operation_id),
    ).toEqual({ work_id: f.identity.work_id });
    const input = { request: f.request, identity: f.identity };
    const issued = await f.store.issueTaskSourceBindingOperation(input);
    expect(issued.status).toBe('issued');
    expect(issued.command_argv).not.toBeNull();
    expect(policy).toHaveBeenCalledTimes(1);

    const receipts = () =>
      f.database
        .query<{ payload: string; digest: string }, [string, string]>(
          'SELECT payload,digest FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?',
        )
        .all(workspaceId, f.request.operation_id);

    const beforeReceipts = receipts();
    expect(beforeReceipts).toHaveLength(1);
    const receipt = parseJsonRecord(beforeReceipts[0]!.payload);
    expect(receipt).toMatchObject({ schema: 'TaskSourceResourceTransitionReceipt/v1', request: f.request });
    expect(beforeReceipts[0]!.digest).toBe(canonicalJsonDigest(receipt));
    const before = f.store.readHostStateSnapshot(f.identity);
    expect(before.work).not.toBeNull();
    expect((await f.store.issueTaskSourceBindingOperation(input)).status).toBe('already_issued');
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(receipts()).toEqual(beforeReceipts);
    expect(f.database.inTransaction).toBe(false);
    expect(performance.now()).toBeLessThan(deadline);
  }, [
    () => {
      f.close(false, 'projected issued proposal without observation; no replay');
    },
  ]);
});

test('TaskSource projection repair initializes absent storage under its exact held fence', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const checked = maintenanceStore();
  expect(
    database.query("SELECT name FROM sqlite_master WHERE name='agent_host_task_source_binding_operation'").get(),
  ).toBeNull();
  const receipt = checked.acquireMaintenanceFence(maintenanceBinding());
  const before = hostStateRowsByWorkspace(database);
  const repaired = checked.repairTaskSourceBindingWorkProjection(receipt);
  expect(repaired).toMatchObject({
    schema: 'TaskSourceBindingWorkProjectionRepair/v1',
    workspace_id: workspace,
    operation_id: receipt.fence.binding.operation_id,
    maintenance_generation: receipt.fence.generation,
    maintenance_revision: receipt.fence.revision,
  });
  expect(taskSourceBindingOperationRows(database)).toEqual([]);
  expect(hostStateRowsByWorkspace(database)).toEqual(before);
  expect(checked.repairTaskSourceBindingWorkProjection(receipt)).toEqual(repaired);
  expect(database.query('SELECT payload,digest FROM agent_host_task_source_projection_repair').all()).toEqual([
    { payload: canonicalJson(repaired), digest: canonicalJsonDigest(repaired) },
  ]);
  await checked.releaseMaintenanceFence(receipt);
  expect(checked.readHostStateSnapshot(identity).work).toBeNull();
  preserveHostFixtureRoot = false;
});

test('TaskSource projection repair denies forged receipts, nested writes and native faults without changing seeded rows', () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const checked = maintenanceStore();

  const stage = seedLegacyProjectionFixture({
    checked,
    database,
    identity,
    maintenanceBinding: maintenanceBinding(),
    root,
    workspace,
  });

  runProjectionDenialBattery(stage);

  if (performance.now() >= deadline) throw new Error('TaskSource projection denials exhausted the case deadline.');
  preserveHostFixtureRoot = false;
});

test('TaskSource projection repair backfills legacy work identity and persists its exact repair receipt', () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const checked = maintenanceStore();

  const stage = seedLegacyProjectionFixture({
    checked,
    database,
    identity,
    maintenanceBinding: maintenanceBinding(),
    root,
    workspace,
  });

  runProjectionRepairBackfill(stage);

  if (performance.now() >= deadline) throw new Error('TaskSource projection fixture exhausted its case deadline.');
  preserveHostFixtureRoot = false;
});

test('TaskSource projection repair rolls back native faults and retries only its exact held fence and rows', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const checked = maintenanceStore();

  const stage = seedLegacyProjectionFixture({
    checked,
    database,
    identity,
    maintenanceBinding: maintenanceBinding(),
    root,
    workspace,
  });

  const backfill = runProjectionRepairBackfill(stage);
  await runProjectionDigestRetryArc(stage, backfill);

  if (performance.now() >= deadline) throw new Error('TaskSource projection fixture exhausted its case deadline.');
  preserveHostFixtureRoot = false;
});
