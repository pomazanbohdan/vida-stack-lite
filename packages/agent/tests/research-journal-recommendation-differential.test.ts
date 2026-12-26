import { describe, expect, test } from 'bun:test';
import {
  type JsonRecord,
  validateResult as runResult,
  validateSynthesis as runSynthesis,
} from '../src/research-journal-contract.ts';
import {
  capture,
  journalRecords,
  makeOption,
  makeRecommendation,
  makeBlockedCompleteness as makeCompleteness,
} from './helpers/research-journal-records.ts';

const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const SCHEMA = 'GAP-RESEARCH-DECISION-SCHEMA-001';
const PRIVACY = 'GAP-RESEARCH-DECISION-PRIVACY-001';
const REFERENCE = 'GAP-RESEARCH-REFERENCE-001';
const { makeResult, makeSynthesis } = journalRecords('use-recommendation-harness', 'blocked');

function makeSynthesisConflict(overrides: JsonRecord = {}): JsonRecord {
  return {
    conflict_id: 'conflict-1',
    statement: 'Two sources disagree about the archive layout.',
    source_refs: ['source-1', 'source-2'],
    status: 'open',
    ...overrides,
  };
}

describe('validateRecommendation differential via the validateResult wrapper', () => {
  function resultFailure(mutate: NonNullable<Parameters<typeof makeResult>[0]>) {
    const row = makeResult(mutate);

    return capture(() => runResult(row));
  }

  function missingField(field: 'option_id' | 'evidence_refs' | 'rationale') {
    const row = makeResult();

    // Keep the original digest to check that the missing field wins over a stale digest.
    const recommendation = makeRecommendation();

    delete recommendation[field];
    row.recommendation = recommendation;

    return capture(() => runResult(row));
  }

  test('a valid recommendation passes through without mutation', () => {
    const row = makeResult();
    const before = JSON.stringify(row);

    expect(() => runResult(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test('a null recommendation passes through after the options gate validates', () => {
    const row = makeResult((r) => {
      r.recommendation = null;
    });

    expect(() => runResult(row)).not.toThrow();

    expect(
      resultFailure((r) => {
        r.recommendation = null;
        r.options = [];
      }),
    ).toEqual({ message: 'options invalid', code: DEFAULT });
  });

  test('a missing or undefined recommendation fails the plain-object gate while null passes', () => {
    expect(
      resultFailure((r) => {
        delete r.recommendation;
      }),
    ).toEqual({ message: 'recommendation must be a plain object', code: SCHEMA });

    // An explicit undefined fails at the record-level JSON gate before recommendation parsing.
    const undefinedRow = makeResult();
    Reflect.set(undefinedRow, 'recommendation', undefined);
    expect(capture(() => runResult(undefinedRow))).toEqual({
      message: 'non-JSON value cannot be structured as a JSON value',
      code: '',
    });

    expect(
      runResult(
        makeResult((r) => {
          r.recommendation = null;
        }),
      ),
    ).toBeUndefined();
  });

  test('non-object recommendations fail the plain-object gate', () => {
    for (const value of ['recommendation', []]) {
      expect(
        resultFailure((r) => {
          r.recommendation = value;
        }),
      ).toEqual({ message: 'recommendation must be a plain object', code: SCHEMA });
    }
  });

  test('missing own-field keys surface the legacy field messages', () => {
    expect(missingField('rationale')).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });
    expect(missingField('evidence_refs')).toEqual({ message: 'recommendation evidence_refs invalid', code: DEFAULT });
    expect(missingField('option_id')).toEqual({ message: 'recommendation option missing', code: DEFAULT });
  });

  test('the membership cross-field gate fires before the option_id shape check', () => {
    expect(
      resultFailure((r) => {
        r.recommendation = makeRecommendation({ option_id: 'BAD ID!' });
      }),
    ).toEqual({ message: 'recommendation option missing', code: DEFAULT });
    expect(missingField('option_id')).toEqual({ message: 'recommendation option missing', code: DEFAULT });

    // String coercion allows membership, so the numeric ID reaches the shape gate.
    expect(
      resultFailure((r) => {
        r.options = [makeOption({ option_id: '123' })];
        r.recommendation = makeRecommendation({ option_id: 123 });
      }),
    ).toEqual({ message: 'recommendation option_id invalid', code: DEFAULT });
  });

  test.each<[string, string, JsonRecord[string][], string]>([
    [
      'the option_id shape gate fires after membership',
      'option_id',
      ['Research Option', 42],
      'recommendation option missing',
    ],
    [
      'rationale shape gates fire with the legacy invalid message',
      'rationale',
      ['', '   ', 'a'.repeat(4097), 'line1\r\nline2'],
      'recommendation rationale invalid',
    ],
    [
      'evidence_refs shape gates fire with the legacy invalid message',
      'evidence_refs',
      [
        'source-1',
        Array.from({ length: 65 }, (_, index) => 'source-' + index),
        [42],
        [''],
        ['b'.repeat(513)],
        ['source\r\n1'],
        ['token: abc12345'],
      ],
      'recommendation evidence_refs invalid',
    ],
  ])('%s', (_title, field, values, message) => {
    for (const value of values) {
      expect(
        resultFailure((r) => {
          r.recommendation = makeRecommendation({ [field]: value });
        }),
      ).toEqual({ message, code: DEFAULT });
    }
  });

  test('the rationale privacy gate fires after the shape gate', () => {
    expect(
      resultFailure((r) => {
        r.recommendation = makeRecommendation({ rationale: 'Use token: abc12345 for access.' });
      }),
    ).toEqual({ message: 'recommendation rationale contains sensitive material', code: PRIVACY });
    expect(
      resultFailure((r) => {
        r.recommendation = makeRecommendation({ rationale: '\r\ntoken: abc12345' });
      }),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });
  });

  test.each<[string, JsonRecord, string, string]>([
    [
      'extra keys fail the strict key set',
      { confidence: 'high' },
      'recommendation contains unsupported fields',
      SCHEMA,
    ],
    [
      'duplicate evidence refs fire the duplicates message',
      { evidence_refs: ['source-1', 'source-1'] },
      'recommendation evidence_refs contains duplicates',
      DEFAULT,
    ],
    [
      'unknown evidence refs fail the provenance gate only under validateResult',
      { evidence_refs: ['source-unknown'] },
      'recommendation evidence_refs contains unknown source',
      REFERENCE,
    ],
    [
      'the rationale privacy gate fires before the evidence provenance gate',
      { rationale: 'Use token: abc12345 for access.', evidence_refs: ['source-unknown'] },
      'recommendation rationale contains sensitive material',
      PRIVACY,
    ],
  ])('%s', (_title, overrides, message, code) => {
    expect(
      resultFailure((r) => {
        r.recommendation = makeRecommendation(overrides);
      }),
    ).toEqual({ message, code });
  });

  test('an empty evidence_refs array passes the lower bound', () => {
    expect(
      runResult(
        makeResult((r) => {
          r.recommendation = makeRecommendation({ evidence_refs: [] });
        }),
      ),
    ).toBeUndefined();
  });

  test('a sparse evidence_refs array fails the density gate', () => {
    const sparse: string[] = [];

    sparse[0] = 'source-1';
    sparse[2] = 'source-2';

    // the digest is computed over a dense body first; the density gate fires before the digest gate
    const row = makeResult();

    // SAFETY: the fixture rows are built from JSON-shaped literals by construction; the cast only satisfies the validateResult parameter type.
    (row.recommendation as JsonRecord).evidence_refs = sparse;

    expect(capture(() => runResult(row))).toEqual({
      message: 'recommendation evidence_refs invalid',
      code: DEFAULT,
    });
  });

  test('the per-item blocks and evidence classes fire before the recommendation delegate', () => {
    expect(
      resultFailure((r) => {
        r.findings = 'not-an-array';
        r.recommendation = makeRecommendation({ rationale: '' });
      }),
    ).toEqual({ message: 'findings invalid', code: DEFAULT });
    expect(
      resultFailure((r) => {
        r.evidence_classes = ['bogus'];
        r.recommendation = makeRecommendation({ rationale: '' });
      }),
    ).toEqual({ message: 'evidence class invalid', code: DEFAULT });
  });

  test('the recommendation delegate fires before readiness, completeness and the digest gate', () => {
    const expected = { message: 'recommendation rationale invalid', code: DEFAULT };
    expect(
      resultFailure((r) => {
        r.readiness = 'bogus';
        r.recommendation = makeRecommendation({ rationale: '' });
      }),
    ).toEqual(expected);
    expect(
      resultFailure((r) => {
        r.completeness = makeCompleteness({ status: 'bogus' });
        r.recommendation = makeRecommendation({ rationale: '' });
      }),
    ).toEqual(expected);

    const row = makeResult();
    row.recommendation = makeRecommendation({ rationale: '' });
    expect(capture(() => runResult(row))).toEqual(expected);
  });
});

describe('validateRecommendation differential via the validateSynthesis wrapper', () => {
  function synthesisFailure(mutate: NonNullable<Parameters<typeof makeSynthesis>[0]>) {
    const row = makeSynthesis(mutate);

    return capture(() => runSynthesis(row));
  }

  test('a valid recommendation passes through without mutation', () => {
    const row = makeSynthesis();
    const before = JSON.stringify(row);

    expect(() => runSynthesis(row)).not.toThrow();
    expect(JSON.stringify(row)).toBe(before);
  });

  test.each([
    ['the options delegation keeps the false-flag options label', { options: [] }, 'options invalid'],
    [
      'the recommendation delegate fires before readiness',
      { readiness: 'bogus', recommendation: makeRecommendation({ rationale: '' }) },
      'recommendation rationale invalid',
    ],
    [
      'the conflicts block fires before the recommendation delegate',
      {
        conflicts: [makeSynthesisConflict({ source_refs: ['source-1'] })],
        recommendation: makeRecommendation({ rationale: '' }),
      },
      'synthesis source_refs invalid',
    ],
  ] as const)('%s', (_title, fields, message) => {
    expect(
      synthesisFailure((r) => {
        Object.assign(r, fields);
      }),
    ).toEqual({ message, code: DEFAULT });
  });

  test('a null recommendation passes through after the options gate validates', () => {
    expect(
      runSynthesis(
        makeSynthesis((r) => {
          r.recommendation = null;
        }),
      ),
    ).toBeUndefined();

    expect(
      synthesisFailure((r) => {
        r.recommendation = null;
        r.options = [];
      }),
    ).toEqual({ message: 'options invalid', code: DEFAULT });
  });

  test('the membership and shape gates keep the legacy messages', () => {
    expect(
      synthesisFailure((r) => {
        r.recommendation = makeRecommendation({ option_id: 'missing-option' });
      }),
    ).toEqual({ message: 'recommendation option missing', code: DEFAULT });

    expect(
      synthesisFailure((r) => {
        r.recommendation = makeRecommendation({ rationale: '' });
      }),
    ).toEqual({ message: 'recommendation rationale invalid', code: DEFAULT });

    expect(
      synthesisFailure((r) => {
        delete r.recommendation;
      }),
    ).toEqual({ message: 'recommendation must be a plain object', code: SCHEMA });
  });

  test('the rationale privacy gate fires under synthesis as well', () => {
    expect(
      synthesisFailure((r) => {
        r.recommendation = makeRecommendation({ rationale: 'Use token: abc12345 for access.' });
      }),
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
      ),
    ).toBeUndefined();
  });

  test('the evidence_refs gates keep the legacy messages under synthesis', () => {
    expect(
      synthesisFailure((r) => {
        r.recommendation = makeRecommendation({ evidence_refs: ['source-1', 'source-1'] });
      }),
    ).toEqual({ message: 'recommendation evidence_refs contains duplicates', code: DEFAULT });

    expect(
      synthesisFailure((r) => {
        r.recommendation = makeRecommendation({ evidence_refs: [''] });
      }),
    ).toEqual({ message: 'recommendation evidence_refs invalid', code: DEFAULT });
  });
});
