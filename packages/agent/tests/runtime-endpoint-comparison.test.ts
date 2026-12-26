import { expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  compareRuntimeEndpointSnapshots as compare,
  snapshotDeclaredSources,
} from '../src/orchestration/scoped-source-snapshot.ts';

test('bounds the runtime union and compares only validated endpoint entries', () => {
  const paths = Array.from({ length: 513 }, (_, i) => 'src/' + i + '.ts');

  const empty = {
    fileExists: () => false,
    readBytes: () => {
      throw Error('absent file read');
    },
  };

  const before = snapshotDeclaredSources(empty, paths.slice(0, 256));
  const after = snapshotDeclaredSources(empty, paths.slice(256, 512));

  expect(compare(before, after)).toEqual([]);
  expect(() => compare(before, snapshotDeclaredSources(empty, paths.slice(256)))).toThrow(/bounded list/);
  expect(() => compare(before, { ...after, digest: '0'.repeat(64) })).toThrow(/digest/);

  const present = snapshotDeclaredSources({ fileExists: () => true, readBytes: () => Buffer.from('a') }, ['a']);
  const body = { schema: present.schema, entries: [{ ...present.entries[0]!, bytes: 2 }] };
  const changed = compare(present, { ...body, digest: canonicalJsonDigest(body) });

  expect(changed.map((item) => item.kind)).toEqual(['changed']);
  const removed = compare(present, before);
  expect(removed).toHaveLength(1);
  expect(Object.isFrozen(removed)).toBe(true);
  expect(Object.isFrozen(removed[0])).toBe(true);
  expect(Object.isFrozen(removed[0]!.after)).toBe(true);
});
