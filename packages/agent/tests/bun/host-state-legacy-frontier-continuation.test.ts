import { test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { HostStateStore } from '../../src/host-state.ts';
import {
  expectQualifiedPriorWorkMutationsDenied,
  prepareContinuationVerifier,
  prepareReadonlyPeers,
  prepareThroughContinuationRequest,
  runContinuationDenialsAndRace,
  runFirstCodeContinuation,
  runHappyContinuation,
  runRestoredCodeContinuation,
  runTaskSourceInspect,
  withLegacyFrontierStage,
} from '../helpers/legacy-frontier-continuation-stages.ts';
import { failedFinalHostCaseTimeoutMs, registerHostStateFixtureHooks } from '../helpers/host-state-test-shared.ts';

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
  'native legacy frontier fixture admits genuine Host state and inspects task-source binding without writes',
  async () => {
    await withLegacyFrontierStage((stage) => {
      runTaskSourceInspect(prepareReadonlyPeers(stage));
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'native legacy frontier produces qualified code history across two commits without granting rights',
  async () => {
    await withLegacyFrontierStage((stage) => {
      const withPeers = prepareReadonlyPeers(stage);
      const withFirst = runFirstCodeContinuation(withPeers);

      expectQualifiedPriorWorkMutationsDenied(withFirst.firstCode);
      runRestoredCodeContinuation(withFirst);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'native legacy frontier suspends under evolved config into one planned source-planner continuation',
  async () => {
    await withLegacyFrontierStage((stage) => {
      prepareThroughContinuationRequest(stage);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'native legacy frontier continuation denies stale, closed and raced verifiers before one exact continuation',
  async () => {
    await withLegacyFrontierStage(async (stage) => {
      const planned = prepareThroughContinuationRequest(stage);
      const verifier = prepareContinuationVerifier(planned);

      await runContinuationDenialsAndRace(verifier);
      await runHappyContinuation(verifier);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
