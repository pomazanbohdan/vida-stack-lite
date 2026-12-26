import assert from 'node:assert/strict';

import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { expectReturned } from './expect-rejection.ts';
import { checkManifest, executionBudget, readPin, runPinnedBun, syncPin } from '../../bin/bun.ts';
import { isBigIntValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type CommandResult,
  recordLaunch,
  type LauncherCall,
  readPackageManifest,
  isStatsValue,
  temporaryRoots,
  fixture,
  success,
  assertVersionProbe,
} from './bun-toolchain-fixture.ts';

export const manifestCases = {
  'sync rejects a changed manifest identity after staging and removes the stage'() {
    const { root } = fixture();
    const manifestPath = path.join(root, 'package.json');
    const originalManifest = readFileSync(manifestPath, 'utf8');
    writeFileSync(path.join(root, '.bun-version'), '9.8.7\n');
    const originalLstat = fs.lstatSync;
    let manifestStats = 0;

    function changedLstat(filePath: fs.PathLike): fs.Stats;
    function changedLstat(
      filePath: fs.PathLike,
      options?: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry?: true | undefined },
    ): fs.Stats;
    function changedLstat(
      filePath: fs.PathLike,
      options: fs.StatOptions & { bigint: true; throwIfNoEntry?: true | undefined },
    ): fs.BigIntStats;
    function changedLstat(
      filePath: fs.PathLike,
      options: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry: false },
    ): fs.Stats | undefined;
    function changedLstat(
      filePath: fs.PathLike,
      options: fs.StatOptions & { bigint: true; throwIfNoEntry: false },
    ): fs.BigIntStats | undefined;
    function changedLstat(
      filePath: fs.PathLike,
      options: fs.StatOptions & { throwIfNoEntry?: true | undefined },
    ): fs.Stats | fs.BigIntStats;
    function changedLstat(filePath: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined;
    function changedLstat(filePath: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined {
      const observed = originalLstat(filePath, options);

      if (observed === undefined) return observed;

      if (String(filePath) !== manifestPath || ++manifestStats !== 2) return observed;

      const stagedName = readdirSync(root).find((name) => name.startsWith('.bun-pin-'));
      assert.ok(stagedName, 'the real staged file exists at final identity revalidation');
      assert.equal(readPackageManifest(path.join(root, stagedName)).packageManager, 'bun@9.8.7');
      const changedHolder: unknown = Object.create(observed);

      if (!isStatsValue(changedHolder)) throw new Error('Changed lstat identity fixture is invalid.');
      const changedIdentity = changedHolder;

      const changedInode = isBigIntValue(observed.ino) ? (observed.ino === 0n ? 1n : 0n) : observed.ino === 0 ? 1 : 0;

      assert.equal(Reflect.set(changedIdentity, 'ino', changedInode), true);
      assert.notEqual(changedIdentity.ino, observed.ino);

      return changedIdentity;
    }

    const stat = spyOn(fs, 'lstatSync').mockImplementation(changedLstat);

    try {
      assert.throws(() => syncPin(root), {
        message: 'Bun pin or manifest changed during synchronization; retry against the current files.',
      });
    } finally {
      stat.mockRestore();
    }

    assert.equal(manifestStats, 2, 'the changed identity was injected only at final revalidation');
    assert.equal(readFileSync(manifestPath, 'utf8'), originalManifest, 'syncPin did not replace the manifest');
    assert.deepEqual(readdirSync(root).sort(), ['.bun-version', 'package.json'], 'the staged file was removed');
  },
  'sync rejects a symlink manifest without changing its target'() {
    if (process.platform !== 'linux') return;
    const { root, pin } = fixture();
    const manifest = path.join(root, 'package.json');
    const target = path.join(root, 'retained-manifest.json');
    const original = readFileSync(manifest, 'utf8');
    writeFileSync(target, original);
    rmSync(manifest);
    symlinkSync(target, manifest, 'file');

    assert.throws(() => syncPin(root), /Bun manifest must be a regular file/);
    assert.equal(readPin(root), pin);
    assert.equal(readFileSync(target, 'utf8'), original);
    assert.deepEqual(readdirSync(root).sort(), ['.bun-version', 'package.json', 'retained-manifest.json']);
  },
  'Linux sync rejects a package root reached through a real directory symlink'() {
    if (process.platform !== 'linux') return;
    const { root, pin } = fixture();
    let passed = false;

    try {
      const realParent = path.join(root, 'real-parent');
      const packageRoot = path.join(realParent, 'package-root');
      mkdirSync(packageRoot, { recursive: true });
      writeFileSync(path.join(packageRoot, '.bun-version'), `${pin}\n`);

      const manifest = {
        name: 'fixture',
        packageManager: 'bun@0.0.0',
        engines: { bun: '0.0.0' },
      };

      const manifestPath = path.join(packageRoot, 'package.json');
      const originalManifest = JSON.stringify(manifest);
      writeFileSync(manifestPath, originalManifest);
      const aliasParent = path.join(root, 'linked-parent');
      symlinkSync(realParent, aliasParent, 'dir');

      assert.throws(() => syncPin(path.join(aliasParent, 'package-root')), {
        message: 'Bun manifest root contains a symbolic link.',
      });
      assert.equal(readFileSync(manifestPath, 'utf8'), originalManifest);
      assert.deepEqual(readdirSync(packageRoot).sort(), ['.bun-version', 'package.json']);
      passed = true;
    } finally {
      if (!passed) {
        temporaryRoots.delete(root);
        console.error('Retained failed symlinked Bun manifest root fixture: ' + root);
      }
    }
  },
  'invalid pins fail before package resolution'() {
    const { root, pin } = fixture();
    assert.equal(
      expectReturned(() => readPin(root)),
      pin,
    );
    assert.doesNotThrow(() => checkManifest(root, pin), 'negative pin cases start from a valid mirrored package');

    for (const pin of ['latest', '^1.0.0', '1.0.0; echo unsafe', '1.0.0\n2.0.0']) {
      writeFileSync(path.join(root, '.bun-version'), pin);
      assert.equal(
        readFileSync(path.join(root, '.bun-version'), 'utf8'),
        pin,
        'malformed pin mutation must take effect',
      );
      assert.throws(() => runPinnedBun([], { root, spawn: () => assert.fail('must not spawn') }), /exact stable/);
    }
  },
  'verified absolute Bun replaces a conflicting global PATH and preserves arguments and status'() {
    const { root, pin } = fixture();
    const executable = path.join(root, 'pinned binary', process.platform === 'win32' ? 'bun.exe' : 'bun');
    const calls: LauncherCall[] = [];
    const pathKey = process.platform === 'win32' ? 'Path' : 'PATH';
    const env = { [pathKey]: path.join(root, 'wrong-global'), OTHER: 'preserved' };
    const args = ['run', 'test', '--', 'argument with spaces', '$(not a shell)'];
    const inheritedBudget = executionBudget();

    const inheritedAllowance = Number.isFinite(inheritedBudget.deadline)
      ? Math.floor(inheritedBudget.deadline - performance.now())
      : Infinity;

    const status = runPinnedBun(args, {
      root,
      cwd: root,
      env,
      node: '/node',
      npmCli: '/npm-cli.js',
      spawn(command, argv, options) {
        calls.push({ command, argv, options });
        const result = [success(executable), success(pin), { status: 17, signal: null }][calls.length - 1];

        if (!result) throw new Error('Launcher fixture received an unexpected extra call.');

        return result;
      },
    });

    assert.equal(status, 17);
    assert.equal(calls[0]!.command, '/node');
    assert.ok(calls[0]!.argv.includes(`bun@${pin}`));
    assert.equal(calls[1]!.command, executable);
    assertVersionProbe(calls[1], root, env);
    assert.equal(calls[2]!.command, executable);
    assert.deepEqual(calls[2]!.argv, args);
    assert.equal(calls[2]!.options.env?.[pathKey], `${path.dirname(executable)}${path.delimiter}${env[pathKey]}`);
    assert.equal(calls[2]!.options.env?.OTHER, 'preserved');
    assert.equal(calls[2]!.options.env?.[pathKey === 'PATH' ? 'Path' : 'PATH'], undefined);
    assert.equal(calls[2]!.options.cwd, root);
    const timeout = calls[2]!.options.timeout;

    if (Number.isFinite(inheritedAllowance)) {
      assert.ok(Number.isSafeInteger(timeout) && timeout! > 0 && timeout! <= inheritedAllowance);
      assert.equal(calls[2]!.options.env?.VIDA_PINNED_COMMAND_BUDGET_MS, String(timeout));
      const deadline = Number(calls[2]!.options.env?.VIDA_PINNED_COMMAND_DEADLINE_MS);
      assert.ok(Number.isSafeInteger(deadline));
      assert.ok(deadline <= Date.now() + timeout!);

      if (process.env.VIDA_PINNED_COMMAND_DEADLINE_MS !== undefined)
        assert.ok(deadline <= Number(process.env.VIDA_PINNED_COMMAND_DEADLINE_MS));
    } else {
      assert.equal(timeout, undefined);
      assert.equal(calls[2]!.options.env?.VIDA_PINNED_COMMAND_BUDGET_MS, undefined);
      assert.equal(calls[2]!.options.env?.VIDA_PINNED_COMMAND_DEADLINE_MS, undefined);
    }

    assert.ok(calls.every((call) => !call.options.shell));
  },
  'npm-resolved version mismatch, malformed probe and install failure fail closed'() {
    const { root } = fixture();
    const executable = path.join(root, 'collision-bun');

    const failures: Array<[CommandResult[], RegExp]> = [
      [[success(executable), success('0.0.0')], /requires/],
      [[success('relative-bun')], /absolute/],
      [[success(`${executable}\nextra-output`)], /absolute/],
      [[{ status: 23, signal: null }], /resolution/],
      [[{ status: null, error: new Error('timeout') }], /resolution/],
    ];

    for (const [responses, message] of failures) {
      let index = 0;
      assert.throws(
        () =>
          runPinnedBun(['test'], {
            root,
            env: { PATH: path.join(root, 'no-PATH-bun') },
            node: '/fixture-node',
            npmCli: '/npm-cli.js',
            spawn: () => {
              assert.ok(index < responses.length, 'must not run command after failure');
              const response = responses[index++];
              assert.ok(response);

              return response;
            },
          }),
        message,
      );
    }
  },
  'matching PATH Bun avoids npm resolution and preserves arguments and status'() {
    const { root, pin } = fixture();
    const directory = path.join(root, 'PATH Bun with spaces');
    mkdirSync(directory);
    const executable = path.join(directory, process.platform === 'win32' ? 'bun.exe' : 'bun');
    writeFileSync(executable, 'fixture executable identity');
    const calls: LauncherCall[] = [];
    const args = ['run', 'test', '--', 'argument with spaces', '$(not a shell)'];
    assert.equal(
      runPinnedBun(args, {
        root,
        env: { PATH: directory, PATHEXT: '.exe' },
        node: path.join(root, 'missing-node'),
        spawn: recordLaunch(calls, (attempt) => (attempt === 1 ? success(pin) : { status: 17, signal: null })),
      }),
      17,
    );
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.command, executable);
    assertVersionProbe(calls[0], root, { PATH: directory, PATHEXT: '.exe' });
    assert.equal(calls[1]!.command, executable);
    assert.deepEqual(calls[1]!.argv, args);
    assert.ok(calls.every((call) => !call.options.shell));
  },
};
