import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.ts';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import {
  checkedMaintenanceFence,
  HostStateStore,
  openHostStateDatabase,
  runConsumerMigrationState,
} from '../../src/host-state.ts';
import { sessionBridgeDatabasePath } from '../../src/orchestration/mastra-session-bridge.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { rejectionReason } from './expect-rejection.ts';
import {
  approvalBinding,
  firstOf,
  parseJsonRecord,
  requiredValue,
  withFixtureCleanup,
} from './host-state-test-shared.ts';
import { withInitialSourceCleanup } from './initial-source-work-fixture.ts';
import { makeFreshRepository } from './project-upgrade-fixture.ts';

export function consumeApprovalCounting(store: HostStateStore, onConsume: () => void) {
  return store.consumeApproval('approvals', approvalBinding(), async () => {
    onConsume();
  });
}

export function consumerMigrationRow(database: Database, workspace: string, operationId: string) {
  const query = database.query<{ payload: string; digest: string }, [string, string]>(
    'SELECT payload,digest FROM agent_host_consumer_migration WHERE workspace_id=? AND operation_id=?',
  );

  return query.get(workspace, operationId);
}

export type ConsumerMigrationWrapperMode =
  | 'baseline-restore'
  | 'callback-retry'
  | 'inflight-denial'
  | 'absent-workflow'
  | 'close-error'
  | 'close-undefined'
  | 'close-return'
  | 'release-missing'
  | 'release-digest'
  | 'release-binding'
  | 'release-status';

type ConsumerMigrationWrapperState = {
  completed: boolean;
  deadline: number;
  expectedInflight: boolean;
  rootOwned: string | undefined;
};

type ConsumerMigrationWrapperFixture = {
  calls: { value: number };
  config: ReturnType<typeof loadRuntimeConfig>;
  input: { actor: string; operationId: string; repositoryRoot: string };
  root: string;
  workflowBefore: Buffer<ArrayBuffer> | null;
  workflowPath: string;
};

function createWrapperState(): ConsumerMigrationWrapperState {
  return {
    completed: false,
    deadline: performance.now() + 5_000,
    expectedInflight: false,
    rootOwned: undefined,
  };
}

function isDatabaseClose(value: unknown): value is Database['close'] {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- descriptor guard checks the native method shape after own-property lookup.
  return typeof value === 'function';
}

function isHostStateRelease(value: unknown): value is HostStateStore['releaseMaintenanceFence'] {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- descriptor guard checks the native method shape after own-property lookup.
  return typeof value === 'function';
}

async function openWrapperFixture(
  mode: ConsumerMigrationWrapperMode,
  state: ConsumerMigrationWrapperState,
): Promise<ConsumerMigrationWrapperFixture> {
  const root = await makeFreshRepository('vida-migration-wrapper-', {
    includeLocalInstructions: false,
    onRoot: (created) => {
      state.rootOwned = created;
      console.info('Consumer migration wrapper fixture root: ' + created);
    },
  });

  const config = loadRuntimeConfig(root);
  const workflowPath = sessionBridgeDatabasePath(root, config);

  if (mode !== 'absent-workflow') {
    mkdirSync(path.dirname(workflowPath), { recursive: true });
    // Controlled terminal JSON rows exercise the wrapper's classifier, not a real engine run.
    const workflow = new Database(workflowPath, { strict: true });

    try {
      workflow.exec('CREATE TABLE mastra_workflow_snapshot (snapshot TEXT NOT NULL)');
      const insert = workflow.query('INSERT INTO mastra_workflow_snapshot VALUES (?)');

      for (const status of mode === 'inflight-denial' ? ['running'] : ['success', 'failed', 'suspended', 'canceled'])
        insert.run(JSON.stringify({ status, fixture_only: 'terminal-workflow-classification' }));
    } finally {
      workflow.close(true);
    }
  }

  const workflowBefore = mode === 'absent-workflow' ? null : readFileSync(workflowPath);

  const input = {
    repositoryRoot: root,
    operationId: 'fixture-native-migration',
    actor: 'fixture:host-migration',
  };

  const calls = { value: 0 };

  return { calls, config, input, root, workflowBefore, workflowPath };
}

