import { describe, expect, spyOn, test } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { workMigrationId } from '../../src/host-state.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';
import {
  approvalBinding,
  attemptRequest,
  clone,
  commitHostState,
  commitHostStateOn,
  databasePath,
  fixture,
  firstOf,
  firstTicket,
  identity,
  includeExistingLedger,
  maintenanceBinding,
  maintenanceStore,
  next,
  operationKey,
  quiesceImportedState,
  readPresentSnapshot,
  reconciliationBinding,
  reopenStore,
  requestDigest,
  requiredValue,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { registerHostStateFixture } from '../helpers/host-state-fixture.ts';
import {
  withCompetingLedgerWriter,
  withDispositionHistory,
  withReleasedTicketHistory,
  writeFixtureLedger,
} from '../helpers/ledger-rollover-fixture.ts';
import { hostStateRowsByWorkspace } from '../helpers/session-ledger-readers.ts';

const suite = registerHostStateFixture();

const resultDigest = '8'.repeat(64);

describe('host-owned reconciliation rollback gate', () => {
  test('reconciliation imports and replays a valid Ledger beyond the ordinary JSON node budget', async () => {
    const { nextWork, nextLedger: seed } = fixture();
    const full = withReleasedTicketHistory(seed, 1);
    const contour_keys = Array.from({ length: 4088 }, (_, index) => String(index).padStart(2048, 'x'));
    const tickets = [full.tickets[0]!, { ...full.tickets[1]!, contour_keys }];

    expect(() => commitHostState({ ...fixture(), nextLedger: { ...full, tickets } })).toThrow(/release byte capacity/);
    const denied = suite.store.readHostStateSnapshot(identity);
    expect(denied.ledger).toBeNull();
    expect(denied.work).toBeNull();

    quiesceImportedState([nextWork], seed);
    const nextLedger = withReleasedTicketHistory(seed);

    expect(() => canonicalJson(nextLedger)).toThrow(/node budget/);

    const binding = reconciliationBinding({
      workVersion: { revision: nextWork.revision, digest: canonicalJsonDigest(nextWork) },
    });

    suite.store = maintenanceStore();
    const fence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    const queued = withReleasedTicketHistory(seed, 1);
    const ticket = queued.tickets[1]!;

    const crowded = {
      ...queued,
      tickets: [
        queued.tickets[0]!,
        { ...ticket, status: 'queued' as const, blocked_resources: ticket.exclusive_resources, contour_keys },
      ],
    };

    expect(() => suite.store.importReconciledHostState([nextWork], crowded, binding, fence)).toThrow(
      /release byte capacity/,
    );
    const apply = () => suite.store.importReconciledHostState([nextWork], nextLedger, binding, fence);
    const gate = apply();
    expect(gate.status).toBe('open');
    expect(apply()).toEqual(gate);
    await suite.store.releaseMaintenanceFence(fence);
    const restored = readPresentSnapshot(suite.store, identity).ledger;
    expect(restored).toEqual(nextLedger);
    expect(Object.isFrozen(restored.tickets[0])).toBe(true);
  });

  test('imports a reconciled current-v1 revision and its gate in one transaction', async () => {
    const seed = fixture();
    seed.nextWork.revision = 7;
    seed.nextWork.lifecycle.revision = 7;
    seed.nextLedger.revision = 9;
    expect(() => commitHostState(seed)).toThrow(/advance exactly once/);
    quiesceImportedState([seed.nextWork], seed.nextLedger);

    const binding = reconciliationBinding({
      workVersion: { revision: 7, digest: canonicalJsonDigest(seed.nextWork) },
    });

    suite.store = maintenanceStore();
    const fence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    const gate = suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence);
    expect(gate.status).toBe('open');
    expect(suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toEqual(gate);
    reopenStore();
    suite.store = maintenanceStore();
    expect(suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toEqual(gate);
    expect(() =>
      suite.store.importReconciledHostState(
        [seed.nextWork],
        seed.nextLedger,
        {
          ...binding,
          manifest_digest: '6'.repeat(64),
        },
        fence,
      ),
    ).toThrow(/maintenance fence does not bind reconciliation gate/);
    suite.database
      .query<never, [string, string]>("UPDATE agent_host_state SET digest=? WHERE workspace_id=? AND kind='work'")
      .run('0'.repeat(64), workspace);
    expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toThrow();
    suite.database
      .query<never, [string, string]>("UPDATE agent_host_state SET digest=? WHERE workspace_id=? AND kind='work'")
      .run(canonicalJsonDigest(seed.nextWork), workspace);
    await suite.store.releaseMaintenanceFence(fence);
    expect(readPresentSnapshot(suite.store, identity).work).toEqual(seed.nextWork);
    expect(readPresentSnapshot(suite.store, identity).ledger).toEqual(seed.nextLedger);
    const updated = commitHostState(next());
    const secondFence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, secondFence)).toThrow(
      /already exists/,
    );
    await suite.store.releaseMaintenanceFence(secondFence);
    expect(
      requiredValue(suite.store.readReconciliationGate(), 'updated reconciliation gate').closed_work_version,
    ).toEqual(updated.workVersion);
    expect(() => suite.store.reserveReconciliationRestore(binding, undefined, 2)).toThrow(/closed/);
  });

  test('sorts multiple imported work versions by canonical identity before binding the gate', async () => {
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
    const firstIdentity = identity;
    const secondIdentity = { ...identity, work_id: 'other' };

    const migrationSource = {
      source_schema: 'WorkCheckpoint/v2',
      source_sha256: 'a'.repeat(64),
      source_work_id: secondIdentity.work_id,
      source_revision: second.nextWork.binding.work_source_revision,
      original_run_id: null,
    } satisfies Parameters<typeof workMigrationId>[0];

    second.nextWork.execution.run_id = null;
    second.nextWork.migration = {
      schema: 'WorkMigrationLineage/v1',
      ...migrationSource,
      continuation_run_id: null,
      migration_id: workMigrationId(migrationSource),
      rebind_status: 'pending',
      rebind_receipt: null,
    };

    const binding = {
      ...reconciliationBinding({ workVersion: { revision: 7, digest: canonicalJsonDigest(first.nextWork) } }),
      work: [
        { identity: secondIdentity, version: { revision: 3, digest: canonicalJsonDigest(second.nextWork) } },
        { identity: firstIdentity, version: { revision: 7, digest: canonicalJsonDigest(first.nextWork) } },
      ],
    };

    suite.store = maintenanceStore();
    const fence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    const gateRows = suite.database.query('SELECT * FROM agent_host_reconciliation ORDER BY workspace_id');
    const persistedBefore = { host: hostStateRowsByWorkspace(suite.database), gate: gateRows.all() };
    const staleBinding = clone(binding);
    const staleVersion = firstOf(staleBinding.work, 'imported Work version').version;
    staleVersion.digest = staleVersion.digest === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
    expect(() =>
      suite.store.importReconciledHostState([second.nextWork, first.nextWork], ledger, staleBinding, fence),
    ).toThrow('reconciliation gate does not bind the imported work versions');
    expect({ host: hostStateRowsByWorkspace(suite.database), gate: gateRows.all() }).toEqual(persistedBefore);
    expect(suite.database.inTransaction).toBe(false);
    const gate = suite.store.importReconciledHostState([first.nextWork, second.nextWork], ledger, binding, fence);
    expect(gate.binding.work.map((item) => item.identity.work_id)).toEqual(['other', 'work']);
    await suite.store.releaseMaintenanceFence(fence);
    expect(suite.store.readHostStateSnapshot(firstIdentity)).toMatchObject({ work: first.nextWork, ledger });
    expect(suite.store.readHostStateSnapshot(secondIdentity)).toMatchObject({ work: second.nextWork, ledger });
  });

  test('failed gate insert rolls back every imported row', async () => {
    const seed = fixture();
    seed.nextWork.revision = 7;
    seed.nextWork.lifecycle.revision = 7;
    quiesceImportedState([seed.nextWork], seed.nextLedger);

    const binding = reconciliationBinding({
      workVersion: { revision: 7, digest: canonicalJsonDigest(seed.nextWork) },
    });

    suite.database.exec(
      "CREATE TRIGGER deny_gate_import BEFORE INSERT ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected import failure'); END",
    );
    suite.store = maintenanceStore();
    const fence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toThrow(
      /injected import failure/,
    );
    await suite.store.releaseMaintenanceFence(fence);
    expect(suite.store.readHostStateSnapshot(identity)).toEqual({
      work: null,
      ledger: null,
      workVersion: null,
      ledgerVersion: null,
      maintenanceGeneration: 1,
    });
    expect(suite.store.readReconciliationGate()).toBeNull();
  });

  test('first paired work CAS closes the gate in the same durable transaction', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    const gate = suite.store.openReconciliationGate(binding);
    expect(suite.store.openReconciliationGate(binding)).toEqual(gate);
    expect(() => suite.store.openReconciliationGate({ ...binding, manifest_digest: '6'.repeat(64) })).toThrow();
    const updated = commitHostState(next(saved));
    expect(suite.store.readReconciliationGate()).toMatchObject({
      status: 'closed',
      closed_work_version: updated.workVersion,
      closed_ledger_version: updated.ledgerVersion,
    });
    reopenStore();
    expect(requiredValue(suite.store.readReconciliationGate(), 'closed reconciliation gate').status).toBe('closed');
    expect(() => suite.store.reserveReconciliationRestore(binding)).toThrow(/closed/);
  });

  test('opening the reconciliation gate requires quiescent governance', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    const operation = reserveRequiredOperation(suite.store, 'operations', operationKey, requestDigest);
    expect(operation).not.toBeNull();
    expect(() => suite.store.openReconciliationGate(binding)).toThrow(/governance is not quiescent/);
    expect(suite.store.readReconciliationGate()).toBeNull();
    suite.store.transitionOperation(operation, 'commit_unknown');
    expect(() => suite.store.openReconciliationGate(binding)).toThrow(/governance is not quiescent/);
    expect(suite.store.readReconciliationGate()).toBeNull();
    suite.store.transitionOperation(operation, 'applied', resultDigest);
    expect(suite.store.openReconciliationGate(binding).status).toBe('open');
  });

  test('replaying an open gate cannot bypass a newly reserved operation', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    const gate = suite.store.openReconciliationGate(binding);
    const operation = reserveRequiredOperation(suite.store, 'operations', operationKey, requestDigest);
    expect(() => suite.store.openReconciliationGate(binding)).toThrow(/governance is not quiescent/);
    expect(suite.store.readReconciliationGate()).toEqual(gate);
    suite.store.transitionOperation(operation, 'commit_unknown');
    suite.store.transitionOperation(operation, 'applied', resultDigest);
    const query = spyOn(suite.database, 'query');

    try {
      expect(suite.store.openReconciliationGate(binding)).toEqual(gate);
      const reads = query.mock.calls.filter(([sql]) => /FROM agent_host_state\b/.test(String(sql)));
      expect(reads).toHaveLength(1);
    } finally {
      query.mockRestore();
    }
  });

  test('opening the reconciliation gate rejects started and uncertain workflow attempts', () => {
    const saved = commitHostState(fixture());
    const attempt = suite.store.claimWorkflowAttempt(attemptRequest(saved));
    expect(() => suite.store.openReconciliationGate(reconciliationBinding(attempt))).toThrow(
      /workflow attempt is not quiescent/,
    );
    suite.store.markWorkflowAttemptUncertain(attempt);
    const current = readPresentSnapshot(suite.store, identity);
    expect(current.ledgerVersion).toEqual(saved.ledgerVersion);
    expect(() => suite.store.openReconciliationGate(reconciliationBinding(current))).toThrow(
      /workflow attempt is not quiescent/,
    );
    expect(suite.store.readReconciliationGate()).toBeNull();
  });

  test('attempt writes close the gate and a failed gate CAS rolls back the work write', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    suite.store.openReconciliationGate(binding);
    suite.database.exec(
      "CREATE TRIGGER deny_gate_close BEFORE UPDATE ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected gate failure'); END",
    );
    expect(() => suite.store.claimWorkflowAttempt(attemptRequest(saved))).toThrow(/injected gate failure/);
    expect(suite.store.readHostStateSnapshot(identity)).toEqual(saved);
    expect(requiredValue(suite.store.readReconciliationGate(), 'open reconciliation gate').status).toBe('open');
    suite.database.exec('DROP TRIGGER deny_gate_close');
    const attempt = suite.store.claimWorkflowAttempt(attemptRequest(saved));
    expect(attempt.attempt.status).toBe('started');
    expect(
      requiredValue(suite.store.readReconciliationGate(), 'attempt reconciliation gate').closed_work_version,
    ).toEqual(attempt.workVersion);
  });

  test('failed gate close rolls back both paired host-state rows', () => {
    const saved = commitHostState(fixture());
    suite.store.openReconciliationGate(reconciliationBinding(saved));
    suite.database.exec(
      "CREATE TRIGGER deny_gate_close BEFORE UPDATE ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected gate failure'); END",
    );
    expect(() => commitHostState(next(saved))).toThrow(/injected gate failure/);
    expect(suite.store.readHostStateSnapshot(identity)).toEqual(saved);
    expect(requiredValue(suite.store.readReconciliationGate(), 'open reconciliation gate').status).toBe('open');
  });

  test('reopened gate rejects a malformed stored binding even with a recomputed checksum', () => {
    const saved = commitHostState(fixture());
    const gate = suite.store.openReconciliationGate(reconciliationBinding(saved));
    const malformed = { ...gate, binding: { ...gate.binding, manifest_digest: 'invalid' } };
    suite.database
      .query<never, SQLQueryBindings[]>('UPDATE agent_host_reconciliation SET payload=?,digest=? WHERE workspace_id=?')
      .run(canonicalJson(malformed), canonicalJsonDigest(malformed), workspace);
    reopenStore();
    expect(() => suite.store.readReconciliationGate()).toThrow(/binding invalid/);
    expect(() => commitHostState(next(saved))).toThrow(/binding invalid/);
    expect(suite.store.readHostStateSnapshot(identity)).toEqual(saved);
  });

  test('restore reservation fences work writes before filesystem recovery and survives restart', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    suite.store.openReconciliationGate(binding);
    const reservation = suite.store.reserveReconciliationRestore(binding);
    expect(reservation.status).toBe('restoring');
    expect(suite.store.reserveReconciliationRestore(binding)).toEqual(reservation);
    expect(() => commitHostState(next(saved))).toThrow(/blocked during reconciliation restore/);
    expect(() => suite.store.claimWorkflowAttempt(attemptRequest(saved))).toThrow(
      /blocked during reconciliation restore/,
    );
    expect(suite.store.readHostStateSnapshot(identity)).toEqual(saved);
    reopenStore();
    expect(suite.store.readReconciliationGate()).toEqual(reservation);
    expect(() => suite.store.completeReconciliationRestore({ ...reservation, fencing_token: 'forged' })).toThrow(
      /fencing/,
    );
    expect(suite.store.completeReconciliationRestore(reservation).status).toBe('restored');
    expect(() => commitHostState(next(saved))).toThrow(/blocked during reconciliation restore/);
  });

  test('restore waits for governance quiescence and fences every governance write across restart', async () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    suite.store.openReconciliationGate(binding);
    const operation = reserveRequiredOperation(suite.store, 'operations', operationKey, requestDigest);
    expect(operation).not.toBeNull();
    expect(() => suite.store.reserveReconciliationRestore(binding)).toThrow(/governance is not quiescent/);
    suite.store.transitionOperation(operation, 'commit_unknown');
    expect(() => suite.store.reserveReconciliationRestore(binding)).toThrow(/governance is not quiescent/);
    suite.store.transitionOperation(operation, 'applied', resultDigest);
    const reservation = suite.store.reserveReconciliationRestore(binding);
    expect(() => suite.store.reserveOperation('operations', '9'.repeat(64), requestDigest)).toThrow(
      /governance write blocked during reconciliation restore/,
    );
    expect(() => suite.store.transitionOperation(operation, 'applied', resultDigest)).toThrow(
      /governance write blocked during reconciliation restore/,
    );
    let callbackCalled = false;
    await Promise.resolve(
      expect(
        suite.store.consumeApproval('approvals', approvalBinding(), async () => {
          callbackCalled = true;
        }),
      ).rejects.toThrow(/governance write blocked during reconciliation restore/),
    );
    expect(callbackCalled).toBe(false);
    expect(suite.store.inspectOperation('operations', operationKey)?.status).toBe('applied');
    expect(suite.store.readHostStateSnapshot(identity)).toEqual(saved);
    reopenStore();
    expect(suite.store.readReconciliationGate()).toEqual(reservation);
    expect(suite.store.inspectOperation('operations', operationKey)?.status).toBe('applied');
    expect(suite.store.completeReconciliationRestore(reservation).status).toBe('restored');
    expect(() => suite.store.reserveOperation('operations', '9'.repeat(64), requestDigest)).toThrow(
      /governance write blocked during reconciliation restore/,
    );
  });
});

