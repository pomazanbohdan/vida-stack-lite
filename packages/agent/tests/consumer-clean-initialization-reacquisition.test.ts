import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { sealCleanInitializationOperationV2 } from '../bin/consumer-clean-initialization-v2.ts';
import { HostStateStore, type MaintenanceFenceBinding } from '../src/host-state.ts';
import { parseRuntimeConfigYaml } from '../src/config/runtime-config.ts';
import {
  pendingPath,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  loadOperationOwner,
  makeFixture,
  withPendingIntentHostDatabase,
  readFence,
  recoveryToken,
  finishFixture,
  observeAdmittedPendingReads,
  assertCleanInitializationHostAdmission,
} from './helpers/consumer-clean-initialization-support.ts';
import { realHostReaderBlocksCallbackAdmission } from './helpers/consumer-clean-initialization-reader-cases.ts';

test(
  'publishes exact v2 bytes and reattaches the same real Host fence without effects',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;

    try {
      const sourceBefore = readFileSync(path.join(fixture.root, 'AGENT.sidecar.md'));
      const docsBefore = readFileSync(path.join(fixture.root, 'AGENTS.md'));
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const pendingBefore = readFileSync(path.join(fixture.root, pendingPath));
      const operation = owner.inspectConsumerCleanInitialization(fixture.root).operation;

      if (!operation) throw new Error('Expected the published pending operation');
      expect(operation?.operation_id).toBe(operationId);
      expect(operation?.schema).toBe('ConsumerCleanInitializationOperation/v2');
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toBeNull();
      expect(existsSync(path.join(fixture.root, operation!.archive_root))).toBe(false);

      const run = async () => {
        const observation = observeAdmittedPendingReads(fixture.root);

        try {
          return await owner.withAcquiredConsumerCleanInitialization(
            { repositoryRoot: fixture.root, operationId },
            async (current, capability, _proof, admittedBytes) => {
              assertCleanInitializationHostAdmission(capability, fixture.root, fixture.workspaceId, operationId);
              expect(observation.admitted).toBe(true);
              expect(observation.reads).toBe(1);
              expect(Buffer.from(admittedBytes)).toEqual(pendingBefore);

              return current.binding;
            },
          );
        } finally {
          observation.restore();
        }
      };

      expect(await run()).toBe(operation?.binding);

      const firstFence = await readFence(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        operationId,
        pendingBefore,
      );

      expect(firstFence).toMatchObject({ status: 'held', generation: 1, revision: 1 });
      expect(await run()).toBe(operation?.binding);
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toEqual(firstFence);
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
      expect(readFileSync(path.join(fixture.root, 'AGENT.sidecar.md'))).toEqual(sourceBefore);
      expect(readFileSync(path.join(fixture.root, 'AGENTS.md'))).toEqual(docsBefore);
      expect(existsSync(path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json'))).toBe(false);
      expect(operation?.phase).toBe('intent');
      expect(operation?.initialization).toBe('not-started');
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'acquisition refuses a real foreign held Host fence and preserves the pending image',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const pendingBefore = readFileSync(path.join(fixture.root, pendingPath));
      const projectIds = ['fixture'];

      const foreignBinding: MaintenanceFenceBinding = {
        schema: 'MaintenanceFenceBinding/v1',
        project_ids: projectIds,
        operation_id: 'foreign-clean-init-operation',
        manifest_digest: 'a'.repeat(64),
        request_digest: 'b'.repeat(64),
        bindings_digest: 'c'.repeat(64),
        closure_digest: 'd'.repeat(64),
        bundle_digest: 'e'.repeat(64),
      };

      await withPendingIntentHostDatabase(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        operationId,
        pendingBefore,
        (database) => {
          const store = new HostStateStore(
            database,
            fixture.workspaceId,
            undefined,
            undefined,
            undefined,
            { principal: 'fixture:foreign-fence', projectIds, verify: () => null },
            fixture.root,
          );

          store.acquireMaintenanceFence(foreignBinding);
        },
      );

      const heldBefore = await readFence(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        operationId,
        pendingBefore,
      );

      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization(
            { repositoryRoot: fixture.root, operationId },
            async () => 'must not enter',
          ),
        ).rejects.toThrow(),
      );
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toEqual(heldBefore);
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'a changed valid pending binding cannot reattach the held generation',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const operation = owner.inspectConsumerCleanInitialization(fixture.root).operation;
      await owner.withAcquiredConsumerCleanInitialization(
        { repositoryRoot: fixture.root, operationId },
        async () => 'held',
      );
      const { binding: _binding, ...draft } = operation!;

      const changed = sealCleanInitializationOperationV2({
        ...draft,
        protected_paths: [...draft.protected_paths, 'packages/agent/foreign-protected-root'].sort(),
      });

      const changedBytes = Buffer.from(JSON.stringify(changed));
      writeFileSync(path.join(fixture.root, pendingPath), changedBytes);
      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization(
            { repositoryRoot: fixture.root, operationId },
            async () => 'must not enter',
          ),
        ).rejects.toThrow(),
      );
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(changedBytes);
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, changedBytes),
      ).toMatchObject({
        status: 'held',
        generation: 1,
        revision: 1,
      });
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'a remapped configured project refuses acquisition before a Host fence exists',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const pendingBefore = readFileSync(path.join(fixture.root, pendingPath));

      const config = parseRuntimeConfigYaml(readFileSync(fixture.configPath, 'utf8'));
      const firstProject = config.projects[0];

      if (!firstProject) throw new Error('configured project mapping fixture has no project');
      const remappedProjectRoot = 'packages/agent/foreign';

      const remappedConfig = {
        ...config,
        projects: [{ ...firstProject, project_root: remappedProjectRoot }, ...config.projects.slice(1)],
      };

      writeFileSync(fixture.configPath, stringify(remappedConfig));
      expect(parseRuntimeConfigYaml(readFileSync(fixture.configPath, 'utf8')).projects[0]?.project_root).toBe(
        remappedProjectRoot,
      );
      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization(
            { repositoryRoot: fixture.root, operationId },
            async () => 'must not enter',
          ),
        ).rejects.toThrow(),
      );
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toBeNull();
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'strict v2 revalidation refuses a pending image bound to another runtime',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const operation = owner.inspectConsumerCleanInitialization(fixture.root).operation;
      const { binding: _binding, ...draft } = operation!;

      const changed = sealCleanInitializationOperationV2({
        ...draft,
        runtime: { ...draft.runtime, version: '0.0.0-foreign-runtime' },
      });

      const changedBytes = Buffer.from(JSON.stringify(changed));
      writeFileSync(path.join(fixture.root, pendingPath), changedBytes);
      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization(
            { repositoryRoot: fixture.root, operationId },
            async () => 'must not enter',
          ),
        ).rejects.toThrow(),
      );
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, changedBytes),
      ).toBeNull();
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(changedBytes);
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'inspect is read-only and rejects a plan copied under another physical root',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;
    let otherRoot = '';

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const bytes = readFileSync(path.join(fixture.root, pendingPath));
      otherRoot = mkdtempSync(path.join(os.tmpdir(), 'clean-init-operation-other-root-'));
      mkdirSync(path.join(otherRoot, '.git'));
      mkdirSync(path.join(otherRoot, '.agent'), { recursive: true });
      writeFileSync(path.join(otherRoot, pendingPath), bytes);
      expect(() => owner.inspectConsumerCleanInitialization(otherRoot).operation).toThrow();
      expect(() => owner.inspectConsumerCleanInitialization(fixture.root).operation).not.toThrow();
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(bytes);
      expect(readFileSync(path.join(otherRoot, pendingPath))).toEqual(bytes);
      expect(owner.inspectConsumerCleanInitialization(fixture.root).operation?.operation_id).toBe(operationId);
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);

      if (otherRoot) rmSync(otherRoot, { recursive: true, force: true });
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'a valid completed operation for the same ID cannot reacquire a fence',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const operation = owner.inspectConsumerCleanInitialization(fixture.root).operation;
      expect(operation).not.toBeNull();

      if (!operation) return;
      const { binding: _binding, ...draft } = operation;

      const completed = sealCleanInitializationOperationV2({
        ...draft,
        moves: draft.moves.map((move) => ({ ...move, state: 'completed' })),
        containers: draft.containers.map((container) => ({
          ...container,
          state: 'completed',
          identity: operation.root_identity,
        })),
        phase: 'complete',
        prepared: {
          intent: operation.binding,
          rootIdentity: operation.root_identity,
          bundleIdentity: operation.runtime.bundle_identity,
          projectIdentities: operation.request.projectMappings.map(() => operation.root_identity),
          resourceDigest: operation.runtime.resource_digest,
        },
        initialization: 'completed',
      });

      const completedBytes = Buffer.from(JSON.stringify(completed));
      writeFileSync(path.join(fixture.root, pendingPath), completedBytes);
      const hostBefore = readFileSync(path.join(fixture.root, fixture.hostRelative));
      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization(
            { repositoryRoot: fixture.root, operationId },
            async () => 'must not enter',
          ),
        ).rejects.toThrow(),
      );
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(completedBytes);
      expect(readFileSync(path.join(fixture.root, fixture.hostRelative))).toEqual(hostBefore);
      expect(existsSync(path.join(fixture.root, completed.archive_root))).toBe(false);
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'a released same-operation Host fence refuses reacquisition through the native owner',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture();
    let passed = false;

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const pendingBefore = readFileSync(path.join(fixture.root, pendingPath));
      const operation = owner.inspectConsumerCleanInitialization(fixture.root).operation;
      expect(operation).not.toBeNull();

      if (!operation) return;
      await owner.withAcquiredConsumerCleanInitialization(
        { repositoryRoot: fixture.root, operationId },
        async () => 'held',
      );
      const held = await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore);
      expect(held?.status).toBe('held');

      if (!held) return;
      const principal = 'vida-agent:consumer-clean-initialization-v2' as const;

      const verifier = {
        principal,
        projectIds: held.binding.project_ids,
        verify: (fence: typeof held) => ({
          schema: 'MaintenanceReleaseAuthorization/v1' as const,
          principal,
          fence_digest: canonicalJsonDigest(fence),
          closure_digest: fence.binding.closure_digest,
          bundle_digest: fence.binding.bundle_digest,
        }),
      };

      const token = recoveryToken(operation);

      const released = await withPendingIntentHostDatabase(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        operationId,
        pendingBefore,
        async (database) => {
          const store = new HostStateStore(
            database,
            fixture.workspaceId,
            undefined,
            undefined,
            undefined,
            verifier,
            fixture.root,
          );

          const receipt = store.acquireMaintenanceFenceWithRecordedToken(held.binding, token);

          return store.releaseMaintenanceFence(receipt);
        },
      );

      expect(released).toMatchObject({ status: 'released', generation: 1, revision: 2 });
      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization(
            { repositoryRoot: fixture.root, operationId },
            async () => 'must not enter',
          ),
        ).rejects.toThrow(),
      );
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toEqual(released);
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'a real Host reader blocks callback admission and leaves the exact fence and intent held',
  realHostReaderBlocksCallbackAdmission,
  CLEAN_INIT_CASE_TIMEOUT_MS,
);
