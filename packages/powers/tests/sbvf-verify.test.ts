import { expect, test } from 'bun:test';
import { variantContextVersion, verifyCsvBindings } from '../scripts/sbvf-verify.ts';
import { parseVersionRange, satisfiesVersion } from '../skills/vp-mode/scripts/applicability.ts';

test('CSV verification preserves each source row and counts singleton and family pairs independently', () => {
  const corpus = (schema: string, rows: [string, string, string?][]) => ({
    schema, donors: { uupm: { csvSources: { 'file.csv': {
      rows: rows.map(([rowKey, instructionId, variantId]) => ({ rowKey, disposition: 'admitted', bindings: [{ instructionId, variantId }] })),
    } } } },
  });
  const before = corpus('VPCorpusMap/v2', [['1', 'a'], ['2', 'b'], ['3', 'solo'], ['4', 'solo']]);
  const families = [{ familyId: 'family-f', variants: ['a', 'b'] }];
  const verify = (rows: [string, string, string][]) => verifyCsvBindings(before, corpus('VPCorpusMap/v3', rows), families, []);
  const rows: [string, string, string][] = [['1', 'family-f', 'a'], ['2', 'family-f', 'b'], ['3', 'solo', 'solo'], ['4', 'solo', 'solo']];
  expect(verify([...rows].reverse())).toEqual({ total: 4, singleton: 2, family: 2 });
  expect(() => verify(rows.with(1, ['2', 'family-f', 'a']))).toThrow(/CSV binding mismatch/);
  expect(() => verify(rows.with(1, ['2', 'family-other', 'b']))).toThrow(/CSV binding mismatch/);
  expect(() => verify(rows.with(3, ['3', 'solo', 'solo']))).toThrow(/CSV binding mismatch/);
  expect(() => verify(rows.slice(1))).toThrow(/CSV binding mismatch/);
  const migrated = corpus('VPCorpusMap/v3', rows);
  expect(verifyCsvBindings(migrated, migrated, [], [])).toEqual({ total: 4, singleton: 2, family: 2 });
  expect(() => verifyCsvBindings(before, migrated, [{ familyId: 'family-f', variants: ['solo'] }], []))
    .toThrow(/duplicate CSV source for planned variant/);
  expect(() => verifyCsvBindings(before, migrated, [{ familyId: 'family-f', variants: ['a', 'b', 'c'] }], []))
    .toThrow(/planned variant has no CSV source/);
});

test('variant context version resolves single-component .x ranges to a satisfying concrete version', () => {
  const angular = parseVersionRange('22.x');
  const version = variantContextVersion({ versionRange: angular });
  expect(version).toBe('22.0.0');
  expect(satisfiesVersion(version!, angular.comparators)).toBe(true);
  expect(satisfiesVersion(version!, [{ op: '>=', version: '22.0.0' }])).toBe(true);
  expect(satisfiesVersion(version!, [{ op: '<', version: '23.0.0' }])).toBe(true);
});

test('variant context version keeps two-component .x and exact ranges working', () => {
  expect(variantContextVersion({ versionRange: parseVersionRange('0.86.x') })).toBe('0.86.0');
  expect(variantContextVersion({ versionRange: parseVersionRange('3.44.x') })).toBe('3.44.0');
  expect(variantContextVersion({ versionRange: parseVersionRange('3.5.x') })).toBe('3.5.0');
  expect(variantContextVersion({ versionRange: parseVersionRange('7.1.6') })).toBe('7.1.6');
  expect(variantContextVersion({ versionRange: parseVersionRange('^22.0.0') })).toBe('22.0.0');
});

test('variant context version falls back to wildcard padding without comparators', () => {
  expect(variantContextVersion({ versionRange: { raw: '22.x' } })).toBe('22.0.0');
  expect(variantContextVersion({ versionRange: { raw: '0.86.x' } })).toBe('0.86.0');
  expect(variantContextVersion({ versionRange: { raw: '1.2.3' } })).toBe('1.2.3');
});

test('variant context version is absent without a usable range', () => {
  expect(variantContextVersion({})).toBeUndefined();
  expect(variantContextVersion({ versionRange: {} })).toBeUndefined();
  expect(variantContextVersion({ versionRange: { comparators: [{ op: '>', version: '1.2.3' }], raw: '>1.2.3' } })).toBe('>1.2.3');
});
