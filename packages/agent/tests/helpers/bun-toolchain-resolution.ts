import assert from 'node:assert/strict';

import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolvePinnedBun, runPinnedBun } from '../../bin/bun.ts';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';
import {
  recordLaunch,
  type LauncherCall,
  readPackageManifest,
  systemError,
  fixture,
  success,
  assertVersionProbe,
} from './bun-toolchain-fixture.ts';

export const resolutionCases = {
  'default Bun host qualifies its actual executable before PATH and rejects a wrong pin'() {
    const { root, pin } = fixture();
    assert.equal(process.versions.bun, pin);
    const calls: LauncherCall[] = [];
    assert.equal(
      runPinnedBun(['--version'], {
        root,
        env: { PATH: '' },
      }),
      0,
    );

    assert.throws(
      () =>
        runPinnedBun(['run', 'tool'], {
          root,
          env: { PATH: '' },
          spawn: recordLaunch(calls, () => success('0.0.0')),
        }),
      /requires/,
    );
    assert.deepEqual(
      calls.map(({ command, argv }) => [command, argv]),
      [[process.execPath, ['--version']]],
    );
    assertVersionProbe(calls[0], root, { PATH: '' });
  },
  'Windows PATH resolution filters PATHEXT to supported executable suffixes'() {
    const { root, pin } = fixture();
    const directory = path.join(root, 'windows-path');
    const missing = path.join(root, 'missing-windows-path');
    mkdirSync(directory);
    mkdirSync(path.join(directory, 'bun.COM'));
    writeFileSync(path.join(root, 'bun.COM'), 'empty-path decoy');
    writeFileSync(path.join(directory, 'bun.CMD'), 'unsupported shell command');
    const executable = path.join(directory, 'bun.EXE');
    writeFileSync(executable, 'fixture Windows Bun');
    const pathValue = `${missing}${path.delimiter}${path.delimiter}"${directory}"`;

    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    assert.ok(platform?.configurable, 'the platform override must be restorable');
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });

    try {
      const calls: LauncherCall[] = [];

      const resolved = resolvePinnedBun({
        root,
        env: { Path: pathValue, PATHEXT: '.cmd;.COM;.EXE' },
        node: '/fixture-node',
        spawn: recordLaunch(calls, () => success(pin)),
      });

      assert.equal(resolved, realpathSync(executable));
      assert.equal(calls.length, 1, 'a matching PATHEXT executable should avoid npm resolution');
      assertVersionProbe(calls[0], root, { Path: pathValue, PATHEXT: '.cmd;.COM;.EXE' });

      const defaultExtensionCalls: LauncherCall[] = [];
      assert.equal(
        resolvePinnedBun({
          root,
          env: { Path: pathValue },
          node: '/fixture-node',
          spawn: recordLaunch(defaultExtensionCalls, () => success(pin)),
        }),
        realpathSync(executable),
      );
      assert.equal(defaultExtensionCalls.length, 1, 'the default PATHEXT should find the packaged executable');
      assertVersionProbe(defaultExtensionCalls[0], root, { Path: pathValue });

      const fallbackCalls: LauncherCall[] = [];
      assert.equal(
        resolvePinnedBun({
          root,
          env: {},
          node: '/fixture-node',
          npmCli: '/fixture-npm-cli.js',
          spawn: recordLaunch(fallbackCalls, (attempt) =>
            attempt === 1 ? success('/fixture/resolved-bun') : success(pin),
          ),
        }),
        '/fixture/resolved-bun',
      );
      assert.equal(fallbackCalls.length, 2, 'a missing PATH should use npm and verify its exact Bun version');
      assert.equal(fallbackCalls[0]!.command, '/fixture-node');
      assert.equal(fallbackCalls[0]!.argv[0], '/fixture-npm-cli.js');
      assertVersionProbe(fallbackCalls[1], root, {});
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  },
  'wrong-version PATH Bun falls back to npm exact pin and npm mismatch remains fatal'() {
    const { root, pin } = fixture();
    const directory = path.join(root, 'wrong-global');
    mkdirSync(directory);
    const global = path.join(directory, process.platform === 'win32' ? 'bun.exe' : 'bun');
    writeFileSync(global, 'fixture global binary');
    const pinned = path.join(root, 'npm-pinned-bun');

    for (const npmVersion of [pin, '99.0.0']) {
      const calls: LauncherCall[] = [];

      const run = () =>
        runPinnedBun(['test'], {
          root,
          env: { PATH: directory, PATHEXT: '.exe' },
          node: '/fixture-node',
          npmCli: '/npm-cli.js',
          spawn(command, argv, options) {
            calls.push({ command, argv, options });

            const result = [success('99.0.0'), success(pinned), success(npmVersion), { status: 0, signal: null }][
              calls.length - 1
            ];

            if (!result) throw new Error('Launcher fixture received an unexpected extra call.');

            return result;
          },
        });

      if (npmVersion === pin) assert.equal(run(), 0);
      else assert.throws(run, /requires/);
      assert.equal(calls[0]!.command, global);
      assert.equal(calls[1]!.command, '/fixture-node');
      assert.ok(calls[1]!.argv.includes(`bun@${pin}`));
      assert.equal(calls[2]!.command, pinned);
      assert.equal(calls.length, npmVersion === pin ? 4 : 3, 'never run command with an npm version mismatch');
    }
  },
  'absolute coverage entry aliases retain the bounded launcher profile'() {
    const { root, pin } = fixture();
    const calls: LauncherCall[] = [];
    const entry = path.resolve(root, 'tooling/run-bun-coverage.ts');
    runPinnedBun([entry], {
      root,
      cwd: root,
      executable: path.join(root, 'coverage-bun'),
      spawn: recordLaunch(calls, (attempt) => (attempt === 1 ? success(pin) : success(''))),
    });
    const launch = calls[1];
    assert.ok(launch);
    assert.ok(isNumberValue(launch.options.timeout) && launch.options.timeout <= 300_000);
  },
  'manifest mismatch fails before matching PATH Bun can be probed'() {
    const { root, pin } = fixture();
    const directory = path.join(root, 'PATH Bun');
    mkdirSync(directory);
    writeFileSync(path.join(directory, process.platform === 'win32' ? 'bun.exe' : 'bun'), 'fixture binary');
    const manifest = readPackageManifest(path.join(root, 'package.json'));
    manifest.engines.bun = '99.0.0';
    writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest));
    assert.throws(
      () =>
        runPinnedBun([], {
          root,
          env: { PATH: directory, PATHEXT: '.exe' },
          spawn: () => assert.fail('pin metadata must fail before spawn'),
        }),
      /manifest mirrors differ/,
    );
    assert.notEqual(manifest.engines.bun, pin);
  },
  'reuses a supplied pinned executable, still verifies its version, and cleans up on command timeout'() {
    const { root, pin } = fixture();
    const executable = path.join(root, 'resolved-bun');
    const calls: LauncherCall[] = [];
    const cleaned: number[] = [];
    assert.throws(
      () =>
        runPinnedBun(['test', 'tests/smoke.test.ts'], {
          root,
          executable,
          timeoutMs: 123,
          cleanup(pid) {
            cleaned.push(pid);
          },
          spawn(command, argv, options) {
            calls.push({ command, argv, options });

            if (calls.length === 1) return success(pin);

            return { status: null, signal: 'SIGKILL', error: systemError('ETIMEDOUT'), pid: 31337 };
          },
        }),
      /Pinned Bun command failed \(SIGKILL\)\. Timed out after \d+ ms; process-tree cleanup was attempted\./,
    );
    assert.deepEqual(cleaned, [31337]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.command, executable);
    assert.deepEqual(calls[0]!.argv, ['--version']);
    const timeout = calls[1]!.options.timeout;
    assert.ok(isNumberValue(timeout) && timeout > 0 && timeout <= 123);
    assert.equal(calls[1]!.options.detached, process.platform !== 'win32');
  },
  'successful timeout cleanup does not swallow the primary payload timeout'() {
    const { root, pin } = fixture();
    const timeoutError = systemError('ETIMEDOUT', 'payload exceeded its allowance');
    let cleanupCalls = 0;
    let calls = 0;
    let thrown: unknown;

    try {
      runPinnedBun(['test', 'tests/smoke.test.ts'], {
        root,
        executable: '/fixture/pinned-bun',
        timeoutMs: 123,
        cleanup() {
          cleanupCalls++;

          return { status: 0 };
        },
        spawn() {
          calls++;

          return calls === 1 ? success(pin) : { status: null, signal: 'SIGKILL', error: timeoutError, pid: 31337 };
        },
      });
    } catch (error: unknown) {
      thrown = error;
    }

    assert.equal(calls, 2, 'the version probe must finish before the payload timeout');
    assert.ok(thrown instanceof Error, 'the caller must surface the primary payload failure after cleanup');
    assert.match(
      thrown.message,
      /Timed out after \d+ ms; process-tree cleanup was attempted\. Cleanup outcome: command_succeeded\./,
    );
    const thrownCause: unknown = 'cause' in thrown ? thrown.cause : undefined;
    const thrownTimedOut: unknown = 'timedOut' in thrown ? thrown.timedOut : undefined;
    assert.equal(thrownCause, timeoutError);
    assert.equal(thrownTimedOut, true);
    assert.equal(cleanupCalls, 1, 'the cleanup observation must complete before the caller rethrows the primary error');
  },
  'pinned command preserves the payload spawn error as its cause'() {
    const { root, pin } = fixture();
    const payloadError = systemError('ENOENT', 'payload executable disappeared');
    let calls = 0;
    let thrown: unknown;

    try {
      runPinnedBun(['test', 'tests/smoke.test.ts'], {
        root,
        executable: '/fixture/pinned-bun',
        env: {},
        spawn() {
          calls++;

          return calls === 1 ? success(pin) : { status: null, signal: null, error: payloadError };
        },
      });
    } catch (error: unknown) {
      thrown = error;
    }

    assert.equal(calls, 2, 'the version probe succeeds before the payload launch fails');
    assert.ok(thrown instanceof Error);
    assert.equal(thrown.message, 'Pinned Bun command failed.');
    const thrownExitCode: unknown = 'exitCode' in thrown ? thrown.exitCode : undefined;
    const thrownCause: unknown = 'cause' in thrown ? thrown.cause : undefined;
    const causeCode: unknown = thrownCause instanceof Error && 'code' in thrownCause ? thrownCause.code : undefined;
    assert.equal(thrownExitCode, 1);
    assert.equal(thrownCause, payloadError);
    assert.equal(causeCode, 'ENOENT');
  },
};
