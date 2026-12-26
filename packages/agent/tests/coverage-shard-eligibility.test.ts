import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalCoverageReviewScope } from '../tooling/coverage-shard-eligibility.ts';
import {
  coverageEnvironmentSha256,
  coverageReviewEnvironmentSha256,
  sha256,
} from '../tooling/bun-coverage-evidence.ts';
import { prepareCoverageShardLaunches } from '../tooling/run-bun-coverage.ts';
import {
  coverageAssignmentPlanSha256,
  validateCoverageShardLaunchBinding,
} from '../tooling/coverage-shard-evidence.ts';
import {
  scope,
  input,
  independentReview,
  currentShardPolicyFixture,
  writeCurrentShardReview,
  callCurrentShardBuilder,
  review,
  envelope,
  withPolicyFixture,
  expectNoRunDirectory,
  expectedCallbackScope,
  expectReviewFallback,
} from './helpers/coverage-shard-eligibility-fixture.ts';
import * as eligibility from './helpers/coverage-shard-eligibility-scope.ts';
import * as launch from './helpers/coverage-shard-eligibility-current.ts';

const clockPolicy = (
  issuedAt: number,
  budget: number,
  originalDuration: string | null = null,
  originalExpiry: string | null = null,
) => ({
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

test('review-base hashes normalize consistent generated clocks while exact child hashes remain distinct', () => {
  const first = clockEnvironment(1000000, 299000);
  const second = clockEnvironment(2000000, 298000);
  const base = coverageReviewEnvironmentSha256(first, true);
  expect(base).toBe(coverageReviewEnvironmentSha256(second, true));
  expect(coverageEnvironmentSha256(first)).not.toBe(coverageEnvironmentSha256(second));
  expect(coverageReviewEnvironmentSha256(clockEnvironment(1000000, 299000, '300000'), true)).not.toBe(base);
  expect(coverageReviewEnvironmentSha256({ ...first, VIDA_FRONTIER_PHASE_TRACE: '1' }, true)).not.toBe(base);
  expect(coverageReviewEnvironmentSha256({ ...first, UNRECOGNIZED_SWITCH: '1' }, true)).not.toBe(base);
  expect(coverageReviewEnvironmentSha256({ ...first, NODE_ENV: 'test', TZ: 'Etc/UTC' }, true)).toBe(base);
  expect(coverageReviewEnvironmentSha256(first)).toBe(coverageEnvironmentSha256(first));
});

test('review-base hashing keeps malformed or inconsistent clocks exact', () => {
  const first = clockEnvironment(1000000, 299000);
  const original = clockPolicy(1000000, 299000);

  const changedPolicy = (
    change: Partial<Record<keyof typeof original | 'extra', string | number | boolean | null>>,
  ) => ({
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
  test.each([
    ['preserves the real loader origin digest instead of assuming a bare hash', eligibility.loaderOrigin],
    [
      'binds captured input digests, actual runtime metadata, environment and package identity',
      eligibility.scopeIdentity,
    ],
    [
      'changes with captured config digests, consumer origin, provider and actual environment',
      eligibility.scopeChanges,
    ],
    ['rejects duplicate or missing captured configuration owner rows', eligibility.invalidOwners],
    [
      'rejects package identity drift and returns no fabricated review resources or eligibility',
      eligibility.identityDrift,
    ],
  ] as const)('%s', (_title, check) => check());
});

describe('resolveCoverageShardEligibility', () => {
  test.each([
    [
      'accepts a complete current review and allows files sharing one resource in one serial assignment',
      eligibility.serialAssignment,
    ],
    [
      'admits two independent assignments when every test has an explicit resource review',
      eligibility.independentAssignments,
    ],
    ['falls back for historical runs and never creates a shard plan', eligibility.historicalFallback],
    ['falls back when planner output requires an exclusive or later wave', eligibility.exclusiveWave],
    ['falls back when resource bridging requires a later wave', eligibility.resourceBridge],
    ['falls back for unknown envelope keys and invalid full-selection bindings', eligibility.invalidSelection],
  ] as const)('%s', (_title, check) => check());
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
  ] as const)('falls back for %s', (_label, changedScope) => {
    const selected = [input('a')];
    expect(eligibility.currentEligibility(selected, envelope(selected), changedScope).status).toBe('serial-fallback');
  });

  test.each(['duplicate', 'foreign', 'malformed', 'missing'])('falls back for %s review rows', (kind) => {
    const firstSelected = input('a');
    const selected = [firstSelected, input('b', '8')];
    let rows: unknown[] = selected.map((row) => review(row));

    if (kind === 'duplicate') rows = [rows[0]!, rows[0]!];

    if (kind === 'foreign') rows[1] = review(input('outside', '7'));

    if (kind === 'malformed') rows[0] = { ...review(firstSelected), shared_resources: ['../not-an-owner'] };

    if (kind === 'missing') rows.pop();
    expect(eligibility.currentEligibility(selected, envelope(selected, { reviews: rows })).status).toBe(
      'serial-fallback',
    );
  });
});

describe('prepareCurrentCoverageShardLaunches', () => {
  test.each([
    ['binds reviewed host-state inputs to distinct caller and package scratch namespaces', launch.hostNamespaces],
    ['reviews only the digest-pinned main runtime core selection for two isolated workers', launch.coreWorkers],
    [
      'reads the fixed review artifact and prepares two fixture assignments without creating outputs',
      launch.fixedReview,
    ],
    ['binds focused shard config, preload and manifest to the diagnostic snapshot root', launch.diagnosticSnapshot],
    [
      'offers copied captured metadata and the current owner scope to an optional review callback',
      launch.capturedMetadata,
    ],
  ] as const)('%s', (_title, check) => check());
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
      withPolicyFixture('invalid review callback', (fixture) => {
        expectReviewFallback(fixture, () => eligibility, reason);
      });
    },
  );
  test('does not infer resource approval when the callback returns an incomplete current review', () => {
    withPolicyFixture('incomplete review callback', (fixture) => {
      const currentScope = expectedCallbackScope(fixture);
      expectReviewFallback(
        fixture,
        () => envelope([], { scope: currentScope, reviews: [] }),
        'review-selection-incomplete',
      );
    });
  });
  test('omits consumer configuration when the owner did not capture a binding', () => {
    withPolicyFixture('missing consumer binding review', (fixture) => {
      expectReviewFallback(
        fixture,
        (review) => {
          expect(Object.hasOwn(review, 'consumer_configuration')).toBe(false);

          return null;
        },
        'eligibility-envelope-malformed',
        true,
      );
    });
  });
  test('treats an asynchronous callback result as a malformed eligibility envelope', () => {
    withPolicyFixture('asynchronous review callback', (fixture) => {
      expectReviewFallback(
        fixture,
        () => Promise.resolve(envelope(fixture.testInputs)),
        'eligibility-envelope-malformed',
      );
    });
  });
  test.each(['missing', 'unreadable', 'malformed'] as const)(
    'keeps serial fallback before output allocation for a %s review artifact',
    (artifactState) => {
      withPolicyFixture(`${artifactState} current shard policy`, (fixture) => {
        if (artifactState === 'unreadable') mkdirSync(fixture.artifactPath, { recursive: true });

        if (artifactState === 'malformed') {
          mkdirSync(path.dirname(fixture.artifactPath), { recursive: true });
          writeFileSync(fixture.artifactPath, '{');
        }

        const result = callCurrentShardBuilder(fixture);
        expect(result.status).toBe('serial-fallback');
        expect('launches' in result).toBe(false);
        expectNoRunDirectory(fixture);
      });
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
      expectNoRunDirectory(fixture);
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
    withPolicyFixture('ambient BUN_OPTIONS current shard policy', (fixture) => {
      writeCurrentShardReview(fixture);
      expect(() =>
        callCurrentShardBuilder(fixture, {
          environment: { ...fixture.environment, BUN_OPTIONS: '--bail=1' },
        }),
      ).toThrow('Ambient BUN_OPTIONS');
      expectNoRunDirectory(fixture);
    });
  });
});

