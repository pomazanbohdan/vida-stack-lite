import { test } from 'bun:test';
import {
  checkConfiguredPlanAdmission,
  expectReceiptMutationProbes,
  prepareContinuationVerifier,
  prepareThroughContinuationRequest,
  runContinuationDenialsAndRace,
  runHappyContinuation,
  runLineageProjection,
  runRetryAndLookup,
  runReviewerWave,
  withLegacyFrontierStage,
} from '../helpers/legacy-frontier-continuation-stages.ts';
import { failedFinalHostCaseTimeoutMs } from '../helpers/host-state-test-shared.ts';

test(
  'native legacy developer frontier continues through current reviewers without fabricated Host history',
  async () => {
    await withLegacyFrontierStage(async (stage) => {
      const planned = prepareThroughContinuationRequest(stage);
      await checkConfiguredPlanAdmission(planned);
      const verifier = prepareContinuationVerifier(planned);

      await runContinuationDenialsAndRace(verifier);
      const continued = await runHappyContinuation(verifier);

      expectReceiptMutationProbes(continued);
      runLineageProjection(continued);
      const lookup = await runRetryAndLookup(continued);

      await runReviewerWave(lookup);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
