import { rejectionReason } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import { LibSQLStore } from '@mastra/libsql';
import { z } from 'zod';
import { createInMemoryBunSqliteClient } from '../../src/orchestration/bun-sqlite-client.js';
import { sourcePair } from './project-upgrade-existing-storage-images.ts';
import * as native from './project-upgrade-existing-storage-native.ts';
import { prepare } from './project-upgrade-existing-storage-api.ts';

type SettleOwner = Pick<ReturnType<typeof createInMemoryBunSqliteClient>, 'settle'>;

function settlePrototype(client: SettleOwner) {
  return z
    .custom<SettleOwner>(
      (value) => value instanceof Object && Object.getOwnPropertyDescriptor(value, 'settle')?.value === client.settle,
      'Native SQLite client prototype does not own its expected settle method.',
    )
    .parse(Object.getPrototypeOf(client));
}

async function expectPinnedPhaseFailure(
  phase: 'inventory' | 'Host clone',
  faults: {
    serialize: boolean;
    storeClose: boolean;
    databaseClose: boolean;
    storeCloseBeforeNative?: boolean;
    transaction?: boolean;
  },
): Promise<void> {
  const { host, mastra } = await sourcePair();
  const targetInit = phase === 'inventory' ? 1 : 2;
  const bodyError: unknown = undefined;
  const storeCloseError = new Error(phase + ' LibSQLStore close acknowledgement failed');
  let initCount = 0;
  let observingTargetInit = false;
  let targetReady = false;
  const targetStores = new Set<LibSQLStore>();
  const targetDatabases = new Set<Database>();
  let bodyReached = false;
  let storeCloseReached = false;
  let databaseCloseReached = false;
  let closingStoreInProgress = false;
  const closeProbes: native.CloseProbe[] = [];

  const initializing = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (
    this: LibSQLStore,
    ...args
  ) {
    const current = ++initCount;

    if (current === targetInit) {
      targetStores.add(this);
      observingTargetInit = true;
    }

    try {
      const result = await native.initializeStore(this, ...args);

      if (current === targetInit) targetReady = true;

      return result;
    } finally {
      observingTargetInit = false;
    }
  });

  const observingQueries = spyOn(Database.prototype, 'query').mockImplementation(function (
    this: Database,
    sql: string,
  ) {
    if (observingTargetInit) targetDatabases.add(this);

    return native.queryDatabase(this, sql);
  });

  let settling: { mockRestore(): void } | undefined;

  if (faults.transaction) {
    const probe = new Database(':memory:', { strict: true, safeIntegers: true });
    let settleOwner: Pick<ReturnType<typeof createInMemoryBunSqliteClient>, 'settle'>;

    try {
      const client = createInMemoryBunSqliteClient(probe);
      settleOwner = settlePrototype(client);
      await client.close();
    } finally {
      probe.close(true);
    }

    const settle = settleOwner.settle;
    settling = spyOn(settleOwner, 'settle').mockImplementation(async function (this: typeof settleOwner, ...args) {
      const result = await settle.apply(this, args);
      // The client already guards transactions during settle. Change real
      // state only after that owner succeeds to exercise the caller's fence.

      if (targetReady && !bodyReached) {
        for (const database of targetDatabases) {
          database.exec('BEGIN');
          expect(database.inTransaction).toBe(true);
        }

        bodyReached = true;
      }

      return result;
    });
  }

  const serializing = spyOn(Database.prototype, 'serialize').mockImplementation(function (this: Database, ...args) {
    const bytes = native.serializeDatabase(this, ...args);

    if (targetReady && targetDatabases.has(this)) {
      targetReady = false;
      bodyReached = true;

      if (faults.serialize) throw bodyError;
    }

    return bytes;
  });

  const closingStore = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (
    this: LibSQLStore,
    ...args
  ) {
    closingStoreInProgress = true;

    try {
      if (targetStores.has(this) && faults.storeCloseBeforeNative) {
        storeCloseReached = true;

        for (const database of targetDatabases) {
          closeProbes.push(native.closeProbe(database));
        }

        throw storeCloseError;
      }

      const result = await native.closeStore(this, ...args);

      if (targetStores.has(this)) {
        storeCloseReached = true;

        if (faults.storeClose) throw storeCloseError;
      }

      return result;
    } finally {
      closingStoreInProgress = false;
    }
  });

  const closingDatabase = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args) {
    native.closeDatabase(this, ...args);

    if (targetDatabases.has(this)) {
      databaseCloseReached = true;

      if (faults.databaseClose && !closingStoreInProgress) throw undefined;
    }
  });

  let fixtureFailure: { error: unknown } | undefined;
  const cleanupFailures: unknown[] = [];

  try {
    const failure = await rejectionReason(prepare(host, mastra));
    expect(initCount).toBe(targetInit);
    expect(targetStores.size).toBe(1);
    expect(targetDatabases.size).toBe(1);
    expect(bodyReached).toBe(true);
    expect(storeCloseReached).toBe(true);
    expect(databaseCloseReached).toBe(true);
    const expected: unknown[] = [];

    if (faults.transaction) {
      const cause: unknown = failure instanceof AggregateError ? failure.errors[0] : failure;
      expect(cause).toBeInstanceOf(Error);

      if (!(cause instanceof Error)) throw new Error('Expected an open pinned transaction denial.');
      expect(cause.message).toBe('Existing storage merge: pinned initializer left a transaction open');
      expected.push(cause);
    } else if (faults.serialize) expected.push(bodyError);

    if (faults.storeClose) expected.push(storeCloseError);

    if (faults.databaseClose) expected.push(undefined);

    if (expected.length > 1) {
      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('Expected retained body and cleanup causes.');
      expect(failure.errors).toHaveLength(expected.length);
      expected.forEach((cause, index) => expect(failure.errors[index]).toBe(cause));
      expect(failure.message).toBe(
        phase === 'inventory'
          ? 'pinned inventory preparation and close failed'
          : 'pinned schema initialization and close failed',
      );
    } else expect(failure).toBe(expected[0]);

    if (faults.storeCloseBeforeNative) expect(closeProbes).toHaveLength(1);

    native.expectClosed(closeProbes);

    for (const database of targetDatabases) expect(() => database.query('SELECT 1').get()).toThrow();
  } catch (error) {
    fixtureFailure = { error };
  } finally {
    closingDatabase.mockRestore();
    closingStore.mockRestore();
    serializing.mockRestore();
    observingQueries.mockRestore();
    initializing.mockRestore();
    settling?.mockRestore();

    for (const probe of closeProbes) {
      try {
        probe.finalize();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (faults.storeCloseBeforeNative) {
      for (const store of targetStores) {
        try {
          await native.closeStore(store);
        } catch (error) {
          cleanupFailures.push(error);
        }
      }

      for (const database of targetDatabases) {
        try {
          native.closeDatabase(database, true);
        } catch (error) {
          cleanupFailures.push(error);
        }
      }
    }
  }

  if (cleanupFailures.length)
    throw new AggregateError(
      [...(fixtureFailure ? [fixtureFailure.error] : []), ...cleanupFailures],
      'Pinned phase fixture cleanup failed',
      fixtureFailure ? { cause: fixtureFailure.error } : undefined,
    );

  if (fixtureFailure) throw fixtureFailure.error;
}

export async function transactions(phase: 'inventory' | 'Host clone') {
  await expectPinnedPhaseFailure(phase, {
    serialize: false,
    storeClose: false,
    databaseClose: false,
    transaction: true,
  });
}

export async function closeFailures(phase: 'inventory' | 'Host clone') {
  await expectPinnedPhaseFailure(phase, {
    serialize: false,
    storeClose: true,
    databaseClose: false,
    storeCloseBeforeNative: true,
  });
}

export async function phaseFailures(
  _label: string,
  phase: 'inventory' | 'Host clone',
  serialize: boolean,
  storeClose: boolean,
  databaseClose: boolean,
) {
  await expectPinnedPhaseFailure(phase, { serialize, storeClose, databaseClose });
}

export async function setupFailures(_phase: string, targetSetup: number) {
  const { host, mastra } = await sourcePair();
  const setupError = new Error('memory-client setup failed');
  const setupDatabases = new Set<Database>();
  const observed: native.SetupDatabaseObservation = {};
  let ownedCloses = 0;

  const querying = spyOn(Database.prototype, 'query').mockImplementation(function (this: Database, sql: string) {
    if (sql === 'PRAGMA database_list' && !setupDatabases.has(this)) {
      setupDatabases.add(this);

      if (setupDatabases.size === targetSetup) {
        observed.database = this;
        throw setupError;
      }
    }

    return native.queryDatabase(this, sql);
  });

  const closing = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args) {
    const result = native.closeDatabase(this, ...args);

    if (this === observed.database) ownedCloses++;

    return result;
  });

  try {
    const failure = await rejectionReason(prepare(host, mastra));
    expect(failure).toBe(setupError);
    expect(observed.database).toBeDefined();
    expect(ownedCloses).toBe(1);
    expect(() => observed.database?.query('SELECT 1').get()).toThrow();
  } finally {
    closing.mockRestore();
    querying.mockRestore();

    if (observed.database && ownedCloses === 0) observed.database.close(true);
  }
}
