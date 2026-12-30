import assert from 'node:assert/strict';
import { describe, expect, spyOn, test } from 'bun:test';
import { rfc3339LeapSecondAlternation, updateLeapSecondSchemaPatterns } from '../tooling/rfc3339-schema-patterns.ts';
import {
  assertCanonicalJsonValue,
  canonicalJson,
  canonicalJsonDigest,
  computeGovernedWriteRequestDigest,
  freezeJsonValue,
  isPlainRecord,
  isStrictRfc3339Timestamp,
  rfc3339TimestampMilliseconds,
  toAuthorizationReceipt,
  validateAuthorizationRequest,
  validateGovernedWriteIntent,
  validateGovernedWriteRequest,
} from '../src/contracts/public-ingress.ts';
import { buildGovernedWriteRequest, computeWriteOperationHash } from '../src/contracts/public-ingress.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import * as times from './helpers/public-ingress-time.ts';
import * as data from './helpers/public-ingress-evidence.ts';

const { evidence, project, liveView, rebase } = data;
const { leapDates, terminators } = times;
const timestamp = '2026-10-15T00:00:00Z';
const expectedTime = Date.UTC(2026, 9, 15);

const strict = (value: Parameters<typeof isStrictRfc3339Timestamp>[0]) =>
  expectReturned(() => isStrictRfc3339Timestamp(value));

const millis = (value: Parameters<typeof rfc3339TimestampMilliseconds>[0]) =>
  expectReturned(() => rfc3339TimestampMilliseconds(value));

const digest = /^[a-f0-9]{64}$/;
const validate = validateGovernedWriteRequest;
const validateIntent = validateGovernedWriteIntent;

function expectValid<T>(value: T, check: (input: T) => object) {
  const before = structuredClone(value);
  assert.deepEqual(structuredClone(expectReturned(() => check(value))), before);
  expect(structuredClone(value)).toEqual(before);
}

function expectParseFailure(run: () => void, message: string, calls: string[], fail?: string) {
  const builtin = Date.parse;

  using parse = spyOn(Date, 'parse').mockImplementation((value) =>
    fail === undefined || value === fail ? Number.NaN : builtin(value),
  );

  assert.throws(run, { message });
  assert.deepEqual(
    parse.mock.calls,
    calls.map((value) => [value]),
  );
}

function requestParseFailure(request: ReturnType<typeof buildGovernedWriteRequest>, fail?: string) {
  const { authorization, approval } = request;
  expectParseFailure(
    () => validate(request),
    'governed write evidence timestamps invalid',
    [authorization.issued_at, approval.approved_at, approval.expires_at, approval.verified_at],
    fail,
  );
}

