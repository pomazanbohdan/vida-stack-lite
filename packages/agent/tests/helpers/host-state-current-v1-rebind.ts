import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, workMigrationId } from '../../src/host-state.ts';
import type { MigrationRebindAuthorization, WorkCheckpointMigrationLineage } from '../../src/host-state.ts';
import {
  clone,
  commitHostState,
  databasePath,
  fixture,
  handles,
  identity,
  next,
  presentSnapshot,
  readPresentSnapshot,
  reconciliationBinding,
  requiredMigration,
  requiredValue,
  setFixtureField,
  workspace,
  type PresentHostSnapshot,
} from './host-state-test-shared.ts';
import { database, store } from './host-state-current-v1-context.ts';

export function checkpointLineage() {
  return {
    schema: 'WorkMigrationLineage/v1',
    source_schema: 'WorkCheckpoint/v2',
    source_sha256: 'a'.repeat(64),
    source_work_id: 'work',
    source_revision: 'source',
    original_run_id: null,
    continuation_run_id: null,
  } as const;
}

export function prepareRebind(decisionPointer: string) {
  const seed = fixture();
  seed.nextWork.lease = null;
  seed.nextWork.execution.status = 'suspended';
  seed.nextWork.execution.run_id = null;

  const lineage = checkpointLineage();

  const migration: WorkCheckpointMigrationLineage = {
    ...lineage,
    migration_id: workMigrationId(lineage),
    rebind_status: 'pending',
    rebind_receipt: null,
  };

  seed.nextWork.migration = clone(migration);
  const imported = commitHostState(seed);

  const request: Parameters<HostStateStore['rebindMigratedWork']>[0] = {
    identity,
    expectedWork: imported.workVersion,
    expectedLedger: imported.ledgerVersion,
    sourceSha256: lineage.source_sha256,
    migrationId: requiredMigration(seed.nextWork).migration_id,
    decisionPointer,
  };

  const principal = 'trusted:migration-host';

  const authorization: MigrationRebindAuthorization = {
    schema: 'MigrationRebind/v1',
    rebind_id: canonicalJsonDigest({
      identity,
      migration_id: request.migrationId,
      source_sha256: request.sourceSha256,
      principal,
      decision_pointer: request.decisionPointer,
    }),
    identity,
    principal,
    decision_pointer: request.decisionPointer,
    source_sha256: request.sourceSha256,
    migration_id: request.migrationId,
  };

  return { imported, principal, request, authorization, migration };
}

