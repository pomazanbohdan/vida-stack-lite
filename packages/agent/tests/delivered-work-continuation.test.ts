import { afterEach, expect, test } from 'bun:test';
import { validateDeliveredWorkContinuationRequest } from '../src/orchestration/delivered-work-continuation.ts';
import { cleanupContinuationFixtures, requestFixture } from './helpers/delivered-work-continuation-fixture.ts';
import { depth } from './helpers/continuation-case-checks.ts';
import {
  releasedCustody,
  suspendedPhase,
  regularBlobs,
  endpointRepair,
  separateAcceptance,
  endpointProof,
  admittedRuntime,
  projection,
  frontierOffer,
  sourceBridge,
} from './helpers/continuation-case-admission.ts';
import {
  bindCapture,
  continueAfterEarlierRelease,
  runtimeEntry,
  bridgeCapture,
  readReview,
  refuseRebuild,
  refuseCas,
  refuseFifo,
} from './helpers/continuation-case-handoff.ts';
import {
  staleRepair,
  snapshotValidation,
  waveProof,
  leaseExpiry,
  successorDrift,
  priorRuntimeDrift,
  joinHistory,
  historyRead,
} from './helpers/continuation-case-frontier.ts';
import {
  currentWave,
  originalAdmission,
  publicRepair,
  planFailure,
  continuationPlannerInputs,
  invalidFrontierInputs,
  malformedRuntime,
  intakeDrift,
  unknownIssue,
} from './helpers/continuation-case-bridge.ts';
import {
  configuredProjection,
  correctiveInput,
  characterization,
  missingReceipt,
  missingBinding,
  hostCreation,
  unknownQueue,
} from './helpers/continuation-case-projection.ts';

test('canonical envelope depth keeps exact ordinary component node and byte budgets', depth);

afterEach(() => cleanupContinuationFixtures());

test('delivered continuation requires the maintenance generation from the closed delivery proof', () => {
  const historical = requestFixture();
  expect(validateDeliveredWorkContinuationRequest(historical)).toEqual(historical);
  expect(() =>
    validateDeliveredWorkContinuationRequest({
      ...historical,
      expectedMaintenanceGeneration: historical.expectedMaintenanceGeneration + 1,
    }),
  ).toThrow(/maintenance fence differs/);
});

test('continued ticket inherits the captured release contour despite an earlier matching ticket', () =>
  continueAfterEarlierRelease(/original owner lease or FIFO position/));

test('configured frontier joins released writer custody despite later unrelated ledger revisions', releasedCustody);

test.each(['implementation', 'awaiting_followup'])(
  'unissued frontier repair preserves the actual suspended %s phase',
  suspendedPhase,
);

const continuationChecks = [
  ['configured continuation reads actual regular commit blobs instead of trusting a Source hash report', regularBlobs],
  [
    'normal config endpoint receipt repair retains current maintenance CAS without inventing a delivery fence',
    endpointRepair,
  ],
  [
    'continuation separates accepted implementation and documentation paths from read-only evidence paths',
    separateAcceptance,
  ],
  [
    'normal config endpoint proof is separate from delivery and binds only the configured unissued frontier',
    endpointProof,
  ],
  [
    'admitted runtime uses the Host stored normal continuation endpoint without rewriting the protected old inventory',
    admittedRuntime,
  ],
  ['current prewriter projection preserves the unissued developer and offers every configured reviewer', projection],
  ['a configured frontier is offered only when its exact persisted request is wholly unissued', frontierOffer],
  ['an authorized Source bridge preserves the original path set and rejects any unmatched drift', sourceBridge],
  [
    'closed transition and continuation request bind the original configuration, current scope, and one real next action',
    bindCapture,
  ],
  ['public runtime-code entry requires and accepts the finite delivered-config continuation basis', runtimeEntry],
  [
    'Host atomically bridges the original capture to one current Core review under the same owner and attempt',
    bridgeCapture,
  ],
  ['the current read-only review issue and report are recoverable without reissue or engine resume', readReview],
  ['public runtime-code apply denies a changed rebuild before any Host or Journal write', refuseRebuild],
  ['Host denies a current CAS conflict without changing the newer Host or Journal state', refuseCas],
  ['Host denies a fresh overlapping FIFO owner before any continuation write', refuseFifo],
] as const;

