import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { serviceOperationLaunchCapabilityDigest } from '../../src/config/service-operation-launch-capability.js';
import * as storageAdmission from '../../src/config/storage-read-admission.js';
import { rmSync } from 'node:fs';
import path from 'node:path';
import {
  closeServiceOperationCustody,
  closeServiceOperationCustodyHandle,
  closeServiceOperationDatabase,
  initializeServiceOperationCustodySchema,
  openServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
  recordServiceOperationLaunchPid,
  reserveServiceOperationLaunch,
  reconcileServiceOperationCustody,
  claimReservedServiceOperationLaunch,
} from '../../src/config/service-operation-custody.js';
import { expectAsyncReturned, expectRejection, expectReturned } from './expect-rejection.js';
import { openCustodyFixture } from './service-custody-fixture.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.js';
import {
  type LaunchFixture,
  operationId,
  requestDigest,
  pid,
  retainExpectedUnknownFixture,
  capability,
  type ServiceOperationProof,
  withRuntimeField,
  member,
} from './launch-case-support.ts';

type LaunchReservation = ReturnType<typeof reserveServiceOperationLaunch>;

function reopenLaunchDatabase(fixture: LaunchFixture) {
  return expectReturned(() => openServiceOperationDatabase(fixture.root, fixture.relative, fixture.workspaceId));
}

function launchCustody(fixture: LaunchFixture, operation: string = operationId) {
  const read = (db = fixture.database) =>
    expectReturned(() => readServiceOperationCustodyForOperation(db, fixture.workspaceId, operation));

  const reserve = (db = fixture.database, evidence = 'c'.repeat(64)) =>
    reserveServiceOperationLaunch(db, fixture.workspaceId, 'release-pack-worker', operation, requestDigest, evidence);

  const recordPid = (reservation: LaunchReservation, db = fixture.database) =>
    expectReturned(() =>
      recordServiceOperationLaunchPid(
        db,
        fixture.workspaceId,
        'release-pack-worker',
        operation,
        requestDigest,
        reservation.revision,
        pid,
        reservation.child_capability,
      ),
    );

  const claim = (childCapability: string, db = fixture.database) =>
    claimReservedServiceOperationLaunch(
      db,
      fixture.workspaceId,
      'release-pack-worker',
      operation,
      requestDigest,
      pid,
      childCapability,
    );

  const reconcile = (db: Database, verify: Parameters<typeof reconcileServiceOperationCustody>[7]) =>
    reconcileServiceOperationCustody(
      db,
      fixture.root,
      fixture.relative,
      fixture.workspaceId,
      'release-pack-worker',
      operation,
      requestDigest,
      verify,
    );

  const expectNonreplaceable = (db: Database, before: ReturnType<typeof read>, evidence = 'c'.repeat(64)) => {
    expect(() => reserve(db, evidence)).toThrow('operation has no exact prepared image available for one-shot launch');
    expect(read(db)).toEqual(before);
  };

  return { read, reserve, recordPid, claim, reconcile, expectNonreplaceable };
}

async function withUnknownLaunch(
  prefix: string,
  reason: string,
  check: (fixture: LaunchFixture, launch: ReturnType<typeof launchCustody>) => Promise<void>,
) {
  const fixture = openCustodyFixture(prefix);
  let failure: { error: unknown } | undefined;

  try {
    const launch = launchCustody(fixture);
    expectReturned(launch.reserve);
    await check(fixture, launch);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeServiceOperationDatabase(fixture.database);

          return undefined;
        },
        () => {
          retainExpectedUnknownFixture(fixture.root, reason);

          return undefined;
        },
      ],
      failure,
    );
  }
}

