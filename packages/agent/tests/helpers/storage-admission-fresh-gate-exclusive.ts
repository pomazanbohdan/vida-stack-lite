import { expect } from 'bun:test';
import {
  type Observers,
  type RepositoryFixture,
  rejectedError,
  includesError,
} from './storage-admission-fresh-gate-fixture.ts';
import { Database } from 'bun:sqlite';
import {
  acquireStorageReadAdmission,
  withExclusiveStorageAdmission,
  withExclusiveServiceOperationAdmission,
} from '../../src/config/storage-read-admission.js';
import {
  closeNativeWorkspaceDatabase,
  openUnadmittedWorkspaceDatabase,
} from '../../src/config/workspace-database-raw.js';
import { expectRejection, rejectionReason } from './expect-rejection.ts';

interface PairedHandles {
  source?: Database;
  gate?: Database;
}

interface GateTrace {
  gateHandle?: Database;
  armed: boolean;
  gateCloseAttempts: number;
  gateClosed: boolean;
}

function interruptGate({ observeClose, observeExec, onDisarm, onCleanup }: Observers) {
  const firstCloseError = new Error('injected first exclusive gate close interruption');
  const secondCloseError = new Error('injected second exclusive gate close interruption');
  const exclusiveBegins: Database[] = [];

  const trace: GateTrace = {
    armed: false,
    gateCloseAttempts: 0,
    gateClosed: false,
  };

  onDisarm(() => {
    trace.armed = false;
  });
  onCleanup(() => {
    if (trace.gateHandle && !trace.gateClosed) closeNativeWorkspaceDatabase(trace.gateHandle);
  });
  observeClose(
    (db) => {
      if (trace.armed) {
        if (!trace.gateHandle) trace.gateHandle = db;

        if (db === trace.gateHandle) {
          trace.gateCloseAttempts += 1;

          if (trace.gateCloseAttempts === 1) throw firstCloseError;

          if (trace.gateCloseAttempts === 2) throw secondCloseError;
        }
      }
    },
    (db) => {
      if (db === trace.gateHandle) trace.gateClosed = true;
    },
  );
  observeExec((db, sql) => {
    if (sql === 'BEGIN EXCLUSIVE') exclusiveBegins.push(db);
  });

  return { trace, firstCloseError, secondCloseError, exclusiveBegins };
}

export async function exclusiveGate(fixture: RepositoryFixture, observers: Observers) {
  const initialized = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
  initialized.close();

  const { trace, firstCloseError, secondCloseError, exclusiveBegins } = interruptGate(observers);
  let ownerChecks = 0;
  let operationCalls = 0;
  let savedProof: { readonly owner: string; assertActive(this: void): void } | undefined;

  const verifyOwner = () => {
    ownerChecks += 1;

    return 'held service-operation owner';
  };

  const invoke = (operation: () => Promise<void>) =>
    withExclusiveServiceOperationAdmission(fixture.root, fixture.workspaceId, verifyOwner, async (proof) => {
      operationCalls += 1;
      await operation();
      proof.assertActive();
    });

  const firstAttempt = withExclusiveServiceOperationAdmission(
    fixture.root,
    fixture.workspaceId,
    verifyOwner,
    async (proof) => {
      operationCalls += 1;
      savedProof = proof;
      trace.armed = true;
    },
  );

  await expectRejection(firstAttempt, /injected first exclusive gate close interruption/u);
  expect(await rejectionReason(firstAttempt)).toBe(firstCloseError);
  expect(trace.gateHandle).toBeDefined();
  expect(trace.gateCloseAttempts).toBe(1);
  expect(trace.gateClosed).toBe(false);
  expect(trace.gateHandle!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);
  expect(() => savedProof!.assertActive()).toThrow(/capability expired/u);
  expect(exclusiveBegins).toHaveLength(1);
  expect(exclusiveBegins[0]).toBe(trace.gateHandle);

  const ownerChecksBeforeRetry = ownerChecks;
  const callbacksBeforeRetry = operationCalls;
  const retryAttempt = invoke(async () => {});

  const retryReason = await rejectedError(retryAttempt);

  await expectRejection(retryAttempt, /pending.*(?:close|cleanup)|(?:close|cleanup).*pending/u);

  expect(includesError(retryReason, secondCloseError)).toBe(true);
  expect(trace.gateCloseAttempts).toBe(2);
  expect(trace.gateClosed).toBe(false);
  expect(ownerChecks).toBe(ownerChecksBeforeRetry);
  expect(operationCalls).toBe(callbacksBeforeRetry);
  expect(exclusiveBegins).toHaveLength(1);
  expect(exclusiveBegins[0]).toBe(trace.gateHandle);
  expect(trace.gateHandle!.query<{ value: bigint }, []>('SELECT 1 AS value').get()?.value).toBe(1n);

  await invoke(async () => {
    expect(trace.gateCloseAttempts).toBe(3);
    expect(trace.gateClosed).toBe(true);
  });
  expect(trace.gateCloseAttempts).toBe(3);
  expect(exclusiveBegins).toHaveLength(2);

  await invoke(async () => {
    expect(trace.gateCloseAttempts).toBe(3);
  });
  expect(trace.gateCloseAttempts).toBe(3);
  expect(exclusiveBegins).toHaveLength(3);
}

