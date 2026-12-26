import { expect, test } from 'bun:test';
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
  'correction-generation repair preserves a genuinely issued unknown writer and its approval custody',
  async () => {
    await withIssuedRepairStage(async (stage) => {
      expect(stage.renewalProofs).toBe(1);
      expect(stage.db.inTransaction).toBe(false);
      expect(stage.peerEngine.status).toBe('suspended');
      expect(stage.peerEngine.requests.length).toBeGreaterThan(0);

      const baseline = corruptToLegacyBaseline(stage);
      const { disjoint, owner, peerOwner } = baseline;
      expect(peerOwner.status).toBe('active');
      expect(peerOwner.exclusive_resources.length).toBeGreaterThan(0);
      expect(peerOwner.exclusive_resources.some((resource) => owner.exclusive_resources.includes(resource))).toBe(
        false,
      );
      expect(owner.exclusive_resources).not.toContain(disjoint);

      expectJournalCustodyVariantsDenied(stage, baseline);
      expectFifoIntentVariantsDenied(stage, baseline);
      expectHistoryDriftVariantsDenied(stage, baseline);
      const applied = planAndApplyUnknownRepair(stage, baseline);

      await reopenAndVerifyUnknownRepair(stage, baseline, applied);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
