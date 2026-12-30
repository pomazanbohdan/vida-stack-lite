import { correctionSuite, skipCopiedBundleRecovery } from './gate-isolation.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, freemem, tmpdir } from 'node:os';
import path from 'node:path';
import {
  type GateUnit,
  gateReportCases,
  jobCount,
  mutationSuite,
  parallelPlan,
  readShardPlan,
  recoverySuite,
  retargetSuite,
  runUnit,
  shardCoverageFailures,
  shardPatterns,
} from './gate-parallel.js';

const rebindSuite = 'tests/runtime-config-rebind.test.ts';
export const hostSuite = 'tests/bun/host-state.test.ts';
const expiredReportSuite = 'tests/bun/host-state-expired-issued-source-report-recovery.test.ts';

const stagedPatterns = new Map([
  [rebindSuite, rebindPatterns],
  [hostSuite, hostPatterns],
  [expiredReportSuite, expiredReportPatterns],
]);

const stagedSuites = [
  recoverySuite,
  retargetSuite,
  ...stagedPatterns.keys(),
  'tests/stopped-source-capture.test.ts',
  correctionSuite,
  'tests/bun/historical-corrective-rebind.test.ts',
  'tests/bun/persistent-session-handoff.test.ts',
  mutationSuite,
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
  const host = file === 'packages/agent/' + hostSuite;
  const isolatedHost = host || file === 'packages/agent/' + expiredReportSuite;

  if (isolatedHost && process.platform !== 'linux') return 1;

  if ((recovery || isolatedHost) && skipCopiedBundleRecovery(env)) return 1;

  const retarget = file === 'packages/agent/' + retargetSuite;

  if (retainedPair && retarget) return 1;

  if (!stagedSuites.some((suite) => file === 'packages/agent/' + suite)) return 1;

  const limit =
    recovery || host || retarget || [rebindSuite, mutationSuite].some((suite) => file === 'packages/agent/' + suite)
      ? 4
      : 3;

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

function hostPatterns(jobs = 2) {
  if (jobs === 1) return ['^'];

  const history = (kind: string) =>
    'corrupted no-effect ' + kind + ' history cannot authorize a completed Source report';

  const final = [
    'Host final assurance binds issued pairs and exact delivery evidence without changing the Journal',
    history('duplicate-parent'),
  ];

  const correction = [
    'Host corrective authorization preserves all three CAS boundaries and only authorizes the failed closure',
    history('jump'),
  ];

  const rebind = 'native focused runtime rebind preserves correction history through CAS denial, rollback and restart';
  const ambiguous = history('ambiguous-parent');

  if (jobs === 2) return shardPatterns([[...final, ...correction]]);

  if (jobs === 3)
    return shardPatterns([
      [...final, rebind],
      [...correction, ambiguous],
    ]);

  return shardPatterns([
    final,
    correction,
    [
      rebind,
      ambiguous,
      'captured native research predecessors remain completed through historical review continuation',
    ],
  ]);
}

function expiredReportPatterns(jobs = 2) {
  if (jobs === 1) return ['^'];

  const prefix = 'expired issued Source report recovery ';

  const first = [
    prefix + 'denies missing report evidence, foreign conflicts, and live leases',
    'ordinary Mastra session report rejects a caller-supplied recovery marker',
  ];

  const second = [
    prefix + 'rejects a completed attempt without applied approval',
    prefix + 'requires the retained Host attempt outcome',
  ];

  return shardPatterns(jobs === 2 ? [[...first, second[0]!]] : [first, second]);
}

export function taskUnits(root: string, file: string, jobs?: number): readonly GateUnit[] {
  const plan = readShardPlan(root);
  const select = stagedPatterns.get(file);

  // Full gates keep the ordered delivery canary and Host isolation.
  if (select) {
    const patterns = select(jobs);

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
  const minimum = (file === recoverySuite || file === mutationSuite) && jobs === 1 ? 1 : 2;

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

async function runTaskUnits(root: string, file: string, directory: string, capacity: number, targeted = false) {
  const units = taskUnits(root, file, capacity);
  const jobs = Math.min(units.length, capacity);

  await runTaskQueue(units, jobs, async (unit, index) => {
    const report = path.join(directory, index + '.xml');
    const { code } = await runUnit(unit, report, directory, 5000);

    if (targeted) process.stdout.write(readFileSync(report + '.out.log'));
    console.error(readFileSync(report + '.log', 'utf8'));

    if (code !== 0) throw new Error((targeted ? 'Targeted' : 'Staged') + ' shard failed: ' + file + ' ' + unit.shard);
  });
}

export async function runTargetedCorrection(root: string) {
  const jobs = taskShardJobs('packages/agent/' + correctionSuite, process.env.VIDA_TEST_JOBS);

  if (jobs === 1) return false;
  const directory = mkdtempSync(path.join(tmpdir(), 'vida-correction-'));

  try {
    await runTaskUnits(root, correctionSuite, directory, jobs, true);
    const reports = taskShardReports(root, directory, correctionSuite, jobs);
    const { totals } = validateTaskShards(correctionSuite, reports);
    console.log(`test:targeted: ${totals.passed} passed across ${reports.length} shards on ${jobs} workers`);
  } catch (error) {
    console.error('Correction reports retained in ' + directory);
    throw error;
  }

  rmSync(directory, { recursive: true, force: true });

  return true;
}

if (import.meta.main) {
  const [, , directory, requested] = process.argv;

  if (!directory) throw new Error('Expected staged shard report directory');

  const file = isolatedTaskSuite(process.env.VIDA_ISOLATED_TEST_FILE);
  const capacity = taskShardJobs('packages/agent/' + file, requested, process.env.VIDA_RETAINED_PAIR_FIXTURE);
  await runTaskUnits(process.cwd(), file, directory, capacity);
}
