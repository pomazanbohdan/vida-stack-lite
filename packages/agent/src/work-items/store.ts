import { randomUUID } from 'node:crypto';
import { WORK_ITEM_TYPES, getWorkItemType, type WorkItemCode, type WorkItemKind } from './catalog.js';
import { formatWorkItemKey } from './key.js';
import {
  productModelSchema,
  validateProductHierarchy,
  type ProductDefinition,
  type ProductModelDefinition,
} from '../config/product-model.js';
import {
  readRepositoryTextImage,
  SafeRepositoryLockContentionError,
  type SafeRepositoryAccess,
} from '../config/safe-repository-access.js';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { isObjectValue } from '../contracts/predicate-primitives.js';
import { sha256Hex as hash } from '../contracts/check-primitives.js';

const workItemCodeSchema = z.enum(WORK_ITEM_TYPES.map((item) => item.code));

const counterSchema = z.strictObject({
  schema: z.literal('LocalWorkItemCounter/v1'),
  owner_digest: z.string(),
  next_number: z.number().int().positive().safe(),
});

const recordSchema = z.strictObject({
  type: z.literal('Work Item'),
  schema: z.literal('LocalWorkItem/v1'),
  version: z.literal(1),
  internal_id: z.string().uuid(),
  repository_id: z.string().min(1),
  project_id: z.string().min(1),
  number: z.number().int().positive().safe(),
  canonical_kind: z.enum(WORK_ITEM_TYPES.map((item) => item.kind)),
  type_code: workItemCodeSchema,
  key: z.string().min(1),
  aliases: z
    .array(z.string().min(1))
    .refine((values) => new Set(values).size === values.length, 'aliases must be unique'),
  parent_id: z.string().uuid().nullable(),
  revision: z.number().int().positive().safe(),
  title: z.string().min(1),
  provider_refs: z.record(z.string(), z.string()),
});

const operationIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const createRequestSchema = z.strictObject({
  operation_id: operationIdSchema,
  type_code: workItemCodeSchema,
  title: z
    .string()
    .min(1)
    .refine((value) => value.trim().length > 0, 'title must not be empty'),
  description: z.string().optional(),
  parent_id: z.string().uuid().nullable().optional(),
  provider_refs: z.record(z.string(), z.string()).optional(),
});

const reclassifyRequestSchema = z.strictObject({
  operation_id: operationIdSchema,
  internal_id: z.string().uuid(),
  expected_revision: z.number().int().positive().safe(),
  type_code: workItemCodeSchema,
});

const reparentRequestSchema = z.strictObject({
  operation_id: operationIdSchema,
  internal_id: z.string().uuid(),
  expected_revision: z.number().int().positive().safe(),
  parent_id: z.string().uuid().nullable(),
});

const ownerSchema = z.strictObject({
  schema: z.literal('LocalWorkItemStore/v1'),
  repository_id: z.string(),
  repository_prefix: z.string(),
  project_id: z.string(),
  project_prefix: z.string(),
  storage_root: z.string(),
});

const journalSchema = z.strictObject({
  schema: z.literal('LocalWorkItemOperation/v1'),
  operation_id: z.string(),
  operation: z.enum(['create', 'reclassify', 'reparent']),
  request_digest: z.string(),
  request: z.union([createRequestSchema, reclassifyRequestSchema, reparentRequestSchema]),
  owner_digest: z.string(),
  policy_digest: z.string(),
  initializes_store: z.literal(true).optional(),
  status: z.enum(['pending', 'applied']),
  phase: z.enum(['reserved', 'publishing', 'published']),
  item_id: z.string().uuid(),
  before_hash: z.string().nullable(),
  after_hash: z.string(),
  record_text: z.string(),
});

export type LocalWorkItemRecord = z.infer<typeof recordSchema> & { readonly description: string };

export interface LocalWorkItemBinding {
  readonly access: SafeRepositoryAccess;
  readonly repository: ProductModelDefinition['repository'];
  readonly product: ProductDefinition;
  readonly verifyConfiguration?: () => void;
}

export interface CreateLocalWorkItemRequest {
  readonly operation_id: string;
  readonly type_code: WorkItemCode;
  readonly title: string;
  readonly description?: string;
  readonly parent_id?: string | null;
  readonly provider_refs?: Readonly<Record<string, string>>;
}

export interface ReclassifyLocalWorkItemRequest {
  readonly operation_id: string;
  readonly internal_id: string;
  readonly expected_revision: number;
  readonly type_code: WorkItemCode;
}

export interface ReparentLocalWorkItemRequest {
  readonly operation_id: string;
  readonly internal_id: string;
  readonly expected_revision: number;
  readonly parent_id: string | null;
}

export type LocalWorkItemRequest =
  | CreateLocalWorkItemRequest
  | ReclassifyLocalWorkItemRequest
  | ReparentLocalWorkItemRequest;

type WorkItemMutationRequest = ReclassifyLocalWorkItemRequest | ReparentLocalWorkItemRequest;

export type LocalWorkItemOutcome<T = LocalWorkItemRecord> =
  | { readonly status: 'applied' | 'already_applied'; readonly item: T }
  | { readonly status: 'rejected'; readonly reason: string }
  | { readonly status: 'busy'; readonly operation_id?: string }
  | { readonly status: 'needs_reconciliation'; readonly operation_id: string; readonly reason: string };

export type LocalWorkItemReference = { readonly uuid: string } | { readonly key: string } | { readonly alias: string };

export type LocalWorkItemInspection =
  | { readonly status: 'absent' }
  | {
      readonly status: 'ready';
      readonly items: readonly LocalWorkItemRecord[];
      readonly pending_operations: readonly string[];
    }
  | { readonly status: 'needs_reconciliation'; readonly reason: string; readonly operation_id?: string };

type Owner = z.infer<typeof ownerSchema>;

interface Journal {
  schema: 'LocalWorkItemOperation/v1';
  operation_id: string;
  operation: 'create' | 'reclassify' | 'reparent';
  request_digest: string;
  request: LocalWorkItemRequest;
  policy_digest: string;
  owner_digest: string;
  initializes_store?: true | undefined;
  status: 'pending' | 'applied';
  phase: 'reserved' | 'publishing' | 'published';
  item_id: string;
  before_hash: string | null;
  after_hash: string;
  record_text: string;
}

type CompletedCreates = ReadonlyMap<string, string>;

interface PreparedJournal {
  journal: Journal;
  raw: string;
  counterRaw: string | null;
  completedCreates: CompletedCreates;
  item: LocalWorkItemRecord;
}

const join = (...parts: string[]): string =>
  parts
    .filter((part) => part !== '.')
    .join('/')
    .replace(/\/+/g, '/') || '.';

const json = (value: unknown): string => JSON.stringify(value);
const emptyOperationHistory = 'owned store has no work item operation journals';
const missingCreationJournal = 'work item record is missing its creation journal';
const conflictingCreationJournals = 'work item has multiple creation journals';

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;

  if (value !== null && isObjectValue(value)) {
    const entries: [string, unknown][] = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));

    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }

  return JSON.stringify(value);
}

function paths(binding: LocalWorkItemBinding) {
  const root = binding.product.work_items.storage_root;
  const operations = join(root, '.local-work-item-operations');

  return {
    root,
    items: join(root, 'items'),
    owner: join(root, '.local-work-item-owner.v1.json'),
    counter: join(root, '.local-work-item-counter.v1.json'),
    lock: join(root, '.local-work-item-store-lock'),
    operations,
    journal: (id: string) => join(operations, `${encodeURIComponent(id)}.json`),
    record: (id: string) => join(root, 'items', `${id}.md`),
    index: join(root, 'index.md'),
  };
}

