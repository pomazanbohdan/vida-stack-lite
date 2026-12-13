import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { expect } from 'bun:test';
import { stringify as stringifyYaml } from 'yaml';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  reclassifyLocalWorkItem,
  reparentLocalWorkItem,
  resolveLocalWorkItem,
  resumeLocalWorkItemOperation,
  type CreateLocalWorkItemRequest,
  type LocalWorkItemBinding,
} from '../src/work-items/store.js';
import type { ProductDefinition } from '../src/config/product-model.js';
import { readRepositoryTextImage, type SafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import { createLocalWorkItemFixture, localWorkItemTest } from './helpers/local-work-item-fixture.js';

const counterPath = 'work/.local-work-item-counter.v1.json';
const ownerPath = 'work/.local-work-item-owner.v1.json';

function journalPath(operationId: string): string {
  return `work/.local-work-item-operations/${encodeURIComponent(operationId)}.json`;
}

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectFromJson(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);

  if (!isRecord(value)) throw new TypeError('expected a JSON object');

  return value;
}

function reorderJson(text: string): string {
  const entries = Object.entries(objectFromJson(text)).reverse();

  return `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`;
}

function journalItemId(access: SafeRepositoryAccess, operationId: string): string {
  const raw = access.readText(journalPath(operationId), 'recovery test journal witness');
  const value = objectFromJson(raw).item_id;

  if (typeof value !== 'string') throw new TypeError('journal item_id witness is missing');

  return value;
}

function readIfPresent(access: SafeRepositoryAccess, target: string): string | null {
  return readRepositoryTextImage(access, target, 'recovery test bounded snapshot');
}

function expectRecordAbsent(access: SafeRepositoryAccess, id: string): void {
  expect(access.fileExists(`work/items/${id}.md`, 'recovery test record witness')).toBe(false);
}

function withAccess(binding: LocalWorkItemBinding, overrides: Partial<SafeRepositoryAccess>): LocalWorkItemBinding {
  return { ...binding, access: Object.freeze({ ...binding.access, ...overrides }) };
}

function observeFixtureRead(binding: LocalWorkItemBinding, afterRead: (target: string) => void): LocalWorkItemBinding {
  const { access } = binding;
  const stableRead = access.readStableBytes;

  const accessOverrides: Partial<SafeRepositoryAccess> = {
    readBytes(target, label) {
      const captured = access.readBytes(target, label);
      afterRead(target);

      return captured;
    },
  };

  if (stableRead)
    Object.assign(accessOverrides, {
      readStableBytes(target: string, label: string) {
        const captured = stableRead(target, label);
        afterRead(target);

        return captured;
      },
    });

  return withAccess(binding, accessOverrides);
}

function ownerDriftedBinding(binding: LocalWorkItemBinding): LocalWorkItemBinding {
  return { ...binding, repository: { ...binding.repository, prefix: 'ALT' } };
}

localWorkItemTest(
  'native refuses two creation journals that claim the same WorkItem',
  async () => {
    const { root, binding } = await createLocalWorkItemFixture();
    const { access } = binding;
    const request = { operation_id: 'duplicate-create-first', type_code: 'TASK', title: 'Retained task' };
    const peerRequest = { ...request, operation_id: 'duplicate-create-second' };
    const indexPath = 'work/index.md';
    const original = await createLocalWorkItem(binding, request);

    if (original.status !== 'applied') throw new Error('Expected a completed create');
    const index = access.readText(indexPath, 'single record index');
    const peer = await createLocalWorkItem(binding, peerRequest);

    if (peer.status !== 'applied') throw new Error('Expected a second completed create');

    const recordPath = `work/items/${original.item.internal_id}.md`;
    const recordText = access.readText(recordPath, 'first creation postimage');
    const peerJournal = journalPath(peerRequest.operation_id);
    const peerJournalText = access.readText(peerJournal, 'second creation journal');

    const overlappingJournal = {
      ...objectFromJson(peerJournalText),
      item_id: original.item.internal_id,
      record_text: recordText,
      after_hash: digest(recordText),
    };

    const overlapping = `${JSON.stringify(overlappingJournal)}\n`;
    await rename(path.resolve(root, `work/items/${peer.item.internal_id}.md`), path.resolve(root, 'retained-peer.md'));
    await access.replaceAtomicAsync(peerJournal, digest(peerJournalText), overlapping, 'conflicting creation fixture');
    const twoItemIndex = access.readText(indexPath, 'two record index');
    await access.replaceAtomicAsync(indexPath, digest(twoItemIndex), index, 'single record index fixture');

    const refusal = { status: 'needs_reconciliation', reason: 'work item has multiple creation journals' };
    const tracked = [ownerPath, counterPath, recordPath, journalPath(request.operation_id), peerJournal];
    const before = tracked.map((target) => readIfPresent(access, target));
    expect(await inspectLocalWorkItemStore(binding)).toMatchObject(refusal);
    const contender = { ...request, operation_id: 'duplicate-create-contender' };
    expect(await createLocalWorkItem(binding, contender)).toMatchObject(refusal);
    expect(readIfPresent(access, journalPath(contender.operation_id))).toBeNull();
    expect(readIfPresent(access, indexPath)).toBe(index);

    await access.replaceAtomicAsync(indexPath, digest(index), twoItemIndex, 'index restoration fixture');
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject(refusal);
    expect(readIfPresent(access, indexPath)).toBe(twoItemIndex);
    expect(tracked.map((target) => readIfPresent(access, target))).toEqual(before);
    expect(access.listFiles('work/items', 'retained record inventory')).toEqual([`${original.item.internal_id}.md`]);

    const reserved = `${JSON.stringify({ ...overlappingJournal, status: 'pending', phase: 'reserved' })}\n`;
    await access.replaceAtomicAsync(peerJournal, digest(overlapping), reserved, 'conflicting reservation fixture');
    expect(await resumeLocalWorkItemOperation(binding, peerRequest.operation_id)).toMatchObject(refusal);
    expect(readIfPresent(access, peerJournal)).toBe(reserved);
    expect(readIfPresent(access, indexPath)).toBe(twoItemIndex);

    const retainedJournal = path.resolve(root, 'retained-peer-journal.json');
    await rename(path.resolve(root, peerJournal), retainedJournal);
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'already_applied',
      item: { internal_id: original.item.internal_id, number: 1 },
    });
    expect(readIfPresent(access, indexPath)).toBe(index);
    expect(readIfPresent(access, 'retained-peer-journal.json')).toBe(reserved);
    expect(tracked.slice(0, -1).map((target) => readIfPresent(access, target))).toEqual(before.slice(0, -1));
  },
  { timeout_ms: 45_000, instrument: true },
);

localWorkItemTest(
  'native refuses stale configuration before WorkItem reservation and replay',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const native = binding.access;

    const stale = {
      ...binding,
      verifyConfiguration() {
        throw new Error('bound configuration changed');
      },
    };

    const request = { operation_id: 'cfg-bound-create', type_code: 'TASK', title: 'Bound creation' };
    expect(await createLocalWorkItem(stale, request)).toEqual({
      status: 'rejected',
      reason: 'bound configuration changed',
    });
    expect(readIfPresent(native, journalPath(request.operation_id))).toBeNull();
    expect(readIfPresent(native, ownerPath)).toBeNull();
    expect(readIfPresent(native, counterPath)).toBeNull();

    const created = await createLocalWorkItem(binding, request);

    if (created.status !== 'applied') throw new Error('Fresh configuration did not apply the create.');

    const fixturePaths = [
      journalPath(request.operation_id),
      counterPath,
      `work/items/${created.item.internal_id}.md`,
      'work/index.md',
    ];

    const snapshots = fixturePaths.map((file) => readIfPresent(native, file));
    expect(await createLocalWorkItem(stale, request)).toMatchObject({
      status: 'needs_reconciliation',
      reason: 'bound configuration changed',
    });
    expect(await resumeLocalWorkItemOperation(stale, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      reason: 'bound configuration changed',
    });
    expect(fixturePaths.map((file) => readIfPresent(native, file))).toEqual(snapshots);
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toEqual({
      status: 'already_applied',
      item: created.item,
    });
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native recovers create interrupted before counter reservation',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let fired = false;

    const binding = withAccess(fixture.binding, {
      writeExclusiveAtomicAsync: async (target, contents, label) => {
        if (target === counterPath && !fired) {
          fired = true;
          throw new Error('injected before real counter reservation');
        }

        await native.writeExclusiveAtomicAsync(target, contents, label);
      },
    });

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c9-create',
      type_code: 'TASK',
      title: 'Recover before reservation',
      description: 'body survives',
    });

    expect(fired).toBe(true);
    expect(first.status).toBe('needs_reconciliation');

    if (first.status !== 'needs_reconciliation') throw new Error('create did not retain counter uncertainty');
    const id = journalItemId(native, 'c9-create');
    const journalBefore = native.readText(journalPath('c9-create'), 'C9 journal witness');
    const journal = objectFromJson(journalBefore);
    expect(journal.phase).toBe('reserved');
    expect(journal.status).toBe('pending');
    expect(readIfPresent(native, counterPath)).toBeNull();
    expectRecordAbsent(native, id);
    const pending = await inspectLocalWorkItemStore(binding);
    expect(pending.status).toBe('needs_reconciliation');

    if (pending.status !== 'needs_reconciliation') throw new Error('unindexed pending store was not fenced');
    expect(pending.reason).toContain('missing its counter');

    const items = path.resolve(fixture.root, 'work/items');
    const heldItems = path.resolve(fixture.root, 'work/items.held');

    for (const target of [items, heldItems]) {
      const relative = path.relative(fixture.root, target);

      if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
        throw new Error('fixture move escaped root');
    }

    await rename(items, heldItems);
    expect((await resumeLocalWorkItemOperation(binding, 'c9-create')).status).toBe('needs_reconciliation');
    expect(readIfPresent(native, counterPath)).toBeNull();
    expect(native.readText(journalPath('c9-create'), 'unchanged reserved journal')).toBe(journalBefore);
    expect(native.fileExists('work/items', 'unchanged missing item directory')).toBe(false);
    await rename(heldItems, items);

    const resumed = await resumeLocalWorkItemOperation(binding, 'c9-create');
    expect(resumed.status).toBe('applied');

    if (resumed.status !== 'applied') throw new Error('supported resume did not apply the reserved create');
    expect(resumed.item.internal_id).toBe(id);
    expect(resumed.item.number).toBe(1);
    expect(resumed.item.description).toBe('body survives');
    const ready = await inspectLocalWorkItemStore(binding);
    expect(ready.status).toBe('ready');

    if (ready.status !== 'ready') throw new Error('resumed store is not ready');
    expect(ready.pending_operations).toEqual([]);

    const retry = await createLocalWorkItem(binding, {
      operation_id: 'c9-create',
      type_code: 'TASK',
      title: 'Recover before reservation',
      description: 'body survives',
    });

    expect(retry.status).toBe('already_applied');

    if (retry.status !== 'already_applied') throw new Error('exact retry did not settle to current result');
    expect(retry.item).toMatchObject({ internal_id: id, number: 1, description: 'body survives' });
    expect(native.listFiles('work/items', 'C9 record inventory')).toHaveLength(1);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native reserved create refuses a number occupied by a different record before advancing the counter',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;

    const first = await createLocalWorkItem(fixture.binding, {
      operation_id: 'reserved-number-first',
      type_code: 'TASK',
      title: 'Existing item',
    });

    if (first.status !== 'applied') throw new Error('Initial item was not applied.');

    const binding = withAccess(fixture.binding, {
      async replaceAtomicAsync(target, before, contents, label) {
        if (target === counterPath) throw new Error('injected before advancing the counter');
        await native.replaceAtomicAsync(target, before, contents, label);
      },
    });

    const request = { operation_id: 'reserved-number-recovery', type_code: 'TASK', title: 'Pending item' };
    const result = await createLocalWorkItem(binding, request);
    expect(result.status).toBe('needs_reconciliation');
    const saved = journalPath(request.operation_id);
    const journal = objectFromJson(native.readText(saved, 'reserved create fixture'));
    expect(journal).toMatchObject({ status: 'pending', phase: 'reserved' });
    const reservedId = journalItemId(native, request.operation_id);

    const id = 'd762b66d-3b8d-48d1-8f40-c545cfd2ddde';
    const { description: _description, ...frontmatter } = first.item;
    const number = first.item.number + 1;
    const occupied = `work/items/${id}.md`;

    const conflictingItem = {
      ...frontmatter,
      internal_id: id,
      number,
      canonical_kind: 'bug',
      type_code: 'BUG',
      key: `REPO-DEMO-BUG-${number}`,
    };

    await native.writeExclusiveAtomicAsync(
      occupied,
      `---\n${stringifyYaml(conflictingItem).trimEnd()}\n---\n\n`,
      'controlled occupied WorkItem number',
    );
    const paths = [ownerPath, counterPath, saved, 'work/index.md', occupied];
    const before = paths.map((target) => readIfPresent(native, target));
    expect(await resumeLocalWorkItemOperation(fixture.binding, request.operation_id)).toEqual({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: `work item number already allocated: ${number}`,
    });
    expect(paths.map((target) => readIfPresent(native, target))).toEqual(before);
    expectRecordAbsent(native, reservedId);
  },
  { timeout_ms: 30_000 },
);

