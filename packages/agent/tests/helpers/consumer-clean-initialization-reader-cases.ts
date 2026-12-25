import path from 'node:path';
import { expect } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { openHostStateDatabase } from '../../src/host-state.ts';
import {
  pendingPath,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  assertCleanInitCaseWithinBudget,
  retainCleanInitFixture,
  loadOperationOwner,
  makeFixture,
  withPendingIntentHostDatabase,
  readFence,
} from './consumer-clean-initialization-support.ts';

export async function realHostReaderBlocksCallbackAdmission() {
  const startedAt = performance.now();

  const assertReaderBudget = (label: string) =>
    assertCleanInitCaseWithinBudget(startedAt, label, CLEAN_INIT_CASE_TIMEOUT_MS);

  let fixtureRoot: string | undefined;
  let bodyFailed = false;
  let bodyError: unknown;
  let callbackEntered = false;

  try {
    const owner = await loadOperationOwner();
    assertReaderBudget('Unit04 owner load');
    expect(owner).not.toBeNull();

    if (!owner) throw new Error('Expected the clean-init operation owner');

    const fixture = await makeFixture('clean-init-real-host-reader-', (root) => {
      fixtureRoot = root;
      retainCleanInitFixture(root);
      assertReaderBudget('Unit04 root creation');
    });

    console.error(`Unit04 Host-reader fixture: ${fixture.root}`);
    assertReaderBudget('Unit04 fixture setup');
    const sourceBefore = readFileSync(path.join(fixture.root, 'AGENT.sidecar.md'));
    const docsBefore = readFileSync(path.join(fixture.root, 'AGENTS.md'));
    const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
    assertReaderBudget('Unit04 intent publication');
    const pendingBefore = readFileSync(path.join(fixture.root, pendingPath));
    await owner.withAcquiredConsumerCleanInitialization(
      { repositoryRoot: fixture.root, operationId },
      async () => 'held before Host reader',
    );
    assertReaderBudget('Unit04 genuine fence acquisition');

    const fenceBefore = await readFence(
      fixture.root,
      fixture.hostRelative,
      fixture.workspaceId,
      operationId,
      pendingBefore,
    );

    expect(fenceBefore).toMatchObject({ status: 'held', generation: 1, revision: 1 });
    assertReaderBudget('Unit04 initial fence read');
    let readerDatabase: ReturnType<typeof openHostStateDatabase> | undefined;

    try {
      await withPendingIntentHostDatabase(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        operationId,
        pendingBefore,
        async (database) => {
          readerDatabase = database;
          expect(database.query('PRAGMA database_list').get()).toMatchObject({
            name: 'main',
            file: path.resolve(fixture.root, fixture.hostRelative),
          });
          assertReaderBudget('Unit04 Host connection observation');
          let readerFailed = false;
          let readerError: unknown;

          try {
            database.exec('BEGIN DEFERRED');
            expect(database.inTransaction).toBe(true);
            expect(
              database.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM sqlite_schema').get()?.count,
            ).toBeGreaterThanOrEqual(0);
            assertReaderBudget('Unit04 active Host read transaction');
            await Promise.resolve(
              expect(
                owner.withAcquiredConsumerCleanInitialization(
                  { repositoryRoot: fixture.root, operationId },
                  async () => {
                    callbackEntered = true;

                    return 'must not enter';
                  },
                ),
              ).rejects.toThrow(),
            );
            assertReaderBudget('Unit04 callback refusal');
            expect(callbackEntered).toBe(false);
            expect(database.inTransaction).toBe(true);
          } catch (error) {
            readerFailed = true;
            readerError = error;
          }

          try {
            if (database.inTransaction) database.exec('ROLLBACK');
            expect(database.inTransaction).toBe(false);
          } catch (rollbackError) {
            if (readerFailed)
              throw new AggregateError(
                [readerError, rollbackError],
                'Host reader assertion and owned rollback both failed',
                { cause: rollbackError },
              );
            throw rollbackError;
          }

          if (readerFailed) throw readerError;
        },
      );
      assertReaderBudget('Unit04 pending-aware Host database close');
      expect(readerDatabase).toBeDefined();
      const observedDatabase = readerDatabase;

      if (!observedDatabase) throw new Error('Expected the pending-aware Host database connection to be observed');
      expect(() => observedDatabase.query('SELECT 1').get()).toThrow();
      assertReaderBudget('Unit04 closed Host connection observation');
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toEqual(fenceBefore);
      assertReaderBudget('Unit04 pending and fence preservation');
      expect(readFileSync(path.join(fixture.root, 'AGENT.sidecar.md'))).toEqual(sourceBefore);
      expect(readFileSync(path.join(fixture.root, 'AGENTS.md'))).toEqual(docsBefore);
      expect(existsSync(path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json'))).toBe(false);
      expect(
        existsSync(
          path.join(fixture.root, owner.inspectConsumerCleanInitialization(fixture.root).operation!.archive_root),
        ),
      ).toBe(false);
    } catch (error) {
      bodyFailed = true;
      bodyError = error;
    }
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
  } finally {
    if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
  }

  try {
    assertReaderBudget('Unit04 case including rollback and close');
  } catch (timeoutError) {
    if (bodyFailed)
      throw new AggregateError([bodyError, timeoutError], 'Unit04 body and budget both failed', {
        cause: timeoutError,
      });
    throw timeoutError;
  }

  if (bodyFailed) throw bodyError;
}
