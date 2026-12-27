import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, type RuntimeCodeRebindRequest } from '../../src/host-state.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { runtimeCodeRebindVerifier } from './continuation-fixture.ts';
import { expectRejection } from './expect-rejection.ts';
import { parseJsonRecord, presentSnapshot, readFixtureHostRows, requiredValue } from './host-state-test-shared.ts';
import { currentJournal as initialSourceJournal } from './initial-source-work-fixture.ts';
import { readonlyDispatchRepairRows } from './host-state-sql-readers.ts';
import { pauseReadonlyDispatchHostFixture, withReadonlyDispatchHostFixture } from './readonly-dispatch-host-fixture.ts';

type ReadonlyCurrent = Parameters<Parameters<typeof withReadonlyDispatchHostFixture>[0]>[0];

export async function withReadonlyReplacementStage(
  run: (stage: { current: ReadonlyCurrent; deadline: number }) => Promise<void> | void,
) {
  await withReadonlyDispatchHostFixture(async (current, deadline) => {
    await run({ current, deadline });
  });
}

export function prepareReadonlyReplacement(stage: { current: ReadonlyCurrent; deadline: number }) {
  const { current, deadline } = stage;

  const { store, ledger, item, issueId, paused, journal, plan, db } = pauseReadonlyDispatchHostFixture(current);
  expect(store.commitReadOnlyDispatchRepair(plan)).toEqual(plan);
  // Activate only the prepared replacement; the original issued UNKNOWN stays
  // in its immutable repair/activation history and is never reissued.

  const activation = ledger.activateReadOnlyReplacement(
    current.identity.work_id,
    1,
    journal.version,
    item.request.action_id,
  );

  expect(activation.dispatch.prior_issue_id).toBe(issueId);
  expect(activation.dispatch.issue_id).toBe(plan.replacement_issue_id);
  expect(activation.snapshot.state.items[0]).toEqual({ ...item, issue_id: plan.replacement_issue_id });
  expect(store.readHostStateSnapshot(current.identity)).toEqual(paused);

  return { activation, current, db, deadline, issueId, item, journal, ledger, paused, plan, store };
}

type ReadonlyReplacementStage = ReturnType<typeof prepareReadonlyReplacement>;

export function runResumeAndApprovals(stage: ReadonlyReplacementStage) {
  const { activation, current, db, ledger, paused, store } = stage;

  const resumed = resumePausedLocalWork({
    store,
    ledger,
    identity: current.identity,
    attempt: 1,
    expectedWork: paused.workVersion,
    expectedLedger: paused.ledgerVersion,
    expectedJournal: activation.snapshot.version,
    nativeSessionHandle: requiredValue(current.input, 'Readonly dispatch admission').nativeSessionHandle,
    configDigest: paused.work.binding.config_digest,
    sourceDigest: paused.work.binding.work_source_revision,
  });

  expect(resumed.status).toBe('resumed');
  const active = presentSnapshot(store.readHostStateSnapshot(current.identity));

  const approvals = active.work.lifecycle.references.filter(
    (reference) => reference.kind === 'execution_approval' && reference.disposition === 'current',
  );

  expect(approvals).toHaveLength(1);
  expect(approvals[0]).toMatchObject({
    artifact_schema: 'LocalSourceWriteAuthorization/v1',
    generation: null,
    implementation_fingerprint: null,
    decision: 'approved',
  });
  const principal = 'fixture:readonly-runtime-rebind';
  // Host consistency proof only, not attestation of installed runtime bytes.

  const verifier = runtimeCodeRebindVerifier(principal, (request) => ({
    owner_no_call_pointer: request.ownerNoCallPointer!,
  }));

  const checked = new HostStateStore(
    db,
    store.workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    current.root,
    verifier,
  );

  return { ...stage, active, approvals, checked, resumed, verifier };
}

type ReadonlyResumed = ReturnType<typeof runResumeAndApprovals>;

