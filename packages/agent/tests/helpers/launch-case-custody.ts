import { isUnknownFunction } from './untrusted-call.ts';
import { expect, spyOn } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import * as custodySubject from '../../src/config/service-operation-custody.js';
import { serviceOperationLaunchCapabilityDigest } from '../../src/config/service-operation-launch-capability.js';
import { rmSync } from 'node:fs';
import path from 'node:path';
import {
  closeServiceOperationCustody,
  closeServiceOperationCustodyHandle,
  closeServiceOperationDatabase,
  initializeServiceOperationCustodySchema,
  assertServiceOperationCustodyReady,
  openServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
  recordServiceOperationLaunchPid,
  reserveServiceOperationLaunch,
  reconcileServiceOperationCustody,
  claimReservedServiceOperationLaunch,
} from '../../src/config/service-operation-custody.js';
import { expectRejection, expectReturned } from './expect-rejection.js';
import { openCustodyFixture, serviceCustodyFixtureSql } from './service-custody-fixture.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.js';
import { readTargetProperty as readProperty } from './linux-simulation-observation.ts';
import {
  operationId,
  requestDigest,
  retainExpectedUnknownFixture,
  withRuntimeField,
  workspaceId,
  capability,
} from './launch-case-support.ts';

function readLaunchControl(fixture: ReturnType<typeof openCustodyFixture>, database = fixture.database) {
  return expectReturned(() => readServiceOperationCustodyForOperation(database, fixture.workspaceId, operationId));
}

function clearLaunchControl(fixture: ReturnType<typeof openCustodyFixture>, database = fixture.database) {
  database
    .query('DELETE FROM agent_host_service_operation_custody WHERE workspace_id=? AND operation_id=?')
    .run(fixture.workspaceId, operationId);

  expect(readLaunchControl(fixture, database)).toBeNull();
}

function reserveLaunchControl(
  fixture: ReturnType<typeof openCustodyFixture>,
  digest = requestDigest,
  evidence = 'c'.repeat(64),
) {
  return reserveServiceOperationLaunch(
    fixture.database,
    fixture.workspaceId,
    'release-pack-worker',
    operationId,
    digest,
    evidence,
  );
}

function finishLaunchControl(
  fixture: ReturnType<typeof openCustodyFixture>,
  reason: string,
  completed: boolean,
  primaryFailure: Parameters<typeof completeOwnedCleanup>[1],
  options: { restoreQuery?: (() => void) | undefined; close?: () => void } = {},
) {
  let closed = false;
  completeOwnedCleanup(
    [
      ...(options.restoreQuery
        ? [
            () => {
              options.restoreQuery?.();

              return undefined;
            },
          ]
        : []),
      () => {
        if (options.close) options.close();
        else closeServiceOperationDatabase(fixture.database);
        closed = true;

        return undefined;
      },
      () => {
        if (completed && closed) rmSync(fixture.root, { recursive: true, force: true });
        else retainExpectedUnknownFixture(fixture.root, reason);

        return undefined;
      },
    ],
    primaryFailure,
  );
}

const nonLive = () => {
  const database = new Database(':memory:');

  try {
    for (const value of [null, undefined, 0, false, '', () => undefined, {}]) {
      const input = { handle: { database } } satisfies { handle: Parameters<typeof closeServiceOperationCustody>[0] };
      withRuntimeField(input, 'handle', value);
      expect(() => closeServiceOperationCustody(input.handle, 'prepared', null)).toThrow(
        'Service operation custody: live operation handle is required',
      );
    }
  } finally {
    database.close();
  }
};

