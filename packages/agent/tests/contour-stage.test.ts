import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  contourStageOutput,
  contourStagePublicationAdmitted as admitted,
  contourStageReportArguments as route,
  contourStageDiagnostic as diagnose,
  contourStagePublicationFailure,
  classifyTrustedCoverageSelectionCandidate as classify,
  trustedCoverageCommandMode,
  stageTini,
  assertTrustedFreshDirectories,
} from '../tooling/contour-stage.ts';
import { contourStageInputOutcome } from '../tooling/contour-progress.ts';
import { campaignImageSelection } from '../tooling/contour-campaign.ts';
import { runContourProgressWithNative, writeContourOutput } from '../tooling/contour-progress-cli.ts';
import { linkFixturePath } from '../tooling/admission-gate-fixture.js';
import { expectRejection } from './helpers/expect-rejection.ts';
import {
  withStage,
  checkCacheReceipt,
  checkFocusedCoverage,
  rejectedStage,
  terminal,
  trustedRequest,
} from './helpers/contour-stage-fixture.ts';
import * as projection from './helpers/contour-stage-projection.ts';

test('isolated stages prefer explicit Tini and require a fallback on PATH', () => {
  const missing = () => null;
  expect(stageTini('isolated', '/custom/tini', missing)).toBe('/custom/tini');
  expect(stageTini('isolated', null, () => '/bin/tini')).toBe('/bin/tini');
  expect(() => stageTini('isolated', null, missing)).toThrow(/VIDA_QUALITY_TINI/u);
  expect(stageTini('trusted-coverage', null, missing)).toBe('tini');
});

test('contour output awaits its writer and rejects short or failed writes', async () => {
  let finished = false;
  await writeContourOutput('stdout', 'é', async (_stream, text) => {
    await Promise.resolve();
    finished = true;

    return Buffer.byteLength(text);
  });
  expect(finished).toBe(true);
  await expectRejection(
    writeContourOutput('stdout', 'é', async () => 1),
    /Incomplete contour stdout output/u,
  );
  await expectRejection(
    writeContourOutput('stderr', 'x', async () => {
      throw new Error('write failed');
    }),
    /write failed/u,
  );
});

test('published snapshot remains marked published when its diagnostic output fails', () =>
  withStage('contour-publication-output', async (root) => {
    const output = path.join(root, 'output');
    mkdirSync(output);
    let published = false;
    await expectRejection(
      runContourProgressWithNative(['--output', output], root, {
        onPublished: () => {
          published = true;
        },
        writeOutput: async () => {
          throw new Error('diagnostic output failed');
        },
      }),
      /diagnostic output failed/u,
    );
    expect(published).toBe(true);
    expect(existsSync(path.join(output, 'CONTOUR-STATUS.json'))).toBe(true);
    expect(existsSync(path.join(output, 'CONTOUR-STATUS.md'))).toBe(true);
  }));

function checkFresh(root: string) {
  const directories = ['output', 'coverage', 'temporary'].map((name) => path.join(root, name));

  for (const directory of directories) mkdirSync(directory);
  assertTrustedFreshDirectories(directories);
  writeFileSync(path.join(directories[1]!, 'old-run'), 'retained');
  expect(() => assertTrustedFreshDirectories(directories)).toThrow(/fresh and empty/u);
}

function checkCanonical(root: string) {
  const repository = path.join(root, 'measured');
  const output = path.join(root, 'canonical');
  mkdirSync(path.join(repository, 'nested'), { recursive: true });
  mkdirSync(output);
  const alias = path.join(root, 'alias');
  linkFixturePath(alias, repository);
  expect(contourStageOutput(repository, output)).toBe(output);

  for (const denied of [repository, path.join(repository, 'nested'), alias, path.join(alias, 'nested'), 'relative'])
    expect(() => contourStageOutput(repository, denied)).toThrow();
}

test.each([
  ['cache routing receipt binds the native refusal to the selected Source', 'contour-cache-receipt', checkCacheReceipt],
  [
    'stage rejects stale, foreign and mismatched focused coverage before routing',
    'contour-report-binding',
    checkFocusedCoverage,
  ],
  ['trusted stage requires fresh owned output and writable image directories', 'trusted-fresh', checkFresh],
  [
    'canonical output cannot write through direct or nested symlinks into the measured checkout',
    'contour-output-alias',
    checkCanonical,
  ],
] as const)('%s', (_case, prefix, check) => withStage(prefix, check));

