import { expect, test } from 'bun:test';
import {
  campaignOptions,
  campaignPartition,
  campaignProcessState,
  campaignScratchDirectory,
  campaignStorageAdmitted,
  isolatedCommand,
  throwAfterCampaignReceiptFailure,
  reportCampaignReceiptFailure,
  publishCampaignProgress,
} from '../tooling/contour-campaign.ts';
import { mutationPartitions } from '../tooling/mutation-partitions.ts';
import { selectContourCampaign } from '../tooling/contour-progress.ts';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { trustedQualityRoots } from '../tooling/quality-image-mounts.ts';
import { linkFixturePath } from '../tooling/admission-gate-fixture.ts';
import {
  processResult,
  campaignImage,
  retainedInputs,
  runDetached,
  observeDescendants,
  acceptedCoverage,
  runCampaign,
} from './helpers/contour-campaign-fixture.ts';

const tools = { tini: '/control/tini', bwrap: '/control/bwrap' };
const mainArgs = ['tooling/contour-campaign.ts', '--coverage-child', 'main-config'];
const packageRoot = path.resolve(import.meta.dir, '..');
const temporary = (prefix: string) => mkdtempSync(path.join(tmpdir(), prefix));

test('campaign classifies published snapshot with failed diagnostic separately from rejected proof', async () => {
  const root = temporary('campaign-publication-output-');
  const output = path.join(root, 'output');
  mkdirSync(output);

  const outcome = await publishCampaignProgress(['--output', output], root, root, 'report.json', async () => {
    throw new Error('diagnostic output failed');
  });

  expect(outcome).toMatchObject({ state: 'gap', report: 'report.json' });
  expect(outcome?.detail).toContain('Published report diagnostic output failed');
  expect(outcome?.detail).toContain('diagnostic output failed');
  expect(existsSync(path.join(output, 'CONTOUR-STATUS.json'))).toBe(true);
  expect(existsSync(path.join(output, 'CONTOUR-STATUS.md'))).toBe(true);
  const rejected = await publishCampaignProgress(['--unknown', 'value'], root, root, 'report.json');
  expect(rejected?.state).toBe('gap');
  expect(rejected?.detail).toContain('Report proof rejected');
  rmSync(root, { recursive: true });
});

test('trusted coverage command builder creates fresh run-owned host paths', () => {
  const root = temporary('contour-trusted-control-');
  const { image, stage, sourceRepository } = campaignImage(root, 'image.json');
  const args = ['tooling/contour-campaign.ts', '--coverage-child', 'bun-cli-run'];
  const trusted = trustedQualityRoots(image, stage);
  expect(trusted.stage).toBe(stage);
  const stageAlias = path.join(root, 'stage-alias');
  linkFixturePath(stageAlias, stage);
  expect(() => trustedQualityRoots(image, stageAlias)).toThrow(/real directory/u);
  expect(() => trustedQualityRoots(image, sourceRepository)).toThrow(/overlap/u);

  const invocation = isolatedCommand(stage, args, tools, undefined, image, undefined, 'trusted-coverage');
  const scratch = path.join(invocation.temporary, 'scratch');
  expect(invocation.command).toEqual([process.execPath, '--no-env-file', '--no-install', ...args]);
  expect(invocation.environment).toMatchObject({
    TMPDIR: scratch,
    TMP: scratch,
    TEMP: scratch,
    HOME: path.join(scratch, 'home'),
    XDG_CACHE_HOME: path.join(scratch, 'cache'),
    BUN_INSTALL_CACHE_DIR: path.join(scratch, 'bun-install-cache'),
    VIDA_CACHE_ROUTING_FIXTURE_ROOT: path.join(scratch, 'cache-routing-fixture'),
    VIDA_QUALITY_IMAGE_MANIFEST: image.manifest_file,
    VIDA_QUALITY_IMAGE_SHA256: image.manifest_sha256,
  });

  for (const directory of ['home', 'cache', 'config', 'bun-install-cache']) {
    const marker = path.join(scratch, directory, 'marker');
    writeFileSync(marker, directory, { flag: 'wx' });
    expect(readFileSync(marker, 'utf8')).toBe(directory);
  }

  const existingScratch = readdirSync(stage).sort();

  const trustedRun = (command: string[], declared: typeof image | undefined, retained?: string) =>
    isolatedCommand(stage, command, { tini: '', bwrap: '' }, retained, declared, undefined, 'trusted-coverage');

  for (const run of [
    () => trustedRun([...args, '--mutation'], image),
    () => trustedRun(args, undefined),
    () => trustedRun(args, image, stage),
  ]) {
    expect(run).toThrow('exact declared image and command');
    expect(readdirSync(stage).sort()).toEqual(existingScratch);
  }

  for (const name of [
    'VIDA_CACHE_ROUTING_SOURCE_ROOT',
    'VIDA_CACHE_ROUTING_BASELINE_ROOT',
    'VIDA_CACHE_ROUTING_DEPENDENCY_ROOT',
  ]) {
    const prior = process.env[name];

    try {
      for (const value of ['/foreign/root', '']) {
        process.env[name] = value;
        expect(() => trustedRun(args, image)).toThrow('Ambient cache routing root');
        expect(readdirSync(stage).sort()).toEqual(existingScratch);
      }
    } finally {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    }
  }

  rmSync(root, { recursive: true });
});

