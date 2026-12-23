import { expect, mock, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import type { HostStateStore } from '../../src/host-state.ts';
import {
  bindFrontierContractReferences,
  seedFrontierHostFixture,
  withConfiguredFrontierHostFixture,
} from '../helpers/configured-frontier-host-fixture.ts';
import { runtimeCodeFixtureRequest } from '../helpers/continuation-fixture.ts';
import {
  buildDigestRepairPlan,
  prepareDigestRepairPrefix,
  prepareLookupPrefix,
  prepareOwnerRecoveryPrefix,
  runAppliedRepairArc,
  runControlledJournalVariants,
  runInvalidRepairPlanBattery,
  runLookupDenials,
  runNativeIssueReportArc,
  runOwnerRecoveryArc,
  runOwnerRecoveryDenials,
  runOwnerRecoveryTrigger,
  runPeerSerialization,
  runProducerFence,
  runTriggerUnknownArc,
  withConfiguredContinuationStage,
} from '../helpers/configured-continuation-stages.ts';
import { qualifiedRuntimeCodeEndpointFixture } from '../helpers/qualified-runtime-code-fixture.ts';
import {
  readFixtureHostRows,
  readPresentSnapshot,
  registerHostStateFixtureHooks,
  requiredValue,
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

test('configured continuation lookup baseline freezes wave custody and refuses qualified code adoption', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    prepareLookupPrefix(stage);
  });
  preserveHostFixtureRoot = false;
});

test('configured continuation lookup exposes controlled journal variants and lookup denials', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareLookupPrefix(stage);
    const variants = runControlledJournalVariants(prefix);

    runLookupDenials(variants);
  });
  preserveHostFixtureRoot = false;
});

test('configured continuation lookup exposes the complete prewriter wave and each retained issue status', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage(async (stage) => {
    const prefix = prepareLookupPrefix(stage);
    const variants = runControlledJournalVariants(prefix);

    runLookupDenials(variants);
    runNativeIssueReportArc(variants);
  });
  preserveHostFixtureRoot = false;
});

test('configured code adoption refuses retained Source ownership before endpoint verification', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredFrontierHostFixture((f, { input }) => {
    bindFrontierContractReferences(input);
    seedFrontierHostFixture(f, input);

    const original = requiredValue(
      f.store.readConfiguredFrontierRecoveryView(f.identity, 1),
      'Configured component lineage',
    );

    const before = readPresentSnapshot(f.store, f.identity);
    const journal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'Configured component Journal');
    const request = runtimeCodeFixtureRequest(f.identity, before, journal, 'current');
    const rows = readFixtureHostRows(f.db);
    const verifier = mock(qualifiedRuntimeCodeEndpointFixture);
    expect(() => f.store.commitQualifiedRuntimeCodeContinuation(request, verifier)).toThrow(
      'sole execution-only ownership differs',
    );
    expect(verifier).not.toHaveBeenCalled();
    expect(readFixtureHostRows(f.db)).toEqual(rows);
    expect(f.store.readConfiguredFrontierRecoveryView(f.identity, 1)).toEqual(original);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(f.db.inTransaction).toBe(false);
  });
  preserveHostFixtureRoot = false;
});

test('configured continuation digest repair fences invalid plans and native producers before reserving repair', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareDigestRepairPrefix(stage);
    const planned = buildDigestRepairPlan(prefix);

    runInvalidRepairPlanBattery(planned);
  });
  preserveHostFixtureRoot = false;
});

test('configured continuation digest repair reserves exactly and fences the controlled trigger into UNKNOWN', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareDigestRepairPrefix(stage);
    const planned = buildDigestRepairPlan(prefix);

    runInvalidRepairPlanBattery(planned);
    const fenced = runProducerFence(planned);

    runTriggerUnknownArc(fenced);
  });
  preserveHostFixtureRoot = false;
});

test('configured continuation digest repair preserves linked state, fences native producers and resumes exact UNKNOWN', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareDigestRepairPrefix(stage);
    const planned = buildDigestRepairPlan(prefix);

    runInvalidRepairPlanBattery(planned);
    const fenced = runProducerFence(planned);

    runTriggerUnknownArc(fenced);
    runAppliedRepairArc(fenced);
  });
  preserveHostFixtureRoot = false;
});

test.each(['applied', 'reserved'] as const)(
  'configured continuation repair serializes peer %s between reservation transactions',
  async (peerState) => {
    preserveHostFixtureRoot = 'case failed or timed out';
    await withConfiguredContinuationStage((stage) => {
      runPeerSerialization(stage, peerState);
    });
    preserveHostFixtureRoot = false;
  },
);

test.each(['unknown', 'different-plan'] as const)(
  'configured continuation repair serializes peer %s between reservation transactions',
  async (peerState) => {
    preserveHostFixtureRoot = 'case failed or timed out';
    await withConfiguredContinuationStage((stage) => {
      runPeerSerialization(stage, peerState);
    });
    preserveHostFixtureRoot = false;
  },
);

test('failed prewriter owner recovery fences version, proof and verifier denials without mutating the committed rows', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareOwnerRecoveryPrefix(stage);

    runOwnerRecoveryDenials(prefix);
  });
  preserveHostFixtureRoot = false;
});

test('failed prewriter owner recovery rolls back the controlled journal write failure atomically', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareOwnerRecoveryPrefix(stage);

    runOwnerRecoveryDenials(prefix);
    runOwnerRecoveryTrigger(prefix);
  });
  preserveHostFixtureRoot = false;
});

test('failed prewriter owner recovery atomically reacquires full resources without changing reports, bindings or the original receipt', async () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareOwnerRecoveryPrefix(stage);

    runOwnerRecoveryDenials(prefix);
    runOwnerRecoveryTrigger(prefix);
    runOwnerRecoveryArc(prefix);
  });
  preserveHostFixtureRoot = false;
});
