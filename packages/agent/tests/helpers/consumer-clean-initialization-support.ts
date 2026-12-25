import path from 'node:path';
import * as cleanInitializationAdmission from '../../src/config/clean-initialization-admission.ts';
import * as safeRepositoryAccess from '../../src/config/safe-repository-access.ts';
import * as workspaceIdentity from '../../src/workspace-identity.ts';
import { expect, spyOn } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import { z } from 'zod';
import { canonicalJsonImageWithNodeLimit, MAX_CANONICAL_NODES } from '../../src/contracts/canonical-json-core.ts';
import {
  validateCleanInitializationOperationV2,
  type ConsumerCleanInitializationOperationV2,
} from '../../bin/consumer-clean-initialization-v2.ts';
import {
  acquireStorageReadAdmission,
  closeWorkspaceDatabaseWithAdmission,
  openExistingWorkspaceDatabaseWithCleanInitializationIntent,
} from '../../src/config/storage-read-admission.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { HostStateStore, initializeHostDatabaseSchema, openHostStateDatabase } from '../../src/host-state.ts';
import { loadRuntimeConfig, parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import { makeFreshRepository } from './project-upgrade-fixture.ts';

export const { assertCleanInitializationHostAdmission } = cleanInitializationAdmission;
export const { deriveWorkspaceId } = workspaceIdentity;
export const pendingPath = '.agent/consumer-clean-initialization.pending.v1.json';
export const HISTORY_ROOT = '.agent/clean-initialization-history';

// Deadlines bound a hung case. They leave room for a full parallel gate on a loaded machine.
export const CLEAN_INIT_CASE_TIMEOUT_MS = 180_000;
export const CLEAN_INIT_FAULT_CASE_TIMEOUT_MS = 600_000;

export const cleanInitializationOperationEnvelopeSchema = z.object({ operation: z.unknown() });

export const cleanInitializationCompleteResultSchema = z.object({
  status: z.literal('complete'),
  operation: z.unknown(),
  plan_binding: z.string().regex(/^[a-f0-9]{64}$/u),
  expectedState: z.object({ pending_sha256: z.string().regex(/^[a-f0-9]{64}$/u) }),
});

export const cleanInitializationRetiredResultSchema = z.object({
  status: z.literal('retired'),
  operation: z.unknown(),
  archive_root: z.string().min(1),
});

export function parseCleanInitializationOperationJson(source: string): ConsumerCleanInitializationOperationV2 {
  const value: unknown = JSON.parse(source);

  return validateCleanInitializationOperationV2(value);
}

export function cleanInitializationOperationEnvelope(
  result: z.output<typeof cleanInitializationOperationEnvelopeSchema>,
) {
  return { operation: validateCleanInitializationOperationV2(result.operation) };
}

export function cleanInitializationCompleteResult(result: z.output<typeof cleanInitializationCompleteResultSchema>) {
  return { ...result, operation: validateCleanInitializationOperationV2(result.operation) };
}

export function cleanInitializationRetiredResult(result: z.output<typeof cleanInitializationRetiredResultSchema>) {
  return { ...result, operation: validateCleanInitializationOperationV2(result.operation) };
}

export function assertCleanInitCaseWithinBudget(
  startedAt: number,
  label: string,
  budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS,
): void {
  const elapsedMs = performance.now() - startedAt;

  if (elapsedMs > budgetMs) throw new Error(`${label} exceeded ${budgetMs}ms (${elapsedMs.toFixed(1)}ms)`);
}

export function retainCleanInitFixture(root: string): void {
  console.error('Retained clean-init native proof fixture: ' + root);
}

export async function loadOperationOwner() {
  try {
    return await import('../../bin/consumer-clean-initialization-operation.ts');
  } catch {
    return null;
  }
}

export async function makeFixture(
  prefix = 'clean-init-operation-',
  onRoot?: (root: string) => void,
  createHostDatabase = true,
) {
  const startedAt = performance.now();

  const reportPhase = (phase: string) => {
    if (process.env.VIDA_CLEAN_INIT_PHASE_TIMING === '1')
      console.error(
        'C3 clean-init fixture phase',
        JSON.stringify({ phase, elapsed_ms: Number((performance.now() - startedAt).toFixed(2)) }),
      );
  };

  const root = await makeFreshRepository(prefix, {
    includeLocalInstructions: false,
    onRoot: (createdRoot) => {
      console.error('Retained C3 clean-init fixture root at creation: ' + createdRoot);
      onRoot?.(createdRoot);
    },
  });

  reportPhase('repository-template-ready');
  const packageRoot = 'packages/agent';

  for (const directory of [
    `${packageRoot}/src`,
    `${packageRoot}/docs/agent-instructions`,
    `${packageRoot}/docs/requirements`,
    `${packageRoot}/tests`,
    `${packageRoot}/.planning/agent-flow/wiki-output`,
    `${packageRoot}/backlogs`,
  ])
    mkdirSync(path.join(root, directory), { recursive: true });
  copyFileSync(path.join(root, 'AGENT.sidecar.md'), path.join(root, packageRoot, 'AGENT.sidecar.md'));
  copyFileSync(
    path.join(root, 'docs/agent-instructions/documentation-policy.v1.json'),
    path.join(root, packageRoot, 'docs/agent-instructions/documentation-policy.v1.json'),
  );
  reportPhase('project-tree-ready');
  const configPath = path.join(root, 'agent-runtime.config.v1.yaml');

  const config = parseRuntimeConfigYaml(readFileSync(configPath, 'utf8'));

  const fixtureConfig = {
    ...config,
    repository: { ...config.repository, code_selectors: [`${packageRoot}/src/**`] },
    paths: {
      ...config.paths,
      defaults: {
        ...config.paths.defaults,
        project_root: packageRoot,
        code_root: `${packageRoot}/src`,
        documentation_root: `${packageRoot}/docs`,
        wiki_root: `${packageRoot}/docs`,
        wiki_path: `${packageRoot}/AGENT.sidecar.md`,
        wiki_output_root: `${packageRoot}/.planning/agent-flow/wiki-output`,
        documentation_policy_path: `${packageRoot}/docs/agent-instructions/documentation-policy.v1.json`,
        documentation_map_path: `${packageRoot}/AGENT.sidecar.md`,
        documentation_index_path: `${packageRoot}/AGENT.sidecar.md`,
        documentation_changelog_root: `${packageRoot}/docs`,
        documentation_evidence_root: '.agent/work',
        internal_root: `${packageRoot}/docs`,
        internal_requirements_root: `${packageRoot}/docs/requirements`,
        tests_root: `${packageRoot}/tests`,
        derived_output_root: `${packageRoot}/.planning/agent-flow`,
        ledger_root: `${packageRoot}/backlogs`,
      },
    },
    projects: config.projects.map((project, index) =>
      index === 0
        ? {
            ...project,
            project_root: packageRoot,
            documents: {
              root: `${packageRoot}/docs`,
              index: `${packageRoot}/AGENT.sidecar.md`,
              requirements: { root: `${packageRoot}/docs/requirements`, areas: {} },
              research: `${packageRoot}/docs/research`,
              decisions: `${packageRoot}/docs/decisions`,
            },
            work_items: {
              storage_root: `${packageRoot}/backlogs`,
              enabled_types: ['EPIC', 'FEATURE', 'PBI', 'STORY', 'BUG', 'TASK', 'RESEARCH'],
              hierarchy: { mode: 'any' },
            },
            code_selectors: [`${packageRoot}/src/**`],
          }
        : project,
    ),
  };

  writeFileSync(configPath, stringify(fixtureConfig));
  mkdirSync(path.join(root, '.agent'), { recursive: true });
  const current = loadRuntimeConfig(root);
  const workspaceId = deriveWorkspaceId(current.repository.repository_id, root);
  const hostRelative = sessionHandoffDatabaseRelativePath(current);

  if (createHostDatabase) {
    mkdirSync(path.dirname(path.join(root, hostRelative)), { recursive: true });
    const host = openHostStateDatabase(root, hostRelative, workspaceId);
    initializeHostDatabaseSchema(host);
    closeWorkspaceDatabaseWithAdmission(host);
  }

  reportPhase('runtime-config-and-host-ready');

  return {
    root,
    configPath,
    workspaceId,
    hostRelative,
    request: {
      projectRoot: root,
      repository: current.repository.repository_id,
      projectMappings: [`fixture=${packageRoot}`],
    },
  };
}

export async function assertPublicationRefusesPending(
  makePending: (fixture: Awaited<ReturnType<typeof makeFixture>>) => { relative: string; bytes: Buffer },
): Promise<void> {
  const owner = await loadOperationOwner();
  expect(owner).not.toBeNull();

  if (!owner) return;
  const fixture = await makeFixture();
  let passed = false;

  try {
    const { relative, bytes } = makePending(fixture);
    writeFileSync(path.join(fixture.root, relative), bytes, { flag: 'w' });
    await Promise.resolve(expect(owner.publishConsumerCleanInitializationIntent(fixture.request)).rejects.toThrow());
    expect(readFileSync(path.join(fixture.root, relative)).equals(bytes)).toBe(true);
    passed = true;
  } finally {
    await finishFixture(fixture.root, passed);
  }
}

export async function withPendingIntentHostDatabase<T>(
  root: string,
  relative: string,
  workspaceId: string,
  operationId: string,
  pendingBytes: Uint8Array,
  read: (database: ReturnType<typeof openHostStateDatabase>) => T | Promise<T>,
): Promise<T> {
  const expected = Buffer.from(pendingBytes);

  const assertPending = () => {
    const current = readFileSync(path.join(root, pendingPath));
    const operation = parseCleanInitializationOperationJson(current.toString('utf8'));

    if (
      !current.equals(expected) ||
      operation.schema !== 'ConsumerCleanInitializationOperation/v2' ||
      operation.root !== root ||
      operation.workspace_id !== workspaceId ||
      operation.operation_id !== operationId
    )
      throw new Error('clean initialization pending intent changed during fixture Host observation');
  };

  assertPending();
  const admission = acquireStorageReadAdmission(root, workspaceId, relative);

  const database = openExistingWorkspaceDatabaseWithCleanInitializationIntent(
    root,
    relative,
    admission,
    operationId,
    expected,
  );

  let readFailed = false;
  let readError: unknown;
  let result!: T;

  try {
    assertPending();
    result = await read(database);
  } catch (error) {
    readFailed = true;
    readError = error;
  }

  try {
    closeWorkspaceDatabaseWithAdmission(database);
  } catch (closeError) {
    if (readFailed)
      throw new AggregateError([readError, closeError], 'Host reader and owned close both failed', {
        cause: closeError,
      });
    throw closeError;
  }

  if (readFailed) throw readError;

  return result;
}

export async function readFence(
  root: string,
  relative: string,
  workspaceId: string,
  operationId: string,
  pendingBytes: Uint8Array,
) {
  return withPendingIntentHostDatabase(root, relative, workspaceId, operationId, pendingBytes, (database) =>
    new HostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root).readMaintenanceFence(),
  );
}

