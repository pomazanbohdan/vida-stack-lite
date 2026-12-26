import { expect } from 'bun:test';
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  assertCacheRoutingReceipt,
  assertStageCoverageReport,
  priorCoverageRuns,
} from '../../tooling/contour-stage.ts';
import { executeMutationCommand, type MutationProcessResult } from '../../tooling/mutation-evidence.ts';
import { mutationPartitionSources, mutationPartitions } from '../../tooling/mutation-partitions.ts';
import { linkFixtureFile, linkFixturePath } from '../../tooling/admission-gate-fixture.js';

export async function withStage(prefix: string, run: (root: string) => void | Promise<void>) {
  const root = mkdtempSync(path.join(tmpdir(), prefix + '-'));

  try {
    await run(root);
  } catch (error) {
    console.error('Retained failed stage fixture: ' + root);
    throw error;
  }

  rmSync(root, { recursive: true });
}

export async function rejectedStage(
  root: string,
  output: string,
  contour: string,
  lane: 'mutation' | 'coverage',
  {
    manifest,
    flags = [],
    ownedProcessGroup: owned = true,
  }: { manifest?: string | undefined; flags?: readonly string[]; ownedProcessGroup?: boolean },
) {
  const stdoutFile = path.join(root, 'stdout.log');
  const stderrFile = path.join(root, 'stderr.log');
  const image = manifest ? ['--image-manifest', manifest, '--image-sha256', 'a'.repeat(64)] : [];

  const result = await executeMutationCommand(
    [
      process.execPath,
      'tooling/contour-stage.ts',
      '--contour',
      contour,
      '--lane',
      lane,
      '--output',
      output,
      ...image,
      ...flags,
    ],
    path.resolve(import.meta.dir, '../..'),
    owned ? 5000 : 3000,
    {
      stdoutFile,
      stderrFile,
      ...(owned ? { ownedProcessGroup: true } : { env: { ...process.env }, outputByteLimit: 64 * 1024 }),
    },
  );

  expect(result.exitCode).toBe(1);
  expect(result.timedOut).toBe(false);
  expect(result.signal).toBeNull();
  expect(result.spawnError).toBeNull();
  expect(result.output_capture?.complete).toBe(true);
  expect(
    owned ? result.processCustody?.processGroupTerminationObserved : result.processCustody?.terminationObserved,
  ).toBe(true);

  return { stdout: readFileSync(stdoutFile, 'utf8'), stderr: readFileSync(stderrFile, 'utf8') };
}

