import { expect } from 'bun:test';

import assert from 'node:assert/strict';
import type { RuntimeEnvelope, RuntimeEnvelopeRevisionBinding } from '../../src/contracts/envelopes.js';
import { expectReturned } from './expect-rejection.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  expectLedgerResult,
  loadFreshEnvelopes,
  assertLedgerRejection,
  coordinationLedgerFixture,
} from './envelopes-boundary-fixture.ts';

export const bindingsCases = {
  async 'consumes only the exact current revision binding and rejects unsafe workflow paths'() {
    const { consumeRuntimeEnvelope, safeWorkflowOwnedPath } = loadFreshEnvelopes();

    const envelope: RuntimeEnvelope<{ readonly checks: readonly string[] }> = {
      schema: 'RuntimeEnvelope/v1',
      kind: 'quality-check',
      operation: 'runtime.read',
      sourceRevision: 'source-1',
      expectedRevision: 3,
      payload: { checks: ['static'] },
    };

    const consumed = expectReturned(() =>
      consumeRuntimeEnvelope(envelope, {
        sourceRevision: 'source-1',
        currentRevision: 3,
      }),
    );

    expect(consumed).not.toBeNull();
    expect(consumed).toBeTypeOf('object');
    expect(consumed).toEqual(envelope);
    expect(consumed).not.toBe(envelope);
    const staleSource: RuntimeEnvelopeRevisionBinding = { sourceRevision: 'source-2', currentRevision: 3 };
    const staleRevision: RuntimeEnvelopeRevisionBinding = { sourceRevision: 'source-1', currentRevision: 4 };
    const missingSource: RuntimeEnvelopeRevisionBinding = { sourceRevision: '', currentRevision: 3 };
    const zeroRevision: RuntimeEnvelopeRevisionBinding = { sourceRevision: 'source-1', currentRevision: 0 };

    const unsafeRevision: RuntimeEnvelopeRevisionBinding = {
      sourceRevision: 'source-1',
      currentRevision: Number.MAX_SAFE_INTEGER + 1,
    };

    const invalidBindings: ReadonlyArray<readonly [RuntimeEnvelopeRevisionBinding, RegExp]> = [
      [staleSource, /source revision is stale/],
      [staleRevision, /expected revision is stale/],
      [missingSource, /source revision binding is required/],
      [zeroRevision, /current revision binding is invalid/],
      [unsafeRevision, /current revision binding is invalid/],
    ];

    for (const [binding, message] of invalidBindings)
      expect(() => consumeRuntimeEnvelope(envelope, binding)).toThrow(message);

    for (const unsafe of [
      '',
      '.',
      '..',
      '/absolute',
      '//server/share',
      'folder/../file',
      'folder//file',
      'folder/./file',
      'folder/',
      'folder\\file',
      'C:/file',
      'NUL.txt',
      '~/file',
      'docs/\uD800.txt',
      'docs/\uDC00.txt',
    ])
      assert.equal(
        expectReturned(() => safeWorkflowOwnedPath(unsafe)),
        false,
        unsafe,
      );

    for (const safe of ['WORK.md', '.agent/work/run/WORK.md', 'folder name/file.json'])
      assert.equal(
        expectReturned(() => safeWorkflowOwnedPath(safe)),
        true,
        safe,
      );
  },
  async "rejects a ticket that lists another ticket's claim"() {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const created = '2026-09-18T00:00:00.000Z';
    const expires = '2099-09-18T00:00:00.000Z';

    const ticket = {
      schema: 'CoordinationTicket/v1',
      ticket_id: 'ticket-owner',
      repository_id: 'repository',
      project_ids: ['project'],
      integrations_digest: 'b'.repeat(64),
      work_id: 'work-owner',
      thread_id: 'thread-owner',
      source_revision: 'source',
      generation: 1,
      sequence: 1,
      contour_keys: [],
      exclusive_resources: ['file:src/task.ts'],
      status: 'active',
      claim_ids: ['claim-owner'],
      expires_at: expires,
      active_resources: ['file:src/task.ts'],
      blocked_resources: [],
      created_at: created,
    };

    const claim = {
      schema: 'WorkstreamClaim/v1',
      claim_id: 'claim-owner',
      ticket_id: ticket.ticket_id,
      work_id: ticket.work_id,
      thread_id: ticket.thread_id,
      generation: 1,
      resources: ['file:src/task.ts'],
      lease_expires_at: expires,
      status: 'active',
      created_at: created,
      renewed_at: created,
    };

    const ledger = {
      schema: 'CoordinationLedger/v1',
      workspace_id: 'a'.repeat(64),
      revision: 1,
      open_generation: 1,
      next_sequence: 3,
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

    const validLedger = expectReturned(() => validateCoordinationLedgerV1(ledger));
    expectLedgerResult(validLedger, true);

    const foreign = {
      ...ticket,
      ticket_id: 'ticket-foreign',
      work_id: 'work-foreign',
      thread_id: 'thread-foreign',
      sequence: 2,
      status: 'queued',
      exclusive_resources: [],
      active_resources: [],
      claim_ids: ['claim-owner'],
      expires_at: null,
    };

    const foreignClaimResult = expectReturned(() =>
      validateCoordinationLedgerV1({ ...ledger, tickets: [ticket, foreign] }),
    );

    assertLedgerRejection(foreignClaimResult, 'TICKET_CLAIM_BINDING_INVALID', '$.tickets.1.claim_ids');
    assert.equal(foreignClaimResult.issues[0]!.message, 'ticket references a claim owned by another ticket');

    const ownClaim = {
      ...claim,
      claim_id: 'claim-foreign-own',
      ticket_id: foreign.ticket_id,
      work_id: foreign.work_id,
      thread_id: foreign.thread_id,
      status: 'released',
      resources: [],
    };

    const bothClaims = {
      ...ledger,
      tickets: [ticket, { ...foreign, claim_ids: [ownClaim.claim_id] }],
      claims: [claim, ownClaim],
    };

    const bothClaimsResult = expectReturned(() => validateCoordinationLedgerV1(bothClaims));
    expectLedgerResult(bothClaimsResult, true);

    const duplicateClaimResult = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...bothClaims,
        tickets: [ticket, { ...foreign, claim_ids: [ownClaim.claim_id, claim.claim_id] }],
      }),
    );

    assertLedgerRejection(duplicateClaimResult, 'TICKET_CLAIM_BINDING_INVALID', '$.tickets.1.claim_ids');
    assert.equal(duplicateClaimResult.issues[0]!.message, 'ticket references a claim owned by another ticket');
  },
  'coordination schema rejection retains every diagnostic and leaves a later valid ledger usable'() {
    const { validateCoordinationLedgerV1, coordinationLedgerJson } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const invalid = { ...ledger, revision: 0, workspace_id: 'not-a-workspace-digest' };
    const before = structuredClone(invalid);
    const result = expectReturned(() => validateCoordinationLedgerV1(invalid));
    expectLedgerResult(result, false);
    expect(result.ledger).toBeNull();
    assert.deepEqual(
      result.issues.map((issue) => ({ code: issue?.code, path: issue?.path })),
      [
        { code: 'SCHEMA_INVALID', path: '$.workspace_id' },
        { code: 'SCHEMA_INVALID', path: '$.revision' },
      ],
    );

    for (const issue of result.issues) {
      assert.ok(issue !== null && isObjectValue(issue));
      assert.equal(isStringValue(issue.message), true);
      assert.match(issue.message, /^ledger record must match current CoordinationLedger\/v1: must /);
      assert.doesNotMatch(issue.message, /undefined|invalid value/);
    }

    expect(invalid).toEqual(before);
    assert.throws(() => coordinationLedgerJson(invalid), {
      message: 'coordination ledger rejected: ' + result.issues.map((issue) => issue.message).join('; '),
    });
    const validResult = expectReturned(() => validateCoordinationLedgerV1(ledger));
    expect(validResult).not.toBeNull();
    expect(validResult).toBeTypeOf('object');
    expect(Array.isArray(validResult.issues)).toBe(true);
    expect(validResult).toEqual({ ok: true, ledger, issues: [] });
    const repeated = expectReturned(() => validateCoordinationLedgerV1(invalid));
    expect(repeated).not.toBeNull();
    expect(repeated).toBeTypeOf('object');
    expect(Array.isArray(repeated.issues)).toBe(true);
    expect(repeated).toEqual(result);

    const emptyActiveClaim = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...ledger,
        tickets: [{ ...ledger.tickets[0]!, active_resources: [] }],
        claims: [{ ...ledger.claims[0]!, resources: [] }],
      }),
    );

    assert.equal(emptyActiveClaim.ok, false);
    assert.equal(emptyActiveClaim.ledger, null);
    assert.equal(emptyActiveClaim.issues[0]?.code, 'SCHEMA_INVALID');
    assert.equal(emptyActiveClaim.issues[0]?.path, '$.claims.0.resources');
    assert.equal(
      emptyActiveClaim.issues[0]?.message,
      'ledger record must match current CoordinationLedger/v1: must NOT have fewer than 1 items',
    );
    assert.ok(emptyActiveClaim.issues.every((issue) => issue.code === 'SCHEMA_INVALID'));
  },
};
