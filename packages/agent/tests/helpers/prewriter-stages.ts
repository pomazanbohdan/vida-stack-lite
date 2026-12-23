import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { executionBudget } from '../../bin/bun.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, type RuntimeCodeRebindRequest } from '../../src/host-state.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { compareScopedSourceSnapshots } from '../../src/orchestration/scoped-source-snapshot-comparison.ts';
import { readConfiguredContinuationSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import type { FailedPrewriterTransitionRequest } from '../../src/orchestration/failed-prewriter-transition.ts';
import {
  bindFrontierContractReferences,
  failedFrontierJournalFixture,
  seedFrontierHostFixture,
  withConfiguredFrontierHostFixture,
} from './configured-frontier-host-fixture.ts';
import { continuationReceiptPayload, runtimeCodeRebindVerifier } from './continuation-fixture.ts';
import { sourceScope as continuationSourceScope } from './delivered-work-continuation-fixture.ts';
import { expectRejection } from './expect-rejection.ts';
import {
  invokeUnknownFunction,
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  requiredLease,
  requiredValue,
  withFixtureCleanup,
  type SqliteNameRow,
} from './host-state-test-shared.ts';
import { currentJournal as initialSourceJournal } from './initial-source-work-fixture.ts';
import { readonlyDispatchRepairRows } from './host-state-sql-readers.ts';
import { seedOriginalFrontierEngine } from './original-frontier-engine-fixture.ts';
import { pauseReadonlyDispatchHostFixture, withReadonlyDispatchHostFixture } from './readonly-dispatch-host-fixture.ts';

type FrontierFixture = Parameters<Parameters<typeof withConfiguredFrontierHostFixture>[0]>[0];

type FrontierContext = Parameters<Parameters<typeof withConfiguredFrontierHostFixture>[0]>[1];

type ReadonlyCurrent = Parameters<Parameters<typeof withReadonlyDispatchHostFixture>[0]>[0];

async function prepareFailedPrewriterPrefix(f: FrontierFixture, ctx: FrontierContext, deadline: number) {
  const { root, config, workspaceId, input } = ctx;

  bindFrontierContractReferences(input);
  seedFrontierHostFixture(f, input);
  await seedOriginalFrontierEngine(root, config, input, executionBudget(5_000, 500, deadline));
  const failed = failedFrontierJournalFixture(input.receipt.successor_journal);
  f.db
    .query(
      'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .run(canonicalJson(failed), canonicalJsonDigest(failed), workspaceId, f.identity.work_id);
  const before = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
  const journal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'failed prewriter journal');
  const source = requiredValue(failed.source_scope, 'failed prewriter source scope');

  const changed = continuationSourceScope(
    source.entries.map((entry) => ({
      ...entry,
      bytes: requiredValue(entry.bytes, 'failed source entry bytes') + 1,
      sha256: '9'.repeat(64),
    })),
  );

  const originalProof = input.receipt.request.sourceTransition;

  if (originalProof.status !== 'closed_config_rebind_proven')
    throw new Error('Expected fixture configured endpoint proof');

  const request: FailedPrewriterTransitionRequest = {
    schema: 'FailedPrewriterTransitionRequest/v1',
    recovery_id: 'host-fixture-failed-wave',
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: input.receipt.request.nativeSessionHandle,
    original_receipt_digest: canonicalJsonDigest(input.receipt),
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    currentSourceScope: changed,
    authorizedSourceChanges: compareScopedSourceSnapshots(source, changed),
    sourceTransition: originalProof,
    targetProjectContextDigest: input.receipt.request.targetProjectContextDigest,
  };

  return {
    before,
    changed,
    config,
    deadline,
    f,
    failed,
    input,
    journal,
    originalProof,
    request,
    root,
    source,
    workspaceId,
  };
}

type PrewriterStage = Awaited<ReturnType<typeof prepareFailedPrewriterPrefix>>;

export async function withPrewriterStage(run: (stage: PrewriterStage) => Promise<void> | void) {
  await withConfiguredFrontierHostFixture(async (f, ctx, deadline) => {
    const stage = await prepareFailedPrewriterPrefix(f, ctx, deadline);

    await run(stage);
  }, 'normal');
}

export function runCasAndProofDenials(stage: PrewriterStage) {
  const { f, request, workspaceId } = stage;

  const rows = readFixtureHostRows(f.db);

  const originalBytes = continuationReceiptPayload(f.db, workspaceId, 'original continuation row');

  const receiptTable = () =>
    f.db
      .query<SqliteNameRow, [string]>('SELECT name FROM sqlite_master WHERE name=?')
      .all('agent_host_failed_prewriter_recovery');

  const beforeTables = receiptTable();
  expect(beforeTables).toEqual([]);

  for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal'] as const) {
    expect(() =>
      f.store.transitionFailedPrewriter({
        request: { ...request, [key]: { ...request[key], revision: request[key].revision + 1 } },
        verifyCurrent: () => {},
      }),
    ).toThrow(
      key === 'expectedJournal' ? 'failed prewriter transition Journal CAS changed' : 'state compare-and-swap conflict',
    );
    expect(readFixtureHostRows(f.db)).toEqual(rows);
  }

  const proofError = new Error('controlled failed-wave proof');
  let proofFailure: unknown;

  try {
    f.store.transitionFailedPrewriter({
      request,
      verifyCurrent: () => {
        throw proofError;
      },
    });
  } catch (error) {
    proofFailure = error;
  }

  expect(proofFailure).toBe(proofError);
  expect(readFixtureHostRows(f.db)).toEqual(rows);
  expect(f.store.readFailedPrewriterRecoveryReceipt(f.identity, 1)).toBeNull();

  return { beforeTables, originalBytes, receiptTable, rows };
}

