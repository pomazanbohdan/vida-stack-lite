import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { callWithUntrustedArguments } from './untrusted-call.ts';
import { isFunctionValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { expectAsyncReturned } from './expect-rejection.ts';
import {
  computeEdictumWorkflowApprovalEvidenceDigest,
  createConfiguredEdictumWorkflow,
  createTestWorkflowHostCapability,
  createWorkflowHostAuthenticationProofForCompositionRoot,
  type EdictumWorkflowApprovalReceiptInput,
  type EdictumWorkflowApprovalReceipt,
  type WorkflowApprovalBinding,
  type WorkflowHostCapability,
} from '../../src/governance/edictum-boundary.js';
import {
  workflow,
  operation,
  operationFor,
  receipt,
  pendingWriteWorkflow,
  configurationPath,
  withProject,
  observedFailure,
  repositoryRoot,
} from './edictum-workflow-completeness-fixture.ts';

function isApprovalInput(
  value: Record<keyof EdictumWorkflowApprovalReceiptInput, string>,
): value is EdictumWorkflowApprovalReceiptInput {
  return (
    value.schema === 'EdictumWorkflowApproval/v1' &&
    isStringValue(value.stage_id) &&
    isStringValue(value.approval_id) &&
    isStringValue(value.approver) &&
    isStringValue(value.operation_hash) &&
    isStringValue(value.tenant) &&
    isStringValue(value.project) &&
    isStringValue(value.approved_at) &&
    isStringValue(value.expires_at)
  );
}

export async function rewind() {
  const candidate = workflow();
  const writeStage = candidate.definition.stages.find((stage) => stage.id === 'governed-write');
  const readStage = candidate.definition.stages.find((stage) => stage.id === 'read-evidence');

  if (!writeStage || !readStage) throw new Error('configured workflow omitted a required evidence stage');
  const writeCall = { toolName: 'runtime.write', args: operation };

  const recordRead = async (source: string) => {
    await candidate.runtime.setStage(candidate.session, readStage.id);
    await candidate.runtime.recordResult(
      candidate.session,
      readStage.id,
      { toolName: 'runtime.read', args: {} },
      { accepted: 'true', source },
    );
  };

  await recordRead('before-write-rewind');
  await candidate.runtime.setStage(candidate.session, writeStage.id);
  await candidate.runtime.recordApproval(candidate.session, 'governed-write-approval');
  await candidate.runtime.recordResult(candidate.session, writeStage.id, writeCall, { accepted: 'true' });
  const acceptedState = await candidate.runtime.state(candidate.session);
  expect(acceptedState.evidence.mcpResults['runtime.write']).toEqual([{ accepted: 'true' }]);
  expect(
    await candidate.runtime.evaluateWorkflowGates(writeStage, acceptedState, writeCall, writeStage.exit),
  ).toMatchObject({ blocked: false, evaluation: { action: 'allow' } });
  await Promise.resolve(
    expect(candidate.runtime.evaluateWorkflowGates(writeStage, acceptedState, writeCall, [])).rejects.toThrow(
      /unsupported governance gates/,
    ),
  );

  await candidate.runtime.reset(candidate.session, writeStage.id);
  const rewoundWriteState = await candidate.runtime.state(candidate.session);
  expect(rewoundWriteState.evidence.mcpResults).not.toHaveProperty('runtime.write');
  expect(rewoundWriteState.evidence.mcpResults['runtime.read']).toEqual([
    { accepted: 'true', source: 'before-write-rewind' },
  ]);
  expect(rewoundWriteState.evidence.stageCalls).toEqual({});
  expect(rewoundWriteState.approvals).toHaveProperty('governed-write-approval', 'approved');

  await recordRead('after-write-rewind');
  expect((await candidate.runtime.state(candidate.session)).evidence.mcpResults['runtime.read']).toEqual([
    { accepted: 'true', source: 'before-write-rewind' },
    { accepted: 'true', source: 'after-write-rewind' },
  ]);
  await candidate.runtime.reset(candidate.session, readStage.id);
  const rewoundReadState = await candidate.runtime.state(candidate.session);
  expect(rewoundReadState.evidence.mcpResults).toEqual({});
  expect(rewoundReadState.approvals).toEqual({});
}

export async function advance() {
  const candidate = workflow();
  expect(candidate.approval_authority).toBe('workflow-gate-only');
  expect(candidate.config_digest).toMatch(/^[a-f0-9]{64}$/);
  expect(candidate.definition.stages).toHaveLength(5);
  expect((await candidate.evaluate('runtime.read')).action).toBe('allow');
  expect(await expectAsyncReturned(() => candidate.recordResult('read-evidence', 'runtime.read'))).toEqual([]);
  expect((await candidate.evaluate('runtime.write', operation)).action).toBe('pending_approval');

  await candidate.approve(receipt('governed-write-approval'));
  expect((await candidate.evaluate('runtime.write', operation)).action).toBe('allow');
  await Promise.resolve(
    expect(candidate.recordResult('governed-write', 'runtime.write', operation, { accepted: true })).resolves.toEqual(
      [],
    ),
  );
  expect((await candidate.evaluate('delivery.execute')).action).toBe('pending_approval');
  await candidate.approve(receipt('delivery-approval', { approval_id: 'delivery-approval' }));
  expect((await candidate.evaluate('delivery.execute')).action).toBe('allow');
  await Promise.resolve(
    expect(candidate.recordResult('delivery', 'delivery.execute', {}, { delivered: true })).resolves.toEqual([]),
  );
  await Promise.resolve(expect(candidate.assertRequiredStageEvidence()).resolves.toBeUndefined());
  expect((await candidate.state()).approvals).toEqual({
    'governed-write-approval': 'approved',
    'delivery-approval': 'approved',
  });
}

export async function acceptance() {
  const incomplete = workflow();
  expect((await incomplete.evaluate('runtime.write', operation)).action).toBe('pending_approval');
  await incomplete.approve(receipt('governed-write-approval'));
  await incomplete.recordResult('governed-write', 'runtime.write', operation, { accepted: true });
  expect((await incomplete.evaluate('delivery.execute')).action).toBe('pending_approval');
  await incomplete.approve(receipt('delivery-approval', { approval_id: 'missing-stage-delivery' }));

  const { error: failure } = await observedFailure(
    incomplete.recordResult('delivery', 'delivery.execute', {}, { delivered: true }),
  );

  expect(failure).toBeInstanceOf(Error);

  if (!(failure instanceof Error)) throw new Error('missing-stage completion did not reject with an Error');
  expect(failure.message).toMatch(/GAP-RTNEW-EDICTUM-EVIDENCE-001.*read-evidence/);

  const complete = workflow();
  await complete.evaluate('runtime.read');
  await expectAsyncReturned(() => complete.recordResult('read-evidence', 'runtime.read'));
  await complete.evaluate('runtime.write', operation);
  await complete.approve(receipt('governed-write-approval', { approval_id: 'complete-write-approval' }));
  await complete.recordResult('governed-write', 'runtime.write', operation, { accepted: true });
  await complete.evaluate('delivery.execute');
  await complete.approve(receipt('delivery-approval', { approval_id: 'complete-delivery-approval' }));
  await Promise.resolve(
    expect(complete.recordResult('delivery', 'delivery.execute', {}, { delivered: true })).resolves.toEqual([]),
  );
}

export async function required(root: string) {
  const configPath = configurationPath(root);
  writeFileSync(
    configPath,
    readFileSync(configPath, 'utf8').replace(
      /(\r?\n)        - read-evidence(?=\r?\n        - governed-write-approval)/,
      '',
    ),
    'utf8',
  );

  const candidate = createConfiguredEdictumWorkflow(
    root,
    'configured-required-stages',
    createTestWorkflowHostCapability(root),
  );

  await candidate.evaluate('runtime.write', operationFor(root));
  await candidate.approve(receipt('governed-write-approval', { approval_id: 'configured-write-approval' }, root));
  await candidate.recordResult('governed-write', 'runtime.write', operationFor(root), { accepted: true });
  await candidate.evaluate('delivery.execute');
  await candidate.approve(receipt('delivery-approval', { approval_id: 'configured-delivery-approval' }, root));
  await Promise.resolve(
    expect(candidate.recordResult('delivery', 'delivery.execute', {}, { delivered: true })).resolves.toEqual([]),
  );
}

export async function capability() {
  expect(() => createTestWorkflowHostCapability('relative')).toThrow(/absolute/);
  expect(() => createTestWorkflowHostCapability(repositoryRoot, '')).toThrow(/principal|invalid/);
  const host = createTestWorkflowHostCapability(repositoryRoot);
  expect(() => createConfiguredEdictumWorkflow(repositoryRoot, '', host)).toThrow(/session/);
  expect(() => createConfiguredEdictumWorkflow(repositoryRoot, 'copy', Object.freeze({ ...host }))).toThrow(/opaque/);

  if (!isFunctionValue(createConfiguredEdictumWorkflow))
    throw new Error('Configured Edictum workflow factory is unavailable');
  expect(
    () => void callWithUntrustedArguments(createConfiguredEdictumWorkflow, [repositoryRoot, 'untrusted', {}]),
  ).toThrow(/trusted/);
  await withProject(async (otherRoot) => {
    const otherHost = createTestWorkflowHostCapability(otherRoot);
    expect(() => createConfiguredEdictumWorkflow(repositoryRoot, 'wrong-root', otherHost)).toThrow(/root mismatch/);
  });

  const forgedHost: WorkflowHostCapability = {
    schema: 'WorkflowHostCapability/v1',
    authenticatedPrincipal: 'human:forged',
    repositoryRoot,
    storeId: 'forged-store',
    consumeApproval: async (_binding: WorkflowApprovalBinding, apply: () => Promise<void>) => apply(),
  };

  expect(() => createConfiguredEdictumWorkflow(repositoryRoot, 'forged', forgedHost)).toThrow(/host-issued|opaque/);

  for (const storeId of ['.', '..', '../escape']) {
    expect(() =>
      createWorkflowHostAuthenticationProofForCompositionRoot(repositoryRoot, 'human:workflow-reviewer', storeId),
    ).toThrow(/store id/);
  }

  const registryKey = Symbol.for('agent-runtime-new.edictum.workflow-host-capability-registry.v1');
  const previousRegistry: unknown = Object.getOwnPropertyDescriptor(globalThis, registryKey)?.value;
  Reflect.set(globalThis, registryKey, { issued: new WeakSet(), bindings: new WeakMap() });

  try {
    expect(() => createConfiguredEdictumWorkflow(repositoryRoot, 'global-poison', forgedHost)).toThrow(
      /host-issued|opaque/,
    );
  } finally {
    if (previousRegistry === undefined) Reflect.deleteProperty(globalThis, registryKey);
    else Reflect.set(globalThis, registryKey, previousRegistry);
  }

  for (const args of [
    { ...operation, operation_hash: '' },
    { ...operation, tenant: '' },
    { ...operation, project: '' },
  ]) {
    expect(() => workflow().evaluate('runtime.write', args)).toThrow(/required/);
  }

  const bound = workflow();
  await bound.evaluate('runtime.write', operation);
  expect(() => bound.evaluate('runtime.write', { ...operation, project: 'other' })).toThrow(/binding changed/);
}

function changeRevision(configPath: string) {
  writeFileSync(
    configPath,
    readFileSync(configPath, 'utf8').replace(
      /config_revision: (\d+)/,
      (_match, revision) => 'config_revision: ' + (Number(revision) + 1),
    ),
    'utf8',
  );
}

export async function drift(root: string) {
  const host = createTestWorkflowHostCapability(root);
  const candidate = createConfiguredEdictumWorkflow(root, 'configuration-drift', host);
  const configPath = configurationPath(root);
  changeRevision(configPath);
  expect(() => candidate.evaluate('runtime.read')).toThrow(/configuration changed after composition/);
  expect(() => createConfiguredEdictumWorkflow(root, 'configuration-drift-recompose', host)).toThrow(
    /host configuration snapshot is stale/,
  );
}

export async function rollback(root: string) {
  const configPath = configurationPath(root);
  const originalConfig = readFileSync(configPath, 'utf8');

  const mutateConfig = () => changeRevision(configPath);
  const restoreConfig = () => writeFileSync(configPath, originalConfig, 'utf8');
  const host = createTestWorkflowHostCapability(root);
  const candidate = createConfiguredEdictumWorkflow(root, 'async-evaluate-drift', host);
  const originalEvaluate = candidate.runtime.evaluate.bind(candidate.runtime);
  candidate.runtime.evaluate = async (...args) => {
    const result = await originalEvaluate(...args);
    mutateConfig();

    return result;
  };

  await Promise.resolve(
    expect(candidate.evaluate('runtime.read')).rejects.toThrow(/configuration changed after composition/),
  );

  restoreConfig();
  const approvalCandidate = createConfiguredEdictumWorkflow(root, 'async-approval-drift', host);
  await Promise.resolve(
    expect(approvalCandidate.evaluate('runtime.write', operationFor(root))).resolves.toMatchObject({
      action: 'pending_approval',
    }),
  );
  const originalRecordApproval = approvalCandidate.runtime.recordApproval.bind(approvalCandidate.runtime);
  approvalCandidate.runtime.recordApproval = async (...args) => {
    const result = await originalRecordApproval(...args);
    mutateConfig();

    return result;
  };

  await Promise.resolve(
    expect(
      approvalCandidate.approve(receipt('governed-write-approval', { approval_id: 'async-approval' }, root)),
    ).rejects.toThrow(/configuration changed after composition/),
  );
  const state = await approvalCandidate.runtime.state(approvalCandidate.session);
  expect(state.pendingApproval?.stageId).toBe('governed-write-approval');
  expect(state.approvals).toEqual({});
}

export async function receiptValidation() {
  await Promise.resolve(expect(workflow().approve(null)).rejects.toThrow(/plain object/));

  const symbolReceipt = receipt('governed-write-approval');
  Reflect.set(symbolReceipt, Symbol('hostile'), true);
  await Promise.resolve(expect(workflow().approve(symbolReceipt)).rejects.toThrow(/fields/));

  const accessorReceipt = receipt('governed-write-approval');
  Object.defineProperty(accessorReceipt, 'stage_id', { enumerable: true, get: () => 'governed-write-approval' });
  await Promise.resolve(expect(workflow().approve(accessorReceipt)).rejects.toThrow(/accessors/));

  for (const malformed of [
    { ...receipt('governed-write-approval'), extra: true },
    { ...receipt('governed-write-approval'), stage_id: 1 },
  ])
    await Promise.resolve(expect(workflow().approve(malformed)).rejects.toThrow(/fields|types/));

  const cases: readonly (readonly [Partial<Record<keyof EdictumWorkflowApprovalReceipt, string>>, RegExp])[] = [
    [{ schema: 'wrong' }, /schema/],
    [{ stage_id: '' }, /stage identity/],
    [{ approval_id: '' }, /approval identity/],
    [{ approver: '' }, /approver identity/],
    [{ approver: 'other' }, /authenticated/],
    [{ operation_hash: '' }, /operation fields/],
    [{ tenant: '' }, /operation fields/],
    [{ project: '' }, /operation fields/],
    [{ operation_hash: 'b'.repeat(64) }, /binding/],
    [{ approved_at: 'bad' }, /expiry/],
    [{ approved_at: new Date(Date.now() + 120_000).toISOString() }, /expiry/],
    [{ approved_at: new Date(Date.now() - 10 * 24 * 60 * 60 * 1_000).toISOString() }, /expiry/],
    [{ expires_at: new Date(Date.now() - 2_000).toISOString() }, /expiry/],
    [{ evidence_digest: '' }, /digest format/],
    [{ evidence_digest: 'b'.repeat(64) }, /digest is invalid/],
  ];

  for (const [overrides, pattern] of cases) {
    const candidate = await pendingWriteWorkflow();
    const valid = receipt('governed-write-approval');

    const malformed = Object.assign({}, valid, overrides);

    if (!Object.hasOwn(overrides, 'evidence_digest')) {
      const { evidence_digest: _digest, ...unsigned } = malformed;

      if (isApprovalInput(unsigned))
        Object.assign(malformed, { evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) });
    }

    await Promise.resolve(expect(candidate.approve(malformed)).rejects.toThrow(pattern));
  }
}

