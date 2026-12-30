import { test } from 'bun:test';
import {
  originalContextTamperCases,
  persistedEffectDenialCases,
  readonlyJournalMutations,
  withRuntimeConfigFixtureCase,
  readonlySnapshotMutations,
} from './helpers/runtime-config-rebind-fixture.ts';
import { registerRuntimeConfigFixtureCleanup } from './helpers/runtime-config-rebind-fixture.ts';
import * as profiles from './helpers/rebind-check-profile.ts';
import * as effects from './helpers/rebind-check-effects.ts';
import * as assets from './helpers/rebind-check-assets.ts';
import * as yaml from './helpers/rebind-check-adoption.ts';
import * as fence from './helpers/rebind-check-fence.ts';
import * as owner from './helpers/rebind-check-inspection.ts';
import * as synthesis from './helpers/rebind-check-synthesis.ts';
import * as ledger from './helpers/rebind-check-bookkeeping.ts';
import * as release from './helpers/rebind-check-readonly.ts';
import * as recovery from './helpers/rebind-check-recovery.ts';
import * as history from './helpers/rebind-check-historical.ts';
import * as risk from './helpers/rebind-check-unknown.ts';

registerRuntimeConfigFixtureCleanup();

type RebindCase = [name: string, body: () => void | Promise<void>, timeout?: number | 'profile'];

function registerCases(...cases: RebindCase[]) {
  for (const [name, body, budget] of cases) {
    const profile = budget === 'profile';
    test(
      name,
      profile ? () => withRuntimeConfigFixtureCase(body, profiles.profileIntegrationTimeout) : body,
      profile ? profiles.profileIntegrationTimeout : budget,
    );
  }
}

registerCases(
  ['profile rebind delta permits architect reasoning and the three profile models and reasoning', profiles.allowDelta],
  ['profile rebind preserves optional architect profile presence', profiles.preserveOptional],
  ['closed Source transition inspection validates the retained operation', profiles.rejectInvalidOperation],
  [
    'closed Source transition verifies retained beforeimages without repeating the snapshot',
    effects.verifyBeforeimages,
    'profile',
  ],
  ['profile configure applies and repeats an architect reasoning change', effects.applyReasoning, 'profile'],
  [
    'profile configure recovers interrupted writes and acknowledges release after a later Work',
    effects.recoverInterrupted,
    'profile',
  ],
  [
    'profile configure can adopt already authored YAML with an exact accepted baseline',
    effects.adoptBaseline,
    'profile',
  ],
);

test.each(persistedEffectDenialCases)(
  'profile configure plan refuses a retained %s without effects',
  effects.refuseRetainedEffect,
);

test.each(['PASS', 'FAIL'])(
  'internal recovery %s settles only its review and preserves original rights',
  effects.settleRecovery,
  60000,
);

registerCases(
  [
    'internal recovery UNKNOWN survives reopen and cannot reissue or reconstruct custody',
    effects.preserveUnknown,
    60000,
  ],
  ['internal recovery stale Source denies settlement while retaining UNKNOWN', effects.denyStaleSource, 30000],
  ['internal recovery controller drift outside original Work scope denies begin', effects.denyControllerDrift, 30000],
  [
    'internal recovery reviews current declared Source while preserving historical preimages',
    effects.reviewCurrentDependencies,
    30000,
  ],
  [
    'internal recovery denies mixed execution flags and missing original context without effects',
    effects.denyMixedFlags,
    30000,
  ],
  [
    'source correction native mock falls back to the original runtime declaration after override closes',
    effects.fallbackNative,
  ],
  ['retired artifact configuration commands refuse before recording effects', effects.refuseRetiredCommands, 'profile'],
);

registerCases([
  'retained native asset streams above the generic read cap and denies changed bytes, size and links',
  assets.streamRetainedAsset,
  assets.retainedAssetTimeout,
]);

test.each([
  ['Error', Error('injected read failure')],
  ['undefined', undefined],
] as const)(
  'retained Source custody preserves read and close failures (%s)',
  assets.preserveSourceFailures,
  profiles.profileIntegrationTimeout,
);