type PrewriterDenials = ReturnType<typeof runCasAndProofDenials>;

export async function runInvalidVerifiersAndTrigger(stage: PrewriterStage, denials: PrewriterDenials) {
  const { before, f, request } = stage;
  const { beforeTables, receiptTable, rows } = denials;

  const invalidVerifiers: readonly { verifyCurrent: unknown; message: string }[] = [
    {
      verifyCurrent: () => Promise.resolve(),
      message: 'failed prewriter current endpoint proof must finish synchronously',
    },
    { verifyCurrent: async () => {}, message: 'failed prewriter transition requires synchronous current proof' },
  ];

  for (const { verifyCurrent, message } of invalidVerifiers) {
    expect(() => {
      invokeUnknownFunction(f.store.transitionFailedPrewriter.bind(f.store), undefined, [{ request, verifyCurrent }]);
    }).toThrow(message);
    expect(readFixtureHostRows(f.db)).toEqual(rows);
  }

  f.db.exec(
    "CREATE TRIGGER reject_host_failed_wave BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'controlled failed-wave Journal write'); END",
  );
  await withFixtureCleanup(async () => {
    expect(() => f.store.transitionFailedPrewriter({ request, verifyCurrent: () => {} })).toThrow(
      'controlled failed-wave Journal write',
    );
    expect(readFixtureHostRows(f.db)).toEqual(rows);
    expect(receiptTable()).toEqual(beforeTables);
    expect(f.store.readFailedPrewriterRecoveryReceipt(f.identity, 1)).toBeNull();
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  }, [
    () => {
      f.db.exec('DROP TRIGGER reject_host_failed_wave');
    },
  ]);
}

export function runHappyTransition(stage: PrewriterStage) {
  const { f, request } = stage;

  const result = presentSnapshot(
    f.store.transitionFailedPrewriter({
      request,
      verifyCurrent: (inspected) => {
        expect(Object.isFrozen(inspected)).toBe(true);
        expect(Reflect.set(inspected.sourceTransition.transition, 'target_runtime_code_digest', 'c'.repeat(64))).toBe(
          false,
        );
      },
    }),
  );

  return result;
}

export function runRecoveryViews(stage: PrewriterStage) {
  const { f, input } = stage;

  const recovery = requiredValue(
    f.store.readFailedPrewriterRecoveryReceipt(f.identity, 1),
    'failed-wave recovery receipt',
  );

  const recoveryViewRows = readFixtureHostRows(f.db);
  expect(f.store.readFailedPrewriterRecoveryReceipt(f.identity, 2)).toBeNull();

  const recoveryView = requiredValue(
    f.store.readConfiguredFrontierRecoveryView(f.identity, 1),
    'configured recovered frontier view',
  );

  expect(recoveryView).toEqual({ original: input.receipt, recovery });

  const recoveredLookup = requiredValue(
    f.store.readDeliveredWorkContinuation(f.identity, 1),
    'configured continuation after recovery',
  );

  expect(recoveredLookup.recovery).toEqual(recovery);
  expect(Object.isFrozen(recoveredLookup)).toBe(true);
  expect(Object.isFrozen(recoveryView)).toBe(true);
  expect(f.store.readConfiguredFrontierRecoveryView(f.identity, 1)).toEqual(recoveryView);
  expect(readFixtureHostRows(f.db)).toEqual(recoveryViewRows);

  return { recoveredLookup, recovery, recoveryView, recoveryViewRows };
}

