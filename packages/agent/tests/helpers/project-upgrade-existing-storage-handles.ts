import { rejectionReason } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { expect, spyOn } from 'bun:test';
import * as images from './project-upgrade-existing-storage-images.ts';
import * as native from './project-upgrade-existing-storage-native.ts';
import { prepareUnifiedExistingStorageImage, prepared } from './project-upgrade-existing-storage-api.ts';

export async function strictBindings() {
  const { host, mastra } = await images.sourcePair();
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);
  const opened: Database[] = [];

  const probes: { missingBindingError: string | undefined; missingBindingIsNull: boolean; exactInteger: unknown }[] =
    [];

  const closeProbes: native.CloseProbe[] = [];
  const closingHandles = new Set<Database>();

  const opening = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    const database = native.deserializeDatabase(bytes, options);
    opened.push(database);
    let missingBindingError: string | undefined;
    let missingBindingIsNull = false;

    try {
      const row = database
        .query<{ message: string | null }, [{ messag: string }]>('SELECT $message AS message')
        .get({ messag: 'x' });

      missingBindingIsNull = row?.message === null;
    } catch (error) {
      missingBindingError = error instanceof Error ? error.message : String(error);
    }

    const exactInteger = database
      .query<{ value: number | bigint }, []>('SELECT 9007199254740993 AS value')
      .get()?.value;

    probes.push({ missingBindingError, missingBindingIsNull, exactInteger });

    return database;
  });

  const closing = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args) {
    if (opened.includes(this) && !closingHandles.has(this)) {
      closingHandles.add(this);
      closeProbes.push(native.closeProbe(this));
    }

    return native.closeDatabase(this, ...args);
  });

  try {
    const image = await prepared(host, mastra);

    expect(image.schema).toBe('VidaUnifiedWorkspaceImage/v1');
    expect(closeProbes).toHaveLength(5);

    native.expectClosed(closeProbes);

    for (const database of opened) expect(() => database.query('SELECT 1').get()).toThrow();
  } finally {
    closing.mockRestore();
    opening.mockRestore();

    for (const probe of closeProbes) {
      try {
        probe.finalize();
      } catch {}
    }

    for (const database of opened) {
      try {
        native.closeDatabase(database, true);
      } catch {}
    }
  }

  expect(probes).toHaveLength(5);
  expect(probes.every((probe) => probe.missingBindingError === 'Missing parameter "message"')).toBe(true);
  expect(probes.every((probe) => !probe.missingBindingIsNull)).toBe(true);
  expect(probes.every((probe) => probe.exactInteger === 9007199254740993n)).toBe(true);
  images.expectUnchanged(host, mastra, hostBefore, mastraBefore);
}

export async function ownedSequence() {
  const host = images.makeHost();
  const generatedMastra = await images.makeMastra();
  const originalBytes = Uint8Array.from(generatedMastra.bytes);

  const mastra = images.buildImage((mastraDatabase) => {
    mastraDatabase.exec('CREATE TABLE vida_storage_sequence_seed(id INTEGER PRIMARY KEY AUTOINCREMENT)');
    mastraDatabase.query('INSERT INTO vida_storage_sequence_seed DEFAULT VALUES').run();
    mastraDatabase.query('DELETE FROM sqlite_sequence WHERE name=?').run('mastra_threads');
    mastraDatabase
      .query('UPDATE sqlite_sequence SET name=?,seq=? WHERE name=?')
      .run('mastra_threads', 73, 'vida_storage_sequence_seed');
    mastraDatabase.exec('DROP TABLE vida_storage_sequence_seed');
  }, generatedMastra);

  expect(Buffer.from(generatedMastra.bytes)).toEqual(Buffer.from(originalBytes));
  const serializedMastra = Uint8Array.from(mastra.bytes);

  const image = await prepared(host, mastra);

  expect(image).toMatchObject({ schema: 'VidaUnifiedWorkspaceImage/v1', binding: images.binding(host, mastra) });
  expect(Buffer.from(mastra.bytes)).toEqual(Buffer.from(serializedMastra));
  images.inspectUnified(image, (merged) => {
    expect(
      merged.query<{ seq: number | bigint }, []>("SELECT seq FROM sqlite_sequence WHERE name='mastra_threads'").get()
        ?.seq,
    ).toBe(73n);
    expect(
      merged.query<{ id: string }, [string]>('SELECT id FROM mastra_threads WHERE id=?').get('merge-thread-1')?.id,
    ).toBe('merge-thread-1');
  });
}

export async function secondOpen(cleanupFails: boolean) {
  const image = images.makeHost();
  const primary = new Error('second image open failed');
  const cleanup = new Error('first image close acknowledgement failed');
  let opened: Database | undefined;
  let closed = false;
  let opens = 0;

  const opening = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    if (++opens === 2) throw primary;
    opened = native.deserializeDatabase(bytes, options);

    return opened;
  });

  const closing = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, ...args) {
    native.closeDatabase(this, ...args);

    if (this === opened) {
      closed = true;

      if (cleanupFails) throw cleanup;
    }
  });

  try {
    const failure = await rejectionReason(
      prepareUnifiedExistingStorageImage(image, image, images.binding(image, image)),
    );

    expect(opens).toBe(2);
    expect(closed).toBe(true);

    if (cleanupFails) {
      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('Expected both retained causes.');
      expect(failure.errors).toEqual([primary, cleanup]);
    } else expect(failure).toBe(primary);
  } finally {
    opening.mockRestore();
    closing.mockRestore();

    if (opened && !closed) opened.close(true);
  }
}

export async function undefinedCause() {
  const image = images.makeHost();
  const opened: Database[] = [];

  const opening = spyOn(Database, 'deserialize').mockImplementation((bytes, options) => {
    const database = native.deserializeDatabase(bytes, options);
    opened.push(database);

    return database;
  });

  let inspected = false;

  const querying = spyOn(Database.prototype, 'query').mockImplementation(() => {
    inspected = true;
    throw undefined;
  });

  try {
    const failure = await rejectionReason(
      prepareUnifiedExistingStorageImage(image, image, images.binding(image, image)),
    );

    expect(inspected).toBe(true);
    expect(opened).toHaveLength(2);
    expect(failure).toBeUndefined();
    querying.mockRestore();

    for (const database of opened) expect(() => database.query('SELECT 1').get()).toThrow();
  } finally {
    querying.mockRestore();
    opening.mockRestore();

    for (const database of opened) database.close(true);
  }
}
