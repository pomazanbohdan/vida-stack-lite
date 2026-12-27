import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import {
  createRunnerCandidate,
  withRunnerCandidate,
  expectRunnerFailure,
  launchRunner,
  write,
  writeCaptureProbe,
} from './helpers/coverage-runner-fixture.ts';

test('current coverage typecheck failure releases the owned lock before capture', async () => {
  await withRunnerCandidate((root) => {
    const manifest: unknown = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

    if (!isPlainRecord(manifest) || !isPlainRecord(manifest.scripts))
      throw new Error('Coverage runner fixture manifest has no scripts object');
    manifest.scripts['typecheck:pinned'] = 'bun -e "process.exit(7)"';
    write(root, 'package.json', JSON.stringify(manifest));
    const preload = writeCaptureProbe(root, "throw new Error('capture must not follow failed typecheck');");
    const result = launchRunner(root, preload);
    expectRunnerFailure(result, 'Pinned coverage typecheck failed.');
    expect(existsSync(path.join(root, 'coverage-capture-probe.json'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/runs'))).toBe(false);
  });
});

test('historical baseline selection skips current typecheck before a controlled capture failure', async () => {
  await withRunnerCandidate((root) => {
    const args = ['--published-baseline=b549951'];
    expectRunnerFailure(
      launchRunner(root, undefined, {}, args),
      'Published coverage requires the packages/agent directory.',
    );

    const preload = writeCaptureProbe(
      root,
      `if (selection !== 'published-baseline-bun-native') throw new Error('unexpected selection');
       throw new Error('controlled baseline capture failure');`,
      'published-fixture',
    );

    const result = launchRunner(root, preload, {}, args);
    expectRunnerFailure(result, 'controlled baseline capture failure');
    expect(existsSync(path.join(root, 'typecheck.marker'))).toBe(false);
    const observation: unknown = JSON.parse(readFileSync(path.join(root, 'coverage-capture-probe.json'), 'utf8'));
    expect(observation).toMatchObject({ calls: 1 });
    expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/runs'))).toBe(false);
  });
});

test('unknown current typecheck producer retains the shared coverage lock', async () => {
  const root = await createRunnerCandidate();
  let passed = false;

  try {
    writeCaptureProbe(root, "throw new Error('capture after UNKNOWN');");
    write(
      root,
      'tooling/unknown-typecheck-preload.ts',
      `import './coverage-capture-probe-preload.ts';
import * as original from 'node:child_process';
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

    const result = launchRunner(root, path.join(root, 'tooling/unknown-typecheck-preload.ts'));
    expectRunnerFailure(result, 'Pinned coverage typecheck outcome is UNKNOWN; preserve the run lock.');
    expect(existsSync(path.join(root, 'typecheck.marker'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage-capture-probe.json'))).toBe(false);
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
  await withRunnerCandidate((root) => {
    const preload = writeCaptureProbe(root, "throw new Error('capture must not run with spent budget');");
    const result = launchRunner(root, preload, { VIDA_PINNED_COMMAND_BUDGET_MS: '0' });
    expectRunnerFailure(result, 'Execution budget exhausted before child launch.');
    expect(existsSync(path.join(root, 'coverage/bun-unified/runs'))).toBe(false);
    expect(existsSync(path.join(root, 'typecheck.marker'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage-capture-probe.json'))).toBe(false);
    expect(existsSync(path.join(root, 'coverage/bun-unified/coverage-run.lock'))).toBe(false);
  });
});
