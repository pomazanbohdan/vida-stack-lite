import { isRecord } from './run-request-fields.ts';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  type BigIntStats,
} from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCliErrorProperty as errorProperty } from './cli-error-properties.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { STABLE_VERSION, sha256Hex } from '../src/contracts/check-primitives.ts';

const bundleRoot = fileURLToPath(new URL('../', import.meta.url));

interface ExecutionBudget {
  deadline: number;
  remaining(maximum?: number): number;
  cleanupTimeout(): number;
  child(duration: number, reserve?: number): ExecutionBudget;
}

interface CommandResult {
  status: number | null;
  signal?: NodeJS.Signals | null;
  pid?: number;
  error?: NodeJS.ErrnoException;
  stdout?: string | Buffer | null;
  stderr?: string | Buffer | null;
}

interface TrackedCommandResult extends CommandResult {
  timedOut?: boolean | undefined;
  timeoutMs?: number | undefined;
  cleanupTimeoutMs?: number | undefined;
  cleanupAttempted?: boolean | undefined;
  cleanupOutcome?: string | undefined;
  cleanupStatus?: number | null | undefined;
  cleanupErrorCode?: string | undefined;
  childElapsedMs?: number | undefined;
  cleanupElapsedMs?: number | undefined;
  diagnosticLabel?: string | undefined;
  elapsedMs?: number | undefined;
}

type TerminalCommandResult = TrackedCommandResult & { status: number };

interface CleanupResult {
  status?: number | null;
  signal?: NodeJS.Signals | null;
  error?: NodeJS.ErrnoException;
}

type TimeoutCleanup = (pid: number, timeout: number) => CleanupResult | undefined;

type PinnedSpawnOptions = import('node:child_process').SpawnSyncOptions & { detached?: boolean };

type PinnedSpawn = (command: string, args: readonly string[], options: PinnedSpawnOptions) => CommandResult;

type BoundedSpawnOptions = PinnedSpawnOptions & {
  budget?: ExecutionBudget | undefined;
  diagnostics?: boolean | undefined;
  coverageReviewPolicy?: CoverageReviewClockPolicy | undefined;
};

type CoverageReviewClockPolicy = {
  maximum_ms: number;
  report_reserve_ms: 30000;
  original_duration_ms: string | null;
  original_expiry_ms: string | null;
  ancestor_duration_ms: string | null;
  ancestor_expiry_ms: string | null;
};

interface BunOptions {
  root?: string;
  env?: NodeJS.ProcessEnv;
  executable?: string;
  node?: string;
  npmCli?: string;
  spawn?: PinnedSpawn;
  cleanup?: TimeoutCleanup;
  budget?: ExecutionBudget | undefined;
  cwd?: string;
  timeoutMs?: number;
  diagnostics?: boolean;
  inheritProcessGroup?: boolean;
}

function errorCode(error: unknown): string | undefined {
  const code = errorProperty(error, 'code');

  return isStringValue(code) ? code : undefined;
}

function manifestRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Bun manifest must contain JSON objects.');

  return value;
}

function parseManifest(bytes: string): Record<string, unknown> {
  const value: unknown = JSON.parse(bytes);

  return manifestRecord(value);
}

type StandaloneRuntime = { root: string; executable: string };

function isAbsoluteMarker(value: unknown): value is string {
  return isStringValue(value) && path.isAbsolute(value);
}

// These markers select an already materialized executable payload, never authority.
function standaloneMarkers(env: NodeJS.ProcessEnv): StandaloneRuntime | null {
  const root = env.VIDA_STANDALONE_ROOT;
  const executable = env.VIDA_STANDALONE_EXECUTABLE;

  if (root === undefined && executable === undefined) return null;
  const invalidMarkers = 'Embedded runtime markers do not match the executing pinned Bun payload.';

  if (
    !isStringValue(process.versions.bun) ||
    env.BUN_BE_BUN !== '1' ||
    !isAbsoluteMarker(root) ||
    path.resolve(root) !== root ||
    !isAbsoluteMarker(executable)
  )
    throw new Error(invalidMarkers);
  const executing = realpathSync.native(process.execPath);

  if (executable !== process.execPath && realpathSync.native(executable) !== executing) throw new Error(invalidMarkers);

  return { root, executable: executing };
}

function assertStandaloneRoot(root: string): void {
  for (let current = root; ; current = path.dirname(current)) {
    const info = lstatSync(current);

    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Embedded package root must be a non-link directory.');

    if (current === path.dirname(current)) break;
  }
}

