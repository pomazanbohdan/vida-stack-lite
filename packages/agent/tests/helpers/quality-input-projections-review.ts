import { expect } from 'bun:test';
import { expectedJavascriptFiles } from '../../tooling/maintained-source-inventory.ts';
import {
  coverageToolInputs,
  type CoverageReviewGitChange,
  coverageReviewInputPaths,
  sdkFormationToolInputPaths,
} from '../../tooling/bun-coverage-evidence.ts';
import { paths } from './quality-input-projections-fixture.ts';

function reviewInput(file: string, digit: string) {
  return { path: file, sha256: digit.repeat(64) };
}

function inventory(current: boolean) {
  const names = current ? ['added', 'modified', 'renamed-new'] : ['modified', 'deleted', 'renamed-old'];

  const rows = (dir: string, suffix: string, digits: string) =>
    names.map((name, i) => reviewInput(dir + '/' + name + suffix, digits.charAt(i)));

  const tests = rows('tests', '.test.ts', current ? 'cef' : 'def');
  const selected = paths(tests).sort();
  tests.splice(
    current ? 1 : 3,
    0,
    current ? reviewInput('tests/helpers/new-helper.ts', 'd') : reviewInput('tests/helpers/old-helper.ts', '1'),
  );

  return {
    sources: rows('src', '.ts', current ? '9ab' : 'abc'),
    test_inputs: tests,
    tool_inputs: [
      ...rows('schemas', '.schema.json', current ? '123' : '234'),
      current ? reviewInput('templates/new-template.yaml', '4') : reviewInput('templates/old-template.yaml', '5'),
      ...rows('tooling', '-runtime.ts', current ? '567' : '678'),
    ],
    test_selection: { mode: 'full-current-test-set' as const, tests: selected },
  };
}

export function discoverHelpers() {
  const anchor = {
    sources: [reviewInput('src/current.ts', 'a')],
    test_inputs: [reviewInput('tests/sdk-package-compatibility.test.ts', 'b')],
    tool_inputs: [reviewInput('tooling/bun-coverage-evidence.ts', 'c')],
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
      reviewInput('tests/helpers/new-fixture.ts', 'd'),
      reviewInput('tests/new-case.test.ts', 'e'),
    ],
    tool_inputs: [
      ...anchor.tool_inputs,
      ...[...new Set([...coverageToolInputs, ...sdkFormationToolInputPaths('current', currentSelection)])].map((file) =>
        reviewInput(file, 'f'),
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
}

export function reconcileOwners() {
  const anchor = inventory(false);
  const current = inventory(true);

  const changes: CoverageReviewGitChange[] = [];

  for (const [directory, suffix] of [
    ['src', '.ts'],
    ['tests', '.test.ts'],
    ['schemas', '.schema.json'],
    ['tooling', '-runtime.ts'],
  ] as const) {
    const file = (name: string) => directory + '/' + name + suffix;
    changes.push({ status: 'A', path: file('added') });

    if (directory === 'tests') changes.push({ status: 'A', path: 'tests/helpers/new-helper.ts' });
    changes.push({ status: 'M', path: file('modified') }, { status: 'D', path: file('deleted') });

    if (directory === 'tests') changes.push({ status: 'D', path: 'tests/helpers/old-helper.ts' });
    changes.push({ status: 'R', old_path: file('renamed-old'), path: file('renamed-new') });

    if (directory === 'schemas')
      changes.push(
        { status: 'A', path: 'templates/new-template.yaml' },
        { status: 'D', path: 'templates/old-template.yaml' },
      );
  }

  const reconciled = coverageReviewInputPaths(anchor, changes, current);
  const sources = ['src/added.ts', 'src/modified.ts', 'src/renamed-new.ts'];

  const expectedTests = [
    'tests/added.test.ts',
    'tests/helpers/new-helper.ts',
    'tests/modified.test.ts',
    'tests/renamed-new.test.ts',
  ];

  const expectedTools = [
    'schemas/added.schema.json',
    'schemas/modified.schema.json',
    'schemas/renamed-new.schema.json',
    'templates/new-template.yaml',
    'tooling/added-runtime.ts',
    'tooling/modified-runtime.ts',
    'tooling/renamed-new-runtime.ts',
  ];

  expect(paths(reconciled.sources)).toEqual(sources);
  expect(paths(reconciled.test_inputs)).toEqual(expectedTests);
  expect(paths(reconciled.tool_inputs)).toEqual(expectedTools);
  expect(reconciled.selected_tests).toEqual([
    'tests/added.test.ts',
    'tests/modified.test.ts',
    'tests/renamed-new.test.ts',
  ]);
  expect(reconciled.refresh_paths).toEqual([...sources, ...expectedTests, ...expectedTools].sort());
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
}

export function refreshSdk() {
  const inventory = (formation: string, index: string) => ({
    sources: [],
    test_inputs: [],
    tool_inputs: [
      reviewInput('dist/sdk-formation.json', formation),
      reviewInput('dist/src/index.js', index),
      reviewInput('dist/src/runtime.js', 'c'),
    ],
    test_selection: { mode: 'full-current-test-set' as const, tests: ['tests/sdk-package-compatibility.test.ts'] },
  });

  const result = coverageReviewInputPaths(inventory('a', 'b'), [], inventory('d', 'e'));
  expect(result.refresh_paths).toEqual(['dist/sdk-formation.json', 'dist/src/index.js']);
}

export function sdkInventory() {
  const current = (...tests: string[]) =>
    sdkFormationToolInputPaths('current', { mode: 'full-current-test-set', tests });

  const sdk = 'tests/sdk-package-compatibility.test.ts';
  expect(current(sdk)).toEqual([
    'tooling/build-package.ts',
    'tsconfig.json',
    'dist/sdk-formation.json',
    ...expectedJavascriptFiles.map((file) => 'dist/src/' + file),
  ]);
  expect(current()).toEqual([]);
  expect(current('tests/configured-workflow.test.ts')).toEqual([]);
  const historical = 'published-baseline-bun-native';
  expect(sdkFormationToolInputPaths(historical, { mode: historical, tests: [sdk] })).toEqual([]);
}

export function reviewAnchors() {
  const historical = () => ({
    sources: [],
    test_inputs: [],
    tool_inputs: [],
    test_selection: { mode: 'published-baseline-bun-native' as const, tests: [] },
  });

  expect(() => coverageReviewInputPaths(historical(), [], historical())).toThrow('requires a current test selection');

  const anchor = {
    sources: [],
    test_inputs: [reviewInput('tests/old.test.ts', 'a')],
    tool_inputs: coverageToolInputs.map((file) => reviewInput(file, 'b')),
    test_selection: { mode: 'full-current-test-set' as const, tests: ['tests/old.test.ts'] },
  };

  const current = {
    ...anchor,
    test_inputs: [...anchor.test_inputs, reviewInput('tests/new.test.ts', 'c')],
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
}
