import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  interferenceCanaryPair,
  selectedGateFiles,
  targetedIsolationPlan,
  targetedCorrection,
} from '../tooling/gate-isolation.js';
import { focusedGateFiles } from '../tooling/gate-focused.js';
import { checkFocusedHostSchedule } from './helpers/focused-host-schedule.js';
import { requireReusedCases, stagedSuitePlan } from '../tooling/task-proof.js';
import {
  isolatedTaskSuite,
  runTaskQueue,
  taskShardJobs,
  taskUnits,
  validateTaskShards,
} from '../tooling/task-shards.js';
import { selectedTestsRequireSdkArtifacts } from '../tooling/bun-coverage-evidence.ts';
import {
  discoverTestFiles,
  gateFiles,
  gateReportCases,
  gateWaves,
  parallelPlan,
  readShardPlan,
  shardCoverageFailures,
  shardPatterns,
} from '../tooling/gate-parallel.js';

const manifest = readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8');

const discovered = discoverTestFiles();

const shardPlan = readShardPlan();
const { excluded } = shardPlan;

const handoff = 'tests/bun/persistent-session-handoff.test.ts';
const historical = 'tests/bun/historical-corrective-rebind.test.ts';

test('recovery shares one package per worker and covers each route and future cases once', () => {
  const recovery = 'tests/run-entrypoint-recovery.test.ts';

  const routes = ['information_research_light', 'implementation_new', 'implementation_change', 'bug_fix', 'future'].map(
    (route) => 'vida-agent run entrypoint copied bundle recovers interrupted ' + route + ' research preparation by CAS',
  );

  for (const file of [recovery, 'tests/run-entrypoint-mutation.test.ts', handoff, historical]) {
    const names = file === recovery ? routes : [...shardPlan.shards[file]!.flat(), 'future case'];

    for (const jobs of [1, 2, 3, 4, 8]) {
      const units = parallelPlan([file], shardPlan, jobs);
      expect(units).toHaveLength(file === historical ? Math.max(2, Math.min(jobs, 3)) : Math.min(jobs, 4));
      const patterns = units.map((unit) => new RegExp(unit.pattern!));

      for (const name of names) expect(patterns.filter((pattern) => pattern.test(name))).toHaveLength(1);

      if (file === recovery && jobs === 2)
        expect(patterns.map((re) => routes.slice(0, 4).filter((name) => re.test(name)).length)).toEqual([2, 2]);

      expect(taskUnits(path.resolve(import.meta.dirname, '..'), file, jobs)).toEqual(units);
    }
  }
});

test('focused parallel runs select every recovery shard and refuse broad or excluded input', () => {
  const file = 'tests/run-entrypoint-recovery.test.ts';
  const available = gateFiles(manifest, discovered, excluded);
  const selected = focusedGateFiles(['./' + file], available);
  const units = parallelPlan(selected, readShardPlan());

  expect(selected).toEqual([file]);
  expect(units).toHaveLength(4);
  expect(units.every((unit) => unit.files.length === 1 && unit.files[0] === file && unit.pattern)).toBe(true);
  expect(() => focusedGateFiles([file], [])).toThrow('exact scheduled');

  for (const args of [[], ['tests'], [file, '-t', 'one'], ['--timeout', '5000', file]])
    expect(() => focusedGateFiles(args, available)).toThrow('exact scheduled');

  expect(() => parallelPlan(focusedGateFiles([file, file], available), readShardPlan())).toThrow('duplicate');
  expect(() => parallelPlan(focusedGateFiles([interferenceCanaryPair[0]!], available), readShardPlan())).toThrow(
    'whole',
  );
});

