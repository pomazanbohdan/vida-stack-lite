import { expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { expectReturned } from './expect-rejection.ts';
import { evidence, bindings, wrapped } from './governance-completeness-fixture.ts';
import { Database } from 'bun:sqlite';
import path from 'node:path';
import os from 'node:os';
import { computeGovernedWriteRequestDigest } from '../../src/contracts/public-ingress.ts';
import {
  createHostOperationReservationStore,
  createTestGovernanceGuard,
  runGovernedWrite,
  validateHostOperationReservation,
} from '../../src/governance/edictum-boundary.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { callWithUntrustedArguments } from './untrusted-call.ts';

type HostStore = ReturnType<typeof createHostOperationReservationStore>;

async function checkGuardedWrite(defaultStore: HostStore) {
  // This uses real HostState SQLite reservation transitions at the public guard boundary.
  // The Cedar and approval callbacks remain test controls; this does not prove external authority
  // or a database write performed by the callback.
  const guardedFixture = evidence();
  let guardedWriteCalls = 0;

  const guard = createTestGovernanceGuard(
    bindings(guardedFixture, {
      reservationStore: defaultStore,
      casWriter: (_request, context) => {
        guardedWriteCalls += 1;

        return { applied: true, fencing_token: context.fencing_token };
      },
    }),
  );

  await Promise.resolve(
    expect(runGovernedWrite(guard, wrapped(guardedFixture))).resolves.toMatchObject({ applied: true }),
  );
  expect(guardedWriteCalls).toBe(1);
  const guardedReservation = await defaultStore.inspect(guardedFixture.operationHash);

  if (guardedReservation === null) throw new Error('guarded HostState reservation is missing');
  expect(expectReturned(() => validateHostOperationReservation(guardedReservation))).toEqual(guardedReservation);
  expect(guardedReservation).toMatchObject({ status: 'applied', store_id: 'candidate-governed-writes' });
}

const storeId = 'native-reservation-test';

async function checkTransitions(store: HostStore, otherStore: HostStore, firstFixture: ReturnType<typeof evidence>) {
  expect(await store.inspect(firstFixture.operationHash)).toBeNull();
  const first = await store.reserve(firstFixture.operationHash, firstFixture.request);

  if (first === null) throw new Error('native reservation was not created');
  expect(expectReturned(() => validateHostOperationReservation(first))).toEqual(first);

  for (const storeId of [123, true, null, undefined, {}, ['store']])
    expect(() => validateHostOperationReservation({ ...first, store_id: storeId })).toThrow(
      'durable reservation record is invalid',
    );
  let revisionCoercions = 0;

  const nonNumericRevision = {
    valueOf: () => {
      revisionCoercions++;

      return 1;
    },
  };

  expect(() => validateHostOperationReservation({ ...first, revision: nonNumericRevision })).toThrow(
    'durable reservation record is invalid',
  );
  expect(revisionCoercions).toBe(0);
  expect(first).toMatchObject({
    store_id: storeId,
    operation_key: firstFixture.operationHash,
    request_digest: computeGovernedWriteRequestDigest(firstFixture.request),
    status: 'reserved',
  });
  expect(await store.reserve(firstFixture.operationHash, firstFixture.request)).toBeNull();
  expect(await store.inspect(firstFixture.operationHash)).toEqual(first);

  expect(() => otherStore.markCommitStarted(first)).toThrow(/different store/);
  expect(() => {
    callWithUntrustedArguments(createHostOperationReservationStore, [{}, storeId]);
  }).toThrow(/opaque/);
  expect(await store.inspect(firstFixture.operationHash)).toEqual(first);

  await store.markCommitStarted(first);
  const unknown = await store.inspect(firstFixture.operationHash);

  if (unknown === null) throw new Error('commit-unknown reservation is missing');
  expect(expectReturned(() => validateHostOperationReservation(unknown))).toEqual(unknown);
  expect(unknown).toMatchObject({ status: 'commit_unknown', request_digest: first.request_digest });
  const resultDigest = 'b'.repeat(64);
  await store.complete(first, resultDigest);
  const applied = await store.inspect(firstFixture.operationHash);

  if (applied === null) throw new Error('applied reservation is missing');
  expect(expectReturned(() => validateHostOperationReservation(applied))).toEqual(applied);
  expect(applied).toMatchObject({ status: 'applied', result_digest: resultDigest });

  const secondFixture = evidence();
  const second = await store.reserve(secondFixture.operationHash, secondFixture.request);

  if (second === null) throw new Error('second native reservation was not created');
  await store.abort(second);
  const aborted = await store.inspect(secondFixture.operationHash);

  if (aborted === null) throw new Error('aborted reservation is missing');
  expect(expectReturned(() => validateHostOperationReservation(aborted))).toEqual(aborted);
  expect(aborted).toMatchObject({ status: 'aborted', request_digest: second.request_digest });

  return { applied, aborted, secondFixture };
}

export async function hostPersistence() {
  const caseDeadline = performance.now() + 5_000;
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-host-reservation-'));
  const openDatabases = new Set<Database>();
  const closeAttempted = new Set<Database>();
  let bodyFailure: { readonly error: unknown } | undefined;
  let caseSucceeded = false;

  try {
    const databasePath = path.join(temporaryRoot, 'governance.sqlite');
    const workspaceId = 'a'.repeat(64);
    const database = new Database(databasePath, { create: true, strict: true });
    openDatabases.add(database);
    database.exec('PRAGMA journal_mode=DELETE');
    database.exec('PRAGMA synchronous=FULL');
    const host = new HostStateStore(database, workspaceId);
    const store = createHostOperationReservationStore(host.governanceCapability, storeId);
    const defaultStore = createHostOperationReservationStore(host.governanceCapability);
    const otherStore = createHostOperationReservationStore(host.governanceCapability, 'other-reservation-test');
    const firstFixture = evidence();

    expect(store.scope).toBe('host-sqlite');
    expect(defaultStore.store_id).toBe('candidate-governed-writes');

    await checkGuardedWrite(defaultStore);
    const { applied, aborted, secondFixture } = await checkTransitions(store, otherStore, firstFixture);
    closeAttempted.add(database);
    database.close(true);
    openDatabases.delete(database);

    const reopenedDatabase = new Database(databasePath, { strict: true });
    openDatabases.add(reopenedDatabase);
    reopenedDatabase.exec('PRAGMA synchronous=FULL');
    const reopenedHost = new HostStateStore(reopenedDatabase, workspaceId);
    const reopenedStore = createHostOperationReservationStore(reopenedHost.governanceCapability, storeId);
    const reopenedApplied = await reopenedStore.inspect(firstFixture.operationHash);
    const reopenedAborted = await reopenedStore.inspect(secondFixture.operationHash);

    if (reopenedApplied === null || reopenedAborted === null)
      throw new Error('reopened native reservation records are missing');
    expect(expectReturned(() => validateHostOperationReservation(reopenedApplied))).toEqual(reopenedApplied);
    expect(expectReturned(() => validateHostOperationReservation(reopenedAborted))).toEqual(reopenedAborted);
    expect(reopenedApplied).toEqual(applied);
    expect(reopenedAborted).toEqual(aborted);

    caseSucceeded = true;
  } catch (error) {
    bodyFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          const closeErrors: unknown[] = [];

          for (const database of openDatabases) {
            if (closeAttempted.has(database)) {
              continue;
            }

            closeAttempted.add(database);

            try {
              database.close(true);
              openDatabases.delete(database);
            } catch (error) {
              closeErrors.push(error);
            }
          }

          if (closeErrors.length > 0) throw new AggregateError(closeErrors, 'Native reservation database close failed');

          if (!caseSucceeded || bodyFailure !== undefined || performance.now() >= caseDeadline) return undefined;
          rmSync(temporaryRoot, { recursive: true, force: true });

          return 'removed';
        },
      ],
      bodyFailure,
    );
  }
}
