import { selectedGateFiles } from './gate-isolation.js';
import { runParallelGate, type GateUnit } from './gate-parallel.js';
import { hostSuite, taskShardJobs, taskUnits } from './task-shards.js';
import path from 'node:path';

export function focusedGateFiles(args: readonly string[], available: readonly string[]): readonly string[] {
  const files = selectedGateFiles(args);

  if (!files || files.length !== args.length || files.some((file) => !available.includes(file)))
    throw new Error('test:parallel requires exact scheduled test files without filters or flags.');

  return files;
}

/** Host shards may share workers with each other, but never with other suites. */
export async function focusedSchedule(units: readonly GateUnit[], jobs: number, env: NodeJS.ProcessEnv = process.env) {
  const host = units.filter((unit) => unit.files.includes(hostSuite));
  const [unit] = host;

  if (host.length !== 1 || !unit || unit.files.length !== 1 || unit.pattern || unit.ordered) return units;
  const capacity = taskShardJobs('packages/agent/' + hostSuite, String(jobs), undefined, env);

  if (capacity === 1) return units;
  const { stagedSuitePlan } = await import('./task-proof.js');
  const root = path.resolve(import.meta.dirname, '..');
  const source = await Bun.file(path.join(root, hostSuite)).text();
  const plan = stagedSuitePlan(hostSuite, source, env, capacity);

  if (plan.jobs === 1) return units;
  const shards = taskUnits(root, hostSuite, plan.jobs);

  if (units.length === 1) return shards;
  const isolated = shards.map((shard) => ({ ...shard, phase: 'hostShards' as const }));

  return units.flatMap((item) => (item === unit ? isolated : [item]));
}

if (import.meta.main)
  await runParallelGate((available) => focusedGateFiles(process.argv.slice(2), available), focusedSchedule);