type PrewriterViews = ReturnType<typeof runRecoveryViews>;

export function runArchiveCorpus(stage: PrewriterStage, views: PrewriterViews) {
  const { f } = stage;
  const { recovery, recoveryViewRows } = views;

  const archiveRows = f.db.query(
    'SELECT * FROM agent_host_failed_prewriter_recovery ORDER BY workspace_id,work_id,attempt,recovery_id',
  );

  const retainedArchive = archiveRows.all();
  expect(retainedArchive).toHaveLength(1);

  const archivedItem = requiredValue(
    recovery.prior_journal.items.find((item) => item.observation !== null),
    'failed-wave archived report item',
  );

  const archivedObservation = requiredValue(archivedItem.observation, 'failed-wave archived observation');
  expect(f.store.findArchivedReportedObservation(f.identity.work_id, 1, archivedObservation)).toEqual(archivedItem);
  expect(() =>
    f.store.findArchivedReportedObservation(f.identity.work_id, 1, {
      ...archivedObservation,
      issue_id: archivedObservation.issue_id + ':foreign',
    }),
  ).toThrow('archived failed prewriter report retry differs');
  expect(readFixtureHostRows(f.db)).toEqual(recoveryViewRows);
  expect(archiveRows.all()).toEqual(retainedArchive);
  const missingAction = '0'.repeat(64);
  expect(recovery.prior_journal.items.every((item) => item.request.action_id !== missingAction)).toBe(true);
  expect(
    f.store.findArchivedReportedObservation(f.identity.work_id, 1, {
      ...archivedObservation,
      action_id: missingAction,
    }),
  ).toBeNull();
  expect(f.store.findArchivedReportedObservation(f.identity.work_id, 2, archivedObservation)).toBeNull();
  expect(readFixtureHostRows(f.db)).toEqual(recoveryViewRows);
  expect(archiveRows.all()).toEqual(retainedArchive);

  return { archivedItem, archivedObservation, archiveRows, retainedArchive };
}

