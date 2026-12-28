import { expect, test, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import {
  invoke,
  withEmbeddedCliData,
  root,
  entryFile,
  native,
  materializedImport,
  isolatedMetadata,
  dispatch,
  scopeFault,
} from './helpers/scope-cli-fixture.ts';
import { helpMatrix, runHelp } from './helpers/cli-help-matrix.ts';
import { linkOutside } from '../tooling/admission-gate-fixture.js';
import path from 'node:path';
import { z } from 'zod';
import manifest from '../package.json' with { type: 'json' };
import { cliMetadataResult } from '../bin/cli-metadata.ts';
import { inspectScope, main as scopeMain } from '../bin/scope.ts';
import {
  freezeCliDeclaration,
  cliCommandSet,
  cliCommandNames,
  cliCommandContracts,
} from '../bin/cli-command-contracts.ts';
import * as runtimeConfig from '../src/config/runtime-config.ts';
import { runOptionDetails, runScalarOptionFields, runRepeatedOptions } from '../bin/run-cli-options.ts';
import { expectRejection } from './helpers/expect-rejection.js';

const instruction = {
  schema: 'VidaAgentInstruction/v1',
  package: manifest.name,
  version: manifest.version,
  path: path.join(root, 'instructions/development-lifecycle.md'),
};

const scopeError = { schema: 'VidaAgentCommandResult/v1', status: 'blocked', code: 'GAP-VIDA-SCOPE-001' };
const prefix = ['--project-root', '/never-read', '--repository', 'example', '--project', 'agent'];
const linkedError = { status: 'blocked', message: 'instruction must be a package-owned regular file' };

test('public CLI main preserves local exit state for metadata and returns bounded instruction failures', async () => {
  const help = await invoke(['--help']);
  expect(help).toMatchObject({ exitCode: undefined, stderr: '' });
  expect(JSON.parse(help.stdout)).toEqual(cliMetadataResult(['--help'], manifest));

  for (const name of ['development-lifecycle', 'development-lifecycle.md']) {
    const result = await invoke(['instructions', '--path', name]);
    expect(result).toMatchObject({ exitCode: undefined, stderr: '' });
    expect(JSON.parse(result.stdout)).toEqual(instruction);
  }

  for (const args of [
    [],
    ['foreign-command'],
    ['instructions'],
    ['instructions', '--foreign', 'development-lifecycle'],
    ['instructions', '--path', '../escape'],
    ['instructions', '--path', ''],
  ]) {
    const result = await invoke(args);
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(JSON.parse(result.stderr)).toMatchObject({ schema: 'VidaAgentCommandResult/v1', status: 'blocked' });
  }

  const invalid = await invoke(['instructions', '--path', 'development-lifecycle.md.md']);
  expect(invalid).toMatchObject({ exitCode: 1, stdout: '' });
  expect(JSON.parse(invalid.stderr)).toMatchObject({ status: 'blocked', message: 'invalid instruction name' });

  const missing = await invoke(['instructions', '--path', 'developmnt-lifecycle']);
  expect(missing).toMatchObject({ exitCode: 1, stdout: '' });

  expect(await invoke(['instructions', '--path', 'developmnt-lifecycle.md'])).toEqual(missing);

  const { code, details } = z
    .object({ code: z.string(), details: z.object({ instructions: z.array(z.string()), nearest: z.string() }) })
    .parse(JSON.parse(missing.stderr));

  expect(code).toBe('INSTRUCTION_NOT_FOUND');
  expect(details.instructions).toContain('development-lifecycle');
  expect(details.nearest).toBe('development-lifecycle');
});

test('canonical native public help preserves its terminal result and complete help contract', () => {
  const child = native([entryFile, '--help']);
  expect(child.error).toBeUndefined();
  expect(child).toMatchObject({ signal: null, status: 0, stderr: '' });
  expect(JSON.parse(child.stdout)).toEqual(cliMetadataResult(['--help'], manifest));
});

test('canonical native scope and repair refusals preserve their exact terminal contracts', () => {
  for (const [entry, expected] of [
    ['scope.ts', { ...scopeError, message: cliCommandContracts.scope.syntax }],
    [
      'repair-work-state.ts',
      { status: 'blocked', message: 'vida work-state repair: kind, mode or absolute project root missing' },
    ],
  ] as const) {
    const child = native([path.join(root, 'bin', entry)]);
    expect(child.error).toBeUndefined();
    expect(child).toMatchObject({ signal: null, status: 1, stdout: '' });
    expect(JSON.parse(child.stderr)).toEqual(expected);
  }
});

test('callable scope preserves non-Error dependency refusals without changing process exit state', async () => {
  const config = spyOn(runtimeConfig, 'loadRuntimeConfig');

  try {
    config.mockImplementation(() => {
      throw 'scope dependency refusal';
    });

    const result = await invoke(
      ['--project-root', root, '--repository', 'fixture', '--project', 'agent', '--path', 'fixture.txt'],
      scopeMain,
    );

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({ ...scopeError, message: 'scope dependency refusal' });
    expect(config).toHaveBeenCalledTimes(1);
  } finally {
    config.mockRestore();
  }
});

test('public CLI resolves each validated embedded context and rejects unsafe package data', async () => {
  await withEmbeddedCliData(async (base, invoke) => {
    const help = cliMetadataResult(['--help'], manifest);
    expect(JSON.parse((await invoke(['--help'], root)).stdout)).toEqual(help);
    expect((await invoke(['scope', '--project-root', 'relative'], root)).exitCode).toBe(1);
    expect(JSON.parse((await invoke(['--help'])).stdout)).toEqual(help);

    mkdirSync(path.join(base, 'instructions/directory.md'));
    const rejected = await invoke(['instructions', '--path', 'directory']);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stdout).toBe('');
    expect(JSON.parse(rejected.stderr)).toMatchObject(linkedError);

    for (const bin of [null, [], 'invalid-bin']) {
      writeFileSync(path.join(base, 'package.json'), JSON.stringify({ ...manifest, bin }));
      await expectRejection(invoke(['--help']), 'CLI package manifest is invalid');
    }
  });
});

