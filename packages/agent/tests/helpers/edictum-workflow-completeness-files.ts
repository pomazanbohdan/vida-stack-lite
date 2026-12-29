import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.js';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.js';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.js';
import { HostStateStore, inspectHostWorkspaceDatabase, openHostStateDatabase } from '../../src/host-state.js';
import { deriveWorkspaceId } from '../../src/workspace-identity.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  createConfiguredEdictumWorkflow,
  createFileWorkflowHostCapability,
  createFileWorkflowHostCapabilityWithProof,
  createTestFileWorkflowHostCapability,
  createTestWorkflowHostCapability,
  createWorkflowHostAuthenticationProofForCompositionRoot,
  type WorkflowApprovalBinding,
} from '../../src/governance/edictum-boundary.js';
import {
  operation,
  operationFor,
  receipt,
  storePath,
  repositoryRoot,
  sessionSequence,
  nextSession,
  emittedWorkflowMarker,
  createInitializedFixture,
} from './edictum-workflow-completeness-fixture.ts';

export async function temporary(
  label: 'configless' | 'default' | 'native' | '',
  check: (root: string, track: (owned: ReturnType<typeof openHostStateDatabase>) => void) => Promise<void>,
) {
  const caseDeadline = performance.now() + 5000;
  const description = label ? label + ' workflow' : 'workflow';
  let root: string | undefined;
  let database: ReturnType<typeof openHostStateDatabase> | undefined;
  let failure: { error: unknown } | undefined;
  let passed = false;

  try {
    root =
      label === 'configless'
        ? mkdtempSync(path.join(tmpdir(), 'edictum-workflow-configless-'))
        : await createInitializedFixture((created) => {
            root = created;
          });
    await check(root, (owned) => {
      database = owned;
    });
    passed = true;
  } catch (error) {
    failure = { error };
  }

  try {
    completeOwnedCleanup(
      [
        () => {
          if (database !== undefined) {
            closeWorkspaceDatabaseWithAdmission(database);
            database = undefined;
          }

          if (!passed || root === undefined || performance.now() >= caseDeadline) {
            if (root !== undefined)
              console.error('Retained failed or expired ' + description + ' fixture root: ' + root);

            return undefined;
          }

          rmSync(root, { recursive: true, force: true });

          return undefined;
        },
      ],
      failure,
    );
  } catch (error) {
    if (root !== undefined) console.error('Retained ' + description + ' fixture after cleanup failure: ' + root);
    throw error;
  }

  if (failure) throw failure.error;
}

export async function configless(fixtureRoot: string) {
  expect(readdirSync(fixtureRoot)).toEqual([]);
  const host = createTestWorkflowHostCapability(fixtureRoot);
  expect(host).toMatchObject({
    authenticatedPrincipal: 'human:workflow-reviewer',
    repositoryRoot: fixtureRoot,
    storeId: 'test-workflow',
  });
  expect(Object.hasOwn(host, 'configDigest')).toBe(false);

  const binding: WorkflowApprovalBinding = {
    stage_id: 'governed-write-approval',
    approval_id: 'configless-' + randomUUID(),
    operation_hash: 'a'.repeat(64),
    tenant: 'test-tenant',
    project: 'test-project',
  };

  let callbackCalls = 0;
  await host.consumeApproval(binding, async () => {
    callbackCalls += 1;
  });
  expect(callbackCalls).toBe(1);
  await Promise.resolve(
    expect(
      host.consumeApproval(binding, async () => {
        callbackCalls += 1;
      }),
    ).rejects.toThrow(/replay/),
  );
  expect(callbackCalls).toBe(1);
}

