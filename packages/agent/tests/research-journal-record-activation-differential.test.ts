/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening, anti-slop/no-unknown-parameters, eslint/no-sparse-arrays -- golden fixture rows are deliberately corruptible shape carriers; the differential harness drives corrupt values through the exported validator on purpose and pins the density gate with a deliberate array hole */
import { describe, expect, test } from 'bun:test';
import {
  recordDigest,
  validateRecordInstructionActivation,
  validateResult,
  type JsonRecord,
} from '../src/research-journal-contract.ts';

// validateRecordInstructionActivation is exported (a delegate invoked by validateResult (pilot 11),
// validateSynthesis (pilot 12) and validateDecision in research-decision.ts), so this harness drives it
// directly: every own-field case builds a minimal record carrying only the flag field and the activation
// record, corrupts the target field and pins the exact legacy message + code. The precedence pins run
// through the validateResult public path, which is the only path that orders the delegate against its
// neighbours (after common bindings, before sources, per the bz50 battery).
// Legacy-green before the rewrite and identical after.
//
// Census semantics (bz72): the record flag decides the label ('decision instruction activation' vs
// 'research instruction activation') and the trigger enum (DecisionRecord/v1 takes DECISION_ACTIVATION_TRIGGERS,
// every other schema takes RESEARCH_ACTIVATION_TRIGGERS). Own material: the strict key set, the use_id pattern,
// the risk/phase/trigger enums, the lane text gate with its distinct sensitive-material privacy message, the
// two id arrays (strings bounds, density, per-item shape and the per-item id pattern delegates) and the
// registry digest. The source_digests composite block (array gate, length-vs-instruction_ids and density
// gates, per-item shape, binding dedup/membership and digest) and the context block stay imperative.
// Without a context the function stops after the source_digests block, so direct drives pin only the
// non-context half.
//
// Quirks pinned here: the array privacy rule has no distinct message (sensitive items fold into the single
// 'invalid' message, unlike the lane text gate); the source_digests length gate compares against the parsed
// instruction_ids length, so a mismatch fires 'source_digests are incomplete' even when each item is
// individually valid; the binding dedup and the membership check share one message.

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const ACTIVATION = 'GAP-RESEARCH-ACTIVATION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';

const HASH64 = 'a'.repeat(64);
const OTHER_HASH64 = 'b'.repeat(64);
const SECRET = 'token=abcd1234secret';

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

function makeActivation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    use_id: 'use-record-activation-harness',
    risk: 'medium',
    phase: 'trace',
    lane: 'documentation-researcher',
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: ['research-protocol'],
    registry_digest: HASH64,
    source_digests: [{ instruction_id: 'research-protocol', source_sha256: OTHER_HASH64 }],
    ...overrides,
  };
}

// validateRecordInstructionActivation is exported and receives the caller's JsonRecord; the harness corrupts
// activation records and casts them in. No context is passed, so the context block never runs.
function runActivation(schema: string, activation: unknown): void {
  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateRecordInstructionActivation parameter type.
  validateRecordInstructionActivation({ schema, instruction_activation: activation } as JsonRecord);
}

function runResearchActivation(overrides: Record<string, unknown> = {}): void {
  runActivation('ResearchResult/v1', makeActivation(overrides));
}

// the decision flag branch: DecisionRecord/v1 flips the label and the trigger enum
function runDecisionActivation(overrides: Record<string, unknown> = {}): void {
  runActivation('DecisionRecord/v1', makeActivation({ trigger: 'option_selection', ...overrides }));
}

function timestamp(): string {
  return new Date(Date.now() - 60_000).toISOString();
}

// the canonical internal source the findings fixtures reference
function makeSource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source_id: 'source-1',
    source_kind: 'internal',
    locator: 'repository://current/source',
    title: 'Current source',
    version_or_date: 'current',
    claim: 'The admitted requirement is supported by the current source.',
    retrieved_at: timestamp(),
    independence_group: null,
    digest: null,
    ...overrides,
  };
}

function makeFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    source_ids: ['source-1'],
    evidence_class: 'Static',
    status: 'confirmed',
    ...overrides,
  };
}

function makeOption(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    option_id: 'research-option',
    label: 'Preserve',
    description: 'Keep the current format.',
    evidence_refs: ['source-1'],
    ...overrides,
  };
}

function makeRecommendation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    option_id: 'research-option',
    rationale: 'The source supports preserving the format.',
    evidence_refs: ['source-1'],
    ...overrides,
  };
}

// status 'pass' with full question accounting is what completenessSupportsReadiness requires for readiness 'ready'
function makeReadyCompleteness(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'pass',
    required_questions: ['What must be preserved?'],
    answered_questions: ['What must be preserved?'],
    missing_questions: [],
    material_gaps: [],
    external_validation: {
      required: false,
      source_count: 0,
      minimum_sources: 0,
      status: 'not_required',
      live_check: false,
    },
    ...overrides,
  };
}

function makeResultBody(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const stamp = timestamp();

  const body: Record<string, unknown> = {
    schema: 'ResearchResult/v1',
    result_id: 'fixture-research-result',
    work_item_id: 'work-item-1',
    source_revision: 'rev-1',
    scope_id: 'result-scope',
    contour: 'requirements',
    topic: 'Current source requirements',
    objective: 'Identify supported requirements.',
    question: 'What must be preserved?',
    source_refs: [makeSource()],
    findings: [makeFinding()],
    uncertainties: [],
    conflicts: [],
    evidence_classes: ['Static'],
    br_ids: ['br-1'],
    sr_ids: ['sr-1'],
    ac_ids: ['ac-1'],
    gap_ids: [],
    options: [makeOption()],
    recommendation: makeRecommendation(),
    completeness: makeReadyCompleteness(),
    readiness: 'ready',
    instruction_activation: makeActivation(),
    actor: 'fixture-agent',
    pointer: 'WORK.md',
    created_at: stamp,
    updated_at: stamp,
  };

  mutate?.(body);

  return body;
}

function makeResult(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const body = makeResultBody(mutate);

  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the recordDigest parameter type.
  return { ...body, digest: recordDigest(body as JsonRecord) };
}

// validateResult is exported and receives the caller's JsonRecord; the harness corrupts rows and casts them in
function runResult(row: Record<string, unknown>): void {
  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateResult parameter type.
  validateResult(row as JsonRecord);
}

