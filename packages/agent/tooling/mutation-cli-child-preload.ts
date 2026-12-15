import { writeSync } from 'node:fs';
import { isObjectValue } from '../src/contracts/predicate-primitives.js';

const token = process.env.AGENT_MUTATION_CLI_TOKEN;
const mutantId = process.env.__STRYKER_ACTIVE_MUTANT__;

delete process.env.AGENT_MUTATION_CLI_TOKEN;

if (!token || !mutantId) throw new Error('Mutation CLI activation channel is missing.');

function isStrykerGlobal(value: unknown): value is { __stryker__?: { hitCount?: number } } {
  return isObjectValue(value) && value !== null;
}

const globalValue: unknown = globalThis;

if (!isStrykerGlobal(globalValue)) throw new Error('Mutation CLI namespace is unavailable.');

const namespace = (globalValue.__stryker__ ??= {});

Object.defineProperty(namespace, 'activeMutant', { value: mutantId });

namespace.hitCount = 0;

process.once('exit', (code) => {
  writeSync(
    3,
    JSON.stringify({
      token,
      mutant_id: mutantId,
      parent_pid: process.ppid,
      pid: process.pid,
      exit_code: code,
      hit_count: namespace.hitCount,
    }),
  );
});
