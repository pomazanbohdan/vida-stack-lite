import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';
import { readPin } from '../bin/bun.ts';
import strykerConfig from '../stryker.config.ts';
import { mutationLimits } from '../tooling/mutation-limits.ts';
import { buildMutationTestCommand, recordedMutationCommand } from '../tooling/mutation-evidence.js';
import {
  runStrykerPartitions,
  selectMutationPartitions,
  mutationJUnitCaseCensusMatches,
  type MutationPartition,
  type MutationRunnerResult,
} from '../tooling/mutation-gate.ts';
import { junitOutcome, type MutationJUnitCase } from '../tooling/mutation-evidence.js';
import {
  mutationPartitionSourceBinding,
  mutationPartitionSourceBindingMatches,
  mutationTestEnvironment,
  isMutationInputDescriptorSchema,
} from '../tooling/mutation-command-runner.ts';
import { maintainedSourceInventory } from '../tooling/maintained-source-inventory.ts';
import { z } from 'zod';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Survived census preserves baseline skips and rejects newly changed skip outcomes', () => {
  const file = 'tests/one.test.ts';

  const rows = (second: string) =>
    `<testsuites name="bun test" tests="2" assertions="1" failures="0" skipped="${second === 'skipped' ? 1 : 0}"><testsuite file="${file}" tests="2" assertions="1" failures="0" skipped="${second === 'skipped' ? 1 : 0}"><testcase name="first" file="${file}" assertions="1"/><testcase name="second" file="${file}" assertions="0">${second === 'skipped' ? '<skipped/>' : ''}</testcase></testsuite></testsuites>`;

  const observe = (second: 'skipped' | 'passed') => {
    const cases: MutationJUnitCase[] = [];
    const outcome = junitOutcome(rows(second), [file], [], [], (row) => cases.push(row));
    expect(outcome.outcome).toBe('passed');

    return cases;
  };

  const skippedBaseline = observe('skipped');
  const unchanged = observe('skipped');
  const passingBaseline = observe('passed');
  const newlySkippedMutant = observe('skipped');

  expect(skippedBaseline).toHaveLength(2);
  expect(mutationJUnitCaseCensusMatches(skippedBaseline, unchanged)).toBe(true);
  expect(mutationJUnitCaseCensusMatches(passingBaseline, newlySkippedMutant)).toBe(false);
  expect(mutationJUnitCaseCensusMatches(skippedBaseline, [...skippedBaseline].reverse())).toBe(true);
  expect(mutationJUnitCaseCensusMatches(passingBaseline, skippedBaseline)).toBe(false);
  expect(mutationJUnitCaseCensusMatches(passingBaseline, passingBaseline.slice(1))).toBe(false);

  const first = passingBaseline[0]!;
  expect(mutationJUnitCaseCensusMatches([first, first], [first])).toBe(false);
  const composed = { ...first, name: String.fromCodePoint(0xe9) };
  const decomposed = { ...first, name: 'e' + String.fromCodePoint(0x0301) };
  expect(mutationJUnitCaseCensusMatches([composed, decomposed], [decomposed, composed])).toBe(true);
  expect(mutationJUnitCaseCensusMatches([composed], [decomposed])).toBe(false);
  const sameHumanTitle = { ...first, name: '[mutation-body:81] [mutation-file:abc] [mutation-body:human] case' };

  const renumberedHumanTitle = {
    ...first,
    name: '[mutation-body:7] [mutation-file:abc] [mutation-body:human] case',
  };

  expect(mutationJUnitCaseCensusMatches([sameHumanTitle], [sameHumanTitle])).toBe(true);
  expect(mutationJUnitCaseCensusMatches([sameHumanTitle], [renumberedHumanTitle])).toBe(false);
  expect(
    mutationJUnitCaseCensusMatches(
      [sameHumanTitle],
      [{ ...renumberedHumanTitle, name: '[mutation-body:7] [mutation-file:abc] changed case' }],
    ),
  ).toBe(false);
});

function runnablePartition(tests = ['tests/one.test.ts']): MutationPartition {
  return { name: 'one', environment: 'bun', sources: ['src/one.ts'], tests, report: 'one.json' };
}

function expectedArgv(bun: string, report: string, ...tests: string[]) {
  return [
    bun,
    'test',
    ...tests,
    '--max-concurrency=1',
    '--bail=1',
    '--timeout',
    '5000',
    '--preload=./tooling/mutation-test-preload.ts',
    '--reporter=junit',
    '--reporter-outfile=' + report,
  ];
}