const interrupted = async (receipt: {
  fixture: string;
  name: string;
  phase: 'prepared' | 'terminal';
  evidenceDigest: string;
}) => {
  const fixture = openCustodyFixture(`interrupted-launch-${receipt.fixture}-`);
  const launch = launchCustody(fixture);
  let completed = false;

  try {
    const reservation = expectReturned(launch.reserve);

    launch.recordPid(reservation);

    const row = await expectAsyncReturned(() =>
      launch.reconcile(fixture.database, () => ({ phase: receipt.phase, evidence_digest: receipt.evidenceDigest })),
    );

    expect(row.phase).toBe(receipt.phase);
    expect(row.owner_token).toBeNull();
    expect(row.evidence_digest).toBe(receipt.evidenceDigest);
    expect(row.revision).toBe(reservation.revision + 2);

    const reopened = reopenLaunchDatabase(fixture);

    let unexpectedHandle: ReturnType<typeof claimReservedServiceOperationLaunch> | undefined;
    let assertionFailure: { error: unknown } | undefined;

    try {
      const persisted = launch.read(reopened);

      expect(persisted).toEqual(row);
      expect(persisted?.phase).toBe(receipt.phase);
      expect(persisted?.evidence_digest).toBe(receipt.evidenceDigest);
      expect(persisted?.revision).toBe(reservation.revision + 2);
      expect(() => (unexpectedHandle = launch.claim(reservation.child_capability, reopened))).toThrow(
        'worker does not match the exact one-shot launch reservation',
      );
    } catch (error) {
      assertionFailure = { error };
    } finally {
      completeOwnedCleanup(
        [
          () => {
            if (unexpectedHandle) closeServiceOperationCustodyHandle(unexpectedHandle);
            else closeServiceOperationDatabase(reopened);
          },
        ],
        assertionFailure,
      );
    }

    if (assertionFailure) throw assertionFailure.error;
    completed = true;
  } finally {
    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else
      console.error('SERVICE_CUSTODY_FIXTURE_RETAINED', {
        root: fixture.root,
        reason: 'interrupted-launch denial assertion or connection close did not complete',
      });
  }
};

const ambiguous = async () => {
  const fixture = openCustodyFixture();
  const launch = launchCustody(fixture);

  try {
    const reservation = expectReturned(launch.reserve);

    await expectRejection(
      launch.reconcile(fixture.database, () => {
        throw new Error('ambiguous effect observation');
      }),
      'ambiguous effect observation',
    );

    const reopened = reopenLaunchDatabase(fixture);

    try {
      const row = launch.read(reopened);

      expect(row?.phase).toBe('unknown');
      expect(row?.operation_id).toBe(operationId);
      expect(row?.owner_token).toBeNull();
      expect(row?.launch_pid).toBeNull();
      expect(() => launch.claim(reservation.child_capability, reopened)).toThrow(
        'worker does not match the exact one-shot launch reservation',
      );
      expect(launch.read(reopened)).toEqual(row);
    } finally {
      closeServiceOperationDatabase(reopened);
    }
  } finally {
    retainExpectedUnknownFixture(fixture.root, 'ambiguous interrupted launch reconciled to UNKNOWN');
  }
};

const claimIdentity = () => {
  const fixture = openCustodyFixture();
  const launch = launchCustody(fixture);

  try {
    expect(() => launch.claim(capability)).toThrow('worker does not match the exact one-shot launch reservation');
    expect(launch.read()).toBeNull();

    const reservation = expectReturned(launch.reserve);

    launch.recordPid(reservation);

    const before = launch.read();

    const owner = {
      kind: 'release-pack-worker' as const,
      operation: operationId,
      digest: requestDigest,
      childPid: pid,
      childCap: reservation.child_capability,
    };

    for (const identity of [
      { ...owner, kind: 'release-worker' as const },
      { ...owner, operation: 'different-operation' },
      { ...owner, digest: 'd'.repeat(64) },
      { ...owner, childPid: pid + 1 },
    ]) {
      expect(() =>
        claimReservedServiceOperationLaunch(
          fixture.database,
          fixture.workspaceId,
          identity.kind,
          identity.operation,
          identity.digest,
          identity.childPid,
          identity.childCap,
        ),
      ).toThrow('worker does not match the exact one-shot launch reservation');
    }

    expect(() => launch.claim('not-a-capability')).toThrow('Service operation launch capability is invalid.');
    expect(launch.read()).toEqual(before);
  } finally {
    closeServiceOperationDatabase(fixture.database);
    rmSync(fixture.root, { recursive: true, force: true });
  }
};

