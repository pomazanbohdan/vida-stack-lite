import { writeControlledRuntimeInitializationReceipt } from './helpers/controlled-runtime-initialization-fixture.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.ts';
import path from 'node:path';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { captureConsumerCleanInitializationV2 } from '../bin/consumer-clean-initialization-capture.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.ts';
import { HostStateStore, openHostStateDatabase, type MaintenanceFenceBinding } from '../src/host-state.ts';
import {
  pendingPath,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  assertCleanInitCaseWithinBudget,
  retainCleanInitFixture,
  loadOperationOwner,
  makeFixture,
  assertPublicationRefusesPending,
  finishFixture,
} from './helpers/consumer-clean-initialization-support.ts';
import {
  reviewedPublicationBindsApproval,
  publicationRefusesGateOnlyWithoutHostDatabase,
} from './helpers/consumer-clean-initialization-publication-cases.ts';

test(
  'clean-init reviewed publication binds approval and reports pristine intent as planned',
  reviewedPublicationBindsApproval,
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'clean-init publication reuses the gate-only admission refusal for constructed .vida data',
  async () => {
    const startedAt = performance.now();
    const budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS;

    const assertBudget = () => {
      if (performance.now() - startedAt > budgetMs)
        throw new Error(`Constructed .vida refusal exceeded full-case ${budgetMs}ms`);
    };

    let fixtureRoot: string | undefined;
    let failed = false;
    let failure: unknown;

    try {
      const owner = await loadOperationOwner();
      assertBudget();

      const fixture = await makeFixture('clean-init-vida-refusal-', (root) => {
        fixtureRoot = root;
        retainCleanInitFixture(root);
        assertBudget();
      });

      assertBudget();
      const plan = owner.planConsumerCleanInitialization(fixture.request);
      expect(plan.operation.inventory.map((entry) => entry.path)).toContain('agent-runtime.config.v1.yaml');
      const activationPath = path.join(fixture.root, '.vida/activation.v1.json');
      mkdirSync(path.dirname(activationPath), { recursive: true });
      const marker = Buffer.from('{"constructed":"active .vida backend marker"}\n');
      writeFileSync(activationPath, marker, { flag: 'wx' });
      const hostBefore = readFileSync(path.join(fixture.root, fixture.hostRelative));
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
        ).rejects.toThrow('Project storage admission: VIDA product data already exists'),
      );
      assertBudget();
      expect(readFileSync(activationPath)).toEqual(marker);
      expect(readFileSync(path.join(fixture.root, fixture.hostRelative))).toEqual(hostBefore);
      expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);
      expect(existsSync(path.join(fixture.root, plan.operation.archive_root))).toBe(false);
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
        throw new AggregateError([failure, budgetError], 'Constructed .vida refusal and full-case budget failed', {
          cause: budgetError,
        });
      throw budgetError;
    }

    if (failed) throw failure;
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'clean-init publication refuses gate-only .vida without a Host database file',
  publicationRefusesGateOnlyWithoutHostDatabase,
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'publication refuses a v1 pending owner unchanged',
  async () =>
    assertPublicationRefusesPending(() => ({
      relative: pendingPath,
      bytes: Buffer.from(JSON.stringify({ schema: 'ConsumerCleanInitializationOperation/v1' })),
    })),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'publication refuses a v2 pending owner unchanged',
  async () =>
    assertPublicationRefusesPending((fixture) => ({
      relative: pendingPath,
      bytes: Buffer.from(JSON.stringify(captureConsumerCleanInitializationV2(fixture.request))),
    })),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'publication refuses a legacy runtime-initialization owner unchanged',
  async () => {
    const relative = '.agent/runtime-initialization.pending.v1.json';
    await assertPublicationRefusesPending(
      () => ({ relative, bytes: Buffer.from('{"schema":"RuntimeInitialization/v1"}') }),
      'Initialization receipt does not satisfy current v1 schema',
    );
    await assertPublicationRefusesPending(({ root }) => {
      const receipt = path.join(root, '.agent/runtime-initialization.v1.json');
      expect(existsSync(receipt)).toBe(false);
      writeControlledRuntimeInitializationReceipt(root, loadRuntimeConfig(root));
      const bytes = readFileSync(receipt);
      rmSync(receipt);

      return { relative, bytes };
    }, 'an initialization operation is already pending');
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'publication refuses an unknown pending owner unchanged',
  async () =>
    assertPublicationRefusesPending(() => ({ relative: pendingPath, bytes: Buffer.from('unknown pending owner\n') })),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'clean-init refuses pending publication while a profile operation holds Host maintenance',
  async () => {
    const startedAt = performance.now();
    const owner = await loadOperationOwner();

    const fixture = await makeFixture();
    let passed = false;

    try {
      const binding: MaintenanceFenceBinding = {
        schema: 'MaintenanceFenceBinding/v1',
        project_ids: ['fixture'],
        operation_id: 'profile-config-interrupted',
        manifest_digest: 'a'.repeat(64),
        request_digest: 'b'.repeat(64),
        bindings_digest: 'c'.repeat(64),
        closure_digest: 'd'.repeat(64),
        bundle_digest: 'e'.repeat(64),
      };

      const database = openHostStateDatabase(fixture.root, fixture.hostRelative, fixture.workspaceId);

      try {
        new HostStateStore(
          database,
          fixture.workspaceId,
          undefined,
          undefined,
          undefined,
          { principal: 'vida-agent-project-config-rebind', projectIds: binding.project_ids, verify: () => null },
          fixture.root,
        ).acquireMaintenanceFence(binding);
      } finally {
        closeWorkspaceDatabaseWithAdmission(database);
      }

      const plan = owner.planConsumerCleanInitialization(fixture.request);
      const configBefore = readFileSync(fixture.configPath);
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
        ).rejects.toThrow('Host maintenance fence is held'),
      );
      await Promise.resolve(
        expect(owner.publishConsumerCleanInitializationIntent(fixture.request)).rejects.toThrow(
          'Host maintenance fence is held',
        ),
      );
      expect(existsSync(path.join(fixture.root, pendingPath))).toBe(false);
      expect(existsSync(path.join(fixture.root, plan.operation.archive_root))).toBe(false);
      expect(readFileSync(fixture.configPath)).toEqual(configBefore);
      assertCleanInitCaseWithinBudget(startedAt, 'held Host fence publication refusal');
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);
