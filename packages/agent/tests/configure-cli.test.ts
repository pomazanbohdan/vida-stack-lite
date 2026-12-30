import { expectRejection } from './helpers/expect-rejection.ts';
import { expect, test } from 'bun:test';
import { mkdtemp, realpath, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configure, configureArguments, main, requestFromPlan } from '../bin/configure.ts';
import { cliMetadataResult } from '../bin/cli-metadata.ts';
import { z, ZodError } from 'zod';

const binding = 'a'.repeat(64);

const plan = {
  schema: 'ConsumerConfigurationPlan/v1',
  request: { repository: 'repo', projects: [{ id: 'app', root: '.' }], team_project_grants: ['team=app'] },
  operation_id: `config-${binding}`,
  binding,
  changes: { added_projects: ['app'], team_project_grants: ['team=app'], relocation: 'none' },
};

test('configure bounds captured plans before decoding and requires a supported schema', async () => {
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(path.join(parent, 'vida-config-plan-envelope-')));
  const target = path.join(root, 'target-must-stay-absent');
  let completed = false;

  try {
    const limit = 32 * 1024;
    const apply = (file: string) => configure(['apply', '--project-root', target, '--plan', file]);

    for (const schema of ['ConsumerConfigurationPlan/v1', 'ConsumerConfigurationPlan/v2']) {
      const body = JSON.stringify({ schema });
      const file = path.join(root, schema.replace('/', '-') + '.json');
      await writeFile(file, body + ' '.repeat(limit - Buffer.byteLength(body)));
      await Promise.resolve(expect(apply(file)).rejects.toBeInstanceOf(ZodError));
    }

    const retired = path.join(root, 'retired.json');
    await writeFile(retired, JSON.stringify({ ...plan, schema: 'ConsumerConfigurationPlan/v3' }));
    await Promise.resolve(expect(apply(retired)).rejects.toBeInstanceOf(ZodError));

    const oversized = path.join(root, 'oversized.json');
    await writeFile(oversized, Buffer.alloc(limit + 1, 255));
    await Promise.resolve(
      expect(apply(oversized)).rejects.toThrow(/configuration plan.*(?:too large|exceeds|oversized|bounded)/i),
    );

    const malformed = path.join(root, 'malformed.json');
    await writeFile(malformed, '{');
    await Promise.resolve(expect(apply(malformed)).rejects.toBeInstanceOf(SyntaxError));
    const invalidUtf8 = path.join(root, 'invalid-utf8.json');
    await writeFile(invalidUtf8, Buffer.from([255]));
    await Promise.resolve(expect(apply(invalidUtf8)).rejects.toBeInstanceOf(TypeError));
    expect(await readdir(root)).not.toContain('target-must-stay-absent');
    completed = true;
  } finally {
    if (completed) {
      expect(path.dirname(root)).toBe(parent);
      expect(path.basename(root).startsWith('vida-config-plan-envelope-')).toBe(true);
      await rm(root, { recursive: true, force: true });
    } else console.info('Retained plan-envelope fixture: ' + root);
  }
});

test('configure enforces mode options and adapts a closed public plan', () => {
  expect(requestFromPlan(plan, '/root')).toEqual({
    request: { projectRoot: '/root', repository: 'repo', projectMappings: ['app=.'], teamProjectGrants: ['team=app'] },
    binding,
    operationId: `config-${binding}`,
  });
  expect(() => requestFromPlan({ ...plan, extra: true }, '/root')).toThrow();
  expect(() => requestFromPlan({ ...plan, operation_id: 'other' }, '/root')).toThrow();
  expect(() =>
    requestFromPlan({ ...plan, request: { ...plan.request, projects: [{ id: 'app', root: '.', extra: 1 }] } }, '/root'),
  ).toThrow();
  expect(
    configureArguments([
      'resume',
      '--project-root',
      path.resolve('.'),
      '--repository',
      'repo',
      '--project',
      'app=.',
      '--allow-project',
      'team=app',
      '--operation',
      `config-${binding}`,
    ]).mode,
  ).toBe('resume');

  for (const args of [
    ['inspect', '--project-root', path.resolve('.'), '--project-root', path.resolve('.')],
    ['apply', '--project-root', path.resolve('.')],
    ['plan', '--project-root', path.resolve('.'), '--repository', 'repo', '--project', 'app=.', '--bundle', 'other'],
    ['resume', '--project-root', path.resolve('.'), '--repository', 'repo', '--project', 'app=.'],
  ])
    expect(() => configureArguments(args)).toThrow();
  const help = JSON.stringify(cliMetadataResult(['configure', '--help'], {}));

  for (const option of ['--plan', '--operation', '--allow-project', '--move-project']) expect(help).toContain(option);
});