export async function retry() {
  const candidate = await pendingWriteWorkflow();
  const wrongStage = receipt('wrong-stage', { approval_id: 'retryable-approval' });
  await Promise.resolve(expect(candidate.approve(wrongStage)).rejects.toThrow(/not pending/));
  const retried = receipt('governed-write-approval', { approval_id: 'retryable-approval' });
  await Promise.resolve(expect(candidate.approve(retried)).resolves.toBeUndefined());
  await Promise.resolve(expect(candidate.approve(retried)).rejects.toThrow(/replay/));
}

export async function optional() {
  const candidate = workflow();
  expect(await expectAsyncReturned(() => candidate.recordResult('read-evidence', 'runtime.read'))).toEqual([]);
  expect(
    await expectAsyncReturned(async () =>
      callWithUntrustedArguments(candidate.recordResult.bind(candidate), ['read-evidence', 'runtime.read', {}, null]),
    ),
  ).toEqual([]);
  await candidate.evaluate('runtime.write', operation);
  await candidate.approve(receipt('governed-write-approval', { approval_id: 'optional-write' }));
  expect(
    await expectAsyncReturned(() => candidate.recordResult('governed-write', 'runtime.write', operation, {})),
  ).toEqual([]);
  expect(() => candidate.recordResult('governed-write', 'runtime.write', operation, { accepted: 'yes' })).toThrow(
    /boolean/,
  );
}

