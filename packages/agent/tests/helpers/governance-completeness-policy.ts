import { expect, mock } from 'bun:test';
import { expectAsyncReturned, expectRejection, rejectionReason, expectReturned } from './expect-rejection.ts';
import { config, repositoryRoot } from './governance-completeness-fixture.ts';
import { loadRuntimeConfig } from '../../src/index.ts';
import { GovernanceDenied, OperationPolicyGuard, PolicySession } from '../../src/governance/operation-policy.js';
import {
  compileConfiguredEdictumWorkflow,
  isGovernanceDenied,
  loadConfiguredEdictumGovernancePolicy,
} from '../../src/governance/edictum-boundary.ts';
import { withWorkspaceDatabaseCloseAsync } from '../../src/config/workspace-database-raw.ts';

function readGuard(policyVersion: string, maxAttempts: number, maxToolCalls: number, limit?: number) {
  return new OperationPolicyGuard(
    {
      policyVersion,
      maxAttempts,
      maxToolCalls,
      maxCallsPerTool: limit === undefined ? {} : { 'runtime.read': limit },
      tools: { 'runtime.read': { side_effect: 'read', idempotent: true } },
    },
    () => undefined,
  );
}

export async function sessionCounters() {
  const session = new PolicySession('counter-session');
  const peerSession = new PolicySession('peer-counter-session');
  expect(await session.getValue('cursor')).toBeNull();
  await session.setValue('cursor', 'first');
  expect(await session.getValue('cursor')).toBe('first');
  await session.deleteValue('cursor');
  expect(await session.getValue('cursor')).toBeNull();
  expect(await session.incrementAttempts()).toBe(1);
  expect(await session.incrementAttempts()).toBe(2);
  await session.recordExecution('runtime.read', false);
  expect(await session.executionCount()).toBe(1);
  expect(await session.toolExecutionCount('runtime.read')).toBe(1);
  expect(await session.consecutiveFailures()).toBe(1);
  await session.recordExecution('runtime.read', true);
  expect(await session.consecutiveFailures()).toBe(0);
  expect(await peerSession.attemptCount()).toBe(0);
  expect(await peerSession.executionCount()).toBe(0);
  expect(await session.batchGetCounters()).toEqual({ attempts: 2, execs: 2, consec_fail: 0 });
  expect(await session.batchGetCounters({ includeTool: 'runtime.read' })).toEqual({
    attempts: 2,
    execs: 2,
    consec_fail: 0,
    'tool:runtime.read': 2,
  });

  const guard = readGuard('test-v1', 5, 5, 3);
  expect((await guard.evaluate('runtime.read', {})).decision).toBe('allow');
  expect((await guard.evaluate('runtime.write', {})).decision).toBe('deny');
  await expectRejection(guard.evaluate('invalid/name', {}), /tool name is invalid/);

  const args = { value: 'captured-before-effect' };

  const completed = guard.run('runtime.read', args, async (snapshot) => {
    expect(Object.isFrozen(snapshot)).toBe(true);

    return { accepted: snapshot.value };
  });

  args.value = 'caller-mutated-after-admission';
  expect(await expectAsyncReturned(() => completed)).toEqual({ accepted: 'captured-before-effect' });

  for (const { result, expectedMessage } of [
    { result: { is_error: true, message: 'tool denied' }, expectedMessage: '[object Object]' },
    { result: 'fatal: tool failed', expectedMessage: 'fatal: tool failed' },
  ]) {
    const error = await rejectionReason(guard.run('runtime.read', {}, () => result));
    expect(error).toMatchObject({ name: 'EdictumToolError', message: expectedMessage });
  }

  const limited = await rejectionReason(guard.run('runtime.read', {}, () => ({ accepted: true })));
  expect(limited).toMatchObject({ name: 'EdictumDenied', decisionSource: 'operation_limit' });
}

async function expectPreEffectDenial(guard: OperationPolicyGuard, decisionSource: string) {
  const effect = mock(() => ({ accepted: true }));
  const error = await rejectionReason(guard.run('runtime.read', {}, effect));
  expect(error).toMatchObject({ name: 'EdictumDenied', decisionSource });
  expect(effect).toHaveBeenCalledTimes(0);
}

