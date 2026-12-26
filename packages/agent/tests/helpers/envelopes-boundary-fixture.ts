import { expect } from 'bun:test';
import { createRequire } from 'node:module';

import assert from 'node:assert/strict';
import type {
  CoordinationLedger,
  CoordinationTicket,
  CoordinationClaim,
  CoordinationLedgerValidationResult,
} from '../../src/contracts/envelopes.js';
import { expectReturned } from './expect-rejection.ts';
import { isFunctionValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

const requireEnvelopes = createRequire(import.meta.url);

function isEnvelopesModule(value: unknown): value is typeof import('../../src/contracts/envelopes.js') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'validateRuntimeEnvelope' in value &&
    isFunctionValue(value.validateRuntimeEnvelope) &&
    'consumeRuntimeEnvelope' in value &&
    isFunctionValue(value.consumeRuntimeEnvelope) &&
    'coordinationLedgerJson' in value &&
    isFunctionValue(value.coordinationLedgerJson) &&
    'validateCoordinationLedgerV1' in value &&
    isFunctionValue(value.validateCoordinationLedgerV1) &&
    'coordinationComponentJson' in value &&
    isFunctionValue(value.coordinationComponentJson) &&
    'coordinationLedgerDigest' in value &&
    isFunctionValue(value.coordinationLedgerDigest) &&
    'safeWorkflowOwnedPath' in value &&
    isFunctionValue(value.safeWorkflowOwnedPath) &&
    'safeHistoricalWorkflowOwnedPath' in value &&
    isFunctionValue(value.safeHistoricalWorkflowOwnedPath) &&
    'localToolEnvelope' in value &&
    isObjectValue(value.localToolEnvelope)
  );
}

export function loadFreshEnvelopes(): typeof import('../../src/contracts/envelopes.js') {
  const file = requireEnvelopes.resolve('../../src/contracts/envelopes.ts');
  delete requireEnvelopes.cache[file];
  const loaded: unknown = requireEnvelopes(file);

  if (!isEnvelopesModule(loaded)) throw new Error('fresh envelopes module shape is invalid');

  return loaded;
}

export function hasCreateConfiguredProjectAuthorizer(
  value: unknown,
): value is typeof import('../../src/authorization/cedar-boundary.js') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'createConfiguredProjectAuthorizer' in value &&
    isFunctionValue(value.createConfiguredProjectAuthorizer)
  );
}

export function hasValidateRequest(value: unknown): value is { readonly validateRequest: true } {
  return isObjectValue(value) && value !== null && 'validateRequest' in value && value.validateRequest === true;
}

export function assertLedgerRejection(result: CoordinationLedgerValidationResult, code: string, pointer: string): void {
  assert.ok(result !== null && isObjectValue(result));
  assert.equal(result.ok, false);
  assert.equal(result.ledger, null);
  const issues = result.issues;
  const issuesValue: unknown = issues;
  assert.ok(Array.isArray(issuesValue));
  assert.deepEqual(
    issues.map((issue) => ({ code: issue?.code, path: issue?.path })),
    [{ code, path: pointer }],
  );
  const issue = issues[0];
  assert.ok(issue);
  assert.equal(isStringValue(issue.message), true);
  assert.ok(issue.message.trim().length > 0);
  assert.equal(issue.message, issue.message.trim());

  if (code === 'RELEASE_TICKET_BINDING_INVALID')
    assert.equal(issue.message, 'release operation identity differs from its ticket');

  if (code.endsWith('DUPLICATE')) {
    const labels = new Map(
      Object.entries({
        TICKET_ID_DUPLICATE: 'ticket identifiers',
        TICKET_SEQUENCE_DUPLICATE: 'ticket sequences',
        CLAIM_ID_DUPLICATE: 'claim identifiers',
        CLAIM_RESOURCE_DUPLICATE: 'claim resources',
        TICKET_CONTOUR_DUPLICATE: 'ticket contour keys',
        TICKET_RESOURCE_DUPLICATE: 'ticket exclusive resources',
        TICKET_ACTIVE_RESOURCE_DUPLICATE: 'ticket resources',
        ACTIVE_CLAIM_RESOURCE_DUPLICATE: 'active claim ownership',
        NOTICE_RESOURCE_DUPLICATE: 'notice resources',
        NOTICE_ACKNOWLEDGEMENT_DUPLICATE: 'notice acknowledgement actors',
        BATCH_OPERATION_ORDER_DUPLICATE: 'release batch operation orders',
        POST_DEPLOYMENT_CHECK_DUPLICATE: 'post-deployment check identifiers',
      }),
    );

    const label = code === 'HISTORY_ID_DUPLICATE' ? pointer.slice(2) + ' identifiers' : labels.get(code);
    assert.equal(isStringValue(label), true);
    assert.equal(issue.message, label + ' contains aliases or duplicate identifiers');
  }
}

