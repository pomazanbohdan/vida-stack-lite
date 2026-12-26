import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  assertTrustedQualityExecutionImage,
  loadQualityExecutionImageInputs,
  prepareQualityExecutionImage,
  qualitySourceStatusAdmitted,
  readQualityExecutionImageDescriptor,
  readQualityExecutionImageInputs,
  verifyQualityExecutionImage,
} from '../tooling/quality-execution-image.ts';
import { trustedStageImageStore } from '../tooling/contour-stage.ts';
import { coverageToolInputs } from '../tooling/bun-coverage-evidence.ts';
import { materializeQualityRuntimeRoot } from '../tooling/quality-runtime-root.ts';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { checkQualityReadFailure, qualityReadFaults } from './helpers/quality-read-fault.ts';

const originalManifest = process.env.VIDA_QUALITY_IMAGE_MANIFEST;
const originalDigest = process.env.VIDA_QUALITY_IMAGE_SHA256;
const fixtureRoots: string[] = [];

function nativeGit(root: string, args: string[]): void {
  const child = spawnSync(
    'git',
    ['-C', root, '-c', 'user.name=Quality image test', '-c', 'user.email=quality-image@example.invalid', ...args],
    { encoding: 'utf8' },
  );

  if (child.error || child.status !== 0)
    throw new Error(`Git fixture command failed: ${child.stderr || child.error?.message}`);
}

function commitAll(root: string, message: string): void {
  nativeGit(root, ['add', '-A']);
  nativeGit(root, ['commit', '-m', message]);
}

async function fixture(): Promise<{ root: string; packageRoot: string; sourcePackageRoot: string; storeRoot: string }> {
  const base = await mkdtemp(path.join(os.tmpdir(), 'quality-execution-image-'));
  fixtureRoots.push(base);
  const root = path.join(base, 'source');
  const packageRoot = path.join(root, 'packages', 'agent');
  const storeRoot = path.join(base, 'images');

  const write = async (relative: string, contents = 'fixture\n'): Promise<void> => {
    const file = path.join(packageRoot, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
  };

  await mkdir(path.join(packageRoot, 'node_modules'), { recursive: true });
  await write('package.json', JSON.stringify({ files: ['src/**', 'bin/**'], scripts: {} }));
  await write('.bun-version', `${Bun.version}\n`);
  await write('bun.lock', '{}\n');

  for (const source of [
    'src/host-state.ts',
    'src/lifecycle/lifecycle-state.ts',
    'src/orchestration/persistent-session-handoff.ts',
    'src/orchestration/session-handoff.ts',
    'src/runtime-kernel.ts',
  ])
    await write(source, 'export const fixture = true;\n');
  await write('tests/fixture.test.mjs', "test('fixture input', () => {});\n");

  const configInputs = [
    'tsconfig.json',
    'tsconfig.checked-js.json',
    'bin/tsconfig.json',
    'tooling/quality-current.ts',
    'tooling/ts-only-source-gate.ts',
    'bin/bun.ts',
  ];

  const provided = new Set(['package.json', '.bun-version', 'bun.lock', ...configInputs]);

  for (const file of coverageToolInputs) if (!provided.has(file)) await write(file);

  for (const file of configInputs) await write(file, file.endsWith('.json') ? '{}' : 'export const fixture = true;\n');
  await write('schemas/fixture.schema.json', '{}\n');
  await write('templates/fixture.template.yaml', 'fixture: true\n');
  await write('instructions/fixture.md');

  for (const file of [
    'agent-runtime.config.v1.yaml',
    'AGENTS.md',
    'AGENT.sidecar.md',
    'docs/agent-instructions/documentation-policy.v1.json',
  ]) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `captured ${file}\n`);
  }

  await mkdir(path.join(root, 'tests/agent'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}\n');
  await mkdir(path.join(root, '.agent/work/core-runtime-reactivation'), { recursive: true });
  await writeFile(path.join(root, '.agent/work/core-runtime-reactivation/CONTOUR-STATUS.json'), '{}\n');
  await writeFile(path.join(root, 'tests/agent/compiler-only.ts'), 'export const compilerOnly = true;\n');
  nativeGit(root, ['init', '--quiet']);
  commitAll(root, 'fixture base');

  return { root, packageRoot, sourcePackageRoot: packageRoot, storeRoot };
}

const selection = {
  mode: 'focused-diagnostic' as const,
  contour: 'image-fixture',
  sources: ['src/host-state.ts'],
  tests: ['tests/fixture.test.mjs'],
};

function prepare(
  source: Awaited<ReturnType<typeof fixture>>,
  options: { storeRoot?: string; dependencyMode?: 'linked' } = {},
) {
  return prepareQualityExecutionImage({ ...source, selection, additionalToolInputs: [], ...options });
}

