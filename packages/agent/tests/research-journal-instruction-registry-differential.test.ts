/* oxlint-disable anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { digest, sha256, validateInstructionRegistry, type JsonRecord } from '../src/research-journal-contract.ts';

const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const DEFAULT_CODE = 'GAP-RESEARCH-DECISION-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const TIMESTAMP = 'GAP-RESEARCH-DECISION-TIMESTAMP-001';
const ARRAY = 'GAP-RESEARCH-DECISION-ARRAY-001';
const REGISTRY_SCHEMA = 'GAP-INSTRUCTION-REGISTRY-001';
const REGISTRY_SECURITY = 'GAP-INSTRUCTION-REGISTRY-SECURITY-001';
const REGISTRY_DIGEST = 'GAP-INSTRUCTION-REGISTRY-DIGEST-001';
const SOURCE_BOUND = 'GAP-INSTRUCTION-SOURCE-BOUND-001';
const SOURCE_STALE = 'GAP-INSTRUCTION-SOURCE-STALE-001';

const CONTENT = 'Lane guidance for the verified repository workflow route.';

// Producer: canonical instruction-entry row; mutations below corrupt it while staying JSON-typed.
function makeInstruction(index = 0, mutate?: (row: JsonRecord) => void): JsonRecord {
  const row: JsonRecord = {
    instruction_id: `lane-instruction-${index}`,
    owner: 'coordinator',
    revision: 1,
    source_path: `agent-runtime.config.v1.yaml#research_decision.registry.instructions.${index}`,
    source_sha256: sha256(CONTENT),
    summary_sha256: sha256(CONTENT.slice(0, 512)),
    activation_class: 'always_on',
    triggers: [],
    phases: [],
    lanes: [],
    output_schema: 'LaneOutput/v1',
    max_bytes: 4096,
    privacy: 'internal',
    status: 'active',
    content: CONTENT,
  };

  mutate?.(row);

  return row;
}

function makeRegistry(mutate?: (row: JsonRecord) => void): JsonRecord {
  return makeRegistryWithInstructions([makeInstruction()], mutate);
}

// Producer: canonical registry envelope; mutations below corrupt it while staying JSON-typed.
function makeRegistryWithInstructions(
  instructions: readonly JsonRecord[],
  mutate?: (row: JsonRecord) => void,
): JsonRecord {
  const base: JsonRecord = {
    schema: 'InstructionRegistry/v1',
    registry_id: 'research-registry-1',
    revision: 1,
    source_revision: 'rev-1',
    instructions: [...instructions],
    updated_at: new Date(Date.now() + 60_000).toISOString(),
  };

  const row: JsonRecord = { ...base, digest: digest(base) };

  mutate?.(row);

  return row;
}

// recomputes the registry digest over the mutated row so success-path boundary tests reach the field under test
function reDigest(row: JsonRecord): JsonRecord {
  const base = { ...row };

  delete base.digest;
  row.digest = digest(base);

  return row;
}

function capture<T>(fn: () => T): { message: string; code: string } {
  try {
    fn();
  } catch (e) {
    // SAFETY: caught values are Error-shaped by construction (fail() throws ResearchDecisionError); code narrows to string because only ResearchDecisionError carries one.
    const err = e as { message?: unknown; code?: string };

    return { message: String(err?.message ?? e), code: err?.code ?? '' };
  }

  throw new Error('expected function to throw');
}

describe('validateInstructionRegistry legacy golden behaviors', () => {
  test('valid registry passes through normalized fields', () => {
    const out = validateInstructionRegistry(makeRegistry());

    expect(out.schema).toBe('InstructionRegistry/v1');
    expect(out.registry_id).toBe('research-registry-1');
    expect(out.revision).toBe(1);
    expect(out.source_revision).toBe('rev-1');
    expect(out.instructions).toHaveLength(1);
    expect(out.instructions[0]?.instruction_id).toBe('lane-instruction-0');
    expect(out.instructions[0]?.revision).toBe(1);
    expect(out.instructions[0]?.max_bytes).toBe(4096);
    expect(Number.isInteger(out.revision)).toBe(true);
    expect(Number.isInteger(out.instructions[0]?.max_bytes)).toBe(true);
    expect(out.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  test('non-record and non-canonical gates come first', () => {
    for (const bad of [null, [], 'registry', 5, true]) {
      expect(capture(() => validateInstructionRegistry(bad))).toEqual({
        message: 'instruction registry must be a plain object',
        code: SCHEMA,
      });
    }
  });

  test('schema identity gate precedes everything else', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.schema = 'InstructionRegistry/v2';
          }),
        ),
      ),
    ).toEqual({ message: 'instruction registry schema invalid', code: REGISTRY_SCHEMA });
  });

  test('strict key set on the registry', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.extra = 1;
          }),
        ),
      ),
    ).toEqual({ message: 'instruction registry contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            delete r.registry_id;
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });
  });

  test('optional $schema must be the canonical JSON Schema URI and participates in the digest', () => {
    const withSchema = makeRegistry((r) => {
      r.$schema = 'https://json-schema.org/draft/2020-12/schema';
    });

    expect(capture(() => validateInstructionRegistry(withSchema))).toEqual({
      message: 'instruction registry digest mismatch',
      code: REGISTRY_DIGEST,
    });

    const base: JsonRecord = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      schema: 'InstructionRegistry/v1',
      registry_id: 'research-registry-1',
      revision: 1,
      source_revision: 'rev-1',
      instructions: [makeInstruction()],
      updated_at: new Date(Date.now() + 60_000).toISOString(),
    };

    const out = validateInstructionRegistry({ ...base, digest: digest(base) });

    expect(out.$schema).toBe('https://json-schema.org/draft/2020-12/schema');

    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.$schema = 'https://example.com/schema';
          }),
        ),
      ),
    ).toEqual({ message: 'InstructionRegistry metadata is invalid', code: SCHEMA });
  });

  test('registry_id corruptions in legacy order', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = 'BAD ID!';
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = '_leading';
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = ' '.repeat(3);
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = 'a\nb';
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = 'x'.repeat(257);
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = 5;
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });
    // sensitive material is checked before the pattern gate
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = 'token=abc12345';
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id contains sensitive material', code: PRIVACY });

    // boundary: 256 characters passes
    const boundary = reDigest(
      makeRegistry((r) => {
        r.registry_id = 'a'.repeat(256);
      }),
    );

    expect(validateInstructionRegistry(boundary).registry_id).toBe('a'.repeat(256));
  });

  test('registry revision gate rejects every non-integer-and-below-one coercion quirk', () => {
    for (const bad of ['1', 0, -0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, true, null]) {
      expect(
        capture(() =>
          validateInstructionRegistry(
            makeRegistry((r) => {
              r.revision = bad;
            }),
          ),
        ),
      ).toEqual({ message: 'registry revision invalid', code: DEFAULT_CODE });
    }

    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            delete r.revision;
          }),
        ),
      ),
    ).toEqual({ message: 'registry revision invalid', code: DEFAULT_CODE });
  });

  test('source_revision corruptions', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.source_revision = '';
          }),
        ),
      ),
    ).toEqual({ message: 'registry source_revision invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.source_revision = '\t';
          }),
        ),
      ),
    ).toEqual({ message: 'registry source_revision invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.source_revision = 'a\r\nb';
          }),
        ),
      ),
    ).toEqual({ message: 'registry source_revision invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.source_revision = 'x'.repeat(2049);
          }),
        ),
      ),
    ).toEqual({ message: 'registry source_revision invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.source_revision = 'token=abc12345';
          }),
        ),
      ),
    ).toEqual({ message: 'registry source_revision contains sensitive material', code: PRIVACY });

    const boundary = reDigest(
      makeRegistry((r) => {
        r.source_revision = 'x'.repeat(2048);
      }),
    );

    expect(validateInstructionRegistry(boundary).source_revision).toBe('x'.repeat(2048));
  });

  test('updated_at date gate and future guard', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.updated_at = 'not-a-date';
          }),
        ),
      ),
    ).toEqual({ message: 'registry updated_at invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.updated_at = '2020-01-01T00:00:00Z\n';
          }),
        ),
      ),
    ).toEqual({ message: 'registry updated_at invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.updated_at = '2020-13-01T00:00:00Z';
          }),
        ),
      ),
    ).toEqual({ message: 'registry updated_at invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.updated_at = new Date(Date.now() + 400_000).toISOString();
          }),
        ),
      ),
    ).toEqual({ message: 'registry updated_at is in the future', code: TIMESTAMP });
  });

  test('instructions array semantics: non-array, bounds, sparse holes', () => {
    for (const bad of [null, {}, 'instructions', 5]) {
      expect(
        capture(() =>
          validateInstructionRegistry(
            makeRegistry((r) => {
              r.instructions = bad;
            }),
          ),
        ),
      ).toEqual({ message: 'registry instructions invalid', code: DEFAULT_CODE });
    }

    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [];
          }),
        ),
      ),
    ).toEqual({ message: 'registry instructions invalid', code: DEFAULT_CODE });

    const overflow = makeRegistry((r) => {
      r.instructions = Array.from({ length: 65 }, (_, index) => makeInstruction(index));
    });

    expect(capture(() => validateInstructionRegistry(overflow))).toEqual({
      message: 'registry instructions invalid',
      code: DEFAULT_CODE,
    });

    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            // sparse shape without the delete operator: index 0 stays a hole
            const sparse: CanonicalJsonValue[] = [];

            sparse[1] = makeInstruction(1);
            r.instructions = sparse;
          }),
        ),
      ),
    ).toEqual({ message: 'registry instructions contains sparse holes', code: ARRAY });

    const boundary = reDigest(
      makeRegistry((r) => {
        r.instructions = Array.from({ length: 64 }, (_, index) => makeInstruction(index));
      }),
    );

    expect(validateInstructionRegistry(boundary).instructions).toHaveLength(64);
  });

  test('duplicate instruction ids are rejected after entry validation', () => {
    const duplicate = makeRegistry((r) => {
      const second = makeInstruction(1);

      second.instruction_id = 'lane-instruction-0';
      r.instructions = [makeInstruction(0), second];
    });

    expect(capture(() => validateInstructionRegistry(duplicate))).toEqual({
      message: 'registry contains duplicate instruction',
      code: DEFAULT_CODE,
    });
  });

  test('registry digest format and digest match gates', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.digest = 'a'.repeat(63);
          }),
        ),
      ),
    ).toEqual({ message: 'registry digest invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.digest = 'A'.repeat(64);
          }),
        ),
      ),
    ).toEqual({ message: 'registry digest invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.digest = 'b'.repeat(64);
          }),
        ),
      ),
    ).toEqual({ message: 'instruction registry digest mismatch', code: REGISTRY_DIGEST });

    // tampering with an instruction after digest computation is caught by the match gate
    const instructions: [JsonRecord] = [makeInstruction()];
    const tampered = makeRegistryWithInstructions(instructions);

    instructions[0].owner = 'someone-else';

    expect(capture(() => validateInstructionRegistry(tampered))).toEqual({
      message: 'instruction registry digest mismatch',
      code: REGISTRY_DIGEST,
    });

    // recomputing the digest over the tampered row restores validity
    const tamperedDigestFix = reDigest(tampered);

    expect(validateInstructionRegistry(tamperedDigestFix).instructions[0]?.owner).toBe('someone-else');
  });

  test('entry non-record and strict key gates', () => {
    for (const bad of [null, 42, []]) {
      expect(
        capture(() =>
          validateInstructionRegistry(
            makeRegistry((r) => {
              r.instructions = [bad];
            }),
          ),
        ),
      ).toEqual({ message: 'instruction must be a plain object', code: SCHEMA });
    }

    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.extra = 1))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction contains unsupported fields', code: SCHEMA });
  });

  test('entry id/owner/revision corruptions in legacy order', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.instruction_id = 'BAD ID!'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.instruction_id = '_lane'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.instruction_id = 'x'.repeat(129)))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction_id invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.owner = '   '))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction owner invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.owner = 'x'.repeat(257)))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction owner invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.owner = 'token=abc12345'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction owner contains sensitive material', code: PRIVACY });

    for (const bad of ['1', 0, -1, 1.5, true]) {
      expect(
        capture(() =>
          validateInstructionRegistry(
            makeRegistry((r) => {
              r.instructions = [makeInstruction(0, (entry) => (entry.revision = bad))];
            }),
          ),
        ),
      ).toEqual({ message: 'instruction revision invalid', code: DEFAULT_CODE });
    }
  });

  test('entry source_path binding quirks', () => {
    // safePointer basic failures precede the binding pattern
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.source_path = '../escape'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction source_path unsafe', code: 'GAP-RESEARCH-DECISION-SECURITY-001' });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.source_path = 'route/token=1'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction source_path contains sensitive material', code: PRIVACY });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.source_path = ''))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction source_path invalid', code: DEFAULT_CODE });

    // exact-prefix and trailing-index quirks
    for (const bad of [
      'agent-runtime.config.v1.yml#research_decision.registry.instructions.0',
      'agent-runtime.config.v1.yaml#research_decision.registry.instructions.x',
      'agent-runtime.config.v1.yaml#research_decision.registry.instructions.-1',
      'agent-runtime.config.v1.yaml#research_decision.registry.instructions.0 ',
      'AGENT-runtime.config.v1.yaml#research_decision.registry.instructions.0',
    ]) {
      expect(
        capture(() =>
          validateInstructionRegistry(
            makeRegistry((r) => {
              r.instructions = [makeInstruction(0, (entry) => (entry.source_path = bad))];
            }),
          ),
        ),
      ).toEqual({ message: 'instruction source binding escapes candidate authority', code: REGISTRY_SECURITY });
    }
  });

  test('entry digest corruptions and stale-binding codes', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.source_sha256 = 'a'.repeat(63)))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction source_sha256 invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.source_sha256 = 'b'.repeat(64)))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction source digest mismatch', code: SOURCE_STALE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.summary_sha256 = 'c'.repeat(64)))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction summary digest mismatch', code: SOURCE_STALE });

    // quirk: content shorter than 512 bytes makes the summary digest equal to the full-content digest
    const short = reDigest(
      makeRegistry((r) => {
        r.instructions = [
          makeInstruction(0, (entry) => {
            entry.content = 'short content';
            entry.source_sha256 = sha256('short content');
            entry.summary_sha256 = sha256('short content'.slice(0, 512));
          }),
        ];
      }),
    );

    expect(validateInstructionRegistry(short).instructions[0]?.content).toBe('short content');
  });

  test('entry enum corruptions', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.activation_class = 'Always_On'))];
          }),
        ),
      ),
    ).toEqual({ message: 'activation_class invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.privacy = 'confidential'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction privacy invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.status = 'retired'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction status invalid', code: DEFAULT_CODE });

    for (const activationClass of ['always_on', 'lane_entry', 'triggered_domain', 'closure_reflection'] as const) {
      const row = reDigest(
        makeRegistry((r) => {
          r.instructions = [makeInstruction(0, (entry) => (entry.activation_class = activationClass))];
        }),
      );

      expect(validateInstructionRegistry(row).instructions[0]?.activation_class).toBe(activationClass);
    }
  });

  test('entry triggers/phases/lanes array semantics', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.triggers = 'nope'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction triggers invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.triggers = ['Bad Trigger']))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction trigger invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.triggers = ['t1', 't1']))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction triggers contains duplicates', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [
              makeInstruction(0, (entry) => (entry.triggers = Array.from({ length: 33 }, (_, i) => `t${i}`))),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction triggers invalid', code: DEFAULT_CODE });

    // boundary: exactly 32 entries is valid
    const triggerBoundary = reDigest(
      makeRegistry((r) => {
        r.instructions = [
          makeInstruction(0, (entry) => (entry.triggers = Array.from({ length: 32 }, (_, i) => `t${i}`))),
        ];
      }),
    );

    expect(validateInstructionRegistry(triggerBoundary).instructions[0]?.triggers).toHaveLength(32);
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.phases = ['Phase']))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction phase invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [
              makeInstruction(0, (entry) => (entry.lanes = Array.from({ length: 17 }, (_, i) => `l${i}`))),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction lanes invalid', code: DEFAULT_CODE });

    const valid = reDigest(
      makeRegistry((r) => {
        r.instructions = [
          makeInstruction(0, (entry) => {
            entry.triggers = Array.from({ length: 32 }, (_, i) => `t${i}`);
            entry.phases = Array.from({ length: 16 }, (_, i) => `p${i}`);
            entry.lanes = Array.from({ length: 16 }, (_, i) => `l${i}`);
          }),
        ];
      }),
    );

    const out = validateInstructionRegistry(valid);

    expect(out.instructions[0]?.triggers).toHaveLength(32);
    expect(out.instructions[0]?.phases).toHaveLength(16);
    expect(out.instructions[0]?.lanes).toHaveLength(16);
  });

  test('entry output_schema pattern', () => {
    // quirk: the leading character class is [A-Za-z], so lowercase first letters are accepted
    const valid = reDigest(
      makeRegistry((r) => {
        r.instructions = [makeInstruction(0, (entry) => (entry.output_schema = 'laneoutput/v1'))];
      }),
    );

    expect(validateInstructionRegistry(valid).instructions[0]?.output_schema).toBe('laneoutput/v1');

    for (const bad of ['LaneOutput/v2', 'Lane Output/v1', '1Lane/v1', 'LaneOutput/v1 ']) {
      expect(
        capture(() =>
          validateInstructionRegistry(
            makeRegistry((r) => {
              r.instructions = [makeInstruction(0, (entry) => (entry.output_schema = bad))];
            }),
          ),
        ),
      ).toEqual({ message: 'instruction output_schema invalid', code: DEFAULT_CODE });
    }
  });

  test('entry max_bytes bounds and String-coercion quirks', () => {
    for (const bad of [1023, 4 * 1024 * 1024 + 1, '1024', 0, -1, 1.5, true]) {
      expect(
        capture(() =>
          validateInstructionRegistry(
            makeRegistry((r) => {
              r.instructions = [makeInstruction(0, (entry) => (entry.max_bytes = bad))];
            }),
          ),
        ),
      ).toEqual({ message: 'instruction max_bytes invalid', code: DEFAULT_CODE });
    }

    for (const good of [1024, 4 * 1024 * 1024]) {
      const row = reDigest(
        makeRegistry((r) => {
          r.instructions = [makeInstruction(0, (entry) => (entry.max_bytes = good))];
        }),
      );

      expect(validateInstructionRegistry(row).instructions[0]?.max_bytes).toBe(good);
    }
  });

  test('entry content bounds, forbidden alias and digest ordering', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.content = ''))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction content invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.content = '   '))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction content invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.content = 'a\nb'))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction content invalid', code: DEFAULT_CODE });
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [makeInstruction(0, (entry) => (entry.content = 'x'.repeat(65_537)))];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction content invalid', code: DEFAULT_CODE });

    // forbidden alias fires before the source digest check
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [
              makeInstruction(0, (entry) => (entry.content = 'Run the /vida-agent workflow with care.')),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction content contains forbidden command alias', code: REGISTRY_SECURITY });

    // byte-length quirk: multi-byte content exceeding max_bytes in bytes while shorter in characters
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [
              makeInstruction(0, (entry) => {
                entry.content = 'a'.repeat(1000) + 'é'.repeat(200);
                entry.max_bytes = 1024;
              }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction content exceeds max_bytes', code: SOURCE_BOUND });

    // exact byte budget passes
    const exact = reDigest(
      makeRegistry((r) => {
        r.instructions = [
          makeInstruction(0, (entry) => {
            entry.content = 'a'.repeat(1024);
            entry.source_sha256 = sha256('a'.repeat(1024));
            entry.summary_sha256 = sha256('a'.repeat(1024).slice(0, 512));
            entry.max_bytes = 1024;
          }),
        ];
      }),
    );

    expect(validateInstructionRegistry(exact).instructions[0]?.content).toBe('a'.repeat(1024));
  });

  test('cross-field precedence follows legacy evaluation order', () => {
    // registry_id beats revision
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.registry_id = 'BAD ID!';
            r.revision = 0;
          }),
        ),
      ),
    ).toEqual({ message: 'registry_id invalid', code: DEFAULT_CODE });

    // updated_at beats the instructions array gate
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.updated_at = 'not-a-date';
            r.instructions = [];
          }),
        ),
      ),
    ).toEqual({ message: 'registry updated_at invalid', code: DEFAULT_CODE });

    // the instructions array gate beats the digest format gate
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [];
            r.digest = 'xyz';
          }),
        ),
      ),
    ).toEqual({ message: 'registry instructions invalid', code: DEFAULT_CODE });

    // entry duplicates beat the registry digest match gate
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            const second = makeInstruction(1);

            second.instruction_id = 'lane-instruction-0';
            r.instructions = [makeInstruction(0), second];
            r.digest = 'b'.repeat(64);
          }),
        ),
      ),
    ).toEqual({ message: 'registry contains duplicate instruction', code: DEFAULT_CODE });

    // entry source digest mismatch beats the registry digest match gate
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [
              makeInstruction(0, (entry) => {
                entry.source_sha256 = 'b'.repeat(64);
              }),
            ];
            r.digest = 'c'.repeat(64);
          }),
        ),
      ),
    ).toEqual({ message: 'instruction source digest mismatch', code: SOURCE_STALE });

    // within an entry: content bound beats the source digest check
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [
              makeInstruction(0, (entry) => {
                entry.content = 'a'.repeat(2000);
                entry.max_bytes = 1024;
                entry.source_sha256 = 'b'.repeat(64);
              }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction content exceeds max_bytes', code: SOURCE_BOUND });

    // within an entry: instruction_id beats owner
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistry((r) => {
            r.instructions = [
              makeInstruction(0, (entry) => {
                entry.instruction_id = 'BAD ID!';
                entry.owner = '';
              }),
            ];
          }),
        ),
      ),
    ).toEqual({ message: 'instruction_id invalid', code: DEFAULT_CODE });
  });
});
