import { expect } from 'bun:test';
import {
  serviceOperationLaunchCapabilityDigest,
  serviceOperationLaunchCapabilityMatches,
  serviceOperationLaunchClaimMatches,
} from '../../src/config/service-operation-launch-capability.js';
import * as storageAdmission from '../../src/config/storage-read-admission.js';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  closeServiceOperationCustody,
  closeServiceOperationCustodyHandle,
  closeServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
  recordServiceOperationLaunchPid,
  reserveServiceOperationLaunch,
  claimReservedServiceOperationLaunch,
} from '../../src/config/service-operation-custody.js';
import { expectReturned } from './expect-rejection.js';
import { openCustodyFixture } from './service-custody-fixture.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.js';
import {
  type LaunchFixture,
  retainExpectedUnknownFixture,
  operationId,
  requestDigest,
  type LaunchingImage,
  workspaceId,
  pid,
  capability,
  otherCapability,
  launchingRow,
  withRuntimeField,
} from './launch-case-support.ts';

function withLaunchFixture(
  prefix: string,
  reason: string,
  check: (fixture: LaunchFixture) => void,
  options: {
    beforeClose?: (fixture: LaunchFixture) => undefined;
    close?: (fixture: LaunchFixture) => undefined;
  } = {},
) {
  const fixture = openCustodyFixture(prefix);
  let completed = false;
  let failure: { error: unknown } | undefined;

  try {
    check(fixture);
    completed = true;
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    const { beforeClose, close } = options;
    completeOwnedCleanup(
      [
        ...(beforeClose ? [() => beforeClose(fixture)] : []),
        () => {
          if (close) close(fixture);
          else closeServiceOperationDatabase(fixture.database);

          return undefined;
        },
      ],
      failure,
    );

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else retainExpectedUnknownFixture(fixture.root, reason);
  }
}

function launchKey(fixture: LaunchFixture, id = operationId, workspace = fixture.workspaceId) {
  return [fixture.database, workspace, 'release-pack-worker', id, requestDigest] as const;
}

function reserveLaunch(fixture: LaunchFixture, id = operationId, workspace = fixture.workspaceId) {
  return reserveServiceOperationLaunch(...launchKey(fixture, id, workspace), 'c'.repeat(64));
}

function claimLaunch(
  fixture: LaunchFixture,
  child: string,
  processId: number,
  id = operationId,
  workspace = fixture.workspaceId,
) {
  return claimReservedServiceOperationLaunch(...launchKey(fixture, id, workspace), processId, child);
}

function readLaunch(fixture: LaunchFixture) {
  return expectReturned(() =>
    readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId),
  );
}

function expectEmptyCustody(fixture: LaunchFixture) {
  expect(
    Number(
      fixture.database
        .query<{ count: number | bigint }, []>('SELECT COUNT(*) AS count FROM agent_host_service_operation_custody')
        .get()?.count,
    ),
  ).toBe(0);
}

function matchesLaunch(row: LaunchingImage, child: string) {
  return expectReturned(() =>
    serviceOperationLaunchClaimMatches(row, workspaceId, 'release-pack-worker', operationId, requestDigest, pid, child),
  );
}

function expectLaunchIdentity(fixture: LaunchFixture, row: ReturnType<typeof readLaunch>) {
  expect(row).not.toBeNull();
  expect(row).toBeTypeOf('object');
  expect(row?.workspace_id).toBe(fixture.workspaceId);
  expect(row?.owner_kind).toBe('release-pack-worker');
  expect(row?.operation_id).toBe(operationId);
  expect(row?.request_digest).toBe(requestDigest);
}

function expectUnchangedLaunch(fixture: LaunchFixture, expected: ReturnType<typeof readLaunch>) {
  const actual = readLaunch(fixture);
  expect(actual).not.toBeNull();
  expect(actual).toBeTypeOf('object');
  expect(actual).toEqual(expected);
}

const operationKeys = () => {
  withLaunchFixture('service-operation-key-boundaries-', 'operation key boundary control failed', (fixture) => {
    const invalidWorkspace = 'Service operation custody: workspace identity is invalid';

    for (const valid of ['a', '0', 'a'.repeat(96), 'a' + '-'.repeat(95)]) {
      expect(
        expectReturned(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, valid)),
      ).toBeNull();
    }

    const invalidOperation = 'Service operation custody: operation identity is invalid';

    for (const invalid of [
      '',
      '-operation',
      '!operation',
      'Operation',
      'operation!',
      'a'.repeat(97),
      ...['\n', '\r', '\r\n', '\u2028', '\u2029'].map((ending) => operationId + ending),
    ]) {
      expect(() => reserveLaunch(fixture, invalid)).toThrow(invalidOperation);
      expect(() => claimLaunch(fixture, capability, 1, invalid)).toThrow(invalidOperation);
      expect(() => recordServiceOperationLaunchPid(...launchKey(fixture, invalid), 1, 1, capability)).toThrow(
        invalidOperation,
      );
      expect(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, invalid)).toThrow(
        invalidOperation,
      );
      expectEmptyCustody(fixture);
    }

    expect(() => reserveLaunch(fixture, operationId, 'g'.repeat(64))).toThrow(invalidWorkspace);
    expect(() => claimLaunch(fixture, capability, 1, operationId, 'g'.repeat(64))).toThrow(invalidWorkspace);
  });
};

