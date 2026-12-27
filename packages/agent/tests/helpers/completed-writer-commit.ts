import { expect, setSystemTime, spyOn } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  currentJournal as initialSourceJournal,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  hostDatabase as initialSourceHostDatabase,
  hostStore as initialSourceHostStore,
  continuationState as initialSourceState,
} from './initial-source-work-fixture.ts';
import { admitLocalSessionWork } from '../../src/orchestration/local-work-admission.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import {
  completedSourceReportRecoveryReceiptJson,
  validateCompletedSourceReportRecoveryRecord,
  validateCompletedSourceReportRecoveryVerifiedCurrent,
  type CompletedSourceReportRecoveryRecord,
} from '../../src/orchestration/completed-source-report-recovery.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type HostStateStore, type WorkState } from '../../src/host-state.ts';
import {
  openConfiguredMastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  recordAt,
  requiredLease,
  requiredValue,
  type GovernanceSqlRow,
} from './host-state-test-shared.ts';

import type { CompletedWriter } from './completed-writer-host.ts';

function rejectChangedRuntimePaths(record: CompletedSourceReportRecoveryRecord) {
  const paths = [...record.request.oldRuntimeCodePaths];
  const request = { ...record.request, oldRuntimeCodePaths: paths };
  const verified = record.verified_current;
  const verifiedCurrent = { ...verified, oldRuntime: { ...verified.oldRuntime, codePaths: paths } };

  const isRecordKey = (key: PropertyKey): key is keyof CompletedSourceReportRecoveryRecord =>
    Object.hasOwn(record, key);

  const changing = new Proxy(
    { ...record, request, verified_current: verifiedCurrent },
    {
      get(target, key) {
        if (key === 'verified_current') {
          paths[0] = '../outside';
          target.request_digest = canonicalJsonDigest(request);
        }

        return isRecordKey(key) ? target[key] : undefined;
      },
    },
  );

  expect(() => validateCompletedSourceReportRecoveryRecord(changing)).toThrow('request fields or bounds invalid');
  expect(() => validateCompletedSourceReportRecoveryVerifiedCurrent(null, request)).toThrow(
    'request fields or bounds invalid',
  );
}

