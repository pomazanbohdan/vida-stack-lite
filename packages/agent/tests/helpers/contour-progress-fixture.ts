import path from 'node:path';
import { expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { contourAttempts, mergeContourProgress, selectContourCampaign } from '../../tooling/contour-progress.ts';
import { mutationPartitions } from '../../tooling/mutation-partitions.ts';

export const activeCount = mutationPartitions().filter((row) => row.environment !== 'static').length;
export const oneOfActive = '**1/' + activeCount + '**';
export const zeroOfActive = '**0/' + activeCount + '**';

// Projection-only fixture subjects; these are not production coverage or confirmed mutation evidence.
export const digest = (file: string, hash = 'a') => ({ path: file, sha256: hash.repeat(64) });

export const receipt = {
  artifact: '/retained/report.json',
  commit: 'fixture-commit',
  recorded_at: '2026-10-15T00:00:00.000Z',
};

export const empty = { schema: 'VidaContourProgress/v1', attempts: [] };

const hostSource = 'src/config/host-capability.ts';
const hostTest = 'tests/host-capability-boundary.test.ts';

export function coverage() {
  return {
    schema: 'VidaBunFocusedCoverageDiagnostic/v1',
    qualification_scope: 'focused-diagnostic',
    full_qualification: false,
    function_coverage_kind: 'function-entry-binary',
    run_id: 'coverage-1',
    module_inputs: [digest(hostSource), digest('src/contracts/envelopes.ts')],
    test_selection: { contour: 'main-host', tests: [hostTest] },
    sources: [digest(hostSource)],
    test_inputs: [digest(hostTest)],
    tool_inputs: [digest('bun.lock')],
    tool_fingerprint: 'b'.repeat(64),
    shards: [{ status: 0, signal: null, error: null, unknown: false }],
    metrics: [
      {
        file: hostSource,
        coverage: Object.fromEntries(
          ['functions', 'lines', 'statements', 'branches'].map((name) => [name, { covered: 1, total: 1 }]),
        ),
        functions: [{ identity: 'fixture#function', complexity: 2, coverage: 1, crap: 2 }],
      },
    ],
  };
}

export function mutation() {
  return {
    source_inputs: [digest(hostSource), digest('src/contracts/envelopes.ts')],
    schema: 'CandidateMutationPilotReport/v2',
    run_id: 'mutation-1',
    selected_partitions: ['main-host'],
    test_inputs: [digest(hostTest), digest('tests/other.test.ts')],
    tool_inputs: [digest('bun.lock')],
    tool_fingerprint: 'c'.repeat(64),
    partition_source_bindings: [
      {
        partition: 'main-host',
        tests: [hostTest],
        source_inputs: [digest(hostSource)],
      },
    ],
    partition_statuses: { 'main-host': { Killed: 3 } },
    effective_score: 1,
    status: 'pilot-pass',
    provenance_errors: [],
    source_mismatches: [],
    baseline_errors: [],
    unknown_mutants: [],
    report_errors: [],
    empty_partitions: [],
    missing_partition_sources: [],
    extra_partition_sources: [],
    missing_package_sources: [],
    missing_sources: [],
    extra_sources: [],
    non_killed: [],
    runner_processes: [
      {
        partition: 'main-host',
        observed_exit_code: 0,
        signal: null,
        timed_out: false,
        spawn_error: null,
        output_complete: true,
        process_custody: { terminationObserved: true, processGroupTerminationObserved: true },
      },
    ],
  };
}

export function unknownMutation() {
  return {
    ...mutation(),
    status: 'unknown',
    effective_score: 719 / 744,
    partition_statuses: { 'main-host': { Killed: 722, Survived: 22 } },
    killed: 719,
    mutants: 744,
    unknown_mutants: ['778', '791', '803'].map((mutant_id) => ({ partition: 'main-host', mutant_id })),
  };
}

export function frozenCrap(c = coverage()) {
  return {
    schema: 'VidaScopedCrapBudgetReport/v1',
    status: 'scoped-proof-pass',
    contour: 'main-host',
    qualification_scope: 'declared-contour-original-source-lower-bound',
    full_qualification: false,
    historical_measurement_admitted: false,
    historical_coverage_runtime_artifacts: 'not-consumed/not-admitted',
    baseline_ref: 'b549951',
    baseline_commit: 'e'.repeat(40),
    budget_commit: 'f'.repeat(40),
    budget_file: '.agent/work/crap.json',
    budget_sha256: 'd'.repeat(64),
    original_sources: [digest(hostSource)],
    run_id: c.run_id,
    coverage_run_id: c.run_id,
    coverage_report: '/retained/coverage.json',
    coverage_report_sha256: 'a'.repeat(64),
    manifest_sha256: 'b'.repeat(64),
    sources: structuredClone(c.sources),
    test_inputs: structuredClone(c.test_inputs),
    tool_inputs: structuredClone(c.tool_inputs),
    module_inputs: structuredClone(c.module_inputs),
    test_selection: {
      ...structuredClone(c.test_selection),
      mode: 'focused-diagnostic',
      sources: c.sources.map((row) => row.path),
    },
    functions: [
      {
        identity: 'original#function',
        current_identity: 'current#function',
        original_source_complexity: 2,
        maximum_complexity: 2,
        maximum_crap: 2,
        conservative_crap_ceiling: 2,
        complexity: 2,
        coverage: 1,
        crap: 2,
        rationale: 'Scoped owner proof row.',
      },
    ],
    limits: 'Local proof only.',
  };
}

export function boundCoverage(c = coverage(), context = receipt) {
  return contourAttempts({ ...c, manifest_sha256: 'b'.repeat(64) }, context, 'a'.repeat(64));
}

export function coverageWithTwoFunctions() {
  const c = coverage();
  c.metrics[0]!.coverage.functions = { covered: 2, total: 2 };
  c.metrics[0]!.functions.push({ identity: 'fixture#second', complexity: 2, coverage: 1, crap: 2 });

  return c;
}

export function frozenCrapV2(c = coverage()) {
  const previous = frozenCrap(c);
  const originalPath = 'src/config/legacy-host-capability.ts';

  return {
    ...previous,
    schema: 'VidaScopedCrapBudgetReport/v2',
    qualification_scope: 'declared-contour-reviewed-function-budgets',
    original_sources: [digest(originalPath, 'd')],
    source_mappings: [
      {
        original_path: originalPath,
        current_path: hostSource,
        rationale: 'Reviewed source move for this projection fixture.',
      },
    ],
    functions: [
      {
        kind: 'retained',
        identity: `${originalPath}#retained`,
        current_identity: 'src/config/host-capability.ts#retained',
        original_source_complexity: 4,
        maximum_complexity: 4,
        maximum_crap: 4,
        complexity: 3,
        coverage: 1,
        crap: 3,
        rationale: 'Retained function within its reviewed budget.',
      },
      {
        kind: 'new',
        identity: 'src/config/host-capability.ts#new-function',
        current_identity: 'src/config/host-capability.ts#new-function',
        maximum_complexity: 2,
        maximum_crap: 3,
        complexity: 2,
        coverage: 1,
        crap: 2,
        rationale: 'New function has an explicit reviewed budget.',
      },
      {
        kind: 'removed',
        identity: `${originalPath}#removed-function`,
        file: originalPath,
        rationale: 'Removed function has no current measurement.',
      },
    ],
  };
}

export function projected(c = coverage(), m = mutation()) {
  return mergeContourProgress(empty, [...contourAttempts(c, receipt), ...contourAttempts(m, receipt)]);
}

export function retiredCoverage() {
  const c = coverage();
  const sources = [digest('src/contracts/public-ingress.ts'), digest('src/contracts/envelopes.ts')];

  const tests = [
    'tests/public-ingress-boundary.test.ts',
    'tests/envelopes-boundary.test.ts',
    // Historical report fixture: preserve the recorded v1 test path as old evidence.
    'tests/fuzz.test.ts',
    'tests/zombies.test.ts',
  ];

  return {
    ...c,
    sources,
    module_inputs: sources,
    test_selection: { contour: 'main-contracts', tests },
    test_inputs: tests.map((file) => digest(file)),
    metrics: sources.map(({ path: file }) => ({
      ...structuredClone(c.metrics[0]!),
      file,
      functions: [{ identity: file + '#fixture', complexity: 2, coverage: 1, crap: 2 }],
    })),
  };
}

export function unclosedCoverage(snapshot: ReturnType<typeof mergeContourProgress>) {
  return selectContourCampaign(snapshot, 'unclosed', receipt.commit, 'coverage-only').map((row) => row.name);
}

export function frozenPairs(n: number) {
  return 'Historical same-coverage-run coverage + scoped frozen CRAP pairs: **' + n + '/' + activeCount + '**';
}

export function frozenTriples(n: number) {
  return 'Separate same-coverage-run local triples with scoped frozen CRAP: **' + n + '/' + activeCount + '**';
}

export function successfulPairs(n: number) {
  return 'Historical complete coverage + assertion-confirmed mutation pair closures: **' + n + '/' + activeCount + '**';
}

export function fullCoverage(n: number) {
  return 'Historical contours with exact F/L/S/B coverage: **' + n + '/' + activeCount + '**';
}

export function verifiedFixture(prefix: string, check: (root: string) => void, label?: string) {
  const deadline = performance.now() + 5000;
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  let passed = false;

  try {
    check(root);
    passed = true;
  } finally {
    if (passed && (!label || performance.now() < deadline)) rmSync(root, { recursive: true });
    else if (label) console.error('Retained ' + label + ' fixture: ' + root);
  }
}

export function snapshots(output: string) {
  const json = path.join(output, 'CONTOUR-STATUS.json');
  const markdown = path.join(output, 'CONTOUR-STATUS.md');
  const beforeJson = readFileSync(json);
  const beforeMarkdown = readFileSync(markdown);

  return {
    beforeJson,
    unchanged: () => {
      expect(readFileSync(json)).toEqual(beforeJson);
      expect(readFileSync(markdown)).toEqual(beforeMarkdown);
    },
  };
}

export function jsonFile<T>(file: string, content: T) {
  writeFileSync(file, JSON.stringify(content));
}
