import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as workspaceRaw from '../../src/config/workspace-database-raw.js';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { expectReturned, rejectionReason } from './expect-rejection.js';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.js';
import { closeServiceOperationDatabase } from '../../src/config/service-operation-custody.js';
import { openCustodyFixture, type ServiceCustodyFixture } from './service-custody-fixture.js';
import {
  type Route,
  type Row,
  reserve,
  finishOperation,
  read,
  reopen,
  cleanup,
  reconcile,
  handoff,
  evidenceDigest,
  handoffDigest,
  expectHandoffLineage,
  operationId,
  preparedReceipt,
} from './service-operation-handoff-fixture.ts';

function spyOnDatabaseClose(failureForDatabase: (database: Database) => Error | undefined): () => void {
  let restoreClose: (() => void) | undefined;
  let installClose = () => undefined;

  const implementation = function (this: Database, force?: boolean): void {
    const failure = failureForDatabase(this);

    if (failure) throw failure;

    const restore = restoreClose;

    if (!restore) throw new Error('Native database close spy is not active.');
    restore();
    restoreClose = undefined;

    try {
      Database.prototype.close.call(this, force);
    } finally {
      installClose();
    }
  };

  installClose = () => {
    const close = spyOn(Database.prototype, 'close').mockImplementation(implementation);
    restoreClose = () => close.mockRestore();
  };

  installClose();

  return () => {
    const restore = restoreClose;
    restoreClose = undefined;
    restore?.();
  };
}

function failExactServiceClose(fixture: ServiceCustodyFixture, error: Error): () => void {
  const file = path.join(fixture.root, fixture.relative);

  return spyOnDatabaseClose((database) => {
    if (path.resolve(database.filename) === file) return error;

    return undefined;
  });
}

function sourceBefore(fixture: ServiceCustodyFixture, route: Route) {
  if (route === 'handoff') return finishOperation(fixture, 'release-pack-worker');
  reserve(fixture, 'c'.repeat(64));
  const prior = read(fixture, fixture.database);

  expect(prior).not.toBeNull();

  if (!prior) throw new Error('The exact reconciliation source beforeimage must remain present.');
  expectReturned(() => closeServiceOperationDatabase(fixture.database));

  return prior;
}

interface SourceFault {
  source?: Database | undefined;
  restoreRawOpen?: (() => void) | undefined;
  restoreClose?: (() => void) | undefined;
}

async function verifyCloseFault(
  fixture: ServiceCustodyFixture,
  route: Route,
  valid: boolean,
  prior: Row,
  fault: SourceFault,
) {
  const { source } = fault;

  if (!source) throw new Error('The fault requires the admitted source connection.');
  let ownedSource: Database | undefined;
  const nativeOpen = workspaceRaw.openUnadmittedWorkspaceDatabase;

  const watchedOpen = spyOn(workspaceRaw, 'openUnadmittedWorkspaceDatabase').mockImplementation((...args) => {
    const database = nativeOpen(...args);

    if (ownedSource === undefined && args[0] === fixture.root && args[1] === fixture.relative) ownedSource = database;

    return database;
  });

  fault.restoreRawOpen = () => watchedOpen.mockRestore();

  const closeError = new Error(
    valid
      ? 'injected handoff source close failure after successful read'
      : 'injected ' + route + ' source cleanup failure',
  );

  let closeFaultReached = false;
  let verifierCalls = 0;

  fault.restoreClose = spyOnDatabaseClose((database) => {
    if (database === ownedSource && !closeFaultReached) {
      closeFaultReached = true;

      return closeError;
    }

    return undefined;
  });

  const verify = async () => {
    verifierCalls++;

    if (!valid) throw new Error(route + ' verifier must not run after a source-read failure');

    return preparedReceipt(prior);
  };

  const operation = route === 'handoff' ? handoff(fixture, source, verify) : reconcile(fixture, source, verify);

  const failure = await rejectionReason(
    operation.finally(() => {
      fault.source = undefined;
    }),
  );

  expect(closeFaultReached).toBe(true);
  expect(verifierCalls).toBe(0);

  if (valid) expect(failure).toBe(closeError);
  else {
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error(route + ' source read and close causes must survive.');
    expect(failure.message).toBe(route + ' source read and close failed');
    expect(failure.errors).toHaveLength(2);
    expect(failure.errors[0]).toBeInstanceOf(Error);

    if (!(failure.errors[0] instanceof Error)) throw new Error('The custody schema read error must survive.');
    expect(failure.errors[0].message).toBe('Service operation custody: owned service table is absent or differs');
    expect(failure.errors[1]).toBe(closeError);
  }

  fault.restoreClose();
  fault.restoreClose = undefined;
  fault.restoreRawOpen();
  fault.restoreRawOpen = undefined;
}