const mismatch = async () => {
  const fixture = openCustodyFixture();
  const launch = launchCustody(fixture);

  try {
    const reservation = expectReturned(launch.reserve);

    await expectRejection(
      launch.reconcile(fixture.database, () => ({ phase: 'prepared', evidence_digest: 'd'.repeat(64) })),
      /exact prepared beforeimage/u,
    );

    const reopened = reopenLaunchDatabase(fixture);

    try {
      const row = launch.read(reopened);

      expect(row?.operation_id).toBe(operationId);
      expect(row?.phase).toBe('unknown');
      expect(row?.owner_token).toBeNull();
      expect(row?.launch_pid).toBeNull();
      expect(() => launch.claim(reservation.child_capability, reopened)).toThrow(
        'worker does not match the exact one-shot launch reservation',
      );
    } finally {
      closeServiceOperationDatabase(reopened);
    }

    const unknownSource = reopenLaunchDatabase(fixture);

    const recovered = await expectAsyncReturned(() =>
      launch.reconcile(unknownSource, () => ({ phase: 'prepared', evidence_digest: 'e'.repeat(64) })),
    );

    expect(recovered).toBeObject();

    if (!recovered) throw new Error('Expected the persisted UNKNOWN operation to reconcile from a fresh receipt.');
    expect(recovered.phase).toBe('prepared');
    expect(recovered.evidence_digest).toBe('e'.repeat(64));
    expect(recovered.owner_token).toBeNull();
    expect(recovered.launch_pid).toBeNull();
  } finally {
    retainExpectedUnknownFixture(
      fixture.root,
      'prepared receipt mismatch persisted UNKNOWN before a fresh receipt retry',
    );
  }
};

const unresolved = async () => {
  await withUnknownLaunch(
    'service-unresolved-receipt-diagnostic-',
    'unresolved receipt remained UNKNOWN',
    async (fixture, launch) => {
      const unresolvedProof: ServiceOperationProof = { phase: 'prepared', evidence_digest: 'e'.repeat(64) };
      withRuntimeField(unresolvedProof, 'phase', 'unknown');

      await expectRejection(
        launch.reconcile(fixture.database, () => unresolvedProof),
        'Service operation custody: existing operation receipt is unresolved',
      );

      const reader = reopenLaunchDatabase(fixture);

      try {
        const row = launch.read(reader);

        expect(row).toBeObject();

        if (!row) throw new Error('Expected the unresolved receipt to persist UNKNOWN custody.');
        expect(row.phase).toBe('unknown');
        expect(row.owner_token).toBeNull();
        expect(row.launch_pid).toBeNull();
        expect(row.evidence_digest).toBeNull();
      } finally {
        closeServiceOperationDatabase(reader);
      }
    },
  );
};

const invalidReceipt = async () => {
  await withUnknownLaunch(
    'service-invalid-receipt-digest-',
    'invalid receipt digest persisted UNKNOWN custody',
    async (fixture, launch) => {
      const before = launch.read();

      expect(before).toBeObject();

      if (!before) throw new Error('Expected the exact launching reservation before receipt validation.');
      await expectRejection(
        launch.reconcile(fixture.database, () => ({ phase: 'prepared', evidence_digest: 'not-a-digest' })),
        'Service operation custody: existing operation receipt digest is invalid',
      );

      const reader = reopenLaunchDatabase(fixture);

      try {
        const row = launch.read(reader);

        expect(row).toBeObject();

        if (!row) throw new Error('Expected invalid receipt cleanup to persist UNKNOWN custody.');
        expect(row).toMatchObject({
          workspace_id: fixture.workspaceId,
          owner_kind: 'release-pack-worker',
          operation_id: operationId,
          request_digest: requestDigest,
          revision: before.revision + 1,
          phase: 'unknown',
          owner_token: null,
          evidence_digest: null,
          launch_pid: null,
        });
      } finally {
        closeServiceOperationDatabase(reader);
      }
    },
  );
};

