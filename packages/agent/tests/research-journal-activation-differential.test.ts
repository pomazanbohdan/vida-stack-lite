/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { validateActivationUse } from '../src/research-journal-contract.ts';

const HASH64 = 'a'.repeat(64);
const OTHER_HASH64 = 'b'.repeat(64);
const SECRET = 'token=abcd1234secret';
const JSON_SCHEMA_URI = 'https://json-schema.org/draft/2020-12/schema';

function useBody(): Record<string, unknown> {
  return {
    schema: 'InstructionActivationUse/v1',
    use_id: 'research-recovery-use',
    work_item_id: 'work-item-1',
    source_revision: 'revision-1',
    scope_id: 'scope-1',
    risk: 'low',
    phase: 'trace',
    lane: 'researcher',
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: ['fixture-instruction'],
    registry_digest: HASH64,
    source_digests: [{ instruction_id: 'fixture-instruction', source_sha256: OTHER_HASH64 }],
    cache_status: 'hit',
    actor: 'fixture-agent',
    pointer: '.agent/work/research-recovery',
    timestamp: '2024-01-01T00:00:00.000Z',
  };
}

function makeUse(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const row = useBody();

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
    // SAFETY: caught values are Error-shaped by construction (fail() throws ResearchDecisionError); String() coercion below guards non-Error throws.
    const err = e as { message?: unknown; code?: unknown };

    return {
      message: isStringValue(err?.message) ? err.message : String(e),
      code: isStringValue(err?.code) ? err.code : '',
    };
  }

  throw new Error('expected function to throw');
}

function captureMutation(mutate: (row: Record<string, unknown>) => void): { message: string; code: string } {
  return capture(() => validateActivationUse(makeUse(mutate)));
}

