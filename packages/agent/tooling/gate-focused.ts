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

/** Only an isolated Host run may use the staged Linux workers. */
export async function focusedSchedule(units: readonly GateUnit[], jobs: number, env: NodeJS.ProcessEnv = process.env) {
  const [unit] = units;

  if (units.length !== 1 || !unit || unit.files.length !== 1 || unit.files[0] !== hostSuite || unit.pattern)
    return units;
  const capacity = taskShardJobs('packages/agent/' + hostSuite, String(jobs), undefined, env);

  if (capacity === 1) return units;
  const { stagedSuitePlan } = await import('./task-proof.js');
  const root = path.resolve(import.meta.dirname, '..');
  const source = await Bun.file(path.join(root, hostSuite)).text();
  const plan = stagedSuitePlan(hostSuite, source, env, capacity);

  return plan.jobs === 1 ? units : taskUnits(root, hostSuite, plan.jobs);
}

if (import.meta.main)
  await runParallelGate((available) => focusedGateFiles(process.argv.slice(2), available), focusedSchedule);
