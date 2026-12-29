import path from 'node:path';
import * as safeRepositoryAccess from '../../src/config/safe-repository-access.ts';
import { expect, spyOn } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJsonImageWithNodeLimit, MAX_CANONICAL_NODES } from '../../src/contracts/canonical-json-core.ts';
import {
  pendingPath,
  HISTORY_ROOT,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  retainCleanInitFixture,
  loadOperationOwner,
  makeFixture,
  readFence,
} from './consumer-clean-initialization-support.ts';

function assertInventoryRefusal(root: string, inspect: () => void) {
  const original = safeRepositoryAccess.requireSafeRepositoryAccess;
  let observations = 0;

  const spy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((target) => {
    const access = original(target);
    const identify = access.observeReadOnlyFileIdentity ?? access.observeFileIdentity;

    if (target !== root || !identify) return access;

    return {
      ...access,
      observeReadOnlyFileIdentity(file, label) {
        if (label === 'clean initialization input' && ++observations === 2)
          throw new Error('inventory identity refused after capture');

        return identify(file, label);
      },
    };
  });

  try {
    expect(inspect).toThrow('inventory identity refused after capture');
    expect(observations).toBe(2);
  } finally {
    spy.mockRestore();
  }
}

export async function reviewedPublicationBindsApproval() {
  const startedAt = performance.now();
  const budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error(`Reviewed publication exceeded full-case ${budgetMs}ms`);
  };

  let fixtureRoot: string | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const owner = await loadOperationOwner();
    assertBudget();

    const fixture = await makeFixture('clean-init-reviewed-publication-', (root) => {
      fixtureRoot = root;
      retainCleanInitFixture(root);
      assertBudget();
    });

    assertBudget();

    const sentinels = [
      'packages/agent/src/preserved.ts',
      'packages/agent/docs/preserved.md',
      'packages/agent/backlogs/preserved.md',
      '.agent/work/preserved.json',
    ];

    mkdirSync(path.join(fixture.root, '.agent/work'), { recursive: true });

    for (const relative of sentinels) writeFileSync(path.join(fixture.root, relative), 'protected fixture bytes\n');

    const observedFiles = [
      'agent-runtime.config.v1.yaml',
      'AGENTS.md',
      'AGENT.sidecar.md',
      'docs/agent-instructions/documentation-policy.v1.json',
      ...sentinels,
    ];

    const before = observedFiles.map(
      (relative) => [relative, readFileSync(path.join(fixture.root, relative))] as const,
    );

    expect(owner.inspectConsumerCleanInitialization(fixture.root).status).toBe('absent');
    const plan = owner.planConsumerCleanInitialization(fixture.request);
    assertBudget();
    expect(plan.status).toBe('planned');
    expect(plan.expectedState).toEqual({ pending_sha256: null });
    expect(plan.operation.inventory.map((entry) => entry.path)).toContain('agent-runtime.config.v1.yaml');
    expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);

    for (const [relative, bytes] of before) expect(readFileSync(path.join(fixture.root, relative))).toEqual(bytes);

    const missingTokenAuthorization = {
      operation_id: plan.operation.operation_id,
      plan_binding: plan.operation.binding,
    };

    const missingTokenRequest = {
      repositoryRoot: fixture.root,
      operationId: plan.operation.operation_id,
      planBinding: plan.operation.binding,
      expectedState: { pending_sha256: null },
    };

    await Promise.resolve(
      expect(
        owner.resumeConsumerCleanInitialization({
          ...missingTokenRequest,
          authorization: { ...missingTokenAuthorization, action: 'resume' },
        }),
      ).rejects.toThrow(),
    );
    await Promise.resolve(
      expect(
        owner.retireConsumerCleanInitialization({
          ...missingTokenRequest,
          authorization: { ...missingTokenAuthorization, action: 'retire' },
        }),
      ).rejects.toThrow(),
    );
    expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);

    const input = {
      operation: plan.operation,
      expectedState: plan.expectedState,
      authorization: {
        action: 'apply' as const,
        operation_id: plan.operation.operation_id,
        plan_binding: plan.operation.binding,
      },
    };

    const extra = { ...input, unexpected: true };

    const denied: Array<Parameters<typeof owner.publishReviewedConsumerCleanInitialization>[0]> = [
      { ...input, authorization: { ...input.authorization, action: 'resume' } },
      { ...input, authorization: { ...input.authorization, operation_id: randomUUID() } },
      { ...input, authorization: { ...input.authorization, plan_binding: '0'.repeat(64) } },
      { ...input, expectedState: { pending_sha256: 'a'.repeat(64) } },
      extra,
    ];

    for (const request of denied) {
      await Promise.resolve(expect(owner.publishReviewedConsumerCleanInitialization(request)).rejects.toThrow());
      assertBudget();
      expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);
    }

    const originalConfig = readFileSync(fixture.configPath);
    const driftedConfig = Buffer.concat([originalConfig, Buffer.from('\n# controlled before-image drift\n')]);
    writeFileSync(fixture.configPath, driftedConfig);
    await Promise.resolve(expect(owner.publishReviewedConsumerCleanInitialization(input)).rejects.toThrow());
    assertBudget();
    expect(readFileSync(fixture.configPath)).toEqual(driftedConfig);
    expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);
    writeFileSync(fixture.configPath, originalConfig);
    const legacyPath = path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json');
    const legacyMarker = Buffer.from('{"schema":"test-owned-pending-marker"}');
    writeFileSync(legacyPath, legacyMarker, { flag: 'wx' });
    expect(() => owner.planConsumerCleanInitialization(fixture.request)).toThrow();
    expect(readFileSync(legacyPath)).toEqual(legacyMarker);
    rmSync(legacyPath);
    const fresh = owner.planConsumerCleanInitialization(fixture.request);

    const acceptedInput = {
      operation: fresh.operation,
      expectedState: fresh.expectedState,
      authorization: {
        action: 'apply' as const,
        operation_id: fresh.operation.operation_id,
        plan_binding: fresh.operation.binding,
      },
    };

    const published = await owner.publishReviewedConsumerCleanInitialization(acceptedInput);
    assertBudget();
    const pendingFile = path.join(fixture.root, pendingPath);
    const archive = path.join(fixture.root, fresh.operation.archive_root);
    const pending = readFileSync(pendingFile);
    expect(pending).toEqual(Buffer.from(canonicalJsonImageWithNodeLimit(fresh.operation, 0, MAX_CANONICAL_NODES).json));
    expect(published.operation).toEqual(fresh.operation);
    expect(published.plan_binding).toBe(fresh.operation.binding);
    expect(published.expectedState.pending_sha256).toBe(createHash('sha256').update(pending).digest('hex'));
    expect(() => owner.planConsumerCleanInitialization(fixture.request)).toThrow();
    await Promise.resolve(expect(owner.publishReviewedConsumerCleanInitialization(acceptedInput)).rejects.toThrow());
    assertBudget();
    expect(readFileSync(pendingFile)).toEqual(pending);
    expect(existsSync(archive)).toBe(false);
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, fresh.operation.operation_id, pending),
    ).toBeNull();

    for (const [relative, bytes] of before) expect(readFileSync(path.join(fixture.root, relative))).toEqual(bytes);
    assertInventoryRefusal(fixture.root, () => owner.inspectConsumerCleanInitialization(fixture.root));
    expect(readFileSync(pendingFile)).toEqual(pending);
    expect(owner.inspectConsumerCleanInitialization(fixture.root).status).toBe('planned');
    expect(published.status).toBe('planned');

    const changedPending = Buffer.concat([pending, Buffer.from('\n')]);
    const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;
    let pendingChanged = false;

    const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
      const access = originalRequire(root);
      const capture = access.readVerifiedCaptureBytes;

      if (root !== fixture.root || !capture) return access;

      return {
        ...access,
        readVerifiedCaptureBytes(target, label, limit) {
          const bytes = capture(target, label, limit);

          if (!pendingChanged && label === 'clean initialization input') {
            writeFileSync(pendingFile, changedPending);
            pendingChanged = true;
          }

          return bytes;
        },
      };
    });

    try {
      await Promise.resolve(
        expect(
          owner.resumeConsumerCleanInitialization({
            repositoryRoot: fixture.root,
            operationId: fresh.operation.operation_id,
            planBinding: fresh.operation.binding,
            expectedState: published.expectedState,
            authorization: { ...acceptedInput.authorization, action: 'resume' },
          }),
        ).rejects.toThrow(),
      );
    } finally {
      accessSpy.mockRestore();
    }

    assertBudget();
    expect(pendingChanged).toBe(true);
    await Promise.resolve(
      expect(owner.applyConsumerCleanInitialization(acceptedInput)).rejects.toThrow(
        'already-published pending operation is not the exact reviewed plan',
      ),
    );
    assertBudget();
    expect(readFileSync(pendingFile)).toEqual(changedPending);
    expect(existsSync(archive)).toBe(false);
    expect(
      await readFence(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        fresh.operation.operation_id,
        changedPending,
      ),
    ).toBeNull();

    writeFileSync(pendingFile, pending);
    const applied = await owner.applyConsumerCleanInitialization(acceptedInput);
    assertBudget();
    expect(applied).toMatchObject({
      status: 'complete',
      plan_binding: fresh.operation.binding,
      operation: { operation_id: fresh.operation.operation_id, phase: 'complete', initialization: 'completed' },
      expectedState: { pending_sha256: createHash('sha256').update(readFileSync(pendingFile)).digest('hex') },
    });
    expect(readFileSync(path.join(archive, 'agent-runtime.config.v1.yaml'))).toEqual(originalConfig);
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
  }

  try {
    assertBudget();
  } catch (budgetError) {
    if (failed)
      throw new AggregateError([failure, budgetError], 'Publication behavior and full-case budget failed', {
        cause: budgetError,
      });
    throw budgetError;
  }

  if (failed) throw failure;
}

