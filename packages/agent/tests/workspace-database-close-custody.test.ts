import { expect, spyOn, test } from 'bun:test';
import { Database, type Changes, type SQLQueryBindings } from 'bun:sqlite';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { isRecord } from '../src/contracts/forward-controller-values.js';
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
import {
  inspectInitialWorkspaceDatabaseImage,
  prepareInitialWorkspaceDatabaseImage,
} from '../src/config/project-upgrade-storage.js';

const testBudgetNs = 5_000_000_000n;
const closeCallableSchema = z.function();
const inodeSchema = z.bigint();

interface ExistingDatabaseFixture {
  readonly root: string;
  readonly file: string;
}

type FixtureCleanup = () => void;

interface CapturableStorageAdmission {
  readonly schema: 'VidaStorageReadAdmission/v1';
  close(): void;
}

function isCapturableStorageAdmission(value: unknown): value is CapturableStorageAdmission {
  return (
    isRecord(value) &&
    value.schema === 'VidaStorageReadAdmission/v1' &&
    closeCallableSchema.safeParse(value.close).success
  );
}

function withLstatSyncImplementation(
  nativeStat: typeof fs.lstatSync,
  inspect: (
    file: fs.PathLike,
    options: fs.StatOptions | undefined,
    observed: fs.Stats | fs.BigIntStats | undefined,
  ) => fs.Stats | fs.BigIntStats | undefined,
): typeof fs.lstatSync {
  function inspectedStat(file: fs.PathLike): fs.Stats;
  function inspectedStat(
    file: fs.PathLike,
    options?: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry?: true | undefined },
  ): fs.Stats;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry?: true | undefined },
  ): fs.BigIntStats;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint?: false | undefined; throwIfNoEntry: false },
  ): fs.Stats | undefined;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { bigint: true; throwIfNoEntry: false },
  ): fs.BigIntStats | undefined;
  function inspectedStat(
    file: fs.PathLike,
    options: fs.StatOptions & { throwIfNoEntry?: true | undefined },
  ): fs.Stats | fs.BigIntStats;
  function inspectedStat(file: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined;
  function inspectedStat(file: fs.PathLike, options?: fs.StatOptions): fs.Stats | fs.BigIntStats | undefined {
    return inspect(file, options, nativeStat(file, options));
  }

  return inspectedStat;
}

function withExistingDatabaseFixture(
  prefix: string,
  body: (fixture: ExistingDatabaseFixture, addCleanup: (cleanup: FixtureCleanup) => void) => void,
  relative = 'db/workspace.sqlite',
): void {
  const started = process.hrtime.bigint();
  const cleanups: FixtureCleanup[] = [];
  const cleanupErrors: unknown[] = [];
  let root: string | undefined;
  let bodyFailed = false;
  let bodyError: unknown;
  let bodyPassed = false;

  try {
    root = mkdtempSync(path.join(tmpdir(), prefix));
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '', { flag: 'wx' });
    body({ root, file }, (cleanup) => cleanups.push(cleanup));
    bodyPassed = true;
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
  } finally {
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (root) {
      const expired = process.hrtime.bigint() - started >= testBudgetNs;

      if (bodyPassed && cleanupErrors.length === 0 && !expired) {
        try {
          rmSync(root, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
        }
      }

      if (bodyFailed || cleanupErrors.length > 0 || expired)
        console.error(`Retained failed or expired workspace database fixture: ${root}`);
    }
  }

  if (bodyFailed && cleanupErrors.length > 0)
    throw new AggregateError(
      [bodyError, ...cleanupErrors],
      `workspace database fixture body and cleanup failed; retained root: ${root ?? '(root creation failed)'}`,
    );

  if (bodyFailed) {
    if (root) console.error(`Retained workspace database fixture after body failure: ${root}`);
    throw bodyError;
  }

  if (cleanupErrors.length > 0)
    throw new AggregateError(
      cleanupErrors,
      `workspace database fixture cleanup failed; retained root: ${root ?? '(root creation failed)'}`,
    );
}

