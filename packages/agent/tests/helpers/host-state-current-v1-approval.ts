import { expect } from 'bun:test';
import { computeEdictumWorkflowApprovalEvidenceDigest } from '../../src/governance/edictum-boundary.ts';
import { HostStateStore } from '../../src/host-state.ts';
import type { WorkflowAttemptApprovalVerifier } from '../../src/host-state.ts';
import {
  attemptRequest,
  clone,
  commitHostState,
  firstTicket,
  fixture,
  governanceRows,
  identity,
  next,
  parseJsonRecord,
  presentSnapshot,
  protectedInvocation,
  readPresentSnapshot,
  reconciliationBinding,
  requiredValue,
  reopenStore,
  revokeTicket,
  verifiedWorkflowApproval,
  workflowAssignmentFixture,
  workspace,
} from './host-state-test-shared.ts';
import { hostFixture, database, store } from './host-state-current-v1-context.ts';

function installApprovalVerifier(verifier: WorkflowAttemptApprovalVerifier) {
  hostFixture.setStore(new HostStateStore(database, workspace, undefined, undefined, verifier));
}

const defaultVerifier: WorkflowAttemptApprovalVerifier = {
  principal: 'fixture:approver',
  verify: async (request: Parameters<WorkflowAttemptApprovalVerifier['verify']>[0]) =>
    verifiedWorkflowApproval(request),
};