const lease = async () => {
  const fixture = openCustodyFixture();
  const launch = launchCustody(fixture);
  let handle: ReturnType<typeof claimReservedServiceOperationLaunch> | undefined;
  let retryDatabase: Database | undefined;
  let retryReader: Database | undefined;
  let restoreExec: (() => void) | undefined;
  let fixtureDatabaseClosed = false;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const reservation = expectReturned(launch.reserve);

    launch.recordPid(reservation);
    handle = expectReturned(() => launch.claim(reservation.child_capability));

    const before = launch.read();

    expect(before).toBeDefined();
    expect(before).not.toBeNull();

    if (before === undefined || before === null) return;

    const reconciliationDatabase = reopenLaunchDatabase(fixture);

    const nativeExec = member(Database.prototype, 'exec');
    const gatePath = path.join(fixture.root, '.vida', storageAdmission.STORAGE_ADMISSION_GATE_FILE);
    let exclusiveAttempts = 0;
    let immediateTimeouts = 0;

    const watchedExec = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, sql: string) {
      if (path.resolve(this.filename) === gatePath && sql === 'BEGIN EXCLUSIVE') {
        exclusiveAttempts++;
        nativeExec.call(this, 'PRAGMA busy_timeout=0');
        immediateTimeouts++;
      }

      return nativeExec.call(this, sql);
    });

    restoreExec = () => watchedExec.mockRestore();
    let verifierRan = false;
    await expectRejection(
      launch.reconcile(reconciliationDatabase, () => {
        verifierRan = true;

        return { phase: 'prepared', evidence_digest: 'c'.repeat(64) };
      }),
      /locked|busy/iu,
    );
    restoreExec();
    restoreExec = undefined;
    expect(exclusiveAttempts).toBe(1);
    expect(immediateTimeouts).toBe(1);
    expect(verifierRan).toBe(false);
    expect(() => reconciliationDatabase.query('SELECT 1').get()).toThrow();
    expect(launch.read()).toEqual(before);

    const releasedHandle = handle!;
    handle = undefined;
    expectReturned(() => closeServiceOperationCustodyHandle(releasedHandle));
    fixtureDatabaseClosed = true;
    retryDatabase = reopenLaunchDatabase(fixture);
    let retryVerifierCalls = 0;

    const reconciled = await expectAsyncReturned(() =>
      launch
        .reconcile(retryDatabase!, () => {
          retryVerifierCalls++;

          return { phase: 'prepared', evidence_digest: 'c'.repeat(64) };
        })
        .finally(() => {
          retryDatabase = undefined;
        }),
    );

    expect(retryVerifierCalls).toBe(1);
    expect(reconciled.phase).toBe('prepared');
    expect(reconciled.revision).toBe(before.revision + 1);
    retryReader = reopenLaunchDatabase(fixture);
    expect(launch.read(retryReader)).toEqual(reconciled);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          restoreExec?.();

          return undefined;
        },
        () => {
          if (handle) closeServiceOperationCustodyHandle(handle);
          else if (!fixtureDatabaseClosed) closeServiceOperationDatabase(fixture.database);

          return undefined;
        },
        () => {
          if (retryDatabase) closeServiceOperationDatabase(retryDatabase);

          return undefined;
        },
        () => {
          if (retryReader) closeServiceOperationDatabase(retryReader);

          return undefined;
        },
      ],
      primaryFailure,
    );

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('SERVICE_CUSTODY_ACTIVE_CHILD_LEASE_FIXTURE_RETAINED', fixture.root);
  }
};

