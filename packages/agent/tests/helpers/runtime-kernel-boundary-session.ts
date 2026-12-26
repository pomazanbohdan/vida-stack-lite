import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { expect, spyOn } from 'bun:test';
import path from 'node:path';
import type { TrustedHostServices, WorkExecutionContextRequest } from '../../src/runtime-kernel.js';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import {
  createAutomaticWorkAdmissionFixture,
  withAutomaticWorkAdmissionCase,
} from './automatic-work-admission-fixture.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, type WorkIdentity } from '../../src/host-state.ts';
import type { WorkExecutionContext } from '../../src/orchestration/workflow-session-reservation-contract.ts';

import {
  createTrustedLocalSessionComposition,
  dispatchWorkflowAssignment,
  prepareWorkflowExecution,
} from '../../src/runtime-kernel.ts';
import { observedServices } from './runtime-kernel-boundary-host.ts';

export async function prepareAdmittedSessionFixture(
  workId: string,
  caseFixture?: ReturnType<typeof createAutomaticWorkAdmissionFixture>,
) {
  const fixture = caseFixture ?? createAutomaticWorkAdmissionFixture(false, true);

  try {
    const input = fixture.prepare(workId, 'user:' + workId);

    if (!input.nativeSessionHandle) throw new Error('lease fixture has no native session handle');
    input.intakePath = `.agent/work/${workId}/raw-intake.json`;
    await writeFile(
      path.join(fixture.root, input.intakePath),
      JSON.stringify({
        schema: 'VidaLocalSessionIntake/v1',
        work_item: input.workItem,
        native_session_handle: input.nativeSessionHandle,
        scope_path: input.scopePath,
        acceptance_path: input.acceptancePath,
        runtime_code_paths: input.runtimeCodePaths,
        route: input.route,
        risk: input.risk,
        change_kind: input.changeKind,
      }),
    );
    const admitted = fixture.admit(input);
    const work = admitted.host.work;

    if (!work) throw new Error('lease fixture has no admitted Work');

    return {
      fixture,
      identity: {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: work.binding.lifecycle_work_id,
      },
      nativeSessionHandle: input.nativeSessionHandle,
      workItem: input.workItem,
    };
  } catch (error) {
    if (caseFixture === undefined)
      completeOwnedCleanup(
        [
          () => {
            fixture.close({ retainRoot: true });

            return undefined;
          },
        ],
        { error },
      );
    throw error;
  }
}

export async function observeLocalSessionComposition(
  input: Parameters<typeof createTrustedLocalSessionComposition>[0],
) {
  let result: Awaited<ReturnType<typeof createTrustedLocalSessionComposition>> | undefined;
  await assert.doesNotReject(async () => {
    result = await createTrustedLocalSessionComposition(input);
  });
  assert.ok(result);

  return result;
}

export function localSessionServices(
  governanceCapability: NonNullable<TrustedHostServices['governanceCapability']>,
  observe = () => {},
): TrustedHostServices {
  return {
    governanceCapability,
    ...observedServices(observe, () => null),
  };
}

function admittedFixtureWorkContext(
  store: HostStateStore,
  identity: WorkIdentity,
  request: WorkExecutionContextRequest,
): WorkExecutionContext {
  const current = store.readHostStateSnapshot(identity);
  const work = current.work;
  assert.ok(work?.lease && current.workVersion && current.ledgerVersion && current.ledger);
  const lease = work.lease;
  const ticket = current.ledger.tickets.find((entry) => entry.ticket_id === lease.ticket_id);
  assert.ok(ticket?.expires_at);

  return {
    schema: 'WorkExecutionContext/v1',
    binding: work.binding,
    permit: {
      context_digest: canonicalJsonDigest(work.binding),
      checkpoint_revision: current.workVersion.revision,
      checkpoint_digest: current.workVersion.digest,
      runtime_current_revision: 1,
      stage_id: request.stageId,
      assignment_index: request.assignmentIndex,
      dispatch_authorized: true,
      lease: {
        thread_id: lease.thread_id,
        ticket_id: lease.ticket_id,
        generation: lease.generation,
        ledger_revision: current.ledgerVersion.revision,
        expires_at: ticket.expires_at,
        active_resources: [...ticket.active_resources],
        blocked_resources: [...ticket.blocked_resources],
      },
    },
  };
}