const bootstrapBinding = {
  schema: 'VidaWorkspaceBootstrap/v1' as const,
  operation_id: 'close-custody-inspection-001',
  workspace_id: '0'.repeat(64),
  plan_digest: '1'.repeat(64),
  bundle_digest: '2'.repeat(64),
  input_digest: '3'.repeat(64),
  authority_digest: '4'.repeat(64),
  token_digest: '5'.repeat(64),
};

function flattenErrors(value: unknown, seen = new Set<unknown>()): unknown[] {
  if (!(value instanceof AggregateError) || seen.has(value)) return [value];
  seen.add(value);

  return value.errors.flatMap((error) => flattenErrors(error, seen));
}

function thrownBy(work: () => unknown): {
  readonly threw: boolean;
  readonly value?: unknown;
  readonly error?: unknown;
} {
  try {
    return { threw: false, value: work() };
  } catch (error) {
    return { threw: true, error };
  }
}

async function thrownByAsync(work: () => Promise<unknown>): Promise<{
  readonly threw: boolean;
  readonly value?: unknown;
  readonly error?: unknown;
}> {
  try {
    return { threw: false, value: await work() };
  } catch (error) {
    return { threw: true, error };
  }
}

test('native sync close accumulator preserves each exact terminal outcome', () => {
  const bodyError = new Error('sync body failed');
  const closeError = new Error('sync close failed');

  const cases = [
    { name: 'success', bodyFails: false, closeFails: false },
    { name: 'body only', bodyFails: true, closeFails: false },
    { name: 'close only', bodyFails: false, closeFails: true },
    { name: 'body and close', bodyFails: true, closeFails: true },
  ] as const;

  for (const scenario of cases) {
    const database = new Database(':memory:');
    let closeAttempts = 0;

    const result = thrownBy(() =>
      withWorkspaceDatabaseClose(
        database,
        () => {
          if (scenario.bodyFails) throw bodyError;

          return 'native result';
        },
        (owned) => {
          expect(owned).toBe(database);
          closeAttempts += 1;

          if (scenario.closeFails) throw closeError;
          closeNativeWorkspaceDatabase(owned);
        },
        `sync ${scenario.name}`,
      ),
    );

    expect(closeAttempts).toBe(1);

    if (!scenario.bodyFails && !scenario.closeFails) {
      expect(result).toEqual({ threw: false, value: 'native result' });
      expect(() => database.query('SELECT 1').get()).toThrow();
    } else if (scenario.bodyFails && !scenario.closeFails) {
      expect(result).toEqual({ threw: true, error: bodyError });
      expect(() => database.query('SELECT 1').get()).toThrow();
    } else if (!scenario.bodyFails) {
      expect(result).toEqual({ threw: true, error: closeError });
      closeNativeWorkspaceDatabase(database);
    } else {
      expect(result.threw).toBe(true);
      expect(result.error).toBeInstanceOf(AggregateError);

      if (!(result.error instanceof AggregateError))
        throw new Error('expected aggregate sync body and close failure', { cause: result.error });
      expect(result.error.errors).toEqual([bodyError, closeError]);
      closeNativeWorkspaceDatabase(database);
    }
  }
});