localWorkItemTest(
  'native reserved recovery preserves history when an earlier completed record is missing',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const { access } = fixture.binding;
    const completed = 'history-completed';
    const request = { operation_id: 'history-pending', type_code: 'TASK', title: 'Pending allocation' };

    const first = await createLocalWorkItem(fixture.binding, {
      operation_id: completed,
      type_code: 'TASK',
      title: 'Completed allocation',
    });

    if (first.status !== 'applied') throw new Error('Initial allocation was not applied.');

    const interrupted = withAccess(fixture.binding, {
      async replaceAtomicAsync(target, before, contents, label) {
        if (target === counterPath) throw new Error('injected before advancing the counter');
        await access.replaceAtomicAsync(target, before, contents, label);
      },
    });

    expect((await createLocalWorkItem(interrupted, request)).status).toBe('needs_reconciliation');
    const pending = journalPath(request.operation_id);
    const id = journalItemId(access, request.operation_id);
    expect(objectFromJson(access.readText(pending, 'pending allocation'))).toMatchObject({
      status: 'pending',
      phase: 'reserved',
    });
    const original = path.join(fixture.root, 'work', 'items', `${first.item.internal_id}.md`);
    const held = path.join(fixture.root, 'retained-completed.md');
    await rename(original, held);
    const paths = [ownerPath, counterPath, journalPath(completed), pending, 'work/index.md'];
    const before = paths.map((target) => readIfPresent(access, target));
    expect(await resumeLocalWorkItemOperation(fixture.binding, request.operation_id)).toEqual({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'completed work item record is missing',
    });
    expect(paths.map((target) => readIfPresent(access, target))).toEqual(before);
    expectRecordAbsent(access, id);
    await rename(held, original);
    expect(await resumeLocalWorkItemOperation(fixture.binding, request.operation_id)).toMatchObject({
      status: 'applied',
      item: { internal_id: id, number: first.item.number + 1 },
    });
  },
  { timeout_ms: 45_000 },
);

localWorkItemTest(
  'native reserved create requires the earlier record creation journal',
  async () => {
    const { root, binding } = await createLocalWorkItemFixture();
    const { access } = binding;

    const first = await createLocalWorkItem(binding, {
      operation_id: 'earlier-create',
      type_code: 'TASK',
      title: 'Previously created item',
    });

    if (first.status !== 'applied') throw new Error('Initial allocation was not applied');
    const request = { operation_id: 'later-reservation', type_code: 'TASK', title: 'Pending item' };

    const interrupted = withAccess(binding, {
      async replaceAtomicAsync(target, before, contents, label) {
        if (target === counterPath) throw new Error('injected before advancing the counter');
        await access.replaceAtomicAsync(target, before, contents, label);
      },
    });

    expect((await createLocalWorkItem(interrupted, request)).status).toBe('needs_reconciliation');
    const pending = journalPath(request.operation_id);
    const reservedId = journalItemId(access, request.operation_id);
    expect(objectFromJson(access.readText(pending, 'pending allocation'))).toMatchObject({
      status: 'pending',
      phase: 'reserved',
    });
    const earlier = journalPath('earlier-create');
    const retained = 'work/retained-earlier-create.json';
    await rename(path.join(root, earlier), path.join(root, retained));

    const targets = [
      ownerPath,
      counterPath,
      pending,
      retained,
      'work/index.md',
      `work/items/${first.item.internal_id}.md`,
    ];

    const before = targets.map((target) => readIfPresent(access, target));
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
    });
    expect(targets.map((target) => readIfPresent(access, target))).toEqual(before);
    expectRecordAbsent(access, reservedId);

    await rename(path.join(root, retained), path.join(root, earlier));
    expect(await inspectLocalWorkItemStore(binding)).toMatchObject({
      status: 'ready',
      pending_operations: [request.operation_id],
    });
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'applied',
      item: { internal_id: reservedId, number: first.item.number + 1 },
    });
  },
  { timeout_ms: 45_000 },
);

