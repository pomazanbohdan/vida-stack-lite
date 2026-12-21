import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import { createRunnerCandidate, launchRunner, write, writeCaptureProbe } from './helpers/coverage-runner-fixture.ts';

test('current coverage typecheck failure releases the owned lock before capture', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const manifest: unknown = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

    if (!isPlainRecord(manifest) || !isPlainRecord(manifest.scripts))
      throw new Error('Coverage runner fixture manifest has no scripts object');
    manifest.scripts['typecheck:pinned'] = 'bun -e "process.exit(7)"';
    write(root, 'package.json', JSON.stringify(manifest));
    const preload = writeCaptureProbe(root, "throw new Error('capture must not follow failed typecheck');");
    const result = launchRunner(root, preload);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Pinned coverage typecheck failed.');
    expect(existsSync(path.join(root, 'coverage-capture-probe.json'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/runs'))).toBe(false);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed coverage typecheck fixture at ${root}`);
  }
});

test('historical baseline selection skips current typecheck before a controlled capture failure', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const preload = writeCaptureProbe(root, "throw new Error('controlled baseline capture failure');");
    const result = launchRunner(root, preload, {}, ['--published-baseline=b549951']);
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('controlled baseline capture failure');
    expect(existsSync(path.join(root, 'typecheck.marker'))).toBe(false);
    const observation: unknown = JSON.parse(readFileSync(path.join(root, 'coverage-capture-probe.json'), 'utf8'));
    expect(observation).toMatchObject({ calls: 1 });
    expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/runs'))).toBe(false);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed baseline selection fixture at ${root}`);
  }
});

test('unknown current typecheck producer retains the shared coverage lock', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    write(
      root,
      'tooling/unknown-typecheck-preload.ts',
      `import * as original from 'node:child_process';
import { mock } from 'bun:test';
const run = original.spawnSync;
mock.module('node:child_process', () => ({
  spawnSync(command: string, args: string[], options: Record<string, unknown>) {
    if (args[0] === 'run' && args[1] === 'typecheck:pinned')
      return { pid: undefined, status: null, signal: null, error: Object.assign(new Error('uncertain'), { code: 'EIO' }) };
    return run(command, args, options);
  },
}));
`,
    );

    const result = spawnSync(
      process.execPath,
      [
        '--preload',
        path.join(root, 'tooling/unknown-typecheck-preload.ts'),
        path.join(root, 'tooling/run-bun-coverage.ts'),
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, BUN_OPTIONS: '' },
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Pinned coverage typecheck outcome is UNKNOWN; preserve the run lock.');
    expect(existsSync(path.join(root, 'typecheck.marker'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage-capture-probe.json'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(true);
    expect(existsSync(path.join(root, 'coverage/bun-unified/runs'))).toBe(false);
    passed = true;
  } finally {
    if (passed) console.warn(`Retained controlled UNKNOWN typecheck fixture at ${root}`);
    else console.error(`Preserved failed unknown typecheck fixture at ${root}`);
  }

  expect(existsSync(root)).toBe(true);
  expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(true);
});

test('spent inherited command budget launches neither typecheck nor capture', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    const preload = writeCaptureProbe(root, "throw new Error('capture must not run with spent budget');");
    const result = launchRunner(root, preload, { VIDA_PINNED_COMMAND_BUDGET_MS: '0' });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Execution budget exhausted before child launch.');
    expect(existsSync(path.join(root, 'typecheck.marker'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage-capture-probe.json'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(false);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Preserved failed spent-budget fixture at ${root}`);
  }
});
