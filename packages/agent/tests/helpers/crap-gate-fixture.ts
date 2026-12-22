import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type CrapRuntimeFixture = {
  runtimeScenario: boolean;
  retainedRuntimePath: string;
  runtimeReference: string | { path: string } | undefined;
};

function write(target: string, bytes: string): void {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}

function linkDirectory(target: string, linkPath: string): void {
  symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

export function prepareCrapRuntimeFixture(scenario: string, root: string): CrapRuntimeFixture {
  const runtimeScenario = scenario.startsWith('runtime-');
  const retainedRuntimePath = path.join(root, 'retained-runtime', 'bun');
  const outsideRuntimePath = path.join(root, 'outside-runtime', 'bun');
  const linkPath = path.join(root, 'retained-runtime-link');
  let runtimeReference: string | { path: string } | undefined;

  if (scenario === 'runtime-valid') {
    write(retainedRuntimePath, 'synthetic retained runtime');
    runtimeReference = path.relative(root, retainedRuntimePath);
  } else if (scenario === 'runtime-ancestor-symlink') {
    write(outsideRuntimePath, 'synthetic retained runtime');
    linkDirectory(path.dirname(outsideRuntimePath), linkPath);
    runtimeReference = 'retained-runtime-link/bun';
  } else if (scenario === 'runtime-final-symlink') {
    // Unprivileged Windows can create a directory junction but not a file symlink.
    if (process.platform === 'win32') {
      mkdirSync(outsideRuntimePath, { recursive: true });
      linkDirectory(outsideRuntimePath, linkPath);
    } else {
      write(outsideRuntimePath, 'synthetic retained runtime');
      symlinkSync(outsideRuntimePath, linkPath);
    }

    runtimeReference = 'retained-runtime-link';
  } else if (scenario === 'runtime-traversal') {
    runtimeReference = '../outside-runtime/bun';
  } else if (scenario === 'runtime-absolute') {
    runtimeReference = outsideRuntimePath;
  } else if (scenario === 'runtime-nonstring') {
    runtimeReference = { path: 'retained-runtime/bun' };
  } else if (scenario === 'runtime-missing-file') {
    runtimeReference = 'retained-runtime/missing-bun';
  } else if (scenario === 'runtime-directory') {
    mkdirSync(path.dirname(retainedRuntimePath), { recursive: true });
    runtimeReference = path.relative(root, path.dirname(retainedRuntimePath));
  }

  return { runtimeScenario, retainedRuntimePath, runtimeReference };
}
