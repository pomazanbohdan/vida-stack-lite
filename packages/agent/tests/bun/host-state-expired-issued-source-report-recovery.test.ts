import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { afterAll, expect, setSystemTime, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { coordinationLedgerDigest, coordinationLedgerJson } from '../../src/contracts/envelopes.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { foreignLedgers, retainedReport, withExpiredWriterCopy } from '../helpers/expired-source-foreign-ledgers.ts';
import {
  createInitialSourceWorkFixture,
  type InitialWorkFixture,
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
  type RevisionPayloadDigestSqlRow as Row,
} from '../helpers/host-state-test-shared.ts';

async function seed(f: InitialWorkFixture) {
  const issuedTime = initialSourceExpiredOwnerTime(f);
  setSystemTime(new Date(issuedTime));
  await prepareInitialSourceFrontier(f, 'writer');
  const issued = await issueInitialSourceFixtureWriter(f);
  const host = initialSourceHostStore(f);
  const changedPath = f.documents[0];
  const changedFile = path.join(f.root, changedPath);
  writeFileSync(changedFile, readFileSync(changedFile, 'utf8') + 'fixture expired-lease writer output\n');
  const sourceAfter = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), f.documents);
  const { writer, hostAttemptId } = issued;
  const observation = retainedReport(changedPath, writer.request.action_id, writer.issue_id, hostAttemptId);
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

  const request = {
    ...inspectionRequest,
    expectedWork: state.workVersion!,
    expectedLedger: state.ledgerVersion!,
    expectedJournal: state.journalVersion,
    expectedMaintenanceGeneration: state.maintenanceGeneration,
  };

  const expire = () => setSystemTime(new Date(initialSourceExpiredOwnerTime(f, state)));
  const db = initialSourceHostDatabase(f);

  return { f, db, host, observation, state, lease, inspectionRequest, request, expire, issuedTime };
}

type Seed = Awaited<ReturnType<typeof seed>>;

async function withFixture(check: (f: InitialWorkFixture) => Promise<void> | void) {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  const f = await createInitialSourceWorkFixture({});
  await withInitialSourceCleanup(
    async () => {
      await check(f);

      if (performance.now() >= deadline)
        throw new Error('Expired issued Source report recovery exhausted its deadline');
    },
    () => f.close(),
    'Source report fixture',
  );
}

let template: InitialWorkFixture | undefined;
let prepared: Promise<Seed> | undefined;

async function prepareWriter() {
  template = await createInitialSourceWorkFixture({});

  return seed(template);
}

afterAll(async () => {
  const current = template;
  prepared = undefined;
  template = undefined;
  await current?.close();
}, failedFinalHostCaseTimeoutMs);

async function withWriter(check: (value: Seed) => Promise<void> | void) {
  await withInitialSourceCleanup(
    async () => {
      const source = await (prepared ??= prepareWriter());
      setSystemTime(new Date(source.issuedTime));
      await withExpiredWriterCopy(source, (host, db) => check({ ...source, host, db }));
    },
    () => setSystemTime(),
    'Source report clock restoration',
  );
}

function commitWithProof({ db, host }: Seed, request: Seed['request']) {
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

  return { result, verifyCurrent, count: () => proofs };
}

test(
  'expired issued Source report recovery settles the retained report with an explicit marker',
  async () =>
    withWriter((seeded) => {
      const { db, f, host, observation, lease, inspectionRequest } = seeded;
      const writerTicketId = lease.ticket_id;
      seeded.expire();
      const markedObservation = { ...observation, recovery_reason: 'expired_lease_completed_report' as const };
      const issuedJournal = requiredValue(host.readWorkSessionJournal(f.identity), 'issued Journal');
      const reservation = requiredValue(issuedJournal.state.items[0]?.host_reservation, 'issued writer reservation');
      host.completeWorkflowAttemptWithApproval(reservation.authorization!, observation);
      const inspection = host.inspectExpiredIssuedSourceReport(inspectionRequest);
      expect(inspection.journal_resume_status).toBe('ready_to_resume');
      expect(inspection.changed_paths).toEqual([f.documents[0]]);
      expect(inspection.source_write_rights).toBe(false);
      expect(inspection.runtime_acceptance).toBe(false);

      const request = {
        ...inspectionRequest,
        expectedWork: inspection.expected_work,
        expectedLedger: inspection.expected_ledger,
        expectedJournal: inspection.expected_journal,
        expectedMaintenanceGeneration: inspection.expected_maintenance_generation,
      };

      const { result, verifyCurrent, count } = commitWithProof(seeded, request);
      expect(result.journalVersion.revision).toBe(inspection.expected_journal.revision + 1);
      expect(result.work?.lease?.ticket_id.startsWith('execution-ticket-')).toBe(true);
      expect(result.work?.execution.status).toBe('active');

      const completedAttempt = requiredValue(
        result.work?.execution.assignment_attempts.find((attempt) => attempt.attempt_id === request.hostAttemptId),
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
        journal.state.items.find((item) => item.request.action_id === request.actionId),
        'recovered Journal item',
      );

      expect(recoveredItem.observation).toEqual(markedObservation);
      expect(journal.state.source_scope?.digest).toBe(inspectionRequest.sourceScope.digest);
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
      const commitProofs = count();
      const settled = host.commitExpiredIssuedSourceReport(request, verifyCurrent);
      expect(settled).toEqual(result);
      expect(() => host.commitExpiredIssuedSourceReport({ ...request, attempt: 2 }, verifyCurrent)).toThrow(
        'expired issued Source report recovery Journal row is missing or corrupt',
      );
      expect(() =>
        host.commitExpiredIssuedSourceReport({ ...request, issueId: request.issueId + '-foreign' }, verifyCurrent),
      ).toThrow('expired issued Source report recovery action is missing, ambiguous, or already settled');
      expect(count()).toBe(commitProofs);
      expect(host.readWorkSessionJournal(f.identity)).toEqual(journal);
      expect(host.readHostStateSnapshot(f.identity).workVersion).toEqual(result.workVersion);
    }),
  failedFinalHostCaseTimeoutMs,
);