function interruptSource({ observeClose, observeExec }: Observers) {
  const firstSourceCloseError = new Error('injected first captured source close interruption');
  const secondSourceCloseError = new Error('injected second captured source close interruption');
  const sourceCloseOrder: string[] = [];
  const exclusiveBegins: Database[] = [];

  const handles: PairedHandles = {};

  const trace = {
    ...handles,
    sourceCloseAttempts: 0,
    sourceClosed: false,
    gateClosed: false,
    gateCloseAttempts: 0,
    gateRollbackCount: 0,
  };

  observeClose(
    (db) => {
      if (db === trace.source) {
        trace.sourceCloseAttempts += 1;

        if (trace.sourceCloseAttempts === 1) {
          sourceCloseOrder.push('source-interrupted-1');
          throw firstSourceCloseError;
        }

        if (trace.sourceCloseAttempts === 2) {
          sourceCloseOrder.push('source-interrupted-2');
          throw secondSourceCloseError;
        }
      }

      if (db === trace.gate) trace.gateCloseAttempts += 1;
    },
    (db) => {
      if (db === trace.source) {
        trace.sourceClosed = true;
        sourceCloseOrder.push('source-closed');
      }

      if (db === trace.gate) {
        trace.gateClosed = true;
        sourceCloseOrder.push('gate-closed');
      }
    },
  );
  observeExec((db, sql) => {
    if (sql === 'BEGIN EXCLUSIVE') {
      exclusiveBegins.push(db);
      trace.gate ??= db;
    }

    if (db === trace.gate && sql === 'ROLLBACK') {
      trace.gateRollbackCount += 1;
      sourceCloseOrder.push('gate-rollback');
    }
  });

  return { trace, exclusiveBegins, sourceCloseOrder, firstSourceCloseError, secondSourceCloseError };
}