test.each([
  ['Error', Error('injected read failure')],
  ['undefined', undefined],
] as const)(
  'retained native asset preserves read and close failures (%s)',
  assets.preserveAssetFailures,
  profiles.profileIntegrationTimeout,
);

registerCases(
  [
    'closed Source transition denies changed beforeimage bytes under a valid outer digest',
    assets.denyChangedBeforeimages,
    'profile',
  ],
  [
    'closed Source transition survives later Host progress and denies changed receipt and Source',
    assets.surviveHostProgress,
    'profile',
  ],
  [
    'profile configure CLI plans without changing Host, YAML or receipt and applies once',
    assets.planProfile,
    'profile',
  ],
);

for (const adoption of [false, true])
  registerCases([
    `profile configure refuses active YAML byte drift during ${adoption ? 'adoption' : 'standard'} planning`,
    () => yaml.refuseActiveDrift(adoption),
    'profile',
  ]);

registerCases(
  ['profile configure refuses baseline YAML that cannot be stored byte-exactly', yaml.refuseBaseline, 'profile'],
  ['profile configure refuses byte drift after publishing the approved YAML', yaml.refuseBytes, 'profile'],
  ['profile configure rebinds Source without a selector and preserves work state', yaml.rebindSource, 'profile'],
  ['profile configure rejects linked Source directories and bounds enumeration', yaml.rejectLinks, 'profile'],
  [
    'profile configure accepts reasoning-only targets and denies invalid and unrelated profile changes',
    yaml.rejectSubstitution,
    'profile',
  ],
  [
    'profile planning preserves the multi-project registry and uses one verified initialization schema capture',
    yaml.preserveMultipleProjects,
    120_000,
  ],
  ['a normal profile rebind follows receipt-only adoption and rejects workflow changes', fence.followAdoption, 120_000],
);

test.each(['source bytes', 'selector appearance'])(
  'profile configure keeps the Source fence after %s drifts',
  fence.preserveSource,
  profiles.profileIntegrationTimeout,
);

registerCases(
  ['ordinary profile recovery rejects rollback and resumes the exact fenced operation', fence.resumeOrdinary, 30_000],
  [
    'profile configure denies changes to operational fields and YAML edits before its fence',
    fence.denyOperationalChanges,
    'profile',
  ],
);

test.each(['queued ownership', 'work', 'journal', 'governance'])(
  'profile configure refuses %s arriving before maintenance acquisition',
  fence.denyOwnerDrift,
  profiles.profileIntegrationTimeout,
);

registerCases(
  ['profile configure preserves settled governance envelopes', fence.preserveGovernance, 'profile'],
  [
    'profile configure preserves a foreign maintenance fence acquired after preflight',
    fence.preserveForeignMaintenance,
    'profile',
  ],
);

test.each(['fence_acquired', 'fenced', 'receipt_rebound', 'applied', 'released'])(
  'profile configure resumes after %s without duplicate effects',
  fence.resumeAfterFence,
  profiles.profileIntegrationTimeout,
);

registerCases([
  'historical owner inspection preserves the default when context history is omitted and denies an empty export',
  owner.preserveDefault,
]);

test.each(['completed_readonly', 'unknown_readonly', 'settled_writer_failed_validators'])(
  'historical %s releases only its original owner after config delivery and preserves all original evidence',
  owner.releaseOriginal,
  30000,
);

registerCases(
  [
    'public historical inspect runs from unrelated cwd while the ordinary receipt is stale',
    owner.inspectUnrelated,
    30000,
  ],
  [
    'public unissued owner release preserves its inert frontier and denies completed-readonly fiction',
    owner.releaseUnissued,
    30000,
  ],
  [
    'public historical context history uses retained context after mutable documentation changes',
    owner.inspectHistory,
    30000,
  ],
  ['public unissued owner release rejects an issued frontier without disposing its lease', owner.rejectRelease],
  ['historical owner release rejects maintenance drift between predicate and write preparation', owner.rejectMalformed],
  [
    'profile planning accepts known terminal synthesis custody with the original Journal still pending',
    owner.acceptKnownTerminal,
    30000,
  ],
  [
    'terminal synthesis custody survives unrelated ledger progress and subsequent config repairs',
    owner.retainSynthesis,
    90_000,
  ],
  ['public capture CLI exact resume reuses the Host poststate fence without writes', owner.resumeCapture, 30000],
  [
    'terminal synthesis predicate accepts only its exact known target with official-docs egress',
    synthesis.acceptExactPredicate,
    60_000,
  ],
);