test('campaign retains private scratch with its stage instead of accumulating host tmpfs roots', () => {
  const stage = temporary('contour-scratch-control-');
  const isolated = isolatedCommand(stage, mainArgs, tools);
  expect(path.dirname(isolated.temporary)).toBe(stage);
  const scratch = path.join(isolated.temporary, 'scratch');
  const installCache = path.join(scratch, 'bun-install-cache');
  expect(isolated.command).toContain(scratch);
  expect(isolated.environment).toEqual({
    TMPDIR: '/tmp',
    BUN_TMPDIR: '/tmp',
    BUN_INSTALL_CACHE_DIR: '/tmp/bun-install-cache',
  });
  const cacheSentinel = path.join(installCache, 'writable-sentinel');
  writeFileSync(cacheSentinel, 'private writable cache');
  expect(readFileSync(cacheSentinel, 'utf8')).toBe('private writable cache');
  const index = isolated.command.indexOf(scratch);
  expect(isolated.command.slice(index - 1, index + 2)).toEqual(['--bind', scratch, '/tmp']);
  const repositoryRoot = path.resolve(packageRoot, '../..');
  expect(index).toBeLessThan(isolated.command.indexOf(repositoryRoot));
  expect(index).toBeLessThan(isolated.command.indexOf(stage));
  const filesystem = statfsSync(scratch, { bigint: true });
  expect(isolated.scratch_storage.filesystem_type).toBe(String(filesystem.type));
  expect(BigInt(isolated.scratch_storage.available_bytes)).toBeGreaterThanOrEqual(2n * 1024n ** 3n);
  expect(isolated.scratch_storage.minimum_free_bytes).toBe(String(2n * 1024n ** 3n));
  const retained = path.join(scratch, 'unknown-receipt.json');
  const bytes = '{"status":"UNKNOWN","scope":"test-fixture-only"}\n';
  writeFileSync(retained, bytes, { flag: 'wx' });
  expect(readFileSync(retained, 'utf8')).toBe(bytes);
  rmSync(stage, { recursive: true });
});

const nativeTini = process.env.VIDA_QUALITY_TINI ?? Bun.which('tini');

test
  .skipIf(process.platform !== 'linux' || !Bun.which('bwrap') || !nativeTini)
  .each([0, 23, 'signal', 'timeout'] as const)(
  'campaign namespace init contains detached children and preserves %s outcome',
  async (outcome) => {
    const stage = temporary('contour-reaper-control-');
    let completed = false;

    try {
      const { result, childName } = await runDetached(stage, outcome, nativeTini!);
      expect(result.timedOut).toBe(outcome === 'timeout');

      if (outcome !== 'timeout') expect(result.exitCode).toBe(outcome === 'signal' ? 143 : outcome);
      expect(result.spawnError).toBeNull();
      expect(result.output_capture?.complete).toBe(true);
      expect(result.processCustody?.terminationObserved).toBe(true);
      expect(result.processCustody?.processGroupTerminationObserved).toBe(true);
      expect(JSON.parse(readFileSync(path.join(stage, 'stdout.log'), 'utf8'))).toEqual({
        init: 'tini',
        detached_ready: true,
        child_name: childName,
      });
      expect(observeDescendants(stage, childName)).toEqual([]);
      completed = true;
    } finally {
      if (completed) rmSync(stage, { recursive: true });
      else console.error('Namespace reaper fixture retained:', stage);
    }
  },
);

