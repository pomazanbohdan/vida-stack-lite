import { isUnknownFunction } from './untrusted-call.ts';
import { expectRejection, rejectionReason } from './expect-rejection.ts';
import { expect, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { completeWorkflowAssignmentForSession, reserveWorkflowAssignmentForSession } from '../../src/runtime-kernel.ts';
import type { WorkflowAttemptApprovalAuthorization, HostStateSnapshot } from '../../src/host-state.ts';
import type { SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { readPersistedApproval, requireValue } from './interrupted-source-retirement-records.ts';
import {
  traceFixturePhases,
  beginFixturePhase,
  traceFixtureOperation,
} from './interrupted-source-retirement-admission.ts';
import { type Prepared, type Issued, type Resources } from './interrupted-source-retirement-cases.ts';

export async function verifyProtectedAbort(f: Prepared, resources: Resources, failure: Error) {
  const { issue, root, config, store, identity } = f;
  const readJournal = () => f.readJournal('stopped', 1);
  const journal = readJournal();

  const beginValue: unknown = Object.getOwnPropertyDescriptor(
    HostStateStore.prototype,
    'beginWorkflowAttemptEffect',
  )?.value;

  const abortValue: unknown = Object.getOwnPropertyDescriptor(
    HostStateStore.prototype,
    'abortUnstartedWorkflowAttempt',
  )?.value;

  const isBegin = (value: unknown): value is HostStateStore['beginWorkflowAttemptEffect'] => isUnknownFunction(value);

  const isAbort = (value: unknown): value is HostStateStore['abortUnstartedWorkflowAttempt'] =>
    isUnknownFunction(value);

  if (!isBegin(beginValue) || !isAbort(abortValue))
    throw new Error('HostStateStore workflow attempt methods are unavailable');
  const begin = beginValue;
  const abort = abortValue;

  let entered: WorkflowAttemptApprovalAuthorization | undefined;
  let before: HostStateSnapshot | undefined;
  let aborts = 0;

  const entrySpy = spyOn(HostStateStore.prototype, 'beginWorkflowAttemptEffect').mockImplementation(function (
    this: HostStateStore,
    authorization,
  ) {
    if (this.workspaceId !== store.workspaceId || authorization.receipt.identity.work_id !== identity.work_id)
      return begin.call(this, authorization);
    entered = authorization;
    before = store.readHostStateSnapshot(identity);
    throw failure;
  });

  const abortSpy = spyOn(HostStateStore.prototype, 'abortUnstartedWorkflowAttempt').mockImplementation(function (
    this: HostStateStore,
    authorization,
  ) {
    if (
      this.workspaceId === store.workspaceId &&
      'receipt' in authorization &&
      authorization.receipt.identity.work_id === identity.work_id
    ) {
      expect(authorization).toEqual(requireValue(entered, 'matching observed protected entry'));
      aborts += 1;
    }

    return abort.call(this, authorization);
  });

  try {
    expect(await rejectionReason(issue())).toBe(failure);
  } finally {
    entrySpy.mockRestore();
    abortSpy.mockRestore();
  }

  const authorization = requireValue(entered, 'observed protected effect entry');
  const initial = requireValue(before, 'entry Host snapshot');
  const work = requireValue(initial.work, 'entry Work');
  const approval = requireValue(authorization.approval, 'reserved entry approval');
  expect(aborts).toBe(1);
  expect(approval.status).toBe('reserved');
  expect(work.execution.assignment_attempts).toEqual([authorization.receipt.attempt]);
  const after = store.readHostStateSnapshot(identity);
  expect(after.work).toEqual({
    ...work,
    revision: work.revision + 1,
    lifecycle: { ...work.lifecycle, revision: work.revision + 1 },
    execution: { ...work.execution, assignment_attempts: [] },
  });
  expect(after.ledger).toEqual(initial.ledger);
  expect(after.ledgerVersion).toEqual(initial.ledgerVersion);
  expect(readJournal()).toEqual(journal);
  resources.database = openHostStateDatabase(root, sessionHandoffDatabaseRelativePath(config), store.workspaceId);
  const persisted = readPersistedApproval(resources.database, store.workspaceId, approval);
  expect(persisted.row.revision).toBe(2);
  const terminalAt = requireValue(persisted.record.terminal_at, 'aborted approval timestamp');
  expect(persisted.record).toEqual({ ...approval, status: 'aborted', terminal_at: terminalAt });
  expect(persisted.record.terminal_at).toBeTypeOf('string');
  expect(() => store.beginWorkflowAttemptEffect(authorization)).toThrow('workflow approval attempt binding invalid');
  expect(readPersistedApproval(resources.database, store.workspaceId, approval)).toEqual(persisted);
  expect(store.readHostStateSnapshot(identity)).toEqual(after);
  expect(readJournal()).toEqual(journal);
}

export async function verifyProtectedCommit(f: Issued, resources: Resources) {
  const endDatabaseOpen = beginFixturePhase(traceFixturePhases, 'selected-case-extra-host-db-open');
  resources.database = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);
  endDatabaseOpen();
  const db = resources.database;
  const journal = f.readJournal('stopped', 1);
  const item = requireValue(journal.state.items[0], 'issued protected action');
  const authorization = requireValue(f.reservation.authorization, 'issued authorization');
  const approval = requireValue(authorization.approval, 'issued approval');
  const capability = requireValue(f.executionCapability, 'issued execution capability');
  expect(item.request.stage_id).toBe('develop_task');
  expect(item.host_reservation).toEqual(f.reservation);
  expect(f.reservation.approvalAction).toBe('source.write');
  expect(approval.status).toBe('commit_unknown');
  const readApproval = () => readPersistedApproval(db, f.workspace, approval);
  const before = f.store.readHostStateSnapshot(f.identity);
  const approvalBefore = readApproval();
  expect(approvalBefore.record).toEqual(approval);
  expect(approvalBefore.row.revision).toBe(2);
  const summary = 'Controlled native Source observation completed without file changes';

  const observed: SessionBridgeObservation = {
    schema: 'VidaSessionObservation/v1',
    action_id: item.request.action_id,
    issue_id: requireValue(item.issue_id, 'protected issue ID'),
    host_attempt_id: authorization.receipt.attempt.attempt_id,
    agent_id: 'synthetic-protected-owner',
    tool_call_ref: 'synthetic:protected-completion',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    changed_paths: [],
    evidence_refs: [],
  };

  const foreignApproval = {
    ...f.reservation,
    authorization: {
      ...authorization,
      approval: { ...approval, binding: { ...approval.binding, operation_hash: '0'.repeat(64) } },
    },
  };

  await traceFixtureOperation(traceFixturePhases, 'foreign-approval-rejection', async () => {
    await expectRejection(
      completeWorkflowAssignmentForSession(capability, foreignApproval, observed),
      /workflow approval fencing conflict/,
    );
  });

  await traceFixtureOperation(traceFixturePhases, 'changed-context-rejection', async () => {
    await expectRejection(
      completeWorkflowAssignmentForSession(
        capability,
        { ...f.reservation, request: { ...f.reservation.request, workContextDigest: '0'.repeat(64) } },
        observed,
      ),
      /workflow native result context changed/,
    );
  });
  // The invalid approval and changed-context rejections must leave persisted work and approval untouched.

  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  expect(readApproval()).toEqual(approvalBefore);
  await traceFixtureOperation(traceFixturePhases, 'observed-result-and-approval-commit', async () => {
    await assert.doesNotReject(() => completeWorkflowAssignmentForSession(capability, f.reservation, observed));
  });

  const after = f.store.readHostStateSnapshot(f.identity);
  const attempts = requireValue(after.work, 'completed protected Work').execution.assignment_attempts;
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({
    attempt_id: authorization.receipt.attempt.attempt_id,
    status: 'completed',
    result: observed,
    result_digest: canonicalJsonDigest(observed),
  });
  const applied = readApproval();
  expect(applied.row.revision).toBe(3);
  expect(applied.record).toMatchObject({
    status: 'applied',
    attempt_id: authorization.receipt.attempt.attempt_id,
    store_id: approval.store_id,
    store_generation: approval.store_generation,
    fencing_token: approval.fencing_token,
    binding: approval.binding,
  });
  await traceFixtureOperation(traceFixturePhases, 'completed-reservation-replay-rejection', async () => {
    await expectRejection(
      reserveWorkflowAssignmentForSession(capability, f.reservation.request),
      /workflow session action was already completed or requires reconciliation/,
    );
  });

  await traceFixtureOperation(traceFixturePhases, 'stale-completion-rejection', async () => {
    await expectRejection(
      completeWorkflowAssignmentForSession(capability, f.reservation, observed),
      /workflow approval attempt binding invalid/,
    );
  });
  // Reservation replay and stale completion must leave the committed result unchanged.

  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
  expect(readApproval()).toEqual(applied);
  expect(f.readJournal('stopped', 1)).toEqual(journal);
}
