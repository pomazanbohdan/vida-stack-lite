import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';
import { configuredTestContext } from './configured-context.ts';
import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import * as runtime from '../src/index.ts';
import type { RuntimeEnvelope } from '../src/contracts/envelopes.ts';
import { expectReturned } from './helpers/expect-rejection.ts';

const { repositoryRoot, config, context } = configuredTestContext();

function requiredProjectId(): string {
  const projectId = context.project_ids[0];

  if (!projectId) throw new Error('Configured test context has no project ID.');

  return projectId;
}

type ZombiesCategory = 'Zero' | 'One' | 'Many' | 'Boundary' | 'Interface' | 'Exception' | 'Simple';
// Candidate references never establish reviewed applicability or execution.
// The function audit owns those bindings and their Source/test/config hashes.

type ScenarioCandidate = Readonly<{ status: 'unreviewed'; reference?: string }>;

type CategoryEvidence = Readonly<Record<ZombiesCategory, ScenarioCandidate>>;

const categories: readonly ZombiesCategory[] = Object.freeze([
  'Zero',
  'One',
  'Many',
  'Boundary',
  'Interface',
  'Exception',
  'Simple',
]);

const publicExports: readonly (keyof typeof runtime)[] = Object.freeze([
  'LifecycleStateError',
  'PATH_PROFILE_KEYS',
  'PersistentSessionHandoffStore',
  'RuntimeConfigError',
  'RuntimeInitializationBindingError',
  'WorkspaceIdentityError',
  'advanceSessionWorkflowHandoff',
  'advanceSessionWorkflowHandoffFromConfig',
  'assertCanonicalJsonValue',
  'bindProjectInitialization',
  'bindRuntimeInitialization',
  'buildDeliveryReceipt',
  'buildDevelopmentTaskPacket',
  'buildFailureArtifact',
  'buildGovernedWriteRequest',
  'buildImplementationResult',
  'buildRuntimeAssuranceContext',
  'buildTesterInstruction',
  'canonicalJson',
  'canonicalJsonDigest',
  'canonicalRepositoryRoot',
  'candidateIsolationGap',
  'compactRuntimeAssuranceContext',
  'compileConfiguredEdictumWorkflow',
  'compileDevelopmentWorkflow',
  'computeEdictumWorkflowApprovalEvidenceDigest',
  'computeWriteOperationHash',
  'consumeRuntimeEnvelope',
  'correctiveAssignmentAuthorizationSchema',
  'correctiveExecutionPlanSchema',
  'correctiveExecutionSchema',
  'createConfiguredEdictumWorkflow',
  'createFileWorkflowHostCapability',
  'createDeliveryEvidenceAuthority',
  'createConfiguredMastra',
  'createRuntimeKernel',
  'createRuntimeKernelHost',
  'deriveWorkspaceId',
  'detectNativeNoFollowCapability',
  'executeDocumentationClearFromWork',
  'executeDocumentationClearOperation',
  'finalAssurancePacketSchema',
  'finalAssurancePreparationSchema',
  'finalAssuranceReverseSchema',
  'finalAssuranceReviewSchema',
  'finalAssuranceStateSchema',
  'loadProjectContext',
  'loadProjectSetContext',
  'loadRuntimeConfig',
  'localToolEnvelope',
  'nativeNoFollowAvailable',
  'normalizeProjectIds',
  'openConfiguredSessionHandoffStore',
  'prepareDeliveryInstruction',
  'prepareSessionWorkflowHandoff',
  'prepareSessionWorkflowHandoffFromConfig',
  'produceDocumentationClearCheckpoint',
  'projectBindingFor',
  'projectMayScopeRepositoryPath',
  'requireNativeNoFollowCapability',
  'resolveAgentRoleProfile',
  'resolveConfigPath',
  'resolvePathProfile',
  'resolveProjectForRepositoryPath',
  'resolveProjectPathMembership',
  'resolveSelectedProjectForRepositoryPath',
  'resolveProviderWorkItemKind',
  'retryDevelopmentTaskPacket',
  'runtimeConfigDigest',
  'sanitizeDiagnostic',
  'selectWorkflow',
  'sessionHandoffDatabasePath',
  'statusDelta',
  'transitionLifecycleState',
  'validateAuthorizationRequest',
  'validateCandidateIsolation',
  'validateDeliveryReceipt',
  'validateDocumentationClearCheckpoint',
  'validateDevelopmentStagePacket',
  'validateGovernedWriteIntent',
  'validateGovernedWriteRequest',
  'validateImplementationResult',
  'validateLifecycleAggregate',
  'validateLifecycleProgress',
  'validateProjectContext',
  'validateResolvedPathProfile',
  'validateRuntimeAssuranceContext',
  'validateRuntimeConfig',
  'validateRuntimeEnvelope',
  'validateSessionAgentOutcome',
  'validateSessionWorkflowHandoffFromConfig',
  'validateStatusDelta',
  'validateWorkflowConfiguration',
  'verifyDocumentationClearReference',
]);

