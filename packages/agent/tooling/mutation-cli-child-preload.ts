import { writeSync } from 'node:fs';

const token = process.env.AGENT_MUTATION_CLI_TOKEN;
const mutantId = process.env.__STRYKER_ACTIVE_MUTANT__;

delete process.env.AGENT_MUTATION_CLI_TOKEN;

if (!token || !mutantId) throw new Error('Mutation CLI activation channel is missing.');

const globals = globalThis as typeof globalThis & { __stryker__?: { hitCount?: number } };
const namespace = (globals.__stryker__ ??= {});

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
