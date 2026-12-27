import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import {
  continuationFixture,
  continuationFixtureRepositoryRoot,
  continuationRequestFor,
  cleanupContinuationFixtures,
  retainContinuationFixtureRoot,
} from './delivered-work-continuation-fixture.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  attemptRequest,
  commitHostState,
  firstOf,
  fixture,
  identity,
  presentSnapshot,
  readFixtureHostRows,
  readPresentSnapshot,
  requiredValue,
  withCompletedFixtureCleanup,
  type SqliteNameRow,
} from './host-state-test-shared.ts';
import { capturedPendingActivation } from './captured-research-fixture.ts';
import { withContinuationCleanup } from './host-state-continuation-case.ts';
import { store, database } from './host-case-context.ts';

function pendingState(f: Awaited<ReturnType<typeof continuationFixture>>) {
  const rows = readFixtureHostRows(f.db);
  const journal = f.store.readWorkSessionJournal(f.identity);

  return () => {
    expect(readFixtureHostRows(f.db)).toEqual(rows);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
  };
}

const detachedRefs = async () => {
  await withContinuationCleanup(async (root) => {
    const f = await continuationFixture({
      root,
      capturedPending: true,
      journalItemsBeforeCapture: (items) => {
        const item = firstOf(items, 'Captured pending activation item');

        return [{ ...item, research_activation: capturedPendingActivation(item) }];
      },
    });

    const before = requiredValue(f.store.readWorkSessionJournal(f.identity), 'Captured pending Journal');
    expect(before.state.items).toHaveLength(1);
    expect(before.state.items[0]).toMatchObject({
      issue_id: f.capture.issue_id,
      observation: null,
      request: { action_id: f.capture.action_id, stage_id: 'synthesize_task' },
    });
    const request = continuationRequestFor(f);
    const rows = readFixtureHostRows(f.db);
    await expectRejection(f.store.continueDeliveredWork(request), /captured research predecessor set is not exact/);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(before);
    expect(readFixtureHostRows(f.db)).toEqual(rows);
    expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 1)).toBeNull();
    expect(f.db.inTransaction).toBe(false);
  });
};

const pendingSynthesis = async (
  variant:
    | 'wrong-issue'
    | 'wrong-stage'
    | 'absent-activation'
    | 'foreign-activation'
    | 'unissued-sibling'
    | 'pending-sibling',
) => {
  await withContinuationCleanup(async (root) => {
    const f = await continuationFixture({
      root,
      capturedPending: true,
      journalItemsBeforeCapture: (items) => {
        const item = firstOf(items, 'Captured pending fixture item');

        if (variant === 'absent-activation') return items;

        if (variant === 'wrong-issue') return [{ ...item, issue_id: '22222222-2222-4222-8222-222222222222' }];

        if (variant === 'wrong-stage') return [{ ...item, request: { ...item.request, stage_id: 'synthesize' } }];

        if (variant === 'foreign-activation') {
          const activation = capturedPendingActivation(item);
          const { digest: _digest, ...original } = activation.plan;
          const plan = { ...original, binding: { ...original.binding, work_id: 'foreign-work' } };

          return [
            { ...item, research_activation: { ...activation, plan: { ...plan, digest: canonicalJsonDigest(plan) } } },
          ];
        }

        return [
          item,
          {
            ...item,
            request: { ...item.request, action_id: '9'.repeat(64) },
            issue_id: variant === 'pending-sibling' ? '22222222-2222-4222-8222-222222222222' : null,
          },
        ];
      },
    });

    const request = continuationRequestFor(f);
    const expectUnchanged = pendingState(f);
    const capture = f.store.readHistoricalTerminalSynthesisCapture(f.identity, 1, f.capture.action_id);
    await expectRejection(f.store.continueDeliveredWork(request), /unresolved outcome/);
    expectUnchanged();
    expect(f.store.readHistoricalTerminalSynthesisCapture(f.identity, 1, f.capture.action_id)).toEqual(capture);
    expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toBeNull();
    expect(f.db.inTransaction).toBe(false);
  });
};

const normalizedResearch = async () => {
  await withContinuationCleanup(async (root) => {
    const f = await continuationFixture({
      root,
      capturedPending: true,
      journalItemsBeforeCapture: (items) => {
        const item = firstOf(items, 'A1 captured pending normalization item');
        const issueId = requiredValue(item.issue_id, 'A1 captured pending normalization issue');

        const body = {
          schema: 'ObservedResearchRecordPlan/v1' as const,
          binding: {
            work_id: 'work-1',
            attempt: 1,
            run_id: item.request.run_id,
            action_id: item.request.action_id,
            issue_id: issueId,
            scope_id: 'scope-fixture',
            scope_digest: item.request.scope_digest,
            source_revision: item.request.scope_digest,
            source_scope_digest: item.request.scope_digest,
            config_digest: item.request.config_digest,
            maintenance_generation: 1,
            lease_ticket_id: 'ticket-original',
            lease_thread_id: 'fixture-thread',
            lease_generation: 1,
          },
          observation_digest: 'a'.repeat(64),
          result_digest: 'b'.repeat(64),
          record_path: 'research/result.research.json',
          record_pre_sha256: null,
          record_sha256: 'c'.repeat(64),
          changelog_path: 'research/CHANGELOG.jsonl',
          changelog_pre_sha256: null,
          changelog_sha256: 'd'.repeat(64),
          before_digest: null,
        };

        return [
          {
            ...item,
            research_activation: capturedPendingActivation(item),
            research_normalization: { ...body, digest: canonicalJsonDigest(body) },
          },
        ];
      },
    });

    const expectUnchanged = pendingState(f);
    await expectRejection(
      f.store.continueDeliveredWork(continuationRequestFor(f)),
      /unresolved outcome and cannot be reissued; denied at creation without any CAS write/,
    );
    expectUnchanged();
    expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 1)).toBeNull();
    expect(f.db.inTransaction).toBe(false);
  });
};

