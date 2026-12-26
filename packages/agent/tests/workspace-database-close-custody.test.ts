import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  closeNativeWorkspaceDatabase,
  finishWorkspaceDatabaseCloseAsync,
  openUnadmittedWorkspaceDatabase,
  retainFailedWorkspaceDatabaseClose,
  retryPendingWorkspaceDatabaseCloses,
  withWorkspaceDatabaseClose,
  withWorkspaceDatabaseCloseAsync,
  workspaceDatabaseFileIdentity,
} from '../src/config/workspace-database-raw.js';
import {
  acquireStorageReadAdmission,
  assertWorkspaceDatabaseAdmission,
  closeWorkspaceDatabaseWithAdmission,
  openDatabaseWithStorageAdmission,
  openExistingWorkspaceDatabaseWithAdmission,
} from '../src/config/storage-read-admission.js';
import {
  PROJECT_ACTIVATION_PATH,
  PROJECT_UPGRADE_OPERATION_PATH,
  PROJECT_WORKSPACE_DATABASE_PATH,
} from '../src/config/project-paths.js';
import { inspectInitialWorkspaceDatabaseImage } from '../src/config/project-upgrade-storage.js';

import {
  flattenErrors,
  thrownBy,
  outcomeOf,
  checkAggregate,
  closeCase,
  closeCases,
  mismatchedImage,
  inspectStats,
  replaceGateAtAdmission,
  traceCloses,
  traceGates,
  withExistingDatabaseFixture,
} from './helpers/workspace-close-fixture.js';

test('native sync close accumulator preserves each exact terminal outcome', () => {
  for (const scenario of closeCases) {
    const { database, work, close, verify, message } = closeCase('sync', scenario);
    let value;

    try {
      value = withWorkspaceDatabaseClose(database, work, close, message);
    } catch (error) {
      verify({ ok: false, error });
      continue;
    }

    verify({ ok: true, value });
  }
});

test('native async close accumulator awaits work and preserves each exact terminal outcome', async () => {
  for (const scenario of closeCases) {
    const { database, work, close, verify, message } = closeCase('async', scenario);

    const delayed = async () => {
      await Promise.resolve();

      return work();
    };

    verify(await outcomeOf(() => withWorkspaceDatabaseCloseAsync(database, delayed, close, message)));
  }
});

test('native async close waits for owned work before closing its handle', async () => {
  const database = new Database(':memory:');

  const started = Promise.withResolvers<void>(),
    blockedWork = Promise.withResolvers<void>();

  let closeAttempts = 0;

  const pending = withWorkspaceDatabaseCloseAsync(
    database,
    async () => {
      started.resolve();
      await blockedWork.promise;

      return 'settled result';
    },
    (owned) => {
      expect(owned).toBe(database);
      closeAttempts += 1;
      closeNativeWorkspaceDatabase(owned);
    },
    'async deferred work and close',
  );

  await started.promise;
  expect(closeAttempts).toBe(0);
  expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
  blockedWork.resolve();
  expect(await pending).toBe('settled result');
  expect(closeAttempts).toBe(1);
  expect(() => database.query('SELECT 1').get()).toThrow();
});

test('native async close waits for delayed owned cleanup before returning or rethrowing', async () => {
  const bodyError = new Error('async body failed before delayed close');

  for (const bodyFails of [false, true]) {
    const database = new Database(':memory:');

    const closeStarted = Promise.withResolvers<void>(),
      blockedClose = Promise.withResolvers<void>();

    let closeAttempts = 0;
    let settled = false;

    const pending = withWorkspaceDatabaseCloseAsync(
      database,
      async () => {
        if (bodyFails) throw bodyError;

        return 'native result';
      },
      async (owned) => {
        expect(owned).toBe(database);
        closeAttempts += 1;
        closeStarted.resolve();
        await blockedClose.promise;
        closeNativeWorkspaceDatabase(owned);
      },
      `async delayed close with bodyFails=${bodyFails}`,
    ).finally(() => {
      settled = true;
    });

    await closeStarted.promise;
    expect(settled).toBe(false);
    expect(closeAttempts).toBe(1);
    expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    blockedClose.resolve();

    if (bodyFails) {
      const outcome = await outcomeOf(() => pending);
      expect(outcome.ok).toBe(false);
      expect(outcome.error).toBe(bodyError);
    } else {
      expect(await pending).toBe('native result');
    }

    expect(settled).toBe(true);
    expect(closeAttempts).toBe(1);
    expect(() => database.query('SELECT 1').get()).toThrow();
  }
});

