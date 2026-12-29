import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import {
  MAX_CANONICAL_BYTES,
  MAX_CANONICAL_DEPTH,
  MAX_CANONICAL_NODES,
  type CanonicalJsonValue,
  assertCanonicalJsonValue,
  canonicalJson,
  canonicalJsonAtDepth,
  canonicalJsonComponents,
  canonicalJsonDigest,
  canonicalJsonImageWithNodeLimit,
  optionalCanonicalJsonDigest,
  canonicalJsonWithNodeLimit,
  isCanonicalJsonNumber,
  isPlainRecord,
} from '../src/contracts/canonical-json-core.ts';
import { observedGetter, withRestoredOwnProperty } from './helpers/canonical-properties.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import { readTargetProperty } from './helpers/linux-simulation-observation.ts';

function expectCanonicalFailure(operation: () => void): void {
  expect(operation).toThrow();
}

describe('canonical JSON core contract', () => {
  test('canonicalizes accepted JSON values and hashes the exact wire bytes', () => {
    const value = { z: [true, null, 'é'], a: { second: 2, first: 1 } };
    const encoded = '{"a":{"first":1,"second":2},"z":[true,null,"é"]}';
    expect(canonicalJson(value)).toBe(encoded);
    expect(canonicalJsonDigest(value)).toBe(createHash('sha256').update(encoded).digest('hex'));
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expectCanonicalFailure(() => canonicalJson(-0));
    expect(canonicalJsonAtDepth({ item: 1 }, 8)).toBe('{"item":1}');
  });

  test('fails closed when the canonical serializer returns no output', () => {
    expect(canonicalJson(17)).toBe('17');
    const originalStringify = JSON.stringify;
    let injectedCalls = 0;

    const failure = withRestoredOwnProperty(JSON, 'stringify', () => {
      Object.defineProperty(JSON, 'stringify', {
        configurable: true,
        writable: true,
        value(value: CanonicalJsonValue) {
          if (value === 17) {
            injectedCalls += 1;

            return undefined;
          }

          return originalStringify(value);
        },
      });

      try {
        canonicalJson(17);
      } catch (error: unknown) {
        return error;
      }

      return undefined;
    });

    expect(injectedCalls).toBe(1);
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('captured serializer failure was not an Error');
    expect(failure.message).toBe('canonical JSON serializer returned no output');
    expect(canonicalJson(17)).toBe('17');
  });

  test('serializes the descriptor image of Proxies without invoking proxy get or toJSON traps', () => {
    let valueGets = 0;
    let hookCalls = 0;

    const input = new Proxy(
      { value: 1 },
      {
        get(target, key, receiver) {
          if (key === 'value') {
            valueGets += 1;

            return 2;
          }

          if (key === 'toJSON')
            return () => {
              hookCalls += 1;

              return {};
            };

          return readTargetProperty(target, key, receiver);
        },
      },
    );

    expect(expectReturned(() => canonicalJson(input))).toBe('{"value":1}');
    expect(valueGets).toBe(0);
    expect(hookCalls).toBe(0);

    const nullRecord: unknown = Object.assign(Object.create(null), {
      ['__proto__']: { safe: true },
      constructor: 7,
      toJSON: { data: true },
    });

    if (!isPlainRecord(nullRecord) || Reflect.getPrototypeOf(nullRecord) !== null)
      throw new Error('null-record fixture has an unexpected shape');

    const nullRecordJson = '{"__proto__":{"safe":true},"constructor":7,"toJSON":{"data":true}}';
    expect(expectReturned(() => canonicalJson(nullRecord))).toBe(nullRecordJson);
    const capturedRecord = canonicalJsonImageWithNodeLimit(nullRecord, 0, MAX_CANONICAL_NODES);
    expect(capturedRecord.json).toBe(nullRecordJson);
    expect(Object.getPrototypeOf(capturedRecord.image)).toBeNull();

    for (const [key, value] of Object.entries(nullRecord))
      expect(Object.getOwnPropertyDescriptor(capturedRecord.image, key)).toEqual({
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    const shared = { leaf: 1 };
    expect(expectReturned(() => canonicalJson([shared, shared]))).toBe('[{"leaf":1},{"leaf":1}]');
    const capturedArray = expectReturned(() => canonicalJsonImageWithNodeLimit([1], 0, MAX_CANONICAL_NODES));
    expect(capturedArray).toBeInstanceOf(Object);
    const arrayImage = capturedArray.image;
    expect(Array.isArray(arrayImage)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(arrayImage, 'toJSON')).toBeUndefined();
  });

  test('captures dense Proxy arrays and preserves ordinary toJSON data fields', () => {
    let liveReads = 0;
    let hooks = 0;

    const input = new Proxy([1, { toJSON: 7 }], {
      ownKeys(target) {
        return Reflect.ownKeys(target).reverse();
      },
      get(_target, key) {
        liveReads++;

        if (key === 'toJSON')
          return () => {
            hooks++;

            return [];
          };

        return 'unvalidated live value';
      },
    });

    const encoded = expectReturned(() => canonicalJson(input));
    expect(encoded).toBe('[1,{"toJSON":7}]');
    expect(liveReads).toBe(0);
    expect(hooks).toBe(0);
    const decoded: unknown = JSON.parse(encoded);
    expect(expectReturned(() => canonicalJson(decoded))).toBe(encoded);
  });

  test('composes the validated envelope without re-reading children or array length', () => {
    const array = [1, 2];

    const input = new Proxy(array, {
      ownKeys: (target) => Reflect.ownKeys(target).reverse(),
      get() {
        throw new Error('unexpected live array read');
      },
    });

    const record = { a: 1, b: 2 };

    const encode: Parameters<typeof canonicalJsonComponents>[2] = (value) => {
      record.b = 9;
      array[1] = 9;

      return canonicalJson(value);
    };

    expect(canonicalJsonComponents(record, 0, encode)).toBe('{"a":1,"b":2}');
    array[1] = 2;
    expect(canonicalJsonComponents(input, 0, encode)).toBe('[1,2]');

    let calls = 0;
    const invalid = Object.defineProperty({ a: 1 }, 'b', { value: 2 });

    expect(() => canonicalJsonComponents(invalid, 0, () => String(++calls))).toThrow(
      'non-canonical property descriptor',
    );
    expect(calls).toBe(0);
  });

  test('rejects a borrowed array length descriptor without coercing it', () => {
    let coercions = 0;

    const length = {
      [Symbol.toPrimitive]() {
        coercions++;

        return 1;
      },
    };

    const input = new Proxy([1], {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

        return key === 'length' && descriptor ? { ...descriptor, value: length } : descriptor;
      },
    });

    expect(() => canonicalJson(input)).toThrow('non-canonical array length');
    expect(coercions).toBe(0);
  });

  test('captured images do not inherit alternating Proxy prototypes', () => {
    let prototypeReads = 0;
    const alternate = { inheritedOnly: true };

    const input = new Proxy(
      { value: 1 },
      {
        getPrototypeOf() {
          prototypeReads += 1;

          return prototypeReads === 1 ? Reflect.getPrototypeOf({}) : alternate;
        },
      },
    );

    const captured = expectReturned(() => canonicalJsonImageWithNodeLimit(input, 0, MAX_CANONICAL_NODES));
    expect(captured).toBeInstanceOf(Object);
    expect(captured.json).toBe('{"value":1}');
    expect(captured.image).toBeTypeOf('object');
    expect(captured.image).not.toBeNull();

    if (!isPlainRecord(captured.image)) throw new Error('captured image is not a plain record');
    expect(Object.getPrototypeOf(captured.image)).toBe(null);
    expect('inheritedOnly' in captured.image).toBe(false);
  });

  test('shadows late inherited toJSON hooks only during canonical serialization', () => {
    type Prototype = typeof Object.prototype;

    function checkLateHook(prototype: Prototype, forge: () => CanonicalJsonValue, wrap: boolean, expected: string) {
      let hookCalls = 0;

      const input = new Proxy(
        { value: 1 },
        {
          ownKeys(target) {
            Object.defineProperty(prototype, 'toJSON', {
              configurable: true,
              writable: true,
              value() {
                hookCalls += 1;

                return forge();
              },
            });

            return Reflect.ownKeys(target);
          },
        },
      );

      const encoded = withRestoredOwnProperty(prototype, 'toJSON', () =>
        expectReturned(() => canonicalJson(wrap ? [input] : input)),
      );

      expect(encoded).toBe(expected);
      expect(hookCalls).toBe(0);
    }

    checkLateHook(Array.prototype, () => ['forged'], true, '[{"value":1}]');
    checkLateHook(Object.prototype, () => ({ forged: true }), true, '[{"value":1}]');
    checkLateHook(Object.prototype, () => ({}), false, '{"value":1}');
  });

  test('accepts safe canonical numbers and rejects negative zero, unsafe integers, and non-finite values', () => {
    for (const value of [0, 1, -1, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 0.25]) {
      expect(isCanonicalJsonNumber(value)).toBe(true);
      expect(() => assertCanonicalJsonValue(value)).not.toThrow();
    }

    for (const value of [-0, Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1, NaN, Infinity, -Infinity]) {
      expect(isCanonicalJsonNumber(value)).toBe(false);
      expectCanonicalFailure(() => canonicalJson(value));
    }

    for (const value of [undefined, 1n, Symbol('value'), () => 1]) expectCanonicalFailure(() => canonicalJson(value));
  });

  test('maps absent optional values to null and hashes present canonical values', () => {
    for (const absent of [null, undefined, false, 0, -0, 0n, NaN, '']) {
      expect(optionalCanonicalJsonDigest(absent)).toBeNull();
    }

    expect(optionalCanonicalJsonDigest({ b: 2, a: 1 })).toBe(
      createHash('sha256').update('{"a":1,"b":2}').digest('hex'),
    );
    expect(optionalCanonicalJsonDigest([])).toBe(createHash('sha256').update('[]').digest('hex'));
    expect(optionalCanonicalJsonDigest(true)).toBe(createHash('sha256').update('true').digest('hex'));

    for (const invalid of [Infinity, 1n, Symbol('value'), new Date(0)]) {
      expectCanonicalFailure(() => optionalCanonicalJsonDigest(invalid));
    }

    const getter = { calls: 0 };
    const accessor = Object.defineProperty({}, 'value', observedGetter(getter));
    expectCanonicalFailure(() => optionalCanonicalJsonDigest(accessor));
    expect(getter.calls).toBe(0);
  });

  test('accepts plain and null-prototype records only', () => {
    expect(() => isPlainRecord(undefined)).not.toThrow();
    expect(isPlainRecord(undefined)).toBe(false);
    expect(isPlainRecord({})).toBe(true);
    expect(isPlainRecord(Object.assign(Object.create(null), { a: 1 }))).toBe(true);
    expect(isPlainRecord(null)).toBe(false);
    expect(isPlainRecord([])).toBe(false);
    expect(isPlainRecord(Object.create({ inherited: true }))).toBe(false);
    expectCanonicalFailure(() => canonicalJson(Object.create({ inherited: true })));
    expectCanonicalFailure(() => canonicalJson(new Date(0)));
  });

  test('rejects accessors, hidden properties, symbols, and unsafe toJSON hooks without invoking them', () => {
    const getter = { calls: 0 };
    let toJSONCalls = 0;
    const accessor = Object.defineProperty({}, 'value', observedGetter(getter));
    expectCanonicalFailure(() => canonicalJson(accessor));
    const hidden = Object.defineProperty({}, 'value', { enumerable: false, value: 1 });
    expectCanonicalFailure(() => canonicalJson(hidden));
    const setterOnly = {};
    Object.defineProperty(setterOnly, 'value', {
      enumerable: true,
      set() {
        getter.calls += 1;
      },
    });
    expectCanonicalFailure(() => canonicalJson(setterOnly));
    const symbolKey = { [Symbol('private')]: 1 };
    expectCanonicalFailure(() => canonicalJson(symbolKey));
    const hookedAccessor = {};
    Object.defineProperty(hookedAccessor, 'toJSON', {
      get() {
        toJSONCalls += 1;

        return () => ({});
      },
    });
    expectCanonicalFailure(() => canonicalJson(hookedAccessor));

    const method = {
      toJSON() {
        toJSONCalls += 1;

        return {};
      },
    };

    expectCanonicalFailure(() => canonicalJson(method));

    const hookedArray = () =>
      Object.defineProperty([1], 'toJSON', {
        value() {
          toJSONCalls += 1;

          return [];
        },
      });

    const direct = hookedArray();
    expectCanonicalFailure(() => canonicalJson(direct));
    const component = hookedArray();
    expectCanonicalFailure(() => canonicalJsonComponents(component, 0, () => '1'));
    const arrayAccessor = Object.defineProperty([], '0', observedGetter(getter));
    expectCanonicalFailure(() => canonicalJson(arrayAccessor));
    expect(getter.calls).toBe(0);
    expect(toJSONCalls).toBe(0);
  });

  test('rejects sparse arrays, extra array properties, and custom array prototypes', () => {
    const sparse: unknown[] = [];
    sparse.length = 1;
    expectCanonicalFailure(() => canonicalJson(sparse));
    const extra = Object.defineProperty([1], 'label', { enumerable: true, value: 'x' });
    expectCanonicalFailure(() => canonicalJson(extra));
    const customPrototype = [1];
    Object.setPrototypeOf(customPrototype, { custom: true });
    expectCanonicalFailure(() => canonicalJson(customPrototype));
    const symbolArray = Object.defineProperty([1], Symbol('extra'), { enumerable: true, value: 2 });
    expectCanonicalFailure(() => canonicalJson(symbolArray));
    expect(canonicalJson([1, 2])).toBe('[1,2]');
  });

  test('rejects cyclic arrays and records while allowing shared acyclic children', () => {
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicRecord = {};
    Object.assign(cyclicRecord, { self: cyclicRecord });
    expectCanonicalFailure(() => canonicalJson(cyclicArray));
    expectCanonicalFailure(() => canonicalJson(cyclicRecord));
    const shared = { value: 1 };
    expect(canonicalJson([shared, shared])).toBe('[{"value":1},{"value":1}]');
  });

  test('enforces safe root depths, depth limits, node limits, and byte bounds', () => {
    expect(canonicalJsonAtDepth(null, 0)).toBe('null');
    expect(canonicalJsonAtDepth(null, MAX_CANONICAL_DEPTH)).toBe('null');

    for (const depth of [-1, MAX_CANONICAL_DEPTH + 1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expectCanonicalFailure(() => canonicalJsonAtDepth(null, depth));
    }

    expect(canonicalJsonWithNodeLimit([1], 0, 2)).toBe('[1]');
    expectCanonicalFailure(() => canonicalJsonWithNodeLimit([1], 0, 1));
    expectCanonicalFailure(() => canonicalJsonWithNodeLimit(null, 0, 0));
    expectCanonicalFailure(() => canonicalJsonWithNodeLimit(null, 0, 1.5));
    expect(MAX_CANONICAL_NODES).toBe(10_000);
    expect(MAX_CANONICAL_BYTES).toBe(8_388_608);
    expect(() => assertCanonicalJsonValue('é')).not.toThrow();
    expect(() => assertCanonicalJsonValue('x'.repeat(MAX_CANONICAL_BYTES))).not.toThrow();
    expectCanonicalFailure(() => assertCanonicalJsonValue('x'.repeat(MAX_CANONICAL_BYTES + 1)));
    expectCanonicalFailure(() => assertCanonicalJsonValue({ ['k'.repeat(MAX_CANONICAL_BYTES + 1)]: null }));
    const tooDeep = { child: { child: null } };
    expectCanonicalFailure(() => canonicalJsonAtDepth(tooDeep, MAX_CANONICAL_DEPTH - 1));
    expect(canonicalJson(Array.from({ length: MAX_CANONICAL_NODES - 1 }, () => null)).length).toBeGreaterThan(0);
    expectCanonicalFailure(() => canonicalJson(Array.from({ length: MAX_CANONICAL_NODES }, () => null)));
  });

  test('composes sorted object and dense array envelopes with exact byte limits', () => {
    const encode: Parameters<typeof canonicalJsonComponents>[2] = (child, depth, key) => {
      expect(depth).toBe(4);
      expect(key).toBeTypeOf('string');

      return canonicalJson(child);
    };

    expect(canonicalJsonComponents({ z: 2, a: 1 }, 3, encode)).toBe('{"a":1,"z":2}');
    expect(canonicalJsonComponents([1, 2], 3, encode)).toBe('[1,2]');
    expect(canonicalJsonComponents({}, 0, () => '')).toBe('{}');
    expect(canonicalJson({})).toBe('{}');
    expectCanonicalFailure(() => canonicalJsonComponents(Object.create({ inherited: true }), 0, () => '1'));
    expect(canonicalJsonComponents([], 0, () => '')).toBe('[]');
    expect(canonicalJsonComponents({ ї: 1 }, 0, () => '1', 8)).toBe('{"ї":1}');
    expectCanonicalFailure(() => canonicalJsonComponents({ ї: 1 }, 0, () => '1', 7));
    expectCanonicalFailure(() => canonicalJsonComponents([1, 2], 0, () => '1', 1));
    expectCanonicalFailure(() => canonicalJsonComponents('x', 0, () => 'x'));
    expectCanonicalFailure(() => canonicalJsonComponents({ [Symbol('s')]: 1 }, 0, () => '1'));
    expectCanonicalFailure(() =>
      canonicalJsonComponents(
        {
          get x() {
            throw new Error('getter ran');
          },
        },
        0,
        () => '1',
      ),
    );
    const componentWithCustomPrototype = [1];
    Object.setPrototypeOf(componentWithCustomPrototype, {});
    expectCanonicalFailure(() => canonicalJsonComponents(componentWithCustomPrototype, 0, () => '1'));
    const sparse: unknown[] = [];
    sparse.length = 1;
    expectCanonicalFailure(() => canonicalJsonComponents(sparse, 0, () => '1'));

    const hooked = {
      toJSON() {
        throw new Error('toJSON ran');
      },
    };

    expectCanonicalFailure(() => canonicalJsonComponents(hooked, 0, () => '1'));
  });

  test('preserves independent per-ingress node limits when composing large components', () => {
    const component = Array.from({ length: 5_000 }, () => null);
    const encoded = canonicalJsonComponents({ left: component, right: component }, 0, (child) => canonicalJson(child));
    expect(encoded.startsWith('{"left":[')).toBe(true);
    expect(encoded.endsWith(']}')).toBe(true);
    expect(canonicalJsonWithNodeLimit(component, 0, 5_001).length).toBeGreaterThan(5_000);
    expectCanonicalFailure(() => canonicalJsonWithNodeLimit(component, 0, 5_000));
  });
});