function rowValues(row: Row) {
  return [row.revision, row.payload, row.digest] as const;
}

async function withReplacement(before: Row, installed: Row, swap: (from: Row, to: Row) => void, check: () => void) {
  swap(before, installed);
  await withInitialSourceCleanup(check, () => swap(installed, before), 'Source report SQL beforeimage restoration');
}

test(
  'expired issued Source report recovery denies missing report evidence, foreign conflicts, and live leases',
  async () =>
    withWriter(async (seeded) => {
      const { f, db, observation, host, request } = seeded;

      const commit = (body = observation) =>
        host.commitExpiredIssuedSourceReport({ ...request, observation: body }, () => ({}));

      expect(() => commit()).toThrow(/single expired same-owner claim/);
      seeded.expire();
      const foreignIssue = { ...observation, issue_id: randomUUID() };
      const incompleteReport = parseSessionBridgeObservation({ ...observation, status: 'reported_failed' });

      for (const report of [foreignIssue, incompleteReport])
        expect(() => commit(report)).toThrow(/report body differs/);
      const wrongPaths = parseSessionBridgeObservation({ ...observation, changed_paths: [f.documents[1]] });
      expect(() => commit(wrongPaths)).toThrow(/source-scope diff differs/);

      const ledgerRow = requiredValue(
        db
          .query<Row, [string]>(
            "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
          )
          .get(host.workspaceId),
        'expired recovery ledger beforeimage',
      );

      const replaceLedger = db.query(
        "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND payload=? AND digest=?",
      );

      const swap = (from: Row, to: Row) => {
        expect(replaceLedger.run(...rowValues(to), host.workspaceId, ...rowValues(from)).changes).toBe(1);
      };

      const { queued, conflicting } = foreignLedgers(seeded.state.ledger, seeded.lease.ticket_id);

      const queuedRow = {
        revision: queued.revision,
        payload: coordinationLedgerJson(queued),
        digest: coordinationLedgerDigest(queued),
      };

      await withReplacement(ledgerRow, queuedRow, swap, () => {
        expect(() => commit()).toThrow(/earlier FIFO owner|foreign active claim/);
        expect(host.readWorkSessionJournal(f.identity)?.state.items[0]?.observation).toBeNull();
      });
      // The conflicting active claim is deliberately invalid and must be written raw.

      const conflictRow = {
        revision: conflicting.revision,
        payload: canonicalJson(conflicting),
        digest: canonicalJsonDigest(conflicting),
      };

      await withReplacement(ledgerRow, conflictRow, swap, () => {
        expect(() => commit()).toThrow(/coordination ledger rejected/);
      });
    }),
  failedFinalHostCaseTimeoutMs,
);

test(
  'expired issued Source report recovery rejects a completed attempt without applied approval',
  async () =>
    withWriter(({ f, host, observation, inspectionRequest, expire }) => {
      expire();
      const journal = requiredValue(host.readWorkSessionJournal(f.identity), 'issued Journal');
      const reservation = requiredValue(journal.state.items[0]?.host_reservation, 'issued writer reservation');
      host.completeWorkflowAttempt(reservation.receipt, observation);
      const before = host.readHostStateSnapshot(f.identity);

      expect(() => host.inspectExpiredIssuedSourceReport(inspectionRequest)).toThrow(
        'workflow approval is not the retained applied consumption',
      );
      expect(host.readHostStateSnapshot(f.identity)).toEqual(before);
      expect(host.readWorkSessionJournal(f.identity)).toEqual(journal);
    }),
  failedFinalHostCaseTimeoutMs,
);