describe('validateRecordInstructionActivation own fields (direct drive, research label)', () => {
  test('a valid activation passes through without mutation', () => {
    const activation = makeActivation();
    const before = JSON.stringify(activation);

    expect(() => runResearchActivation()).not.toThrow();
    expect(JSON.stringify(activation)).toBe(before);
  });

  test('an extra activation key fires the strict key set gate', () => {
    expect(capture(() => runResearchActivation({ extra_key: 'x' }))).toEqual({
      message: 'research instruction activation contains unsupported fields',
      code: SCHEMA,
    });
  });

  test('a non-record activation fires the record-shape gate', () => {
    expect(capture(() => runActivation('ResearchResult/v1', null))).toEqual({
      message: 'instruction activation must be a plain object',
      code: SCHEMA,
    });
  });

  test('a missing use_id key fires the use_id gate', () => {
    const activation = makeActivation();
    delete activation.use_id;

    expect(capture(() => runActivation('ResearchResult/v1', activation))).toEqual({
      message: 'research instruction activation use_id invalid',
      code: DEFAULT,
    });
  });

  test('a non-pattern use_id fires the use_id gate', () => {
    expect(capture(() => runResearchActivation({ use_id: 'Bad Use' }))).toEqual({
      message: 'research instruction activation use_id invalid',
      code: DEFAULT,
    });
  });

  test('an out-of-enum risk fires the risk gate', () => {
    expect(capture(() => runResearchActivation({ risk: 'extreme' }))).toEqual({
      message: 'research instruction activation risk invalid',
      code: DEFAULT,
    });
  });

  test('a missing risk key fires the risk gate', () => {
    const activation = makeActivation();
    delete activation.risk;

    expect(capture(() => runActivation('ResearchResult/v1', activation))).toEqual({
      message: 'research instruction activation risk invalid',
      code: DEFAULT,
    });
  });

  test('an out-of-enum phase fires the activation code', () => {
    expect(capture(() => runResearchActivation({ phase: 'bogus' }))).toEqual({
      message: 'research instruction activation phase invalid',
      code: ACTIVATION,
    });
  });

  test('an empty lane fires the lane invalid message', () => {
    expect(capture(() => runResearchActivation({ lane: '' }))).toEqual({
      message: 'research instruction activation lane invalid',
      code: DEFAULT,
    });
  });

  test('an over-long lane fires the lane invalid message', () => {
    expect(capture(() => runResearchActivation({ lane: 'x'.repeat(129) }))).toEqual({
      message: 'research instruction activation lane invalid',
      code: DEFAULT,
    });
  });

  test('a multiline lane fires the lane invalid message', () => {
    expect(capture(() => runResearchActivation({ lane: 'a\r\nb' }))).toEqual({
      message: 'research instruction activation lane invalid',
      code: DEFAULT,
    });
  });

  test('a sensitive lane fires the distinct privacy message', () => {
    expect(capture(() => runResearchActivation({ lane: SECRET }))).toEqual({
      message: 'research instruction activation lane contains sensitive material',
      code: PRIVACY,
    });
  });

  test('a research record rejects a decision-only trigger with the research label', () => {
    expect(capture(() => runResearchActivation({ trigger: 'option_selection' }))).toEqual({
      message: 'research instruction activation trigger invalid',
      code: DEFAULT,
    });
  });

  test('an unknown trigger fires the trigger gate', () => {
    expect(capture(() => runResearchActivation({ trigger: 'bogus' }))).toEqual({
      message: 'research instruction activation trigger invalid',
      code: DEFAULT,
    });
  });

  test('a non-array required_instruction_ids fires the strings gate', () => {
    expect(capture(() => runResearchActivation({ required_instruction_ids: 'not-an-array' }))).toEqual({
      message: 'research instruction activation required_instruction_ids invalid',
      code: DEFAULT,
    });
  });

  test('a missing required_instruction_ids key fires the strings gate', () => {
    const activation = makeActivation();
    delete activation.required_instruction_ids;

    expect(capture(() => runActivation('ResearchResult/v1', activation))).toEqual({
      message: 'research instruction activation required_instruction_ids invalid',
      code: DEFAULT,
    });
  });

  test('duplicate required instruction ids fire the distinct duplicates message', () => {
    expect(
      capture(() => runResearchActivation({ required_instruction_ids: ['research-protocol', 'research-protocol'] })),
    ).toEqual({
      message: 'research instruction activation required_instruction_ids contains duplicates',
      code: DEFAULT,
    });
  });

  test('an over-long required instruction id folds into the single invalid message', () => {
    expect(capture(() => runResearchActivation({ required_instruction_ids: ['x'.repeat(129)] }))).toEqual({
      message: 'research instruction activation required_instruction_ids invalid',
      code: DEFAULT,
    });
  });

  test('a sensitive required instruction id folds into the single invalid message', () => {
    expect(capture(() => runResearchActivation({ required_instruction_ids: [SECRET] }))).toEqual({
      message: 'research instruction activation required_instruction_ids invalid',
      code: DEFAULT,
    });
  });

  test('a non-pattern required instruction id fires the per-item id delegate', () => {
    expect(capture(() => runResearchActivation({ required_instruction_ids: ['Bad Instruction'] }))).toEqual({
      message: 'research instruction activation required instruction_id invalid',
      code: DEFAULT,
    });
  });

  test('an empty instruction_ids array fires the strings gate (minimum one)', () => {
    expect(capture(() => runResearchActivation({ instruction_ids: [] }))).toEqual({
      message: 'research instruction activation instruction_ids invalid',
      code: DEFAULT,
    });
  });

  test('a missing instruction_ids key fires the strings gate', () => {
    const activation = makeActivation();
    delete activation.instruction_ids;

    expect(capture(() => runActivation('ResearchResult/v1', activation))).toEqual({
      message: 'research instruction activation instruction_ids invalid',
      code: DEFAULT,
    });
  });

  test('duplicate instruction ids fire the distinct duplicates message', () => {
    expect(
      capture(() =>
        runResearchActivation({
          instruction_ids: ['research-protocol', 'research-protocol'],
          source_digests: [
            { instruction_id: 'research-protocol', source_sha256: OTHER_HASH64 },
            { instruction_id: 'research-protocol', source_sha256: HASH64 },
          ],
        }),
      ),
    ).toEqual({
      message: 'research instruction activation instruction_ids contains duplicates',
      code: DEFAULT,
    });
  });

  test('a non-pattern instruction id fires the per-item id delegate', () => {
    expect(capture(() => runResearchActivation({ instruction_ids: ['Bad Instruction'] }))).toEqual({
      message: 'research instruction activation instruction_id invalid',
      code: DEFAULT,
    });
  });

  test('a malformed registry digest fires the hash gate', () => {
    expect(capture(() => runResearchActivation({ registry_digest: 'short' }))).toEqual({
      message: 'research instruction activation registry_digest invalid',
      code: DEFAULT,
    });
  });
});

