import { expect } from 'bun:test';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  resolveLocalWorkItem,
  resumeLocalWorkItemOperation,
} from '../../src/work-items/store.js';
import { createLocalWorkItemFixture } from './local-work-item-fixture.js';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  counterPath,
  journalPath,
  digest,
  objectFromJson,
  journalItemId,
  expectRecordAbsent,
  withAccess,
  observeFixtureRead,
  ownerDriftedBinding,
  expectStatus,
} from './local-work-item-recovery-fixture.ts';

export async function afterReservation() {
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
  expectStatus(first, 'needs_reconciliation');
  const id = journalItemId(native, 'c10-create');
  const reservedCounter = native.readText(counterPath, 'C10 counter witness');
  expect(objectFromJson(reservedCounter).next_number).toBe(2);
  expectRecordAbsent(native, id);
  const pending = await inspectLocalWorkItemStore(binding);
  expectStatus(pending, 'needs_reconciliation');
  expect(pending.reason).toContain('derived index');
  const resumed = await resumeLocalWorkItemOperation(binding, 'c10-create');
  expectStatus(resumed, 'applied');
  expect(resumed.item).toMatchObject({ internal_id: id, number: 1, description: 'persisted journal body' });

  const retry = await createLocalWorkItem(binding, {
    operation_id: 'c10-create',
    type_code: 'TASK',
    title: 'Recover after reservation',
    description: 'persisted journal body',
  });

  expectStatus(retry, 'already_applied');
  expect(retry.item.internal_id).toBe(id);
  expect(retry.item.number).toBe(1);
  expect(native.listFiles('work/items', 'C10 record inventory')).toHaveLength(1);
}

export async function afterRecord() {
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
  expectStatus(first, 'needs_reconciliation');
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
  expectStatus(inspected, 'ready');
  expect(inspected.pending_operations).toEqual([]);
  expect(inspected.items).toHaveLength(1);

  const retry = await createLocalWorkItem(binding, {
    operation_id: 'c11-create',
    type_code: 'TASK',
    title: 'Recover published record',
    description: 'published body',
  });

  expectStatus(retry, 'already_applied');
  expect(retry.item).toMatchObject({ internal_id: id, number: 1, description: 'published body' });
  expect(native.listFiles('work/items', 'C11 record inventory')).toEqual([`${id}.md`]);
}

export async function afterIndex() {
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
  expectStatus(first, 'needs_reconciliation');
  const id = journalItemId(native, 'c12-create');
  const actualIndex = native.readText('work/index.md', 'C12 derived index witness');
  expect(actualIndex).toContain(`items/${id}.md`);
  expect(native.listFiles('work/items', 'C12 record inventory')).toEqual([`${id}.md`]);
  const resumed = await resumeLocalWorkItemOperation(binding, 'c12-create');
  expectStatus(resumed, 'applied');
  expect(resumed.item).toMatchObject({ internal_id: id, number: 1, description: 'index body' });
  const ready = await inspectLocalWorkItemStore(binding);
  expectStatus(ready, 'ready');
  expect(ready.pending_operations).toEqual([]);
  expect(ready.items).toHaveLength(1);
  expect(native.readText('work/index.md', 'C12 final index witness')).toBe(actualIndex);

  const retry = await createLocalWorkItem(binding, {
    operation_id: 'c12-create',
    type_code: 'TASK',
    title: 'Recover published index',
    description: 'index body',
  });

  expectStatus(retry, 'already_applied');
  expect(retry.item).toMatchObject({ internal_id: id, number: 1 });
}

export async function recordDrift() {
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

  if (!isStringValue(journal.item_id)) throw new Error('Missing pending WorkItem identity');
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
}

export async function verifyIndex() {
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
}
