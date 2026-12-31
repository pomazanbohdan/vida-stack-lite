// Runner of the full `test` script. It discovers every test file under
// packages/agent/tests and the repository's tests/agent, so a new file runs
// without being listed anywhere. The only way out is an `excluded` entry with its
// reason in tooling/gate-shards.json. It keeps the ordered canary pair of
// gate-isolation.ts and runs every file exactly once, one `bun test` process per
// file, so no file shares module or native state with another. The gate scripts in
// package.json remain named subsets that run alone.
//
// tooling/gate-shards.json also owns the scheduling data: estimated durations,
// name shards and concurrency limits. Deadline-sensitive files run alone
// or in a separate two-worker phase qualified on Windows, before the pool.
// Every shard but the last selects listed case names;
// the last selects the complement, so a new or renamed case still runs.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { interferenceCanaryPair, isolationPlan, phaseTestFiles, prepareGateInputs } from './gate-isolation.js';
import { STORAGE_ADMISSION_GATE_FILE } from '../src/config/project-paths.js';
import { readQualityInputs, repositoryTestContextFiles } from './bun-coverage-evidence.js';
import { cleanupOwnedWorkspace, ownedTempWorkspace } from './owned-staging.js';
import { observeJUnitCases } from './mutation-evidence.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(packageRoot, '..', '..');

// Test directories relative to the package root.
const testDirectories = ['tests', '../../tests/agent'] as const;

// The names `bun test` itself collects.
const testFileName = /[._](?:test|spec)\.[cm]?[jt]sx?$/u;

// Cases without an explicit deadline; the serial phase scripts keep 5000.
const perTestTimeoutMs = 30_000;

// The suite is bound by durable writes, not cores: more jobs mostly stretch every case.
const maximumJobs = 8;

export const parallelGatePhases = [
  'test:pinned',
  'test:repair:pinned',
  'test:host-state:pinned',
  'test:run-entrypoint:pinned',
] as const;

const shardPlanSchema = z.strictObject({
  seconds: z.record(z.string(), z.number()),
  shards: z.record(z.string(), z.array(z.array(z.string()))),
  exclusive: z.array(z.string()),
  windowsPaired: z.array(z.string()),
  excluded: z.record(z.string(), z.string().min(1)),
});

export type ShardPlan = z.infer<typeof shardPlanSchema>;

const manifestSchema = z.object({ scripts: z.record(z.string(), z.string()) });

export type GateUnit = {
  files: readonly string[];
  /** Test-name pattern of one shard; absent when the unit runs whole files. */
  pattern?: string;
  shard?: string;
  ordered: boolean;
  phase: 'exclusive' | 'windowsPaired' | 'hostShards' | 'pool';
  seconds: number;
};

function escapePattern(name: string): string {
  return name.replaceAll(/[$()*+.?[\\\]^{|}]/gu, '\\$&');
}

/** Patterns for N listed name groups plus the complement shard. */
export function shardPatterns(groups: readonly (readonly string[])[]): readonly string[] {
  const names = groups.flat();

  if (groups.length === 0 || groups.some((group) => group.length === 0))
    throw new Error('gate-parallel: a shard must list at least one test name');

  if (new Set(names).size !== names.length) throw new Error('gate-parallel: a test name is listed in two shards');

  const alternation = (group: readonly string[]): string => `(?:${group.map(escapePattern).join('|')})`;

  return [...groups.map((group) => `^${alternation(group)}$`), `^(?!${alternation(names)}$)`];
}

export const captureSuite = 'tests/stopped-source-capture.test.ts';
const mutationSuite = 'tests/run-entrypoint-mutation.test.ts';
export const recoverySuite = 'tests/run-entrypoint-recovery.test.ts';
export const retargetSuite = 'tests/release-retarget-state.test.ts';

export const workerSuites: readonly string[] = [
  recoverySuite,
  mutationSuite,
  'tests/bun/persistent-session-handoff.test.ts',
];

