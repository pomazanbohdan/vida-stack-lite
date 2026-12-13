import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertCrapPlanPrerequisites,
  buildScopedCrapBudgetReportV1,
  scopedCrapFunctionProof,
} from '../tooling/crap-gate.ts';
import { assertMutationSummary, readBudgetPlan } from '../tooling/quality-final.ts';
import { qualityFingerprint, type CoverageInputs } from '../tooling/bun-coverage-evidence.ts';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { checkQualityReadFailure, qualityReadFaults } from './helpers/quality-read-fault.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalBudgetPlan = process.env.VIDA_CRAP_BUDGET_PLAN;
const temporaryRoots: string[] = [];

test('scoped lower-bound proof preserves ceilings without admitting historical measurements', () => {
  const original = [{ identity: 'original', complexity: 3 }];
  const current = [{ identity: 'current', complexity: 2, coverage: 1, crap: 2 }];

  const budget = [
    {
      identity: 'original',
      current_identity: 'current',
      baseline_complexity: 3,
      max_complexity: 3,
      max_crap: 12,
      rationale: 'Frozen synthetic unit correspondence',
    },
  ];

  const [row] = scopedCrapFunctionProof(original, current, budget);
  expect(row).toMatchObject({ original_source_complexity: 3, conservative_crap_ceiling: 3, complexity: 2, crap: 2 });
  expect(row).not.toHaveProperty('baseline_coverage');
  expect(row).not.toHaveProperty('baseline_crap');

  for (const change of [{ coverage: 0 }, { crap: 3 }, { complexity: 4, crap: 4 }])
    expect(() => scopedCrapFunctionProof(original, [{ ...current[0]!, ...change }], budget)).toThrow(
      /uncovered, malformed or exceeds/,
    );

  for (const change of [{ baseline_complexity: 4 }, { max_complexity: 4 }, { max_crap: 2 }])
    expect(() => scopedCrapFunctionProof(original, current, [{ ...budget[0]!, ...change }])).toThrow(/ceilings/);

  for (const rows of [[], [...budget, ...budget], [{ ...budget[0]!, current_identity: 'missing' }]])
    expect(() => scopedCrapFunctionProof(original, current, rows)).toThrow();
  expect(() => scopedCrapFunctionProof([...original, ...original], current, [...budget, ...budget])).toThrow(
    /duplicated/,
  );
  expect(() => scopedCrapFunctionProof(original, [...current, ...current], budget)).toThrow(/duplicated/);
});

test('scoped v1 producer builds the same serialized report without mutating its inputs', () => {
  const functions = scopedCrapFunctionProof(
    [{ identity: 'original', complexity: 3 }],
    [{ identity: 'current', complexity: 2, coverage: 1, crap: 2 }],
    [
      {
        identity: 'original',
        current_identity: 'current',
        baseline_complexity: 3,
        max_complexity: 3,
        max_crap: 12,
        rationale: 'Frozen synthetic unit correspondence',
      },
    ],
  );

  const inputs: CoverageInputs = {
    sources: [],
    source_fingerprint: 'a'.repeat(64),
    tests: [],
    test_selection: { mode: 'full-current-test-set', tests: [] },
    test_inputs: [],
    test_fingerprint: 'b'.repeat(64),
    tool_inputs: [],
    tool_fingerprint: 'c'.repeat(64),
    module_inputs: [],
    input_bytes: {},
  };

  const input = {
    contour: 'sample',
    baselineRef: 'baseline',
    baselineCommit: 'baseline-commit',
    budgetCommit: 'budget-commit',
    budgetFile: 'budget.json',
    budgetSha256: 'd'.repeat(64),
    originalSources: [{ path: 'original.ts', sha256: 'e'.repeat(64) }],
    coveragePath: '/retained/coverage.json',
    functions,
    validation: { report: { run_id: 'run', manifest_sha256: 'f'.repeat(64) }, report_sha256: '1'.repeat(64), inputs },
  };

  const before = structuredClone(input);

  const expected = {
    schema: 'VidaScopedCrapBudgetReport/v1',
    status: 'scoped-proof-pass',
    contour: 'sample',
    qualification_scope: 'declared-contour-original-source-lower-bound',
    full_qualification: false,
    historical_measurement_admitted: false,
    historical_coverage_runtime_artifacts: 'not-consumed/not-admitted',
    baseline_ref: 'baseline',
    baseline_commit: 'baseline-commit',
    budget_commit: 'budget-commit',
    budget_file: 'budget.json',
    budget_sha256: 'd'.repeat(64),
    original_sources: input.originalSources,
    run_id: 'run',
    coverage_run_id: 'run',
    coverage_report: '/retained/coverage.json',
    coverage_report_sha256: '1'.repeat(64),
    manifest_sha256: 'f'.repeat(64),
    sources: inputs.sources,
    test_inputs: inputs.test_inputs,
    tool_inputs: inputs.tool_inputs,
    module_inputs: inputs.module_inputs,
    test_selection: inputs.test_selection,
    functions,
    limits:
      'Local conservative CRAP proof only; complete closure separately requires exact coverage and assertion-confirmed mutation. The partial lineage is not an executable global plan. Historical coverage/CRAP are not admitted.',
  };

  expect(JSON.stringify(buildScopedCrapBudgetReportV1(input), null, 2) + '\n').toBe(
    JSON.stringify(expected, null, 2) + '\n',
  );
  expect(input).toEqual(before);
});

