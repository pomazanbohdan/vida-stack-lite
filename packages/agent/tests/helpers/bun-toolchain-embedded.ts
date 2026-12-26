import assert from 'node:assert/strict';

import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import type { BufferView, NonSharedBuffer } from 'node:buffer';
import os from 'node:os';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { expectReturned } from './expect-rejection.ts';
import {
  executionBudget,
  readPin,
  resolvePinnedBun,
  runPinnedBun,
  standaloneEnvironment,
  standaloneRuntime,
} from '../../bin/bun.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type LauncherCall, temporaryRoots } from './bun-toolchain-fixture.ts';

export const embeddedCases = {
  'embedded runtime markers select one package root and strip loader options before wrapper dispatch'() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'runtime-bun-embedded-'));
    temporaryRoots.add(root);
    const pin = expectReturned(() => readPin());
    writeFileSync(path.join(root, '.bun-version'), `${pin}\n`);
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}`, engines: { bun: pin } }),
    );

    const env: NodeJS.ProcessEnv = {
      PATH: 'caller-path',
      NODE_OPTIONS: '--require caller-loader',
      bUn_OpTiOnS: '--preload caller-loader',
      BUN_BE_BUN: '1',
      VIDA_STANDALONE_ROOT: root,
      VIDA_STANDALONE_EXECUTABLE: process.execPath,
      FIXTURE_VALUE: 'retained',
    };

    const before = { ...env };
    const selected = expectReturned(() => standaloneRuntime(env));
    assert.deepEqual(selected, { root, executable: realpathSync(process.execPath) });
    const alias = [path.dirname(process.execPath), '.', path.basename(process.execPath)].join(path.sep);
    assert.deepEqual(
      expectReturned(() => standaloneRuntime({ ...env, VIDA_STANDALONE_EXECUTABLE: alias })),
      selected,
    );

    const childCalls: LauncherCall[] = [];
    const manifest = path.join(root, 'package.json');
    const pinFile = path.join(root, '.bun-version');
    const nativeRead = fs.readFileSync;
    let manifestReads = 0;
    let pinReads = 0;

    function countingRead<T extends NodeJS.ArrayBufferView>(
      target: fs.PathOrFileDescriptor,
      options: fs.ReadFileSyncOptionsWithBuffer<T>,
    ): BufferView<T>;
    function countingRead(
      target: fs.PathOrFileDescriptor,
      options?: fs.ReadFileSyncOptionsWithBufferEncoding | null,
    ): NonSharedBuffer;
    function countingRead(
      target: fs.PathOrFileDescriptor,
      options: fs.ReadFileSyncOptionsWithStringEncoding | BufferEncoding,
    ): string;
    function countingRead(target: fs.PathOrFileDescriptor, options: fs.ReadFileSyncOptions): string | NonSharedBuffer;
    function countingRead(
      target: fs.PathOrFileDescriptor,
      options?: fs.ReadFileSyncOptions | BufferEncoding | null,
    ): string | Buffer {
      if (target === manifest) manifestReads++;

      if (target === pinFile) pinReads++;

      if (isStringValue(options)) return nativeRead(target, options);

      if (options == null) return nativeRead(target, options);

      return nativeRead(target, options);
    }

    const read = spyOn(fs, 'readFileSync').mockImplementation(countingRead);

    let exit: number;

    try {
      exit = expectReturned(() =>
        runPinnedBun(['--version'], {
          env,
          spawn(command, argv, options) {
            childCalls.push({ command, argv, options });

            return { status: 23, signal: null };
          },
        }),
      );
    } finally {
      read.mockRestore();
    }

    assert.equal(exit, 23);
    assert.deepEqual({ manifestReads, pinReads }, { manifestReads: 2, pinReads: 2 });
    assert.equal(childCalls.length, 1, 'embedded dispatch must not probe PATH, Node, npm, or another runtime');
    const child = childCalls[0];
    assert.ok(child);
    assert.equal(child.command, realpathSync(process.execPath));
    assert.deepEqual(child.argv, [
      '--no-env-file',
      '--no-install',
      '--config=' + path.join(root, 'bunfig.toml'),
      '--version',
    ]);
    assert.equal(child.options.env?.NODE_OPTIONS, undefined);
    assert.equal(child.options.env?.bUn_OpTiOnS, undefined);
    assert.equal(child.options.env?.BUN_BE_BUN, '1');
    assert.equal(child.options.env?.FIXTURE_VALUE, 'retained');
    assert.deepEqual(env, before, 'loader removal must not mutate the caller environment');
    const clean = expectReturned(() => standaloneEnvironment(env));
    assert.equal(clean.NODE_OPTIONS, undefined);
    assert.equal(clean.bUn_OpTiOnS, undefined);
    assert.equal(clean.BUN_BE_BUN, '1');
    assert.equal(clean.FIXTURE_VALUE, 'retained');
  },
  'embedded runtime rejects partial or mismatched selectors before spawning'() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'runtime-bun-embedded-invalid-'));
    temporaryRoots.add(root);
    const pin = expectReturned(() => readPin());
    writeFileSync(path.join(root, '.bun-version'), `${pin}\n`);
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}`, engines: { bun: pin } }),
    );
    const differentExecutable = path.join(root, 'other-bun');
    writeFileSync(differentExecutable, 'different executable identity');

    const valid: NodeJS.ProcessEnv = {
      BUN_BE_BUN: '1',
      VIDA_STANDALONE_ROOT: root,
      VIDA_STANDALONE_EXECUTABLE: process.execPath,
    };

    const invalid: Array<[string, NodeJS.ProcessEnv]> = [
      ['missing runtime flag', { ...valid, BUN_BE_BUN: '0' }],
      [
        'noncanonical root',
        { ...valid, VIDA_STANDALONE_ROOT: root + path.sep + '..' + path.sep + path.basename(root) },
      ],
      ['different executable', { ...valid, VIDA_STANDALONE_EXECUTABLE: differentExecutable }],
      ['partial markers', { BUN_BE_BUN: '1', VIDA_STANDALONE_ROOT: root }],
    ];

    for (const [label, env] of invalid) {
      assert.throws(
        () =>
          runPinnedBun([], {
            env,
            spawn: () => assert.fail(`${label} must fail before a child launch`),
          }),
        /Embedded runtime markers do not match/,
        label,
      );
    }

    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'another-package', packageManager: `bun@${pin}`, engines: { bun: pin } }),
    );
    assert.throws(
      () =>
        runPinnedBun([], {
          env: valid,
          spawn: () => assert.fail('foreign embedded package identity must fail before a child launch'),
        }),
      /Embedded package identity differs/,
    );
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}`, engines: { bun: pin } }),
    );

    const otherRoot = mkdtempSync(path.join(os.tmpdir(), 'runtime-bun-other-root-'));
    temporaryRoots.add(otherRoot);
    assert.throws(() => resolvePinnedBun({ env: valid, root: otherRoot }), /Embedded runtime package root differs/);
    assert.throws(
      () => resolvePinnedBun({ env: valid, executable: differentExecutable }),
      /Embedded runtime executable differs/,
    );

    const budget = executionBudget(5_000, 0);
    assert.throws(
      () =>
        runPinnedBun([], {
          env: valid,
          budget: {
            ...budget,
            remaining(maximum) {
              writeFileSync(
                path.join(root, 'package.json'),
                JSON.stringify({ name: 'vida-agent', packageManager: 'bun@99.0.0', engines: { bun: pin } }),
              );

              return budget.remaining(maximum);
            },
          },
          spawn: () => assert.fail('manifest drift must fail before a child launch'),
        }),
      /Bun manifest mirrors differ/,
    );

    writeFileSync(path.join(root, '.bun-version'), '99.0.0\n');
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'vida-agent', packageManager: 'bun@99.0.0', engines: { bun: '99.0.0' } }),
    );
    assert.throws(() => standaloneRuntime(valid), /Embedded runtime pin differs/);
  },
};