test('configure help selects the arguments for the requested mode', () => {
  const selection = ['--project-root', '--repository', '--project', '--allow-project', '--move-project'];
  const model = ['--product-model', '--input', '--executor-model'];

  const options = {
    plan: [
      ...selection,
      '--operation',
      ...model,
      '--profile-target',
      '--profile-baseline',
      '--prewriter-target',
      '--actor',
      '--instruction-ref',
    ],
    inspect: ['--project-root'],
    apply: [
      '--project-root',
      '--plan',
      '--executor-model',
      '--profile-operation',
      '--prewriter-operation',
      '--approve-plan',
    ],
    resume: [...selection, '--operation', ...model, '--profile-operation', '--prewriter-operation', '--approve-plan'],
  };

  const helpDetails = z.object({ options: z.array(z.object({ name: z.string() })), example: z.string() });

  for (const [mode, names] of Object.entries(options)) {
    const help = cliMetadataResult(['configure', '--help', mode], {});
    expect(help).toMatchObject({ status: 'help', command: 'configure', mode });
    const details = helpDetails.parse(help);
    expect(details.options.map(({ name }) => name)).toEqual(names);
    expect(details.example).toStartWith(`vida-agent configure ${mode} `);
  }

  expect(() => cliMetadataResult(['configure', '--help', 'foreign'], {})).toThrow('unsupported configure help mode');
  expect(() => cliMetadataResult(['configure', '--help', 'plan', 'extra'], {})).toThrow('no surplus selectors');
});

test('relocation plan has a closed bounded projection and adapts moves', () => {
  const moving = {
    ...plan,
    request: {
      ...plan.request,
      projects: [{ id: 'app', root: 'new/app' }],
      project_moves: [{ id: 'app', oldRoot: 'old/app', newRoot: 'new/app' }],
    },
    changes: {
      ...plan.changes,
      relocation: {
        files: 4,
        directories: 2,
        source_directories_retained: 2,
        source_empty_directories_retained: 1,
        projection: 'plan_only',
      },
    },
  };

  expect(requestFromPlan(moving, '/root').request.projectMoves).toEqual(['app=old/app:new/app']);

  const moveArgs = [
    '--project-root',
    path.resolve('.'),
    '--repository',
    'repo',
    '--project',
    'app=new/app',
    '--move-project',
    'app=old/app:new/app',
  ];

  for (const mode of ['plan', 'resume'] as const) {
    const operation = mode === 'resume' ? ['--operation', plan.operation_id] : [];
    expect(configureArguments([mode, ...moveArgs, ...operation])).toMatchObject({
      mode,
      projectMoves: ['app=old/app:new/app'],
    });
  }

  const relocation = moving.changes.relocation;

  for (const bad of [
    { ...moving, request: { ...moving.request, project_moves: [] } },
    { ...moving, request: { ...moving.request, project_moves: [{ ...moving.request.project_moves[0], extra: true }] } },
    { ...moving, request: { ...moving.request, project_moves: [{ id: 'app', oldRoot: 'old:bad', newRoot: 'new' }] } },
    { ...moving, request: { ...moving.request, project_moves: [{ id: '@', oldRoot: 'old/app', newRoot: 'new/app' }] } },
    { ...moving, request: { ...moving.request, project_moves: [{ id: 'app', oldRoot: '../x', newRoot: 'new/app' }] } },
    {
      ...moving,
      request: { ...moving.request, project_moves: [{ id: 'app', oldRoot: 'old/app', newRoot: 'bad root' }] },
    },
    { ...moving, changes: { ...moving.changes, relocation: { ...relocation, extra: 1 } } },
    ...[-1, 0.5, 10001, Number.MAX_SAFE_INTEGER, NaN].map((files) => ({
      ...moving,
      changes: { ...moving.changes, relocation: { ...relocation, files } },
    })),
    { ...moving, changes: { ...moving.changes, relocation: { ...relocation, source_directories_retained: 0 } } },
    { ...moving, changes: { ...moving.changes, relocation: { ...relocation, source_empty_directories_retained: 3 } } },
    { ...moving, changes: { ...moving.changes, relocation: 'none' } },
    { ...plan, changes: { ...plan.changes, relocation } },
  ])
    expect(() => requestFromPlan(bad, '/root')).toThrow();
  expect(() =>
    configureArguments([
      'apply',
      '--project-root',
      path.resolve('.'),
      '--plan',
      'plan.json',
      '--move-project',
      'app=old:new',
    ]),
  ).toThrow();
});

