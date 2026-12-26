import { expect } from 'bun:test';
import { linkSync, mkdirSync, rmSync } from 'node:fs';
import { linkFixturePath, writeFixtureFile } from '../../tooling/admission-gate-fixture.js';
import path from 'node:path';
import { expectedJavascriptFiles } from '../../tooling/maintained-source-inventory.ts';
import { captureSdkFormationInputs } from '../../tooling/build-package.ts';
import {
  executionImageQualityInputs,
  captureRuntimeInputClosure,
  sdkFormationInputDigestsFromQualityCapture,
  sdkFormationInputsFromQualityCapture,
  restoreSdkFormationInputsFromQualityCapture,
  qualityInputs,
  qualityInputProjections,
  readQualityInputs,
} from '../../tooling/bun-coverage-evidence.ts';
import * as fixture from './quality-input-projections-fixture.ts';

const imageConfigs = [
  ['tsconfig.json', '{"compilerOptions":{"strict":true}}\n'],
  ['tsconfig.checked-js.json', '{"extends":"./bin/tsconfig.json"}\n'],
  ['bin/tsconfig.json', '{"extends":"../tsconfig.json"}\n'],
  ['tooling/quality-current.ts', 'export const quality = true;\n'],
  ['tooling/ts-only-source-gate.ts', 'export const sourceGate = true;\n'],
  ['bin/bun.ts', 'export const bun = true;\n'],
] as const;

export async function executionImage(root: string) {
  const selection = fixture.focused('execution-image');

  for (const [file, value] of imageConfigs) {
    writeFixtureFile(root, file, value);
  }

  const ordinary = await qualityInputs(root, [], selection);
  writeFixtureFile(root, 'tooling/build-package.ts', 'export const compilerOnly = true;\n');
  const image = await executionImageQualityInputs(root, [], selection, ['tooling/build-package.ts']);
  expect(image.sources).toEqual(ordinary.sources);
  expect(image.source_fingerprint).toBe(ordinary.source_fingerprint);
  expect(image.test_inputs).toEqual(ordinary.test_inputs);
  expect(image.test_fingerprint).toBe(ordinary.test_fingerprint);
  expect(image.tests).toEqual(ordinary.tests);
  expect(image.test_selection).toEqual(ordinary.test_selection);
  expect(image.tool_fingerprint).toBe(fixture.hashBytes(JSON.stringify(image.tool_inputs)));
  expect(fixture.paths(image.tool_inputs)).toContain('src/lifecycle/lifecycle-state.ts');
  expect(fixture.paths(image.tool_inputs)).toContain('bin/cli-metadata.ts');
  expect(fixture.paths(image.tool_inputs)).not.toContain('src/host-state.ts');

  for (const [file] of imageConfigs) {
    const bytes = image.input_bytes[file];
    expect(bytes).toBeDefined();
    expect(image.tool_inputs).toContainEqual({
      path: file,
      sha256: fixture.hashBytes(bytes!),
    });
  }

  expect(fixture.paths(ordinary.tool_inputs)).not.toContain('bin/tsconfig.json');
  expect(sdkFormationInputDigestsFromQualityCapture(image)).toBeNull();
  await fixture.expectRejected(() => restoreSdkFormationInputsFromQualityCapture(root, image, []), /non-SDK/u);
  await restoreSdkFormationInputsFromQualityCapture(root, image, null);
}

export async function missingOrLinkedImage(missing: string) {
  await fixture.expectRejected(
    () => executionImageQualityInputs(missing, [], fixture.focused('missing-image-config')),
    /missing|rejected/u,
  );

  const linked = fixture.fixtureRoot();

  for (const [file] of imageConfigs) if (file !== 'tsconfig.json') writeFixtureFile(linked, file, 'fixture\n');
  linkFixturePath(path.join(linked, 'tsconfig.json'), path.join(linked, 'src'));
  await fixture.expectRejected(
    () => executionImageQualityInputs(linked, [], fixture.focused('linked-image-config')),
    /link|regular file|rejected/u,
  );
}

