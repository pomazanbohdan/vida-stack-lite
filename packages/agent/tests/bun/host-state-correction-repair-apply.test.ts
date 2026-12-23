import { test } from 'bun:test';
import {
  corruptToLegacyBaseline,
  expectFifoIntentVariantsDenied,
  expectHistoryDriftVariantsDenied,
  expectJournalCustodyVariantsDenied,
  planAndApplyUnknownRepair,
  reopenAndVerifyUnknownRepair,
  withIssuedRepairStage,
} from '../helpers/correction-repair-issued-stages.ts';
import { failedFinalHostCaseTimeoutMs } from '../helpers/host-state-test-shared.ts';

test(
  'correction-generation repair inspect denies seven malformed journal custody variants without writes',
  async () => {
    await withIssuedRepairStage((stage) => {
      const baseline = corruptToLegacyBaseline(stage);

      expectJournalCustodyVariantsDenied(stage, baseline);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'correction-generation repair inspect fences queued FIFO intent and history drift before repairing',
  async () => {
    await withIssuedRepairStage((stage) => {
      const baseline = corruptToLegacyBaseline(stage);

      expectFifoIntentVariantsDenied(stage, baseline);
      expectHistoryDriftVariantsDenied(stage, baseline);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'correction-generation repair plans and applies only after its journal write survives a controlled failure',
  async () => {
    await withIssuedRepairStage((stage) => {
      const baseline = corruptToLegacyBaseline(stage);

      planAndApplyUnknownRepair(stage, baseline);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'correction-generation repair preserves a genuinely issued unknown writer and its approval custody',
  async () => {
    await withIssuedRepairStage(async (stage) => {
      const baseline = corruptToLegacyBaseline(stage);

      expectJournalCustodyVariantsDenied(stage, baseline);
      expectFifoIntentVariantsDenied(stage, baseline);
      expectHistoryDriftVariantsDenied(stage, baseline);
      const applied = planAndApplyUnknownRepair(stage, baseline);

      await reopenAndVerifyUnknownRepair(stage, baseline, applied);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
