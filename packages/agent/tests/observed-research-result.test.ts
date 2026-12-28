import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { observeAjvCompiles } from './helpers/ajv-compile-observer.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { validateAcceptanceManifestSchema } from '../src/contracts/acceptance-manifest-schema.ts';
import {
  buildObservedResearchResult,
  researchObservationOutputContract,
  type ObservedResearchResultInput,
} from '../src/orchestration/observed-research-result.ts';
import { buildObservedSynthesisResult } from '../src/orchestration/observed-synthesis-result.ts';
import { isObjectValue } from '../src/contracts/predicate-primitives.ts';
import {
  type ObservedResearchFixture,
  type ResearchObservationOutput,
  fixture,
} from './helpers/observed-research-fixture.ts';

/** A fresh module instance, so schema compilation reuse is observed across consumers. */
async function isolatedResearchConsumer() {
  const loadedConsumer: unknown = await import(
    `../src/orchestration/observed-research-result.ts?acceptance-reuse=${randomUUID()}`
  );

  const isResearchConsumer = (
    value: unknown,
  ): value is typeof import('../src/orchestration/observed-research-result.ts') =>
    isObjectValue(value) &&
    value !== null &&
    'buildObservedResearchResult' in value &&
    typeof value.buildObservedResearchResult === 'function';

  if (!isResearchConsumer(loadedConsumer)) throw new Error('isolated observed-research-result module shape is invalid');

  return loadedConsumer;
}

function expectHostBoundIdentity(
  result: ReturnType<typeof buildObservedResearchResult>,
  input: ObservedResearchFixture,
): void {
  expect(result.result_id).toBe(`research-${input.request.action_id.slice(0, 40)}`);
  expect(result.actor).toBe(input.observation.agent_id);
  expect(result.br_ids).toEqual(input.output.br_ids);
  expect(result.pointer).toBe('.agent/work/session-handoff.v1.sqlite');
}

function withReportedSummary(input: ObservedResearchFixture, summary: string) {
  const output_digest = createHash('sha256').update(JSON.stringify(summary)).digest('hex');

  return { ...input, observation: { ...input.observation, summary, output_digest } };
}

test('uses only substantive observed research and host-bound identity', async () => {
  const input = fixture();
  const acceptanceSchemaId = 'https://vida-agent.invalid/schemas/acceptance-manifest.v1.schema.json';

  const compilation = observeAjvCompiles(
    (schema) => isObjectValue(schema) && schema !== null && '$id' in schema && schema.$id === acceptanceSchemaId,
  );

  try {
    const parsedAcceptance: unknown = JSON.parse(input.acceptanceBytes.toString('utf8'));
    expect(validateAcceptanceManifestSchema(parsedAcceptance)).toBe(true);
    const compilesAfterPrime = compilation.schemas.length;
    expect(compilesAfterPrime).toBeLessThanOrEqual(1);

    const freshConsumer = await isolatedResearchConsumer();

    const freshResult = freshConsumer.buildObservedResearchResult(input);
    expectHostBoundIdentity(freshResult, input);
    expect(() => freshConsumer.buildObservedResearchResult({ ...input, acceptanceBytes: Buffer.from('{}') })).toThrow(
      'observed research result: accepted acceptance schema is invalid',
    );
    expect(() => freshConsumer.buildObservedResearchResult({ ...input, acceptanceBytes: Buffer.from('{') })).toThrow(
      'observed research result: accepted acceptance is not JSON',
    );
    const repeatedFreshResult = freshConsumer.buildObservedResearchResult(input);
    expect(repeatedFreshResult.result_id).toBe(freshResult.result_id);
    expect(repeatedFreshResult.actor).toBe(freshResult.actor);
    expect(repeatedFreshResult.br_ids).toEqual(freshResult.br_ids);
    expect(repeatedFreshResult.pointer).toBe(freshResult.pointer);
    expect(compilation.schemas).toHaveLength(compilesAfterPrime);
  } finally {
    compilation.restore();
  }

  const result = buildObservedResearchResult(input);
  expectHostBoundIdentity(result, input);
  expect(researchObservationOutputContract.summary_json_schema).toBe(input.output.schema);
  expect(() => buildObservedResearchResult(withReportedSummary(input, 'free text'))).toThrow('not structured JSON');
  expect(() =>
    buildObservedResearchResult({
      ...input,
      observation: { ...input.observation, summary: input.observation.summary + ' ' },
    }),
  ).toThrow('observed research result: native report is outside the admitted research action');
  expect(() =>
    buildObservedResearchResult({
      ...input,
      observation: { ...input.observation, issue_id: '22222222-2222-4222-8222-222222222222' },
    }),
  ).toThrow('outside the admitted research action');

  const invalidOutputs: readonly ResearchObservationOutput[] = [
    { ...input.output, ac_ids: ['AC-FOREIGN'] },
    { ...input.output, ac_ids: [] },
    {
      ...input.output,
      source_refs: input.output.source_refs.map((source) => ({
        ...source,
        claim: source.claim.replace('AC-1', 'unbound criterion'),
      })),
    },
  ];

  for (const invalid of invalidOutputs) {
    const report = withReportedSummary(input, JSON.stringify(invalid));
    expect(() => buildObservedResearchResult(report)).toThrow('must exactly match accepted scope and be source-backed');
  }

  const provenance = { ...input.output, actor: 'forged-agent' };
  const forged = withReportedSummary(input, JSON.stringify(provenance));
  expect(() => buildObservedResearchResult(forged)).toThrow('unsupported or missing fields');
});

