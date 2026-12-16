import { isFunctionValue, isObjectValue } from '../src/contracts/predicate-primitives.ts';
function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return isFunctionValue(value);
}

/** Read caught error data without assigning runtime authority. */
export function readCliErrorProperty(error: unknown, key: string): unknown {
  let current: unknown = error;

  while (current !== null && (isObjectValue(current) || isFunctionValue(current))) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;

      // KEEP unbound reference: the getter is detached intentionally and invoked below via
      // .call(error) with the explicit receiver. The flagged read is the lib descriptor.get
      // property; no annotation-only fix covers it, so this src site keeps the descriptor walk.
      const getter: unknown = descriptor.get;

      if (!isUnknownFunction(getter)) return undefined;

      return getter.call(error);
    }

    current = Object.getPrototypeOf(current);
  }

  return undefined;
}