test('trusted coverage candidate binds the declared contour and refuses altered inputs', () => {
  const request = trustedRequest();
  const { selection } = request;
  const captured = campaignImageSelection({ ...selection, name: selection.contour });
  expect(classify({ ...request, selection: captured })).toEqual(classify(request));
  expect(classify({ ...request, selection: { ...captured, sources: captured.sources.slice(1) } }).kind).toBe('refused');
  expect(classify(request)).toEqual({
    kind: 'candidate',
    qualified: false,
    binding: {
      image_manifest_sha256: request.image_manifest_sha256,
      source_fingerprint: request.source_fingerprint,
      test_fingerprint: request.test_fingerprint,
      tool_fingerprint: request.tool_fingerprint,
    },
  });
  expect(trustedCoverageCommandMode(classify(request), false)).toBe('trusted-coverage');
  expect(trustedCoverageCommandMode(classify(request), true)).toBe('isolated');
  expect(trustedCoverageCommandMode(classify({ ...request, lane: 'mutation' }), false)).toBe('isolated');

  for (const invalid of [
    { ...request, lane: 'mutation' },
    { ...request, override: '--unreviewed' },
    { ...request, command: { toJSON: () => request.command } },
    { ...request, command: [1n] },
    { ...request, command: [request.command[0], request.command[1], 1n] },
    { ...request, command: ['other.ts', ...request.command.slice(1)] },
    { ...request, command: [request.command[0], '--other', request.command[2]] },
    { ...request, command: [...request.command.slice(0, 2), 'other-contour'] },
    { ...request, command: [...request.command, '--override'] },
    { ...request, selection: { ...selection, tests: [selection.tests[0]] } },
    { ...request, selection: { ...selection, sources: ['bin/run.ts'] } },
    { ...request, selection: { ...selection, sources: ['bin/init.ts'] } },
    { ...request, selection: { ...selection, tests: [...selection.tests, selection.tests[0]] } },
    { ...request, selection: { ...selection, injected_override: true } },
    { ...request, selection: { ...selection, mode: 'published-baseline-bun-native' } },
    { ...request, image_manifest_sha256: 'invalid' },
    { ...request, test_fingerprint: '' },
  ])
    expect(classify(invalid)).toMatchObject({ kind: 'refused', qualified: false });
});

test.each([
  ['installer isolated workers', 'bun-cli-installer', ['--isolated-workers'], 'require a reviewed contour'],
  ['empty diagnostic ID', 'bun-cli-installer', ['--diagnostic-mutant-ids', ''], 'unique nonempty tokens'],
  ['duplicate diagnostic IDs', 'bun-cli-installer', ['--diagnostic-mutant-ids', '1,1'], 'unique nonempty tokens'],
  ['oversized diagnostic batch', 'bun-cli-installer', ['--diagnostic-batch-size', '129'], 'bounds must be integers'],
  ['full Host plan', 'bun-host-state', [], 'missing-image.json'],
  ['serial installer', 'bun-cli-installer', [], 'missing-image.json'],
  [
    'reviewed two workers',
    'bun-runtime-initialization',
    ['--isolated-workers', '--workers', '2'],
    'missing-image.json',
  ],
] as const)('mutation stage validates %s before opening an image', (_case, contour, flags, diagnostic) =>
  withStage('contour-mutation-preflight', async (root) => {
    const output = path.join(root, 'output');
    const manifest = path.join(root, 'missing-image.json');
    const snapshot = path.join(output, 'CONTOUR-STATUS.json');
    const bytes = JSON.stringify({ schema: 'VidaContourProgress/v1', attempts: [] });
    mkdirSync(output);
    writeFileSync(snapshot, bytes);

    const { stderr, stdout } = await rejectedStage(root, output, contour, 'mutation', { manifest, flags });
    expect(stderr).toContain(diagnostic);

    if (diagnostic !== 'missing-image.json') expect(stderr).not.toContain(manifest);
    expect(stdout).toBe('');
    expect(readFileSync(snapshot, 'utf8')).toBe(bytes);
    expect(existsSync(path.join(output, 'CONTOUR-STATUS.md'))).toBe(false);
  }),
);

