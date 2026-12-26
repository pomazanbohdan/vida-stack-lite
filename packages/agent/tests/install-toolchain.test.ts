import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';

import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, spyOn, test } from 'bun:test';
import * as toolchain from '../bin/bun.ts';
import { assertCliSubprocess } from '../tooling/mutation-cli-child.ts';

import {
  install,
  installed,
  main,
  fixture,
  resetInstaller,
  observeReadFileSync,
  type Options,
} from './helpers/install-toolchain-fixture.ts';
import * as files from './helpers/install-toolchain-paths.ts';
import * as embedded from './helpers/install-toolchain-embedded.ts';
import * as node from './helpers/install-toolchain-node.ts';

afterEach(resetInstaller);

test.each([
  ['', SyntaxError],
  ['null', /package\.json must contain an object/],
  ['[]', /package\.json must contain an object/],
  ['42', /package\.json must contain an object/],
  ['{"engines":null}', /engines must contain an object/],
  ['{"engines":{"node":22}}', /engines\.node and engines\.npm must be strings/],
  ['{"engines":{"npm":10}}', /engines\.node and engines\.npm must be strings/],
  ['{"dependencies":[]}', /dependencies must map package names to version strings/],
  ['{"dependencies":{"fixture":1}}', /dependencies must map package names to version strings/],
] as const)('installer rejects malformed manifest %j before dispatch', (manifest, expected) => {
  const { root, manifest: file } = fixture();
  writeFileSync(file, manifest);
  assert.throws(() => install([], { root, runBun: () => assert.fail('invalid manifest must not dispatch') }), expected);
  assert.equal(readFileSync(file, 'utf8'), manifest);
});

test.each([
  [['--check', '--check'], /Usage:/],
  [['--unknown', 'value'], /Usage:/],
  [Array<string>(1), /Usage:/],
  [['--repository'], /Usage:/],
  [['--repository', 'one', '--repository', 'two'], /Usage:/],
  [['--repository', 'fixture'], /Initialization arguments must be all present/],
  [['--project', 'app=.'], /Initialization arguments must be all present/],
  [['--check', '--project', 'app=.'], /Initialization arguments must be all present/],
  [['--project-root', 'relative', '--repository', 'fixture', '--project', 'app=.'], /canonical absolute project root/],
] as const)('installer rejects invalid arguments %j before reading package inputs', (args, expected) => {
  const { root } = fixture();
  unlinkSync(path.join(root, 'package.json'));
  assert.throws(() => install(args, { root }), expected);
});

test('installer rejects invalid repository and relative Bun executable before dispatch', () => {
  const { root } = fixture();

  const args = (repository: string, project = root) => [
    '--project-root',
    project,
    '--repository',
    repository,
    '--project',
    'app=.',
  ];

  const options = { root, runBun: () => assert.fail('invalid arguments must not dispatch') };

  for (const partial of [
    ['--check', ...args('Invalid')],
    ['--project-root', root, '--repository', 'fixture'],
    ['--project-root', root, '--project', 'app=.'],
  ])
    assert.throws(() => install(partial, options), /Initialization arguments must be all present/);

  assert.throws(() => install(args('fixture', root + path.sep + '.'), options), /canonical absolute project root/);

  for (const repository of ['Invalid', 'fixture_suffix', 'a'.repeat(65)])
    assert.throws(() => install(args(repository), options), /Repository must be a lowercase slug/);
  assert.throws(() => install([], { ...options, bunExecutable: 'bun' }), /Bun executable must be an absolute path/);
});

test('installer validates mappings before statting the initialization project', () => {
  const { root } = fixture();
  const project = path.join(root, 'missing');
  const initialize = ['--project-root', project, '--repository', 'fixture'];
  assert.throws(
    () => install([...initialize, '--project', 'app=../outside'], { root }),
    /Project root must be a non-empty safe repository-relative path/,
  );
  assert.throws(() => install([...initialize, '--project', 'app=.'], { root }), { code: 'ENOENT' });
});