export function buildRebindRequest(stage: ReadonlyResumed) {
  const { activation, active, current, item } = stage;

  const rebind: RuntimeCodeRebindRequest = {
    identity: current.identity,
    attempt: 1,
    actionId: item.request.action_id,
    issueId: activation.dispatch.issue_id,
    nativeSessionHandle: requiredValue(active.work.lease, 'Resumed readonly owner').thread_id,
    expectedWork: active.workVersion,
    expectedLedger: active.ledgerVersion,
    expectedJournal: activation.snapshot.version,
    expectedMaintenanceGeneration: active.maintenanceGeneration,
    oldRuntimeCodeDigest: active.work.binding.runtime_code_digest,
    newRuntimeCodeDigest: canonicalJsonDigest('fixture:readonly-runtime-successor'),
    forwardOperationId: 'fixture:readonly-runtime-forward',
    parentManifestDigest: canonicalJsonDigest('fixture:readonly-runtime-parent-manifest'),
    successorManifestDigest: canonicalJsonDigest('fixture:readonly-runtime-successor-manifest'),
    ownerNoCallPointer: 'fixture:replacement-not-dispatched',
  };

  return { ...stage, rebind };
}

type ReadonlyRebind = ReturnType<typeof buildRebindRequest>;

export async function runRebindDenialAndCommit(stage: ReadonlyRebind) {
  const { activation, active, approvals, checked, current, db, deadline, item, ledger, plan, rebind } = stage;

  const activeRows = readFixtureHostRows(db);
  await expectRejection(
    checked.rebindRuntimeCode({ ...rebind, issueId: randomUUID() }),
    'runtime-code rebind issued read-only action changed',
  );
  expect(readFixtureHostRows(db)).toEqual(activeRows);
  expect(initialSourceJournal(current)).toEqual(activation.snapshot);
  const rebound = presentSnapshot(await checked.rebindRuntimeCode(rebind));
  expect(rebound.work.binding).toEqual({
    ...active.work.binding,
    runtime_code_digest: rebind.newRuntimeCodeDigest,
    runtime_source_revision: rebind.newRuntimeCodeDigest,
  });
  expect(rebound.work.lifecycle.references).toEqual(
    active.work.lifecycle.references.map((reference) =>
      approvals.some((approval) => approval.record_id === reference.record_id)
        ? { ...reference, disposition: 'retired' }
        : reference,
    ),
  );
  expect(rebound.work.execution).toEqual(active.work.execution);
  expect(rebound.work.lease).toEqual(active.work.lease);
  expect(rebound.ledger).toEqual(active.ledger);

  const rebindRow = requiredValue(
    db
      .query<{ payload: string; digest: string }, []>('SELECT payload,digest FROM agent_host_runtime_code_rebind')
      .get(),
    'Readonly runtime rebind receipt',
  );

  const rebindReceipt = parseJsonRecord(rebindRow.payload);
  expect(canonicalJsonDigest(rebindReceipt)).toBe(rebindRow.digest);
  expect(rebindReceipt).toMatchObject({
    request: rebind,
    retired_execution_approval_ids: approvals.map((reference) => reference.record_id),
    binding_history: { original_work: active.work, original_journal: activation.snapshot.state },
  });
  expect(readonlyDispatchRepairRows(db)).toEqual([
    { generation: 1, payload: canonicalJson(plan), digest: plan.digest },
  ]);
  expect(ledger.replacementDispatch(current.identity.work_id, 1, item.request.action_id)).toEqual(activation.dispatch);
  expect(initialSourceJournal(current)).toEqual(activation.snapshot);
  expect(checked.readHostStateSnapshot(current.identity)).toEqual(rebound);
  await expectRejection(checked.rebindRuntimeCode(rebind), 'state compare-and-swap conflict');
  expect(checked.readHostStateSnapshot(current.identity)).toEqual(rebound);
  expect(performance.now()).toBeLessThan(deadline);
}