export async function capturedSource(fixture: RepositoryFixture, observers: Observers) {
  const { trace, exclusiveBegins, sourceCloseOrder, firstSourceCloseError, secondSourceCloseError } =
    interruptSource(observers);

  const relative = '.vida/aux.sqlite';
  const bodyError = new Error('injected captured source body failure');
  let verifierCalls = 0;
  let bodyCalls = 0;

  let verifiedOwner:
    | { readonly captureSource: (database: Database) => void; readonly closeSource: (database: Database) => void }
    | undefined;

  const invoke = () =>
    withExclusiveStorageAdmission(
      fixture.root,
      fixture.workspaceId,
      (sourceOwner) => {
        verifierCalls += 1;
        verifiedOwner = sourceOwner;

        const opened = openUnadmittedWorkspaceDatabase(fixture.root, relative, false, true, sourceOwner.captureSource);

        trace.source ??= opened;

        return 'held Host fence';
      },
      async (proof) => {
        bodyCalls += 1;

        if (!verifiedOwner) throw new Error('exclusive verifier did not provide its captured source owner');
        expect(proof.captureSource).toBe(verifiedOwner.captureSource);
        expect(proof.closeSource).toBe(verifiedOwner.closeSource);

        if (bodyCalls === 1) throw bodyError;
        proof.assertActive();
      },
    );

  const firstAttempt = invoke();

  const firstError = await rejectedError(firstAttempt);

  expect(firstError).toBeDefined();
  expect(includesError(firstError, bodyError)).toBe(true);
  expect(includesError(firstError, firstSourceCloseError)).toBe(true);
  expect(trace.source).toBeDefined();
  expect(trace.sourceCloseAttempts).toBe(1);
  let competingCloseError: unknown;

  try {
    closeNativeWorkspaceDatabase(trace.source!);
  } catch (error) {
    competingCloseError = error;
  }

  expect(String(competingCloseError)).toMatch(/another cleanup owner/u);
  expect(trace.sourceCloseAttempts).toBe(1);
  expect(trace.sourceClosed).toBe(false);
  expect(trace.source!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
  expect(trace.gate).toBeDefined();
  expect(trace.gate!.inTransaction).toBe(true);
  expect(trace.gateRollbackCount).toBe(0);
  expect(trace.gateCloseAttempts).toBe(0);
  expect(trace.gateClosed).toBe(false);
  expect(exclusiveBegins).toHaveLength(1);
  expect(exclusiveBegins[0]).toBe(trace.gate);

  const verifierCallsBeforeRetry = verifierCalls;
  const bodyCallsBeforeRetry = bodyCalls;
  const retryAttempt = invoke();

  const retryError = await rejectedError(retryAttempt);

  await expectRejection(retryAttempt, /pending.*(?:close|cleanup)|(?:close|cleanup).*pending/u);
  expect(includesError(retryError, secondSourceCloseError)).toBe(true);
  expect(trace.sourceCloseAttempts).toBe(2);
  expect(trace.sourceClosed).toBe(false);
  expect(trace.source!.query<{ value: bigint }, []>('SELECT value FROM fixture').get()?.value).toBe(1n);
  expect(trace.gate!.inTransaction).toBe(true);
  expect(trace.gateRollbackCount).toBe(0);
  expect(trace.gateCloseAttempts).toBe(0);
  expect(verifierCalls).toBe(verifierCallsBeforeRetry);
  expect(bodyCalls).toBe(bodyCallsBeforeRetry);
  expect(exclusiveBegins).toHaveLength(1);

  await invoke();
  expect(trace.sourceCloseAttempts).toBe(3);
  expect(trace.sourceClosed).toBe(true);
  expect(trace.gateRollbackCount).toBeGreaterThan(0);
  expect(trace.gateCloseAttempts).toBeGreaterThan(0);
  expect(sourceCloseOrder.indexOf('source-closed')).toBeLessThan(sourceCloseOrder.indexOf('gate-rollback'));
  expect(sourceCloseOrder.indexOf('gate-rollback')).toBeLessThan(sourceCloseOrder.indexOf('gate-closed'));
  expect(exclusiveBegins).toHaveLength(2);
}

export const relatives = ['.vida/aux-a.sqlite', '.vida/aux-b.sqlite'] as const;

function interruptLastSource({ observeClose, observeExec, onDisarm }: Observers) {
  const sourceCloseError = new Error('injected second source close interruption');
  const gateCloseError = new Error('injected last-source gate close interruption');
  const captured: Database[] = [];
  const closed = new Set<Database>();
  const sourceCloseAttempts = new Map<Database, number>();
  const exclusiveBegins: Database[] = [];
  const closeOrder: string[] = [];

  const trace = { gateCloseAttempts: 0 };
  let injectFaults = true;

  onDisarm(() => {
    injectFaults = false;
  });
  observeClose(
    (db) => {
      const sourceAttempts = captured.includes(db) ? (sourceCloseAttempts.get(db) ?? 0) + 1 : 0;

      if (captured.includes(db)) sourceCloseAttempts.set(db, sourceAttempts);

      if (injectFaults && db === captured[1] && sourceAttempts === 1) throw sourceCloseError;

      if (exclusiveBegins.includes(db)) {
        if (db === exclusiveBegins[0]) {
          trace.gateCloseAttempts += 1;

          if (injectFaults && trace.gateCloseAttempts === 1) {
            closeOrder.push('gate-close-interrupted');
            throw gateCloseError;
          }
        }
      }
    },
    (db) => {
      if (captured.includes(db)) closed.add(db);

      if (db === captured[1]) closeOrder.push('source-b-closed');

      if (exclusiveBegins.includes(db)) closed.add(db);

      if (db === exclusiveBegins[0]) closeOrder.push('gate-closed');
    },
  );
  observeExec((db, sql) => {
    if (sql === 'BEGIN EXCLUSIVE') exclusiveBegins.push(db);

    if (db === exclusiveBegins[0] && sql === 'ROLLBACK') closeOrder.push('gate-rollback');
  });

  return {
    trace,
    captured,
    closed,
    sourceCloseAttempts,
    exclusiveBegins,
    closeOrder,
    sourceCloseError,
    gateCloseError,
  };
}

export async function twoSources(fixture: RepositoryFixture, observers: Observers) {
  const {
    trace,
    captured,
    closed,
    sourceCloseAttempts,
    exclusiveBegins,
    closeOrder,
    sourceCloseError,
    gateCloseError,
  } = interruptLastSource(observers);

  let verifierCalls = 0;
  let bodyCalls = 0;

  const invoke = () =>
    withExclusiveStorageAdmission(
      fixture.root,
      fixture.workspaceId,
      (sourceOwner) => {
        verifierCalls += 1;

        for (const relative of relatives) {
          const source = openUnadmittedWorkspaceDatabase(fixture.root, relative, false, true, (database) => {
            captured.push(database);
            sourceOwner.captureSource(database);
          });

          expect(captured.at(-1)).toBe(source);
        }

        return 'held Host fence';
      },
      async (proof) => {
        bodyCalls += 1;
        proof.assertActive();
      },
    );

  const firstAttempt = invoke();

  const firstError = await rejectedError(firstAttempt);

  expect(includesError(firstError, sourceCloseError)).toBe(true);
  expect(captured).toHaveLength(2);
  const firstSource = captured[0]!;
  const lastSource = captured[1]!;
  const gate = exclusiveBegins[0];
  expect(gate).toBeDefined();
  expect(sourceCloseAttempts.get(firstSource)).toBe(1);
  expect(closed.has(firstSource)).toBe(true);
  expect(sourceCloseAttempts.get(lastSource)).toBe(1);
  expect(closed.has(lastSource)).toBe(false);
  expect(gate!.inTransaction).toBe(true);
  expect(closeOrder).not.toContain('gate-rollback');
  expect(trace.gateCloseAttempts).toBe(0);

  const verifierCallsBeforeRetry = verifierCalls;
  const bodyCallsBeforeRetry = bodyCalls;
  const secondAttempt = invoke();

  const secondError = await rejectedError(secondAttempt);

  await expectRejection(secondAttempt, /pending.*(?:close|cleanup)|(?:close|cleanup).*pending/u);
  expect(includesError(secondError, gateCloseError)).toBe(true);
  expect(sourceCloseAttempts.get(firstSource)).toBe(1);
  expect(sourceCloseAttempts.get(lastSource)).toBe(2);
  expect(closed.has(lastSource)).toBe(true);
  expect(gate!.inTransaction).toBe(false);
  expect(trace.gateCloseAttempts).toBe(1);
  expect(verifierCalls).toBe(verifierCallsBeforeRetry);
  expect(bodyCalls).toBe(bodyCallsBeforeRetry);
  expect(exclusiveBegins).toHaveLength(1);
  expect(closeOrder.indexOf('source-b-closed')).toBeLessThan(closeOrder.indexOf('gate-rollback'));
  expect(closeOrder.indexOf('gate-rollback')).toBeLessThan(closeOrder.indexOf('gate-close-interrupted'));

  await invoke();
  expect(exclusiveBegins).toHaveLength(2);
  expect(captured).toHaveLength(4);
  expect(sourceCloseAttempts.get(firstSource)).toBe(1);
  expect(sourceCloseAttempts.get(lastSource)).toBe(2);

  for (const source of captured.slice(2)) {
    expect(sourceCloseAttempts.get(source)).toBe(1);
    expect(closed.has(source)).toBe(true);
  }

  expect(trace.gateCloseAttempts).toBe(2);
  expect(closeOrder.indexOf('gate-close-interrupted')).toBeLessThan(closeOrder.indexOf('gate-closed'));
  expect(verifierCalls).toBe(2);
  expect(bodyCalls).toBe(2);
}
