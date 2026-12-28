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
  const overlapping = snapshotDeclaredSources(empty, paths.slice(255, 512));
  expect(compare(before, overlapping)).toEqual([]);
  const unordered = { schema: before.schema, entries: [...before.entries].reverse() };
  expect(() => compare({ ...unordered, digest: canonicalJsonDigest(unordered) }, after)).toThrow(/entries/);
  expect(() => compare(before, snapshotDeclaredSources(empty, paths.slice(256)))).toThrow(/bounded list/);
  expect(() => compare(before, { ...after, digest: '0'.repeat(64) })).toThrow(/digest/);

  const present = snapshotDeclaredSources({ fileExists: () => true, readBytes: () => Buffer.from('a') }, ['a']);
  const body = { schema: present.schema, entries: [{ ...present.entries[0]!, bytes: 2 }] };
  const changed = compare(present, { ...body, digest: canonicalJsonDigest(body) });

  expect(changed).toEqual([{ path: 'a', kind: 'changed', before: present.entries[0]!, after: body.entries[0]! }]);
  const absent = { path: 'a', exists: false, bytes: null, sha256: null };
  expect(compare(before, present)).toEqual([
    { path: 'a', kind: 'appeared', before: absent, after: present.entries[0]! },
  ]);
  const removed = compare(present, before);
  expect(removed).toEqual([{ path: 'a', kind: 'disappeared', before: present.entries[0]!, after: absent }]);
  expect(Object.isFrozen(removed)).toBe(true);
  expect(Object.isFrozen(removed[0])).toBe(true);
  expect(Object.isFrozen(removed[0]!.after)).toBe(true);

  const reader = { fileExists: () => true, readBytes: () => Buffer.from('a') };
  const left = snapshotDeclaredSources(reader, ['a', 'c', 'd', 'z']);
  const right = snapshotDeclaredSources(reader, ['b', 'c', 'e']);
  expect(compare(left, right).map(({ path }) => path)).toEqual(['a', 'b', 'd', 'e', 'z']);
  expect(compare(right, left).map(({ path }) => path)).toEqual(['a', 'b', 'd', 'e', 'z']);
});
