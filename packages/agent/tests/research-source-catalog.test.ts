import { expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import type {
  ResearchResult,
  ResearchResultRef,
  ResearchSourceRef,
  ResearchSynthesis,
} from '../src/research-decision.ts';
import {
  validateSynthesisExternalValidationForResults,
  validateSynthesisReferencesForResults,
} from '../src/research-decision.ts';
import { validateSynthesisExternalValidationForResults as checkExternal } from '../src/research-journal-contract.ts';
import {
  qualifyLegacySynthesisRecord,
  qualifiedResearchSourceCatalog,
  resolveQualifiedResearchSource,
} from '../src/research-source-catalog.ts';
import { synthesisSourceCatalog } from '../src/orchestration/observed-synthesis-result.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import { captureResearchDecisionError } from './helpers/research-decision-error.ts';

const source = (sourceId: string, locator: string, claim: string): ResearchSourceRef => ({
  source_id: sourceId,
  source_kind: 'internal',
  locator,
  title: sourceId,
  claim,
  retrieved_at: '2026-01-01T00:00:00Z',
});

const researchFields = (externalValidation: ResearchSynthesis['completeness']['external_validation']) =>
  ({
    work_item_id: 'work-1',
    source_revision: 'revision-1',
    scope_id: 'scope-1',
    topic: 'bounded research',
    findings: [],
    uncertainties: [],
    conflicts: [],
    br_ids: [],
    sr_ids: [],
    ac_ids: [],
    gap_ids: [],
    options: [],
    recommendation: null,
    completeness: {
      status: 'pass',
      required_questions: [],
      answered_questions: [],
      missing_questions: [],
      material_gaps: [],
      external_validation: externalValidation,
    },
    readiness: 'ready',
    instruction_activation: {
      use_id: 'use-1',
      risk: 'low',
      phase: 'trace',
      lane: 'research',
      trigger: 'research_intent',
      required_instruction_ids: [],
      instruction_ids: [],
      registry_digest: '0'.repeat(64),
      source_digests: [],
    },
    actor: 'test',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }) as const;

const result = (resultId: string, digest: string, sourceRefs: readonly ResearchSourceRef[]): ResearchResult => ({
  schema: 'ResearchResult/v1',
  result_id: resultId,
  ...researchFields({ required: false, source_count: 0, minimum_sources: 0, status: 'not_required' }),
  contour: 'research',
  objective: 'answer the research question',
  question: 'What is true?',
  source_refs: sourceRefs,
  evidence_classes: [],
  pointer: 'test://research-result',
  digest,
});

const reference = (resultId: string, digest: string): ResearchResultRef => ({ result_id: resultId, digest });

const synthesis = (
  resultRefs: readonly ResearchResultRef[],
  externalValidation: ResearchSynthesis['completeness']['external_validation'],
): ResearchSynthesis => ({
  schema: 'ResearchSynthesis/v1',
  bundle_id: 'bundle-1',
  ...researchFields(externalValidation),
  result_refs: resultRefs,
  pointer: 'test://research-synthesis',
  digest: '0'.repeat(64),
});

test('qualified citations bind local aliases to exact sorted predecessor results', () => {
  const refs = [reference('a-b', '1'.repeat(64)), reference('a.b', '2'.repeat(64)), reference('a_b', '3'.repeat(64))];

  const results = [
    result('a_b', refs[2]!.digest, [source('business', 'current.md#L215', 'current claim')]),
    result('a-b', refs[0]!.digest, [source('business', 'current.md#L197', 'prior claim')]),
    result('a.b', refs[1]!.digest, [source('sys:form', 'form.js#L2', 'form claim')]),
  ];

  const catalog = expectReturned(() => qualifiedResearchSourceCatalog(refs, results));
  expect(Array.isArray(catalog)).toBe(true);

  const expected = [
    {
      key: 'r0:business',
      result_id: 'a-b',
      result_digest: refs[0]!.digest,
      source: source('business', 'current.md#L197', 'prior claim'),
    },
    {
      key: 'r1:sys:form',
      result_id: 'a.b',
      result_digest: refs[1]!.digest,
      source: source('sys:form', 'form.js#L2', 'form claim'),
    },
    {
      key: 'r2:business',
      result_id: 'a_b',
      result_digest: refs[2]!.digest,
      source: source('business', 'current.md#L215', 'current claim'),
    },
  ];

  expect(catalog).toEqual(expected);

  for (const entry of expected) {
    expect(expectReturned(() => resolveQualifiedResearchSource(catalog, entry.key))).toEqual(entry);
  }

  for (const invalid of ['business', 'r01:business'])
    expect(() => resolveQualifiedResearchSource(catalog, invalid)).toThrow('citation is not qualified');

  for (const invalid of ['r9:business', 'r1:business'])
    expect(() => resolveQualifiedResearchSource(catalog, invalid)).toThrow('citation is unknown or ambiguous');
  expect(() => resolveQualifiedResearchSource([...catalog, catalog[0]!], 'r0:business')).toThrow(
    'unknown or ambiguous',
  );
  expect(() => qualifiedResearchSourceCatalog([], [])).toThrow('predecessor set is missing');
  expect(() =>
    qualifiedResearchSourceCatalog(
      [reference('a-b', refs[0]!.digest), reference('a-b', refs[0]!.digest)],
      [results[0]!, results[0]!],
    ),
  ).toThrow('predecessor set is missing');
  expect(() => qualifiedResearchSourceCatalog([...refs].reverse(), results)).toThrow(
    'predecessor set is missing, duplicate or unsorted',
  );
  expect(() => qualifiedResearchSourceCatalog(refs, results.slice(1))).toThrow(
    'predecessor set is missing, duplicate or unsorted',
  );
  expect(() =>
    qualifiedResearchSourceCatalog(refs, [...results.slice(0, 2), result('a-b', refs[0]!.digest, [])]),
  ).toThrow('duplicate predecessor result');
  expect(() =>
    qualifiedResearchSourceCatalog(refs, [result('a_b', '4'.repeat(64), results[0]!.source_refs), ...results.slice(1)]),
  ).toThrow('predecessor digest differs');
});

test('explicit repair qualifies only legacy citations with one exact provenance', () => {
  const results = [
    result('research-a', '1'.repeat(64), [source('business', 'requirements.md#L197', 'old claim')]),
    result('research-b', '2'.repeat(64), [source('system', 'spec.js#L2', 'system claim')]),
    result('research-c', '3'.repeat(64), [source('registry', 'registry.js', 'registry claim')]),
  ];

  const refs = results.map(({ result_id, digest }) => reference(result_id, digest));
  const catalog = expectReturned(() => qualifiedResearchSourceCatalog(refs, results));
  expect(Array.isArray(catalog)).toBe(true);

  const old = {
    digest: '0'.repeat(64),
    result_refs: refs,
    findings: [{ source_refs: ['business'] }],
    conflicts: [{ source_refs: ['business', 'system'] }],
    options: [{ evidence_refs: ['registry'] }],
    recommendation: { evidence_refs: ['system'] },
  };

  const original = structuredClone(old);
  const repaired = expectReturned(() => qualifyLegacySynthesisRecord(old, catalog));
  expect(repaired.digest).toBeTypeOf('string');
  expect(Array.isArray(repaired.findings)).toBe(true);
  expect(Array.isArray(repaired.conflicts)).toBe(true);
  expect(Array.isArray(repaired.options)).toBe(true);
  expect(repaired.findings[0]?.source_refs).toEqual(['r0:business']);
  expect(repaired.conflicts[0]?.source_refs).toEqual(['r0:business', 'r1:system']);
  expect(repaired.options[0]?.evidence_refs).toEqual(['r2:registry']);
  expect(repaired.recommendation?.evidence_refs).toEqual(['r1:system']);
  expect(repaired.digest).not.toBe(old.digest);
  const { digest, ...qualifiedBody } = repaired;
  expect(digest).toBe(canonicalJsonDigest(qualifiedBody));
  expect(old).toEqual(original);

  const conflict = expectReturned(() =>
    qualifiedResearchSourceCatalog(refs, [
      ...results.slice(0, 2),
      result('research-c', refs[2]!.digest, [source('business', 'requirements.md#L215', 'new claim')]),
    ]),
  );

  expect(Array.isArray(conflict)).toBe(true);
  expect(() => qualifyLegacySynthesisRecord(old, conflict)).toThrow('conflicting provenance');
  expect(old).toEqual(original);

  const unresolved = {
    ...old,
    findings: [{ source_refs: ['unrecorded-source'] }],
  };

  const unresolvedOriginal = structuredClone(unresolved);
  expect(() => qualifyLegacySynthesisRecord(unresolved, catalog)).toThrow('legacy citation has no predecessor source');
  expect(unresolved).toEqual(unresolvedOriginal);
  const withoutRecommendation = { ...old, recommendation: null };
  expect(qualifyLegacySynthesisRecord(withoutRecommendation, catalog).recommendation).toBeNull();
});

test('three colliding predecessor aliases require exact qualified citations before a report can commit', () => {
  const results = [
    result('research-a', '1'.repeat(64), [
      source('business', 'requirements.md#L197', 'old business'),
      source('system', 'spec.js#branch', 'old system'),
    ]),
    result('research-b', '2'.repeat(64), [source('registry', 'registry.js', 'registry')]),
    result('research-c', '3'.repeat(64), [
      source('business', 'requirements.md#L215', 'current business'),
      source('system', 'spec.js', 'current system'),
    ]),
  ];

  const refs = results.map(({ result_id, digest }) => reference(result_id, digest));

  const value = {
    ...synthesis(refs, { required: false, source_count: 0, minimum_sources: 0, status: 'not_required' }),
    findings: [
      {
        finding_id: 'finding-1',
        statement: 'bounded finding',
        evidence_class: 'Code' as const,
        status: 'confirmed' as const,
        source_refs: ['r0:business', 'r2:business'],
      },
    ],
    conflicts: [
      {
        conflict_id: 'conflict-1',
        statement: 'bounded conflict',
        status: 'open' as const,
        source_refs: ['r0:system', 'r2:system'],
      },
    ],
    options: [
      { option_id: 'option-1', label: 'Option', description: 'Evidence-backed option', evidence_refs: ['r1:registry'] },
    ],
    recommendation: {
      option_id: 'option-1',
      rationale: 'Supported by current evidence',
      evidence_refs: ['r2:business'],
    },
  } satisfies ResearchSynthesis;

  const catalog = expectReturned(() => qualifiedResearchSourceCatalog(refs, results));
  expect(Array.isArray(catalog)).toBe(true);
  expect(catalog.map(({ key }) => key)).toEqual([
    'r0:business',
    'r0:system',
    'r1:registry',
    'r2:business',
    'r2:system',
  ]);
  expect(() => validateSynthesisReferencesForResults(value, results)).not.toThrow();
  expect(() => validateSynthesisExternalValidationForResults(value, results)).not.toThrow();

  for (const alias of ['business', 'r9:business']) {
    const invalid = {
      ...value,
      findings: [{ ...value.findings[0]!, source_refs: [alias] }],
    } satisfies ResearchSynthesis;

    const error = captureResearchDecisionError(() => validateSynthesisReferencesForResults(invalid, results));
    expect(error.code).toBe('GAP-RESEARCH-REFERENCE-001');
    expect(error.message).toContain('unknown or unqualified');
  }

  const unsorted = { ...value, result_refs: [...refs].reverse() } satisfies ResearchSynthesis;
  expect(() => validateSynthesisReferencesForResults(unsorted, results)).toThrow('catalog is invalid');

  const summary = JSON.stringify({
    ...value,
    schema: 'VidaSynthesisObservationOutput/v1',
    statement: 'x'.repeat(2200),
  });

  expect(Buffer.byteLength(summary)).toBeLessThan(4096);
});

test('synthesis issues a sorted catalog bound to each exact predecessor digest', () => {
  const predecessors = [
    result('z-result', '2'.repeat(64), [source('local', 'z.md#L1', 'later predecessor')]),
    result('a-result', '1'.repeat(64), [source('local', 'a.md#L1', 'earlier predecessor')]),
  ];

  const catalog = synthesisSourceCatalog(predecessors);
  expect(catalog.result_refs).toEqual([
    { result_id: 'a-result', digest: '1'.repeat(64) },
    { result_id: 'z-result', digest: '2'.repeat(64) },
  ]);
  expect(catalog.sources).toEqual([
    { key: 'r0:local', locator: 'a.md#L1', claim: 'earlier predecessor', source_kind: 'internal' },
    { key: 'r1:local', locator: 'z.md#L1', claim: 'later predecessor', source_kind: 'internal' },
  ]);
});

test('shared official citations retain qualified aliases and count unique external support', () => {
  const sources: readonly ResearchSourceRef[] = [
    {
      source_id: 'official-a',
      source_kind: 'external',
      locator: 'https://example.org/a',
      title: 'Official A',
      claim: 'official claim A',
      retrieved_at: '2026-01-01T00:00:00Z',
      independence_group: 'group-a',
    },
    {
      source_id: 'official-b',
      source_kind: 'external',
      locator: 'https://example.org/b',
      title: 'Official B',
      claim: 'official claim B',
      retrieved_at: '2026-01-01T00:00:00Z',
      independence_group: 'group-b',
    },
  ];

  const results = [result('one', '1'.repeat(64), sources), result('two', '2'.repeat(64), sources)];
  const references = results.map((entry) => reference(entry.result_id, entry.digest));

  const value = {
    ...synthesis(references, {
      required: true,
      status: 'pass',
      source_count: 2,
      minimum_sources: 2,
      live_check: false,
    }),
    findings: [
      {
        finding_id: 'finding-1',
        statement: 'External support',
        evidence_class: 'Code' as const,
        status: 'confirmed' as const,
        source_refs: ['r0:official-a', 'r1:official-a'],
      },
    ],
  } satisfies ResearchSynthesis;

  const catalog = expectReturned(() => qualifiedResearchSourceCatalog(references, results));
  expect(Array.isArray(catalog)).toBe(true);
  expect(catalog.map((entry) => entry.key)).toEqual([
    'r0:official-a',
    'r0:official-b',
    'r1:official-a',
    'r1:official-b',
  ]);
  expect(() => validateSynthesisReferencesForResults(value, results)).not.toThrow();
  expect(() => validateSynthesisExternalValidationForResults(value, results)).not.toThrow();

  const inflatedCount = {
    ...value,
    completeness: {
      ...value.completeness,
      external_validation: { ...value.completeness.external_validation, source_count: 4 },
    },
  } satisfies ResearchSynthesis;

  expect(() => validateSynthesisExternalValidationForResults(inflatedCount, results)).toThrow('source_count');

  const blocked = {
    ...inflatedCount,
    completeness: {
      ...inflatedCount.completeness,
      external_validation: { ...inflatedCount.completeness.external_validation, status: 'blocked' },
    },
  } satisfies ResearchSynthesis;

  expect(() => checkExternal(blocked, results)).toThrow('source_count');
  expect(() => checkExternal({ ...value, topic: 'architecture' }, results)).toThrow('more independent sources');

  const conflicting = [
    results[0]!,
    result('two', '2'.repeat(64), [{ ...sources[0]!, independence_group: 'inflated-group' }, sources[1]!]),
  ];

  expect(() => validateSynthesisExternalValidationForResults(value, conflicting)).toThrow('conflicting independence');

  const oneGroup = results.map((entry) => ({
    ...entry,
    source_refs: entry.source_refs.map((researchSource) => ({ ...researchSource, independence_group: 'one-group' })),
  }));

  const api = { ...value, instruction_activation: { ...value.instruction_activation, trigger: 'api_assumption' } };
  expect(() => validateSynthesisExternalValidationForResults(api, oneGroup)).toThrow('independent source groups');
  expect(() => validateSynthesisExternalValidationForResults(api, results)).toThrow('live API/provider check');
  expect(() =>
    validateSynthesisReferencesForResults(value, [
      result('one', '1'.repeat(64), [sources[0]!, sources[0]!]),
      results[1]!,
    ]),
  ).toThrow('catalog is invalid');
});