async function runWrapperAttribution(fixture: ConsumerMigrationWrapperFixture) {
  const { calls, config, input, root } = fixture;

  for (const denied of [{ operationId: 'invalid operation' }, { actor: '  ' }, { actor: 'fixture\nactor' }]) {
    const rejected = await rejectionReason(
      runConsumerMigrationState({ ...input, ...denied, mode: 'baseline' }, () => {
        calls.value++;
        throw new Error('Invalid attribution reached the filesystem callback');
      }),
    );

    expect(() => {
      throw rejected;
    }).toThrow('consumer migration attribution invalid');
    expect(calls.value).toBe(0);
    expect(existsSync(path.join(root, config.control.work_root, 'session-handoff.v1.sqlite'))).toBe(false);
  }
}

async function runWrapperArc(
  mode: ConsumerMigrationWrapperMode,
  fixture: ConsumerMigrationWrapperFixture,
  state: ConsumerMigrationWrapperState,
) {
  const { calls, config, input, root, workflowBefore, workflowPath } = fixture;

  const run = async (phase: 'baseline' | 'restore', hasBackup: boolean) => {
    if (performance.now() >= state.deadline) throw new Error('Migration wrapper fixture exhausted its case deadline');

    const result = await runConsumerMigrationState({ ...input, mode: phase }, (files) => {
      calls.value++;
      expect(files.database_path).toBe(path.join(root, config.control.work_root, 'session-handoff.v1.sqlite'));
      expect(files.workflow_database_path).toBe(workflowPath);

      if (hasBackup) {
        expect(files.backup).toBeInstanceOf(Uint8Array);
        expect(Buffer.from(files.backup!).subarray(0, 16).toString()).toBe('SQLite format 3\0');
      } else expect(files.backup).toBeNull();

      return calls.value;
    });

    expect(result).toEqual({
      schema: 'ConsumerMigrationState/v1',
      operation_id: input.operationId,
      status: phase === 'baseline' ? 'baseline' : 'restored',
      result: calls.value,
    });

    if (mode === 'absent-workflow') {
      for (const suffix of ['', '-wal', '-shm']) expect(existsSync(workflowPath + suffix)).toBe(false);
    } else expect(readFileSync(workflowPath)).toEqual(requiredValue(workflowBefore, 'workflow byte preimage'));
  };

  await run('baseline', mode !== 'close-return' && !mode.startsWith('release-'));
  await run('baseline', false);
  await run('restore', false);

  if (mode === 'baseline-restore') await run('restore', false);

  if (performance.now() >= state.deadline)
    throw new Error('Migration wrapper fixture completion exhausted its deadline');
  state.completed = true;
}

async function finishWrapperCleanup(state: ConsumerMigrationWrapperState) {
  if (state.rootOwned) {
    if (state.completed && !state.expectedInflight && performance.now() < state.deadline)
      await rm(state.rootOwned, { recursive: true, force: true });
    else {
      console.error(
        'Retained consumer migration wrapper fixture (' +
          (state.completed && state.expectedInflight ? 'expected inflight denial; no replay' : 'failure or deadline') +
          '): ' +
          state.rootOwned,
      );

      if (performance.now() >= state.deadline)
        throw new Error('Migration wrapper fixture cleanup exhausted its deadline');
    }
  }
}

