import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { expect, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { rejectionReason } from './expect-rejection.ts';
import { createAutomaticWorkAdmissionFixture } from './automatic-work-admission-fixture.ts';
import { createTaskSourceHostFixture, trustedTaskSourcePolicyDecision } from './task-source-host-fixture.ts';
import { createTaskSourceBinding } from '../../src/orchestration/task-source-binding.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import type { WorkIdentity } from '../../src/host-state.ts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { initializeTaskSourceBindingWorkProjectionSchema } from '../../src/host-state.ts';
import {
  assertTaskSourceOperationRecordForPreparation,
  assertTaskSourceOperationRecordForInspection,
  assertTaskSourceOperationRecordForIssue,
} from '../../src/config/task-source-payload-boundary.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { admitLocalSessionWork } from '../../src/orchestration/local-work-admission.ts';
import {
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  requiredValue,
  completeDeadlineFixtureClose,
  withCompletedFixtureCleanup,
  type SqliteMasterRow,
  type SqliteNameRow,
} from './host-state-test-shared.ts';
import { sqliteSchemaRows } from './host-state-sql-readers.ts';
import {
  completeRetainedClose,
  taskSourceBindingActionVersion,
  taskSourceBindingReport,
  taskSourceBindingSideTables,
} from './task-source-binding-rows.ts';

function admissionIdentity(
  { repository_id, project_ids, integrations_digest }: Omit<WorkIdentity, 'work_id'>,
  work_id: string,
): WorkIdentity {
  return { repository_id, project_ids, integrations_digest, work_id };
}

function checkPreparationSync(
  run: () => undefined,
  finish: (completed: boolean, primaryFailure?: { error: unknown }) => void,
) {
  let primaryFailure: { error: unknown } | undefined;

  try {
    run();
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    finish(primaryFailure === undefined, primaryFailure);
  }
}

function taskSourceOwnerCheckpoint(f: ReturnType<typeof createTaskSourceHostFixture>) {
  const before = f.store.readHostStateSnapshot(f.identity);
  const journalBefore = f.store.readWorkSessionJournal(f.identity);

  return () => {
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
  };
}

const artifactRollback = async () => {
  const f = createAutomaticWorkAdmissionFixture(false, true);
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const admission = f.prepare('host-guarded-mutation', 'fixture:guarded-owner');
    const admitted = f.admit(admission);

    if (!admitted.host.work) throw new Error('Guarded mutation fixture has no admitted Work');
    const identity = admissionIdentity(admitted.host.work.binding, admission.context.work_id);

    const before = presentSnapshot(f.store.readHostStateSnapshot(identity));
    const journal = f.store.readWorkSessionJournal(identity);

    if (!journal) throw new Error('Guarded mutation fixture has no current Journal');

    const guard = {
      repositoryRoot: f.root,
      identity,
      attempt: 1,
      expectedWork: before.workVersion,
      expectedLedger: before.ledgerVersion,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: before.maintenanceGeneration,
    };

    const artifact = path.join(f.root, '.agent/work', identity.work_id, 'guarded-artifact.json');
    writeFileSync(artifact, 'before');
    f.database.exec('CREATE TABLE fixture_guarded_mutation (value TEXT NOT NULL)');
    const values = () => f.database.query<{ value: string }, []>('SELECT value FROM fixture_guarded_mutation').all();
    const rows = readFixtureHostRows(f.database);
    let entered = 0;
    let restored = 0;

    const guardedProbe = {
      action: () => {
        entered += 1;
      },
      rollback: () => {
        restored += 1;
      },
    };

    const queryOnly = f.database.query<{ query_only: number }, []>('PRAGMA query_only');
    expect(queryOnly.get()?.query_only).toBe(0);
    f.database.exec('PRAGMA query_only=ON');
    let readonlyFailure: { error: unknown } | undefined;

    try {
      const denied = await rejectionReason(f.store.withHistoricalNormalizationMutation({ ...guard, ...guardedProbe }));

      expect(denied).toBeInstanceOf(Error);

      if (!(denied instanceof Error)) throw new Error('Native readonly denial must retain its SQLite error');
      expect(Object.getOwnPropertyDescriptor(denied, 'code')?.value).toBe('SQLITE_READONLY');
      expect(f.database.inTransaction).toBe(false);
      expect(entered).toBe(0);
      expect(restored).toBe(0);
      expect(readFixtureHostRows(f.database)).toEqual(rows);
      expect(values()).toEqual([]);
      expect(readFileSync(artifact, 'utf8')).toBe('before');
    } catch (error) {
      readonlyFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            f.database.exec('PRAGMA query_only=OFF');
          },
        ],
        readonlyFailure,
      );
    }

    expect(queryOnly.get()?.query_only).toBe(0);

    for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal'] as const) {
      const denied = await rejectionReason(
        f.store.withHistoricalNormalizationMutation({
          ...guard,
          [key]: { ...guard[key], revision: guard[key].revision + 1 },
          ...guardedProbe,
        }),
      );

      expect(() => {
        throw denied;
      }).toThrow(
        key === 'expectedJournal' ? 'historical normalization Journal CAS conflict' : 'state compare-and-swap conflict',
      );
      expect(readFixtureHostRows(f.database)).toEqual(rows);
    }

    expect(entered).toBe(0);
    expect(restored).toBe(0);

    const published = await f.store.withHistoricalNormalizationMutation({
      ...guard,
      action: async () => {
        expect(() => f.store.recordAdmissionAttempt('guarded-reentrant-writer', 1, {})).toThrow();
        f.database.query('INSERT INTO fixture_guarded_mutation VALUES (?)').run('committed');
        writeFileSync(artifact, 'published');

        return { value: readFileSync(artifact, 'utf8') };
      },
      rollback: () => {
        restored += 1;
      },
    });

    expect(published).toEqual({ value: 'published' });
    expect(values()).toEqual([{ value: 'committed' }]);
    expect(
      f.database
        .query<{ count: number }, [string]>(
          'SELECT COUNT(*) AS count FROM agent_host_admission_attempt WHERE work_id=?',
        )
        .get('guarded-reentrant-writer')?.count,
    ).toBe(0);
    expect(restored).toBe(0);
    const primary = new Error('fixture guarded body failure');
    const rollback = new Error('fixture guarded restoration failure');

    const failures = [
      { primary, rollback: undefined },
      { primary, rollback: { error: rollback } },
      { primary: undefined, rollback: { error: undefined } },
    ];

    for (const mode of ['historical', 'working'] as const)
      for (const failure of failures) {
        const action = () => {
          writeFileSync(artifact, 'unverified');
          f.database.query('INSERT INTO fixture_guarded_mutation VALUES (?)').run('rolled-back');
          throw failure.primary;
        };

        const restore = () => {
          restored += 1;
          writeFileSync(artifact, 'published');

          if (failure.rollback) throw failure.rollback.error;
        };

        const reason = await rejectionReason(
          Promise.resolve().then(() =>
            mode === 'historical'
              ? f.store.withHistoricalNormalizationMutation({ ...guard, action, rollback: restore })
              : f.store.withWorkingMutation(f.root, guard.expectedMaintenanceGeneration, action, restore),
          ),
        );

        if (failure.rollback) {
          expect(reason).toBeInstanceOf(AggregateError);

          if (!(reason instanceof AggregateError))
            throw new Error('Both guarded mutation failures must remain inspectable');
          expect(reason.errors).toEqual([failure.primary, failure.rollback.error]);
          expect(Object.hasOwn(reason, 'cause')).toBe(true);
          expect(reason.cause).toBe(failure.primary);
        } else expect(reason).toBe(failure.primary);
        expect(values()).toEqual([{ value: 'committed' }]);
        expect(readFileSync(artifact, 'utf8')).toBe('published');
        expect(f.database.inTransaction).toBe(false);
        expect(readFixtureHostRows(f.database)).toEqual(rows);
        expect(
          await (mode === 'historical'
            ? f.store.withHistoricalNormalizationMutation({
                ...guard,
                action: () => 'ready',
                rollback: () => undefined,
              })
            : f.store.withWorkingMutation(
                f.root,
                guard.expectedMaintenanceGeneration,
                () => 'ready',
                () => undefined,
              )),
        ).toBe('ready');
      }

    expect(restored).toBe(6);
    const sqlRollback = new Error('fixture SQL rollback failure');
    const nativeExec = f.database.exec.bind(f.database);

    const exec = spyOn(f.database, 'exec').mockImplementation((sql) => {
      if (sql === 'ROLLBACK') throw sqlRollback;

      return nativeExec(sql);
    });

    try {
      const reason = await rejectionReason(
        f.store.withHistoricalNormalizationMutation({
          ...guard,
          action: () => {
            throw primary;
          },
          rollback: () => {
            throw rollback;
          },
        }),
      );

      expect(reason).toBeInstanceOf(AggregateError);

      if (!(reason instanceof AggregateError)) throw new Error('All guarded mutation failures must remain inspectable');
      expect(reason.errors).toEqual([primary, rollback, sqlRollback]);
      expect(reason.cause).toBe(primary);
      expect(f.database.inTransaction).toBe(true);
    } finally {
      exec.mockRestore();

      if (f.database.inTransaction) f.database.exec('ROLLBACK');
    }

    expect(f.database.inTransaction).toBe(false);
    expect(readFixtureHostRows(f.database)).toEqual(rows);
    expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
    expect(f.store.readWorkSessionJournal(identity)).toEqual(journal);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeRetainedClose(f, completed, primaryFailure);
  }
};

