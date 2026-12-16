/**
 * Leaf home for the scoped-source snapshot comparator (SCC strangler
 * segment 8a-3 prerequisite, lane B-E20bz40): definitions formerly in
 * scoped-source-snapshot.ts, moved verbatim so the snapshot module and
 * its importers keep the same function instances without new runtime
 * edges. Value imports are leaf-safe only (contracts leaves); the
 * snapshot-module import is type-only and is not counted by
 * import/no-cycle.
 */
import { canonicalJsonDigest } from '../contracts/public-ingress.js';

import type { ScopedSourceChange, ScopedSourceSnapshot } from './scoped-source-snapshot.js';

export function requireSnapshot(condition: {} | null | undefined, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function compareScopedSourceSnapshots(
  before: ScopedSourceSnapshot,
  after: ScopedSourceSnapshot,
): readonly ScopedSourceChange[] {
  requireSnapshot(
    before.schema === 'ScopedSourceSnapshot/v1' &&
      after.schema === 'ScopedSourceSnapshot/v1' &&
      before.digest === canonicalJsonDigest({ schema: before.schema, entries: before.entries }) &&
      after.digest === canonicalJsonDigest({ schema: after.schema, entries: after.entries }) &&
      before.entries.length === after.entries.length &&
      before.entries.every((entry, index) => entry.path === after.entries[index]?.path),
    'scoped source snapshots have different scope or invalid digest',
  );

  return Object.freeze(
    before.entries.flatMap((entry, index) => {
      const next = after.entries[index]!;

      if (entry.exists === next.exists && entry.sha256 === next.sha256 && entry.bytes === next.bytes) return [];

      return [
        Object.freeze({
          path: entry.path,
          kind: !entry.exists ? ('appeared' as const) : !next.exists ? ('disappeared' as const) : ('changed' as const),
          before: entry,
          after: next,
        }),
      ];
    }),
  );
}
