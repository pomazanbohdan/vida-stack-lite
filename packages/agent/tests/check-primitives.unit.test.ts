import { expect, test } from 'bun:test';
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
