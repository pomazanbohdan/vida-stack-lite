import { expect } from 'bun:test';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { linkFixturePath, writeFixtureFile } from '../../tooling/admission-gate-fixture.js';
import path from 'node:path';
import { mutationToolInputs } from '../../tooling/mutation-evidence.js';
import {
  coverageInputs,
  qualityFingerprint,
  qualityInputs,
  testSelectionFingerprint,
} from '../../tooling/bun-coverage-evidence.ts';
import * as fixture from './quality-input-projections-fixture.ts';

export async function installerInputs({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const source = 'bin/install.ts';
  const testFile = 'tests/install-toolchain.test.ts';
  const dispatcher = 'bin/vida-agent.ts';
  const dependency = 'bin/installer-dispatch.ts';
  const protectedInit = 'bin/init.ts';
  const initWorker = 'bin/unvisited-init-worker.ts';
  const unrelated = 'bin/unrelated.ts';
  write('bin/bun.ts', 'export const bun = true;\n');
  write(protectedInit, "import './unvisited-init-worker.ts';\n");
  write(initWorker, 'export const unused = true;\n');
  write(source, 'export const install = true;\n');
  write(testFile, "test('child dispatcher', () => new URL('../bin/vida-agent.ts', import.meta.url));\n");
  write(dispatcher, "import { dispatch } from './installer-dispatch.ts';\nexport const dispatcher = dispatch;\n");
  write(dependency, 'export const dispatch = true;\n');
  write(unrelated, 'export const unused = true;\n');

  const inputs = await qualityInputs(root, [], fixture.focused('bun-cli-installer', testFile, source));

  expect(fixture.paths(inputs.sources)).toEqual([source]);
  expect(inputs.tests).toEqual([testFile]);

  for (const file of [dispatcher, dependency, protectedInit]) {
    const sha256 = fixture.hashBytes(readFileSync(path.join(root, file)));

    expect(inputs.tool_inputs).toContainEqual({ path: file, sha256 });
    expect(inputs.module_inputs).toContainEqual({ path: file, sha256 });
  }

  expect(inputs.input_bytes[unrelated]).toBeUndefined();
  expect(inputs.input_bytes[initWorker]).toBeUndefined();
}

export async function selection({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const cliMetadataInputs = ['bin/cli-error-properties.ts', 'bin/cli-metadata.ts', 'bin/reconcile-cli-contracts.ts'];
  const toolBytes = Buffer.from('export const metadata = true;\n');

  for (const file of cliMetadataInputs) write(file, toolBytes);
  write(
    'tests/fixture.test.mjs',
    "import '../src/lifecycle/lifecycle-state.ts';\nimport '../tooling/selected-runtime.ts';\nimport './helpers/selected.ts';\ntest('selected', () => {});\n",
  );
  write('tests/other.test.ts', "import '../tooling/unselected-runtime.ts';\ntest('unselected', () => {});\n");
  write('tooling/selected-runtime.ts', 'export const selected = true;\n');
  write('tooling/unselected-runtime.ts', 'export const unselected = true;\n');
  mkdirSync(path.join(root, 'tests/helpers'));
  write('tests/helpers/selected.ts', 'export const helper = true;\n');

  const selected = await coverageInputs(root, fixture.focused('fixture-contour'));

  const otherTest = await coverageInputs(root, fixture.focused('fixture-contour', 'tests/other.test.ts'));

  const otherSource = await coverageInputs(
    root,
    fixture.focused('fixture-contour', 'tests/fixture.test.mjs', 'src/runtime-kernel.ts'),
  );

  expect(selected.test_selection).toEqual({
    mode: 'focused-diagnostic',
    contour: 'fixture-contour',
    sources: ['src/host-state.ts'],
    tests: ['tests/fixture.test.mjs'],
  });
  expect(fixture.paths(selected.sources)).toEqual(['src/host-state.ts']);
  const toolSha256 = fixture.hashBytes(toolBytes);

  for (const file of cliMetadataInputs) {
    const identity = { path: file, sha256: toolSha256 };
    expect(selected.tool_inputs).toContainEqual(identity);
    expect(selected.module_inputs).toContainEqual(identity);
    expect(selected.input_bytes[file]).toEqual(toolBytes);
  }

  expect(selected.tests).toEqual(['tests/fixture.test.mjs']);
  expect(fixture.paths(selected.test_inputs)).toEqual(['tests/fixture.test.mjs', 'tests/helpers/selected.ts']);
  expect(fixture.paths(selected.tool_inputs)).not.toContain('tests/helpers/selected.ts');
  expect(selected.test_fingerprint).toBe(testSelectionFingerprint(selected.test_selection, selected.test_inputs));
  expect(otherTest.test_fingerprint).not.toBe(selected.test_fingerprint);
  expect(otherSource.source_fingerprint).not.toBe(selected.source_fingerprint);
  expect(fixture.paths(selected.tool_inputs)).toContain('src/lifecycle/lifecycle-state.ts');
  expect(fixture.paths(selected.tool_inputs)).toContain('tooling/selected-runtime.ts');
  expect(fixture.paths(selected.tool_inputs)).not.toContain('tooling/unselected-runtime.ts');
  expect(selected.input_bytes['src/lifecycle/lifecycle-state.ts']).toBeDefined();
  expect(selected.input_bytes['tests/other.test.ts']).toBeUndefined();
  expect(selected.input_bytes['src/runtime-kernel.ts']).toBeUndefined();
}

export async function legacy({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const adapter = 'bin/local-release-artifacts.ts';
  const originalAdapterBytes = Buffer.from('export const releaseAdapter = 1;\n');
  write(adapter, originalAdapterBytes);
  write(
    'tests/fixture.test.mjs',
    "const adapterPath = ['../bin', 'local-release-artifacts.ts'].join('/'); void import(adapterPath);\ntest('computed adapter', () => {});\n",
  );

  const selection = fixture.focused('legacy-service-custody');

  const before = await coverageInputs(root, selection);
  const beforeInput = before.module_inputs.find(({ path: file }) => file === adapter);
  expect(fixture.paths(before.sources)).not.toContain(adapter);
  expect(fixture.paths(before.tool_inputs)).toContain(adapter);
  expect(beforeInput).toEqual({
    path: adapter,
    sha256: fixture.hashBytes(originalAdapterBytes),
  });
  expect(before.input_bytes[adapter]).toEqual(originalAdapterBytes);

  write(adapter, 'export const releaseAdapter = 2;\n');
  const after = await coverageInputs(root, selection);
  expect(after.input_bytes[adapter]).toEqual(Buffer.from('export const releaseAdapter = 2;\n'));
  expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
  expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
}

export async function mutation({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  await fixture.retainOnFailure(root, 'mutation tool closure fixture', async () => {
    write(
      'tooling/mutation-command-runner.ts',
      "import { commandMs } from './mutation-limits.ts';\nexport const timeout = commandMs;\n",
    );
    const dependency = 'tooling/mutation-limits.ts';
    const original = Buffer.from('export const commandMs = 5000;\n');
    write(dependency, original);
    write('tests/unselected.test.ts', "import '../tooling/mutation-limits.ts';\ntest('unselected', () => {});\n");

    const selection = fixture.focused('fixture-contour');

    const before = await qualityInputs(root, mutationToolInputs, selection);
    expect(before.input_bytes[dependency]).toEqual(original);
    expect(before.tool_inputs.filter(({ path: file }) => file === dependency)).toEqual([
      { path: dependency, sha256: fixture.hashBytes(original) },
    ]);
    fixture.expectFocusedSelection(before, selection);
    expect(before.input_bytes['tests/unselected.test.ts']).toBeUndefined();
    expect(before.input_bytes['dist/sdk-formation.json']).toBeUndefined();
    write(dependency, 'export const commandMs = 4000;\n');
    const after = await qualityInputs(root, mutationToolInputs, selection);
    fixture.expectQualityDrift(before, after);
    rmSync(path.join(root, dependency));
    await fixture.expectRejected(() => qualityInputs(root, mutationToolInputs, selection), /Unresolved package-local/u);
  });
}

export async function docs({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const helper = 'tests/helpers/documentation-policy-fixture.ts';
  mkdirSync(path.join(root, 'tests/helpers'));
  write(
    helper,
    "import { readFileSync } from 'node:fs';\nexport const fixture = () => readFileSync(new URL('../../TESTING.md', import.meta.url));\n",
  );
  const original = Buffer.from('# Maintained fixture package data\n');
  write('TESTING.md', original);

  const selection = fixture.focused('fixture-data-input');

  await fixture.retainOnFailure(root, 'documentation fixture data capture', async () => {
    const unrelated = await coverageInputs(root, selection);
    expect(unrelated.input_bytes['TESTING.md']).toBeUndefined();
    write(selection.tests[0]!, "import './helpers/documentation-policy-fixture.ts';\n");
    const before = await coverageInputs(root, selection);
    expect(before.input_bytes['TESTING.md']).toEqual(original);
    fixture.expectFocusedSelection(before, selection);
    expect(before.module_inputs.filter(({ path: file }) => file === 'TESTING.md')).toEqual([
      { path: 'TESTING.md', sha256: fixture.hashBytes(original) },
    ]);
    expect(before.tool_inputs.filter(({ path: file }) => file === 'TESTING.md')).toHaveLength(1);
    write('TESTING.md', '# Changed package data\n');
    const after = await coverageInputs(root, selection);
    fixture.expectQualityDrift(before, after);
    rmSync(path.join(root, 'TESTING.md'));
    await fixture.expectRejected(() => coverageInputs(root, selection), /TESTING\.md/u);
    linkFixturePath(path.join(root, 'TESTING.md'), path.join(root, 'tests'));
    await fixture.expectRejected(() => coverageInputs(root, selection), /TESTING\.md/u);
  });
}

export async function controller({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  await fixture.retainOnFailure(root, 'controller fixture capture', async () => {
    const selection = fixture.focused('controller-fixture-data');

    const helper = 'tests/contained-controller-fixture.ts';
    const testing = 'TESTING.md';
    const initCore = 'bin/init-core.ts';
    const catalog = 'docs/research/catalog.json';
    write(testing, '# Fixture testing\n');
    mkdirSync(path.dirname(path.join(root, catalog)), { recursive: true });
    write(catalog, Buffer.alloc(4 * 1024 * 1024 + 1));
    write(helper, "import '../bin/init-core.ts';\nexport const fixture = true;\n");
    write(initCore, 'export const initialized = true;\n');
    const absent = await coverageInputs(root, selection);
    expect(absent.input_bytes[testing]).toBeUndefined();
    expect(absent.input_bytes[initCore]).toBeUndefined();
    write(selection.tests[0]!, "import './contained-controller-fixture.ts';\n");
    const before = await coverageInputs(root, selection);
    fixture.expectFocusedSelection(before, selection);

    for (const file of [testing, initCore]) {
      expect(before.module_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
      expect(before.tool_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
    }

    for (const file of ['schemas/fixture.schema.json', 'templates/fixture.template.yaml', 'instructions/fixture.md']) {
      expect(before.input_bytes[file]?.equals(readFileSync(path.join(root, file)))).toBe(true);
      expect(fixture.paths(before.tool_inputs)).toContain(file);
    }

    expect(before.input_bytes[catalog]).toBeUndefined();
    expect(fixture.paths(before.tool_inputs)).not.toContain(catalog);
    write(catalog, 'changed, still irrelevant\n');

    const expectUnchanged = async () => {
      const current = await coverageInputs(root, selection);
      expect(current.source_fingerprint).toBe(before.source_fingerprint);
      expect(current.test_fingerprint).toBe(before.test_fingerprint);
      expect(current.tool_fingerprint).toBe(before.tool_fingerprint);
    };

    await expectUnchanged();
    rmSync(path.join(root, 'docs'), { recursive: true });
    await expectUnchanged();
    writeFixtureFile(root, testing, '# Changed fixture testing\n');
    const changedTesting = await coverageInputs(root, selection);
    fixture.expectToolDrift(before, changedTesting);
    rmSync(path.join(root, testing));
    await fixture.expectRejected(() => coverageInputs(root, selection), /TESTING\.md/u);
  });
}

export async function computedRoots({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  const testPath = 'tests/envelopes-boundary.test.ts';
  const subject = 'src/contracts/envelopes.ts';
  const leaf = 'src/contracts/computed-leaf.ts';
  const data = 'src/contracts/computed-data.json';

  const subjectBytes = Buffer.from(
    "import './computed-leaf.ts';\nimport './computed-data.json';\nexport const subject = true;\n",
  );

  write(subject, subjectBytes);
  write(leaf, "import './envelopes.ts';\nexport const leaf = true;\n");
  write(data, '{"enabled":true}\n');
  write(
    testPath,
    "const subject = ['..', 'src', 'contracts', 'envelopes.ts'].join('/'); void require(subject);\ntest('computed root', () => {});\n",
  );

  const selection = fixture.focused('computed-root-fixture', testPath);

  await fixture.retainOnFailure(root, 'computed-root fixture', async () => {
    const before = await coverageInputs(root, selection);
    fixture.expectFocusedSelection(before, selection);
    expect(before.input_bytes[subject]).toEqual(subjectBytes);

    for (const file of [subject, leaf, data]) {
      expect(fixture.paths(before.tool_inputs)).toContain(file);
      expect(before.module_inputs.filter(({ path: captured }) => captured === file)).toEqual([
        {
          path: file,
          sha256: fixture.hashBytes(readFileSync(path.join(root, file))),
        },
      ]);
    }

    write(data, '{"enabled":false}\n');
    const after = await coverageInputs(root, selection);
    fixture.expectQualityDrift(before, after);
    const selectedSubject = await coverageInputs(root, { ...selection, sources: [subject] });
    expect(fixture.paths(selectedSubject.sources)).toEqual([subject]);
    expect(fixture.paths(selectedSubject.tool_inputs)).not.toContain(subject);
    expect(selectedSubject.module_inputs.filter(({ path: file }) => file === subject)).toHaveLength(1);
    rmSync(path.join(root, subject));
    await fixture.expectRejected(() => coverageInputs(root, selection), /envelopes\.ts/u);
  });
}

export async function invalidSelections({ root }: ReturnType<typeof fixture.packageFixture>) {
  const select = (sources: string[], tests: string[]) =>
    coverageInputs(root, { mode: 'focused-diagnostic', contour: 'fixture-contour', sources, tests });

  const source = 'src/host-state.ts';
  const selected = 'tests/fixture.test.mjs';
  await fixture.expectRejected(() => select([], [selected]), /non-empty/u);
  await fixture.expectRejected(() => select([source], []), /non-empty/u);
  await fixture.expectRejected(() => select([source, source], [selected]), /duplicate/u);
  await fixture.expectRejected(() => select(['src/not-maintained.ts'], [selected]), /maintained source inventory/u);
  await fixture.expectRejected(() => select([source], ['tests/helpers/fixture.ts']), /supported test inventory/u);
  await fixture.expectRejected(() => select([source], [selected, selected]), /duplicate/u);
}

export async function missingSdk({ root, write }: ReturnType<typeof fixture.packageFixture>) {
  write('tests/sdk-package-compatibility.test.ts', "test('sdk', () => {});\n");
  await fixture.expectRejected(
    () => coverageInputs(root, fixture.focused('sdk-contour', 'tests/sdk-package-compatibility.test.ts')),
    /missing|rejected/u,
  );
}
