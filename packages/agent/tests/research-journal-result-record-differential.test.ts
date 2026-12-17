/* oxlint-disable anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import {
  recordDigest,
  validateResearchResult,
  validateResult,
  type JsonRecord,
} from '../src/research-journal-contract.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const ARRAY = 'GAP-RESEARCH-DECISION-ARRAY-001';
const DIGEST = 'GAP-RESEARCH-DECISION-DIGEST-001';
const TRACE = 'GAP-RESEARCH-TRACE-001';
const PROVENANCE = 'GAP-RESEARCH-EVIDENCE-PROVENANCE-001';
const ACTIVATION = 'GAP-RESEARCH-ACTIVATION-001';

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

function makeActivation(overrides: JsonRecord = {}): JsonRecord {
  return {
    use_id: 'use-result-harness',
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

function makeSource(overrides: JsonRecord = {}): JsonRecord {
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

function makeFinding(overrides: JsonRecord = {}): JsonRecord {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    source_ids: ['source-1'],
    evidence_class: 'Static',
    status: 'confirmed',
    ...overrides,
  };
}

function makeUncertainty(overrides: JsonRecord = {}): JsonRecord {
  return {
    uncertainty_id: 'uncertainty-1',
    statement: 'The legacy export path is unproven.',
    material: false,
    ...overrides,
  };
}

function makeConflict(overrides: JsonRecord = {}): JsonRecord {
  return {
    conflict_id: 'conflict-1',
    statement: 'Two sources disagree about the archive layout.',
    source_ids: ['source-1', 'source-2'],
    status: 'open',
    ...overrides,
  };
}

function makeOption(overrides: JsonRecord = {}): JsonRecord {
  return {
    option_id: 'research-option',
    label: 'Preserve',
    description: 'Keep the current format.',
    evidence_refs: ['source-1'],
    ...overrides,
  };
}

function makeCompleteness(overrides: JsonRecord = {}): JsonRecord {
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

// Producer: canonical ResearchResult body row; mutations below corrupt it while staying JSON-typed.
function makeResultBody(mutate?: (row: JsonRecord) => void): JsonRecord {
  const stamp = timestamp();

  const body: JsonRecord = {
    schema: 'ResearchResult/v1',
    result_id: 'fixture-research-result',
    work_item_id: 'work-item-1',
    source_revision: 'rev-1',
    scope_id: 'result-scope',
    contour: 'requirements',
    topic: 'Current source requirements',
    objective: 'Identify supported requirements.',
    question: 'What must be preserved?',
    source_refs: [
      makeSource(),
      makeSource({
        source_id: 'source-2',
        locator: 'repository://other/source',
        title: 'Other source',
        claim: 'The other source corroborates the current format.',
      }),
    ],
    findings: [makeFinding()],
    uncertainties: [],
    conflicts: [],
    evidence_classes: ['Static'],
    br_ids: [],
    sr_ids: [],
    ac_ids: [],
    gap_ids: [],
    options: [makeOption()],
    recommendation: {
      option_id: 'research-option',
      rationale: 'The source supports preserving the format.',
      evidence_refs: ['source-1'],
    },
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

function makeResult(mutate?: (row: JsonRecord) => void): JsonRecord {
  const body = makeResultBody(mutate);

  return { ...body, digest: recordDigest(body) };
}

// recomputes the result digest over the mutated row so success-path tests reach the field under test
function reDigest(row: JsonRecord): JsonRecord {
  const base = { ...row };

  delete base.digest;
  row.digest = recordDigest(base);

  return row;
}

// validateResult is exported and receives the caller's JsonRecord; the harness corrupts canonical rows
function runResult(row: JsonRecord): void {
  validateResult(row);
}

// Corrupt-value factory: a deliberately non-canonical member value pinning the structuredJsonValue rejection gate.
function corruptFunctionMember(): CanonicalJsonValue {
  // SAFETY: the function value is the non-canonical member this suite pins; the validator rejects it via structuredJsonValue.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- deliberate non-canonical member (see SAFETY above); double assertion is the only TS-legal route past the CanonicalJsonValue union.
  return (() => 1) as unknown as CanonicalJsonValue;
}

function sparseFindings(): CanonicalJsonValue[] {
  const rows: CanonicalJsonValue[] = [];

  rows[2] = makeFinding({ finding_id: 'finding-sparse' });

  return rows;
}

describe('validateResult legacy golden behaviors', () => {
  test('valid result passes through and does not mutate the record', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('$schema digest coverage passes when the canonical URI is present', () => {
    const row = makeResult((r) => {
      r.$schema = 'https://json-schema.org/draft/2020-12/schema';
    });

    expect(() => runResult(reDigest(row))).not.toThrow();
  });

  test('wrapper non-record and non-canonical gates come first as-is', () => {
    for (const bad of [null, [], 'result', 5, true]) {
      expect(capture(() => validateResearchResult(bad))).toEqual({
        message: 'ResearchResult must be a plain object',
        code: SCHEMA,
      });
    }

    expect(capture(() => validateResearchResult({ ...makeResult(), findings: corruptFunctionMember() }))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });
  });

  test('schema identity gate precedes everything else', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.schema = 'ResearchResult/v2';
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult schema invalid', code: DEFAULT });

    // plain equality: a coerced-looking value still fails, and the gate fires before extra-key and density gates
    // (the body skips the digest so the sparse findings fixture survives canonicalization)
    expect(
      capture(() =>
        runResult(
          makeResultBody((r) => {
            r.schema = 'ResearchResult/v1 ';
            r.extra = true;
            r.findings = sparseFindings();
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult schema invalid', code: DEFAULT });
  });

  test('strict key set on the result record', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.extra = true;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult contains unsupported fields', code: SCHEMA });

    // the key gate precedes the result_id gate
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.extra = true;
            r.result_id = 'Bad Id';
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult contains unsupported fields', code: SCHEMA });
  });

  test('missing required keys fail at their own legacy field positions', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            delete r.result_id;
          }),
        ),
      ),
    ).toEqual({ message: 'result_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            delete r.findings;
          }),
        ),
      ),
    ).toEqual({ message: 'findings invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            delete r.question;
          }),
        ),
      ),
    ).toEqual({ message: 'question invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            delete r.readiness;
          }),
        ),
      ),
    ).toEqual({ message: 'readiness invalid', code: DEFAULT });
  });

  test('optional $schema gate rejects any other value', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.$schema = 'https://example.com/schema';
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult metadata is invalid', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.$schema = null;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchResult metadata is invalid', code: SCHEMA });
  });

  test('dense array gates fire for each of the three arrays', () => {
    // sparse fixtures skip the digest: the density gate fires before the digest gate
    expect(capture(() => runResult(makeResultBody((r) => void (r.findings = sparseFindings()))))).toEqual({
      message: 'findings contains sparse holes',
      code: ARRAY,
    });

    expect(
      capture(() =>
        runResult(
          makeResultBody((r) => {
            const rows: CanonicalJsonValue[] = [];

            rows[1] = makeUncertainty();
            r.uncertainties = rows;
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainties contains sparse holes', code: ARRAY });

    expect(
      capture(() =>
        runResult(
          makeResultBody((r) => {
            const rows: CanonicalJsonValue[] = [];

            rows[2] = makeConflict();
            r.conflicts = rows;
          }),
        ),
      ),
    ).toEqual({ message: 'conflicts contains sparse holes', code: ARRAY });

    // density precedes the result_id gate but follows the schema literal gate
    expect(
      capture(() =>
        runResult(
          makeResultBody((r) => {
            r.findings = sparseFindings();
            r.result_id = 'Bad Id';
          }),
        ),
      ),
    ).toEqual({ message: 'findings contains sparse holes', code: ARRAY });
  });

  test('result_id gate precedes the common bindings delegate', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.result_id = 'Bad Id';
          }),
        ),
      ),
    ).toEqual({ message: 'result_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.result_id = 'Bad Id';
            r.work_item_id = '';
          }),
        ),
      ),
    ).toEqual({ message: 'result_id invalid', code: DEFAULT });
  });

  test('common bindings delegate fires before activation and sources', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.work_item_id = '';
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.question = '   ';
          }),
        ),
      ),
    ).toEqual({ message: 'question invalid', code: DEFAULT });

    // the text primitive keeps its sensitive-material privacy gate
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.work_item_id = 'token=abc123456789';
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id contains sensitive material', code: PRIVACY });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.work_item_id = '';
            r.instruction_activation = makeActivation({ risk: 'extreme' });
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });
  });

  test('instruction activation delegate fires after common bindings', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.instruction_activation = makeActivation({ risk: 'extreme' });
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation risk invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.instruction_activation = makeActivation({ use_id: 'Bad Use' });
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation use_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.instruction_activation = makeActivation({ phase: 'bogus' });
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation phase invalid', code: ACTIVATION });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.instruction_activation = makeActivation({ risk: 'extreme' });
            r.source_refs = [];
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation risk invalid', code: DEFAULT });
  });

  test('source refs delegate fires after activation and before the findings block', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [];
          }),
        ),
      ),
    ).toEqual({ message: 'source_refs invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [makeSource({ source_kind: 'bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source_kind invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.source_refs = [];
            r.findings = [makeFinding({ finding_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'source_refs invalid', code: DEFAULT });
  });

  test('findings block gates in legacy order', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = Array.from({ length: 129 }, (_, index) => makeFinding({ finding_id: `finding-${index}` }));
          }),
        ),
      ),
    ).toEqual({ message: 'findings invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = {};
          }),
        ),
      ),
    ).toEqual({ message: 'findings invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = ['finding-1'];
          }),
        ),
      ),
    ).toEqual({ message: 'finding must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ extra: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ finding_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding(), makeFinding()];
          }),
        ),
      ),
    ).toEqual({ message: 'findings contain duplicate finding_id', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ statement: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding statement invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ statement: 'secret token=abc123456789 value' })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding statement contains sensitive material', code: PRIVACY });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ source_ids: [] })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding source_ids invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ source_ids: ['source-1', 'source-1'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding source_ids contains duplicates', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ source_ids: ['unknown-source'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding references unknown source', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ evidence_class: 'Bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding evidence_class invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ evidence_class: 'Runtime' })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding evidence_class requires an attributable canonical receipt', code: PROVENANCE });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ evidence_class: 'Decision' })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding evidence_class requires an attributable canonical receipt', code: PROVENANCE });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ status: 'bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'finding status invalid', code: DEFAULT });

    // the findings block precedes evidence classes
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.findings = [makeFinding({ finding_id: '' })];
            r.evidence_classes = ['Bogus'];
          }),
        ),
      ),
    ).toEqual({ message: 'finding_id invalid', code: DEFAULT });
  });

  test('uncertainties block gates in legacy order', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = Array.from({ length: 65 }, (_, index) =>
              makeUncertainty({ uncertainty_id: `uncertainty-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainties invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = [5];
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainty must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = [makeUncertainty({ extra: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainty contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = [makeUncertainty({ uncertainty_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainty_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = [makeUncertainty(), makeUncertainty()];
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainties contain duplicate uncertainty_id', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = [makeUncertainty({ statement: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainty statement invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = [makeUncertainty({ material: 'yes' })];
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainty material invalid', code: DEFAULT });

    // the uncertainties block precedes conflicts
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.uncertainties = [makeUncertainty({ material: 'yes' })];
            r.conflicts = [makeConflict({ status: 'bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'uncertainty material invalid', code: DEFAULT });
  });

  test('conflicts block gates in legacy order', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = Array.from({ length: 65 }, (_, index) => makeConflict({ conflict_id: `conflict-${index}` }));
          }),
        ),
      ),
    ).toEqual({ message: 'conflicts invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = ['conflict-1'];
          }),
        ),
      ),
    ).toEqual({ message: 'conflict must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = [makeConflict({ extra: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'conflict contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = [makeConflict({ conflict_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'conflict_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = [makeConflict(), makeConflict()];
          }),
        ),
      ),
    ).toEqual({ message: 'conflicts contain duplicate conflict_id', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = [makeConflict({ statement: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'conflict statement invalid', code: DEFAULT });

    // conflicts require at least two source references
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = [makeConflict({ source_ids: ['source-1'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'conflict source_ids invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = [makeConflict({ source_ids: ['source-1', 'unknown-source'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'conflict references unknown source', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.conflicts = [makeConflict({ status: 'bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'conflict status invalid', code: DEFAULT });
  });

  test('evidence classes gates fire after the three blocks', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.evidence_classes = 'Static';
          }),
        ),
      ),
    ).toEqual({ message: 'evidence_classes invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.evidence_classes = ['Code', 'Static', 'Runtime', 'GAP', 'Decision', 'Code'];
          }),
        ),
      ),
    ).toEqual({ message: 'evidence_classes invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.evidence_classes = ['Static', 'Static'];
          }),
        ),
      ),
    ).toEqual({ message: 'evidence_classes contains duplicates', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.evidence_classes = ['Bogus'];
          }),
        ),
      ),
    ).toEqual({ message: 'evidence class invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.evidence_classes = ['Runtime'];
          }),
        ),
      ),
    ).toEqual({ message: 'evidence class requires an attributable canonical receipt', code: PROVENANCE });

    // evidence classes precede the recommendation delegate
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.evidence_classes = ['Bogus'];
            r.options = [];
          }),
        ),
      ),
    ).toEqual({ message: 'evidence class invalid', code: DEFAULT });
  });

  test('recommendation delegate fires before readiness', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.options = [];
          }),
        ),
      ),
    ).toEqual({ message: 'options invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = {
              option_id: 'missing-option',
              rationale: 'Points at an option that does not exist.',
              evidence_refs: ['source-1'],
            };
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation option missing', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.recommendation = {
              option_id: 'research-option',
              rationale: '',
              evidence_refs: ['source-1'],
            };
          }),
        ),
      ),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });

    // recommendation null passes when the options are valid
    expect(
      runResult(
        reDigest(
          makeResult((r) => {
            r.recommendation = null;
          }),
        ),
      ) === undefined,
    ).toBe(true);

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.options = [];
            r.readiness = 'bogus';
          }),
        ),
      ),
    ).toEqual({ message: 'options invalid', code: DEFAULT });
  });

  test('readiness gate fires after recommendation and before completeness', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.readiness = 'bogus';
          }),
        ),
      ),
    ).toEqual({ message: 'readiness invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.readiness = 'bogus';
            r.completeness = makeCompleteness({ status: 'bogus' });
          }),
        ),
      ),
    ).toEqual({ message: 'readiness invalid', code: DEFAULT });
  });

  test('completeness delegate fires after readiness', () => {
    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            r.completeness = makeCompleteness({ status: 'bogus' });
          }),
        ),
      ),
    ).toEqual({ message: 'completeness.status invalid', code: DEFAULT });

    expect(
      capture(() =>
        runResult(
          makeResult((r) => {
            delete r.completeness;
          }),
        ),
      ),
    ).toEqual({ message: 'completeness must be a plain object', code: SCHEMA });
  });

  test('ready trace gate requires the BR/SR/AC bindings', () => {
    expect(
      capture(() =>
        runResult(
          reDigest(
            makeResult((r) => {
              r.readiness = 'ready';
              r.completeness = makeCompleteness({
                status: 'pass',
                answered_questions: ['What must be preserved?'],
                missing_questions: [],
              });
            }),
          ),
        ),
      ),
    ).toEqual({ message: 'ready research requires BR/SR/AC bindings', code: TRACE });

    // the gate passes once the bindings are present
    expect(
      runResult(
        reDigest(
          makeResult((r) => {
            r.readiness = 'ready';
            r.br_ids = ['BR-1'];
            r.sr_ids = ['SR-1'];
            r.ac_ids = ['AC-1'];
            r.completeness = makeCompleteness({
              status: 'pass',
              answered_questions: ['What must be preserved?'],
              missing_questions: [],
            });
          }),
        ),
      ) === undefined,
    ).toBe(true);
  });

  test('digest gates are owned by validateResult and fire last', () => {
    // the digest is assigned after the fixture so the mutation survives digest recomputation
    const invalidDigest = makeResult();

    invalidDigest.digest = 'zz';

    expect(capture(() => runResult(invalidDigest))).toEqual({
      message: 'ResearchResult digest invalid',
      code: DEFAULT,
    });

    const mismatchedDigest = makeResult();

    mismatchedDigest.digest = 'f'.repeat(64);

    expect(capture(() => runResult(mismatchedDigest))).toEqual({
      message: 'ResearchResult digest mismatch',
      code: DIGEST,
    });

    // readiness fires before the digest gates
    const readinessBeforeDigest = makeResult((r) => {
      r.readiness = 'bogus';
    });

    readinessBeforeDigest.digest = 'f'.repeat(64);

    expect(capture(() => runResult(readinessBeforeDigest))).toEqual({
      message: 'readiness invalid',
      code: DEFAULT,
    });
  });
});
