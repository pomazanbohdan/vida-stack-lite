import { expect } from 'bun:test';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  atIndex,
  clone,
  commitHostState,
  firstClaim,
  firstTicket,
  fixture,
  frozenContour,
  governanceRows,
  identity,
  maintenanceBinding,
  maintenanceStore,
  next,
  quiesceImportedState,
  readPresentSnapshot,
  reconciliationBinding,
  type HostStateSqlRow,
  type SqliteNameRow,
} from './host-state-test-shared.ts';
import { hostFixture, database, store } from './host-state-current-v1-context.ts';

export function checkBatchDecision(
  decision: 'accepted' | 'feedback' | 'rejected',
  invalidContour: 'empty' | 'missing',
) {
  hostFixture.setPreserveHostFixtureRoot('case failed or timed out');
  const deadline = performance.now() + 5_000;

  const rows = () => ({
    host: database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all(),
    journalSchema: database
      .query<SqliteNameRow, []>("SELECT name FROM sqlite_master WHERE name='agent_host_mastra_session_ledger'")
      .all(),
  });

  const initial = commitHostState(fixture());
  const ready = next(initial);
  ready.nextWork.lease = null;
  firstTicket(ready.nextLedger).status = 'ready_for_handoff';
  const readySaved = commitHostState(ready);

  const emptyFreeze = next(readySaved);
  const { contour_digest: _emptyDigest, ...emptyContour } = frozenContour(emptyFreeze.nextLedger);
  emptyContour.ticket_ids = [];
  emptyContour.work_ids = [];

  if (invalidContour === 'empty')
    emptyFreeze.nextLedger.contours.push({ ...emptyContour, contour_digest: canonicalJsonDigest(emptyContour) });
  emptyFreeze.nextLedger.open_generation++;
  const readyRows = rows();
  expect(readyRows.journalSchema).toEqual([]);
  const readyGovernance = governanceRows();
  expect(() => commitHostState(emptyFreeze)).toThrow('open generation requires one frozen prior-generation contour');
  expect(rows()).toEqual(readyRows);
  expect(governanceRows()).toEqual(readyGovernance);
  expect(database.inTransaction).toBe(false);
  expect(store.readHostStateSnapshot(identity)).toEqual(readySaved);

  const freeze = next(readySaved);
  const contour = frozenContour(freeze.nextLedger);
  freeze.nextLedger.contours.push(contour);
  freeze.nextLedger.open_generation++;
  const frozen = commitHostState(freeze);

  const batch = {
    schema: 'ReleaseBatch/v1',
    batch_id: 'batch-work',
    contour_id: contour.contour_id,
    generation: contour.generation,
    work_ids: [...contour.work_ids],
    operations: [{ order: 1, source: 'src/task.ts', destination: 'target/task.ts', operation: 'copy' }],
    do_not_deploy: [],
    post_deployment_checks: [
      { id: 'check-1', step: 'Run the task.', expected: 'The task succeeds.', ac_refs: ['AC-1'] },
    ],
    status: 'ready_for_user_testing',
    created_at: '2026-09-18T00:02:00.000Z',
  };

  const withoutAssurance = next(frozen);
  withoutAssurance.nextLedger.batches.push(batch);
  expect(() => commitHostState(withoutAssurance)).toThrow(/requires contour assurance/);

  const assurance = next(frozen);
  assurance.nextLedger.operations.push({
    schema: 'CoordinationOperation/v1',
    operation_id: 'assurance-work',
    kind: 'contour_assurance',
    contour_id: contour.contour_id,
    contour_digest: contour.contour_digest,
    integration_work_id: identity.work_id,
    test_receipts: ['test-receipt'],
    review_receipt_ids: ['review-1', 'review-2', 'review-3'],
    reverse_receipt_ids: ['reverse-1', 'reverse-2', 'reverse-3'],
    from_ledger_revision: frozen.ledger.revision,
    to_ledger_revision: frozen.ledger.revision + 1,
    created_at: '2026-09-18T00:03:00.000Z',
  });
  const assured = commitHostState(assurance);
  const directAccepted = next(assured);
  directAccepted.nextLedger.batches.push({
    ...batch,
    status: 'accepted',
    decision_pointer: '.agent/decisions/direct-batch.json',
  });
  firstTicket(directAccepted.nextLedger).status = 'released';
  firstTicket(directAccepted.nextLedger).active_resources = [];
  firstTicket(directAccepted.nextLedger).expires_at = null;
  firstClaim(directAccepted.nextLedger).status = 'released';
  firstClaim(directAccepted.nextLedger).resources = [];
  expect(() => commitHostState(directAccepted)).toThrow(/history transition invalid/);
  const build = next(assured);
  build.nextLedger.batches.push(batch);
  const built = commitHostState(build);
  const journalBefore = rows().journalSchema;
  expect(journalBefore).toEqual([]);
  const governanceBefore = governanceRows();
  const preserved = commitHostState(next(built));
  expect(preserved.ledger.batches).toEqual(built.ledger.batches);
  expect(preserved.ledger.tickets).toEqual(built.ledger.tickets);
  expect(preserved.ledger.claims).toEqual(built.ledger.claims);
  expect(preserved.work.lease).toBeNull();
  expect(rows().journalSchema).toEqual(journalBefore);
  expect(governanceRows()).toEqual(governanceBefore);

  const inconsistent = next(preserved);
  const inconsistentBatch = atIndex(inconsistent.nextLedger.batches, 0, 'inconsistent batch fixture');
  inconsistentBatch.status = decision;
  inconsistentBatch.decision_pointer = '.agent/decisions/batch-work.json';
  const rowsBefore = rows();
  expect(() => commitHostState(inconsistent)).toThrow(
    decision === 'accepted' ? 'atomically release contour tickets' : 'atomically queue contour tickets',
  );
  expect(rows()).toEqual(rowsBefore);
  expect(governanceRows()).toEqual(governanceBefore);

  const decide = next(preserved);
  const decisionBatch = atIndex(decide.nextLedger.batches, 0, 'batch decision fixture');
  decisionBatch.status = decision;
  decisionBatch.decision_pointer = '.agent/decisions/batch-work.json';
  firstTicket(decide.nextLedger).status = decision === 'accepted' ? 'released' : 'queued';
  firstTicket(decide.nextLedger).active_resources = [];
  firstTicket(decide.nextLedger).blocked_resources =
    decision === 'accepted' ? [] : [...firstTicket(decide.nextLedger).exclusive_resources];
  firstTicket(decide.nextLedger).expires_at = null;
  firstClaim(decide.nextLedger).status = 'released';
  firstClaim(decide.nextLedger).resources = [];
  const decided = commitHostState(decide);
  expect(decided.work).toEqual(decide.nextWork);
  expect(decided.ledger).toEqual(decide.nextLedger);
  expect(atIndex(decided.ledger.batches, 0, 'committed batch').status).toBe(decision);
  expect(rows().journalSchema).toEqual(journalBefore);
  expect(governanceRows()).toEqual(governanceBefore);
  const decidedRows = rows();
  expect(() => commitHostState(decide)).toThrow('state compare-and-swap conflict');
  expect(rows()).toEqual(decidedRows);
  expect(governanceRows()).toEqual(governanceBefore);
  expect(store.readHostStateSnapshot(identity)).toEqual(decided);

  if (performance.now() >= deadline) throw new Error('Host batch decision fixture exceeded its case deadline');
  hostFixture.setPreserveHostFixtureRoot(false);
}