type Admitted = Awaited<ReturnType<typeof prepareAdmittedSessionFixture>>;

export function sessionInput({ fixture, identity, nativeSessionHandle }: Admitted) {
  return {
    repositoryRoot: fixture.root,
    repositoryId: identity.repository_id,
    projectIds: identity.project_ids,
    nativeSessionHandle,
    admittedWork: { workId: identity.work_id, store: fixture.store },
  };
}

export function workflowServices(
  { fixture, identity, workItem }: Admitted,
  store = fixture.store,
): TrustedHostServices {
  return {
    ...localSessionServices(store.governanceCapability),
    runtimeRevision: () => ({
      sourceRevision: fixture.store.readHostStateSnapshot(identity).work!.binding.runtime_code_digest,
      currentRevision: 1,
    }),
    resolveWorkflowWorkItem: () => workItem,
    resolveWorkExecutionContext: (request) => admittedFixtureWorkContext(fixture.store, identity, request),
  };
}

export async function prepareAdmittedWorkflowAssignment(
  admitted: Awaited<ReturnType<typeof prepareAdmittedSessionFixture>>,
  services: TrustedHostServices,
  compose: (
    input: Parameters<typeof createTrustedLocalSessionComposition>[0],
  ) => Promise<Awaited<ReturnType<typeof createTrustedLocalSessionComposition>>> = observeLocalSessionComposition,
) {
  const { fixture, identity } = admitted;
  const composition = await compose({ ...sessionInput(admitted), services });
  const capability = composition.workflowExecutionCapability;
  assert.ok(capability);
  let prepared: Awaited<ReturnType<typeof prepareWorkflowExecution>> | undefined;
  await assert.doesNotReject(async () => {
    prepared = await prepareWorkflowExecution(capability, {
      repositoryRoot: fixture.root,
      configDigest: runtimeConfigDigest(fixture.config),
      teamId: 'default-development',
      workItemId: identity.work_id,
    });
  });
  assert.ok(prepared);
  const workflow = fixture.config.workflows[prepared.workflowId];
  assert.ok(workflow);
  const stage = workflow.stages.find((entry) => entry.id === workflow.entry_stage);
  const assignment = stage?.assignments[0];
  assert.ok(stage && assignment);

  return {
    capability,
    stage,
    assignment,
    request: {
      repositoryRoot: fixture.root,
      configDigest: runtimeConfigDigest(fixture.config),
      teamId: 'default-development',
      workflowId: prepared.workflowId,
      stageId: stage.id,
      assignmentIndex: 0,
      workItemId: identity.work_id,
      workItemDigest: prepared.workItemDigest,
      workContextDigest: prepared.workContextDigest,
      input: { work_item_id: identity.work_id },
    },
  };
}

export function verifyLocalFailure(failurePhase: 'reservation' | 'provider') {
  return withAdmitted('local-failure-', async (admitted) => {
    const { fixture, identity } = admitted;
    const failure = new Error('injected local ' + failurePhase + ' failure');
    let providerCalls = 0;
    let validationCalls = 0;
    let claimedBeforeFailure = false;

    const { capability, request } = await prepareAdmittedWorkflowAssignment(admitted, {
      ...workflowServices(admitted),
      resolveWorkExecutionContext: (contextRequest) => {
        const state = fixture.store.readHostStateSnapshot(identity);

        if (failurePhase === 'reservation' && state.work?.execution.assignment_attempts.length) {
          claimedBeforeFailure = true;
          throw failure;
        }

        return admittedFixtureWorkContext(fixture.store, identity, contextRequest);
      },
      dispatchWorkflowAssignment: () => {
        providerCalls++;
        const state = fixture.store.readHostStateSnapshot(identity);
        claimedBeforeFailure = state.work?.execution.assignment_attempts[0]?.status === 'started';
        throw failure;
      },
      validateWorkflowAssignmentResult: () => {
        validationCalls++;
      },
    });

    await assert.rejects(dispatchWorkflowAssignment(capability, request), (error) => error === failure);
    expect(claimedBeforeFailure).toBe(true);
    expect(providerCalls).toBe(failurePhase === 'provider' ? 1 : 0);
    expect(validationCalls).toBe(0);
    const attempts = fixture.store.readHostStateSnapshot(identity).work?.execution.assignment_attempts;

    if (failurePhase === 'reservation') {
      expect(attempts).toEqual([]);
    } else {
      expect(attempts).toHaveLength(1);
      expect(attempts?.[0]).toMatchObject({
        status: 'uncertain',
        stage_id: request.stageId,
        assignment_index: request.assignmentIndex,
        result: null,
        result_digest: null,
      });
    }
  });
}

