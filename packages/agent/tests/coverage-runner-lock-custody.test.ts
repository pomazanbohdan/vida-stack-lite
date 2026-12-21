import { expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import {
  createRunnerCandidate,
  launchInertTimeoutFixture,
  launchRunner,
  writeCaptureProbe,
} from './helpers/coverage-runner-fixture.ts';

test('real Bun coverage runner preserves a foreign lock and artifacts before staging a run', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const outputRoot = path.join(root, 'coverage', 'bun-unified');
    const runs = path.join(outputRoot, 'runs');
    mkdirSync(runs, { recursive: true });
    const existingRun = path.join(runs, 'preexisting-run');
    mkdirSync(existingRun);
    writeFileSync(path.join(existingRun, 'sentinel'), 'existing run bytes\n');

    const reportPath = path.join(outputRoot, 'coverage-final.json');
    const stagingPath = path.join(outputRoot, '.coverage-final-foreign.staging.json');
    const lockPath = path.join(outputRoot, 'coverage-run.lock');
    const reportBytes = Buffer.from('existing report bytes\n');
    const stagingBytes = Buffer.from('foreign staging bytes\n');
    const lockBytes = Buffer.from('{"schema":"foreign-lock"}\n');
    writeFileSync(reportPath, reportBytes);
    writeFileSync(stagingPath, stagingBytes);
    writeFileSync(lockPath, lockBytes);
    const artifactIdentities = [reportPath, stagingPath, lockPath].map((file) => lstatSync(file, { bigint: true }));
    const priorRuns = readdirSync(runs).sort();

    const preload = writeCaptureProbe(root, "throw new Error('capture should not run under a foreign lock');");
    const result = launchRunner(root, preload);

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Bun coverage run is already locked; preserve existing custody.');
    expect(readFileSync(reportPath)).toEqual(reportBytes);
    expect(readFileSync(stagingPath)).toEqual(stagingBytes);
    expect(readFileSync(lockPath)).toEqual(lockBytes);

    for (const [index, file] of [reportPath, stagingPath, lockPath].entries()) {
      const before = artifactIdentities[index];

      if (!before) throw new Error('Artifact identity was not captured.');
      const after = lstatSync(file, { bigint: true });
      expect(after.dev).toBe(before.dev);
      expect(after.ino).toBe(before.ino);
    }

    expect(readdirSync(runs).sort()).toEqual(priorRuns);
    expect(existsSync(path.join(root, 'coverage-capture-probe.json'))).toBe(false);
    expect(existsSync(path.join(outputRoot, '.coverage-final.json.tmp-' + process.pid))).toBe(false);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed coverage runner lock fixture at ${root}`);
  }
});

test('real Bun coverage runner captures once under its owned lock and cleans up after capture failure', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const outputRoot = path.join(root, 'coverage', 'bun-unified');
    const preload = writeCaptureProbe(root, "throw new Error('controlled capture failure');");
    const result = launchRunner(root, preload);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('controlled capture failure');
    expect(readFileSync(path.join(root, 'typecheck.marker'), 'utf8')).toBe('ran');
    const observation: unknown = JSON.parse(readFileSync(path.join(root, 'coverage-capture-probe.json'), 'utf8'));
    expect(observation).toMatchObject({ calls: 1 });

    if (!isObjectValue(observation) || observation === null || !('dev' in observation) || !('ino' in observation))
      throw new Error('Owned lock observation is missing.');
    expect(existsSync(path.join(outputRoot, 'coverage-run.lock'))).toBe(false);
    expect(existsSync(path.join(outputRoot, 'runs'))).toBe(false);
    expect(readdirSync(outputRoot)).toEqual(['operation-outcomes']);
    const outcomeDirectory = path.join(outputRoot, 'operation-outcomes');
    const outcomeFiles = readdirSync(outcomeDirectory);
    expect(outcomeFiles).toHaveLength(1);
    const outcomeFile = outcomeFiles[0];

    if (!outcomeFile) throw new Error('Controlled capture failure outcome was not recorded.');
    const operation: unknown = JSON.parse(readFileSync(path.join(outcomeDirectory, outcomeFile), 'utf8'));
    expect(operation).toMatchObject({
      schema: 'VidaBunCoverageOperationOutcome/v1',
      status: 'BLOCKED',
      phase: 'preflight',
      producer_outcomes: [],
      execution_complete: false,
      report_complete: false,
      quality_complete: false,
      original_error_diagnostic: { message: 'controlled capture failure' },
    });
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed coverage single-capture fixture at ${root}`);
  }
});

