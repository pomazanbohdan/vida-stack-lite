import { expect, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { sessionBridgeRunId } from '../../src/orchestration/mastra-session-bridge.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  bindFrontierContractReferences,
  failedFrontierJournalFixture,
  seedFrontierHostFixture,
  mutableCoordinationLedger,
  withConfiguredFrontierHostFixture,
  withFrontierJournalFixture,
} from './configured-frontier-host-fixture.ts';
import { continuationReceiptPayload, runtimeCodeFixtureRequest } from './continuation-fixture.ts';
import { expectHistorySnapshotAfterOwner } from './ledger-cache-observer.ts';
import {
  corruptDeliveredContinuationDigest,
  corruptDeliveredContinuationDigestWithExpected,
} from './host-state-sql-readers.ts';
import {
  firstOf,
  invokeUnknownFunction,
  presentSnapshot,
  readFixtureHostRows,
  readPresentSnapshot,
  requiredValue,
  type GovernanceSqlRow,
  type ProducerInput,
} from './host-state-test-shared.ts';
import { createPrewriterPreparationObservation } from './public-prewriter-fixture.ts';
import { qualifiedRuntimeCodeEndpointFixture } from './qualified-runtime-code-fixture.ts';
import { nativeSessionLedgerRow, orderedGovernanceRows } from './session-ledger-readers.ts';

type ConfiguredStage = {
  f: Parameters<Parameters<typeof withConfiguredFrontierHostFixture>[0]>[0];
  setup: Parameters<Parameters<typeof withConfiguredFrontierHostFixture>[0]>[1];
  workspaceId: string;
};

export async function withConfiguredContinuationStage(run: (stage: ConfiguredStage) => Promise<void> | void) {
  await withConfiguredFrontierHostFixture(async (f, setup) => {
    await run({ f, setup, workspaceId: setup.workspaceId });
  });
}

export function prepareLookupPrefix(stage: ConfiguredStage) {
  const { f, setup } = stage;
  const { input } = setup;

  bindFrontierContractReferences(input);
  seedFrontierHostFixture(f, input);

  const before = requiredValue(
    f.store.readDeliveredWorkContinuation(f.identity, 1),
    'configured continuation before lookup',
  );

  const beforeViewRows = readFixtureHostRows(f.db);
  expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 2)).toBeNull();

  const beforeView = requiredValue(
    f.store.readConfiguredFrontierRecoveryView(f.identity, 1),
    'configured original recovery view',
  );

  expect(beforeView).toEqual({ original: input.receipt, recovery: null });
  expect(Object.isFrozen(beforeView)).toBe(true);
  expect(f.store.readConfiguredFrontierRecoveryView(f.identity, 1)).toEqual(beforeView);
  expect(readFixtureHostRows(f.db)).toEqual(beforeViewRows);
  const beforeJournal = requiredValue(before.journal, 'configured continuation journal');
  const codeProof = mock(qualifiedRuntimeCodeEndpointFixture);
  expect(() =>
    f.store.commitQualifiedRuntimeCodeContinuation(
      runtimeCodeFixtureRequest(f.identity, presentSnapshot(before.snapshot), beforeJournal),
      codeProof,
    ),
  ).toThrow('qualified runtime code continuation: owner, Source, run or quiescence differs');
  expect(codeProof).not.toHaveBeenCalled();
  expect(readFixtureHostRows(f.db)).toEqual(beforeViewRows);
  expect(f.store.readConfiguredFrontierRecoveryView(f.identity, 1)).toEqual(beforeView);
  expect(f.db.inTransaction).toBe(false);
  const beforeItem = requiredValue(before.item, 'configured continuation item');
  const beforeLedger = requiredValue(before.snapshot.ledger, 'configured continuation ledger');
  const beforeTicket = requiredValue(beforeLedger.tickets[0], 'configured continuation ticket');

  for (const value of [
    before,
    before.receipt,
    before.snapshot,
    beforeJournal,
    beforeJournal.state,
    beforeItem,
    before.items,
    before.item_statuses,
    beforeItem.request,
    beforeTicket.exclusive_resources,
  ])
    expect(Object.isFrozen(value)).toBe(true);
  expect(before.items.map((item) => item.request.role)).toEqual(['source-planner', 'security-prewriter']);
  expect(before.item_statuses).toEqual(['unissued', 'unissued']);
  expect(before.items.some((item) => item.request.action_id === input.receipt.request.action.request.action_id)).toBe(
    false,
  );

  return { ...stage, before, beforeJournal, beforeViewRows };
}

type LookupPrefix = ReturnType<typeof prepareLookupPrefix>;

