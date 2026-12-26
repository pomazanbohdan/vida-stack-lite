import { expect } from 'bun:test';
import {
  type Observers,
  type RepositoryFixture,
  rejectedError,
  includesError,
  includesExpiredMessage,
  countError,
} from './storage-admission-fresh-gate-fixture.ts';
import { expectRejection } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { withExclusiveStorageAdmission } from '../../src/config/storage-read-admission.js';
import {
  openUnadmittedWorkspaceDatabase,
  retryPendingWorkspaceDatabaseCloses,
} from '../../src/config/workspace-database-raw.js';

export async function nestedErrors(fixture: RepositoryFixture, { observeClose, observeExec }: Observers) {
  const relative = '.vida/aux.sqlite';
  const bodyError = new Error('original body error');
  const nativeCloseError = new Error('injected source close interruption');
  const nestedCloseError = new AggregateError([nativeCloseError], 'nested source close failure');
  const bodyAndCloseError = new AggregateError([bodyError, nestedCloseError], 'body and source close failed');
  let source: Database | undefined;
  let sourceCloseAttempts = 0;
  let sourceClosed = false;
  let gate: Database | undefined;
  const exclusiveBegins: Database[] = [];
  let gateClosed = false;
  let gateCloseAttempts = 0;
  observeClose(
    (db) => {
      if (db === source) {
        sourceCloseAttempts += 1;

        if (sourceCloseAttempts === 1) throw nativeCloseError;
      }

      if (db === gate) gateCloseAttempts += 1;
    },
    (db) => {
      if (db === source) sourceClosed = true;

      if (db === gate) gateClosed = true;
    },
  );
  observeExec((db, sql) => {
    if (sql === 'BEGIN EXCLUSIVE') {
      exclusiveBegins.push(db);
      gate = exclusiveBegins[0];
    }
  });

  const attempt = withExclusiveStorageAdmission(
    fixture.root,
    fixture.workspaceId,
    (sourceOwner) => {
      const opened = openUnadmittedWorkspaceDatabase(fixture.root, relative, false, true, sourceOwner.captureSource);

      source = opened;

      return 'held Host fence';
    },
    async (proof) => {
      try {
        proof.closeSource(source!);
      } catch {
        throw bodyAndCloseError;
      }
    },
  );

  const observedError = await rejectedError(attempt);

  expect(observedError).toBe(bodyAndCloseError);
  expect(bodyAndCloseError.errors).toHaveLength(2);
  expect(bodyAndCloseError.errors[0]).toBe(bodyError);
  expect(bodyAndCloseError.errors[1]).toBe(nestedCloseError);
  expect(nestedCloseError.errors).toEqual([nativeCloseError]);
  expect(countError(observedError, bodyError)).toBe(1);
  expect(countError(observedError, nativeCloseError)).toBe(1);
  expect(sourceCloseAttempts).toBe(1);
  expect(sourceClosed).toBe(false);
  expect(source!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
  expect(gate).toBeDefined();
  expect(gate!.inTransaction).toBe(true);
  expect(gateCloseAttempts).toBe(0);

  retryPendingWorkspaceDatabaseCloses();
  expect(sourceCloseAttempts).toBe(2);
  expect(sourceClosed).toBe(true);
  expect(gateCloseAttempts).toBe(1);
  expect(gateClosed).toBe(true);
}

export async function callbackFailure(
  fixture: RepositoryFixture,
  { observeClose, observeExec }: Observers,
  failurePoint: 'verifier' | 'body',
) {
  const relative = '.vida/aux.sqlite';
  const expectedError = new Error(`injected captured source ${failurePoint} failure`);
  let source: Database | undefined;
  let sourceClosed = false;
  let gate: Database | undefined;
  const exclusiveBegins: Database[] = [];
  let gateClosed = false;
  let verifierCalls = 0;
  let bodyCalls = 0;
  const closeOrder: string[] = [];

  observeClose(
    () => undefined,
    (db) => {
      if (db === source) {
        sourceClosed = true;
        closeOrder.push('source-closed');
      }

      if (db === gate) {
        gateClosed = true;
        closeOrder.push('gate-closed');
      }
    },
  );
  observeExec((db, sql) => {
    if (sql === 'BEGIN EXCLUSIVE') {
      exclusiveBegins.push(db);
      gate = exclusiveBegins[0];
    }

    if (db === gate && sql === 'ROLLBACK') closeOrder.push('gate-rollback');
  });

  const attempt = withExclusiveStorageAdmission(
    fixture.root,
    fixture.workspaceId,
    (sourceOwner) => {
      verifierCalls += 1;

      const opened = openUnadmittedWorkspaceDatabase(fixture.root, relative, false, true, sourceOwner.captureSource);

      source ??= opened;

      if (failurePoint === 'verifier') throw expectedError;

      return 'held Host fence';
    },
    async (proof) => {
      bodyCalls += 1;
      expect(proof.assertActive).toBeTypeOf('function');

      if (failurePoint === 'body') throw expectedError;
    },
  );

  await expectRejection(attempt, expectedError.message);

  const observedReason = await rejectedError(attempt);

  expect(observedReason).toBe(expectedError);
  expect(source).toBeDefined();
  expect(sourceClosed).toBe(true);
  expect(gate).toBeDefined();
  expect(gateClosed).toBe(true);
  expect(closeOrder.indexOf('source-closed')).toBeLessThan(closeOrder.indexOf('gate-rollback'));
  expect(closeOrder.indexOf('gate-rollback')).toBeLessThan(closeOrder.indexOf('gate-closed'));
  expect(verifierCalls).toBe(1);
  expect(bodyCalls).toBe(failurePoint === 'body' ? 1 : 0);
}

export async function expiredCapture(fixture: RepositoryFixture, { observeClose, observeExec }: Observers) {
  const relative = '.vida/aux.sqlite';
  const closeError = new Error('injected expired source close interruption');
  const closeAttempts: Database[] = [];
  let gate: Database | undefined;
  const exclusiveBegins: Database[] = [];
  let gateCloseAttempts = 0;
  let gateClosed = false;
  let capturedSource: Database | undefined;
  let sourceClosed = false;

  let savedProof:
    | {
        readonly captureSource: (database: Database) => void;
        readonly closeSource: (database: Database) => void;
        assertActive(this: void): void;
      }
    | undefined;

  observeClose(
    (db) => {
      if (db === gate) gateCloseAttempts += 1;

      if (db === capturedSource) {
        closeAttempts.push(db);

        if (closeAttempts.length === 1) throw closeError;
      }
    },
    (db) => {
      if (db === gate) gateClosed = true;

      if (db === capturedSource) sourceClosed = true;
    },
  );
  observeExec((db, sql) => {
    if (sql === 'BEGIN EXCLUSIVE') {
      exclusiveBegins.push(db);
      gate = exclusiveBegins[0];
    }
  });
  await withExclusiveStorageAdmission(
    fixture.root,
    fixture.workspaceId,
    () => 'held Host fence',
    async (proof) => {
      savedProof = proof;
    },
  );

  if (!savedProof) throw new Error('successful exclusive operation did not expose a source proof');
  expect(gate).toBeDefined();
  expect(gateClosed).toBe(true);
  expect(gateCloseAttempts).toBe(1);

  let captureError: unknown;

  try {
    openUnadmittedWorkspaceDatabase(fixture.root, relative, false, true, (database) => {
      capturedSource = database;
      savedProof!.captureSource(database);
    });
  } catch (error) {
    captureError = error;
  }

  expect(captureError).toBeDefined();

  if (!(captureError instanceof Error)) throw new Error('Expected captured source admission to fail with an Error.');

  expect(includesExpiredMessage(captureError)).toBe(true);
  expect(includesError(captureError, closeError)).toBe(true);
  expect(capturedSource).toBeDefined();
  expect(closeAttempts).toHaveLength(1);
  expect(closeAttempts[0]).toBe(capturedSource);
  expect(sourceClosed).toBe(false);
  expect(capturedSource!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
  expect(gateCloseAttempts).toBe(1);

  retryPendingWorkspaceDatabaseCloses();
  expect(closeAttempts).toHaveLength(2);
  expect(closeAttempts[1]).toBe(capturedSource);
  expect(sourceClosed).toBe(true);
  expect(gateCloseAttempts).toBe(1);
  expect(gateClosed).toBe(true);
}
