import { expect } from 'bun:test';
import { rejectionReason } from './expect-rejection.ts';
import { withFrontierJournalFixture } from './configured-frontier-host-fixture.ts';
import {
  continuationFixture,
  continuationFixtureRepositoryRoot,
  continuationRequestFor,
  cleanupContinuationFixtures,
  retainContinuationFixtureRoot,
} from './delivered-work-continuation-fixture.ts';
import { hasUnresolvedFixtureOperations } from './unresolved-governance-fixture.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  firstOf,
  presentSnapshot,
  readFixtureHostRows,
  requiredValue,
  type RevisionPayloadDigestSqlRow,
} from './host-state-test-shared.ts';
import { assertHistoricalCaptureRefusals } from './captured-research-fixture.ts';

const retainContinuation = async () => {
  const deadline = performance.now() + 5_000;
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'delivered-work-continuation-'));
  let configRoot: string | undefined;
  let f: Awaited<ReturnType<typeof continuationFixture>> | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  const retain = () => {
    retainContinuationFixtureRoot(fixtureRoot);

    if (configRoot) retainContinuationFixtureRoot(configRoot);
  };

  try {
    // Maintained trusted-caller fixture; this does not establish external approval or Runtime acceptance.
    configRoot = continuationFixtureRepositoryRoot();

    const current = await continuationFixture({
      root: fixtureRoot,
      completedAttempt: true,
      disjointPeer: true,
      lifecycleScopeReference: true,
      beforeCapture: assertHistoricalCaptureRefusals,
    });

    f = current;

    if (performance.now() >= deadline) throw new Error('Host continuation fixture exhausted its case deadline.');
    const request = continuationRequestFor(f);
    const before = presentSnapshot(current.store.readHostStateSnapshot(current.identity));
    const scopeBytes = requiredValue(current.scopeBytes, 'Backed historical implementation scope');
    const scopeFile = path.join(current.root, '.agent/scope.json');
    expect(readFileSync(scopeFile, 'utf8')).toBe(scopeBytes);
    expect(before.work.binding.scope_contract_digest).toBe(createHash('sha256').update(scopeBytes).digest('hex'));
    expect(before.work.contracts.scope.sha256).toBe(before.work.binding.scope_contract_digest);
    expect(before.work.lifecycle.references).toEqual([
      {
        schema: 'LifecycleArtifactReference/v1',
        kind: 'implementation_scope',
        artifact_schema: 'ImplementationScope/v1',
        record_id: before.work.binding.scope_id,
        path: '.agent/scope.json',
        sha256: before.work.binding.scope_contract_digest,
        source_revision: before.work.binding.work_source_revision,
        scope_id: before.work.binding.scope_id,
        ac_ids: before.work.binding.ac_ids,
        generation: null,
        implementation_fingerprint: null,
        delivery_cycle_id: null,
        principal: null,
        decision: null,
        disposition: 'current',
      },
    ]);
    expect(before.work.execution.assignment_attempts).toHaveLength(1);
    expect(before.work.execution.assignment_attempts[0]).toMatchObject({
      status: 'completed',
      stage_id: 'implementation',
      result: { summary: 'Retained original implementation result.' },
    });
    const journalBefore = current.store.readWorkSessionJournal(current.identity);

    if (!journalBefore || journalBefore.state.step_id === null)
      throw new Error('Expected the fixture historical Journal step.');
    const releasedFence = current.store.readMaintenanceFence();

    if (!releasedFence || releasedFence.status !== 'released')
      throw new Error('Expected a real released fixture fence.');
    const captureRead = current.store.readHistoricalTerminalSynthesisCaptureForRequest(current.captureInput);
    expect(captureRead).toEqual({
      snapshot: before,
      request_digest: current.capture.request_digest,
      receipt: current.capture,
    });
    expect(current.store.captureHistoricalTerminalSynthesisAndRelease(current.captureInput)).toEqual(
      requiredValue(captureRead, 'Request-bound historical capture'),
    );
    expect(
      current.store.readHistoricalTerminalSynthesisCaptureForRequest({
        ...current.captureInput,
        actionId: '0'.repeat(64),
      }),
    ).toBeNull();
    expect(() =>
      current.db
        .transaction(() => current.store.readHistoricalTerminalSynthesisCaptureForRequest(current.captureInput))
        .deferred(),
    ).toThrow('nested historical synthesis custody read forbidden');
    expect(() =>
      current.store.readHistoricalTerminalSynthesisCaptureForRequest({
        ...current.captureInput,
        bodyBytes: Buffer.from('changed historical body'),
      }),
    ).toThrow('historical synthesis custody exact retry differs');
    expect(current.store.readHostStateSnapshot(current.identity)).toEqual(before);
    expect(current.store.readWorkSessionJournal(current.identity)).toEqual(journalBefore);
    expect(current.store.readTerminalHostStateSnapshot(current.identity, releasedFence)).toEqual(before);
    expect(() => current.store.readTerminalHostStateSnapshot(current.identity, null)).toThrow(
      'terminal maintenance snapshot drift',
    );
    expect(() =>
      current.db
        .transaction(() => current.store.readTerminalHostStateSnapshot(current.identity, releasedFence))
        .deferred(),
    ).toThrow('nested terminal host inspection forbidden');
    expect(current.store.readFailedPrewriterRecoveryReceipt(current.identity, 1)).toBeNull();
    expect(() => current.store.readFailedPrewriterRecoveryReceipt(current.identity, 0)).toThrow(
      'failed prewriter recovery inspection requires a valid nonnested attempt',
    );
    expect(current.store.readCompletedSourceReportRecoveryReceipt(current.identity, 1)).toBeNull();
    expect(() => current.store.readCompletedSourceReportRecoveryReceipt(current.identity, 0)).toThrow(
      'completed Source report recovery receipt inspection identity invalid',
    );
    expect(() => current.store.readCompletedSourceReportRecoveryState(current.identity, 1)).toThrow(
      'Host, Journal or original Source continuation is missing',
    );
    expect(() => current.store.readCompletedSourceReportRecoveryState(current.identity, 0)).toThrow(
      'completed Source report recovery state inspection identity invalid',
    );
    expect(current.store.readInitialSourceContinuationReceipt(current.identity, 1)).toBeNull();
    expect(current.store.readInitialSourceFrontierCodeRebindReceipt(current.identity, 1, 'a'.repeat(64))).toBeNull();
    expect(current.store.readDeliveredWorkContinuationReceipt(current.identity, 1)).toBeNull();
    expect(current.store.readQualifiedRuntimeCodeContinuations(current.identity, 1)).toEqual([]);
    const terminal = journalBefore.state.items[0];

    if (!terminal?.issue_id) throw new Error('Expected the genuine fixture terminal action identity.');
    expect(
      current.store.findArchivedReportedObservation(current.identity.work_id, 1, {
        action_id: terminal.request.action_id,
        issue_id: terminal.issue_id,
      }),
    ).toBeNull();
    expect(() => current.store.assertMaintenancePlanningAuthority(releasedFence.binding)).toThrow(
      'trusted maintenance planning and release verifiers required',
    );
    expect(current.store.readHostStateSnapshot(current.identity)).toEqual(before);
    expect(current.store.readWorkSessionJournal(current.identity)).toEqual(journalBefore);
    expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toBeNull();
    await Promise.resolve(
      expect(
        current.store.continueDeliveredWork({
          ...request,
          expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 },
        }),
      ).rejects.toThrow(
        'original known-terminal work, captured body, owner or current review action changed; denied at creation without any CAS write',
      ),
    );
    expect(current.store.readHostStateSnapshot(current.identity)).toEqual(before);
    expect(current.store.readWorkSessionJournal(current.identity)).toEqual(journalBefore);
    expect(
      current.db.query("SELECT name FROM sqlite_master WHERE name='agent_host_delivered_work_continuation'").get(),
    ).toBeNull();
    const result = await current.store.continueDeliveredWork(request);
    const after = presentSnapshot(result.snapshot);
    const journalAfter = current.store.readWorkSessionJournal(current.identity);

    if (!journalAfter) throw new Error('Expected the continued Journal.');
    expect(result.status).toBe('continued');
    expect(result.action).toEqual(request.action);
    expect(after.workVersion.revision).toBe(before.workVersion.revision + 1);
    expect(after.ledgerVersion.revision).toBe(before.ledgerVersion.revision + 1);
    expect(journalAfter.version.revision).toBe(journalBefore.version.revision + 1);
    expect(after.work.binding).toMatchObject({
      lifecycle_work_id: current.identity.work_id,
      config_digest: request.targetConfigDigest,
      work_source_revision: request.currentSourceScope.digest,
      runtime_code_digest: request.targetRuntimeCodeDigest,
      runtime_source_revision: request.targetRuntimeCodeDigest,
      schema_digest: request.targetSchemaDigest,
    });
    expect(after.work.execution.status).toBe('active');
    expect(after.work.lifecycle.source_revision).toBe(request.currentSourceScope.digest);
    expect(after.work.lifecycle.references).toEqual(
      before.work.lifecycle.references.map((reference) => ({
        ...reference,
        source_revision: request.currentSourceScope.digest,
        disposition: 'retired',
      })),
    );
    expect(readFileSync(scopeFile, 'utf8')).toBe(scopeBytes);
    expect(after.work.execution.assignment_attempts).toEqual(before.work.execution.assignment_attempts);
    expect(after.work.lease?.thread_id).toBe(current.threadId);
    expect(result.receipt).toMatchObject({
      prior_work: before.work,
      prior_ledger: before.ledger,
      prior_journal: journalBefore.state,
      historical_capture: current.capture,
      rights_granted: false,
      accepted_result: false,
      runtime_acceptance: false,
    });
    expect(journalAfter.state.source_scope).toEqual(request.currentSourceScope);
    expect(journalBefore.state.items).toHaveLength(1);
    expect(journalAfter.state.completed).toEqual([
      ...journalBefore.state.completed,
      { step_id: journalBefore.state.step_id, items: journalBefore.state.items },
    ]);
    expect(journalAfter.state.items).toHaveLength(1);
    expect(journalAfter.state.items[0]).toMatchObject({
      request: request.action.request,
      issue_id: null,
      observation: null,
    });
    const lookup = current.store.readDeliveredWorkContinuation(current.identity, 1);

    if (!lookup) throw new Error('Expected the persisted Host continuation lookup.');
    expect(lookup.receipt).toEqual(result.receipt);
    const beforeReceiptRead = readFixtureHostRows(current.db);
    const receiptRead = current.store.readDeliveredWorkContinuationReceipt(current.identity, 1);
    expect(receiptRead).toEqual(result.receipt);
    expect(Object.isFrozen(receiptRead)).toBe(true);
    expect(readFixtureHostRows(current.db)).toEqual(beforeReceiptRead);
    expect(lookup.snapshot).toEqual(after);
    expect(lookup.journal).toEqual({ state: journalAfter.state, version: journalAfter.version });
    expect(lookup.action_status).toBe('unissued');
    expect(lookup.item_statuses).toEqual(['unissued']);
    expect(lookup.items).toEqual(journalAfter.state.items);
    expect(Object.isFrozen(lookup)).toBe(true);

    const receiptRows = current.db.query<{ payload: string; digest: string }, []>(
      'SELECT payload,digest FROM agent_host_delivered_work_continuation',
    );

    const receiptRow = requiredValue(receiptRows.get(), 'Historical continuation original receipt row');
    const persistedRows = readFixtureHostRows(current.db);

    const absentAttempt = await rejectionReason(
      current.store.continueDeliveredWork({
        ...request,
        attempt: 2,
        expectedWork: after.workVersion,
        expectedLedger: after.ledgerVersion,
        expectedJournal: journalAfter.version,
      }),
    );

    expect(() => {
      throw absentAttempt;
    }).toThrow(
      'original known-terminal work, captured body, owner or current review action changed; denied at creation without any CAS write',
    );
    expect(readFixtureHostRows(current.db)).toEqual(persistedRows);
    expect(receiptRows.get()).toEqual(receiptRow);
    expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toEqual(lookup);
    const retry = await current.store.continueDeliveredWork(request);
    expect(retry).toEqual({ ...result, status: 'already_continued', action: null });
    expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toEqual(lookup);
    expect(current.store.readHostStateSnapshot(current.identity)).toEqual(after);
    expect(current.store.readWorkSessionJournal(current.identity)).toEqual(journalAfter);
    expect(() => current.store.readHistoricalTerminalSynthesisCaptureForRequest(current.captureInput)).toThrow(
      'historical synthesis custody retry follows dependent Host or Journal write',
    );
    expect(() => current.store.readTerminalHostStateSnapshot(current.identity, releasedFence)).toThrow(
      'terminal host inspection requires suspended closed ownership',
    );
    expect(current.store.readFailedPrewriterRecoveryReceipt(current.identity, 1)).toBeNull();
    expect(current.store.readCompletedSourceReportRecoveryReceipt(current.identity, 1)).toBeNull();
    expect(
      current.db
        .query<{ count: number }, []>('SELECT count(*) AS count FROM agent_host_delivered_work_continuation')
        .get()?.count,
    ).toBe(1);
    const peer = requiredValue(current.peer, 'Historical continuation disjoint peer');
    const peerAfter = presentSnapshot(current.store.readHostStateSnapshot(peer.identity));
    expect(peer.ticket.status).toBe('active');
    expect(peer.ticket.exclusive_resources).toEqual(['execution:' + peer.identity.work_id]);
    expect(peer.claim.status).toBe('active');
    expect(peer.claim.resources).toEqual(peer.ticket.exclusive_resources);
    expect(peerAfter.work).toEqual(requiredValue(peer.snapshot.work, 'Original disjoint peer Work'));
    expect(peerAfter.workVersion).toEqual(requiredValue(peer.snapshot.workVersion, 'Original disjoint peer version'));
    expect(peerAfter.ledger.tickets.find((item) => item.ticket_id === peer.ticket.ticket_id)).toEqual(peer.ticket);
    expect(peerAfter.ledger.claims.filter((item) => item.ticket_id === peer.ticket.ticket_id)).toEqual([peer.claim]);

    const journalRow = requiredValue(
      current.db
        .query<RevisionPayloadDigestSqlRow, [string, string]>(
          'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .get(current.workspaceId, current.identity.work_id),
      'historical continuation Journal beforeimage',
    );

    const reviewItem = firstOf(journalAfter.state.items, 'historical continuation review item');
    const issuedItem = { ...reviewItem, issue_id: '71e62a38-b44b-470e-b732-81cefbaf983a' };
    const summary = 'Controlled historical review fixture; no executor effect.';

    const reportedItem = {
      ...issuedItem,
      observation: parseSessionBridgeObservation({
        schema: 'VidaSessionObservation/v1',
        action_id: issuedItem.request.action_id,
        issue_id: issuedItem.issue_id,
        agent_id: 'fixture:historical-reviewer',
        tool_call_ref: 'fixture:cooperative-historical-result',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['fixture:historical-review-evidence'],
      }),
    };

    const originalReportDigest = reportedItem.observation.output_digest;
    const changedReportDigest = (originalReportDigest.startsWith('0') ? '1' : '0') + originalReportDigest.slice(1);

    for (const variant of [
      { item: issuedItem, status: 'issued' },
      { item: reportedItem, status: 'reported' },
    ] as const) {
      const journal = { ...journalAfter.state, items: [variant.item] };
      withFrontierJournalFixture(current, journalRow, journal, (version) => {
        const controlledRows = readFixtureHostRows(current.db);

        const observed = requiredValue(
          current.store.readDeliveredWorkContinuation(current.identity, 1),
          'controlled historical lookup',
        );

        expect(observed).toEqual({
          ...lookup,
          journal: { state: journal, version },
          item: variant.item,
          items: [variant.item],
          item_statuses: [variant.status],
          action_status: variant.status,
        });
        expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toEqual(observed);
        expect(readFixtureHostRows(current.db)).toEqual(controlledRows);
        expect(receiptRows.get()).toEqual(receiptRow);
      });
      expect(readFixtureHostRows(current.db)).toEqual(persistedRows);
      expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toEqual(lookup);
    }

    for (const item of [
      { ...issuedItem, issue_id: '' },
      { ...reportedItem, observation: { ...reportedItem.observation, action_id: '0'.repeat(64) } },
      {
        ...reportedItem,
        observation: { ...reportedItem.observation, issue_id: '1727e065-c8d6-4db1-b942-7d22388e7954' },
      },
      { ...reportedItem, observation: { ...reportedItem.observation, output_digest: changedReportDigest } },
    ]) {
      withFrontierJournalFixture(current, journalRow, { ...journalAfter.state, items: [item] }, () => {
        const controlledRows = readFixtureHostRows(current.db);
        expect(() => current.store.readDeliveredWorkContinuation(current.identity, 1)).toThrow(
          'delivered-work continuation review issuance is malformed',
        );
        expect(current.db.inTransaction).toBe(false);
        expect(readFixtureHostRows(current.db)).toEqual(controlledRows);
        expect(receiptRows.get()).toEqual(receiptRow);
      });
      expect(readFixtureHostRows(current.db)).toEqual(persistedRows);
      expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toEqual(lookup);
    }

    expect(await current.store.continueDeliveredWork(request)).toEqual(retry);
    expect(
      current.db.query('UPDATE agent_host_delivered_work_continuation SET digest=?').run('0'.repeat(64)).changes,
    ).toBe(1);
    let repairFailure: { error: unknown } | undefined;

    try {
      const inspection = current.store.inspectDeliveredWorkContinuationRepair(
        current.identity,
        1,
        current.capture.action_id,
      );

      expect(inspection.row).toEqual({
        payload: receiptRow.payload,
        before_digest: '0'.repeat(64),
        after_digest: receiptRow.digest,
      });
      expect(inspection.work).toEqual(after.work);
      expect(inspection.ledger).toEqual(after.ledger);
      expect(inspection.journal.state).toEqual(journalAfter.state);
      expect(inspection.journal.revision).toBe(journalAfter.version.revision);
      expect(inspection.journal.digest).toBe(journalAfter.version.digest);
      expect(readFixtureHostRows(current.db)).toEqual(persistedRows);
      expect(
        current.store.inspectDeliveredWorkContinuationRepair(current.identity, 1, current.capture.action_id),
      ).toEqual(inspection);
      expect(current.db.query('SELECT payload,digest FROM agent_host_delivered_work_continuation').get()).toEqual({
        payload: receiptRow.payload,
        digest: '0'.repeat(64),
      });
    } catch (error) {
      repairFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            expect(
              current.db.query('UPDATE agent_host_delivered_work_continuation SET digest=?').run(receiptRow.digest)
                .changes,
            ).toBe(1);
          },
        ],
        repairFailure,
      );
    }

    expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toEqual(lookup);
    expect(readFixtureHostRows(current.db)).toEqual(persistedRows);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          // closeDatabase removes the handle from the shared cleanup registry; keep its admission check here.
          try {
            if (f && hasUnresolvedFixtureOperations(f.db)) retain();
          } catch (error) {
            retain();
            throw error;
          }
        },
        () => {
          try {
            f?.closeDatabase();
          } catch (error) {
            retain();
            throw error;
          }
        },
        () => {
          if (!completed || performance.now() >= deadline) retain();
          cleanupContinuationFixtures();
        },
      ],
      primaryFailure,
    );
  }
};

export { retainContinuation };