export function runControlledJournalVariants(stage: LookupPrefix) {
  const { before, beforeJournal, f, setup, workspaceId } = stage;
  const { input } = setup;

  const row = requiredValue(
    nativeSessionLedgerRow(f.db, workspaceId, f.identity.work_id),
    'configured continuation native Journal',
  );

  const issueIds = ['71e62a38-b44b-470e-b732-81cefbaf983a', '1727e065-c8d6-4db1-b942-7d22388e7954'];

  const issuedItems = beforeJournal.state.items.map((item, index) => ({
    ...item,
    issue_id: requiredValue(issueIds[index], 'controlled issue id'),
  }));

  const summary = 'Controlled persisted reviewer result; no executor effect.';

  const reportedItems = issuedItems.map((item) => ({
    ...item,
    observation: parseSessionBridgeObservation({
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: item.issue_id,
      agent_id: 'fixture:reviewer',
      tool_call_ref: 'fixture:cooperative-result',
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['fixture:review-evidence'],
    }),
  }));

  const firstIssued = requiredValue(issuedItems[0], 'first controlled issued item');
  const firstReported = requiredValue(reportedItems[0], 'first controlled reported item');
  const secondUnissued = requiredValue(beforeJournal.state.items[1], 'second unissued item');

  const states = [
    { items: [firstIssued, secondUnissued], statuses: ['issued', 'unissued'], action: 'issued' },
    { items: [firstReported, secondUnissued], statuses: ['reported', 'unissued'], action: 'issued' },
    { items: reportedItems, statuses: ['reported', 'reported'], action: 'reported' },
  ] as const;

  for (const variant of states) {
    const journal = { ...beforeJournal.state, items: [...variant.items] };
    withFrontierJournalFixture(f, row, journal, (version) => {
      const observed = requiredValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'controlled lookup');
      expect(observed.item_statuses).toEqual(variant.statuses);
      expect(observed.action_status).toBe(variant.action);
      expect(observed.journal).toEqual({ state: journal, version });
      expect(observed.journal.state.completed).toEqual(input.receipt.prior_journal.completed);
      expect(observed.receipt).toEqual(before.receipt);
      expect(observed.snapshot).toEqual(before.snapshot);
      expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toEqual(observed);
    });
    expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toEqual(before);
  }

  return { ...stage, firstIssued, row, secondUnissued };
}

type LookupVariants = ReturnType<typeof runControlledJournalVariants>;

export function runLookupDenials(stage: LookupVariants) {
  const { before, beforeJournal, f, firstIssued, row, secondUnissued, workspaceId } = stage;

  const corrupt = { ...beforeJournal.state, items: [firstIssued] };
  withFrontierJournalFixture(f, row, corrupt, () => {
    expect(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).toThrow(
      'configured-frontier lookup current reviewer wave or issue custody differs',
    );
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before.snapshot);
  });
  expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toEqual(before);
  expect(nativeSessionLedgerRow(f.db, workspaceId, f.identity.work_id)).toEqual(row);
  expect(() => f.store.readDeliveredWorkContinuation(f.identity, 0)).toThrow(
    'delivered-work continuation attempt is invalid',
  );
  expect(() => f.db.transaction(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).deferred()).toThrow(
    'nested delivered-work continuation inspection forbidden',
  );
  expect(f.store.readDeliveredWorkContinuation(f.identity, 2)).toBeNull();
  const controlled = { ...beforeJournal.state, items: [firstIssued, secondUnissued] };
  const failure = new Error('controlled frontier Journal assertion failure');
  let observedFailure: unknown;

  try {
    withFrontierJournalFixture(f, row, controlled, () => {
      throw failure;
    });
  } catch (error) {
    observedFailure = error;
  }

  expect(observedFailure).toBe(failure);
  expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toEqual(before);
  expect(() =>
    withFrontierJournalFixture(f, { ...row, revision: row.revision + 1 }, controlled, () => undefined),
  ).toThrow('Configured frontier Journal fixture beforeimage changed.');
  expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toEqual(before);
}