test('public CLI refuses an instruction reached through a real file symlink', async () => {
  await withEmbeddedCliData(async (base, invoke) => {
    const target = path.join(base, 'outside.md');
    writeFileSync(target, 'regular external instruction target');
    linkOutside(target, path.join(base, 'instructions/linked.md'));
    const rejected = await invoke(['instructions', '--path', 'linked']);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stdout).toBe('');
    expect(JSON.parse(rejected.stderr)).toMatchObject(linkedError);
  });
});

test('public CLI forwarding normalizes absolute roots and preserves native refusal and adapter errors', async () => {
  const originalArgs: [string, string, string] = [
    'scope',
    '--project-root',
    path.join(root, '..') + '/agent/../missing-public-project',
  ];

  const before: [string, string, string] = [originalArgs[0], originalArgs[1], originalArgs[2]];
  const originalSpawn = childProcess.spawnSync;
  const failure = new Error('native adapter refused');

  const calls = spyOn(childProcess, 'spawnSync');
  const forwarded = () => calls.mock.calls.filter((call) => Array.isArray(call[1]) && call[1][0] !== '--version');

  try {
    const result = await invoke(originalArgs);
    expect(result.exitCode).toBe(1);
    expect(originalArgs).toEqual(before);
    const first = forwarded()[0];
    expect(first?.[0]).toBe(process.execPath);
    expect(first?.[1]).toEqual([path.join(root, 'bin/scope.ts'), '--project-root', path.resolve(before[2])]);
    expect(first?.[2]?.cwd).toBe(process.cwd());
    expect(first?.[2]?.env === process.env).toBe(true);
    expect(first?.[2]?.stdio).toBe('inherit');
    expect(first?.[2]?.windowsHide).toBe(true);

    expect((await invoke(['reconcile-artifacts'])).exitCode).toBe(1);
    expect(forwarded()[1]?.[1]).toEqual([path.join(root, 'bin/bun.ts'), path.join(root, 'bin/reconcile-artifacts.ts')]);

    expect((await invoke(['scope', '--project-root', 'relative'])).exitCode).toBe(1);
    expect(forwarded()[2]?.[1]).toEqual([path.join(root, 'bin/scope.ts'), '--project-root', 'relative']);

    calls.mockImplementation(scopeFault(originalSpawn, failure));
    const refused = await invoke(['scope']);
    expect(refused.exitCode).toBe(1);
    expect(JSON.parse(refused.stderr)).toEqual({
      schema: 'VidaAgentCommandResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-CLI-001',
      message: failure.message,
    });
    calls.mockImplementation(scopeFault(originalSpawn));
    expect((await invoke(['scope'])).exitCode).toBe(1);
    expect(forwarded()).toHaveLength(5);
  } finally {
    calls.mockRestore();
  }
});

