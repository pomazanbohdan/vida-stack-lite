import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { expect } from 'bun:test';
import type { TrustedHostCompositionInput } from '../../src/runtime-kernel.js';
import { nativeNoFollowAvailable } from '../../src/config/host-capability.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';

import { createTestTrustedHostLauncherCapability, createTrustedHostComposition } from '../../src/runtime-kernel.ts';
import * as trusted from './runtime-kernel-boundary-host.ts';

export async function boundContext() {
  let serviceCalls = 0;

  const input: TrustedHostCompositionInput = {
    authentication: trusted.authentication(),
    services: trusted.observedServices(() => {
      serviceCalls++;
    }),
  };

  await Promise.resolve(
    expect(Promise.resolve(trusted.invokeUntrusted(createTrustedHostComposition, [input]))).rejects.toThrow(
      /launcher capability is required/,
    ),
  );
  await assert.rejects(
    () => createTrustedHostComposition(createTestTrustedHostLauncherCapability(input)),
    /trusted host governance capability is required for composition/,
  );
  expect(serviceCalls).toBe(0);

  const composition = await trusted.composeTrustedHost(input);
  expect(composition.schema).toBe('TrustedHostComposition/v1');

  if (!nativeNoFollowAvailable) {
    expect(serviceCalls).toBe(0);

    return;
  }

  expect(composition.authentication).toMatchObject({
    repositoryRoot: trusted.repositoryRoot,
    repositoryId: trusted.config.repository.repository_id,
    projectIds: trusted.config.projects.map((entry) => entry.project_id).sort(),
    integrationsDigest: trusted.hostProject.integrations_digest,
    principal: 'principal-1',
    configRevision: trusted.config.config_revision,
  });
  expect(composition.authentication.permittedOperations).toEqual(['runtime.read']);
  expect(composition.runtimeKernel).toBeDefined();
  let observed: Awaited<ReturnType<typeof composition.runtimeKernel.readConfig>> | undefined;
  await assert.doesNotReject(async () => {
    observed = await composition.runtimeKernel.readConfig();
  });
  assert.ok(observed);
  expect(runtimeConfigDigest(observed)).toBe(runtimeConfigDigest(trusted.config));
  expect(composition.workflowHostCapability).toBeNull();
  await Promise.resolve(
    expect(
      Promise.resolve().then(() => composition.runtimeKernel.evaluateGovernance('runtime.write', {})),
    ).rejects.toThrow('trusted host operation is not permitted: runtime.write'),
  );
  await Promise.resolve(
    expect(
      Promise.resolve().then(() =>
        trusted.invokeUntrusted(composition.runtimeKernel.runGovernedWrite, composition.runtimeKernel, [{}]),
      ),
    ).rejects.toThrow('trusted host operation is not permitted: runtime.write'),
  );
  expect(serviceCalls).toBe(0);
}

export async function boundWrite() {
  const fixture = trusted.evidence();
  let identityCalls = 0;
  let approvalCalls = 0;
  let writeCalls = 0;

  const input: TrustedHostCompositionInput = {
    authentication: trusted.authentication('runtime.write'),
    services: {
      resolveIdentity: () => {
        identityCalls += 1;

        return trusted.identity();
      },
      verifyApproval: () => {
        approvalCalls += 1;

        return fixture.verifiedApproval;
      },
      runtimeRevision: () => ({ sourceRevision: 'source-1', currentRevision: 1 }),
      casWriter: (request) => {
        writeCalls += 1;

        return { applied: true, path: request.payload.path };
      },
    },
  };

  if (!nativeNoFollowAvailable) {
    const composition = await trusted.composeTrustedHost(input);
    expect(composition.schema).toBe('TrustedHostComposition/v1');

    return;
  }

  const composition = await trusted.composeTrustedHost(input, true);
  await Promise.resolve(
    expect(composition.runtimeKernel.runGovernedWrite(fixture.input)).resolves.toEqual({
      applied: true,
      path: fixture.input.intent.payload.path,
    }),
  );
  expect(identityCalls).toBe(1);
  expect(approvalCalls).toBe(1);
  expect(writeCalls).toBe(1);

  const denied = await trusted.composeTrustedHost({
    ...input,
    services: {
      ...input.services,
      resolveIdentity: () => {
        identityCalls += 1;

        return null;
      },
    },
  });

  await assert.rejects(
    () => denied.runtimeKernel.runGovernedWrite(fixture.input),
    (error) => {
      assert.ok(error instanceof Error);
      expect(error.message).toBe('governed write identity or project authorization was rejected');
      assert.ok(error.cause instanceof Error);
      expect(error.cause.message).toBe('trusted authenticated identity context is unavailable');

      return true;
    },
  );
  expect(identityCalls).toBe(2);
  expect(approvalCalls).toBe(1);
  expect(writeCalls).toBe(1);
}

