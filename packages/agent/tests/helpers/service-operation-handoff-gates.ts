import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as storageAdmission from '../../src/config/storage-read-admission.js';
import * as workspaceRaw from '../../src/config/workspace-database-raw.js';
import { rmSync } from 'node:fs';
import { expectAsyncReturned, expectReturned, expectRejection, rejectionReason } from './expect-rejection.js';
import { closeServiceOperationDatabase } from '../../src/config/service-operation-custody.js';
import { openCustodyFixture, replaceAdmissionGate } from './service-custody-fixture.js';
import {
  type Route,
  type Row,
  persisted,
  reserve,
  finishOperation,
  operationId,
  sourceFor,
  read,
  prepare,
  reopen,
  cleanup,
  reconcile,
  handoff,
  evidenceDigest,
  handoffDigest,
} from './service-operation-handoff-fixture.ts';

function writeDenied(database: Database) {
  try {
    database.exec('UPDATE agent_host_service_operation_custody SET revision=revision WHERE 0');

    return false;
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'SQLITE_READONLY') throw error;

    return true;
  }
}

export async function integers(route: Route | 'reconciliation_unknown') {
  const fixture = openCustodyFixture('service-reconciliation-integer-transport-');
  let restoreRawOpen: (() => void) | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    fixture.database.exec('PRAGMA journal_mode=WAL');

    const source = sourceFor(fixture, route === 'handoff' ? 'handoff' : 'reconciliation');
    const integers: (number | bigint | undefined)[] = [];
    const verificationWriteDenied: boolean[] = [];
    let verifierEntered = false;
    const nativeOpen = workspaceRaw.openUnadmittedWorkspaceDatabase;

    const watched = spyOn(workspaceRaw, 'openUnadmittedWorkspaceDatabase').mockImplementation((...args) => {
      const database = nativeOpen(...args);

      if (args[0] !== fixture.root || args[1] !== fixture.relative) return database;
      // Observe real SQLite transport under the real captured source owner.
      // This vector cannot round-trip through a JavaScript Number.
      integers.push(database.query<{ value: number | bigint }, []>('SELECT 9007199254740993 AS value').get()?.value);

      if (!verifierEntered) verificationWriteDenied.push(writeDenied(database));

      return database;
    });

    restoreRawOpen = () => watched.mockRestore();

    let prepared: Row;

    if (route === 'reconciliation_unknown') {
      const receiptFailure = new Error('integer transport receipt unavailable');
      expect(
        await rejectionReason(
          reconcile(fixture, source, () => {
            verifierEntered = true;

            return Promise.reject(receiptFailure);
          }),
        ),
      ).toBe(receiptFailure);
      restoreRawOpen();
      restoreRawOpen = undefined;

      const row = persisted(fixture);
      expect(row).not.toBeNull();

      if (!row) throw new Error('Expected persisted UNKNOWN reconciliation row.');
      prepared = row;
    } else
      prepared = await expectAsyncReturned(() =>
        prepare(fixture, route, source, () => {
          verifierEntered = true;
        }),
      );
    restoreRawOpen?.();
    restoreRawOpen = undefined;
    expect(integers.length).toBeGreaterThan(0);
    expect(verificationWriteDenied.length).toBeGreaterThan(0);

    for (const denied of verificationWriteDenied) expect(denied).toBe(true);

    for (const value of integers) expect(value).toBe(BigInt('9007199254740993'));
    expect(prepared).toBeObject();
    expect(prepared.phase).toBe(route === 'reconciliation_unknown' ? 'unknown' : 'prepared');
    expect(prepared.owner_token).toBeNull();
    expect(prepared.launch_pid).toBeNull();
    expect(prepared.evidence_digest).toBe(route === 'reconciliation_unknown' ? null : evidenceDigest);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => restoreRawOpen?.(),
      () => closeServiceOperationDatabase(fixture.database),
    );

    if (completed && route !== 'reconciliation_unknown') rmSync(fixture.root, { recursive: true, force: true });
    else
      console.error('SERVICE_CUSTODY_INTEGER_TRANSPORT_FIXTURE_RETAINED', {
        root: fixture.root,
        route,
        completed,
        externalProcessStarted: false,
      });
  }
}

