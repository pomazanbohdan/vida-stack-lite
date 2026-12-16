import { expect, spyOn, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { canonicalJsonImageWithNodeLimit, MAX_CANONICAL_NODES } from '../src/contracts/canonical-json-core.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { captureConsumerCleanInitializationV2 } from '../bin/consumer-clean-initialization-capture.ts';
import { cleanInitializationResult } from '../bin/clean-init.ts';
import * as initializationCore from '../bin/init-core.ts';
import {
  sealCleanInitializationOperationV2,
  validateCleanInitializationOperationV2,
  type ConsumerCleanInitializationOperationV2,
} from '../bin/consumer-clean-initialization-v2.ts';
import * as cleanInitializationAdmission from '../src/config/clean-initialization-admission.ts';
import {
  acquireStorageReadAdmission,
  closeWorkspaceDatabaseWithAdmission,
  openExistingWorkspaceDatabaseWithCleanInitializationIntent,
} from '../src/config/storage-read-admission.ts';
import { sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.ts';
import {
  HostStateStore,
  initializeHostDatabaseSchema,
  openHostStateDatabase,
  type MaintenanceFenceBinding,
} from '../src/host-state.ts';
import { loadRuntimeConfig, parseRuntimeConfigYaml } from '../src/config/runtime-config.ts';
import { validateRuntimeInitializationReceipt } from '../src/config/runtime-initialization-receipt-validation.ts';
import * as workspaceIdentity from '../src/workspace-identity.ts';
import { makeFreshRepository } from './helpers/project-upgrade-fixture.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';

const { assertCleanInitializationHostAdmission } = cleanInitializationAdmission;
const { deriveWorkspaceId } = workspaceIdentity;
const pendingPath = '.agent/consumer-clean-initialization.pending.v1.json';
const HISTORY_ROOT = '.agent/clean-initialization-history';
const WINDOWS_CLEAN_INIT_CASE_TIMEOUT_MS = 45_000;
const CLEAN_INIT_CASE_TIMEOUT_MS = process.platform === 'win32' ? WINDOWS_CLEAN_INIT_CASE_TIMEOUT_MS : 5_000;

const CLEAN_INIT_READER_CASE_TIMEOUT_MS =
  process.platform === 'win32' ? 75_000 : process.platform === 'linux' ? 10_000 : CLEAN_INIT_CASE_TIMEOUT_MS;

const CLEAN_INIT_FAULT_CASE_TIMEOUT_MS = process.platform === 'win32' ? 180_000 : 120_000;

const cleanInitializationOperationEnvelopeSchema = z.object({ operation: z.unknown() });

const cleanInitializationCompleteResultSchema = z.object({
  status: z.literal('complete'),
  operation: z.unknown(),
  plan_binding: z.string().regex(/^[a-f0-9]{64}$/u),
  expectedState: z.object({ pending_sha256: z.string().regex(/^[a-f0-9]{64}$/u) }),
});

const cleanInitializationRetiredResultSchema = z.object({
  status: z.literal('retired'),
  operation: z.unknown(),
  archive_root: z.string().min(1),
});

function parseCleanInitializationOperationJson(source: string): ConsumerCleanInitializationOperationV2 {
  const value: unknown = JSON.parse(source);

  return validateCleanInitializationOperationV2(value);
}

function cleanInitializationOperationEnvelope(result: z.output<typeof cleanInitializationOperationEnvelopeSchema>) {
  return { operation: validateCleanInitializationOperationV2(result.operation) };
}

function cleanInitializationCompleteResult(result: z.output<typeof cleanInitializationCompleteResultSchema>) {
  return { ...result, operation: validateCleanInitializationOperationV2(result.operation) };
}

function cleanInitializationRetiredResult(result: z.output<typeof cleanInitializationRetiredResultSchema>) {
  return { ...result, operation: validateCleanInitializationOperationV2(result.operation) };
}

function assertCleanInitCaseWithinBudget(
  startedAt: number,
  label: string,
  budgetMs = CLEAN_INIT_CASE_TIMEOUT_MS,
): void {
  const elapsedMs = performance.now() - startedAt;

  if (elapsedMs > budgetMs) throw new Error(`${label} exceeded ${budgetMs}ms (${elapsedMs.toFixed(1)}ms)`);
}

function retainCleanInitFixture(root: string): void {
  console.error('Retained clean-init native proof fixture: ' + root);
}

async function loadOperationOwner() {
  try {
    return await import('../bin/consumer-clean-initialization-operation.ts');
  } catch {
    return null;
  }
}

async function makeFixture(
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

async function assertPublicationRefusesPending(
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

async function withPendingIntentHostDatabase<T>(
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

async function readFence(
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

function recoveryToken(operation: ConsumerCleanInitializationOperationV2): string {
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

async function finishFixture(root: string, passed: boolean): Promise<void> {
  console.error(`${passed ? 'Retained completed' : 'Retained failed'} C3 clean-init fixture: ${root}`);
}

test('clean-init applies and retires only verified completed state while preserving protected files', async () => {
  const startedAt = performance.now();
  const budgetMs = 120_000;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error('Clean-init apply/retire exceeded full-case 120000ms');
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
}, 120_000);

async function assertInitialIntentDriftDenial(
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

test('clean-init reviewed publication binds approval and reports pristine intent as planned', async () => {
  const startedAt = performance.now();
  const budgetMs = 120_000;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs) throw new Error('Reviewed publication exceeded full-case 120000ms');
  };

  let fixtureRoot: string | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const owner = await loadOperationOwner();
    assertBudget();
    expect(owner).not.toBeNull();

    if (!owner) throw new Error('Expected clean initialization owner');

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
}, 120_000);

test('clean-init publication reuses the gate-only admission refusal for constructed .vida data', async () => {
  const startedAt = performance.now();
  const budgetMs = 120_000;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error('Constructed .vida refusal exceeded full-case 120000ms');
  };

  let fixtureRoot: string | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const owner = await loadOperationOwner();
    assertBudget();
    expect(owner).not.toBeNull();

    if (!owner) throw new Error('Expected clean initialization owner');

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
}, 120_000);

test('clean-init publication refuses gate-only .vida without a Host database file', async () => {
  const startedAt = performance.now();
  const budgetMs = 120_000;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs)
      throw new Error('Missing Host database refusal exceeded full-case 120000ms');
  };

  let fixtureRoot: string | undefined;
  let failed = false;
  let failure: unknown;

  try {
    const owner = await loadOperationOwner();
    assertBudget();
    expect(owner).not.toBeNull();

    if (!owner) throw new Error('Expected clean initialization owner');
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
}, 120_000);

test('clean-init recovers real archive, initializer and retirement lost acknowledgements', async () => {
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
    const originalProject = lstatSync(project);
    let replacement: ReturnType<typeof lstatSync> | undefined;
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
          replacement = lstatSync(project);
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
            const current = lstatSync(project);

            if (!current.isDirectory() || current.dev !== replacement.dev || current.ino !== replacement.ino)
              throw new Error('Replacement identity changed; refusing restoration');
            const retained = lstatSync(retainedProject);

            if (!retained.isDirectory() || retained.dev !== originalProject.dev || retained.ino !== originalProject.ino)
              throw new Error('Retained project identity changed; refusing restoration');
            rmdirSync(project);
            renameSync(retainedProject, project);
            const restored = lstatSync(project);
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
}, 210_000);

test(
  'initial intent refuses inventory drift and missing config before callback or fence creation',
  async () =>
    assertInitialIntentDriftDenial(
      'inventory',
      (fixture, entry) => {
        expect(entry.path).toBe('agent-runtime.config.v1.yaml');
        const file = path.join(fixture.root, entry.path);
        const bytes = readFileSync(file);
        expect(bytes.byteLength).toBeGreaterThan(0);
        writeFileSync(file, Buffer.concat([bytes, Buffer.from('\n')]));
      },
      false,
      true,
      true,
      'input file identity or bytes changed',
    ),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'initial intent refuses preserved byte drift before callback or fence creation',
  async () =>
    assertInitialIntentDriftDenial(
      'preserved',
      (fixture, entry) => {
        const file = path.join(fixture.root, entry.path);
        const bytes = readFileSync(file);
        expect(bytes.byteLength).toBeGreaterThan(0);
        bytes[0] = bytes[0]! ^ 1;
        writeFileSync(file, bytes);
      },
      false,
    ),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'initial intent refuses same-byte preserved identity drift on held-fence reattach',
  async () =>
    assertInitialIntentDriftDenial(
      'preserved',
      (fixture, entry) => {
        const file = path.join(fixture.root, entry.path);
        const temporary = file + '.replacement-' + randomUUID();
        const bytes = readFileSync(file);
        const before = lstatSync(file, { bigint: true });
        writeFileSync(temporary, bytes, { flag: 'wx' });
        rmSync(file);
        renameSync(temporary, file);
        const after = lstatSync(file, { bigint: true });
        expect(readFileSync(file)).toEqual(bytes);
        expect(after.dev === before.dev && after.ino === before.ino).toBe(false);
      },
      true,
    ),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

function observeAdmittedPendingReads(repositoryRoot: string) {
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

test('publishes exact v2 bytes and reattaches the same real Host fence without effects', async () => {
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
});

test('clean-init rejects pending byte drift inside live Host admission', async () => {
  const owner = await loadOperationOwner();

  if (!owner) throw new Error('Expected the clean-init operation owner');
  const fixture = await makeFixture('clean-init-admitted-pending-drift-');
  let passed = false;

  try {
    const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
    const operation = owner.inspectConsumerCleanInitialization(fixture.root).operation;

    if (!operation) throw new Error('Expected the published pending operation');
    const pendingFile = path.join(fixture.root, pendingPath);
    const pendingBefore = readFileSync(pendingFile);
    const configBefore = readFileSync(fixture.configPath);
    const drift = Buffer.concat([pendingBefore, Buffer.from('\n')]);
    const observation = observeAdmittedPendingReads(fixture.root);
    let readsBeforeDrift: number | undefined;
    let callbackEntered = false;

    const workspaceSpy = spyOn(workspaceIdentity, 'deriveWorkspaceId').mockImplementation((repository, root) => {
      const id = deriveWorkspaceId(repository, root);

      if (observation.admitted && root === fixture.root && readsBeforeDrift === undefined) {
        readsBeforeDrift = observation.reads;
        writeFileSync(pendingFile, drift);
      }

      return id;
    });

    try {
      await Promise.resolve(
        expect(
          owner.withAcquiredConsumerCleanInitialization({ repositoryRoot: fixture.root, operationId }, async () => {
            callbackEntered = true;
          }),
        ).rejects.toThrow('exact pending bytes changed'),
      );

      if (readsBeforeDrift === undefined) throw new Error('Expected drift after Host admission');
      expect(observation.reads).toBe(readsBeforeDrift + 1);
    } finally {
      workspaceSpy.mockRestore();
      observation.restore();
    }

    expect(callbackEntered).toBe(false);
    expect(readFileSync(pendingFile)).toEqual(drift);
    expect(readFileSync(fixture.configPath)).toEqual(configBefore);
    expect(existsSync(path.join(fixture.root, operation.archive_root))).toBe(false);
    writeFileSync(pendingFile, pendingBefore);
    expect(
      await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
    ).toMatchObject({ status: 'held', generation: 1, revision: 1 });
    passed = true;
  } finally {
    await finishFixture(fixture.root, passed);
  }
});

test('publication refuses a v1 pending owner unchanged', async () =>
  assertPublicationRefusesPending(() => ({
    relative: pendingPath,
    bytes: Buffer.from(JSON.stringify({ schema: 'ConsumerCleanInitializationOperation/v1' })),
  })));

test('publication refuses a v2 pending owner unchanged', async () =>
  assertPublicationRefusesPending((fixture) => ({
    relative: pendingPath,
    bytes: Buffer.from(JSON.stringify(captureConsumerCleanInitializationV2(fixture.request))),
  })));

test('publication refuses a legacy runtime-initialization owner unchanged', async () =>
  assertPublicationRefusesPending(() => ({
    relative: '.agent/runtime-initialization.pending.v1.json',
    bytes: Buffer.from('{"schema":"RuntimeInitialization/v1"}'),
  })));

test('publication refuses an unknown pending owner unchanged', async () =>
  assertPublicationRefusesPending(() => ({ relative: pendingPath, bytes: Buffer.from('unknown pending owner\n') })));

test(
  'clean-init refuses pending publication while a profile operation holds Host maintenance',
  async () => {
    const startedAt = performance.now();
    const owner = await loadOperationOwner();

    if (!owner) throw new Error('Clean initialization operation is unavailable');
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
      assertCleanInitCaseWithinBudget(startedAt, 'held Host fence publication refusal');
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test('acquisition refuses a real foreign held Host fence and preserves the pending image', async () => {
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
});

test('a changed valid pending binding cannot reattach the held generation', async () => {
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
});

test('a remapped configured project refuses acquisition before a Host fence exists', async () => {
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
});

test('strict v2 revalidation refuses a pending image bound to another runtime', async () => {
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
});

test('inspect is read-only and rejects a plan copied under another physical root', async () => {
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
});

test('a valid completed operation for the same ID cannot reacquire a fence', async () => {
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
});

test('a released same-operation Host fence refuses reacquisition through the native owner', async () => {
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
});

test(
  'a real Host reader blocks callback admission and leaves the exact fence and intent held',
  async () => {
    const startedAt = performance.now();

    const assertReaderBudget = (label: string) =>
      assertCleanInitCaseWithinBudget(startedAt, label, CLEAN_INIT_READER_CASE_TIMEOUT_MS);

    let fixtureRoot: string | undefined;
    let bodyFailed = false;
    let bodyError: unknown;
    let callbackEntered = false;

    try {
      const owner = await loadOperationOwner();
      assertReaderBudget('Unit04 owner load');
      expect(owner).not.toBeNull();

      if (!owner) throw new Error('Expected the clean-init operation owner');

      const fixture = await makeFixture('clean-init-real-host-reader-', (root) => {
        fixtureRoot = root;
        retainCleanInitFixture(root);
        assertReaderBudget('Unit04 root creation');
      });

      console.error(`Unit04 Host-reader fixture: ${fixture.root}`);
      assertReaderBudget('Unit04 fixture setup');
      const sourceBefore = readFileSync(path.join(fixture.root, 'AGENT.sidecar.md'));
      const docsBefore = readFileSync(path.join(fixture.root, 'AGENTS.md'));
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      assertReaderBudget('Unit04 intent publication');
      const pendingBefore = readFileSync(path.join(fixture.root, pendingPath));
      await owner.withAcquiredConsumerCleanInitialization(
        { repositoryRoot: fixture.root, operationId },
        async () => 'held before Host reader',
      );
      assertReaderBudget('Unit04 genuine fence acquisition');

      const fenceBefore = await readFence(
        fixture.root,
        fixture.hostRelative,
        fixture.workspaceId,
        operationId,
        pendingBefore,
      );

      expect(fenceBefore).toMatchObject({ status: 'held', generation: 1, revision: 1 });
      assertReaderBudget('Unit04 initial fence read');
      let readerDatabase: ReturnType<typeof openHostStateDatabase> | undefined;

      try {
        await withPendingIntentHostDatabase(
          fixture.root,
          fixture.hostRelative,
          fixture.workspaceId,
          operationId,
          pendingBefore,
          async (database) => {
            readerDatabase = database;
            expect(database.query('PRAGMA database_list').get()).toMatchObject({
              name: 'main',
              file: path.resolve(fixture.root, fixture.hostRelative),
            });
            assertReaderBudget('Unit04 Host connection observation');
            let readerFailed = false;
            let readerError: unknown;

            try {
              database.exec('BEGIN DEFERRED');
              expect(database.inTransaction).toBe(true);
              expect(
                database.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM sqlite_schema').get()?.count,
              ).toBeGreaterThanOrEqual(0);
              assertReaderBudget('Unit04 active Host read transaction');
              await Promise.resolve(
                expect(
                  owner.withAcquiredConsumerCleanInitialization(
                    { repositoryRoot: fixture.root, operationId },
                    async () => {
                      callbackEntered = true;

                      return 'must not enter';
                    },
                  ),
                ).rejects.toThrow(),
              );
              assertReaderBudget('Unit04 callback refusal');
              expect(callbackEntered).toBe(false);
              expect(database.inTransaction).toBe(true);
            } catch (error) {
              readerFailed = true;
              readerError = error;
            }

            try {
              if (database.inTransaction) database.exec('ROLLBACK');
              expect(database.inTransaction).toBe(false);
            } catch (rollbackError) {
              if (readerFailed)
                throw new AggregateError(
                  [readerError, rollbackError],
                  'Host reader assertion and owned rollback both failed',
                  { cause: rollbackError },
                );
              throw rollbackError;
            }

            if (readerFailed) throw readerError;
          },
        );
        assertReaderBudget('Unit04 pending-aware Host database close');
        expect(readerDatabase).toBeDefined();
        const observedDatabase = readerDatabase;

        if (!observedDatabase) throw new Error('Expected the pending-aware Host database connection to be observed');
        expect(() => observedDatabase.query('SELECT 1').get()).toThrow();
        assertReaderBudget('Unit04 closed Host connection observation');
        expect(readFileSync(path.join(fixture.root, pendingPath))).toEqual(pendingBefore);
        expect(
          await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
        ).toEqual(fenceBefore);
        assertReaderBudget('Unit04 pending and fence preservation');
        expect(readFileSync(path.join(fixture.root, 'AGENT.sidecar.md'))).toEqual(sourceBefore);
        expect(readFileSync(path.join(fixture.root, 'AGENTS.md'))).toEqual(docsBefore);
        expect(existsSync(path.join(fixture.root, '.agent/runtime-initialization.pending.v1.json'))).toBe(false);
        expect(
          existsSync(
            path.join(fixture.root, owner.inspectConsumerCleanInitialization(fixture.root).operation!.archive_root),
          ),
        ).toBe(false);
      } catch (error) {
        bodyFailed = true;
        bodyError = error;
      }
    } catch (error) {
      bodyFailed = true;
      bodyError = error;
    } finally {
      if (fixtureRoot) retainCleanInitFixture(fixtureRoot);
    }

    try {
      assertReaderBudget('Unit04 case including rollback and close');
    } catch (timeoutError) {
      if (bodyFailed)
        throw new AggregateError([bodyError, timeoutError], 'Unit04 body and budget both failed', {
          cause: timeoutError,
        });
      throw timeoutError;
    }

    if (bodyFailed) throw bodyError;
  },
  CLEAN_INIT_READER_CASE_TIMEOUT_MS,
);

test('clean-init journal binds executorModel only when present and refuses invalid grammar', async () => {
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
      expect(() => captureConsumerCleanInitializationV2({ ...fixture.request, executorModel }, operationId)).toThrow();
    }

    const planned = owner.planConsumerCleanInitialization({ ...fixture.request, executorModel: model }, operationId);
    expect(planned.operation.request.executorModel).toBe(model);
    expect(planned.operation.binding).toBe(selected.binding);
    passed = true;
  } finally {
    await finishFixture(fixture.root, passed);
  }
});

test('clean-init apply refuses a missing or changed executor model before any effect', async () => {
  const startedAt = performance.now();
  const budgetMs = 120_000;

  const assertBudget = () => {
    if (performance.now() - startedAt > budgetMs) throw new Error('Executor-model refusal exceeded 120000ms');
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
}, 120_000);

test('clean-init applies, witnesses and retires the exact executor model target', async () => {
  const startedAt = performance.now();
  const budgetMs = 120_000;

  const assertBudget = (label: string) => {
    if (performance.now() - startedAt > budgetMs) throw new Error(`Executor-model apply exceeded 120000ms at ${label}`);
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
      readFileSync(new URL('../schemas/runtime-initialization.v1.schema.json', import.meta.url), 'utf8'),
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
}, 120_000);
