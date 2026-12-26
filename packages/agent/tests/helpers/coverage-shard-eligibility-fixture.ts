import type { CoverageReviewScope } from '../../tooling/coverage-shard-eligibility.ts';
import { expect } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { buildCoverageReviewScope } from '../../tooling/coverage-consumer-binding.ts';
import { canonicalCoverageReviewScope } from '../../tooling/coverage-shard-eligibility.ts';
import type { CoverageInputs, InputDigest } from '../../tooling/bun-coverage-evidence.ts';
import { sha256 } from '../../tooling/bun-coverage-evidence.ts';
import { prepareCurrentCoverageShardLaunches } from '../../tooling/run-bun-coverage.ts';
import type { CurrentCoverageReviewCallback } from '../../tooling/run-bun-coverage.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';

export const scope = {
  source_fingerprint: 'a'.repeat(64),
  test_fingerprint: 'b'.repeat(64),
  tool_fingerprint: 'c'.repeat(64),
  configuration_fingerprint: '6'.repeat(64),
  runtime_executable_sha256: 'd'.repeat(64),
  environment_sha256: '7'.repeat(64),
  bun_version: '1.4.3',
  provider: 'verified-native-readonly',
  platform: 'linux',
  architecture: 'x64',
  package_root_identity_sha256: 'e'.repeat(64),
};

export const input = (name: string, fill = 'f'): InputDigest => ({
  path: `tests/${name}.test.ts`,
  sha256: fill.repeat(64),
});

const resource = `package-root:${'9'.repeat(64)}`;

export const configurationRows = [
  { path: '.bun-version', sha256: '1'.repeat(64) },
  { path: 'bunfig.toml', sha256: '2'.repeat(64) },
  { path: 'package.json', sha256: '3'.repeat(64) },
  { path: 'bun.lock', sha256: '4'.repeat(64) },
];

type CurrentCoverageShardLaunchInput = Parameters<typeof prepareCurrentCoverageShardLaunches>[0];

export function currentShardPolicyFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'coverage-current-shard-policy-'));
  const temporaryRoot = path.resolve(os.tmpdir());
  const tests = ['tests/policy-a.test.ts', 'tests/policy-b.test.ts'];
  const testInputs = tests.map((file, index) => ({ path: file, sha256: String(index + 1).repeat(64) }));
  const sourceInputs = [{ path: 'src/policy.ts', sha256: '3'.repeat(64) }];
  const toolInputs = [...configurationRows];

  const inputs: CoverageInputs = {
    sources: sourceInputs,
    source_fingerprint: sha256(JSON.stringify(sourceInputs)),
    tests,
    test_selection: { mode: 'full-current-test-set', tests },
    test_inputs: testInputs,
    test_fingerprint: sha256(JSON.stringify(testInputs)),
    tool_inputs: toolInputs,
    tool_fingerprint: sha256(JSON.stringify(toolInputs)),
    module_inputs: sourceInputs,
    input_bytes: {},
  };

  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/qualified/bun',
    NODE_ENV: 'test',
    TZ: 'Etc/UTC',
    TMPDIR: temporaryRoot,
  };

  const consumerConfiguration = {
    repository_root: path.join(root, 'consumer'),
    root_identity_sha256: '4'.repeat(64),
    source: 'agent-runtime.config.v1.yaml' as const,
    source_digest: '5'.repeat(64),
  };

  const runtimeExecutableSha256 = sha256('fixture-selected-runtime-executable');
  const bunVersion = '1.4.3';
  const artifactPath = path.join(root, 'coverage', 'bun-unified', 'shard-eligibility.v1.json');
  const runId = randomUUID();

  return {
    root,
    temporaryRoot,
    tests,
    testInputs,
    inputs,
    environment,
    consumerConfiguration,
    runtimeExecutableSha256,
    bunVersion,
    artifactPath,
    runId,
  };
}

export function writeCurrentShardReview(
  fixture: ReturnType<typeof currentShardPolicyFixture>,
  options: {
    packageRoot?: string;
    inputs?: CoverageInputs;
    environment?: NodeJS.ProcessEnv;
    consumerConfiguration?: typeof fixture.consumerConfiguration;
  } = {},
) {
  const effectiveEnvironment = {
    ...(options.environment ?? fixture.environment),
    AGENT_RUNTIME_TEST_REPOSITORY_ROOT: (options.consumerConfiguration ?? fixture.consumerConfiguration)
      .repository_root,
  };

  const reviewScope = buildCoverageReviewScope({
    packageAccess: requireSafeRepositoryAccess(options.packageRoot ?? fixture.root),
    inputs: options.inputs ?? fixture.inputs,
    runtimeExecutableSha256: fixture.runtimeExecutableSha256,
    bunVersion: fixture.bunVersion,
    environment: effectiveEnvironment,
    wrappedInvocation: true,
    consumerConfiguration: options.consumerConfiguration ?? fixture.consumerConfiguration,
  });

  const artifact = independentReview(fixture.testInputs, reviewScope, 'synthetic-current-shard-policy-fixture');
  mkdirSync(path.dirname(fixture.artifactPath), { recursive: true });
  writeFileSync(fixture.artifactPath, JSON.stringify(artifact));
}

