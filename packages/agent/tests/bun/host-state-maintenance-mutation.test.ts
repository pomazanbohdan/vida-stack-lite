import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { attemptRequest, children, commitHostState, databasePath } from '../helpers/host-state-test-shared.ts';
import { firstClaim, firstOf, firstTicket, fixture, handles, identity } from '../helpers/host-state-test-shared.ts';
import { invokeUnknownFunction, maintenanceBinding, maintenanceStore } from '../helpers/host-state-test-shared.ts';
import { maintenanceVerifier, next, operationKey, parseJsonRecord } from '../helpers/host-state-test-shared.ts';
import { parseMaintenanceRow, readPresentSnapshot } from '../helpers/host-state-test-shared.ts';
import { reconciliationBinding } from '../helpers/host-state-test-shared.ts';
import { reopenStore, requestDigest, requiredValue, revokeTicket, root } from '../helpers/host-state-test-shared.ts';
import { setFixtureField, type ScalarCountRow, workspace } from '../helpers/host-state-test-shared.ts';
import { type MaintenanceSqlRow } from '../helpers/host-state-sql-readers.ts';
import { quiescedFixtureSeed, registerHostStateFixture } from '../helpers/host-state-fixture.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';

const suite = registerHostStateFixture();

const resultDigest = '8'.repeat(64);