export function runNativeIssueReportArc(stage: LookupVariants) {
  const { before, beforeJournal, f, workspaceId } = stage;

  const ledger = new MastraSessionLedger(f.db, workspaceId, f.config, f.root, f.store);
  let current = requiredValue(ledger.resume(f.identity.work_id, 1), 'Native prewriter Journal before issue');
  expect(current.state).toEqual(beforeJournal.state);
  current = ledger.issueWave(f.identity.work_id, 1, current.version);
  const issuedLookup = requiredValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'Native issued lookup');
  expect(issuedLookup.item_statuses).toEqual(['issued', 'issued']);
  expect(issuedLookup.action_status).toBe('issued');
  expect(issuedLookup.journal.version).toEqual(current.version);
  expect(issuedLookup.receipt).toEqual(before.receipt);
  const planner = requiredValue(current.state.items[0], 'Native Source planner');
  expect(planner.request.role).toBe('source-planner');
  // Controlled readonly caller reports exercise persistence, not independent native review.
  const originalWork = requiredValue(before.snapshot.work, 'Native prewriter Work');

  const preparation = createPrewriterPreparationObservation(
    { request: planner.request, issue_id: requiredValue(planner.issue_id, 'Native planner issue identity') },
    { work: originalWork, workId: f.identity.work_id },
    1,
  );

  const plannerSummary = JSON.stringify(preparation),
    observation = parseSessionBridgeObservation({
      schema: 'VidaSessionObservation/v1',
      action_id: planner.request.action_id,
      issue_id: requiredValue(planner.issue_id, 'Native planner issue identity'),
      agent_id: preparation.observer_id,
      tool_call_ref: 'fixture:synthetic-planner-call',
      status: 'reported_complete',
      summary: plannerSummary,
      output_digest: canonicalJsonDigest(plannerSummary),
      evidence_refs: preparation.evidence_refs,
    }),
    source = requiredValue(current.state.source_scope, 'Native prewriter Source scope');

  current = ledger.report(f.identity.work_id, 1, current.version, observation, source);
  const planned = readPresentSnapshot(f.store, f.identity);
  expect(planned.work.lifecycle.phase).toBe('PLAN');
  expect(planned.work.binding).toEqual(originalWork.binding);
  expect(planned.work.lease).toEqual(originalWork.lease);
  const observed = requiredValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'Native reported lookup');
  expect(observed.item_statuses).toEqual(['reported', 'issued']);
  expect(observed.action_status).toBe('issued');
  expect(observed.journal).toEqual({ state: current.state, version: current.version });
  expect(observed.journal.state.completed).toEqual(beforeJournal.state.completed);
  expect(observed.journal.state.step_id).toBe(beforeJournal.state.step_id);
  expect(observed.receipt).toEqual(before.receipt);
  expect(observed.snapshot).toEqual(planned);
  expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toEqual(observed);
  expect(ledger.resume(f.identity.work_id, 1)).toEqual(current);
  expect(ledger.report(f.identity.work_id, 1, current.version, observation, source)).toEqual(current);
  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(planned);
  expect(current.resume_status).toBe('issued_outcome_uncertain');
}

