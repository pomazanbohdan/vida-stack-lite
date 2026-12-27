import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import { describe, expect, test } from 'bun:test';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { validateInstructionRegistry, type JsonRecord } from '../src/research-journal-contract.ts';
import { capture, withJournalDigest } from './helpers/research-journal-records.ts';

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

function contentFields(content: string) {
  return { content, source_sha256: fixtureSha256(content), summary_sha256: fixtureSha256(content.slice(0, 512)) };
}

const defaultContent = contentFields(CONTENT);

function makeInstruction(index = 0, fields: JsonRecord = {}): JsonRecord {
  return {
    instruction_id: 'lane-instruction-' + index,
    owner: 'coordinator',
    revision: 1,
    source_path: 'agent-runtime.config.v1.yaml#research_decision.registry.instructions.' + index,
    activation_class: 'always_on',
    triggers: [],
    phases: [],
    lanes: [],
    output_schema: 'LaneOutput/v1',
    max_bytes: 4096,
    privacy: 'internal',
    status: 'active',
    ...defaultContent,
    ...fields,
  };
}

function makeRegistry(fields: JsonRecord = {}): JsonRecord {
  const base = {
    schema: 'InstructionRegistry/v1',
    registry_id: 'research-registry-1',
    revision: 1,
    source_revision: 'rev-1',
    instructions: [makeInstruction()],
    updated_at: new Date(Date.now() + 60_000).toISOString(),
    ...fields,
  };

  return withJournalDigest(base);
}

// Corrupt the row after signing so earlier diagnostics compete with a stale digest.
function expectFailure(row: JsonRecord, message: string, code = DEFAULT_CODE) {
  expect(capture(() => validateInstructionRegistry(row))).toEqual({ message, code });
}

function rejectRegistry(fields: JsonRecord, message: string, code = DEFAULT_CODE) {
  expectFailure({ ...makeRegistry(), ...fields }, message, code);
}

function rejectEntry(fields: JsonRecord, message: string, code = DEFAULT_CODE) {
  rejectRegistry({ instructions: [makeInstruction(0, fields)] }, message, code);
}

function validEntry(fields: JsonRecord) {
  return validateInstructionRegistry(makeRegistry({ instructions: [makeInstruction(0, fields)] })).instructions[0];
}

