import { expect } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  canonicalCoverageReviewScope,
  resolveCoverageShardEligibility,
} from '../../tooling/coverage-shard-eligibility.ts';
import type { CoverageInputs, InputDigest } from '../../tooling/bun-coverage-evidence.ts';
import { sha256 } from '../../tooling/bun-coverage-evidence.ts';
import { focusedCoverageShardReview } from '../../tooling/run-bun-coverage.ts';
import type { CurrentCoverageReviewCallback } from '../../tooling/run-bun-coverage.ts';
import { mutationPartitions } from '../../tooling/mutation-partitions.ts';
import { hostStateReviewedTestInputs } from './host-state-reviewed-inputs.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import {
  scope,
  configurationRows,
  writeCurrentShardReview,
  callCurrentShardBuilder,
  independentReview,
  withPolicyFixture,
  expectNoRunDirectory,
  expectedCallbackScope,
} from './coverage-shard-eligibility-fixture.ts';

function focusedReview(contour: string, inputs: readonly InputDigest[]) {
  const partition = mutationPartitions().find(({ name }) => name === contour);
  expect(partition).toBeDefined();

  if (!partition?.sources || !partition.tests) throw new Error('Focused selection is missing.');

  const selection: Parameters<typeof focusedCoverageShardReview>[0] = {
    mode: 'focused-diagnostic',
    contour: partition.name,
    sources: [...partition.sources],
    tests: [...partition.tests],
  };

  const callback = focusedCoverageShardReview(selection);
  expect(callback).toBeDefined();

  if (!callback) throw new Error('Reviewed focused selection was not recognized.');

  const metadata = focusedCoverageReviewMetadata(selection, inputs);
  const testInputs = metadata.test_inputs;

  const reviewedScope = {
    ...scope,
    source_fingerprint: metadata.source_fingerprint,
    test_fingerprint: metadata.test_fingerprint,
    tool_fingerprint: metadata.tool_fingerprint,
  };

  return { selection, callback, metadata, testInputs, reviewedScope, partition };
}

const mainRuntimeCoreReviewedTestInputs = [
  {
    path: 'tests/configured-workflow.test.ts',
    sha256: 'f41aad86bce7161aa29a3304f49eca37d1f1fbea8f8e8336ca1809a0ab1a80ff',
  },
  {
    path: 'tests/interrupted-source-retirement.test.ts',
    sha256: '1e1680e322245b7ac4daa33e032d49c917e34a8743f402a2cc2bb5e8344de573',
  },
  {
    path: 'tests/runtime-kernel-boundary.test.ts',
    sha256: 'c940135c3ccc4fc789be2ece04a6e912048fb669f42f63192a50da498684452b',
  },
  {
    path: 'tests/runtime-kernel-composition.test.ts',
    sha256: '55fa3125239425c8d1be6494b95b68694fcf996fb46e4bcbd7c1864f42deb297',
  },
  { path: 'tests/smoke.test.ts', sha256: '7de674ab7ef3f01b3974253ba1002cc95996c1afe53fa8f612188328f67f6632' },
] satisfies readonly InputDigest[];

type FocusedCoverageReviewMetadata = Parameters<CurrentCoverageReviewCallback>[0]['metadata'];

const focusedCoverageReviewMetadata = (
  selection: Parameters<typeof focusedCoverageShardReview>[0],
  reviewedTestInputs: readonly InputDigest[],
): FocusedCoverageReviewMetadata => {
  const sources = selection.sources.map((file) => ({
    path: file,
    sha256: sha256(readFileSync(new URL('../../' + file, import.meta.url))),
  }));

  const tests = [...selection.tests];
  const testInputs = reviewedTestInputs.map((row) => ({ ...row }));
  const selectedTestPaths = [...tests].sort();
  const reviewedTestPaths = testInputs.map(({ path: file }) => file).sort();

  if (JSON.stringify(reviewedTestPaths) !== JSON.stringify(selectedTestPaths))
    throw new Error('Reviewed test digest fixture differs from its selection.');

  const toolInputs = [...configurationRows];

  return {
    sources,
    source_fingerprint: sha256(JSON.stringify(sources)),
    tests,
    test_selection: {
      ...selection,
      sources: [...selection.sources],
      tests: [...selection.tests],
    },
    test_inputs: testInputs,
    test_fingerprint: sha256(JSON.stringify(testInputs)),
    tool_inputs: toolInputs,
    tool_fingerprint: sha256(JSON.stringify(toolInputs)),
    module_inputs: sources,
  } satisfies FocusedCoverageReviewMetadata;
};

