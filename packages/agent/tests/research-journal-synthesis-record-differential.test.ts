import { describe, expect, test } from 'bun:test';
import {
  type JsonRecord,
  validateResearchSynthesis,
  validateSynthesis as runSynthesis,
} from '../src/research-journal-contract.ts';
import {
  capture,
  journalRecords,
  makeBlockedCompleteness as makeCompleteness,
  makeUncertainty,
  sparse,
  makeResultRef,
  makeSynthesisFinding,
} from './helpers/research-journal-records.ts';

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
const { makeActivation, makeSynthesisBody, makeSynthesis } = journalRecords('use-synthesis-harness', 'blocked');

function makeConflict(overrides: JsonRecord = {}): JsonRecord {
  return {
    conflict_id: 'conflict-1',
    statement: 'Two sources disagree about the archive layout.',
    source_refs: ['source-1', 'source-2'],
    status: 'open',
    ...overrides,
  };
}

describe('validateSynthesis legacy golden behaviors', () => {
  function expectFailure(row: JsonRecord, message: string, code: string = DEFAULT) {
    expect(capture(() => runSynthesis(row))).toEqual({ message, code });
  }

  function rejectFields(fields: JsonRecord, message: string, code: string = DEFAULT) {
    const row = makeSynthesis((record) => {
      Object.assign(record, fields);
    });

    expectFailure(row, message, code);
  }

  const tooManyFindings = () =>
    Array.from({ length: 129 }, (_, index) => makeSynthesisFinding({ finding_id: `finding-${index}` }));

  const tooManyUncertainties = () =>
    Array.from({ length: 65 }, (_, index) => makeUncertainty({ uncertainty_id: `uncertainty-${index}` }));

  const tooManyConflicts = () =>
    Array.from({ length: 65 }, (_, index) => makeConflict({ conflict_id: `conflict-${index}` }));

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

    expect(() => runSynthesis(row)).not.toThrow();
  });

  test('wrapper non-record and non-canonical gates come first as-is', () => {
    for (const bad of [null, [], 'synthesis', 5, true]) {
      expect(capture(() => validateResearchSynthesis(bad))).toEqual({
        message: 'ResearchSynthesis must be a plain object',
        code: SCHEMA,
      });
    }

    expect(capture(() => validateResearchSynthesis(Object.assign(makeSynthesis(), { findings: () => 1 })))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });
  });

  test('schema identity gate precedes everything else', () => {
    rejectFields({ schema: 'ResearchSynthesis/v2' }, 'ResearchSynthesis schema invalid');

    // plain equality: a coerced-looking value still fails, and the gate fires before extra-key and density gates
    // (the body skips the digest so the sparse findings fixture survives canonicalization)
    expectFailure(
      makeSynthesisBody((r) => {
        r.schema = 'ResearchSynthesis/v1 ';
        r.extra = true;
        r.findings = sparse(2, makeSynthesisFinding({ finding_id: 'finding-sparse' }));
      }),
      'ResearchSynthesis schema invalid',
    );
  });

  test.each<[string, JsonRecord[], string, string]>([
    [
      'strict key set on the synthesis record',
      [{ extra: true }, { extra: true, bundle_id: 'Bad Id' }],
      'ResearchSynthesis contains unsupported fields',
      SCHEMA,
    ],
    [
      'optional $schema gate rejects any other value',
      [{ $schema: 'https://example.com/schema' }, { $schema: null }],
      'ResearchSynthesis metadata is invalid',
      SCHEMA,
    ],
    [
      'bundle_id gate precedes the common bindings delegate',
      [{ bundle_id: 'Bad Id' }, { bundle_id: 'Bad Id', work_item_id: '' }],
      'bundle_id invalid',
      DEFAULT,
    ],
    [
      'readiness gate fires after recommendation and before completeness',
      [{ readiness: 'bogus' }, { readiness: 'bogus', completeness: makeCompleteness({ status: 'bogus' }) }],
      'readiness invalid',
      DEFAULT,
    ],
  ])('%s', (_title, inputs, message, code) => {
    for (const fields of inputs) rejectFields(fields, message, code);
  });

  test('missing required keys fail at their own legacy field positions', () => {
    for (const [key, message] of [
      ['bundle_id', 'bundle_id invalid'],
      ['findings', 'synthesis findings invalid'],
      ['topic', 'topic invalid'],
      ['readiness', 'readiness invalid'],
    ] as const) {
      const row = makeSynthesis((record) => {
        delete record[key];
      });

      expectFailure(row, message);
    }
  });

  test('dense array gates fire for each of the four arrays', () => {
    // Digest construction rejects sparse arrays before the validator can inspect them.
    const check = (fields: JsonRecord, message: string) => {
      const row = makeSynthesisBody((record) => {
        Object.assign(record, fields);
      });

      expectFailure(row, message, ARRAY);
    };

    check({ result_refs: sparse(1, makeResultRef()) }, 'result_refs contains sparse holes');
    check(
      { findings: sparse(2, makeSynthesisFinding({ finding_id: 'finding-sparse' })) },
      'synthesis findings contains sparse holes',
    );
    check({ uncertainties: sparse(1, makeUncertainty()) }, 'synthesis uncertainties contains sparse holes');
    check({ conflicts: sparse(2, makeConflict()) }, 'synthesis conflicts contains sparse holes');
    check(
      { findings: sparse(2, makeSynthesisFinding({ finding_id: 'finding-sparse' })), bundle_id: 'Bad Id' },
      'synthesis findings contains sparse holes',
    );
  });

  test('common bindings delegate fires before activation and the blocks', () => {
    rejectFields({ work_item_id: '' }, 'work_item_id invalid');
    rejectFields({ topic: '   ' }, 'topic invalid');

    // the text primitive keeps its sensitive-material privacy gate
    rejectFields({ work_item_id: 'token=abc123456789' }, 'work_item_id contains sensitive material', PRIVACY);

    // the pointer primitive keeps its shape and privacy gates
    rejectFields({ pointer: '' }, 'pointer invalid');
    rejectFields({ pointer: '/absolute/path' }, 'pointer unsafe', SECURITY);
    rejectFields({ pointer: 'token=abc123456789' }, 'pointer contains sensitive material', PRIVACY);

    // the date primitive keeps its future-bound gate
    rejectFields(
      { created_at: new Date(Date.now() + 600_000).toISOString() },
      'created_at is in the future',
      TIMESTAMP,
    );
    rejectFields(
      { work_item_id: '', instruction_activation: makeActivation({ risk: 'extreme' }) },
      'work_item_id invalid',
    );
  });

  test('instruction activation delegate fires after common bindings and before the blocks', () => {
    rejectFields(
      { instruction_activation: makeActivation({ risk: 'extreme' }) },
      'research instruction activation risk invalid',
    );
    rejectFields(
      { instruction_activation: makeActivation({ use_id: 'Bad Use' }) },
      'research instruction activation use_id invalid',
    );
    rejectFields(
      { instruction_activation: makeActivation({ phase: 'bogus' }) },
      'research instruction activation phase invalid',
      ACTIVATION,
    );
    rejectFields(
      { instruction_activation: makeActivation({ risk: 'extreme' }), result_refs: [] },
      'research instruction activation risk invalid',
    );
  });

  test('result_refs block gates in legacy order', () => {
    rejectFields({ result_refs: [] }, 'result_refs invalid');
    rejectFields(
      {
        result_refs: Array.from({ length: 65 }, (_, index) =>
          makeResultRef({ result_id: `fixture-research-result-${index}` }),
        ),
      },
      'result_refs invalid',
    );
    rejectFields({ result_refs: ['Bad'] }, 'result_ref must be a plain object', SCHEMA);
    rejectFields({ result_refs: [makeResultRef({ extra: true })] }, 'result_ref contains unsupported fields', SCHEMA);
    rejectFields({ result_refs: [makeResultRef({ result_id: 'Bad Id' })] }, 'result_ref.result_id invalid');
    rejectFields({ result_refs: [makeResultRef(), makeResultRef()] }, 'result_refs contain duplicate result_id');
    rejectFields({ result_refs: [makeResultRef({ digest: 'zz' })] }, 'result_ref.digest invalid');
  });

  test('findings block gates in legacy order', () => {
    const rejectFinding = (fields: JsonRecord, message: string, code: string = DEFAULT) =>
      rejectFields({ findings: [makeSynthesisFinding(fields)] }, message, code);

    rejectFields({ findings: tooManyFindings() }, 'synthesis findings invalid');
    rejectFields({ findings: [1] }, 'synthesis finding must be a plain object', SCHEMA);
    rejectFinding({ extra: true }, 'synthesis finding contains unsupported fields', SCHEMA);
    rejectFinding({ finding_id: '' }, 'synthesis finding_id invalid');
    rejectFinding({ finding_id: 'x'.repeat(257) }, 'synthesis finding_id invalid');
    rejectFinding({ statement: '' }, 'synthesis finding statement invalid');
    rejectFinding({ statement: 'line\nbreak' }, 'synthesis finding statement invalid');
    rejectFinding(
      { statement: 'token=abc123456789' },
      'synthesis finding statement contains sensitive material',
      PRIVACY,
    );
    rejectFinding({ source_refs: [] }, 'synthesis source_refs invalid');
    rejectFinding({ source_refs: ['source-1', 'source-1'] }, 'synthesis source_refs contains duplicates');
    rejectFinding({ evidence_class: 'Bogus' }, 'synthesis evidence class invalid');

    // the provenance gate rejects the unattributable classes only
    rejectFinding(
      { evidence_class: 'Runtime' },
      'synthesis evidence class requires an attributable canonical receipt',
      PROVENANCE,
    );
    rejectFinding({ status: 'bogus' }, 'synthesis finding status invalid');
    rejectFields(
      { findings: [makeSynthesisFinding(), makeSynthesisFinding()] },
      'synthesis findings contain duplicate finding_id',
    );
  });

  test('uncertainties block gates in legacy order', () => {
    const rejectUncertainty = (fields: JsonRecord, message: string, code: string = DEFAULT) =>
      rejectFields({ uncertainties: [makeUncertainty(fields)] }, message, code);

    rejectFields({ uncertainties: tooManyUncertainties() }, 'synthesis uncertainties invalid');
    rejectFields({ uncertainties: ['Bad'] }, 'synthesis uncertainty must be a plain object', SCHEMA);
    rejectUncertainty({ extra: true }, 'synthesis uncertainty contains unsupported fields', SCHEMA);
    rejectUncertainty({ uncertainty_id: '' }, 'synthesis uncertainty_id invalid');
    rejectFields(
      { uncertainties: [makeUncertainty(), makeUncertainty()] },
      'synthesis uncertainties contain duplicate uncertainty_id',
    );
    rejectUncertainty({ statement: '' }, 'synthesis uncertainty statement invalid');
    rejectUncertainty({ material: 'yes' }, 'synthesis uncertainty material invalid');

    expectFailure(
      makeSynthesis((r) => {
        const uncertainty = makeUncertainty();

        delete uncertainty.material;
        r.uncertainties = [uncertainty];
      }),
      'synthesis uncertainty material invalid',
    );
  });

  test('conflicts block gates in legacy order', () => {
    const rejectConflict = (fields: JsonRecord, message: string, code: string = DEFAULT) =>
      rejectFields({ conflicts: [makeConflict(fields)] }, message, code);

    rejectFields({ conflicts: tooManyConflicts() }, 'synthesis conflicts invalid');
    rejectFields({ conflicts: [1] }, 'synthesis conflict must be a plain object', SCHEMA);
    rejectConflict({ extra: true }, 'synthesis conflict contains unsupported fields', SCHEMA);
    rejectConflict({ conflict_id: '' }, 'synthesis conflict_id invalid');
    rejectFields({ conflicts: [makeConflict(), makeConflict()] }, 'synthesis conflicts contain duplicate conflict_id');
    rejectConflict({ statement: '' }, 'synthesis conflict statement invalid');

    // the conflict source_refs bound is a minimum of two
    rejectConflict({ source_refs: ['source-1'] }, 'synthesis source_refs invalid');
    rejectConflict({ source_refs: ['source-1', 'source-1'] }, 'synthesis source_refs contains duplicates');
    rejectConflict({ status: 'bogus' }, 'synthesis conflict status invalid');
  });

  test('sub-validator precedence holds across blocks on multi-corrupt inputs', () => {
    // the refs block fires before the findings bound check
    rejectFields({ result_refs: ['Bad'], findings: tooManyFindings() }, 'result_ref must be a plain object', SCHEMA);

    // the findings block fires before the uncertainties bound check
    rejectFields(
      { findings: [makeSynthesisFinding({ finding_id: '' })], uncertainties: tooManyUncertainties() },
      'synthesis finding_id invalid',
    );

    // the uncertainties block fires before the conflicts bound check
    rejectFields(
      { uncertainties: [makeUncertainty({ material: 'yes' })], conflicts: tooManyConflicts() },
      'synthesis uncertainty material invalid',
    );

    // bound checks fire in array order when both bounds break
    rejectFields({ findings: tooManyFindings(), uncertainties: tooManyUncertainties() }, 'synthesis findings invalid');

    // the refs bound fires before the findings block
    rejectFields({ result_refs: [], findings: [makeSynthesisFinding({ finding_id: '' })] }, 'result_refs invalid');

    // the delegates fire before every block
    rejectFields({ work_item_id: '', result_refs: ['Bad'] }, 'work_item_id invalid');
    rejectFields(
      { instruction_activation: makeActivation({ risk: 'extreme' }), result_refs: ['Bad'] },
      'research instruction activation risk invalid',
    );
  });

  test('recommendation delegate fires before readiness', () => {
    rejectFields({ options: [] }, 'options invalid');
    rejectFields(
      {
        recommendation: {
          option_id: 'missing-option',
          rationale: 'Points at an option that does not exist.',
          evidence_refs: ['source-1'],
        },
      },
      'recommendation option missing',
    );
    rejectFields(
      {
        recommendation: {
          option_id: 'research-option',
          rationale: '',
          evidence_refs: ['source-1'],
        },
      },
      'recommendation rationale invalid',
    );

    const noRecommendation = makeSynthesis((row) => {
      row.recommendation = null;
    });

    expect(runSynthesis(noRecommendation) === undefined).toBe(true);
    rejectFields({ options: [], readiness: 'bogus' }, 'options invalid');
  });

  test('completeness delegate fires after readiness', () => {
    rejectFields({ completeness: makeCompleteness({ status: 'bogus' }) }, 'completeness.status invalid');

    expectFailure(
      makeSynthesis((r) => {
        delete r.completeness;
      }),
      'completeness must be a plain object',
      SCHEMA,
    );
  });

  test('ready trace gate requires the BR/SR/AC bindings', () => {
    const ready = (bindings: JsonRecord) =>
      makeSynthesis((row) => {
        row.readiness = 'ready';
        Object.assign(row, bindings);
        row.completeness = makeCompleteness({
          status: 'pass',
          answered_questions: ['What must be preserved?'],
          missing_questions: [],
        });
      });

    expectFailure(ready({}), 'ready research requires BR/SR/AC bindings', TRACE);
    const bound = ready({ br_ids: ['BR-1'], sr_ids: ['SR-1'], ac_ids: ['AC-1'] });
    expect(runSynthesis(bound) === undefined).toBe(true);
  });

  test('digest gates are owned by validateSynthesis and fire last', () => {
    // the digest is assigned after the fixture so the mutation survives digest recomputation
    const invalidDigest = makeSynthesis();

    invalidDigest.digest = 'zz';
    expectFailure(invalidDigest, 'ResearchSynthesis digest invalid', DEFAULT);

    const mismatchedDigest = makeSynthesis();

    mismatchedDigest.digest = 'f'.repeat(64);
    expectFailure(mismatchedDigest, 'ResearchSynthesis digest mismatch', DIGEST);

    // readiness fires before the digest gates
    const readinessBeforeDigest = makeSynthesis((r) => {
      r.readiness = 'bogus';
    });

    readinessBeforeDigest.digest = 'f'.repeat(64);
    expectFailure(readinessBeforeDigest, 'readiness invalid', DEFAULT);
  });
});