test('native async close-only and body-plus-close failures preserve exact causes, including undefined', async () => {
  const closeError = new Error('async close failed');

  for (const bodyFails of [false, true]) {
    const database = new Database(':memory:');
    let closeAttempts = 0;

    const outcome = await outcomeOf(() =>
      withWorkspaceDatabaseCloseAsync(
        database,
        async () => {
          if (bodyFails) throw undefined;

          return 'native result';
        },
        async (owned) => {
          expect(owned).toBe(database);
          closeAttempts++;
          await Promise.resolve();
          throw closeError;
        },
        `async failing close with bodyFails=${bodyFails}`,
      ),
    );

    expect(closeAttempts).toBe(1);
    expect(outcome.ok).toBe(false);

    if (bodyFails) checkAggregate(outcome.error, [undefined, closeError]);
    else expect(outcome.error).toBe(closeError);
    expect(database.query<{ value: number | bigint }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    closeNativeWorkspaceDatabase(database);
  }
});

test('opaque ledger/bridge protocol control attempts both closes and preserves nested cause order', async () => {
  // This owner control proves callback and accumulator ordering only; it does not model runtime admission.
  const bodyError = new Error('owned operation failed');
  const ledgerError = new Error('owned ledger close failed');
  const bridgeError = new Error('owned bridge close failed');
  const closeOrder: string[] = [];

  const owner = {
    ledgerAttempts: 0,
    bridgeAttempts: 0,
    async closeLedger(): Promise<void> {
      this.ledgerAttempts += 1;
      closeOrder.push('ledger');
      await Promise.resolve();
      throw ledgerError;
    },
    async closeBridge(): Promise<void> {
      this.bridgeAttempts += 1;
      closeOrder.push('bridge');
      await Promise.resolve();
      throw bridgeError;
    },
  };

  const ledgerOutcome = await outcomeOf(() => owner.closeLedger());

  const outcome = await outcomeOf(() =>
    finishWorkspaceDatabaseCloseAsync(
      owner,
      { ok: false, error: bodyError },
      async (owned) => {
        await finishWorkspaceDatabaseCloseAsync(
          owned,
          ledgerOutcome,
          (nestedOwner) => nestedOwner.closeBridge(),
          'owned ledger and bridge close both failed',
        );
      },
      'owned operation and ledger/bridge close both failed',
    ),
  );

  expect(outcome.ok).toBe(false);
  expect(flattenErrors(outcome.error)).toEqual([bodyError, ledgerError, bridgeError]);
  expect(owner.ledgerAttempts).toBe(1);
  expect(owner.bridgeAttempts).toBe(1);
  expect(closeOrder).toEqual(['ledger', 'bridge']);
});

for (const failurePoint of ['schema', 'sentinel'] as const) {
  test(`initial image ${failurePoint} denial preserves its cause and paired close custody`, async () => {
    const { image, expected } = await mismatchedImage(failurePoint);
    const relative = PROJECT_WORKSPACE_DATABASE_PATH;
    withExistingDatabaseFixture(
      `workspace-db-upgrade-${failurePoint}-close-`,
      (fixture, addCleanup) => {
        writeFileSync(fixture.file, Buffer.from(image.bytes_base64, 'base64'));
        const before = readFileSync(fixture.file);

        const validationMessage =
          failurePoint === 'schema'
            ? 'VIDA upgrade storage: initial schema closure differs'
            : 'VIDA upgrade storage: bootstrap sentinel belongs to another operation';

        const sourceCloseError = new Error(`injected ${failurePoint} inspection close interruption`);
        const failOnAttempt = failurePoint === 'schema' ? 2 : 1;

        const sources = traceCloses(
          addCleanup,
          (db) => path.resolve(db.filename) === fixture.file,
          (attempt) => {
            if (attempt >= failOnAttempt) throw sourceCloseError;
          },
        );

        const gates = traceGates(addCleanup, fixture.root);
        addCleanup(() => retryPendingWorkspaceDatabaseCloses());
        const failure = thrownBy(() => inspectInitialWorkspaceDatabaseImage(fixture.root, relative, expected));
        expect(failure).toBeInstanceOf(AggregateError);
        const errors = flattenErrors(failure);
        expect(errors.some((error) => error instanceof Error && error.message === validationMessage)).toBe(true);
        expect(errors).toContain(sourceCloseError);

        const source = sources.handles.at(-1),
          gate = gates.handles.at(-1);

        if (!source || !gate) throw new Error('inspection did not expose its source and admission gate');

        const checkPending = (attempts: number) => {
          expect(sources.handles).toHaveLength(attempts);
          expect(sources.handles.at(-1)).toBe(source);
          expect(source.query<{ value: number | bigint }, []>('SELECT 1 AS value').get()).toEqual({
            value: failurePoint === 'schema' ? 1n : 1,
          });
          expect(gate.inTransaction).toBe(true);
          expect(readFileSync(fixture.file)).toEqual(before);
        };

        checkPending(failOnAttempt);
        expect(existsSync(path.join(fixture.root, PROJECT_UPGRADE_OPERATION_PATH))).toBe(false);
        expect(existsSync(path.join(fixture.root, PROJECT_ACTIVATION_PATH))).toBe(false);
        const acquire = () => acquireStorageReadAdmission(fixture.root, image.binding.workspace_id, relative);
        expect(acquire).toThrow(/pending workspace database closes remain unresolved/u);
        checkPending(failOnAttempt + 1);
        gates.restore();
        sources.restore();
        retryPendingWorkspaceDatabaseCloses();
        expect(() => source.query('SELECT 1 AS value').get()).toThrow();
        expect(() => gate.query('SELECT 1 AS value').get()).toThrow();
        acquire().close();
        expect(readFileSync(fixture.file)).toEqual(before);
      },
      relative,
    );
  });
}

test.skipIf(process.platform !== 'linux')('capture transfers cleanup custody before post-open identity guards', () => {
  withExistingDatabaseFixture('workspace-db-capture-transfer-', (fixture, addCleanup) => {
    const backup = fixture.file + '.owned-backup';
    let captured: Database | undefined;
    let closed = false;

    const openError = thrownBy(() =>
      openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false, false, (database) => {
        captured = database;
        addCleanup(() => {
          if (!closed) closeNativeWorkspaceDatabase(database);
        });
        renameSync(fixture.file, backup);
        writeFileSync(fixture.file, '', { flag: 'wx' });
      }),
    );

    expect(openError).toBeInstanceOf(Error);
    expect(String(openError)).toMatch(/file or parent changed during open/u);

    if (!captured) throw new Error('capture callback did not observe the native database');
    const database = captured;
    expect(() => workspaceDatabaseFileIdentity(database)).toThrow(/no verified existing-file identity/u);
    expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    closeNativeWorkspaceDatabase(database);
    closed = true;
  });
});