test('real Bun coverage runner preserves a foreign replacement lock after capture failure', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const outputRoot = path.join(root, 'coverage', 'bun-unified');
    const foreignPath = path.join(root, 'foreign-lock.json');
    const foreignBytes = Buffer.from('{"schema":"foreign-replacement"}\n');

    const preload = writeCaptureProbe(
      root,
      `unlinkSync(lockPath);
    writeFileSync(lockPath, ${JSON.stringify(foreignBytes.toString('utf8'))}, { flag: 'wx' });
    const foreign = lstatSync(lockPath, { bigint: true });
    writeFileSync(${JSON.stringify(foreignPath)}, JSON.stringify({ dev: String(foreign.dev), ino: String(foreign.ino) }));
    throw new Error('capture failed after foreign lock replacement');`,
    );

    const result = launchRunner(root, preload);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('capture failed after foreign lock replacement');
    expect(result.stderr).toContain('Coverage lock path no longer identifies the owned lock; preserve it.');
    const lockPath = path.join(outputRoot, 'coverage-run.lock');
    expect(readFileSync(lockPath)).toEqual(foreignBytes);
    const foreignIdentity: unknown = JSON.parse(readFileSync(foreignPath, 'utf8'));
    const current = lstatSync(lockPath, { bigint: true });

    if (
      !isObjectValue(foreignIdentity) ||
      foreignIdentity === null ||
      !('dev' in foreignIdentity) ||
      !isStringValue(foreignIdentity.dev) ||
      !('ino' in foreignIdentity) ||
      !isStringValue(foreignIdentity.ino)
    )
      throw new Error('Foreign replacement identity is missing.');
    expect(String(current.dev)).toBe(foreignIdentity.dev);
    expect(String(current.ino)).toBe(foreignIdentity.ino);
    expect(existsSync(path.join(outputRoot, 'runs'))).toBe(false);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed coverage foreign-swap fixture at ${root}`);
  }
});

test('real Bun coverage runner rejects captured pin drift before staging', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const outputRoot = path.join(root, 'coverage', 'bun-unified');
    const preload = writeCaptureProbe(root, "return { input_bytes: { '.bun-version': Buffer.from('0.0.0\\n') } };");
    const result = launchRunner(root, preload);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Captured Bun version differs from the selected runtime pin.');
    const observation: unknown = JSON.parse(readFileSync(path.join(root, 'coverage-capture-probe.json'), 'utf8'));
    expect(observation).toMatchObject({ calls: 1 });
    expect(existsSync(path.join(outputRoot, 'coverage-run.lock'))).toBe(false);
    expect(existsSync(path.join(outputRoot, 'runs'))).toBe(false);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed coverage pin fixture at ${root}`);
  }
});

test('an asynchronously observed coverage producer timeout retains the run but releases its reservation', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const result = launchInertTimeoutFixture(root);

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Bun Test outcome is UNKNOWN');
    const outputRoot = path.join(root, 'coverage/bun-unified');
    const runs = readdirSync(path.join(outputRoot, 'runs'));
    expect(runs).toHaveLength(1);
    const runId = runs[0];

    if (!isStringValue(runId)) throw new Error('Retained coverage run identity missing');
    const manifest: unknown = JSON.parse(readFileSync(path.join(outputRoot, 'runs', runId, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({
      execution_scope: {
        shard_eligibility: {
          status: 'serial-fallback',
          reason: 'review-artifact-unavailable',
        },
      },
    });
    const processDirectory = path.join(outputRoot, 'runs', runId, 'processes');
    expect(readdirSync(processDirectory)).toEqual(['observations']);
    expect(existsSync(path.join(outputRoot, 'coverage-final.json'))).toBe(false);
    const child: unknown = JSON.parse(readFileSync(path.join(root, 'direct-child-outcome.json'), 'utf8'));
    expect(child).toMatchObject({ status: null, signal: 'SIGKILL' });
    expect(child).toMatchObject({
      stdio: ['ignore', 'inherit', 'inherit'],
      buffered_output: false,
      test_timeout: '5000',
      kill_signal: 'SIGKILL',
    });
    expect(child).toHaveProperty('pid');

    if (!isObjectValue(child) || child === null || !('pid' in child) || !isNumberValue(child.pid))
      throw new Error('Expected the native async producer PID');
    expect(child.pid).toBeGreaterThan(0);

    const supervisor: unknown = JSON.parse(
      readFileSync(path.join(processDirectory, 'observations', 'supervisor.json'), 'utf8'),
    );

    expect(supervisor).toEqual({
      schema: 'VidaBunCoverageSupervisorObservation/v1',
      run_id: runId,
      outcomes: [
        {
          shard_id: 'bun-test',
          producer_pid: child.pid,
          status: null,
          signal: 'SIGKILL',
          timeout_observed: false,
          error: null,
          unknown: true,
          launch_attempted: true,
          producerTerminalKnown: true,
          directProducerAccounted: true,
          resourceSafeToAdvance: false,
        },
      ],
      reservationSafeToRelease: true,
      resourceSafeToAdvance: false,
    });
    expect(child).toHaveProperty('timeout_ms');

    if (!isObjectValue(child) || child === null || !('timeout_ms' in child))
      throw new Error('Expected bounded native async producer timeout');
    expect(child.timeout_ms).toBe(100);
    // The owner uses its explicit timer, rather than an opaque spawn timeout.
    expect(child).not.toHaveProperty('suite_timeout');

    const operation: unknown = JSON.parse(
      readFileSync(path.join(outputRoot, 'operation-outcomes', runId + '.json'), 'utf8'),
    );

    expect(operation).toMatchObject({
      run_id: runId,
      status: 'UNKNOWN',
      retention_required: true,
      execution_complete: false,
      report_complete: false,
      quality_complete: false,
      direct_accounted_count: 1,
      resource_safe_to_advance: false,
      producer_observations: [{ timeout_observed: false, sigkill_observed: true, unknown: true }],
    });
    expect(child).toHaveProperty('error', null);
    expect(existsSync(path.join(outputRoot, 'coverage-run.lock'))).toBe(false);
    passed = true;
  } finally {
    if (passed) {
      console.warn(`Retained controlled UNKNOWN coverage timeout fixture at ${root}`);
    } else console.error(`Preserved failed coverage timeout fixture at ${root}`);
  }
});
