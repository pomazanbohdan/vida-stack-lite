import { expect } from 'bun:test';
import type { HostStateStore, WorkIdentity } from '../../src/host-state.js';
import { assertAdmittedRuntimeCodeCurrent } from '../../src/orchestration/admitted-session-execution.js';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';

type UnknownCallable = (this: unknown, ...args: unknown[]) => unknown;

function isUnknownCallable(value: unknown): value is UnknownCallable {
  return typeof value === 'function';
}

function proxyForwardedValue(target: unknown, key: PropertyKey, receiver: unknown): unknown {
  let current: object | null =
    (isObjectValue(target) && target !== null) || typeof target === 'function' ? target : null;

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

    current = prototype !== null && (isObjectValue(prototype) || typeof prototype === 'function') ? prototype : null;
  }

  return undefined;
}

/** Observe genuine persisted Host reads without replacing data or authority. */
export function assertAdmittedRuntimeWithSingleSnapshot(
  repositoryRoot: string,
  store: HostStateStore,
  identity: WorkIdentity,
): ReturnType<typeof assertAdmittedRuntimeCodeCurrent> {
  const reads = { paired: 0, host: 0, journal: 0 };

  const observed = new Proxy(store, {
    get(target, key) {
      const value: unknown = proxyForwardedValue(target, key, target);

      if (!isUnknownCallable(value)) return value;

      return (...args: unknown[]): unknown => {
        if (key === 'readWorkSessionSnapshot') reads.paired += 1;
        else if (key === 'readHostStateSnapshot') reads.host += 1;
        else if (key === 'readWorkSessionJournal') reads.journal += 1;
        // Host private fields and internal checks retain their actual owner.

        return value.call(target, ...args);
      };
    },
  });

  const result = assertAdmittedRuntimeCodeCurrent(repositoryRoot, observed, identity);
  expect(reads).toEqual({ paired: 1, host: 0, journal: 0 });

  return result;
}
