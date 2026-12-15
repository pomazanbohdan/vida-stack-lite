/* oxlint-disable anti-slop/no-runtime-typeof -- differential oracle: inline typeof expressions are the reference implementations under test */
import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import {
  isBigIntValue,
  isBooleanValue,
  isFunctionValue,
  isNumberValue,
  isObjectValue,
  isStringValue,
  isSymbolValue,
  isUndefinedValue,
} from '../src/contracts/predicate-primitives.ts';

const payloadArb = fc.oneof(
  fc.jsonValue(),
  fc.double(),
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(10n),
  fc.constant(Symbol('spike')),
  fc.constant(() => 1),
  fc.constant({ nested: [1, 'a', null] }),
);

describe('predicate primitives differential equivalence', () => {
  test('isStringValue === inline typeof string', () => {
    fc.assert(fc.property(payloadArb, (x) => isStringValue(x) === (typeof x === 'string')));
  });
  test('isBooleanValue === inline typeof boolean', () => {
    fc.assert(fc.property(payloadArb, (x) => isBooleanValue(x) === (typeof x === 'boolean')));
  });
  test('isUndefinedValue === inline typeof undefined', () => {
    fc.assert(fc.property(payloadArb, (x) => isUndefinedValue(x) === (typeof x === 'undefined')));
  });
  test('isNumberValue === inline typeof number (NaN/Infinity pass)', () => {
    fc.assert(fc.property(payloadArb, (x) => isNumberValue(x) === (typeof x === 'number')));
    expect(isNumberValue(Number.NaN)).toBe(true);
    expect(isNumberValue(Number.POSITIVE_INFINITY)).toBe(true);
  });
  test('isFunctionValue === inline typeof function', () => {
    fc.assert(fc.property(payloadArb, (x) => isFunctionValue(x) === (typeof x === 'function')));
  });
  test('isBigIntValue === inline typeof bigint', () => {
    fc.assert(fc.property(payloadArb, (x) => isBigIntValue(x) === (typeof x === 'bigint')));
  });
  test('isSymbolValue === inline typeof symbol', () => {
    fc.assert(fc.property(payloadArb, (x) => isSymbolValue(x) === (typeof x === 'symbol')));
  });
  test('isObjectValue === inline typeof object (null/arrays pass)', () => {
    fc.assert(fc.property(payloadArb, (x) => isObjectValue(x) === (typeof x === 'object')));
    expect(isObjectValue(null)).toBe(true);
    expect(isObjectValue([])).toBe(true);
  });
});
