import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import type { MaintenanceFenceReceipt } from '../../src/orchestration/maintenance-fence.ts';

/** Maintenance authority over one disposable fixture database. */
export function rolloverStore(database: Database, projectIds: readonly string[]): HostStateStore {
  const workspaceId = database
    .query<{ workspace_id: string }, []>("SELECT workspace_id FROM agent_host_state WHERE kind='ledger'")
    .get()!.workspace_id;

  return new HostStateStore(database, workspaceId, undefined, undefined, undefined, {
    principal: 'fixture:ledger-rollover',
    projectIds: [...projectIds],
    verifyAcquisition: () => {},
    verify: (fence: MaintenanceFenceReceipt['fence']) => ({
      schema: 'MaintenanceReleaseAuthorization/v1' as const,
      principal: 'fixture:ledger-rollover',
      fence_digest: canonicalJsonDigest(fence),
      closure_digest: fence.binding.closure_digest,
      bundle_digest: fence.binding.bundle_digest,
    }),
  });
}

export function acquireRolloverFence(
  store: HostStateStore,
  operationId: string,
  projectIds: readonly string[],
): MaintenanceFenceReceipt {
  const binding = {
    schema: 'MaintenanceFenceBinding/v1' as const,
    project_ids: [...projectIds],
    operation_id: operationId,
    manifest_digest: 'b'.repeat(64),
    request_digest: 'c'.repeat(64),
    bindings_digest: 'd'.repeat(64),
    closure_digest: 'e'.repeat(64),
    bundle_digest: 'f'.repeat(64),
  };

  return store.acquireLedgerRolloverFence(binding, randomUUID(), null);
}
