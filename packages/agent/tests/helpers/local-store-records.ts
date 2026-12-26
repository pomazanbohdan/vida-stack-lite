import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import {
  createLocalWorkItem,
  inspectLocalWorkItemStore,
  type LocalWorkItemBinding as Binding,
  type LocalWorkItemRecord as Item,
  type CreateLocalWorkItemRequest,
  type LocalWorkItemOutcome,
} from '../../src/work-items/store.js';
import { createLocalWorkItemFixture } from './local-work-item-fixture.js';

const frontmatterSchema = z.record(z.string(), z.unknown());

const counterSchema = z.strictObject({
  schema: z.literal('LocalWorkItemCounter/v1'),
  owner_digest: z.string().regex(/^[a-f0-9]{64}$/),
  next_number: z.number().int().positive().safe(),
});

export function applied(outcome: LocalWorkItemOutcome): Item {
  if (outcome.status !== 'applied') throw new Error(`expected applied, received ${outcome.status}`);

  return outcome.item;
}

export function markdownRecord(text: string) {
  if (!text.startsWith('---\n')) throw new Error('record frontmatter must start with YAML delimiter');
  const separator = text.indexOf('\n---\n', 4);

  if (separator < 0) throw new Error('record frontmatter must end before its Markdown body');

  return {
    frontmatter: frontmatterSchema.parse(parseYaml(text.slice(4, separator))),
    body: text.slice(separator + 5),
  };
}

export const ownerFile = '.local-work-item-owner.v1.json';
export const counterFile = '.local-work-item-counter.v1.json';
const journals = '.local-work-item-operations';
const label = 'LocalWorkItem authoritative snapshot';

export async function anyStore() {
  return createLocalWorkItemFixture({ mode: 'any' });
}

export function configured(binding: Binding, changes: Partial<Binding['product']['work_items']>): Binding {
  const { product } = binding;

  return { ...binding, product: { ...product, work_items: { ...product.work_items, ...changes } } };
}

export function product(binding: Binding, project_id: string, prefix: string): Binding {
  return { ...binding, product: { ...binding.product, project_id, prefix, title: project_id } };
}

export function request(
  operation_id: string,
  type_code: CreateLocalWorkItemRequest['type_code'] = 'TASK',
  parent?: Item,
): CreateLocalWorkItemRequest {
  return { operation_id, type_code, title: operation_id, ...(parent && { parent_id: parent.internal_id }) };
}

export async function create(
  binding: Binding,
  id: string,
  code: CreateLocalWorkItemRequest['type_code'] = 'TASK',
  parent?: Item,
) {
  return applied(await createLocalWorkItem(binding, request(id, code, parent)));
}

export function change(item: Item, operation_id: string) {
  return { operation_id, internal_id: item.internal_id, expected_revision: item.revision };
}

export async function ready(binding: Binding) {
  const result = await inspectLocalWorkItemStore(binding);

  if (result.status !== 'ready' || result.pending_operations.length)
    throw new Error('Expected settled store: ' + JSON.stringify(result));

  return result.items;
}

export function text(binding: Binding, target: string) {
  return binding.access.readText('work/' + target, label);
}

export function counter(binding: Binding) {
  return counterSchema.parse(JSON.parse(text(binding, counterFile)));
}

export function snapshot(binding: Binding) {
  const files = [ownerFile, counterFile, 'index.md'];

  for (const dir of ['items', journals]) {
    for (const name of binding.access.listFiles('work/' + dir, label)) files.push(dir + '/' + name);
  }

  return Object.fromEntries(files.map((file) => [file, text(binding, file)]));
}

export async function alterRecord(root: string, item: Item, fields: Partial<Pick<Item, 'aliases' | 'number' | 'key'>>) {
  const file = path.join(root, 'work', 'items', item.internal_id + '.md');
  const { frontmatter, body } = markdownRecord(await readFile(file, 'utf8'));
  await writeFile(file, '---\n' + stringifyYaml({ ...frontmatter, ...fields }).trimEnd() + '\n---\n' + body);
}

export async function overwriteCounter(root: string, binding: Binding, next_number: number) {
  await writeFile(path.join(root, 'work', counterFile), JSON.stringify({ ...counter(binding), next_number }) + '\n');
}

export async function rewind(root: string, binding: Binding, first: Item) {
  const store = path.join(root, 'work');
  const index = path.join(store, 'index.md');
  const file = path.join(store, 'items', first.internal_id + '.md');
  const retained = path.join(root, 'retained-work-item.md');
  const oldCounter = text(binding, counterFile);
  const oldIndex = text(binding, 'index.md');
  await rename(file, retained);
  await overwriteCounter(root, binding, first.number);
  await writeFile(index, '# Local work items\n\n_No work items._\n');

  return async () => {
    await rename(retained, file);
    await writeFile(path.join(store, counterFile), oldCounter);
    await writeFile(index, oldIndex);
  };
}

export async function conflictingNumber(root: string, binding: Binding, task: Item, bug: Item) {
  const key = 'REPO-DEMO-BUG-' + task.number;
  await alterRecord(root, bug, { number: task.number, key });

  const rows = binding.access.listFiles('work/items', label).map((name) => {
    const item = name === task.internal_id + '.md' ? task : { ...bug, key };

    return '- [' + item.key + '](items/' + name + ') — ' + item.title;
  });

  await writeFile(path.join(root, 'work', 'index.md'), '# Local work items\n\n' + rows.join('\n') + '\n');

  return key;
}
