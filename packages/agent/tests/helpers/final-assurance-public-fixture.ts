import { expect } from 'bun:test';
import { expectAsyncReturned } from './expect-rejection.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import type { HostStateSnapshot, WorkState } from '../../src/host-state.ts';

import { createAutomaticWorkAdmissionFixture } from './automatic-work-admission-fixture.ts';

export const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function requireWork(work: WorkState | null): asserts work is WorkState {
  if (!work) throw new Error('Expected the admitted public fixture work state.');
}

export function currentWork(snapshot: HostStateSnapshot): WorkState {
  requireWork(snapshot.work);

  return snapshot.work;
}

export function listed<T>(values: readonly T[] | undefined, index: number): T {
  const value = values?.[index];

  if (value === undefined) throw new Error('Expected the indexed public fixture result.');

  return value;
}

export function withRestoration(run: () => void, ...restore: Array<() => void>) {
  let failure: { error: unknown } | undefined;

  try {
    run();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      restore.map((reset) => () => {
        reset();

        return undefined;
      }),
      failure,
    );
  }
}

export async function runCase(run: () => void | Promise<void>, close: (completed: boolean) => void) {
  let failure: { error: unknown } | undefined;

  try {
    await run();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          close(failure === undefined);

          return undefined;
        },
      ],
      failure,
    );
  }
}

export async function releaseFixtureMaintenance(f: ReturnType<typeof createAutomaticWorkAdmissionFixture>) {
  const maintenancePrincipal = 'fixture:maintenance-host',
    maintenanceStore = new HostStateStore(f.database, f.store.workspaceId, undefined, undefined, undefined, {
      principal: maintenancePrincipal,
      projectIds: ['sample'],
      verify: (fence) => ({
        schema: 'MaintenanceReleaseAuthorization/v1',
        principal: maintenancePrincipal,
        fence_digest: canonicalJsonDigest(fence),
        closure_digest: fence.binding.closure_digest,
        bundle_digest: fence.binding.bundle_digest,
      }),
    }),
    maintenanceReceipt = maintenanceStore.acquireMaintenanceFence({
      schema: 'MaintenanceFenceBinding/v1',
      project_ids: ['sample'],
      operation_id: 'assurance-public-maintenance',
      manifest_digest: '1'.repeat(64),
      request_digest: '2'.repeat(64),
      bindings_digest: '3'.repeat(64),
      closure_digest: '4'.repeat(64),
      bundle_digest: '5'.repeat(64),
    });

  expect(maintenanceReceipt.fence.generation).toBe(1);

  const maintenanceRelease = await expectAsyncReturned(() =>
    maintenanceStore.releaseMaintenanceFence(maintenanceReceipt),
  );

  expect(maintenanceRelease.status).toBe('released');
}
