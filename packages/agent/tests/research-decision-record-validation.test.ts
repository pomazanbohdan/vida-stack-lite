import path from 'node:path';
import { createHistoricalResearchFixture } from './helpers/historical-research-fixture.ts';
import { describe, expect, test } from 'bun:test';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import type { CanonicalJsonValue, CanonicalJsonObject } from '../src/contracts/canonical-json-core.ts';
import { resolveInstructionActivation, validateDecisionRecord } from '../src/research-decision.ts';
import { safeSegment } from '../src/research-journal-contract.ts';

test('research paths reject superscript Windows devices but allow non-device Unicode names', () => {
  for (const name of ['COM\u00b9', 'lpt\u00b2.txt', 'Com\u00b3.json'])
    expect(() => safeSegment(name, 'id')).toThrow('id unsafe');

  expect(safeSegment('COM\u0412', 'id')).toBe('COM\u0412');
});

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
  test.each([
    ['business', 'user', 'user:'],
    ['business', 'owner', 'owner:'],
    ['technical', 'architect', 'architect:'],
    ['technical', 'runtime_architect', 'runtime:'],
  ] as const)('accepted %s decisions require an identity after the %s prefix', (decisionType, kind, prefix) => {
    const business = decisionType === 'business';
    const pointer = business ? 'QuestionCandidate/v1#question-1' : 'ArchitectDecision/v1#decision-1';

    const accepted = (actor: string) =>
      decisionRecord({
        status: 'accepted',
        decision_type: decisionType,
        actor: 'owner:recorder',
        authority: { kind, actor, pointer, proof: business ? 'HumanAnswer/v1#answer-1' : pointer },
        options: [{ ...option, status: 'selected' }],
        selected_option_id: option.option_id,
        br_ids: ['BR-1'],
        sr_ids: ['SR-1'],
        ac_ids: ['AC-1'],
      });

    const valid = accepted(prefix + 'alice');
    expect<object>(validateDecisionRecord(valid)).toBe(valid);
    expect(() => validateDecisionRecord(accepted(prefix))).toThrow('not attributable');
    expect(() => validateDecisionRecord(accepted(prefix + '   '))).toThrow('not attributable');
  });

  test('a well-formed record is returned unchanged', () => {
    const record = decisionRecord({ revisit: { trigger: 'change', condition: 'the path changes' } });

    const expected = structuredClone(record);
    expect<object>(validateDecisionRecord(record)).toBe(record);
    expect(record).toStrictEqual(expected);
    const selected = [{ ...option, status: 'selected' }];
    const choice = decisionRecord({ options: selected, selected_option_id: option.option_id });
    expect<object>(validateDecisionRecord(choice)).toBe(choice);
    expect(refusal({ selected_option_id: option.option_id })).toThrow('decision option selection is inconsistent');
    expect(refusal({ options: selected })).toThrow('decision option selection is inconsistent');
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

function recordDecisionActivation(f: ReturnType<typeof createHistoricalResearchFixture>) {
  const { work_item_id, source_revision, scope_id } = f.result;
  const scope = { work_item_id, source_revision, scope_id };
  const use = { risk: 'medium', phase: 'plan', lane: 'synthesizer', trigger: 'option_selection' } as const;

  const resolved = resolveInstructionActivation(
    {
      ...scope,
      intent: use.trigger,
      phase: use.phase,
      lifecycle_phase: use.phase,
      risk: use.risk,
      lane: use.lane,
      contour: scope_id,
      artifact_kind: 'decision',
      triggers: [use.trigger],
      required_instruction_ids: [],
    },
    { root: f.root, write_cache: false },
  );

  const activation = {
    ...use,
    use_id: 'use-' + 'd'.repeat(40),
    required_instruction_ids: [],
    instruction_ids: [...resolved.deterministic_order],
    registry_digest: resolved.registry_digest,
    source_digests: resolved.bindings.map(({ instruction_id, source_sha256 }) => ({ instruction_id, source_sha256 })),
  };

  const { digest: _digest, ...original } = f.activationUse;
  const body = { ...original, ...activation, cache_status: resolved.cache_status };
  f.write(f.historyPath, f.historyBytes + canonicalJson({ ...body, digest: canonicalJsonDigest(body) }) + '\n');

  return activation;
}

test('business authority binds the selected question and denies duplicate checkpoint IDs', () => {
  const f = createHistoricalResearchFixture();

  try {
    const { work_item_id, source_revision, scope_id } = f.result;
    const scope = { work_item_id, source_revision, scope_id };
    const activation = recordDecisionActivation(f);

    const question = {
      schema: 'QuestionCandidate/v1',
      question_id: 'q2',
      work_id: work_item_id,
      source_revision,
      targets: ['BR-1'],
      status: 'answered',
      decision_owner: 'user',
      answer: {
        outcome: 'decision',
        selected: [option.option_id],
        quote: 'Keep the current path',
        actor: 'user:alice',
        pointer: 'answers/answer-2',
        answered_at: '2026-01-01T00:00:00Z',
      },
    };

    const validate = (firstId: string) => {
      const checkpoint = {
        schema: 'WorkCheckpoint/v2',
        protocol_version: 'agent-development-runtime/v4',
        work_id: work_item_id,
        source_revision,
        scope_id,
        revision: 2,
        lifecycle_state: 'PLAN',
        question_candidates: [{ ...question, question_id: firstId, status: 'open', answer: null }, question],
      };

      f.write(path.posix.join(path.posix.dirname(f.historyPath), 'resume.json'), canonicalJson(checkpoint));

      const record = decisionRecord({
        ...scope,
        status: 'accepted',
        decision_type: 'business',
        actor: 'owner:recorder',
        instruction_activation: activation,
        authority: {
          kind: 'user',
          actor: question.answer.actor,
          pointer: 'QuestionCandidate/v1#q2',
          proof: 'HumanAnswer/v1#answer-2',
          checkpoint_revision: 2,
          checkpoint_digest: canonicalJsonDigest(checkpoint),
          evidence_digest: canonicalJsonDigest(question),
        },
        options: [{ ...option, status: 'selected' }],
        selected_option_id: option.option_id,
        br_ids: ['BR-1'],
        sr_ids: ['SR-1'],
        ac_ids: ['AC-1'],
        evidence_refs: [{ kind: 'Static', id: f.result.result_id, digest: f.result.digest, pointer: f.recordPath }],
      });

      return validateDecisionRecord(record, { root: f.root });
    };

    if (process.platform === 'win32') {
      expect(() => validate('q1')).toThrow('record lock synchronous lock unavailable on Windows');

      return;
    }

    expect(validate('q1').status).toBe('accepted');
    expect(() => validate('q2')).toThrow('duplicate questions');
  } finally {
    f.dispose();
  }
});
