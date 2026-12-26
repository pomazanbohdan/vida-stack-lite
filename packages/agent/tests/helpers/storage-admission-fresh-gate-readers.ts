import { expect } from 'bun:test';
import { writeFileSync, readFileSync } from 'node:fs';
import { type Observers, type RepositoryFixture } from './storage-admission-fresh-gate-fixture.ts';
import { Database } from 'bun:sqlite';
import path from 'node:path';
import {
  acquireStorageReadAdmission,
  assertOnlyStorageAdmissionGate,
  assertWorkspaceDatabaseAdmission,
  closeWorkspaceDatabaseWithAdmission,
  openAdmittedWorkspaceDatabase,
  openExistingWorkspaceDatabaseWithAdmission,
  type StorageReadAdmission,
} from '../../src/config/storage-read-admission.js';
import { closeNativeWorkspaceDatabase } from '../../src/config/workspace-database-raw.js';

export function leaseRetry(fixture: RepositoryFixture, { observeClose, onCleanup }: Observers) {
  const relative = '.vida/unused.sqlite';
  writeFileSync(path.join(fixture.root, relative), '', { flag: 'wx' });
  const admission = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
  const firstCloseError = new Error('injected reader close interruption');
  const secondCloseError = new Error('injected reader retry interruption');
  let gate: Database | undefined;
  let next: StorageReadAdmission | undefined;
  let closeAttempts = 0;
  let closed = false;

  onCleanup(() => admission.close());
  onCleanup(() => next?.close());
  observeClose(
    (db) => {
      gate ??= db;

      if (db === gate) {
        closeAttempts += 1;

        if (closeAttempts === 1) throw firstCloseError;

        if (closeAttempts === 2) throw secondCloseError;
      }
    },
    (db) => {
      if (db === gate) closed = true;
    },
  );
  expect(() => admission.close()).toThrow(/cleanup custody/u);
  expect(closeAttempts).toBe(1);
  expect(() => openExistingWorkspaceDatabaseWithAdmission(fixture.root, relative, admission, false)).toThrow(
    /invalid or expired/u,
  );
  expect(readFileSync(path.join(fixture.root, relative))).toEqual(Buffer.alloc(0));
  expect(() => {
    next = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
  }).toThrow(/pending workspace database closes/u);
  expect(next).toBeUndefined();
  expect(closeAttempts).toBe(2);
  expect(closed).toBe(false);
  next = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
  expect(closed).toBe(true);
  expect(closeAttempts).toBe(3);
  expect(() => openExistingWorkspaceDatabaseWithAdmission(fixture.root, relative, admission, false)).toThrow(
    /invalid or expired/u,
  );
  next.close();
  expect(closeAttempts).toBe(3);
}

interface PairedHandles {
  source?: Database;
  gate?: Database;
}

function interruptPair({ observeClose, observeExec, onCleanup }: Observers) {
  const handles: PairedHandles = {};
  const trace = { ...handles, sourceCloseAttempts: 0, gateCloseAttempts: 0, sourceClosed: false, gateClosed: false };
  const sourceCloseError = new Error('injected paired source close interruption');
  const gateCloseError = new Error('injected paired gate close interruption');
  const closeOrder: string[] = [];
  const deferredBegins: Database[] = [];
  // Inject before Bun's native close call to exercise paired cleanup ordering and custody.

  onCleanup(() => {
    if (trace.source) closeWorkspaceDatabaseWithAdmission(trace.source);
    else if (trace.gate && !trace.gateClosed) closeNativeWorkspaceDatabase(trace.gate);
  });
  observeClose(
    (db) => {
      if (db === trace.source) {
        trace.sourceCloseAttempts += 1;

        if (trace.sourceCloseAttempts === 1) {
          closeOrder.push('source-interrupted');
          throw sourceCloseError;
        }
      }

      if (db === trace.gate) {
        trace.gateCloseAttempts += 1;

        if (trace.gateCloseAttempts <= 2) {
          closeOrder.push(`gate-interrupted-${trace.gateCloseAttempts}`);
          throw gateCloseError;
        }
      }
    },
    (db) => {
      if (db === trace.source) {
        trace.sourceClosed = true;
        closeOrder.push('source-closed');
      }

      if (db === trace.gate) {
        trace.gateClosed = true;
        closeOrder.push('gate-closed');
      }
    },
  );
  observeExec((db, sql) => {
    if (sql === 'BEGIN DEFERRED') {
      trace.gate ??= db;
      deferredBegins.push(db);
    }
  });

  return { trace, sourceCloseError, closeOrder, deferredBegins };
}

