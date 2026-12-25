import { expect } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type CoordinationLedger, type WorkflowAttemptReceipt } from '../../src/host-state.ts';
import { runWorkStateRepair } from '../../bin/repair-work-state.ts';
import type { SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';
import {
  parseMastraSessionLedgerJson,
  parseJsonRecord,
  requireHostWork,
  requireWorkLease,
  requireWorkRunId,
  requireArrayItem,
  type LegacyCorrectionWorkState,
  type LegacyCorrectionReservation,
  type LegacyCorrectionJournalItem,
  type LegacyCorrectionJournal,
  persistedReservationFixture,
  parseWorkStateJson,
  parseCoordinationLedgerJson,
  requireUnknownRecord,
  requireUnknownRecordArray,
  requireCorrectionPlan,
  fixture,
  assertCompleteHostSnapshot,
  assertPersistedAdmission,
} from './automatic-work-absorption-support.ts';

export function explicitCorrectionGenerationRepair(receiptStatus: 'started' | 'completed') {
  const f = fixture(false, true);
  let complete = false;

  const repair = (mode: 'inspect' | 'plan' | 'apply' | 'resume' | 'restore', actor?: string) =>
    runWorkStateRepair([
      '--kind',
      'work-state',
      '--authority',
      'correction-generation',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--repair-id',
      'base-authority',
      ...(actor ? ['--actor', actor] : []),
    ]);

  try {
    const admissionInput = f.prepare('repair-base', 'user:repair'),
      admitted = f.admit(admissionInput);

    assertPersistedAdmission(admitted);

    const work = admitted.host.work,
      lease = requireWorkLease(work);

    const identity = {
      repository_id: work.binding.repository_id,
      project_ids: work.binding.project_ids,
      integrations_digest: work.binding.integrations_digest,
      work_id: 'repair-base',
    };

    const workflow = f.config.workflows[work.binding.workflow_id];

    if (!workflow) throw new Error('repair fixture workflow is not configured');
    const stage = workflow.stages[0];

    if (!stage) throw new Error('repair fixture workflow has no stage');
    const assignment = stage.assignments[0];

    if (!assignment) throw new Error('repair fixture workflow stage has no assignment');

    const repairRequest: SessionBridgeRequest = {
      schema: 'VidaSessionRequest/v1',
      run_id: requireWorkRunId(work),
      workflow_id: work.binding.workflow_id,
      wave_index: 0,
      action_id: '2'.repeat(64),
      assignment_index: 0,
      stage_id: stage.id,
      role: assignment.role,
      config_digest: work.binding.config_digest,
      scope_digest: work.binding.work_source_revision,
      bindings_manifest_ref: '3'.repeat(64),
    };

    expect(() => repair('plan', 'fixture')).toThrow('released ownership');
    expect(() => repair('plan', 'x'.repeat(8_388_609))).toThrow('canonical JSON byte budget exceeded');

    const started = f.store.claimWorkflowAttempt({
      identity,
      expectedWork: admitted.host.workVersion,
      expectedLedger: admitted.host.ledgerVersion,
      stageId: stage.id,
      assignmentIndex: 0,
      requestDigest: canonicalJsonDigest(repairRequest),
      lease,
    });

    const terminalSummary = 'Observed terminal writer result for repair closure',
      repairIssue = randomUUID(),
      repairAction = repairRequest.action_id;

    const terminalObservation: Parameters<MastraSessionLedger['report']>[3] = {
      schema: 'VidaSessionObservation/v1',
      action_id: repairAction,
      issue_id: repairIssue,
      agent_id: 'repair-writer',
      tool_call_ref: 'local:repair-terminal',
      status: 'reported_complete',
      summary: terminalSummary,
      output_digest: canonicalJsonDigest(terminalSummary),
      evidence_refs: ['local://repair/terminal'],
      host_attempt_id: started.attempt.attempt_id,
    };

    const completedReceipt = f.store.completeWorkflowAttempt(started, terminalObservation);

    const row = f.database
      .query<{ id: string; payload: string }, []>("SELECT id,payload FROM agent_host_state WHERE kind='work'")
      .get();

    if (!row) throw new Error('persisted work record is missing');
    const parsedOld = parseWorkStateJson(row.payload);

    const old: LegacyCorrectionWorkState = {
      ...parsedOld,
      lease: null,
      execution: {
        ...parsedOld.execution,
        status: 'suspended',
        assignment_attempts: parsedOld.execution.assignment_attempts.map((attempt) => {
          const { correction_generation: _generation, correction_authorization: _authorization, ...retained } = attempt;

          return retained;
        }),
      },
    };

    const journalRow = f.database
        .query<{ payload: string }, [string]>('SELECT payload FROM agent_host_mastra_session_ledger WHERE work_id=?')
        .get('repair-base'),
      oldJournalRow = journalRow;

    if (!oldJournalRow) throw new Error('persisted session Journal is missing');

    const parsedJournal = parseMastraSessionLedgerJson(oldJournalRow.payload),
      completedHost = f.store.readHostStateSnapshot(identity);

    assertCompleteHostSnapshot(completedHost);

    const reservationReceipt: WorkflowAttemptReceipt =
      receiptStatus === 'started'
        ? {
            ...completedReceipt,
            attempt: {
              ...completedReceipt.attempt,
              status: 'started',
              result: null,
              result_digest: null,
            },
          }
        : completedReceipt;

    const completeReservation = persistedReservationFixture({
      repositoryRoot: f.root,
      config: f.config,
      identity,
      host: completedHost,
      receipt: reservationReceipt,
      selection: admissionInput.selection,
      workItem: admissionInput.workItem,
      request: repairRequest,
      approvalAction: null,
    });

    const {
        correction_generation: _receiptGeneration,
        correction_authorization: _receiptAuthorization,
        ...legacyReceiptAttempt
      } = completeReservation.receipt.attempt,
      legacyReservation: LegacyCorrectionReservation = {
        ...completeReservation,
        receipt: { ...completeReservation.receipt, attempt: legacyReceiptAttempt },
      };

    const firstJournalItem: LegacyCorrectionJournalItem = {
      request: repairRequest,
      issue_id: repairIssue,
      observation: terminalObservation,
      host_reservation: legacyReservation,
    };

    let oldJournal: LegacyCorrectionJournal = { ...parsedJournal, items: [firstJournalItem] };

    if (receiptStatus === 'started') {
      const { host_reservation: _reservation, ...readonlyItem } = firstJournalItem;
      const observation = readonlyItem.observation;

      if (!observation) throw new Error('fixture Journal item has no observation');
      const { host_attempt_id: _attemptId, ...readonlyObservation } = observation;

      const readonlyItems: LegacyCorrectionJournalItem[] = Array.from({ length: 200 }, (_, index) => ({
        ...readonlyItem,
        request: { ...readonlyItem.request, action_id: canonicalJsonDigest('readonly-' + index) },
        issue_id: randomUUID(),
        observation: {
          ...readonlyObservation,
          action_id: canonicalJsonDigest('readonly-' + index),
          issue_id: randomUUID(),
          tool_call_ref: 'local:readonly-' + index,
        },
      }));

      oldJournal = { ...oldJournal, items: [...oldJournal.items, ...readonlyItems] };
    }

    const saveJournal = (state: unknown) => {
      const persistedState = parseJsonRecord(JSON.stringify(state));
      f.database
        .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=?')
        .run(canonicalJson(persistedState), canonicalJsonDigest(persistedState), 'repair-base');
    };

    saveJournal(oldJournal);
    const persistedLegacyWork = parseJsonRecord(JSON.stringify(old));
    f.database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work' AND id=?")
      .run(canonicalJson(persistedLegacyWork), canonicalJsonDigest(persistedLegacyWork), row.id);

    const ledgerRow = f.database
      .query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='ledger'")
      .get();

    if (!ledgerRow) throw new Error('persisted coordination ledger is missing');
    const parsedLedger = parseCoordinationLedgerJson(ledgerRow.payload);

    const settledLedger: CoordinationLedger = {
      ...parsedLedger,
      claims: parsedLedger.claims.map((claim) => ({ ...claim, status: 'released' })),
      tickets: parsedLedger.tickets.map((ticket) => ({
        ...ticket,
        status: 'released',
        active_resources: [],
        blocked_resources: [],
        expires_at: null,
      })),
    };

    f.database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
      .run(canonicalJson(settledLedger), canonicalJsonDigest(settledLedger));
    expect(() => f.store.readHostStateSnapshot(identity)).toThrow();
    const firstSavedItem = oldJournal.items[0];

    if (!firstSavedItem) throw new Error('fixture Journal item is missing');
    saveJournal({ ...oldJournal, items: [{ ...firstSavedItem, observation: null }] });
    expect(() => repair('plan', 'fixture')).toThrow('terminal issued observations');
    saveJournal(oldJournal);
    const receiptItem = oldJournal.items[0];

    if (!receiptItem?.host_reservation) throw new Error('fixture Journal reservation is missing');

    const mismatchedReceipt = parseJsonRecord(
      JSON.stringify({
        ...oldJournal,
        items: [
          {
            ...receiptItem,
            host_reservation: {
              ...receiptItem.host_reservation,
              receipt: {
                ...receiptItem.host_reservation.receipt,
                attempt: { ...receiptItem.host_reservation.receipt.attempt, request_digest: 'f'.repeat(64) },
              },
            },
          },
          ...oldJournal.items.slice(1),
        ],
      }),
    );

    saveJournal(mismatchedReceipt);
    expect(() => repair('inspect')).toThrow(
      'repair reservation is not an exact terminal or retained unknown Host attempt',
    );

    if (!receiptItem.observation) throw new Error('fixture Journal observation is missing');

    const mismatchedObservation: LegacyCorrectionJournal = {
      ...oldJournal,
      items: [
        { ...receiptItem, observation: { ...receiptItem.observation, summary: 'A different reported outcome' } },
        ...oldJournal.items.slice(1),
      ],
    };

    saveJournal(mismatchedObservation);
    expect(() => repair('inspect')).toThrow(
      'repair reservation is not an exact terminal or retained unknown Host attempt',
    );
    saveJournal(oldJournal);
    expect(requireUnknownRecord(repair('inspect'), 'repair inspection').status).toBe('repairable_current_v1');

    const plannedUnknown = repair('plan', 'fixture'),
      planned = requireCorrectionPlan(plannedUnknown);

    if (receiptStatus === 'started')
      expect(() => canonicalJson(plannedUnknown)).toThrow('canonical JSON node budget exceeded');

    const planRow = f.database
      .query<{ payload: string; digest: string }, []>('SELECT payload,digest FROM agent_host_work_state_repair')
      .get();

    if (!planRow) throw new Error('correction-generation repair plan row is missing');
    f.database.query('UPDATE agent_host_work_state_repair SET payload=?').run(planRow.payload + ' ');
    expect(() => repair('resume')).toThrow('repair operation checksum differs');
    f.database.query('UPDATE agent_host_work_state_repair SET payload=?').run(planRow.payload);

    if (receiptStatus === 'started') {
      const changedPlan = parseJsonRecord(planRow.payload);
      const journalChanges = requireUnknownRecordArray(changedPlan.journal_changes, 'frozen repair Journal changes');
      const firstJournalChange = requireArrayItem(journalChanges, 0, 'frozen repair Journal change');
      const journalRow = requireUnknownRecord(firstJournalChange.row, 'frozen repair Journal row');
      const revision = journalRow.revision;

      if (!isNumberValue(revision) || !Number.isSafeInteger(revision) || revision <= 0)
        throw new Error('frozen repair Journal revision is invalid');
      journalRow.revision = revision < Number.MAX_SAFE_INTEGER ? revision + 1 : revision - 1;
      const changedPayload = JSON.stringify(changedPlan);
      const changedDigest = createHash('sha256').update(changedPayload).digest('hex');
      f.database.query('UPDATE agent_host_work_state_repair SET payload=?,digest=?').run(changedPayload, changedDigest);

      const readHostRows = () =>
        f.database
          .query<
            { workspace_id: string; kind: string; id: string; revision: number; payload: string; digest: string },
            []
          >('SELECT workspace_id,kind,id,revision,payload,digest FROM agent_host_state ORDER BY kind,id')
          .all();

      const frozenHostRows = readHostRows();

      const frozenJournals = f.database
        .query<
          { workspace_id: string; work_id: string; attempt: number; revision: number; payload: string; digest: string },
          []
        >(
          'SELECT workspace_id,work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger ORDER BY work_id,attempt',
        )
        .all();

      const assertFrozenStateUnchanged = () => {
        expect(readHostRows()).toEqual(frozenHostRows);
        expect(
          f.database
            .query<
              {
                workspace_id: string;
                work_id: string;
                attempt: number;
                revision: number;
                payload: string;
                digest: string;
              },
              []
            >(
              'SELECT workspace_id,work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger ORDER BY work_id,attempt',
            )
            .all(),
        ).toEqual(frozenJournals);
      };

      expect(() => repair('plan', 'fixture')).toThrow('repair frozen change set is incomplete');
      assertFrozenStateUnchanged();
      expect(() => repair('resume')).toThrow('repair frozen change set is incomplete');
      assertFrozenStateUnchanged();
      f.database
        .query('UPDATE agent_host_work_state_repair SET payload=?,digest=?')
        .run(planRow.payload, planRow.digest);
    }

    if (receiptStatus === 'completed') {
      f.database
        .query('UPDATE agent_host_work_state_repair SET payload=?,digest=?')
        .run(canonicalJson(plannedUnknown), canonicalJsonDigest(plannedUnknown));
      expect(repair('plan', 'fixture')).toEqual(plannedUnknown);
    }

    expect(planned.work_changes).toHaveLength(1);

    const plannedAttempt = requireArrayItem(
      requireArrayItem(planned.work_changes, 0, 'correction repair work change').after.execution.assignment_attempts,
      0,
      'planned correction attempt',
    );

    expect(plannedAttempt.attempt_id).toBe(started.attempt.attempt_id);
    f.database.exec(
      "CREATE TRIGGER repair_fault BEFORE UPDATE ON agent_host_state BEGIN SELECT RAISE(ABORT,'repair apply fault'); END",
    );
    expect(() => repair('apply')).toThrow('repair apply fault');

    const failedApplyRow = f.database
      .query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='work'")
      .get();

    if (!failedApplyRow) throw new Error('work row disappeared after failed correction repair');
    expect(parseJsonRecord(failedApplyRow.payload)).toEqual(persistedLegacyWork);
    f.database.exec('DROP TRIGGER repair_fault');
    const applied = requireUnknownRecord(repair('resume'), 'repair resume result');
    expect(applied.status).toBe('applied');
    expect(repair('resume')).toEqual(applied);

    const current = parseWorkStateJson(
      f.database.query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='work'").get()
        ?.payload ?? '',
    );

    const oldAttempt = requireArrayItem(old.execution.assignment_attempts, 0, 'legacy correction attempt');
    expect(requireArrayItem(current.execution.assignment_attempts, 0, 'repaired correction attempt')).toEqual({
      ...oldAttempt,
      correction_generation: 0,
      correction_authorization: null,
    });

    const repairedJournal = parseMastraSessionLedgerJson(
      f.database
        .query<{ payload: string }, [string]>('SELECT payload FROM agent_host_mastra_session_ledger WHERE work_id=?')
        .get('repair-base')?.payload ?? '',
    );

    const repairedItem = requireArrayItem(repairedJournal.items, 0, 'repaired Journal item');

    if (!repairedItem.host_reservation) throw new Error('repaired Journal item has no Host reservation');
    expect(repairedItem.host_reservation.receipt.attempt.correction_generation).toBe(0);
    expect(repairedItem.issue_id).toBe(repairIssue);
    expect(requireUnknownRecord(repair('restore'), 'repair restore result').status).toBe('restored');
    const restored = f.store.readHostStateSnapshot(identity);
    assertCompleteHostSnapshot(restored);

    const restoredAttempt = requireArrayItem(
      restored.work.execution.assignment_attempts,
      0,
      'restored correction attempt',
    );

    expect(restoredAttempt.attempt_id).toBe(started.attempt.attempt_id);
    expect(restoredAttempt.result).toEqual(oldAttempt.result);
    expect(restoredAttempt.correction_generation).toBe(0);
    expect(restoredAttempt.correction_authorization).toBeNull();
    expect(requireUnknownRecord(repair('restore'), 'repeated repair restore result').status).toBe('restored');
    const stable = f.store.readHostStateSnapshot(identity);
    assertCompleteHostSnapshot(stable);
    f.store.compareAndSwapHostState({
      expectedWork: stable.workVersion,
      expectedLedger: stable.ledgerVersion,
      nextWork: {
        ...stable.work,
        revision: stable.work.revision + 1,
        lifecycle: { ...stable.work.lifecycle, revision: stable.work.lifecycle.revision + 1 },
        execution: { ...stable.work.execution, status: 'failed' },
      },
      nextLedger: { ...stable.ledger, revision: stable.ledger.revision + 1 },
    });
    expect(() => repair('restore')).toThrow('restored repair changed');
    expect(() => repair('resume')).toThrow('restored repair changed');
    expect(requireHostWork(f.store.readHostStateSnapshot(identity)).execution.status).toBe('failed');
    complete = true;
  } finally {
    if (!complete) console.error('Retained correction-repair fixture root after unexpected failure: ' + f.root);
    f.close({ retainRoot: !complete });
  }
}
