import { test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { HostStateStore } from '../../src/host-state.ts';
import {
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
  'native legacy frontier continuation receipt survives scoped and lifecycle-binding mutation probes',
  async () => {
    await withLegacyFrontierStage(async (stage) => {
      const planned = prepareThroughContinuationRequest(stage);
      const verifier = prepareContinuationVerifier(planned);

      await runContinuationDenialsAndRace(verifier);
      const continued = await runHappyContinuation(verifier);

      expectReceiptMutationProbes(continued);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'native legacy frontier lineage projects produced code history and retries the exact continuation',
  async () => {
    await withLegacyFrontierStage(async (stage) => {
      const planned = prepareThroughContinuationRequest(stage);
      const verifier = prepareContinuationVerifier(planned);

      await runContinuationDenialsAndRace(verifier);
      const continued = await runHappyContinuation(verifier);

      runLineageProjection(continued);
      await runRetryAndLookup(continued);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'native legacy developer frontier continues through current reviewers without fabricated Host history',
  async () => {
    await withLegacyFrontierStage(async (stage) => {
      const planned = prepareThroughContinuationRequest(stage);
      const verifier = prepareContinuationVerifier(planned);

      await runContinuationDenialsAndRace(verifier);
      const continued = await runHappyContinuation(verifier);

      runLineageProjection(continued);
      const lookup = await runRetryAndLookup(continued);

      await runReviewerWave(lookup);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
