import { mock } from 'bun:test';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';

type RuntimeInitializationModule = typeof import('../../src/runtime-initialization.ts');

const hostStateModuleUrl = new URL('../../src/host-state.ts', import.meta.url).href;
const originalHostStateExports = Object.freeze({ HostStateStore, openHostStateDatabase });
let generation = 0;

function isRuntimeInitializationModule(value: unknown): value is RuntimeInitializationModule {
  return (
    isRecord(value) &&
    isFunctionValue(value.bindRuntimeInitialization) &&
    isFunctionValue(value.RuntimeInitializationBindingError)
  );
}

/**
 * Load an isolated runtime-initialization instance. A query specifier is used because Bun's
 * require.cache entry for an ESM import depends on which test files loaded its dependencies
 * first. HostStateStore stays pinned: after mock.module Bun can re-evaluate host-state,
 * which would make the reloaded module distrust the caller's store.
 */
export async function loadFreshRuntimeInitializationModule(): Promise<RuntimeInitializationModule> {
  await mock.module(hostStateModuleUrl, () => originalHostStateExports);
  generation += 1;

  const fresh: unknown = await import('../../src/runtime-initialization.ts?fresh=' + String(generation));

  if (!isRuntimeInitializationModule(fresh)) throw new Error('Runtime initialization module was not reloaded');

  return fresh;
}
