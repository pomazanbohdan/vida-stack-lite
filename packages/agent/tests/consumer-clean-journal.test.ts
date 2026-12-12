import { describe, expect, test } from 'bun:test';
import {
  decodeCleanInitializationOperation,
  sealCleanInitializationOperation,
  validateCleanInitializationOperation,
} from '../bin/consumer-clean-initialization.ts';

const digest = 'a'.repeat(64);
const root = 'C:\\repo';
const archive = '.agent/clean-initialization-history/op-1/payload';

const preparedFacts = {
  intent: 'opaque',
  rootIdentity: 'root-id',
  bundleIdentity: 'bundle-id',
  projectIdentities: ['project-id'],
  resourceDigest: digest,
};

function draft() {
  return {
    schema: 'ConsumerCleanInitializationOperation/v1',
    version: 1,
    operation_id: 'op-1',
    root,
    root_identity: 'root-id',
    workspace_id: digest,
    request: { projectRoot: root, repository: 'repo', projectMappings: ['agent=packages/agent'] },
    runtime: { version: '1.2.3', bundle_identity: 'bundle-id', resource_digest: digest },
    archive_root: archive,
    inventory: [{ type: 'file', path: 'AGENTS.md', identity: 'file-id', size: 7, sha256: digest }],
    moves: [
      {
        kind: 'archive',
        source: 'AGENTS.md',
        target: `${archive}/AGENTS.md`,
        source_identity: 'file-id',
        type: 'file',
        state: 'not-started',
      },
    ],
    containers: [{ path: archive, state: 'not-started', identity: null }],
    phase: 'intent',
    prepared: null,
    initialization: 'not-started',
  };
}

function afterArchive(phase: 'initializing' | 'complete') {
  const input = draft();

  return {
    ...input,
    phase,
    moves: input.moves.map((move) => ({ ...move, state: 'completed' })),
    containers: input.containers.map((container) => ({ ...container, state: 'completed', identity: 'container-id' })),
  };
}

function workDraft(count: number, size = 0) {
  const value = draft();
  const names = Array.from({ length: count - 1 }, (_, index) => `file-${String(index).padStart(5, '0')}`);

  const work = {
    ...value,
    inventory: [
      { type: 'directory', path: '.agent/work', identity: 'work-id', children: names },
      ...names.map((name) => ({
        type: 'file',
        path: `.agent/work/${name}`,
        identity: `id-${name}`,
        size,
        sha256: digest,
      })),
    ],
    moves: [
      {
        kind: 'archive',
        source: '.agent/work',
        target: `${archive}/.agent/work`,
        source_identity: 'work-id',
        type: 'directory',
        state: 'not-started',
      },
    ],
  };

  return work;
}