export function assertLedgerAccepted<T extends Pick<CoordinationLedger, 'schema'>>(
  result: CoordinationLedgerValidationResult,
  expected: T,
): void {
  assert.ok(result !== null && isObjectValue(result));
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.deepEqual(result.issues, []);

  if (!result.ok) assert.fail('ledger image should validate');
  assert.notEqual(result.ledger, expected);
  assert.deepEqual(JSON.parse(JSON.stringify(result.ledger)), expected);
}

export function coordinationLedgerFixture(): CoordinationLedger {
  const leaseExpiresAt = '2099-09-18T00:00:00.000Z';
  const resource = 'file:src/task.ts';

  const ticket: CoordinationTicket = {
    schema: 'CoordinationTicket/v1',
    ticket_id: 'ticket-owner',
    repository_id: 'repository',
    project_ids: ['project'],
    integrations_digest: 'b'.repeat(64),
    work_id: 'work-owner',
    thread_id: 'thread-owner',
    source_revision: 'source-1',
    generation: 1,
    sequence: 1,
    contour_keys: ['project:repository/project'],
    exclusive_resources: [resource],
    status: 'active',
    claim_ids: ['claim-owner'],
    expires_at: leaseExpiresAt,
    active_resources: [resource],
    blocked_resources: [],
    created_at: '2026-09-18T00:00:00.000Z',
  };

  const claim: CoordinationClaim = {
    schema: 'WorkstreamClaim/v1',
    claim_id: 'claim-owner',
    ticket_id: ticket.ticket_id,
    work_id: ticket.work_id,
    thread_id: ticket.thread_id,
    generation: ticket.generation,
    resources: [resource],
    lease_expires_at: leaseExpiresAt,
    status: 'active',
    created_at: '2026-09-18T00:00:00.000Z',
    renewed_at: '2026-09-18T00:00:00.000Z',
  };

  return {
    schema: 'CoordinationLedger/v1',
    workspace_id: 'a'.repeat(64),
    revision: 1,
    open_generation: 1,
    next_sequence: 2,
    tickets: [ticket],
    claims: [claim],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  };
}

function isUnknownFunction<T>(value: (...args: never[]) => T): value is (...args: unknown[]) => T {
  return isFunctionValue(value);
}

export function invokeUntrusted<T>(
  target: (...args: never[]) => T,
  ...invocation: [readonly unknown[]] | [unknown, readonly unknown[]]
): T {
  const [receiver, args] = invocation.length === 1 ? [undefined, invocation[0]] : invocation;

  if (!isUnknownFunction<T>(target)) throw new TypeError('untrusted call target is not a function');

  return target.call(receiver, ...args);
}

export function rejection<T extends Pick<CoordinationLedger, 'schema'>>(value: T, code: string, path: string) {
  return { value, code, path };
}

export function checkRejections(
  validate: ReturnType<typeof loadFreshEnvelopes>['validateCoordinationLedgerV1'],
  cases: readonly ReturnType<typeof rejection>[],
) {
  for (const row of cases) {
    const before = structuredClone(row.value);
    const result = expectReturned(() => validate(row.value));
    assertLedgerRejection(result, row.code, row.path);
    expect(row.value).toEqual(before);
  }
}

export function readProperty<T extends object>(target: T, key: PropertyKey, receiver: T) {
  let current: unknown = target;

  while (current !== null && (isObjectValue(current) || isFunctionValue(current))) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) {
        const value: unknown = descriptor.value;

        return value;
      }

      const getterValue: unknown = descriptor.get?.call(receiver);

      return getterValue;
    }

    current = Object.getPrototypeOf(current);
  }

  return undefined;
}

export function expectLedgerResult(result: CoordinationLedgerValidationResult, accepted: boolean) {
  expect(result).not.toBeNull();
  expect(result).toBeTypeOf('object');
  expect(Array.isArray(result.issues)).toBe(true);
  expect(result.ok).toBe(accepted);
}
