import { Database } from 'bun:sqlite';
import { HostStateStore } from '../../src/host-state.ts';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { identity, registerHostStateFixtureHooks, root, workspace } from './host-state-test-shared.ts';
import { type OwnerRecoveryContext } from './owner-recovery-fixture.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

const ownerRecoveryContext: OwnerRecoveryContext = {
  get store() {
    return store;
  },
  get identity() {
    return identity;
  },
  get root() {
    return root;
  },
  get database() {
    return database;
  },
  get workspace() {
    return workspace;
  },
};

function isDatabaseClose(value: unknown): value is Database['close'] {
  return isFunctionValue(value);
}

function preserveFixture(reason: typeof preserveHostFixtureRoot) {
  preserveHostFixtureRoot = reason;
}

function installHostHooks() {
  registerHostStateFixtureHooks({
    getStore: () => store,
    setStore: (value) => {
      store = value;
    },
    getDatabase: () => database,
    setDatabase: (value) => {
      database = value;
    },
    getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
    setPreserveHostFixtureRoot: (value) => {
      preserveHostFixtureRoot = value;
    },
  });
}

export { installHostHooks, store, database, isDatabaseClose, preserveFixture, ownerRecoveryContext };
