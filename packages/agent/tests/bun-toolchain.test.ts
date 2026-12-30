import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import {
  boundedSpawnSync,
  executionBudget,
  commandOutcomeUnknown,
  requireTerminalCommand,
  pinnedEnvironment,
  resolvePinnedBun,
  runPinnedBun,
} from '../bin/bun.ts';
import { coverageReviewEnvironmentSha256, coverageEnvironmentSha256 } from '../tooling/bun-coverage-evidence.ts';
import { isRecord as isRecordValue } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import {
  cleanupFixtures,
  recordLaunch,
  type LauncherCall,
  systemError,
  fixture,
  success,
  retainFailedFixture,
  moduleUrl,
  runProgram,
} from './helpers/bun-toolchain-fixture.ts';
import { bootstrapCases } from './helpers/bun-toolchain-bootstrap.ts';
import { embeddedCases } from './helpers/bun-toolchain-embedded.ts';
import { stagesCases } from './helpers/bun-toolchain-stages.ts';
import { manifestCases } from './helpers/bun-toolchain-manifest.ts';
import { resolutionCases } from './helpers/bun-toolchain-resolution.ts';
import { policyCases } from './helpers/bun-toolchain-policy.ts';
import { deadlineCases } from './helpers/bun-toolchain-deadline.ts';
import { environmentCases } from './helpers/bun-toolchain-environment.ts';
import { outcomesCases } from './helpers/bun-toolchain-outcomes.ts';
import { diagnosticsCases, checkDiagnostics } from './helpers/bun-toolchain-diagnostics.ts';

afterEach(cleanupFixtures);

test('an explicit Bun version mismatch stops resolution before npm fallback', () => {
  const { root } = fixture();
  const executable = path.join(root, 'explicit-bun');
  const calls: LauncherCall[] = [];

  assert.throws(
    () =>
      resolvePinnedBun({
        root,
        executable,
        node: '/fixture-node',
        npmCli: '/npm-cli.js',
        env: { PATH: '' },
        spawn: recordLaunch(calls, () => success('99.0.0')),
      }),
    /Resolved Bun is 99\.0\.0; .bun-version requires/,
  );
  assert.deepEqual(
    calls.map(({ command, argv }) => [command, argv]),
    [[executable, ['--version']]],
  );
});

test.each([
  { label: 'zero', status: 0 },
  { label: 'positive', status: 17 },
  { label: 'negative', status: -1 },
  { label: 'unsafe integer', status: 2 ** 54 },
  { label: 'missing', status: null },
  { label: 'fractional', status: 1.5 },
  { label: 'NaN', status: NaN },
  { label: 'infinite', status: Infinity },
])('pinned command preserves integer statuses and rejects malformed terminal status %j', ({ status }) => {
  const { root, pin } = fixture();
  let calls = 0;

  const invoke = () =>
    runPinnedBun([], {
      root,
      executable: process.execPath,
      env: {},
      spawn() {
        calls++;

        return calls === 1 ? success(pin) : { status };
      },
    });

  if (Number.isInteger(status)) assert.equal(invoke(), status);
  else assert.throws(invoke, /Pinned Bun command failed/);
  assert.equal(calls, 2);
});

test.each([
  { entry: 'tooling/run-bun-coverage.ts', baseline: false },
  { entry: './tooling/run-bun-coverage.ts', baseline: false },
  { entry: '../../tooling/agent/run-coverage.ts', baseline: false },
  { entry: './../../tooling/agent/run-coverage.ts', baseline: false },
  { entry: 'tooling/run-bun-coverage.ts', baseline: true },
  { entry: './tooling/run-bun-coverage.ts', baseline: true },
  { entry: '../../tooling/agent/run-coverage.ts', baseline: true },
  { entry: './../../tooling/agent/run-coverage.ts', baseline: true },
])('coverage iteration defaults to one propagated five-minute launcher deadline: %j', ({ entry, baseline }) => {
  const { root, pin } = fixture();
  const executable = path.join(root, 'coverage-bun');
  const calls: LauncherCall[] = [];
  const started = Date.now();
  const args = baseline ? [entry, '--published-baseline=b549951'] : [entry];

  const status = runPinnedBun(args, {
    root,
    cwd: root,
    executable,
    spawn: recordLaunch(calls, (attempt) => (attempt === 1 ? success(pin) : success(''))),
  });

  assert.equal(status, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.argv.includes('--wrapper-review-clocks'), !baseline);

  for (const call of calls) {
    const timeout = call.options.timeout;
    const environment = call.options.env;
    assert.ok(isNumberValue(timeout) && timeout > 0 && timeout <= 300_000);
    const childBudget = Number(environment?.VIDA_PINNED_COMMAND_BUDGET_MS);
    const childDeadline = Number(environment?.VIDA_PINNED_COMMAND_DEADLINE_MS);
    assert.equal(childBudget, timeout);
    assert.ok(childDeadline > started && childDeadline <= started + 300_050);
  }
});