test('ambient per-test capture flags leave the complete selected test argv unchanged', () => {
  const rawBefore = process.env.AGENT_MUTATION_PER_TEST_CAPTURE;
  const parentBefore = process.env.AGENT_MUTATION_PARENT_PER_TEST_CAPTURE;

  try {
    process.env.AGENT_MUTATION_PER_TEST_CAPTURE = '1';
    process.env.AGENT_MUTATION_PARENT_PER_TEST_CAPTURE = 'diagnostic-v2';

    const partition = runnablePartition(['tests/a.test.ts', 'tests/b.test.ts']);

    const selection = selectMutationPartitions([], [partition]);
    expect(selection.scope).toBe('full');
    expect(selection.partitions).toEqual([partition]);

    const logs = {
      stdout: '/reports/run.stdout.log',
      stderr: '/reports/run.stderr.log',
      bodyEvents: '/reports/run.body.jsonl',
      adapterDirectory: '/reports/run.adapters',
      testContext: null,
    };

    const ordinaryEnvironment = mutationTestEnvironment(logs);
    expect(Object.hasOwn(ordinaryEnvironment, 'AGENT_MUTATION_PER_TEST_CAPTURE')).toBe(false);
    expect(Object.hasOwn(ordinaryEnvironment, 'AGENT_MUTATION_PARENT_PER_TEST_CAPTURE')).toBe(false);
    const captureEnvironment = mutationTestEnvironment(logs, 'diagnostic-v2');
    expect(captureEnvironment.AGENT_MUTATION_PER_TEST_CAPTURE).toBe('1');
    expect(Object.hasOwn(captureEnvironment, 'AGENT_MUTATION_PARENT_PER_TEST_CAPTURE')).toBe(false);
    expect(captureEnvironment.AGENT_MUTATION_ADAPTER_DIRECTORY).toBe(logs.adapterDirectory);
    expect(captureEnvironment.AGENT_MUTATION_BODY_RECEIPTS).toBe(logs.bodyEvents);
    expect(buildMutationTestCommand('/pinned/bun', selection.partitions[0]?.tests ?? [], '/reports/run.xml')).toEqual(
      expectedArgv('/pinned/bun', '/reports/run.xml', 'tests/a.test.ts', 'tests/b.test.ts'),
    );
  } finally {
    if (rawBefore === undefined) delete process.env.AGENT_MUTATION_PER_TEST_CAPTURE;
    else process.env.AGENT_MUTATION_PER_TEST_CAPTURE = rawBefore;

    if (parentBefore === undefined) delete process.env.AGENT_MUTATION_PARENT_PER_TEST_CAPTURE;
    else process.env.AGENT_MUTATION_PARENT_PER_TEST_CAPTURE = parentBefore;
  }
});

test('mutation timeout envelopes preserve per-test limits and leave room for command evidence', () => {
  const command = buildMutationTestCommand(process.execPath, ['tests/one.test.ts'], '/tmp/mutation.xml');
  const timeout = command.indexOf('--timeout');
  expect(timeout).toBeGreaterThan(-1);
  expect(Number(command[timeout + 1])).toBeLessThan(mutationLimits.commandMs);
  expect(strykerConfig.dryRunTimeoutMinutes * 60_000).toBeGreaterThan(mutationLimits.commandMs);
  expect(mutationLimits.partitionMs).toBeGreaterThan(strykerConfig.dryRunTimeoutMinutes * 60_000);
  expect(strykerConfig.timeoutFactor).toBeGreaterThan(1);
  expect(strykerConfig.timeoutMS).toBeGreaterThan(2_500);
  expect(strykerConfig.timeoutFactor).toBe(mutationLimits.mutantTimeoutFactor);
  expect(strykerConfig.timeoutMS).toBe(mutationLimits.mutantOverheadMs);
  expect(strykerConfig.dryRunTimeoutMinutes * 60_000).toBe(mutationLimits.dryRunEnvelopeMs);

  for (const value of Object.values(mutationLimits)) {
    expect(Number.isSafeInteger(value)).toBe(true);
    expect(value).toBeGreaterThan(0);
  }
});

