import assert from 'node:assert/strict';
import type { CoordinationTicket } from '../../src/contracts/envelopes.js';
import { expectReturned } from './expect-rejection.ts';
import { loadFreshEnvelopes, assertLedgerRejection, coordinationLedgerFixture } from './envelopes-boundary-fixture.ts';

export const budgetsCases = {
  async 'enforces aggregate coordination ledger record and resource budgets'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const notice = {
      schema: 'ConflictNotice/v1',
      notice_id: 'notice-duplicate',
      generation: 1,
      contender_ticket_id: 'ticket-owner',
      contender_work_id: 'work-contender',
      owner_ticket_id: 'ticket-owner',
      owner_work_id: 'work-owner',
      owner_thread_id: 'thread-owner',
      resources: ['file:src/task.ts'],
      status: 'open',
      acknowledgements: [],
      created_at: '2026-09-18T00:00:00.000Z',
    };

    for (const [count, code, pointer, message] of [
      [4094, 'HISTORY_ID_DUPLICATE', '$.notices', 'notices identifiers contains aliases or duplicate identifiers'],
      [4095, 'AGGREGATE_RECORD_LIMIT', '$', 'coordination ledger aggregate record limit exceeded'],
    ] as const) {
      const result = expectReturned(() =>
        validateCoordinationLedgerV1({
          ...base,
          notices: Array.from({ length: count }, () => notice),
        }),
      );

      assertLedgerRejection(result, code, pointer);
      assert.equal(result.issues[0]!.message, message);
    }

    const resourceList = (prefix: string, length: number) => Array.from({ length }, (_, index) => `${prefix}:${index}`);
    const contourKeys = resourceList('contour', 128);
    const exclusiveResources = resourceList('resource', 128);

    const ticket = (sequence: number): CoordinationTicket => ({
      ...base.tickets[0]!,
      ticket_id: 'ticket-duplicate',
      sequence,
      status: 'queued',
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: [],
      contour_keys: contourKeys,
      exclusive_resources: exclusiveResources,
    });

    const tickets = Array.from({ length: 256 }, (_, index) => ticket(index + 1));

    const extra: CoordinationTicket = {
      ...tickets[0]!,
      sequence: 257,
      contour_keys: ['contour-3:0'],
      exclusive_resources: [],
    };

    for (const [selected, code, pointer, message] of [
      [tickets, 'TICKET_ID_DUPLICATE', '$.tickets', 'ticket identifiers contains aliases or duplicate identifiers'],
      [[...tickets, extra], 'AGGREGATE_RESOURCE_LIMIT', '$', 'coordination ledger aggregate resource limit exceeded'],
    ] as const) {
      const result = expectReturned(() =>
        validateCoordinationLedgerV1({ ...base, tickets: selected, claims: [], next_sequence: 258 }),
      );

      assertLedgerRejection(result, code, pointer);
      assert.equal(result.issues[0]!.message, message);
    }
  },
  async 'counts every resource field in a mixed aggregate overflow before later semantic errors'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const resources = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${prefix}:${index}`);

    const ticket: CoordinationTicket = {
      ...base.tickets[0]!,
      contour_keys: resources('contour', 64),
      exclusive_resources: resources('exclusive', 64),
      active_resources: resources('active', 64),
      blocked_resources: resources('blocked', 63),
      claim_ids: ['claim-owner'],
    };

    assert.deepEqual(
      [
        ticket.contour_keys.length,
        ticket.exclusive_resources.length,
        ticket.active_resources.length,
        ticket.blocked_resources.length,
        ticket.claim_ids.length,
        base.claims[0]!.resources.length,
      ],
      [64, 64, 64, 63, 1, 1],
    );
    const mixed = { ...base, tickets: Array.from({ length: 256 }, () => ticket) };
    assert.equal(mixed.tickets.length, 256);
    assert.equal(256 * (64 + 64 + 64 + 63 + 1) + 1, 65537);
    const result = expectReturned(() => validateCoordinationLedgerV1(mixed));
    assertLedgerRejection(result, 'AGGREGATE_RESOURCE_LIMIT', '$');
    assert.equal(result.issues[0]!.message, 'coordination ledger aggregate resource limit exceeded');
  },
};
