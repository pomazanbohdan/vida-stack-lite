import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { RuntimeAssuranceContextInput } from '../src/lifecycle/runtime-facade.ts';
import { expectReturned } from './helpers/expect-rejection.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isFunctionValue } from '../src/contracts/predicate-primitives.ts';

const requireFacade = createRequire(import.meta.url);

function isRuntimeFacade(value: unknown): value is typeof import('../src/lifecycle/runtime-facade.ts') {
  if (!isRecord(value)) return false;

  return [
    'stable',
    'buildRuntimeAssuranceContext',
    'validateRuntimeAssuranceContext',
    'compactRuntimeAssuranceContext',
    'statusDelta',
    'validateStatusDelta',
  ].every((key) => key in value && isFunctionValue(value[key]));
}

function loadFreshRuntimeFacade(): typeof import('../src/lifecycle/runtime-facade.ts') {
  const file = requireFacade.resolve('../src/lifecycle/runtime-facade.ts');
  delete requireFacade.cache[file];
  const loaded: unknown = requireFacade(file);

  if (!isRuntimeFacade(loaded)) throw new Error('Runtime facade module does not expose its public functions');

  return loaded;
}

function assuranceInput(overrides: RuntimeAssuranceContextInput = {}): RuntimeAssuranceContextInput {
  return {
    work_id: 'migration-work',
    revision: 1,
    source_revision: 'source-a',
    lifecycle_state: 'EXECUTE',
    next_action: 'Continue implementation.',
    ...overrides,
  };
}

function expectBlocked(operation: () => void, message?: string) {
  try {
    operation();
  } catch (error) {
    expect(error instanceof Error && 'code' in error ? error.code : undefined).toBe('GATE_BLOCKED');

    if (message) expect(error instanceof Error ? error.message : undefined).toBe(message);

    return error;
  }

  throw new Error('Expected a GATE_BLOCKED error');
}

function expectObjectReturned<T extends object>(operation: () => T): T {
  const result: T = expectReturned(operation);
  expect(result).not.toBeNull();
  expect(result).toBeTypeOf('object');

  return result;
}

type Runtime = ReturnType<typeof loadFreshRuntimeFacade>;

function build(runtime: Runtime, fields: RuntimeAssuranceContextInput) {
  return runtime.buildRuntimeAssuranceContext(assuranceInput(fields));
}

function buildContext(runtime: Runtime, fields: RuntimeAssuranceContextInput = {}) {
  return expectObjectReturned(() => build(runtime, fields));
}

function revisionDelta(runtime: Runtime) {
  const first = buildContext(runtime);
  const second = buildContext(runtime, { revision: 2 });
  const delta = expectObjectReturned(() => runtime.statusDelta(first, second));

  return { first, second, delta };
}

