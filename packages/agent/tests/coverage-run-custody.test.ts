import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { executionBudget } from '../bin/bun.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import { requireSynchronousChildSuccess } from './helpers/synchronous-child-outcome.ts';
import { acquireCoverageRunLock, releaseCoverageRunLock } from '../tooling/coverage-run-lock.ts';

import {
  assertCoverageShardOutcomesKnown,
  superviseCoverageProducers,
  coverageProducerReservationSafeToRelease,
  coverageProducerTerminalKnown,
} from '../tooling/run-bun-coverage.ts';
import * as fixture from './helpers/coverage-custody-fixture.ts';

const { withProducerRoot: withRoot, producer, readMarker, shard, completeRun, outcome } = fixture;

const accounted = { producerTerminalKnown: true, directProducerAccounted: true, resourceSafeToAdvance: false };

test('supervisor accounts for every prepared native producer', async () => {
  await withRoot(async (root) => {
    const group = await superviseCoverageProducers(
      [producer('one', root, 'process.exit(0);'), producer('two', root, 'process.exit(0);')],
      executionBudget(4_000, 250),
    );

    expect(group.outcomes.map(({ shard_id, status }) => [shard_id, status])).toEqual([
      ['one', 0],
      ['two', 0],
    ]);
    expect(() => assertCoverageShardOutcomesKnown(group)).not.toThrow();
  });
});

test('supervisor rejects invalid group descriptors before any native launch', async () => {
  await withRoot(async (root) => {
    for (const launches of fixture.invalidLaunches(root)) {
      await expectRejection(
        superviseCoverageProducers(launches, executionBudget(1_000, 100)),
        /Invalid coverage producer/,
      );
      expect(existsSync(path.join(root, 'unexpected.marker'))).toBe(false);
    }
  });
});

test('native producers overlap after a parent handshake and report exact terminal outcomes', async () => {
  await withRoot(async (root) => {
    const { group, passPid, failPid } = await fixture.overlap(root);
    expect(passPid).toBeGreaterThan(0);
    expect(failPid).toBeGreaterThan(0);
    expect(passPid).not.toBe(failPid);
    expect(() => assertCoverageShardOutcomesKnown(group)).not.toThrow();
    expect(group.outcomes).toHaveLength(2);

    for (const [index, shard_id, status, producer_pid] of [
      [0, 'pass', 0, passPid],
      [1, 'fail', 7, failPid],
    ] as const) {
      expect(readMarker(root, shard_id + '.done')).toBe(String(producer_pid));
      expect(group.outcomes[index]).toMatchObject({
        shard_id,
        status,
        producer_pid,
        signal: null,
        error: null,
        unknown: false,
        ...accounted,
      });
    }

    expect(group.reservationSafeToRelease).toBe(true);
    expect(group.resourceSafeToAdvance).toBe(false);
  });
});

test.each([
  ['a timed out producer stays accounted alongside a held sibling', true],
  ['an async missing cwd remains UNKNOWN and a held sibling must terminate before disposition', false],
] as const)('%s', async (_name, timed) => {
  await withRoot(async (root) => {
    const { group, settledEarly, doneEarly } = await fixture.heldSibling(root, timed);
    expect(settledEarly).toBe(false);
    expect(doneEarly).toBe(false);
    expect(group.outcomes).toHaveLength(2);
    const [first, held] = group.outcomes;
    expect(held).toMatchObject({ ...accounted, shard_id: timed ? 'held' : 'sibling', status: 0, unknown: false });
    expect(readMarker(root, 'sibling.done')).toBe('done');
    expect(group.resourceSafeToAdvance).toBe(false);
    expect(group.reservationSafeToRelease).toBe(timed);
    expect(() => assertCoverageShardOutcomesKnown(group)).toThrow('coverage shard outcome is UNKNOWN');

    if (timed) {
      expect(first).toMatchObject({
        shard_id: 'timeout',
        status: null,
        signal: 'SIGKILL',
        timeout_observed: true,
        unknown: true,
        producer_pid: Number(readMarker(root, 'timeout.ready')),
        ...accounted,
      });
    } else {
      expect(first).toMatchObject({
        shard_id: 'missing',
        status: process.platform === 'win32' ? -4058 : -2,
        signal: null,
        unknown: true,
        producer_pid: null,
        launch_attempted: true,
        producerTerminalKnown: false,
        directProducerAccounted: false,
        resourceSafeToAdvance: false,
      });
      expect(first?.error).toContain('ENOENT');
    }
  });
});

