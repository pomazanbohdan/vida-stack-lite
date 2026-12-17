/* oxlint-disable anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { validateObservedResearchRecordPlan, type JsonRecord } from '../src/research-journal-contract.ts';

const HASH64 = 'a'.repeat(64);
const OTHER_HASH64 = 'b'.repeat(64);
const THIRD_HASH64 = 'c'.repeat(64);
const FOURTH_HASH64 = 'd'.repeat(64);
const UUID = '123e4567-e89b-42d3-a456-426614174000';
const SECRET = 'token=abcd1234secret';

// Producer: canonical observed-binding row for the plan fixture.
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

// Producer: canonical observed-research-record-plan body; mutations below corrupt it while staying JSON-typed.
function planBody(): JsonRecord {
  return {
    schema: 'ObservedResearchRecordPlan/v1',
    binding: makeBinding(),
    observation_digest: HASH64,
    result_digest: OTHER_HASH64,
    record_path: '.agent/work/plan.research.json',
    record_pre_sha256: null,
    record_sha256: THIRD_HASH64,
    changelog_path: '.agent/work/plan.research.jsonl',
    changelog_pre_sha256: null,
    changelog_sha256: FOURTH_HASH64,
    before_digest: null,
  };
}

function makePlan(mutate?: (row: JsonRecord) => void): JsonRecord {
  const row = planBody();

  mutate?.(row);

  if (!('digest' in row)) {
    const body = Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'digest'));

    row.digest = canonicalJsonDigest(body);
  }

  return row;
}

function capture<T>(fn: () => T): { message: string; code: string } {
  try {
    fn();
  } catch (e) {
    // SAFETY: caught values are Error-shaped by construction (fail() throws ResearchDecisionError); narrowing below guards non-Error throws.
    const err = e as { message?: unknown; code?: unknown };
    const code = err?.code;

    return { message: String(err?.message ?? e), code: isStringValue(code) ? code : '' };
  }

  throw new Error('expected function to throw');
}

function captureMutation(mutate: (row: JsonRecord) => void): { message: string; code: string } {
  return capture(() => validateObservedResearchRecordPlan(makePlan(mutate)));
}

describe('validateObservedResearchRecordPlan legacy golden behaviors', () => {
  test('valid research plan passes through fields', () => {
    const out = validateObservedResearchRecordPlan(makePlan());

    expect(out.schema).toBe('ObservedResearchRecordPlan/v1');
    expect(out.binding.work_id).toBe('w1');
    expect(out.binding.lease_generation).toBe(1);
    expect(out.observation_digest).toBe(HASH64);
    expect(out.result_digest).toBe(OTHER_HASH64);
    expect(out.record_path).toBe('.agent/work/plan.research.json');
    expect(out.record_pre_sha256).toBe(null);
    expect(out.record_sha256).toBe(THIRD_HASH64);
    expect(out.changelog_path).toBe('.agent/work/plan.research.jsonl');
    expect(out.changelog_pre_sha256).toBe(null);
    expect(out.changelog_sha256).toBe(FOURTH_HASH64);
    expect(out.before_digest).toBe(null);
    expect(out.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  test('valid synthesis plan passes through fields', () => {
    const out = validateObservedResearchRecordPlan(
      makePlan((r) => {
        r.schema = 'ObservedSynthesisRecordPlan/v1';
        r.record_path = '.agent/work/plan.synthesis.json';
      }),
    );

    expect(out.schema).toBe('ObservedSynthesisRecordPlan/v1');
    expect(out.record_path).toBe('.agent/work/plan.synthesis.json');
  });

  test('String() coercion accepts an array schema and normalizes it', () => {
    // legacy gates the schema enum through String(plan.schema), so a one-element
    // array whose string form matches passes and normalizes to the string form
    const out = validateObservedResearchRecordPlan(makePlan((r) => (r.schema = ['ObservedResearchRecordPlan/v1'])));

    expect(out.schema).toBe('ObservedResearchRecordPlan/v1');
  });

  test('non-record input is rejected first', () => {
    for (const bad of [null, 'x', 5, true, [], ['a']]) {
      expect(capture(() => validateObservedResearchRecordPlan(bad))).toEqual({
        message: 'observed research plan must be a plain object',
        code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
      });
    }
  });

  test('binding validation precedes plan shape errors', () => {
    expect(
      captureMutation((r) => {
        r.binding = null;
        r.schema = 'x';
      }),
    ).toEqual({
      message: 'observed binding must be a plain object',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      captureMutation((r) => {
        delete r.binding;
        r.extra = 1;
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
        r.extra = 1;
      }),
    ).toEqual({
      message: 'observed binding shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      captureMutation((r) => {
        const binding = makeBinding();
        binding.work_id = 'BAD ID!';
        r.binding = binding;
        r.observation_digest = 'zz';
      }),
    ).toEqual({
      message: 'observed work_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('extra keys, missing keys and bad schema literals are shape errors', () => {
    expect(captureMutation((r) => (r.extra = 1))).toEqual({
      message: 'observed research plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(captureMutation((r) => delete r.observation_digest)).toEqual({
      message: 'observed research plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    const missingDigest = makePlan();

    delete missingDigest.digest;
    expect(capture(() => validateObservedResearchRecordPlan(missingDigest))).toEqual({
      message: 'observed research plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(captureMutation((r) => (r.schema = 'ObservedResearchRecordPlan/v2'))).toEqual({
      message: 'observed research plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    for (const bad of [5, null, true, {}]) {
      expect(captureMutation((r) => (r.schema = bad))).toEqual({
        message: 'observed research plan shape is invalid',
        code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
      });
    }

    // order: binding errors beat shape errors, shape errors beat field errors
    expect(
      captureMutation((r) => {
        r.binding = 5;
        r.extra = 1;
        r.schema = 'x';
        r.observation_digest = 'zz';
      }),
    ).toEqual({
      message: 'observed binding must be a plain object',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      captureMutation((r) => {
        r.extra = 1;
        r.observation_digest = 'zz';
      }),
    ).toEqual({
      message: 'observed research plan shape is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
  });

  test('digest field format errors in legacy order', () => {
    expect(captureMutation((r) => (r.observation_digest = 'zz'))).toEqual({
      message: 'observed observation_digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.result_digest = 7)).message).toBe('observed result_digest invalid');
    expect(captureMutation((r) => (r.record_sha256 = null)).message).toBe('observed record_sha256 invalid');
    expect(captureMutation((r) => (r.changelog_sha256 = {})).message).toBe('observed changelog_sha256 invalid');
    expect(captureMutation((r) => (r.digest = 'zz'))).toEqual({
      message: 'observed digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // order: earlier digest field wins even when later fields are invalid
    expect(
      captureMutation((r) => {
        r.observation_digest = 'zz';
        r.result_digest = 'zz';
      }),
    ).toEqual({
      message: 'observed observation_digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    expect(
      captureMutation((r) => {
        r.digest = 'zz';
        r.record_pre_sha256 = 'zz';
        r.record_path = 5;
      }),
    ).toEqual({
      message: 'observed digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('nullable digest fields reject non-null non-hash values', () => {
    expect(captureMutation((r) => (r.record_pre_sha256 = 'zz'))).toEqual({
      message: 'observed record_pre_sha256 invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.record_pre_sha256 = 7)).message).toBe('observed record_pre_sha256 invalid');
    expect(captureMutation((r) => (r.changelog_pre_sha256 = true)).message).toBe(
      'observed changelog_pre_sha256 invalid',
    );
    expect(captureMutation((r) => (r.before_digest = {})).message).toBe('observed before_digest invalid');

    // order: nullable fields are checked before the pairing gate and the paths
    expect(
      captureMutation((r) => {
        r.record_pre_sha256 = 'zz';
        r.record_path = '/abs/path';
      }),
    ).toEqual({
      message: 'observed record_pre_sha256 invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('before digest pairing requires consistency with record_pre_sha256', () => {
    expect(
      captureMutation((r) => {
        r.record_pre_sha256 = HASH64;
      }),
    ).toEqual({
      message: 'observed research before digest is inconsistent',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      captureMutation((r) => {
        r.before_digest = OTHER_HASH64;
      }),
    ).toEqual({
      message: 'observed research before digest is inconsistent',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    // both non-null is consistent; the fixture recomputes the plan digest
    const out = validateObservedResearchRecordPlan(
      makePlan((r) => {
        r.record_pre_sha256 = HASH64;
        r.before_digest = OTHER_HASH64;
      }),
    );

    expect(out.record_pre_sha256).toBe(HASH64);
    expect(out.before_digest).toBe(OTHER_HASH64);

    // order: the pairing gate beats path errors
    expect(
      captureMutation((r) => {
        r.record_pre_sha256 = HASH64;
        r.record_path = '/abs/path';
      }),
    ).toEqual({
      message: 'observed research before digest is inconsistent',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
  });

  test('record path errors distinguish invalid, unsafe and privacy', () => {
    expect(captureMutation((r) => (r.record_path = 5))).toEqual({
      message: 'observed research record path invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.record_path = ''))).toEqual({
      message: 'observed research record path invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.record_path = '   ')).message).toBe('observed research record path invalid');
    expect(captureMutation((r) => (r.record_path = 'a\nb')).message).toBe('observed research record path invalid');
    expect(captureMutation((r) => (r.record_path = 'a'.repeat(513))).message).toBe(
      'observed research record path invalid',
    );

    expect(captureMutation((r) => (r.record_path = '/abs/path'))).toEqual({
      message: 'observed research record path unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });
    expect(captureMutation((r) => (r.record_path = 'a\\b')).message).toBe('observed research record path unsafe');
    expect(captureMutation((r) => (r.record_path = 'a/../b')).message).toBe('observed research record path unsafe');
    expect(captureMutation((r) => (r.record_path = 'a:b')).message).toBe('observed research record path unsafe');

    expect(captureMutation((r) => (r.record_path = SECRET))).toEqual({
      message: 'observed research record path contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });

    // order: record path beats changelog path
    expect(
      captureMutation((r) => {
        r.record_path = 5;
        r.changelog_path = '/abs/path';
      }),
    ).toEqual({
      message: 'observed research record path invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });

  test('changelog path errors use the changelog name', () => {
    expect(captureMutation((r) => (r.changelog_path = 5))).toEqual({
      message: 'observed research changelog path invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.changelog_path = 'a'.repeat(513))).message).toBe(
      'observed research changelog path invalid',
    );

    expect(captureMutation((r) => (r.changelog_path = '/abs/path'))).toEqual({
      message: 'observed research changelog path unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });
    expect(captureMutation((r) => (r.changelog_path = SECRET))).toEqual({
      message: 'observed research changelog path contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
  });

  test('path cross-field checks run after both pointer guards', () => {
    expect(captureMutation((r) => (r.record_path = 'records/x.jsonl'))).toEqual({
      message: 'observed research paths are invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    expect(captureMutation((r) => (r.changelog_path = 'records/x.json')).message).toBe(
      'observed research paths are invalid',
    );
    expect(
      captureMutation((r) => {
        r.changelog_path = '.agent/work/plan.research.json';
      }),
    ).toEqual({
      message: 'observed research paths are invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    // the synthesis suffix applies to the synthesis schema only
    expect(
      captureMutation((r) => {
        r.schema = 'ObservedSynthesisRecordPlan/v1';
      }),
    ).toEqual({
      message: 'observed research paths are invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    // order: a pointer guard on the record path beats the cross-field check
    expect(
      captureMutation((r) => {
        r.record_path = '/abs/path';
        r.changelog_path = 'records/x.json';
      }),
    ).toEqual({
      message: 'observed research record path unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });
  });

  test('plan digest self-check distinguishes format from mismatch', () => {
    // format-valid but not the canonical digest of the body
    expect(captureMutation((r) => (r.digest = 'e'.repeat(64)))).toEqual({
      message: 'observed research plan digest is invalid',
      code: 'GAP-RESEARCH-DECISION-DIGEST-001',
    });

    // order: the cross-field path check beats the digest self-check
    expect(
      captureMutation((r) => {
        r.digest = 'e'.repeat(64);
        r.record_path = 'records/x.jsonl';
      }),
    ).toEqual({
      message: 'observed research paths are invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
  });
});
