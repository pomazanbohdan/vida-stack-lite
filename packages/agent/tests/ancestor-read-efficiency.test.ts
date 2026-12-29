import { expect, spyOn, test } from 'bun:test';
import { readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';

test.skipIf(process.platform !== 'linux')(
  'Linux readBytes returns exact bytes without rebuilding each ancestor prefix',
  () => {
    const fixture = mkdtempSync(path.join(os.tmpdir(), 'ancestor-read-efficiency-'));
    const repositoryRoot = path.join(fixture, 'repo');
    mkdirSync(repositoryRoot);
    const payload = Buffer.from([0, 1, 2, 127, 128, 255]);
    writeFileSync(path.join(repositoryRoot, 'value.bin'), payload);
    const originalDirname = path.dirname;
    const dirnameSpy = spyOn(path, 'dirname').mockImplementation(originalDirname);
    let passed = false;

    try {
      const actual = requireSafeRepositoryAccess(repositoryRoot).readBytes('value.bin', 'efficiency fixture');
      expect(actual).toEqual(payload);
      expect(dirnameSpy).toHaveBeenCalled();
      expect(dirnameSpy.mock.calls.length).toBeLessThan(256);
      passed = true;
    } finally {
      dirnameSpy.mockRestore();

      if (passed) rmSync(fixture, { recursive: true, force: true });
    }
  },
);

test('readBytes denies a repository root beneath a linked ancestor at any depth', () => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'ancestor-symlink-denial-'));
  const realParent = path.join(fixture, 'real-parent');
  const aliasParent = path.join(fixture, 'alias-parent');
  mkdirSync(realParent);
  symlinkSync(realParent, aliasParent, process.platform === 'win32' ? 'junction' : 'dir');
  let passed = false;

  try {
    for (const suffix of ['repo', 'd/'.repeat(65) + 'repo']) {
      const realRoot = path.join(realParent, suffix);
      const symlinkedRoot = path.join(aliasParent, suffix);
      mkdirSync(realRoot, { recursive: true });
      writeFileSync(path.join(realRoot, 'value.txt'), 'must not be read');

      if (process.platform !== 'linux' && process.platform !== 'win32') {
        expect(() => requireSafeRepositoryAccess(symlinkedRoot)).toThrow('no-follow provider is not available');
        continue;
      }

      expect(requireSafeRepositoryAccess(realRoot).readBytes('value.txt', 'real ancestor fixture').toString()).toBe(
        'must not be read',
      );
      expect(() =>
        requireSafeRepositoryAccess(symlinkedRoot).readBytes('value.txt', 'symlink ancestor fixture'),
      ).toThrow('unsafe ancestor: ' + aliasParent);
      expect(readFileSync(path.join(realRoot, 'value.txt'), 'utf8')).toBe('must not be read');
    }

    passed = true;
  } finally {
    if (passed) rmSync(fixture, { recursive: true, force: true });
  }
});
