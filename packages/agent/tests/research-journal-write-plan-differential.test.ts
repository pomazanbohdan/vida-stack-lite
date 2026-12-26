import { describe, expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import { validateObservedActivationUseWritePlan, type JsonRecord } from '../src/research-journal-contract.ts';
import { captureResearchDecisionError as capture } from './helpers/research-decision-error.ts';

const HASH64 = 'a'.repeat(64);
const OTHER_HASH64 = 'b'.repeat(64);
const THIRD_HASH64 = 'c'.repeat(64);
const UUID = '123e4567-e89b-42d3-a456-426614174000';
const SECRET = 'token=abcd1234secret';

// Producer: canonical observed-binding row for the write-plan fixture.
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

// Producer: canonical observed-activation-use-write-plan body; mutations below corrupt it while staying JSON-typed.
function planBody(): JsonRecord {
  return {
    schema: 'ObservedActivationUseWritePlan/v1',
    binding: makeBinding(),
    use_digest: HASH64,
    history_path: '.agent/work/instruction-activation-history.jsonl',
    history_pre_sha256: null,
    history_sha256: THIRD_HASH64,
  };
}

function makePlan(mutate?: (row: JsonRecord) => void): JsonRecord {
  const row = planBody();

  mutate?.(row);

  if (!('digest' in row)) row.digest = canonicalJsonDigest(row);

  return row;
}

function captureMutation(mutate: (row: JsonRecord) => void): { message: string; code: string } {
  const row = makePlan(mutate);

  return capture(() => validateObservedActivationUseWritePlan(row));
}

describe('validateObservedActivationUseWritePlan legacy golden behaviors', () => {
  test('valid write plan passes through fields', () => {
    const row = makePlan();
    const expected = structuredClone(row);
    const out = validateObservedActivationUseWritePlan(row);
    expect<object>(out).toStrictEqual(expected);
    expect(out.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  test('non-null history preimage passes through', () => {
    const out = validateObservedActivationUseWritePlan(makePlan((r) => (r.history_pre_sha256 = OTHER_HASH64)));

    expect(out.history_pre_sha256).toBe(OTHER_HASH64);
  });

  test('non-record input is rejected first', () => {
    for (const bad of [null, 'x', 5, true, [], ['a']]) {
      expect(capture(() => validateObservedActivationUseWritePlan(bad))).toEqual({
        message: 'observed activation use write plan must be a plain object',
        code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
      });
    }
  });

  test('extra keys, missing keys and bad schema literals are shape errors', () => {
    const invalidPlan = {
      message: 'observed activation write plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    };

    expect(captureMutation((r) => (r.extra = 1))).toEqual(invalidPlan);
    expect(captureMutation((r) => delete r.use_digest)).toEqual(invalidPlan);
    const missingDigest = makePlan();
    delete missingDigest.digest;
    expect(capture(() => validateObservedActivationUseWritePlan(missingDigest))).toEqual(invalidPlan);

    for (const bad of ['ObservedActivationUseWritePlan/v2', 5, null, true, {}, ['ObservedActivationUseWritePlan/v1']])
      expect(captureMutation((r) => (r.schema = bad))).toEqual(invalidPlan);
  });

  test('shape errors precede binding validation', () => {
    // the write-plan shape gate runs before the binding delegate (pilot 7 is opposite)
    expect(
      captureMutation((r) => {
        r.extra = 1;
        r.binding = null;
        r.use_digest = 'zz';
      }),
    ).toEqual({
      message: 'observed activation write plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      captureMutation((r) => {
        r.schema = 'x';
        r.use_digest = 'zz';
      }),
    ).toEqual({
      message: 'observed activation write plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
  });

  test('binding validation follows the shape gate', () => {
    expect(
      captureMutation((r) => {
        r.binding = null;
        r.use_digest = 'zz';
      }),
    ).toEqual({
      message: 'observed binding must be a plain object',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      captureMutation((r) => {
        const binding = makeBinding();
        binding.extra = 1;
        r.binding = binding;
      }),
    ).toEqual({
      message: 'observed binding shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    // order: the binding delegate beats every per-field check
    expect(
      captureMutation((r) => {
        const binding = makeBinding();
        binding.work_id = 'BAD ID!';
        r.binding = binding;
        r.history_sha256 = 'zz';
      }),
    ).toEqual({
      message: 'observed work_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('digest field format errors in legacy order', () => {
    expect(captureMutation((r) => (r.use_digest = 'zz'))).toEqual({
      message: 'observed use_digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.history_sha256 = 7)).message).toBe('observed history_sha256 invalid');
    expect(captureMutation((r) => (r.digest = 'zz'))).toEqual({
      message: 'observed digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // order: earlier digest field wins even when later fields are invalid
    expect(
      captureMutation((r) => {
        r.use_digest = 'zz';
        r.history_sha256 = 'zz';
        r.digest = 'zz';
      }),
    ).toEqual({
      message: 'observed use_digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    expect(
      captureMutation((r) => {
        r.history_sha256 = 'zz';
        r.digest = 'zz';
      }),
    ).toEqual({
      message: 'observed history_sha256 invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('history preimage rejects non-null non-hash values', () => {
    // the legacy guard names this field 'observed history preimage', not the field name
    expect(captureMutation((r) => (r.history_pre_sha256 = 'zz'))).toEqual({
      message: 'observed history preimage invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.history_pre_sha256 = 7)).message).toBe('observed history preimage invalid');
    expect(captureMutation((r) => (r.history_pre_sha256 = {})).message).toBe('observed history preimage invalid');

    // order: the preimage check beats the path guards
    expect(
      captureMutation((r) => {
        r.history_pre_sha256 = 'zz';
        r.history_path = '/abs/path';
      }),
    ).toEqual({
      message: 'observed history preimage invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('history path errors distinguish invalid, unsafe and privacy', () => {
    expect(captureMutation((r) => (r.history_path = 5))).toEqual({
      message: 'observed activation history path invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.history_path = ''))).toEqual({
      message: 'observed activation history path invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.history_path = '   ')).message).toBe('observed activation history path invalid');
    expect(captureMutation((r) => (r.history_path = 'a\nb')).message).toBe('observed activation history path invalid');
    expect(captureMutation((r) => (r.history_path = 'a'.repeat(513))).message).toBe(
      'observed activation history path invalid',
    );

    expect(captureMutation((r) => (r.history_path = '/abs/path'))).toEqual({
      message: 'observed activation history path unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });
    expect(captureMutation((r) => (r.history_path = 'a\\b')).message).toBe('observed activation history path unsafe');
    expect(captureMutation((r) => (r.history_path = 'a/../b')).message).toBe('observed activation history path unsafe');
    expect(captureMutation((r) => (r.history_path = 'a:b')).message).toBe('observed activation history path unsafe');

    expect(captureMutation((r) => (r.history_path = SECRET))).toEqual({
      message: 'observed activation history path contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
  });

  test('history path suffix gate runs after the pointer guard', () => {
    expect(captureMutation((r) => (r.history_path = '.agent/work/other.jsonl'))).toEqual({
      message: 'observed activation history path is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    expect(captureMutation((r) => (r.history_path = '.agent/work/instruction-activation-history.json')).message).toBe(
      'observed activation history path is invalid',
    );

    // order: a pointer guard failure beats the suffix gate
    expect(
      captureMutation((r) => {
        r.history_path = '/abs/path';
      }),
    ).toEqual({
      message: 'observed activation history path unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });

    // the gate is endsWith, not an exact-segment match: a prefixed name passes
    const out = validateObservedActivationUseWritePlan(
      makePlan((r) => (r.history_path = 'xinstruction-activation-history.jsonl')),
    );

    expect(out.history_path).toBe('xinstruction-activation-history.jsonl');
  });

  test('digest fields precede path errors in legacy order', () => {
    expect(
      captureMutation((r) => {
        r.history_sha256 = 'zz';
        r.history_path = '/abs/path';
      }),
    ).toEqual({
      message: 'observed history_sha256 invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    expect(
      captureMutation((r) => {
        r.digest = 'zz';
        r.history_pre_sha256 = 'zz';
        r.history_path = 5;
      }),
    ).toEqual({
      message: 'observed digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('suffix gate precedes the digest self-check', () => {
    expect(
      captureMutation((r) => {
        r.history_path = '.agent/work/other.jsonl';
        r.digest = 'e'.repeat(64);
      }),
    ).toEqual({
      message: 'observed activation history path is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
  });

  test('plan digest self-check distinguishes format from mismatch', () => {
    // format-valid but not the canonical digest of the body
    expect(captureMutation((r) => (r.digest = 'e'.repeat(64)))).toEqual({
      message: 'observed activation write plan digest is invalid',
      code: 'GAP-RESEARCH-DECISION-DIGEST-001',
    });
  });
});