function categoryEvidence(testFile: string, titles: Readonly<Record<ZombiesCategory, string>>): CategoryEvidence {
  return Object.freeze({
    Zero: Object.freeze({ status: 'unreviewed', reference: `${testFile} > ${titles.Zero}` }),
    One: Object.freeze({ status: 'unreviewed', reference: `${testFile} > ${titles.One}` }),
    Many: Object.freeze({ status: 'unreviewed', reference: `${testFile} > ${titles.Many}` }),
    Boundary: Object.freeze({ status: 'unreviewed', reference: `${testFile} > ${titles.Boundary}` }),
    Interface: Object.freeze({ status: 'unreviewed', reference: `${testFile} > ${titles.Interface}` }),
    Exception: Object.freeze({ status: 'unreviewed', reference: `${testFile} > ${titles.Exception}` }),
    Simple: Object.freeze({ status: 'unreviewed', reference: `${testFile} > ${titles.Simple}` }),
  });
}

const projectContextEvidence = categoryEvidence('tests/project-context-boundary.test.ts', {
  Zero: 'canonicalizes task project ids without changing project identity',
  One: 'binds an exact multi-project context without a primary project',
  Many: 'binds an exact multi-project context without a primary project',
  Boundary: 'resolves deepest project membership and requires a selected member for shared roots',
  Interface: 'binds an exact multi-project context without a primary project',
  Exception: 'rejects unsafe repository-relative path forms',
  Simple: 'canonicalizes task project ids without changing project identity',
});

const sessionHandoffEvidence = categoryEvidence('tests/session-handoff.test.ts', {
  Zero: 'rejects stale or altered handoff and malformed reports',
  One: 'collects reports for configured %s flow by complete waves',
  Many: 'requires every ordered parallel report before releasing the next wave',
  Boundary: 'rejects forged work, attempt, scope, order and simulated tool result bindings',
  Interface: 'collects reports for configured %s flow by complete waves',
  Exception: 'a reported failure blocks the next wave',
  Simple: 'collects reports for configured %s flow by complete waves',
});

const configuredHandoffEvidence = categoryEvidence('tests/run-entrypoint.test.ts', {
  Zero: 'blocks before workflow selection when the trusted initialization binding is absent',
  One: 'accepts a repeatable exact project set before trusted-host binding',
  Many: 'accepts a repeatable exact project set before trusted-host binding',
  Boundary: 'does not use process environment as project or thread authority',
  Interface: 'requires every explicit argument and rejects raw authority inputs',
  Exception: 'blocks before workflow selection when the trusted initialization binding is absent',
  Simple: 'keeps CLI validation, workflow selection, CAS and report handling bound to one attempt',
});

const persistentHandoffEvidence = categoryEvidence('tests/bun/persistent-session-handoff.test.ts', {
  Zero: 'only current v1 session rows are readable',
  One: 'derives one state file from root YAML work root',
  Many: 'restart after a committed partial report exposes only the unissued peer',
  Boundary: 'CAS and identity reject duplicate, stale and foreign writes',
  Interface: 'prepare-or-resume binds the original scope and selection',
  Exception: 'restart exposes an issued outcome as uncertain and refuses reissue',
  Simple: 'derives one state file from root YAML work root',
});

const initializationEvidence = categoryEvidence('tests/bun/runtime-initialization.test.ts', {
  Zero: 'fails closed when the host store or persisted receipt does not match deterministic workspace identity',
  One: 'same workspace binding is idempotent under concurrent callers',
  Many: 'same workspace binding is idempotent under concurrent callers',
  Boundary: 'foreign or stale receipt is rejected without replacing the pending bytes',
  Interface: 'derives one stable workspace ID for normalized spelling and different IDs for another checkout',
  Exception: 'competing workspace is denied after the first bind',
  Simple: 'derives one stable workspace ID for normalized spelling and different IDs for another checkout',
});

const persistentExports = Object.freeze([
  'PersistentSessionHandoffStore',
  'openConfiguredSessionHandoffStore',
  'sessionHandoffDatabasePath',
]);

const initializationExports = Object.freeze([
  'RuntimeInitializationBindingError',
  'bindRuntimeInitialization',
  'WorkspaceIdentityError',
  'canonicalRepositoryRoot',
  'deriveWorkspaceId',
]);

const sessionHandoffExports = Object.freeze([
  'advanceSessionWorkflowHandoff',
  'prepareSessionWorkflowHandoff',
  'validateSessionAgentOutcome',
]);

const configuredHandoffExports = Object.freeze([
  'advanceSessionWorkflowHandoffFromConfig',
  'prepareSessionWorkflowHandoffFromConfig',
  'validateSessionWorkflowHandoffFromConfig',
]);

