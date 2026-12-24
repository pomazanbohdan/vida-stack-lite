import { spyOn } from 'bun:test';
import { isBigIntValue, isObjectValue } from '../src/contracts/predicate-primitives.js';
import * as fs from 'node:fs';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';

const replacedGateRoots = new Set<string>();
let restoreGateStat: (() => void) | undefined;

/** Write one fixture file after creating its parent directory. */
export function writeFixtureFile(root: string, relative: string, contents: string | Uint8Array): void {
  const target = path.join(root, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

/** Link a fixture path to an existing directory without needing file-symlink privilege on Windows. */
export function linkFixturePath(linkPath: string, targetDirectory: string): void {
  // Junction targets must be directories, which every fixture link target already is.
  symlinkSync(targetDirectory, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

/** Link an outside fixture file; Windows uses a junction to the file's directory. */
export function linkOutside(outsideFile: string, link: string): void {
  if (process.platform === 'win32') symlinkSync(path.dirname(outsideFile), link, 'junction');
  else symlinkSync(outsideFile, link, 'file');
}

export function readOutsideLink(outsideFile: string, link: string): Buffer {
  return readFileSync(process.platform === 'win32' ? path.join(link, path.basename(outsideFile)) : link);
}

/** Link a fixture path to an outside file; Windows links the containing directory. */
export function linkFixtureFile(linkPath: string, outsideFile: string): void {
  linkOutside(outsideFile, linkPath);
}

/** True when the host provides the Linux bubblewrap/Tini native sandbox controls. */
export function nativeSandboxAvailable(tini = process.env.VIDA_QUALITY_TINI ?? Bun.which('tini')): boolean {
  return process.platform === 'linux' && Boolean(Bun.which('bwrap')) && Boolean(tini);
}

/** True when the maintained package's generated build output is present. */
export function fixturePackageBuilt(packageRoot: string): boolean {
  return existsSync(path.join(packageRoot, 'dist')) && existsSync(path.resolve(packageRoot, '../..', '.git'));
}

export function nativeProducerTarget(): 'bun-linux-x64' | 'bun-windows-x64' {
  return process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';
}

export function nativeProducerJob(): 'native-linux-x64' | 'native-windows-x64' {
  return process.platform === 'win32' ? 'native-windows-x64' : 'native-linux-x64';
}

export function nativeProducerPeerTarget(): 'bun-linux-x64' | 'bun-windows-x64' {
  return process.platform === 'win32' ? 'bun-linux-x64' : 'bun-windows-x64';
}

/** Copy an instantiated module namespace into a plain record across Bun host differences. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- dynamic import supplies an unparsed namespace across Bun hosts; each export is validated by the caller.
export function fixtureModuleExports(value: unknown): { readonly run?: object } {
  if (!isObjectValue(value)) throw new Error('Module namespace must be an object.');

  return Object.assign({}, value);
}

export function fixtureCaseTimeout(standardMs: number, windowsMs: number): number {
  return process.platform === 'win32' ? windowsMs : standardMs;
}

export function isLinuxHost(): boolean {
  return process.platform === 'linux';
}

const ownedRequirements = 'Business requirements: docs/requirements.md.';

/** Mark an initialization fixture sidecar's requirements as project-owned. */
export function withOwnedRequirements(sidecar: string): string {
  return readFileSync(sidecar, 'utf8').replace(/Business requirements.*/u, ownedRequirements);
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

/** Replace a fixture file even when the existing target carries a readonly attribute on Windows. */
export function replaceFixtureFile(replacement: string, target: string): void {
  if (process.platform === 'win32') chmodSync(target, 0o600);
  renameSync(replacement, target);
}

/** Copy selected package files into an isolated fixture package root. */
function copyFixtureFiles(sourceRoot: string, targetRoot: string, files: readonly string[]): void {
  for (const file of files) {
    const target = path.join(targetRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(sourceRoot, file), target);
  }
}

/** The entry and every local module it imports statically, so a fixture copy cannot miss a new import. */
function staticImportClosure(packageRoot: string, entry: string): string[] {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  const files = new Set([entry]);

  for (const file of files) {
    const source = readFileSync(path.join(packageRoot, file), 'utf8').replace(/^#![^\r\n]*/u, '');

    for (const { kind, path: specifier } of transpiler.scanImports(source)) {
      if (kind !== 'import-statement' || !specifier.startsWith('.')) continue;

      files.add(path.posix.join(path.posix.dirname(file), specifier).replace(/\.js$/u, '.ts'));
    }
  }

  return [...files];
}

/** Copy an isolated controller observation package with its runtime imports. */
export function createPrivateControllerPackage(controllerRoot: string, packageRoot: string) {
  const root = path.join(controllerRoot, 'private-package');
  const observer = path.join(root, 'bin/development-controller-observation.ts');
  copyFixtureFiles(packageRoot, root, [
    ...staticImportClosure(packageRoot, 'bin/development-controller-observation.ts'),
    '.bun-version',
  ]);

  return { root, observer };
}

/** Remove an owned fixture root after libSQL releases its Windows handle on collection. */
export async function removeFixtureRoot(root: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(root, { recursive: true, force: true });

      return;
    } catch (error) {
      if (attempt >= 20 || !(error instanceof Error && 'code' in error && error.code === 'EBUSY')) throw error;
      globalThis.Bun?.gc(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** Remove a temporary fixture root synchronously. */
export function removeFixtureRootSync(root: string): void {
  rmSync(root, { recursive: true, force: true });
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
