import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  const result = spawnSync(process.execPath, args, {
    cwd: packageRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });

  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();

  return result;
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
  for (const [args, message] of [
    [['fn'], 'usage: profile-workload.ts fn <module-path> <export-name> [json-args...]'],
    [['junit'], 'usage: profile-workload.ts junit <junit-xml-path>'],
    [['timings', 'out.json'], 'usage: profile-workload.ts timings <junit-xml-path...> <out-json-path>'],
    [['bogus'], "unknown mode: bogus (expected 'fn', 'junit' or 'timings')"],
  ] as const) {
    const result = runCli(['tooling/profile-workload.ts', ...args]);
    expect(result.status, message).toBe(2);
    expect(result.stderr).toBe(message + '\n');
    expect(result.stdout).toBe('');
  }

  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'profile-workload-empty-'));

  try {
    const xmlPath = path.join(fixtureRoot, 'empty.xml');
    writeFileSync(xmlPath, '<testsuites />');

    const output = path.join(fixtureRoot, 'out.json');
    const emptyTimings = runCli(['tooling/profile-workload.ts', 'timings', xmlPath, output]);

    expect(emptyTimings.status).toBe(1);
    expect(existsSync(output)).toBe(false);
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
    expect(result.stdout + result.stderr).toMatch(/\b1 pass\b/u);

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