const releaseRollback = () => {
  const f = createAutomaticWorkAdmissionFixture(false, true);
  checkPreparationSync(
    () => {
      const peerInput = f.prepare('unprepared-disjoint-peer', 'fixture:unprepared-peer', 'fixture:peer-session');
      const peer = presentSnapshot(f.admit(peerInput).host);

      const peerIdentity = admissionIdentity(peer.work.binding, peerInput.context.work_id);

      const peerTicket = requiredValue(
        peer.ledger.tickets.find((item) => item.ticket_id === peer.work.lease?.ticket_id),
        'Earlier unprepared disjoint peer ticket',
      );

      const peerClaims = peer.ledger.claims.filter((item) => item.ticket_id === peerTicket.ticket_id);
      expect(peerTicket.status).toBe('active');
      expect(peerTicket.exclusive_resources).toEqual(['execution:' + peerIdentity.work_id]);
      expect(peerClaims).toHaveLength(1);
      expect(peerClaims[0]?.status).toBe('active');
      expect(peerClaims[0]?.resources).toEqual(peerTicket.exclusive_resources);
      const admission = f.prepare('host-unprepared-release', 'fixture:unprepared-owner');
      admission.intakePath = '.agent/work/host-unprepared-release/raw-intake.json';
      writeFileSync(
        path.join(f.root, admission.intakePath),
        JSON.stringify({
          schema: 'VidaLocalSessionIntake/v1',
          work_item: admission.workItem,
          native_session_handle: admission.nativeSessionHandle,
        }),
      );
      const admitted = admitLocalSessionWork(admission);

      if (!admitted.host.work) throw new Error('Unprepared admission did not persist its Host work.');

      const identity = admissionIdentity(admitted.host.work.binding, admission.context.work_id);

      const context = {
        identity,
        attempt: 1,
        operatorHandle: admission.nativeSessionHandle,
        decisionPointer: 'fixture:release-unprepared',
        config: f.config,
      };

      const before = f.store.readHostStateSnapshot(identity);

      if (!before.work) throw new Error('Unprepared Host work is missing before inspection.');
      expect(() => f.store.inspectUnpreparedWorkRecovery(context)).toThrow('preparation engine unavailable');
      expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
      expect(existsSync(path.join(f.root, sessionBridgeDatabaseRelativePath(f.config)))).toBe(false);
      const engine = new Database(path.join(f.root, sessionBridgeDatabaseRelativePath(f.config)));

      try {
        engine.exec('CREATE TABLE mastra_workflow_snapshot (workflow_name TEXT,run_id TEXT,snapshot TEXT)');
      } finally {
        engine.close();
      }

      const request = f.store.inspectUnpreparedWorkRecovery(context);
      expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
      expect(f.store.readWorkSessionJournal(identity)).toBeNull();
      expect(request.originalWork).toEqual(before.work);
      expect(request.originalTicket.active_resources).toEqual(['execution:' + identity.work_id]);
      expect(peerTicket.sequence).toBeLessThan(request.originalTicket.sequence);
      f.database.exec(
        "CREATE TEMP TRIGGER deny_host_release BEFORE UPDATE ON agent_host_state WHEN OLD.kind='ledger' BEGIN SELECT RAISE(ABORT, 'controlled ledger publication failure'); END",
      );

      try {
        expect(() => f.store.releaseUnpreparedWork(context, request)).toThrow('controlled ledger publication failure');
        expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
        expect(f.store.readWorkSessionJournal(identity)).toBeNull();
      } finally {
        f.database.exec('DROP TRIGGER deny_host_release');
      }

      const released = f.store.releaseUnpreparedWork(context, request);

      if (!released.work || !released.ledger) throw new Error('Release did not preserve its Host rows.');
      expect(released.work.lease).toBeNull();
      expect(released.work.execution.status).toBe('suspended');
      expect(released.work.execution.run_id).toBe(request.originalWork.execution.run_id);
      expect(released.work.execution.assignment_attempts).toEqual([]);
      expect(released.work.lifecycle.phase).toBe('INTAKE');
      expect(released.work.lifecycle.seal).toBeNull();
      const ticket = released.ledger.tickets.find((item) => item.ticket_id === request.originalTicket.ticket_id);
      expect(ticket?.status).toBe('released');
      expect(ticket?.active_resources).toEqual([]);
      expect(ticket?.expires_at).toBeNull();
      expect(
        released.ledger.claims
          .filter((item) => item.ticket_id === request.originalTicket.ticket_id)
          .map((item) => item.status),
      ).toEqual(['released']);
      expect(
        released.ledger.operations.filter(
          (item) => item.ticket_id === request.originalTicket.ticket_id && item.kind === 'release',
        ),
      ).toHaveLength(1);
      expect(f.store.releaseUnpreparedWork(context, request)).toEqual(released);
      expect(() => f.store.releaseUnpreparedWork({ ...context, operatorHandle: 'foreign-owner' }, request)).toThrow(
        'unprepared recovery retained request differs',
      );
      expect(f.store.readHostStateSnapshot(identity)).toEqual(released);
      expect(f.store.readWorkSessionJournal(identity)).toBeNull();
      expect(() => f.store.inspectUnpreparedWorkRecovery(context)).toThrow('unprepared recovery owner missing');
      const retainedPeer = presentSnapshot(f.store.readHostStateSnapshot(peerIdentity));
      expect(retainedPeer.work).toEqual(peer.work);
      expect(retainedPeer.workVersion).toEqual(peer.workVersion);
      expect(retainedPeer.ledger.tickets.find((item) => item.ticket_id === peerTicket.ticket_id)).toEqual(peerTicket);
      expect(retainedPeer.ledger.claims.filter((item) => item.ticket_id === peerTicket.ticket_id)).toEqual(peerClaims);
    },
    (completed, primaryFailure) => {
      completeRetainedClose(f, completed, primaryFailure);
    },
  );
};

