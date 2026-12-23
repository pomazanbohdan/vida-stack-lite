import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runPreCommit } from '../../tooling/knip-precommit.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

const packageRoot = path.resolve(import.meta.dirname, '../..');
const repositoryRoot = path.resolve(packageRoot, '../..');
const tools = ['@aranlucas/oxlint-plugin-anti-slop', 'knip', 'oxlint', 'oxlint-tsgolint', 'typescript'] as const;

interface FixtureManifest {
  readonly dependencies: Record<string, string>;
  readonly devDependencies: Record<string, string>;
  readonly engines: Record<string, string>;
  readonly packageManager: string;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    isObjectValue(value) &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => isStringValue(entry))
  );
}

function isFixtureManifest(value: unknown): value is FixtureManifest {
  return (
    isObjectValue(value) &&
    value !== null &&
    !Array.isArray(value) &&
    'dependencies' in value &&
    isStringRecord(value.dependencies) &&
    'devDependencies' in value &&
    isStringRecord(value.devDependencies) &&
    'engines' in value &&
    isStringRecord(value.engines) &&
    'packageManager' in value &&
    isStringValue(value.packageManager)
  );
}

export function fixtureGit(root: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd: root, encoding: 'utf8' });

  if (result.status !== 0 || result.error || result.signal) throw new Error(`fixture Git failed: ${result.stderr}`);

  return result.stdout;
}

export function formatPrecommitFixture(root: string, files: readonly string[]): void {
  const pkg = path.join(root, 'packages/agent');

  const result = spawnSync(process.execPath, [
    'fmt',
    '--no-script',
    '--config',
    path.join(pkg, '.oxfmtrc.json'),
    ...files.map((file) => path.join(pkg, file)),
  ]);

  if (result.status !== 0 || result.error || result.signal) throw new Error('Cannot format fixture configuration');
}

export function createPrecommitFixture(
  entries: readonly string[] = ['src/index.ts'],
  nativeCommandScripts: Partial<Record<'fmt' | 'check', string>> = {},
  tsukaVersion?: string,
): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vida-knip-gate-')));

  const manifestParsed: unknown = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

  if (!isFixtureManifest(manifestParsed)) throw new Error('fixture package manifest shape is invalid');
  const manifest = manifestParsed;

  const devDependencies = Object.fromEntries(tools.map((name) => [name, manifest.devDependencies[name]]));

  if (tsukaVersion !== undefined) devDependencies['@pfaulabs/tsuka'] = tsukaVersion;
  const dependencies = { '@babel/parser': manifest.dependencies['@babel/parser'] };
  const pkg = path.join(root, 'packages/agent');

  for (const directory of ['bin', 'src', 'tests', 'tooling']) {
    mkdirSync(path.join(pkg, directory), { recursive: true });
    writeFileSync(path.join(pkg, directory, '.keep'), '');
  }

  mkdirSync(path.join(root, 'tooling/agent'), { recursive: true });
  writeFileSync(path.join(root, 'tooling/agent/.keep'), '');

  for (const file of [
    'sgconfig.yml',
    '.codex/cloud-tooling.lock.json',
    '.agents/ast-grep/rules/no-external-node.yml',
  ]) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(repositoryRoot, file), target);
  }

  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, workspaces: ['packages/agent'] }));
  writeFileSync(
    path.join(pkg, 'package.json'),
    JSON.stringify({
      name: 'gate-fixture',
      private: true,
      type: 'module',
      devDependencies,
      dependencies,
      engines: manifest.engines,
      packageManager: manifest.packageManager,
      scripts: {
        knip: 'knip',
        format: 'bun fmt --no-script',
        lint: 'oxlint',
        typed: 'tsgolint',
        typecheck: 'bun check',
        ...nativeCommandScripts,
      },
    }),
  );
  writeFileSync(path.join(pkg, '.bun-version'), readFileSync(path.join(packageRoot, '.bun-version')));
  const lockParsed: unknown = Bun.JSONC.parse(readFileSync(path.join(packageRoot, 'bun.lock'), 'utf8'));

  if (!isRecord(lockParsed)) throw new Error('fixture lockfile shape is invalid');
  const lock = lockParsed;
  writeFileSync(
    path.join(pkg, 'bun.lock'),
    JSON.stringify({ ...lock, workspaces: { '': { devDependencies, dependencies } } }),
  );
  writeFileSync(
    path.join(pkg, 'src/index.ts'),
    "import { parse } from '@babel/parser';\nexport const value = parse('true');\n",
  );
  writeFileSync(
    path.join(pkg, 'tests/value.test.ts'),
    "import { test, expect } from 'bun:test';\nimport { value } from '../src/index.js';\n\ntest('parsed file',()=>expect(value.type).toBe('File'));\n",
  );
  writeFileSync(path.join(pkg, '.oxfmtrc.json'), '{}\n');
  writeFileSync(
    path.join(pkg, 'oxlint.config.json'),
    JSON.stringify({ jsPlugins: ['@aranlucas/oxlint-plugin-anti-slop'] }) + '\n',
  );
  writeFileSync(path.join(pkg, 'oxlint.anti-slop.config.json'), '{"extends":["./oxlint.config.json"]}\n');

  const config = {
    compilerOptions: { strict: true, target: 'ES2024', module: 'NodeNext', types: ['bun'] },
    include: ['src/**/*.ts', 'tests/**/*.ts'],
  };

  writeFileSync(path.join(pkg, 'tsconfig.json'), JSON.stringify(config));
  writeFileSync(path.join(pkg, 'tsconfig.checked-js.json'), JSON.stringify(config));
  // The pinned tsuka CLI is resolved by the staged gate, not by an import; mirror the repository's knip exemption.
  const tsukaIgnore = tsukaVersion === undefined ? '' : "      ignoreDependencies: ['@pfaulabs/tsuka'],\n";

  writeFileSync(
    path.join(pkg, 'knip.config.ts'),
    `export default {
  workspaces: {
    '.': { entry: [], project: [] },
    'packages/agent': {
      oxlint: { config: ['oxlint.config.json', 'oxlint.anti-slop.config.json'] },
${tsukaIgnore}      entry: ${JSON.stringify(entries)},
      project: ['src/**/*.ts'],
    },
  },
};
`,
  );
  fixtureGit(root, ['init', '-q']);
  fixtureGit(root, ['add', '.']);
  // Installed tools are an external input; the staged tree contains only source/config.
  mkdirSync(path.join(pkg, 'node_modules'), { recursive: true });
  formatPrecommitFixture(root, ['knip.config.ts', 'src/index.ts', 'tests/value.test.ts']);
  fixtureGit(root, [
    'add',
    '--',
    'packages/agent/knip.config.ts',
    'packages/agent/src/index.ts',
    'packages/agent/tests/value.test.ts',
  ]);
  // Without a baseline every suite reads as newly added to the staged task gate.
  fixtureGit(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base']);

  return root;
}

export async function checkPrecommitFixture(
  root: string,
  guard: () => void,
  installedNodeModules = path.join(packageRoot, 'node_modules'),
): Promise<void> {
  // The production snapshot mounts the fixture's installed dependency directory.
  const { symlinkSync } = await import('node:fs');
  rmSync(path.join(root, 'packages/agent/node_modules'), { recursive: true });
  symlinkSync(installedNodeModules, path.join(root, 'packages/agent/node_modules'), 'junction');
  await runPreCommit({ repositoryRoot: root, bunExecutable: process.execPath, rejectFocusedTests: guard });
}
