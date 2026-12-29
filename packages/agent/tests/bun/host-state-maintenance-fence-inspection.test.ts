import { describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';
import {
  approvalBinding,
  commitHostState,
  commitHostStateOn,
  databasePath,
  handles,
  type HostStateSqlRow,
  identity,
  maintenanceBinding,
  maintenanceStore,
  maintenanceVerifier,
  operationKey,
  readPresentSnapshot,
  reconciliationBinding,
  requestDigest,
  root,
  setFixtureField,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { governanceCount } from '../helpers/session-ledger-readers.ts';
import { quiescedFixtureSeed, registerHostStateFixture } from '../helpers/host-state-fixture.ts';
import { expectRejection } from '../helpers/expect-rejection.ts';

const suite = registerHostStateFixture();

function observeFenceReads() {
  const nativeQuery = suite.database.query.bind(suite.database);
  let fenceReads = 0;
  let operationScans = 0;

  const observedQuery: typeof suite.database.query = (sql) => {
    if (sql.includes(' FROM agent_host_maintenance WHERE workspace_id=?')) fenceReads++;

    if (sql.startsWith('SELECT record_key FROM agent_host_governance WHERE workspace_id=? AND store_id=?'))
      operationScans++;

    return nativeQuery(sql);
  };

  const query = spyOn(suite.database, 'query').mockImplementation(observedQuery);

  const readOnce = <T>(operation: () => T): T => {
    fenceReads = 0;
    const result = operation();
    expect(fenceReads).toBe(1);

    return result;
  };

  return { query, readOnce, counts: () => [fenceReads, operationScans] };
}

describe('host-owned durable maintenance fence', () => {
  test('governance checks maintenance and both producer stores once per transaction across approval effects', async () => {
    const { query, counts } = observeFenceReads();

    try {
      const reservation = reserveRequiredOperation(suite.store, 'operations', operationKey, requestDigest);
      const observed = [counts()];
      suite.store.transitionOperation(reservation, 'aborted');
      observed.push(counts());
      await suite.store.consumeApproval('approvals', approvalBinding(), async () => {
        observed.push(counts());
      });
      observed.push(counts());
      expect(observed).toEqual([
        [1, 2],
        [2, 4],
        [4, 8],
        [5, 10],
      ]);
    } finally {
      query.mockRestore();
    }
  });
  test('maintenance acquisition rejects asynchronous or boolean owner checks before fence effects', () => {
    suite.preserveRoot = 'case failed or timed out';
    const deadline = performance.now() + 5_000;
    const asynchronousVerifier = { ...maintenanceVerifier };
    setFixtureField(asynchronousVerifier, 'verifyAcquisition', async () => undefined);
    expect(
      () => new HostStateStore(suite.database, workspace, undefined, undefined, undefined, asynchronousVerifier),
    ).toThrow('verifier invalid');

    for (const invalidVerifier of [() => true, () => Promise.resolve(), () => Promise.reject(undefined)]) {
      const verifier = { ...maintenanceVerifier };
      setFixtureField(verifier, 'verifyAcquisition', invalidVerifier);
      const checked = new HostStateStore(suite.database, workspace, undefined, undefined, undefined, verifier);
      expect(() => checked.acquireMaintenanceFenceWithRecordedToken(maintenanceBinding(), randomUUID())).toThrow(
        'must be synchronous',
      );
      expect(checked.readMaintenanceFence()).toBeNull();
    }

    if (performance.now() >= deadline) throw new Error('Host maintenance verifier fixture exceeded its case deadline');
    suite.preserveRoot = false;
  });

  test('acquisition verifier reads the same Host transaction on first acquire and held-fence retry', () => {
    let checked!: HostStateStore;
    const maintenanceGenerations: number[] = [];
    checked = new HostStateStore(suite.database, workspace, undefined, undefined, undefined, {
      ...maintenanceVerifier,
      verifyAcquisition: () => {
        expect(suite.database.inTransaction).toBe(true);
        const observed = checked.readHostStateSnapshot(identity);
        expect(observed.work).toEqual(seed.nextWork);
        maintenanceGenerations.push(observed.maintenanceGeneration);
        expect(() => checked.reserveOperation('operations', operationKey, requestDigest)).toThrow(
          /nested host state transaction forbidden/,
        );
      },
    });
    const seed = quiescedFixtureSeed();
    commitHostStateOn(checked, seed);

    const first = checked.acquireMaintenanceFence(maintenanceBinding());
    const retry = checked.acquireMaintenanceFenceWithRecordedToken(maintenanceBinding(), first.token);

    expect(retry).toEqual(first);
    expect(maintenanceGenerations).toEqual([0, 1]);
    expect(governanceCount(suite.database)).toBe(0);
  });

  test('ordinary nested Host reads remain denied and a throwing verifier clears its scoped read context', () => {
    let checked!: HostStateStore;
    let fail = true;
    checked = new HostStateStore(suite.database, workspace, undefined, undefined, undefined, {
      ...maintenanceVerifier,
      verifyAcquisition: () => {
        if (fail) throw Error('frozen global state changed');
        expect(readPresentSnapshot(checked, identity).work).toEqual(seed.nextWork);
      },
    });
    const seed = quiescedFixtureSeed();
    commitHostStateOn(checked, seed);
    expect(() => checked.acquireMaintenanceFence(maintenanceBinding())).toThrow('frozen global state changed');
    expect(checked.readMaintenanceFence()).toBeNull();
    suite.database.transaction(() => {
      expect(() => checked.readHostStateSnapshot(identity)).toThrow(/nested host state transaction forbidden/);
    })();

    fail = false;
    const receipt = checked.acquireMaintenanceFence(maintenanceBinding());
    expect(receipt.fence.status).toBe('held');
  });

  test('held-fence inspection reads with the exact receipt and keeps nested Host mutations denied', async () => {
    suite.preserveRoot = 'case failed or timed out';
    const deadline = performance.now() + 5_000;
    const checked = maintenanceStore();
    const seed = quiescedFixtureSeed();
    const saved = commitHostStateOn(checked, seed);
    const receipt = checked.acquireMaintenanceFence(maintenanceBinding());

    const observed = checked.withMaintenanceInspection(receipt, () => {
      expect(suite.database.inTransaction).toBe(true);
      const current = checked.readHostStateSnapshot(identity);
      expect(current.work).toEqual(seed.nextWork);
      expect(current.maintenanceGeneration).toBe(receipt.fence.generation);
      expect(() => checked.reserveOperation('operations', operationKey, requestDigest)).toThrow(
        /nested host state transaction forbidden/,
      );

      return current.workVersion;
    });

    expect(observed).toEqual(saved.workVersion);
    const terminal = { ...saved, maintenanceGeneration: receipt.fence.generation };

    const hostRows = suite.database.query<HostStateSqlRow, []>(
      'SELECT workspace_id,kind,id,revision,payload,digest FROM agent_host_state ORDER BY workspace_id,kind,id',
    );

    const retainedRows = hostRows.all();
    expect(checked.readTerminalHostStateSnapshot(identity, receipt.fence)).toEqual(terminal);
    expect(() => checked.readHostStateSnapshot(identity)).toThrow('working access blocked by maintenance fence');
    expect(() =>
      checked.readTerminalHostStateSnapshot(identity, { ...receipt.fence, generation: receipt.fence.generation + 1 }),
    ).toThrow('terminal maintenance snapshot drift');
    const denial = new Error('fixture held inspection failed');
    expect(() =>
      checked.withMaintenanceInspection(receipt, () => {
        throw denial;
      }),
    ).toThrow(denial);
    suite.database
      .transaction(() => {
        expect(() => checked.readHostStateSnapshot(identity)).toThrow('nested host state transaction forbidden');
      })
      .deferred();
    expect(checked.readTerminalHostStateSnapshot(identity, receipt.fence)).toEqual(terminal);
    expect(hostRows.all()).toEqual(retainedRows);
    expect(governanceCount(suite.database)).toBe(0);
    await checked.releaseMaintenanceFence(receipt);
    expect(() => checked.readTerminalHostStateSnapshot(identity, receipt.fence)).toThrow(
      'terminal maintenance snapshot drift',
    );
    expect(checked.readTerminalHostStateSnapshot(identity, checked.readMaintenanceFence())).toEqual(terminal);

    if (performance.now() >= deadline) throw new Error('Host terminal snapshot fixture exceeded its case deadline');
    suite.preserveRoot = false;
  });

  test('held-fence inspection rejects foreign or stale receipts and always clears a failed scope', async () => {
    const checked = maintenanceStore();
    const seed = quiescedFixtureSeed();
    commitHostStateOn(checked, seed);
    const receipt = checked.acquireMaintenanceFence(maintenanceBinding());

    const foreign = new HostStateStore(
      suite.database,
      deriveWorkspaceId('foreign-maintenance-repository', root),
      undefined,
      undefined,
      undefined,
      maintenanceVerifier,
      root,
    );

    expect(() => foreign.withMaintenanceInspection(receipt, () => undefined)).toThrow(/stale or forged/);
    expect(() => checked.withMaintenanceInspection({ ...receipt, token: randomUUID() }, () => undefined)).toThrow(
      /stale or forged/,
    );
    expect(() =>
      checked.withMaintenanceInspection(receipt, () => {
        throw Error('inspection failed');
      }),
    ).toThrow('inspection failed');
    suite.database.transaction(() => {
      expect(() => checked.readHostStateSnapshot(identity)).toThrow(/nested host state transaction forbidden/);
      expect(() => checked.reserveOperation('operations', operationKey, requestDigest)).toThrow(
        /nested host state transaction forbidden/,
      );
    })();
    let asyncCallbackEntered = false;

    const asyncInspection = async () => {
      asyncCallbackEntered = true;
    };

    expect(() => checked.withMaintenanceInspection(receipt, asyncInspection)).toThrow(/must be synchronous/);
    expect(asyncCallbackEntered).toBe(false);
    expect(() =>
      checked.withMaintenanceInspection(receipt, () => readPresentSnapshot(checked, identity).workVersion),
    ).not.toThrow();

    await checked.releaseMaintenanceFence(receipt);
    expect(() => checked.withMaintenanceInspection(receipt, () => undefined)).toThrow(/stale or forged/);
  });

  test('one workspace maintenance fence contains disjoint persisted project work', async () => {
    const verifier = { ...maintenanceVerifier, projectIds: ['other', 'project'] };
    suite.store = new HostStateStore(suite.database, workspace, undefined, undefined, undefined, verifier);
    suite.seedQuiescentWork('first', ['project']);
    suite.seedQuiescentWork('second', ['other']);

    const receipt = suite.store.acquireMaintenanceFence({
      ...maintenanceBinding(),
      project_ids: ['other', 'project'],
    });

    expect(receipt.fence.status).toBe('held');
    expect((await suite.store.releaseMaintenanceFence(receipt)).status).toBe('released');
  });

  test('maintenance acquisition rejects a persisted project outside the exact fence before effects', () => {
    const verifier = { ...maintenanceVerifier, projectIds: ['other', 'project'] };
    suite.store = new HostStateStore(suite.database, workspace, undefined, undefined, undefined, verifier);
    suite.seedQuiescentWork('foreign', ['third']);
    expect(() =>
      suite.store.acquireMaintenanceFence({ ...maintenanceBinding(), project_ids: ['other', 'project'] }),
    ).toThrow(/maintenance scope excludes persisted project/);
    expect(suite.store.readMaintenanceFence()).toBeNull();
  });

  test('maintenance acquisition rejects a foreign repository in the same workspace before effects', () => {
    const actualWorkspace = deriveWorkspaceId('project-repository', root);
    const verifier = { ...maintenanceVerifier };
    suite.store = new HostStateStore(suite.database, actualWorkspace, undefined, undefined, undefined, verifier, root);
    suite.seedQuiescentWork('foreign', ['project'], actualWorkspace, 'foreign-repository');
    expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow(
      /maintenance repository and physical root differ from persisted workspace/,
    );
    expect(suite.store.readMaintenanceFence()).toBeNull();
  });

  test('a copied database cannot transfer maintenance ownership or release proof to another root', async () => {
    const repository = 'project-repository';
    const original = deriveWorkspaceId(repository, root);
    const mismatch = /maintenance repository and physical root differ from persisted workspace/;

    const owner = new HostStateStore(
      suite.database,
      original,
      undefined,
      undefined,
      undefined,
      maintenanceVerifier,
      root,
    );

    suite.seedQuiescentWork('retained', ['project'], original, repository);
    const receipt = owner.acquireMaintenanceFence(maintenanceBinding());

    async function copyAt(name: string) {
      const target = path.join(root, name);
      await mkdir(target);
      const relocated = deriveWorkspaceId(repository, target);
      expect(relocated).not.toBe(original);
      const file = path.join(target, 'authority.db');
      await writeFile(file, suite.database.serialize());
      const copy = new Database(file, { strict: true });
      handles.push(copy);
      const host = new HostStateStore(copy, original, undefined, undefined, undefined, maintenanceVerifier, target);

      const fresh = new HostStateStore(copy, relocated, undefined, undefined, undefined, maintenanceVerifier, target);

      return { host, fresh, copy, before: copy.serialize() };
    }

    const held = await copyAt('held copy');
    expect(() => held.host.assertMaintenanceFence(receipt)).toThrow(mismatch);
    expect(() => held.fresh.assertMaintenanceFence(receipt)).toThrow(/receipt stale or forged/);
    await expectRejection(held.host.releaseMaintenanceFence(receipt), mismatch);
    expect(held.copy.serialize()).toEqual(held.before);
    expect(owner.assertMaintenanceFence(receipt)).toEqual(receipt.fence);

    const released = { fence: await owner.releaseMaintenanceFence(receipt), token: receipt.token };
    expect(owner.assertReleasedMaintenanceFence(released)).toEqual(released.fence);
    const archived = await copyAt('released copy');
    expect(() => archived.host.assertReleasedMaintenanceFence(released)).toThrow(mismatch);
    expect(() => archived.fresh.assertReleasedMaintenanceFence(released)).toThrow(/receipt stale or forged/);
    expect(() => archived.host.acquireMaintenanceFence(maintenanceBinding())).toThrow(mismatch);
    expect(archived.copy.serialize()).toEqual(archived.before);

    const restoredFile = path.join(root, 'restored.db');
    await writeFile(restoredFile, archived.before);
    const restored = new Database(restoredFile, { strict: true });
    handles.push(restored);
    const reopened = new HostStateStore(restored, original, undefined, undefined, undefined, maintenanceVerifier, root);
    expect(reopened.assertReleasedMaintenanceFence(released)).toEqual(released.fence);
  });

  test('working mutation excludes a competing maintenance acquisition', () => {
    suite.store = suite.workingStore();
    const competing = new Database(databasePath, { strict: true });
    handles.push(competing);
    const other = suite.workingStore(competing);
    let rollbackCount = 0;

    const result = suite.store.withWorkingMutation(
      root,
      0,
      () => {
        expect(() => other.acquireMaintenanceFence(maintenanceBinding())).toThrow(/locked|busy/i);

        return 'committed';
      },
      () => rollbackCount++,
    );

    expect(result).toBe('committed');
    expect(rollbackCount).toBe(0);
    expect(other.readMaintenanceFence()).toBeNull();
  });

  test('working mutation rejects a store bound to another repository root', async () => {
    suite.store = suite.workingStore();
    const foreignRoot = path.join(root, 'foreign-repository');
    await mkdir(foreignRoot);
    let effects = 0;
    expect(() =>
      suite.store.withWorkingMutation(
        foreignRoot,
        0,
        () => ++effects,
        () => undefined,
      ),
    ).toThrow(/foreign repository working mutation/);
    expect(effects).toBe(0);
  });

  test('working mutation store rejects a file as repository root', async () => {
    const fileRoot = path.join(root, 'not-a-directory');
    await writeFile(fileRoot, 'x');
    expect(
      () =>
        new HostStateStore(suite.database, workspace, undefined, undefined, undefined, maintenanceVerifier, fileRoot),
    ).toThrow(/repository root must be a directory/);
  });

  test('working mutation rejects held and stale generations before a file effect', async () => {
    suite.store = suite.workingStore();
    let effects = 0;
    let rollbacks = 0;

    const write = (generation: number) =>
      suite.store.withWorkingMutation(
        root,
        generation,
        () => ++effects,
        () => ++rollbacks,
      );

    const { query, readOnce } = observeFenceReads();

    try {
      expect(readOnce(() => write(0))).toBe(1);
      const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
      expect(() => write(0)).toThrow(/working access blocked by maintenance fence/);
      expect(effects).toBe(1);
      expect(rollbacks).toBe(0);
      await suite.store.releaseMaintenanceFence(receipt);
      expect(() => write(0)).toThrow(/maintenance generation is stale/);
      expect(effects).toBe(1);
      expect(readOnce(() => write(1))).toBe(2);
      const admit = () => suite.store.recordAdmissionAttempt('after-maintenance', 1, { revision: 1 });

      readOnce(admit);
      readOnce(admit);
      expect(() => suite.store.recordAdmissionAttempt('after-maintenance', 1, { revision: 2 })).toThrow(
        'admission attempt retry differs',
      );
    } finally {
      query.mockRestore();
    }
  });

  test.each(['absent', 'released', 'held'] as const)(
    'reconciliation reads the maintenance fence once (%s)',
    async (status) => {
      suite.preserveRoot = 'case failed or timed out';
      suite.store = maintenanceStore();
      const seed = quiescedFixtureSeed();
      const held = status === 'held';

      const workVersion = held
        ? { revision: 1, digest: canonicalJsonDigest(seed.nextWork) }
        : commitHostState(seed).workVersion;

      const binding = reconciliationBinding({ workVersion });
      const acquired = status === 'absent' ? undefined : suite.store.acquireMaintenanceFence(maintenanceBinding());
      const receipt = held ? acquired : undefined;
      const released = acquired && !held ? await suite.store.releaseMaintenanceFence(acquired) : undefined;
      const generation = released?.generation;

      const refuse = () =>
        suite.store.openReconciliationGate(binding, receipt && { ...receipt, token: randomUUID() }, generation ? 0 : 1);

      const fence = suite.store.readMaintenanceFence();

      if (fence) {
        const update = suite.database.query('UPDATE agent_host_maintenance SET digest=? WHERE workspace_id=?');
        update.run('0'.repeat(64), workspace);
        expect(refuse).toThrow('maintenance fence checksum or identity invalid');
        update.run(canonicalJsonDigest(fence), workspace);
      }

      expect(refuse).toThrow(
        held ? 'maintenance fence receipt stale or forged' : 'maintenance generation is stale or missing',
      );
      expect(suite.store.readReconciliationGate()).toBeNull();
      expect(suite.database.inTransaction).toBe(false);

      const { query, readOnce } = observeFenceReads();

      try {
        if (receipt) {
          const importState = () =>
            suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, receipt);

          expect(readOnce(importState).status).toBe('open');
        }

        const open = () => suite.store.openReconciliationGate(binding, receipt, generation);
        const gate = readOnce(open);
        expect(readOnce(open)).toEqual(gate);
        const reservation = readOnce(() => suite.store.reserveReconciliationRestore(binding, receipt, generation));
        expect(readOnce(() => suite.store.completeReconciliationRestore(reservation, receipt, generation)).status).toBe(
          'restored',
        );
      } finally {
        query.mockRestore();
      }

      expect(suite.store.readMaintenanceFence()).toEqual(fence);
      suite.preserveRoot = false;
    },
  );
});