test('parse errors have no effects and inspect is read-only', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-config-cli-')));
  let completed = false;

  try {
    for (const [flag, value] of [
      ['--bundle', 'x'],
      ['--move-project', 'a=old:new'],
    ] as const) {
      await expectRejection(
        configure(['apply', '--project-root', root, '--plan', 'ignored', flag, value]),
        'Invalid configure option',
      );
      expect(await readdir(root)).toEqual([]);
    }

    expect(await configure(['inspect', '--project-root', root])).toEqual({ status: 'no_pending' });
    expect(await readdir(root)).toEqual([]);
    completed = true;
  } finally {
    if (completed) await rm(root, { recursive: true, force: true });
  }
});

test('CLI awaits asynchronous operation before writing output', async () => {
  const result = {
    status: 'completed',
    operation_id: 'fixture-operation',
    maintenance_held: false,
    writes_yaml: false,
    writes_receipt: false,
  };

  const pending = Promise.withResolvers<typeof result>();
  const errors: string[] = [];
  const exit = { exitCode: undefined };
  const output: string[] = [];

  const completion = main(
    ['inspect'],
    { log: (value: string) => output.push(value), error: (value: string) => errors.push(value) },
    exit,
    true,
    () => pending.promise,
  );

  expect(output).toEqual([]);
  expect(errors).toEqual([]);
  pending.resolve(result);
  await completion;
  expect(errors).toEqual([]);
  expect(exit.exitCode).toBeUndefined();
  expect(output).toEqual([
    '{"status":"completed","operation_id":"fixture-operation","maintenance_held":false,"writes_yaml":false,"writes_receipt":false}',
  ]);
});

test('configure keeps profile planning and approval separate from executor changes', () => {
  const projectRoot = path.resolve('.');
  const root = ['--project-root', projectRoot];
  const operationId = 'profile-config-test';
  const targetPath = 'agent-runtime.config.v1.yaml';
  const baselinePath = 'accepted.yaml';
  const profile = ['--profile-target', targetPath, '--profile-baseline', baselinePath, '--operation', operationId];

  expect(configureArguments(['plan', ...root, ...profile, '--actor', 'local', '--instruction-ref', 'ref'])).toEqual({
    mode: 'plan',
    profileRebind: {
      mode: 'plan',
      projectRoot,
      targetPath,
      baselinePath,
      operationId,
      actor: 'local',
      instructionRef: 'ref',
    },
  });

  for (const mode of ['apply', 'resume'] as const) {
    const approval = [mode, ...root, '--profile-operation', operationId, '--approve-plan', binding];
    expect(configureArguments(approval)).toEqual({
      mode,
      profileRebind: { mode, projectRoot, operationId, approval: binding },
    });
    expect(() => configureArguments([...approval, '--executor-model', 'm'])).toThrow(
      'Profile rebind excludes other configuration inputs',
    );
  }
});

