import { expect } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contourStagePublicationFailure, retainContourStageResourceRefusal } from '../../tooling/contour-stage.ts';
import { runContourProgressWithNative } from '../../tooling/contour-progress-cli.ts';
import { contourAttempts, mergeContourProgress } from '../../tooling/contour-progress.ts';
import { CampaignResourceError } from '../../tooling/contour-campaign.ts';
import type { MutationProcessResult } from '../../tooling/mutation-evidence.ts';
import { expectRejection, rejectionReason } from './expect-rejection.ts';
import { terminal } from './contour-stage-fixture.ts';

function prelaunchFixture(root: string) {
  const stage = path.join(root, 'contour-stage-refusal_1');
  const output = path.join(root, 'published');
  mkdirSync(stage);

  const request = {
    commit: 'a'.repeat(40),
    boot: 'observed-boot',
    contour: 'main-host',
    lane: 'mutation' as const,
    output,
    timeout_ms: 930000,
    args: ['tooling/mutation-batch-pilot.ts', '--contour', 'main-host'],
  };

  const refusal = {
    schema: 'VidaContourStagePrelaunchResourceRefusal/v1',
    run_id: path.basename(stage),
    directory: stage,
    source_commit: request.commit,
    boot: request.boot,
    contour: request.contour,
    lane: request.lane,
    phase: 'prelaunch',
    launched: false,
    status: 'resource-refused',
    error: 'Campaign requires at least 2 GiB free.',
    resource_path: stage,
    available_bytes: '2104078336',
    minimum_free_bytes: '2147483648',
  };

  const file = path.join(stage, 'prelaunch-resource-refusal.json');
  writeFileSync(path.join(stage, 'request.json'), JSON.stringify(request));

  return { root, stage, output, request, refusal, file };
}

function snapshotAt(output: string) {
  const bytes: unknown = JSON.parse(readFileSync(path.join(output, 'CONTOUR-STATUS.json'), 'utf8'));

  return mergeContourProgress(bytes, []);
}

function project(root: string, output: string, commit: string, file: string) {
  return runContourProgressWithNative(['--output', output, '--commit', commit, '--stage-outcome', file], root);
}

function checkProjection(output: string, identity: { producer_schema: string } | { run_id: string; artifact: string }) {
  const snapshot = snapshotAt(output);
  const prelaunch = 'producer_schema' in identity;
  const status = prelaunch ? 'mutation/prelaunch-resource-refused' : 'mutation/failed/unknown-or-partial';
  const fields = prelaunch ? { ...identity, selected_tests: [], selection_complete: false } : identity;
  expect(snapshot.attempts).toHaveLength(1);
  expect(snapshot.attempts[0]).toMatchObject({
    ...fields,
    lane: 'stage-outcome',
    status,
    accepted: false,
    coverage: null,
    max_cc: null,
    max_entry_crap: null,
    killed: null,
    mutants: null,
    sources: [],
    tests: [],
    tools: [],
    closure: [],
  });
  expect(readFileSync(path.join(output, 'CONTOUR-STATUS.md'), 'utf8')).toContain(status);

  const specific = prelaunch
    ? [
        { confirmed_killed: 1 },
        { killed: 1, mutants: 1 },
        { status: 'mutation/completed/unknown-or-partial' },
        { producer_schema: 'VidaContourStagePublicationError/v1' },
      ]
    : [{ confirmed_killed: 2 }, { mutants: 5 }];

  for (const promotion of [{ accepted: true }, { selection_complete: true }, { lane: 'mutation' }, ...specific])
    expect(() =>
      mergeContourProgress({ schema: snapshot.schema, attempts: [{ ...snapshot.attempts[0], ...promotion }] }, []),
    ).toThrow();
}

export async function checkRefusal(root: string) {
  const { stage, output, request, refusal, file } = prelaunchFixture(root);
  const run = () => project(root, output, request.commit, file);
  writeFileSync(file, JSON.stringify(refusal));
  await run();
  checkProjection(output, { producer_schema: refusal.schema });

  for (const patch of [
    { source_commit: 'b'.repeat(40) },
    { run_id: 'contour-stage-foreign' },
    { directory: root },
    { boot: 'other-boot' },
    { contour: 'bun-governance-and-public-contracts' },
    { lane: 'coverage' },
    { resource_path: 'relative' },
  ]) {
    writeFileSync(file, JSON.stringify({ ...refusal, ...patch }));
    await expectRejection(run(), /retained request/u);
  }

  writeFileSync(file, JSON.stringify(refusal));

  for (const terminalFile of ['launch.json', 'execution.json']) {
    writeFileSync(path.join(stage, terminalFile), '{}');
    await expectRejection(run(), /includes a launch/u);
    rmSync(path.join(stage, terminalFile));
  }
}

