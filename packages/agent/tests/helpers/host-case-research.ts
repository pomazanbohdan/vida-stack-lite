import { issueObservedResearchActivation } from '../../src/orchestration/observed-research-activation.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { acquireRolloverFence, fixtureDrain, rolloverStore, writeFixtureLedger } from './ledger-rollover-fixture.ts';
import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { prepareNativeUnnormalizedSynthesis } from './native-synthesis-correction-fixture.ts';
import { continuationRequestFor } from './delivered-work-continuation-fixture.ts';
import {
  createInitialSourceWorkFixture,
  hostDatabase,
  hostLedger,
  currentJournal,
  withInitialSourceCleanup,
  hostStore as initialSourceHostStore,
} from './initial-source-work-fixture.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HostStateStore } from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { structuredJsonValue } from '../../src/contracts/canonical-json-core.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { captureHistoricalTerminalSynthesisOwnerWork } from '../../src/orchestration/suspend-local-work.ts';
import {
  firstOf,
  presentSnapshot,
  next as nextHostWrite,
  readFixtureHostRows,
  recordAt,
  requiredValue,
  acquireAndReleaseFixtureMaintenance,
  withTemporaryFixtureReceipt,
} from './host-state-test-shared.ts';
import { sqliteCatalogRows } from './host-state-sql-readers.ts';

async function prepareReservedResearch(f: Awaited<ReturnType<typeof createInitialSourceWorkFixture>>) {
  const db = hostDatabase(f);
  const host = initialSourceHostStore(f);
  const snapshot = () => presentSnapshot(host.readHostStateSnapshot(f.identity));
  const { ledger } = snapshot();
  const version = currentJournal(f).version;
  // Two independent results, one release, one rollover.
  writeFixtureLedger(db, { ...ledger, revision: Number.MAX_SAFE_INTEGER - 3 });
  const before = db.serialize();
  expect(() => hostLedger(f).issueWave(f.identity.work_id, 1, version)).toThrow(/release revision capacity/);
  expect(db.serialize()).toEqual(before);
  writeFixtureLedger(db, { ...ledger, revision: Number.MAX_SAFE_INTEGER - 4 });

  const compete = () => {
    const current = snapshot();
    expect(() => host.compareAndSwapHostState(nextHostWrite(current))).toThrow(/release revision capacity/);
    expect(snapshot()).toEqual(current);
  };

  const prepared = await prepareNativeUnnormalizedSynthesis(f, {
    stopBeforeSynthesisReport: true,
    async inspectResearchWrite() {
      compete();
    },
    async inspectResearchReplay(replay) {
      const current = snapshot();
      await replay();
      expect(snapshot()).toEqual(current);

      // Give the subsequent synthesis its own exact boundary after both results committed.
      if (current.ledger.revision === Number.MAX_SAFE_INTEGER - 2)
        writeFixtureLedger(db, { ...ledger, revision: Number.MAX_SAFE_INTEGER - 3 });
    },
  });

  expect(snapshot().ledger.revision).toBe(Number.MAX_SAFE_INTEGER - 3);
  compete();
  writeFixtureLedger(db, { ...ledger, revision: ledger.revision + 2 });

  return prepared;
}

