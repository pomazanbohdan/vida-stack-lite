/* oxlint-disable anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { validateObservedBinding, type JsonRecord } from '../src/research-journal-contract.ts';

const HASH64 = 'a'.repeat(64);
const UUID = '123e4567-e89b-42d3-a456-426614174000';

// Producer: canonical observed-binding row; mutations below corrupt it while staying JSON-typed.
function makeBinding(mutate?: (row: JsonRecord) => void): JsonRecord {
  const row: JsonRecord = {
    work_id: 'w1',
    attempt: 1,
    run_id: 'run-1',
    action_id: HASH64,
    issue_id: UUID,
    scope_id: 'scope-1',
    scope_digest: HASH64,
    source_revision: 'rev-1',
    source_scope_digest: HASH64,
    config_digest: HASH64,
    maintenance_generation: 0,
    lease_ticket_id: 'ticket-1',
    lease_thread_id: 'thread-1',
    lease_generation: 1,
  };

  mutate?.(row);

  return row;
}

function capture<T>(fn: () => T): { message: string; code: string } {
  try {
    fn();
  } catch (e) {
    // SAFETY: caught values are Error-shaped by construction (fail() throws ResearchDecisionError); String() coercion below guards non-Error throws.
    const err = e as { message?: unknown; code?: unknown };

    return {
      message: isStringValue(err?.message) ? err.message : String(e),
      code: isStringValue(err?.code) ? err.code : '',
    };
  }

  throw new Error('expected function to throw');
}

describe('validateObservedBinding legacy golden behaviors', () => {
  test('valid binding passes through fields', () => {
    const out = validateObservedBinding(makeBinding());
    expect(out.work_id).toBe('w1');
    expect(out.attempt).toBe(1);
    expect(out.issue_id).toBe(UUID);
    expect(out.maintenance_generation).toBe(0);
    expect(out.lease_generation).toBe(1);
  });

  test('non-record and shape errors come first', () => {
    expect(capture(() => validateObservedBinding(null))).toEqual({
      message: 'observed binding must be a plain object',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.extra = 1))))).toEqual({
      message: 'observed binding shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    expect(capture(() => validateObservedBinding(makeBinding((r) => delete r.work_id)))).toEqual({
      message: 'observed binding shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
  });

  test('id/text field errors in legacy order', () => {
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.work_id = 'BAD ID!')))).message).toBe(
      'observed work_id invalid',
    );
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.run_id = 5)))).message).toBe(
      'observed run_id invalid',
    );
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.scope_id = '')))).message).toBe(
      'observed scope_id invalid',
    );
    expect(
      capture(() => validateObservedBinding(makeBinding((r) => (r.lease_thread_id = 'x'.repeat(300))))).message,
    ).toBe('observed lease thread_id invalid');
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.source_revision = 'a\nb')))).message).toBe(
      'observed source_revision invalid',
    );
    // order: work_id beats attempt
    expect(
      capture(() =>
        validateObservedBinding(
          makeBinding((r) => {
            r.work_id = 'BAD ID!';
            r.attempt = 0;
          }),
        ),
      ).message,
    ).toBe('observed work_id invalid');
  });

  test('sensitive material is a distinct privacy error', () => {
    expect(
      capture(() => validateObservedBinding(makeBinding((r) => (r.lease_thread_id = 'token=abcd1234secret')))),
    ).toEqual({
      message: 'observed lease thread_id contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
  });

  test('compound numeric/uuid gate', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '1']) {
      expect(capture(() => validateObservedBinding(makeBinding((r) => (r.attempt = bad))))).toEqual({
        message: 'observed binding is invalid',
        code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
      });
    }

    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.maintenance_generation = -1)))).message).toBe(
      'observed binding is invalid',
    );
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.lease_generation = 0)))).message).toBe(
      'observed binding is invalid',
    );
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.issue_id = 'not-a-uuid')))).message).toBe(
      'observed binding is invalid',
    );
    // compound gate beats later hash fields
    expect(
      capture(() =>
        validateObservedBinding(
          makeBinding((r) => {
            r.attempt = 0;
            r.action_id = 'zz';
          }),
        ),
      ).message,
    ).toBe('observed binding is invalid');
  });

  test('hash field errors in legacy order', () => {
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.action_id = 'zz')))).message).toBe(
      'observed action_id invalid',
    );
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.scope_digest = 7)))).message).toBe(
      'observed scope_digest invalid',
    );
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.source_scope_digest = 'x')))).message).toBe(
      'observed source_scope_digest invalid',
    );
    expect(capture(() => validateObservedBinding(makeBinding((r) => (r.config_digest = null)))).message).toBe(
      'observed config_digest invalid',
    );
  });
});