export async function runBaselineWrapperArc(mode: 'baseline-restore' | 'callback-retry') {
  const state = createWrapperState();
  await withInitialSourceCleanup(
    async () => {
      const fixture = await openWrapperFixture(mode, state);
      await runWrapperAttribution(fixture);
      const { calls, input, workflowBefore, workflowPath } = fixture;

      if (mode === 'callback-retry') {
        const failure = new Error('fixture native migration callback failure');

        const rejected = await rejectionReason(
          runConsumerMigrationState({ ...input, mode: 'baseline' }, () => {
            calls.value++;
            throw failure;
          }),
        );

        expect(rejected).toBe(failure);
        expect(calls.value).toBe(1);
        expect(readFileSync(workflowPath)).toEqual(requiredValue(workflowBefore, 'workflow byte preimage'));
      }

      await runWrapperArc(mode, fixture, state);
    },
    async () => finishWrapperCleanup(state),
    'Consumer migration wrapper fixture',
  );
}

export async function runDenialWrapperArc(mode: 'inflight-denial' | 'absent-workflow') {
  const state = createWrapperState();
  await withInitialSourceCleanup(
    async () => {
      const fixture = await openWrapperFixture(mode, state);
      await runWrapperAttribution(fixture);
      const { calls, input, workflowBefore, workflowPath } = fixture;

      if (mode === 'absent-workflow') {
        const failure = new Error('fixture absent-workflow callback failure');

        const rejected = await rejectionReason(
          runConsumerMigrationState({ ...input, mode: 'baseline' }, () => {
            calls.value++;
            throw failure;
          }),
        );

        expect(rejected).toBe(failure);
        expect(calls.value).toBe(1);

        for (const suffix of ['', '-wal', '-shm']) expect(existsSync(workflowPath + suffix)).toBe(false);
      }

      if (mode === 'inflight-denial') {
        state.expectedInflight = true;

        const rejected = await rejectionReason(
          runConsumerMigrationState({ ...input, mode: 'baseline' }, () => {
            calls.value++;
            throw new Error('Inflight workflow reached the filesystem callback');
          }),
        );

        expect(() => {
          throw rejected;
        }).toThrow('consumer workflow run remains unknown or inflight');
        expect(calls.value).toBe(0);
        expect(readFileSync(workflowPath)).toEqual(requiredValue(workflowBefore, 'workflow byte preimage'));

        if (performance.now() >= state.deadline) throw new Error('Migration inflight denial exhausted its deadline');
        state.completed = true;

        return;
      }

      await runWrapperArc(mode, fixture, state);
    },
    async () => finishWrapperCleanup(state),
    'Consumer migration wrapper fixture',
  );
}