test.each([
  'missing receipt',
  'tampered receipt',
  'stale journal',
  'denial provenance',
  'invalid UTF-8 body',
  'predecessor references',
])('known terminal synthesis config rebind denies %s without effects', synthesis.denyInvalidReceipt, 30000);

registerCases(
  [
    'known terminal reader denies unjournaled configuration drift before resolving capture-time authority',
    synthesis.denyUnjournaled,
  ],
  [
    'public settled research releases admitted lineage and preserves observations on exact retry',
    synthesis.releaseLineage,
    30000,
  ],
  [
    'public historical normalization resumes the original record-first request and exact replay under Host CAS',
    synthesis.normalizeResearch,
    30000,
  ],
  [
    'public historical normalization rejects foreign requests and stale Host CAS before file effects',
    synthesis.rejectForeignResearch,
    30000,
  ],
  [
    'public readonly bookkeeping releases a completed observation without normalization',
    synthesis.releaseCompleted,
    30000,
  ],
  [
    'public readonly bookkeeping keeps committed normalized lineage without adding missing Work admission',
    synthesis.commitNormalization,
    30000,
  ],
);

registerCases(
  [
    'public readonly bookkeeping preserves a pending no-egress code-researcher issue as UNKNOWN',
    ledger.preservePending,
    30000,
  ],
  ['released readonly bookkeeping UNKNOWN remains frozen through config rebind', ledger.freezeUnknown, 30000],
  [
    'released UNKNOWN uses its bound historical config through a second repair without replay',
    ledger.useBoundConfig,
    60_000,
  ],
  [
    'readonly bookkeeping config rebind rejects a changed retained release operation',
    ledger.rejectRetainedDrift,
    30000,
  ],
  [
    'readonly bookkeeping config rebind rejects retained release source revision drift',
    ledger.rejectReleaseDrift,
    30000,
  ],
  ['readonly bookkeeping config rebind rejects a coherent distinct released ticket', ledger.rejectMismatch, 30000],
  [
    'readonly bookkeeping config rebind selects the current release with coherent older release history',
    ledger.selectCurrent,
    30000,
  ],
  ['readonly bookkeeping config rebind rejects two current release candidates', ledger.denyTwoOwners, 30000],
  [
    'generic readonly UNKNOWN rejects an unactivated pending item when Journal history has activation',
    ledger.denyUnactivated,
    30000,
  ],
  [
    'readonly bookkeeping proof drift after config plan denies apply without changing Host state',
    ledger.denyProofDrift,
    30000,
  ],
  ['public readonly bookkeeping denies pending official-docs egress without changing state', release.denyPendingEgress],
);

test.each(['altered', 'missing'])(
  'public readonly bookkeeping denies %s committed activation history without changing state',
  release.denyChangedEvidence,
  30000,
);

test.each(['tampered', 'missing'])(
  'public readonly bookkeeping denies a %s physical record with normalization without changing state',
  release.denyMissingEvidence,
  30000,
);

registerCases(
  [
    'public readonly bookkeeping denies an existing mismatched artifact at a normalized record path',
    release.denyMismatch,
    30000,
  ],
  [
    'public readonly bookkeeping releases an exact expired owner once without renewing or granting rights',
    release.releaseExpired,
    30000,
  ],
  [
    'public readonly bookkeeping denies an earlier overlapping queued ticket without changing state',
    release.denyEarlierTicket,
    30000,
  ],
  ['public readonly bookkeeping rejects a foreign owner and stale inspection CAS', release.rejectOwner, 30000],
);

test.each(['completed_readonly', 'unknown_readonly', 'unissued_prepared'])(
  'settled research owner denies %s without admitted normalized research',
  release.denySettledDrift,
  30000,
);

