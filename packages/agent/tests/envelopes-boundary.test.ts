import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';
import type { TrustedProjectIdentity, ProjectAuthorizationRequest } from '../src/contracts/public-ingress.js';
import type {
  RuntimeEnvelope,
  RuntimeEnvelopeRevisionBinding,
  CoordinationLedger,
  CoordinationTicket,
  CoordinationClaim,
  CoordinationLedgerValidationResult,
} from '../src/contracts/envelopes.js';
import { configuredTestContext } from './configured-context.js';
import fc from 'fast-check';
import { assertProperty } from './helpers/assert-property.js';
import { expectReturned } from './helpers/expect-rejection.ts';
import { isObjectValue } from '../src/contracts/predicate-primitives.ts';

const requireEnvelopes = createRequire(import.meta.url);

function isEnvelopesModule(value: unknown): value is typeof import('../src/contracts/envelopes.js') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'validateRuntimeEnvelope' in value &&
    typeof value.validateRuntimeEnvelope === 'function' &&
    'consumeRuntimeEnvelope' in value &&
    typeof value.consumeRuntimeEnvelope === 'function' &&
    'coordinationLedgerJson' in value &&
    typeof value.coordinationLedgerJson === 'function' &&
    'validateCoordinationLedgerV1' in value &&
    typeof value.validateCoordinationLedgerV1 === 'function' &&
    'coordinationComponentJson' in value &&
    typeof value.coordinationComponentJson === 'function' &&
    'coordinationLedgerDigest' in value &&
    typeof value.coordinationLedgerDigest === 'function' &&
    'safeWorkflowOwnedPath' in value &&
    typeof value.safeWorkflowOwnedPath === 'function' &&
    'safeHistoricalWorkflowOwnedPath' in value &&
    typeof value.safeHistoricalWorkflowOwnedPath === 'function' &&
    'localToolEnvelope' in value &&
    isObjectValue(value.localToolEnvelope)
  );
}

function readProperty(target: unknown, key: PropertyKey, receiver: unknown): unknown {
  let current: unknown = target;

  while (current !== null && (isObjectValue(current) || typeof current === 'function')) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;

      const getterValue: unknown = descriptor.get?.call(receiver);

      return getterValue;
    }

    current = Object.getPrototypeOf(current);
  }

  return undefined;
}

function loadFreshEnvelopes(): typeof import('../src/contracts/envelopes.js') {
  const file = requireEnvelopes.resolve('../src/contracts/envelopes.ts');
  delete requireEnvelopes.cache[file];
  const loaded: unknown = requireEnvelopes(file);

  if (!isEnvelopesModule(loaded)) throw new Error('fresh envelopes module shape is invalid');

  return loaded;
}

function hasCreateConfiguredProjectAuthorizer(
  value: unknown,
): value is typeof import('../src/authorization/cedar-boundary.js') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'createConfiguredProjectAuthorizer' in value &&
    typeof value.createConfiguredProjectAuthorizer === 'function'
  );
}

function hasValidateRequest(value: unknown): value is { readonly validateRequest: true } {
  return isObjectValue(value) && value !== null && 'validateRequest' in value && value.validateRequest === true;
}

function assertLedgerRejection(result: CoordinationLedgerValidationResult, code: string, pointer: string): void {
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
  assert.equal(typeof issue.message, 'string');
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
    assert.equal(typeof label, 'string');
    assert.equal(issue.message, label + ' contains aliases or duplicate identifiers');
  }
}

function assertLedgerAccepted(result: CoordinationLedgerValidationResult, expected: unknown): void {
  assert.ok(result !== null && isObjectValue(result));
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  assert.deepEqual(result.issues, []);

  if (!result.ok) assert.fail('ledger image should validate');
  assert.notEqual(result.ledger, expected);
  assert.deepEqual(JSON.parse(JSON.stringify(result.ledger)), expected);
}

