import { describe, expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import type { CanonicalJsonValue, CanonicalJsonObject } from '../src/contracts/canonical-json-core.ts';
import { validateDecisionRecord } from '../src/research-decision.ts';

const evidence = { kind: 'Decision', id: 'evidence-1', digest: 'a'.repeat(64), pointer: 'docs/evidence.md' };
const authority = { kind: 'agent', actor: 'agent:planner', pointer: 'docs/authority.md', proof: 'recorded' };

const option = {
  option_id: 'option-a',
  label: 'Keep',
  description: 'Keep the current path',
  status: 'considered',
  evidence_refs: [],
};

function decisionRecord(overrides: CanonicalJsonObject = {}): CanonicalJsonObject {
  const body: CanonicalJsonObject = {
    schema: 'DecisionRecord/v1',
    decision_id: 'decision-1',
    work_item_id: 'work-1',
    source_revision: 'revision-1',
    scope_id: 'scope-1',
    decision_type: 'technical',
    statement: 'Choose a path',
    context: 'Two paths exist',
    rationale: 'One path is simpler',
    instruction_activation: {
      use_id: 'use-1',
      risk: 'low',
      phase: 'plan',
      lane: 'synthesizer',
      trigger: 'option_selection',
      required_instruction_ids: [],
      instruction_ids: ['instruction-1'],
      registry_digest: 'b'.repeat(64),
      source_digests: [{ instruction_id: 'instruction-1', source_sha256: 'c'.repeat(64) }],
    },
    options: [option],
    selected_option_id: null,
    evidence_refs: [evidence],
    br_ids: [],
    sr_ids: [],
    ac_ids: [],
    gap_ids: [],
    authority,
    actor: 'agent:planner',
    pointer: 'docs/decision.md',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    status: 'proposed',
    supersedes: null,
    revisit: null,
    ...overrides,
  };

  return { ...body, digest: canonicalJsonDigest(body) };
}

function refusal(overrides: CanonicalJsonObject): () => void {
  const record = decisionRecord(overrides);

  return () => void validateDecisionRecord(record);
}

describe('DecisionRecord input boundary', () => {
  test('a well-formed record is returned unchanged', () => {
    const record = decisionRecord({ revisit: { trigger: 'change', condition: 'the path changes' } });

    const expected = structuredClone(record);
    expect<object>(validateDecisionRecord(record)).toBe(record);
    expect(record).toStrictEqual(expected);
  });

  test.each([[null], [undefined], ['record'], [7], [[]]])(
    'refuses a record that is not a plain object: %p',
    (input) => {
      expect(() => validateDecisionRecord(input)).toThrow('DecisionRecord must be a plain object');
    },
  );

  test('refuses a record holding a value outside JSON', () => {
    expect(() => validateDecisionRecord({ ...decisionRecord(), revisit: () => null })).toThrow(
      'non-JSON value cannot be structured as a JSON value',
    );
  });

  test.each<[CanonicalJsonValue, string]>([
    ['evidence', 'decision evidence_refs invalid'],
    [[], 'decision evidence_refs invalid'],
    [['evidence'], 'decision evidence ref must be a plain object'],
    [[{ ...evidence, extra: true }], 'decision evidence ref'],
    [[{ ...evidence, kind: 'Runtime' }], 'attributable host receipt'],
    [[{ ...evidence, digest: 'short' }], 'decision evidence digest'],
    [[evidence, evidence], 'decision evidence refs contain duplicates'],
  ])('refuses invalid evidence_refs %p', (evidenceRefs, message) => {
    expect(refusal({ evidence_refs: evidenceRefs })).toThrow(message);
  });

  test.each<[CanonicalJsonValue, string]>([
    [null, 'decision authority must be a plain object'],
    [[], 'decision authority must be a plain object'],
    [{ ...authority, kind: 'nobody' }, 'authority.kind'],
    [{ ...authority, extra: true }, 'decision authority'],
    [{ ...authority, checkpoint_revision: 0 }, 'authority checkpoint_revision invalid'],
    [{ ...authority, checkpoint_revision: '1' }, 'authority checkpoint_revision invalid'],
    [{ ...authority, evidence_digest: 7 }, 'authority evidence_digest'],
  ])('refuses invalid authority %p', (value, message) => {
    expect(refusal({ authority: value })).toThrow(message);
  });

  test.each<[CanonicalJsonValue, string]>([
    ['later', 'decision revisit must be a plain object'],
    [[], 'decision revisit must be a plain object'],
    [{ trigger: 'change', condition: 'c', extra: true }, 'decision revisit'],
    [{ condition: 'c' }, 'revisit trigger'],
    [{ trigger: 'change', condition: 1 }, 'revisit condition'],
  ])('refuses invalid revisit %p', (revisit, message) => {
    expect(refusal({ revisit })).toThrow(message);
  });
});
