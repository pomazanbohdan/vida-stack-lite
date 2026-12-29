import path from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { TestStatus } from '@stryker-mutator/api/test-runner';
import { expect, test } from 'bun:test';
import { linkFixturePath } from '../tooling/admission-gate-fixture.js';
import { plan, result } from './helpers/mutation-map-fixture.ts';
import {
  canonicalMutationLocation,
  confirmPartitionMutationMap,
  mutationPartitionMap,
  mutationResultMapRow,
  planMutationBatches,
} from '../tooling/mutation-map.ts';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import { validateMutationPerTestJoin } from '../tooling/mutation-per-test-evidence.ts';
import { generateMutationImage } from '../tooling/mutation-generation.ts';
import {
  nativeMutationBatchCommand,
  nativeMutationCommandAllowance,
  selectMutationBatchPilot,
} from '../tooling/mutation-batch-pilot.ts';
import { executeMutationCommand } from '../tooling/mutation-evidence.ts';
import { root, binding } from './helpers/mutation-map-binding.ts';
import * as pilot from './helpers/mutation-map-pilot.ts';
import * as batch from './helpers/mutation-map-batch.ts';
import * as partition from './helpers/mutation-map-partition.ts';
import * as reports from './helpers/mutation-map-reports.ts';
import * as capture from './helpers/mutation-map-capture.ts';

test('public Stryker generation binds one instrumented image to captured Source and activation IDs', async () => {
  const bytes = Buffer.from('export const signal = (value: boolean) => value ? "yes" : "no";\n');
  const captured = { ...binding, partition_sources: [{ path: 'src/one.ts', sha256: sha256(bytes) }] };
  const packageRoot = path.resolve(import.meta.dir, '..');
  const image = await generateMutationImage(packageRoot, captured, { 'src/one.ts': bytes });
  expect(image.universe.schema).toBe('MutationGeneratedUniverse/v1');
  expect(image.universe.mutants.length).toBeGreaterThan(0);
  expect(image.files).toHaveLength(1);
  expect(image.files[0]?.path).toBe('src/one.ts');
  expect(image.files[0]?.content).not.toBe(bytes.toString('utf8'));
  expect(image.files[0]?.sha256).toBe(sha256(image.files[0]!.content));
  expect(image.generator.instrumenter_version).toBe(image.generator.core_version);
  expect(image.generator.entry_sha256).toMatch(/^[a-f0-9]{64}$/u);
  const planned = planMutationBatches(packageRoot, captured, image.universe, 2);
  expect(planned.batches.flatMap((batch) => batch.local_ids).sort()).toEqual(
    image.universe.mutants.map((row) => row.local_id).sort(),
  );
  await expectRejection(
    generateMutationImage(packageRoot, captured, { 'src/one.ts': Buffer.from('export const signal = 0;') }),
    'captured Source',
  );
  await expectRejection(generateMutationImage(packageRoot, captured, {}), 'captured Source');
});

test.each([
  ['native batch pilot keeps exact declared contours and finite per-batch bounds', pilot.bounds],
  ['native targeted diagnostics require one immutable-plan mutant and never allow complete admission', pilot.targeted],
  [
    'native diagnostic ID sets require bounded unique IDs and remain incompatible with single-ID and admission modes',
    pilot.diagnosticIds,
  ],
] as const)('%s', (_title, check) => check(pilot.declared()));

