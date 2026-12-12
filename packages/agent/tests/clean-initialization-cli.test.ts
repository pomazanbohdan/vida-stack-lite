import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pinnedEnvironment } from '../bin/bun.ts';
import { cleanInitializationArguments } from '../bin/clean-init.ts';
import { cliCommandContracts, cliOptionsForMode } from '../bin/cli-command-contracts.ts';
import { cliCommandEntrypoint, cliMetadataResult } from '../bin/cli-metadata.ts';
import { maintainedSourceInventory, standaloneDiscoveryFiles } from '../tooling/maintained-source-inventory.ts';
import { runBoundedSubprocess } from './helpers/bounded-subprocess.ts';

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

test('clean-init mutation modes allow exactly the options their parsers consume', () => {
  const recoveryOptions = ['--project-root', '--operation-id', '--approve-plan', '--pending-sha256'];

  const expectedOptions = {
    apply: ['--project-root', '--repository', '--project', '--operation-id', '--approve-plan', '--executor-model'],
    resume: recoveryOptions,
    retire: recoveryOptions,
  };

  for (const [mode, names] of Object.entries(expectedOptions)) {
    const options = cliOptionsForMode(cliCommandContracts['clean-init'].options, mode);
    expect(options.map(({ name }) => name).sort()).toEqual([...names].sort());
  }
});

test('clean-init parser preserves required-input and error-order diagnostics', () => {
  const plan = ['plan', '--project-root', fixtureRoot];
  const apply = ['apply', '--project-root', fixtureRoot, '--repository', 'vida', '--project', 'agent=.'];
  const resume = ['resume', '--project-root', fixtureRoot];
  const operationId = '00000000-0000-4000-8000-000000000001';
  const binding = 'a'.repeat(64);
  const pending = [...resume, '--operation-id', operationId, '--approve-plan', binding];

  const failures = [
    [['archive'], 'Invalid clean-init mode'],
    [[...plan, '--project', 'agent'], 'Invalid --project mapping'],
    [[...plan, '--repository', 'vida'], 'plan requires --repository and one or more --project'],
    [[...resume, '--project', 'agent=.'], 'Invalid clean-init option'],
    [
      [...pending, '--pending-sha256', 'short'],
      'resume requires --operation-id, --approve-plan and exact --pending-sha256',
    ],
    [pending, 'resume requires --operation-id, --approve-plan and exact --pending-sha256'],
    [
      [...apply, '--approve-plan', binding],
      'apply requires --operation-id and --approve-plan from the exact reviewed plan',
    ],
    [
      [...apply, '--operation-id', 'invalid', '--approve-plan', binding],
      'apply requires --operation-id and --approve-plan from the exact reviewed plan',
    ],
    [[...apply, '--approve-plan', binding, '--approve-plan', binding], 'Invalid or duplicate --approve-plan'],
  ] as const;

  for (const [args, message] of failures) expect(() => cleanInitializationArguments(args)).toThrow(new Error(message));
});

async function runCleanInitCli(args: readonly string[], exitCode: number) {
  const packageRoot = path.resolve(import.meta.dirname, '..');

  const result = await runBoundedSubprocess(
    process.execPath,
    ['--no-env-file', '--no-install', '--config=bunfig.toml', 'bin/clean-init.ts', ...args],
    {
      cwd: packageRoot,
      env: pinnedEnvironment(process.execPath, process.env, packageRoot),
      timeoutMs: 4000,
      terminateOnOutputLimit: true,
    },
  );

  expect(result).toMatchObject({
    closeObserved: true,
    exitCode,
    signal: null,
    childError: null,
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
  });

  return { stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') };
}

function runCleanInitSync(args: readonly string[]) {
  const packageRoot = path.resolve(import.meta.dirname, '..');

  return spawnSync(
    process.execPath,
    [
      '--no-env-file',
      '--no-install',
      '--config=' + path.join(packageRoot, 'bunfig.toml'),
      path.join(packageRoot, 'bin/clean-init.ts'),
      ...args,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 4000 },
  );
}

test('public clean-init top-level help returns documented result', () => {
  const result = runCleanInitSync(['--help']);
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(JSON.stringify(cliMetadataResult(['clean-init', '--help'], {})) + '\n');
  expect(result.stderr).toBe('');
});

test('public clean-init missing mode returns a blocked result', () => {
  const result = runCleanInitSync([]);
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe(
    JSON.stringify({ schema: 'VidaAgentCommandResult/v1', status: 'blocked', message: 'Invalid clean-init mode' }) +
      '\n',
  );
});

test('public clean-init inspect help emits one success result', async () => {
  const args = ['--help', 'inspect'];
  const { stdout, stderr } = await runCleanInitCli(args, 0);

  expect(stdout).toBe(JSON.stringify(cliMetadataResult(['clean-init', ...args], {})) + '\n');
  expect(stderr).toBe('');
});

test('public clean-init inspect reports absent without creating state', async () => {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'vida-clean-init-cli-')));
  const { stdout, stderr } = await runCleanInitCli(['inspect', '--project-root', root], 0);

  expect(JSON.parse(stdout)).toEqual({
    status: 'absent',
    operation: null,
    plan_binding: null,
    expectedState: { pending_sha256: null },
  });
  expect(stderr).toBe('');
  expect(readdirSync(root)).toEqual([]);
  rmdirSync(root);
});

test('public clean-init emits a blocked result for an unsupported help mode', async () => {
  const { stdout, stderr } = await runCleanInitCli(['--help', 'archive'], 1);

  expect(stdout).toBe('');
  expect(stderr).toBe(
    JSON.stringify({
      schema: 'VidaAgentCommandResult/v1',
      status: 'blocked',
      message: 'unsupported clean-init help mode',
    }) + '\n',
  );
});
