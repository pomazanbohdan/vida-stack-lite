/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { recordDigest, validateResult, validateSynthesis, type JsonRecord } from '../src/research-journal-contract.ts';

// validateRecommendation is an unexported delegate of validateResult (pilot 11) and validateSynthesis (pilot 12),
// so this harness drives it through those two exported wrappers: every case builds a fully valid record, corrupts
// the options or the recommendation, and pins the exact legacy message + code. Legacy-green before the rewrite and
// identical after.
//
// Flag semantics (bz54 census): the `decision` flag selects the options label ('decision options' vs 'options') and
// the option key set inside the exported optionIds delegate. Every reachable caller passes `false` — validateResult
// and validateSynthesis both pass false; the `true` variant is unreachable from any caller today (validateDecision
// calls optionIds directly with true, bypassing validateRecommendation). The rewrite keeps the signature and the
// delegation verbatim, so the false paths pinned here cover the reachable behavior and the true path stays exact.
//
// Quirks pinned here (bz54 census): recommendation === null passes through without any recommendation validation
// (the options gate still runs first, because optionIds precedes the null check); the synthesis wrapper passes no
// evidenceIds, so the evidence provenance gate only fires under validateResult; rationale shape failures fire
// before the rationale privacy gate; sensitive evidence_refs items map to the plain invalid message, not privacy.

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const REFERENCE = 'GAP-RESEARCH-REFERENCE-001';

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
    use_id: 'use-recommendation-harness',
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

// the canonical internal source the findings/conflicts fixtures reference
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

