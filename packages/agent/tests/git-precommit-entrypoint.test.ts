import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { prependEnvironmentPath } from '../tooling/environment-path.js';
import { taskProofControls } from '../tooling/task-proof.js';
import { createPrecommitFixture, fixtureGit, formatPrecommitFixture } from './helpers/precommit-repository-fixture.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const repositoryRoot = path.resolve(packageRoot, '../..');

function installedHookFixture(entries?: readonly string[], taskControls: readonly string[] = []): string {
  const root = createPrecommitFixture(entries);
  const pkg = path.join(root, 'packages/agent');
  const plugin = 'tooling/lint-plugins/no-comments.ts';
  mkdirSync(path.dirname(path.join(pkg, plugin)), { recursive: true });
  copyFileSync(path.join(packageRoot, plugin), path.join(pkg, plugin));
  formatPrecommitFixture(root, [plugin]);
  fixtureGit(root, ['add', '--', 'packages/agent/' + plugin]);

  if (taskControls.length) {
    for (const file of taskControls)
      writeFileSync(
        path.join(pkg, file),
        "import { test, expect } from 'bun:test';\n\ntest('fixture gate control', () => expect(1).toBe(1));\n",
      );

    // Only the index keeps this stand-in: the junction below replaces the worktree tooling.
    const builder = 'tooling/build-package.ts';
    writeFileSync(
      path.join(pkg, builder),
      "declare const Bun: { file(path: string): Blob; write(path: string, data: Blob): Promise<number> };\n\nawait Bun.write('dist/index.ts', Bun.file('src/index.ts'));\n\nexport {};\n",
    );
    const added = [...taskControls, builder];
    formatPrecommitFixture(root, added);
    fixtureGit(root, ['add', '--', ...added.map((file) => 'packages/agent/' + file)]);
  }

  for (const directory of ['node_modules', 'tooling']) {
    rmSync(path.join(pkg, directory), { recursive: true });
    symlinkSync(
      path.join(packageRoot, directory),
      path.join(pkg, directory),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }

  mkdirSync(path.join(root, '.githooks'));
  copyFileSync(path.join(repositoryRoot, '.githooks/pre-commit'), path.join(root, '.githooks/pre-commit'));
  chmodSync(path.join(root, '.githooks/pre-commit'), 0o755);
  writeFileSync(path.join(pkg, 'bunfig.toml'), '');
  copyFileSync(path.join(packageRoot, 'oxlint.config.json'), path.join(pkg, 'oxlint.config.json'));
  copyFileSync(path.join(packageRoot, 'oxlint.anti-slop.config.json'), path.join(pkg, 'oxlint.anti-slop.config.json'));
  fixtureGit(root, [
    'add',
    '--',
    '.githooks/pre-commit',
    'packages/agent/bunfig.toml',
    'packages/agent/oxlint.config.json',
    'packages/agent/oxlint.anti-slop.config.json',
  ]);
  fixtureGit(root, ['config', 'user.email', 'fixture@example.invalid']);
  fixtureGit(root, ['config', 'user.name', 'Fixture']);
  fixtureGit(root, ['commit', '-qm', 'fixture baseline before hooks']);
  fixtureGit(root, ['config', 'core.hooksPath', '.githooks']);
  const bin = path.join(root, 'runtime-bin');
  mkdirSync(bin);

  if (process.platform === 'win32') copyFileSync(process.execPath, path.join(bin, 'bun.exe'));
  else symlinkSync(process.execPath, path.join(bin, 'bun'), 'file');

  return root;
}

const cases: ReadonlyArray<readonly [string, string, string, RegExp]> = [
  [
    'implementation without a test change',
    'src/index.ts',
    "import { parse } from '@babel/parser';\n\nexport const value = parse('false');\n",
    /matching test architecture/u,
  ],
  [
    'impure decision',
    'src/value.pure.ts',
    'export const now = Date.now();\n',
    /no-restricted-globals|Unexpected use of 'Date'/u,
  ],
  [
    'unformatted staged TypeScript',
    'src/index.ts',
    "import { parse } from '@babel/parser';export const value=parse('true');",
    /formatting|Formatting/u,
  ],
  [
    'staged TypeScript error',
    'src/index.ts',
    "import { parse } from '@babel/parser';\nexport const value: number = parse('true');\n",
    /TS2322/u,
  ],
  [
    'type-correct floating promise',
    'src/index.ts',
    "import { parse } from '@babel/parser';\nexport const value = parse('true');\nasync function observed() {\n  return 1;\n}\nobserved();\n",
    /no-floating-promises/u,
  ],
  [
    'focused Bun alias',
    'tests/focused.test.ts',
    "import { test as check } from 'bun:test';\ncheck.only('fixture', () => {});\n",
    /Focused test is forbidden/u,
  ],
  [
    'silently discarded promise rejection',
    'src/index.ts',
    "import { parse } from '@babel/parser';\n\nexport const value = parse('true');\n\nvoid Promise.reject(new Error('fixture')).catch(() => undefined);\n",
    /anti-slop\(no-silent-promise-catch\)/u,
  ],
  [
    'loop whose condition never changes',
    'src/index.ts',
    "import { parse } from '@babel/parser';\n\nexport const value = parse('true');\n\nexport function retry(pending: boolean) {\n  while (pending) parse('true');\n}\n",
    /no-unmodified-loop-condition/u,
  ],
  [
    'loop that cannot reach a second iteration',
    'src/index.ts',
    "import { parse } from '@babel/parser';\n\nexport const value = parse('true');\n\nexport function firstValue() {\n  for (const value of ['true', 'false']) return parse(value);\n}\n",
    /no-unreachable-loop/u,
  ],
  ['external Node invocation', 'bin/external-runtime.ts', "Bun.spawn(['node', '--version']);\n", /no-external-node/u],
  [
    'catch wrapper that loses the original error',
    'src/index.ts',
    "import { parse } from '@babel/parser';\n\nexport const value = parse('true');\n\nexport function parseFixture() {\n  try {\n    return parse('true');\n  } catch (error) {\n    throw new Error(String(error));\n  }\n}\n",
    /preserve-caught-error/u,
  ],
];

test('checked-in pre-commit accepts valid staged bytes while retaining broken unstaged bytes and unrelated data', () => {
  const root = installedHookFixture(undefined, taskProofControls);

  try {
    const relative = 'packages/agent/src/index.ts';
    const file = path.join(root, relative);
    writeFileSync(file, 'import { parse } from "@babel/parser";\n\nexport const value = parse("false");\n');
    formatPrecommitFixture(root, ['src/index.ts']);
    const staged = readFileSync(file, 'utf8');
    writeFileSync(
      path.join(root, 'packages/agent/tests/value.test.ts'),
      "import {test, expect} from 'bun:test';\nimport { readFileSync } from 'node:fs';\nimport { value } from '../src/index.js';\n\ntest('parsed file',()=>{expect(value.type).toBe('File');expect(value.program.body).toHaveLength(1);expect(readFileSync('dist/index.ts','utf8')).toContain('parse(\"false\")');});\n",
    );
    formatPrecommitFixture(root, ['tests/value.test.ts']);
    fixtureGit(root, ['add', '--', relative, 'packages/agent/tests/value.test.ts']);
    const worktree = 'deliberately invalid unstaged TypeScript';
    writeFileSync(file, worktree);
    writeFileSync(path.join(root, 'unrelated.txt'), 'staged unrelated bytes\n');
    fixtureGit(root, ['add', '--', 'unrelated.txt']);
    writeFileSync(path.join(root, 'unrelated.txt'), 'unstaged unrelated bytes\n');
    writeFileSync(path.join(root, 'untracked.txt'), 'untracked bytes\n');

    const proofFile = path.join(root, 'task-proof.json');

    const runTask = () =>
      spawnSync(process.execPath, [path.join(packageRoot, 'tooling/git-quality-hooks.ts'), 'task'], {
        cwd: root,
        env: prependEnvironmentPath(
          { ...process.env, VIDA_TASK_PROOF_FILE: proofFile },
          path.join(root, 'runtime-bin'),
        ),
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });

    const suite = path.join(root, 'packages/agent/tests/value.test.ts');
    const valid = readFileSync(suite, 'utf8');
    writeFileSync(
      suite,
      valid + "\ntest.if(value.program.body.length === 0)('skipped',()=>expect(value).toBeDefined());\n",
    );
    formatPrecommitFixture(root, ['tests/value.test.ts']);
    fixtureGit(root, ['add', '--', suite]);
    const skipped = runTask();
    expect(skipped.status, skipped.stdout + skipped.stderr).toBe(1);
    expect(skipped.stderr).toContain('New disabled tests');
    expect(existsSync(proofFile)).toBe(false);
    writeFileSync(suite, valid);
    fixtureGit(root, ['add', '--', suite]);
    const task = runTask();
    expect(task.status, task.stdout + task.stderr).toBe(0);
    expect(task.stdout).toContain('"passed":1');
    expect(task.stdout).toContain('"gateControls":[{"file":');
    expect(task.stdout.trimEnd().split(/\r?\n/u).at(-1)).toBe(readFileSync(proofFile, 'utf8').trimEnd());

    const result = spawnSync('git', ['commit', '-qm', 'accept staged snapshot'], {
      cwd: root,
      env: prependEnvironmentPath({ ...process.env }, path.join(root, 'runtime-bin')),
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    });

    if (result.error || result.signal || result.status === null)
      throw new Error(`Uncertain commit: ${result.error?.message ?? result.signal}`);
    expect(result.status).toBe(0);
    const empty = runTask();
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('Stage one Agent implementation task');
    expect(fixtureGit(root, ['show', `HEAD:${relative}`])).toBe(staged);
    expect(readFileSync(file, 'utf8')).toBe(worktree);
    expect(fixtureGit(root, ['show', 'HEAD:unrelated.txt'])).toBe('staged unrelated bytes\n');
    expect(readFileSync(path.join(root, 'unrelated.txt'), 'utf8')).toBe('unstaged unrelated bytes\n');
    expect(readFileSync(path.join(root, 'untracked.txt'), 'utf8')).toBe('untracked bytes\n');
    expect(fixtureGit(root, ['ls-files', '--', 'untracked.txt'])).toBe('');
  } catch (error) {
    console.warn(`Retained failed pre-commit fixture: ${root}`);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
}, 40_000);

for (const [name, relative, body, diagnostic] of cases)
  test(`checked-in pre-commit rejects ${name} without changing staged or worktree bytes`, () => {
    const root = installedHookFixture(relative === 'src/index.ts' ? undefined : ['src/index.ts', relative]);

    try {
      const file = path.join(root, 'packages/agent', relative);
      writeFileSync(file, body);

      if (name !== 'unformatted staged TypeScript') formatPrecommitFixture(root, [relative]);
      const stagedBody = readFileSync(file, 'utf8');
      fixtureGit(root, ['add', '--', `packages/agent/${relative}`]);
      // Git commit itself refreshes cache-tree metadata before invoking the hook.
      // Object/mode custody here complements the direct gate's raw-index proof.
      const index = fixtureGit(root, ['ls-files', '--stage', '-z']);
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });

      if (head.status !== 0 || head.error || head.signal) throw new Error('Cannot observe fixture HEAD');

      const result = spawnSync('git', ['commit', '-qm', 'must reject'], {
        cwd: root,
        env: prependEnvironmentPath({ ...process.env }, path.join(root, 'runtime-bin')),
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });

      if (result.error || result.signal || result.status === null)
        throw new Error(`Uncertain commit: ${result.error?.message ?? result.signal}`);
      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toMatch(diagnostic);
      expect(readFileSync(file, 'utf8')).toBe(stagedBody);
      expect(fixtureGit(root, ['ls-files', '--stage', '-z'])).toBe(index);
      const after = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
      expect(after.status).toBe(0);
      expect(after.stdout).toBe(head.stdout);
    } catch (error) {
      console.warn(`Retained failed pre-commit fixture: ${root}`);
      throw error;
    }

    rmSync(root, { recursive: true, force: true });
  }, 40_000);
