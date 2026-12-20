import { expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { parseReleaseFileIdentity } from '../bin/local-release-artifacts.ts';
import { assertProperty } from './helpers/assert-property.js';

test('release identity copies exactly five finite numbers and rejects malformed entries in order', () => {
  assertProperty(
    fc.property(
      fc.array(fc.double({ noNaN: true, noDefaultInfinity: true }), { minLength: 5, maxLength: 5 }),
      (values) => {
        const identity = parseReleaseFileIdentity(values);
        expect([...identity]).toEqual(values);
        expect(Object.is(identity, values)).toBe(false);
      },
    ),
    { seed: 20261220, numRuns: 64 },
  );

  for (const value of [null, [], [1, 2, 3, 4], [1, 2, 3, 4, 5, 6]]) {
    expect(() => parseReleaseFileIdentity(value)).toThrow('Local release: release file identity invalid');
  }

  const invalid = [NaN, 2, 3, 4, 5];
  Object.defineProperty(invalid, '1', {
    get() {
      throw Error('read past first invalid entry');
    },
  });
  expect(() => parseReleaseFileIdentity(invalid)).toThrow('Local release: release file identity number invalid');

  for (const value of [NaN, Infinity, -Infinity, '5', undefined]) {
    expect(() => parseReleaseFileIdentity([1, 2, 3, 4, value])).toThrow(
      'Local release: release file identity number invalid',
    );
  }
});