test('isolated workers reserve diagnostics and complete requests for the same reviewed contours', () => {
  const name = 'bun-project-upgrade-existing-storage-image';

  const declared = pilot.declared(name);
  const select = (...args: string[]) => selectMutationBatchPilot(['--contour', name, ...args], declared);
  const isolated = '--isolated-workers';
  expect(select().isolatedWorkers).toBe(false);
  expect(select(isolated).isolatedWorkers).toBe(true);
  expect(select(isolated).maximumWorkers).toBeUndefined();

  for (const count of [4, 2]) expect(select(isolated, '--workers', String(count)).maximumWorkers).toBe(count);
  expect(() => select('--workers', '4')).toThrow('requires isolated');

  for (const count of ['0', '1', '3', '5', '04', '2.0', 'Infinity'])
    expect(() => select(isolated, '--workers', count)).toThrow('exactly 2 or 4');
  expect(select('--admit-complete').admitComplete).toBe(true);

  for (const contour of [
    name,
    'bun-fs-safe-attestation',
    'main-envelopes',
    'bun-service-operation-custody',
    'bun-runtime-initialization',
    'bun-project-upgrade-storage-admission',
  ]) {
    const partition = [{ ...declared[0]!, name: contour }];
    const run = (...args: string[]) => selectMutationBatchPilot(['--contour', contour, ...args], partition);

    if (contour === 'bun-project-upgrade-storage-admission') {
      expect(() => run(isolated, '--workers', '4')).toThrow('bounded to two');
      expect(run(isolated, '--workers', '2').maximumWorkers).toBe(2);
    }

    expect(run().isolatedWorkers).toBe(false);
    expect(run(isolated).isolatedWorkers).toBe(true);
    expect(run(isolated, '--admit-complete')).toMatchObject({ isolatedWorkers: true, admitComplete: true });

    for (const suffix of [
      ['--capture-per-test-diagnostic'],
      ['--batch-size', '1', '--diagnostic-mutant-id', '1'],
      ['--batch-size', '1', '--diagnostic-mutant-ids', '1,2'],
    ])
      expect(() => run(isolated, ...suffix)).toThrow('without capture or ID selectors');
    expect(() => run(isolated, '--tests', 'tests/foreign.test.ts')).toThrow();
  }

  for (const flags of [[], ['--admit-complete']])
    expect(() =>
      selectMutationBatchPilot(['--contour', 'foreign', isolated, ...flags], pilot.declared('foreign')),
    ).toThrow('reviewed contour');
});

test.each([
  [
    'native diagnostic ID sets resolve all IDs before execution and retain sparse original plan indices in plan order',
    pilot.sparse,
  ],
  ['targeted batch keeps its original plan index and leaves the full universe unchanged', pilot.window],
] as const)('%s', (_title, check) => check());

test('native mutant allowance uses the measured baseline policy within the existing ceiling', () => {
  expect(nativeMutationCommandAllowance(0)).toBe(10_000);
  expect(nativeMutationCommandAllowance(1.25)).toBe(10_003);
  expect(nativeMutationCommandAllowance(90_000)).toBe(190_000);
  expect(nativeMutationCommandAllowance(200_000)).toBe(190_000);

  for (const invalid of [NaN, Infinity, -Infinity, -1, Number.MAX_SAFE_INTEGER + 1])
    expect(() => nativeMutationCommandAllowance(invalid)).toThrow('baseline elapsed time is invalid');
});

test.each([
  ['native batch keeps its first observation when storage denies the next launch', batch.storage],
  ['native batch does not launch an unattempted ID after its budget is spent', batch.exhausted],
  ['native batch refuses a truncated allowance before launching a producer', batch.truncated],
  ['native batch validates its minimum and leaves an undersized first allowance unattempted', batch.minimum],
] as const)('%s', (_title, check) => check());

test.each([
  ['native batch preserves thrown undefined separately from an unattempted ID', batch.throwUndefined],
  ['native batch retains its observation when progress publication itself fails', batch.publication],
  ['native batch stops on UNKNOWN without classifying later IDs', batch.unknownOutcome],
  ['native batch rejects a broken identity pairing before invoking the runner', batch.brokenIdentity],
] as const)('%s', (_title, check) => check());

const nestedSandboxProbe = `
import{value}from'native-control';
import{mkdtempSync,rmdirSync}from'node:fs';
import{tmpdir}from'node:os';
const dir=mkdtempSync(tmpdir()+'/nested-bun-');
try {
  if(value!==41 || tmpdir()!=='/tmp' || ['TMPDIR','BUN_TMPDIR','TMP','TEMP'].some(k=>process.env[k]!=='/tmp'))
    throw new Error('Unexpected nested sandbox environment');
} finally { rmdirSync(dir) }
`;