test('configure executor-model option is scoped to plan/apply/resume and exclusive', () => {
  const root = path.resolve('.');
  expect(configureArguments(['plan', '--project-root', root, '--executor-model', 'swe-2-flash-medium'])).toEqual({
    mode: 'plan',
    executorModel: 'swe-2-flash-medium',
    projectRoot: root,
  });
  expect(
    configureArguments([
      'resume',
      '--project-root',
      root,
      '--executor-model',
      'swe-2-flash-medium',
      '--operation',
      `config-${binding}`,
    ]),
  ).toEqual({ mode: 'resume', executorModel: 'swe-2-flash-medium', projectRoot: root, operation: `config-${binding}` });
  expect(configureArguments(['apply', '--project-root', root, '--plan', 'plan.json', '--executor-model', 'm'])).toEqual(
    { mode: 'apply', projectRoot: root, plan: 'plan.json', executorModel: 'm' },
  );

  for (const args of [
    ['inspect', '--project-root', root, '--executor-model', 'm'],
    ['plan', '--executor-model', 'm'],
    ['plan', '--project-root', root, '--executor-model', 'm', '--repository', 'repo'],
    ['plan', '--project-root', root, '--executor-model', 'm', '--project', 'app=.'],
    ['plan', '--project-root', root, '--executor-model', 'm', '--allow-project', 'team=app'],
    ['plan', '--project-root', root, '--executor-model', 'm', '--move-project', 'app=old:new'],
    ['plan', '--project-root', root, '--executor-model', 'm', '--input', 'setup.json'],
    ['plan', '--project-root', root, '--executor-model', 'm', '--product-model', 'setup.yaml'],
    ['resume', '--project-root', root, '--executor-model', 'm'],
    ['resume', '--project-root', root, '--executor-model', 'm', '--operation', 'op', '--repository', 'repo'],
    ['apply', '--project-root', root, '--executor-model', 'm'],
    ['apply', '--project-root', root, '--plan', 'plan.json', '--executor-model', 'm', '--operation', 'op'],
  ])
    expect(() => configureArguments(args)).toThrow();
});

test('configure model arguments preserve mode, grants and moves while refusing mixed forms', () => {
  expect(
    configureArguments([
      'plan',
      '--product-model',
      'setup.yaml',
      '--allow-project',
      'team=app',
      '--move-project',
      'app=old:new',
      '--allow-project',
      'other=api',
      '--move-project',
      'api=before:after',
    ]),
  ).toEqual({
    mode: 'plan',
    setup: { file: 'setup.yaml' },
    teamProjectGrants: ['team=app', 'other=api'],
    projectMoves: ['app=old:new', 'api=before:after'],
  });
  expect(configureArguments(['resume', '--input', 'setup.json', '--operation', `config-${binding}`])).toEqual({
    mode: 'resume',
    setup: { file: 'setup.json' },
    teamProjectGrants: [],
    operation: `config-${binding}`,
  });

  expect(() =>
    configureArguments(['plan', '--product-model', 'one', '--input', 'two', '--executor-model', 'm']),
  ).toThrow('Choose either --product-model or --input.');

  for (const args of [
    ['plan', '--product-model', 'one', '--input', 'two'],
    ['plan', '--input', 'one', '--repository', 'repo', '--project', 'app=.'],
    ['inspect', '--project-root', path.resolve('.'), '--input', 'one'],
    ['apply', '--project-root', path.resolve('.'), '--plan', 'plan.json', '--input', 'one'],
    ['resume', '--input', 'one'],
  ])
    expect(() => configureArguments(args)).toThrow();
});