test('campaign can retain isolated scratch under an explicit external existing root', () => {
  const stage = temporary('contour-scratch-stage-');
  const retainedRoot = temporary('contour-retained-scratch-');
  const first = isolatedCommand(stage, mainArgs, tools, retainedRoot);
  const second = isolatedCommand(stage, mainArgs, tools, retainedRoot);
  expect(path.dirname(first.temporary)).toBe(retainedRoot);
  expect(path.dirname(second.temporary)).toBe(retainedRoot);
  expect(first.temporary).not.toBe(second.temporary);
  const scratchIndex = first.command.indexOf(path.join(first.temporary, 'scratch'));
  expect(first.command.slice(scratchIndex - 1, scratchIndex + 2)).toEqual([
    '--bind',
    path.join(first.temporary, 'scratch'),
    '/tmp',
  ]);
  expect(first.scratch_storage.filesystem_type).toBe(String(statfsSync(first.temporary, { bigint: true }).type));
  expect(BigInt(first.scratch_storage.available_bytes)).toBeGreaterThanOrEqual(2n * 1024n ** 3n);
  rmSync(stage, { recursive: true });
  rmSync(retainedRoot, { recursive: true });
});

test('campaign rejects invalid or package-contained retained scratch roots before allocating scratch', () => {
  const stage = temporary('contour-scratch-validation-');
  const external = temporary('contour-scratch-root-validation-');
  const escapedLink = path.join(external, 'package-link');
  const regularFile = path.join(external, 'regular-file');
  writeFileSync(regularFile, 'not a directory', { flag: 'wx' });
  linkFixturePath(escapedLink, packageRoot);

  for (const [root, reason] of [
    ['relative-scratch-root', /absolute directory/u],
    [path.join(external, 'missing'), /existing directory/u],
    [regularFile, /existing directory/u],
    [packageRoot, /resolve outside packages\/agent/u],
    [escapedLink, /resolve outside packages\/agent/u],
  ] as const) {
    expect(() => isolatedCommand(stage, mainArgs, tools, root)).toThrow(reason);
    expect(readdirSync(stage)).toEqual([]);
  }

  rmSync(stage, { recursive: true });
  rmSync(external, { recursive: true });
});

test('campaign rejects retained scratch inside Source, image, or dependencies before allocation', () => {
  const base = temporary('contour-retained-inputs-');
  const { stage, image, runtimeRoot, source, roots } = retainedInputs(base);
  const run = (root: string) => isolatedCommand(stage, ['--help'], tools, root, image, runtimeRoot);

  try {
    for (const root of roots) {
      const before = readdirSync(root).sort();
      expect(() => run(root)).toThrow('Retained scratch root overlaps an input directory');
      expect(readdirSync(root).sort()).toEqual(before);
      expect(readdirSync(stage)).toEqual([]);
    }

    const sourceBefore = readdirSync(source).sort();
    expect(path.dirname(run(base).temporary)).toBe(base);
    expect(readdirSync(source).sort()).toEqual(sourceBefore);
  } catch (error) {
    console.error('Retained failed scratch separation fixture:', base);
    throw error;
  }

  rmSync(base, { recursive: true });
});

test('campaign private scratch stays outside the copied package root', () => {
  const scratchRoot = campaignScratchDirectory('fixture-run', '001-lane-coverage');
  const relative = path.relative(packageRoot, scratchRoot);
  expect(relative.startsWith('..' + path.sep)).toBe(true);
});

test('campaign reports resource receipt failures and preserves both causes', () => {
  const primary = new Error('terminal publication failed');
  const receipt = Object.assign(new Error('disk full writing interruption receipt'), { code: 'ENOSPC' });
  const diagnostics: string[] = [];
  let observed: unknown;

  try {
    throwAfterCampaignReceiptFailure(primary, receipt, { source_commit: 'fixture-commit' }, (line) => {
      diagnostics.push(line);
    });
  } catch (error) {
    observed = error;
  }

  if (!(observed instanceof AggregateError)) throw new Error('Expected retained campaign and receipt failures');
  expect(observed.errors).toEqual([primary, receipt]);
  expect(JSON.parse(diagnostics[0]!)).toEqual({
    schema: 'VidaContourCampaignOutcome/v1',
    status: 'resource-incomplete',
    source_commit: 'fixture-commit',
    error: String(primary),
    receipt_error: String(receipt),
  });
});

