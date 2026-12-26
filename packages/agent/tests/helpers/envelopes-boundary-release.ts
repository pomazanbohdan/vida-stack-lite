import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { expectReturned } from './expect-rejection.ts';
import { expectLedgerResult, assertLedgerRejection, rejection, checkRejections } from './envelopes-boundary-fixture.ts';
import { releaseFixture } from './envelopes-boundary-release-fixture.ts';

export const releaseCases = {
  async 'coordination release history binds contour assurance, batch state, rebind, and retirement'() {
    const {
      validateCoordinationLedgerV1,
      canonicalJsonDigest,
      owner,
      ownerClaim,
      resource,
      oldTicket,
      oldClaim,
      contourIdentity,
      contour,
      assurance,
      release,
      rebind,
      retirement,
      ready,
      otherContour,
      accepted,
      feedback,
      rejected,
      releaseHistoryBefore,
      readyBatch,
      acceptedBatch,
      withContourMembers,
      mixedGeneration,
    } = await releaseFixture();

    for (const ledger of [ready, accepted, feedback, rejected]) {
      const result = expectReturned(() => validateCoordinationLedgerV1(ledger));
      expectLedgerResult(result, true);
    }

    assert.deepEqual([ready, accepted, feedback, rejected], releaseHistoryBefore);
    const { claimed_resources: _claimedResources, ...historicalRebind } = rebind;

    const historicalRebindResult = expectReturned(() =>
      validateCoordinationLedgerV1({ ...ready, rebinds: [historicalRebind] }),
    );

    expectLedgerResult(historicalRebindResult, true);

    const releasedResult = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...accepted,
        tickets: accepted.tickets.map((ticket) =>
          ticket.ticket_id === owner.ticket_id ? { ...ticket, claim_ids: [] } : ticket,
        ),
        claims: [oldClaim],
      }),
    );

    expectLedgerResult(releasedResult, true);
    const recoveredClaim = { ...oldClaim, status: 'recovered' };

    const recoveryDisposition = {
      schema: 'ConflictDisposition/v1',
      disposition_id: 'recovery-1',
      subject_kind: 'claim',
      subject_id: oldClaim.claim_id,
      kind: 'recover_expired',
      decided_by: 'operator-1',
      decision_pointer: 'decision:recovery',
      created_at: '2026-09-18T00:00:03.000Z',
    };

    const recoveredResult = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...ready,
        claims: [ownerClaim, recoveredClaim],
        dispositions: [recoveryDisposition],
      }),
    );

    expectLedgerResult(recoveredResult, true);

    const repeatedNotice = {
      schema: 'ConflictNotice/v1',
      notice_id: 'notice-budget',
      generation: 1,
      contender_ticket_id: owner.ticket_id,
      contender_work_id: owner.work_id,
      owner_ticket_id: owner.ticket_id,
      owner_work_id: owner.work_id,
      owner_thread_id: owner.thread_id,
      resources: [resource],
      status: 'open',
      acknowledgements: [],
      created_at: '2026-09-18T00:00:00.000Z',
    };

    const allRecordFields = {
      ...ready,
      dispositions: [recoveryDisposition],
      notices: Array.from({ length: 4085 }, () => repeatedNotice),
    };

    assert.deepEqual(
      [
        allRecordFields.tickets.length,
        allRecordFields.claims.length,
        allRecordFields.notices.length,
        allRecordFields.dispositions.length,
        allRecordFields.contours.length,
        allRecordFields.batches.length,
        allRecordFields.rebinds.length,
        allRecordFields.operations.length,
        allRecordFields.retirements.length,
      ],
      [3, 2, 4085, 1, 1, 1, 1, 2, 1],
    );
    assert.equal(3 + 2 + 4085 + 1 + 1 + 1 + 1 + 2 + 1, 4097);
    const recordOverflow = expectReturned(() => validateCoordinationLedgerV1(allRecordFields));
    assertLedgerRejection(recordOverflow, 'AGGREGATE_RECORD_LIMIT', '$');
    assert.equal(recordOverflow.issues[0]!.message, 'coordination ledger aggregate record limit exceeded');

    const clockFailure = new Error('injected current-time observation failure');
    let observedFailure: unknown;

    try {
      validateCoordinationLedgerV1(ready, {
        get currentTimeMs(): number {
          throw clockFailure;
        },
      });
    } catch (error) {
      observedFailure = error;
    }

    expect(observedFailure).toBe(clockFailure);

    const withBatch = <T extends object>(change: T) => ({ ...ready, batches: [{ ...readyBatch, ...change }] });
    const withRebind = <T extends object>(change: T) => ({ ...ready, rebinds: [{ ...rebind, ...change }] });
    const withRetirement = <T extends object>(change: T) => ({ ...ready, retirements: [{ ...retirement, ...change }] });

    checkRejections(validateCoordinationLedgerV1, [
      rejection(mixedGeneration, 'CONTOUR_TICKET_BINDING_INVALID', '$.contours.0'),
      rejection(
        withContourMembers(accepted, [accepted.tickets[0]!, oldTicket]),
        'ACCEPTED_BATCH_NOT_RELEASED',
        '$.batches.0',
      ),
      rejection(
        withContourMembers(feedback, [feedback.tickets[0]!, oldTicket]),
        'RETURNED_BATCH_NOT_QUEUED',
        '$.batches.0',
      ),
      rejection(
        {
          ...accepted,
          tickets: accepted.tickets.map((ticket) =>
            ticket.ticket_id === owner.ticket_id ? { ...ticket, status: 'queued' } : ticket,
          ),
        },
        'ACCEPTED_BATCH_NOT_RELEASED',
        '$.batches.0',
      ),
      rejection(
        {
          ...ready,
          contours: [
            {
              ...contourIdentity,
              ticket_ids: [owner.ticket_id, 'ticket-missing'],
              contour_digest: expectReturned(() =>
                canonicalJsonDigest({ ...contourIdentity, ticket_ids: [owner.ticket_id, 'ticket-missing'] }),
              ),
            },
          ],
        },
        'CONTOUR_TICKET_MISSING',
        '$.contours.0',
      ),
      rejection(
        { ...ready, operations: [{ ...release, resources: ['file:../private.json'] }, assurance] },
        'RESOURCE_PATH_UNSAFE',
        '$.operations.0.resources.0',
      ),
      rejection(
        withRebind({ retired_claim_ids: [oldClaim.claim_id, ownerClaim.claim_id] }),
        'REBIND_REFERENCE_INVALID',
        '$.rebinds.0',
      ),
      rejection(
        withRebind({ from_ledger_revision: 3, to_ledger_revision: 4 }),
        'REBIND_REFERENCE_INVALID',
        '$.rebinds.0',
      ),
      rejection(
        { ...ready, dispositions: [{ ...recoveryDisposition, subject_id: 'missing-claim' }] },
        'DISPOSITION_SUBJECT_MISSING',
        '$.dispositions.0',
      ),
      rejection(
        {
          ...ready,
          batches: [
            {
              ...readyBatch,
              operations: [...readyBatch.operations, { ...readyBatch.operations[0]!, destination: 'release/other' }],
            },
          ],
        },
        'BATCH_OPERATION_ORDER_DUPLICATE',
        '$.batches.0.operations',
      ),
      rejection(
        withBatch({ operations: [{ ...readyBatch.operations[0]!, source: '../private.ts' }] }),
        'BATCH_SOURCE_PATH_UNSAFE',
        '$.batches.0.operations.0.source',
      ),
      rejection(
        withBatch({ do_not_deploy: ['../private.json'] }),
        'BATCH_EXCLUDED_PATH_UNSAFE',
        '$.batches.0.do_not_deploy.0',
      ),
      rejection(
        {
          ...ready,
          batches: [
            {
              ...readyBatch,
              post_deployment_checks: [...readyBatch.post_deployment_checks, readyBatch.post_deployment_checks[0]!],
            },
          ],
        },
        'POST_DEPLOYMENT_CHECK_DUPLICATE',
        '$.batches.0.post_deployment_checks',
      ),
      rejection(
        { ...ready, contours: [{ ...contour, contour_digest: 'c'.repeat(64) }] },
        'CONTOUR_DIGEST_INVALID',
        '$.contours.0.contour_digest',
      ),
      rejection(
        {
          ...ready,
          contours: [
            {
              ...contourIdentity,
              work_ids: ['work-other'],
              contour_digest: expectReturned(() =>
                canonicalJsonDigest({ ...contourIdentity, work_ids: ['work-other'] }),
              ),
            },
          ],
        },
        'CONTOUR_TICKET_BINDING_INVALID',
        '$.contours.0',
      ),
      rejection(
        {
          ...ready,
          contours: [
            {
              ...contourIdentity,
              ticket_ids: ['ticket-missing'],
              contour_digest: expectReturned(() =>
                canonicalJsonDigest({ ...contourIdentity, ticket_ids: ['ticket-missing'] }),
              ),
            },
          ],
        },
        'CONTOUR_TICKET_MISSING',
        '$.contours.0',
      ),
      rejection(
        { ...ready, operations: [release, { ...assurance, contour_digest: 'c'.repeat(64) }] },
        'ASSURANCE_CONTOUR_BINDING_INVALID',
        '$.operations.1',
      ),
      rejection(
        { ...ready, operations: [release, { ...assurance, contour_id: 'contour-missing' }] },
        'ASSURANCE_CONTOUR_BINDING_INVALID',
        '$.operations.1',
      ),
      rejection(
        { ...ready, operations: [{ ...release, to_ledger_revision: 3 }, assurance] },
        'OPERATION_REVISION_INVALID',
        '$.operations.0',
      ),
      rejection(
        { ...ready, operations: [{ ...release, from_ledger_revision: 3, to_ledger_revision: 4 }, assurance] },
        'OPERATION_REVISION_INVALID',
        '$.operations.0',
      ),
      rejection(
        { ...ready, operations: [{ ...release, ticket_id: 'ticket-missing' }, assurance] },
        'RELEASE_TICKET_MISSING',
        '$.operations.0.ticket_id',
      ),
      rejection(
        { ...ready, operations: [{ ...release, work_id: 'work-foreign' }, assurance] },
        'RELEASE_TICKET_BINDING_INVALID',
        '$.operations.0',
      ),
      rejection(
        { ...ready, operations: [{ ...release, thread_id: 'thread-foreign' }, assurance] },
        'RELEASE_TICKET_BINDING_INVALID',
        '$.operations.0',
      ),
      rejection(
        { ...ready, operations: [{ ...release, source_revision: 'source-foreign' }, assurance] },
        'RELEASE_TICKET_BINDING_INVALID',
        '$.operations.0',
      ),
      rejection(
        { ...ready, operations: [{ ...release, resources: [] }, assurance] },
        'RELEASE_RESOURCE_EMPTY',
        '$.operations.0.resources',
      ),
      rejection(withBatch({ generation: 2 }), 'BATCH_CONTOUR_BINDING_INVALID', '$.batches.0'),
      rejection(withBatch({ work_ids: ['work-other'] }), 'BATCH_CONTOUR_BINDING_INVALID', '$.batches.0'),
      rejection(withBatch({ contour_id: 'contour-missing' }), 'BATCH_CONTOUR_BINDING_INVALID', '$.batches.0'),
      rejection({ ...ready, operations: [release] }, 'BATCH_ASSURANCE_MISSING', '$.batches.0'),
      rejection(
        {
          ...ready,
          contours: [contour, otherContour],
          operations: [
            release,
            { ...assurance, contour_id: otherContour.contour_id, contour_digest: otherContour.contour_digest },
          ],
        },
        'BATCH_ASSURANCE_MISSING',
        '$.batches.0',
      ),
      rejection(
        withBatch({ status: 'accepted', decision_pointer: 'decision:accepted' }),
        'ACCEPTED_BATCH_NOT_RELEASED',
        '$.batches.0',
      ),
      rejection(
        {
          ...accepted,
          batches: [{ ...acceptedBatch, status: 'feedback', decision_pointer: 'decision:feedback' }],
        },
        'RETURNED_BATCH_NOT_QUEUED',
        '$.batches.0',
      ),
      rejection(withRebind({ claimed_resources: ['file:src/other.ts'] }), 'REBIND_REFERENCE_INVALID', '$.rebinds.0'),
      rejection(withRetirement({ to_revision: 3 }), 'RETIREMENT_REVISION_INVALID', '$.retirements.0'),
      rejection(
        withRetirement({ from_ledger_revision: 1, to_ledger_revision: 3 }),
        'RETIREMENT_REVISION_INVALID',
        '$.retirements.0',
      ),
      rejection(
        withRetirement({ from_ledger_revision: 2, to_ledger_revision: 4 }),
        'RETIREMENT_REVISION_INVALID',
        '$.retirements.0',
      ),
      rejection(withRebind({ retired_claim_ids: ['claim-missing'] }), 'REBIND_REFERENCE_INVALID', '$.rebinds.0'),
      rejection(withRebind({ retired_claim_ids: [ownerClaim.claim_id] }), 'REBIND_REFERENCE_INVALID', '$.rebinds.0'),
      rejection(withRebind({ ticket_id: 'ticket-missing' }), 'REBIND_TICKET_MISSING', '$.rebinds.0'),
      rejection(withRebind({ to_ledger_revision: 2 }), 'REBIND_REFERENCE_INVALID', '$.rebinds.0'),
      rejection(
        withRebind({ resources: ['file:../private.json'], claimed_resources: ['file:../private.json'] }),
        'RESOURCE_PATH_UNSAFE',
        '$.rebinds.0.resources.0',
      ),
      rejection(withRetirement({ ticket_id: 'ticket-missing' }), 'RETIREMENT_TICKET_MISSING', '$.retirements.0'),
      rejection(
        withRetirement({ superseding_ticket_id: 'ticket-missing' }),
        'RETIREMENT_TICKET_MISSING',
        '$.retirements.0',
      ),
      rejection(
        withRetirement({ from_ledger_revision: 3, to_ledger_revision: 4 }),
        'RETIREMENT_REVISION_INVALID',
        '$.retirements.0',
      ),
      rejection(
        withRetirement({ resources: ['file:../private.json'] }),
        'RESOURCE_PATH_UNSAFE',
        '$.retirements.0.resources.0',
      ),
    ]);
  },
};
