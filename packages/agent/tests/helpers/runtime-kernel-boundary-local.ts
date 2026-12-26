import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, spyOn } from 'bun:test';
import path from 'node:path';
import type { TrustedHostServices } from '../../src/runtime-kernel.js';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { withAutomaticWorkAdmissionCase } from './automatic-work-admission-fixture.js';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type CoordinationLedger } from '../../src/host-state.ts';
import { validateCoordinationLedgerV1 } from '../../src/contracts/envelopes.ts';

import {
  createRuntimeKernelSourcePreflightPolicySession,
  createTrustedLocalSessionComposition,
  prepareWorkflowExecution,
  requireLiveLocalSessionAdmission,
} from '../../src/runtime-kernel.ts';
import {
  withAdmitted,
  prepareAdmittedSessionFixture,
  observeLocalSessionComposition,
  localSessionServices,
  sessionInput,
} from './runtime-kernel-boundary-session.ts';

export function parseCoordinationLedgerJson(text: string): CoordinationLedger {
  const result = validateCoordinationLedgerV1(JSON.parse(text));

  if (!result.ok)
    throw new Error(result.issues[0]?.message ?? 'fixture payload is not a current CoordinationLedger/v1 record');

  return result.ledger;
}

export function readOnlySession() {
  return withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const fixture = createFixture(false, true);
    let serviceCalls = 0;

    const composition = await observeLocalSessionComposition({
      repositoryRoot: fixture.root,
      repositoryId: fixture.config.repository.repository_id,
      projectIds: fixture.config.projects.map((entry) => entry.project_id).sort(),
      nativeSessionHandle: 'read-only-local-session',
      services: localSessionServices(fixture.store.governanceCapability, () => {
        serviceCalls++;
      }),
    });

    expect(composition.authentication.permittedOperations).toEqual(['runtime.read', 'workflow']);
    expect(composition.authentication.principal).toBe(
      'local-session:' + canonicalJsonDigest('read-only-local-session'),
    );
    expect(composition.workflowHostCapability).not.toBeNull();
    let current: Awaited<ReturnType<typeof composition.runtimeKernel.readConfig>> | undefined;
    await assert.doesNotReject(async () => {
      current = await composition.runtimeKernel.readConfig();
    });
    assert.ok(current);
    expect(runtimeConfigDigest(current)).toBe(runtimeConfigDigest(fixture.config));
    await Promise.resolve(
      expect(
        Promise.resolve().then(() => composition.runtimeKernel.evaluateGovernance('runtime.write', {})),
      ).rejects.toThrow('trusted host operation is not permitted: runtime.write'),
    );
    expect(serviceCalls).toBe(0);
  });
}

export function foreignWork() {
  return withAdmitted('local-session-boundary-', async (admitted) => {
    const { fixture, identity, nativeSessionHandle } = admitted;

    const { calls: callbackCalls, services } = blockedWorkflow(fixture.store.governanceCapability);

    const configDigest = runtimeConfigDigest(fixture.config);

    const input = { ...sessionInput(admitted), services };

    const composition = await observeLocalSessionComposition(input);
    expect(composition.authentication).toMatchObject({
      repositoryId: identity.repository_id,
      projectIds: identity.project_ids,
      principal: 'local-session:' + canonicalJsonDigest(nativeSessionHandle),
      permittedOperations: ['runtime.read', 'runtime.write', 'workflow'],
    });
    expect(composition.workflowExecutionCapability).not.toBeNull();

    await Promise.resolve(
      expect(
        createTrustedLocalSessionComposition({ ...input, nativeSessionHandle: 'wrong-native-session' }),
      ).rejects.toThrow('local workflow admission or exact-path lease is stale'),
    );
    await Promise.resolve(
      expect(
        prepareWorkflowExecution(composition.workflowExecutionCapability!, {
          repositoryRoot: fixture.root,
          configDigest,
          teamId: 'default-development',
          workItemId: identity.work_id + '-foreign',
        }),
      ).rejects.toThrow('local workflow work item is not the admitted work'),
    );
    expect(callbackCalls).toEqual({ workItem: 0, context: 0, dispatch: 0, validate: 0 });
  });
}

export function migrationIngress() {
  return withAdmitted('ordinary-migration-ingress-', async (admitted) => {
    const { fixture, identity } = admitted;
    const project = identity.project_ids[0];
    assert.ok(project);

    const { calls, services: blocked } = blockedWorkflow(fixture.store.governanceCapability);

    const services: TrustedHostServices = {
      ...blocked,
      resolveWorkflowWorkItem: (workItemId) => {
        calls.workItem += 1;

        return {
          schema: 'WorkItem/v1',
          id: workItemId,
          provider: 'internal',
          provider_type: 'Migration',
          canonical_kind: 'task',
          intent: 'task_execution',
          project_id: project,
          title: 'Reconciler migration fixture',
          description: '',
          labels: [],
          risk_flags: [],
        };
      },
    };

    const composition = await observeLocalSessionComposition({ ...sessionInput(admitted), services });

    const capability = composition.workflowExecutionCapability;
    assert.ok(capability);
    await Promise.resolve(
      expect(
        prepareWorkflowExecution(capability, {
          repositoryRoot: fixture.root,
          configDigest: runtimeConfigDigest(fixture.config),
          teamId: 'default-development',
          workItemId: identity.work_id,
        }),
      ).rejects.toThrow('internal/Migration work items are reconciler-only and cannot enter the ordinary runtime'),
    );
    expect(calls).toEqual({ workItem: 1, context: 0, dispatch: 0, validate: 0 });
  });
}