test.each([
  { args: ['tooling/run-bun-coverage.ts', '--published-baseline=other'] },
  { args: ['tooling/run-bun-coverage.ts', '--published-baseline=b549951', '--extra'] },
  { args: ['../../tooling/agent/run-coverage.ts', '--extra'] },
  { args: ['other.ts', 'tooling/run-bun-coverage.ts'] },
  { args: ['tooling/run-bun-coverage.ts/near-match'] },
])('coverage-like arguments retain ordinary launcher policy: %j', ({ args }) => {
  retainFailedFixture(({ root, pin }) => {
    const program = `import assert from 'node:assert/strict';
      import path from 'node:path';
      const { runPinnedBun } = await import(${JSON.stringify(moduleUrl)});
      const args = ${JSON.stringify(args)};
      const root = ${JSON.stringify(root)};
      const pin = ${JSON.stringify(pin)};
      const calls = [];
      runPinnedBun(args, {
        root, cwd: root, executable: path.join(root, 'coverage-bun'), timeoutMs: 400_000,
        env: { ...process.env, VIDA_PINNED_COMMAND_BUDGET_MS: undefined, VIDA_PINNED_COMMAND_DEADLINE_MS: undefined },
        spawn(command, argv, options) {
          calls.push({ command, argv, options });
          return calls.length === 1 ? { status: 0, stdout: pin } : { status: 0, stdout: '' };
        },
      });
      assert.equal(calls.length, 2);
      const command = calls[1];
      assert.ok(command);
      assert.deepEqual(command.argv, args);
      assert.ok(typeof command.options.timeout === 'number' && command.options.timeout > 300_000);
      assert.equal(command.options.env?.VIDA_COVERAGE_REVIEW_CLOCK_POLICY, undefined);
      console.log('ordinary-launcher-policy-preserved');`;

    const ambientFreeEnv = {
      ...process.env,
      VIDA_PINNED_COMMAND_BUDGET_MS: undefined,
      VIDA_PINNED_COMMAND_DEADLINE_MS: undefined,
    };

    assert.equal(runProgram(program, 10_000, ambientFreeEnv), 'ordinary-launcher-policy-preserved');
  });
});

