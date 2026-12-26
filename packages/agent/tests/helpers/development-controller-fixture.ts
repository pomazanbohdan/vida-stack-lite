import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createInitializationBundle } from './init-bundle.ts';
import { initializeProjectFromBundle } from '../../bin/init-core.ts';

import { expect, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';

export const packageRoot = path.resolve(import.meta.dirname, '../..');

export async function initializeSourceTarget(scratch: string): Promise<string> {
  const configuredTarget = process.env.VIDA_CONTROLLER_TEST_TARGET;

  if (configuredTarget !== undefined) return configuredTarget;
  const target = path.join(scratch, 'source');
  const bundle = createInitializationBundle(packageRoot, target, undefined, 'packages/agent');

  const initialized = await initializeProjectFromBundle(
    { projectRoot: target, repository: 'controller-source-fixture', projectMappings: ['agent=packages/agent'] },
    bundle,
  );

  assert.equal(initialized.status, 'initialized');

  return target;
}

export function cleanupOwnedFixture(scratch: string): void {
  const tempRoot = realpathSync(tmpdir());
  const resolved = realpathSync(scratch);
  const relative = path.relative(tempRoot, resolved);

  if (resolved !== scratch || !relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Fixture cleanup requires the exact physical owned temporary path');
  }

  rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

export async function withControllerFixture(label: string, check: (scratch: string) => Promise<void> | void) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'vida-controller-' + label));

  try {
    await check(scratch);
  } catch (error) {
    console.error('Retained failed or uncertain controller fixture: ' + scratch);
    throw error;
  }

  if (!label && process.env.VIDA_CONTROLLER_DIAGNOSTICS === 'true')
    console.error('Retained diagnostic controller fixture: ' + scratch);
  else cleanupOwnedFixture(scratch);
}

export async function withCleanup(cleanups: Array<() => undefined>, check: () => Promise<void>) {
  let failure: { readonly error: unknown } | undefined;

  try {
    await check();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(cleanups, failure);
  }
}

export async function withOutput(run: (output: string[]) => Promise<void>) {
  const output: string[] = [];

  const stdout = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.push(String(chunk));

    return true;
  });

  await withCleanup(
    [
      () => {
        stdout.mockRestore();
      },
    ],
    () => run(output),
  );

  return output.join('');
}

export async function withRestoredControllerMetadata(file: string, operation: () => Promise<void>) {
  const before = existsSync(file) ? readFileSync(file) : undefined;
  await withCleanup(
    [
      () => {
        if (before === undefined) {
          if (existsSync(file)) unlinkSync(file);
          expect(existsSync(file)).toBe(false);
        } else {
          writeFileSync(file, before);
          assert.deepEqual(readFileSync(file), before);
        }
      },
    ],
    operation,
  );
}

export function checkObservation(root: string) {
  expect(JSON.parse(readFileSync(path.join(root, 'controller-child.json'), 'utf8'))).toMatchObject({
    exit_code: 0,
    signal: null,
    timed_out: false,
    capture_status: 'complete',
  });
  expect(JSON.parse(readFileSync(path.join(root, 'parent-complete.json'), 'utf8'))).toMatchObject({
    status: 'complete',
    controller_child: 'complete',
  });
}