const prepareTable = () => {
  const initializer = spyOn(custodySubject, 'initializeServiceOperationCustodySchema');
  let fixture: ReturnType<typeof openCustodyFixture> | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    fixture = openCustodyFixture('service-independent-fixture-');

    const found = fixture.database
      .query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'")
      .get();

    expect(found?.sql).toBe(serviceCustodyFixtureSql);
    expect(
      fixture.database
        .query<{ count: bigint }, []>('SELECT COUNT(*) AS count FROM agent_host_service_operation_custody')
        .get()?.count,
    ).toBe(0n);
    expect(initializer).not.toHaveBeenCalled();
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          initializer.mockRestore();

          return undefined;
        },
        () => {
          if (fixture) {
            try {
              closeServiceOperationDatabase(fixture.database);
            } catch (error) {
              retainExpectedUnknownFixture(fixture.root, 'independent fixture close failed');
              throw error;
            }

            if (completed) rmSync(fixture.root, { recursive: true, force: true });
            else retainExpectedUnknownFixture(fixture.root, 'independent fixture control failed');
          }

          return undefined;
        },
      ],
      primaryFailure,
    );
  }
};

const initialize = () => {
  const database = new Database(':memory:');
  let primaryFailure: { error: unknown } | undefined;

  try {
    expect(() => assertServiceOperationCustodyReady(database)).toThrow(
      'Service operation custody: owned service table is absent or differs',
    );
    expectReturned(() => initializeServiceOperationCustodySchema(database));
    expect(
      database
        .query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'")
        .get()?.sql,
    ).toBe(serviceCustodyFixtureSql);
    expect(
      database.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM agent_host_service_operation_custody').get()
        ?.count,
    ).toBe(0);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          database.close();

          return undefined;
        },
      ],
      primaryFailure,
    );
  }
};

const contractInput = (contract: 'schema' | 'occupied' | 'transaction') => {
  const database = new Database(':memory:');
  let primaryFailure: { error: unknown } | undefined;

  try {
    if (contract === 'schema')
      database.exec(serviceCustodyFixtureSql.replace('workspace_id TEXT NOT NULL', 'workspace_id BLOB NOT NULL'));

    if (contract === 'occupied') {
      database.exec(serviceCustodyFixtureSql);
      database
        .query(
          "INSERT INTO agent_host_service_operation_custody(workspace_id,owner_kind,operation_id,request_digest,revision,phase,evidence_digest) VALUES(?,'release-pack-worker',?,?,1,'prepared',?)",
        )
        .run(workspaceId, operationId, requestDigest, 'c'.repeat(64));
    }

    if (contract === 'transaction') database.exec('BEGIN IMMEDIATE');

    const before = database
      .query<{ name: string; sql: string }, []>('SELECT name,sql FROM sqlite_master ORDER BY name')
      .all();

    const rows =
      contract === 'occupied' ? database.query('SELECT * FROM agent_host_service_operation_custody').all() : undefined;

    const message =
      'Service operation custody: ' +
      (contract === 'schema'
        ? 'owned service table is absent or differs'
        : contract === 'occupied'
          ? 'prepared service table must be empty'
          : 'schema requires an unshared database');

    if (contract === 'schema') expect(() => assertServiceOperationCustodyReady(database)).toThrow(message);
    expect(() => initializeServiceOperationCustodySchema(database)).toThrow(message);
    expect(database.query('SELECT name,sql FROM sqlite_master ORDER BY name').all()).toEqual(before);
    expect(database.inTransaction).toBe(contract === 'transaction');

    if (rows) expect(database.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(rows);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (database.inTransaction) database.exec('ROLLBACK');

          return undefined;
        },
        () => {
          database.close();

          return undefined;
        },
      ],
      primaryFailure,
    );
  }
};