test.each(['tooling/run-bun-coverage.ts', '../../tooling/agent/run-coverage.ts'])(
  'current coverage wrapper replaces ambient review clocks and preserves caller ceilings in semantic policy: %s',
  (entry) => {
    const { root, pin } = fixture();
    const calls: LauncherCall[] = [];
    const callerExpiry = String(Date.now() + 300000);
    runPinnedBun([entry], {
      root,
      cwd: root,
      executable: path.join(root, 'coverage-bun'),
      env: {
        VIDA_COVERAGE_REVIEW_CLOCK_POLICY: 'ambient-forged-claim',
        VIDA_PINNED_COMMAND_BUDGET_MS: '240000',
        VIDA_PINNED_COMMAND_DEADLINE_MS: callerExpiry,
      },
      spawn: recordLaunch(calls, (attempt) => (attempt === 1 ? success(pin) : success(''))),
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.options.env?.VIDA_COVERAGE_REVIEW_CLOCK_POLICY, undefined);
    const environment = calls[1]?.options.env;
    assert.ok(environment);
    const raw = environment.VIDA_COVERAGE_REVIEW_CLOCK_POLICY;
    assert.ok(isStringValue(raw));
    const policy: unknown = JSON.parse(raw);
    assert.ok(isRecordValue(policy));
    assert.equal(policy.original_duration_ms, '240000');
    assert.equal(policy.original_expiry_ms, callerExpiry);
    assert.equal(policy.budget_ms, environment.VIDA_PINNED_COMMAND_BUDGET_MS);
    assert.equal(policy.deadline_ms, environment.VIDA_PINNED_COMMAND_DEADLINE_MS);
    assert.ok(Number(environment.VIDA_PINNED_COMMAND_BUDGET_MS) <= 240000);
    assert.ok(Number(environment.VIDA_PINNED_COMMAND_DEADLINE_MS) <= Number(callerExpiry));
    assert.ok(calls[1]?.argv.includes('--wrapper-review-clocks'));
    assert.notEqual(coverageReviewEnvironmentSha256(environment, true), coverageEnvironmentSha256(environment));
    assert.equal(coverageReviewEnvironmentSha256(environment), coverageEnvironmentSha256(environment));
  },
);

test('default POSIX timeout cleanup signals its ready detached fixture but remains unobserved', async () => {
  if (process.platform !== 'linux') return;

  const child = spawn(process.execPath, ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"], {
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  assert.ok(child.pid);
  assert.ok(child.stdout);
  const pid = child.pid;

  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  const ready = new Promise<string>((resolve, reject) => {
    child.stdout!.once('data', (chunk: Buffer | string) => resolve(Buffer.isBuffer(chunk) ? chunk.toString() : chunk));
    child.once('error', reject);
    child.once('exit', (code, signal) => reject(new Error(`fixture exited before readiness: ${code}/${signal}`)));
  });

  try {
    assert.equal(await ready, 'ready\n');

    const result = boundedSpawnSync(
      () => ({ status: null, pid, error: systemError('ETIMEDOUT') }),
      'fixture',
      [],
      { env: {}, timeout: 100 },
      'default POSIX cleanup',
    );

    assert.equal(result.cleanupAttempted, true);
    assert.equal(result.cleanupOutcome, 'unknown', 'a sent SIGKILL is not terminal cleanup evidence');
    assert.equal(commandOutcomeUnknown(result), true);
    assert.deepEqual(await exit, { code: null, signal: 'SIGKILL' });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* The fixture may have exited while the failure path was running. */
      }

      await exit;
    }
  }
}, 5_000);

test('actual uncertain child output is rejected before parsing while completed failure remains a protocol result', () => {
  const budget = executionBudget(10_000, 1_000);
  const script = "process.stdout.write('{partial'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);";

  const timedOut = boundedSpawnSync(
    spawnSync,
    process.execPath,
    ['-e', script],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1_000,
      budget,
    },
    'actual incomplete child',
  );

  assert.equal(timedOut.timedOut, true);
  assert.equal(commandOutcomeUnknown(timedOut), true);
  assert.ok(isStringValue(timedOut.stdout));
  assert.match(timedOut.stdout, /partial/);
  assert.throws(() => {
    const terminal = requireTerminalCommand(timedOut, 'actual incomplete child');
    assert.ok(terminal);
    assert.ok(isStringValue(terminal.stdout));
    JSON.parse(terminal.stdout);
  }, /uncertain command outcome.*timed_out.*true/);

  const signaled = boundedSpawnSync(
    spawnSync,
    process.execPath,
    ['-e', "process.kill(process.pid,'SIGTERM')"],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2_000,
      budget,
    },
    'actual signaled child',
  );

  if (signaled.signal) {
    assert.equal(commandOutcomeUnknown(signaled), true);
    assert.throws(() => requireTerminalCommand(signaled, 'actual signaled child'), /uncertain command outcome/);
  } else {
    // Windows may expose emulated SIGTERM as an integer exit, not a signal.
    // Do not invent a signal observation from that completed nonzero status.
    assert.equal(process.platform, 'win32');
    assert.notEqual(signaled.status, 0);
    assert.equal(commandOutcomeUnknown(signaled), false);
  }

  assert.throws(
    () => requireTerminalCommand({ status: 0, signal: 'SIGTERM' }, 'observed signal contract'),
    /uncertain command outcome/,
  );

  const missing = boundedSpawnSync(
    spawnSync,
    'vida-nonexistent-command-for-terminal-proof',
    [],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2_000,
      budget,
    },
    'actual spawn error',
  );

  assert.ok(missing.error);
  assert.equal(missing.error.code, 'ENOENT');
  assert.equal(commandOutcomeUnknown(missing), true);
  assert.throws(() => requireTerminalCommand(missing, 'actual spawn error'), /ENOENT/);

  const completed = boundedSpawnSync(
    spawnSync,
    process.execPath,
    ['-e', "process.stderr.write(JSON.stringify({status:'expected_denial'}));process.exit(1)"],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2_000,
      budget,
    },
    'actual completed denial',
  );

  assert.equal(commandOutcomeUnknown(completed), false);
  const completedTerminal = requireTerminalCommand(completed, 'actual completed denial');
  assert.ok(completedTerminal, 'completed child must have a terminal observation before its output is read');
  assert.equal(completedTerminal.error, undefined);
  assert.equal(completedTerminal.signal, null);
  assert.equal(completedTerminal.status, 1);
  assert.equal(completedTerminal.stdout, '');
  assert.equal(completedTerminal.stderr, JSON.stringify({ status: 'expected_denial' }));
  assert.deepEqual(JSON.parse(completedTerminal.stderr), { status: 'expected_denial' });
  assert.equal(commandOutcomeUnknown({ status: null }), true);
}, 10_000);

