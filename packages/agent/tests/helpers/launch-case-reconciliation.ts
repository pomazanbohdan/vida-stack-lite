import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { serviceOperationLaunchCapabilityDigest } from '../../src/config/service-operation-launch-capability.js';
import * as workspaceRaw from '../../src/config/workspace-database-raw.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  closeServiceOperationDatabase,
  openServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
  recordServiceOperationLaunchPid,
  reserveServiceOperationLaunch,
  reconcileServiceOperationCustody,
  claimReservedServiceOperationLaunch,
} from '../../src/config/service-operation-custody.js';
import { expectRejection, expectReturned } from './expect-rejection.js';
import { openCustodyFixture } from './service-custody-fixture.js';
import { replaceAdmissionGate } from '../../tooling/admission-gate-fixture.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.js';
import {
  operationId,
  requestDigest,
  retainExpectedUnknownFixture,
  pid,
  otherCapability,
  isLegacyReleaseAdapter,
} from './launch-case-support.ts';

const schemaDrift = () => {
  const fixture = openCustodyFixture('service-record-schema-change-');
  let completed = false;
  let closed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const reservation = expectReturned(() =>
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        'c'.repeat(64),
      ),
    );

    fixture.database.exec('ALTER TABLE agent_host_service_operation_custody ADD COLUMN unexpected TEXT');
    const before = fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all();

    const schema = fixture.database
      .query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'")
      .get();

    expect(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)).toThrow(
      'Service operation custody: owned service table is absent or differs',
    );
    expect(fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(before);
    expect(
      fixture.database.query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'").get(),
    ).toEqual(schema);
    expect(() =>
      recordServiceOperationLaunchPid(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        reservation.revision,
        1,
        reservation.child_capability,
      ),
    ).toThrow('Service operation custody: owned service table is absent or differs');
    expect(fixture.database.inTransaction).toBe(false);
    expect(fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(before);
    expect(
      fixture.database.query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'").get(),
    ).toEqual(schema);
    expect(() =>
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId + '-other',
        requestDigest,
        'c'.repeat(64),
      ),
    ).toThrow('Service operation custody: owned service table is absent or differs');
    expect(fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(before);
    fixture.database
      .query('UPDATE agent_host_service_operation_custody SET launch_pid=1 WHERE workspace_id=? AND operation_id=?')
      .run(fixture.workspaceId, operationId);
    const beforeClaim = fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all();
    expect(() =>
      claimReservedServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        1,
        reservation.child_capability,
      ),
    ).toThrow('Service operation custody: owned service table is absent or differs');
    expect(fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(beforeClaim);
    fixture.database
      .query('UPDATE agent_host_service_operation_custody SET launch_pid=NULL WHERE workspace_id=? AND operation_id=?')
      .run(fixture.workspaceId, operationId);
    fixture.database.exec('ALTER TABLE agent_host_service_operation_custody DROP COLUMN unexpected');

    const recorded = expectReturned(() =>
      recordServiceOperationLaunchPid(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        reservation.revision,
        1,
        reservation.child_capability,
      ),
    );

    expect(recorded.launch_pid).toBe(1);
    expect(recorded.revision).toBe(reservation.revision + 1);
    fixture.database
      .query('DELETE FROM agent_host_service_operation_custody WHERE workspace_id=? AND operation_id=?')
      .run(fixture.workspaceId, operationId);
    expect(
      expectReturned(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)),
    ).toBeNull();
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeServiceOperationDatabase(fixture.database);
          closed = true;

          return undefined;
        },
        () => {
          if (completed && closed) rmSync(fixture.root, { recursive: true, force: true });
          else retainExpectedUnknownFixture(fixture.root, 'record schema change control failed');

          return undefined;
        },
      ],
      primaryFailure,
    );
  }
};