export function prepareDigestRepairPrefix(stage: ConfiguredStage) {
  const { f, setup, workspaceId } = stage;
  const { input } = setup;

  seedFrontierHostFixture(f, input);
  const before = readPresentSnapshot(f.store, f.identity);
  const beforeRows = readFixtureHostRows(f.db);

  const row = () =>
    requiredValue(
      f.db
        .query<{ payload: string; digest: string }, [string, string]>(
          'SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .get(workspaceId, f.identity.work_id),
      'continuation digest row',
    );

  const governance = () => orderedGovernanceRows(f.db);

  const originalRow = row();
  const ledger = new MastraSessionLedger(f.db, workspaceId, f.config, f.root, f.store);
  const context = { work_id: 'repair-producer-control', attempt: 1, scope_digest: 'c'.repeat(64) };

  const producerInput = {
    repositoryRoot: f.root,
    config: f.config,
    projectIds: f.identity.project_ids,
    selection: {
      team: 'default-development',
      kind: 'task',
      intent: 'task_execution',
      project: firstOf(f.identity.project_ids, 'repair project'),
      risk_flags: [],
      labels: [],
    },
    context,
    workflowId: 'task_execution',
    phase: 'initialize',
    runId: sessionBridgeRunId(workspaceId, context, 'task_execution'),
    expectedWork: null,
    expectedLedger: before.ledgerVersion,
    expectedJournal: null,
    maintenanceGeneration: before.maintenanceGeneration,
  } satisfies ProducerInput;

  const producer = f.store.beginSessionProducer(ledger, producerInput);
  expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
  expect(corruptDeliveredContinuationDigest(f.db, workspaceId, f.identity.work_id)).toBe(1);
  const staleRow = row();
  const actionId = input.receipt.request.action.request.action_id;
  const inspection = f.store.inspectDeliveredWorkContinuationRepair(f.identity, 1, actionId);
  expect(inspection.row).toEqual({
    payload: originalRow.payload,
    before_digest: staleRow.digest,
    after_digest: originalRow.digest,
  });

  return {
    ...stage,
    actionId,
    before,
    beforeRows,
    context,
    governance,
    input,
    inspection,
    ledger,
    originalRow,
    producer,
    producerInput,
    row,
    staleRow,
  };
}

type DigestRepairPrefix = ReturnType<typeof prepareDigestRepairPrefix>;

export function buildDigestRepairPlan(stage: DigestRepairPrefix) {
  const { governance, inspection } = stage;

  const body = {
    schema: 'DeliveredWorkContinuationIntegrityRepairPlan/v1',
    branch: 'configured_frontier',
    repair_id: 'host-frontier-digest-repair',
    actor: 'fixture:repair-owner',
    timestamp: new Date().toISOString(),
    inspection,
  };

  const plan = { ...body, digest: canonicalJsonDigest(body) };
  const pending = governance();

  return { ...stage, body, pending, plan };
}

type DigestRepairPlan = ReturnType<typeof buildDigestRepairPlan>;

export function runInvalidRepairPlanBattery(stage: DigestRepairPlan) {
  const { beforeRows, body, f, governance, inspection, pending, plan, row, staleRow } = stage;

  const invalidBodies = [
    { ...body, extra: true },
    { ...body, schema: 'ForeignRepair/v1' },
    { ...body, branch: 'unsupported' },
    { ...body, branch: 'historical_terminal_review' },
    { ...body, repair_id: 1 },
    { ...body, repair_id: 'UPPERCASE' },
    { ...body, repair_id: 'r'.repeat(81) },
    { ...body, actor: null },
    { ...body, actor: '' },
    { ...body, actor: ' fixture-owner' },
    { ...body, actor: 'fixture-owner ' },
    { ...body, actor: 'a'.repeat(257) },
    { ...body, actor: 'fixture\u0000owner' },
    { ...body, timestamp: '2026-02-30T00:00:00Z' },
    { ...body, inspection: { ...inspection, extra: true } },
    { ...body, inspection: { ...inspection, schema: 'ForeignInspection/v1' } },
    { ...body, inspection: { ...inspection, workspace_id: 'foreign-workspace' } },
    { ...body, inspection: { ...inspection, identity: { ...inspection.identity, extra: true } } },
    { ...body, inspection: { ...inspection, row: { ...inspection.row, extra: true } } },
    { ...body, inspection: { ...inspection, work_version: { ...inspection.work_version, extra: true } } },
    { ...body, inspection: { ...inspection, ledger_version: { ...inspection.ledger_version, extra: true } } },
    { ...body, inspection: { ...inspection, journal: { ...inspection.journal, extra: true } } },
    { ...body, inspection: { ...inspection, row: { ...inspection.row, payload: '{"request":null}' } } },
  ];

  const invalidPlans = [
    ...invalidBodies.map((changed) => ({ ...changed, digest: canonicalJsonDigest(changed) })),
    { ...plan, digest: null },
    { ...plan, digest: 'not-a-digest' },
    { ...plan, digest: '0'.repeat(64) },
  ];

  for (const invalid of invalidPlans) {
    for (const operation of [
      () => f.store.reserveDeliveredWorkContinuationRepair(invalid),
      () => f.store.applyDeliveredWorkContinuationRepair(invalid),
    ]) {
      expect(operation).toThrow('delivered-work continuation repair plan is malformed or changed');
      expect(governance()).toEqual(pending);
      expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
      expect(row()).toEqual(staleRow);
    }
  }
}

export function runProducerFence(stage: DigestRepairPlan) {
  const { beforeRows, f, governance, pending, plan, producer, row, staleRow, originalRow, workspaceId } = stage;

  expect(() => f.store.reserveDeliveredWorkContinuationRepair(plan)).toThrow('session producer is pending or unknown');
  expect(governance()).toEqual(pending);
  expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
  expect(row()).toEqual(staleRow);
  expect(() => f.store.settleSessionProducer(producer, null)).toThrow(
    'delivered-work continuation history receipt checksum or identity differs',
  );
  expect(governance()).toEqual(pending);
  expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
  expect(row()).toEqual(staleRow);
  expect(
    corruptDeliveredContinuationDigestWithExpected(
      f.db,
      originalRow.digest,
      workspaceId,
      f.identity.work_id,
      staleRow.digest,
    ),
  ).toBe(1);
  f.store.settleSessionProducer(producer, null);
  expect(
    corruptDeliveredContinuationDigestWithExpected(
      f.db,
      staleRow.digest,
      workspaceId,
      f.identity.work_id,
      originalRow.digest,
    ),
  ).toBe(1);
  const settled = governance();
  expect(() => f.store.applyDeliveredWorkContinuationRepair(plan)).toThrow(
    'delivered-work continuation repair reservation is missing',
  );
  expect(governance()).toEqual(settled);
  const reserved = f.store.reserveDeliveredWorkContinuationRepair(plan);
  expect(reserved.status).toBe('reserved');
  expect(f.store.reserveDeliveredWorkContinuationRepair(plan)).toEqual(reserved);
  expect(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).toThrow(
    'delivered-work continuation repair is pending or unknown',
  );
  expect(() => f.store.assertSessionProducerWriteAllowed()).toThrow(
    'delivered-work continuation repair is pending or unknown',
  );

  return { ...stage, reserved, settled };
}

type DigestRepairFence = ReturnType<typeof runProducerFence>;

export function runTriggerUnknownArc(stage: DigestRepairFence) {
  const { beforeRows, f, ledger, plan, producerInput, reserved, row, staleRow } = stage;

  f.db.exec(
    "CREATE TEMP TRIGGER interrupt_host_continuation_repair BEFORE UPDATE OF digest ON agent_host_delivered_work_continuation BEGIN SELECT RAISE(ABORT, 'controlled continuation digest failure'); END",
  );

  try {
    expect(() => f.store.applyDeliveredWorkContinuationRepair(plan)).toThrow('controlled continuation digest failure');
    expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
    expect(row()).toEqual(staleRow);
    const unknown = f.store.reserveDeliveredWorkContinuationRepair(plan);
    expect(unknown).toEqual({ ...reserved, status: 'commit_unknown', terminal_revision: 2 });
    expect(() => f.store.assertSessionProducerWriteAllowed()).toThrow(
      'delivered-work continuation repair is pending or unknown',
    );
    expect(() => f.store.beginSessionProducer(ledger, producerInput)).toThrow(
      'delivered-work continuation repair is pending or unknown',
    );
    expect(f.store.reserveDeliveredWorkContinuationRepair(plan)).toEqual(unknown);
  } finally {
    f.db.exec('DROP TRIGGER interrupt_host_continuation_repair');
  }
}

export function runAppliedRepairArc(stage: DigestRepairFence) {
  const {
    before,
    beforeRows,
    f,
    governance,
    input,
    ledger,
    originalRow,
    plan,
    producerInput,
    reserved,
    row,
    workspaceId,
  } = stage;

  expect(f.store.applyDeliveredWorkContinuationRepair(plan)).toEqual({
    status: 'applied',
    digest: originalRow.digest,
  });
  expect(row()).toEqual(originalRow);
  expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  expect(f.store.readDeliveredWorkContinuation(f.identity, 1)?.receipt).toEqual(input.receipt);
  expect(f.store.reserveDeliveredWorkContinuationRepair(plan)).toMatchObject({
    status: 'applied',
    operation_key: reserved.operation_key,
    fencing_token: reserved.fencing_token,
  });
  expect(f.store.applyDeliveredWorkContinuationRepair(plan)).toEqual({
    status: 'already_applied',
    digest: originalRow.digest,
  });
  const laterProducer = f.store.beginSessionProducer(ledger, producerInput);
  const later = governance();

  for (const operation of [
    () => f.store.reserveDeliveredWorkContinuationRepair(plan),
    () => f.store.applyDeliveredWorkContinuationRepair(plan),
  ]) {
    expect(operation).toThrow('session producer is pending or unknown');
    expect(governance()).toEqual(later);
    expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
    expect(row()).toEqual(originalRow);
  }

  f.store.settleSessionProducer(laterProducer, null);
  expect(
    f.db
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .run(workspaceId, f.identity.work_id).changes,
  ).toBe(1);
  const concurrent = readFixtureHostRows(f.db);
  const settledAfter = governance();
  expect(() => f.store.applyDeliveredWorkContinuationRepair(plan)).toThrow(
    'applied delivered-work continuation repair afterimage differs',
  );
  expect(readFixtureHostRows(f.db)).toEqual(concurrent);
  expect(governance()).toEqual(settledAfter);
  expect(row()).toEqual(originalRow);
}

export function runPeerSerialization(
  stage: ConfiguredStage,
  peerState: 'applied' | 'reserved' | 'unknown' | 'different-plan',
) {
  const { f, setup, workspaceId } = stage;
  const { input } = setup;

  seedFrontierHostFixture(f, input);
  const beforeRows = readFixtureHostRows(f.db);
  expect(corruptDeliveredContinuationDigest(f.db, workspaceId, f.identity.work_id)).toBe(1);

  const inspection = f.store.inspectDeliveredWorkContinuationRepair(
    f.identity,
    1,
    input.receipt.request.action.request.action_id,
  );

  const body = {
    schema: 'DeliveredWorkContinuationIntegrityRepairPlan/v1',
    branch: 'configured_frontier',
    repair_id: 'host-frontier-peer-apply',
    actor: 'fixture:repair-owner',
    timestamp: new Date().toISOString(),
    inspection,
  };

  const plan = { ...body, digest: canonicalJsonDigest(body) };
  const peerDb = new Database(f.db.filename, { strict: true });
  const transactionDescriptor = Object.getOwnPropertyDescriptor(peerDb, 'transaction');
  const originalTransaction = peerDb.transaction.bind(peerDb);
  let interleaved = false;
  let applied: ReturnType<HostStateStore['reserveDeliveredWorkContinuationRepair']> | undefined;

  const governance = () => orderedGovernanceRows(f.db);

  let afterPeer: GovernanceSqlRow[] | undefined;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const peer = new HostStateStore(peerDb, workspaceId, undefined, undefined, undefined, undefined, f.root);
    // Interpose only after A's real deferred read commits, before its immediate writer begins.
    // B uses the other real connection and the public reserve/apply operations.
    peerDb.transaction = <Args extends unknown[], Result>(callback: (...args: Args) => Result) => {
      const pending = originalTransaction(callback);

      const deferred = (...args: Args) => {
        const result = pending.deferred(...args);

        if (!interleaved) {
          interleaved = true;
          expect(result).toBeNull();
          expect(peerDb.inTransaction).toBe(false);
          const changedBody = { ...body, actor: 'fixture:other-repair-owner' };

          const peerPlan =
            peerState === 'different-plan' ? { ...changedBody, digest: canonicalJsonDigest(changedBody) } : plan;

          const reserved = f.store.reserveDeliveredWorkContinuationRepair(peerPlan);
          expect(reserved.status).toBe('reserved');

          if (peerState === 'unknown') {
            f.db.exec(
              "CREATE TEMP TRIGGER interrupt_peer_repair BEFORE UPDATE OF digest ON agent_host_delivered_work_continuation BEGIN SELECT RAISE(ABORT, 'controlled peer repair interruption'); END",
            );
            let applyFailure: { error: unknown } | undefined;

            try {
              expect(() => f.store.applyDeliveredWorkContinuationRepair(peerPlan)).toThrow(
                'controlled peer repair interruption',
              );
            } catch (error) {
              applyFailure = { error };
              throw error;
            } finally {
              completeOwnedCleanup(
                [
                  () => {
                    f.db.exec('DROP TRIGGER interrupt_peer_repair');
                  },
                ],
                applyFailure,
              );
            }
          } else if (peerState !== 'reserved') {
            expect(f.store.applyDeliveredWorkContinuationRepair(peerPlan)).toEqual({
              status: 'applied',
              digest: inspection.row.after_digest,
            });
          }

          applied = f.store.reserveDeliveredWorkContinuationRepair(peerPlan);
          expect(applied.status).toBe(
            peerState === 'unknown' ? 'commit_unknown' : peerState === 'reserved' ? 'reserved' : 'applied',
          );
          expect(applied.fencing_token).toBe(reserved.fencing_token);
          afterPeer = governance();
        }

        return result;
      };

      return Object.assign((...args: Args) => pending(...args), {
        deferred,
        immediate: pending.immediate,
        exclusive: pending.exclusive,
      });
    };

    if (peerState === 'applied') {
      const reservation = peer.reserveDeliveredWorkContinuationRepair(plan);
      expect(reservation).toEqual(requiredValue(applied, 'peer applied reservation'));
      expect(peer.applyDeliveredWorkContinuationRepair(plan)).toEqual({
        status: 'already_applied',
        digest: inspection.row.after_digest,
      });
      expect(f.store.readDeliveredWorkContinuation(f.identity, 1)?.receipt).toEqual(input.receipt);
    } else {
      expect(() => peer.reserveDeliveredWorkContinuationRepair(plan)).toThrow(
        peerState === 'different-plan'
          ? 'delivered-work continuation repair retry differs'
          : 'delivered-work continuation repair is pending or unknown',
      );
    }

    expect(interleaved).toBe(true);
    expect(governance()).toEqual(requiredValue(afterPeer, 'peer governance afterimage'));
    expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
    expect(
      f.db
        .query<{ payload: string; digest: string }, [string, string]>(
          'SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .get(workspaceId, f.identity.work_id),
    ).toEqual({
      payload: inspection.row.payload,
      digest:
        peerState === 'applied' || peerState === 'different-plan'
          ? inspection.row.after_digest
          : inspection.row.before_digest,
    });
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (transactionDescriptor) Object.defineProperty(peerDb, 'transaction', transactionDescriptor);
          else if (!Reflect.deleteProperty(peerDb, 'transaction'))
            throw new Error('Could not restore peer transaction boundary');
        },
        () => {
          peerDb.close();
        },
      ],
      primaryFailure,
    );
  }
}

