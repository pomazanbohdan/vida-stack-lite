import { expect, test } from 'bun:test';
import { exactKeys } from '../bin/run-request-fields.ts';
import { SHA256_HEX, sha256Hex, stableVersionParts, LOOSE_VERSION } from '../src/contracts/check-primitives.ts';

test('digest and version rules keep their separate strictness', () => {
  expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  expect(sha256Hex(new Uint8Array([97, 98, 99]))).toBe(sha256Hex('abc'));
  expect(SHA256_HEX.test('a'.repeat(64))).toBe(true);

  for (const digest of ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), `${'a'.repeat(64)}\n`])
    expect(SHA256_HEX.test(digest)).toBe(false);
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
