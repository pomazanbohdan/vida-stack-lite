import { expect, setSystemTime, spyOn, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import {
  failedFinalHostCaseTimeoutMs,
  firstOf,
  presentSnapshot,
  readFixtureHostRows,
  registerHostStateFixtureHooks,
  requiredLease,
  requiredValue,
  withFixtureCleanup,
} from '../helpers/host-state-test-shared.ts';
import {
  createInitialSourceWorkFixture,
  currentJournal as initialSourceJournal,
  continuationState as initialSourceState,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  hostDatabase as initialSourceHostDatabase,
  hostLedger as initialSourceHostLedger,
  hostStore as initialSourceHostStore,
  issueInitialSourceFixtureWriter,
  prepareInitialSourceFrontier,
  withInitialSourceCleanup,
  type InitialWorkFixture,
} from '../helpers/initial-source-work-fixture.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

registerHostStateFixtureHooks({
  getStore: () => store,
  setStore: (value) => {
    store = value;
  },
  getDatabase: () => database,
  setDatabase: (value) => {
    database = value;
  },
  getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
  setPreserveHostFixtureRoot: (value) => {
    preserveHostFixtureRoot = value;
  },
});

type LegacySourceStage = {
  f: InitialWorkFixture;
  issued: Awaited<ReturnType<typeof issueInitialSourceFixtureWriter>>;
  host: HostStateStore;
  db: Database;
  ledger: ReturnType<typeof initialSourceHostLedger>;
  changedFile: string;
  source: ReturnType<typeof snapshotDeclaredSources>;
  observation: ReturnType<typeof parseSessionBridgeObservation>;
  before: ReturnType<typeof initialSourceState>;
  nativeRows: ReturnType<typeof readFixtureHostRows>;
  liveReportTime: number;
};

type LegacySourceCandidate = Parameters<HostStateStore['commitCompletedSourceReport']>[0];

async function rollbackAtomicReportAndInjectLegacySplit(stage: LegacySourceStage) {
  const { f, host, db, ledger, issued, observation, source, before, nativeRows } = stage;

  const priorRow = requiredValue(
    nativeRows.journal.find((row) => row.work_id === f.identity.work_id && row.attempt === 1),
    'legacy component Journal preimage',
  );

  const candidates: Parameters<HostStateStore['commitCompletedSourceReport']>[0][] = [];
  const stop = new Error('observed component atomic-report rollback');
  const nativeCommit = host.commitCompletedSourceReport.bind(host);

  const commitSpy = spyOn(host, 'commitCompletedSourceReport').mockImplementation((input) => {
    candidates.push(input);

    return nativeCommit({
      ...input,
      verifyCurrent: () => {
        input.verifyCurrent();
        throw stop;
      },
    });
  });

  await withFixtureCleanup(async () => {
    let observed: unknown;

    try {
      ledger.report(f.identity.work_id, 1, issued.journal.version, observation, source);
    } catch (error) {
      observed = error;
    }

    expect(observed).toBe(stop);
    expect(db.inTransaction).toBe(false);
    expect(readFixtureHostRows(db)).toEqual(nativeRows);
    expect(initialSourceState(f)).toEqual(before);
  }, [
    () => {
      commitSpy.mockRestore();
    },
  ]);

  expect(candidates).toHaveLength(1);
  const candidate = firstOf(candidates, 'actual report-generated Journal candidate');

  const payload = canonicalJson(candidate.nextJournal),
    digest = canonicalJsonDigest(candidate.nextJournal);
  // Fixture-only LEGACY split input; the current atomic report above rolled back.

  expect(
    db
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1 AND revision=? AND payload=? AND digest=?',
      )
      .run(
        priorRow.revision + 1,
        payload,
        digest,
        host.workspaceId,
        f.identity.work_id,
        priorRow.revision,
        priorRow.payload,
        priorRow.digest,
      ).changes,
  ).toBe(1);
  expect(readFixtureHostRows(db).host).toEqual(nativeRows.host);
  const legacyJournal = initialSourceJournal(f);
  expect(legacyJournal.state).toEqual(candidate.nextJournal);
  expect(legacyJournal.version).toEqual({ revision: priorRow.revision + 1, digest });

  return candidate;
}

function legacySourceReconcileInput(stage: LegacySourceStage, candidate: LegacySourceCandidate) {
  return {
    identity: stage.f.identity,
    nativeSessionHandle: requiredLease(stage.before.work).thread_id,
    verifyCurrent: candidate.verifyCurrent,
  };
}

