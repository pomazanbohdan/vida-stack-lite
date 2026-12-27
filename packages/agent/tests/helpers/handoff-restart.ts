import { expect, spyOn } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { openHostStateDatabase } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { makeFreshRepository } from './project-upgrade-fixture.ts';
import { expectReturned, rejectionReason } from './expect-rejection.ts';
import { withInitialSourceCleanup } from './initial-source-work-fixture.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import {
  openConfiguredMastraSessionLedger,
  openConfiguredSessionHandoffStore,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { writeControlledRuntimeInitializationReceipt } from './controlled-runtime-initialization-fixture.ts';
import {
  sessionResources,
  store,
  selection,
  context,
  stores,
  scratchPath,
  requiredPersistentSnapshot,
  actualFocusedValidatorRequests,
  mastraLedgers,
  workspaceId,
} from './handoff-fixture.ts';

const checkPropagateFailure = async () => {
  sessionResources.caseDeadline = performance.now() + 5_000;
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-prepare-failure-'));
  sessionResources.retainScratch = true;
  const active = store();
  const selected = selection('research', 'information_research');

  for (const cause of [undefined, 'native boundary failure', new Error('unrelated native failure')]) {
    const prepare = spyOn(active, 'prepare').mockImplementationOnce(() => {
      throw cause;
    });

    await withInitialSourceCleanup(
      async () => {
        expect(await rejectionReason(Promise.resolve().then(() => active.prepareOrResume(selected, context)))).toBe(
          cause,
        );
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(active.resume(context.work_id, context.attempt)).toBeNull();
      },
      () => prepare.mockRestore(),
      'Preparation fault boundary restoration',
    );
  }

  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  sessionResources.retainScratch = false;
};

const checkDenyDrift = async () => {
  sessionResources.scratch = await makeFreshRepository('session-config-drift-');
  sessionResources.retainScratch = true;
  writeControlledRuntimeInitializationReceipt(sessionResources.scratch, loadRuntimeConfig(sessionResources.scratch));
  const active = openConfiguredSessionHandoffStore(sessionResources.scratch);
  stores.push(active);

  const prepared = expectReturned(() =>
    active.prepare(selection('research', 'information_research', loadRuntimeConfig(scratchPath())), context),
  );

  const configPath = path.join(sessionResources.scratch, 'agent-runtime.config.v1.yaml');
  const originalConfig = await readFile(configPath, 'utf8');
  const changedConfig = originalConfig.replace(/^  work_root: \.agent\/work$/mu, '  work_root: .agent/work-drift');

  if (changedConfig === originalConfig) throw new Error('legacy fixture did not expose its declared work root');
  await writeFile(configPath, changedConfig);
  expect(() => active.issueWave(context.work_id, context.attempt, prepared.version)).toThrow(
    'session root configuration changed during attempt',
  );
  await writeFile(configPath, originalConfig);
  expect(expectReturned(() => active.resume(context.work_id, context.attempt))).toEqual(prepared);
  sessionResources.retainScratch = false;
};

