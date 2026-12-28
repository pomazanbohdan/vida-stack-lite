import { expect } from 'bun:test';

import assert from 'node:assert/strict';
import { expectReturned } from './expect-rejection.ts';
import {
  expectLedgerResult,
  assertLedgerRejection,
  assertLedgerAccepted,
  rejection,
  checkRejections,
} from './envelopes-boundary-fixture.ts';
import { claimsFixture } from './envelopes-boundary-claims-fixture.ts';

export const claimsCases = {
  async 'coordination ledger semantics bind claim authority, projections, FIFO, and notice history'() {
    const {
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
    } = claimsFixture();

    const withTicket = <T extends object>(change: T) => ({ ...ledger, tickets: [{ ...owner, ...change }] });
    const withClaim = <T extends object>(change: T) => ({ ...ledger, claims: [{ ...claim, ...change }] });
    const withNotice = <T extends object>(change: T) => ({ ...historicalLedger, notices: [{ ...notice, ...change }] });

    checkRejections(validateCoordinationLedgerV1, [
      ...(['active', 'ready_for_handoff'] as const).map((status) => {
        const resources = [...owner.exclusive_resources, 'file:src/other.ts'];

        const earlier = {
          ...owner,
          ticket_id: 'ticket-earlier',
          work_id: 'work-earlier',
          thread_id: 'thread-earlier',
          sequence: 1,
          status,
          claim_ids: ['claim-earlier'],
          exclusive_resources: resources,
          active_resources: resources,
        };

        const earlierClaim = {
          ...claim,
          claim_id: 'claim-earlier',
          ticket_id: earlier.ticket_id,
          work_id: earlier.work_id,
          thread_id: earlier.thread_id,
          resources,
        };

        return {
          value: { ...ledger, tickets: [earlier, activeAfterWaiter], claims: [earlierClaim, claim], next_sequence: 3 },
          code: 'FIFO_VIOLATION',
          path: '$.tickets.1.active_resources',
        };
      }),
      rejection(
        {
          ...ledger,
          tickets: [
            earlierQueued,
            { ...activeAfterWaiter, exclusive_resources: ['file:SRC/TASK.TS'], active_resources: ['file:SRC/TASK.TS'] },
          ],
          claims: [{ ...claim, resources: ['file:SRC/TASK.TS'] }],
          next_sequence: 3,
        },
        'FIFO_VIOLATION',
        '$.tickets.1.active_resources',
      ),
      rejection(withTicket({ status: 'blocked' }), 'INACTIVE_TICKET_OWNS_RESOURCE', '$.tickets.0.active_resources'),
      rejection(
        {
          ...ledger,
          tickets: [
            {
              ...owner,
              status: 'released',
              active_resources: [],
              blocked_resources: [...owner.exclusive_resources],
              expires_at: null,
            },
          ],
          claims: [{ ...claim, status: 'released' }],
        },
        'CLOSED_TICKET_BLOCKED',
        '$.tickets.0.blocked_resources',
      ),
      rejection(
        {
          ...ledger,
          tickets: [
            {
              ...owner,
              status: 'ready_for_handoff',
              exclusive_resources: [...owner.exclusive_resources, 'file:src/other.ts'],
            },
          ],
        },
        'READY_OWNERSHIP_INCOMPLETE',
        '$.tickets.0',
      ),
      rejection(withClaim({ thread_id: 'foreign-thread' }), 'CLAIM_AUTHORITY_INVALID', '$.claims.0'),
      rejection(withClaim({ work_id: 'foreign-work' }), 'CLAIM_AUTHORITY_INVALID', '$.claims.0'),
      rejection(
        {
          ...ledger,
          tickets: [{ ...owner, active_resources: [], expires_at: null }],
          claims: [{ ...claim, generation: 2, status: 'released' }],
        },
        'CLAIM_AUTHORITY_INVALID',
        '$.claims.0',
      ),
      rejection(
        {
          ...ledger,
          open_generation: 2,
          tickets: [{ ...owner, generation: 2 }],
          claims: [{ ...claim, generation: 1 }],
        },
        'CLAIM_AUTHORITY_INVALID',
        '$.claims.0',
      ),
      rejection(withTicket({ claim_ids: [] }), 'CLAIM_AUTHORITY_INVALID', '$.claims.0'),
      rejection(
        withTicket({ active_resources: [] }),
        'ACTIVE_RESOURCE_PROJECTION_INVALID',
        '$.tickets.0.active_resources',
      ),
      rejection(
        {
          ...ledger,
          tickets: [
            {
              ...owner,
              exclusive_resources: [...owner.exclusive_resources, 'file:src/other.ts'],
              active_resources: ['file:src/other.ts'],
            },
          ],
        },
        'ACTIVE_RESOURCE_PROJECTION_INVALID',
        '$.tickets.0.active_resources',
      ),
      rejection(
        {
          ...ledger,
          tickets: [
            {
              ...owner,
              exclusive_resources: [...owner.exclusive_resources, 'file:src/z.ts'],
              active_resources: [...owner.active_resources, 'file:src/z.ts'],
            },
          ],
        },
        'ACTIVE_RESOURCE_PROJECTION_INVALID',
        '$.tickets.0.active_resources',
      ),
      rejection(withTicket({ expires_at: null }), 'TICKET_EXPIRY_PROJECTION_INVALID', '$.tickets.0.expires_at'),
      rejection(
        { ...ledger, tickets: [earlierQueued, activeAfterWaiter], next_sequence: 3 },
        'FIFO_VIOLATION',
        '$.tickets.1.active_resources',
      ),
      rejection(
        { ...ledger, tickets: [activeAfterWaiter, earlierQueued], next_sequence: 3 },
        'FIFO_VIOLATION',
        '$.tickets.0.active_resources',
      ),
      ...[0, 1].map((index) => {
        const resources = ['file:src/a.ts', 'file:src/b.ts'];
        const blocked = [resources[index]!, 'file:../private.ts'];

        return rejection(
          {
            ...ledger,
            tickets: [
              { ...activeAfterWaiter, exclusive_resources: resources, active_resources: resources },
              { ...earlierQueued, exclusive_resources: blocked, blocked_resources: blocked },
            ],
            claims: [{ ...claim, resources }],
            next_sequence: 3,
          },
          index === 0 ? 'FIFO_VIOLATION' : 'RESOURCE_PATH_UNSAFE',
          index === 0 ? '$.tickets.0.active_resources' : '$.tickets',
        );
      }),
      ...([' resource:unrelated', 'file:../private.ts'] as const).map((badKey) => ({
        value: {
          ...ledger,
          tickets: [
            activeAfterWaiter,
            {
              ...earlierQueued,
              exclusive_resources: [...owner.exclusive_resources, badKey],
              blocked_resources: [badKey, ...owner.exclusive_resources],
            },
          ],
          next_sequence: 3,
        },
        code: badKey.startsWith('file:') ? 'RESOURCE_PATH_UNSAFE' : 'RESOURCE_KEY_INVALID',
        path: '$.tickets',
      })),
      rejection(withClaim({ ticket_id: 'ticket-absent' }), 'CLAIM_TICKET_MISSING', '$.claims.0.ticket_id'),
      rejection(
        withTicket({ claim_ids: [...owner.claim_ids, 'claim-absent'] }),
        'TICKET_CLAIM_MISSING',
        '$.tickets.0.claim_ids',
      ),
      rejection(
        withNotice({ status: 'acknowledged', acknowledgements: [] }),
        'NOTICE_ACKNOWLEDGEMENT_MISSING',
        '$.notices.0.acknowledgements',
      ),
      rejection(withNotice({ owner_ticket_id: 'ticket-absent' }), 'NOTICE_TICKET_MISSING', '$.notices.0'),
      rejection(
        withNotice({ resources: [...notice.resources, 'file:SRC/TASK.TS'] }),
        'NOTICE_RESOURCE_DUPLICATE',
        '$.notices.0.resources',
      ),
      rejection(
        {
          ...historicalLedger,
          notices: [
            {
              ...notice,
              acknowledgements: [...notice.acknowledgements, { actor: 'operator-1', at: '2026-09-18T00:00:02.000Z' }],
            },
          ],
        },
        'NOTICE_ACKNOWLEDGEMENT_DUPLICATE',
        '$.notices.0.acknowledgements',
      ),
      rejection({ ...historicalLedger, dispositions: [] }, 'NOTICE_DISPOSITION_MISSING', '$.notices.0'),
      rejection(
        {
          ...historicalLedger,
          notices: [{ ...notice, status: 'open', acknowledgements: [] }],
          dispositions: [{ ...disposition, subject_id: claim.claim_id }],
        },
        'DISPOSITION_SUBJECT_MISSING',
        '$.dispositions.0',
      ),
      rejection(
        {
          ...historicalLedger,
          notices: [{ ...notice, status: 'open', acknowledgements: [] }],
          dispositions: [
            { ...disposition, subject_kind: 'claim', kind: 'recover_expired', subject_id: notice.notice_id },
          ],
        },
        'DISPOSITION_SUBJECT_MISSING',
        '$.dispositions.0',
      ),
      rejection(withNotice({ resources: ['file:../private.ts'] }), 'RESOURCE_PATH_UNSAFE', '$.notices.0.resources.0'),
      rejection(
        {
          ...ledger,
          tickets: [
            {
              ...owner,
              active_resources: [],
              expires_at: null,
              status: 'read_only',
              blocked_resources: [...owner.exclusive_resources],
            },
          ],
          claims: [{ ...claim, status: 'released' }],
        },
        'CLOSED_TICKET_BLOCKED',
        '$.tickets.0.blocked_resources',
      ),
      rejection(
        {
          ...historicalLedger,
          notices: [{ ...notice, status: 'acknowledged' }],
          dispositions: [{ ...disposition, subject_id: 'notice-absent' }],
        },
        'DISPOSITION_SUBJECT_MISSING',
        '$.dispositions.0',
      ),
      rejection(
        { ...multiNotice, dispositions: [{ ...disposition, subject_id: 'notice-2' }] },
        'NOTICE_DISPOSITION_MISSING',
        '$.notices.0',
      ),
    ]);

    const partiallyOutOfScopeClaimLedger = {
      ...ledger,
      tickets: [{ ...owner, active_resources: [...claim.resources, 'file:src/other.ts'] }],
      claims: [{ ...claim, resources: [...claim.resources, 'file:src/other.ts'] }],
    };

    const partiallyOutOfScopeClaimResult = expectReturned(() =>
      validateCoordinationLedgerV1(partiallyOutOfScopeClaimLedger),
    );

    assertLedgerRejection(partiallyOutOfScopeClaimResult, 'ACTIVE_CLAIM_SCOPE_INVALID', '$.claims.0.resources');
    assert.equal(partiallyOutOfScopeClaimResult.issues[0]!.message, 'active claim exceeds ticket resource scope');

    const malformedHistoricalClaim = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...ledger,
        tickets: [{ ...owner, active_resources: [], expires_at: null }],
        claims: [{ ...claim, status: 'released', resources: ['file:../private.ts'] }],
      }),
    );

    assertLedgerRejection(malformedHistoricalClaim, 'RESOURCE_PATH_UNSAFE', '$.claims.0.resources.0');

    const historicalClaimLedger = {
      ...ledger,
      tickets: [
        {
          ...owner,
          exclusive_resources: ['file:docs/a*.md'],
          active_resources: [],
          expires_at: null,
        },
      ],
      claims: [{ ...claim, resources: ['file:docs/a*.md'], status: 'released' as const }],
    };

    const historicalClaimResult = expectReturned(() => validateCoordinationLedgerV1(historicalClaimLedger));
    expect(historicalClaimResult).not.toBeNull();
    expect(historicalClaimResult).toBeTypeOf('object');
    expect(Array.isArray(historicalClaimResult.issues)).toBe(true);
    expect(historicalClaimResult).toEqual({ ok: true, ledger: historicalClaimLedger, issues: [] });
    const readyLedger = withTicket({ status: 'ready_for_handoff' as const });
    const readyResult = expectReturned(() => validateCoordinationLedgerV1(readyLedger));
    expectLedgerResult(readyResult, true);
    const pastLease = '1969-12-31T00:00:00.000Z';

    const noObservedClock = {
      ...readyLedger,
      tickets: readyLedger.tickets.map((ticket) => ({ ...ticket, expires_at: pastLease })),
      claims: readyLedger.claims.map((entry) => ({ ...entry, lease_expires_at: pastLease })),
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(noObservedClock)),
      noObservedClock,
    );

    const currentReadyResult = expectReturned(() =>
      validateCoordinationLedgerV1(readyLedger, { currentTimeMs: Date.parse('2098-09-18T00:00:00.000Z') }),
    );

    expectLedgerResult(currentReadyResult, true);

    const expired = expectReturned(() =>
      validateCoordinationLedgerV1(readyLedger, {
        currentTimeMs: Date.parse('2100-09-18T00:00:00.000Z'),
      }),
    );

    expect(expired).not.toBeNull();
    expect(expired).toBeTypeOf('object');
    expect(Array.isArray(expired.issues)).toBe(true);
    expect(expired.issues.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'READY_LEASE_EXPIRED', path: '$.tickets.0' },
    ]);
    expect(ledger).toEqual(ledgerBefore);
  },
};
