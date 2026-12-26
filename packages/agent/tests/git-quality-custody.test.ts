import { expect, test } from 'bun:test';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import {
  copyFileSync,
  linkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stableInputs, verifyStagedObjects } from '../tooling/git-quality-hooks.js';
import { prependEnvironmentPath } from '../tooling/environment-path.js';
import { captureRuntimeInputClosure } from '../tooling/bun-coverage-evidence.ts';
import { releaseSourceProfileFiles } from '../tooling/windows-push-profile.ts';
import { readPin } from '../bin/bun.ts';
import packageMetadata from '../package.json' with { type: 'json' };

const packageRoot = path.resolve(import.meta.dirname, '..');
const repositoryRoot = path.resolve(packageRoot, '../..');

const maintained = [
  'AGENTS.md',
  'AGENT.sidecar.md',
  'agent-runtime.config.v1.yaml',
  '.gitattributes',
  'packages/agent/src/initial.ts',
];

function execute(
  root: string,
  executable: string,
  args: string[],
  options: Partial<SpawnSyncOptionsWithStringEncoding> = {},
): SpawnSyncReturns<string> {
  const result = spawnSync(executable, args, {
    ...options,
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  });

  if (result.error || result.signal || result.status === null)
    throw new Error(`Uncertain fixture command: ${result.error?.message ?? result.signal ?? 'missing exit'}`);

  return result;
}

function git(root: string, ...args: string[]): string {
  const result = execute(root, 'git', args);

  if (result.status !== 0) throw new Error(`Fixture Git failed: ${result.stderr}`);

  return result.stdout;
}

