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

import type { ScopedSourceChange, ScopedSourceEntry, ScopedSourceSnapshot } from './scoped-source-snapshot.js';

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

  const changes: ScopedSourceChange[] = [];

  for (const [index, entry] of before.entries.entries()) {
    const change = scopedSourceChange(entry, after.entries[index]!);

    if (change) changes.push(change);
  }

  return Object.freeze(changes);
}

/** Classify a single aligned pair after the caller validates both snapshots. */
export function scopedSourceChange(before: ScopedSourceEntry, after: ScopedSourceEntry): ScopedSourceChange | null {
  if (before.exists === after.exists && before.sha256 === after.sha256 && before.bytes === after.bytes) return null;

  return Object.freeze({
    path: before.path,
    kind: !before.exists ? 'appeared' : !after.exists ? 'disappeared' : 'changed',
    before,
    after,
  });
}