test('a real signal termination is terminal but never proves resource safety', async () => {
  await withRoot(async (root) => {
    const { group, win32 } = await fixture.signalProducer(root);
    expect(() => assertCoverageShardOutcomesKnown(group)).toThrow('coverage shard outcome is UNKNOWN');
    const pid = Number(readMarker(root, 'signal.pid'));
    expect(pid).toBeGreaterThan(0);
    expect(group.outcomes).toHaveLength(1);
    expect(group.outcomes[0]).toMatchObject({
      status: null,
      signal: win32 ? 'SIGKILL' : 'SIGTERM',
      timeout_observed: win32,
      unknown: true,
      producer_pid: pid,
      ...accounted,
    });
    expect(group.reservationSafeToRelease).toBe(true);
    expect(group.resourceSafeToAdvance).toBe(false);
  });
});

test('live bounded grandchild keeps resource disposition unknown after its producer exits', async () => {
  await withRoot(async (root) => {
    const group = await fixture.spawnParent(root);
    expect(group.outcomes).toHaveLength(1);
    expect(group.outcomes[0]).toMatchObject({
      status: 0,
      ...accounted,
    });
    expect(group.resourceSafeToAdvance).toBe(false);
    expect(readMarker(root, 'grandchild.ready')).toBe('ready');
    expect(realpathSync(readMarker(root, 'grandchild.cwd'))).toBe(realpathSync(path.dirname(root)));
    expect(Number(readMarker(root, 'grandchild.pid'))).toBeGreaterThan(0);
    expect(existsSync(path.join(root, 'grandchild.done'))).toBe(false);
    writeFileSync(path.join(root, 'grandchild.release'), 'go');
    await fixture.waitFor(() => existsSync(path.join(root, 'grandchild.done')), 1_500);
    expect(readMarker(root, 'grandchild.done')).toBe('done');
  });
});

test('an exhausted shared budget records unattempted launches without creating markers', async () => {
  await withRoot(async (root) => {
    const names = ['never-one', 'never-two'];

    const launches = names.map((name) =>
      producer(name, root, "import { writeFileSync } from 'node:fs'; writeFileSync('" + name + ".marker','launched')"),
    );

    const group = await superviseCoverageProducers(launches, executionBudget(1_000, 0, performance.now() - 1));
    expect(() => assertCoverageShardOutcomesKnown(group)).toThrow('coverage shard outcome is UNKNOWN');
    expect(group.outcomes).toHaveLength(2);

    for (const [index, shard_id] of names.entries()) {
      expect(group.outcomes[index]).toMatchObject({
        shard_id,
        unknown: true,
        producerTerminalKnown: false,
        directProducerAccounted: false,
        launch_attempted: false,
        producer_pid: null,
      });
      expect(existsSync(path.join(root, shard_id + '.marker'))).toBe(false);
    }

    expect(group.reservationSafeToRelease).toBe(true);
    expect(group.resourceSafeToAdvance).toBe(false);
  });
});

test('coverage producer termination stays separate from result success and unobserved children', () => {
  expect(coverageProducerTerminalKnown({ pid: 1, status: 0, signal: null })).toBe(true);
  expect(coverageProducerTerminalKnown({ pid: 1, status: 1, signal: null })).toBe(true);
  expect(coverageProducerTerminalKnown({ pid: 1, status: null, signal: 'SIGTERM' })).toBe(true);
  expect(coverageProducerTerminalKnown({ pid: 1, status: null, signal: 'SIGKILL' })).toBe(true);
  expect(coverageProducerTerminalKnown({ pid: 1, status: null, signal: null })).toBe(false);
  expect(coverageProducerTerminalKnown({ pid: 0, status: null, signal: null })).toBe(false);
  expect(coverageProducerTerminalKnown({ pid: -1, status: 0, signal: null })).toBe(false);
  expect(coverageProducerTerminalKnown({ pid: NaN, status: 0, signal: null })).toBe(false);
});