describe('validateActivationUse legacy golden behaviors', () => {
  test('valid minimal activation use passes through fields', () => {
    const out = validateActivationUse(makeUse());

    expect(out.schema).toBe('InstructionActivationUse/v1');
    expect(out.use_id).toBe('research-recovery-use');
    expect(out.work_item_id).toBe('work-item-1');
    expect(out.instruction_ids).toEqual(['fixture-instruction']);
    expect(out.required_instruction_ids).toEqual([]);
    expect(out.source_digests).toEqual([{ instruction_id: 'fixture-instruction', source_sha256: OTHER_HASH64 }]);
    expect(out.cache_status).toBe('hit');
    expect(out.$schema).toBeUndefined();
    expect(out.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  test('$schema metadata is accepted when it is the JSON Schema URI', () => {
    const out = validateActivationUse(makeUse((r) => (r.$schema = JSON_SCHEMA_URI)));

    expect(out.$schema).toBe(JSON_SCHEMA_URI);
  });

  test('non-record input is rejected first', () => {
    for (const bad of [null, 'x', 5, true, [], ['a']]) {
      expect(capture(() => validateActivationUse(bad))).toEqual({
        message: 'InstructionActivationUse must be a plain object',
        code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
      });
    }
  });

  test('schema literal, extra keys and metadata errors in legacy order', () => {
    expect(captureMutation((r) => (r.schema = 'InstructionActivationUse/v2'))).toEqual({
      message: 'InstructionActivationUse schema invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.extra = 1))).toEqual({
      message: 'InstructionActivationUse contains unsupported fields',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    expect(captureMutation((r) => (r.$schema = 'http://example.com'))).toEqual({
      message: 'InstructionActivationUse metadata is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    // order: schema literal beats extra keys, extra keys beats bad metadata, metadata beats field errors
    const corruptAll = (r: Record<string, unknown>) => {
      r.schema = 'x';
      r.extra = 1;
      r.$schema = 'http://example.com';
      r.use_id = 'BAD ID!';
    };

    expect(captureMutation(corruptAll).message).toBe('InstructionActivationUse schema invalid');

    const corruptKeysAndField = (r: Record<string, unknown>) => {
      r.extra = 1;
      r.$schema = 'http://example.com';
      r.use_id = 'BAD ID!';
    };

    expect(captureMutation(corruptKeysAndField).message).toBe('InstructionActivationUse contains unsupported fields');

    const corruptMetadataAndField = (r: Record<string, unknown>) => {
      r.$schema = 'http://example.com';
      r.use_id = 'BAD ID!';
    };

    expect(captureMutation(corruptMetadataAndField).message).toBe('InstructionActivationUse metadata is invalid');
  });

  test('use_id errors', () => {
    expect(captureMutation((r) => (r.use_id = 'BAD ID!'))).toEqual({
      message: 'use_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.use_id = '')).message).toBe('use_id invalid');
    expect(captureMutation((r) => (r.use_id = 5)).message).toBe('use_id invalid');
    expect(captureMutation((r) => (r.use_id = 'a'.repeat(257))).message).toBe('use_id invalid');
  });

  test('text field errors in legacy order with distinct privacy errors', () => {
    expect(captureMutation((r) => (r.work_item_id = 5)).message).toBe('use work_item_id invalid');
    expect(captureMutation((r) => (r.work_item_id = '')).message).toBe('use work_item_id invalid');
    expect(captureMutation((r) => (r.work_item_id = '   ')).message).toBe('use work_item_id invalid');
    expect(captureMutation((r) => (r.work_item_id = 'a\nb')).message).toBe('use work_item_id invalid');
    expect(captureMutation((r) => (r.work_item_id = 'a'.repeat(257))).message).toBe('use work_item_id invalid');
    expect(captureMutation((r) => (r.source_revision = 'a'.repeat(2049))).message).toBe('use source_revision invalid');
    expect(captureMutation((r) => (r.scope_id = 'a'.repeat(513))).message).toBe('use scope_id invalid');
    expect(captureMutation((r) => (r.lane = 'a'.repeat(129))).message).toBe('use lane invalid');

    // sensitive material is a distinct privacy error per field
    expect(captureMutation((r) => (r.work_item_id = SECRET))).toEqual({
      message: 'use work_item_id contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
    expect(captureMutation((r) => (r.source_revision = SECRET))).toEqual({
      message: 'use source_revision contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
    expect(captureMutation((r) => (r.scope_id = SECRET))).toEqual({
      message: 'use scope_id contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
    expect(captureMutation((r) => (r.lane = SECRET))).toEqual({
      message: 'use lane contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });

    // order: earlier field wins even when later field is invalid
    const corruptIdAndSensitive = (r: Record<string, unknown>) => {
      r.use_id = 'BAD ID!';
      r.work_item_id = SECRET;
    };

    expect(captureMutation(corruptIdAndSensitive).message).toBe('use_id invalid');

    const corruptSensitiveAndLong = (r: Record<string, unknown>) => {
      r.work_item_id = SECRET;
      r.scope_id = 'a'.repeat(513);
    };

    expect(captureMutation(corruptSensitiveAndLong).message).toBe('use work_item_id contains sensitive material');
  });

  test('enum errors carry their legacy codes', () => {
    expect(captureMutation((r) => (r.risk = 'urgent'))).toEqual({
      message: 'use risk invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.risk = 5)).message).toBe('use risk invalid');
    expect(captureMutation((r) => (r.phase = 'bogus'))).toEqual({
      message: 'use phase invalid',
      code: 'GAP-INSTRUCTION-USE-001',
    });
    expect(captureMutation((r) => (r.trigger = 'bogus'))).toEqual({
      message: 'use trigger invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.cache_status = 'warm'))).toEqual({
      message: 'use cache_status invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // order: phase beats trigger, trigger beats required_instruction_ids
    const corruptPhaseAndTrigger = (r: Record<string, unknown>) => {
      r.phase = 'bogus';
      r.trigger = 'bogus';
    };

    expect(captureMutation(corruptPhaseAndTrigger).message).toBe('use phase invalid');

    const corruptTriggerAndList = (r: Record<string, unknown>) => {
      r.trigger = 'bogus';
      r.required_instruction_ids = 'x';
    };

    expect(captureMutation(corruptTriggerAndList).message).toBe('use trigger invalid');
  });

  test('required_instruction_ids errors keep strings() semantics', () => {
    expect(captureMutation((r) => (r.required_instruction_ids = 'x'))).toEqual({
      message: 'use required_instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.required_instruction_ids = ['a'.repeat(129)]))).toEqual({
      message: 'use required_instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(
      captureMutation((r) => (r.required_instruction_ids = Array.from({ length: 65 }, (_, i) => `id${i}`))).message,
    ).toBe('use required_instruction_ids invalid');
    expect(captureMutation((r) => (r.required_instruction_ids = ['a', 'a']))).toEqual({
      message: 'use required_instruction_ids contains duplicates',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // sensitive material inside the list is folded into the generic invalid error, not privacy
    expect(captureMutation((r) => (r.required_instruction_ids = [SECRET]))).toEqual({
      message: 'use required_instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // per-item RESULT_ID check runs after strings() passes
    expect(captureMutation((r) => (r.required_instruction_ids = ['BAD ID!']))).toEqual({
      message: 'use required instruction_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // order: duplicates beat per-item id errors, required field beats instruction_ids
    const corruptDupAndBadId = (r: Record<string, unknown>) => {
      r.required_instruction_ids = ['BAD ID!', 'BAD ID!'];
    };

    expect(captureMutation(corruptDupAndBadId).message).toBe('use required_instruction_ids contains duplicates');

    const corruptRequiredAndInstruction = (r: Record<string, unknown>) => {
      r.required_instruction_ids = ['BAD ID!'];
      r.instruction_ids = ['a', 'a'];
    };

    expect(captureMutation(corruptRequiredAndInstruction).message).toBe('use required instruction_id invalid');
  });

  test('instruction_ids errors keep strings() semantics without item regex', () => {
    expect(captureMutation((r) => (r.instruction_ids = []))).toEqual({
      message: 'use instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.instruction_ids = 'x')).message).toBe('use instruction_ids invalid');
    expect(captureMutation((r) => (r.instruction_ids = ['a', 'a']))).toEqual({
      message: 'use instruction_ids contains duplicates',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // items are NOT RESULT_ID-validated by strings(): a non-matching item reaches the later source_digests gate
    const corruptInstructionAndSources = (r: Record<string, unknown>) => {
      r.instruction_ids = ['BAD ID!'];
      r.source_digests = [];
    };

    expect(captureMutation(corruptInstructionAndSources).message).toBe('use source_digests invalid');
  });

  test('registry_digest errors', () => {
    expect(captureMutation((r) => (r.registry_digest = 'zz'))).toEqual({
      message: 'use registry_digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.registry_digest = 7)).message).toBe('use registry_digest invalid');

    // order: registry_digest beats source_digests
    const corruptRegistryAndSources = (r: Record<string, unknown>) => {
      r.registry_digest = 'zz';
      r.source_digests = [];
    };

    expect(captureMutation(corruptRegistryAndSources).message).toBe('use registry_digest invalid');
  });

  test('source_digests errors in legacy order', () => {
    expect(captureMutation((r) => (r.source_digests = 'x'))).toEqual({
      message: 'use source_digests invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.source_digests = [])).message).toBe('use source_digests invalid');

    const corruptTooMany = (r: Record<string, unknown>) => {
      r.source_digests = Array.from({ length: 65 }, (_, i) => ({
        instruction_id: `id${i}`,
        source_sha256: OTHER_HASH64,
      }));
    };

    expect(captureMutation(corruptTooMany).message).toBe('use source_digests invalid');

    expect(captureMutation((r) => (r.source_digests = [5]))).toEqual({
      message: 'use source digest must be a plain object',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    const corruptExtraKey = (r: Record<string, unknown>) => {
      r.source_digests = [{ instruction_id: 'fixture-instruction', source_sha256: OTHER_HASH64, extra: 1 }];
    };

    expect(captureMutation(corruptExtraKey)).toEqual({
      message: 'use source digest contains unsupported fields',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    const corruptBadInstructionId = (r: Record<string, unknown>) => {
      r.source_digests = [{ instruction_id: 'BAD ID!', source_sha256: OTHER_HASH64 }];
    };

    expect(captureMutation(corruptBadInstructionId)).toEqual({
      message: 'use source instruction_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    const corruptBadSha = (r: Record<string, unknown>) => {
      r.source_digests = [{ instruction_id: 'fixture-instruction', source_sha256: 'zz' }];
    };

    expect(captureMutation(corruptBadSha)).toEqual({
      message: 'use source_sha256 invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    const corruptUnselected = (r: Record<string, unknown>) => {
      r.source_digests = [{ instruction_id: 'other-instruction', source_sha256: OTHER_HASH64 }];
    };

    expect(captureMutation(corruptUnselected)).toEqual({
      message: 'use source_digests contains an unselected instruction',
      code: 'GAP-INSTRUCTION-USE-BINDING-001',
    });

    // duplicates fire before the sha check of the same item
    const corruptDupSha = (r: Record<string, unknown>) => {
      r.source_digests = [
        { instruction_id: 'fixture-instruction', source_sha256: OTHER_HASH64 },
        { instruction_id: 'fixture-instruction', source_sha256: 'c'.repeat(64) },
      ];
    };

    expect(captureMutation(corruptDupSha)).toEqual({
      message: 'use source_digests contains duplicates',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // incomplete coverage after the item loop
    const corruptIncomplete = (r: Record<string, unknown>) => {
      r.instruction_ids = ['fixture-instruction', 'second-instruction'];
    };

    expect(captureMutation(corruptIncomplete)).toEqual({
      message: 'use source_digests are incomplete',
      code: 'GAP-INSTRUCTION-USE-BINDING-001',
    });

    // order: unselected instruction beats duplicates; incomplete beats cache_status
    const corruptUnselectedTwice = (r: Record<string, unknown>) => {
      r.source_digests = [
        { instruction_id: 'other-instruction', source_sha256: OTHER_HASH64 },
        { instruction_id: 'other-instruction', source_sha256: OTHER_HASH64 },
      ];
    };

    expect(captureMutation(corruptUnselectedTwice).message).toBe(
      'use source_digests contains an unselected instruction',
    );

    const corruptIncompleteAndCache = (r: Record<string, unknown>) => {
      r.instruction_ids = ['fixture-instruction', 'second-instruction'];
      r.cache_status = 'warm';
    };

    expect(captureMutation(corruptIncompleteAndCache).message).toBe('use source_digests are incomplete');
  });

  test('actor errors keep the privacy distinction', () => {
    expect(captureMutation((r) => (r.actor = 5))).toEqual({
      message: 'use actor invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.actor = 'a'.repeat(257))).message).toBe('use actor invalid');
    expect(captureMutation((r) => (r.actor = SECRET))).toEqual({
      message: 'use actor contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });

    // order: cache_status beats actor, actor beats pointer
    const corruptCacheAndActor = (r: Record<string, unknown>) => {
      r.cache_status = 'warm';
      r.actor = 5;
    };

    expect(captureMutation(corruptCacheAndActor).message).toBe('use cache_status invalid');

    const corruptActorAndPointer = (r: Record<string, unknown>) => {
      r.actor = 5;
      r.pointer = '/abs/path';
    };

    expect(captureMutation(corruptActorAndPointer).message).toBe('use actor invalid');
  });

  test('pointer errors distinguish unsafe paths from privacy', () => {
    expect(captureMutation((r) => (r.pointer = 5))).toEqual({
      message: 'use pointer invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.pointer = '/abs/path'))).toEqual({
      message: 'use pointer unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });
    expect(captureMutation((r) => (r.pointer = 'a/../b')).message).toBe('use pointer unsafe');
    expect(captureMutation((r) => (r.pointer = 'a\\b')).message).toBe('use pointer unsafe');
    expect(captureMutation((r) => (r.pointer = 'a:b')).message).toBe('use pointer unsafe');

    // text() privacy check runs before the unsafe-path check
    expect(captureMutation((r) => (r.pointer = SECRET))).toEqual({
      message: 'use pointer contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
  });

  test('timestamp errors distinguish invalid formats from future stamps', () => {
    expect(captureMutation((r) => (r.timestamp = 'not-a-timestamp'))).toEqual({
      message: 'use timestamp invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.timestamp = 'a'.repeat(65))).message).toBe('use timestamp invalid');
    expect(captureMutation((r) => (r.timestamp = 5)).message).toBe('use timestamp invalid');

    const future = new Date(Date.now() + 900_000).toISOString();

    expect(captureMutation((r) => (r.timestamp = future))).toEqual({
      message: 'use timestamp is in the future',
      code: 'GAP-RESEARCH-DECISION-TIMESTAMP-001',
    });

    // order: timestamp beats digest errors
    const corruptTimestampAndDigest = (r: Record<string, unknown>) => {
      r.timestamp = 'not-a-timestamp';
      r.digest = 'zz';
    };

    expect(captureMutation(corruptTimestampAndDigest).message).toBe('use timestamp invalid');
  });

  test('digest errors distinguish format from mismatch', () => {
    expect(captureMutation((r) => (r.digest = 'zz'))).toEqual({
      message: 'InstructionActivationUse digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(captureMutation((r) => (r.digest = 'c'.repeat(64)))).toEqual({
      message: 'InstructionActivationUse digest mismatch',
      code: 'GAP-RESEARCH-DECISION-DIGEST-001',
    });

    const missing = makeUse();

    delete missing.digest;
    expect(capture(() => validateActivationUse(missing))).toEqual({
      message: 'InstructionActivationUse digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
  });
});
