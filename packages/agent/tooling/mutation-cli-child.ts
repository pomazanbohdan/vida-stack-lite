import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNumberValue, isObjectValue } from '../src/contracts/predicate-primitives.js';

export type CliInvocation = {
  executable: string;
  argv: readonly string[];
  options: SpawnSyncOptionsWithStringEncoding;
};

export type CliAssertion = (result: SpawnSyncReturns<string>) => void;

export function assertCliSubprocess({ executable, argv, options }: CliInvocation, check: CliAssertion): void {
  check(spawnSync(executable, argv, options));
}

const preload = fileURLToPath(new URL('./mutation-cli-child-preload.ts', import.meta.url));
const maximumBytes = 4096;

function readActivation(fd: number, token: string, mutantId: string, result: SpawnSyncReturns<string>): number {
  const size = fstatSync(fd).size;

  if (size <= 0 || size > maximumBytes) throw new Error('Mutation CLI activation frame has an invalid size.');
  const bytes = Buffer.alloc(size);

  if (readSync(fd, bytes, 0, size, 0) !== size) throw new Error('Mutation CLI activation frame is incomplete.');
  const frame: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

  if (
    frame === null ||
    !isObjectValue(frame) ||
    Object.keys(frame).sort().join(',') !== 'exit_code,hit_count,mutant_id,parent_pid,pid,token' ||
    !('token' in frame) ||
    frame.token !== token ||
    !('mutant_id' in frame) ||
    frame.mutant_id !== mutantId ||
    !('parent_pid' in frame) ||
    frame.parent_pid !== process.pid ||
    !('pid' in frame) ||
    frame.pid !== result.pid ||
    !('exit_code' in frame) ||
    frame.exit_code !== result.status ||
    !('hit_count' in frame) ||
    !isNumberValue(frame.hit_count) ||
    !Number.isSafeInteger(frame.hit_count) ||
    frame.hit_count < 0
  )
    throw new Error('Mutation CLI activation frame differs from its launch.');

  return frame.hit_count;
}

export function observeMutationCliSubprocess(
  { executable, argv, options }: CliInvocation,
  directory: string,
  mutantId: string,
) {
  const env = options.env ?? process.env;

  if (
    executable !== process.execPath ||
    argv[0] !== '--no-env-file' ||
    argv[1] !== '--no-install' ||
    options.stdio !== undefined ||
    options.shell ||
    env.__STRYKER_ACTIVE_MUTANT__ !== mutantId
  )
    throw new Error('Mutation CLI activation requires an exact direct Bun launch.');
  const token = randomUUID();
  const fd = openSync(path.join(directory, 'cli-' + token + '.json'), 'wx+', 0o600);

  try {
    const result = spawnSync(executable, ['--no-env-file', '--no-install', '--preload=' + preload, ...argv.slice(2)], {
      ...options,
      stdio: ['pipe', 'pipe', 'pipe', fd],
      env: { ...env, AGENT_MUTATION_CLI_TOKEN: token },
    });

    if (result.error || result.signal !== null || result.status === null) return { result, hitCount: 0 };

    return { result, hitCount: readActivation(fd, token, mutantId, result) };
  } finally {
    closeSync(fd);
  }
}