test.each(['temporary', 'shared-memory'])(
  'native mutation sandbox keeps %s parent inputs visible and read-only with nested Bun spawn',
  async (storage) => {
    if (process.platform !== 'linux' || !Bun.which('bwrap')) return;

    const parentRoot = mkdtempSync(
      path.join(storage === 'shared-memory' ? '/dev/shm' : tmpdir(), 'native-mutation-dependencies-'),
    );

    mkdirSync(path.join(parentRoot, '.tmp'));
    const directory = mkdtempSync(path.join(parentRoot, '.tmp', 'native-mutation-sandbox-control-'));
    const dependencies = path.join(parentRoot, 'node_modules');
    const parentInput = path.join(parentRoot, 'captured-context.json');
    const sandbox = path.join(directory, 'sandbox-control');
    const scratch = path.join(sandbox, '.tmp');
    mkdirSync(path.join(sandbox, 'tooling'), { recursive: true });
    mkdirSync(scratch);
    mkdirSync(path.join(dependencies, 'native-control'), { recursive: true });
    writeFileSync(parentInput, '{"captured":true}');
    writeFileSync(
      path.join(dependencies, 'native-control/package.json'),
      '{"name":"native-control","exports":"./index.ts"}',
    );
    writeFileSync(path.join(dependencies, 'native-control/index.ts'), 'export const value = 41;\n');
    linkFixturePath(path.join(sandbox, 'node_modules'), dependencies);
    writeFileSync(path.join(sandbox, 'subject.ts'), 'export const value = 1;\n');
    writeFileSync(
      path.join(sandbox, 'tooling/mutation-command-runner.ts'),
      `
    import{writeFileSync}from'node:fs';
    import{value}from'native-control';
    const parentInput=${JSON.stringify(parentInput)};
    writeFileSync(${JSON.stringify(path.join(directory, 'operation.txt'))},'operation');
    const parentContext=JSON.parse(await Bun.file(parentInput).text());
    let parentReadonly=false;
    try{writeFileSync(parentInput,'invalid')}catch(error){parentReadonly=error.code==='EROFS'||error.code==='EACCES'}
    let sourceReadonly=false;
    try{writeFileSync('subject.ts','invalid')}catch(error){sourceReadonly=error.code==='EROFS'||error.code==='EACCES'}
    let dependenciesReadonly=false;
    try{writeFileSync('node_modules/native-control/index.ts','invalid')}catch(error){dependenciesReadonly=error.code==='EROFS'||error.code==='EACCES'}
    writeFileSync('.tmp/owned.txt','scratch');
    const child=Bun.spawn([process.execPath,'--no-install','-e',${JSON.stringify(nestedSandboxProbe)}],{stdout:'pipe',stderr:'inherit'});
    console.log(JSON.stringify({sourceReadonly,dependenciesReadonly,parentReadonly,parentContext,value,exit:await child.exited,scratch:await Bun.file('.tmp/owned.txt').text()}));
  `,
    );
    let completed = false;

    try {
      const bwrap = Bun.which('bwrap');

      if (!bwrap) throw new Error('Native sandbox control requires bwrap.');
      const outside = '/dev/shm/hidden-by-bwrap';

      const result = await executeMutationCommand(
        nativeMutationBatchCommand(bwrap, directory, sandbox, scratch, process.execPath, parentRoot),
        sandbox,
        3000,
        {
          ownedProcessGroup: true,
          env: { ...process.env, TMPDIR: outside, BUN_TMPDIR: outside, TMP: outside, TEMP: outside },
          stdoutFile: path.join(directory, 'stdout.log'),
          stderrFile: path.join(directory, 'stderr.log'),
        },
      );

      expect(result.exitCode).toBe(0);
      expect(result.timedOut).toBe(false);
      expect(result.processCustody?.processGroupTerminationObserved).toBe(true);
      expect(result.output_capture?.complete).toBe(true);
      const observed: unknown = JSON.parse(await Bun.file(path.join(directory, 'stdout.log')).text());
      expect(observed).toEqual({
        sourceReadonly: true,
        dependenciesReadonly: true,
        parentReadonly: true,
        parentContext: { captured: true },
        value: 41,
        exit: 0,
        scratch: 'scratch',
      });
      expect(await Bun.file(path.join(sandbox, 'subject.ts')).text()).toBe('export const value = 1;\n');
      expect(await Bun.file(path.join(dependencies, 'native-control/index.ts')).text()).toBe(
        'export const value = 41;\n',
      );
      expect(await Bun.file(parentInput).text()).toBe('{"captured":true}');
      expect(await Bun.file(path.join(directory, 'operation.txt')).text()).toBe('operation');
      completed = true;
    } finally {
      if (completed) {
        rmSync(directory, { recursive: true, force: true });
        rmSync(parentRoot, { recursive: true, force: true });
      } else console.error('NATIVE_SANDBOX_CONTROL_RETAINED', directory, parentRoot);
    }
  },
);

test.each([
  ['a full generated universe plans activation IDs without inventing a tested engine plan', reports.generated],
  ['mutation batches own every generated identity once without changing generation ranges', reports.ranges],
  ['mutation batch planning rejects invalid limits and changed parent identities', reports.invalidLimits],
  ['mutation batches preserve local activation IDs alongside canonical identities', reports.localIds],
  ['mutation batch universe binding stays bounded beyond the ordinary canonical node budget', reports.largeUniverse],
] as const)('%s', (_title, check) => check());

