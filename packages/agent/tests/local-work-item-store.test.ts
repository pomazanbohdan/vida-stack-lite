import { expect, test } from 'bun:test';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { formatWorkItemKey, type WorkItemKeyParts } from '../src/work-items/key.js';
import {
  createLocalWorkItem as submit,
  inspectLocalWorkItemStore as inspect,
  reparentLocalWorkItem as reparent,
  reclassifyLocalWorkItem as reclassify,
  resolveLocalWorkItem as resolve,
  resumeLocalWorkItemOperation as resume,
  type LocalWorkItemOutcome,
} from '../src/work-items/store.js';
import { createLocalWorkItemFixture, localWorkItemTest } from './helpers/local-work-item-fixture.js';
import { rejectionReason } from './helpers/expect-rejection.js';
import {
  applied,
  markdownRecord,
  anyStore,
  configured,
  product,
  request,
  create,
  change,
  ready,
  text,
  counter,
  snapshot,
  alterRecord,
  overwriteCounter,
  rewind,
  conflictingNumber,
  ownerFile,
  counterFile,
} from './helpers/local-store-records.ts';

function requireRejected(outcome: LocalWorkItemOutcome, reason: string): void {
  if (outcome.status !== 'rejected') throw new Error(`expected rejected, received ${outcome.status}`);
  expect(outcome.reason).toContain(reason);
}