function coordinationLedgerFixture(): CoordinationLedger {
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

describe('runtime envelope canonicalization boundary', () => {
  test('preserves the original canonicalization cause behind a safe envelope diagnostic', async () => {
    const { validateRuntimeEnvelope } = loadFreshEnvelopes();
    const primary = new Error();
    let messageReads = 0;
    Object.defineProperty(primary, 'message', {
      get() {
        messageReads++;
        throw new Error('unsafe message read');
      },
    });

    const input = new Proxy(
      { payload: null },
      {
        getOwnPropertyDescriptor(target, key) {
          if (key === 'payload') throw primary;

          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );

    let caught: unknown;

    try {
      validateRuntimeEnvelope(input);
    } catch (error) {
      caught = error;
    }

    assert.ok(caught instanceof Error);
    assert.equal(caught.message, 'runtime envelope rejected: [unprintable thrown value]');
    assert.ok(caught.cause === primary, 'the exact raw canonicalization cause must be retained');
    assert.equal(messageReads, 0);
  });

  test('distinguishes the ledger encoded byte cap from the canonical raw string cap', async () => {
    const { coordinationLedgerJson, validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const { MAX_CANONICAL_BYTES } = await import('../src/contracts/canonical-json-core.js');
    // A JSON string adds two quote bytes. At the cap it reaches schema rejection;
    // one encoded byte above it must stop at the earlier ledger byte guard.
    const exact = 'a'.repeat(MAX_CANONICAL_BYTES - 2);
    const above = 'a'.repeat(MAX_CANONICAL_BYTES - 1);
    assert.throws(() => coordinationLedgerJson(exact), {
      message: 'coordination ledger rejected: ledger record must match current CoordinationLedger/v1: must be object',
    });
    assert.throws(() => coordinationLedgerJson(above), {
      message: 'coordination ledger byte budget exceeded',
    });
    const exactResult = expectReturned(() => validateCoordinationLedgerV1(exact));
    assertLedgerRejection(exactResult, 'SCHEMA_INVALID', '$');
    assert.equal(
      exactResult.issues[0]!.message,
      'ledger record must match current CoordinationLedger/v1: must be object',
    );
    const aboveResult = expectReturned(() => validateCoordinationLedgerV1(above));
    assertLedgerRejection(aboveResult, 'SCHEMA_INVALID', '$');
    assert.equal(
      aboveResult.issues[0]!.message,
      'ledger record must match current CoordinationLedger/v1: canonical JSON input is invalid',
    );
  });

  test('owned paths preserve Unicode, device and historical wildcard boundaries', () => {
    const { safeWorkflowOwnedPath, safeHistoricalWorkflowOwnedPath } = loadFreshEnvelopes();

    const controls = Array.from({ length: 32 }, (_, index) => String.fromCodePoint(index)).concat(
      Array.from({ length: 33 }, (_, index) => String.fromCodePoint(0x7f + index)),
    );

    for (const segment of [
      '',
      '.',
      '..',
      '.GiT',
      'trailing.',
      'trailing ',
      'CON',
      'prn.json',
      'AUX',
      'nul.txt',
      'clock$',
      'CONIN$',
      'conout$.json',
      'com1',
      'COM9.txt',
      'com¹',
      'lpt².txt',
      'LPT³',
      'NUL.foo\u2028bar',
      'CON.foo\u2029bar',
      'COM1.foo\u2028bar',
      '<',
      '>',
      '|',
      '"',
      '?',
      '*',
      ...controls,
    ])
      assert.equal(
        expectReturned(() => safeWorkflowOwnedPath(`docs/${segment}/file.txt`)),
        false,
        segment,
      );

    for (const value of [
      'docs/ї🚀.txt',
      'docs/clocK$.txt',
      'docs/ſafe.txt',
      'docs/COM10.txt',
      'docs/LPT0.txt',
      'docs/notcon',
      'docs/name.git',
      'docs/\uFFFD.txt',
      'docs/ordinary.\u2028',
      'docs/ordinary \u2029',
      'docs/.GiT\u2028',
      'docs/NUL\u2028',
      'docs/CON\u2029',
      'docs/\u2029',
    ])
      assert.equal(
        expectReturned(() => safeWorkflowOwnedPath(value)),
        true,
        value,
      );

    for (const value of [null, undefined, 1, {}, []]) {
      assert.equal(
        expectReturned(() => invokeUntrusted(safeWorkflowOwnedPath, [value])),
        false,
      );
      assert.equal(
        expectReturned(() => invokeUntrusted(safeHistoricalWorkflowOwnedPath, [value])),
        false,
      );
    }

    const ordinarySegment = fc
      .array(fc.constantFrom('a', 'Z', '0', '_', '-', 'ї', 'α', 'K', 'ſ'), {
        minLength: 1,
        maxLength: 16,
      })
      .map((characters) => `part-${characters.join('')}`);

    const ordinaryPath = fc
      .array(ordinarySegment, { minLength: 1, maxLength: 5 })
      .map((segments) => segments.join('/'));

    assertProperty(
      fc.property(ordinaryPath, fc.constantFrom(...controls), (value, control) => {
        assert.equal(
          expectReturned(() => safeWorkflowOwnedPath(value)),
          true,
        );
        assert.equal(
          expectReturned(() => safeWorkflowOwnedPath(`${value}${control}.txt`)),
          false,
        );
      }),
      { seed: 20261011, numRuns: 256 },
    );
    const probeCharacters = new Set(['*', '?', '[', ']', '{', '}']);

    const arbitraryPath = fc
      .array(fc.integer({ min: 0, max: 0x10ffff }), { maxLength: 48 })
      .map((points) => String.fromCodePoint(...points));

    assertProperty(
      fc.property(arbitraryPath, (value) => {
        const accepted = expectReturned(() => safeWorkflowOwnedPath(value));

        if (accepted) assert.equal(path.posix.normalize(value), value);
      }),
      { seed: 20261013, numRuns: 256 },
    );
    assertProperty(
      fc.property(
        fc.oneof(arbitraryPath, fc.constantFrom('src/**', 'docs/[a-z]/{x,y}.?', 'a\\b', '.git/**')),
        (value) => {
          const probe = Array.from(value, (character) => (probeCharacters.has(character) ? 'x' : character)).join('');
          const historical = expectReturned(() => safeHistoricalWorkflowOwnedPath(value));
          const current = expectReturned(() => safeWorkflowOwnedPath(probe));
          assert.equal(historical, current);
        },
      ),
      { seed: 20261012, numRuns: 256 },
    );
  });

  test('consumes only the exact current revision binding and rejects unsafe workflow paths', async () => {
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
  });

  test("rejects a ticket that lists another ticket's claim", async () => {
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
    } satisfies Record<string, unknown>;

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
    } satisfies Record<string, unknown>;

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
    } satisfies Record<string, unknown>;

    const validLedger = expectReturned(() => validateCoordinationLedgerV1(ledger));
    expect(validLedger).not.toBeNull();
    expect(validLedger).toBeTypeOf('object');
    expect(Array.isArray(validLedger.issues)).toBe(true);
    expect(validLedger.ok).toBe(true);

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
    expect(bothClaimsResult).not.toBeNull();
    expect(bothClaimsResult).toBeTypeOf('object');
    expect(Array.isArray(bothClaimsResult.issues)).toBe(true);
    expect(bothClaimsResult.ok).toBe(true);

    const duplicateClaimResult = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...bothClaims,
        tickets: [ticket, { ...foreign, claim_ids: [ownClaim.claim_id, claim.claim_id] }],
      }),
    );

    assertLedgerRejection(duplicateClaimResult, 'TICKET_CLAIM_BINDING_INVALID', '$.tickets.1.claim_ids');
    assert.equal(duplicateClaimResult.issues[0]!.message, 'ticket references a claim owned by another ticket');
  });

  test('coordination schema rejection retains every diagnostic and leaves a later valid ledger usable', () => {
    const { validateCoordinationLedgerV1, coordinationLedgerJson } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const invalid = { ...ledger, revision: 0, workspace_id: 'not-a-workspace-digest' };
    const before = structuredClone(invalid);
    const result = expectReturned(() => validateCoordinationLedgerV1(invalid));
    expect(result).not.toBeNull();
    expect(result).toBeTypeOf('object');
    expect(Array.isArray(result.issues)).toBe(true);
    expect(result.ok).toBe(false);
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
      assert.equal(typeof issue.message, 'string');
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
  });

  test('captures descriptor values once before schema rejection and defers the clock option', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    let liveReads = 0;
    let clockReads = 0;
    let descriptorProbes = 0;

    const value = new Proxy(ledger, {
      get(target, key, receiver) {
        liveReads++;

        if (key === 'next_sequence') return 2;

        const observed: unknown = readProperty(target, key, receiver);

        return observed;
      },
      getOwnPropertyDescriptor(target, key) {
        if (key === 'next_sequence') {
          descriptorProbes++;

          return { configurable: true, enumerable: true, writable: true, value: 0 };
        }

        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });

    const result = expectReturned(() =>
      validateCoordinationLedgerV1(value, {
        get currentTimeMs() {
          clockReads++;

          return Date.parse('2026-10-16T00:00:00.000Z');
        },
      }),
    );

    assertLedgerRejection(result, 'SCHEMA_INVALID', '$.next_sequence');
    assert.equal(liveReads, 0);
    assert.equal(descriptorProbes, 1);
    assert.equal(clockReads, 0);
  });

  test('returns an isolated mutable ledger image built from valid descriptors', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const expected: unknown = JSON.parse(JSON.stringify(ledger));
    let liveReads = 0;
    let clockReads = 0;

    const value = new Proxy(ledger, {
      get(target, key, receiver) {
        liveReads++;

        if (key === 'workspace_id') return 'not-a-workspace-digest';

        const observed: unknown = readProperty(target, key, receiver);

        return observed;
      },
    });

    const result = expectReturned(() =>
      validateCoordinationLedgerV1(value, {
        get currentTimeMs() {
          clockReads++;

          return Date.parse('2026-10-16T00:00:00.000Z');
        },
      }),
    );

    assert.ok(result !== null && isObjectValue(result));
    assert.equal(result.ok, true);

    if (!result.ok) throw new Error('descriptor image should validate');
    const owned = result.ledger;
    assert.notEqual(owned, value);
    assert.notEqual(owned.tickets, ledger.tickets);
    assert.notEqual(owned.tickets[0], ledger.tickets[0]);
    assert.equal(Object.getPrototypeOf(owned), null);
    assert.equal(Object.getPrototypeOf(owned.tickets[0]), null);
    assert.deepEqual(JSON.parse(JSON.stringify(owned)), expected);
    assert.deepEqual(JSON.parse(JSON.stringify(ledger)), expected);
    assert.equal(liveReads, 0);
    assert.equal(clockReads, 1);
    Object.defineProperty(ledger, 'workspace_id', { value: 'c'.repeat(64) });
    Object.defineProperty(ledger.tickets[0]!, 'ticket_id', { value: 'ticket-mutated-after-validation' });
    assert.deepEqual(JSON.parse(JSON.stringify(owned)), expected);
    Object.defineProperty(owned, 'revision', { value: 2 });
    assert.equal(owned.revision, 2);
    assert.equal(ledger.revision, 1);
  });

  test('ledger capture failures reject without converting arbitrary thrown values', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    let conversions = 0;

    const hostile = {
      [Symbol.toPrimitive]() {
        conversions++;
        throw new Error('capture failure must not be converted');
      },
    };

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const failures: unknown[] = [cyclic, undefined, 1n];

    for (const failure of [null, undefined, hostile]) {
      failures.push(
        new Proxy(
          {},
          {
            getOwnPropertyDescriptor() {
              throw failure;
            },
            ownKeys() {
              return ['field'];
            },
          },
        ),
      );
    }

    type NestedEnvelopeValue = null | { child: NestedEnvelopeValue };

    let nested: NestedEnvelopeValue = null;

    for (let depth = 0; depth < 66; depth++) nested = { child: nested };
    failures.push(nested);

    for (const input of failures) {
      const result = expectReturned(() => validateCoordinationLedgerV1(input));
      assertLedgerRejection(result, 'SCHEMA_INVALID', '$');
      assert.equal(
        result.issues[0]!.message,
        'ledger record must match current CoordinationLedger/v1: canonical JSON input is invalid',
      );
    }

    assert.equal(conversions, 0);
  });

  test('coordination ledger codec preserves typed ticket and claim records without mutation', async () => {
    const {
      coordinationComponentJson,
      coordinationLedgerDigest,
      coordinationLedgerJson,
      validateCoordinationLedgerV1,
    } = loadFreshEnvelopes();

    const ledger = coordinationLedgerFixture();
    const before = structuredClone(ledger);

    const validation = expectReturned(() => validateCoordinationLedgerV1(ledger));
    expect(validation).not.toBeNull();
    expect(validation).toBeTypeOf('object');
    expect(Array.isArray(validation.issues)).toBe(true);
    expect(validation).toMatchObject({ ok: true, ledger });
    const encoded = expectReturned(() => coordinationLedgerJson(ledger));
    expect(encoded).toBeTypeOf('string');
    expect(JSON.parse(encoded)).toEqual(ledger);

    const ticketBytes = expectReturned(() =>
      coordinationComponentJson({ ticket: ledger.tickets[0], claims: ledger.claims }),
    );

    expect(ticketBytes).toBeTypeOf('string');
    expect(JSON.parse(ticketBytes)).toEqual({ ticket: ledger.tickets[0], claims: ledger.claims });

    const digest = expectReturned(() => coordinationLedgerDigest(ledger));
    expect(digest).toBeTypeOf('string');
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).toBe(createHash('sha256').update(encoded).digest('hex'));

    const reorderedDigest = expectReturned(() =>
      coordinationLedgerDigest(Object.fromEntries(Object.entries(ledger).reverse())),
    );

    expect(reorderedDigest).toBeTypeOf('string');
    expect(reorderedDigest).toBe(digest);
    const changedDigest = expectReturned(() => coordinationLedgerDigest({ ...ledger, revision: 2 }));
    expect(changedDigest).toBeTypeOf('string');
    expect(changedDigest).not.toBe(digest);
    const invalid = { ...ledger, workspace_id: 'not-a-workspace-digest' };
    expect(() => coordinationLedgerJson(invalid)).toThrow(/coordination ledger rejected/);
    expect(() => coordinationLedgerDigest(invalid)).toThrow(/coordination ledger rejected/);
    expect(() => coordinationComponentJson({ missing: undefined })).toThrow();
    expect(() => coordinationComponentJson('component', 65)).toThrow('canonical JSON root depth invalid');
    const { MAX_CANONICAL_BYTES } = await import('../src/contracts/public-ingress.js');
    const atByteLimit = '\n'.repeat(MAX_CANONICAL_BYTES / 2 - 1);
    const encodedAtByteLimit = expectReturned(() => coordinationComponentJson(atByteLimit));
    assert.equal(typeof encodedAtByteLimit, 'string');
    assert.ok(encodedAtByteLimit === JSON.stringify(atByteLimit));
    assert.equal(Buffer.byteLength(encodedAtByteLimit), MAX_CANONICAL_BYTES);
    assert.throws(() => coordinationComponentJson(atByteLimit + '\n'), {
      message: 'coordination ledger byte budget exceeded',
    });
    expect(ledger).toEqual(before);

    const executionResource = 'execution:work-owner';

    const executionLedger = {
      ...ledger,
      tickets: ledger.tickets.map((ticket) => ({
        ...ticket,
        exclusive_resources: [executionResource],
        active_resources: [executionResource],
      })),
      claims: ledger.claims.map((claim) => ({ ...claim, resources: [executionResource] })),
    };

    const executionValidation = expectReturned(() => validateCoordinationLedgerV1(executionLedger));
    expect(executionValidation).not.toBeNull();
    expect(executionValidation).toBeTypeOf('object');
    expect(Array.isArray(executionValidation.issues)).toBe(true);
    expect(executionValidation.ok).toBe(true);
    const executionEncoded = expectReturned(() => coordinationLedgerJson(executionLedger));
    expect(executionEncoded).toBeTypeOf('string');
    const executionWire: unknown = JSON.parse(executionEncoded);
    expect(executionWire).toEqual(executionLedger);
  });

  test('coordination ledger validates and emits the same captured Proxy image', async () => {
    const { coordinationLedgerJson } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    let liveReads = 0;
    let hookCalls = 0;

    const changing = new Proxy(ledger, {
      get(target, key, receiver) {
        if (key === 'revision') {
          liveReads += 1;

          return 999;
        }

        if (key === 'toJSON')
          return () => {
            hookCalls += 1;

            return {};
          };

        const observed: unknown = readProperty(target, key, receiver);

        return observed;
      },
    });

    const encoded = expectReturned(() => coordinationLedgerJson(changing));
    expect(encoded).toBeTypeOf('string');
    expect(JSON.parse(encoded)).toEqual(ledger);
    expect(liveReads).toBe(0);
    expect(hookCalls).toBe(0);
  });

  test('rejects an invalid captured ledger image even when live fields would pass', async () => {
    const { coordinationLedgerJson } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    let liveReads = 0;

    const input = new Proxy(ledger, {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

        if (key === 'next_sequence' && descriptor) return { ...descriptor, value: 0 };

        return descriptor;
      },
      get(target, key, receiver) {
        if (key === 'next_sequence') liveReads++;
        const observed: unknown = readProperty(target, key, receiver);

        return observed;
      },
    });

    expect(() => coordinationLedgerJson(input)).toThrow('coordination ledger rejected:');
    expect(liveReads).toBe(0);
    expect(ledger.next_sequence).toBe(2);
  });

  test('coordination ledger semantics bind claim authority, projections, FIFO, and notice history', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const ledgerBefore = structuredClone(ledger);
    const owner = ledger.tickets[0]!;
    const claim = ledger.claims[0]!;

    const earlierQueued = {
      ...owner,
      ticket_id: 'ticket-waiting',
      work_id: 'work-waiting',
      thread_id: 'thread-waiting',
      sequence: 1,
      status: 'queued' as const,
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: [...owner.exclusive_resources],
    };

    const activeAfterWaiter = { ...owner, sequence: 2 };

    const contender = {
      ...earlierQueued,
      ticket_id: 'ticket-contender',
      work_id: 'work-contender',
      thread_id: 'thread-contender',
      sequence: 2,
    };

    const notice = {
      schema: 'ConflictNotice/v1',
      notice_id: 'notice-1',
      generation: 1,
      contender_ticket_id: contender.ticket_id,
      contender_work_id: contender.work_id,
      owner_ticket_id: owner.ticket_id,
      owner_work_id: owner.work_id,
      owner_thread_id: owner.thread_id,
      resources: [...owner.exclusive_resources],
      status: 'resolved',
      acknowledgements: [{ actor: 'operator-1', at: '2026-09-18T00:00:01.000Z' }],
      created_at: '2026-09-18T00:00:00.000Z',
    };

    const disposition = {
      schema: 'ConflictDisposition/v1',
      disposition_id: 'disposition-1',
      subject_kind: 'notice',
      subject_id: notice.notice_id,
      kind: 'serialize',
      decided_by: 'operator-1',
      decision_pointer: 'decision:serialize',
      created_at: '2026-09-18T00:00:02.000Z',
    };

    const historicalLedger = {
      ...ledger,
      tickets: [owner, contender],
      notices: [notice],
      dispositions: [disposition],
      next_sequence: 3,
    };

    const historicalResult = expectReturned(() => validateCoordinationLedgerV1(historicalLedger));
    expect(historicalResult).not.toBeNull();
    expect(historicalResult).toBeTypeOf('object');
    expect(Array.isArray(historicalResult.issues)).toBe(true);
    expect(historicalResult.ok).toBe(true);

    const openNoticeLedger = {
      ...historicalLedger,
      notices: [{ ...notice, status: 'open', acknowledgements: [] }],
      dispositions: [],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(openNoticeLedger)),
      openNoticeLedger,
    );

    const partialOwnership = {
      ...ledger,
      tickets: [{ ...owner, exclusive_resources: [...owner.exclusive_resources, 'resource:unowned'] }],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(partialOwnership)),
      partialOwnership,
    );

    const acknowledgedResult = expectReturned(() =>
      validateCoordinationLedgerV1({ ...historicalLedger, notices: [{ ...notice, status: 'acknowledged' }] }),
    );

    expect(acknowledgedResult).not.toBeNull();
    expect(acknowledgedResult).toBeTypeOf('object');
    expect(Array.isArray(acknowledgedResult.issues)).toBe(true);
    expect(acknowledgedResult.ok).toBe(true);

    const expandedNotice = {
      ...notice,
      resources: [...notice.resources, 'file:docs/guide.md'],
      acknowledgements: [...notice.acknowledgements, { actor: 'operator-2', at: '2026-09-18T00:00:02.000Z' }],
    };

    const multiNotice = {
      ...historicalLedger,
      notices: [expandedNotice, { ...expandedNotice, notice_id: 'notice-2' }],
      dispositions: [disposition, { ...disposition, disposition_id: 'disposition-2', subject_id: 'notice-2' }],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(multiNotice)),
      multiNotice,
    );
    const collidingClaim = { ...claim, claim_id: notice.notice_id };

    const noticeWithClaimCollision = {
      ...historicalLedger,
      tickets: [{ ...owner, claim_ids: [collidingClaim.claim_id] }, contender],
      claims: [collidingClaim],
      dispositions: [
        { ...disposition, subject_kind: 'claim', subject_id: collidingClaim.claim_id, kind: 'recover_expired' },
      ],
    };

    assertLedgerRejection(
      expectReturned(() => validateCoordinationLedgerV1(noticeWithClaimCollision)),
      'NOTICE_DISPOSITION_MISSING',
      '$.notices.0',
    );
    const queuedOwner = { ...ledger, tickets: [{ ...owner, status: 'queued' }] };
    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(queuedOwner)),
      queuedOwner,
    );

    const cases: ReadonlyArray<{
      readonly value: unknown;
      readonly code: string;
      readonly path: string;
    }> = [
      ...(['active', 'ready_for_handoff'] as const).map((status) => {
        const resources = [...owner.exclusive_resources, 'file:src/other.ts'];

        const earlier = {
          ...owner,
          ticket_id: 'ticket-earlier',
          work_id: 'work-earlier',
          thread_id: 'thread-earlier',
          sequence: 1,
          status,
          claim_ids: ['claim-earlier'],
          exclusive_resources: resources,
          active_resources: resources,
        };

        const earlierClaim = {
          ...claim,
          claim_id: 'claim-earlier',
          ticket_id: earlier.ticket_id,
          work_id: earlier.work_id,
          thread_id: earlier.thread_id,
          resources,
        };

        return {
          value: { ...ledger, tickets: [earlier, activeAfterWaiter], claims: [earlierClaim, claim], next_sequence: 3 },
          code: 'FIFO_VIOLATION',
          path: '$.tickets.1.active_resources',
        };
      }),
      {
        value: {
          ...ledger,
          tickets: [
            earlierQueued,
            { ...activeAfterWaiter, exclusive_resources: ['file:SRC/TASK.TS'], active_resources: ['file:SRC/TASK.TS'] },
          ],
          claims: [{ ...claim, resources: ['file:SRC/TASK.TS'] }],
          next_sequence: 3,
        },
        code: 'FIFO_VIOLATION',
        path: '$.tickets.1.active_resources',
      },
      {
        value: { ...ledger, tickets: [{ ...owner, status: 'blocked' }] },
        code: 'INACTIVE_TICKET_OWNS_RESOURCE',
        path: '$.tickets.0.active_resources',
      },
      {
        value: {
          ...ledger,
          tickets: [
            {
              ...owner,
              status: 'released',
              active_resources: [],
              blocked_resources: [...owner.exclusive_resources],
              expires_at: null,
            },
          ],
          claims: [{ ...claim, status: 'released' }],
        },
        code: 'CLOSED_TICKET_BLOCKED',
        path: '$.tickets.0.blocked_resources',
      },
      {
        value: {
          ...ledger,
          tickets: [
            {
              ...owner,
              status: 'ready_for_handoff',
              exclusive_resources: [...owner.exclusive_resources, 'file:src/other.ts'],
            },
          ],
        },
        code: 'READY_OWNERSHIP_INCOMPLETE',
        path: '$.tickets.0',
      },
      {
        value: { ...ledger, claims: [{ ...claim, thread_id: 'foreign-thread' }] },
        code: 'CLAIM_AUTHORITY_INVALID',
        path: '$.claims.0',
      },
      {
        value: { ...ledger, claims: [{ ...claim, work_id: 'foreign-work' }] },
        code: 'CLAIM_AUTHORITY_INVALID',
        path: '$.claims.0',
      },
      {
        value: {
          ...ledger,
          tickets: [{ ...owner, active_resources: [], expires_at: null }],
          claims: [{ ...claim, generation: 2, status: 'released' }],
        },
        code: 'CLAIM_AUTHORITY_INVALID',
        path: '$.claims.0',
      },
      {
        value: {
          ...ledger,
          open_generation: 2,
          tickets: [{ ...owner, generation: 2 }],
          claims: [{ ...claim, generation: 1 }],
        },
        code: 'CLAIM_AUTHORITY_INVALID',
        path: '$.claims.0',
      },
      {
        value: { ...ledger, tickets: [{ ...owner, claim_ids: [] }] },
        code: 'CLAIM_AUTHORITY_INVALID',
        path: '$.claims.0',
      },
      {
        value: { ...ledger, tickets: [{ ...owner, active_resources: [] }] },
        code: 'ACTIVE_RESOURCE_PROJECTION_INVALID',
        path: '$.tickets.0.active_resources',
      },
      {
        value: {
          ...ledger,
          tickets: [
            {
              ...owner,
              exclusive_resources: [...owner.exclusive_resources, 'file:src/other.ts'],
              active_resources: ['file:src/other.ts'],
            },
          ],
        },
        code: 'ACTIVE_RESOURCE_PROJECTION_INVALID',
        path: '$.tickets.0.active_resources',
      },
      {
        value: {
          ...ledger,
          tickets: [
            {
              ...owner,
              exclusive_resources: [...owner.exclusive_resources, 'file:src/z.ts'],
              active_resources: [...owner.active_resources, 'file:src/z.ts'],
            },
          ],
        },
        code: 'ACTIVE_RESOURCE_PROJECTION_INVALID',
        path: '$.tickets.0.active_resources',
      },
      {
        value: { ...ledger, tickets: [{ ...owner, expires_at: null }] },
        code: 'TICKET_EXPIRY_PROJECTION_INVALID',
        path: '$.tickets.0.expires_at',
      },
      {
        value: { ...ledger, tickets: [earlierQueued, activeAfterWaiter], next_sequence: 3 },
        code: 'FIFO_VIOLATION',
        path: '$.tickets.1.active_resources',
      },
      {
        value: { ...ledger, tickets: [activeAfterWaiter, earlierQueued], next_sequence: 3 },
        code: 'FIFO_VIOLATION',
        path: '$.tickets.0.active_resources',
      },
      ...([' resource:unrelated', 'file:../private.ts'] as const).map((badKey) => ({
        value: {
          ...ledger,
          tickets: [
            activeAfterWaiter,
            {
              ...earlierQueued,
              exclusive_resources: [...owner.exclusive_resources, badKey],
              blocked_resources: [badKey, ...owner.exclusive_resources],
            },
          ],
          next_sequence: 3,
        },
        code: badKey.startsWith('file:') ? 'RESOURCE_PATH_UNSAFE' : 'RESOURCE_KEY_INVALID',
        path: '$.tickets',
      })),
      {
        value: { ...ledger, claims: [{ ...claim, ticket_id: 'ticket-absent' }] },
        code: 'CLAIM_TICKET_MISSING',
        path: '$.claims.0.ticket_id',
      },
      {
        value: { ...ledger, tickets: [{ ...owner, claim_ids: [...owner.claim_ids, 'claim-absent'] }] },
        code: 'TICKET_CLAIM_MISSING',
        path: '$.tickets.0.claim_ids',
      },
      {
        value: { ...historicalLedger, notices: [{ ...notice, status: 'acknowledged', acknowledgements: [] }] },
        code: 'NOTICE_ACKNOWLEDGEMENT_MISSING',
        path: '$.notices.0.acknowledgements',
      },
      {
        value: { ...historicalLedger, notices: [{ ...notice, owner_ticket_id: 'ticket-absent' }] },
        code: 'NOTICE_TICKET_MISSING',
        path: '$.notices.0',
      },
      {
        value: { ...historicalLedger, notices: [{ ...notice, resources: [...notice.resources, 'file:SRC/TASK.TS'] }] },
        code: 'NOTICE_RESOURCE_DUPLICATE',
        path: '$.notices.0.resources',
      },
      {
        value: {
          ...historicalLedger,
          notices: [
            {
              ...notice,
              acknowledgements: [...notice.acknowledgements, { actor: 'operator-1', at: '2026-09-18T00:00:02.000Z' }],
            },
          ],
        },
        code: 'NOTICE_ACKNOWLEDGEMENT_DUPLICATE',
        path: '$.notices.0.acknowledgements',
      },
      { value: { ...historicalLedger, dispositions: [] }, code: 'NOTICE_DISPOSITION_MISSING', path: '$.notices.0' },
      {
        value: {
          ...historicalLedger,
          notices: [{ ...notice, status: 'open', acknowledgements: [] }],
          dispositions: [{ ...disposition, subject_id: claim.claim_id }],
        },
        code: 'DISPOSITION_SUBJECT_MISSING',
        path: '$.dispositions.0',
      },
      {
        value: {
          ...historicalLedger,
          notices: [{ ...notice, status: 'open', acknowledgements: [] }],
          dispositions: [
            { ...disposition, subject_kind: 'claim', kind: 'recover_expired', subject_id: notice.notice_id },
          ],
        },
        code: 'DISPOSITION_SUBJECT_MISSING',
        path: '$.dispositions.0',
      },
      {
        value: { ...historicalLedger, notices: [{ ...notice, resources: ['file:../private.ts'] }] },
        code: 'RESOURCE_PATH_UNSAFE',
        path: '$.notices.0.resources.0',
      },
      {
        value: {
          ...ledger,
          tickets: [
            {
              ...owner,
              active_resources: [],
              expires_at: null,
              status: 'read_only',
              blocked_resources: [...owner.exclusive_resources],
            },
          ],
          claims: [{ ...claim, status: 'released' }],
        },
        code: 'CLOSED_TICKET_BLOCKED',
        path: '$.tickets.0.blocked_resources',
      },
      {
        value: {
          ...historicalLedger,
          notices: [{ ...notice, status: 'acknowledged' }],
          dispositions: [{ ...disposition, subject_id: 'notice-absent' }],
        },
        code: 'DISPOSITION_SUBJECT_MISSING',
        path: '$.dispositions.0',
      },
      {
        value: { ...multiNotice, dispositions: [{ ...disposition, subject_id: 'notice-2' }] },
        code: 'NOTICE_DISPOSITION_MISSING',
        path: '$.notices.0',
      },
    ];

    for (const row of cases) {
      const before = structuredClone(row.value);
      const result = expectReturned(() => validateCoordinationLedgerV1(row.value));
      assertLedgerRejection(result, row.code, row.path);
      expect(row.value).toEqual(before);
    }

    const partiallyOutOfScopeClaimLedger = {
      ...ledger,
      tickets: [{ ...owner, active_resources: [...claim.resources, 'file:src/other.ts'] }],
      claims: [{ ...claim, resources: [...claim.resources, 'file:src/other.ts'] }],
    };

    const partiallyOutOfScopeClaimResult = expectReturned(() =>
      validateCoordinationLedgerV1(partiallyOutOfScopeClaimLedger),
    );

    assertLedgerRejection(partiallyOutOfScopeClaimResult, 'ACTIVE_CLAIM_SCOPE_INVALID', '$.claims.0.resources');
    assert.equal(partiallyOutOfScopeClaimResult.issues[0]!.message, 'active claim exceeds ticket resource scope');

    const malformedHistoricalClaim = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...ledger,
        tickets: [{ ...owner, active_resources: [], expires_at: null }],
        claims: [{ ...claim, status: 'released', resources: ['file:../private.ts'] }],
      }),
    );

    assertLedgerRejection(malformedHistoricalClaim, 'RESOURCE_PATH_UNSAFE', '$.claims.0.resources.0');

    const historicalClaimLedger = {
      ...ledger,
      tickets: [
        {
          ...owner,
          exclusive_resources: ['file:docs/a*.md'],
          active_resources: [],
          expires_at: null,
        },
      ],
      claims: [{ ...claim, resources: ['file:docs/a*.md'], status: 'released' as const }],
    };

    const historicalClaimResult = expectReturned(() => validateCoordinationLedgerV1(historicalClaimLedger));
    expect(historicalClaimResult).not.toBeNull();
    expect(historicalClaimResult).toBeTypeOf('object');
    expect(Array.isArray(historicalClaimResult.issues)).toBe(true);
    expect(historicalClaimResult).toEqual({ ok: true, ledger: historicalClaimLedger, issues: [] });
    const readyLedger = { ...ledger, tickets: [{ ...owner, status: 'ready_for_handoff' as const }] };
    const readyResult = expectReturned(() => validateCoordinationLedgerV1(readyLedger));
    expect(readyResult).not.toBeNull();
    expect(readyResult).toBeTypeOf('object');
    expect(Array.isArray(readyResult.issues)).toBe(true);
    expect(readyResult.ok).toBe(true);
    const pastLease = '1969-12-31T00:00:00.000Z';

    const noObservedClock = {
      ...readyLedger,
      tickets: readyLedger.tickets.map((ticket) => ({ ...ticket, expires_at: pastLease })),
      claims: readyLedger.claims.map((entry) => ({ ...entry, lease_expires_at: pastLease })),
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(noObservedClock)),
      noObservedClock,
    );

    const currentReadyResult = expectReturned(() =>
      validateCoordinationLedgerV1(readyLedger, { currentTimeMs: Date.parse('2098-09-18T00:00:00.000Z') }),
    );

    expect(currentReadyResult).not.toBeNull();
    expect(currentReadyResult).toBeTypeOf('object');
    expect(Array.isArray(currentReadyResult.issues)).toBe(true);
    expect(currentReadyResult.ok).toBe(true);

    const expired = expectReturned(() =>
      validateCoordinationLedgerV1(readyLedger, {
        currentTimeMs: Date.parse('2100-09-18T00:00:00.000Z'),
      }),
    );

    expect(expired).not.toBeNull();
    expect(expired).toBeTypeOf('object');
    expect(Array.isArray(expired.issues)).toBe(true);
    expect(expired.issues.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'READY_LEASE_EXPIRED', path: '$.tickets.0' },
    ]);
    expect(ledger).toEqual(ledgerBefore);
  });

  test('rejects overlapping resources across active claims on one ticket', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const ticket = ledger.tickets[0]!;
    const claim = ledger.claims[0]!;
    const overlappingClaim: CoordinationClaim = { ...claim, claim_id: 'claim-overlap' };

    const overlapping = {
      ...ledger,
      tickets: [{ ...ticket, claim_ids: [...ticket.claim_ids, overlappingClaim.claim_id] }],
      claims: [...ledger.claims, overlappingClaim],
    } satisfies CoordinationLedger;

    const before = structuredClone(overlapping);
    const result = expectReturned(() => validateCoordinationLedgerV1(overlapping));
    assertLedgerRejection(result, 'ACTIVE_CLAIM_RESOURCE_DUPLICATE', '$.tickets.0.active_resources');
    expect(overlapping).toEqual(before);

    const releasedClaim: CoordinationClaim = { ...overlappingClaim, status: 'released' };

    const caseAlias = {
      ...overlapping,
      claims: [claim, { ...overlappingClaim, resources: ['file:SRC/TASK.TS'] }],
    } satisfies CoordinationLedger;

    const aliasResult = expectReturned(() => validateCoordinationLedgerV1(caseAlias));
    assert.equal(aliasResult.ok, false);
    assert.deepEqual(
      aliasResult.issues.map(({ code, path }) => ({ code, path })),
      [{ code: 'ACTIVE_CLAIM_SCOPE_INVALID', path: '$.claims.1.resources' }],
    );
    const inactiveOverlap = { ...overlapping, claims: [claim, releasedClaim] } satisfies CoordinationLedger;
    expect(expectReturned(() => validateCoordinationLedgerV1(inactiveOverlap))).toEqual({
      ok: true,
      ledger: inactiveOverlap,
      issues: [],
    });

    const otherResource = 'file:src/other.ts';
    const laterLeaseExpiresAt = '2099-09-19T00:00:00.000Z';

    const disjoint = {
      ...overlapping,
      tickets: [
        {
          ...overlapping.tickets[0]!,
          exclusive_resources: [...ticket.exclusive_resources, otherResource],
          active_resources: [...ticket.active_resources, otherResource],
        },
      ],
      claims: [claim, { ...overlappingClaim, resources: [otherResource], lease_expires_at: laterLeaseExpiresAt }],
    } satisfies CoordinationLedger;

    assertLedgerAccepted(
      expectReturned(() =>
        validateCoordinationLedgerV1(disjoint, {
          currentTimeMs: Date.parse('2099-09-17T00:00:00.000Z'),
        }),
      ),
      disjoint,
    );

    const laterExpiryResult = expectReturned(() =>
      validateCoordinationLedgerV1(
        {
          ...disjoint,
          tickets: [{ ...disjoint.tickets[0]!, expires_at: laterLeaseExpiresAt }],
        },
        { currentTimeMs: Date.parse('2099-09-17T00:00:00.000Z') },
      ),
    );

    const reverseClaimOrder = { ...disjoint, claims: [...disjoint.claims].reverse() };
    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(reverseClaimOrder)),
      reverseClaimOrder,
    );

    const readyWithTwoClaims = {
      ...disjoint,
      tickets: [{ ...disjoint.tickets[0]!, status: 'ready_for_handoff' as const }],
    } satisfies CoordinationLedger;

    assertLedgerAccepted(
      expectReturned(() =>
        validateCoordinationLedgerV1(readyWithTwoClaims, { currentTimeMs: Date.parse('2099-09-17T00:00:00.000Z') }),
      ),
      readyWithTwoClaims,
    );

    for (const currentTime of ['2099-09-18T00:00:00.000Z', '2099-09-18T12:00:00.000Z']) {
      assertLedgerRejection(
        expectReturned(() =>
          validateCoordinationLedgerV1(readyWithTwoClaims, {
            currentTimeMs: Date.parse(currentTime),
          }),
        ),
        'READY_LEASE_EXPIRED',
        '$.tickets.0',
      );
    }

    assert.equal(laterExpiryResult.ok, false);
    assert.equal(laterExpiryResult.ledger, null);
    assert.deepEqual(
      laterExpiryResult.issues.map(({ code, path }) => ({ code, path })),
      [{ code: 'TICKET_EXPIRY_PROJECTION_INVALID', path: '$.tickets.0.expires_at' }],
    );
  });

  test.each([
    ['mixed offset', '2026-10-17T08:00:00Z', '2026-10-17T10:00:00+03:00'],
    ['submillisecond', '2026-10-17T07:00:00.0000009Z', '2026-10-17T10:00:00.0000001+03:00'],
    ['mixed fractional precision', '2026-10-17T07:00:00.0001Z', '2026-10-17T07:00:00.000010Z'],
    ['nanosecond', '2026-10-17T07:00:00.000000001Z', '2026-10-17T10:00:00.000000000+03:00'],
    ['fraction against no fraction', '2026-10-17T07:00:00.0000001Z', '2026-10-17T10:00:00+03:00'],
    ['negative epoch fraction and offset', '1969-12-31T23:59:59.999000001Z', '1970-01-01T02:59:59.999+03:00'],
  ] as const)(
    'projects the earliest %s lease by instant and preserves wire timestamps',
    async (_label, laterInstantWireExpiry, earlierInstantWireExpiry) => {
      const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
      const ledger = coordinationLedgerFixture();
      const ticket = ledger.tickets[0]!;
      const claim = ledger.claims[0]!;
      const secondResource = 'file:src/other.ts';

      const secondClaim: CoordinationClaim = {
        ...claim,
        claim_id: 'claim-second',
        resources: [secondResource],
        lease_expires_at: laterInstantWireExpiry,
        created_at: '2026-10-16T00:00:00Z',
        renewed_at: '2026-10-16T00:00:00Z',
      };

      const twoClaims = {
        ...ledger,
        tickets: [
          {
            ...ticket,
            created_at: '2026-10-16T00:00:00Z',
            exclusive_resources: [...ticket.exclusive_resources, secondResource],
            active_resources: [...ticket.active_resources, secondResource],
            claim_ids: [...ticket.claim_ids, secondClaim.claim_id],
            expires_at: earlierInstantWireExpiry,
          },
        ],
        claims: [
          {
            ...claim,
            lease_expires_at: earlierInstantWireExpiry,
            created_at: '2026-10-16T00:00:00Z',
            renewed_at: '2026-10-16T00:00:00Z',
          },
          secondClaim,
        ],
      } satisfies CoordinationLedger;

      const before = structuredClone(twoClaims);

      const accepted = expectReturned(() => validateCoordinationLedgerV1(twoClaims));
      assertLedgerAccepted(accepted, twoClaims);
      assert.equal(accepted.ledger!.tickets[0]!.expires_at, earlierInstantWireExpiry);
      assert.deepEqual(twoClaims, before);

      const reversedClaims = { ...twoClaims, claims: [...twoClaims.claims].reverse() };
      const reversedBefore = structuredClone(reversedClaims);
      const reversedAccepted = expectReturned(() => validateCoordinationLedgerV1(reversedClaims));
      assertLedgerAccepted(reversedAccepted, reversedClaims);
      assert.equal(reversedAccepted.ledger!.tickets[0]!.expires_at, earlierInstantWireExpiry);
      assert.deepEqual(reversedClaims, reversedBefore);

      const lexicalMinimumProjection = {
        ...twoClaims,
        tickets: [{ ...twoClaims.tickets[0]!, expires_at: laterInstantWireExpiry }],
      };

      const rejected = expectReturned(() => validateCoordinationLedgerV1(lexicalMinimumProjection));
      assertLedgerRejection(rejected, 'TICKET_EXPIRY_PROJECTION_INVALID', '$.tickets.0.expires_at');
      assert.deepEqual(twoClaims, before);
    },
  );

  test('breaks equal-instant lease projection ties by the existing lexical order independent of claim order', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const ticket = ledger.tickets[0]!;
    const claim = ledger.claims[0]!;
    const lexicalMinimum = '2026-10-17T07:00:00Z';
    const lexicalMaximum = '2026-10-17T10:00:00+03:00';
    const secondResource = 'file:src/other.ts';

    const secondClaim: CoordinationClaim = {
      ...claim,
      claim_id: 'claim-second',
      resources: [secondResource],
      lease_expires_at: lexicalMaximum,
      created_at: '2026-10-16T00:00:00Z',
      renewed_at: '2026-10-16T00:00:00Z',
    };

    const tiedClaims = {
      ...ledger,
      tickets: [
        {
          ...ticket,
          created_at: '2026-10-16T00:00:00Z',
          exclusive_resources: [...ticket.exclusive_resources, secondResource],
          active_resources: [...ticket.active_resources, secondResource],
          claim_ids: [...ticket.claim_ids, secondClaim.claim_id],
          expires_at: lexicalMinimum,
        },
      ],
      claims: [
        {
          ...claim,
          lease_expires_at: lexicalMinimum,
          created_at: '2026-10-16T00:00:00Z',
          renewed_at: '2026-10-16T00:00:00Z',
        },
        secondClaim,
      ],
    } satisfies CoordinationLedger;

    const before = structuredClone(tiedClaims);

    const comparatorAssertions: Array<() => void> = [];

    const nativeToSorted = Array.prototype.toSorted;

    const sortSpy = spyOn(Array.prototype, 'toSorted').mockImplementation(function <T>(
      this: T[],
      compareFn?: (left: T, right: T) => number,
    ): T[] {
      if (!compareFn) return nativeToSorted.call(this);

      return nativeToSorted.call(this, (left: T, right: T) => {
        comparatorAssertions.push(() => {
          assert.equal(compareFn(left, left), 0, 'native sort comparator must return zero for the same row');
          assert.equal(compareFn(right, right), 0, 'native sort comparator must return zero for the same row');
          assert.equal(
            Math.sign(compareFn(left, right)) + Math.sign(compareFn(right, left)),
            0,
            'native sort comparator must be antisymmetric for rows it compares',
          );
        });

        return compareFn(left, right);
      });
    });

    let accepted: CoordinationLedgerValidationResult;

    try {
      accepted = expectReturned(() => validateCoordinationLedgerV1(tiedClaims));
    } finally {
      sortSpy.mockRestore();
    }

    assert.ok(comparatorAssertions.length > 0, 'public validation must pass its lease comparator to native toSorted');

    for (const assertComparator of comparatorAssertions) assertComparator();

    assertLedgerAccepted(accepted, tiedClaims);
    assert.equal(accepted.ledger!.tickets[0]!.expires_at, lexicalMinimum);

    const reversed = { ...tiedClaims, claims: [...tiedClaims.claims].reverse() };
    const reversedBefore = structuredClone(reversed);
    const reversedAccepted = expectReturned(() => validateCoordinationLedgerV1(reversed));
    assertLedgerAccepted(reversedAccepted, reversed);
    assert.equal(reversedAccepted.ledger!.tickets[0]!.expires_at, lexicalMinimum);
    assert.deepEqual(tiedClaims, before);
    assert.deepEqual(reversed, reversedBefore);
  });

  test('reports case aliases in ticket exclusive resources', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();

    const value: CoordinationLedger = {
      ...ledger,
      tickets: [{ ...ledger.tickets[0]!, exclusive_resources: ['file:src/task.ts', 'file:SRC/TASK.TS'] }],
    };

    const before = structuredClone(value);
    const result = expectReturned(() => validateCoordinationLedgerV1(value));
    assertLedgerRejection(result, 'TICKET_RESOURCE_DUPLICATE', '$.tickets.0.exclusive_resources');
    assert.deepEqual(value, before);
  });

  test('reports duplicate ticket and claim identity diagnostics', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const ledger = coordinationLedgerFixture();
    const ticket = ledger.tickets[0]!;
    const claim = ledger.claims[0]!;

    const cases = [
      {
        value: { ...ledger, tickets: [ticket, { ...ticket, sequence: 2 }], next_sequence: 3 },
        code: 'TICKET_ID_DUPLICATE',
        path: '$.tickets',
      },
      {
        value: { ...ledger, tickets: [ticket, { ...ticket, ticket_id: 'ticket-next' }], next_sequence: 3 },
        code: 'TICKET_SEQUENCE_DUPLICATE',
        path: '$.tickets',
      },
      { value: { ...ledger, claims: [claim, { ...claim }] }, code: 'CLAIM_ID_DUPLICATE', path: '$.claims' },
      {
        value: { ...ledger, tickets: [{ ...ticket, claim_ids: [claim.claim_id, claim.claim_id] }] },
        code: 'SCHEMA_INVALID',
        path: '$.tickets.0.claim_ids',
      },
    ];

    for (const row of cases) {
      const result = expectReturned(() => validateCoordinationLedgerV1(row.value));
      assertLedgerRejection(result, row.code, row.path);
    }
  });

  test('rejects malformed ledger keys and calendar dates with their exact diagnostics', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const ticket = base.tickets[0]!;
    const claim = base.claims[0]!;

    for (const value of [' file:src/task.ts', 'file:src/task.ts ', 'file:src/\u0001task.ts']) {
      const result = expectReturned(() =>
        validateCoordinationLedgerV1({ ...base, claims: [{ ...claim, resources: [value] }] }),
      );

      assert.deepEqual(result.issues, [
        { code: 'RESOURCE_KEY_INVALID', path: '$.claims.0.resources.0', message: 'resource key is invalid' },
      ]);
      assert.equal(result.ok, false);
      assert.equal(result.ledger, null);

      const historical = expectReturned(() =>
        validateCoordinationLedgerV1({
          ...base,
          claims: [],
          tickets: [
            {
              ...ticket,
              exclusive_resources: [value],
              status: 'released',
              claim_ids: [],
              active_resources: [],
              expires_at: null,
            },
          ],
        }),
      );

      assert.deepEqual(historical.issues, [
        { code: 'RESOURCE_KEY_INVALID', path: '$.tickets.0.exclusive_resources.0', message: 'resource key is invalid' },
      ]);
      assert.equal(historical.ok, false);
      assert.equal(historical.ledger, null);
    }

    for (const field of ['lease_expires_at', 'created_at', 'renewed_at']) {
      const invalidTime = expectReturned(() =>
        validateCoordinationLedgerV1({ ...base, claims: [{ ...claim, [field]: '2099-02-29T00:00:00Z' }] }),
      );

      assert.deepEqual(invalidTime.issues, [
        { code: 'TIMESTAMP_INVALID', path: '$.claims.0.' + field, message: 'lease expiry is invalid' },
      ]);
      assert.equal(invalidTime.ok, false);
      assert.equal(invalidTime.ledger, null);
    }

    const invalidTicketTime = expectReturned(() =>
      validateCoordinationLedgerV1({ ...base, tickets: [{ ...ticket, created_at: '2099-02-29T00:00:00Z' }] }),
    );

    assertLedgerRejection(invalidTicketTime, 'TIMESTAMP_INVALID', '$.tickets.0.created_at');
    assert.equal(invalidTicketTime.issues[0]!.message, 'lease expiry is invalid');
  });

  test('checks normalized resource aliases and combined ticket scope before projections', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const ticket = base.tickets[0]!;
    const claim = base.claims[0]!;
    const aliases = ['file:src/task.ts', 'file:SRC/TASK.TS'];

    for (const row of [
      {
        value: {
          ...base,
          tickets: [{ ...ticket, exclusive_resources: aliases }],
          claims: [{ ...claim, resources: aliases }],
        },
        code: 'CLAIM_RESOURCE_DUPLICATE',
        pointer: '$.claims.0.resources',
      },
      {
        value: { ...base, tickets: [{ ...ticket, contour_keys: aliases }] },
        code: 'TICKET_CONTOUR_DUPLICATE',
        pointer: '$.tickets.0.contour_keys',
      },
      {
        value: { ...base, tickets: [{ ...ticket, contour_keys: ['file:../private.ts'] }] },
        code: 'RESOURCE_PATH_UNSAFE',
        pointer: '$.tickets.0.contour_keys.0',
      },
      {
        value: { ...base, tickets: [{ ...ticket, blocked_resources: ['file:../private.ts'] }] },
        code: 'RESOURCE_PATH_UNSAFE',
        pointer: '$.tickets.0.resources.1',
      },
      {
        value: { ...base, tickets: [{ ...ticket, blocked_resources: [...ticket.active_resources] }] },
        code: 'TICKET_ACTIVE_RESOURCE_DUPLICATE',
        pointer: '$.tickets.0',
      },
      {
        value: { ...base, tickets: [{ ...ticket, blocked_resources: ['resource:outside-scope'] }] },
        code: 'TICKET_RESOURCE_SCOPE_INVALID',
        pointer: '$.tickets.0',
      },
    ]) {
      const result = expectReturned(() => validateCoordinationLedgerV1(row.value));
      assertLedgerRejection(result, row.code, row.pointer);

      if (row.code === 'TICKET_RESOURCE_SCOPE_INVALID')
        assert.equal(result.issues[0]!.message, 'ticket resources exceed exclusive scope');
    }
  });

  test('keeps Unicode file keys distinct when uppercase folding would merge them', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const resources = ['file:src/ß.ts', 'file:src/ss.ts'];

    const ledger = {
      ...base,
      tickets: [{ ...base.tickets[0]!, exclusive_resources: resources, active_resources: resources }],
      claims: [{ ...base.claims[0]!, resources }],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(ledger)),
      ledger,
    );
  });

  test('accepts a released claim from an earlier ticket generation', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const historical = {
      ...base,
      open_generation: 2,
      tickets: [{ ...base.tickets[0]!, generation: 2, status: 'released', active_resources: [], expires_at: null }],
      claims: [{ ...base.claims[0]!, generation: 1, status: 'released' }],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(historical)),
      historical,
    );

    const historicalOutsideCurrentScope = {
      ...historical,
      claims: [
        {
          ...historical.claims[0]!,
          thread_id: 'thread-earlier-generation',
          resources: ['file:archive/old-task.ts'],
        },
      ],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(historicalOutsideCurrentScope)),
      historicalOutsideCurrentScope,
    );
  });

  test('rejects a wildcard resource at the active claim boundary', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();
    const wildcard = 'file:src/*.ts';

    const result = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...base,
        tickets: [{ ...base.tickets[0]!, exclusive_resources: [wildcard], active_resources: [wildcard] }],
        claims: [{ ...base.claims[0]!, resources: [wildcard] }],
      }),
    );

    assertLedgerRejection(result, 'RESOURCE_PATH_UNSAFE', '$.claims.0.resources.0');
    assert.equal(result.issues[0]!.message, 'resource file path is unsafe');
  });

  test('rejects a ticket sequence equal to the next sequence', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const result = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...base,
        tickets: [{ ...base.tickets[0]!, sequence: 2 }],
        next_sequence: 2,
      }),
    );

    assertLedgerRejection(result, 'TICKET_SEQUENCE_INVALID', '$.tickets.0.sequence');
    assert.equal(result.issues[0]!.message, 'ticket sequence is outside ledger order');
  });

  test('enforces aggregate coordination ledger record and resource budgets', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const notice = {
      schema: 'ConflictNotice/v1',
      notice_id: 'notice-duplicate',
      generation: 1,
      contender_ticket_id: 'ticket-owner',
      contender_work_id: 'work-contender',
      owner_ticket_id: 'ticket-owner',
      owner_work_id: 'work-owner',
      owner_thread_id: 'thread-owner',
      resources: ['file:src/task.ts'],
      status: 'open',
      acknowledgements: [],
      created_at: '2026-09-18T00:00:00.000Z',
    };

    for (const [count, code, pointer, message] of [
      [4094, 'HISTORY_ID_DUPLICATE', '$.notices', 'notices identifiers contains aliases or duplicate identifiers'],
      [4095, 'AGGREGATE_RECORD_LIMIT', '$', 'coordination ledger aggregate record limit exceeded'],
    ] as const) {
      const result = expectReturned(() =>
        validateCoordinationLedgerV1({
          ...base,
          notices: Array.from({ length: count }, () => notice),
        }),
      );

      assertLedgerRejection(result, code, pointer);
      assert.equal(result.issues[0]!.message, message);
    }

    const resourceList = (prefix: string, length: number) => Array.from({ length }, (_, index) => `${prefix}:${index}`);
    const contourKeys = resourceList('contour', 128);
    const exclusiveResources = resourceList('resource', 128);

    const ticket = (sequence: number): CoordinationTicket => ({
      ...base.tickets[0]!,
      ticket_id: 'ticket-duplicate',
      sequence,
      status: 'queued',
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: [],
      contour_keys: contourKeys,
      exclusive_resources: exclusiveResources,
    });

    const tickets = Array.from({ length: 256 }, (_, index) => ticket(index + 1));

    const extra: CoordinationTicket = {
      ...tickets[0]!,
      sequence: 257,
      contour_keys: ['contour-3:0'],
      exclusive_resources: [],
    };

    for (const [selected, code, pointer, message] of [
      [tickets, 'TICKET_ID_DUPLICATE', '$.tickets', 'ticket identifiers contains aliases or duplicate identifiers'],
      [[...tickets, extra], 'AGGREGATE_RESOURCE_LIMIT', '$', 'coordination ledger aggregate resource limit exceeded'],
    ] as const) {
      const result = expectReturned(() =>
        validateCoordinationLedgerV1({ ...base, tickets: selected, claims: [], next_sequence: 258 }),
      );

      assertLedgerRejection(result, code, pointer);
      assert.equal(result.issues[0]!.message, message);
    }
  });

  test('counts every resource field in a mixed aggregate overflow before later semantic errors', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const base = coordinationLedgerFixture();

    const resources = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${prefix}:${index}`);

    const ticket: CoordinationTicket = {
      ...base.tickets[0]!,
      contour_keys: resources('contour', 64),
      exclusive_resources: resources('exclusive', 64),
      active_resources: resources('active', 64),
      blocked_resources: resources('blocked', 63),
      claim_ids: ['claim-owner'],
    };

    assert.deepEqual(
      [
        ticket.contour_keys.length,
        ticket.exclusive_resources.length,
        ticket.active_resources.length,
        ticket.blocked_resources.length,
        ticket.claim_ids.length,
        base.claims[0]!.resources.length,
      ],
      [64, 64, 64, 63, 1, 1],
    );
    const mixed = { ...base, tickets: Array.from({ length: 256 }, () => ticket) };
    assert.equal(mixed.tickets.length, 256);
    assert.equal(256 * (64 + 64 + 64 + 63 + 1) + 1, 65537);
    const result = expectReturned(() => validateCoordinationLedgerV1(mixed));
    assertLedgerRejection(result, 'AGGREGATE_RESOURCE_LIMIT', '$');
    assert.equal(result.issues[0]!.message, 'coordination ledger aggregate resource limit exceeded');
  });

  test('coordination release history binds contour assurance, batch state, rebind, and retirement', async () => {
    const { validateCoordinationLedgerV1 } = loadFreshEnvelopes();
    const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.js');
    const base = coordinationLedgerFixture();
    const owner = base.tickets[0]!;
    const ownerClaim = base.claims[0]!;
    const resource = owner.exclusive_resources[0]!;

    const oldTicket = {
      ...owner,
      ticket_id: 'ticket-old',
      work_id: 'work-old',
      thread_id: 'thread-old',
      sequence: 2,
      exclusive_resources: [],
      status: 'read_only' as const,
      claim_ids: ['claim-old'],
      expires_at: null,
      active_resources: [],
      blocked_resources: [],
    };

    const supersedingTicket = {
      ...owner,
      ticket_id: 'ticket-next',
      work_id: 'work-next',
      thread_id: 'thread-next',
      source_revision: 'source-2',
      sequence: 3,
      status: 'queued' as const,
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: [resource],
    };

    const oldClaim = {
      ...ownerClaim,
      claim_id: 'claim-old',
      ticket_id: oldTicket.ticket_id,
      work_id: oldTicket.work_id,
      thread_id: oldTicket.thread_id,
      status: 'released' as const,
      resources: [],
    };

    const contourIdentity = {
      schema: 'ReleaseContour/v1',
      contour_id: 'contour-1',
      generation: owner.generation,
      work_ids: [owner.work_id],
      ticket_ids: [owner.ticket_id],
      frozen: true,
      created_at: '2026-09-18T00:00:00.000Z',
    };

    const contourDigest = expectReturned(() => canonicalJsonDigest(contourIdentity));
    expect(contourDigest).toBeTypeOf('string');
    expect(contourDigest).toMatch(/^[a-f0-9]{64}$/);
    const contour = { ...contourIdentity, contour_digest: contourDigest };

    const assurance = {
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-assurance-1',
      kind: 'contour_assurance',
      contour_id: contour.contour_id,
      contour_digest: contour.contour_digest,
      integration_work_id: 'work-integration',
      test_receipts: ['test-receipt-1'],
      review_receipt_ids: ['review-1', 'review-2', 'review-3'],
      reverse_receipt_ids: ['reverse-1', 'reverse-2', 'reverse-3'],
      from_ledger_revision: 2,
      to_ledger_revision: 3,
      created_at: '2026-09-18T00:00:03.000Z',
    };

    const release = {
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-release-1',
      kind: 'release',
      ticket_id: owner.ticket_id,
      work_id: owner.work_id,
      thread_id: owner.thread_id,
      source_revision: owner.source_revision,
      resources: [resource],
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      decided_by: 'operator-1',
      decision_pointer: 'decision:release',
      created_at: '2026-09-18T00:00:02.000Z',
    };

    const rebind = {
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-1',
      work_id: supersedingTicket.work_id,
      previous_ticket_id: oldTicket.ticket_id,
      previous_source_revision: 'source-1',
      ticket_id: supersedingTicket.ticket_id,
      thread_id: supersedingTicket.thread_id,
      source_revision: supersedingTicket.source_revision,
      resources: [resource],
      claimed_resources: [resource],
      retired_claim_ids: [oldClaim.claim_id],
      reason: 'source changed',
      decided_by: 'operator-1',
      decision_pointer: 'decision:rebind',
      from_ledger_revision: 2,
      to_ledger_revision: 3,
      created_at: '2026-09-18T00:00:03.000Z',
    };

    const retirement = {
      schema: 'CoordinationTicketRetirement/v1',
      retirement_id: 'retirement-1',
      work_id: oldTicket.work_id,
      thread_id: oldTicket.thread_id,
      ticket_id: oldTicket.ticket_id,
      generation: oldTicket.generation,
      source_revision: 'source-2',
      ticket_source_revision: oldTicket.source_revision,
      superseding_ticket_id: supersedingTicket.ticket_id,
      superseding_source_revision: supersedingTicket.source_revision,
      from_status: 'queued',
      to_status: 'read_only',
      resources: [resource],
      reason: 'source changed',
      pointer: 'decision:retire',
      actor: 'operator-1',
      from_revision: 1,
      to_revision: 2,
      from_ledger_revision: 2,
      to_ledger_revision: 3,
      timestamp: '2026-09-18T00:00:03.000Z',
    };

    const makeLedger = (status: 'ready_for_user_testing' | 'accepted' | 'feedback' | 'rejected') => {
      const released = status === 'accepted';
      const returned = status === 'feedback' || status === 'rejected';

      const ticket = {
        ...owner,
        status: released ? ('released' as const) : returned ? ('queued' as const) : ('active' as const),
        expires_at: released || returned ? null : owner.expires_at,
        active_resources: released || returned ? [] : [...owner.active_resources],
        blocked_resources: returned ? [resource] : [],
      };

      const claim = released || returned ? { ...ownerClaim, status: 'released' as const } : ownerClaim;

      const batch = {
        schema: 'ReleaseBatch/v1',
        batch_id: 'batch-1',
        contour_id: contour.contour_id,
        generation: contour.generation,
        work_ids: [...contour.work_ids],
        operations: [
          { order: 1, source: 'packages/agent/src/index.ts', destination: 'release/agent', operation: 'copy' },
        ],
        do_not_deploy: ['private/credentials.json'],
        post_deployment_checks: [
          {
            id: 'check-1',
            step: 'Inspect the delivered agent version',
            expected: 'selected version',
            ac_refs: ['AC-1'],
          },
        ],
        status,
      };

      if (status !== 'ready_for_user_testing') Object.assign(batch, { decision_pointer: `decision:${status}` });

      Object.assign(batch, { created_at: '2026-09-18T00:00:04.000Z' });

      return {
        ...base,
        revision: 3,
        next_sequence: 4,
        tickets: [ticket, oldTicket, supersedingTicket],
        claims: [claim, oldClaim],
        contours: [contour],
        batches: [batch],
        rebinds: [rebind],
        operations: [release, assurance],
        retirements: [retirement],
      };
    };

    const ready = makeLedger('ready_for_user_testing');
    const otherContourIdentity = { ...contourIdentity, contour_id: 'contour-other' };

    const otherContour = {
      ...otherContourIdentity,
      contour_digest: expectReturned(() => canonicalJsonDigest(otherContourIdentity)),
    };

    const accepted = makeLedger('accepted');
    const feedback = makeLedger('feedback');
    const rejected = makeLedger('rejected');
    const releaseHistoryBefore = [ready, accepted, feedback, rejected].map((ledger) => structuredClone(ledger));
    const readyBatch = ready.batches[0]!;
    const acceptedBatch = accepted.batches[0]!;

    const withContourMembers = (input: typeof ready, members: readonly { ticket_id: string; work_id: string }[]) => {
      const identity = {
        ...contourIdentity,
        ticket_ids: members.map((ticket) => ticket.ticket_id),
        work_ids: members.map((ticket) => ticket.work_id),
      };

      const digest = expectReturned(() => canonicalJsonDigest(identity));

      return {
        ...input,
        contours: [{ ...identity, contour_digest: digest }],
        batches: [{ ...input.batches[0]!, work_ids: identity.work_ids }],
        operations: input.operations.map((operation) =>
          operation.kind === 'contour_assurance' ? { ...operation, contour_digest: digest } : operation,
        ),
      };
    };

    const multiEntry = {
      ...ready,
      batches: [
        {
          ...readyBatch,
          operations: [
            ...readyBatch.operations,
            { ...readyBatch.operations[0]!, order: 2, source: 'packages/agent/src/runtime-kernel.ts' },
          ],
          post_deployment_checks: [
            ...readyBatch.post_deployment_checks,
            { ...readyBatch.post_deployment_checks[0]!, id: 'check-2' },
          ],
        },
      ],
    };

    assertLedgerAccepted(
      expectReturned(() => validateCoordinationLedgerV1(multiEntry)),
      multiEntry,
    );

    const laterGenerationTicket = {
      ...supersedingTicket,
      ticket_id: 'ticket-generation-2',
      work_id: 'work-generation-2',
      generation: 2,
      sequence: 4,
      blocked_resources: [],
    };

    const mixedGeneration = withContourMembers(
      { ...ready, open_generation: 2, next_sequence: 5, tickets: [...ready.tickets, laterGenerationTicket] },
      [owner, laterGenerationTicket],
    );

    for (const ledger of [ready, accepted, feedback, rejected]) {
      const result = expectReturned(() => validateCoordinationLedgerV1(ledger));
      expect(result).not.toBeNull();
      expect(result).toBeTypeOf('object');
      expect(Array.isArray(result.issues)).toBe(true);
      expect(result.ok).toBe(true);
    }

    assert.deepEqual([ready, accepted, feedback, rejected], releaseHistoryBefore);
    const { claimed_resources: _claimedResources, ...historicalRebind } = rebind;

    const historicalRebindResult = expectReturned(() =>
      validateCoordinationLedgerV1({ ...ready, rebinds: [historicalRebind] }),
    );

    expect(historicalRebindResult).not.toBeNull();
    expect(historicalRebindResult).toBeTypeOf('object');
    expect(Array.isArray(historicalRebindResult.issues)).toBe(true);
    expect(historicalRebindResult.ok).toBe(true);

    const releasedResult = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...accepted,
        tickets: accepted.tickets.map((ticket) =>
          ticket.ticket_id === owner.ticket_id ? { ...ticket, claim_ids: [] } : ticket,
        ),
        claims: [oldClaim],
      }),
    );

    expect(releasedResult).not.toBeNull();
    expect(releasedResult).toBeTypeOf('object');
    expect(Array.isArray(releasedResult.issues)).toBe(true);
    expect(releasedResult.ok).toBe(true);
    const recoveredClaim = { ...oldClaim, status: 'recovered' };

    const recoveryDisposition = {
      schema: 'ConflictDisposition/v1',
      disposition_id: 'recovery-1',
      subject_kind: 'claim',
      subject_id: oldClaim.claim_id,
      kind: 'recover_expired',
      decided_by: 'operator-1',
      decision_pointer: 'decision:recovery',
      created_at: '2026-09-18T00:00:03.000Z',
    };

    const recoveredResult = expectReturned(() =>
      validateCoordinationLedgerV1({
        ...ready,
        claims: [ownerClaim, recoveredClaim],
        dispositions: [recoveryDisposition],
      }),
    );

    expect(recoveredResult).not.toBeNull();
    expect(recoveredResult).toBeTypeOf('object');
    expect(Array.isArray(recoveredResult.issues)).toBe(true);
    expect(recoveredResult.ok).toBe(true);

    const repeatedNotice = {
      schema: 'ConflictNotice/v1',
      notice_id: 'notice-budget',
      generation: 1,
      contender_ticket_id: owner.ticket_id,
      contender_work_id: owner.work_id,
      owner_ticket_id: owner.ticket_id,
      owner_work_id: owner.work_id,
      owner_thread_id: owner.thread_id,
      resources: [resource],
      status: 'open',
      acknowledgements: [],
      created_at: '2026-09-18T00:00:00.000Z',
    };

    const allRecordFields = {
      ...ready,
      dispositions: [recoveryDisposition],
      notices: Array.from({ length: 4085 }, () => repeatedNotice),
    };

    assert.deepEqual(
      [
        allRecordFields.tickets.length,
        allRecordFields.claims.length,
        allRecordFields.notices.length,
        allRecordFields.dispositions.length,
        allRecordFields.contours.length,
        allRecordFields.batches.length,
        allRecordFields.rebinds.length,
        allRecordFields.operations.length,
        allRecordFields.retirements.length,
      ],
      [3, 2, 4085, 1, 1, 1, 1, 2, 1],
    );
    assert.equal(3 + 2 + 4085 + 1 + 1 + 1 + 1 + 2 + 1, 4097);
    const recordOverflow = expectReturned(() => validateCoordinationLedgerV1(allRecordFields));
    assertLedgerRejection(recordOverflow, 'AGGREGATE_RECORD_LIMIT', '$');
    assert.equal(recordOverflow.issues[0]!.message, 'coordination ledger aggregate record limit exceeded');

    const clockFailure = new Error('injected current-time observation failure');
    let observedFailure: unknown;

    try {
      validateCoordinationLedgerV1(ready, {
        get currentTimeMs(): number {
          throw clockFailure;
        },
      });
    } catch (error) {
      observedFailure = error;
    }

    expect(observedFailure).toBe(clockFailure);

    const cases: ReadonlyArray<{ readonly value: unknown; readonly code: string; readonly path: string }> = [
      { value: mixedGeneration, code: 'CONTOUR_TICKET_BINDING_INVALID', path: '$.contours.0' },
      {
        value: withContourMembers(accepted, [accepted.tickets[0]!, oldTicket]),
        code: 'ACCEPTED_BATCH_NOT_RELEASED',
        path: '$.batches.0',
      },
      {
        value: withContourMembers(feedback, [feedback.tickets[0]!, oldTicket]),
        code: 'RETURNED_BATCH_NOT_QUEUED',
        path: '$.batches.0',
      },
      {
        value: {
          ...accepted,
          tickets: accepted.tickets.map((ticket) =>
            ticket.ticket_id === owner.ticket_id ? { ...ticket, status: 'queued' } : ticket,
          ),
        },
        code: 'ACCEPTED_BATCH_NOT_RELEASED',
        path: '$.batches.0',
      },
      {
        value: {
          ...ready,
          contours: [
            {
              ...contourIdentity,
              ticket_ids: [owner.ticket_id, 'ticket-missing'],
              contour_digest: expectReturned(() =>
                canonicalJsonDigest({ ...contourIdentity, ticket_ids: [owner.ticket_id, 'ticket-missing'] }),
              ),
            },
          ],
        },
        code: 'CONTOUR_TICKET_MISSING',
        path: '$.contours.0',
      },
      {
        value: { ...ready, operations: [{ ...release, resources: ['file:../private.json'] }, assurance] },
        code: 'RESOURCE_PATH_UNSAFE',
        path: '$.operations.0.resources.0',
      },
      {
        value: { ...ready, rebinds: [{ ...rebind, retired_claim_ids: [oldClaim.claim_id, ownerClaim.claim_id] }] },
        code: 'REBIND_REFERENCE_INVALID',
        path: '$.rebinds.0',
      },
      {
        value: { ...ready, rebinds: [{ ...rebind, from_ledger_revision: 3, to_ledger_revision: 4 }] },
        code: 'REBIND_REFERENCE_INVALID',
        path: '$.rebinds.0',
      },
      {
        value: { ...ready, dispositions: [{ ...recoveryDisposition, subject_id: 'missing-claim' }] },
        code: 'DISPOSITION_SUBJECT_MISSING',
        path: '$.dispositions.0',
      },
      {
        value: {
          ...ready,
          batches: [
            {
              ...readyBatch,
              operations: [...readyBatch.operations, { ...readyBatch.operations[0]!, destination: 'release/other' }],
            },
          ],
        },
        code: 'BATCH_OPERATION_ORDER_DUPLICATE',
        path: '$.batches.0.operations',
      },
      {
        value: {
          ...ready,
          batches: [{ ...readyBatch, operations: [{ ...readyBatch.operations[0]!, source: '../private.ts' }] }],
        },
        code: 'BATCH_SOURCE_PATH_UNSAFE',
        path: '$.batches.0.operations.0.source',
      },
      {
        value: { ...ready, batches: [{ ...readyBatch, do_not_deploy: ['../private.json'] }] },
        code: 'BATCH_EXCLUDED_PATH_UNSAFE',
        path: '$.batches.0.do_not_deploy.0',
      },
      {
        value: {
          ...ready,
          batches: [
            {
              ...readyBatch,
              post_deployment_checks: [...readyBatch.post_deployment_checks, readyBatch.post_deployment_checks[0]!],
            },
          ],
        },
        code: 'POST_DEPLOYMENT_CHECK_DUPLICATE',
        path: '$.batches.0.post_deployment_checks',
      },
      {
        value: { ...ready, contours: [{ ...contour, contour_digest: 'c'.repeat(64) }] },
        code: 'CONTOUR_DIGEST_INVALID',
        path: '$.contours.0.contour_digest',
      },
      {
        value: {
          ...ready,
          contours: [
            {
              ...contourIdentity,
              work_ids: ['work-other'],
              contour_digest: expectReturned(() =>
                canonicalJsonDigest({ ...contourIdentity, work_ids: ['work-other'] }),
              ),
            },
          ],
        },
        code: 'CONTOUR_TICKET_BINDING_INVALID',
        path: '$.contours.0',
      },
      {
        value: {
          ...ready,
          contours: [
            {
              ...contourIdentity,
              ticket_ids: ['ticket-missing'],
              contour_digest: expectReturned(() =>
                canonicalJsonDigest({ ...contourIdentity, ticket_ids: ['ticket-missing'] }),
              ),
            },
          ],
        },
        code: 'CONTOUR_TICKET_MISSING',
        path: '$.contours.0',
      },
      {
        value: { ...ready, operations: [release, { ...assurance, contour_digest: 'c'.repeat(64) }] },
        code: 'ASSURANCE_CONTOUR_BINDING_INVALID',
        path: '$.operations.1',
      },
      {
        value: { ...ready, operations: [release, { ...assurance, contour_id: 'contour-missing' }] },
        code: 'ASSURANCE_CONTOUR_BINDING_INVALID',
        path: '$.operations.1',
      },
      {
        value: { ...ready, operations: [{ ...release, to_ledger_revision: 3 }, assurance] },
        code: 'OPERATION_REVISION_INVALID',
        path: '$.operations.0',
      },
      {
        value: { ...ready, operations: [{ ...release, from_ledger_revision: 3, to_ledger_revision: 4 }, assurance] },
        code: 'OPERATION_REVISION_INVALID',
        path: '$.operations.0',
      },
      {
        value: { ...ready, operations: [{ ...release, ticket_id: 'ticket-missing' }, assurance] },
        code: 'RELEASE_TICKET_MISSING',
        path: '$.operations.0.ticket_id',
      },
      {
        value: { ...ready, operations: [{ ...release, work_id: 'work-foreign' }, assurance] },
        code: 'RELEASE_TICKET_BINDING_INVALID',
        path: '$.operations.0',
      },
      {
        value: { ...ready, operations: [{ ...release, thread_id: 'thread-foreign' }, assurance] },
        code: 'RELEASE_TICKET_BINDING_INVALID',
        path: '$.operations.0',
      },
      {
        value: { ...ready, operations: [{ ...release, source_revision: 'source-foreign' }, assurance] },
        code: 'RELEASE_TICKET_BINDING_INVALID',
        path: '$.operations.0',
      },
      {
        value: { ...ready, operations: [{ ...release, resources: [] }, assurance] },
        code: 'RELEASE_RESOURCE_EMPTY',
        path: '$.operations.0.resources',
      },
      {
        value: { ...ready, batches: [{ ...readyBatch, generation: 2 }] },
        code: 'BATCH_CONTOUR_BINDING_INVALID',
        path: '$.batches.0',
      },
      {
        value: { ...ready, batches: [{ ...readyBatch, work_ids: ['work-other'] }] },
        code: 'BATCH_CONTOUR_BINDING_INVALID',
        path: '$.batches.0',
      },
      {
        value: { ...ready, batches: [{ ...readyBatch, contour_id: 'contour-missing' }] },
        code: 'BATCH_CONTOUR_BINDING_INVALID',
        path: '$.batches.0',
      },
      {
        value: { ...ready, operations: [release] },
        code: 'BATCH_ASSURANCE_MISSING',
        path: '$.batches.0',
      },
      {
        value: {
          ...ready,
          contours: [contour, otherContour],
          operations: [
            release,
            { ...assurance, contour_id: otherContour.contour_id, contour_digest: otherContour.contour_digest },
          ],
        },
        code: 'BATCH_ASSURANCE_MISSING',
        path: '$.batches.0',
      },
      {
        value: { ...ready, batches: [{ ...readyBatch, status: 'accepted', decision_pointer: 'decision:accepted' }] },
        code: 'ACCEPTED_BATCH_NOT_RELEASED',
        path: '$.batches.0',
      },
      {
        value: {
          ...accepted,
          batches: [{ ...acceptedBatch, status: 'feedback', decision_pointer: 'decision:feedback' }],
        },
        code: 'RETURNED_BATCH_NOT_QUEUED',
        path: '$.batches.0',
      },
      {
        value: { ...ready, rebinds: [{ ...rebind, claimed_resources: ['file:src/other.ts'] }] },
        code: 'REBIND_REFERENCE_INVALID',
        path: '$.rebinds.0',
      },
      {
        value: { ...ready, retirements: [{ ...retirement, to_revision: 3 }] },
        code: 'RETIREMENT_REVISION_INVALID',
        path: '$.retirements.0',
      },
      {
        value: { ...ready, retirements: [{ ...retirement, from_ledger_revision: 1, to_ledger_revision: 3 }] },
        code: 'RETIREMENT_REVISION_INVALID',
        path: '$.retirements.0',
      },
      {
        value: { ...ready, retirements: [{ ...retirement, from_ledger_revision: 2, to_ledger_revision: 4 }] },
        code: 'RETIREMENT_REVISION_INVALID',
        path: '$.retirements.0',
      },
      {
        value: { ...ready, rebinds: [{ ...rebind, retired_claim_ids: ['claim-missing'] }] },
        code: 'REBIND_REFERENCE_INVALID',
        path: '$.rebinds.0',
      },
      {
        value: { ...ready, rebinds: [{ ...rebind, retired_claim_ids: [ownerClaim.claim_id] }] },
        code: 'REBIND_REFERENCE_INVALID',
        path: '$.rebinds.0',
      },
      {
        value: { ...ready, rebinds: [{ ...rebind, ticket_id: 'ticket-missing' }] },
        code: 'REBIND_TICKET_MISSING',
        path: '$.rebinds.0',
      },
      {
        value: { ...ready, rebinds: [{ ...rebind, to_ledger_revision: 2 }] },
        code: 'REBIND_REFERENCE_INVALID',
        path: '$.rebinds.0',
      },
      {
        value: {
          ...ready,
          rebinds: [{ ...rebind, resources: ['file:../private.json'], claimed_resources: ['file:../private.json'] }],
        },
        code: 'RESOURCE_PATH_UNSAFE',
        path: '$.rebinds.0.resources.0',
      },
      {
        value: { ...ready, retirements: [{ ...retirement, ticket_id: 'ticket-missing' }] },
        code: 'RETIREMENT_TICKET_MISSING',
        path: '$.retirements.0',
      },
      {
        value: { ...ready, retirements: [{ ...retirement, superseding_ticket_id: 'ticket-missing' }] },
        code: 'RETIREMENT_TICKET_MISSING',
        path: '$.retirements.0',
      },
      {
        value: { ...ready, retirements: [{ ...retirement, from_ledger_revision: 3, to_ledger_revision: 4 }] },
        code: 'RETIREMENT_REVISION_INVALID',
        path: '$.retirements.0',
      },
      {
        value: { ...ready, retirements: [{ ...retirement, resources: ['file:../private.json'] }] },
        code: 'RESOURCE_PATH_UNSAFE',
        path: '$.retirements.0.resources.0',
      },
    ];

    for (const row of cases) {
      const before = structuredClone(row.value);
      const result = expectReturned(() => validateCoordinationLedgerV1(row.value));
      assertLedgerRejection(result, row.code, row.path);
      expect(row.value).toEqual(before);
    }
  });

  test('normalizes a non-Error canonicalizer failure before rejecting', async () => {
    const envelopes = loadFreshEnvelopes();

    const envelope: RuntimeEnvelope = {
      schema: 'RuntimeEnvelope/v1',
      kind: 'quality-check',
      operation: 'runtime.read',
      sourceRevision: 'source-1',
      expectedRevision: 1,
      payload: {},
    };

    let descriptorReads = 0;

    const rejected = new Proxy(envelope, {
      ownKeys() {
        descriptorReads++;
        throw 'string canonical failure';
      },
    });

    expect(() => envelopes.validateRuntimeEnvelope(rejected)).toThrow(
      'runtime envelope rejected: string canonical failure',
    );
    expect(descriptorReads).toBeGreaterThan(0);
    const restoredEnvelope = expectReturned(() => envelopes.validateRuntimeEnvelope(envelope));
    expect(restoredEnvelope).toEqual(envelope);
    expect(restoredEnvelope).not.toBe(envelope);
  });

  test('preserves canonicalizer failures without eager message reads or string conversion', async () => {
    const { validateRuntimeEnvelope } = loadFreshEnvelopes();
    let messageReads = 0;
    let errorStringConversions = 0;

    const nonError = {
      get message() {
        messageReads++;
        throw new Error('non-Error message must not be read');
      },
      toString() {
        return 'non-Error canonical failure';
      },
    };

    const nativeError = Object.assign(new Error('native canonical failure'), {
      toString() {
        errorStringConversions++;
        throw new Error('Error must not be stringified');
      },
    });

    for (const [failure, message] of [
      [null, 'null'],
      [undefined, 'undefined'],
      [nonError, 'non-Error canonical failure'],
      [nativeError, 'native canonical failure'],
    ] as const) {
      let ownKeyReads = 0;

      const input = new Proxy(
        {},
        {
          ownKeys() {
            ownKeyReads++;
            throw failure;
          },
        },
      );

      assert.throws(() => validateRuntimeEnvelope(input), { message: `runtime envelope rejected: ${message}` });
      assert.equal(ownKeyReads, 1);
    }

    assert.equal(messageReads, 0);
    assert.equal(errorStringConversions, 0);
  });

  test('normalizes a non-Error authorization failure before denying', async () => {
    let descriptorReads = 0;

    const input = new Proxy(
      {},
      {
        ownKeys() {
          descriptorReads++;
          throw 'string authorization failure';
        },
      },
    );

    const cedar = await import('../src/authorization/cedar-boundary.js');

    expect(cedar.authorizeProject(input, undefined, undefined, 'ignored-root', '', '')).toEqual({
      decision: 'deny',
      diagnostics: ['string authorization failure'],
    });
    expect(descriptorReads).toBeGreaterThan(0);
  });

  test('rejects unauthenticated configured Cedar runtime snapshots', async () => {
    const loadedCedar: unknown = await import(
      String('../src/authorization/cedar-boundary.js?config-authenticity-error')
    );

    if (!hasCreateConfiguredProjectAuthorizer(loadedCedar))
      throw new Error('isolated cedar-boundary module shape is invalid');
    const cedar = loadedCedar;

    const { config } = configuredTestContext();

    expect(() => cedar.createConfiguredProjectAuthorizer(process.cwd(), { ...config })).toThrow(
      'runtime config must come from loadRuntimeConfig',
    );
  });

  test('preserves Cedar execution failure diagnostics and request validation', async () => {
    const actualCedar = await import('@cedar-policy/cedar-wasm/nodejs');
    const cedar = await import('../src/authorization/cedar-boundary.js');
    const { repositoryRoot: root, config, context: project } = configuredTestContext();
    const projectId = project.project_ids[0];

    if (!projectId) throw new Error('Test configuration requires a project');

    const request: ProjectAuthorizationRequest = {
      principal: 'principal-1',
      role: 'developer-orchestrator',
      action: 'write',
      tenant: project.repository_id,
      project: projectId,
      resourceTenant: project.repository_id,
      resourceProject: projectId,
      registryHash: project.registry_hash,
      operationHash: 'a'.repeat(64),
    };

    const trustedIdentity: TrustedProjectIdentity = {
      schema: 'TrustedProjectIdentity/v1',
      source: 'authenticated-context',
      principal: request.principal,
      role: request.role,
      tenant: request.tenant,
      project: request.project,
      registry_hash: project.registry_hash,
    };

    // All awaits precede the spy; synchronous invocation and finally restoration cannot leak it to another body.
    const authorization = spyOn(actualCedar, 'isAuthorized').mockImplementation((value) => {
      if (!hasValidateRequest(value)) throw new Error('validateRequest flag missing');

      return {
        type: 'failure',
        errors: [{ message: 'cedar execution failure', help: null, code: null, url: null, severity: null }],
        warnings: [],
      };
    });

    try {
      expect(
        cedar.authorizeProject(
          request,
          trustedIdentity,
          project,
          root,
          config.authorization.cedar.policy,
          config.authorization.cedar.schema_text,
        ),
      ).toEqual({ decision: 'deny', diagnostics: ['cedar execution failure'] });
      expect(authorization).toHaveBeenCalledTimes(1);
    } finally {
      authorization.mockRestore();
    }

    expect(
      cedar.authorizeProject(
        request,
        trustedIdentity,
        project,
        root,
        config.authorization.cedar.policy,
        config.authorization.cedar.schema_text,
      ),
    ).toMatchObject({ decision: 'allow', diagnostics: ['policy1'] });
  });
});

test('envelopes validate JSON data, revision bindings, and local tool inputs', () => {
  const { consumeRuntimeEnvelope, localToolEnvelope, validateRuntimeEnvelope } = loadFreshEnvelopes();

  const envelope: RuntimeEnvelope = {
    schema: 'RuntimeEnvelope/v1',
    kind: 'quality-check',
    operation: 'runtime.read',
    sourceRevision: 'source-1',
    expectedRevision: 1,
    payload: { value: true },
  };

  const validated = expectReturned(() => validateRuntimeEnvelope(envelope));
  expect(validated).toEqual(envelope);
  expect(validated).not.toBe(envelope);

  const consumed = expectReturned(() =>
    consumeRuntimeEnvelope(envelope, { sourceRevision: 'source-1', currentRevision: 1 }),
  );

  expect(consumed).toEqual(envelope);
  expect(consumed).not.toBe(envelope);
  expect(() => validateRuntimeEnvelope({ ...envelope, payload: 1n })).toThrow(/non-canonical/);

  const schemaMessage =
    'runtime envelope rejected: must NOT have fewer than 1 characters; must match pattern "^[A-Za-z][A-Za-z0-9._/-]*$"; must NOT have fewer than 1 characters; must match pattern "^[A-Za-z][A-Za-z0-9._:/-]*$"';

  assert.throws(
    () => validateRuntimeEnvelope({ ...envelope, kind: '', operation: '' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, schemaMessage);
      assert.equal(error.cause, schemaMessage.slice('runtime envelope rejected: '.length));

      return true;
    },
  );
  expect(() => invokeUntrusted(consumeRuntimeEnvelope, [envelope, { sourceRevision: 1, currentRevision: 1 }])).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => invokeUntrusted(consumeRuntimeEnvelope, [envelope, undefined])).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => invokeUntrusted(consumeRuntimeEnvelope, [envelope, { currentRevision: 1 }])).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => consumeRuntimeEnvelope(envelope, { sourceRevision: '', currentRevision: 1 })).toThrow(
    'runtime envelope source revision binding is required',
  );
  expect(() => consumeRuntimeEnvelope(envelope, { sourceRevision: 'source-1', currentRevision: 0 })).toThrow(
    'runtime envelope current revision binding is invalid',
  );
  expect(() => consumeRuntimeEnvelope(envelope, { sourceRevision: 'source-1', currentRevision: 2 })).toThrow(
    'runtime envelope expected revision is stale',
  );
  expect(
    expectReturned(() =>
      localToolEnvelope.parse({ tool: 'source.read', tenant: 'tenant', project: 'project', input: {} }),
    ),
  ).toStrictEqual({
    tool: 'source.read',
    tenant: 'tenant',
    project: 'project',
    input: {},
  });

  const invalidTool = expectReturned(() =>
    localToolEnvelope.safeParse({ tool: '', tenant: 'tenant', project: 'project', input: {} }),
  );

  expect(invalidTool).toMatchObject({ success: false });

  for (const invalidInput of [
    { tool: 'source.read', tenant: '', project: 'project', input: {} },
    { tool: 'source.read', tenant: 'tenant', project: '', input: {} },
    { tool: 'source.read', tenant: 'tenant', project: 'project', input: null },
    { tool: 'source.read', tenant: 'tenant', project: 'project', input: [] },
  ]) {
    const result = expectReturned(() => localToolEnvelope.safeParse(invalidInput));
    assert.ok(result !== null && isObjectValue(result));
    assert.equal(result.success, false);
  }

  const extraToolField = expectReturned(() =>
    localToolEnvelope.safeParse({
      tool: 'source.read',
      tenant: 'tenant',
      project: 'project',
      input: {},
      extra: true,
    }),
  );

  expect(extraToolField).toMatchObject({ success: false });
});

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

test('runtime envelopes validate and consume one captured Proxy descriptor image', async () => {
  const { consumeRuntimeEnvelope, validateRuntimeEnvelope } = loadFreshEnvelopes();

  const originalPayload = { value: true };

  const descriptorImage: RuntimeEnvelope<typeof originalPayload> = {
    schema: 'RuntimeEnvelope/v1',
    kind: 'quality-check',
    operation: 'runtime.read',
    sourceRevision: 'source-1',
    expectedRevision: 1,
    payload: originalPayload,
  };

  const liveGets = new Map<PropertyKey, number>();

  type CapturedDescriptorImage = {
    readonly schema: string;
    readonly kind: string;
    readonly operation: string;
    readonly sourceRevision: string;
    readonly expectedRevision: number;
    readonly payload: typeof originalPayload;
  };

  const withLiveValues = (target: CapturedDescriptorImage, overrides: Partial<RuntimeEnvelope> = {}) =>
    new Proxy(target, {
      get(object, key, receiver) {
        liveGets.set(key, (liveGets.get(key) ?? 0) + 1);

        const override = Object.getOwnPropertyDescriptor(overrides, key);

        const result: unknown = override
          ? 'value' in override
            ? override.value
            : override.get?.call(overrides)
          : readProperty(object, key, receiver);

        return result;
      },
    });

  const getCount = () => [...liveGets.values()].reduce((sum, count) => sum + count, 0);

  const invalidCapturedSchema = withLiveValues(
    { ...descriptorImage, schema: 'NotRuntimeEnvelope/v1' },
    { schema: 'RuntimeEnvelope/v1' },
  );

  expect(() => validateRuntimeEnvelope(invalidCapturedSchema)).toThrow(/runtime envelope rejected/);
  expect(getCount()).toBe(0);

  liveGets.clear();
  const invalidCapturedKind = withLiveValues({ ...descriptorImage, kind: 'invalid kind' }, { kind: 'quality-check' });
  expect(() => validateRuntimeEnvelope(invalidCapturedKind)).toThrow(/runtime envelope rejected/);
  expect(getCount()).toBe(0);

  liveGets.clear();

  const staleCapturedRevision = withLiveValues(
    { ...descriptorImage, sourceRevision: 'source-2' },
    { sourceRevision: 'source-1' },
  );

  expect(() =>
    consumeRuntimeEnvelope(staleCapturedRevision, { sourceRevision: 'source-1', currentRevision: 1 }),
  ).toThrow('runtime envelope source revision is stale');
  expect(getCount()).toBe(0);

  liveGets.clear();
  const benign = withLiveValues({ ...descriptorImage });
  const benignResult = expectReturned(() => validateRuntimeEnvelope(benign));
  expect(benignResult).toEqual(descriptorImage);
  expect(benignResult).not.toBe(benign);
  expect(Object.getPrototypeOf(benignResult)).toBeNull();
  assert.ok(benignResult.payload);
  expect(Object.getPrototypeOf(benignResult.payload)).toBeNull();
  expect(getCount()).toBe(0);
  liveGets.clear();

  const benignConsumed = expectReturned(() =>
    consumeRuntimeEnvelope(benign, { sourceRevision: 'source-1', currentRevision: 1 }),
  );

  expect(benignConsumed).toEqual(descriptorImage);
  expect(benignConsumed).not.toBe(benign);
  expect(Object.getPrototypeOf(benignConsumed)).toBeNull();
  assert.ok(benignConsumed.payload);
  expect(Object.getPrototypeOf(benignConsumed.payload)).toBeNull();
  originalPayload.value = false;
  expect(benignResult.payload).toEqual({ value: true });
  expect(benignConsumed.payload).toEqual({ value: true });
  expect(getCount()).toBe(0);
});
