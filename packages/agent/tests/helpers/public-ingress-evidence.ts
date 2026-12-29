import { buildGovernedWriteRequest, computeWriteOperationHash } from '../../src/contracts/public-ingress.ts';
import { expectReturned } from './expect-rejection.ts';
import { createGovernedEvidenceFixture } from './governed-evidence-fixture.ts';

// Synthetic ingress identities, independent of project issuance and Cedar authorization.
export const project = {
  repository_id: 'fixture-repository',
  registry_hash: 'a'.repeat(64),
  project_bindings: [{ project_id: 'fixture-project' }],
} as const;

export function evidence(now = Date.now()) {
  const fixture = createGovernedEvidenceFixture(project, now, expectReturned);
  const { receipt, intent, approval } = fixture;

  if (!receipt) throw new Error('Expected authorization receipt');
  const build = () => expectReturned(() => buildGovernedWriteRequest(intent, receipt, approval));

  return { ...fixture, receipt, build };
}

type Request = ReturnType<typeof buildGovernedWriteRequest>;

export function rebase(
  request: Request,
  changes: Partial<Request['authorization']>,
  approval: Partial<Request['approval']>,
) {
  const authorization = { ...request.authorization, ...changes };
  const { principal, role, tenant, project, resourceTenant, resourceProject, registry_hash } = authorization;

  const operation_hash = expectReturned(() =>
    computeWriteOperationHash({
      operation: request.operation,
      payload: request.payload,
      principal,
      role,
      tenant,
      project,
      resourceTenant,
      resourceProject,
      registryHash: registry_hash,
    }),
  );

  return {
    ...request,
    authorization: { ...authorization, operation_hash },
    approval: { ...request.approval, ...approval, operation_hash },
  };
}

export function liveView<T extends object, U extends object>(target: T, overrides: U, enabled = () => true) {
  let reads = 0;

  const proxy = new Proxy(target, {
    get(object, key) {
      reads++;
      const source = enabled() && Object.hasOwn(overrides, key) ? overrides : object;
      const value: unknown = Object.getOwnPropertyDescriptor(source, key)?.value;

      return value;
    },
  });

  return { proxy, reads: () => reads };
}

export const receiptFields = [
  'principal',
  'role',
  'action',
  'tenant',
  'project',
  'resourceTenant',
  'resourceProject',
  'registry_hash',
];

export const approvalFields = [
  'decision',
  'decision_id',
  'approver',
  'tenant',
  'project',
  'operation_hash',
  'approved_at',
  'expires_at',
];

export const requestMissing =
  "governed write request rejected:  must have required property 'operation';  must have required property 'payload';  must have required property 'authorization';  must have required property 'approval'";

export const authorizationMissing =
  "authorization request rejected:  must have required property 'principal';  must have required property 'role';  must have required property 'action';  must have required property 'tenant';  must have required property 'project';  must have required property 'resourceTenant';  must have required property 'resourceProject';  must have required property 'registryHash'";

export function directReceipt(operationHash: string, issuedAt: string) {
  return {
    schema: 'AuthorizationReceipt/v1',
    source: 'cedar',
    decision: 'allow',
    decision_id: 'decision-1',
    principal: 'principal-1',
    role: 'developer-orchestrator',
    action: 'write',
    tenant: project.repository_id,
    project: project.project_bindings[0].project_id,
    resourceTenant: project.repository_id,
    resourceProject: project.project_bindings[0].project_id,
    registry_hash: project.registry_hash,
    operation_hash: operationHash,
    issued_at: issuedAt,
  } as const;
}

export const scopeError = 'authorization resource is outside the principal tenant/project scope';
const approvalScope = 'approval scope does not match authorization scope';

export const invalidScopes = [
  [{ resourceTenant: 'other-tenant' }, {}, scopeError],
  [{ resourceProject: 'other-project' }, {}, scopeError],
  [{ registry_hash: 'B'.repeat(64) }, {}, /registry_hash/],
  [{}, { tenant: 'other-tenant' }, approvalScope],
  [{}, { project: 'other-project' }, approvalScope],
] as const;

export function evidenceTimes(request: Request, now: number) {
  const time = (offset: number) => new Date(now + offset).toISOString();

  const at = (issued: number | null, approved: number | null, verified: number | null, expires: number | null) => ({
    ...request,
    authorization: {
      ...request.authorization,
      issued_at: issued === null ? request.authorization.issued_at : time(issued),
    },
    approval: {
      ...request.approval,
      approved_at: approved === null ? request.approval.approved_at : time(approved),
      verified_at: verified === null ? request.approval.verified_at : time(verified),
      expires_at: expires === null ? request.approval.expires_at : time(expires),
    },
  });

  const future = 'governed write evidence is from the future';
  const expired = 'approval evidence is expired';
  const stale = 'governed write evidence is stale';
  const futureBoundary = at(60000, 60000, 60000, 120000);
  const expiredBoundary = at(-2000, -1000, -1000, 0);

  return {
    futureBoundary,
    expiredBoundary,
    valid: [futureBoundary, at(-300000, -300000, -300000, 60000), at(-1000, 1000, 1000, 1000)],
    invalid: [
      [at(-400000, -1000, -1000, 60000), stale],
      [expiredBoundary, expired],
      [at(-3000, -1000, 3000, 2000), expired],
      [at(-3000, -1000, -2000, 60000), 'approval verification predates approval evidence'],
      [at(120000, null, null, null), future],
      [at(null, null, 120000, 240000), future],
      [at(null, 120000, null, 240000), future],
      [at(-1000, -2000, null, 60000), 'approval evidence predates authorization receipt'],
      [at(-400000, -399000, null, 60000), stale],
      [at(-2000, -1000, null, -1), expired],
      [at(-2000, 1000, null, 500), expired],
    ] as const,
  };
}