export async function publicationRefusesGateOnlyWithoutHostDatabase() {
  const startedAt = performance.now();
  const budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error(`Missing Host database refusal exceeded full-case ${budgetMs}ms`);
  };

  let fixtureRoot: string | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const owner = await loadOperationOwner();
    assertBudget();

    const fixture = await makeFixture('clean-init-host-db-gate-', undefined, false);
    fixtureRoot = fixture.root;
    retainCleanInitFixture(fixture.root);
    assertBudget();
    expect(existsSync(path.join(fixture.root, fixture.hostRelative))).toBe(false);
    mkdirSync(path.join(fixture.root, '.agent/work'), { recursive: true });

    const observedFiles = [
      'agent-runtime.config.v1.yaml',
      '.agent/runtime-initialization.v1.json',
      'AGENTS.md',
      'AGENT.sidecar.md',
      'docs/agent-instructions/documentation-policy.v1.json',
      '.agent/work/preserved.json',
    ];

    writeFileSync(path.join(fixture.root, '.agent/work/preserved.json'), 'protected fixture bytes\n');

    const before = observedFiles.map(
      (relative) =>
        [
          relative,
          existsSync(path.join(fixture.root, relative)) ? readFileSync(path.join(fixture.root, relative)) : null,
        ] as const,
    );

    const plan = owner.planConsumerCleanInitialization(fixture.request);
    assertBudget();
    expect(plan.status).toBe('planned');
    expect(plan.expectedState).toEqual({ pending_sha256: null });
    await Promise.resolve(
      expect(owner.publishConsumerCleanInitializationIntent(fixture.request)).rejects.toThrow(
        'Host database file is absent',
      ),
    );
    assertBudget();
    await Promise.resolve(
      expect(
        owner.publishReviewedConsumerCleanInitialization({
          operation: plan.operation,
          expectedState: plan.expectedState,
          authorization: {
            action: 'apply',
            operation_id: plan.operation.operation_id,
            plan_binding: plan.operation.binding,
          },
        }),
      ).rejects.toThrow('Host database file is absent'),
    );
    assertBudget();
    expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);
    expect(existsSync(path.join(fixture.root, plan.operation.archive_root))).toBe(false);
    expect(existsSync(path.join(fixture.root, HISTORY_ROOT))).toBe(false);
    expect(existsSync(path.join(fixture.root, fixture.hostRelative))).toBe(false);
    const vidaDir = path.join(fixture.root, '.vida');

    if (existsSync(vidaDir)) expect(readdirSync(vidaDir).sort()).toEqual(['storage-admission.v1.sqlite']);

    for (const [relative, bytes] of before) {
      const current = existsSync(path.join(fixture.root, relative))
        ? readFileSync(path.join(fixture.root, relative))
        : null;

      expect(current).toEqual(bytes);
    }
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
  }

  try {
    assertBudget();
  } catch (budgetError) {
    if (failed)
      throw new AggregateError([failure, budgetError], 'Missing Host database refusal and full-case budget failed', {
        cause: budgetError,
      });
    throw budgetError;
  }

  if (failed) throw failure;
}
