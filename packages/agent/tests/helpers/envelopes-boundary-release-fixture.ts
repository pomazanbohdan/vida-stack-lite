import { expect } from 'bun:test';
import { expectReturned } from './expect-rejection.ts';
import { loadFreshEnvelopes, assertLedgerAccepted, coordinationLedgerFixture } from './envelopes-boundary-fixture.ts';

export async function releaseFixture() {
  const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
  const { canonicalJsonDigest } = await import('../../src/contracts/public-ingress.js');
  const base = coordinationLedgerFixture();
  const owner = base.tickets[0]!;
  const ownerClaim = base.claims[0]!;
  const resource = owner.exclusive_resources[0]!;

  const oldTicket = {
    ...owner,
    ticket_id: 'ticket-old',
    work_id: 'work-old',
    thread_id: 'thread-old',
    sequence: 2,
    exclusive_resources: [],
    status: 'read_only' as const,
    claim_ids: ['claim-old'],
    expires_at: null,
    active_resources: [],
    blocked_resources: [],
  };

  const supersedingTicket = {
    ...owner,
    ticket_id: 'ticket-next',
    work_id: 'work-next',
    thread_id: 'thread-next',
    source_revision: 'source-2',
    sequence: 3,
    status: 'queued' as const,
    claim_ids: [],
    expires_at: null,
    active_resources: [],
    blocked_resources: [resource],
  };

  const oldClaim = {
    ...ownerClaim,
    claim_id: 'claim-old',
    ticket_id: oldTicket.ticket_id,
    work_id: oldTicket.work_id,
    thread_id: oldTicket.thread_id,
    status: 'released' as const,
    resources: [],
  };

  const contourIdentity = {
    schema: 'ReleaseContour/v1',
    contour_id: 'contour-1',
    generation: owner.generation,
    work_ids: [owner.work_id],
    ticket_ids: [owner.ticket_id],
    frozen: true,
    created_at: '2026-09-18T00:00:00.000Z',
  };

  const contourDigest = expectReturned(() => canonicalJsonDigest(contourIdentity));
  expect(contourDigest).toBeTypeOf('string');
  expect(contourDigest).toMatch(/^[a-f0-9]{64}$/);
  const contour = { ...contourIdentity, contour_digest: contourDigest };

  const assurance = {
    schema: 'CoordinationOperation/v1',
    operation_id: 'operation-assurance-1',
    kind: 'contour_assurance',
    contour_id: contour.contour_id,
    contour_digest: contour.contour_digest,
    integration_work_id: 'work-integration',
    test_receipts: ['test-receipt-1'],
    review_receipt_ids: ['review-1', 'review-2', 'review-3'],
    reverse_receipt_ids: ['reverse-1', 'reverse-2', 'reverse-3'],
    from_ledger_revision: 2,
    to_ledger_revision: 3,
    created_at: '2026-09-18T00:00:03.000Z',
  };

  const release = {
    schema: 'CoordinationOperation/v1',
    operation_id: 'operation-release-1',
    kind: 'release',
    ticket_id: owner.ticket_id,
    work_id: owner.work_id,
    thread_id: owner.thread_id,
    source_revision: owner.source_revision,
    resources: [resource],
    from_ledger_revision: 1,
    to_ledger_revision: 2,
    decided_by: 'operator-1',
    decision_pointer: 'decision:release',
    created_at: '2026-09-18T00:00:02.000Z',
  };

  const rebind = {
    schema: 'CoordinationScopeRebind/v1',
    rebind_id: 'rebind-1',
    work_id: supersedingTicket.work_id,
    previous_ticket_id: oldTicket.ticket_id,
    previous_source_revision: 'source-1',
    ticket_id: supersedingTicket.ticket_id,
    thread_id: supersedingTicket.thread_id,
    source_revision: supersedingTicket.source_revision,
    resources: [resource],
    claimed_resources: [resource],
    retired_claim_ids: [oldClaim.claim_id],
    reason: 'source changed',
    decided_by: 'operator-1',
    decision_pointer: 'decision:rebind',
    from_ledger_revision: 2,
    to_ledger_revision: 3,
    created_at: '2026-09-18T00:00:03.000Z',
  };

  const retirement = {
    schema: 'CoordinationTicketRetirement/v1',
    retirement_id: 'retirement-1',
    work_id: oldTicket.work_id,
    thread_id: oldTicket.thread_id,
    ticket_id: oldTicket.ticket_id,
    generation: oldTicket.generation,
    source_revision: 'source-2',
    ticket_source_revision: oldTicket.source_revision,
    superseding_ticket_id: supersedingTicket.ticket_id,
    superseding_source_revision: supersedingTicket.source_revision,
    from_status: 'queued',
    to_status: 'read_only',
    resources: [resource],
    reason: 'source changed',
    pointer: 'decision:retire',
    actor: 'operator-1',
    from_revision: 1,
    to_revision: 2,
    from_ledger_revision: 2,
    to_ledger_revision: 3,
    timestamp: '2026-09-18T00:00:03.000Z',
  };

  const makeLedger = (status: 'ready_for_user_testing' | 'accepted' | 'feedback' | 'rejected') => {
    const released = status === 'accepted';
    const returned = status === 'feedback' || status === 'rejected';

    const ticket = {
      ...owner,
      status: released ? ('released' as const) : returned ? ('queued' as const) : ('active' as const),
      expires_at: released || returned ? null : owner.expires_at,
      active_resources: released || returned ? [] : [...owner.active_resources],
      blocked_resources: returned ? [resource] : [],
    };

    const claim = released || returned ? { ...ownerClaim, status: 'released' as const } : ownerClaim;

    const batch = {
      schema: 'ReleaseBatch/v1',
      batch_id: 'batch-1',
      contour_id: contour.contour_id,
      generation: contour.generation,
      work_ids: [...contour.work_ids],
      operations: [
        { order: 1, source: 'packages/agent/src/index.ts', destination: 'release/agent', operation: 'copy' },
      ],
      do_not_deploy: ['private/credentials.json'],
      post_deployment_checks: [
        {
          id: 'check-1',
          step: 'Inspect the delivered agent version',
          expected: 'selected version',
          ac_refs: ['AC-1'],
        },
      ],
      status,
    };

    if (status !== 'ready_for_user_testing') Object.assign(batch, { decision_pointer: `decision:${status}` });

    Object.assign(batch, { created_at: '2026-09-18T00:00:04.000Z' });

    return {
      ...base,
      revision: 3,
      next_sequence: 4,
      tickets: [ticket, oldTicket, supersedingTicket],
      claims: [claim, oldClaim],
      contours: [contour],
      batches: [batch],
      rebinds: [rebind],
      operations: [release, assurance],
      retirements: [retirement],
    };
  };

  const ready = makeLedger('ready_for_user_testing');
  const otherContourIdentity = { ...contourIdentity, contour_id: 'contour-other' };

  const otherContour = {
    ...otherContourIdentity,
    contour_digest: expectReturned(() => canonicalJsonDigest(otherContourIdentity)),
  };

  const accepted = makeLedger('accepted');
  const feedback = makeLedger('feedback');
  const rejected = makeLedger('rejected');
  const releaseHistoryBefore = [ready, accepted, feedback, rejected].map((ledger) => structuredClone(ledger));
  const readyBatch = ready.batches[0]!;
  const acceptedBatch = accepted.batches[0]!;

  const withContourMembers = (input: typeof ready, members: readonly { ticket_id: string; work_id: string }[]) => {
    const identity = {
      ...contourIdentity,
      ticket_ids: members.map((ticket) => ticket.ticket_id),
      work_ids: members.map((ticket) => ticket.work_id),
    };

    const digest = expectReturned(() => canonicalJsonDigest(identity));

    return {
      ...input,
      contours: [{ ...identity, contour_digest: digest }],
      batches: [{ ...input.batches[0]!, work_ids: identity.work_ids }],
      operations: input.operations.map((operation) =>
        operation.kind === 'contour_assurance' ? { ...operation, contour_digest: digest } : operation,
      ),
    };
  };

  const multiEntry = {
    ...ready,
    batches: [
      {
        ...readyBatch,
        operations: [
          ...readyBatch.operations,
          { ...readyBatch.operations[0]!, order: 2, source: 'packages/agent/src/runtime-kernel.ts' },
        ],
        post_deployment_checks: [
          ...readyBatch.post_deployment_checks,
          { ...readyBatch.post_deployment_checks[0]!, id: 'check-2' },
        ],
      },
    ],
  };

  assertLedgerAccepted(
    expectReturned(() => validateCoordinationLedgerV1(multiEntry)),
    multiEntry,
  );

  const laterGenerationTicket = {
    ...supersedingTicket,
    ticket_id: 'ticket-generation-2',
    work_id: 'work-generation-2',
    generation: 2,
    sequence: 4,
    blocked_resources: [],
  };

  const mixedGeneration = withContourMembers(
    { ...ready, open_generation: 2, next_sequence: 5, tickets: [...ready.tickets, laterGenerationTicket] },
    [owner, laterGenerationTicket],
  );

  return {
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
  };
}
