import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { expectReturned } from './expect-rejection.ts';
import {
  boundedSpawnSync,
  executionBudget,
  commandOutcomeUnknown,
  requireTerminalCommand,
  findNpmCli,
  pinnedEnvironment,
  readPin,
  runPinnedBun,
  syncPin,
} from '../../bin/bun.ts';
import { isNumberValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { parallelGatePhases } from '../../tooling/gate-parallel.js';
import { readPackageManifest, systemError, fixture, moduleUrl } from './bun-toolchain-fixture.ts';

export const environmentCases = {
  'cleanup keeps the report half of a case reserve and skips a spent allowance'() {
    const reserved = executionBudget(5_000, 1_000);
    assert.ok(reserved.cleanupTimeout() > 0 && reserved.cleanupTimeout() <= 500);
    boundedSpawnSync(
      () => ({ status: null, pid: 31337, error: systemError('ETIMEDOUT') }),
      'fixture',
      [],
      { budget: reserved, timeout: 10 },
      'short child cleanup fixture',
      (pid, allowance) => {
        assert.equal(pid, 31337);
        assert.ok(allowance > 0 && allowance <= 500);

        return { status: 0 };
      },
    );
    const unpartitioned = executionBudget(1_000, 0).cleanupTimeout();
    assert.ok(unpartitioned > 0 && unpartitioned <= 1_000);
    const budget = executionBudget(150, 100);

    const result = boundedSpawnSync(
      () => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 110);

        return { status: 0, pid: 31337, error: systemError('ETIMEDOUT') };
      },
      'fixture',
      [],
      { budget, timeout: 10 },
      'spent cleanup fixture',
      () => assert.fail('spent cleanup consumed the report reserve'),
    );

    assert.equal(result.cleanupTimeoutMs, 0);
    assert.equal(result.cleanupAttempted, false);
    assert.equal(result.cleanupOutcome, 'unknown');
    const childElapsedMs = result.childElapsedMs;
    assert.ok(isNumberValue(childElapsedMs) && childElapsedMs >= 100);
    const elapsedMs = result.elapsedMs;
    assert.ok(isNumberValue(elapsedMs) && elapsedMs >= childElapsedMs);
    assert.equal(commandOutcomeUnknown(result), true);
    assert.throws(() => requireTerminalCommand(result, 'spent cleanup fixture'), /uncertain command outcome/);
  },
  'an uncertain timed-out PATH probe cannot start an npm resolution retry'() {
    const { root } = fixture();
    const directory = path.join(root, 'PATH Bun');
    mkdirSync(directory);
    writeFileSync(path.join(directory, process.platform === 'win32' ? 'bun.exe' : 'bun'), 'fixture');
    const node = path.join(root, 'node-fixture');
    writeFileSync(node, 'inert node path; never executed');
    let calls = 0;
    assert.throws(
      () =>
        runPinnedBun([], {
          root,
          node,
          env: { PATH: directory, PATHEXT: '.exe' },
          cleanup: () => ({ status: 1 }),
          spawn: (command) => {
            calls++;
            assert.equal(command, realpathSync(path.join(directory, process.platform === 'win32' ? 'bun.exe' : 'bun')));

            return { pid: 31337, status: null, error: systemError('ETIMEDOUT') };
          },
        }),
      /Cleanup outcome: failed/,
    );
    assert.equal(calls, 1);
  },
  'forwarded duration cannot reset an expired earlier shell stage'() {
    const program = `const { boundedSpawnSync, executionBudget } = await import(${JSON.stringify(moduleUrl)});
    try { boundedSpawnSync(() => { throw new Error('unexpected child effect'); }, 'fixture', [],
      { budget: executionBudget(5000) }, 'forwarded stage'); process.exit(1); }
    catch (error) { if (!error.message.includes('budget exhausted')) throw error; console.log('spent'); }`;

    const result = spawnSync(process.execPath, ['-e', program], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5_000,
      env: {
        ...process.env,
        VIDA_PINNED_COMMAND_BUDGET_MS: '5000',
        VIDA_PINNED_COMMAND_DEADLINE_MS: String(Date.now() - 1),
      },
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'spent');
    let launched = false;
    assert.throws(
      () =>
        boundedSpawnSync(
          () => {
            launched = true;

            return { status: 0 };
          },
          'fixture',
          [],
          {
            env: { VIDA_PINNED_COMMAND_BUDGET_MS: 'not-a-duration' },
          },
          'malformed stage',
        ),
      /Invalid inherited/,
    );
    assert.equal(launched, false);
  },
  'npm native executable alias supplies bun to nested shells without selecting another binary'() {
    const { root } = fixture();
    const binaryDirectory = path.join(root, 'node_modules/bun/bin');
    const commandDirectory = path.join(root, 'node_modules/.bin');
    mkdirSync(binaryDirectory, { recursive: true });
    const executable = path.join(binaryDirectory, 'bun.exe');
    const command = path.join(commandDirectory, process.platform === 'win32' ? 'bun.exe' : 'bun');
    writeFileSync(executable, 'verified executable fixture');

    if (process.platform === 'win32') {
      symlinkSync(binaryDirectory, commandDirectory, 'junction');
    } else {
      mkdirSync(commandDirectory);
      symlinkSync(executable, command);
    }

    const selectedCommandEnvironment = expectReturned(() =>
      pinnedEnvironment(executable, { PATH: 'other-tools' }, root),
    );

    assert.equal(selectedCommandEnvironment.PATH, `${commandDirectory}${path.delimiter}other-tools`);

    if (process.platform === 'win32') {
      rmSync(commandDirectory, { recursive: true });
      const differentDirectory = path.join(root, 'other-package/bin');
      mkdirSync(differentDirectory, { recursive: true });
      writeFileSync(path.join(differentDirectory, 'bun.exe'), 'different executable');
      symlinkSync(differentDirectory, commandDirectory, 'junction');
    } else {
      rmSync(command);
      const different = path.join(binaryDirectory, 'different.exe');
      writeFileSync(different, 'different executable');
      symlinkSync(different, command);
    }

    const fallbackCommandEnvironment = expectReturned(() =>
      pinnedEnvironment(executable, { PATH: 'other-tools' }, root),
    );

    assert.equal(fallbackCommandEnvironment.PATH, `${binaryDirectory}${path.delimiter}other-tools`);
  },
  'Windows does not retain competing case variants of PATH'() {
    if (process.platform !== 'win32') return;
    const executable = path.resolve('cache', 'bun.exe');
    const env = expectReturned(() => pinnedEnvironment(executable, { PATH: 'first', Path: 'second', path: 'third' }));
    assert.deepEqual(
      Object.keys(env).filter((key) => key.toLowerCase() === 'path'),
      ['PATH'],
    );
    assert.equal(env.PATH, `${path.dirname(executable)}${path.delimiter}first`);
    const mixed = { Path: 'one', path: 'two' };
    const selected = expectReturned(() => pinnedEnvironment(executable, mixed));
    assert.equal(selected.Path, `${path.dirname(executable)}${path.delimiter}one`);
    assert.equal(selected.path, undefined);
    assert.equal(selected.PATH, undefined);
    assert.deepEqual(mixed, { Path: 'one', path: 'two' });
  },
  'Linux lowercase path remains caller data while pinnedEnvironment adds PATH'() {
    if (process.platform !== 'linux') return;
    const executable = path.resolve('cache', 'bun');
    const env = expectReturned(() => pinnedEnvironment(executable, { path: 'caller-path' }));
    assert.equal(env.path, 'caller-path');
    assert.equal(env.PATH, `${path.dirname(executable)}${path.delimiter}`);
  },
  'npm is resolved beside Node and ignores an injected npm_execpath'() {
    const { root } = fixture();
    const node = path.join(root, 'node.exe');
    writeFileSync(node, 'fixture executable identity');
    const injected = path.join(root, 'npm-cli.js');
    writeFileSync(injected, 'throw new Error("must never execute");');
    const prior = process.env.npm_execpath;
    process.env.npm_execpath = injected;

    try {
      assert.throws(() => findNpmCli(node), /npm installed/);
      const standard = path.join(root, 'node_modules/npm/bin/npm-cli.js');
      mkdirSync(path.dirname(standard), { recursive: true });
      writeFileSync(standard, 'fixture standard npm');
      assert.equal(findNpmCli(node), standard);
    } finally {
      if (prior === undefined) delete process.env.npm_execpath;
      else process.env.npm_execpath = prior;
    }
  },
  'sync replaces a hardlinked manifest without modifying the other file or leaving temporary files'() {
    const { root } = fixture();
    const file = path.join(root, 'package.json');
    const alias = path.join(root, 'outside-manifest.json');
    linkSync(file, alias);
    const original = readFileSync(alias, 'utf8');
    writeFileSync(path.join(root, '.bun-version'), '9.8.7');
    assert.equal(syncPin(root), true);
    assert.equal(readFileSync(alias, 'utf8'), original);
    assert.equal(readPackageManifest(file).engines?.bun, '9.8.7');
    assert.equal(
      readdirSync(root).some((name) => name.startsWith('.bun-pin-')),
      false,
    );
  },
  'every public developer script enters the pinned bootstrap without recursion'() {
    const manifest = readPackageManifest(path.resolve(import.meta.dirname, '../../package.json'));

    const publicTasks = Object.keys(manifest.scripts).filter(
      (name) => !name.endsWith(':pinned') && name !== 'toolchain:sync',
    );

    for (const task of publicTasks) {
      const script = manifest.scripts[`${task}:pinned`];
      assert.ok(script, `pinned ${task} script must exist`);
      assert.equal(
        manifest.scripts[task],
        task === 'test'
          ? 'bun bin/bun.ts run typecheck:pinned && bun bin/bun.ts tooling/gate-parallel.ts'
          : task === 'test:coverage'
            ? 'bun bin/bun.ts ../../tooling/agent/run-coverage.ts'
            : `bun bin/bun.ts run ${task}:pinned`,
      );
      assert.equal(script.includes(`run ${task} `), false);

      for (const [, bunHost, dependency] of script.matchAll(/\bbun run (--bun )?([\w:-]+)/g)) {
        assert.ok(dependency, 'nested pinned command must include a task name');

        if (bunHost) {
          interface BinaryOwners {
            [name: string]: string;
          }

          const binaryOwners: BinaryOwners = { stryker: '@stryker-mutator/core' };
          const owner = binaryOwners[dependency];
          assert.ok(owner, `Bun-hosted binary ${dependency} must have a declared owner`);
          assert.equal(manifest.scripts[dependency], undefined, 'a binary leaf must not hide an unpinned script');

          const installed: unknown = JSON.parse(
            readFileSync(path.resolve(import.meta.dirname, '../../node_modules', owner, 'package.json'), 'utf8'),
          );

          assert.ok(installed && isObjectValue(installed) && 'name' in installed && installed.name === owner);
          assert.ok('bin' in installed && installed.bin && isObjectValue(installed.bin));
          assert.ok(dependency in installed.bin);
          const dependencyValue: unknown = Object.getOwnPropertyDescriptor(installed.bin, dependency)?.value;
          assert.ok(isStringValue(dependencyValue));
          continue;
        }

        assert.ok(dependency.endsWith(':pinned'), `nested ${dependency} must retain pinned execution`);
        assert.ok(manifest.scripts[dependency], `nested ${dependency} must exist`);
      }
    }
  },
  'public test phases assign each literal test file to one phase'() {
    const manifest = readPackageManifest(path.resolve(import.meta.dirname, '../../package.json'));

    const phaseMemberships = parallelGatePhases.map((phase) => {
      const script = manifest.scripts[phase];
      assert.ok(script, `public test phase ${phase} must exist`);

      const files = [...script.matchAll(/tests\/(\S+\.(?:test|spec)\.(?:ts|mts|cts|tsx))(?=\s|$)/gu)].map((match) => {
        const file = match[1];
        assert.ok(file, `public test phase ${phase} must contain complete test paths`);

        return `tests/${file}`;
      });

      return { phase, files };
    });

    const memberships = phaseMemberships.flatMap(({ phase, files }) => files.map((file) => ({ phase, file })));
    assert.equal(
      new Set(memberships.map(({ file }) => file)).size,
      memberships.length,
      'a literal test file must belong to only one public test phase',
    );

    const phaseFiles = (phase: string): string[] =>
      phaseMemberships.find((membership) => membership.phase === phase)?.files ?? [];

    for (const file of [
      'tests/completed-source-report-recovery-cli.test.ts',
      'tests/completed-readonly-capture.test.ts',
    ]) {
      assert.equal(phaseFiles('test:repair:pinned').filter((candidate) => candidate === file).length, 1);
    }

    assert.ok(phaseFiles('test:run-entrypoint:pinned').includes('tests/terminal-owner-release.test.ts'));

    for (const file of [
      'tests/observed-testing.test.ts',
      'tests/observed-validation.test.ts',
      'tests/final-assurance-public.test.ts',
      'tests/documentation-policy.test.ts',
      'tests/public-cli-fixture-timing.test.ts',
      'tests/documentation-clear-custody.test.ts',
    ]) {
      assert.equal(phaseFiles('test:pinned').filter((candidate) => candidate === file).length, 1);
    }
  },
  'non-regular pin fails before package resolution, including Windows junctions'() {
    const { root } = fixture();
    const file = path.join(root, '.bun-version');
    rmSync(file);
    mkdirSync(file);
    assert.throws(() => runPinnedBun([], { root, spawn: () => assert.fail('must not spawn') }), /regular non-link/);
    rmSync(file, { recursive: true });
    const target = path.join(root, 'pin-target');

    if (process.platform === 'win32') mkdirSync(target);
    else
      writeFileSync(
        target,
        expectReturned(() => readPin()),
      );
    symlinkSync(target, file, process.platform === 'win32' ? 'junction' : 'file');
    assert.throws(() => runPinnedBun([], { root, spawn: () => assert.fail('must not spawn') }), /regular non-link/);
    assert.throws(() => syncPin(root), /regular non-link/);
  },
};