export function prepareOwnerRecoveryPrefix(stage: ConfiguredStage) {
  const { f, setup, workspaceId } = stage;
  const { input } = setup;

  seedFrontierHostFixture(f, input);

  const ledger = mutableCoordinationLedger(input.receipt.successor_ledger),
    originalJournal = input.receipt.successor_journal;

  const expired = new Date(Date.now() - 1000).toISOString();

  const activeTicket = requiredValue(
      ledger.tickets.find((item) => item.status === 'active'),
      'active ticket',
    ),
    activeClaim = requiredValue(
      ledger.claims.find((item) => item.status === 'active'),
      'active claim',
    );

  activeTicket.expires_at = expired;
  activeClaim.lease_expires_at = expired;
  const journal = failedFrontierJournalFixture(originalJournal);
  f.db
    .query("UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='ledger'")
    .run(canonicalJson(ledger), canonicalJsonDigest(ledger), workspaceId);
  f.db
    .query(
      'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .run(canonicalJson(journal), canonicalJsonDigest(journal), workspaceId, f.identity.work_id);

  const before = presentSnapshot(f.store.readHostStateSnapshot(f.identity)),
    beforeJournal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'pre-recovery journal');

  requiredValue(before.work, 'pre-recovery work');
  requiredValue(before.work.lease, 'pre-recovery lease');
  requiredValue(before.workVersion, 'pre-recovery work version');
  requiredValue(before.ledgerVersion, 'pre-recovery ledger version');

  const receiptBytes = continuationReceiptPayload(f.db, workspaceId, 'original continuation receipt');

  const request = {
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: input.receipt.request.nativeSessionHandle,
    expectedWork: requiredValue(before.workVersion, 'pre-recovery work version'),
    expectedLedger: requiredValue(before.ledgerVersion, 'pre-recovery ledger version'),
    expectedJournal: beforeJournal.version,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    verifyCurrent: () => {},
  } satisfies Parameters<typeof f.store.recoverFailedPrewriterOwner>[0];

  const versionKeys: readonly ('expectedWork' | 'expectedLedger' | 'expectedJournal')[] = [
    'expectedWork',
    'expectedLedger',
    'expectedJournal',
  ];

  const beforeRows = readFixtureHostRows(f.db);

  return {
    ...stage,
    activeClaim,
    activeTicket,
    before,
    beforeJournal,
    beforeRows,
    journal,
    ledger,
    originalJournal,
    receiptBytes,
    request,
    versionKeys,
  };
}