test('focused gates resolve SDK consumers before launch and keep broad selections conservative', () => {
  const sdk = 'tests/scoped-source-snapshot.test.ts';
  const pure = 'tests/gate-parallel.test.ts';
  const exact = selectedGateFiles(['--timeout', '5000', './' + pure, '-t', 'one case']);

  expect(exact).toEqual([pure]);
  expect(selectedTestsRequireSdkArtifacts(exact ?? [])).toBe(false);

  const installer = 'tests/linux-release-install.test.ts';
  const reporter = '--reporter=junit';
  const output = '--reporter-outfile=/tmp/test results.xml';
  const focused = selectedGateFiles(Object.freeze([installer, reporter, output]));
  expect(focused).toEqual([installer]);
  expect(selectedTestsRequireSdkArtifacts(focused ?? [])).toBe(false);
  expect(targetedIsolationPlan([...interferenceCanaryPair, reporter, output])).toBeUndefined();
  expect(selectedTestsRequireSdkArtifacts(['tests/runtime-package-access-reuse.test.ts'])).toBe(true);
  expect(selectedTestsRequireSdkArtifacts(['tests/bun/host-state-correction-repair-normalize.test.ts'])).toBe(true);

  const continuation = discovered.filter((file) => file.startsWith('tests/initial-source-continuation-'));
  expect(continuation).toContain('tests/initial-source-continuation-recovery-none.test.ts');

  for (const file of continuation) expect(selectedTestsRequireSdkArtifacts([file]), file).toBe(true);

  for (const name of [
    'audit-core-regressions',
    'coordination-writer-entrypoint',
    'run-entrypoint-fast-checks',
    'run-entrypoint-recovery',
  ]) {
    const copiedBundle = selectedGateFiles([`./tests/${name}.test.ts`]);
    expect(selectedTestsRequireSdkArtifacts(copiedBundle ?? [])).toBe(true);
  }

  for (const file of ['./' + sdk, sdk.replaceAll('/', '\\'), path.resolve(import.meta.dirname, '..', sdk)]) {
    const mixed = selectedGateFiles([pure, file]);

    expect(mixed).toEqual([pure, sdk]);
    expect(selectedGateFiles(['--reporter-outfile=C:\\logs\\run.xml', pure, reporter, file])).toEqual([pure, sdk]);
    expect(selectedTestsRequireSdkArtifacts(mixed ?? [])).toBe(true);
  }

  for (const selection of [
    [],
    ['./tests'],
    ['scoped-source'],
    [pure, 'tests/bun/'],
    ['./tests/*.test.ts'],
    [sdk, '--', '--help'],
    [pure, reporter],
    [pure, output],
    [pure, reporter, '--reporter-outfile='],
    [pure, reporter, output, '--reporter-outfile=other.xml'],
    [pure, reporter, reporter, output],
    [pure, '--reporter=unknown', output],
    [pure, reporter, '--reporter-outfile', sdk],
    [pure, reporter, output, './tests/*.test.ts'],
    [pure, reporter, output, '--unknown'],
  ])
    expect(selectedGateFiles(selection)).toBeUndefined();
});

test('every test file on disk is scheduled unless it is excluded with a reason', () => {
  const files = gateFiles(manifest, discovered, excluded);

  expect(discovered).toContain('tests/gate-parallel.test.ts');
  expect(discovered.some((file) => file.startsWith('../../tests/agent/'))).toBe(true);
  expect([...files, ...Object.keys(excluded)].sort()).toEqual([...discovered]);
  expect(gateFiles(manifest, [...discovered, 'tests/brand-new.test.ts'], excluded)).toContain(
    'tests/brand-new.test.ts',
  );
  expect(() => gateFiles(manifest, discovered, { 'tests/removed.test.ts': 'gone' })).toThrow('do not exist');
});

test('the full run schedules every listed gate file once and keeps the canary pair ordered', () => {
  const files = gateFiles(manifest, discovered, excluded);
  const long = 'tests/stopped-source-capture.test.ts';

  const units = parallelPlan(files, {
    seconds: {},
    shards: { [long]: [['a case']] },
    exclusive: [long],
    windowsPaired: [],
    excluded: {},
  });

  const scheduled = units.flatMap((unit) => (unit.shard?.startsWith('2/') ? [] : unit.files));

  expect([...scheduled].sort()).toEqual([...files].sort());
  expect(units.filter((unit) => unit.ordered).map((unit) => unit.files)).toEqual([interferenceCanaryPair]);
  expect(units.filter((unit) => unit.phase === 'exclusive').map((unit) => unit.shard)).toEqual(['1/2', '2/2']);
});

