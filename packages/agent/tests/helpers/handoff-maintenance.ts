import { expect } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { expectAsyncReturned, expectReturned } from './expect-rejection.ts';
import { withInitialSourceCleanup } from './initial-source-work-fixture.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { sessionResources, mastraLedger, workspaceId, config, root } from './handoff-fixture.ts';

const checkMaintenanceFence = async () => {
  sessionResources.caseDeadline = performance.now() + 5_000;
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-maintenance-integrity-'));
  sessionResources.retainScratch = true;
  const { database, instance, workId } = mastraLedger('maintenance-integrity');

  const maintenance = new HostStateStore(database, workspaceId, undefined, undefined, undefined, {
    principal: 'fixture:maintenance-reader',
    projectIds: ['project'],
    verify: (fence) => ({
      schema: 'MaintenanceReleaseAuthorization/v1',
      principal: 'fixture:maintenance-reader',
      fence_digest: canonicalJsonDigest(fence),
      closure_digest: fence.binding.closure_digest,
      bundle_digest: fence.binding.bundle_digest,
    }),
  });

  const receipt = expectReturned(() =>
    maintenance.acquireMaintenanceFence({
      schema: 'MaintenanceFenceBinding/v1',
      project_ids: ['project'],
      operation_id: 'fixture-maintenance-reader',
      manifest_digest: '1'.repeat(64),
      request_digest: '2'.repeat(64),
      bindings_digest: '3'.repeat(64),
      closure_digest: '4'.repeat(64),
      bundle_digest: '5'.repeat(64),
    }),
  );

  expect(() => instance.resume(workId, 1)).toThrow('session journal is fenced by maintenance generation');
  const released = await expectAsyncReturned(() => maintenance.releaseMaintenanceFence(receipt));
  expect(released.status).toBe('released');
  expect(() => instance.resume(workId, 1)).toThrow('session journal is fenced by maintenance generation');

  const rebound = expectReturned(
    () => new MastraSessionLedger(database, workspaceId, config, root, instance.hostState),
  );

  expect(rebound.resume(workId, 1)).toBeNull();

  const row = () =>
    database
      .query<{ revision: number; payload: string; digest: string }, [string]>(
        'SELECT revision,payload,digest FROM agent_host_maintenance WHERE workspace_id=?',
      )
      .get(workspaceId);

  const original = row();

  if (!original) throw new Error('Native maintenance fence is missing');

  for (const changed of [
    { ...original, revision: original.revision + 1 },
    { ...original, digest: '0'.repeat(64) },
  ]) {
    await withInitialSourceCleanup(
      () => {
        expect(
          database
            .query('UPDATE agent_host_maintenance SET revision=?,digest=? WHERE workspace_id=?')
            .run(changed.revision, changed.digest, workspaceId).changes,
        ).toBe(1);
        const corrupted = row();
        expect(() => rebound.resume(workId, 1)).toThrow('session maintenance state checksum invalid');
        expect(row()).toEqual(corrupted);
        expect(database.inTransaction).toBe(false);
      },
      () => {
        expect(
          database
            .query('UPDATE agent_host_maintenance SET revision=?,digest=? WHERE workspace_id=?')
            .run(original.revision, original.digest, workspaceId).changes,
        ).toBe(1);
      },
      'Maintenance integrity refusal and row restoration',
    );
    expect(row()).toEqual(original);
    expect(rebound.resume(workId, 1)).toBeNull();
  }

  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  sessionResources.retainScratch = false;
};

export { checkMaintenanceFence };
