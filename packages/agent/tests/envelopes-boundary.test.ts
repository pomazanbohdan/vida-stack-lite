import { rolloverSuccessor } from '../src/config/host-ledger-archive.ts';
import { invokeUntrusted } from './helpers/untrusted-call.ts';
import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  assertLedgerRevisions,
  validateCoordinationLedgerV1,
  type RuntimeEnvelope,
} from '../src/contracts/envelopes.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import { isObjectValue } from '../src/contracts/predicate-primitives.ts';
import {
  readProperty,
  coordinationLedgerFixture,
  loadFreshEnvelopes,
  assertLedgerRejection,
  assertLedgerAccepted,
} from './helpers/envelopes-boundary-fixture.ts';
import { canonicalCases } from './helpers/envelopes-boundary-canonical.ts';
import { bindingsCases } from './helpers/envelopes-boundary-bindings.ts';
import { codecCases } from './helpers/envelopes-boundary-codec.ts';
import { claimsCases } from './helpers/envelopes-boundary-claims.ts';
import { leasePair, leasesCases } from './helpers/envelopes-boundary-leases.ts';
import { resourcesCases } from './helpers/envelopes-boundary-resources.ts';
import { budgetsCases } from './helpers/envelopes-boundary-budgets.ts';
import { releaseCases } from './helpers/envelopes-boundary-release.ts';
import { authorizationCases } from './helpers/envelopes-boundary-authorization.ts';

describe('runtime envelope canonicalization boundary', () => {
  test('FIFO keeps the earliest waiter when another waiter follows the active sequence', () => {
    const ledger = coordinationLedgerFixture();
    const owner = { ...ledger.tickets[0]!, sequence: 2 };

    const waiter = (sequence: number) => ({
      ...owner,
      ticket_id: 'waiter-' + sequence,
      sequence,
      status: 'queued' as const,
      claim_ids: [],
      active_resources: [],
      blocked_resources: owner.exclusive_resources,
      expires_at: null,
    });

    const later = waiter(3);
    const earlier = waiter(1);

    const check = (tickets: typeof ledger.tickets) =>
      validateCoordinationLedgerV1({ ...ledger, next_sequence: 4, tickets });

    assertLedgerAccepted(check([later, owner]), { ...ledger, next_sequence: 4, tickets: [later, owner] });

    for (const tickets of [
      [earlier, later, owner],
      [later, earlier, owner],
    ])
      assertLedgerRejection(check(tickets), 'FIFO_VIOLATION', '$.tickets.2.active_resources');

    const malformed = { ...earlier, blocked_resources: ['file:../unsafe'] };
    const invalidPath = '$.tickets.1.resources.0';
    assertLedgerRejection(check([owner, { ...malformed, status: 'blocked' }]), 'RESOURCE_PATH_UNSAFE', invalidPath);
    assertLedgerRejection(check([owner, { ...malformed, sequence: 3 }]), 'RESOURCE_PATH_UNSAFE', invalidPath);

    const resources = ['file:src/a.ts', 'file:src/b.ts'];
    const active = { ...owner, sequence: 3, exclusive_resources: resources, active_resources: resources };

    for (const index of [0, 1]) {
      const blocked = [resources[index]!];
      const first = { ...earlier, exclusive_resources: blocked, blocked_resources: blocked };
      const last = { ...malformed, sequence: 2, ticket_id: 'malformed' };

      const result = validateCoordinationLedgerV1({
        ...ledger,
        next_sequence: 4,
        tickets: [first, active, last],
        claims: [{ ...ledger.claims[0]!, resources }],
      });

      if (index === 0) assertLedgerRejection(result, 'FIFO_VIOLATION', '$.tickets.1.active_resources');
      else assertLedgerRejection(result, 'RESOURCE_PATH_UNSAFE', '$.tickets');
    }
  });

  test.each([
    ['mixed offset', '2026-10-17T08:00:00Z', '2026-10-17T10:00:00+03:00'],
    ['submillisecond', '2026-10-17T07:00:00.0000009Z', '2026-10-17T10:00:00.0000001+03:00'],
    ['mixed fractional precision', '2026-10-17T07:00:00.0001Z', '2026-10-17T07:00:00.000010Z'],
    ['nanosecond', '2026-10-17T07:00:00.000000001Z', '2026-10-17T10:00:00.000000000+03:00'],
    ['fraction against no fraction', '2026-10-17T07:00:00.0000001Z', '2026-10-17T10:00:00+03:00'],
    ['negative epoch fraction and offset', '1969-12-31T23:59:59.999000001Z', '1970-01-01T02:59:59.999+03:00'],
  ] as const)(
    'projects the earliest %s lease by instant and preserves wire timestamps',
    async (_label, laterInstantWireExpiry, earlierInstantWireExpiry) => {
      const twoClaims = leasePair(earlierInstantWireExpiry, laterInstantWireExpiry);
      const before = structuredClone(twoClaims);

      const accepted = expectReturned(() => validateCoordinationLedgerV1(twoClaims));
      assertLedgerAccepted(accepted, twoClaims);
      assert.equal(accepted.ledger!.tickets[0]!.expires_at, earlierInstantWireExpiry);
      assert.deepEqual(twoClaims, before);

      const reversedClaims = { ...twoClaims, claims: [...twoClaims.claims].reverse() };
      const reversedBefore = structuredClone(reversedClaims);
      const reversedAccepted = expectReturned(() => validateCoordinationLedgerV1(reversedClaims));
      assertLedgerAccepted(reversedAccepted, reversedClaims);
      assert.equal(reversedAccepted.ledger!.tickets[0]!.expires_at, earlierInstantWireExpiry);
      assert.deepEqual(reversedClaims, reversedBefore);

      const lexicalMinimumProjection = {
        ...twoClaims,
        tickets: [{ ...twoClaims.tickets[0]!, expires_at: laterInstantWireExpiry }],
      };

      const rejected = expectReturned(() => validateCoordinationLedgerV1(lexicalMinimumProjection));
      assertLedgerRejection(rejected, 'TICKET_EXPIRY_PROJECTION_INVALID', '$.tickets.0.expires_at');
      assert.deepEqual(twoClaims, before);
    },
  );

  test.each([
    ...Object.entries(canonicalCases),
    ...Object.entries(bindingsCases),
    ...Object.entries(codecCases),
    ...Object.entries(claimsCases),
    ...Object.entries(leasesCases),
    ...Object.entries(resourcesCases),
    ...Object.entries(budgetsCases),
    ...Object.entries(releaseCases),
    ...Object.entries(authorizationCases),
  ])('%s', (_title, check) => check());
});

