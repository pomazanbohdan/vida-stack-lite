/* oxlint-disable anti-slop/no-known-value-widening -- golden fixture rows are deliberately corruptible shape carriers */
import { describe, expect, test } from 'bun:test';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import {
  recordDigest,
  validateResearchSynthesis,
  validateSynthesis,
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
const TIMESTAMP = 'GAP-RESEARCH-DECISION-TIMESTAMP-001';
const SECURITY = 'GAP-RESEARCH-DECISION-SECURITY-001';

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
    use_id: 'use-synthesis-harness',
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

function makeResultRef(overrides: JsonRecord = {}): JsonRecord {
  return {
    result_id: 'fixture-research-result',
    digest: 'a'.repeat(64),
    ...overrides,
  };
}

function makeSynthesisFinding(overrides: JsonRecord = {}): JsonRecord {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    source_refs: ['source-1'],
    evidence_class: 'Static',
    status: 'confirmed',
    ...overrides,
  };
}

function makeSynthesisUncertainty(overrides: JsonRecord = {}): JsonRecord {
  return {
    uncertainty_id: 'uncertainty-1',
    statement: 'The legacy export path is unproven.',
    material: false,
    ...overrides,
  };
}

function makeSynthesisConflict(overrides: JsonRecord = {}): JsonRecord {
  return {
    conflict_id: 'conflict-1',
    statement: 'Two sources disagree about the archive layout.',
    source_refs: ['source-1', 'source-2'],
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

// Producer: canonical ResearchSynthesis body row; mutations below corrupt it while staying JSON-typed.
function makeSynthesisBody(mutate?: (row: JsonRecord) => void): JsonRecord {
  const stamp = timestamp();

  const body: JsonRecord = {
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

function makeSynthesis(mutate?: (row: JsonRecord) => void): JsonRecord {
  const body = makeSynthesisBody(mutate);

  return { ...body, digest: recordDigest(body) };
}

// recomputes the synthesis digest over the mutated row so success-path tests reach the field under test
function reDigest(row: JsonRecord): JsonRecord {
  const base = { ...row };

  delete base.digest;
  row.digest = recordDigest(base);

  return row;
}

// validateSynthesis is exported and receives the caller's JsonRecord; the harness corrupts canonical rows
function runSynthesis(row: JsonRecord): void {
  validateSynthesis(row);
}

// Corrupt-value factory: a deliberately non-canonical member value pinning the structuredJsonValue rejection gate.
function corruptFunctionMember(): CanonicalJsonValue {
  // SAFETY: the function value is the non-canonical member this suite pins; the validator rejects it via structuredJsonValue.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- deliberate non-canonical member (see SAFETY above); double assertion is the only TS-legal route past the CanonicalJsonValue union.
  return (() => 1) as unknown as CanonicalJsonValue;
}

function sparseSynthesisFindings(): CanonicalJsonValue[] {
  const rows: CanonicalJsonValue[] = [];

  rows[2] = makeSynthesisFinding({ finding_id: 'finding-sparse' });

  return rows;
}

describe('validateSynthesis legacy golden behaviors', () => {
  test('valid synthesis passes through and does not mutate the record', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => runSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('$schema digest coverage passes when the canonical URI is present', () => {
    const row = makeSynthesis((r) => {
      r.$schema = 'https://json-schema.org/draft/2020-12/schema';
    });

    expect(() => runSynthesis(reDigest(row))).not.toThrow();
  });

  test('wrapper non-record and non-canonical gates come first as-is', () => {
    for (const bad of [null, [], 'synthesis', 5, true]) {
      expect(capture(() => validateResearchSynthesis(bad))).toEqual({
        message: 'ResearchSynthesis must be a plain object',
        code: SCHEMA,
      });
    }

    expect(capture(() => validateResearchSynthesis({ ...makeSynthesis(), findings: corruptFunctionMember() }))).toEqual(
      {
        message: 'non-JSON value cannot be structured as a JSON value',
        code: '',
      },
    );
  });

  test('schema identity gate precedes everything else', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.schema = 'ResearchSynthesis/v2';
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis schema invalid', code: DEFAULT });

    // plain equality: a coerced-looking value still fails, and the gate fires before extra-key and density gates
    // (the body skips the digest so the sparse findings fixture survives canonicalization)
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesisBody((r) => {
            r.schema = 'ResearchSynthesis/v1 ';
            r.extra = true;
            r.findings = sparseSynthesisFindings();
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis schema invalid', code: DEFAULT });
  });

  test('strict key set on the synthesis record', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.extra = true;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis contains unsupported fields', code: SCHEMA });

    // the key gate precedes the bundle_id gate
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.extra = true;
            r.bundle_id = 'Bad Id';
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis contains unsupported fields', code: SCHEMA });
  });

  test('missing required keys fail at their own legacy field positions', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            delete r.bundle_id;
          }),
        ),
      ),
    ).toEqual({ message: 'bundle_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            delete r.findings;
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis findings invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            delete r.topic;
          }),
        ),
      ),
    ).toEqual({ message: 'topic invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            delete r.readiness;
          }),
        ),
      ),
    ).toEqual({ message: 'readiness invalid', code: DEFAULT });
  });

  test('optional $schema gate rejects any other value', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.$schema = 'https://example.com/schema';
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis metadata is invalid', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.$schema = null;
          }),
        ),
      ),
    ).toEqual({ message: 'ResearchSynthesis metadata is invalid', code: SCHEMA });
  });

  test('dense array gates fire for each of the four arrays', () => {
    // sparse fixtures skip the digest: the density gate fires before the digest gate
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesisBody((r) => {
            const rows: CanonicalJsonValue[] = [];

            rows[1] = makeResultRef();
            r.result_refs = rows;
          }),
        ),
      ),
    ).toEqual({ message: 'result_refs contains sparse holes', code: ARRAY });

    expect(
      capture(() => runSynthesis(makeSynthesisBody((r) => void (r.findings = sparseSynthesisFindings())))),
    ).toEqual({
      message: 'synthesis findings contains sparse holes',
      code: ARRAY,
    });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesisBody((r) => {
            const rows: CanonicalJsonValue[] = [];

            rows[1] = makeSynthesisUncertainty();
            r.uncertainties = rows;
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainties contains sparse holes', code: ARRAY });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesisBody((r) => {
            const rows: CanonicalJsonValue[] = [];

            rows[2] = makeSynthesisConflict();
            r.conflicts = rows;
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflicts contains sparse holes', code: ARRAY });

    // density precedes the bundle_id gate but follows the schema literal gate
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesisBody((r) => {
            r.findings = sparseSynthesisFindings();
            r.bundle_id = 'Bad Id';
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis findings contains sparse holes', code: ARRAY });
  });

  test('bundle_id gate precedes the common bindings delegate', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.bundle_id = 'Bad Id';
          }),
        ),
      ),
    ).toEqual({ message: 'bundle_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.bundle_id = 'Bad Id';
            r.work_item_id = '';
          }),
        ),
      ),
    ).toEqual({ message: 'bundle_id invalid', code: DEFAULT });
  });

  test('common bindings delegate fires before activation and the blocks', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.work_item_id = '';
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.topic = '   ';
          }),
        ),
      ),
    ).toEqual({ message: 'topic invalid', code: DEFAULT });

    // the text primitive keeps its sensitive-material privacy gate
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.work_item_id = 'token=abc123456789';
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id contains sensitive material', code: PRIVACY });

    // the pointer primitive keeps its shape and privacy gates
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.pointer = '';
          }),
        ),
      ),
    ).toEqual({ message: 'pointer invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.pointer = '/absolute/path';
          }),
        ),
      ),
    ).toEqual({ message: 'pointer unsafe', code: SECURITY });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.pointer = 'token=abc123456789';
          }),
        ),
      ),
    ).toEqual({ message: 'pointer contains sensitive material', code: PRIVACY });

    // the date primitive keeps its future-bound gate
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.created_at = new Date(Date.now() + 600_000).toISOString();
          }),
        ),
      ),
    ).toEqual({ message: 'created_at is in the future', code: TIMESTAMP });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.work_item_id = '';
            r.instruction_activation = makeActivation({ risk: 'extreme' });
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });
  });

  test('instruction activation delegate fires after common bindings and before the blocks', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.instruction_activation = makeActivation({ risk: 'extreme' });
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation risk invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.instruction_activation = makeActivation({ use_id: 'Bad Use' });
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation use_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.instruction_activation = makeActivation({ phase: 'bogus' });
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation phase invalid', code: ACTIVATION });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.instruction_activation = makeActivation({ risk: 'extreme' });
            r.result_refs = [];
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation risk invalid', code: DEFAULT });
  });

  test('result_refs block gates in legacy order', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = [];
          }),
        ),
      ),
    ).toEqual({ message: 'result_refs invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = Array.from({ length: 65 }, (_, index) =>
              makeResultRef({ result_id: `fixture-research-result-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'result_refs invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = ['Bad'];
          }),
        ),
      ),
    ).toEqual({ message: 'result_ref must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = [makeResultRef({ extra: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'result_ref contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = [makeResultRef({ result_id: 'Bad Id' })];
          }),
        ),
      ),
    ).toEqual({ message: 'result_ref.result_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = [makeResultRef(), makeResultRef()];
          }),
        ),
      ),
    ).toEqual({ message: 'result_refs contain duplicate result_id', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = [makeResultRef({ digest: 'zz' })];
          }),
        ),
      ),
    ).toEqual({ message: 'result_ref.digest invalid', code: DEFAULT });
  });

  test('findings block gates in legacy order', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = Array.from({ length: 129 }, (_, index) =>
              makeSynthesisFinding({ finding_id: `finding-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis findings invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [1];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ extra: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ finding_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ finding_id: 'x'.repeat(257) })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ statement: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding statement invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ statement: 'line\nbreak' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding statement invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ statement: 'token=abc123456789' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding statement contains sensitive material', code: PRIVACY });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ source_refs: [] })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis source_refs invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ source_refs: ['source-1', 'source-1'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis source_refs contains duplicates', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ evidence_class: 'Bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis evidence class invalid', code: DEFAULT });

    // the provenance gate rejects the unattributable classes only
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ evidence_class: 'Runtime' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis evidence class requires an attributable canonical receipt', code: PROVENANCE });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ status: 'bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding status invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding(), makeSynthesisFinding()];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis findings contain duplicate finding_id', code: DEFAULT });
  });

  test('uncertainties block gates in legacy order', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = Array.from({ length: 65 }, (_, index) =>
              makeSynthesisUncertainty({ uncertainty_id: `uncertainty-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainties invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = ['Bad'];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainty must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = [makeSynthesisUncertainty({ extra: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainty contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = [makeSynthesisUncertainty({ uncertainty_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainty_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = [makeSynthesisUncertainty(), makeSynthesisUncertainty()];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainties contain duplicate uncertainty_id', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = [makeSynthesisUncertainty({ statement: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainty statement invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = [makeSynthesisUncertainty({ material: 'yes' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainty material invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            const uncertainty = makeSynthesisUncertainty();

            delete uncertainty.material;
            r.uncertainties = [uncertainty];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainty material invalid', code: DEFAULT });
  });

  test('conflicts block gates in legacy order', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = Array.from({ length: 65 }, (_, index) =>
              makeSynthesisConflict({ conflict_id: `conflict-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflicts invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [1];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflict must be a plain object', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict({ extra: true })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflict contains unsupported fields', code: SCHEMA });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict({ conflict_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflict_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict(), makeSynthesisConflict()];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflicts contain duplicate conflict_id', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict({ statement: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflict statement invalid', code: DEFAULT });

    // the conflict source_refs bound is a minimum of two
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict({ source_refs: ['source-1'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis source_refs invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict({ source_refs: ['source-1', 'source-1'] })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis source_refs contains duplicates', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.conflicts = [makeSynthesisConflict({ status: 'bogus' })];
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis conflict status invalid', code: DEFAULT });
  });

  test('sub-validator precedence holds across blocks on multi-corrupt inputs', () => {
    // the refs block fires before the findings bound check
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = ['Bad'];
            r.findings = Array.from({ length: 129 }, (_, index) =>
              makeSynthesisFinding({ finding_id: `finding-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'result_ref must be a plain object', code: SCHEMA });

    // the findings block fires before the uncertainties bound check
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = [makeSynthesisFinding({ finding_id: '' })];
            r.uncertainties = Array.from({ length: 65 }, (_, index) =>
              makeSynthesisUncertainty({ uncertainty_id: `uncertainty-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis finding_id invalid', code: DEFAULT });

    // the uncertainties block fires before the conflicts bound check
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.uncertainties = [makeSynthesisUncertainty({ material: 'yes' })];
            r.conflicts = Array.from({ length: 65 }, (_, index) =>
              makeSynthesisConflict({ conflict_id: `conflict-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis uncertainty material invalid', code: DEFAULT });

    // bound checks fire in array order when both bounds break
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.findings = Array.from({ length: 129 }, (_, index) =>
              makeSynthesisFinding({ finding_id: `finding-${index}` }),
            );
            r.uncertainties = Array.from({ length: 65 }, (_, index) =>
              makeSynthesisUncertainty({ uncertainty_id: `uncertainty-${index}` }),
            );
          }),
        ),
      ),
    ).toEqual({ message: 'synthesis findings invalid', code: DEFAULT });

    // the refs bound fires before the findings block
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.result_refs = [];
            r.findings = [makeSynthesisFinding({ finding_id: '' })];
          }),
        ),
      ),
    ).toEqual({ message: 'result_refs invalid', code: DEFAULT });

    // the delegates fire before every block
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.work_item_id = '';
            r.result_refs = ['Bad'];
          }),
        ),
      ),
    ).toEqual({ message: 'work_item_id invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.instruction_activation = makeActivation({ risk: 'extreme' });
            r.result_refs = ['Bad'];
          }),
        ),
      ),
    ).toEqual({ message: 'research instruction activation risk invalid', code: DEFAULT });
  });

  test('recommendation delegate fires before readiness', () => {
    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            r.options = [];
          }),
        ),
      ),
    ).toEqual({ message: 'options invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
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
        runSynthesis(
          makeSynthesis((r) => {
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
      runSynthesis(
        reDigest(
          makeSynthesis((r) => {
            r.recommendation = null;
          }),
        ),
      ) === undefined,
    ).toBe(true);

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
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
        runSynthesis(
          makeSynthesis((r) => {
            r.readiness = 'bogus';
          }),
        ),
      ),
    ).toEqual({ message: 'readiness invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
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
        runSynthesis(
          makeSynthesis((r) => {
            r.completeness = makeCompleteness({ status: 'bogus' });
          }),
        ),
      ),
    ).toEqual({ message: 'completeness.status invalid', code: DEFAULT });

    expect(
      capture(() =>
        runSynthesis(
          makeSynthesis((r) => {
            delete r.completeness;
          }),
        ),
      ),
    ).toEqual({ message: 'completeness must be a plain object', code: SCHEMA });
  });

  test('ready trace gate requires the BR/SR/AC bindings', () => {
    expect(
      capture(() =>
        runSynthesis(
          reDigest(
            makeSynthesis((r) => {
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
      runSynthesis(
        reDigest(
          makeSynthesis((r) => {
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

  test('digest gates are owned by validateSynthesis and fire last', () => {
    // the digest is assigned after the fixture so the mutation survives digest recomputation
    const invalidDigest = makeSynthesis();

    invalidDigest.digest = 'zz';

    expect(capture(() => runSynthesis(invalidDigest))).toEqual({
      message: 'ResearchSynthesis digest invalid',
      code: DEFAULT,
    });

    const mismatchedDigest = makeSynthesis();

    mismatchedDigest.digest = 'f'.repeat(64);

    expect(capture(() => runSynthesis(mismatchedDigest))).toEqual({
      message: 'ResearchSynthesis digest mismatch',
      code: DIGEST,
    });

    // readiness fires before the digest gates
    const readinessBeforeDigest = makeSynthesis((r) => {
      r.readiness = 'bogus';
    });

    readinessBeforeDigest.digest = 'f'.repeat(64);

    expect(capture(() => runSynthesis(readinessBeforeDigest))).toEqual({
      message: 'readiness invalid',
      code: DEFAULT,
    });
  });
});
