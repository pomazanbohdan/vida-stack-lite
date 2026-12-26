import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { expectRejection, expectAsyncReturned } from './expect-rejection.js';
import {
  closeServiceOperationDatabase,
  reserveServiceOperationLaunch,
} from '../../src/config/service-operation-custody.js';
import { openCustodyFixture } from './service-custody-fixture.js';
import {
  type Route,
  type HandoffVerifier,
  finishOperation,
  prepare,
  read,
  cleanup,
  reopen,
  reserve,
  operationId,
  requestDigest,
  evidenceDigest,
  handoffDigest,
  handoff,
  expectHandoffLineage,
  expectHandoffFailure,
  persisted,
  reconcile,
  preparedReceipt,
} from './service-operation-handoff-fixture.ts';

export async function paths() {
  const fixture = openCustodyFixture('service-path-binding-');
  const unbound = new Database(path.join(fixture.root, fixture.relative));
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    let verifierCalls = 0;

    const reject = async (database: Database, root = fixture.root, relative = fixture.relative) => {
      for (const route of ['handoff', 'reconciliation'] as const) {
        await expectRejection(
          prepare({ ...fixture, root, relative }, route, database, () => {
            verifierCalls++;
          }),
          'Service operation custody: workspace database path binding differs',
        );
      }

      expect(verifierCalls).toBe(0);
    };

    await reject(unbound);
    reserve(fixture, 'c'.repeat(64));
    const before = read(fixture, fixture.database);

    expect(before).toBeObject();

    if (!before) throw new Error('The exact database path binding beforeimage must remain present.');
    const differentRoot = path.join(fixture.root, 'different-root');
    await reject(fixture.database, differentRoot);
    await reject(fixture.database, fixture.root, fixture.relative + '.other');
    expect(unbound.query<{ alive: number }, []>('SELECT 1 AS alive').get()?.alive).toBe(1);
    expect(read(fixture, fixture.database)).toEqual(before);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => unbound.close(),
      () => closeServiceOperationDatabase(fixture.database),
    );

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed database binding fixture: ' + fixture.root);
  }
}

export async function absent(route: Route) {
  const fixture = openCustodyFixture('service-missing-operation-');
  let reader: Database | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const before = fixture.database
      .query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'")
      .get();

    let verifierCalls = 0;

    const operation = prepare(fixture, route, fixture.database, () => {
      verifierCalls++;
    });

    await expectRejection(
      operation,
      route === 'handoff'
        ? 'Service operation custody: only the exact terminal pack owner can hand off'
        : 'Service operation custody: same-operation reconciliation is not applicable',
    );
    expect(verifierCalls).toBe(0);

    const reopened = reopen(fixture);

    reader = reopened;
    expect(read(fixture, reopened)).toBeNull();
    expect(reopened.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual([]);
    expect(
      reopened.query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'").get(),
    ).toEqual(before);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => {
        if (reader !== undefined) closeServiceOperationDatabase(reader);
      },
      () => closeServiceOperationDatabase(fixture.database),
    );

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed missing-operation fixture: ' + fixture.root);
  }
}

export async function reconciliationSchema() {
  const fixture = openCustodyFixture('reconcile-schema-drift-');
  let inspection: Database | undefined;
  let retry: Database | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const reservation = reserve(fixture);

    fixture.database.exec('ALTER TABLE agent_host_service_operation_custody ADD COLUMN unexpected TEXT');
    const before = fixture.database.query('SELECT * FROM agent_host_service_operation_custody').all();

    const schema = fixture.database
      .query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'")
      .get();

    let verifierCalls = 0;

    const verify = () => {
      verifierCalls++;

      return { phase: 'prepared' as const, evidence_digest: evidenceDigest };
    };

    await expectRejection(
      reconcile(fixture, fixture.database, verify),
      'Service operation custody: owned service table is absent or differs',
    );
    expect(verifierCalls).toBe(0);
    // The exclusive operation has settled and closed its source. Observe the
    // real image independently; no second admission handle can block its gate.
    inspection = new Database(path.join(fixture.root, fixture.relative), { safeIntegers: true });
    expect(inspection.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(before);
    expect(
      inspection.query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'").get(),
    ).toEqual(schema);
    inspection.exec('ALTER TABLE agent_host_service_operation_custody DROP COLUMN unexpected');
    inspection.close();
    inspection = undefined;

    const reopened = reopen(fixture);

    retry = reopened;
    const reconciled = await expectAsyncReturned(() => reconcile(fixture, reopened, verify));
    expect(verifierCalls).toBe(1);
    expect(reconciled).toBeObject();
    expect(reconciled.phase).toBe('prepared');
    expect(reconciled.evidence_digest).toBe(evidenceDigest);
    expect(reconciled.revision).toBe(reservation.revision + 1);
    expect(reconciled.operation_id).toBe(operationId);
    expect(reconciled.request_digest).toBe(requestDigest);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => inspection?.close(),
      () => {
        if (retry !== undefined) closeServiceOperationDatabase(retry);
      },
      () => closeServiceOperationDatabase(fixture.database),
    );

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed reconciliation schema-drift fixture: ' + fixture.root);
  }
}

