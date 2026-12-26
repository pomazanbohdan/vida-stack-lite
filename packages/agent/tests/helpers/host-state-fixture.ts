import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import {
  fixture,
  identity,
  maintenanceVerifier,
  quiesceImportedState,
  registerHostStateFixtureHooks,
  root,
  sourceLeaseConfig,
  workspace,
  type HostStateFixtureHookAccessors,
} from './host-state-test-shared.ts';

class HostStateFixture {
  store!: HostStateStore;
  database!: Database;
  preserveRoot: ReturnType<HostStateFixtureHookAccessors['getPreserveHostFixtureRoot']> = false;
  readonly identity = identity;
  readonly workspace = workspace;

  seedQuiescentWork(
    id: string,
    projectIds: string[],
    workspaceId: string = workspace,
    repositoryId: string = 'project-repository',
  ) {
    const work = fixture(id).nextWork;
    work.workspace_id = workspaceId;
    work.binding.repository_id = repositoryId;
    work.binding.project_ids = projectIds;
    work.lease = null;
    work.execution.status = 'suspended';
    const key = JSON.stringify([repositoryId, projectIds, work.binding.integrations_digest, id]);
    this.database
      .query<never, SQLQueryBindings[]>('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
      .run(workspaceId, 'work', key, work.revision, canonicalJson(work), canonicalJsonDigest(work));
  }

  workingStore(handle = this.database) {
    return new HostStateStore(handle, workspace, undefined, undefined, undefined, maintenanceVerifier, root);
  }

  get root() {
    return root;
  }

  get sourceLeaseConfig() {
    return sourceLeaseConfig;
  }
}

export function registerHostStateFixture() {
  const fixture = new HostStateFixture();
  registerHostStateFixtureHooks({
    getStore: () => fixture.store,
    setStore: (value) => {
      fixture.store = value;
    },
    getDatabase: () => fixture.database,
    setDatabase: (value) => {
      fixture.database = value;
    },
    getPreserveHostFixtureRoot: () => fixture.preserveRoot,
    setPreserveHostFixtureRoot: (value) => {
      fixture.preserveRoot = value;
    },
  });

  return fixture;
}

export function quiescedFixtureSeed() {
  const seed = fixture();
  quiesceImportedState([seed.nextWork], seed.nextLedger);

  return seed;
}
