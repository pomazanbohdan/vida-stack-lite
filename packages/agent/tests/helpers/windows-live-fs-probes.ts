import { mock } from 'bun:test';
import type fs from 'node:fs';
import { isFunctionValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';

/**
 * Routed node:fs probes for the Windows live-attestation suite (tsuka-async G6 split-out).
 * The suite captures `realFs` before calling `createWindowsLiveFsProbes`; the factory keeps
 * the captured functions and installs the win32 mock.module routing in one place.
 */

export interface FsProbeState {
  realFstat: typeof fs.fstatSync;
  realLstat: typeof fs.lstatSync;
  realRead: typeof fs.readSync;
  activeFstat: typeof fs.fstatSync;
  activeLstat: typeof fs.lstatSync;
  activeRead: typeof fs.readSync;
}

export interface RoutedFs {
  fstatSync: typeof fs.fstatSync;
  lstatSync: typeof fs.lstatSync;
  readSync: typeof fs.readSync;
  read: typeof fs.read;
}

// oxlint-disable-next-line anti-slop/no-unknown-returns -- reflection helper: the routed-fs probe must stay representation-agnostic; every caller checks the value before use.
export function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return isFunctionValue(value);
}

// oxlint-disable-next-line anti-slop/no-unknown-returns -- prototype-chain reader: walks unknown targets and returns the found property; callers validate the result.
export function readPropertyValue(target: unknown, key: string | symbol, receiver: unknown): unknown {
  let current: unknown = target;

  while (current !== null && (isObjectValue(current) || isFunctionValue(current))) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;

      return descriptor.get?.call(receiver);
    }

    current = Object.getPrototypeOf(current);
  }

  return undefined;
}

export function invokeUnknownFunction(target: unknown, receiver: unknown, args: unknown[]): unknown {
  if (!isUnknownFunction(target)) throw new Error('Routed filesystem target is not callable');

  return target.call(receiver, ...args);
}

type ReadCallbackArgs = [
  number,
  Buffer,
  number,
  number,
  number | null,
  (error: Error | null, bytesRead?: number, buffer?: Buffer) => void,
];

export function createWindowsLiveFsProbes(realFs: RoutedFs): FsProbeState {
  const state: FsProbeState = {
    realFstat: realFs.fstatSync,
    realLstat: realFs.lstatSync,
    realRead: realFs.readSync,
    activeFstat: realFs.fstatSync,
    activeLstat: realFs.lstatSync,
    activeRead: realFs.readSync,
  };

  const routedFstat = new Proxy(realFs.fstatSync, {
    apply(_target, receiver, args: unknown[]): unknown {
      return invokeUnknownFunction(state.activeFstat, receiver, args);
    },
  });

  const routedLstat = new Proxy(realFs.lstatSync, {
    apply(_target, receiver, args: unknown[]): unknown {
      return invokeUnknownFunction(state.activeLstat, receiver, args);
    },
  });

  const routedRead = new Proxy(realFs.readSync, {
    apply(_target, receiver, args: unknown[]): unknown {
      return invokeUnknownFunction(state.activeRead, receiver, args);
    },
  });

  // The product's async fd IO promisifies the node:fs callback read (tsuka-async G2/G6);
  // route it through the same active probes so attestation fault injection covers the
  // async read path with identical fault semantics.
  const routedReadCallback = new Proxy(realFs.read, {
    apply(_target, _receiver, args: unknown[]): unknown {
      // SAFETY: the Proxy target is node:fs read, whose callback signature is fixed; the six-element tuple mirrors it exactly.
      const [fd, buffer, offset, length, position, callback] = args as ReadCallbackArgs;

      try {
        const bytesRead = invokeUnknownFunction(state.activeRead, realFs, [fd, buffer, offset, length, position]);

        // SAFETY: readSync resolves to a byte count; the probe wrappers only forward that number.
        callback(null, bytesRead as number, buffer);
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)));
      }

      return undefined;
    },
  });

  if (process.platform === 'win32') {
    void mock.module('node:fs', () => ({
      ...realFs,
      fstatSync: routedFstat,
      lstatSync: routedLstat,
      readSync: routedRead,
      read: routedReadCallback,
      default: {
        ...realFs,
        fstatSync: routedFstat,
        lstatSync: routedLstat,
        readSync: routedRead,
        read: routedReadCallback,
      },
    }));
  }

  return state;
}