const digestInput = (role: 'request' | 'prepared evidence') => {
  const fixture = openCustodyFixture('service-invalid-digest-');
  const valid = 'c'.repeat(64);

  const malformed = [
    '',
    valid.slice(1),
    valid + 'c',
    'x' + valid,
    valid + 'x',
    valid.toUpperCase(),
    'g'.repeat(64),
    ...['\n', '\r', '\r\n', '\u2028', '\u2029'].map((ending) => valid + ending),
  ];

  let completed = false;
  let primaryFailure: Parameters<typeof completeOwnedCleanup>[1];

  try {
    for (const value of malformed) {
      expect(() =>
        reserveLaunchControl(
          fixture,
          role === 'request' ? value : requestDigest,
          role === 'prepared evidence' ? value : valid,
        ),
      ).toThrow(
        `Service operation custody: ${role === 'request' ? 'request digest' : 'prepared launch evidence digest'} is invalid`,
      );
    }

    expect(readLaunchControl(fixture)).toBeNull();
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    finishLaunchControl(
      fixture,
      'malformed digest control did not prove no effect and closed admission',
      completed,
      primaryFailure,
    );
  }
};

const ownerToken = () => {
  const fixture = openCustodyFixture('service-invalid-owner-phase-');
  let completed = false;
  let primaryFailure: Parameters<typeof completeOwnedCleanup>[1];

  try {
    const reservation = expectReturned(() => reserveLaunchControl(fixture));

    const before = readLaunchControl(fixture);

    expect(before?.phase).toBe('launching');

    for (const row of [
      { phase: 'launching', token: capability, launchPid: null },
      { phase: 'launching', token: 'd'.repeat(64), launchPid: 1.5 },
      { phase: 'launching', token: 'd'.repeat(64), launchPid: Number.MAX_SAFE_INTEGER + 1 },
      { phase: 'launching', token: 'd'.repeat(64), launchPid: 0 },
      { phase: 'in_flight', token: 'd'.repeat(64), launchPid: null },
      { phase: 'in_flight', token: null, launchPid: null },
      { phase: 'prepared', token: capability, launchPid: null },
      { phase: 'prepared', token: 'd'.repeat(64), launchPid: null },
      { phase: 'terminal', token: null, launchPid: 1 },
    ]) {
      if (row.launchPid === 0) fixture.database.exec('PRAGMA ignore_check_constraints=ON');

      try {
        fixture.database
          .query(
            'UPDATE agent_host_service_operation_custody SET phase=?,owner_token=?,launch_pid=?,evidence_digest=? WHERE workspace_id=? AND operation_id=?',
          )
          .run(
            row.phase,
            row.token,
            row.launchPid,
            row.phase === 'in_flight' ? null : 'c'.repeat(64),
            fixture.workspaceId,
            operationId,
          );
      } finally {
        if (row.launchPid === 0) fixture.database.exec('PRAGMA ignore_check_constraints=OFF');
      }

      expect(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)).toThrow(
        'Service operation custody: stored owner phase is invalid',
      );
      fixture.database
        .query(
          "UPDATE agent_host_service_operation_custody SET phase='launching',owner_token=?,launch_pid=NULL,evidence_digest=? WHERE workspace_id=? AND operation_id=?",
        )
        .run(
          expectReturned(() => serviceOperationLaunchCapabilityDigest(reservation.child_capability)),
          'c'.repeat(64),
          fixture.workspaceId,
          operationId,
        );
      expect(readLaunchControl(fixture)).toEqual(before);
    }

    clearLaunchControl(fixture);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    finishLaunchControl(fixture, 'persisted phase control failed', completed, primaryFailure);
  }
};

