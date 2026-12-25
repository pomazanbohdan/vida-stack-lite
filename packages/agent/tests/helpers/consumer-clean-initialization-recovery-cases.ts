import path from 'node:path';
import * as initializationCore from '../../bin/init-core.ts';
import * as safeRepositoryAccess from '../../src/config/safe-repository-access.ts';
import { expect, spyOn } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { cleanInitializationResult } from '../../bin/clean-init.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  pendingPath,
  HISTORY_ROOT,
  CLEAN_INIT_FAULT_CASE_TIMEOUT_MS,
  cleanInitializationOperationEnvelopeSchema,
  cleanInitializationCompleteResultSchema,
  cleanInitializationRetiredResultSchema,
  parseCleanInitializationOperationJson,
  cleanInitializationOperationEnvelope,
  cleanInitializationCompleteResult,
  cleanInitializationRetiredResult,
  retainCleanInitFixture,
  makeFixture,
  readFence,
} from './consumer-clean-initialization-support.ts';

export async function recoverLostAcknowledgements() {
  const startedAt = performance.now();
  const budgetMs = CLEAN_INIT_FAULT_CASE_TIMEOUT_MS;

  const assertBudget = (label: string) => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error(`Clean-init injected-fault case exceeded ${budgetMs}ms during ${label}`);
  };

  let fixtureRoot: string | undefined;
  let failed = false;
  let failure: unknown;
  const injected = new Set<string>();
  let faultStage: 'archive' | 'archive-before' | 'initializer' | 'retire' | null = null;
  let restore: (() => void) | undefined;

  try {
    const fixture = await makeFixture('clean-init-injected-fault-', (root) => {
      fixtureRoot = root;
      retainCleanInitFixture(root);
      assertBudget('fixture allocation');
    });

    assertBudget('fixture setup');
    const previousOperationId = '00000000-0000-4000-8000-000000000000';
    const previousArchive = path.join(fixture.root, HISTORY_ROOT, previousOperationId, 'payload', 'prior.txt');
    const previousArchiveBytes = Buffer.from('previous operation archive bytes\n', 'utf8');
    mkdirSync(path.dirname(previousArchive), { recursive: true });
    writeFileSync(previousArchive, previousArchiveBytes, { flag: 'wx' });
    const previousReceipt = Buffer.from('retained initialization receipt bytes\n', 'utf8');
    writeFileSync(path.join(fixture.root, '.agent/runtime-initialization.v1.json'), previousReceipt, { flag: 'wx' });
    const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;

    const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
      const nativeAccess = originalRequire(root);

      if (path.resolve(root) !== path.resolve(fixture.root)) return nativeAccess;
      const nativeMove = nativeAccess.moveNoReplaceAsync;
      const nativePrepare = nativeAccess.prepareExclusiveCreation;

      return {
        ...nativeAccess,
        moveNoReplaceAsync: async (source, target, expectedHash, label) => {
          if (faultStage === 'archive-before' && label === 'clean initialization file archive') {
            faultStage = null;
            injected.add('archive-before');
            throw new Error('injected failure before native archive move');
          }

          const result = await nativeMove.call(nativeAccess, source, target, expectedHash, label);

          if (
            (faultStage === 'archive' && label === 'clean initialization file archive') ||
            (faultStage === 'retire' && label === 'retire completed clean initialization metadata')
          ) {
            const stage = faultStage;
            faultStage = null;
            injected.add(stage);
            throw new Error(`injected lost acknowledgement after real ${stage} move`);
          }

          return result;
        },
        prepareExclusiveCreation: async () => {
          const creator = await nativePrepare.call(nativeAccess);

          return {
            ...creator,
            writeExclusive: async (target, contents, label) => {
              await creator.writeExclusive(target, contents, label);

              if (faultStage === 'initializer' && target === '.agent/runtime-initialization.pending.v1.json') {
                faultStage = null;
                injected.add('initializer');
                throw new Error('injected lost acknowledgement after real initializer pending write');
              }
            },
          };
        },
      };
    });

    restore = () => accessSpy.mockRestore();

    const executorModel = 'gpt-6.2-sol';

    const planOptions = [
      '--project-root',
      fixture.root,
      '--repository',
      fixture.request.repository,
      '--project',
      fixture.request.projectMappings[0]!,
      '--executor-model',
      executorModel,
    ];

    const plan = cleanInitializationOperationEnvelope(
      cleanInitializationOperationEnvelopeSchema.parse(await cleanInitializationResult(['plan', ...planOptions])),
    );

    assertBudget('public plan');
    expect(plan.operation.operation_id).not.toBe(previousOperationId);
    expect(readFileSync(previousArchive)).toEqual(previousArchiveBytes);
    expect(plan.operation.moves.map((move) => move.source)).toEqual([
      '.agent/runtime-initialization.v1.json',
      'agent-runtime.config.v1.yaml',
    ]);
    faultStage = 'archive';

    const applyArgs = [
      'apply',
      ...planOptions,
      '--operation-id',
      plan.operation.operation_id,
      '--approve-plan',
      plan.operation.binding,
    ];

    await Promise.resolve(expect(cleanInitializationResult(applyArgs)).rejects.toThrow('lost acknowledgement'));
    assertBudget('archive fault');
    expect(injected.has('archive')).toBe(true);
    let pending = readFileSync(path.join(fixture.root, pendingPath));
    let pendingOperation = parseCleanInitializationOperationJson(pending.toString('utf8'));
    expect(pendingOperation.phase).toBe('archiving');
    const moved = pendingOperation.moves.find((entry) => entry.state === 'issued');
    expect(moved).toBeDefined();

    if (!moved) throw new Error('lost archive acknowledgement had no issued move');
    expect(existsSync(path.join(fixture.root, moved.source))).toBe(false);
    expect(existsSync(path.join(fixture.root, moved.target))).toBe(true);

    const exactFence = await readFence(
      fixture.root,
      fixture.hostRelative,
      fixture.workspaceId,
      plan.operation.operation_id,
      pending,
    );

    expect(exactFence?.status).toBe('held');
    let hash = createHash('sha256').update(pending).digest('hex');
    expect(await cleanInitializationResult(['inspect', '--project-root', fixture.root])).toEqual({
      status: 'needs_reconciliation',
      operation: pendingOperation,
      plan_binding: plan.operation.binding,
      expectedState: { pending_sha256: hash },
    });
    assertBudget('archiving inspection');
    await Promise.resolve(
      expect(
        cleanInitializationResult([
          'retire',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          hash,
        ]),
      ).rejects.toThrow(),
    );
    await Promise.resolve(
      expect(
        cleanInitializationResult([
          'resume',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          '0'.repeat(64),
        ]),
      ).rejects.toThrow(),
    );
    await Promise.resolve(
      expect(
        cleanInitializationResult([
          'resume',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          'f'.repeat(64),
          '--pending-sha256',
          hash,
        ]),
      ).rejects.toThrow(),
    );
    expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pending);
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, plan.operation.operation_id, pending),
    ).toEqual(exactFence);
    assertBudget('stale and nonterminal refusals');

    const firstArchivedBytes = readFileSync(path.join(fixture.root, moved.target));
    expect(firstArchivedBytes).toEqual(previousReceipt);
    const secondSourceBytes = readFileSync(path.join(fixture.root, 'agent-runtime.config.v1.yaml'));
    faultStage = 'archive-before';
    await Promise.resolve(
      expect(
        cleanInitializationResult([
          'resume',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          hash,
        ]),
      ).rejects.toThrow('injected failure before native archive move'),
    );
    assertBudget('second archive fault');
    expect(injected.has('archive-before')).toBe(true);
    pending = readFileSync(path.join(fixture.root, pendingPath));
    pendingOperation = parseCleanInitializationOperationJson(pending.toString('utf8'));
    expect(pendingOperation.phase).toBe('archiving');
    expect(pendingOperation.operation_id).toBe(plan.operation.operation_id);
    expect(pendingOperation.binding).toBe(plan.operation.binding);
    expect(pendingOperation.moves.find((entry) => entry.source === moved.source)?.state).toBe('completed');
    const secondMove = pendingOperation.moves.find((entry) => entry.state === 'issued');
    expect(secondMove).toBeDefined();

    if (!secondMove) throw new Error('second lost acknowledgement had no issued move');
    expect(secondMove.source).not.toBe(moved.source);
    expect(secondMove.source).toBe('agent-runtime.config.v1.yaml');
    expect(existsSync(path.join(fixture.root, moved.source))).toBe(false);
    expect(readFileSync(path.join(fixture.root, moved.target))).toEqual(firstArchivedBytes);
    expect(readFileSync(path.join(fixture.root, secondMove.source))).toEqual(secondSourceBytes);
    expect(existsSync(path.join(fixture.root, secondMove.target))).toBe(false);
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, plan.operation.operation_id, pending),
    ).toEqual(exactFence);
    hash = createHash('sha256').update(pending).digest('hex');

    injected.delete('archive');
    faultStage = 'archive';
    await Promise.resolve(
      expect(
        cleanInitializationResult([
          'resume',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          hash,
        ]),
      ).rejects.toThrow('injected lost acknowledgement after real archive move'),
    );
    assertBudget('second archive lost acknowledgement');
    expect(injected.has('archive')).toBe(true);
    pending = readFileSync(path.join(fixture.root, pendingPath));
    pendingOperation = parseCleanInitializationOperationJson(pending.toString('utf8'));
    expect(pendingOperation.phase).toBe('archiving');
    expect(pendingOperation.operation_id).toBe(plan.operation.operation_id);
    expect(pendingOperation.binding).toBe(plan.operation.binding);
    expect(pendingOperation.moves.find((entry) => entry.source === secondMove.source)?.state).toBe('issued');
    expect(existsSync(path.join(fixture.root, secondMove.source))).toBe(false);
    expect(readFileSync(path.join(fixture.root, secondMove.target))).toEqual(secondSourceBytes);
    expect(readFileSync(path.join(fixture.root, moved.target))).toEqual(firstArchivedBytes);
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, plan.operation.operation_id, pending),
    ).toEqual(exactFence);
    hash = createHash('sha256').update(pending).digest('hex');

    faultStage = 'initializer';
    await Promise.resolve(
      expect(
        cleanInitializationResult([
          'resume',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          hash,
        ]),
      ).rejects.toThrow('lost acknowledgement'),
    );
    assertBudget('initializer fault');
    expect(injected.has('initializer')).toBe(true);
    expect(existsSync(path.join(fixture.root, secondMove.source))).toBe(false);
    expect(readFileSync(path.join(fixture.root, secondMove.target))).toEqual(secondSourceBytes);
    expect(existsSync(path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json'))).toBe(true);
    pending = readFileSync(path.join(fixture.root, pendingPath));
    pendingOperation = parseCleanInitializationOperationJson(pending.toString('utf8'));
    expect(pendingOperation.phase).toBe('initializing');
    expect(pendingOperation.prepared).not.toBeNull();
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, plan.operation.operation_id, pending),
    ).toMatchObject({ status: 'held' });

    const heldBeforeIdentityDrift = await readFence(
      fixture.root,
      fixture.hostRelative,
      fixture.workspaceId,
      plan.operation.operation_id,
      pending,
    );

    const project = path.join(fixture.root, 'packages/agent');
    const retainedProject = project + '-identity-drift-retained';
    expect(existsSync(retainedProject)).toBe(false);
    const originalProject = lstatSync(project, { bigint: true });
    let replacement: BigIntStats | undefined;
    let movedProject = false;
    let finishCalls = 0;
    let releaseError: unknown;
    let observedTerminal: Buffer<ArrayBuffer> | undefined;
    let observedConfig: Buffer<ArrayBuffer> | undefined;
    let observedReceipt: Buffer<ArrayBuffer> | undefined;
    let terminalBytes: Buffer<ArrayBuffer> | undefined;
    const nativeFinish = initializationCore.finishPreparedInitializationUnderAdmission;

    const finishSpy = spyOn(initializationCore, 'finishPreparedInitializationUnderAdmission').mockImplementation(
      async (...args) => {
        finishCalls += 1;
        const result = await nativeFinish(...args);

        if (finishCalls === 1) {
          renameSync(project, retainedProject);
          movedProject = true;
          mkdirSync(project);
          replacement = lstatSync(project, { bigint: true });
          expect([replacement.dev, replacement.ino]).not.toEqual([originalProject.dev, originalProject.ino]);
        }

        return result;
      },
    );

    const identityReleaseSpy = spyOn(HostStateStore.prototype, 'releaseMaintenanceFence');
    const nativeRelease = identityReleaseSpy.getMockImplementation();

    if (!nativeRelease) {
      const error = new Error('Maintenance release spy did not capture the original implementation');
      completeOwnedCleanup(
        [
          () => {
            identityReleaseSpy.mockRestore();
          },
          () => {
            finishSpy.mockRestore();
          },
        ],
        { error },
      );
      throw error;
    }

    identityReleaseSpy.mockImplementationOnce(async function (this: HostStateStore, receipt) {
      observedTerminal = readFileSync(path.join(fixture.root, pendingPath));
      observedConfig = readFileSync(fixture.configPath);
      observedReceipt = readFileSync(path.join(fixture.root, '.agent/runtime-initialization.v1.json'));

      try {
        return await nativeRelease.call(this, receipt);
      } catch (error) {
        releaseError = error;
        throw error;
      }
    });

    let identityFailure: { error: unknown } | undefined;

    try {
      await Promise.resolve(
        expect(
          cleanInitializationResult([
            'resume',
            '--project-root',
            fixture.root,
            '--operation-id',
            plan.operation.operation_id,
            '--approve-plan',
            plan.operation.binding,
            '--pending-sha256',
            createHash('sha256').update(pending).digest('hex'),
          ]),
        ).rejects.toThrow('release result is not exact'),
      );
      expect(finishCalls).toBe(1);

      if (!(releaseError instanceof Error)) throw new Error('release error was not an Error instance');
      expect(releaseError.message).toContain('trusted maintenance closure verification failed');
      terminalBytes = observedTerminal;
      const configBytes = observedConfig;
      const receiptBytes = observedReceipt;

      if (!terminalBytes || !configBytes || !receiptBytes)
        throw new Error('release boundary did not capture terminal, config and receipt bytes');
      expect(parseCleanInitializationOperationJson(terminalBytes.toString('utf8')).phase).toBe('complete');
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(terminalBytes);
      expect(readFileSync(fixture.configPath)).toEqual(configBytes);
      expect(readFileSync(path.join(fixture.root, '.agent/runtime-initialization.v1.json'))).toEqual(receiptBytes);
      expect(readFileSync(path.join(fixture.root, moved.target))).toEqual(firstArchivedBytes);
      expect(readFileSync(path.join(fixture.root, secondMove.target))).toEqual(secondSourceBytes);
    } catch (error) {
      identityFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            identityReleaseSpy.mockRestore();
          },
          () => {
            finishSpy.mockRestore();
          },
          () => {
            if (!movedProject) return;

            if (!replacement) throw new Error('Replacement identity is unknown; refusing restoration');
            const current = lstatSync(project, { bigint: true });

            if (!current.isDirectory() || current.dev !== replacement.dev || current.ino !== replacement.ino)
              throw new Error('Replacement identity changed; refusing restoration');
            const retained = lstatSync(retainedProject, { bigint: true });

            if (!retained.isDirectory() || retained.dev !== originalProject.dev || retained.ino !== originalProject.ino)
              throw new Error('Retained project identity changed; refusing restoration');
            rmdirSync(project);
            renameSync(retainedProject, project);
            const restored = lstatSync(project, { bigint: true });
            expect([restored.dev, restored.ino]).toEqual([originalProject.dev, originalProject.ino]);
          },
        ],
        identityFailure,
      );
    }

    assertBudget('project identity drift and restoration');
    pending = readFileSync(path.join(fixture.root, pendingPath));

    if (!terminalBytes) throw new Error('release boundary did not retain terminal bytes');
    expect(pending).toEqual(terminalBytes);
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, plan.operation.operation_id, pending),
    ).toEqual(heldBeforeIdentityDrift);

    const releaseSpy = spyOn(HostStateStore.prototype, 'releaseMaintenanceFence').mockImplementationOnce(
      async function (this: HostStateStore, receipt) {
        const file = path.join(fixture.root, pendingPath);
        const before = readFileSync(file);
        const completed = parseCleanInitializationOperationJson(before.toString('utf8'));
        expect(completed.phase).toBe('complete');
        const drift = Buffer.concat([before, Buffer.from('\n')]);
        expect(JSON.parse(drift.toString('utf8'))).toEqual(JSON.parse(before.toString('utf8')));
        writeFileSync(file, drift);
        let primary: { error: unknown } | undefined;

        try {
          await Promise.resolve(
            expect(nativeRelease.call(this, receipt)).rejects.toThrow(
              'trusted maintenance closure verification failed',
            ),
          );
          injected.add('terminal-drift');
        } catch (error) {
          primary = { error };
          throw error;
        } finally {
          completeOwnedCleanup(
            [
              () => {
                if (!readFileSync(file).equals(drift)) throw new Error('Pending drift changed; refusing restoration');
                writeFileSync(file, before);
                expect(readFileSync(file).equals(before)).toBe(true);
              },
            ],
            primary,
          );
        }

        injected.add('release');
        throw new Error('injected failure before native Host fence release');
      },
    );

    const restoreAccess = restore;
    restore = () => {
      releaseSpy.mockRestore();
      restoreAccess?.();
    };

    const initializingResume = [
      'resume',
      '--project-root',
      fixture.root,
      '--operation-id',
      plan.operation.operation_id,
      '--approve-plan',
      plan.operation.binding,
      '--pending-sha256',
      createHash('sha256').update(pending).digest('hex'),
    ];

    await Promise.resolve(
      expect(cleanInitializationResult(initializingResume)).rejects.toThrow('release result is not exact'),
    );
    assertBudget('held terminal fence');
    expect(injected.has('terminal-drift')).toBe(true);
    expect(injected.has('release')).toBe(true);
    const terminalPending = readFileSync(path.join(fixture.root, pendingPath));
    const terminal = parseCleanInitializationOperationJson(terminalPending.toString('utf8'));
    expect(terminal.phase).toBe('complete');

    const heldFence = await readFence(
      fixture.root,
      fixture.hostRelative,
      fixture.workspaceId,
      plan.operation.operation_id,
      terminalPending,
    );

    expect(heldFence?.status).toBe('held');
    const terminalHash = createHash('sha256').update(terminalPending).digest('hex');
    expect(await cleanInitializationResult(['inspect', '--project-root', fixture.root])).toEqual({
      status: 'needs_reconciliation',
      operation: terminal,
      plan_binding: plan.operation.binding,
      expectedState: { pending_sha256: terminalHash },
    });
    expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(terminalPending);
    expect(
      await readFence(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        plan.operation.operation_id,
        terminalPending,
      ),
    ).toEqual(heldFence);

    const resumed = cleanInitializationCompleteResult(
      cleanInitializationCompleteResultSchema.parse(
        await cleanInitializationResult([
          'resume',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          terminalHash,
        ]),
      ),
    );

    assertBudget('witnessed resume and terminal release');
    expect(resumed.status).toBe('complete');
    expect(resumed.operation.phase).toBe('complete');
    expect(
      await readFence(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        plan.operation.operation_id,
        readFileSync(path.join(fixture.root, pendingPath)),
      ),
    ).toMatchObject({ status: 'released' });

    faultStage = 'retire';
    await Promise.resolve(
      expect(
        cleanInitializationResult([
          'retire',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          resumed.expectedState.pending_sha256,
        ]),
      ).rejects.toThrow('lost acknowledgement'),
    );
    assertBudget('retirement fault');
    expect(injected.has('retire')).toBe(true);
    expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);
    const metadata = path.join(fixture.root, HISTORY_ROOT, plan.operation.operation_id, 'operation.v2.json');
    expect(existsSync(metadata)).toBe(true);

    const retired = cleanInitializationRetiredResult(
      cleanInitializationRetiredResultSchema.parse(
        await cleanInitializationResult([
          'retire',
          '--project-root',
          fixture.root,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--pending-sha256',
          resumed.expectedState.pending_sha256,
        ]),
      ),
    );

    expect(retired.status).toBe('retired');
    expect(JSON.parse(readFileSync(metadata, 'utf8'))).toEqual(retired.operation);

    const exactRetry = await cleanInitializationResult([
      'retire',
      '--project-root',
      fixture.root,
      '--operation-id',
      plan.operation.operation_id,
      '--approve-plan',
      plan.operation.binding,
      '--pending-sha256',
      resumed.expectedState.pending_sha256,
    ]);

    expect(exactRetry).toEqual(retired);
    expect(readFileSync(previousArchive)).toEqual(previousArchiveBytes);
    expect(loadRuntimeConfig(fixture.root).agents.profiles.executor?.model).toBe(executorModel);
    assertBudget('exact retired metadata retry');
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    restore?.();

    if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
  }

  try {
    assertBudget('owned wrapper restoration and retained-root recording');
  } catch (budgetError) {
    if (failed)
      throw new AggregateError([failure, budgetError], 'C3 fault body and full-case budget failed', {
        cause: budgetError,
      });
    throw budgetError;
  }

  if (failed) throw failure;
}