export async function readFault(route: Route, valid = false) {
  const fixture = openCustodyFixture(valid ? 'handoff-valid-read-close-fault-' : route + '-read-close-fault-');
  const fault: SourceFault = {};
  let inspection: Database | undefined;
  let reader: Database | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const prior = sourceBefore(fixture, route);
    fault.source = reopen(fixture);

    if (!valid) fault.source.exec('ALTER TABLE agent_host_service_operation_custody ADD COLUMN unexpected TEXT');
    await verifyCloseFault(fixture, route, valid, prior, fault);
    retryPendingWorkspaceDatabaseCloses();

    if (!valid) {
      inspection = new Database(path.join(fixture.root, fixture.relative));

      if (route === 'handoff')
        expect(
          inspection
            .query(
              'SELECT workspace_id,owner_kind,operation_id,request_digest,owner_token,revision,phase,evidence_digest,' +
                'launch_pid,handoff_digest,handoff_from_kind,handoff_from_phase,handoff_from_request_digest,' +
                'handoff_from_revision,handoff_from_evidence_digest FROM agent_host_service_operation_custody ' +
                'WHERE workspace_id=? AND operation_id=?',
            )
            .get(fixture.workspaceId, operationId),
        ).toEqual(prior);
      inspection.exec('ALTER TABLE agent_host_service_operation_custody DROP COLUMN unexpected');
      inspection.close();
      inspection = undefined;
    }

    reader = reopen(fixture);
    expect(read(fixture, reader)).toEqual(prior);

    if (!valid) {
      closeServiceOperationDatabase(reader);
      reader = undefined;
    }

    completed = true;
  } catch (error) {
    primaryFailure = { error };
  }

  try {
    const actions = [
      () => fault.restoreClose?.(),
      () => fault.restoreRawOpen?.(),
      () => retryPendingWorkspaceDatabaseCloses(),
      () => {
        if (fault.source !== undefined) closeServiceOperationDatabase(fault.source);
      },
      () => inspection?.close(),
      () => {
        if (reader !== undefined) closeServiceOperationDatabase(reader);
      },
      () => closeServiceOperationDatabase(fixture.database),
    ];

    if (valid)
      actions.push(() => {
        if (completed) rmSync(fixture.root, { recursive: true, force: true });
        else console.error('Retained handoff valid-read close fixture: ' + fixture.root);
      });
    cleanup(primaryFailure, ...actions);

    if (primaryFailure) throw primaryFailure.error;
  } catch (error) {
    if (!valid) console.error('Retained failed ' + route + ' source-read close fixture: ' + fixture.root);
    throw error;
  }

  if (!valid && completed) rmSync(fixture.root, { recursive: true, force: true });
}