test('deadline-sensitive files share only a separate two-worker Windows wave', () => {
  const files = ['tests/a.test.ts', 'tests/b.test.ts', 'tests/c.test.ts', 'tests/d.test.ts'];

  const plan = {
    seconds: {},
    shards: {},
    exclusive: files.slice(0, 3),
    windowsPaired: ['tests/a.test.ts', 'tests/c.test.ts'],
    excluded: {},
  };

  const units = parallelPlan(files, plan);

  for (const jobs of [2, 6])
    expect(gateWaves(units, 'win32', jobs)).toEqual([
      { queue: [1], workers: 1 },
      { queue: [0, 2], workers: 2 },
      { queue: [3], workers: jobs },
    ]);

  for (const [platform, jobs] of [
    ['win32', 1],
    ['linux', 6],
  ] as const)
    expect(gateWaves(units, platform, jobs)).toEqual([
      { queue: [0, 1, 2], workers: 1 },
      { queue: [3], workers: jobs },
    ]);

  expect(() => parallelPlan(files, { ...plan, exclusive: [] })).toThrow(/conflicting/);

  const actual = readShardPlan();
  const serial = parallelPlan(actual.exclusive, { ...actual, windowsPaired: [] });
  expect(serial.every((unit) => unit.phase === 'exclusive')).toBe(true);
});

test('each scheduled file needs JUnit registrations even when Bun exits successfully', () => {
  const file = 'tests/fixture.test.ts';
  const unit = { files: [file], ordered: false };
  const empty = '<testsuite file="tests/fixture.test.ts" tests="0" assertions="0" failures="0" skipped="0"/>';

  expect(() => gateReportCases(unit, empty)).toThrow(/No test cases registered/);

  const skipped = [
    '<testsuite file="tests/fixture.test.ts" tests="1" assertions="0" failures="0" skipped="1">',
    '<testcase name="platform" file="tests/fixture.test.ts" assertions="0"><skipped/></testcase>',
    '</testsuite>',
  ].join('');

  expect(gateReportCases(unit, skipped)).toMatchObject([{ executed: false }]);
  expect(gateReportCases(unit, skipped.replaceAll(file, './' + file))).toEqual(gateReportCases(unit, skipped));

  const pair = { ordered: true, files: interferenceCanaryPair };

  const suites = pair.files.map((name) => {
    const absolute = path.resolve(import.meta.dirname, '..', name);

    return [
      '<testsuite file="' + absolute + '" tests="1" assertions="1" failures="0" skipped="0">',
      '<testcase name="check" file="' + absolute + '" assertions="1"/>',
      '</testsuite>',
    ].join('');
  });

  const report = (rows: string[]) =>
    `<testsuites tests="${rows.length}" assertions="${rows.length}" failures="0" skipped="0">${rows.join('')}</testsuites>`;

  expect(gateReportCases(pair, report(suites))).toHaveLength(2);
  expect(() => gateReportCases(pair, report(suites.slice(1)))).toThrow();
  expect(() => gateReportCases(pair, report(suites.toReversed()))).toThrow(/wrong order/);
});

test('name shards select each case exactly once, including a case nobody listed', () => {
  const patterns = shardPatterns([['slow (a)'], ['slow b']]).map((pattern) => new RegExp(pattern, 'u'));

  for (const name of ['slow (a)', 'slow b', 'new case', 'slow b extended'])
    expect(patterns.filter((pattern) => pattern.test(name))).toHaveLength(1);

  const file = 'tests/release-retarget-state.test.ts';
  const plan = readShardPlan();
  const units = parallelPlan([file], plan, 3);
  expect(units).toHaveLength(3);
  expect(taskUnits(path.resolve(import.meta.dirname, '..'), file, 3)).toEqual(units);
  const selected = units.map((unit) => new RegExp(unit.pattern!));

  for (const name of [...plan.shards[file]!.flat(), 'new case'])
    expect(selected.filter((pattern) => pattern.test(name))).toHaveLength(1);
});

