import { expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';
import { isFunctionValue } from '../src/contracts/predicate-primitives.ts';
import {
  coverageOutputPathsSha256,
  decodeCoverageShardProcessEvidence,
  mergeCoverageShardCounters,
  validateCoverageShardEvidence,
  type CoverageShardProcessEvidence,
  type CoverageShardTerminalEvidence,
} from '../tooling/coverage-shard-evidence.ts';
import * as runBunCoverageModule from '../tooling/run-bun-coverage.ts';

import { withPreload, serialPreload, assignedPreload } from './helpers/coverage-preload-fixture.ts';
import { expectRunnerFailure, launchRunner, withRunnerCandidate, write } from './helpers/coverage-runner-fixture.ts';
import { withPilot, type Pilot } from './helpers/coverage-preload-pilot.ts';

test('published measurement refuses a foreign working directory before opening either coverage lock', async () => {
  await withRunnerCandidate((root) => {
    const subject = path.join(root, 'subject');
    write(subject, '.bun-version', '0.0.1\n');

    const result = launchRunner(subject, undefined, {}, ['--published-baseline=b549951'], {
      entrypoint: '../tooling/run-bun-coverage.ts',
    });

    expectRunnerFailure(result, 'Published coverage requires the packages/agent directory');

    for (const location of [subject, root]) expect(existsSync(path.join(location, 'coverage'))).toBe(false);
  });
});

// Real captured preload, small generated subjects. This is lifecycle evidence,
// not a full production coverage report or an admitted published baseline.
for (const outcome of [
  'pass',
  'environment-mismatch',
  'assertion-failure',
  'bail-assertion-failure',
  'report-write-failure',
  'query-import',
  'uncaptured-query',
] as const) {
  test(
    outcome === 'bail-assertion-failure'
      ? 'captured preload bailout does not claim complete hook finalization'
      : `captured preload finalizes after all file hooks: ${outcome}`,

    () =>
      withPreload('lifecycle', (root) => {
        const { result, reports, environmentHash, manifest } = serialPreload(root, outcome);
        const { run_id: runId, sources, test_inputs: testInputs } = manifest;
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status, result.stderr).toBe(outcome === 'pass' || outcome === 'query-import' ? 0 : 1);

        if (outcome === 'environment-mismatch') {
          expect(result.stderr).toContain('Coverage serial environment differs from its manifest.');
          expect(existsSync(reports)).toBe(false);
        } else if (outcome === 'bail-assertion-failure') expect(result.stderr).toContain('Bailed out after 1 failure');
        else expect(result.stderr).toContain(`Ran ${outcome === 'report-write-failure' ? 3 : 2} tests across 2 files.`);

        if (outcome === 'report-write-failure') {
          expect(result.stderr).toContain('Bun coverage child report failed:');
          expect(readFileSync(reports, 'utf8')).toBe('owned obstruction');
        } else if (outcome === 'uncaptured-query') {
          expect(result.stderr).toContain('Uncaptured query-bearing module input requested by test execution:');
          expect(result.stderr).toContain(path.join('src', 'unbound.ts') + '?fresh=');
          expect(readFileSync(path.join(root, 'src/unbound.ts'), 'utf8')).toBe('export const unbound = true;\n');
        } else if (outcome === 'bail-assertion-failure' || outcome === 'environment-mismatch') {
          expect(existsSync(reports)).toBe(false);
        } else {
          const files = readdirSync(reports);
          expect(files).toHaveLength(1);
          const receipt: unknown = JSON.parse(readFileSync(path.join(reports, files[0]!), 'utf8'));
          expect(receipt).toMatchObject({ schema: 'VidaBunCoverageProcess/v1', run_id: runId, shard_id: 'bun-test' });

          if (outcome === 'pass') expect(receipt).toHaveProperty('environment_sha256', environmentHash);
          expect(receipt).toHaveProperty(['coverage', path.join(root, 'src/fixture.ts'), 'f', '0'], 4);
          expect(receipt).toHaveProperty('loaded_inputs', expect.arrayContaining([sources[0]]));

          for (const input of testInputs)
            expect(receipt).toHaveProperty('loaded_inputs', expect.arrayContaining([input]));
        }
      }),
  );
}