type OwnerRecoveryPrefix = ReturnType<typeof prepareOwnerRecoveryPrefix>;

export function runOwnerRecoveryDenials(stage: OwnerRecoveryPrefix) {
  const { before, beforeRows, f, request, versionKeys } = stage;

  for (const key of versionKeys) {
    expect(() =>
      f.store.recoverFailedPrewriterOwner({
        ...request,
        [key]: { ...request[key], revision: request[key].revision + 1 },
      }),
    ).toThrow(
      key === 'expectedJournal' ? 'failed prewriter recovery Journal CAS changed' : 'state compare-and-swap conflict',
    );
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
  }

  expect(() =>
    f.store.recoverFailedPrewriterOwner({
      ...request,
      verifyCurrent: () => {
        throw Error('fixture current proof changed');
      },
    }),
  ).toThrow('fixture current proof changed');

  const invalidVerifiers: readonly { verifyCurrent: unknown; message: string }[] = [
    { verifyCurrent: () => Promise.resolve(), message: 'must finish synchronously' },
    { verifyCurrent: async () => {}, message: 'failed prewriter owner recovery requires a valid nonnested request' },
  ];

  for (const invalid of invalidVerifiers) {
    expect(() => {
      invokeUnknownFunction(f.store.recoverFailedPrewriterOwner.bind(f.store), undefined, [
        { ...request, verifyCurrent: invalid.verifyCurrent },
      ]);
    }).toThrow(invalid.message);
    expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
  }

  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
}

