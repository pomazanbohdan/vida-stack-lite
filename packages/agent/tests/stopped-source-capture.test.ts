import { test as bunTest, afterAll, beforeAll, describe } from 'bun:test';
import { containedSetupTimeoutMs } from './contained-controller-fixture.ts';
import {
  closeCaptureSuite,
  cleanupHookOptions,
  ownCaptureCase,
  prepareContainedCase,
  setupFence,
} from './helpers/stopped-capture-custody.ts';
import { setupCleanup, retainOutput } from './helpers/stopped-capture-setup.ts';
import { settleRetired, refuseRetired, verifyPatch, directCapture } from './helpers/stopped-capture-retired.ts';
import {
  publicRollback,
  releaseRights,
  rejectOverwrite,
  rejectTerminal,
  settleFailure,
  captureVersions,
  verifyTerminal,
  denyWriterDrift,
  bindSnapshot,
  rejectForeign,
  blockUncertain,
} from './helpers/stopped-capture-strict.ts';
import {
  readonlyEgress,
  tolerateDrift,
  requireCompletion,
  retryDisjoint,
  denyActive,
} from './helpers/stopped-capture-release.ts';
import {
  zeroChange,
  partialCapture,
  recordedPartial,
  denyDrift,
  crossConfig,
  fifoOverlap,
  guardCas,
  fenceGeneration,
  readonlyDrift,
  conflictingBytes,
  lateConflict,
  foreignRestore,
  exclusiveCreate,
  parentReplacement,
  strictNarrowing,
  secondFailure,
} from './helpers/stopped-capture-writer.ts';
import {
  ownedRemoval,
  parentDrift,
  identityFailure,
  movedBasename,
  windowsRemoval,
} from './helpers/stopped-capture-ownership.ts';

afterAll(closeCaptureSuite, cleanupHookOptions);

const test = (
  name: string,
  body: () => Promise<void>,
  timeout: number,
  { sourceOnly = false }: { sourceOnly?: boolean } = {},
): void => {
  const ownedBody = ownCaptureCase(body, sourceOnly);

  if (sourceOnly) {
    bunTest(name, ownedBody, timeout);

    return;
  }

  describe(() => {
    beforeAll(prepareContainedCase, containedSetupTimeoutMs);
    bunTest(name, ownedBody, timeout);
  });
};

const setupCases: Parameters<typeof test>[] = [
  [
    'stopped-source setup preserves primary and cleanup errors and closes acquired SQLite handles',
    setupCleanup,
    5000,
    { sourceOnly: true },
  ],
  [
    'contained controller setup fences every later attempt after failure including thrown undefined',
    setupFence,
    5000,
    { sourceOnly: true },
  ],
  [
    'contained controller retains exact stdout and stderr when its native command is uncertain',
    retainOutput,
    5000,
    { sourceOnly: true },
  ],
  [
    'retired Source capture settles only the issued failure and retries through its separate public route',
    settleRetired,
    60000,
    { sourceOnly: true },
  ],
  [
    'retired Source capture rejects foreign retirement, stale CAS and an active overlapping writer',
    refuseRetired,
    60000,
    { sourceOnly: true },
  ],
  [
    'retired Source capture accounts command patches, exact exclusions and unresolved outcomes',
    verifyPatch,
    60000,
    { sourceOnly: true },
  ],
  [
    'direct stopped Source capture succeeds without synthesis proposal fields',
    directCapture,
    60000,
    { sourceOnly: true },
  ],
];

for (const [title, runCase, timeout, options] of setupCases) test(title, runCase, timeout, options);

