import { expect, test } from 'bun:test';
import { exactKeys } from '../bin/run-request-fields.ts';
import {
  SHA256_HEX,
  sha256Hex,
  stableVersionParts,
  LOOSE_VERSION,
  hasPositiveStateVersionFields,
  hasSafeStateVersionFields,
  hasUnhashedStateVersionFields,
  hasUncheckedStateVersionFields,
  hasCoercedPositiveStateVersionFields,
} from '../src/contracts/check-primitives.ts';

test('digest and version rules keep their separate strictness', () => {
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  expect(sha256Hex('abc')).toBe(expected);
  expect(sha256Hex(new Uint8Array([97, 98, 99]))).toBe(expected);
  expect(SHA256_HEX.test('a'.repeat(64))).toBe(true);

  for (const digest of ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), `${'a'.repeat(64)}\n`])
    expect(SHA256_HEX.test(digest)).toBe(false);
  expect(stableVersionParts('0.1.' + Number.MAX_SAFE_INTEGER)).toEqual([0, 1, Number.MAX_SAFE_INTEGER]);
  expect(stableVersionParts('0.1.20')).toEqual([0, 1, 20]);

  for (const version of ['01.2.3', '1.2', '1.2.3-rc', '-1.2.3', `${Number.MAX_SAFE_INTEGER + 1}.0.0`])
    expect(stableVersionParts(version)).toBeNull();
  expect(LOOSE_VERSION.test('01.2.3')).toBe(true);
  expect(LOOSE_VERSION.test('1.2.3-rc')).toBe(false);
});

test('the weak exact-key rule ignores symbol and hidden keys and never invokes a getter', () => {
  let reads = 0;
  const getter = Object.defineProperty({}, 'revision', { enumerable: true, get: () => (reads += 1) });
  const hidden = Object.defineProperty({ revision: 1 }, 'hidden', { value: 1 });

  for (const value of [{ revision: 1 }, { revision: 1, [Symbol('extra')]: 1 }, hidden, getter])
    expect(exactKeys(value, ['revision'])).toBe(true);

  for (const value of [null, [1], {}, { revision: 1, extra: 1 }]) expect(exactKeys(value, ['revision'])).toBe(false);
  expect(reads).toBe(0);
});

test('StateVersion field rules keep their separate strictness', () => {
  const digest = 'a'.repeat(64);

  const rules = [
    hasPositiveStateVersionFields,
    hasSafeStateVersionFields,
    hasUnhashedStateVersionFields,
    hasUncheckedStateVersionFields,
  ];

  // Columns follow `rules`, from the strictest to the weakest.
  for (const [value, expected] of [
    [{ revision: 1, digest }, [true, true, true, true]],
    [{ revision: 0, digest }, [false, true, true, true]],
    [{ revision: -1, digest }, [false, true, true, true]],
    [{ revision: 1, digest: 'x' }, [false, false, true, true]],
    [{ revision: 1.5, digest }, [false, false, false, true]],
    [{ revision: Number.MAX_SAFE_INTEGER + 1, digest }, [false, false, false, true]],
    [{ revision: NaN, digest }, [false, false, false, true]],
    [{ revision: '1', digest }, [false, false, false, false]],
    [{ revision: 1, digest: [digest] }, [false, false, false, false]],
  ] as const)
    expect(rules.map((rule) => rule(value))).toEqual([...expected]);

  // Keys belong to the caller: extra, symbol and hidden fields do not change the field rules.
  const hidden = Object.defineProperty({ revision: 1, digest, [Symbol('extra')]: 1 }, 'hidden', { value: 1 });
  expect(rules.every((rule) => rule(hidden))).toBe(true);

  let reads = 0;
  const getter = Object.defineProperty({ digest }, 'revision', { enumerable: true, get: () => (reads += 1) });
  expect(hasPositiveStateVersionFields(getter)).toBe(true);
  expect(reads).toBe(1);

  const coerced = { revision: 1, digest };
  Object.defineProperty(coerced, 'digest', { value: [digest] });
  expect(hasCoercedPositiveStateVersionFields(coerced)).toBe(true);
  expect(hasCoercedPositiveStateVersionFields({ revision: 0, digest })).toBe(false);
});