export function readStandalonePackage(
  env: NodeJS.ProcessEnv = process.env,
): (StandaloneRuntime & { manifest: Record<string, unknown> }) | null {
  const selected = standaloneMarkers(env);

  if (!selected) return null;
  const { root, executable: executing } = selected;
  assertStandaloneRoot(root);
  const manifest = parseManifest(readFileSync(path.join(root, 'package.json'), 'utf8'));

  if (manifest.name !== 'vida-agent') throw new Error('Embedded package identity differs.');
  const pin = readPin(root);
  assertManifestPin(manifest, pin);

  if (pin !== process.versions.bun) throw new Error('Embedded runtime pin differs.');

  return { root, executable: executing, manifest };
}

export function standaloneRuntime(env: NodeJS.ProcessEnv = process.env): StandaloneRuntime | null {
  const selected = readStandalonePackage(env);

  return selected && { root: selected.root, executable: selected.executable };
}

export function standaloneEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return copyRuntimeEnvironment(env, standaloneRuntime(env) !== null);
}

function copyRuntimeEnvironment(env: NodeJS.ProcessEnv, embedded: boolean): NodeJS.ProcessEnv {
  const next = { ...env };

  if (!embedded) return next;

  for (const key of Object.keys(next))
    if (['NODE_OPTIONS', 'BUN_OPTIONS'].includes(key.toUpperCase())) delete next[key];
  next.BUN_BE_BUN = '1';

  return next;
}

export function readPin(root: string = bundleRoot): string {
  const file = path.join(root, '.bun-version');
  const identity = lstatSync(file);

  if (!identity.isFile() || identity.isSymbolicLink()) throw new Error('Bun pin must be a regular non-link file.');
  const pin = readFileSync(file, 'utf8').trim();

  if (!STABLE_VERSION.test(pin)) {
    throw new Error('.bun-version must contain one exact stable Bun version.');
  }

  return pin;
}

function manifestEngines(manifest: Record<string, unknown>): Record<string, unknown> {
  return manifestRecord(manifest.engines ?? {});
}

export function checkManifest(root: string, pin: string): void {
  assertManifestPin(parseManifest(readFileSync(path.join(root, 'package.json'), 'utf8')), pin);
}

export function assertManifestPin(manifest: Record<string, unknown>, pin: string): void {
  if (manifest.packageManager !== `bun@${pin}` || manifestEngines(manifest).bun !== pin) {
    throw new Error(
      'Bun manifest mirrors differ from .bun-version; run bun bin/bun.ts --sync-pin from packages/agent.',
    );
  }
}

function matchesPinFile(current: BigIntStats, identity: Pick<BigIntStats, 'dev' | 'ino'>): boolean {
  return current.isFile() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino;
}

function pinStageStatus(file: string, identity: Pick<BigIntStats, 'dev' | 'ino'>) {
  const current = lstatSync(file, { bigint: true, throwIfNoEntry: false });

  if (current === undefined) return 'missing';

  if (!matchesPinFile(current, identity)) return 'identity-mismatch';

  return 'match';
}

function assertManifestRoot(root: string): void {
  let ancestor = path.resolve(root);

  for (;;) {
    if (lstatSync(ancestor).isSymbolicLink()) throw new Error('Bun manifest root contains a symbolic link.');
    const parent = path.dirname(ancestor);

    if (parent === ancestor) break;
    ancestor = parent;
  }
}

function assertPinUnchanged(root: string, file: string, identity: BigIntStats, before: string, pin: string): void {
  if (
    !matchesPinFile(lstatSync(file, { bigint: true }), identity) ||
    readFileSync(file, 'utf8') !== before ||
    readPin(root) !== pin
  ) {
    throw new Error('Bun pin or manifest changed during synchronization; retry against the current files.');
  }
}

