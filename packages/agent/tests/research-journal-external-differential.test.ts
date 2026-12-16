/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import { recordDigest, validateResult, validateSynthesis, type JsonRecord } from '../src/research-journal-contract.ts';

// validateExternal is an unexported delegate of validateCompleteness, which itself is an unexported delegate of
// validateResult (pilot 11) and validateSynthesis (pilot 12), so this harness drives it through those two exported
// wrappers: every case builds a fully valid record, corrupts an external_validation own field (or the imperative
// evidence delegates that sit behind them), and pins the exact legacy message + code. Legacy-green before the
// rewrite and identical after.
//
// Census semantics (lane B-E20bz75): validateExternal parses the external_validation own fields -- the plain-record
// shape gate, the strict key set, the live_check presence gate, the required boolean, the two bounded integer
// counts, the status enum and the live_check null-or-boolean membership -- then runs the imperative evidence
// subtree (requirement, declared count, minimum sources, independence groups, live check) over the whole-record
// activation/source context. The schema rewrite owns only the own-field material; the shape, key-set and presence
// gates stay pre-parse gates and the evidence subtree stays imperative at identical positions. The function takes
// no flags; readiness does not suppress any of its gates.
//
// Precedence: validateExternal fires after the recommendation gate and the completeness own fields and question
// coverage, and before the unresolved signal, the completeness readiness gate, validateReadyTrace and the digest
// check in both callers. Within the own-field material, legacy order is presence, required, source_count,
// minimum_sources, status, live_check membership; the first failure by that order is the one that fires.
//
// Quirks pinned here: a live_check key with an undefined value never reaches the membership gate -- the
// completeness canonical-JSON shape gate rejects it first with a plain Error carrying no code; the membership set
// also accepts undefined, which is unreachable through the gates and preserved only as dead membership material;
// live_check null passes membership and is preserved as an explicit null on the parsed value; the evidence subtree
// reports the declared-count and minimum-source failures under the shared GAP-WVP-SOURCE-COUNT-001 code.

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const WVP_COUNT = 'GAP-WVP-SOURCE-COUNT-001';
const WVP_REQUIRED = 'GAP-WVP-REQUIRED-001';
const WVP_LIVE = 'GAP-WVP-LIVE-CHECK-001';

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
    use_id: 'use-external-harness',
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

// the default external block is not required, so the evidence subtree is inert and the own-field gates own every fire
function makeExternal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    required: false,
    source_count: 0,
    minimum_sources: 0,
    status: 'not_required',
    live_check: false,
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
    external_validation: makeExternal(),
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