const staleConnection = (closedThrough: 'service' | 'admission') => {
  withLaunchFixture('service-closed-binding-', 'closed service binding control failed', (fixture) => {
    expectReturned(() =>
      closedThrough === 'service'
        ? closeServiceOperationDatabase(fixture.database)
        : storageAdmission.closeWorkspaceDatabaseWithAdmission(fixture.database),
    );

    const message =
      closedThrough === 'service'
        ? 'Service operation custody: workspace database binding differs'
        : 'Project storage admission: workspace database lacks a live paired admission lease';

    expect(() => reserveLaunch(fixture)).toThrow(message);
    expect(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)).toThrow(
      message,
    );
    expect(() => claimLaunch(fixture, capability, 1)).toThrow(message);
  });
};

const wrongWorkspace = () => {
  const fixture = openCustodyFixture('service-wrong-workspace-binding-');
  let completed = false;
  let failure: { error: unknown } | undefined;

  try {
    expect(() => reserveLaunch(fixture, operationId, 'c'.repeat(64))).toThrow(
      'Service operation custody: workspace database binding differs',
    );
    expectEmptyCustody(fixture);
    expect(readLaunch(fixture)).toBeNull();
    completed = true;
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
          if (completed) rmSync(fixture.root, { recursive: true, force: true });
          else retainExpectedUnknownFixture(fixture.root, 'wrong workspace binding control failed');

          return undefined;
        },
      ],
      failure,
    );
  }
};

const requestDefects = () => {
  withLaunchFixture('service-stored-row-boundaries-', 'stored row boundary control failed', (fixture) => {
    expectReturned(() => reserveLaunch(fixture));

    const prepared = {
      digest: requestDigest,
      revision: 1,
      token: null,
      phase: 'prepared',
      evidence: 'c'.repeat(64),
      message: 'stored operation custody row is invalid',
    };

    const inFlight = { ...prepared, phase: 'in_flight', evidence: null };
    const badEvidence = { ...prepared, message: 'stored operation evidence is invalid' };

    for (const row of [
      { ...prepared, digest: 'g'.repeat(64) },
      { ...prepared, revision: 1.5 },
      { ...prepared, revision: 0 },
      { ...inFlight, token: '!' + capability },
      { ...inFlight, token: capability + 'x' },
      { ...badEvidence, evidence: 'g'.repeat(64) },
      { ...badEvidence, evidence: null },
      { ...badEvidence, phase: 'unknown' },
    ]) {
      // Model malformed persisted data without changing the owned table schema.
      fixture.database.exec('PRAGMA ignore_check_constraints=ON');

      try {
        fixture.database
          .query(
            'UPDATE agent_host_service_operation_custody SET request_digest=?,revision=?,owner_token=?,phase=?,evidence_digest=?,launch_pid=NULL WHERE workspace_id=? AND operation_id=?',
          )
          .run(row.digest, row.revision, row.token, row.phase, row.evidence, fixture.workspaceId, operationId);
      } finally {
        fixture.database.exec('PRAGMA ignore_check_constraints=OFF');
      }

      const before = fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all();
      expect(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)).toThrow(
        'Service operation custody: ' + row.message,
      );
      expect(fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(before);
    }

    fixture.database
      .query('DELETE FROM agent_host_service_operation_custody WHERE workspace_id=? AND operation_id=?')
      .run(fixture.workspaceId, operationId);
    expect(readLaunch(fixture)).toBeNull();
  });
};

const missingCapability = () => {
  withLaunchFixture(
    'service-launching-without-capability-',
    'launching row without capability control failed',
    (fixture) => {
      const reservation = expectReturned(() => reserveLaunch(fixture));

      fixture.database
        .query(
          'UPDATE agent_host_service_operation_custody SET owner_token=NULL WHERE workspace_id=? AND operation_id=?',
        )
        .run(fixture.workspaceId, operationId);

      const before = readLaunch(fixture);

      expect(before).toBeObject();

      if (!before) throw new Error('Expected a readable launching row without a child capability.');
      expect(before).toMatchObject({
        workspace_id: fixture.workspaceId,
        owner_kind: 'release-pack-worker',
        operation_id: operationId,
        request_digest: requestDigest,
        revision: reservation.revision,
        phase: 'launching',
        owner_token: null,
        launch_pid: null,
      });
      expect(() => claimLaunch(fixture, reservation.child_capability, pid)).toThrow(
        'Service operation custody: worker does not match the exact one-shot launch reservation',
      );
      expect(readLaunch(fixture)).toEqual(before);
    },
  );
};