export const batchCases = {
  'accepts a same-ticket retired claim in an owned scope rebind'() {
    const saved = commitHostState(fixture());
    const input = next(saved);
    input.nextLedger.claims.push({
      ...clone(firstClaim(input.nextLedger)),
      claim_id: 'claim-retired-same-ticket',
      status: 'recovered',
    });
    firstTicket(input.nextLedger).claim_ids.push('claim-retired-same-ticket');
    input.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-retired-same-ticket',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-work',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: ['file:src/task.ts'],
      retired_claim_ids: ['claim-retired-same-ticket'],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: saved.ledger.revision,
      to_ledger_revision: input.nextLedger.revision,
      created_at: '2026-09-18T00:01:00.000Z',
    });
    const rebound = commitHostState(input);
    expect(atIndex(rebound.ledger.rebinds, 0, 'committed same-ticket rebind').retired_claim_ids).toEqual([
      'claim-retired-same-ticket',
    ]);
  },
  async 'rejects a rebind that retires a claim from an unrelated ticket'() {
    const first = fixture();
    first.nextWork.revision = 7;
    first.nextWork.lifecycle.revision = 7;
    first.nextLedger.revision = 9;
    const second = fixture('other', 'file:src/other.ts');
    second.nextWork.revision = 3;
    second.nextWork.lifecycle.revision = 3;
    const ledger = clone(first.nextLedger);
    ledger.next_sequence = 3;
    ledger.tickets.push({ ...clone(firstTicket(second.nextLedger)), sequence: 2 });
    ledger.claims.push(...clone(second.nextLedger.claims));
    quiesceImportedState([first.nextWork, second.nextWork], ledger);

    const binding = {
      ...reconciliationBinding({ workVersion: { revision: 7, digest: canonicalJsonDigest(first.nextWork) } }),
      work: [
        {
          identity: { ...identity, work_id: 'other' },
          version: { revision: 3, digest: canonicalJsonDigest(second.nextWork) },
        },
        { identity, version: { revision: 7, digest: canonicalJsonDigest(first.nextWork) } },
      ],
    };

    hostFixture.setStore(maintenanceStore());
    const fence = store.acquireMaintenanceFence(maintenanceBinding());
    store.importReconciledHostState([first.nextWork, second.nextWork], ledger, binding, fence);
    await store.releaseMaintenanceFence(fence);
    const saved = readPresentSnapshot(store, identity);
    const input = next(saved);
    input.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-unrelated-retired-claim',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-work',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: ['file:src/task.ts'],
      retired_claim_ids: ['claim-other'],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: saved.ledger.revision,
      to_ledger_revision: input.nextLedger.revision,
      created_at: '2026-09-18T00:01:00.000Z',
    });
    expect(() => commitHostState(input)).toThrow(/rebind binding invalid/);
  },
};