test.each([undefined, 100])('bounded diagnostics retain the original allowance: %s', (allowance) => {
  const program = `const { boundedSpawnSync, executionBudget } = await import(${JSON.stringify(moduleUrl)});
    const inheritedDeadline = executionBudget().deadline;
    const sampledAt = performance.now();
    const inheritedCeiling = Number.isFinite(inheritedDeadline) ? Math.floor(inheritedDeadline - sampledAt) : null;
    const original = { status: 0, signal: null };
    let childTimeout = null;
    const result = boundedSpawnSync((_command, _args, options) => { childTimeout = options.timeout ?? null; return original; }, 'fixture', [],
      { diagnostics: true, timeout: ${allowance === undefined ? 'undefined' : allowance} }, 'diagnostic fixture');
    process.stdout.write(JSON.stringify({ status: result.status, signal: result.signal, identity: result === original,
      inheritedCeiling, childTimeout }));`;

  const child = spawnSync(process.execPath, ['-e', program], {
    encoding: 'utf8',
    env: pinnedEnvironment(process.execPath, process.env),
    timeout: 5_000,
  });

  assert.equal(commandOutcomeUnknown(child), false, child.stderr);
  assert.equal(child.status, 0, child.stderr);
  const result: unknown = JSON.parse(child.stdout);
  assert.ok(isRecordValue(result));
  assert.equal(result.status, 0);
  assert.equal(result.signal, null);
  assert.equal(result.identity, true);
  assert.ok(child.stderr.endsWith('\n'));
  const lines = child.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  const diagnostic: unknown = JSON.parse(lines[0]!);
  assert.ok(isRecordValue(diagnostic));
  assert.equal(diagnostic.stage, 'diagnostic fixture');
  assert.equal(diagnostic.status, 0);
  const timeout: unknown = diagnostic.timeout_ms;
  const inheritedCeiling: unknown = result.inheritedCeiling;
  assert.ok(inheritedCeiling === null || (isNumberValue(inheritedCeiling) && Number.isFinite(inheritedCeiling)));
  assert.equal(timeout, result.childTimeout);

  if (allowance === undefined && inheritedCeiling === null) assert.equal(timeout, null);
  else {
    assert.ok(isNumberValue(timeout) && Number.isSafeInteger(timeout) && timeout > 0);

    if (allowance !== undefined) assert.ok(timeout <= allowance);

    if (isNumberValue(inheritedCeiling)) assert.ok(timeout <= inheritedCeiling);
  }
});

test.each(['enabled-success', 'enabled-failure', 'disabled-failure', 'unwritable-failure'] as const)(
  'bounded child diagnostics preserve the terminal child result with stderr %s',
  (mode) => {
    checkDiagnostics(mode);
  },
  15_000,
);

test.each([
  ...Object.entries(bootstrapCases),
  ...Object.entries(embeddedCases),
  ...Object.entries(stagesCases),
  ...Object.entries(manifestCases),
  ...Object.entries(resolutionCases),
  ...Object.entries(policyCases),
  ...Object.entries(deadlineCases),
  ...Object.entries(environmentCases),
  ...Object.entries(outcomesCases),
  ...Object.entries(diagnosticsCases),
])('%s', (_name, check) => check());