const pidLimits = () => {
  const fixture = openCustodyFixture('service-invalid-pid-');
  let handle: ReturnType<typeof claimReservedServiceOperationLaunch> | undefined;
  let completed = false;
  let primaryFailure: Parameters<typeof completeOwnedCleanup>[1];

  try {
    const reservation = expectReturned(() => reserveLaunchControl(fixture));

    const record = (database: Database, digest: string, workerPid: number) =>
      recordServiceOperationLaunchPid(
        database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        digest,
        reservation.revision,
        workerPid,
        reservation.child_capability,
      );

    const claim = (database: Database, digest: string, workerPid: number) =>
      claimReservedServiceOperationLaunch(
        database,
        fixture.workspaceId,
        'release-pack-worker',
        operationId,
        digest,
        workerPid,
        reservation.child_capability,
      );

    const invalidPids = [
      0,
      -0,
      -1,
      1.5,
      Number.MIN_VALUE,
      Number.NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ];

    for (const stage of ['record', 'claim'] as const) {
      const before = readLaunchControl(fixture);

      expect(before?.phase).toBe('launching');
      expect(before?.launch_pid).toBe(stage === 'record' ? null : 1);
      const attempt = stage === 'record' ? record : claim;

      const expectRejected = (digest: string, workerPid: number, message: string) => {
        expect(() => attempt(fixture.database, digest, workerPid)).toThrow(message);
        expect(readLaunchControl(fixture)).toEqual(before);
      };

      expectRejected('x' + requestDigest, 1, 'Service operation custody: request digest is invalid');

      for (const invalidPid of invalidPids) {
        expectRejected(
          requestDigest,
          invalidPid,
          `Service operation custody: ${stage === 'record' ? 'spawned worker' : 'worker'} pid is invalid`,
        );
      }

      if (stage === 'record') {
        const recorded = expectReturned(() => record(fixture.database, requestDigest, 1));

        expect(recorded.launch_pid).toBe(1);
        expect(recorded.revision).toBe(reservation.revision + 1);
      }
    }

    const beforeUnboundClaim = readLaunchControl(fixture);

    const unbound = new Database(path.join(fixture.root, fixture.relative));
    let unboundFailure: { error: unknown } | undefined;

    try {
      expect(() => record(unbound, requestDigest, 1)).toThrow(
        'Service operation custody: workspace database binding differs',
      );
      expect(() => claim(unbound, requestDigest, 1)).toThrow(
        'Service operation custody: workspace database binding differs',
      );
      expect(readLaunchControl(fixture)).toEqual(beforeUnboundClaim);
    } catch (error) {
      unboundFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            unbound.close();

            return undefined;
          },
        ],
        unboundFailure,
      );
    }

    const claimed = expectReturned(() => claim(fixture.database, requestDigest, 1));

    handle = claimed;
    expect(readLaunchControl(fixture)?.phase).toBe('in_flight');

    const inFlight = readLaunchControl(fixture);

    expect(() => {
      const target: unknown = closeServiceOperationCustody;

      if (!isUnknownFunction(target)) throw new TypeError('close custody target is not a function');

      target.call(undefined, claimed, 'launching', 'c'.repeat(64));
    }).toThrow('Service operation custody: close phase is invalid');
    expect(readLaunchControl(fixture)).toEqual(inFlight);

    for (const close of [
      { phase: 'prepared' as const, digest: null, message: 'phase evidence is invalid' },
      { phase: 'terminal' as const, digest: null, message: 'phase evidence is invalid' },
      { phase: 'unknown' as const, digest: 'c'.repeat(64), message: 'phase evidence is invalid' },
      { phase: 'prepared' as const, digest: 'not-a-digest', message: 'evidence digest is invalid' },
    ]) {
      expect(() => closeServiceOperationCustody(claimed, close.phase, close.digest)).toThrow(
        'Service operation custody: ' + close.message,
      );
      expect(readLaunchControl(fixture)).toEqual(inFlight);
    }

    expectReturned(() => closeServiceOperationCustody(claimed, 'prepared', 'c'.repeat(64)));

    const after = readLaunchControl(fixture);

    expect(after?.phase).toBe('prepared');
    expect(after?.owner_token).toBeNull();
    expect(after?.launch_pid).toBeNull();

    const expectUnavailable = (digest: string, evidence: string) => {
      expect(() => reserveLaunchControl(fixture, digest, evidence)).toThrow(
        'Service operation custody: operation has no exact prepared image available for one-shot launch',
      );
      expect(readLaunchControl(fixture)).toEqual(after);
    };

    expectUnavailable(requestDigest, 'd'.repeat(64));
    expectUnavailable('d'.repeat(64), 'c'.repeat(64));
    fixture.database.exec(
      'CREATE TRIGGER ignore_prepared_reservation BEFORE UPDATE ON agent_host_service_operation_custody BEGIN SELECT RAISE(IGNORE); END',
    );
    expect(() => reserveLaunchControl(fixture)).toThrow(
      'Service operation custody: one-shot launch reservation compare-and-swap failed',
    );
    expect(readLaunchControl(fixture)).toEqual(after);
    fixture.database.exec('DROP TRIGGER ignore_prepared_reservation');
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    finishLaunchControl(
      fixture,
      'PID boundary control did not prove prepared custody and closed admission',
      completed,
      primaryFailure,
      {
        close: () => {
          if (handle) closeServiceOperationCustodyHandle(handle);
          else closeServiceOperationDatabase(fixture.database);
        },
      },
    );
  }
};