test('envelopes validate JSON data, revision bindings, and local tool inputs', () => {
  const { consumeRuntimeEnvelope, localToolEnvelope, validateRuntimeEnvelope } = loadFreshEnvelopes();

  const envelope: RuntimeEnvelope = {
    schema: 'RuntimeEnvelope/v1',
    kind: 'quality-check',
    operation: 'runtime.read',
    sourceRevision: 'source-1',
    expectedRevision: 1,
    payload: { value: true },
  };

  const validated = expectReturned(() => validateRuntimeEnvelope(envelope));
  expect(validated).toEqual(envelope);
  expect(validated).not.toBe(envelope);

  const consumed = expectReturned(() =>
    consumeRuntimeEnvelope(envelope, { sourceRevision: 'source-1', currentRevision: 1 }),
  );

  expect(consumed).toEqual(envelope);
  expect(consumed).not.toBe(envelope);
  expect(() => validateRuntimeEnvelope({ ...envelope, payload: 1n })).toThrow(/non-canonical/);

  const schemaMessage =
    'runtime envelope rejected: must NOT have fewer than 1 characters; must match pattern "^[A-Za-z][A-Za-z0-9._/-]*$"; must NOT have fewer than 1 characters; must match pattern "^[A-Za-z][A-Za-z0-9._:/-]*$"';

  assert.throws(
    () => validateRuntimeEnvelope({ ...envelope, kind: '', operation: '' }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, schemaMessage);
      assert.equal(error.cause, schemaMessage.slice('runtime envelope rejected: '.length));

      return true;
    },
  );
  expect(() => invokeUntrusted(consumeRuntimeEnvelope, [envelope, { sourceRevision: 1, currentRevision: 1 }])).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => invokeUntrusted(consumeRuntimeEnvelope, [envelope, undefined])).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => invokeUntrusted(consumeRuntimeEnvelope, [envelope, { currentRevision: 1 }])).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => consumeRuntimeEnvelope(envelope, { sourceRevision: '', currentRevision: 1 })).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => consumeRuntimeEnvelope(envelope, { sourceRevision: 'source-1', currentRevision: 0 })).toThrow(
    'runtime envelope current revision binding is invalid',
  );
  expect(() => consumeRuntimeEnvelope(envelope, { sourceRevision: 'source-1', currentRevision: 2 })).toThrow(
    'runtime envelope expected revision is stale',
  );
  expect(
    expectReturned(() =>
      localToolEnvelope.parse({ tool: 'source.read', tenant: 'tenant', project: 'project', input: {} }),
    ),
  ).toStrictEqual({
    tool: 'source.read',
    tenant: 'tenant',
    project: 'project',
    input: {},
  });

  const invalidTool = expectReturned(() =>
    localToolEnvelope.safeParse({ tool: '', tenant: 'tenant', project: 'project', input: {} }),
  );

  expect(invalidTool).toMatchObject({ success: false });

  for (const invalidInput of [
    { tool: 'source.read', tenant: '', project: 'project', input: {} },
    { tool: 'source.read', tenant: 'tenant', project: '', input: {} },
    { tool: 'source.read', tenant: 'tenant', project: 'project', input: null },
    { tool: 'source.read', tenant: 'tenant', project: 'project', input: [] },
  ]) {
    const result = expectReturned(() => localToolEnvelope.safeParse(invalidInput));
    assert.ok(result !== null && isObjectValue(result));
    assert.equal(result.success, false);
  }

  const extraToolField = expectReturned(() =>
    localToolEnvelope.safeParse({
      tool: 'source.read',
      tenant: 'tenant',
      project: 'project',
      input: {},
      extra: true,
    }),
  );

  expect(extraToolField).toMatchObject({ success: false });
});

