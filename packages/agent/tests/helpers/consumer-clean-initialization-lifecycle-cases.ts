import path from 'node:path';
import * as safeRepositoryAccess from '../../src/config/safe-repository-access.ts';
import * as workspaceIdentity from '../../src/workspace-identity.ts';
import { expect, spyOn } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import { z } from 'zod';
import { cleanInitializationResult } from '../../bin/clean-init.ts';
import { loadRuntimeConfig, parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import { validateRuntimeInitializationReceipt } from '../../src/config/runtime-initialization-receipt-validation.ts';
import {
  pendingPath,
  HISTORY_ROOT,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  cleanInitializationOperationEnvelopeSchema,
  cleanInitializationCompleteResultSchema,
  cleanInitializationRetiredResultSchema,
  parseCleanInitializationOperationJson,
  cleanInitializationOperationEnvelope,
  cleanInitializationCompleteResult,
  cleanInitializationRetiredResult,
  retainCleanInitFixture,
  makeFixture,
  deriveWorkspaceId,
} from './consumer-clean-initialization-support.ts';

export async function applyAndRetirePreservesProtectedFiles() {
  const startedAt = performance.now();
  const budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error(`Clean-init apply/retire exceeded full-case ${budgetMs}ms`);
  };

  let fixtureRoot: string | undefined;
  let bodyFailed = false;
  let failure: unknown;

  try {
    const fixture = await makeFixture('clean-init-apply-retire-', (root) => {
      fixtureRoot = root;
      retainCleanInitFixture(root);
      assertBudget();
    });

    assertBudget();

    const protectedFiles = [
      'AGENTS.md',
      'AGENT.sidecar.md',
      'docs/agent-instructions/documentation-policy.v1.json',
      'packages/agent/src/preserved.ts',
      '.agent/work/preserved.json',
    ];

    mkdirSync(path.join(fixture.root, '.agent/work'), { recursive: true });

    for (const relative of protectedFiles.filter(
      (entry) => entry.endsWith('preserved.ts') || entry.endsWith('preserved.json'),
    ))
      writeFileSync(path.join(fixture.root, relative), 'protected fixture bytes\n');

    const protectedBefore = protectedFiles.map(
      (relative) => [relative, readFileSync(path.join(fixture.root, relative))] as const,
    );

    const originalConfig = readFileSync(fixture.configPath);
    const rootArgs = ['--project-root', fixture.root];

    const setupArgs = [
      ...rootArgs,
      '--repository',
      fixture.request.repository,
      '--project',
      fixture.request.projectMappings[0]!,
    ];

    const plan = cleanInitializationOperationEnvelope(
      cleanInitializationOperationEnvelopeSchema.parse(await cleanInitializationResult(['plan', ...setupArgs])),
    );

    if (process.env.VIDA_CLEAN_INIT_PHASE_TIMING === '1')
      console.error(
        'C3 clean-init case phase',
        JSON.stringify({
          phase: 'public-plan-complete',
          elapsed_ms: Number((performance.now() - startedAt).toFixed(2)),
        }),
      );
    assertBudget();
    const operationArgs = ['--operation-id', plan.operation.operation_id, '--approve-plan', plan.operation.binding];

    const applied = cleanInitializationCompleteResult(
      cleanInitializationCompleteResultSchema.parse(
        await cleanInitializationResult(['apply', ...setupArgs, ...operationArgs]),
      ),
    );

    if (process.env.VIDA_CLEAN_INIT_PHASE_TIMING === '1')
      console.error(
        'C3 clean-init case phase',
        JSON.stringify({
          phase: 'public-apply-complete',
          elapsed_ms: Number((performance.now() - startedAt).toFixed(2)),
        }),
      );
    assertBudget();
    expect(applied.status).toBe('complete');
    expect(applied.operation.phase).toBe('complete');
    expect(applied.operation.initialization).toBe('completed');
    const pending = path.join(fixture.root, pendingPath);
    const pendingBytes = readFileSync(pending);
    const pendingSha = createHash('sha256').update(pendingBytes).digest('hex');
    expect(applied.expectedState.pending_sha256).toBe(pendingSha);
    const archiveConfig = path.posix.join(applied.operation.archive_root, 'agent-runtime.config.v1.yaml');
    const payloadConfig = path.join(fixture.root, archiveConfig);
    const receipt = path.join(fixture.root, '.agent/runtime-initialization.v1.json');
    const receiptBefore = readFileSync(receipt);
    const metadata = path.join(fixture.root, HISTORY_ROOT, plan.operation.operation_id, 'operation.v2.json');

    const completedFiles = [
      [pending, pendingBytes],
      [fixture.configPath, readFileSync(fixture.configPath)],
      [payloadConfig, originalConfig],
    ] as const;

    const expectUnchanged = (receiptBytes = receiptBefore) => {
      for (const [file, bytes] of completedFiles) expect(readFileSync(file)).toEqual(bytes);
      expect(readFileSync(receipt)).toEqual(receiptBytes);
      expect(existsSync(metadata)).toBe(false);
    };

    const inspect = ['inspect', ...rootArgs];
    const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;
    let archivedConfigReads = 0;

    const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
      const access = originalRequire(root);
      const capture = access.readVerifiedCaptureBytes;

      if (root !== fixture.root || !capture) return access;

      return {
        ...access,
        readVerifiedCaptureBytes(relative, subject, limit) {
          if (relative === archiveConfig) archivedConfigReads++;

          return capture.call(access, relative, subject, limit);
        },
      };
    });

    try {
      expect(await cleanInitializationResult(inspect)).toEqual(applied);
      expect(archivedConfigReads).toBe(1);

      const driftedPending = Buffer.concat([pendingBytes, Buffer.from('\n')]);
      let pendingChanged = false;

      const workspaceSpy = spyOn(workspaceIdentity, 'deriveWorkspaceId').mockImplementation((repository, root) => {
        const workspace = deriveWorkspaceId(repository, root);

        if (root === fixture.root && !pendingChanged) {
          writeFileSync(pending, driftedPending);
          pendingChanged = true;
        }

        return workspace;
      });

      try {
        await Promise.resolve(
          expect(cleanInitializationResult(inspect)).rejects.toThrow('exact pending bytes changed'),
        );
      } finally {
        workspaceSpy.mockRestore();
      }

      expect(pendingChanged).toBe(true);
      expect(readFileSync(pending)).toEqual(driftedPending);
      expect(archivedConfigReads).toBe(1);
      writeFileSync(pending, pendingBytes);
    } finally {
      accessSpy.mockRestore();
    }

    expectUnchanged();
    assertBudget();

    const completedArgs = [...rootArgs, ...operationArgs, '--pending-sha256'];
    const resume = ['resume', ...completedArgs];
    await Promise.resolve(
      expect(cleanInitializationResult([...resume, '0'.repeat(64)])).rejects.toThrow(
        'resume pending-byte CAS is stale',
      ),
    );
    expectUnchanged();
    assertBudget();

    const driftedReceipt = Buffer.concat([receiptBefore, Buffer.from('\n')]);
    writeFileSync(receipt, driftedReceipt);

    try {
      await Promise.resolve(
        expect(cleanInitializationResult([...resume, pendingSha])).rejects.toThrow(
          'Prepared initialization receipt differs',
        ),
      );
      expectUnchanged(driftedReceipt);
    } finally {
      writeFileSync(receipt, receiptBefore);
    }

    assertBudget();

    expect(await cleanInitializationResult([...resume, pendingSha])).toEqual(applied);
    expectUnchanged();
    assertBudget();

    const retired = cleanInitializationRetiredResult(
      cleanInitializationRetiredResultSchema.parse(
        await cleanInitializationResult(['retire', ...completedArgs, pendingSha]),
      ),
    );

    if (process.env.VIDA_CLEAN_INIT_PHASE_TIMING === '1')
      console.error(
        'C3 clean-init case phase',
        JSON.stringify({
          phase: 'public-retire-complete',
          elapsed_ms: Number((performance.now() - startedAt).toFixed(2)),
        }),
      );
    expect(retired.status).toBe('retired');
    expect(existsSync(pending)).toBe(false);
    const retiredBytes = readFileSync(metadata);
    expect(retiredBytes).toEqual(pendingBytes);
    expect(JSON.parse(retiredBytes.toString('utf8'))).toEqual(retired.operation);
    expect(readFileSync(payloadConfig)).toEqual(originalConfig);

    for (const [relative, bytes] of protectedBefore)
      expect(readFileSync(path.join(fixture.root, relative))).toEqual(bytes);
    expect(
      z.object({ status: z.literal('absent') }).parse(await cleanInitializationResult(['inspect', ...rootArgs])).status,
    ).toBe('absent');
    assertBudget();
  } catch (error) {
    bodyFailed = true;
    failure = error;
  } finally {
    if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
  }

  try {
    assertBudget();
  } catch (budgetError) {
    if (bodyFailed)
      throw new AggregateError([failure, budgetError], 'Clean-init behavior and full-case budget failed', {
        cause: budgetError,
      });
    throw budgetError;
  }

  if (bodyFailed) throw failure;
}