test('failed staged worker stops dispatch and waits for active peers', async () => {
  const events: string[] = [];

  const run = runTaskQueue(['failure', 'ready', 'peer', 'queued'], 3, async (name) => {
    events.push(name);

    if (name === 'failure') throw new Error('shard failed');

    if (name === 'ready') return;

    await Bun.sleep(1);
    events.push('finished');
  });

  await expect(run).rejects.toThrow('shard failed');
  expect(events).toEqual(['failure', 'ready', 'peer', 'finished']);
});

test('only a complete Linux staged Host run splits expensive histories and retains new cases', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const file = 'tests/bun/host-state.test.ts';
  const expired = 'tests/bun/host-state-expired-issued-source-report-recovery.test.ts';
  await checkFocusedHostSchedule(root, file, expired);

  for (const [selected, limit] of [
    [file, 4],
    [expired, 1],
  ] as const) {
    const suite = 'packages/agent/' + selected;
    const full = parallelPlan([selected], readShardPlan(root));

    expect(full).toHaveLength(1);
    expect(full[0]!.pattern).toBeUndefined();
    expect(taskShardJobs(suite, '8', undefined, {})).toBe(process.platform === 'linux' ? limit : 1);
    expect(taskShardJobs(suite, '1')).toBe(1);
    expect(taskShardJobs(suite, '4', undefined, { AGENT_RUNTIME_MUTATION_PART: 'bun' })).toBe(1);
    expect(taskShardJobs(suite, '4', undefined, { AGENT_RUNTIME_V8_COVERAGE: '1' })).toBe(1);
  }

  for (const jobs of [2, 3]) {
    const source = readFileSync(path.join(root, expired), 'utf8');
    const units = parallelPlan([expired], readShardPlan(root), jobs);
    const capacity = taskShardJobs('packages/agent/' + expired, String(jobs), undefined, {});
    expect(stagedSuitePlan(expired, source, {}, capacity).jobs).toBe(1);
    expect(units).toHaveLength(1);
    expect(units[0]?.files).toEqual([expired]);
    expect(capacity).toBe(1);
  }

  const source = readFileSync(path.join(root, file), 'utf8');
  const guard = "process.platform === 'win32'";
  expect(stagedSuitePlan(file, source, {}, 4).jobs).toBe(process.platform === 'linux' ? 4 : 1);

  for (const other of ['runtimeFlag()', "process.platform !== 'win32'", "process.platform === 'linux'"])
    expect(stagedSuitePlan(file, source.replace(guard, other), {}, 4).jobs).toBe(1);
  expect(stagedSuitePlan('tests/other.test.ts', source, {}, 4).jobs).toBe(1);

  for (const jobs of [2, 3, 4]) {
    const patterns = taskUnits(root, file, jobs).map((unit) => new RegExp(unit.pattern!));
    const owners = (title: string) => patterns.flatMap((pattern, i) => (pattern.test(title) ? [i] : []));

    expect(patterns).toHaveLength(jobs);
    expect(owners('new Host case')).toEqual([jobs - 1]);

    for (const kind of ['jump', 'ambiguous-parent', 'duplicate-parent'])
      expect(
        owners('corrupted no-effect ' + kind + ' history cannot authorize a completed Source report'),
      ).toHaveLength(1);
  }
});

