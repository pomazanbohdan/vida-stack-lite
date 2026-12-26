import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initializeProject } from '../../bin/init.ts';
import { loadRuntimeConfig, type AgentRuntimeConfig } from '../../src/config/runtime-config.js';
import { runtimeConfigurationSourceFor } from '../../src/config/project-paths.js';
import {
  computeEdictumWorkflowApprovalEvidenceDigest,
  createConfiguredEdictumWorkflow,
  createTestWorkflowHostCapability,
  type ConfiguredEdictumWorkflow,
  type EdictumWorkflowApprovalReceipt,
  type EdictumWorkflowApprovalReceiptInput,
  type WorkflowApprovalBinding,
} from '../../src/governance/edictum-boundary.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

export const repositoryRoot = await createInitializedFixture();
export let sessionSequence = 0;

export const nextSession = () => {
  sessionSequence += 1;
};

export const storePath = (root: string, id: string) =>
  path.join(root, '.agent', 'work', 'runtime-workflow-approvals', id);

export function workflow(root = repositoryRoot, principal = 'human:workflow-reviewer'): ConfiguredEdictumWorkflow {
  sessionSequence += 1;
  const host = createTestWorkflowHostCapability(root, principal);

  return createConfiguredEdictumWorkflow(root, `quality-${sessionSequence}`, host);
}

export function operationFor(root: string): Readonly<{ operation_hash: string; tenant: string; project: string }> {
  const config = loadRuntimeConfig(root);
  const provider = config.integrations.providers[0];

  if (provider === undefined) throw new Error('initialized workflow fixture requires a configured provider');

  return Object.freeze({ operation_hash: 'a'.repeat(64), tenant: provider.tenant_id, project: provider.project_id });
}

export const operation = operationFor(repositoryRoot);

export function configurationPath(root: string): string {
  return path.join(root, runtimeConfigurationSourceFor(loadRuntimeConfig(root)));
}

export function emittedWorkflowMarker(storeRoot: string, binding: WorkflowApprovalBinding) {
  for (const name of readdirSync(storeRoot).filter((candidate) => candidate.endsWith('.json'))) {
    const markerPath = path.join(storeRoot, name);
    const value: unknown = JSON.parse(readFileSync(markerPath, 'utf8'));

    if (isRecord(value) && JSON.stringify(value.binding) === JSON.stringify(binding))
      return { path: markerPath, record: value };
  }

  throw new Error('expected workflow approval marker emitted for the requested binding');
}

export function receipt(
  stageId: string,
  overrides: Partial<EdictumWorkflowApprovalReceiptInput> = {},
  root = repositoryRoot,
): EdictumWorkflowApprovalReceipt {
  const unsigned: EdictumWorkflowApprovalReceiptInput = {
    schema: 'EdictumWorkflowApproval/v1',
    stage_id: stageId,
    approval_id: `approval-${sessionSequence}`,
    approver: 'human:workflow-reviewer',
    ...operationFor(root),
    approved_at: new Date(Date.now() - 1_000).toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };

  return {
    ...unsigned,
    evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned),
  };
}

export async function pendingWriteWorkflow(root = repositoryRoot): Promise<ConfiguredEdictumWorkflow> {
  const candidate = workflow(root);
  expect((await candidate.evaluate('runtime.write', operationFor(root))).action).toBe('pending_approval');

  return candidate;
}

export async function createInitializedFixture(onCreated?: (root: string) => void): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'edictum-workflow-'));

  try {
    onCreated?.(root);
    mkdirSync(path.join(root, '.git'));
    await initializeProject({ projectRoot: root, repository: 'workflow-fixture', projectMappings: ['workflow=.'] });
    const config: AgentRuntimeConfig = loadRuntimeConfig(root);

    if (config.projects.length !== 1 || config.projects[0]?.project_id !== 'workflow')
      throw new Error('initialized workflow fixture did not retain its selected project');

    if (runtimeConfigurationSourceFor(config) !== 'agent-runtime.config.v1.yaml')
      throw new Error('initialized workflow fixture did not use its current loaded configuration source');

    return root;
  } catch (error: unknown) {
    if (onCreated === undefined) rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

export async function observedFailure<T>(operation: Promise<T>) {
  try {
    await operation;

    return { error: undefined };
  } catch (error) {
    return { error };
  }
}

export async function withProject(check: (root: string) => Promise<void>) {
  const root = await createInitializedFixture();

  try {
    await check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