export async function persistence() {
  const storeId = 'quality-file-' + randomUUID();
  const corruptStoreId = 'corrupt-' + randomUUID();
  const storeRoot = storePath(repositoryRoot, storeId);
  const corruptRoot = storePath(repositoryRoot, corruptStoreId);

  try {
    const raceStoreId = 'race-' + randomUUID();
    const raceRoot = storePath(repositoryRoot, raceStoreId);

    try {
      const [first, second] = await Promise.all([
        createFileWorkflowHostCapability(repositoryRoot, 'human:workflow-reviewer', raceStoreId),
        createFileWorkflowHostCapability(repositoryRoot, 'human:workflow-reviewer', raceStoreId),
      ]);

      expect(first).toBeDefined();
      expect(second).toBeDefined();
    } finally {
      rmSync(raceRoot, { recursive: true, force: true });
    }

    nextSession();
    const approvalId = 'durable-' + sessionSequence;
    const approval = receipt('governed-write-approval', { approval_id: approvalId });
    const host = await createFileWorkflowHostCapability(repositoryRoot, 'human:workflow-reviewer', storeId);
    const candidate = createConfiguredEdictumWorkflow(repositoryRoot, 'durable-' + sessionSequence, host);
    expect((await candidate.evaluate('runtime.write', operation)).action).toBe('pending_approval');
    await Promise.resolve(
      expect(candidate.approve(receipt('wrong-stage', { approval_id: approvalId }))).rejects.toThrow(/not pending/),
    );
    await candidate.approve(approval);

    const reloadedHost = await createFileWorkflowHostCapability(repositoryRoot, 'human:workflow-reviewer', storeId);

    const reloaded = createConfiguredEdictumWorkflow(repositoryRoot, 'durable-reload-' + sessionSequence, reloadedHost);

    expect((await reloaded.evaluate('runtime.write', operation)).action).toBe('pending_approval');
    await Promise.resolve(expect(reloaded.approve(approval)).rejects.toThrow(/replay/));
    await Promise.resolve(
      expect(createFileWorkflowHostCapability(repositoryRoot, '', storeId)).rejects.toThrow(/principal|invalid/),
    );
    await Promise.resolve(
      expect(createFileWorkflowHostCapability(repositoryRoot, 'human:workflow-reviewer', 'bad/id')).rejects.toThrow(
        /store id/,
      ),
    );

    mkdirSync(corruptRoot, { recursive: true });
    writeFileSync(path.join(corruptRoot, '.identity.json'), '{', 'utf8');
    await Promise.resolve(
      expect(
        createFileWorkflowHostCapability(repositoryRoot, 'human:workflow-reviewer', corruptStoreId),
      ).rejects.toThrow(/identity|JSON|parse/i),
    );
  } finally {
    rmSync(storeRoot, { recursive: true, force: true });
    rmSync(corruptRoot, { recursive: true, force: true });
  }
}

export async function abortRetry(fixtureRoot: string) {
  const storeId = 'abort-retry-' + randomUUID();
  const storeRoot = storePath(fixtureRoot, storeId);
  const host = await createTestFileWorkflowHostCapability(fixtureRoot, 'human:workflow-reviewer', storeId);
  nextSession();
  const candidate = createConfiguredEdictumWorkflow(fixtureRoot, 'abort-retry-' + sessionSequence, host);
  const operationBinding = operationFor(fixtureRoot);

  const approval = receipt('governed-write-approval', { approval_id: 'abort-retry-' + sessionSequence }, fixtureRoot);

  const binding: WorkflowApprovalBinding = {
    stage_id: approval.stage_id,
    approval_id: approval.approval_id,
    ...operationBinding,
  };

  expect((await candidate.evaluate('runtime.write', operationBinding)).action).toBe('pending_approval');

  const originalRecordApproval = candidate.runtime.recordApproval.bind(candidate.runtime);
  const applicationError = new Error('injected workflow approval application failure');
  let applicationCalls = 0;
  let firstFence: unknown;
  candidate.runtime.recordApproval = async (...args) => {
    applicationCalls += 1;

    if (applicationCalls > 1) return originalRecordApproval(...args);
    const { record } = emittedWorkflowMarker(storeRoot, binding);
    expect(record.status).toBe('reserved');
    expect(record).not.toHaveProperty('terminal_at');
    expect(record.fencing_token).toEqual(expect.any(String));
    firstFence = record.fencing_token;
    throw applicationError;
  };

  try {
    await Promise.resolve(expect(candidate.approve(approval)).rejects.toBe(applicationError));
  } finally {
    candidate.runtime.recordApproval = originalRecordApproval;
  }

  const aborted = emittedWorkflowMarker(storeRoot, binding);
  expect(aborted.record.status).toBe('aborted');
  expect(aborted.record.fencing_token).toBe(firstFence);
  expect(aborted.record.terminal_at).toEqual(expect.any(String));
  expect(applicationCalls).toBe(1);

  await candidate.approve(approval);
  const applied = emittedWorkflowMarker(storeRoot, binding);
  expect(applied.record.status).toBe('applied');
  let replayApplyCalls = 0;
  await Promise.resolve(
    expect(
      host.consumeApproval(binding, async () => {
        replayApplyCalls += 1;
      }),
    ).rejects.toThrow(/replay/),
  );
  expect(replayApplyCalls).toBe(0);

  return { firstFence, applied: applied.record };
}