test('reusing one admission cannot replace its existing source connection owner', () => {
  withExistingDatabaseFixture('workspace-db-admission-reuse-', (fixture, addCleanup) => {
    const relative = 'db/workspace.sqlite';
    const workspaceId = 'a'.repeat(64);
    const admission = acquireStorageReadAdmission(fixture.root, workspaceId, relative);
    const source = openExistingWorkspaceDatabaseWithAdmission(fixture.root, relative, admission, false);
    const trace = traceCloses(addCleanup, (db) => db === source);
    let pairedCloseCompleted = false;
    addCleanup(() => {
      if (!pairedCloseCompleted) {
        try {
          closeWorkspaceDatabaseWithAdmission(source);
        } finally {
          if (!trace.closed.has(source)) trace.native.call(source, true);
        }
      }
    });
    expect(() => openExistingWorkspaceDatabaseWithAdmission(fixture.root, relative, admission, false)).toThrow(
      /admission already owns a database/u,
    );
    assertWorkspaceDatabaseAdmission(source, fixture.root, relative, workspaceId);
    expect(source.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    closeWorkspaceDatabaseWithAdmission(source);
    pairedCloseCompleted = true;
    expect(trace.handles).toHaveLength(1);
    expect(trace.closed.has(source)).toBe(true);
    expect(() => source.query('SELECT 1').get()).toThrow();
  });
});

test('fresh factory closes its acquired gate when the pre-open identity guard fails', () => {
  withExistingDatabaseFixture('workspace-db-factory-gate-guard-', (fixture, addCleanup) => {
    const relative = 'db/workspace.sqlite';
    const workspaceId = 'b'.repeat(64);
    const gates = traceGates(addCleanup);
    const closes = traceCloses(addCleanup, (db) => db === gates.handles[0]);
    const captured = replaceGateAtAdmission(fixture.root, addCleanup);
    let openerCalls = 0;

    const error = thrownBy(() =>
      openDatabaseWithStorageAdmission(fixture.root, workspaceId, relative, () => {
        openerCalls++;
        throw new Error('source opener ran before its admission identity check');
      }),
    );

    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(/gate file or parent was replaced/u);
    expect(openerCalls).toBe(0);
    expect(captured()).toBeDefined();
    expect(gates.handles).toHaveLength(1);
    expect(closes.handles).toHaveLength(1);
    const gate = gates.handles[0];

    if (!gate) throw new Error('gate transaction receiver was not captured');
    expect(closes.handles[0]).toBe(gate);
    expect(() => gate.query('SELECT 1').get()).toThrow();
  });
});

test('capture failure retains the exact native handle until shared retry closes it', () => {
  withExistingDatabaseFixture('workspace-db-close-retry-', (fixture, addCleanup) => {
    const captureError = new Error('injected capture interruption');
    const firstCloseError = new Error('injected first native close-boundary interruption');
    const secondCloseError = new Error('injected second native close-boundary interruption');
    let captured: Database | undefined;

    const trace = traceCloses(
      addCleanup,
      (db) => db === captured,
      (attempt) => {
        if (attempt === 1) throw firstCloseError;

        if (attempt === 2) throw secondCloseError;
      },
    );

    const openError = thrownBy(() =>
      openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false, true, (db) => {
        captured = db;
        addCleanup(() => {
          if (!trace.closed.has(db)) closeNativeWorkspaceDatabase(db);
        });
        throw captureError;
      }),
    );

    expect(openError).toBe(captureError);
    expect(trace.handles).toHaveLength(0);

    if (!captured) throw new Error('capture callback did not observe the native database');
    const database: Database = captured;
    const query = () => database.query<{ value: bigint }, []>('SELECT 1 AS value').get();
    expect(query()).toEqual({ value: 1n });
    expect(thrownBy(() => closeNativeWorkspaceDatabase(database))).toBe(firstCloseError);
    expect(trace.handles).toHaveLength(1);
    expect(() => retainFailedWorkspaceDatabaseClose(database, () => {})).toThrow(/another cleanup owner/u);
    checkAggregate(thrownBy(retryPendingWorkspaceDatabaseCloses), [secondCloseError]);
    expect(query()).toEqual({ value: 1n });
    retryPendingWorkspaceDatabaseCloses();
    expect(trace.closed.has(database)).toBe(true);
    expect(trace.handles).toHaveLength(3);
    retryPendingWorkspaceDatabaseCloses();
    expect(trace.handles).toHaveLength(3);
    expect(query).toThrow();
  });
});

