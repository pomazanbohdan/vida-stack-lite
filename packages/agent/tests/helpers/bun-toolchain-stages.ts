import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { expectReturned } from './expect-rejection.ts';
import { checkManifest, readPin, syncPin } from '../../bin/bun.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { readPackageManifest, fixture, withStagedManifest } from './bun-toolchain-fixture.ts';

export const stagesCases = {
  'explicit synchronization preserves other settings and is idempotent'() {
    const { root } = fixture();
    const file = path.join(root, 'package.json');
    writeFileSync(path.join(root, '.bun-version'), '9.8.7\n');
    const changedPin = expectReturned(() => readPin(root));
    assert.throws(() => checkManifest(root, changedPin), {
      message: 'Bun manifest mirrors differ from .bun-version; run bun bin/bun.ts --sync-pin from packages/agent.',
    });
    assert.equal(syncPin(root), true);
    const bytes = readFileSync(file, 'utf8');
    assert.deepEqual(JSON.parse(bytes), {
      name: 'fixture',
      packageManager: 'bun@9.8.7',
      engines: { bun: '9.8.7', node: '24.x' },
      scripts: { test: 'unchanged' },
    });
    assert.equal(syncPin(root), false);
    assert.equal(readFileSync(file, 'utf8'), bytes);
  },
  'sync rejects a non-regular package manifest before creating replacement state'() {
    const { root } = fixture();
    const file = path.join(root, 'package.json');
    rmSync(file);
    mkdirSync(file);

    assert.throws(() => syncPin(root), { message: 'Bun manifest must be a regular file.' });
    assert.deepEqual(readdirSync(root).sort(), ['.bun-version', 'package.json']);
    assert.deepEqual(readdirSync(file), [], 'the rejected manifest directory remains untouched');
  },
  'sync preserves a foreign stage when exclusive creation collides'() {
    withStagedManifest('Retained failed pin collision fixture at ', ({ root, manifestPath, before }) => {
      const originalOpen = fs.openSync;
      let foreign: string | undefined;
      const open = spyOn(fs, 'openSync');

      try {
        open.mockImplementation((file, flags, mode) => {
          if (
            isStringValue(file) &&
            path.dirname(file) === root &&
            path.basename(file).startsWith('.bun-pin-') &&
            flags === 'wx'
          ) {
            foreign = file;
            const descriptor = originalOpen(file, 'wx', mode);

            try {
              writeFileSync(descriptor, 'foreign stage bytes');
            } finally {
              fs.closeSync(descriptor);
            }
          }

          return originalOpen(file, flags, mode);
        });
        assert.throws(() => syncPin(root), { code: 'EEXIST' });
        assert.ok(foreign, 'exclusive creation reached the independently created stage');
        assert.equal(readFileSync(foreign, 'utf8'), 'foreign stage bytes');
        assert.deepEqual(readFileSync(manifestPath), before);
      } finally {
        open.mockRestore();
      }
    });
  },
  'sync retains a replaced stage and reports its original failure with cleanup identity drift'() {
    withStagedManifest('Retained staged identity-drift evidence at ', ({ root, manifestPath, before }) => {
      const failure = new Error('injected staged path replacement');
      let replaced: string | undefined;
      const sync = spyOn(fs, 'fsyncSync');

      try {
        sync.mockImplementation(() => {
          const name = readdirSync(root).find((name) => name.startsWith('.bun-pin-'));
          assert.ok(name);
          replaced = path.join(root, name);
          fs.renameSync(replaced, path.join(root, 'retained-owned-stage.json'));
          writeFileSync(replaced, 'foreign replacement', { flag: 'wx' });
          throw failure;
        });
        assert.throws(
          () => syncPin(root),
          (error) => {
            assert.ok(error instanceof AggregateError);
            assert.equal(error.errors[0], failure);
            assert.match(String(error.errors[1]), /identity-mismatch/);
            assert.equal(error.errors.length, 2);

            return true;
          },
        );
        assert.ok(replaced);
        assert.equal(readFileSync(replaced, 'utf8'), 'foreign replacement');
        assert.deepEqual(readFileSync(manifestPath), before);
      } finally {
        sync.mockRestore();
      }
    });
  },
  'sync refuses to publish a replaced stage after successful fsync'() {
    withStagedManifest('Retained failed pin publication fixture at ', ({ root, manifestPath, before }) => {
      const originalFsync = fs.fsyncSync;
      let replaced: string | undefined;
      const sync = spyOn(fs, 'fsyncSync');

      try {
        sync.mockImplementation((fd) => {
          originalFsync(fd);
          const name = readdirSync(root).find((name) => name.startsWith('.bun-pin-'));
          assert.ok(name);
          replaced = path.join(root, name);
          fs.renameSync(replaced, path.join(root, 'retained-owned-stage.json'));
          writeFileSync(replaced, '{"foreign":true}', { flag: 'wx' });
        });
        assert.throws(
          () => syncPin(root),
          (error) => {
            assert.ok(error instanceof AggregateError);
            assert.match(String(error.errors[0]), /staged manifest identity changed/);
            assert.match(String(error.errors[1]), /identity-mismatch/);
            assert.equal(error.errors.length, 2);

            return true;
          },
        );
        assert.ok(replaced);
        assert.equal(readFileSync(replaced, 'utf8'), '{"foreign":true}');
        assert.deepEqual(readFileSync(manifestPath), before);
      } finally {
        sync.mockRestore();
      }
    });
  },
  'sync retains an acquired stage when descriptor identity cannot be observed'() {
    withStagedManifest('Retained failed descriptor metadata fixture at ', ({ root, before }) => {
      const failure = new Error('injected descriptor metadata failure');
      const originalFstat = fs.fstatSync;
      let descriptor: number | undefined;
      let nativeFileObserved = false;
      const stat = spyOn(fs, 'fstatSync');

      try {
        stat.mockImplementation((fd) => {
          descriptor = fd;
          nativeFileObserved = originalFstat(fd).isFile();
          throw failure;
        });
        assert.throws(
          () => syncPin(root),
          (error) => {
            assert.ok(error instanceof AggregateError);
            assert.equal(error.errors[0], failure);
            assert.match(String(error.errors[1]), /indeterminate/);
            assert.equal(error.errors.length, 2);

            return true;
          },
        );
        assert.equal(nativeFileObserved, true);
        assert.ok(descriptor !== undefined);
        assert.throws(() => originalFstat(descriptor!), { code: 'EBADF' });
        const stage = readdirSync(root).find((name) => name.startsWith('.bun-pin-'));
        assert.ok(stage);
        assert.equal(readFileSync(path.join(root, stage), 'utf8'), '');
        assert.deepEqual(readFileSync(path.join(root, 'package.json')), before);
      } finally {
        stat.mockRestore();
      }
    });
  },
  'sync refuses a missing stage before publication without changing the manifest'() {
    withStagedManifest('Retained failed missing-stage fixture at ', ({ root, before }) => {
      const originalFsync = fs.fsyncSync;
      const sync = spyOn(fs, 'fsyncSync');

      try {
        sync.mockImplementation((fd) => {
          originalFsync(fd);
          const stage = readdirSync(root).find((name) => name.startsWith('.bun-pin-'));
          assert.ok(stage);
          fs.unlinkSync(path.join(root, stage));
        });
        assert.throws(() => syncPin(root), {
          message: 'Bun staged manifest identity changed during synchronization; no replacement permitted.',
        });
        assert.deepEqual(readFileSync(path.join(root, 'package.json')), before);
        assert.deepEqual(readdirSync(root).sort(), ['.bun-version', 'package.json']);
      } finally {
        sync.mockRestore();
      }
    });
  },
  'sync preserves body and close failures while completing owned stage removal'() {
    withStagedManifest('Retained failed sync/close fixture at ', ({ root, manifestPath, before }) => {
      const bodyFailure = new Error('injected sync body failure');
      const closeFailure = new Error('injected completed close failure');
      const originalClose = fs.closeSync;
      let descriptor: number | undefined;
      const sync = spyOn(fs, 'fsyncSync');

      try {
        sync.mockImplementation((fd) => {
          descriptor = fd;
          throw bodyFailure;
        });
        const close = spyOn(fs, 'closeSync');

        try {
          close.mockImplementation((fd) => {
            originalClose(fd);

            if (fd === descriptor) throw closeFailure;
          });
          assert.throws(
            () => syncPin(root),
            (error) => {
              assert.ok(error instanceof AggregateError);
              assert.deepEqual(error.errors, [bodyFailure, closeFailure]);

              return true;
            },
          );
          assert.ok(descriptor !== undefined);
          assert.throws(() => fs.fstatSync(descriptor!), { code: 'EBADF' });
          assert.deepEqual(readFileSync(manifestPath), before);
          assert.deepEqual(readdirSync(root).sort(), ['.bun-version', 'package.json']);
        } finally {
          close.mockRestore();
        }
      } finally {
        sync.mockRestore();
      }
    });
  },
  'sync closes its staged descriptor and removes the stage when fsync fails'() {
    const { root } = fixture();
    const manifestPath = path.join(root, 'package.json');
    const originalManifest = readFileSync(manifestPath, 'utf8');
    writeFileSync(path.join(root, '.bun-version'), '9.8.7\n');
    const failure = new Error('injected fsync failure');
    let descriptor: number | undefined;

    const sync = spyOn(fs, 'fsyncSync').mockImplementation((openedDescriptor) => {
      descriptor = openedDescriptor;
      assert.equal(fs.fstatSync(openedDescriptor).isFile(), true, 'the real staged descriptor is open');
      const stagedName = readdirSync(root).find((name) => name.startsWith('.bun-pin-'));
      assert.ok(stagedName, 'the staged manifest exists while its descriptor is open');
      const stagedPath = path.join(root, stagedName);
      assert.equal(
        readPackageManifest(stagedPath).packageManager,
        'bun@9.8.7',
        'the real staged bytes contain the intended pin before fsync fails',
      );
      throw failure;
    });

    try {
      assert.throws(
        () => syncPin(root),
        (error) => error === failure,
      );
    } finally {
      sync.mockRestore();
    }

    assert.equal(readFileSync(manifestPath, 'utf8'), originalManifest, 'the published manifest remains unchanged');
    assert.deepEqual(readdirSync(root).sort(), ['.bun-version', 'package.json'], 'the stage was removed');
    const closedDescriptor = descriptor;
    assert.ok(closedDescriptor !== undefined, 'syncPin acquired the real stage descriptor');
    assert.throws(() => fs.fstatSync(closedDescriptor), { code: 'EBADF' }, 'finally closed the staged descriptor');
  },
};