const differentCapability = () => {
  const fixture = openCustodyFixture('service-record-wrong-capability-');
  let completed = false;

  try {
    const reservation = expectReturned(() =>
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        'c'.repeat(64),
      ),
    );

    const recorded = expectReturned(() =>
      recordServiceOperationLaunchPid(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        reservation.revision,
        pid,
        reservation.child_capability,
      ),
    );

    const before = expectReturned(() =>
      readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId),
    );

    expect(before).toEqual(recorded);
    expect(() =>
      recordServiceOperationLaunchPid(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        recorded.revision,
        pid,
        otherCapability,
      ),
    ).toThrow('Service operation custody: spawned worker pid compare-and-swap failed');
    expect(
      expectReturned(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)),
    ).toEqual(before);
    completed = true;
  } finally {
    closeServiceOperationDatabase(fixture.database);

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else retainExpectedUnknownFixture(fixture.root, 'wrong launch capability left the reservation unverified');
  }
};

const exhaustion = () => {
  const fixture = openCustodyFixture('service-revision-limit-');
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const reservation = expectReturned(() =>
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        'c'.repeat(64),
      ),
    );

    fixture.database
      .query('UPDATE agent_host_service_operation_custody SET revision=? WHERE workspace_id=? AND operation_id=?')
      .run(Number.MAX_SAFE_INTEGER, fixture.workspaceId, operationId);

    const before = expectReturned(() =>
      readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId),
    );

    expect(before?.revision).toBe(Number.MAX_SAFE_INTEGER);

    expect(() =>
      recordServiceOperationLaunchPid(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        Number.MAX_SAFE_INTEGER,
        pid,
        reservation.child_capability,
      ),
    ).toThrow('Service operation custody: custody revision limit reached');
    expect(
      expectReturned(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)),
    ).toEqual(before);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeServiceOperationDatabase(fixture.database);

          return undefined;
        },
        () => {
          if (completed) rmSync(fixture.root, { recursive: true, force: true });
          else retainExpectedUnknownFixture(fixture.root, 'revision-limit denial did not preserve the reservation');

          return undefined;
        },
      ],
      primaryFailure,
    );
  }
};

const foreignWorkspace = async () => {
  const fixture = openCustodyFixture('service-reconcile-foreign-workspace-');
  let completed = false;

  try {
    expectReturned(() =>
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        'c'.repeat(64),
      ),
    );

    const before = expectReturned(() =>
      readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId),
    );

    let verifierCalls = 0;
    await expectRejection(
      reconcileServiceOperationCustody(
        fixture.database,
        fixture.root,
        fixture.relative,
        'd'.repeat(64),
        'release-pack-worker',
        operationId,
        requestDigest,
        () => {
          verifierCalls++;

          return { phase: 'prepared', evidence_digest: 'e'.repeat(64) };
        },
      ),
      'Service operation custody: workspace database path binding differs',
    );
    expect(verifierCalls).toBe(0);
    expect(
      expectReturned(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)),
    ).toEqual(before);
    completed = true;
  } finally {
    closeServiceOperationDatabase(fixture.database);

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else retainExpectedUnknownFixture(fixture.root, 'foreign workspace binding control failed');
  }
};

const failedReservation = () => {
  const fixture = openCustodyFixture('service-reservation-rollback-fault-');
  const nativeExec = fixture.database.exec.bind(fixture.database);
  const commitError = new Error('injected reservation commit failure');
  const rollbackError = new Error('injected reservation rollback acknowledgement failure');

  const exec = spyOn(fixture.database, 'exec').mockImplementation((sql: string) => {
    if (sql === 'COMMIT') throw commitError;
    const result = nativeExec(sql);

    if (sql === 'ROLLBACK') throw rollbackError;

    return result;
  });

  try {
    let observed: unknown;

    try {
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        'c'.repeat(64),
      );
    } catch (error) {
      observed = error;
    }

    expect(observed).toBeInstanceOf(AggregateError);

    if (!(observed instanceof AggregateError)) throw new Error('Both transaction failures must be retained.');
    expect(observed.message).toBe('Service custody transaction and rollback failed.');
    expect(observed.errors).toEqual([commitError, rollbackError]);
    expect(fixture.database.inTransaction).toBe(false);
    expect(
      expectReturned(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)),
    ).toBeNull();
  } finally {
    exec.mockRestore();
    closeServiceOperationDatabase(fixture.database);
    rmSync(fixture.root, { recursive: true, force: true });
  }
};

