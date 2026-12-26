import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { HostStateStore } from '../../src/host-state.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  commitHostState,
  databasePath,
  fixture,
  handles,
  identity,
  requiredValue,
  root,
  workspace,
  type ScalarCountRow,
  type SqliteMasterRow,
} from './host-state-test-shared.ts';
import { hostFixture, database, store } from './host-state-current-v1-context.ts';

export const databaseCases = {
  'requires file-backed recoverable database and rejects nested transaction ownership'() {
    hostFixture.setPreserveHostFixtureRoot('case failed or timed out');
    const deadline = performance.now() + 5_000;
    const memory = new Database(':memory:');
    handles.push(memory);
    let rejected: unknown;

    try {
      new HostStateStore(memory, workspace);
    } catch (error) {
      rejected = error;
    }

    if (!(rejected instanceof Error)) throw new Error('memory-backed host database was not rejected with an Error');
    expect(Object.getOwnPropertyDescriptor(rejected, 'code')?.value).toBe('GAP-HOST-STATE-001');
    expect(rejected.message).toMatch(/file-backed/);
    const beforeWorkspace = store.readWorkspaceSnapshot();
    expect(beforeWorkspace.work).toEqual([]);
    expect(beforeWorkspace.ledger).toBeNull();

    for (const integerMode of ['number', 'bigint'] as const) {
      const bytesBefore = readFileSync(databasePath);

      const readonlyHandle = new Database(databasePath, {
        readonly: true,
        strict: true,
        safeIntegers: integerMode === 'bigint',
      });

      handles.push(readonlyHandle);
      let primaryFailure: { error: unknown } | undefined;

      try {
        const inspected = new HostStateStore(
          readonlyHandle,
          workspace,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          true,
        );

        const schema = database.query<SqliteMasterRow, []>('SELECT name,sql FROM sqlite_master ORDER BY name');
        const schemaBefore = schema.all();
        const before = store.readHostStateSnapshot(identity);
        expect(
          requiredValue(
            readonlyHandle.query<ScalarCountRow, []>('SELECT COUNT(*) AS count FROM agent_host_state').get(),
            'native integer mode count',
          ).count,
        ).toBe(integerMode === 'bigint' ? 0n : 0);
        expect(inspected.readWorkspaceSnapshot()).toEqual(beforeWorkspace);
        expect(inspected.readHostStateSnapshot(identity)).toEqual(before);
        expect(inspected.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([]);
        expect(() => inspected.recordAdmissionAttempt('readonly-denied', 1, { fixture: true })).toThrow(/readonly/i);
        expect(store.readHostStateSnapshot(identity)).toEqual(before);
        expect(schema.all()).toEqual(schemaBefore);
      } catch (error) {
        primaryFailure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              readonlyHandle.close();
              expect(readFileSync(databasePath)).toEqual(bytesBefore);
            },
          ],
          primaryFailure,
        );
      }
    }

    const empty = new Database(path.join(root, 'read-only-empty.sqlite'), { create: true, strict: true });
    handles.push(empty);
    expect(
      () =>
        new HostStateStore(
          empty,
          workspace,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          true,
        ),
    ).toThrow('read-only Host inspection requires the existing current schema');
    expect(empty.query<SqliteMasterRow, []>('SELECT name,sql FROM sqlite_master ORDER BY name').all()).toEqual([]);
    database.exec('PRAGMA journal_mode=MEMORY');
    expect(() => new HostStateStore(database, workspace)).toThrow(/journal/);
    expect(() => commitHostState(fixture())).toThrow(/journal/);
    database.exec('PRAGMA journal_mode=WAL');
    database.exec('PRAGMA synchronous=OFF');
    expect(() => commitHostState(fixture())).toThrow(/synchronization/);
    database.exec('PRAGMA synchronous=FULL');
    database.transaction(() => {
      expect(() => store.readHostStateSnapshot(identity)).toThrow(/nested/);
      expect(() => commitHostState(fixture())).toThrow(/nested/);
    })();

    if (performance.now() >= deadline) throw new Error('Host readonly database fixture exceeded its case deadline');
    hostFixture.setPreserveHostFixtureRoot(false);
  },
};