test(
  'expired issued Source report recovery requires the retained Host attempt outcome',
  async () =>
    withWriter(({ f, host, observation, inspectionRequest, request, expire }) => {
      expire();
      expect(() => host.commitExpiredIssuedSourceReport(request, () => ({}))).toThrow(
        /retained reservation report outcome/,
      );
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
    }),
  failedFinalHostCaseTimeoutMs,
);

test(
  'expired issued Source report recovery denies replayed tool calls and mismatched sibling Host results',
  async () =>
    withWriter(async ({ f, db, host, state, observation, expire, request }) => {
      expire();

      const journalRow = requiredValue(
        db
          .query<Row, [string, string, number]>(
            'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
          )
          .get(host.workspaceId, f.identity.work_id, 1),
        'recovery Journal row',
      );

      const journal = state.journal;
      expect(journalRow.payload).toBe(canonicalJson(journal));

      const writerItem = requiredValue(
        journal.items.find((item) => item.request.action_id === request.actionId),
        'recovery Journal writer item',
      );

      const siblingActionId = canonicalJsonDigest({ fixture: 'expired-issued-sibling' });
      const siblingIssueId = randomUUID();

      const sibling = {
        ...writerItem,
        issue_id: siblingIssueId,
        request: { ...writerItem.request, action_id: siblingActionId },
        observation: parseSessionBridgeObservation({
          ...observation,
          action_id: siblingActionId,
          issue_id: siblingIssueId,
        }),
      };

      const { host_reservation: _droppedReservation, ...unreserved } = sibling;

      const update = db.query(
        'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND payload=? AND digest=?',
      );

      const swap = (from: Row, to: Row) => {
        const key = [host.workspaceId, f.identity.work_id, 1] as const;
        expect(update.run(...rowValues(to), ...key, ...rowValues(from)).changes).toBe(1);
      };

      const deny = async (journalImage: typeof journal, message: RegExp) => {
        const revision = journalRow.revision + 1,
          digest = canonicalJsonDigest(journalImage);

        const changed = { revision, payload: canonicalJson(journalImage), digest };
        await withReplacement(journalRow, changed, swap, () => {
          expect(() =>
            host.commitExpiredIssuedSourceReport({ ...request, expectedJournal: { revision, digest } }, () => ({})),
          ).toThrow(message);
        });
      };

      await deny(
        { ...journal, completed: [...journal.completed, { step_id: 'fixture-replay-step', items: [unreserved] }] },
        /replayed outside an allowed read-only slot batch/,
      );
      await deny({ ...journal, items: [...journal.items, sibling] }, /unresolved or ambiguous siblings/);
    }),
  failedFinalHostCaseTimeoutMs,
);

test(
  'ordinary Mastra session report rejects a caller-supplied recovery marker',
  async () =>
    withFixture((f) => {
      // The public report guard runs before any Journal lookup or writer admission.
      const observation = retainedReport(f.documents[0], 'a'.repeat(64), randomUUID(), 'b'.repeat(64));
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
    }),
  failedFinalHostCaseTimeoutMs,
);

test(
  'drain retains an expired writer result without granting an execution handoff',
  async () =>
    withWriter(({ db, host, f, observation, inspectionRequest, expire }) => {
      expire();
      const issued = requiredValue(host.readWorkSessionJournal(f.identity), 'issued Journal');
      const reservation = requiredValue(issued.state.items[0]?.host_reservation, 'writer reservation');
      const before = host.readHostStateSnapshot(f.identity);
      installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
      db.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(host.workspaceId);
      const approval = requiredValue(reservation.authorization, 'writer authorization');
      host.completeWorkflowAttemptWithApproval(approval, observation);
      const retained = host.readHostStateSnapshot(f.identity);
      expect(retained.ledgerVersion).toEqual(before.ledgerVersion);

      const attemptId = inspectionRequest.hostAttemptId;

      const completed = requiredValue(
        retained.work?.execution.assignment_attempts.find((attempt) => attempt.attempt_id === attemptId),
        'retained writer attempt',
      );

      expect(completed).toMatchObject({
        status: 'completed',
        result: observation,
        result_digest: canonicalJsonDigest(observation),
      });

      const recovered = host.inspectExpiredIssuedSourceReport(inspectionRequest);

      const commit = () =>
        host.commitExpiredIssuedSourceReport(
          {
            ...inspectionRequest,
            expectedWork: recovered.expected_work,
            expectedLedger: recovered.expected_ledger,
            expectedJournal: recovered.expected_journal,
            expectedMaintenanceGeneration: recovered.expected_maintenance_generation,
          },
          () => ({ fixture: 'expired-issued-report-proof' }),
        );

      expect(commit).toThrow(/admission stopped until rollover/);
      expect(host.readHostStateSnapshot(f.identity)).toEqual(retained);
      expect(host.readWorkSessionJournal(f.identity)).toEqual(issued);
    }),
  failedFinalHostCaseTimeoutMs,
);
