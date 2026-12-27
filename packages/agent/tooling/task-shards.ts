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

const capture = 'tests/stopped-source-capture.test.ts';

export function taskShardJobs(file: string, requested?: string): number {
  return file === 'packages/agent/' + capture ? jobCount(freemem(), availableParallelism(), requested) : 1;
}

function captureUnits(root: string) {
  const units = parallelPlan([capture], readShardPlan(root));

  if (units.length < 2 || units.some((unit) => !unit.pattern || unit.phase !== 'pool'))
    throw new Error('Expected pool shards for stopped Source capture');

  return units;
}

export function captureShardReports(root: string, directory: string) {
  return captureUnits(root).map((_, index) => readFileSync(path.join(directory, index + '.xml'), 'utf8'));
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

if (import.meta.main) {
  const [, , directory, requested] = process.argv;

  if (!directory || process.env.VIDA_ISOLATED_TEST_FILE !== path.resolve(capture))
    throw new Error('Expected isolated staged capture');

  const units = captureUnits(process.cwd());
  const jobs = Math.min(units.length, jobCount(freemem(), availableParallelism(), requested));
  const queue = [...units.entries()];

  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, unit] = next;
      const report = path.join(directory, index + '.xml');
      const { code } = await runUnit(unit, report, directory, 5000);
      console.error(readFileSync(report + '.log', 'utf8'));

      if (code !== 0) throw new Error('Staged capture shard failed: ' + unit.shard);
    }
  };

  const results = await Promise.allSettled(Array.from({ length: jobs }, worker));

  for (const result of results) if (result.status === 'rejected') throw result.reason;
}
