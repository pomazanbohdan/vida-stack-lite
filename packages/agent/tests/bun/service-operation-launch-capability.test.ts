import { describe, test } from 'bun:test';
import {
  operationKeys,
  staleConnection,
  wrongWorkspace,
  requestDefects,
  missingCapability,
  openTransaction,
  ownerClose,
  physicalIdentity,
  issuedDigest,
  reusedPid,
  exactReservation,
  consumedReservation,
  capabilityMismatch,
} from '../helpers/launch-case-identity.ts';
import {
  interrupted,
  ambiguous,
  claimIdentity,
  mismatch,
  unresolved,
  invalidReceipt,
  lease,
  reconcile,
  unknownOwner,
  reserveAgain,
} from '../helpers/launch-case-reservation.ts';
import {
  nonLive,
  prepareTable,
  initialize,
  contractInput,
  digestInput,
  ownerToken,
  pidLimits,
  reconciliation,
  rollback,
  invalidProjection,
} from '../helpers/launch-case-custody.ts';
import {
  schemaDrift,
  differentCapability,
  exhaustion,
  foreignWorkspace,
  failedReservation,
  triggerRollback,
  legacy,
  receiptFailure,
  unknownCleanup,
} from '../helpers/launch-case-reconciliation.ts';

test('operation keys reject malformed prefixes, suffixes and lengths without inserting custody', operationKeys);

for (const closedThrough of ['service', 'admission'] as const) {
  test(`connections closed through ${closedThrough} reject stale service ownership before SQL`, () =>
    staleConnection(closedThrough));
}

const identityChecks = [
  ['a bound service database rejects another workspace before reserving a row', wrongWorkspace],
  ['stored request, revision, token and evidence defects fail before exposing a custody row', requestDefects],
  ['a launching row without a capability remains readable but cannot be claimed', missingCapability],
  ['reservation rejects a caller transaction without ending it or inserting custody', openTransaction],
  ['owner close rolls back a suppressed CAS and succeeds only after its trigger is removed', ownerClose],
] as const;

for (const [title, runCase] of identityChecks) test(title, runCase);

describe('private service launch capability', () => {
  const capabilityChecks = [
    [
      'identical fixture configuration keeps physical workspace identities and database state separate',
      physicalIdentity,
    ],
    ['only the issued capability matches its stored digest', issuedDigest],
    ['reused PID and exact journal identity do not authorize a different child', reusedPid],
    ['exact reservation accepts its child capability before the claim CAS', exactReservation],
    ['claimed or replayed reservations no longer match the launch capability', consumedReservation],
    [
      'SQLite custody rejects missing and wrong capability despite a reused PID, then consumes the exact capability once',
      capabilityMismatch,
    ],
  ] as const;

  for (const [title, runCase] of capabilityChecks) test(title, runCase);
});

for (const receipt of [
  {
    fixture: 'prepared-beforeimage',
    name: 'is revoked only by the exact prepared beforeimage',
    phase: 'prepared' as const,
    evidenceDigest: 'c'.repeat(64),
  },
  {
    fixture: 'terminal-receipt',
    name: 'accepts a terminal receipt with distinct evidence',
    phase: 'terminal' as const,
    evidenceDigest: 'd'.repeat(64),
  },
]) {
  test(`interrupted launching ${receipt.name}`, () => interrupted(receipt));
}

const launchChecks = [
  ['ambiguous interrupted launching remains same-operation UNKNOWN with its capability revoked', ambiguous],
  [
    'claim requires a present row and the exact owner, operation, request, PID, and valid child capability',
    claimIdentity,
  ],
  ['a mismatched prepared digest preserves the same operation as UNKNOWN and revokes its child capability', mismatch],
  ['an unresolved receipt keeps its diagnostic and persists UNKNOWN custody', unresolved],
  ['an invalid prepared receipt digest keeps its diagnostic and persists exact UNKNOWN custody', invalidReceipt],
  ['an active child paired lease denies exclusive reconciliation without changing its row', lease],
  ['closed in-flight child reconciles only through its exact same-operation receipt', reconcile],
  ['launch reservation cannot replace UNKNOWN, terminal, or already launching custody', unknownOwner],
  ['an exact prepared image can be reserved again with a fresh revision and capability', reserveAgain],
] as const;