describe('prepareCoverageShardLaunches', () => {
  const selected = [input('a'), input('b', '8')];
  const syntheticRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-synthetic-root');
  const externalRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-external-root');
  const otherExternalRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-other-external-root');
  const foreignRoot = path.resolve(os.tmpdir(), 'coverage-shard-eligibility-foreign-root');

  type EligibilityFixture = ReturnType<typeof envelope>;

  const launchScope = (environment: NodeJS.ProcessEnv) => ({
    ...scope,
    environment_sha256: coverageReviewEnvironmentSha256({ ...environment, TMPDIR: externalRoot }, true),
  });

  const reviewedEnvelope = (environment: NodeJS.ProcessEnv) => independentReview(selected, launchScope(environment));

  const launchInputs = () => ({
    root: syntheticRoot,
    temporary_root: externalRoot,
    run_id: '11111111-1111-1111-1111-111111111111',
    selected_test_inputs: selected,
  });

  const prepare = (
    environment: NodeJS.ProcessEnv,
    boundEligibility: EligibilityFixture | null = reviewedEnvelope(environment),
  ) =>
    prepareCoverageShardLaunches({
      ...launchInputs(),
      scope: launchScope(environment),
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
      ...launchInputs(),
      scope: launchScope(first),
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

    const directInputs = () => ({
      ...launchInputs(),
      scope: { ...scope, environment_sha256: coverageEnvironmentSha256({ TMPDIR: externalRoot }) },
      eligibility: reviewedEnvelope({}),
    });

    const changedEnvironment = prepareCoverageShardLaunches({
      ...directInputs(),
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
      ...directInputs(),
      temporary_root: otherExternalRoot,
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
