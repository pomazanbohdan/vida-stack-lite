import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { assertCodexDesktopAdapterContract, type HostStateStore } from '../../src/host-state.ts';
import { createTestTrustedHostLauncherCapability, createTrustedHostComposition } from '../../src/runtime-kernel.ts';
import {
  codeOnlyRequest,
  prepareCodeOnlyContinuation,
  runCodeOnlyAdoptionDenials,
  runCodeOnlyAdoptionRetry,
  runCodeOnlyPlanRefresh,
  runCodeOnlySourceAndWriteFailures,
  runCodeOnlySuccessorPlan,
} from '../helpers/code-only-continuation-stages.ts';
import { identity, registerHostStateFixtureHooks, root, workspace } from '../helpers/host-state-test-shared.ts';
import type { OwnerRecoveryContext } from '../helpers/owner-recovery-fixture.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

registerHostStateFixtureHooks({
  getStore: () => store,
  setStore: (value) => {
    store = value;
  },
  getDatabase: () => database,
  setDatabase: (value) => {
    database = value;
  },
  getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
  setPreserveHostFixtureRoot: (value) => {
    preserveHostFixtureRoot = value;
  },
});

const ownerRecoveryContext: OwnerRecoveryContext = {
  get store() {
    return store;
  },
  get identity() {
    return identity;
  },
  get root() {
    return root;
  },
  get database() {
    return database;
  },
  get workspace() {
    return workspace;
  },
};

test('native code-only continuation refreshes its owned prepared plan and rolls back a controlled refresh failure without adoption', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = await prepareCodeOnlyContinuation(ownerRecoveryContext);
  const request = codeOnlyRequest(stage);

  await runCodeOnlyPlanRefresh(stage, request);

  if (performance.now() >= deadline) throw new Error('Native code-only continuation exhausted its case deadline');
  preserveHostFixtureRoot = false;
});

test('native code-only continuation fences stale CAS, foreign handles and malformed endpoint proofs before adoption', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = await prepareCodeOnlyContinuation(ownerRecoveryContext);
  const request = codeOnlyRequest(stage);

  await runCodeOnlyPlanRefresh(stage, request);
  runCodeOnlyAdoptionDenials(stage, request);

  if (performance.now() >= deadline) throw new Error('Native code-only continuation exhausted its case deadline');
  preserveHostFixtureRoot = false;
});

test('native code-only continuation rolls back Source races and controlled write failures before adoption', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = await prepareCodeOnlyContinuation(ownerRecoveryContext);
  const request = codeOnlyRequest(stage);

  await runCodeOnlyPlanRefresh(stage, request);
  runCodeOnlySourceAndWriteFailures(stage, request);

  if (performance.now() >= deadline) throw new Error('Native code-only continuation exhausted its case deadline');
  preserveHostFixtureRoot = false;
});

test('native code-only continuation fences stale proofs and rolls back before exact history-bound retries', async () => {
  const deadline = performance.now() + 5_000;
  preserveHostFixtureRoot = 'case failed or timed out';
  const stage = await prepareCodeOnlyContinuation(ownerRecoveryContext);
  const request = codeOnlyRequest(stage);

  await runCodeOnlyPlanRefresh(stage, request);
  runCodeOnlyAdoptionDenials(stage, request);
  runCodeOnlySourceAndWriteFailures(stage, request);
  const adoption = await runCodeOnlyAdoptionRetry(stage, request);

  await runCodeOnlySuccessorPlan(stage, request, adoption);

  if (performance.now() >= deadline) throw new Error('Native code-only continuation exhausted its case deadline');
  preserveHostFixtureRoot = false;
});

test('Codex Desktop adapter contract binds identity, digests, opaque host capability and service closure', () => {
  preserveHostFixtureRoot = 'case failed or timed out';
  const deadline = performance.now() + 5_000;

  const contract = {
    schema: 'CodexDesktopAdapterContract/v1',
    issuer: 'codex-desktop',
    session_id: 'session-1',
    thread_id: 'thread-1',
    repository_id: 'repository',
    project_ids: ['project'],
    integrations_digest: 'a'.repeat(64),
    principal: 'codex:desktop',
    repository_root: root,
    config_digest: 'b'.repeat(64),
    schema_digest: 'c'.repeat(64),
    source_digest: 'd'.repeat(64),
    bundle_digest: 'e'.repeat(64),
    issuer_attestation_digest: 'f'.repeat(64),
    host_capability: store.governanceCapability,
    services: {
      runtime_revision: () => undefined,
      resolve_identity: () => undefined,
      verify_approval: () => undefined,
      cas_writer: () => undefined,
      workflow_attempts: {
        claimWorkflowAssignment: () => undefined,
        completeWorkflowAttempt: () => undefined,
        markWorkflowAttemptUncertain: () => undefined,
      },
    },
  } satisfies ReturnType<typeof assertCodexDesktopAdapterContract>;

  expect(assertCodexDesktopAdapterContract(contract)).toBe(contract);
  const multipleProjects = { ...contract, project_ids: ['project-a', 'project-b'] };
  expect(assertCodexDesktopAdapterContract(multipleProjects)).toBe(multipleProjects);

  for (const projectIds of [null, 'project', [], ['project', 'project'], ['project-b', 'project-a']])
    expect(() => assertCodexDesktopAdapterContract({ ...contract, project_ids: projectIds })).toThrow(
      'Desktop adapter identity or digest binding invalid',
    );
  expect(() => assertCodexDesktopAdapterContract({ ...contract, host_capability: {} })).toThrow(
    /opaque SQLite capability/,
  );
  expect(() => assertCodexDesktopAdapterContract({ ...contract, thread_id: '' })).toThrow(/identity or digest binding/);
  expect(() => assertCodexDesktopAdapterContract({ ...contract, issuer_attestation_digest: 'not-a-digest' })).toThrow(
    /identity or digest binding/,
  );
  expect(() =>
    assertCodexDesktopAdapterContract({ ...contract, services: { ...contract.services, cas_writer: null } }),
  ).toThrow(/service closure/);
  expect(contract.project_ids).toEqual(['project']);

  if (performance.now() >= deadline) throw new Error('Desktop adapter contract fixture exceeded its case deadline');
  preserveHostFixtureRoot = false;
});

test('trusted host composition rejects missing governance before loading project configuration', async () => {
  const launcher = createTestTrustedHostLauncherCapability({
    authentication: {
      schema: 'TrustedHostAuthentication/v1',
      repositoryRoot: root,
      repositoryId: 'project-repository',
      projectIds: ['project'],
      integrationsDigest: 'e'.repeat(64),
      principal: 'fixture:executor',
      configRevision: 1,
      permittedOperations: ['runtime.read'],
    },
    services: {
      resolveIdentity: () => null,
      verifyApproval: () => null,
      runtimeRevision: () => ({ sourceRevision: 'fixture', currentRevision: 1 }),
      casWriter: () => undefined,
    },
  });

  await Promise.resolve(
    expect(createTrustedHostComposition(launcher)).rejects.toThrow(/host governance capability is required/),
  );
});
