import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { spyOn } from 'bun:test';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { fixture, installed, install, readPortableLock, type Fixture } from './install-toolchain-fixture.ts';

const linkKind = process.platform === 'win32' ? 'junction' : 'dir';

function packedLock(root: string) {
  const portable = path.join(root, 'dist', 'portable', 'bun.lock');
  mkdirSync(path.dirname(portable), { recursive: true });
  writeFileSync(portable, 'packed lock\n');

  return portable;
}

function lockBytes(root: string, expected: string) {
  let bytes!: Buffer;
  assert.doesNotThrow(() => {
    bytes = readPortableLock(root);
  });
  assert.deepEqual(bytes, Buffer.from(expected));
}

export function packedFallback({ root, lock: primary }: Fixture) {
  const defaultLock = fileURLToPath(new URL('../../bun.lock', import.meta.url));
  assert.doesNotThrow(() => assert.deepEqual(readPortableLock(), readFileSync(defaultLock)));
  const portable = packedLock(root);
  lockBytes(root, '{}\n');
  unlinkSync(primary);
  lockBytes(root, 'packed lock\n');
  assert.equal(installed(['--check'], { root }).status, 'prerequisites_valid');
  unlinkSync(portable);
  assert.throws(() => readPortableLock(root), /Portable bundle is missing its lockfile/);
}

export function nonregularInputs({ root, manifest, lock }: Fixture) {
  const alias = path.join(root, 'alias');
  linkSync(lock, alias);
  assert.throws(() => readPortableLock(root), /Installer lockfile must be a regular unlinked file/);
  assert.throws(() => install(['--check'], { root }), /Installer input must be a regular unlinked file: bun\.lock/);
  unlinkSync(alias);
  unlinkSync(manifest);
  mkdirSync(manifest);
  assert.throws(() => install(['--check'], { root }), /Installer input must be a regular unlinked file: package\.json/);
}

export function archiveDirectories({ root, lock }: Fixture) {
  unlinkSync(lock);
  mkdirSync(lock);
  assert.throws(() => readPortableLock(root), { message: 'Installer lockfile must be a regular unlinked file.' });
  rmdirSync(lock);

  const dist = path.join(root, 'dist');
  const portable = packedLock(root);
  const hardlink = path.join(dist, 'hardlink');
  linkSync(portable, hardlink);
  assert.throws(() => readPortableLock(root), { message: 'Portable bundle is missing its lockfile.' });
  unlinkSync(hardlink);

  const actual = path.join(root, 'actual-dist');
  renameSync(dist, actual);
  symlinkSync(actual, dist, linkKind);
  assert.throws(() => readPortableLock(root), { message: 'Installer requires non-link directories.' });
}

export function protectedLinks({ root, manifest }: Fixture) {
  const { root: target } = fixture();
  const bytes = readFileSync(manifest);
  unlinkSync(manifest);
  symlinkSync(target, manifest, linkKind);
  assert.throws(() => install(['--check'], { root }), {
    message: 'Installer input must be a regular unlinked file: package.json',
  });
  renameSync(manifest, path.join(root, 'linked-manifest'));
  writeFileSync(manifest, bytes);

  const bin = path.join(root, 'bin');
  renameSync(bin, path.join(root, 'original-bin'));
  symlinkSync(path.join(target, 'bin'), bin, linkKind);
  assert.throws(() => install(['--check'], { root }), { message: 'Installer requires non-link directories.' });
}

export function linkedRoot({ root }: Fixture) {
  const alias = path.join(fixture().root, 'linked-package');
  symlinkSync(root, alias, linkKind);
  assert.throws(() => readPortableLock(alias), /Installer requires non-link directories/);
  assert.throws(() => install(['--check'], { root: alias }), /Installer requires non-link directories/);
}

export function linkedAncestor({ root: parent }: Fixture) {
  const root = path.join(parent, 'nested');
  mkdirSync(root);
  writeFileSync(path.join(root, 'bun.lock'), 'nested lock\n');
  lockBytes(root, 'nested lock\n');

  const alias = path.join(fixture().root, 'linked-parent');
  symlinkSync(parent, alias, linkKind);
  assert.throws(() => readPortableLock(path.join(alias, 'nested')), {
    message: 'Installer requires non-link directories.',
  });
}

export function pathObservations({ root, lock }: Fixture) {
  const filesystemRoot = path.parse(root).root;
  const ancestors = [root];

  for (let current = root; current !== filesystemRoot;) {
    current = path.dirname(current);
    ancestors.push(current);
  }

  const stats = spyOn(nodeFs, 'lstatSync');

  try {
    lockBytes(root, '{}\n');
    assert.deepEqual(
      stats.mock.calls.map(([file]) => file).filter((file) => file !== lock),
      ancestors,
    );
    stats.mockClear();
    const argv = ['--project-root', filesystemRoot, '--repository', 'fixture', '--project', 'app=.'];
    assert.equal(installed(argv, { root, runBun: () => 0 }).initialization, 'delegated_successfully');
    assert.deepEqual(
      stats.mock.calls.slice(0, 2).map(([file]) => file),
      [filesystemRoot, root],
    );
  } finally {
    stats.mockRestore();
  }
}
