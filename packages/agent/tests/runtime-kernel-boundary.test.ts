import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import type { RuntimeKernelHostBindings } from '../src/runtime-kernel.js';
import { nativeNoFollowAvailable } from '../src/config/host-capability.ts';
import { runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { retainPendingAutomaticWorkAdmissionCase } from './helpers/automatic-work-admission-fixture.js';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { type CoordinationLedger } from '../src/host-state.ts';

import * as kernel from '../src/runtime-kernel.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import {
  invokeUntrusted,
  malformedProjectIdLists,
  repositoryRoot,
  config,
  hostProject,
  retainedReservations,
  hostBindings,
} from './helpers/runtime-kernel-boundary-host.ts';
import * as session from './helpers/runtime-kernel-boundary-session.ts';
import { verifyReceipt } from './helpers/runtime-kernel-boundary-receipts.ts';
import * as local from './helpers/runtime-kernel-boundary-local.ts';
import * as composition from './helpers/runtime-kernel-boundary-composition.ts';
import * as native from './helpers/runtime-kernel-boundary-native.ts';

test('workflow capability APIs reject non-object capabilities before reading request data', async () => {
  const targets = [
    kernel.prepareWorkflowExecution,
    kernel.dispatchWorkflowAssignment,
    kernel.reserveWorkflowAssignmentForSession,
    kernel.completeWorkflowAssignmentForSession,
    kernel.retireInterruptedSourceOwnerForSession,
  ];

  for (const capability of [null, undefined, false, 0, 'forged', Symbol('forged'), () => undefined])
    for (const target of targets)
      await assert.rejects(
        async () => invokeUntrusted<Promise<unknown>>(target, [capability, null, null]),
        /opaque host capability/,
      );
});

afterEach(retainPendingAutomaticWorkAdmissionCase);

afterAll(async () => {
  if (retainedReservations.size > 0) {
    console.error('Retained runtime-kernel fixture after an unobserved governed-write outcome: ' + repositoryRoot);

    return;
  }

  await rm(repositoryRoot, { recursive: true, force: true });
});

function runCase(_title: string, execute: () => void | Promise<void>) {
  return execute();
}

function requiredFields() {
  const base: RuntimeKernelHostBindings = {
    repositoryRoot,
    repositoryId: config.repository.repository_id,
    projectIds: config.projects.map((entry) => entry.project_id).sort(),
    integrationsDigest: hostProject.integrations_digest,
    resolveIdentity: () => null,
    verifyApproval: () => null,
    runtimeRevision: () => ({ sourceRevision: 'source-1', currentRevision: 1 }),
    casWriter: () => null,
  };

  for (const [field, message, invalid] of [
    ['repositoryRoot', 'runtime kernel host repository root is required'],
    ['repositoryId', 'runtime kernel host repository id is required'],
    ['projectIds', 'runtime kernel host project ids are required', []],
    ['integrationsDigest', 'runtime kernel host integrations digest is required'],
  ] as const) {
    const value = invalid === undefined ? '' : invalid;
    expect(() => invokeUntrusted(kernel.createRuntimeKernelHost, [{ ...base, [field]: value }])).toThrow(message);

    if (isStringValue(value))
      expect(() => invokeUntrusted(kernel.createRuntimeKernelHost, [{ ...base, [field]: '   ' }])).toThrow(message);
  }

  expect(() => invokeUntrusted(kernel.createRuntimeKernelHost, [null])).toThrow(
    'runtime kernel host bindings are required',
  );
  expect(() => invokeUntrusted(kernel.createRuntimeKernelHost, [0])).toThrow(
    'runtime kernel host bindings are required',
  );

  for (const projectIds of malformedProjectIdLists)
    expect(() => invokeUntrusted(kernel.createRuntimeKernelHost, [{ ...base, projectIds }])).toThrow(
      'runtime kernel host project ids must be sorted',
    );
}

function malformedCallbacks() {
  const base = hostBindings();

  for (const [field, message] of [
    ['resolveIdentity', 'runtime kernel host identity resolver is required'],
    ['verifyApproval', 'runtime kernel host approval verifier is required'],
    ['runtimeRevision', 'runtime kernel host revision provider is required'],
    ['casWriter', 'runtime kernel host CAS writer is required'],
  ] as const) {
    expect(() => invokeUntrusted(kernel.createRuntimeKernelHost, [{ ...base, [field]: undefined }])).toThrow(message);
  }
}

function relativeRoot() {
  expect(() => kernel.createRuntimeKernelHost({ ...hostBindings(), repositoryRoot: 'relative-root' })).toThrow(
    /absolute repository root|GAP-RTNEW-PATH-PROFILE-001/i,
  );
}