describe('validateRecordInstructionActivation source_digests block (direct drive)', () => {
  test('a non-array source_digests fires the incomplete gate', () => {
    expect(capture(() => runResearchActivation({ source_digests: null }))).toEqual({
      message: 'research instruction activation source_digests are incomplete',
      code: ACTIVATION,
    });
  });

  test('a missing source_digests key fires the incomplete gate', () => {
    const activation = makeActivation();
    delete activation.source_digests;

    expect(capture(() => runActivation('ResearchResult/v1', activation))).toEqual({
      message: 'research instruction activation source_digests are incomplete',
      code: ACTIVATION,
    });
  });

  test('a source_digests length mismatch against instruction_ids fires the incomplete gate', () => {
    expect(
      capture(() =>
        runResearchActivation({
          source_digests: [
            { instruction_id: 'research-protocol', source_sha256: OTHER_HASH64 },
            { instruction_id: 'research-protocol', source_sha256: HASH64 },
          ],
        }),
      ),
    ).toEqual({
      message: 'research instruction activation source_digests are incomplete',
      code: ACTIVATION,
    });
  });

  test('a sparse source_digests array fires the incomplete gate even at matching length', () => {
    // the elision creates the deliberate hole; the density gate must reject it exactly as legacy
    const sourceDigests = [, { instruction_id: 'research-protocol', source_sha256: OTHER_HASH64 }];

    expect(
      capture(() =>
        runResearchActivation({
          instruction_ids: ['research-protocol', 'second-protocol'],
          source_digests: sourceDigests,
        }),
      ),
    ).toEqual({
      message: 'research instruction activation source_digests are incomplete',
      code: ACTIVATION,
    });
  });

  test('a non-record source digest fires the per-item record-shape gate', () => {
    expect(capture(() => runResearchActivation({ source_digests: ['not-a-record'] }))).toEqual({
      message: 'research instruction activation source digest must be a plain object',
      code: SCHEMA,
    });
  });

  test('an extra source digest key fires the per-item strict key gate', () => {
    expect(
      capture(() =>
        runResearchActivation({
          source_digests: [{ instruction_id: 'research-protocol', source_sha256: OTHER_HASH64, extra: 'x' }],
        }),
      ),
    ).toEqual({
      message: 'research instruction activation source digest contains unsupported fields',
      code: SCHEMA,
    });
  });

  test('a non-pattern source instruction id fires the per-item id delegate', () => {
    expect(
      capture(() =>
        runResearchActivation({
          source_digests: [{ instruction_id: 'Bad Instruction', source_sha256: OTHER_HASH64 }],
        }),
      ),
    ).toEqual({
      message: 'research instruction activation source instruction_id invalid',
      code: DEFAULT,
    });
  });

  test('a duplicate source binding fires the shared binding message', () => {
    expect(
      capture(() =>
        runResearchActivation({
          instruction_ids: ['research-protocol', 'second-protocol'],
          source_digests: [
            { instruction_id: 'research-protocol', source_sha256: OTHER_HASH64 },
            { instruction_id: 'research-protocol', source_sha256: HASH64 },
          ],
        }),
      ),
    ).toEqual({
      message: 'research instruction activation source binding is invalid',
      code: ACTIVATION,
    });
  });

  test('an unselected source instruction fires the shared binding message', () => {
    expect(
      capture(() =>
        runResearchActivation({
          source_digests: [{ instruction_id: 'other-protocol', source_sha256: OTHER_HASH64 }],
        }),
      ),
    ).toEqual({
      message: 'research instruction activation source binding is invalid',
      code: ACTIVATION,
    });
  });

  test('a malformed source sha256 fires the per-item hash delegate', () => {
    expect(
      capture(() =>
        runResearchActivation({
          source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'short' }],
        }),
      ),
    ).toEqual({
      message: 'research instruction activation source_sha256 invalid',
      code: DEFAULT,
    });
  });
});

