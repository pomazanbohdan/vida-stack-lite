import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { validateResult, validateSynthesis, type JsonRecord } from '../src/research-journal-contract.ts';

// Both wrappers check the binding shape and completeness before the ready trace, then the digest.
// The earlier failures must retain their own messages and codes.
const DEFAULT = 'GAP-RESEARCH-DECISION-001';
const READINESS = 'GAP-RESEARCH-READINESS-001';
const DIGEST = 'GAP-RESEARCH-DECISION-DIGEST-001';

const traceFailure = {
  message: 'ready research requires BR/SR/AC bindings',
  code: 'GAP-RESEARCH-TRACE-001',
};

const stamp = '2026-01-01T00:00:00.000Z';
const question = 'What must be preserved?';

function capture(fn: () => void) {
  try {
    fn();
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error;

    return { message: error.message, code: error.code };
  }

  throw new Error('expected function to throw');
}

function completeness(status: 'pass' | 'blocked'): JsonRecord {
  return {
    status,
    required_questions: [question],
    answered_questions: status === 'pass' ? [question] : [],
    missing_questions: status === 'blocked' ? [question] : [],
    material_gaps: [],
    external_validation: {
      required: false,
      source_count: 0,
      minimum_sources: 0,
      status: 'not_required',
      live_check: false,
    },
  };
}

function traceFixture(fields: JsonRecord, mutate?: (row: JsonRecord) => void): JsonRecord {
  const body: JsonRecord = {
    ...fields,
    work_item_id: 'work-item-1',
    source_revision: 'rev-1',
    topic: 'Current source requirements',
    uncertainties: [],
    conflicts: [],
    br_ids: ['br-1'],
    sr_ids: ['sr-1'],
    ac_ids: ['ac-1'],
    gap_ids: [],
    options: [
      {
        option_id: 'research-option',
        label: 'Preserve',
        description: 'Keep the current format.',
        evidence_refs: ['source-1'],
      },
    ],
    recommendation: {
      option_id: 'research-option',
      rationale: 'The source supports preserving the format.',
      evidence_refs: ['source-1'],
    },
    completeness: completeness('pass'),
    readiness: 'ready',
    instruction_activation: {
      use_id: 'use-ready-trace-harness',
      risk: 'medium',
      phase: 'trace',
      lane: 'documentation-researcher',
      trigger: 'research_intent',
      required_instruction_ids: [],
      instruction_ids: ['research-protocol'],
      registry_digest: 'a'.repeat(64),
      source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'b'.repeat(64) }],
    },
    actor: 'fixture-agent',
    pointer: 'WORK.md',
    created_at: stamp,
    updated_at: stamp,
  };

  mutate?.(body);
  const serialized = canonicalize(body);

  if (serialized === undefined) throw new Error('trace fixture cannot be serialized');

  return { ...body, digest: createHash('sha256').update(serialized).digest('hex') };
}

function finding() {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    evidence_class: 'Static',
    status: 'confirmed',
  };
}

function makeResult(mutate?: (row: JsonRecord) => void) {
  return traceFixture(
    {
      schema: 'ResearchResult/v1',
      result_id: 'fixture-research-result',
      scope_id: 'result-scope',
      contour: 'requirements',
      objective: 'Identify supported requirements.',
      question,
      source_refs: [
        {
          source_id: 'source-1',
          source_kind: 'internal',
          locator: 'repository://current/source',
          title: 'Current source',
          version_or_date: 'current',
          claim: 'The admitted requirement is supported by the current source.',
          retrieved_at: stamp,
          independence_group: null,
          digest: null,
        },
      ],
      findings: [{ ...finding(), source_ids: ['source-1'] }],
      evidence_classes: ['Static'],
    },
    mutate,
  );
}

function makeSynthesis(mutate?: (row: JsonRecord) => void) {
  return traceFixture(
    {
      schema: 'ResearchSynthesis/v1',
      bundle_id: 'fixture-research-synthesis',
      scope_id: 'synthesis-scope',
      result_refs: [{ result_id: 'fixture-research-result', digest: 'a'.repeat(64) }],
      findings: [{ ...finding(), source_refs: ['source-1'] }],
    },
    mutate,
  );
}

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
      r.completeness = completeness('blocked');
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
      r.completeness = completeness('blocked');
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
      r.completeness = completeness('blocked');
      r.br_ids = [];
      r.sr_ids = [];
      r.ac_ids = [];
    });

    expect(() => validateSynthesis(row)).not.toThrow();
  });

  test('the completeness readiness gate fires before the trace code', () => {
    const row = makeSynthesis((r) => {
      r.completeness = completeness('blocked');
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