export async function cas(route: Route, failCas: boolean) {
  const fixture = openCustodyFixture('handoff-close-fault-');
  const cleanupError = new Error('injected exact service connection close failure');
  let restoreClose: (() => void) | undefined;
  let reconciled = false;

  try {
    let prior: Row;
    let source = fixture.database;

    if (route === 'handoff') {
      prior = finishOperation(fixture, 'release-pack-worker');
      source = reopen(fixture);
    } else {
      reserve(fixture);

      const row = read(fixture, source);

      expect(row).not.toBeNull();

      if (!row) throw new Error('Expected exact reconciliation beforeimage.');
      prior = row;
    }

    if (failCas)
      source.exec(
        'CREATE TRIGGER reject_operation BEFORE UPDATE ON agent_host_service_operation_custody ' +
          `BEGIN SELECT RAISE(ABORT, 'injected ${route} CAS failure'); END`,
      );

    const verify = async () => {
      // Install only after the real beforeimage connection has closed.
      restoreClose = failExactServiceClose(fixture, cleanupError);

      return { phase: 'prepared' as const, evidence_digest: evidenceDigest, handoff_digest: handoffDigest };
    };

    const failure = await rejectionReason(
      route === 'handoff' ? handoff(fixture, source, verify) : reconcile(fixture, source, verify),
    );

    if (failCas) {
      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('CAS and close failures must both survive.');
      expect(failure.message).toBe(`${route} CAS and close failed`);
      const causes: readonly unknown[] = failure.errors;
      expect(causes).toHaveLength(2);
      expect(causes[0]).toBeInstanceOf(Error);

      if (!(causes[0] instanceof Error)) throw new Error('The native CAS failure must survive.');
      expect(causes[0].message).toContain(`injected ${route} CAS failure`);
      expect(causes[1]).toBe(cleanupError);
    } else expect(failure).toBe(cleanupError);
    restoreClose?.();
    restoreClose = undefined;
    retryPendingWorkspaceDatabaseCloses();

    const reopened = reopen(fixture);

    try {
      const row = read(fixture, reopened);

      if (failCas) expect(row).toEqual(prior);
      else {
        expect(row).not.toBeNull();

        if (row === null) throw new Error('The committed handoff must remain observable.');

        if (route === 'handoff') expectHandoffLineage(row, prior);
        else {
          expect(row.phase).toBe('prepared');
          expect(row.revision).toBe(prior.revision + 1);
          expect(row.request_digest).toBe(prior.request_digest);
          expect(row.owner_token).toBeNull();
          expect(row.evidence_digest).toBe(evidenceDigest);
        }
      }

      reconciled = true;
    } finally {
      closeServiceOperationDatabase(reopened);
    }
  } finally {
    restoreClose?.();
    retryPendingWorkspaceDatabaseCloses();

    if (reconciled) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('SERVICE_CUSTODY_CLOSE_FAULT_FIXTURE_RETAINED', fixture.root);
  }
}

export async function unknown() {
  const fixture = openCustodyFixture('service-receipt-close-fault-');
  const receiptError = new Error('injected receipt verification failure');
  const cleanupError = new Error('injected UNKNOWN source close failure');
  let restoreClose: (() => void) | undefined;

  try {
    reserve(fixture);

    const failure = await rejectionReason(
      reconcile(fixture, fixture.database, () => {
        restoreClose = failExactServiceClose(fixture, cleanupError);
        throw receiptError;
      }),
    );

    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('Receipt and close failures must both survive.');
    expect(failure.message).toBe('reconciliation receipt failed and UNKNOWN custody cleanup is unresolved');
    expect(failure.errors).toEqual([receiptError, cleanupError]);
    restoreClose?.();
    restoreClose = undefined;
    retryPendingWorkspaceDatabaseCloses();

    const reopened = reopen(fixture);

    try {
      const row = read(fixture, reopened);

      expect(row?.phase).toBe('unknown');
      expect(row?.owner_token).toBeNull();
      expect(row?.revision).toBe(2);
    } finally {
      closeServiceOperationDatabase(reopened);
    }
  } finally {
    restoreClose?.();
    retryPendingWorkspaceDatabaseCloses();
    console.error('SERVICE_CUSTODY_EXPECTED_UNKNOWN_FIXTURE_RETAINED', fixture.root);
  }
}