export async function positive() {
  const fixture = openCustodyFixture('handoff-positive-');

  try {
    const prior = finishOperation(fixture, 'release-pack-worker');

    const source = reopen(fixture);

    let verifierCalls = 0;

    const result = await expectAsyncReturned(() =>
      handoff(fixture, source, async (observed) => {
        verifierCalls++;
        expect(observed).toEqual(prior);

        return preparedReceipt(observed);
      }),
    );

    expect(verifierCalls).toBe(1);
    expect(() => source.query('SELECT 1').get()).toThrow();
    expectHandoffLineage(result, prior);
    expect(persisted(fixture)).toEqual(result);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

export async function handoffSchema() {
  const fixture = openCustodyFixture('handoff-schema-drift-');
  let source: Database | undefined;
  let inspection: Database | undefined;
  let retry: Database | undefined;
  let completed = false;

  try {
    const prior = finishOperation(fixture, 'release-pack-worker');
    source = reopen(fixture);
    source.exec('ALTER TABLE agent_host_service_operation_custody ADD COLUMN unexpected TEXT');
    const before = source.query('SELECT * FROM agent_host_service_operation_custody').all();

    const schema = source
      .query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'")
      .get();

    let verifierCalls = 0;

    await expectRejection(
      prepare(fixture, 'handoff', source, () => {
        verifierCalls++;
      }),
      'Service operation custody: owned service table is absent or differs',
    ).finally(() => {
      source = undefined;
    });
    expect(verifierCalls).toBe(0);

    inspection = new Database(path.join(fixture.root, fixture.relative), { safeIntegers: true });
    expect(inspection.query('SELECT * FROM agent_host_service_operation_custody').all()).toEqual(before);
    expect(
      inspection.query("SELECT sql FROM sqlite_master WHERE name='agent_host_service_operation_custody'").get(),
    ).toEqual(schema);
    inspection.exec('ALTER TABLE agent_host_service_operation_custody DROP COLUMN unexpected');
    inspection.close();
    inspection = undefined;

    retry = reopen(fixture);
    expect(read(fixture, retry)).toEqual(prior);

    const result = await expectAsyncReturned(() =>
      handoff(fixture, retry!, async (observed) => {
        verifierCalls++;
        expect(observed).toEqual(prior);

        return preparedReceipt(observed);
      }),
    ).finally(() => {
      retry = undefined;
    });

    expect(verifierCalls).toBe(1);
    expectHandoffLineage(result, prior);
    expect(persisted(fixture)).toEqual(result);
    completed = true;
  } finally {
    inspection?.close();

    if (source !== undefined) closeServiceOperationDatabase(source);

    if (retry !== undefined) closeServiceOperationDatabase(retry);

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed handoff schema-drift fixture: ' + fixture.root);
  }
}

export async function lineage() {
  await assertRejectedLineage(
    'handoff-wrong-owner-',
    'release-worker',
    requestDigest,
    /only the exact terminal pack owner/u,
  );
  await assertRejectedLineage(
    'handoff-wrong-request-',
    'release-pack-worker',
    'c'.repeat(64),
    /only the exact terminal pack owner/u,
  );
  await assertPreparedPackCannotHandoff();
}

async function assertRejectedLineage(
  prefix: string,
  kind: 'release-pack-worker' | 'release-worker',
  priorRequest: string,
  expected: string | RegExp,
): Promise<void> {
  const fixture = openCustodyFixture(prefix);

  try {
    const prior = finishOperation(fixture, kind);
    let verifierCalls = 0;

    const verifier: HandoffVerifier = async (observed) => {
      verifierCalls++;
      expect(observed).toEqual(prior);

      return preparedReceipt(observed);
    };

    expect(await expectHandoffFailure(fixture, prior, verifier, expected, priorRequest)).toEqual(prior);
    expect(verifierCalls).toBe(0);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

async function assertPreparedPackCannotHandoff(): Promise<void> {
  const fixture = openCustodyFixture('handoff-nonterminal-');

  try {
    reserve(fixture);

    const prepared = await expectAsyncReturned(() =>
      reconcile(fixture, fixture.database, async () => ({ phase: 'prepared', evidence_digest: evidenceDigest })),
    );

    expect(prepared).toBeObject();
    expect(prepared.phase).toBe('prepared');

    const reader = reopen(fixture);

    let reservationFailure: { error: unknown } | undefined;

    try {
      expect(() =>
        reserveServiceOperationLaunch(
          reader,
          fixture.workspaceId,
          'release-worker',
          operationId,
          requestDigest,
          evidenceDigest,
        ),
      ).toThrow('Service operation custody: operation has no exact prepared image available for one-shot launch');
      expect(read(fixture, reader)).toEqual(prepared);
    } catch (error) {
      reservationFailure = { error };
      throw error;
    } finally {
      cleanup(reservationFailure, () => closeServiceOperationDatabase(reader));
    }

    let verifierCalls = 0;

    const verifier: HandoffVerifier = async () => {
      verifierCalls++;

      return { phase: 'prepared', evidence_digest: evidenceDigest, handoff_digest: handoffDigest };
    };

    expect(await expectHandoffFailure(fixture, prepared, verifier, /only the exact terminal pack owner/u)).toEqual(
      prepared,
    );
    expect(verifierCalls).toBe(0);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}
