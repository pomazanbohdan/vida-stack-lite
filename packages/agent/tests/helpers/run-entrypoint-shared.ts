import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { advanceCutoff, run } from '../../bin/run.ts';
import { isFunctionValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import type { HostStateStore, WorkIdentity, WorkState } from '../../src/host-state.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundedSpawnSync, commandOutcomeUnknown, executionBudget, pinnedEnvironment } from '../../bin/bun.ts';
import { bunCpuProfileArgs } from './public-cli-fixture-runner.ts';
import { isTerminalUtf8SpawnResult, type TerminalUtf8SpawnResult } from './run-entrypoint-test-support.ts';

export function requireTypedFunction<T>(value: unknown, label: string): asserts value is T {
  if (!isFunctionValue(value)) throw Error(label);
}

export type UnknownCallable = (this: unknown, ...args: unknown[]) => void;

export function isUnknownCallable(value: unknown): value is UnknownCallable {
  return isFunctionValue(value);
}

export function proxyForwardedValue(target: unknown, key: PropertyKey, receiver: unknown): unknown {
  let current: object | null = (isObjectValue(target) && target !== null) || isFunctionValue(target) ? target : null;

  while (current !== null) {
    const descriptor: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) {
        const value: unknown = descriptor.value;

        return value;
      }

      const getter: unknown = descriptor.get;

      return isUnknownCallable(getter) ? getter.call(receiver) : undefined;
    }

    const prototype: unknown = Object.getPrototypeOf(current);

    current = prototype !== null && (isObjectValue(prototype) || isFunctionValue(prototype)) ? prototype : null;
  }

  return undefined;
}

export async function runSuccessfully(args: readonly string[]): Promise<Awaited<ReturnType<typeof run>>> {
  let result: Awaited<ReturnType<typeof run>> | undefined;
  await assert.doesNotReject(async () => {
    result = await run([...args]);
  });
  assert.notEqual(result, undefined, 'run target resolved without a result');

  if (result === undefined) throw Error('run target resolved without a result');

  return result;
}

export function requireFixtureWorkState(store: HostStateStore, identity: WorkIdentity): WorkState {
  const state = store.readHostStateSnapshot(identity).work;

  if (!state) throw Error('fixture work state is missing');

  return state;
}

export interface QuerySpyHandle {
  mockRestore(): void;
}

export const repositoryRoot = mkdtempSync(path.join(tmpdir(), 'vida-run-uninitialized-'));

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const launcher = path.join(packageRoot, 'bin', 'run.ts');

export const common = [
  '--project-root',
  repositoryRoot,
  '--repository',
  'fixture-repository',
  '--project',
  'fixture-project',
  '--work-path',
  'agent-runtime-new',
  '--work-id',
  'work-17',
  '--attempt',
  '2',
  '--scope-digest',
  'a'.repeat(64),
  '--team',
  'default-development',
  '--kind',
  'research',
  '--intent',
  'information_research',
];

export type ActiveSelectorState = Parameters<typeof advanceCutoff>[0];

export type PublicRunChildOptions = {
  readonly budget?: ReturnType<typeof executionBudget>;
  readonly childTimeout?: number;
  readonly bundleRoot?: string;
  readonly onUnknown?: (result?: ReturnType<typeof boundedSpawnSync>) => void;
  readonly coverageRole?: 'run-admission-prepared' | 'run-issue-wave';
};

function isSpawnSyncObserver(value: unknown): value is typeof spawnSync & {
  armPrepared?: () => void;
  armIssue?: () => void;
  preparedProcessGroupState?: () => 'gone' | 'present' | 'unknown' | undefined;
  preparedNativeResult?: () => ReturnType<typeof boundedSpawnSync> | undefined;
} {
  return isFunctionValue(value);
}

let sharedRunOutcomeUnknown = false;

export function closeUninitializedRunFixture(): void {
  if (sharedRunOutcomeUnknown) {
    console.error(
      JSON.stringify({
        operation: 'uninitialized-run-fixture',
        root: repositoryRoot,
        cleanup: 'retained',
        reason: 'child-outcome-unknown',
      }),
    );

    return;
  }

  rmSync(repositoryRoot, { recursive: true, force: true });
}

