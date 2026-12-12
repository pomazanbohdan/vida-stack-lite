export type OwnedCleanupStatus = 'removed' | 'missing' | 'identity-mismatch' | 'indeterminate' | 'cleanup-failed';

export async function withOwnedHandle<T>(handle: { close(): Promise<void> }, operation: () => Promise<T>): Promise<T> {
  const failures: unknown[] = [];
  let result: { value: T } | undefined;

  try {
    result = { value: await operation() };
  } catch (error) {
    failures.push(error);
  }

  try {
    await handle.close();
  } catch (error) {
    failures.push(error);
  }

  if (failures.length > 1)
    throw new AggregateError(failures, 'Operation and handle close failed', { cause: failures[0] });

  if (result === undefined || failures.length === 1) throw failures[0];

  return result.value;
}

/** Retain every cleanup failure and the original operation error without deleting uncertain paths. */
export function completeOwnedCleanup(
  cleanups: readonly (() => OwnedCleanupStatus | undefined)[],
  primaryFailure?: { readonly error: unknown },
): void {
  const failures: unknown[] = [];

  for (const cleanup of cleanups) {
    try {
      const status = cleanup();

      if (status !== undefined && status !== 'removed' && status !== 'missing')
        failures.push(new Error(`Owned staging cleanup did not complete: ${status}`));
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0)
    throw new AggregateError(
      primaryFailure === undefined ? failures : [primaryFailure.error, ...failures],
      'Operation has unresolved owned staging cleanup',
    );
}
