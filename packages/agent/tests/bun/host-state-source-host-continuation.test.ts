import { test } from 'bun:test';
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
} from '../helpers/host-state-test-shared.ts';

test(
  'initial Source Host continuation appends a foreign-authority snapshot artifact without persisting its adverse request',
  async () => {
    await withInitialSourceContinuationStage((stage) => {
      runStaleContinuationBattery(stage);
      runExtraSnapshotAdmission(stage);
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
  'readonly Initial Source Host frontier rebind retains unissued action and validates persisted history',
  async () => {
    await withReadonlyFrontierStage((stage) => {
      runStaleOwnerSuspendDenial(stage);
      const completed = completeReadonlyRebind(stage);

      runReadonlyRebindHistory(stage, completed);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