function makeCompleteness(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    br_ids: [],
    sr_ids: [],
    ac_ids: [],
    gap_ids: [],
    options: [makeOption()],
    recommendation: makeRecommendation(),
    completeness: makeCompleteness(),
    readiness: 'blocked',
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

function makeSynthesisConflict(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conflict_id: 'conflict-1',
    statement: 'Two sources disagree about the archive layout.',
    source_refs: ['source-1', 'source-2'],
    status: 'open',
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
    br_ids: [],
    sr_ids: [],
    ac_ids: [],
    gap_ids: [],
    options: [makeOption()],
    recommendation: makeRecommendation(),
    completeness: makeCompleteness(),
    readiness: 'blocked',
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

describe('validateRecommendation differential via the validateResult wrapper', () => {
  test('a valid recommendation passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('a null recommendation passes through after the options gate validates', () => {
    // the null pass-through is the bz54 quirk: no recommendation validation runs, but optionIds fires first
    const row = makeResult((r) => {
      r.recommendation = null;
    });

    expect(() => runResult(row)).not.toThrow();

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = null;
            r.options = [];
          }),
        ),
      ),
    ).toEqual({ message: 'options invalid', code: DEFAULT });
  });

  test('a missing or undefined recommendation fails the plain-object gate while null passes', () => {
    // the key removed: the delegate sees undefined at its legacy position
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            delete r.recommendation;
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation must be a plain object', code: SCHEMA });

    // the key present with an undefined value never reaches the delegate: the record-level exactKeys gate runs
    // structuredJsonValue over the whole record first and throws the plain canonical-JSON error with no code
    const undefinedRow = makeResult();

    undefinedRow.recommendation = undefined;

    expect(capture(() => runResult(undefinedRow))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });

    expect(
      runResult(
        makeResult((r) => {
          r.recommendation = null;
        }),
      ) === undefined,
    ).toBe(true);
  });

  test('non-object recommendations fail the plain-object gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = 'recommendation';
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = [];
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation must be a plain object', code: SCHEMA });
  });

  test('extra keys fail the strict key set', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ confidence: 'high' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation contains unsupported fields', code: SCHEMA });
  });

  test('missing own-field keys surface the legacy field messages', () => {
    // the missing rationale key reaches text(undefined) at the legacy position
    const missingRationale = makeResult();

    // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only reaches the fixture field.
    delete (missingRationale.recommendation as Record<string, unknown>).rationale;

    expect(capture(() => runResult(missingRationale))).toEqual({
      message: 'recommendation rationale invalid',
      code: DEFAULT,
    });

    // the missing evidence_refs key reaches strings(undefined) at the legacy position
    const missingEvidence = makeResult();

    // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only reaches the fixture field.
    delete (missingEvidence.recommendation as Record<string, unknown>).evidence_refs;

    expect(capture(() => runResult(missingEvidence))).toEqual({
      message: 'recommendation evidence_refs invalid',
      code: DEFAULT,
    });

    // a missing option_id key misses the option set before the shape gates
    const missingOptionId = makeResult();

    // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only reaches the fixture field.
    delete (missingOptionId.recommendation as Record<string, unknown>).option_id;

    expect(capture(() => runResult(missingOptionId))).toEqual({
      message: 'recommendation option missing',
      code: DEFAULT,
    });
  });

  test('the membership cross-field gate fires before the option_id shape check', () => {
    // an invalid-shape id that is also absent from the option set surfaces the membership message first
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ option_id: 'BAD ID!' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation option missing', code: DEFAULT });

    // a missing option_id key stringifies to 'undefined' and misses the set; the stale digest never surfaces
    // because the membership gate fires before assertDigest
    const missingIdRow = makeResult();

    // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only reaches the fixture field.
    delete (missingIdRow.recommendation as Record<string, unknown>).option_id;

    expect(capture(() => runResult(missingIdRow))).toEqual({
      message: 'recommendation option missing',
      code: DEFAULT,
    });

    // the coercion edge: a numeric option_id whose String() lands in the option set passes membership, then the
    // id shape gate fires with the legacy invalid message
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.options = [makeOption({ option_id: '123' })];
            r.recommendation = makeRecommendation({ option_id: 123 });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation option_id invalid', code: DEFAULT });
  });

  test('the option_id shape gate fires after membership', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ option_id: 'Research Option' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation option missing', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ option_id: 42 });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation option missing', code: DEFAULT });
  });

  test('rationale shape gates fire with the legacy invalid message', () => {
    for (const rationale of ['', '   ', 'a'.repeat(4097), 'line1\r\nline2']) {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r.recommendation = makeRecommendation({ rationale });
            }),
          ),
        ),
      ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });
    }
  });

  test('the rationale privacy gate fires after the shape gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ rationale: 'Use token: abc12345 for access.' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale contains sensitive material', code: PRIVACY });

    // a shape-invalid sensitive value surfaces the plain invalid message: text() checks shape before privacy
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ rationale: '\r\ntoken: abc12345' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });
  });

  test('evidence_refs shape gates fire with the legacy invalid message', () => {
    const cases: unknown[] = [
      'source-1',
      Array.from({ length: 65 }, (_, index) => `source-${index}`),
      [42],
      [''],
      ['b'.repeat(513)],
      ['source\r\n1'],
      // sensitive items map to the plain invalid message inside strings(), not to privacy
      ['token: abc12345'],
    ];

    for (const evidenceRefs of cases) {
      expect(
        capture(() =>
          runResult(
            makeResult((r) => {
              r.recommendation = makeRecommendation({ evidence_refs: evidenceRefs });
            }),
          ),
        ),
      ).toEqual({ message: 'recommendation evidence_refs invalid', code: DEFAULT });
    }
  });

  test('an empty evidence_refs array passes the lower bound', () => {
    expect(
      runResult(
        makeResult((r) => {
          r.recommendation = makeRecommendation({ evidence_refs: [] });
        }),
      ) === undefined,
    ).toBe(true);
  });

  test('duplicate evidence refs fire the duplicates message', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ evidence_refs: ['source-1', 'source-1'] });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation evidence_refs contains duplicates', code: DEFAULT });
  });

  test('a sparse evidence_refs array fails the density gate', () => {
    const sparse: unknown[] = [];

    sparse[0] = 'source-1';
    sparse[2] = 'source-2';

    // the digest is computed over a dense body first; the density gate fires before the digest gate
    const row = makeResult();

    // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateResult parameter type.
    (row.recommendation as Record<string, unknown>).evidence_refs = sparse;

    expect(capture(() => runResult(row))).toEqual({
      message: 'recommendation evidence_refs invalid',
      code: DEFAULT,
    });
  });

  test('unknown evidence refs fail the provenance gate only under validateResult', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({ evidence_refs: ['source-unknown'] });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation evidence_refs contains unknown source', code: REFERENCE });
  });

  test('the rationale privacy gate fires before the evidence provenance gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = makeRecommendation({
              rationale: 'Use token: abc12345 for access.',
              evidence_refs: ['source-unknown'],
            });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale contains sensitive material', code: PRIVACY });
  });

  test('the per-item blocks and evidence classes fire before the recommendation delegate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = 'not-an-array';
            r.recommendation = makeRecommendation({ rationale: '' });
          }),
        ),
      ),
    ).toEqual({ message: 'findings invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.evidence_classes = ['bogus'];
            r.recommendation = makeRecommendation({ rationale: '' });
          }),
        ),
      ),
    ).toEqual({ message: 'evidence class invalid', code: DEFAULT });
  });

  test('the recommendation delegate fires before readiness, completeness and the digest gate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.readiness = 'bogus';
            r.recommendation = makeRecommendation({ rationale: '' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.completeness = makeCompleteness({ status: 'bogus' });
            r.recommendation = makeRecommendation({ rationale: '' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });

    // the mutated row keeps the original digest: the recommendation gate still fires before assertDigest
    const row = makeResult();

    row.recommendation = makeRecommendation({ rationale: '' });

    expect(capture(() => runResult(row))).toEqual({
      message: 'recommendation rationale invalid',
      code: DEFAULT,
    });
  });
});