test('only a qualified explicit not-started spawn failure may release producer reservation', () => {
  const missing = spawnSync(path.join(tmpdir(), 'vida-coverage-custody-missing-executable-v937'), [], {
    encoding: 'utf8',
  });

  expect(missing.pid).toBe(0);
  expect(missing.status).toBeNull();
  expect(missing.signal).toBeNull();
  expect(missing.error && 'code' in missing.error ? missing.error.code : undefined).toBe('ENOENT');
  expect(coverageProducerTerminalKnown(missing)).toBe(false);
  expect(coverageProducerReservationSafeToRelease(missing)).toBe(true);

  expect(coverageProducerReservationSafeToRelease({ pid: 0, status: null, signal: null })).toBe(false);

  for (const [pid, status, message, code] of [
    [0, null, 'permission denied', 'EACCES'],
    [0, null, 'buffer limit', 'ENOBUFS'],
    [0, null, 'timeout', 'ETIMEDOUT'],
    [-1, null, 'missing executable', 'ENOENT'],
    [0, 1, 'missing executable', 'ENOENT'],
  ] as const) {
    const error = Object.assign(new Error(message), { code });
    expect(coverageProducerReservationSafeToRelease({ pid, status, signal: null, error })).toBe(false);
  }
});

test('operation outcome admits PASS only with complete direct success, validated report, and quality PASS', () => {
  const second = shard('two', 102);

  const result = completeRun(second, {
    input_fingerprints: { source: 'source-sha', tests: 'tests-sha', configuration: 'config-sha', hashes: 'hashes-sha' },
  });

  expect(result).toMatchObject({
    status: 'PASS',
    retention_required: true,
    launched_count: 2,
    unattempted_count: 0,
    direct_accounted_count: 2,
    reservation_safe_to_release: true,
    resource_safe_to_advance: false,
    execution_complete: true,
    report_complete: true,
    quality_complete: true,
    quality_passed: true,
  });
  expect(result.input_fingerprints).toEqual({
    source: 'source-sha',
    tests: 'tests-sha',
    configuration: 'config-sha',
    hashes: 'hashes-sha',
  });
  expect(result.input_proofs).toEqual({ source: null, tests: null, configuration: null, hashes: null });
  expect(result.producer_observations).toEqual([
    { shard_id: 'one', timeout_observed: null, sigkill_observed: false, unknown: false },
    { shard_id: 'two', timeout_observed: null, sigkill_observed: false, unknown: false },
  ]);
  expect(completeRun(second, { quality_passed: false }).status).toBe('FAIL');
  expect(completeRun(second, { report_validated: null, quality_complete: false, quality_passed: null }).status).toBe(
    'BLOCKED',
  );

  for (const expected_producer_count of [0, 1.5])
    expect(completeRun(second, { expected_producer_count }).status).toBe('UNKNOWN');

  for (const change of [{ shard_id: 'one' }, { producer_pid: 101 }, { timeout_observed: true }])
    expect(completeRun({ ...second, ...change }).status).toBe('UNKNOWN');
  const cleanupFailure = completeRun(second, { original_error: undefined });
  expect(cleanupFailure.status).toBe('UNKNOWN');
  expect(Object.hasOwn(cleanupFailure, 'original_error')).toBe(true);
  expect(cleanupFailure.original_error_diagnostic?.kind).toBe('undefined');
});