registerCases(
  [
    'public historical inspect rebuilds populated local source and repository skill context read-only',
    recovery.rebuildContext,
  ],
  ['public recovery-review prepare reserves only review for populated historical context', recovery.reserveReview],
  [
    'public recovery review keeps original configured context in caller history and rechecks current Source',
    recovery.keepOriginal,
    30000,
  ],
  [
    'public recovery review accepts a canonical markerless original excerpt and denies a substituted body',
    recovery.acceptMarker,
    30000,
  ],
  [
    'public recovery review retains UNKNOWN when original-context custody is lost or current Source goes stale',
    recovery.retainReviewUnknown,
    60000,
  ],
  [
    'public recovery review rejects current Source drift before begin after body-backed preparation',
    recovery.denySourceDrift,
    30000,
  ],
);

test.each(originalContextTamperCases)(
  'public recovery review rejects original-context %s before reserving an operation',
  recovery.rejectContext,
  30000,
);

registerCases(
  [
    'public recovery review rejects aggregate original-context bytes before reserving an operation',
    recovery.rejectAggregate,
  ],
  [
    'public recovery review rejects original-context export over the caller-history byte limit',
    recovery.rejectEvidence,
  ],
  [
    'original context body cannot authorize current topology drift or rewrite the retained request',
    recovery.rejectTool,
  ],
  [
    'configured context reader rejects a missing declared local source after historical request construction',
    recovery.rejectDescriptor,
  ],
);

test.each([
  ['owner inspect', 'local source', 'changed'],
  ['owner inspect', 'local source', 'missing'],
  ['owner inspect', 'repository skill', 'changed'],
  ['owner inspect', 'repository skill', 'missing'],
  ['review prepare', 'local source', 'changed'],
  ['review prepare', 'local source', 'missing'],
  ['review prepare', 'repository skill', 'changed'],
  ['review prepare', 'repository skill', 'missing'],
])(
  'historical configured context denies %s after %s is %s without changing authoritative state',
  history.rejectFileDrift,
  30000,
);

test.each([
  ['owner inspect', 'context-source selection'],
  ['review prepare', 'context-source selection'],
  ['owner inspect', 'executor execution_mode'],
  ['review prepare', 'executor execution_mode'],
])(
  'public historical %s rejects %s drift beyond executor-only delta without effects',
  history.rejectConfigDrift,
  30000,
);

test.each([
  'wrong owner',
  'wrong baseline',
  'changed rights',
  'missing engine',
  'extra action',
  'missing preimage',
  'envelope preimage',
  'foreign preimage',
  'source drift',
])('historical settled writer denies %s without state or receipt effects', history.denyWriterDrift, 30000);

test.each(['journal', 'preimage', 'maintenance'])(
  'historical apply denies changed %s after inspect without releasing ownership',
  history.denyHistoricalDrift,
  30000,
);

registerCases(
  [
    'historical inert preparation remains blocked and mixed execution flags cannot dispatch',
    history.blockPreparation,
    30000,
  ],
  [
    'three original readonly unknowns remain unchanged across config rebind with a different quiescent current run',
    history.preserveUnknowns,
    30000,
  ],
  [
    'readonly unknown denies a genuine owner project integration binding mismatch without changing rows',
    history.denyOwnerBinding,
    30000,
  ],
);

for (const [name, mutation] of readonlySnapshotMutations) {
  test(`readonly unknown denies ${name} and preserves all rows`, risk.denialCase(mutation), 30000);
}

for (const [name, mutation, validateFixture, hostReservation, expectedError] of readonlyJournalMutations) {
  test(
    `readonly unknown denies ${name} without changing records`,
    risk.denialCase(mutation, expectedError, { validateFixture, hostReservation }),
    5000,
  );
}

registerCases(
  ['readonly unknown denies original configured source writer despite lease-null owner', risk.denySourceWriter, 30000],
  [
    'readonly risk-filter ambiguity denies any possible writer profile and accepts only unanimous readonly candidates',
    risk.filterRisk,
  ],
);
