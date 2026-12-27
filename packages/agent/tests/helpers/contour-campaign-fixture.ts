import { expect } from 'bun:test';
import { descriptorHasValidSelection } from '../../tooling/mutation-command-runner.ts';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeMutationCommand } from '../../tooling/mutation-evidence.ts';
import {
  campaignImageRequest,
  completeMutationCommand,
  executeContourCampaign,
  isolatedCommand,
  type CampaignOutcome,
} from '../../tooling/contour-campaign.ts';
import { selectMutationBatchPilot, type MutationPartition } from '../../tooling/mutation-partitions.ts';
import type { selectContourCampaign } from '../../tooling/contour-progress.ts';
import type { QualityExecutionImage } from '../../tooling/quality-execution-image.ts';
import type { QualityRuntimeRoot } from '../../tooling/quality-runtime-root.ts';
import { linkFixturePath } from '../../tooling/admission-gate-fixture.ts';
import type { MutationProcessResult } from '../../tooling/mutation-evidence.ts';

export function processResult(overrides: Partial<MutationProcessResult> = {}): MutationProcessResult {
  return {
    exitCode: 0,
    signal: null,
    spawnError: null,
    timedOut: false,
    processCustody: {
      pid: 42,
      scope: 'owned-process-group',
      terminationObserved: true,
      processGroupTerminationObserved: true,
      unrefCalled: false,
      attempts: [],
    },
    output_capture: {
      complete: true,
      stdout: { bytes: 0, sha256: 'a'.repeat(64), retained_bytes: 0, truncated: false },
      stderr: { bytes: 0, sha256: 'b'.repeat(64), retained_bytes: 0, truncated: false },
    },
    ...overrides,
  };
}

export function campaignImage(root: string, manifest: string) {
  const stage = path.join(root, 'stage');
  const repository = path.join(root, 'image', 'repository');
  const packageRoot = path.join(repository, 'packages', 'agent');
  const sourceRepository = path.join(root, 'source');
  const dependencyRoot = path.join(root, 'dependencies');

  for (const directory of [
    stage,
    sourceRepository,
    dependencyRoot,
    path.join(packageRoot, 'coverage'),
    path.join(packageRoot, '.tmp'),
    path.join(packageRoot, 'node_modules'),
  ])
    mkdirSync(directory, { recursive: true });

  const image = {
    schema: 'VidaQualityExecutionImage/v1',
    repository,
    packageRoot,
    source_repository: sourceRepository,
    dependency_root: dependencyRoot,
    source_commit: 'a'.repeat(40),
    source_tree: 'b'.repeat(40),
    input_fingerprint: 'c'.repeat(64),
    manifest_file: path.join(repository, manifest),
    manifest_sha256: 'd'.repeat(64),
  } satisfies QualityExecutionImage;

  return { image, stage, sourceRepository };
}

export function retainedInputs(base: string) {
  const { image, stage, sourceRepository: source } = campaignImage(base, '.quality-image.json');
  const { repository, packageRoot: imagePackage, dependency_root: dependency } = image;
  const runtime = path.join(base, 'runtime');
  mkdirSync(runtime);
  mkdirSync(path.join(source, 'nested'));
  const sourceAlias = path.join(base, 'source-alias');
  linkFixturePath(sourceAlias, source);

  const runtimeRoot: QualityRuntimeRoot = {
    root: runtime,
    manifest_file: path.join(runtime, 'manifest.json'),
    manifest_sha256: 'e'.repeat(64),
    files: [],
    dependency_root: dependency,
  };

  return {
    stage,
    image,
    runtimeRoot,
    source,
    roots: [
      source,
      path.join(source, 'nested'),
      sourceAlias,
      repository,
      path.join(imagePackage, 'coverage'),
      path.join(imagePackage, '.tmp'),
      dependency,
      runtime,
    ],
  };
}

