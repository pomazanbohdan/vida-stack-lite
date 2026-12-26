import * as fs from 'node:fs';
import path from 'node:path';
import { expect, mock } from 'bun:test';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';

const originalFsExports = { ...fs };

type RepairFileOwner = 'plan' | 'lock' | 'journal' | 'pending';

type Fault = { readonly value: unknown };

interface RepairFilesystemFaults {
  readonly owner: RepairFileOwner;
  readonly openCollision?: string;
  readonly afterRename?: string;
  readonly lstat?: Fault;
  readonly write?: Fault;
  readonly fsync?: Fault;
  readonly close?: Fault;
  readonly unlink?: Fault;
}

function fileOwner(file: string, root: string): RepairFileOwner | null {
  const absolute = path.resolve(file);

  if (!absolute.startsWith(`${path.resolve(root)}${path.sep}`)) return null;
  const name = path.basename(absolute);

  if (name === 'repair-plan.v1.json') return 'plan';

  if (name === 'repair-lock.v1.json') return 'lock';

  if (name === 'repair-journal.v1.jsonl') return 'journal';

  if (name.includes('.pending-')) return 'pending';

  return null;
}

export async function injectRepairFilesystemFaults(
  root: string,
  faults: RepairFilesystemFaults,
): Promise<{
  readonly events: string[];
  restore(): Promise<void>;
}> {
  const descriptors = new Map<number, string>();
  const events: string[] = [];
  let renameInjected = false;

  const replacement = {
    ...originalFsExports,
    lstatSync: (...args: Parameters<typeof fs.lstatSync>) => {
      if (fileOwner(String(args[0]), root) === faults.owner && faults.lstat) {
        events.push('lstat');
        throw faults.lstat.value;
      }

      return originalFsExports.lstatSync(...args);
    },
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      if (fileOwner(String(args[0]), root) === faults.owner && faults.openCollision !== undefined) {
        originalFsExports.writeFileSync(args[0], faults.openCollision, { flag: 'wx' });
        events.push('open-collision');
      }

      const fd = originalFsExports.openSync(...args);

      if (fileOwner(String(args[0]), root) !== null) descriptors.set(fd, String(args[0]));

      return fd;
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      const target = isNumberValue(args[0]) ? descriptors.get(args[0]) : undefined;

      if (target && fileOwner(target, root) === faults.owner && faults.write) {
        events.push('write');
        throw faults.write.value;
      }

      return originalFsExports.writeFileSync(...args);
    },
    fsyncSync: (...args: Parameters<typeof fs.fsyncSync>) => {
      const target = descriptors.get(args[0]);

      if (target && fileOwner(target, root) === faults.owner && faults.fsync) {
        events.push('fsync');
        throw faults.fsync.value;
      }

      return originalFsExports.fsyncSync(...args);
    },
    closeSync: (...args: Parameters<typeof fs.closeSync>) => {
      const target = descriptors.get(args[0]);
      const owner = target ? fileOwner(target, root) : null;
      originalFsExports.closeSync(...args);
      descriptors.delete(args[0]);

      if (owner === faults.owner && faults.close) {
        events.push('close');
        throw faults.close.value;
      }
    },
    unlinkSync: (...args: Parameters<typeof fs.unlinkSync>) => {
      if (fileOwner(String(args[0]), root) === faults.owner && faults.unlink) {
        events.push('unlink');
        throw faults.unlink.value;
      }

      return originalFsExports.unlinkSync(...args);
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      originalFsExports.renameSync(...args);

      if (!renameInjected && fileOwner(String(args[0]), root) === faults.owner && faults.afterRename !== undefined) {
        renameInjected = true;
        originalFsExports.writeFileSync(args[0], faults.afterRename, { flag: 'wx' });
        events.push('rename-then-foreign');
      }
    },
  };

  await mock.module('node:fs', () => replacement);

  return {
    events,
    async restore() {
      await mock.module('node:fs', () => originalFsExports);
    },
  };
}

export type RepairCallOutcome<T> =
  | { readonly threw: false; readonly value: T }
  | { readonly threw: true; readonly error: unknown };

export async function repairCallOutcome<T>(call: () => Promise<T>): Promise<RepairCallOutcome<T>> {
  try {
    return { threw: false, value: await call() };
  } catch (error) {
    return { threw: true, error };
  }
}

function flattenRepairErrors(errors: readonly unknown[]): unknown[] {
  return errors.flatMap((error) => {
    if (!(error instanceof AggregateError) || !Array.isArray(error.errors)) return [error];

    return flattenRepairErrors(error.errors);
  });
}

export function expectRepairFailures(outcome: RepairCallOutcome<unknown>, expected: readonly unknown[]): void {
  if (!outcome.threw) throw new Error('injected filesystem failure unexpectedly returned a result');
  const failures = flattenRepairErrors([outcome.error]);
  expect(failures).toHaveLength(expected.length);
  expected.forEach((failure, index) => expect(failures[index]).toBe(failure));
}
