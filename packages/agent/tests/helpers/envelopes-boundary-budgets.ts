import assert from 'node:assert/strict';
import type { CoordinationTicket } from '../../src/contracts/envelopes.js';
import { expectReturned } from './expect-rejection.ts';
import { loadFreshEnvelopes, assertLedgerRejection, coordinationLedgerFixture } from './envelopes-boundary-fixture.ts';

export const budgetsCases = {
  async 'reserves claim references for every queued promotion without blocking cancellation'() {
    const { requireLedgerWriteCapacity, validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const keys = Array.from({ length: 128 }, (_, index) => 'file:src/' + index);

    const ticket = (sequence: number): CoordinationTicket => ({
      ...base.tickets[0]!,
      ticket_id: 'ticket-' + sequence,
      sequence,
      status: 'released',
      active_resources: [],
      expires_at: null,
      claim_ids: [],
      contour_keys: keys,
      exclusive_resources: keys,
    });

    const history = Array.from({ length: 255 }, (_, index) => ticket(index + 1));

    const waiter = (sequence: number, contours: number): CoordinationTicket => ({
      ...ticket(sequence),
      status: 'queued',
      contour_keys: keys.slice(0, contours),
      exclusive_resources: keys.slice(0, 31),
      blocked_resources: keys.slice(0, 31),
    });

    // 255 × 256 historical references plus two waiters with 96 stored and 32 pending each.
    const queued = (size: number) => ({
      ...base,
      tickets: [...history, waiter(256, 34), waiter(257, size)],
      claims: [],
      next_sequence: 258,
    });

    const exact = queued(34);
    const over = queued(35);
    assert.equal(validateCoordinationLedgerV1(over).ok, true);
    const check = () => requireLedgerWriteCapacity(over, exact);
    assert.throws(check, /promotion reference capacity/);
    assert.doesNotThrow(() => requireLedgerWriteCapacity(exact));
    assert.doesNotThrow(() => requireLedgerWriteCapacity(over, over));

    const released = { ...waiter(257, 35), status: 'released' as const, blocked_resources: [] };
    const cancelled = { ...over, tickets: [...history, waiter(256, 34), released] };
    assert.doesNotThrow(() => requireLedgerWriteCapacity(cancelled, over));

    const { coordinationLedgerJson, coordinationLedgerWriteJson } = loadFreshEnvelopes();
    const padding = Array.from({ length: 4088 }, (_, index) => String(index).padStart(2048, 'x'));
    const closed = { ...ticket(2), contour_keys: padding, exclusive_resources: [] };
    const large = { ...base, tickets: [...base.tickets, closed], next_sequence: 3 };
    const image = coordinationLedgerJson(large);

    assert.throws(() => coordinationLedgerWriteJson(large, null), /release byte capacity/);
    assert.equal(coordinationLedgerWriteJson(large, large), image);
    const smaller = { ...large, tickets: [...base.tickets, { ...closed, contour_keys: padding.slice(0, -10) }] };
    assert.equal(coordinationLedgerWriteJson(smaller, null), coordinationLedgerJson(smaller));
  },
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