test('staged rebind splits profile cases from the complement without splitting the delivery canary', () => {
  const file = 'tests/runtime-config-rebind.test.ts';
  const suite = 'packages/agent/' + file;
  const root = path.resolve(import.meta.dirname, '..');
  expect(taskUnits(root, file)).toEqual(taskUnits(root, file, 2));

  for (const requested of [1, 2, 3, 4, 8]) {
    const jobs = taskShardJobs(suite, String(requested));
    expect(jobs).toBe(Math.min(requested, 4));
    const patterns = taskUnits(root, file, jobs).map((unit) => new RegExp(unit.pattern!));
    expect(patterns).toHaveLength(jobs);
    const selected = (title: string) => patterns.flatMap((pattern, i) => (pattern.test(title) ? [i] : []));

    expect(selected('profile configure rebind')).toEqual([0]);
    expect(selected('public review')).toEqual([jobs > 2 ? 1 : 0]);
    expect(selected('closed Source')).toEqual([jobs === 3 ? 1 : Math.min(2, jobs - 1)]);

    for (const title of [
      'a normal profile rebind',
      'profile planning',
      'terminal proof',
      'released UNKNOWN',
      'internal recovery',
      'known terminal',
    ])
      expect(selected(title)).toHaveLength(1);

    for (const title of ['new case', 'profiled', 'publicity', 'profile configured']) {
      const group = title === 'profile configured' && jobs < 4 ? 0 : jobs - 1;
      expect(selected(title)).toEqual([group]);
    }
  }

  expect(parallelPlan(interferenceCanaryPair, readShardPlan())).toMatchObject([
    { files: interferenceCanaryPair, ordered: true },
  ]);
});

test('targeted correction shares shards only for one whole file outside evidence collection', () => {
  const file = './tests/automatic-work-correction.test.ts';
  expect(targetedCorrection([file], {})).toBe(true);

  for (const extra of [
    ['-t', 'test'],
    ['--reporter=junit', '--reporter-outfile=out.xml'],
    ['tests/gate-parallel.test.ts'],
    ['--randomize'],
  ])
    expect(targetedCorrection([file, ...extra], {})).toBe(false);

  for (const key of [
    'VIDA_ISOLATED_TEST_FILE',
    'VIDA_RETAINED_PAIR_FIXTURE',
    'AGENT_RUNTIME_MUTATION_PART',
    'AGENT_RUNTIME_V8_COVERAGE',
    'AGENT_RUNTIME_NATIVE_COVERAGE_MAIN',
    'VIDA_BUN_COVERAGE_RUN_ID',
    'VIDA_BUN_COVERAGE_CLI_LAUNCH',
  ])
    expect(targetedCorrection([file], { [key]: '1' })).toBe(false);
  expect(targetedCorrection(['tests/gate-parallel.test.ts'], {})).toBe(false);
});

