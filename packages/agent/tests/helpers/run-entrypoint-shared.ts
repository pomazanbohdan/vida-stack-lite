import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { isFunctionValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import type { HostStateStore, WorkIdentity, WorkState } from '../../src/host-state.ts';

export function requireTypedFunction<T>(value: unknown, label: string): asserts value is T {
  if (!isFunctionValue(value)) throw Error(label);
}

export type UnknownCallable = (this: unknown, ...args: unknown[]) => void;

export function isUnknownCallable(value: unknown): value is UnknownCallable {
  return isFunctionValue(value);
}

export function proxyForwardedValue(target: unknown, key: PropertyKey, receiver: unknown): unknown {
  let current: object | null = (isObjectValue(target) && target !== null) || isFunctionValue(target) ? target : null;

  while (current !== null) {
    const descriptor: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) {
        const value: unknown = descriptor.value;

        return value;
      }

      const getter: unknown = descriptor.get;

      return isUnknownCallable(getter) ? getter.call(receiver) : undefined;
    }

    const prototype: unknown = Object.getPrototypeOf(current);

    current = prototype !== null && (isObjectValue(prototype) || isFunctionValue(prototype)) ? prototype : null;
  }

  return undefined;
}

export async function runSuccessfully(args: readonly string[]): Promise<Awaited<ReturnType<typeof run>>> {
  let result: Awaited<ReturnType<typeof run>> | undefined;
  await assert.doesNotReject(async () => {
    result = await run([...args]);
  });
  assert.notEqual(result, undefined, 'run target resolved without a result');

  if (result === undefined) throw Error('run target resolved without a result');

  return result;
}

export function requireFixtureWorkState(store: HostStateStore, identity: WorkIdentity): WorkState {
  const state = store.readHostStateSnapshot(identity).work;

  if (!state) throw Error('fixture work state is missing');

  return state;
}

export interface QuerySpyHandle {
  mockRestore(): void;
}

export const repositoryRoot = mkdtempSync(path.join(tmpdir(), 'vida-run-uninitialized-'));
