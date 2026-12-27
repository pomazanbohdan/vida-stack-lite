export function isUnknownFunction<T>(value: (...args: never[]) => T): value is (...args: unknown[]) => T;
export function isUnknownFunction<F>(value: F): value is F & ((...args: unknown[]) => unknown);
export function isUnknownFunction<F>(value: F): boolean {
  return typeof value === 'function';
}

export function invokeUntrusted<T>(
  target: (...args: never[]) => T,
  ...invocation: [readonly unknown[]] | [unknown, readonly unknown[]]
): T {
  if (!isUnknownFunction<T>(target)) throw new TypeError('untrusted call target is not a function');

  const [receiver, args] = invocation.length === 1 ? [undefined, invocation[0]] : invocation;

  return target.call(receiver, ...args);
}

export function callWithUntrustedArguments(target: (...args: never[]) => unknown, args: readonly unknown[]): unknown {
  return invokeUntrusted(target, args);
}
