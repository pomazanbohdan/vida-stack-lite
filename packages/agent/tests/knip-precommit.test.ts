import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createPrecommitFixture as fixture,
  fixtureGit as git,
  checkPrecommitFixture as check,
  formatPrecommitFixture,
} from './helpers/precommit-repository-fixture.js';
import { rejectionReason } from './helpers/expect-rejection.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

function parseManifestWithDevDependencies(
  text: string,
): { devDependencies: Record<string, string> } & Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);

  if (!isRecord(parsed) || !isRecord(parsed.devDependencies)) throw new Error('fixture manifest shape is invalid');

  const devDependencies: Record<string, string> = {};

  for (const [name, version] of Object.entries(parsed.devDependencies)) {
    if (!isStringValue(version)) throw new Error('fixture manifest devDependency version is invalid');
    devDependencies[name] = version;
  }

  return { ...parsed, devDependencies };
}

function parseLockfilePackages(text: string): { packages: Record<string, unknown[]> } & Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);

  if (!isRecord(parsed) || !isRecord(parsed.packages)) throw new Error('fixture lockfile shape is invalid');

  const packages: Record<string, unknown[]> = {};

  for (const [name, entry] of Object.entries(parsed.packages)) {
    if (!Array.isArray(entry)) throw new Error('fixture lockfile package entry is invalid');
    packages[name] = entry;
  }

  return { ...parsed, packages };
}

test('accepts the locked native lint helper nested under its wrapper without a flat native package', async () => {
  const root = fixture();
  const dependencies = mkdtempSync(path.join(tmpdir(), 'vida-isolated-lint-dependencies-'));
  let passed = false;

  try {
    const installed = path.resolve(import.meta.dirname, '../node_modules');

    for (const entry of readdirSync(installed)) {
      if (entry === 'oxlint-tsgolint' || entry === '@oxlint-tsgolint') continue;
      symlinkSync(path.join(installed, entry), path.join(dependencies, entry), 'junction');
    }

    const requireFromPackage = createRequire(path.resolve(import.meta.dirname, '../package.json'));
    const wrapperMetadata = requireFromPackage.resolve('oxlint-tsgolint/package.json');
    const requireFromWrapper = createRequire(wrapperMetadata);
    const target = `${process.platform}-${process.arch}`;
    const nativeMetadata = requireFromWrapper.resolve(`@oxlint-tsgolint/${target}/package.json`);
    const wrapper = path.join(dependencies, 'oxlint-tsgolint');
    const scope = path.join(wrapper, 'node_modules/@oxlint-tsgolint');
    mkdirSync(scope, { recursive: true });
    writeFileSync(path.join(wrapper, 'package.json'), readFileSync(wrapperMetadata));
    symlinkSync(path.dirname(nativeMetadata), path.join(scope, target), 'junction');
    const index = readFileSync(path.join(root, '.git/index'));
    let guarded = false;
    await check(
      root,
      () => {
        guarded = true;
      },
      dependencies,
    );
    expect(guarded).toBe(true);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(index);
    passed = true;
  } finally {
    if (passed) {
      rmSync(root, { recursive: true, force: true });
      rmSync(dependencies, { recursive: true, force: true });
    } else {
      console.warn(`Retained isolated dependency regression roots: ${root}; ${dependencies}`);
    }
  }
});

test('native tools bypass shadow scripts and ignore broken unstaged source', async () => {
  const root = fixture(undefined, {
    fmt: 'bun -e "throw new Error(\'shadow formatter must not run\')"',
    check: 'bun -e "throw new Error(\'shadow checker must not run\')"',
  });

  let completed = false;

  try {
    const index = readFileSync(path.join(root, '.git/index'));
    const file = path.join(root, 'packages/agent/src/index.ts');
    const unstaged = 'this is deliberately invalid TypeScript';
    writeFileSync(file, unstaged);
    let guarded = false;
    await check(root, () => {
      guarded = true;
    });
    expect(guarded).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(unstaged);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(index);
    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else console.warn(`Retained native command shadow fixture: ${root}`);
  }
});