test('trusted stage rejects an explicit image manifest before reading or launching it', () =>
  withStage('contour-trusted-reuse', async (root) => {
    const output = path.join(root, 'output');
    mkdirSync(output);

    const { stderr, stdout } = await rejectedStage(root, output, 'bun-cli-run', 'coverage', {
      manifest: path.join(root, 'old-image.json'),
    });

    expect(stderr).toContain('requires a fresh image');
    expect(stdout).not.toContain('VidaContourStageLocation');
  }));

test.each(['canonical', 'explicit'])('stage rejects an invalid %s snapshot before opening an execution image', (mode) =>
  withStage('contour-snapshot-preflight', async (root) => {
    const output = path.join(root, 'published');
    mkdirSync(output);
    const bytes = JSON.stringify({ schema: 'VidaContourProgress/v1', attempts: 'invalid' });
    const snapshot = mode === 'canonical' ? path.join(output, 'CONTOUR-STATUS.json') : path.join(root, 'prior.json');
    writeFileSync(snapshot, bytes);

    const flags = mode === 'explicit' ? ['--snapshot', snapshot] : [];

    const { stdout, stderr } = await rejectedStage(root, output, 'bun-session-handoff-v2', 'coverage', {
      manifest: path.join(root, 'missing-image.json'),
      flags,
    });

    expect(stderr).toContain('Invalid contour snapshot');
    expect(stderr).not.toContain('missing-image.json');
    expect(stdout).not.toContain('VidaContourStageLocation');
    expect(readFileSync(snapshot, 'utf8')).toBe(bytes);
  }),
);

test.each([
  ['missing formation', false, false],
  ['file formation', true, false],
  ['missing reuse', false, true],
  ['file reuse', true, true],
] as const)('stage rejects %s output before accessing SDK or image inputs', (_name, fileOutput, reuse) =>
  withStage('contour-output-preflight', async (root) => {
    const output = path.join(root, 'invalid-output');
    const manifest = path.join(root, 'must-not-read-image.json');

    if (fileOutput) writeFileSync(output, 'not a directory\n');

    const { stdout, stderr } = await rejectedStage(root, output, 'bun-host-state', 'coverage', {
      manifest: reuse ? manifest : undefined,
      ownedProcessGroup: false,
    });

    expect(stderr).toContain(fileOutput ? 'Canonical output must be an existing directory.' : output);
    expect(stderr).not.toContain(manifest);
    expect(stdout).toBe('');

    if (fileOutput) expect(readFileSync(output, 'utf8')).toBe('not a directory\n');
    else expect(existsSync(output)).toBe(false);
  }),
);

test('image outcomes separate captured inputs from legacy live Git claims', () => {
  const image = {
    schema: 'VidaQualityExecutionImage/v1',
    source_commit: 'a'.repeat(40),
    manifest_sha256: 'b'.repeat(64),
  };

  const value = {
    schema: 'VidaContourStageOutcome/v2',
    source_commit: image.source_commit,
    execution_image: image,
    image_inputs_unchanged: true,
  };

  expect(contourStageInputOutcome(value)).toBe(true);
  expect(contourStageInputOutcome({ ...value, image_inputs_unchanged: false })).toBe(true);
  expect(contourStageInputOutcome({ ...value, commit_unchanged: true })).toBe(false);
  expect(contourStageInputOutcome({ ...value, clean_inputs: true })).toBe(false);
  expect(contourStageInputOutcome({ ...value, source_commit: 'different' })).toBe(false);
  expect(contourStageInputOutcome({ ...value, execution_image: { ...image, manifest_sha256: 'invalid' } })).toBe(false);
  expect(contourStageInputOutcome({ ...value, schema: 'VidaContourStageOutcome/v1' })).toBe(false);
});

