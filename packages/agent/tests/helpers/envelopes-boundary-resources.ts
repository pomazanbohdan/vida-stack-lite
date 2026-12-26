import assert from 'node:assert/strict';
import type { CoordinationLedger } from '../../src/contracts/envelopes.js';
import { expectReturned } from './expect-rejection.ts';
import {
  loadFreshEnvelopes,
  assertLedgerRejection,
  assertLedgerAccepted,
  coordinationLedgerFixture,
} from './envelopes-boundary-fixture.ts';

export const resourcesCases = {
  async 'reports case aliases in ticket exclusive resources'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();

    const value: CoordinationLedger = {
      ...ledger,
      tickets: [{ ...ledger.tickets[0]!, exclusive_resources: ['file:src/task.ts', 'file:SRC/TASK.TS'] }],
    };

    const before = structuredClone(value);
    const result = expectReturned(() => validateCoordinationLedgerV1(value));
    assertLedgerRejection(result, 'TICKET_RESOURCE_DUPLICATE', '$.tickets.0.exclusive_resources');
    assert.deepEqual(value, before);
  },
  async 'reports duplicate ticket and claim identity diagnostics'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const ticket = ledger.tickets[0]!;
    const claim = ledger.claims[0]!;

    const cases = [
      {
        value: { ...ledger, tickets: [ticket, { ...ticket, sequence: 2 }], next_sequence: 3 },
        code: 'TICKET_ID_DUPLICATE',
        path: '$.tickets',
      },
      {
        value: { ...ledger, tickets: [ticket, { ...ticket, ticket_id: 'ticket-next' }], next_sequence: 3 },
        code: 'TICKET_SEQUENCE_DUPLICATE',
        path: '$.tickets',
      },
      { value: { ...ledger, claims: [claim, { ...claim }] }, code: 'CLAIM_ID_DUPLICATE', path: '$.claims' },
      {
        value: { ...ledger, tickets: [{ ...ticket, claim_ids: [claim.claim_id, claim.claim_id] }] },
        code: 'SCHEMA_INVALID',
        path: '$.tickets.0.claim_ids',
      },
    ];

    for (const row of cases) {
      const result = expectReturned(() => validateCoordinationLedgerV1(row.value));
      assertLedgerRejection(result, row.code, row.path);
    }
  },
  async 'rejects malformed ledger keys and calendar dates with their exact diagnostics'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const ticket = base.tickets[0]!;
    const claim = base.claims[0]!;

    for (const value of [' file:src/task.ts', 'file:src/task.ts ', 'file:src/\u0001task.ts']) {
      const result = expectReturned(() =>
        validateCoordinationLedgerV1({ ...base, claims: [{ ...claim, resources: [value] }] }),
      );

      assert.deepEqual(result.issues, [
        { code: 'RESOURCE_KEY_INVALID', path: '$.claims.0.resources.0', message: 'resource key is invalid' },
      ]);
      assert.equal(result.ok, false);
      assert.equal(result.ledger, null);

      const historical = expectReturned(() =>
        validateCoordinationLedgerV1({
          ...base,
          claims: [],
          tickets: [
            {
              ...ticket,
              exclusive_resources: [value],
              status: 'released',
              claim_ids: [],
              active_resources: [],
              expires_at: null,
            },
          ],
        }),
      );

      assert.deepEqual(historical.issues, [
        { code: 'RESOURCE_KEY_INVALID', path: '$.tickets.0.exclusive_resources.0', message: 'resource key is invalid' },
      ]);
      assert.equal(historical.ok, false);
      assert.equal(historical.ledger, null);
    }

    for (const field of ['lease_expires_at', 'created_at', 'renewed_at']) {
      const invalidTime = expectReturned(() =>
        validateCoordinationLedgerV1({ ...base, claims: [{ ...claim, [field]: '2099-02-29T00:00:00Z' }] }),
      );

      assert.deepEqual(invalidTime.issues, [
        { code: 'TIMESTAMP_INVALID', path: '$.claims.0.' + field, message: 'lease expiry is invalid' },
      ]);
      assert.equal(invalidTime.ok, false);
      assert.equal(invalidTime.ledger, null);
    }

    const invalidTicketTime = expectReturned(() =>
      validateCoordinationLedgerV1({ ...base, tickets: [{ ...ticket, created_at: '2099-02-29T00:00:00Z' }] }),
    );

    assertLedgerRejection(invalidTicketTime, 'TIMESTAMP_INVALID', '$.tickets.0.created_at');
    assert.equal(invalidTicketTime.issues[0]!.message, 'lease expiry is invalid');
  },
  async 'checks normalized resource aliases and combined ticket scope before projections'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const ticket = base.tickets[0]!;
    const claim = base.claims[0]!;
    const aliases = ['file:src/task.ts', 'file:SRC/TASK.TS'];

    for (const row of [
      {
        value: {
          ...base,
          tickets: [{ ...ticket, exclusive_resources: aliases }],
          claims: [{ ...claim, resources: aliases }],
        },
        code: 'CLAIM_RESOURCE_DUPLICATE',
        pointer: '$.claims.0.resources',
      },
      {
        value: { ...base, tickets: [{ ...ticket, contour_keys: aliases }] },
        code: 'TICKET_CONTOUR_DUPLICATE',
        pointer: '$.tickets.0.contour_keys',
      },
      {
        value: { ...base, tickets: [{ ...ticket, contour_keys: ['file:../private.ts'] }] },
        code: 'RESOURCE_PATH_UNSAFE',
        pointer: '$.tickets.0.contour_keys.0',
      },
      {
        value: { ...base, tickets: [{ ...ticket, blocked_resources: ['file:../private.ts'] }] },
        code: 'RESOURCE_PATH_UNSAFE',
        pointer: '$.tickets.0.resources.1',
      },
      {
        value: { ...base, tickets: [{ ...ticket, blocked_resources: [...ticket.active_resources] }] },
        code: 'TICKET_ACTIVE_RESOURCE_DUPLICATE',
        pointer: '$.tickets.0',
      },
      {
        value: { ...base, tickets: [{ ...ticket, blocked_resources: ['resource:outside-scope'] }] },
        code: 'TICKET_RESOURCE_SCOPE_INVALID',
        pointer: '$.tickets.0',
      },
    ]) {
      const result = expectReturned(() => validateCoordinationLedgerV1(row.value));
      assertLedgerRejection(result, row.code, row.pointer);

      if (row.code === 'TICKET_RESOURCE_SCOPE_INVALID')
        assert.equal(result.issues[0]!.message, 'ticket resources exceed exclusive scope');
    }
  },
  async 'keeps Unicode file keys distinct when uppercase folding would merge them'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const resources = ['file:src/ß.ts', 'file:src/ss.ts'];

    const ledger = {
      ...base,
      tickets: [{ ...base.tickets[0]!, exclusive_resources: resources, active_resources: resources }],
      claims: [{ ...base.claims[0]!, resources }],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(ledger)),
      ledger,
    );
  },
  async 'accepts a released claim from an earlier ticket generation'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const historical = {
      ...base,
      open_generation: 2,
      tickets: [{ ...base.tickets[0]!, generation: 2, status: 'released', active_resources: [], expires_at: null }],
      claims: [{ ...base.claims[0]!, generation: 1, status: 'released' }],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(historical)),
      historical,
    );

    const historicalOutsideCurrentScope = {
      ...historical,
      claims: [
        {
          ...historical.claims[0]!,
          thread_id: 'thread-earlier-generation',
          resources: ['file:archive/old-task.ts'],
        },
      ],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(historicalOutsideCurrentScope)),
      historicalOutsideCurrentScope,
    );
  },
  async 'rejects a wildcard resource at the active claim boundary'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const wildcard = 'file:src/*.ts';

    const result = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...base,
        tickets: [{ ...base.tickets[0]!, exclusive_resources: [wildcard], active_resources: [wildcard] }],
        claims: [{ ...base.claims[0]!, resources: [wildcard] }],
      }),
    );

    assertLedgerRejection(result, 'RESOURCE_PATH_UNSAFE', '$.claims.0.resources.0');
    assert.equal(result.issues[0]!.message, 'resource file path is unsafe');
  },
  async 'rejects a ticket sequence equal to the next sequence'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const result = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...base,
        tickets: [{ ...base.tickets[0]!, sequence: 2 }],
        next_sequence: 2,
      }),
    );

    assertLedgerRejection(result, 'TICKET_SEQUENCE_INVALID', '$.tickets.0.sequence');
    assert.equal(result.issues[0]!.message, 'ticket sequence is outside ledger order');
  },
};
