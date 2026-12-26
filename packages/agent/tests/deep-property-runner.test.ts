import { expect, test } from 'bun:test';
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };

const packageRoot = path.resolve(import.meta.dirname, '..');

const entry = 'tooling/run-property.ts';

if (manifest.scripts['test:deep:pinned'] !== 'bun ' + entry)
  throw new Error('Deep property command has no supported package-owned runner');

async function runDeepProperty(overrides: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: '/vida-no-runtime-on-path',
    FAST_CHECK_NUM_RUNS: '16',
    FAST_CHECK_SEED: '20260830',
  };

  delete env.BUN_OPTIONS;
  delete env.FAST_CHECK_PATH;
  Object.assign(env, overrides);

  const child = Bun.spawn([process.execPath, '--no-env-file', '--no-install', entry], {
    cwd: packageRoot,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  return { exitCode, stdout, stderr };
}

test('deep property command uses the current Bun executable without a PATH runtime fallback', async () => {
  const { exitCode, stdout, stderr } = await runDeepProperty();
  expect(exitCode, stderr || stdout).toBe(0);
  expect(stderr).toMatch(/\b[1-9]\d* pass\b/u);
  expect(stderr).toMatch(/\b0 fail\b/u);

  for (const suite of ['public-ingress', 'config', 'envelopes', 'authorization'])
    expect(stderr).toContain('fuzz-' + suite + '.test.ts');

  expect(stderr).toMatch(/Ran [1-9]\d* tests across 4 files/u);
});

test.each([
  ['seed', { FAST_CHECK_SEED: '1junk' }, 'Property seed and positive run count must be safe integers.'],
  ['run count', { FAST_CHECK_NUM_RUNS: '0' }, 'Property seed and positive run count must be safe integers.'],
  ['replay path', { FAST_CHECK_PATH: 'not-a-shrink-path' }, 'Unable to replay, got invalid path=not-a-shrink-path'],
] as const)('deep property command forwards and rejects invalid %s', async (_name, overrides, message) => {
  const result = await runDeepProperty(overrides);
  expect(result.exitCode, result.stderr || result.stdout).toBe(1);
  expect(result.stderr).toContain(message);
  expect(result.stderr).toMatch(/\b[1-9]\d* fail\b/u);
});