test.each([
  ['prelaunch resource refusal projects without fabricated terminal custody', projection.checkRefusal],
  [
    'prelaunch resource schema rejects successful capacity, process claims and noncanonical bytes',
    projection.checkSchema,
  ],
  ['resource refusal owner retains and projects the original error before rejecting', projection.checkOwner],
  ['resource refusal keeps primary errors when receipt or projection fails', projection.checkPrimaryFailure],
] as const)('%s', (_case, check) => withStage('contour-prelaunch-refusal', check));

test('failed-stage outcome import binds retained custody and cannot promote diagnostic counters', () =>
  withStage('contour-stage-outcome', projection.checkFailedStage));

test('failed process attribution retains publication errors and native observations', () => {
  const publicationError = new Error('Stage must produce exactly one attributable report location.');
  const stderrFile = '/retained/stage/stderr.log';
  const failed = { ...terminal(), exitCode: 1 };

  for (const [result, messages] of [
    [
      failed,
      [
        'Campaign process failed',
        'signal=null',
        'timed_out=false',
        'spawn_error=null',
        stderrFile,
        publicationError.message,
      ],
    ],
    [
      { ...failed, processCustody: null, timedOut: true, signal: 'SIGKILL' },
      ['Campaign process unknown', 'signal="SIGKILL"', 'timed_out=true'],
    ],
  ] as const) {
    const attributed = contourStagePublicationFailure(result, stderrFile, publicationError);
    expect(attributed).toBeInstanceOf(Error);

    if (!(attributed instanceof Error)) throw new Error('Expected an attributed Error.');
    expect(attributed.cause).toBe(publicationError);
    expect(attributed.message).toContain('exit_code=1');

    for (const message of messages) expect(attributed.message).toContain(message);
  }

  const completedError = new Error('Completed producer report failure.');
  expect(contourStagePublicationFailure(terminal(), stderrFile, completedError)).toBe(completedError);
  expect(contourStagePublicationFailure(terminal(), stderrFile, 'completed report failure')).toBe(
    'completed report failure',
  );

  const hostileError = {
    toString() {
      throw new Error('Publication error formatting failed.');
    },
  };

  expect(() => contourStagePublicationFailure(failed, stderrFile, hostileError)).toThrow(
    'Publication error formatting failed.',
  );
});

const coverage = '/retained/coverage.json';
const frozen = '/retained/frozen.json';

const coverageLocation = (report: string) =>
  JSON.stringify({ schema: 'VidaBunFocusedCoverageDiagnosticLocation/v1', report });

const frozenLocation = (schema: string, report = frozen) =>
  JSON.stringify({ schema, status: 'scoped-proof-pass', report });

const nativeLocation = (directory: string, report: string) => ({
  schema: 'CandidateNativeMutationReportLocation/v1',
  directory,
  report,
});

const reportFile = 'native-partition-report.json';

test('one terminal structured location routes through the existing report owner', () => {
  expect(route('coverage', 'diagnostic log\n' + coverageLocation(coverage))).toEqual(['--coverage-run', coverage]);
  expect(route('frozen-crap', frozenLocation('VidaScopedCrapBudgetReport/v4'), coverage)).toEqual([
    '--coverage-run',
    coverage,
    '--report',
    frozen,
  ]);
  const directory = '/retained/native';
  expect(route('mutation', JSON.stringify(nativeLocation(directory, reportFile)))).toEqual([
    '--native-report',
    path.join(directory, reportFile),
  ]);
});

test('data-only applicability has a distinct paired stage and cannot route as numeric frozen CRAP', () => {
  const line = JSON.stringify({
    schema: 'VidaScopedCrapApplicabilityNA/v1',
    status: 'reviewed-not-applicable',
    report: '/synthetic-unit/applicability.json',
  });

  expect(route('crap-applicability', line, '/synthetic-unit/coverage.json')).toEqual([
    '--coverage-run',
    '/synthetic-unit/coverage.json',
    '--report',
    '/synthetic-unit/applicability.json',
  ]);
  expect(() => route('frozen-crap', line, '/synthetic-unit/coverage.json')).toThrow();
  expect(() => route('crap-applicability', line)).toThrow();

  expect(() =>
    route(
      'crap-applicability',
      frozenLocation('VidaScopedCrapBudgetReport/v3', '/synthetic-unit/frozen.json'),
      '/synthetic-unit/coverage.json',
    ),
  ).toThrow();
});