const projectContextExports = Object.freeze([
  'loadProjectSetContext',
  'normalizeProjectIds',
  'projectBindingFor',
  'projectMayScopeRepositoryPath',
  'resolveProjectForRepositoryPath',
  'resolveProjectPathMembership',
  'resolveSelectedProjectForRepositoryPath',
]);

const documentationClearEvidence = categoryEvidence('tests/documentation-clear-boundary.test.ts', {
  Zero: 'Zero: CLEAR rejects missing baseline and absent accepted work scope',
  One: 'One: CLEAR public APIs create and verify one bound closeout',
  Many: 'Many: CLEAR cycles advance and reject an older generation',
  Boundary: 'Boundary: CLEAR rejects unsafe scope and reference paths',
  Interface: 'Interface: CLEAR checkpoints retain typed public identity and digest',
  Exception: 'Exception: CLEAR detects changed document and checkpoint bytes',
  Simple: 'Simple: CLEAR creates a valid baseline for an ordinary scope',
});

const documentationClearExports = Object.freeze([
  'executeDocumentationClearFromWork',
  'executeDocumentationClearOperation',
  'produceDocumentationClearCheckpoint',
  'validateDocumentationClearCheckpoint',
  'verifyDocumentationClearReference',
]);

const currentExportEvidence: Record<string, CategoryEvidence> = {};

for (const [names, evidence] of [
  [persistentExports, persistentHandoffEvidence],
  [initializationExports, initializationEvidence],
  [sessionHandoffExports, sessionHandoffEvidence],
  [configuredHandoffExports, configuredHandoffEvidence],
  [projectContextExports, projectContextEvidence],
  [documentationClearExports, documentationClearEvidence],
] as const) {
  for (const name of names) {
    if (Object.hasOwn(currentExportEvidence, name)) throw new Error('duplicate export evidence: ' + name);
    currentExportEvidence[name] = evidence;
  }
}

Object.freeze(currentExportEvidence);

const unreviewed = Object.freeze({ status: 'unreviewed' } as const);

const publicUnreviewedEvidence: CategoryEvidence = Object.freeze({
  Zero: unreviewed,
  One: unreviewed,
  Many: unreviewed,
  Boundary: unreviewed,
  Interface: unreviewed,
  Exception: unreviewed,
  Simple: unreviewed,
});

const matrixEntries: readonly (readonly [string, CategoryEvidence])[] = publicExports.map((name) => [
  name,
  currentExportEvidence[name] ?? publicUnreviewedEvidence,
]);

const matrix: Readonly<Record<string, CategoryEvidence>> = Object.freeze(Object.fromEntries(matrixEntries));

function validEnvelope(): RuntimeEnvelope {
  return {
    schema: 'RuntimeEnvelope/v1',
    kind: 'quality-check',
    operation: 'read',
    sourceRevision: 'source-1',
    expectedRevision: 1,
    payload: {},
  };
}