const releaseCases: Parameters<typeof test>[] = [
  [
    'public stopped capture preserves failure, rolls back all fields and DDL, then retries without new rights',
    publicRollback,
    60000,
  ],
  [
    'strict stopped capture releases its own rights after separately evidenced readonly drift',
    releaseRights,
    60000,
    { sourceOnly: true },
  ],
  [
    'strict stopped capture refuses a post-I/O owned overwrite with an unchanged changed-path set',
    rejectOverwrite,
    60000,
    { sourceOnly: true },
  ],
  [
    'strict stopped capture rejects incomplete terminal and foreign external proofs atomically',
    rejectTerminal,
    60000,
    { sourceOnly: true },
  ],
  [
    'stopped capture settles a recorded failure and keeps its journal version on retry',
    settleFailure,
    60000,
    { sourceOnly: true },
  ],
  [
    'strict stopped capture preserves byte-v1 and presence-v2 compatibility',
    captureVersions,
    60000,
    { sourceOnly: true },
  ],
  [
    'strict stopped capture public Source entrypoint verifies terminal evidence before inspect and plan',
    verifyTerminal,
    60000,
    { sourceOnly: true },
  ],
  [
    'strict stopped capture refuses disguised out-of-scope writer drift without effects',
    denyWriterDrift,
    60000,
    { sourceOnly: true },
  ],
  [
    'stopped capture keeps the persisted candidate snapshot bound to the owned request after verification',
    bindSnapshot,
    60000,
    { sourceOnly: true },
  ],
  [
    'foreign identities and stale capture versions cannot settle protected stopped Source',
    rejectForeign,
    60000,
    { sourceOnly: true },
  ],
  [
    'another started or unknown Host effect blocks capture without fabricating task success',
    blockUncertain,
    60000,
    { sourceOnly: true },
  ],
  ['completed configured readonly egress can release with a fully inert unissued develop wave', readonlyEgress, 60000],
  [
    'completed readonly release tolerates package and declared-source drift while releasing only the old owner',
    tolerateDrift,
    60000,
    { sourceOnly: true },
  ],
  ['completed readonly release rejects absent and null engine completion evidence', requireCompletion, 60000],
  [
    'exact stopped capture retry permits disjoint progress but rejects later overlapping active and released rights',
    retryDisjoint,
    60000,
  ],
  ['completed readonly release denies started and uncertain writer activity', denyActive, 60000, { sourceOnly: true }],
];

for (const [title, runCase, timeout, options] of releaseCases) test(title, runCase, timeout, options);

const writerCases: Parameters<typeof test>[] = [
  [
    'A2b F1 chain: recorded zero-change capture reacquires, authorizes PLAN->PLAN, corrective writer changes bytes, downstream validators pass',
    zeroChange,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b F3a chain: unrecorded partial capture binds affected postimage, corrective writer overwrites only affected paths, downstream passes',
    partialCapture,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b F3b control: recorded partial failure stays denied and fenced with no correction generation files',
    recordedPartial,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b post-capture drift denies on both baselines before artifact writes; unchanged capture-time readonly event passes',
    denyDrift,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b cross-config --correct denies precommit before successor commit at both moments, raw DB unchanged',
    crossConfig,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b FIFO overlap denies reacquisition at the reacquisition boundary, work remains suspended without a ticket',
    fifoOverlap,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b generic Host CAS cannot advance writer correction at either stage; rows and files unchanged',
    guardCas,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b gen-N: a second writer authorization after generation 1 is fenced',
    fenceGeneration,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b capture-created zero-change with readonly drift is fenced at correction admission; no full-set grant',
    readonlyDrift,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b conflicting artifact bytes deny authorization without DB refs recording the projected bytes',
    conflictingBytes,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b late conflicting artifact bytes inserted during projection deny and restore this invocation files',
    lateConflict,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b owned artifacts: same-bytes replacement before restore is foreign, preserved, and reported unresolved chained to the denial',
    foreignRestore,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b owned artifacts: writer failure after exclusive create leaves a tracked partial file that restore removes',
    exclusiveCreate,
    60000,
    { sourceOnly: true },
  ],
  [
    'owned exclusive primitives bind removal to the created object, never to pathname or bytes alone',
    ownedRemoval,
    60000,
    { sourceOnly: true },
  ],
  [
    'owned exclusive primitives: parent replacement between create and cleanup is drift, never clean absent, and the original artifact survives',
    parentDrift,
    60000,
    { sourceOnly: true },
  ],
  [
    'owned exclusive primitives: initial identity observation failure after create is contained, never a silent leak',
    identityFailure,
    60000,
    { sourceOnly: true },
  ],
  [
    'owned exclusive primitives: basename moved away before contained removal is named unresolved, never a silent leak',
    movedBasename,
    60000,
    { sourceOnly: true },
  ],
  [
    'owned exclusive primitives: Windows removal capability is pinned by exact identity; a mutated native export fails closed before creation',
    windowsRemoval,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b owned artifacts: parent replacement between create and cleanup surfaces unresolved drift and preserves the originals',
    parentReplacement,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b F3a strict narrowing: single-path postimage from a multi-path issued set grants only the affected subset',
    strictNarrowing,
    60000,
    { sourceOnly: true },
  ],
  [
    'A2b gen-N retry-fail: a second writer FAIL after generation 1 is fenced at capture and admission',
    secondFailure,
    60000,
    { sourceOnly: true },
  ],
];

for (const [title, runCase, timeout, options] of writerCases) test(title, runCase, timeout, options);