test('runtime envelopes validate and consume one captured Proxy descriptor image', async () => {
  const { consumeRuntimeEnvelope, validateRuntimeEnvelope } = loadFreshEnvelopes();

  const originalPayload = { value: true };

  const descriptorImage: RuntimeEnvelope<typeof originalPayload> = {
    schema: 'RuntimeEnvelope/v1',
    kind: 'quality-check',
    operation: 'runtime.read',
    sourceRevision: 'source-1',
    expectedRevision: 1,
    payload: originalPayload,
  };

  const liveGets = new Map<PropertyKey, number>();

  type CapturedDescriptorImage = {
    readonly schema: string;
    readonly kind: string;
    readonly operation: string;
    readonly sourceRevision: string;
    readonly expectedRevision: number;
    readonly payload: typeof originalPayload;
  };

  const withLiveValues = (target: CapturedDescriptorImage, overrides: Partial<RuntimeEnvelope> = {}) =>
    new Proxy(target, {
      get(object, key, receiver) {
        liveGets.set(key, (liveGets.get(key) ?? 0) + 1);

        const override = Object.getOwnPropertyDescriptor(overrides, key);

        const result: unknown = override
          ? 'value' in override
            ? override.value
            : override.get?.call(overrides)
          : readProperty(object, key, receiver);

        return result;
      },
    });

  const getCount = () => [...liveGets.values()].reduce((sum, count) => sum + count, 0);

  const invalidCapturedSchema = withLiveValues(
    { ...descriptorImage, schema: 'NotRuntimeEnvelope/v1' },
    { schema: 'RuntimeEnvelope/v1' },
  );

  expect(() => validateRuntimeEnvelope(invalidCapturedSchema)).toThrow(/runtime envelope rejected/);
  expect(getCount()).toBe(0);

  liveGets.clear();
  const invalidCapturedKind = withLiveValues({ ...descriptorImage, kind: 'invalid kind' }, { kind: 'quality-check' });
  expect(() => validateRuntimeEnvelope(invalidCapturedKind)).toThrow(/runtime envelope rejected/);
  expect(getCount()).toBe(0);

  liveGets.clear();

  const staleCapturedRevision = withLiveValues(
    { ...descriptorImage, sourceRevision: 'source-2' },
    { sourceRevision: 'source-1' },
  );

  expect(() =>
    consumeRuntimeEnvelope(staleCapturedRevision, { sourceRevision: 'source-1', currentRevision: 1 }),
  ).toThrow('runtime envelope source revision is stale');
  expect(getCount()).toBe(0);

  liveGets.clear();
  const benign = withLiveValues({ ...descriptorImage });
  const benignResult = expectReturned(() => validateRuntimeEnvelope(benign));
  expect(benignResult).toEqual(descriptorImage);
  expect(benignResult).not.toBe(benign);
  expect(Object.getPrototypeOf(benignResult)).toBeNull();
  assert.ok(benignResult.payload);
  expect(Object.getPrototypeOf(benignResult.payload)).toBeNull();
  expect(getCount()).toBe(0);
  liveGets.clear();

  const benignConsumed = expectReturned(() =>
    consumeRuntimeEnvelope(benign, { sourceRevision: 'source-1', currentRevision: 1 }),
  );

  expect(benignConsumed).toEqual(descriptorImage);
  expect(benignConsumed).not.toBe(benign);
  expect(Object.getPrototypeOf(benignConsumed)).toBeNull();
  assert.ok(benignConsumed.payload);
  expect(Object.getPrototypeOf(benignConsumed.payload)).toBeNull();
  originalPayload.value = false;
  expect(benignResult.payload).toEqual({ value: true });
  expect(benignConsumed.payload).toEqual({ value: true });
  expect(getCount()).toBe(0);
});

