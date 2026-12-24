// Shared pure decision core for the dual fs surfaces (tsuka-async DESIGN §3.2): CPU-only
// predicates single-sourced so the sync and async entry surfaces cannot diverge on
// judgment. Each family group (G2+) rewires its inline predicate onto these seams in the
// same commit that converts the IO sequence, keeping one source of truth. Additive:
// nothing imports this module until those rewirings land. Identity comparison is already
// single-sourced by fs-safe's own sameFileIdentity and stays there.

/** True once the observed lock age has reached the stale threshold (elapsed >= ageMs). */
export function isStaleLockAge(mtimeMs: number, nowMs: number, ageMs: number): boolean {
  return nowMs - mtimeMs >= ageMs;
}

/** True once a bounded read total has passed the byte limit (total > limit). */
export function exceedsBoundedByteBudget(totalBytes: number, limitBytes: number): boolean {
  return totalBytes > limitBytes;
}
