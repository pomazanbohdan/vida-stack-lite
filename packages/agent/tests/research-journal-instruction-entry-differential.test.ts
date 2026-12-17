/* oxlint-disable anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
// validateInstructionEntry is unexported, so every pin drives through the public validateInstructionRegistry
// path; the registry envelope is valid unless the test targets a registry-level gate explicitly.
// Entry corruptions are applied AFTER the fixture digest is computed: digest() canonicalizes its input, so
// -0, fractions and undefined cannot exist in the row at digest time; validation never canonicalizes the raw
// input before the entry gates (structuredJsonValue is rebuild-only), so post-digest corruption reaches them.
import { describe, expect, test } from 'bun:test';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { digest, sha256, validateInstructionRegistry, type JsonRecord } from '../src/research-journal-contract.ts';

const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const DEFAULT_CODE = 'GAP-RESEARCH-DECISION-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const REGISTRY_SECURITY = 'GAP-INSTRUCTION-REGISTRY-SECURITY-001';
const REGISTRY_DIGEST = 'GAP-INSTRUCTION-REGISTRY-DIGEST-001';
const SOURCE_BOUND = 'GAP-INSTRUCTION-SOURCE-BOUND-001';
const SOURCE_STALE = 'GAP-INSTRUCTION-SOURCE-STALE-001';

const CONTENT = 'Lane guidance for the verified repository workflow route.';
const LONG_CONTENT = 'x'.repeat(600);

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

// Producer: canonical registry envelope; entries may be deliberately non-record canonical values to
// exercise the entry shape gate, and mutations corrupt the envelope while staying JSON-typed.
function makeRegistryWithInstructions(
  instructions: readonly CanonicalJsonValue[],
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

function makeRegistry(): JsonRecord {
  return makeRegistryWithInstructions([makeInstruction()]);
}

function soleEntry(registry: JsonRecord): JsonRecord {
  // SAFETY: the fixture always builds exactly one entry, so the cast below targets that entry row.
  const entries = registry.instructions as readonly JsonRecord[];
  const entry = entries[0];

  if (entry === undefined) throw new Error('fixture invariant broken');

  return entry;
}

// Corrupt-value factory: a deliberately non-canonical member value pinning the structuredJsonValue rejection gate.
function corruptUndefinedMember(): CanonicalJsonValue {
  // SAFETY: undefined is the non-canonical member this suite pins; the validator rejects it via structuredJsonValue.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- deliberate non-canonical member (see SAFETY above); double assertion is the only TS-legal route past the CanonicalJsonValue union.
  return undefined as unknown as CanonicalJsonValue;
}

// recomputes the registry digest over the mutated row so success-path entries reach their own gates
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

// corrupts the single entry after the fixture digest is computed, then drives the registry public path
function entryFailure(mutate: (row: JsonRecord) => void): { message: string; code: string } {
  const registry = makeRegistry();

  mutate(soleEntry(registry));

  return capture(() => validateInstructionRegistry(registry));
}

function entrySuccess(mutate: (row: JsonRecord) => void): ReturnType<typeof validateInstructionRegistry> {
  const registry = makeRegistry();

  mutate(soleEntry(registry));

  return validateInstructionRegistry(reDigest(registry));
}

describe('validateInstructionEntry entry own-field gates (via the registry public path)', () => {
  test('valid registry passes through normalized entry fields', () => {
    const out = validateInstructionRegistry(makeRegistry());

    expect(out.instructions).toHaveLength(1);
    expect(out.instructions[0]?.instruction_id).toBe('lane-instruction-0');
    expect(out.instructions[0]?.revision).toBe(1);
    expect(out.instructions[0]?.max_bytes).toBe(4096);
    expect(Number.isInteger(out.instructions[0]?.revision)).toBe(true);
    expect(Number.isInteger(out.instructions[0]?.max_bytes)).toBe(true);
    expect(out.instructions[0]?.source_path).toBe(
      'agent-runtime.config.v1.yaml#research_decision.registry.instructions.0',
    );
  });

  test('shape gates come first: non-record entry and unsupported fields', () => {
    const badEntries: readonly CanonicalJsonValue[] = [null, [], 'entry', 5, true];

    for (const bad of badEntries) {
      expect(capture(() => validateInstructionRegistry(makeRegistryWithInstructions([bad])))).toEqual({
        message: 'instruction must be a plain object',
        code: SCHEMA,
      });
    }

    expect(entryFailure((row) => (row.extra = 1))).toEqual({
      message: 'instruction contains unsupported fields',
      code: SCHEMA,
    });

    expect(entryFailure((row) => (row.instruction_id = 5))).toEqual({
      message: 'instruction_id invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.owner = 'password: hunter2'))).toEqual({
      message: 'instruction owner contains sensitive material',
      code: PRIVACY,
    });
  });

  test('non-canonical entry value fails the canonical gate before entry validation', () => {
    const registry = makeRegistry();

    soleEntry(registry).content = corruptUndefinedMember();

    expect(capture(() => validateInstructionRegistry(registry))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });
  });

  test('revision integer floor rejects 0, -0, fractions, non-numbers and missing keys identically', () => {
    for (const bad of [0, -0, 1.5, '1', null, true]) {
      expect(entryFailure((row) => (row.revision = bad))).toEqual({
        message: 'instruction revision invalid',
        code: DEFAULT_CODE,
      });
    }

    expect(entryFailure((row) => delete row.revision)).toEqual({
      message: 'instruction revision invalid',
      code: DEFAULT_CODE,
    });
  });

  test('source_path candidate-authority binding rejects escaped pointers and non-numeric indices', () => {
    expect(
      entryFailure((row) => (row.source_path = 'other.config.v1.yaml#research_decision.registry.instructions.0')),
    ).toEqual({ message: 'instruction source binding escapes candidate authority', code: REGISTRY_SECURITY });

    expect(
      entryFailure(
        (row) => (row.source_path = 'agent-runtime.config.v1.yaml#research_decision.registry.instructions.abc'),
      ),
    ).toEqual({ message: 'instruction source binding escapes candidate authority', code: REGISTRY_SECURITY });

    // the safePointer delegate fires ahead of the binding regex for non-string values
    expect(entryFailure((row) => (row.source_path = 123))).toEqual({
      message: 'instruction source_path invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.source_path = '/absolute/path.yaml#x'))).toEqual({
      message: 'instruction source_path unsafe',
      code: 'GAP-RESEARCH-DECISION-SECURITY-001',
    });
  });

  test('triggers element pattern, bounds and duplicates keep their distinct messages', () => {
    expect(entryFailure((row) => (row.triggers = ['TRIGGER']))).toEqual({
      message: 'instruction trigger invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.triggers = ['trigger ok']))).toEqual({
      message: 'instruction trigger invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.triggers = ['ok', 'TRIGGER']))).toEqual({
      message: 'instruction trigger invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.triggers = Array.from({ length: 33 }, (_, i) => `t${i}`)))).toEqual({
      message: 'instruction triggers invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.triggers = ['a', 'a']))).toEqual({
      message: 'instruction triggers contains duplicates',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.triggers = 'ok'))).toEqual({
      message: 'instruction triggers invalid',
      code: DEFAULT_CODE,
    });
  });

  test('phases element pattern, bounds and duplicates keep their distinct messages', () => {
    expect(entryFailure((row) => (row.phases = ['Phase']))).toEqual({
      message: 'instruction phase invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.phases = Array.from({ length: 17 }, (_, i) => `p${i}`)))).toEqual({
      message: 'instruction phases invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.phases = ['a', 'a']))).toEqual({
      message: 'instruction phases contains duplicates',
      code: DEFAULT_CODE,
    });
  });

  test('lanes element pattern, bounds and duplicates keep their distinct messages', () => {
    expect(entryFailure((row) => (row.lanes = ['Lane']))).toEqual({
      message: 'instruction lane invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.lanes = Array.from({ length: 17 }, (_, i) => `l${i}`)))).toEqual({
      message: 'instruction lanes invalid',
      code: DEFAULT_CODE,
    });

    expect(entryFailure((row) => (row.lanes = ['a', 'a']))).toEqual({
      message: 'instruction lanes contains duplicates',
      code: DEFAULT_CODE,
    });
  });

  test('output_schema reference accepts lowercase-first names and rejects malformed references', () => {
    // lowercase-first acceptance quirk: laneoutput/v1 passes the pattern like LaneOutput/v1
    const out = entrySuccess((row) => (row.output_schema = 'laneoutput/v1'));

    expect(out.instructions[0]?.output_schema).toBe('laneoutput/v1');

    for (const bad of ['laneoutput/v2', 'lane-output/v1', '1laneoutput/v1', '']) {
      expect(entryFailure((row) => (row.output_schema = bad))).toEqual({
        message: 'instruction output_schema invalid',
        code: DEFAULT_CODE,
      });
    }
  });

  test('max_bytes window rejects below-floor, above-ceiling, 0, -0, fractions and non-numbers identically', () => {
    for (const bad of [1023, 4 * 1024 * 1024 + 1, 0, -0, 1.5, '4096', null]) {
      expect(entryFailure((row) => (row.max_bytes = bad))).toEqual({
        message: 'instruction max_bytes invalid',
        code: DEFAULT_CODE,
      });
    }
  });

  test('content byte bound fires ahead of the digest gates', () => {
    expect(
      entryFailure((row) => {
        row.content = 'x'.repeat(1025);
        row.max_bytes = 1024;
      }),
    ).toEqual({ message: 'instruction content exceeds max_bytes', code: SOURCE_BOUND });

    // the boundary itself passes: byteLength exactly max_bytes
    const out = entrySuccess((row) => {
      row.content = 'x'.repeat(1024);
      row.max_bytes = 1024;
      row.source_sha256 = sha256('x'.repeat(1024));
      row.summary_sha256 = sha256('x'.repeat(1024).slice(0, 512));
    });

    expect(out.instructions[0]?.max_bytes).toBe(1024);
  });

  test('forbidden command alias fires ahead of the digest gates', () => {
    expect(
      entryFailure((row) => {
        row.content = 'run /vida-foo for details';
      }),
    ).toEqual({
      message: 'instruction content contains forbidden command alias',
      code: REGISTRY_SECURITY,
    });
  });

  test('source digest mismatch and summary digest mismatch keep the stale code', () => {
    expect(entryFailure((row) => (row.source_sha256 = sha256('not-the-content')))).toEqual({
      message: 'instruction source digest mismatch',
      code: SOURCE_STALE,
    });

    expect(
      entryFailure((row) => {
        row.content = LONG_CONTENT;
        row.source_sha256 = sha256(LONG_CONTENT);
        row.summary_sha256 = sha256(LONG_CONTENT);
      }),
    ).toEqual({ message: 'instruction summary digest mismatch', code: SOURCE_STALE });

    // the 512-char prefix quirk: for long content the summary digest is the prefix, not the whole content
    const out = entrySuccess((row) => {
      row.content = LONG_CONTENT;
      row.source_sha256 = sha256(LONG_CONTENT);
      row.summary_sha256 = sha256(LONG_CONTENT.slice(0, 512));
    });

    expect(out.instructions[0]?.content).toBe(LONG_CONTENT);
  });

  test('short content summary digest is the whole content (slice quirk)', () => {
    // the base fixture already pins this: CONTENT is shorter than 512 chars and its summary digest is
    // sha256(CONTENT.slice(0, 512)) === sha256(CONTENT); a wrong summary digest fails stale
    expect(entryFailure((row) => (row.summary_sha256 = sha256('wrong-summary')))).toEqual({
      message: 'instruction summary digest mismatch',
      code: SOURCE_STALE,
    });
  });
});

describe('validateInstructionEntry precedence and registry-level ordering', () => {
  test('entry errors fire before the registry digest gate', () => {
    const registry = makeRegistryWithInstructions(
      [makeInstruction(0, (row) => (row.revision = 0))],
      (row) => (row.registry_id = 'research-registry-2'),
    );

    expect(capture(() => validateInstructionRegistry(registry))).toEqual({
      message: 'instruction revision invalid',
      code: DEFAULT_CODE,
    });
  });

  test('registry digest mismatch fires only after every entry passes', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistryWithInstructions([makeInstruction()], (row) => (row.registry_id = 'research-registry-2')),
        ),
      ),
    ).toEqual({ message: 'instruction registry digest mismatch', code: REGISTRY_DIGEST });
  });

  test('duplicate-id fires after entry validation for the duplicate row', () => {
    expect(
      capture(() =>
        validateInstructionRegistry(
          makeRegistryWithInstructions([makeInstruction(0), makeInstruction(0, (row) => (row.triggers = ['TRIGGER']))]),
        ),
      ),
    ).toEqual({ message: 'instruction trigger invalid', code: DEFAULT_CODE });

    expect(
      capture(() =>
        validateInstructionRegistry(makeRegistryWithInstructions([makeInstruction(0), makeInstruction(0)])),
      ),
    ).toEqual({ message: 'registry contains duplicate instruction', code: DEFAULT_CODE });
  });

  test('delegate field gates keep their legacy positions relative to own-field gates', () => {
    // owner text gate fires before the revision own gate
    expect(
      entryFailure((row) => {
        row.owner = '';
        row.revision = 0;
      }),
    ).toEqual({ message: 'instruction owner invalid', code: DEFAULT_CODE });

    // activation_class enum fires before the triggers list
    expect(
      entryFailure((row) => {
        row.activation_class = 'nope';
        row.triggers = ['TRIGGER'];
      }),
    ).toEqual({ message: 'activation_class invalid', code: DEFAULT_CODE });

    // max_bytes fires before the privacy and status enums
    expect(
      entryFailure((row) => {
        row.privacy = 'nope';
        row.status = 'nope';
        row.max_bytes = 0;
      }),
    ).toEqual({ message: 'instruction max_bytes invalid', code: DEFAULT_CODE });

    // content text gate fires before the byte bound
    expect(
      entryFailure((row) => {
        row.content = 5;
        row.max_bytes = 1024;
      }),
    ).toEqual({ message: 'instruction content invalid', code: DEFAULT_CODE });
  });
});