test('the last reserved Ledger record closes admission across reopen even if capacity returns', () => {
  installLedgerRolloverSchemaOnCopy(suite.database, sha256Hex(suite.database.serialize()));
  const seed = fixture();
  const nextLedger = withReleasedTicketHistory(seed.nextLedger, 4093);
  const stopped = () => suite.database.query('SELECT workspace_id FROM agent_host_ledger_drain').all();

  suite.database.exec(
    'CREATE TEMP TRIGGER skip_stop BEFORE INSERT ON agent_host_ledger_drain BEGIN SELECT RAISE(IGNORE); END',
  );
  expect(() => commitHostState({ ...seed, nextLedger })).toThrow(/drain marker missing/);
  suite.database.exec('DROP TRIGGER skip_stop');
  expect(suite.store.readHostStateSnapshot(identity).ledger).toBeNull();
  expect(stopped()).toEqual([]);

  suite.database.exec(
    "CREATE TEMP TRIGGER fail_ledger BEFORE INSERT ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT,'late Ledger failure'); END",
  );
  expect(() => commitHostState({ ...seed, nextLedger })).toThrow(/late Ledger failure/);
  suite.database.exec('DROP TRIGGER fail_ledger');
  expect(suite.store.readHostStateSnapshot(identity).work).toBeNull();
  expect(stopped()).toEqual([]);
  commitHostState({ ...seed, nextLedger });
  reopenStore();
  expect(stopped()).toEqual([{ workspace_id: workspace }]);

  // Restore spare capacity independently of the marker to distinguish the durable stop from a size check.
  const version = writeFixtureLedger(suite.database, seed.nextLedger);
  const contender = includeExistingLedger(fixture('second', 'file:src/second.ts'), seed.nextLedger);
  contender.expectedLedger = version;
  expect(() => commitHostState(contender)).toThrow(/admission stopped until rollover/);
  expect(suite.store.readHostStateSnapshot(identity).ledgerVersion).toEqual(version);
}, 15000);

