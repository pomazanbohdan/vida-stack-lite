import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, openHostStateDatabase, workMigrationId } from '../../src/host-state.ts';
import type { CoordinationTicketMigrationLineage } from '../../src/host-state.ts';
import {
  admittedHostDatabases,
  attemptRequest,
  clone,
  commitHostState,
  commitHostStateOn,
  databasePath,
  fixture,
  handles,
  identity,
  next,
  presentSnapshot,
  quiesceImportedState,
  requiredValue,
  root,
  workspace,
  type MutableHostStateWrite,
} from './host-state-test-shared.ts';
import { database, store } from './host-state-current-v1-context.ts';
import { checkpointLineage, prepareRebind } from './host-state-current-v1-rebind.ts';

export const migrationCases = {
  async 'imported migration run requires a trusted typed rebind before ordinary activation'() {
    const {
      imported,
      principal,
      request: baseRequest,
      authorization: receipt,
      migration,
    } = prepareRebind('WORK.md#typed-migration-decision');

    const request = { ...baseRequest, expectedMaintenanceGeneration: imported.maintenanceGeneration };
    const sourceSha256 = request.sourceSha256;
    const promote = next(imported);
    promote.nextWork.execution.status = 'active';
    promote.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
    expect(() => commitHostState(promote)).toThrow(/current WorkState\/v1/);
    expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    await Promise.resolve(
      expect(store.rebindMigratedWork(request)).rejects.toThrow(/trusted migration rebind verifier required/),
    );
    const verified = new HostStateStore(database, workspace, undefined, { principal, verify: () => receipt });

    for (const decisionPointer of ['', ' WORK.md', 'WORK.md\u0000#decision', 'a'.repeat(2049)]) {
      await Promise.resolve(
        expect(verified.rebindMigratedWork({ ...request, decisionPointer })).rejects.toThrow(
          'migration rebind request invalid',
        ),
      );
    }

    expect(store.readHostStateSnapshot(identity)).toEqual(imported);

    for (const changed of [
      { ...request, sourceSha256: 'b'.repeat(64) },
      { ...request, migrationId: 'b'.repeat(64) },
    ]) {
      await Promise.resolve(expect(verified.rebindMigratedWork(changed)).rejects.toThrow(/source binding/));
      expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    }

    const accepted = presentSnapshot(await verified.rebindMigratedWork(request));
    const acceptedMigration = accepted.work.migration;

    if (!acceptedMigration) throw new Error('accepted migration lineage is missing');
    const acceptedRunId = requiredValue(accepted.work.execution.run_id, 'rebound continuation run id');
    expect(acceptedRunId).toMatch(/^[0-9a-f-]{36}$/);
    expect(acceptedMigration).toEqual({
      ...migration,
      continuation_run_id: acceptedRunId,
      rebind_status: 'accepted',
      rebind_receipt: {
        ...receipt,
        issued_run_id: acceptedRunId,
        source_work_digest: imported.workVersion.digest,
      },
    });
    expect(accepted.work.execution.status).toBe('suspended');
    expect(accepted.work.execution.assignment_attempts).toEqual([]);
    const changedRun = next(accepted);
    changedRun.nextWork.execution.run_id = 'caller-chosen-run';
    expect(() => commitHostState(changedRun)).toThrow();
    expect(store.readHostStateSnapshot(identity)).toEqual(accepted);
    const forged = next(accepted);
    const forgedMigration = forged.nextWork.migration;

    if (!forgedMigration?.rebind_receipt) throw new Error('accepted migration receipt fixture is missing');
    forgedMigration.rebind_receipt.decision_pointer = 'WORK.md#forged';
    expect(() => commitHostState(forged)).toThrow('migration rebind receipt differs from lineage');
    expect(store.readHostStateSnapshot(identity)).toEqual(accepted);
    forgedMigration.rebind_receipt.rebind_id = canonicalJsonDigest({
      identity,
      migration_id: migration.migration_id,
      source_sha256: sourceSha256,
      principal,
      decision_pointer: 'WORK.md#forged',
    });
    expect(() => commitHostState(forged)).toThrow(/migration lineage requires a dedicated rebind/);
    expect(store.readHostStateSnapshot(identity)).toEqual(accepted);
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);

    const replayStore = new HostStateStore(reopened, workspace, undefined, {
      principal,
      verify: () => {
        throw new Error('exact replay must not reverify');
      },
    });

    expect(await replayStore.rebindMigratedWork(request)).toEqual(accepted);
    await Promise.resolve(
      expect(
        replayStore.rebindMigratedWork({
          ...request,
          expectedWork: { ...request.expectedWork, digest: '0'.repeat(64) },
        }),
      ).rejects.toThrow(/replay binding/),
    );
    await Promise.resolve(
      expect(
        replayStore.rebindMigratedWork({
          ...request,
          expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 },
        }),
      ).rejects.toThrow(/replay binding/),
    );
    await Promise.resolve(
      expect(
        replayStore.rebindMigratedWork({
          ...request,
          expectedLedger: { ...request.expectedLedger, digest: '0'.repeat(64) },
        }),
      ).rejects.toThrow(/replay binding/),
    );
    await Promise.resolve(
      expect(replayStore.rebindMigratedWork({ ...request, decisionPointer: 'WORK.md#changed' })).rejects.toThrow(
        /replay binding/,
      ),
    );
    const active = next(accepted);
    active.nextWork.execution.status = 'active';
    active.nextWork.lease = promote.nextWork.lease;
    commitHostState(active);
    expect(store.claimWorkflowAttempt(attemptRequest()).attempt.status).toBe('started');
  },
  'host keeps every reset source kind suspended until its typed migration rebind'() {
    for (const [changeKind, digestCharacter] of [
      ['feature', 'a'],
      ['fix', 'b'],
      ['refactor', 'c'],
      ['documentation', 'd'],
    ] as const) {
      const handle = openHostStateDatabase(root, `reset-${changeKind}.db`, workspace);
      admittedHostDatabases.add(handle);
      handles.push(handle);
      const localStore = new HostStateStore(handle, workspace);
      const seed = fixture();
      const sourceSha256 = digestCharacter.repeat(64);
      seed.nextWork.lifecycle.phase = 'PLAN';
      seed.nextWork.lifecycle.change_kind = changeKind;

      const lifecycleReferences: MutableHostStateWrite['nextWork']['lifecycle']['references'] = [
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'source_plan',
          artifact_schema: 'SourcePlan/v1',
          record_id: `source_plan-${changeKind}`,
          path: `.agent/source_plan-${changeKind}.json`,
          sha256: '1'.repeat(64),
          source_revision: seed.nextWork.binding.work_source_revision,
          scope_id: seed.nextWork.binding.scope_id,
          ac_ids: [...seed.nextWork.binding.ac_ids],
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'acceptance_manifest',
          artifact_schema: 'AcceptanceManifest/v1',
          record_id: `acceptance_manifest-${changeKind}`,
          path: `.agent/acceptance_manifest-${changeKind}.json`,
          sha256: '1'.repeat(64),
          source_revision: seed.nextWork.binding.work_source_revision,
          scope_id: seed.nextWork.binding.scope_id,
          ac_ids: [...seed.nextWork.binding.ac_ids],
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'implementation_scope',
          artifact_schema: 'ImplementationScope/v1',
          record_id: `implementation_scope-${changeKind}`,
          path: `.agent/implementation_scope-${changeKind}.json`,
          sha256: '1'.repeat(64),
          source_revision: seed.nextWork.binding.work_source_revision,
          scope_id: seed.nextWork.binding.scope_id,
          ac_ids: [...seed.nextWork.binding.ac_ids],
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current',
        },
      ];

      seed.nextWork.lifecycle.references = lifecycleReferences;
      seed.nextWork.migration = clone({
        schema: 'WorkMigrationLineage/v1',
        source_schema: 'WorkCheckpoint/v2',
        source_sha256: sourceSha256,
        source_work_id: seed.nextWork.binding.lifecycle_work_id,
        source_revision: seed.nextWork.binding.work_source_revision,
        original_run_id: null,
        continuation_run_id: null,
        migration_id: workMigrationId({
          source_schema: 'WorkCheckpoint/v2',
          source_sha256: sourceSha256,
          source_work_id: seed.nextWork.binding.lifecycle_work_id,
          source_revision: seed.nextWork.binding.work_source_revision,
          original_run_id: null,
        }),
        rebind_status: 'pending',
        rebind_receipt: null,
      });
      quiesceImportedState([seed.nextWork], seed.nextLedger);
      seed.nextWork.execution.run_id = null;
      seed.nextWork.execution.assignment_attempts = [];
      const imported = commitHostStateOn(localStore, seed);
      expect(imported.work.lifecycle.phase).toBe('PLAN');
      expect(imported.work.lifecycle.change_kind).toBe(changeKind);
      expect(imported.work.execution.status).toBe('suspended');
      expect(imported.work.execution.run_id).toBeNull();
      expect(imported.work.execution.assignment_attempts).toEqual([]);
      const forbidden = clone(imported);
      forbidden.work.revision++;
      forbidden.work.lifecycle.revision++;
      forbidden.ledger.revision++;
      forbidden.work.execution.status = 'active';
      forbidden.work.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
      expect(() =>
        commitHostStateOn(localStore, {
          expectedWork: imported.workVersion,
          expectedLedger: imported.ledgerVersion,
          nextWork: forbidden.work,
          nextLedger: forbidden.ledger,
        }),
      ).toThrow(/current WorkState\/v1/);
    }
  },
  'migration identity binds a known original run and rejects an omitted-run digest'() {
    const lineage = checkpointLineage();

    expect(workMigrationId({ ...lineage, original_run_id: 'original-run' })).not.toBe(workMigrationId(lineage));
    const seed = fixture();
    seed.nextWork.lease = null;
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;
    seed.nextWork.migration = clone({
      ...lineage,
      original_run_id: 'original-run',
      migration_id: workMigrationId(lineage),
      rebind_status: 'pending',
      rebind_receipt: null,
    });
    expect(() => commitHostState(seed)).toThrow(/migration lineage identity invalid/);
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
  },
  'accepts only a suspended ticket-sourced migration with no fabricated run, lease, or attempt'() {
    const seed = fixture();
    const sourceSha256 = 'b'.repeat(64);

    const lineage: CoordinationTicketMigrationLineage = {
      schema: 'WorkMigrationLineage/v1',
      source_schema: 'CoordinationTicket/v1',
      source_sha256: sourceSha256,
      source_work_id: 'work',
      source_revision: 'source',
      original_run_id: null,
      continuation_run_id: null,
      migration_id: workMigrationId({
        source_schema: 'CoordinationTicket/v1',
        source_sha256: sourceSha256,
        source_work_id: 'work',
        source_revision: 'source',
        original_run_id: null,
      }),
      rebind_status: 'pending',
      rebind_receipt: null,
      source_ticket: {
        pointer: '/tickets/114',
        ticket_id: 'ticket-work',
        thread_id: 'thread',
        generation: 1,
        contour_keys: ['br:BR-GENERIC', 'sr:SR-GENERIC', 'ac:AC-GENERIC'],
        exclusive_resources: ['file:agent-runtime-new/src/host-state.ts'],
      },
    };

    seed.nextWork.migration = clone(lineage);
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;
    seed.nextWork.execution.assignment_attempts = [];
    seed.nextWork.lease = null;
    expect(commitHostState(seed).work?.migration).toEqual(lineage);
    const invalid = fixture();
    invalid.nextWork.migration = clone(lineage);
    invalid.nextWork.execution.status = 'active';
    invalid.nextWork.execution.run_id = 'invented-run';
    invalid.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
    expect(() => commitHostState(invalid)).toThrow(/current WorkState\/v1/);
  },
};
