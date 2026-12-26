import { type ProductDefinition } from '../../src/config/product-model.js';
import { writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { expect } from 'bun:test';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  reclassifyLocalWorkItem,
  reparentLocalWorkItem,
  resolveLocalWorkItem,
  resumeLocalWorkItemOperation,
  type CreateLocalWorkItemRequest,
  type LocalWorkItemBinding,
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
  observeFixtureRead,
  ownerDriftedBinding,
  expectStatus,
} from './local-work-item-recovery-fixture.ts';
import path from 'node:path';

export async function missingPeer() {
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
}

export async function disappearingPeer() {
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
}

export async function policyDrift() {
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

  expectStatus(first, 'needs_reconciliation');
  const id = journalItemId(native, 'c13-create');
  const journalBefore = native.readText(journalPath('c13-create'), 'C13 retained journal');
  const recordText = objectFromJson(journalBefore).record_text;
  const counterBefore = native.readText(counterPath, 'C13 retained counter');
  expect(recordText).toBeTypeOf('string');
  expectRecordAbsent(native, id);
  const initial = await inspectLocalWorkItemStore(binding);
  expectStatus(initial, 'needs_reconciliation');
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
  expectStatus(policyRefusal, 'needs_reconciliation');
  expect(policyRefusal.reason).toContain('hierarchy policy or enabled types changed');
  const policyView = await inspectLocalWorkItemStore(policyBinding);
  expectStatus(policyView, 'needs_reconciliation');
  expect(policyView.reason).toContain('derived index');

  const ownerBefore = native.readText(ownerPath, 'C13 owner preimage');
  const ownerAfter = reorderJson(ownerBefore.replace('"repository_prefix":"REPO"', '"repository_prefix":"ALT"'));
  await native.replaceAtomicAsync(ownerPath, digest(ownerBefore), ownerAfter, 'C13 controlled owner drift');
  const driftBinding = ownerDriftedBinding(binding);
  const ownerRefusal = await resumeLocalWorkItemOperation(driftBinding, 'c13-create');
  expectStatus(ownerRefusal, 'needs_reconciliation');
  const staleOwnerRefusal = await resumeLocalWorkItemOperation(binding, 'c13-create');
  expectStatus(staleOwnerRefusal, 'needs_reconciliation');
  expect(staleOwnerRefusal.reason).toContain('store owner or prefixes drifted');
  const ownerView = await inspectLocalWorkItemStore(driftBinding);
  expect(ownerView.status).toBe('needs_reconciliation');
  expect(native.readText(ownerPath, 'C13 preserved drifted owner')).toBe(ownerAfter);
  expect(native.readText(journalPath('c13-create'), 'C13 preserved journal')).toBe(journalBefore);
  expect(native.readText(counterPath, 'C13 preserved counter')).toBe(counterBefore);
  expectRecordAbsent(native, id);

  if (!isStringValue(recordText)) throw new Error('persisted body witness is missing');
  expect(recordText).toContain('preserved pending body');
}

export async function completedRetry() {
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
  expectStatus(created, 'applied');
  const itemId = created.item.internal_id;

  const parentResult = await createLocalWorkItem(binding, {
    operation_id: 'c14-create-parent',
    type_code: 'PBI',
    title: 'Later parent',
  });

  expectStatus(parentResult, 'applied');

  const classified = await reclassifyLocalWorkItem(binding, {
    operation_id: 'c14-reclassify',
    internal_id: itemId,
    expected_revision: 1,
    type_code: 'BUG',
  });

  expectStatus(classified, 'applied');

  const reparented = await reparentLocalWorkItem(binding, {
    operation_id: 'c14-reparent',
    internal_id: itemId,
    expected_revision: 2,
    parent_id: parentResult.item.internal_id,
  });

  expectStatus(reparented, 'applied');
  const retry = await createLocalWorkItem(binding, createRequest);
  expectStatus(retry, 'already_applied');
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
  expectStatus(ready, 'ready');
  expect(ready.items).toHaveLength(2);
  expect(ready.items.find((item) => item.internal_id === itemId)).toMatchObject({
    revision: 3,
    parent_id: parentResult.item.internal_id,
  });
  expect(fixture.binding.access.listFiles('work/items', 'C14 record inventory')).toHaveLength(2);
}

export async function historyDrift() {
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
}

export async function relocatedJournal() {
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
}
