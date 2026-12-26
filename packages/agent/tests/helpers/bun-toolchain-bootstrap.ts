import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { expectReturned } from './expect-rejection.ts';
import {
  checkManifest,
  executionBudget,
  findNpmCli,
  main,
  pinnedEnvironment,
  readPin,
  resolvePinnedBun,
  runPinnedBun,
  standaloneEnvironment,
  standaloneRuntime,
  syncPin,
} from '../../bin/bun.ts';
import { isNumberValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { recordLaunch, type LauncherCall, systemError, success, retainFailedFixture } from './bun-toolchain-fixture.ts';

export const bootstrapCases = {
  'one pin owns the checked package metadata'() {
    const pin = expectReturned(() => readPin());
    assert.match(pin, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    assert.equal(Bun.version, pin, 'toolchain tests must run under the selected pinned Bun');
    assert.doesNotThrow(() => checkManifest(path.resolve(import.meta.dirname, '../..'), pin));
  },
  'current toolchain gaps: ambient helper defaults preserve caller state'() {
    retainFailedFixture(({ root, pin }) => {
      assert.deepEqual(standaloneRuntime(), standaloneRuntime(process.env));
      assert.ok(JSON.stringify(standaloneEnvironment()) === JSON.stringify(standaloneEnvironment(process.env)));
      const before = { ...process.env };
      assert.ok(
        JSON.stringify(pinnedEnvironment(process.execPath, undefined, root)) ===
          JSON.stringify(pinnedEnvironment(process.execPath, process.env, root)),
      );
      assert.ok(JSON.stringify(process.env) === JSON.stringify(before), 'default helpers changed ambient variables');

      const resolveNpm = (implicit: boolean): string => {
        try {
          return implicit ? findNpmCli() : findNpmCli(process.execPath);
        } catch (error: unknown) {
          assert.ok(error instanceof Error);
          assert.equal(error.message, 'Pinned Bun bootstrap requires Node.js with npm installed.');

          return error.message;
        }
      };

      assert.equal(resolveNpm(true), resolveNpm(false));
      assert.equal(resolvePinnedBun(), process.execPath);
      assert.equal(readPin(), pin);
      const budget = executionBudget(10_000, 0);
      assert.ok(budget.remaining() > 0 && budget.remaining() <= 10_000);
      const child = budget.child(5_000);
      assert.ok(child.deadline <= budget.deadline);
      assert.ok(child.remaining() > 0 && child.remaining() <= 4_000);
    });
  },
  'current toolchain gaps: pin sync repairs absent engines and preserves CRLF'() {
    retainFailedFixture(({ root, pin }) => {
      const file = path.join(root, 'package.json');
      writeFileSync(file, '{\r\n  "name": "fixture",\r\n  "packageManager": "bun@0.0.0"\r\n}\r\n');
      assert.throws(() => checkManifest(root, pin), /Bun manifest mirrors differ/);
      assert.equal(syncPin(root), true);
      const bytes = readFileSync(file, 'utf8');
      assert.ok(bytes.includes('\r\n'));
      assert.equal(bytes.replaceAll('\r\n', '').includes('\n'), false);
      const manifest: unknown = JSON.parse(bytes);
      assert.ok(isObjectValue(manifest) && manifest !== null);
      const packageManager: unknown = Object.getOwnPropertyDescriptor(manifest, 'packageManager')?.value;
      const engines: unknown = Object.getOwnPropertyDescriptor(manifest, 'engines')?.value;
      assert.equal(packageManager, `bun@${pin}`);
      assert.deepEqual(engines, { bun: pin });
      assert.doesNotThrow(() => checkManifest(root, pin));
      assert.equal(syncPin(root), false);
    });
  },
  'current toolchain gaps: a missing probe PID stays unknown without a cleanup attempt'() {
    retainFailedFixture(({ root }) => {
      let cleanupCalls = 0;
      assert.throws(
        () =>
          resolvePinnedBun({
            root,
            executable: path.join(root, 'selected-bun'),
            spawn: () => ({ status: null, error: systemError('ETIMEDOUT') }),
            cleanup: () => {
              cleanupCalls++;

              return { status: 0 };
            },
          }),
        (error) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /Cleanup outcome: unknown/);
          assert.equal(error.message.includes('cleanup was attempted'), false);

          return true;
        },
      );
      assert.equal(cleanupCalls, 0);
      assert.throws(
        () => resolvePinnedBun({ root, executable: path.join(root, 'selected-bun'), spawn: () => ({ status: 0 }) }),
        /Resolved Bun is ; .bun-version requires/,
      );
    });
  },
  'current toolchain gaps: failed PATH probe resolves through the adjacent exact npm CLI'() {
    retainFailedFixture(({ root, pin }) => {
      const directory = path.join(root, 'PATH Bun');
      mkdirSync(directory);
      const candidate = path.join(directory, process.platform === 'win32' ? 'bun.exe' : 'bun');
      writeFileSync(candidate, 'inert PATH candidate');
      const node = path.join(root, 'node-fixture');
      writeFileSync(node, 'inert node path; never executed');
      const npm = path.join(root, 'node_modules/npm/bin/npm-cli.js');
      mkdirSync(path.dirname(npm), { recursive: true });
      writeFileSync(npm, 'inert npm path; never executed');
      const selected = path.join(root, 'resolved-bun');
      const calls: LauncherCall[] = [];

      const resolved = resolvePinnedBun({
        root,
        node,
        env: { PATH: directory, PATHEXT: '.exe' },
        spawn(command, argv, options) {
          calls.push({ command, argv, options });

          if (calls.length === 1) return { status: null, error: systemError('EACCES') };

          return success(calls.length === 2 ? selected : pin);
        },
      });

      assert.equal(resolved, selected);
      assert.equal(calls.length, 3);
      assert.equal(calls[0]?.command, realpathSync(candidate));
      assert.deepEqual(calls[0]?.argv, ['--version']);
      assert.equal(calls[1]?.command, node);
      assert.deepEqual(calls[1]?.argv, [
        npm,
        'exec',
        '--yes',
        '--package',
        `bun@${pin}`,
        '--',
        'bun',
        '-e',
        'process.stdout.write(process.execPath)',
      ]);
      assert.equal(calls[2]?.command, selected);
      assert.deepEqual(calls[2]?.argv, ['--version']);
    });
  },
  'current toolchain gaps: supplied coverage budget stays authoritative and default root is retained'() {
    retainFailedFixture(({ root, pin }) => {
      const calls: LauncherCall[] = [];
      const budget = executionBudget(10_000, 1_000);
      assert.equal(
        runPinnedBun(['tooling/run-bun-coverage.ts'], {
          root,
          cwd: root,
          budget,
          executable: path.join(root, 'coverage-bun'),
          spawn: recordLaunch(calls, (attempt) => success(attempt === 1 ? pin : '')),
        }),
        0,
      );
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1]?.argv, ['tooling/run-bun-coverage.ts']);
      const timeout = calls[1]?.options.timeout;
      assert.ok(isNumberValue(timeout) && timeout > 0 && timeout <= 9_000);
      assert.equal(calls[1]?.options.env?.VIDA_COVERAGE_REVIEW_CLOCK_POLICY, undefined);
      calls.length = 0;
      assert.equal(
        runPinnedBun(['--version'], {
          executable: process.execPath,
          spawn: recordLaunch(calls, (attempt) => success(attempt === 1 ? pin : '')),
        }),
        0,
      );
      assert.equal(path.resolve(String(calls[0]?.options.cwd)), path.resolve(import.meta.dirname, '../..'));
      assert.equal(calls[1]?.options.cwd, process.cwd());
    });
  },
  'current toolchain gaps: callable main keeps idempotent sync and precise failure envelopes'() {
    const root = path.resolve(import.meta.dirname, '../..');
    const pin = readPin(root);
    assert.doesNotThrow(() => checkManifest(root, pin));
    const file = path.join(root, 'package.json');
    const before = readFileSync(file, 'utf8');
    const output: unknown[][] = [];
    const errors: unknown[][] = [];

    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      output.push(args);
    });

    const errorLog = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });

    const savedArgv = process.argv;

    try {
      process.argv = [savedArgv[0]!, path.join(root, 'bin/bun.ts'), '--sync-pin'];
      main();
      assert.deepEqual(output, [['Bun manifest mirrors already current.']]);
      assert.equal(syncPin(), false);

      for (const [failure, message, status] of [
        [Object.assign(new Error('fixture read failure'), { exitCode: 23 }), 'fixture read failure', 23],
        [17, '17', 1],
      ] as const) {
        const read = spyOn(fs, 'readFileSync').mockImplementation(() => {
          throw failure;
        });

        const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};

        try {
          main({ args: ['--version'], exit });
        } finally {
          read.mockRestore();
        }

        assert.equal(exit.exitCode, status);
        assert.deepEqual(errors.at(-1), [message]);
      }
    } finally {
      process.argv = savedArgv;
      log.mockRestore();
      errorLog.mockRestore();
    }

    assert.equal(readFileSync(file, 'utf8'), before);
  },
  'current toolchain gaps: canonical native version dispatch uses the selected pin'() {
    const root = path.resolve(import.meta.dirname, '../..');

    const child = spawnSync(
      process.execPath,
      [
        '--no-env-file',
        '--no-install',
        '--config=' + path.join(root, 'bunfig.toml'),
        path.join(root, 'bin/bun.ts'),
        '--version',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      },
    );

    assert.equal(child.error, undefined);
    assert.equal(child.signal, null);
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, readPin(root) + '\n');
    assert.equal(child.stderr, '');
    assert.equal(runPinnedBun(['--version']), 0);
  },
  'current toolchain gaps: finite ancestor coverage policy stops before launching an expired child'() {
    const root = path.resolve(import.meta.dirname, '../..');
    const before = readFileSync(path.join(root, 'package.json'), 'utf8');

    const child = spawnSync(
      process.execPath,
      [
        '--no-env-file',
        '--no-install',
        '--config=' + path.join(root, 'bunfig.toml'),
        path.join(root, 'bin/bun.ts'),
        'tooling/run-bun-coverage.ts',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        env: { ...process.env, VIDA_PINNED_COMMAND_BUDGET_MS: '4000', VIDA_PINNED_COMMAND_DEADLINE_MS: '1' },
      },
    );

    assert.equal(child.error, undefined);
    assert.equal(child.signal, null);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.equal(child.stderr, 'Execution budget exhausted before child launch.\n');
    assert.equal(readFileSync(path.join(root, 'package.json'), 'utf8'), before);
  },
  'direct CLI entrypoint handles idempotent pin sync and an expired launch deadline'() {
    const root = path.resolve(import.meta.dirname, '../..');
    const entry = path.join(root, 'bin/bun.ts');
    const manifest = path.join(root, 'package.json');
    const before = readFileSync(manifest, 'utf8');
    assert.doesNotThrow(() => checkManifest(root, readPin(root)));

    const sync = spawnSync(process.execPath, [entry, '--sync-pin'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5_000,
    });

    assert.equal(sync.error, undefined);
    assert.equal(sync.signal, null);
    assert.equal(sync.status, 0, sync.stderr);
    assert.equal(sync.stdout.trim(), 'Bun manifest mirrors already current.');
    assert.equal(readFileSync(manifest, 'utf8'), before, 'the idempotent CLI branch must preserve Source bytes');

    const expired = spawnSync(process.execPath, [entry, '--version'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5_000,
      env: { ...process.env, VIDA_PINNED_COMMAND_DEADLINE_MS: String(Date.now() - 1_000) },
    });

    assert.equal(expired.error, undefined);
    assert.equal(expired.signal, null);
    assert.equal(expired.status, 1);
    assert.match(expired.stderr, /Execution budget exhausted before child launch/);
    assert.equal(expired.stdout, '');
    assert.equal(readFileSync(manifest, 'utf8'), before, 'the rejected CLI launch must preserve Source bytes');
  },
};
