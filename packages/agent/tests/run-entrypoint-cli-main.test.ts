import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('run CLI main fails when the result reader closes stdout', async () => {
  const source = pathToFileURL(path.resolve(packageRoot, 'bin/run.ts')).href;
  const program = `import { main } from ${JSON.stringify(source)}; await main({ isMain: true, execute: () => ({ status: 'fixture-success' }) });`;

  const child = Bun.spawn([process.execPath, '-e', program], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 4000,
    killSignal: 'SIGKILL',
  });

  await child.stdout.cancel();
  const stderr = await new Response(child.stderr).text();
  const exit = await child.exited;
  expect(child.signalCode).toBeNull();
  expect(exit).toBe(1);
  expect(JSON.parse(stderr)).toMatchObject({ schema: 'VidaAgentRunResult/v1', status: 'blocked' });
});

const defaultRunOutputCases = [
  {
    name: 'success',
    body: "return { status: 'fixture-success', value: '✓' };",
    status: 0,
    stdout: JSON.stringify({ status: 'fixture-success', value: '✓' }) + '\n',
    stderr: '',
  },
  {
    name: 'refusal',
    body: "throw new Error('fixture-private-marker');",
    status: 1,
    stdout: '',
    stderr:
      JSON.stringify({
        schema: 'VidaAgentRunResult/v1',
        status: 'blocked',
        code: 'GAP-VIDA-RUN-EXECUTION-001',
        message:
          'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
      }) + '\n',
  },
];

for (const entry of defaultRunOutputCases) {
  test(`run CLI main writes complete default ${entry.name} output`, () => {
    const source = pathToFileURL(path.resolve(packageRoot, 'bin/run.ts')).href;
    const program = `import { main } from ${JSON.stringify(source)}; await main({ isMain: true, execute: () => { ${entry.body} } });`;
    const child = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8', timeout: 4000 });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(entry.status);
    expect(child.stdout).toBe(entry.stdout);
    expect(child.stderr).toBe(entry.stderr);
  });
}

test('run CLI main remains failed when the error reader closes stderr', async () => {
  const source = pathToFileURL(path.resolve(packageRoot, 'bin/run.ts')).href;
  const program = `import { main } from ${JSON.stringify(source)}; await main({ isMain: true, execute: () => { throw Error('fixture failure'); } });`;

  const child = Bun.spawn([process.execPath, '-e', program], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 4000,
    killSignal: 'SIGKILL',
  });

  await child.stderr.cancel();
  const stdout = await new Response(child.stdout).text();
  const exit = await child.exited;
  expect(child.signalCode).toBeNull();
  expect(exit).toBe(1);
  expect(stdout).toBe('');
});

test('run CLI main forwards parsed arguments and preserves integer and JSON result routes', async () => {
  const { main } = await import('../bin/run.ts');
  const logged: string[] = [];
  const errors: string[] = [];
  const args = ['--project', 'agent', '--workflow', 'review'];
  let received: string[] | undefined;
  const integerExit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
  await main({
    isMain: true,
    args,
    execute: async (forwarded) => {
      received = forwarded;

      return 7;
    },
    io: { log: (value: string) => logged.push(value), error: (value: string) => errors.push(value) },
    exit: integerExit,
  });
  expect(received).toEqual(args);
  expect(integerExit.exitCode).toBe(7);
  expect(logged).toEqual([]);
  expect(errors).toEqual([]);

  const jsonExit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
  await main({
    isMain: true,
    args: ['--inspect'],
    execute: () => ({ status: 'inspected', rights_granted: false }),
    io: { log: (value: string) => logged.push(value), error: (value: string) => errors.push(value) },
    exit: jsonExit,
  });
  expect(jsonExit.exitCode).toBeUndefined();
  expect(logged).toEqual(['{"status":"inspected","rights_granted":false}']);
  expect(errors).toEqual([]);
});

test('run CLI main sanitizes non-Error failures into one blocked diagnostic', async () => {
  const { main } = await import('../bin/run.ts');

  const failures: readonly unknown[] = [
    null,
    undefined,
    false,
    0,
    'fixture-private-marker',
    Symbol('fixture-private-marker'),
    12n,
    [],
    {},
    { message: undefined },
    { message: null },
    { message: 7, code: 17 },
    { message: 'fixture-private-marker', code: 'UNRECOGNIZED-FIXTURE-CODE' },
  ];

  for (const failure of failures) {
    const logged: string[] = [];
    const errors: string[] = [];
    const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
    await main({
      isMain: true,
      args: [],
      execute: () => Promise.reject(failure),
      io: { log: (value: string) => logged.push(value), error: (value: string) => errors.push(value) },
      exit,
    });
    expect(exit.exitCode).toBe(1);
    expect(logged).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload: unknown = JSON.parse(errors[0]!);
    expect(payload).toEqual({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-EXECUTION-001',
      message:
        'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
    });
  }
});