test('native async close accumulator awaits work and preserves each exact terminal outcome', async () => {
  const bodyError = new Error('async body failed');
  const closeError = new Error('async close failed');

  const cases = [
    { name: 'success', bodyFails: false, closeFails: false },
    { name: 'body only', bodyFails: true, closeFails: false },
    { name: 'close only', bodyFails: false, closeFails: true },
    { name: 'body and close', bodyFails: true, closeFails: true },
  ] as const;

  for (const scenario of cases) {
    const database = new Database(':memory:');
    let closeAttempts = 0;
    let result: { readonly threw: boolean; readonly error?: unknown };

    try {
      const value = await withWorkspaceDatabaseCloseAsync(
        database,
        async () => {
          await Promise.resolve();

          if (scenario.bodyFails) throw bodyError;

          return 'native result';
        },
        (owned) => {
          expect(owned).toBe(database);
          closeAttempts += 1;

          if (scenario.closeFails) throw closeError;
          closeNativeWorkspaceDatabase(owned);
        },
        `async ${scenario.name}`,
      );

      result = { threw: false, error: value };
    } catch (error) {
      result = { threw: true, error };
    }

    expect(closeAttempts).toBe(1);

    if (!scenario.bodyFails && !scenario.closeFails) {
      expect(result).toEqual({ threw: false, error: 'native result' });
      expect(() => database.query('SELECT 1').get()).toThrow();
    } else if (scenario.bodyFails && !scenario.closeFails) {
      expect(result).toEqual({ threw: true, error: bodyError });
      expect(() => database.query('SELECT 1').get()).toThrow();
    } else if (!scenario.bodyFails) {
      expect(result).toEqual({ threw: true, error: closeError });
      closeNativeWorkspaceDatabase(database);
    } else {
      expect(result.threw).toBe(true);
      expect(result.error).toBeInstanceOf(AggregateError);

      if (!(result.error instanceof AggregateError))
        throw new Error('expected aggregate async body and close failure', { cause: result.error });
      expect(result.error.errors).toEqual([bodyError, closeError]);
      closeNativeWorkspaceDatabase(database);
    }
  }
});

test('native async close waits for owned work before closing its handle', async () => {
  const database = new Database(':memory:');
  let signalStarted: (() => void) | undefined;
  let releaseWork: (() => void) | undefined;

  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });

  const blockedWork = new Promise<void>((resolve) => {
    releaseWork = resolve;
  });

  let closeAttempts = 0;

  const pending = withWorkspaceDatabaseCloseAsync(
    database,
    async () => {
      signalStarted?.();
      await blockedWork;

      return 'settled result';
    },
    (owned) => {
      expect(owned).toBe(database);
      closeAttempts += 1;
      closeNativeWorkspaceDatabase(owned);
    },
    'async deferred work and close',
  );

  await started;
  expect(closeAttempts).toBe(0);
  expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
  releaseWork?.();
  expect(await pending).toBe('settled result');
  expect(closeAttempts).toBe(1);
  expect(() => database.query('SELECT 1').get()).toThrow();
});

test('native async close waits for delayed owned cleanup before returning or rethrowing', async () => {
  const bodyError = new Error('async body failed before delayed close');

  for (const bodyFails of [false, true]) {
    const database = new Database(':memory:');
    let signalCloseStarted: (() => void) | undefined;
    let releaseClose: (() => void) | undefined;

    const closeStarted = new Promise<void>((resolve) => {
      signalCloseStarted = resolve;
    });

    const blockedClose = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });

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
        signalCloseStarted?.();
        await blockedClose;
        closeNativeWorkspaceDatabase(owned);
      },
      `async delayed close with bodyFails=${bodyFails}`,
    ).finally(() => {
      settled = true;
    });

    await closeStarted;
    expect(settled).toBe(false);
    expect(closeAttempts).toBe(1);
    expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    releaseClose?.();

    if (bodyFails) {
      const outcome = await thrownByAsync(() => pending);
      expect(outcome.threw).toBe(true);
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
    let outcome: unknown;

    try {
      await withWorkspaceDatabaseCloseAsync(
        database,
        async () => {
          if (bodyFails) throw undefined;

          return 'native result';
        },
        async (owned) => {
          expect(owned).toBe(database);
          closeAttempts += 1;
          await Promise.resolve();
          throw closeError;
        },
        `async failing close with bodyFails=${bodyFails}`,
      );
    } catch (error) {
      outcome = error;
    }

    expect(closeAttempts).toBe(1);

    if (bodyFails) {
      expect(outcome).toBeInstanceOf(AggregateError);

      if (!(outcome instanceof AggregateError))
        throw new Error('expected aggregate undefined-body and close failure', { cause: outcome });
      expect(outcome.errors).toEqual([undefined, closeError]);
    } else {
      expect(outcome).toBe(closeError);
    }

    expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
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

  let ledgerOutcome: { readonly ok: true; readonly value: undefined } | { readonly ok: false; readonly error: unknown };

  try {
    await owner.closeLedger();
    ledgerOutcome = { ok: true, value: undefined };
  } catch (error) {
    ledgerOutcome = { ok: false, error };
  }

  const outcome = await thrownByAsync(() =>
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

  expect(outcome.threw).toBe(true);
  expect(flattenErrors(outcome.error)).toEqual([bodyError, ledgerError, bridgeError]);
  expect(owner.ledgerAttempts).toBe(1);
  expect(owner.bridgeAttempts).toBe(1);
  expect(closeOrder).toEqual(['ledger', 'bridge']);
});

