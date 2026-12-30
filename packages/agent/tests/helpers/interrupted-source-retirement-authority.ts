import { expect } from 'bun:test';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { openHostStateDatabase } from '../../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { type WorkflowSessionReservation } from '../../src/runtime-kernel.ts';
import type { AssignmentAttempt } from '../../src/host-state.ts';
import { runWorkStateRepair } from '../../bin/repair-work-state.ts';
import {
  hasReservation,
  legacyJournalState,
  requireValue,
  type GovernanceApprovalRow,
} from './interrupted-source-retirement-records.ts';
import { type Issued, type Resources } from './interrupted-source-retirement-cases.ts';
import { workRows, legacyWorkState } from './interrupted-source-retirement-repair.ts';

export function verifyAuthority(f: Issued, resources: Resources) {
  const repair = () =>
    runWorkStateRepair([
      '--kind',
      'work-state',
      '--authority',
      'correction-generation',
      '--mode',
      'inspect',
      '--project-root',
      f.root,
    ]);

  resources.database = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);

  const db = requireValue(resources.database, 'Host database'),
    legacyWork = legacyWorkState(f, 'legacy Work state'),
    currentJournal = f.readJournal('stopped', 1).state,
    legacyJournal = legacyJournalState(currentJournal);

  const { saveWork, saveJournal } = workRows(f, db);
  const issued = requireValue(currentJournal.items.find(hasReservation), 'issued journal item');

  const issuedAuthorization = requireValue(issued.host_reservation.authorization, 'issued authorization'),
    issuedApproval = requireValue(issuedAuthorization.approval, 'issued approval');

  const rejectJournalChange = <T>(
    changed: T,
    expected: RegExp | string = /repair|binding|governance|authorization|issue|attempt/i,
  ) => {
    saveWork(legacyWork);
    saveJournal(changed);
    expect(() => repair()).toThrow(expected);
    saveJournal(legacyJournal);
  };

  const partialAuthorityAttempts = (attempt: AssignmentAttempt) => {
    const { correction_generation: _generation, ...missingGeneration } = attempt;
    const { correction_authorization: _authorization, ...missingAuthorization } = attempt;

    return [missingGeneration, missingAuthorization];
  };

  const changeIssued = <T>(update: (reservation: WorkflowSessionReservation) => T, expected?: string) =>
    rejectJournalChange(
      {
        ...currentJournal,
        items: currentJournal.items.map((item) =>
          hasReservation(item) ? { ...item, host_reservation: update(item.host_reservation) } : item,
        ),
      },
      expected,
    );

  const ambiguous = 'partial assignment authority is ambiguous';

  for (const attempt of partialAuthorityAttempts(issued.host_reservation.receipt.attempt)) {
    changeIssued((reservation) => ({ ...reservation, receipt: { ...reservation.receipt, attempt } }), ambiguous);
  }

  for (const attempt of partialAuthorityAttempts(issuedAuthorization.receipt.attempt)) {
    changeIssued(
      (reservation) => ({
        ...reservation,
        authorization: { ...issuedAuthorization, receipt: { ...issuedAuthorization.receipt, attempt } },
      }),
      ambiguous,
    );
  }

  changeIssued((reservation) => {
    const authorization = requireValue(reservation.authorization, 'mutated authorization');

    return {
      ...reservation,
      authorization: {
        ...authorization,
        receipt: {
          ...authorization.receipt,
          attempt: { ...authorization.receipt.attempt, request_digest: 'f'.repeat(64) },
        },
      },
    };
  });
  rejectJournalChange({
    ...currentJournal,
    items: currentJournal.items.map((item) =>
      hasReservation(item) ? { ...item, request: { ...item.request, action_id: 'a'.repeat(64) } } : item,
    ),
  });

  const changeInvocation = (
    update: (invocation: WorkflowSessionReservation['invocation']) => WorkflowSessionReservation['invocation'],
  ) => changeIssued((reservation) => ({ ...reservation, invocation: update(reservation.invocation) }));

  changeInvocation((i) => ({ ...i, assignmentIndex: i.assignmentIndex + 1 }));
  changeInvocation((i) => ({ ...i, teamId: 'foreign-team' }));
  changeInvocation((i) => ({ ...i, profile: { ...i.profile, mutation_scope: 'none' } }));
  changeInvocation((i) => ({ ...i, profile: { ...i.profile, egress_policy: 'network' } }));
  changeInvocation((i) => ({
    ...i,
    workContext: { ...i.workContext, binding: { ...i.workContext.binding, repository_id: 'foreign-repository' } },
  }));
  changeIssued((reservation) => ({
    ...reservation,
    request: { ...reservation.request, teamId: 'foreign-team' },
  }));
  rejectJournalChange(
    {
      ...currentJournal,
      source_scope: {
        ...requireValue(currentJournal.source_scope, 'source scope'),
        digest: 'f'.repeat(64),
      },
    },
    'source scope digest does not match its entries',
  );
  changeIssued((reservation) => {
    const authorization = requireValue(reservation.authorization, 'mutated authorization'),
      approval = requireValue(authorization.approval, 'mutated approval');

    return {
      ...reservation,
      authorization: {
        ...authorization,
        approval: { ...approval, binding: { ...approval.binding, operation_hash: 'e'.repeat(64) } },
      },
    };
  });

  const approvalRow = requireValue(
    db
      .query<GovernanceApprovalRow, [string]>(
        "SELECT store_id,record_key,revision,payload,digest FROM agent_host_governance WHERE workspace_id=? AND kind='approval'",
      )
      .all(f.workspace)
      .find((row) => {
        return (
          row.store_id === issuedApproval.store_id && row.record_key === canonicalJsonDigest(issuedApproval.binding)
        );
      }),
    'approval row',
  );

  db.query(
    "DELETE FROM agent_host_governance WHERE workspace_id=? AND store_id=? AND kind='approval' AND record_key=?",
  ).run(f.workspace, approvalRow.store_id, approvalRow.record_key);
  expect(() => repair()).toThrow(/governance|approval|repair/i);
  db.query('INSERT INTO agent_host_governance VALUES(?,?,?,?,?,?,?)').run(
    f.workspace,
    approvalRow.store_id,
    'approval',
    approvalRow.record_key,
    approvalRow.revision,
    approvalRow.payload,
    approvalRow.digest,
  );

  const [firstLegacyAttempt, ...remainingLegacyAttempts] = legacyWork.execution.assignment_attempts;

  const partialWork = {
    ...legacyWork,
    execution: {
      ...legacyWork.execution,
      assignment_attempts: [
        { ...requireValue(firstLegacyAttempt, 'partial assignment attempt'), correction_generation: 0 },
        ...remainingLegacyAttempts,
      ],
    },
  };

  saveWork(partialWork);
  expect(() => repair()).toThrow(/partial assignment authority|ambiguous/i);

  const correctiveHistory = {
    ...legacyWork,
    lifecycle: {
      ...legacyWork.lifecycle,
      assurance: { ...legacyWork.lifecycle.assurance, correction_count: 1 },
    },
  };

  saveWork(correctiveHistory);
  expect(() => repair()).toThrow(/corrective history|correction_count|base generation/i);
}