test('Ledger reserves heartbeat growth through a revision digit change and owner release', () => {
  const { coordinationLedgerWrite, fitsLedgerHandoff } = loadFreshEnvelopes();
  const base = coordinationLedgerFixture();
  const owner = base.tickets[0]!;
  const claim = base.claims[0]!;
  const padding = Array.from({ length: 4083 }, (_, i) => String(i).padStart(2048, 'x'));
  const expiry = '2099-09-18T00:00:00Z';

  const before = (tail: number) => ({
    ...base,
    revision: 9,
    tickets: [{ ...owner, expires_at: expiry, contour_keys: [...padding, 'y'.repeat(tail)] }],
    claims: [{ ...claim, lease_expires_at: expiry, renewed_at: '2026-09-18T00:00:00Z' }],
  });

  // Retirement uses a full request digest. Keep the non-file resource the same byte length.
  const intake = (tail: number) => {
    const ledger = before(tail);
    const resources = ['task:src/task.ts'];

    return {
      ...ledger,
      tickets: [{ ...ledger.tickets[0]!, exclusive_resources: resources, active_resources: resources }],
      claims: [{ ...ledger.claims[0]!, resources }],
    };
  };

  expect(coordinationLedgerWrite(intake(420), null).exhausted).toBe(true);
  expect(fitsLedgerHandoff(intake(421))).toBe(false);
  expect(() => coordinationLedgerWrite(intake(421), null)).toThrow(/release byte capacity/);
  expect(() => coordinationLedgerWrite(before(446), null)).toThrow(/release byte capacity/);
  expect(fitsLedgerHandoff(before(412))).toBe(true);
  expect(fitsLedgerHandoff(before(413))).toBe(false);
  expect(fitsLedgerHandoff(before(30000))).toBe(false);
  const start = before(412);
  const ticket = { ...owner, contour_keys: start.tickets[0]!.contour_keys };
  const renewed = { ...base, revision: 10, tickets: [ticket] };
  const first = coordinationLedgerWrite(start, null);
  const next = coordinationLedgerWrite(renewed, start);
  expect(first.exhausted).toBe(true);
  expect(next.exhausted).toBe(true);
  expect(Buffer.byteLength(next.payload) - Buffer.byteLength(first.payload)).toBe(13);
  expect(() => coordinationLedgerWrite(before(413), null)).toThrow(/release byte capacity/);

  const release = {
    schema: 'CoordinationOperation/v1' as const,
    operation_id: 'stopped-source-release-' + '0'.repeat(64),
    kind: 'release' as const,
    ticket_id: ticket.ticket_id,
    work_id: ticket.work_id,
    thread_id: ticket.thread_id,
    source_revision: ticket.source_revision,
    resources: ticket.exclusive_resources,
    from_ledger_revision: 10,
    to_ledger_revision: 11,
    decided_by: ticket.thread_id,
    decision_pointer: '\u0001'.repeat(2048),
    created_at: '2026-09-19T00:00:00.000Z',
  };

  const paused = {
    ...renewed,
    revision: 11,
    tickets: [{ ...ticket, status: 'released' as const, active_resources: [], expires_at: null }],
    claims: [{ ...claim, status: 'released' as const, renewed_at: release.created_at }],
    operations: [release],
  };

  expect(coordinationLedgerWrite(paused, renewed).exhausted).toBe(false);
  const retirement = { ...release, operation_id: 'interrupted-source-release-' + '0'.repeat(64) };
  expect(coordinationLedgerWrite({ ...paused, operations: [retirement] }, renewed).exhausted).toBe(false);
  const synthesis = { ...release, operation_id: 'historical-terminal-synthesis-capture-' + '0'.repeat(40) };
  expect(coordinationLedgerWrite({ ...paused, operations: [synthesis] }, renewed).exhausted).toBe(false);

  const initial = intake(420);
  const resources = initial.claims[0]!.resources;

  const disposed = {
    ...paused,
    revision: 10,
    tickets: [{ ...paused.tickets[0]!, exclusive_resources: resources }],
    claims: [{ ...paused.claims[0]!, resources }],
    operations: [
      {
        ...release,
        from_ledger_revision: 9,
        to_ledger_revision: 10,
        resources,
        operation_id: 'unprepared-release-' + '0'.repeat(64),
      },
    ],
  };

  expect(coordinationLedgerWrite(disposed, initial).exhausted).toBe(false);
});