const triggerRollback = async ({ phase, effect, error }: { phase: string; effect: string; error: string }) => {
  const fixture = openCustodyFixture();

  try {
    const prior = expectReturned(() =>
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        'c'.repeat(64),
      ),
    );

    const target = 'agent_host_service_operation_custody';

    const update =
      effect === 'delete' ? `DELETE FROM ${target}` : `UPDATE ${target} SET evidence_digest='${'d'.repeat(64)}'`;

    fixture.database.exec(
      `CREATE TRIGGER change_reconciled_custody AFTER UPDATE OF phase ON ${target} ` +
        `WHEN NEW.phase='${phase}' BEGIN ${update} ` +
        'WHERE workspace_id=NEW.workspace_id AND operation_id=NEW.operation_id; END',
    );
    await expectRejection(
      reconcileServiceOperationCustody(
        fixture.database,
        fixture.root,
        fixture.relative,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        () => {
          if (phase === 'unknown') throw new Error('Receipt remains unresolved');

          return { phase: 'prepared', evidence_digest: 'c'.repeat(64) };
        },
      ),
      error,
    );

    const reopened = expectReturned(() =>
      openServiceOperationDatabase(fixture.root, fixture.relative, fixture.workspaceId),
    );

    const { child_capability: _childCapability, ...before } = prior;

    try {
      expect(
        expectReturned(() => readServiceOperationCustodyForOperation(reopened, fixture.workspaceId, operationId)),
      ).toEqual(before);
    } finally {
      closeServiceOperationDatabase(reopened);
    }
  } finally {
    retainExpectedUnknownFixture(fixture.root, 'failed launch reconciliation retains its original reservation');
  }
};

const legacy = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'service-custody-legacy-held-'));
  const operation = 'legacy-held-operation';
  const journal = path.join(root, '.agent/work/agent-local-release/operations', operation, 'release.json');
  const before = Buffer.from('{"operation_id":"legacy-held-operation","status":"prepared"}\n');

  try {
    mkdirSync(path.dirname(journal), { recursive: true });
    writeFileSync(journal, before, { flag: 'wx' });

    const repositoryRoot = process.env.VIDA_BUN_COVERAGE_ROOT
      ? path.resolve(process.env.VIDA_BUN_COVERAGE_ROOT, '../..')
      : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

    const adapterFile = path.join(repositoryRoot, 'tooling/agent/release-local.ts');
    const loaded: unknown = createRequire(import.meta.url)(adapterFile);

    if (!isLegacyReleaseAdapter(loaded)) throw new Error('Release adapter does not expose the legacy worker APIs.');
    let launchCalls = 0;
    await expectRejection(
      loaded.reserveReleaseWorker(root, operation, () => {
        launchCalls++;

        return pid;
      }),
      'Legacy release worker launch lacks durable service custody; preserve the operation.',
    );
    await expectRejection(
      loaded.claimReleaseWorker(root, operation, pid),
      'Legacy release worker claim lacks durable service custody; preserve the operation.',
    );
    expect(launchCalls).toBe(0);
    expect(readFileSync(journal)).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const receiptFailure = async () => {
  for (const receiptFailure of [new Error('receipt observation failed after gate replacement'), undefined]) {
    const fixture = openCustodyFixture();
    let restoreOpen: (() => void) | undefined;

    try {
      expectReturned(() =>
        reserveServiceOperationLaunch(
          fixture.database,
          fixture.workspaceId,
          'release-pack-worker',
          operationId,
          requestDigest,
          'c'.repeat(64),
        ),
      );

      const before = expectReturned(() =>
        readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId),
      );

      let gateLost = false;
      let openedAfterGateLoss = 0;
      const nativeOpen = workspaceRaw.openUnadmittedWorkspaceDatabase;

      const watched = spyOn(workspaceRaw, 'openUnadmittedWorkspaceDatabase').mockImplementation((...args) => {
        if (gateLost && args[0] === fixture.root && args[1] === fixture.relative) openedAfterGateLoss++;

        return nativeOpen(...args);
      });

      restoreOpen = () => watched.mockRestore();

      const failure: unknown = await reconcileServiceOperationCustody(
        fixture.database,
        fixture.root,
        fixture.relative,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        async () => {
          await Promise.resolve();
          replaceAdmissionGate(fixture);
          gateLost = true;
          throw receiptFailure;
        },
      ).then(
        () => undefined,
        <T>(error: T) => error,
      );

      restoreOpen();
      restoreOpen = undefined;
      expect(openedAfterGateLoss).toBe(0);
      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('Both receipt and custody errors must be retained.');
      expect(failure.message).toBe('reconciliation receipt failed and UNKNOWN custody cleanup is unresolved');
      expect(failure.errors).toHaveLength(2);
      const causes: readonly unknown[] = failure.errors;
      expect(causes[0]).toBe(receiptFailure);
      const cleanupFailure = causes[1];
      expect(cleanupFailure).toBeInstanceOf(Error);

      if (!(cleanupFailure instanceof Error)) throw new Error('Cleanup error must be retained.');

      if (receiptFailure instanceof Error)
        expect(receiptFailure.message).toBe('receipt observation failed after gate replacement');
      expect(cleanupFailure.message).toBe('Project storage admission: gate file or parent was replaced');

      const reopened = expectReturned(() =>
        openServiceOperationDatabase(fixture.root, fixture.relative, fixture.workspaceId),
      );

      try {
        expect(
          expectReturned(() => readServiceOperationCustodyForOperation(reopened, fixture.workspaceId, operationId)),
        ).toEqual(before);
      } finally {
        closeServiceOperationDatabase(reopened);
      }
    } finally {
      restoreOpen?.();
      retainExpectedUnknownFixture(fixture.root, 'UNKNOWN cleanup remained unresolved after gate replacement');
    }
  }
};

