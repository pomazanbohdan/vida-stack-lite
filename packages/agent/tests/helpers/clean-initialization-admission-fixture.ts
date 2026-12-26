import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { mkdirSync, rmSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import {
  HostStateStore,
  initializeHostDatabaseSchema,
  openHostStateDatabase,
  type MaintenanceFenceBinding,
  type MaintenanceFenceReceipt,
} from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { sealCleanInitializationOperationV2 } from '../../bin/consumer-clean-initialization-v2.ts';
import { makeFreshRepository } from './project-upgrade-fixture.ts';

export const digest = 'a'.repeat(64);
export const hostRelative = '.vida/host.sqlite';
export const workflowRelative = '.vida/mastra.sqlite';

export const hostBinding: MaintenanceFenceBinding = {
  schema: 'MaintenanceFenceBinding/v1',
  project_ids: ['fixture-project'],
  operation_id: 'clean-init-host-admission-001',
  manifest_digest: 'b'.repeat(64),
  request_digest: 'c'.repeat(64),
  bindings_digest: 'd'.repeat(64),
  closure_digest: 'e'.repeat(64),
  bundle_digest: 'f'.repeat(64),
};

const hostFenceVerifier = {
  principal: 'fixture:clean-init-host-admission',
  projectIds: ['fixture-project'],
  verify: (fence: MaintenanceFenceReceipt['fence']) => ({
    schema: 'MaintenanceReleaseAuthorization/v1' as const,
    principal: 'fixture:clean-init-host-admission',
    fence_digest: canonicalJsonDigest(fence),
    closure_digest: fence.binding.closure_digest,
    bundle_digest: fence.binding.bundle_digest,
  }),
};

export interface HostFixture {
  root: string;
  receipt: MaintenanceFenceReceipt;
  closeHostOwner: () => void;
}

export async function withNativeHostFence<T>(run: (fixture: HostFixture) => Promise<T>): Promise<T> {
  const root = await makeFreshRepository('clean-init-host-admission-');
  mkdirSync(path.join(root, '.vida'), { recursive: true });
  const host = openHostStateDatabase(root, hostRelative, digest);
  initializeHostDatabaseSchema(host);
  const store = new HostStateStore(host, digest, undefined, undefined, undefined, hostFenceVerifier, root);
  const receipt = store.acquireMaintenanceFence(hostBinding);
  const workflow = new Database(path.join(root, workflowRelative), { strict: true });
  workflow.exec('PRAGMA journal_mode=DELETE; CREATE TABLE fixture_workflow(value TEXT NOT NULL);');
  workflow.close();
  let ownerOpen = true;
  let passed = false;

  try {
    const result = await run({
      root,
      receipt,
      closeHostOwner() {
        if (!ownerOpen) throw new Error('Host owner close was repeated');
        closeWorkspaceDatabaseWithAdmission(host);
        ownerOpen = false;
      },
    });

    passed = true;

    return result;
  } finally {
    if (passed) {
      if (ownerOpen) closeWorkspaceDatabaseWithAdmission(host);
      rmSync(root, { recursive: true, force: true });
    } else console.error('Retained failed native clean-init Host fixture: ' + root);
  }
}

export function replaceHost(root: string) {
  const file = path.join(root, hostRelative);
  writeFileSync(file + '.replacement', readFileSync(file));
  renameSync(file, file + '.original');
  renameSync(file + '.replacement', file);
}

export function failCapturedSourceClose() {
  const closeFailure = new Error('captured Host source close failed once');
  const originalQuery = Database.prototype['query'];
  const originalClose = Database.prototype['close'];

  const originalAssertFence = HostStateStore.prototype['assertMaintenanceFence'];

  let callerOwnerClosed = false;
  let observingFence = false;
  let injected = false;

  const retainedSources = new Set<Database>();

  const observedQuery: typeof Database.prototype.query = function <
    ReturnType,
    ParamsType extends SQLQueryBindings | SQLQueryBindings[],
  >(this: Database, sql: string) {
    if (observingFence) retainedSources.add(this);

    return originalQuery.bind(this)<ReturnType, ParamsType>(sql);
  };

  const observedAssertFence: typeof HostStateStore.prototype.assertMaintenanceFence = function (
    this: HostStateStore,
    actualReceipt: MaintenanceFenceReceipt,
  ) {
    observingFence = callerOwnerClosed;

    try {
      return originalAssertFence.call(this, actualReceipt);
    } finally {
      observingFence = false;
    }
  };

  const observedClose: typeof Database.prototype.close = function (this: Database, throwOnError?: boolean) {
    if (callerOwnerClosed && retainedSources.has(this) && !injected) {
      injected = true;
      throw closeFailure;
    }

    return originalClose.call(this, throwOnError);
  };

  Database.prototype.query = observedQuery;
  Database.prototype.close = observedClose;
  HostStateStore.prototype.assertMaintenanceFence = observedAssertFence;

  return {
    closeOwner(close: () => void) {
      close();
      callerOwnerClosed = true;
    },
    injected: () => injected,
    restore() {
      HostStateStore.prototype.assertMaintenanceFence = originalAssertFence;
      Database.prototype.close = originalClose;
      Database.prototype.query = originalQuery;
    },
  };
}

export const pendingPath = '.agent/consumer-clean-initialization.pending.v1.json';

export function v2PendingBytes(root: string, workspaceId: string, operationId: string): Buffer {
  const archiveRoot = `.agent/clean-initialization-history/${operationId}/payload`;
  const target = `${archiveRoot}/AGENTS.md`;

  const history = '.agent/clean-initialization-history';
  const containers = [history, history + '/' + operationId, archiveRoot];

  return Buffer.from(
    JSON.stringify(
      sealCleanInitializationOperationV2({
        schema: 'ConsumerCleanInitializationOperation/v2',
        version: 2,
        operation_id: operationId,
        root,
        root_identity: 'root-id',
        workspace_id: workspaceId,
        request: { projectRoot: root, repository: 'repo', projectMappings: ['agent=packages/agent'] },
        runtime: { version: '1.2.3', bundle_identity: 'bundle-id', resource_digest: digest },
        archive_root: archiveRoot,
        inventory: [{ type: 'file', path: 'AGENTS.md', identity: 'agents-id', size: 7, sha256: digest }],
        preserved: [],
        protected_paths: ['.agent/coordination', '.agent/work'],
        moves: [
          {
            kind: 'archive',
            source: 'AGENTS.md',
            target,
            source_identity: 'agents-id',
            type: 'file',
            state: 'not-started',
          },
        ],
        containers: [...containers]
          .sort()
          .map((container) => ({ path: container, state: 'not-started', identity: null })),
        phase: 'intent',
        prepared: null,
        initialization: 'not-started',
      }),
    ),
  );
}

export function v1PendingBytes(root: string, workspaceId: string, operationId: string): Buffer {
  return Buffer.from(
    JSON.stringify({
      schema: 'ConsumerCleanInitializationOperation/v1',
      version: 1,
      operation_id: operationId,
      root,
      workspace_id: workspaceId,
      phase: 'intent',
    }),
  );
}

export function writePending(root: string, bytes: Uint8Array): string {
  const absolute = path.join(root, pendingPath);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, bytes);

  return absolute;
}

export async function withFreshFixture<T>(prefix: string, run: (root: string) => Promise<T>): Promise<T> {
  const root = await makeFreshRepository(prefix);
  let passed = false;

  try {
    const result = await run(root);
    passed = true;

    return result;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error('Retained failed clean-init lock fixture: ' + root);
  }
}
