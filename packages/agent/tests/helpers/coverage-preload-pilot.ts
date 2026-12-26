import { expect } from 'bun:test';
import {
  closeSync,
  existsSync,
  openSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executionBudget } from '../../bin/bun.ts';

import { coverageEnvironmentSha256, sha256 } from '../../tooling/bun-coverage-evidence.ts';
import {
  decodeCoverageShardInvocations,
  decodeCoverageShardPlan,
  coverageAssignmentPlanSha256,
} from '../../tooling/coverage-shard-evidence.ts';
import {
  prepareCoverageShardLaunches,
  recordCoverageProducerGroup,
  superviseCoverageProducers,
} from '../../tooling/run-bun-coverage.ts';
import { canonicalCoverageReviewScope } from '../../tooling/coverage-shard-eligibility.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

import { capture, preloadInputs } from './coverage-preload-fixture.ts';

function pilotInputs(root: string) {
  const markerDirectory = path.join(root, 'pilot-markers');
  mkdirSync(markerDirectory, { recursive: true });

  const sharedSource = 'export function hit() { return 1; }\n';
  const seededSource = 'export function neverLoaded() { return 2; }\n';
  const testFiles = ['tests/pilot-a.test.ts', 'tests/pilot-b.test.ts'];
  const inputs = preloadInputs();
  inputs.set('src/shared.ts', Buffer.from(sharedSource));
  inputs.set('src/seeded.ts', Buffer.from(seededSource));

  for (const [index, testFile] of testFiles.entries()) {
    const shardId = `shard-${String(index + 1).padStart(4, '0')}`;
    const calls = index === 0 ? 'expect(hit()).toBe(1);' : 'expect(hit()).toBe(1); expect(hit()).toBe(1);';
    inputs.set(
      testFile,
      Buffer.from(
        "import { test, expect } from 'bun:test';\n" +
          "import { existsSync, writeFileSync } from 'node:fs';\n" +
          "import path from 'node:path';\n" +
          "import { hit } from '../src/shared.ts';\n" +
          'const markers = process.env.VIDA_COVERAGE_PILOT_MARKERS!;\n' +
          `const shard = ${JSON.stringify(shardId)};\n` +
          "const marker = (name: string) => path.join(markers, shard + '-' + name);\n" +
          'const waitFor = async (file: string) => { while (!existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 10)); };\n' +
          "test('pilot body waits at a shared barrier', async () => {\n" +
          "  writeFileSync(marker('ready'), String(process.pid));\n" +
          "  await waitFor(path.join(markers, 'go'));\n" +
          "  writeFileSync(marker('running'), String(process.pid));\n" +
          "  await waitFor(path.join(markers, 'release'));\n" +
          `  process.stdout.write(${JSON.stringify(`PILOT-${shardId}-stdout-marker`)} + '\\n');\n` +
          `  process.stderr.write(${JSON.stringify(`PILOT-${shardId}-stderr-marker`)} + '\\n');\n` +
          `  ${calls}\n` +
          '});\n',
      ),
    );
  }

  const { base, snapshot, runDirectory } = capture(root, inputs, ['src/shared.ts', 'src/seeded.ts'], testFiles);

  const {
    run_id: runId,
    sources,
    test_inputs: testInputs,
    tool_inputs: toolInputs,
    runtime_executable_sha256: runtimeHash,
  } = base;

  const selection = { mode: 'full-current-test-set' as const, tests: testFiles };
  const packageStat = statSync(root, { bigint: true });

  const reviewScopeInputs = {
    source_fingerprint: sha256(JSON.stringify(sources)),
    test_fingerprint: sha256(JSON.stringify(testInputs)),
    tool_fingerprint: sha256(JSON.stringify(toolInputs)),
    configuration_fingerprint: sha256(
      JSON.stringify(
        toolInputs.filter(({ path: file }) => ['.bun-version', 'bunfig.toml', 'package.json'].includes(file)),
      ),
    ),
    runtime_executable_sha256: runtimeHash,
    environment_sha256: coverageEnvironmentSha256({
      ...process.env,
      TMPDIR: path.resolve(os.tmpdir()),
      VIDA_COVERAGE_PILOT_MARKERS: markerDirectory,
    }),
    bun_version: process.versions.bun,
    provider: 'synthetic-fixture',
    platform: process.platform,
    architecture: process.arch,
    package_root_identity_sha256: sha256(
      JSON.stringify({ dev: packageStat.dev.toString(), ino: packageStat.ino.toString() }),
    ),
  };

  const reviewScope = canonicalCoverageReviewScope(reviewScopeInputs);

  const reviews = testInputs.map((entry) => ({
    test_file: entry.path,
    test_sha256: entry.sha256,
    review_scope_sha256: reviewScope,
    shared_resources: [],
    exclusive_run: false,
    reviewer_ref: 'synthetic-two-shard-lifecycle-pilot',
  }));

  const eligibility = {
    schema: 'VidaCoverageShardEligibility/v1',
    scope: reviewScopeInputs,
    review_scope_sha256: reviewScope,
    reviews,
  };

  const prepared = prepareCoverageShardLaunches({
    root,
    temporary_root: path.resolve(os.tmpdir()),
    run_id: runId,
    scope: reviewScopeInputs,
    selected_test_inputs: testInputs,
    eligibility,
    environment: { ...process.env, VIDA_COVERAGE_PILOT_MARKERS: markerDirectory },
  });

  expect(prepared.status).toBe('prepared');

  if (prepared.status !== 'prepared') throw new Error('Pilot resource review denied the initial wave.');

  return { base, root, runId, selection, snapshot, runDirectory, markerDirectory, prepared };
}

