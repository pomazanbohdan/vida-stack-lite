import { expect, spyOn, test } from 'bun:test';
import * as cedarWasm from '@cedar-policy/cedar-wasm/nodejs';
import { validate } from '@cedar-policy/cedar-wasm/nodejs';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import canonicalize from 'canonicalize';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import {
  assertConfiguredCedarPolicy,
  authorizeProject,
  createConfiguredProjectAuthorizer,
  validateCedarPolicySet,
} from '../src/authorization/cedar-boundary.ts';
import { type ProjectAuthorizationRequest, type TrustedProjectIdentity } from '../src/contracts/public-ingress.ts';
import {
  loadProjectSetContext,
  requireAbsoluteRepositoryRoot,
  validateResolvedPathProfile,
} from '../src/config/project-context.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.ts';
import { configuredTestContext } from './configured-context.ts';
import { expectReturned } from './helpers/expect-rejection.ts';

const schema =
  'entity User; entity Group; entity Project; action read appliesTo { principal: User, resource: Project };';

test('Cedar 4.13 keeps invalid action applicability as a warning and candidate startup rejects it', () => {
  const policy = 'permit(principal is Group, action == Action::"read", resource);';
  const result = validate({ schema, policies: { staticPolicies: policy } });
  expect(result.type).toBe('success');

  if (result.type !== 'success') throw new Error('Cedar fixture validation failed');
  expect(result.validationErrors).toHaveLength(0);

  const applicabilityWarning = result.validationWarnings.find((warning) =>
    warning.error.message.includes('unable to find an applicable action given the policy scope constraints'),
  );

  expect(applicabilityWarning).toBeDefined();
  expect(() => assertConfiguredCedarPolicy(policy, schema)).toThrow(/semantic validation failed/);
});

test('configured validation keeps valid policy and rejects successful responses with semantic errors', () => {
  expect(() =>
    assertConfiguredCedarPolicy('permit(principal is User, action == Action::"read", resource);', schema),
  ).not.toThrow();

  const invalidAttributePolicy =
    'permit(principal is User, action == Action::"read", resource) when { principal.missing == "alice" };';

  const validation = validate({ schema, policies: { staticPolicies: invalidAttributePolicy } });
  expect(validation.type).toBe('success');

  if (validation.type !== 'success') throw new Error('Cedar fixture validation failed');
  expect(validation.validationErrors.length).toBeGreaterThan(0);
  expect(() => assertConfiguredCedarPolicy(invalidAttributePolicy, schema)).toThrow(/semantic validation failed/);
});

test('configured validation permits an impossible-condition warning with no semantic errors', () => {
  const warningPolicy = 'permit(principal is User, action == Action::"read", resource) when { false };';
  const result = validate({ schema, policies: { staticPolicies: warningPolicy } });
  expect(result.type).toBe('success');

  if (result.type !== 'success') throw new Error('Cedar fixture validation failed');
  expect(result.validationErrors).toHaveLength(0);
  expect(result.validationWarnings.length).toBeGreaterThan(0);
  expect(
    result.validationWarnings.some((warning) =>
      warning.error.message.includes('unable to find an applicable action given the policy scope constraints'),
    ),
  ).toBe(false);
  expect(() => assertConfiguredCedarPolicy(warningPolicy, schema)).not.toThrow();
});

test('configured validation rejects malformed policy and schema at their parse boundaries', () => {
  const policy = 'permit(principal is User, action == Action::"read", resource);';
  expect(() => assertConfiguredCedarPolicy('not cedar', schema)).toThrow('configured Cedar policy is invalid');
  expect(() => assertConfiguredCedarPolicy(policy, 'not a schema')).toThrow('configured Cedar schema is invalid');
  expect(() => assertConfiguredCedarPolicy(policy, schema)).not.toThrow();
});