export function preflightPolicy() {
  return withAutomaticWorkAdmissionCase(async ({ createFixture, onCleanup }) => {
    const fixture = createFixture(false, true);
    const configDigest = runtimeConfigDigest(fixture.config);
    const configPath = path.join(fixture.root, 'agent-runtime.config.v1.yaml');
    const originalConfig = await readFile(configPath, 'utf8');
    onCleanup(() => writeFileSync(configPath, originalConfig, 'utf8'));

    const composition = await observeLocalSessionComposition({
      repositoryRoot: fixture.root,
      repositoryId: fixture.config.repository.repository_id,
      projectIds: fixture.config.projects.map((entry) => entry.project_id).sort(),
      nativeSessionHandle: 'local-policy-session',
      services: localSessionServices(fixture.store.governanceCapability),
    });

    const workflowHostCapability = composition.workflowHostCapability;

    if (workflowHostCapability === null) throw new Error('local composition has no workflow host capability');
    let policy: ReturnType<typeof createRuntimeKernelSourcePreflightPolicySession> | undefined;
    assert.doesNotThrow(() => {
      policy = createRuntimeKernelSourcePreflightPolicySession(
        fixture.root,
        configDigest,
        'source-preflight-local-session',
        workflowHostCapability,
      );
    });
    assert.ok(policy);
    const issuedPolicy = policy;
    expect(Object.isFrozen(issuedPolicy)).toBe(true);
    expect(issuedPolicy.workflow.config_digest).toBe(configDigest);
    expect(issuedPolicy.workflow.approval_authority).toBe('workflow-gate-only');
    expect(() => issuedPolicy.assertCurrent()).not.toThrow();
    expect(() =>
      createRuntimeKernelSourcePreflightPolicySession(
        fixture.root,
        '0'.repeat(64),
        'stale-source-preflight-local-session',
        workflowHostCapability,
      ),
    ).toThrow('source preflight configuration differs from the current Host request');

    const changedConfig = originalConfig.replace(
      /config_revision: (\d+)/,
      (_match, revision: string) => `config_revision: ${Number(revision) + 1}`,
    );

    if (changedConfig === originalConfig) throw new Error('fixture config revision was not changed');
    await writeFile(configPath, changedConfig, 'utf8');
    expect(() => issuedPolicy.assertCurrent()).toThrow('runtime configuration changed after composition');
  });
}

export function foreignAttempts() {
  return withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const admitted = await prepareAdmittedSessionFixture(
      'local-session-owner-' + randomUUID(),
      createFixture(false, true),
    );

    const { fixture } = admitted;
    const foreignOwner = createFixture(false, true);
    let callbackCalls = 0;

    const services = localSessionServices(fixture.store.governanceCapability, () => {
      callbackCalls++;
    });

    const input = sessionInput(admitted);

    function deny(): never {
      callbackCalls++;
      throw new Error('caller attempts must not be used');
    }

    const refuse = async () => deny();

    const callerAttempts: NonNullable<TrustedHostServices['workflowAttempts']> = {
      governanceCapability: fixture.store.governanceCapability,

      claimWorkflowAssignment: refuse,
      completeWorkflowAttempt: refuse,
      markWorkflowAttemptUncertain: refuse,
      abortUnstartedWorkflowAttempt: deny,
    };

    await Promise.resolve(
      expect(
        createTrustedLocalSessionComposition({
          ...input,
          services: { ...services, workflowAttempts: callerAttempts },
        }),
      ).rejects.toThrow('local workflow attempts must be issued from the admitted host state store'),
    );
    await Promise.resolve(
      expect(
        createTrustedLocalSessionComposition({
          ...input,
          services: { ...services, governanceCapability: foreignOwner.store.governanceCapability },
        }),
      ).rejects.toThrow('local workflow attempts must be issued from the admitted host state store'),
    );
    expect(callbackCalls).toBe(0);
  });
}

export function missingWork() {
  return withAdmitted('admitted-', ({ fixture, identity, nativeSessionHandle }) => {
    const absentIdentity = { ...identity, work_id: 'absent-' + randomUUID() };
    const before = fixture.store.readHostStateSnapshot(absentIdentity);
    expect(before.work).toBeNull();
    expect(before.workVersion).toBeNull();
    assert.ok(before.ledger);
    expect(before.ledger.tickets.some((ticket) => ticket.work_id === identity.work_id)).toBe(true);
    expect(() =>
      requireLiveLocalSessionAdmission({
        repositoryRoot: fixture.root,
        identity: absentIdentity,
        store: fixture.store,
        nativeSessionHandle,
      }),
    ).toThrow('local workflow admission or exact-path lease is stale');
    expect(fixture.store.readHostStateSnapshot(absentIdentity)).toEqual(before);
  });
}