async function withLegacySourceStage(run: (stage: LegacySourceStage) => Promise<void> | void) {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  let rootOwned: string | undefined;
  let fixture: InitialWorkFixture | undefined;
  let completed = false;
  let clockHeld = false;

  await withInitialSourceCleanup(
    async () => {
      const f = await createInitialSourceWorkFixture({
        onRoot: (created) => {
          rootOwned = created;
          console.info('Synthetic legacy Source report fixture root: ' + created);
        },
      });

      fixture = f;

      if (performance.now() >= deadline) throw new Error('Legacy component setup exhausted its deadline');
      setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
      clockHeld = true;
      await prepareInitialSourceFrontier(f, 'writer');

      if (performance.now() >= deadline) throw new Error('Legacy component preparation exhausted its deadline');
      const issued = await issueInitialSourceFixtureWriter(f);

      if (performance.now() >= deadline) throw new Error('Legacy component issuance exhausted its deadline');

      const host = initialSourceHostStore(f),
        db = initialSourceHostDatabase(f),
        ledger = initialSourceHostLedger(f);

      const reservation = requiredValue(
        issued.journal.state.items[0]?.host_reservation,
        'actual fixture writer reservation',
      );

      const changedPath = f.documents[0];
      const changedFile = path.join(f.root, changedPath);
      writeFileSync(changedFile, readFileSync(changedFile, 'utf8') + 'fixture legacy Source outcome\n');
      const source = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), f.documents);
      const summary = 'Synthetic component Source outcome; no writer argv';

      const observation = parseSessionBridgeObservation({
        schema: 'VidaSessionObservation/v1',
        action_id: issued.writer.request.action_id,
        issue_id: issued.writer.issue_id,
        host_attempt_id: issued.hostAttemptId,
        changed_paths: [changedPath],
        agent_id: 'fixture:legacy-source-component',
        tool_call_ref: 'fixture:legacy-source-report',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['fixture://legacy-source-component'],
      });

      const result = host.completeWorkflowAttempt(reservation.receipt, observation);
      expect(result.attempt).toMatchObject({
        status: 'completed',
        result: observation,
        result_digest: canonicalJsonDigest(observation),
      });
      const before = initialSourceState(f);
      const nativeRows = readFixtureHostRows(db);
      const liveReportTime = Date.now();
      setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));

      await run({
        f,
        issued,
        host,
        db,
        ledger,
        changedFile,
        source,
        observation,
        before,
        nativeRows,
        liveReportTime,
      });

      if (performance.now() >= deadline) throw new Error('Legacy component body exhausted its deadline');
      completed = true;
    },
    async () => {
      await withInitialSourceCleanup(
        async () => {
          if (fixture) await fixture.close();
        },
        () => {
          if (clockHeld) setSystemTime();
        },
        'Legacy component clock restoration',
      );

      if (rootOwned) {
        if (completed && performance.now() < deadline) await rm(rootOwned, { recursive: true, force: true });
        else {
          console.error('Retained synthetic legacy Source report fixture: ' + rootOwned);

          if (completed) throw new Error('Legacy component cleanup exhausted its deadline');
        }
      }
    },
    'Synthetic legacy Source report fixture',
  );
}