test('a refused admission persists only the drain marker and blocks a smaller rival after reopen', () => {
  installLedgerRolloverSchemaOnCopy(suite.database, sha256Hex(suite.database.serialize()));
  const before = commitHostState(fixture());
  const input = includeExistingLedger(fixture('second', 'file:src/second.ts'), before.ledger);
  input.expectedLedger = before.ledgerVersion;
  const nextLedger = clone(input.nextLedger);
  const ticket = nextLedger.tickets.find((item) => item.work_id === 'second')!;
  ticket.contour_keys = Array.from({ length: 1362 }, (_, index) => String(index).padStart(2048, '界'));

  expect(() => commitHostState({ ...input, nextLedger })).toThrow(/release byte capacity/);
  reopenStore();
  expect(suite.store.readHostStateSnapshot(identity)).toEqual(before);
  expect(suite.store.readHostStateSnapshot({ ...identity, work_id: 'second' }).work).toBeNull();
  expect(() => commitHostState(input)).toThrow(/admission stopped until rollover/);
}, 15000);

test('Ledger drain permits workflow completion and receipt replay but no new assignment', () => {
  installLedgerRolloverSchemaOnCopy(suite.database, sha256Hex(suite.database.serialize()));
  const saved = commitHostState(fixture());
  const started = suite.store.claimWorkflowAttempt(attemptRequest(saved));
  suite.database.query('INSERT INTO agent_host_ledger_drain (workspace_id) VALUES (?)').run(workspace);
  const completed = suite.store.completeWorkflowAttempt(started, { answer: 'persisted' });
  reopenStore();
  const state = readPresentSnapshot(suite.store, identity);
  expect(state.ledgerVersion).toEqual(saved.ledgerVersion);
  expect(suite.store.claimWorkflowAttempt(attemptRequest(state))).toEqual(completed);
  expect(() => suite.store.claimWorkflowAttempt(attemptRequest(state, 1))).toThrow(/admission stopped until rollover/);
  expect(suite.store.readHostStateSnapshot(identity)).toEqual(state);
});

