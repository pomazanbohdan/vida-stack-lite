import { expectReturned, expectRejection } from './helpers/expect-rejection.ts';
import { createGovernedEvidenceFixture } from './helpers/governed-evidence-fixture.ts';
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { computeWriteOperationHash, type TrustedProjectIdentity } from '../src/contracts/public-ingress.ts';
import { configuredTestContext } from './configured-context.ts';
import { defaultRuntimeClock, type RuntimeTimingEvent } from '../src/runtime-timing.ts';
import { createRuntimeKernel, createRuntimeKernelHost } from '../src/runtime-kernel.ts';
import type { RuntimeKernel, RuntimeKernelHostBindings } from '../src/runtime-kernel.ts';
import { safeRepositoryProviderAvailable } from '../src/config/safe-repository-access.ts';

import { HostStateStore } from '../src/host-state.ts';
import { removeFixtureRootSync } from '../tooling/admission-gate-fixture.js';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';

const packageRoot = path.resolve(fileURLToPath(new URL('../', import.meta.url)));

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Expected ${label}.`);

  return value;
}

function isUnknownFunction(
  value: (...args: never[]) => unknown,
): value is (this: unknown, ...args: unknown[]) => unknown {
  return typeof value === 'function';
}

function invokeUntrusted(
  target: (...args: never[]) => unknown,
  ...invocation: [readonly unknown[]] | [unknown, readonly unknown[]]
): unknown {
  if (!isUnknownFunction(target)) throw new TypeError('target is not callable');

  const [receiver, args] = invocation.length === 1 ? [undefined, invocation[0]] : invocation;
  const result: unknown = target.call(receiver, ...args);

  return result;
}

async function readKernel(bindings: RuntimeKernelHostBindings) {
  const host = createRuntimeKernelHost(bindings);
  const kernelCreation = createRuntimeKernel(bindings.repositoryRoot, host);
  await Promise.resolve(expect(kernelCreation).resolves.toBeDefined());
  const kernel = await kernelCreation;
  await Promise.resolve(expect(kernel.readConfig()).resolves.toHaveProperty('schema', 'AgentRuntimeConfig/v1'));

  return kernel;
}

async function checkGovernedWrites(
  kernel: RuntimeKernel,
  project: ReturnType<typeof configuredTestContext>['context'],
) {
  const fixture = createGovernedEvidenceFixture(project, Date.now(), expectReturned);
  expect(fixture.operationHash).toMatch(/^[a-f0-9]{64}$/);
  assert.ok(fixture.receipt);
  expect(fixture.receipt).toMatchObject({
    schema: 'AuthorizationReceipt/v1',
    operation_hash: fixture.operationHash,
  });

  const write = (intent: typeof fixture.intent) =>
    kernel.runGovernedWrite({
      envelope: {
        schema: 'RuntimeEnvelope/v1',
        kind: 'governed-write',
        operation: 'runtime.write',
        sourceRevision: 'source-1',
        expectedRevision: 1,
        payload: { operation: fixture.intent.operation },
      },
      intent,
    });

  await expectRejection(write(fixture.intent), /denied|approval|Cedar ingress/i);

  const crossAuthorization = {
    ...fixture.intent.authorization,
    tenant: 'other-tenant',
    resourceTenant: 'other-tenant',
  };

  const crossOperationHash = expectReturned(() =>
    computeWriteOperationHash({
      operation: fixture.intent.operation,
      payload: fixture.intent.payload,
      ...crossAuthorization,
    }),
  );

  expect(crossOperationHash).toMatch(/^[a-f0-9]{64}$/);

  const crossIntent = {
    ...fixture.intent,
    authorization: crossAuthorization,
    approval: { ...fixture.intent.approval, tenant: 'other-tenant', operation_hash: crossOperationHash },
  };

  await expectRejection(write(crossIntent), /canonical Cedar|identity|denied|approval/i);
}

function checkHostBindings(bindingDefaults: RuntimeKernelHostBindings) {
  const requiredHostFields: readonly (readonly [keyof RuntimeKernelHostBindings, string])[] = [
    ['resolveIdentity', 'runtime kernel host identity resolver is required'],
    ['verifyApproval', 'runtime kernel host approval verifier is required'],
    ['runtimeRevision', 'runtime kernel host revision provider is required'],
    ['casWriter', 'runtime kernel host CAS writer is required'],
  ];

  for (const [field, message] of requiredHostFields) {
    const incomplete: Partial<RuntimeKernelHostBindings> = { ...bindingDefaults };
    Reflect.deleteProperty(incomplete, field);
    expect(() => invokeUntrusted(createRuntimeKernelHost, [incomplete])).toThrow(message);
  }

  const nullFields: readonly (readonly [keyof RuntimeKernelHostBindings, string])[] = [
    ['repositoryRoot', 'runtime kernel host repository root is required'],
    ['repositoryId', 'runtime kernel host repository id is required'],
    ['projectIds', 'runtime kernel host project ids are required'],
    ['integrationsDigest', 'runtime kernel host integrations digest is required'],
  ];

  for (const [field, message] of nullFields)
    expect(() => invokeUntrusted(createRuntimeKernelHost, [{ ...bindingDefaults, [field]: null }])).toThrow(message);

  expect(() =>
    createRuntimeKernelHost({ ...bindingDefaults, repositoryRoot: bindingDefaults.repositoryRoot + path.sep + '.' }),
  ).toThrow(/canonical/);
}

async function checkHostAdmission(bindingDefaults: RuntimeKernelHostBindings) {
  const { repositoryRoot } = bindingDefaults;
  await readKernel(bindingDefaults);

  for (const unissued of [{}, () => undefined, 1]) {
    const creation = invokeUntrusted(createRuntimeKernel, [repositoryRoot, unissued]);
    await expectRejection(Promise.resolve(creation), 'runtime kernel requires an opaque host capability');
  }

  for (const bindings of [
    { ...bindingDefaults, repositoryRoot: '' },
    { ...bindingDefaults, repositoryId: '' },
    { ...bindingDefaults, projectIds: [] },
  ])
    expect(() => invokeUntrusted(createRuntimeKernelHost, [bindings])).toThrow();

  const otherRootHost = createRuntimeKernelHost({
    ...bindingDefaults,
    repositoryRoot: packageRoot,
    repositoryId: 'x',
    projectIds: ['y'],
    integrationsDigest: '0'.repeat(64),
    resolveIdentity: () => null,
    runtimeRevision: () => ({ sourceRevision: 'x', currentRevision: 1 }),
    casWriter: () => null,
  });

  await expectRejection(createRuntimeKernel(repositoryRoot, otherRootHost), /different repository/);
}

async function checkTimedKernel(
  bindingDefaults: RuntimeKernelHostBindings,
  project: ReturnType<typeof configuredTestContext>['context'],
  projectId: string,
) {
  const events: RuntimeTimingEvent[] = [];

  const kernel = await readKernel({
    ...bindingDefaults,
    clock: defaultRuntimeClock(),
    timingSink: {
      record: (event) => {
        events.push(event);
      },
    },
  });

  await Promise.resolve(
    expect(kernel.readProjectContext()).resolves.toHaveProperty('project_ids', expect.arrayContaining([projectId])),
  );
  await Promise.resolve(
    expect(kernel.evaluateGovernance('runtime.read', {})).resolves.toHaveProperty('decision', 'allow'),
  );
  await checkGovernedWrites(kernel, project);
  expect(kernel.schema).toBe('RuntimeKernel/v1');
  expect(kernel.repositoryRoot).toBe(bindingDefaults.repositoryRoot);
  expect(Object.isFrozen(kernel)).toBe(true);
  await Promise.resolve(
    expect(kernel.evaluateGovernance('runtime.write', {})).resolves.toHaveProperty('decision', 'deny'),
  );

  expect(events.map((event) => event.operation)).toContain('createRuntimeKernel');
}

describe('direct maintained-source completeness', () => {
  test('runtime kernel composes issued hosts and exposes timed reads', async () => {
    const { repositoryRoot, context: project } = configuredTestContext();
    const projectBinding = required(project.project_bindings[0], 'a configured project binding');

    const resolveIdentity = (): TrustedProjectIdentity =>
      Object.freeze({
        schema: 'TrustedProjectIdentity/v1',
        source: 'authenticated-context',
        principal: 'principal-1',
        role: 'developer-orchestrator',
        tenant: project.repository_id,
        project: projectBinding.project_id,
        registry_hash: project.registry_hash,
      });

    expect(safeRepositoryProviderAvailable).toBe(true);
    const caseDeadline = performance.now() + 5_000;
    const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-kernel-host-'));
    let database: Database | undefined;
    let bodyFailure: { readonly error: unknown } | undefined;
    let caseSucceeded = false;

    try {
      database = new Database(path.join(temporaryRoot, 'governance.sqlite'), { create: true, strict: true });
      database.exec('PRAGMA journal_mode=DELETE');
      database.exec('PRAGMA synchronous=FULL');
      const governanceCapability = new HostStateStore(database, 'a'.repeat(64)).governanceCapability;

      const bindingDefaults = {
        repositoryRoot,
        repositoryId: project.repository_id,
        projectIds: project.project_ids,
        integrationsDigest: project.integrations_digest,
        governanceCapability,
        resolveIdentity,
        verifyApproval: () => null,
        runtimeRevision: () => ({ sourceRevision: 'source-1', currentRevision: 1 }),
        casWriter: () => ({ applied: true }),
      } satisfies RuntimeKernelHostBindings;

      await checkTimedKernel(bindingDefaults, project, projectBinding.project_id);
      checkHostBindings(bindingDefaults);
      await checkHostAdmission(bindingDefaults);

      caseSucceeded = true;
    } catch (error) {
      bodyFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            try {
              database?.close(true);
            } catch (error) {
              console.error(`Retained runtime kernel fixture: ${temporaryRoot}`);
              throw error;
            }

            if (!caseSucceeded || bodyFailure !== undefined || performance.now() >= caseDeadline) {
              console.error(`Retained runtime kernel fixture: ${temporaryRoot}`);

              return undefined;
            }

            removeFixtureRootSync(temporaryRoot);

            return 'removed';
          },
        ],
        bodyFailure,
      );
    }
  });
});