export function checkSchema(root: string) {
  const { request, refusal, file } = prelaunchFixture(root);
  const receipt = { artifact: file, commit: request.commit, recorded_at: new Date().toISOString() };

  for (const available_bytes of [null, '0', '2147483647'])
    expect(contourAttempts({ ...refusal, available_bytes }, receipt)[0]?.accepted).toBe(false);

  for (const patch of [
    { launched: true },
    { phase: 'execution' },
    { status: 'PASS' },
    { available_bytes: '2147483648' },
    { available_bytes: '-1' },
    { available_bytes: '01' },
    { available_bytes: '1.5' },
    { available_bytes: 1 },
    { available_bytes: undefined },
    { minimum_free_bytes: '1' },
    { minimum_free_bytes: undefined },
    { pid: 123 },
    { result: {} },
    { group_closed: true },
    { capture_complete: true },
    { contour: 'foreign-contour' },
    { source_commit: 'b'.repeat(40) },
  ])
    expect(() => contourAttempts({ ...refusal, ...patch }, receipt)).toThrow();
}

export async function checkOwner(root: string) {
  const { stage, output, request, file } = prelaunchFixture(root);
  const error = new CampaignResourceError(stage, null);
  expect(await rejectionReason(retainContourStageResourceRefusal(error, stage, request, root))).toBe(error);
  const retained: unknown = JSON.parse(readFileSync(file, 'utf8'));
  expect(retained).toMatchObject({
    available_bytes: null,
    resource_path: stage,
    error: String(error),
    launched: false,
  });
  expect(existsSync(path.join(stage, 'launch.json'))).toBe(false);
  expect(existsSync(path.join(stage, 'execution.json'))).toBe(false);

  const snapshot = snapshotAt(output);
  expect(snapshot.attempts[0]).toMatchObject({ status: 'mutation/prelaunch-resource-refused', accepted: false });
}

export async function checkPrimaryFailure(root: string) {
  const { stage, output, request, file } = prelaunchFixture(root);
  const error = new CampaignResourceError(path.join(stage, 'scratch-observation'), '0');
  const unrelated = new Error('Unrelated configuration failure');
  expect(await rejectionReason(retainContourStageResourceRefusal(unrelated, stage, request, root))).toBe(unrelated);
  expect(existsSync(file)).toBe(false);
  writeFileSync(output, 'blocked projection');

  async function aggregate() {
    const failure = await rejectionReason(retainContourStageResourceRefusal(error, stage, request, root));
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw failure;
    expect(failure.errors[0]).toBe(error);

    return failure;
  }

  const projection = await aggregate();
  expect(projection.cause).toBe(error);
  expect(projection.errors).toHaveLength(2);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
    resource_path: error.observedPath,
    available_bytes: '0',
  });
  const original = readFileSync(file, 'utf8');

  const receipt = await aggregate();
  expect(receipt.errors[1]).toHaveProperty('code', 'EEXIST');
  expect(readFileSync(file, 'utf8')).toBe(original);
}

