import { isFunctionValue, isObjectValue } from '../src/contracts/predicate-primitives.ts';

interface CliErrorFields {
  readonly message?: unknown;
  readonly cliCode?: unknown;
  readonly code?: unknown;
  readonly details?: unknown;
  readonly timedOut?: unknown;
  readonly exitCode?: unknown;
}

function supportsPropertyRead(value: unknown): value is CliErrorFields {
  return value !== null && (isObjectValue(value) || isFunctionValue(value));
}

export function readCliErrorProperty(error: unknown, key: keyof CliErrorFields): unknown {
  return supportsPropertyRead(error) ? error[key] : undefined;
}
