/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { recordDigest, validateResult, validateSynthesis, type JsonRecord } from '../src/research-journal-contract.ts';

// validateCompleteness is an unexported delegate of validateResult (pilot 11) and validateSynthesis (pilot 12),
// so this harness drives it through those two exported wrappers: every case builds a fully valid record,
// corrupts a completeness own field (or the imperative delegates that sit behind them), and pins the exact
// legacy message + code. Legacy-green before the rewrite and identical after.
//
// Census semantics (re-census, lane B-E20bz73): the delegate reads record.completeness, enforces the exact key
// set, the status enum, and four bounded string arrays (required/answered/missing_questions and material_gaps);
// it then runs the imperative question-coverage accounting, the external-validation subtree, the unresolved
// signal, and the completeness readiness gate. The schema rewrite owns only the own-field shape material (the
// status enum and the four array shapes); the accounting, external subtree, unresolved signal and readiness gate
// stay imperative at identical positions. The function takes no flags or arguments beyond the record.
//
// Precedence (bz50/54 batteries): validateCompleteness fires after the recommendation and readiness gates and
// before validateReadyTrace and the digest check in both callers. A corrupted digest only fires once the
// completeness block passes; a recommendation failure fires before any completeness failure.
//
// Quirks pinned here: strings() reports a sensitive or non-text array item as '<field> invalid' (NOT 'contains
// sensitive material' -- that distinct message belongs to the single-text helper only) and reports repeats as
// '<field> contains duplicates'; the completeness readiness-support gate fires only for readiness 'ready'; the
// unresolved-gaps gate fires for status 'pass' regardless of readiness.

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const COMPLETENESS = 'GAP-RESEARCH-COMPLETENESS-001';
const READINESS = 'GAP-RESEARCH-READINESS-001';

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

function timestamp(): string {
  return new Date(Date.now() - 60_000).toISOString();
}

function makeActivation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    use_id: 'use-completeness-harness',
    risk: 'medium',
    phase: 'trace',
    lane: 'documentation-researcher',
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: ['research-protocol'],
    registry_digest: 'a'.repeat(64),
    source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'b'.repeat(64) }],
    ...overrides,
  };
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

// the blocked fixture keeps question accounting consistent so the completeness readiness gate is the first fire
function makeBlockedCompleteness(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'blocked',
    required_questions: ['What must be preserved?'],
    answered_questions: [],
    missing_questions: ['What must be preserved?'],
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

function makeResultRef(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    result_id: 'fixture-research-result',
    digest: 'a'.repeat(64),
    ...overrides,
  };
}

function makeSynthesisFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    source_refs: ['source-1'],
    evidence_class: 'Static',
    status: 'confirmed',
    ...overrides,
  };
}