for (const failurePoint of ['schema', 'sentinel'] as const) {
  test(`initial image ${failurePoint} denial preserves its cause and paired close custody`, async () => {
    const image = await prepareInitialWorkspaceDatabaseImage(bootstrapBinding);
    const relative = PROJECT_WORKSPACE_DATABASE_PATH;
    withExistingDatabaseFixture(
      `workspace-db-upgrade-${failurePoint}-close-`,
      (fixture, addCleanup) => {
        writeFileSync(fixture.file, Buffer.from(image.bytes_base64, 'base64'));
        const before = readFileSync(fixture.file);

        const expected =
          failurePoint === 'schema'
            ? {
                ...image,
                database_schema: image.database_schema.map((entry, index) =>
                  index === 0 ? { ...entry, sql: (entry.sql ?? '') + ' /* changed */' } : entry,
                ),
              }
            : {
                ...image,
                binding: { ...image.binding, operation_id: image.binding.operation_id + '-foreign' },
              };

        const validationMessage =
          failurePoint === 'schema'
            ? 'VIDA upgrade storage: initial schema closure differs'
            : 'VIDA upgrade storage: bootstrap sentinel belongs to another operation';

        const sourceCloseError = new Error(`injected ${failurePoint} inspection close interruption`);
        const closeSpy = spyOn(Database.prototype, 'close');
        const originalClose = closeSpy.getMockImplementation();
        const execSpy = spyOn(Database.prototype, 'exec');
        const originalExec = execSpy.getMockImplementation();

        if (!originalClose || !originalExec) {
          execSpy.mockRestore();
          closeSpy.mockRestore();
          throw new Error('native SQLite close or exec implementation was unavailable');
        }

        const sourceHandles: Database[] = [];
        const gateHandles: Database[] = [];
        let sourceCloseAttempts = 0;
        let closeSpyRestored = false;
        const failOnAttempt = failurePoint === 'schema' ? 2 : 1;

        closeSpy.mockImplementation(function (this: Database, force?: boolean): void {
          if (path.resolve(this.filename) === fixture.file) {
            sourceHandles.push(this);
            sourceCloseAttempts += 1;

            if (sourceCloseAttempts >= failOnAttempt) throw sourceCloseError;
            originalClose.call(this, force);

            return;
          }

          originalClose.call(this, force);
        });

        execSpy.mockImplementation(function <ParamsType extends SQLQueryBindings[]>(
          this: Database,
          sql: string,
          ...bindings: ParamsType[]
        ): Changes {
          if (
            path.resolve(this.filename) === path.join(fixture.root, '.vida/storage-admission.v1.sqlite') &&
            sql.trim().toUpperCase() === 'BEGIN DEFERRED'
          )
            gateHandles.push(this);

          return originalExec.call(this, sql, ...bindings);
        });

        const restoreSpies = (): void => {
          if (closeSpyRestored) return;
          execSpy.mockRestore();
          closeSpy.mockRestore();
          closeSpyRestored = true;
        };

        addCleanup(restoreSpies);
        addCleanup(() => {
          restoreSpies();
          retryPendingWorkspaceDatabaseCloses();
        });

        let failure: unknown;

        try {
          inspectInitialWorkspaceDatabaseImage(fixture.root, relative, expected);
        } catch (error) {
          failure = error;
        }

        expect(failure).toBeInstanceOf(AggregateError);
        const flattened = flattenErrors(failure);
        expect(flattened.some((error) => error instanceof Error && error.message === validationMessage)).toBe(true);
        expect(flattened).toContain(sourceCloseError);
        expect(sourceCloseAttempts).toBe(failOnAttempt);
        expect(sourceHandles).toHaveLength(failOnAttempt);
        const failedSource = sourceHandles.at(-1);

        if (!failedSource) throw new Error('inspection did not expose its source connection');
        const gate = gateHandles.at(-1);

        if (!gate) throw new Error('inspection did not expose its paired admission gate');
        expect(failedSource.query<{ value: number | bigint }, []>('SELECT 1 AS value').get()?.value).toBe(
          failurePoint === 'schema' ? 1n : 1,
        );
        expect(gate.inTransaction).toBe(true);
        expect(readFileSync(fixture.file)).toEqual(before);
        expect(existsSync(path.join(fixture.root, PROJECT_UPGRADE_OPERATION_PATH))).toBe(false);
        expect(existsSync(path.join(fixture.root, PROJECT_ACTIVATION_PATH))).toBe(false);
        expect(() => acquireStorageReadAdmission(fixture.root, image.binding.workspace_id, relative)).toThrow(
          /pending workspace database closes remain unresolved/u,
        );
        expect(sourceCloseAttempts).toBe(failOnAttempt + 1);
        expect(sourceHandles.at(-1)).toBe(failedSource);
        expect(failedSource.query<{ value: number | bigint }, []>('SELECT 1 AS value').get()?.value).toBe(
          failurePoint === 'schema' ? 1n : 1,
        );
        expect(gate.inTransaction).toBe(true);
        expect(readFileSync(fixture.file)).toEqual(before);

        restoreSpies();
        retryPendingWorkspaceDatabaseCloses();
        expect(() => failedSource.query('SELECT 1 AS value').get()).toThrow();
        expect(() => gate.query('SELECT 1 AS value').get()).toThrow();
        const admitted = acquireStorageReadAdmission(fixture.root, image.binding.workspace_id, relative);
        admitted.close();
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

    let openError: unknown;

    try {
      openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false, false, (database) => {
        captured = database;
        addCleanup(() => {
          if (!closed) {
            closeNativeWorkspaceDatabase(database);
            closed = true;
          }
        });
        renameSync(fixture.file, backup);
        writeFileSync(fixture.file, '', { flag: 'wx' });
      });
    } catch (error) {
      openError = error;
    }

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
    const closeSpy = spyOn(Database.prototype, 'close');
    const originalClose = closeSpy.getMockImplementation();

    if (!originalClose) {
      closeSpy.mockRestore();
      throw new Error('native SQLite close implementation was unavailable');
    }

    let sourceCloseAttempts = 0;
    let sourceClosed = false;
    let pairedCloseCompleted = false;

    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      if (this === source) sourceCloseAttempts += 1;
      const result = originalClose.call(this, force);

      if (this === source) sourceClosed = true;

      return result;
    });

    addCleanup(() => {
      if (!pairedCloseCompleted) {
        try {
          closeWorkspaceDatabaseWithAdmission(source);
        } finally {
          if (!sourceClosed) originalClose.call(source, true);
        }
      }
    });
    addCleanup(() => closeSpy.mockRestore());

    expect(() => openExistingWorkspaceDatabaseWithAdmission(fixture.root, relative, admission, false)).toThrow(
      /admission already owns a database/u,
    );
    assertWorkspaceDatabaseAdmission(source, fixture.root, relative, workspaceId);
    expect(source.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    closeWorkspaceDatabaseWithAdmission(source);
    pairedCloseCompleted = true;
    expect(sourceCloseAttempts).toBe(1);
    expect(sourceClosed).toBe(true);
  });
});

