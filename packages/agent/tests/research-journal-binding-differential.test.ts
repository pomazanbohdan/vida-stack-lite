import { describe, expect, test } from 'bun:test';
import { validateObservedBinding, type JsonRecord } from '../src/research-journal-contract.ts';
import { captureResearchDecisionError as capture } from './helpers/research-decision-error.ts';

const HASH64 = 'a'.repeat(64);
const UUID = '123e4567-e89b-42d3-a456-426614174000';

// Producer: canonical observed-binding row; mutations below corrupt it while staying JSON-typed.
function makeBinding(): JsonRecord {
  return {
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
}

function failure(fields: JsonRecord) {
  const row = { ...makeBinding(), ...fields };

  return capture(() => validateObservedBinding(row));
}

describe('validateObservedBinding legacy golden behaviors', () => {
  test('valid binding passes through fields', () => {
    const binding = makeBinding();
    const expected = structuredClone(binding);
    expect<object>(validateObservedBinding(binding)).toStrictEqual(expected);
  });

  test('non-record and shape errors come first', () => {
    expect(capture(() => validateObservedBinding(null))).toEqual({
      message: 'observed binding must be a plain object',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    expect(failure({ extra: 1 })).toEqual({
      message: 'observed binding shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    const missing = makeBinding();
    delete missing.work_id;
    expect(capture(() => validateObservedBinding(missing))).toEqual({
      message: 'observed binding shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
  });

  test('id/text field errors in legacy order', () => {
    for (const [fields, message] of [
      [{ work_id: 'BAD ID!' }, 'observed work_id invalid'],
      [{ run_id: 5 }, 'observed run_id invalid'],
      [{ scope_id: '' }, 'observed scope_id invalid'],
      [{ lease_thread_id: 'x'.repeat(300) }, 'observed lease thread_id invalid'],
      [{ source_revision: 'a\nb' }, 'observed source_revision invalid'],
      [{ work_id: 'BAD ID!', attempt: 0 }, 'observed work_id invalid'],
    ] as const)
      expect(failure(fields)).toEqual({ message, code: 'GAP-RESEARCH-DECISION-001' });
  });

  test('sensitive material is a distinct privacy error', () => {
    expect(failure({ lease_thread_id: 'token=abcd1234secret' })).toEqual({
      message: 'observed lease thread_id contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
  });

  test('compound numeric/uuid gate', () => {
    const invalid = { message: 'observed binding is invalid', code: 'GAP-RESEARCH-DECISION-SCHEMA-001' };

    for (const attempt of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '1'])
      expect(failure({ attempt })).toEqual(invalid);

    for (const fields of [
      { maintenance_generation: -1 },
      { lease_generation: 0 },
      { issue_id: 'not-a-uuid' },
      { attempt: 0, action_id: 'zz' },
    ] as const)
      expect(failure(fields)).toEqual(invalid);
  });

  test('hash field errors in legacy order', () => {
    for (const [field, value] of [
      ['action_id', 'zz'],
      ['scope_digest', 7],
      ['source_scope_digest', 'x'],
      ['config_digest', null],
    ] as const)
      expect(failure({ [field]: value })).toEqual({
        message: 'observed ' + field + ' invalid',
        code: 'GAP-RESEARCH-DECISION-001',
      });
  });
});