afterEach(async () => {
  if (originalManifest === undefined) delete process.env.VIDA_QUALITY_IMAGE_MANIFEST;
  else process.env.VIDA_QUALITY_IMAGE_MANIFEST = originalManifest;

  if (originalDigest === undefined) delete process.env.VIDA_QUALITY_IMAGE_SHA256;
  else process.env.VIDA_QUALITY_IMAGE_SHA256 = originalDigest;

  for (const root of fixtureRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

test.each(qualityReadFaults)('runtime source preserves $label failures before publishing the image', async (fault) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'quality-runtime-read-')));
  fixtureRoots.push(root);
  const source = path.join(root, 'source');
  const recipe = path.join(root, 'recipe.json');
  const output = path.join(root, 'runtime');
  const dependencies = path.join(root, 'deps');
  await mkdir(dependencies);
  await writeFile(source, 'input');
  await writeFile(recipe, JSON.stringify({ files: [{ source, target: '/entry' }], dependency_root: dependencies }));
  await checkQualityReadFailure(source, fault, () => materializeQualityRuntimeRoot(recipe, output));
  expect(await rejectionReason(readFile(path.join(output, 'entry')))).toHaveProperty('code', 'ENOENT');
  expect(await rejectionReason(readFile(output + '.manifest.json'))).toHaveProperty('code', 'ENOENT');
});

