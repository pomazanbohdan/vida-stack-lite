import { expect, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../bin/init.ts';
import * as pinnedBun from '../../bin/bun.ts';
import { expectReturned } from './expect-rejection.ts';
import { packageRoot } from './init-entrypoint-v8-recovery.ts';

type InitMainOptions = NonNullable<Parameters<typeof main>[0]>;

type InitializationRequest = Parameters<NonNullable<InitMainOptions['initialize']>>[0];

type InitMessages = { out: string[]; err: string[] };

export function cliHarness(options: Omit<InitMainOptions, 'args' | 'io' | 'exit'> = {}) {
  const messages: InitMessages = { out: [], err: [] };
  const exit: Pick<NodeJS.Process, 'exitCode'> = { exitCode: undefined };

  return {
    messages,
    exit,
    run: (args: string[], overrides: Omit<InitMainOptions, 'args' | 'io' | 'exit'> = {}) =>
      main({
        isMain: true,
        bunRuntime: true,
        args,
        io: {
          log: (message: string) => messages.out.push(message),
          error: (message) => messages.err.push(String(message)),
        },
        exit,
        ...options,
        ...overrides,
      }),
  };
}

const workspace = ['--project-root', 'C:/workspace'];
const sample = [...workspace, '--repository', 'sample'];

export const malformed = [
  ['missing required root', ['--repository', 'sample']],
  ['unknown switch', [...sample, '--unknown', 'value']],
  ['missing value', [...workspace, '--repository']],
  ['duplicate root', [...workspace, '--project-root', 'C:/other', '--repository', 'sample']],
  ['duplicate repository', [...sample, '--repository', 'other']],
  ['empty root', ['--project-root', '', '--repository', 'sample']],
  ['empty repository', [...workspace, '--repository', '']],
  ['empty project mapping', [...sample, '--project', '']],
  ['prototype key', [...sample, '__proto__', 'value']],
  ['duplicate reconcile flag', [...sample, '--reconcile-existing', '--reconcile-existing']],
] as const;

export async function parsed(reconcile: boolean) {
  const calls: InitializationRequest[] = [];

  const initialize = (values: InitializationRequest) => {
    calls.push(values);

    return { status: 'initialized' };
  };

  const cli = cliHarness({ initialize: reconcile ? initialize : async (values) => initialize(values) });
  const repository = reconcile ? 'sample' : 'sample-repository';
  const alpha = ['--project', 'alpha=.'];
  const beta = ['--project', 'beta=child'];
  await cli.run(
    reconcile
      ? ['--reconcile-existing', ...workspace, ...alpha, '--repository', repository, ...beta]
      : [...workspace, '--repository', repository, ...alpha, ...beta],
  );
  const expected = { projectRoot: 'C:/workspace', repository, projectMappings: ['alpha=.', 'beta=child'] };
  expect(calls).toEqual([reconcile ? { ...expected, reconcileExisting: true } : expected]);
  expect(cli.messages).toEqual({ out: ['{"status":"initialized"}'], err: [] });
  expect(cli.exit.exitCode).toBeUndefined();
}

export const help = {
  schema: 'VidaAgentCommandResult/v1',
  status: 'help',
  command: 'init',
  syntax:
    'vida-agent init [--product-model SETUP_FILE | --input SETUP_FILE] [--project-root ABSOLUTE_PATH] [--reconcile-existing] | --project-root ABSOLUTE_PATH --repository SLUG --project ID=RELATIVE_ROOT [--project ID=RELATIVE_ROOT] [--reconcile-existing]',
};

const spawnOptions = { windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024 };

export function commandHelp(projectRoot?: string) {
  const invoke = () =>
    spawnSync(
      process.execPath,
      projectRoot
        ? [path.join(packageRoot, 'bin/init.ts'), '--help']
        : [path.join(packageRoot, 'bin/vida-agent.ts'), 'init', '--help'],
      { ...spawnOptions, encoding: 'utf8', cwd: projectRoot },
    );

  const result = projectRoot ? expectReturned(invoke) : invoke();
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');

  const output: unknown = JSON.parse(result.stdout);

  if (projectRoot) {
    expect(output).toMatchObject(help);
    expect(readdirSync(projectRoot)).toEqual([]);
  } else expect(output).toMatchObject({ schema: 'VidaAgentCommandResult/v1', status: 'help', command: 'init' });
}

export async function missingProject(projectRoot: string) {
  const cli = cliHarness();
  await cli.run(['--project-root', projectRoot, '--repository', 'safe-repository']);
  expect(cli.exit.exitCode).toBe(1);
  expect(cli.messages).toEqual({ out: [], err: ['Projects must be a non-empty explicit project mapping set'] });
  expect(readdirSync(projectRoot)).toEqual([]);
}

export function native(projectRoot: string) {
  const args = [
    path.join(packageRoot, 'bin/init.ts'),
    '--project-root',
    projectRoot,
    '--repository',
    'safe-repository',
    '--project',
    'alpha=.',
  ];

  writeFileSync(
    path.join(projectRoot, 'cli-launch.json'),
    JSON.stringify({ executable: process.execPath, args, cwd: projectRoot, timeout_ms: 5000 }),
    { flag: 'wx' },
  );

  const result = spawnSync(process.execPath, args, { cwd: projectRoot, ...spawnOptions });
  writeFileSync(path.join(projectRoot, 'cli.stdout.log'), result.stdout ?? Buffer.alloc(0), { flag: 'wx' });
  writeFileSync(path.join(projectRoot, 'cli.stderr.log'), result.stderr ?? Buffer.alloc(0), { flag: 'wx' });
  writeFileSync(
    path.join(projectRoot, 'cli-terminal.json'),
    JSON.stringify({
      pid: result.pid,
      status: result.status,
      signal: result.signal,
      error: result.error?.message ?? null,
      capture_available: Buffer.isBuffer(result.stdout) && Buffer.isBuffer(result.stderr),
    }),
    { flag: 'wx' },
  );
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status, result.stderr?.toString('utf8')).toBe(0);
  expect(result.stderr.length).toBe(0);
  const output: unknown = JSON.parse(result.stdout.toString('utf8'));
  expect(output).toMatchObject({ status: 'initialized' });

  const receipt: unknown = JSON.parse(
    readFileSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'), 'utf8'),
  );

  expect(receipt).toMatchObject({ repository_id: 'safe-repository', project_ids: ['alpha'] });
  expect(readFileSync(path.join(projectRoot, 'AGENT.sidecar.md'), 'utf8')).toContain('Selected projects: alpha');
}

