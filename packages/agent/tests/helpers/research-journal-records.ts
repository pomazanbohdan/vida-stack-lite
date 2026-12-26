import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import type { JsonRecord } from '../../src/research-journal-contract.ts';

const stamp = '2026-01-01T00:00:00.000Z';
const question = 'What must be preserved?';

export function capture(fn: () => void) {
  try {
    fn();
  } catch (error) {
    if (!(error instanceof Error)) throw error;

    return { message: error.message, code: 'code' in error ? error.code : '' };
  }

  throw new Error('expected function to throw');
}

export function makeExternal(overrides: JsonRecord = {}): JsonRecord {
  return {
    required: false,
    source_count: 0,
    minimum_sources: 0,
    status: 'not_required',
    live_check: false,
    ...overrides,
  };
}

export function makeReadyCompleteness(overrides: JsonRecord = {}): JsonRecord {
  return {
    status: 'pass',
    required_questions: [question],
    answered_questions: [question],
    missing_questions: [],
    material_gaps: [],
    external_validation: makeExternal(),
    ...overrides,
  };
}

export function makeBlockedCompleteness(overrides: JsonRecord = {}): JsonRecord {
  return makeReadyCompleteness({
    status: 'blocked',
    answered_questions: [],
    missing_questions: [question],
    ...overrides,
  });
}

export function makeSource(overrides: JsonRecord = {}): JsonRecord {
  return {
    source_id: 'source-1',
    source_kind: 'internal',
    locator: 'repository://current/source',
    title: 'Current source',
    version_or_date: 'current',
    claim: 'The admitted requirement is supported by the current source.',
    retrieved_at: stamp,
    independence_group: null,
    digest: null,
    ...overrides,
  };
}

function finding() {
  return {
    finding_id: 'finding-1',
    statement: 'Preserve the current file format.',
    evidence_class: 'Static',
    status: 'confirmed',
  };
}

export function makeOption(overrides: JsonRecord = {}): JsonRecord {
  return {
    option_id: 'research-option',
    label: 'Preserve',
    description: 'Keep the current format.',
    evidence_refs: ['source-1'],
    ...overrides,
  };
}

export function makeRecommendation(overrides: JsonRecord = {}): JsonRecord {
  return {
    option_id: 'research-option',
    rationale: 'The source supports preserving the format.',
    evidence_refs: ['source-1'],
    ...overrides,
  };
}

export function makeFinding(overrides: JsonRecord = {}): JsonRecord {
  return { ...finding(), source_ids: ['source-1'], ...overrides };
}

export function makeResultRef(overrides: JsonRecord = {}): JsonRecord {
  return {
    result_id: 'fixture-research-result',
    digest: 'a'.repeat(64),
    ...overrides,
  };
}

export function makeUncertainty(overrides: JsonRecord = {}): JsonRecord {
  return {
    uncertainty_id: 'uncertainty-1',
    statement: 'The legacy export path is unproven.',
    material: false,
    ...overrides,
  };
}

export function makeSynthesisFinding(overrides: JsonRecord = {}): JsonRecord {
  return { ...finding(), source_refs: ['source-1'], ...overrides };
}

export function fixtureSha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function withJournalDigest(body: JsonRecord): JsonRecord {
  const serialized = canonicalize(body);

  if (serialized === undefined) throw new Error('journal fixture cannot be serialized');

  return { ...body, digest: fixtureSha256(serialized) };
}

export function journalRecords(useId: string, readiness: 'blocked' | 'ready' = 'ready') {
  function makeActivation(overrides: JsonRecord = {}): JsonRecord {
    return {
      use_id: useId,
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

  function journalBody(fields: JsonRecord, mutate?: (row: JsonRecord) => void): JsonRecord {
    const body: JsonRecord = {
      ...fields,
      work_item_id: 'work-item-1',
      source_revision: 'rev-1',
      topic: 'Current source requirements',
      uncertainties: [],
      conflicts: [],
      br_ids: readiness === 'ready' ? ['br-1'] : [],
      sr_ids: readiness === 'ready' ? ['sr-1'] : [],
      ac_ids: readiness === 'ready' ? ['ac-1'] : [],
      gap_ids: [],
      options: [makeOption()],
      recommendation: makeRecommendation(),
      completeness: readiness === 'ready' ? makeReadyCompleteness() : makeBlockedCompleteness(),
      readiness,
      instruction_activation: makeActivation(),
      actor: 'fixture-agent',
      pointer: 'WORK.md',
      created_at: stamp,
      updated_at: stamp,
    };

    mutate?.(body);

    return body;
  }

  function makeResultBody(mutate?: (row: JsonRecord) => void) {
    return journalBody(
      {
        schema: 'ResearchResult/v1',
        result_id: 'fixture-research-result',
        scope_id: 'result-scope',
        contour: 'requirements',
        objective: 'Identify supported requirements.',
        question,
        source_refs: [makeSource()],
        findings: [makeFinding()],
        evidence_classes: ['Static'],
      },
      mutate,
    );
  }

  function makeResult(mutate?: (row: JsonRecord) => void) {
    return withJournalDigest(makeResultBody(mutate));
  }

  function makeSynthesisBody(mutate?: (row: JsonRecord) => void) {
    return journalBody(
      {
        schema: 'ResearchSynthesis/v1',
        bundle_id: 'fixture-research-synthesis',
        scope_id: 'synthesis-scope',
        result_refs: [makeResultRef()],
        findings: [makeSynthesisFinding()],
      },
      mutate,
    );
  }

  function makeSynthesis(mutate?: (row: JsonRecord) => void) {
    return withJournalDigest(makeSynthesisBody(mutate));
  }

  return { makeSynthesisBody, makeResultBody, makeResult, makeSynthesis, makeActivation };
}

export function sparse(index: number, value: JsonRecord) {
  const rows: JsonRecord[] = [];

  rows[index] = value;

  return rows;
}