function commitAndCheckHistory(writer: CompletedWriter) {
  const { f, issued, sourceBefore, host, db, before, sourceAfter, observation, controlledEndpoint, recovery } = writer;
  const persistedBefore = readFixtureHostRows(db);
  expect(() =>
    host.commitCompletedSourceReportRecovery(
      {
        ...recovery.request,
        expectedWork: {
          ...recovery.request.expectedWork,
          revision: recovery.request.expectedWork.revision + 1,
        },
      },
      recovery.verifyCurrent,
    ),
  ).toThrow('state compare-and-swap conflict');
  expect(readFixtureHostRows(db)).toEqual(persistedBefore);
  expect(() => host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toThrow(
    'completed Source report recovery original Source ticket or claim differs',
  );
  expect(readFixtureHostRows(db)).toEqual(persistedBefore);
  setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
  const receipt = host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent);
  rejectChangedRuntimePaths(receipt.record);
  const after = initialSourceState(f);

  const persistedRows = () => {
    const currentDb = initialSourceHostDatabase(f);

    return {
      ...readFixtureHostRows(currentDb),
      receipts: currentDb
        .query('SELECT * FROM agent_host_completed_source_report_recovery ORDER BY workspace_id,work_id,attempt')
        .all(),
      governance: currentDb
        .query<GovernanceSqlRow, []>(
          'SELECT * FROM agent_host_governance ORDER BY workspace_id,store_id,kind,record_key',
        )
        .all(),
    };
  };

  const retainedRows = persistedRows();
  expect(receipt).toMatchObject({
    status: 'completed_report_recovered',
    source_write_rights: false,
    runtime_acceptance: false,
  });
  expect(receipt.record.prior_work).toEqual(before.work);
  expect(after.work).toEqual(receipt.record.successor_work);
  expect(after.workVersion).toEqual(receipt.work_version);
  expect(after.ledgerVersion).toEqual(receipt.ledger_version);
  expect(after.journalVersion).toEqual(receipt.journal_version);
  expect(after.work.binding.runtime_code_digest).toBe(controlledEndpoint.currentRuntimeCodeDigest);
  expect(after.work.binding.runtime_code_digest).not.toBe(before.work.binding.runtime_code_digest);
  expect(after.work.binding.work_source_revision).toBe(sourceBefore.digest);
  expect(after.journal.source_scope?.digest).toBe(sourceAfter.digest);
  expect(
    after.work.execution.assignment_attempts.find((attempt) => attempt.attempt_id === issued.hostAttemptId),
  ).toMatchObject({
    status: 'completed',
    result: observation,
    result_digest: canonicalJsonDigest(observation),
  });
  expect(
    after.ledger.claims.some(
      (claim) =>
        claim.work_id === f.identity.work_id &&
        claim.status === 'active' &&
        claim.resources.some((resource) => resource.startsWith('file:')),
    ),
  ).toBe(false);

  const journalPayload = requiredValue(
    db
      .query<{ payload: string }, [string, string]>(
        'SELECT payload FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .get(host.workspaceId, f.identity.work_id),
    'recovered Journal payload',
  ).payload;

  const validPayload = completedSourceReportRecoveryReceiptJson(receipt);
  const validDigest = sha256Hex(validPayload);
  const parses = spyOn(JSON, 'parse');

  try {
    expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
    expect(parses.mock.calls.filter(([payload]) => payload === journalPayload)).toHaveLength(1);
    host.readHostStateSnapshot(f.identity);
    parses.mockClear();
    host.readHostStateSnapshot(f.identity);
    expect(parses.mock.calls.filter(([payload]) => payload === validPayload)).toHaveLength(0);
  } finally {
    parses.mockRestore();
  }

  expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 2)).toBeNull();

  const { rowid } = requiredValue(
    db
      .query<{ rowid: number }, [string, string]>(
        'SELECT rowid FROM agent_host_completed_source_report_recovery WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .get(host.workspaceId, f.identity.work_id),
    'Completed report receipt row',
  );

  const updateReceipt = db.query(
    'UPDATE agent_host_completed_source_report_recovery SET payload=?,digest=?,attempt=? WHERE rowid=?',
  );

  const substitute = (payload: string, digest: string, attempt = 1) =>
    updateReceipt.run(payload, digest, attempt, rowid).changes;

  const altered = completedSourceReportRecoveryReceiptJson({ ...receipt, runtime_acceptance: true });

  try {
    expect(substitute(altered, validDigest)).toBe(1);
    expect(() => host.readHostStateSnapshot(f.identity)).toThrow('stored recovery receipt integrity differs');
    expect(substitute(validPayload, sha256Hex(altered))).toBe(1);
    expect(() => host.readHostStateSnapshot(f.identity)).toThrow('stored recovery receipt integrity differs');
    expect(substitute(validPayload, validDigest, 2)).toBe(1);
    expect(() => host.readHostStateSnapshot(f.identity)).toThrow('recovery history row identity differs');
    expect(substitute(altered, sha256Hex(altered))).toBe(1);
    expect(() => host.readHostStateSnapshot(f.identity)).toThrow('outer receipt differs from its immutable record');
  } finally {
    expect(substitute(validPayload, validDigest)).toBe(1);
  }

  expect(persistedRows()).toEqual(retainedRows);

  const initialHistory = db.query<{ payload: string; digest: string }, [string, string]>(
    'SELECT payload,digest FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
  );

  const originalHistory = requiredValue(
    initialHistory.get(host.workspaceId, f.identity.work_id),
    'Completed report initial continuation row',
  );

  let missingHistoryFailure: { error: unknown } | undefined;
  let historyRemoved = false;

  try {
    const removed = db
      .query(
        'DELETE FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1 AND payload=? AND digest=?',
      )
      .run(host.workspaceId, f.identity.work_id, originalHistory.payload, originalHistory.digest);

    historyRemoved = removed.changes === 1;
    expect(removed.changes).toBe(1);
    expect(() => host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toThrow(
      'lifecycle artifact authority binding differs from current work',
    );
    expect(initialHistory.get(host.workspaceId, f.identity.work_id)).toBeNull();
    expect(persistedRows()).toEqual(retainedRows);
    expect(db.inTransaction).toBe(false);
  } catch (error) {
    missingHistoryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (historyRemoved)
            expect(
              db
                .query(
                  'INSERT INTO agent_host_initial_source_continuation (workspace_id,work_id,attempt,payload,digest) VALUES(?,?,1,?,?)',
                )
                .run(host.workspaceId, f.identity.work_id, originalHistory.payload, originalHistory.digest).changes,
            ).toBe(1);
          expect(initialHistory.get(host.workspaceId, f.identity.work_id)).toEqual(originalHistory);
          expect(persistedRows()).toEqual(retainedRows);
          expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
        },
      ],
      missingHistoryFailure,
    );
  }

  expect(host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toEqual(receipt);
  expect(persistedRows()).toEqual(retainedRows);
  expect(() =>
    host.commitCompletedSourceReportRecovery(
      { ...recovery.request, nativeSessionHandle: recovery.request.nativeSessionHandle + '-foreign' },
      recovery.verifyCurrent,
    ),
  ).toThrow('completed Source report recovery exact retry differs');
  expect(persistedRows()).toEqual(retainedRows);

  return { receipt, after, persistedRows, retainedRows, originalHistory };
}

