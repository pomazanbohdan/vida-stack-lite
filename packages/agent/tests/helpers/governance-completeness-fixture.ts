import path from 'node:path';
import os from 'node:os';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { initializeProject } from '../../bin/init.ts';
import {
  buildGovernedWriteRequest,
  computeWriteOperationHash,
  loadProjectContext,
  loadRuntimeConfig,
} from '../../src/index.ts';
import { toAuthorizationReceipt } from '../../src/contracts/public-ingress.ts';
import type {
  GovernedWriteIntent,
  TrustedProjectIdentity,
  VerifiedApprovalEvidence,
} from '../../src/contracts/public-ingress.ts';
import {
  createTestOperationReservationStore,
  loadConfiguredEdictumGovernancePolicy,
} from '../../src/governance/edictum-boundary.ts';
import type { GovernanceBindings } from '../../src/governance/edictum-boundary.ts';

export const repositoryRoot = await createInitializedRepositoryRoot();
export const config = loadRuntimeConfig(repositoryRoot);
const selectedProject = config.projects[0];

if (selectedProject === undefined) throw new Error('initialized governance fixture has no project');

const project = loadProjectContext(repositoryRoot, config, config.repository.repository_id, selectedProject.project_id);
const projectBinding = project.project_bindings.find((binding) => binding.project_id === selectedProject.project_id);

if (projectBinding === undefined) throw new Error('test project binding is missing');

const projectId = projectBinding.project_id;
const tenantId = projectBinding.integration_binding.tenant_id;
export let sequence = 0;

async function createInitializedRepositoryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-runtime-governance-'));
  await mkdir(path.join(root, '.git'), { recursive: true });
  await initializeProject({
    projectRoot: root,
    repository: 'governance-completeness-fixture',
    projectMappings: ['governance=.'],
  });

  return root;
}

export function evidence() {
  sequence += 1;
  const operation = 'repository.write';
  const payload = { path: `agent-runtime-new/quality-${sequence}.txt`, value: 'updated' };

  const authorization = {
    principal: 'principal-1',
    role: 'developer-orchestrator',
    action: 'write',
    tenant: tenantId,
    project: projectId,
    resourceTenant: tenantId,
    resourceProject: projectId,
    registryHash: project.registry_hash,
  } satisfies GovernedWriteIntent['authorization'];

  const operationHash = computeWriteOperationHash({
    operation,
    payload,
    ...authorization,
  });

  const approvedAt = new Date(Date.now() - 1_000).toISOString();

  const approval = {
    decision: 'approved',
    decision_id: `approval-${sequence}`,
    approver: 'operator-1',
    tenant: tenantId,
    project: projectId,
    operation_hash: operationHash,
    approved_at: approvedAt,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  } satisfies GovernedWriteIntent['approval'];

  const intent: GovernedWriteIntent = { operation, payload, authorization, approval };
  const receipt = toAuthorizationReceipt({ ...authorization, operationHash }, `decision-${sequence}`, approvedAt);

  if (receipt === undefined) throw new Error('test authorization receipt could not be created');

  const verifiedApproval = {
    ...approval,
    verified: true,
    issuer: 'test-authority',
    verification_id: `verification-${sequence}`,
    verified_at: approvedAt,
  } satisfies VerifiedApprovalEvidence;

  const request = buildGovernedWriteRequest(intent, receipt, verifiedApproval);

  const envelope = {
    schema: 'RuntimeEnvelope/v1',
    kind: 'governed-write',
    operation: 'runtime.write',
    sourceRevision: 'quality-source',
    expectedRevision: 1,
    payload: { operation },
  };

  return { envelope, intent, operationHash, receipt, request, verifiedApproval };
}

function identity(): TrustedProjectIdentity {
  return Object.freeze({
    schema: 'TrustedProjectIdentity/v1',
    source: 'authenticated-context',
    principal: 'principal-1',
    role: 'developer-orchestrator',
    tenant: tenantId,
    project: projectId,
    registry_hash: project.registry_hash,
  });
}

export function bindings(
  fixture: ReturnType<typeof evidence>,
  overrides: Partial<GovernanceBindings> = {},
): GovernanceBindings {
  // These canned boundary responses exercise orchestration only; they do not
  // prove physical Cedar or approval authority, or a database write effect.
  const { reservationStore, ...bindingOverrides } = overrides;
  const store = reservationStore ?? createTestOperationReservationStore(repositoryRoot, `quality-store-${sequence}`);

  return {
    repositoryRoot,
    verifyApproval: () => fixture.verifiedApproval,
    authorizeProject: () => ({ decision: 'allow', receipt: fixture.receipt, diagnostics: [] }),
    governancePolicy: loadConfiguredEdictumGovernancePolicy(repositoryRoot, config),
    resolveIdentity: () => identity(),
    resolveProjectContext: () => project,
    casWriter: (_request, context) => ({ applied: true, fencing_token: context.fencing_token }),
    runtimeRevision: () => ({ sourceRevision: 'quality-source', currentRevision: 1 }),
    assertRuntimeConfigCurrent: () => undefined,
    ...bindingOverrides,
    reservationStore: store,
  };
}

export function wrapped(
  fixture: ReturnType<typeof evidence>,
  overrides: Partial<ReturnType<typeof evidence>['envelope']> = {},
) {
  return { envelope: { ...fixture.envelope, ...overrides }, intent: fixture.intent };
}
