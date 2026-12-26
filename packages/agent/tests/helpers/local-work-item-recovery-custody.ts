import { expect } from 'bun:test';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  resolveLocalWorkItem,
  resumeLocalWorkItemOperation,
  type CreateLocalWorkItemRequest,
} from '../../src/work-items/store.js';
import { createLocalWorkItemFixture } from './local-work-item-fixture.js';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  counterPath,
  ownerPath,
  journalPath,
  digest,
  objectFromJson,
  reorderJson,
  journalItemId,
  readIfPresent,
  expectRecordAbsent,
  withAccess,
  expectStatus,
  taskRequest,
} from './local-work-item-recovery-fixture.ts';

export async function initialize() {
  const { binding } = await createLocalWorkItemFixture();
  const access = binding.access;

  const request: CreateLocalWorkItemRequest = taskRequest('c22-store-bootstrap', 'First WorkItem after interruption');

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
}

export async function exactCustody() {
  const { binding } = await createLocalWorkItemFixture();
  const access = binding.access;

  const request: CreateLocalWorkItemRequest = taskRequest('c23-bootstrap-custody', 'Preserve the store preimage');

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
}

export async function persistedJournal() {
  const { binding } = await createLocalWorkItemFixture();
  const access = binding.access;

  const first = await createLocalWorkItem(binding, taskRequest('c24-first', 'Existing record'));

  if (first.status !== 'applied') throw new Error('C24 could not create the initial record');
  const existing = `work/items/${first.item.internal_id}.md`;
  const record = access.readText(existing, 'C24 existing record');
  const counter = access.readText(counterPath, 'C24 counter preimage');
  const index = access.readText('work/index.md', 'C24 index preimage');
  expect(objectFromJson(counter).next_number).toBe(2);

  const request: CreateLocalWorkItemRequest = taskRequest('c24-changed-journal', 'Next record');

  const saved = journalPath(request.operation_id);
  let changed: string | undefined;

  const interrupted = withAccess(binding, {
    async writeExclusiveAtomicAsync(target, contents, label) {
      if (target !== saved) return access.writeExclusiveAtomicAsync(target, contents, label);

      if (!isStringValue(contents)) throw new Error('C24 expected a text journal');
      const journal = objectFromJson(contents);

      if (!isStringValue(journal.record_text)) throw new Error('C24 expected record text');
      changed = JSON.stringify({ ...journal, record_text: journal.record_text + '\nChanged before readback.' }) + '\n';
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
}

export async function counterDrift() {
  const { binding } = await createLocalWorkItemFixture();
  const access = binding.access;

  const first = await createLocalWorkItem(binding, taskRequest('c25-first', 'Existing record'));

  if (first.status !== 'applied') throw new Error('C25 could not create the initial record');
  const counter = access.readText(counterPath, 'C25 counter preimage');
  const index = access.readText('work/index.md', 'C25 index preimage');

  const request: CreateLocalWorkItemRequest = taskRequest('c25-counter-drift', 'Next record');

  const saved = journalPath(request.operation_id);
  const drifted = `  ${counter}`;
  let writtenJournal: string | undefined;

  const interrupted = withAccess(binding, {
    async writeExclusiveAtomicAsync(target, contents, label) {
      await access.writeExclusiveAtomicAsync(target, contents, label);

      if (target !== saved) return;

      if (!isStringValue(contents)) throw new Error('C25 expected a text journal');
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

  if (!isStringValue(reservation.item_id) || !isStringValue(reservation.record_text))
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
}

export async function reorderedJournal() {
  const fixture = await createLocalWorkItemFixture();
  const native = fixture.binding.access;
  let rewrittenRaw: string | undefined;
  let consumedExpectedHash: string | undefined;
  let journalWrites = 0;

  const binding = withAccess(fixture.binding, {
    writeExclusiveAtomicAsync: async (target, contents, label) => {
      if (target === journalPath('c15-create') && rewrittenRaw === undefined) {
        if (!isStringValue(contents)) throw new TypeError('C15 journal fixture requires text');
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

  expectStatus(result, 'applied');
  expect(journalWrites).toBe(1);
  expect(rewrittenRaw).toBeDefined();
  expect(consumedExpectedHash).toBe(digest(rewrittenRaw ?? ''));
  expect(result.item.description).toBe('actual captured preimage');
  const inspected = await inspectLocalWorkItemStore(binding);
  expectStatus(inspected, 'ready');
  expect(inspected.pending_operations).toEqual([]);
  expect(await resolveLocalWorkItem(binding, { uuid: result.item.internal_id })).toMatchObject({
    internal_id: result.item.internal_id,
    number: 1,
  });
}
