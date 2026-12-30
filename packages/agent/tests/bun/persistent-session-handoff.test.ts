import { afterEach, describe, expect, test } from 'bun:test';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import {
  openConfiguredMastraSessionLedger,
  openConfiguredSessionHandoffStore,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { closeSessionFixture } from '../helpers/handoff-fixture.ts';
import {
  checkStatePath,
  checkConstructorFailure,
  checkReportBarriers,
  checkBlockedWave,
  checkIssueWave,
  checkInvocationReference,
  checkStaleWave,
  checkUncertainRestart,
  checkPartialRestart,
  checkCompareIdentity,
  checkBindScope,
} from '../helpers/handoff-sessions.ts';
import {
  checkPropagateFailure,
  checkDenyDrift,
  checkInsertWinner,
  checkLedgerDrift,
  checkCurrentRows,
} from '../helpers/handoff-restart.ts';
import {
  checkOptionalReceipts,
  checkResumeStatus,
  checkResearchExposure,
  checkLegacyWave,
} from '../helpers/handoff-research.ts';
import {
  checkValidatorBatch,
  checkInvalidBindings,
  checkForeignAgent,
  checkCrossWave,
} from '../helpers/handoff-validation.ts';
import {
  checkCompletedSource,
  checkFailedSource,
  checkUnsafePaths,
  checkLedgerRace,
  checkSecondaryWrites,
} from '../helpers/handoff-source.ts';
import { checkMissingPeer } from '../helpers/handoff-preflight.ts';
import { checkPeerAdmission, checkLocalReference, checkIdentitySnapshot } from '../helpers/handoff-admission.ts';
import {
  checkActiveReceipt,
  verifyFreshSourceRefusal,
  verifyFreshTaskSourceRefusal,
} from '../helpers/handoff-refusal.ts';
import { checkPrincipalRace as runPrincipalRace } from '../helpers/handoff-principal.ts';
import { checkRetainedContinuation } from '../helpers/handoff-continuation.ts';
import { checkPolicyProposal, checkQueuedApproval } from '../helpers/handoff-policy.ts';
import { checkSynthesisRetry } from '../helpers/handoff-synthesis.ts';
import { checkCorrectiveSuspension } from '../helpers/handoff-corrective.ts';
import { checkMaintenanceFence } from '../helpers/handoff-maintenance.ts';
import { checkNativeApprovalRefusal } from '../helpers/handoff-authorization.ts';
import {
  checkReadonlyReport,
  checkPrefixTool,
  checkExactReplay,
  checkCooperativeReport,
  checkReportedPeer,
  checkResearchReservation,
} from '../helpers/handoff-reports.ts';
import { checkExactSync, checkCompletedRetries, checkTerminalReplay } from '../helpers/handoff-projection.ts';

afterEach(closeSessionFixture);

const flows: [string, WorkItemSelection['kind'], WorkItemSelection['intent']][] = [
  ['information_research_light', 'research', 'information_research'],
  ['implementation_new', 'feature', 'implementation_new'],
  ['implementation_change', 'feature', 'implementation_change'],
  ['bug_fix', 'bug', 'bug_fix'],
  ['task_execution', 'task', 'task_execution'],
];

describe('persistent advisory session handoff', () => {
  test('derives one state file from root YAML work root', checkStatePath);

  test.each([
    ['handoff store', openConfiguredSessionHandoffStore, new Error('injected native admitted database close failure')],
    ['Mastra ledger', openConfiguredMastraSessionLedger, new Error('injected native admitted database close failure')],
    ['handoff store when close throws undefined', openConfiguredSessionHandoffStore, undefined],
    ['Mastra ledger when close throws undefined', openConfiguredMastraSessionLedger, undefined],
  ] as const)('preserves constructor and close failures for the configured %s factory', checkConstructorFailure);

  test.each(flows)('persists issue and report barriers for %s', checkReportBarriers);

  test('persists a complete failed wave as blocked across restart', checkBlockedWave);

  test.each(flows)('atomically issues each complete ready wave for %s', checkIssueWave);

  const sessionChecks = [
    [
      'persists the shared invocation reference only for the two configured focused validator slots',
      checkInvocationReference,
    ],
    ['wave issuance rejects stale versions and a partially issued wave without writing peers', checkStaleWave],
    ['restart exposes an issued outcome as uncertain and refuses reissue', checkUncertainRestart],
    ['restart after a committed partial report exposes only the unissued peer', checkPartialRestart],
    ['CAS and identity reject duplicate, stale and foreign writes', checkCompareIdentity],
    ['prepare-or-resume binds the original scope and selection', checkBindScope],
    ['prepare-or-resume propagates the exact non-race boundary failure', checkPropagateFailure],
    [
      'configured store denies issue after root configuration changes without changing the persisted row',
      checkDenyDrift,
    ],
  ] as const;

  for (const [title, run] of sessionChecks) test(title, run);

  test.each(['identical', 'foreign-scope', 'foreign-selection'] as const)(
    'prepare-or-resume reconciles a native insert race with %s winner binding',
    checkInsertWinner,
  );

  const ledgerChecks = [
    [
      'configured Mastra ledger refuses drift and preserves its exact journal until config restoration',
      checkLedgerDrift,
    ],
    ['only current v1 session rows are readable', checkCurrentRows],
  ] as const;

  for (const [title, run] of ledgerChecks) test(title, run);
});

describe('durable Mastra research exposure and invocation identity', () => {
  const researchChecks = [
    ['absent optional Mastra receipts remain absent under read-only inspection', checkOptionalReceipts],
    ['Mastra resume status distinguishes blocked, uncertain, completed-failed and ready outcomes', checkResumeStatus],
    ['keeps research preparation resumable until the one-way exposure barrier', checkResearchExposure],
  ] as const;

  for (const [title, run] of researchChecks) test(title, run);

  test.each(['research_parallel', 'synthesize_research'])(
    'adopts a seeded legacy %s wave only with incomplete activation and no observed effect',
    checkLegacyWave,
  );

  const validatorChecks = [
    [
      'allows one invocation for actual focused validator requests with distinct action-bound manifests',
      checkValidatorBatch,
    ],
    [
      'rejects generated validator batching across mismatched context, role, identity, stage, wave, or scope',
      checkInvalidBindings,
    ],
    ['rejects a different agent identity for an otherwise valid generated validator pair', checkForeignAgent],
    ['rejects reuse of a batched invocation reference from a completed wave', checkCrossWave],
  ] as const;

  for (const [title, run] of validatorChecks) test(title, run);
});

const nativeChecks = [
  [
    'completed Host source report binds its actual scoped changes and preserves exact retries',
    checkCompletedSource,
    20_000,
  ],
  [
    'failed Host report preserves the uncertain source reservation and rejects a foreign attempt',
    checkFailedSource,
    20_000,
  ],
  [
    'configured handoff factories reject unsafe native database paths without opening or replacing them',
    checkUnsafePaths,
  ],
  ['Mastra sync recovers an actual same-key insert race without replacing the winning suspension', checkLedgerRace],
  ['native database snapshots detect secondary-table writes and preserve semantic row order', checkSecondaryWrites],
  [
    'configured writer preflight refuses disappeared Host or Journal and changed authorization before approval',
    checkMissingPeer,
    20_000,
  ],
  [
    'configured writer preflight refuses peer admission across snapshot and policy boundaries before fresh reservation',
    checkPeerAdmission,
    30_000,
  ],
  ['local Source reference classification requires each current approved declaration field', checkLocalReference],
  [
    'configured writer preflight refuses a serialized identity transfer between captured and admitted reads',
    checkIdentitySnapshot,
    20_000,
  ],
  ['configured Host pre-open verifies the active project receipt bytes', checkActiveReceipt],
  ['configured source approval reaches the fresh multi-project refusal without writes', verifyFreshSourceRefusal],
  [
    'configured TaskSource approval reaches the fresh multi-project refusal without writes',
    verifyFreshTaskSourceRefusal,
  ],
  [
    'configured Source principal race retains native reserved no-effect retries and rejects fresh handle B before writes',
    checkPrincipalRace,
    20_000,
  ],
  [
    'configured native continuation reaches the retained TaskSource authorization refusal without writes',
    checkRetainedContinuation,
    20_000,
  ],
  [
    'configured TaskSource proposal binds real admitted policy evidence before issuing its inert argv',
    checkPolicyProposal,
    20_000,
  ],
  [
    'queued TaskSource history carries a native checkpoint through configured writer approval without replaying actions',
    checkQueuedApproval,
    20_000,
  ],
  [
    'native synthesis correction preserves admitted predecessors and refuses changed caller plans before exact retry',
    checkSynthesisRetry,
    20_000,
  ],
] as const;

for (const [title, run, timeout] of nativeChecks) test(title, run, timeout);

test.each(['writer', 'task-source'] as const)(
  'authorized corrective engine reaches configured %s policy after its native journal suspension',
  checkCorrectiveSuspension,
  45_000,
);

const reportChecks = [
  [
    'Mastra readers bind native maintenance generations and reject corrupted fence rows without writes',
    checkMaintenanceFence,
  ],
  [
    'native source approval refusal observes the retired authorization after real runtime rebind',
    checkNativeApprovalRefusal,
    20_000,
  ],
  [
    'readonly replacement report atomically binds raw and projected observations to its prepared dispatch',
    checkReadonlyReport,
  ],
  [
    'readonly replacement rejects a completed-prefix tool reference and preserves the native history',
    checkPrefixTool,
    20_000,
  ],
  ['exact prewriter replay reads workspace ownership once before rechecking Host Work', checkExactReplay, 20_000],
  [
    'cooperative prewriter reports persist without creating a Host work or preparation authority',
    checkCooperativeReport,
  ],
  ['readonly replacement preserves an already reported peer in the same native wave', checkReportedPeer, 20_000],
  [
    'native research normalization reserves only the observed plan and survives a closed-ledger reopen',
    checkResearchReservation,
    20_000,
  ],
] as const;

for (const [title, run, timeout] of reportChecks) test(title, run, timeout);

describe('Mastra configured-wave ledger projections', () => {
  const projectionChecks = [
    [
      'replays an exact sync without version change and refuses incomplete advance without rewriting the row',
      checkExactSync,
      5000,
    ],
    [
      'advances once after both configured readonly validators and retrieves exact completed-history retries',
      checkCompletedRetries,
      5000,
    ],
  ] as const;

  for (const [title, run, timeout] of projectionChecks) test(title, run, timeout);

  test.each([
    ['success', 'complete'],
    ['failed', 'blocked'],
    ['canceled', 'blocked'],
    ['unknown', 'blocked'],
  ] as const)(
    'projects terminal %s status for its own work ID and leaves persisted history stable',
    checkTerminalReplay,
    5000,
  );
});

function checkPrincipalRace() {
  return runPrincipalRace((seed, retry) => {
    const original = seed.approval?.binding;
    const renewed = retry.approval?.binding;
    expect(original?.stage_id).toBe(seed.stageId);
    expect(renewed?.stage_id).toBe(retry.stageId);
    expect(renewed?.operation_hash).not.toBe(original?.operation_hash);
    expect(renewed?.approval_id).not.toBe(original?.approval_id);
  });
}