describe('clean initialization journal data', () => {
  test('seals a sparse intent and freezes an independent snapshot', () => {
    const input = draft();
    const record = sealCleanInitializationOperation(input);
    input.inventory[0]!.identity = 'changed';
    expect(record.inventory[0]!.identity).toBe('file-id');
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.inventory[0])).toBe(true);
    expect(validateCleanInitializationOperation(record)).toEqual(record);
    expect(decodeCleanInitializationOperation(Buffer.from(JSON.stringify(record)))).toEqual(record);
  });
  test('decodes a retained journal with a canonical POSIX root', () => {
    const input = draft();
    const posixRoot = '/repo';

    const record = sealCleanInitializationOperation({
      ...input,
      root: posixRoot,
      request: { ...input.request, projectRoot: posixRoot },
    });

    expect(decodeCleanInitializationOperation(Buffer.from(JSON.stringify(record)))).toEqual(record);
  });
  test('binding is independent of object key order and excludes progress', () => {
    const value = draft();
    const first = sealCleanInitializationOperation(value);
    const reordered = Object.fromEntries(Object.entries(value).reverse());
    expect(sealCleanInitializationOperation(reordered).binding).toBe(first.binding);
    const progressed = structuredClone(first);

    const mutable = progressed as unknown as {
      phase: string;
      moves: { state: string }[];
      containers: { state: string; identity: string | null }[];
    };

    mutable.phase = 'archiving';
    mutable.moves[0]!.state = 'issued';
    mutable.containers[0]!.state = 'completed';
    mutable.containers[0]!.identity = 'container-id';
    expect(validateCleanInitializationOperation(progressed).binding).toBe(first.binding);
  });
  test('rejects accessors without invoking them, unknown keys and binding tampering', () => {
    let invoked = false;
    const value = draft();
    Object.defineProperty(value, 'root', {
      enumerable: true,
      get() {
        invoked = true;

        return root;
      },
    });
    expect(() => sealCleanInitializationOperation(value)).toThrow();
    expect(invoked).toBe(false);
    expect(() => sealCleanInitializationOperation({ ...draft(), extra: true })).toThrow();
    const sealed = sealCleanInitializationOperation(draft());
    expect(() => sealCleanInitializationOperation(sealed)).toThrow('draft shape');
    expect(() => validateCleanInitializationOperation({ ...sealed, extra: true })).toThrow('shape or serialized size');
    expect(() => validateCleanInitializationOperation({ ...sealed, binding: 'b'.repeat(64) })).toThrow('binding');
  });
  test('rejects malformed UTF-8 and oversized pending bytes', () => {
    expect(() => decodeCleanInitializationOperation(Uint8Array.of(0xc3, 0x28))).toThrow();
    expect(() => decodeCleanInitializationOperation(new Uint8Array(8 * 1024 * 1024 + 1))).toThrow();
  });
  test('rejects duplicate, case-colliding, escaping and disconnected paths', () => {
    const duplicate = workDraft(2);
    duplicate.inventory.push({ ...duplicate.inventory[1]! });
    expect(() => sealCleanInitializationOperation(duplicate)).toThrow();
    const duplicateChild = workDraft(2);
    (duplicateChild.inventory[0] as { children: string[] }).children = ['file-00000', 'FILE-00000'];
    expect(() => sealCleanInitializationOperation(duplicateChild)).toThrow('duplicate paths');
    const collision = workDraft(3);
    collision.inventory[2]!.path = '.agent/work/FILE-00000';
    expect(() => sealCleanInitializationOperation(collision)).toThrow('duplicate paths');
    const escape = draft();
    escape.inventory[0]!.path = '../AGENTS.md';
    expect(() => sealCleanInitializationOperation(escape)).toThrow();
    const missing = workDraft(2);
    (missing.inventory[0] as { children: string[] }).children = [];
    expect(() => sealCleanInitializationOperation(missing)).toThrow();
    const wrongRoot = draft();
    wrongRoot.moves[0]!.source_identity = 'other';
    expect(() => sealCleanInitializationOperation(wrongRoot)).toThrow();
  });
  test('enforces archive and phase/prepared consistency', () => {
    const value = draft();
    value.moves[0]!.target = 'elsewhere';
    expect(() => sealCleanInitializationOperation(value)).toThrow();
    expect(() => sealCleanInitializationOperation({ ...draft(), phase: 'archive_complete' })).toThrow();
    expect(() =>
      sealCleanInitializationOperation({ ...draft(), phase: 'initializing', initialization: 'issued' }),
    ).toThrow();
    expect(() => sealCleanInitializationOperation({ ...draft(), phase: 'complete' })).toThrow();
    const complete = { ...afterArchive('complete'), prepared: preparedFacts, initialization: 'completed' };
    expect(sealCleanInitializationOperation(complete).prepared?.intent).toBe('opaque');
    expect(() =>
      sealCleanInitializationOperation({ ...complete, prepared: { ...preparedFacts, rootIdentity: 'other' } }),
    ).toThrow();
  });
  test('permits 10000 inventory entries and rejects 10001', () => {
    expect(sealCleanInitializationOperation(workDraft(10000)).inventory).toHaveLength(10000);
    expect(() => sealCleanInitializationOperation(workDraft(10001))).toThrow();
  });
  test('allows read-only preparation before persisting the DTO and denies premature issuance', () => {
    const prefix = afterArchive('initializing');
    expect(sealCleanInitializationOperation(prefix).prepared).toBeNull();
    expect(() => sealCleanInitializationOperation({ ...prefix, initialization: 'issued' })).toThrow(
      'missing prepared initialization',
    );
    expect(() => sealCleanInitializationOperation({ ...prefix, initialization: 'completed' })).toThrow(
      'missing prepared initialization',
    );
  });

  test('binds mixed archive and project moves to exact inventory roots and strict target ancestors', () => {
    const input = draft();
    const source = 'legacy/agent';
    const target = 'packages/agent';

    const projectMove = {
      kind: 'project',
      source,
      target,
      source_identity: 'legacy-agent',
      type: 'directory',
      state: 'not-started',
    };

    const value = {
      ...input,
      inventory: [...input.inventory, { type: 'directory', path: source, identity: 'legacy-agent', children: [] }],
      moves: [...input.moves, projectMove],
      containers: [...input.containers, { path: 'packages', state: 'not-started', identity: null }],
    };

    const sealed = sealCleanInitializationOperation(value);
    expect(decodeCleanInitializationOperation(Buffer.from(JSON.stringify(sealed)))).toEqual(sealed);
    expect(() => sealCleanInitializationOperation({ ...value, inventory: input.inventory })).toThrow(
      'move inventory root',
    );
    expect(() =>
      sealCleanInitializationOperation({
        ...value,
        request: { ...value.request, projectMappings: ['agent=packages/agent', 'powers=packages/agent'] },
      }),
    ).toThrow('project move');
    expect(() =>
      sealCleanInitializationOperation({
        ...value,
        moves: [...input.moves, { ...projectMove, target: '.vida/agent' }],
      }),
    ).toThrow('project move');
    expect(() =>
      sealCleanInitializationOperation({
        ...value,
        moves: [
          { ...input.moves[0]!, source_identity: 'wrong-identity' },
          { ...projectMove, target: '.vida/agent' },
        ],
      }),
    ).toThrow('move inventory root');
    expect(() =>
      sealCleanInitializationOperation({
        ...value,
        containers: [...input.containers, { path: target, state: 'not-started', identity: null }],
      }),
    ).toThrow('container is not a target ancestor');
    expect(() =>
      sealCleanInitializationOperation({
        ...value,
        inventory: [...value.inventory, { ...input.inventory[0]! }],
        moves: [{ ...input.moves[0]!, target: 'unexpected' }, projectMove],
      }),
    ).toThrow('duplicate paths');
  });

  test('checks missing preparation before the completed phase requirement', () => {
    const complete = afterArchive('complete');
    expect(() => sealCleanInitializationOperation({ ...complete, initialization: 'completed' })).toThrow(
      'missing prepared initialization',
    );
    expect(() => sealCleanInitializationOperation(complete)).toThrow('incomplete initialization');
  });

  test('rejects unsafe names, noncanonical roots and unbound request or archive paths', () => {
    const value = draft();
    const move = value.moves[0]!;

    const cases = [
      { record: { ...value, root: 'relative' }, message: 'root is not absolute and normalized' },
      { record: { ...value, request: { ...value.request, projectRoot: 'C:\\other' } }, message: 'request identity' },
      {
        record: { ...value, archive_root: '.agent/clean-initialization-history/op-2/payload' },
        message: 'archive root',
      },
      {
        record: { ...value, inventory: [{ ...value.inventory[0]!, path: 'AGENTS\u007f.md' }] },
        message: 'unsafe relative path',
      },
      {
        record: {
          ...value,
          moves: [move, { ...move, source: 'AGENTS.md/child', target: archive + '/child' }],
        },
        message: 'overlapping paths',
      },
    ];

    for (const { record, message } of cases)
      expect(() => sealCleanInitializationOperation(record)).toThrow(
        new Error('Invalid clean initialization journal: ' + message),
      );
  });

  test('rejects inconsistent directory entries and inventory ordering', () => {
    const value = workDraft(2);
    const directory = value.inventory[0]!;
    const file = value.inventory[1]!;

    const cases = [
      {
        inventory: [directory, { ...file, path: '.agent/Work/file-00000' }],
        message: 'path case collision',
      },
      {
        inventory: [{ ...directory, children: ['nested/file'] }, file],
        message: 'child is not a direct name',
      },
      {
        inventory: [directory, file, { ...file, path: 'README.md' }],
        message: 'inventory ownership',
      },
      {
        inventory: [
          { ...directory, children: [] },
          { ...file, path: '.agent/work/missing/file' },
        ],
        message: 'missing inventory parent',
      },
      { inventory: [file, directory], message: 'path order' },
    ];

    for (const { inventory, message } of cases)
      expect(() => sealCleanInitializationOperation({ ...value, inventory })).toThrow(
        new Error('Invalid clean initialization journal: ' + message),
      );
  });

  test('rejects container identity drift and out-of-phase effects', () => {
    const value = draft();
    expect(() =>
      sealCleanInitializationOperation({
        ...value,
        containers: [{ ...value.containers[0]!, state: 'completed' }],
      }),
    ).toThrow('container identity');
    expect(() =>
      sealCleanInitializationOperation({ ...value, moves: [{ ...value.moves[0]!, state: 'issued' }] }),
    ).toThrow('intent effects');
    expect(() => sealCleanInitializationOperation({ ...value, initialization: 'issued' })).toThrow(
      'early initialization',
    );
  });

  test('validates a shape-valid journal at the serialized byte ceiling', () => {
    const sealed = sealCleanInitializationOperation(afterArchive('initializing'));
    const prepared = { ...preparedFacts, intent: 'x' };
    const record = { ...sealed, prepared };
    const remaining = 8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(record), 'utf8');
    const intent = prepared.intent + 'x'.repeat(remaining);
    const exact = { ...record, prepared: { ...prepared, intent } };

    const verified = validateCleanInitializationOperation(exact);
    expect(verified.binding).toBe(sealed.binding);
    expect(verified.prepared?.intent.length).toBe(intent.length);
    expect(() =>
      validateCleanInitializationOperation({ ...exact, prepared: { ...prepared, intent: intent + 'x' } }),
    ).toThrow('shape or serialized size');
  });

  test('enforces per-file and aggregate byte limits', () => {
    expect(() => sealCleanInitializationOperation(workDraft(2, 64 * 1024 * 1024 + 1))).toThrow();
    expect(() => sealCleanInitializationOperation(workDraft(2, 0.5))).toThrow('draft shape');
    expect(() => sealCleanInitializationOperation(workDraft(10, 64 * 1024 * 1024))).toThrow();
    expect(sealCleanInitializationOperation(workDraft(9, 64 * 1024 * 1024)).inventory).toHaveLength(9);
  });
});
