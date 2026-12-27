import { readFileSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import path from 'node:path';
import {
  gateReportCases,
  jobCount,
  parallelPlan,
  readShardPlan,
  runUnit,
  shardCoverageFailures,
} from './gate-parallel.js';
import { validateReleaseSourceJUnit } from './windows-push-profile.js';

const retargetSuite = 'tests/release-retarget-state.test.ts';

const stagedSuites = [
  retargetSuite,
  'tests/stopped-source-capture.test.ts',
  'tests/automatic-work-correction.test.ts',
  'tests/bun/historical-corrective-rebind.test.ts',
  'tests/bun/persistent-session-handoff.test.ts',
];

export function isolatedTaskSuite(absolute: string | undefined): string {
  const suite = stagedSuites.find((file) => path.resolve(file) === absolute);

  if (!suite) throw new Error('Expected isolated staged suite');

  return suite;
}

export function taskShardJobs(file: string, requested?: string, retainedPair?: string): number {
  if (retainedPair && file === 'packages/agent/' + retargetSuite) return 1;

  if (!stagedSuites.some((suite) => file === 'packages/agent/' + suite)) return 1;

  return Math.min(3, jobCount(freemem(), availableParallelism(), requested));
}

function taskUnits(root: string, file: string) {
  const units = parallelPlan([file], readShardPlan(root));

  if (!stagedSuites.includes(file) || units.length < 2 || units.some((unit) => !unit.pattern || unit.phase !== 'pool'))
    throw new Error('Expected pool shards for staged suite ' + file);

  return units;
}

export function taskShardReports(root: string, directory: string, file: string) {
  return taskUnits(root, file).map((_, index) => readFileSync(path.join(directory, index + '.xml'), 'utf8'));
}

export function validateTaskShards(file: string, reports: readonly string[]) {
  const unit = { files: [file], ordered: false };
  const cases = reports.map((xml) => gateReportCases(unit, xml));
  const failures = shardCoverageFailures(file, cases);

  if (failures.length) throw new Error(failures.join('\n'));

  const passed = reports.reduce((count, xml) => count + validateReleaseSourceJUnit(xml, unit.files).totals.passed, 0);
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
  const units = taskUnits(process.cwd(), file);

  const jobs = Math.min(
    units.length,
    taskShardJobs('packages/agent/' + file, requested, process.env.VIDA_RETAINED_PAIR_FIXTURE),
  );

  await runTaskQueue(units, jobs, async (unit, index) => {
    const report = path.join(directory, index + '.xml');
    const { code } = await runUnit(unit, report, directory, 5000);
    console.error(readFileSync(report + '.log', 'utf8'));

    if (code !== 0) throw new Error('Staged shard failed: ' + file + ' ' + unit.shard);
  });
}