function synthesisFixture(): ObservedResearchFixture {
  const base = fixture();
  const stage = base.config.workflows[base.request.workflow_id]?.stages.find((item) => item.kind === 'synthesize');
  const role = stage?.assignments[0]?.role;

  if (!stage || !role) throw new Error('Test configuration requires a synthesis stage');
  const { digest: _digest, ...use } = base.activationUse;
  const body = { ...use, phase: 'plan' as const, lane: 'synthesizer' as const };

  return {
    ...base,
    request: { ...base.request, stage_id: stage.id, role },
    activationUse: { ...body, digest: canonicalJsonDigest(body) },
  };
}

test('observed research and synthesis builders keep their exact prologue error texts', () => {
  const original = fixture();
  let requestReads = 0;

  const switched = {
    ...original,
    get request() {
      return ++requestReads === 1 ? { ...original.request, action_id: 'foreign' } : original.request;
    },
  };

  expect(() => buildObservedResearchResult(switched)).toThrow('outside the admitted research action');
  expect(requestReads).toBe(1);

  for (const field of ['scopeBytes', 'acceptanceBytes'] as const) {
    let reads = 0;

    const substituted = Object.defineProperty({ ...original }, field, {
      get() {
        return ++reads === 1 ? Buffer.concat([original[field], Buffer.from(' ')]) : original[field];
      },
    });

    expect(() => buildObservedResearchResult(substituted)).toThrow('outside the admitted research action');
    expect(reads).toBe(1);
  }

  for (const [label, build, input, summaryName] of [
    ['research', buildObservedResearchResult, fixture(), 'research summary'],
    [
      'synthesis',
      (value: ObservedResearchResultInput) => buildObservedSynthesisResult({ ...value, researchResults: [] }),
      synthesisFixture(),
      'summary',
    ],
  ] as const) {
    const prefix = `observed ${label} result: `;

    for (const [value, message] of [
      [{ ...input, scopeBytes: Buffer.from('{') }, 'accepted scope is not JSON'],
      [{ ...input, scopeBytes: Buffer.from('{}') }, 'accepted scope schema is invalid'],
      [{ ...input, acceptanceBytes: Buffer.from('{') }, 'accepted acceptance is not JSON'],
      [{ ...input, acceptanceBytes: Buffer.from('{}') }, 'accepted acceptance schema is invalid'],
      [{ ...input, issueId: 'foreign' }, `native report is outside the admitted ${label} action`],
      [withReportedSummary(input, 'free text'), `${summaryName} is not structured JSON`],
      [withReportedSummary(input, '{}'), `${label} summary has unsupported or missing fields`],
    ] as const)
      expect(() => build(value)).toThrow(new Error(prefix + message));
  }
});
