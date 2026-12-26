import assert from 'node:assert/strict';
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { advanceCutoff, main, run } from '../../bin/run.ts';
import { isFunctionValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import type { HostStateStore, WorkIdentity, WorkState } from '../../src/host-state.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundedSpawnSync, commandOutcomeUnknown, executionBudget, pinnedEnvironment } from '../../bin/bun.ts';
import { bunCpuProfileArgs } from './public-cli-fixture-runner.ts';
import {
  isTerminalUtf8SpawnResult,
  parseJsonUnknown,
  parseTestRunPayload,
  requireRecord,
  type TerminalUtf8SpawnResult,
  type TestRunPayload,
} from './run-entrypoint-test-support.ts';
import { expect } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { deriveWorkspaceId, loadRuntimeConfig, runtimeConfigDigest } from '../../src/index.ts';
import {
  readRuntimeInitializationReceipt,
  type RuntimeInitializationReceipt,
} from '../../src/config/initialization-record.js';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.js';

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

      return descriptor.get?.call(receiver);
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

export let repositoryRoot = '';

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const launcher = path.join(packageRoot, 'bin', 'run.ts');

export const runArguments = (root: string): string[] => [
  '--project-root',
  root,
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

export async function blockedRun(args: string[]) {
  const logged: string[] = [];
  const errors: string[] = [];
  const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
  await main({
    isMain: true,
    args,
    io: { log: (value: string) => logged.push(value), error: (value: string) => errors.push(value) },
    exit,
  });
  expect(logged).toEqual([]);
  expect(exit.exitCode).toBe(1);
  expect(errors).toHaveLength(1);
  const result = requireRecord(JSON.parse(errors[0]!), 'blocked CLI result');
  expect(result).toMatchObject({ schema: 'VidaAgentRunResult/v1', status: 'blocked' });

  return result;
}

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

  if (!repositoryRoot) return;

  rmSync(repositoryRoot, { recursive: true, force: true });
}

export function matchesRunError<Message extends string>(message: Message) {
  return (error: unknown): error is Error & { message: Message } => error instanceof Error && error.message === message;
}

export function setupFixture(): string {
  closeUninitializedRunFixture();
  sharedRunOutcomeUnknown = false;

  repositoryRoot = mkdtempSync(path.join(tmpdir(), 'vida-run-uninitialized-'));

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

  return repositoryRoot;
}

export function teardownFixture(): void {
  closeUninitializedRunFixture();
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

export const record = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export const createFixture = (
  root: string,
  bundleName = 'agent-runtime-new',
  multiProject = false,
  configureConfigText: (configText: string) => string = (configText) => configText,
) => {
  const fixtureBundle = path.join(root, bundleName);

  if (bundleName === 'vida-agent') {
    mkdirSync(fixtureBundle);

    for (const entry of [
      'src',
      'dist',
      'bin',
      'tooling',
      'schemas',
      'instructions',
      'templates',
      'package.json',
      'TESTING.md',
      'bun.lock',
      '.bun-version',
    ])
      cpSync(path.join(packageRoot, entry), path.join(fixtureBundle, entry), {
        recursive: true,
        dereference: false,
        filter: (source) => path.resolve(source) !== path.join(packageRoot, 'dist', 'standalone'),
      });
    symlinkSync(
      path.join(packageRoot, 'node_modules'),
      path.join(fixtureBundle, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } else {
    mkdirSync(path.join(fixtureBundle, 'schemas'), { recursive: true });
    cpSync(path.join(packageRoot, 'templates'), path.join(fixtureBundle, 'templates'), { recursive: true });
    cpSync(
      path.join(packageRoot, 'schemas', 'runtime-initialization.v1.schema.json'),
      path.join(fixtureBundle, 'schemas', 'runtime-initialization.v1.schema.json'),
    );
    cpSync(path.join(packageRoot, 'TESTING.md'), path.join(fixtureBundle, 'TESTING.md'));
  }

  writeFileSync(path.join(root, 'AGENTS.md'), '# Mutation fixture\n');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), '# Mutation fixture\n');
  const documentationPolicy = path.join(root, 'docs', 'agent-instructions', 'documentation-policy.v1.json');
  mkdirSync(path.dirname(documentationPolicy), { recursive: true });
  cpSync(path.resolve(packageRoot, '../../docs/agent-instructions/documentation-policy.v1.json'), documentationPolicy);

  let configText = readFileSync(path.join(packageRoot, 'templates', 'agent-runtime.config.template.v1.yaml'), 'utf8')
    .replaceAll('{{REPOSITORY}}', 'mutation-repository')
    .replaceAll('{{REPOSITORY_PREFIX}}', 'MUTATIONREPOSITORY')
    .replaceAll('{{PRODUCT_PREFIX}}', 'MUTATIONPROJECT')
    .replaceAll('{{PROJECT}}', 'mutation-project')
    .replaceAll('{{BUNDLE}}', bundleName);

  if (multiProject) {
    configText = configText.replaceAll('\r\n', '\n');
    const projectBlock = configText.match(/(?<=\nprojects:\n)[\s\S]*?(?=\nagents:)/)?.[0];

    if (!projectBlock) throw new Error('Mutation fixture project template is missing.');
    mkdirSync(path.join(root, 'mutation-project-root', bundleName), { recursive: true });
    mkdirSync(path.join(root, 'alpha-project-root'));
    configText = configText.replace(
      projectBlock,
      projectBlock.replace('    project_root: .', '    project_root: mutation-project-root') +
        '\n' +
        projectBlock
          .replaceAll('mutation-project', 'alpha-project')
          .replace('MUTATIONPROJECT', 'ALPHAPROJECT')
          .replace('    project_root: .', '    project_root: alpha-project-root'),
    );
    configText = configText.replace(
      '\nruntime:',
      '\n    - id: local-alpha-project\n      provider: local\n      project_id: "alpha-project"\n      tenant_id: local\n      namespace: "alpha-project"\nruntime:',
    );
  }

  configText = configureConfigText(configText);
  writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), configText);
  const config = loadRuntimeConfig(root);
  const schema = readFileSync(path.join(fixtureBundle, 'schemas', 'runtime-initialization.v1.schema.json'));
  const initializationPath = path.join(root, '.agent', 'runtime-initialization.v1.json');

  const initialization: RuntimeInitializationReceipt = {
    schema: 'RuntimeInitialization/v1',
    version: 1,
    provenance: 'generated',
    repository_id: config.repository.repository_id,
    project_ids: config.projects.map((project) => project.project_id).sort(),
    integrations_digest: canonicalJsonDigest(config.integrations),
    workspace_id: deriveWorkspaceId(config.repository.repository_id, root),
    workspace_binding_status: 'pending',
    bundle: config.runtime.bundle,
    config_digest: runtimeConfigDigest(config),
    schema_sha256: createHash('sha256').update(schema).digest('hex'),
    templates: fixtureInitializationTemplates(root, fixtureBundle),
    created_at: new Date().toISOString(),
  };

  mkdirSync(path.dirname(initializationPath), { recursive: true });
  writeFileSync(initializationPath, record(initialization));
  expect(readRuntimeInitializationReceipt(requireSafeRepositoryAccess(root)).receipt).toEqual(initialization);

  const args = [
    '--project-root',
    root,
    '--repository',
    'mutation-repository',
    '--project',
    'mutation-project',
    '--work-path',
    multiProject ? `mutation-project-root/${bundleName}` : bundleName,
    '--work-id',
    `mutation-run-${randomUUID()}`,
    '--attempt',
    '1',
    '--scope-digest',
    'a'.repeat(64),
    '--team',
    'default-development',
    '--kind',
    'research',
    '--intent',
    'information_research',
    '--workflow',
    'information_research_light',
  ];

  return { args, initialization, initializationPath, fixtureBundle, config };
};

