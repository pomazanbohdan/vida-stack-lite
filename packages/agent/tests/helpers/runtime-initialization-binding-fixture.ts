import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isSeq, parseDocument } from 'yaml';
import { configuredTestContext } from '../configured-context.ts';
import {
  bindRuntimeInitialization,
  readRuntimeInitializationAuthority,
  RuntimeInitializationBindingError,
} from '../../src/runtime-initialization.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { PROJECT_WORKSPACE_DATABASE_PATH, sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.js';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { RuntimeInitializationReceipt } from '../../src/config/initialization-record.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.ts';
import { completeProjectUpgradeFixture } from './project-upgrade-fixture.js';
import { expectAsyncReturned, expectReturned } from './expect-rejection.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';

const { repositoryRoot } = configuredTestContext();
const bundleRoot = path.resolve(import.meta.dirname, '../..');

const fixtureFiles = ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml'].map(
  (file) => [file, readFileSync(path.join(repositoryRoot, file))] as const,
);

const documentationPolicy = readFileSync(
  path.join(repositoryRoot, 'docs/agent-instructions/documentation-policy.v1.json'),
);

const initializationSchemaSha256 = createHash('sha256')
  .update(readFileSync(path.join(bundleRoot, 'schemas/runtime-initialization.v1.schema.json')))
  .digest('hex');

const initializationTemplates = fixtureInitializationTemplates(repositoryRoot, bundleRoot);

function workspace(config: ReturnType<typeof loadRuntimeConfig>, root: string) {
  return canonicalJsonDigest({
    schema: 'WorkspaceIdentity/v1',
    repository_id: config.repository.repository_id,
    repository_root: realpathSync.native(root),
  });
}

export function setup(root: string) {
  for (const [file, bytes] of fixtureFiles) writeFileSync(path.join(root, file), bytes);
  mkdirSync(path.join(root, 'docs', 'agent-instructions'), { recursive: true });
  writeFileSync(path.join(root, 'docs/agent-instructions/documentation-policy.v1.json'), documentationPolicy);
  mkdirSync(path.join(root, '.agent'));
  const config = loadRuntimeConfig(root);

  const workspaceId = workspace(config, root);
  const receiptPath = path.join(root, '.agent', 'runtime-initialization.v1.json');

  const receipt: RuntimeInitializationReceipt = {
    schema: 'RuntimeInitialization/v1',
    version: 1,
    repository_id: config.repository.repository_id,
    project_ids: config.projects.map((project) => project.project_id).sort(),
    integrations_digest: canonicalJsonDigest(config.integrations),
    workspace_id: workspaceId,
    workspace_binding_status: 'pending',
    bundle: config.runtime.bundle,
    config_digest: runtimeConfigDigest(config),
    schema_sha256: initializationSchemaSha256,
    templates: structuredClone(initializationTemplates),
    created_at: new Date().toISOString(),
  };

  writeFileSync(receiptPath, JSON.stringify(receipt) + '\n');

  return { root, receiptPath, receipt, workspaceId };
}

export type Binding = ReturnType<typeof setup> & {
  store: HostStateStore;
  database: ReturnType<typeof openHostStateDatabase>;
};