function platformRoots() {
  const caseVariant = repositoryRoot.toUpperCase();

  if (process.platform === 'win32') {
    expect(kernel.compareRuntimeKernelRepositoryRoots(caseVariant, repositoryRoot)).toBe(true);
  }

  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');

  if (descriptor === undefined) throw new Error('process platform descriptor is required by this test');

  try {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    expect(kernel.compareRuntimeKernelRepositoryRoots(caseVariant, repositoryRoot)).toBe(true);
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    expect(kernel.compareRuntimeKernelRepositoryRoots(repositoryRoot, repositoryRoot)).toBe(true);
    expect(kernel.compareRuntimeKernelRepositoryRoots(caseVariant, repositoryRoot)).toBe(
      caseVariant === repositoryRoot,
    );
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
}

function staleSnapshot() {
  const digest = runtimeConfigDigest(config);
  expect(() => kernel.assertRuntimeConfigUnchanged(config, digest)).not.toThrow();
  const changed = { ...config, control: { ...config.control, work_root: config.control.work_root + '-changed' } };
  expect(() => kernel.assertRuntimeConfigUnchanged(changed, digest)).toThrow(
    'runtime configuration changed after composition',
  );
  expect(() => kernel.readStableRuntimeConfig(repositoryRoot, '0'.repeat(64))).toThrow(
    'runtime configuration changed after composition',
  );
}

async function expiredLease() {
  const { fixture, identity, nativeSessionHandle } =
    await session.prepareAdmittedSessionFixture('preflight-expired-lease');

  try {
    const ledgerRow = fixture.database
      .query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='ledger'")
      .get();

    if (!ledgerRow) throw new Error('lease fixture has no persisted coordination ledger');
    const ledger = local.parseCoordinationLedgerJson(ledgerRow.payload);
    const ticket = ledger.tickets.find((entry) => entry.work_id === identity.work_id);

    if (!ticket) throw new Error('lease fixture has no coordination ticket');
    const expiredAt = '2020-01-01T00:00:00.000Z';

    const expiredLedger: CoordinationLedger = {
      ...ledger,
      tickets: ledger.tickets.map((entry) =>
        entry.ticket_id === ticket.ticket_id ? { ...entry, expires_at: expiredAt } : entry,
      ),
      claims: ledger.claims.map((entry) =>
        entry.ticket_id === ticket.ticket_id ? { ...entry, lease_expires_at: expiredAt } : entry,
      ),
    };

    fixture.database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
      .run(canonicalJson(expiredLedger), canonicalJsonDigest(expiredLedger));
    await writeFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'invalid: [configuration');

    expect(() =>
      kernel.requireLiveLocalSessionAdmission({
        repositoryRoot: fixture.root,
        identity,
        store: fixture.store,
        nativeSessionHandle,
      }),
    ).toThrow('local workflow admission or exact-path lease is stale');
  } finally {
    fixture.close();
  }
}

async function liveLease() {
  const { fixture, identity, nativeSessionHandle } =
    await session.prepareAdmittedSessionFixture('preflight-live-config-drift');

  try {
    const configPath = path.join(fixture.root, 'agent-runtime.config.v1.yaml');
    const configText = await readFile(configPath, 'utf8');
    await writeFile(
      configPath,
      configText.replace(
        /config_revision: (\d+)/,
        (_match, revision: string) => `config_revision: ${Number(revision) + 1}`,
      ),
    );

    expect(() =>
      kernel.requireLiveLocalSessionAdmission({
        repositoryRoot: fixture.root,
        identity,
        store: fixture.store,
        nativeSessionHandle,
      }),
    ).toThrow('local workflow admission or exact-path lease is stale');
  } finally {
    fixture.close();
  }
}

function singleUse() {
  const proof = kernel.createRuntimeKernelHostProofForCompositionRoot(hostBindings());
  expect(() => kernel.createRuntimeKernelHostWithProof(proof)).not.toThrow();
  expect(() => kernel.createRuntimeKernelHostWithProof(proof)).toThrow(/authentication proof/);
}

function malformedProofs() {
  const candidates: unknown[] = [null, {}, Object.freeze({ schema: 'RuntimeKernelHostProof/v1' })];

  for (const candidate of candidates) {
    expect(() => invokeUntrusted(kernel.createRuntimeKernelHostWithProof, [candidate])).toThrow(/authentication proof/);
  }
}

function copiedProof() {
  const proof = kernel.createRuntimeKernelHostProofForCompositionRoot(hostBindings());
  const copiedProof = Object.freeze({ ...proof });

  expect(() => invokeUntrusted(kernel.createRuntimeKernelHostWithProof, [copiedProof])).toThrow(/authentication proof/);
  expect(() => kernel.createRuntimeKernelHostWithProof(proof)).not.toThrow();
}

