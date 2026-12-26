import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  ProjectAuthorizationRequest,
  ApprovalEvidence,
  TrustedProjectIdentity,
  VerifiedApprovalEvidence,
} from '../../src/contracts/public-ingress.js';
import { computeWriteOperationHash } from '../../src/contracts/public-ingress.ts';
import type {
  RuntimeKernelHost,
  RuntimeKernelHostBindings,
  TrustedHostCompositionInput,
  TrustedHostOperation,
  TrustedHostServices,
} from '../../src/runtime-kernel.js';
import { issueHostGovernanceCapability, type OperationReservation } from '../../src/governance/edictum-boundary.ts';
import { loadProjectContext, loadProjectSetContext } from '../../src/config/project-context.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { initializeProject } from '../../bin/init.ts';

import {
  createRuntimeKernelHost,
  createTestTrustedHostLauncherCapability,
  createTrustedHostComposition,
} from '../../src/runtime-kernel.ts';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';

export type TrustedAuthentication = TrustedHostCompositionInput['authentication'];

function isCallable<T>(target: (...args: never[]) => T): target is (...args: unknown[]) => T {
  return isFunctionValue(target);
}

export function invokeUntrusted<T>(
  target: (...args: never[]) => T,
  ...invocation: [readonly unknown[]] | [unknown, readonly unknown[]]
): T {
  const [receiver, args] = invocation.length === 1 ? [undefined, invocation[0]] : invocation;

  if (!isCallable(target)) throw new Error('untrusted invocation target is not callable');

  return target.call(receiver, ...args);
}

const fixtureProjectName = 'kernel';

export const malformedProjectIdLists = [
  ['duplicate', 'duplicate'],
  ['z', 'a'],
  ['a', 0],
];

export const repositoryRoot = await createRuntimeRepositoryRoot();
export const config = loadRuntimeConfig(repositoryRoot);

export const project = loadProjectContext(
  repositoryRoot,
  config,
  config.repository.repository_id,
  firstProjectId(config.projects.map((entry) => entry.project_id)),
);

export const hostProject = loadProjectSetContext(
  repositoryRoot,
  config,
  config.repository.repository_id,
  config.projects.map((entry) => entry.project_id).sort(),
);

export const retainedReservations = new Set<string>();

function tenantId(): string {
  return project.repository_id;
}

function projectId(): string {
  return firstProjectId(project.project_ids);
}

export function firstProjectId(projectIds: readonly string[]): string {
  const id = projectIds[0];

  if (id === undefined) throw new Error('runtime test project id is required');

  return id;
}