export function runOwnerRecoveryTrigger(stage: OwnerRecoveryPrefix) {
  const { before, beforeRows, f, request } = stage;

  f.db.exec(
    "CREATE TRIGGER reject_failed_owner_journal BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'controlled failed owner Journal write'); END",
  );
  let primaryFailure: { error: unknown } | undefined;

  try {
    expect(() => f.store.recoverFailedPrewriterOwner(request)).toThrow('controlled failed owner Journal write');
    expect(readFixtureHostRows(f.db)).toEqual(beforeRows);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          f.db.exec('DROP TRIGGER reject_failed_owner_journal');
        },
      ],
      primaryFailure,
    );
  }
}

export function runOwnerRecoveryArc(stage: OwnerRecoveryPrefix) {
  const { activeClaim, activeTicket, before, beforeJournal, f, journal, ledger, receiptBytes, request, workspaceId } =
    stage;

  const recovery = f.store.recoverFailedPrewriterOwner(request);
  const result = presentSnapshot(recovery);
  expect(recovery.journalVersion).toEqual({
    revision: beforeJournal.version.revision + 1,
    digest: beforeJournal.version.digest,
  });
  expect(result.workVersion).toEqual({
    revision: before.workVersion.revision + 1,
    digest: canonicalJsonDigest(result.work),
  });
  expect(result.ledgerVersion).toEqual({
    revision: before.ledgerVersion.revision + 1,
    digest: canonicalJsonDigest(result.ledger),
  });
  expect(result.maintenanceGeneration).toBe(before.maintenanceGeneration);
  requiredValue(result.work, 'recovered owner work');
  requiredValue(result.ledger, 'recovered owner ledger');
  requiredValue(result.work.lease, 'recovered owner lease');
  const recoveredOwnerWork = requiredValue(result.work, 'recovered owner work');
  requiredValue(recoveredOwnerWork.lease, 'recovered owner lease');
  const recoveredOwnerLease = requiredValue(recoveredOwnerWork.lease, 'recovered owner lease');
  expect(recoveredOwnerWork.binding).toEqual(requiredValue(before.work, 'before owner work').binding);
  expect(recoveredOwnerWork.execution).toEqual(requiredValue(before.work, 'before owner work').execution);
  expect(recoveredOwnerLease.ticket_id).not.toBe(requiredValue(before.work, 'before owner work').lease?.ticket_id);

  const ticket = requiredValue(
    result.ledger.tickets.find((item) => item.ticket_id === recoveredOwnerLease.ticket_id),
    'recovered owner ticket',
  );

  const originalActiveTicket = requiredValue(
    ledger.tickets.find((item) => item.status === 'active'),
    'original active ticket',
  );

  expect(ticket.exclusive_resources).toEqual(originalActiveTicket.exclusive_resources);
  expect(ticket.active_resources).toEqual(originalActiveTicket.active_resources);
  expect(ticket.blocked_resources).toEqual([]);

  const recoveredClaim = requiredValue(
    result.ledger.claims.find((claim) => claim.ticket_id === ticket.ticket_id && claim.status === 'active'),
    'recovered owner claim',
  );

  expect(recoveredClaim.resources).toEqual(activeClaim.resources);
  expect(ticket.claim_ids).toEqual([recoveredClaim.claim_id]);
  expect(recoveredClaim.lease_expires_at).toBe(requiredValue(ticket.expires_at, 'recovered ticket expiry'));
  expect(result.ledger.tickets.find((value) => value.ticket_id === activeTicket.ticket_id)?.status).toBe('read_only');
  expect(result.ledger.claims.find((value) => value.claim_id === activeClaim.claim_id)?.status).toBe('recovered');
  expect(Date.parse(requiredValue(ticket.expires_at, 'recovered ticket expiry'))).toBeGreaterThan(Date.now());
  expect(requiredValue(f.store.readWorkSessionJournal(f.identity), 'recovered journal').state).toEqual(journal);
  expect(continuationReceiptPayload(f.db, workspaceId, 'original continuation receipt')).toBe(receiptBytes);
  expect(
    requiredValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'delivered continuation').item_statuses,
  ).toEqual(['reported', 'reported']);
  expectHistorySnapshotAfterOwner(f.store, result.work);

  const current = f.store.readHostStateSnapshot(f.identity),
    currentJournal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'current journal');

  expect(() =>
    f.store.recoverFailedPrewriterOwner({
      ...request,
      expectedWork: requiredValue(current.workVersion, 'current work version'),
      expectedLedger: requiredValue(current.ledgerVersion, 'current ledger version'),
      expectedJournal: currentJournal.version,
    }),
  ).toThrow('exact expired full-resource ticket and claim differ');
  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(current);
}