test.each([
  ['full current one-file', 1, 'full-current-test-set'],
  ['full current two-file', 2, 'full-current-test-set'],
  ['focused two-file', 2, 'focused-diagnostic'],
] as const)(
  'captured preload accepts the %s v3 assignment',

  (_label, fileCount, mode) =>
    withPreload('v3-lifecycle', (root) => {
      const { manifest, assignment, invocation, launch } = assignedPreload(root, fileCount, mode);
      const { tests: testFiles, run_id: runId } = manifest;
      const { output_paths: outputPaths, argv, environment_sha256: environmentDigest, shard_id: shardId } = invocation;
      expect(assignment.tests).toEqual(testFiles);
      const result = launch();
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain(
        fileCount === 1 ? 'Ran 1 test across 1 file.' : `Ran ${fileCount} tests across ${fileCount} files.`,
      );
      const receiptFiles = readdirSync(outputPaths.receipt_directory);
      expect(receiptFiles).toHaveLength(1);

      const receipt: unknown = JSON.parse(
        readFileSync(path.join(outputPaths.receipt_directory, receiptFiles[0]!), 'utf8'),
      );

      expect(receipt).toMatchObject({
        schema: 'VidaBunCoverageProcess/v2',
        run_id: runId,
        shard_id: shardId,
        assigned_tests: testFiles,
        assignment_plan_sha256: manifest.assignment_plan_sha256,
        shard_selection_sha256: assignment.selection_sha256,
        active_argv: argv,
        cwd: root,
        environment_sha256: environmentDigest,
        output_paths_sha256: coverageOutputPathsSha256(outputPaths),
      });
      expect(receipt).toHaveProperty(['coverage', path.join(root, 'src/fixture.ts'), 'f', '0'], fileCount);
    }),
  20_000,
);

test('captured preload denies a sibling after bootstrap changes the assigned-test environment', () =>
  withPreload('v3-sibling-guard', (root) => {
    const { assignments, manifest, siblingMarker, launch } = assignedPreload(root, 2, 'full-current-test-set', true);
    const testFiles = manifest.tests;
    expect(assignments).toHaveLength(2);
    const assignedTest = testFiles[0];
    const siblingTest = testFiles[1];

    if (!assignedTest || !siblingTest) throw new Error('Sibling-guard fixture requires both tests.');
    const selectedAssignment = assignments.find(({ tests }) => tests.includes(assignedTest));

    if (!selectedAssignment) throw new Error('Global v3 plan omitted the assigned test.');
    expect(selectedAssignment.tests).toEqual([assignedTest]);
    expect(assignments.some(({ tests }) => tests.includes(siblingTest))).toBe(true);

    const result = launch();
    expect(Number.isSafeInteger(result.pid) && result.pid > 0).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      'Coverage shard requested a sibling test outside its assignment: tests/two.test.ts',
    );
    expect(existsSync(siblingMarker)).toBe(false);
  }));

function checkSupervisor({ runId, observation, group, coordinationError, readyPids, runningPids }: Pilot) {
  expect(observation).toEqual({
    schema: 'VidaBunCoverageSupervisorObservation/v1',
    run_id: runId,
    outcomes: group.outcomes,
    reservationSafeToRelease: group.reservationSafeToRelease,
    resourceSafeToAdvance: false,
  });
  expect(observation).not.toHaveProperty('coverage');
  expect(observation).not.toHaveProperty('metrics');

  if (coordinationError) throw coordinationError;
  expect(new Set(readyPids).size).toBe(2);
  expect(new Set(runningPids).size).toBe(2);
  expect(group.outcomes).toHaveLength(2);
  expect<Set<number | null>>(new Set(readyPids.map(Number))).toEqual(
    new Set(group.outcomes.map(({ producer_pid }) => producer_pid)),
  );
  expect<Set<number | null>>(new Set(runningPids.map(Number))).toEqual(
    new Set(group.outcomes.map(({ producer_pid }) => producer_pid)),
  );
  expect(
    group.outcomes.every(
      ({ status, signal, error, unknown, producerTerminalKnown, directProducerAccounted }) =>
        status === 0 &&
        signal === null &&
        error === null &&
        !unknown &&
        producerTerminalKnown &&
        directProducerAccounted,
    ),
  ).toBe(true);
  expect(group.reservationSafeToRelease).toBe(true);
  expect(group.resourceSafeToAdvance).toBe(false);
  expect(group.outcomes.every(({ resourceSafeToAdvance }) => !resourceSafeToAdvance)).toBe(true);
}