const checkResearchPredecessors = async () => {
  let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  await withInitialSourceCleanup(
    async () => {
      const f = await createInitialSourceWorkFixture({
        cooperativeSynthesis: true,
        researchSynthesis: true,
        researchAssignments: 2,
        beforeAdmission: acquireAndReleaseFixtureMaintenance,
      });

      fixture = f;
      const prepared = await prepareReservedResearch(f);
      const host = initialSourceHostStore(f);
      const before = presentSnapshot(host.readHostStateSnapshot(f.identity));
      const admission = requiredValue(f.input, 'Captured research admission');
      const item = prepared.originalItem;
      const issueId = requiredValue(item.issue_id, 'Captured research synthesis issue');
      expect(prepared.predecessors).toHaveLength(2);
      expect(prepared.journal.state.completed.flatMap((wave) => wave.items)).toHaveLength(2);
      expect(item.observation).toBeNull();
      captureHistoricalTerminalSynthesisOwnerWork({
        store: host,
        identity: f.identity,
        journal: prepared.journal,
        expectedWork: before.workVersion,
        expectedLedger: before.ledgerVersion,
        expectedMaintenanceGeneration: before.maintenanceGeneration,
        nativeSessionHandle: admission.nativeSessionHandle,
        userRequestPointer: 'fixture:captured-native-research-review',
        requestIntent: 'linked_correction',
        config: f.config,
        predicate: 'terminal_synthesis_unaccepted',
        documentationContext: {
          repository_root: f.root,
          repository_id: f.identity.repository_id,
          project_id: firstOf(f.identity.project_ids, 'Captured research project'),
          work_id: f.identity.work_id,
        },
        capture: {
          actionId: item.request.action_id,
          issueId,
          bodyBytes: Buffer.from(canonicalJson(prepared.synthesisReport)),
          provenance: {
            schema: 'HistoricalTerminalSynthesisProvenance/v1',
            body_ref: '.tmp/native-synthesis-body.json',
            input_ref: '.tmp/native-synthesis-input.json',
            report_ref: '.tmp/native-synthesis-report.json',
            followup_ref: prepared.synthesisReport.tool_call_ref,
            original_actor_id: prepared.synthesisReport.agent_id,
            denial_status: 'blocked',
            denial_code: 'GAP-VIDA-RUN-EXECUTION-001',
            denial_message: 'Controlled Host capture component; no public CLI denial is claimed.',
            denial_reason_gap: 'GAP-VIDA-RUN-EXECUTION-001',
            input_bytes_base64: Buffer.from('{}').toString('base64'),
            report_bytes_base64: Buffer.from('{}').toString('base64'),
            predecessor_refs: prepared.predecessors.map((result) => ({
              result_id: result.result_id,
              digest: result.digest,
            })),
          },
        },
      });

      const capture = requiredValue(
        host.readHistoricalTerminalSynthesisCapture(f.identity, 1, item.request.action_id),
        'Captured native research receipt',
      );

      const principal = 'fixture:captured-research-source-transition';

      const artifact = requiredValue(
        before.work.artifacts.find((entry) => entry.schema === 'ResearchResult/v1'),
        'Native predecessor artifact',
      );

      const recordPath = path.join(f.root, artifact.path);
      const originalRecord = readFileSync(recordPath);
      const changedRecord = Buffer.concat([originalRecord, Buffer.from('\n')]);
      let changeDuringAuthorization = false;

      const verifier: import('../../src/orchestration/delivered-work-continuation.ts').DeliveredWorkContinuationVerifier =
        {
          principal,
          verify: (request) => {
            if (changeDuringAuthorization) writeFileSync(recordPath, changedRecord);

            return {
              schema: 'VidaDeliveredWorkContinuationAuthorization/v1',
              request_digest: canonicalJsonDigest(request),
              principal,
              transition_digest: request.sourceTransition.transition_digest,
              action_digest: canonicalJsonDigest(request.action),
            };
          },
        };

      const trusted = new HostStateStore(
        requiredValue(f.database, 'Captured research database'),
        before.work.workspace_id,
        undefined,
        undefined,
        undefined,
        undefined,
        f.root,
        undefined,
        undefined,
        verifier,
      );

      const request = continuationRequestFor(
        {
          store: trusted,
          identity: f.identity,
          capture,
          db: requiredValue(f.database, 'Captured research request database'),
          workspaceId: before.work.workspace_id,
          priorConfigDigest: before.work.binding.config_digest,
          threadId: admission.nativeSessionHandle,
          originalSource: f.originalSource,
        },
        { currentSourceScope: f.originalSource },
      );

      const database = requiredValue(f.database, 'Native predecessor refusal database');
      const originalRows = readFixtureHostRows(database);
      const originalDdl = sqliteCatalogRows(database);
      const originalJournal = trusted.readWorkSessionJournal(f.identity);

      for (const when of ['before-authorization', 'during-authorization']) {
        let primaryFailure: { error: unknown } | undefined;

        try {
          if (when === 'before-authorization') writeFileSync(recordPath, changedRecord);
          changeDuringAuthorization = when === 'during-authorization';
          await expectRejection(trusted.continueDeliveredWork(request), /admitted predecessor bytes changed/);
        } catch (error) {
          primaryFailure = { error };
          throw error;
        } finally {
          changeDuringAuthorization = false;
          completeOwnedCleanup(
            [
              () => {
                expect(readFileSync(recordPath)).toEqual(changedRecord);
                writeFileSync(recordPath, originalRecord);
              },
            ],
            primaryFailure,
          );
        }

        expect(readFixtureHostRows(database)).toEqual(originalRows);
        expect(sqliteCatalogRows(database)).toEqual(originalDdl);
        expect(trusted.readWorkSessionJournal(f.identity)).toEqual(originalJournal);
        expect(trusted.readHistoricalTerminalSynthesisCapture(f.identity, 1, item.request.action_id)).toEqual(capture);
        expect(database.inTransaction).toBe(false);
      }

      const withoutRoot = new HostStateStore(
        database,
        before.work.workspace_id,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        verifier,
      );

      await expectRejection(withoutRoot.continueDeliveredWork(request), /requires its bound repository/);
      expect(readFixtureHostRows(database)).toEqual(originalRows);
      const result = await trusted.continueDeliveredWork(request);
      expect(result.receipt.prior_journal).toEqual(prepared.journal.state);
      expect(result.receipt.successor_journal.completed).toEqual(prepared.journal.state.completed);
      expect(result.receipt.successor_journal.research_wave_exposure).toBe('possible');
      expect(trusted.readDeliveredWorkContinuationReceipt(f.identity, 1)).toEqual(result.receipt);

      const receiptQuery = database.query<{ payload: string; digest: string }, [string, string]>(
        'SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=? AND work_id=?',
      );

      const savedReceipt = requiredValue(
        receiptQuery.get(before.work.workspace_id, f.identity.work_id),
        'Native continuation receipt row',
      );

      const replaceDigest = database.query(
        'UPDATE agent_host_delivered_work_continuation SET digest=? WHERE workspace_id=? AND work_id=? AND digest=?',
      );

      const staleDigest = '0'.repeat(64);
      const rowsBeforeRepair = readFixtureHostRows(database);
      expect(
        replaceDigest.run(staleDigest, before.work.workspace_id, f.identity.work_id, savedReceipt.digest).changes,
      ).toBe(1);
      let repairFailure: { error: unknown } | undefined;

      try {
        const repair = trusted.inspectDeliveredWorkContinuationRepair(f.identity, 1, item.request.action_id);
        expect(repair.row).toEqual({
          payload: savedReceipt.payload,
          before_digest: staleDigest,
          after_digest: savedReceipt.digest,
        });
        expect(repair.journal.state.research_wave_exposure).toBe('possible');
        expect(readFixtureHostRows(database)).toEqual(rowsBeforeRepair);
        expect(receiptQuery.get(before.work.workspace_id, f.identity.work_id)).toEqual({
          payload: savedReceipt.payload,
          digest: staleDigest,
        });
      } catch (error) {
        repairFailure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              expect(
                replaceDigest.run(savedReceipt.digest, before.work.workspace_id, f.identity.work_id, staleDigest)
                  .changes,
              ).toBe(1);
              expect(receiptQuery.get(before.work.workspace_id, f.identity.work_id)).toEqual(savedReceipt);
            },
          ],
          repairFailure,
        );
      }

      withTemporaryFixtureReceipt(
        database,
        'agent_host_delivered_work_continuation',
        before.work.workspace_id,
        f.identity.work_id,
        (changed) => {
          const successor = recordAt(changed, 'successor_journal');
          successor.completed = [];
          recordAt(changed, 'journal_version').digest = canonicalJsonDigest(successor);
        },
        () =>
          expect(() => trusted.readHostStateSnapshot(f.identity)).toThrow(
            'historical continuation completed prefix or captured pending issue differs',
          ),
      );
      let historyFailure: { error: unknown } | undefined;

      const predecessor = firstOf(
        firstOf(prepared.journal.state.completed, 'Native predecessor wave').items,
        'Native predecessor item',
      );

      const duplicatedAction = {
        request: item.request,
        issue_id: issueId,
        observation: {
          ...requiredValue(predecessor.observation, 'Native predecessor observation'),
          action_id: item.request.action_id,
          issue_id: issueId,
        },
      };

      for (const [completed, error] of [
        [[], 'captured research predecessor set is not exact'],
        [
          [...prepared.journal.state.completed, { step_id: item.request.stage_id, items: [duplicatedAction] }],
          'historical continuation completed prefix or captured pending issue differs',
        ],
      ] as const) {
        withTemporaryFixtureReceipt(
          database,
          'agent_host_delivered_work_continuation',
          before.work.workspace_id,
          f.identity.work_id,
          (changed) => {
            const prior = recordAt(changed, 'prior_journal');
            prior.completed = structuredJsonValue(completed);
            const priorDigest = canonicalJsonDigest(prior);
            recordAt(changed, 'prior_journal_version').digest = priorDigest;
            const request = recordAt(changed, 'request');
            recordAt(request, 'expectedJournal').digest = priorDigest;
            changed.request_digest = canonicalJsonDigest(request);
            // SAFETY: changed.request_digest was just assigned canonicalJsonDigest (a string) above.
            recordAt(changed, 'authorization').request_digest = changed.request_digest as CanonicalJsonValue;
            const successor = recordAt(changed, 'successor_journal');
            successor.completed = structuredJsonValue(completed);
            recordAt(changed, 'journal_version').digest = canonicalJsonDigest(successor);
          },
          () => expect(() => trusted.readHostStateSnapshot(f.identity)).toThrow(error),
        );
      }

      try {
        writeFileSync(recordPath, changedRecord);
        expect(trusted.readDeliveredWorkContinuationReceipt(f.identity, 1)).toEqual(result.receipt);
      } catch (error) {
        historyFailure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              expect(readFileSync(recordPath)).toEqual(changedRecord);
              writeFileSync(recordPath, originalRecord);
            },
          ],
          historyFailure,
        );
      }

      expect((await trusted.continueDeliveredWork(request)).receipt).toEqual(result.receipt);
    },
    async () => {
      if (fixture) {
        await fixture.close();
        console.info('Retained captured native research fixture; no replay: ' + fixture.root);
      }
    },
    'Captured native research continuation fixture',
  );
};

