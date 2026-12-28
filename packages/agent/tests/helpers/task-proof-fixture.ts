import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runTaskProof, type stagedTaskProof } from '../../tooling/task-proof.js';
import type { StagedGitSnapshotContext } from '../../tooling/staged-git-snapshot.js';

export function snapshot(files: Record<string, string>, changed: string[]): StagedGitSnapshotContext {
  return {
    env: {},
    snapshotRoot: 'fixture',
    trackedFiles: Object.keys(files),
    stagedText: (file) => files[file],
    previousBlob: () => {
      throw new Error('unexpected prior revision');
    },
    stagedDelta: changed.map((file, index) => ':000000 100644 000 ' + (index + 1) + ' A\0' + file + '\0').join(''),
  };
}

export function report(files: readonly string[], passed: readonly string[], skipped: readonly string[] = []) {
  const counts = (n: number) =>
    `tests="${n * (passed.length + skipped.length)}" assertions="${n * passed.length}" failures="0" skipped="${n * skipped.length}" errors="0"`;

  const suites = files.map((file) => {
    const start = (name: string) => `<testcase file="${file}" name="${name}"`;
    const successes = passed.map((name) => start(name) + ' assertions="1"/>');
    const omissions = skipped.map((name) => start(name) + ' assertions="0"><skipped/></testcase>');

    return `<testsuite name="${file}" file="${file}" ${counts(1)}>${successes.join('')}${omissions.join('')}</testsuite>`;
  });

  return `<testsuites name="bun test" ${counts(files.length)}>${suites.join('')}</testsuites>`;
}

export function runFixtureProof(
  suite: string,
  example: string,
  plan: Parameters<typeof runTaskProof>[0],
  suiteText: string,
  names: readonly string[],
  skipped: string[] = [],
) {
  const relative = suite.slice('packages/agent/'.length);
  const dir = mkdtempSync(path.join(tmpdir(), 'task-automatic-'));
  const root = path.join(dir, 'snapshot');

  try {
    mkdirSync(path.join(root, 'packages/agent/tests'), { recursive: true });

    return runTaskProof({ ...plan, tests: [suite] }, root, 'bun', {}, (_, args, cwd, env) => {
      if (args[0] === 'tooling/build-package.ts') return;

      expect(args[0]).toBe('test');
      const files = args.slice(3).map((arg) => arg.slice(2));
      const selectedSuite = files.includes(relative);
      expect(env.VIDA_ISOLATED_TEST_FILE).toBe(selectedSuite ? path.resolve(root, suite) : undefined);

      for (const file of files) writeFileSync(path.join(cwd, file), file === relative ? suiteText : example);
      writeFileSync(
        args[2]!.slice('--reporter-outfile='.length),
        selectedSuite ? report(files, names, skipped) : report(files, ['one']),
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkPlatformGuards(
  header: string,
  check: (before: string, after: string) => () => ReturnType<typeof stagedTaskProof>,
) {
  for (const matrix of ['', '.each([1,2])']) {
    const active = header + 'test' + matrix + "('one',()=>{expect(value).toBe(1)});";
    const hidden = active.replace('{expect', '{if(!available())return;expect');
    const visible = active.replace('test' + matrix + '(', 'test.skipIf(!available())' + matrix + '(');
    expect(check(hidden, visible)()).toBeUndefined();

    if (matrix) expect(check(hidden, visible.replace('[1,2]', '[1]'))).toThrow(/New disabled tests/u);
    expect(check(active, hidden)).toThrow(/silent test guards/u);
    expect(check(visible, hidden)).toThrow(/silent test guards/u);
    expect(check(hidden, visible.replace('available', 'other'))).toThrow(/New disabled tests/u);
  }

  const wrapped =
    header +
    "const group=(title,fn,rows,timeout)=>test.skipIf(process.platform !== 'win32').each(rows)(title,fn,timeout);" +
    "group('row %s',n=>expect(n).toBeTruthy(),['a','b'] as const);";

  const exposed =
    header + "test.skipIf(process.platform !== 'win32').each(['a','b'] as const)('row %s',n=>expect(n).toBeTruthy());";

  expect(check(wrapped, exposed)()).toBeUndefined();

  const scalar =
    header +
    "const single=(title,fn,timeout)=>test.skipIf(process.platform !== 'win32')(title,fn,timeout);single('one',()=>expect(value).toBe(1),30000);";

  const direct = header + "test.skipIf(process.platform !== 'win32')('one',()=>expect(value).toBe(1),30000);";
  expect(check(scalar, direct)()).toBeUndefined();
  expect(check(scalar, direct.replace('win32', 'linux'))).toThrow(/New disabled tests/u);

  for (const altered of [
    wrapped.replace("'b'", "'c'"),
    wrapped.replace('win32', 'linux'),
    wrapped.replace('fn,rows', 'rows,fn'),
    wrapped.replaceAll('rows', 'process'),
    wrapped.replace('const group', 'const process={platform:"win32"};const group'),
  ])
    expect(check(altered, exposed)).toThrow(/New disabled tests/u);
}