test.skipIf(process.platform === 'win32')(
  'runs all staged gates with Bun, Git and ast-grep available when Node is absent from PATH',
  async () => {
    const root = fixture();
    const commandDirectory = mkdtempSync(path.join(tmpdir(), 'vida-bun-only-path-'));
    const originalPath = process.env.PATH;

    try {
      const git = Bun.which('git');

      if (git === null) throw new Error('git is required by the staged fixture');
      const astGrep = Bun.which('ast-grep');

      if (astGrep === null) throw new Error('ast-grep is required by the staged fixture');
      symlinkSync(git, path.join(commandDirectory, 'git'));
      symlinkSync(astGrep, path.join(commandDirectory, 'ast-grep'));
      process.env.PATH = commandDirectory;
      let guarded = false;
      await check(root, () => {
        guarded = true;
      });
      expect(guarded).toBe(true);
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      rmSync(commandDirectory, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('blocks staged Knip findings and missing pins before later gates, without changing the index', async () => {
  const root = fixture();

  try {
    const file = path.join(root, 'packages/agent/src/orphan.ts');
    writeFileSync(file, 'export const orphan = true;\n');
    git(root, ['add', '--', 'packages/agent/src/orphan.ts']);
    const index = readFileSync(path.join(root, '.git/index'));
    let guarded = false;
    await rejects(
      check(root, () => {
        guarded = true;
      }),
      /knip-bun\.js failed: 1$/u,
    );
    expect(guarded).toBe(false);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(index);
    git(root, ['rm', '--cached', '--', 'packages/agent/src/orphan.ts']);
    const manifestFile = path.join(root, 'packages/agent/package.json');
    const manifest = parseManifestWithDevDependencies(readFileSync(manifestFile, 'utf8'));
    delete manifest.devDependencies.knip;
    writeFileSync(manifestFile, JSON.stringify(manifest));
    git(root, ['add', '--', 'packages/agent/package.json']);
    const missingPinIndex = readFileSync(path.join(root, '.git/index'));
    await rejects(
      check(root, () => {
        guarded = true;
      }),
      /does not pin knip/u,
    );
    expect(guarded).toBe(false);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(missingPinIndex);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('identifies a missing package-local parser before running staged checks', async () => {
  const root = fixture();
  const dependencies = mkdtempSync(path.join(tmpdir(), 'vida-missing-parser-'));

  try {
    const index = readFileSync(path.join(root, '.git/index'));
    let guarded = false;

    const failure = await rejectionReason(
      check(
        root,
        () => {
          guarded = true;
        },
        dependencies,
      ),
    );

    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw failure;
    expect(failure.message).toMatch(/@babel\/parser@.+packages\/agent\/node_modules.+packages\/agent\/bun\.lock/u);
    expect(failure.cause).toHaveProperty('code', 'ENOENT');
    expect(guarded).toBe(false);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(index);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dependencies, { recursive: true, force: true });
  }
});

test('parser pin mismatch and unbound native lint helper both stop before the guard', async () => {
  const root = fixture();

  try {
    const file = path.join(root, 'packages/agent/bun.lock');
    const original = readFileSync(file, 'utf8');

    const rejectLock = async (lock: ReturnType<typeof parseLockfilePackages>, reason: RegExp) => {
      writeFileSync(file, JSON.stringify(lock));
      git(root, ['add', '--', 'packages/agent/bun.lock']);
      const index = readFileSync(path.join(root, '.git/index'));
      let guarded = false;
      await rejects(
        check(root, () => {
          guarded = true;
        }),
        reason,
      );
      expect(guarded).toBe(false);
      expect(readFileSync(path.join(root, '.git/index'))).toEqual(index);
    };

    const parser = parseLockfilePackages(original);
    parser.packages['@babel/parser'] = ['@babel/parser@0.0.0'];
    await rejectLock(parser, /lock does not agree with the @babel\/parser manifest pin/u);

    const native = parseLockfilePackages(original);
    const wrapper = native.packages['oxlint-tsgolint'];

    if (!wrapper) throw new Error('fixture lint wrapper is missing');
    wrapper[2] = { optionalDependencies: {} };
    await rejectLock(native, /lock does not bind oxlint-tsgolint/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('TypeScript helper checks follow the index in both directions of partial staging', async () => {
  const root = fixture(['src/index.ts', 'tests/helpers/compiler-input.ts']);

  try {
    const helper = 'packages/agent/tests/helpers/compiler-input.ts';
    const helperPath = path.join(root, helper);
    mkdirSync(path.dirname(helperPath), { recursive: true });
    writeFileSync(helperPath, "const count: number = 'not a number';\nexport { count };\n");
    formatPrecommitFixture(root, ['tests/helpers/compiler-input.ts']);
    git(root, ['add', '--', helper]);

    const stagedIndex = readFileSync(path.join(root, '.git/index'));
    const validUnstaged = 'export const count = 1;\n';
    writeFileSync(helperPath, validUnstaged);

    let guarded = false;
    await rejects(
      check(root, () => {
        guarded = true;
      }),
      /check failed/u,
    );

    expect(guarded).toBe(true);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(stagedIndex);
    expect(readFileSync(helperPath, 'utf8')).toBe(validUnstaged);

    git(root, ['add', '--', helper]);
    const validIndex = readFileSync(path.join(root, '.git/index'));
    const invalidUnstaged = "export const count: number = 'unstaged error';\n";
    writeFileSync(helperPath, invalidUnstaged);
    guarded = false;
    await check(root, () => {
      guarded = true;
    });
    expect(guarded).toBe(true);
    expect(readFileSync(path.join(root, '.git/index'))).toEqual(validIndex);
    expect(readFileSync(helperPath, 'utf8')).toBe(invalidUnstaged);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