function ownerDigest(owner: Owner): string {
  return hash(json(owner));
}

function codeFor(code: string): { code: WorkItemCode; kind: WorkItemKind } {
  const entry = getWorkItemType(code);

  if (!entry || entry.code !== code) throw new TypeError('type_code must be an exact supported uppercase code');

  return entry;
}

function boundWorkItemKey(binding: LocalWorkItemBinding, typeCode: WorkItemCode, number: number): string {
  return formatWorkItemKey({
    repository_prefix: binding.repository.prefix,
    project_prefix: binding.product.prefix,
    type_code: typeCode,
    number,
  });
}

function recordForCreate(
  binding: LocalWorkItemBinding,
  request: CreateLocalWorkItemRequest,
  id: string,
  number: number,
): LocalWorkItemRecord {
  const type = codeFor(request.type_code);

  return {
    type: 'Work Item',
    schema: 'LocalWorkItem/v1',
    version: 1,
    internal_id: id,
    repository_id: binding.repository.repository_id,
    project_id: binding.product.project_id,
    number,
    canonical_kind: type.kind,
    type_code: type.code,
    key: boundWorkItemKey(binding, type.code, number),
    aliases: [],
    parent_id: request.parent_id ?? null,
    revision: 1,
    title: request.title.trim(),
    provider_refs: { ...(request.provider_refs ?? {}) },
    description: request.description ?? '',
  };
}

function recordAfterMutation(
  binding: LocalWorkItemBinding,
  prior: LocalWorkItemRecord,
  request: WorkItemMutationRequest,
): LocalWorkItemRecord {
  if (!('type_code' in request)) return { ...prior, parent_id: request.parent_id, revision: prior.revision + 1 };
  const type = codeFor(request.type_code);
  const key = boundWorkItemKey(binding, type.code, prior.number);

  return {
    ...prior,
    canonical_kind: type.kind,
    type_code: type.code,
    key,
    aliases: [...new Set([...prior.aliases, prior.key])].filter((alias) => alias !== key),
    revision: prior.revision + 1,
  };
}

function recordText(record: LocalWorkItemRecord): string {
  const { description, ...frontmatter } = record;

  return `---\n${stringify(frontmatter).trimEnd()}\n---\n${description}`;
}

function decodeRecord(text: string): LocalWorkItemRecord {
  if (!text.startsWith('---\n')) throw new TypeError('record has no YAML frontmatter');
  const end = text.indexOf('\n---\n', 4);

  if (end < 0) throw new TypeError('record frontmatter is unterminated');
  const parsed = recordSchema.parse(parse(text.slice(4, end)));
  const type = getWorkItemType(parsed.canonical_kind);

  if (!type || type.kind !== parsed.canonical_kind || type.code !== parsed.type_code)
    throw new TypeError('record kind and code do not match the catalog');

  return { ...parsed, description: text.slice(end + 5) };
}

function read(access: SafeRepositoryAccess, target: string): string | null {
  return readRepositoryTextImage(access, target, 'local work item store');
}

async function writeNew(access: SafeRepositoryAccess, target: string, value: string): Promise<void> {
  await access.writeExclusiveAtomicAsync(target, value, 'local work item store');
}

async function replace(access: SafeRepositoryAccess, target: string, before: string, after: string): Promise<void> {
  await access.replaceAtomicAsync(target, hash(before), after, 'local work item store');
}

function publishFile(access: SafeRepositoryAccess, target: string, before: string | null, after: string) {
  return before === null ? writeNew(access, target, after) : replace(access, target, before, after);
}

function validateBinding(input: LocalWorkItemBinding, access = input.access) {
  access.assertAvailable();

  if (!access.repository_root) throw new TypeError('safe repository access has no captured root');

  const model = productModelSchema.parse({
    schema: 'ProductModel/v1',
    version: 1,
    repository: input.repository,
    projects: [input.product],
  });

  const product = model.projects[0];

  if (!product) throw new TypeError('product binding is missing');

  const binding: LocalWorkItemBinding = Object.freeze({
    access,
    repository: model.repository,
    product,
    ...(input.verifyConfiguration && { verifyConfiguration: input.verifyConfiguration }),
  });

  const owner: Owner = {
    schema: 'LocalWorkItemStore/v1',
    repository_id: binding.repository.repository_id,
    repository_prefix: binding.repository.prefix,
    project_id: binding.product.project_id,
    project_prefix: binding.product.prefix,
    storage_root: binding.product.work_items.storage_root,
  };

  return { binding, owner, ownerHash: ownerDigest(owner), p: paths(binding) };
}

function captureBinding(input: LocalWorkItemBinding): ReturnType<typeof validateBinding> {
  return validateBinding(input, Object.freeze({ ...input.access }));
}

function captureRequest(operation: Journal['operation'], input: unknown): LocalWorkItemRequest {
  if (operation === 'create') {
    return normalizeCreateRequest(createRequestSchema.parse(structuredClone(input)));
  }

  if (operation === 'reclassify') return reclassifyRequestSchema.parse(structuredClone(input));

  return reparentRequestSchema.parse(structuredClone(input));
}

function normalizeCreateRequest(parsed: z.infer<typeof createRequestSchema>): CreateLocalWorkItemRequest {
  const { description, parent_id, provider_refs, ...required } = parsed;

  return {
    ...required,
    ...(description !== undefined && { description }),
    ...(parent_id !== undefined && { parent_id }),
    ...(provider_refs !== undefined && { provider_refs }),
  };
}

function belongsToWorkItemStore(binding: LocalWorkItemBinding, item: LocalWorkItemRecord): boolean {
  return item.repository_id === binding.repository.repository_id && item.project_id === binding.product.project_id;
}

function hasBoundWorkItemKey(binding: LocalWorkItemBinding, item: LocalWorkItemRecord): boolean {
  return item.key === boundWorkItemKey(binding, item.type_code, item.number) && !item.aliases.includes(item.key);
}

function readInventoryItem(binding: LocalWorkItemBinding, p: ReturnType<typeof paths>, name: string) {
  if (!name.endsWith('.md')) throw new TypeError(`foreign item entry: ${name}`);
  const target = join(p.items, name);
  const text = read(binding.access, target);

  if (text === null) throw new TypeError(`item disappeared during inspection: ${name}`);
  const item = decodeRecord(text);

  if (`${item.internal_id}.md` !== name) throw new TypeError(`item filename does not match internal_id: ${name}`);

  if (!belongsToWorkItemStore(binding, item)) throw new TypeError(`foreign item owner: ${name}`);

  if (!hasBoundWorkItemKey(binding, item)) throw new TypeError(`item key does not match its bound identity: ${name}`);

  return { target, item, text };
}

interface WorkItemInventory {
  readonly records: readonly LocalWorkItemRecord[];
  readonly byId: ReadonlyMap<string, LocalWorkItemRecord>;
  readonly byKey: ReadonlyMap<string, LocalWorkItemRecord>;
  readonly highestNumber: number;
  readonly selected: { item: LocalWorkItemRecord; text: string } | undefined;
}

