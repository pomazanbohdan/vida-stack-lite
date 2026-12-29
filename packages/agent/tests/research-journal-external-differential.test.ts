import { describe, expect, test } from 'bun:test';
import { validateResult as runResult, validateSynthesis as runSynthesis } from '../src/research-journal-contract.ts';
import {
  capture,
  journalRecords,
  makeReadyCompleteness,
  makeSource,
  makeExternal,
} from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const WVP_COUNT = 'GAP-WVP-SOURCE-COUNT-001';
const WVP_REQUIRED = 'GAP-WVP-REQUIRED-001';
const WVP_LIVE = 'GAP-WVP-LIVE-CHECK-001';

const { makeResult, makeSynthesis, makeActivation } = journalRecords('use-external-harness');

describe('validateExternal differential via the validateResult wrapper', () => {
  test('a ready record with complete external validation passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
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

  test.each<[string, null | [] | string]>([
    ['a null external_validation fires the external plain-object gate', null],
    ['an array external_validation fires the external plain-object gate', []],
    ['a text external_validation fires the external plain-object gate', 'not-a-record'],
  ])('%s', (_title, value) => {
    const row = makeResult((r) => {
      r.completeness = makeReadyCompleteness({ external_validation: value });
    });

    expect(capture(() => runResult(row))).toEqual({
      message: 'external_validation must be a plain object',
      code: SCHEMA,
    });
  });

  test.each<[string, ReturnType<typeof makeExternal>, ReturnType<typeof capture>]>([
    [
      'an unsupported external_validation key fires the external unsupported-fields gate',
      { extra: true },
      { message: 'external_validation contains unsupported fields', code: SCHEMA },
    ],
    [
      'a non-boolean required fires the external bounds gate',
      { required: 'yes' },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'a null required fires the external bounds gate',
      { required: null },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'a negative source_count fires the external bounds gate',
      { source_count: -1 },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'an over-bound source_count fires the external bounds gate',
      { source_count: 65 },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'a non-numeric source_count fires the external bounds gate',
      { source_count: '3' },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'a fractional source_count fires the external bounds gate',
      { source_count: 1.5 },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'a negative minimum_sources fires the external bounds gate',
      { minimum_sources: -1 },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'an unknown status fires the external status gate',
      { status: 'maybe' },
      { message: 'external_validation.status invalid', code: DEFAULT },
    ],
    [
      'a null status fires the external status gate',
      { status: null },
      { message: 'external_validation.status invalid', code: DEFAULT },
    ],
    [
      'a non-text status fires the external status gate',
      { status: 123 },
      { message: 'external_validation.status invalid', code: DEFAULT },
    ],
    [
      'a non-boolean live_check fires the external live-check membership gate',
      { live_check: 'yes' },
      { message: 'external_validation.live_check invalid', code: DEFAULT },
    ],
    [
      'a numeric live_check fires the external live-check membership gate',
      { live_check: 1 },
      { message: 'external_validation.live_check invalid', code: DEFAULT },
    ],
    [
      'an object live_check fires the external live-check membership gate',
      { live_check: {} },
      { message: 'external_validation.live_check invalid', code: DEFAULT },
    ],
    [
      'the required gate fires ahead of a status corruption',
      { required: 'yes', status: 'maybe' },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'the status gate fires ahead of a live-check corruption',
      { status: 'maybe', live_check: 'yes' },
      { message: 'external_validation.status invalid', code: DEFAULT },
    ],
  ])('%s', (_title, overrides, expected) => {
    const row = makeResult((r) => {
      const external = makeExternal(overrides);
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual(expected);
  });

  test.each<
    [string, 'required' | 'source_count' | 'minimum_sources' | 'status' | 'live_check', ReturnType<typeof capture>]
  >([
    [
      'an absent required key fires the external bounds gate',
      'required',
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'an absent source_count key fires the external bounds gate',
      'source_count',
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'an absent minimum_sources key fires the external bounds gate',
      'minimum_sources',
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'an absent status key fires the external status gate',
      'status',
      { message: 'external_validation.status invalid', code: DEFAULT },
    ],
    [
      'a missing live_check key fires the distinct presence gate ahead of every field check',
      'live_check',
      { message: 'external_validation.live_check is required', code: SCHEMA },
    ],
  ])('%s', (_title, key, expected) => {
    const row = makeResult((r) => {
      const external = makeExternal();
      delete external[key];
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual(expected);
  });

  test.each<[string, ReturnType<typeof makeExternal>]>([
    ['an in-bound source_count of 64 passes without mutation', { source_count: 64 }],
    ['a null live_check passes membership without mutation', { live_check: null }],
    ['a true live_check over an unrequired external passes without mutation', { live_check: true }],
  ])('%s', (_title, overrides) => {
    const row = makeResult((r) => {
      const external = makeExternal(overrides);
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    const before = JSON.stringify(row);
    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('an undefined live_check value never reaches the membership gate; the canonical-JSON shape gate rejects it first', () => {
    const row = makeResult();
    const external = makeExternal();
    row.completeness = makeReadyCompleteness({ external_validation: external });
    Object.defineProperty(external, 'live_check', { value: undefined });

    expect(capture(() => runResult(row))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });
  });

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

  test.each<[string, ReturnType<typeof makeExternal>, ReturnType<typeof capture>]>([
    [
      'a required external whose declared count mismatches the counted sources fires the declared-count gate',
      { required: true, source_count: 0, status: 'pass' },
      { message: 'external_validation source_count does not match counted sources', code: WVP_COUNT },
    ],
    [
      'a passing required external below the minimum source count fires the minimum gate',
      { required: true, source_count: 1, status: 'pass' },
      { message: 'web validation requires more independent sources', code: WVP_COUNT },
    ],
  ])('%s', (_title, overrides, expected) => {
    const row = makeResult((r) => {
      const external = makeExternal(overrides);
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runResult(row))).toEqual(expected);
  });

  test('only explicit sources require distinct groups when the declared minimum is met', () => {
    const completeness = makeReadyCompleteness({
      external_validation: makeExternal({ required: true, status: 'pass', source_count: 2, minimum_sources: 2 }),
    });

    const result = makeResult((r) => {
      r.source_refs = [makeSource(), makeSource({ source_id: 'source-2', independence_group: 'source-1' })];
      r.completeness = completeness;
    });

    expect(capture(() => runResult(result))).toEqual({
      message: 'web validation requires independent source groups',
      code: 'GAP-WVP-INDEPENDENCE-001',
    });

    const synthesis = makeSynthesis((r) => {
      r.completeness = completeness;
    });

    expect(() => runSynthesis(synthesis)).not.toThrow();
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
  test.each<[string, ReturnType<typeof makeExternal>, ReturnType<typeof capture>]>([
    [
      'an unknown status fires the external status gate through synthesis',
      { status: 'maybe' },
      { message: 'external_validation.status invalid', code: DEFAULT },
    ],
    [
      'a non-boolean required fires the external bounds gate through synthesis',
      { required: 'yes' },
      { message: 'external_validation bounds invalid', code: DEFAULT },
    ],
    [
      'a passing required external below the minimum source count fires the minimum gate through synthesis',
      { required: true, source_count: 0, status: 'pass' },
      { message: 'web validation requires more independent sources', code: WVP_COUNT },
    ],
  ])('%s', (_title, overrides, expected) => {
    const row = makeSynthesis((r) => {
      const external = makeExternal(overrides);
      r.completeness = makeReadyCompleteness({ external_validation: external });
    });

    expect(capture(() => runSynthesis(row))).toEqual(expected);
  });
});