const freshProjection = () => {
  const f = createAutomaticWorkAdmissionFixture(false, true);
  checkPreparationSync(
    () => {
      const input = f.prepare('host-empty-task-source', 'fixture:task-source-owner');
      const admitted = f.admit(input);

      if (!admitted.host.work?.lease) throw new Error('Task-source fixture has no active owner.');
      const workIdentity = admissionIdentity(admitted.host.work.binding, input.context.work_id);

      const read = () => f.store.readCurrentTaskSourceBinding(workIdentity, input.nativeSessionHandle, 1);
      const before = f.store.readHostStateSnapshot(workIdentity);
      expect(read()).toBeNull();
      initializeTaskSourceBindingWorkProjectionSchema(f.database);
      initializeTaskSourceBindingWorkProjectionSchema(f.database);
      expect(read()).toBeNull();
      expect(f.store.readHostStateSnapshot(workIdentity)).toEqual(before);
      expect(
        f.database
          .query<SqliteNameRow, []>("SELECT name FROM sqlite_master WHERE name='agent_host_task_source_binding_action'")
          .get(),
      ).toBeNull();
      expect(
        f.database
          .query<{ name: string; notnull: number }, []>('PRAGMA table_info(agent_host_task_source_binding_operation)')
          .all()
          .find((column) => column.name === 'work_id')?.notnull,
      ).toBe(1);
      expect(() => f.store.readCurrentTaskSourceBinding(workIdentity, 'foreign-owner', 1)).toThrow(
        'no matching current Host owner',
      );
      expect(() => f.store.readCurrentTaskSourceBinding(workIdentity, input.nativeSessionHandle, 0)).toThrow(
        'read context is invalid',
      );
      expect(() => f.database.transaction(() => read()).deferred()).toThrow(
        'nested task source binding read forbidden',
      );
      expect(() =>
        f.database.transaction(() => initializeTaskSourceBindingWorkProjectionSchema(f.database)).immediate(),
      ).toThrow('task source schema requires an unshared database');
      const index = 'agent_host_task_source_binding_operation_work';
      const createIndex = `CREATE INDEX ${index} ON agent_host_task_source_binding_operation`;

      for (const definition of [
        `${createIndex}(workspace_id,operation_id,work_id)`,
        `${createIndex}(workspace_id,work_id,operation_id DESC)`,
        `CREATE UNIQUE INDEX ${index} ON agent_host_task_source_binding_operation(workspace_id,work_id,operation_id)`,
        `${createIndex}(workspace_id,work_id COLLATE NOCASE,operation_id)`,
        `${createIndex}(workspace_id,work_id,operation_id) WHERE revision > 0`,
      ]) {
        f.database.exec(`DROP INDEX ${index}`);
        f.database.exec(definition);
        expect(() => initializeTaskSourceBindingWorkProjectionSchema(f.database)).toThrow(
          'task source work projection index differs',
        );
        expect(
          f.database.query<SqliteMasterRow, [string]>('SELECT name,sql FROM sqlite_master WHERE name=?').get(index)
            ?.sql,
        ).toBe(definition);
        expect(f.store.readHostStateSnapshot(workIdentity)).toEqual(before);
      }

      f.database.exec(`DROP INDEX ${index}`);
      initializeTaskSourceBindingWorkProjectionSchema(f.database);
      expect(read()).toBeNull();
      expect(f.store.readHostStateSnapshot(workIdentity)).toEqual(before);
    },
    (completed, primaryFailure) => {
      completeRetainedClose(f, completed, primaryFailure);
    },
  );
};

