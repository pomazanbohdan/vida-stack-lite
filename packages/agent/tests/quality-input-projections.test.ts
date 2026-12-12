import { afterEach, describe, expect, test } from 'bun:test';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { mutationToolInputs } from '../tooling/mutation-evidence.js';
import { orchestrationDeadline, remainingChildTimeoutMs } from '../tooling/quality-final.js';
import { expectRejection } from './helpers/expect-rejection.ts';
import { expectedJavascriptFiles } from '../tooling/maintained-source-inventory.ts';
import { captureSdkFormationInputs } from '../tooling/build-package.ts';
import {
  coverageInputs,
  executionImageQualityInputs,
  canonicalCapturedModulePath,
  capturedModuleAbsolutePath,
  capturedModuleInputs,
  captureRuntimeInputClosure,
  coverageToolInputs,
  repositoryToolingInputPrefix,
  type CoverageReviewGitChange,
  coverageReviewInputPaths,
  sdkFormationToolInputPaths,
  sdkFormationInputDigestsFromQualityCapture,
  sdkFormationInputsFromQualityCapture,
  restoreSdkFormationInputsFromQualityCapture,
  qualityFingerprint,
  qualityInputs,
  qualityInputProjections,
  readQualityInputs,
  testSelectionFingerprint,
} from '../tooling/bun-coverage-evidence.ts';

const temporaryRoots: string[] = [];

function fixtureRoot(repositoryLayout = false): string {
  const base = mkdtempSync(path.join(os.tmpdir(), 'quality-input-projections-'));
  temporaryRoots.push(base);
  const root = repositoryLayout ? path.join(base, 'packages/agent') : base;

  const write = (relative: string, contents = 'fixture\n'): void => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };

  write('package.json', JSON.stringify({ files: ['src/**', 'bin/**'], scripts: {} }));

  for (const source of [
    'src/host-state.ts',
    'src/lifecycle/lifecycle-state.ts',
    'src/orchestration/persistent-session-handoff.ts',
    'src/orchestration/session-handoff.ts',
    'src/runtime-kernel.ts',
  ])
    write(source, 'export const fixture = true;\n');
  write('bin/cli-metadata.ts', 'export const fixture = true;\n');
  write('tests/fixture.test.mjs', "test('inert fixture', () => {});\n");

  for (const file of [...coverageToolInputs, ...mutationToolInputs, 'tooling/quality-final.ts'])
    if (file !== 'package.json') write(file);
  write('schemas/fixture.schema.json', '{}\n');
  write('templates/fixture.template.yaml', 'fixture: true\n');
  write('instructions/fixture.md', 'fixture\n');

  return root;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function expectRejected(action: () => Promise<unknown>, expected: RegExp): Promise<void> {
  await expectRejection(Promise.resolve().then(action), expected);
}

describe('final quality deadlines', () => {
  test('carries one absolute deadline forward while reserving child cleanup', () => {
    const deadlineAt = orchestrationDeadline(100, 10_000);
    expect(deadlineAt).toBe(10_100);
    expect(remainingChildTimeoutMs(deadlineAt, 2_500, 5_000)).toBe(2_600);
    expect(remainingChildTimeoutMs(deadlineAt, 2_500, 9_000)).toBe(0);
    expect(remainingChildTimeoutMs(deadlineAt, 2_500, 10_100)).toBe(0);
  });

  test('rejects invalid deadline durations and cleanup reservations', () => {
    expect(() => orchestrationDeadline(10, 0)).toThrow(/deadline inputs/u);
    expect(() => remainingChildTimeoutMs(100, -1, 10)).toThrow(/deadline inputs/u);
    expect(() => remainingChildTimeoutMs(Number.POSITIVE_INFINITY, 0, 10)).toThrow(/deadline inputs/u);
  });
});