export async function upgrade(projectRoot: string) {
  const legacyConfig = loadRuntimeConfig(projectRoot);
  const operationId = 'runtime-init-authority-v2-001';
  await completeProjectUpgradeFixture(projectRoot, {
    operationId,
    actor: 'test-owner: runtime initialization authority',
    instructionRef: 'tests/bun/runtime-initialization.test.ts',
  });

  const projectReceiptPath = path.join(projectRoot, '.vida/runtime-initialization.v2.json');
  const projectReceiptBytes = readFileSync(projectReceiptPath);
  let legacyConfigFailure: unknown;

  try {
    readRuntimeInitializationAuthority(projectRoot, legacyConfig);
  } catch (error) {
    legacyConfigFailure = error;
  }

  expect(legacyConfigFailure).toBeInstanceOf(RuntimeInitializationBindingError);
  expect(legacyConfigFailure).toMatchObject({
    name: 'RuntimeInitializationBindingError',
    code: 'GAP-RUNTIME-INIT-BIND-001',
    message: 'runtime configuration selection changed',
  });
  expect(readFileSync(projectReceiptPath)).toEqual(projectReceiptBytes);

  const projectConfig = loadRuntimeConfig(projectRoot);
  const authority = expectReturned(() => readRuntimeInitializationAuthority(projectRoot, projectConfig));
  assert.equal(authority?.format, 'RuntimeInitialization/v2');
  expect(authority.binding).toEqual({
    repository_id: projectConfig.repository.repository_id,
    project_ids: projectConfig.projects.map(({ project_id }) => project_id).sort(),
    workspace_id: workspace(projectConfig, projectRoot),
    config_digest: runtimeConfigDigest(projectConfig),
  });
  expect(authority.receipt).toMatchObject({
    schema: 'RuntimeInitialization/v2',
    version: 2,
    provenance: 'project-upgrade',
    workspace_binding_status: 'pending',
    operation_id: operationId,
    repository_id: authority.binding.repository_id,
    project_ids: authority.binding.project_ids,
    workspace_id: authority.binding.workspace_id,
    current_config_digest: authority.binding.config_digest,
  });
  const databaseRelativePath = sessionHandoffDatabaseRelativePath(projectConfig);
  expect(databaseRelativePath).toBe(PROJECT_WORKSPACE_DATABASE_PATH);
  const bindingDatabase = openHostStateDatabase(projectRoot, databaseRelativePath, authority.binding.workspace_id);
  let bindingFailure: { error: unknown } | undefined;

  try {
    const bindingStore = new HostStateStore(
      bindingDatabase,
      authority.binding.workspace_id,
      undefined,
      undefined,
      undefined,
      {
        principal: 'test-owner: runtime initialization binding',
        projectIds: projectConfig.projects.map(({ project_id }) => project_id).sort(),
        verify: () => null,
      },
      projectRoot,
    );

    const bound = await expectAsyncReturned(() => bindRuntimeInitialization(projectRoot, bindingStore));
    expect(bound).toEqual({ ...authority.receipt, workspace_binding_status: 'bound' });
    const boundBytes = readFileSync(projectReceiptPath);
    expect(boundBytes).toEqual(Buffer.from(JSON.stringify(bound, null, 2) + '\n'));
    expect(await expectAsyncReturned(() => bindRuntimeInitialization(projectRoot, bindingStore))).toEqual(bound);
    expect(readFileSync(projectReceiptPath)).toEqual(boundBytes);
  } catch (error) {
    bindingFailure = { error };
  }

  completeOwnedCleanup(
    [
      () => {
        closeWorkspaceDatabaseWithAdmission(bindingDatabase);

        return undefined;
      },
    ],
    bindingFailure,
  );

  if (bindingFailure) throw bindingFailure.error;
}

export async function concurrent({ root, receiptPath, receipt, store }: Binding) {
  const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
  const originalConfig = loadRuntimeConfig(root);
  const originalProjectIds = originalConfig.projects.map(({ project_id }) => project_id);
  expect([...originalProjectIds].sort()).toEqual([...receipt.project_ids]);
  const originalConfigDigest = receipt.config_digest;
  const sourceDocument = parseDocument(readFileSync(configPath, 'utf8'));
  const projectsNode = sourceDocument.get('projects', true);

  if (!isSeq(projectsNode) || projectsNode.items.length < 2)
    throw new Error('Runtime configuration needs at least two projects for order coverage.');
  projectsNode.items.reverse();
  const reversedProjectIds = [...originalProjectIds].reverse();
  writeFileSync(configPath, sourceDocument.toString());

  // The per-root config cache reloads when its source digest changes.
  const reorderedConfig = loadRuntimeConfig(root);
  expect(reorderedConfig.projects.map(({ project_id }) => project_id)).toEqual(reversedProjectIds);
  const reorderedConfigDigest = runtimeConfigDigest(reorderedConfig);
  expect(reorderedConfigDigest).not.toBe(originalConfigDigest);
  receipt = { ...receipt, config_digest: reorderedConfigDigest };
  writeFileSync(receiptPath, JSON.stringify(receipt) + '\n');

  const results = await Promise.all([
    expectAsyncReturned(() => bindRuntimeInitialization(root, store)),
    expectAsyncReturned(() => bindRuntimeInitialization(root, store)),
  ]);

  expect(results[0]).toEqual({ ...receipt, workspace_binding_status: 'bound' });
  expect(results[1]).toEqual(results[0]);
  const boundBytes = readFileSync(receiptPath);
  expect(await expectAsyncReturned(() => bindRuntimeInitialization(root, store))).toEqual(results[0]);
  expect(readFileSync(receiptPath)).toEqual(boundBytes);
}
