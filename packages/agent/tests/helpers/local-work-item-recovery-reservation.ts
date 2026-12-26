import { rename } from 'node:fs/promises';
import { expect } from 'bun:test';
import { stringify as stringifyYaml } from 'yaml';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  resumeLocalWorkItemOperation,
} from '../../src/work-items/store.js';
import { createLocalWorkItemFixture } from './local-work-item-fixture.js';
import {
  counterPath,
  ownerPath,
  journalPath,
  digest,
  objectFromJson,
  journalItemId,
  readIfPresent,
  expectRecordAbsent,
  withAccess,
  expectStatus,
  taskRequest,
} from './local-work-item-recovery-fixture.ts';
import path from 'node:path';

export async function conflictingJournals() {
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
}

export async function staleConfig() {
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
}

export async function beforeReservation() {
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
  expectStatus(first, 'needs_reconciliation');
  const id = journalItemId(native, 'c9-create');
  const journalBefore = native.readText(journalPath('c9-create'), 'C9 journal witness');
  const journal = objectFromJson(journalBefore);
  expect(journal.phase).toBe('reserved');
  expect(journal.status).toBe('pending');
  expect(readIfPresent(native, counterPath)).toBeNull();
  expectRecordAbsent(native, id);
  const pending = await inspectLocalWorkItemStore(binding);
  expectStatus(pending, 'needs_reconciliation');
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
  expectStatus(resumed, 'applied');
  expect(resumed.item.internal_id).toBe(id);
  expect(resumed.item.number).toBe(1);
  expect(resumed.item.description).toBe('body survives');
  const ready = await inspectLocalWorkItemStore(binding);
  expectStatus(ready, 'ready');
  expect(ready.pending_operations).toEqual([]);

  const retry = await createLocalWorkItem(binding, {
    operation_id: 'c9-create',
    type_code: 'TASK',
    title: 'Recover before reservation',
    description: 'body survives',
  });

  expectStatus(retry, 'already_applied');
  expect(retry.item).toMatchObject({ internal_id: id, number: 1, description: 'body survives' });
  expect(native.listFiles('work/items', 'C9 record inventory')).toHaveLength(1);
}

export async function occupiedNumber() {
  const fixture = await createLocalWorkItemFixture();
  const native = fixture.binding.access;

  const first = await createLocalWorkItem(fixture.binding, taskRequest('reserved-number-first', 'Existing item'));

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
}

export async function missingHistory() {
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
}

export async function missingCreationJournal() {
  const { root, binding } = await createLocalWorkItemFixture();
  const { access } = binding;

  const first = await createLocalWorkItem(binding, taskRequest('earlier-create', 'Previously created item'));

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
}