type LogHandle = { fd: number; closeAttempted: boolean };

function preparePilot(root: string, ownedLogFds: LogHandle[]) {
  const { base, runId, selection, snapshot, runDirectory, markerDirectory, prepared } = pilotInputs(root);
  const { tests: testFiles } = base;
  const planned = prepared.plan;
  expect(planned.waves).toHaveLength(1);
  expect(planned.waves[0]?.assignments).toHaveLength(2);
  const plan = decodeCoverageShardPlan(planned);
  expect(plan).toBeDefined();

  if (!plan) throw new Error('Pilot planner output did not decode.');
  const assignments = plan.waves[0]!.assignments;
  expect(assignments.flatMap(({ tests }) => tests).sort()).toEqual([...testFiles].sort());

  const invocations = prepared.launches.map((launch) => {
    const assignment = assignments.find(({ shard_id }) => shard_id === launch.shard_id);
    const invocation = prepared.invocations.find(({ shard_id }) => shard_id === launch.shard_id);

    if (!assignment || !invocation) throw new Error('Prepared pilot omitted a shard binding.');
    mkdirSync(invocation.output_paths.temp_directory, { recursive: true });
    mkdirSync(path.dirname(invocation.output_paths.log_file), { recursive: true });
    const logFd = openSync(invocation.output_paths.log_file, 'wx', 0o600);
    ownedLogFds.push({ fd: logFd, closeAttempted: false });

    return {
      assignment,
      argv: invocation.argv,
      outputPaths: invocation.output_paths,
      logFd,
      environment: launch.env,
      invocation,
    };
  });

  const decodedInvocations = decodeCoverageShardInvocations(invocations.map(({ invocation }) => invocation));
  expect(decodedInvocations).toBeDefined();

  if (!decodedInvocations) throw new Error('Pilot invocation bindings did not decode.');
  const allOutputPaths = decodedInvocations.flatMap(({ output_paths }) => Object.values(output_paths));
  expect(new Set(allOutputPaths).size).toBe(allOutputPaths.length);

  const assignmentPlanSha256 = coverageAssignmentPlanSha256(plan, decodedInvocations);
  const manifestPath = path.join(runDirectory, 'manifest.json');

  const manifest = {
    schema: 'VidaBunCoverageRun/v3' as const,

    ...base,
    test_selection: selection,
    active_argv: [],
    execution_scope: { qualification: 'untrusted-two-shard-native-lifecycle-pilot' },
    coverage_plan: plan,
    assignment_plan_sha256: assignmentPlanSha256,
    shard_invocations: decodedInvocations,
    shard_temporary_root: path.resolve(os.tmpdir()),
  };

  writeFileSync(manifestPath, JSON.stringify(manifest));

  return {
    root,
    runDirectory,
    runId,
    snapshot,
    assignments,
    invocations,
    manifest,
    manifestPath,
    markerDirectory,
    base,
    selection,
  };
}