localWorkItemTest(
  'native recovers create interrupted after counter reservation',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let fired = false;

    const binding = withAccess(fixture.binding, {
      writeExclusiveAtomicAsync: async (target, contents, label) => {
        await native.writeExclusiveAtomicAsync(target, contents, label);

        if (target === counterPath && !fired) {
          fired = true;
          throw new Error('injected after real counter reservation');
        }
      },
    });

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c10-create',
      type_code: 'TASK',
      title: 'Recover after reservation',
      description: 'persisted journal body',
    });

    expect(fired).toBe(true);
    expect(first.status).toBe('needs_reconciliation');

    if (first.status !== 'needs_reconciliation') throw new Error('create did not retain counter uncertainty');
    const id = journalItemId(native, 'c10-create');
    const reservedCounter = native.readText(counterPath, 'C10 counter witness');
    expect(objectFromJson(reservedCounter).next_number).toBe(2);
    expectRecordAbsent(native, id);
    const pending = await inspectLocalWorkItemStore(binding);
    expect(pending.status).toBe('needs_reconciliation');

    if (pending.status !== 'needs_reconciliation') throw new Error('unindexed pending store was not fenced');
    expect(pending.reason).toContain('derived index');
    const resumed = await resumeLocalWorkItemOperation(binding, 'c10-create');
    expect(resumed.status).toBe('applied');

    if (resumed.status !== 'applied') throw new Error('supported resume did not recover the reserved create');
    expect(resumed.item).toMatchObject({ internal_id: id, number: 1, description: 'persisted journal body' });

    const retry = await createLocalWorkItem(binding, {
      operation_id: 'c10-create',
      type_code: 'TASK',
      title: 'Recover after reservation',
      description: 'persisted journal body',
    });

    expect(retry.status).toBe('already_applied');

    if (retry.status !== 'already_applied') throw new Error('exact retry did not settle');
    expect(retry.item.internal_id).toBe(id);
    expect(retry.item.number).toBe(1);
    expect(native.listFiles('work/items', 'C10 record inventory')).toHaveLength(1);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native recovers create interrupted after record publication',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let loseAck = true;

    const binding = withAccess(fixture.binding, {
      writeExclusiveAtomicAsync: async (target, contents, label) => {
        await native.writeExclusiveAtomicAsync(target, contents, label);

        if (loseAck && target.startsWith('work/items/') && target.endsWith('.md')) {
          loseAck = false;
          throw new Error('injected lost acknowledgment after real record publication');
        }
      },
    });

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c11-create',
      type_code: 'TASK',
      title: 'Recover published record',
      description: 'published body',
    });

    expect(loseAck).toBe(false);
    expect(first.status).toBe('needs_reconciliation');

    if (first.status !== 'needs_reconciliation') throw new Error('lost record acknowledgment was not retained');
    const id = journalItemId(native, 'c11-create');
    const published = await resolveLocalWorkItem(fixture.binding, { uuid: id });
    expect(published).not.toBeNull();

    if (!published) throw new Error('real record publication is missing');
    expect(published.number).toBe(1);
    expect(published.description).toBe('published body');

    const replacement = withAccess(ownerDriftedBinding(fixture.binding), {
      readStableBytes() {
        throw new Error('C11 recovery used replacement access after acquiring the original lock');
      },
    });

    const recoveryProduct = structuredClone(fixture.binding.product);

    let recoveryInput = withAccess(
      { ...fixture.binding, product: recoveryProduct },
      {
        async withExclusiveLockAsync(target, label, operation) {
          return native.withExclusiveLockAsync(target, label, () => {
            recoveryProduct.work_items.enabled_types.length = 0;
            recoveryInput = replacement;

            return operation();
          });
        },
      },
    );

    const resumed = await resumeLocalWorkItemOperation(
      {
        get access() {
          return recoveryInput.access;
        },
        get repository() {
          return recoveryInput.repository;
        },
        get product() {
          return recoveryInput.product;
        },
      },
      'c11-create',
    );

    expect(recoveryInput).toBe(replacement);
    expect(recoveryProduct.work_items.enabled_types).toHaveLength(0);
    expect(resumed).toMatchObject({ status: 'applied' });

    if (resumed.status !== 'applied') throw new Error('resume did not reconcile published record');
    expect(resumed.item).toMatchObject({ internal_id: id, number: 1 });
    const inspected = await inspectLocalWorkItemStore(binding);
    expect(inspected.status).toBe('ready');

    if (inspected.status !== 'ready') throw new Error('reconciled store is not ready');
    expect(inspected.pending_operations).toEqual([]);
    expect(inspected.items).toHaveLength(1);

    const retry = await createLocalWorkItem(binding, {
      operation_id: 'c11-create',
      type_code: 'TASK',
      title: 'Recover published record',
      description: 'published body',
    });

    expect(retry.status).toBe('already_applied');

    if (retry.status !== 'already_applied') throw new Error('exact retry did not report already_applied');
    expect(retry.item).toMatchObject({ internal_id: id, number: 1, description: 'published body' });
    expect(native.listFiles('work/items', 'C11 record inventory')).toEqual([`${id}.md`]);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native recovers create interrupted after derived index publication',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let loseAck = true;

    const binding = withAccess(fixture.binding, {
      writeExclusiveAtomicAsync: async (target, contents, label) => {
        await native.writeExclusiveAtomicAsync(target, contents, label);

        if (loseAck && target === 'work/index.md') {
          loseAck = false;
          throw new Error('injected lost acknowledgment after real index publication');
        }
      },
    });

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c12-create',
      type_code: 'TASK',
      title: 'Recover published index',
      description: 'index body',
    });

    expect(loseAck).toBe(false);
    expect(first.status).toBe('needs_reconciliation');

    if (first.status !== 'needs_reconciliation') throw new Error('lost index acknowledgment was not retained');
    const id = journalItemId(native, 'c12-create');
    const actualIndex = native.readText('work/index.md', 'C12 derived index witness');
    expect(actualIndex).toContain(`items/${id}.md`);
    expect(native.listFiles('work/items', 'C12 record inventory')).toEqual([`${id}.md`]);
    const resumed = await resumeLocalWorkItemOperation(binding, 'c12-create');
    expect(resumed.status).toBe('applied');

    if (resumed.status !== 'applied') throw new Error('resume did not bind the already published index');
    expect(resumed.item).toMatchObject({ internal_id: id, number: 1, description: 'index body' });
    const ready = await inspectLocalWorkItemStore(binding);
    expect(ready.status).toBe('ready');

    if (ready.status !== 'ready') throw new Error('reconciled index is not ready');
    expect(ready.pending_operations).toEqual([]);
    expect(ready.items).toHaveLength(1);
    expect(native.readText('work/index.md', 'C12 final index witness')).toBe(actualIndex);

    const retry = await createLocalWorkItem(binding, {
      operation_id: 'c12-create',
      type_code: 'TASK',
      title: 'Recover published index',
      description: 'index body',
    });

    expect(retry.status).toBe('already_applied');

    if (retry.status !== 'already_applied') throw new Error('exact retry did not report already_applied');
    expect(retry.item).toMatchObject({ internal_id: id, number: 1 });
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native keeps WorkItem publication pending when the record changes during index repair',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const { access } = binding;
    const request = { operation_id: 'pending-index-repair', type_code: 'TASK', title: 'Verified task' };

    const interrupted = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        await access.writeExclusiveAtomicAsync(target, contents, label);

        if (target.startsWith('work/items/')) throw new Error('interrupted after publishing the record');
      },
    });

    expect((await createLocalWorkItem(interrupted, request)).status).toBe('needs_reconciliation');
    const operation = journalPath(request.operation_id);
    const pending = access.readText(operation, 'pending publication journal');
    const journal = objectFromJson(pending);
    expect(journal).toMatchObject({ status: 'pending', phase: 'publishing' });

    if (typeof journal.item_id !== 'string') throw new Error('Missing pending WorkItem identity');
    const recordPath = `work/items/${journal.item_id}.md`;
    const indexPath = 'work/index.md';
    expect(access.fileExists(indexPath, 'index is still missing')).toBe(false);
    const original = access.readText(recordPath, 'published WorkItem preimage');
    const edited = original.replace('title: Verified task', 'title: Modified task');
    expect(edited).not.toBe(original);
    expect(Buffer.byteLength(edited)).toBe(Buffer.byteLength(original));
    const counter = access.readText(counterPath, 'reserved counter preimage');
    let changed = false;

    const duringIndex = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        await access.writeExclusiveAtomicAsync(target, contents, label);

        if (target !== indexPath || changed) return;
        await access.replaceAtomicAsync(recordPath, digest(original), edited, 'controlled edit after index repair');
        changed = true;
      },
    });

    const refused = await resumeLocalWorkItemOperation(duringIndex, request.operation_id);
    const retained = access.readText(operation, 'retained pending publication');
    expect({ changed, result: refused.status, journal: objectFromJson(retained).status }).toEqual({
      changed: true,
      result: 'needs_reconciliation',
      journal: 'pending',
    });
    expect(retained).toBe(pending);
    expect(access.readText(counterPath, 'preserved counter')).toBe(counter);
    expect(access.readText(recordPath, 'preserved external edit')).toBe(edited);
    const index = access.readText(indexPath, 'published index witness');
    expect(index).toContain(`[REPO-DEMO-TASK-1](items/${journal.item_id}.md) — Verified task`);

    await access.replaceAtomicAsync(recordPath, digest(edited), original, 'restore the recorded WorkItem');
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'applied',
      item: { internal_id: journal.item_id, number: 1 },
    });
    expect(access.readText(counterPath, 'no new allocation on recovery')).toBe(counter);
    expect(access.readText(indexPath, 'preserved index on recovery')).toBe(index);
  },
  { timeout_ms: 30_000 },
);

localWorkItemTest(
  'native verifies the derived index before and after completing a WorkItem journal',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const { access } = binding;
    const request = { operation_id: 'verify-index-publication', type_code: 'TASK', title: 'Verified task' };
    const indexPath = 'work/index.md';
    const operation = journalPath(request.operation_id);
    let publishedIndex = '';

    const afterIndex = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        await access.writeExclusiveAtomicAsync(target, contents, label);

        if (target !== indexPath) return;
        publishedIndex = access.readText(indexPath, 'published index before drift');
        const changedIndex = publishedIndex.replace('Verified task', 'Modified task');
        expect(changedIndex).not.toBe(publishedIndex);
        expect(Buffer.byteLength(changedIndex)).toBe(Buffer.byteLength(publishedIndex));
        await access.replaceAtomicAsync(
          indexPath,
          digest(publishedIndex),
          changedIndex,
          'controlled edit after index write',
        );
      },
    });

    const first = await createLocalWorkItem(afterIndex, request);
    const pending = access.readText(operation, 'journal after index drift');
    const id = journalItemId(access, request.operation_id);
    const recordPath = `work/items/${id}.md`;
    const indexDrift = access.readText(indexPath, 'retained index drift');
    const record = access.readText(recordPath, 'retained WorkItem');
    const counter = access.readText(counterPath, 'retained allocation');
    expect(first).toEqual({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'derived index changed during publication',
    });
    expect(objectFromJson(pending)).toMatchObject({ status: 'pending', phase: 'publishing' });
    expect(indexDrift).toBe(publishedIndex.replace('Verified task', 'Modified task'));
    expect(await inspectLocalWorkItemStore(binding)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
    });

    const afterJournal = withAccess(binding, {
      async replaceAtomicAsync(target, expectedHash, contents, label) {
        await access.replaceAtomicAsync(target, expectedHash, contents, label);

        if (target !== operation || objectFromJson(contents).status !== 'applied') return;
        await access.replaceAtomicAsync(
          indexPath,
          digest(publishedIndex),
          indexDrift,
          'controlled edit after journal completion',
        );
      },
    });

    const second = await resumeLocalWorkItemOperation(afterJournal, request.operation_id);
    const applied = access.readText(operation, 'completed journal after index drift');
    expect(second).toEqual({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'derived index changed during recovery',
    });
    expect(objectFromJson(applied)).toMatchObject({ status: 'applied', phase: 'published' });
    expect(access.readText(indexPath, 'retained second index drift')).toBe(indexDrift);

    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'already_applied',
      item: { internal_id: id, number: 1 },
    });
    expect(access.readText(indexPath, 'recovered index')).toBe(publishedIndex);
    let indexReads = 0;

    const observed = observeFixtureRead(binding, (target) => {
      if (target === indexPath) indexReads += 1;
    });

    expect(await createLocalWorkItem(observed, request)).toMatchObject({
      status: 'already_applied',
      item: { internal_id: id, number: 1 },
    });
    expect(indexReads).toBe(1);
    expect(access.readText(operation, 'preserved completed journal')).toBe(applied);
    expect(access.readText(recordPath, 'preserved WorkItem')).toBe(record);
    expect(access.readText(counterPath, 'preserved allocation')).toBe(counter);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native preserves the index when a completed peer record is missing during retry',
  async () => {
    const { root, binding } = await createLocalWorkItemFixture();
    const { access } = binding;
    const request = { operation_id: 'retry-index-keeper', type_code: 'TASK', title: 'Retained item' };
    const peerRequest = { operation_id: 'retry-index-peer', type_code: 'TASK', title: 'Missing peer' };
    const original = await createLocalWorkItem(binding, request);
    const peer = await createLocalWorkItem(binding, peerRequest);

    if (original.status !== 'applied' || peer.status !== 'applied') throw new Error('Expected two completed creates');
    const record = `work/items/${peer.item.internal_id}.md`;
    const retained = path.resolve(root, 'retained-peer.md');
    const originalPath = path.resolve(root, record);
    const indexPath = 'work/index.md';
    const index = access.readText(indexPath, 'complete index before the peer disappeared');

    const tracked = [
      counterPath,
      journalPath(request.operation_id),
      journalPath(peerRequest.operation_id),
      `work/items/${original.item.internal_id}.md`,
    ];

    const before = tracked.map((target) => readIfPresent(access, target));
    expect(index).toContain(`items/${peer.item.internal_id}.md`);
    await rename(originalPath, retained);
    const refused = await resumeLocalWorkItemOperation(binding, request.operation_id);
    expect({ result: refused.status, index: readIfPresent(access, indexPath) }).toEqual({
      result: 'needs_reconciliation',
      index,
    });
    expect(refused).toMatchObject({
      operation_id: peerRequest.operation_id,
      reason: 'completed work item record is missing',
    });
    expect(tracked.map((target) => readIfPresent(access, target))).toEqual(before);
    expectRecordAbsent(access, peer.item.internal_id);

    await rename(retained, originalPath);
    let peerReads = 0;

    const observed = observeFixtureRead(binding, (target) => {
      if (target === journalPath(peerRequest.operation_id)) peerReads += 1;
    });

    expect(await createLocalWorkItem(observed, request)).toEqual({ status: 'already_applied', item: original.item });
    expect(peerReads).toBe(0);
    expect(tracked.map((target) => readIfPresent(access, target))).toEqual(before);
    expect(readIfPresent(access, indexPath)).toBe(index);
    expect(await inspectLocalWorkItemStore(binding)).toMatchObject({ status: 'ready', pending_operations: [] });
  },
  { timeout_ms: 45_000, instrument: true },
);