test('mutation selection preserves the complete default and exact declared pilot owner', () => {
  const runnable = runnablePartition();

  const partitions = [runnable, { ...runnable, name: 'two' }];

  for (const args of [[], ['--inventory']]) {
    const selected = selectMutationPartitions(args, partitions);
    expect(selected.scope).toBe('full');
    expect(selected.inventory).toBe(args.length === 1);
    expect(selected.partitions).toBe(partitions);
  }

  const pilot = selectMutationPartitions(['--pilot-partition', 'one'], partitions);
  expect(pilot.scope).toBe('partition-pilot');
  expect(pilot.inventory).toBe(false);
  expect(pilot.partitions).toHaveLength(1);
  expect(pilot.partitions[0]).toBe(runnable);
  expect(partitions).toHaveLength(2);
  expect(pilot.partitions[0]?.sources).toBe(runnable.sources);
  expect(pilot.partitions[0]?.tests).toBe(runnable.tests);
});

test('mutation selection denies ambiguous, malformed and non-runnable pilot scopes', () => {
  const runnable = runnablePartition();

  for (const args of [
    ['--pilot-partition'],
    ['--pilot-partition', ''],
    ['--pilot-partition', 'unknown'],
    ['--pilot-partition', 'ONE'],
    ['--pilot-partition', 'one', 'extra'],
    ['--pilot-partition', 'one', '--pilot-partition', 'one'],
    ['--inventory', '--inventory'],
    ['--inventory', '--pilot-partition', 'one'],
    ['--unknown'],
    ['one'],
  ])
    expect(() => selectMutationPartitions(args, [runnable])).toThrow();
  const noReport = { ...runnable };
  delete noReport.report;

  for (const partitions of [
    [runnable, runnable],
    [{ ...runnable, environment: 'static' }],
    [{ ...runnable, environment: 'pending' }],
    [noReport],
    [{ ...runnable, tests: [] }],
    [{ ...runnable, sources: [] }],
    [],
  ])
    expect(() => selectMutationPartitions(['--pilot-partition', 'one'], partitions)).toThrow(/runnable partition/);
  const platformOwner = { ...runnable, requiredReportedSource: 'src/one.ts' };
  delete platformOwner.sources;
  expect(selectMutationPartitions(['--pilot-partition', 'one'], [platformOwner]).partitions[0]).toBe(platformOwner);
});

function runnerResult(overrides: Partial<MutationRunnerResult> = {}): MutationRunnerResult {
  return {
    exitCode: 0,
    observed_exit_code: 0,
    signalCode: null,
    output_complete: true,
    timed_out: false,
    deadline_ms: 90_000,
    spawn_error: null,
    process_custody: {
      pid: 4312,
      scope: 'owned-process-group',
      terminationObserved: true,
      processGroupTerminationObserved: true,
      unrefCalled: false,
      attempts: [],
    },
    process_receipt: 'stryker-partition.process.json',
    stdout_capture: { file: 'partition.stdout.log', complete: true },
    stderr_capture: { file: 'partition.stderr.log', complete: true },
    ...overrides,
  };
}

const paths = z.array(z.string());

const inventorySchema = z.object({
  schema: z.literal('CandidateMutationInventory/v1'),
  test_repository_root: z.string().nullable(),
  expected_sources: paths,
  unassigned_sources: paths,
  unknown_partition_sources: paths,
  invalid_overlaps: z.array(z.unknown()),
  missing_package_sources: paths,
  invalid_zero_mutant_sources: paths,
  zero_mutant_sources: paths,
  pending_partition_sources: paths,
  partitions: z.array(z.object({ name: z.string(), sources: paths, status: z.string() })),
});

test('mutation command builder constructs the exact pinned Bun test argv', () => {
  const command = buildMutationTestCommand('/pinned/bun', ['tests/a.test.mjs', 'tests/b.test.mjs'], '/reports/a.xml');
  expect(command).toEqual(expectedArgv('/pinned/bun', '/reports/a.xml', 'tests/a.test.mjs', 'tests/b.test.mjs'));
  expect(recordedMutationCommand(command)).toEqual(
    expectedArgv('/pinned/bun', '<a.xml>', 'tests/a.test.mjs', 'tests/b.test.mjs'),
  );
});

function withSuccessor(name: string) {
  return [name, 'successor'].map((partition) => ({ name: partition, report: partition + '.json' }));
}

async function schedule(name: string, result: MutationRunnerResult, proceed = true) {
  const launches: string[] = [];

  const runs = await runStrykerPartitions(withSuccessor(name), async (partition, recordRun) => {
    launches.push(partition.name);
    recordRun({ ...partition, report: partition.report ?? partition.name + '.json', result });

    return proceed;
  });

  return { launches, runs };
}

