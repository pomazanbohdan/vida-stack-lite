import { isFunctionValue } from '../../src/contracts/predicate-primitives.js';

export function captureMethod<T extends object, K extends keyof T>(receiver: T, key: K): T[K] {
  const method = receiver[key];

  if (!isFunctionValue(method)) throw new TypeError('Expected a callable method');

  return method;
}