test('staged capture counts each passed case once and requires the reused case across reports', () => {
  const file = 'tests/stopped-source-capture.test.ts';
  const suite = 'packages/agent/' + file;
  expect(taskShardJobs(suite, '1')).toBe(1);
  expect(taskShardJobs(suite, '2')).toBe(2);
  const names = [...shardPlan.shards[file]!.flat(), 'future capture case'];

  for (const jobs of [1, 2, 3, 4, 5, 6, 8]) {
    const units = parallelPlan([file], shardPlan, jobs);
    expect(units).toHaveLength(jobs <= 3 ? jobs : 6);
    expect(taskUnits(path.resolve(import.meta.dirname, '..'), file, jobs)).toEqual(units);

    for (const name of names) expect(units.filter((unit) => new RegExp(unit.pattern!).test(name))).toHaveLength(1);
  }

  const recovery = 'packages/agent/tests/run-entrypoint-recovery.test.ts';
  expect(taskShardJobs(recovery, '2', undefined, {})).toBe(2);
  expect(taskShardJobs(recovery, '2', undefined, { AGENT_RUNTIME_MUTATION_PART: 'bun' })).toBe(1);
  expect(taskShardJobs(recovery, '2', undefined, { AGENT_RUNTIME_V8_COVERAGE: '1' })).toBe(1);
  const retarget = 'packages/agent/tests/release-retarget-state.test.ts';
  expect(taskShardJobs(retarget, '2')).toBe(2);
  expect(taskShardJobs(retarget, '2', 'terminal-proof')).toBe(1);
  expect(taskShardJobs(suite, '2', 'terminal-proof')).toBe(2);
  expect(taskShardJobs('packages/agent/tests/task-complexity.test.ts', '3')).toBe(1);
  expect(() => isolatedTaskSuite(undefined)).toThrow('isolated staged suite');
  expect(() => isolatedTaskSuite(path.resolve('other', file))).toThrow('isolated staged suite');

  const mutation = 'tests/run-entrypoint-mutation.test.ts';

  for (const selected of [
    file,
    'tests/release-retarget-state.test.ts',
    'tests/automatic-work-correction.test.ts',
    historical,
    handoff,
    mutation,
    'tests/run-entrypoint-recovery.test.ts',
  ]) {
    expect(isolatedTaskSuite(path.resolve(selected))).toBe(selected);
    expect(taskShardJobs('packages/agent/' + selected, '1')).toBe(1);
    expect(taskShardJobs('packages/agent/' + selected, '8', undefined, {})).toBe(
      selected === file
        ? 6
        : [recovery, retarget, 'packages/agent/' + mutation, 'packages/agent/' + handoff].includes(
              'packages/agent/' + selected,
            )
          ? 4
          : 3,
    );
    const units = parallelPlan([selected], readShardPlan());

    if ('packages/agent/' + selected === retarget) expect(units).toHaveLength(4);
    expect(taskUnits(path.resolve(import.meta.dirname, '..'), selected)).toEqual(units);
    expect(units.length).toBeGreaterThan(1);
    expect(units.every((unit) => unit.pattern && unit.phase === 'pool')).toBe(true);
  }

  const report = (run: string) => {
    const cases = ['a', 'b'].map((name) => {
      const result = run.includes(name) ? '1"/>' : '0"><skipped/></testcase>';

      return `<testcase name="${name}" file="${file}" assertions="${result}`;
    });

    return `<testsuite file="${file}" tests="2" assertions="${run.length}" failures="0" skipped="${2 - run.length}">${cases.join('')}</testsuite>`;
  };

  const reports = [report('a'), report('b')];
  const reused = new Set(['b']);
  expect(validateTaskShards(file, reports).totals).toEqual({ passed: 2, failed: 0, skipped: 0, error: 0 });
  expect(validateTaskShards(file, [report(''), report('ab')]).totals.passed).toBe(2);
  expect(() => validateTaskShards(file, [report(''), report('')])).toThrow('missing');
  requireReusedCases(reports, [file], reused);
  expect(() => validateTaskShards(file, [report('a'), report('a')])).toThrow('more than one shard');
  expect(() => validateTaskShards(file, [report('a')])).toThrow('missing');
  expect(() => requireReusedCases(reports, [file], new Set(['absent']))).toThrow('missing');
  expect(() => requireReusedCases([report('a')], [file], reused)).toThrow('exactly once');
});

test('shard reports are rejected when a case runs twice or inventories differ', () => {
  const ran = { id: 'case', executed: true };
  const skipped = { id: 'case', executed: false };

  expect(shardCoverageFailures('file', [[ran], [skipped]])).toEqual([]);
  expect(shardCoverageFailures('file', [[skipped], [skipped]])).toEqual([
    'file: case missing from shard execution: case',
  ]);

  const partial = [ran, skipped];
  const absent = [skipped, skipped];

  expect(shardCoverageFailures('file', [partial, absent])).toEqual(['file: incomplete registration group: case']);
  expect(shardCoverageFailures('file', [partial, partial])).toContain(
    'file: case executed in more than one shard: case',
  );
  expect(shardCoverageFailures('file', [[ran, ran], absent])).toEqual([]);
  expect(shardCoverageFailures('file', [[ran], [ran]])).toEqual(['file: case executed in more than one shard: case']);
  expect(shardCoverageFailures('file', [[ran], []])).toEqual(['file: shards reported different case inventories']);
});