test('mutation partition scheduling retains UNKNOWN results and fences every unknown successor path', async () => {
  const unobservedTimeout = runnerResult({
    exitCode: null,
    observed_exit_code: null,
    output_complete: false,
    timed_out: true,
    spawn_error: 'process-group-termination-unobserved',
    process_custody: {
      pid: 4312,
      scope: 'owned-process-group',
      terminationObserved: false,
      processGroupTerminationObserved: false,
      unrefCalled: true,
      attempts: [{ signal: 'SIGTERM', target: 'process-group', outcome: 'sent' }],
    },
  });

  const unknownResults: Array<{ label: string; result: MutationRunnerResult }> = [
    { label: 'unobserved timeout', result: unobservedTimeout },
    { label: 'signal with direct exit status', result: runnerResult({ signalCode: 'SIGTERM' }) },
    { label: 'incomplete output with direct exit status', result: runnerResult({ output_complete: false }) },
    { label: 'timeout with direct exit status', result: runnerResult({ timed_out: true }) },
    { label: 'spawn error', result: runnerResult({ exitCode: null, spawn_error: 'ENOENT' }) },
    {
      label: 'unobserved owned process group after direct success',
      result: runnerResult({
        process_custody: {
          pid: 4312,
          scope: 'owned-process-group',
          terminationObserved: true,
          processGroupTerminationObserved: false,
          unrefCalled: false,
          attempts: [],
        },
      }),
    },
    { label: 'unclassified null exit', result: runnerResult({ exitCode: null }) },
  ];

  for (const { label, result } of unknownResults) {
    const { launches, runs } = await schedule('unknown', result);

    expect({ label, launches }).toEqual({ label, launches: ['unknown'] });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.result).toBe(result);
  }
});

test('mutation partition scheduling preserves reports after a known nonzero runner exit', async () => {
  const knownFailure = runnerResult({ exitCode: 1, observed_exit_code: 1 });
  const { launches, runs } = await schedule('known-failure', knownFailure);

  expect(launches).toEqual(['known-failure', 'successor']);
  expect(runs.map(({ name }) => name)).toEqual(['known-failure', 'successor']);
  expect(runs[0]?.result.exitCode).toBe(1);
});

test('mutation partition scheduling preserves an explicitly stopped recorded run', async () => {
  const result = runnerResult({ exitCode: null, spawn_error: 'input-drift' });
  const { launches, runs } = await schedule('stopped', result, false);

  expect(launches).toEqual(['stopped']);
  expect(runs).toHaveLength(1);
  expect(runs[0]?.result).toBe(result);
});

test('mutation partition scheduling propagates callback exceptions', async () => {
  const failure = new Error('partition observation failed');
  const launches: string[] = [];

  const observed = runStrykerPartitions(withSuccessor('throws'), async (partition) => {
    launches.push(partition.name);
    throw failure;
  });

  await Promise.resolve(expect(observed).rejects.toBe(failure));
  expect(launches).toEqual(['throws']);
});

test('mutation partition scheduling launches nothing for an empty selection', async () => {
  let launches = 0;

  const runs = await runStrykerPartitions([], async () => {
    launches += 1;

    return true;
  });

  expect(launches).toBe(0);
  expect(runs).toEqual([]);
});

test('configured mutation adapter builds worker argv from the already selected pinned runtime', () => {
  expect(process.versions.bun).toBe(readPin(root));
  expect(strykerConfig.commandRunner.command).toBe('bun tooling/mutation-command-runner.ts');
  expect(buildMutationTestCommand(process.execPath, ['tests/a.test.ts'], '/reports/worker.xml')).toEqual(
    expectedArgv(process.execPath, '/reports/worker.xml', 'tests/a.test.ts'),
  );
});