function readItemInventory(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  selectedPath?: string,
): WorkItemInventory {
  if (!binding.access.fileExists(p.items, 'local work item store'))
    throw new TypeError('owned store item directory is missing');
  const names = binding.access.listFiles(p.items, 'local work item store');
  const records: LocalWorkItemRecord[] = [];
  const byId = new Map<string, LocalWorkItemRecord>();
  const byKey = new Map<string, LocalWorkItemRecord>();
  const allocatedNumbers = new Set<number>();
  let highestNumber = 0;
  let selected: WorkItemInventory['selected'];

  for (const name of names) {
    const { target, item, text } = readInventoryItem(binding, p, name);
    assertUniqueKey(byKey, item);

    if (allocatedNumbers.has(item.number)) throw new TypeError(`work item number already allocated: ${item.number}`);
    allocatedNumbers.add(item.number);
    records.push(item);
    byId.set(item.internal_id, item);
    byKey.set(item.key, item);

    for (const alias of item.aliases) byKey.set(alias, item);
    highestNumber = Math.max(highestNumber, item.number);

    if (target === selectedPath) selected = { item, text };
  }

  return { records, byId, byKey, highestNumber, selected };
}

function canonicalWorkItemPolicy(binding: LocalWorkItemBinding) {
  const work = binding.product.work_items;

  const hierarchy =
    work.hierarchy.mode === 'any'
      ? { mode: 'any' }
      : {
          mode: 'custom',
          allowed_children: Object.fromEntries(
            Object.entries(work.hierarchy.allowed_children)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, values]) => [key, [...values].sort((left, right) => left.localeCompare(right))]),
          ),
        };

  return { enabled_types: [...work.enabled_types].sort((left, right) => left.localeCompare(right)), hierarchy };
}

function digestRequest(
  binding: LocalWorkItemBinding,
  operation: Journal['operation'],
  request: LocalWorkItemRequest,
  policy = canonicalWorkItemPolicy(binding),
): string {
  const stable = {
    operation,
    request,
    repository_id: binding.repository.repository_id,
    repository_prefix: binding.repository.prefix,
    project_id: binding.product.project_id,
    project_prefix: binding.product.prefix,
    storage_root: binding.product.work_items.storage_root,
    ...policy,
  };

  return hash(canonicalJson(stable));
}

function ensureEnabled(binding: LocalWorkItemBinding, code: WorkItemCode): void {
  if (!binding.product.work_items.enabled_types.includes(code))
    throw new TypeError(`work item type is disabled: ${code}`);
}

function assertEdge(
  binding: LocalWorkItemBinding,
  parent: LocalWorkItemRecord | null,
  childCode: WorkItemCode,
  policy = validateProductHierarchy(binding.product.work_items.hierarchy, binding.product.work_items.enabled_types),
): void {
  if (!parent) return;

  if (!belongsToWorkItemStore(binding, parent)) throw new TypeError('parent belongs to a different product');

  if (!policy.ok) throw new TypeError('product hierarchy policy is invalid');
  const parentCode = getWorkItemType(parent.canonical_kind)?.code;

  if (!parentCode) throw new TypeError('parent has an unknown catalog kind');

  const allowed =
    policy.value.mode === 'any' || policy.value.allowed_children[parentCode]?.includes(childCode) === true;

  if (!allowed) throw new TypeError(`product hierarchy disallows ${parentCode} -> ${childCode}`);
}

function assertAcyclic(byId: WorkItemInventory['byId'], childId: string, parentId: string | null): void {
  let cursor = parentId;
  const visited = new Set<string>([childId]);

  while (cursor) {
    if (visited.has(cursor)) throw new TypeError('parent relation would create a cycle');
    visited.add(cursor);
    cursor = byId.get(cursor)?.parent_id ?? null;
  }
}

function assertUniqueKey(byKey: WorkItemInventory['byKey'], candidate: LocalWorkItemRecord, ownId?: string): void {
  for (const key of [candidate.key, ...candidate.aliases]) {
    const owner = byKey.get(key);

    if (owner && owner.internal_id !== ownId) throw new TypeError(`work item key or alias collision: ${candidate.key}`);
  }
}