export function recoveryToken(operation: ConsumerCleanInitializationOperationV2): string {
  const domain = 'vida-agent:consumer-clean-initialization-v2:recovery-token:v1';

  const input = canonicalJsonImageWithNodeLimit(
    {
      domain,
      operation_id: operation.operation_id,
      immutable_binding: operation.binding,
      root_identity: operation.root_identity,
      workspace_id: operation.workspace_id,
    },
    0,
    MAX_CANONICAL_NODES,
  ).json;

  const hex = createHash('sha256')
    .update(domain + '\0')
    .update(input, 'utf8')
    .digest('hex')
    .slice(0, 32);

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function finishFixture(root: string, passed: boolean): Promise<void> {
  console.error(`${passed ? 'Retained completed' : 'Retained failed'} C3 clean-init fixture: ${root}`);
}

export async function assertInitialIntentDriftDenial(
  collection: 'inventory' | 'preserved',
  mutate: (
    fixture: Awaited<ReturnType<typeof makeFixture>>,
    entry: ConsumerCleanInitializationOperationV2['inventory'][number],
  ) => void,
  holdFence: boolean,
  inspectAfterDrift = false,
  checkMissingConfig = false,
  expectedDriftError?: string,
): Promise<void> {
  const startedAt = performance.now();
  let fixtureRoot: string | undefined;
  let bodyFailed = false;
  let bodyError: unknown;

  try {
    const owner = await loadOperationOwner();
    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift setup');
    expect(owner).not.toBeNull();

    if (!owner) throw new Error('Expected the clean-init operation owner');

    const fixture = await makeFixture(
      `clean-init-initial-drift-${collection}-${holdFence ? 'held' : 'unheld'}-`,
      (root) => {
        fixtureRoot = root;
        retainCleanInitFixture(root);
        assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift root creation');
      },
    );

    console.error(`Unit01 drift fixture: ${fixture.root}`);
    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift fixture');
    const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift publication');
    const pendingBefore = readFileSync(path.join(fixture.root, pendingPath));
    const inspection = owner.inspectConsumerCleanInitialization(fixture.root);
    expect(inspection.status).toBe('planned');
    const operation = inspection.operation;
    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift inspection');
    expect(operation).not.toBeNull();

    if (!operation) return;
    const entry = operation[collection][0];
    expect(entry).toBeDefined();

    if (!entry) return;

    if (holdFence) {
      await owner.withAcquiredConsumerCleanInitialization(
        { repositoryRoot: fixture.root, operationId },
        async () => undefined,
      );
      assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift fence acquisition');
    }

    const fenceBefore = await readFence(
      fixture.root,
      fixture.hostRelative,
      fixture.workspaceId,
      operationId,
      pendingBefore,
    );

    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift Host read');
    expect(fenceBefore?.status ?? null).toBe(holdFence ? 'held' : null);
    mutate(fixture, entry);
    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift mutation');

    if (inspectAfterDrift)
      expect(() => owner.inspectConsumerCleanInitialization(fixture.root).operation).toThrow(expectedDriftError);
    let callbackEntered = false;
    await Promise.resolve(
      expect(
        owner.withAcquiredConsumerCleanInitialization({ repositoryRoot: fixture.root, operationId }, async () => {
          callbackEntered = true;
        }),
      ).rejects.toThrow(expectedDriftError),
    );
    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift refusal');
    expect(callbackEntered).toBe(false);
    expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
    ).toEqual(fenceBefore);

    if (checkMissingConfig) {
      expect(fenceBefore).toBeNull();
      rmSync(fixture.configPath);
      const missingConfig = 'original runtime configuration is neither present nor verified in the archive';
      expect(() => owner.inspectConsumerCleanInitialization(fixture.root).operation).toThrow(missingConfig);
      callbackEntered = false;
      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization({ repositoryRoot: fixture.root, operationId }, async () => {
            callbackEntered = true;
          }),
        ).rejects.toThrow(missingConfig),
      );
      expect(callbackEntered).toBe(false);
      expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toBeNull();
      expect(existsSync(fixture.configPath)).toBe(false);
      expect(existsSync(path.join(fixture.root, operation.archive_root))).toBe(false);
      expect(existsSync(path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json'))).toBe(false);
      assertCleanInitCaseWithinBudget(startedAt, 'Unit01 missing config refusal');
    }
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
  } finally {
    if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
  }

  try {
    assertCleanInitCaseWithinBudget(startedAt, 'Unit01 drift case including fixture retention');
  } catch (timeoutError) {
    if (bodyFailed)
      throw new AggregateError([bodyError, timeoutError], 'Unit01 drift body and budget both failed', {
        cause: timeoutError,
      });
    throw timeoutError;
  }

  if (bodyFailed) throw bodyError;
}

export function observeAdmittedPendingReads(repositoryRoot: string) {
  let admitted = false;
  let reads = 0;
  const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;

  const accessSpy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
    const access = originalRequire(root);
    const capture = access.readVerifiedCaptureBytes;

    if (root !== repositoryRoot || !capture) return access;

    return {
      ...access,
      readVerifiedCaptureBytes: Object.assign((...args: Parameters<typeof capture>) => {
        if (admitted && args[0] === pendingPath) reads++;

        return capture(...args);
      }, capture),
    };
  });

  const admissionSpy = spyOn(cleanInitializationAdmission, 'assertCleanInitializationHostAdmission').mockImplementation(
    (...args) => {
      assertCleanInitializationHostAdmission(...args);

      if (args[1] === repositoryRoot) admitted = true;
    },
  );

  return {
    get admitted() {
      return admitted;
    },
    get reads() {
      return reads;
    },
    restore() {
      admissionSpy.mockRestore();
      accessSpy.mockRestore();
    },
  };
}
