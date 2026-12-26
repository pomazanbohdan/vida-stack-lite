import assert from 'node:assert/strict';

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expectReturned } from './expect-rejection.ts';
import {
  boundedSpawnSync,
  executionBudget,
  commandOutcomeUnknown,
  pinnedEnvironment,
  runPinnedBun,
} from '../../bin/bun.ts';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type CommandResult,
  type LauncherSpawnOptions,
  invokeRuntimeArguments,
  systemError,
  fixture,
  moduleUrl,
  runProgram,
} from './bun-toolchain-fixture.ts';

export const deadlineCases = {
  'nested commands get one leading pinned directory even without PATH'() {
    const executable = path.resolve('cache', 'bun');
    const environment = expectReturned(() => pinnedEnvironment(executable, {}));
    assert.equal(environment.PATH, `${path.dirname(executable)}${path.delimiter}`);
  },
  'nested child allowances spend one deadline and fail before an exhausted launch'() {
    const parent = executionBudget(5_000, 100);
    const child = parent.child(20_000, 100);
    let options: LauncherSpawnOptions | undefined;
    boundedSpawnSync(
      (command, args, actual) => {
        options = actual;

        return { status: 0 };
      },
      'fixture',
      [],
      { budget: child, timeout: 20_000 },
      'budget fixture',
    );
    assert.ok(options);
    assert.ok(isNumberValue(options.timeout) && options.timeout > 0 && options.timeout <= 4_800);
    assert.ok(options.env);
    assert.equal(options.env.VIDA_PINNED_COMMAND_BUDGET_MS, String(options.timeout));
    assert.equal(Object.hasOwn(options, 'budget'), false);
    const spent = executionBudget(5_000, 0, performance.now() - 1);
    assert.throws(
      () =>
        boundedSpawnSync(
          () => assert.fail('expired budget spawned'),
          'fixture',
          [],
          { budget: spent },
          'spent fixture',
        ),
      /budget exhausted/,
    );
    assert.throws(() => parent.remaining(NaN), /positive integer/);
    assert.throws(() => executionBudget(0), /bounded integer/);
  },
  'unlimited phase and launcher preserve finite children without synthesizing a command deadline'() {
    const { root, pin } = fixture();

    const program = `import assert from 'node:assert/strict';
    const { executionBudget, boundedSpawnSync, runPinnedBun } = await import(${JSON.stringify(moduleUrl)});
    const phase = executionBudget();
    assert.equal(phase.deadline, Infinity);
    for (const timeout of [undefined, Infinity]) {
      const result = boundedSpawnSync((command, args, options) => {
        assert.equal(Object.hasOwn(options, 'timeout'), false);
        assert.equal(options.env.VIDA_PINNED_COMMAND_BUDGET_MS, undefined);
        assert.equal(options.env.VIDA_PINNED_COMMAND_DEADLINE_MS, undefined);
        return { status: 0 };
      }, 'fixture', [], { env: {}, timeout, budget: phase }, 'unlimited');
      assert.equal(result.status, 0);
      let calls = 0;
      assert.equal(runPinnedBun([], { root: ${JSON.stringify(root)}, executable: process.execPath,
        env: {}, timeoutMs: timeout, spawn(command, args, options) {
          calls++;
          if (calls === 1) return { status: 0, stdout: ${JSON.stringify(pin)} };
          assert.equal(Object.hasOwn(options, 'timeout'), false);
          assert.equal(options.env.VIDA_PINNED_COMMAND_BUDGET_MS, undefined);
          assert.equal(options.env.VIDA_PINNED_COMMAND_DEADLINE_MS, undefined);
          return { status: 17 };
        } }), 17);
      assert.equal(calls, 2);
    }
    boundedSpawnSync((command, args, options) => {
      assert.ok(options.timeout > 0 && options.timeout <= 5000);
      assert.equal(options.env.VIDA_PINNED_COMMAND_BUDGET_MS, String(options.timeout));
      return { status: 0 };
    }, 'fixture', [], { env: {}, budget: phase.child(5000, 100) }, 'finite child');
    console.log('unlimited-with-finite-children');`;

    assert.equal(
      runProgram(program, 5000, {
        ...process.env,
        VIDA_PINNED_COMMAND_BUDGET_MS: undefined,
        VIDA_PINNED_COMMAND_DEADLINE_MS: undefined,
      }),
      'unlimited-with-finite-children',
    );
  },
  'malformed optional command durations reject before any spawn or version probe'() {
    const { root } = fixture();

    for (const duration of [null, NaN, -1, -Infinity, 0, 1.5]) {
      const spawn = () => assert.fail('malformed duration launched a child');
      assert.throws(() => invokeRuntimeArguments(executionBudget, [duration]), /bounded integer/);
      assert.throws(
        () => invokeRuntimeArguments(boundedSpawnSync, [spawn, 'fixture', [], { timeout: duration }, 'invalid']),
        /positive integer/,
      );
      assert.throws(
        () =>
          invokeRuntimeArguments(runPinnedBun, [
            [],
            { root, executable: process.execPath, timeoutMs: duration, spawn },
          ]),
        /bounded integer/,
      );
    }
  },
  'a caller group opt-in keeps finite launcher deadlines in a separate POSIX group'() {
    const program = `import assert from 'node:assert/strict';
    const { boundedSpawnSync } = await import(${JSON.stringify(moduleUrl)});
    const posixGroup = process.platform !== 'win32';
    const launch = (options, expectedGroup, finite) => boundedSpawnSync((_command, _args, child) => {
      assert.equal(child.detached, expectedGroup);
      if (finite) assert.ok(child.timeout > 0 && child.timeout <= 5000);
      else assert.equal(child.timeout, undefined);
      return { status: 0 };
    }, 'fixture', [], options, 'group ownership');
    assert.equal(launch({}, posixGroup, false).status, 0);
    assert.equal(launch({ detached: false }, posixGroup && process.platform !== 'linux', false).status, 0);
    assert.equal(launch({ detached: false, timeout: 5000 }, posixGroup, true).status, 0);
    assert.equal(launch({ detached: false, env: { VIDA_PINNED_COMMAND_BUDGET_MS: '5000' } }, posixGroup, true).status, 0);`;

    runProgram(program, 5000, {
      ...process.env,
      VIDA_PINNED_COMMAND_BUDGET_MS: undefined,
      VIDA_PINNED_COMMAND_DEADLINE_MS: undefined,
    });
  },
  'an expired inherited deadline rejects before invoking the child launcher'() {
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
          { env: { VIDA_PINNED_COMMAND_DEADLINE_MS: String(Date.now() - 1_000) } },
          'expired inherited deadline',
        ),
      /Execution budget exhausted before child launch/,
    );
    assert.equal(launched, false);
  },
  'custom child environment cannot erase an inherited finite or expired host deadline'() {
    for (const spent of [false, true]) {
      const program = `import assert from 'node:assert/strict';
      const { boundedSpawnSync } = await import(${JSON.stringify(moduleUrl)});
      const launch = () => boundedSpawnSync((command, args, options) => {
        assert.equal(${spent}, false, 'expired host deadline launched');
        assert.ok(options.timeout > 0 && options.timeout <= 5000);
        assert.equal(options.env.VIDA_PINNED_COMMAND_BUDGET_MS, String(options.timeout));
        assert.ok(Number(options.env.VIDA_PINNED_COMMAND_DEADLINE_MS) <= Number(process.env.VIDA_PINNED_COMMAND_DEADLINE_MS));
        return { status: 0 };
      }, 'fixture', [], { env: {}, timeout: Infinity }, 'custom environment');
      if (${spent}) assert.throws(launch, /budget exhausted/); else assert.equal(launch().status, 0);
      console.log('host-deadline-preserved');`;

      assert.equal(
        runProgram(program, 5000, {
          ...process.env,
          VIDA_PINNED_COMMAND_BUDGET_MS: '5000',
          VIDA_PINNED_COMMAND_DEADLINE_MS: String(Date.now() + (spent ? -1 : 5000)),
        }),
        'host-deadline-preserved',
      );
    }
  },
  'timeout cleanup preserves successful, failed and unknown command observations'() {
    const observations: Array<[CommandResult | undefined, string]> = [
      [{ status: 0 }, 'command_succeeded'],
      [{ status: 1 }, 'failed'],
      [{ status: null, error: systemError('ETIMEDOUT') }, 'failed'],
      [undefined, 'unknown'],
    ];

    for (const [observation, expected] of observations) {
      const result = boundedSpawnSync(
        () => ({ status: null, pid: 31337, error: systemError('ETIMEDOUT') }),
        'fixture',
        [],
        { budget: executionBudget(1_000, 100), timeout: 100 },
        'cleanup fixture',
        (pid, remaining) => {
          assert.equal(pid, 31337);
          assert.ok(remaining > 0 && remaining <= 1_000);

          return observation;
        },
      );

      assert.equal(result.timedOut, true);
      assert.equal(result.cleanupAttempted, true);
      assert.equal(result.cleanupOutcome, expected);
      assert.notEqual(result.status, 0);
    }

    const thrown = boundedSpawnSync(
      () => ({ status: null, pid: 31337, error: systemError('ETIMEDOUT') }),
      'fixture',
      [],
      { timeout: 100 },
      'cleanup throw fixture',
      () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
    );

    assert.equal(thrown.cleanupAttempted, true);
    assert.equal(thrown.cleanupOutcome, 'failed');
    assert.equal(thrown.cleanupErrorCode, 'EACCES');

    const missingPid = boundedSpawnSync(
      () => ({ status: null, error: systemError('ETIMEDOUT') }),
      'fixture',
      [],
      { env: {} },
      'timeout without a PID',
    );

    assert.equal(missingPid.timedOut, true);
    assert.equal(missingPid.cleanupAttempted, false);
    assert.equal(missingPid.cleanupOutcome, 'unknown');
    assert.equal(commandOutcomeUnknown(missingPid), true);
  },
  'default Windows timeout cleanup retains taskkill spawn failure without targeting a process'() {
    if (process.platform !== 'linux') return;
    const { root } = fixture();
    const emptyPath = path.join(root, 'empty-command-path');
    mkdirSync(emptyPath);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    assert.ok(platform?.configurable);
    const previousPath = process.env.PATH;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    process.env.PATH = emptyPath;

    try {
      const result = boundedSpawnSync(
        () => ({ status: null, pid: 2_147_483_647, error: systemError('ETIMEDOUT') }),
        'fixture',
        [],
        { env: {}, timeout: 100 },
        'default Windows cleanup',
      );

      assert.equal(result.cleanupAttempted, true);
      assert.equal(result.cleanupOutcome, 'failed');
      assert.equal(result.cleanupErrorCode, 'ENOENT');
      assert.equal(commandOutcomeUnknown(result), true);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      Object.defineProperty(process, 'platform', platform);
    }
  },
};
