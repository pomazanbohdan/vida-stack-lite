import { createHash } from 'node:crypto';
import { expect } from 'bun:test';
import { type LocalWorkItemBinding } from '../../src/work-items/store.js';
import { readRepositoryTextImage, type SafeRepositoryAccess } from '../../src/config/safe-repository-access.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

export const counterPath = 'work/.local-work-item-counter.v1.json';
export const ownerPath = 'work/.local-work-item-owner.v1.json';

export function journalPath(operationId: string): string {
  return `work/.local-work-item-operations/${encodeURIComponent(operationId)}.json`;
}

export function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function objectFromJson(text: string) {
  const value: unknown = JSON.parse(text);

  if (!isRecord(value)) throw new TypeError('expected a JSON object');

  return value;
}

export function reorderJson(text: string): string {
  const entries = Object.entries(objectFromJson(text)).reverse();

  return `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`;
}

export function journalItemId(access: SafeRepositoryAccess, operationId: string): string {
  const raw = access.readText(journalPath(operationId), 'recovery test journal witness');
  const value = objectFromJson(raw).item_id;

  if (!isStringValue(value)) throw new TypeError('journal item_id witness is missing');

  return value;
}

export function readIfPresent(access: SafeRepositoryAccess, target: string): string | null {
  return readRepositoryTextImage(access, target, 'recovery test bounded snapshot');
}

export function expectRecordAbsent(access: SafeRepositoryAccess, id: string): void {
  expect(access.fileExists(`work/items/${id}.md`, 'recovery test record witness')).toBe(false);
}

export function withAccess(
  binding: LocalWorkItemBinding,
  overrides: Partial<SafeRepositoryAccess>,
): LocalWorkItemBinding {
  return { ...binding, access: Object.freeze({ ...binding.access, ...overrides }) };
}

export function observeFixtureRead(
  binding: LocalWorkItemBinding,
  afterRead: (target: string) => void,
): LocalWorkItemBinding {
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

export function ownerDriftedBinding(binding: LocalWorkItemBinding): LocalWorkItemBinding {
  return { ...binding, repository: { ...binding.repository, prefix: 'ALT' } };
}

export function expectStatus<T extends { status: string }, S extends T['status']>(
  result: T,
  status: S,
): asserts result is T & { status: S } {
  expect(result.status).toBe(status);
}

export function taskRequest(operation_id: string, title: string) {
  return { operation_id, type_code: 'TASK' as const, title };
}