export async function delegate() {
  const calls: string[][] = [];
  const cli = cliHarness();
  const args = ['--project-root', 'C:/workspace'];
  await cli.run(args, {
    bunRuntime: false,
    delegate: (forwarded) => {
      calls.push(forwarded);

      return 7;
    },
  });
  expect(calls).toEqual([[fileURLToPath(new URL('../../bin/init.ts', import.meta.url)), ...args]]);
  expect(cli.exit.exitCode).toBe(7);
  expect(cli.messages).toEqual({ out: [], err: [] });
}

export async function pinned() {
  const cli = cliHarness();
  const args = ['--invalid-init-option'];
  const calls: (readonly string[])[] = [];

  const delegateSpy = spyOn(pinnedBun, 'runPinnedBun').mockImplementation((forwarded) => {
    calls.push([...forwarded]);

    return 1;
  });

  try {
    await cli.run(args, { bunRuntime: false });
    expect(calls).toEqual([[fileURLToPath(new URL('../../bin/init.ts', import.meta.url)), ...args]]);
    expect(cli.exit.exitCode).toBe(1);
    expect(cli.messages).toEqual({ out: [], err: [] });
  } finally {
    delegateSpy.mockRestore();
  }
}

export async function idle() {
  const idle = cliHarness({
    isMain: false,
    initialize: () => {
      throw new Error('should not run');
    },
  });

  await idle.run([]);
  expect(idle.messages).toEqual({ out: [], err: [] });
  expect(idle.exit.exitCode).toBeUndefined();
}

export async function initializerFailure() {
  const cli = cliHarness({
    initialize: async () => {
      throw new Error('initialization failed');
    },
  });

  await cli.run(['--project-root', 'C:/workspace', '--repository', 'sample', '--project', 'alpha=.']);
  expect(cli.messages).toEqual({ out: [], err: ['initialization failed'] });
  expect(cli.exit.exitCode).toBe(1);
}
