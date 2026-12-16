/**
 * Runtime config error/constants leaf: RuntimeConfigError, the config
 * byte/depth/node budgets, and the two assertion helpers that throw it,
 * moved verbatim from runtime-config.ts (lane B-E20bz66, SCC config A1
 * error leaf). The four formerly module-private symbols gained only the
 * export prefix. The former owner and every former importer import the
 * moved surface from this leaf; it keeps no imports at all, so it cannot
 * take part in a config-cluster cycle and RuntimeConfigError keeps one
 * class identity.
 */

export const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
export const MAX_CONFIG_DEPTH = 64;
export const MAX_SNAPSHOT_NODES = 50_000;

export class RuntimeConfigError extends Error {
  readonly code = 'GAP-RUNTIME-CONFIG-001';

  constructor(message: string) {
    super(message);
    this.name = 'RuntimeConfigError';
  }
}

export function assertCondition(condition: boolean, message: string): asserts condition {
  if (!condition) throw new RuntimeConfigError(message);
}

export function assertSnapshotDataDescriptor(
  descriptor: PropertyDescriptor | undefined,
  label: string,
  enumerable = true,
): asserts descriptor is PropertyDescriptor {
  assertCondition(descriptor !== undefined, label + ' must contain own data properties');
  assertCondition(Object.hasOwn(descriptor, 'value'), label + ' must contain own data properties');
  assertCondition(!enumerable || descriptor.enumerable === true, label + ' must contain own data properties');
}
