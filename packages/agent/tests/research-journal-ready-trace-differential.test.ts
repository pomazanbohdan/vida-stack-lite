/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { recordDigest, validateResult, validateSynthesis, type JsonRecord } from '../src/research-journal-contract.ts';

// validateReadyTrace is an unexported delegate of validateResult (pilot 11) and validateSynthesis (pilot 12),
// so this harness drives it through those two exported wrappers: every case builds a fully valid record,
// corrupts the ready-trace binding fields or the readiness gate, and pins the exact legacy message + code.
// Legacy-green before the rewrite and identical after.
//
// Census semantics (bz48): the delegate is gated on record.readiness === 'ready' and then requires br_ids,
// sr_ids and ac_ids to each be a non-empty array; all three failures share the single message
// 'ready research requires BR/SR/AC bindings' with code GAP-RESEARCH-TRACE-001. Elements are unrestricted:
// only the array form and non-emptiness are the delegate's own material. The function takes no flags or
// arguments beyond the record; the readiness field is a gate field whose own validation lives in the record
// schemas, not here.
//
// Reachability (bz48): validateCommonBindings runs earlier in both callers and owns the br/sr/ac array-item
// shape (text ids, max 32, min 0), exactKeys plus the record schemas own missing keys and the readiness enum,
// so the only binding forms reachable at the trace are non-empty arrays (pass) and empty arrays (fail). The
// null/absent/invalid-item forms below pin the earlier legacy owners and must never surface the trace code.
//
// Quirks pinned here: the gate is a pure early return -- non-ready readiness values ('blocked',
// 'informational') skip every binding check even when the lists are empty; the completeness readiness gate
// fires before the trace and the digest check after it; a corrupted digest only fires once the trace passes.

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const TRACE = 'GAP-RESEARCH-TRACE-001';
const READINESS = 'GAP-RESEARCH-READINESS-001';
const DIGEST = 'GAP-RESEARCH-DECISION-DIGEST-001';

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
    use_id: 'use-ready-trace-harness',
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

describe('validateReadyTrace differential via the validateResult wrapper', () => {
  test('a ready record with bound BR/SR/AC ids passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('an empty br_ids list on a ready record fires the trace code', () => {
    const row = makeResult((r) => {
      r.br_ids = [];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('an empty sr_ids list on a ready record fires the trace code', () => {
    const row = makeResult((r) => {
      r.sr_ids = [];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('an empty ac_ids list on a ready record fires the trace code', () => {
    const row = makeResult((r) => {
      r.ac_ids = [];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('all three empty binding lists on a ready record fire the trace code', () => {
    const row = makeResult((r) => {
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('a blocked readiness skips the binding checks entirely', () => {
    // the gate is a pure early return: empty lists are legal for every non-ready readiness value
    const row = makeResult((r) => {
      r.readiness = 'blocked';
      r.completeness = makeBlockedCompleteness();
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(() => runResult(row)).not.toThrow();
  });

  test('an informational readiness skips the binding checks entirely', () => {
    const row = makeResult((r) => {
      r.readiness = 'informational';
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(() => runResult(row)).not.toThrow();
  });

  test('the completeness readiness gate fires before the trace code', () => {
    // readiness 'ready' over blocked completeness fails the readiness-support gate even with an empty binding list
    const row = makeResult((r) => {
      r.completeness = makeBlockedCompleteness();
      r.br_ids = [];
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'research readiness is not supported by completeness',
      code: READINESS,
    });
  });

  test('the trace code fires before the digest check', () => {
    // the corrupted digest is only reached if the trace passes; the trace fires first
    const row = makeResult((r) => {
      r.br_ids = [];
    });

    row.digest = 'b'.repeat(64);

    expect(capture(() => runResult(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('a corrupted digest fires the digest mismatch only after a passing trace', () => {
    const row = makeResult();
    row.digest = 'b'.repeat(64);

    expect(capture(() => runResult(row))).toEqual({
      message: 'ResearchResult digest mismatch',
      code: DIGEST,
    });
  });

  test('a null br_ids form is owned by the earlier bindings gate, not the trace', () => {
    const row = makeResult((r) => {
      r.br_ids = null;
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('a non-text br_ids item is owned by the earlier bindings gate, not the trace', () => {
    const row = makeResult((r) => {
      r.br_ids = [123];
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('an absent br_ids key is owned by the earlier schema gate, not the trace', () => {
    const row = makeResult((r) => {
      delete r.br_ids;
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('a null readiness is owned by the earlier record schema, not the trace', () => {
    const row = makeResult((r) => {
      r.readiness = null;
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'readiness invalid', code: DEFAULT });
  });

  test('an absent readiness key is owned by the earlier record schema, not the trace', () => {
    const row = makeResult((r) => {
      delete r.readiness;
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'readiness invalid', code: DEFAULT });
  });
});

describe('validateReadyTrace differential via the validateSynthesis wrapper', () => {
  test('a ready synthesis with bound BR/SR/AC ids passes through without mutation', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => runSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('an empty br_ids list on a ready synthesis fires the trace code', () => {
    const row = makeSynthesis((r) => {
      r.br_ids = [];
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('an empty sr_ids list on a ready synthesis fires the trace code', () => {
    const row = makeSynthesis((r) => {
      r.sr_ids = [];
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('an empty ac_ids list on a ready synthesis fires the trace code', () => {
    const row = makeSynthesis((r) => {
      r.ac_ids = [];
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('a blocked readiness skips the binding checks entirely', () => {
    const row = makeSynthesis((r) => {
      r.readiness = 'blocked';
      r.completeness = makeBlockedCompleteness();
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(() => runSynthesis(row)).not.toThrow();
  });

  test('the completeness readiness gate fires before the trace code', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeBlockedCompleteness();
      r.br_ids = [];
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'research readiness is not supported by completeness',
      code: READINESS,
    });
  });

  test('the trace code fires before the digest check', () => {
    const row = makeSynthesis((r) => {
      r.br_ids = [];
    });

    row.digest = 'b'.repeat(64);

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
  });

  test('a corrupted digest fires the digest mismatch only after a passing trace', () => {
    const row = makeSynthesis();
    row.digest = 'b'.repeat(64);

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'ResearchSynthesis digest mismatch',
      code: DIGEST,
    });
  });

  test('a null br_ids form is owned by the earlier bindings gate, not the trace', () => {
    const row = makeSynthesis((r) => {
      r.br_ids = null;
    });

    expect(capture(() => runSynthesis(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });
});