test('fresh factory closes its acquired gate when the pre-open identity guard fails', () => {
  withExistingDatabaseFixture('workspace-db-factory-gate-guard-', (fixture, addCleanup) => {
    const relative = 'db/workspace.sqlite';
    const workspaceId = 'b'.repeat(64);
    const gatePath = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');
    const displacedGatePath = gatePath + '.captured';
    let closeCapturedAdmission: (() => void) | undefined;
    const gateReceivers: Database[] = [];
    let gateCloseAttempts = 0;
    let openerCalls = 0;
    let gateReplaced = false;

    if (process.platform === 'win32') {
      // Bun's open SQLite handle prevents a physical rename on Windows.
      const statSpy = spyOn(fs, 'lstatSync');
      const nativeStat = statSpy.getMockImplementation();

      if (!nativeStat) {
        statSpy.mockRestore();
        throw new Error('native filesystem stat implementation was unavailable');
      }

      statSpy.mockImplementation(
        withLstatSyncImplementation(nativeStat, (file, _options, observed) => {
          if (!gateReplaced || file !== gatePath || observed === undefined) return observed;
          const inode = inodeSchema.safeParse(observed.ino);

          return inode.success ? Object.assign(observed, { ino: inode.data + 1n }) : observed;
        }),
      );

      addCleanup(() => statSpy.mockRestore());
    }

    const freezeSpy = spyOn(Object, 'freeze');
    const nativeFreeze = freezeSpy.getMockImplementation();
    const execSpy = spyOn(Database.prototype, 'exec');
    const nativeExec = execSpy.getMockImplementation();
    const closeSpy = spyOn(Database.prototype, 'close');
    const nativeClose = closeSpy.getMockImplementation();

    if (!nativeFreeze || !nativeExec || !nativeClose) {
      closeSpy.mockRestore();
      execSpy.mockRestore();
      freezeSpy.mockRestore();
      throw new Error('native freeze, exec or close implementation was unavailable');
    }

    execSpy.mockImplementation(function (this: Database, sql: string) {
      if (sql.trim().toUpperCase() === 'BEGIN DEFERRED') gateReceivers.push(this);

      return nativeExec.call(this, sql);
    });

    closeSpy.mockImplementation(function (this: Database, force?: boolean): void {
      if (this === gateReceivers[0]) gateCloseAttempts += 1;

      return nativeClose.call(this, force);
    });

    freezeSpy.mockImplementation(<T>(value: T): Readonly<T> => {
      const frozen = nativeFreeze(value);

      if (isCapturableStorageAdmission(frozen)) {
        closeCapturedAdmission = () => {
          frozen.close();
        };

        if (process.platform === 'win32') gateReplaced = true;
        else {
          renameSync(gatePath, displacedGatePath);
          writeFileSync(gatePath, '', { flag: 'wx' });
        }
      }

      return frozen;
    });

    addCleanup(() => freezeSpy.mockRestore());
    addCleanup(() => execSpy.mockRestore());
    addCleanup(() => closeSpy.mockRestore());
    addCleanup(() => closeCapturedAdmission?.());

    let openError: unknown;

    try {
      openDatabaseWithStorageAdmission(fixture.root, workspaceId, relative, () => {
        openerCalls += 1;
        throw new Error('source opener ran before its admission identity check');
      });
    } catch (error) {
      openError = error;
    }

    expect(openError).toBeInstanceOf(Error);
    expect(String(openError)).toMatch(/gate file or parent was replaced/u);
    expect(openerCalls).toBe(0);
    expect(closeCapturedAdmission).toBeDefined();
    expect(gateReceivers).toHaveLength(1);
    expect(gateCloseAttempts).toBe(1);
    const gate = gateReceivers[0];

    if (!gate) throw new Error('gate transaction receiver was not captured');
    expect(() => gate.query('SELECT 1').get()).toThrow();
  });
});