const invokeMutationRecord = (
  args: readonly string[],
  expectedStatus = 0,
  entrypoint = launcher,
  options: PublicRunChildOptions = {},
): Record<string, unknown> => {
  const result = invoke(args, {}, entrypoint, options);
  expect(Number.isInteger(result.status)).toBe(true);
  expect(result.signal).toBeNull();
  expect(result.error).toBeUndefined();

  if (result.status !== expectedStatus) {
    throw new Error(
      `Public CLI exited with ${result.status}; expected ${expectedStatus}. stderr: ${result.stderr.trim()} stdout: ${result.stdout.trim()}`,
    );
  }

  const output = expectedStatus === 0 ? result.stdout : result.stderr;

  if (!isStringValue(output)) throw Error('mutation run output is not UTF-8 text');
  const payload = requireRecord(parseJsonUnknown(output.trim()), 'mutation run result');

  if (expectedStatus !== 0) {
    expect(payload).toMatchObject({ schema: 'VidaAgentRunResult/v1', status: 'blocked' });

    if (!isStringValue(payload.message)) throw Error('blocked CLI message is missing');
    expect(payload.message.length).toBeGreaterThan(0);
  }

  return payload;
};

export const ownedMutationFixture = (root: string, caseTimeout: number, bundleRoot = packageRoot) => {
  const entrypoint = path.join(bundleRoot, 'bin', 'run.ts');
  const budget = executionBudget(caseTimeout, 250);
  let unknown = false;

  const invokeOwnedRecord = (args: readonly string[], status: number): Record<string, unknown> => {
    if (unknown) throw new Error(`Refusing to reuse retained run fixture: ${root}`);

    return invokeMutationRecord(args, status, entrypoint, {
      bundleRoot,
      budget,
      childTimeout: caseTimeout,
      onUnknown: () => (unknown = true),
    });
  };

  return {
    invoke(
      args: readonly string[],
      status = 0,
      coverageRole?: 'run-admission-prepared' | 'run-issue-wave',
    ): TestRunPayload {
      if (coverageRole) {
        if (status !== 0) throw new Error('Prepared CLI coverage requires its existing successful caller.');

        if (unknown) throw new Error(`Refusing to reuse retained run fixture: ${root}`);

        const payload = invokeMutationRecord(args, status, entrypoint, {
          bundleRoot,
          budget,
          childTimeout: caseTimeout,
          onUnknown: () => (unknown = true),
          coverageRole,
        });

        return parseTestRunPayload(payload);
      }

      return parseTestRunPayload(invokeOwnedRecord(args, status));
    },
    invokeInspection(args: readonly string[]): Record<string, unknown> {
      return invokeOwnedRecord(args, 0);
    },
    hasUnknown: () => unknown,
  };
};