const reconcile = async () => {
  for (const receiptPhase of ['prepared', 'terminal'] as const) {
    const fixture = openCustodyFixture(`closed-child-${receiptPhase}-`);
    const launch = launchCustody(fixture);

    try {
      const reservation = expectReturned(launch.reserve);

      expect(reservation.owner_token).toBe(
        createHash('sha256').update(reservation.child_capability, 'utf8').digest('hex'),
      );
      launch.recordPid(reservation);

      const handle = expectReturned(() => launch.claim(reservation.child_capability));

      const inFlight = launch.read();

      expect(inFlight?.phase).toBe('in_flight');
      expectReturned(() => closeServiceOperationCustodyHandle(handle));
      expect(() => closeServiceOperationCustodyHandle(handle)).toThrow(
        'Service operation custody: live operation handle is required',
      );

      const source = reopenLaunchDatabase(fixture);

      expect(launch.read(source)).toEqual(inFlight);

      const reconciled = await expectAsyncReturned(() =>
        launch.reconcile(source, (row) => {
          expect(row.operation_id).toBe(operationId);
          expect(row.request_digest).toBe(requestDigest);
          expect(row.phase).toBe('in_flight');

          return { phase: receiptPhase, evidence_digest: 'e'.repeat(64) };
        }),
      );

      expect(reconciled).toBeObject();
      expect(reconciled.operation_id).toBe(operationId);
      expect(reconciled.phase).toBe(receiptPhase);
      expect(reconciled.evidence_digest).toBe('e'.repeat(64));

      const reopened = reopenLaunchDatabase(fixture);

      try {
        const persisted = launch.read(reopened);

        expect(persisted).toEqual(reconciled);
        expect(persisted?.phase).toBe(receiptPhase);
        expect(persisted?.evidence_digest).toBe('e'.repeat(64));
      } finally {
        closeServiceOperationDatabase(reopened);
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
};

const unknownOwner = async () => {
  const fixture = openCustodyFixture();
  const launch = launchCustody(fixture);

  try {
    const launching = expectReturned(launch.reserve);

    const launchingBefore = launch.read();

    launch.expectNonreplaceable(fixture.database, launchingBefore);
    const unknownOperation = 'unknown-operation';

    const unresolved = launchCustody(fixture, unknownOperation);
    const unknownLaunch = expectReturned(unresolved.reserve);

    await expectRejection(
      unresolved.reconcile(fixture.database, () => {
        throw new Error('unresolved receipt');
      }),
      'unresolved receipt',
    );

    const reopened = reopenLaunchDatabase(fixture);

    let reopenedClosed = false;
    let terminalHandle: ReturnType<typeof claimReservedServiceOperationLaunch> | undefined;

    try {
      const unknownBefore = unresolved.read(reopened);

      expect(unknownBefore?.phase).toBe('unknown');
      unresolved.expectNonreplaceable(reopened, unknownBefore);
      const terminalOperation = 'terminal-operation';

      const terminal = launchCustody(fixture, terminalOperation);
      const terminalLaunch = expectReturned(() => terminal.reserve(reopened));

      terminal.recordPid(terminalLaunch, reopened);

      const completedHandle = expectReturned(() => terminal.claim(terminalLaunch.child_capability, reopened));

      terminalHandle = completedHandle;
      expectReturned(() => closeServiceOperationCustody(completedHandle, 'terminal', 'f'.repeat(64)));

      const terminalBefore = terminal.read(reopened);

      terminal.expectNonreplaceable(reopened, terminalBefore, 'f'.repeat(64));
      expectReturned(() => closeServiceOperationCustodyHandle(completedHandle));
      reopenedClosed = true;
      expect(launching.child_capability).not.toBe(unknownLaunch.child_capability);
    } finally {
      if (!reopenedClosed) {
        if (terminalHandle) closeServiceOperationCustodyHandle(terminalHandle);
        else closeServiceOperationDatabase(reopened);
      }
    }
  } finally {
    retainExpectedUnknownFixture(fixture.root, 'UNKNOWN launch reservation remains nonreplaceable');
  }
};

const reserveAgain = () => {
  const fixture = openCustodyFixture();
  const launch = launchCustody(fixture);
  let originalClosed = false;
  let handle: ReturnType<typeof claimReservedServiceOperationLaunch> | undefined;
  let reopened: ReturnType<typeof openServiceOperationDatabase> | undefined;

  try {
    expectReturned(() => initializeServiceOperationCustodySchema(fixture.database));

    const first = expectReturned(launch.reserve);

    launch.recordPid(first);

    const firstHandle = expectReturned(() => launch.claim(first.child_capability));

    handle = firstHandle;

    const preparedRevision = expectReturned(() =>
      closeServiceOperationCustody(firstHandle, 'prepared', 'e'.repeat(64)),
    );

    expectReturned(() => closeServiceOperationCustodyHandle(firstHandle));
    handle = undefined;
    originalClosed = true;

    const preparedDatabase = reopenLaunchDatabase(fixture);

    reopened = preparedDatabase;

    const second = expectReturned(() => launch.reserve(preparedDatabase, 'e'.repeat(64)));

    expect(second.phase).toBe('launching');
    expect(second.revision).toBe(preparedRevision + 1);
    expect(second.child_capability).not.toBe(first.child_capability);
    expect(second.owner_token).toBe(
      expectReturned(() => serviceOperationLaunchCapabilityDigest(second.child_capability)),
    );

    const persisted = launch.read(preparedDatabase);

    expect(persisted?.phase).toBe('launching');
    expect(persisted?.revision).toBe(second.revision);
    expect(persisted?.owner_token).toBe(second.owner_token);
    launch.recordPid(second, preparedDatabase);

    const secondHandle = expectReturned(() => launch.claim(second.child_capability, preparedDatabase));

    handle = secondHandle;
    expectReturned(() => closeServiceOperationCustody(secondHandle, 'prepared', 'e'.repeat(64)));
    expectReturned(() => closeServiceOperationCustodyHandle(secondHandle));
    handle = undefined;
    reopened = undefined;
  } finally {
    if (handle) closeServiceOperationCustodyHandle(handle);
    else if (!originalClosed) closeServiceOperationDatabase(fixture.database);

    if (reopened) closeServiceOperationDatabase(reopened);
    rmSync(fixture.root, { recursive: true, force: true });
  }
};

export {
  interrupted,
  ambiguous,
  claimIdentity,
  mismatch,
  unresolved,
  invalidReceipt,
  lease,
  reconcile,
  unknownOwner,
  reserveAgain,
};