function makeSynthesisBody(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const stamp = timestamp();

  const body: Record<string, unknown> = {
    schema: 'ResearchSynthesis/v1',
    bundle_id: 'fixture-research-synthesis',
    work_item_id: 'work-item-1',
    source_revision: 'rev-1',
    scope_id: 'synthesis-scope',
    topic: 'Current source requirements',
    result_refs: [makeResultRef()],
    findings: [makeSynthesisFinding()],
    uncertainties: [],
    conflicts: [],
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

function makeSynthesis(mutate?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const body = makeSynthesisBody(mutate);

  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the recordDigest parameter type.
  return { ...body, digest: recordDigest(body as JsonRecord) };
}

// validateSynthesis is exported and receives the caller's JsonRecord; the harness corrupts rows and casts them in
function runSynthesis(row: Record<string, unknown>): void {
  // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateSynthesis parameter type.
  validateSynthesis(row as JsonRecord);
}

describe('validateCompleteness differential via the validateResult wrapper', () => {
  test('a ready record with complete completeness passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  // --- own-field shape: status enum ---

  test('an unknown status value fires the completeness status gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ status: 'unknown' });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  test('a null status fires the completeness status gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ status: null });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  test('a non-text status fires the completeness status gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ status: 123 });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  test('an absent status key fires the completeness status gate', () => {
    const row = makeResult((r) => {
      const completeness = makeReadyCompleteness();
      delete completeness.status;
      r.completeness = completeness;
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  // --- own-field shape: required_questions ---

  test('a non-array required_questions fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ required_questions: null });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('a non-text required_questions item fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ required_questions: [123] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('an over-length required_questions item fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ required_questions: ['x'.repeat(4097)] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('a whitespace-only required_questions item fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ required_questions: ['   '] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('a newline-bearing required_questions item fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ required_questions: ['first\nsecond'] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('a sensitive required_questions item fires the invalid shape gate, not the distinct privacy message', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ required_questions: ['api_key=secretvalue123'] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('an over-count required_questions list fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        required_questions: Array.from({ length: 65 }, (_, index) => `q${index}`),
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('a repeated required_questions entry fires the distinct duplicates message', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        required_questions: ['What must be preserved?', 'What must be preserved?'],
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'required_questions contains duplicates', code: DEFAULT });
  });

  // --- own-field shape: answered_questions ---

  test('a non-array answered_questions fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ answered_questions: 'not-an-array' });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'answered_questions invalid', code: DEFAULT });
  });

  test('a repeated answered_questions entry fires the distinct duplicates message', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        answered_questions: ['What must be preserved?', 'What must be preserved?'],
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'answered_questions contains duplicates', code: DEFAULT });
  });

  // --- own-field shape: missing_questions ---

  test('a non-array missing_questions fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ missing_questions: 7 });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'missing_questions invalid', code: DEFAULT });
  });

  test('a repeated missing_questions entry fires the distinct duplicates message', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ missing_questions: ['gap-a', 'gap-a'] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'missing_questions contains duplicates', code: DEFAULT });
  });

  // --- own-field shape: material_gaps ---

  test('a non-array material_gaps fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ material_gaps: null });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'material_gaps invalid', code: DEFAULT });
  });

  test('an over-length material_gaps item fires its own shape gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ material_gaps: ['x'.repeat(513)] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'material_gaps invalid', code: DEFAULT });
  });

  test('a repeated material_gaps entry fires the distinct duplicates message', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ material_gaps: ['gap-a', 'gap-a'] });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'material_gaps contains duplicates', code: DEFAULT });
  });

  // --- key-set and record-shape gates ---

  test('an unsupported completeness key fires the unsupported-fields gate', () => {
    const row = makeResult((r) => {
      const completeness = makeReadyCompleteness();
      completeness.extra_key = 'value';
      r.completeness = completeness;
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'completeness contains unsupported fields',
      code: SCHEMA,
    });
  });

  test('a null completeness fires the plain-object gate', () => {
    const row = makeResult((r) => {
      r.completeness = null;
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness must be a plain object', code: SCHEMA });
  });

  test('a text completeness fires the plain-object gate', () => {
    const row = makeResult((r) => {
      r.completeness = 'complete';
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness must be a plain object', code: SCHEMA });
  });

  // --- imperative delegates preserved behind the own-field shape ---

  test('a research result question missing from required_questions fires its own gate before accounting', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        required_questions: ['Some other question'],
        answered_questions: [],
        missing_questions: [],
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'research result question is missing from completeness.required_questions',
      code: COMPLETENESS,
    });
  });

  test('incomplete question accounting fires the coverage gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        required_questions: ['What must be preserved?', 'A second question'],
        answered_questions: ['What must be preserved?'],
        missing_questions: [],
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'completeness question coverage is incomplete',
      code: COMPLETENESS,
    });
  });

  test('a missing external_validation fires the external plain-object gate at its legacy position', () => {
    const row = makeResult((r) => {
      const completeness = makeReadyCompleteness();
      delete completeness.external_validation;
      r.completeness = completeness;
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation must be a plain object',
      code: SCHEMA,
    });
  });

  test('an invalid external_validation status fires the external status gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'maybe',
          live_check: false,
        },
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.status invalid', code: DEFAULT });
  });

  test('an unsupported external_validation key fires the external unsupported-fields gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'not_required',
          live_check: false,
          extra: true,
        },
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation contains unsupported fields',
      code: SCHEMA,
    });
  });

  test('a passing status with unresolved missing questions fires the unresolved-gaps gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        answered_questions: [],
        missing_questions: ['What must be preserved?'],
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'completeness pass contains unresolved gaps',
      code: COMPLETENESS,
    });
  });

  test('a ready readiness over blocked completeness fires the readiness-support gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeBlockedCompleteness();
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'research readiness is not supported by completeness',
      code: READINESS,
    });
  });

  // --- precedence position ---

  test('the completeness gate fires before the ready-trace gate and the digest check', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ status: 'unknown' });
      r.br_ids = [];
    });

    row.digest = 'b'.repeat(64);

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  test('a recommendation failure fires before any completeness failure', () => {
    const row = makeResult((r) => {
      r.recommendation = {
        option_id: 'research-option',
        rationale: 'The source supports preserving the format.',
        evidence_refs: ['source-1'],
        extra_key: true,
      };
      r.completeness = makeReadyCompleteness({ status: 'unknown' });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'recommendation contains unsupported fields',
      code: SCHEMA,
    });
  });

  // --- flag variants: readiness does not suppress the readiness-independent completeness gates ---

  test('a blocked readiness still fires the unresolved-gaps gate for a passing status', () => {
    const row = makeResult((r) => {
      r.readiness = 'blocked';
      r.completeness = makeReadyCompleteness({
        answered_questions: [],
        missing_questions: ['What must be preserved?'],
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'completeness pass contains unresolved gaps',
      code: COMPLETENESS,
    });
  });

  test('a blocked readiness over blocked completeness passes without mutation', () => {
    const row = makeResult((r) => {
      r.readiness = 'blocked';
      r.completeness = makeBlockedCompleteness();
    });

    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });
});

describe('validateCompleteness differential via the validateSynthesis wrapper', () => {
  test('a ready synthesis with complete completeness passes through without mutation', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => runSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('an unknown status fires the completeness status gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness({ status: 'unknown' });
    });

    expect(capture(() => runSynthesis(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  test('a non-array required_questions fires its own shape gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness({ required_questions: null });
    });

    expect(capture(() => runSynthesis(row))).toEqual({ message: 'required_questions invalid', code: DEFAULT });
  });

  test('a repeated required_questions entry fires the distinct duplicates message through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness({
        required_questions: ['What must be preserved?', 'What must be preserved?'],
      });
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'required_questions contains duplicates',
      code: DEFAULT,
    });
  });

  test('an unsupported completeness key fires the unsupported-fields gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      const completeness = makeReadyCompleteness();
      completeness.extra_key = 'value';
      r.completeness = completeness;
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'completeness contains unsupported fields',
      code: SCHEMA,
    });
  });

  test('a missing external_validation fires the external plain-object gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      const completeness = makeReadyCompleteness();
      delete completeness.external_validation;
      r.completeness = completeness;
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'external_validation must be a plain object',
      code: SCHEMA,
    });
  });

  test('the completeness gate fires before the digest check through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness({ status: 'unknown' });
    });

    row.digest = 'b'.repeat(64);

    expect(capture(() => runSynthesis(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  test('a ready readiness over blocked completeness fires the readiness-support gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeBlockedCompleteness();
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'research readiness is not supported by completeness',
      code: READINESS,
    });
  });
});
