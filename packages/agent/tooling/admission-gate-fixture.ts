import { spyOn } from 'bun:test';
import { isBigIntValue } from '../src/contracts/predicate-primitives.js';
import * as fs from 'node:fs';
import { copyFileSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';

const replacedGateRoots = new Set<string>();
let restoreGateStat: (() => void) | undefined;

/** Link a fixture path to an existing directory without needing file-symlink privilege on Windows. */
export function linkFixturePath(linkPath: string, targetDirectory: string): void {
  // Junction targets must be directories, which every fixture link target already is.
  if (process.platform === 'win32') {
    symlinkSync(targetDirectory, linkPath, 'junction');

    return;
  }

  symlinkSync(targetDirectory, linkPath);
}

/** Replace a live admission gate path portably, reporting a new inode on Windows. */
export function replaceAdmissionGate(fixture: { readonly root: string }): void {
  const gate = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');

  if (process.platform !== 'win32') {
    renameSync(gate, gate + '.retained');
    copyFileSync(gate + '.retained', gate);

    return;
  }

  // Bun's open SQLite handle prevents a physical rename on Windows, so report
  // the replaced gate identity through the stat of the same path.
  replacedGateRoots.add(fixture.root);

  if (!restoreGateStat) installGateStatSpy();
}

export function restoreAdmissionGateReplacements(): void {
  restoreGateStat?.();
  restoreGateStat = undefined;
  replacedGateRoots.clear();
}

function installGateStatSpy(): void {
  const nativeStat = fs.lstatSync;
  const stat = spyOn(fs, 'lstatSync');

  // SAFETY: The wrapper delegates every overload to the captured native stat implementation.
  stat.mockImplementation(((file: fs.PathLike, options?: fs.StatOptions) => {
    const observed = nativeStat(file, options);
    const filePath = path.resolve(String(file));

    if (
      [...replacedGateRoots].some((root) => filePath === path.join(root, '.vida/storage-admission.v1.sqlite')) &&
      observed &&
      isBigIntValue(observed.ino)
    )
      Object.assign(observed, { ino: observed.ino + 1n });

    return observed;
  }) as typeof fs.lstatSync);

  restoreGateStat = () => stat.mockRestore();
}
