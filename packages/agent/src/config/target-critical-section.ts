// Per-target FIFO critical-section queue: the in-process await-interleaving guard of the
// async fs-safe core (tsuka-async DESIGN §3.1). One promise chain per key preserves
// per-key submission order; distinct keys never convoy. This queue is in-process only and
// never replaces the cross-process primitives (O_EXCL creates, renameNoReplace/renameReplace
// natives, identity-keyed removal, /proc/self/fd anchoring). Additive scaffolding: nothing
// in the product imports it until the family conversions (G2+) route through it.

type QueueEntry = Promise<void>;

const criticalSections = new Map<string, QueueEntry>();

/**
 * Run `operation` serialized against every other in-process operation holding the same key.
 *
 * The key identifies the custody target (provider, repository root and canonical
 * target-or-lock name); callers choose it so that unrelated targets never share a queue.
 * Submission order per key is FIFO even when durations invert. A rejection propagates to
 * its own caller unchanged (deny-first is preserved: the queue never retries, swallows or
 * converts a denial), leaves the key usable, and never strands successors behind it.
 */
export function withTargetCriticalSection<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const predecessor = criticalSections.get(key) ?? Promise.resolve();
  const outcome = predecessor.then(operation);

  const release = (): void => {
    if (criticalSections.get(key) === tail) criticalSections.delete(key);
  };

  const tail = outcome.then(release, release);

  criticalSections.set(key, tail);

  return outcome;
}