function makeIndex(records: readonly LocalWorkItemRecord[]): string {
  const rows = [...records]
    .sort((a, b) => a.number - b.number)
    .map((item) => {
      const title = item.title.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/[\\`*_[\]{}()<>#!|&]/g, '\\$&');

      return `- [${item.key}](items/${item.internal_id}.md) — ${title}`;
    });

  return `# Local work items\n\n${rows.length ? rows.join('\n') : '_No work items._'}\n`;
}

function readOwner(binding: LocalWorkItemBinding, p: ReturnType<typeof paths>): Owner | null {
  const text = read(binding.access, p.owner);

  return text === null ? null : ownerSchema.parse(JSON.parse(text));
}

function hasUnownedStoreData(access: SafeRepositoryAccess, p: ReturnType<typeof paths>): boolean {
  return (
    access.fileExists(p.index, 'local work item store') ||
    access.fileExists(p.counter, 'local work item store') ||
    [p.items, p.operations].some(
      (target) =>
        access.fileExists(target, 'local work item store') &&
        access.listFiles(target, 'local work item store').length > 0,
    )
  );
}

async function initializeStoreFromReservation(
  binding: LocalWorkItemBinding,
  { owner, ownerHash, p }: ReturnType<typeof validateBinding>,
  item: LocalWorkItemRecord,
  journalPath: string,
  storedOwner: Owner | null,
): Promise<void> {
  const { access } = binding;

  if (item.number !== 1) throw new TypeError('store initialization journal has a different record identity');
  const operations = access.listFiles(p.operations, 'local work item store initialization');

  if (
    operations.length !== 1 ||
    join(p.operations, operations[0] ?? '') !== journalPath ||
    access.listFiles(p.items, 'local work item store initialization').length !== 0 ||
    access.fileExists(p.index, 'local work item store initialization')
  )
    throw new TypeError('store initialization conflicts with existing work item data');

  if (!storedOwner) await writeNew(access, p.owner, `${json(owner)}\n`);
  await writeNew(
    access,
    p.counter,
    `${json({ schema: 'LocalWorkItemCounter/v1', owner_digest: ownerHash, next_number: item.number + 1 })}\n`,
  );
}

function readIndexPublication(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  journal: Journal,
  { records, byId }: WorkItemInventory,
  completedCreates: CompletedCreates | undefined,
): { readonly status: 'verified'; readonly before: string | null; readonly after: string } | Reconciliation {
  const after = makeIndex(records);
  const before = read(binding.access, p.index);

  if (before !== after || journal.status !== 'applied') {
    const observed = completedCreates
      ? verifyCompletedCreateRecords(
          byId,
          completedCreates,
          journal,
          journal.operation === 'create' ? journal.item_id : undefined,
        )
      : inspectWorkItemOperations(binding, p, journal.owner_digest, byId);

    if (observed?.status === 'needs_reconciliation') return observed;
  }

  return { status: 'verified', before, after };
}

function parseJournal(text: string, target: string, p: ReturnType<typeof paths>): Journal {
  const parsed = journalSchema.parse(JSON.parse(text));
  const request = captureRequest(parsed.operation, parsed.request);

  if (request.operation_id !== parsed.operation_id)
    throw new TypeError('journal operation id differs from its request');

  if (p.journal(parsed.operation_id) !== target) throw new TypeError('journal path differs from its operation id');

  if ((parsed.status === 'applied') !== (parsed.phase === 'published'))
    throw new TypeError('journal status differs from its publication phase');

  if (
    parsed.initializes_store &&
    (parsed.operation !== 'create' ||
      parsed.before_hash !== null ||
      parsed.status !== 'pending' ||
      parsed.phase !== 'reserved')
  )
    throw new TypeError('only a pending first create reservation can initialize a store');

  return { ...parsed, request };
}

function readListedJournal(access: SafeRepositoryAccess, p: ReturnType<typeof paths>, name: string): Journal {
  if (!name.endsWith('.json')) throw new TypeError(`foreign operation entry: ${name}`);
  const target = join(p.operations, name);
  const raw = read(access, target);

  if (raw === null) throw new TypeError(`listed operation journal is missing: ${name}`);

  return parseJournal(raw, target, p);
}

async function replaceJournal(
  binding: LocalWorkItemBinding,
  path: string,
  currentRaw: string,
  next: Journal,
): Promise<string> {
  const text = `${json(next)}\n`;
  await replace(binding.access, path, currentRaw, text);

  return text;
}

function matchesMutationPostimage(
  binding: LocalWorkItemBinding,
  request: WorkItemMutationRequest,
  item: LocalWorkItemRecord,
): boolean {
  return (
    request.internal_id === item.internal_id &&
    item.revision === request.expected_revision + 1 &&
    hasBoundWorkItemKey(binding, item) &&
    ('type_code' in request ? item.type_code === request.type_code : item.parent_id === request.parent_id)
  );
}

function matchesJournalPostimage(binding: LocalWorkItemBinding, journal: Journal, item: LocalWorkItemRecord): boolean {
  if (item.internal_id !== journal.item_id || !belongsToWorkItemStore(binding, item)) return false;

  if (journal.operation === 'create') {
    const request = normalizeCreateRequest(createRequestSchema.parse(journal.request));

    return (
      journal.before_hash === null &&
      item.number < Number.MAX_SAFE_INTEGER &&
      canonicalJson(item) === canonicalJson(recordForCreate(binding, request, journal.item_id, item.number))
    );
  }

  if (journal.before_hash === null) return false;

  if (journal.operation === 'reclassify')
    return matchesMutationPostimage(binding, reclassifyRequestSchema.parse(journal.request), item);

  return matchesMutationPostimage(binding, reparentRequestSchema.parse(journal.request), item);
}

function matchesMutationFrom(
  binding: LocalWorkItemBinding,
  prior: LocalWorkItemRecord,
  journal: Journal,
  next: LocalWorkItemRecord,
): boolean {
  if (journal.operation === 'create') return false;

  const request =
    journal.operation === 'reclassify'
      ? reclassifyRequestSchema.parse(journal.request)
      : reparentRequestSchema.parse(journal.request);

  return (
    request.internal_id === prior.internal_id &&
    request.expected_revision === prior.revision &&
    canonicalJson(recordAfterMutation(binding, prior, request)) === canonicalJson(next)
  );
}

function isJournalTransition(
  binding: LocalWorkItemBinding,
  prior: LocalWorkItemRecord,
  nextJournal: Journal,
  next: LocalWorkItemRecord,
  expectedPolicyDigest: string,
): boolean {
  return (
    nextJournal.policy_digest === expectedPolicyDigest &&
    nextJournal.item_id === prior.internal_id &&
    nextJournal.before_hash === hash(recordText(prior)) &&
    nextJournal.request_digest === digestRequest(binding, nextJournal.operation, nextJournal.request) &&
    matchesMutationFrom(binding, prior, nextJournal, next)
  );
}

function appliedMutationsByPreimage(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  original: Journal,
): Map<string, Journal[]> {
  const names = binding.access.listFiles(p.operations, 'local work item history');
  const byPreimage = new Map<string, Journal[]>();

  for (const name of names) {
    const entry = readListedJournal(binding.access, p, name);

    if (
      entry.owner_digest !== original.owner_digest ||
      entry.item_id !== original.item_id ||
      entry.operation === 'create' ||
      entry.status !== 'applied' ||
      entry.before_hash === null
    )
      continue;
    const entries = byPreimage.get(entry.before_hash);

    if (entries) entries.push(entry);
    else byPreimage.set(entry.before_hash, [entry]);
  }

  return byPreimage;
}

function hasAppliedJournalContinuation(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  original: Journal,
  current: { text: string; digest: string },
): boolean {
  if (original.status !== 'applied') return false;
  const byPreimage = appliedMutationsByPreimage(binding, p, original);
  let expectedHash = original.after_hash;
  let prior = decodeRecord(original.record_text);
  const visited = new Set<string>([expectedHash]);

  while (expectedHash !== current.digest) {
    const successors = (byPreimage.get(expectedHash) ?? []).filter(
      (entry) => entry.after_hash === hash(entry.record_text),
    );

    const [successor] = successors;

    if (!successor || successors.length !== 1) return false;
    const next = decodeRecord(successor.record_text);

    if (!isJournalTransition(binding, prior, successor, next, original.policy_digest)) return false;
    expectedHash = successor.after_hash;

    if (visited.has(expectedHash)) return false;
    visited.add(expectedHash);
    prior = next;
  }

  return recordText(prior) === current.text;
}

function missingCompletedOperation(byId: WorkItemInventory['byId'], completed: CompletedCreates) {
  for (const [id, operation] of completed) {
    if (!byId.has(id)) return operation;
  }

  return undefined;
}

function hasCreationCoverage(byId: WorkItemInventory['byId'], completed: CompletedCreates, current?: string) {
  const includesCurrent = current !== undefined && byId.has(current);

  return byId.size === completed.size + Number(includesCurrent);
}

function readReservedCreateHistory(
  validated: ReturnType<typeof validateBinding>,
  { journal, journalPath, raw }: JournalRecovery,
  item: LocalWorkItemRecord,
) {
  const history = readCompletedCreateHistory(validated, journal, journalPath);

  if (history.status !== 'verified') return reconcileJournal(journal, history.reason);
  const { completedCreates } = history;

  if (completedCreates.has(item.internal_id)) return reconcileJournal(journal, conflictingCreationJournals);
  const { binding, p } = validated;
  const { records, byId } = readItemInventory(binding, p);

  if (missingCompletedOperation(byId, completedCreates) !== undefined)
    return reconcileJournal(journal, 'completed work item record is missing');

  if (records.some((record) => record.number === item.number && record.internal_id !== item.internal_id))
    return reconcileJournal(journal, `work item number already allocated: ${item.number}`);

  if (!hasCreationCoverage(byId, completedCreates, item.internal_id))
    return reconcileJournal(journal, missingCreationJournal);

  if (read(binding.access, journalPath) !== raw)
    return reconcileJournal(journal, 'operation journal changed before reservation');

  return history;
}

function reservationHistory(
  validated: ReturnType<typeof validateBinding>,
  recovery: JournalRecovery,
  item: LocalWorkItemRecord,
  storedOwner: Owner | null,
  counterRaw: string | null,
  prepared?: PreparedJournal,
) {
  const { journal } = recovery;

  if (prepared && counterRaw !== prepared.counterRaw)
    return reconcileJournal(journal, 'product counter changed before reservation');

  if (!storedOwner && counterRaw !== null)
    return reconcileJournal(journal, 'store initialization counter exists without its owner');

  if (!prepared && journal.phase === 'reserved') return readReservedCreateHistory(validated, recovery, item);

  return { status: 'verified' as const, completedCreates: prepared?.completedCreates };
}

async function reserveCreateNumber(
  validated: ReturnType<typeof validateBinding>,
  recovery: JournalRecovery,
  item: LocalWorkItemRecord,
  storedOwner: Owner | null,
  prepared?: PreparedJournal,
): Promise<{ readonly status: 'verified'; readonly completedCreates: CompletedCreates | undefined } | Reconciliation> {
  const { journal, journalPath } = recovery;
  const { binding, p } = validated;
  const { access } = binding;
  access.assertDirectory(p.items, 'owned store item directory');
  let counterRaw = read(access, p.counter);
  const history = reservationHistory(validated, recovery, item, storedOwner, counterRaw, prepared);

  if (history.status !== 'verified') return history;

  if (counterRaw === null && journal.initializes_store) {
    try {
      await initializeStoreFromReservation(binding, validated, item, journalPath, storedOwner);
      counterRaw = read(access, p.counter);
    } catch (error) {
      return reconcileJournal(
        journal,
        error instanceof Error ? error.message : 'store initialization outcome is uncertain',
      );
    }
  }

  const reason = await advanceReservedCounter(binding, validated, journal, item, counterRaw);

  return reason === null ? history : reconcileJournal(journal, reason);
}

async function advanceReservedCounter(
  { access }: LocalWorkItemBinding,
  { p, ownerHash }: ReturnType<typeof validateBinding>,
  journal: Journal,
  item: LocalWorkItemRecord,
  counterRaw: string | null,
): Promise<string | null> {
  if (counterRaw === null) return 'product counter is missing';

  try {
    const counter = counterSchema.parse(JSON.parse(counterRaw));

    if (counter.owner_digest !== ownerHash) return 'counter owner changed';

    if (counter.next_number > item.number) return null;

    if (counter.next_number !== item.number || journal.status !== 'pending' || journal.phase !== 'reserved')
      return 'product counter is behind the recorded reservation';
    const currentRecordText = read(access, p.record(item.internal_id));

    if (currentRecordText !== null && currentRecordText !== journal.record_text)
      return 'record differs from its postimage without a verified applied-operation chain';
    await replace(access, p.counter, counterRaw, `${json({ ...counter, next_number: item.number + 1 })}\n`);

    return null;
  } catch {
    return 'counter reservation outcome is uncertain';
  }
}

type Reconciliation = Extract<LocalWorkItemOutcome, { status: 'needs_reconciliation' }>;

type Rejected = Extract<LocalWorkItemOutcome, { status: 'rejected' }>;

type RecoveredRecord = { readonly status: 'present'; readonly text: string; readonly journalRaw: string };

interface JournalRecovery {
  readonly journal: Journal;
  readonly journalPath: string;
  readonly recordPath: string;
  readonly raw: string;
}

function reconcileJournal(operation: Pick<Journal, 'operation_id'>, reason: string): Reconciliation {
  return { status: 'needs_reconciliation', operation_id: operation.operation_id, reason };
}

function matchesPreparedJournal(journal: Journal, planned: Journal): boolean {
  return (
    journal.request_digest === planned.request_digest &&
    journal.item_id === planned.item_id &&
    journal.before_hash === planned.before_hash &&
    journal.after_hash === planned.after_hash &&
    journal.status === planned.status &&
    journal.phase === planned.phase &&
    journal.initializes_store === planned.initializes_store
  );
}

function rejectInvalidRecoveryJournal(
  binding: LocalWorkItemBinding,
  journal: Journal,
  ownerHash: string,
  expectedDigest: string | undefined,
  planned: Journal | undefined,
): Reconciliation | Rejected | undefined {
  if (journal.owner_digest !== ownerHash) return reconcileJournal(journal, 'operation owner changed');
  const policy = canonicalWorkItemPolicy(binding);

  if (journal.policy_digest !== hash(json(policy)))
    return reconcileJournal(journal, 'hierarchy policy or enabled types changed');

  if (journal.request_digest !== digestRequest(binding, journal.operation, journal.request, policy))
    return reconcileJournal(journal, 'journal request digest does not match its persisted semantic request');

  if (expectedDigest && journal.request_digest !== expectedDigest)
    return { status: 'rejected', reason: 'operation_id was reused with different input' };

  if (hash(journal.record_text) !== journal.after_hash)
    return reconcileJournal(journal, 'journal record bytes differ from the recorded postimage');

  if (planned && !matchesPreparedJournal(journal, planned))
    return reconcileJournal(journal, 'persisted journal differs from the prepared operation');

  return undefined;
}

function readRecoveryJournal(
  binding: LocalWorkItemBinding,
  { ownerHash, p }: ReturnType<typeof validateBinding>,
  journalPath: string,
  raw: string,
  expectedDigest: string | undefined,
  prepared: PreparedJournal | undefined,
): { readonly status: 'verified'; readonly journal: Journal } | Reconciliation | Rejected {
  // The freshly generated journal is reusable only after reading back its exact bytes.
  if (prepared && raw === prepared.raw && expectedDigest === undefined)
    return { status: 'verified', journal: prepared.journal };
  const journal = parseJournal(raw, journalPath, p);

  return (
    rejectInvalidRecoveryJournal(binding, journal, ownerHash, expectedDigest, prepared?.journal) ?? {
      status: 'verified',
      journal,
    }
  );
}

function readJournalRecoveryInputs(
  binding: LocalWorkItemBinding,
  { ownerHash, p }: ReturnType<typeof validateBinding>,
  journal: Journal,
  prepared: PreparedJournal | undefined,
): { readonly status: 'verified'; readonly owner: Owner | null; readonly item: LocalWorkItemRecord } | Reconciliation {
  const owner = readOwner(binding, p);

  if (owner ? ownerDigest(owner) !== ownerHash : !journal.initializes_store)
    return reconcileJournal(journal, 'store owner or prefixes drifted');
  const item = prepared?.item ?? decodeRecord(journal.record_text);

  if (!prepared && !matchesJournalPostimage(binding, journal, item))
    return reconcileJournal(journal, 'journal postimage does not match its recorded request');

  return { status: 'verified', owner, item };
}

async function publishReservedRecord(
  binding: LocalWorkItemBinding,
  { journal, journalPath, raw, recordPath }: JournalRecovery,
  currentText: string | null,
  item: LocalWorkItemRecord,
  prepared: boolean,
): Promise<RecoveredRecord | Reconciliation> {
  const effect = currentText === null ? 'publication' : 'replacement';

  if (journal.phase !== 'reserved')
    return reconcileJournal(
      journal,
      journal.phase === 'published'
        ? 'completed record differs from its published postimage'
        : `record ${effect} remains unknown and must not be replayed`,
    );

  if (!prepared && currentText !== null && !matchesMutationFrom(binding, decodeRecord(currentText), journal, item))
    return reconcileJournal(journal, 'journal postimage does not match its recorded request');
  let publishingRaw: string;

  try {
    publishingRaw = await replaceJournal(binding, journalPath, raw, {
      ...journal,
      initializes_store: undefined,
      phase: 'publishing',
    });
  } catch {
    return reconcileJournal(journal, `${effect} intent transition is uncertain`);
  }

  try {
    await publishFile(binding.access, recordPath, currentText, journal.record_text);
  } catch {
    return reconcileJournal(journal, `record ${effect} outcome is uncertain`);
  }

  return { status: 'present', text: journal.record_text, journalRaw: publishingRaw };
}

async function recoverJournalRecord(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  recovery: JournalRecovery,
  item: LocalWorkItemRecord,
  prepared: boolean,
): Promise<RecoveredRecord | Reconciliation> {
  const { journal, recordPath, raw } = recovery;
  const currentText = read(binding.access, recordPath);

  if (currentText === null) {
    if (journal.before_hash !== null || journal.status === 'applied')
      return reconcileJournal(journal, 'updated record is missing');

    return publishReservedRecord(binding, recovery, null, item, prepared);
  }

  const digest = hash(currentText);

  if (digest === journal.before_hash) return publishReservedRecord(binding, recovery, currentText, item, prepared);

  if (digest === journal.after_hash) return { status: 'present', text: journal.record_text, journalRaw: raw };

  if (!hasAppliedJournalContinuation(binding, p, journal, { text: currentText, digest }))
    return reconcileJournal(journal, 'record differs from its postimage without a verified applied-operation chain');

  return { status: 'present', text: currentText, journalRaw: raw };
}

function prepareIndexPublication(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  { journal, recordPath }: JournalRecovery,
  record: RecoveredRecord,
  completedCreates: CompletedCreates | undefined,
) {
  let inventory: WorkItemInventory;

  try {
    inventory = readItemInventory(binding, p, recordPath);
  } catch (error) {
    return reconcileJournal(
      journal,
      error instanceof Error ? error.message : 'record inventory could not be verified for index publication',
    );
  }

  const { selected } = inventory;

  if (selected?.text !== record.text) return reconcileJournal(journal, 'record changed before index publication');

  try {
    const publication = readIndexPublication(binding, p, journal, inventory, completedCreates);

    if (publication.status !== 'verified') return publication;

    return { ...publication, item: selected.item };
  } catch {
    return reconcileJournal(journal, 'index or journal publication outcome is uncertain');
  }
}

async function finishJournalPublication(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  recovery: JournalRecovery,
  record: RecoveredRecord,
  completedCreates: CompletedCreates | undefined,
): Promise<LocalWorkItemOutcome> {
  const publication = prepareIndexPublication(binding, p, recovery, record, completedCreates);

  if (publication.status !== 'verified') return publication;
  const { journal, journalPath, recordPath } = recovery;
  const { before, after: index, item } = publication;

  try {
    if (before !== index) {
      await publishFile(binding.access, p.index, before, index);

      if (read(binding.access, p.index) !== index)
        return reconcileJournal(journal, 'derived index changed during publication');
    }

    if (journal.status !== 'applied') {
      if (read(binding.access, recordPath) !== record.text)
        return reconcileJournal(journal, 'record changed before journal completion');
      await replaceJournal(binding, journalPath, record.journalRaw, {
        ...journal,
        initializes_store: undefined,
        status: 'applied',
        phase: 'published',
      });

      if (read(binding.access, p.index) !== index)
        return reconcileJournal(journal, 'derived index changed during recovery');
    }
  } catch {
    return reconcileJournal(journal, 'index or journal publication outcome is uncertain');
  }

  if (read(binding.access, recordPath) !== record.text)
    return reconcileJournal(journal, 'record changed during recovery');

  return { status: journal.status === 'applied' ? 'already_applied' : 'applied', item };
}

async function recoverJournal(
  binding: LocalWorkItemBinding,
  validated: ReturnType<typeof validateBinding>,
  journalPath: string,
  raw: string | null,
  expectedDigest?: string,
  prepared?: PreparedJournal,
): Promise<LocalWorkItemOutcome> {
  if (raw === null) return { status: 'rejected', reason: 'operation not found' };
  const { p } = validated;
  const observed = readRecoveryJournal(binding, validated, journalPath, raw, expectedDigest, prepared);

  if (observed.status !== 'verified') return observed;
  const { journal } = observed;
  const inputs = readJournalRecoveryInputs(binding, validated, journal, prepared);

  if (inputs.status !== 'verified') return inputs;
  const { owner, item } = inputs;
  const recovery = { journal, journalPath, recordPath: p.record(journal.item_id), raw };
  let completedCreates = prepared?.completedCreates;

  if (journal.operation === 'create') {
    const reservation = await reserveCreateNumber(validated, recovery, item, owner, prepared);

    if (reservation.status !== 'verified') return reservation;
    completedCreates = reservation.completedCreates;
  }

  const record = await recoverJournalRecord(binding, p, recovery, item, prepared !== undefined);

  if (record.status !== 'present') return record;

  return finishJournalPublication(binding, p, recovery, record, completedCreates);
}

type WorkItemBuilder = (
  binding: LocalWorkItemBinding,
  inventory: WorkItemInventory,
  number: number,
  request: LocalWorkItemRequest,
  policy: ReturnType<typeof validateProductHierarchy>,
) => LocalWorkItemRecord;

function prepareWorkItemWrite(inputBinding: LocalWorkItemBinding, operation: Journal['operation'], input: unknown) {
  const validated = captureBinding(inputBinding);
  const { binding } = validated;
  const request = captureRequest(operation, input);

  const policy = validateProductHierarchy(
    binding.product.work_items.hierarchy,
    binding.product.work_items.enabled_types,
  );

  if (!policy.ok) throw new TypeError('product hierarchy policy is invalid');

  if ('type_code' in request) ensureEnabled(binding, codeFor(request.type_code).code);
  const canonicalPolicy = canonicalWorkItemPolicy(binding);

  return {
    validated,
    operation,
    request,
    policy,
    canonicalPolicy,
    requestDigest: digestRequest(binding, operation, request, canonicalPolicy),
  };
}

type WorkItemWrite = ReturnType<typeof prepareWorkItemWrite>;

function readOwnerBeforeWorkItemLock({
  validated: { binding, ownerHash, p },
  operation,
  request,
}: WorkItemWrite): { readonly status: 'verified'; readonly ownerPresent: boolean } | Reconciliation | Rejected {
  const owner = readOwner(binding, p);

  if (operation !== 'create') {
    if (owner === null)
      return hasUnownedStoreData(binding.access, p)
        ? reconcileJournal(request, 'unowned data is present')
        : { status: 'rejected', reason: 'store is absent; mutation did not initialize it' };

    if (ownerDigest(owner) !== ownerHash) return reconcileJournal(request, 'store owner or prefixes drifted');
  }

  if (owner === null && 'title' in request && request.parent_id != null)
    return { status: 'rejected', reason: 'parent does not exist in an absent store' };

  return { status: 'verified', ownerPresent: owner !== null };
}

function completedJournalConflict(prior: Journal, ownerHash: string): Reconciliation | undefined {
  if (prior.owner_digest !== ownerHash) return reconcileJournal(prior, 'operation owner drifted');

  if (prior.status === 'pending') return reconcileJournal(prior, 'an earlier operation must be resumed first');

  return undefined;
}

function readCompletedCreateHistory(
  { binding, ownerHash, p }: ReturnType<typeof validateBinding>,
  request: Pick<Journal, 'operation_id'>,
  recoveringJournal?: string,
): { readonly status: 'verified'; readonly completedCreates: CompletedCreates } | Reconciliation {
  const names = binding.access.listFiles(p.operations, 'local work item store');

  if (names.length === 0) return reconcileJournal(request, emptyOperationHistory);
  const completedCreates = new Map<string, string>();

  for (const name of names) {
    if (recoveringJournal !== undefined && join(p.operations, name) === recoveringJournal) continue;
    let prior: Journal;

    try {
      prior = readListedJournal(binding.access, p, name);
    } catch (error) {
      return reconcileJournal(
        request,
        error instanceof Error ? error.message : 'operation journal could not be verified',
      );
    }

    const conflict = completedJournalConflict(prior, ownerHash);

    if (conflict) return conflict;

    if (prior.operation !== 'create') continue;

    if (completedCreates.has(prior.item_id)) return reconcileJournal(prior, conflictingCreationJournals);
    completedCreates.set(prior.item_id, prior.operation_id);
  }

  return { status: 'verified', completedCreates };
}

function verifyCompletedCreateRecords(
  byId: WorkItemInventory['byId'],
  completedCreates: CompletedCreates,
  request: Pick<Journal, 'operation_id'>,
  currentCreate?: string,
): Reconciliation | undefined {
  if (currentCreate !== undefined && completedCreates.has(currentCreate))
    return reconcileJournal(request, conflictingCreationJournals);

  const operation_id = missingCompletedOperation(byId, completedCreates);

  if (operation_id !== undefined) return reconcileJournal({ operation_id }, 'completed work item record is missing');

  if (!hasCreationCoverage(byId, completedCreates, currentCreate))
    return reconcileJournal(request, missingCreationJournal);

  return undefined;
}

type ReservationInputs = WorkItemInventory & {
  readonly status: 'verified';
  readonly completedCreates: CompletedCreates;
  readonly counterRaw: string | null;
  readonly nextNumber: number;
};

function readReservationInputs(
  write: WorkItemWrite,
  initializesStore: boolean,
  selectedPath: string | undefined,
): ReservationInputs | Reconciliation {
  if (initializesStore)
    return {
      status: 'verified',
      records: [],
      byId: new Map(),
      byKey: new Map(),
      highestNumber: 0,
      selected: undefined,
      completedCreates: new Map(),
      counterRaw: null,
      nextNumber: 1,
    };
  const { validated, request } = write;
  const history = readCompletedCreateHistory(validated, request);

  if (history.status !== 'verified') return history;
  const { binding, ownerHash, p } = validated;
  const inventory = readItemInventory(binding, p, selectedPath);
  const { completedCreates } = history;
  const conflict = verifyCompletedCreateRecords(inventory.byId, completedCreates, request);

  if (conflict) return conflict;
  const counterRaw = read(binding.access, p.counter);

  if (counterRaw === null) return reconcileJournal(request, 'owned store counter is missing');
  const counter = counterSchema.parse(JSON.parse(counterRaw));

  if (counter.owner_digest !== ownerHash) throw new TypeError('counter is bound to another store owner');

  return { status: 'verified', ...inventory, completedCreates, counterRaw, nextNumber: counter.next_number };
}

function makePreparedJournal(
  { validated: { ownerHash }, operation, request, requestDigest, canonicalPolicy }: WorkItemWrite,
  item: LocalWorkItemRecord,
  record: { readonly before: string | null; readonly after: string },
  { counterRaw, completedCreates }: Pick<ReservationInputs, 'counterRaw' | 'completedCreates'>,
  initializesStore: boolean,
): PreparedJournal {
  const journalValue = {
    schema: 'LocalWorkItemOperation/v1' as const,
    operation_id: request.operation_id,
    operation,
    request_digest: requestDigest,
    request,
    policy_digest: hash(json(canonicalPolicy)),
    owner_digest: ownerHash,
  };

  if (initializesStore) Object.assign(journalValue, { initializes_store: true as const });

  const journal: Journal = Object.assign(journalValue, {
    status: 'pending' as const,
    phase: 'reserved' as const,
    item_id: item.internal_id,
    before_hash: record.before === null ? null : hash(record.before),
    after_hash: hash(record.after),
    record_text: record.after,
  });

  return { journal, raw: `${json(journal)}\n`, counterRaw, completedCreates, item };
}

function planReservation(
  write: WorkItemWrite,
  initializesStore: boolean,
  build: WorkItemBuilder,
): { readonly status: 'prepared'; readonly reservation: PreparedJournal } | Reconciliation {
  const {
    validated: { binding, p },
    operation,
    request,
    policy,
  } = write;

  const selectedPath = 'internal_id' in request ? p.record(request.internal_id) : undefined;
  const inputs = readReservationInputs(write, initializesStore, selectedPath);

  if (inputs.status !== 'verified') return inputs;
  const number = operation === 'create' ? inputs.nextNumber : 0;
  const item = build(binding, inputs, number, request, policy);
  const after = recordText(item);
  const target = p.record(item.internal_id);
  binding.verifyConfiguration?.();
  const before = initializesStore ? null : read(binding.access, target);

  if (selectedPath !== undefined && (target !== selectedPath || before !== inputs.selected?.text))
    return reconcileJournal(request, 'record changed during mutation planning');

  if ((operation === 'create') !== (before === null))
    throw new TypeError('record existence does not match mutation kind');

  return {
    status: 'prepared',
    reservation: makePreparedJournal(write, item, { before, after }, inputs, initializesStore),
  };
}

async function persistReservation(
  { validated, request }: WorkItemWrite,
  journalPath: string,
  prepared: PreparedJournal,
): Promise<LocalWorkItemOutcome> {
  const { binding, p } = validated;

  if (prepared.journal.initializes_store) {
    await binding.access.ensureDirectoryAsync(p.items, 'local work item store');
    await binding.access.ensureDirectoryAsync(p.operations, 'local work item store');
  }

  await writeNew(binding.access, journalPath, prepared.raw);
  const recorded = read(binding.access, journalPath);

  if (recorded === null) return reconcileJournal(request, 'reserved operation journal is missing');

  return recoverJournal(binding, validated, journalPath, recorded, undefined, prepared);
}

async function applyLockedWorkItem(
  write: WorkItemWrite,
  ownerWasPresent: boolean,
  build: WorkItemBuilder,
  effect: { unknown: boolean },
): Promise<LocalWorkItemOutcome> {
  const { validated, request, requestDigest } = write;
  const { binding, ownerHash, p } = validated;
  effect.unknown = true;
  const storedOwner = readOwner(binding, p);

  if (storedOwner && ownerDigest(storedOwner) !== ownerHash)
    return reconcileJournal(request, 'store owner or prefixes drifted');
  const journalPath = p.journal(request.operation_id);
  const previousText = read(binding.access, journalPath);

  if (previousText !== null) {
    binding.verifyConfiguration?.();

    return recoverJournal(binding, validated, journalPath, previousText, requestDigest);
  }

  const initializesStore = storedOwner === null;

  if (initializesStore) {
    if (ownerWasPresent) return reconcileJournal(request, 'store owner is missing');

    if (hasUnownedStoreData(binding.access, p))
      return reconcileJournal(request, 'unowned or legacy work item data is preserved; explicit adoption is required');
  }

  effect.unknown = false;
  const planned = planReservation(write, initializesStore, build);

  if (planned.status !== 'prepared') return planned;
  effect.unknown = true;

  return persistReservation(write, journalPath, planned.reservation);
}

function workItemWriteFailure(
  request: LocalWorkItemRequest,
  effectUnknown: boolean,
  error: unknown,
): LocalWorkItemOutcome {
  const reason = error instanceof Error ? error.message : 'operation failed';

  if (effectUnknown) return reconcileJournal(request, reason);

  if (
    error instanceof SafeRepositoryLockContentionError ||
    (error instanceof Error && 'code' in error && error.code === 'file_lock_timeout')
  )
    return { status: 'busy', operation_id: request.operation_id };

  return { status: 'rejected', reason };
}

async function applyOperation(
  inputBinding: LocalWorkItemBinding,
  operation: Journal['operation'],
  inputRequest: unknown,
  build: WorkItemBuilder,
): Promise<LocalWorkItemOutcome> {
  let write: WorkItemWrite;

  try {
    write = prepareWorkItemWrite(inputBinding, operation, inputRequest);
  } catch (error) {
    return { status: 'rejected', reason: error instanceof Error ? error.message : 'invalid binding or operation id' };
  }

  const {
    validated: { binding, p },
    request,
  } = write;

  const effect = { unknown: false };

  try {
    const observed = readOwnerBeforeWorkItemLock(write);

    if (observed.status !== 'verified') return observed;

    if (p.root === '.') binding.access.assertDirectory(p.root, 'local work item store');
    else await binding.access.ensureDirectoryAsync(p.root, 'local work item store');

    return await binding.access.withExclusiveLockAsync(p.lock, 'local work item store', () =>
      applyLockedWorkItem(write, observed.ownerPresent, build, effect),
    );
  } catch (error) {
    return workItemWriteFailure(request, effect.unknown, error);
  }
}

export function createLocalWorkItem(binding: LocalWorkItemBinding, request: unknown): Promise<LocalWorkItemOutcome> {
  return applyOperation(binding, 'create', request, (capturedBinding, inventory, number, captured, policy) => {
    const requested = normalizeCreateRequest(createRequestSchema.parse(captured));

    if (!Number.isSafeInteger(number) || number <= 0 || number === Number.MAX_SAFE_INTEGER)
      throw new RangeError('product work item number exhausted');

    if (inventory.highestNumber >= number)
      throw new TypeError('product work item counter does not exceed allocated numbers');
    const parentId = requested.parent_id ?? null;
    const parent = parentId ? (inventory.byId.get(parentId) ?? null) : null;

    if (parentId && !parent) throw new TypeError('parent does not exist in this product');
    const item = recordForCreate(capturedBinding, requested, randomUUID(), number);
    assertEdge(capturedBinding, parent, item.type_code, policy);
    assertUniqueKey(inventory.byKey, item);

    return item;
  });
}

export function reclassifyLocalWorkItem(
  binding: LocalWorkItemBinding,
  request: unknown,
): Promise<LocalWorkItemOutcome> {
  return applyOperation(binding, 'reclassify', request, (capturedBinding, inventory, _number, captured, policy) => {
    const requested = reclassifyRequestSchema.parse(captured);
    const prior = inventory.byId.get(requested.internal_id);

    if (!prior) throw new TypeError('work item does not exist');

    if (prior.revision !== requested.expected_revision) throw new TypeError('stale work item revision');
    const parent = prior.parent_id ? inventory.byId.get(prior.parent_id) : null;

    if (prior.parent_id && !parent) throw new TypeError('existing parent relation is missing');
    const next = recordAfterMutation(capturedBinding, prior, requested);
    assertEdge(capturedBinding, parent ?? null, next.type_code, policy);

    for (const child of inventory.records) {
      if (child.parent_id === prior.internal_id)
        assertEdge(capturedBinding, next, getWorkItemType(child.canonical_kind)!.code, policy);
    }

    assertUniqueKey(inventory.byKey, next, prior.internal_id);

    return next;
  });
}

export function reparentLocalWorkItem(binding: LocalWorkItemBinding, request: unknown): Promise<LocalWorkItemOutcome> {
  return applyOperation(binding, 'reparent', request, (capturedBinding, inventory, _number, captured, policy) => {
    const requested = reparentRequestSchema.parse(captured);
    const prior = inventory.byId.get(requested.internal_id);

    if (!prior) throw new TypeError('work item does not exist');

    if (prior.revision !== requested.expected_revision) throw new TypeError('stale work item revision');
    const parent = requested.parent_id ? (inventory.byId.get(requested.parent_id) ?? null) : null;

    if (requested.parent_id && !parent) throw new TypeError('parent does not exist in this product');
    assertEdge(capturedBinding, parent, prior.type_code, policy);
    assertAcyclic(inventory.byId, prior.internal_id, requested.parent_id);

    return recordAfterMutation(capturedBinding, prior, requested);
  });
}

export async function resolveLocalWorkItem(
  inputBinding: LocalWorkItemBinding,
  reference: LocalWorkItemReference,
): Promise<LocalWorkItemRecord | null> {
  const { binding, ownerHash, p } = validateBinding(inputBinding);
  const owner = readOwner(binding, p);

  if (!owner) {
    if (hasUnownedStoreData(binding.access, p)) throw new TypeError('unowned work item data is present');

    return null;
  }

  if (ownerDigest(owner) !== ownerHash) throw new TypeError('store owner or prefixes drifted');
  const { byId, byKey } = readItemInventory(binding, p);

  if ('uuid' in reference) return byId.get(reference.uuid) ?? null;
  const value = 'key' in reference ? reference.key : reference.alias;

  return byKey.get(value) ?? null;
}

function inspectWorkItemOperations(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  ownerHash: string,
  byId: WorkItemInventory['byId'],
): { readonly status: 'verified'; readonly pending: string[] } | Reconciliation {
  const names = binding.access.listFiles(p.operations, 'local work item inspection');

  if (names.length === 0) throw new TypeError(emptyOperationHistory);
  const pending: string[] = [];
  const created = new Set<string>();
  let recordsWithCreate = 0;

  for (const name of names) {
    const op = readListedJournal(binding.access, p, name);

    if (op.owner_digest !== ownerHash) return reconcileJournal(op, 'operation owner drifted');

    if (op.status === 'pending') pending.push(op.operation_id);

    if (op.operation !== 'create') continue;

    if (created.has(op.item_id)) return reconcileJournal(op, conflictingCreationJournals);
    created.add(op.item_id);

    if (byId.has(op.item_id)) recordsWithCreate += 1;
    else if (op.status === 'applied') return reconcileJournal(op, 'completed work item record is missing');
  }

  if (recordsWithCreate !== byId.size) throw new TypeError(missingCreationJournal);

  return { status: 'verified', pending };
}

function inspectOwnedWorkItemStore(
  binding: LocalWorkItemBinding,
  p: ReturnType<typeof paths>,
  ownerHash: string,
): LocalWorkItemInspection {
  const counterText = read(binding.access, p.counter);

  if (counterText === null || !binding.access.fileExists(p.index, 'local work item inspection')) {
    return {
      status: 'needs_reconciliation',
      reason: 'owned store is missing its counter, items directory or derived index',
    };
  }

  const counter = counterSchema.parse(JSON.parse(counterText));

  if (counter.owner_digest !== ownerHash) return { status: 'needs_reconciliation', reason: 'counter owner drifted' };
  const { records, byId, highestNumber } = readItemInventory(binding, p);

  if (highestNumber >= counter.next_number)
    return { status: 'needs_reconciliation', reason: 'counter does not exceed allocated numbers' };
  const operations = inspectWorkItemOperations(binding, p, ownerHash, byId);

  if (operations.status !== 'verified') return operations;
  const { pending } = operations;
  const indexText = read(binding.access, p.index);

  if (indexText !== makeIndex(records)) {
    const result = { status: 'needs_reconciliation' as const };

    if (pending[0]) Object.assign(result, { operation_id: pending[0] });

    return Object.assign(result, { reason: 'derived index does not match current records' });
  }

  return { status: 'ready', items: records, pending_operations: pending };
}

export async function inspectLocalWorkItemStore(inputBinding: LocalWorkItemBinding): Promise<LocalWorkItemInspection> {
  try {
    const { binding, ownerHash, p } = validateBinding(inputBinding);
    const stored = readOwner(binding, p);

    if (!stored) {
      return hasUnownedStoreData(binding.access, p)
        ? { status: 'needs_reconciliation', reason: 'unowned work item data is present' }
        : { status: 'absent' };
    }

    if (ownerDigest(stored) !== ownerHash)
      return { status: 'needs_reconciliation', reason: 'store owner or prefixes drifted' };

    return inspectOwnedWorkItemStore(binding, p, ownerHash);
  } catch (error) {
    return {
      status: 'needs_reconciliation',
      reason: error instanceof Error ? error.message : 'store inspection failed',
    };
  }
}

export async function resumeLocalWorkItemOperation(
  inputBinding: LocalWorkItemBinding,
  operation_id: string,
): Promise<LocalWorkItemOutcome> {
  try {
    const validated = captureBinding(inputBinding);
    const { binding, p } = validated;
    operationIdSchema.parse(operation_id);
    const journalPath = p.journal(operation_id);

    return await binding.access.withExclusiveLockAsync(p.lock, 'local work item recovery', () => {
      binding.verifyConfiguration?.();

      return recoverJournal(binding, validated, journalPath, read(binding.access, journalPath));
    });
  } catch (error) {
    if (error instanceof SafeRepositoryLockContentionError) return { status: 'busy', operation_id };

    return {
      status: 'needs_reconciliation',
      operation_id,
      reason: error instanceof Error ? error.message : 'recovery failed',
    };
  }
}
