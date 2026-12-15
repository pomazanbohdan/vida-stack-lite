import { createRequire } from 'node:module';
import path from 'node:path';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';

export type NativePathArgs = [sourceRootFd: number, sourceRelPath: string, targetRootFd: number, targetRelPath: string];

export type NativeBinding = { readonly renameNoReplace: (...args: NativePathArgs) => void };

const nativeRequire = createRequire(import.meta.url);

function isNativeBinding(value: unknown): value is NativeBinding {
  return (
    isObjectValue(value) && value !== null && 'renameNoReplace' in value && typeof value.renameNoReplace === 'function'
  );
}

export function nativeBinding(): NativeBinding {
  const entry = nativeRequire.resolve('@openclaw/fs-safe');
  const packageRoot = path.resolve(path.dirname(entry), '..');
  const nativeModule: unknown = nativeRequire(path.join(packageRoot, 'dist', 'native.js'));

  if (!isObjectValue(nativeModule) || nativeModule === null || !('getNativeBinding' in nativeModule))
    throw new TypeError('fs-safe native module has no binding accessor');

  if (typeof nativeModule.getNativeBinding !== 'function')
    throw new TypeError('fs-safe native binding accessor is invalid');
  const binding: unknown = nativeModule.getNativeBinding.call(nativeModule);

  if (!isNativeBinding(binding)) throw new TypeError('fs-safe native binding has no no-replace rename');

  return binding;
}