function staleReviewMetadata(metadata: FocusedCoverageReviewMetadata) {
  return {
    ...metadata,
    test_inputs: metadata.test_inputs.map((row, index) => (index === 0 ? { ...row, sha256: 'f'.repeat(64) } : row)),
  };
}

export function hostNamespaces() {
  const { selection, callback, metadata, testInputs, reviewedScope, partition } = focusedReview(
    'bun-host-state',
    hostStateReviewedTestInputs,
  );

  const hostScope = { ...reviewedScope, platform: 'linux', provider: 'linux-proc-fd' };

  const consumer = {
    repository_root: '/fixture/host-consumer',
    root_identity_sha256: '4'.repeat(64),
    source: 'agent-runtime.config.v1.yaml' as const,
    source_digest: 'agent-runtime.config.v1.yaml:' + '5'.repeat(64),
  };

  const reviewInput = { metadata, scope: hostScope, consumer_configuration: consumer };
  const envelope = callback(reviewInput);

  const eligibility = resolveCoverageShardEligibility({
    mode: 'current',
    envelope,
    selectedTests: testInputs,
    scope: hostScope,
  });

  if (eligibility.status !== 'eligible') throw new Error('Reviewed host resource selection was denied.');
  const assignments = eligibility.plan.waves[0]?.assignments;
  expect(eligibility.plan.waves).toHaveLength(1);
  expect(assignments).toHaveLength(2);
  expect(assignments?.flatMap(({ tests }) => tests).sort()).toEqual([...partition.tests!].sort());
  const host = assignments?.find(({ tests }) => tests.includes('tests/bun/host-state.test.ts'));
  const stopped = assignments?.find(({ tests }) => tests.includes('tests/stopped-source-capture.test.ts'));

  expect(host?.shard_id).toBeDefined();
  expect(stopped?.shard_id).toBeDefined();

  for (const file of [
    'tests/bun/host-state-completed-source-report-recovery.test.ts',
    'tests/bun/host-state-completed-source-report-recovery-frontier.test.ts',
    'tests/bun/host-state-expired-issued-source-report-recovery.test.ts',
    'tests/bun/host-state-session-producer.test.ts',
    'tests/bun/host-state-current-v1.test.ts',
  ]) {
    expect(assignments?.find(({ tests }) => tests.includes(file))?.shard_id).toBe(host?.shard_id);
  }

  expect(stopped?.shard_id).not.toBe(host?.shard_id);

  const callerNamespace = 'namespace:' + consumer.root_identity_sha256;
  const packageTmpNamespace = 'namespace:' + sha256(hostScope.package_root_identity_sha256 + '\0.tmp');

  expect(host?.shared_resources).toEqual([callerNamespace]);
  expect(stopped?.shared_resources).toEqual([packageTmpNamespace]);
  expect(callback({ metadata, scope: hostScope })).toBeNull();
  expect(callback({ ...reviewInput, scope: { ...hostScope, platform: 'win32' } })).toBeNull();
  expect(callback({ ...reviewInput, scope: { ...hostScope, provider: 'cooperative-fallback' } })).toBeNull();
  expect(
    callback({ ...reviewInput, consumer_configuration: { ...consumer, root_identity_sha256: 'invalid' } }),
  ).toBeNull();
  expect(callback({ ...reviewInput, metadata: staleReviewMetadata(metadata) })).toBeNull();
  expect(callback({ ...reviewInput, metadata: { ...metadata, sources: metadata.sources.slice(1) } })).toBeNull();
  expect(focusedCoverageShardReview({ ...selection, sources: selection.sources.slice(1) })).toBeUndefined();
  expect(focusedCoverageShardReview({ ...selection, tests: selection.tests.slice(1) })).toBeUndefined();
}

