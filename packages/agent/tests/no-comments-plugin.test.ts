import { expect, test, afterEach } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const packageRoot = path.resolve(import.meta.dirname, '..');
const requireFromPackage = createRequire(path.join(packageRoot, 'package.json'));
const oxlintCli = path.join(path.dirname(requireFromPackage.resolve('oxlint/package.json')), 'bin/oxlint');
const pluginSource = path.join(packageRoot, 'tooling/lint-plugins/no-comments.ts');
const productionConfig = path.join(packageRoot, 'oxlint.config.json');
const createdWorkspaces: string[] = [];

interface WorkspaceLayout {
  readonly workspace: string;
  readonly other: string;
  readonly fixture: string;
}

interface OxlintRun {
  readonly status: number | null;
  readonly output: string;
}

function createWorkspace(): WorkspaceLayout {
  const base = mkdtempSync(path.join(tmpdir(), 'vida-no-comments-'));
  createdWorkspaces.push(base);

  const workspace = path.join(base, 'ws');
  const other = path.join(base, 'other');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(other, { recursive: true });
  copyFileSync(pluginSource, path.join(workspace, 'plugin.ts'));
  writeFileSync(
    path.join(workspace, '.oxlintrc.json'),
    JSON.stringify({
      jsPlugins: [{ name: 'repo', specifier: './plugin.ts' }],
      rules: { 'repo/no-comments': 'error' },
    }),
  );
  writeFileSync(
    path.join(workspace, 'fixture.ts'),
    [
      '#!/usr/bin/env bun',
      '// line comment',
      '/* block comment */',
      '/** JSDoc comment */',
      'const value = 1; // inline trailing comment',
      'const disabled = 2;',
      '// oxlint-disable repo/no-comments',
      'const stringText = "contains // and /* text";',
      'const templateText = `template with // and /* text`;',
      'const regexText = /\\/\\/ and \\/\\* text/;',
      'export { value, disabled, stringText, templateText, regexText };',
    ].join('\n'),
  );

  return { workspace, other, fixture: path.join(workspace, 'fixture.ts') };
}

function runOxlint(
  cwd: string,
  config: string,
  target: string[],
  typeAware: boolean,
  tsgolintExecutable?: string,
): OxlintRun {
  const args = [oxlintCli, '--format', 'unix', '--config', config];

  if (typeAware) args.push('--type-aware');

  args.push(...target);

  const env = tsgolintExecutable ? { ...process.env, OXLINT_TSGOLINT_PATH: tsgolintExecutable } : process.env;

  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });

  if (result.error) throw result.error;
  expect(result.signal).toBeNull();

  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function commentErrorLines(run: OxlintRun): string[] {
  return run.output.split('\n').filter((line) => line.includes('repo(no-comments)'));
}

function expectComments(run: OxlintRun) {
  expect(run.status).toBe(1);
  expect(commentErrorLines(run)).toHaveLength(5);
  expect(run.output).toContain('Comments are forbidden');
}

function resolveTsgolintExecutable(): string {
  const wrapperMetadata = requireFromPackage.resolve('oxlint-tsgolint/package.json');
  const target = `${process.platform}-${process.arch}`;
  const nativeMetadata = createRequire(wrapperMetadata).resolve(`@oxlint-tsgolint/${target}/package.json`);
  const executable = path.join(path.dirname(nativeMetadata), `tsgolint${process.platform === 'win32' ? '.exe' : ''}`);

  if (!existsSync(executable)) throw new Error(`tsgolint native executable is missing for ${target}`);

  return executable;
}

afterEach(() => {
  for (const workspace of createdWorkspaces.splice(0)) rmSync(workspace, { recursive: true, force: true });
});

test('repo/no-comments reports line, block, JSDoc, inline and oxlint-disable directive comments and not string, template or regex literals containing comment text', () => {
  const layout = createWorkspace();
  const run = runOxlint(layout.workspace, path.join(layout.workspace, '.oxlintrc.json'), [layout.fixture], false);
  expectComments(run);
  const locations = commentErrorLines(run).map((line) => /fixture\.ts:(\d+:\d+)/u.exec(line)?.[1]);

  for (const location of ['2:1', '3:1', '4:1', '5:18', '7:1']) expect(locations).toContain(location);
});

test('repo/no-comments accepts a shebang line as a functional launcher directive', () => {
  const layout = createWorkspace();
  writeFileSync(layout.fixture, '#!/usr/bin/env bun\nexport const value = 1;\n');
  const run = runOxlint(layout.workspace, path.join(layout.workspace, '.oxlintrc.json'), [layout.fixture], false);
  expect(run.status).toBe(0);
  expect(commentErrorLines(run)).toEqual([]);
});

test('jsPlugins specifiers resolve relative to the config file, not the current working directory', () => {
  const layout = createWorkspace();
  const run = runOxlint(layout.other, path.join(layout.workspace, '.oxlintrc.json'), [layout.fixture], false);
  expectComments(run);
});

test('repo/no-comments is enforced in oxlint --type-aware mode with the tsgolint native executable', () => {
  const layout = createWorkspace();
  const tsgolintExecutable = resolveTsgolintExecutable();
  const config = path.join(layout.workspace, '.oxlintrc.json');
  const run = runOxlint(layout.workspace, config, [layout.fixture], true, tsgolintExecutable);
  expectComments(run);
});

test('production oxlint.config.json registers the repo plugin and keeps repo/no-comments disabled until the cleanup waves land', () => {
  const tsgolintExecutable = resolveTsgolintExecutable();
  const run = runOxlint(packageRoot, productionConfig, ['tooling/source-instrumentation.ts'], true, tsgolintExecutable);
  expect(run.status).toBe(0);
  expect(commentErrorLines(run)).toEqual([]);
  expect(run.output).not.toMatch(/jsPlugins|Cannot resolve|Failed to find|plugin/i);
});
