import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as toolchain from '../../bin/bun.ts';
import { assertCliSubprocess } from '../../tooling/mutation-cli-child.ts';

import { spyOn } from 'bun:test';
import { mkdirSync, writeFileSync, realpathSync, readdirSync } from 'node:fs';
import { install, installed, observeReadFileSync, temporaryRoots, type Fixture } from './install-toolchain-fixture.ts';

function embeddedCheck(pin: string) {
  return { status: 'prerequisites_valid', bun_pin: pin, runtime: 'embedded', initialization: 'not_requested' };
}

export function embeddedInit({ root, pin, argv, lock }: Fixture) {
  const embedded = spyOn(toolchain, 'standaloneRuntime').mockReturnValue({ root, executable: process.execPath });
  const run = spyOn(toolchain, 'runPinnedBun').mockReturnValue(0);

  try {
    assert.throws(() => install(['--check'], { root: path.dirname(root) }), /Embedded installer package root differs/);

    assert.deepEqual(installed(['--check']), embeddedCheck(pin));
    const expected = { status: 'embedded_runtime_valid', bun_pin: pin, runtime_activation: 'not_performed' };
    assert.deepEqual(installed([]), { ...expected, initialization: 'not_requested' });
    assert.equal(run.mock.calls.length, 0);
    const init = [path.join(root, 'bin/init.ts'), ...argv];
    const options = { root, cwd: root, executable: process.execPath };

    assert.deepEqual(installed(argv), { ...expected, initialization: 'delegated_successfully' });
    assert.deepEqual(run.mock.calls, [[init, options]]);
    run.mockReturnValueOnce(17);
    assert.throws(() => install(argv), { message: 'Project initialization failed.', exitCode: 17 });
    run.mockImplementationOnce(() => {
      writeFileSync(lock, 'changed during initialization\n');

      return 0;
    });
    assert.throws(() => install(argv), /Installer inputs changed/);
  } finally {
    run.mockRestore();
    embedded.mockRestore();
  }
}

export function embeddedDrift({ root, manifest }: Fixture) {
  let reads = 0;
  const embedded = spyOn(toolchain, 'standaloneRuntime').mockReturnValue({ root, executable: process.execPath });

  const readWithSnapshotChange = observeReadFileSync((file, contents) => {
    if (file === manifest && ++reads === 1) {
      if (!Buffer.isBuffer(contents)) throw new TypeError('Installer snapshots must read manifest bytes.');
      writeFileSync(manifest, contents.toString() + '\n');
    }
  });

  const files = spyOn(nodeFs, 'readFileSync').mockImplementation(readWithSnapshotChange);

  try {
    assert.throws(() => install(['--check']), {
      message: 'Installer inputs changed; stop and reconcile before retrying.',
    });
    assert.equal(reads, 2);
  } finally {
    files.mockRestore();
    embedded.mockRestore();
  }
}

export function embeddedDispatch({ root, pin }: Fixture) {
  const entrypoint = fileURLToPath(new URL('../../bin/vida-agent.ts', import.meta.url));
  const executable = realpathSync.native(process.execPath);
  const cwd = path.join(root, 'foreign-cwd');
  mkdirSync(cwd);
  writeFileSync(path.join(root, 'bin/install.ts'), 'throw new Error("unexpected forwarded installation check");\n');

  for (const command of ['install', 'vida-agent-install']) {
    assertCliSubprocess(
      {
        executable,
        argv: ['--no-env-file', '--no-install', entrypoint, command, '--check'],
        options: {
          cwd,
          env: {
            ...process.env,
            BUN_BE_BUN: '1',
            VIDA_STANDALONE_ROOT: path.resolve(root),
            VIDA_STANDALONE_EXECUTABLE: executable,
          },
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5_000,
        },
      },
      (child) => {
        if (child.error || child.signal || child.status === null) {
          temporaryRoots.delete(root);
          console.error('Retained embedded installation check fixture: ' + root);
        }

        assert.equal(child.error, undefined);
        assert.equal(child.signal, null);
        assert.equal(child.status, 0, child.stderr);
        assert.deepEqual(JSON.parse(child.stdout), embeddedCheck(pin));
        assert.deepEqual(readdirSync(cwd), []);
      },
    );
  }
}
