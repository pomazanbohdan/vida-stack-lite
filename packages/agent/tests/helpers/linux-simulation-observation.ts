import {
  isBooleanValue,
  isNumberValue,
  isObjectValue,
  isStringValue,
} from '../../src/contracts/predicate-primitives.ts';

export type SafeAccessSimulationModule = Pick<
  typeof import('../../src/config/safe-repository-access.ts'),
  | 'requireSafeRepositoryAccess'
  | 'detectSafeRepositoryAccess'
  | 'safeRepositoryProviderAvailable'
  | 'SafeRepositoryLockContentionError'
>;

export type ReaderObservation = { missing: number; partial: number; old: number; next: number };

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function readTargetProperty(target: unknown, property: string | symbol, receiver: unknown): unknown {
  if (target === null || (!isObjectValue(target) && typeof target !== 'function')) return undefined;

  let current: object | null = target;

  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, property);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;

      return descriptor.get?.call(receiver);
    }

    const prototype: unknown = Object.getPrototypeOf(current);

    if (prototype === null || (!isObjectValue(prototype) && typeof prototype !== 'function')) return undefined;
    current = prototype;
  }

  return undefined;
}

export function errorCode(error: unknown): string | undefined {
  if (!isObjectValue(error) || error === null || !('code' in error)) return undefined;

  return isStringValue(error.code) ? error.code : undefined;
}

export function isSafeAccessSimulationModule(value: unknown): value is SafeAccessSimulationModule {
  return (
    isObjectValue(value) &&
    value !== null &&
    'requireSafeRepositoryAccess' in value &&
    typeof value.requireSafeRepositoryAccess === 'function' &&
    'detectSafeRepositoryAccess' in value &&
    typeof value.detectSafeRepositoryAccess === 'function' &&
    'safeRepositoryProviderAvailable' in value &&
    isBooleanValue(value.safeRepositoryProviderAvailable) &&
    'SafeRepositoryLockContentionError' in value &&
    typeof value.SafeRepositoryLockContentionError === 'function'
  );
}

export function readObservation(text: string): ReaderObservation {
  const parsed: unknown = JSON.parse(text);

  if (
    !isObjectValue(parsed) ||
    parsed === null ||
    !('missing' in parsed) ||
    !('partial' in parsed) ||
    !('old' in parsed) ||
    !('next' in parsed)
  ) {
    throw new Error('reader returned an invalid observation');
  }

  const { missing, partial, old, next } = parsed;

  if (
    ![missing, partial, old, next].every((value) => isNumberValue(value) && Number.isSafeInteger(value) && value >= 0)
  ) {
    throw new Error('reader returned an invalid observation');
  }

  if (!isNumberValue(missing) || !isNumberValue(partial) || !isNumberValue(old) || !isNumberValue(next)) {
    throw new Error('reader returned an invalid observation');
  }

  return { missing, partial, old, next };
}
