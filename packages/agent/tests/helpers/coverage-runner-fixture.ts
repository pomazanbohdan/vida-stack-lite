import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkCoverageDependencies, captureCoverageRunnerInputs } from './coverage-fixture.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const maintainedSources = [
  'src/host-state.ts',
  'src/lifecycle/lifecycle-state.ts',
  'src/orchestration/persistent-session-handoff.ts',
  'src/orchestration/session-handoff.ts',
  'src/runtime-kernel.ts',
];

export function write(root: string, relative: string, bytes: string | Uint8Array): void {
  const target = path.join(root, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}

let runnerInputs: ReturnType<typeof captureCoverageRunnerInputs> | undefined;

export async function withRunnerCandidate(check: (root: string) => void | Promise<void>) {
  const root = await createRunnerCandidate();

  try {
    await check(root);
    rmSync(root, { recursive: true, force: true });
  } catch (error) {
    console.error('Preserved failed coverage runner fixture at ' + root);
    throw error;
  }
}

export function expectRunnerFailure(result: ReturnType<typeof launchRunner>, diagnostic: string) {
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(diagnostic);
}

export async function createRunnerCandidate(): Promise<string> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-runner-lock-candidate-'));

  try {
    runnerInputs ??= captureCoverageRunnerInputs(packageRoot);
    const materialize = await runnerInputs;
    materialize(root, ['src/**', 'bin/**']);

    for (const source of maintainedSources) write(root, source, 'export const fixture = true;\n');
    write(
      root,
      'tests/fixture.test.mjs',
      "import { test } from 'bun:test'; test('inert lock fixture test', () => {});\n",
    );
    // Bun loads its config before the entrypoint; preflight needs valid TOML.
    write(root, 'bunfig.toml', '[test]\n');
    write(root, 'schemas/fixture.schema.json', '{}\n');
    write(root, 'templates/fixture.template.yaml', 'fixture: true\n');
    write(root, 'instructions/fixture.md', 'fixture\n');
    linkCoverageDependencies(root, packageRoot);

    return root;
  } catch (error) {
    console.error(`Preserved failed coverage runner candidate at ${root}`);
    throw error;
  }
}

export function writeCaptureProbe(root: string, callbackBody: string, launcher?: 'published-fixture'): string {
  const markerPath = path.join(root, 'coverage-capture-probe.json');
  const preload = path.join(root, 'tooling', 'coverage-capture-probe-preload.ts');
  write(
    root,
    'tooling/coverage-capture-probe-preload.ts',
    `import * as evidence from './bun-coverage-evidence.ts';
import { mock } from 'bun:test';
import { existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const marker = ${JSON.stringify(markerPath)};
const observe = async (capturedRoot, selection, prepareSdkInputs) => {
  const outputRoot = path.join(root, 'coverage/bun-unified');
  const lockPath = path.join(outputRoot, 'coverage-run.lock');
  const lock = lstatSync(lockPath, { bigint: true });
  const prior = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : { calls: 0 };
  const observation = { calls: prior.calls + 1, dev: String(lock.dev), ino: String(lock.ino) };
  writeFileSync(marker, JSON.stringify(observation));
  ${callbackBody}
};
await mock.module('./bun-coverage-evidence.ts', () => ({
  ...evidence,
  ${launcher === 'published-fixture' ? "async publishedLauncherBinding() { return 'fixture'; }," : ''}
  async qualityInputs(capturedRoot, _additionalToolInputs, selection, prepareSdkInputs) {
    return observe(capturedRoot, selection, prepareSdkInputs);
  },
  async coverageInputs(capturedRoot, selection, prepareSdkInputs) {
    return observe(capturedRoot, selection, prepareSdkInputs);
  },
}));
`,
  );

  return preload;
}

