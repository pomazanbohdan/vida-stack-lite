import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { validateWorkState } from '../../src/contracts/work-state-schema.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { observeWorkStateSchemaCompiles } from '../helpers/ajv-compile-observer.ts';
import { expectReturned } from '../helpers/expect-rejection.ts';
import {
  fixture,
  identity,
  presentSnapshot,
  registerHostStateFixtureHooks,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import {
  admitSuccessorWithControlledLedgerFailure,
  prepareBundledRepairPlan,
  runBundledRepairConcurrentApply,
  runCancelledRepairRestoreProbe,
  runSuccessorAdmissionBaseline,
  runTerminalCorrectionRepair,
  verifySuccessorRetryAndJournal,
} from '../helpers/workstate-admission-stages.ts';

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

test('Host and readonly inspection share a lazy WorkState schema without caching valid records', async () => {
  const compilation = observeWorkStateSchemaCompiles();
  const compiledWorkSchemas = compilation.schemas;

  try {
    await import('../../src/orchestration/inspect-local-session.ts');
    await import(`../../src/orchestration/inspect-local-session.ts?lazy=${randomUUID()}`);
    expect(compiledWorkSchemas).toEqual([]);

    const loadedSchema: unknown = await import(`../../src/contracts/work-state-schema.ts?lazy=${randomUUID()}`);

    const isWorkStateSchemaModule = (
      value: unknown,
    ): value is typeof import('../../src/contracts/work-state-schema.ts') =>
      isObjectValue(value) &&
      value !== null &&
      'validateWorkState' in value &&
      typeof value.validateWorkState === 'function';

    if (!isWorkStateSchemaModule(loadedSchema)) throw new Error('isolated work-state-schema module shape is invalid');
    const freshSchema = loadedSchema;

    expect(compiledWorkSchemas).toEqual([]);
    const request = fixture();
    expect(expectReturned(() => freshSchema.validateWorkState(request.nextWork))).toBe(true);
    expect(compiledWorkSchemas).toHaveLength(1);
    expect(expectReturned(() => freshSchema.validateWorkState(request.nextWork))).toBe(true);
    expect(compiledWorkSchemas).toHaveLength(1);
    // A qualified query creates a new module instance while Ajv's constructor remains shared.

    const loadedHostState: unknown = await import(`../../src/host-state.ts?lazy=${randomUUID()}`);

    const isHostStateModule = (value: unknown): value is typeof import('../../src/host-state.ts') =>
      isObjectValue(value) && value !== null && 'HostStateStore' in value && typeof value.HostStateStore === 'function';

    if (!isHostStateModule(loadedHostState)) throw new Error('isolated host-state module shape is invalid');
    const fresh = loadedHostState;

    expect(compiledWorkSchemas).toHaveLength(1);

    const freshStore = new fresh.HostStateStore(database, workspace);
    const committed = expectReturned(() => freshStore.compareAndSwapHostState(request));
    // Earlier cases may already have compiled the shared ordinary module.
    // The fresh owner above always compiles once; public callers add at most one.
    const publicCompileCount = compiledWorkSchemas.length;
    expect(publicCompileCount).toBeGreaterThanOrEqual(1);
    expect(publicCompileCount).toBeLessThanOrEqual(2);

    const saved = presentSnapshot(expectReturned(() => freshStore.readHostStateSnapshot(identity)));
    expect(saved.work.workspace_id).toBe(workspace);
    expect(saved.work.binding.lifecycle_work_id).toBe('work');
    expect(saved.workVersion.revision).toBe(saved.work.revision);
    expect(saved.ledgerVersion.revision).toBe(saved.ledger.revision);
    expect(committed).toEqual(saved);
    expect(compiledWorkSchemas).toHaveLength(publicCompileCount);

    const invalid = fixture();
    invalid.expectedWork = saved.workVersion;
    invalid.expectedLedger = saved.ledgerVersion;
    invalid.nextWork.revision = saved.work.revision + 1;
    invalid.nextLedger.revision = saved.ledger.revision + 1;
    expect(Reflect.deleteProperty(invalid.nextWork.execution, 'assignment_attempts')).toBe(true);
    expect(expectReturned(() => freshSchema.validateWorkState(invalid.nextWork))).toBe(false);
    expect(expectReturned(() => validateWorkState(invalid.nextWork))).toBe(false);
    expect(() => freshStore.compareAndSwapHostState(invalid)).toThrow('work record must match current WorkState/v1');

    expect(expectReturned(() => freshStore.readHostStateSnapshot(identity))).toEqual(saved);
    expect(compiledWorkSchemas).toHaveLength(publicCompileCount);
  } catch (error) {
    preserveHostFixtureRoot = true;
    throw error;
  } finally {
    compilation.restore();
  }
});

test('successor admission rejects active predecessor custody and stale journal CAS without mutating predecessor or successor state', () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  runSuccessorAdmissionBaseline(store, database);
  preserveHostFixtureRoot = false;
});

test('successor admission rolls back a controlled ledger failure and atomically releases predecessor rights', () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = runSuccessorAdmissionBaseline(store, database);

  admitSuccessorWithControlledLedgerFailure(store, database, stage, () => {
    preserveHostFixtureRoot = true;
  });
  preserveHostFixtureRoot = false;
});

test('successor admission atomically releases predecessor rights and rejects changed retry or stale CAS', () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = runSuccessorAdmissionBaseline(store, database);

  const admitted = admitSuccessorWithControlledLedgerFailure(store, database, stage, () => {
    preserveHostFixtureRoot = true;
  });

  verifySuccessorRetryAndJournal(store, database, stage, admitted);
  preserveHostFixtureRoot = false;
});

test('bundled work-state repair plans cancel and reject corrupted restore beforeimages without evidence loss', async () => {
  const stage = await prepareBundledRepairPlan(store, database);

  runCancelledRepairRestoreProbe(store, database, stage);
});

test('bundled work-state repair plans atomically, resumes exact postimages and restores without evidence loss', async () => {
  const stage = await prepareBundledRepairPlan(store, database);

  runCancelledRepairRestoreProbe(store, database, stage);
  runBundledRepairConcurrentApply(store, database, stage);
});

test('correction-generation repair preserves terminal results and completed journal history through restore for applied repairs', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await runTerminalCorrectionRepair(store, database, 'applied');
  preserveHostFixtureRoot = false;
});

test('correction-generation repair preserves terminal results and completed journal history through restore for planned repairs', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await runTerminalCorrectionRepair(store, database, 'planned');
  preserveHostFixtureRoot = false;
});