async function supervise(
  pilot: ReturnType<typeof preparePilot>,
  budget: ReturnType<typeof executionBudget>,
  closeOwnedLogFds: () => unknown[],
) {
  const { root, runDirectory, runId, assignments, invocations, markerDirectory } = pilot;
  let settledGroup: Awaited<ReturnType<typeof superviseCoverageProducers>> | undefined;

  const groupPromise = superviseCoverageProducers(
    invocations.map(({ assignment, argv, environment, logFd }) => ({
      shard_id: assignment.shard_id,
      args: argv,
      cwd: root,
      env: environment,
      maximum_duration_ms: 15_000,
      log_fd: logFd,
    })),
    budget,
  ).then((group) => {
    settledGroup = group;

    return group;
  });

  const waitForMarkers = async (suffix: string) => {
    const targets = assignments.map(({ shard_id }) => path.join(markerDirectory, `${shard_id}-${suffix}`));

    while (!targets.every(existsSync)) {
      if (settledGroup) throw new Error('Pilot producers terminated before the ' + suffix + ' boundary.');
      await new Promise((resolve) => setTimeout(resolve, Math.min(20, budget.remaining())));
    }

    return targets.map((target) => readFileSync(target, 'utf8'));
  };

  let coordinationError: unknown;
  let readyPids: string[] = [];
  let runningPids: string[] = [];

  try {
    readyPids = await waitForMarkers('ready');
    writeFileSync(path.join(markerDirectory, 'go'), 'go');
    runningPids = await waitForMarkers('running');
  } catch (error) {
    coordinationError = error;
  } finally {
    // Release both real test bodies even when readiness fails, then account
    // every attempted producer before reporting or retaining this fixture.
    writeFileSync(path.join(markerDirectory, 'go'), 'go');
    writeFileSync(path.join(markerDirectory, 'release'), 'release');
  }

  const group = await groupPromise;
  const closeErrors = closeOwnedLogFds();

  if (closeErrors.length) throw new AggregateError(closeErrors, 'Pilot parent-owned log descriptors failed to close.');
  const observationPath = path.join(runDirectory, 'supervisor-observation.json');
  recordCoverageProducerGroup(observationPath, runId, group);
  const observation: unknown = JSON.parse(readFileSync(observationPath, 'utf8'));

  return { ...pilot, observation, group, readyPids, runningPids, coordinationError };
}

export type Pilot = Awaited<ReturnType<typeof supervise>>;

export async function withPilot(check: (pilot: Pilot) => void) {
  const budget = executionBudget(20_000, 1_000);
  const root = mkdtempSync(path.join(os.tmpdir(), 'untrusted-two-shard-coverage-pilot-'));
  let ownedTemporaryRunRoot: string | undefined;
  let passed = false;
  let bodyFailed = false;
  let bodyError: unknown;
  let descriptorCloseErrors: unknown[] = [];
  const ownedLogFds: LogHandle[] = [];

  const closeOwnedLogFds = (): unknown[] => {
    const errors: unknown[] = [];

    for (const owned of ownedLogFds) {
      if (owned.closeAttempted) continue;
      owned.closeAttempted = true;

      try {
        closeSync(owned.fd);
      } catch (error) {
        errors.push(error);
      }
    }

    return errors;
  };

  try {
    const pilot = preparePilot(root, ownedLogFds);
    ownedTemporaryRunRoot = path.join(path.resolve(os.tmpdir()), 'vida-coverage-' + pilot.runId);
    check(await supervise(pilot, budget, closeOwnedLogFds));
    passed = true;
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
  } finally {
    descriptorCloseErrors = closeOwnedLogFds();
  }

  if (descriptorCloseErrors.length > 0) {
    const cause = bodyFailed ? [bodyError, ...descriptorCloseErrors] : descriptorCloseErrors;
    console.error('Preserved untrusted two-shard pilot fixture after log descriptor close failure at ' + root);
    throw new AggregateError(cause, 'Pilot log descriptor cleanup failed.');
  }

  if (bodyFailed) {
    console.error('Preserved failed untrusted two-shard pilot fixture at ' + root);
    throw bodyError;
  }

  if (!passed) throw new Error('Untrusted two-shard pilot ended without completing its assertions.');

  try {
    const exhaustedProducerBudget = executionBudget(1, 1);
    expect(() => exhaustedProducerBudget.remaining()).toThrow('Execution budget exhausted before child launch.');
    expect(existsSync(path.join(root, 'coverage', 'bun-unified', 'runs'))).toBe(true);
    const runDirectory = path.join(root, 'coverage', 'bun-unified', 'runs');
    const runIds = readdirSync(runDirectory);
    expect(runIds).toHaveLength(1);
    const runId = runIds[0];

    if (!isStringValue(runId)) throw new Error('Retained pilot run identity missing.');
    expect(existsSync(path.join(runDirectory, runId, 'supervisor-observation.json'))).toBe(true);
    budget.remaining();
  } catch (error) {
    console.error('Preserved untrusted two-shard pilot fixture after budget exhaustion at ' + root);
    throw error;
  }

  try {
    if (ownedTemporaryRunRoot) rmSync(ownedTemporaryRunRoot, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  } catch (error) {
    console.error('Preserved untrusted two-shard pilot fixture after cleanup failure at ' + root);
    throw error;
  }
}
