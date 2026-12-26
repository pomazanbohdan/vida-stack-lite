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

export function journalRecords(useId: string) {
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

  function journalRecord(fields: JsonRecord, mutate?: (row: JsonRecord) => void): JsonRecord {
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
      completeness: makeReadyCompleteness(),
      readiness: 'ready',
      instruction_activation: makeActivation(),
      actor: 'fixture-agent',
      pointer: 'WORK.md',
      created_at: stamp,
      updated_at: stamp,
    };

    mutate?.(body);
    const serialized = canonicalize(body);

    if (serialized === undefined) throw new Error('journal fixture cannot be serialized');

    return { ...body, digest: createHash('sha256').update(serialized).digest('hex') };
  }

  function makeResult(mutate?: (row: JsonRecord) => void) {
    return journalRecord(
      {
        schema: 'ResearchResult/v1',
        result_id: 'fixture-research-result',
        scope_id: 'result-scope',
        contour: 'requirements',
        objective: 'Identify supported requirements.',
        question,
        source_refs: [makeSource()],
        findings: [{ ...finding(), source_ids: ['source-1'] }],
        evidence_classes: ['Static'],
      },
      mutate,
    );
  }

  function makeSynthesis(mutate?: (row: JsonRecord) => void) {
    return journalRecord(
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

  return { makeResult, makeSynthesis, makeActivation };
}
