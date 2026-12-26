import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { captureRuntimeInputClosure, coverageToolInputs } from '../../tooling/bun-coverage-evidence.ts';
import { linkFixturePath } from '../../tooling/admission-gate-fixture.ts';

export function linkCoverageDependencies(root: string, packageRoot: string): void {
  linkFixturePath(path.join(root, 'node_modules'), path.join(packageRoot, 'node_modules'));
}

/** Materialize the actual runner import closure and inert current typecheck input. */
export async function prepareCoverageRunnerInputs(
  root: string,
  packageRoot: string,
  packageFiles: string[],
): Promise<void> {
  const materialize = await captureCoverageRunnerInputs(packageRoot);
  materialize(root, packageFiles);
}

// Capture only the source bytes. Never share a writable candidate or its lock state.
export async function captureCoverageRunnerInputs(packageRoot: string) {
  const pin = readFileSync(path.join(packageRoot, '.bun-version'));
  const inert: string[] = [];
  const runtimeBytes = new Map<string, Buffer>();

  for (const file of coverageToolInputs) {
    if (file === '.bun-version' || file === 'package.json') continue;

    if (file.startsWith('tooling/') || file.startsWith('bin/') || file.startsWith('src/contracts/')) {
      runtimeBytes.set(file, readFileSync(path.join(packageRoot, file)));
    } else inert.push(file);
  }

  await captureRuntimeInputClosure(packageRoot, [...runtimeBytes.keys()], [], [], runtimeBytes);

  return (root: string, packageFiles: string[]) => {
    const write = (relative: string, bytes: string | Uint8Array) => {
      const target = path.join(root, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    };

    write('.bun-version', pin);
    write(
      'package.json',
      JSON.stringify({
        files: packageFiles,
        scripts: {
          'typecheck:pinned': `bun -e "require('node:fs').writeFileSync('typecheck.marker', 'ran')"`,
        },
      }),
    );

    for (const file of inert) write(file, 'inert fixture capture input\n');

    for (const [file, bytes] of runtimeBytes)
      if (file !== 'package.json' && file !== '.bun-version') write(file, bytes);
  };
}

/** Only for a completed, owned inert fixture; never follow its dependency links. */
export function restoreOwnedCoverageDirectoryWrites(directory: string): void {
  chmodSync(directory, 0o700);

  for (const entry of readdirSync(directory, { withFileTypes: true }))
    if (entry.isDirectory()) restoreOwnedCoverageDirectoryWrites(path.join(directory, entry.name));
}