export function pairedRetry(fixture: RepositoryFixture, observers: Observers) {
  const relative = '.vida/paired.sqlite';
  writeFileSync(path.join(fixture.root, relative), '', { flag: 'wx' });
  let reader: StorageReadAdmission | undefined;

  const { trace, sourceCloseError, closeOrder, deferredBegins } = interruptPair(observers);
  observers.onCleanup(() => reader?.close());
  trace.source = openAdmittedWorkspaceDatabase(fixture.root, relative, fixture.workspaceId, false);
  const ownedSource = trace.source;
  expect(trace.gate).toBeDefined();
  expect(deferredBegins).toHaveLength(1);
  expect(deferredBegins[0]).toBe(trace.gate);
  let sourceFailure: unknown;

  try {
    closeWorkspaceDatabaseWithAdmission(trace.source);
  } catch (error) {
    sourceFailure = error;
  }

  expect(sourceFailure).toBeInstanceOf(AggregateError);

  if (!(sourceFailure instanceof AggregateError))
    throw new Error('expected paired source close error', { cause: sourceFailure });
  expect(sourceFailure.errors).toContain(sourceCloseError);
  expect(trace.sourceCloseAttempts).toBe(1);
  expect(trace.sourceClosed).toBe(false);
  expect(trace.gateCloseAttempts).toBe(0);
  expect(trace.gateClosed).toBe(false);
  expect(trace.gate!.inTransaction).toBe(true);
  expect(trace.gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);
  expect(trace.source.query<{ value: number }, []>('SELECT 1 AS value').get()?.value).toBe(1);
  expect(() => assertWorkspaceDatabaseAdmission(ownedSource, fixture.root, relative, fixture.workspaceId)).toThrow(
    /lacks a live paired admission lease/u,
  );

  const firstReaderBegins = deferredBegins.length;
  const expected = ['source-interrupted', 'source-closed'];

  for (const attempt of [1, 2]) {
    expect(() => {
      reader = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
    }).toThrow(/pending workspace database closes remain unresolved/u);
    expect(reader).toBeUndefined();
    expected.push('gate-interrupted-' + attempt);
    expect(closeOrder).toEqual(expected);
    expect(trace.sourceCloseAttempts).toBe(2);
    expect(trace.sourceClosed).toBe(true);
    expect(trace.gateCloseAttempts).toBe(attempt);
    expect(trace.gateClosed).toBe(false);
    expect(deferredBegins).toHaveLength(firstReaderBegins);

    if (attempt === 1) expect(trace.gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);
  }

  reader = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, relative);
  expect(closeOrder).toEqual([
    'source-interrupted',
    'source-closed',
    'gate-interrupted-1',
    'gate-interrupted-2',
    'gate-closed',
  ]);
  expect(trace.sourceCloseAttempts).toBe(2);
  expect(trace.gateCloseAttempts).toBe(3);
  expect(trace.gateClosed).toBe(true);
  expect(deferredBegins).toHaveLength(firstReaderBegins + 1);
  reader.close();
  reader = undefined;
  expect(trace.sourceCloseAttempts).toBe(2);
  expect(trace.gateCloseAttempts).toBe(3);
}

export function inspection(fixture: RepositoryFixture, { observeClose, onCleanup }: Observers) {
  const initial = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
  initial.close();
  const closeError = new Error('injected gate inspection close interruption');
  let gate: Database | undefined;
  let closeAttempts = 0;
  let gateClosed = false;
  let owner: StorageReadAdmission | undefined;

  onCleanup(() => owner?.close());
  onCleanup(() => {
    if (gate && !gateClosed) closeNativeWorkspaceDatabase(gate);
  });
  observeClose(
    (db) => {
      if (!gate) gate = db;

      if (db === gate) {
        closeAttempts += 1;

        if (closeAttempts === 1) throw closeError;
      }
    },
    (db) => {
      if (db === gate) gateClosed = true;
    },
  );
  let failure: unknown;

  try {
    assertOnlyStorageAdmissionGate(fixture.root, 'd'.repeat(64));
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(AggregateError);

  if (!(failure instanceof AggregateError)) throw new Error('expected inspection and close errors', { cause: failure });
  const errors: unknown[] = failure.errors;
  expect(errors).toHaveLength(2);
  const identityError = errors[0];

  if (!(identityError instanceof Error)) throw new Error('missing gate identity error', { cause: identityError });
  expect(identityError.message).toMatch(/gate identity differs/u);
  expect(errors[1]).toBe(closeError);
  expect(gate).toBeDefined();
  expect(closeAttempts).toBe(1);
  expect(gateClosed).toBe(false);
  expect(gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);

  owner = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
  expect(closeAttempts).toBe(2);
  expect(gateClosed).toBe(true);
  expect(() => gate!.query<{ value: bigint }, []>('SELECT 1 AS value').get()).toThrow();
  owner.close();
  owner = undefined;
}