test('capture failure retains the exact native handle until shared retry closes it', () => {
  withExistingDatabaseFixture('workspace-db-close-retry-', (fixture, addCleanup) => {
    const captureError = new Error('injected capture interruption');
    const firstCloseError = new Error('injected first native close-boundary interruption');
    const secondCloseError = new Error('injected second native close-boundary interruption');
    let captured: Database | undefined;
    let closeAttempts = 0;
    let closed = false;
    // This interrupts before native close; it tests cleanup custody, not native I/O close failure.

    const closeSpy = spyOn(Database.prototype, 'close');
    const originalClose = closeSpy.getMockImplementation();

    if (!originalClose) {
      closeSpy.mockRestore();
      throw new Error('native SQLite close implementation was unavailable');
    }

    closeSpy.mockImplementation(function (this: Database, force?: boolean) {
      if (this === captured) {
        closeAttempts += 1;

        if (closeAttempts === 1) throw firstCloseError;

        if (closeAttempts === 2) throw secondCloseError;
      }

      const result = originalClose.call(this, force);

      if (this === captured) closed = true;

      return result;
    });

    addCleanup(() => closeSpy.mockRestore());

    let openError: unknown;

    try {
      openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false, true, (database) => {
        captured = database;
        addCleanup(() => {
          if (!closed) {
            closeNativeWorkspaceDatabase(database);
            closed = true;
          }
        });
        throw captureError;
      });
    } catch (error) {
      openError = error;
    }

    expect(openError).toBe(captureError);
    expect(closeAttempts).toBe(0);

    if (!captured) throw new Error('capture callback did not observe the native database');
    const database = captured;
    expect(database.query<{ value: bigint }, []>('SELECT 1 AS value').get()).toEqual({ value: 1n });

    let callerCloseError: unknown;

    try {
      closeNativeWorkspaceDatabase(database);
    } catch (error) {
      callerCloseError = error;
    }

    expect(callerCloseError).toBe(firstCloseError);
    expect(closeAttempts).toBe(1);
    expect(() => retainFailedWorkspaceDatabaseClose(database, () => {})).toThrow(/another cleanup owner/u);

    let retryError: unknown;

    try {
      retryPendingWorkspaceDatabaseCloses();
    } catch (error) {
      retryError = error;
    }

    expect(retryError).toBeInstanceOf(AggregateError);

    if (!(retryError instanceof AggregateError))
      throw new Error('expected aggregate shared retry failure', { cause: retryError });
    expect(retryError.errors).toEqual([secondCloseError]);
    expect(database.query<{ value: bigint }, []>('SELECT 1 AS value').get()).toEqual({ value: 1n });

    retryPendingWorkspaceDatabaseCloses();
    expect(closed).toBe(true);
    expect(closeAttempts).toBe(3);
    retryPendingWorkspaceDatabaseCloses();
    expect(closeAttempts).toBe(3);
  });
});