describe('runtime kernel boundary', () => {
  test.each(['reservation', 'provider'] as const)(
    'local session preserves a %s failure and its durable attempt outcome',
    session.verifyLocalFailure,
  );
  test(
    'local session completes a fresh ordinary assignment through its admitted store',
    session.verifyDispatch,
    session.localDispatchCaseMs,
  );
  test.each(['no_effect', 'completed'] as const)(
    'persisted %s receipt is handled at the public workflow boundary',
    (outcome) => verifyReceipt(outcome, /workflow attempt work binding invalid/),
  );
  test.each([
    ['local session without admitted work remains read and workflow only', local.readOnlySession],
    ['local session binds the live lease and gates foreign work before callbacks', local.foreignWork],
    [
      'ordinary workflow preparation rejects the reconciler-only internal Migration item before downstream callbacks',
      local.migrationIngress,
    ],
    ['local session pins SourcePreflight policy to current configuration', local.preflightPolicy],
    ['local session rejects caller-owned attempts and a foreign governance store', local.foreignAttempts],
  ] as const)('%s', runCase);
  test.skipIf(!nativeNoFollowAvailable)(
    'executes a fully trusted governed write and uses host timing bindings',
    native.governedTiming,
  );
  test.each([
    ['trusted host composition binds authenticated context before exposing capabilities', composition.boundContext],
    ['trusted host composition reaches a governed write through bound services', composition.boundWrite],
  ] as const)('%s', runCase);
  test.skipIf(!nativeNoFollowAvailable)(
    'failed kernel initialization preserves the launcher for a healthy retry',
    native.healthyRetry,
  );
  test.each([
    ['trusted launcher capability snapshots context and consumes only after success', composition.launcherSnapshot],
    ['derives workflow store namespaces from authenticated context', composition.storeNamespaces],
  ] as const)('%s', runCase);
  test.skipIf(!nativeNoFollowAvailable)(
    'trusted host rejects stale configuration before invoking authenticated services',
    native.staleConfiguration,
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'trusted host rejects wrong repository and project contexts',
    native.wrongContext,
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'does not resolve identity when the governed intent is outside the project scope',
    native.outsideScope,
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'rejects null and malformed trusted identities before approval verification',
    native.malformedIdentity,
  );
  test.each([
    ['keeps required host-field errors at their validation boundary', requiredFields],
    ['rejects malformed host callbacks before creating a trusted host', malformedCallbacks],
    ['rejects a non-absolute host repository root before creating a trusted host', relativeRoot],
    ['compares canonical host roots using the active platform semantics', platformRoots],
    ['rejects stale runtime configuration snapshots', staleSnapshot],
  ] as const)('%s', runCase);
  test.each([
    ['local admission refuses a missing Work identity without changing the shared ledger', local.missingWork],
    ['local admission requires every implementation path in its persisted file claim', local.fileClaim],
    [
      'local admission denies missing expiry from a faulted snapshot dependency without persisting it',
      local.missingExpiry,
    ],
    ['denies an expired lease before reading malformed current configuration', expiredLease],
    ['still compares a live lease with current configuration', liveLease],
  ] as const)('%s', runCase);
  test.skipIf(!nativeNoFollowAvailable)(
    'rechecks the composed configuration before governance evaluation',
    native.governanceDrift,
  );
  test.each([
    ['composition-root authentication proofs are single-use', singleUse],
    ['rejects malformed composition proofs before exposing a host', malformedProofs],
    ['rejects structurally copied composition proofs while accepting the original identity', copiedProof],
    ['rejects forged trusted-host authentication before any service callback', composition.forgedAuthentication],
    ['rejects stale trusted-host configuration before loading project services', composition.staleAuthentication],
  ] as const)('%s', runCase);
  test('test-only composition proof issuer refuses production mode', () => {
    const previousNodeEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      expect(() => kernel.createRuntimeKernelHostProofForCompositionRoot(hostBindings())).toThrow(
        /test-only trusted host issuer is unavailable outside a test process/,
      );
    } finally {
      if (previousNodeEnvironment === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnvironment;
    }
  });
  test.each([
    ['NODE_ENV test', 'test', undefined, undefined, true],
    ['no process marker', undefined, undefined, undefined, false],
    ['VITEST alone', undefined, 'true', undefined, true],
    ['BUN_TEST alone', undefined, undefined, '1', true],
    ['production with test markers', 'production', 'true', '1', false],
  ] as const)('test-only composition proof issuer gate: %s', (_label, nodeEnv, vitest, bunTest, accepted) => {
    const previous = {
      NODE_ENV: process.env.NODE_ENV,
      VITEST: process.env.VITEST,
      BUN_TEST: process.env.BUN_TEST,
    };

    try {
      for (const [key, value] of Object.entries({ NODE_ENV: nodeEnv, VITEST: vitest, BUN_TEST: bunTest })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }

      if (accepted) expect(() => kernel.createRuntimeKernelHostProofForCompositionRoot(hostBindings())).not.toThrow();
      else
        expect(() => kernel.createRuntimeKernelHostProofForCompositionRoot(hostBindings())).toThrow(
          /test-only trusted host issuer is unavailable outside a test process/,
        );
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
  test('rejects forged workflow capabilities before inspecting requests', async () => {
    let inspected = false;

    const request = new Proxy(
      {},
      {
        ownKeys() {
          inspected = true;

          return [];
        },
        get() {
          inspected = true;

          return undefined;
        },
      },
    );

    await Promise.resolve(
      expect(Promise.resolve(invokeUntrusted(kernel.prepareWorkflowExecution, [{}, request]))).rejects.toThrow(
        /opaque host capability/,
      ),
    );
    await Promise.resolve(
      expect(
        Promise.resolve(invokeUntrusted(kernel.dispatchWorkflowAssignment, [Object.create(null), request])),
      ).rejects.toThrow(/opaque host capability/),
    );
    expect(inspected).toBe(false);
  });
});
