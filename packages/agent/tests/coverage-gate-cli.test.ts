import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isObjectValue } from '../src/contracts/predicate-primitives.ts';
import { coverageToolInputs } from '../tooling/bun-coverage-evidence.ts';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const gate = path.join(packageRoot, 'tooling/coverage-gate.ts');

const unboundReport = {
  schema: 'VidaBunCoverageReport/v1',
  run_id: '00000000-0000-0000-0000-000000000000',
  manifest_path: 'noncanonical-manifest.json',
  manifest_sha256: '0'.repeat(64),
  runtime_executable_sha256: '0'.repeat(64),
  sources: [null],
  tests: [],
  test_inputs: [],
  tool_inputs: [],
  shards: [],
  processes: [],
  coverage: {},
};

const invalidIdentity = /Coverage report schema or run identity is invalid/;

test.each([
  ['missing report', null, /ENOENT.*звіт\.json/u],
  ['invalid UTF-8', Buffer.from([0xff]), /utf-8/i],
  ['malformed JSON', Buffer.from('{'), /JSON Parse error/i],
  ['null report', Buffer.from('null'), /Invalid record: coverage report/],
  ['unbound pass claim', Buffer.from('{"status":"pass","schema":"CandidateCoverageReport/v3"}'), invalidIdentity],
  [
    'focused diagnostic',
    Buffer.from(
      JSON.stringify({ ...unboundReport, schema: 'VidaBunFocusedCoverageDiagnostic/v1', scope_passed: true }),
    ),
    invalidIdentity,
  ],
  [
    'decoded shape without provenance',
    Buffer.from(JSON.stringify(unboundReport)),
    /^Coverage manifest path is not canonical\.$/,
  ],
] as const)('native coverage gate rejects %s without changing report bytes', (_name, bytes, reason) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-gate-cli-'));
  const relativeReport = 'nested reports/звіт.json';
  const report = path.join(root, relativeReport);

  try {
    if (bytes !== null) {
      mkdirSync(path.dirname(report));
      writeFileSync(report, bytes);
    }

    const childEnvironment: NodeJS.ProcessEnv = { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
    // Each fixture supplies its complete argv; ambient Bun arguments must not
    // replace the report-path/decoding scenario selected by this test.
    delete childEnvironment.BUN_OPTIONS;

    const child = spawnSync(
      process.execPath,
      ['--no-env-file', '--no-install', `--config=${path.join(packageRoot, 'bunfig.toml')}`, gate, relativeReport],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10_000,
        maxBuffer: 64 * 1024,
        env: childEnvironment,
      },
    );

    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(1);
    expect(child.stderr).toBe('');
    const result: unknown = JSON.parse(child.stdout);
    expect(result).toMatchObject({
      schema: 'CandidateCoverageReport/v3',
      status: 'fail',
    });

    if (!isObjectValue(result) || result === null || !('reason' in result)) throw new Error('Missing denial reason');
    expect(result.reason).toMatch(reason);
    expect(result).not.toHaveProperty('totals');
    expect(result).not.toHaveProperty('run_id');

    if (bytes === null) expect(() => readFileSync(report)).toThrow(/ENOENT/u);
    else expect(readFileSync(report)).toEqual(bytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native coverage gate is delivered and captured under its maintained TS path', () => {
  const manifest: unknown = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  expect(manifest).toMatchObject({ scripts: { 'coverage:gate:pinned': 'bun tooling/coverage-gate.ts' } });

  for (const file of ['tooling/coverage-gate.ts', 'tooling/bun-coverage-report-validator.ts'])
    expect(coverageToolInputs).toContain(file);

  if (manifest === null || !isObjectValue(manifest) || !('files' in manifest) || !Array.isArray(manifest.files))
    throw new Error('Package payload is unavailable');
  expect(manifest.files).toContain('tooling/coverage-gate.ts');
  expect(manifest.files).not.toContain('tooling/coverage-gate.mjs');
  expect(manifest.files).toContain('tooling/bun-coverage-report-validator.ts');
  expect(manifest.files).not.toContain('tooling/bun-coverage-report-validator.mjs');
  expect(manifest.files).not.toContain('tooling/bun-coverage-report-validator.d.mts');
});
