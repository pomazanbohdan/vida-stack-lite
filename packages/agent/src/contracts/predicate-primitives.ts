/**
 * Central typeof predicate primitives (anti-slop campaign, plan Phase 2
 * Track A). Each helper body is byte-identical to the inline
 * `typeof operand === '<kind>'` checks it replaces; call sites keep the
 *  operator and operand evaluation count/order, gaining only the declared
 * type predicate. This module is the single allowlisted home for raw
 * `typeof` representation checks: every other site should call these.
 *
 * Equivalence is pinned by tests/predicate-primitives-differential.test.ts
 * (fast-check over generated payloads incl. NaN/Infinity/-0 edge cases).
 * `isNumberValue`/`isObjectValue` deliberately replicate raw typeof
 * semantics (NaN passes number; null/arrays pass object) — schema-grade
 * narrowing belongs to boundary parsers, not here.
 */

/** Representation check: typeof value === 'string', semantics preserved exactly. */
export function isStringValue(value: unknown): value is string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive body (see header).
  return typeof value === 'string';
}

/** Representation check: typeof value === 'boolean', semantics preserved exactly. */
export function isBooleanValue(value: unknown): value is boolean {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive body (see header).
  return typeof value === 'boolean';
}

/** Representation check: typeof value === 'undefined', semantics preserved exactly. */
export function isUndefinedValue(value: unknown): value is undefined {
  return typeof value === 'undefined';
}

/** Representation check: typeof value === 'number' (NaN/Infinity pass, exactly as raw typeof). */
export function isNumberValue(value: unknown): value is number {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive body (see header).
  return typeof value === 'number';
}

/** Representation check: typeof value === 'object' (null and arrays pass, exactly as raw typeof). */
export function isObjectValue(value: unknown): value is object {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive body (see header).
  return typeof value === 'object';
}

/** Representation check: typeof value === 'function', semantics preserved exactly. */
// oxlint-disable-next-line anti-slop/no-unknown-returns, anti-slop/no-unknown-parameters -- predicate target signature itself; the unknown return/`this` mirror the typeof function outcome, not exposed data.
export function isFunctionValue(value: unknown): value is (this: unknown, ...args: never[]) => unknown {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive body (see header).
  return typeof value === 'function';
}

/** Representation check: typeof value === 'bigint', semantics preserved exactly. */
export function isBigIntValue(value: unknown): value is bigint {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive body (see header).
  return typeof value === 'bigint';
}

/** Array-of-strings check moved verbatim from mastra-session-ledger (SCC segment 2). */
export function isStringArrayValue(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => isStringValue(item));
}

/** Representation check: typeof value === 'symbol', semantics preserved exactly. */
export function isSymbolValue(value: unknown): value is symbol {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- primitive body (see header).
  return typeof value === 'symbol';
}

/**
 * Exact-key-shape guard merged from the byte-identical orchestration clones
 * (`delivered-work-continuation.ts` `exactKeys` and `scoped-source-snapshot.ts`
 * `hasExactKeys`): non-null object form check, array exclusion and sorted
 * key-set equality against the caller-supplied key list.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary gate for records without an owning schema: the guard narrows unknown intake values to a keyed record; each call site supplies its own expected key set.
export function hasExactKeys<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
  return (
    value !== null &&
    isObjectValue(value) &&
    !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort())
  );
}

/**
 * Weaker than `hasExactKeys`: it compares the joined sorted names, so one key that contains
 * the separator passes for two. Kept apart so that existing admission does not change.
 * Callers keep their own record check.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- shared comparison for guards that admit unknown intake values; the body checks the record form.
export function joinedKeysMatch(value: unknown, keys: readonly string[], separator: string): boolean {
  return (
    value !== null &&
    isObjectValue(value) &&
    Object.keys(value).sort().join(separator) === [...keys].sort().join(separator)
  );
}

/**
 * Single owner of the `.codex/skills/<id>/SKILL.md` reference rule: the exact
 * case and `/` separators, and no `..` anywhere (the id class alone accepts it).
 * Stored rebind contexts are read under the same rule: a retained skill path
 * that fails it is denied, never rewritten.
 */
export function isRepositorySkillPath(value: string): boolean {
  return /^\.codex\/skills\/[A-Za-z0-9._-]+\/SKILL\.md$/.test(value) && !value.includes('..');
}
