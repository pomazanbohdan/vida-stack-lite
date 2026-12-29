import { expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { HostStateStore } from '../src/host-state.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../src/config/workspace-database-raw.ts';
import { mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import {
  CLEAN_INIT_FAULT_CASE_TIMEOUT_MS,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  makeFixture,
  finishFixture,
  loadOperationOwner,
  pendingPath,
  readFence,
  parseCleanInitializationOperationJson,
} from './helpers/consumer-clean-initialization-support.ts';
import { recoverLostAcknowledgements } from './helpers/consumer-clean-initialization-recovery-cases.ts';

test(
  'clean-init recovers real archive, initializer and retirement lost acknowledgements',
  () => recoverLostAcknowledgements(assertRetiredDirectoryCustody),
  CLEAN_INIT_FAULT_CASE_TIMEOUT_MS,
);

test(
  'clean-init retries the retained Host close before resuming a released operation',
  async () => {
    const owner = await loadOperationOwner();
    const fixture = await makeFixture('clean-init-close-retry-');
    const { root, hostRelative, workspaceId } = fixture;
    let passed = false;

    try {
      const { operation, expectedState } = owner.planConsumerCleanInitialization(fixture.request);
      const { operation_id, binding: plan_binding } = operation;
      const fault = new Error('injected open Host close failure');
      let releases = 0;
      const retained = new Set<Database>();
      let attempts = 0;

      const releaseSpy = spyOn(HostStateStore.prototype, 'releaseMaintenanceFence');
      const closeSpy = spyOn(Database.prototype, 'close');
      const release = releaseSpy.getMockImplementation();
      const close = closeSpy.getMockImplementation();

      if (!release || !close) {
        closeSpy.mockRestore();
        releaseSpy.mockRestore();
        throw new Error('Missing native Host release or close implementation');
      }

      releaseSpy.mockImplementation(async function (this: HostStateStore, receipt) {
        const released = await release.call(this, receipt);
        releases++;

        return released;
      });

      closeSpy.mockImplementation(function (this: Database, force) {
        if (releases && !retained.size && path.resolve(this.filename) === path.resolve(root, hostRelative))
          retained.add(this);

        if (retained.has(this) && ++attempts <= 2) throw fault;

        return close.call(this, force);
      });

      try {
        const authorization = { action: 'apply' as const, operation_id, plan_binding };
        await Promise.resolve(
          expect(owner.applyConsumerCleanInitialization({ operation, expectedState, authorization })).rejects.toThrow(
            fault,
          ),
        );
        expect(attempts).toBe(1);
        expect([...retained][0]?.query('SELECT 1').get()).toEqual({ '1': 1 });
        const file = path.join(root, pendingPath);
        const bytes = readFileSync(file);
        expect(parseCleanInitializationOperationJson(bytes.toString('utf8')).phase).toBe('complete');

        const resume = () =>
          owner.resumeConsumerCleanInitialization({
            repositoryRoot: root,
            operationId: operation_id,
            planBinding: plan_binding,
            expectedState: { pending_sha256: createHash('sha256').update(bytes).digest('hex') },
            authorization: { ...authorization, action: 'resume' },
          });

        await Promise.resolve(expect(resume()).rejects.toThrow('pending workspace database closes remain unresolved'));
        expect(attempts).toBe(2);
        expect(readFileSync(file)).toEqual(bytes);
        expect((await resume()).status).toBe('complete');
        expect(attempts).toBe(3);
        expect(releases).toBe(1);
        expect(readFileSync(file)).toEqual(bytes);
        expect((await readFence(root, hostRelative, workspaceId, operation_id, bytes))?.status).toBe('released');
        passed = true;
      } finally {
        closeSpy.mockRestore();
        releaseSpy.mockRestore();
        retryPendingWorkspaceDatabaseCloses();
      }
    } finally {
      await finishFixture(root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

async function assertRetiredDirectoryCustody(metadata: string, retry: () => Promise<void>) {
  const directory = path.dirname(metadata);
  const retained = directory + '.retained';
  const bytes = readFileSync(metadata);
  renameSync(directory, retained);
  mkdirSync(directory);

  for (const name of readdirSync(retained)) renameSync(path.join(retained, name), path.join(directory, name));

  await expect(retry()).rejects.toThrow('archive directory identity changed');
  expect(readFileSync(metadata)).toEqual(bytes);
}