const taskPreparation = () => {
  const deadline = performance.now() + 5_000;
  const f = createTaskSourceHostFixture();
  checkPreparationSync(
    () => {
      const input = { request: f.request, identity: f.identity, verifyCurrent: f.trustedVerifyCurrent };
      const absentIdentity = { ...f.identity, work_id: 'task-source-absent-work' };
      const verifyAbsent = mock(f.trustedVerifyCurrent);

      const absentInput = {
        request: { ...f.request, work_id: absentIdentity.work_id },
        identity: absentIdentity,
        verifyCurrent: verifyAbsent,
      };

      const catalogBefore = sqliteSchemaRows(f.database);
      const nativeBefore = readFixtureHostRows(f.database);
      expect(() => f.store.prepareTaskSourceBindingOperation(absentInput)).toThrow(
        'task source preparation Host work is missing',
      );
      const missingOwner = 'task source inspection Host work is missing';
      expect(() => f.store.inspectTaskSourceBindingOperation(absentInput)).toThrow(missingOwner);
      expect(() => f.store.inspectTaskSourceBindingAction(absentInput)).toThrow(missingOwner);
      expect(verifyAbsent).not.toHaveBeenCalled();
      expect(readFixtureHostRows(f.database)).toEqual(nativeBefore);
      expect(sqliteSchemaRows(f.database)).toEqual(catalogBefore);
      expect(existsSync(requiredValue(f.request.source_root, 'TaskSource proposed root'))).toBe(false);
      const expectOwnerUnchanged = taskSourceOwnerCheckpoint(f);
      expect(f.store.inspectTaskSourceBindingOperation(input)).toEqual({
        schema: 'TaskSourceBindingOperationResult/v1',
        status: 'not_found',
        operation_id: f.request.operation_id,
        request_id: f.request.request_id,
        operation: null,
        state_version: null,
      });
      expect(
        f.database.query("SELECT name FROM sqlite_master WHERE name='agent_host_task_source_binding_operation'").get(),
      ).toBeNull();
      initializeTaskSourceBindingWorkProjectionSchema(f.database);
      expect(f.store.inspectTaskSourceBindingOperation(input).status).toBe('not_found');
      expectOwnerUnchanged();
      const prepared = f.prepare();
      expect(prepared.status).toBe('prepared');
      expect(prepared.operation_id).toBe(f.request.operation_id);
      expect(prepared.request_id).toBe(f.request.request_id);
      expect(prepared.operation).toMatchObject({
        schema: 'TaskSourceBindingOperation/v1',
        status: 'prepared',
        revision: 1,
        request: f.request,
        request_digest: canonicalJsonDigest(f.request),
        authority: { source_authorization_sha256: 'c'.repeat(64), source_scope_digest: f.journal.source_scope?.digest },
      });
      expect(prepared.state_version).toEqual({ revision: 1, digest: canonicalJsonDigest(prepared.operation) });

      if (!isRecord(prepared.operation)) throw new Error('Expected a prepared operation');
      const invalidDate = { ...prepared.operation, created_at: 'not-a-date' };

      const expected = {
        operationId: f.request.operation_id,
        revision: 1,
        requestId: f.request.request_id,
        requestDigest: canonicalJsonDigest(f.request),
        digest: canonicalJsonDigest(invalidDate),
        request: f.request,
        authority: prepared.operation.authority,
      };

      expect(() => assertTaskSourceOperationRecordForPreparation(invalidDate, expected)).toThrow(
        'task source operation record integrity differs',
      );
      expect(() => assertTaskSourceOperationRecordForInspection(invalidDate, expected)).toThrow(
        'task source inspection request or current authority differs',
      );
      expect(() => assertTaskSourceOperationRecordForIssue(invalidDate, expected)).not.toThrow();

      expect(
        f.database.query<{ work_id: string }, []>('SELECT work_id FROM agent_host_task_source_binding_operation').get()
          ?.work_id,
      ).toBe(f.identity.work_id);
      expect(f.prepare()).toEqual(prepared);
      expect(f.store.inspectTaskSourceBindingOperation(input)).toEqual({ ...prepared, status: 'inspected' });

      const missing = {
        ...f.request,
        operation_id: 'task-source-not-prepared',
        request_id: 'task-source-not-prepared-request',
      };

      expect(f.store.inspectTaskSourceBindingOperation({ ...input, request: missing }).status).toBe('not_found');
      expect(() =>
        f.store.prepareTaskSourceBindingOperation({
          ...input,
          request: { ...f.request, request_id: 'changed-request' },
        }),
      ).toThrow('task source operation retry changed');

      const changedAuthority = () => ({
        source_authorization_sha256: 'd'.repeat(64),
        source_scope_digest: f.journal.source_scope!.digest,
      });

      expect(() => f.prepare(changedAuthority)).toThrow('task source operation retry changed');
      expect(() => f.store.inspectTaskSourceBindingOperation({ ...input, verifyCurrent: changedAuthority })).toThrow(
        'task source inspection request or current authority differs',
      );
      expect(() => f.database.transaction(() => f.store.inspectTaskSourceBindingOperation(input)).deferred()).toThrow(
        'nested task source operation inspection forbidden',
      );
      expect(
        f.database
          .query<{ count: number }, []>('SELECT count(*) AS count FROM agent_host_task_source_binding_operation')
          .get()?.count,
      ).toBe(1);
      expect(taskSourceBindingSideTables(f.database)).toEqual([]);
      expectOwnerUnchanged();
      expect(f.store.inspectTaskSourceBindingOperation(input)).toEqual({ ...prepared, status: 'inspected' });

      if (performance.now() >= deadline) throw new Error('TaskSource projected preparation exceeded its case deadline');
    },
    (completed, primaryFailure) => {
      completeDeadlineFixtureClose(
        f,
        completed,
        deadline,
        primaryFailure,
        'TaskSource projected cleanup exceeded its case deadline',
      );
    },
  );
};