test('Ledger reserves a revision per open ticket and the final rollover counters', () => {
  const { coordinationLedgerWrite } = loadFreshEnvelopes();
  const max = Number.MAX_SAFE_INTEGER;
  const base = coordinationLedgerFixture();
  const owner = base.tickets[0]!;
  const active = { ...base, revision: max - 2, open_generation: max - 1 };

  expect(coordinationLedgerWrite({ ...base, open_generation: max - 1 }, null).exhausted).toBe(true);
  expect(coordinationLedgerWrite(active, null).exhausted).toBe(true);
  expect(() => coordinationLedgerWrite({ ...active, revision: max - 1 }, active)).toThrow(/release revision capacity/);
  expect(() => coordinationLedgerWrite({ ...base, open_generation: max }, null)).toThrow(
    /rollover generation capacity/,
  );

  const waiter = {
    ...owner,
    ticket_id: 'waiter',
    sequence: 2,
    status: 'queued' as const,
    claim_ids: [],
    active_resources: [],
    blocked_resources: owner.exclusive_resources,
    expires_at: null,
  };

  const queue = { ...base, revision: max - 3, tickets: [owner, waiter], next_sequence: 3 };
  expect(coordinationLedgerWrite(queue, null).exhausted).toBe(true);
  expect(coordinationLedgerWrite({ ...queue, revision: max - 4 }, null).exhausted).toBe(false);
  expect(() => coordinationLedgerWrite({ ...queue, revision: max - 2 }, null)).toThrow(/release revision capacity/);

  const paused = {
    ...active,
    revision: max - 1,
    tickets: [{ ...owner, status: 'released' as const, active_resources: [], expires_at: null }],
    claims: [{ ...base.claims[0]!, status: 'released' as const }],
  };

  for (const steps of [0, -1, 1.5, NaN, max + 1]) {
    expect(() => assertLedgerRevisions(queue, steps)).toThrow(RangeError);
  }

  for (const steps of [1, 2, 3, 4]) {
    expect(() => assertLedgerRevisions({ ...queue, revision: max - 2 - steps }, steps)).toThrow(
      /release revision capacity/,
    );
    assertLedgerRevisions({ ...queue, revision: max - 3 - steps }, steps);
    assertLedgerRevisions({ ...paused, revision: max - 1 - steps }, steps);
  }

  expect(coordinationLedgerWrite(paused, active).exhausted).toBe(true);
  const successor = rolloverSuccessor(paused);
  expect(coordinationLedgerWrite(successor, null).exhausted).toBe(true);
  expect(successor.revision).toBe(max);
  expect(successor.open_generation).toBe(max);
});
