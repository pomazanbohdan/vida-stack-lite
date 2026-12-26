import { mock } from 'bun:test';
import type fs from 'node:fs';
import { realpathSync, type BigIntStats } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  isBigIntValue,
  isNumberValue,
  isStringValue,
  isFunctionValue,
  isObjectValue,
} from '../../src/contracts/predicate-primitives.ts';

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
function readPropertyValue(target: unknown, key: string | symbol, receiver: unknown): unknown {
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

function invokeUnknownFunction(target: unknown, receiver: unknown, args: unknown[]): unknown {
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

  function route<Method extends FsProbeState[keyof FsProbeState]>(target: Method, active: () => Method) {
    return new Proxy(target, {
      apply(_target, receiver, args: unknown[]) {
        return invokeUnknownFunction(active(), receiver, args);
      },
    });
  }

  const routedFstat = route(realFs.fstatSync, () => state.activeFstat);
  const routedLstat = route(realFs.lstatSync, () => state.activeLstat);
  const routedRead = route(realFs.readSync, () => state.activeRead);

  // The product's async fd IO promisifies the node:fs callback read (tsuka-async G2/G6);
  // route it through the same active probes so attestation fault injection covers the
  // async read path with identical fault semantics.
  const routedReadCallback = new Proxy(realFs.read, {
    apply(_target, _receiver, args: unknown[]): void {
      // SAFETY: the Proxy target is node:fs read, whose callback signature is fixed; the six-element tuple mirrors it exactly.
      const [fd, buffer, offset, length, position, callback] = args as ReadCallbackArgs;

      try {
        const bytesRead = invokeUnknownFunction(state.activeRead, realFs, [fd, buffer, offset, length, position]);

        if (!isNumberValue(bytesRead)) throw new Error('Expected readSync byte count');
        callback(null, bytesRead, buffer);
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)));
      }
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

type AttestationFault =
  | 'observe'
  | 'bytes'
  | 'short-eof'
  | 'leaf-identity'
  | 'root-identity'
  | 'postread'
  | 'growth'
  | 'truncation'
  | 'oversize'
  | 'hardlink'
  | 'parent-identity'
  | 'stat-error';

// Synthetic metadata and read faults exercise guards, not physical Windows race containment.
export function instrumentWindowsAttestation(
  probes: FsProbeState,
  manifest: readonly string[],
  fault: AttestationFault,
  fixture?: { root: string; relative: string },
  onLeafRead?: () => void,
) {
  const require = createRequire(import.meta.url);

  const packageRoot =
    fixture?.root ?? path.resolve(path.dirname(realpathSync(require.resolve('@openclaw/fs-safe'))), '..');

  const relative = fixture?.relative ?? manifest.find((file) => file !== 'package.json');

  if (!relative) throw new Error('No attested runtime file');
  const leafPath = path.join(packageRoot, relative);
  const leaf = probes.realLstat(leafPath, { bigint: true });

  const directories = fixture
    ? [probes.realLstat(packageRoot, { bigint: true }), probes.realLstat(path.dirname(leafPath), { bigint: true })]
    : [];

  const directoryFds = new Set<number>();

  if (!leaf.isFile() || leaf.size === 0n) throw new Error('Expected a nonempty regular attested leaf');
  let leafFd: number | undefined;
  let leafStats = 0;
  let reads = 0;
  let injected = false;

  const isBigStats = (value: unknown): value is BigIntStats =>
    isObjectValue(value) &&
    value !== null &&
    'dev' in value &&
    isBigIntValue(value.dev) &&
    'ino' in value &&
    isBigIntValue(value.ino);

  const modify = (stats: BigIntStats, key: 'ino' | 'nlink' | 'ctimeNs' | 'size'): BigIntStats =>
    new Proxy(stats, {
      get(target, property, receiver) {
        if (property === key) {
          injected = true;

          if (key === 'nlink') return 2n;

          if (key === 'size' && fault === 'oversize') return 64n * 1024n * 1024n + 1n;

          return target[key] + (fault === 'truncation' ? -1n : 1n);
        }

        return readPropertyValue(target, property, receiver);
      },
    });

  const probeFstat = new Proxy(probes.realFstat, {
    apply(target, receiver, args: unknown[]): unknown {
      const value: unknown = invokeUnknownFunction(target, receiver, args);

      if (!isBigStats(value) || !isNumberValue(args[0])) return value;

      if (directories.some((directory) => directory.dev === value.dev && directory.ino === value.ino)) {
        directoryFds.add(args[0]);

        if (fault === 'parent-identity' && directories[1]?.ino === value.ino) return modify(value, 'ino');
      }

      if (value.dev !== leaf.dev || value.ino !== leaf.ino) return value;
      leafFd = args[0];
      leafStats++;

      if (fault === 'stat-error') {
        injected = true;
        throw new Error('injected leaf metadata failure');
      }

      if (fault === 'hardlink') return modify(value, 'nlink');

      if (fault === 'oversize' || ((fault === 'growth' || fault === 'truncation') && leafStats === 2))
        return modify(value, 'size');

      if (fault === 'postread' && leafStats === 2) return modify(value, 'ctimeNs');

      return value;
    },
  });

  const probeLstat = new Proxy(probes.realLstat, {
    apply(target, receiver, args: unknown[]): unknown {
      const value: unknown = invokeUnknownFunction(target, receiver, args);

      if (leafFd === undefined || !isBigStats(value) || !isStringValue(args[0])) return value;

      const targetPath = path.resolve(args[0]);

      if (fault === 'root-identity' && targetPath === packageRoot) return modify(value, 'ino');

      if (targetPath !== leafPath) return value;

      if (fault === 'leaf-identity') return modify(value, 'ino');

      if (fault === 'hardlink') return modify(value, 'nlink');

      if (fault === 'oversize') return modify(value, 'size');

      return value;
    },
  });

  const probeRead = new Proxy(probes.realRead, {
    apply(target, receiver, args: unknown[]) {
      if (leafFd === undefined || args[0] !== leafFd) return invokeUnknownFunction(target, receiver, args);

      reads++;

      if (fault === 'short-eof') {
        injected = true;

        return 0;
      }

      const result: unknown = invokeUnknownFunction(target, receiver, args);
      onLeafRead?.();

      if (
        fault === 'bytes' &&
        !injected &&
        isNumberValue(result) &&
        result > 0 &&
        Buffer.isBuffer(args[1]) &&
        isNumberValue(args[2])
      ) {
        args[1].writeUInt8(args[1].readUInt8(args[2]) ^ 1, args[2]);
        injected = true;
      }

      return result;
    },
  });

  probes.activeFstat = probeFstat;
  probes.activeLstat = probeLstat;
  probes.activeRead = probeRead;

  return {
    observed: () => ({ leafFd, leafStats, reads, injected, directoryFds: [...directoryFds] }),
    restore: () => {
      if (probes.activeRead === probeRead) probes.activeRead = probes.realRead;

      if (probes.activeLstat === probeLstat) probes.activeLstat = probes.realLstat;

      if (probes.activeFstat === probeFstat) probes.activeFstat = probes.realFstat;
    },
  };
}