test('final quality rejects a perfect selected mutation pilot even with matching input identities', () => {
  const inputs: CoverageInputs = {
    sources: [],
    source_fingerprint: 'a'.repeat(64),
    tests: [],
    test_selection: { mode: 'full-current-test-set', tests: [] },
    test_inputs: [],
    test_fingerprint: 'b'.repeat(64),
    tool_inputs: [],
    tool_fingerprint: 'c'.repeat(64),
    module_inputs: [],
    input_bytes: {},
  };

  const summary = {
    schema: 'CandidateMutationReport/v4',
    qualification_scope: 'full',
    full_qualification: true,
    mutant_map: {
      schema: 'CandidateMutantMap/v1',
      file: 'global-mutant-map.json',
      sha256: 'd'.repeat(64),
      bytes: 1,
      globally_qualified: true,
    },
    status: 'pass',
    input_fingerprint: qualityFingerprint(inputs),
    source_fingerprint: inputs.source_fingerprint,
    test_fingerprint: inputs.test_fingerprint,
    tool_fingerprint: inputs.tool_fingerprint,
    required_effective_score: 1,
    effective_score: 1,
    mutants: 2,
    killed: 2,
    non_killed: [],
    unknown_mutants: [],
  };

  expect(() => assertMutationSummary(summary, inputs)).not.toThrow();

  for (const mutant_map of [
    undefined,
    null,
    { ...summary.mutant_map, globally_qualified: false },
    { ...summary.mutant_map, sha256: 'stale' },
    { ...summary.mutant_map, file: '../global-mutant-map.json' },
  ])
    expect(() => assertMutationSummary({ ...summary, mutant_map }, inputs)).toThrow('global mutant map binding');

  for (const status of ['pass', 'pilot-pass'])
    expect(() =>
      assertMutationSummary(
        { ...summary, schema: 'CandidateMutationPilotReport/v2', status, full_qualification: false },
        inputs,
      ),
    ).toThrow(/100% confirmed assertion-caused Killed/);
});

function fixtureRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'final-quality-plan-prerequisite-'));
  temporaryRoots.push(root);

  return root;
}