test('mutation partition descriptor binds the owned source list to its captured source subset', () => {
  const allSourceInputs = [
    { path: 'src/a.ts', sha256: 'a'.repeat(64) },
    { path: 'src/b.ts', sha256: 'b'.repeat(64) },
    { path: 'src/c.ts', sha256: 'c'.repeat(64) },
  ];

  const binding = mutationPartitionSourceBinding('owned-partition', ['src/b.ts', 'src/a.ts'], allSourceInputs);
  expect(binding).not.toBeNull();

  if (!binding) throw new Error('Expected a complete partition source binding.');

  const descriptor = {
    schema: 'MutationInputDescriptor/v3',
    partition: 'owned-partition',
    partition_sources: binding.sources,
    partition_source_inputs: binding.sourceInputs,
    partition_source_fingerprint: binding.fingerprint,
  };

  const expected = { partition: 'owned-partition', ...binding };

  for (const schema of ['MutationInputDescriptor/v3', 'MutationInputDescriptor/v4']) {
    expect(mutationPartitionSourceBindingMatches({ ...descriptor, schema }, expected)).toBe(true);
    expect(isMutationInputDescriptorSchema(schema)).toBe(true);
  }

  let coerced = 0;
  expect(
    isMutationInputDescriptorSchema({
      toString() {
        coerced++;

        return 'MutationInputDescriptor/v4';
      },
    }),
  ).toBe(false);
  expect(coerced).toBe(0);
  expect(
    mutationPartitionSourceBinding(
      'owned-partition',
      ['src/a.ts', 'src/b.ts'],
      [...allSourceInputs, { path: 'src/a.ts', sha256: 'a'.repeat(64) }],
    ),
  ).toBeNull();
  expect(
    mutationPartitionSourceBinding('owned-partition', ['src/a.ts'], [{ path: 'src/a.ts', sha256: 'not-a-digest' }]),
  ).toBeNull();

  for (const changes of [
    { partition: 'foreign-partition' },
    { partition_sources: ['src/a.ts'] },
    { partition_sources: [...binding.sources, 'src/c.ts'], partition_source_inputs: allSourceInputs },
    { partition_source_inputs: [{ ...binding.sourceInputs[0], sha256: 'd'.repeat(64) }, binding.sourceInputs[1]] },
    { partition_source_fingerprint: 'e'.repeat(64) },
  ])
    expect(mutationPartitionSourceBindingMatches({ ...descriptor, ...changes }, expected)).toBe(false);
});

test('mutation inventory assigns maintained sources to runnable partitions', () => {
  expect(process.versions.bun).toBe(readPin(root));

  const result = spawnSync(process.execPath, ['tooling/mutation-gate.ts', '--inventory'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });

  expect(result.error).toBeUndefined();
  // Inventory success describes assignment and runner selection, not mutation results.
  expect(result.status).toBe(0);

  const parsed = inventorySchema.safeParse(JSON.parse(result.stdout));

  if (!parsed.success) throw new Error('Mutation inventory report shape is invalid.');
  const inventory = parsed.data;

  const maintained = maintainedSourceInventory(root);
  expect(inventory.schema).toBe('CandidateMutationInventory/v1');
  expect(inventory.test_repository_root).toBe(path.resolve(root, '../..'));
  expect(inventory.test_repository_root).not.toBe(path.resolve(root, '..'));
  expect(inventory.pending_partition_sources).toEqual([]);
  expect(inventory.partitions.filter(({ status }) => status === 'pending')).toEqual([]);
  expect(inventory.expected_sources).toEqual([...maintained.mutationSources]);
  expect(inventory.unassigned_sources).toEqual([]);
  expect(inventory.unknown_partition_sources).toEqual([]);
  expect(inventory.invalid_overlaps).toEqual([]);
  expect(inventory.missing_package_sources).toEqual([]);
  expect(inventory.invalid_zero_mutant_sources).toEqual([]);

  // These are the gate's existing export-only zero-mutant sources. No other
  // maintained source receives this disposition.
  expect(inventory.zero_mutant_sources.sort()).toEqual(['src/config/index.ts', 'src/index.ts']);
  expect(inventory.zero_mutant_sources.every((source) => inventory.expected_sources.includes(source))).toBe(true);

  const owners = new Map<string, string[]>();

  for (const partition of inventory.partitions)
    for (const source of partition.sources) owners.set(source, [...(owners.get(source) ?? []), partition.name]);

  expect(owners.get('src/config/project-upgrade-existing-storage.ts')).toEqual([
    'bun-project-upgrade-existing-storage-image',
  ]);
  expect(owners.get('src/config/project-upgrade.ts')).toEqual(['bun-project-upgrade-lifecycle']);
  expect(owners.get('bin/recovery-request-fields.ts')).toEqual(['bun-orchestration-recovery-contracts']);

  expect([...owners.keys()].sort()).toEqual([...inventory.expected_sources].sort());

  for (const source of inventory.expected_sources) {
    const assignments = owners.get(source) ?? [];

    if (source === 'src/config/safe-repository-access.ts') expect(assignments.sort()).toEqual(['linux', 'windows']);
    else expect(assignments).toHaveLength(1);
  }

  for (const source of maintained.publicBinSources) expect(owners.get(source)).toHaveLength(1);
});