const openTransaction = () => {
  withLaunchFixture(
    'service-nested-transaction-',
    'nested transaction denial control failed',
    (fixture) => {
      fixture.database.exec('BEGIN IMMEDIATE');
      expect(() => reserveLaunch(fixture)).toThrow('Service operation custody: nested transaction is forbidden');
      expect(fixture.database.inTransaction).toBe(true);
      expect(readLaunch(fixture)).toBeNull();
      fixture.database.exec('ROLLBACK');
    },
    {
      beforeClose: (fixture) => {
        if (fixture.database.inTransaction) fixture.database.exec('ROLLBACK');

        return undefined;
      },
    },
  );
};

const ownerClose = () => {
  let handle: ReturnType<typeof claimReservedServiceOperationLaunch> | undefined;
  withLaunchFixture(
    'service-close-cas-denial-',
    'owner close CAS denial control failed',
    (fixture) => {
      const reservation = expectReturned(() => reserveLaunch(fixture));

      expectReturned(() =>
        recordServiceOperationLaunchPid(...launchKey(fixture), reservation.revision, 1, reservation.child_capability),
      );

      const claimed = expectReturned(() => claimLaunch(fixture, reservation.child_capability, 1));

      handle = claimed;
      expect(claimed.database).toBe(fixture.database);
      expect(Object.isFrozen(claimed)).toBe(true);

      const before = readLaunch(fixture);

      fixture.database.exec(
        "CREATE TRIGGER suppress_owner_close BEFORE UPDATE ON agent_host_service_operation_custody WHEN OLD.phase='in_flight' AND NEW.phase='prepared' BEGIN SELECT RAISE(IGNORE); END",
      );
      expect(() => closeServiceOperationCustody(claimed, 'prepared', 'c'.repeat(64))).toThrow(
        'Service operation custody: owner compare-and-swap failed',
      );
      expect(fixture.database.inTransaction).toBe(false);
      expect(readLaunch(fixture)).toEqual(before);
      fixture.database.exec('DROP TRIGGER suppress_owner_close');
      expectReturned(() => closeServiceOperationCustody(claimed, 'prepared', 'c'.repeat(64)));
      expect(readLaunch(fixture)?.phase).toBe('prepared');
    },
    {
      close: (fixture) => {
        if (handle) closeServiceOperationCustodyHandle(handle);
        else closeServiceOperationDatabase(fixture.database);

        return undefined;
      },
    },
  );
};

const physicalIdentity = () => {
  const fixtures: ReturnType<typeof openCustodyFixture>[] = [];
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    fixtures.push(openCustodyFixture());
    fixtures.push(openCustodyFixture());
    const [first, second] = fixtures;

    if (!first || !second) throw new Error('Expected two custody fixtures');
    expect(readFileSync(path.join(first.root, 'agent-runtime.config.v1.yaml'))).toEqual(
      readFileSync(path.join(second.root, 'agent-runtime.config.v1.yaml')),
    );
    expect(first.root).not.toBe(second.root);
    expect(first.workspaceId).not.toBe(second.workspaceId);
    first.database.exec('CREATE TABLE fixture_isolation (value TEXT)');
    expect(second.database.query("SELECT name FROM sqlite_master WHERE name='fixture_isolation'").get()).toBeNull();
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      fixtures.map((fixture) => (): undefined => {
        try {
          closeServiceOperationDatabase(fixture.database);
        } catch (error) {
          console.error('Retained custody fixture after close failure: ' + fixture.root);
          throw error;
        }

        if (completed) rmSync(fixture.root, { recursive: true, force: true });
        else console.error('Retained failed custody fixture isolation control: ' + fixture.root);

        return undefined;
      }),
      primaryFailure,
    );
  }
};

const issuedDigest = () => {
  const digest = expectReturned(() => serviceOperationLaunchCapabilityDigest(capability));
  expect(expectReturned(() => serviceOperationLaunchCapabilityMatches(digest, capability))).toBe(true);
  expect(expectReturned(() => serviceOperationLaunchCapabilityMatches(digest, otherCapability))).toBe(false);
  expect(expectReturned(() => serviceOperationLaunchCapabilityMatches(digest, undefined))).toBe(false);
};

const reusedPid = () => {
  const row = launchingRow();
  expect(matchesLaunch(row, otherCapability)).toBe(false);
};