function checkReport({ root, manifest, manifestPath, group, base, selection, runId }: Pilot) {
  const {
    sources,
    tests: testFiles,
    test_inputs: testInputs,
    tool_inputs: toolInputs,
    runtime_executable_sha256: runtimeHash,
    source_maps: expectedMaps,
  } = base;

  const collectCoverageShardReport = runBunCoverageModule.collectCoverageShardReport;
  expect(collectCoverageShardReport).toBeTypeOf('function');

  if (!isFunctionValue(collectCoverageShardReport))
    throw new Error('Coverage runner has no collectCoverageShardReport implementation.');
  const report = collectCoverageShardReport({ root, manifestPath, manifest, group });
  expect(report).toMatchObject({
    schema: 'VidaBunCoverageReport/v2',
    run_id: runId,
    manifest_sha256: sha256(readFileSync(manifestPath)),
    runtime_executable_sha256: runtimeHash,
    source_fingerprint: manifest.source_fingerprint,
    test_fingerprint: manifest.test_fingerprint,
    tool_fingerprint: manifest.tool_fingerprint,
    sources,
    tests: testFiles,
    test_selection: selection,
    test_inputs: testInputs,
    tool_inputs: toolInputs,
    module_inputs: manifest.module_inputs,
    execution_scope: manifest.execution_scope,
    active_argv: manifest.active_argv,
    source_maps: expectedMaps,
  });
  expect(Object.hasOwn(report, 'coverage')).toBe(false);
  expect(report.processes).toHaveLength(2);
  expect(report.shards).toHaveLength(2);

  const reportMetadata = structuredClone(report);

  const settledGroup = structuredClone(group);

  for (const change of [{ unknown: true }, { status: 9 }, { directProducerAccounted: false }]) {
    const candidate = structuredClone(group);
    Object.assign(candidate.outcomes[0]!, change);
    expect(candidate.outcomes[1]).toEqual(group.outcomes[1]);
    expect(() => collectCoverageShardReport({ root, manifestPath, manifest, group: candidate })).toThrow();
    expect(group).toEqual(settledGroup);
    expect(report).toEqual(reportMetadata);
  }

  return report;
}