// Keep the two controller groups separate. Fold six measured groups evenly
// on smaller hosts so each worker pays the suite hooks once.
function capturePatterns(patterns: readonly string[], jobs: number) {
  if (jobs > 3 || patterns.length !== 6) return patterns;

  return Array.from({ length: jobs }, (_, index) =>
    patterns.filter((_, position) => position % jobs === index).join('|'),
  );
}

function suitePatterns(file: string, shards: string[][], jobs: number) {
  const patterns = shardPatterns(shards);

  if (file === captureSuite) return capturePatterns(patterns, jobs);

  if (workerSuites.includes(file)) return workerPatterns(patterns, jobs);

  // With two workers keep both packet joins and PLAN together (79s vs 80s for the complement).
  if (file === 'tests/bun/historical-corrective-rebind.test.ts' && jobs < 3 && shards.length === 2)
    return shardPatterns([[...shards[0]!, shards[1]![0]!]]);

  if (file !== retargetSuite || jobs !== 3 || shards.length !== 3) return patterns;

  // The third group is ordered by cost. Its first case, next four and remainder
  // each take about eight seconds. Leave the remainder to the complement.
  const [first, second, third] = shards;

  return shardPatterns([
    [...first!, ...third!.slice(0, 1)],
    [...second!, ...third!.slice(1, 5)],
  ]);
}

function workerPatterns(patterns: readonly string[], jobs: number) {
  if (jobs >= patterns.length) return patterns;

  if (jobs === 1) return [patterns.join('|')];

  // Pair the first group with the complement. With three workers start the combined group first.
  if (jobs === 2) return [[patterns[0], patterns.at(-1)].join('|'), patterns.slice(1, -1).join('|')];

  return [patterns.slice(jobs - 1).join('|'), ...patterns.slice(0, jobs - 1)];
}

/** Every listed file exactly once: whole, ordered pair, or a complete shard set. */
export function parallelPlan(files: readonly string[], plan: ShardPlan, jobs = maximumJobs): readonly GateUnit[] {
  const units: GateUnit[] = [];
  const seconds = (file: string): number => plan.seconds[file] ?? 1;

  for (const file of plan.windowsPaired) {
    if (!plan.exclusive.includes(file) || plan.shards[file] || interferenceCanaryPair.includes(file))
      throw new Error(`gate-parallel: conflicting Windows pairing for ${file}`);
  }

  for (const group of isolationPlan(files)) {
    if (group.kind === 'canary-pair') {
      units.push({
        files: group.files,
        ordered: true,
        phase: 'pool',
        seconds: group.files.reduce((total, file) => total + seconds(file), 0),
      });
      continue;
    }

    for (const file of group.files) {
      const shards = plan.shards[file];

      const phase = plan.windowsPaired.includes(file)
        ? 'windowsPaired'
        : plan.exclusive.includes(file)
          ? 'exclusive'
          : 'pool';

      if (!shards) {
        units.push({ files: [file], ordered: false, phase, seconds: seconds(file) });
        continue;
      }

      const patterns = suitePatterns(file, shards, jobs);

      for (const [index, pattern] of patterns.entries())
        units.push({
          files: [file],
          pattern,
          shard: `${index + 1}/${patterns.length}`,
          ordered: false,
          phase,
          seconds: seconds(file) / patterns.length,
        });
    }
  }

  return units.sort((left, right) => right.seconds - left.seconds);
}

export type CaseOutcome = { id: string; executed: boolean };