export async function verifyCommittedWriter(writer: CompletedWriter) {
  const { f, issued, observation, recovery } = writer;
  const { receipt, after, persistedRows, retainedRows, originalHistory } = commitAndCheckHistory(writer);
  await f.close();
  f.ledger = openConfiguredMastraSessionLedger(f.root);
  f.database = f.ledger.sessionProducerBinding().database;
  f.store = f.ledger.hostState;
  const reopened = initialSourceHostStore(f);
  const reopenedState = initialSourceState(f);
  expect(reopenedState).toEqual(after);
  expect(reopened.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
  expect(reopened.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toEqual(receipt);
  expect(persistedRows()).toEqual(retainedRows);
  const acceptedJournal = { state: reopenedState.journal, version: reopenedState.journalVersion };
  const expiredLease = requiredLease(after.work);
  setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));

  const expiredRequest = {
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: expiredLease.thread_id,
    generation: expiredLease.generation,
    expectedWork: after.workVersion,
    expectedLedger: after.ledgerVersion,
    expectedJournal: acceptedJournal.version,
    expectedMaintenanceGeneration: after.maintenanceGeneration,
    verifyCurrent: (work: WorkState, journal: MastraSessionLedgerSnapshot['state'], sourceRoot: string | undefined) => {
      expect(work).toEqual(after.work);
      expect(journal).toEqual(acceptedJournal.state);
      expect(sourceRoot).toBe(f.root);

      return {
        runtimeCodeDigest: work.binding.runtime_code_digest,
        authorityPointer: 'fixture:accepted-report-expiry',
      };
    },
  } satisfies Parameters<HostStateStore['recoverExpiredLocalLease']>[0];

  const recoveryDb = initialSourceHostDatabase(f);

  const recoveryHistory = recoveryDb.query<{ payload: string; digest: string }, [string, string]>(
    'SELECT payload,digest FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
  );

  expect(recoveryHistory.get(reopened.workspaceId, f.identity.work_id)).toEqual(originalHistory);
  let missingDuringVerificationFailure: { error: unknown } | undefined;
  let missingDuringVerificationCalls = 0;

  try {
    expect(() =>
      reopened.recoverExpiredLocalLease({
        ...expiredRequest,
        verifyCurrent: (...args) => {
          const result = expiredRequest.verifyCurrent(...args);
          missingDuringVerificationCalls += 1;
          expect(
            recoveryDb
              .query(
                'DELETE FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1 AND payload=? AND digest=?',
              )
              .run(reopened.workspaceId, f.identity.work_id, originalHistory.payload, originalHistory.digest).changes,
          ).toBe(1);

          return result;
        },
      }),
    ).toThrow('completed Source report recovery: current Host, Journal, or initial lineage unavailable');
    expect(missingDuringVerificationCalls).toBe(1);
    expect(recoveryDb.inTransaction).toBe(false);
    expect(recoveryHistory.get(reopened.workspaceId, f.identity.work_id)).toEqual(originalHistory);
    expect(persistedRows()).toEqual(retainedRows);
    expect(initialSourceState(f)).toEqual(reopenedState);
  } catch (error) {
    missingDuringVerificationFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (recoveryHistory.get(reopened.workspaceId, f.identity.work_id) === null)
            expect(
              recoveryDb
                .query(
                  'INSERT INTO agent_host_initial_source_continuation (workspace_id,work_id,attempt,payload,digest) SELECT ?,?,1,?,? WHERE NOT EXISTS (SELECT 1 FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1)',
                )
                .run(
                  reopened.workspaceId,
                  f.identity.work_id,
                  originalHistory.payload,
                  originalHistory.digest,
                  reopened.workspaceId,
                  f.identity.work_id,
                ).changes,
            ).toBe(1);
          expect(recoveryHistory.get(reopened.workspaceId, f.identity.work_id)).toEqual(originalHistory);
        },
      ],
      missingDuringVerificationFailure,
    );
  }

  const recovered = presentSnapshot(reopened.recoverExpiredLocalLease(expiredRequest));
  const renewedLease = requiredLease(recovered.work);
  expect(renewedLease.ticket_id).not.toBe(expiredLease.ticket_id);
  expect(renewedLease.thread_id).toBe(expiredLease.thread_id);
  expect(renewedLease.generation).toBe(after.ledger.open_generation);
  expect(recovered.work.execution).toEqual(after.work.execution);
  expect(recovered.work.artifacts).toEqual(after.work.artifacts);
  expect(recovered.work.binding).toEqual(after.work.binding);
  expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === expiredLease.ticket_id)?.status).toBe(
    'read_only',
  );
  expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === renewedLease.ticket_id)?.status).toBe('active');

  const priorClaim = requiredValue(
    after.ledger.claims.find((claim) => claim.ticket_id === expiredLease.ticket_id && claim.status === 'active'),
    'Accepted-report expired claim',
  );

  expect(recovered.ledger.claims.find((claim) => claim.claim_id === priorClaim.claim_id)).toEqual({
    ...priorClaim,
    status: 'recovered',
  });

  const replacementClaims = recovered.ledger.claims.filter((claim) => claim.ticket_id === renewedLease.ticket_id);

  expect(replacementClaims).toHaveLength(1);
  expect(replacementClaims[0]).toMatchObject({
    status: 'active',
    resources: priorClaim.resources,
    thread_id: renewedLease.thread_id,
    generation: renewedLease.generation,
  });
  expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === renewedLease.ticket_id)).toMatchObject({
    claim_ids: [requiredValue(replacementClaims[0], 'Accepted-report replacement claim').claim_id],
    exclusive_resources: priorClaim.resources,
    active_resources: priorClaim.resources,
  });
  expect(initialSourceJournal(f)).toMatchObject({
    state: acceptedJournal.state,
    version: { revision: acceptedJournal.version.revision + 1, digest: acceptedJournal.version.digest },
  });
  expect(reopened.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
  const recoveredRows = readFixtureHostRows(initialSourceHostDatabase(f));
  expect(() => reopened.recoverExpiredLocalLease(expiredRequest)).toThrow('state compare-and-swap conflict');
  expect(readFixtureHostRows(initialSourceHostDatabase(f))).toEqual(recoveredRows);

  const renewalBefore = initialSourceState(f);
  const renewalJournal = initialSourceJournal(f);
  const renewalOwner = requiredLease(renewalBefore.work);

  const renewalTicket = requiredValue(
    renewalBefore.ledger.tickets.find((ticket) => ticket.ticket_id === renewalOwner.ticket_id),
    'Accepted-report renewal ticket',
  );

  const completedWriter = requiredValue(
    renewalBefore.work.execution.assignment_attempts.find((attempt) => attempt.attempt_id === issued.hostAttemptId),
    'Accepted-report completed writer',
  );

  expect(completedWriter).toMatchObject({
    status: 'completed',
    result: observation,
    result_digest: canonicalJsonDigest(observation),
  });
  expect(renewalJournal.state).toEqual(acceptedJournal.state);
  expect(
    renewalJournal.state.items.some(
      (item) => item.host_reservation?.receipt.attempt.attempt_id === issued.hostAttemptId,
    ),
  ).toBe(true);
  const renewalAt = Date.now() + 1_000;
  expect(Date.parse(requiredValue(renewalTicket.expires_at, 'Accepted-report renewal ticket expiry'))).toBeGreaterThan(
    renewalAt,
  );
  setSystemTime(new Date(renewalAt));
  let renewalVerifierCalls = 0;

  const renewed = presentSnapshot(
    reopened.renewActiveLocalLease({
      identity: f.identity,
      attempt: 1,
      nativeSessionHandle: renewalOwner.thread_id,
      generation: renewalOwner.generation,
      expectedWork: renewalBefore.workVersion,
      expectedLedger: renewalBefore.ledgerVersion,
      expectedJournal: renewalJournal.version,
      expectedMaintenanceGeneration: renewalBefore.maintenanceGeneration,
      verifyCurrent: (work, journal, sourceRoot) => {
        renewalVerifierCalls += 1;
        expect(work).toEqual(renewalBefore.work);
        expect(journal).toEqual(renewalJournal.state);
        expect(sourceRoot).toBe(f.root);
      },
    }),
  );

  expect(renewalVerifierCalls).toBe(1);
  expect(renewed.work.revision).toBe(renewalBefore.work.revision + 1);
  expect(renewed.work.lifecycle.revision).toBe(renewalBefore.work.lifecycle.revision + 1);
  expect(renewed.work.execution.assignment_attempts).toEqual(renewalBefore.work.execution.assignment_attempts);
  expect(renewed.ledger.revision).toBe(renewalBefore.ledger.revision + 1);
  const renewedJournal = initialSourceJournal(f);
  expect(renewedJournal.state).toEqual(renewalJournal.state);
  expect(renewedJournal.version).toEqual({
    revision: renewalJournal.version.revision + 1,
    digest: renewalJournal.version.digest,
  });
  const renewedOwner = requiredLease(renewed.work);

  const renewedTicket = requiredValue(
    renewed.ledger.tickets.find((ticket) => ticket.ticket_id === renewedOwner.ticket_id),
    'Accepted-report renewed ticket',
  );

  expect(renewedOwner).toEqual(renewalOwner);
  expect(Date.parse(requiredValue(renewedTicket.expires_at, 'Accepted-report renewed ticket expiry'))).toBeGreaterThan(
    Date.parse(requiredValue(renewalTicket.expires_at, 'Accepted-report prior ticket expiry')),
  );

  const successorId = 'initial-source-successor';
  const successorSeed = f.preparePeerAdmission(successorId, ['docs/PEER.md']);
  const predecessorOwner = renewedOwner.thread_id;
  const successorScopePath = path.join(f.root, successorSeed.scopePath);
  const successorScope = parseJsonRecord(readFileSync(successorScopePath, 'utf8'));
  recordAt(successorScope, 'attribution').thread_id = predecessorOwner;
  writeFileSync(successorScopePath, canonicalJson(successorScope) + '\n');

  const successorAuthorizationPath = requiredValue(
    successorSeed.sourceAuthorizationPath,
    'successor Source authorization path',
  );

  const successorAuthorization = parseJsonRecord(readFileSync(path.join(f.root, successorAuthorizationPath), 'utf8'));

  successorAuthorization.native_session_handle = predecessorOwner;
  writeFileSync(path.join(f.root, successorAuthorizationPath), canonicalJson(successorAuthorization) + '\n');
  const successorSeedForOwner = { ...successorSeed, store: reopened, nativeSessionHandle: predecessorOwner };
  const predecessorJournalBeforeAdmission = initialSourceJournal(f);
  const predecessorWorkBeforeAdmission = initialSourceState(f).work;

  const reservedItems = [
    ...predecessorJournalBeforeAdmission.state.items,
    ...predecessorJournalBeforeAdmission.state.completed.flatMap((wave) => wave.items),
  ].filter((item) => item.host_reservation !== undefined);

  expect(reservedItems.some((item) => item.host_reservation?.receipt.attempt.attempt_id === issued.hostAttemptId)).toBe(
    true,
  );
  const successorAdmission = admitLocalSessionWork(successorSeedForOwner);
  expect(successorAdmission.host.work?.request_transition?.predecessor_work_ids).toEqual([f.identity.work_id]);
  const absorbed = presentSnapshot(reopened.readHostStateSnapshot(f.identity));
  expect(absorbed.work.request_transition?.successor_work_id).toBe(successorId);
  expect(absorbed.work.execution.assignment_attempts).toEqual(
    predecessorWorkBeforeAdmission.execution.assignment_attempts,
  );
  expect(initialSourceJournal(f)).toEqual(predecessorJournalBeforeAdmission);
  expect(absorbed.work.execution.status).toBe('suspended');
  expect(absorbed.work.lease).toBeNull();
}