export async function restoreSdkImage(root: string) {
  const write = (file: string, contents: string | Buffer) => writeFixtureFile(root, file, contents);

  write('tests/sdk-package-compatibility.test.ts', "test('sdk fixture', () => {});\n");
  write('package.json', JSON.stringify({ version: '1.2.3', files: ['src/**', 'bin/**'], engines: { node: '24.x' } }));
  write('bun.lock', 'fixture lock\n');
  write('.bun-version', `${Bun.version}\n`);
  write('bunfig.toml', '[install]\n');
  write('tooling/build-package.ts', 'export const fixture = true;\n');

  for (const [file] of imageConfigs) write(file, '{}\n');
  const sdkInputs = await captureSdkFormationInputs(root);

  const bytes = Buffer.from('export const fixture = true;\n');
  const outputDigest = fixture.hashBytes(bytes);

  const outputRows = expectedJavascriptFiles.map((member) => {
    const file = `dist/src/${member}`;
    write(file, bytes);

    return { path: file, bytes: bytes.length, sha256: outputDigest };
  });

  write(
    'dist/sdk-formation.json',
    JSON.stringify({
      schema: 'CandidatePackageBuild/v1',
      version: '1.2.3',
      declared_node_engine: '24.x',
      declaration_runtime: 'bun',
      bun_version: Bun.version,
      production_entrypoints: ['dist/src/index.js', 'dist/src/trusted-host.js'],
      test_issuers_shipped: false,
      schemas: 1,
      inputs: [...sdkInputs].map(([file, bytes]) => ({
        path: file,
        bytes: bytes.length,
        sha256: fixture.hashBytes(bytes),
      })),
      outputs: outputRows,
      virtual_runtime_entry: { path: 'src/runtime.ts', sha256: 'a'.repeat(64) },
      dependency_custody:
        'External node_modules is linked; selected manifest and frozen lock are captured, dependency bytes are outside snapshot custody.',
    }),
  );

  const image = await executionImageQualityInputs(
    root,
    [],
    fixture.focused('sdk-image-roundtrip', 'tests/sdk-package-compatibility.test.ts'),
  );

  const rows = sdkFormationInputDigestsFromQualityCapture(image);

  if (!rows) throw new Error('SDK image capture omitted its formation path and digest rows.');

  const rehydrated = {
    ...image,
    sources: image.sources.map((entry) => ({ ...entry })),
    test_inputs: image.test_inputs.map((entry) => ({ ...entry })),
    tool_inputs: image.tool_inputs.map((entry) => ({ ...entry })),
    module_inputs: image.module_inputs.map((entry) => ({ ...entry })),
    input_bytes: Object.fromEntries(
      Object.entries(image.input_bytes).map(([file, bytes]) => [file, Buffer.from(bytes)]),
    ),
  };

  await restoreSdkFormationInputsFromQualityCapture(root, rehydrated, rows);
  expect([...sdkFormationInputsFromQualityCapture(rehydrated).selectedInputs.keys()]).toEqual([...sdkInputs.keys()]);
  await fixture.expectRejected(
    () =>
      restoreSdkFormationInputsFromQualityCapture(
        root,
        { ...rehydrated, test_selection: { mode: 'published-baseline-bun-native', tests: image.tests } },
        rows,
      ),
    /non-SDK/u,
  );
  await fixture.expectRejected(
    () =>
      restoreSdkFormationInputsFromQualityCapture(
        root,
        { ...image, input_bytes: rehydrated.input_bytes },
        rows?.slice(1) ?? null,
      ),
    /projection|receipt|input|missing/u,
  );
}

export async function retained(root: string) {
  const snapshot = path.join(root, 'coverage/bun-unified/runs/fixture/snapshot');
  const files = ['_repository/test-context/AGENTS.md', '_repository/tooling/agent/fixture.ts'];

  for (const file of files) writeFixtureFile(snapshot, file, `retained ${file}\n`);

  const captured = await readQualityInputs(snapshot, files, 'snapshot');
  expect([...captured.keys()].sort()).toEqual([...files].sort());

  for (const file of files) expect(captured.get(file)?.toString()).toBe(`retained ${file}\n`);
  await fixture.expectRejected(() => readQualityInputs(snapshot, files), /outside admitted roots/u);

  for (const file of ['../escape', '_repository/test-context/.vida/config.json'])
    await fixture.expectRejected(
      () => readQualityInputs(snapshot, [file], 'snapshot'),
      /malformed|outside admitted roots/u,
    );
  const linked = path.join(snapshot, files[0]!);
  rmSync(linked);
  linkFixturePath(linked, path.dirname(path.join(snapshot, files[1]!)));
  await fixture.expectRejected(() => readQualityInputs(snapshot, files, 'snapshot'), /rejected/u);
}