for (const [title, runCase] of continuationChecks) test(title, runCase);

const frontierChecks = [
  ['stale continuation digest repair fences producers and changes only the row binding', staleRepair],
  ['configured-frontier snapshot validation rejects changed bytes and unsupported repair branches', snapshotValidation],
  [
    'future repair validates the full current prewriter wave and rejects omitted security or old developer requests',
    waveProof,
  ],
  [
    'frontier receipt history survives lease expiry while live repair still rejects expired or advanced dependencies',
    leaseExpiry,
  ],
  ['frontier receipt rejects changes to successor run, risk, scope, contracts and retained artifacts', successorDrift],
  [
    'frontier repair joins prior Work with the exact run and accepted scope and rejects a ledger revision jump',
    joinHistory,
  ],
  [
    'Host reads configured-frontier binding history after later Work progress without replaying the old developer',
    historyRead,
  ],
] as const;

for (const [title, runCase] of frontierChecks) test(title, runCase);

test.each(['delivery', 'normal', 'normal-large', 'normal-history'])(
  'Host produces the current full prewriter wave atomically from the actual unissued old engine and preserves its original attempt [%s]',
  currentWave,
  30000,
);

test(
  'Host keeps nonempty original admission references and intake through a changed Source continuation',
  originalAdmission,
);

test.each(['delivery', 'normal'])(
  'configured-frontier public repair plans, applies and resumes the exact full-wave receipt without changing Host state [%s]',
  publicRepair,
);

const bridgeChecks = [
  ['public delivered-work repair preserves a plan-read failure when admitted database close also fails', planFailure],
  ['qualified runtime continuation preserves malformed plan and admitted-close failures', malformedRuntime],
] as const;

for (const [title, runCase] of bridgeChecks) test(title, runCase);

test.each(['delivery', 'normal'])(
  'frontier repair rechecks accepted intake before reservation and retains exact UNKNOWN recovery after interruption [%s]',
  intakeDrift,
  8_000,
);

const projectionChecks = [
  ['Host preserves an issued UNKNOWN journal action and denies continuation without reissue', unknownIssue],
  ['A1 configured projection matrix: U-2/U-3a/U-4/U-5/U-7 deny without mutating inputs', configuredProjection],
  ['A1 U-6 corrective creation input denies at the prewriter projection without mutating inputs', correctiveInput],
  [
    'A1 U-11 characterization (confirmed D-11a): planner projection alone does not classify it; apply-time prewriter denies naming cause/disposition',
    characterization,
  ],
  [
    'A1 U-8 stored snapshot: missing/corrupt frontier_snapshot denies at the repair validator without mutating the receipt',
    missingReceipt,
  ],
  ['A1 U-8 lookup: stored receipt without frontier_snapshot denies at lookup naming the repair route', missingBinding],
  [
    'A1 Host creation matrix: U-1/U-10 deny at creation without CAS write, then shape (1) positive continues',
    hostCreation,
  ],
  ['A1 Host matrix: U-3a input UNKNOWN and U-9 queued-owner deny at creation without CAS write', unknownQueue],
] as const;

for (const [title, runCase] of projectionChecks) test(title, runCase);

test.each(['configured-frontier-continuation', 'delivered-config-continuation'])(
  'runtime continuation validates only its own evidence before checking Host state [%s]',
  continuationPlannerInputs,
);

test(
  'initial frontier rejects duplicate or unordered projects and unsafe manifest paths before Host changes',
  invalidFrontierInputs,
);

test('frontier rejects a rehashed prior Work with a different runtime digest', priorRuntimeDrift);
