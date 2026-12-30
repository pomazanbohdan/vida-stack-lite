import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { expect } from 'bun:test';
import path from 'node:path';
import type { TrustedHostServices } from '../../src/runtime-kernel.js';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, type WorkflowAttemptReceipt } from '../../src/host-state.ts';
import { createWorkflowReconciliationAuthorization } from './workflow-reconciliation-authorization-fixture.ts';

import {
  createTestTrustedHostLauncherCapability,
  createTrustedLocalSessionComposition,
  createTrustedHostComposition,
  dispatchWorkflowAssignment,
  reserveWorkflowAssignmentForSession,
} from '../../src/runtime-kernel.ts';
import {
  withAdmitted,
  observeLocalSessionComposition,
  workflowServices,
  prepareAdmittedWorkflowAssignment,
} from './runtime-kernel-boundary-session.ts';

export function verifyReceipt(outcome: 'completed' | 'no_effect', foreignIdentityError: RegExp) {
  return withAdmitted(outcome + '-', async (admitted) => {
    const { fixture, identity, nativeSessionHandle } = admitted;
    const evidenceDirectory = path.join(fixture.root, '.agent', 'work', identity.work_id, 'reconciliation');
    await mkdir(evidenceDirectory, { recursive: true });
    const decisionBytes = Buffer.from(JSON.stringify({ schema: 'DecisionRecord/v1', outcome: 'retry_no_effect' }));
    const providerBytes = Buffer.from(JSON.stringify({ schema: 'ProviderObservation/v1', outcome: 'quiescent' }));

    const decision = {
      schema: 'DecisionRecord/v1',
      path: `.agent/work/${identity.work_id}/reconciliation/decision.json`,
      sha256: createHash('sha256').update(decisionBytes).digest('hex'),
    } as const;

    const providerEvidence = {
      schema: 'ProviderObservation/v1',
      path: `.agent/work/${identity.work_id}/reconciliation/provider-observation.json`,
      sha256: createHash('sha256').update(providerBytes).digest('hex'),
    } as const;

    await Promise.all([
      writeFile(path.join(fixture.root, decision.path), decisionBytes),
      writeFile(path.join(fixture.root, providerEvidence.path), providerBytes),
    ]);

    if (outcome === 'no_effect') {
      const beforeDecision = fixture.store.readHostStateSnapshot(identity);
      assert.ok(
        beforeDecision.work && beforeDecision.ledger && beforeDecision.workVersion && beforeDecision.ledgerVersion,
      );
      const nextWork = structuredClone(beforeDecision.work);
      Reflect.set(nextWork, 'revision', nextWork.revision + 1);
      Reflect.set(nextWork.lifecycle, 'revision', nextWork.revision);
      Reflect.set(nextWork.contracts, 'decisions', [...nextWork.contracts.decisions, decision]);
      const nextLedger = structuredClone(beforeDecision.ledger);
      Reflect.set(nextLedger, 'revision', nextLedger.revision + 1);
      fixture.store.compareAndSwapHostState({
        expectedWork: beforeDecision.workVersion,
        expectedLedger: beforeDecision.ledgerVersion,
        nextWork,
        nextLedger,
      });
    }

    const principal = 'runtime:kernel-boundary-test-verifier';

    const reconciliationStore = new HostStateStore(
      fixture.database,
      fixture.store.workspaceId,
      {
        principal,
        verify: (request, state) => createWorkflowReconciliationAuthorization(principal, request, state),
      },
      undefined,
      undefined,
      undefined,
      fixture.root,
    );

    let providerCalls = 0;
    const persistedResult = { recovered: true };
    let reconciledReceipt: WorkflowAttemptReceipt | undefined;
    let replayReconciledReceipt = false;

    const workflowAttempts: NonNullable<TrustedHostServices['workflowAttempts']> = {
      governanceCapability: fixture.store.governanceCapability,
      reconciliationPrincipal: principal,
      claimWorkflowAssignment: (invocation, requestDigest) => {
        if (replayReconciledReceipt) {
          if (!reconciledReceipt) throw new Error('persisted no-effect receipt was not prepared');

          return reconciledReceipt;
        }

        return fixture.store.claimWorkflowAssignment(invocation, requestDigest);
      },
      completeWorkflowAttempt: (receipt, result) => fixture.store.completeWorkflowAttempt(receipt, result),
      markWorkflowAttemptUncertain: (receipt) => fixture.store.markWorkflowAttemptUncertain(receipt),
      abortUnstartedWorkflowAttempt: (authorization) => fixture.store.abortUnstartedWorkflowAttempt(authorization),
    };

    const completed = outcome === 'completed';

    const sharedServices: TrustedHostServices = {
      ...workflowServices(admitted, completed ? reconciliationStore : fixture.store),

      validateWorkflowAssignmentResult: (_invocation, result) => {
        if (!completed) throw new Error('a denied reservation must not validate a provider result');
        expect(result).toEqual(persistedResult);
      },
      dispatchWorkflowAssignment: () => {
        providerCalls++;
        throw new Error(
          completed
            ? 'a reconciled completed attempt must replay its persisted result'
            : 'a reconciled no-effect attempt must not dispatch',
        );
      },
    };

    const services = completed ? sharedServices : { ...sharedServices, workflowAttempts };

    const nativeComposition = (input: Parameters<typeof createTrustedLocalSessionComposition>[0]) =>
      observeLocalSessionComposition({
        ...input,
        admittedWork: { workId: identity.work_id, store: reconciliationStore },
      });

    const compose = () => {
      const launcher = createTestTrustedHostLauncherCapability({
        authentication: {
          schema: 'TrustedHostAuthentication/v1',
          repositoryRoot: fixture.root,
          repositoryId: identity.repository_id,
          projectIds: [...identity.project_ids].sort(),
          integrationsDigest: identity.integrations_digest,
          principal: 'fixture:no-effect-boundary',
          configRevision: fixture.config.config_revision,
          permittedOperations: ['runtime.read', 'runtime.write', 'workflow'],
        },
        services,
      });

      return createTrustedHostComposition(launcher);
    };

    const { capability, request } = await prepareAdmittedWorkflowAssignment(
      admitted,
      services,
      completed ? nativeComposition : compose,
    );

    const startedReservation = await reserveWorkflowAssignmentForSession(capability, request);
    expect(startedReservation.receipt.attempt.status).toBe('started');

    if (!completed) expect(providerCalls).toBe(0);
    const afterStart = (completed ? reconciliationStore : fixture.store).readHostStateSnapshot(identity);

    if (!completed) assert.ok(afterStart.ledger);
    assert.ok(afterStart.ledgerVersion);

    const retryLease = completed
      ? null
      : {
          ...startedReservation.receipt.attempt.lease,
          thread_id: nativeSessionHandle + '-retry',
          generation: startedReservation.receipt.attempt.lease.generation + 1,
        };

    reconciledReceipt = await reconciliationStore.reconcileWorkflowAttempt({
      identity,
      expectedWork: startedReservation.receipt.workVersion,
      expectedLedger: afterStart.ledgerVersion,
      attemptId: startedReservation.receipt.attempt.attempt_id,

      ...(completed
        ? { outcome: 'completed' as const, result: persistedResult, providerEvidence, decision: null, retryLease: null }
        : { outcome: 'no_effect' as const, result: null, providerEvidence, decision, retryLease: retryLease! }),
    });
    replayReconciledReceipt = !completed;
    const afterReconciliation = reconciliationStore.readHostStateSnapshot(identity);

    const persistedAttempt = afterReconciliation.work?.execution.assignment_attempts.find(
      (entry) => entry.attempt_id === startedReservation.receipt.attempt.attempt_id,
    );

    assert.ok(persistedAttempt && afterReconciliation.ledger);
    expect(persistedAttempt).toEqual(reconciledReceipt.attempt);

    if (completed) {
      expect(persistedAttempt).toMatchObject({
        status: 'completed',
        result: persistedResult,
        result_digest: canonicalJsonDigest(persistedResult),
        reconciliation: {
          principal,
          outcome: 'completed',
          result_digest: canonicalJsonDigest(persistedResult),
          provider_evidence: providerEvidence,
          decision: null,
          retry_lease: null,
        },
      });
      const replayBefore = reconciliationStore.readHostStateSnapshot(identity);
      let result: unknown;
      await assert.doesNotReject(async () => {
        result = await dispatchWorkflowAssignment(capability, request);
      });
      expect(result).toEqual(persistedResult);
      expect(providerCalls).toBe(0);
      expect(reconciliationStore.readHostStateSnapshot(identity)).toEqual(replayBefore);

      return;
    }

    assert.ok(afterStart.ledger);
    expect(persistedAttempt).toMatchObject({
      status: 'no_effect',
      result: null,
      result_digest: null,
      lease: startedReservation.receipt.attempt.lease,
      reconciliation: {
        principal,
        outcome: 'no_effect',
        result_digest: null,
        provider_evidence: providerEvidence,
        decision,
        retry_lease: retryLease,
      },
    });
    expect(afterReconciliation.ledger).toEqual(afterStart.ledger);
    const deniedBefore = afterReconciliation;

    await assert.rejects(
      reserveWorkflowAssignmentForSession(capability, request),
      /workflow session action was already completed or requires reconciliation/,
    );
    reconciledReceipt = {
      ...reconciledReceipt,
      identity: { ...reconciledReceipt.identity, integrations_digest: '0'.repeat(64) },
    };
    await assert.rejects(reserveWorkflowAssignmentForSession(capability, request), foreignIdentityError);
    expect(providerCalls).toBe(0);
    expect(reconciliationStore.readHostStateSnapshot(identity)).toEqual(deniedBefore);
  });
}