const historicalRelease = async () => {
  const deadline = performance.now() + 5_000;
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'delivered-work-continuation-'));
  let configRoot: string | undefined;
  await withCompletedFixtureCleanup(
    async (markCompleted) => {
      configRoot = continuationFixtureRepositoryRoot();
      const current = await continuationFixture({ root: fixtureRoot, queued: true });
      const before = presentSnapshot(current.store.readHostStateSnapshot(current.identity));
      const queued = before.ledger.tickets.filter((ticket) => ticket.status === 'queued');
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({
        work_id: current.identity.work_id,
        thread_id: current.threadId,
        generation: before.ledger.open_generation,
        source_revision: before.work.binding.work_source_revision,
        claim_ids: [],
        active_resources: [],
        exclusive_resources: ['execution:' + current.identity.work_id],
      });
      expect(before.ledger.claims.filter((claim) => claim.ticket_id === queued[0]?.ticket_id)).toEqual([]);
      expect(before.work.lease).toBeNull();
      expect(before.work.execution.status).toBe('suspended');
      expect(current.store.captureHistoricalTerminalSynthesisAndRelease(current.captureInput)).toEqual({
        snapshot: before,
        request_digest: current.capture.request_digest,
        receipt: current.capture,
      });
      const journal = current.store.readWorkSessionJournal(current.identity);
      const rowsBefore = readFixtureHostRows(current.db);
      const captured = current.db.query('SELECT payload,digest FROM agent_host_historical_terminal_synthesis_capture');
      const captureBefore = captured.all();
      await expectRejection(current.store.continueDeliveredWork(continuationRequestFor(current)), /FIFO/);
      expect(readFixtureHostRows(current.db)).toEqual(rowsBefore);
      expect(captured.all()).toEqual(captureBefore);
      expect(current.store.readHostStateSnapshot(current.identity)).toEqual(before);
      expect(current.store.readWorkSessionJournal(current.identity)).toEqual(journal);
      expect(current.store.readDeliveredWorkContinuation(current.identity, 1)).toBeNull();
      expect(performance.now()).toBeLessThan(deadline);
      markCompleted();
    },
    (completed) => [
      () => {
        if (!completed() || performance.now() >= deadline) {
          retainContinuationFixtureRoot(fixtureRoot);

          if (configRoot) retainContinuationFixtureRoot(configRoot);
        }

        cleanupContinuationFixtures();
      },
    ],
  );
};

const terminalOwnership = () => {
  const initial = commitHostState(fixture());
  const initialLease = initial.work.lease;

  if (!initialLease) throw new Error('initial Host fixture lease is missing');

  const reconcile = () =>
    store.reconcileCompletedSourceOwnership({
      identity,
      nativeSessionHandle: initialLease.thread_id,
      verifyCurrent() {},
    });

  expect(store.readWorkSessionJournal(identity)).toBeNull();
  expect(reconcile()).toEqual(initial);
  expect(
    database
      .query<SqliteNameRow, []>("SELECT name FROM sqlite_master WHERE name='agent_host_mastra_session_ledger'")
      .get(),
  ).toBeNull();
  const claimed = store.claimWorkflowAttempt(attemptRequest(initial));
  const inflight = readPresentSnapshot(store, identity);
  expect(reconcile).toThrow(/journal missing for retained host effects/);
  expect(store.readHostStateSnapshot(identity)).toEqual(inflight);
  database.exec(
    'CREATE TABLE agent_host_mastra_session_ledger(workspace_id TEXT,work_id TEXT,attempt INTEGER,revision INTEGER,payload TEXT,digest TEXT)',
  );
  expect(reconcile).toThrow(/journal missing for retained host effects/);
  store.markWorkflowAttemptUncertain(claimed);
  const unknown = readPresentSnapshot(store, identity);
  expect(reconcile).toThrow(/journal missing for retained host effects/);
  expect(store.readHostStateSnapshot(identity)).toEqual(unknown);
};

// Unit host verifier fixture, not a production provider attestation adapter.

export { detachedRefs, pendingSynthesis, normalizedResearch, historicalRelease, terminalOwnership };
