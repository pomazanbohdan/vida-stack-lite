import { describe, expect, test } from 'bun:test';
import {
  type JsonRecord,
  validateResearchResult,
  validateResult as runResult,
} from '../src/research-journal-contract.ts';
import {
  capture,
  journalRecords,
  makeBlockedCompleteness as makeCompleteness,
  makeUncertainty,
  sparse,
  makeFinding,
  makeSource,
  withJournalDigest,
} from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const ARRAY = 'GAP-RESEARCH-DECISION-ARRAY-001';
const DIGEST = 'GAP-RESEARCH-DECISION-DIGEST-001';
const TRACE = 'GAP-RESEARCH-TRACE-001';
const PROVENANCE = 'GAP-RESEARCH-EVIDENCE-PROVENANCE-001';
const ACTIVATION = 'GAP-RESEARCH-ACTIVATION-001';
const { makeActivation, makeResultBody: baseResult } = journalRecords('use-result-harness', 'blocked');

function makeConflict(overrides: JsonRecord = {}): JsonRecord {
  return {
    conflict_id: 'conflict-1',
    statement: 'Two sources disagree about the archive layout.',
    source_ids: ['source-1', 'source-2'],
    status: 'open',
    ...overrides,
  };
}

function makeResultBody(mutate?: (row: JsonRecord) => void) {
  const row = baseResult();
  row.source_refs = [
    makeSource(),
    makeSource({
      source_id: 'source-2',
      locator: 'repository://other/source',
      title: 'Other source',
      claim: 'The other source corroborates the current format.',
    }),
  ];
  mutate?.(row);

  return row;
}

function makeResult(mutate?: (row: JsonRecord) => void) {
  return withJournalDigest(makeResultBody(mutate));
}

