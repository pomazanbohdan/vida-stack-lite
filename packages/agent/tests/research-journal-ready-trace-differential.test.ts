import { describe, expect, test } from 'bun:test';
import { validateResult, validateSynthesis } from '../src/research-journal-contract.ts';
import { capture, journalRecords, makeBlockedCompleteness } from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const READINESS = 'GAP-RESEARCH-READINESS-001';
const DIGEST = 'GAP-RESEARCH-DECISION-DIGEST-001';

const traceFailure = {
  message: 'ready research requires BR/SR/AC bindings',
  code: 'GAP-RESEARCH-TRACE-001',
};

const { makeResult, makeSynthesis } = journalRecords('use-ready-trace-harness');

describe('validateReadyTrace differential via the validateResult wrapper', () => {
  test('a ready record with bound BR/SR/AC ids passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => validateResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test.each(['br_ids', 'sr_ids', 'ac_ids'])('an empty %s list on a ready record fires the trace code', (key) => {
    const row = makeResult((r) => {
      r[key] = [];
    });

    expect(capture(() => validateResult(row))).toEqual(traceFailure);
  });

  test('all three empty binding lists on a ready record fire the trace code', () => {
    const row = makeResult((r) => {
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(capture(() => validateResult(row))).toEqual(traceFailure);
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

    expect(() => validateResult(row)).not.toThrow();
  });

  test('an informational readiness skips the binding checks entirely', () => {
    const row = makeResult((r) => {
      r.readiness = 'informational';
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(() => validateResult(row)).not.toThrow();
  });

  test('the completeness readiness gate fires before the trace code', () => {
    // readiness 'ready' over blocked completeness fails the readiness-support gate even with an empty binding list
    const row = makeResult((r) => {
      r.completeness = makeBlockedCompleteness();
      r.br_ids = [];
    });

    expect(capture(() => validateResult(row))).toEqual({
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

    expect(capture(() => validateResult(row))).toEqual(traceFailure);
  });

  test('a corrupted digest fires the digest mismatch only after a passing trace', () => {
    const row = makeResult();
    row.digest = 'b'.repeat(64);

    expect(capture(() => validateResult(row))).toEqual({
      message: 'ResearchResult digest mismatch',
      code: DIGEST,
    });
  });

  test('a null br_ids form is owned by the earlier bindings gate, not the trace', () => {
    const row = makeResult((r) => {
      r.br_ids = null;
    });

    expect(capture(() => validateResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('a non-text br_ids item is owned by the earlier bindings gate, not the trace', () => {
    const row = makeResult((r) => {
      r.br_ids = [123];
    });

    expect(capture(() => validateResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('an absent br_ids key is owned by the earlier schema gate, not the trace', () => {
    const row = makeResult((r) => {
      delete r.br_ids;
    });

    expect(capture(() => validateResult(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });

  test('a null readiness is owned by the earlier record schema, not the trace', () => {
    const row = makeResult((r) => {
      r.readiness = null;
    });

    expect(capture(() => validateResult(row))).toEqual({ message: 'readiness invalid', code: DEFAULT });
  });

  test('an absent readiness key is owned by the earlier record schema, not the trace', () => {
    const row = makeResult((r) => {
      delete r.readiness;
    });

    expect(capture(() => validateResult(row))).toEqual({ message: 'readiness invalid', code: DEFAULT });
  });
});

describe('validateReadyTrace differential via the validateSynthesis wrapper', () => {
  test('a ready synthesis with bound BR/SR/AC ids passes through without mutation', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => validateSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test.each(['br_ids', 'sr_ids', 'ac_ids'])('an empty %s list on a ready synthesis fires the trace code', (key) => {
    const row = makeSynthesis((r) => {
      r[key] = [];
    });

    expect(capture(() => validateSynthesis(row))).toEqual(traceFailure);
  });

  test('a blocked readiness skips the binding checks entirely', () => {
    const row = makeSynthesis((r) => {
      r.readiness = 'blocked';
      r.completeness = makeBlockedCompleteness();
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(() => validateSynthesis(row)).not.toThrow();
  });

  test('the completeness readiness gate fires before the trace code', () => {
    const row = makeSynthesis((r) => {
      r.completeness = makeBlockedCompleteness();
      r.br_ids = [];
    });

    expect(capture(() => validateSynthesis(row))).toEqual({
      message: 'research readiness is not supported by completeness',
      code: READINESS,
    });
  });

  test('the trace code fires before the digest check', () => {
    const row = makeSynthesis((r) => {
      r.br_ids = [];
    });

    row.digest = 'b'.repeat(64);

    expect(capture(() => validateSynthesis(row))).toEqual(traceFailure);
  });

  test('a corrupted digest fires the digest mismatch only after a passing trace', () => {
    const row = makeSynthesis();
    row.digest = 'b'.repeat(64);

    expect(capture(() => validateSynthesis(row))).toEqual({
      message: 'ResearchSynthesis digest mismatch',
      code: DIGEST,
    });
  });

  test('a null br_ids form is owned by the earlier bindings gate, not the trace', () => {
    const row = makeSynthesis((r) => {
      r.br_ids = null;
    });

    expect(capture(() => validateSynthesis(row))).toEqual({ message: 'br_ids invalid', code: DEFAULT });
  });
});