test('installer requires directories and preserves the pinned manifest defaults', () => {
  const { root, pin } = fixture();
  assert.throws(() => install(['--check'], { root: path.join(root, 'bun.lock') }), /requires non-link directories/);
  const manifest = path.join(root, 'package.json');
  writeFileSync(manifest, JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}` }));
  assert.throws(() => install(['--check'], { root }), /Bun manifest mirrors differ/);
  writeFileSync(manifest, JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}`, engines: { bun: pin } }));
  assert.equal(installed([], { root }).status, 'bun_dependencies_valid');
  const foreign = '0.0.0';
  writeFileSync(path.join(root, '.bun-version'), foreign + '\n');
  writeFileSync(
    manifest,
    JSON.stringify({ name: 'vida-agent', packageManager: `bun@${foreign}`, engines: { bun: foreign } }),
  );
  assert.throws(() => install(['--check'], { root }), /Bun version must equal package.json and .bun-version/);
});

test.each([
  ['portable lock reader prefers the primary file and accepts the packed fallback', files.packedFallback],
  ['installer inputs reject nonregular manifests and linked lockfiles', files.nonregularInputs],
  ['installer validates file kinds and every archive fallback directory', files.archiveDirectories],
  ['installer rejects a directory link in a file slot and a link above a protected file', files.protectedLinks],
  ['installer refuses linked package roots before accepting their regular files', files.linkedRoot],
  ['installer refuses a linked ancestor of a regular package root', files.linkedAncestor],
  ['installer checks each ancestor once per path observation, including the filesystem root', files.pathObservations],
] as const)('%s', (_title, check) => check(fixture()));

test('installer fingerprints each file boundary even when the concatenated payload matches', () => {
  const { root } = fixture();
  const left = path.join(root, 'bin/bun.ts');
  const right = path.join(root, 'bin/init.ts');
  writeFileSync(left, 'a');
  writeFileSync(right, '\u0000bc');
  assert.throws(
    () =>
      install([], {
        root,
        runBun: () => {
          writeFileSync(left, 'a\u0000');
          writeFileSync(right, 'bc');

          return 0;
        },
      }),
    { message: 'Installer inputs changed; stop and reconcile before retrying.' },
  );
});

test.each([
  ['embedded installer binds the root, delegates initialization and rechecks input bytes', embedded.embeddedInit],
  ['embedded prerequisites refuse a manifest change between snapshots', embedded.embeddedDrift],
  ['embedded public install --check stays in the running dispatcher', embedded.embeddedDispatch],
] as const)('%s', (_title, check) => check(fixture()));

test.each([
  ['Node-compatible installer path checks npm and resolves declared entries before initialization', node.nodeInit],
  ['Node-compatible installer refuses incompatible versions, failed probes and drift', node.nodeVersion],
  [
    'Node-compatible installer checks declared engines and accepts two-digit stable patch versions',
    node.declaredEngines,
  ],
  ['Node-compatible installer reports the captured dependency failure with bounded detail', node.dependencyFailure],
] as const)('%s', (_title, check) => check(fixture()));

test('default Bun installer check qualifies the absolute pinned host without Node or npm metadata', () => {
  const { root, pin } = fixture();

  const result = installed(['--check'], {
    root,
    env: { PATH: '' },
    runBun: () => assert.fail('check must not resolve or initialize dependencies'),
  });

  assert.equal(process.versions.bun, pin);
  assert.deepEqual(result, {
    status: 'prerequisites_valid',
    bun: pin,
    bun_executable: process.execPath,
    bun_pin: pin,
    runtime: 'bun',
    bun_resolution: 'not_checked',
    dependencies: 'not_checked',
    initialization: 'not_requested',
  });
  assert.equal(path.isAbsolute(String(result.bun_executable)), true);
});

test('Bun installer prerequisites check reads the manifest exactly three times', () => {
  const { root, manifest } = fixture();
  let reads = 0;

  const readForCounting = observeReadFileSync((file) => {
    if (file === manifest) reads++;
  });

  const reader = spyOn(nodeFs, 'readFileSync').mockImplementation(readForCounting);

  try {
    assert.equal(installed(['--check'], { root }).status, 'prerequisites_valid');
    assert.equal(reads, 3);
  } finally {
    reader.mockRestore();
  }
});