test('materialized CLI import still dispatches instructions when its module is not the direct entry', () => {
  const { env, run } = materializedImport();
  const child = run();
  expect(child.error).toBeUndefined();
  expect(child).toMatchObject({ signal: null, status: 0, stderr: '' });
  expect(JSON.parse(child.stdout)).toEqual(instruction);
  delete env.VIDA_STANDALONE_EXECUTABLE;
  const refused = run();
  expect(refused.error).toBeUndefined();
  expect(refused).toMatchObject({ signal: null, status: 1, stdout: '' });
  expect(refused.stderr).toContain('Embedded runtime markers do not match');
});

test('malformed scope argv reports actual public help syntax before configuration access', async () => {
  const help = z.object({ syntax: z.string() }).safeParse(cliMetadataResult(['scope', '--help'], manifest));

  if (!help.success) throw new Error('scope help is unavailable');

  const sparse = new Array<string>(2);
  sparse[1] = 'unpaired-value';

  for (const args of [
    [...prefix.slice(0, 4), '--unknown', 'value'],
    prefix.slice(0, 3),
    prefix.slice(0, 2),
    prefix.slice(0, 4),
    prefix,
    ['--project-root', '', ...prefix.slice(2), '--path', 'src/a.ts'],
    sparse,
  ])
    await expectRejection(inspectScope(args), help.data.syntax);
  await expectRejection(
    inspectScope([...prefix.slice(0, 2), ...prefix, '--path', 'src/a.ts']),
    'duplicate scope option',
  );
});

test('duplicate scope paths reject before configuration access', async () => {
  for (const paths of [
    ['--path', 'src/a.ts', '--path', 'src/a.ts'],
    ['--path', 'src/a.ts', '--repository-path', 'src/a.ts'],
  ])
    await expectRejection(inspectScope([...prefix, ...paths]), 'duplicate scope path');
});

test('public scope dispatch reaches the native TypeScript command', () => {
  const result = dispatch(['scope', ...prefix, '--path', 'src/a.ts', '--repository-path', 'src/a.ts']);
  expect(result.error).toBeUndefined();
  expect(result).toMatchObject({ signal: null, status: 1 });
  expect(result.stderr).toContain('"message":"duplicate scope path"');
  expect(JSON.parse(result.stderr)).toMatchObject({ ...scopeError, message: 'duplicate scope path' });
});

test.each([
  ['reconcile-artifacts', 'invalid arguments'],
  ['documentation-clear', 'documentation CLEAR arguments invalid'],
])('public %s dispatch reaches its command argument guard', (command, message) => {
  const result = dispatch([command, '--foreign-option', 'invalid'], true);
  expect(result.error).toBeUndefined();
  expect(result).toMatchObject({ signal: null, status: 1 });
  expect(result.stderr).toContain(message);
});

test('shared CLI declaration freezes nested aliases and preserves supported scalar values', () => {
  const child = { name: 'scope' };
  const declaration = { children: [child], alias: child, absent: null };
  expect(freezeCliDeclaration(declaration)).toBe(declaration);
  expect(Object.isFrozen(declaration)).toBe(true);
  expect(Object.isFrozen(declaration.children)).toBe(true);
  expect(() => {
    child.name = 'foreign';
  }).toThrow();
  expect(declaration.children[0]?.name).toBe('scope');
  expect(declaration.alias).toBe(child);

  for (const scalar of [undefined, null, false, 0, 'scope']) expect(freezeCliDeclaration(scalar)).toBe(scalar);
  expect(cliCommandSet.has('scope')).toBe(true);
  expect(cliCommandSet.has('help')).toBe(false);
  expect(cliCommandSet.has('foreign')).toBe(false);
  expect(Object.isFrozen(cliCommandNames)).toBe(true);
});