export const snapshotAuthorityFixture = (root: string, includeMetadata = false) => {
  const entries: {
    path: string;
    kind: 'directory' | 'file';
    bytes?: string;
    metadata?: { device: bigint; inode: bigint; mode: bigint; size: bigint; modified: bigint; changed: bigint };
  }[] = [];

  const visit = (relative: string) => {
    for (const name of readdirSync(path.join(root, relative)).sort()) {
      const child = relative ? `${relative}/${name}` : name;
      const file = path.join(root, ...child.split('/'));
      const info = lstatSync(file, { bigint: true });

      if (info.isSymbolicLink()) throw new Error('authority fixture contains a symbolic link');

      const metadata = includeMetadata
        ? {
            device: info.dev,
            inode: info.ino,
            mode: info.mode,
            size: info.size,
            modified: info.mtimeNs,
            changed: info.ctimeNs,
          }
        : undefined;

      if (info.isDirectory()) {
        const directoryEntry: (typeof entries)[number] = { path: child, kind: 'directory' };

        if (metadata) Object.assign(directoryEntry, { metadata });

        entries.push(directoryEntry);
        visit(child);
      } else if (info.isFile()) {
        const fileEntry: (typeof entries)[number] = {
          path: child,
          kind: 'file',
          bytes: readFileSync(file).toString('base64'),
        };

        if (metadata) Object.assign(fileEntry, { metadata });

        entries.push(fileEntry);
      } else throw new Error('authority fixture contains an unsupported entry');
    }
  };

  visit('');

  return entries;
};
