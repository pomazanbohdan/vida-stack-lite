import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

import { expectReturned } from './expect-rejection.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  readProperty,
  expectLedgerResult,
  loadFreshEnvelopes,
  assertLedgerRejection,
  coordinationLedgerFixture,
} from './envelopes-boundary-fixture.ts';

export const codecCases = {
  async 'captures descriptor values once before schema rejection and defers the clock option'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    let liveReads = 0;
    let clockReads = 0;
    let descriptorProbes = 0;

    const value = new Proxy(ledger, {
      get(target, key, receiver) {
        liveReads++;

        if (key === 'next_sequence') return 2;

        return readProperty(target, key, receiver);
      },
      getOwnPropertyDescriptor(target, key) {
        if (key === 'next_sequence') {
          descriptorProbes++;

          return { configurable: true, enumerable: true, writable: true, value: 0 };
        }

        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });

    const result = expectReturned(() =>
      validateCoordinationLedgerV1(value, {
        get currentTimeMs() {
          clockReads++;

          return Date.parse('2026-10-16T00:00:00.000Z');
        },
      }),
    );

    assertLedgerRejection(result, 'SCHEMA_INVALID', '$.next_sequence');
    assert.equal(liveReads, 0);
    assert.equal(descriptorProbes, 1);
    assert.equal(clockReads, 0);
  },
  async 'returns an isolated mutable ledger image built from valid descriptors'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const expected: unknown = JSON.parse(JSON.stringify(ledger));
    let liveReads = 0;
    let clockReads = 0;

    const value = new Proxy(ledger, {
      get(target, key, receiver) {
        liveReads++;

        if (key === 'workspace_id') return 'not-a-workspace-digest';

        return readProperty(target, key, receiver);
      },
    });

    const result = expectReturned(() =>
      validateCoordinationLedgerV1(value, {
        get currentTimeMs() {
          clockReads++;

          return Date.parse('2026-10-16T00:00:00.000Z');
        },
      }),
    );

    assert.ok(result !== null && isObjectValue(result));
    assert.equal(result.ok, true);

    if (!result.ok) throw new Error('descriptor image should validate');
    const owned = result.ledger;
    assert.notEqual(owned, value);
    assert.notEqual(owned.tickets, ledger.tickets);
    assert.notEqual(owned.tickets[0], ledger.tickets[0]);
    assert.equal(Object.getPrototypeOf(owned), null);
    assert.equal(Object.getPrototypeOf(owned.tickets[0]), null);
    assert.deepEqual(JSON.parse(JSON.stringify(owned)), expected);
    assert.deepEqual(JSON.parse(JSON.stringify(ledger)), expected);
    assert.equal(liveReads, 0);
    assert.equal(clockReads, 1);
    Object.defineProperty(ledger, 'workspace_id', { value: 'c'.repeat(64) });
    Object.defineProperty(ledger.tickets[0]!, 'ticket_id', { value: 'ticket-mutated-after-validation' });
    assert.deepEqual(JSON.parse(JSON.stringify(owned)), expected);
    Object.defineProperty(owned, 'revision', { value: 2 });
    assert.equal(owned.revision, 2);
    assert.equal(ledger.revision, 1);
  },
  async 'ledger capture failures reject without converting arbitrary thrown values'() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    let conversions = 0;

    const hostile = {
      [Symbol.toPrimitive]() {
        conversions++;
        throw new Error('capture failure must not be converted');
      },
    };

    const cyclic = {};
    Object.assign(cyclic, { self: cyclic });
    const failures: unknown[] = [cyclic, undefined, 1n];

    for (const failure of [null, undefined, hostile]) {
      failures.push(
        new Proxy(
          {},
          {
            getOwnPropertyDescriptor() {
              throw failure;
            },
            ownKeys() {
              return ['field'];
            },
          },
        ),
      );
    }

    type NestedEnvelopeValue = null | { child: NestedEnvelopeValue };

    let nested: NestedEnvelopeValue = null;

    for (let depth = 0; depth < 66; depth++) nested = { child: nested };
    failures.push(nested);

    for (const input of failures) {
      const result = expectReturned(() => validateCoordinationLedgerV1(input));
      assertLedgerRejection(result, 'SCHEMA_INVALID', '$');
      assert.equal(
        result.issues[0]!.message,
        'ledger record must match current CoordinationLedger/v1: canonical JSON input is invalid',
      );
    }

    assert.equal(conversions, 0);
  },
  async 'coordination ledger codec preserves typed ticket and claim records without mutation'() {
    const {
      coordinationComponentJson,
      coordinationLedgerDigest,
      coordinationLedgerJson,
      validateCoordinationLedgerV1,
    } = loadFreshEnvelopes();

    const ledger = coordinationLedgerFixture();
    const before = structuredClone(ledger);

    const validation = expectReturned(() => validateCoordinationLedgerV1(ledger));
    expect(validation).not.toBeNull();
    expect(validation).toBeTypeOf('object');
    expect(Array.isArray(validation.issues)).toBe(true);
    expect(validation).toMatchObject({ ok: true, ledger });
    const encoded = expectReturned(() => coordinationLedgerJson(ledger));
    expect(encoded).toBeTypeOf('string');
    expect(JSON.parse(encoded)).toEqual(ledger);

    const ticketBytes = expectReturned(() =>
      coordinationComponentJson({ ticket: ledger.tickets[0], claims: ledger.claims }),
    );

    expect(ticketBytes).toBeTypeOf('string');
    expect(JSON.parse(ticketBytes)).toEqual({ ticket: ledger.tickets[0], claims: ledger.claims });

    const digest = expectReturned(() => coordinationLedgerDigest(ledger));
    expect(digest).toBeTypeOf('string');
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).toBe(createHash('sha256').update(encoded).digest('hex'));

    const reorderedDigest = expectReturned(() =>
      coordinationLedgerDigest(Object.fromEntries(Object.entries(ledger).reverse())),
    );

    expect(reorderedDigest).toBeTypeOf('string');
    expect(reorderedDigest).toBe(digest);
    const changedDigest = expectReturned(() => coordinationLedgerDigest({ ...ledger, revision: 2 }));
    expect(changedDigest).toBeTypeOf('string');
    expect(changedDigest).not.toBe(digest);
    const invalid = { ...ledger, workspace_id: 'not-a-workspace-digest' };
    expect(() => coordinationLedgerJson(invalid)).toThrow(/coordination ledger rejected/);
    expect(() => coordinationLedgerDigest(invalid)).toThrow(/coordination ledger rejected/);
    expect(() => coordinationComponentJson({ missing: undefined })).toThrow();
    expect(() => coordinationComponentJson('component', 65)).toThrow('canonical JSON root depth invalid');
    const { MAX_CANONICAL_BYTES } = await import('../../src/contracts/public-ingress.js');
    const atByteLimit = '\n'.repeat(MAX_CANONICAL_BYTES / 2 - 1);
    const encodedAtByteLimit = expectReturned(() => coordinationComponentJson(atByteLimit));
    assert.equal(isStringValue(encodedAtByteLimit), true);
    assert.ok(encodedAtByteLimit === JSON.stringify(atByteLimit));
    assert.equal(Buffer.byteLength(encodedAtByteLimit), MAX_CANONICAL_BYTES);
    assert.throws(() => coordinationComponentJson(atByteLimit + '\n'), {
      message: 'coordination ledger byte budget exceeded',
    });
    expect(ledger).toEqual(before);

    const executionResource = 'execution:work-owner';

    const executionLedger = {
      ...ledger,
      tickets: ledger.tickets.map((ticket) => ({
        ...ticket,
        exclusive_resources: [executionResource],
        active_resources: [executionResource],
      })),
      claims: ledger.claims.map((claim) => ({ ...claim, resources: [executionResource] })),
    };

    const executionValidation = expectReturned(() => validateCoordinationLedgerV1(executionLedger));
    expectLedgerResult(executionValidation, true);
    const executionEncoded = expectReturned(() => coordinationLedgerJson(executionLedger));
    expect(executionEncoded).toBeTypeOf('string');
    const executionWire: unknown = JSON.parse(executionEncoded);
    expect(executionWire).toEqual(executionLedger);
  },
  async 'coordination ledger validates and emits the same captured Proxy image'() {
    const { coordinationLedgerJson } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    let liveReads = 0;
    let hookCalls = 0;

    const changing = new Proxy(ledger, {
      get(target, key, receiver) {
        if (key === 'revision') {
          liveReads += 1;

          return 999;
        }

        if (key === 'toJSON')
          return () => {
            hookCalls += 1;

            return {};
          };

        return readProperty(target, key, receiver);
      },
    });

    const encoded = expectReturned(() => coordinationLedgerJson(changing));
    expect(encoded).toBeTypeOf('string');
    expect(JSON.parse(encoded)).toEqual(ledger);
    expect(liveReads).toBe(0);
    expect(hookCalls).toBe(0);
  },
  async 'rejects an invalid captured ledger image even when live fields would pass'() {
    const { coordinationLedgerJson } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    let liveReads = 0;

    const input = new Proxy(ledger, {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

        if (key === 'next_sequence' && descriptor) return { ...descriptor, value: 0 };

        return descriptor;
      },
      get(target, key, receiver) {
        if (key === 'next_sequence') liveReads++;

        return readProperty(target, key, receiver);
      },
    });

    expect(() => coordinationLedgerJson(input)).toThrow('coordination ledger rejected:');
    expect(liveReads).toBe(0);
    expect(ledger.next_sequence).toBe(2);
  },
};