test('raw open without capture keeps verified identity and normal native close behavior', () => {
  withExistingDatabaseFixture('workspace-db-no-capture-', (fixture, addCleanup) => {
    const database = openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false);
    let closed = false;
    addCleanup(() => {
      if (!closed) {
        closeNativeWorkspaceDatabase(database);
        closed = true;
      }
    });

    const identity = workspaceDatabaseFileIdentity(database);
    expect(identity.dev).toBeGreaterThanOrEqual(0n);
    expect(identity.ino).toBeGreaterThan(0n);
    expect(database.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    closeNativeWorkspaceDatabase(database);
    closed = true;
  });
});

test('raw open preserves exact large stat identities from the native stat boundary', () => {
  withExistingDatabaseFixture('workspace-db-large-stat-identity-', (fixture, addCleanup) => {
    const expectedDev = 9_007_199_254_740_992n;
    const expectedIno = 9_007_199_254_740_993n;
    const stats = spyOn(fs, 'lstatSync');
    const originalStat = stats.getMockImplementation();

    if (!originalStat) {
      stats.mockRestore();
      throw new Error('native filesystem stat implementation was unavailable');
    }

    stats.mockImplementation(
      withLstatSyncImplementation(originalStat, (file, options, observed) => {
        if (observed !== undefined && file === fixture.file && options?.bigint === true)
          return Object.assign(observed, { dev: expectedDev, ino: expectedIno });

        return observed;
      }),
    );

    let database: Database | undefined;

    try {
      database = openUnadmittedWorkspaceDatabase(fixture.root, 'db/workspace.sqlite', false);
      addCleanup(() => {
        stats.mockRestore();

        if (database) closeNativeWorkspaceDatabase(database);
      });
      const identity = workspaceDatabaseFileIdentity(database);
      expect(identity.dev).toBe(expectedDev);
      expect(identity.ino).toBe(expectedIno);
      expect(identity.dev).not.toBe(identity.ino);
    } finally {
      if (!database) stats.mockRestore();
    }
  });
});