test.each([
  ['campaign awaits diagnostic output and preserves all failures', 'output unavailable', true],
  [
    'campaign preserves thrown undefined when receipt and diagnostic reporting fail',
    'inherited stderr unavailable',
    false,
  ],
] as const)('%s', async (_title, message, asynchronous) => {
  const receipt = new Error('receipt unavailable');
  const diagnostic = new Error(message);
  const context = { source_commit: 'fixture-commit' };
  let observed: unknown;

  try {
    if (asynchronous)
      await reportCampaignReceiptFailure(undefined, receipt, context, async () => {
        throw diagnostic;
      });
    else
      throwAfterCampaignReceiptFailure(undefined, receipt, context, () => {
        throw diagnostic;
      });
  } catch (error) {
    observed = error;
  }

  if (!(observed instanceof AggregateError)) throw new Error('Expected all three retained failures');
  expect(observed.errors).toEqual([undefined, receipt, diagnostic]);
  expect(observed.cause).toBe(diagnostic);
});

test('campaign storage admission preserves the two GiB boundary', () => {
  const minimum = 2n * 1024n ** 3n;
  expect(campaignStorageAdmitted(minimum - 1n)).toBe(false);
  expect(campaignStorageAdmitted(minimum)).toBe(true);
  expect(campaignStorageAdmitted(minimum + 1n)).toBe(true);
});

test('campaign options require exactly one strict selection and reject malformed flags', () => {
  expect(campaignOptions(['--all'])).toEqual({ mode: 'all', plan: false, coverageOnly: false });
  expect(campaignOptions(['--unclosed', '--plan'])).toEqual({
    mode: 'unclosed',
    plan: true,
    coverageOnly: false,
  });
  expect(campaignOptions(['--all', '--coverage-only'])).toEqual({
    mode: 'all',
    plan: false,
    coverageOnly: true,
  });

  for (const args of [
    [],
    ['--all', '--unclosed'],
    ['--all', '--all'],
    ['--all', '--wat'],
    ['--plan'],
    ['--coverage-only'],
    ['--all', '--coverage-only', '--coverage-only'],
  ]) {
    expect(() => campaignOptions(args)).toThrow('Usage: bun run test:contours');
  }
});

test('campaign selection normalizes every active executable registry Source and preserves full test sets', () => {
  const registry = mutationPartitions();
  const selected = selectContourCampaign({ schema: 'VidaContourProgress/v1', attempts: [] }, 'all', 'fixture-commit');
  expect(selected.map((partition) => partition.name)).toEqual(
    registry.filter((partition) => partition.environment !== 'static').map((partition) => partition.name),
  );

  for (const partition of selected) {
    const normalized = campaignPartition(partition);
    expect(normalized.sources).toEqual(
      partition.sources ?? (partition.requiredReportedSource ? [partition.requiredReportedSource] : []),
    );
    expect(normalized.tests).toEqual(partition.tests);
    expect(normalized.sources?.length).toBeGreaterThan(0);
    expect(normalized.tests?.length).toBeGreaterThan(0);
  }

  const linux = campaignPartition(selected.find((partition) => partition.name === 'linux')!);
  expect(linux.sources).toEqual(['src/config/safe-repository-access.ts']);
  expect(linux.tests).toEqual(registry.find((partition) => partition.name === 'linux')?.tests);
});

test('coverage-only selection accepts only current accepted bound exact coverage', () => {
  const target = mutationPartitions().find((partition) => partition.environment !== 'static')!;

  const proof = acceptedCoverage(target);

  const included = (attempts: Parameters<typeof selectContourCampaign>[0]['attempts']) =>
    selectContourCampaign(
      { schema: 'VidaContourProgress/v1', attempts },
      'unclosed',
      'fixture-commit',
      'coverage-only',
    ).some((partition) => partition.name === target.name);

  expect(included([proof])).toBe(false);
  expect(included([{ ...proof, commit: 'historical-commit' }])).toBe(true);
  expect(included([{ ...proof, accepted: false }])).toBe(true);
  expect(included([{ ...proof, selection_complete: false }])).toBe(true);
  const unbound = { ...proof };
  delete unbound.coverage_binding;
  expect(included([unbound])).toBe(true);
  expect(included([{ ...proof, coverage: { ...proof.coverage!, branches: { covered: 0, total: 1 } } }])).toBe(true);
  expect(included([{ ...proof, coverage: { ...proof.coverage!, functions: { covered: 0, total: 0 } } }])).toBe(true);
  expect(
    selectContourCampaign({ schema: 'VidaContourProgress/v1', attempts: [proof] }, 'unclosed', 'fixture-commit').some(
      (partition) => partition.name === target.name,
    ),
  ).toBe(true);
});