const checkInsertWinner = async (kind: 'identical' | 'foreign-scope' | 'foreign-selection') => {
  sessionResources.caseDeadline = performance.now() + 5_000;
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-insert-race-'));
  sessionResources.retainScratch = true;

  const winner = store(),
    contender = store();

  const selected = selection('research', 'information_research');
  const winnerSelection = kind === 'foreign-selection' ? selection('task', 'task_execution') : selected;
  const winnerContext = kind === 'foreign-scope' ? { ...context, scope_digest: 'c'.repeat(64) } : context;
  const originalPrepare = contender.prepare.bind(contender);

  const barrier = spyOn(contender, 'prepare').mockImplementationOnce((requestedSelection, requestedContext) => {
    expectReturned(() => winner.prepare(winnerSelection, winnerContext));

    return originalPrepare(requestedSelection, requestedContext);
  });

  let failure: { error: unknown } | undefined;

  try {
    if (kind === 'identical') {
      const result = expectReturned(() => contender.prepareOrResume(selected, context));
      expect(result.created).toBe(false);
      expect(result.snapshot).toEqual(
        requiredPersistentSnapshot(expectReturned(() => winner.resume(context.work_id, context.attempt))),
      );
    } else {
      expect(() => contender.prepareOrResume(selected, context)).toThrow('differs from persisted binding');
    }

    expect(barrier).toHaveBeenCalledTimes(1);

    const winning = requiredPersistentSnapshot(expectReturned(() => winner.resume(context.work_id, context.attempt)));

    expect(winning.state.handoff.context).toEqual(winnerContext);
    expect(winning.state.handoff.selection).toEqual(winnerSelection);
    expect(expectReturned(() => contender.resume(context.work_id, context.attempt))).toEqual(winning);
    expect(winning.version.revision).toBe(1);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          barrier.mockRestore();
        },
      ],
      failure,
    );
  }

  sessionResources.retainScratch = false;
};

const checkLedgerDrift = async () => {
  sessionResources.caseDeadline = performance.now() + 5_000;
  sessionResources.scratch = await makeFreshRepository('mastra-config-drift-', {
    onRoot: (allocated) => {
      sessionResources.scratch = allocated;
      sessionResources.retainScratch = true;
    },
  });
  const localConfig = loadRuntimeConfig(sessionResources.scratch);
  writeControlledRuntimeInitializationReceipt(sessionResources.scratch, localConfig);
  const localWorkspaceId = deriveWorkspaceId(localConfig.repository.repository_id, sessionResources.scratch);

  const fixture = actualFocusedValidatorRequests('mastra-config-drift', {
    repositoryRoot: sessionResources.scratch,
    config: localConfig,
    workspaceId: localWorkspaceId,
  });

  const instance = expectReturned(() => openConfiguredMastraSessionLedger(scratchPath()));
  mastraLedgers.push(instance);

  const before = expectReturned(() =>
    instance.sync('mastra-config-drift', 1, fixture.runId, 'validate_focused', fixture.requests),
  );

  const database = instance.sessionProducerBinding().database;

  const row = () =>
    database
      .query(
        'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .get(localWorkspaceId, 'mastra-config-drift', 1);

  const originalRow = row();
  const configPath = path.join(sessionResources.scratch, 'agent-runtime.config.v1.yaml');
  const originalConfig = await readFile(configPath, 'utf8');
  const changedConfig = originalConfig.replace(/^  work_root: \.agent\/work$/mu, '  work_root: .agent/work-drift');

  if (changedConfig === originalConfig) throw new Error('Fixture work root replacement did not match');
  let failure: { error: unknown } | undefined;

  try {
    writeFileSync(configPath, changedConfig);
    expect(() => instance.issueWave('mastra-config-drift', 1, before.version)).toThrow(
      'Mastra session root configuration changed during attempt',
    );
    expect(row()).toEqual(originalRow);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          writeFileSync(configPath, originalConfig);
        },
      ],
      failure,
    );
  }

  expect(expectReturned(() => instance.resume('mastra-config-drift', 1))).toEqual(before);
  sessionResources.retainScratch = false;
};

const checkCurrentRows = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const active = store();
  const prepared = active.prepare(selection('research', 'information_research'), context);
  const old = { ...prepared.state, schema: 'PersistentSessionHandoffState/v0' };
  const tamper = openHostStateDatabase(scratchPath(), 'host.sqlite', workspaceId);

  try {
    tamper
      .query(
        'UPDATE agent_host_session_handoff SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .run(canonicalJson(old), canonicalJsonDigest(old), workspaceId, context.work_id, context.attempt);
  } finally {
    closeWorkspaceDatabaseWithAdmission(tamper);
  }

  expect(() => active.resume(context.work_id, context.attempt)).toThrow(/schema is invalid/);
};

export { checkPropagateFailure, checkDenyDrift, checkInsertWinner, checkLedgerDrift, checkCurrentRows };
