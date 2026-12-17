import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { buildCoverageReviewScope, captureCoverageConsumerBinding } from '../tooling/coverage-consumer-binding.ts';
import {
  canonicalCoverageReviewScope,
  resolveCoverageShardEligibility,
} from '../tooling/coverage-shard-eligibility.ts';
import type { CoverageInputs, InputDigest } from '../tooling/bun-coverage-evidence.ts';
import {
  coverageEnvironmentSha256,
  coverageReviewEnvironmentSha256,
  sha256,
} from '../tooling/bun-coverage-evidence.ts';
import {
  focusedCoverageShardReview,
  prepareCoverageShardLaunches,
  prepareCurrentCoverageShardLaunches,
} from '../tooling/run-bun-coverage.ts';
import type { CurrentCoverageReviewCallback } from '../tooling/run-bun-coverage.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import type { SafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { mutationPartitions } from '../tooling/mutation-partitions.ts';
import {
  coverageAssignmentPlanSha256,
  validateCoverageShardLaunchBinding,
} from '../tooling/coverage-shard-evidence.ts';
import { isObjectValue } from '../src/contracts/predicate-primitives.ts';

const scope = {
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

const input = (name: string, fill = 'f'): InputDigest => ({ path: `tests/${name}.test.ts`, sha256: fill.repeat(64) });
const resource = `package-root:${'9'.repeat(64)}`;

const configurationRows = [
  { path: '.bun-version', sha256: '1'.repeat(64) },
  { path: 'bunfig.toml', sha256: '2'.repeat(64) },
  { path: 'package.json', sha256: '3'.repeat(64) },
  { path: 'bun.lock', sha256: '4'.repeat(64) },
];

const hostStateReviewedTestInputs = [
  {
    path: 'tests/automatic-work-absorption.test.ts',
    sha256: '7e7312c3047b710265249c90ac166468f932e0bc80852f5e76f9e3cbae8798b8',
  },
  {
    path: 'tests/bun/host-state-completed-source-report-recovery-frontier.test.ts',
    sha256: '6fbb71f61b5019b75116d714b794307baa42f732ca1894d531a809a7b48657b0',
  },
  {
    path: 'tests/bun/host-state-completed-source-report-recovery.test.ts',
    sha256: 'a0db0e4681485dd441ef5b58036e7db51abcb16d393aa6aaded2d78d3b6c0892',
  },
  {
    path: 'tests/bun/host-state-current-v1.test.ts',
    sha256: '7d28268d648a0dbe236245b5ca4ce8b15b144f10d16979fae8f9f3487c44aaac',
  },
  {
    path: 'tests/bun/host-state-expired-issued-source-report-recovery.test.ts',
    sha256: 'ebc53083bf7ad994f998697c898c93b1035c450527b5a702312639ee0a5a7d52',
  },
  {
    path: 'tests/bun/host-state-session-producer.test.ts',
    sha256: '63d1739b5b89f84c7a3e784b480b7746e667e1990368678a8d8069026727ae94',
  },
  { path: 'tests/bun/host-state.test.ts', sha256: 'ddc5096ff2211d5e071e38ff94f81a0220e40249c709fe39500b8aa0b2d2cd5d' },
  {
    path: 'tests/bun/task-source-writer-report.test.ts',
    sha256: 'b163e252328574bbd93f1ae23ea9f9aaf599243755cfd9dae3df55d7539b7836',
  },
  {
    path: 'tests/bun/terminal-assurance-atomic.test.ts',
    sha256: '263ed0a47a2e2c9dd6f794dd8b1c191554c2a8e3601f348a6943470942e54b32',
  },
  {
    path: 'tests/bun/terminal-assurance-authorized.test.ts',
    sha256: '129976d8ddd3b16c9d1f20ef29d8af2bbacc047bbdb13e8de1180154803bf453',
  },
  {
    path: 'tests/bun/terminal-assurance-evidence.test.ts',
    sha256: '99763a0d63d2d4eb19b576e9a3fdbccf86c0aca49a6308434dbe3283f2cf9627',
  },
  {
    path: 'tests/stopped-source-capture.test.ts',
    sha256: '88ce74a716974a7b3667efbfbf6e398599e4d1377bb2f61274f77bef53930a8f',
  },
] satisfies readonly InputDigest[];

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

type PackageAccessOptions = { provider?: SafeRepositoryAccess['provider']; identities?: readonly string[] };

const packageAccess = (options: PackageAccessOptions = {}) => {
  let identityIndex = 0;
  const identityCalls: string[] = [];
  const actualAccess = requireSafeRepositoryAccess(os.tmpdir());

  const access = {
    ...actualAccess,
    provider: options.provider ?? 'linux-proc-fd',
    repository_root: '/fixture/packages/agent',
    directoryIdentity: (target: string, label: string) => {
      identityCalls.push(`${target}:${label}`);
      const identities = options.identities ?? ['package-identity'];
      const identity = identities[Math.min(identityIndex++, identities.length - 1)];

      if (identity === undefined) throw new Error('Package identity fixture is empty.');

      return identity;
    },
    readCapturedBytes: () => {
      throw new Error('Scope preparation must reuse captured configuration bytes.');
    },
    readBytes: () => {
      throw new Error('Scope preparation must not read package files.');
    },
    listFiles: () => {
      throw new Error('Scope preparation must not scan the package.');
    },
  } satisfies SafeRepositoryAccess;

  return { access, identityCalls };
};

type CoverageReviewScopeInput = Parameters<typeof buildCoverageReviewScope>[0];

const scopeInputs = (overrides: Partial<CoverageReviewScopeInput> = {}) => ({
  packageAccess: packageAccess().access,
  inputs: {
    source_fingerprint: 'a'.repeat(64),
    test_fingerprint: 'b'.repeat(64),
    tool_fingerprint: 'c'.repeat(64),
    tool_inputs: [...configurationRows, { path: 'tooling/coverage-shard-eligibility.ts', sha256: '5'.repeat(64) }],
  },
  runtimeExecutableSha256: 'd'.repeat(64),
  bunVersion: '1.4.3',
  environment: { PATH: '/qualified/bun', TEST_SETTING: 'one' },
  ...overrides,
});

type CurrentCoverageShardLaunchInput = Parameters<typeof prepareCurrentCoverageShardLaunches>[0];

function currentShardPolicyFixture() {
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

function writeCurrentShardReview(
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

  const reviewScopeSha256 = canonicalCoverageReviewScope(reviewScope);

  const reviews = fixture.testInputs.map((row) => ({
    test_file: row.path,
    test_sha256: row.sha256,
    review_scope_sha256: reviewScopeSha256,
    shared_resources: [],
    exclusive_run: false,
    reviewer_ref: 'synthetic-current-shard-policy-fixture',
  }));

  mkdirSync(path.dirname(fixture.artifactPath), { recursive: true });
  writeFileSync(
    fixture.artifactPath,
    JSON.stringify({
      schema: 'VidaCoverageShardEligibility/v1',
      scope: reviewScope,
      review_scope_sha256: reviewScopeSha256,
      reviews,
    }),
  );
}

function callCurrentShardBuilder(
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

type ClockPolicyFixture = {
  maximum_ms: number;
  report_reserve_ms: number;
  original_duration_ms: string | null;
  original_expiry_ms: string | null;
  ancestor_duration_ms: string | null;
  ancestor_expiry_ms: string | null;
  budget_ms: string;
  deadline_ms: string;
  issued_at_ms: number;
};

type ClockPolicyChanges = {
  extra?: true;
  maximum_ms?: number;
  report_reserve_ms?: number;
  original_duration_ms?: string | number | null;
  original_expiry_ms?: string | null;
  ancestor_duration_ms?: string | null;
  ancestor_expiry_ms?: string | null;
  deadline_ms?: string;
  issued_at_ms?: number;
};

const clockPolicy = (
  issuedAt: number,
  budget: number,
  originalDuration: string | null = null,
  originalExpiry: string | null = null,
): ClockPolicyFixture => ({
  maximum_ms: 300000,
  report_reserve_ms: 30000,
  original_duration_ms: originalDuration,
  original_expiry_ms: originalExpiry,
  ancestor_duration_ms: null,
  ancestor_expiry_ms: null,
  budget_ms: String(budget),
  deadline_ms: String(issuedAt + budget),
  issued_at_ms: issuedAt,
});

const clockEnvironment = (
  issuedAt: number,
  budget: number,
  originalDuration: string | null = null,
  originalExpiry: string | null = null,
): NodeJS.ProcessEnv => ({
  PATH: '/qualified/bun',
  VIDA_PINNED_COMMAND_BUDGET_MS: String(budget),
  VIDA_PINNED_COMMAND_DEADLINE_MS: String(issuedAt + budget),
  VIDA_COVERAGE_REVIEW_CLOCK_POLICY: JSON.stringify(clockPolicy(issuedAt, budget, originalDuration, originalExpiry)),
});

type FocusedCoverageReviewMetadata = Parameters<CurrentCoverageReviewCallback>[0]['metadata'];

const focusedCoverageReviewMetadata = (
  selection: Parameters<typeof focusedCoverageShardReview>[0],
  reviewedTestInputs: readonly InputDigest[],
): FocusedCoverageReviewMetadata => {
  const sources = selection.sources.map((file) => ({
    path: file,
    sha256: sha256(readFileSync(new URL('../' + file, import.meta.url))),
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

test('review-base hashes normalize consistent generated clocks while exact child hashes remain distinct', () => {
  const first = clockEnvironment(1000000, 299000);
  const second = clockEnvironment(2000000, 298000);
  expect(coverageReviewEnvironmentSha256(first, true)).toBe(coverageReviewEnvironmentSha256(second, true));
  expect(coverageEnvironmentSha256(first)).not.toBe(coverageEnvironmentSha256(second));
  expect(coverageReviewEnvironmentSha256(clockEnvironment(1000000, 299000, '300000'), true)).not.toBe(
    coverageReviewEnvironmentSha256(first, true),
  );
  expect(coverageReviewEnvironmentSha256({ ...first, VIDA_FRONTIER_PHASE_TRACE: '1' }, true)).not.toBe(
    coverageReviewEnvironmentSha256(first, true),
  );
  expect(coverageReviewEnvironmentSha256({ ...first, UNRECOGNIZED_SWITCH: '1' }, true)).not.toBe(
    coverageReviewEnvironmentSha256(first, true),
  );
  expect(coverageReviewEnvironmentSha256({ ...first, NODE_ENV: 'test', TZ: 'Etc/UTC' }, true)).toBe(
    coverageReviewEnvironmentSha256(first, true),
  );
  expect(coverageReviewEnvironmentSha256(first)).toBe(coverageEnvironmentSha256(first));
});

test('review-base hashing keeps malformed or inconsistent clocks exact', () => {
  const first = clockEnvironment(1000000, 299000);
  const original = clockPolicy(1000000, 299000);

  const changedPolicy = (change: ClockPolicyChanges) => ({
    ...first,
    VIDA_COVERAGE_REVIEW_CLOCK_POLICY: JSON.stringify({ ...original, ...change }),
  });

  for (const altered of [
    { ...first, VIDA_COVERAGE_REVIEW_CLOCK_POLICY: undefined },
    { ...first, VIDA_COVERAGE_REVIEW_CLOCK_POLICY: '{}' },
    { ...first, VIDA_COVERAGE_REVIEW_CLOCK_POLICY: '[' },
    { ...first, VIDA_PINNED_COMMAND_BUDGET_MS: '300000' },
    clockEnvironment(1000000, 299000, '123'),
    clockEnvironment(1000000, 300001),
    { ...first, VIDA_COVERAGE_REVIEW_CLOCK_POLICY: '[]' },
    changedPolicy({ extra: true }),
    changedPolicy({ maximum_ms: 0 }),
    changedPolicy({ report_reserve_ms: 0 }),
    changedPolicy({ issued_at_ms: -1 }),
    changedPolicy({ original_duration_ms: 300000 }),
    changedPolicy({ ancestor_duration_ms: '12' }),
    changedPolicy({ original_expiry_ms: '1000001' }),
    changedPolicy({ ancestor_expiry_ms: '1000001' }),
    changedPolicy({ deadline_ms: '1300000' }),
  ])
    expect(coverageReviewEnvironmentSha256(altered, true)).toBe(coverageEnvironmentSha256(altered));
});

describe('buildCoverageReviewScope', () => {
  test('preserves the real loader origin digest instead of assuming a bare hash', async () => {
    const packageRoot = path.resolve(import.meta.dirname, '..');
    const consumerConfiguration = await captureCoverageConsumerBinding(packageRoot, process.env);
    expect(consumerConfiguration.source).toBe('agent-runtime.config.v1.yaml');
    const configBytes = readFileSync(path.join(consumerConfiguration.repository_root, consumerConfiguration.source));
    expect(consumerConfiguration.source_digest).toBe(consumerConfiguration.source + ':' + sha256(configBytes));

    const built = buildCoverageReviewScope({
      ...scopeInputs(),
      consumerConfiguration,
    });

    expect(built.configuration_fingerprint).toBe(
      sha256(
        JSON.stringify({
          captured_configuration_inputs: configurationRows,
          consumer_configuration: {
            repository_root: consumerConfiguration.repository_root,
            root_identity_sha256: consumerConfiguration.root_identity_sha256,
            source: consumerConfiguration.source,
            source_digest: consumerConfiguration.source_digest,
          },
        }),
      ),
    );

    for (const sourceDigest of ['', ' '.repeat(2), 'x'.repeat(4097)]) {
      expect(() =>
        buildCoverageReviewScope({
          ...scopeInputs(),
          consumerConfiguration: { ...consumerConfiguration, source_digest: sourceDigest },
        }),
      ).toThrow(/consumer configuration origin is malformed/u);
    }
  });

  test('binds captured input digests, actual runtime metadata, environment and package identity', () => {
    const { access, identityCalls } = packageAccess();
    const built = buildCoverageReviewScope({ ...scopeInputs(), packageAccess: access });

    expect(built.configuration_fingerprint).toMatch(/^[a-f0-9]{64}$/u);
    expect(built).toMatchObject({
      source_fingerprint: 'a'.repeat(64),
      test_fingerprint: 'b'.repeat(64),
      tool_fingerprint: 'c'.repeat(64),
      runtime_executable_sha256: 'd'.repeat(64),
      environment_sha256: coverageReviewEnvironmentSha256({ PATH: '/qualified/bun', TEST_SETTING: 'one' }),
      bun_version: '1.4.3',
      provider: access.provider,
      platform: process.platform,
      architecture: process.arch,
      package_root_identity_sha256: sha256('package-identity'),
    });
    expect(Object.keys(built).sort()).toEqual([
      'architecture',
      'bun_version',
      'configuration_fingerprint',
      'environment_sha256',
      'package_root_identity_sha256',
      'platform',
      'provider',
      'runtime_executable_sha256',
      'source_fingerprint',
      'test_fingerprint',
      'tool_fingerprint',
    ]);
    expect(identityCalls).toHaveLength(2);
    expect(identityCalls[0]).toBe(identityCalls[1]);
  });

  test('changes with captured config digests, consumer origin, provider and actual environment', () => {
    const build = buildCoverageReviewScope;
    const original = build(scopeInputs());

    const changedConfigRows = configurationRows.map((row) =>
      row.path === 'package.json' ? { ...row, sha256: '8'.repeat(64) } : row,
    );

    const changedConfig = build({
      ...scopeInputs(),
      inputs: { ...scopeInputs().inputs, tool_inputs: changedConfigRows },
    });

    const consumerConfiguration = {
      repository_root: '/fixture/consumer',
      root_identity_sha256: '9'.repeat(64),
      source: '.vida/project.yaml' as const,
      source_digest: '0'.repeat(64),
    };

    const changedConsumer = build(scopeInputs({ consumerConfiguration }));
    const changedProviderAccess = packageAccess({ provider: 'fs-safe-windows' }).access;
    const changedProvider = build({ ...scopeInputs(), packageAccess: changedProviderAccess });
    const changedEnvironment = build(scopeInputs({ environment: { PATH: '/qualified/bun', TEST_SETTING: 'two' } }));

    expect(changedConfig.configuration_fingerprint).not.toBe(original.configuration_fingerprint);
    expect(changedConsumer.configuration_fingerprint).not.toBe(original.configuration_fingerprint);
    expect(changedProvider.provider).not.toBe(original.provider);
    expect(changedEnvironment.environment_sha256).not.toBe(original.environment_sha256);
  });

  test('rejects duplicate or missing captured configuration owner rows', () => {
    const build = buildCoverageReviewScope;
    const rows = scopeInputs().inputs.tool_inputs;
    expect(() => build(scopeInputs({ inputs: { ...scopeInputs().inputs, tool_inputs: [...rows, rows[0]!] } }))).toThrow(
      /configuration/i,
    );
    expect(() =>
      build(
        scopeInputs({
          inputs: { ...scopeInputs().inputs, tool_inputs: rows.filter((row) => row.path !== 'bun.lock') },
        }),
      ),
    ).toThrow(/configuration/i);
  });

  test('rejects package identity drift and returns no fabricated review resources or eligibility', () => {
    const unstable = packageAccess({ identities: ['before', 'after'] });
    expect(() => buildCoverageReviewScope({ ...scopeInputs(), packageAccess: unstable.access })).toThrow(/changed/i);

    const built = buildCoverageReviewScope(scopeInputs());
    expect(built).not.toHaveProperty('reviews');
    expect(built).not.toHaveProperty('shared_resources');
    expect(built).not.toHaveProperty('status');
  });
});

const review = (row: InputDigest, reviewScope = canonicalCoverageReviewScope(scope)) => ({
  test_file: row.path,
  test_sha256: row.sha256,
  review_scope_sha256: reviewScope,
  shared_resources: [resource],
  exclusive_run: false,
  reviewer_ref: 'review:coverage-resource-ownership',
});

const envelope = (rows: readonly InputDigest[], options: { scope?: unknown; reviews?: unknown } = {}) => {
  const boundScope = options.scope ?? scope;

  return {
    schema: 'VidaCoverageShardEligibility/v1',
    scope: boundScope,
    review_scope_sha256: canonicalCoverageReviewScope(boundScope),
    reviews: options.reviews ?? rows.map((row) => review(row)),
  };
};

describe('resolveCoverageShardEligibility', () => {
  test('accepts a complete current review and allows files sharing one resource in one serial assignment', () => {
    const selected = [input('a'), input('b', '8')];

    const result = resolveCoverageShardEligibility({
      mode: 'current',
      envelope: envelope(selected),
      selectedTests: selected,
      scope,
    });

    expect(result.status).toBe('eligible');
    expect(result.reviewScopeSha256).toBe(canonicalCoverageReviewScope(scope));
    const plan = result.status === 'eligible' ? result.plan : undefined;
    expect(plan?.waves).toHaveLength(1);
    expect(plan?.waves[0]?.assignments).toHaveLength(1);
    expect(plan?.waves[0]?.assignments[0]?.tests).toEqual(selected.map(({ path }) => path));
  });

  test('admits two independent assignments when every test has an explicit resource review', () => {
    const selected = ['a', 'b', 'c', 'd'].map((name) => input(name));
    const reviewed = selected.map((row) => ({ ...review(row), shared_resources: [] }));

    const result = resolveCoverageShardEligibility({
      mode: 'current',
      envelope: envelope(selected, { reviews: reviewed }),
      selectedTests: selected,
      scope,
    });

    const assignments = result.status === 'eligible' ? result.plan.waves[0]?.assignments : undefined;

    expect(result.status).toBe('eligible');
    expect(assignments).toHaveLength(2);
    expect(assignments?.flatMap((assignment) => assignment.tests).sort()).toEqual(
      selected.map(({ path }) => path).sort(),
    );
  });

  test('falls back for historical runs and never creates a shard plan', () => {
    const selected = [input('a')];

    const result = resolveCoverageShardEligibility({
      mode: 'historical',
      envelope: envelope(selected),
      selectedTests: selected,
      scope,
    });

    expect(result.status).toBe('serial-fallback');
    expect('plan' in result).toBe(false);
  });

  test.each([
    ['stale source scope with unchanged tests', { ...scope, source_fingerprint: '0'.repeat(64) }],
    ['different test fingerprint', { ...scope, test_fingerprint: '0'.repeat(64) }],
    ['different tool fingerprint', { ...scope, tool_fingerprint: '0'.repeat(64) }],
    ['different configuration', { ...scope, configuration_fingerprint: '0'.repeat(64) }],
    ['different runtime', { ...scope, runtime_executable_sha256: '0'.repeat(64) }],
    ['different environment', { ...scope, environment_sha256: '0'.repeat(64) }],
    ['different Bun version', { ...scope, bun_version: '1.4.2' }],
    ['different provider', { ...scope, provider: 'different-provider' }],
    ['different platform', { ...scope, platform: 'darwin' }],
    ['different architecture', { ...scope, architecture: 'arm64' }],
    ['different package owner', { ...scope, package_root_identity_sha256: '0'.repeat(64) }],
  ])('falls back for %s', (_label, changedScope) => {
    const selected = [input('a')];
    expect(
      resolveCoverageShardEligibility({
        mode: 'current',
        envelope: envelope(selected),
        selectedTests: selected,
        scope: changedScope,
      }).status,
    ).toBe('serial-fallback');
  });

  test.each(['duplicate', 'foreign', 'malformed', 'missing'])('falls back for %s review rows', (kind) => {
    const firstSelected = input('a');
    const selected = [firstSelected, input('b', '8')];
    let rows: unknown[] = selected.map((row) => review(row));

    if (kind === 'duplicate') rows = [rows[0]!, rows[0]!];

    if (kind === 'foreign') rows[1] = review(input('outside', '7'));

    if (kind === 'malformed') rows[0] = { ...review(firstSelected), shared_resources: ['../not-an-owner'] };

    if (kind === 'missing') rows.pop();
    expect(
      resolveCoverageShardEligibility({
        mode: 'current',
        envelope: envelope(selected, { reviews: rows }),
        selectedTests: selected,
        scope,
      }).status,
    ).toBe('serial-fallback');
  });

  test('falls back when planner output requires an exclusive or later wave', () => {
    const selected = [input('a'), input('b', '8')];
    const rows = selected.map((row) => ({ ...review(row), exclusive_run: row.path.endsWith('/b.test.ts') }));

    const result = resolveCoverageShardEligibility({
      mode: 'current',
      envelope: envelope(selected, { reviews: rows }),
      selectedTests: selected,
      scope,
    });

    expect(result.status).toBe('serial-fallback');
    expect('plan' in result).toBe(false);
  });

  test('falls back when resource bridging requires a later wave', () => {
    const selected = [input('a'), input('b', '8'), input('bridge', '7')];
    const firstResource = `package-root:${'1'.repeat(64)}`;
    const secondResource = `worktree:${'2'.repeat(64)}`;

    const rows = [
      { ...review(selected[0]!), shared_resources: [firstResource] },
      { ...review(selected[1]!), shared_resources: [secondResource] },
      { ...review(selected[2]!), shared_resources: [firstResource, secondResource] },
    ];

    const result = resolveCoverageShardEligibility({
      mode: 'current',
      envelope: envelope(selected, { reviews: rows }),
      selectedTests: selected,
      scope,
    });

    expect(result.status).toBe('serial-fallback');
    expect('plan' in result).toBe(false);
  });

  test('falls back for unknown envelope keys and invalid full-selection bindings', () => {
    const selected = [input('a')];
    const unknown = { ...envelope(selected), extra: true };
    const changedTests = [input('a', '0')];

    const unknownResult = resolveCoverageShardEligibility({
      mode: 'current',
      envelope: unknown,
      selectedTests: selected,
      scope,
    });

    const changedResult = resolveCoverageShardEligibility({
      mode: 'current',
      envelope: envelope(selected),
      selectedTests: changedTests,
      scope,
    });

    expect(unknownResult.status).toBe('serial-fallback');
    expect(changedResult.status).toBe('serial-fallback');
  });
});

describe('prepareCurrentCoverageShardLaunches', () => {
  test('binds reviewed host-state inputs to distinct caller and package scratch namespaces', () => {
    const partition = mutationPartitions().find(({ name }) => name === 'bun-host-state');

    if (!partition?.sources || !partition.tests) throw new Error('Host-state selection is missing.');

    const selection: Parameters<typeof focusedCoverageShardReview>[0] = {
      mode: 'focused-diagnostic',
      contour: partition.name,
      sources: [...partition.sources],
      tests: [...partition.tests],
    };

    const callback = focusedCoverageShardReview(selection);

    if (!callback) throw new Error('Reviewed host-state selection was not recognized.');

    const metadata = focusedCoverageReviewMetadata(selection, hostStateReviewedTestInputs);
    const testInputs = metadata.test_inputs;

    const hostScope = {
      ...scope,
      source_fingerprint: metadata.source_fingerprint,
      test_fingerprint: metadata.test_fingerprint,
      tool_fingerprint: metadata.tool_fingerprint,
      platform: 'linux',
      provider: 'linux-proc-fd',
    };

    const consumer = {
      repository_root: '/fixture/host-consumer',
      root_identity_sha256: '4'.repeat(64),
      source: 'agent-runtime.config.v1.yaml' as const,
      source_digest: 'agent-runtime.config.v1.yaml:' + '5'.repeat(64),
    };

    const envelope = callback({ metadata, scope: hostScope, consumer_configuration: consumer });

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
    expect(assignments?.flatMap(({ tests }) => tests).sort()).toEqual([...partition.tests].sort());
    const host = assignments?.find(({ tests }) => tests.includes('tests/bun/host-state.test.ts'));
    const stopped = assignments?.find(({ tests }) => tests.includes('tests/stopped-source-capture.test.ts'));

    const extracted = assignments?.find(({ tests }) =>
      tests.includes('tests/bun/host-state-completed-source-report-recovery.test.ts'),
    );

    const frontier = assignments?.find(({ tests }) =>
      tests.includes('tests/bun/host-state-completed-source-report-recovery-frontier.test.ts'),
    );

    const expiredIssued = assignments?.find(({ tests }) =>
      tests.includes('tests/bun/host-state-expired-issued-source-report-recovery.test.ts'),
    );

    const sessionProducer = assignments?.find(({ tests }) =>
      tests.includes('tests/bun/host-state-session-producer.test.ts'),
    );

    const currentV1 = assignments?.find(({ tests }) => tests.includes('tests/bun/host-state-current-v1.test.ts'));

    expect(host?.shard_id).toBeDefined();
    expect(stopped?.shard_id).toBeDefined();
    expect(extracted?.shard_id).toBe(host?.shard_id);
    expect(frontier?.shard_id).toBe(host?.shard_id);
    expect(expiredIssued?.shard_id).toBe(host?.shard_id);
    expect(sessionProducer?.shard_id).toBe(host?.shard_id);
    expect(currentV1?.shard_id).toBe(host?.shard_id);
    expect(stopped?.shard_id).not.toBe(host?.shard_id);

    const callerNamespace = 'namespace:' + consumer.root_identity_sha256;
    const packageTmpNamespace = 'namespace:' + sha256(hostScope.package_root_identity_sha256 + '\0.tmp');

    expect(host?.shared_resources).toEqual([callerNamespace]);
    expect(stopped?.shared_resources).toEqual([packageTmpNamespace]);
    expect(callback({ metadata, scope: hostScope })).toBeNull();
    expect(
      callback({ metadata, scope: { ...hostScope, platform: 'win32' }, consumer_configuration: consumer }),
    ).toBeNull();
    expect(
      callback({
        metadata,
        scope: { ...hostScope, provider: 'cooperative-fallback' },
        consumer_configuration: consumer,
      }),
    ).toBeNull();
    expect(
      callback({
        metadata,
        scope: hostScope,
        consumer_configuration: { ...consumer, root_identity_sha256: 'invalid' },
      }),
    ).toBeNull();

    const staleMetadata = {
      ...metadata,
      test_inputs: testInputs.map((row, index) => (index === 0 ? { ...row, sha256: 'f'.repeat(64) } : row)),
    };

    expect(callback({ metadata: staleMetadata, scope: hostScope, consumer_configuration: consumer })).toBeNull();
    expect(
      callback({
        metadata: { ...metadata, sources: metadata.sources.slice(1) },
        scope: hostScope,
        consumer_configuration: consumer,
      }),
    ).toBeNull();
    expect(focusedCoverageShardReview({ ...selection, sources: selection.sources.slice(1) })).toBeUndefined();
    expect(focusedCoverageShardReview({ ...selection, tests: selection.tests.slice(1) })).toBeUndefined();
  });

  test('reviews only the digest-pinned main runtime core selection for two isolated workers', () => {
    const partition = mutationPartitions().find(({ name }) => name === 'main-runtime-core');
    expect(partition).toBeDefined();

    if (!partition?.sources || !partition.tests) throw new Error('Main runtime core selection is missing.');

    const selection: Parameters<typeof focusedCoverageShardReview>[0] = {
      mode: 'focused-diagnostic',
      contour: partition.name,
      sources: [...partition.sources],
      tests: [...partition.tests],
    };

    const callback = focusedCoverageShardReview(selection);
    expect(callback).toBeDefined();

    if (!callback) throw new Error('Reviewed main runtime core selection was not recognized.');

    const metadata = focusedCoverageReviewMetadata(selection, mainRuntimeCoreReviewedTestInputs);
    const testInputs = metadata.test_inputs;

    const reviewedScope = {
      ...scope,
      source_fingerprint: metadata.source_fingerprint,
      test_fingerprint: metadata.test_fingerprint,
      tool_fingerprint: metadata.tool_fingerprint,
    };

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

    const staleMetadata = {
      ...metadata,
      test_inputs: testInputs.map((entry, index) => (index === 0 ? { ...entry, sha256: 'f'.repeat(64) } : entry)),
    };

    expect(callback({ metadata: staleMetadata, scope: reviewedScope })).toBeNull();
    expect(focusedCoverageShardReview({ ...selection, contour: 'another-contour' })).toBeUndefined();
  });

  test('reads the fixed review artifact and prepares two fixture assignments without creating outputs', () => {
    const fixture = currentShardPolicyFixture();
    let passed = false;

    try {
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
      expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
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

      passed = true;
    } finally {
      if (passed) rmSync(fixture.root, { recursive: true, force: true });
      else console.error('Preserved failed current shard policy fixture at ' + fixture.root);
    }
  });

  test('binds focused shard config, preload and manifest to the diagnostic snapshot root', () => {
    const fixture = currentShardPolicyFixture();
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

    let passed = false;

    try {
      writeCurrentShardReview(fixture, { inputs });
      const prepared = callCurrentShardBuilder(fixture, { inputs });

      expect(prepared.status).toBe('prepared');

      if (prepared.status !== 'prepared') throw new Error('Focused fixture review was not admitted.');
      const runDirectory = path.join(runOutputRoot, 'runs', fixture.runId);
      const snapshotDirectory = path.join(runDirectory, 'snapshot');
      expect(prepared.binding.snapshot_directory).toBe(snapshotDirectory);
      expect(existsSync(runDirectory)).toBe(false);

      for (const invocation of prepared.binding.shard_invocations) {
        expect(invocation.output_paths.receipt_directory).toBe(
          path.join(runDirectory, 'processes', invocation.shard_id),
        );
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

      passed = true;
    } finally {
      if (passed) rmSync(fixture.root, { recursive: true, force: true });
      else console.error('Preserved failed focused shard path fixture at ' + fixture.root);
    }
  });

  test('offers copied captured metadata and the current owner scope to an optional review callback', () => {
    const fixture = currentShardPolicyFixture();
    const extraMetadata = { nested: { value: 'preserved' } };
    Object.assign(fixture.inputs, { extraMetadata });
    let passed = false;

    try {
      const expectedScope = buildCoverageReviewScope({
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

      const expectedScopeHash = canonicalCoverageReviewScope(expectedScope);

      const expectedEnvelope = envelope(fixture.testInputs, {
        scope: expectedScope,
        reviews: fixture.testInputs.map((row) => ({
          ...review(row, expectedScopeHash),
          shared_resources: [],
        })),
      });

      let callbackCount = 0;

      const prepared = callCurrentShardBuilder(fixture, {
        reviewCurrentInputs: (review) => {
          callbackCount++;
          const { metadata, scope: actualScope } = review;
          expect(Object.isFrozen(metadata)).toBe(true);
          expect(Object.isFrozen(metadata.sources)).toBe(true);
          expect(Object.isFrozen(metadata.sources[0])).toBe(true);
          expect(Object.isFrozen(metadata.tests)).toBe(true);
          expect(Object.isFrozen(metadata.test_selection)).toBe(true);
          expect(Object.isFrozen(metadata.test_selection.tests)).toBe(true);
          expect(Object.isFrozen(metadata.test_inputs)).toBe(true);
          expect(Object.isFrozen(metadata.test_inputs[0])).toBe(true);
          expect(Object.isFrozen(metadata.tool_inputs)).toBe(true);
          expect(Object.isFrozen(metadata.tool_inputs[0])).toBe(true);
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
      expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
      passed = true;
    } finally {
      if (passed) rmSync(fixture.root, { recursive: true, force: true });
      else console.error('Preserved review callback fixture at ' + fixture.root);
    }
  });

  test.each([
    ['malformed', null, 'eligibility-envelope-malformed'],
    [
      'stale',
      {
        schema: 'VidaCoverageShardEligibility/v1',
        scope: { ...scope, source_fingerprint: '8'.repeat(64) },
        review_scope_sha256: canonicalCoverageReviewScope(scope),
        reviews: [],
      },
      'review-scope-stale-or-mismatched',
    ],
  ] as const)(
    'keeps serial fallback when the optional review callback returns %s eligibility',
    (_label, eligibility, reason) => {
      const fixture = currentShardPolicyFixture();
      let passed = false;

      try {
        let callbackCount = 0;

        const result = callCurrentShardBuilder(fixture, {
          reviewCurrentInputs: () => {
            callbackCount++;

            return eligibility;
          },
        });

        expect(result.status).toBe('serial-fallback');
        expect('launches' in result).toBe(false);
        expect(callbackCount).toBe(1);

        if (result.status !== 'serial-fallback') throw new Error('Invalid callback eligibility did not fall back.');
        expect(result.reason).toBe(reason);
        expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
        passed = true;
      } finally {
        if (passed) rmSync(fixture.root, { recursive: true, force: true });
        else console.error('Preserved invalid review callback fixture at ' + fixture.root);
      }
    },
  );

  test('does not infer resource approval when the callback returns an incomplete current review', () => {
    const fixture = currentShardPolicyFixture();
    let passed = false;

    try {
      const currentScope = buildCoverageReviewScope({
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

      let callbackCount = 0;

      const result = callCurrentShardBuilder(fixture, {
        reviewCurrentInputs: () => {
          callbackCount++;

          return envelope([], { scope: currentScope, reviews: [] });
        },
      });

      expect(result.status).toBe('serial-fallback');
      expect(callbackCount).toBe(1);

      if (result.status !== 'serial-fallback') throw new Error('Incomplete review did not fall back.');
      expect(result.reason).toBe('review-selection-incomplete');
      expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
      passed = true;
    } finally {
      if (passed) rmSync(fixture.root, { recursive: true, force: true });
      else console.error('Preserved incomplete review callback fixture at ' + fixture.root);
    }
  });

  test('omits consumer configuration when the owner did not capture a binding', () => {
    const fixture = currentShardPolicyFixture();
    let passed = false;

    try {
      let callbackCount = 0;

      const result = callCurrentShardBuilder(fixture, {
        omitConsumerConfiguration: true,
        reviewCurrentInputs: (review) => {
          callbackCount++;
          expect(Object.hasOwn(review, 'consumer_configuration')).toBe(false);

          return null;
        },
      });

      expect(callbackCount).toBe(1);
      expect(result.status).toBe('serial-fallback');

      if (result.status !== 'serial-fallback') throw new Error('Malformed callback result did not fall back.');
      expect(result.reason).toBe('eligibility-envelope-malformed');
      passed = true;
    } finally {
      if (passed) rmSync(fixture.root, { recursive: true, force: true });
      else console.error('Preserved missing consumer binding review fixture at ' + fixture.root);
    }
  });

  test('treats an asynchronous callback result as a malformed eligibility envelope', () => {
    const fixture = currentShardPolicyFixture();
    let passed = false;

    try {
      let callbackCount = 0;

      const result = callCurrentShardBuilder(fixture, {
        reviewCurrentInputs: () => {
          callbackCount++;

          return Promise.resolve(envelope(fixture.testInputs));
        },
      });

      expect(result.status).toBe('serial-fallback');
      expect(callbackCount).toBe(1);

      if (result.status !== 'serial-fallback') throw new Error('Asynchronous callback result did not fall back.');
      expect(result.reason).toBe('eligibility-envelope-malformed');
      expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
      passed = true;
    } finally {
      if (passed) rmSync(fixture.root, { recursive: true, force: true });
      else console.error('Preserved asynchronous review callback fixture at ' + fixture.root);
    }
  });

  test.each(['missing', 'unreadable', 'malformed'] as const)(
    'keeps serial fallback before output allocation for a %s review artifact',
    (artifactState) => {
      const fixture = currentShardPolicyFixture();
      let passed = false;

      try {
        if (artifactState === 'unreadable') mkdirSync(fixture.artifactPath, { recursive: true });

        if (artifactState === 'malformed') {
          mkdirSync(path.dirname(fixture.artifactPath), { recursive: true });
          writeFileSync(fixture.artifactPath, '{');
        }

        const result = callCurrentShardBuilder(fixture);
        expect(result.status).toBe('serial-fallback');
        expect('launches' in result).toBe(false);
        expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
        passed = true;
      } finally {
        if (passed) rmSync(fixture.root, { recursive: true, force: true });
        else console.error(`Preserved ${artifactState} current shard policy fixture at ${fixture.root}`);
      }
    },
  );

  test('keeps serial fallback before output allocation for stale config, environment or package identity', () => {
    const fixture = currentShardPolicyFixture();
    const foreignPackageRoot = mkdtempSync(path.join(os.tmpdir(), 'coverage-current-shard-foreign-package-'));
    let passed = false;

    try {
      writeCurrentShardReview(fixture);

      const changedToolInputs = fixture.inputs.tool_inputs.map((row) =>
        row.path === 'package.json' ? { ...row, sha256: '6'.repeat(64) } : row,
      );

      expect(
        callCurrentShardBuilder(fixture, {
          inputs: {
            ...fixture.inputs,
            tool_inputs: changedToolInputs,
            tool_fingerprint: sha256(JSON.stringify(changedToolInputs)),
          },
        }).status,
      ).toBe('serial-fallback');
      expect(
        callCurrentShardBuilder(fixture, {
          environment: { ...fixture.environment, NODE_ENV: 'development' },
        }).status,
      ).toBe('serial-fallback');
      writeCurrentShardReview(fixture, { packageRoot: foreignPackageRoot });
      expect(callCurrentShardBuilder(fixture).status).toBe('serial-fallback');
      expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
      passed = true;
    } finally {
      if (passed) {
        rmSync(fixture.root, { recursive: true, force: true });
        rmSync(foreignPackageRoot, { recursive: true, force: true });
      } else
        console.error(`Preserved stale current shard policy fixtures at ${fixture.root} and ${foreignPackageRoot}`);
    }
  });

  test('rejects ambient BUN_OPTIONS before allocating outputs', () => {
    const fixture = currentShardPolicyFixture();
    let passed = false;

    try {
      writeCurrentShardReview(fixture);
      expect(() =>
        callCurrentShardBuilder(fixture, {
          environment: { ...fixture.environment, BUN_OPTIONS: '--bail=1' },
        }),
      ).toThrow('Ambient BUN_OPTIONS');
      expect(existsSync(path.join(fixture.root, 'coverage', 'bun-unified', 'runs', fixture.runId))).toBe(false);
      passed = true;
    } finally {
      if (passed) rmSync(fixture.root, { recursive: true, force: true });
      else console.error('Preserved ambient BUN_OPTIONS current shard policy fixture at ' + fixture.root);
    }
  });
});

describe('prepareCoverageShardLaunches', () => {
  const selected = [input('a'), input('b', '8')];
  const syntheticRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-synthetic-root');
  const externalRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-external-root');
  const otherExternalRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-other-external-root');
  const foreignRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-foreign-root');

  type EligibilityFixture = ReturnType<typeof envelope>;

  const reviewedEnvelope = (environment: NodeJS.ProcessEnv) => {
    const actualScope = {
      ...scope,
      environment_sha256: coverageReviewEnvironmentSha256({ ...environment, TMPDIR: externalRoot }, true),
    };

    return envelope(selected, {
      scope: actualScope,
      reviews: selected.map((row) => ({
        ...review(row, canonicalCoverageReviewScope(actualScope)),
        shared_resources: [],
      })),
    });
  };

  const prepare = (
    environment: NodeJS.ProcessEnv,
    boundEligibility: EligibilityFixture | null = reviewedEnvelope(environment),
  ) =>
    prepareCoverageShardLaunches({
      root: syntheticRoot,
      temporary_root: externalRoot,
      run_id: '11111111-1111-1111-1111-111111111111',
      scope: {
        ...scope,
        environment_sha256: coverageReviewEnvironmentSha256({ ...environment, TMPDIR: externalRoot }, true),
      },
      selected_test_inputs: selected,
      eligibility: boundEligibility,
      environment,
      wrapped_invocation: true,
    });

  test('seals complete serial assignments and separate outputs before the supervisor receives them', () => {
    const environment = { NODE_ENV: 'test', PATH: '/qualified/bun', BUN_OPTIONS: '' };
    const result = prepare(environment);
    expect(result.status).toBe('prepared');

    if (result.status !== 'prepared') throw new Error('Synthetic complete review was denied.');
    expect(result.launches).toHaveLength(2);
    expect(result.binding.tests).toEqual(selected.map(({ path: file }) => file));
    const outputs = result.invocations.flatMap(({ output_paths }) => Object.values(output_paths));
    expect(new Set(outputs).size).toBe(10);

    for (const [index, launch] of result.launches.entries()) {
      const invocation = result.invocations[index]!;
      expect(launch.args).toEqual(invocation.argv);
      expect(launch.args).toContain('--no-isolate');
      expect(launch.args).toContain('--parallel=1');
      expect(launch.args.slice(1, 3)).toEqual(['--timeout', '5000']);
      expect(launch.env.BUN_TEST_WORKER_ID).toBe('1');
      expect(launch.env.JEST_WORKER_ID).toBe('1');
      expect(launch.env.BUN_OPTIONS).toBeUndefined();
      expect(launch.env.TMPDIR).toBe(invocation.output_paths.temp_directory);
      expect(invocation.environment_sha256).toBe(coverageEnvironmentSha256(launch.env));
      expect(Object.isFrozen(launch.env)).toBe(true);
      expect(Object.isFrozen(launch.args)).toBe(true);
      expect(Object.isFrozen(invocation.output_paths)).toBe(true);
    }

    environment.PATH = '/changed';
    expect(result.launches[0]!.env.PATH).toBe('/qualified/bun');
    expect(result.launches.flatMap(({ args }) => args.filter((arg) => arg.startsWith('./tests/'))).sort()).toEqual(
      selected.map(({ path: file }) => './' + file),
    );
  });

  test('prepared launches reuse reviewed clock policy while sealing each exact changed child environment', () => {
    const first = clockEnvironment(1000000, 299000);
    const second = clockEnvironment(2000000, 298000);
    const review = reviewedEnvelope(first);
    const initial = prepare(first, review);
    const changed = prepare(second, review);
    expect(initial.status).toBe('prepared');
    expect(changed.status).toBe('prepared');

    if (initial.status !== 'prepared' || changed.status !== 'prepared')
      throw new Error('Consistent clock policy denied.');
    expect(initial.plan).toEqual(changed.plan);

    const direct = prepareCoverageShardLaunches({
      root: syntheticRoot,
      temporary_root: externalRoot,
      run_id: '11111111-1111-1111-1111-111111111111',
      scope: {
        ...scope,
        environment_sha256: coverageReviewEnvironmentSha256({ ...first, TMPDIR: externalRoot }, true),
      },
      selected_test_inputs: selected,
      eligibility: review,
      environment: first,
    });

    expect(direct).toMatchObject({ status: 'serial-fallback', reason: 'review-environment-stale-or-mismatched' });

    for (const [index, invocation] of changed.invocations.entries()) {
      expect(invocation.environment_sha256).toBe(coverageEnvironmentSha256(changed.launches[index]!.env));
      expect(invocation.environment_sha256).not.toBe(initial.invocations[index]!.environment_sha256);
    }

    expect(prepare(clockEnvironment(2000000, 298000, '300000'), review).status).toBe('serial-fallback');
    const limited = clockEnvironment(1000000, 299000, null, '2000000');
    expect(coverageReviewEnvironmentSha256(limited, true)).not.toBe(coverageReviewEnvironmentSha256(first, true));
  });

  test('returns serial fallback for missing reviews and denies ambient selection modifiers before launch', () => {
    const missing = prepare({}, null);
    expect(missing.status).toBe('serial-fallback');
    expect('launches' in missing).toBe(false);
    expect(() => prepare({ BUN_OPTIONS: '--bail=1' })).toThrow('Ambient BUN_OPTIONS');
    expect(prepare({ VIDA_FRONTIER_PHASE_TRACE: '1' }, reviewedEnvelope({})).status).toBe('serial-fallback');

    const changedEnvironment = prepareCoverageShardLaunches({
      root: syntheticRoot,
      temporary_root: externalRoot,
      run_id: '11111111-1111-1111-1111-111111111111',
      scope: { ...scope, environment_sha256: coverageEnvironmentSha256({ TMPDIR: externalRoot }) },
      selected_test_inputs: selected,
      eligibility: reviewedEnvelope({}),
      environment: { VIDA_FRONTIER_PHASE_TRACE: '1' },
    });

    expect(changedEnvironment).toMatchObject({
      status: 'serial-fallback',
      reason: 'review-environment-stale-or-mismatched',
    });
    expect(changedEnvironment.status === 'serial-fallback' ? changedEnvironment.reviewScopeSha256 : undefined).toBe(
      canonicalCoverageReviewScope({
        ...scope,
        environment_sha256: coverageEnvironmentSha256({ TMPDIR: externalRoot }),
      }),
    );

    const changedTemporaryRoot = prepareCoverageShardLaunches({
      root: syntheticRoot,
      temporary_root: otherExternalRoot,
      run_id: '11111111-1111-1111-1111-111111111111',
      scope: { ...scope, environment_sha256: coverageEnvironmentSha256({ TMPDIR: externalRoot }) },
      selected_test_inputs: selected,
      eligibility: reviewedEnvelope({}),
      environment: {},
    });

    expect(changedTemporaryRoot.status).toBe('serial-fallback');
    expect('launches' in changedTemporaryRoot).toBe(false);
  });

  test.each(['cwd', 'preload', 'layout', 'temp-root'])(
    'launch guard denies altered %s before output allocation',
    (alteration) => {
      const result = prepare({});

      if (result.status !== 'prepared') throw new Error('Synthetic complete review was denied.');
      const binding = structuredClone(result.binding);
      const invocation = binding.shard_invocations[0]!;

      if (alteration === 'cwd') invocation.cwd = foreignRoot;

      if (alteration === 'preload') {
        const index = invocation.argv.indexOf('--preload');
        invocation.argv.splice(index, 2);
      }

      if (alteration === 'layout') {
        invocation.output_paths.log_file = path.join(foreignRoot, 'child.log');
      }

      binding.assignment_plan_sha256 = coverageAssignmentPlanSha256(result.plan, binding.shard_invocations);
      expect(() =>
        validateCoverageShardLaunchBinding(
          binding,
          result.plan,
          syntheticRoot,
          alteration === 'temp-root' ? path.join(syntheticRoot, 'tmp') : externalRoot,
        ),
      ).toThrow(/canonical|outside|omits/u);
    },
  );
});