test(
  'synthetic legacy Source reconciliation fences a stale-lease report without mutating completed Host or Journal state',
  async () => {
    await withLegacySourceStage(
      async ({ f, db, ledger, issued, observation, source, before, nativeRows, liveReportTime }) => {
        try {
          expect(() => ledger.report(f.identity.work_id, 1, issued.journal.version, observation, source)).toThrow(
            'completed writer lease is stale or an effect remains uncertain',
          );
          expect(readFixtureHostRows(db)).toEqual(nativeRows);
          expect(initialSourceState(f)).toEqual(before);
          expect(db.inTransaction).toBe(false);
        } finally {
          setSystemTime(new Date(liveReportTime));
        }
      },
    );
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'synthetic legacy Source reconciliation rolls back an atomic report and fences legacy split custody drift',
  async () => {
    await withLegacySourceStage(async (stage) => {
      const { db, host, changedFile, liveReportTime } = stage;
      // The stale-lease denial (S1) restores the live clock in its finally; later fragments resume there.
      setSystemTime(new Date(liveReportTime));
      const candidate = await rollbackAtomicReportAndInjectLegacySplit(stage);
      const reconcile = legacySourceReconcileInput(stage, candidate);

      const splitRows = readFixtureHostRows(db);
      expect(() =>
        host.reconcileCompletedSourceOwnership({
          ...reconcile,
          nativeSessionHandle: reconcile.nativeSessionHandle + '-foreign',
        }),
      ).toThrow('terminal ownership reconciliation owner differs');
      expect(readFixtureHostRows(db)).toEqual(splitRows);
      const acceptedSourceBytes = readFileSync(changedFile);
      await withFixtureCleanup(async () => {
        writeFileSync(changedFile, Buffer.concat([acceptedSourceBytes, Buffer.from('unreported fixture drift\n')]));
        expect(() => host.reconcileCompletedSourceOwnership(reconcile)).toThrow(
          'new source report snapshot changed before atomic acceptance',
        );
        expect(db.inTransaction).toBe(false);
        expect(readFixtureHostRows(db)).toEqual(splitRows);
      }, [
        () => {
          writeFileSync(changedFile, acceptedSourceBytes);
          expect(readFileSync(changedFile)).toEqual(acceptedSourceBytes);
        },
      ]);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'synthetic legacy Source report reconciliation preserves the completed Host result and releases only file ownership',
  async () => {
    await withLegacySourceStage(async (stage) => {
      const { db, host, changedFile, source, f, before, liveReportTime } = stage;
      // The stale-lease denial (S1) restores the live clock in its finally; later fragments resume there.
      setSystemTime(new Date(liveReportTime));
      const candidate = await rollbackAtomicReportAndInjectLegacySplit(stage);
      const reconcile = legacySourceReconcileInput(stage, candidate);

      const splitRows = readFixtureHostRows(db);
      expect(() =>
        host.reconcileCompletedSourceOwnership({
          ...reconcile,
          nativeSessionHandle: reconcile.nativeSessionHandle + '-foreign',
        }),
      ).toThrow('terminal ownership reconciliation owner differs');
      expect(readFixtureHostRows(db)).toEqual(splitRows);
      const acceptedSourceBytes = readFileSync(changedFile);
      await withFixtureCleanup(async () => {
        writeFileSync(changedFile, Buffer.concat([acceptedSourceBytes, Buffer.from('unreported fixture drift\n')]));
        expect(() => host.reconcileCompletedSourceOwnership(reconcile)).toThrow(
          'new source report snapshot changed before atomic acceptance',
        );
        expect(db.inTransaction).toBe(false);
        expect(readFixtureHostRows(db)).toEqual(splitRows);
      }, [
        () => {
          writeFileSync(changedFile, acceptedSourceBytes);
          expect(readFileSync(changedFile)).toEqual(acceptedSourceBytes);
        },
      ]);

      const after = presentSnapshot(host.reconcileCompletedSourceOwnership(reconcile));
      expect(after.workVersion.revision).toBe(before.workVersion.revision + 1);
      expect(after.work).toEqual({
        ...before.work,
        revision: after.work.revision,
        lifecycle: { ...before.work.lifecycle, revision: after.work.lifecycle.revision },
        lease: after.work.lease,
      });
      expect(after.work.lease?.ticket_id).not.toBe(before.work.lease?.ticket_id);
      expect(after.ledger.tickets.find((ticket) => ticket.ticket_id === before.work.lease?.ticket_id)).toMatchObject({
        status: 'released',
        active_resources: [],
        blocked_resources: [],
        expires_at: null,
      });

      for (const claim of before.ledger.claims.filter(
        (claim) => claim.ticket_id === before.work.lease?.ticket_id && claim.status === 'active',
      )) {
        const releasedClaim = requiredValue(
          after.ledger.claims.find((item) => item.claim_id === claim.claim_id),
          'released original Source claim',
        );

        expect(releasedClaim).toEqual({
          ...claim,
          status: 'released',
          renewed_at: releasedClaim.renewed_at,
        });
        expect(Date.parse(releasedClaim.renewed_at)).toBeGreaterThanOrEqual(Date.parse(claim.renewed_at));
      }

      const handoff = requiredValue(
        after.ledger.tickets.find((ticket) => ticket.ticket_id === after.work.lease?.ticket_id),
        'execution-only handoff ticket',
      );

      expect(handoff.status).toBe('active');
      expect(handoff.exclusive_resources).toEqual(['execution:' + f.identity.work_id]);
      expect(
        after.ledger.claims.filter(
          (claim) => claim.status === 'active' && claim.resources.some((resource) => resource.startsWith('file:')),
        ),
      ).toEqual([]);
      expect(initialSourceJournal(f).state).toEqual(candidate.nextJournal);
      const settledRows = readFixtureHostRows(db);
      expect(host.reconcileCompletedSourceOwnership(reconcile)).toEqual(after);
      expect(readFixtureHostRows(db)).toEqual(settledRows);
      expect(snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), f.documents)).toEqual(source);
    });
  },
  failedFinalHostCaseTimeoutMs,
);
