import { test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { HostStateStore } from '../../src/host-state.ts';
import {
  completeReadonlyRebind,
  runContinuationReceiptBattery,
  runExtraSnapshotAdmission,
  runFreshnessAndContinuation,
  runReadonlyRebindHistory,
  runStaleContinuationBattery,
  runStaleOwnerSuspendDenial,
  withInitialSourceContinuationStage,
  withReadonlyFrontierStage,
} from '../helpers/initial-source-continuation-stages.ts';
import {
  failedFinalHostCaseTimeoutMs,
  initialSourceHostContinuationTimeoutMs,
  registerHostStateFixtureHooks,
} from '../helpers/host-state-test-shared.ts';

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
  'initial Source Host continuation appends a foreign-authority snapshot artifact without persisting its adverse request',
  async () => {
    await withInitialSourceContinuationStage((stage) => {
      runExtraSnapshotAdmission(stage);
    });
  },
  initialSourceHostContinuationTimeoutMs,
);

test(
  'initial Source Host continuation fences stale CAS, journal and maintenance expectations without verifying current proof',
  async () => {
    await withInitialSourceContinuationStage((stage) => {
      runStaleContinuationBattery(stage);
    });
  },
  initialSourceHostContinuationTimeoutMs,
);

test(
  'initial Source Host continuation rejects a late Source change and then persists one exact receipt',
  async () => {
    await withInitialSourceContinuationStage((stage) => {
      runFreshnessAndContinuation(stage);
    });
  },
  initialSourceHostContinuationTimeoutMs,
);

test(
  'initial Source Host continuation uses genuine unissued engine state and persists one exact receipt',
  async () => {
    await withInitialSourceContinuationStage((stage) => {
      runContinuationReceiptBattery(stage);
    });
  },
  initialSourceHostContinuationTimeoutMs,
);

test(
  'readonly Initial Source Host frontier rebind fences a stale-owner suspension before committing prepared code',
  async () => {
    await withReadonlyFrontierStage((stage) => {
      runStaleOwnerSuspendDenial(stage);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'readonly Initial Source Host frontier rebind denies corrupt and stale requests and commits the prepared runtime code',
  async () => {
    await withReadonlyFrontierStage((stage) => {
      completeReadonlyRebind(stage);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'readonly Initial Source Host frontier rebind retains unissued action and validates persisted history',
  async () => {
    await withReadonlyFrontierStage((stage) => {
      const completed = completeReadonlyRebind(stage);

      runReadonlyRebindHistory(stage, completed);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