test('configured validation fails closed on a validation failure envelope after successful parsing', () => {
  const policy = 'permit(principal is User, action == Action::"read", resource);';
  const validation = spyOn(cedarWasm, 'validate').mockReturnValue({ type: 'failure', errors: [], warnings: [] });

  try {
    expect(() => assertConfiguredCedarPolicy(policy, schema)).toThrow(
      'configured Cedar policy/schema semantic validation failed',
    );
    expect(validation).toHaveBeenCalledTimes(1);
  } finally {
    validation.mockRestore();
  }

  expect(() => assertConfiguredCedarPolicy(policy, schema)).not.toThrow();
});

test('configured authorizer validates Cedar from an authentic loaded repository configuration', async () => {
  const deadline = performance.now() + 5_000;
  const { repositoryRoot, config } = configuredTestContext();
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'vida-cedar-validation-'));
  let succeeded = false;

  try {
    const files = [
      'AGENTS.md',
      'AGENT.sidecar.md',
      'agent-runtime.config.v1.yaml',
      'docs/agent-instructions/documentation-policy.v1.json',
    ];

    for (const relative of files) {
      const destination = path.join(fixtureRoot, relative);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(path.join(repositoryRoot, relative), destination);
    }

    const alteredConfig = {
      ...config,
      authorization: {
        ...config.authorization,
        cedar: { ...config.authorization.cedar, policy: 'permit {' },
      },
    };
    // Keep the shallow embedded-policy marker while making Cedar parsing fail.

    await writeFile(
      path.join(fixtureRoot, 'agent-runtime.config.v1.yaml'),
      stringifyYaml(alteredConfig, { lineWidth: 0 }),
    );

    const loadedConfig = loadRuntimeConfig(fixtureRoot);
    expect(() => createConfiguredProjectAuthorizer(fixtureRoot, loadedConfig)).toThrow(
      'configured Cedar policy is invalid',
    );
    succeeded = true;
  } finally {
    if (succeeded && performance.now() < deadline) rmSync(fixtureRoot, { recursive: true, force: true });
    else console.error(`Retained Cedar configuration fixture: ${fixtureRoot}`);
  }
}, 5_000);

