import { describe, expect, spyOn, test } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import {
  closeWorkspaceDatabaseWithAdmission,
  STORAGE_ADMISSION_GATE_FILE,
} from '../../src/config/storage-read-admission.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { withInitialSourceCleanup } from '../helpers/initial-source-work-fixture.ts';
import { makeFreshRepository } from '../helpers/project-upgrade-fixture.ts';
import { governanceCount } from '../helpers/session-ledger-readers.ts';
import { databasePath, fixture, handles, type HostStateSqlRow } from '../helpers/host-state-test-shared.ts';
import { maintenanceBinding, maintenanceStore, maintenanceVerifier } from '../helpers/host-state-test-shared.ts';
import { operationKey, registerHostStateFixtureHooks, requestDigest } from '../helpers/host-state-test-shared.ts';
import { workspace } from '../helpers/host-state-test-shared.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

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

describe('host-owned durable maintenance fence', () => {
  const seedQuiescentWork = (
    id: string,
    projectIds: string[],
    workspaceId: string = workspace,
    repositoryId: string = 'project-repository',
  ) => {
    const work = fixture(id).nextWork;
    work.workspace_id = workspaceId;
    work.binding.repository_id = repositoryId;
    work.binding.project_ids = projectIds;
    work.lease = null;
    work.execution.status = 'suspended';
    const key = JSON.stringify([repositoryId, projectIds, work.binding.integrations_digest, id]);
    database
      .query<never, SQLQueryBindings[]>('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
      .run(workspaceId, 'work', key, work.revision, canonicalJson(work), canonicalJsonDigest(work));
  };

  const withConfiguredHostFixture = async (
    run: (fixture: {
      before: HostStateSqlRow[];
      checked: HostStateStore;
      config: ReturnType<typeof loadRuntimeConfig>;
      configuredRoot: string;
      configuredWorkspace: string;
      opened: Database;
      relative: string;
      rows: { all(): HostStateSqlRow[] };
    }) => void | Promise<void>,
  ) => {
    const deadline = performance.now() + 5_000;
    let ownedRoot: string | undefined;
    let handle: Database | undefined;
    let completed = false;
    await withInitialSourceCleanup(
      async () => {
        const configuredRoot = await makeFreshRepository('vida-configured-host-', {
          includeLocalInstructions: false,
          onRoot: (created) => {
            ownedRoot = created;
            console.info('Configured Host database fixture root: ' + created);
          },
        });

        const config = loadRuntimeConfig(configuredRoot);

        if (config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');
        const relative = config.control.work_root + '/session-handoff.v1.sqlite';
        mkdirSync(path.join(configuredRoot, config.control.work_root), { recursive: true });
        const configuredWorkspace = deriveWorkspaceId(config.repository.repository_id, configuredRoot);
        const opened = openHostStateDatabase(configuredRoot, relative, configuredWorkspace);
        handle = opened;

        const checked = new HostStateStore(
          opened,
          configuredWorkspace,
          undefined,
          undefined,
          undefined,
          maintenanceVerifier,
          configuredRoot,
        );

        const rows = opened.query<HostStateSqlRow, []>(
          'SELECT workspace_id,kind,id,revision,payload,digest FROM agent_host_state ORDER BY workspace_id,kind,id',
        );

        const before = rows.all();
        await run({ before, checked, config, configuredRoot, configuredWorkspace, opened, relative, rows });

        if (performance.now() >= deadline) throw new Error('Configured Host identity fixture exhausted its deadline');
        completed = true;
      },
      async () => {
        if (handle) closeWorkspaceDatabaseWithAdmission(handle);

        if (ownedRoot) {
          if (completed && performance.now() < deadline) await rm(ownedRoot, { recursive: true, force: true });
          else {
            console.error('Retained configured Host database fixture: ' + ownedRoot);

            if (performance.now() >= deadline)
              throw new Error('Configured Host identity cleanup exhausted its deadline');
          }
        }
      },
      'Configured Host identity fixture',
    );
  };

  test('maintenance planning, inspection and release read Work once per transaction', async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const binding = maintenanceBinding();
    let changeWorkDuringRelease = false;

    const checked = new HostStateStore(database, workspace, undefined, undefined, undefined, {
      ...maintenanceVerifier,
      verifyAcquisition: () => undefined,
      async verify(fence) {
        await Promise.resolve();

        if (changeWorkDuringRelease) seedQuiescentWork('late-foreign-work', ['foreign']);

        return maintenanceVerifier.verify(fence);
      },
    });

    const nativeQuery = database.query.bind(database);
    let scans = 0;
    let stateReads = 0;
    let historyCatalogReads = 0;

    const observedQuery: typeof database.query = (sql) => {
      if (sql.includes(" FROM agent_host_state WHERE workspace_id=? AND kind='work'")) scans++;

      if (sql.includes(' FROM agent_host_state WHERE workspace_id=? AND kind=? AND id=?')) stateReads++;

      if (
        sql.startsWith('SELECT name FROM sqlite_master ') &&
        sql.includes('agent_host_qualified_runtime_code_continuation')
      )
        historyCatalogReads++;

      return nativeQuery(sql);
    };

    const takeReads = () => {
      const result = { scans, stateReads, historyCatalogReads };
      scans = 0;
      stateReads = 0;
      historyCatalogReads = 0;

      return result;
    };

    const query = spyOn(database, 'query').mockImplementation(observedQuery);

    try {
      let seeded = 0;
      const observations = [];

      for (const workCount of [0, 1, 100]) {
        database
          .transaction(() => {
            for (; seeded < workCount; seeded++) seedQuiescentWork(`maintenance-work-${seeded}`, ['project']);
          })
          .immediate();
        const rows = database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id');
        const before = rows.all();
        checked.assertMaintenancePlanningAuthority(binding);
        const planning = takeReads();
        const receipt = checked.acquireMaintenanceFence(binding);
        const acquisition = takeReads().historyCatalogReads;
        expect(checked.acquireMaintenanceFenceWithRecordedToken(binding, receipt.token)).toEqual(receipt);
        const replay = takeReads().historyCatalogReads;
        expect(checked.withMaintenanceInspection(receipt, () => 'inspected')).toBe('inspected');
        const inspection = takeReads();
        expect((await checked.releaseMaintenanceFence(receipt)).status).toBe('released');
        const release = takeReads();
        expect(rows.all()).toEqual(before);
        observations.push({ workCount, planning, acquisition, replay, inspection, release });
      }

      const held = checked.acquireMaintenanceFence(binding);
      changeWorkDuringRelease = true;
      await Promise.resolve(
        expect(checked.releaseMaintenanceFence(held)).rejects.toThrow('maintenance scope excludes persisted project'),
      );
      expect(checked.readMaintenanceFence()).toEqual(held.fence);
      expect(observations).toEqual(
        [0, 1, 100].map((workCount) => {
          const historyCatalogReads = workCount === 0 ? 0 : 1;

          return {
            workCount,
            planning: { scans: 1, stateReads: 1, historyCatalogReads },
            acquisition: historyCatalogReads,
            replay: historyCatalogReads,
            inspection: { scans: 1, stateReads: 0, historyCatalogReads },
            release: { scans: 2, stateReads: 1, historyCatalogReads: 2 * historyCatalogReads },
          };
        }),
      );
    } finally {
      query.mockRestore();
    }

    preserveHostFixtureRoot = false;
  });

  test('maintenance token replay validates a history table created after acquisition', () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const checked = maintenanceStore();
    const binding = maintenanceBinding();
    seedQuiescentWork('history-first', ['project']);
    seedQuiescentWork('history-second', ['project']);
    const token = randomUUID();
    const receipt = checked.acquireMaintenanceFenceWithRecordedToken(binding, token);
    database.exec(
      'CREATE TABLE agent_host_runtime_code_rebind (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, action_id TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL)',
    );
    database
      .query('INSERT INTO agent_host_runtime_code_rebind VALUES(?,?,?,?,?,?)')
      .run(workspace, 'history-second', 1, 'corrupt-history', '{}', '0'.repeat(64));
    const workRows = database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id');
    const historyRows = database.query('SELECT * FROM agent_host_runtime_code_rebind');
    const before = { work: workRows.all(), history: historyRows.all() };
    expect(() => checked.acquireMaintenanceFenceWithRecordedToken(binding, token)).toThrow(
      'runtime binding history receipt checksum differs',
    );
    expect(database.inTransaction).toBe(false);
    expect({ work: workRows.all(), history: historyRows.all() }).toEqual(before);
    expect(checked.readMaintenanceFence()).toEqual(receipt.fence);
    database
      .query('DELETE FROM agent_host_runtime_code_rebind WHERE workspace_id=? AND work_id=?')
      .run(workspace, 'history-second');
    expect(checked.acquireMaintenanceFenceWithRecordedToken(binding, token)).toEqual(receipt);
    preserveHostFixtureRoot = false;
  });

  test('planning authority validates project scope and releases its failed read scope without acquiring a fence', () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const binding = maintenanceBinding();
    const failure = new Error('fixture planning authority changed');
    let fail = false;
    let calls = 0;

    const checked = new HostStateStore(database, workspace, undefined, undefined, undefined, {
      ...maintenanceVerifier,
      verifyAcquisition: (observed, prior) => {
        calls++;
        expect(database.inTransaction).toBe(true);
        expect(observed).toEqual(binding);
        expect(prior).toBeNull();

        if (fail) throw failure;
      },
    });

    expect(checked.assertMaintenancePlanningAuthority(binding)).toBeUndefined();
    expect(calls).toBe(1);
    expect(checked.readMaintenanceFence()).toBeNull();
    expect(() => checked.assertMaintenancePlanningAuthority({ ...binding, project_ids: ['foreign'] })).toThrow(
      'maintenance project authority mismatch',
    );
    expect(() => database.transaction(() => checked.assertMaintenancePlanningAuthority(binding)).deferred()).toThrow(
      'nested host state transaction forbidden',
    );
    expect(calls).toBe(1);
    fail = true;
    expect(() => checked.assertMaintenancePlanningAuthority(binding)).toThrow(failure);
    expect(calls).toBe(2);
    expect(database.inTransaction).toBe(false);
    expect(checked.readMaintenanceFence()).toBeNull();
    fail = false;
    expect(checked.assertMaintenancePlanningAuthority(binding)).toBeUndefined();
    expect(calls).toBe(3);
    expect(checked.readMaintenanceFence()).toBeNull();
    expect(governanceCount(database)).toBe(0);
    preserveHostFixtureRoot = false;
  });

  test('released-fence proof accepts only its exact native receipt without reacquiring or releasing state', async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const checked = maintenanceStore();
    const receipt = checked.acquireMaintenanceFence(maintenanceBinding());
    expect(() => checked.assertReleasedMaintenanceFence(receipt)).toThrow('released fence receipt stale or forged');
    expect(checked.readMaintenanceFence()).toEqual(receipt.fence);
    const released = await checked.releaseMaintenanceFence(receipt);
    const proof = { ...receipt, fence: released };
    const observed = checked.assertReleasedMaintenanceFence(proof);
    expect(observed).toEqual(released);
    expect(observed).not.toBe(released);
    expect(() => checked.assertReleasedMaintenanceFence(receipt)).toThrow('released fence receipt stale or forged');
    expect(() => checked.assertReleasedMaintenanceFence({ ...proof, token: randomUUID() })).toThrow(
      'released fence receipt stale or forged',
    );
    expect(() => checked.assertReleasedMaintenanceFence({ ...proof, token: 'invalid' })).toThrow(
      'release receipt invalid',
    );
    expect(() => database.transaction(() => checked.assertReleasedMaintenanceFence(proof)).deferred()).toThrow(
      'nested host state transaction forbidden',
    );
    const foreign = new HostStateStore(database, 'f'.repeat(64), undefined, undefined, undefined, maintenanceVerifier);
    expect(() => foreign.assertReleasedMaintenanceFence(proof)).toThrow('released fence receipt stale or forged');
    expect(checked.readMaintenanceFence()).toEqual(released);
    const next = checked.acquireMaintenanceFence(maintenanceBinding());
    expect(next.fence.generation).toBe(released.generation + 1);
    expect(() => checked.assertReleasedMaintenanceFence(proof)).toThrow('released fence receipt stale or forged');
    expect(checked.readMaintenanceFence()).toEqual(next.fence);
    preserveHostFixtureRoot = false;
  });

  test('configured database identity validates the retained bootstrap sentinel binding', async () => {
    await withConfiguredHostFixture(async (fixture) => {
      const { checked, config, configuredRoot, configuredWorkspace, opened, relative } = fixture;
      expect(checked.assertConfiguredDatabase(config)).toBeUndefined();
      const physical = nodeFs.lstatSync(opened.filename, { bigint: true });
      const physicalIdentity = { device: String(physical.dev), inode: String(physical.ino) };
      const sentinelBinding = { fixture: 'opaque storage identity binding', workspace_id: configuredWorkspace };
      opened.exec(
        'CREATE TABLE vida_workspace_bootstrap(id INTEGER PRIMARY KEY,payload TEXT NOT NULL,digest TEXT NOT NULL)',
      );
      expect(() =>
        checked.assertWorkspaceDatabaseBootstrap(configuredRoot, relative, physicalIdentity, sentinelBinding),
      ).toThrow('Host bootstrap sentinel differs from the retained operation');
      opened
        .query<never, [string, string]>('INSERT INTO vida_workspace_bootstrap VALUES(1,?,?)')
        .run(canonicalJson(sentinelBinding), canonicalJsonDigest(sentinelBinding));

      const sentinel = opened.query<{ payload: string; digest: string }, []>(
        'SELECT payload,digest FROM vida_workspace_bootstrap WHERE id=1',
      );

      const sentinelBefore = sentinel.get();
      expect(
        checked.assertWorkspaceDatabaseBootstrap(configuredRoot, relative, physicalIdentity, sentinelBinding),
      ).toBeUndefined();
      expect(() =>
        checked.assertWorkspaceDatabaseBootstrap(
          configuredRoot,
          relative,
          { ...physicalIdentity, inode: physicalIdentity.inode + '0' },
          sentinelBinding,
        ),
      ).toThrow('Host database differs from the published bootstrap identity');
      expect(() =>
        checked.assertWorkspaceDatabaseBootstrap(configuredRoot, relative, physicalIdentity, {
          ...sentinelBinding,
          fixture: 'different binding',
        }),
      ).toThrow('Host bootstrap sentinel differs from the retained operation');
      expect(sentinel.get()).toEqual(sentinelBefore);
    });
  });

  test('configured database identity binds the actual root, workspace and canonical native file without granting a fence', async () => {
    await withConfiguredHostFixture(async (fixture) => {
      const { before, checked, config, configuredRoot, configuredWorkspace, opened, rows } = fixture;

      const foreignConfig = {
        ...config,
        repository: { ...config.repository, repository_id: 'foreign-configured-repository' },
      };

      expect(() => checked.assertConfiguredDatabase(foreignConfig)).toThrow('configured Host workspace differs');
      const rootless = new HostStateStore(opened, configuredWorkspace);
      expect(() => rootless.assertConfiguredDatabase(config)).toThrow('configured Host repository required');
      const foreignFile = path.join(configuredRoot, 'session-handoff.v1.sqlite');
      const foreignBytes = Buffer.from('fixture physical-path substitution');
      writeFileSync(foreignFile, foreignBytes, { flag: 'wx' });
      expect(() =>
        checked.assertConfiguredDatabase({ ...config, control: { ...config.control, work_root: '.' } }),
      ).toThrow('configured Host database or parent differs');
      expect(readFileSync(foreignFile)).toEqual(foreignBytes);
      expect(rows.all()).toEqual(before);
      expect(checked.readMaintenanceFence()).toBeNull();
    });
  });

  test('moving an empty Host refuses both identity substitutions and permits rollback', async () => {
    await withConfiguredHostFixture(({ config, configuredRoot, relative }) => {
      const source = path.join(configuredRoot, 'original');
      const moved = path.join(configuredRoot, 'relocated');
      mkdirSync(path.dirname(path.join(source, relative)), { recursive: true });
      const original = deriveWorkspaceId(config.repository.repository_id, source);

      function inspect(directory: string, key = original) {
        const db = openHostStateDatabase(directory, relative, key);

        try {
          const host = new HostStateStore(db, key, undefined, undefined, undefined, maintenanceVerifier, directory);
          expect(db.query('SELECT 1 FROM agent_host_state LIMIT 1').get()).toBeNull();
          host.assertConfiguredDatabase(config);
          expect(host.readMaintenanceFence()).toBeNull();
        } finally {
          closeWorkspaceDatabaseWithAdmission(db);
        }
      }

      inspect(source);
      nodeFs.renameSync(source, moved);
      const next = deriveWorkspaceId(config.repository.repository_id, moved);
      const gate = path.join(moved, '.vida', STORAGE_ADMISSION_GATE_FILE);
      const gateBytes = readFileSync(gate);
      const hostBytes = readFileSync(path.join(moved, relative));
      expect(next).not.toBe(original);
      expect(() => inspect(moved, next)).toThrow(/gate identity differs/);
      expect(() => inspect(moved)).toThrow('configured Host workspace differs');
      expect(readFileSync(gate)).toEqual(gateBytes);
      expect(readFileSync(path.join(moved, relative))).toEqual(hostBytes);
      nodeFs.renameSync(moved, source);
      inspect(source);
    });
  });

  test('trusted acquisition verifier runs under the same immediate lock and rejection writes no fence', () => {
    const competing = new Database(databasePath, { strict: true });
    handles.push(competing);
    const other = maintenanceStore(competing);
    let observations = 0;

    const verifier = {
      ...maintenanceVerifier,
      verifyAcquisition: () => {
        observations++;
        expect(database.inTransaction).toBe(true);
        expect(() => other.reserveOperation('race', operationKey, requestDigest)).toThrow(/locked|busy/i);
        throw Error('frozen global state changed');
      },
    };

    const checked = new HostStateStore(database, workspace, undefined, undefined, undefined, verifier);
    expect(() => checked.acquireMaintenanceFenceWithRecordedToken(maintenanceBinding(), randomUUID())).toThrow(
      'frozen global state changed',
    );
    expect(observations).toBe(1);
    expect(checked.readMaintenanceFence()).toBeNull();
    expect(governanceCount(database)).toBe(0);
  });
});
