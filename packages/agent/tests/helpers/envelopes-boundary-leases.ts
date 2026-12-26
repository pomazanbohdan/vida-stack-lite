import { expect, spyOn } from 'bun:test';

import assert from 'node:assert/strict';
import type {
  CoordinationLedger,
  CoordinationClaim,
  CoordinationLedgerValidationResult,
} from '../../src/contracts/envelopes.js';
import { expectReturned } from './expect-rejection.ts';
import {
  loadFreshEnvelopes,
  assertLedgerRejection,
  assertLedgerAccepted,
  coordinationLedgerFixture,
} from './envelopes-boundary-fixture.ts';

export const leasesCases = {
  async 'rejects overlapping resources across active claims on one ticket'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const ticket = ledger.tickets[0]!;
    const claim = ledger.claims[0]!;
    const overlappingClaim: CoordinationClaim = { ...claim, claim_id: 'claim-overlap' };

    const overlapping = {
      ...ledger,
      tickets: [{ ...ticket, claim_ids: [...ticket.claim_ids, overlappingClaim.claim_id] }],
      claims: [...ledger.claims, overlappingClaim],
    } satisfies CoordinationLedger;

    const before = structuredClone(overlapping);
    const result = expectReturned(() => validateCoordinationLedgerV1(overlapping));
    assertLedgerRejection(result, 'ACTIVE_CLAIM_RESOURCE_DUPLICATE', '$.tickets.0.active_resources');
    expect(overlapping).toEqual(before);

    const releasedClaim: CoordinationClaim = { ...overlappingClaim, status: 'released' };

    const caseAlias = {
      ...overlapping,
      claims: [claim, { ...overlappingClaim, resources: ['file:SRC/TASK.TS'] }],
    } satisfies CoordinationLedger;

    const aliasResult = expectReturned(() => validateCoordinationLedgerV1(caseAlias));
    assert.equal(aliasResult.ok, false);
    assert.deepEqual(
      aliasResult.issues.map(({ code, path }) => ({ code, path })),
      [{ code: 'ACTIVE_CLAIM_SCOPE_INVALID', path: '$.claims.1.resources' }],
    );
    const inactiveOverlap = { ...overlapping, claims: [claim, releasedClaim] } satisfies CoordinationLedger;
    expect(expectReturned(() => validateCoordinationLedgerV1(inactiveOverlap))).toEqual({
      ok: true,
      ledger: inactiveOverlap,
      issues: [],
    });

    const otherResource = 'file:src/other.ts';
    const laterLeaseExpiresAt = '2099-09-19T00:00:00.000Z';

    const disjoint = {
      ...overlapping,
      tickets: [
        {
          ...overlapping.tickets[0]!,
          exclusive_resources: [...ticket.exclusive_resources, otherResource],
          active_resources: [...ticket.active_resources, otherResource],
        },
      ],
      claims: [claim, { ...overlappingClaim, resources: [otherResource], lease_expires_at: laterLeaseExpiresAt }],
    } satisfies CoordinationLedger;

    assertLedgerAccepted(
      expectReturned(() =>
        validateCoordinationLedgerV1(disjoint, {
          currentTimeMs: Date.parse('2099-09-17T00:00:00.000Z'),
        }),
      ),
      disjoint,
    );

    const laterExpiryResult = expectReturned(() =>
      validateCoordinationLedgerV1(
        {
          ...disjoint,
          tickets: [{ ...disjoint.tickets[0]!, expires_at: laterLeaseExpiresAt }],
        },
        { currentTimeMs: Date.parse('2099-09-17T00:00:00.000Z') },
      ),
    );

    const reverseClaimOrder = { ...disjoint, claims: [...disjoint.claims].reverse() };
    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(reverseClaimOrder)),
      reverseClaimOrder,
    );

    const readyWithTwoClaims = {
      ...disjoint,
      tickets: [{ ...disjoint.tickets[0]!, status: 'ready_for_handoff' as const }],
    } satisfies CoordinationLedger;

    assertLedgerAccepted(
      expectReturned(() =>
        validateCoordinationLedgerV1(readyWithTwoClaims, { currentTimeMs: Date.parse('2099-09-17T00:00:00.000Z') }),
      ),
      readyWithTwoClaims,
    );

    for (const currentTime of ['2099-09-18T00:00:00.000Z', '2099-09-18T12:00:00.000Z']) {
      assertLedgerRejection(
        expectReturned(() =>
          validateCoordinationLedgerV1(readyWithTwoClaims, {
            currentTimeMs: Date.parse(currentTime),
          }),
        ),
        'READY_LEASE_EXPIRED',
        '$.tickets.0',
      );
    }

    assert.equal(laterExpiryResult.ok, false);
    assert.equal(laterExpiryResult.ledger, null);
    assert.deepEqual(
      laterExpiryResult.issues.map(({ code, path }) => ({ code, path })),
      [{ code: 'TICKET_EXPIRY_PROJECTION_INVALID', path: '$.tickets.0.expires_at' }],
    );
  },
  async 'breaks equal-instant lease projection ties by the existing lexical order independent of claim order'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const lexicalMinimum = '2026-10-17T07:00:00Z';
    const lexicalMaximum = '2026-10-17T10:00:00+03:00';
    const tiedClaims = leasePair(lexicalMinimum, lexicalMaximum);
    const before = structuredClone(tiedClaims);

    const comparatorAssertions: Array<() => void> = [];

    const nativeToSorted = Array.prototype.toSorted;

    const sortSpy = spyOn(Array.prototype, 'toSorted').mockImplementation(function <T>(
      this: T[],
      compareFn?: (left: T, right: T) => number,
    ): T[] {
      if (!compareFn) return nativeToSorted.call(this);

      return nativeToSorted.call(this, (left: T, right: T) => {
        comparatorAssertions.push(() => {
          assert.equal(compareFn(left, left), 0, 'native sort comparator must return zero for the same row');
          assert.equal(compareFn(right, right), 0, 'native sort comparator must return zero for the same row');
          assert.equal(
            Math.sign(compareFn(left, right)) + Math.sign(compareFn(right, left)),
            0,
            'native sort comparator must be antisymmetric for rows it compares',
          );
        });

        return compareFn(left, right);
      });
    });

    let accepted: CoordinationLedgerValidationResult;

    try {
      accepted = expectReturned(() => validateCoordinationLedgerV1(tiedClaims));
    } finally {
      sortSpy.mockRestore();
    }

    assert.ok(comparatorAssertions.length > 0, 'public validation must pass its lease comparator to native toSorted');

    for (const assertComparator of comparatorAssertions) assertComparator();

    assertLedgerAccepted(accepted, tiedClaims);
    assert.equal(accepted.ledger!.tickets[0]!.expires_at, lexicalMinimum);

    const reversed = { ...tiedClaims, claims: [...tiedClaims.claims].reverse() };
    const reversedBefore = structuredClone(reversed);
    const reversedAccepted = expectReturned(() => validateCoordinationLedgerV1(reversed));
    assertLedgerAccepted(reversedAccepted, reversed);
    assert.equal(reversedAccepted.ledger!.tickets[0]!.expires_at, lexicalMinimum);
    assert.deepEqual(tiedClaims, before);
    assert.deepEqual(reversed, reversedBefore);
  },
};

export function leasePair(firstExpiry: string, secondExpiry: string) {
  const ledger = coordinationLedgerFixture();
  const ticket = ledger.tickets[0]!;
  const claim = ledger.claims[0]!;
  const secondResource = 'file:src/other.ts';

  const secondClaim: CoordinationClaim = {
    ...claim,
    claim_id: 'claim-second',
    resources: [secondResource],
    lease_expires_at: secondExpiry,
    created_at: '2026-10-16T00:00:00Z',
    renewed_at: '2026-10-16T00:00:00Z',
  };

  return {
    ...ledger,
    tickets: [
      {
        ...ticket,
        created_at: '2026-10-16T00:00:00Z',
        exclusive_resources: [...ticket.exclusive_resources, secondResource],
        active_resources: [...ticket.active_resources, secondResource],
        claim_ids: [...ticket.claim_ids, secondClaim.claim_id],
        expires_at: firstExpiry,
      },
    ],
    claims: [
      {
        ...claim,
        lease_expires_at: firstExpiry,
        created_at: '2026-10-16T00:00:00Z',
        renewed_at: '2026-10-16T00:00:00Z',
      },
      secondClaim,
    ],
  } satisfies CoordinationLedger;
}