describe('validateResult legacy golden behaviors', () => {
  function expectFailure(fields: JsonRecord, message: string, code: string = DEFAULT) {
    const row = makeResult((record) => {
      Object.assign(record, fields);
    });

    expect(capture(() => runResult(row))).toEqual({ message, code });
  }

  function expectMissing(field: string, message: string, code: string = DEFAULT) {
    const row = makeResult((record) => {
      delete record[field];
    });

    expect(capture(() => runResult(row))).toEqual({ message, code });
  }

  function expectSparse(fields: JsonRecord, message: string, code: string = ARRAY) {
    // Skip digest computation because canonicalization rejects sparse arrays before validation.
    const row = makeResultBody((record) => {
      Object.assign(record, fields);
    });

    expect(capture(() => runResult(row))).toEqual({ message, code });
  }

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

    expect(() => runResult(row)).not.toThrow();
  });

  test('wrapper non-record and non-canonical gates come first as-is', () => {
    for (const bad of [null, [], 'result', 5, true]) {
      expect(capture(() => validateResearchResult(bad))).toEqual({
        message: 'ResearchResult must be a plain object',
        code: SCHEMA,
      });
    }

    expect(capture(() => validateResearchResult(Object.assign(makeResult(), { findings: () => 1 })))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });
  });

  test('schema identity gate precedes everything else', () => {
    expectFailure({ schema: 'ResearchResult/v2' }, 'ResearchResult schema invalid');
    expectSparse(
      { schema: 'ResearchResult/v1 ', extra: true, findings: sparse(2, makeFinding({ finding_id: 'finding-sparse' })) },
      'ResearchResult schema invalid',
      DEFAULT,
    );
  });

  test.each<[string, JsonRecord, JsonRecord, string, string]>([
    [
      'strict key set on the result record',
      { extra: true },
      { result_id: 'Bad Id' },
      'ResearchResult contains unsupported fields',
      SCHEMA,
    ],
    [
      'result_id gate precedes the common bindings delegate',
      { result_id: 'Bad Id' },
      { work_item_id: '' },
      'result_id invalid',
      DEFAULT,
    ],
  ])('%s', (_title, invalid, laterFailure, message, code) => {
    expectFailure(invalid, message, code);
    expectFailure({ ...invalid, ...laterFailure }, message, code);
  });

  test('missing required keys fail at their own legacy field positions', () => {
    expectMissing('result_id', 'result_id invalid');
    expectMissing('findings', 'findings invalid');
    expectMissing('question', 'question invalid');
    expectMissing('readiness', 'readiness invalid');
  });

  test('optional $schema gate rejects any other value', () => {
    expectFailure({ $schema: 'https://example.com/schema' }, 'ResearchResult metadata is invalid', SCHEMA);
    expectFailure({ $schema: null }, 'ResearchResult metadata is invalid', SCHEMA);
  });

  test('dense array gates fire for each of the three arrays', () => {
    const uncertainties = sparse(1, makeUncertainty());
    const conflicts = sparse(2, makeConflict());

    expectSparse(
      { findings: sparse(2, makeFinding({ finding_id: 'finding-sparse' })) },
      'findings contains sparse holes',
    );
    expectSparse({ uncertainties }, 'uncertainties contains sparse holes');
    expectSparse({ conflicts }, 'conflicts contains sparse holes');
    expectSparse(
      { findings: sparse(2, makeFinding({ finding_id: 'finding-sparse' })), result_id: 'Bad Id' },
      'findings contains sparse holes',
    );
  });

  test('common bindings delegate fires before activation and sources', () => {
    expectFailure({ work_item_id: '' }, 'work_item_id invalid');
    expectFailure({ question: '   ' }, 'question invalid');

    // the text primitive keeps its sensitive-material privacy gate
    expectFailure({ work_item_id: 'token=abc123456789' }, 'work_item_id contains sensitive material', PRIVACY);
    expectFailure(
      { work_item_id: '', instruction_activation: makeActivation({ risk: 'extreme' }) },
      'work_item_id invalid',
    );
  });

  test('instruction activation delegate fires after common bindings', () => {
    expectFailure(
      { instruction_activation: makeActivation({ risk: 'extreme' }) },
      'research instruction activation risk invalid',
    );
    expectFailure(
      { instruction_activation: makeActivation({ use_id: 'Bad Use' }) },
      'research instruction activation use_id invalid',
    );
    expectFailure(
      { instruction_activation: makeActivation({ phase: 'bogus' }) },
      'research instruction activation phase invalid',
      ACTIVATION,
    );
    expectFailure(
      { instruction_activation: makeActivation({ risk: 'extreme' }), source_refs: [] },
      'research instruction activation risk invalid',
    );
  });

  test('source refs delegate fires after activation and before the findings block', () => {
    expectFailure({ source_refs: [] }, 'source_refs invalid');
    expectFailure({ source_refs: [makeSource({ source_kind: 'bogus' })] }, 'source_kind invalid');
    expectFailure({ source_refs: [], findings: [makeFinding({ finding_id: '' })] }, 'source_refs invalid');
  });

  test('findings block gates in legacy order', () => {
    expectFailure(
      { findings: Array.from({ length: 129 }, (_, index) => makeFinding({ finding_id: `finding-${index}` })) },
      'findings invalid',
    );
    expectFailure({ findings: {} }, 'findings invalid');
    expectFailure({ findings: ['finding-1'] }, 'finding must be a plain object', SCHEMA);
    expectFailure({ findings: [makeFinding({ extra: true })] }, 'finding contains unsupported fields', SCHEMA);
    expectFailure({ findings: [makeFinding({ finding_id: '' })] }, 'finding_id invalid');
    expectFailure({ findings: [makeFinding(), makeFinding()] }, 'findings contain duplicate finding_id');
    expectFailure({ findings: [makeFinding({ statement: '' })] }, 'finding statement invalid');
    expectFailure(
      { findings: [makeFinding({ statement: 'secret token=abc123456789 value' })] },
      'finding statement contains sensitive material',
      PRIVACY,
    );
    expectFailure({ findings: [makeFinding({ source_ids: [] })] }, 'finding source_ids invalid');
    expectFailure(
      { findings: [makeFinding({ source_ids: ['source-1', 'source-1'] })] },
      'finding source_ids contains duplicates',
    );
    expectFailure({ findings: [makeFinding({ source_ids: ['unknown-source'] })] }, 'finding references unknown source');
    expectFailure({ findings: [makeFinding({ evidence_class: 'Bogus' })] }, 'finding evidence_class invalid');
    expectFailure(
      { findings: [makeFinding({ evidence_class: 'Runtime' })] },
      'finding evidence_class requires an attributable canonical receipt',
      PROVENANCE,
    );
    expectFailure(
      { findings: [makeFinding({ evidence_class: 'Decision' })] },
      'finding evidence_class requires an attributable canonical receipt',
      PROVENANCE,
    );
    expectFailure({ findings: [makeFinding({ status: 'bogus' })] }, 'finding status invalid');

    // the findings block precedes evidence classes
    expectFailure({ findings: [makeFinding({ finding_id: '' })], evidence_classes: ['Bogus'] }, 'finding_id invalid');
  });

  test('uncertainties block gates in legacy order', () => {
    expectFailure(
      {
        uncertainties: Array.from({ length: 65 }, (_, index) =>
          makeUncertainty({ uncertainty_id: `uncertainty-${index}` }),
        ),
      },
      'uncertainties invalid',
    );
    expectFailure({ uncertainties: [5] }, 'uncertainty must be a plain object', SCHEMA);
    expectFailure(
      { uncertainties: [makeUncertainty({ extra: true })] },
      'uncertainty contains unsupported fields',
      SCHEMA,
    );
    expectFailure({ uncertainties: [makeUncertainty({ uncertainty_id: '' })] }, 'uncertainty_id invalid');
    expectFailure(
      { uncertainties: [makeUncertainty(), makeUncertainty()] },
      'uncertainties contain duplicate uncertainty_id',
    );
    expectFailure({ uncertainties: [makeUncertainty({ statement: '' })] }, 'uncertainty statement invalid');
    expectFailure({ uncertainties: [makeUncertainty({ material: 'yes' })] }, 'uncertainty material invalid');

    // the uncertainties block precedes conflicts
    expectFailure(
      { uncertainties: [makeUncertainty({ material: 'yes' })], conflicts: [makeConflict({ status: 'bogus' })] },
      'uncertainty material invalid',
    );
  });

  test('conflicts block gates in legacy order', () => {
    expectFailure(
      { conflicts: Array.from({ length: 65 }, (_, index) => makeConflict({ conflict_id: `conflict-${index}` })) },
      'conflicts invalid',
    );
    expectFailure({ conflicts: ['conflict-1'] }, 'conflict must be a plain object', SCHEMA);
    expectFailure({ conflicts: [makeConflict({ extra: true })] }, 'conflict contains unsupported fields', SCHEMA);
    expectFailure({ conflicts: [makeConflict({ conflict_id: '' })] }, 'conflict_id invalid');
    expectFailure({ conflicts: [makeConflict(), makeConflict()] }, 'conflicts contain duplicate conflict_id');
    expectFailure({ conflicts: [makeConflict({ statement: '' })] }, 'conflict statement invalid');

    // conflicts require at least two source references
    expectFailure({ conflicts: [makeConflict({ source_ids: ['source-1'] })] }, 'conflict source_ids invalid');
    expectFailure(
      { conflicts: [makeConflict({ source_ids: ['source-1', 'unknown-source'] })] },
      'conflict references unknown source',
    );
    expectFailure({ conflicts: [makeConflict({ status: 'bogus' })] }, 'conflict status invalid');
  });

  test('evidence classes gates fire after the three blocks', () => {
    expectFailure({ evidence_classes: 'Static' }, 'evidence_classes invalid');
    expectFailure(
      { evidence_classes: ['Code', 'Static', 'Runtime', 'GAP', 'Decision', 'Code'] },
      'evidence_classes invalid',
    );
    expectFailure({ evidence_classes: ['Static', 'Static'] }, 'evidence_classes contains duplicates');
    expectFailure({ evidence_classes: ['Bogus'] }, 'evidence class invalid');
    expectFailure(
      { evidence_classes: ['Runtime'] },
      'evidence class requires an attributable canonical receipt',
      PROVENANCE,
    );

    // evidence classes precede the recommendation delegate
    expectFailure({ evidence_classes: ['Bogus'], options: [] }, 'evidence class invalid');
  });

  test('recommendation delegate fires before readiness', () => {
    expectFailure({ options: [] }, 'options invalid');
    expectFailure(
      {
        recommendation: {
          option_id: 'missing-option',
          rationale: 'Points at an option that does not exist.',
          evidence_refs: ['source-1'],
        },
      },
      'recommendation option missing',
    );
    expectFailure(
      {
        recommendation: {
          option_id: 'research-option',
          rationale: '',
          evidence_refs: ['source-1'],
        },
      },
      'recommendation rationale invalid',
    );

    // recommendation null passes when the options are valid
    const withoutRecommendation = makeResult((row) => {
      row.recommendation = null;
    });

    expect(runResult(withoutRecommendation)).toBeUndefined();
    expectFailure({ options: [], readiness: 'bogus' }, 'options invalid');
  });

  test('readiness gate fires after recommendation and before completeness', () => {
    expectFailure({ readiness: 'bogus' }, 'readiness invalid');
    expectFailure({ readiness: 'bogus', completeness: makeCompleteness({ status: 'bogus' }) }, 'readiness invalid');
  });

  test('completeness delegate fires after readiness', () => {
    expectFailure({ completeness: makeCompleteness({ status: 'bogus' }) }, 'completeness.status invalid');
    expectMissing('completeness', 'completeness must be a plain object', SCHEMA);
  });

  test('ready trace gate requires the BR/SR/AC bindings', () => {
    function readyResult(bindings: JsonRecord) {
      return makeResult((row) => {
        row.readiness = 'ready';
        Object.assign(row, bindings);
        row.completeness = makeCompleteness({
          status: 'pass',
          answered_questions: ['What must be preserved?'],
          missing_questions: [],
        });
      });
    }

    const unbound = readyResult({});
    expect(capture(() => runResult(unbound))).toEqual({
      message: 'ready research requires BR/SR/AC bindings',
      code: TRACE,
    });
    const bound = readyResult({ br_ids: ['BR-1'], sr_ids: ['SR-1'], ac_ids: ['AC-1'] });
    expect(runResult(bound)).toBeUndefined();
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