for (const [title, runCase] of launchChecks) test(title, runCase);

const schemaChecks = [
  ['closing a non-live handle is rejected before reading its custody', nonLive],
  ['custody fixture prepares a real SQLite table independently of the mutable initializer', prepareTable],
  ['initializer creates the exact empty custody schema in a fresh SQLite database', initialize],
] as const;

for (const [title, runCase] of schemaChecks) test(title, runCase);

for (const contract of ['schema', 'occupied', 'transaction'] as const) {
  test(`initializer rejects ${contract} input without changing the existing SQLite state`, () =>
    contractInput(contract));
}

for (const role of ['request', 'prepared evidence'] as const) {
  test(`reservation rejects malformed ${role} digests before any custody write`, () => digestInput(role));
}

const custodyChecks = [
  ['persisted owner tokens must match their exact phase before a row can be read', ownerToken],
  ['record and claim reject invalid PID boundaries without changing the exact reservation', pidLimits],
  ['reconciliation requires both the exact owner kind and request before invoking its verifier', reconciliation],
] as const;

for (const [title, runCase] of custodyChecks) test(title, runCase);

for (const fault of [
  {
    name: 'missing reservation',
    stage: 'reserve',
    event: 'INSERT',
    action: 'DELETE FROM agent_host_service_operation_custody',
    message: 'one-shot launch reservation disappeared',
  },
  {
    name: 'changed capability',
    stage: 'reserve',
    event: 'INSERT',
    action: "UPDATE agent_host_service_operation_custody SET owner_token='" + 'd'.repeat(64) + "'",
    message: 'child launch capability reservation differs',
  },
  {
    name: 'missing recorded row',
    stage: 'record',
    projection: 'missing',
    message: 'spawned worker reservation changed',
  },
  {
    name: 'changed recorded PID',
    stage: 'record',
    projection: 'different-pid',
    message: 'spawned worker reservation changed',
  },
] as const) {
  test(`custody rolls back ${fault.name} observed after its real SQLite write`, () => rollback(fault));
}

for (const field of ['workspace_id', 'operation_id'] as const) {
  test(`read rejects a native query projection with a substituted ${field}`, () => invalidProjection(field));
}

const reconciliationChecks = [
  ['PID recording rejects a schema changed after admission and succeeds after exact schema restoration', schemaDrift],
  [
    'PID recording rejects a different capability at the current revision without changing the reservation',
    differentCapability,
  ],
  ['PID recording reports revision exhaustion and preserves the persisted reservation', exhaustion],
  [
    'reconciliation rejects a foreign workspace binding before receipt verification or custody changes',
    foreignWorkspace,
  ],
  ['reservation retains the original failure and rollback failure without committing its row', failedReservation],
] as const;

for (const [title, runCase] of reconciliationChecks) test(title, runCase);

test.each([
  { phase: 'prepared', effect: 'delete', error: 'reconciled owner row disappeared' },
  { phase: 'prepared', effect: 'change', error: 'reconciled owner row differs from the expected image' },
  {
    phase: 'unknown',
    effect: 'delete',
    error: 'reconciliation receipt failed and UNKNOWN custody cleanup is unresolved',
  },
])('reconciliation rolls back the $phase CAS when an AFTER UPDATE trigger applies $effect', triggerRollback);

const cleanupChecks = [
  ['legacy reserve and direct claim reject before launch and preserve the operation journal', legacy],
  ['receipt failure presence is preserved when gate replacement blocks UNKNOWN custody cleanup', receiptFailure],
  ['UNKNOWN cleanup reports a trigger-blocked CAS and retains the launching row', unknownCleanup],
] as const;

for (const [title, runCase] of cleanupChecks) test(title, runCase);