test('init and configure help expose bounded full-model input before target access', () => {
  for (const command of ['init', 'configure']) {
    const help: unknown = cliMetadataResult([command, '--help'], manifest);
    expect(help).toMatchObject({ status: 'help', command });
    const text = JSON.stringify(help);

    for (const value of ['--product-model', '--input', '32768', 'input_required', 'mutually exclusive'])
      expect(text).toContain(value);
  }

  expect(cliCommandContracts.init.example).toContain('--product-model');

  for (const file of [
    'bin/init-product-input.ts',
    'bin/init-prompt.ts',
    'bin/init-cli-input.ts',
    'bin/init-terminal.ts',
  ]) {
    expect(manifest.files.filter((value) => value === file)).toEqual([file]);
  }
});

test('public help rejects surplus selectors instead of silently accepting them', () => {
  const malformed = [
    ['scope', '--help', 'extra'],
    ['instructions', '--help', 'extra'],
    ['run', '--help', 'task-source', 'extra'],
    ['development-controller', '--help', 'inspect', 'extra'],
    ['reconcile-artifacts', '--help', 'project-upgrade', 'inspect', 'extra'],
  ];

  for (const args of malformed) expect(() => cliMetadataResult(args, manifest)).toThrow();
  expect(() => cliMetadataResult(['run', '--help', 'inspect', 'extra'], manifest)).toThrow(
    'run help accepts no surplus selectors',
  );
  expect(() => cliMetadataResult(['run', '--help', 'unsupported'], manifest)).toThrow('unsupported run help mode');
  expect(() =>
    cliMetadataResult(['reconcile-artifacts', '--help', 'runtime-code', 'inspect', 'basis', 'extra'], manifest),
  ).toThrow('help accepts at most three nested selectors');

  for (const protoName of ['toString', 'constructor', '__proto__']) {
    expect(() => cliMetadataResult(['reconcile-artifacts', '--help', protoName, 'inspect', 'basis'], manifest)).toThrow(
      'reconcile-artifacts help accepts no surplus selectors',
    );
  }
});

test('clean-init help selects only the arguments its mode accepts', () => {
  const selection = ['--project-root', '--repository', '--project'];
  const approval = ['--operation-id', '--approve-plan'];
  const recovery = ['--project-root', ...approval, '--pending-sha256'];

  const options = {
    plan: [...selection, '--executor-model'],
    inspect: ['--project-root'],
    apply: [...selection, ...approval, '--executor-model'],
    resume: recovery,
    retire: recovery,
  };

  const helpDetails = z.object({ options: z.array(z.object({ name: z.string() })), example: z.string() });

  for (const [mode, names] of Object.entries(options)) {
    const help = cliMetadataResult(['clean-init', '--help', mode], manifest);
    expect(help).toMatchObject({ status: 'help', command: 'clean-init', mode });
    const details = helpDetails.parse(help);
    expect(details.options.map(({ name }) => name)).toEqual(names);
    expect(details.example).toStartWith(`vida-agent clean-init ${mode} `);
  }
});