describe('final quality input projections', () => {
  const contextFiles = [
    'agent-runtime.config.v1.yaml',
    'AGENTS.md',
    'AGENT.sidecar.md',
    'docs/agent-instructions/documentation-policy.v1.json',
  ];

  test('admits only the four repository context inputs through canonical captured paths', () => {
    const root = path.resolve('/synthetic/repository/packages/agent');

    for (const file of contextFiles) {
      const actual = path.resolve(root, '../..', file);
      const logical = `_repository/test-context/${file}`;
      expect(canonicalCapturedModulePath(root, actual)).toBe(logical);
      expect(capturedModuleAbsolutePath(root, logical)).toBe(actual);
    }

    for (const file of ['.vida/config.json', '.agent/work/history.json', 'package.json', '../AGENTS.md'])
      expect(() => capturedModuleAbsolutePath(root, `_repository/test-context/${file}`)).toThrow();
    expect(canonicalCapturedModulePath(root, path.resolve(root, '../../.agent/work/history.json'))).toBeNull();
    expect(() =>
      capturedModuleAbsolutePath('/synthetic/other-package', '_repository/test-context/AGENTS.md'),
    ).toThrow();
  });

  test('binds configured context bytes into the existing tool projection and rejects missing inputs', async () => {
    const root = fixtureRoot(true);
    const repositoryRoot = path.resolve(root, '../..');
    writeFileSync(path.join(root, 'tests/configured-context.ts'), 'export const context = true;\n');
    writeFileSync(path.join(root, 'tests/fixture.test.mjs'), "import './configured-context.ts';\n");

    for (const file of contextFiles) {
      const absolute = path.join(repositoryRoot, file);
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, `captured ${file}\n`);
    }

    const selection = { coverage: [], mutation: [], guard: [] };
    const before = await qualityInputProjections(root, selection);

    for (const owner of [before.coverage, before.mutation, before.guard]) {
      for (const file of contextFiles) {
        const logical = `_repository/test-context/${file}`;
        expect(owner.tool_inputs).toContainEqual({
          path: logical,
          sha256: createHash('sha256').update(`captured ${file}\n`).digest('hex'),
        });
        expect(owner.input_bytes[logical]?.toString()).toBe(`captured ${file}\n`);
      }

      expect(owner.test_selection.tests).toEqual(['tests/fixture.test.mjs']);
    }

    writeFileSync(path.join(repositoryRoot, 'AGENTS.md'), 'changed context\n');
    const after = await qualityInputProjections(root, selection);
    expect(after.mutation.tool_fingerprint).not.toBe(before.mutation.tool_fingerprint);
    expect(after.mutation.source_fingerprint).toBe(before.mutation.source_fingerprint);
    expect(after.mutation.test_fingerprint).toBe(before.mutation.test_fingerprint);
    expect(before.mutation.input_bytes['_repository/test-context/AGENTS.md']?.toString()).toBe('captured AGENTS.md\n');
    rmSync(path.join(repositoryRoot, 'AGENT.sidecar.md'));
    await expectRejected(() => qualityInputProjections(root, selection), /missing|rejected/u);
  });

  test('captures the complete execution image beside the unchanged focused numeric selection', async () => {
    const root = fixtureRoot();

    const selection = {
      mode: 'focused-diagnostic' as const,
      contour: 'execution-image',
      sources: ['src/host-state.ts'],
      tests: ['tests/fixture.test.mjs'],
    };

    for (const [file, value] of [
      ['tsconfig.json', '{"compilerOptions":{"strict":true}}\n'],
      ['tsconfig.checked-js.json', '{"extends":"./bin/tsconfig.json"}\n'],
      ['bin/tsconfig.json', '{"extends":"../tsconfig.json"}\n'],
      ['tooling/quality-current.ts', 'export const quality = true;\n'],
      ['tooling/ts-only-source-gate.ts', 'export const sourceGate = true;\n'],
      ['bin/bun.ts', 'export const bun = true;\n'],
    ] as const) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, value);
    }

    const ordinary = await qualityInputs(root, [], selection);
    writeFileSync(path.join(root, 'tooling/build-package.ts'), 'export const compilerOnly = true;\n');
    const image = await executionImageQualityInputs(root, [], selection, ['tooling/build-package.ts']);
    expect(image.sources).toEqual(ordinary.sources);
    expect(image.source_fingerprint).toBe(ordinary.source_fingerprint);
    expect(image.test_inputs).toEqual(ordinary.test_inputs);
    expect(image.test_fingerprint).toBe(ordinary.test_fingerprint);
    expect(image.tests).toEqual(ordinary.tests);
    expect(image.test_selection).toEqual(ordinary.test_selection);
    expect(image.tool_fingerprint).toBe(createHash('sha256').update(JSON.stringify(image.tool_inputs)).digest('hex'));
    expect(image.tool_inputs.map(({ path: file }) => file)).toContain('src/lifecycle/lifecycle-state.ts');
    expect(image.tool_inputs.map(({ path: file }) => file)).toContain('bin/cli-metadata.ts');
    expect(image.tool_inputs.map(({ path: file }) => file)).not.toContain('src/host-state.ts');

    for (const file of [
      'tsconfig.json',
      'tsconfig.checked-js.json',
      'bin/tsconfig.json',
      'tooling/quality-current.ts',
      'tooling/ts-only-source-gate.ts',
      'bin/bun.ts',
    ]) {
      const bytes = image.input_bytes[file];
      expect(bytes).toBeDefined();
      expect(image.tool_inputs).toContainEqual({
        path: file,
        sha256: createHash('sha256').update(bytes!).digest('hex'),
      });
    }

    expect(ordinary.tool_inputs.map(({ path: file }) => file)).not.toContain('bin/tsconfig.json');
    expect(sdkFormationInputDigestsFromQualityCapture(image)).toBeNull();
    await expectRejected(() => restoreSdkFormationInputsFromQualityCapture(root, image, []), /non-SDK/u);
    await restoreSdkFormationInputsFromQualityCapture(root, image, null);
  });

  test('execution image capture keeps bounded missing and linked input denials', async () => {
    const missing = fixtureRoot();
    await expectRejected(
      () =>
        executionImageQualityInputs(missing, [], {
          mode: 'focused-diagnostic',
          contour: 'missing-image-config',
          sources: ['src/host-state.ts'],
          tests: ['tests/fixture.test.mjs'],
        }),
      /missing|rejected/u,
    );

    const linked = fixtureRoot();

    for (const file of [
      'tsconfig.checked-js.json',
      'bin/tsconfig.json',
      'tooling/quality-current.ts',
      'tooling/ts-only-source-gate.ts',
      'bin/bun.ts',
    ]) {
      const target = path.join(linked, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, 'fixture\n');
    }

    symlinkSync(path.join(linked, 'src/host-state.ts'), path.join(linked, 'tsconfig.json'));
    await expectRejected(
      () =>
        executionImageQualityInputs(linked, [], {
          mode: 'focused-diagnostic',
          contour: 'linked-image-config',
          sources: ['src/host-state.ts'],
          tests: ['tests/fixture.test.mjs'],
        }),
      /link|regular file|rejected/u,
    );
  });

  test('restores the exact SDK formation snapshot from image path and digest rows', async () => {
    const root = fixtureRoot();

    const write = (file: string, contents: string | Buffer): void => {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, contents);
    };

    write('tests/sdk-package-compatibility.test.ts', "test('sdk fixture', () => {});\n");
    write('package.json', JSON.stringify({ version: '1.2.3', files: ['src/**', 'bin/**'], engines: { node: '24.x' } }));
    write('bun.lock', 'fixture lock\n');
    write('.bun-version', `${Bun.version}\n`);
    write('bunfig.toml', '[install]\n');
    write('tooling/build-package.ts', 'export const fixture = true;\n');

    for (const file of [
      'tsconfig.json',
      'tsconfig.checked-js.json',
      'bin/tsconfig.json',
      'tooling/quality-current.ts',
      'tooling/ts-only-source-gate.ts',
      'bin/bun.ts',
    ])
      write(file, '{}\n');
    const sdkInputs = await captureSdkFormationInputs(root);

    const outputRows = expectedJavascriptFiles.map((member) => {
      const file = `dist/src/${member}`;
      const bytes = Buffer.from('export const fixture = true;\n');
      write(file, bytes);

      return { path: file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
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
          sha256: createHash('sha256').update(bytes).digest('hex'),
        })),
        outputs: outputRows,
        virtual_runtime_entry: { path: 'src/runtime.ts', sha256: 'a'.repeat(64) },
        dependency_custody:
          'External node_modules is linked; selected manifest and frozen lock are captured, dependency bytes are outside snapshot custody.',
      }),
    );

    const image = await executionImageQualityInputs(root, [], {
      mode: 'focused-diagnostic',
      contour: 'sdk-image-roundtrip',
      sources: ['src/host-state.ts'],
      tests: ['tests/sdk-package-compatibility.test.ts'],
    });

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
    await expectRejected(
      () =>
        restoreSdkFormationInputsFromQualityCapture(
          root,
          { ...rehydrated, test_selection: { mode: 'published-baseline-bun-native', tests: image.tests } },
          rows,
        ),
      /non-SDK/u,
    );
    await expectRejected(
      () =>
        restoreSdkFormationInputsFromQualityCapture(
          root,
          { ...image, input_bytes: rehydrated.input_bytes },
          rows?.slice(1) ?? null,
        ),
      /projection|receipt|input|missing/u,
    );
  });

  test('reads logical repository inputs from their retained snapshot without live checkout resolution', async () => {
    const root = fixtureRoot(true);
    const snapshot = path.join(root, 'coverage/bun-unified/runs/fixture/snapshot');
    const files = ['_repository/test-context/AGENTS.md', '_repository/tooling/agent/fixture.ts'];

    for (const file of files) {
      const absolute = path.join(snapshot, file);
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, `retained ${file}\n`);
    }

    const captured = await readQualityInputs(snapshot, files, 'snapshot');
    expect([...captured.keys()].sort()).toEqual([...files].sort());

    for (const file of files) expect(captured.get(file)?.toString()).toBe(`retained ${file}\n`);
    await expectRejected(() => readQualityInputs(snapshot, files), /outside admitted roots/u);

    for (const file of ['../escape', '_repository/test-context/.vida/config.json'])
      await expectRejected(() => readQualityInputs(snapshot, [file], 'snapshot'), /malformed|outside admitted roots/u);
    const linked = path.join(snapshot, files[0]!);
    rmSync(linked);
    symlinkSync(path.join(snapshot, files[1]!), linked);
    await expectRejected(() => readQualityInputs(snapshot, files, 'snapshot'), /rejected/u);
  });

  test('review input delta discovers helpers and owned SDK inputs without selecting helper files as tests', () => {
    const anchor = {
      sources: [{ path: 'src/current.ts', sha256: 'a'.repeat(64) }],
      test_inputs: [{ path: 'tests/sdk-package-compatibility.test.ts', sha256: 'b'.repeat(64) }],
      tool_inputs: [{ path: 'tooling/bun-coverage-evidence.ts', sha256: 'c'.repeat(64) }],
      test_selection: { mode: 'full-current-test-set' as const, tests: ['tests/sdk-package-compatibility.test.ts'] },
    };

    const currentSelection = {
      mode: 'full-current-test-set' as const,
      tests: ['tests/sdk-package-compatibility.test.ts', 'tests/new-case.test.ts'],
    };

    const current = {
      sources: anchor.sources,
      test_inputs: [
        ...anchor.test_inputs,
        { path: 'tests/helpers/new-fixture.ts', sha256: 'd'.repeat(64) },
        { path: 'tests/new-case.test.ts', sha256: 'e'.repeat(64) },
      ],
      tool_inputs: [
        ...anchor.tool_inputs,
        ...[...new Set([...coverageToolInputs, ...sdkFormationToolInputPaths('current', currentSelection)])].map(
          (file) => ({ path: file, sha256: 'f'.repeat(64) }),
        ),
      ],
      test_selection: currentSelection,
    };

    const changes: CoverageReviewGitChange[] = [
      { status: 'A', path: 'tests/helpers/new-fixture.ts' },
      { status: 'A', path: 'tests/new-case.test.ts' },
      { status: 'M', path: 'src/current.ts' },
    ];

    const discovered = coverageReviewInputPaths(anchor, changes, current);
    expect(discovered).toMatchObject({
      added_tests: ['tests/helpers/new-fixture.ts', 'tests/new-case.test.ts'],
      selected_tests: ['tests/sdk-package-compatibility.test.ts', 'tests/new-case.test.ts'],
    });

    for (const file of [
      'tooling/coverage-run-outcome.ts',
      'tsconfig.json',
      'dist/sdk-formation.json',
      ...expectedJavascriptFiles.map((file) => 'dist/src/' + file),
    ])
      expect(discovered.added_tools).toContain(file);

    for (const file of [
      'src/current.ts',
      'tests/helpers/new-fixture.ts',
      'tests/new-case.test.ts',
      'dist/sdk-formation.json',
    ])
      expect(discovered.refresh_paths).toContain(file);
  });

  test('review input reconciliation applies typed A/M/D/R changes to every owner inventory', () => {
    const anchor = {
      sources: [
        { path: 'src/modified.ts', sha256: 'a'.repeat(64) },
        { path: 'src/deleted.ts', sha256: 'b'.repeat(64) },
        { path: 'src/renamed-old.ts', sha256: 'c'.repeat(64) },
      ],
      test_inputs: [
        { path: 'tests/modified.test.ts', sha256: 'd'.repeat(64) },
        { path: 'tests/deleted.test.ts', sha256: 'e'.repeat(64) },
        { path: 'tests/renamed-old.test.ts', sha256: 'f'.repeat(64) },
        { path: 'tests/helpers/old-helper.ts', sha256: '1'.repeat(64) },
      ],
      tool_inputs: [
        { path: 'schemas/modified.schema.json', sha256: '2'.repeat(64) },
        { path: 'schemas/deleted.schema.json', sha256: '3'.repeat(64) },
        { path: 'schemas/renamed-old.schema.json', sha256: '4'.repeat(64) },
        { path: 'templates/old-template.yaml', sha256: '5'.repeat(64) },
        { path: 'tooling/modified-runtime.ts', sha256: '6'.repeat(64) },
        { path: 'tooling/deleted-runtime.ts', sha256: '7'.repeat(64) },
        { path: 'tooling/renamed-old-runtime.ts', sha256: '8'.repeat(64) },
      ],
      test_selection: {
        mode: 'full-current-test-set' as const,
        tests: ['tests/deleted.test.ts', 'tests/modified.test.ts', 'tests/renamed-old.test.ts'],
      },
    };

    const current = {
      sources: [
        { path: 'src/added.ts', sha256: '9'.repeat(64) },
        { path: 'src/modified.ts', sha256: 'a'.repeat(64) },
        { path: 'src/renamed-new.ts', sha256: 'b'.repeat(64) },
      ],
      test_inputs: [
        { path: 'tests/added.test.ts', sha256: 'c'.repeat(64) },
        { path: 'tests/helpers/new-helper.ts', sha256: 'd'.repeat(64) },
        { path: 'tests/modified.test.ts', sha256: 'e'.repeat(64) },
        { path: 'tests/renamed-new.test.ts', sha256: 'f'.repeat(64) },
      ],
      tool_inputs: [
        { path: 'schemas/added.schema.json', sha256: '1'.repeat(64) },
        { path: 'schemas/modified.schema.json', sha256: '2'.repeat(64) },
        { path: 'schemas/renamed-new.schema.json', sha256: '3'.repeat(64) },
        { path: 'templates/new-template.yaml', sha256: '4'.repeat(64) },
        { path: 'tooling/added-runtime.ts', sha256: '5'.repeat(64) },
        { path: 'tooling/modified-runtime.ts', sha256: '6'.repeat(64) },
        { path: 'tooling/renamed-new-runtime.ts', sha256: '7'.repeat(64) },
      ],
      test_selection: {
        mode: 'full-current-test-set' as const,
        tests: ['tests/added.test.ts', 'tests/modified.test.ts', 'tests/renamed-new.test.ts'],
      },
    };

    const changes = [
      { status: 'A' as const, path: 'src/added.ts' },
      { status: 'M' as const, path: 'src/modified.ts' },
      { status: 'D' as const, path: 'src/deleted.ts' },
      { status: 'R' as const, old_path: 'src/renamed-old.ts', path: 'src/renamed-new.ts' },
      { status: 'A' as const, path: 'tests/added.test.ts' },
      { status: 'A' as const, path: 'tests/helpers/new-helper.ts' },
      { status: 'M' as const, path: 'tests/modified.test.ts' },
      { status: 'D' as const, path: 'tests/deleted.test.ts' },
      { status: 'D' as const, path: 'tests/helpers/old-helper.ts' },
      {
        status: 'R' as const,
        old_path: 'tests/renamed-old.test.ts',
        path: 'tests/renamed-new.test.ts',
      },
      { status: 'A' as const, path: 'schemas/added.schema.json' },
      { status: 'M' as const, path: 'schemas/modified.schema.json' },
      { status: 'D' as const, path: 'schemas/deleted.schema.json' },
      {
        status: 'R' as const,
        old_path: 'schemas/renamed-old.schema.json',
        path: 'schemas/renamed-new.schema.json',
      },
      { status: 'A' as const, path: 'templates/new-template.yaml' },
      { status: 'D' as const, path: 'templates/old-template.yaml' },
      { status: 'A' as const, path: 'tooling/added-runtime.ts' },
      { status: 'M' as const, path: 'tooling/modified-runtime.ts' },
      { status: 'D' as const, path: 'tooling/deleted-runtime.ts' },
      {
        status: 'R' as const,
        old_path: 'tooling/renamed-old-runtime.ts',
        path: 'tooling/renamed-new-runtime.ts',
      },
    ];

    const reconciled = coverageReviewInputPaths(anchor, changes, current);
    expect(reconciled.sources.map(({ path: file }) => file)).toEqual([
      'src/added.ts',
      'src/modified.ts',
      'src/renamed-new.ts',
    ]);
    expect(reconciled.test_inputs.map(({ path: file }) => file)).toEqual([
      'tests/added.test.ts',
      'tests/helpers/new-helper.ts',
      'tests/modified.test.ts',
      'tests/renamed-new.test.ts',
    ]);
    expect(reconciled.tool_inputs.map(({ path: file }) => file)).toEqual([
      'schemas/added.schema.json',
      'schemas/modified.schema.json',
      'schemas/renamed-new.schema.json',
      'templates/new-template.yaml',
      'tooling/added-runtime.ts',
      'tooling/modified-runtime.ts',
      'tooling/renamed-new-runtime.ts',
    ]);
    expect(reconciled.selected_tests).toEqual([
      'tests/added.test.ts',
      'tests/modified.test.ts',
      'tests/renamed-new.test.ts',
    ]);
    expect(reconciled.refresh_paths).toEqual(
      [
        'schemas/added.schema.json',
        'schemas/modified.schema.json',
        'schemas/renamed-new.schema.json',
        'src/added.ts',
        'src/modified.ts',
        'src/renamed-new.ts',
        'templates/new-template.yaml',
        'tests/added.test.ts',
        'tests/helpers/new-helper.ts',
        'tests/modified.test.ts',
        'tests/renamed-new.test.ts',
        'tooling/added-runtime.ts',
        'tooling/modified-runtime.ts',
        'tooling/renamed-new-runtime.ts',
      ].sort(),
    );
    expect(reconciled.removed_paths).toEqual([
      'schemas/deleted.schema.json',
      'schemas/renamed-old.schema.json',
      'src/deleted.ts',
      'src/renamed-old.ts',
      'templates/old-template.yaml',
      'tests/deleted.test.ts',
      'tests/helpers/old-helper.ts',
      'tests/renamed-old.test.ts',
      'tooling/deleted-runtime.ts',
      'tooling/renamed-old-runtime.ts',
    ]);
    expect(reconciled.renamed_paths).toEqual([
      { old_path: 'schemas/renamed-old.schema.json', new_path: 'schemas/renamed-new.schema.json' },
      { old_path: 'src/renamed-old.ts', new_path: 'src/renamed-new.ts' },
      { old_path: 'tests/renamed-old.test.ts', new_path: 'tests/renamed-new.test.ts' },
      { old_path: 'tooling/renamed-old-runtime.ts', new_path: 'tooling/renamed-new-runtime.ts' },
    ]);
  });

  test('review refreshes captured SDK outputs whose bound digests changed without Git path records', () => {
    const anchor = {
      sources: [],
      test_inputs: [],
      tool_inputs: [
        { path: 'dist/sdk-formation.json', sha256: 'a'.repeat(64) },
        { path: 'dist/src/index.js', sha256: 'b'.repeat(64) },
        { path: 'dist/src/runtime.js', sha256: 'c'.repeat(64) },
      ],
      test_selection: { mode: 'full-current-test-set' as const, tests: ['tests/sdk-package-compatibility.test.ts'] },
    };

    const current = {
      sources: [],
      test_inputs: [],
      tool_inputs: [
        { path: 'dist/sdk-formation.json', sha256: 'd'.repeat(64) },
        { path: 'dist/src/index.js', sha256: 'e'.repeat(64) },
        { path: 'dist/src/runtime.js', sha256: 'c'.repeat(64) },
      ],
      test_selection: { mode: 'full-current-test-set' as const, tests: ['tests/sdk-package-compatibility.test.ts'] },
    };

    const result = coverageReviewInputPaths(anchor, [], current);

    expect(result.refresh_paths).toEqual(['dist/sdk-formation.json', 'dist/src/index.js']);
  });

  test('review input discovery shares the current SDK artifact inventory and excludes inert or historical selections', () => {
    expect(
      sdkFormationToolInputPaths('current', {
        mode: 'full-current-test-set',
        tests: ['tests/sdk-package-compatibility.test.ts'],
      }),
    ).toEqual([
      'tooling/build-package.ts',
      'tsconfig.json',
      'dist/sdk-formation.json',
      ...expectedJavascriptFiles.map((file) => 'dist/src/' + file),
    ]);
    expect(sdkFormationToolInputPaths('current', { mode: 'full-current-test-set', tests: [] })).toEqual([]);
    expect(
      sdkFormationToolInputPaths('current', {
        mode: 'full-current-test-set',
        tests: ['tests/configured-workflow.test.ts'],
      }),
    ).toEqual([]);
    expect(
      sdkFormationToolInputPaths('published-baseline-bun-native', {
        mode: 'published-baseline-bun-native',
        tests: ['tests/sdk-package-compatibility.test.ts'],
      }),
    ).toEqual([]);
  });

  test('review input discovery rejects historical anchors and deduplicates current additions', () => {
    expect(() =>
      coverageReviewInputPaths(
        {
          sources: [],
          test_inputs: [],
          tool_inputs: [],
          test_selection: { mode: 'published-baseline-bun-native', tests: [] },
        },
        [],
        {
          sources: [],
          test_inputs: [],
          tool_inputs: [],
          test_selection: { mode: 'published-baseline-bun-native', tests: [] },
        },
      ),
    ).toThrow('requires a current test selection');

    const anchor = {
      sources: [],
      test_inputs: [{ path: 'tests/old.test.ts', sha256: 'a'.repeat(64) }],
      tool_inputs: coverageToolInputs.map((file) => ({ path: file, sha256: 'b'.repeat(64) })),
      test_selection: { mode: 'full-current-test-set' as const, tests: ['tests/old.test.ts'] },
    };

    const current = {
      ...anchor,
      test_inputs: [...anchor.test_inputs, { path: 'tests/new.test.ts', sha256: 'c'.repeat(64) }],
      test_selection: { mode: 'full-current-test-set' as const, tests: ['tests/new.test.ts', 'tests/old.test.ts'] },
    };

    const changes: CoverageReviewGitChange[] = [
      { status: 'A', path: 'tests/new.test.ts' },
      { status: 'M', path: 'tests/old.test.ts' },
      { status: 'M', path: 'README.md' },
    ];

    const result = coverageReviewInputPaths(anchor, changes, current);
    expect(result.added_tests).toEqual(['tests/new.test.ts']);
    expect(result.added_tools).toEqual([]);
    expect(result.selected_tests).toEqual(['tests/new.test.ts', 'tests/old.test.ts']);
    expect(result.refresh_paths).toEqual(['tests/new.test.ts', 'tests/old.test.ts']);
  });

  test('captures explicit package bytes once per canonical sorted path and retains the snapshot', async () => {
    const root = fixtureRoot();
    const selected = ['tooling/quality-final.ts', 'package.json', 'tooling/quality-final.ts'];
    const bytes = await readQualityInputs(root, selected);
    expect([...bytes.keys()]).toEqual(['package.json', 'tooling/quality-final.ts']);
    expect(bytes.get('tooling/quality-final.ts')).toEqual(Buffer.from('fixture\n'));
    writeFileSync(path.join(root, 'tooling/quality-final.ts'), 'changed live bytes\n');
    expect(bytes.get('tooling/quality-final.ts')).toEqual(Buffer.from('fixture\n'));
  });

  test('rejects all invalid explicit paths before reading valid package paths', async () => {
    await expectRejected(
      () => readQualityInputs('/does-not-exist', ['package.json', '../outside']),
      /malformed|outside admitted roots/u,
    );
  });

  test('fails closed for missing files, links, hardlinks, escapes and bounded input limits', async () => {
    const root = fixtureRoot();
    await expectRejected(() => readQualityInputs(root, ['tooling/missing.ts']), /missing/u);

    writeFileSync(path.join(root, 'tooling/target.ts'), 'target\n');
    symlinkSync(path.join(root, 'tooling/target.ts'), path.join(root, 'tooling/symlink.ts'));
    await expectRejected(() => readQualityInputs(root, ['tooling/symlink.ts']), /rejected/u);

    linkSync(path.join(root, 'tooling/target.ts'), path.join(root, 'tooling/hardlink.ts'));
    await expectRejected(() => readQualityInputs(root, ['tooling/hardlink.ts']), /rejected|limit/u);

    await expectRejected(
      () => readQualityInputs(root, ['../outside-quality-input.ts']),
      /malformed|outside admitted roots/u,
    );

    writeFileSync(path.join(root, 'tooling/oversized.ts'), Buffer.alloc(4 * 1024 * 1024 + 1));
    await expectRejected(() => readQualityInputs(root, ['tooling/oversized.ts']), /limit|rejected/u);
    await expectRejected(
      () =>
        readQualityInputs(
          root,
          Array.from({ length: 20_001 }, () => 'package.json'),
        ),
      /path limit/u,
    );
  });

  test('excludes declaration suffixes from runtime modules regardless of basename', () => {
    const declarationPaths = ['word', 'edge-name', 'nested.name', 'їм’я'].flatMap((name) =>
      ['ts', 'mts', 'cts'].map((extension) => `tooling/${name}.d.${extension}`),
    );

    const runtimePaths = [
      'src/run.ts',
      'tests/edge-name.test.ts',
      'tooling/helper.mts',
      'schemas/input.json',
      'assets/probe.svg',
    ];

    const entries = (paths: string[]) => paths.map((file) => ({ path: file, sha256: '0'.repeat(64) }));

    const inputs = {
      sources: entries(runtimePaths.slice(0, 1)),
      test_inputs: entries(runtimePaths.slice(1, 2)),
      tool_inputs: entries([...declarationPaths, ...runtimePaths.slice(2), 'tooling/no-extension']),
    };

    expect(capturedModuleInputs(inputs)).toEqual(
      entries(runtimePaths).sort((left, right) => left.path.localeCompare(right.path)),
    );
    expect(inputs.tool_inputs.map(({ path: file }) => file)).toEqual([
      ...declarationPaths,
      ...runtimePaths.slice(2),
      'tooling/no-extension',
    ]);
  });

  test('projects disjoint measured Source and tool inputs from one shared guard capture', async () => {
    const root = fixtureRoot();

    const projections = await qualityInputProjections(root, {
      coverage: ['tooling/coverage-gate.ts'],
      mutation: [...mutationToolInputs, ...coverageToolInputs, ...mutationToolInputs],
      guard: [...mutationToolInputs, 'tooling/quality-final.ts'],
    });

    for (const name of ['coverage', 'mutation', 'guard'] as const)
      expect(projections[name].sources.map(({ path: file }) => file)).toContain('bin/cli-metadata.ts');
    const contractPaths = ['schemas/fixture.schema.json', 'templates/fixture.template.yaml', 'instructions/fixture.md'];

    const expectedPaths = {
      coverage: [...new Set([...coverageToolInputs, 'tooling/coverage-gate.ts', ...contractPaths])].sort(),
      mutation: [...new Set([...coverageToolInputs, ...mutationToolInputs, ...contractPaths])].sort(),
      guard: [
        ...new Set([...coverageToolInputs, ...mutationToolInputs, 'tooling/quality-final.ts', ...contractPaths]),
      ].sort(),
    };

    for (const name of ['coverage', 'mutation', 'guard'] as const) {
      const numericSources = new Set(projections[name].sources.map(({ path: file }) => file));
      expect(qualityFingerprint(projections[name])).toMatch(/^[0-9a-f]{64}$/u);
      expect(projections[name].source_fingerprint).toMatch(/^[0-9a-f]{64}$/u);
      expect(projections[name].test_fingerprint).toMatch(/^[0-9a-f]{64}$/u);
      expect(projections[name].tool_inputs.map(({ path: file }) => file)).toEqual(
        expectedPaths[name].filter((file) => !numericSources.has(file)),
      );
      expect(projections[name].tool_inputs.map(({ path: file }) => file)).toContain('tooling/bun-coverage-evidence.ts');
      expect(projections[name].module_inputs.some(({ path: file }) => /\.d\.(?:ts|mts|cts)$/u.test(file))).toBe(false);
      expect(new Set(projections[name].tool_inputs.map(({ path: file }) => file)).size).toBe(
        projections[name].tool_inputs.length,
      );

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
  });

  test('captures selected tests’ transitive maintained tooling imports from one byte snapshot', async () => {
    const root = fixtureRoot();
    writeFileSync(
      path.join(root, 'tests/fixture.test.mjs'),
      "import { first } from '../tooling/discovered-runtime.ts';\ntest('captured dependency', () => expect(first).toBe(true));\n",
    );
    writeFileSync(
      path.join(root, 'tooling/discovered-runtime.ts'),
      "import { second } from './discovered-leaf.ts';\nexport const first = second;\n",
    );
    writeFileSync(path.join(root, 'tooling/discovered-leaf.ts'), 'export const second = true;\n');

    const projections = await qualityInputProjections(root, {
      coverage: [],
      mutation: [],
      guard: [],
    });

    for (const name of ['coverage', 'mutation', 'guard'] as const) {
      expect(projections[name].tool_inputs.map(({ path: file }) => file)).toContain('tooling/discovered-runtime.ts');
      expect(projections[name].tool_inputs.map(({ path: file }) => file)).toContain('tooling/discovered-leaf.ts');
      expect(projections[name].module_inputs.map(({ path: file }) => file)).toContain('tooling/discovered-leaf.ts');
    }

    expect(projections.coverage.input_bytes['tooling/discovered-leaf.ts']).toBe(
      projections.mutation.input_bytes['tooling/discovered-leaf.ts'],
    );
    expect(projections.mutation.input_bytes['tooling/discovered-leaf.ts']).toBe(
      projections.guard.input_bytes['tooling/discovered-leaf.ts'],
    );
  });

  test('captures the focused installer subprocess and its protected inputs', async () => {
    const root = fixtureRoot();
    const source = 'bin/install.ts';
    const testFile = 'tests/install-toolchain.test.ts';
    const dispatcher = 'bin/vida-agent.ts';
    const dependency = 'bin/installer-dispatch.ts';
    const protectedInit = 'bin/init.ts';
    const initWorker = 'bin/unvisited-init-worker.ts';
    const unrelated = 'bin/unrelated.ts';
    writeFileSync(path.join(root, 'bin/bun.ts'), 'export const bun = true;\n');
    writeFileSync(path.join(root, protectedInit), "import './unvisited-init-worker.ts';\n");
    writeFileSync(path.join(root, initWorker), 'export const unused = true;\n');
    writeFileSync(path.join(root, source), 'export const install = true;\n');
    writeFileSync(
      path.join(root, testFile),
      "test('child dispatcher', () => new URL('../bin/vida-agent.ts', import.meta.url));\n",
    );
    writeFileSync(
      path.join(root, dispatcher),
      "import { dispatch } from './installer-dispatch.ts';\nexport const dispatcher = dispatch;\n",
    );
    writeFileSync(path.join(root, dependency), 'export const dispatch = true;\n');
    writeFileSync(path.join(root, unrelated), 'export const unused = true;\n');

    const inputs = await qualityInputs(root, [], {
      mode: 'focused-diagnostic',
      contour: 'bun-cli-installer',
      sources: [source],
      tests: [testFile],
    });

    expect(inputs.sources.map(({ path: file }) => file)).toEqual([source]);
    expect(inputs.tests).toEqual([testFile]);

    for (const file of [dispatcher, dependency, protectedInit]) {
      const sha256 = createHash('sha256')
        .update(readFileSync(path.join(root, file)))
        .digest('hex');

      expect(inputs.tool_inputs).toContainEqual({ path: file, sha256 });
      expect(inputs.module_inputs).toContainEqual({ path: file, sha256 });
    }

    expect(inputs.input_bytes[unrelated]).toBeUndefined();
    expect(inputs.input_bytes[initWorker]).toBeUndefined();
  });

  test('binds scheduler bytes into every quality projection and retains the previous snapshot after drift', async () => {
    const root = fixtureRoot();
    const selection = { coverage: [], mutation: [], guard: [] };
    const before = await qualityInputProjections(root, selection);
    const planner = 'tooling/coverage-shard-plan.ts';
    writeFileSync(path.join(root, planner), 'export const schedulerRevision = 2;\n');
    const after = await qualityInputProjections(root, selection);

    for (const kind of ['coverage', 'mutation', 'guard'] as const) {
      expect(before[kind].tool_inputs.map(({ path: file }) => file)).toContain(planner);
      expect(before[kind].input_bytes[planner]).toEqual(Buffer.from('fixture\n'));
      expect(after[kind].input_bytes[planner]).toEqual(Buffer.from('export const schedulerRevision = 2;\n'));
      expect(after[kind].source_fingerprint).toBe(before[kind].source_fingerprint);
      expect(after[kind].test_fingerprint).toBe(before[kind].test_fingerprint);
      expect(after[kind].tool_fingerprint).not.toBe(before[kind].tool_fingerprint);
      expect(qualityFingerprint(after[kind])).not.toBe(qualityFingerprint(before[kind]));
    }
  });

  test('binds the copied mutation assertion context into the mutation tool fingerprint', async () => {
    const root = fixtureRoot();
    const selection = { coverage: [], mutation: [...mutationToolInputs], guard: [] };
    const before = await qualityInputProjections(root, selection);
    const context = 'tooling/mutation-assertion-context.ts';
    expect(mutationToolInputs).toContain(context);
    expect(before.mutation.tool_inputs.map(({ path: file }) => file)).toContain(context);

    writeFileSync(path.join(root, context), 'export const fixtureRevision = 2;\n');
    const after = await qualityInputProjections(root, selection);

    expect(after.mutation.input_bytes[context]).toEqual(Buffer.from('export const fixtureRevision = 2;\n'));
    expect(after.mutation.source_fingerprint).toBe(before.mutation.source_fingerprint);
    expect(after.mutation.test_fingerprint).toBe(before.mutation.test_fingerprint);
    expect(after.mutation.tool_fingerprint).not.toBe(before.mutation.tool_fingerprint);
    expect(qualityFingerprint(after.mutation)).not.toBe(qualityFingerprint(before.mutation));
  });

  test('admits captured package metadata and a named package-root developer config only', async () => {
    const root = fixtureRoot();
    writeFileSync(
      path.join(root, 'tests/fixture.test.mjs'),
      "import manifest from '../package.json' with { type: 'json' };\nimport config from '../stryker.config.ts';\nvoid manifest; void config;\n",
    );
    writeFileSync(
      path.join(root, 'stryker.config.ts'),
      "import { helper } from './tooling/stryker-helper.ts';\nexport default helper;\n",
    );
    writeFileSync(path.join(root, 'tooling/stryker-helper.ts'), 'export const helper = true;\n');

    const { guard } = await qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });
    expect(guard.tool_inputs.map(({ path: file }) => file)).toContain('package.json');
    expect(guard.tool_inputs.map(({ path: file }) => file)).toContain('stryker.config.ts');
    expect(guard.tool_inputs.map(({ path: file }) => file)).toContain('tooling/stryker-helper.ts');
    expect(guard.sources.map(({ path: file }) => file)).not.toContain('stryker.config.ts');
    expect(guard.input_bytes['package.json']).toBeDefined();

    const unrelatedRootInput = fixtureRoot();
    writeFileSync(path.join(unrelatedRootInput, 'secret.json'), '{"secret": true}\n');
    writeFileSync(path.join(unrelatedRootInput, 'tests/fixture.test.mjs'), "import '../secret.json';\n");
    await expectRejected(
      () => qualityInputProjections(unrelatedRootInput, { coverage: [], mutation: [], guard: [] }),
      /outside admitted package roots/u,
    );
  });

  test.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ] as const)('scans CLI imports after a hashbang while preserving captured %s bytes', async (_label, lineEnding) => {
    const root = fixtureRoot();

    const cliBytes = Buffer.from(
      `#!/usr/bin/env node${lineEnding}import { leaf } from '../tooling/hashbang-leaf.ts';${lineEnding}export { leaf };${lineEnding}`,
    );

    writeFileSync(path.join(root, 'tests/fixture.test.mjs'), "import '../bin/vida-agent.ts';\n");
    writeFileSync(path.join(root, 'bin/vida-agent.ts'), cliBytes);
    writeFileSync(path.join(root, 'tooling/hashbang-leaf.ts'), 'export const leaf = true;\n');

    const projections = await qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });

    for (const name of ['coverage', 'mutation', 'guard'] as const) {
      const inputs = projections[name];
      const cli = inputs.sources.find(({ path: file }) => file === 'bin/vida-agent.ts');
      const leaf = inputs.tool_inputs.find(({ path: file }) => file === 'tooling/hashbang-leaf.ts');
      expect(cli).toBeDefined();
      expect(leaf).toBeDefined();
      expect(inputs.input_bytes['bin/vida-agent.ts']).toEqual(cliBytes);
      expect(cli?.sha256).toBe(createHash('sha256').update(cliBytes).digest('hex'));
      expect(inputs.module_inputs.map(({ path: file }) => file)).toContain('tooling/hashbang-leaf.ts');
    }

    expect(projections.coverage.input_bytes['bin/vida-agent.ts']).toBe(
      projections.mutation.input_bytes['bin/vida-agent.ts'],
    );
    expect(projections.mutation.input_bytes['bin/vida-agent.ts']).toBe(
      projections.guard.input_bytes['bin/vida-agent.ts'],
    );
  });

  test('captures the exact repository tooling subtree and canonicalizes imports back into the package', async () => {
    const repository = mkdtempSync(path.join(os.tmpdir(), 'quality-repository-tooling-'));
    temporaryRoots.push(repository);
    const root = path.join(repository, 'packages/agent');

    const write = (relative: string, contents = 'fixture\n'): void => {
      const file = path.join(root, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, contents);
    };

    write('package.json', JSON.stringify({ files: ['src/**', 'bin/**'], scripts: {} }));

    for (const source of [
      'src/host-state.ts',
      'src/lifecycle/lifecycle-state.ts',
      'src/orchestration/persistent-session-handoff.ts',
      'src/orchestration/session-handoff.ts',
      'src/runtime-kernel.ts',
    ])
      write(source, 'export const fixture = true;\n');
    write('bin/cli-metadata.ts', 'export const fixture = true;\n');
    write(
      'tests/fixture.test.mjs',
      "import { assurance } from '../../../tooling/agent/release-assurance.ts';\ntest('repository tool', () => expect(assurance).toBe(true));\n",
    );

    for (const file of [...coverageToolInputs, ...mutationToolInputs, 'tooling/quality-final.ts'])
      if (file !== 'package.json') write(file);
    write('schemas/fixture.schema.json', '{}\n');
    write('templates/fixture.template.yaml', 'fixture: true\n');
    write('instructions/fixture.md', 'fixture\n');
    const repositoryTool = path.join(repository, 'tooling/agent/release-assurance.ts');
    mkdirSync(path.dirname(repositoryTool), { recursive: true });
    writeFileSync(
      repositoryTool,
      "import { fixture } from '../../packages/agent/src/host-state.ts';\nexport const assurance = fixture;\n",
    );
    const computedPathAdapter = path.join(repository, 'tooling/agent/release-local.ts');
    const computedPathAdapterBytes = Buffer.from('export const releaseLocal = true;\n');
    writeFileSync(computedPathAdapter, computedPathAdapterBytes);

    const projections = await qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });

    for (const name of ['coverage', 'mutation', 'guard'] as const) {
      expect(projections[name].tool_inputs.map(({ path: file }) => file)).toContain(
        '_repository/tooling/agent/release-assurance.ts',
      );
      expect(projections[name].tool_inputs).toContainEqual({
        path: '_repository/tooling/agent/release-local.ts',
        sha256: createHash('sha256').update(computedPathAdapterBytes).digest('hex'),
      });
      expect(projections[name].input_bytes['_repository/tooling/agent/release-local.ts']).toEqual(
        computedPathAdapterBytes,
      );
      expect(projections[name].sources.map(({ path: file }) => file)).toContain('src/host-state.ts');
      expect(projections[name].sources.filter(({ path: file }) => file === 'src/host-state.ts')).toHaveLength(1);
      expect(projections[name].tool_inputs.map(({ path: file }) => file)).not.toContain('src/host-state.ts');
      expect(projections[name].input_bytes['src/host-state.ts']).toBe(
        projections.coverage.input_bytes['src/host-state.ts'],
      );
    }
  });

  test('rejects a sibling repository subtree import outside captured repository tooling', async () => {
    const repository = mkdtempSync(path.join(os.tmpdir(), 'quality-repository-sibling-'));
    temporaryRoots.push(repository);
    const root = path.join(repository, 'packages/agent');
    const packageFixture = fixtureRoot();

    for (const source of [
      'package.json',
      'src/host-state.ts',
      'src/lifecycle/lifecycle-state.ts',
      'src/orchestration/persistent-session-handoff.ts',
      'src/orchestration/session-handoff.ts',
      'src/runtime-kernel.ts',
      'bin/cli-metadata.ts',
      'tests/fixture.test.mjs',
      ...coverageToolInputs,
      ...mutationToolInputs,
      'tooling/quality-final.ts',
      'schemas/fixture.schema.json',
      'templates/fixture.template.yaml',
      'instructions/fixture.md',
    ]) {
      const target = path.join(root, source);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(
        target,
        source === 'tests/fixture.test.mjs'
          ? "import '../../../tooling/sibling/escape.ts';\n"
          : readFileSync(path.join(packageFixture, source)),
      );
    }

    await expectRejected(
      () => qualityInputProjections(root, { coverage: [], mutation: [], guard: [] }),
      /outside admitted package roots|unadmitted repository/u,
    );
  });

  test('binds transitive tooling bytes into tool and quality fingerprints', async () => {
    const root = fixtureRoot();
    writeFileSync(
      path.join(root, 'tests/fixture.test.mjs'),
      "import { dependency } from '../tooling/discovered-runtime.ts';\ntest('captured dependency', () => expect(dependency).toBe(true));\n",
    );
    writeFileSync(path.join(root, 'tooling/discovered-runtime.ts'), 'export const dependency = true;\n');
    const projection = { coverage: [], mutation: [], guard: [] };
    const before = await qualityInputProjections(root, projection);
    writeFileSync(path.join(root, 'tooling/discovered-runtime.ts'), 'export const dependency = false;\n');
    const after = await qualityInputProjections(root, projection);

    expect(after.guard.tool_fingerprint).not.toBe(before.guard.tool_fingerprint);
    expect(qualityFingerprint(after.guard)).not.toBe(qualityFingerprint(before.guard));
  });

  test('captures mutation runner dependencies without borrowing unrelated test imports or SDK artifacts', async () => {
    const root = fixtureRoot();

    try {
      writeFileSync(
        path.join(root, 'tooling/mutation-command-runner.ts'),
        "import { commandMs } from './mutation-limits.ts';\nexport const timeout = commandMs;\n",
      );
      const dependency = 'tooling/mutation-limits.ts';
      const original = Buffer.from('export const commandMs = 5000;\n');
      writeFileSync(path.join(root, dependency), original);
      writeFileSync(
        path.join(root, 'tests/unselected.test.ts'),
        "import '../tooling/mutation-limits.ts';\ntest('unselected', () => {});\n",
      );

      const selection = {
        mode: 'focused-diagnostic' as const,
        contour: 'fixture-contour',
        sources: ['src/host-state.ts'],
        tests: ['tests/fixture.test.mjs'],
      };

      const before = await qualityInputs(root, mutationToolInputs, selection);
      expect(before.input_bytes[dependency]).toEqual(original);
      expect(before.tool_inputs.filter(({ path: file }) => file === dependency)).toEqual([
        { path: dependency, sha256: createHash('sha256').update(original).digest('hex') },
      ]);
      expect(before.sources.map(({ path: file }) => file)).toEqual(selection.sources);
      expect(before.tests).toEqual(selection.tests);
      expect(before.input_bytes['tests/unselected.test.ts']).toBeUndefined();
      expect(before.input_bytes['dist/sdk-formation.json']).toBeUndefined();
      writeFileSync(path.join(root, dependency), 'export const commandMs = 4000;\n');
      const after = await qualityInputs(root, mutationToolInputs, selection);
      expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
      expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
      expect(after.source_fingerprint).toBe(before.source_fingerprint);
      expect(after.test_fingerprint).toBe(before.test_fingerprint);
      rmSync(path.join(root, dependency));
      await expectRejected(() => qualityInputs(root, mutationToolInputs, selection), /Unresolved package-local/u);
    } catch (error) {
      temporaryRoots.splice(temporaryRoots.indexOf(root), 1);
      console.error(`Retained failed mutation tool closure fixture: ${root}`);
      throw error;
    }
  });

  test('captures an explicitly focused diagnostic selection and fingerprints only its selected inputs', async () => {
    const root = fixtureRoot();
    const cliMetadataInputs = ['bin/cli-error-properties.ts', 'bin/cli-metadata.ts', 'bin/reconcile-cli-contracts.ts'];
    const toolBytes = Buffer.from('export const metadata = true;\n');

    for (const file of cliMetadataInputs) writeFileSync(path.join(root, file), toolBytes);
    writeFileSync(
      path.join(root, 'tests/fixture.test.mjs'),
      "import '../src/lifecycle/lifecycle-state.ts';\nimport '../tooling/selected-runtime.ts';\nimport './helpers/selected.ts';\ntest('selected', () => {});\n",
    );
    writeFileSync(
      path.join(root, 'tests/other.test.ts'),
      "import '../tooling/unselected-runtime.ts';\ntest('unselected', () => {});\n",
    );
    writeFileSync(path.join(root, 'tooling/selected-runtime.ts'), 'export const selected = true;\n');
    writeFileSync(path.join(root, 'tooling/unselected-runtime.ts'), 'export const unselected = true;\n');
    mkdirSync(path.join(root, 'tests/helpers'));
    writeFileSync(path.join(root, 'tests/helpers/selected.ts'), 'export const helper = true;\n');

    const selected = await coverageInputs(root, {
      mode: 'focused-diagnostic',
      contour: 'fixture-contour',
      sources: ['src/host-state.ts'],
      tests: ['tests/fixture.test.mjs'],
    });

    const otherTest = await coverageInputs(root, {
      mode: 'focused-diagnostic',
      contour: 'fixture-contour',
      sources: ['src/host-state.ts'],
      tests: ['tests/other.test.ts'],
    });

    const otherSource = await coverageInputs(root, {
      mode: 'focused-diagnostic',
      contour: 'fixture-contour',
      sources: ['src/runtime-kernel.ts'],
      tests: ['tests/fixture.test.mjs'],
    });

    expect(selected.test_selection).toEqual({
      mode: 'focused-diagnostic',
      contour: 'fixture-contour',
      sources: ['src/host-state.ts'],
      tests: ['tests/fixture.test.mjs'],
    });
    expect(selected.sources.map(({ path: file }) => file)).toEqual(['src/host-state.ts']);
    const toolSha256 = createHash('sha256').update(toolBytes).digest('hex');

    for (const file of cliMetadataInputs) {
      const identity = { path: file, sha256: toolSha256 };
      expect(selected.tool_inputs).toContainEqual(identity);
      expect(selected.module_inputs).toContainEqual(identity);
      expect(selected.input_bytes[file]).toEqual(toolBytes);
    }

    expect(selected.tests).toEqual(['tests/fixture.test.mjs']);
    expect(selected.test_inputs.map(({ path: file }) => file)).toEqual([
      'tests/fixture.test.mjs',
      'tests/helpers/selected.ts',
    ]);
    expect(selected.tool_inputs.map(({ path: file }) => file)).not.toContain('tests/helpers/selected.ts');
    expect(selected.test_fingerprint).toBe(testSelectionFingerprint(selected.test_selection, selected.test_inputs));
    expect(otherTest.test_fingerprint).not.toBe(selected.test_fingerprint);
    expect(otherSource.source_fingerprint).not.toBe(selected.source_fingerprint);
    expect(selected.tool_inputs.map(({ path: file }) => file)).toContain('src/lifecycle/lifecycle-state.ts');
    expect(selected.tool_inputs.map(({ path: file }) => file)).toContain('tooling/selected-runtime.ts');
    expect(selected.tool_inputs.map(({ path: file }) => file)).not.toContain('tooling/unselected-runtime.ts');
    expect(selected.input_bytes['src/lifecycle/lifecycle-state.ts']).toBeDefined();
    expect(selected.input_bytes['tests/other.test.ts']).toBeUndefined();
    expect(selected.input_bytes['src/runtime-kernel.ts']).toBeUndefined();
  });

  test('captures documentation fixture package data only when its helper is reachable and binds freshness', async () => {
    const root = fixtureRoot();
    const helper = 'tests/helpers/documentation-policy-fixture.ts';
    mkdirSync(path.join(root, 'tests/helpers'));
    writeFileSync(
      path.join(root, helper),
      "import { readFileSync } from 'node:fs';\nexport const fixture = () => readFileSync(new URL('../../TESTING.md', import.meta.url));\n",
    );
    const original = Buffer.from('# Maintained fixture package data\n');
    writeFileSync(path.join(root, 'TESTING.md'), original);

    const selection = {
      mode: 'focused-diagnostic' as const,
      contour: 'fixture-data-input',
      sources: ['src/host-state.ts'],
      tests: ['tests/fixture.test.mjs'],
    };

    try {
      const unrelated = await coverageInputs(root, selection);
      expect(unrelated.input_bytes['TESTING.md']).toBeUndefined();
      writeFileSync(path.join(root, selection.tests[0]!), "import './helpers/documentation-policy-fixture.ts';\n");
      const before = await coverageInputs(root, selection);
      expect(before.input_bytes['TESTING.md']).toEqual(original);
      expect(before.sources.map(({ path: file }) => file)).toEqual(selection.sources);
      expect(before.tests).toEqual(selection.tests);
      expect(before.module_inputs.filter(({ path: file }) => file === 'TESTING.md')).toEqual([
        { path: 'TESTING.md', sha256: createHash('sha256').update(original).digest('hex') },
      ]);
      expect(before.tool_inputs.filter(({ path: file }) => file === 'TESTING.md')).toHaveLength(1);
      writeFileSync(path.join(root, 'TESTING.md'), '# Changed package data\n');
      const after = await coverageInputs(root, selection);
      expect(after.source_fingerprint).toBe(before.source_fingerprint);
      expect(after.test_fingerprint).toBe(before.test_fingerprint);
      expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
      expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
      rmSync(path.join(root, 'TESTING.md'));
      await expectRejected(() => coverageInputs(root, selection), /TESTING\.md/u);
      writeFileSync(path.join(root, 'fixture-data.md'), 'linked fixture data\n');
      symlinkSync('fixture-data.md', path.join(root, 'TESTING.md'));
      await expectRejected(() => coverageInputs(root, selection), /TESTING\.md/u);
    } catch (error) {
      temporaryRoots.splice(temporaryRoots.indexOf(root), 1);
      console.error(`Retained failed documentation fixture data capture: ${root}`);
      throw error;
    }
  });

  const approvedProductModel = 'docs/decisions/configuration/project-config.proposed.yaml';

  test.each([
    ['tests/helpers/init-bundle.ts', ['TESTING.md']],
    ['tests/helpers/runtime-config-rebind-fixture.ts', ['TESTING.md']],
    ['tests/init-entrypoint-v8.test.ts', ['TESTING.md', 'README.md']],
    ['tests/session-handoff.test.ts', ['TESTING.md']],
    ['tests/audit-partial-init.test.ts', ['TESTING.md']],
    ['tests/init-product-model-cli.test.ts', [approvedProductModel]],
    ['tests/init-product-model-terminal.test.ts', [approvedProductModel]],
    ['tests/product-runtime-config.test.ts', [approvedProductModel]],
    ['tests/work-item-cli.test.ts', [approvedProductModel]],
  ] as const)('captures copied package data for %s without widening unrelated selections', async (reader, files) => {
    const root = fixtureRoot();
    const helper = path.join(root, reader);
    mkdirSync(path.dirname(helper), { recursive: true });
    writeFileSync(helper, 'export const fixture = true;\n');

    for (const file of files) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, '# Original fixture data\n');
    }

    const selection = {
      mode: 'focused-diagnostic' as const,
      contour: 'copied-fixture-data',
      sources: ['src/host-state.ts'],
      tests: ['tests/fixture.test.mjs'],
    };

    try {
      const unrelated = await coverageInputs(root, selection);

      for (const file of files) expect(unrelated.input_bytes[file]).toBeUndefined();
      writeFileSync(path.join(root, selection.tests[0]!), `import './${reader.slice('tests/'.length)}';\n`);
      const before = await coverageInputs(root, selection);
      expect(before.sources.map(({ path: file }) => file)).toEqual(selection.sources);
      expect(before.tests).toEqual(selection.tests);

      for (const file of files) {
        expect(before.input_bytes[file]?.toString()).toBe('# Original fixture data\n');
        expect(before.tool_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
        expect(before.module_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
        writeFileSync(path.join(root, file), '# Changed fixture data\n');
        const changed = await coverageInputs(root, selection);
        expect(changed.source_fingerprint).toBe(before.source_fingerprint);
        expect(changed.test_fingerprint).toBe(before.test_fingerprint);
        expect(changed.tool_fingerprint).not.toBe(before.tool_fingerprint);
        rmSync(path.join(root, file));
        await expectRejected(() => coverageInputs(root, selection), new RegExp(file.replace('.', '\\.'), 'u'));
        writeFileSync(path.join(root, file), '# Original fixture data\n');
      }
    } catch (error) {
      temporaryRoots.splice(temporaryRoots.indexOf(root), 1);
      console.error(`Retained failed copied fixture data capture: ${root}`);
      throw error;
    }
  });

  test('rejects controller data additions at the existing aggregate byte and path bounds', async () => {
    const root = fixtureRoot();
    const helper = 'tests/contained-controller-fixture.ts';
    const module = Buffer.from('export const fixture = true;\n');
    writeFileSync(path.join(root, 'TESTING.md'), '# Bound controller input\n');
    mkdirSync(path.join(root, 'docs'));
    const shared = Buffer.alloc(4 * 1024 * 1024);
    const byteBound = new Map<string, Buffer>([[helper, module]]);

    for (let index = 0; index < 31; index++) byteBound.set(`src/retained-${index}.ts`, shared);
    byteBound.set('src/remaining.ts', shared.subarray(module.byteLength));
    await expectRejected(() => captureRuntimeInputClosure(root, [helper], [], [], byteBound), /aggregate byte limit/u);
    expect(byteBound.has('TESTING.md')).toBe(false);
    const pathBound = new Map<string, Buffer>([[helper, module]]);

    for (let index = 1; index < 20000; index++) pathBound.set(`src/retained-${index}.ts`, module);
    await expectRejected(() => captureRuntimeInputClosure(root, [helper], [], [], pathBound), /path limit/u);
    expect(pathBound.has('TESTING.md')).toBe(false);
  });

  test('captures the contained controller fixture without widening to docs', async () => {
    const root = fixtureRoot();

    try {
      const selection = {
        mode: 'focused-diagnostic' as const,
        contour: 'controller-fixture-data',
        sources: ['src/host-state.ts'],
        tests: ['tests/fixture.test.mjs'],
      };

      const helper = 'tests/contained-controller-fixture.ts';
      const testing = 'TESTING.md';
      const initCore = 'bin/init-core.ts';
      const catalog = 'docs/research/catalog.json';
      writeFileSync(path.join(root, testing), '# Fixture testing\n');
      mkdirSync(path.dirname(path.join(root, catalog)), { recursive: true });
      writeFileSync(path.join(root, catalog), Buffer.alloc(4 * 1024 * 1024 + 1));
      writeFileSync(path.join(root, helper), "import '../bin/init-core.ts';\nexport const fixture = true;\n");
      writeFileSync(path.join(root, initCore), 'export const initialized = true;\n');
      const absent = await coverageInputs(root, selection);
      expect(absent.input_bytes[testing]).toBeUndefined();
      expect(absent.input_bytes[initCore]).toBeUndefined();
      writeFileSync(path.join(root, selection.tests[0]!), "import './contained-controller-fixture.ts';\n");
      const before = await coverageInputs(root, selection);
      expect(before.sources.map((entry) => entry.path)).toEqual(selection.sources);
      expect(before.tests).toEqual(selection.tests);

      for (const file of [testing, initCore]) {
        expect(before.module_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
        expect(before.tool_inputs.filter((entry) => entry.path === file)).toHaveLength(1);
      }

      for (const file of [
        'schemas/fixture.schema.json',
        'templates/fixture.template.yaml',
        'instructions/fixture.md',
      ]) {
        expect(before.input_bytes[file]?.equals(readFileSync(path.join(root, file)))).toBe(true);
        expect(before.tool_inputs.map(({ path: input }) => input)).toContain(file);
      }

      expect(before.input_bytes[catalog]).toBeUndefined();
      expect(before.tool_inputs.map(({ path: input }) => input)).not.toContain(catalog);
      writeFileSync(path.join(root, catalog), 'changed, still irrelevant\n');
      const changedCatalog = await coverageInputs(root, selection);
      expect(changedCatalog.source_fingerprint).toBe(before.source_fingerprint);
      expect(changedCatalog.test_fingerprint).toBe(before.test_fingerprint);
      expect(changedCatalog.tool_fingerprint).toBe(before.tool_fingerprint);
      rmSync(path.join(root, 'docs'), { recursive: true });
      const withoutDocs = await coverageInputs(root, selection);
      expect(withoutDocs.source_fingerprint).toBe(before.source_fingerprint);
      expect(withoutDocs.test_fingerprint).toBe(before.test_fingerprint);
      expect(withoutDocs.tool_fingerprint).toBe(before.tool_fingerprint);
      writeFileSync(path.join(root, testing), '# Changed fixture testing\n');
      const changedTesting = await coverageInputs(root, selection);
      expect(changedTesting.source_fingerprint).toBe(before.source_fingerprint);
      expect(changedTesting.test_fingerprint).toBe(before.test_fingerprint);
      expect(changedTesting.tool_fingerprint).not.toBe(before.tool_fingerprint);
      rmSync(path.join(root, testing));
      await expectRejected(() => coverageInputs(root, selection), /TESTING\.md/u);
    } catch (error) {
      temporaryRoots.splice(temporaryRoots.indexOf(root), 1);
      console.error(`Retained failed controller fixture capture: ${root}`);
      throw error;
    }
  });

  test('captures computed test roots and non-code leaves without widening selected Source', async () => {
    const root = fixtureRoot();
    const testPath = 'tests/envelopes-boundary.test.ts';
    const subject = 'src/contracts/envelopes.ts';
    const leaf = 'src/contracts/computed-leaf.ts';
    const data = 'src/contracts/computed-data.json';
    mkdirSync(path.join(root, 'src/contracts'));

    const subjectBytes = Buffer.from(
      "import './computed-leaf.ts';\nimport './computed-data.json';\nexport const subject = true;\n",
    );

    writeFileSync(path.join(root, subject), subjectBytes);
    writeFileSync(path.join(root, leaf), "import './envelopes.ts';\nexport const leaf = true;\n");
    writeFileSync(path.join(root, data), '{"enabled":true}\n');
    writeFileSync(
      path.join(root, testPath),
      "const subject = ['..', 'src', 'contracts', 'envelopes.ts'].join('/'); void require(subject);\ntest('computed root', () => {});\n",
    );

    const selection = {
      mode: 'focused-diagnostic' as const,
      contour: 'computed-root-fixture',
      sources: ['src/host-state.ts'],
      tests: [testPath],
    };

    try {
      const before = await coverageInputs(root, selection);
      expect(before.sources.map(({ path: file }) => file)).toEqual(selection.sources);
      expect(before.tests).toEqual(selection.tests);
      expect(before.input_bytes[subject]).toEqual(subjectBytes);

      for (const file of [subject, leaf, data]) {
        expect(before.tool_inputs.map(({ path: captured }) => captured)).toContain(file);
        expect(before.module_inputs.filter(({ path: captured }) => captured === file)).toEqual([
          {
            path: file,
            sha256: createHash('sha256')
              .update(readFileSync(path.join(root, file)))
              .digest('hex'),
          },
        ]);
      }

      writeFileSync(path.join(root, data), '{"enabled":false}\n');
      const after = await coverageInputs(root, selection);
      expect(after.source_fingerprint).toBe(before.source_fingerprint);
      expect(after.test_fingerprint).toBe(before.test_fingerprint);
      expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
      expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
      const selectedSubject = await coverageInputs(root, { ...selection, sources: [subject] });
      expect(selectedSubject.sources.map(({ path: file }) => file)).toEqual([subject]);
      expect(selectedSubject.tool_inputs.map(({ path: file }) => file)).not.toContain(subject);
      expect(selectedSubject.module_inputs.filter(({ path: file }) => file === subject)).toHaveLength(1);
      rmSync(path.join(root, subject));
      await expectRejected(() => coverageInputs(root, selection), /envelopes\.ts/u);
    } catch (error) {
      temporaryRoots.splice(temporaryRoots.indexOf(root), 1);
      console.error(`Retained failed computed-root fixture: ${root}`);
      throw error;
    }
  });

  test('captures the computed legacy release adapter in the focused module snapshot and freshness fingerprint', async () => {
    const root = fixtureRoot();
    const adapter = 'bin/local-release-artifacts.ts';
    const originalAdapterBytes = Buffer.from('export const releaseAdapter = 1;\n');
    writeFileSync(path.join(root, adapter), originalAdapterBytes);
    writeFileSync(
      path.join(root, 'tests/fixture.test.mjs'),
      "const adapterPath = ['../bin', 'local-release-artifacts.ts'].join('/'); void import(adapterPath);\ntest('computed adapter', () => {});\n",
    );

    const selection = {
      mode: 'focused-diagnostic' as const,
      contour: 'legacy-service-custody',
      sources: ['src/host-state.ts'],
      tests: ['tests/fixture.test.mjs'],
    };

    const before = await coverageInputs(root, selection);
    const beforeInput = before.module_inputs.find(({ path: file }) => file === adapter);
    expect(before.sources.map(({ path: file }) => file)).not.toContain(adapter);
    expect(before.tool_inputs.map(({ path: file }) => file)).toContain(adapter);
    expect(beforeInput).toEqual({
      path: adapter,
      sha256: createHash('sha256').update(originalAdapterBytes).digest('hex'),
    });
    expect(before.input_bytes[adapter]).toEqual(originalAdapterBytes);

    writeFileSync(path.join(root, adapter), 'export const releaseAdapter = 2;\n');
    const after = await coverageInputs(root, selection);
    expect(after.input_bytes[adapter]).toEqual(Buffer.from('export const releaseAdapter = 2;\n'));
    expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
    expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
  });

  test('traverses package imports of the repository adapter selected by the service custody test', async () => {
    const root = fixtureRoot(true);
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

    writeFileSync(path.join(root, packSdk), packSdkBytes);
    const packSdkLeaf = 'tooling/pack-sdk-leaf.ts';
    writeFileSync(path.join(root, packSdkLeaf), 'export const value = true;\n');

    const selection = {
      mode: 'focused-diagnostic' as const,
      contour: 'bun-service-operation-custody',
      sources: ['src/host-state.ts'],
      tests: [testPath],
    };

    const before = await coverageInputs(root, selection);

    for (const file of [`${repositoryToolingInputPrefix}/release-local.ts`, packSdk, packSdkLeaf])
      expect(before.module_inputs.map(({ path: captured }) => captured)).toContain(file);
    expect(before.input_bytes[packSdk]).toEqual(packSdkBytes);
    expect(before.module_inputs.find(({ path: file }) => file === packSdk)).toEqual({
      path: packSdk,
      sha256: createHash('sha256').update(packSdkBytes).digest('hex'),
    });
    expect(before.tool_inputs.map(({ path: file }) => file)).toContain(packSdk);

    const changedLeaf = Buffer.from('export const value = false;\n');
    writeFileSync(path.join(root, packSdkLeaf), changedLeaf);
    const leafChanged = await coverageInputs(root, selection);
    expect(leafChanged.input_bytes[packSdkLeaf]).toEqual(changedLeaf);
    expect(leafChanged.module_inputs.find(({ path: file }) => file === packSdkLeaf)?.sha256).toBe(
      createHash('sha256').update(changedLeaf).digest('hex'),
    );
    expect(leafChanged.tool_fingerprint).not.toBe(before.tool_fingerprint);
    writeFileSync(path.join(root, packSdkLeaf), 'export const value = true;\n');

    writeFileSync(path.join(root, packSdk), 'export const sdkCompatibilityManifest = null;\n');
    const after = await coverageInputs(root, selection);
    expect(after.input_bytes[packSdk]).toEqual(Buffer.from('export const sdkCompatibilityManifest = null;\n'));
    expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
  });

  test.each([
    ['facade', 'src/lifecycle/runtime-facade.ts', 'tests/runtime-facade-boundary.test.ts', 'bun-runtime-facade'],
    ['host capability', 'src/config/host-capability.ts', 'tests/host-capability-boundary.test.ts', 'main-host'],
    [
      'storage image',
      'src/config/project-upgrade-existing-storage.ts',
      'tests/project-upgrade-existing-storage.test.ts',
      'bun-project-upgrade-existing-storage-image',
    ],
    ['envelopes', 'src/contracts/envelopes.ts', 'tests/envelopes-boundary.test.ts', 'main-envelopes'],
    [
      'fs attestation',
      'src/config/fs-safe-attestation.ts',
      'tests/fs-safe-attestation.test.ts',
      'bun-fs-safe-attestation',
    ],
  ] as const)(
    'captures dependencies of %s loaded freshly inside each test body',
    async (_label, source, testPath, contour) => {
      const root = fixtureRoot();
      const dependency = path.posix.join(path.posix.dirname(source), 'fixture-dependency.ts');
      mkdirSync(path.dirname(path.join(root, source)), { recursive: true });
      writeFileSync(
        path.join(root, source),
        "import { value } from './fixture-dependency.ts'; export const fixture = value;\n",
      );
      writeFileSync(path.join(root, dependency), 'export const value = true;\n');
      writeFileSync(
        path.join(root, testPath),
        `import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); test('fresh subject', () => { const file = load.resolve(${JSON.stringify('../' + source)}); delete load.cache[file]; load(file); });\n`,
      );

      const selection = {
        mode: 'focused-diagnostic' as const,
        contour,
        sources: [source],
        tests: [testPath],
      };

      const before = await coverageInputs(root, selection);
      expect(before.module_inputs.map(({ path: file }) => file)).toContain(dependency);
      expect(before.tool_inputs.map(({ path: file }) => file)).toContain(dependency);
      expect(before.sources.map(({ path: file }) => file)).toEqual([source]);
      const changed = Buffer.from('export const value = false;\n');
      writeFileSync(path.join(root, dependency), changed);
      const after = await coverageInputs(root, selection);
      expect(after.input_bytes[dependency]).toEqual(changed);
      expect(after.tool_fingerprint).not.toBe(before.tool_fingerprint);
      expect(qualityFingerprint(after)).not.toBe(qualityFingerprint(before));
    },
  );

  test('rejects empty, duplicate and foreign focused diagnostic selections', async () => {
    const root = fixtureRoot();

    const select = (sources: string[], tests: string[]) =>
      coverageInputs(root, { mode: 'focused-diagnostic', contour: 'fixture-contour', sources, tests });

    await expectRejected(() => select([], ['tests/fixture.test.mjs']), /non-empty/u);
    await expectRejected(() => select(['src/host-state.ts'], []), /non-empty/u);
    await expectRejected(
      () => select(['src/host-state.ts', 'src/host-state.ts'], ['tests/fixture.test.mjs']),
      /duplicate/u,
    );
    await expectRejected(
      () => select(['src/not-maintained.ts'], ['tests/fixture.test.mjs']),
      /maintained source inventory/u,
    );
    await expectRejected(
      () => select(['src/host-state.ts'], ['tests/helpers/fixture.ts']),
      /supported test inventory/u,
    );
    await expectRejected(
      () => select(['src/host-state.ts'], ['tests/fixture.test.mjs', 'tests/fixture.test.mjs']),
      /duplicate/u,
    );
  });

  test('requires the SDK artifacts for a focused SDK compatibility selection', async () => {
    const root = fixtureRoot();
    writeFileSync(path.join(root, 'tests/sdk-package-compatibility.test.ts'), "test('sdk', () => {});\n");
    await expectRejected(
      () =>
        coverageInputs(root, {
          mode: 'focused-diagnostic',
          contour: 'sdk-contour',
          sources: ['src/host-state.ts'],
          tests: ['tests/sdk-package-compatibility.test.ts'],
        }),
      /missing|rejected/u,
    );
  });

  test('keeps imported maintained Source bound through source fingerprints', async () => {
    const root = fixtureRoot();
    writeFileSync(
      path.join(root, 'tests/fixture.test.mjs'),
      "import '../src/host-state.ts';\ntest('source dependency', () => {});\n",
    );
    const before = await qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });
    writeFileSync(path.join(root, 'src/host-state.ts'), 'export const fixture = false;\n');
    const after = await qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });

    expect(after.guard.source_fingerprint).not.toBe(before.guard.source_fingerprint);
    expect(after.guard.tool_inputs.map(({ path: file }) => file)).not.toContain('src/host-state.ts');
  });

  test('resolves TypeScript aliases and closes cycles, dynamic imports and lazy literal requires', async () => {
    const root = fixtureRoot();
    writeFileSync(
      path.join(root, 'tests/fixture.test.mjs'),
      "import '../tooling/discovered-runtime.js';\ntest('runtime graph', () => {});\n",
    );
    writeFileSync(
      path.join(root, 'tooling/discovered-runtime.ts'),
      "import './discovered-leaf.ts';\nvoid import('./dynamic-target.ts');\nexport function runtime() { return require('./lazy-target.ts'); }\n",
    );
    writeFileSync(
      path.join(root, 'tooling/discovered-leaf.ts'),
      "import './discovered-runtime.js';\nexport const leaf = true;\n",
    );
    writeFileSync(path.join(root, 'tooling/dynamic-target.ts'), 'export const dynamic = true;\n');
    writeFileSync(path.join(root, 'tooling/lazy-target.ts'), 'export const lazy = true;\n');

    const { guard } = await qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });
    const capturedTools = guard.tool_inputs.map(({ path: file }) => file);
    expect(capturedTools).toContain('tooling/discovered-runtime.ts');
    expect(capturedTools).toContain('tooling/discovered-leaf.ts');
    expect(capturedTools).toContain('tooling/dynamic-target.ts');
    expect(capturedTools).toContain('tooling/lazy-target.ts');
    writeFileSync(path.join(root, 'tooling/lazy-target.ts'), 'export const lazy = false;\n');
    const changed = await qualityInputProjections(root, { coverage: [], mutation: [], guard: [] });
    expect(changed.guard.tool_fingerprint).not.toBe(guard.tool_fingerprint);
  });

  test('rejects unresolved and escaping relative runtime imports during capture', async () => {
    const unresolved = fixtureRoot();
    writeFileSync(path.join(unresolved, 'tests/fixture.test.mjs'), "import './missing.ts';\n");
    await expectRejected(
      () => qualityInputProjections(unresolved, { coverage: [], mutation: [], guard: [] }),
      /Unresolved package-local runtime import/u,
    );

    const escaping = fixtureRoot();
    writeFileSync(path.join(escaping, 'tests/fixture.test.mjs'), "import '../../outside.ts';\n");
    await expectRejected(
      () => qualityInputProjections(escaping, { coverage: [], mutation: [], guard: [] }),
      /escapes the package|outside admitted package roots/u,
    );
  });

  test('rejects missing, malformed and escaping projection declarations before any filesystem read', async () => {
    await expectRejected(
      () => qualityInputProjections('/does-not-exist', { coverage: [], mutation: [] }),
      /exactly coverage, mutation and guard/u,
    );
    await expectRejected(
      () =>
        qualityInputProjections('/does-not-exist', {
          coverage: [],
          mutation: [],
          guard: ['../outside.mjs'],
        }),
      /malformed/u,
    );
    await expectRejected(
      () =>
        qualityInputProjections('/does-not-exist', {
          coverage: [],
          mutation: [],
          guard: 'not-a-path-list' as unknown,
        }),
      /malformed/u,
    );
  });
});