describe('validateRecordInstructionActivation flag variants (direct drive, decision label)', () => {
  test('a decision record accepts a decision-only trigger and passes through', () => {
    expect(() => runDecisionActivation()).not.toThrow();
  });

  test('a decision record rejects a research-only trigger with the decision label', () => {
    expect(capture(() => runDecisionActivation({ trigger: 'research_intent' }))).toEqual({
      message: 'decision instruction activation trigger invalid',
      code: DEFAULT,
    });
  });

  test('a missing trigger key fires the trigger gate with the decision label', () => {
    const activation = makeActivation({ trigger: 'option_selection' });
    delete activation.trigger;

    expect(capture(() => runActivation('DecisionRecord/v1', activation))).toEqual({
      message: 'decision instruction activation trigger invalid',
      code: DEFAULT,
    });
  });

  test('the decision label renames every own-field message', () => {
    expect(capture(() => runDecisionActivation({ risk: 'extreme' }))).toEqual({
      message: 'decision instruction activation risk invalid',
      code: DEFAULT,
    });

    expect(capture(() => runDecisionActivation({ phase: 'bogus' }))).toEqual({
      message: 'decision instruction activation phase invalid',
      code: ACTIVATION,
    });

    expect(capture(() => runDecisionActivation({ use_id: 'Bad Use' }))).toEqual({
      message: 'decision instruction activation use_id invalid',
      code: DEFAULT,
    });

    expect(capture(() => runDecisionActivation({ lane: SECRET }))).toEqual({
      message: 'decision instruction activation lane contains sensitive material',
      code: PRIVACY,
    });
  });
});

describe('validateRecordInstructionActivation precedence via the validateResult wrapper (bz50 battery)', () => {
  test('a valid result with an activation passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('the activation delegate fires after common bindings', () => {
    // the corrupted binding list is owned by the earlier common-bindings gate, not the activation delegate
    const row = makeResult((r) => {
      r.br_ids = null;
      r.instruction_activation = makeActivation({ risk: 'extreme' });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('the activation delegate fires before sources', () => {
    // the corrupted activation wins over the later sources gate exactly as legacy runs it
    const row = makeResult((r) => {
      r.instruction_activation = makeActivation({ risk: 'extreme' });
      r.source_refs = [];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'research instruction activation risk invalid',
      code: DEFAULT,
    });
  });

  test('the activation delegate fires before the findings block', () => {
    // an empty finding record fails the findings block, but the corrupted activation fires first
    const row = makeResult((r) => {
      r.instruction_activation = makeActivation({ trigger: 'option_selection' });
      r.findings = [{}];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'research instruction activation trigger invalid',
      code: DEFAULT,
    });
  });
});
