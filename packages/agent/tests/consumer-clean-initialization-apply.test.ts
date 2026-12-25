import path from 'node:path';
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { captureConsumerCleanInitializationV2 } from '../bin/consumer-clean-initialization-capture.ts';
import { cleanInitializationResult } from '../bin/clean-init.ts';
import {
  pendingPath,
  HISTORY_ROOT,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  cleanInitializationOperationEnvelopeSchema,
  parseCleanInitializationOperationJson,
  cleanInitializationOperationEnvelope,
  retainCleanInitFixture,
  loadOperationOwner,
  makeFixture,
  finishFixture,
} from './helpers/consumer-clean-initialization-support.ts';
import {
  applyAndRetirePreservesProtectedFiles,
  applyWitnessAndRetireExecutorModel,
} from './helpers/consumer-clean-initialization-lifecycle-cases.ts';

test(
  'clean-init applies and retires only verified completed state while preserving protected files',
  applyAndRetirePreservesProtectedFiles,
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'clean-init journal binds executorModel only when present and refuses invalid grammar',
  async () => {
    const owner = await loadOperationOwner();
    expect(owner).not.toBeNull();

    if (!owner) return;
    const fixture = await makeFixture('clean-init-executor-model-journal-');
    let passed = false;

    try {
      const operationId = '00000000-0000-4000-8000-0000000000aa';
      const plain = captureConsumerCleanInitializationV2(fixture.request, operationId);
      expect(Object.hasOwn(plain.request, 'executorModel')).toBe(false);
      const model = 'swe-2-flash-medium';
      const selected = captureConsumerCleanInitializationV2({ ...fixture.request, executorModel: model }, operationId);
      expect(selected.request.executorModel).toBe(model);
      expect(selected.binding).not.toBe(plain.binding);
      expect(selected.operation_id).toBe(plain.operation_id);

      const resealed = parseCleanInitializationOperationJson(JSON.stringify(plain));

      expect(resealed.binding).toBe(plain.binding);
      expect(Object.hasOwn(resealed.request, 'executorModel')).toBe(false);
      const invalid = ['bad model', '-leading', 'a'.repeat(129), 'model/name?', ' spaced'];

      for (const executorModel of invalid) {
        expect(() => owner.planConsumerCleanInitialization({ ...fixture.request, executorModel })).toThrow();
        expect(() =>
          captureConsumerCleanInitializationV2({ ...fixture.request, executorModel }, operationId),
        ).toThrow();
      }

      const planned = owner.planConsumerCleanInitialization({ ...fixture.request, executorModel: model }, operationId);
      expect(planned.operation.request.executorModel).toBe(model);
      expect(planned.operation.binding).toBe(selected.binding);
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'clean-init apply refuses a missing or changed executor model before any effect',
  async () => {
    const startedAt = performance.now();
    const budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS;

    const assertBudget = () => {
      if (performance.now() - startedAt > budgetMs) throw new Error(`Executor-model refusal exceeded ${budgetMs}ms`);
    };

    let fixtureRoot: string | undefined;
    let failed = false;
    let failure: unknown;

    try {
      const fixture = await makeFixture('clean-init-executor-model-refusal-', (root) => {
        fixtureRoot = root;
        retainCleanInitFixture(root);
      });

      assertBudget();
      const configBefore = readFileSync(fixture.configPath);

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
            'swe-2-flash-medium',
          ]),
        ),
      );

      assertBudget();
      expect(plan.operation.request.executorModel).toBe('swe-2-flash-medium');

      const applyArgs = [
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
      ];

      await Promise.resolve(expect(cleanInitializationResult(applyArgs)).rejects.toThrow(/binding differs/u));
      assertBudget();
      await Promise.resolve(
        expect(cleanInitializationResult([...applyArgs, '--executor-model', 'other-model'])).rejects.toThrow(
          /binding differs/u,
        ),
      );
      assertBudget();
      expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);
      expect(readFileSync(fixture.configPath)).toEqual(configBefore);
      expect(existsSync(path.join(fixture.root, plan.operation.archive_root))).toBe(false);
      expect(existsSync(path.join(fixture.root, HISTORY_ROOT, plan.operation.operation_id))).toBe(false);
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
    }

    if (failed) throw failure;
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'clean-init applies, witnesses and retires the exact executor model target',
  applyWitnessAndRetireExecutorModel,
  CLEAN_INIT_CASE_TIMEOUT_MS,
);
