import { expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFixtureFile } from '../../tooling/admission-gate-fixture.js';
import { runBoundedSubprocess } from './bounded-subprocess.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

export type Capture = ReturnType<typeof readCapture>;

type Source = (resultPath: string) => string;

const limit = 16 * 1024;
const packageRoot = path.resolve(import.meta.dirname, '../..');

export function readCapture(resultPath: string) {
  const row: unknown = JSON.parse(readFileSync(resultPath, 'utf8'));
  expect(isRecord(row)).toBe(true);

  if (!isRecord(row)) throw Error('Child produced an invalid capture record');

  return row;
}

export async function withControl(label: string, check: (root: string) => Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-runtime-config-rebind-' + label + '-'));

  try {
    await check(root);
  } catch (error) {
    console.warn('Retained failed child control: ' + root);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
}

export async function runChild(
  root: string,
  files: string[],
  options: { timeoutMs: number; isolated?: boolean; bundle?: boolean; exit?: number },
) {
  const args = options.isolated ? [] : ['--parallel=1', '--no-isolate'];

  const child = await runBoundedSubprocess(process.execPath, ['test', '--timeout', '5000', ...args, ...files], {
    cwd: root,
    timeoutMs: options.timeoutMs,
    env: options.bundle ? { ...process.env, VIDA_CONFIG_REBIND_TEST_BUNDLE: packageRoot } : process.env,
    stdoutLimitBytes: limit,
    stderrLimitBytes: limit,
  });

  const stderr = child.stderr.toString();
  expect(child.closeObserved).toBe(true);
  expect(child.timedOut).toBe(false);
  expect(child.childError).toBeNull();
  expect(child.exitCode, stderr).toBe(options.exit ?? 0);
  expect(child.signal).toBeNull();

  return stderr;
}

export function verifyChild(
  label: string,
  source: Source,
  check: (capture: Capture) => void,
  expectedFailure?: string,
) {
  return withControl(label, async (root) => {
    const result = path.join(root, 'result.json');
    writeFixtureFile(root, 'fixture.test.ts', source(result));

    const stderr = await runChild(root, ['./fixture.test.ts'], {
      timeoutMs: 30_000,
      bundle: true,
      exit: expectedFailure ? 1 : 0,
    });

    if (expectedFailure) expect(stderr).toContain(expectedFailure);
    check(readCapture(result));
  });
}

export function isolated(label: string, source: Source, check: (stderr: string, result: string) => void, exit = 0) {
  return withControl(label, async (root) => {
    const result = path.join(root, 'result.json');
    const file = label + '.test.ts';
    writeFixtureFile(root, file, source(result));
    check(await runChild(root, ['./' + file], { timeoutMs: 4000, isolated: true, exit }), result);
  });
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
