import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { admitLocalSessionWork, acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.ts';
import type { LocalWorkAdmissionInput } from '../../src/orchestration/local-work-admission.ts';
import type { RuntimeInitializationReceipt } from '../../src/config/initialization-record.ts';
import type { StateVersion } from '../../src/host-state.ts';
import type { HostStateSnapshot, WorkState } from '../../src/host-state.ts';

import { createAutomaticWorkAdmissionFixture } from './automatic-work-admission-fixture.ts';

export const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function requireWork(work: WorkState | null): asserts work is WorkState {
  if (!work) throw new Error('Expected the admitted public fixture work state.');
}

export function requireVersion(version: StateVersion | null): StateVersion {
  if (!version) throw new Error('Expected the admitted public fixture state version.');

  return version;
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

export async function expectAsyncReturned<T>(operation: () => Promise<T>): Promise<T> {
  let result: { value: T } | undefined;
  await assert.doesNotReject(async () => {
    result = { value: await operation() };
  });

  if (!result) throw new Error('Expected async public fixture operation to fulfill.');

  return result.value;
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

export async function admitPublicWriter(fixture: ReturnType<typeof createAutomaticWorkAdmissionFixture>) {
  // Keep public admission independent of the historical corrective verifier.
  const store = new HostStateStore(fixture.database, fixture.store.workspaceId);
  const f = { ...fixture, store };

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

  const id = 'assurance-public';
  const seed = f.prepare(id, 'user:current-correction');

  const input = {
    ...seed,
    store: f.store,
    selection: { ...seed.selection, kind: 'task', intent: 'task_execution' },
    workItem: { ...seed.workItem, canonical_kind: 'task', intent: 'task_execution', provider_type: 'Task' },
  } satisfies LocalWorkAdmissionInput;

  const sourceAuthorizationPath = `.agent/work/${id}/authorization.json`;
  input.sourceAuthorizationPath = sourceAuthorizationPath;
  writeFileSync(
    path.join(f.root, sourceAuthorizationPath),
    JSON.stringify({
      schema: 'LocalSourceWriteAuthorization/v1',
      action: 'source.write',
      user_instruction_ref: 'fixture:actual-owner-directive',
      work_id: id,
      attempt: 1,
      scope_digest: input.context.scope_digest,
      config_digest: runtimeConfigDigest(f.config),
      workflow_id: 'task_execution',
      stage_ids: ['develop_task'],
      implementation_paths: ['AGENT.sidecar.md'],
      native_session_handle: 'session',
    }),
  );
  const intakePath = `.agent/work/${id}/raw-intake.json`;
  input.intakePath = intakePath;
  writeFileSync(
    path.join(f.root, intakePath),
    JSON.stringify({
      schema: 'VidaLocalSessionIntake/v1',
      work_item: input.workItem,
      native_session_handle: input.nativeSessionHandle,
      scope_path: input.scopePath,
      acceptance_path: input.acceptancePath,
      source_authorization_path: input.sourceAuthorizationPath,
      runtime_code_paths: input.runtimeCodePaths,
      route: input.route,
      risk: input.risk,
      change_kind: input.changeKind,
    }),
  );
  const initial = admitLocalSessionWork(input);
  expect(initial.host.maintenanceGeneration).toBe(1);
  const work = initial.host.work;
  requireWork(work);
  const runId = work.execution.run_id;

  if (!runId) throw new Error('Admitted public fixture has no execution run ID.');

  const identity = {
    repository_id: work.binding.repository_id,
    project_ids: work.binding.project_ids,
    integrations_digest: work.binding.integrations_digest,
    work_id: id,
  };

  const initialization = {
    schema: 'RuntimeInitialization/v1',
    version: 1,
    repository_id: f.config.repository.repository_id,
    project_ids: ['sample'],
    integrations_digest: canonicalJsonDigest(f.config.integrations),
    workspace_id: f.store.workspaceId,
    workspace_binding_status: 'pending',
    bundle: f.config.runtime.bundle,
    config_digest: runtimeConfigDigest(f.config),
    schema_sha256: createHash('sha256')
      .update(readFileSync(path.join(bundle, 'schemas/runtime-initialization.v1.schema.json')))
      .digest('hex'),
    templates: fixtureInitializationTemplates(f.root, bundle),
    created_at: new Date().toISOString(),
  } satisfies RuntimeInitializationReceipt;

  writeFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), JSON.stringify(initialization));

  const sourceLease = acquireLocalSourceWriterLease({
    repositoryRoot: f.root,
    config: f.config,
    store: f.store,
    identity,
    nativeSessionHandle: 'session',
    stageId: 'develop_task',
    assignmentIndex: 0,
    expectedWork: requireVersion(initial.host.workVersion),
    expectedLedger: requireVersion(initial.host.ledgerVersion),
  });

  return { f, id, input, work, runId, identity, sourceLease };
}