export async function runDetached(stage: string, outcome: 0 | 23 | 'timeout' | 'signal', nativeTini: string) {
  const childName = 'vr-' + randomUUID().slice(0, 10);

  const source = `
        const { readFileSync } = await import('node:fs');
        const child = Bun.spawn([process.execPath, '-e',
          ${JSON.stringify(`const fs = await import('node:fs'); fs.writeFileSync('/proc/self/comm', ${JSON.stringify(childName)}); console.log(fs.readFileSync('/proc/self/comm', 'utf8').trim()); setInterval(() => {}, 1000);`)}],
          { detached: true, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
        const ready = await child.stdout.getReader().read();
        const childName = new TextDecoder().decode(ready.value).trim();
        if (childName !== ${JSON.stringify(childName)}) throw new Error('Child did not start');
        console.log(JSON.stringify({ init: readFileSync('/proc/1/comm', 'utf8').trim(), detached_ready: true, child_name: childName }));
        ${outcome === 'timeout' ? 'setInterval(() => {}, 1000);' : outcome === 'signal' ? "process.kill(process.pid, 'SIGTERM');" : `process.exit(${outcome});`}
      `;

  const isolated = isolatedCommand(stage, ['-e', source], {
    tini: nativeTini,
    bwrap: Bun.which('bwrap')!,
  });

  const result = await executeMutationCommand(isolated.command, stage, outcome === 'timeout' ? 500 : 2000, {
    ownedProcessGroup: true,
    env: { ...process.env, ...isolated.environment },
    stdoutFile: path.join(stage, 'stdout.log'),
    stderrFile: path.join(stage, 'stderr.log'),
    outputByteLimit: 16 * 1024,
  });

  writeFileSync(path.join(stage, 'execution.json'), JSON.stringify(result), { flag: 'wx' });

  return { result, childName };
}

export function observeDescendants(stage: string, childName: string) {
  const survivors: string[] = [];

  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/u.test(pid)) continue;

    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');

      if (stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')) === childName) survivors.push(stat);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
  }

  writeFileSync(path.join(stage, 'descendant-observation.json'), JSON.stringify({ childName, survivors }), {
    flag: 'wx',
  });

  return survivors;
}

export function acceptedCoverage(
  target: MutationPartition,
): Parameters<typeof selectContourCampaign>[0]['attempts'][number] {
  return {
    contour: target.name,
    lane: 'coverage',
    run_id: 'coverage-proof',
    recorded_at: '2026-10-19T00:00:00.000Z',
    commit: 'fixture-commit',
    artifact: '/retained/report.json',
    sources: [],
    tests: [],
    tools: [],
    closure: [],
    selected_tests: (target.tests ?? []).map((file) => ({ path: file, sha256: 'a'.repeat(64) })),
    selection_complete: true,
    producer_schema: 'VidaBunFocusedCoverageDiagnostic/v1',
    selection_artifact: null,
    tool_fingerprint: null,
    status: 'pass',
    accepted: true,
    coverage: {
      functions: { covered: 1, total: 1 },
      lines: { covered: 1, total: 1 },
      statements: { covered: 1, total: 1 },
      branches: { covered: 1, total: 1 },
    },
    max_cc: 1,
    max_entry_crap: 1,
    killed: null,
    mutants: null,
    coverage_binding: { report_sha256: 'b'.repeat(64), manifest_sha256: 'c'.repeat(64) },
  };
}

const contours: MutationPartition[] = [
  { name: 'lane-a', sources: ['src/a.ts'], tests: ['tests/a.test.ts'] },
  { name: 'lane-b', sources: ['src/b.ts'], tests: ['tests/b.test.ts'] },
];

const completed: CampaignOutcome = { state: 'completed', detail: 'fixture completed' };

export async function runCampaign(state: CampaignOutcome['state'], coverageOnly = false) {
  const calls: string[] = [];
  const recorded: string[] = [];

  const result = await executeContourCampaign(
    contours,
    async (partition, lane) => {
      const key = partition.name + ':' + lane;
      calls.push(key);

      return key === 'lane-a:coverage' && state !== 'completed' ? { state, detail: 'fixture ' + state } : completed;
    },
    ({ contour, lane, outcome }) => recorded.push(contour + ':' + lane + ':' + outcome.state),
    coverageOnly,
  );

  return { ...result, calls, recorded };
}

export function checkImageSelection(partition: MutationPartition, normalized: MutationPartition) {
  const sources = partition.sources ?? (partition.requiredReportedSource ? [partition.requiredReportedSource] : []);
  const tests = [...(partition.tests ?? [])];
  const selection = campaignImageRequest(normalized).selection;
  expect(normalized.sources).toEqual(sources);
  expect(normalized.tests).toEqual(tests);
  const args = completeMutationCommand(partition.name);
  const select = () => selectMutationBatchPilot(args.slice(1), [partition]);

  if (partition.environment === 'main' || partition.environment === 'bun') {
    expect(select()).toMatchObject({ admitComplete: true, batchSize: 128, maxBatches: 'plan' });
  } else expect(select).toThrow('supports main and Bun contours only');

  expect(selection.sources).toEqual([...sources].sort());
  expect(selection.tests).toEqual([...tests].sort());
  expect(
    descriptorHasValidSelection({
      schema: 'MutationInputDescriptor/v4',
      partition: partition.name,
      partition_sources: [...sources].sort(),
      tests,
      test_selection: selection,
      test_inputs: tests.map((file) => ({ path: file, sha256: '0'.repeat(64) })),
    }),
  ).toBe(true);
}