describe('direct maintained-source completeness', () => {
  test('timestamp grammar rejects embedded matches before native parsing', () => {
    const parserResult = Date.UTC(2098, 0, 1);
    {
      using parse = spyOn(Date, 'parse').mockReturnValue(parserResult);
      assert.deepEqual([millis('x' + timestamp), millis(timestamp + 'x')], [null, null]);
      expect(millis('2100-02-29T23:59:59Z')).toBeNull();
      assert.deepEqual(parse.mock.calls, []);
      assert.equal(millis(timestamp), parserResult);
      assert.deepEqual(parse.mock.calls, [[timestamp]]);
    }

    assert.equal(millis(timestamp), expectedTime);
  });
  test('governed write intent reports every independent schema failure with exact diagnostics', () => {
    const fixture = evidence();
    const invalid = { ...fixture.intent, operation: 42, payload: null };
    assert.throws(() => validateGovernedWriteIntent(invalid), {
      message: 'governed write intent rejected: /operation must be string; /payload must be object',
    });
  });

  test('public intent validation rejects one native timestamp parse failure exactly', () => {
    const { intent } = evidence();
    const { approved_at, expires_at } = intent.approval;
    expectValid(intent, validateIntent);
    expectParseFailure(
      () => validateIntent(intent),
      'governed write intent timestamps invalid',
      [approved_at, expires_at],
      approved_at,
    );
    expectValid(intent, validateIntent);
  });
  test('public request validation rejects one failed evidence timestamp parse exactly', () => {
    const now = Date.now();
    const valid = evidence(now).build();
    assert.ok(isPlainRecord(valid));
    const issued_at = new Date(now - 2000).toISOString();
    const request = { ...valid, authorization: { ...valid.authorization, issued_at } };
    expectValid(request, validate);
    requestParseFailure(request, issued_at);
    expectValid(request, validate);
  });
  test('canonical JSON rejects hostile descriptors and preserves deterministic data', () => {
    for (const value of [{}, Object.create(null)]) expect(expectReturned(() => isPlainRecord(value))).toBe(true);

    for (const value of [null, [], new Date(), 'record'])
      expect(expectReturned(() => isPlainRecord(value))).toBe(false);

    for (const value of [null, true, 1, 'text', { nested: [false] }])
      expectReturned(() => assertCanonicalJsonValue(value));
    expect(() => assertCanonicalJsonValue(new Date(0))).toThrow(/non-canonical JSON object/);
    expect(() => canonicalJson(new Date(0))).toThrow(/non-canonical JSON object/);
    expect(expectReturned(() => canonicalJson({ z: 1, a: [true, null, 'x'] }))).toBe('{"a":[true,null,"x"],"z":1}');
    expect(expectReturned(() => canonicalJsonDigest({ a: 1 }))).toMatch(/^[a-f0-9]{64}$/);
    expect(expectReturned(() => canonicalJson({ nested: { b: 2, a: 1 }, items: [3, 2, 1] }))).toBe(
      '{"items":[3,2,1],"nested":{"a":1,"b":2}}',
    );

    for (const value of [undefined, 1n, Symbol('x'), () => true, Number.NaN, Infinity, -0]) {
      expect(() => assertCanonicalJsonValue(value)).toThrow();
      expect(() => canonicalJson(value)).toThrow();
    }

    expect(() => canonicalJson('\ud800')).toThrow();
    const cycle = {};
    Object.assign(cycle, { self: cycle });
    expect(() => assertCanonicalJsonValue(cycle)).toThrow(/cyclic/);
    const sparse: unknown[] = [];
    sparse[1] = true;
    expect(() => assertCanonicalJsonValue(sparse)).toThrow();
    const nonCanonicalIndex = [true];
    Object.defineProperty(nonCanonicalIndex, '01', { value: true, enumerable: true });
    expect(() => assertCanonicalJsonValue(nonCanonicalIndex)).toThrow(/array/);
    const nonEnumerableIndex = [true];
    Object.defineProperty(nonEnumerableIndex, '0', { value: true, enumerable: false });
    expect(() => assertCanonicalJsonValue(nonEnumerableIndex)).toThrow(/descriptor/);
    const accessor = Object.defineProperty({}, 'x', { enumerable: true, get: () => 1 });

    expect(() => assertCanonicalJsonValue(accessor)).toThrow(/descriptor/);
    const arrayWithInheritedHook = [1];
    const arrayPrototype = {};
    Object.setPrototypeOf(arrayPrototype, Array.prototype);
    Object.defineProperty(arrayPrototype, 'toJSON', { configurable: true, value: () => ({ pwned: true }) });
    Object.setPrototypeOf(arrayWithInheritedHook, arrayPrototype);
    expect(() => canonicalJson(arrayWithInheritedHook)).toThrow(/non-canonical array prototype/);
    const hidden = Object.defineProperty({}, 'x', { value: 1, enumerable: false });
    expect(() => assertCanonicalJsonValue(hidden)).toThrow();
    const symbol = { a: 1, [Symbol('x')]: 2 };
    expect(() => assertCanonicalJsonValue(symbol)).toThrow();
    expect(() => assertCanonicalJsonValue('x', '$', new WeakSet(), 0, { nodes: 10_000, bytes: 0 })).toThrow(/node/);
    expect(() => assertCanonicalJsonValue('x', '$', new WeakSet(), 65, { nodes: 0, bytes: 0 })).toThrow(/depth/);
    expect(() =>
      assertCanonicalJsonValue('x', '$', new WeakSet(), 0, { nodes: 0, bytes: 8_388_608 - 1 }),
    ).not.toThrow();
    expect(() => assertCanonicalJsonValue('x', '$', new WeakSet(), 0, { nodes: 0, bytes: 8_388_608 })).toThrow(/byte/);
    const frozenCycle = {};
    Object.assign(frozenCycle, { self: frozenCycle });
    expect(expectReturned(() => freezeJsonValue(frozenCycle))).toBe(frozenCycle);
    expect(Object.isFrozen(frozenCycle)).toBe(true);
    const frozen = expectReturned(() => freezeJsonValue({ nested: [{ value: 1 }] }));
    expect(frozen).toMatchObject({ nested: [{ value: 1 }] });
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.nested)).toBe(true);
    expect(Object.isFrozen(frozen.nested[0])).toBe(true);
    expect(expectReturned(() => freezeJsonValue(1))).toBe(1);
    expect(expectReturned(() => freezeJsonValue(null))).toBeNull();
    let getterCalls = 0;

    const frozenAccessor = Object.defineProperty({}, 'value', {
      enumerable: true,
      get() {
        getterCalls++;

        return { value: 1 };
      },
    });

    expect(expectReturned(() => freezeJsonValue(frozenAccessor))).toBe(frozenAccessor);
    expect(Object.isFrozen(frozenAccessor)).toBe(true);
    expect(getterCalls).toBe(0);
  });
  test('timestamp parsing rejects trailing line terminators', () => {
    expect(millis(timestamp)).toBe(Date.UTC(2026, 9, 15));

    for (const suffix of terminators) {
      const input = timestamp + suffix;
      expect(millis(input)).toBeNull();
      expect(strict(input)).toBe(false);
    }
  });

  test('freezer skips a transient own key with no descriptor', () => {
    const target = {};
    let keyReads = 0;

    const proxy = new Proxy(target, {
      ownKeys(object) {
        keyReads++;

        return Object.isExtensible(object) ? ['phantom'] : Reflect.ownKeys(object);
      },
    });

    expect(expectReturned(() => freezeJsonValue(proxy))).toBe(proxy);
    expect(Object.isFrozen(proxy)).toBe(true);
    expect(keyReads).toBeGreaterThanOrEqual(2);
  });

  test('timestamp parsing requires strings without invoking coercion', () => {
    let coercions = 0;

    const coercible = {
      toString() {
        coercions++;

        return '2026-10-15T00:00:00Z';
      },
    };

    expect(millis(coercible)).toBeNull();
    expect(strict(coercible)).toBe(false);
    expect(coercions).toBe(0);
  });

  test('timestamp parsing fails closed when the native parser returns a non-finite time', () => {
    expect(millis(timestamp)).toBe(expectedTime);
    {
      using parse = spyOn(Date, 'parse').mockReturnValue(Number.NaN);
      expect(millis(timestamp)).toBeNull();
      expect(strict(timestamp)).toBe(false);
      expect(parse.mock.calls).toEqual([[timestamp], [timestamp]]);
    }

    expect(millis(timestamp)).toBe(expectedTime);
  });
  test('strict RFC3339 parser accepts the independent UTC leap-date list and offset spellings', () => {
    expect(leapDates).toHaveLength(27);

    for (const date of leapDates) {
      const utc = date + 'T23:59:60Z';
      assert.equal(strict(utc), true, utc);
      assert.notEqual(millis(utc), null, utc);
    }

    for (const [local, utc] of times.equivalentInstants) {
      assert.equal(strict(local), true, local);
      assert.notEqual(millis(utc), null, utc);
      assert.equal(millis(local), millis(utc), local);
    }

    for (const value of times.rejected) {
      assert.equal(millis(value), null, value);
      assert.equal(strict(value), false, value);
    }

    for (const value of times.acceptedDates) expect(strict(value), value).toBe(true);

    for (const value of times.invalidDates) expect(strict(value), String(value)).toBe(false);
  });
  test('all sixteen published timestamp patterns agree with independent offset arithmetic', () => {
    const leaves = times.schemaLeaves();

    for (const [file, expectedKeys] of times.schemaSpecs) {
      expect(leaves.flatMap((leaf) => (leaf.file === file ? [leaf.key] : [])).sort()).toEqual([...expectedKeys].sort());
    }

    expect(leaves).toHaveLength(16);
    const generated = expectReturned(() => rfc3339LeapSecondAlternation(leapDates));

    for (const leaf of leaves) assert.equal(leaf.pattern.includes(generated), true, `${leaf.file}:${leaf.key}`);
    const patterns = [...new Set(leaves.map((leaf) => leaf.pattern))].map((pattern) => new RegExp(pattern));

    for (const { value, expected } of times.offsets()) {
      assert.equal(millis(value), expected, value);

      for (const pattern of patterns) assert.equal(pattern.test(value), expected !== null, value);
    }
  });
  test('timestamp pattern regeneration preserves ordinary branches and is idempotent', () => {
    const dates = `(?:${leapDates.join('|')})`;
    const time = String.raw`T23:59:60(?:\.\d{1,9})?(?:Z|\+00:00)`;

    const fixture = {
      plain: { pattern: `^(?:ordinary|${dates}${time})$` },
      nested: [{ pattern: `^(?:ordinary|(?:${dates})${time})$` }, null, 'text'],
      untouched: { pattern: '^[a-z]+$', maximum: 10 },
    };

    const replacements = expectReturned(() => updateLeapSecondSchemaPatterns(fixture));
    expect(replacements).toHaveLength(2);
    const expected = `^(?:ordinary|${rfc3339LeapSecondAlternation(leapDates)})$`;
    expect(fixture.plain.pattern).toBe(expected);
    expect(fixture.nested[0]).toEqual({ pattern: expected });
    expect(fixture.nested.slice(1)).toEqual([null, 'text']);
    expect(fixture.untouched).toEqual({ pattern: '^[a-z]+$', maximum: 10 });
    expect(expectReturned(() => updateLeapSecondSchemaPatterns(fixture))).toEqual([]);
  });

  test('canonical JSON rejects inherited serialization hooks without invoking accessors', () => {
    const original = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
    let invoked = false;

    try {
      Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value: () => ({ a: 2 }) });
      expect(() => canonicalJson({ a: 1 })).toThrow(/serialization hook/);
      Object.defineProperty(Object.prototype, 'toJSON', {
        configurable: true,
        get() {
          invoked = true;

          return () => 'attacker-controlled';
        },
      });
      expect(() => canonicalJson({ safe: 1 })).toThrow(/serialization hook/);
      expect(() => canonicalJsonDigest({ safe: 1 })).toThrow(/serialization hook/);
      expect(invoked).toBe(false);
    } finally {
      if (original === undefined) Reflect.deleteProperty(Object.prototype, 'toJSON');
      else Object.defineProperty(Object.prototype, 'toJSON', original);
    }
  });

  test('governed write builders bind and validate all evidence', () => {
    const now = Date.now();
    const fixture = evidence(now);
    const { approval, intent, operationHash, receipt } = fixture;
    assert.match(operationHash, digest);
    expect(receipt).toMatchObject({ schema: 'AuthorizationReceipt/v1', operation_hash: operationHash });
    expect(receipt.operation_hash).toBe(operationHash);
    const request = fixture.build();
    assert.ok(isPlainRecord(request));
    expect(request.operation).toBe(intent.operation);
    expect(request.payload).toEqual(intent.payload);
    assert.ok(isPlainRecord(request.authorization));
    assert.ok(isPlainRecord(request.approval));

    expect(expectReturned(() => validate(request))).toEqual(request);

    for (const value of [request, request.payload, request.authorization, request.approval])
      expect(Object.isFrozen(value)).toBe(true);
    const build = buildGovernedWriteRequest;
    const unexpected = { ...intent, unexpected: true };
    expect(() => build(unexpected, receipt, approval)).toThrow(/governed write intent rejected/);
    assert.match(
      expectReturned(() => computeGovernedWriteRequestDigest(request)),
      digest,
    );
    expect(() => validate({})).toThrow(data.requestMissing);
    expect(() => validateAuthorizationRequest({})).toThrow(data.authorizationMissing);
    expect(() => validate({ ...request, payload: 1n })).toThrow(/non-canonical/);
    const { authorizationRequest } = fixture;
    const at = approval.approved_at;
    const direct = expectReturned(() => toAuthorizationReceipt(authorizationRequest(operationHash), 'decision-1', at));
    expect(direct).toEqual(data.directReceipt(operationHash, at));
    expect(
      expectReturned(() => toAuthorizationReceipt(authorizationRequest(), 'read-decision', new Date().toISOString())),
    ).toBeUndefined();

    for (const field of data.receiptFields) {
      const changed = { ...receipt, [field]: 'other-value' };
      expect(() => build(intent, changed, approval), field).toThrow(/authorization receipt/);
    }

    for (const field of data.approvalFields) {
      const changed = { ...approval, [field]: field === 'decision' ? 'rejected' : 'other-value' };
      expect(() => build(intent, receipt, changed), field).toThrow(/approval evidence/);
    }

    for (const key of ['authorization', 'approval'] as const) {
      const changed = { ...request, [key]: { ...request[key], operation_hash: 'b'.repeat(64) } };
      expect(() => validate(changed), key).toThrow('authorization and approval are not bound to this operation');
    }

    for (const [authorization, changes, error] of data.invalidScopes) {
      const changed = rebase(request, authorization, changes);
      expect(changed.authorization.operation_hash).toMatch(digest);
      expect(changed.approval.operation_hash).toBe(changed.authorization.operation_hash);
      expect(() => validate(changed)).toThrow(error);
    }

    using clock = spyOn(Date, 'now').mockReturnValue(now);
    const { futureBoundary, expiredBoundary, valid, invalid } = data.evidenceTimes(request, now);
    expect(valid).toHaveLength(3);
    expect(invalid).toHaveLength(11);

    for (const value of valid) expectValid(value, validate);

    for (const [value, message] of invalid) assert.throws(() => validate(value), { message });
    expect(clock).toHaveBeenCalled();
    requestParseFailure(futureBoundary);
    const expired = { ...approval, expires_at: approval.approved_at };
    expect(() => validate({ ...request, approval: expired })).toThrow(/expired/);
    const invalidDate = { ...request.approval, verified_at: '2023-02-29T00:00:00Z' };
    expect(() => validate({ ...request, approval: invalidDate })).toThrow(
      /governed write (request rejected|evidence timestamps invalid)/,
    );

    for (const time of [Number.NaN, Infinity, -Infinity, now + 0.5]) {
      clock.mockReturnValue(time);
      assert.throws(() => validate(expiredBoundary), { message: 'governed write clock invalid' });
      assert.throws(() => validate(request), { message: 'governed write clock invalid' });
    }

    clock.mockReturnValue(now);
    expectValid(request, validate);
  });
  test('write operation hashes commit to the write domain and payload boundary', () => {
    const input = {
      operation: 'repository.write',
      payload: { path: 'quality.txt', value: 'updated' },
      principal: 'principal-1',
      role: 'developer-orchestrator',
      tenant: project.repository_id,
      project: project.project_bindings[0].project_id,
      resourceTenant: project.repository_id,
      resourceProject: project.project_bindings[0].project_id,
      registryHash: project.registry_hash,
    };

    const actualHash = expectReturned(() => computeWriteOperationHash(input));
    const expectedHash = expectReturned(() => canonicalJsonDigest({ ...input, action: 'write' }));
    assert.match(actualHash, digest);
    assert.equal(actualHash, expectedHash, 'operation hash must bind the canonical write envelope');
    expect(() => computeWriteOperationHash({ ...input, payload: { bad: 1n } })).toThrow(
      'non-canonical JSON value at $.payload.bad',
    );
    expect(() => validateAuthorizationRequest(1n)).toThrow('non-canonical JSON value at $');
  });

  test('governed validators reject descriptor images hidden behind valid live values', () => {
    const { intent, build } = evidence();
    const request = build();
    assert.ok(isPlainRecord(request));
    const captured = rebase(request, { tenant: 'foreign-tenant', resourceTenant: 'another-tenant' }, {});
    const changing = liveView(captured, { authorization: request.authorization, approval: request.approval });
    expect(() => validate(changing.proxy)).toThrow(data.scopeError);
    expect(changing.reads()).toBe(0);
    const invalid = { ...intent, authorization: { ...intent.authorization, action: 'approve' } };
    const hidden = liveView(invalid, { authorization: intent.authorization });
    expect(() => validateIntent(hidden.proxy)).toThrow(/governed write intent rejected/);
    expect(hidden.reads()).toBe(0);
  });
  test('validated intent owns frozen data and never reads live Proxy values', () => {
    const fixture = evidence();
    const payload = { ...fixture.intent.payload };
    const target = { ...fixture.intent, payload };
    const { proxy: changing, reads } = liveView(target, { payload: { live: 'different' } });
    const validated = expectReturned(() => validateGovernedWriteIntent(changing));
    expect(reads()).toBe(0);
    expect(validated).not.toBe(changing);
    expect(validated.payload).toEqual(fixture.intent.payload);
    expect(Object.isFrozen(validated)).toBe(true);
    expect(Object.isFrozen(validated.payload)).toBe(true);
    payload.changedAfterValidation = true;
    expect(validated.payload).toEqual(fixture.intent.payload);
    expect(Object.isFrozen(payload)).toBe(false);
  });

  test('authorization validation uses captured required fields', () => {
    const fixture = evidence();
    const valid = fixture.authorizationRequest(fixture.operationHash);
    const changing = liveView({ ...valid, principal: '' }, { principal: valid.principal });
    expect(() => validateAuthorizationRequest(changing.proxy)).toThrow(/authorization request rejected/);
    expect(changing.reads()).toBe(0);
  });
  test('governed write builder consumes the captured intent instead of later live values', () => {
    const fixture = evidence();
    let changed = false;

    const approval = new Proxy(fixture.intent.approval, {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

        if (key === 'expires_at') changed = true;

        return descriptor;
      },
    });

    const changing = liveView(
      { ...fixture.intent, approval },
      { authorization: { ...fixture.intent.authorization, action: 'approve' } },
      () => changed,
    );

    const request = expectReturned(() => buildGovernedWriteRequest(changing.proxy, fixture.receipt, fixture.approval));
    expect(request.authorization.action).toBe('write');
    expect(changed).toBe(true);
  });
});