test('formats only canonical LocalWorkItem keys', () => {
  const parts: WorkItemKeyParts = { repository_prefix: 'REPO', project_prefix: 'DEMO', type_code: 'TASK', number: 12 };
  expect(formatWorkItemKey(parts)).toBe('REPO-DEMO-TASK-12');

  for (const invalid of [
    { repository_prefix: 'repo' },
    { type_code: 'task' },
    { number: 0 },
    { number: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    const input = Object.assign({ ...parts }, invalid);
    expect(() => formatWorkItemKey(input)).toThrow();
  }
});

localWorkItemTest(
  'native creates strict records with provider refs in independent products',
  async () => {
    const a = await createLocalWorkItemFixture();
    const b = await createLocalWorkItemFixture();
    expect(a.root).not.toBe(b.root);
    const ids = new Set<string>();
    const owners = new Set<string>();
    const created = [];

    for (const [binding, project_id, prefix, title, description, tracker] of [
      [a.binding, 'demo', 'DEMO', 'First product task', 'First **Markdown** body.\n', 'TASK-101'],
      [
        product(b.binding, 'secondary', 'ALT'),
        'secondary',
        'ALT',
        'Second product task',
        'Second _Markdown_ body.\n',
        'TASK-202',
      ],
    ] as const) {
      const provider_refs = { tracker };

      const item = applied(
        await submit(binding, { ...request('c1-' + project_id), title, description, provider_refs }),
      );

      created.push({ binding, project_id, prefix, title, description, tracker, item });
    }

    for (const { binding, project_id, prefix, title, description, tracker, item } of created) {
      const { internal_id } = item;
      expect(internal_id).toMatch(/^[0-9a-f-]{36}$/);
      ids.add(internal_id);

      const expected: Omit<typeof item, 'description'> = {
        type: 'Work Item',
        schema: 'LocalWorkItem/v1',
        version: 1,
        internal_id,
        repository_id: 'repo',
        project_id,
        number: 1,
        canonical_kind: 'task',
        type_code: 'TASK',
        key: 'REPO-' + prefix + '-TASK-1',
        aliases: [],
        parent_id: null,
        revision: 1,
        title,
        provider_refs: { tracker },
      };

      expect(item).toEqual({ ...expected, description });
      expect(await resolve(binding, { uuid: internal_id })).toEqual(item);
      expect(await resolve(binding, { key: item.key })).toEqual(item);
      expect(await ready(binding)).toEqual([item]);
      const record = markdownRecord(text(binding, 'items/' + internal_id + '.md'));
      expect(record.frontmatter).toStrictEqual(expected);
      expect(record.body).toBe(description);
      const index = text(binding, 'index.md');
      expect(index.startsWith('---\n')).toBe(false);
      expect(index).toContain('- [' + item.key + '](items/' + internal_id + '.md)');
      const sequence = counter(binding);
      expect(sequence.next_number).toBe(2);
      owners.add(sequence.owner_digest);
    }

    expect(ids.size).toBe(2);
    expect(owners.size).toBe(2);
  },
  { timeout_ms: 15_000, instrument: true },
);

localWorkItemTest(
  'native shares numbering and preserves reclassification aliases',
  async () => {
    const { binding } = await createLocalWorkItemFixture();

    const pbi = applied(
      await submit(binding, {
        ...request('c2-create-pbi', 'PBI'),
        description: 'Stable **body** for the PBI.',
        provider_refs: { tracker: 'PBI-301' },
      }),
    );

    const bug = await create(binding, 'c2-create-bug', 'BUG');
    const task = await create(binding, 'c2-create-task');
    expect([pbi, bug, task].map((item) => [item.number, item.key])).toEqual([
      [1, 'REPO-DEMO-PBI-1'],
      [2, 'REPO-DEMO-BUG-2'],
      [3, 'REPO-DEMO-TASK-3'],
    ]);
    const file = 'items/' + pbi.internal_id + '.md';
    let previous = pbi;
    let bytes = text(binding, file);
    const originalBody = markdownRecord(bytes).body;

    for (const type_code of ['BUG', 'PBI'] as const) {
      const result = applied(await reclassify(binding, { ...change(previous, 'c2-to-' + type_code), type_code }));

      const fields = {
        type_code,
        key: 'REPO-DEMO-' + type_code + '-1',
        aliases: [previous.key],
        revision: previous.revision + 1,
      };

      expect(result).toMatchObject({
        ...fields,
        internal_id: pbi.internal_id,
        number: 1,
        description: pbi.description,
        provider_refs: pbi.provider_refs,
      });
      expect(result.aliases).toEqual([previous.key]);
      expect(await resolve(binding, { alias: previous.key })).toEqual(result);
      const updated = text(binding, file);
      expect(updated).not.toBe(bytes);
      const record = markdownRecord(updated);
      expect(record.frontmatter).toMatchObject(fields);
      expect(record.body).toBe(originalBody);
      bytes = updated;
      previous = result;
    }

    expect(await resolve(binding, { key: pbi.key })).toEqual(previous);
    expect(await resolve(binding, { uuid: pbi.internal_id })).toEqual(previous);
    expect((await ready(binding)).map((item) => item.number).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  },
  { timeout_ms: 45_000 },
);

localWorkItemTest(
  'native applies arbitrary and equal-type hierarchy without fixed leaves',
  async () => {
    const { binding } = await anyStore();
    const task = await create(binding, 'c3-task-root');
    const pbi = await create(binding, 'c3-task-pbi', 'PBI', task);
    const parent = await create(binding, 'c3-bug-root', 'BUG');
    const child = await create(binding, 'c3-bug-child', 'BUG', parent);
    expect(pbi.parent_id).toBe(task.internal_id);
    expect(child.parent_id).toBe(parent.internal_id);
    expect(child.type_code).toBe(parent.type_code);

    const governed = configured(binding, {
      hierarchy: { mode: 'custom', allowed_children: { TASK: ['PBI'], PBI: ['BUG'], BUG: ['BUG'] } },
    });

    const before = snapshot(governed);

    for (const [item, type_code] of [
      [pbi, 'BUG'],
      [parent, 'TASK'],
    ] as const) {
      requireRejected(
        await reclassify(governed, { ...change(item, 'c3-deny-' + type_code), type_code }),
        'TASK -> BUG',
      );
      expect(snapshot(governed)).toEqual(before);
    }

    const items = await ready(binding);
    expect(Object.fromEntries(items.map((i) => [i.internal_id, i.parent_id]))).toEqual({
      [task.internal_id]: null,
      [pbi.internal_id]: task.internal_id,
      [parent.internal_id]: null,
      [child.internal_id]: parent.internal_id,
    });
  },
  { timeout_ms: 60_000 },
);

localWorkItemTest(
  'native rejects invalid topology and stale revision without effects',
  async () => {
    const { binding } = await anyStore();
    const root = await create(binding, 'c4-root');
    const child = await create(binding, 'c4-child', 'PBI', root);
    const before = snapshot(binding);

    for (const parent of [root, child]) {
      requireRejected(
        await reparent(binding, { ...change(root, 'c4-cycle-' + parent.number), parent_id: parent.internal_id }),
        'cycle',
      );
      expect(snapshot(binding)).toEqual(before);
    }

    const second = (await anyStore()).binding;
    const local = await create(second, 'c4-local');
    const foreign = await create(product((await anyStore()).binding, 'foreign', 'FRGN'), 'c4-foreign');
    const localBefore = snapshot(second);

    for (const [parent_id, revision, reason] of [
      [foreign.internal_id, local.revision, 'parent does not exist in this product'],
      [null, local.revision + 1, 'stale work item revision'],
    ] as const) {
      requireRejected(
        await reparent(second, { ...change(local, 'c4-deny-' + revision), expected_revision: revision, parent_id }),
        reason,
      );
      expect(snapshot(second)).toEqual(localBefore);
    }

    expect(child.parent_id).toBe(root.internal_id);
    expect(root.parent_id).toBeNull();
    expect((await ready(binding)).toSorted((a, b) => a.number - b.number)).toEqual([root, child]);
    expect(await ready(second)).toEqual([local]);
  },
  { timeout_ms: 45_000 },
);

localWorkItemTest(
  'native refuses unsafe and no-follow store paths',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    requireRejected(
      await submit(configured(binding, { storage_root: '../outside' }), request('c5-unsafe-storage')),
      'path',
    );
    expect((await inspect(binding)).status).toBe('absent');
    const link = await createLocalWorkItemFixture();
    const target = await createLocalWorkItemFixture();
    await symlink(target.root, path.join(link.root, 'work'), 'junction');
    const before = await readdir(target.root);
    const refused = await submit(link.binding, request('c5-no-follow'));

    if (refused.status !== 'rejected') throw new Error('Unexpected linked store outcome ' + refused.status);
    expect(refused.reason).toMatch(/symlink|symbolic link|reparse|^ENOTDIR:/i);
    expect((await inspect(link.binding)).status).not.toBe('ready');
    expect(await readdir(target.root)).toEqual(before);
  },
  { timeout_ms: 15_000 },
);

localWorkItemTest(
  'native serializes concurrent allocation without number reuse',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const requests = [request('c6-concurrent-a'), request('c6-concurrent-b')];
    const outcomes = await Promise.all(requests.map((input) => submit(binding, input)));
    const busy = outcomes.findIndex((result) => result.status === 'busy');
    expect(outcomes.filter((result) => result.status === 'busy').length).toBeLessThan(2);

    process.stderr.write('[C6 initial outcomes] ' + JSON.stringify(outcomes.map((o) => o.status)) + '\n');

    if (busy >= 0) outcomes[busy] = await submit(binding, requests[busy]!);
    const items = outcomes.map(applied);
    expect(new Set(items.map((item) => item.internal_id)).size).toBe(2);
    expect(items.map((item) => item.number).sort((a, b) => a - b)).toEqual([1, 2]);
    expect(counter(binding).next_number).toBe(3);
    const stored = await ready(binding);
    expect(stored.toSorted((a, b) => a.number - b.number)).toEqual(items.toSorted((a, b) => a.number - b.number));
  },
  { timeout_ms: 30_000 },
);

localWorkItemTest(
  'native preserves disabled records and explicit root storage',
  async () => {
    const { binding } = await anyStore();
    const item = await create(binding, 'c7-initial-task');

    const disabled = configured(binding, {
      enabled_types: ['PBI', 'BUG'],
      hierarchy: { mode: 'custom', allowed_children: { PBI: ['BUG'], BUG: [] } },
    });

    expect(await resolve(disabled, { uuid: item.internal_id })).toEqual(item);
    requireRejected(await submit(disabled, request('c7-disabled-create')), 'disabled');
    requireRejected(
      await reclassify(disabled, { ...change(item, 'c7-disabled-reclassify'), type_code: 'TASK' }),
      'disabled',
    );
    expect(await ready(disabled)).toEqual([item]);
    const explicit = configured((await anyStore()).binding, { storage_root: '.' });
    const created = await create(explicit, 'c7-explicit-root-storage');
    expect(explicit.access.fileExists('items/index.md', 'alternate index')).toBe(false);

    for (const file of ['index.md', ownerFile]) expect(explicit.access.fileExists(file, 'root storage')).toBe(true);
    expect(await ready(explicit)).toEqual([created]);
  },
  { timeout_ms: 30_000 },
);

localWorkItemTest(
  'native rejects exhaustion and alias collision without effects',
  async () => {
    const { binding, root } = await anyStore();
    const first = await create(binding, 'c8-first');
    await create(binding, 'c8-second', 'BUG');
    await alterRecord(root, first, { aliases: ['REPO-DEMO-TASK-3'] });
    const before = snapshot(binding);
    requireRejected(await submit(binding, request('c8-alias-collision')), 'collision');
    expect(snapshot(binding)).toEqual(before);
    await overwriteCounter(root, binding, Number.MAX_SAFE_INTEGER);
    expect(counter(binding).next_number).toBe(Number.MAX_SAFE_INTEGER);
    const full = snapshot(binding);
    requireRejected(await submit(binding, request('c8-exhaustion')), 'exhausted');
    expect(snapshot(binding)).toEqual(full);
  },
  { timeout_ms: 45_000 },
);

localWorkItemTest(
  'native refuses duplicate allocated numbers across work item types',
  async () => {
    const { binding, root } = await anyStore();
    const task = await create(binding, 'number-task');
    const bug = await create(binding, 'number-bug', 'BUG');
    expect(bug.number).toBe(task.number + 1);
    const key = await conflictingNumber(root, binding, task, bug);
    const before = snapshot(binding);
    const reason = 'work item number already allocated: ' + task.number;
    const expected = { status: 'needs_reconciliation', reason } as const;
    expect(await inspect(binding)).toEqual(expected);
    const failure = await rejectionReason(resolve(binding, { key }));
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toHaveProperty('message', reason);
    requireRejected(await submit(binding, request('number-next', 'PBI')), reason);
    expect(await resume(binding, 'number-task')).toMatchObject(expected);
    expect(snapshot(binding)).toEqual(before);
    expect(binding.access.listFiles('work/items', 'unchanged inventory')).toHaveLength(2);
  },
  { timeout_ms: 45_000 },
);

localWorkItemTest(
  'native preserves a completed allocation when its record is missing and the counter is rewound',
  async () => {
    const { root, binding } = await anyStore();
    const first = await create(binding, 'history-first');
    const original = snapshot(binding);
    const restore = await rewind(root, binding, first);
    const before = snapshot(binding);

    const refused = {
      status: 'needs_reconciliation',
      operation_id: 'history-first',
      reason: 'completed work item record is missing',
    } as const;

    const next = request('history-next', 'BUG');
    expect(await inspect(binding)).toEqual(refused);
    expect(await submit(binding, next)).toEqual(refused);
    expect(snapshot(binding)).toEqual(before);
    expect(binding.access.listFiles('work/items', 'unchanged inventory')).toEqual([]);
    await restore();
    expect(snapshot(binding)).toEqual(original);
    expect(await ready(binding)).toEqual([first]);
    expect(applied(await submit(binding, next)).number).toBe(first.number + 1);
  },
  { timeout_ms: 45_000 },
);

localWorkItemTest(
  'native invalid requests leave an absent store uninitialized',
  async () => {
    const { binding } = await anyStore();
    const rejected = z.strictObject({ status: z.literal('rejected'), reason: z.string() });
    const invalidPrefix = product(binding, 'demo', 'demo');
    const unsafe = configured(binding, { storage_root: '../unsafe' });

    for (const [reason, changes, target] of [
      ['operation_id', { operation_id: '' }, binding],
      ['type_code', { type_code: 'NOPE' }, binding],
      ['parent', { parent_id: '00000000-0000-4000-8000-000000000022' }, binding],
      ['prefix', {}, invalidPrefix],
      ['path', {}, unsafe],
      ['title', { title: '  ' }, binding],
      ['internal_id', { internal_id: '00000000-0000-4000-8000-000000000020' }, binding],
      ['key', { key: 'REPO-DEMO-TASK-1' }, binding],
      ['number', { number: 1 }, binding],
    ] as const) {
      const result = await submit(target, { ...request('c20-' + reason), ...changes });
      expect(rejected.parse(result).reason).toContain(reason);
    }

    expect(await inspect(binding)).toEqual({ status: 'absent' });

    for (const file of [ownerFile, counterFile, 'index.md'])
      expect(binding.access.fileExists('work/' + file, 'absent store')).toBe(false);
  },
  { timeout_ms: 15_000 },
);

localWorkItemTest(
  'native diagnoses unowned legacy data without adoption',
  async () => {
    const { root, binding } = await anyStore();
    const legacy = '{"legacy":"preserve exact bytes"}\n';
    const index = '# Foreign index\n\nKeep this file as written.\n';
    const store = path.join(root, 'work');
    await mkdir(path.join(store, 'items'), { recursive: true });
    await writeFile(path.join(store, 'items', 'legacy.json'), legacy);
    await writeFile(path.join(store, 'index.md'), index);
    const operation_id = 'c22-refuse-adoption';
    const creation = await submit(binding, request(operation_id));

    if (creation.status !== 'needs_reconciliation') throw new Error('Unexpected adoption: ' + creation.status);
    expect(creation.operation_id).toBe(operation_id);
    expect(creation.reason).toContain('unowned');
    const reason = 'unowned work item data is present';
    expect(await inspect(binding)).toMatchObject({ status: 'needs_reconciliation', reason });
    const failure = await rejectionReason(resolve(binding, { key: 'REPO-DEMO-TASK-1' }));
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toHaveProperty('message', reason);
    expect(await readFile(path.join(store, 'items', 'legacy.json'), 'utf8')).toBe(legacy);
    expect(await readFile(path.join(store, 'index.md'), 'utf8')).toBe(index);

    for (const file of [ownerFile, counterFile, '.local-work-item-operations/' + operation_id + '.json'])
      expect(binding.access.fileExists('work/' + file, 'no adoption')).toBe(false);
    expect(binding.access.listFiles('work/items', 'legacy inventory')).toEqual(['legacy.json']);
  },
  { timeout_ms: 15_000 },
);

localWorkItemTest(
  'native exact retry is idempotent and changed payload conflicts',
  async () => {
    const { binding } = await createLocalWorkItemFixture();

    const input = { ...request('c21-retry'), description: '**body**', provider_refs: { tracker: 'TASK-401' } };

    const item = applied(await submit(binding, input));
    expect(item.number).toBe(1);
    const before = snapshot(binding);
    const retry = await submit(binding, input);

    if (retry.status !== 'already_applied') throw new Error('Unexpected retry: ' + retry.status);
    expect(retry.item).toEqual(item);
    expect(snapshot(binding)).toEqual(before);
    const conflict = await submit(binding, { ...input, title: 'Changed input under the original operation ID' });
    expect(conflict).toEqual({ status: 'rejected', reason: 'operation_id was reused with different input' });
    expect(snapshot(binding)).toEqual(before);
    expect(await resolve(binding, { uuid: item.internal_id })).toEqual(item);
    expect(await ready(binding)).toEqual([item]);
  },
  { timeout_ms: 15_000 },
);
