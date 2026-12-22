import { expect, mock } from 'bun:test';
import * as fs from 'node:fs';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';
import { retainedSourceCorrectionFixture, sourceCorrectionRebindWithNative } from './runtime-config-rebind-fixture.ts';

const originalFsExports = { ...fs };

type CloseRegressionStage =
  | { readonly kind: 'not-run' }
  | { readonly kind: 'succeeded' }
  | { readonly kind: 'failed'; readonly error: Error };

type CloseRegressionOutcome =
  | { readonly kind: 'not-run' }
  | { readonly kind: 'returned'; readonly value: unknown }
  | { readonly kind: 'threw'; readonly error: Error };

export async function runWithReadAndCloseErrors(
  fixture: Awaited<ReturnType<typeof retainedSourceCorrectionFixture>>,
  targetPath: string,
  bodyError: Error | undefined,
): Promise<{
  readonly setup: CloseRegressionStage;
  readonly operation: CloseRegressionOutcome;
  readonly restoration: CloseRegressionStage;
  readonly events: readonly string[];
  readonly closeError: Error;
}> {
  const closeError = Error('injected descriptor close failure');
  const events: string[] = [];
  let targetFd: number | undefined;
  let setup: CloseRegressionStage = { kind: 'not-run' };
  let operation: CloseRegressionOutcome = { kind: 'not-run' };
  let restoration: CloseRegressionStage = { kind: 'not-run' };

  try {
    try {
      const target = originalFsExports.statSync(targetPath, { bigint: true });

      const readSyncImpl = (...args: Parameters<typeof fs.readSync>): number => {
        const fd = args[0];
        const descriptor = originalFsExports.fstatSync(fd, { bigint: true });

        if (descriptor.dev === target.dev && descriptor.ino === target.ino) {
          targetFd = fd;
          events.push('target-read');
          throw bodyError;
        }

        const rawCount = originalFsExports.readSync(...args);

        if (!isNumberValue(rawCount)) throw new TypeError('readSync did not return a byte count');

        return rawCount;
      };

      const closeSyncImpl = (...args: Parameters<typeof fs.closeSync>): void => {
        const fd = args[0];

        if (fd === targetFd) {
          targetFd = undefined;
          originalFsExports.closeSync(...args);
          events.push('real-close-completed');
          events.push('injected-close-error');
          throw closeError;
        }

        originalFsExports.closeSync(...args);
      };

      const replacement = { ...originalFsExports, readSync: readSyncImpl, closeSync: closeSyncImpl };

      await mock.module('node:fs', () => replacement);
      const runner = await sourceCorrectionRebindWithNative(fixture.native.runtime);
      setup = { kind: 'succeeded' };

      try {
        operation = {
          kind: 'returned',
          value: await fixture.read(runner),
        };
      } catch (error) {
        operation = {
          kind: 'threw',
          error: error instanceof Error ? error : new Error('fixture operation failed'),
        };
      }
    } catch (error) {
      setup = {
        kind: 'failed',
        error: error instanceof Error ? error : new Error('filesystem mock setup failed'),
      };
    }
  } finally {
    try {
      await mock.module('node:fs', () => originalFsExports);
      restoration = { kind: 'succeeded' };
    } catch (error) {
      restoration = {
        kind: 'failed',
        error: error instanceof Error ? error : new Error('filesystem mock restoration failed'),
      };
    }
  }

  return { setup, operation, restoration, events, closeError };
}

export function expectCloseRegression(
  result: Awaited<ReturnType<typeof runWithReadAndCloseErrors>>,
  bodyError: Error | undefined,
): void {
  expect(result.setup.kind).toBe('succeeded');
  expect(result.restoration.kind).toBe('succeeded');
  expect(result.events).toEqual(['target-read', 'real-close-completed', 'injected-close-error']);
  expect(result.operation.kind).toBe('threw');

  if (result.operation.kind !== 'threw') return;
  expect(result.operation.error).toBeInstanceOf(AggregateError);

  if (!(result.operation.error instanceof AggregateError)) return;
  expect(Array.isArray(result.operation.error.errors)).toBe(true);
  expect(result.operation.error.errors).toHaveLength(2);
  expect(result.operation.error.errors[0]).toBe(bodyError);
  expect(result.operation.error.errors[1]).toBe(result.closeError);
}