export { checkResearchPredecessors };

export async function checkPreparedPause() {
  const f = await createInitialSourceWorkFixture({
    cooperativeSynthesis: true,
    researchSynthesis: true,
    researchAssignments: 2,
  });

  try {
    const { identity, config, root } = f;
    const store = initialSourceHostStore(f);
    const db = hostDatabase(f);
    const initial = presentSnapshot(store.readHostStateSnapshot(identity));
    const nativeSessionHandle = requiredValue(f.input, 'admission').nativeSessionHandle;
    const journal = hostLedger(f).issueWave(identity.work_id, 1, currentJournal(f).version);
    expect(journal.state.items).toHaveLength(2);
    expect(journal.state.research_wave_exposure).toBe('preparing');

    const suspend = (owner: HostStateStore, current: typeof journal, host: typeof initial) =>
      suspendLocalWork({
        store: owner,
        identity,
        journal: current,
        config,
        nativeSessionHandle,
        expectedWork: host.workVersion,
        expectedLedger: host.ledgerVersion,
        expectedMaintenanceGeneration: host.maintenanceGeneration,
        userRequestPointer: 'fixture:pause-research',
        requestIntent: 'linked_correction',
        documentationContext: {
          repository_root: root,
          repository_id: identity.repository_id,
          project_id: requiredValue(identity.project_ids[0], 'project'),
          work_id: identity.work_id,
        },
      });

    const pause = () => suspend(store, journal, initial);
    expect(pause).toThrow(/still active or uncertain/);
    fixtureDrain(db, initial.ledger.workspace_id);

    const activate = (ledger: ReturnType<typeof hostLedger>, current: typeof journal, actionId: string) =>
      issueObservedResearchActivation({ repositoryRoot: root, ledger, identity, config, journal: current, actionId });

    const image = db.serialize();
    await expectRejection(
      activate(hostLedger(f), journal, journal.state.items[0]!.request.action_id),
      /admission stopped until rollover/,
    );
    expect(db.serialize()).toEqual(image);
    const paused = presentSnapshot(pause());
    expect(paused.work.lease).toBeNull();
    expect(currentJournal(f)).toEqual(journal);
    const maintenance = rolloverStore(db, identity.project_ids, root);
    const fence = acquireRolloverFence(maintenance, 'research-before-activation', identity.project_ids);
    expect(await maintenance.settleLedgerDrain(fence, paused.ledgerVersion)).toMatchObject({
      operation_id: 'research-before-activation',
    });
    const ledger = requiredValue(openConfiguredMastraSessionLedger(root), 'ledger');

    try {
      const next = presentSnapshot(ledger.hostState.readHostStateSnapshot(identity));

      const resumeWave = (session: typeof ledger, pause: typeof paused, current: typeof next, wave: typeof journal) =>
        resumePausedLocalWork({
          store: session.hostState,
          ledger: session,
          identity,
          attempt: 1,
          expectedWork: pause.workVersion,
          expectedLedger: current.ledgerVersion,
          expectedJournal: wave.version,
          nativeSessionHandle,
          configDigest: initial.work.binding.config_digest,
          sourceDigest: initial.work.binding.work_source_revision,
        });

      expect(resumeWave(ledger, paused, next, journal).status).toBe('resumed');
      expect(ledger.resume(identity.work_id, 1)).toEqual(journal);
      const resumed = presentSnapshot(ledger.hostState.readHostStateSnapshot(identity));
      const lease = requiredValue(resumed.work.lease, 'resumed lease');
      expect(lease.ticket_id).not.toBe(initial.work.lease?.ticket_id);
      const [first, second] = journal.state.items;
      const firstId = requiredValue(first, 'first researcher').request.action_id;
      const secondId = requiredValue(second, 'second researcher').request.action_id;
      const partial = await activate(ledger, journal, firstId);
      const plan = requiredValue(partial.journal.state.items[0]?.research_activation, 'first activation').plan;
      const history = path.join(root, plan.history_path);
      const prefix = readFileSync(history);
      fixtureDrain(db, initial.ledger.workspace_id);
      const stopped = db.serialize();
      expect((await activate(ledger, partial.journal, firstId)).use).toEqual(partial.use);
      await expectRejection(activate(ledger, partial.journal, secondId), /admission stopped until rollover/);
      expect(db.serialize()).toEqual(stopped);
      expect(readFileSync(history)).toEqual(prefix);
      const checkpoint = presentSnapshot(suspend(ledger.hostState, partial.journal, resumed));
      expect(checkpoint.work.lease).toBeNull();
      const nextBinding = { ...fence.fence.binding, operation_id: 'research-after-activation' };
      const digest = maintenance.preflightLedgerRolloverFence(nextBinding, fence);
      const nextFence = maintenance.acquireLedgerRolloverFence(nextBinding, crypto.randomUUID(), digest, fence);
      await maintenance.settleLedgerDrain(nextFence, checkpoint.ledgerVersion);
      const reopened = requiredValue(openConfiguredMastraSessionLedger(root), 'checkpoint ledger');

      try {
        const restored = presentSnapshot(reopened.hostState.readHostStateSnapshot(identity));

        const resume = () => resumeWave(reopened, checkpoint, restored, partial.journal);
        const { digest: _digest, ...previous } = plan;

        const stale = {
          ...previous,
          binding: {
            ...plan.binding,
            action_id: secondId,
            issue_id: requiredValue(second?.issue_id, 'second issue'),
            scope_digest: requiredValue(second, 'second researcher').request.scope_digest,
          },
        };

        const stalePlan = { ...stale, digest: canonicalJsonDigest(stale) };
        const beforeStale = db.serialize();
        expect(() =>
          reopened.reserveResearchActivation(
            identity.work_id,
            1,
            partial.journal.version,
            secondId,
            partial.use,
            stalePlan,
          ),
        ).toThrow(/maintenance generation/);
        expect(db.serialize()).toEqual(beforeStale);
        writeFileSync(history, '');
        expect(resume).toThrow(/activation/);
        expect(db.serialize()).toEqual(beforeStale);
        writeFileSync(history, prefix);
        const writer = reopened.sessionProducerBinding().database;
        writer.exec(
          "CREATE TEMP TRIGGER refuse_rebind BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT, 'blocked rebind'); END",
        );
        expect(resume).toThrow(/blocked rebind/);
        expect(db.serialize()).toEqual(beforeStale);
        writer.exec('DROP TRIGGER refuse_rebind');
        const result = resume();
        expect(result.status).toBe('resumed');
        expect(result.ticket_id).not.toBe(lease.ticket_id);
        expect(resume).toThrow();
        const rebound = requiredValue(reopened.resume(identity.work_id, 1), 'rebound');
        expect(rebound.version).toEqual(result.journal_version);
        expect((await activate(reopened, rebound, firstId)).use).toEqual(partial.use);
        expect(readFileSync(history)).toEqual(prefix);
        const ready = (await activate(reopened, rebound, secondId)).journal;
        const completeHistory = readFileSync(history);
        fixtureDrain(db, initial.ledger.workspace_id);
        const expose = () => reopened.markResearchWaveExposurePossible(identity.work_id, 1, ready.version);
        expect(expose).toThrow(/admission stopped until rollover/);
        const active = presentSnapshot(reopened.hostState.readHostStateSnapshot(identity));
        const finalPause = presentSnapshot(suspend(reopened.hostState, ready, active));
        const binding = { ...nextBinding, operation_id: 'research-ready' };
        const preflight = maintenance.preflightLedgerRolloverFence(binding, nextFence);
        const finalFence = maintenance.acquireLedgerRolloverFence(binding, crypto.randomUUID(), preflight, nextFence);
        await maintenance.settleLedgerDrain(finalFence, finalPause.ledgerVersion);
        const final = requiredValue(openConfiguredMastraSessionLedger(root), 'ready ledger');

        try {
          const stopped = db.serialize();
          expect(() => final.markResearchWaveExposurePossible(identity.work_id, 1, ready.version)).toThrow(/lease/);
          expect(db.serialize()).toEqual(stopped);
          const current = presentSnapshot(final.hostState.readHostStateSnapshot(identity));
          const last = resumeWave(final, finalPause, current, ready);
          expect(last.status).toBe('resumed');
          const exposed = final.markResearchWaveExposurePossible(identity.work_id, 1, last.journal_version);
          fixtureDrain(db, initial.ledger.workspace_id);
          const owner = presentSnapshot(final.hostState.readHostStateSnapshot(identity));
          expect(() => suspend(final.hostState, exposed, owner)).toThrow(/still active or uncertain/);
          expect(exposed.state.items.map((item) => item.issue_id)).toEqual(
            journal.state.items.map((item) => item.issue_id),
          );
          expect(exposed.state.items.map((item) => item.research_activation?.plan.binding.lease_ticket_id)).toEqual([
            last.ticket_id,
            last.ticket_id,
          ]);
          expect(readFileSync(history)).toEqual(completeHistory);
        } finally {
          final.close();
        }
      } finally {
        reopened.close();
      }
    } finally {
      ledger.close();
    }
  } finally {
    await f.close();
  }
}