describe('quality execution images', () => {
  test('only unstaged owned derived projections may differ from the Source commit', () => {
    expect(qualitySourceStatusAdmitted('')).toBe(true);
    const output = '.agent/work/core-runtime-reactivation/CONTOUR-STATUS.json';
    expect(qualitySourceStatusAdmitted(` M ${output}\n`)).toBe(true);
    expect(qualitySourceStatusAdmitted(`M ${output}`)).toBe(true);

    for (const status of [
      `M  ${output}\n`,
      `?? ${output}\n`,
      ` M src/changed.ts\n`,
      ` D ${output}\n`,
      ` M ${output}\n M AGENTS.md\n`,
      ` M ${output}.old\n`,
    ])
      expect(qualitySourceStatusAdmitted(status)).toBe(false);
  });
  test('materializes one native-Git capture, reuses it, and keeps it stable after Source advances', async () => {
    const source = await fixture();
    const first = await prepare(source);
    expect(first.source_commit).toMatch(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u);
    expect(await readQualityExecutionImageDescriptor(first.manifest_file, first.manifest_sha256)).toEqual(first);
    const captured = await readQualityExecutionImageInputs(first);
    expect(captured.input_bytes['src/host-state.ts']?.toString()).toBe('export const fixture = true;\n');
    expect(captured.tool_inputs.map((row) => row.path)).toContain('_repository/compiler/tests/agent/compiler-only.ts');
    expect(captured.tests).toEqual(selection.tests);
    expect(captured.input_bytes['_repository/compiler/package.json']?.toString()).toBe('{"type":"module"}\n');
    const reused = await prepare(source);
    expect(reused).toEqual(first);
    await writeFile(
      path.join(source.root, '.agent/work/core-runtime-reactivation/CONTOUR-STATUS.json'),
      '{"attempts":1}\n',
    );
    expect(await prepare(source)).toEqual(first);

    const changedSource = path.join(source.packageRoot, 'src/host-state.ts');
    await writeFile(changedSource, 'export const fixture = false;\n');
    commitAll(source.root, 'advance fixture source');
    await verifyQualityExecutionImage(first);
    expect((await readQualityExecutionImageInputs(first)).input_bytes['src/host-state.ts']?.toString()).toBe(
      'export const fixture = true;\n',
    );
    const advanced = await prepare(source);
    expect(advanced.source_commit).not.toBe(first.source_commit);
    expect(advanced.repository).not.toBe(first.repository);
    expect(await readFile(path.join(advanced.packageRoot, 'src/host-state.ts'), 'utf8')).toBe(
      'export const fixture = false;\n',
    );
  });

  test('binds a fresh linked dependency image and rejects changed links or directory identity', async () => {
    const source = await fixture();
    const options = { dependencyMode: 'linked' as const };
    const image = await prepare(source, options);
    const mountpoint = path.join(image.packageRoot, 'node_modules');
    expect(await readlink(mountpoint)).toBe(image.dependency_root);
    expect(await prepare(source, options)).toEqual(image);
    await assertTrustedQualityExecutionImage(image, source.root);
    expect((await readQualityExecutionImageInputs(image)).tests).toEqual(selection.tests);
    process.env.VIDA_QUALITY_IMAGE_MANIFEST = image.manifest_file;
    process.env.VIDA_QUALITY_IMAGE_SHA256 = image.manifest_sha256;
    expect((await loadQualityExecutionImageInputs(image.packageRoot))?.tests).toEqual(selection.tests);
    await rm(mountpoint);
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(source.root, mountpoint, linkType);
    await expectRejection(verifyQualityExecutionImage(image), /dependency link/u);
    await rm(mountpoint);
    await symlink(image.dependency_root, mountpoint, linkType);
    const moved = image.dependency_root + '-saved';
    await rename(image.dependency_root, moved);
    await mkdir(image.dependency_root);
    await expectRejection(loadQualityExecutionImageInputs(image.packageRoot), /dependency directory identity/u);
    await rm(image.dependency_root, { recursive: true });
    await rename(moved, image.dependency_root);
    await verifyQualityExecutionImage(image);
    const empty = await prepare(source);
    expect(empty.repository).not.toBe(image.repository);
    await verifyQualityExecutionImage(empty);
    await expectRejection(assertTrustedQualityExecutionImage(empty, source.root), /linked dependency/u);
    await writeFile(path.join(source.packageRoot, 'src/host-state.ts'), 'export const fixture = false;\n');
    commitAll(source.root, 'advance trusted source');
    await expectRejection(assertTrustedQualityExecutionImage(image, source.root), /current Source/u);
    await writeFile(path.join(source.packageRoot, '.bun-version'), '0.0.0\n');
    commitAll(source.root, 'change Bun pin');
    const wrongPin = await prepare(source, options);
    await expectRejection(assertTrustedQualityExecutionImage(wrongPin, source.root), /captured Bun version/u);
  });

  test('trusted stages refuse reused images and form distinct fresh image namespaces', async () => {
    const source = await fixture();
    await mkdir(source.storeRoot);
    expect(() =>
      trustedStageImageStore({ 'image-manifest': '/old/manifest', 'image-sha256': 'a'.repeat(64) }, source.root),
    ).toThrow(/fresh image/u);
    const firstStore = trustedStageImageStore({ 'image-store': source.storeRoot }, source.root);
    const secondStore = trustedStageImageStore({ 'image-store': source.storeRoot }, source.root);

    const first = await prepare(source, { storeRoot: firstStore, dependencyMode: 'linked' });
    const second = await prepare(source, { storeRoot: secondStore, dependencyMode: 'linked' });

    expect(first.repository).not.toBe(second.repository);
    expect(path.dirname(path.dirname(first.repository))).toBe(firstStore);
    expect(path.dirname(path.dirname(second.repository))).toBe(secondStore);
  });

  test('rejects immutable byte and mode drift and retains partial image roots', async () => {
    const source = await fixture();
    const image = await prepare(source);
    const file = path.join(image.packageRoot, 'src/host-state.ts');
    const originalBytes = await readFile(file);
    await writeFile(file, 'tampered\n');
    await expectRejection(verifyQualityExecutionImage(image), /bytes changed/u);
    await writeFile(file, originalBytes);

    if (process.platform !== 'win32') {
      await chmod(file, 0o755);
      await expectRejection(verifyQualityExecutionImage(image), /mode changed/u);
      await chmod(file, 0o644);
    }

    const savedManifest = path.join(source.storeRoot, 'manifest.saved');
    await rename(image.manifest_file, savedManifest);
    await expectRejection(prepare(source), /partial/u);
    expect(await rejectionReason(readFile(image.manifest_file))).toHaveProperty('code', 'ENOENT');
    expect(await readFile(file)).toEqual(originalBytes);
    await rename(savedManifest, image.manifest_file);
    await verifyQualityExecutionImage(image);

    if (process.platform === 'win32') {
      // Windows chmod cannot set execute bits. Require a real mismatch against Git's executable mode.
      nativeGit(source.root, ['update-index', '--chmod=+x', 'packages/agent/src/host-state.ts']);
      nativeGit(source.root, ['commit', '-m', 'require an executable image file']);
      await expectRejection(prepare(source), /mode changed: src\/host-state\.ts/u);
    }
  });

  test('rejects dirty captured Source and does not turn an untracked import into image input', async () => {
    const source = await fixture();
    const image = await prepare(source);
    const testFile = path.join(source.packageRoot, 'tests/fixture.test.mjs');
    await writeFile(testFile, "import './loose.test-helper.ts';\ntest('fixture input', () => {});\n");
    commitAll(source.root, 'select a test helper');
    await writeFile(path.join(source.packageRoot, 'tests/loose.test-helper.ts'), 'export const loose = true;\n');
    await expectRejection(prepare(source), /clean published Git/u);
    await writeFile(path.join(source.root, '.gitignore'), 'packages/agent/tests/loose.test-helper.ts\n');
    commitAll(source.root, 'ignore a loose helper');
    await expectRejection(prepare(source), /not a published Git blob/u);
    expect(await readFile(path.join(image.packageRoot, 'tests/fixture.test.mjs'), 'utf8')).toBe(
      "test('fixture input', () => {});\n",
    );
  });

  test('uses no Source fallback and rejects incomplete image environment bindings', async () => {
    delete process.env.VIDA_QUALITY_IMAGE_MANIFEST;
    delete process.env.VIDA_QUALITY_IMAGE_SHA256;
    expect(await loadQualityExecutionImageInputs('/unused/package')).toBeNull();

    const rejectIncomplete = () =>
      expectRejection(
        loadQualityExecutionImageInputs('/unused/package'),
        /Both quality image manifest environment values/u,
      );

    process.env.VIDA_QUALITY_IMAGE_SHA256 = 'a'.repeat(64);
    await rejectIncomplete();
    process.env.VIDA_QUALITY_IMAGE_MANIFEST = '/unused/.quality-image.json';
    delete process.env.VIDA_QUALITY_IMAGE_SHA256;
    await rejectIncomplete();
    process.env.VIDA_QUALITY_IMAGE_SHA256 = 'not-a-sha256';
    await rejectIncomplete();
  });
});