function installPushInputs(root: string, pkg: string, profileInputs: ReadonlyMap<string, Buffer>) {
  mkdirSync(path.join(pkg, 'tooling'));
  mkdirSync(path.join(root, '.githooks'));

  for (const file of [
    'git-quality-hooks.ts',
    'function-inventory.ts',
    'focused-test-guard.ts',
    'environment-path.ts',
    'babel-syntax.ts',
  ]) {
    const relative = `tooling/${file}`;

    if (!profileInputs.has(relative)) copyFileSync(path.join(packageRoot, relative), path.join(pkg, relative));
  }

  for (const [relative, bytes] of profileInputs) {
    const target = path.join(pkg, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }

  for (const file of ['check-primitives.ts', 'forward-controller-values.ts', 'predicate-primitives.ts']) {
    const relative = `src/contracts/${file}`;
    mkdirSync(path.join(pkg, 'src/contracts'), { recursive: true });
    copyFileSync(path.join(packageRoot, relative), path.join(pkg, relative));
  }

  for (const file of ['pre-commit', 'pre-push'])
    copyFileSync(path.join(repositoryRoot, '.githooks', file), path.join(root, '.githooks', file));
  symlinkSync(
    path.join(packageRoot, 'node_modules'),
    path.join(pkg, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  writeFileSync(path.join(root, '.gitignore'), 'packages/agent/node_modules\n');
  writeFileSync(path.join(pkg, 'bunfig.toml'), '');
  const pin = readPin();
  writeFileSync(path.join(pkg, '.bun-version'), `${pin}\n`);
  writeFileSync(
    path.join(pkg, 'package.json'),
    JSON.stringify({
      type: 'module',
      packageManager: `bun@${pin}`,
      engines: { bun: pin },
      dependencies: packageMetadata.dependencies,
      devDependencies: packageMetadata.devDependencies,
      scripts: { 'quality:static:pinned': 'bun tooling/static-fixture.ts' },
    }),
  );
  // Fail the selected static producer after it starts, before profile test collection.
  writeFileSync(
    path.join(pkg, 'tooling/static-fixture.ts'),
    "import { appendFileSync } from 'node:fs'; appendFileSync('.tmp/static-started', 'started\\n'); process.exit(1);\n",
  );
}

function fixture(profileInputs?: ReadonlyMap<string, Buffer>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'vida hook Україна '));
  const pkg = path.join(root, 'packages/agent');
  mkdirSync(path.join(pkg, 'src'), { recursive: true });

  if (profileInputs) installPushInputs(root, pkg, profileInputs);

  for (const file of maintained)
    writeFileSync(
      path.join(root, file),
      file === '.gitattributes'
        ? '*.ts text eol=lf\n'
        : file.endsWith('.ts')
          ? 'export const initial = 1;\n'
          : 'Fixture root input\n',
    );
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, '-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '-qm', 'fixture baseline');

  return root;
}

function withFixture(check: (root: string) => void, profileInputs?: ReadonlyMap<string, Buffer>): void {
  const root = fixture(profileInputs);
  // Cleanup only follows all observations; failed or uncertain fixtures are retained.

  try {
    check(root);
  } catch (error) {
    console.warn(`Retained failed Git fixture: ${root}`);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
}

function linkOrCopy(source: string, alias: string): void {
  try {
    linkSync(source, alias);
  } catch {
    copyFileSync(source, alias);
  }
}

function push(root: string, input: string): SpawnSyncReturns<string> {
  const env = prependEnvironmentPath({ ...process.env }, path.dirname(process.execPath));
  // The selected runtime may have a platform-specific basename in this environment.
  // Exercise the checked-in shell entrypoint using an owned PATH alias to the same binary.
  const bin = path.join(root, 'runtime-bin');
  mkdirSync(bin, { recursive: true });
  const alias = path.join(bin, process.platform === 'win32' ? 'bun.exe' : 'bun');

  if (!existsSync(alias)) {
    // A hard link cannot cross drives; the fixture may sit on another volume than Bun.
    if (process.platform === 'win32') linkOrCopy(process.execPath, alias);
    else symlinkSync(process.execPath, alias, 'file');
  }

  const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/sh.exe' : 'sh';

  return execute(root, shell, ['.githooks/pre-push', 'origin', 'unused'], {
    input,
    env: prependEnvironmentPath(env, bin),
  });
}

test('root instruction, sidecar, YAML and attribute drift invalidate checked inputs', () =>
  withFixture((root) => {
    const before = stableInputs(root);

    for (const file of maintained.slice(0, 4)) {
      const original = readFileSync(path.join(root, file));
      writeFileSync(path.join(root, file), Buffer.concat([original, Buffer.from('Changed\n')]));
      expect(() => stableInputs(root)).toThrow('Checked inputs differ from the index; resolve staging first:\n' + file);
      writeFileSync(path.join(root, file), original);
    }

    expect(stableInputs(root)).toBe(before);
  }));

for (const flag of ['assume-unchanged', 'skip-worktree'])
  test(`checked inputs reject bytes hidden by ${flag}`, () =>
    withFixture((root) => {
      git(root, 'update-index', `--${flag}`, '--', ...maintained);
      const before = stableInputs(root);

      for (const file of maintained) {
        const original = readFileSync(path.join(root, file));
        writeFileSync(path.join(root, file), Buffer.concat([original, Buffer.from('Hidden change\n')]));
        expect(git(root, 'diff', '--name-only', '--', file)).toBe('');
        expect(() => stableInputs(root)).toThrow(/Staged bytes or mode changed/u);
        writeFileSync(path.join(root, file), original);
      }

      expect(stableInputs(root)).toBe(before);
    }));

test('checked input proof preserves captured bytes through Git text and ident conversion', () =>
  withFixture((root) => {
    git(root, 'config', 'core.autocrlf', 'true');
    git(root, 'config', 'core.safecrlf', 'false');
    const converted = 'packages/agent/src/line endings.ts';
    const expanded = 'packages/agent/src/ident.ts';
    writeFileSync(path.join(root, '.git/info/attributes'), `${expanded} ident\n`);
    writeFileSync(path.join(root, converted), 'export const converted = 1;\r\n');
    writeFileSync(path.join(root, expanded), "export const expanded = '$Id: working-copy $';\n");
    git(root, 'add', '--', converted, expanded);

    expect(git(root, 'show', `:${converted}`)).toBe('export const converted = 1;\n');
    expect(git(root, 'show', `:${expanded}`)).toBe("export const expanded = '$Id$';\n");

    const files = git(root, 'ls-files', '-z')
      .split('\0')
      .filter((file) => file && file !== '.gitignore')
      .sort();

    expect(stableInputs(root)).toBe(
      JSON.stringify([
        git(root, 'rev-parse', 'HEAD'),
        git(root, 'ls-files', '--stage', '-z'),
        files.map((file) => [file, readFileSync(path.join(root, file)).toString('base64')]),
      ]),
    );
  }));

test('staged verification uses Git filters and preserves captured mode and unrelated index entries', () =>
  withFixture((root) => {
    const file = 'packages/agent/src/initial.ts';
    const index = git(root, 'ls-files', '--stage', '-z');
    const bytes = Buffer.from('export const initial = 2;\r\n');
    writeFileSync(path.join(root, file), bytes);
    const hash = execute(root, 'git', ['hash-object', `--path=${file}`, '--stdin'], { input: bytes });
    expect(hash.status).toBe(0);
    const objects: Array<[string, string]> = [[file, hash.stdout.trim()]];
    git(root, 'add', '--', file);
    verifyStagedObjects(root, objects, index);
    writeFileSync(path.join(root, 'unrelated.txt'), 'concurrent index change\n');
    git(root, 'add', '--', 'unrelated.txt');
    expect(() => verifyStagedObjects(root, objects, index)).toThrow(/Staged bytes or mode changed/u);
    git(root, 'rm', '--cached', '--', 'unrelated.txt');
    verifyStagedObjects(root, objects, index);
    git(root, 'update-index', '--chmod=+x', '--', file);
    expect(() => verifyStagedObjects(root, objects, index)).toThrow(/Staged bytes or mode changed/u);
    git(root, 'update-index', '--chmod=-x', '--', file);
    writeFileSync(path.join(root, file), 'export const initial = 3;\n');
    git(root, 'add', '--', file);
    expect(() => verifyStagedObjects(root, objects, index)).toThrow(/Staged bytes or mode changed/u);
  }));

test('checked-in pre-push accepts deletion and rejects alternate OID before collection', () =>
  withFixture((root) => {
    const head = git(root, 'rev-parse', 'HEAD').trim();
    const index = readFileSync(path.join(root, '.git/index'));
    const deletion = push(root, `delete ${'0'.repeat(40)} remote ${head}\n`);
    expect(deletion.status).toBe(0);

    for (const remote of [head, '0'.repeat(40)]) {
      const alternate = push(root, `local ${'a'.repeat(40)} remote ${remote}\n`);
      expect(alternate.status).toBe(1);
      expect(alternate.stderr).toMatch(/current HEAD/u);
    }

    expect(existsSync(path.join(root, 'packages/agent/.tmp/static-started'))).toBe(false);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(index);
  }, new Map()));

test('pre-push retains another run lock and does not collect', () =>
  withFixture((root) => {
    const lock = path.join(root, '.git/vida-quality-run.lock');
    mkdirSync(lock);
    const head = git(root, 'rev-parse', 'HEAD').trim();
    const result = push(root, `local ${head} remote ${'0'.repeat(40)}\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/EEXIST/u);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(path.join(root, 'packages/agent/.tmp/static-started'))).toBe(false);
  }, new Map()));

test('a failed static profile denies push, releases its lock and preserves existing quality reports', async () => {
  const entrypoint = 'tooling/windows-push-profile.ts';
  const profileInputs = new Map([[entrypoint, readFileSync(path.join(packageRoot, entrypoint))]]);
  await captureRuntimeInputClosure(packageRoot, [entrypoint], [], [], profileInputs);

  for (const file of releaseSourceProfileFiles('linux-x64'))
    profileInputs.set(file, Buffer.from("throw new Error('Report test must not start');\n"));
  withFixture((root) => {
    const pkg = path.join(root, 'packages/agent');
    mkdirSync(path.join(pkg, 'coverage/bun-unified'), { recursive: true });
    const report = path.join(pkg, 'coverage/bun-unified/crap-budget-report.json');
    const priorReport = '{"stale":true}';
    writeFileSync(report, priorReport);
    const index = readFileSync(path.join(root, '.git/index'));
    const head = git(root, 'rev-parse', 'HEAD').trim();
    const result = push(root, `local ${head} remote ${'0'.repeat(40)}\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/static failed or lacks complete owned-process completion evidence/u);
    expect(readFileSync(path.join(pkg, '.tmp/static-started'), 'utf8')).toBe('started\n');
    expect(readFileSync(report, 'utf8')).toBe(priorReport);
    expect(existsSync(path.join(root, '.git/vida-quality-run.lock'))).toBe(false);
    expect(existsSync(path.join(root, '.git/vida-quality-allowance'))).toBe(false);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(index);
  }, profileInputs);
});
