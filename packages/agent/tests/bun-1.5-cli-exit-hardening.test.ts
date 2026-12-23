import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../bin/documentation-clear.ts';
import '../tooling/check-fast.ts';
import '../tooling/crap-gate.ts';
import '../tooling/lint-hash-baseline.ts';
import '../tooling/mutation-gate.ts';
import '../tooling/profile-workload.ts';
import '../tooling/test-shard.ts';
import '../../../tooling/agent/release-assurance.ts';

const packageRoot = path.resolve(import.meta.dirname, '..');

function runCli(args: string[]) {
  return spawnSync(process.execPath, args, {
    cwd: packageRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

test('documentation-clear --help completes without exit truncation', () => {
  const result = runCli(['bin/documentation-clear.ts', '--help']);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout.endsWith('\n')).toBe(true);
  expect(JSON.parse(result.stdout)).toMatchObject({
    schema: 'VidaAgentCommandResult/v1',
    command: 'documentation-clear',
    status: 'help',
  });
});

test('profile-workload flushes usage and timing errors before exiting nonzero', () => {
  const missingFn = runCli(['tooling/profile-workload.ts', 'fn']);
  expect(missingFn.status).toBe(2);
  expect(missingFn.stderr).toBe('usage: profile-workload.ts fn <module-path> <export-name> [json-args...]\n');

  const missingJunit = runCli(['tooling/profile-workload.ts', 'junit']);
  expect(missingJunit.status).toBe(2);
  expect(missingJunit.stderr).toBe('usage: profile-workload.ts junit <junit-xml-path>\n');

  const missingTimings = runCli(['tooling/profile-workload.ts', 'timings', 'out.json']);
  expect(missingTimings.status).toBe(2);
  expect(missingTimings.stderr).toBe('usage: profile-workload.ts timings <junit-xml-path...> <out-json-path>\n');

  const unknownMode = runCli(['tooling/profile-workload.ts', 'bogus']);
  expect(unknownMode.status).toBe(2);
  expect(unknownMode.stderr).toBe("unknown mode: bogus (expected 'fn', 'junit' or 'timings')\n");

  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'profile-workload-empty-'));

  try {
    const xmlPath = path.join(fixtureRoot, 'empty.xml');
    writeFileSync(xmlPath, '<testsuites />');

    const emptyTimings = runCli([
      'tooling/profile-workload.ts',
      'timings',
      xmlPath,
      path.join(fixtureRoot, 'out.json'),
    ]);

    expect(emptyTimings.status).toBe(1);
    expect(emptyTimings.stderr).toBe(`timings: no testcases found in: ${xmlPath}\n`);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('test-shard forwards a --files-from list to the Bun test runner', () => {
  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'test-shard-files-from-'));

  try {
    const probePath = path.join(fixtureRoot, 'probe.test.ts');
    const listPath = path.join(fixtureRoot, 'files.txt');
    writeFileSync(
      probePath,
      "import { expect, test } from 'bun:test';\ntest('probe', () => { expect(1).toBe(1); });\n",
    );
    writeFileSync(listPath, `${probePath}\n`);
    const result = runCli(['tooling/test-shard.ts', '--jobs', '1', '--timeout', '5000', '--files-from', listPath]);
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toContain('1 pass');

    const missing = runCli(['tooling/test-shard.ts', '--files-from']);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toBe('test-shard: --files-from expects a path\n');
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('check-fast reports a failed project check with a nonzero exit', () => {
  const result = runCli(['tooling/check-fast.ts', '--serial', 'missing-tsconfig.json']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('check-fast: missing-tsconfig.json exited');
});

test('lint-hash-baseline drains check output before exiting nonzero', () => {
  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'lint-hash-baseline-'));

  try {
    const lintPath = path.join(fixtureRoot, 'lint.json');
    const baselinePath = path.join(fixtureRoot, 'baseline.json');
    writeFileSync(lintPath, '{"diagnostics":[]}\n');
    writeFileSync(
      baselinePath,
      JSON.stringify({ version: 1, generatedFrom: 'test', entries: { 'foo|bar|baz': { count: 1 } } }),
    );
    const result = runCli(['tooling/lint-hash-baseline.ts', 'check', lintPath, baselinePath, '--strict-stale']);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('check: errors=0 new=0 stale=1');
    expect(result.stdout.endsWith('\n')).toBe(true);
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
