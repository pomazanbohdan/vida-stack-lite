import { expect, test } from 'bun:test';
import { OperationPolicyGuard, type OperationPolicy } from '../src/governance/operation-policy.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';

test('a valid first tool cannot mask an invalid tool during policy construction', () => {
  const create = (tools: OperationPolicy['tools']) =>
    new OperationPolicyGuard(
      { policyVersion: 'v1', maxAttempts: 3, maxToolCalls: 2, maxCallsPerTool: {}, tools },
      () => undefined,
    );

  const read = { side_effect: 'read', idempotent: true };

  for (const write of [
    null,
    [],
    { side_effect: 'write' },
    { ...read, side_effect: 'other' },
    { ...read, idempotent: 'true' },
  ]) {
    expect(() => callWithUntrustedArguments(create, [{ read, write }])).toThrow(
      'governance operation policy is invalid',
    );
  }
});