test.each([
  ['operation outcome keeps timeout unknown, SIGKILL, and unattempted accounting distinct', false],
  ['operation outcome uses an explicit timeout observation independently from its signal', true],
] as const)('%s', (_title, timed) => {
  const result = fixture.interruptedOutcome(timed);
  expect(result).toMatchObject({
    status: 'UNKNOWN',
    retention_required: true,
    launched_count: 1,
    unattempted_count: timed ? 0 : 1,
    direct_accounted_count: 1,
  });

  if (timed) {
    expect(result.producer_observations).toEqual([
      { shard_id: 'timed', timeout_observed: true, sigkill_observed: false, unknown: true },
    ]);

    return;
  }

  expect(result.producer_observations).toEqual([
    { shard_id: 'killed', timeout_observed: null, sigkill_observed: true, unknown: true },
  ]);
  expect(result.original_error).toBeInstanceOf(Error);
  expect(Object.keys(result)).not.toContain('original_error');
  const serialized: unknown = JSON.parse(JSON.stringify(result));
  const diagnostic = { kind: 'object', message: 'producer budget ended' };
  expect(serialized).toMatchObject({ original_error_diagnostic: diagnostic });

  const blocked = outcome('run-3', 'preflight', { expected_producer_count: 2, execution_complete: false });
  expect(blocked).toMatchObject({
    status: 'BLOCKED',
    launched_count: 0,
    unattempted_count: 2,
    direct_accounted_count: 0,
  });
});

test('operation outcome serializes bounded diagnostics without traversing hostile errors', () => {
  const hostile = fixture.hostileError();
  const result = outcome('run-4', 'report', { original_error: hostile });
  expect(result.original_error).toBe(hostile);
  expect(result.original_error_diagnostic).toEqual({ kind: 'object', name: null, message: null, code: null });
  expect(() => JSON.stringify(result)).not.toThrow();
});

const selection = { mode: 'current', fingerprint: 'selection-sha' };

test('direct typecheck and quality phase observations stay separate from Bun test producer counts', () => {
  const { timeout, missing, typecheckFailed, qualityFailed } = fixture.phaseInputs();

  for (const [run, phase, observation, status, done] of [
    ['phase-typecheck-fail', 'preflight', typecheckFailed, 'FAIL', false],
    ['phase-quality-timeout', 'quality', timeout, 'UNKNOWN', false],
    ['phase-typecheck-enoent', 'preflight', missing, 'UNKNOWN', false],
    ['phase-quality-fail', 'quality', qualityFailed, 'FAIL', true],
  ] as const) {
    const expected = structuredClone(observation);

    const result = outcome(run, phase, {
      selection,
      phase_producer_observations: [observation],
      execution_complete: done,
      report_validated: done ? true : null,
      quality_complete: done,
      quality_passed: done ? false : null,
    });

    expect(result).toMatchObject({
      status,
      launched_count: 0,
      unattempted_count: 1,
      reservation_safe_to_release: true,
    });
    expect(result.producer_outcomes).toEqual([]);
    expect(result.phase_producer_observations).toEqual([expected]);
  }
});

test('known report rejection fails while filesystem errors remain unknown', () => {
  const reportRejected = outcome('report-rejected', 'report', {
    selection,
    execution_complete: false,
    report_rejected: true,
  });

  expect(reportRejected).toMatchObject({ status: 'FAIL', report_rejected: true, report_validated: null });

  const filesystemError = Object.assign(new Error('coverage report could not be read'), { code: 'EIO' });

  const unknown = outcome('report-io-unknown', 'report', {
    selection,
    execution_complete: false,
    original_error: filesystemError,
  });

  expect(unknown).toMatchObject({
    status: 'UNKNOWN',
    report_rejected: false,
    original_error_diagnostic: { code: 'EIO' },
  });
});

test('a qualified not-started result releases only its exact owned coverage reservation', async () => {
  await withRoot((outputRoot) => {
    const owned = acquireCoverageRunLock(outputRoot);
    const missing = spawnSync(path.join(outputRoot, 'missing-executable'), [], { encoding: 'utf8' });
    expect(coverageProducerReservationSafeToRelease(missing)).toBe(true);
    expect(releaseCoverageRunLock(owned)).toBe(true);

    const replacementOwner = acquireCoverageRunLock(outputRoot);
    const foreignBytes = Buffer.from('replacement owner custody\n');
    const lockPath = path.join(outputRoot, 'coverage-run.lock');
    const replacedPath = path.join(outputRoot, 'replacement-lock');
    renameSync(lockPath, replacedPath);
    writeFileSync(lockPath, foreignBytes);
    expect(() => releaseCoverageRunLock(replacementOwner)).toThrow(/no longer identifies the owned lock/);
    expect(readFileSync(lockPath)).toEqual(foreignBytes);
  });
});

