import { test } from 'bun:test';
import {
  expectQualifiedPriorWorkMutationsDenied,
  prepareReadonlyPeers,
  runFirstCodeContinuation,
  runRestoredCodeContinuation,
  runTaskSourceInspect,
  withLegacyFrontierStage,
} from '../helpers/legacy-frontier-continuation-stages.ts';
import { failedFinalHostCaseTimeoutMs } from '../helpers/host-state-test-shared.ts';

test(
  'native legacy frontier produces qualified code history across two commits without granting rights',
  async () => {
    await withLegacyFrontierStage((stage) => {
      const withPeers = prepareReadonlyPeers(stage);
      runTaskSourceInspect(withPeers);
      const withFirst = runFirstCodeContinuation(withPeers);

      expectQualifiedPriorWorkMutationsDenied(withFirst.firstCode);
      runRestoredCodeContinuation(withFirst);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