test.each([
  ['native partition proof joins exact complete killed pairs and custody references', partition.complete],
  ['native partition proof rejects generated universes with non-pending dispositions', partition.pending],
  ['native partition proof rejects missing and duplicate IDs even when batch totals match', partition.membership],
  [
    'native partition proof rejects swapped pairs, duplicate or missing batch indexes, and incomplete membership',
    partition.indices,
  ],
] as const)('%s', (_title, check) => check());

test.each([
  ['native partition proof rejects wrong receipt IDs and invalid baseline census or activation', partition.baseline],
  [
    'native partition proof rejects survivors, unknown or interrupted batches, and input binding drift',
    partition.interruption,
  ],
  ['native partition proof requires launcher exits to agree with its admitted outcomes', partition.exitCodes],
  ['native partition proof requires outer launcher output and process-group custody', partition.custody],
] as const)('%s', (_title, check) => check());

test.each([
  [
    'canonical mutant identity survives local ID renumbering and normalizes the public plan/result coordinate boundary',
    reports.coordinates,
  ],
  ['map rejects foreign paths, duplicate canonical identities and inconsistent report universes', reports.foreign],
  [
    'map event Killed remains unconfirmed and every planned ID needs its matching unique engine outcome',
    reports.events,
  ],
  ['map metadata equality accepts reordered JSON keys while keeping all binding values exact', reports.metadata],
] as const)('%s', (_title, check) => check());

test.each([
  null,
  {},
  { start: { line: -1, column: 0 }, end: { line: 0, column: 0 } },
  { start: { line: 0, column: NaN }, end: { line: 0, column: 1 } },
  { start: { line: Number.MAX_SAFE_INTEGER, column: 0 }, end: { line: Number.MAX_SAFE_INTEGER, column: 1 } },
  { start: { line: 1, column: 0 }, end: { line: 0, column: 5 } },
])('canonical map rejects invalid positions %#', (location) => {
  expect(() => canonicalMutationLocation(location, 0)).toThrow();
});

test.each([
  ['global map preserves source, pending and omitted platform lanes and uses per-source counts', reports.platforms],
  ['a complete global map keeps every required platform distinct and rejects missing/stale bindings', reports.complete],
] as const)('%s', (_title, check) => check());

test('parent reads each map artifact once and rejects partial journal or a forged terminal digest', async () => {
  const item = plan();
  const map = mutationPartitionMap(root, binding, [item]);
  const encode = <T>(value: T) => Buffer.from(JSON.stringify(value) + '\n');
  const planBytes = encode(map);
  const eventBytes = encode(mutationResultMapRow(root, binding, result(item)));

  const terminal = {
    schema: 'MutationMapTerminal/v1',
    binding,
    mutants: 1,
    confirmed_status: 'unconfirmed',
    plan: { file: 'one.map-plan.json', bytes: planBytes.length, sha256: sha256(planBytes) },
    events: { file: 'one.map-events.jsonl', bytes: eventBytes.length, sha256: sha256(eventBytes) },
  };

  const dryRun = {
    schema: 'MutationMapDryRun/v1',
    binding,
    result: {
      status: 'complete',
      tests: [
        { id: 'all', name: 'all', status: TestStatus.Success, timeSpentMs: 1 },
        { id: 'skipped', name: 'skipped', status: TestStatus.Skipped, timeSpentMs: 0 },
      ],
    },
    confirmed_status: 'unconfirmed',
  };

  const files = new Map([
    ['one.map-plan.json', planBytes],
    ['one.map-terminal.json', encode(terminal)],
    ['one.map-events.jsonl', eventBytes],
    ['one.map-dry-run.json', encode(dryRun)],
  ]);

  const reads: string[] = [];

  const read = async (file: string) => {
    reads.push(file);
    const bytes = files.get(file);

    if (!bytes) throw new Error('missing');

    return bytes;
  };

  const reported = [{ file: item.mutant.fileName, mutant: result(item) }];
  expect((await confirmPartitionMutationMap(root, binding, read, reported)).terminal).toBe(true);
  expect(reads).toEqual(['one.map-plan.json', 'one.map-terminal.json', 'one.map-events.jsonl', 'one.map-dry-run.json']);

  for (const result of [
    { status: 'complete' },
    { status: 'complete', tests: [] },
    { status: 'complete', tests: [{ ...dryRun.result.tests[0], status: TestStatus.Failed }] },
    { status: 'complete', tests: [dryRun.result.tests[1]] },
    { status: 'complete', tests: [{ ...dryRun.result.tests[0], timeSpentMs: -1 }] },
    { status: 'complete', tests: [{ ...dryRun.result.tests[0], timeSpentMs: null }] },
    { status: 'complete', tests: [{ ...dryRun.result.tests[0], id: '' }] },
    { status: 'complete', tests: [{ ...dryRun.result.tests[0], name: '' }] },
    { status: 'complete', tests: [{ ...dryRun.result.tests[0], status: 99 }] },
    { ...dryRun.result, status: 'timeout' },
  ]) {
    files.set('one.map-dry-run.json', encode({ ...dryRun, result }));
    await expectRejection(confirmPartitionMutationMap(root, binding, read, reported), 'dry run');
  }

  files.set('one.map-dry-run.json', encode(dryRun));
  files.set('one.map-terminal.json', encode({ ...terminal, events: { ...terminal.events, sha256: '0'.repeat(64) } }));
  await expectRejection(confirmPartitionMutationMap(root, binding, read, reported), 'terminal receipt');
  files.delete('one.map-terminal.json');
  expect((await confirmPartitionMutationMap(root, binding, read)).terminal).toBe(false);
});

