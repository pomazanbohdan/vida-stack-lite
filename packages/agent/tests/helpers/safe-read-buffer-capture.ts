import { expect } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBoundedSubprocess, subprocessFailure } from './bounded-subprocess.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

const repositoryRoot = path.resolve(import.meta.dir, '../../../..');
const childFile = fileURLToPath(new URL('./verified-package-capture-child.ts', import.meta.url));

export async function withCapture(run: (root: string) => void | Promise<void>): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-package-capture-'));
  const retainedRoot = root + '-retained';
  let observedSuccess = false;

  try {
    assertCaptureAvailable(root);
    await run(root);
    observedSuccess = true;
  } finally {
    if (observedSuccess) {
      rmSync(root, { recursive: true, force: true });
      rmSync(retainedRoot, { recursive: true, force: true });
    } else {
      process.stderr.write('Retained failed or uncertain package-capture fixture: ' + root + '\n');

      if (existsSync(retainedRoot))
        process.stderr.write('Retained original package-capture root: ' + retainedRoot + '\n');
    }
  }
}

export function capture(root: string, target: string, limit?: number): Buffer {
  const access = requireSafeRepositoryAccess(root);

  if (!access.readVerifiedCaptureBytes) throw new Error('Linux verified capture capability is absent');

  return access.readVerifiedCaptureBytes(target, 'package capture candidate', limit);
}

function assertCaptureAvailable(root: string): void {
  const access = requireSafeRepositoryAccess(root);
  expect(access.readVerifiedCaptureBytes).toBeTypeOf('function');
}

export function expectRejectedWith(root: string, target: string, fragment: string, limit?: number): void {
  expect(() => capture(root, target, limit)).toThrow(fragment);
}

export async function raceCapture(root: string, race: 'rename' | 'inplace' | 'ancestor' | 'root') {
  const child = await runBoundedSubprocess(process.execPath, ['--no-env-file', '--no-install', childFile, root, race], {
    cwd: repositoryRoot,
    timeoutMs: 5000,
    stdoutLimitBytes: 8192,
    stderrLimitBytes: 8192,
  });

  expect(child.closeObserved).toBe(true);
  expect(child.timedOut).toBe(false);
  expect(child.exitCode, subprocessFailure('verified capture ' + race + ' race child', child)).toBe(0);
  const value: unknown = JSON.parse(child.stdout.toString('utf8'));

  if (!isRecord(value)) throw new Error('Verified capture child result must be an object.');

  return {
    schema: value.schema,
    race: value.race,
    denied: value.denied,
    mutation_applied: value.mutation_applied,
    denial_message: value.denial_message,
  };
}
