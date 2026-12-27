import { linkFixturePath } from '../../tooling/admission-gate-fixture.ts';
import { lockFailureChildProgram } from './coverage-runner-fixture.ts';
import { spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { existsSync, linkSync, mkdirSync, renameSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { executionBudget } from '../../bin/bun.ts';
import {
  superviseCoverageProducers,
  type PreparedCoverageProducer,
  type CoverageProducerOutcome,
} from '../../tooling/run-bun-coverage.ts';
import {
  buildCoverageRunOutcome,
  type CoverageRunOutcomeInput,
  type CoveragePhaseProducerObservation,
} from '../../tooling/coverage-run-outcome.ts';

function fixture(): string {
  return mkdtempSync(path.join(tmpdir(), 'vida-coverage-custody-'));
}

export function producer(shard_id: string, root: string, source: string, maximum_duration_ms?: number) {
  const preparedProducer: PreparedCoverageProducer = {
    shard_id,
    args: ['-e', source],
    cwd: root,
    env: { ...process.env, BUN_OPTIONS: '' },
  };

  if (maximum_duration_ms !== undefined) Object.assign(preparedProducer, { maximum_duration_ms });

  return preparedProducer;
}

export async function waitFor(check: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = performance.now() + timeoutMs;

  while (!check()) {
    if (performance.now() >= deadline) throw new Error('Timed out waiting for native producer handshake.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function readMarker(root: string, name: string): string {
  return readFileSync(path.join(root, name), 'utf8');
}

export async function withProducerRoot(run: (root: string) => void | Promise<void>) {
  const root = fixture();

  try {
    await run(root);
  } catch (error) {
    console.warn(`Retained failed coverage custody fixture: ${root}`);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
}

export async function overlap(root: string) {
  const gate = path.join(root, 'release');

  const source = (id: string, status: number) => `
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const root = ${JSON.stringify(root)};
writeFileSync(path.join(root, '${id}.ready'), String(process.pid));
while (!existsSync(path.join(root, 'release'))) await Bun.sleep(5);
writeFileSync(path.join(root, '${id}.done'), String(process.pid));
process.exit(${status});
`;

  const launches = [producer('pass', root, source('pass', 0)), producer('fail', root, source('fail', 7))];
  const pending = superviseCoverageProducers(launches, executionBudget(4_500, 300));
  await waitFor(() => existsSync(path.join(root, 'pass.ready')) && existsSync(path.join(root, 'fail.ready')));
  const passPid = Number(readMarker(root, 'pass.ready'));
  const failPid = Number(readMarker(root, 'fail.ready'));
  writeFileSync(gate, 'go');

  return { group: await pending, passPid, failPid };
}

export async function heldSibling(root: string, timed: boolean) {
  const timeout = `import { writeFileSync } from 'node:fs'; import path from 'node:path'; writeFileSync(path.join(${JSON.stringify(root)},'timeout.ready'),String(process.pid)); await Bun.sleep(1000);`;
  const sibling = timed ? 'held' : 'sibling';

  const first = timed
    ? producer('timeout', root, timeout, 100)
    : { ...producer('missing', root, 'process.exit(0);'), cwd: path.join(root, 'absent-cwd') };

  const gate = path.join(root, 'release-sibling');
  const held = `import { existsSync, writeFileSync } from 'node:fs'; import path from 'node:path'; const root=${JSON.stringify(root)}; writeFileSync(path.join(root,'sibling.ready'),String(process.pid)); while(!existsSync(path.join(root,'release-sibling'))) await Bun.sleep(5); writeFileSync(path.join(root,'sibling.done'),'done');`;
  const launches = [first, producer(sibling, root, held)];
  let closed = false;
  let settled = false;

  const launch = () => {
    using spawn = spyOn(childProcess, 'spawn');

    // Windows may deliver close well after SIGKILL. Half the reserve is available for that event.
    const reserve = timed && process.platform === 'win32' ? 1_500 : 300;

    const pending = superviseCoverageProducers(launches, executionBudget(4_500, reserve)).finally(() => {
      settled = true;
    });

    return { pending, child: spawn.mock.results[0] };
  };

  const { pending, child } = launch();
  let settledEarly = false;
  let doneEarly = false;

  try {
    // Observe the real close before yielding, including asynchronous ENOENT.
    if (child?.type !== 'return') throw new Error('Expected a native producer handle');
    child.value.once('close', () => {
      closed = true;
    });

    await waitFor(() => closed && existsSync(path.join(root, 'sibling.ready')));
    settledEarly = settled;
    doneEarly = existsSync(path.join(root, 'sibling.done'));
  } finally {
    writeFileSync(gate, 'go');

    if (settled) await waitFor(() => existsSync(path.join(root, 'sibling.done')));
    await pending;
  }

  return { group: await pending, settledEarly, doneEarly };
}

export async function signalProducer(root: string) {
  const win32 = process.platform === 'win32';

  const script = win32
    ? `import { writeFileSync } from 'node:fs'; import path from 'node:path'; writeFileSync(path.join(${JSON.stringify(root)},'signal.pid'),String(process.pid)); await Bun.sleep(5_000);`
    : `import { writeFileSync } from 'node:fs'; import path from 'node:path'; writeFileSync(path.join(${JSON.stringify(root)},'signal.pid'),String(process.pid)); process.kill(process.pid,'SIGTERM');`;

  const group = await superviseCoverageProducers(
    [producer('signaled', root, script, win32 ? 100 : undefined)],
    executionBudget(4_000, win32 ? 1_500 : 250),
  );

  return { win32, group };
}

export async function spawnParent(root: string) {
  // The detached child can outlive its final marker. Windows locks its working directory until exit.
  const grandchild = `
    const fs = require('node:fs');
    const root = ${JSON.stringify(root)};
    const path = require('node:path');
    const gate = path.join(root, 'grandchild.release');
    const done = path.join(root, 'grandchild.done');
    const publish = (file, value) => {
      fs.writeFileSync(file + '.tmp', value);
      fs.renameSync(file + '.tmp', file);
    };
    fs.writeFileSync(path.join(root, 'grandchild.cwd'), process.cwd());
    publish(path.join(root, 'grandchild.ready'), 'ready');
    const deadline = Date.now() + 1200;
    while (!fs.existsSync(gate) && Date.now() < deadline) await Bun.sleep(5);
    publish(done, 'done');
  `;

  const child = `
    import { spawn } from 'node:child_process';
    import { existsSync, writeFileSync } from 'node:fs';
    import path from 'node:path';
    const root = ${JSON.stringify(root)};
    const grandchild = spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {
      cwd: path.dirname(root), stdio: 'ignore', detached: true, env: { ...process.env, BUN_OPTIONS: '' },
    });
    grandchild.unref();
    writeFileSync(path.join(root, 'grandchild.pid'), String(grandchild.pid));
    while (!existsSync(path.join(root, 'grandchild.ready'))) await Bun.sleep(5);
  `;

  return superviseCoverageProducers([producer('parent', root, child)], executionBudget(4_000, 250));
}

export function shard(
  shard_id: string,
  producer_pid: number,
  changes: Partial<CoverageProducerOutcome> = {},
): CoverageProducerOutcome {
  return {
    shard_id,
    producer_pid,
    status: 0,
    signal: null,
    error: null,
    unknown: false,
    launch_attempted: true,
    producerTerminalKnown: true,
    directProducerAccounted: true,
    resourceSafeToAdvance: false,
    ...changes,
  };
}

type Run = CoverageRunOutcomeInput;

export function outcome(run_id: string, phase: Run['phase'], input: Partial<Run> = {}) {
  return buildCoverageRunOutcome({
    run_id,
    phase,
    selection: { mode: 'current', fingerprint: null },
    input_fingerprints: {},
    expected_producer_count: 1,
    execution_complete: null,
    report_validated: null,
    quality_complete: false,
    quality_passed: null,
    ...input,
  });
}

export function completeRun(second: CoverageProducerOutcome, changes: Partial<Run> = {}) {
  return outcome('run-1', 'complete', {
    selection: { mode: 'current', fingerprint: 'selection-sha' },
    expected_producer_count: 2,
    producer_group: {
      outcomes: [shard('one', 101), second],
      reservationSafeToRelease: true,
      resourceSafeToAdvance: false,
    },
    execution_complete: true,
    report_validated: true,
    quality_complete: true,
    quality_passed: true,
    ...changes,
  });
}

function phaseObservation(
  phase: CoveragePhaseProducerObservation['phase'],
  pid: number,
  status: number | null,
  updates: Partial<CoveragePhaseProducerObservation> = {},
): CoveragePhaseProducerObservation {
  return {
    phase,
    pid,
    status,
    launch_attempted: true,
    signal: null,
    error: null,
    timeout_observed: false,
    producerTerminalKnown: true,
    directProducerAccounted: true,
    reservationSafeToRelease: true,
    unknown: false,
    ...updates,
  };
}

export function invalidLaunches(root: string) {
  const launch = producer('one', root, "require('node:fs').writeFileSync('unexpected.marker', 'launched')");
  let logFdReads = 0;

  const changingLogFd = {
    ...launch,
    shard_id: 'changing-log-fd',
    get log_fd() {
      return ++logFdReads <= 3 ? 0 : -1;
    },
  };

  return [
    [],
    [launch, launch],
    [launch, { ...launch, shard_id: 'two' }, { ...launch, shard_id: 'three' }],
    [launch, { ...launch, shard_id: 'bad-limit', maximum_duration_ms: 0 }],
    [launch, { ...launch, shard_id: 'negative-log-fd', log_fd: -1 }],
    [launch, { ...launch, shard_id: 'fractional-log-fd', log_fd: 0.5 }],
    [launch, { ...launch, shard_id: 'unsafe-log-fd', log_fd: Number.MAX_SAFE_INTEGER + 1 }],
    [launch, changingLogFd],
  ];
}

export function phaseInputs() {
  const timeout = phaseObservation('quality', 202, null, {
    signal: 'SIGKILL',
    error: { name: 'Error', code: 'ETIMEDOUT', message: 'timed out' },
    timeout_observed: true,
    unknown: true,
  });

  const missing = phaseObservation('typecheck', 0, null, {
    error: { name: 'Error', code: 'ENOENT', message: 'missing executable' },
    producerTerminalKnown: false,
    directProducerAccounted: false,
    unknown: true,
  });

  return {
    timeout,
    missing,
    typecheckFailed: phaseObservation('typecheck', 201, 2),
    qualityFailed: phaseObservation('quality', 203, 4),
  };
}

export function replaceLock(outputRoot: string, replacement: 'file' | 'directory' | 'hardlink' | 'symlink') {
  const lockPath = path.join(outputRoot, 'coverage-run.lock');
  const originalPath = path.join(outputRoot, 'original-owned-lock');
  renameSync(lockPath, originalPath);
  const replacementBytes = Buffer.from('replacement custody\n');
  const targetPath = path.join(outputRoot, 'replacement-target');

  if (replacement === 'file') writeFileSync(lockPath, replacementBytes);
  else if (replacement === 'directory') mkdirSync(lockPath);
  else if (replacement === 'hardlink') linkSync(originalPath, lockPath);
  else {
    mkdirSync(targetPath);
    writeFileSync(path.join(targetPath, 'preserved'), replacementBytes);
    linkFixturePath(lockPath, targetPath);
  }

  return { lockPath, originalPath, replacementBytes, targetPath };
}

export function lockFault(outputRoot: string, mode: string) {
  return childProcess.spawnSync(process.execPath, ['--no-env-file', '--no-install', '-e', lockFailureChildProgram()], {
    cwd: outputRoot,
    encoding: 'utf8',
    timeout: 2_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, LOCK_CASE_ROOT: outputRoot, LOCK_CASE_MODE: mode },
  });
}

export function foreignFiles(outputRoot: string) {
  const report = path.join(outputRoot, 'coverage-final.json');
  const staging = path.join(outputRoot, '.coverage-final-foreign.staging.json');
  const lockPath = path.join(outputRoot, 'coverage-run.lock');
  const reportBytes = Buffer.from('trusted report bytes\n');
  const stagingBytes = Buffer.from('foreign staging bytes\n');
  const lockBytes = Buffer.from('{"run_id":"foreign"}\n');
  writeFileSync(report, reportBytes);
  writeFileSync(staging, stagingBytes);
  writeFileSync(lockPath, lockBytes);

  return { report, staging, lockPath, reportBytes, stagingBytes, lockBytes };
}

export function hostileError() {
  return new Proxy(
    {},
    {
      getOwnPropertyDescriptor: () => {
        throw new Error('hostile descriptor');
      },
    },
  );
}

export function interruptedOutcome(timed: boolean) {
  const observation = timed
    ? shard('timed', 104, { status: null, signal: 'SIGTERM', unknown: true, timeout_observed: true })
    : shard('killed', 103, { status: null, signal: 'SIGKILL', unknown: true });

  const input: Partial<Run> = {
    expected_producer_count: timed ? 1 : 2,
    producer_group: { outcomes: [observation], reservationSafeToRelease: timed, resourceSafeToAdvance: false },
  };

  if (!timed) input.original_error = new Error('producer budget ended');

  return outcome(timed ? 'run-5' : 'run-2', 'execution', input);
}
