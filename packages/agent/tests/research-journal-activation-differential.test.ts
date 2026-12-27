import { describe, expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import { validateActivationUse, type JsonRecord } from '../src/research-journal-contract.ts';
import { captureResearchDecisionError as capture } from './helpers/research-decision-error.ts';

const HASH64 = 'a'.repeat(64);
const OTHER_HASH64 = 'b'.repeat(64);
const SECRET = 'token=abcd1234secret';
const JSON_SCHEMA_URI = 'https://json-schema.org/draft/2020-12/schema';

// Producer: canonical activation-use row; mutations below corrupt it while staying JSON-typed.
function useBody(): JsonRecord {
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

function makeUse(fields: JsonRecord = {}): JsonRecord {
  const row: JsonRecord = { ...useBody(), ...fields };

  if (!('digest' in row)) row.digest = canonicalJsonDigest(row);

  return row;
}

function failure(fields: JsonRecord) {
  const row = makeUse(fields);

  return capture(() => validateActivationUse(row));
}

describe('validateActivationUse legacy golden behaviors', () => {
  test('valid minimal activation use passes through fields', () => {
    const row = makeUse();
    const expected = structuredClone(row);
    const out = validateActivationUse(row);
    expect<object>(out).toStrictEqual(expected);
    expect(out.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  test('$schema metadata is accepted when it is the JSON Schema URI', () => {
    const out = validateActivationUse(makeUse({ $schema: JSON_SCHEMA_URI }));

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
    expect(failure({ schema: 'InstructionActivationUse/v2' })).toEqual({
      message: 'InstructionActivationUse schema invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ extra: 1 })).toEqual({
      message: 'InstructionActivationUse contains unsupported fields',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });
    expect(failure({ $schema: 'http://example.com' })).toEqual({
      message: 'InstructionActivationUse metadata is invalid',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    // order: schema literal beats extra keys, extra keys beats bad metadata, metadata beats field errors
    expect(
      failure({
        schema: 'x',
        extra: 1,
        $schema: 'http://example.com',
        use_id: 'BAD ID!',
      }).message,
    ).toBe('InstructionActivationUse schema invalid');

    expect(
      failure({
        extra: 1,
        $schema: 'http://example.com',
        use_id: 'BAD ID!',
      }).message,
    ).toBe('InstructionActivationUse contains unsupported fields');

    expect(
      failure({
        $schema: 'http://example.com',
        use_id: 'BAD ID!',
      }).message,
    ).toBe('InstructionActivationUse metadata is invalid');
  });

  test('use_id errors', () => {
    expect(failure({ use_id: 'BAD ID!' })).toEqual({
      message: 'use_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ use_id: '' }).message).toBe('use_id invalid');
    expect(failure({ use_id: 5 }).message).toBe('use_id invalid');
    expect(failure({ use_id: 'a'.repeat(257) }).message).toBe('use_id invalid');
  });

  test('text field errors in legacy order with distinct privacy errors', () => {
    expect(failure({ work_item_id: 5 }).message).toBe('use work_item_id invalid');
    expect(failure({ work_item_id: '' }).message).toBe('use work_item_id invalid');
    expect(failure({ work_item_id: '   ' }).message).toBe('use work_item_id invalid');
    expect(failure({ work_item_id: 'a\nb' }).message).toBe('use work_item_id invalid');
    expect(failure({ work_item_id: 'a'.repeat(257) }).message).toBe('use work_item_id invalid');
    expect(failure({ source_revision: 'a'.repeat(2049) }).message).toBe('use source_revision invalid');
    expect(failure({ scope_id: 'a'.repeat(513) }).message).toBe('use scope_id invalid');
    expect(failure({ lane: 'a'.repeat(129) }).message).toBe('use lane invalid');

    // sensitive material is a distinct privacy error per field
    expect(failure({ work_item_id: SECRET })).toEqual({
      message: 'use work_item_id contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
    expect(failure({ source_revision: SECRET })).toEqual({
      message: 'use source_revision contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
    expect(failure({ scope_id: SECRET })).toEqual({
      message: 'use scope_id contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
    expect(failure({ work_item_id: SECRET, phase: 'invalid' })).toEqual({
      message: 'use work_item_id contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
    expect(failure({ lane: SECRET })).toEqual({
      message: 'use lane contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });

    // order: earlier field wins even when later field is invalid
    expect(
      failure({
        use_id: 'BAD ID!',
        work_item_id: SECRET,
      }).message,
    ).toBe('use_id invalid');

    expect(
      failure({
        work_item_id: SECRET,
        scope_id: 'a'.repeat(513),
      }).message,
    ).toBe('use work_item_id contains sensitive material');
  });

  test('enum errors carry their legacy codes', () => {
    expect(failure({ risk: 'urgent' })).toEqual({
      message: 'use risk invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ risk: 5 }).message).toBe('use risk invalid');
    expect(failure({ phase: 'bogus' })).toEqual({
      message: 'use phase invalid',
      code: 'GAP-INSTRUCTION-USE-001',
    });
    expect(failure({ trigger: 'bogus' })).toEqual({
      message: 'use trigger invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ cache_status: 'warm' })).toEqual({
      message: 'use cache_status invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // order: phase beats trigger, trigger beats required_instruction_ids
    expect(
      failure({
        phase: 'bogus',
        trigger: 'bogus',
      }).message,
    ).toBe('use phase invalid');

    expect(
      failure({
        trigger: 'bogus',
        required_instruction_ids: 'x',
      }).message,
    ).toBe('use trigger invalid');
  });

  test('required_instruction_ids errors keep strings() semantics', () => {
    expect(failure({ required_instruction_ids: 'x' })).toEqual({
      message: 'use required_instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ required_instruction_ids: ['a'.repeat(129)] })).toEqual({
      message: 'use required_instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ required_instruction_ids: Array.from({ length: 65 }, (_, i) => `id${i}`) }).message).toBe(
      'use required_instruction_ids invalid',
    );
    expect(failure({ required_instruction_ids: ['a', 'a'] })).toEqual({
      message: 'use required_instruction_ids contains duplicates',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // sensitive material inside the list is folded into the generic invalid error, not privacy
    expect(failure({ required_instruction_ids: [SECRET] })).toEqual({
      message: 'use required_instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // per-item RESULT_ID check runs after strings() passes
    expect(failure({ required_instruction_ids: ['BAD ID!'] })).toEqual({
      message: 'use required instruction_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // order: duplicates beat per-item id errors, required field beats instruction_ids
    expect(
      failure({
        required_instruction_ids: ['BAD ID!', 'BAD ID!'],
      }).message,
    ).toBe('use required_instruction_ids contains duplicates');

    expect(
      failure({
        required_instruction_ids: ['BAD ID!'],
        instruction_ids: ['a', 'a'],
      }).message,
    ).toBe('use required instruction_id invalid');
  });

  test('instruction_ids errors keep strings() semantics without item regex', () => {
    expect(failure({ instruction_ids: [] })).toEqual({
      message: 'use instruction_ids invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ instruction_ids: 'x' }).message).toBe('use instruction_ids invalid');
    expect(failure({ instruction_ids: ['a', 'a'] })).toEqual({
      message: 'use instruction_ids contains duplicates',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // items are NOT RESULT_ID-validated by strings(): a non-matching item reaches the later source_digests gate
    expect(
      failure({
        instruction_ids: ['BAD ID!'],
        source_digests: [],
      }).message,
    ).toBe('use source_digests invalid');
  });

  test('registry_digest errors', () => {
    expect(failure({ registry_digest: 'zz' })).toEqual({
      message: 'use registry_digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ registry_digest: 7 }).message).toBe('use registry_digest invalid');

    // order: registry_digest beats source_digests
    expect(
      failure({
        registry_digest: 'zz',
        source_digests: [],
      }).message,
    ).toBe('use registry_digest invalid');
  });

  test('source_digests errors in legacy order', () => {
    const sparse = [{ instruction_id: 'unselected', source_sha256: OTHER_HASH64 }];
    sparse.length = 2;
    const oversized = Array.from({ length: 65 }, (_, i) => ({ instruction_id: `id${i}`, source_sha256: OTHER_HASH64 }));

    for (const source_digests of ['x', [], sparse, oversized]) {
      expect(capture(() => validateActivationUse({ ...useBody(), source_digests }))).toEqual({
        message: 'use source_digests invalid',
        code: 'GAP-RESEARCH-DECISION-001',
      });
    }

    expect(failure({ source_digests: [5] })).toEqual({
      message: 'use source digest must be a plain object',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      failure({
        source_digests: [{ instruction_id: 'fixture-instruction', source_sha256: OTHER_HASH64, extra: 1 }],
      }),
    ).toEqual({
      message: 'use source digest contains unsupported fields',
      code: 'GAP-RESEARCH-DECISION-SCHEMA-001',
    });

    expect(
      failure({
        source_digests: [{ instruction_id: 'BAD ID!', source_sha256: OTHER_HASH64 }],
      }),
    ).toEqual({
      message: 'use source instruction_id invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    expect(
      failure({
        source_digests: [{ instruction_id: 'fixture-instruction', source_sha256: 'zz' }],
      }),
    ).toEqual({
      message: 'use source_sha256 invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    expect(
      failure({
        source_digests: [{ instruction_id: 'other-instruction', source_sha256: OTHER_HASH64 }],
      }),
    ).toEqual({
      message: 'use source_digests contains an unselected instruction',
      code: 'GAP-INSTRUCTION-USE-BINDING-001',
    });

    // duplicates fire before the sha check of the same item
    expect(
      failure({
        source_digests: [
          { instruction_id: 'fixture-instruction', source_sha256: OTHER_HASH64 },
          { instruction_id: 'fixture-instruction', source_sha256: 'c'.repeat(64) },
        ],
      }),
    ).toEqual({
      message: 'use source_digests contains duplicates',
      code: 'GAP-RESEARCH-DECISION-001',
    });

    // incomplete coverage after the item loop
    expect(
      failure({
        instruction_ids: ['fixture-instruction', 'second-instruction'],
      }),
    ).toEqual({
      message: 'use source_digests are incomplete',
      code: 'GAP-INSTRUCTION-USE-BINDING-001',
    });

    // order: unselected instruction beats duplicates; incomplete beats cache_status
    expect(
      failure({
        source_digests: [
          { instruction_id: 'other-instruction', source_sha256: OTHER_HASH64 },
          { instruction_id: 'other-instruction', source_sha256: OTHER_HASH64 },
        ],
      }).message,
    ).toBe('use source_digests contains an unselected instruction');

    expect(
      failure({
        instruction_ids: ['fixture-instruction', 'second-instruction'],
        cache_status: 'warm',
      }).message,
    ).toBe('use source_digests are incomplete');
  });

  test('actor errors keep the privacy distinction', () => {
    expect(failure({ actor: 5 })).toEqual({
      message: 'use actor invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ actor: 'a'.repeat(257) }).message).toBe('use actor invalid');
    expect(failure({ actor: SECRET })).toEqual({
      message: 'use actor contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });

    // order: cache_status beats actor, actor beats pointer
    expect(
      failure({
        cache_status: 'warm',
        actor: 5,
      }).message,
    ).toBe('use cache_status invalid');

    expect(
      failure({
        actor: 5,
        pointer: '/abs/path',
      }).message,
    ).toBe('use actor invalid');
  });

  test('pointer errors distinguish unsafe paths from privacy', () => {
    expect(failure({ pointer: 5 })).toEqual({
      message: 'use pointer invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ pointer: '/abs/path' })).toEqual({
      message: 'use pointer unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });
    expect(failure({ pointer: 'a/../b' }).message).toBe('use pointer unsafe');
    expect(failure({ pointer: 'a\\b' }).message).toBe('use pointer unsafe');
    expect(failure({ pointer: 'a:b' }).message).toBe('use pointer unsafe');

    // text() privacy check runs before the unsafe-path check
    expect(failure({ pointer: SECRET })).toEqual({
      message: 'use pointer contains sensitive material',
      code: 'GAP-RESEARCH-DECISION-PRIVACY-001',
    });
  });

  test('timestamp errors distinguish invalid formats from future stamps', () => {
    expect(failure({ timestamp: 'not-a-timestamp' })).toEqual({
      message: 'use timestamp invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ timestamp: 'a'.repeat(65) }).message).toBe('use timestamp invalid');
    expect(failure({ timestamp: 5 }).message).toBe('use timestamp invalid');

    const future = new Date(Date.now() + 900_000).toISOString();

    expect(failure({ timestamp: future })).toEqual({
      message: 'use timestamp is in the future',
      code: 'GAP-RESEARCH-DECISION-TIMESTAMP-001',
    });

    // order: timestamp beats digest errors
    expect(
      failure({
        timestamp: 'not-a-timestamp',
        digest: 'zz',
      }).message,
    ).toBe('use timestamp invalid');
  });

  test('digest errors distinguish format from mismatch', () => {
    expect(failure({ digest: 'zz' })).toEqual({
      message: 'InstructionActivationUse digest invalid',
      code: 'GAP-RESEARCH-DECISION-001',
    });
    expect(failure({ digest: 'c'.repeat(64) })).toEqual({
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