export function lockFailureChildProgram(): string {
  return `
      import assert from 'node:assert/strict';
      import * as fs from 'node:fs';
      import path from 'node:path';
      import { mock } from 'bun:test';
      const real = { ...fs };
      const root = process.env.LOCK_CASE_ROOT;
      const mode = process.env.LOCK_CASE_MODE;
      const lockPath = path.join(root, 'coverage-run.lock');
      const writeError = new Error('controlled lock write failure');
      const closeError = new Error('controlled lock close failure');
      const statError = new Error('controlled lock stat failure');
      let ownedFd;
      let closes = 0;
      let statFault = false;
      await mock.module('node:fs', () => ({
        ...real,
        openSync(...args) {
          const fd = real.openSync(...args);
          if (args[0] === lockPath) ownedFd = fd;
          return fd;
        },
        writeFileSync(...args) {
          if (mode === 'acquire-write' && args[0] === ownedFd) throw writeError;
          return real.writeFileSync(...args);
        },
        fstatSync(fd, ...args) {
          if (mode === 'release-stat' && statFault && fd === ownedFd) { statFault = false; throw statError; }
          return real.fstatSync(fd, ...args);
        },
        closeSync(fd) {
          real.closeSync(fd);
          if (fd === ownedFd) { closes += 1; if (mode !== 'release-stat') throw closeError; }
        },
      }));
      const owner = await import(${JSON.stringify(new URL('../../tooling/coverage-run-lock.ts', import.meta.url).href)});
      let failure;
      try {
        const lock = owner.acquireCoverageRunLock(root);
        if (mode === 'release-stat') {
          statFault = true;
          assert.throws(() => owner.releaseCoverageRunLock(lock), error => error === statError);
          assert.equal(closes, 0);
          assert.equal(real.fstatSync(ownedFd).isFile(), true);
          assert.equal(real.existsSync(lockPath), true);
          assert.equal(owner.releaseCoverageRunLock(lock), true);
        } else {
          assert.equal(mode, 'release-mismatch');
          real.renameSync(lock.path, path.join(root, 'original-owned-lock'));
          real.writeFileSync(lock.path, 'foreign custody');
          owner.releaseCoverageRunLock(lock);
        }
      } catch (error) { failure = error; }
      if (mode === 'release-stat') {
        assert.equal(failure, undefined);
        assert.equal(real.existsSync(lockPath), false);
      } else if (mode === 'acquire-write') {
        assert.ok(failure instanceof AggregateError);
        assert.equal(failure.errors[0], writeError);
        assert.ok(failure.errors[1] instanceof AggregateError);
        assert.equal(failure.errors[1].errors[0], closeError);
        assert.equal(real.existsSync(lockPath), false);
      } else {
        assert.ok(failure instanceof AggregateError);
        assert.match(failure.errors[0].message, /no longer identifies the owned lock/);
        assert.equal(failure.errors[1], closeError);
        assert.equal(real.readFileSync(lockPath, 'utf8'), 'foreign custody');
      }
      assert.equal(closes, 1);
      assert.throws(() => real.fstatSync(ownedFd), { code: 'EBADF' });
      console.log(${JSON.stringify('coverage lock close fault qualified')});
    `;
}

export function launchInertTimeoutFixture(root: string) {
  write(
    root,
    'tests/fixture.test.mjs',
    "import { test } from 'bun:test'; test('inert lock fixture test', async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); });\n",
  );
  write(
    root,
    'tooling/inert-timeout-preload.ts',
    `import * as original from 'node:child_process';
import { mock } from 'bun:test';
import { writeFileSync } from 'node:fs';
const runSync = original.spawnSync;
const runAsync = original.spawn;
await mock.module('node:child_process', () => ({
  ...original,
  spawnSync(command: string, args: string[], options: Record<string, unknown>) {
    return runSync(command, args, options);
  },
  spawn(command: string, args: string[], options: Record<string, unknown>) {
    if (args[0] !== 'test') return runAsync(command, args, options as Parameters<typeof original.spawn>[2]);
    const child = runAsync(command, args, { ...options, timeout: 100 } as Parameters<typeof original.spawn>[2]);
    let spawnError: unknown;
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (status, signal) => {
      writeFileSync(${JSON.stringify(path.join(root, 'direct-child-outcome.json'))}, JSON.stringify({
        pid: child.pid, status, signal, error: spawnError === undefined ? null : String(spawnError),
        timeout_ms: 100, kill_signal: options.killSignal, stdio: options.stdio,
        suite_timeout: options.timeout, buffered_output: Object.hasOwn(options, 'maxBuffer'),
        test_timeout: args[args.indexOf('--timeout') + 1],
      }));
    });
    return child;
  },
}));
`,
  );

  return launchRunner(root, path.join(root, 'tooling/inert-timeout-preload.ts'));
}

export function launchRunner(
  root: string,
  preload?: string,
  environment: NodeJS.ProcessEnv = {},
  args: string[] = [],
  options: { entrypoint?: string; timeoutMs?: number } = {},
) {
  return spawnSync(
    process.execPath,
    [
      ...(preload ? ['--preload', preload] : []),
      path.join(root, options.entrypoint ?? 'tooling/run-bun-coverage.ts'),
      ...args,
    ],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 60_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, BUN_OPTIONS: '', ...environment },
    },
  );
}
