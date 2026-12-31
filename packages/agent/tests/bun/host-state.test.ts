import { test } from 'bun:test';
import { failedFinalHostCaseTimeoutMs, nativeHostWorkflowCaseTimeoutMs } from '../helpers/host-state-test-shared.ts';
import { instructionBytes, transactionClose, trustedSource, absentWork } from '../helpers/host-case-base.ts';
import { staleReport, corruptHistory as checkCorruptHistory, reportRetry } from '../helpers/host-case-source.ts';
import { correctiveAuthorization } from '../helpers/host-case-corrective.ts';
import { finalAssurance } from '../helpers/host-case-assurance.ts';
import { focusedRuntime } from '../helpers/host-case-runtime.ts';
import {
  artifactRollback,
  releaseRollback,
  freshProjection,
  taskPreparation,
  expiredOwner,
  casDenials,
  inspectOwnership,
} from '../helpers/host-case-preparation.ts';
import { unknownActions, historicalActions, policyDenials, promoteQueue } from '../helpers/host-case-policy.ts';
import { retainContinuation } from '../helpers/host-case-continuation.ts';
import { checkPreparedPause, checkResearchPredecessors } from '../helpers/host-case-research.ts';
import {
  detachedRefs,
  pendingSynthesis,
  normalizedResearch,
  historicalRelease,
  terminalOwnership,
} from '../helpers/host-case-pending.ts';
import { installHostHooks } from '../helpers/host-case-context.ts';
import { followUps, suspension, databaseSettings } from '../helpers/host-case-recovery.ts';

test('Host state fixture preserves captured root instruction bytes', instructionBytes);

test.each(['error', 'undefined', 'return'] as const)(
  'exclusive Host transaction retains operation and native close failures (%s)',
  transactionClose,
);

test('trusted host source entrypoint exposes host state without a test issuer', trustedSource);

test('absent Work exposes no continuation or corrective authority and leaves storage unchanged', absentWork);

test(
  'completed Source report rejects a stale retry root even when its current fence equals the admission epoch',
  staleReport,
);

function corruptHistory(corruption: Parameters<typeof checkCorruptHistory>[0]) {
  const proofFields = {
    jump: 'work_binding_digest',
    'ambiguous-parent': 'request_digest',
    'duplicate-parent': 'attempt_id',
  } as const;

  return checkCorruptHistory(corruption, proofFields[corruption]);
}

test.each(['jump', 'ambiguous-parent', 'duplicate-parent'] as const)(
  'corrupted no-effect %s history cannot authorize a completed Source report',
  corruptHistory,
  failedFinalHostCaseTimeoutMs,
);

const sourceChecks = [
  [
    'completed Source report accepts repeated exact no-effect retries and replays the terminal observation',
    reportRetry,
    failedFinalHostCaseTimeoutMs,
  ],
  [
    'Host corrective authorization preserves all three CAS boundaries and only authorizes the failed closure',
    correctiveAuthorization,
    failedFinalHostCaseTimeoutMs,
  ],
  [
    'Host final assurance binds issued pairs and exact delivery evidence without changing the Journal',
    finalAssurance,
    nativeHostWorkflowCaseTimeoutMs,
  ],
  [
    'native focused runtime rebind preserves correction history through CAS denial, rollback and restart',
    focusedRuntime,
    failedFinalHostCaseTimeoutMs,
  ],
] as const;

for (const [title, runCase, timeout] of sourceChecks) test(title, runCase, timeout);

const preparationChecks = [
  [
    'Host artifact mutation preserves primary and rollback failures with native transaction custody',
    artifactRollback,
    undefined,
  ],
  [
    'Host unprepared release rolls back both rows and retries the retained request without new rights',
    releaseRollback,
    undefined,
  ],
  [
    'fresh task-source projection preserves the admitted owner and rejects noncanonical indexes',
    freshProjection,
    undefined,
  ],
  [
    'task-source preparation and inspection persist one retry-stable operation without action effects',
    taskPreparation,
    undefined,
  ],
  [
    'task-source expired owner denies preparation and inspection before the trusted verifier or lazy schema',
    expiredOwner,
    undefined,
  ],
  [
    'task-source trusted-verifier and CAS denials roll back native preparation without granting effects',
    casDenials,
    undefined,
  ],
  [
    'task-source inspection preserves ownership and permits a distinct proposal after its observed report',
    inspectOwnership,
    undefined,
  ],
] as const;

for (const [title, runCase, timeout] of preparationChecks) test(title, runCase, timeout);

test('task-source issued and UNKNOWN actions retain reservations without exposing replay argv', unknownActions);

test.each(['direct', 'recovered-unknown'] as const)(
  'historical task-source snapshots select observed roots and fence corrupted retained evidence (%s)',
  historicalActions,
);

const policyChecks = [
  ['task-source policy denials preserve preparation and queued retries preserve native FIFO', policyDenials, undefined],
  [
    'TaskSource promotes its earliest queued reservation after idle peer release while retaining the later waiter',
    promoteQueue,
    undefined,
  ],
] as const;

for (const [title, runCase, timeout] of policyChecks) test(title, runCase, timeout);

test(
  'trusted Host continuation atomically retains historical evidence and never reissues its review on retry',
  retainContinuation,
);

test(
  'captured native research predecessors remain completed through historical review continuation',
  checkResearchPredecessors,
  20_000,
);

test('captured pending synthesis refuses detached predecessor refs without changing native state', detachedRefs);

test.each([
  'wrong-issue',
  'wrong-stage',
  'absent-activation',
  'foreign-activation',
  'unissued-sibling',
  'pending-sibling',
] as const)('captured pending synthesis refuses %s without changing native state', pendingSynthesis);

const pendingChecks = [
  [
    'A1 captured pending item with research normalization denies continuation without changing native state',
    normalizedResearch,
    undefined,
  ],
  [
    'historical capture releases its original owner while preserving the same-owner queue and denying continuation',
    historicalRelease,
    undefined,
  ],
  [
    'fresh terminal ownership inspection does not create a journal or infer missing issued evidence is settled',
    terminalOwnership,
    undefined,
  ],
] as const;

for (const [title, runCase, timeout] of pendingChecks) test(title, runCase, timeout);

installHostHooks();

const recoveryChecks = [
  ['ten quiescent pre-delivery same-thread follow-ups release only their own claims', followUps, 60_000],
  ['same-thread suspension denies foreign owner and uncertain native issue', suspension, undefined],
] as const;

for (const [title, runCase, timeout] of recoveryChecks) test(title, runCase, timeout);

test.skipIf(process.platform === 'win32')(
  'host database opener pins recoverable SQLite settings and preserves state across reopen',
  databaseSettings,
);

test(
  'an unexposed research wave resumes with both original issues after drain and rollover',
  checkPreparedPause,
  20000,
);