describe('host-owned durable maintenance fence', () => {
  test('working mutation invokes rollback when its transaction fails after the action', () => {
    suite.store = suite.workingStore();
    let fileBytes = 'before';
    expect(() =>
      suite.store.withWorkingMutation(
        root,
        0,
        () => {
          fileBytes = 'after';

          return Promise.resolve('invalid asynchronous effect');
        },
        () => {
          fileBytes = 'before';
        },
      ),
    ).toThrow(/working mutation callback must be synchronous/);
    expect(fileBytes).toBe('before');
  });

  test('working mutation restores an effect when its action throws synchronously', () => {
    suite.store = suite.workingStore();
    let fileBytes = 'before';
    expect(() =>
      suite.store.withWorkingMutation(
        root,
        0,
        () => {
          fileBytes = 'after';
          throw new Error('write failed after effect');
        },
        () => {
          fileBytes = 'before';
        },
      ),
    ).toThrow(/write failed after effect/);
    expect(fileBytes).toBe('before');
  });

  test('working mutation restores a failed effect before releasing its maintenance exclusion', () => {
    suite.store = suite.workingStore();
    const competing = new Database(databasePath, { strict: true });
    handles.push(competing);
    const other = suite.workingStore(competing);
    let restored = false;
    expect(() =>
      suite.store.withWorkingMutation(
        root,
        0,
        () => {
          throw new Error('write failed');
        },
        () => {
          expect(() => other.acquireMaintenanceFence(maintenanceBinding())).toThrow(/locked|busy/i);
          restored = true;
        },
      ),
    ).toThrow(/write failed/);
    expect(restored).toBe(true);
    expect(other.readMaintenanceFence()).toBeNull();
  });

  test('working mutation rejects a thenable and rolls back its effect', () => {
    suite.store = suite.workingStore();
    let fileBytes = 'before';
    expect(() =>
      suite.store.withWorkingMutation(
        root,
        0,
        () => {
          fileBytes = 'after';

          return { then() {} };
        },
        () => {
          fileBytes = 'before';
        },
      ),
    ).toThrow(/working mutation callback must be synchronous/);
    expect(fileBytes).toBe('before');
  });

  test('Bun can read the exact maintenance row across the process boundary', async () => {
    suite.store = maintenanceStore();
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());

    const readWithBun = () =>
      new Promise<MaintenanceSqlRow>((resolve, reject) => {
        const code = `const { Database } = require('bun:sqlite');
          const db = new Database(process.env.VIDA_TEST_DB_PATH, { readonly: true, strict: true });
          const row = db.query('SELECT revision,payload,digest FROM agent_host_maintenance WHERE workspace_id=?')
            .get(process.env.VIDA_TEST_WORKSPACE_ID);
          console.log(JSON.stringify(row));
          db.close();`;

        const child = spawn(process.execPath, ['-e', code], {
          env: { ...process.env, VIDA_TEST_DB_PATH: databasePath, VIDA_TEST_WORKSPACE_ID: workspace },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        children.push(child);
        let output = '';
        let errors = '';
        child.stdout.on('data', (data) => (output += data));
        child.stderr.on('data', (data) => (errors += data));
        child.on('error', reject);
        child.on('close', (exitCode) =>
          exitCode === 0 ? resolve(parseMaintenanceRow(output)) : reject(new Error(errors || 'Bun fence read failed')),
        );
      });

    const held = await readWithBun();
    expect(held.revision).toBe(receipt.fence.revision);
    expect(held.digest).toBe(canonicalJsonDigest(parseJsonRecord(held.payload)));
    expect(parseJsonRecord(held.payload)).toEqual(parseJsonRecord(JSON.stringify(receipt.fence)));
    const released = await suite.store.releaseMaintenanceFence(receipt);
    const observed = await readWithBun();
    expect(observed.revision).toBe(released.revision);
    expect(parseJsonRecord(observed.payload)).toEqual(parseJsonRecord(JSON.stringify(released)));
  });

  test('a Bun write transaction excludes concurrent fence acquisition', async () => {
    suite.store = maintenanceStore();

    const code = `const { Database } = require('bun:sqlite');
      const db = new Database(process.env.VIDA_TEST_DB_PATH, { strict: true });
      db.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE');
      console.log('LOCKED');
      process.stdin.once('data', () => { db.exec('COMMIT'); db.close(); });`;

    const child = spawn(process.execPath, ['-e', code], {
      env: { ...process.env, VIDA_TEST_DB_PATH: databasePath },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    children.push(child);
    let output = '';
    let errors = '';

    const locked = new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (data) => {
        output += data;

        if (output.includes('LOCKED')) resolve();
      });
      child.stderr.on('data', (data) => (errors += data));
      child.on('error', reject);
      child.on('close', (exitCode) => {
        if (exitCode !== 0) reject(new Error(errors || 'Bun transaction failed'));
      });
    });

    await locked;
    expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow();
    expect(suite.store.readMaintenanceFence()).toBeNull();

    const finished = new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (exitCode) =>
        exitCode === 0 ? resolve() : reject(new Error(errors || 'Bun transaction failed')),
      );
    });

    child.stdin.end('release\n');
    await finished;
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(receipt.fence.status).toBe('held');
    await suite.store.releaseMaintenanceFence(receipt);
  });

  test('never imports authoritative state without a held maintenance receipt', () => {
    const seed = quiescedFixtureSeed();

    const binding = reconciliationBinding({
      workVersion: { revision: 1, digest: canonicalJsonDigest(seed.nextWork) },
    });

    expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding)).toThrow(
      /held maintenance receipt required/,
    );
    expect(() => {
      invokeUnknownFunction(suite.store.importReconciledHostState.bind(suite.store), undefined, [
        [seed.nextWork],
        seed.nextLedger,
        binding,
        null,
      ]);
    }).toThrow(/held maintenance receipt required/);
    expect(suite.store.readHostStateSnapshot(identity).work).toBeNull();
  });

  test('rejects a foreign project even with a valid workspace maintenance receipt', async () => {
    const seed = quiescedFixtureSeed();
    seed.nextWork.binding.project_ids = ['foreign'];
    firstTicket(seed.nextLedger).project_ids = ['foreign'];
    firstTicket(seed.nextLedger).contour_keys[1] = 'project:tenant/foreign';

    const binding = reconciliationBinding({
      workVersion: { revision: 1, digest: canonicalJsonDigest(seed.nextWork) },
    });

    setFixtureField(firstOf(binding.work, 'reconciliation work binding'), 'identity', {
      ...identity,
      project_ids: ['foreign'],
    });
    suite.store = maintenanceStore();
    const fence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, fence)).toThrow(
      /outside maintenance authority/,
    );
    await suite.store.releaseMaintenanceFence(fence);
    expect(suite.store.readHostStateSnapshot({ ...identity, project_ids: ['foreign'] }).work).toBeNull();
  });

  test('binds the full project scope to host authority and persisted workspace state', async () => {
    suite.store = maintenanceStore();
    expect(() => suite.store.acquireMaintenanceFence({ ...maintenanceBinding(), project_ids: ['foreign'] })).toThrow(
      /project authority mismatch/,
    );
    const seed = fixture();
    seed.nextWork.lease = null;
    seed.nextWork.execution.status = 'suspended';
    firstClaim(seed.nextLedger).status = 'released';
    firstTicket(seed.nextLedger).status = 'released';
    firstTicket(seed.nextLedger).active_resources = [];
    firstTicket(seed.nextLedger).expires_at = null;
    commitHostState(seed);

    const foreignAuthority = new HostStateStore(suite.database, workspace, undefined, undefined, undefined, {
      ...maintenanceVerifier,
      projectIds: ['foreign'],
    });

    expect(() =>
      foreignAuthority.acquireMaintenanceFence({ ...maintenanceBinding(), project_ids: ['foreign'] }),
    ).toThrow(/excludes persisted project/);
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(receipt.fence.binding.project_ids).toEqual(['project']);
    await suite.store.releaseMaintenanceFence(receipt);
  });

  test('rejects a pre-fence state snapshot after release even when state versions did not change', async () => {
    suite.store = maintenanceStore();
    const before = suite.store.readHostStateSnapshot(identity);
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
    await suite.store.releaseMaintenanceFence(receipt);
    const stale = { ...fixture(), expectedMaintenanceGeneration: before.maintenanceGeneration };
    expect(() => commitHostState(stale)).toThrow(/maintenance generation/);
    expect(suite.store.readHostStateSnapshot(identity).work).toBeNull();
    const current = suite.store.readHostStateSnapshot(identity);
    expect(current.maintenanceGeneration).toBe(1);

    const saved = commitHostState({
      ...fixture(),
      expectedMaintenanceGeneration: current.maintenanceGeneration,
    });

    expect(saved.maintenanceGeneration).toBe(1);
    expect(() => suite.store.reserveOperation('operations', operationKey, requestDigest)).toThrow(
      'maintenance generation is stale or missing',
    );

    const reservation = requiredValue(
      suite.store.reserveOperation('operations', operationKey, requestDigest, current.maintenanceGeneration),
      'current generation reservation',
    );

    expect(() => suite.store.transitionOperation(reservation, 'aborted', undefined, 0)).toThrow(
      'maintenance generation is stale or missing',
    );
    suite.store.transitionOperation(reservation, 'aborted', undefined, current.maintenanceGeneration);
    expect(suite.store.inspectOperation('operations', operationKey)?.status).toBe('aborted');
  });

  test('rejects pre-fence attempt requests and receipts after lease revocation and release', async () => {
    suite.store = maintenanceStore();
    const saved = commitHostState(fixture());
    const staleRequest = attemptRequest(saved);
    const started = suite.store.claimWorkflowAttempt(staleRequest);
    suite.store.completeWorkflowAttempt(started, { ok: true });
    const revoke = next();
    revoke.nextWork.lease = null;
    firstTicket(revoke.nextLedger).generation = 2;
    revokeTicket(revoke.nextLedger);
    commitHostState(revoke);
    const fence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    await suite.store.releaseMaintenanceFence(fence);
    expect(() => suite.store.claimWorkflowAttempt(staleRequest)).toThrow(/maintenance generation/);
    expect(() => suite.store.completeWorkflowAttempt(started, { ok: true })).toThrow(/maintenance generation/);
    expect(() => suite.store.markWorkflowAttemptUncertain(started)).toThrow(/maintenance generation/);
  });

  test('survives restart, blocks working access and rejects forged or stale tokens', async () => {
    suite.store = maintenanceStore();
    const first = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(first.fence).toMatchObject({ status: 'held', generation: 1, revision: 1 });
    expect(first.fence.token_digest).not.toBe(first.token);
    expect(suite.store.readMaintenanceFence()).toEqual(first.fence);
    expect(() => suite.store.readHostStateSnapshot(identity)).toThrow(/maintenance fence/);
    expect(() => commitHostState(fixture())).toThrow(/maintenance fence/);
    expect(() => suite.store.reserveOperation('operations', operationKey, requestDigest)).toThrow(/maintenance fence/);
    const competing = new Database(databasePath, { strict: true });
    handles.push(competing);
    const other = maintenanceStore(competing);
    expect(() => other.acquireMaintenanceFence(maintenanceBinding())).toThrow(/already held/);
    expect(() => other.assertMaintenanceFence({ ...first, token: randomUUID() })).toThrow(/stale or forged/);
    expect(() => other.assertMaintenanceFence({ ...first, fence: { ...first.fence, generation: 2 } })).toThrow(
      /stale or forged/,
    );
    expect(() =>
      other.assertMaintenanceFence({
        ...first,
        fence: { ...first.fence, binding: { ...first.fence.binding, project_ids: ['foreign'] } },
      }),
    ).toThrow(/stale or forged/);
    competing.close();
    handles.pop();
    reopenStore();
    suite.store = maintenanceStore();
    expect(suite.store.assertMaintenanceFence(first)).toEqual(first.fence);
    expect((await suite.store.releaseMaintenanceFence(first)).status).toBe('released');
    await Promise.resolve(expect(suite.store.releaseMaintenanceFence(first)).rejects.toThrow(/stale or forged/));
    expect(() => suite.store.assertMaintenanceFence(first)).toThrow(/stale or forged/);
    const second = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(second.fence.generation).toBe(2);
    expect(second.token).not.toBe(first.token);
    expect(() => suite.store.assertMaintenanceFence(first)).toThrow(/stale or forged/);
    await suite.store.releaseMaintenanceFence(second);
  });

  test('rejects acquisition while a work lease is active', () => {
    suite.store = maintenanceStore();
    const saved = commitHostState(fixture());
    expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow(/active work lease/);
    expect(suite.store.readHostStateSnapshot(identity)).toEqual(saved);
    expect(suite.store.readMaintenanceFence()).toBeNull();
  });

  test('rejects acquisition while a governance operation is unresolved', async () => {
    suite.store = maintenanceStore();
    const reservation = reserveRequiredOperation(suite.store, 'operations', operationKey, requestDigest);
    expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow(/governance is not quiescent/);
    suite.store.transitionOperation(reservation, 'commit_unknown');
    expect(() => suite.store.acquireMaintenanceFence(maintenanceBinding())).toThrow(/governance is not quiescent/);
    suite.store.transitionOperation(reservation, 'applied', resultDigest);
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
    expect(receipt.fence.status).toBe('held');
    await suite.store.releaseMaintenanceFence(receipt);
  });

  test('requires an authoritative closure verifier and fences reconciliation control mutations', async () => {
    suite.store = new HostStateStore(suite.database, workspace, undefined, undefined, undefined, {
      principal: 'fixture:maintenance-host',
      projectIds: ['project'],
      verify: () => null,
    });
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
    const seed = fixture();
    const binding = reconciliationBinding({ workVersion: { revision: 1, digest: canonicalJsonDigest(seed.nextWork) } });
    expect(() => suite.store.openReconciliationGate(binding)).toThrow(/maintenance receipt required/);
    expect(() => {
      invokeUnknownFunction(suite.store.openReconciliationGate.bind(suite.store), undefined, [binding, null]);
    }).toThrow(/maintenance receipt required/);
    expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding)).toThrow(
      /maintenance receipt required/,
    );
    expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, receipt)).toThrow(
      /imported work lease blocks maintenance/,
    );
    await Promise.resolve(
      expect(suite.store.releaseMaintenanceFence(receipt)).rejects.toThrow(/closure verification failed/),
    );
    expect(requiredValue(suite.store.readMaintenanceFence(), 'held maintenance fence').status).toBe('held');
  });

  test('imports quiesced state only with the held maintenance receipt', async () => {
    suite.store = maintenanceStore();
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
    const seed = fixture();
    seed.nextWork.lease = null;
    seed.nextWork.execution.status = 'suspended';
    firstClaim(seed.nextLedger).status = 'released';
    firstTicket(seed.nextLedger).status = 'released';
    firstTicket(seed.nextLedger).active_resources = [];
    firstTicket(seed.nextLedger).expires_at = null;
    const binding = reconciliationBinding({ workVersion: { revision: 1, digest: canonicalJsonDigest(seed.nextWork) } });

    for (const field of ['operation_id', 'manifest_digest', 'request_digest', 'bindings_digest', 'closure_digest']) {
      const changed = { ...binding, [field]: field === 'operation_id' ? 'different-operation' : '0'.repeat(64) };
      expect(() => suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, changed, receipt)).toThrow(
        /maintenance fence does not bind reconciliation gate/,
      );
    }

    expect(
      suite.database.query<ScalarCountRow, []>('SELECT COUNT(*) AS count FROM agent_host_state').get()?.count,
    ).toBe(0);
    const gate = suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, binding, receipt);
    expect(gate.status).toBe('open');
    expect(() => suite.store.readHostStateSnapshot(identity)).toThrow(/maintenance fence/);
    expect((await suite.store.releaseMaintenanceFence(receipt)).status).toBe('released');
    expect(readPresentSnapshot(suite.store, identity).work).toEqual(seed.nextWork);
  });

  test('rejects an imported active task without a lease before creating host state', async () => {
    suite.store = maintenanceStore();
    const receipt = suite.store.acquireMaintenanceFence(maintenanceBinding());
    const seed = quiescedFixtureSeed();
    seed.nextWork.execution.status = 'active';

    const activeBinding = reconciliationBinding({
      workVersion: { revision: 1, digest: canonicalJsonDigest(seed.nextWork) },
    });

    expect(() =>
      suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, activeBinding, receipt),
    ).toThrow(/imported active work requires a lease/);
    expect(
      suite.database.query<ScalarCountRow, []>('SELECT COUNT(*) AS count FROM agent_host_state').get()?.count,
    ).toBe(0);
    seed.nextWork.execution.status = 'suspended';

    const suspendedBinding = reconciliationBinding({
      workVersion: { revision: 1, digest: canonicalJsonDigest(seed.nextWork) },
    });

    expect(
      suite.store.importReconciledHostState([seed.nextWork], seed.nextLedger, suspendedBinding, receipt).status,
    ).toBe('open');
    await suite.store.releaseMaintenanceFence(receipt);
  });

  test('binds a held maintenance fence to gate opening and restore transitions', async () => {
    suite.store = maintenanceStore();
    const seed = quiescedFixtureSeed();
    const saved = commitHostState(seed);
    const fence = suite.store.acquireMaintenanceFence(maintenanceBinding());
    const binding = reconciliationBinding(saved);
    const wrong = { ...binding, closure_digest: '0'.repeat(64) };

    for (const field of ['manifest_digest', 'bindings_digest', 'closure_digest']) {
      expect(() => suite.store.openReconciliationGate({ ...binding, [field]: '0'.repeat(64) }, fence)).toThrow(
        /maintenance fence does not bind/,
      );
    }

    expect(suite.store.readReconciliationGate()).toBeNull();
    expect(suite.store.openReconciliationGate(binding, fence).status).toBe('open');
    expect(() => suite.store.reserveReconciliationRestore(wrong, fence)).toThrow(/maintenance fence does not bind/);
    expect(requiredValue(suite.store.readReconciliationGate(), 'open reconciliation gate').status).toBe('open');
    const reservation = suite.store.reserveReconciliationRestore(binding, fence);
    expect(() => suite.store.completeReconciliationRestore({ ...reservation, binding: wrong }, fence)).toThrow(
      /maintenance fence does not bind/,
    );
    expect(requiredValue(suite.store.readReconciliationGate(), 'restoring reconciliation gate').status).toBe(
      'restoring',
    );
    expect(suite.store.completeReconciliationRestore(reservation, fence).status).toBe('restored');
    await suite.store.releaseMaintenanceFence(fence);
  });
});