export async function snapshot(root: string) {
  writeFixtureFile(root, 'package.json', JSON.stringify({ files: ['src/**', 'bin/**'], scripts: {} }));
  writeFixtureFile(root, 'tooling/quality-final.ts', 'fixture\n');
  const selected = ['tooling/quality-final.ts', 'package.json', 'tooling/quality-final.ts'];
  const bytes = await readQualityInputs(root, selected);
  expect([...bytes.keys()]).toEqual(['package.json', 'tooling/quality-final.ts']);
  expect(bytes.get('tooling/quality-final.ts')).toEqual(Buffer.from('fixture\n'));
  writeFixtureFile(root, 'tooling/quality-final.ts', 'changed live bytes\n');
  expect(bytes.get('tooling/quality-final.ts')).toEqual(Buffer.from('fixture\n'));
}

export async function boundedReads(root: string) {
  mkdirSync(path.join(root, 'tooling'));
  mkdirSync(path.join(root, 'src'));
  await fixture.expectRejected(() => readQualityInputs(root, ['tooling/missing.ts']), /missing/u);

  writeFixtureFile(root, 'tooling/target.ts', 'target\n');
  linkFixturePath(path.join(root, 'tooling/symlink.ts'), path.join(root, 'src'));
  await fixture.expectRejected(() => readQualityInputs(root, ['tooling/symlink.ts']), /rejected/u);

  linkSync(path.join(root, 'tooling/target.ts'), path.join(root, 'tooling/hardlink.ts'));
  await fixture.expectRejected(() => readQualityInputs(root, ['tooling/hardlink.ts']), /rejected|limit/u);

  await fixture.expectRejected(
    () => readQualityInputs(root, ['../outside-quality-input.ts']),
    /malformed|outside admitted roots/u,
  );

  writeFixtureFile(root, 'tooling/oversized.ts', Buffer.alloc(4 * 1024 * 1024 + 1));
  await fixture.expectRejected(() => readQualityInputs(root, ['tooling/oversized.ts']), /limit|rejected/u);
  await fixture.expectRejected(
    () =>
      readQualityInputs(
        root,
        Array.from({ length: 20_001 }, () => 'package.json'),
      ),
    /path limit/u,
  );
}

export async function aggregateBounds(root: string) {
  const helper = 'tests/contained-controller-fixture.ts';
  const module = Buffer.from('export const fixture = true;\n');
  writeFixtureFile(root, 'TESTING.md', '# Bound controller input\n');
  mkdirSync(path.join(root, 'docs'));
  const shared = Buffer.alloc(4 * 1024 * 1024);
  const byteBound = new Map<string, Buffer>([[helper, module]]);

  for (let index = 0; index < 31; index++) byteBound.set(`src/retained-${index}.ts`, shared);
  byteBound.set('src/remaining.ts', shared.subarray(module.byteLength));
  await fixture.expectRejected(
    () => captureRuntimeInputClosure(root, [helper], [], [], byteBound),
    /aggregate byte limit/u,
  );
  expect(byteBound.has('TESTING.md')).toBe(false);
  const pathBound = new Map<string, Buffer>([[helper, module]]);

  for (let index = 1; index < 20000; index++) pathBound.set(`src/retained-${index}.ts`, module);
  await fixture.expectRejected(() => captureRuntimeInputClosure(root, [helper], [], [], pathBound), /path limit/u);
  expect(pathBound.has('TESTING.md')).toBe(false);
}

export async function invalidPaths() {
  await fixture.expectRejected(
    () => readQualityInputs('/does-not-exist', ['package.json', '../outside']),
    /malformed|outside admitted roots/u,
  );
}

export async function malformed() {
  const selection = { coverage: [], mutation: [] };
  const absent = '/does-not-exist';
  await fixture.expectRejected(
    () => qualityInputProjections(absent, selection),
    /exactly coverage, mutation and guard/u,
  );

  for (const guard of [['../outside.mjs'], 'not-a-path-list'])
    await fixture.expectRejected(() => qualityInputProjections(absent, { ...selection, guard }), /malformed/u);
}
