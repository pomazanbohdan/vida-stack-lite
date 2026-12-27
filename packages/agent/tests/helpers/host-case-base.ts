import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { rejectionReason } from './expect-rejection.ts';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { HostStateStore, openHostStateDatabase, withHostStateExclusiveTransaction } from '../../src/host-state.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.ts';
import * as trustedHostSurface from '../../src/trusted-host.ts';
import {
  configuredInstructionRoot,
  identity,
  invokeUnknownFunction,
  root,
  workspace,
  type HostStateSqlRow,
} from './host-state-test-shared.ts';
import { sqliteSchemaRows } from './host-state-sql-readers.ts';
import { isDatabaseClose, store, database } from './host-case-context.ts';

const instructionBytes = () => {
  for (const name of ['AGENTS.md', 'AGENT.sidecar.md']) {
    expect(readFileSync(path.join(root, name))).toEqual(readFileSync(path.join(configuredInstructionRoot, name)));
  }
};

const transactionClose = async (outcome: 'error' | 'undefined' | 'return') => {
  const primary = outcome === 'error' ? new Error('controlled exclusive operation failure') : undefined;

  const input = {
    repositoryRoot: root,
    databaseRelativePath: 'exclusive-transaction.sqlite',
    workspaceId: workspace,
  };

  const target = path.join(root, input.databaseRelativePath);
  const capturedClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

  if (!isDatabaseClose(capturedClose)) throw new Error('Native SQLite close method is missing.');
  const nativeClose = capturedClose;
  const closeFailure = new Error('controlled exclusive native close failure');
  let closeCalls = 0;
  let restore = () => {};
  let failure: unknown;

  try {
    failure = await rejectionReason(
      Promise.resolve().then(() =>
        withHostStateExclusiveTransaction(input, () => {
          const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
            this: Database,
            ...args: Parameters<Database['close']>
          ) {
            if (this.filename === target) {
              closeCalls++;
              throw closeFailure;
            }

            nativeClose.call(this, ...args);
          });

          restore = () => closeSpy.mockRestore();

          if (outcome !== 'return') throw primary;

          return 'observed but unclosed result';
        }),
      ),
    );
  } finally {
    restore();
    retryPendingWorkspaceDatabaseCloses();
  }

  expect(closeCalls).toBe(1);
  expect(failure).toBeInstanceOf(AggregateError);

  if (!(failure instanceof AggregateError)) throw new Error('Exclusive transaction did not aggregate failures.');

  if (outcome === 'return') {
    expect(failure.errors).toEqual([closeFailure]);
  } else {
    expect(failure.errors).toHaveLength(2);
    expect(failure.errors[0]).toBe(primary);
    const cleanup: unknown = failure.errors[1];
    expect(cleanup).toBeInstanceOf(AggregateError);

    if (!(cleanup instanceof AggregateError)) throw new Error('Paired close failure was not retained.');
    expect(cleanup.errors).toEqual([closeFailure]);
  }

  expect(withHostStateExclusiveTransaction(input, () => 'observed result')).toBe('observed result');
};

const trustedSource = () => {
  expect(trustedHostSurface.HostStateStore).toBe(HostStateStore);
  expect(trustedHostSurface.openHostStateDatabase).toBe(openHostStateDatabase);
  expect(trustedHostSurface.createTrustedHostComposition).toBeTypeOf('function');
  expect('createTestTrustedHostLauncherCapability' in trustedHostSurface).toBe(false);
};

const absentWork = () => {
  const before = store.readWorkspaceSnapshot();
  expect(before.work).toEqual([]);
  expect(before.ledger).toBeNull();
  const schemaBefore = sqliteSchemaRows(database);
  expect(store.readDeliveredWorkContinuation(identity, 1)).toBeNull();
  expect(store.readDeliveredWorkContinuationReceipt(identity, 1)).toBeNull();
  expect(store.readConfiguredFrontierRecoveryView(identity, 1)).toBeNull();
  expect(store.readInitialSourceContinuationReceipt(identity, 1)).toBeNull();
  expect(store.readInitialSourceFrontierCodeRebindReceipt(identity, 1, 'a'.repeat(64))).toBeNull();
  expect(store.readFailedPrewriterRecoveryReceipt(identity, 1)).toBeNull();
  expect(store.readCompletedSourceReportRecoveryReceipt(identity, 1)).toBeNull();
  expect(store.readHistoricalTerminalSynthesisCapture(identity, 1, 'absent-action')).toBeNull();
  expect(
    store.retrieveCorrectiveAuthorization({
      identity,
      attempt: 1,
      journal: { revision: 1, digest: '0'.repeat(64) },
      stageIds: ['develop_task'],
      userInstructionRef: 'fixture:absent-work-read',
    }),
  ).toBeNull();
  const hostRows = database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id');
  const absentRows = hostRows.all();
  let leaseVerifications = 0;
  // Raw runtime DTOs deliberately violate the nonnull TypeScript version contract.

  const malformedLeaseRequest = {
    identity,
    attempt: 1,
    nativeSessionHandle: 'absent-owner',
    generation: 1,
    expectedWork: null,
    expectedLedger: null,
    expectedJournal: { revision: 1, digest: '0'.repeat(64) },
    expectedMaintenanceGeneration: store.readHostStateSnapshot(identity).maintenanceGeneration,
    verifyCurrent: () => {
      leaseVerifications++;
      throw new Error('Absent Work must not reach a lease verifier');
    },
  };

  for (const variant of [
    {
      invoke: store.renewActiveLocalLease.bind(store),
      message: 'lease renewal owner, fencing identity or live expiry differs',
    },
    {
      invoke: store.recoverExpiredLocalLease.bind(store),
      message: 'expired lease recovery owner, fencing identity or live expiry differs',
    },
  ]) {
    expect(() => {
      invokeUnknownFunction(variant.invoke, undefined, [malformedLeaseRequest]);
    }).toThrow(variant.message);
    expect(leaseVerifications).toBe(0);
    expect(hostRows.all()).toEqual(absentRows);
    expect(store.readWorkspaceSnapshot()).toEqual(before);
    expect(sqliteSchemaRows(database)).toEqual(schemaBefore);
    expect(database.inTransaction).toBe(false);
  }

  expect(store.readWorkspaceSnapshot()).toEqual(before);
  expect(sqliteSchemaRows(database)).toEqual(schemaBefore);
};

export { instructionBytes, transactionClose, trustedSource, absentWork };
