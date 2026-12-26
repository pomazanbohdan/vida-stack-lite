import { writeFileSync } from 'node:fs';
import { expect } from 'bun:test';
import {
  createLocalWorkItem,
  reclassifyLocalWorkItem,
  resumeLocalWorkItemOperation,
  type CreateLocalWorkItemRequest,
} from '../../src/work-items/store.js';
import { createLocalWorkItemFixture } from './local-work-item-fixture.js';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  counterPath,
  journalPath,
  digest,
  objectFromJson,
  journalItemId,
  readIfPresent,
  expectRecordAbsent,
  withAccess,
  observeFixtureRead,
  taskRequest,
} from './local-work-item-recovery-fixture.ts';
import path from 'node:path';

export async function inconsistentPhase() {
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
}

export async function republish() {
  const { binding } = await createLocalWorkItemFixture();
  const { access } = binding;

  const created = await createLocalWorkItem(binding, taskRequest('c28-create', 'Record before reclassification'));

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
}

export async function rehashedMutation() {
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

  if (!isStringValue(journal.record_text)) throw new Error('C31 reserved postimage is missing');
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
}

export async function planningDrift() {
  const { root, binding } = await createLocalWorkItemFixture();
  const { access } = binding;

  const created = await createLocalWorkItem(binding, taskRequest('c30-create', 'Verified task'));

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
}

export async function rewoundCounter() {
  const { binding } = await createLocalWorkItemFixture();

  const request: CreateLocalWorkItemRequest = taskRequest('c20-first-create', 'First item');

  const later: CreateLocalWorkItemRequest = taskRequest('c20-second-create', 'Second item');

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
}

export async function changedPostimage() {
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

  if (!isStringValue(journal.record_text)) throw new Error('C21 reserved record text is missing');
  expect(journal.phase).toBe('reserved');

  const changed = JSON.stringify({ ...journal, record_text: journal.record_text + '\nChanged persisted body.' }) + '\n';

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
}