export function invoke(
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
  entrypoint = launcher,
  options: PublicRunChildOptions = {},
): TerminalUtf8SpawnResult {
  const budget = options.budget ?? executionBudget(5_000, 250);

  const spawnSyncValue: unknown = spawnSync;

  if (!isSpawnSyncObserver(spawnSyncValue)) throw new Error('spawnSync observer is unavailable');
  const observer = spawnSyncValue;

  const arm = options.coverageRole === 'run-issue-wave' ? observer.armIssue : observer.armPrepared;
  const observingPrepared = options.coverageRole !== undefined && isFunctionValue(arm);

  const nativeSpawn = observingPrepared
    ? (...call: Parameters<typeof spawnSync>) => {
        if (!isFunctionValue(arm)) throw new Error('Prepared CLI coverage observer is unavailable.');
        arm();

        return spawnSync(...call);
      }
    : spawnSync;

  let result: ReturnType<typeof boundedSpawnSync>;
  let observationFailure: { error: unknown } | undefined;

  try {
    result = boundedSpawnSync(
      nativeSpawn,
      process.execPath,
      [
        ...bunCpuProfileArgs(
          packageRoot,
          env.VIDA_PUBLIC_CLI_CPU_PROFILE_DIR ?? process.env.VIDA_PUBLIC_CLI_CPU_PROFILE_DIR,
        ),
        entrypoint,
        ...args,
      ],
      {
        cwd: packageRoot,
        env: pinnedEnvironment(process.execPath, { ...process.env, ...env }, options.bundleRoot ?? packageRoot),
        encoding: 'utf8',
        windowsHide: true,
        timeout: options.childTimeout ?? 5_000,
        budget,
      },
      `public run ${path.basename(entrypoint)}`,
    );
  } catch (error) {
    const nativeResult = observingPrepared ? observer.preparedNativeResult?.() : undefined;

    if (nativeResult === undefined) {
      if (observingPrepared) {
        try {
          options.onUnknown?.(undefined);
        } catch (retentionError) {
          throw new AggregateError([error, retentionError], 'Prepared observation and fixture retention failed.', {
            cause: retentionError,
          });
        }
      }

      throw error;
    }

    result = nativeResult;
    observationFailure = { error };
  }

  const processGroupState = observingPrepared ? observer.preparedProcessGroupState?.() : undefined;

  if (
    observationFailure !== undefined ||
    (observingPrepared && processGroupState !== 'gone') ||
    commandOutcomeUnknown(result) ||
    !isTerminalUtf8SpawnResult(result)
  ) {
    if (args.some((argument, index) => argument === '--project-root' && args[index + 1] === repositoryRoot))
      sharedRunOutcomeUnknown = true;

    const tail = (value: unknown): string => {
      if (isStringValue(value)) return value.slice(-2048);

      if (value instanceof Uint8Array)
        return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8').slice(-2048);

      return '';
    };

    const failure: Error & { evidenceRoot?: string } =
      observationFailure?.error instanceof Error
        ? observationFailure.error
        : new Error(
            `Public run child outcome is unknown (status=${result.status ?? 'null'} signal=${result.signal ?? 'none'} ` +
              `error=${result.error?.code ?? 'none'}).\nstdout tail:\n${tail(result.stdout)}\nstderr tail:\n${tail(result.stderr)}`,
            { cause: observationFailure === undefined ? result.error : observationFailure.error },
          );

    const diagnosticFailures: unknown[] = [];

    try {
      options.onUnknown?.(result);
    } catch (error) {
      diagnosticFailures.push(error);
    }

    try {
      const evidence = mkdtempSync(path.join(tmpdir(), 'vida-run-unknown-child-'));
      failure.evidenceRoot = evidence;
      failure.message += `\nUNKNOWN child evidence directory: ${evidence}`;
      writeFileSync(
        path.join(evidence, 'launch.json'),
        JSON.stringify({
          executable: process.execPath,
          args: [entrypoint, ...args],
          cwd: packageRoot,
          requested_timeout_ms: options.childTimeout ?? 5_000,
          encoding: 'utf8',
        }),
        { flag: 'wx' },
      );
      writeFileSync(path.join(evidence, 'stdout.log'), result.stdout ?? '', { flag: 'wx' });
      writeFileSync(path.join(evidence, 'stderr.log'), result.stderr ?? '', { flag: 'wx' });

      const terminalEvidence = {
        pid: result.pid ?? null,
        status: result.status,
        signal: result.signal ?? null,
        error: result.error
          ? { name: result.error.name, message: result.error.message, code: result.error.code ?? null }
          : null,
        timeout_ms: result.timeoutMs ?? null,
        timed_out: result.timedOut ?? false,
        cleanup_attempted: result.cleanupAttempted ?? false,
        cleanup_outcome: result.cleanupOutcome ?? null,
        cleanup_status: result.cleanupStatus ?? null,
        cleanup_error_code: result.cleanupErrorCode ?? null,
        unknown: true,
        command_outcome_unknown: commandOutcomeUnknown(result),
      };

      if (observingPrepared) Object.assign(terminalEvidence, { process_group_state: processGroupState ?? 'unknown' });

      Object.assign(terminalEvidence, {
        stdout_available: result.stdout !== undefined && result.stdout !== null,
        stderr_available: result.stderr !== undefined && result.stderr !== null,
        stdout_encoding: isStringValue(result.stdout) ? 'utf8' : Buffer.isBuffer(result.stdout) ? 'buffer' : null,
        stderr_encoding: isStringValue(result.stderr) ? 'utf8' : Buffer.isBuffer(result.stderr) ? 'buffer' : null,
        capture_encoding: Buffer.isBuffer(result.stdout) || Buffer.isBuffer(result.stderr) ? 'buffer' : 'utf8',
        capture_complete: false,
      });

      writeFileSync(path.join(evidence, 'terminal.json'), JSON.stringify(terminalEvidence), { flag: 'wx' });
    } catch (error) {
      diagnosticFailures.push(error);
    }

    if (diagnosticFailures.length)
      throw new AggregateError([failure, ...diagnosticFailures], failure.message, { cause: failure });
    throw failure;
  }

  return result;
}

writeFileSync(
  path.join(repositoryRoot, 'agent-runtime.config.v1.yaml'),
  readFileSync(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
    .replaceAll('{{REPOSITORY}}', 'fixture-repository')
    .replaceAll('{{REPOSITORY_PREFIX}}', 'FIXTUREREPOSITORY')
    .replaceAll('{{PRODUCT_PREFIX}}', 'FIXTUREPROJECT')
    .replaceAll('{{PROJECT}}', 'fixture-project')
    .replaceAll('{{BUNDLE}}', 'vida-agent'),
);

writeFileSync(path.join(repositoryRoot, 'AGENTS.md'), '# Uninitialized fixture\n');

writeFileSync(path.join(repositoryRoot, 'AGENT.sidecar.md'), '# Uninitialized fixture\n');
