import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { HostStateStore } from '../../src/host-state.ts';
import type { WorkflowAttemptReconciliationRequest } from '../../src/host-state.ts';
import { reconcileUnissuedLocalSessionAction } from '../../src/orchestration/local-session-reconciliation.ts';
import {
  activeClaimFor,
  attemptRequest,
  clone,
  commitHostState,
  databasePath,
  decision,
  firstTicket,
  fixture,
  governanceRows,
  handles,
  identity,
  invokeMalformedReconciliationRequest,
  invokeMalformedReconciliationResponse,
  next,
  prepareLocalNoEffectRetryFixture,
  protectedInvocation,
  readPresentSnapshot,
  reconciliationAuthorization,
  reconciliationRequest,
  requiredValue,
  reopenStore,
  setFixtureField,
  verifyingStore,
  workspace,
  type HostWorkflowAssignment,
} from './host-state-test-shared.ts';
import { hostFixture, database, store, startAttempt } from './host-state-current-v1-context.ts';

export const reconciliationCases = {
  async 'verifier principal and function are pinned at store construction'() {
    const started = startAttempt();
    const verifier = { principal: 'runtime:test-verifier', verify: reconciliationAuthorization };
    const verified = new HostStateStore(database, workspace, verifier);
    verifier.principal = 'other-machine';
    setFixtureField(verifier, 'verify', () => null);
    expect(() => setFixtureField(verified, 'reconciliationPrincipal', 'other-machine')).toThrow();
    expect(() => Object.defineProperty(verified, 'reconciliationPrincipal', { value: 'other-machine' })).toThrow();
    expect(
      requiredValue(
        (await verified.reconcileWorkflowAttempt(reconciliationRequest(started))).attempt.reconciliation,
        'pinned reconciliation receipt',
      ).principal,
    ).toBe('runtime:test-verifier');
  },
  async 'observed completion requires a typed trusted authorization and persists for replay after reopen'() {
    const started = startAttempt();
    store.markWorkflowAttemptUncertain(started);
    const request = reconciliationRequest(started);
    const before = readPresentSnapshot(store, identity);
    await Promise.resolve(expect(store.reconcileWorkflowAttempt(request)).rejects.toThrow(/verifier required/));

    for (const response of [null, true, { accepted: true }]) {
      await Promise.resolve(
        expect(invokeMalformedReconciliationResponse(database, request, response)).rejects.toThrow(),
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(before);
    }

    const verified = verifyingStore(database, reconciliationAuthorization);
    const completed = await verified.reconcileWorkflowAttempt(request);
    expect(requiredValue(completed.attempt.reconciliation, 'completed reconciliation receipt').attempt_id).toBe(
      started.attempt.attempt_id,
    );
    expect(completed.attempt.result).toEqual(request.result);
    expect(readPresentSnapshot(verified, identity).ledgerVersion).toEqual(before.ledgerVersion);
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);
    const other = new HostStateStore(reopened, workspace);
    expect(other.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(other, identity)))).toEqual(completed);
    expect(() => other.completeWorkflowAttempt(started, request.result)).toThrow(/completion binding/);
  },
  async 'reconciliation replay after reopen returns the persisted receipt and rejects changed proof inputs'() {
    const started = startAttempt();
    const request = reconciliationRequest(started);
    const verifierCalls = { count: 0 };

    const verified = verifyingStore(database, (input, state) => {
      verifierCalls.count++;

      return reconciliationAuthorization(input, state);
    });

    const completed = await verified.reconcileWorkflowAttempt(request);
    const beforeReplay = readPresentSnapshot(store, identity);
    reopenStore();

    const reopened = verifyingStore(database, () => {
      verifierCalls.count++;
      throw new Error('replay must not reverify');
    });

    expect(await reopened.reconcileWorkflowAttempt(request)).toEqual(completed);
    expect(reopened.readHostStateSnapshot(identity)).toEqual(beforeReplay);
    expect(verifierCalls.count).toBe(1);

    const changedInputs: readonly WorkflowAttemptReconciliationRequest[] = [
      { ...request, result: { recovered: 'changed' } },
      { ...request, providerEvidence: { ...request.providerEvidence, sha256: '9'.repeat(64) } },
      { ...request, retryLease: { ticket_id: 'ticket-work', thread_id: 'changed', generation: 2 } },
    ];

    for (const changed of changedInputs) {
      await Promise.resolve(expect(reopened.reconcileWorkflowAttempt(changed)).rejects.toThrow(/replay binding/));
      expect(reopened.readHostStateSnapshot(identity)).toEqual(beforeReplay);
    }

    expect(verifierCalls.count).toBe(1);
  },
  async 'proven no effect retains predecessor and permits exactly the authorized new fence'() {
    hostFixture.setPreserveHostFixtureRoot('case failed or timed out');
    const deadline = performance.now() + 5_000;
    const initial = fixture();
    initial.nextWork.contracts.decisions.push(decision);
    commitHostState(initial);
    const started = store.claimWorkflowAttempt(attemptRequest());
    const request = reconciliationRequest(started, 'no_effect');
    const verified = verifyingStore(database, reconciliationAuthorization);
    await verified.reconcileWorkflowAttempt(request);
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/retry fence/);
    expect(() => store.completeWorkflowAttempt(started, { late: true })).toThrow(/completion binding/);
    const renew = next();
    Object.assign(firstTicket(renew.nextLedger), { thread_id: 'recovery', generation: 2 });
    Object.assign(requiredValue(activeClaimFor(renew.nextLedger), 'active recovery claim'), {
      thread_id: 'recovery',
      generation: 2,
    });
    renew.nextWork.lease = requiredValue(request.retryLease, 'authorized retry lease');
    commitHostState(renew);
    const beforeRetry = readPresentSnapshot(store, identity);
    const retryTemplate = protectedInvocation(beforeRetry);
    // Bind this component invocation to the actual retained attempt, rather than the config's first stage.
    // Both calls below must deny at the Host approval boundary without persisting a new attempt.

    const retryInvocation: HostWorkflowAssignment = {
      ...retryTemplate,
      stage: { ...retryTemplate.stage, id: started.attempt.stage_id },
      workContext: {
        ...retryTemplate.workContext,
        permit: { ...retryTemplate.workContext.permit, stage_id: started.attempt.stage_id },
      },
    };

    const approvalsBeforeRetry = governanceRows();
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(retryInvocation, '6'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow('attempt request changed'),
    );
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(retryInvocation, '5'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow('trusted workflow approval verifier required'),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeRetry);
    expect(governanceRows()).toEqual(approvalsBeforeRetry);
    const retry = store.claimWorkflowAttempt(attemptRequest(beforeRetry));
    expect(retry.attempt.previous_attempt_id).toBe(started.attempt.attempt_id);
    expect(retry.attempt.attempt_id).not.toBe(started.attempt.attempt_id);
    expect(() => store.claimWorkflowAttempt(attemptRequest(beforeRetry))).toThrow(/compare-and-swap/);
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/reconciliation/);
    store.completeWorkflowAttempt(retry, 'finished');
    expect(
      readPresentSnapshot(store, identity).work.execution.assignment_attempts.map((entry) => entry.status),
    ).toEqual(['no_effect', 'completed']);
    const prior = readPresentSnapshot(store, identity);
    const sameThreadStarted = store.claimWorkflowAttempt(attemptRequest(prior, 1));
    const sameThreadRequest = reconciliationRequest(sameThreadStarted, 'no_effect');
    const sameThreadLease = requiredValue(sameThreadRequest.retryLease, 'same-thread authorized retry lease');
    expect(sameThreadLease.thread_id).toBe(sameThreadStarted.attempt.lease.thread_id);
    expect(sameThreadLease.generation).toBe(sameThreadStarted.attempt.lease.generation + 1);
    const reconciled = await verified.reconcileWorkflowAttempt(sameThreadRequest);
    expect(reconciled.attempt.reconciliation?.retry_lease).toEqual(sameThreadLease);
    const settled = readPresentSnapshot(store, identity);
    expect(() => store.claimWorkflowAttempt(attemptRequest(settled, 1))).toThrow('retry fence');
    expect(store.readHostStateSnapshot(identity)).toEqual(settled);
    const sameThreadRenewal = next(settled);
    firstTicket(sameThreadRenewal.nextLedger).generation = sameThreadLease.generation;
    requiredValue(activeClaimFor(sameThreadRenewal.nextLedger), 'same-thread active claim').generation =
      sameThreadLease.generation;
    sameThreadRenewal.nextWork.lease = clone(sameThreadLease);
    const renewed = commitHostState(sameThreadRenewal);
    expect(renewed.work.execution.assignment_attempts).toEqual(settled.work.execution.assignment_attempts);
    expect(firstTicket(renewed.ledger).thread_id).toBe(sameThreadStarted.attempt.lease.thread_id);
    expect(firstTicket(renewed.ledger).generation).toBe(sameThreadLease.generation);
    const sameThreadRetry = store.claimWorkflowAttempt(attemptRequest(renewed, 1));
    expect(sameThreadRetry.attempt.previous_attempt_id).toBe(sameThreadStarted.attempt.attempt_id);
    expect(sameThreadRetry.attempt.lease).toEqual(sameThreadLease);
    expect(() => store.completeWorkflowAttempt(sameThreadStarted, { late: true })).toThrow('completion binding');
    store.completeWorkflowAttempt(sameThreadRetry, 'same-thread retry finished');
    const complete = readPresentSnapshot(store, identity);
    expect(complete.work.execution.assignment_attempts.slice(0, 2)).toEqual([
      ...prior.work.execution.assignment_attempts,
    ]);
    expect(complete.work.execution.assignment_attempts.map((entry) => entry.status)).toEqual([
      'no_effect',
      'completed',
      'no_effect',
      'completed',
    ]);

    if (performance.now() >= deadline) throw new Error('Host no-effect retry fixture exceeded its case deadline');
    hostFixture.setPreserveHostFixtureRoot(false);
  },
  async 'no-effect reconciliation replay after reopen binds the decision, evidence, lease and versions'() {
    const initial = fixture();
    initial.nextWork.contracts.decisions.push(decision);
    commitHostState(initial);
    const started = store.claimWorkflowAttempt(attemptRequest());
    const request = reconciliationRequest(started, 'no_effect');
    const verified = verifyingStore(database, reconciliationAuthorization);
    const reconciled = await verified.reconcileWorkflowAttempt(request);
    const persisted = readPresentSnapshot(store, identity);
    reopenStore();

    await Promise.resolve(
      expect(new HostStateStore(database, workspace).reconcileWorkflowAttempt(request)).rejects.toThrow(
        /verifier required/,
      ),
    );

    const reopened = verifyingStore(database, () => {
      throw new Error('exact replay must not reverify');
    });

    expect(await reopened.reconcileWorkflowAttempt(request)).toEqual(reconciled);
    expect(reopened.readHostStateSnapshot(identity)).toEqual(persisted);

    const retryLease = requiredValue(request.retryLease, 'no-effect retry lease');

    const changedInputs: readonly WorkflowAttemptReconciliationRequest[] = [
      { ...request, decision: { ...decision, sha256: '9'.repeat(64) } },
      { ...request, providerEvidence: { ...request.providerEvidence, sha256: '9'.repeat(64) } },
      { ...request, retryLease: { ...retryLease, generation: retryLease.generation + 1 } },
      { ...request, expectedWork: { ...request.expectedWork, digest: '9'.repeat(64) } },
      { ...request, expectedLedger: { ...request.expectedLedger, digest: '9'.repeat(64) } },
    ];

    for (const changed of changedInputs) {
      await Promise.resolve(expect(reopened.reconcileWorkflowAttempt(changed)).rejects.toThrow(/replay binding/));
      expect(reopened.readHostStateSnapshot(identity)).toEqual(persisted);
    }
  },
  async 'local no-effect helper replays the exact completed retry fence after a lost acknowledgement'() {
    const prepared = await prepareLocalNoEffectRetryFixture({ loseFinalAcknowledgement: true });
    await Promise.resolve(
      expect(reconcileUnissuedLocalSessionAction(prepared.input)).rejects.toThrow(
        'simulated lost retry-fence acknowledgement',
      ),
    );
    const persisted = prepared.hostStore.readHostStateSnapshot(identity);
    const journalBeforeReplay = clone(prepared.journal);
    const callsBeforeReplay = { ...prepared.calls };
    expect(prepared.calls).toEqual({
      compareAndSwapHostState: 2,
      reconcileWorkflowAttempt: 1,
      verify: 1,
    });

    const retry = await reconcileUnissuedLocalSessionAction(prepared.input);

    expect(retry).toEqual(persisted);
    expect(retry.work).toEqual(persisted.work);
    expect(retry.ledger).toEqual(persisted.ledger);
    expect(retry.workVersion).toEqual(persisted.workVersion);
    expect(retry.ledgerVersion).toEqual(persisted.ledgerVersion);
    expect(prepared.journal).toEqual(journalBeforeReplay);
    expect(prepared.calls).toEqual(callsBeforeReplay);
  },
  async 'invalid no-effect proof requests fail before calling the host verifier'() {
    const initial = fixture();
    initial.nextWork.contracts.decisions.push(decision);
    commitHostState(initial);
    const started = store.claimWorkflowAttempt(attemptRequest());

    const request = reconciliationRequest(started, 'no_effect'),
      before = readPresentSnapshot(store, identity);

    let calls = 0;

    const verified = verifyingStore(database, (input, state) => {
      calls++;

      return reconciliationAuthorization(input, state);
    });

    const invalid: readonly unknown[] = [
      { ...request, decision: null },
      { ...request, retryLease: started.attempt.lease },
      { ...request, providerEvidence: { ...request.providerEvidence, path: '../foreign.json' } },
      { ...request, outcome: 'unknown' },
      { ...request, result: 'not-no-effect' },
    ];

    for (const input of invalid)
      await Promise.resolve(expect(invokeMalformedReconciliationRequest(verified, input)).rejects.toThrow());
    await Promise.resolve(
      expect(
        verified.reconcileWorkflowAttempt({ ...request, decision: { ...decision, sha256: '9'.repeat(64) } }),
      ).rejects.toThrow(/reconciliation decision is not bound to work/),
    );
    expect(calls).toBe(0);
    expect(store.readHostStateSnapshot(identity)).toEqual(before);
  },
  async 'competing reconciliation proofs commit once and a failed write leaves no authorization behind'() {
    const started = startAttempt();

    const request = reconciliationRequest(started),
      before = readPresentSnapshot(store, identity);

    const verified = verifyingStore(database, reconciliationAuthorization);
    database.exec(
      "CREATE TRIGGER fail_resolution BEFORE UPDATE ON agent_host_state WHEN OLD.kind='work' BEGIN SELECT RAISE(ABORT, 'injected reconciliation failure'); END",
    );
    await Promise.resolve(
      expect(verified.reconcileWorkflowAttempt(request)).rejects.toThrow(/injected reconciliation failure/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(before);
    database.exec('DROP TRIGGER fail_resolution');
    const otherDb = new Database(databasePath, { strict: true });
    handles.push(otherDb);
    const other = verifyingStore(otherDb, reconciliationAuthorization);

    const outcomes = await Promise.allSettled([
      verified.reconcileWorkflowAttempt(request),
      other.reconcileWorkflowAttempt(request),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    const rejectionReason: unknown = requiredValue(rejected, 'rejected reconciliation outcome').reason;

    if (!(rejectionReason instanceof Error)) throw new Error('competing reconciliation did not reject with an Error');
    expect(rejectionReason.message).toMatch(/compare-and-swap/);
    expect(readPresentSnapshot(store, identity).workVersion.revision).toBe(before.workVersion.revision + 1);
    expect(readPresentSnapshot(store, identity).ledgerVersion).toEqual(before.ledgerVersion);
  },
};