describe('validateRecommendation differential via the validateSynthesis wrapper', () => {
  test('a valid recommendation passes through without mutation', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => runSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('the options delegation keeps the false-flag options label', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.options = [];
          }),
        ),
      ),
    ).toEqual({ message: 'options invalid', code: DEFAULT });
  });

  test('a null recommendation passes through after the options gate validates', () => {
    expect(
      runSynthesis(
        makeSynthesis((r) => {
          r.recommendation = null;
        }),
      ) === undefined,
    ).toBe(true);

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.recommendation = null;
            r.options = [];
          }),
        ),
      ),
    ).toEqual({ message: 'options invalid', code: DEFAULT });
  });

  test('the membership and shape gates keep the legacy messages', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.recommendation = makeRecommendation({ option_id: 'missing-option' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation option missing', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.recommendation = makeRecommendation({ rationale: '' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            delete r.recommendation;
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation must be a plain object', code: SCHEMA });
  });

  test('the rationale privacy gate fires under synthesis as well', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.recommendation = makeRecommendation({ rationale: 'Use token: abc12345 for access.' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale contains sensitive material', code: PRIVACY });
  });

  test('the evidence provenance gate is skipped because synthesis passes no evidence ids', () => {
    // the bz54 quirk: validateSynthesis calls validateRecommendation without evidenceIds, so an unknown source
    // reference passes the provenance gate here while the same row fails under validateResult
    expect(
      runSynthesis(
        makeSynthesis((r) => {
          r.recommendation = makeRecommendation({ evidence_refs: ['source-unknown'] });
        }),
      ) === undefined,
    ).toBe(true);
  });

  test('the evidence_refs gates keep the legacy messages under synthesis', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.recommendation = makeRecommendation({ evidence_refs: ['source-1', 'source-1'] });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation evidence_refs contains duplicates', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.recommendation = makeRecommendation({ evidence_refs: [''] });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation evidence_refs invalid', code: DEFAULT });
  });

  test('the recommendation delegate fires before readiness', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.readiness = 'bogus';
            r.recommendation = makeRecommendation({ rationale: '' });
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });
  });

  test('the conflicts block fires before the recommendation delegate', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict({ source_refs: ['source-1'] })];
            r.recommendation = makeRecommendation({ rationale: '' });
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis source_refs invalid', code: DEFAULT });
  });
});
