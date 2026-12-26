import { expect, spyOn } from 'bun:test';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { configureFsSafeNative, getFsSafeNativeConfig } from '@openclaw/fs-safe';
import { isFunctionValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { isUnknownFunction } from './windows-live-fs-probes.ts';

type NativeBinding = {
  openBeneath: (rootFd: number, relative: string, flags: number) => { fd: number; containment: string };
  renameNoReplace: (...args: [number, string, number, string]) => void;
  renameReplace: (...args: [number, string, number, string]) => void;
  mkdirBeneath: (rootFd: number, relative: string, mode: number) => void;
  fstatIdentity: (fd: number) => {
    readonly dev: number;
    readonly ino: number;
    readonly mode: number;
    readonly nlink: number;
    readonly size: number;
    readonly isFile: boolean;
    readonly isDirectory: boolean;
    readonly isSymbolicLink: boolean;
  };
  sha256File: (fd: number) => Promise<{ readonly bytes: number; readonly digest: string }>;
};

type NativeModule = { getNativeBinding: () => NativeBinding | undefined };

function isBinding(value: unknown): value is NativeBinding {
  return (
    isObjectValue(value) &&
    value !== null &&
    'openBeneath' in value &&
    isFunctionValue(value.openBeneath) &&
    'renameNoReplace' in value &&
    isFunctionValue(value.renameNoReplace) &&
    'renameReplace' in value &&
    isFunctionValue(value.renameReplace) &&
    'mkdirBeneath' in value &&
    isFunctionValue(value.mkdirBeneath) &&
    'fstatIdentity' in value &&
    isFunctionValue(value.fstatIdentity) &&
    'sha256File' in value &&
    isFunctionValue(value.sha256File)
  );
}

function isNativeModule(value: unknown): value is NativeModule {
  if (
    !isObjectValue(value) ||
    value === null ||
    !('getNativeBinding' in value) ||
    !isFunctionValue(value.getNativeBinding)
  )
    return false;
  const getNativeBinding: unknown = value.getNativeBinding;

  if (!isUnknownFunction(getNativeBinding)) return false;
  const binding: unknown = getNativeBinding.call(value);

  return isBinding(binding);
}

export function nativeModule(): NativeModule {
  const require = createRequire(import.meta.url);
  const entry = realpathSync(require.resolve('@openclaw/fs-safe'));
  const value: unknown = require(path.join(path.dirname(entry), 'native.js'));

  if (!isNativeModule(value)) throw new Error('Native binding unavailable');

  return value;
}

export function nativeBinding(native = nativeModule()) {
  const binding = native.getNativeBinding();

  if (!binding) throw new Error('Native binding unavailable');

  return binding;
}

type Attempt = () => void | Promise<void>;

// An environment flip can be masked by a programmatic override from another custody suite.
export async function withNativeDisabled(attempt: Attempt) {
  const prior = getFsSafeNativeConfig();

  try {
    configureFsSafeNative({ mode: 'off' });
    await attempt();
  } finally {
    configureFsSafeNative(prior);
  }
}

export async function withForeignBinding(attempt: Attempt) {
  const native = nativeModule();
  const binding = nativeBinding(native);
  let opens = 0;

  const foreign: NativeBinding = {
    renameNoReplace: binding.renameNoReplace,
    renameReplace: binding.renameReplace,
    mkdirBeneath: binding.mkdirBeneath,
    fstatIdentity: binding.fstatIdentity,
    sha256File: binding.sha256File,
    openBeneath: (fd, relative, flags) => {
      opens++;

      return binding.openBeneath(fd, relative, flags);
    },
  };

  const accessor = spyOn(native, 'getNativeBinding').mockReturnValue(foreign);

  try {
    await attempt();
    expect(accessor).not.toHaveBeenCalled();
    expect(opens).toBe(0);
  } finally {
    accessor.mockRestore();
  }
}

export async function withChangedMethod(attempt: Attempt) {
  const binding = nativeBinding();
  const original = binding.openBeneath;
  let opens = 0;
  binding.openBeneath = (fd, relative, flags) => {
    opens++;

    return original(fd, relative, flags);
  };

  try {
    await attempt();
    expect(opens).toBe(0);
  } finally {
    binding.openBeneath = original;
  }
}

export function cachedWindowsModule(which: 'js' | 'native') {
  const require = createRequire(import.meta.url);
  const packageRoot = path.resolve(path.dirname(realpathSync(require.resolve('@openclaw/fs-safe'))), '..');
  const jsKey = require.resolve(path.join(packageRoot, 'dist', 'native.js'));
  const key = which === 'js' ? jsKey : realpathSync(createRequire(jsKey).resolve('@openclaw/fs-safe-win32-x64-msvc'));
  const original = require.cache[key];

  if (!original) throw new Error('Qualified module cache entry unavailable');

  return { cache: require.cache, key, original };
}
