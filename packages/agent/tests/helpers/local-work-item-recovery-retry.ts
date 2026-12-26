import { type ProductDefinition } from '../../src/config/product-model.js';
import { expect } from 'bun:test';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  resolveLocalWorkItem,
  resumeLocalWorkItemOperation,
  type CreateLocalWorkItemRequest,
  type LocalWorkItemBinding,
} from '../../src/work-items/store.js';
import { createLocalWorkItemFixture } from './local-work-item-fixture.js';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  counterPath,
  journalPath,
  digest,
  objectFromJson,
  reorderJson,
  journalItemId,
  expectRecordAbsent,
  withAccess,
  expectStatus,
  taskRequest,
} from './local-work-item-recovery-fixture.ts';

export async function casDrift() {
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
        await native.replaceAtomicAsync(target, digest(current), changedBytes, 'C16 deterministic native interleaving');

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

  const result = await createLocalWorkItem(binding, taskRequest('c16-create', 'CAS race must remain fenced'));

  expect(raced).toBe(true);
  expect(raceError).toBeInstanceOf(Error);
  expectStatus(result, 'needs_reconciliation');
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
}

export async function ambiguousPublication() {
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

  const first = await createLocalWorkItem(binding, taskRequest('c17-original', 'Publishing intent stays fenced'));

  expect(failBeforeRecord).toBe(false);
  expectStatus(first, 'needs_reconciliation');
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

  expectStatus(blocked, 'needs_reconciliation');
  expect(blocked.operation_id).toBe('c17-original');
  const inspection = await inspectLocalWorkItemStore(binding);
  expect(inspection.status).toBe('needs_reconciliation');
  const resumed = await resumeLocalWorkItemOperation(binding, 'c17-original');
  expectStatus(resumed, 'needs_reconciliation');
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
}

export async function lockRelease() {
  const fixture = await createLocalWorkItemFixture();
  const native = fixture.binding.access;
  let loseReleaseAck = true;
  let journalBeforeReleaseFailure: string | undefined;
  let recordBeforeReleaseFailure: string | undefined;

  const binding = withAccess(fixture.binding, {
    withExclusiveLockAsync: async <T>(target: string, label: string, operation: () => Promise<T>) => {
      const result = await native.withExclusiveLockAsync(target, label, operation);

      if (loseReleaseAck && target === 'work/.local-work-item-store-lock') {
        journalBeforeReleaseFailure = native.readText(journalPath('c18-create'), 'C18 applied journal before failure');
        const itemId = objectFromJson(journalBeforeReleaseFailure).item_id;

        if (!isStringValue(itemId)) throw new Error('completed callback has no item identity');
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
  expectStatus(first, 'needs_reconciliation');
  const id = journalItemId(native, 'c18-create');
  const inspection = await inspectLocalWorkItemStore(binding);
  expectStatus(inspection, 'ready');
  expect(inspection.pending_operations).toEqual([]);
  expect(inspection.items).toHaveLength(1);
  const resumed = await resumeLocalWorkItemOperation(binding, 'c18-create');
  expectStatus(resumed, 'already_applied');
  expect(resumed.item).toMatchObject({ internal_id: id, number: 1, description: 'completed effect' });
  expect(native.listFiles('work/items', 'C18 record inventory')).toEqual([`${id}.md`]);
  expect(await resolveLocalWorkItem(binding, { uuid: id })).toMatchObject({ internal_id: id, number: 1 });
}

export async function retryDigest() {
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

  const { promise: started, resolve: gateStarted } = Promise.withResolvers<void>();
  const { promise: gate, resolve: releaseGate } = Promise.withResolvers<void>();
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
  expectStatus(created, 'applied');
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
  expectStatus(ownerRefusal, 'needs_reconciliation');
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
  expectStatus(policyRefusal, 'needs_reconciliation');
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
  expectStatus(retryWithChangedCapability, 'already_applied');
  expect(retryWithChangedCapability.item).toMatchObject({
    internal_id: id,
    number: 1,
    title: 'Captured request title',
  });
  expect(native.listFiles('work/items', 'C19 post-retry inventory')).toEqual([`${id}.md`]);
  expect(await inspectLocalWorkItemStore(fixture.binding)).toMatchObject({ status: 'ready', pending_operations: [] });
  expect(await resolveLocalWorkItem(fixture.binding, { uuid: id })).toMatchObject({ internal_id: id, number: 1 });
}