export async function defaults(fixtureRoot: string) {
  const host = await createTestFileWorkflowHostCapability(fixtureRoot);
  expect(host.authenticatedPrincipal).toBe('human:workflow-reviewer');
  expect(host.storeId).toMatch(/^test-file-workflow-/);
  expect(host.repositoryRoot).toBe(fixtureRoot);
  const candidate = createConfiguredEdictumWorkflow(fixtureRoot, undefined, host);
  expect((await candidate.evaluate('runtime.read')).action).toBe('allow');

  const binding: WorkflowApprovalBinding = {
    stage_id: 'governed-write-approval',
    approval_id: 'default-issuer-' + randomUUID(),
    ...operationFor(fixtureRoot),
  };

  let callbackCalls = 0;
  await host.consumeApproval(binding, async () => {
    callbackCalls += 1;
  });
  expect(callbackCalls).toBe(1);
  const storeRoot = storePath(fixtureRoot, host.storeId);
  expect(emittedWorkflowMarker(storeRoot, binding).record.status).toBe('applied');
}

export async function proof() {
  const storeId = 'proof-once-' + randomUUID();
  const storeRoot = storePath(repositoryRoot, storeId);

  const proof = createWorkflowHostAuthenticationProofForCompositionRoot(
    repositoryRoot,
    'human:workflow-reviewer',
    storeId,
  );

  try {
    await Promise.resolve(
      expect(createFileWorkflowHostCapabilityWithProof({ ...proof })).rejects.toThrow(
        /authentication proof is required/,
      ),
    );
    mkdirSync(storeRoot, { recursive: true });
    const identityPath = path.join(storeRoot, '.identity.json');
    writeFileSync(identityPath, '{', 'utf8');
    await Promise.resolve(
      expect(createFileWorkflowHostCapabilityWithProof(proof)).rejects.toThrow(/identity|JSON|parse/i),
    );
    rmSync(identityPath, { force: true });

    const [issued, concurrent] = await Promise.allSettled([
      createFileWorkflowHostCapabilityWithProof(proof),
      createFileWorkflowHostCapabilityWithProof(proof),
    ]);

    expect(issued).toMatchObject({
      status: 'fulfilled',
      value: { storeId, authenticatedPrincipal: 'human:workflow-reviewer' },
    });
    expect(concurrent).toEqual({
      status: 'rejected',
      reason: new Error('Edictum workflow host authentication proof composition is already in progress'),
    });
    await Promise.resolve(
      expect(createFileWorkflowHostCapabilityWithProof(proof)).rejects.toThrow(/authentication proof is required/),
    );
  } finally {
    rmSync(storeRoot, { recursive: true, force: true });
  }
}

export async function native(root: string, track: (owned: ReturnType<typeof openHostStateDatabase>) => void) {
  const config = loadRuntimeConfig(root);
  const configuredStoreId = config.governance.edictum.workflow_id;
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const databaseRelativePath = sessionHandoffDatabaseRelativePath(config);
  mkdirSync(path.join(root, path.dirname(databaseRelativePath)), { recursive: true });
  const database = openHostStateDatabase(root, databaseRelativePath, workspaceId);
  track(database);
  const store = new HostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root);
  expect(store.workspaceId).toBe(workspaceId);

  const principal = 'human:native-workflow-reviewer';
  const proof = createWorkflowHostAuthenticationProofForCompositionRoot(root, principal);
  const host = await createFileWorkflowHostCapabilityWithProof(proof, store.governanceCapability);
  expect(host).toMatchObject({
    authenticatedPrincipal: principal,
    repositoryRoot: root,
    storeId: configuredStoreId,
    configDigest: runtimeConfigDigest(config),
  });

  const binding: WorkflowApprovalBinding = {
    stage_id: 'governed-write-approval',
    approval_id: 'native-host-' + randomUUID(),
    ...operationFor(root),
  };

  const inspect = () => inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId).governance;
  const before = inspect();
  let callbackCalls = 0;
  await Promise.resolve(
    expect(
      host.consumeApproval({ ...binding, stage_id: '' }, async () => {
        callbackCalls += 1;
      }),
    ).rejects.toThrow(/binding is invalid/),
  );
  expect(callbackCalls).toBe(0);
  expect(inspect()).toEqual(before);

  await host.consumeApproval(binding, async () => {
    callbackCalls += 1;
  });
  expect(callbackCalls).toBe(1);
  const applied = inspect();
  expect(applied).toHaveLength(1);
  expect(applied[0]).toMatchObject({
    store_id: configuredStoreId,
    kind: 'approval',
    state: {
      schema: 'EdictumWorkflowApprovalConsumption/v1',
      store_id: configuredStoreId,
      status: 'applied',
      binding,
    },
  });

  await Promise.resolve(
    expect(
      host.consumeApproval(binding, async () => {
        callbackCalls += 1;
      }),
    ).rejects.toThrow(/replay/),
  );
  expect(callbackCalls).toBe(1);
  expect(inspect()).toEqual(applied);
}