export function gateReportCases(unit: Pick<GateUnit, 'files' | 'ordered'>, xml: string): readonly CaseOutcome[] {
  const expected = unit.files.map((file) => {
    const absolute = path.resolve(packageRoot, file);

    if (unit.ordered) return absolute.replaceAll('\\', '/');

    return file.startsWith('../../') ? path.relative(repositoryRoot, absolute).replaceAll('\\', '/') : file;
  });

  const owners = new Set<string>();
  const cases: CaseOutcome[] = [];

  const totals = observeJUnitCases(
    xml,
    expected,
    (entry, classname, line) => {
      owners.add(entry.test_file.replace(/^\.\//u, ''));
      cases.push({ id: JSON.stringify([classname, entry.name, line]), executed: entry.outcome !== 'skipped' });
    },
    true,
  );

  if (totals.failures || totals.errors) throw new Error('JUnit reported failed or errored cases');

  for (const file of expected) if (!owners.has(file)) throw new Error('No test cases registered for ' + file);

  if (unit.ordered && [...owners].some((file, index) => file !== expected[index]))
    throw new Error('JUnit reported the canary pair in the wrong order');

  return cases;
}

/** Name shards require identical inventories and exactly one execution per registration. */
export function shardCoverageFailures(file: string, reports: readonly (readonly CaseOutcome[])[]): string[] {
  const inventory = (cases: readonly CaseOutcome[]): string =>
    cases
      .map((entry) => entry.id)
      .sort()
      .join('\n');

  const executed = new Set<string>();
  const listed = new Map<string, number>();
  const failures: string[] = [];
  const [first] = reports;

  if (!first || first.length === 0) return [`${file}: shards reported no cases`];

  if (reports.some((report) => inventory(report) !== inventory(first)))
    failures.push(`${file}: shards reported different case inventories`);

  for (const entry of first) listed.set(entry.id, (listed.get(entry.id) ?? 0) + 1);

  for (const report of reports) {
    const runs = new Map<string, number>();

    for (const entry of report) if (entry.executed) runs.set(entry.id, (runs.get(entry.id) ?? 0) + 1);

    for (const [id, count] of runs) {
      if (executed.has(id)) failures.push(`${file}: case executed in more than one shard: ${id}`);
      else if (count !== listed.get(id)) failures.push(`${file}: incomplete registration group: ${id}`);

      executed.add(id);
    }
  }

  for (const id of listed.keys())
    if (!executed.has(id)) failures.push(`${file}: case missing from shard execution: ${id}`);

  return failures;
}

/** One job per free GiB past a 4 GiB reserve, at most a third of the logical cores. */
export function jobCount(freeBytes: number, cores: number, requested?: string): number {
  if (requested !== undefined) {
    const jobs = Number(requested);

    if (!Number.isInteger(jobs) || jobs < 1)
      throw new Error('gate-parallel: VIDA_TEST_JOBS must be a positive integer');

    return jobs;
  }

  const free = Math.floor(freeBytes / 1024 ** 3) - 4;

  return Math.max(1, Math.min(free, Math.floor(cores / 3), maximumJobs));
}

export function readShardPlan(root = packageRoot): ShardPlan {
  return shardPlanSchema.parse(JSON.parse(readFileSync(path.join(root, 'tooling/gate-shards.json'), 'utf8')));
}

/** Every test file on disk, relative to the package root. */
export function discoverTestFiles(): readonly string[] {
  return testDirectories
    .flatMap((directory) =>
      readdirSync(path.join(packageRoot, directory), { recursive: true, encoding: 'utf8' })
        .map((entry) => `${directory}/${entry.replaceAll('\\', '/')}`)
        .filter((file) => testFileName.test(file) && !file.includes('/node_modules/')),
    )
    .sort();
}

/** Discovered files minus the exclusions; stale exclusions and script entries fail. */
export function gateFiles(
  manifestText: string,
  discovered: readonly string[],
  excluded: ShardPlan['excluded'],
): readonly string[] {
  const { scripts } = manifestSchema.parse(JSON.parse(manifestText));
  const present = new Set(discovered);

  const listed = parallelGatePhases.flatMap((phase) => {
    const script = scripts[phase];

    if (script === undefined) throw new Error(`gate-parallel: missing gate script ${phase}`);

    return phaseTestFiles(script);
  });

  const stale = [...listed, ...Object.keys(excluded)].filter((file) => !present.has(file));

  if (stale.length > 0) throw new Error(`gate-parallel: listed test files do not exist: ${stale.join(', ')}`);

  const contradictory = listed.filter((file) => Object.hasOwn(excluded, file));

  if (contradictory.length > 0)
    throw new Error(`gate-parallel: excluded files are still listed by a gate script: ${contradictory.join(', ')}`);

  return discovered.filter((file) => !Object.hasOwn(excluded, file));
}

// These suites only need the captured consumer files. A shared root also shares the config CAS lock.
const testingDocConsumers = new Set(['tests/admitted-packet-stages.test.ts', 'tests/observed-testing.test.ts']);

const isolatedConsumers = new Set([
  ...testingDocConsumers,
  'tests/admitted-development-packet.test.ts',
  'tests/admitted-synthesis-projection.test.ts',
  'tests/fuzz-config.test.ts',
  'tests/property.test.ts',
  'tests/zombies.test.ts',
  'tests/fuzz-authorization.test.ts',
  'tests/cedar-validation.test.ts',
  'tests/smoke.test.ts',
  'tests/source-preflight.test.ts',
  'tests/source-preflight-producer.test.ts',
  'tests/bun/persistent-session-handoff.test.ts',
]);

function supportsConsumerFixture(root: string): boolean {
  const project = readdirSync(root, { withFileTypes: true }).find((entry) => entry.name.toLowerCase() === '.vida');

  if (!project) return true;

  if (!project.isDirectory() || project.name !== '.vida') return false;
  const entries = readdirSync(path.join(root, project.name), { withFileTypes: true });

  return entries.length === 1 && entries[0]!.name === STORAGE_ADMISSION_GATE_FILE && entries[0]!.isFile();
}

export async function withGateTestContext<T>(
  files: readonly string[],
  root: string,
  env: NodeJS.ProcessEnv,
  run: (child: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  if (files.length !== 1 || !isolatedConsumers.has(files[0]!)) return run(env);

  if (env.AGENT_RUNTIME_TEST_CONTEXT_ROOT !== undefined || env.AGENT_RUNTIME_TEST_REPOSITORY_ROOT !== undefined)
    return run(env);

  // Never hide a project activation or unfinished upgrade behind the fixture.
  if (!supportsConsumerFixture(root)) return run(env);

  const contextFiles = testingDocConsumers.has(files[0]!)
    ? [...repositoryTestContextFiles, 'packages/agent/TESTING.md']
    : repositoryTestContextFiles;

  const inputs = await readQualityInputs(root, contextFiles, 'snapshot');
  const workspace = ownedTempWorkspace('vida-gate-context-');

  try {
    for (const [file, bytes] of inputs) {
      const target = path.join(workspace.dir, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
    }

    return await run({ ...env, AGENT_RUNTIME_TEST_CONTEXT_ROOT: workspace.dir });
  } finally {
    cleanupOwnedWorkspace(workspace);
  }
}

export async function runUnit(
  unit: GateUnit,
  report: string,
  logs: string,
  timeout = perTestTimeoutMs,
): Promise<{ code: number; elapsed: number }> {
  // Without a bunfig.toml bun keeps argument order; see gate-isolation.ts.
  const outside = unit.files.every((file) => file.startsWith('../../'));
  const cwd = unit.ordered ? logs : outside ? repositoryRoot : packageRoot;

  const targets = unit.files.map((file) => (unit.ordered || outside ? path.resolve(packageRoot, file) : `./${file}`));
  const start = performance.now();

  const code = await withGateTestContext(unit.files, repositoryRoot, process.env, async (env) => {
    const proc = Bun.spawn(
      [
        process.execPath,
        'test',
        '--timeout',
        String(timeout),
        ...(unit.pattern ? ['--test-name-pattern', unit.pattern] : []),
        '--reporter=junit',
        `--reporter-outfile=${report}`,
        ...targets,
      ],
      { cwd, env, stdout: Bun.file(`${report}.out.log`), stderr: Bun.file(`${report}.log`), stdin: 'ignore' },
    );

    return proc.exited;
  });

  return { code, elapsed: (performance.now() - start) / 1000 };
}

export function gateWaves(units: readonly GateUnit[], platform: NodeJS.Platform, jobs: number) {
  const exclusive: number[] = [];
  const paired: number[] = [];
  const hostShards: number[] = [];
  const pooled: number[] = [];

  for (const [index, unit] of units.entries()) {
    if (unit.phase === 'pool') pooled.push(index);
    else if (unit.phase === 'hostShards') hostShards.push(index);
    else if (unit.phase === 'windowsPaired' && platform === 'win32' && jobs >= 2) paired.push(index);
    else exclusive.push(index);
  }

  return [
    { queue: exclusive, workers: 1 },
    { queue: paired, workers: 2 },
    { queue: hostShards, workers: Math.min(jobs, hostShards.length) },
    { queue: pooled, workers: jobs },
  ].filter(({ queue }) => queue.length > 0);
}

export async function runParallelGate(
  select?: (available: readonly string[]) => readonly string[],
  schedule?: (units: readonly GateUnit[], jobs: number) => Promise<readonly GateUnit[]>,
): Promise<void> {
  const plan = readShardPlan();
  const manifest = readFileSync(path.join(packageRoot, 'package.json'), 'utf8');
  const available = gateFiles(manifest, discoverTestFiles(), plan.excluded);

  if (interferenceCanaryPair.some((file) => !available.includes(file)))
    throw new Error('gate-parallel: the interference canary pair is not scheduled');

  const unknown = [...plan.exclusive, ...Object.keys(plan.shards)].filter((file) => !available.includes(file));

  if (unknown.length > 0)
    throw new Error(`gate-parallel: gate-shards.json names unscheduled files: ${unknown.join(', ')}`);

  const files = select ? select(available) : available;
  const jobs = jobCount(freemem(), availableParallelism(), process.env.VIDA_TEST_JOBS);
  const planned = parallelPlan(files, plan, jobs);
  const units = schedule ? await schedule(planned, jobs) : planned;
  await prepareGateInputs(files);
  const waves = gateWaves(units, process.platform, jobs);

  const logs = select
    ? mkdtempSync(path.join(tmpdir(), 'vida-focused-'))
    : path.join(packageRoot, '.tmp', 'gate-parallel');

  if (!select) {
    rmSync(logs, { recursive: true, force: true });
    mkdirSync(logs, { recursive: true });
  }

  if (select) console.log('gate-parallel: focused selection only');
  console.log(
    `gate-parallel: ${files.length} files, ${units.length} processes, ${waves.map(({ queue, workers }) => `${queue.length} on ${workers} worker(s)`).join(', then ')}`,
  );

  const started = performance.now();
  const shardReports = new Map<string, (readonly CaseOutcome[])[]>();
  const failures: string[] = [];
  let executed = 0;

  const worker = async (queue: number[]): Promise<void> => {
    for (let index = queue.shift(); index !== undefined; index = queue.shift()) {
      const unit = units[index];

      if (!unit) return;

      const report = path.join(logs, `${index}.xml`);
      const { code, elapsed } = await runUnit(unit, report, logs);
      const label = `${unit.files.join(' + ')}${unit.shard ? ` [shard ${unit.shard}]` : ''}`;
      console.log(`gate-parallel: exit=${code} ${elapsed.toFixed(1)}s ${label}`);

      if (code !== 0) {
        failures.push(`${label} (exit ${code})`);
        console.error(readFileSync(`${report}.log`, 'utf8'));
        continue;
      }

      try {
        const cases = gateReportCases(unit, await Bun.file(report).text());
        const [file] = unit.files;
        executed += cases.filter((entry) => entry.executed).length;

        if (unit.pattern && file) shardReports.set(file, [...(shardReports.get(file) ?? []), cases]);
      } catch (error) {
        failures.push(label + ': ' + String(error));
      }
    }
  };

  for (const { queue, workers } of waves) await Promise.all(Array.from({ length: workers }, () => worker(queue)));

  for (const [file, reports] of shardReports) failures.push(...shardCoverageFailures(file, reports));

  if (select && !executed) failures.push('No selected cases executed');

  const wall = ((performance.now() - started) / 1000).toFixed(1);

  for (const failure of failures) console.error(`gate-parallel: FAILED ${failure}`);

  console.log(`gate-parallel: ${failures.length > 0 ? 'FAILED' : 'passed'} in ${wall}s; logs in ${logs}`);

  if (select) console.log(`gate-parallel: ${executed} focused cases executed`);

  if (failures.length > 0) process.exitCode = 1;
}

if (import.meta.main) await runParallelGate();
