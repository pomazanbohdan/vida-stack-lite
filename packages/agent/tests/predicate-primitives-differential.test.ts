/* oxlint-disable anti-slop/no-runtime-typeof -- differential oracle: inline typeof expressions are the reference implementations under test */
import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { assertProperty } from './helpers/assert-property.ts';
import { parameters } from './helpers/fuzz-boundary.ts';
import {
  isBigIntValue,
  isBooleanValue,
  hasExactKeys,
  isFunctionValue,
  isNumberValue,
  isObjectValue,
  isStringValue,
  isSymbolValue,
  isUndefinedValue,
  joinedKeysMatch,
} from '../src/contracts/predicate-primitives.ts';

const runs = { ...parameters, numRuns: Number(process.env.FAST_CHECK_NUM_RUNS ?? 100) };

const payloadArb = fc.oneof(
  fc.jsonValue(),
  fc.double(),
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(10n),
  fc.constant(Symbol('spike')),
  fc.constant(() => 1),
  fc.constant({ nested: [1, 'a', null] }),
  fc.boolean(),
  fc.string(),
);

describe('predicate primitives differential equivalence', () => {
  test('isStringValue === inline typeof string', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isStringValue(x) === (typeof x === 'string')),
      runs,
    );
  });
  test('isBooleanValue === inline typeof boolean', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isBooleanValue(x) === (typeof x === 'boolean')),
      runs,
    );
  });
  test('isUndefinedValue === inline typeof undefined', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isUndefinedValue(x) === (typeof x === 'undefined')),
      runs,
    );
  });
  test('isNumberValue === inline typeof number (NaN/Infinity pass)', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isNumberValue(x) === (typeof x === 'number')),
      runs,
    );
    expect(isNumberValue(Number.NaN)).toBe(true);
    expect(isNumberValue(Number.POSITIVE_INFINITY)).toBe(true);
  });
  test('isFunctionValue === inline typeof function', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isFunctionValue(x) === (typeof x === 'function')),
      runs,
    );
  });
  test('isBigIntValue === inline typeof bigint', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isBigIntValue(x) === (typeof x === 'bigint')),
      runs,
    );
  });
  test('isSymbolValue === inline typeof symbol', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isSymbolValue(x) === (typeof x === 'symbol')),
      runs,
    );
  });
  test('isObjectValue === inline typeof object (null/arrays pass)', () => {
    assertProperty(
      fc.property(payloadArb, (x) => isObjectValue(x) === (typeof x === 'object')),
      runs,
    );
    expect(isObjectValue(null)).toBe(true);
    expect(isObjectValue([])).toBe(true);
  });
  test('joinedKeysMatch stays weaker than hasExactKeys for a key holding the separator', () => {
    const merged = { 'digest,revision': 1 };
    expect(joinedKeysMatch(merged, ['revision', 'digest'], ',')).toBe(true);
    expect(joinedKeysMatch(merged, ['revision', 'digest'], '|')).toBe(false);
    expect(hasExactKeys(merged, ['revision', 'digest'])).toBe(false);
    expect(joinedKeysMatch({ revision: 1, digest: 2 }, ['revision', 'digest'], '|')).toBe(true);
    expect(joinedKeysMatch({ revision: 1 }, ['revision', 'digest'], ',')).toBe(false);
  });
});