export const approvalCases = {
  'host assignment adapter binds the persisted checkpoint, ledger, scope and permit before starting'() {
    const initial = commitHostState(fixture());
    const invocation = workflowAssignmentFixture(initial);
    const changed = clone(invocation);
    changed.workContext.binding.scope_id = 'foreign-scope';
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/persisted state/);
    changed.workContext.binding = initial.work.binding;
    changed.workContext.permit.lease.ledger_revision++;
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/ledger revision/);
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    expect(store.claimWorkflowAssignment(invocation, '5'.repeat(64)).attempt.status).toBe('started');
    expect(() => store.claimWorkflowAssignment(invocation, '5'.repeat(64))).toThrow(/compare-and-swap/);
  },
  async 'protected assignment denial writes neither an attempt nor an approval; successful claim reserves both atomically'() {
    let allowed = false;
    let verifierCalls = 0;
    installApprovalVerifier({
      principal: 'fixture:approver',
      verify: async (request) => {
        verifierCalls++;

        if (!allowed) return null;

        return verifiedWorkflowApproval(request);
      },
    });
    const initial = commitHostState(fixture());
    const invocation = protectedInvocation(initial);
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(invocation, '5'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow(/approval denied/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    expect(governanceRows()).toHaveLength(0);
    allowed = true;

    const authorized = await store.claimWorkflowAssignmentWithApproval(
      invocation,
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    expect(authorized.receipt.attempt.status).toBe('started');
    expect(requiredValue(authorized.approval, 'reserved workflow approval').status).toBe('reserved');
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts).toHaveLength(1);
    expect(governanceRows()).toHaveLength(1);
    const entered = store.beginWorkflowAttemptEffect(authorized);
    expect(requiredValue(entered.approval, 'entered workflow approval').status).toBe('commit_unknown');
    const completed = store.completeWorkflowAttemptWithApproval(entered, { accepted: true });
    expect(completed.receipt.attempt.status).toBe('completed');
    expect(requiredValue(completed.approval, 'completed workflow approval').status).toBe('applied');
    allowed = false;

    const replay = await store.claimWorkflowAssignmentWithApproval(
      invocation,
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    expect(replay.receipt.attempt).toEqual(completed.receipt.attempt);
    expect(replay.approval).toBeNull();
    expect(verifierCalls).toBe(2);
    const terminal = readPresentSnapshot(store, identity);
    const approvalsBeforeGate = governanceRows();
    expect(store.openReconciliationGate(reconciliationBinding(terminal)).status).toBe('open');
    expect(governanceRows()).toEqual(approvalsBeforeGate);
    expect(store.readHostStateSnapshot(identity)).toEqual(terminal);
  },
  async 'reserved protected attempt can be aborted after restart, but provider-entry uncertainty cannot'() {
    let approvalId = 'approval-recovery-1';

    const verifier = {
      principal: 'fixture:approver',
      verify: async (request: Parameters<WorkflowAttemptApprovalVerifier['verify']>[0]) =>
        verifiedWorkflowApproval(request, approvalId),
    };

    installApprovalVerifier(verifier);
    const initial = commitHostState(fixture());

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(initial),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    const other = store.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(store, identity), 1));
    reopenStore();
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/work version changed/);
    expect(() => store.abortUnstartedWorkflowAttempt(reserved.receipt)).toThrow(/protected attempt/);
    const recovered = store.abortUnstartedWorkflowAttempt(reserved);
    expect(requiredValue(recovered.work, 'recovered protected work').execution.assignment_attempts).toEqual([
      other.attempt,
    ]);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('aborted');
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/binding invalid/);
    approvalId = 'approval-recovery-2';
    installApprovalVerifier(verifier);

    const retry = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(presentSnapshot(recovered)),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    const entered = store.beginWorkflowAttemptEffect(retry);
    expect(requiredValue(entered.approval, 'commit-unknown workflow approval').status).toBe('commit_unknown');
    expect(() => store.abortUnstartedWorkflowAttempt(entered)).toThrow(/reservation receipt invalid/);
    expect(
      requiredValue(
        readPresentSnapshot(store, identity).work.execution.assignment_attempts.at(-1),
        'started retry attempt',
      ).status,
    ).toBe('started');
  },
  'unprotected pre-provider attempt can be aborted without deleting another assignment'() {
    const initial = commitHostState(fixture());
    const first = store.claimWorkflowAttempt(attemptRequest(initial, 0));
    const second = store.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(store, identity), 1));
    const foreignIdentity = { ...identity, work_id: 'absent-unprotected-work' };
    const foreignBefore = store.readHostStateSnapshot(foreignIdentity);
    const stateRows = database.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id');
    const rowsBeforeRefusal = stateRows.all();
    expect(foreignBefore.work).toBeNull();
    expect(() => store.abortUnstartedWorkflowAttempt({ ...first, identity: foreignIdentity })).toThrow(
      'unstarted attempt binding invalid',
    );
    expect(stateRows.all()).toEqual(rowsBeforeRefusal);
    expect(store.readHostStateSnapshot(foreignIdentity)).toEqual(foreignBefore);
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts).toEqual([
      first.attempt,
      second.attempt,
    ]);
    expect(database.inTransaction).toBe(false);
    const restored = store.abortUnstartedWorkflowAttempt(first);
    expect(requiredValue(restored.work, 'unprotected abort result').execution.assignment_attempts).toEqual([
      second.attempt,
    ]);
    expect(() => store.abortUnstartedWorkflowAttempt(first)).toThrow(/binding invalid/);
  },
  async 'an approval that expires after reservation cannot enter the provider'() {
    installApprovalVerifier({
      principal: 'fixture:approver',
      verify: async (request) => {
        const receipt = verifiedWorkflowApproval(request);

        const { evidence_digest: _evidenceDigest, ...unsigned } = {
          ...receipt,
          expires_at: new Date(Date.now() + 800).toISOString(),
        };

        return { ...unsigned, evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) };
      },
    });
    const initial = commitHostState(fixture());

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(initial),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 900));
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/expired before provider entry/);
    const restored = store.abortUnstartedWorkflowAttempt(reserved);
    expect(requiredValue(restored.work, 'expired approval abort result').execution.assignment_attempts).toEqual([]);
  },
  async 'failed provider-entry marker leaves the protected attempt abortable'() {
    installApprovalVerifier(defaultVerifier);
    const initial = commitHostState(fixture());

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(initial),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    database.exec(
      "CREATE TRIGGER fail_provider_entry BEFORE UPDATE ON agent_host_governance WHEN OLD.kind='approval' BEGIN SELECT RAISE(ABORT, 'injected provider-entry failure'); END",
    );
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/injected provider-entry failure/);
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts).toEqual([reserved.receipt.attempt]);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('reserved');
    database.exec('DROP TRIGGER fail_provider_entry');
    const restored = store.abortUnstartedWorkflowAttempt(reserved);
    expect(requiredValue(restored.work, 'provider marker abort result').execution.assignment_attempts).toEqual([]);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('aborted');
  },
  async 'protected approval claim and completion roll back together when either SQLite write fails'() {
    installApprovalVerifier(defaultVerifier);
    const initial = commitHostState(fixture());
    const invocation = protectedInvocation(initial);
    database.exec(
      "CREATE TRIGGER fail_protected_claim BEFORE UPDATE ON agent_host_state WHEN OLD.kind='work' BEGIN SELECT RAISE(ABORT, 'injected protected claim failure'); END",
    );
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(invocation, '5'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow(/injected protected claim failure/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    expect(governanceRows()).toHaveLength(0);
    database.exec('DROP TRIGGER fail_protected_claim');

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      invocation,
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    const entered = store.beginWorkflowAttemptEffect(reserved);
    database.exec(
      "CREATE TRIGGER fail_protected_completion BEFORE UPDATE ON agent_host_governance WHEN OLD.kind='approval' BEGIN SELECT RAISE(ABORT, 'injected protected completion failure'); END",
    );
    expect(() => store.completeWorkflowAttemptWithApproval(entered, { accepted: true })).toThrow(
      /injected protected completion failure/,
    );
    expect(
      requiredValue(
        readPresentSnapshot(store, identity).work.execution.assignment_attempts.at(-1),
        'started protected attempt',
      ).status,
    ).toBe('started');
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('commit_unknown');
    database.exec('DROP TRIGGER fail_protected_completion');
    expect(store.completeWorkflowAttemptWithApproval(entered, { accepted: true }).receipt.attempt.status).toBe(
      'completed',
    );
  },
  async 'foreign, stale and forged approval evidence cannot create a protected attempt'() {
    let alter: (receipt: ReturnType<typeof verifiedWorkflowApproval>) => ReturnType<typeof verifiedWorkflowApproval> = (
      receipt,
    ) => receipt;

    installApprovalVerifier({
      principal: 'fixture:approver',
      verify: async (request) => alter(verifiedWorkflowApproval(request)),
    });
    const initial = commitHostState(fixture());
    const invocation = protectedInvocation(initial);

    const resign = (receipt: ReturnType<typeof verifiedWorkflowApproval>) => {
      const { evidence_digest: _digest, ...unsigned } = receipt;

      return { ...unsigned, evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) };
    };

    const changes: readonly ((
      receipt: ReturnType<typeof verifiedWorkflowApproval>,
    ) => ReturnType<typeof verifiedWorkflowApproval>)[] = [
      (receipt) => resign({ ...receipt, project: 'foreign-project' }),
      (receipt) => resign({ ...receipt, operation_hash: '0'.repeat(64) }),
      (receipt) => resign({ ...receipt, expires_at: new Date(Date.now() - 1000).toISOString() }),
      (receipt) => ({ ...receipt, evidence_digest: '0'.repeat(64) }),
    ];

    for (const change of changes) {
      alter = change;
      await Promise.resolve(
        expect(
          store.claimWorkflowAssignmentWithApproval(invocation, '5'.repeat(64), 'source.write', 'approvals'),
        ).rejects.toThrow(/approval receipt binding invalid/),
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(initial);
      expect(governanceRows()).toHaveLength(0);
    }
  },
  'host assignment adapter replays a completed result after a lease revocation without another write'() {
    const initial = commitHostState(fixture());
    const invocation = workflowAssignmentFixture(initial);
    const started = store.claimWorkflowAssignment(invocation, '5'.repeat(64));
    const completed = store.completeWorkflowAttempt(started, { answer: 'persisted' });
    const revoke = next();
    revoke.nextWork.lease = null;
    const ticket = firstTicket(revoke.nextLedger);
    ticket.generation++;
    revokeTicket(revoke.nextLedger, ticket);
    commitHostState(revoke);
    const beforeReplay = readPresentSnapshot(store, identity);
    const replay = store.claimWorkflowAssignment(invocation, '5'.repeat(64));
    expect(replay.attempt).toEqual(completed.attempt);
    expect(replay.workVersion).toEqual(beforeReplay.workVersion);
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeReplay);
    const changed = clone(invocation);
    changed.workContext.permit.lease.generation++;
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/completed replay lease binding/);
    changed.workContext.permit = { ...invocation.workContext.permit, dispatch_authorized: false };
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/assignment permit binding/);
    expect(() => store.claimWorkflowAssignment(invocation, '6'.repeat(64))).toThrow(/request changed/);
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeReplay);
  },
};