function checkReceipts(
  { group, invocations, runDirectory, runId, base }: Pilot,
  report: ReturnType<typeof checkReport>,
) {
  const testFiles = base.tests;
  const processEvidence: CoverageShardProcessEvidence[] = [];
  const terminals: CoverageShardTerminalEvidence[] = report.shards;

  for (const outcome of group.outcomes) {
    const invocation = invocations.find(({ assignment }) => assignment.shard_id === outcome.shard_id)!;
    const receiptFiles = readdirSync(invocation.outputPaths.receipt_directory);
    expect(receiptFiles).toHaveLength(1);
    const processReceipt = report.processes.find(({ shard_id }) => shard_id === outcome.shard_id);
    expect(processReceipt).toBeDefined();

    if (!processReceipt) throw new Error('Coverage report omitted a pilot process receipt.');
    expect(processReceipt.file).toBe(path.posix.join(outcome.shard_id, receiptFiles[0]!));
    const receiptBytes = readFileSync(path.join(runDirectory, 'processes', processReceipt.file));
    expect(processReceipt.sha256).toBe(sha256(receiptBytes));
    expect<number | null>(processReceipt.pid).toBe(outcome.producer_pid);
    const receipt: unknown = JSON.parse(receiptBytes.toString('utf8'));
    const evidence = decodeCoverageShardProcessEvidence(receipt);
    expect(evidence).toBeDefined();

    if (!evidence) throw new Error('Pilot process receipt failed the v2 decoder.');
    expect<number | null>(evidence.pid).toBe(outcome.producer_pid);
    expect(evidence.shard_id).toBe(outcome.shard_id);
    processEvidence.push(evidence);
    expect<readonly unknown[]>(terminals).toContainEqual({
      run_id: runId,
      shard_id: outcome.shard_id,
      pid: outcome.producer_pid,
      status: outcome.status,
      signal: outcome.signal,
      error: outcome.error,
      unknown: outcome.unknown,
    });
    expect(existsSync(invocation.outputPaths.junit_file)).toBe(true);
    expect(existsSync(invocation.outputPaths.temp_directory)).toBe(true);
    expect(existsSync(invocation.outputPaths.log_file)).toBe(true);
    const childLog = readFileSync(invocation.outputPaths.log_file, 'utf8');
    expect(childLog).toContain(`PILOT-${outcome.shard_id}-stdout-marker`);
    expect(childLog).toContain(`PILOT-${outcome.shard_id}-stderr-marker`);

    for (const sibling of group.outcomes.filter(({ shard_id }) => shard_id !== outcome.shard_id)) {
      expect(childLog).not.toContain(`PILOT-${sibling.shard_id}-stdout-marker`);
      expect(childLog).not.toContain(`PILOT-${sibling.shard_id}-stderr-marker`);
    }
  }

  expect(
    processEvidence
      .map(({ assigned_tests }) => assigned_tests)
      .flat()
      .sort(),
  ).toEqual([...testFiles].sort());
  expect(processEvidence[0]!.pid).not.toBe(processEvidence[1]!.pid);

  return { processEvidence, terminals };
}

test('synthetic two-shard pilot joins supervised Bun terminals to real v2 receipts and one sparse merge', async () => {
  await withPilot((pilot) => {
    checkSupervisor(pilot);
    const report = checkReport(pilot);
    const { processEvidence, terminals } = checkReceipts(pilot, report);
    const { root, runId, manifest, base, snapshot } = pilot;

    const {
      coverage_plan: plan,
      assignment_plan_sha256: assignmentPlanSha256,
      shard_invocations: decodedInvocations,
    } = manifest;

    const {
      tests: testFiles,
      test_inputs: testInputs,
      runtime_executable_sha256: runtimeHash,
      source_maps: expectedMaps,
    } = base;

    const runBinding = {
      schema: 'VidaBunCoverageRun/v3' as const,
      run_id: runId,
      source_fingerprint: manifest.source_fingerprint,
      test_fingerprint: manifest.test_fingerprint,
      tool_fingerprint: manifest.tool_fingerprint,
      runtime_executable_sha256: runtimeHash,
      assignment_plan_sha256: assignmentPlanSha256,
      tests: testFiles,
      selected_test_inputs: testInputs,
      shard_invocations: decodedInvocations,
      snapshot_directory: snapshot,
    };

    validateCoverageShardEvidence({ run: runBinding, plan, processes: processEvidence, terminals });

    const omitted = processEvidence.slice(0, 1);
    expect(() =>
      validateCoverageShardEvidence({ run: runBinding, plan, processes: omitted, terminals: terminals.slice(0, 1) }),
    ).toThrow(/missing|receipt|shard/u);
    const siblingClaim = structuredClone(processEvidence);
    siblingClaim[0]!.assigned_tests = [...siblingClaim[1]!.assigned_tests];
    expect(() => validateCoverageShardEvidence({ run: runBinding, plan, processes: siblingClaim, terminals })).toThrow(
      /assigned test|assignment/u,
    );

    const merged = mergeCoverageShardCounters(
      expectedMaps,
      processEvidence.map(({ coverage }) => coverage),
    );

    const sharedPath = path.join(root, 'src/shared.ts');
    const seededPath = path.join(root, 'src/seeded.ts');
    expect(merged[sharedPath]?.f['0']).toBe(3);
    expect(merged[seededPath]?.f['0']).toBe(0);
    expect(Object.keys(merged).sort()).toEqual(Object.keys(expectedMaps).sort());
  });
}, 25_000);