export async function applyWitnessAndRetireExecutorModel() {
  const startedAt = performance.now();
  const budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS;

  const assertBudget = (label: string) => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error(`Executor-model apply exceeded ${budgetMs}ms at ${label}`);
  };

  let fixtureRoot: string | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const fixture = await makeFixture('clean-init-executor-model-apply-', (root) => {
      fixtureRoot = root;
      retainCleanInitFixture(root);
      assertBudget('fixture allocation');
    });

    assertBudget('fixture setup');

    const config = parseRuntimeConfigYaml(readFileSync(fixture.configPath, 'utf8'));
    const firstProvider = config.integrations.providers[0];
    const firstProject = config.projects[0];

    if (!firstProvider || !firstProject) throw new Error('executor-model fixture lacks its provider or project');

    const archivedConfig = {
      ...config,
      integrations: {
        ...config.integrations,
        providers: [
          { ...firstProvider, id: 'local-fixture-archived', namespace: 'fixture-namespace' },
          ...config.integrations.providers.slice(1),
        ],
      },
      projects: [
        { ...firstProject, delivery_group: 'fixture-group', path_overrides: { tests_root: 'packages/agent/tests' } },
        ...config.projects.slice(1),
      ],
    };

    writeFileSync(fixture.configPath, stringify(archivedConfig));
    const model = 'swe-2-flash-medium';

    const plan = cleanInitializationOperationEnvelope(
      cleanInitializationOperationEnvelopeSchema.parse(
        await cleanInitializationResult([
          'plan',
          '--project-root',
          fixture.root,
          '--repository',
          fixture.request.repository,
          '--project',
          fixture.request.projectMappings[0]!,
          '--executor-model',
          model,
        ]),
      ),
    );

    assertBudget('plan');
    expect(plan.operation.request.executorModel).toBe(model);

    const applied = cleanInitializationCompleteResult(
      cleanInitializationCompleteResultSchema.parse(
        await cleanInitializationResult([
          'apply',
          '--project-root',
          fixture.root,
          '--repository',
          fixture.request.repository,
          '--project',
          fixture.request.projectMappings[0]!,
          '--operation-id',
          plan.operation.operation_id,
          '--approve-plan',
          plan.operation.binding,
          '--executor-model',
          model,
        ]),
      ),
    );

    assertBudget('apply');
    expect(applied.status).toBe('complete');
    expect(applied.operation.phase).toBe('complete');
    expect(applied.operation.request.executorModel).toBe(model);
    const rendered = loadRuntimeConfig(fixture.root);
    expect(rendered.agents.profiles['executor']?.model).toBe(model);
    expect(rendered.agents.profiles['architect']?.model).toBe('gpt-6-luna');
    expect(rendered.agents.profiles['researcher']?.model).toBe('gpt-6-luna');
    expect(rendered.integrations.providers).toEqual([
      {
        id: 'local-fixture-archived',
        provider: 'local',
        project_id: 'fixture',
        tenant_id: 'local',
        namespace: 'fixture-namespace',
      },
    ]);
    const renderedProject = rendered.projects.find((entry) => entry.project_id === 'fixture');
    expect(renderedProject?.delivery_group).toBe('fixture-group');
    expect(renderedProject?.path_overrides).toEqual({ tests_root: 'packages/agent/tests' });
    const receiptPath = path.join(fixture.root, '.agent/runtime-initialization.v1.json');
    expect(existsSync(receiptPath)).toBe(true);
    const receiptValue: unknown = JSON.parse(readFileSync(receiptPath, 'utf8'));

    const receipt = validateRuntimeInitializationReceipt(
      receiptValue,
      readFileSync(new URL('../../schemas/runtime-initialization.v1.schema.json', import.meta.url), 'utf8'),
    );

    expect(receipt.config_digest).toMatch(/^[a-f0-9]{64}$/u);

    const pending = parseCleanInitializationOperationJson(readFileSync(path.join(fixture.root, pendingPath), 'utf8'));

    expect(pending.request?.executorModel).toBe(model);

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
          applied.expectedState.pending_sha256,
        ]),
      ),
    );

    assertBudget('retire');
    expect(retired.status).toBe('retired');
    const retiredConfig = loadRuntimeConfig(fixture.root);
    expect(retiredConfig.agents.profiles['executor']?.model).toBe(model);
    expect(retiredConfig.integrations.providers).toEqual(rendered.integrations.providers);
    expect(retiredConfig.projects.find((entry) => entry.project_id === 'fixture')?.delivery_group).toBe(
      'fixture-group',
    );
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
  }

  if (failed) throw failure;
}