export function syncPin(root: string = bundleRoot): boolean {
  const pin = readPin(root);
  const file = path.join(root, 'package.json');
  assertManifestRoot(root);

  const identity = lstatSync(file, { bigint: true });

  if (!identity.isFile() || identity.isSymbolicLink()) throw new Error('Bun manifest must be a regular file.');
  const before = readFileSync(file, 'utf8');
  const manifest = parseManifest(before);
  const engines = manifestEngines(manifest);

  if (manifest.packageManager === `bun@${pin}` && engines.bun === pin) return false;
  manifest.packageManager = `bun@${pin}`;
  manifest.engines = { ...engines, bun: pin };
  const after = `${JSON.stringify(manifest, null, 2)}\n`;
  const temporary = path.join(root, `.bun-pin-${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  let ownsTemporary = false;
  let stageIdentity: Pick<BigIntStats, 'dev' | 'ino'> | undefined;
  let primaryFailure: { error: unknown } | undefined;

  try {
    descriptor = openSync(temporary, 'wx', Number(identity.mode & 0o777n));
    ownsTemporary = true;
    stageIdentity = fstatSync(descriptor, { bigint: true });
    writeFileSync(descriptor, before.includes('\r\n') ? after.replaceAll('\n', '\r\n') : after);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    assertPinUnchanged(root, file, identity, before, pin);

    if (pinStageStatus(temporary, stageIdentity) !== 'match')
      throw new Error('Bun staged manifest identity changed during synchronization; no replacement permitted.');
    renameSync(temporary, file);
    ownsTemporary = false;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (descriptor !== undefined) closeSync(descriptor);
        },
        () => {
          if (!ownsTemporary) return;

          if (stageIdentity === undefined) return 'indeterminate';
          const status = pinStageStatus(temporary, stageIdentity);

          if (status !== 'match') return status;
          unlinkSync(temporary);

          return 'removed';
        },
      ],
      primaryFailure,
    );
  }

  return true;
}

export function findNpmCli(node: string = process.execPath): string {
  const directory = path.dirname(realpathSync(node));

  const candidates = [
    path.join(directory, 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(directory, '../lib/node_modules/npm/bin/npm-cli.js'),
    path.resolve(directory, '../share/nodejs/npm/bin/npm-cli.js'),
  ];

  const found = candidates.find(
    (file) => file && path.basename(file) === 'npm-cli.js' && existsSync(file) && statSync(file).isFile(),
  );

  if (!found) throw new Error('Pinned Bun bootstrap requires Node.js with npm installed.');

  return found;
}

export function positiveExitStatus(status: number | null): number {
  return isNumberValue(status) && Number.isInteger(status) && status > 0 ? status : 1;
}

function nonzeroIntegerStatus(status: number | null | undefined): boolean {
  return isNumberValue(status) && Number.isInteger(status) && status !== 0;
}

function unknownExitStatus(status: number | null | undefined): boolean {
  return !isNumberValue(status) || !Number.isSafeInteger(status) || status < 0;
}

function succeeded(result: TrackedCommandResult, label: string): string {
  if (result.error || result.signal || result.status !== 0) {
    const diagnostic = result.timedOut
      ? ` Timed out after ${result.timeoutMs} ms${result.cleanupAttempted ? '; process-tree cleanup was attempted' : ''}. Cleanup outcome: ${result.cleanupOutcome ?? 'unknown'}.`
      : '';

    const error = Object.assign(
      new Error(`${label} failed${result.signal ? ` (${result.signal})` : ''}.${diagnostic}`),
      {
        exitCode: positiveExitStatus(result.status),
        timedOut: result.timedOut ?? false,
        cause: result.error,
      },
    );

    throw error;
  }

  return String(result.stdout ?? '').trim();
}

function cleanupTimedOutProcessTree(result: TrackedCommandResult, cleanup: TimeoutCleanup = defaultTimeoutCleanup) {
  if (!result?.pid) return { attempted: false, outcome: 'unknown' };

  try {
    const observation = cleanup(result.pid, result.cleanupTimeoutMs ?? 30_000);

    const outcome =
      observation?.error || observation?.signal || nonzeroIntegerStatus(observation?.status)
        ? 'failed'
        : observation?.status === 0
          ? 'command_succeeded'
          : 'unknown';

    return { attempted: true, outcome, status: observation?.status, error_code: errorCode(observation?.error) };
  } catch (error: unknown) {
    return { attempted: true, outcome: 'failed', error_code: errorCode(error) };
  }
}

function defaultTimeoutCleanup(pid: number, timeout = 30_000): CleanupResult | undefined {
  if (process.platform === 'win32') {
    return spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      timeout,
    });
  }

  process.kill(-pid, 'SIGKILL');

  return undefined; // A sent signal is not observed process-tree termination.
}

function executionCeiling(env: NodeJS.ProcessEnv) {
  const duration = env.VIDA_PINNED_COMMAND_BUDGET_MS;
  const expiry = env.VIDA_PINNED_COMMAND_DEADLINE_MS;

  for (const value of [duration, expiry])
    if (value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))))
      throw new Error('Invalid inherited pinned command budget.');

  return {
    duration: duration === undefined ? Infinity : Number(duration),
    expiry: expiry === undefined ? Infinity : Number(expiry),
  };
}

const inherited = executionCeiling(process.env);
const inheritedDeadline = performance.now() + Math.min(inherited.duration, inherited.expiry - Date.now());

export function writeDiagnosticSync(
  value: string,
  write: (fd: number, bytes: Buffer, offset: number, length: number) => number = writeSync,
): void {
  const bytes = Buffer.from(value);
  let confirmedBytes = 0;

  while (confirmedBytes < bytes.length) {
    try {
      const remaining = bytes.length - confirmedBytes;
      const written = write(2, bytes, confirmedBytes, remaining);

      if (!Number.isInteger(written) || written <= 0 || written > remaining)
        throw new Error('Diagnostic output returned an invalid byte count.');
      confirmedBytes += written;
    } catch (error) {
      throw Object.assign(new Error('Diagnostic output failed.', { cause: error }), { confirmedBytes });
    }
  }
}

export function executionBudget(timeoutMs = Infinity, reserveMs = 1_000, parentDeadline = Infinity): ExecutionBudget {
  if (
    !(Number.isSafeInteger(timeoutMs) || timeoutMs === Infinity) ||
    timeoutMs <= 0 ||
    !Number.isSafeInteger(reserveMs) ||
    reserveMs < 0 ||
    !(Number.isFinite(parentDeadline) || parentDeadline === Infinity)
  )
    throw new Error('Execution budget and reserve must be bounded integer durations.');
  const deadline = Math.min(performance.now() + timeoutMs, inheritedDeadline, parentDeadline);

  return {
    deadline,
    remaining(maximum = timeoutMs) {
      if (!(Number.isSafeInteger(maximum) || maximum === Infinity) || maximum <= 0)
        throw new Error('Child allowance must be a positive integer duration.');
      const remaining = Math.floor(Math.min(maximum, deadline - performance.now() - reserveMs));

      if (remaining <= 0) throw new Error('Execution budget exhausted before child launch.');

      return remaining;
    },
    cleanupTimeout() {
      // The existing reserve covers both cleanup and reporting. Cleanup cannot
      // spend the report half, even when the child returns after its allowance.
      if (reserveMs === 0) return Math.max(0, Math.floor(deadline - performance.now()));

      return Math.max(
        0,
        Math.min(Math.floor(reserveMs / 2), Math.floor(deadline - performance.now() - Math.ceil(reserveMs / 2))),
      );
    },
    child(duration: number, reserve = 1_000) {
      return executionBudget(duration, reserve, deadline - reserveMs);
    },
  };
}

function childAllowance(options: BoundedSpawnOptions, timeout: number, budget: ExecutionBudget | undefined) {
  if (!(Number.isSafeInteger(timeout) || timeout === Infinity) || timeout <= 0)
    throw new Error('Child allowance must be a positive integer duration.');
  const environment = options.env ?? process.env;
  const ceiling = executionCeiling(environment);

  const allowance = Math.min(
    timeout,
    ceiling.duration,
    ceiling.expiry - Date.now(),
    inheritedDeadline - performance.now(),
  );

  if (allowance <= 0) throw new Error('Execution budget exhausted before child launch.');
  const timeoutMs = budget ? budget.remaining(Math.floor(allowance)) : Math.floor(allowance);
  const issuedAt = Date.now();
  const childDeadline = Math.min(ceiling.expiry, inherited.expiry, issuedAt + timeoutMs);

  return { environment, timeoutMs, issuedAt, childDeadline };
}

function recordTimeoutCleanup(
  result: TrackedCommandResult,
  timeoutMs: number,
  budget: ExecutionBudget | undefined,
  inheritProcessGroup: boolean,
  cleanup: TimeoutCleanup,
  label: string,
) {
  result.timedOut = true;
  result.timeoutMs = timeoutMs;
  result.cleanupTimeoutMs = budget ? Math.min(30_000, budget.cleanupTimeout()) : 30_000;
  const cleanupStarted = performance.now();

  const observation =
    result.cleanupTimeoutMs > 0 && !inheritProcessGroup
      ? cleanupTimedOutProcessTree(result, cleanup)
      : { attempted: false, outcome: 'unknown', status: undefined, error_code: undefined };

  result.cleanupAttempted = observation.attempted;
  result.cleanupOutcome = observation.outcome;
  result.cleanupStatus = observation.status;
  result.cleanupErrorCode = observation.error_code;
  result.cleanupElapsedMs = performance.now() - cleanupStarted;
  result.diagnosticLabel = label;
}

function childDiagnostic(result: TrackedCommandResult, label: string, started: number, timeoutMs: number) {
  return JSON.stringify({
    stage: label,
    elapsed_ms: performance.now() - started,
    child_elapsed_ms: result.childElapsedMs,
    cleanup_elapsed_ms: result.cleanupElapsedMs ?? null,
    cleanup_allowance_ms: result.cleanupTimeoutMs ?? null,
    timeout_ms: Number.isFinite(timeoutMs) ? timeoutMs : null,
    status: result.status,
    signal: result.signal,
    timed_out: result.timedOut ?? false,
    cleanup_outcome: result.cleanupOutcome ?? null,
    cleanup_status: result.cleanupStatus ?? null,
    cleanup_error_code: result.cleanupErrorCode ?? null,
    error_code: result.error?.code ?? null,
  });
}

export function boundedSpawnSync(
  spawn: PinnedSpawn,
  command: string,
  args: readonly string[],
  options: BoundedSpawnOptions,
  label: string,
  cleanup: TimeoutCleanup = defaultTimeoutCleanup,
): TrackedCommandResult {
  const { budget, diagnostics = false, timeout = Infinity, coverageReviewPolicy, ...spawnOptions } = options;

  const { environment, timeoutMs, issuedAt, childDeadline } = childAllowance(options, timeout, budget);
  const started = performance.now();
  const childEnvironment: NodeJS.ProcessEnv = { ...environment, VIDA_COVERAGE_REVIEW_CLOCK_POLICY: undefined };
  // A finite launch needs a separate group for its own timeout cleanup.
  const inheritProcessGroup = process.platform === 'linux' && timeoutMs === Infinity && spawnOptions.detached === false;

  const childOptions: PinnedSpawnOptions = {
    ...spawnOptions,
    env: childEnvironment,
    killSignal: 'SIGKILL',
    detached: process.platform !== 'win32' && !inheritProcessGroup,
  };

  if (Number.isFinite(timeoutMs)) {
    childOptions.timeout = timeoutMs;
    childEnvironment.VIDA_PINNED_COMMAND_BUDGET_MS = String(timeoutMs);
    childEnvironment.VIDA_PINNED_COMMAND_DEADLINE_MS = String(childDeadline);

    if (coverageReviewPolicy)
      childEnvironment.VIDA_COVERAGE_REVIEW_CLOCK_POLICY = JSON.stringify({
        ...coverageReviewPolicy,
        budget_ms: String(timeoutMs),
        deadline_ms: String(childDeadline),
        issued_at_ms: issuedAt,
      });
  }

  const result: TrackedCommandResult = spawn(command, args, childOptions);
  result.childElapsedMs = performance.now() - started;

  if (result?.error?.code === 'ETIMEDOUT') {
    recordTimeoutCleanup(result, timeoutMs, budget, inheritProcessGroup, cleanup, label);
  }

  result.elapsedMs = performance.now() - started;

  if (diagnostics) {
    try {
      writeDiagnosticSync(childDiagnostic(result, label, started, timeoutMs) + '\n');
    } catch (outputError) {
      const error = result.error
        ? new AggregateError([result.error, outputError], 'Child observation and diagnostic output failed.')
        : new Error('Child observation and diagnostic output failed.', { cause: outputError });

      throw Object.assign(error, { outputError, result });
    }
  }

  return result;
}

function isTerminalCommandResult(result: TrackedCommandResult | null | undefined): result is TerminalCommandResult {
  return !(
    !result ||
    result.timedOut === true ||
    Boolean(result.error) ||
    Boolean(result.signal) ||
    unknownExitStatus(result.status)
  );
}

export function commandOutcomeUnknown(result: TrackedCommandResult | null | undefined): boolean {
  return !isTerminalCommandResult(result);
}

export function requireTerminalCommand(
  result: TrackedCommandResult | null | undefined,
  label: string,
): TrackedCommandResult {
  if (!isTerminalCommandResult(result))
    throw new Error(
      `${label}: uncertain command outcome ${JSON.stringify({
        status: result?.status ?? null,
        signal: result?.signal ?? null,
        error_code: result?.error?.code ?? null,
        timed_out: result?.timedOut ?? false,
        timeout_ms: result?.timeoutMs ?? null,
        cleanup_outcome: result?.cleanupOutcome ?? null,
        cleanup_status: result?.cleanupStatus ?? null,
        cleanup_error_code: result?.cleanupErrorCode ?? null,
      })}`,
    );

  return result;
}

export function pinnedEnvironment(
  executable: string,
  env: NodeJS.ProcessEnv = process.env,
  root: string = bundleRoot,
): NodeJS.ProcessEnv {
  const embedded = standaloneRuntime(env);
  const next = copyRuntimeEnvironment(env, embedded !== null);
  const canonical = realpathSync(root);
  const observedPin = embedded?.root === canonical ? process.versions.bun : undefined;
  const pin = observedPin ?? readPin(canonical);
  const inheritedCache = env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
  // Derived namespaces follow the actual copy. Explicit custom paths and Bun's
  // supported empty and "0" disable settings remain caller-selected; no cache is cleared.

  const inheritedDefault =
    isStringValue(inheritedCache) &&
    /[\\/]\.tmp[\\/]vida-bun-cache[\\/][^\\/]+[\\/]\d+\.\d+\.\d+$/.test(inheritedCache);

  if (inheritedCache === undefined || inheritedDefault) {
    const installedPackage = canonical.split(path.sep).includes('node_modules');
    next.BUN_RUNTIME_TRANSPILER_CACHE_PATH = path.join(
      installedPackage ? homedir() : path.dirname(canonical),
      '.tmp',
      'vida-bun-cache',
      installedPackage ? sha256Hex(canonical) : path.basename(canonical),
      pin,
    );
  }

  const { keys, key } = environmentVariableKeys(env, 'PATH', process.platform === 'win32');

  for (const duplicate of keys) delete next[duplicate];
  next[key] = `${pinnedCommandDirectory(executable)}${path.delimiter}${env[key] ?? ''}`;

  return next;
}

function pinnedCommandDirectory(executable: string): string {
  const commandDirectory = path.dirname(executable);
  // npm can name the native Linux executable bun.exe. Its verified .bin/bun
  // alias lets nested shell commands keep using the same exact executable.
  const npmCommandDirectory = path.resolve(commandDirectory, '../../.bin');
  const npmCommand = path.join(npmCommandDirectory, process.platform === 'win32' ? 'bun.exe' : 'bun');

  try {
    if (realpathSync(npmCommand) === realpathSync(executable)) return npmCommandDirectory;
  } catch {
    /* Non-npm executables retain their own command directory. */
  }

  return commandDirectory;
}

function environmentVariableKeys(env: NodeJS.ProcessEnv, preferred: string, foldCase: boolean) {
  const keys = Object.keys(env).filter((key) => (foldCase ? key.toUpperCase() === preferred : key === preferred));

  return { keys, key: keys.includes(preferred) ? preferred : (keys[0] ?? preferred) };
}

interface BunResolutionContext {
  root: string;
  env: NodeJS.ProcessEnv;
  spawn: PinnedSpawn;
  cleanup: TimeoutCleanup;
}

function probeBunVersion(
  executable: string,
  label: string,
  context: BunResolutionContext,
  budget: ExecutionBudget | undefined,
): string {
  return succeeded(
    boundedSpawnSync(
      context.spawn,
      executable,
      ['--version'],
      { cwd: context.root, env: context.env, encoding: 'utf8', timeout: 30_000, windowsHide: true, budget },
      label,
      context.cleanup,
    ),
    label,
  );
}

function resolveSelectedBunExecutable(options: BunOptions, context: BunResolutionContext, pin: string): string {
  const { root, env, spawn, cleanup } = context;

  const executable = options.executable
    ? String(options.executable).trim()
    : succeeded(
        boundedSpawnSync(
          spawn,
          options.node!,
          [
            options.npmCli ?? findNpmCli(options.node!),
            'exec',
            '--yes',
            '--package',
            `bun@${pin}`,
            '--',
            'bun',
            '-e',
            'process.stdout.write(process.execPath)',
          ],
          { cwd: root, env, encoding: 'utf8', timeout: 180_000, windowsHide: true, budget: options.budget },
          'Exact Bun package resolution (npm)',
          cleanup,
        ),
        'Exact Bun package resolution (npm)',
      );

  if (!path.isAbsolute(executable) || /[\r\n\0]/.test(executable)) {
    throw new Error('Bun resolution did not return one absolute executable path.');
  }

  const version = probeBunVersion(executable, 'Resolved Bun version check', context, options.budget);

  if (version !== pin) throw new Error(`Resolved Bun is ${version}; .bun-version requires ${pin}.`);

  return executable;
}

function resolveEmbeddedBun(embedded: StandaloneRuntime, options: BunOptions): string {
  if (options.root && realpathSync(options.root) !== embedded.root)
    throw new Error('Embedded runtime package root differs.');

  if (options.executable && realpathSync(options.executable) !== embedded.executable)
    throw new Error('Embedded runtime executable differs.');

  return embedded.executable;
}

function findPathBun({ root, env }: BunResolutionContext): string | undefined {
  const { key: pathKey } = environmentVariableKeys(env, 'PATH', process.platform === 'win32');
  const { key: extensionKey } = environmentVariableKeys(env, 'PATHEXT', true);

  const extensions =
    process.platform === 'win32'
      ? String(env[extensionKey] ?? '.COM;.EXE')
          .split(';')
          .filter((extension) => /^\.(exe|com)$/i.test(extension))
      : [''];

  for (const directory of String(env[pathKey] ?? '')
    .split(path.delimiter)
    .filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.resolve(
        root,
        process.platform === 'win32' ? directory.replace(/^"(.*)"$/, '$1') : directory,
        `bun${extension}`,
      );

      try {
        if (statSync(candidate).isFile()) return realpathSync(candidate);
      } catch {
        /* Missing PATH entries fall through to the exact npm resolver. */
      }
    }
  }

  return undefined;
}

function matchingPathBun(context: BunResolutionContext, pin: string, budget: ExecutionBudget | undefined) {
  const discovered = findPathBun(context);

  if (!discovered || !path.isAbsolute(discovered) || /[\r\n\0]/.test(discovered)) return undefined;

  try {
    const version = probeBunVersion(discovered, 'PATH Bun version check', context, budget);

    if (version === pin) return discovered;
  } catch (error: unknown) {
    if (errorProperty(error, 'timedOut')) throw error;
    /* A failed PATH probe cannot bypass pinned npm resolution. */
  }

  return undefined;
}

function resolveLocalBun(options: BunOptions, resolution: BunResolutionContext, pin: string): string {
  if (options.executable) return resolveSelectedBunExecutable(options, resolution, pin);

  if (options.node === undefined && isStringValue(process.versions.bun)) {
    const version = probeBunVersion(process.execPath, 'Bun host version check', resolution, options.budget);

    if (version !== pin) throw new Error(`Bun host is ${version}; .bun-version requires ${pin}.`);

    return process.execPath;
  }

  const discovered = matchingPathBun(resolution, pin, options.budget);

  if (discovered) return discovered;

  if (options.node === undefined) {
    throw new Error('No Bun runtime matching .bun-version was found; run this launcher with the pinned Bun runtime.');
  }

  return resolveSelectedBunExecutable(options, resolution, pin);
}

export function resolvePinnedBun(options: BunOptions = {}): string {
  const embedded = standaloneRuntime(options.env ?? process.env);

  if (embedded) return resolveEmbeddedBun(embedded, options);
  const root = options.root ?? bundleRoot;
  const pin = readPin(root);
  checkManifest(root, pin);
  const spawn = options.spawn ?? spawnSync;
  const env = options.env ?? process.env;
  const cleanup = options.cleanup ?? defaultTimeoutCleanup;
  const resolution = { root, env, spawn, cleanup };

  return resolveLocalBun(options, resolution, pin);
}

function normalizedEntryPath(base: string, entry: string): string {
  const resolved = path.resolve(base, entry);

  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function coverageInvocationMode(
  args: readonly string[],
  root: string,
  cwd: string,
): 'current' | 'published' | undefined {
  const entry = args[0];

  if (!entry) return undefined;
  const selectedEntry = normalizedEntryPath(cwd, entry);

  const supportedEntries = [
    normalizedEntryPath(root, 'tooling/run-bun-coverage.ts'),
    normalizedEntryPath(root, '../../tooling/agent/run-coverage.ts'),
  ];

  if (!supportedEntries.includes(selectedEntry)) return undefined;

  if (args.length === 1) return 'current';

  if (args.length === 2 && args[1] === '--published-baseline=b549951') return 'published';

  return undefined;
}

function coverageReviewClockPolicy(maximum: number, environment: NodeJS.ProcessEnv): CoverageReviewClockPolicy {
  return {
    maximum_ms: maximum,
    report_reserve_ms: 30000,
    original_duration_ms: environment.VIDA_PINNED_COMMAND_BUDGET_MS ?? null,
    original_expiry_ms: environment.VIDA_PINNED_COMMAND_DEADLINE_MS ?? null,
    ancestor_duration_ms: inherited.duration === Infinity ? null : String(inherited.duration),
    ancestor_expiry_ms: inherited.expiry === Infinity ? null : String(inherited.expiry),
  };
}

function coverageIterationBudget(args: readonly string[], options: BunOptions) {
  const mode = coverageInvocationMode(args, options.root ?? bundleRoot, options.cwd ?? process.cwd());
  const isCoverageEntry = mode !== undefined;
  const requestedMaximum = options.timeoutMs === undefined ? Infinity : options.timeoutMs;
  const maximum = isCoverageEntry ? Math.min(requestedMaximum, 300_000) : requestedMaximum;

  const budget = isCoverageEntry
    ? options.budget
      ? options.budget.child(maximum, 0)
      : executionBudget(maximum, 0)
    : undefined;

  const environment = options.env ?? process.env;

  return {
    maximum,
    budget,
    reviewPolicy: mode === 'current' && !options.budget ? coverageReviewClockPolicy(maximum, environment) : undefined,
  };
}

function resolvePinnedLaunch(args: readonly string[], options: BunOptions) {
  // Coverage owns a single wall deadline beginning before package checks and
  // pinned-runtime resolution. Ordinary launches retain their existing order.
  const coverageProfile = coverageIterationBudget(args, options);
  const env = options.env ?? process.env;
  const embedded = standaloneRuntime(env);
  const root = options.root ?? embedded?.root ?? bundleRoot;

  if (embedded?.root !== root) checkManifest(root, readPin(root));
  const spawn = options.spawn ?? spawnSync;
  const cleanup = options.cleanup ?? defaultTimeoutCleanup;
  const maximum = coverageProfile.maximum;
  // Validate before resolution can launch a version probe. A caller budget
  // never converts malformed input into an unlimited command.
  const commandBudget = executionBudget(maximum, 0);
  const budget = coverageProfile.budget ?? options.budget ?? commandBudget;
  const resolution = { ...options, root, spawn, env, cleanup, budget };
  const executable = embedded ? resolveEmbeddedBun(embedded, resolution) : resolvePinnedBun(resolution);

  return { executable, embedded, env, root, spawn, cleanup, budget, coverageProfile };
}

function pinnedCommandStatus(result: TrackedCommandResult): number {
  if (result.error || result.signal || !Number.isInteger(result.status)) {
    succeeded(result, 'Pinned Bun command');
  }
  // The existing terminal boundary above rejects a non-integer status.

  if (!isNumberValue(result.status)) throw new Error('Pinned Bun returned no terminal status.');

  return result.status;
}

export function runPinnedBun(args: readonly string[], options: BunOptions = {}): number {
  const { executable, embedded, env, root, spawn, cleanup, budget, coverageProfile } = resolvePinnedLaunch(
    args,
    options,
  );

  const timeoutMs = budget.remaining(coverageProfile.maximum);

  const spawnOptions: BoundedSpawnOptions = {
    cwd: options.cwd ?? process.cwd(),
    env: { ...pinnedEnvironment(executable, env, root), VIDA_PIPELINE_DIAGNOSTICS: undefined },
  };

  if (embedded && options.inheritProcessGroup) spawnOptions.detached = false;

  spawnOptions.stdio = 'inherit';
  spawnOptions.windowsHide = true;
  spawnOptions.timeout = timeoutMs;
  spawnOptions.budget = budget;
  spawnOptions.diagnostics = options.diagnostics ?? false;
  spawnOptions.coverageReviewPolicy = coverageProfile.reviewPolicy;

  const result = boundedSpawnSync(
    spawn,
    executable,
    [
      ...(embedded ? ['--no-env-file', '--no-install', '--config=' + path.join(root, 'bunfig.toml')] : []),
      ...args,
      ...(coverageProfile.reviewPolicy ? ['--wrapper-review-clocks'] : []),
    ],
    spawnOptions,
    'Pinned Bun command',
    cleanup,
  );

  return pinnedCommandStatus(result);
}

export function main({
  args = process.argv.slice(2),
  exit = process,
}: {
  args?: readonly string[];
  exit?: Partial<Pick<NodeJS.Process, 'exitCode'>>;
} = {}): void {
  try {
    if (args.length === 1 && args[0] === '--sync-pin') {
      console.log(syncPin() ? 'Bun manifest mirrors synchronized.' : 'Bun manifest mirrors already current.');
    } else {
      exit.exitCode = runPinnedBun(args, {
        diagnostics: process.env.VIDA_PIPELINE_DIAGNOSTICS === 'true',
      });
    }
  } catch (error: unknown) {
    const message = errorProperty(error, 'message');
    console.error(isStringValue(message) ? message : String(error));
    const exitCode = errorProperty(error, 'exitCode');
    exit.exitCode = isNumberValue(exitCode) ? exitCode : 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main();
