// Expired issued Source report recovery scenarios extracted from host-state.test.ts (lane B-E20bz127).
// Self-contained fixtures: each case owns its initial-Source fixture root and cleanup; no shared
// host-state fixture lifecycle hooks are required.

import { expect, setSystemTime, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { coordinationLedgerDigest, coordinationLedgerJson } from '../../src/contracts/envelopes.ts';
import { isRecord as isJournalRecord } from '../../src/contracts/forward-controller-values.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import type { CoordinationLedger } from '../../src/host-state.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { mutableCoordinationLedger } from '../helpers/configured-frontier-host-fixture.ts';
import {
  createInitialSourceWorkFixture,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  hostDatabase as initialSourceHostDatabase,
  hostLedger as initialSourceHostLedger,
  hostStore as initialSourceHostStore,
  continuationState as initialSourceState,
  issueInitialSourceFixtureWriter,
  prepareInitialSourceFrontier,
  withInitialSourceCleanup,
} from '../helpers/initial-source-work-fixture.ts';
import {
  failedFinalHostCaseTimeoutMs,
  requiredLease,
  requiredValue,
  type RevisionPayloadDigestSqlRow,
} from '../helpers/host-state-test-shared.ts';

type RecoveryJournalState = {
  items: Record<string, unknown>[];
  completed: Array<Record<string, unknown> & { items: Record<string, unknown>[] }>;
};

function isUnknownRecordArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every((item) => isJournalRecord(item));
}

function isRecoveryJournalState(value: unknown): value is RecoveryJournalState {
  return (
    isObjectValue(value) &&
    value !== null &&
    !Array.isArray(value) &&
    'items' in value &&
    Array.isArray(value.items) &&
    value.items.every((item) => isJournalRecord(item)) &&
    'completed' in value &&
    Array.isArray(value.completed) &&
    value.completed.every(
      (wave) =>
        isObjectValue(wave) &&
        wave !== null &&
        !Array.isArray(wave) &&
        'items' in wave &&
        isUnknownRecordArray(wave.items),
    )
  );
}

function parseRecoveryJournalState(payload: string): RecoveryJournalState {
  const parsed: unknown = JSON.parse(payload);

  if (!isRecoveryJournalState(parsed)) throw new Error('recovery Journal payload shape is invalid');

  return parsed;
}

async function seedExpiredIssuedSourceReportFixture() {
  const f = await createInitialSourceWorkFixture({});
  setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
  await prepareInitialSourceFrontier(f, 'writer');
  const issued = await issueInitialSourceFixtureWriter(f);
  const host = initialSourceHostStore(f);
  const changedPath = f.documents[0];
  const changedFile = path.join(f.root, changedPath);
  writeFileSync(changedFile, readFileSync(changedFile, 'utf8') + 'fixture expired-lease writer output\n');
  const sourceAfter = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), f.documents);
  const summary = 'Retained expired-lease Source report';

  const observation = parseSessionBridgeObservation({
    schema: 'VidaSessionObservation/v1',
    action_id: issued.writer.request.action_id,
    issue_id: issued.writer.issue_id,
    host_attempt_id: issued.hostAttemptId,
    changed_paths: [changedPath],
    agent_id: 'fixture:expired-lease-source-writer',
    tool_call_ref: 'fixture:expired-lease-source-report',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: ['fixture://expired-lease-source-report'],
  });

  const state = initialSourceState(f);
  const lease = requiredLease(state.work);

  const inspectionRequest = {
    schema: 'ExpiredIssuedSourceReportRecoveryRequest/v1' as const,
    identity: f.identity,
    attempt: 1,
    actionId: issued.writer.request.action_id,
    issueId: issued.writer.issue_id,
    hostAttemptId: issued.hostAttemptId,
    nativeSessionHandle: lease.thread_id,
    leaseGeneration: lease.generation,
    observation,
    sourceScope: sourceAfter,
    decisionPointer: 'fixture:expired-issued-source-report-recovery',
  };

  return { f, host, issued, changedPath, sourceAfter, observation, state, lease, inspectionRequest };
}