const expiredOwner = () => {
  const expires = Date.now() + 30 * 60_000;
  const f = createTaskSourceHostFixture({ expiresAt: new Date(expires).toISOString() });
  const clock = spyOn(Date, 'now').mockReturnValue(expires + 1);
  checkPreparationSync(
    () => {
      const expectOwnerUnchanged = taskSourceOwnerCheckpoint(f);
      const verifyCurrent = mock(f.trustedVerifyCurrent);
      expect(() => f.prepare(verifyCurrent)).toThrow(/owner|expiry|expired|stale/i);
      expect(() =>
        f.store.inspectTaskSourceBindingOperation({ request: f.request, identity: f.identity, verifyCurrent }),
      ).toThrow('task source inspection owner, lease or current scope differs');
      expect(verifyCurrent).not.toHaveBeenCalled();
      expect(
        f.database.query("SELECT name FROM sqlite_master WHERE name LIKE 'agent_host_task_source_binding_%'").all(),
      ).toEqual([]);
      expectOwnerUnchanged();
    },
    (completed, primaryFailure) => {
      clock.mockRestore();
      completeOwnedCleanup(
        [
          () => {
            f.close(completed);
          },
        ],
        primaryFailure,
      );
    },
  );
};

const casDenials = async () => {
  const f = createTaskSourceHostFixture();
  await withCompletedFixtureCleanup(
    async (markCompleted) => {
      const expectOwnerUnchanged = taskSourceOwnerCheckpoint(f);
      const denial = new Error('fixture trusted verifier denied');
      expect(() =>
        f.prepare(() => {
          throw denial;
        }),
      ).toThrow(denial);

      const invalid = () => ({
        source_authorization_sha256: 'invalid',
        source_scope_digest: f.journal.source_scope!.digest,
      });

      expect(() => f.prepare(invalid)).toThrow('task source preparation authorization is invalid');
      expect(() =>
        f.store.inspectTaskSourceBindingOperation({ request: f.request, identity: f.identity, verifyCurrent: invalid }),
      ).toThrow('task source inspection authorization is invalid');

      const host = f.request.expected_host;

      for (const expected_host of [
        { ...host, work: { ...host.work, revision: host.work.revision + 1 } },
        { ...host, ledger: { ...host.ledger, revision: host.ledger.revision + 1 } },
        { ...host, journal: { ...host.journal, version: { ...host.journal.version, revision: 2 } } },
        { ...host, maintenance_generation: host.maintenance_generation + 1 },
      ]) {
        const verifyCurrent = mock(f.trustedVerifyCurrent);
        expect(() =>
          f.store.prepareTaskSourceBindingOperation({
            request: { ...f.request, expected_host },
            identity: f.identity,
            verifyCurrent,
          }),
        ).toThrow(/CAS|compare-and-swap|revision|version/i);
        expect(verifyCurrent).toHaveBeenCalledTimes(1);
        expect(
          f.database.query("SELECT name FROM sqlite_master WHERE name LIKE 'agent_host_task_source_binding_%'").all(),
        ).toEqual([]);
        expectOwnerUnchanged();
      }

      const prepared = f.prepare();
      expect(prepared.status).toBe('prepared');
      expect(() =>
        f.store.prepareTaskSourceBindingOperation({
          request: { ...f.request, operation_id: 'duplicate-request-operation' },
          identity: f.identity,
          verifyCurrent: f.trustedVerifyCurrent,
        }),
      ).toThrow('task source request ID is already bound');
      expect(f.prepare()).toEqual(prepared);
      expectOwnerUnchanged();
      markCompleted();
    },
    (completed) => [
      () => {
        f.close(completed());
      },
    ],
  );
};