export function coreWorkers() {
  const { selection, callback, metadata, testInputs, reviewedScope } = focusedReview(
    'main-runtime-core',
    mainRuntimeCoreReviewedTestInputs,
  );

  const envelope = callback({ metadata, scope: reviewedScope });
  const reviewScopeSha256 = canonicalCoverageReviewScope(reviewedScope);

  const expectedReviews = [...testInputs]
    .sort((left, right) => left.path.localeCompare(right.path))
    .map(({ path: test_file, sha256: test_sha256 }) => ({
      test_file,
      test_sha256,
      review_scope_sha256: reviewScopeSha256,
      shared_resources: [],
      exclusive_run: false,
      reviewer_ref: 'packages/agent/TESTING.md#main-runtime-core-focused-shard-resource-review',
    }));

  expect(envelope).toEqual({
    schema: 'VidaCoverageShardEligibility/v1',
    scope: reviewedScope,
    review_scope_sha256: reviewScopeSha256,
    reviews: expectedReviews,
  });

  const eligibility = resolveCoverageShardEligibility({
    mode: 'current',
    envelope,
    selectedTests: testInputs,
    scope: reviewedScope,
  });

  if (eligibility.status !== 'eligible')
    throw new Error('Pinned main runtime core selection was denied: ' + eligibility.reason);
  expect(eligibility.status).toBe('eligible');
  expect(eligibility.plan.waves).toHaveLength(1);
  expect(eligibility.plan.waves[0]?.assignments.map(({ tests }) => [...tests].sort())).toEqual([
    ['tests/configured-workflow.test.ts', 'tests/runtime-kernel-boundary.test.ts', 'tests/smoke.test.ts'],
    ['tests/interrupted-source-retirement.test.ts', 'tests/runtime-kernel-composition.test.ts'],
  ]);

  const staleMetadata = staleReviewMetadata(metadata);

  expect(callback({ metadata: staleMetadata, scope: reviewedScope })).toBeNull();
  expect(focusedCoverageShardReview({ ...selection, contour: 'another-contour' })).toBeUndefined();
}

export function fixedReview() {
  withPolicyFixture('failed current shard policy', (fixture) => {
    writeCurrentShardReview(fixture);
    const prepared = callCurrentShardBuilder(fixture);

    expect(prepared.status).toBe('prepared');

    if (prepared.status !== 'prepared') throw new Error('Complete current fixture review was denied.');
    expect(prepared.plan.waves).toHaveLength(1);
    expect(prepared.plan.waves[0]?.assignments.length).toBeGreaterThan(0);
    expect(prepared.plan.waves[0]?.assignments.length).toBeLessThanOrEqual(2);
    expect(prepared.launches).toHaveLength(prepared.plan.waves[0]!.assignments.length);
    expect(
      prepared.invocations
        .flatMap(({ output_paths }) => Object.values(output_paths))
        .every((file) => !existsSync(file)),
    ).toBe(true);
    expectNoRunDirectory(fixture);
    expect(
      prepared.launches.flatMap((launch) => launch.args.filter((arg) => arg.startsWith('./tests/'))).sort(),
    ).toEqual(fixture.tests.map((file) => './' + file).sort());

    for (const launch of prepared.launches) {
      expect(launch.args).toContain('--parallel=1');
      expect(launch.args).toContain('--no-isolate');
      expect(launch.env.AGENT_RUNTIME_TEST_REPOSITORY_ROOT).toBe(fixture.consumerConfiguration.repository_root);
      expect(launch.env.TMPDIR).toBe(path.resolve(launch.env.TMPDIR!));
      expect(path.relative(fixture.root, launch.env.TMPDIR!).startsWith('..')).toBe(true);
      const externalTempPath = path.relative(fixture.temporaryRoot, launch.env.TMPDIR!);
      expect(externalTempPath.length).toBeGreaterThan(0);
      expect(externalTempPath.startsWith('..')).toBe(false);
    }
  });
}