export async function runCloseFailureTriplet(mode: 'close-error' | 'close-undefined' | 'close-return') {
  const state = createWrapperState();
  await withInitialSourceCleanup(
    async () => {
      const fixture = await openWrapperFixture(mode, state);
      await runWrapperAttribution(fixture);
      const { calls, config, input, root, workflowPath } = fixture;

      if (mode === 'close-error' || mode === 'close-undefined' || mode === 'close-return') {
        const primary = mode === 'close-error' ? new Error('fixture migration body failure') : undefined;
        const closeFailure = new Error('fixture migration native close failure');
        const capturedClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

        if (!isDatabaseClose(capturedClose)) throw new Error('Native SQLite close method is missing.');
        const nativeClose = capturedClose;
        const target = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');

        const tripletBefore = ['', '-wal', '-shm'].map((suffix) =>
          existsSync(workflowPath + suffix) ? readFileSync(workflowPath + suffix) : null,
        );

        let closeCalls = 0;
        const retainedHandles = new Set<Database>();
        let restore = () => {};
        let rejected: unknown;
        await withFixtureCleanup(async () => {
          rejected = await rejectionReason(
            runConsumerMigrationState({ ...input, mode: 'baseline' }, () => {
              calls.value++;

              const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
                this: Database,
                ...args: Parameters<Database['close']>
              ) {
                if (this.filename === target) {
                  retainedHandles.add(this);
                  closeCalls++;
                  throw closeFailure;
                }

                nativeClose.call(this, ...args);
              });

              restore = () => closeSpy.mockRestore();

              if (mode !== 'close-return') throw primary;

              return 'observed metadata callback';
            }),
          );
          expect(retainedHandles.size).toBe(1);
          const retained = firstOf([...retainedHandles], 'migration database retained for close retry');
          expect(retained.inTransaction).toBe(false);
          expect(
            retained
              .query('SELECT operation_id FROM agent_host_consumer_migration WHERE operation_id=?')
              .all(input.operationId),
          ).toEqual(mode === 'close-return' ? [{ operation_id: input.operationId }] : []);
        }, [
          () => {
            restore();
          },
          () => {
            retryPendingWorkspaceDatabaseCloses();
          },
        ]);

        expect(closeCalls).toBe(1);
        expect(calls.value).toBe(1);
        expect(rejected).toBeInstanceOf(AggregateError);

        if (!(rejected instanceof AggregateError)) throw new Error('Migration did not retain its close failure');

        if (mode === 'close-return') {
          expect(rejected.errors).toHaveLength(1);
          expect(rejected.errors[0]).toBe(closeFailure);
        } else {
          expect(rejected.errors).toHaveLength(2);
          expect(rejected.errors[0]).toBe(primary);
          const cleanup: unknown = rejected.errors[1];
          expect(cleanup).toBeInstanceOf(AggregateError);

          if (!(cleanup instanceof AggregateError)) throw new Error('Migration close failure is missing');
          expect(cleanup.errors).toHaveLength(1);
          expect(cleanup.errors[0]).toBe(closeFailure);
        }

        expect(
          ['', '-wal', '-shm'].map((suffix) =>
            existsSync(workflowPath + suffix) ? readFileSync(workflowPath + suffix) : null,
          ),
        ).toEqual(tripletBefore);
      }

      await runWrapperArc(mode, fixture, state);
    },
    async () => finishWrapperCleanup(state),
    'Consumer migration wrapper fixture',
  );
}