export async function evidence() {
  const candidate = workflow();
  await Promise.resolve(
    expect(candidate.recordResult('governed-write', 'runtime.write', operation, { accepted: true })).rejects.toThrow(
      /result stage is not active/,
    ),
  );
  expect(await candidate.runtime.recordedStages(candidate.session)).toEqual([]);
  expect(() => candidate.recordResult('unknown-stage', 'runtime.read')).toThrow(/stage is not configured/);
  expect(() => candidate.recordResult('read-evidence', 'runtime.write', operation)).toThrow(
    /tool is not configured for the stage/,
  );
  await Promise.resolve(
    expect(candidate.state()).resolves.toMatchObject({
      activeStage: 'read-evidence',
      evidence: { mcpResults: {} },
    }),
  );
}

export async function queue() {
  const candidate = workflow();
  const before = await candidate.runtime.state(candidate.session);
  await Promise.resolve(
    expect(candidate.runtime.evaluate(candidate.session, { toolName: '', args: {} })).rejects.toThrow(),
  );
  expect(await candidate.runtime.state(candidate.session)).toEqual(before);

  expect(await candidate.runtime.evaluate(candidate.session, { toolName: 'runtime.read', args: {} })).toMatchObject({
    action: 'allow',
    stageId: 'read-evidence',
  });
}
