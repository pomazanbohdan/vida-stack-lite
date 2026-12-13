function isUnknownFunction(value: (...args: never[]) => unknown): value is (...args: unknown[]) => unknown {
  return typeof value === 'function';
}

export function callWithUntrustedArguments(target: (...args: never[]) => unknown, args: readonly unknown[]): unknown {
  if (!isUnknownFunction(target)) throw new TypeError('untrusted call target is not a function');

  const result: unknown = target.call(undefined, ...args);

  return result;
}