localWorkItemTest(
  'native retains a pending journal when a completed peer disappears before index publication',
  async () => {
    const { root, binding } = await createLocalWorkItemFixture();
    const { access } = binding;
    const peerRequest = { operation_id: 'publish-index-peer', type_code: 'TASK', title: 'Earlier item' };
    const peer = await createLocalWorkItem(binding, peerRequest);

    if (peer.status !== 'applied') throw new Error('Expected a completed peer create');
    const request = { operation_id: 'publish-index-pending', type_code: 'TASK', title: 'New item' };
    const index = readIfPresent(access, 'work/index.md');
    const peerJournal = journalPath(peerRequest.operation_id);
    const peerProof = readIfPresent(access, peerJournal);
    const peerPath = path.resolve(root, 'work/items', `${peer.item.internal_id}.md`);
    const retained = path.resolve(root, 'retained-peer.md');

    const afterRecord = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        await access.writeExclusiveAtomicAsync(target, contents, label);

        if (target.startsWith('work/items/')) await rename(peerPath, retained);
      },
    });

    let peerReads = 0;

    const observed = observeFixtureRead(afterRecord, (target) => {
      if (target === peerJournal) peerReads += 1;
    });

    const refused = await createLocalWorkItem(observed, request);
    const saved = journalPath(request.operation_id);
    const pending = access.readText(saved, 'retained publish intent');
    expect({ result: refused.status, journal: objectFromJson(pending).status }).toEqual({
      result: 'needs_reconciliation',
      journal: 'pending',
    });
    expect(refused).toMatchObject({
      operation_id: peerRequest.operation_id,
      reason: 'completed work item record is missing',
    });
    expect(peerReads).toBe(1);
    expect(objectFromJson(pending)).toMatchObject({ phase: 'publishing' });
    expect(readIfPresent(access, 'work/index.md')).toBe(index);
    expect(readIfPresent(access, peerJournal)).toBe(peerProof);
    const id = journalItemId(access, request.operation_id);
    const record = access.readText(`work/items/${id}.md`, 'record published before peer disappeared');
    const counter = readIfPresent(access, counterPath);

    await rename(retained, peerPath);
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'applied',
      item: { internal_id: id, number: 2 },
    });
    expect(readIfPresent(access, counterPath)).toBe(counter);
    expect(readIfPresent(access, `work/items/${id}.md`)).toBe(record);
    expect(readIfPresent(access, 'work/index.md')).toContain(`items/${peer.item.internal_id}.md`);
    expect(readIfPresent(access, 'work/index.md')).toContain(`items/${id}.md`);
  },
  { timeout_ms: 45_000, instrument: true },
);

localWorkItemTest(
  'native refuses policy and owner drift during recovery',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let fired = false;

    const binding = withAccess(fixture.binding, {
      writeExclusiveAtomicAsync: async (target, contents, label) => {
        await native.writeExclusiveAtomicAsync(target, contents, label);

        if (target === counterPath && !fired) {
          fired = true;
          throw new Error('injected after counter reservation for drift fixture');
        }
      },
    });

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c13-create',
      type_code: 'TASK',
      title: 'Retain under drift',
      description: 'preserved pending body',
    });

    expect(first.status).toBe('needs_reconciliation');

    if (first.status !== 'needs_reconciliation') throw new Error('drift setup did not remain pending');
    const id = journalItemId(native, 'c13-create');
    const journalBefore = native.readText(journalPath('c13-create'), 'C13 retained journal');
    const recordText = objectFromJson(journalBefore).record_text;
    const counterBefore = native.readText(counterPath, 'C13 retained counter');
    expect(typeof recordText).toBe('string');
    expectRecordAbsent(native, id);
    const initial = await inspectLocalWorkItemStore(binding);
    expect(initial.status).toBe('needs_reconciliation');

    if (initial.status !== 'needs_reconciliation') throw new Error('unindexed drift fixture was not fenced');
    expect(initial.reason).toContain('derived index');
    expect(fired).toBe(true);
    expect(objectFromJson(counterBefore).next_number).toBe(2);

    const changedPolicy: ProductDefinition['work_items']['hierarchy'] = {
      mode: 'custom',
      allowed_children: { PBI: ['BUG'], BUG: [], TASK: [] },
    };

    const policyBinding: LocalWorkItemBinding = {
      ...binding,
      product: { ...binding.product, work_items: { ...binding.product.work_items, hierarchy: changedPolicy } },
    };

    const policyRefusal = await resumeLocalWorkItemOperation(policyBinding, 'c13-create');
    expect(policyRefusal.status).toBe('needs_reconciliation');

    if (policyRefusal.status !== 'needs_reconciliation') throw new Error('changed policy was not fenced');
    expect(policyRefusal.reason).toContain('hierarchy policy or enabled types changed');
    const policyView = await inspectLocalWorkItemStore(policyBinding);
    expect(policyView.status).toBe('needs_reconciliation');

    if (policyView.status !== 'needs_reconciliation') throw new Error('policy drift did not remain fenced');
    expect(policyView.reason).toContain('derived index');

    const ownerBefore = native.readText(ownerPath, 'C13 owner preimage');
    const ownerAfter = reorderJson(ownerBefore.replace('"repository_prefix":"REPO"', '"repository_prefix":"ALT"'));
    await native.replaceAtomicAsync(ownerPath, digest(ownerBefore), ownerAfter, 'C13 controlled owner drift');
    const driftBinding = ownerDriftedBinding(binding);
    const ownerRefusal = await resumeLocalWorkItemOperation(driftBinding, 'c13-create');
    expect(ownerRefusal.status).toBe('needs_reconciliation');

    if (ownerRefusal.status !== 'needs_reconciliation') throw new Error('changed owner prefix was not fenced');
    const staleOwnerRefusal = await resumeLocalWorkItemOperation(binding, 'c13-create');
    expect(staleOwnerRefusal.status).toBe('needs_reconciliation');

    if (staleOwnerRefusal.status !== 'needs_reconciliation') throw new Error('stored owner drift was not fenced');
    expect(staleOwnerRefusal.reason).toContain('store owner or prefixes drifted');
    const ownerView = await inspectLocalWorkItemStore(driftBinding);
    expect(ownerView.status).toBe('needs_reconciliation');
    expect(native.readText(ownerPath, 'C13 preserved drifted owner')).toBe(ownerAfter);
    expect(native.readText(journalPath('c13-create'), 'C13 preserved journal')).toBe(journalBefore);
    expect(native.readText(counterPath, 'C13 preserved counter')).toBe(counterBefore);
    expectRecordAbsent(native, id);

    if (typeof recordText !== 'string') throw new Error('persisted body witness is missing');
    expect(recordText).toContain('preserved pending body');
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native retries completed operations after later mutations without reverting history',
  async () => {
    const fixture = await createLocalWorkItemFixture({ mode: 'any' });
    const binding = fixture.binding;

    const createRequest: CreateLocalWorkItemRequest = {
      operation_id: 'c14-create-item',
      type_code: 'TASK',
      title: 'Original body',
      description: 'keep this body',
      provider_refs: { tracker: 'T-14' },
    };

    const created = await createLocalWorkItem(binding, createRequest);
    expect(created.status).toBe('applied');

    if (created.status !== 'applied') throw new Error('C14 initial create failed');
    const itemId = created.item.internal_id;

    const parentResult = await createLocalWorkItem(binding, {
      operation_id: 'c14-create-parent',
      type_code: 'PBI',
      title: 'Later parent',
    });

    expect(parentResult.status).toBe('applied');

    if (parentResult.status !== 'applied') throw new Error('C14 parent create failed');

    const classified = await reclassifyLocalWorkItem(binding, {
      operation_id: 'c14-reclassify',
      internal_id: itemId,
      expected_revision: 1,
      type_code: 'BUG',
    });

    expect(classified.status).toBe('applied');

    if (classified.status !== 'applied') throw new Error('C14 reclassification failed');

    const reparented = await reparentLocalWorkItem(binding, {
      operation_id: 'c14-reparent',
      internal_id: itemId,
      expected_revision: 2,
      parent_id: parentResult.item.internal_id,
    });

    expect(reparented.status).toBe('applied');

    if (reparented.status !== 'applied') throw new Error('C14 reparent failed');
    const retry = await createLocalWorkItem(binding, createRequest);
    expect(retry.status).toBe('already_applied');

    if (retry.status !== 'already_applied') throw new Error('C14 completed create retry was not recognized');
    expect(retry.item).toMatchObject({
      internal_id: itemId,
      number: created.item.number,
      canonical_kind: 'bug',
      type_code: 'BUG',
      revision: 3,
      description: 'keep this body',
      provider_refs: { tracker: 'T-14' },
      parent_id: parentResult.item.internal_id,
      aliases: [created.item.key],
    });
    const byId = await resolveLocalWorkItem(binding, { uuid: itemId });
    expect(byId).toMatchObject({ internal_id: itemId, revision: 3, parent_id: parentResult.item.internal_id });
    const ready = await inspectLocalWorkItemStore(binding);
    expect(ready.status).toBe('ready');

    if (ready.status !== 'ready') throw new Error('C14 store is not ready');
    expect(ready.items).toHaveLength(2);
    expect(ready.items.find((item) => item.internal_id === itemId)).toMatchObject({
      revision: 3,
      parent_id: parentResult.item.internal_id,
    });
    expect(fixture.binding.access.listFiles('work/items', 'C14 record inventory')).toHaveLength(2);
  },
  { timeout_ms: 45_000, instrument: true },
);