describe('machine-checked public export ZOMBIES matrix', () => {
  test('Interface: inventories the exact public runtime surface and every category cell', () => {
    const names = [...publicExports].sort();
    const categoryNames = [...categories].sort();
    expect(Object.keys(runtime).sort()).toEqual(names);
    expect(Object.keys(matrix).sort()).toEqual(names);
    const exported = new Set<string>(names);

    for (const name of Object.keys(currentExportEvidence)) expect(exported.has(name), name).toBe(true);

    for (const name of publicExports) {
      const evidence = matrix[name];
      expect(evidence, name).toBeDefined();

      if (!evidence) throw new Error(`missing ZOMBIES matrix row: ${name}`);
      expect(runtime[name], name).toBeDefined();
      expect(Object.keys(evidence).sort(), name).toEqual(categoryNames);

      for (const category of categories) {
        const candidate = evidence[category];
        expect(candidate.status, name + '/' + category).toBe('unreviewed');

        if (Object.hasOwn(currentExportEvidence, name))
          expect(candidate.reference, name + '/' + category).toMatch(/^tests\/.+\.test\.ts > .+/);
        else expect(candidate).toEqual({ status: 'unreviewed' });
      }
    }
  });

  test('Zero: empty public inputs fail closed', () => {
    expect(() => runtime.validateRuntimeConfig(null, repositoryRoot)).toThrow(
      'runtime config validation failed: / must be object',
    );
    assert.throws(() => runtime.validateRuntimeEnvelope(null), { message: /runtime envelope rejected/ });
    expect(() => runtime.validateAuthorizationRequest({})).toThrow('authorization request rejected:');
    expect(() => runtime.resolveConfigPath(repositoryRoot, '')).toThrow('config path must be repository-relative');
  });

  test('One: one authority snapshot composes one valid project and workflow', () => {
    expect(config.schema).toBe('AgentRuntimeConfig/v1');
    expect(runtime.validateRuntimeConfig(config, repositoryRoot).schema).toBe('AgentRuntimeConfig/v1');
    expect(runtime.validateProjectContext(context, repositoryRoot)).toBe(context);
    expect(
      runtime.selectWorkflow(config, {
        team: 'default-development',
        kind: 'research',
        intent: 'information_research',
        project: requiredProjectId(),
        risk_flags: [],
        labels: [],
      }).workflow_id,
    ).toBe('information_research_light');

    const request = {
      principal: 'principal-1',
      role: 'developer',
      action: 'write' as const,
      tenant: 'tenant-1',
      project: 'project-1',
      resourceTenant: 'tenant-1',
      resourceProject: 'project-1',
      registryHash: 'a'.repeat(64),
      operationHash: 'b'.repeat(64),
    };

    const returned = expectReturned(() => runtime.validateAuthorizationRequest(request));
    expect(returned).not.toBeNull();
    expect(returned).toBeTypeOf('object');
    expect(Array.isArray(returned)).toBe(false);
    expect(returned).toEqual(request);
    expect(returned).not.toBe(request);
    expect(Object.isFrozen(returned)).toBe(true);
    request.principal = 'changed-after-validation';
    expect(returned.principal).toBe('principal-1');
    expect(returned.action).toBe('write');
    expect(returned.registryHash).toBe('a'.repeat(64));
    expect(returned.operationHash).toBe('b'.repeat(64));
    expect(() => runtime.validateAuthorizationRequest({ ...request, registryHash: 'A'.repeat(64) })).toThrow(
      'authorization request rejected: /registryHash must match pattern "^[a-f0-9]{64}$"',
    );
  });

  test('Many: repeated public computations remain deterministic and isolated', () => {
    const digests = Array.from({ length: 64 }, () => runtime.runtimeConfigDigest(config));
    expect(new Set(digests).size).toBe(1);

    const envelopes = Array.from({ length: 64 }, () => {
      const input = validEnvelope();
      const returned = expectReturned(() => runtime.validateRuntimeEnvelope(input));
      expect(returned).toEqual(input);
      expect(returned).not.toBe(input);
      expect(returned.payload).not.toBe(input.payload);

      return returned;
    });

    expect(envelopes).toHaveLength(64);
    expect(new Set(envelopes).size).toBe(64);
  });

  test('Boundary: traversal and stale revision edges are rejected', () => {
    expect(() => runtime.resolveConfigPath(repositoryRoot, '../escape.yml')).toThrow(
      'config path contains an unsafe path segment',
    );
    assert.throws(
      () =>
        runtime.consumeRuntimeEnvelope(validEnvelope(), {
          sourceRevision: 'source-2',
          currentRevision: 1,
        }),
      { message: /runtime envelope source revision is stale/ },
    );
    expect(() =>
      runtime.consumeRuntimeEnvelope(validEnvelope(), {
        sourceRevision: 'source-1',
        currentRevision: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toThrow(/invalid/);
  });

  test('Exception: non-data values and absent kernel capability cannot escape fail-closed handling', async () => {
    expect(() => runtime.assertCanonicalJsonValue(1n)).toThrow('non-canonical JSON value at $');
    const cycle = {};
    Object.assign(cycle, { self: cycle });
    expect(() => runtime.assertCanonicalJsonValue(cycle)).toThrow('cyclic JSON value at $.self');
    const untrustedHost = {};

    const kernelAttempt = callWithUntrustedArguments(runtime.createRuntimeKernel, [repositoryRoot, untrustedHost]);

    await Promise.resolve(expect(Promise.resolve(kernelAttempt)).rejects.toThrow(/capability|host/i));
  });

  test('Simple: nominal envelope and configuration contracts remain directly usable', () => {
    const envelope = validEnvelope();

    const consumed = expectReturned(() =>
      runtime.consumeRuntimeEnvelope(envelope, {
        sourceRevision: 'source-1',
        currentRevision: 1,
      }),
    );

    expect(consumed).toEqual(envelope);
    expect(consumed).not.toBe(envelope);
    expect(runtime.validateCandidateIsolation(config)).toBeUndefined();
    expect(
      runtime.computeEdictumWorkflowApprovalEvidenceDigest({
        schema: 'EdictumWorkflowApproval/v1',
        stage_id: 'test-stage',
        approval_id: 'test-approval',
        approver: 'test-approver',
        operation_hash: 'a'.repeat(64),
        tenant: context.repository_id,
        project: requiredProjectId(),
        approved_at: '2026-10-11T00:00:00.000Z',
        expires_at: '2026-10-11T00:01:00.000Z',
      }),
    ).toMatch(/^[a-f0-9]{64}$/);
  });
});