function duplicateInstructions() {
  return [makeInstruction(), makeInstruction(1, { instruction_id: 'lane-instruction-0' })];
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
    rejectRegistry({ schema: 'InstructionRegistry/v2' }, 'instruction registry schema invalid', REGISTRY_SCHEMA);
  });

  test('strict key set on the registry', () => {
    rejectRegistry({ extra: 1 }, 'instruction registry contains unsupported fields', SCHEMA);
    const row = makeRegistry();
    delete row.registry_id;
    expectFailure(row, 'registry_id invalid');
  });

  test('optional $schema must be the canonical JSON Schema URI and participates in the digest', () => {
    const uri = 'https://json-schema.org/draft/2020-12/schema';
    rejectRegistry({ $schema: uri }, 'instruction registry digest mismatch', REGISTRY_DIGEST);
    expect(validateInstructionRegistry(makeRegistry({ $schema: uri })).$schema).toBe(uri);
    rejectRegistry({ $schema: 'https://example.com/schema' }, 'InstructionRegistry metadata is invalid', SCHEMA);
  });

  test.each([
    [
      'registry_id corruptions in legacy order',
      'registry_id',
      'registry_id',
      ['BAD ID!', '_leading', ' '.repeat(3), 'a\nb', 'x'.repeat(257), 5],
      'a'.repeat(256),
    ],
    [
      'source_revision corruptions',
      'source_revision',
      'registry source_revision',
      ['', '\t', 'a\r\nb', 'x'.repeat(2049)],
      'x'.repeat(2048),
    ],
  ] as const)('%s', (_title, key, label, invalid, boundary) => {
    for (const value of invalid) rejectRegistry({ [key]: value }, label + ' invalid');

    rejectRegistry({ [key]: 'token=abc12345' }, label + ' contains sensitive material', PRIVACY);
    expect(validateInstructionRegistry(makeRegistry({ [key]: boundary }))[key]).toBe(boundary);
  });

  test('registry revision gate rejects every non-integer-and-below-one coercion quirk', () => {
    for (const revision of ['1', 0, -0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, true, null]) {
      rejectRegistry({ revision }, 'registry revision invalid');
    }

    const row = makeRegistry();
    delete row.revision;
    expectFailure(row, 'registry revision invalid');
  });

  test('updated_at date gate and future guard', () => {
    for (const value of ['not-a-date', '2020-01-01T00:00:00Z\n', '2020-13-01T00:00:00Z']) {
      rejectRegistry({ updated_at: value }, 'registry updated_at invalid');
    }

    rejectRegistry(
      { updated_at: new Date(Date.now() + 400_000).toISOString() },
      'registry updated_at is in the future',
      TIMESTAMP,
    );
  });

  test('instructions array semantics: non-array, bounds, sparse holes', () => {
    const entries = (length: number) => Array.from({ length }, (_, index) => makeInstruction(index));

    for (const instructions of [null, {}, 'instructions', 5, [], entries(65)]) {
      rejectRegistry({ instructions }, 'registry instructions invalid');
    }

    const sparse: CanonicalJsonValue[] = [];
    sparse[1] = makeInstruction(1);
    rejectRegistry({ instructions: sparse }, 'registry instructions contains sparse holes', ARRAY);
    expect(validateInstructionRegistry(makeRegistry({ instructions: entries(64) })).instructions).toHaveLength(64);
  });

  test('duplicate instruction ids are rejected after entry validation', () => {
    rejectRegistry({ instructions: duplicateInstructions() }, 'registry contains duplicate instruction');
  });

  test('registry digest format and digest match gates', () => {
    for (const value of ['a'.repeat(63), 'A'.repeat(64)]) rejectRegistry({ digest: value }, 'registry digest invalid');

    rejectRegistry({ digest: 'b'.repeat(64) }, 'instruction registry digest mismatch', REGISTRY_DIGEST);
    const entry = makeInstruction();
    const tampered = makeRegistry({ instructions: [entry] });
    entry.owner = 'someone-else';
    expectFailure(tampered, 'instruction registry digest mismatch', REGISTRY_DIGEST);

    const base = { ...tampered };
    delete base.digest;
    expect(validateInstructionRegistry(withJournalDigest(base)).instructions[0]?.owner).toBe('someone-else');
  });

  test('entry non-record and strict key gates', () => {
    for (const bad of [null, 42, []])
      rejectRegistry({ instructions: [bad] }, 'instruction must be a plain object', SCHEMA);

    rejectEntry({ extra: 1 }, 'instruction contains unsupported fields', SCHEMA);
  });

  test('entry id/owner/revision corruptions in legacy order', () => {
    for (const value of ['BAD ID!', '_lane', 'x'.repeat(129)])
      rejectEntry({ instruction_id: value }, 'instruction_id invalid');

    for (const owner of ['   ', 'x'.repeat(257)]) rejectEntry({ owner }, 'instruction owner invalid');

    rejectEntry({ owner: 'token=abc12345' }, 'instruction owner contains sensitive material', PRIVACY);

    for (const revision of ['1', 0, -1, 1.5, true]) rejectEntry({ revision }, 'instruction revision invalid');
  });

  test('entry source_path binding quirks', () => {
    rejectEntry({ source_path: '../escape' }, 'instruction source_path unsafe', 'GAP-RESEARCH-DECISION-SECURITY-001');
    rejectEntry({ source_path: 'route/token=1' }, 'instruction source_path contains sensitive material', PRIVACY);
    rejectEntry({ source_path: '' }, 'instruction source_path invalid');

    for (const bad of [
      'agent-runtime.config.v1.yml#research_decision.registry.instructions.0',
      'agent-runtime.config.v1.yaml#research_decision.registry.instructions.x',
      'agent-runtime.config.v1.yaml#research_decision.registry.instructions.-1',
      'agent-runtime.config.v1.yaml#research_decision.registry.instructions.0 ',
      'AGENT-runtime.config.v1.yaml#research_decision.registry.instructions.0',
    ]) {
      rejectEntry({ source_path: bad }, 'instruction source binding escapes candidate authority', REGISTRY_SECURITY);
    }
  });

  test('entry digest corruptions and stale-binding codes', () => {
    rejectEntry({ source_sha256: 'a'.repeat(63) }, 'instruction source_sha256 invalid');
    rejectEntry({ source_sha256: 'b'.repeat(64) }, 'instruction source digest mismatch', SOURCE_STALE);
    rejectEntry({ summary_sha256: 'c'.repeat(64) }, 'instruction summary digest mismatch', SOURCE_STALE);
    expect(validEntry(contentFields('short content'))?.content).toBe('short content');
  });

  test('entry enum corruptions', () => {
    rejectEntry({ activation_class: 'Always_On' }, 'activation_class invalid');
    rejectEntry({ privacy: 'confidential' }, 'instruction privacy invalid');
    rejectEntry({ status: 'retired' }, 'instruction status invalid');

    for (const value of ['always_on', 'lane_entry', 'triggered_domain', 'closure_reflection'] as const) {
      expect(validEntry({ activation_class: value })?.activation_class).toBe(value);
    }
  });

  test('entry triggers/phases/lanes array semantics', () => {
    const labels = (prefix: string, length: number) => Array.from({ length }, (_, index) => prefix + index);
    rejectEntry({ triggers: 'nope' }, 'instruction triggers invalid');
    rejectEntry({ triggers: ['Bad Trigger'] }, 'instruction trigger invalid');
    rejectEntry({ triggers: ['t1', 't1'] }, 'instruction triggers contains duplicates');
    rejectEntry({ triggers: labels('t', 33) }, 'instruction triggers invalid');
    expect(validEntry({ triggers: labels('t', 32) })?.triggers).toHaveLength(32);
    rejectEntry({ phases: ['Phase'] }, 'instruction phase invalid');
    rejectEntry({ lanes: labels('l', 17) }, 'instruction lanes invalid');
    const entry = validEntry({ triggers: labels('t', 32), phases: labels('p', 16), lanes: labels('l', 16) });
    expect(entry?.triggers).toHaveLength(32);
    expect(entry?.phases).toHaveLength(16);
    expect(entry?.lanes).toHaveLength(16);
  });

  test.each([
    [
      'entry output_schema pattern',
      'output_schema',
      ['LaneOutput/v2', 'Lane Output/v1', '1Lane/v1', 'LaneOutput/v1 '],
      ['laneoutput/v1'],
    ],
    [
      'entry max_bytes bounds and String-coercion quirks',
      'max_bytes',
      [1023, 4 * 1024 * 1024 + 1, '1024', 0, -1, 1.5, true],
      [1024, 4 * 1024 * 1024],
    ],
  ] as const)('%s', (_title, key, invalid, valid) => {
    for (const value of invalid) rejectEntry({ [key]: value }, 'instruction ' + key + ' invalid');

    for (const value of valid) expect(validEntry({ [key]: value })?.[key]).toBe(value);
  });

  test('entry content bounds, forbidden alias and digest ordering', () => {
    for (const content of ['', '   ', 'a\nb', 'x'.repeat(65_537)])
      rejectEntry({ content }, 'instruction content invalid');

    rejectEntry(
      { content: 'Run the /vida-agent workflow with care.' },
      'instruction content contains forbidden command alias',
      REGISTRY_SECURITY,
    );
    rejectEntry(
      { content: 'a'.repeat(1000) + 'é'.repeat(200), max_bytes: 1024 },
      'instruction content exceeds max_bytes',
      SOURCE_BOUND,
    );
    const exact = 'a'.repeat(1024);
    expect(validEntry({ ...contentFields(exact), max_bytes: 1024 })?.content).toBe(exact);
  });

  test('cross-field precedence follows legacy evaluation order', () => {
    rejectRegistry({ registry_id: 'BAD ID!', revision: 0 }, 'registry_id invalid');
    rejectRegistry({ updated_at: 'not-a-date', instructions: [] }, 'registry updated_at invalid');
    rejectRegistry({ instructions: [], digest: 'xyz' }, 'registry instructions invalid');
    rejectRegistry(
      { instructions: duplicateInstructions(), digest: 'b'.repeat(64) },
      'registry contains duplicate instruction',
    );
    rejectRegistry(
      { instructions: [makeInstruction(0, { source_sha256: 'b'.repeat(64) })], digest: 'c'.repeat(64) },
      'instruction source digest mismatch',
      SOURCE_STALE,
    );
    rejectEntry(
      { content: 'a'.repeat(2000), max_bytes: 1024, source_sha256: 'b'.repeat(64) },
      'instruction content exceeds max_bytes',
      SOURCE_BOUND,
    );
    rejectEntry({ instruction_id: 'BAD ID!', owner: '' }, 'instruction_id invalid');
  });
});