localWorkItemTest(
  'native fences WorkItem drift during history index repair',
  async () => {
    const { root, binding } = await createLocalWorkItemFixture();
    const { access } = binding;
    const request = { operation_id: 'c29-create', type_code: 'TASK', title: 'Verified task' } as const;
    const created = await createLocalWorkItem(binding, request);

    if (created.status !== 'applied') throw new Error('C29 initial create failed');
    const successor = 'c29-reclassify';

    const changed = await reclassifyLocalWorkItem(binding, {
      operation_id: successor,
      internal_id: created.item.internal_id,
      expected_revision: 1,
      type_code: 'BUG',
    });

    if (changed.status !== 'applied') throw new Error('C29 reclassification failed');
    const recordPath = `work/items/${created.item.internal_id}.md`;
    const indexPath = 'work/index.md';
    const verified = access.readText(recordPath, 'C29 verified record');
    const indexBefore = access.readText(indexPath, 'C29 verified index');
    const successorPath = journalPath(successor);
    const journalBefore = access.readText(successorPath, 'C29 completed successor');
    const edited = verified.replace('title: Verified task', 'title: Modified task');
    expect(edited).not.toBe(verified);
    expect(Buffer.byteLength(edited)).toBe(Buffer.byteLength(verified));

    let editedDuringHistory = false;

    const duringHistory = observeFixtureRead(binding, (target) => {
      if (target !== successorPath || editedDuringHistory) return;

      if (access.readText(recordPath, 'C29 controlled edit preimage') !== verified)
        throw new Error('C29 controlled edit preimage changed');
      writeFileSync(path.resolve(root, recordPath), edited, { flag: 'r+' });
      editedDuringHistory = true;
    });

    const early = await createLocalWorkItem(duringHistory, request);
    const earlyRecord = access.readText(recordPath, 'C29 record after history edit');
    const earlyIndex = access.readText(indexPath, 'C29 index after history edit');
    await access.replaceAtomicAsync(recordPath, digest(edited), verified, 'C29 restore controlled record');
    const staleIndex = '# Index awaiting repair\n';
    await access.replaceAtomicAsync(indexPath, digest(earlyIndex), staleIndex, 'C29 prepare stale index');

    let editedAfterRepair = false;

    const afterRepair = withAccess(binding, {
      async replaceAtomicAsync(target, expectedHash, contents, label) {
        await access.replaceAtomicAsync(target, expectedHash, contents, label);

        if (target === indexPath && !editedAfterRepair) {
          await access.replaceAtomicAsync(recordPath, digest(verified), edited, 'C29 edit after index repair');
          editedAfterRepair = true;
        }
      },
    });

    const late = await createLocalWorkItem(afterRepair, request);

    expect({ early: early.status, late: late.status }).toEqual({
      early: 'needs_reconciliation',
      late: 'needs_reconciliation',
    });
    expect(editedDuringHistory).toBe(true);
    expect(earlyRecord).toBe(edited);
    expect(earlyIndex).toBe(indexBefore);
    expect(editedAfterRepair).toBe(true);
    expect(access.readText(indexPath, 'C29 index after real repair')).toBe(indexBefore);
    expect(access.readText(recordPath, 'C29 retained final edit')).toBe(edited);
    expect(access.readText(successorPath, 'C29 retained completed successor')).toBe(journalBefore);
  },
  { timeout_ms: 45_000, instrument: true },
);

localWorkItemTest(
  'native fences a relocated WorkItem journal before writes',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const { binding } = fixture;
    const { access } = binding;
    const request = { operation_id: 'c26:create', type_code: 'TASK', title: 'Record with history' } as const;
    const created = await createLocalWorkItem(binding, request);

    if (created.status !== 'applied') throw new Error('C26 initial create failed');
    const successor = 'c26:reclassify';

    const changed = await reclassifyLocalWorkItem(binding, {
      operation_id: successor,
      internal_id: created.item.internal_id,
      expected_revision: 1,
      type_code: 'BUG',
    });

    if (changed.status !== 'applied') throw new Error('C26 reclassification failed');
    const original = journalPath(successor);
    const relocated = journalPath('c26:relocated');
    const journal = access.readText(original, 'C26 successor journal');
    await rename(path.resolve(fixture.root, original), path.resolve(fixture.root, relocated));
    const counterBefore = access.readText(counterPath, 'C26 counter preimage');
    const indexBefore = access.readText('work/index.md', 'C26 index preimage');
    const recordPath = `work/items/${created.item.internal_id}.md`;
    const recordBefore = access.readText(recordPath, 'C26 record preimage');

    const refusal = { status: 'needs_reconciliation', reason: 'journal path differs from its operation id' };
    expect(await createLocalWorkItem(binding, request)).toMatchObject(refusal);
    expect(await inspectLocalWorkItemStore(binding)).toMatchObject(refusal);
    expect(
      await createLocalWorkItem(binding, {
        ...request,
        operation_id: 'c26:new',
      }),
    ).toMatchObject(refusal);
    expect(readIfPresent(access, original)).toBeNull();
    expect(readIfPresent(access, journalPath('c26:new'))).toBeNull();
    expect(access.readText(relocated, 'C26 retained relocated journal')).toBe(journal);
    expect(access.readText(counterPath, 'C26 unchanged counter')).toBe(counterBefore);
    expect(access.readText('work/index.md', 'C26 unchanged index')).toBe(indexBefore);
    expect(access.readText(recordPath, 'C26 unchanged record')).toBe(recordBefore);
  },
  { timeout_ms: 45_000, instrument: true },
);

