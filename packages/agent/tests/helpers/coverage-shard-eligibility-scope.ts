import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCoverageReviewScope, captureCoverageConsumerBinding } from '../../tooling/coverage-consumer-binding.ts';
import {
  canonicalCoverageReviewScope,
  resolveCoverageShardEligibility,
} from '../../tooling/coverage-shard-eligibility.ts';
import type { InputDigest } from '../../tooling/bun-coverage-evidence.ts';
import { coverageReviewEnvironmentSha256, sha256 } from '../../tooling/bun-coverage-evidence.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import type { SafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { scope, input, configurationRows, review, envelope } from './coverage-shard-eligibility-fixture.ts';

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
  packageAccess: overrides.packageAccess ?? packageAccess().access,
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

export async function loaderOrigin() {
  const packageRoot = path.resolve(import.meta.dirname, '../..');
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
}

export function scopeIdentity() {
  const { access, identityCalls } = packageAccess();
  const built = buildCoverageReviewScope(scopeInputs({ packageAccess: access }));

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
}

export function scopeChanges() {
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
  const changedProvider = build(scopeInputs({ packageAccess: changedProviderAccess }));
  const changedEnvironment = build(scopeInputs({ environment: { PATH: '/qualified/bun', TEST_SETTING: 'two' } }));

  expect(changedConfig.configuration_fingerprint).not.toBe(original.configuration_fingerprint);
  expect(changedConsumer.configuration_fingerprint).not.toBe(original.configuration_fingerprint);
  expect(changedProvider.provider).not.toBe(original.provider);
  expect(changedEnvironment.environment_sha256).not.toBe(original.environment_sha256);
}

export function invalidOwners() {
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
}

export function identityDrift() {
  const unstable = packageAccess({ identities: ['before', 'after'] });
  expect(() => buildCoverageReviewScope(scopeInputs({ packageAccess: unstable.access }))).toThrow(/changed/i);

  const built = buildCoverageReviewScope(scopeInputs());
  expect(built).not.toHaveProperty('reviews');
  expect(built).not.toHaveProperty('shared_resources');
  expect(built).not.toHaveProperty('status');
}

export function currentEligibility(
  selectedTests: readonly InputDigest[],
  reviewed: ReturnType<typeof envelope>,
  currentScope: typeof scope = scope,
) {
  return resolveCoverageShardEligibility({ mode: 'current', envelope: reviewed, selectedTests, scope: currentScope });
}

function expectSerialFallback(
  result: ReturnType<typeof resolveCoverageShardEligibility>,
  reason: 'historical-mode' | 'plan-requires-serial-wave',
) {
  expect(result.reason).toBe(reason);
  expect(result.status).toBe('serial-fallback');
  expect('plan' in result).toBe(false);
}

export function serialAssignment() {
  const selected = [input('a'), input('b', '8')];

  const result = currentEligibility(selected, envelope(selected));

  expect(result.status).toBe('eligible');
  expect(result.reviewScopeSha256).toBe(canonicalCoverageReviewScope(scope));
  const plan = result.status === 'eligible' ? result.plan : undefined;
  expect(plan?.waves).toHaveLength(1);
  expect(plan?.waves[0]?.assignments).toHaveLength(1);
  expect(plan?.waves[0]?.assignments[0]?.tests).toEqual(selected.map(({ path }) => path));
}

export function independentAssignments() {
  const selected = ['a', 'b', 'c', 'd'].map((name) => input(name));
  const reviewed = selected.map((row) => ({ ...review(row), shared_resources: [] }));

  const result = currentEligibility(selected, envelope(selected, { reviews: reviewed }));

  const assignments = result.status === 'eligible' ? result.plan.waves[0]?.assignments : undefined;

  expect(result.status).toBe('eligible');
  expect(assignments).toHaveLength(2);
  expect(assignments?.flatMap((assignment) => assignment.tests).sort()).toEqual(
    selected.map(({ path }) => path).sort(),
  );
}

export function historicalFallback() {
  const selected = [input('a')];

  const result = resolveCoverageShardEligibility({
    mode: 'historical',
    envelope: envelope(selected),
    selectedTests: selected,
    scope,
  });

  expectSerialFallback(result, 'historical-mode');
}

export function exclusiveWave() {
  const selected = [input('a'), input('b', '8')];
  const rows = selected.map((row) => ({ ...review(row), exclusive_run: row.path.endsWith('/b.test.ts') }));

  const result = currentEligibility(selected, envelope(selected, { reviews: rows }));

  expectSerialFallback(result, 'plan-requires-serial-wave');
}

export function resourceBridge() {
  const selected = [input('a'), input('b', '8'), input('bridge', '7')];
  const firstResource = `package-root:${'1'.repeat(64)}`;
  const secondResource = `worktree:${'2'.repeat(64)}`;

  const rows = [
    { ...review(selected[0]!), shared_resources: [firstResource] },
    { ...review(selected[1]!), shared_resources: [secondResource] },
    { ...review(selected[2]!), shared_resources: [firstResource, secondResource] },
  ];

  const result = currentEligibility(selected, envelope(selected, { reviews: rows }));

  expectSerialFallback(result, 'plan-requires-serial-wave');
}

export function invalidSelection() {
  const selected = [input('a')];
  const unknown = { ...envelope(selected), extra: true };
  const changedTests = [input('a', '0')];

  const unknownResult = currentEligibility(selected, unknown);

  const changedResult = currentEligibility(changedTests, envelope(selected));

  expect(unknownResult.status).toBe('serial-fallback');
  expect(changedResult.status).toBe('serial-fallback');
}