test('the direct installer entrypoint returns help, prerequisites and a usage failure', () => {
  const pin = toolchain.readPin();
  const entry = fileURLToPath(new URL('../bin/install.ts', import.meta.url));
  const config = fileURLToPath(new URL('../bunfig.toml', import.meta.url));

  const launch = (flag: string, check: Parameters<typeof assertCliSubprocess>[1]) =>
    assertCliSubprocess(
      {
        executable: process.execPath,
        argv: ['--no-env-file', '--no-install', '--config=' + config, entry, flag],
        options: { encoding: 'utf8', windowsHide: true, timeout: 4000 },
      },
      check,
    );

  launch('--help', (help) => {
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /"schema":"VidaAgentCommandResult\/v1"/);
    assert.match(help.stdout, /"status":"help"/);
    assert.match(help.stdout, /"command":"install"/);
  });
  launch('--check', (check) => {
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /"status":"prerequisites_valid"/);
    assert.match(check.stdout, /"runtime":"bun"/);
    assert.ok(check.stdout.includes(`"bun_pin":"${pin}"`));
  });
  launch('--invalid', (invalid) => {
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.equal(invalid.stdout, '');
    assert.match(invalid.stderr, /^Usage: vida-agent install /);
  });
});

test('the installer CLI preserves dependency exit status and formats thrown values', async () => {
  const badExitCode = Object.assign(new Error('dependency runner failed'), { exitCode: '17' });

  const hiddenExitCode = new Proxy(Object.assign(new Error('runner omitted exit code'), { exitCode: 17 }), {
    has(target, key) {
      return key !== 'exitCode' && Reflect.has(target, key);
    },
  });

  const { root } = fixture();
  await checkExit(root, () => 23, 23, 'Bun dependency entrypoint check failed.');

  for (const [failure, message] of [
    ['dependency runner refused the request', 'dependency runner refused the request'],
    [badExitCode, 'dependency runner failed'],
    [hiddenExitCode, 'runner omitted exit code'],
  ] as const)
    await checkExit(
      root,
      () => {
        throw failure;
      },
      1,
      message,
    );
});

async function checkExit(root: string, runBun: () => number, code: number, message: string) {
  const stderr = spyOn(console, 'error').mockImplementation(() => {});
  const exit = { exitCode: 0, exit: () => assert.fail('failure must record exit code without exiting') };

  try {
    await assert.doesNotReject(() => main({ args: [], options: { root, runBun }, exit }));
    assert.equal(exit.exitCode, code);

    assert.deepEqual(stderr.mock.calls, [[message]]);
  } finally {
    stderr.mockRestore();
  }
}

test('the installer reads a runner exit-code getter once', async () => {
  const { root } = fixture();
  let reads = 0;

  const failure = Object.defineProperty(new Error('runner failed'), 'exitCode', {
    get: () => (++reads === 1 ? 17 : 19),
  });

  await checkExit(
    root,
    () => {
      throw failure;
    },
    17,
    'runner failed',
  );
  assert.equal(reads, 1);
});

test('default Bun installer resolves a declared local dependency with its pinned executable and no Node PATH', () => {
  const { root } = fixture({ 'fixture-dependency': '1.0.0' });
  const dependency = path.join(root, 'node_modules/fixture-dependency');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(
    path.join(dependency, 'package.json'),
    JSON.stringify({ name: 'fixture-dependency', version: '1.0.0', exports: './index.ts' }),
  );
  writeFileSync(path.join(dependency, 'index.ts'), 'export const fixture = true;\n');
  const result = installed([], { root, env: { PATH: '' } });
  assert.equal(result.status, 'bun_dependencies_valid');
  assert.equal(result.initialization, 'not_requested');
});

test('missing declared dependency fails without installation or initialization effects', () => {
  const { root } = fixture({ 'vida-nonexistent-fixture-dependency': '1.0.0' });
  const before = readdirSync(root).sort();
  const lock = readFileSync(path.join(root, 'bun.lock'));
  assert.throws(() => install([], { root, env: { PATH: '' } }), /Bun dependency entrypoint check|Pinned Bun/u);
  assert.deepEqual(readdirSync(root).sort(), before);
  assert.deepEqual(readFileSync(path.join(root, 'bun.lock')), lock);
  assert.equal(existsSync(path.join(root, 'node_modules')), false);
});