test(
  'expired issued Source report recovery settles the retained report with an explicit marker',
  async () => {
    const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
    let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
    let clockHeld = false;
    await withInitialSourceCleanup(
      async () => {
        const seeded = await seedExpiredIssuedSourceReportFixture();
        fixture = seeded.f;
        clockHeld = true;
        const { f, host, changedPath, sourceAfter, observation, lease, inspectionRequest } = seeded;
        const db = initialSourceHostDatabase(f);
        const writerTicketId = lease.ticket_id;
        setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
        const markedObservation = { ...observation, recovery_reason: 'expired_lease_completed_report' as const };
        const issuedJournal = requiredValue(host.readWorkSessionJournal(f.identity), 'issued Journal');
        const reservation = requiredValue(issuedJournal.state.items[0]?.host_reservation, 'issued writer reservation');
        host.completeWorkflowAttemptWithApproval(reservation.authorization!, observation);
        const inspection = host.inspectExpiredIssuedSourceReport(inspectionRequest);
        expect(inspection.journal_resume_status).toBe('ready_to_resume');
        expect(inspection.changed_paths).toEqual([changedPath]);
        expect(inspection.source_write_rights).toBe(false);
        expect(inspection.runtime_acceptance).toBe(false);

        const request = {
          ...inspectionRequest,
          expectedWork: inspection.expected_work,
          expectedLedger: inspection.expected_ledger,
          expectedJournal: inspection.expected_journal,
          expectedMaintenanceGeneration: inspection.expected_maintenance_generation,
        };

        let proofs = 0,
          readsBeforeProof = 0;

        const queries = spyOn(db, 'query');

        const verifyCurrent = () => {
          if (proofs++ === 0)
            readsBeforeProof = queries.mock.calls.filter(([sql]) =>
              sql.endsWith(' FROM agent_host_state WHERE workspace_id=? AND kind=? AND id=?'),
            ).length;

          return { fixture: 'expired-issued-report-proof' };
        };

        let result: ReturnType<typeof host.commitExpiredIssuedSourceReport>;

        try {
          result = host.commitExpiredIssuedSourceReport(request, verifyCurrent);
        } finally {
          queries.mockRestore();
        }

        expect(readsBeforeProof).toBe(4);
        expect(proofs).toBeGreaterThanOrEqual(2);
        expect(result.journalVersion.revision).toBe(inspection.expected_journal.revision + 1);
        expect(result.work?.lease?.ticket_id.startsWith('execution-ticket-')).toBe(true);
        expect(result.work?.execution.status).toBe('active');

        const completedAttempt = requiredValue(
          result.work?.execution.assignment_attempts.find(
            (attempt) => attempt.attempt_id === seeded.issued.hostAttemptId,
          ),
          'recovered writer attempt',
        );

        expect(completedAttempt).toMatchObject({
          status: 'completed',
          result: observation,
          result_digest: canonicalJsonDigest(observation),
        });
        const journal = requiredValue(host.readWorkSessionJournal(f.identity), 'recovered Journal');
        expect(journal.state.completed).toEqual(issuedJournal.state.completed);

        const recoveredItem = requiredValue(
          journal.state.items.find((item) => item.request.action_id === seeded.issued.writer.request.action_id),
          'recovered Journal item',
        );

        expect(recoveredItem.observation).toEqual(markedObservation);
        expect(journal.state.source_scope?.digest).toBe(sourceAfter.digest);
        expect(result.ledger?.tickets.find((ticket) => ticket.ticket_id === writerTicketId)).toMatchObject({
          status: 'released',
          active_resources: [],
          expires_at: null,
        });
        expect(
          result.ledger?.claims.filter(
            (claim) => claim.status === 'active' && claim.resources.some((resource) => resource.startsWith('file:')),
          ),
        ).toEqual([]);

        const executionTicket = requiredValue(
          result.ledger?.tickets.find((ticket) => ticket.ticket_id === result.work?.lease?.ticket_id),
          'execution-only successor ticket',
        );

        expect(executionTicket.status).toBe('active');
        expect(executionTicket.exclusive_resources).toEqual(['execution:' + f.identity.work_id]);
        expect(db.inTransaction).toBe(false);
        const commitProofs = proofs;
        const settled = host.commitExpiredIssuedSourceReport(request, verifyCurrent);
        expect(settled).toEqual(result);
        expect(() => host.commitExpiredIssuedSourceReport({ ...request, attempt: 2 }, verifyCurrent)).toThrow(
          'expired issued Source report recovery Journal row is missing or corrupt',
        );
        expect(() =>
          host.commitExpiredIssuedSourceReport({ ...request, issueId: request.issueId + '-foreign' }, verifyCurrent),
        ).toThrow('expired issued Source report recovery action is missing, ambiguous, or already settled');
        expect(proofs).toBe(commitProofs);
        expect(host.readWorkSessionJournal(f.identity)).toEqual(journal);
        expect(host.readHostStateSnapshot(f.identity).workVersion).toEqual(result.workVersion);

        if (performance.now() >= deadline)
          throw new Error('Expired issued Source report recovery exhausted its deadline');
      },
      async () => {
        await withInitialSourceCleanup(
          async () => {
            if (fixture) await fixture.close();
          },
          () => {
            if (clockHeld) setSystemTime();
          },
          'Expired issued Source report recovery clock restoration',
        );
      },
      'Expired issued Source report recovery fixture',
    );
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'expired issued Source report recovery denies missing report evidence, foreign conflicts, and live leases',
  async () => {
    const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
    let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
    let clockHeld = false;
    await withInitialSourceCleanup(
      async () => {
        const seeded = await seedExpiredIssuedSourceReportFixture();
        fixture = seeded.f;
        clockHeld = true;
        const { f, host, observation, state, inspectionRequest } = seeded;
        const db = initialSourceHostDatabase(f);

        const applyVersions = {
          expectedWork: state.workVersion!,
          expectedLedger: state.ledgerVersion!,
          expectedJournal: state.journalVersion,
          expectedMaintenanceGeneration: state.maintenanceGeneration,
        };
        // The writer lease is still live at this frozen instant: recovery must not fire.

        expect(() =>
          host.commitExpiredIssuedSourceReport({ ...inspectionRequest, ...applyVersions }, () => ({})),
        ).toThrow(/single expired same-owner claim/);
        setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
        // A report body that does not bind the issued action identity is denied.
        const foreignIssue = { ...observation, issue_id: randomUUID() };
        expect(() =>
          host.commitExpiredIssuedSourceReport(
            { ...inspectionRequest, observation: foreignIssue, ...applyVersions },
            () => ({}),
          ),
        ).toThrow(/report body differs/);
        // A retained artifact that is not a completed report is denied.

        const incompleteReport = parseSessionBridgeObservation({
          ...observation,
          status: 'reported_failed',
        });

        expect(() =>
          host.commitExpiredIssuedSourceReport(
            { ...inspectionRequest, observation: incompleteReport, ...applyVersions },
            () => ({}),
          ),
        ).toThrow(/report body differs/);
        // A report whose changed paths do not match the scoped Source diff is denied.

        const wrongPaths = parseSessionBridgeObservation({
          ...observation,
          changed_paths: [f.documents[1]],
        });

        expect(() =>
          host.commitExpiredIssuedSourceReport(
            { ...inspectionRequest, observation: wrongPaths, ...applyVersions },
            () => ({}),
          ),
        ).toThrow(/source-scope diff differs/);
        // Foreign resource conflicts deny recovery. First a schema-valid earlier
        // queued foreign owner overlapping the writer's exclusive resources.

        const ledgerRow = requiredValue(
          db
            .query<RevisionPayloadDigestSqlRow, [string]>(
              "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
            )
            .get(host.workspaceId),
          'expired recovery ledger beforeimage',
        );

        const writerTicket = requiredValue(
          state.ledger.tickets.find((ticket) => ticket.ticket_id === seeded.lease.ticket_id),
          'expired writer ticket',
        );

        const replaceLedger = db.query(
          "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND payload=? AND digest=?",
        );

        const swapLedger = (ledger: CoordinationLedger) => {
          const payload = coordinationLedgerJson(ledger);
          const digest = coordinationLedgerDigest(ledger);
          expect(
            replaceLedger.run(
              ledger.revision,
              payload,
              digest,
              host.workspaceId,
              ledgerRow.revision,
              ledgerRow.payload,
              ledgerRow.digest,
            ).changes,
          ).toBe(1);

          return { payload, digest, revision: ledger.revision };
        };

        const restoreLedger = (installed: { payload: string; digest: string; revision: number }): undefined => {
          expect(
            replaceLedger.run(
              ledgerRow.revision,
              ledgerRow.payload,
              ledgerRow.digest,
              host.workspaceId,
              installed.revision,
              installed.payload,
              installed.digest,
            ).changes,
          ).toBe(1);
        };

        const queuedForeign = mutableCoordinationLedger(state.ledger);
        queuedForeign.revision += 1;
        queuedForeign.next_sequence += 1;

        for (const ticket of queuedForeign.tickets) ticket.sequence += 1;
        const usedSequences = new Set(queuedForeign.tickets.map((ticket) => ticket.sequence));
        let foreignSequence = 1;

        while (usedSequences.has(foreignSequence)) foreignSequence += 1;
        queuedForeign.tickets.push({
          ...writerTicket,
          ticket_id: 'foreign-expired-queued-ticket',
          work_id: 'foreign-expired-work',
          thread_id: 'foreign-expired-thread',
          sequence: foreignSequence,
          status: 'queued',
          claim_ids: [],
          active_resources: [],
          blocked_resources: [],
          expires_at: null,
          contour_keys: [...writerTicket.contour_keys],
          exclusive_resources: [...writerTicket.exclusive_resources],
          project_ids: [...writerTicket.project_ids],
        });
        const installedQueued = swapLedger(queuedForeign);
        let primaryFailure: { error: unknown } | undefined;

        try {
          expect(() =>
            host.commitExpiredIssuedSourceReport({ ...inspectionRequest, ...applyVersions }, () => ({})),
          ).toThrow(/earlier FIFO owner|foreign active claim/);
          expect(host.readWorkSessionJournal(f.identity)?.state.items[0]?.observation).toBeNull();
        } catch (error) {
          primaryFailure = { error };
          throw error;
        } finally {
          completeOwnedCleanup([() => restoreLedger(installedQueued)], primaryFailure);
        }
        // A foreign active claim overlapping the writer resources is denied even
        // though such a ledger cannot validate; the store fails closed before CAS.

        const writerClaim = requiredValue(
          state.ledger.claims.find((claim) => claim.ticket_id === writerTicket.ticket_id && claim.status === 'active'),
          'expired writer claim',
        );

        const foreignExpiry = new Date(Date.now() + 3600_000).toISOString();
        const conflicting = mutableCoordinationLedger(state.ledger);
        conflicting.revision += 1;
        conflicting.next_sequence += 1;
        conflicting.tickets.push({
          ...writerTicket,
          ticket_id: 'foreign-expired-conflict-ticket',
          work_id: 'foreign-expired-work',
          thread_id: 'foreign-expired-thread',
          sequence: state.ledger.next_sequence,
          claim_ids: ['foreign-expired-conflict-claim'],
          contour_keys: [...writerTicket.contour_keys],
          exclusive_resources: [...writerTicket.exclusive_resources],
          active_resources: [...writerTicket.active_resources],
          blocked_resources: [...writerTicket.blocked_resources],
          project_ids: [...writerTicket.project_ids],
          expires_at: foreignExpiry,
        });
        conflicting.claims.push({
          ...writerClaim,
          claim_id: 'foreign-expired-conflict-claim',
          ticket_id: 'foreign-expired-conflict-ticket',
          work_id: 'foreign-expired-work',
          thread_id: 'foreign-expired-thread',
          resources: [...writerClaim.resources],
          lease_expires_at: foreignExpiry,
        });
        // This ledger cannot pass schema validation, so install it raw: the store
        // must fail closed when it reads the conflicting claim.
        const conflictPayload = canonicalJson(conflicting);
        const conflictDigest = canonicalJsonDigest(conflicting);
        expect(
          replaceLedger.run(
            conflicting.revision,
            conflictPayload,
            conflictDigest,
            host.workspaceId,
            ledgerRow.revision,
            ledgerRow.payload,
            ledgerRow.digest,
          ).changes,
        ).toBe(1);
        const installedConflict = { payload: conflictPayload, digest: conflictDigest, revision: conflicting.revision };
        primaryFailure = undefined;

        try {
          expect(() =>
            host.commitExpiredIssuedSourceReport({ ...inspectionRequest, ...applyVersions }, () => ({})),
          ).toThrow(/coordination ledger rejected/);
        } catch (error) {
          primaryFailure = { error };
          throw error;
        } finally {
          completeOwnedCleanup([() => restoreLedger(installedConflict)], primaryFailure);
        }

        if (performance.now() >= deadline)
          throw new Error('Expired issued Source report recovery denials exhausted their deadline');
      },
      async () => {
        await withInitialSourceCleanup(
          async () => {
            if (fixture) await fixture.close();
          },
          () => {
            if (clockHeld) setSystemTime();
          },
          'Expired issued Source report recovery denial clock restoration',
        );
      },
      'Expired issued Source report recovery denial fixture',
    );
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'expired issued Source report recovery requires the retained Host attempt outcome',
  async () => {
    const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
    let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
    let clockHeld = false;
    await withInitialSourceCleanup(
      async () => {
        const seeded = await seedExpiredIssuedSourceReportFixture();
        fixture = seeded.f;
        clockHeld = true;
        const { f, host, observation, state, inspectionRequest } = seeded;
        setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));

        const applyVersions = {
          expectedWork: state.workVersion!,
          expectedLedger: state.ledgerVersion!,
          expectedJournal: state.journalVersion,
          expectedMaintenanceGeneration: state.maintenanceGeneration,
        };
        // Caller-shaped report bytes alone are not provenance: the original Host
        // attempt must already retain the unmarked natively observed outcome.

        expect(() =>
          host.commitExpiredIssuedSourceReport({ ...inspectionRequest, ...applyVersions }, () => ({})),
        ).toThrow(/retained reservation report outcome/);
        const issuedJournal = requiredValue(host.readWorkSessionJournal(f.identity), 'issued Journal');
        const reservation = requiredValue(issuedJournal.state.items[0]?.host_reservation, 'issued writer reservation');

        const forged = {
          ...observation,
          summary: 'forged caller report',
          output_digest: canonicalJsonDigest('forged caller report'),
          recovery_reason: 'expired_lease_completed_report' as const,
        };

        host.completeWorkflowAttempt(reservation.authorization?.receipt ?? reservation.receipt, forged);
        const retained = host.readHostStateSnapshot(f.identity);
        const retainedJournal = requiredValue(host.readWorkSessionJournal(f.identity), 'retained Journal');
        expect(() =>
          host.commitExpiredIssuedSourceReport(
            {
              ...inspectionRequest,
              expectedWork: retained.workVersion!,
              expectedLedger: retained.ledgerVersion!,
              expectedJournal: retainedJournal.version,
              expectedMaintenanceGeneration: retained.maintenanceGeneration,
            },
            () => ({}),
          ),
        ).toThrow(/retained reservation report outcome/);

        if (performance.now() >= deadline)
          throw new Error('Expired issued Source report provenance denials exhausted their deadline');
      },
      async () => {
        await withInitialSourceCleanup(
          async () => {
            if (fixture) await fixture.close();
          },
          () => {
            if (clockHeld) setSystemTime();
          },
          'Expired issued Source report provenance clock restoration',
        );
      },
      'Expired issued Source report provenance fixture',
    );
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'expired issued Source report recovery denies replayed tool calls and mismatched sibling Host results',
  async () => {
    const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
    let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
    let clockHeld = false;
    await withInitialSourceCleanup(
      async () => {
        const seeded = await seedExpiredIssuedSourceReportFixture();
        fixture = seeded.f;
        clockHeld = true;
        const { f, host, observation, state, inspectionRequest } = seeded;
        const db = initialSourceHostDatabase(f);
        setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));

        const journalRow = requiredValue(
          db
            .query<RevisionPayloadDigestSqlRow, [string, string, number]>(
              'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
            )
            .get(host.workspaceId, f.identity.work_id, 1),
          'recovery Journal row',
        );

        const journalState = parseRecoveryJournalState(journalRow.payload);

        const writerItem = requiredValue(
          journalState.items.find(
            (entry) =>
              isJournalRecord(entry.request) && entry.request.action_id === seeded.issued.writer.request.action_id,
          ),
          'recovery Journal writer item',
        );

        if (!isJournalRecord(writerItem.request)) throw new Error('recovery Journal writer request is invalid');
        const writerRequest: Record<string, unknown> = writerItem.request;

        const siblingActionId = canonicalJsonDigest({ fixture: 'expired-issued-sibling' });
        const siblingIssueId = randomUUID();
        const { host_reservation: _droppedReservation, ...unreservedWriter } = writerItem;

        const siblingObservation = parseSessionBridgeObservation({
          ...observation,
          action_id: siblingActionId,
          issue_id: siblingIssueId,
        });

        const installJournal = (mutate: (journal: typeof journalState) => void) => {
          const journal = parseRecoveryJournalState(journalRow.payload);
          mutate(journal);
          const payload = canonicalJson(journal);
          const digest = canonicalJsonDigest(journal);
          expect(
            db
              .query(
                'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND payload=? AND digest=?',
              )
              .run(
                journalRow.revision + 1,
                payload,
                digest,
                host.workspaceId,
                f.identity.work_id,
                1,
                journalRow.revision,
                journalRow.payload,
                journalRow.digest,
              ).changes,
          ).toBe(1);

          return { revision: journalRow.revision + 1, digest };
        };

        const commitWithJournal = (journalVersion: { revision: number; digest: string }) =>
          host.commitExpiredIssuedSourceReport(
            {
              ...inspectionRequest,
              expectedWork: state.workVersion!,
              expectedLedger: state.ledgerVersion!,
              expectedJournal: journalVersion,
              expectedMaintenanceGeneration: state.maintenanceGeneration,
            },
            () => ({}),
          );
        // A settled sibling reusing the writer's tool_call_ref is a replay outside
        // the configured read-only slot batch and must be denied.

        const replayVersion = installJournal((journal) => {
          journal.completed = [
            ...journal.completed,
            {
              step_id: 'fixture-replay-step',
              items: [
                {
                  ...unreservedWriter,
                  issue_id: siblingIssueId,
                  request: {
                    ...writerRequest,
                    action_id: siblingActionId,
                  },
                  observation: siblingObservation,
                },
              ],
            },
          ];
        });

        expect(() => commitWithJournal(replayVersion)).toThrow(/replayed outside an allowed read-only slot batch/);
        // Restore, then install a current-wave sibling whose Host reservation
        // does not match a completed Host attempt outcome.
        expect(
          db
            .query(
              'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=?',
            )
            .run(
              journalRow.revision,
              journalRow.payload,
              journalRow.digest,
              host.workspaceId,
              f.identity.work_id,
              1,
              replayVersion.revision,
            ).changes,
        ).toBe(1);

        const siblingVersion = installJournal((journal) => {
          journal.items = [
            ...journal.items,
            {
              ...writerItem,
              issue_id: siblingIssueId,
              request: {
                ...writerRequest,
                action_id: siblingActionId,
              },
              observation: siblingObservation,
            },
          ];
        });

        expect(() => commitWithJournal(siblingVersion)).toThrow(/unresolved or ambiguous siblings/);

        if (performance.now() >= deadline)
          throw new Error('Expired issued Source report sibling denials exhausted their deadline');
      },
      async () => {
        await withInitialSourceCleanup(
          async () => {
            if (fixture) await fixture.close();
          },
          () => {
            if (clockHeld) setSystemTime();
          },
          'Expired issued Source report sibling clock restoration',
        );
      },
      'Expired issued Source report sibling fixture',
    );
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'ordinary Mastra session report rejects a caller-supplied recovery marker',
  async () => {
    const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
    let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
    let clockHeld = false;
    await withInitialSourceCleanup(
      async () => {
        const seeded = await seedExpiredIssuedSourceReportFixture();
        fixture = seeded.f;
        clockHeld = true;
        const { f, observation } = seeded;
        const ledger = initialSourceHostLedger(f);
        expect(() =>
          ledger.report(
            f.identity.work_id,
            1,
            { revision: 0, digest: '0'.repeat(64) },
            { ...observation, recovery_reason: 'expired_lease_completed_report' as const },
            null,
          ),
        ).toThrow(/recovery marker/);

        if (performance.now() >= deadline)
          throw new Error('Ordinary report recovery-marker denial exhausted its deadline');
      },
      async () => {
        await withInitialSourceCleanup(
          async () => {
            if (fixture) await fixture.close();
          },
          () => {
            if (clockHeld) setSystemTime();
          },
          'Ordinary report recovery-marker clock restoration',
        );
      },
      'Ordinary report recovery-marker fixture',
    );
  },
  failedFinalHostCaseTimeoutMs,
);
