import { expect } from 'bun:test';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { openHostStateDatabase } from '../../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { retireInterruptedSourceOwnerForSession } from '../../src/runtime-kernel.ts';
import { runWorkStateRepair } from '../../bin/repair-work-state.ts';
import type { Database } from 'bun:sqlite';
import {
  hasReservation,
  legacyJournalState,
  requireValue,
  withoutCorrectionFields,
} from './interrupted-source-retirement-records.ts';
import {
  traceFixturePhases,
  traceFixtureValue,
  traceFixtureOperation,
} from './interrupted-source-retirement-admission.ts';
import { type Issued, type Resources } from './interrupted-source-retirement-cases.ts';

type HostWorkRow = { readonly id: string; readonly payload: string };

type SessionJournalRow = { readonly payload: string };

export function workRows(f: Issued, db: Database) {
  const hostRow = requireValue(
    db
      .query<HostWorkRow, [string, string]>(
        "SELECT id,payload FROM agent_host_state WHERE workspace_id=? AND kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
      )
      .get(f.workspace, 'stopped'),
    'Host work row',
  );

  const saveWork = (value: ReturnType<typeof legacyWorkState>) =>
    db
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=?")
      .run(canonicalJson(value), canonicalJsonDigest(value), f.workspace, hostRow.id);

  const saveJournal = <T>(value: T) =>
    db
      .query(
        'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .run(canonicalJson(value), canonicalJsonDigest(value), f.workspace, 'stopped', 1);

  return { hostRow, saveWork, saveJournal };
}

export function legacyWorkState(f: Issued, label: string) {
  const currentWork = requireValue(f.store.readHostStateSnapshot(f.identity).work, label),
    legacyWork = {
      ...currentWork,
      execution: {
        ...currentWork.execution,
        assignment_attempts: currentWork.execution.assignment_attempts.map(withoutCorrectionFields),
      },
    };

  return legacyWork;
}

export async function verifyRepair(f: Issued, resources: Resources) {
  const repair = (mode: 'inspect' | 'plan' | 'apply' | 'resume' | 'restore', actor?: string) =>
    traceFixtureValue(traceFixturePhases, `repair-${mode}`, () =>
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
        'interrupted-source-defaults',
        ...(actor ? ['--actor', actor] : []),
      ]),
    );

  resources.database = traceFixtureValue(traceFixturePhases, 'repair-host-database-open', () =>
    openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace),
  );
  traceFixtureValue(traceFixturePhases, 'repair-readonly-admission', () =>
    f.admission('readonly-independent', 'AGENTS.md', 'synthetic-readonly-owner'),
  );

  const pending = await traceFixtureOperation(traceFixturePhases, 'repair-unknown-readonly-fixture', () =>
    f.laterWriter('unknown-readonly-a', 'unknown-readonly-a.txt', { readonly: true }),
  );

  const pendingJournal = requireValue(pending.journal, 'readonly pending journal'),
    pendingItem = requireValue(pendingJournal.state.items[0], 'readonly pending action');

  expect(pendingItem.issue_id).toBeTruthy();
  expect(pendingItem.observation).toBeNull();
  expect(pendingItem.host_reservation).toBeUndefined();
  const db = requireValue(resources.database, 'Host database');

  const originalWork = legacyWorkState(f, 'owner Work state'),
    originalJournal = legacyJournalState(f.readJournal('stopped', 1).state),
    currentJournal = f.readJournal('stopped', 1).state;

  const unrelatedRows = () =>
    db
      .query<{ work_id: string; attempt: number; payload: string }, [string, string]>(
        'SELECT * FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id LIKE ? ORDER BY work_id',
      )
      .all(f.workspace, 'unknown-readonly-%');

  const unrelatedBefore = unrelatedRows();

  const { hostRow, saveWork, saveJournal } = workRows(f, db);
  expect(originalWork.execution.assignment_attempts).toHaveLength(1);
  const originalAttempt = requireValue(originalWork.execution.assignment_attempts[0], 'original assignment attempt');
  expect(originalAttempt.status).toBe('started');
  saveWork(originalWork);

  const issued = requireValue(currentJournal.items.find(hasReservation), 'issued journal item'),
    issuedAuthorization = requireValue(issued.host_reservation.authorization, 'issued authorization'),
    issuedApproval = requireValue(issuedAuthorization.approval, 'issued approval');

  expect(issued.issue_id).toBeTruthy();
  expect(issued.observation).toBeNull();
  expect(issuedApproval.status).toBe('commit_unknown');
  saveJournal(originalJournal);
  expect(() => f.store.readHostStateSnapshot(f.identity)).toThrow();

  const inspection = repair('inspect');
  expect(inspection).toMatchObject({
    status: 'repairable_current_v1',
    changed_work: [expect.anything()],
    changed_journals: 1,
  });
  const contaminatedJournal = { ...currentJournal, items: [...currentJournal.items] };
  const unrelatedItem = requireValue(f.readJournal('unknown-readonly-a', 1).state.items[0], 'unrelated journal item');
  contaminatedJournal.items.push(unrelatedItem);
  saveJournal(contaminatedJournal);
  expect(() => repair('inspect')).toThrow(/interrupted repair has another issued unknown journal item/);
  saveJournal(originalJournal);
  const plan = repair('plan', 'synthetic-repair-owner');
  expect(plan).toMatchObject({
    status: 'planned',
    work_changes: [
      {
        after: {
          execution: {
            assignment_attempts: [{ correction_generation: 0, correction_authorization: null }],
          },
        },
      },
    ],
  });

  const workPayload = () =>
    requireValue(
      db
        .query<{ payload: string }, [string, string]>(
          "SELECT payload FROM agent_host_state WHERE workspace_id=? AND kind='work' AND id=?",
        )
        .get(f.workspace, hostRow.id),
      'Host work preimage',
    ).payload;

  const journalPayload = () =>
    requireValue(
      db
        .query<SessionJournalRow, [string, string, number]>(
          'SELECT payload FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        )
        .get(f.workspace, 'stopped', 1),
      'session journal preimage',
    ).payload;

  const preApplyWork = workPayload(),
    preApplyJournal = journalPayload();

  db.query(
    'UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE workspace_id=? AND work_id=? AND attempt=?',
  ).run(f.workspace, 'unknown-readonly-a', 1);
  expect(() => repair('apply')).toThrow(/repair dependency CAS conflict/);
  db.query(
    'UPDATE agent_host_mastra_session_ledger SET revision=revision-1 WHERE workspace_id=? AND work_id=? AND attempt=?',
  ).run(f.workspace, 'unknown-readonly-a', 1);
  db.exec(
    "CREATE TRIGGER correction_repair_fault BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'synthetic correction repair fault'); END",
  );
  expect(() => repair('apply')).toThrow(/synthetic correction repair fault/);
  db.exec('DROP TRIGGER correction_repair_fault');

  expect(workPayload()).toBe(preApplyWork);
  expect(journalPayload()).toBe(preApplyJournal);
  const applied = repair('apply');
  expect(applied).toMatchObject({ status: 'applied' });
  expect(repair('resume')).toEqual(applied);
  expect(unrelatedRows()).toEqual(unrelatedBefore);

  const repairedJournal = f.readJournal('stopped', 1),
    repairedItem = requireValue(repairedJournal.state.items.find(hasReservation), 'repaired item'),
    repairedReservation = requireValue(repairedItem.host_reservation, 'repaired reservation'),
    repairedAuthorization = requireValue(repairedReservation.authorization, 'repaired authorization'),
    repairedApproval = requireValue(repairedAuthorization.approval, 'repaired approval'),
    repairedAttempt = repairedReservation.receipt.attempt;

  expect(repairedJournal.state.items.map((item) => item.observation)).toEqual(
    originalJournal.items.map((item) => item.observation),
  );
  expect(repairedItem.issue_id).toBe(issued.issue_id);
  expect(repairedItem.observation).toBeNull();
  expect(repairedAttempt.status).toBe('started');
  expect(repairedAttempt.attempt_id).toBe(issued.host_reservation.receipt.attempt.attempt_id);
  expect(repairedAuthorization.receipt.attempt).toEqual(repairedAttempt);
  expect(repairedApproval).toEqual(issuedApproval);
  expect(repairedApproval.status).toBe('commit_unknown');
  const repairedHost = f.store.readHostStateSnapshot(f.identity);

  const repairedHostWork = requireValue(repairedHost.work, 'repaired Host work'),
    repairedHostLedger = requireValue(repairedHost.ledger, 'repaired Host ledger'),
    repairedAttemptState = requireValue(repairedHostWork.execution.assignment_attempts[0], 'repaired attempt'),
    repairedClaim = requireValue(
      repairedHostLedger.claims.find((claim) => claim.work_id === 'readonly-independent'),
      'readonly claim',
    );

  expect(repairedHostWork.lease).toEqual(originalWork.lease);
  expect(repairedAttemptState.status).toBe('started');
  expect(repairedClaim.status).toBe('active');
  expect(repairedAttemptState.attempt_id).toBe(originalAttempt.attempt_id);
  expect(repairedHostWork.lifecycle.assurance.correction_count).toBe(0);
  expect(repair('restore')).toMatchObject({ status: 'restored' });
  expect(repair('restore')).toMatchObject({ status: 'restored' });
  const afterRestore = f.store.readHostStateSnapshot(f.identity);

  const restoredWork = requireValue(afterRestore.work, 'restored work'),
    restoredLedger = requireValue(afterRestore.ledger, 'restored ledger'),
    restoredAttempt = requireValue(restoredWork.execution.assignment_attempts[0], 'restored attempt');

  expect(restoredAttempt).toEqual({
    ...requireValue(originalWork.execution.assignment_attempts[0], 'original issued predecessor attempt'),
    correction_generation: 0,
    correction_authorization: null,
  });
  expect(
    requireValue(
      restoredLedger.claims.find((claim) => claim.work_id === 'readonly-independent'),
      'readonly claim',
    ).status,
  ).toBe('active');

  const afterRestoreJournal = f.readJournal('stopped', 1),
    afterRestoreItem = requireValue(afterRestoreJournal.state.items.find(hasReservation), 'restored item'),
    afterRestoreReservation = requireValue(afterRestoreItem.host_reservation, 'restored reservation'),
    afterRestoreAuthorization = requireValue(afterRestoreReservation.authorization, 'restored authorization');

  const retirement = await traceFixtureOperation(traceFixturePhases, 'repair-public-retirement', () =>
    retireInterruptedSourceOwnerForSession(requireValue(f.executionCapability, 'execution capability'), {
      identity: f.identity,
      attempt: 1,
      actionId: afterRestoreItem.request.action_id,
      issueId: requireValue(afterRestoreItem.issue_id, 'restored issue ID'),
      expectedWork: requireValue(afterRestore.workVersion, 'restored work version'),
      expectedLedger: requireValue(afterRestore.ledgerVersion, 'restored ledger version'),
      expectedJournal: afterRestoreJournal.version,
      expectedMaintenanceGeneration: afterRestore.maintenanceGeneration,
      authorization: afterRestoreAuthorization,
      operatorHandle: f.input.nativeSessionHandle,
      decisionPointer: 'synthetic:approved-interrupted-source-retirement-after-repair',
      evidence: {
        schema: 'InterruptedSourceRetirementEvidence/v1',
        source_thread_id: 'synthetic-interrupted-child',
        source_thread_status: 'interrupted',
        read_thread_ref: 'synthetic:read-thread:interrupted',
        list_agents_ref: 'synthetic:list-agents:no-source-writers',
        active_source_writer_ids: [],
      },
    }),
  );

  expect(retirement.attempt_receipt.attempt.status).toBe('uncertain');
  expect(retirement.attempt_receipt.attempt.result).toBeNull();

  const retiredWork = requireValue(retirement.snapshot.work, 'retired work'),
    retiredLedger = requireValue(retirement.snapshot.ledger, 'retired ledger');

  expect(retiredWork.lease).toBeNull();
  expect(retiredWork.lifecycle.assurance.correction_count).toBe(0);

  const retiredJournal = f.readJournal('stopped', 1),
    retiredItem = requireValue(retiredJournal.state.items.find(hasReservation), 'retired item'),
    retiredReservation = requireValue(retiredItem.host_reservation, 'retired reservation'),
    retiredAuthorization = requireValue(retiredReservation.authorization, 'retired authorization'),
    retiredApproval = requireValue(retiredAuthorization.approval, 'retired approval');

  expect(retiredItem.issue_id).toBe(issued.issue_id);
  expect(retiredItem.observation).toBeNull();
  expect(retiredApproval.status).toBe('commit_unknown');
  expect(
    requireValue(
      retiredLedger.claims.find((claim) => claim.work_id === 'readonly-independent'),
      'readonly claim',
    ).status,
  ).toBe('active');
  expect(() => repair('restore')).toThrow();
}