test.each([
  ['registration-only per-test capture returns a detached plan for a complete all-skipped probe', capture.detached],
  [
    'registration-only qualification permits aggregate static module coverage without treating it as execution proof',
    capture.staticCoverage,
  ],
  ['registration-only plan can be reused by the passing-baseline consistency join', capture.baseline],
  [
    'registration-only probe refuses internally consistent skipped cases that claim assertions',
    capture.skippedAssertions,
  ],
] as const)('%s', (_title, check) => check(capture.registrationOnlyEvidence()));

test.each([
  [
    'per-test parent diagnostic joins complete registration, JUnit, scopes and canonical dry-run coverage without granting admission',
    capture.diagnostic,
  ],
  ['per-test parent uses explicit body/file tokens when public runner IDs repeat', capture.repeatedIds],
  [
    'per-test capture reader preserves unobserved registration planning without admitting it as baseline coverage',
    capture.unobserved,
  ],
  ['per-test parent keeps equal body IDs in different original files distinct', capture.differentFiles],
  ['per-test parent distinguishes once-per-suite hooks from skipped sibling declarations', capture.suiteHooks],
  [
    'per-test parent distinguishes an expected thrown baseline from a mutation kill and permits observed-empty coverage',
    capture.expectedThrow,
  ],
] as const)('%s', (_title, check) => check(capture.perTestEvidence()));

test.each([
  'nonzero-exit',
  'null-exit',
  'body-invocation',
  'hook-invocation',
  'body-event',
  'executed-case',
  'omitted-case',
  'foreign-case',
  'duplicate-case',
  'missing-selected-file',
  'empty-selected-files',
  'duplicate-selected-file',
  'wrong-token',
  'wrong-scope',
  'duplicate-registration',
  'per-test-coverage-key',
  'unobserved-static-counter',
] as const)('registration-only per-test capture refuses %s', (change) => {
  const input = capture.registrationOnlyEvidence();

  if (change !== 'null-exit') capture.registrationFaults(input)[change]();
  expect(() => capture.validateRegistration(input, change === 'null-exit' ? null : input.exitCode)).toThrow();
});

test.each([
  'missing-body',
  'extra-body',
  'pending-body',
  'foreign-body',
  'foreign-mutant',
  'missing-mutant',
  'foreign-per-test',
  'negative-counter',
  'coverage-absent',
  'coverage-drift',
  'scope-drift',
  'missing-hook',
  'duplicate-hook-call',
  'pending-hook',
  'dry-binding',
  'dry-test',
  'dry-file',
  'junit-body',
  'junit-missing',
  'nonzero-exit',
  'body-event',
  'wrong-schema',
  'negative-duration',
  'fractional-counter',
  'invalid-parent',
  'duplicate-registration',
  'duplicate-junit',
  'duplicate-dry-body',
] as const)('per-test parent diagnostic refuses %s', (change) => {
  const input = capture.perTestEvidence();

  capture.joinFaults(input)[change]();
  expect(() => validateMutationPerTestJoin(input)).toThrow();
});
