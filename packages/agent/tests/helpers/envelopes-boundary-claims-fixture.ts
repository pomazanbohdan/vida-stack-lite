import { expectReturned } from './expect-rejection.ts';
import {
  expectLedgerResult,
  loadFreshEnvelopes,
  assertLedgerRejection,
  assertLedgerAccepted,
  coordinationLedgerFixture,
} from './envelopes-boundary-fixture.ts';

export function claimsFixture() {
  const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
  const ledger = coordinationLedgerFixture();
  const ledgerBefore = structuredClone(ledger);
  const owner = ledger.tickets[0]!;
  const claim = ledger.claims[0]!;

  const earlierQueued = {
    ...owner,
    ticket_id: 'ticket-waiting',
    work_id: 'work-waiting',
    thread_id: 'thread-waiting',
    sequence: 1,
    status: 'queued' as const,
    claim_ids: [],
    expires_at: null,
    active_resources: [],
    blocked_resources: [...owner.exclusive_resources],
  };

  const activeAfterWaiter = { ...owner, sequence: 2 };

  const contender = {
    ...earlierQueued,
    ticket_id: 'ticket-contender',
    work_id: 'work-contender',
    thread_id: 'thread-contender',
    sequence: 2,
  };

  const notice = {
    schema: 'ConflictNotice/v1',
    notice_id: 'notice-1',
    generation: 1,
    contender_ticket_id: contender.ticket_id,
    contender_work_id: contender.work_id,
    owner_ticket_id: owner.ticket_id,
    owner_work_id: owner.work_id,
    owner_thread_id: owner.thread_id,
    resources: [...owner.exclusive_resources],
    status: 'resolved',
    acknowledgements: [{ actor: 'operator-1', at: '2026-09-18T00:00:01.000Z' }],
    created_at: '2026-09-18T00:00:00.000Z',
  };

  const disposition = {
    schema: 'ConflictDisposition/v1',
    disposition_id: 'disposition-1',
    subject_kind: 'notice',
    subject_id: notice.notice_id,
    kind: 'serialize',
    decided_by: 'operator-1',
    decision_pointer: 'decision:serialize',
    created_at: '2026-09-18T00:00:02.000Z',
  };

  const historicalLedger = {
    ...ledger,
    tickets: [owner, contender],
    notices: [notice],
    dispositions: [disposition],
    next_sequence: 3,
  };

  const historicalResult = expectReturned(() => validateCoordinationLedgerV1(historicalLedger));
  expectLedgerResult(historicalResult, true);

  const openNoticeLedger = {
    ...historicalLedger,
    notices: [{ ...notice, status: 'open', acknowledgements: [] }],
    dispositions: [],
  };

  assertLedgerAccepted(
    expectReturned(() => validateCoordinationLedgerV1(openNoticeLedger)),
    openNoticeLedger,
  );

  const partialOwnership = {
    ...ledger,
    tickets: [{ ...owner, exclusive_resources: [...owner.exclusive_resources, 'resource:unowned'] }],
  };

  assertLedgerAccepted(
    expectReturned(() => validateCoordinationLedgerV1(partialOwnership)),
    partialOwnership,
  );

  const acknowledgedResult = expectReturned(() =>
    validateCoordinationLedgerV1({ ...historicalLedger, notices: [{ ...notice, status: 'acknowledged' }] }),
  );

  expectLedgerResult(acknowledgedResult, true);

  const expandedNotice = {
    ...notice,
    resources: [...notice.resources, 'file:docs/guide.md'],
    acknowledgements: [...notice.acknowledgements, { actor: 'operator-2', at: '2026-09-18T00:00:02.000Z' }],
  };

  const multiNotice = {
    ...historicalLedger,
    notices: [expandedNotice, { ...expandedNotice, notice_id: 'notice-2' }],
    dispositions: [disposition, { ...disposition, disposition_id: 'disposition-2', subject_id: 'notice-2' }],
  };

  assertLedgerAccepted(
    expectReturned(() => validateCoordinationLedgerV1(multiNotice)),
    multiNotice,
  );
  const collidingClaim = { ...claim, claim_id: notice.notice_id };

  const noticeWithClaimCollision = {
    ...historicalLedger,
    tickets: [{ ...owner, claim_ids: [collidingClaim.claim_id] }, contender],
    claims: [collidingClaim],
    dispositions: [
      { ...disposition, subject_kind: 'claim', subject_id: collidingClaim.claim_id, kind: 'recover_expired' },
    ],
  };

  assertLedgerRejection(
    expectReturned(() => validateCoordinationLedgerV1(noticeWithClaimCollision)),
    'NOTICE_DISPOSITION_MISSING',
    '$.notices.0',
  );
  const queuedOwner = { ...ledger, tickets: [{ ...owner, status: 'queued' }] };
  assertLedgerAccepted(
    expectReturned(() => validateCoordinationLedgerV1(queuedOwner)),
    queuedOwner,
  );

  return {
    validateCoordinationLedgerV1,
    ledger,
    ledgerBefore,
    owner,
    claim,
    earlierQueued,
    activeAfterWaiter,
    notice,
    disposition,
    historicalLedger,
    multiNotice,
  };
}