const inspectOwnership = async () => {
  const deadline = performance.now() + 5_000;

  const policy = mock(async ({ request }: { request: Parameters<typeof trustedTaskSourcePolicyDecision>[0] }) => {
    expect(request.operation_id).toBe('task-source-op-expiry-after-inspect');

    return trustedTaskSourcePolicyDecision(request);
  });

  const f = createTaskSourceHostFixture({ policyVerifier: policy });
  await withCompletedFixtureCleanup(
    async (markCompleted) => {
      const { branch_ref: _branch, ...base } = f.request;
      const request = { ...base, operation: 'inspect' as const, source_root: f.root };
      const input = { request, identity: f.identity };
      const verifiedInspection = () => ({ ...input, verifyCurrent: f.trustedVerifyCurrent });
      const before = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
      const journal = f.store.readWorkSessionJournal(f.identity);
      const nativeBefore = readFixtureHostRows(f.database);
      const prepared = f.store.prepareTaskSourceBindingOperation(verifiedInspection());
      const issued = await f.store.issueTaskSourceBindingOperation(input);
      expect(issued.status).toBe('issued');
      expect(issued.command_argv).toEqual([
        ['-C', f.root, 'rev-parse', '--show-toplevel'],
        ['-C', f.root, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
        ['-C', f.root, 'branch', '--show-current'],
        ['-C', f.root, 'rev-parse', 'HEAD'],
      ]);
      expect(policy).not.toHaveBeenCalled();
      expect(readFixtureHostRows(f.database)).toEqual(nativeBefore);
      expect(await f.store.issueTaskSourceBindingOperation(input)).toEqual({
        ...issued,
        status: 'already_issued',
        command_argv: null,
      });

      const actionVersion = requiredValue(
        taskSourceBindingActionVersion(f.database, request.operation_id),
        'Issued inspection state version',
      );

      const report = taskSourceBindingReport(
        request,
        'fixture:observed-inspection',
        'observed',
        // Controlled Git observation, not an executed Git command or Source effect.
        createTaskSourceBinding({
          request,
          source_scope: requiredValue(f.journal.source_scope, 'Inspection Source scope'),
          canonical_host_common_dir: path.join(f.root, '.git'),
          git: {
            source_root: f.root,
            common_dir: path.join(f.root, '.git'),
            branch: 'main',
            head: '1'.repeat(40),
            cwd: f.root,
          },
        }),
      );

      const reportInput = { ...input, report, expectedActionStateVersion: actionVersion };
      const observed = f.store.reportTaskSourceBindingOperation(reportInput);
      expect(observed).toMatchObject({
        status: 'reported',
        command_argv: null,
        action: { report, policy_decision: null },
      });
      expect(f.store.reportTaskSourceBindingOperation(reportInput)).toEqual(observed);
      expect(f.store.prepareTaskSourceBindingOperation(verifiedInspection())).toEqual(prepared);
      expect(f.store.inspectTaskSourceBindingAction(verifiedInspection())).toEqual(observed);
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
      expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
      expect(readFixtureHostRows(f.database)).toEqual(nativeBefore);
      expect(policy).not.toHaveBeenCalled();
      expect(existsSync(path.join(f.root, 'task-source'))).toBe(false);

      const inspectRow = f.database.query<{ payload: string; digest: string }, [string]>(
        'SELECT payload,digest FROM agent_host_task_source_binding_action WHERE operation_id=?',
      );

      const inspectBefore = requiredValue(inspectRow.get(request.operation_id), 'reported inspection row');

      const started = f.store.claimWorkflowAttempt({
        identity: f.identity,
        expectedWork: before.workVersion,
        expectedLedger: before.ledgerVersion,
        expectedMaintenanceGeneration: before.maintenanceGeneration,
        stageId: 'inspect_source',
        assignmentIndex: 0,
        requestDigest: canonicalJsonDigest(report),
        lease: requiredValue(before.work.lease, 'TaskSource history owner'),
      });

      const terminal = f.store.completeWorkflowAttempt(started, { observation_digest: canonicalJsonDigest(report) });
      const withHistory = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
      expect(terminal.attempt.status).toBe('completed');
      expect(withHistory.work.execution.assignment_attempts).toEqual([terminal.attempt]);

      const proposal = {
        ...f.request,
        operation_id: f.request.operation_id + '-after-inspect',
        request_id: f.request.request_id + '-after-inspect',
        expected_host: { ...f.request.expected_host, work: withHistory.workVersion, ledger: withHistory.ledgerVersion },
      };

      const proposalInput = { request: proposal, identity: f.identity };
      const verifiedProposal = () => ({ ...proposalInput, verifyCurrent: f.trustedVerifyCurrent });
      f.store.prepareTaskSourceBindingOperation(verifiedProposal());
      expect(f.store.inspectTaskSourceBindingAction(verifiedProposal())).toEqual({
        schema: 'TaskSourceBindingActionResult/v1',
        status: 'prepared',
        operation_id: proposal.operation_id,
        request_id: proposal.request_id,
        action: null,
        state_version: null,
        command_argv: null,
      });
      expect(inspectRow.get(request.operation_id)).toEqual(inspectBefore);
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(withHistory);
      const proposalIssue = await f.store.issueTaskSourceBindingOperation(proposalInput);
      expect(proposalIssue.status).toBe('issued');
      expect(proposalIssue.command_argv).not.toBeNull();
      expect(policy).toHaveBeenCalledTimes(1);
      const reserved = presentSnapshot(f.store.readHostStateSnapshot(f.identity));

      const retainedTransition = requiredValue(
        f.database
          .query<{ payload: string; digest: string }, [string, string]>(
            'SELECT payload,digest FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?',
          )
          .get(f.store.workspaceId, proposal.operation_id),
        'retained TaskSource transition',
      );

      const transition = parseJsonRecord(retainedTransition.payload);
      expect(transition).toMatchObject({
        schema: 'TaskSourceResourceTransitionReceipt/v2',
        prior_work: withHistory.work,
        prior_work_version: withHistory.workVersion,
        successor_work_version: reserved.workVersion,
      });
      expect(canonicalJsonDigest(transition)).toBe(retainedTransition.digest);
      expect(reserved.work.execution.assignment_attempts).toEqual(withHistory.work.execution.assignment_attempts);
      expect(reserved.work.lease?.ticket_id).not.toBe(before.work.lease?.ticket_id);
      expect(reserved.ledger.tickets.find((ticket) => ticket.ticket_id === before.work.lease?.ticket_id)?.status).toBe(
        'released',
      );
      expect(
        reserved.ledger.tickets.find((ticket) => ticket.ticket_id === reserved.work.lease?.ticket_id)?.status,
      ).toBe('active');
      expect(inspectRow.get(request.operation_id)).toEqual(inspectBefore);
      expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
      expect(await f.store.issueTaskSourceBindingOperation(proposalInput)).toEqual({
        ...proposalIssue,
        status: 'already_issued',
        command_argv: null,
      });
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
      expect(existsSync(path.join(f.root, 'task-source'))).toBe(false);
      expect(performance.now()).toBeLessThan(deadline);
      markCompleted();
    },
    (completed) => [
      () => {
        f.close(false, completed() ? 'issued proposal without observation; no replay' : 'failed or timed out');

        if (performance.now() >= deadline) throw new Error('TaskSource inspection cleanup exhausted its deadline');
      },
    ],
  );
};

export {
  artifactRollback,
  releaseRollback,
  freshProjection,
  taskPreparation,
  expiredOwner,
  casDenials,
  inspectOwnership,
};
