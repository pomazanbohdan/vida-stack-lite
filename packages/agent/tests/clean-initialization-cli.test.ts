import { expect, test } from 'bun:test';
import { cleanInitializationArguments } from '../bin/clean-init.ts';
import { cliCommandContracts } from '../bin/cli-command-contracts.ts';
import { cliCommandEntrypoint, cliMetadataResult } from '../bin/cli-metadata.ts';
import path from 'node:path';
import { maintainedSourceInventory, standaloneDiscoveryFiles } from '../tooling/maintained-source-inventory.ts';

const fixtureRoot = path.resolve('clean-init-argument-fixture');

test('clean-init parser accepts only explicit plan and read-only inspect inputs', () => {
  expect(
    cleanInitializationArguments([
      'plan',
      '--project-root',
      fixtureRoot,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
    ]),
  ).toEqual({
    mode: 'plan',
    projectRoot: fixtureRoot,
    repository: 'vida',
    projectMappings: ['agent=packages/agent'],
  });
  expect(cleanInitializationArguments(['inspect', '--project-root', fixtureRoot])).toEqual({
    mode: 'inspect',
    projectRoot: fixtureRoot,
  });
  expect(
    cleanInitializationArguments([
      'apply',
      '--project-root',
      fixtureRoot,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
      '--operation-id',
      '00000000-0000-4000-8000-000000000001',
      '--approve-plan',
      'a'.repeat(64),
    ]).mode,
  ).toBe('apply');
  for (const mode of ['resume', 'retire'] as const) {
    expect(
      cleanInitializationArguments([
        mode,
        '--project-root',
        fixtureRoot,
        '--operation-id',
        '00000000-0000-4000-8000-000000000001',
        '--approve-plan',
        'a'.repeat(64),
        '--pending-sha256',
        'b'.repeat(64),
      ]).mode,
    ).toBe(mode);
  }
});

for (const args of [
  ['plan', '--project-root', fixtureRoot, '--repository', 'vida', '--project', 'agent=packages/agent', '--approve'],
  ['inspect', '--project-root', fixtureRoot, '--repository', 'vida'],
  ['plan', '--project-root', fixtureRoot, '--repository', 'vida', '--project', 'agent=../outside'],
  ['plan', '--project-root', 'relative', '--repository', 'vida', '--project', 'agent=.'],
]) {
  test(`clean-init parser rejects ambiguous or unowned CLI fields (${JSON.stringify(args)})`, () => {
    expect(() => cleanInitializationArguments(args)).toThrow();
  });
}

test('clean-init executor-model option is scoped to plan/apply with the supported scalar grammar', () => {
  const root = fixtureRoot;
  const operationId = '00000000-0000-4000-8000-000000000001';
  const binding = 'a'.repeat(64);
  const pending = 'b'.repeat(64);
  expect(
    cleanInitializationArguments([
      'plan',
      '--project-root',
      root,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
      '--executor-model',
      'swe-2-flash-medium',
    ]),
  ).toEqual({
    mode: 'plan',
    projectRoot: root,
    repository: 'vida',
    projectMappings: ['agent=packages/agent'],
    executorModel: 'swe-2-flash-medium',
  });
  expect(
    cleanInitializationArguments([
      'apply',
      '--project-root',
      root,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
      '--operation-id',
      operationId,
      '--approve-plan',
      binding,
      '--executor-model',
      'swe-2-flash-medium',
    ]),
  ).toEqual({
    mode: 'apply',
    projectRoot: root,
    repository: 'vida',
    projectMappings: ['agent=packages/agent'],
    operationId,
    planBinding: binding,
    executorModel: 'swe-2-flash-medium',
  });
  for (const args of [
    ['inspect', '--project-root', root, '--executor-model', 'm'],
    [
      'resume',
      '--project-root',
      root,
      '--operation-id',
      operationId,
      '--approve-plan',
      binding,
      '--pending-sha256',
      pending,
      '--executor-model',
      'm',
    ],
    [
      'retire',
      '--project-root',
      root,
      '--operation-id',
      operationId,
      '--approve-plan',
      binding,
      '--pending-sha256',
      pending,
      '--executor-model',
      'm',
    ],
    [
      'plan',
      '--project-root',
      root,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
      '--executor-model',
      'bad model',
    ],
    [
      'plan',
      '--project-root',
      root,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
      '--executor-model',
      '-leading',
    ],
    [
      'apply',
      '--project-root',
      root,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
      '--operation-id',
      operationId,
      '--approve-plan',
      binding,
      '--executor-model',
      'a'.repeat(129),
    ],
    [
      'apply',
      '--project-root',
      root,
      '--repository',
      'vida',
      '--project',
      'agent=packages/agent',
      '--operation-id',
      operationId,
      '--approve-plan',
      binding,
      '--executor-model',
    ],
  ]) {
    expect(() => cleanInitializationArguments(args)).toThrow();
  }
});

test('clean-init is present in public command contracts and package dispatch', () => {
  const modes = ['plan', 'inspect', 'apply', 'resume', 'retire'];
  expect(cliCommandContracts['clean-init'].syntax).toContain(modes.join('|'));
  expect(cliMetadataResult(['clean-init', '--help'], {})).toMatchObject({ status: 'help', modes });
  for (const mode of modes)
    expect(cliMetadataResult(['clean-init', '--help', mode], {})).toMatchObject({ status: 'help', mode });
  expect(() => cliMetadataResult(['clean-init', '--help', 'archive'], {})).toThrow('unsupported clean-init help mode');
  expect(cliCommandEntrypoint('clean-init')).toBe('clean-init.ts');
  expect(path.basename(cliCommandEntrypoint('clean-init'))).toBe('clean-init.ts');
});

test('clean-init entrypoint is complete in the maintained package inventory', () => {
  const inventory = maintainedSourceInventory(path.resolve(import.meta.dirname, '..'));
  expect(inventory.publicBinSources).toContain('bin/clean-init.ts');
  expect(standaloneDiscoveryFiles).toContain('bin/clean-init.ts');
  expect(inventory.missingPackageSources).toEqual([]);
  expect(inventory.missingBunCoverageSources).toEqual([]);
});