const fullOrder = [
  'lane-a:coverage',
  'lane-a:frozen-crap',
  'lane-b:coverage',
  'lane-b:frozen-crap',
  'lane-a:mutation',
  'lane-b:mutation',
];

test('every contour completes coverage and frozen CRAP before any mutation begins', async () => {
  const result = await runCampaign('completed');
  expect(result.complete).toBe(true);
  expect(result.calls).toEqual(fullOrder);
  expect(result.recorded).toEqual(fullOrder.map((key) => key + ':completed'));
  expect(result.steps).toHaveLength(6);
});

test.each(['failed', 'gap', 'timeout'] as const)('coverage-only continues after settled %s', async (state) => {
  const result = await runCampaign(state, true);
  expect(result.complete).toBe(true);
  expect(result.calls).toEqual(['lane-a:coverage', 'lane-b:coverage']);
  expect(result.recorded).toEqual(['lane-a:coverage:' + state, 'lane-b:coverage:completed']);
  expect(result.steps.map((step) => step.outcome.state)).toEqual([state, 'completed']);
});

test.each(['unknown', 'resource'] as const)('coverage-only %s fences the next contour', async (state) => {
  const result = await runCampaign(state, true);
  expect(result.complete).toBe(false);
  expect(result.calls).toEqual(['lane-a:coverage']);
  expect(result.recorded).toEqual(['lane-a:coverage:' + state]);
  expect(result.steps.map((step) => step.outcome.state)).toEqual([state]);
});

test('settled known failures, gaps and timeouts preserve remaining independent lanes', async () => {
  for (const state of ['failed', 'gap', 'timeout'] as const) {
    const result = await runCampaign(state);
    expect(result.complete).toBe(true);
    expect(result.calls).toEqual(fullOrder.filter((key) => key !== 'lane-a:frozen-crap'));
    expect(result.recorded).toEqual([
      'lane-a:coverage:' + state,
      'lane-a:frozen-crap:gap',
      ...fullOrder.slice(2).map((key) => key + ':completed'),
    ]);
    expect(result.steps.map((step) => step.outcome.state)).toEqual([
      state,
      'gap',
      'completed',
      'completed',
      'completed',
      'completed',
    ]);
    expect(result.steps[1]?.outcome).toEqual({
      state: 'gap',
      detail: 'Same-campaign coverage did not complete at exact maximum; no CRAP producer launched.',
    });
  }
});

test.each(['unknown', 'resource'] as const)('%s records the outcome and fences every successor', async (state) => {
  const result = await runCampaign(state);
  expect(result.complete).toBe(false);
  expect(result.calls).toEqual(['lane-a:coverage']);
  expect(result.recorded).toEqual(['lane-a:coverage:' + state]);
  expect(result.steps.map((step) => step.outcome.state)).toEqual([state]);
});

test('process timeout, output gap and raw mutation evidence stay distinct from custody', () => {
  expect(campaignProcessState(processResult())).toBe('completed');
  expect(campaignProcessState(processResult({ timedOut: true }))).toBe('timeout');
  expect(campaignProcessState(processResult({ output_capture: { complete: false } }))).toBe('failed');

  for (const stream of ['stdout', 'stderr'] as const) {
    const result = processResult();
    const capture = result.output_capture;

    if (!capture?.complete) throw new Error('Fixture requires complete capture.');
    capture[stream].truncated = true;
    expect(campaignProcessState(result)).toBe('failed');
  }

  expect(campaignProcessState(processResult({ exitCode: 1 }))).toBe('failed');
  expect(campaignProcessState(processResult({ processCustody: null }))).toBe('unknown');
  const custody = processResult().processCustody!;

  for (const key of ['terminationObserved', 'processGroupTerminationObserved'] as const) {
    const missing = { ...custody, [key]: false };
    expect(campaignProcessState(processResult({ processCustody: missing }))).toBe('unknown');
  }
});
