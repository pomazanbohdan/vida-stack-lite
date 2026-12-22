import { describe, expect, test } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { createHostOperationReservationStore } from '../../src/governance/edictum-boundary.ts';
import { HostStateStore } from '../../src/host-state.ts';
import {
  approvalBinding,
  commitHostState,
  databasePath,
  fixture,
  governanceRows,
  handles,
  identity,
  invokeMalformedTrustedHostInput,
  invokeUnknownFunction,
  operationKey,
  parseJsonRecord,
  recordAt,
  registerHostStateFixtureHooks,
  reopenStore,
  requestDigest,
  requiredValue,
  root,
  setFixtureField,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { reserveRequiredOperation } from '../helpers/continuation-fixture.ts';
import { governanceStoreRows } from '../helpers/session-ledger-readers.ts';
import { rejectionReason } from '../helpers/expect-rejection.ts';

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

const resultDigest = '8'.repeat(64);

function consumeApprovalCounting(store: HostStateStore, onConsume: () => void) {
  return store.consumeApproval('approvals', approvalBinding(), async () => {
    onConsume();
  });
}

describe('host SQLite governance persistence', () => {
  test('rejects malformed namespaces and approval records before any persistent state exists', async () => {
    for (const storeId of ['', '../other', 'a'.repeat(129), 123])
      expect(() => {
        invokeUnknownFunction(store.reserveOperation.bind(store), undefined, [storeId, operationKey, requestDigest]);
      }).toThrow(/namespace/);
    expect(() => store.reserveOperation('operations', 'invalid', requestDigest)).toThrow(/namespace/);
    expect(() => store.reserveOperation('operations', operationKey, 'invalid')).toThrow(/digest/);
    const malformedApproval = { ...approvalBinding() };
    setFixtureField(malformedApproval, 'extra', true);
    await Promise.resolve(
      expect(store.consumeApproval('approvals', malformedApproval, async () => {})).rejects.toThrow(
        /^host workflow approval record is invalid$/,
      ),
    );
    expect(governanceRows()).toEqual([]);
    expect(governanceStoreRows(database)).toEqual([]);
  });
  test('reservation and strict terminal transitions survive reopening without changing work or coordination', () => {
    const before = commitHostState(fixture());
    const reservation = reserveRequiredOperation(store, 'operations', operationKey, requestDigest);
    expect(store.reserveOperation('operations', operationKey, requestDigest)).toBeNull();
    expect(() => store.transitionOperation(reservation, 'applied', resultDigest)).toThrow(/state conflict/);
    reopenStore();
    expect(store.inspectOperation('operations', operationKey)).toEqual(reservation);
    store.transitionOperation(reservation, 'commit_unknown');
    expect(() => store.transitionOperation(reservation, 'aborted')).toThrow(/state conflict/);
    reopenStore();
    expect(requiredValue(store.inspectOperation('operations', operationKey), 'commit unknown operation').status).toBe(
      'commit_unknown',
    );
    store.transitionOperation(reservation, 'applied', resultDigest);
    const rows = governanceRows();
    store.transitionOperation(reservation, 'applied', resultDigest);
    expect(governanceRows()).toEqual(rows);
    expect(() => store.transitionOperation(reservation, 'applied', requestDigest)).toThrow(/result conflict/);
    reopenStore();
    expect(store.inspectOperation('operations', operationKey)).toMatchObject({
      status: 'applied',
      result_digest: resultDigest,
      terminal_revision: 3,
    });
    expect(store.readHostStateSnapshot(identity)).toEqual(before);
  });
  test('pre-commit abort is terminal and namespace ownership cannot be substituted', async () => {
    const first = reserveRequiredOperation(store, 'first', operationKey, requestDigest);
    const other = reserveRequiredOperation(store, 'second', operationKey, requestDigest);
    const adapter = createHostOperationReservationStore(store.governanceCapability, 'first');
    expect(adapter.scope).toBe('host-sqlite');
    expect(adapter.host_capability).toBeUndefined();
    expect(() => adapter.abort(other)).toThrow(/different store/);
    await adapter.abort(first);
    expect(() => adapter.markCommitStarted(first)).toThrow(/state conflict/);
    expect(() => adapter.complete(first, resultDigest)).toThrow(/state conflict/);
    expect(store.inspectOperation('second', operationKey)).toEqual(other);
    const foreign = new HostStateStore(database, 'b'.repeat(64));
    expect(foreign.inspectOperation('first', operationKey)).toBeNull();
    expect(() => foreign.transitionOperation(first, 'aborted')).toThrow(/missing/);
  });
  test.each(['fencing_token', 'request_digest', 'created_at', 'revision'])(
    'rejects a forged reservation %s without changing persisted bytes',
    (field) => {
      const reserved = reserveRequiredOperation(store, 'operations', operationKey, requestDigest);

      const forged = {
        ...reserved,
        [field]: {
          fencing_token: '00000000-0000-0000-0000-000000000000',
          request_digest: resultDigest,
          created_at: '2020-01-01T00:00:00.000Z',
          revision: 2,
        }[field],
      };

      const rows = governanceRows();
      expect(() => store.transitionOperation(forged, 'commit_unknown')).toThrow(/fencing/);
      expect(governanceRows()).toEqual(rows);
    },
  );
  test('corrupt payload, row identity, revision or store identity fails closed', () => {
    store.reserveOperation('operations', operationKey, requestDigest);
    const original = requiredValue(governanceRows()[0], 'original governance row');

    const corruptions = [
      { column: 'payload', value: '{}' },
      { column: 'revision', value: 8 },
      { column: 'digest', value: '0'.repeat(64) },
    ] as const;

    for (const { column, value } of corruptions) {
      database.query<never, [SQLQueryBindings]>(`UPDATE agent_host_governance SET ${column}=?`).run(value);
      const corruptRows = governanceRows();

      const corruptStores = governanceStoreRows(database);

      expect(() => store.inspectOperation('operations', operationKey)).toThrow();
      expect(governanceRows()).toEqual(corruptRows);
      expect(governanceStoreRows(database)).toEqual(corruptStores);

      const originalValues = {
        payload: original.payload,
        revision: original.revision,
        digest: original.digest,
      };

      const originalValue = requiredValue(originalValues[column], `original governance ${column}`);
      database.query<never, [SQLQueryBindings]>(`UPDATE agent_host_governance SET ${column}=?`).run(originalValue);
    }

    database.query<never, [string]>('UPDATE agent_host_governance SET store_id=?').run('foreign');
    const foreignRows = governanceRows();
    expect(() => store.inspectOperation('foreign', operationKey)).toThrow(/row integrity/);
    expect(governanceRows()).toEqual(foreignRows);
    database.query<never, [string]>('UPDATE agent_host_governance SET store_id=?').run('operations');
    database.query<never, [string]>('UPDATE agent_host_governance_stores SET digest=?').run('0'.repeat(64));

    const corruptStoreRows = governanceStoreRows(database);

    const corruptGovernanceRows = governanceRows();
    expect(() => store.inspectOperation('operations', operationKey)).toThrow(/identity/);
    expect(governanceRows()).toEqual(corruptGovernanceRows);
    expect(governanceStoreRows(database)).toEqual(corruptStoreRows);
  });
  test('SQLite insert/transition failures roll back and preserve the external-effect boundary', async () => {
    database.exec(
      "CREATE TRIGGER reject_governance_insert BEFORE INSERT ON agent_host_governance BEGIN SELECT RAISE(ABORT,'injected insert failure'); END",
    );
    expect(() => store.reserveOperation('operations', operationKey, requestDigest)).toThrow(/injected/);
    expect(governanceRows()).toEqual([]);
    expect(governanceStoreRows(database)).toEqual([]);
    database.exec('DROP TRIGGER reject_governance_insert');
    database.exec(
      "CREATE TRIGGER reject_governance_update BEFORE UPDATE ON agent_host_governance BEGIN SELECT RAISE(ABORT,'injected transition failure'); END",
    );
    let calls = 0;
    await Promise.resolve(
      expect(
        consumeApprovalCounting(store, () => {
          calls++;
        }),
      ).rejects.toThrow(/injected/),
    );
    expect(calls).toBe(0);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('reserved');
    database.exec('DROP TRIGGER reject_governance_update');
    await Promise.resolve(
      expect(
        consumeApprovalCounting(store, () => {
          calls++;
        }),
      ).rejects.toThrow(/replay/),
    );
    expect(calls).toBe(0);
  });
  test('approval commits its unknown marker before callback and never replays a successful or throwing callback', async () => {
    let calls = 0;

    const apply = async () => {
      calls++;
      expect(database.inTransaction).toBe(false);
      expect(parseJsonRecord(governanceRows().find((row) => row.kind === 'approval')?.payload ?? '').status).toBe(
        'commit_unknown',
      );
    };

    await store.consumeApproval('approvals', approvalBinding(), apply);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('applied');
    const generation = parseJsonRecord(governanceRows()[0]?.payload ?? '').store_generation;
    reopenStore();
    await Promise.resolve(
      expect(store.consumeApproval('approvals', approvalBinding(), apply)).rejects.toThrow(/replay/),
    );
    const second = { ...approvalBinding(), approval_id: 'approval-2' };
    await Promise.resolve(
      expect(
        store.consumeApproval('approvals', second, async () => {
          calls++;
          throw new Error('external outcome unknown');
        }),
      ).rejects.toThrow(/external outcome/),
    );
    expect(governanceRows().map((row) => parseJsonRecord(row.payload).store_generation)).toEqual([
      generation,
      generation,
    ]);
    reopenStore();
    await Promise.resolve(expect(store.consumeApproval('approvals', second, apply)).rejects.toThrow(/replay/));
    expect(calls).toBe(2);
  });
  test('undefined approval callback rejection leaves durable UNKNOWN and cannot be retried', async () => {
    const binding = { ...approvalBinding(), approval_id: 'approval-undefined' };
    let calls = 0;

    const rejection = await rejectionReason(
      store.consumeApproval('approvals', binding, async () => {
        calls++;
        throw undefined;
      }),
    );

    expect(rejection).toBeUndefined();
    expect(calls).toBe(1);

    const approvalRecord = () =>
      requiredValue(
        governanceRows()
          .map((row) => parseJsonRecord(row.payload))
          .find((row) => recordAt(row, 'binding').approval_id === binding.approval_id),
        'undefined outcome approval receipt',
      );

    expect(approvalRecord().status).toBe('commit_unknown');
    reopenStore();
    expect(approvalRecord().status).toBe('commit_unknown');
    const retainedRows = governanceRows();

    const retainedStores = governanceStoreRows(database);

    const retryFailure = await rejectionReason(
      store.consumeApproval('approvals', binding, async () => {
        calls++;
      }),
    );

    expect(retryFailure).toBeInstanceOf(Error);

    if (!(retryFailure instanceof Error)) throw new Error('UNKNOWN approval replay must return a typed denial.');
    expect(retryFailure.message).toBe('workflow approval receipt replay or commit unknown');
    expect(calls).toBe(1);
    expect(governanceRows()).toEqual(retainedRows);
    expect(governanceStoreRows(database)).toEqual(retainedStores);
    expect(approvalRecord().status).toBe('commit_unknown');
  });
  test('failed final approval commit leaves an inspectable unknown outcome after reopen', async () => {
    database.exec(
      "CREATE TRIGGER reject_approval_final BEFORE UPDATE ON agent_host_governance WHEN NEW.revision=3 BEGIN SELECT RAISE(ABORT,'final commit failure'); END",
    );
    let calls = 0;
    await Promise.resolve(
      expect(
        consumeApprovalCounting(store, () => {
          calls++;
        }),
      ).rejects.toThrow(/final commit/),
    );
    reopenStore();
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('commit_unknown');
    await Promise.resolve(
      expect(
        consumeApprovalCounting(store, () => {
          calls++;
        }),
      ).rejects.toThrow(/replay/),
    );
    expect(calls).toBe(1);
  });
  test('another connection cannot consume an approval while its callback is in flight', async () => {
    const otherDb = new Database(databasePath, { strict: true });
    handles.push(otherDb);
    const other = new HostStateStore(otherDb, workspace);
    let release!: () => void;
    let calls = 0;

    const pending = store.consumeApproval('approvals', approvalBinding(), async () => {
      calls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });

    await Promise.resolve(
      expect(
        other.consumeApproval('approvals', approvalBinding(), async () => {
          calls++;
        }),
      ).rejects.toThrow(/replay/),
    );
    release();
    await pending;
    expect(calls).toBe(1);
  });

  const trustedHostAuthentication = () => ({
    schema: 'TrustedHostAuthentication/v1',
    repositoryRoot: root,
    repositoryId: 'project-repository',
    projectIds: ['project'],
    integrationsDigest: 'e'.repeat(64),
    principal: 'fixture:host',
    configRevision: 1,
    permittedOperations: ['workflow'],
  });

  const baseHostServices = () => ({
    resolveIdentity: () => null,
    verifyApproval: () => null,
    runtimeRevision: () => ({}),
    casWriter: () => {},
  });

  test('opaque governance capability is pinned and cannot be fabricated or paired with a different attempt store', async () => {
    expect(() => {
      invokeUnknownFunction(createHostOperationReservationStore, undefined, [{}]);
    }).toThrow(/opaque/);
    const capability = store.governanceCapability;
    expect(() => {
      setFixtureField(store, 'governanceCapability', {});
    }).toThrow();
    const adapter = createHostOperationReservationStore(capability, 'operations');
    const reservation = reserveRequiredOperation(store, 'operations', operationKey, requestDigest);
    store.transitionOperation = () => {
      throw new Error('replaced method');
    };

    await adapter.markCommitStarted(reservation);
    const other = new HostStateStore(database, workspace);
    expect(() =>
      invokeMalformedTrustedHostInput({
        authentication: trustedHostAuthentication(),
        services: { governanceCapability: capability, workflowAttempts: other, ...baseHostServices() },
      }),
    ).toThrow(/same|share one/);
  });
  test('workflow attempts require the same explicit governance owner for operation reservations', () => {
    const authentication = trustedHostAuthentication();

    const services = baseHostServices();

    expect(() =>
      invokeMalformedTrustedHostInput({
        authentication,
        services: { ...services, workflowAttempts: store },
      }),
    ).toThrow(/share one host state owner/);
    expect(() => invokeMalformedTrustedHostInput({ authentication, services })).not.toThrow();

    const attemptsWithoutOwner = {
      claimWorkflowAssignment: store.claimWorkflowAssignment.bind(store),
      completeWorkflowAttempt: store.completeWorkflowAttempt.bind(store),
      markWorkflowAttemptUncertain: store.markWorkflowAttemptUncertain.bind(store),
      abortUnstartedWorkflowAttempt: store.abortUnstartedWorkflowAttempt.bind(store),
    };

    expect(() =>
      invokeMalformedTrustedHostInput({
        authentication,
        services: { ...services, workflowAttempts: attemptsWithoutOwner },
      }),
    ).toThrow(/share one host state owner/);
  });
});
