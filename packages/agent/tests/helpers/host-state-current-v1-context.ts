import { Database } from 'bun:sqlite';
import { HostStateStore } from '../../src/host-state.ts';
import {
  attemptRequest,
  commitHostState,
  fixture,
  type HostStateFixtureHookAccessors,
} from './host-state-test-shared.ts';

export let database!: Database;
export let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

export const hostFixture: HostStateFixtureHookAccessors = {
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
};

export function startAttempt() {
  commitHostState(fixture());

  return store.claimWorkflowAttempt(attemptRequest());
}
