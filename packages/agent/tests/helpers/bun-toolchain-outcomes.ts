import assert from 'node:assert/strict';

import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expectReturned } from './expect-rejection.ts';
import {
  commandOutcomeUnknown,
  requireTerminalCommand,
  readPin,
  runPinnedBun,
  standaloneRuntime,
} from '../../bin/bun.ts';
import { invokeRuntimeArguments, temporaryRoots, fixture } from './bun-toolchain-fixture.ts';

export const outcomesCases = {
  'terminal command classification preserves nullable results, status boundaries and getter order'() {
    const emptyDiagnostic = {
      status: null,
      signal: null,
      error_code: null,
      timed_out: false,
      timeout_ms: null,
      cleanup_outcome: null,
      cleanup_status: null,
      cleanup_error_code: null,
    };

    for (const value of [null, undefined]) {
      assert.equal(commandOutcomeUnknown(value), true);
      assert.throws(() => requireTerminalCommand(value, 'nullable result'), {
        message: 'nullable result: uncertain command outcome ' + JSON.stringify(emptyDiagnostic),
      });
    }

    for (const status of [null, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      const value = { status };
      assert.equal(commandOutcomeUnknown(value), true);
      assert.throws(() => requireTerminalCommand(value, 'invalid status'), /uncertain command outcome/);
    }

    for (const status of [0, 1, Number.MAX_SAFE_INTEGER]) {
      const value = { status };
      assert.equal(commandOutcomeUnknown(value), false);
      assert.equal(requireTerminalCommand(value, 'completed result'), value);
    }

    const reads: string[] = [];

    const value = {
      get timedOut() {
        reads.push('timedOut');

        return false;
      },
      get error() {
        reads.push('error');

        return undefined;
      },
      get signal() {
        reads.push('signal');

        return null;
      },
      get status() {
        reads.push('status');

        return 0;
      },
    };

    assert.equal(invokeRuntimeArguments(requireTerminalCommand, [value, 'getter result']), value);
    assert.deepEqual(reads, ['timedOut', 'error', 'signal', 'status']);
    const failure = new Error('status getter failed');

    const throwing = {
      get status(): number {
        throw failure;
      },
    };

    assert.throws(
      () => requireTerminalCommand(throwing, 'throwing result'),
      (error) => error === failure,
    );
  },
  'non-object manifest is rejected before runtime selection or spawn'() {
    rejectManifest('[]', { message: 'Bun manifest must contain JSON objects.' });
  },
  'malformed JSON manifest is rejected before runtime selection or spawn'() {
    rejectManifest('{"packageManager":', SyntaxError);
  },
  'embedded runtime rejects a linked package root'() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'runtime-bun-embedded-link-'));
    temporaryRoots.add(root);
    let passed = false;

    try {
      const pin = expectReturned(() => readPin());
      writeFileSync(path.join(root, '.bun-version'), `${pin}\n`);
      writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'vida-agent', packageManager: `bun@${pin}`, engines: { bun: pin } }),
      );
      const alias = path.join(root, 'package-root-link');
      symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(
        () =>
          standaloneRuntime({
            BUN_BE_BUN: '1',
            VIDA_STANDALONE_ROOT: alias,
            VIDA_STANDALONE_EXECUTABLE: process.execPath,
          }),
        { message: 'Embedded package root must be a non-link directory.' },
      );
      passed = true;
    } finally {
      if (!passed) {
        temporaryRoots.delete(root);
        console.error('Retained failed linked embedded-root fixture: ' + root);
      }
    }
  },
};

function rejectManifest(contents: string, expected: typeof SyntaxError | { message: string }) {
  const { root } = fixture();

  try {
    writeFileSync(path.join(root, 'package.json'), contents);
    assert.throws(
      () =>
        runPinnedBun([], {
          root,
          env: {},
          spawn: () => assert.fail('invalid package metadata must fail before a child launch'),
        }),
      expected,
    );
  } catch (error) {
    temporaryRoots.delete(root);
    console.error('Retained failed Bun manifest fixture: ' + root);
    throw error;
  }
}