export function diagnosticSnapshot() {
  withPolicyFixture('failed focused shard path', (fixture) => {
    const runOutputRoot = path.join(fixture.root, 'coverage', 'bun-unified', 'diagnostics');

    const inputs: CoverageInputs = {
      ...fixture.inputs,
      test_selection: {
        mode: 'focused-diagnostic',
        contour: 'focused-fixture',
        sources: fixture.inputs.sources.map(({ path: file }) => file),
        tests: [...fixture.inputs.tests],
      },
    };

    writeCurrentShardReview(fixture, { inputs });
    const prepared = callCurrentShardBuilder(fixture, { inputs });

    expect(prepared.status).toBe('prepared');

    if (prepared.status !== 'prepared') throw new Error('Focused fixture review was not admitted.');
    const runDirectory = path.join(runOutputRoot, 'runs', fixture.runId);
    const snapshotDirectory = path.join(runDirectory, 'snapshot');
    expect(prepared.binding.snapshot_directory).toBe(snapshotDirectory);
    expect(existsSync(runDirectory)).toBe(false);

    for (const invocation of prepared.binding.shard_invocations) {
      expect(invocation.output_paths.receipt_directory).toBe(path.join(runDirectory, 'processes', invocation.shard_id));
      expect(invocation.output_paths.log_file).toBe(
        path.join(runDirectory, 'shards', invocation.shard_id, 'child.log'),
      );
      expect(invocation.output_paths.junit_file).toBe(
        path.join(runDirectory, 'shards', invocation.shard_id, 'suite.junit.xml'),
      );
    }

    for (const launch of prepared.launches) {
      expect(launch.args).toContain(`--config=${path.join(snapshotDirectory, 'bunfig.toml')}`);
      const preloadIndex = launch.args.indexOf('--preload');
      expect(preloadIndex).toBeGreaterThanOrEqual(0);
      expect(launch.args[preloadIndex + 1]).toBe(path.join(snapshotDirectory, 'tooling', 'bun-coverage-preload.ts'));
      expect(launch.env.VIDA_BUN_COVERAGE_MANIFEST).toBe(path.join(runDirectory, 'manifest.json'));
      expect(launch.env.VIDA_BUN_COVERAGE_SNAPSHOT_DIRECTORY).toBe(snapshotDirectory);
    }
  });
}

export function capturedMetadata() {
  withPolicyFixture('review callback', (fixture) => {
    const extraMetadata = { nested: { value: 'preserved' } };
    Object.assign(fixture.inputs, { extraMetadata });
    const expectedScope = expectedCallbackScope(fixture);

    const expectedEnvelope = independentReview(fixture.testInputs, expectedScope);
    let callbackCount = 0;

    const prepared = callCurrentShardBuilder(fixture, {
      reviewCurrentInputs: (review) => {
        callbackCount++;
        const { metadata, scope: actualScope } = review;

        for (const value of [
          metadata,
          metadata.sources,
          metadata.sources[0],
          metadata.tests,
          metadata.test_selection,
          metadata.test_selection.tests,
          metadata.test_inputs,
          metadata.test_inputs[0],
          metadata.tool_inputs,
          metadata.tool_inputs[0],
        ])
          expect(Object.isFrozen(value)).toBe(true);
        expect(Object.hasOwn(metadata, 'input_bytes')).toBe(false);
        expect(metadata).not.toBe(fixture.inputs);
        expect(metadata.sources).not.toBe(fixture.inputs.sources);
        expect(metadata.test_selection).not.toBe(fixture.inputs.test_selection);
        expect(metadata.test_inputs).not.toBe(fixture.inputs.test_inputs);
        expect(metadata.tool_inputs).not.toBe(fixture.inputs.tool_inputs);
        expect(metadata.sources).toEqual(fixture.inputs.sources);
        expect(metadata.tests).toEqual(fixture.inputs.tests);
        expect(metadata.test_inputs).toEqual(fixture.inputs.test_inputs);
        expect(metadata.tool_inputs).toEqual(fixture.inputs.tool_inputs);
        const copiedExtra: unknown = Object.getOwnPropertyDescriptor(metadata, 'extraMetadata')?.value;
        expect(copiedExtra).toEqual(extraMetadata);
        expect(copiedExtra).not.toBe(extraMetadata);
        expect(Object.isFrozen(copiedExtra)).toBe(true);

        if (!isObjectValue(copiedExtra) || copiedExtra === null || !('nested' in copiedExtra))
          throw new Error('Copied metadata extension must contain a nested value.');
        expect(Object.isFrozen(copiedExtra.nested)).toBe(true);
        expect(actualScope).toEqual(expectedScope);
        expect(Object.isFrozen(actualScope)).toBe(true);
        expect(review.consumer_configuration).toEqual(fixture.consumerConfiguration);
        expect(review.consumer_configuration).not.toBe(fixture.consumerConfiguration);
        expect(Object.isFrozen(review.consumer_configuration)).toBe(true);

        return expectedEnvelope;
      },
    });

    expect(callbackCount).toBe(1);
    expect(prepared.status).toBe('prepared');
    expectNoRunDirectory(fixture);
  });
}
