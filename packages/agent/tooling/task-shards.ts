import { skipCopiedBundleRecovery } from './gate-isolation.js';
import { readFileSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import path from 'node:path';
import {
  type GateUnit,
  gateReportCases,
  jobCount,
  parallelPlan,
  readShardPlan,
  recoverySuite,
  runUnit,
  shardCoverageFailures,
} from './gate-parallel.js';

const retargetSuite = 'tests/release-retarget-state.test.ts';
const rebindSuite = 'tests/runtime-config-rebind.test.ts';

const stagedSuites = [
  recoverySuite,
  retargetSuite,
  rebindSuite,
  'tests/stopped-source-capture.test.ts',
  'tests/automatic-work-correction.test.ts',
  'tests/bun/historical-corrective-rebind.test.ts',
  'tests/bun/persistent-session-handoff.test.ts',
  'tests/run-entrypoint-mutation.test.ts',
];

export function isolatedTaskSuite(absolute: string | undefined): string {
  const suite = stagedSuites.find((file) => path.resolve(file) === absolute);

  if (!suite) throw new Error('Expected isolated staged suite');

  return suite;
}

export function taskShardJobs(
  file: string,
  requested?: string,
  retainedPair?: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const recovery = file === 'packages/agent/' + recoverySuite;

  if (recovery && skipCopiedBundleRecovery(env)) return 1;

  if (retainedPair && file === 'packages/agent/' + retargetSuite) return 1;

  if (!stagedSuites.some((suite) => file === 'packages/agent/' + suite)) return 1;

  const limit = recovery || file === 'packages/agent/' + rebindSuite ? 4 : 3;

  return Math.min(limit, jobCount(freemem(), availableParallelism(), requested));
}

function rebindPatterns(jobs = 2) {
  if (jobs === 1) return ['^'];

  // Group measured title prefixes by cost. The complement also owns new cases.
  const groups =
    jobs === 2
      ? ['profile|public|a normal profile']
      : jobs === 3
        ? ['profile|a normal profile', 'public|closed|internal']
        : ['profile configure', 'public|a normal profile|terminal', 'closed|internal|released|known'];

  const prefixes = groups.map((group) => '(?:' + group + ') ');

  return [...prefixes.map((prefix) => '^' + prefix), '^(?!' + prefixes.join('|') + ')'];
}

export function taskUnits(root: string, file: string, jobs?: number): readonly GateUnit[] {
  const plan = readShardPlan(root);

  // Only staged proof runs this file alone. Full gates keep the ordered delivery canary.
  if (file === rebindSuite) {
    const patterns = rebindPatterns(jobs);

    return patterns.map((pattern, index) => ({
      files: [file],
      ordered: false,
      phase: 'pool',
      seconds: (plan.seconds[file] ?? 1) / patterns.length,
      pattern,
      shard: `${index + 1}/${patterns.length}`,
    }));
  }

  const units = parallelPlan([file], plan, jobs);
  const minimum = file === recoverySuite && jobs === 1 ? 1 : 2;

  if (
    !stagedSuites.includes(file) ||
    units.length < minimum ||
    units.some((unit) => !unit.pattern || unit.phase !== 'pool')
  )
    throw new Error('Expected pool shards for staged suite ' + file);

  return units;
}

export function taskShardReports(root: string, directory: string, file: string, jobs: number) {
  return taskUnits(root, file, jobs).map((_, index) => readFileSync(path.join(directory, index + '.xml'), 'utf8'));
}

export function validateTaskShards(file: string, reports: readonly string[]) {
  const unit = { files: [file], ordered: false };
  const cases = reports.map((xml) => gateReportCases(unit, xml));
  const failures = shardCoverageFailures(file, cases);

  if (failures.length) throw new Error(failures.join('\n'));

  // Coverage guarantees a common inventory with one pass per registration across all workers.
  const passed = cases[0]!.length;
  const totals = { passed, skipped: 0, failed: 0, error: 0 };

  return { totals, files: [{ file, counts: totals }] };
}

export async function runTaskQueue<T>(
  units: readonly T[],
  jobs: number,
  run: (unit: T, index: number) => Promise<void>,
) {
  const queue = [...units.entries()];

  const worker = async () => {
    try {
      for (let next = queue.shift(); next; next = queue.shift()) await run(next[1], next[0]);
    } catch (error) {
      queue.length = 0;
      throw error;
    }
  };

  const results = await Promise.allSettled(Array.from({ length: jobs }, worker));

  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

if (import.meta.main) {
  const [, , directory, requested] = process.argv;

  if (!directory) throw new Error('Expected staged shard report directory');

  const file = isolatedTaskSuite(process.env.VIDA_ISOLATED_TEST_FILE);
  const capacity = taskShardJobs('packages/agent/' + file, requested, process.env.VIDA_RETAINED_PAIR_FIXTURE);
  const units = taskUnits(process.cwd(), file, capacity);
  const jobs = Math.min(units.length, capacity);

  await runTaskQueue(units, jobs, async (unit, index) => {
    const report = path.join(directory, index + '.xml');
    const { code } = await runUnit(unit, report, directory, 5000);
    console.error(readFileSync(report + '.log', 'utf8'));

    if (code !== 0) throw new Error('Staged shard failed: ' + file + ' ' + unit.shard);
  });
}