test('a foreign coverage lock denies acquisition without changing report, staging bytes, or lock custody', async () => {
  await withRoot((outputRoot) => {
    const { report, staging, lockPath, reportBytes, stagingBytes, lockBytes } = fixture.foreignFiles(outputRoot);
    expect(() => acquireCoverageRunLock(outputRoot)).toThrow(/already locked/);

    expect(readFileSync(report)).toEqual(reportBytes);
    expect(readFileSync(staging)).toEqual(stagingBytes);
    expect(readFileSync(lockPath)).toEqual(lockBytes);
    expect(existsSync(path.join(outputRoot, 'runs'))).toBe(false);
  });
});

test('coverage lock acquisition owns a private lock file that its exact handle can release', async () => {
  await withRoot((outputRoot) => {
    const lock = acquireCoverageRunLock(outputRoot);
    const lockPath = path.join(outputRoot, 'coverage-run.lock');
    const bytes = readFileSync(lockPath, 'utf8');
    const record: unknown = JSON.parse(bytes);
    expect(record).toMatchObject({ schema: 'VidaBunCoverageLock/v1', pid: process.pid });
    expect(bytes.endsWith('\n')).toBe(true);

    if (process.platform !== 'win32') expect(lstatSync(lockPath).mode & 0o777).toBe(0o600);
    expect(releaseCoverageRunLock(lock)).toBe(true);
    expect(existsSync(lockPath)).toBe(false);
    expect(releaseCoverageRunLock(lock)).toBe(false);
  });
});

test.each([
  ['copied coverage lock identity does not authorize release', true],
  ['release preserves an unlinked and recreated foreign coverage lock', false],
] as const)('%s', async (_title, copied) => {
  await withRoot((outputRoot) => {
    const lock = acquireCoverageRunLock(outputRoot);

    if (copied) {
      const original = readFileSync(lock.path);
      expect(() => releaseCoverageRunLock({ ...lock })).toThrow(/no longer identifies the owned lock/);
      expect(readFileSync(lock.path)).toEqual(original);
      expect(releaseCoverageRunLock(lock)).toBe(true);
    } else {
      unlinkSync(lock.path);
      const foreign = Buffer.from('new foreign custody\n');
      writeFileSync(lock.path, foreign, { flag: 'wx' });
      const replacement = lstatSync(lock.path, { bigint: true });
      expect(replacement.ino).not.toBe(lock.ino);
      expect(() => releaseCoverageRunLock(lock)).toThrow(/no longer identifies the owned lock/);
      expect(readFileSync(lock.path)).toEqual(foreign);
    }
  });
});

test.each(['acquire-write', 'release-mismatch', 'release-stat'] as const)(
  'coverage lock retains %s and close failure causes',
  async (mode) => {
    await withRoot((outputRoot) => {
      const marker = 'coverage lock close fault qualified';

      const result = fixture.lockFault(outputRoot, mode);
      requireSynchronousChildSuccess(result, marker);
      expect(result.stdout.trim()).toBe(marker);
    });
  },
);

test.each(['file', 'directory', 'symlink', 'hardlink'] as const)(
  'release preserves a replaced %s lock path',
  async (replacement) => {
    await withRoot((outputRoot) => {
      const lock = acquireCoverageRunLock(outputRoot);
      const { lockPath, originalPath, replacementBytes, targetPath } = fixture.replaceLock(outputRoot, replacement);
      expect(() => releaseCoverageRunLock(lock)).toThrow(/no longer identifies the owned lock/);
      expect(readFileSync(originalPath, 'utf8')).toContain('VidaBunCoverageLock/v1');

      if (replacement === 'file') expect(readFileSync(lockPath)).toEqual(replacementBytes);
      else if (replacement === 'directory') expect(lstatSync(lockPath).isDirectory()).toBe(true);
      else if (replacement === 'hardlink') {
        expect(readFileSync(lockPath)).toEqual(readFileSync(originalPath));
        expect(lstatSync(lockPath).nlink).toBe(2);
      } else {
        expect(lstatSync(lockPath).isSymbolicLink()).toBe(true);
        expect(readFileSync(path.join(targetPath, 'preserved'))).toEqual(replacementBytes);
      }
    });
  },
);
