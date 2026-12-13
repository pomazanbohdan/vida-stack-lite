function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return typeof value === 'function';
}

/** Read caught error data without assigning runtime authority. */
export function readCliErrorProperty(error: unknown, key: string): unknown {
  let current: unknown = error;

  while (current !== null && (typeof current === 'object' || typeof current === 'function')) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;
      const getter: unknown = descriptor.get;

      if (!isUnknownFunction(getter)) return undefined;

      return getter.call(error);
    }

    current = Object.getPrototypeOf(current);
  }

  return undefined;
}