async function runReleaseTamper(mode: 'release-missing' | 'release-digest' | 'release-binding' | 'release-status') {
  const state = createWrapperState();
  await withInitialSourceCleanup(
    async () => {
      const fixture = await openWrapperFixture(mode, state);
      await runWrapperAttribution(fixture);
      const { calls, config, input, root, workflowPath } = fixture;

      if (
        mode === 'release-missing' ||
        mode === 'release-digest' ||
        mode === 'release-binding' ||
        mode === 'release-status'
      ) {
        const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
        const target = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');

        const tripletBefore = ['', '-wal', '-shm'].map((suffix) =>
          existsSync(workflowPath + suffix) ? readFileSync(workflowPath + suffix) : null,
        );

        const capturedRelease: unknown = Object.getOwnPropertyDescriptor(
          HostStateStore.prototype,
          'releaseMaintenanceFence',
        )?.value;

        if (!isHostStateRelease(capturedRelease)) throw new Error('Native maintenance release method is missing');
        const nativeRelease = capturedRelease;
        let releaseCalls = 0;
        let releaseFailure: unknown;

        const releaseSpy = spyOn(HostStateStore.prototype, 'releaseMaintenanceFence').mockImplementation(
          async function (this: HostStateStore, receipt) {
            if (this.workspaceId !== workspaceId || receipt.fence.binding.operation_id !== input.operationId)
              return checkedMaintenanceFence(await nativeRelease.call(this, receipt));
            releaseCalls++;
            expect(releaseCalls).toBe(1);
            const held = this.readMaintenanceFence();
            expect(held?.status).toBe('held');
            // This peer is an isolated fault injector, not public SQL admission or accepted authority.
            const peer = new Database(target, { strict: true });
            let restoreRow = () => {};

            return await withFixtureCleanup(async () => {
              const rows = peer.query<
                { row_id: number; workspace_id: string; operation_id: string; payload: string; digest: string },
                [string, string]
              >(
                'SELECT rowid AS row_id,workspace_id,operation_id,payload,digest FROM agent_host_consumer_migration WHERE workspace_id=? AND operation_id=?',
              );

              const original = requiredValue(rows.get(workspaceId, input.operationId), 'committed migration row');
              const state = parseJsonRecord(original.payload);

              const changedPayload =
                mode === 'release-digest'
                  ? original.payload + ' '
                  : mode === 'release-binding'
                    ? canonicalJson({
                        ...state,
                        binding: {
                          ...parseJsonRecord(canonicalJson(state.binding)),
                          request_digest: '0'.repeat(64),
                        },
                      })
                    : mode === 'release-status'
                      ? canonicalJson({ ...state, status: 'fixture-unaccepted' })
                      : original.payload;

              const changedDigest =
                mode === 'release-binding' || mode === 'release-status'
                  ? createHash('sha256').update(changedPayload).digest('hex')
                  : original.digest;

              const changedKey = mode === 'release-missing' ? input.operationId + '-hidden' : input.operationId;

              const replace = peer.query(
                'UPDATE agent_host_consumer_migration SET operation_id=?,payload=?,digest=? WHERE rowid=? AND workspace_id=? AND operation_id=? AND payload=? AND digest=?',
              );

              const changed = replace.run(
                changedKey,
                changedPayload,
                changedDigest,
                original.row_id,
                workspaceId,
                input.operationId,
                original.payload,
                original.digest,
              );

              if (changed.changes === 1)
                restoreRow = () => {
                  expect(
                    replace.run(
                      original.operation_id,
                      original.payload,
                      original.digest,
                      original.row_id,
                      workspaceId,
                      changedKey,
                      changedPayload,
                      changedDigest,
                    ).changes,
                  ).toBe(1);
                  expect(rows.get(workspaceId, input.operationId)).toEqual(original);
                };

              expect(changed.changes).toBe(1);
              expect(rows.get(workspaceId, input.operationId)).toEqual(
                mode === 'release-missing' ? null : { ...original, payload: changedPayload, digest: changedDigest },
              );
              releaseFailure = await rejectionReason(nativeRelease.call(this, receipt));
              expect(() => {
                throw releaseFailure;
              }).toThrow('trusted maintenance closure verification failed');
              expect(this.readMaintenanceFence()).toEqual(held);
              throw releaseFailure;
            }, [
              () => {
                restoreRow();
              },
              () => {
                peer.close(true);
              },
            ]);
          },
        );

        await withFixtureCleanup(async () => {
          const rejected = await rejectionReason(
            runConsumerMigrationState({ ...input, mode: 'baseline' }, () => {
              calls.value++;

              return 'observed metadata callback';
            }),
          );

          expect(releaseCalls).toBe(1);
          expect(calls.value).toBe(1);
          expect(rejected).toBe(releaseFailure);
        }, [
          () => {
            releaseSpy.mockRestore();
          },
        ]);

        const reopened = openHostStateDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId);
        await withFixtureCleanup(async () => {
          expect(new HostStateStore(reopened, workspaceId).readMaintenanceFence()).toMatchObject({
            status: 'held',
            binding: { operation_id: input.operationId },
          });
        }, [
          () => {
            closeWorkspaceDatabaseWithAdmission(reopened);
          },
        ]);

        expect(
          ['', '-wal', '-shm'].map((suffix) =>
            existsSync(workflowPath + suffix) ? readFileSync(workflowPath + suffix) : null,
          ),
        ).toEqual(tripletBefore);
      }

      await runWrapperArc(mode, fixture, state);
    },
    async () => finishWrapperCleanup(state),
    'Consumer migration wrapper fixture',
  );
}

export async function runReleaseRowIdentityTamper(mode: 'release-missing' | 'release-digest') {
  await runReleaseTamper(mode);
}

export async function runReleaseBindingStatusTamper(mode: 'release-binding' | 'release-status') {
  await runReleaseTamper(mode);
}