const completenessContext = configuredTestContext();
const repositoryRoot = completenessContext.repositoryRoot;
const config = completenessContext.config;
const project = completenessContext.context;

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Expected ${label}.`);

  return value;
}

const projectBinding = required(project.project_bindings[0], 'a configured project binding');

function authorizationRequest(operationHash?: string): ProjectAuthorizationRequest {
  const request: ProjectAuthorizationRequest = {
    principal: 'principal-1',
    role: 'developer-orchestrator',
    action: 'write',
    tenant: project.repository_id,
    project: projectBinding.project_id,
    resourceTenant: project.repository_id,
    resourceProject: projectBinding.project_id,
    registryHash: project.registry_hash,
  };

  if (operationHash) Object.assign(request, { operationHash });

  return request;
}

function identity(): TrustedProjectIdentity {
  return Object.freeze({
    schema: 'TrustedProjectIdentity/v1',
    source: 'authenticated-context',
    principal: 'principal-1',
    role: 'developer-orchestrator',
    tenant: project.repository_id,
    project: projectBinding.project_id,
    registry_hash: project.registry_hash,
  });
}

type IdentityChange = Partial<Record<keyof TrustedProjectIdentity, string>>;

function identityWithChanges(changes: IdentityChange) {
  const value = { ...identity() };

  for (const [key, replacement] of Object.entries(changes))
    Object.defineProperty(value, key, { configurable: true, enumerable: true, value: replacement });

  return value;
}

function isUnknownFunction<T>(value: (...args: never[]) => T): value is (...args: unknown[]) => T {
  return typeof value === 'function';
}

function invokeUntrusted<T>(
  target: (...args: never[]) => T,
  ...invocation: [readonly unknown[]] | [unknown, readonly unknown[]]
): T {
  const [receiver, args] = invocation.length === 1 ? [undefined, invocation[0]] : invocation;

  if (!isUnknownFunction<T>(target)) throw new TypeError('untrusted call target is not a function');

  return target.call(receiver, ...args);
}

const deniedClaims = {
  decision: 'deny' as const,
  diagnostics: ['authorization claims do not satisfy the configured project boundary'],
};

function checkClaimBoundaries(request: ProjectAuthorizationRequest, trusted: TrustedProjectIdentity) {
  const { policy, schema_text } = config.authorization.cedar;
  const context = [project, repositoryRoot, policy, schema_text] as const;

  const invalidIdentity = (changes: IdentityChange, input = request) =>
    invokeUntrusted(authorizeProject, [input, identityWithChanges(changes), ...context]);

  expect(invalidIdentity({ role: 'viewer' }, { ...request, role: 'viewer' })).toEqual({
    decision: 'deny',
    diagnostics: [],
  });

  for (const change of [
    { schema: 'TrustedProjectIdentity/v2' },
    { source: 'untrusted-context' },
    { principal: 'other-value' },
    { role: 'other-value' },
    { tenant: 'other-value' },
    { project: 'other-value' },
    { registry_hash: 'b'.repeat(64) },
  ])
    expect(invalidIdentity(change)).toEqual(deniedClaims);

  for (const change of [
    { tenant: 'other-tenant', resourceTenant: 'other-tenant' },
    { project: 'other-project', resourceProject: 'other-project' },
    { resourceTenant: 'other-tenant' },
    { resourceProject: 'other-project' },
    { registryHash: 'b'.repeat(64) },
  ])
    expect(authorizeProject({ ...request, ...change }, trusted, ...context)).toEqual(deniedClaims);

  // Even matching caller and identity claims cannot extend the issued scope.
  for (const [input, changes] of [
    [{ tenant: 'other-tenant' }, { tenant: 'other-tenant' }],
    [{ project: 'other-project' }, { project: 'other-project' }],
    [{ resourceTenant: 'other-tenant' }, {}],
    [{ resourceProject: 'other-project' }, {}],
    [{ registryHash: 'b'.repeat(64) }, {}],
    [{}, { registry_hash: 'b'.repeat(64) }],
  ] as const)
    expect(invalidIdentity(changes, { ...request, ...input })).toEqual(deniedClaims);
}

function checkAuthorizationReceipt(request: ProjectAuthorizationRequest, trusted: TrustedProjectIdentity) {
  const { policy, schema_text } = config.authorization.cedar;
  const rules = [repositoryRoot, policy, schema_text] as const;
  const json = required(canonicalize(request), 'canonical authorization');
  const digest = createHash('sha256').update(json).digest('hex');
  const allowed = authorizeProject(request, trusted, project, ...rules);
  expect(allowed).toMatchObject({ decision: 'allow', diagnostics: ['policy1'] });
  expect(canonicalize(request)).toBe(json);
  expect(allowed.receipt).toMatchObject({
    schema: 'AuthorizationReceipt/v1',
    source: 'cedar',
    decision: 'allow',
    principal: trusted.principal,
    role: trusted.role,
    tenant: trusted.tenant,
    project: trusted.project,
    action: 'write',
    resourceTenant: project.repository_id,
    resourceProject: projectBinding.project_id,
    registry_hash: project.registry_hash,
    operation_hash: request.operationHash,
    decision_id: 'cedar-' + digest.slice(0, 24),
  });
  expect(required(allowed.receipt, 'authorization receipt').decision_id).toMatch(/^cedar-[a-f0-9]{24}$/);
  expect(authorizeProject(request, trusted, { ...project }, ...rules)).toEqual({
    decision: 'deny',
    diagnostics: ['GAP-RTNEW-PATH-PROFILE-001: project context must be issued by loadProjectSetContext'],
  });

  const { operationHash: _ignored, ...withoutHash } = request;
  const read = authorizeProject({ ...withoutHash, action: 'read' }, trusted, project, ...rules);
  expect(read).toMatchObject({ decision: 'allow', diagnostics: ['policy0'] });
  expect(read).not.toHaveProperty('receipt');
  expect(authorizeProject(withoutHash, trusted, project, ...rules)).toEqual(deniedClaims);
}

test('Cedar capabilities fail closed on malformed boundaries', () => {
  expect(expectReturned(() => validateCedarPolicySet('permit(principal, action, resource);'))).toEqual({
    valid: true,
    diagnostics: [],
  });
  expect(() => invokeUntrusted(requireAbsoluteRepositoryRoot, [null])).toThrow(/absolute/);
  expect(() => validateResolvedPathProfile(null, repositoryRoot)).toThrow(/issued/);
  const invalidCedar = expectReturned(() => validateCedarPolicySet('not cedar'));
  expect(invalidCedar).toMatchObject({ valid: false });
  expect(Array.isArray(invalidCedar.diagnostics)).toBe(true);
  expect(invalidCedar.diagnostics[0]).toBeTypeOf('string');
  expect(invalidCedar.diagnostics[0]).toMatch(/parse|token|input/i);
  const authorize = expectReturned(() => createConfiguredProjectAuthorizer(repositoryRoot, config));
  expect(authorize).toBeTypeOf('function');

  const { policy, schema_text } = config.authorization.cedar;
  const request = authorizationRequest('a'.repeat(64));
  const trusted = identity();

  for (const [candidate, definition] of [
    [policy, 'invalid schema'],
    ['not cedar', schema_text],
  ] as const) {
    const result = authorizeProject(request, trusted, project, repositoryRoot, candidate, definition);
    expect(result).toMatchObject({ decision: 'deny' });
    expect(Array.isArray(result.diagnostics)).toBe(true);
    expect(result.diagnostics.length).toBeGreaterThan(0);

    if (candidate === 'not cedar') {
      expect(result.diagnostics[0]).toBeTypeOf('string');
      expect(result.diagnostics[0]).toMatch(/parse|token|input/i);
    }
  }

  expect(authorize(request, trusted, project)).toMatchObject({ decision: 'allow' });
  checkAuthorizationReceipt(request, trusted);
  checkClaimBoundaries(request, trusted);
  expect(authorize({}, identity(), project)).toMatchObject({ decision: 'deny' });
  expect(authorize(request, undefined, project)).toEqual(deniedClaims);
  expect(authorize(request, trusted, undefined)).toEqual(deniedClaims);
  expect(authorize(authorizationRequest('a'.repeat(64)), identity(), undefined)).toEqual(deniedClaims);
  expect(() =>
    createConfiguredProjectAuthorizer(repositoryRoot, {
      ...config,
      authorization: { ...config.authorization, cedar: { ...config.authorization.cedar, policy: 'not cedar' } },
    }),
  ).toThrow('runtime config must come from loadRuntimeConfig');
  expect(() => createConfiguredProjectAuthorizer(path.resolve(repositoryRoot, 'agent-runtime-new'), config)).toThrow(
    'runtime config is not bound to the repository root',
  );
});

test('Cedar membership independently bounds both projects in an authentic multi-project context', () => {
  const projectIds = config.projects.map((entry) => entry.project_id);
  expect(projectIds.length).toBeGreaterThan(1);
  const context = loadProjectSetContext(repositoryRoot, config, project.repository_id, projectIds);
  const permissivePolicy = 'permit(principal, action, resource);';
  const request = authorizationRequest('a'.repeat(64));

  const authorize = (requestChange: Partial<ProjectAuthorizationRequest>) => {
    const changed = { ...request, ...requestChange };

    return authorizeProject(
      changed,
      { ...identity(), tenant: changed.tenant, project: changed.project },
      context,
      repositoryRoot,
      permissivePolicy,
      config.authorization.cedar.schema_text,
    );
  };
  // Every selected principal/resource pair is valid; another selected binding must not cause denial.

  for (const principalProject of projectIds)
    for (const resourceProject of projectIds) {
      const result = authorize({ project: principalProject, resourceProject });
      expect(result).toMatchObject({ decision: 'allow', receipt: { operation_hash: request.operationHash } });
    }
  // Matching trusted identity and permissive policy cannot waive either configured membership boundary.

  for (const change of [{ project: 'outside-selected-projects' }, { resourceProject: 'outside-selected-projects' }])
    expect(authorize(change)).toEqual({
      decision: 'deny',
      diagnostics: ['authorization claims do not satisfy the configured project boundary'],
    });
});
