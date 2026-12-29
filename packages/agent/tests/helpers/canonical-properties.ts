export function observedGetter(counter: { calls: number }) {
  return {
    enumerable: true,
    get() {
      counter.calls += 1;

      return 1;
    },
  };
}

export function withRestoredOwnProperty<Target extends object, T>(
  target: Target,
  key: PropertyKey,
  operation: () => T,
): T {
  const original = Object.getOwnPropertyDescriptor(target, key);

  function restore() {
    if (original !== undefined) Object.defineProperty(target, key, original);
    else if (!Reflect.deleteProperty(target, key)) throw new Error(`could not restore absent ${String(key)} property`);
  }

  let result: T;

  try {
    result = operation();
  } catch (operationError) {
    try {
      restore();
    } catch (restorationError) {
      throw new AggregateError([operationError, restorationError], 'operation and intrinsic restoration both failed', {
        cause: restorationError,
      });
    }

    throw operationError;
  }

  restore();

  return result;
}
