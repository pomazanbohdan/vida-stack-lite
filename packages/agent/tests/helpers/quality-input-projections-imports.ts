import { expect } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeFixtureFile } from '../../tooling/admission-gate-fixture.js';
import path from 'node:path';
import { mutationToolInputs } from '../../tooling/mutation-evidence.js';
import {
  coverageInputs,
  coverageToolInputs,
  repositoryToolingInputPrefix,
  qualityFingerprint,
  qualityInputProjections,
} from '../../tooling/bun-coverage-evidence.ts';
import * as fixture from './quality-input-projections-fixture.ts';

export function expectShared(projections: Awaited<ReturnType<typeof fixture.defaultProjections>>, file: string) {
  expect(projections.coverage.input_bytes[file]).toBe(projections.mutation.input_bytes[file]);
  expect(projections.mutation.input_bytes[file]).toBe(projections.guard.input_bytes[file]);
}

export async function context({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const repositoryRoot = path.resolve(root, '../..');
  write('tests/configured-context.ts', 'export const context = true;\n');
  write('tests/fixture.test.mjs', "import './configured-context.ts';\n");

  for (const file of fixture.contextFiles) writeFixtureFile(repositoryRoot, file, `captured ${file}\n`);

  const before = await fixture.defaultProjections(root);

  for (const owner of [before.coverage, before.mutation, before.guard]) {
    for (const file of fixture.contextFiles) {
      const logical = `_repository/test-context/${file}`;
      expect(owner.tool_inputs).toContainEqual({
        path: logical,
        sha256: fixture.hashBytes(`captured ${file}\n`),
      });
      expect(owner.input_bytes[logical]?.toString()).toBe(`captured ${file}\n`);
    }

    expect(owner.test_selection.tests).toEqual(['tests/fixture.test.mjs']);
  }

  writeFileSync(path.join(repositoryRoot, 'AGENTS.md'), 'changed context\n');
  const after = await fixture.defaultProjections(root);
  fixture.expectToolDrift(before.mutation, after.mutation);
  expect(before.mutation.input_bytes['_repository/test-context/AGENTS.md']?.toString()).toBe('captured AGENTS.md\n');
  rmSync(path.join(repositoryRoot, 'AGENT.sidecar.md'));
  await fixture.expectRejected(() => fixture.defaultProjections(root), /missing|rejected/u);
}

export async function tooling({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const repository = path.resolve(root, '../..');
  write(
    'tests/fixture.test.mjs',
    "import { assurance } from '../../../tooling/agent/release-assurance.ts';\ntest('repository tool', () => expect(assurance).toBe(true));\n",
  );
  const repositoryTool = path.join(repository, 'tooling/agent/release-assurance.ts');
  mkdirSync(path.dirname(repositoryTool), { recursive: true });
  writeFileSync(
    repositoryTool,
    "import { fixture } from '../../packages/agent/src/host-state.ts';\nexport const assurance = fixture;\n",
  );
  const computedPathAdapter = path.join(repository, 'tooling/agent/release-local.ts');
  const computedPathAdapterBytes = Buffer.from('export const releaseLocal = true;\n');
  writeFileSync(computedPathAdapter, computedPathAdapterBytes);

  const projections = await fixture.defaultProjections(root);

  for (const name of fixture.projectionNames) {
    expect(fixture.paths(projections[name].tool_inputs)).toContain('_repository/tooling/agent/release-assurance.ts');
    expect(projections[name].tool_inputs).toContainEqual({
      path: '_repository/tooling/agent/release-local.ts',
      sha256: fixture.hashBytes(computedPathAdapterBytes),
    });
    expect(projections[name].input_bytes['_repository/tooling/agent/release-local.ts']).toEqual(
      computedPathAdapterBytes,
    );
    expect(fixture.paths(projections[name].sources)).toContain('src/host-state.ts');
    expect(projections[name].sources.filter(({ path: file }) => file === 'src/host-state.ts')).toHaveLength(1);
    expect(fixture.paths(projections[name].tool_inputs)).not.toContain('src/host-state.ts');
    expect(projections[name].input_bytes['src/host-state.ts']).toBe(
      projections.coverage.input_bytes['src/host-state.ts'],
    );
  }
}

export async function rejectSibling({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  write('tests/fixture.test.mjs', "import '../../../tooling/sibling/escape.ts';\n");

  await fixture.expectRejected(
    () => fixture.defaultProjections(root),
    /outside admitted package roots|unadmitted repository/u,
  );
}

export async function adapter({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const repository = path.resolve(root, '../..');
  const testPath = 'tests/bun/service-operation-launch-capability.test.ts';
  const testFile = path.join(root, testPath);
  mkdirSync(path.dirname(testFile), { recursive: true });
  writeFileSync(
    testFile,
    "const target = ['tooling', 'agent', 'release-local.ts'].join('/'); void createRequire(import.meta.url)(target);\ntest('computed repository adapter', () => {});\n",
  );

  const repositoryAdapter = path.join(repository, 'tooling/agent/release-local.ts');

  const adapterBytes = Buffer.from(
    "import { sdkCompatibilityManifest } from '../../packages/agent/tooling/pack-sdk.ts';\nexport const release = sdkCompatibilityManifest;\n",
  );

  mkdirSync(path.dirname(repositoryAdapter), { recursive: true });
  writeFileSync(repositoryAdapter, adapterBytes);
  const packSdk = 'tooling/pack-sdk.ts';

  const packSdkBytes = Buffer.from(
    "import { value } from './pack-sdk-leaf.ts';\nexport const sdkCompatibilityManifest = value;\n",
  );

  write(packSdk, packSdkBytes);
  const packSdkLeaf = 'tooling/pack-sdk-leaf.ts';
  write(packSdkLeaf, 'export const value = true;\n');

  const selection = fixture.focused('bun-service-operation-custody', testPath);

  const before = await coverageInputs(root, selection);

  for (const file of [`${repositoryToolingInputPrefix}/release-local.ts`, packSdk, packSdkLeaf])
    expect(fixture.paths(before.module_inputs)).toContain(file);
  expect(before.input_bytes[packSdk]).toEqual(packSdkBytes);
  expect(before.module_inputs.find(({ path: file }) => file === packSdk)).toEqual({
    path: packSdk,
    sha256: fixture.hashBytes(packSdkBytes),
  });
  expect(fixture.paths(before.tool_inputs)).toContain(packSdk);

  const changedLeaf = Buffer.from('export const value = false;\n');
  write(packSdkLeaf, changedLeaf);
  const leafChanged = await coverageInputs(root, selection);
  expect(leafChanged.input_bytes[packSdkLeaf]).toEqual(changedLeaf);
  expect(leafChanged.module_inputs.find(({ path: file }) => file === packSdkLeaf)?.sha256).toBe(
    fixture.hashBytes(changedLeaf),
  );
  expect(leafChanged.tool_fingerprint).not.toBe(before.tool_fingerprint);
  write(packSdkLeaf, 'export const value = true;\n');

  write(packSdk, 'export const sdkCompatibilityManifest = null;\n');
  const after = await coverageInputs(root, selection);
  expect(after.input_bytes[packSdk]).toEqual(Buffer.from('export const sdkCompatibilityManifest = null;\n'));
  expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
}

export async function disjointInputs({ root }: ReturnType<typeof fixture.packageFixture>) {
  const projections = await qualityInputProjections(root, {
    coverage: ['tooling/coverage-gate.ts'],
    mutation: [...mutationToolInputs, ...coverageToolInputs, ...mutationToolInputs],
    guard: [...mutationToolInputs, 'tooling/quality-final.ts'],
  });

  for (const name of fixture.projectionNames)
    expect(fixture.paths(projections[name].sources)).toContain('bin/cli-metadata.ts');
  const contractPaths = ['schemas/fixture.schema.json', 'templates/fixture.template.yaml', 'instructions/fixture.md'];

  const expectedPaths = {
    coverage: [...new Set([...coverageToolInputs, 'tooling/coverage-gate.ts', ...contractPaths])].sort(),
    mutation: [...new Set([...coverageToolInputs, ...mutationToolInputs, ...contractPaths])].sort(),
    guard: [
      ...new Set([...coverageToolInputs, ...mutationToolInputs, 'tooling/quality-final.ts', ...contractPaths]),
    ].sort(),
  };

  for (const name of fixture.projectionNames) {
    const numericSources = new Set(fixture.paths(projections[name].sources));
    expect(qualityFingerprint(projections[name])).toMatch(/^[0-9a-f]{64}$/u);
    expect(projections[name].source_fingerprint).toMatch(/^[0-9a-f]{64}$/u);
    expect(projections[name].test_fingerprint).toMatch(/^[0-9a-f]{64}$/u);
    expect(fixture.paths(projections[name].tool_inputs)).toEqual(
      expectedPaths[name].filter((file) => !numericSources.has(file)),
    );
    expect(fixture.paths(projections[name].tool_inputs)).toContain('tooling/bun-coverage-evidence.ts');
    expect(projections[name].module_inputs.some(({ path: file }) => /\.d\.(?:ts|mts|cts)$/u.test(file))).toBe(false);
    expect(new Set(fixture.paths(projections[name].tool_inputs)).size).toBe(projections[name].tool_inputs.length);

    for (const directory of ['schemas/', 'templates/', 'instructions/'])
      expect(projections[name].tool_inputs.some(({ path: file }) => file.startsWith(directory))).toBe(true);
  }

  expect(Object.isFrozen(projections)).toBe(true);
  expect(Object.isFrozen(projections.guard)).toBe(true);
  expect(Object.isFrozen(projections.guard.tool_inputs)).toBe(true);
  expect(Object.isFrozen(projections.guard.tool_inputs[0])).toBe(true);
  expect(projections.coverage.input_bytes['tooling/coverage-gate.ts']).toBe(
    projections.guard.input_bytes['tooling/coverage-gate.ts'],
  );

  const sharedPaths = Object.keys(projections.coverage.input_bytes).filter(
    (file) => file in projections.mutation.input_bytes && file in projections.guard.input_bytes,
  );

  expect(sharedPaths.length).toBeGreaterThan(0);

  for (const file of sharedPaths) {
    expect(projections.coverage.input_bytes[file]).toBe(projections.mutation.input_bytes[file]);
    expect(projections.mutation.input_bytes[file]).toBe(projections.guard.input_bytes[file]);
  }

  expect(projections.guard).not.toHaveProperty('status');
  expect(projections.guard).not.toHaveProperty('qualification');
}

export async function transitive({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  write(
    'tests/fixture.test.mjs',
    "import { first } from '../tooling/discovered-runtime.ts';\ntest('captured dependency', () => expect(first).toBe(true));\n",
  );
  write(
    'tooling/discovered-runtime.ts',
    "import { second } from './discovered-leaf.ts';\nexport const first = second;\n",
  );
  write('tooling/discovered-leaf.ts', 'export const second = true;\n');

  const projections = await fixture.defaultProjections(root);

  for (const name of fixture.projectionNames) {
    expect(fixture.paths(projections[name].tool_inputs)).toContain('tooling/discovered-runtime.ts');
    expect(fixture.paths(projections[name].tool_inputs)).toContain('tooling/discovered-leaf.ts');
    expect(fixture.paths(projections[name].module_inputs)).toContain('tooling/discovered-leaf.ts');
  }

  expectShared(projections, 'tooling/discovered-leaf.ts');
}

export async function packageMetadata({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  write(
    'tests/fixture.test.mjs',
    "import manifest from '../package.json' with { type: 'json' };\nimport config from '../stryker.config.ts';\nvoid manifest; void config;\n",
  );
  write('stryker.config.ts', "import { helper } from './tooling/stryker-helper.ts';\nexport default helper;\n");
  write('tooling/stryker-helper.ts', 'export const helper = true;\n');

  const { guard } = await fixture.defaultProjections(root);
  expect(fixture.paths(guard.tool_inputs)).toContain('package.json');
  expect(fixture.paths(guard.tool_inputs)).toContain('stryker.config.ts');
  expect(fixture.paths(guard.tool_inputs)).toContain('tooling/stryker-helper.ts');
  expect(fixture.paths(guard.sources)).not.toContain('stryker.config.ts');
  expect(guard.input_bytes['package.json']).toBeDefined();

  const unrelatedRootInput = fixture.fixtureRoot();
  writeFileSync(path.join(unrelatedRootInput, 'secret.json'), '{"secret": true}\n');
  writeFileSync(path.join(unrelatedRootInput, 'tests/fixture.test.mjs'), "import '../secret.json';\n");
  await fixture.expectRejected(() => fixture.defaultProjections(unrelatedRootInput), /outside admitted package roots/u);
}

export async function runtimeGraph({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  write('tests/fixture.test.mjs', "import '../tooling/discovered-runtime.js';\ntest('runtime graph', () => {});\n");
  write(
    'tooling/discovered-runtime.ts',
    "import './discovered-leaf.ts';\nvoid import('./dynamic-target.ts');\nexport function runtime() { return require('./lazy-target.ts'); }\n",
  );
  write('tooling/discovered-leaf.ts', "import './discovered-runtime.js';\nexport const leaf = true;\n");
  write('tooling/dynamic-target.ts', 'export const dynamic = true;\n');
  write('tooling/lazy-target.ts', 'export const lazy = true;\n');

  const { guard } = await fixture.defaultProjections(root);
  const capturedTools = fixture.paths(guard.tool_inputs);
  expect(capturedTools).toContain('tooling/discovered-runtime.ts');
  expect(capturedTools).toContain('tooling/discovered-leaf.ts');
  expect(capturedTools).toContain('tooling/dynamic-target.ts');
  expect(capturedTools).toContain('tooling/lazy-target.ts');
  write('tooling/lazy-target.ts', 'export const lazy = false;\n');
  const changed = await fixture.defaultProjections(root);
  expect(changed.guard.tool_fingerprint).not.toBe(guard.tool_fingerprint);
}

export async function scheduler({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const before = await fixture.defaultProjections(root);
  const planner = 'tooling/coverage-shard-plan.ts';
  write(planner, 'export const schedulerRevision = 2;\n');
  const after = await fixture.defaultProjections(root);

  for (const kind of fixture.projectionNames) {
    expect(fixture.paths(before[kind].tool_inputs)).toContain(planner);
    expect(before[kind].input_bytes[planner]).toEqual(Buffer.from('fixture\n'));
    expect(after[kind].input_bytes[planner]).toEqual(Buffer.from('export const schedulerRevision = 2;\n'));
    fixture.expectQualityDrift(before[kind], after[kind]);
  }
}

export async function mutationContext({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const selection = { coverage: [], mutation: [...mutationToolInputs], guard: [] };
  const before = await qualityInputProjections(root, selection);
  const context = 'tooling/mutation-assertion-context.ts';
  expect(mutationToolInputs).toContain(context);
  expect(fixture.paths(before.mutation.tool_inputs)).toContain(context);

  write(context, 'export const fixtureRevision = 2;\n');
  const after = await qualityInputProjections(root, selection);

  expect(after.mutation.input_bytes[context]).toEqual(Buffer.from('export const fixtureRevision = 2;\n'));
  fixture.expectQualityDrift(before.mutation, after.mutation);
}

export async function toolDrift({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  write(
    'tests/fixture.test.mjs',
    "import { dependency } from '../tooling/discovered-runtime.ts';\ntest('captured dependency', () => expect(dependency).toBe(true));\n",
  );
  write('tooling/discovered-runtime.ts', 'export const dependency = true;\n');
  const before = await fixture.defaultProjections(root);
  write('tooling/discovered-runtime.ts', 'export const dependency = false;\n');
  const after = await fixture.defaultProjections(root);

  expect(after.guard.tool_fingerprint).not.toBe(before.guard.tool_fingerprint);
  expect(qualityFingerprint(after.guard)).not.toBe(qualityFingerprint(before.guard));
}

export async function sourceDrift({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  write('tests/fixture.test.mjs', "import '../src/host-state.ts';\ntest('source dependency', () => {});\n");
  const before = await fixture.defaultProjections(root);
  write('src/host-state.ts', 'export const fixture = false;\n');
  const after = await fixture.defaultProjections(root);

  expect(after.guard.source_fingerprint).not.toBe(before.guard.source_fingerprint);
  expect(fixture.paths(after.guard.tool_inputs)).not.toContain('src/host-state.ts');
}