export async function createRuntimeRepositoryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-runtime-new-kernel-'));
  await mkdir(path.join(root, '.git'), { recursive: true });
  await initializeProject({
    projectRoot: root,
    repository: 'runtime-kernel-fixture',
    projectMappings: [`${fixtureProjectName}=.`],
  });
  const initializedConfig = loadRuntimeConfig(root);
  await Promise.all([
    mkdir(path.join(root, initializedConfig.control.work_root), { recursive: true }),
    mkdir(path.join(root, 'agent-runtime-new'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(path.join(root, 'agent-runtime-new/PLAN.md'), '# isolated candidate plan\n', 'utf8'),
    writeFile(path.join(root, 'agent-runtime-new/TESTING.md'), '# isolated candidate testing\n', 'utf8'),
  ]);

  return root;
}

export function identity(): TrustedProjectIdentity {
  return {
    schema: 'TrustedProjectIdentity/v1',
    source: 'authenticated-context',
    principal: 'principal-1',
    role: 'developer-orchestrator',
    tenant: tenantId(),
    project: projectId(),
    registry_hash: project.registry_hash ?? project.config_digest,
  };
}

export function invalidIdentity(field: keyof TrustedProjectIdentity, value: string): TrustedProjectIdentity {
  const candidate = identity();
  Object.defineProperty(candidate, field, { configurable: true, enumerable: true, value, writable: true });

  return candidate;
}

export function evidence(overrides: Partial<ProjectAuthorizationRequest> = {}) {
  const payload = { path: 'agent-runtime-new/runtime-kernel-boundary-' + randomUUID() + '.txt', value: 'updated' };

  const authorization: ProjectAuthorizationRequest = {
    principal: 'principal-1',
    role: 'developer-orchestrator',
    action: 'write',
    tenant: tenantId(),
    project: projectId(),
    resourceTenant: tenantId(),
    resourceProject: projectId(),
    registryHash: project.registry_hash ?? project.config_digest,
    ...overrides,
  };

  const operationHash = computeWriteOperationHash({
    operation: 'repository.write',
    payload,
    ...authorization,
  });

  const approvedAt = new Date(Date.now() + 10_000).toISOString();

  const approval: ApprovalEvidence = {
    decision: 'approved',
    decision_id: 'runtime-kernel-approval',
    approver: 'operator-1',
    tenant: authorization.tenant,
    project: authorization.project,
    operation_hash: operationHash,
    approved_at: approvedAt,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };

  const verifiedApproval: VerifiedApprovalEvidence = {
    ...approval,
    verified: true,
    issuer: 'test-authority',
    verification_id: 'runtime-kernel-verification',
    verified_at: approvedAt,
  };

  return {
    approval,
    verifiedApproval,
    input: {
      envelope: {
        schema: 'RuntimeEnvelope/v1',
        kind: 'governed-write',
        operation: 'runtime.write',
        sourceRevision: 'source-1',
        expectedRevision: 1,
        payload: { operation: 'repository.write' },
      },
      intent: {
        operation: 'repository.write',
        payload,
        authorization,
        approval,
      },
    },
  };
}

export function hostBindings(overrides: Partial<RuntimeKernelHostBindings> = {}): RuntimeKernelHostBindings {
  return {
    repositoryRoot,
    repositoryId: config.repository.repository_id,
    projectIds: config.projects.map((entry) => entry.project_id).sort(),
    integrationsDigest: hostProject.integrations_digest,
    resolveIdentity: () => identity(),
    verifyApproval: () => null,
    runtimeRevision: () => ({ sourceRevision: 'source-1', currentRevision: 1 }),
    casWriter: () => ({ applied: true }),
    ...overrides,
  };
}

export function host(overrides: Partial<RuntimeKernelHostBindings> = {}): RuntimeKernelHost {
  return createRuntimeKernelHost(hostBindings(overrides));
}

export function trustedHostCapability(input: TrustedHostCompositionInput, permitReservation = false) {
  // Test callbacks exercise composition wiring; they do not qualify physical authority or database behavior.
  const reservations = new Map<string, OperationReservation>();

  const governanceCapability = issueHostGovernanceCapability({
    workspaceId: 'f'.repeat(64),
    reserveOperation: (storeId, key, requestDigest) => {
      if (!permitReservation || reservations.has(key)) return null;

      const reservation: OperationReservation = {
        schema: 'OperationReservation/v1',
        operation_key: key,
        store_id: storeId,
        revision: 1,
        fencing_token: randomUUID(),
        status: 'reserved',
        created_at: new Date().toISOString(),
        request_digest: requestDigest,
      };

      reservations.set(key, reservation);

      return reservation;
    },
    inspectOperation: (_storeId, key) => reservations.get(key) ?? null,
    transitionOperation: (reservation, status, resultDigest) => {
      const current = reservations.get(reservation.operation_key);

      if (
        current === undefined ||
        current.fencing_token !== reservation.fencing_token ||
        current.revision !== reservation.revision
      )
        throw new Error('test reservation fencing or revision mismatch');

      const updatedReservation: OperationReservation = {
        ...current,
        status,
        terminal_revision: current.revision + 1,
      };

      if (resultDigest !== undefined) Object.assign(updatedReservation, { result_digest: resultDigest });

      reservations.set(reservation.operation_key, updatedReservation);
    },
    consumeApproval: async () => undefined,
  });

  return createTestTrustedHostLauncherCapability({
    ...input,
    services: { governanceCapability, ...input.services },
  });
}

export function composeTrustedHost(input: TrustedHostCompositionInput, permitReservation = false) {
  return createTrustedHostComposition(trustedHostCapability(input, permitReservation));
}

export function authentication(operation: TrustedHostOperation = 'runtime.read') {
  return {
    schema: 'TrustedHostAuthentication/v1',
    repositoryRoot,
    repositoryId: config.repository.repository_id,
    projectIds: config.projects.map((entry) => entry.project_id).sort(),
    integrationsDigest: hostProject.integrations_digest,
    principal: 'principal-1',
    configRevision: config.config_revision,

    permittedOperations: [operation],
  } satisfies TrustedAuthentication;
}

export function observedServices(
  observe: () => void,
  resolve = (): TrustedProjectIdentity | null => identity(),
): TrustedHostServices {
  return {
    resolveIdentity: () => {
      observe();

      return resolve();
    },
    verifyApproval: () => {
      observe();

      return null;
    },
    runtimeRevision: () => {
      observe();

      return { sourceRevision: 'source-1', currentRevision: 1 };
    },
    casWriter: () => {
      observe();

      return { applied: true };
    },
  };
}