localWorkItemTest(
  'native refuses inconsistent WorkItem journal status and phase',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const { access } = binding;
    const operation = 'c27-phase';
    const target = journalPath(operation);

    const stopped = withAccess(binding, {
      async writeExclusiveAtomicAsync(file, contents, label) {
        if (file.startsWith('work/items/')) throw new Error('C27 interruption before record write');
        await access.writeExclusiveAtomicAsync(file, contents, label);
      },
    });

    expect(
      await createLocalWorkItem(stopped, { operation_id: operation, type_code: 'TASK', title: 'Unpublished' }),
    ).toMatchObject({ status: 'needs_reconciliation' });
    const before = access.readText(target, 'C27 publishing journal');
    const journal = objectFromJson(before);
    expect(journal).toMatchObject({ status: 'pending', phase: 'publishing' });
    const id = journalItemId(access, operation);
    expectRecordAbsent(access, id);
    const counterBefore = access.readText(counterPath, 'C27 counter preimage');
    const corrupted = JSON.stringify({ ...journal, phase: 'published' }) + '\n';
    await access.replaceAtomicAsync(target, digest(before), corrupted, 'C27 controlled phase mismatch');

    expect(await resumeLocalWorkItemOperation(binding, operation)).toMatchObject({
      status: 'needs_reconciliation',
      reason: 'journal status differs from its publication phase',
    });
    expect(access.readText(target, 'C27 retained invalid journal')).toBe(corrupted);
    expect(access.readText(counterPath, 'C27 unchanged counter')).toBe(counterBefore);
    expect(readIfPresent(access, 'work/index.md')).toBeNull();
    expectRecordAbsent(access, id);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native refuses to republish a completed WorkItem mutation',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const { access } = binding;

    const created = await createLocalWorkItem(binding, {
      operation_id: 'c28-create',
      type_code: 'TASK',
      title: 'Record before reclassification',
    });

    if (created.status !== 'applied') throw new Error('C28 initial create failed');
    const recordPath = `work/items/${created.item.internal_id}.md`;
    const before = access.readText(recordPath, 'C28 original record');
    const operation = 'c28-reclassify';

    const changed = await reclassifyLocalWorkItem(binding, {
      operation_id: operation,
      internal_id: created.item.internal_id,
      expected_revision: 1,
      type_code: 'BUG',
    });

    if (changed.status !== 'applied') throw new Error('C28 reclassification failed');
    const after = access.readText(recordPath, 'C28 reclassified record');
    await access.replaceAtomicAsync(recordPath, digest(after), before, 'C28 controlled record rewind');
    const journal = access.readText(journalPath(operation), 'C28 completed journal');
    const index = access.readText('work/index.md', 'C28 index preimage');

    expect(await resumeLocalWorkItemOperation(binding, operation)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: operation,
      reason: 'completed record differs from its published postimage',
    });
    expect(access.readText(recordPath, 'C28 retained record')).toBe(before);
    expect(access.readText(journalPath(operation), 'C28 unchanged journal')).toBe(journal);
    expect(access.readText('work/index.md', 'C28 unchanged index')).toBe(index);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native refuses a rehashed mutation that changes unrelated record fields',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const { access } = binding;

    const created = await createLocalWorkItem(binding, {
      operation_id: 'c31-create',
      type_code: 'TASK',
      title: 'Record with a protected description',
      description: 'Original description',
    });

    if (created.status !== 'applied') throw new Error('C31 could not create the original WorkItem');
    const recordPath = `work/items/${created.item.internal_id}.md`;
    const before = access.readText(recordPath, 'C31 original record');
    const counter = access.readText(counterPath, 'C31 original counter');
    const index = access.readText('work/index.md', 'C31 original index');
    const operationId = 'c31-reclassify';
    const saved = journalPath(operationId);

    const stopped = withAccess(binding, {
      async replaceAtomicAsync(target, expectedHash, contents, label) {
        if (target === saved) throw new Error('C31 stop before publishing the mutation');
        await access.replaceAtomicAsync(target, expectedHash, contents, label);
      },
    });

    expect(
      await reclassifyLocalWorkItem(stopped, {
        operation_id: operationId,
        internal_id: created.item.internal_id,
        expected_revision: 1,
        type_code: 'BUG',
      }),
    ).toMatchObject({ status: 'needs_reconciliation', reason: 'replacement intent transition is uncertain' });

    const raw = access.readText(saved, 'C31 reserved journal');
    const journal = objectFromJson(raw);
    expect(journal).toMatchObject({ status: 'pending', phase: 'reserved', before_hash: digest(before) });

    if (typeof journal.record_text !== 'string') throw new Error('C31 reserved postimage is missing');
    const recordText = journal.record_text + '\nUnexpected description edit.';
    const recomputed = JSON.stringify({ ...journal, record_text: recordText, after_hash: digest(recordText) }) + '\n';
    await access.replaceAtomicAsync(saved, digest(raw), recomputed, 'C31 recomputed postimage digest');

    expect(await resumeLocalWorkItemOperation(binding, operationId)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: operationId,
      reason: 'journal postimage does not match its recorded request',
    });
    expect(access.readText(recordPath, 'C31 unchanged record')).toBe(before);
    expect(access.readText(counterPath, 'C31 unchanged counter')).toBe(counter);
    expect(access.readText('work/index.md', 'C31 unchanged index')).toBe(index);
    expect(access.readText(saved, 'C31 retained recomputed journal')).toBe(recomputed);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native fences WorkItem drift during mutation planning',
  async () => {
    const { root, binding } = await createLocalWorkItemFixture();
    const { access } = binding;

    const created = await createLocalWorkItem(binding, {
      operation_id: 'c30-create',
      type_code: 'TASK',
      title: 'Verified task',
    });

    if (created.status !== 'applied') throw new Error('C30 initial create failed');
    const recordPath = `work/items/${created.item.internal_id}.md`;
    const original = access.readText(recordPath, 'C30 mutation preimage');
    const originalIndex = access.readText('work/index.md', 'C30 index preimage');
    const originalCounter = access.readText(counterPath, 'C30 counter preimage');
    const edited = original.replace('title: Verified task', 'title: Modified task');
    expect(edited).not.toBe(original);
    expect(Buffer.byteLength(edited)).toBe(Buffer.byteLength(original));
    let editedDuringPlanning = false;

    const duringPlanning = observeFixtureRead(binding, (target) => {
      if (target !== counterPath || editedDuringPlanning) return;

      if (access.readText(recordPath, 'C30 controlled edit preimage') !== original)
        throw new Error('C30 controlled edit preimage changed');
      writeFileSync(path.resolve(root, recordPath), edited, { flag: 'r+' });
      editedDuringPlanning = true;
    });

    const operation = 'c30-reclassify';

    const request = {
      operation_id: operation,
      internal_id: created.item.internal_id,
      expected_revision: 1,
      type_code: 'BUG',
    } as const;

    const result = await reclassifyLocalWorkItem(duringPlanning, request);

    expect(editedDuringPlanning).toBe(true);
    expect(result).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: operation,
      reason: 'record changed during mutation planning',
    });
    expect(access.readText(recordPath, 'C30 retained edit')).toBe(edited);
    expect(access.readText('work/index.md', 'C30 unchanged index')).toBe(originalIndex);
    expect(access.readText(counterPath, 'C30 unchanged counter')).toBe(originalCounter);
    expect(readIfPresent(access, journalPath(operation))).toBeNull();

    expect(await reclassifyLocalWorkItem(binding, request)).toMatchObject({
      status: 'applied',
      item: { internal_id: created.item.internal_id, title: 'Modified task', type_code: 'BUG', revision: 2 },
    });
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native refuses to reserve a rewound counter for completed creates',
  async () => {
    const { binding } = await createLocalWorkItemFixture();

    const request: CreateLocalWorkItemRequest = {
      operation_id: 'c20-first-create',
      type_code: 'TASK',
      title: 'First item',
    };

    const later: CreateLocalWorkItemRequest = {
      operation_id: 'c20-second-create',
      type_code: 'TASK',
      title: 'Second item',
    };

    expect(await createLocalWorkItem(binding, request)).toMatchObject({ status: 'applied', item: { number: 1 } });
    expect(await createLocalWorkItem(binding, later)).toMatchObject({ status: 'applied', item: { number: 2 } });

    const access = binding.access;
    const counterBefore = access.readText(counterPath, 'C20 counter preimage');
    const firstJournal = access.readText(journalPath(request.operation_id), 'C20 first applied journal');
    const secondJournal = access.readText(journalPath(later.operation_id), 'C20 second applied journal');
    const rewound = JSON.stringify({ ...objectFromJson(counterBefore), next_number: 1 }) + '\n';
    await access.replaceAtomicAsync(counterPath, digest(counterBefore), rewound, 'C20 controlled counter rewind');

    expect(await createLocalWorkItem(binding, request)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'product counter is behind the recorded reservation',
    });
    expect(await resumeLocalWorkItemOperation(binding, later.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: later.operation_id,
      reason: 'product counter is behind the recorded reservation',
    });
    expect(access.readText(counterPath, 'C20 unchanged rewound counter')).toBe(rewound);
    expect(access.readText(journalPath(request.operation_id), 'C20 unchanged first journal')).toBe(firstJournal);
    expect(access.readText(journalPath(later.operation_id), 'C20 unchanged second journal')).toBe(secondJournal);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native refuses a changed reserved WorkItem postimage before writing',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const access = binding.access;

    const request: CreateLocalWorkItemRequest = {
      operation_id: 'c21-changed-postimage',
      type_code: 'TASK',
      title: 'Reserved record',
      description: 'Original body',
    };

    const interrupted = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        if (target === counterPath) throw new Error('counter reservation interruption');
        await access.writeExclusiveAtomicAsync(target, contents, label);
      },
    });

    expect(await createLocalWorkItem(interrupted, request)).toMatchObject({ status: 'needs_reconciliation' });
    const saved = journalPath(request.operation_id);
    const original = access.readText(saved, 'C21 reserved journal');
    const journal = objectFromJson(original);

    if (typeof journal.record_text !== 'string') throw new Error('C21 reserved record text is missing');
    expect(journal.phase).toBe('reserved');

    const changed =
      JSON.stringify({ ...journal, record_text: journal.record_text + '\nChanged persisted body.' }) + '\n';

    const item = journalItemId(access, request.operation_id);
    await access.replaceAtomicAsync(saved, digest(original), changed, 'C21 controlled postimage drift');
    const counter = readIfPresent(access, counterPath);
    const index = readIfPresent(access, 'work/index.md');

    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'journal record bytes differ from the recorded postimage',
    });
    expect(readIfPresent(access, counterPath)).toBe(counter);
    expect(readIfPresent(access, 'work/index.md')).toBe(index);
    expect(access.readText(saved, 'C21 unchanged journal')).toBe(changed);
    expectRecordAbsent(access, item);

    const recordText = journal.record_text + '\nChanged persisted body.';
    const recomputed = JSON.stringify({ ...journal, record_text: recordText, after_hash: digest(recordText) }) + '\n';
    await access.replaceAtomicAsync(saved, digest(changed), recomputed, 'C21 recomputed postimage digest');
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'journal postimage does not match its recorded request',
    });
    expect(readIfPresent(access, counterPath)).toBe(counter);
    expect(readIfPresent(access, 'work/index.md')).toBe(index);
    expect(access.readText(saved, 'C21 retained recomputed journal')).toBe(recomputed);
    expectRecordAbsent(access, item);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native resumes first create after owner and counter initialization interruptions',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const access = binding.access;

    const request: CreateLocalWorkItemRequest = {
      operation_id: 'c22-store-bootstrap',
      type_code: 'TASK',
      title: 'First WorkItem after interruption',
    };

    const interruptOwner = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        if (target === ownerPath) throw new Error('first owner publication interrupted');
        await access.writeExclusiveAtomicAsync(target, contents, label);
      },
    });

    const initial = await createLocalWorkItem(interruptOwner, request);
    expect(initial).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'first owner publication interrupted',
    });
    const saved = journalPath(request.operation_id);
    const journal = access.readText(saved, 'C22 durable initialization journal');
    const id = journalItemId(access, request.operation_id);
    expect(objectFromJson(journal)).toMatchObject({ phase: 'reserved', status: 'pending', initializes_store: true });
    expect(readIfPresent(access, ownerPath)).toBeNull();
    expect(readIfPresent(access, counterPath)).toBeNull();
    expectRecordAbsent(access, id);
    expect(await inspectLocalWorkItemStore(binding)).toMatchObject({ status: 'needs_reconciliation' });
    expect(await createLocalWorkItem(binding, { ...request, title: 'Different request' })).toMatchObject({
      status: 'rejected',
      reason: 'operation_id was reused with different input',
    });
    expect(readIfPresent(access, ownerPath)).toBeNull();

    const interruptCounter = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        if (target === counterPath) throw new Error('first counter publication interrupted');
        await access.writeExclusiveAtomicAsync(target, contents, label);
      },
    });

    expect(await resumeLocalWorkItemOperation(interruptCounter, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'first counter publication interrupted',
    });
    const owner = access.readText(ownerPath, 'C22 owner');
    expect(access.readText(saved, 'C22 retained initialization journal')).toBe(journal);
    expect(readIfPresent(access, counterPath)).toBeNull();
    expectRecordAbsent(access, id);

    const resumed = await resumeLocalWorkItemOperation(binding, request.operation_id);
    expect(resumed).toMatchObject({
      status: 'applied',
      item: { internal_id: id, number: 1, title: request.title },
    });
    expect(await createLocalWorkItem(binding, request)).toMatchObject({
      status: 'already_applied',
      item: { internal_id: id, number: 1 },
    });
    expect(access.readText(ownerPath, 'C22 unchanged owner')).toBe(owner);
    expect(objectFromJson(access.readText(counterPath, 'C22 counter'))).toMatchObject({ next_number: 2 });
    const applied = objectFromJson(access.readText(saved, 'C22 applied journal'));
    expect(applied).toMatchObject({ status: 'applied', phase: 'published' });
    expect(applied).not.toHaveProperty('initializes_store');
    expect(await inspectLocalWorkItemStore(binding)).toMatchObject({ status: 'ready', pending_operations: [] });
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native refuses store initialization without exact custody',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const access = binding.access;

    const request: CreateLocalWorkItemRequest = {
      operation_id: 'c23-bootstrap-custody',
      type_code: 'TASK',
      title: 'Preserve the store preimage',
    };

    const interruptCounter = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        if (target === counterPath) throw new Error('first counter publication interrupted');
        await access.writeExclusiveAtomicAsync(target, contents, label);
      },
    });

    expect(await createLocalWorkItem(interruptCounter, request)).toMatchObject({
      status: 'needs_reconciliation',
      reason: 'first counter publication interrupted',
    });
    const saved = journalPath(request.operation_id);
    const journal = access.readText(saved, 'C23 durable initialization journal');
    const id = journalItemId(access, request.operation_id);
    const owner = access.readText(ownerPath, 'C23 store owner preimage');
    const index = '# Foreign index\n';
    await access.writeExclusiveAtomicAsync('work/index.md', index, 'C23 foreign index');
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'store initialization conflicts with existing work item data',
    });
    expect(readIfPresent(access, counterPath)).toBeNull();
    expect(access.readText(saved, 'C23 unchanged marked journal')).toBe(journal);
    expectRecordAbsent(access, id);

    const older = objectFromJson(journal);
    delete older.initializes_store;
    const unproved = JSON.stringify(older) + '\n';
    await access.replaceAtomicAsync(saved, digest(journal), unproved, 'C23 journal without initialization proof');
    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'product counter is missing',
    });
    expect(readIfPresent(access, counterPath)).toBeNull();
    expect(access.readText('work/index.md', 'C23 unchanged index')).toBe(index);
    expect(access.readText(ownerPath, 'C23 unchanged owner')).toBe(owner);
    expect(access.readText(saved, 'C23 unchanged unproved journal')).toBe(unproved);
    expectRecordAbsent(access, id);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native verifies the newly persisted journal before reserving another number',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const access = binding.access;

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c24-first',
      type_code: 'TASK',
      title: 'Existing record',
    });

    if (first.status !== 'applied') throw new Error('C24 could not create the initial record');
    const existing = `work/items/${first.item.internal_id}.md`;
    const record = access.readText(existing, 'C24 existing record');
    const counter = access.readText(counterPath, 'C24 counter preimage');
    const index = access.readText('work/index.md', 'C24 index preimage');
    expect(objectFromJson(counter).next_number).toBe(2);

    const request: CreateLocalWorkItemRequest = {
      operation_id: 'c24-changed-journal',
      type_code: 'TASK',
      title: 'Next record',
    };

    const saved = journalPath(request.operation_id);
    let changed: string | undefined;

    const interrupted = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        if (target !== saved) return access.writeExclusiveAtomicAsync(target, contents, label);

        if (typeof contents !== 'string') throw new Error('C24 expected a text journal');
        const journal = objectFromJson(contents);

        if (typeof journal.record_text !== 'string') throw new Error('C24 expected record text');
        changed =
          JSON.stringify({ ...journal, record_text: journal.record_text + '\nChanged before readback.' }) + '\n';
        await access.writeExclusiveAtomicAsync(target, changed, label);
      },
    });

    expect(await createLocalWorkItem(interrupted, request)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'journal record bytes differ from the recorded postimage',
    });
    expect(access.readText(counterPath, 'C24 unchanged counter')).toBe(counter);
    expect(access.readText('work/index.md', 'C24 unchanged index')).toBe(index);
    expect(access.readText(existing, 'C24 unchanged record')).toBe(record);

    if (changed === undefined) throw new Error('C24 did not retain the changed journal');
    expect(access.readText(saved, 'C24 retained journal')).toBe(changed);
    expectRecordAbsent(access, journalItemId(access, request.operation_id));
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native refuses counter byte drift after persisting a new journal',
  async () => {
    const { binding } = await createLocalWorkItemFixture();
    const access = binding.access;

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c25-first',
      type_code: 'TASK',
      title: 'Existing record',
    });

    if (first.status !== 'applied') throw new Error('C25 could not create the initial record');
    const counter = access.readText(counterPath, 'C25 counter preimage');
    const index = access.readText('work/index.md', 'C25 index preimage');

    const request: CreateLocalWorkItemRequest = {
      operation_id: 'c25-counter-drift',
      type_code: 'TASK',
      title: 'Next record',
    };

    const saved = journalPath(request.operation_id);
    const drifted = `  ${counter}`;
    let writtenJournal: string | undefined;

    const interrupted = withAccess(binding, {
      async writeExclusiveAtomicAsync(target, contents, label) {
        await access.writeExclusiveAtomicAsync(target, contents, label);

        if (target !== saved) return;

        if (typeof contents !== 'string') throw new Error('C25 expected a text journal');
        writtenJournal = contents;
        await access.replaceAtomicAsync(counterPath, digest(counter), drifted, 'C25 controlled counter byte drift');
      },
    });

    expect(await createLocalWorkItem(interrupted, request)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'product counter changed before reservation',
    });
    expect(access.readText(counterPath, 'C25 retained counter')).toBe(drifted);
    expect(access.readText('work/index.md', 'C25 unchanged index')).toBe(index);

    if (writtenJournal === undefined) throw new Error('C25 did not save the reservation');
    expect(access.readText(saved, 'C25 retained journal')).toBe(writtenJournal);
    const reservation = objectFromJson(writtenJournal);

    if (typeof reservation.item_id !== 'string' || typeof reservation.record_text !== 'string')
      throw new Error('C25 reserved record witness is missing');
    expectRecordAbsent(access, reservation.item_id);

    const recordPath = `work/items/${reservation.item_id}.md`;
    const divergentRecord = reservation.record_text + '\nChanged published body.';
    await access.writeExclusiveAtomicAsync(recordPath, divergentRecord, 'C25 controlled record drift');

    expect(await resumeLocalWorkItemOperation(binding, request.operation_id)).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: request.operation_id,
      reason: 'record differs from its postimage without a verified applied-operation chain',
    });
    expect(access.readText(counterPath, 'C25 unchanged counter reservation')).toBe(drifted);
    expect(access.readText('work/index.md', 'C25 unchanged index after resume')).toBe(index);
    expect(access.readText(saved, 'C25 exact pending journal')).toBe(writtenJournal);
    expect(access.readText(recordPath, 'C25 unchanged conflicting record')).toBe(divergentRecord);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native transitions reordered and whitespace journal preimages',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let rewrittenRaw: string | undefined;
    let consumedExpectedHash: string | undefined;
    let journalWrites = 0;

    const binding = withAccess(fixture.binding, {
      writeExclusiveAtomicAsync: async (target, contents, label) => {
        if (target === journalPath('c15-create') && rewrittenRaw === undefined) {
          if (typeof contents !== 'string') throw new TypeError('C15 journal fixture requires text');
          journalWrites += 1;
          rewrittenRaw = reorderJson(contents);
          expect(rewrittenRaw).not.toBe(contents);
          await native.writeExclusiveAtomicAsync(target, rewrittenRaw, label);

          return;
        }

        await native.writeExclusiveAtomicAsync(target, contents, label);
      },
      replaceAtomicAsync: async (target, expectedHash, contents, label) => {
        if (target === journalPath('c15-create') && consumedExpectedHash === undefined)
          consumedExpectedHash = expectedHash;
        await native.replaceAtomicAsync(target, expectedHash, contents, label);
      },
    });

    const result = await createLocalWorkItem(binding, {
      operation_id: 'c15-create',
      type_code: 'TASK',
      title: 'Raw journal survives',
      description: 'actual captured preimage',
    });

    expect(result.status).toBe('applied');

    if (result.status !== 'applied') throw new Error('public create failed from reordered journal bytes');
    expect(journalWrites).toBe(1);
    expect(rewrittenRaw).toBeDefined();
    expect(consumedExpectedHash).toBe(digest(rewrittenRaw ?? ''));
    expect(result.item.description).toBe('actual captured preimage');
    const inspected = await inspectLocalWorkItemStore(binding);
    expect(inspected.status).toBe('ready');

    if (inspected.status !== 'ready') throw new Error('C15 final store is not ready');
    expect(inspected.pending_operations).toEqual([]);
    expect(await resolveLocalWorkItem(binding, { uuid: result.item.internal_id })).toMatchObject({
      internal_id: result.item.internal_id,
      number: 1,
    });
  },
  { timeout_ms: 15_000, instrument: true },
);