function sha256(bytes: Buffer) {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

export function checkCacheReceipt(root: string) {
  const fixture = path.join(root, 'fixture');
  const copy = path.join(fixture, 'real-copy-test');
  const entry = path.join(copy, 'vida-agent/bin/run.ts');
  const directory = path.join(fixture, 'invocations-test/invalid-direct-run');
  mkdirSync(path.dirname(entry), { recursive: true });
  mkdirSync(directory, { recursive: true });
  const source = Buffer.from('export const fixture = true;\n');
  writeFileSync(entry, source);

  const sha = sha256(source);
  const validate = (digest = sha) => assertCacheRoutingReceipt(fixture, digest, process.execPath);

  const launch = {
    schema: 'PrivateBunCacheFixtureLaunch/v1',
    executable: process.execPath,
    args: [entry, '--invalid-fixture-argument'],
    cwd: copy,
    timeout_ms: 30000,
    cache_unset: true,
  };

  const terminal = {
    schema: 'PrivateBunCacheFixtureTerminal/v1',
    pid: 42,
    status: 1,
    signal: null,
    error: null,
    capture_complete: true,
    unknown: false,
  };

  writeFileSync(path.join(directory, 'launch.json'), JSON.stringify(launch));
  writeFileSync(path.join(directory, 'terminal.json'), JSON.stringify(terminal));
  writeFileSync(path.join(directory, 'stdout.log'), '');
  writeFileSync(
    path.join(directory, 'stderr.log'),
    JSON.stringify({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-CLI-001',
      message: 'invalid',
    }) + '\n',
  );
  expect(() => validate()).not.toThrow();
  expect(() => validate('a'.repeat(64))).toThrow();
  writeFileSync(path.join(directory, 'launch.json'), JSON.stringify({ ...launch, cache_unset: false }));
  expect(() => validate()).toThrow();
  writeFileSync(path.join(directory, 'launch.json'), JSON.stringify(launch));

  for (const changed of [
    { ...terminal, unknown: true },
    { ...terminal, signal: 'SIGKILL' },
    { ...terminal, error: { code: 'ETIMEDOUT' } },
    { ...terminal, capture_complete: false },
  ]) {
    writeFileSync(path.join(directory, 'terminal.json'), JSON.stringify(changed));
    expect(() => validate()).toThrow();
  }

  writeFileSync(path.join(directory, 'terminal.json'), JSON.stringify(terminal));
  const alias = path.join(fixture, 'source-alias');
  linkSync(entry, alias);
  expect(() => validate()).toThrow(/exclusive regular file/u);
  unlinkSync(alias);
  writeFileSync(path.join(directory, 'stdout.log'), 'unexpected');
  expect(() => validate()).toThrow(/incomplete/u);
}

export function checkFocusedCoverage(root: string) {
  const validate = assertStageCoverageReport;
  const runId = '11111111-2222-4333-8444-555555555555';
  const directory = path.join(root, 'coverage/bun-unified/diagnostics');
  const runDirectory = path.join(directory, 'runs', runId);
  const oldRunId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  mkdirSync(path.join(directory, 'operation-outcomes'), { recursive: true });
  writeFileSync(path.join(directory, 'operation-outcomes', `${oldRunId}.json`), '{}');
  const prior = priorCoverageRuns(root);
  expect(prior.has(oldRunId)).toBe(true);
  expect(prior.has(runId)).toBe(false);
  const outcomes = path.join(directory, 'operation-outcomes');
  const movedOutcomes = path.join(directory, 'moved-outcomes');
  renameSync(outcomes, movedOutcomes);
  linkFixturePath(outcomes, movedOutcomes);
  expect(() => priorCoverageRuns(root)).toThrow(/alias/u);
  unlinkSync(outcomes);
  renameSync(movedOutcomes, outcomes);
  mkdirSync(runDirectory, { recursive: true });

  const selection: Parameters<typeof assertStageCoverageReport>[2]['test_selection'] = {
    mode: 'focused-diagnostic',
    contour: 'bun-cli-run',
    sources: ['bin/run.ts'],
    tests: ['tests/run-entrypoint.test.ts', 'tests/bun-cache-routing.test.ts'],
  };

  const capture = {
    test_selection: selection,
    source_fingerprint: 'a'.repeat(64),
    test_fingerprint: 'b'.repeat(64),
    tool_fingerprint: 'c'.repeat(64),
    sources: [{ path: 'bin/run.ts', sha256: 'd'.repeat(64) }],
  };

  const manifest = { schema: 'VidaBunCoverageRun/v2', run_id: runId, ...capture };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  writeFileSync(path.join(runDirectory, 'manifest.json'), manifestBytes);

  const report = {
    schema: 'VidaBunFocusedCoverageDiagnostic/v1',
    run_id: runId,
    manifest_path: `coverage/bun-unified/diagnostics/runs/${runId}/manifest.json`,
    manifest_sha256: sha256(manifestBytes),
    ...capture,
  };

  const file = path.join(directory, `${runId}.focused-coverage.json`);
  writeFileSync(file, JSON.stringify(report));
  expect(() => validate(file, root, capture, prior)).not.toThrow();
  const oldFile = path.join(directory, `${oldRunId}.focused-coverage.json`);
  writeFileSync(oldFile, 'not JSON');
  expect(() => validate(oldFile, root, capture, prior)).toThrow(/stale or invalid/u);
  expect(() => validate(file, root, capture, new Set([runId]))).toThrow();
  const foreign = path.join(root, `${runId}.focused-coverage.json`);
  writeFileSync(foreign, 'not JSON');
  expect(() => validate(foreign, root, capture, new Set<string>())).toThrow(/outside its execution image/u);

  for (const field of ['source_fingerprint', 'test_fingerprint', 'tool_fingerprint'] as const)
    expect(() => validate(file, root, { ...capture, [field]: 'd'.repeat(64) }, new Set<string>())).toThrow(
      /differs from the captured selection/u,
    );
  const manifestFile = path.join(runDirectory, 'manifest.json');

  for (const [selected, moved] of [
    [file, path.join(directory, 'moved-report.json')],
    [manifestFile, path.join(runDirectory, 'moved-manifest.json')],
  ] as const) {
    renameSync(selected, moved);
    linkFixtureFile(selected, moved);
    expect(() => validate(file, root, capture, new Set<string>())).toThrow(/outside its execution image/u);
    unlinkSync(selected);
    renameSync(moved, selected);
  }

  writeFileSync(path.join(runDirectory, 'manifest.json'), '{}');
  expect(() => validate(file, root, capture, new Set<string>())).toThrow();
  const foreignManifest = Buffer.from(JSON.stringify({ ...manifest, source_fingerprint: 'd'.repeat(64) }));
  writeFileSync(path.join(runDirectory, 'manifest.json'), foreignManifest);
  writeFileSync(
    file,
    JSON.stringify({
      ...report,
      manifest_sha256: sha256(foreignManifest),
    }),
  );
  expect(() => validate(file, root, capture, new Set<string>())).toThrow(/differs from the captured selection/u);
}

export function trustedRequest() {
  const partition = mutationPartitions().find(({ name }) => name === 'bun-cli-run')!;

  const selection = {
    mode: 'focused-diagnostic',
    contour: partition.name,
    sources: mutationPartitionSources(partition),
    tests: partition.tests!,
  };

  const request = {
    lane: 'coverage',
    selection,
    command: ['tooling/contour-campaign.ts', '--coverage-child', 'bun-cli-run'],
    image_manifest_sha256: 'a'.repeat(64),
    source_fingerprint: 'b'.repeat(64),
    test_fingerprint: 'c'.repeat(64),
    tool_fingerprint: 'd'.repeat(64),
  };

  return request;
}

export function terminal(): MutationProcessResult {
  return {
    exitCode: 0,
    signal: null,
    spawnError: null,
    timedOut: false,
    processCustody: {
      pid: 1,
      scope: 'owned-process-group',
      terminationObserved: true,
      processGroupTerminationObserved: true,
      unrefCalled: false,
      attempts: [],
    },
    output_capture: {
      complete: true,
      stdout: { bytes: 0, retained_bytes: 0, sha256: 'a'.repeat(64), truncated: false },
      stderr: { bytes: 0, retained_bytes: 0, sha256: 'b'.repeat(64), truncated: false },
    },
  };
}