const exactReservation = () => {
  expect(matchesLaunch(launchingRow(), capability)).toBe(true);
};

const consumedReservation = () => {
  const consumed = launchingRow({
    owner_token: '33333333-3333-4333-8333-333333333333',
    phase: 'in_flight',
    evidence_digest: null,
    launch_pid: null,
    revision: 3,
  });

  expect(matchesLaunch(consumed, capability)).toBe(false);
};

const capabilityMismatch = () => {
  const fixture = openCustodyFixture();
  let closed = false;

  try {
    const reservation = expectReturned(() => reserveLaunch(fixture));

    const launching = {
      workspace_id: fixture.workspaceId,
      owner_kind: 'release-pack-worker',
      operation_id: operationId,
      request_digest: requestDigest,
      phase: 'launching',
      evidence_digest: 'c'.repeat(64),
    };

    expect(reservation).toMatchObject({ ...launching, revision: 1, launch_pid: null });
    expect(reservation.child_capability).toBeTypeOf('string');

    const recorded = expectReturned(() =>
      recordServiceOperationLaunchPid(...launchKey(fixture), reservation.revision, pid, reservation.child_capability),
    );

    expect(recorded).toMatchObject({ ...launching, revision: reservation.revision + 1, launch_pid: pid });

    const before = readLaunch(fixture);

    expectLaunchIdentity(fixture, before);
    expect(before?.phase).toBe('launching');
    expect(before?.launch_pid).toBe(pid);
    expect(before?.evidence_digest).toBe('c'.repeat(64));
    expect(before?.owner_token).toBe(
      expectReturned(() => serviceOperationLaunchCapabilityDigest(reservation.child_capability)),
    );
    expect(before?.owner_token).not.toBe(reservation.child_capability);

    for (const [attemptedCapability, expectedFailure] of [
      [undefined, 'Service operation launch capability is invalid.'],
      [otherCapability, 'worker does not match the exact one-shot launch reservation'],
    ] as const) {
      const capabilityInput = { value: reservation.child_capability };
      withRuntimeField(capabilityInput, 'value', attemptedCapability);

      expect(() => claimLaunch(fixture, capabilityInput.value, pid)).toThrow(expectedFailure);

      expectUnchangedLaunch(fixture, before);
    }

    fixture.database.exec(
      'CREATE TRIGGER ignore_worker_claim BEFORE UPDATE ON agent_host_service_operation_custody ' +
        "WHEN OLD.phase='launching' AND NEW.phase='in_flight' BEGIN SELECT RAISE(IGNORE); END",
    );
    expect(() => claimLaunch(fixture, reservation.child_capability, pid)).toThrow(
      'Service operation custody: one-shot worker claim compare-and-swap failed',
    );
    expect(fixture.database.inTransaction).toBe(false);
    expect(readLaunch(fixture)).toEqual(before);
    fixture.database.exec('DROP TRIGGER ignore_worker_claim');

    const handle = expectReturned(() => claimLaunch(fixture, reservation.child_capability, pid));

    const consumed = readLaunch(fixture);

    expectLaunchIdentity(fixture, consumed);
    expect(consumed?.phase).toBe('in_flight');
    expect(consumed?.revision).toBe(before!.revision + 1);
    expect(consumed?.launch_pid).toBeNull();
    expect(consumed?.evidence_digest).toBeNull();
    expect(consumed?.owner_token).not.toBe(before?.owner_token);
    expect(() => claimLaunch(fixture, reservation.child_capability, pid)).toThrow(
      'worker does not match the exact one-shot launch reservation',
    );

    expectUnchangedLaunch(fixture, consumed);
    const unknownRevision = expectReturned(() => closeServiceOperationCustody(handle, 'unknown', null));

    const unknown = readLaunch(fixture);

    expect(unknown?.phase).toBe('unknown');
    expect(unknown?.revision).toBe(unknownRevision);
    expect(unknown?.owner_token).toBeNull();
    expect(unknown?.launch_pid).toBeNull();
    expect(unknown?.evidence_digest).toBeNull();
    expectReturned(() => closeServiceOperationCustodyHandle(handle));
    closed = true;
  } finally {
    try {
      if (!closed) closeServiceOperationDatabase(fixture.database);
    } finally {
      retainExpectedUnknownFixture(fixture.root, 'claimed launch left unresolved custody as UNKNOWN');
    }
  }
};

export {
  operationKeys,
  staleConnection,
  wrongWorkspace,
  requestDefects,
  missingCapability,
  openTransaction,
  ownerClose,
  physicalIdentity,
  issuedDigest,
  reusedPid,
  exactReservation,
  consumedReservation,
  capabilityMismatch,
};
