import { describe, expect, test } from 'bun:test';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type HostStateStore, workMigrationId } from '../../src/host-state.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';
import {
  approvalBinding,
  attemptRequest,
  clone,
  commitHostState,
  fixture,
  firstOf,
  firstTicket,
  identity,
  maintenanceBinding,
  maintenanceStore,
  next,
  operationKey,
  quiesceImportedState,
  readPresentSnapshot,
  reconciliationBinding,
  registerHostStateFixtureHooks,
  reopenStore,
  requestDigest,
  requiredValue,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { hostStateRowsByWorkspace } from '../helpers/session-ledger-readers.ts';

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

const resultDigest = '8'.repeat(64);

describe('host-owned reconciliation rollback gate', () => {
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

    store = maintenanceStore();
    const fence = store.acquireMaintenanceFence(maintenanceBinding());
    const gate = store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence);
    expect(gate.status).toBe('open');
    expect(store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toEqual(gate);
    reopenStore();
    store = maintenanceStore();
    expect(store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toEqual(gate);
    expect(() =>
      store.importReconciledHostState(
        [seed.nextWork],
        seed.nextLedger,
        {
          ...binding,
          manifest_digest: '6'.repeat(64),
        },
        fence,
      ),
    ).toThrow(/maintenance fence does not bind reconciliation gate/);
    database
      .query<never, [string, string]>("UPDATE agent_host_state SET digest=? WHERE workspace_id=? AND kind='work'")
      .run('0'.repeat(64), workspace);
    expect(() => store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toThrow();
    database
      .query<never, [string, string]>("UPDATE agent_host_state SET digest=? WHERE workspace_id=? AND kind='work'")
      .run(canonicalJsonDigest(seed.nextWork), workspace);
    await store.releaseMaintenanceFence(fence);
    expect(readPresentSnapshot(store, identity).work).toEqual(seed.nextWork);
    expect(readPresentSnapshot(store, identity).ledger).toEqual(seed.nextLedger);
    const updated = commitHostState(next());
    const secondFence = store.acquireMaintenanceFence(maintenanceBinding());
    expect(() => store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, secondFence)).toThrow(
      /already exists/,
    );
    await store.releaseMaintenanceFence(secondFence);
    expect(requiredValue(store.readReconciliationGate(), 'updated reconciliation gate').closed_work_version).toEqual(
      updated.workVersion,
    );
    expect(() => store.reserveReconciliationRestore(binding, undefined, 2)).toThrow(/closed/);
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

    store = maintenanceStore();
    const fence = store.acquireMaintenanceFence(maintenanceBinding());
    const gateRows = database.query('SELECT * FROM agent_host_reconciliation ORDER BY workspace_id');
    const persistedBefore = { host: hostStateRowsByWorkspace(database), gate: gateRows.all() };
    const staleBinding = clone(binding);
    const staleVersion = firstOf(staleBinding.work, 'imported Work version').version;
    staleVersion.digest = staleVersion.digest === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
    expect(() =>
      store.importReconciledHostState([second.nextWork, first.nextWork], ledger, staleBinding, fence),
    ).toThrow('reconciliation gate does not bind the imported work versions');
    expect({ host: hostStateRowsByWorkspace(database), gate: gateRows.all() }).toEqual(persistedBefore);
    expect(database.inTransaction).toBe(false);
    const gate = store.importReconciledHostState([first.nextWork, second.nextWork], ledger, binding, fence);
    expect(gate.binding.work.map((item) => item.identity.work_id)).toEqual(['other', 'work']);
    await store.releaseMaintenanceFence(fence);
    expect(store.readHostStateSnapshot(firstIdentity)).toMatchObject({ work: first.nextWork, ledger });
    expect(store.readHostStateSnapshot(secondIdentity)).toMatchObject({ work: second.nextWork, ledger });
  });

  test('failed gate insert rolls back every imported row', async () => {
    const seed = fixture();
    seed.nextWork.revision = 7;
    seed.nextWork.lifecycle.revision = 7;
    quiesceImportedState([seed.nextWork], seed.nextLedger);

    const binding = reconciliationBinding({
      workVersion: { revision: 7, digest: canonicalJsonDigest(seed.nextWork) },
    });

    database.exec(
      "CREATE TRIGGER deny_gate_import BEFORE INSERT ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected import failure'); END",
    );
    store = maintenanceStore();
    const fence = store.acquireMaintenanceFence(maintenanceBinding());
    expect(() => store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toThrow(
      /injected import failure/,
    );
    await store.releaseMaintenanceFence(fence);
    expect(store.readHostStateSnapshot(identity)).toEqual({
      work: null,
      ledger: null,
      workVersion: null,
      ledgerVersion: null,
      maintenanceGeneration: 1,
    });
    expect(store.readReconciliationGate()).toBeNull();
  });

  test('first paired work CAS closes the gate in the same durable transaction', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    const gate = store.openReconciliationGate(binding);
    expect(store.openReconciliationGate(binding)).toEqual(gate);
    expect(() => store.openReconciliationGate({ ...binding, manifest_digest: '6'.repeat(64) })).toThrow();
    const updated = commitHostState(next(saved));
    expect(store.readReconciliationGate()).toMatchObject({
      status: 'closed',
      closed_work_version: updated.workVersion,
      closed_ledger_version: updated.ledgerVersion,
    });
    reopenStore();
    expect(requiredValue(store.readReconciliationGate(), 'closed reconciliation gate').status).toBe('closed');
    expect(() => store.reserveReconciliationRestore(binding)).toThrow(/closed/);
  });

  test('opening the reconciliation gate requires quiescent governance', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    const operation = reserveRequiredOperation(store, 'operations', operationKey, requestDigest);
    expect(operation).not.toBeNull();
    expect(() => store.openReconciliationGate(binding)).toThrow(/governance is not quiescent/);
    expect(store.readReconciliationGate()).toBeNull();
    store.transitionOperation(operation, 'commit_unknown');
    expect(() => store.openReconciliationGate(binding)).toThrow(/governance is not quiescent/);
    expect(store.readReconciliationGate()).toBeNull();
    store.transitionOperation(operation, 'applied', resultDigest);
    expect(store.openReconciliationGate(binding).status).toBe('open');
  });

  test('replaying an open gate cannot bypass a newly reserved operation', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    const gate = store.openReconciliationGate(binding);
    const operation = reserveRequiredOperation(store, 'operations', operationKey, requestDigest);
    expect(() => store.openReconciliationGate(binding)).toThrow(/governance is not quiescent/);
    expect(store.readReconciliationGate()).toEqual(gate);
    store.transitionOperation(operation, 'commit_unknown');
    store.transitionOperation(operation, 'applied', resultDigest);
    expect(store.openReconciliationGate(binding)).toEqual(gate);
  });

  test('opening the reconciliation gate rejects started and uncertain workflow attempts', () => {
    const saved = commitHostState(fixture());
    const attempt = store.claimWorkflowAttempt(attemptRequest(saved));
    expect(() => store.openReconciliationGate(reconciliationBinding(attempt))).toThrow(
      /workflow attempt is not quiescent/,
    );
    store.markWorkflowAttemptUncertain(attempt);
    const current = readPresentSnapshot(store, identity);
    expect(() => store.openReconciliationGate(reconciliationBinding(current))).toThrow(
      /workflow attempt is not quiescent/,
    );
    expect(store.readReconciliationGate()).toBeNull();
  });

  test('attempt writes close the gate and a failed gate CAS rolls back the work write', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    store.openReconciliationGate(binding);
    database.exec(
      "CREATE TRIGGER deny_gate_close BEFORE UPDATE ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected gate failure'); END",
    );
    expect(() => store.claimWorkflowAttempt(attemptRequest(saved))).toThrow(/injected gate failure/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    expect(requiredValue(store.readReconciliationGate(), 'open reconciliation gate').status).toBe('open');
    database.exec('DROP TRIGGER deny_gate_close');
    const attempt = store.claimWorkflowAttempt(attemptRequest(saved));
    expect(attempt.attempt.status).toBe('started');
    expect(requiredValue(store.readReconciliationGate(), 'attempt reconciliation gate').closed_work_version).toEqual(
      attempt.workVersion,
    );
  });

  test('failed gate close rolls back both paired host-state rows', () => {
    const saved = commitHostState(fixture());
    store.openReconciliationGate(reconciliationBinding(saved));
    database.exec(
      "CREATE TRIGGER deny_gate_close BEFORE UPDATE ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected gate failure'); END",
    );
    expect(() => commitHostState(next(saved))).toThrow(/injected gate failure/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    expect(requiredValue(store.readReconciliationGate(), 'open reconciliation gate').status).toBe('open');
  });

  test('reopened gate rejects a malformed stored binding even with a recomputed checksum', () => {
    const saved = commitHostState(fixture());
    const gate = store.openReconciliationGate(reconciliationBinding(saved));
    const malformed = { ...gate, binding: { ...gate.binding, manifest_digest: 'invalid' } };
    database
      .query<never, SQLQueryBindings[]>('UPDATE agent_host_reconciliation SET payload=?,digest=? WHERE workspace_id=?')
      .run(canonicalJson(malformed), canonicalJsonDigest(malformed), workspace);
    reopenStore();
    expect(() => store.readReconciliationGate()).toThrow(/binding invalid/);
    expect(() => commitHostState(next(saved))).toThrow(/binding invalid/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  });

  test('restore reservation fences work writes before filesystem recovery and survives restart', () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    store.openReconciliationGate(binding);
    const reservation = store.reserveReconciliationRestore(binding);
    expect(reservation.status).toBe('restoring');
    expect(store.reserveReconciliationRestore(binding)).toEqual(reservation);
    expect(() => commitHostState(next(saved))).toThrow(/blocked during reconciliation restore/);
    expect(() => store.claimWorkflowAttempt(attemptRequest(saved))).toThrow(/blocked during reconciliation restore/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    reopenStore();
    expect(store.readReconciliationGate()).toEqual(reservation);
    expect(() => store.completeReconciliationRestore({ ...reservation, fencing_token: 'forged' })).toThrow(/fencing/);
    expect(store.completeReconciliationRestore(reservation).status).toBe('restored');
    expect(() => commitHostState(next(saved))).toThrow(/blocked during reconciliation restore/);
  });

  test('restore waits for governance quiescence and fences every governance write across restart', async () => {
    const saved = commitHostState(fixture());
    const binding = reconciliationBinding(saved);
    store.openReconciliationGate(binding);
    const operation = reserveRequiredOperation(store, 'operations', operationKey, requestDigest);
    expect(operation).not.toBeNull();
    expect(() => store.reserveReconciliationRestore(binding)).toThrow(/governance is not quiescent/);
    store.transitionOperation(operation, 'commit_unknown');
    expect(() => store.reserveReconciliationRestore(binding)).toThrow(/governance is not quiescent/);
    store.transitionOperation(operation, 'applied', resultDigest);
    const reservation = store.reserveReconciliationRestore(binding);
    expect(() => store.reserveOperation('operations', '9'.repeat(64), requestDigest)).toThrow(
      /governance write blocked during reconciliation restore/,
    );
    expect(() => store.transitionOperation(operation, 'applied', resultDigest)).toThrow(
      /governance write blocked during reconciliation restore/,
    );
    let callbackCalled = false;
    await Promise.resolve(
      expect(
        store.consumeApproval('approvals', approvalBinding(), async () => {
          callbackCalled = true;
        }),
      ).rejects.toThrow(/governance write blocked during reconciliation restore/),
    );
    expect(callbackCalled).toBe(false);
    expect(store.inspectOperation('operations', operationKey)?.status).toBe('applied');
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    reopenStore();
    expect(store.readReconciliationGate()).toEqual(reservation);
    expect(store.inspectOperation('operations', operationKey)?.status).toBe('applied');
    expect(store.completeReconciliationRestore(reservation).status).toBe('restored');
    expect(() => store.reserveOperation('operations', '9'.repeat(64), requestDigest)).toThrow(
      /governance write blocked during reconciliation restore/,
    );
  });
});