export const rebindCases = {
  async 'migration rebind rejects a work and ledger change during trusted authorization'() {
    const { imported, principal, request, authorization } = prepareRebind('WORK.md#typed-migration-decision');

    let competing: PresentHostSnapshot | undefined;

    const verified = new HostStateStore(database, workspace, undefined, {
      principal,
      verify: () => {
        competing = commitHostState(next(imported));

        return authorization;
      },
    });

    await Promise.resolve(expect(verified.rebindMigratedWork(request)).rejects.toThrow(/compare-and-swap|stale/));

    if (!competing) throw new Error('competing migration commit fixture is missing');
    expect(store.readHostStateSnapshot(identity)).toEqual(competing);
    const competingMigration = competing.work.migration;

    if (!competingMigration) throw new Error('competing migration lineage fixture is missing');
    expect(competingMigration.rebind_status).toBe('pending');
  },
  async 'migration rebind and rollback-gate close are one SQLite transaction'() {
    const {
      imported,
      principal,
      request,
      authorization: expectedReceipt,
    } = prepareRebind('WORK.md#typed-migration-decision');

    const gate = store.openReconciliationGate(reconciliationBinding(imported));

    const withMalformedAuthorizationField = (
      field: 'issued_run_id' | 'source_work_digest',
      value: string,
    ): MigrationRebindAuthorization => {
      const malformed = { ...expectedReceipt };
      setFixtureField(malformed, field, value);

      return malformed;
    };

    const forgedReceipts: readonly (MigrationRebindAuthorization | null)[] = [
      null,
      { ...expectedReceipt, principal: 'forged' },
      { ...expectedReceipt, decision_pointer: 'WORK.md#forged' },
      { ...expectedReceipt, source_sha256: 'b'.repeat(64) },
      { ...expectedReceipt, migration_id: 'b'.repeat(64) },
      { ...expectedReceipt, identity: { ...identity, project_ids: ['another-project'] } },
      { ...expectedReceipt, rebind_id: 'b'.repeat(64) },
      withMalformedAuthorizationField('issued_run_id', 'caller-chosen-run'),
      withMalformedAuthorizationField('source_work_digest', '0'.repeat(64)),
    ];

    for (const forged of forgedReceipts) {
      const denied = new HostStateStore(database, workspace, undefined, { principal, verify: () => forged });
      await Promise.resolve(expect(denied.rebindMigratedWork(request)).rejects.toThrow(/authorization differs/));
      expect(store.readHostStateSnapshot(identity)).toEqual(imported);
      expect(store.readReconciliationGate()).toEqual(gate);
    }

    let verifyCalls = 0;

    const verified = new HostStateStore(database, workspace, undefined, {
      principal,
      verify: () => {
        verifyCalls++;

        return expectedReceipt;
      },
    });

    for (const stale of [
      { ...request, expectedWork: { ...request.expectedWork, digest: '0'.repeat(64) } },
      { ...request, expectedLedger: { ...request.expectedLedger, digest: '0'.repeat(64) } },
    ]) {
      await Promise.resolve(expect(verified.rebindMigratedWork(stale)).rejects.toThrow());
      expect(verifyCalls).toBe(0);
      expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    }

    database.exec(
      "CREATE TRIGGER deny_migration_gate_close BEFORE UPDATE ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected migration gate failure'); END",
    );
    await Promise.resolve(
      expect(verified.rebindMigratedWork(request)).rejects.toThrow(/injected migration gate failure/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    expect(store.readReconciliationGate()).toEqual(gate);
    database.exec('DROP TRIGGER deny_migration_gate_close');
    const accepted = presentSnapshot(await verified.rebindMigratedWork(request));
    const acceptedMigration = accepted.work.migration;

    if (!acceptedMigration) throw new Error('accepted migration lineage is missing');
    expect(acceptedMigration.rebind_status).toBe('accepted');
    expect(requiredValue(store.readReconciliationGate(), 'accepted reconciliation gate').closed_work_version).toEqual(
      accepted.workVersion,
    );
  },
  async 'concurrent migration rebind authorizations commit exactly once'() {
    const { imported, principal, request, authorization: receipt } = prepareRebind('WORK.md#concurrent-rebind');
    store.openReconciliationGate(reconciliationBinding(imported));

    const secondDatabase = new Database(databasePath, { strict: true });
    handles.push(secondDatabase);
    let entered = 0;
    let release!: () => void;

    const bothAuthorized = new Promise<void>((resolve) => {
      release = resolve;
    });

    const verify = async () => {
      entered++;

      if (entered === 2) release();
      await bothAuthorized;

      return receipt;
    };

    const left = new HostStateStore(database, workspace, undefined, { principal, verify });
    const right = new HostStateStore(secondDatabase, workspace, undefined, { principal, verify });
    const results = await Promise.allSettled([left.rebindMigratedWork(request), right.rebindMigratedWork(request)]);
    expect(entered).toBe(2);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const accepted = readPresentSnapshot(store, identity);
    const acceptedMigration = accepted.work.migration;

    if (!acceptedMigration) throw new Error('accepted migration lineage is missing');
    expect(accepted.workVersion.revision).toBe(imported.workVersion.revision + 1);
    expect(acceptedMigration.rebind_receipt).toEqual({
      ...receipt,
      issued_run_id: requiredValue(accepted.work.execution.run_id, 'accepted concurrent continuation run id'),
      source_work_digest: imported.workVersion.digest,
    });
    expect(requiredValue(store.readReconciliationGate(), 'accepted reconciliation gate').closed_work_version).toEqual(
      accepted.workVersion,
    );

    const replay = new HostStateStore(database, workspace, undefined, {
      principal,
      verify: () => {
        throw new Error('replay must not authorize again');
      },
    });

    expect(await replay.rebindMigratedWork(request)).toEqual(accepted);
  },
};