const reconciliation = async () => {
  const fixture = openCustodyFixture('service-reconcile-exact-identity-');
  let database = fixture.database;
  let completed = false;
  let primaryFailure: Parameters<typeof completeOwnedCleanup>[1];

  try {
    expectReturned(() => reserveLaunchControl(fixture));

    const before = readLaunchControl(fixture, database);

    expect(before?.phase).toBe('launching');
    let verifierCalls = 0;

    for (const identity of [
      { kind: 'release-worker' as const, digest: requestDigest },
      { kind: 'release-pack-worker' as const, digest: 'd'.repeat(64) },
    ]) {
      await expectRejection(
        reconcileServiceOperationCustody(
          database,
          fixture.root,
          fixture.relative,
          fixture.workspaceId,
          identity.kind,
          operationId,
          identity.digest,
          () => {
            verifierCalls++;

            return { phase: 'prepared', evidence_digest: 'c'.repeat(64) };
          },
        ),
        'Service operation custody: same-operation reconciliation is not applicable',
      );
      database = expectReturned(() =>
        openServiceOperationDatabase(fixture.root, fixture.relative, fixture.workspaceId),
      );
      expect(readLaunchControl(fixture, database)).toEqual(before);
      expect(verifierCalls).toBe(0);
    }

    clearLaunchControl(fixture, database);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    finishLaunchControl(fixture, 'exact reconciliation identity control failed', completed, primaryFailure, {
      close: () => closeServiceOperationDatabase(database),
    });
  }
};