for (const initialize of [false, true])
  test(`Bun installer preserves runner options and initialization order (init=${initialize})`, () => {
    const { root, pin } = fixture();
    const events: string[] = [];
    const env = { PATH: '' };

    const spawn: NonNullable<Options['spawn']> = () => assert.fail('injected runner owns dispatch');

    const projects = ['--project', 'app=.', '--project', 'docs=docs'];
    const args = initialize ? ['--repository', 'fixture', ...projects, '--project-root', root] : [];

    const runBun: Options['runBun'] = (argv, options) => {
      events.push(argv.includes('--eval') ? 'dependencies' : 'initialization');
      assert.deepEqual(options, { root, cwd: root, executable: process.execPath, timeoutMs: 1234, spawn, env });

      if (argv.includes('--eval')) {
        assert.deepEqual(argv.slice(0, 3), [
          '--no-env-file',
          '--no-install',
          `--config=${path.join(root, 'bunfig.toml')}`,
        ]);
        assert.equal(argv.at(-1), '[]');
      } else {
        assert.deepEqual(argv, [
          path.join(root, 'bin/init.ts'),
          '--project-root',
          root,
          '--repository',
          'fixture',
          ...projects,
        ]);
      }

      return 0;
    };

    const options = { root };

    for (const [key, label, value] of [
      ['bunExecutable', 'executable', process.execPath],
      ['runBun', 'runner', runBun],
      ['bunTimeoutMs', 'timeout', 1234],
      ['env', 'env', env],
      ['spawn', 'spawn', spawn],
    ] as const)
      Object.defineProperty(options, key, {
        enumerable: true,
        configurable: true,
        get() {
          events.push(label);

          return value;
        },
      });

    const result = installed(args, options);
    assert.deepEqual(events, [
      'executable',
      'runner',
      'timeout',
      'spawn',
      'spawn',
      'env',
      'env',
      'dependencies',
      ...(initialize ? ['initialization'] : []),
    ]);
    assert.deepEqual(result, {
      status: 'bun_dependencies_valid',
      bun_pin: pin,
      initialization: initialize ? 'delegated_successfully' : 'not_requested',
      runtime_activation: 'not_performed',
    });
  });

test('Bun check returns before reading runner options or dispatching a process', () => {
  const { root } = fixture();
  const fail = (): never => assert.fail('check must not read runner options');

  const options = { root };

  for (const key of ['runBun', 'bunTimeoutMs', 'spawn', 'env'])
    Object.defineProperty(options, key, { enumerable: true, get: fail });

  const result = installed(['--check'], options);
  assert.equal(result.status, 'prerequisites_valid');
});

test.each([
  'dependency-failure',
  'dependency-drift',
  'initialization-failure',
  'initialization-throw',
  'initialization-drift',
  'initialization-throw-and-drift',
] as const)('Bun installer retains causal guards for %s', (fault) => {
  const { root, argv } = fixture();
  const events: string[] = [];
  const bodyError = new Error('initializer body failed');

  const runBun: Options['runBun'] = (args) => {
    const dependency = args.includes('--eval');
    events.push(dependency ? 'dependencies' : 'initialization');

    if ((dependency && fault === 'dependency-drift') || (!dependency && fault.endsWith('drift')))
      writeFileSync(path.join(root, 'bun.lock'), 'foreign change\n');

    if (!dependency && fault.includes('throw')) throw bodyError;

    return (dependency && fault === 'dependency-failure') || (!dependency && fault === 'initialization-failure')
      ? 7
      : 0;
  };

  const expected = fault.includes('drift')
    ? /Installer inputs changed/
    : fault === 'dependency-failure'
      ? /Bun dependency entrypoint check failed/
      : /Project initialization failed/;

  const attempt = () => install(argv, { root, runBun });

  if (fault === 'initialization-throw') assert.throws(attempt, (error) => error === bodyError);
  else if (fault === 'dependency-failure' || fault === 'initialization-failure')
    assert.throws(attempt, (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, expected);
      assert.ok('exitCode' in error);
      assert.equal(error.exitCode, 7);

      return true;
    });
  else assert.throws(attempt, expected);
  assert.deepEqual(events, fault.startsWith('dependency-') ? ['dependencies'] : ['dependencies', 'initialization']);
});