export async function launcherSnapshot() {
  const mutableAuthentication = trusted.authentication();

  const originalResolver = () => null;

  const mutableServices = {
    resolveIdentity: originalResolver,
    verifyApproval: () => null,
    runtimeRevision: () => ({ sourceRevision: 'source-1', currentRevision: 1 }),
    casWriter: () => ({ applied: true }),
  };

  const capability = trusted.trustedHostCapability({
    authentication: mutableAuthentication,
    services: mutableServices,
  });

  mutableAuthentication.principal = 'mutated-principal';
  mutableAuthentication.permittedOperations.push('runtime.write');
  mutableServices.resolveIdentity = () => {
    throw new Error('mutated service must not be captured');
  };

  const composition = await createTrustedHostComposition(capability);
  expect(composition.authentication.principal).toBe('principal-1');

  if (!nativeNoFollowAvailable) return;
  expect(composition.authentication.permittedOperations).toEqual(['runtime.read']);
  await Promise.resolve(expect(createTrustedHostComposition(capability)).rejects.toThrow(/launcher capability/));
}

export async function storeNamespaces() {
  if (!nativeNoFollowAvailable) return;
  const root = await trusted.createRuntimeRepositoryRoot();

  try {
    const isolatedConfig = loadRuntimeConfig(root);

    const isolatedProjectSet = loadProjectSetContext(
      root,
      isolatedConfig,
      isolatedConfig.repository.repository_id,
      isolatedConfig.projects.map((entry) => entry.project_id).sort(),
    );

    const baseInput: TrustedHostCompositionInput = {
      authentication: {
        schema: 'TrustedHostAuthentication/v1',
        repositoryRoot: root,
        repositoryId: isolatedConfig.repository.repository_id,
        projectIds: isolatedConfig.projects.map((entry) => entry.project_id).sort(),
        integrationsDigest: isolatedProjectSet.integrations_digest,
        principal: 'principal-1',
        configRevision: isolatedConfig.config_revision,
        permittedOperations: ['workflow'],
      },
      services: {
        resolveIdentity: () => null,
        verifyApproval: () => null,
        runtimeRevision: () => ({ sourceRevision: 'source-1', currentRevision: 1 }),
        casWriter: () => ({ applied: true }),
      },
    };

    const first = await createTrustedHostComposition(
      trusted.trustedHostCapability(Object.assign({}, baseInput, { workflowStoreId: 'caller-store-a' })),
    );

    const second = await createTrustedHostComposition(
      trusted.trustedHostCapability(Object.assign({}, baseInput, { workflowStoreId: 'caller-store-b' })),
    );

    expect(first.workflowHostCapability?.storeId).toMatch(/^trusted-[a-f0-9]{32}$/);
    expect(second.workflowHostCapability?.storeId).toBe(first.workflowHostCapability?.storeId);
    expect(first.workflowHostCapability?.storeId).not.toBe('caller-store-a');
    expect(second.workflowHostCapability?.storeId).not.toBe('caller-store-b');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export function forgedAuthentication() {
  const callbacks = {
    resolveIdentity: () => {
      throw new Error('identity callback must not run');
    },
    verifyApproval: () => {
      throw new Error('approval callback must not run');
    },
    runtimeRevision: () => {
      throw new Error('revision callback must not run');
    },
    casWriter: () => {
      throw new Error('CAS callback must not run');
    },
  };

  const valid = trusted.authentication();

  const invalidAuthentications: unknown[] = [
    { ...valid, schema: 'TrustedHostAuthentication/v2' },
    { ...valid, repositoryRoot: '' },
    { ...valid, repositoryId: '' },
    { ...valid, projectIds: [] },
    ...trusted.malformedProjectIdLists.map((projectIds) => ({ ...valid, projectIds })),
    { ...valid, integrationsDigest: '' },
    { ...valid, principal: '' },
    { ...valid, configRevision: 0 },
    { ...valid, configRevision: 1.5 },
    { ...valid, permittedOperations: ['runtime.read', 'runtime.read'] },
    { ...valid, permittedOperations: ['runtime.admin'] },
  ];

  for (const authentication of invalidAuthentications) {
    expect(() =>
      trusted.invokeUntrusted(trusted.trustedHostCapability, [{ authentication, services: callbacks }]),
    ).toThrow(/schema|repository|tenant|project|integration|principal|config revision|permitted operations/i);
  }
}

export async function staleAuthentication() {
  let serviceCalls = 0;

  const services = trusted.observedServices(() => {
    serviceCalls++;
  });

  const stale = { ...trusted.authentication(), configRevision: trusted.config.config_revision + 1 };

  await Promise.resolve(
    expect(
      createTrustedHostComposition(trusted.trustedHostCapability({ authentication: stale, services })),
    ).rejects.toThrow(/configuration revision is stale or forged/i),
  );
  expect(serviceCalls).toBe(0);
}
