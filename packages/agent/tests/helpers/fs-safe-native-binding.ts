import { createRequire } from 'node:module';
import path from 'node:path';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';

export type NativePathArgs = [sourceRootFd: number, sourceRelPath: string, targetRootFd: number, targetRelPath: string];

export type NativeBinding = { readonly renameNoReplace: (...args: NativePathArgs) => void };

export type ReplacementBinding = {
  openBeneath: (
    root: number,
    file: string,
    flags: number,
  ) => { fd: number; containment: 'kernel-atomic' | 'best-effort' };
  renameReplace: (...args: NativePathArgs) => void;
};

const nativeRequire = createRequire(import.meta.url);

function isNativeBinding(value: unknown): value is NativeBinding {
  return isRecord(value) && isFunctionValue(value.renameNoReplace);
}

function loadBinding<T>(valid: (value: unknown) => value is T, message: string): T {
  const entry = nativeRequire.resolve('@openclaw/fs-safe');
  const packageRoot = path.resolve(path.dirname(entry), '..');
  const nativeModule: unknown = nativeRequire(path.join(packageRoot, 'dist', 'native.js'));

  if (!isRecord(nativeModule) || !isFunctionValue(nativeModule.getNativeBinding))
    throw new TypeError('fs-safe native binding accessor is invalid');

  const binding: unknown = nativeModule.getNativeBinding.call(nativeModule);

  if (!valid(binding)) throw new TypeError(message);

  return binding;
}

export function nativeBinding(): NativeBinding {
  return loadBinding(isNativeBinding, 'fs-safe native binding has no no-replace rename');
}

function isReplacementBinding(value: unknown): value is ReplacementBinding {
  return isRecord(value) && isFunctionValue(value.openBeneath) && isFunctionValue(value.renameReplace);
}

export function replacementBinding(): ReplacementBinding {
  return loadBinding(isReplacementBinding, 'Invalid native replacement binding');
}