export function independentReview(
  rows: readonly InputDigest[],
  boundScope: CoverageReviewScope,
  reviewer_ref = 'review:coverage-resource-ownership',
) {
  const digest = canonicalCoverageReviewScope(boundScope);

  return envelope(rows, {
    scope: boundScope,
    reviews: rows.map((row) => ({ ...review(row, digest), shared_resources: [], reviewer_ref })),
  });
}

export function callCurrentShardBuilder(
  fixture: ReturnType<typeof currentShardPolicyFixture>,
  overrides: Partial<CurrentCoverageShardLaunchInput> & {
    omitConsumerConfiguration?: boolean;
  } = {},
) {
  const { omitConsumerConfiguration, ...inputOverrides } = overrides;

  const input = {
    root: fixture.root,
    temporary_root: fixture.temporaryRoot,
    run_id: fixture.runId,
    inputs: fixture.inputs,
    runtimeExecutableSha256: fixture.runtimeExecutableSha256,
    bunVersion: fixture.bunVersion,
    environment: fixture.environment,
    wrappedInvocation: true,
    consumerConfiguration: fixture.consumerConfiguration,
    ...inputOverrides,
  };

  if (omitConsumerConfiguration) {
    const { consumerConfiguration: _consumerConfiguration, ...withoutConsumerConfiguration } = input;

    return prepareCurrentCoverageShardLaunches(withoutConsumerConfiguration);
  }

  return prepareCurrentCoverageShardLaunches(input);
}

export const review = (row: InputDigest, reviewScope = canonicalCoverageReviewScope(scope)) => ({
  test_file: row.path,
  test_sha256: row.sha256,
  review_scope_sha256: reviewScope,
  shared_resources: [resource],
  exclusive_run: false,
  reviewer_ref: 'review:coverage-resource-ownership',
});

export const envelope = (rows: readonly InputDigest[], options: { scope?: unknown; reviews?: unknown } = {}) => {
  const boundScope = options.scope ?? scope;

  return {
    schema: 'VidaCoverageShardEligibility/v1',
    scope: boundScope,
    review_scope_sha256: canonicalCoverageReviewScope(boundScope),
    reviews: options.reviews ?? rows.map((row) => review(row)),
  };
};

type PolicyFixture = ReturnType<typeof currentShardPolicyFixture>;

export function withPolicyFixture(label: string, check: (fixture: PolicyFixture) => void) {
  const fixture = currentShardPolicyFixture();

  try {
    check(fixture);
  } catch (error) {
    console.error('Preserved ' + label + ' fixture at ' + fixture.root);
    throw error;
  }

  rmSync(fixture.root, { recursive: true, force: true });
}

export function expectNoRunDirectory(fixture: PolicyFixture) {
  expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
}

export function expectedCallbackScope(fixture: PolicyFixture) {
  return buildCoverageReviewScope({
    packageAccess: requireSafeRepositoryAccess(fixture.root),
    inputs: fixture.inputs,
    runtimeExecutableSha256: fixture.runtimeExecutableSha256,
    bunVersion: fixture.bunVersion,
    environment: {
      ...fixture.environment,
      TMPDIR: fixture.temporaryRoot,
      AGENT_RUNTIME_TEST_REPOSITORY_ROOT: fixture.consumerConfiguration.repository_root,
    },
    wrappedInvocation: true,
    consumerConfiguration: fixture.consumerConfiguration,
  });
}

export function expectReviewFallback(
  fixture: PolicyFixture,
  callback: CurrentCoverageReviewCallback,
  reason: string,
  omitConsumerConfiguration = false,
) {
  let calls = 0;

  const result = callCurrentShardBuilder(fixture, {
    omitConsumerConfiguration,
    reviewCurrentInputs: (review) => {
      calls++;

      return callback(review);
    },
  });

  expect(calls).toBe(1);
  expect(result.status).toBe('serial-fallback');
  expect('launches' in result).toBe(false);

  if (result.status !== 'serial-fallback') throw new Error('Invalid callback eligibility did not fall back.');
  expect(result.reason).toBe(reason);
  expectNoRunDirectory(fixture);
}