localWorkItemTest(
  'native refuses journal byte drift at CAS without overwrite',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let raced = false;
    let changedBytes: string | undefined;
    let raceError: unknown;

    const binding = withAccess(fixture.binding, {
      replaceAtomicAsync: async (target, expectedHash, contents, label) => {
        if (target === journalPath('c16-create') && !raced) {
          raced = true;
          const current = native.readText(target, 'C16 journal race capture');
          changedBytes = reorderJson(current);
          await native.replaceAtomicAsync(
            target,
            digest(current),
            changedBytes,
            'C16 deterministic native interleaving',
          );

          try {
            await native.replaceAtomicAsync(target, expectedHash, contents, label);
            throw new Error('stale journal CAS unexpectedly overwrote the interleaving');
          } catch (error) {
            if (error instanceof Error && error.message === 'stale journal CAS unexpectedly overwrote the interleaving')
              throw error;
            raceError = error;
            throw error;
          }
        }

        await native.replaceAtomicAsync(target, expectedHash, contents, label);
      },
    });

    const firstView = await inspectLocalWorkItemStore(fixture.binding);
    expect(firstView.status).toBe('absent');

    const result = await createLocalWorkItem(binding, {
      operation_id: 'c16-create',
      type_code: 'TASK',
      title: 'CAS race must remain fenced',
    });

    expect(raced).toBe(true);
    expect(raceError).toBeInstanceOf(Error);
    expect(result.status).toBe('needs_reconciliation');

    if (result.status !== 'needs_reconciliation') throw new Error('stale raw-journal CAS was not fenced');
    const id = journalItemId(native, 'c16-create');
    expect(changedBytes).toBeDefined();
    const persistedChangedBytes = changedBytes;

    if (persistedChangedBytes === undefined) throw new Error('controlled journal byte change was not captured');
    expect(native.readText(journalPath('c16-create'), 'C16 preserved changed journal')).toBe(persistedChangedBytes);
    expectRecordAbsent(native, id);
    expect(native.listFiles('work/items', 'C16 unchanged record inventory')).toEqual([]);
    const uncertain = await inspectLocalWorkItemStore(binding);
    expect(uncertain.status).toBe('needs_reconciliation');
    expect(await resolveLocalWorkItem(fixture.binding, { uuid: id })).toBeNull();
    expect(native.readText(journalPath('c16-create'), 'C16 final journal witness')).toBe(persistedChangedBytes);
  },
  { timeout_ms: 15_000, instrument: true },
);

