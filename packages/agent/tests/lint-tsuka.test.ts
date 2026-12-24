import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createPrecommitFixture as fixture,
  fixtureGit as git,
  checkPrecommitFixture as check,
} from './helpers/precommit-repository-fixture.js';
import { runTsukaStagedGates, type TsukaGateOptions } from '../tooling/lint-tsuka.js';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

const packageName = '@pfaulabs/tsuka';

/** The slop profile flags a wrapper that only forwards its single argument; the stage tree needs one deterministic finding. */
const passThroughSource = [
  'function base(x: string): string {',
  '  return x;',
  '}',
  '',
  'export function forward(value: string): string {',
  '  return base(value);',
  '}',
  '',
].join('\n');

function pinnedTsukaVersion(): string {
  const packageRoot = path.resolve(import.meta.dirname, '..');
  const parsed: unknown = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

  if (!isRecord(parsed) || !isRecord(parsed.devDependencies)) throw new Error('fixture manifest shape is invalid');

  const pin = parsed.devDependencies[packageName];

  if (!isStringValue(pin)) throw new Error('fixture manifest does not pin tsuka');

  return pin;
}

function microPackage() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vida-tsuka-gate-')));
  const packageRoot = path.join(root, 'packages/agent');
  mkdirSync(path.join(packageRoot, 'src'), { recursive: true });

  return { root, packageRoot };
}

function installedFixtureCli(root: string, version: string, cliSource: string): void {
  const installed = path.join(root, 'packages/agent/node_modules', packageName);
  mkdirSync(path.join(installed, 'bin'), { recursive: true });
  writeFileSync(
    path.join(installed, 'package.json'),
    JSON.stringify({ name: packageName, version, bin: { tsuka: 'bin/tsuka.js' } }),
  );
  writeFileSync(path.join(installed, 'bin/tsuka.js'), cliSource);
}

function gate(options: {
  root: string;
  packageRoot: string;
  manifest: TsukaGateOptions['manifest'];
  env?: NodeJS.ProcessEnv;
}) {
  return runTsukaStagedGates({
    repositoryRoot: options.root,
    packageRoot: options.packageRoot,
    bunExecutable: process.execPath,
    env: options.env ?? { ...process.env },
    manifest: options.manifest,
  });
}

async function caughtMessage(operation: () => Promise<void>): Promise<string> {
  try {
    await operation();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);

    return error instanceof Error ? error.message : String(error);
  }

  throw new Error('Expected the staged tsuka gate to reject.');
}

test('skips every profile while the staged manifest leaves tsuka unpinned', async () => {
  const { root, packageRoot } = microPackage();
  installedFixtureCli(root, '0.5.1', 'throw new Error("an unpinned stage must not launch a CLI");\n');

  try {
    await gate({ root, packageRoot, manifest: {} });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fails closed when the installed tsuka does not match the staged pin', async () => {
  const { root, packageRoot } = microPackage();
  installedFixtureCli(root, '0.5.1', 'throw new Error("a stale pin must not launch a CLI");\n');

  try {
    expect(
      await caughtMessage(() => gate({ root, packageRoot, manifest: { devDependencies: { [packageName]: '9.9.9' } } })),
    ).toMatch(/Installed @pfaulabs\/tsuka does not match staged version 9\.9\.9\./u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fails the stage when the shared baseline file is missing', async () => {
  const { root, packageRoot } = microPackage();
  writeFileSync(path.join(packageRoot, 'src/index.ts'), passThroughSource);

  try {
    expect(
      await caughtMessage(() =>
        gate({
          root: path.resolve(import.meta.dirname, '../../..'),
          packageRoot,
          manifest: { devDependencies: { [packageName]: pinnedTsukaVersion() } },
        }),
      ),
    ).toMatch(/tsuka slop profile failed: tsuka: cannot read [^\n]*tsuka-baseline\.json/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('reports each new finding with its rule, location and fingerprint', async () => {
  const { root, packageRoot } = microPackage();
  writeFileSync(path.join(packageRoot, 'src/index.ts'), passThroughSource);
  writeFileSync(path.join(packageRoot, 'tsuka-baseline.json'), '{"version":1,"findings":[]}\n');

  try {
    const message = await caughtMessage(() =>
      gate({
        root: path.resolve(import.meta.dirname, '../../..'),
        packageRoot,
        manifest: { devDependencies: { [packageName]: pinnedTsukaVersion() } },
      }),
    );

    expect(message).toMatch(/Staged tsuka gate failed \(1 new finding in profile slop\)/u);
    expect(message).toMatch(/pass-through src\/index\.ts:\d+:\d+: .+ \(fingerprint [0-9a-f]+\)/u);
    expect(message).toMatch(/After triage, refresh tsuka-baseline\.json/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('passes once every profile exits cleanly against the baseline', async () => {
  const { root, packageRoot } = microPackage();
  const log = path.join(root, 'tsuka-profiles.log');
  writeFileSync(path.join(packageRoot, 'src/index.ts'), 'export const value = 1;\n');
  installedFixtureCli(
    root,
    '0.5.1',
    [
      'import { appendFileSync } from "node:fs";',
      '',
      'appendFileSync(process.env.VIDA_TSUKA_FIXTURE_LOG, process.argv.slice(2).join(" ") + "\\n");',
      '',
    ].join('\n'),
  );

  try {
    await gate({
      root,
      packageRoot,
      manifest: { devDependencies: { [packageName]: '0.5.1' } },
      env: { ...process.env, VIDA_TSUKA_FIXTURE_LOG: log },
    });
    const lines = readFileSync(log, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    // Profiles run at once, so only the set is stable; report order belongs to the stage runner.
    expect(
      lines.map((line) => line.split(' ')[3]).sort((left, right) => String(left).localeCompare(String(right))),
    ).toEqual(['all', 'architecture', 'experimental', 'slop']);
    expect(lines.every((line) => line.endsWith(path.join(packageRoot, 'tsuka-baseline.json')))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runs the four profiles across a pinned staged fixture', async () => {
  const root = fixture(undefined, {}, pinnedTsukaVersion());
  const baseline = path.join(root, 'packages/agent/tsuka-baseline.json');
  writeFileSync(baseline, '{"version":1,"findings":[]}\n');
  git(root, ['add', '--', 'packages/agent/tsuka-baseline.json']);

  try {
    let guarded = false;
    await check(root, () => {
      guarded = true;
    });
    expect(guarded).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