describe('validateExternal differential via the validateResult wrapper', () => {
  test('a ready record with complete external validation passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  // --- present/absent/null forms ---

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

  test('a null external_validation fires the external plain-object gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: null });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation must be a plain object',
      code: SCHEMA,
    });
  });

  test('an array external_validation fires the external plain-object gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: [] });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation must be a plain object',
      code: SCHEMA,
    });
  });

  test('a text external_validation fires the external plain-object gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: 'not-a-record' });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation must be a plain object',
      code: SCHEMA,
    });
  });

  test('an unsupported external_validation key fires the external unsupported-fields gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ extra: true }) });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation contains unsupported fields',
      code: SCHEMA,
    });
  });

  // --- own-field shape: required ---

  test('a non-boolean required fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ required: 'yes' }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('a null required fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ required: null }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('an absent required key fires the external bounds gate', () => {
    const row = makeResult((r) => {
      const external = makeExternal();
      delete external.required;
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  // --- own-field shape: source_count ---

  test('a negative source_count fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ source_count: -1 }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('an over-bound source_count fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ source_count: 65 }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('a non-numeric source_count fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ source_count: '3' }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('a fractional source_count fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ source_count: 1.5 }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('an absent source_count key fires the external bounds gate', () => {
    const row = makeResult((r) => {
      const external = makeExternal();
      delete external.source_count;
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('an in-bound source_count of 64 passes without mutation', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ source_count: 64 }) });
    });

    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  // --- own-field shape: minimum_sources ---

  test('a negative minimum_sources fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ minimum_sources: -1 }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('an absent minimum_sources key fires the external bounds gate', () => {
    const row = makeResult((r) => {
      const external = makeExternal();
      delete external.minimum_sources;
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  // --- own-field shape: status ---

  test('an unknown status fires the external status gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ status: 'maybe' }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.status invalid', code: DEFAULT });
  });

  test('a null status fires the external status gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ status: null }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.status invalid', code: DEFAULT });
  });

  test('an absent status key fires the external status gate', () => {
    const row = makeResult((r) => {
      const external = makeExternal();
      delete external.status;
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.status invalid', code: DEFAULT });
  });

  test('a non-text status fires the external status gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ status: 123 }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.status invalid', code: DEFAULT });
  });

  // --- own-field shape: live_check ---

  test('a missing live_check key fires the distinct presence gate ahead of every field check', () => {
    const row = makeResult((r) => {
      const external = makeExternal();
      delete external.live_check;
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation.live_check is required',
      code: SCHEMA,
    });
  });

  test('a non-boolean live_check fires the external live-check membership gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ live_check: 'yes' }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.live_check invalid', code: DEFAULT });
  });

  test('a numeric live_check fires the external live-check membership gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ live_check: 1 }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.live_check invalid', code: DEFAULT });
  });

  test('an object live_check fires the external live-check membership gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ live_check: {} }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.live_check invalid', code: DEFAULT });
  });

  test('a null live_check passes membership without mutation', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ live_check: null }) });
    });

    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('a true live_check over an unrequired external passes without mutation', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ live_check: true }) });
    });

    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('an undefined live_check value never reaches the membership gate; the canonical-JSON shape gate rejects it first', () => {
    const row = makeResult();
    // SAFETY: the fixture completeness block is a plain JSON-shaped record by construction; the cast only reaches its external member.
    const completeness = row.completeness as Record<string, unknown>;
    // SAFETY: the fixture external_validation block is a plain JSON-shaped record by construction; the cast only sets its live_check member.
    const external = completeness.external_validation as Record<string, unknown>;
    external.live_check = undefined;

    expect(capture(() => runResult(row))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });
  });

  // --- own-field failure order ---

  test('the presence gate fires ahead of a required corruption', () => {
    const row = makeResult((r) => {
      const external = makeExternal({ required: 'yes' });
      delete external.live_check;
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation.live_check is required',
      code: SCHEMA,
    });
  });

  test('the required gate fires ahead of a status corruption', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        external_validation: makeExternal({ required: 'yes', status: 'maybe' }),
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('the status gate fires ahead of a live-check corruption', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        external_validation: makeExternal({ status: 'maybe', live_check: 'yes' }),
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation.status invalid', code: DEFAULT });
  });

  // --- precedence against the sibling gates ---

  test('a completeness own-field corruption fires before any external failure', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        status: 'unknown',
        external_validation: makeExternal({ required: 'yes' }),
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness.status invalid', code: DEFAULT });
  });

  test('the external gate fires before the ready-trace gate and the digest check', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ required: 'yes' }) });
      r.br_ids = [];
    });

    row.digest = 'b'.repeat(64);

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('a recommendation failure fires before any external failure', () => {
    const row = makeResult((r) => {
      r.recommendation = {
        option_id: 'research-option',
        rationale: 'The source supports preserving the format.',
        evidence_refs: ['source-1'],
        extra_key: true,
      };
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ required: 'yes' }) });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'recommendation contains unsupported fields',
      code: SCHEMA,
    });
  });

  // --- flag variants: readiness does not suppress the external gates ---

  test('a blocked readiness still fires the external bounds gate', () => {
    const row = makeResult((r) => {
      r.readiness = 'blocked';
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ required: 'yes' }) });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  // --- imperative evidence delegates at identical positions ---

  test('an external signal over a not_required status fires the requirement gate', () => {
    const row = makeResult((r) => {
      r.instruction_activation = makeActivation({ trigger: 'external_fact' });
      r.completeness = makeReadyCompleteness({
        external_validation: makeExternal({ required: true, status: 'not_required' }),
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external research requires web validation',
      code: WVP_REQUIRED,
    });
  });

  test('a required external whose declared count mismatches the counted sources fires the declared-count gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        external_validation: makeExternal({ required: true, source_count: 0, status: 'pass' }),
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation source_count does not match counted sources',
      code: WVP_COUNT,
    });
  });

  test('a passing required external below the minimum source count fires the minimum gate', () => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({
        external_validation: makeExternal({ required: true, source_count: 1, status: 'pass' }),
      });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'web validation requires more independent sources',
      code: WVP_COUNT,
    });
  });

  test('a passing required external over distinct groups with an unperformed live check fires the live-check gate', () => {
    const row = makeResult((r) => {
      r.source_refs = [
        makeSource(),
        makeSource({
          source_id: 'source-x1',
          source_kind: 'external',
          locator: 'https://ext.example/a',
          title: 'External A',
          independence_group: 'group-a',
        }),
        makeSource({
          source_id: 'source-x2',
          source_kind: 'external',
          locator: 'https://ext.example/b',
          title: 'External B',
          independence_group: 'group-b',
        }),
      ];
      r.instruction_activation = makeActivation({ trigger: 'api_assumption' });
      r.completeness = makeReadyCompleteness({
        external_validation: makeExternal({
          required: true,
          source_count: 2,
          minimum_sources: 0,
          status: 'pass',
          live_check: false,
        }),
      });
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'live API/provider check required', code: WVP_LIVE });
  });
});

describe('validateExternal differential via the validateSynthesis wrapper', () => {
  test('a ready synthesis with complete external validation passes through without mutation', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => runSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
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

  test('an unknown status fires the external status gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ status: 'maybe' }) });
    });

    expect(capture(() => runSynthesis(row))).toEqual({ message: 'external_validation.status invalid', code: DEFAULT });
  });

  test('a non-boolean required fires the external bounds gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: makeExternal({ required: 'yes' }) });
    });

    expect(capture(() => runSynthesis(row))).toEqual({ message: 'external_validation bounds invalid', code: DEFAULT });
  });

  test('a missing live_check key fires the presence gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      const external = makeExternal();
      delete external.live_check;
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'external_validation.live_check is required',
      code: SCHEMA,
    });
  });

  // synthesis rows carry result_refs rather than source_refs, so the evidence context counts null sources: the
  // declared-count gate stays inert and the minimum gate fires from the declared count instead (same WVP code)
  test('a passing required external below the minimum source count fires the minimum gate through synthesis', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness({
        external_validation: makeExternal({ required: true, source_count: 0, status: 'pass' }),
      });
    });

    expect(capture(() => runSynthesis(row))).toEqual({
      message: 'web validation requires more independent sources',
      code: WVP_COUNT,
    });
  });
});