localWorkItemTest(
  'native fences pending and ambiguous publication without replay',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let failBeforeRecord = true;

    const binding = withAccess(fixture.binding, {
      writeExclusiveAtomicAsync: async (target, contents, label) => {
        if (failBeforeRecord && target.startsWith('work/items/') && target.endsWith('.md')) {
          failBeforeRecord = false;
          throw new Error('controlled fault before native record publication');
        }

        await native.writeExclusiveAtomicAsync(target, contents, label);
      },
    });

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c17-original',
      type_code: 'TASK',
      title: 'Publishing intent stays fenced',
    });

    expect(failBeforeRecord).toBe(false);
    expect(first.status).toBe('needs_reconciliation');

    if (first.status !== 'needs_reconciliation') throw new Error('publication fault was not retained');
    const id = journalItemId(native, 'c17-original');
    const journalBefore = native.readText(journalPath('c17-original'), 'C17 publishing journal');
    const journal = objectFromJson(journalBefore);
    expect(journal.phase).toBe('publishing');
    expect(journal.status).toBe('pending');
    expectRecordAbsent(native, id);

    const blocked = await createLocalWorkItem(binding, {
      operation_id: 'c17-contender',
      type_code: 'BUG',
      title: 'Must not pass the pending operation',
    });

    expect(blocked.status).toBe('needs_reconciliation');

    if (blocked.status !== 'needs_reconciliation') throw new Error('later operation passed pending publication');
    expect(blocked.operation_id).toBe('c17-original');
    const inspection = await inspectLocalWorkItemStore(binding);
    expect(inspection.status).toBe('needs_reconciliation');
    const resumed = await resumeLocalWorkItemOperation(binding, 'c17-original');
    expect(resumed.status).toBe('needs_reconciliation');

    if (resumed.status !== 'needs_reconciliation') throw new Error('publishing intent was blindly replayed');
    expect(resumed.reason).toContain('must not be replayed');
    expectRecordAbsent(native, id);
    expect(native.listFiles('work/items', 'C17 unchanged record inventory')).toEqual([]);
    expect(native.fileExists(journalPath('c17-contender'), 'C17 contender journal witness')).toBe(false);

    const counterBefore = native.readText(counterPath, 'C17 counter preimage');
    const rewound = JSON.stringify({ ...objectFromJson(counterBefore), next_number: 1 }) + '\n';
    await native.replaceAtomicAsync(counterPath, digest(counterBefore), rewound, 'C17 controlled counter rewind');
    expect(await resumeLocalWorkItemOperation(binding, 'c17-original')).toMatchObject({
      status: 'needs_reconciliation',
      operation_id: 'c17-original',
      reason: 'product counter is behind the recorded reservation',
    });
    expect(native.readText(counterPath, 'C17 unchanged rewound counter')).toBe(rewound);
    expect(native.readText(journalPath('c17-original'), 'C17 unchanged publishing journal')).toBe(journalBefore);
    expectRecordAbsent(native, id);
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native retains post-effect lock-release uncertainty',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let loseReleaseAck = true;
    let journalBeforeReleaseFailure: string | undefined;
    let recordBeforeReleaseFailure: string | undefined;

    const binding = withAccess(fixture.binding, {
      withExclusiveLockAsync: async <T>(target: string, label: string, operation: () => Promise<T>) => {
        const result = await native.withExclusiveLockAsync(target, label, operation);

        if (loseReleaseAck && target === 'work/.local-work-item-store-lock') {
          journalBeforeReleaseFailure = native.readText(
            journalPath('c18-create'),
            'C18 applied journal before failure',
          );
          const itemId = objectFromJson(journalBeforeReleaseFailure).item_id;

          if (typeof itemId !== 'string') throw new Error('completed callback has no item identity');
          recordBeforeReleaseFailure = native.readText(`work/items/${itemId}.md`, 'C18 applied record before failure');
          loseReleaseAck = false;
          throw new Error('injected lost acknowledgment after real lock callback and release');
        }

        return result;
      },
    });

    const first = await createLocalWorkItem(binding, {
      operation_id: 'c18-create',
      type_code: 'TASK',
      title: 'Effects completed before release acknowledgment',
      description: 'completed effect',
    });

    expect(loseReleaseAck).toBe(false);
    expect(journalBeforeReleaseFailure).toBeDefined();
    expect(objectFromJson(journalBeforeReleaseFailure ?? '')).toMatchObject({ status: 'applied', phase: 'published' });
    expect(recordBeforeReleaseFailure).toContain('completed effect');
    expect(first.status).toBe('needs_reconciliation');

    if (first.status !== 'needs_reconciliation') throw new Error('post-effect acknowledgment loss was not retained');
    const id = journalItemId(native, 'c18-create');
    const inspection = await inspectLocalWorkItemStore(binding);
    expect(inspection.status).toBe('ready');

    if (inspection.status !== 'ready') throw new Error('completed effects are not inspectable');
    expect(inspection.pending_operations).toEqual([]);
    expect(inspection.items).toHaveLength(1);
    const resumed = await resumeLocalWorkItemOperation(binding, 'c18-create');
    expect(resumed.status).toBe('already_applied');

    if (resumed.status !== 'already_applied') throw new Error('resume did not bind the existing completed identity');
    expect(resumed.item).toMatchObject({ internal_id: id, number: 1, description: 'completed effect' });
    expect(native.listFiles('work/items', 'C18 record inventory')).toEqual([`${id}.md`]);
    expect(await resolveLocalWorkItem(binding, { uuid: id })).toMatchObject({ internal_id: id, number: 1 });
  },
  { timeout_ms: 30_000, instrument: true },
);

localWorkItemTest(
  'native retry digest ignores live capabilities and unrelated mappings',
  async () => {
    const fixture = await createLocalWorkItemFixture();
    const native = fixture.binding.access;
    let liveAccess = withAccess(fixture.binding, {}).access;
    let liveRepository = fixture.binding.repository;
    let liveProduct: ProductDefinition = structuredClone(fixture.binding.product);

    const binding: LocalWorkItemBinding = {
      get access() {
        return liveAccess;
      },
      get repository() {
        return liveRepository;
      },
      get product() {
        return liveProduct;
      },
    };

    let gateStarted: () => void = () => {};
    let releaseGate: () => void = () => {};

    const started = new Promise<void>((resolve) => {
      gateStarted = resolve;
    });

    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    let held = false;
    liveAccess = withAccess(fixture.binding, {
      withExclusiveLockAsync: async <T>(target: string, label: string, operation: () => Promise<T>) => {
        if (!held && target === 'work/.local-work-item-store-lock') {
          held = true;
          gateStarted();
          await gate;
        }

        return native.withExclusiveLockAsync(target, label, operation);
      },
    }).access;

    const request = {
      operation_id: 'c19-create',
      type_code: 'TASK',
      title: 'Captured request title',
      description: 'captured request body',
      provider_refs: { tracker: 'C-19' },
    } satisfies CreateLocalWorkItemRequest;

    const alternateAccess = Object.freeze({
      ...native,
      writeExclusiveAtomicAsync: async (_target: string, _contents: string | Uint8Array, _label: string) => {
        throw new Error('live replacement capability must not be used by captured operation');
      },
    });

    const creating = createLocalWorkItem(binding, Object.assign(request, { parent_id: undefined }));
    await started;
    request.title = 'mutated while awaiting lock';
    request.description = 'mutated body';
    request.provider_refs = { tracker: 'changed' };
    liveRepository = { ...fixture.binding.repository, prefix: 'ALT' };
    liveProduct = {
      ...fixture.binding.product,
      code_selectors: ['src/unrelated.ts'],
      documents: {
        ...fixture.binding.product.documents,
        index: 'docs/unrelated-wiki.md',
        research: 'research/unrelated',
      },
    };
    liveAccess = alternateAccess;
    releaseGate();
    const created = await creating;
    expect(created.status).toBe('applied');

    if (created.status !== 'applied') throw new Error('captured operation failed after caller inputs changed');
    const id = created.item.internal_id;
    expect(created.item).toMatchObject({
      title: 'Captured request title',
      description: 'captured request body',
      provider_refs: { tracker: 'C-19' },
      key: 'REPO-DEMO-TASK-1',
    });
    expect(native.listFiles('work/items', 'C19 record inventory')).toEqual([`${id}.md`]);

    request.title = 'Captured request title';
    request.description = 'captured request body';
    request.provider_refs = { tracker: 'C-19' };
    const journalBeforePrefixRefusal = native.readText(journalPath('c19-create'), 'C19 journal before owner refusal');
    const recordBeforePrefixRefusal = native.readText(`work/items/${id}.md`, 'C19 record before owner refusal');
    liveProduct = {
      ...fixture.binding.product,
      code_selectors: ['src/another-unrelated.ts'],
      documents: {
        ...fixture.binding.product.documents,
        index: 'docs/another-unrelated-wiki.md',
        research: 'research/another-unrelated',
      },
    };
    const ownerRefusal = await createLocalWorkItem(binding, request);
    expect(ownerRefusal.status).toBe('needs_reconciliation');

    if (ownerRefusal.status !== 'needs_reconciliation') throw new Error('owner prefix drift did not remain enforced');
    expect(native.readText(journalPath('c19-create'), 'C19 unchanged journal')).toBe(journalBeforePrefixRefusal);
    expect(native.readText(`work/items/${id}.md`, 'C19 unchanged record')).toBe(recordBeforePrefixRefusal);

    liveRepository = fixture.binding.repository;
    liveProduct = {
      ...liveProduct,
      work_items: {
        ...liveProduct.work_items,
        hierarchy: { mode: 'custom', allowed_children: { PBI: ['BUG'], BUG: [], TASK: [] } },
      },
    };
    const policyRefusal = await createLocalWorkItem(binding, request);
    expect(policyRefusal.status).toBe('needs_reconciliation');

    if (policyRefusal.status !== 'needs_reconciliation') throw new Error('policy digest drift was not enforced');
    expect(native.readText(journalPath('c19-create'), 'C19 journal after policy refusal')).toBe(
      journalBeforePrefixRefusal,
    );
    expect(native.readText(`work/items/${id}.md`, 'C19 record after policy refusal')).toBe(recordBeforePrefixRefusal);

    liveProduct = {
      ...liveProduct,
      work_items: {
        ...liveProduct.work_items,
        hierarchy: fixture.binding.product.work_items.hierarchy,
      },
    };
    const retryWithChangedCapability = await createLocalWorkItem(binding, request);
    expect(retryWithChangedCapability.status).toBe('already_applied');

    if (retryWithChangedCapability.status !== 'already_applied')
      throw new Error('capability-only change altered retry digest');
    expect(retryWithChangedCapability.item).toMatchObject({
      internal_id: id,
      number: 1,
      title: 'Captured request title',
    });
    expect(native.listFiles('work/items', 'C19 post-retry inventory')).toEqual([`${id}.md`]);
    expect(await inspectLocalWorkItemStore(fixture.binding)).toMatchObject({ status: 'ready', pending_operations: [] });
    expect(await resolveLocalWorkItem(fixture.binding, { uuid: id })).toMatchObject({ internal_id: id, number: 1 });
  },
  { timeout_ms: 30_000, instrument: true },
);