test('native run option details retain unique contracts and isolate each returned help image', () => {
  const first = runOptionDetails();
  expect(first.map((option) => option.name)).toEqual([...Object.keys(runScalarOptionFields), ...runRepeatedOptions]);
  expect(new Set(first.map((option) => option.name)).size).toBe(first.length);
  expect(first.find((option) => option.name === '--attempt')).toMatchObject({
    arity: 1,
    type: 'positive safe integer',
    required: true,
  });
  expect(first.find((option) => option.name === '--inspect')).toMatchObject({
    type: 'literal true',
    default: 'not supplied',
  });
  expect(first.find((option) => option.name === '--project')).toMatchObject({ repeatable: true });
  expect(first.filter((option) => option.repeatable).map((option) => option.name)).toEqual([
    '--project',
    '--scope-path',
  ]);
  const task = first.find((option) => option.name === '--task-source-operation');
  expect(task).toMatchObject({
    type: 'enum',
    values: ['prepare', 'inspect', 'issue', 'report', 'recover'],
    requiredFor: 'task-source mode',
  });

  if (!task || !('values' in task) || !Array.isArray(task.values)) throw new Error('task-source enum missing');
  const values: readonly unknown[] = task.values;
  expect(() => Object.defineProperty(values, '0', { value: 'foreign' })).toThrow();
  const attempt = first.find((option) => option.name === '--attempt');

  if (!attempt) throw new Error('attempt option missing');
  attempt.name = '--foreign';
  expect(runOptionDetails().find((option) => option.name === '--attempt')).toMatchObject({ required: true });
  expect(runOptionDetails().some((option) => option.name === '--foreign')).toBe(false);
});

async function assertDirectHelpMetadataClosure(command: string, entry: string) {
  const { child, cwd, expected } = await isolatedMetadata(entry);
  expect(child.error).toBeUndefined();
  expect(child).toMatchObject({ signal: null, status: 0, stderr: '' });
  expect(JSON.parse(child.stdout)).toEqual(cliMetadataResult([command, '--help'], manifest));
  expect(readdirSync(cwd).sort()).toEqual(expected);
  rmSync(cwd, { recursive: true, force: true });
}

test('direct reconcile help requires only its metadata closure', async () => {
  await assertDirectHelpMetadataClosure('reconcile-artifacts', 'reconcile-artifacts.ts');
});

test('direct run help requires only its metadata closure', async () => {
  await assertDirectHelpMetadataClosure('run', 'run.ts');
});

test('public command, nested route and compatibility help complete without project effects', async () => {
  const { rootHelp, synonyms, commands, canonical, selectors, aliases, cases, nestedRoutes } = helpMatrix();
  expect(commands).toEqual([...cliCommandNames]);

  for (const result of synonyms) expect(result).toEqual(rootHelp);

  for (const [command, result] of canonical) expect(result.command).toBe(command);
  expect(new Set(nestedRoutes.map((args) => JSON.stringify(args))).size).toBe(nestedRoutes.length);

  for (const { value, fields } of selectors) {
    for (const [key, field] of Object.entries(fields)) expect(value[key]).toEqual(field);
    expect(value.basis).toBe(fields.basis);
  }

  expect(aliases).toHaveLength(Object.keys(manifest.bin).length - 1);

  for (const { name, alias, direct, canonical: expected, nested } of aliases) {
    const { alias: label, ...rest } = alias;
    expect(label).toBe(name);
    expect(rest).toEqual(expected);
    expect(direct).toEqual(expected);

    if (nested) {
      const { alias: nestedName, ...target } = nested.alias;

      if (nestedName !== undefined) expect(nestedName).toBe(name);
      expect(target).toEqual(nested.canonical);
    }
  }

  const work = cases.values();
  let completed = 0;

  async function worker() {
    for (const item of work) {
      const result = await runHelp(item);
      expect(result.elapsed).toBeLessThan(2000);
      expect(result.stderr).toBe('');
      expect(result.entries).toEqual([]);
      expect(result.value, item.args.join(' ')).toEqual(item.expected);
      expect(result.value).toMatchObject({ schema: 'VidaAgentCommandResult/v1', status: 'help' });
      completed++;
    }
  }

  const workers = await Promise.allSettled(Array.from({ length: 6 }, worker));

  for (const result of workers) if (result.status === 'rejected') throw result.reason;
  expect(completed).toBe(cases.length);
  expect(cases.length).toBeGreaterThan(commands.length + aliases.length);
  console.error(
    JSON.stringify({
      schema: 'CliHelpMatrixEvidence/v1',
      children: completed,
      commands: canonical.size,
      aliases: aliases.length,
      nestedRoutes: nestedRoutes.length,
      aliasNestedPolicy: 'one representative per alias; canonical nested routes exhaustive',
    }),
  );
}, 15_000);