function failedStage(root: string) {
  const stage = path.join(root, 'contour-stage-fixture_1');
  const output = path.join(root, 'published');
  mkdirSync(stage);
  const result = { ...terminal(), exitCode: 1 };
  const stderrFile = path.join(stage, 'stderr.log');
  writeFileSync(stderrFile, 'native producer failure\n');
  const publicationCause = new Error('report publication failed');
  const attributedError = contourStagePublicationFailure(result, stderrFile, publicationCause);
  expect(attributedError).toBeInstanceOf(Error);

  if (!(attributedError instanceof Error)) throw new Error('Expected an attributed Error.');

  const launch = {
    commit: 'fixture-commit',
    boot: 'boot-id',
    contour: 'main-host',
    lane: 'mutation',
    output,
    timeout_ms: 10,
  };

  const execution = {
    ...launch,
    result,
    elapsed_ms: 5,
    boot_after: 'boot-id',
    commit_after: 'fixture-commit',
    tracked_status_after: '',
  };

  const diagnostic = {
    schema: 'VidaContourStageOutcome/v1',
    directory: stage,
    contour: 'main-host',
    lane: 'mutation',
    process: 'failed',
    elapsed_ms: 5,
    exit_code: 1,
    signal: null,
    timed_out: false,
    spawn_error: null,
    capture_complete: true,
    group_closed: true,
    boot_unchanged: true,
    commit_unchanged: true,
    clean_inputs: true,
    mutation: {
      qualification: 'diagnostic-only',
      run_id: 'raw-run',
      totals: { generated: 5, attempted: 4, killed: 2, survived: 1, unknown: 1, unattempted: 1 },
    },
    publication: 'unknown-or-partial',
    error: attributedError.message,
  };

  const failure = {
    schema: 'VidaContourStagePublicationError/v1',
    run_id: path.basename(stage),
    error: diagnostic.error,
    status: 'unknown-or-partial',
    source_commit: 'fixture-commit',
    diagnostic,
  };

  writeFileSync(path.join(stage, 'launch.json'), JSON.stringify(launch));
  writeFileSync(path.join(stage, 'execution.json'), JSON.stringify(execution));
  writeFileSync(path.join(stage, 'publication-error.json'), JSON.stringify(failure));

  return { stage, output, result, stderrFile, publicationCause, execution, diagnostic, failure };
}

export async function checkFailedStage(root: string) {
  const { stage, output, result, stderrFile, publicationCause, execution, diagnostic, failure } = failedStage(root);
  const file = path.join(stage, 'publication-error.json');
  const run = (to = output) => project(root, to, 'fixture-commit', file);
  const retainedFailure: unknown = JSON.parse(readFileSync(file, 'utf8'));
  expect(retainedFailure).toEqual(failure);
  expect(failure.error).toContain('Campaign process failed');
  expect(failure.error).toContain('exit_code=1');
  expect(failure.error).toContain(stderrFile);
  expect(failure.error).toContain(publicationCause.message);

  await run();
  checkProjection(output, { run_id: path.basename(stage), artifact: file });
  const legacyOutput = path.join(root, 'legacy-published');
  writeFileSync(
    file,
    JSON.stringify({
      error: failure.error,
      status: failure.status,
      source_commit: failure.source_commit,
      diagnostic,
    }),
  );

  await run(legacyOutput);
  expect(readFileSync(path.join(legacyOutput, 'CONTOUR-STATUS.md'), 'utf8')).toContain(
    'mutation/failed/unknown-or-partial',
  );
  expect(() =>
    contourAttempts(
      { ...failure, status: 'PASS', diagnostic: { ...diagnostic, publication: 'PASS' } },
      {
        artifact: file,
        commit: 'fixture-commit',
        recorded_at: new Date().toISOString(),
      },
    ),
  ).toThrow();
  const mismatch = { ...diagnostic, contour: 'other-contour' };
  writeFileSync(file, JSON.stringify({ ...failure, diagnostic: mismatch }));

  await expectRejection(run(), /scope or terminal custody/u);

  const variants: { name: string; result: MutationProcessResult; process: string }[] = [
    {
      name: 'spawn-without-capture',
      result: { exitCode: null, signal: null, spawnError: 'ENOENT', timedOut: false, processCustody: null },
      process: 'unknown',
    },
    { name: 'timeout', result: { ...result, exitCode: null, signal: 'SIGKILL', timedOut: true }, process: 'timeout' },
    { name: 'sigkill', result: { ...result, exitCode: null, signal: 'SIGKILL' }, process: 'failed' },
    { name: 'partial-capture', result: { ...result, output_capture: { complete: false } }, process: 'failed' },
  ];

  for (const variant of variants) {
    const partial = {
      ...diagnostic,
      process: variant.process,
      exit_code: variant.result.exitCode,
      signal: variant.result.signal,
      timed_out: variant.result.timedOut,
      spawn_error: variant.result.spawnError,
      capture_complete: variant.result.output_capture?.complete === true,
      group_closed: variant.result.processCustody?.processGroupTerminationObserved === true,
    };

    writeFileSync(path.join(stage, 'execution.json'), JSON.stringify({ ...execution, result: variant.result }));
    writeFileSync(file, JSON.stringify({ ...failure, diagnostic: partial }));
    const variantOutput = path.join(root, variant.name);

    await run(variantOutput);
    const observed = snapshotAt(variantOutput).attempts[0];
    expect(observed).toMatchObject({
      status: `mutation/${variant.process}/unknown-or-partial`,
      accepted: false,
      coverage: null,
      killed: null,
      mutants: null,
    });
  }
}
