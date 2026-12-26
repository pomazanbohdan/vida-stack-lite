import { test } from 'bun:test';
import { withLocalWorkItemFixtureCase } from './helpers/local-work-item-fixture.js';
import * as reservation from './helpers/local-work-item-recovery-reservation.ts';
import * as publication from './helpers/local-work-item-recovery-publication.ts';
import * as history from './helpers/local-work-item-recovery-history.ts';
import * as mutation from './helpers/local-work-item-recovery-mutation.ts';
import * as custody from './helpers/local-work-item-recovery-custody.ts';
import * as retry from './helpers/local-work-item-recovery-retry.ts';

const traced15 = { timeout_ms: 15_000, instrument: true };
const traced30 = { timeout_ms: 30_000, instrument: true };
const traced45 = { timeout_ms: 45_000, instrument: true };

for (const [title, run, options] of [
  ['native refuses two creation journals that claim the same WorkItem', reservation.conflictingJournals, traced45],
  ['native refuses stale configuration before WorkItem reservation and replay', reservation.staleConfig, traced30],
  ['native recovers create interrupted before counter reservation', reservation.beforeReservation, traced30],
  [
    'native reserved create refuses a number occupied by a different record before advancing the counter',
    reservation.occupiedNumber,
    { timeout_ms: 30_000 },
  ],
  [
    'native reserved recovery preserves history when an earlier completed record is missing',
    reservation.missingHistory,
    { timeout_ms: 45_000 },
  ],
  [
    'native reserved create requires the earlier record creation journal',
    reservation.missingCreationJournal,
    { timeout_ms: 45_000 },
  ],
  ['native recovers create interrupted after counter reservation', publication.afterReservation, traced30],
  ['native recovers create interrupted after record publication', publication.afterRecord, traced30],
  ['native recovers create interrupted after derived index publication', publication.afterIndex, traced30],
  [
    'native keeps WorkItem publication pending when the record changes during index repair',
    publication.recordDrift,
    { timeout_ms: 30_000 },
  ],
  [
    'native verifies the derived index before and after completing a WorkItem journal',
    publication.verifyIndex,
    traced30,
  ],
  ['native preserves the index when a completed peer record is missing during retry', history.missingPeer, traced45],
  [
    'native retains a pending journal when a completed peer disappears before index publication',
    history.disappearingPeer,
    traced45,
  ],
  ['native refuses policy and owner drift during recovery', history.policyDrift, traced30],
  [
    'native retries completed operations after later mutations without reverting history',
    history.completedRetry,
    traced45,
  ],
  ['native fences WorkItem drift during history index repair', history.historyDrift, traced45],
  ['native fences a relocated WorkItem journal before writes', history.relocatedJournal, traced45],
  ['native refuses inconsistent WorkItem journal status and phase', mutation.inconsistentPhase, traced30],
  ['native refuses to republish a completed WorkItem mutation', mutation.republish, traced30],
  ['native refuses a rehashed mutation that changes unrelated record fields', mutation.rehashedMutation, traced30],
  ['native fences WorkItem drift during mutation planning', mutation.planningDrift, traced30],
  ['native refuses to reserve a rewound counter for completed creates', mutation.rewoundCounter, traced30],
  ['native refuses a changed reserved WorkItem postimage before writing', mutation.changedPostimage, traced30],
  ['native resumes first create after owner and counter initialization interruptions', custody.initialize, traced30],
  ['native refuses store initialization without exact custody', custody.exactCustody, traced30],
  ['native verifies the newly persisted journal before reserving another number', custody.persistedJournal, traced30],
  ['native refuses counter byte drift after persisting a new journal', custody.counterDrift, traced30],
  ['native transitions reordered and whitespace journal preimages', custody.reorderedJournal, traced15],
  ['native refuses journal byte drift at CAS without overwrite', retry.casDrift, traced15],
  ['native fences pending and ambiguous publication without replay', retry.ambiguousPublication, traced30],
  ['native retains post-effect lock-release uncertainty', retry.lockRelease, traced30],
  ['native retry digest ignores live capabilities and unrelated mappings', retry.retryDigest, traced30],
] as const) {
  test(title, () => withLocalWorkItemFixtureCase(run, options), options.timeout_ms);
}
