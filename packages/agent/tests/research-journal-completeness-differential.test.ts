import { describe, expect, test } from 'bun:test';
import {
  validateResult as runResult,
  validateSynthesis as runSynthesis,
  type JsonRecord,
} from '../src/research-journal-contract.ts';
import {
  capture,
  journalRecords,
  makeReadyCompleteness,
  makeBlockedCompleteness,
} from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const COMPLETENESS = 'GAP-RESEARCH-COMPLETENESS-001';
const READINESS = 'GAP-RESEARCH-READINESS-001';

const { makeResult, makeSynthesis } = journalRecords('use-completeness-harness');

describe('validateCompleteness differential via the validateResult wrapper', () => {
  test('a ready record with complete completeness passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  // --- own-field shape: status enum ---

  test.each<[string, JsonRecord]>([
    ['an unknown status value fires the completeness status gate', { status: 'unknown' }],
    ['a null status fires the completeness status gate', { status: null }],
    ['a non-text status fires the completeness status gate', { status: 123 }],
  ])('%s', (_title, overrides) => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness(overrides);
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

  // --- question lists and material gaps ---

  const inheritedQuestions = new Array<string>(1);
  Object.setPrototypeOf(inheritedQuestions, ['What must be preserved?']);

  test.each<[string, JsonRecord, string]>([
    [
      'inherited question values cannot fill a sparse list',
      { required_questions: inheritedQuestions },
      'required_questions invalid',
    ],
    [
      'invalid gap shape precedes duplicate questions',
      { required_questions: ['Other', 'Other'], material_gaps: [null] },
      'material_gaps invalid',
    ],
    [
      'duplicate required questions precede missing question membership',
      { required_questions: ['Other', 'Other'] },
      'required_questions contains duplicates',
    ],
    [
      'a non-array required_questions fires its own shape gate',
      { required_questions: null },
      'required_questions invalid',
    ],
    [
      'a non-text required_questions item fires its own shape gate',
      { required_questions: [123] },
      'required_questions invalid',
    ],
    [
      'an over-length required_questions item fires its own shape gate',
      { required_questions: ['x'.repeat(4097)] },
      'required_questions invalid',
    ],
    [
      'a whitespace-only required_questions item fires its own shape gate',
      { required_questions: ['   '] },
      'required_questions invalid',
    ],
    [
      'a newline-bearing required_questions item fires its own shape gate',
      { required_questions: ['first\nsecond'] },
      'required_questions invalid',
    ],
    [
      'a sensitive required_questions item fires the invalid shape gate, not the distinct privacy message',
      { required_questions: ['api_key=secretvalue123'] },
      'required_questions invalid',
    ],
    [
      'an over-count required_questions list fires its own shape gate',
      {
        required_questions: Array.from({ length: 65 }, (_, index) => `q${index}`),
      },
      'required_questions invalid',
    ],
    [
      'a repeated required_questions entry fires the distinct duplicates message',
      {
        required_questions: ['What must be preserved?', 'What must be preserved?'],
      },
      'required_questions contains duplicates',
    ],
    [
      'a non-array answered_questions fires its own shape gate',
      { answered_questions: 'not-an-array' },
      'answered_questions invalid',
    ],
    [
      'a repeated answered_questions entry fires the distinct duplicates message',
      {
        answered_questions: ['What must be preserved?', 'What must be preserved?'],
      },
      'answered_questions contains duplicates',
    ],
    ['a non-array missing_questions fires its own shape gate', { missing_questions: 7 }, 'missing_questions invalid'],
    [
      'a repeated missing_questions entry fires the distinct duplicates message',
      { missing_questions: ['gap-a', 'gap-a'] },
      'missing_questions contains duplicates',
    ],
    ['a non-array material_gaps fires its own shape gate', { material_gaps: null }, 'material_gaps invalid'],
    [
      'an over-length material_gaps item fires its own shape gate',
      { material_gaps: ['x'.repeat(513)] },
      'material_gaps invalid',
    ],
    [
      'a repeated material_gaps entry fires the distinct duplicates message',
      { material_gaps: ['gap-a', 'gap-a'] },
      'material_gaps contains duplicates',
    ],
  ])('%s', (_title, overrides, message) => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness(overrides);
    });

    expect(capture(() => runResult(row))).toEqual({ message, code: DEFAULT });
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

  test.each<[string, string | null]>([
    ['a null completeness fires the plain-object gate', null],
    ['a text completeness fires the plain-object gate', 'complete'],
  ])('%s', (_title, completeness) => {
    const row = makeResult((r) => {
      r.completeness = completeness;
    });

    expect(capture(() => runResult(row))).toEqual({ message: 'completeness must be a plain object', code: SCHEMA });
  });

  // --- imperative delegates preserved behind the own-field shape ---

  test.each<[string, JsonRecord, string]>([
    [
      'a research result question missing from required_questions fires its own gate before accounting',
      {
        required_questions: ['Some other question'],
        answered_questions: [],
        missing_questions: [],
      },
      'research result question is missing from completeness.required_questions',
    ],
    [
      'incomplete question accounting fires the coverage gate',
      {
        required_questions: ['What must be preserved?', 'A second question'],
        answered_questions: ['What must be preserved?'],
        missing_questions: [],
      },
      'completeness question coverage is incomplete',
    ],
  ])('%s', (_title, overrides, message) => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness(overrides);
    });

    expect(capture(() => runResult(row))).toEqual({ message, code: COMPLETENESS });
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

  test.each<[string, JsonRecord, string, string]>([
    [
      'an invalid external_validation status fires the external status gate',
      {
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'maybe',
          live_check: false,
        },
      },
      'external_validation.status invalid',
      DEFAULT,
    ],
    [
      'an unsupported external_validation key fires the external unsupported-fields gate',
      {
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'not_required',
          live_check: false,
          extra: true,
        },
      },
      'external_validation contains unsupported fields',
      SCHEMA,
    ],
    [
      'a passing status with unresolved missing questions fires the unresolved-gaps gate',
      {
        answered_questions: [],
        missing_questions: ['What must be preserved?'],
      },
      'completeness pass contains unresolved gaps',
      COMPLETENESS,
    ],
  ])('%s', (_title, overrides, message, code) => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness(overrides);
    });

    expect(capture(() => runResult(row))).toEqual({ message, code });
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

  test.each<[string, JsonRecord, string]>([
    [
      'an unknown status fires the completeness status gate through synthesis',
      { status: 'unknown' },
      'completeness.status invalid',
    ],
    [
      'a non-array required_questions fires its own shape gate through synthesis',
      { required_questions: null },
      'required_questions invalid',
    ],
    [
      'a repeated required_questions entry fires the distinct duplicates message through synthesis',
      {
        required_questions: ['What must be preserved?', 'What must be preserved?'],
      },
      'required_questions contains duplicates',
    ],
  ])('%s', (_title, overrides, message) => {
    const row = makeSynthesis((r) => {
      r.completeness = makeReadyCompleteness(overrides);
    });

    expect(capture(() => runSynthesis(row))).toEqual({ message, code: DEFAULT });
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
