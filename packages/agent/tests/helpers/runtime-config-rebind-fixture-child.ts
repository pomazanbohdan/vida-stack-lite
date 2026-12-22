import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFixtureFile } from '../../tooling/admission-gate-fixture.js';
import { runBoundedSubprocess } from './bounded-subprocess.ts';

export async function runActualFixtureChild(label: string, source: string) {
  const root = mkdtempSync(path.join(tmpdir(), `vida-runtime-config-rebind-${label}-`));
  writeFixtureFile(root, 'fixture.test.ts', source);
  const packageRoot = path.resolve(import.meta.dirname, '../..');

  const child = await runBoundedSubprocess(
    process.execPath,
    ['test', '--timeout', '5000', '--parallel=1', '--no-isolate', './fixture.test.ts'],
    {
      cwd: root,
      env: { ...process.env, VIDA_CONFIG_REBIND_TEST_BUNDLE: packageRoot },
      timeoutMs: 30_000,
      stdoutLimitBytes: 16 * 1024,
      stderrLimitBytes: 16 * 1024,
    },
  );

  return { root, child };
}

export function actualFixturePrelude(resultPath: string): string {
  const helperUrl = pathToFileURL(path.resolve(import.meta.dirname, 'runtime-config-rebind-fixture.ts')).href;

  return `
    import { afterAll, expect, spyOn, test } from 'bun:test';
    import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
    import { Database } from 'bun:sqlite';
    const fixtureApi = await import(${JSON.stringify(helperUrl)});
    const { cleanupRuntimeConfigFixtureRoots, fixture, fixtureCall, registerRuntimeConfigFixtureCleanup, sourceCorrectionNativeFixture, sourceCorrectionNativeRuntime, sourceCorrectionRebindWithNative, withDatabase } = fixtureApi;
    const { retryPendingWorkspaceDatabaseCloses } = await import(${JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '../../src/config/workspace-database-raw.ts')).href)});
    registerRuntimeConfigFixtureCleanup();
    const f = fixture();
    const resultPath = ${JSON.stringify(resultPath)};
    const baselinePath = process.env.PATH ?? '';
  `;
}