afterEach(() => {
  if (originalBudgetPlan === undefined) delete process.env.VIDA_CRAP_BUDGET_PLAN;
  else process.env.VIDA_CRAP_BUDGET_PLAN = originalBudgetPlan;

  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('CRAP prerequisite denies an explicit non-executable partial-plan marker', () => {
  const root = path.resolve(packageRoot, '../..');

  const partialPlanMarker = {
    schema: 'VidaReviewedFunctionLineagePartial/v1',
    status: 'SOURCE_LINEAGE_ONLY_NON_EXECUTABLE_NOT_EXHAUSTIVE',
    baseline_ref: 'b549951',
  };
  // This synthetic marker exercises rejection only; it is not genuine baseline evidence.

  expect(() => assertCrapPlanPrerequisites(partialPlanMarker, root)).toThrow(/schema or published baseline ref/u);
});

/** Only the prerequisite is under test. This fixture supplies no baseline evidence. */
function prerequisitePlan(report: string) {
  return {
    schema: 'VidaCrapBudgetPlan/v1',
    baseline_ref: 'b549951',
    baseline_coverage_report_ref: report,
    baseline_coverage_report_sha256: 'a'.repeat(64),
    baseline_functions: [{ identity: 'shape-only' }],
    new_functions: [],
    removed_functions: [],
    new_sources: [],
    removed_sources: [],
  };
}

test('CRAP prerequisite accepts a nonempty disposition shape with no actual removal roles', () => {
  const root = path.resolve(packageRoot, '../..');
  const plan = prerequisitePlan('packages/agent/coverage/bun-unified/coverage-final.json');
  expect(() => assertCrapPlanPrerequisites(plan, root)).not.toThrow();
});

test('CRAP prerequisite rejects evidence paths that normalize to the repository parent', () => {
  const root = path.resolve(packageRoot, '../..');
  const plan = prerequisitePlan('packages/agent/../../..');
  expect(() => assertCrapPlanPrerequisites(plan, root)).toThrow(/inside the Source repository/u);
});

test('final quality budget preflight rejects malformed, incomplete, non-exhaustive, non-executable, and wrong-baseline plans', async () => {
  const root = fixtureRoot();
  const planPath = path.join(root, 'plan.json');

  const plan = {
    schema: 'VidaCrapBudgetPlan/v1',
    baseline_ref: 'b549951',
    baseline_coverage_report_ref: 'packages/agent/coverage/bun-unified/coverage-final.json',
    baseline_coverage_report_sha256: 'a'.repeat(64),
    baseline_functions: [],
    new_functions: [],
    removed_functions: [],
    new_sources: [],
    removed_sources: [],
  };

  const cases: { name: string; bytes: string }[] = [
    { name: 'malformed JSON', bytes: '{' },
    {
      name: 'incomplete exact disposition arrays',
      bytes: JSON.stringify({ ...plan, removed_sources: undefined }),
    },
    { name: 'no baseline or removed function dispositions', bytes: JSON.stringify(plan) },
    { name: 'explicitly non-exhaustive plan', bytes: JSON.stringify({ ...plan, exhaustive: false }) },
    {
      name: 'explicitly non-executable plan',
      bytes: JSON.stringify({ ...plan, status: 'SOURCE_LINEAGE_ONLY_NON_EXECUTABLE_NOT_EXHAUSTIVE' }),
    },
    { name: 'wrong published baseline', bytes: JSON.stringify({ ...plan, baseline_ref: 'different-baseline' }) },
  ];

  for (const item of cases) {
    writeFileSync(planPath, item.bytes);
    process.env.VIDA_CRAP_BUDGET_PLAN = planPath;
    await expectRejection(readBudgetPlan(), /./u);
  }
});

test.each(qualityReadFaults)('budget reader preserves $label failures before plan validation', async (fault) => {
  const plan = path.join(fixtureRoot(), 'plan.json');
  writeFileSync(plan, '{}');
  process.env.VIDA_CRAP_BUDGET_PLAN = plan;
  await checkQualityReadFailure(plan, fault, readBudgetPlan);
});

test('final quality budget preflight rejects a missing frozen plan before creating run inventory', async () => {
  const root = fixtureRoot();
  const missingPath = path.join(root, 'missing-plan.json');
  process.env.VIDA_CRAP_BUDGET_PLAN = missingPath;
  const failure = await rejectionReason(readBudgetPlan());
  expect(failure).toBeInstanceOf(Error);

  if (!(failure instanceof Error)) throw new Error('Budget preflight rejection is not an Error');
  expect(failure.message).toContain('ENOENT');
  expect(failure.message).toContain(missingPath);
});