const unknownCleanup = async () => {
  const fixture = openCustodyFixture('service-unknown-trigger-block-');
  let inspection: Database | undefined;
  let reconciliationStarted = false;
  const receiptFailure = new Error('receipt verification failed before UNKNOWN cleanup');

  try {
    const reservation = expectReturned(() =>
      reserveServiceOperationLaunch(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        'c'.repeat(64),
      ),
    );

    const recorded = expectReturned(() =>
      recordServiceOperationLaunchPid(
        fixture.database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        requestDigest,
        reservation.revision,
        pid,
        reservation.child_capability,
      ),
    );

    const before = expectReturned(() =>
      readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId),
    );

    expect(before).toEqual(recorded);
    fixture.database.exec(
      "CREATE TRIGGER ignore_unknown_custody_cleanup BEFORE UPDATE ON agent_host_service_operation_custody WHEN NEW.phase='unknown' BEGIN SELECT RAISE(IGNORE); END",
    );
    reconciliationStarted = true;

    const failure: unknown = await reconcileServiceOperationCustody(
      fixture.database,
      fixture.root,
      fixture.relative,
      fixture.workspaceId,
      'release-pack-worker',
      operationId,
      requestDigest,
      () => {
        throw receiptFailure;
      },
    ).then(
      () => undefined,
      <T>(error: T) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('Receipt and UNKNOWN cleanup failures must be retained.');
    expect(failure.message).toBe('reconciliation receipt failed and UNKNOWN custody cleanup is unresolved');
    expect(failure.errors).toHaveLength(2);
    expect(failure.errors[0]).toBe(receiptFailure);
    expect(failure.errors[1]).toMatchObject({
      message: 'Service operation custody: UNKNOWN reconciliation compare-and-swap failed',
    });

    inspection = new Database(path.join(fixture.root, fixture.relative));

    const persisted = inspection
      .query('SELECT * FROM agent_host_service_operation_custody WHERE workspace_id=? AND operation_id=?')
      .get(fixture.workspaceId, operationId);

    expect(persisted).toEqual(before);
    expect(persisted).toMatchObject({
      phase: 'launching',
      owner_token: expectReturned(() => serviceOperationLaunchCapabilityDigest(reservation.child_capability)),
      launch_pid: pid,
      evidence_digest: 'c'.repeat(64),
    });
  } finally {
    inspection?.close();

    if (!reconciliationStarted) closeServiceOperationDatabase(fixture.database);
    retainExpectedUnknownFixture(fixture.root, 'trigger-blocked UNKNOWN cleanup preserved the launching owner');
  }
};

export {
  schemaDrift,
  differentCapability,
  exhaustion,
  foreignWorkspace,
  failedReservation,
  triggerRollback,
  legacy,
  receiptFailure,
  unknownCleanup,
};