test('raw open without capture keeps verified identity and normal native close behavior', () => {
  withExistingDatabaseFixture('workspace-db-no-capture-', (fixture, addCleanup) => {
    const database = openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false);
    addCleanup(() => closeNativeWorkspaceDatabase(database));
    const identity = workspaceDatabaseFileIdentity(database);
    expect(identity.dev).toBeGreaterThanOrEqual(0n);
    expect(identity.ino).toBeGreaterThan(0n);
    expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
  });
});

test('raw open preserves exact large stat identities from the native stat boundary', () => {
  withExistingDatabaseFixture('workspace-db-large-stat-identity-', (fixture, addCleanup) => {
    const expectedDev = 9_007_199_254_740_992n;
    const expectedIno = 9_007_199_254_740_993n;
    inspectStats(addCleanup, (file, options, observed) => {
      if (observed !== undefined && file === fixture.file && options?.bigint === true)
        return Object.assign(observed, { dev: expectedDev, ino: expectedIno });

      return observed;
    });
    const database = openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false);
    addCleanup(() => closeNativeWorkspaceDatabase(database));
    const identity = workspaceDatabaseFileIdentity(database);
    expect(identity.dev).toBe(expectedDev);
    expect(identity.ino).toBe(expectedIno);
    expect(identity.dev).not.toBe(identity.ino);
  });
});
