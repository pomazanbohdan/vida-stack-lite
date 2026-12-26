import { expect, mock, test } from 'bun:test';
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
import { readFixtureHostRows, readPresentSnapshot, requiredValue } from '../helpers/host-state-test-shared.ts';

test('configured continuation lookup exposes the complete prewriter wave and each retained issue status', async () => {
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareLookupPrefix(stage);
    const variants = runControlledJournalVariants(prefix);

    runLookupDenials(variants);
    runNativeIssueReportArc(variants);
  });
});

test('configured code adoption refuses retained Source ownership before endpoint verification', async () => {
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
});

test('configured continuation digest repair preserves linked state, fences native producers and resumes exact UNKNOWN', async () => {
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareDigestRepairPrefix(stage);
    const planned = buildDigestRepairPlan(prefix);

    runInvalidRepairPlanBattery(planned);
    const fenced = runProducerFence(planned);

    runTriggerUnknownArc(fenced);
    runAppliedRepairArc(fenced);
  });
});

test.each(['applied', 'reserved', 'unknown', 'different-plan'] as const)(
  'configured continuation repair serializes peer %s between reservation transactions',
  async (peerState) => {
    await withConfiguredContinuationStage((stage) => {
      runPeerSerialization(stage, peerState);
    });
  },
);

test('failed prewriter owner recovery atomically reacquires full resources without changing reports, bindings or the original receipt', async () => {
  await withConfiguredContinuationStage((stage) => {
    const prefix = prepareOwnerRecoveryPrefix(stage);

    runOwnerRecoveryDenials(prefix);
    runOwnerRecoveryTrigger(prefix);
    runOwnerRecoveryArc(prefix);
  });
});