test('frozen publication cannot omit the paired coverage input or accept a foreign schema marker', () => {
  const stdout = frozenLocation('VidaScopedCrapBudgetReport/v3');
  expect(() => route('frozen-crap', stdout)).toThrow('input coverage');
  expect(() => route('frozen-crap', stdout, 'relative')).toThrow('input coverage');
  expect(() => route('frozen-crap', frozenLocation('foreign'), coverage)).toThrow();
});

test('partial mutation counters and foreign or ambiguous locations never become report arguments', () => {
  for (const value of [
    { schema: 'MutationBatchPilotSummary/v2', totals: { killed: 606, survived: 4, unattempted: 70 } },

    nativeLocation('relative', reportFile),
    nativeLocation('/retained', '../foreign.json'),
  ])
    expect(() => route('mutation', JSON.stringify(value))).toThrow();
  const location = coverageLocation(coverage);
  expect(() => route('coverage', location + '\n' + location)).toThrow('exactly one');
  expect(() => route('coverage', coverageLocation('relative.json'))).toThrow('absolute');
  expect(() => route('coverage', '{broken')).toThrow();
});

test('terminal mutation diagnostics expose incomplete counters without granting report authority', () => {
  const totals = { generated: 7, attempted: 5, killed: 3, survived: 1, unknown: 1, unattempted: 2 };
  const summary = { schema: 'MutationBatchPilotSummary/v2', binding: { run_id: 'retained-run' }, totals };
  const stdout = 'ordinary diagnostic\n' + JSON.stringify(summary);
  expect(diagnose(stdout)).toEqual({
    mutation: { qualification: 'diagnostic-only', run_id: 'retained-run', totals },
  });
  expect(() => route('mutation', stdout)).toThrow('exactly one');
  expect(diagnose(JSON.stringify({ schema: 'MutationBatchPilotProgress/v1', totals }))).toEqual({});
  expect(() => diagnose(stdout + '\n' + JSON.stringify(summary))).toThrow('Ambiguous');

  for (const replacement of [
    undefined,
    { ...totals, killed: -1 },
    { ...totals, killed: 1.5 },
    { ...totals, generated: 8 },
    { ...totals, attempted: 6 },
  ])
    expect(() => diagnose(JSON.stringify({ ...summary, totals: replacement }))).toThrow();
  expect(() => diagnose(JSON.stringify({ ...summary, binding: {} }))).toThrow();
  expect(() => diagnose('{broken')).toThrow();

  const allKilled = JSON.stringify({
    ...summary,
    totals: { generated: 7, attempted: 7, killed: 7, survived: 0, unknown: 0, unattempted: 0 },
  });

  expect(diagnose(allKilled)).toHaveProperty('mutation.qualification', 'diagnostic-only');
  expect(() => route('mutation', allKilled)).toThrow('exactly one');
});

const paired = ['frozen-crap', 'mutation', 'crap-applicability'] as const;

test('observed failed or timed-out coverage may preserve its paired outcome without admitting native mutation', () => {
  for (const lane of paired) expect(admitted(terminal(), lane)).toBe(true);

  for (const patch of [{ exitCode: 1 }, { timedOut: true }, { signal: 'SIGKILL' as const }, { spawnError: 'failed' }]) {
    const result = { ...terminal(), ...patch };
    expect(admitted(result, 'coverage')).toBe(true);

    for (const lane of paired) expect(admitted(result, lane)).toBe(false);
  }
});

test('missing descendant closure or incomplete capture fences every publication lane', () => {
  const missingGroup = terminal();
  missingGroup.processCustody!.processGroupTerminationObserved = false;
  const missingChild = terminal();
  missingChild.processCustody!.terminationObserved = false;
  const truncated = terminal();

  if (truncated.output_capture?.complete) truncated.output_capture.stderr.truncated = true;
  const missingCapture = terminal();
  delete missingCapture.output_capture;

  for (const result of [
    missingGroup,
    missingChild,
    truncated,
    { ...terminal(), processCustody: null },
    missingCapture,
    { ...terminal(), output_capture: { complete: false as const } },
  ]) {
    for (const lane of ['coverage', ...paired] as const) expect(admitted(result, lane)).toBe(false);
  }
});