export const localDispatchCaseMs = 10000;

export function verifyDispatch() {
  return withAutomaticWorkAdmissionCase(async ({ createFixture, onCleanup }) => {
    let phaseStarted = performance.now();

    const phase = (name: string): void => {
      const now = performance.now();
      console.log(
        JSON.stringify({ schema: 'LocalWorkflowFixtureTiming/v1', phase: name, elapsed_ms: now - phaseStarted }),
      );
      phaseStarted = now;
    };

    const admitted = await prepareAdmittedSessionFixture('local-dispatch-' + randomUUID(), createFixture(false, true));

    const { fixture, identity, nativeSessionHandle } = admitted;
    phase('admit');
    const originalClaim = fixture.store.claimWorkflowAssignment.bind(fixture.store);
    const snapshotReads = spyOn(fixture.store, 'readHostStateSnapshot');

    const claimObserver = spyOn(fixture.store, 'claimWorkflowAssignment').mockImplementation((...args) => {
      const beforeReads = snapshotReads.mock.calls.length;
      const started = performance.now();

      try {
        return originalClaim(...args);
      } finally {
        console.log(
          JSON.stringify({
            schema: 'LocalWorkflowFixtureTiming/v1',
            phase: 'store-claim',
            elapsed_ms: performance.now() - started,
            public_snapshot_calls: snapshotReads.mock.calls.length - beforeReads,
          }),
        );
      }
    });

    onCleanup(() => {
      claimObserver.mockRestore();
      snapshotReads.mockRestore();
    });
    const observed: string[] = [];

    const { capability, request, stage, assignment } = await prepareAdmittedWorkflowAssignment(admitted, {
      ...workflowServices(admitted),
      dispatchWorkflowAssignment: (invocation) => {
        observed.push('dispatch');
        const persistedWork = fixture.store.readHostStateSnapshot(identity).work;
        assert.ok(persistedWork);
        expect(invocation.workContext.binding).toEqual(persistedWork.binding);
        expect(invocation.workContext.permit.lease.thread_id).toBe(nativeSessionHandle);

        return { observed: invocation.assignment.role };
      },
      validateWorkflowAssignmentResult: (invocation, result) => {
        observed.push('validate');
        expect(result).toEqual({ observed: invocation.assignment.role });
      },
    });

    phase('compose-prepare');
    let result: unknown;
    await assert.doesNotReject(async () => {
      result = await dispatchWorkflowAssignment(capability, request);
    });
    phase('dispatch-complete');
    expect(result).toEqual({ observed: assignment.role });
    expect(observed).toEqual(['dispatch', 'validate']);
    const state = fixture.store.readHostStateSnapshot(identity);
    expect(state.work?.execution.assignment_attempts).toHaveLength(1);
    const attempt = state.work?.execution.assignment_attempts[0];
    expect(attempt).toMatchObject({
      status: 'completed',
      stage_id: stage.id,
      assignment_index: 0,
      result_digest: canonicalJsonDigest(result),
    });
    expect(attempt?.lease).toMatchObject({
      thread_id: nativeSessionHandle,
      ticket_id: state.work?.lease?.ticket_id,
      generation: state.work?.lease?.generation,
    });
  }, localDispatchCaseMs);
}

export function withAdmitted(prefix: string, verify: (admitted: Admitted) => Promise<void> | void) {
  return withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const admitted = await prepareAdmittedSessionFixture(prefix + randomUUID(), createFixture(false, true));

    return verify(admitted);
  });
}