test('workflow admission checks pause capacity even without a Ledger write', () => {
  installLedgerRolloverSchemaOnCopy(suite.database, sha256Hex(suite.database.serialize()));
  const saved = commitHostState(fixture());
  writeFixtureLedger(suite.database, withDispositionHistory(saved.ledger, 4094));
  const state = readPresentSnapshot(suite.store, identity);
  const claim = () => suite.store.claimWorkflowAttempt(attemptRequest(state));
  expect(claim).toThrow(/release record capacity/);
  expect(claim).toThrow(/admission stopped until rollover/);
  expect(suite.store.readHostStateSnapshot(identity)).toEqual(state);
});

test('only one connection takes the last Ledger admission before drain', () => {
  installLedgerRolloverSchemaOnCopy(suite.database, sha256Hex(suite.database.serialize()));
  const seed = fixture();
  const initial = commitHostState(seed);
  const ledger = withDispositionHistory(initial.ledger, 4090);
  const saved = { ...initial, ledger, ledgerVersion: writeFixtureLedger(suite.database, ledger) };

  const candidate = (id: string, state = saved) => ({
    ...includeExistingLedger(fixture(id, 'file:src/' + id + '.ts'), state.ledger),
    expectedLedger: state.ledgerVersion,
  });

  using other = new Database(databasePath, { strict: true });
  const rival = maintenanceStore(other);
  other.exec('PRAGMA busy_timeout=0');
  const second = candidate('second');
  const compete = () => commitHostStateOn(rival, second);
  const winner = withCompetingLedgerWriter(suite.database, compete, () => commitHostState(candidate('first')));
  expect(compete).toThrow(/compare-and-swap/);
  expect(() => commitHostStateOn(rival, candidate('second', winner))).toThrow(/admission stopped until rollover/);
  expect(rival.readHostStateSnapshot({ ...identity, work_id: 'second' }).work).toBeNull();
  expect(rival.readHostStateSnapshot({ ...identity, work_id: 'first' })).toEqual(winner);
}, 30000);