describe('runtime facade public boundary', () => {
  test('exposes derived assurance context and a validated same-work status delta', () => {
    const runtime = loadFreshRuntimeFacade();
    const first = buildContext(runtime);
    expect(first.schema).toBe('RuntimeAssuranceContext/v1');
    expect(Object.isFrozen(first)).toBe(true);
    expect(expectReturned(() => runtime.validateRuntimeAssuranceContext(first))).toBe(first);
    const compact = expectObjectReturned(() => runtime.compactRuntimeAssuranceContext(first));
    expect(compact.context_id).toBe(first.context_id);
    expect(compact).not.toHaveProperty('platform_knowledge_digest');
    const forged = { ...first, context_id: '0'.repeat(64) };
    expect(() => runtime.compactRuntimeAssuranceContext(forged)).toThrow(/digest invalid/);
    const unchanged = expectObjectReturned(() => runtime.statusDelta(first, first));
    expect(unchanged.status).toBe('unchanged');
    expect(expectReturned(() => runtime.validateStatusDelta(unchanged))).toBe(unchanged);

    const updated = { ...first, revision: 2, lifecycle_state: 'VERIFY', next_action: 'Verify result.' };
    const second = expectObjectReturned(() => runtime.buildRuntimeAssuranceContext(updated));
    const delta = expectObjectReturned(() => runtime.statusDelta(first, second));
    expect(delta.schema).toBe('RuntimeStatusDelta/v1');
    expect(expectReturned(() => runtime.validateStatusDelta(delta))).toBe(delta);
    expect(delta.status).toBe('changed');
    expect(delta.changed).toContainEqual({ field: 'revision', value: 2 });
    expect(delta.watermark).toEqual({ context_id: second.context_id, revision: 2 });
    const elevated = { ...first, authority: 'trusted' };
    expect(() => runtime.validateRuntimeAssuranceContext(elevated)).toThrow(/authority invalid/);
    expect(() => runtime.statusDelta(first, { ...second, work_id: 'other-work' })).toThrow();
    const otherWork = buildContext(runtime, { work_id: 'other-work' });
    expect(() => runtime.statusDelta(first, otherWork)).toThrow(/work id mismatch/);
  });

  test('projects missing legacy revisions as null in validated status deltas', () => {
    const runtime = loadFreshRuntimeFacade();
    const { revision, ...legacy } = build(runtime, { revision: null });

    expect(revision).toBeNull();
    expect(runtime.validateRuntimeAssuranceContext(legacy)).toBe(legacy);
    const current = runtime.buildRuntimeAssuranceContext(assuranceInput());
    const forward = runtime.statusDelta(legacy, current);
    const backward = runtime.statusDelta(current, legacy);

    expect(forward.from_revision).toBeNull();
    expect(forward.to_revision).toBe(1);
    expect(runtime.validateStatusDelta(forward)).toBe(forward);
    expect(backward.to_revision).toBeNull();
    expect(backward.watermark).toEqual({ context_id: legacy.context_id, revision: null });
    expect(runtime.validateStatusDelta(backward)).toBe(backward);
  });

  test('canonicalizes nested context values without changing array order', () => {
    const runtime = loadFreshRuntimeFacade();
    const nested = () => runtime.stable({ b: [2, { y: 2, x: 1 }], a: 1 });
    expect(expectReturned(nested)).toBe('{"a":1,"b":[2,{"x":1,"y":2}]}');
    expect(expectReturned(() => runtime.stable({ a: 1, b: [2, { x: 1, y: 2 }] }))).toBe(expectReturned(nested));
    expect(expectReturned(() => runtime.stable([1, 2]))).not.toBe(expectReturned(() => runtime.stable([2, 1])));
  });

  test('rejects malformed assurance identities before they become status evidence', () => {
    const runtime = loadFreshRuntimeFacade();
    expect(() => runtime.buildRuntimeAssuranceContext()).toThrow('assurance context work id missing');

    for (const input of [null, [], 'not an object'])
      expect(() => callWithUntrustedArguments(runtime.buildRuntimeAssuranceContext, [input])).toThrow();

    for (const input of [null, 'not an object'])
      expect(() => callWithUntrustedArguments(runtime.buildRuntimeAssuranceContext, [input])).toThrow(
        'assurance context input required',
      );

    const missingText = [undefined, '', '  '];
    const invalidCounts = [0, -1, 1.5, '1'];
    const digests = ['', 'A'.repeat(64), 'g'.repeat(64), `x${'a'.repeat(64)}`, `${'a'.repeat(64)}x`];

    for (const [fields, values] of [
      [['work_id', 'source_revision', 'lifecycle_state', 'next_action'], missingText],
      [['revision', 'sealed_revision', 'packet_version', 'wave', 'generation', 'requested_reviewers'], invalidCounts],
      [['implementation_fingerprint', 'platform_knowledge_digest', 'documentation_inventory_digest'], digests],
    ] as const)
      for (const field of fields)
        for (const value of values) expect(() => build(runtime, { [field]: value })).toThrow();
    expect(buildContext(runtime, { revision: null }).revision).toBeNull();
    expect(buildContext(runtime, { packet_version: null }).packet_version).toBeNull();
    expect(buildContext(runtime, { source_revision: ' source-a ' }).source_revision).toBe('source-a');

    for (const invalid of [{ work_id: 123 }, { implementation_fingerprint: { toString: () => 'a'.repeat(64) } }])
      expectBlocked(() => build(runtime, invalid));
  });

  test('binds packet fallback, explicit precedence, and documentation status into the context', () => {
    const runtime = loadFreshRuntimeFacade();

    const packet = {
      sealed_revision: 2,
      implementation_fingerprint: 'a'.repeat(64),
      packet_id: 'packet-a',
      packet_version: 3,
      wave: 4,
      generation: 5,
    };

    const inherited = buildContext(runtime, { packet });

    for (const [field, value] of Object.entries(packet)) expect(inherited[field]).toEqual(value);
    const explicit = buildContext(runtime, { packet, sealed_revision: 6, packet_id: 'packet-b' });
    expect(explicit.sealed_revision).toBe(6);
    expect(explicit.packet_id).toBe('packet-b');
    expect(explicit.context_id).not.toBe(inherited.context_id);
    expect(buildContext(runtime, { packet: null }).packet_id).toBeNull();
    const callablePacket = Object.assign(() => {}, { packet_id: 'not-an-object' });
    expect(buildContext(runtime, { packet: callablePacket }).packet_id).toBeNull();
    expect(inherited).not.toHaveProperty('documentation_clear_id');
    const omitted = buildContext(runtime);
    const explicitNull = buildContext(runtime, { documentation_clear_id: null });
    expect(explicitNull).toHaveProperty('documentation_clear_id', null);
    expect(explicitNull.context_id).not.toBe(omitted.context_id);
    const documented = buildContext(runtime, { documentation_clear_id: 'clear-a' });
    expect(documented.documentation_clear_id).toBe('clear-a');
    expect(documented.documentation_inventory_digest).toBeNull();
    expect(documented.current_documentation_artifact).toBeNull();
    const artifactOnly = buildContext(runtime, { current_documentation_artifact: 'doc-a' });
    expect(artifactOnly.current_documentation_artifact).toBe('doc-a');
    expect(artifactOnly.documentation_clear_id).toBeNull();
    expect(buildContext(runtime).documentation_skill_validation_status).toBeNull();

    for (const status of [undefined, null, 'pass', 'warning', 'changes_required'])
      expect(buildContext(runtime, { documentation_skill_validation_status: status })).toBeDefined();

    for (const status of ['unknown', 1, {}, []])
      expect(() => build(runtime, { documentation_skill_validation_status: status })).toThrow();
  });

  test('reports every bound assurance status change with the current watermark', () => {
    const runtime = loadFreshRuntimeFacade();

    const baseline = buildContext(runtime, {
      documentation_clear_id: null,
      documentation_inventory_digest: null,
      current_documentation_artifact: null,
    });

    const changes: readonly (readonly [string, unknown])[] = [
      ['revision', 2],
      ['source_revision', 'source-b'],
      ['lifecycle_state', 'VERIFY'],
      ['sealed_revision', 2],
      ['implementation_fingerprint', 'a'.repeat(64)],
      ['packet_id', 'packet-b'],
      ['packet_version', 2],
      ['wave', 2],
      ['generation', 2],
      ['review_mode', 'blind'],
      ['requested_reviewers', 3],
      ['capability_epoch', 'epoch-b'],
      ['lease_expires_at', '2026-09-21T00:00:00.000Z'],
      ['platform_knowledge_context_id', 'knowledge-b'],
      ['platform_knowledge_digest', 'b'.repeat(64)],
      ['documentation_skill_validation_status', 'pass'],
      ['documentation_clear_id', 'clear-b'],
      ['documentation_inventory_digest', 'c'.repeat(64)],
      ['current_documentation_artifact', 'doc-b'],
      ['next_action', 'Verify result.'],
    ];

    for (const [field, value] of changes) {
      const current = expectObjectReturned(() => runtime.buildRuntimeAssuranceContext({ ...baseline, [field]: value }));
      const delta = expectObjectReturned(() => runtime.statusDelta(baseline, current));
      expect(delta.status).toBe('changed');
      expect(delta.changed).toEqual([{ field, value }]);
      expect(delta.from_revision).toBe(baseline.revision);
      expect(delta.to_revision).toBe(current.revision);
      expect(delta.context_id).toBe(current.context_id);
      expect(delta.watermark).toEqual({ context_id: current.context_id, revision: current.revision });
      expect(expectReturned(() => runtime.validateStatusDelta(delta))).toBe(delta);
    }
  });

  test('compares nested artifact values while keeping next action outside identity', () => {
    const runtime = loadFreshRuntimeFacade();
    const artifactA = { path: 'docs/result.md', sha256: 'a'.repeat(64), metadata: { owner: 'agent' } };
    const artifactB = { metadata: { owner: 'agent' }, sha256: 'a'.repeat(64), path: 'docs/result.md' };
    const first = buildContext(runtime, { current_documentation_artifact: artifactA });
    const sameArtifact = buildContext(runtime, { current_documentation_artifact: artifactB });

    expect(first.context_id).toBe('630464eb9c32be44b9e839cae1c005ae97ac68f8f24edef6f2290792731d0255');
    expect(first.context_id).toBe(sameArtifact.context_id);
    expect(expectObjectReturned(() => runtime.statusDelta(first, sameArtifact))).toMatchObject({
      status: 'unchanged',
      changed: [],
    });

    const updated = { ...sameArtifact, next_action: 'Review the result.' };
    const nextActionChanged = expectObjectReturned(() => runtime.buildRuntimeAssuranceContext(updated));

    expect(nextActionChanged.context_id).toBe(sameArtifact.context_id);
    expect(expectObjectReturned(() => runtime.statusDelta(sameArtifact, nextActionChanged))).toMatchObject({
      status: 'changed',
      changed: [{ field: 'next_action', value: 'Review the result.' }],
    });
    const withoutArtifact = buildContext(runtime);
    const removed = expectObjectReturned(() => runtime.statusDelta(first, withoutArtifact));
    expect(removed.changed).toContainEqual({ field: 'current_documentation_artifact', value: null });
    expect(expectReturned(() => runtime.validateStatusDelta(removed))).toBe(removed);
  });

  test('owns a nested artifact snapshot without freezing caller input', () => {
    const runtime = loadFreshRuntimeFacade();
    const artifact = { path: 'docs/result.md', metadata: { owner: 'agent' } };
    const context = buildContext(runtime, { current_documentation_artifact: artifact });
    const originalId = context.context_id;
    artifact.metadata.owner = 'caller';
    artifact.path = 'docs/changed.md';
    expect(artifact.path).toBe('docs/changed.md');
    expect(context.current_documentation_artifact).toEqual({ path: 'docs/result.md', metadata: { owner: 'agent' } });
    expect(context.context_id).toBe(originalId);
    expect(expectReturned(() => runtime.validateRuntimeAssuranceContext(context))).toBe(context);
  });

  test('rejects values outside canonical JSON while preserving the open artifact JSON domain', () => {
    const runtime = loadFreshRuntimeFacade();
    const document = { path: 'docs/result.md', labels: ['current'] };
    const valid = buildContext(runtime, { current_documentation_artifact: document });
    expect(valid.current_documentation_artifact).toEqual({ path: 'docs/result.md', labels: ['current'] });

    for (const artifact of [{ value: Number.NaN }, { value: 9007199254740992 }])
      expect(() => build(runtime, { current_documentation_artifact: artifact })).toThrow();
    expect(() => build(runtime, { revision: 9007199254740992 })).toThrow();
  });

  test('keeps the historical context digest bytes for a valid scalar context', () => {
    const runtime = loadFreshRuntimeFacade();
    const context = buildContext(runtime);

    const historicalIdentity =
      '{"capability_epoch":null,"documentation_skill_validation_status":null,"generation":null,"implementation_fingerprint":null,"lease_expires_at":null,"lifecycle_state":"EXECUTE","packet_id":null,"packet_version":null,"platform_knowledge_context_id":null,"platform_knowledge_digest":null,"requested_reviewers":null,"review_mode":null,"revision":1,"sealed_revision":null,"source_revision":"source-a","wave":null,"work_id":"migration-work"}';

    expect(expectReturned(() => runtime.stable(JSON.parse(historicalIdentity)))).toBe(historicalIdentity);
    expect(context.context_id).toBe(createHash('sha256').update(historicalIdentity).digest('hex'));
  });

  test('rejects deltas that the closed builder contract cannot produce', () => {
    const runtime = loadFreshRuntimeFacade();
    const { delta } = revisionDelta(runtime);

    for (const changed of [
      [],
      [
        { field: 'revision', value: 2 },
        { field: 'revision', value: 3 },
      ],
      [{ field: 'not_a_delta_field', value: 2 }],
    ])
      expect(() => runtime.validateStatusDelta({ ...delta, changed })).toThrow();
  });

  test('rejects malformed status deltas and tampered contexts', () => {
    const runtime = loadFreshRuntimeFacade();
    const { first, second, delta } = revisionDelta(runtime);

    for (const changed of [
      { schema: 'Wrong/v1' },
      { status: 'approved' },
      { work_id: '' },
      { from_revision: 0 },
      { to_revision: 0 },
      { context_id: 'not-a-digest' },
      { context_id: `x${'a'.repeat(64)}` },
      { context_id: `${'a'.repeat(64)}x` },
      { changed: {} },
      { status: 'unchanged' },
      { next_action: ' ' },
    ])
      expect(() => runtime.validateStatusDelta({ ...delta, ...changed })).toThrow();

    for (const changed of [
      { schema: 'Wrong/v1' },
      { context_id: '0'.repeat(64) },
      { next_action: '' },
      { authority: 'trusted' },
      { revision: 0 },
      { implementation_fingerprint: 'bad' },
      { documentation_skill_validation_status: 'unknown' },
    ])
      expect(() => runtime.validateRuntimeAssuranceContext({ ...first, ...changed })).toThrow();
    expect(() => runtime.statusDelta({ ...first, next_action: '' }, second)).toThrow(/next action/);
    expect(() => {
      callWithUntrustedArguments(runtime.statusDelta, [first, { ...second, authority: 'trusted' }]);
    }).toThrow(/authority invalid/);

    for (const value of [null, [], { ...first, schema: 'Wrong/v1' }])
      expect(() => runtime.validateRuntimeAssuranceContext(value)).toThrow(/schema invalid/);
    expect(() => runtime.validateRuntimeAssuranceContext(Object.assign(() => {}, first))).toThrow(/schema invalid/);

    for (const value of [null, [], { ...delta, schema: 'Wrong/v1' }, { ...delta, status: 'approved' }])
      expect(() => runtime.validateStatusDelta(value)).toThrow(/delta invalid/);
    expect(() => runtime.validateStatusDelta(Object.assign(() => {}, delta))).toThrow(/delta invalid/);

    expectBlocked(() => runtime.validateStatusDelta(null));

    for (const value of [null, 'not an object']) expectBlocked(() => runtime.validateRuntimeAssuranceContext(value));

    const identityValues = Object.fromEntries(
      Object.entries(first).filter(([key]) => !['schema', 'context_id', 'next_action', 'authority'].includes(key)),
    );

    const invalid = { documentation_skill_validation_status: 'invalid' };
    const serialized = expectReturned(() => runtime.stable({ ...identityValues, ...invalid }));
    expect(serialized).toBeTypeOf('string');
    const context_id = createHash('sha256').update(serialized).digest('hex');
    expect(() => runtime.validateRuntimeAssuranceContext({ ...first, ...invalid, context_id })).toThrow(
      /documentation validation status invalid/,
    );
  });

  test('requires complete v1 delta shape and a matching watermark', () => {
    const runtime = loadFreshRuntimeFacade();
    const { first, second, delta } = revisionDelta(runtime);

    for (const field of Object.keys(delta)) {
      const incomplete = { ...delta };
      delete incomplete[field];
      expect(() => runtime.validateStatusDelta(incomplete)).toThrow();
    }

    for (const invalid of [
      { ...delta, extra: true },
      { ...delta, context_id: null },
      { ...delta, from_revision: undefined },
      { ...delta, to_revision: undefined },
      { ...delta, watermark: null },
      { ...delta, watermark: { context_id: first.context_id, revision: second.revision } },
      { ...delta, watermark: { context_id: second.context_id, revision: first.revision } },
      { ...delta, watermark: { context_id: second.context_id } },
      { ...delta, watermark: { context_id: second.context_id, revision: second.revision, extra: true } },
      { ...delta, changed: [null] },
      { ...delta, changed: [{ field: 'revision', value: Number.NaN }] },
      { ...delta, changed: [{ field: 'revision' }] },
      { ...delta, changed: [{ field: '', value: 2 }] },
      { ...delta, changed: [{ field: ' revision ', value: 2 }] },
      { ...delta, changed: [{ field: 1, value: 2 }] },
      { ...delta, changed: [{ field: 'revision', value: 2, extra: true }] },
    ])
      expect(() => runtime.validateStatusDelta(invalid)).toThrow();
    expect(expectReturned(() => runtime.validateStatusDelta(delta))).toBe(delta);
  });

  test('blocks malformed v1 delta objects with governed diagnostics', () => {
    const runtime = loadFreshRuntimeFacade();
    const { first, delta } = revisionDelta(runtime);

    function blocked<K extends string, V>(change: Record<K, V>, suffix?: string) {
      const message = suffix && `assurance status delta ${suffix}`;
      const error = expectBlocked(() => runtime.validateStatusDelta({ ...delta, ...change }), message);
      expect(error).toBeInstanceOf(Error);
    }

    blocked({ extra: true }, 'fields invalid');
    blocked({ from_revision: undefined }, 'revisions invalid');
    blocked({ to_revision: undefined, watermark: { ...delta.watermark, revision: undefined } }, 'revisions invalid');
    blocked({ context_id: null }, 'context id invalid');
    blocked({ changed: [{}] }, 'change invalid');
    blocked({ changed: [{ field: '', value: 1 }] }, 'change field missing');
    blocked({ changed: [{ field: 'not_a_delta_field', value: 2 }] }, 'change field invalid');
    blocked({ watermark: null }, 'watermark invalid');
    blocked({ watermark: { context_id: first.context_id, revision: delta.to_revision } }, 'watermark mismatch');
    blocked({ changed: [null] });
    blocked({ changed: [{ field: 'revision', extra: true }] });
    blocked({ changed: [Object.assign([], { field: 'revision', value: 2 })] });
    blocked({ changed: [Object.assign(() => {}, { field: 'revision', value: 2 })] });
  });

  test('reports the invalid assurance field and status delta in blocked diagnostics', () => {
    const runtime = loadFreshRuntimeFacade();

    const fieldCases: readonly (readonly [string, unknown, string])[] = [
      ['work_id', undefined, 'work id missing'],
      ['revision', 0, 'revision invalid'],
      ['source_revision', undefined, 'source revision missing'],
      ['lifecycle_state', undefined, 'lifecycle state missing'],
      ['sealed_revision', 0, 'sealed revision invalid'],
      ['implementation_fingerprint', 'bad', 'fingerprint invalid'],
      ['packet_id', 123, 'packet id missing'],
      ['packet_version', 0, 'packet version invalid'],
      ['wave', 0, 'wave invalid'],
      ['generation', 0, 'generation invalid'],
      ['review_mode', 123, 'review mode missing'],
      ['requested_reviewers', 0, 'reviewer count invalid'],
      ['capability_epoch', 123, 'capability epoch missing'],
      ['lease_expires_at', 123, 'lease expiry missing'],
      ['platform_knowledge_context_id', 123, 'knowledge id missing'],
      ['platform_knowledge_digest', 'bad', 'knowledge digest invalid'],
      ['documentation_clear_id', 123, 'documentation CLEAR id missing'],
      ['documentation_inventory_digest', 'bad', 'documentation inventory digest invalid'],
      ['next_action', '', 'next action missing'],
      ['documentation_skill_validation_status', 'unknown', 'documentation validation status invalid'],
    ];

    for (const [field, value, suffix] of fieldCases)
      expectBlocked(() => build(runtime, { [field]: value }), `assurance context ${suffix}`);
    const { delta } = revisionDelta(runtime);

    const deltaCases = [
      { change: { work_id: '' }, suffix: 'delta work id missing' },
      { change: { from_revision: 0 }, suffix: 'delta from revision invalid' },
      { change: { to_revision: 0 }, suffix: 'delta to revision invalid' },
      { change: { context_id: 'bad' }, suffix: 'delta context id invalid' },
      { change: { changed: {} }, suffix: 'delta changes invalid' },
      { change: { changed: [] }, suffix: 'changed delta has no changes' },
      { change: { status: 'unchanged' }, suffix: 'unchanged delta has changes' },
      { change: { next_action: '' }, suffix: 'delta next action missing' },
    ];

    for (const { change, suffix } of deltaCases)
      expectBlocked(() => runtime.validateStatusDelta({ ...delta, ...change }), `assurance status ${suffix}`);
  });
});