export async function entry(route: Route) {
  const isHandoff = route === 'handoff';

  const fixture = openCustodyFixture(
    isHandoff ? 'handoff-entry-gate-replacement-' : 'reconcile-entry-gate-replacement-',
  );

  let restoreAdmission: (() => void) | undefined;
  let restoreRawOpen: (() => void) | undefined;
  let reader: Database | undefined;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const source = sourceFor(fixture, route);
    const before = read(fixture, source);
    const nativeAdmission = storageAdmission.withExclusiveServiceOperationAdmission;
    let interleavings = 0;
    let verifierCalls = 0;
    let openedAfterGateLoss = 0;

    if (isHandoff) {
      const nativeOpen = workspaceRaw.openUnadmittedWorkspaceDatabase;

      const watchedOpen = spyOn(workspaceRaw, 'openUnadmittedWorkspaceDatabase').mockImplementation((...args) => {
        if (interleavings > 0 && args[0] === fixture.root && args[1] === fixture.relative) openedAfterGateLoss++;

        return nativeOpen(...args);
      });

      restoreRawOpen = () => watchedOpen.mockRestore();
    }

    const interleave: typeof nativeAdmission = (root, workspaceId, verify, operation) =>
      nativeAdmission(root, workspaceId, verify, async (proof) => {
        // Keep the real gate, held-owner verification and source close, then
        // interleave a real namespace replacement at the callback boundary.
        replaceAdmissionGate(fixture);
        interleavings++;

        return operation(proof);
      });

    const admission = spyOn(storageAdmission, 'withExclusiveServiceOperationAdmission').mockImplementation(interleave);
    restoreAdmission = () => admission.mockRestore();

    const failure = await rejectionReason(
      prepare(fixture, route, source, () => {
        verifierCalls++;
      }),
    );

    restoreAdmission();
    restoreAdmission = undefined;
    restoreRawOpen?.();
    restoreRawOpen = undefined;
    expect(interleavings).toBe(1);
    expect(verifierCalls).toBe(0);

    if (isHandoff) expect(openedAfterGateLoss).toBe(0);
    const cause: unknown = failure instanceof AggregateError ? failure.errors[0] : failure;
    expect(cause).toBeInstanceOf(Error);

    if (!(cause instanceof Error)) throw new Error('Expected the real gate identity denial.');
    expect(cause.message).toBe('Project storage admission: gate file or parent was replaced');
    reader = reopen(fixture);
    expect(read(fixture, reader)).toEqual(before);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => restoreAdmission?.(),
      () => restoreRawOpen?.(),
      () => {
        if (reader) closeServiceOperationDatabase(reader);
      },
      () => closeServiceOperationDatabase(fixture.database),
      () =>
        console.error(
          isHandoff
            ? 'SERVICE_CUSTODY_HANDOFF_ENTRY_GATE_REPLACEMENT_FIXTURE_RETAINED'
            : 'SERVICE_CUSTODY_ENTRY_GATE_REPLACEMENT_FIXTURE_RETAINED',
          fixture.root,
        ),
    );
  }
}

export async function awaited(route: Route) {
  const fixture = openCustodyFixture('handoff-replaced-gate-');
  let restoreRawOpen: (() => void) | undefined;
  let reader: Database | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    let source = fixture.database;
    let prior: ReturnType<typeof read>;

    if (route === 'handoff') {
      prior = finishOperation(fixture, 'release-pack-worker');
      source = reopen(fixture);
    } else {
      reserve(fixture);
      prior = read(fixture, fixture.database);
      expect(prior).toBeObject();
    }

    let gateLost = false;
    let openedAfterGateLoss = 0;
    const nativeOpen = workspaceRaw.openUnadmittedWorkspaceDatabase;

    const watched = spyOn(workspaceRaw, 'openUnadmittedWorkspaceDatabase').mockImplementation((...args) => {
      if (gateLost) openedAfterGateLoss++;

      return nativeOpen(...args);
    });

    restoreRawOpen = () => watched.mockRestore();

    const verifyReceipt = async () => {
      await Promise.resolve();
      replaceAdmissionGate(fixture);
      gateLost = true;

      return { phase: 'prepared' as const, evidence_digest: evidenceDigest, handoff_digest: handoffDigest };
    };

    const failure = await rejectionReason(
      route === 'handoff' ? handoff(fixture, source, verifyReceipt) : reconcile(fixture, source, verifyReceipt),
    );

    restoreRawOpen();
    restoreRawOpen = undefined;
    const cause: unknown = failure instanceof AggregateError ? failure.errors[0] : failure;
    expect(cause).toBeInstanceOf(Error);

    if (!(cause instanceof Error)) throw new Error('Expected gate identity denial after the awaited receipt.');
    expect(cause.message).toBe('Project storage admission: gate file or parent was replaced');
    // A revoked owner must fail before acquiring another SQLite connection.
    expect(openedAfterGateLoss).toBe(0);

    const reopened = reopen(fixture);

    reader = reopened;
    expect(read(fixture, reopened)).toEqual(prior);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => restoreRawOpen?.(),
      () => {
        if (reader) closeServiceOperationDatabase(reader);
      },
      () => closeServiceOperationDatabase(fixture.database),
    );

    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed awaited gate replacement fixture: ' + fixture.root);
  }
}

export async function sameMetadata() {
  const fixture = openCustodyFixture('reconcile-entry-replaced-gate-');
  let primaryFailure: { error: unknown } | undefined;

  try {
    reserve(fixture);

    const before = read(fixture, fixture.database);

    expect(before).toBeObject();

    // Keep the exact admitted connection and metadata, but replace the real gate
    // before entering reconciliation so its database-binding check owns denial.
    const retainedStatement = fixture.database.query(
      'SELECT * FROM agent_host_service_operation_custody WHERE workspace_id=? AND operation_id=?',
    );

    const nativeBefore = expectReturned(() => retainedStatement.get(fixture.workspaceId, operationId));
    replaceAdmissionGate(fixture);
    let verifierCalls = 0;

    await expectRejection(
      prepare(fixture, 'reconciliation', fixture.database, () => {
        verifierCalls++;
      }),
      'Project storage admission: gate file or parent was replaced',
    );
    expect(verifierCalls).toBe(0);
    const retainedRow = expectReturned(() => retainedStatement.get(fixture.workspaceId, operationId));
    expect(retainedRow).toEqual(nativeBefore);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => closeServiceOperationDatabase(fixture.database),
      () => {
        console.error('SERVICE_CUSTODY_EXPECTED_UNKNOWN_FIXTURE_RETAINED', {
          root: fixture.root,
          reason: 'entry admission gate replacement left the launching owner unresolved',
          externalProcessStarted: false,
        });

        return undefined;
      },
    );
  }
}