const rollback = (
  fault: { name: string; message: string } & (
    | { stage: 'reserve'; event: string; action: string }
    | { stage: 'record'; projection: 'missing' | 'different-pid' }
  ),
) => {
  const fixture = openCustodyFixture('service-post-write-fault-');
  let completed = false;
  let primaryFailure: Parameters<typeof completeOwnedCleanup>[1];
  let restoreQuery: (() => void) | undefined;

  try {
    const reservation = fault.stage === 'record' ? expectReturned(() => reserveLaunchControl(fixture)) : undefined;

    const before = readLaunchControl(fixture);

    let realRecordedPid: number | bigint | undefined;

    if (fault.stage === 'record') {
      let afterWrite = false;
      const nativeQuery = fixture.database.query.bind(fixture.database);

      const query = spyOn(fixture.database, 'query').mockImplementation(
        <Result, Params extends SQLQueryBindings | SQLQueryBindings[]>(sql: string) => {
          if (afterWrite && sql.startsWith('SELECT workspace_id,owner_kind,operation_id,')) {
            afterWrite = false;

            const observed = nativeQuery<{ launch_pid: number | bigint }, [string, string]>(sql).get(
              fixture.workspaceId,
              operationId,
            );

            realRecordedPid = observed?.launch_pid;

            if (realRecordedPid === 1 || realRecordedPid === 1n)
              sql =
                fault.projection === 'missing'
                  ? sql + ' AND 0'
                  : sql.replace('launch_pid,', 'launch_pid+1 AS launch_pid,');
          }

          const statement = nativeQuery<Result, Params>(sql);

          if (sql.startsWith('UPDATE agent_host_service_operation_custody SET launch_pid=')) {
            return new Proxy(statement, {
              get(target, key) {
                if (key === 'run')
                  return (...args: unknown[]) => {
                    const run: unknown = readProperty(target, 'run', target);

                    if (!isUnknownFunction(run)) throw new TypeError('statement run is not a function');

                    const result: unknown = run.call(target, ...args);
                    afterWrite = true;

                    return result;
                  };

                const member: unknown = readProperty(target, key, target);

                if (!isUnknownFunction(member)) return member;

                return (...args: unknown[]) => member.call(target, ...args);
              },
            });
          }

          return statement;
        },
      );

      restoreQuery = () => query.mockRestore();
    } else {
      fixture.database.exec(
        `CREATE TRIGGER custody_afterimage_fault AFTER ${fault.event} ON agent_host_service_operation_custody BEGIN ${fault.action}; END`,
      );
    }

    expect(() =>
      reservation
        ? recordServiceOperationLaunchPid(
            fixture.database,
            fixture.workspaceId,
            'release-pack-worker',
            operationId,
            requestDigest,
            reservation.revision,
            1,
            reservation.child_capability,
          )
        : reserveLaunchControl(fixture),
    ).toThrow('Service operation custody: ' + fault.message);
    restoreQuery?.();
    restoreQuery = undefined;

    if (fault.stage === 'record') expect(Number(realRecordedPid)).toBe(1);
    expect(fixture.database.inTransaction).toBe(false);
    expect(readLaunchControl(fixture)).toEqual(before);

    if (fault.stage !== 'record') fixture.database.exec('DROP TRIGGER custody_afterimage_fault');
    clearLaunchControl(fixture);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    finishLaunchControl(fixture, 'post-write control failed', completed, primaryFailure, { restoreQuery });
  }
};

const invalidProjection = (field: 'workspace_id' | 'operation_id') => {
  const fixture = openCustodyFixture('service-read-identity-fault-');
  const nativeQuery = fixture.database.query.bind(fixture.database);
  let restoreQuery: (() => void) | undefined;
  let completed = false;
  let primaryFailure: Parameters<typeof completeOwnedCleanup>[1];

  try {
    expectReturned(() => reserveLaunchControl(fixture));

    const before = readLaunchControl(fixture);

    expect(before?.operation_id).toBe(operationId);
    let alteredQueries = 0;
    const value = field === 'workspace_id' ? 'd'.repeat(64) : 'another-operation';

    const query = spyOn(fixture.database, 'query').mockImplementation(
      <Result, Params extends SQLQueryBindings | SQLQueryBindings[]>(sql: string) => {
        if (sql.startsWith('SELECT workspace_id,owner_kind,operation_id,')) {
          alteredQueries++;
          sql = sql.replace(
            'SELECT workspace_id,owner_kind,operation_id,',
            `SELECT ${field === 'workspace_id' ? "'" + value + "' AS workspace_id" : 'workspace_id'},owner_kind,${field === 'operation_id' ? "'" + value + "' AS operation_id" : 'operation_id'},`,
          );
        }

        return nativeQuery<Result, Params>(sql);
      },
    );

    restoreQuery = () => query.mockRestore();
    expect(() => readServiceOperationCustodyForOperation(fixture.database, fixture.workspaceId, operationId)).toThrow(
      'Service operation custody: stored operation identity differs',
    );
    expect(alteredQueries).toBe(1);
    restoreQuery();
    restoreQuery = undefined;
    expect(readLaunchControl(fixture)).toEqual(before);
    clearLaunchControl(fixture);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    finishLaunchControl(fixture, 'query identity control failed', completed, primaryFailure, { restoreQuery });
  }
};

export {
  nonLive,
  prepareTable,
  initialize,
  contractInput,
  digestInput,
  ownerToken,
  pidLimits,
  reconciliation,
  rollback,
  invalidProjection,
};