export async function operationLimits() {
  expect(new GovernanceDenied('denied')).toMatchObject({
    name: 'EdictumDenied',
    reason: 'denied',
    decisionSource: null,
    decisionName: null,
  });
  const counters = new PolicySession('unknown-tool-counter');
  expect(await counters.batchGetCounters({ includeTool: 'never-executed' })).toEqual({
    attempts: 0,
    execs: 0,
    consec_fail: 0,
    'tool:never-executed': 0,
  });

  const validationFailure = 'write arguments are malformed';

  const writeValidation = new OperationPolicyGuard(
    {
      policyVersion: 'write-validation-v1',
      maxAttempts: 2,
      maxToolCalls: 2,
      maxCallsPerTool: {},
      tools: { 'runtime.write': { side_effect: 'write', idempotent: false } },
    },
    () => {
      throw validationFailure;
    },
  );

  expect(await expectAsyncReturned(() => writeValidation.evaluate('runtime.write', {}))).toMatchObject({
    decision: 'deny',
    rules: [{ passed: false, message: 'write arguments are malformed' }],
  });

  await expectPreEffectDenial(writeValidation, 'precondition');
  const uncappedTool = readGuard('uncapped-tool-v1', 3, 2);

  for (const count of [1, 2]) {
    expect(await expectAsyncReturned(() => uncappedTool.run('runtime.read', {}, () => ({ count })))).toEqual({ count });
  }

  const attemptLimited = readGuard('attempt-limit-v1', 2, 5);
  // Preparation denials consume attempts under either interpretation of the
  // equality boundary; the following tool call is strictly beyond the limit.

  for (let index = 0; index < 2; index += 1) {
    const preparationError = new GovernanceDenied('preparation denied', 'precondition', 'preparation');

    expect(await rejectionReason(attemptLimited.rejectPreparation(preparationError))).toBeInstanceOf(GovernanceDenied);
  }

  await expectPreEffectDenial(attemptLimited, 'attempt_limit');
  const globalLimited = readGuard('global-limit-v1', 5, 1, 1);
  const globalEffect = mock(() => ({ accepted: true }));
  expect(await expectAsyncReturned(() => globalLimited.run('runtime.read', {}, globalEffect))).toEqual({
    accepted: true,
  });

  const globalError = await rejectionReason(globalLimited.run('runtime.read', {}, globalEffect));
  expect(globalError).toMatchObject({ name: 'EdictumDenied', decisionName: 'max_tool_calls' });

  expect(globalEffect).toHaveBeenCalledTimes(1);
  await concurrentCalls();
}

async function concurrentCalls() {
  const concurrentLimit = readGuard('concurrent-limit-v1', 5, 2, 1);
  const { promise: effectEntered, resolve: enterEffect } = Promise.withResolvers<void>();
  const { promise: effectReleased, resolve: releaseEffect } = Promise.withResolvers<void>();

  const first = concurrentLimit.run('runtime.read', {}, async () => {
    enterEffect();
    await effectReleased;

    return { accepted: true };
  });

  const effect = mock(() => ({ accepted: true }));
  await withWorkspaceDatabaseCloseAsync(
    first,
    async () => {
      const entered = await Promise.race([effectEntered.then(() => true), first.then(() => false)]);
      expect(entered).toBe(true);

      const concurrentError = await rejectionReason(concurrentLimit.run('runtime.read', {}, effect));
      expect(concurrentError).toMatchObject({
        name: 'EdictumDenied',
        decisionName: 'max_calls_per_tool:runtime.read',
      });
      expect(effect).toHaveBeenCalledTimes(0);
    },
    async (pending) => {
      releaseEffect();
      expect(await expectAsyncReturned(() => pending)).toEqual({ accepted: true });
    },
    'Concurrent admission assertion and pending effect completion failed',
  );
}

export function configSnapshot() {
  const matching = expectReturned(() => loadConfiguredEdictumGovernancePolicy(repositoryRoot, config));
  expect(matching.policyVersion).toBe(config.governance.edictum.policy_version);
  const stale = { ...config, config_revision: config.config_revision + 1 };
  expect(() => loadConfiguredEdictumGovernancePolicy(repositoryRoot, stale)).toThrow(
    'Edictum policy config snapshot is stale',
  );
  expect(loadRuntimeConfig(repositoryRoot).config_revision).toBe(config.config_revision);
}

export function sandbox() {
  const unsupported = {
    ...config,
    governance: {
      ...config.governance,
      edictum: {
        ...config.governance.edictum,
        sandbox: { ...config.governance.edictum.sandbox, allowlist: ['workspace'] },
      },
    },
  };

  expect(() => compileConfiguredEdictumWorkflow(unsupported)).toThrow(/unsupported Edictum sandbox allowlist/);
}

export function classification() {
  expect(isGovernanceDenied(null)).toBe(false);
  expect(isGovernanceDenied({ code: 'GAP-GOVERNANCE-DENIED-001' })).toBe(false);
  expect(isGovernanceDenied(new Error('unrelated failure'))).toBe(false);
}