export function fileClaim() {
  return withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const { fixture, identity, nativeSessionHandle } = await prepareAdmittedSessionFixture(
      'local-file-claim-' + randomUUID(),
      createFixture(false, true),
    );

    const before = fixture.store.readHostStateSnapshot(identity);
    assert.ok(before.work?.lease && before.ledger);

    const workRow = fixture.database.query<{ payload: string; digest: string }, []>(
      "SELECT payload,digest FROM agent_host_state WHERE kind='work'",
    );

    const workBefore = workRow.get();
    assert.ok(workBefore);
    const ticketId = before.work.lease.ticket_id;
    expect(before.work.binding.implementation_paths).toEqual(['AGENT.sidecar.md']);
    const request = { repositoryRoot: fixture.root, identity, store: fixture.store, nativeSessionHandle };

    for (const resources of [
      ['file:AGENT.sidecar.md'],
      ['execution:' + identity.work_id],
      ['file:AGENT.sidecar.md', 'execution:' + identity.work_id],
    ]) {
      const ledger: CoordinationLedger = {
        ...before.ledger,
        tickets: before.ledger.tickets.map((entry) =>
          entry.ticket_id === ticketId
            ? {
                ...entry,
                contour_keys: ['file:AGENT.sidecar.md', 'execution:' + identity.work_id],
                exclusive_resources: ['file:AGENT.sidecar.md', 'execution:' + identity.work_id],
                active_resources: resources,
              }
            : entry,
        ),
        claims: before.ledger.claims.map((entry) => (entry.ticket_id === ticketId ? { ...entry, resources } : entry)),
      };

      const encoded = canonicalJson(ledger);
      expect(parseCoordinationLedgerJson(encoded)).toEqual(ledger);
      fixture.database
        .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
        .run(encoded, canonicalJsonDigest(ledger));

      if (resources.includes('file:AGENT.sidecar.md')) {
        let admitted: ReturnType<typeof requireLiveLocalSessionAdmission> | undefined;
        assert.doesNotThrow(() => {
          admitted = requireLiveLocalSessionAdmission(request);
        });
        expect(admitted?.workVersion).toEqual(before.workVersion);
        expect(admitted?.ledger).toEqual(ledger);
      } else {
        expect(() => requireLiveLocalSessionAdmission(request)).toThrow('work lease is blocked or incomplete');
      }

      expect(workRow.get()).toEqual(workBefore);

      const ledgerRow = fixture.database
        .query<{ payload: string; digest: string }, []>(
          "SELECT payload,digest FROM agent_host_state WHERE kind='ledger'",
        )
        .get();

      expect(ledgerRow).toEqual({ payload: encoded, digest: canonicalJsonDigest(ledger) });
    }
  });
}

export function missingExpiry() {
  return withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const { fixture, identity, nativeSessionHandle } = await prepareAdmittedSessionFixture(
      'local-expiry-fault-' + randomUUID(),
      createFixture(false, true),
    );

    const request = { repositoryRoot: fixture.root, identity, store: fixture.store, nativeSessionHandle };
    const before = fixture.store.readHostStateSnapshot(identity);
    assert.ok(before.work?.lease && before.ledger);
    const ticketId = before.work.lease.ticket_id;
    const ticket = before.ledger.tickets.find((entry) => entry.ticket_id === ticketId);
    assert.ok(ticket?.expires_at);
    assert.doesNotThrow(() => requireLiveLocalSessionAdmission(request));
    // This invalid dependency result never enters HostState's persisted ledger.

    const read = spyOn(fixture.store, 'readHostStateSnapshot').mockReturnValue({
      ...before,
      ledger: {
        ...before.ledger,
        tickets: before.ledger.tickets.map((entry) =>
          entry.ticket_id === ticketId ? { ...entry, expires_at: null } : entry,
        ),
      },
    });

    try {
      expect(() => requireLiveLocalSessionAdmission(request)).toThrow(
        'local workflow admission or exact-path lease is stale',
      );
    } finally {
      read.mockRestore();
    }

    expect(fixture.store.readHostStateSnapshot(identity)).toEqual(before);
    assert.doesNotThrow(() => requireLiveLocalSessionAdmission(request));
  });
}

function blockedWorkflow(governance: Parameters<typeof localSessionServices>[0]) {
  const calls = { workItem: 0, context: 0, dispatch: 0, validate: 0 };

  const reject = (key: keyof typeof calls) => (): never => {
    calls[key]++;
    throw new Error('Invalid workflow must be rejected before ' + key);
  };

  return {
    calls,
    services: {
      ...localSessionServices(governance),
      resolveWorkflowWorkItem: reject('workItem'),
      resolveWorkExecutionContext: reject('context'),
      dispatchWorkflowAssignment: reject('dispatch'),
      validateWorkflowAssignmentResult: reject('validate'),
    },
  };
}
