import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expectReturned } from './expect-rejection.ts';
import { commandOutcomeUnknown, readPin } from '../../bin/bun.ts';
import { isRecord as isRecordValue } from '../../src/contracts/forward-controller-values.ts';
import { isFunctionValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

export interface CommandResult {
  status: number | null;
  signal?: NodeJS.Signals | null;
  stdout?: string | Buffer | null;
  stderr?: string | Buffer | null;
  pid?: number;
  error?: NodeJS.ErrnoException;
}

export interface LauncherSpawnOptions extends SpawnSyncOptions {
  detached?: boolean;
}

export interface LauncherCall {
  command: string;
  argv: readonly string[];
  options: LauncherSpawnOptions;
}

interface PackageManifest {
  name: string;
  packageManager: string;
  engines: { bun: string; node?: string };
  scripts: Record<string, string>;
}

function isUnknownFunction<T>(value: (...args: never[]) => T): value is (...args: unknown[]) => T {
  return isFunctionValue(value);
}

function isPackageManifest(value: unknown): value is PackageManifest {
  if (!isRecordValue(value)) return false;
  const name: unknown = value.name;
  const packageManager: unknown = value.packageManager;
  const engines: unknown = value.engines;
  const scripts: unknown = value.scripts;

  if (!isStringValue(name) || !isStringValue(packageManager) || !isRecordValue(engines) || !isRecordValue(scripts))
    return false;
  const bun: unknown = engines.bun;
  const node: unknown = engines.node;

  return (
    isStringValue(bun) &&
    (node === undefined || isStringValue(node)) &&
    Object.values(scripts).every((entry) => isStringValue(entry))
  );
}

export function readPackageManifest(file: string): PackageManifest {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));

  if (!isPackageManifest(value)) throw new Error('Package manifest fixture is invalid.');

  return value;
}

export function isStatsValue(value: unknown): value is fs.Stats {
  return isObjectValue(value) && value !== null && 'ino' in value && 'isFile' in value && isFunctionValue(value.isFile);
}

export function invokeRuntimeArguments<T>(target: (...args: never[]) => T, args: readonly unknown[]): T {
  if (!isUnknownFunction<T>(target)) throw new TypeError('runtime call target is not a function');

  return target.call(undefined, ...args);
}

export function systemError(code: string, message = code): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

export const temporaryRoots = new Set<string>();

export function cleanupFixtures() {
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
  temporaryRoots.clear();
}

export function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'runtime-bun-pin-'));
  temporaryRoots.add(root);
  const pin = expectReturned(() => readPin());
  writeFileSync(path.join(root, '.bun-version'), `${pin}\n`);
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      packageManager: `bun@${pin}`,
      engines: { bun: pin, node: '24.x' },
      scripts: { test: 'unchanged' },
    }),
  );

  return { root, pin };
}

export function success(stdout = ''): CommandResult {
  return { status: 0, signal: null, stdout };
}

export function retainFailedFixture(run: (value: ReturnType<typeof fixture>) => void): void {
  const value = fixture();

  try {
    run(value);
  } catch (error: unknown) {
    temporaryRoots.delete(value.root);
    console.error('Retained failed toolchain gap fixture: ' + value.root);
    throw error;
  }
}

export function assertVersionProbe(call: LauncherCall | undefined, root: string, env: NodeJS.ProcessEnv): void {
  assert.ok(call);
  assert.deepEqual(call.argv, ['--version']);
  assert.equal(call.options.cwd, root);
  assert.equal(call.options.encoding, 'utf8');
  assert.equal(call.options.windowsHide, true);
  const timeout = call.options.timeout;
  assert.ok(Number.isSafeInteger(timeout) && timeout! > 0 && timeout! <= 30_000);

  for (const [key, value] of Object.entries(env)) assert.equal(call.options.env?.[key], value);
}

function stagedManifest() {
  const { root } = fixture();
  const manifestPath = path.join(root, 'package.json');
  const before = readFileSync(manifestPath);
  writeFileSync(path.join(root, '.bun-version'), '9.8.7\n');

  return { root, manifestPath, before };
}

export const moduleUrl = new URL('../../bin/bun.ts', import.meta.url).href;

export function runProgram(program: string, timeout: number, env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8', windowsHide: true, timeout, env });
  assert.equal(commandOutcomeUnknown(result), false, result.stderr);
  assert.equal(result.status, 0, result.stderr);

  return result.stdout.trim();
}

export function withStagedManifest(reason: string, check: (stage: ReturnType<typeof stagedManifest>) => void) {
  const stage = stagedManifest();

  try {
    check(stage);
  } catch (error) {
    temporaryRoots.delete(stage.root);
    console.error(reason + stage.root);
    throw error;
  }
}

export function recordLaunch(calls: LauncherCall[], reply: (attempt: number) => CommandResult) {
  return (command: string, argv: readonly string[], options: LauncherSpawnOptions) => {
    calls.push({ command, argv, options });

    return reply(calls.length);
  };
}
