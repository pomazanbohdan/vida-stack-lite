import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { expect } from 'bun:test';
import path from 'node:path';
import type { TrustedProjectIdentity } from '../../src/contracts/public-ingress.js';
import { loadProjectContext, loadProjectSetContext } from '../../src/config/project-context.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import type { RuntimeTimingEvent } from '../../src/runtime-timing.js';

import {
  createRuntimeKernel,
  createRuntimeKernelHost,
  createTrustedHostComposition,
} from '../../src/runtime-kernel.ts';
import * as trusted from './runtime-kernel-boundary-host.ts';

export async function governedTiming() {
  const fixture = trusted.evidence();
  const events: RuntimeTimingEvent[] = [];
  const clock = { monotonicNs: () => 1_000_000n };
  let identityCalls = 0;
  let approvalCalls = 0;
  let writeCalls = 0;
  let activeFixture = fixture;
  let throwUndefinedFromWriter = false;

  const kernel = await createRuntimeKernel(
    trusted.repositoryRoot,
    trusted.host({
      resolveIdentity: () => {
        identityCalls += 1;

        return trusted.identity();
      },
      verifyApproval: () => {
        approvalCalls += 1;

        return activeFixture.verifiedApproval;
      },
      casWriter: (request) => {
        writeCalls += 1;

        if (throwUndefinedFromWriter) throw undefined;

        return { applied: true, path: request.payload.path };
      },
      clock,
      timingSink: {
        record: (event) => {
          events.push(event);
        },
      },
    }),
  );

  const reservationPath = path.join(
    trusted.repositoryRoot,
    trusted.config.control.work_root,
    'runtime-reservations',
    createHash('sha256').update(fixture.approval.operation_hash).digest('hex') + '.json',
  );

  const terminalPath = reservationPath + '.final';
  trusted.retainedReservations.add(reservationPath);
  await Promise.resolve(
    expect(kernel.runGovernedWrite(fixture.input)).resolves.toEqual({
      applied: true,
      path: fixture.input.intent.payload.path,
    }),
  );
  expect(identityCalls).toBe(1);
  expect(approvalCalls).toBe(1);
  expect(writeCalls).toBe(1);
  const reservation: unknown = JSON.parse(await readFile(terminalPath, 'utf8'));
  expect(reservation).toMatchObject({ status: 'applied' });
  await Promise.all([
    rm(reservationPath, { force: true }),
    rm(reservationPath + '.terminal', { force: true }),
    rm(terminalPath, { force: true }),
  ]);
  trusted.retainedReservations.delete(reservationPath);

  const uncertainFixture = trusted.evidence();
  expect(uncertainFixture.approval.operation_hash).not.toBe(fixture.approval.operation_hash);
  activeFixture = uncertainFixture;
  throwUndefinedFromWriter = true;

  const uncertainReservationPath = path.join(
    trusted.repositoryRoot,
    trusted.config.control.work_root,
    'runtime-reservations',
    createHash('sha256').update(uncertainFixture.approval.operation_hash).digest('hex') + '.json',
  );

  const uncertainTerminalPath = uncertainReservationPath + '.terminal';
  trusted.retainedReservations.add(uncertainReservationPath);
  let rejected = false;
  let observedFailure: unknown;

  try {
    await kernel.runGovernedWrite(uncertainFixture.input);
  } catch (error) {
    rejected = true;
    observedFailure = error;
  }

  expect(rejected).toBe(true);
  expect(observedFailure).toBeUndefined();
  expect(identityCalls).toBe(2);
  expect(approvalCalls).toBe(2);
  expect(writeCalls).toBe(2);
  const unknownReservation: unknown = JSON.parse(await readFile(uncertainTerminalPath, 'utf8'));
  expect(unknownReservation).toMatchObject({
    operation_key: uncertainFixture.approval.operation_hash,
    status: 'commit_unknown',
  });

  expect(events.some((event) => event.operation === 'createRuntimeKernel')).toBe(true);
  await Promise.resolve(expect(kernel.readConfig()).resolves.toMatchObject({ schema: 'AgentRuntimeConfig/v1' }));
  await Promise.resolve(
    expect(kernel.readProjectContext()).resolves.toMatchObject({ project_ids: trusted.project.project_ids }),
  );
  await Promise.resolve(
    expect(kernel.evaluateGovernance('runtime.read', {})).resolves.toMatchObject({ decision: 'allow' }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  const operations = events.map((event) => event.operation);

  const requiredOperations: RuntimeTimingEvent['operation'][] = [
    'createRuntimeKernel',
    'runGovernedWrite',
    'readConfig',
    'readProjectContext',
    'evaluateGovernance',
  ];

  for (const operation of requiredOperations) {
    expect(operations).toContain(operation);
  }

  expect(events.find((event) => event.operation === 'runGovernedWrite')).toMatchObject({
    started_at_ns: '1000000',
  });
}

export async function healthyRetry() {
  const root = await trusted.createRuntimeRepositoryRoot();
  let passed = false;

  try {
    const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
    const original = await readFile(configPath, 'utf8');
    const invalid = original.replace('permit (principal, action, resource) when', 'permit invalid syntax when');
    expect(invalid).not.toBe(original);
    await writeFile(configPath, invalid);
    const current = loadRuntimeConfig(root);
    expect(current.authorization.cedar.policy).toContain('permit invalid syntax when');
    const projects = current.projects.map((entry) => entry.project_id).sort();
    const context = loadProjectSetContext(root, current, current.repository.repository_id, projects);
    const events: RuntimeTimingEvent[] = [];
    let ticks = 0n;
    let serviceCalls = 0;

    const unexpectedService = (): never => {
      serviceCalls += 1;
      throw new Error('failed or readonly kernel must not call write services');
    };

    const capability = trusted.trustedHostCapability({
      authentication: {
        schema: 'TrustedHostAuthentication/v1',
        repositoryRoot: root,
        repositoryId: current.repository.repository_id,
        projectIds: projects,
        integrationsDigest: context.integrations_digest,
        principal: 'principal-1',
        configRevision: current.config_revision,
        permittedOperations: ['runtime.read'],
      },
      services: {
        resolveIdentity: unexpectedService,
        verifyApproval: unexpectedService,
        runtimeRevision: unexpectedService,
        casWriter: unexpectedService,
        clock: { monotonicNs: () => (ticks += 1_000_000n) },
        timingSink: {
          record: (event) => {
            events.push(event);
          },
        },
      },
    });

    await assert.rejects(() => createTrustedHostComposition(capability), /configured Cedar policy is invalid/);
    expect(events).toMatchObject([{ operation: 'createRuntimeKernel', outcome: 'error', elapsed_ms: 1 }]);
    expect(serviceCalls).toBe(0);
    await writeFile(configPath, original);
    let composition: Awaited<ReturnType<typeof createTrustedHostComposition>> | undefined;
    await assert.doesNotReject(async () => {
      composition = await createTrustedHostComposition(capability);
    });
    assert.ok(composition);
    const initialized = composition;
    await assert.doesNotReject(() => initialized.runtimeKernel.readConfig());
    expect(events.map(({ operation, outcome, elapsed_ms }) => ({ operation, outcome, elapsed_ms }))).toEqual([
      { operation: 'createRuntimeKernel', outcome: 'error', elapsed_ms: 1 },
      { operation: 'createRuntimeKernel', outcome: 'success', elapsed_ms: 1 },
      { operation: 'readConfig', outcome: 'success', elapsed_ms: 1 },
    ]);
    await assert.rejects(() => createTrustedHostComposition(capability), /launcher capability/);
    expect(serviceCalls).toBe(0);
    passed = true;
  } finally {
    if (passed) {
      console.log('Removing owned kernel initialization fixture: ' + root);
      await rm(root, { recursive: true, force: true }).catch((error) => {
        console.error('Retained or uncertain kernel initialization fixture after cleanup failure: ' + root);
        throw error;
      });
      console.log('Removed owned kernel initialization fixture: ' + root);
    } else console.error('Retained failed kernel initialization fixture: ' + root);
  }
}

export async function staleConfiguration() {
  let serviceCalls = 0;

  const services = trusted.observedServices(() => {
    serviceCalls++;
  });

  await Promise.resolve(
    expect(
      trusted.composeTrustedHost({
        authentication: { ...trusted.authentication(), configRevision: trusted.config.config_revision + 1 },
        services,
      }),
    ).rejects.toThrow(/stale|forged/),
  );
  expect(serviceCalls).toBe(0);
}

export async function wrongContext() {
  let serviceCalls = 0;

  const services = trusted.observedServices(() => {
    serviceCalls++;
  });

  const invalidContexts: trusted.TrustedAuthentication[] = [
    { ...trusted.authentication(), repositoryRoot: path.join(trusted.repositoryRoot, 'not-a-repository') },
    { ...trusted.authentication(), projectIds: ['not-configured'] },
    {
      ...trusted.authentication(),
      repositoryId: 'not-configured',
      projectIds: trusted.project.project_ids,
      integrationsDigest: trusted.project.integrations_digest,
    },
  ];

  for (const authentication of invalidContexts) {
    await Promise.resolve(
      expect(trusted.composeTrustedHost({ authentication, services })).rejects.toThrow(
        /configured|config|repository|root/i,
      ),
    );
  }

  expect(serviceCalls).toBe(0);
}

export async function outsideScope() {
  for (const overrides of [
    { tenant: 'other-tenant', resourceTenant: 'other-tenant' },
    { project: 'other-project', resourceProject: 'other-project' },
  ]) {
    const fixture = trusted.evidence(overrides);

    await expectWriteDenied(fixture, trusted.identity, true);
  }
}

export async function malformedIdentity() {
  const fixture = trusted.evidence();

  const invalidIdentities: Array<TrustedProjectIdentity | null> = [
    null,
    trusted.invalidIdentity('schema', 'TrustedProjectIdentity/v2'),
    trusted.invalidIdentity('source', 'untrusted-context'),
    trusted.invalidIdentity('tenant', 'other-tenant'),
    trusted.invalidIdentity('project', 'other-project'),
    trusted.invalidIdentity('registry_hash', 'b'.repeat(64)),
  ];

  for (const rejected of invalidIdentities) await expectWriteDenied(fixture, () => rejected, false);
}

export async function governanceDrift() {
  const root = await trusted.createRuntimeRepositoryRoot();

  try {
    const isolatedConfig = loadRuntimeConfig(root);

    const isolatedProject = loadProjectContext(
      root,
      isolatedConfig,
      isolatedConfig.repository.repository_id,
      trusted.firstProjectId(isolatedConfig.projects.map((entry) => entry.project_id)),
    );

    const isolatedHost = createRuntimeKernelHost({
      repositoryRoot: root,
      repositoryId: isolatedConfig.repository.repository_id,
      projectIds: [trusted.firstProjectId(isolatedProject.project_ids)],
      integrationsDigest: isolatedProject.integrations_digest,
      resolveIdentity: () => null,
      verifyApproval: () => null,
      runtimeRevision: () => ({ sourceRevision: 'source-1', currentRevision: 1 }),
      casWriter: () => ({ applied: true }),
    });

    const kernel = await createRuntimeKernel(root, isolatedHost);
    const authorityText = await readFile(path.join(root, 'agent-runtime.config.v1.yaml'), 'utf8');
    await writeFile(
      path.join(root, 'agent-runtime.config.v1.yaml'),
      authorityText.replace(
        /config_revision: (\d+)/,
        (_match, revision) => 'config_revision: ' + (Number(revision) + 1),
      ),
      'utf8',
    );
    await Promise.resolve(
      expect(kernel.evaluateGovernance('runtime.read', {})).rejects.toThrow(
        'runtime configuration changed after composition',
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function expectWriteDenied(
  fixture: ReturnType<typeof trusted.evidence>,
  resolve: () => TrustedProjectIdentity | null,
  checkIdentity: boolean,
) {
  let identityCalls = 0,
    approvalCalls = 0,
    writeCalls = 0;

  const kernel = await createRuntimeKernel(
    trusted.repositoryRoot,
    trusted.host({
      resolveIdentity: () => {
        identityCalls++;

        return resolve();
      },
      verifyApproval: () => {
        approvalCalls++;

        return fixture.verifiedApproval;
      },
      casWriter: () => {
        writeCalls++;

        return { applied: true };
      },
    }),
  );

  await Promise.resolve(expect(kernel.runGovernedWrite(fixture.input)).rejects.toThrow());

  if (checkIdentity) expect(identityCalls).toBe(0);
  expect(approvalCalls).toBe(0);
  expect(writeCalls).toBe(0);
}