export function runRecoveryFields(
  stage: PrewriterStage,
  views: PrewriterViews,
  result: ReturnType<typeof runHappyTransition>,
) {
  const { before, changed, f, failed, journal, originalProof, request } = stage;
  const { recovery } = views;

  expect(recovery.request).toEqual(request);
  expect(recovery.prior_work).toEqual(before.work);
  expect(recovery.prior_ledger).toEqual(before.ledger);
  expect(recovery.prior_journal).toEqual(failed);
  expect(recovery.successor_work).toEqual(result.work);
  expect(recovery.successor_ledger).toEqual(result.ledger);
  expect(recovery.successor_journal.completed).toEqual(failed.completed);
  expect(recovery.rights_granted).toBe(false);
  expect(recovery.accepted_result).toBe(false);
  expect(recovery.runtime_acceptance).toBe(false);
  expect(result.workVersion).toEqual({
    revision: before.workVersion.revision + 1,
    digest: canonicalJsonDigest(result.work),
  });
  expect(result.ledgerVersion).toEqual({
    revision: before.ledgerVersion.revision + 1,
    digest: canonicalJsonDigest(result.ledger),
  });
  expect(result.maintenanceGeneration).toBe(before.maintenanceGeneration);
  expect(result.ledger.open_generation).toBe(before.ledger.open_generation);
  const endpoint = originalProof.transition;
  expect(result.work.binding).toEqual({
    ...before.work.binding,
    work_source_revision: changed.digest,
    config_digest: endpoint.target_config_digest,
    schema_digest: endpoint.target_schema_digest,
    runtime_code_digest: endpoint.target_runtime_code_digest,
    runtime_source_revision: endpoint.target_runtime_code_digest,
  });
  expect(result.work.lifecycle).toEqual({
    ...before.work.lifecycle,
    revision: before.work.lifecycle.revision + 1,
    source_revision: changed.digest,
    config_binding: {
      config_digest: endpoint.target_config_digest,
      schema_digest: endpoint.target_schema_digest,
      runtime_code_digest: endpoint.target_runtime_code_digest,
    },
  });
  expect(result.work.execution).toEqual(before.work.execution);

  const priorTicket = requiredValue(
    before.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(before.work).ticket_id),
    'prior failed-wave ticket',
  );

  const priorClaim = requiredValue(
    before.ledger.claims.find((claim) => claim.ticket_id === priorTicket.ticket_id && claim.status === 'active'),
    'prior failed-wave claim',
  );

  const nextTicket = requiredValue(
    result.ledger.tickets.find((ticket) => ticket.ticket_id === requiredLease(result.work).ticket_id),
    'successor failed-wave ticket',
  );

  const nextClaim = requiredValue(
    result.ledger.claims.find((claim) => claim.ticket_id === nextTicket.ticket_id && claim.status === 'active'),
    'successor failed-wave claim',
  );

  expect(nextTicket.ticket_id).not.toBe(priorTicket.ticket_id);
  expect(nextTicket.exclusive_resources).toEqual(priorTicket.exclusive_resources);
  expect(nextTicket.active_resources).toEqual(priorTicket.active_resources);
  expect(nextTicket.blocked_resources).toEqual([]);
  expect(nextTicket.claim_ids).toEqual([nextClaim.claim_id]);
  expect(nextClaim.resources).toEqual(priorClaim.resources);
  expect(nextClaim.lease_expires_at).toBe(requiredValue(nextTicket.expires_at, 'successor failed-wave expiry'));
  expect(result.ledger.tickets.find((ticket) => ticket.ticket_id === priorTicket.ticket_id)).toEqual({
    ...priorTicket,
    status: 'read_only',
    active_resources: [],
    blocked_resources: [],
    expires_at: null,
  });
  expect(result.ledger.claims.find((claim) => claim.claim_id === priorClaim.claim_id)).toEqual({
    ...priorClaim,
    status: 'recovered',
  });
  expect(recovery.journal_version).toEqual({
    revision: journal.version.revision + 1,
    digest: canonicalJsonDigest(recovery.successor_journal),
  });
  expect(requiredValue(f.store.readWorkSessionJournal(f.identity), 'recovered wave').state).toEqual(
    recovery.successor_journal,
  );
  expect(recovery.successor_journal.items.length).toBeGreaterThan(0);

  for (const item of recovery.successor_journal.items) {
    expect(item.issue_id).toBeNull();
    expect(item.observation).toBeNull();
    expect(failed.items.some((prior) => prior.request.action_id === item.request.action_id)).toBe(false);
  }
}

export function runEngineAndArchiveLoops(stage: PrewriterStage, views: PrewriterViews) {
  const { changed, f, failed, input } = stage;
  const { recovery } = views;

  const currentEngine = readConfiguredContinuationSessionEngineSnapshot(
    {
      ...input.prewriterBinding,
      context: { ...input.prewriterBinding.context, scope_digest: changed.digest },
      runId: requiredValue(input.receipt.prior_work.execution.run_id, 'original engine run'),
    },
    input.receipt,
    recovery,
  );

  expect(currentEngine.status).toBe('suspended');
  expect(currentEngine.run_id).toBe(requiredValue(input.receipt.prior_work.execution.run_id, 'original engine run'));
  expect(currentEngine.requests).toEqual(recovery.successor_journal.items.map((item) => item.request));

  for (const failedItem of failed.items) {
    expect(
      f.store.findArchivedReportedObservation(
        f.identity.work_id,
        1,
        requiredValue(failedItem.observation, 'failed observation'),
      ),
    ).toEqual(failedItem);
  }
}

export function runStaleRetryDenial(stage: PrewriterStage, denials: PrewriterDenials) {
  const { f, request, workspaceId } = stage;
  const { originalBytes } = denials;

  expect(continuationReceiptPayload(f.db, workspaceId, 'original continuation row')).toBe(originalBytes);
  const afterRows = readFixtureHostRows(f.db);
  expect(() => f.store.transitionFailedPrewriter({ request, verifyCurrent: () => {} })).toThrow(
    'state compare-and-swap conflict',
  );
  expect(readFixtureHostRows(f.db)).toEqual(afterRows);
}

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
