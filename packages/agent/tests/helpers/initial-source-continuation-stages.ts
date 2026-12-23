import { expect, mock, setSystemTime } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { withFrontierJournalFixture } from './configured-frontier-host-fixture.ts';
import { runtimeCodeFixtureRequest } from './continuation-fixture.ts';
import {
  admitDisjointInitialSourcePeers,
  arrayAt,
  completeReadonlyFixtureHostPreparation,
  expectTerminalHostResultMutationDenied,
  failedFinalHostCaseTimeoutMs,
  initialSourceHostContinuationTimeoutMs,
  presentSnapshot,
  readFixtureHostRows,
  recordAt,
  requiredValue,
  withTemporaryFixtureHostState,
  withTemporaryFixtureReceipt,
} from './host-state-test-shared.ts';
import {
  changeOneAcceptedDocument,
  createInitialSourceWorkFixture,
  continuationState as initialSourceState,
  currentJournal as initialSourceJournal,
  currentProof as initialSourceProof,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  fixtureFrontierProof,
  frontierCodeRequest,
  hostDatabase as initialSourceHostDatabase,
  hostStore as initialSourceHostStore,
  initialRequest as initialSourceRequest,
  prepareInitialSourceFrontier,
  trustedHostFixtureVerifier,
  withExpiredOwner as withExpiredInitialSourceOwner,
  withInitialSourceCleanup,
  type InitialWorkFixture,
} from './initial-source-work-fixture.ts';
import { qualifiedRuntimeCodeEndpointFixture } from './qualified-runtime-code-fixture.ts';
import { nativeSessionLedgerRow } from './session-ledger-readers.ts';

async function prepareInitialSourceContinuation(current: InitialWorkFixture) {
  const store = initialSourceHostStore(current);
  expect(current.originalEngine?.step_id).toBe('wave-0');
  expect(current.originalEngine?.requests).toHaveLength(1);
  expect(current.originalEngine?.observations).toEqual([]);
  const peers = admitDisjointInitialSourcePeers(current);
  const source = changeOneAcceptedDocument(current);
  const request = initialSourceRequest(current);
  const before = presentSnapshot(store.readHostStateSnapshot(current.identity));
  const journalBefore = initialSourceJournal(current);
  const fixtureDatabase = initialSourceHostDatabase(current);
  const persistedBefore = readFixtureHostRows(fixtureDatabase);
  expect(request.authorizedSourceChanges.map((change) => change.path)).toEqual([current.documents[1]]);
  expect(request.currentSourceScope).toEqual(source);
  expect(request.currentInitialRequest.stage_id).toBe('synthesize_task');
  expect(store.readInitialSourceContinuationReceipt(current.identity, 1)).toBeNull();

  return { before, current, fixtureDatabase, journalBefore, peers, persistedBefore, request, source, store };
}

type InitialSourceContinuationStage = Awaited<ReturnType<typeof prepareInitialSourceContinuation>>;

export async function withInitialSourceContinuationStage(
  run: (stage: InitialSourceContinuationStage) => Promise<void> | void,
) {
  const started = performance.now();
  const deadline = started + initialSourceHostContinuationTimeoutMs;
  let ownedRoot: string | undefined;
  let f: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  let completed = false;

  await withInitialSourceCleanup(
    async () => {
      const current = await createInitialSourceWorkFixture({
        onRoot: (created) => {
          ownedRoot = created;
          console.info('Initial Source Host fixture root: ' + created);
        },
      });

      f = current;
      const preparedAt = performance.now();

      if (preparedAt >= deadline) throw new Error('Initial Source fixture exhausted its case deadline.');
      const stage = await prepareInitialSourceContinuation(current);

      await run(stage);
      console.info(
        JSON.stringify({
          fixture: 'initial-source-native-host',
          setup_ms: preparedAt - started,
          body_ms: performance.now() - preparedAt,
        }),
      );
      completed = true;
    },
    async () => {
      if (f) await f.close();

      if (ownedRoot) {
        if (completed && performance.now() < deadline) await rm(ownedRoot, { recursive: true, force: true });
        else console.error('Retained Initial Source fixture: ' + ownedRoot);
      }
    },
    'Initial Source Host fixture',
  );

  if (performance.now() >= deadline) throw new Error('Initial Source Host case exhausted its deadline.');
}

export function runExtraSnapshotAdmission(stage: InitialSourceContinuationStage) {
  const { before, current, fixtureDatabase, store } = stage;

  const admissionSnapshot = requiredValue(
    before.work.artifacts.find((artifact) => artifact.artifact_id === 'admission-source-snapshot'),
    'Initial Source admission snapshot',
  );

  const extraSnapshot = {
    ...admissionSnapshot,
    artifact_id: 'fixture-secondary-admission-snapshot',
    path: '.agent/secondary-admission-snapshot.v1.json',
  };

  writeFileSync(
    path.join(current.root, extraSnapshot.path),
    readFileSync(path.join(current.root, admissionSnapshot.path)),
  );
  withTemporaryFixtureHostState(
    fixtureDatabase,
    () => {
      const appended = presentSnapshot(
        store.compareAndSwapHostState({
          expectedWork: before.workVersion,
          expectedLedger: before.ledgerVersion,
          expectedMaintenanceGeneration: before.maintenanceGeneration,
          nextWork: {
            ...before.work,
            revision: before.work.revision + 1,
            lifecycle: { ...before.work.lifecycle, revision: before.work.lifecycle.revision + 1 },
            artifacts: [...before.work.artifacts, extraSnapshot],
          },
          nextLedger: { ...before.ledger, revision: before.ledger.revision + 1 },
        }),
      );

      expect(appended.work.artifacts).toEqual([...before.work.artifacts, extraSnapshot]);
    },
    () => {
      const adverseRequest = initialSourceRequest(current);
      withExpiredInitialSourceOwner(current, () => {
        expect(() =>
          store.continueInitialSource(adverseRequest, (state) => initialSourceProof(current, state)),
        ).toThrow('artifact reference has foreign authority binding');
      });
    },
  );
  expect(store.readHostStateSnapshot(current.identity)).toEqual(before);
}

export function runStaleContinuationBattery(stage: InitialSourceContinuationStage) {
  const { current, fixtureDatabase, persistedBefore, request, store } = stage;

  withExpiredInitialSourceOwner(current, () => {
    let verifications = 0;

    const verifyCurrent: Parameters<HostStateStore['continueInitialSource']>[1] = (state) => {
      verifications += 1;

      return initialSourceProof(current, state);
    };

    const staleRequests = [
      {
        request: {
          ...request,
          expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 },
        },
        error: 'state compare-and-swap conflict',
      },
      {
        request: {
          ...request,
          expectedLedger: { ...request.expectedLedger, revision: request.expectedLedger.revision + 1 },
        },
        error: 'state compare-and-swap conflict',
      },
      {
        request: {
          ...request,
          expectedJournal: { ...request.expectedJournal, revision: request.expectedJournal.revision + 1 },
        },
        error: 'initial Source continuation Journal CAS or checksum changed',
      },
      {
        request: { ...request, expectedMaintenanceGeneration: request.expectedMaintenanceGeneration + 1 },
        error: 'maintenance generation is stale or missing',
      },
    ];

    for (const denied of staleRequests) {
      expect(() => store.continueInitialSource(denied.request, verifyCurrent)).toThrow(denied.error);
      const persisted = readFixtureHostRows(fixtureDatabase);
      expect(persisted.host).toEqual(persistedBefore.host);
      expect(persisted.journal).toEqual(persistedBefore.journal);
      expect(store.readInitialSourceContinuationReceipt(current.identity, 1)).toBeNull();
    }

    expect(verifications).toBe(0);
    expect(() =>
      store.continueInitialSource(request, () => {
        throw new Error('fixture current-proof failure');
      }),
    ).toThrow('fixture current-proof failure');
    const afterVerifierFailure = readFixtureHostRows(fixtureDatabase);
    expect(afterVerifierFailure.host).toEqual(persistedBefore.host);
    expect(afterVerifierFailure.journal).toEqual(persistedBefore.journal);
    expect(store.readInitialSourceContinuationReceipt(current.identity, 1)).toBeNull();
  });
}

export function runFreshnessAndContinuation(stage: InitialSourceContinuationStage) {
  const { before, current, journalBefore, request, store } = stage;

  withExpiredInitialSourceOwner(current, () => {
    let verifications = 0;

    const verifyCurrent: Parameters<HostStateStore['continueInitialSource']>[1] = (state) => {
      verifications += 1;

      return initialSourceProof(current, state);
    };

    const changedDocument = path.join(current.root, current.documents[1]);
    const beforeDocument = readFileSync(changedDocument);
    let freshnessChecks = 0;
    let freshnessFailure: { error: unknown } | undefined;

    try {
      expect(() =>
        store.continueInitialSource(request, (state) => {
          freshnessChecks += 1;

          if (freshnessChecks === 2)
            writeFileSync(changedDocument, Buffer.concat([beforeDocument, Buffer.from('late fixture change\n')]));

          return initialSourceProof(current, state);
        }),
      ).toThrow('Source, runtime package, permission or initial engine proof changed during Host CAS');
      expect(freshnessChecks).toBe(2);
    } catch (error) {
      freshnessFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            writeFileSync(changedDocument, beforeDocument);

            return undefined;
          },
        ],
        freshnessFailure,
      );
    }

    expect(readFileSync(changedDocument)).toEqual(beforeDocument);
    expect(store.readHostStateSnapshot(current.identity)).toEqual(before);
    expect(initialSourceJournal(current)).toEqual(journalBefore);
    expect(store.readInitialSourceContinuationReceipt(current.identity, 1)).toBeNull();
    const receipt = store.continueInitialSource(request, verifyCurrent);
    const after = presentSnapshot(store.readHostStateSnapshot(current.identity));
    const journalAfter = initialSourceJournal(current);
    expect(receipt).toMatchObject({
      status: 'initial_request_ready',
      rights_granted: false,
      accepted_result: false,
      runtime_acceptance: false,
    });
    expect(after.work.binding.lifecycle_work_id).toBe(before.work.binding.lifecycle_work_id);
    expect(after.work.binding.work_source_revision).toBe(request.currentSourceScope.digest);
    expect(after.work.binding.runtime_code_digest).toBe(request.currentRuntimeCodeDigest);
    expect(after.work.contracts).toEqual(before.work.contracts);
    expect(after.work.lease?.thread_id).toBe(request.nativeSessionHandle);
    expect(after.workVersion.revision).toBe(before.workVersion.revision + 1);
    expect(after.ledgerVersion.revision).toBe(before.ledgerVersion.revision + 1);
    expect(journalAfter.version.revision).toBe(journalBefore.version.revision + 1);
    expect(journalAfter.state.items).toEqual([
      { request: request.currentInitialRequest, issue_id: null, observation: null },
    ]);
    expect(journalAfter.state.completed).toEqual(journalBefore.state.completed);
    expect(store.readInitialSourceContinuationReceipt(current.identity, 1)).toEqual(receipt);
    expect(verifications).toBe(2);
  });
}

export function runContinuationReceiptBattery(stage: InitialSourceContinuationStage) {
  const { current, fixtureDatabase, peers, request, source, store } = stage;

  withExpiredInitialSourceOwner(current, () => {
    let verifications = 0;

    const verifyCurrent: Parameters<HostStateStore['continueInitialSource']>[1] = (state) => {
      verifications += 1;

      return initialSourceProof(current, state);
    };

    const receipt = store.continueInitialSource(request, verifyCurrent);
    const after = presentSnapshot(store.readHostStateSnapshot(current.identity));
    const journalAfter = initialSourceJournal(current);

    expect(verifications).toBe(2);

    const continuedRows = readFixtureHostRows(fixtureDatabase);

    const continuationRows = fixtureDatabase.query(
      'SELECT * FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? ORDER BY attempt',
    );

    const continuationBefore = continuationRows.all(store.workspaceId, current.identity.work_id);
    expect(continuationBefore).toHaveLength(1);
    withTemporaryFixtureReceipt(
      fixtureDatabase,
      'agent_host_initial_source_continuation',
      store.workspaceId,
      current.identity.work_id,
      (changed) => {
        const prior = recordAt(changed, 'prior_work'),
          successor = recordAt(changed, 'successor_work');

        for (const work of [prior, successor]) {
          const reference = arrayAt(recordAt(work, 'lifecycle'), 'references').find(
            (entry) => isPlainRecord(entry) && entry.kind === 'implementation_scope',
          );

          if (!isPlainRecord(reference)) throw new Error('Native implementation scope reference is missing');
          reference.artifact_schema = 'Evidence/v1';
        }

        const priorDigest = canonicalJsonDigest(prior);
        recordAt(changed, 'prior_work_version').digest = priorDigest;
        recordAt(recordAt(changed, 'request'), 'expectedWork').digest = priorDigest;
        recordAt(changed, 'work_version').digest = canonicalJsonDigest(successor);
        changed.request_digest = canonicalJsonDigest(changed.request);
      },
      () =>
        expect(() => store.readHostStateSnapshot(current.identity)).toThrow(
          'lifecycle artifact authority binding differs from current work',
        ),
    );
    expect(store.readHostStateSnapshot(current.identity)).toEqual(after);
    expect(continuationRows.all(store.workspaceId, current.identity.work_id)).toEqual(continuationBefore);
    expect(() =>
      store.continueInitialSource(
        {
          ...request,
          attempt: 2,
          expectedWork: after.workVersion,
          expectedLedger: after.ledgerVersion,
          expectedJournal: journalAfter.version,
        },
        verifyCurrent,
      ),
    ).toThrow('initial Source continuation Journal CAS or checksum changed');
    expect(readFixtureHostRows(fixtureDatabase)).toEqual(continuedRows);
    expect(continuationRows.all(store.workspaceId, current.identity.work_id)).toEqual(continuationBefore);
    expect(store.readInitialSourceContinuationReceipt(current.identity, 1)).toEqual(receipt);
    expect(store.readInitialSourceContinuationReceipt(current.identity, 2)).toBeNull();
    expect(verifications).toBe(2);
    expect(store.continueInitialSource(request, verifyCurrent)).toEqual(receipt);
    expect(verifications).toBe(2);
    expect(() =>
      store.continueInitialSource(
        { ...request, nativeSessionHandle: request.nativeSessionHandle + '-foreign' },
        verifyCurrent,
      ),
    ).toThrow('initial Source continuation retry differs from its immutable receipt');
    expect(store.readHostStateSnapshot(current.identity)).toEqual(after);
    expect(initialSourceJournal(current)).toEqual(journalAfter);
    expect(source).toEqual(snapshotDeclaredSources(requireSafeRepositoryAccess(current.root), current.documents));
    const codeProof = mock(qualifiedRuntimeCodeEndpointFixture);
    expect(() =>
      store.commitQualifiedRuntimeCodeContinuation(
        runtimeCodeFixtureRequest(current.identity, after, journalAfter),
        codeProof,
      ),
    ).toThrow('qualified runtime code continuation: owner, Source, run or quiescence differs');
    expect(codeProof).not.toHaveBeenCalled();
    expect(readFixtureHostRows(fixtureDatabase)).toEqual(continuedRows);
    expect(continuationRows.all(store.workspaceId, current.identity.work_id)).toEqual(continuationBefore);
    expect(fixtureDatabase.inTransaction).toBe(false);
    peers.verifyUnchanged();
  });
}

async function prepareReadonlyFrontier(f: InitialWorkFixture, deadline: number) {
  const prepared = await prepareInitialSourceFrontier(f, 'readonly');

  if (performance.now() >= deadline) throw new Error('Readonly frontier preparation exhausted its deadline');

  expect(prepared.journal.state.items).toHaveLength(1);
  expect(prepared.journal.state.items[0]).toMatchObject({
    request: { stage_id: 'review_source_prewrite' },
    issue_id: null,
    observation: null,
  });

  return { f, prepared };
}

type ReadonlyFrontierStage = Awaited<ReturnType<typeof prepareReadonlyFrontier>>;

export async function withReadonlyFrontierStage(run: (stage: ReadonlyFrontierStage) => Promise<void> | void) {
  const started = performance.now();
  const deadline = started + failedFinalHostCaseTimeoutMs;
  let rootOwned: string | undefined;
  let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  let completed = false;
  let clockHeld = false;

  await withInitialSourceCleanup(
    async () => {
      const f = await createInitialSourceWorkFixture({
        onRoot: (root) => {
          rootOwned = root;
          console.info('Readonly frontier Host fixture root: ' + root);
        },
      });

      fixture = f;

      if (performance.now() >= deadline) throw new Error('Readonly frontier fixture setup exhausted its deadline');
      setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
      clockHeld = true;
      const stage = await prepareReadonlyFrontier(f, deadline);

      await run(stage);
      console.info(
        JSON.stringify({ fixture: 'readonly-frontier-native-host', elapsed_ms: performance.now() - started }),
      );

      if (performance.now() >= deadline) throw new Error('Readonly frontier body exhausted its deadline');
      completed = true;
    },
    async () => {
      await withInitialSourceCleanup(
        async () => {
          if (fixture) await fixture.close();
        },
        () => {
          if (clockHeld) setSystemTime();
        },
        'Readonly frontier clock restoration',
      );

      if (rootOwned) {
        if (completed && performance.now() < deadline) await rm(rootOwned, { recursive: true, force: true });
        else {
          console.error('Retained readonly frontier Host fixture: ' + rootOwned);

          if (completed) throw new Error('Readonly frontier cleanup exhausted its deadline');
        }
      }
    },
    'Readonly frontier Host fixture',
  );
}

export function runStaleOwnerSuspendDenial(stage: ReadonlyFrontierStage) {
  const { f, prepared } = stage;

  const frontierStore = initialSourceHostStore(f);
  const frontierBefore = initialSourceState(f);
  const suspendedRequest = frontierCodeRequest(f);
  const suspendedVerifier = mock(trustedHostFixtureVerifier(f, fixtureFrontierProof(suspendedRequest)));
  withTemporaryFixtureHostState(
    initialSourceHostDatabase(f),
    () => {
      suspendLocalWork({
        store: frontierStore,
        identity: f.identity,
        journal: prepared.journal,
        expectedWork: frontierBefore.workVersion,
        expectedLedger: frontierBefore.ledgerVersion,
        expectedMaintenanceGeneration: frontierBefore.maintenanceGeneration,
        nativeSessionHandle: suspendedRequest.nativeSessionHandle,
        userRequestPointer: 'fixture:readonly-frontier-stale-owner',
        requestIntent: 'linked_correction',
        config: f.config,
        documentationContext: {
          repository_root: f.root,
          repository_id: f.identity.repository_id,
          project_id: 'sample',
          work_id: f.identity.work_id,
        },
      });
    },
    () => {
      expect(frontierStore.readHostStateSnapshot(f.identity).work?.lease).toBeNull();
      expect(initialSourceJournal(f)).toEqual(prepared.journal);
      expect(frontierStore.readInitialSourceContinuationReceipt(f.identity, 1)).toEqual(prepared.receipt);
      expect(() => frontierStore.commitReadOnlyFrontierRuntimeCode(suspendedRequest, suspendedVerifier)).toThrow(
        'frontier recovery control owner resources or FIFO changed',
      );
      expect(suspendedVerifier).not.toHaveBeenCalled();
    },
  );
  expect(initialSourceState(f)).toEqual(frontierBefore);
}

function prepareReadonlyRebind(stage: ReadonlyFrontierStage) {
  const { f, prepared } = stage;

  const readonlyPreparation = completeReadonlyFixtureHostPreparation(f);
  const peers = admitDisjointInitialSourcePeers(f);
  const host = initialSourceHostStore(f);
  const db = initialSourceHostDatabase(f);
  const before = initialSourceState(f);
  const request = frontierCodeRequest(f);
  const verify = trustedHostFixtureVerifier(f, fixtureFrontierProof(request));
  const persistedBefore = readFixtureHostRows(db);
  const verifierState = { calls: 0 };

  const checkedVerify: typeof verify = (candidate, state) => {
    verifierState.calls++;

    return verify(candidate, state);
  };

  const journalRow = requiredValue(
    nativeSessionLedgerRow(db, host.workspaceId, f.identity.work_id),
    'readonly frontier native Journal',
  );

  return {
    before,
    checkedVerify,
    db,
    f,
    host,
    journalRow,
    peers,
    persistedBefore,
    prepared,
    readonlyPreparation,
    request,
    verifierState,
  };
}

type ReadonlyRebindStage = ReturnType<typeof prepareReadonlyRebind>;

function runReadonlyRebindDenials(stage: ReadonlyRebindStage) {
  const { checkedVerify, db, f, host, journalRow, persistedBefore, prepared, request, verifierState } = stage;

  withFrontierJournalFixture(
    { db, workspaceId: host.workspaceId, identity: f.identity, root: f.root },
    journalRow,
    { ...prepared.journal.state, items: [] },
    (expectedJournal) => {
      const corruptRows = readFixtureHostRows(db);
      expect(() => host.commitReadOnlyFrontierRuntimeCode({ ...request, expectedJournal }, checkedVerify)).toThrow(
        'frontier action is not configured readonly',
      );
      expect(verifierState.calls).toBe(0);
      expect(readFixtureHostRows(db)).toEqual(corruptRows);
      expect(db.inTransaction).toBe(false);
    },
  );
  expect(readFixtureHostRows(db)).toEqual(persistedBefore);
  expect(() =>
    host.commitReadOnlyFrontierRuntimeCode(
      { ...request, expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 } },
      checkedVerify,
    ),
  ).toThrow('state compare-and-swap conflict');
  expect(verifierState.calls).toBe(0);
  expect(readFixtureHostRows(db)).toEqual(persistedBefore);
  expect(host.readInitialSourceFrontierCodeRebindReceipt(f.identity, 1, request.initialContinuationId)).toBeNull();
}

export function completeReadonlyRebind(stage: ReadonlyFrontierStage) {
  const rebind = prepareReadonlyRebind(stage);
  const { before, checkedVerify, f, host, readonlyPreparation, request, verifierState } = rebind;

  runReadonlyRebindDenials(rebind);

  const receipt = host.commitReadOnlyFrontierRuntimeCode(request, checkedVerify);
  const after = initialSourceState(f);
  expect(verifierState.calls).toBe(2);
  expect(receipt).toMatchObject({
    status: 'rebound',
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
    current_runtime_code_digest: request.newRuntimeCodeDigest,
  });
  expect(after.work).toEqual({
    ...before.work,
    revision: before.work.revision + 1,
    binding: {
      ...before.work.binding,
      runtime_code_digest: request.newRuntimeCodeDigest,
      runtime_source_revision: request.newRuntimeCodeDigest,
    },
    lifecycle: {
      ...before.work.lifecycle,
      revision: before.work.lifecycle.revision + 1,
      config_binding: {
        ...before.work.lifecycle.config_binding,
        runtime_code_digest: request.newRuntimeCodeDigest,
      },
    },
  });
  expect(after.work).toEqual(receipt.record.successor_work);
  expect(after.work.execution.assignment_attempts).toEqual([readonlyPreparation.attempt]);
  expect(after.workVersion).toEqual(receipt.record.work_version);
  expect(after.ledger).toEqual(before.ledger);
  expect(after.ledgerVersion).toEqual(before.ledgerVersion);
  expect(after.journal).toEqual(before.journal);
  expect(after.journalVersion).toEqual(before.journalVersion);

  return { ...rebind, after, receipt };
}

export function runReadonlyRebindHistory(
  stage: ReadonlyFrontierStage,
  completed: ReturnType<typeof completeReadonlyRebind>,
) {
  const { f, prepared } = stage;
  const { after, checkedVerify, db, host, peers, readonlyPreparation, receipt, request, verifierState } = completed;

  expect(host.readInitialSourceContinuationReceipt(f.identity, 1)).toEqual(prepared.receipt);
  expect(host.readInitialSourceContinuationReceipt(f.identity, 2)).toBeNull();
  expect(host.readInitialSourceFrontierCodeRebindReceipt(f.identity, 2, request.initialContinuationId)).toBeNull();
  expect(host.readInitialSourceFrontierCodeRebindReceipt(f.identity, 1, request.initialContinuationId)).toEqual(
    receipt,
  );
  expect(host.commitReadOnlyFrontierRuntimeCode(request, checkedVerify)).toEqual(receipt);
  expect(() =>
    host.commitReadOnlyFrontierRuntimeCode(
      { ...request, nativeSessionHandle: request.nativeSessionHandle + '-foreign' },
      checkedVerify,
    ),
  ).toThrow('frontier rebind retry differs from the committed request');
  expect(verifierState.calls).toBe(2);
  expect(initialSourceState(f)).toEqual(after);
  expectTerminalHostResultMutationDenied(
    db,
    host,
    f.identity,
    after.work,
    'initial-source frontier code rebind assignment history differs',
  );
  expect(initialSourceState(f)).toEqual(after);
  const laterPreparation = completeReadonlyFixtureHostPreparation(f, 'fixture_readonly_after_rebind');
  const later = initialSourceState(f);
  expect(later.work.execution.assignment_attempts).toEqual([readonlyPreparation.attempt, laterPreparation.attempt]);
  expect(laterPreparation.attempt.assignment_id).not.toBe(readonlyPreparation.attempt.assignment_id);
  expect(later.work.binding).toEqual(after.work.binding);
  expect(later.journal).toEqual(after.journal);
  expect(later.ledger).toEqual(after.ledger);
  expect(host.commitReadOnlyFrontierRuntimeCode(request, checkedVerify)).toEqual(receipt);
  expect(initialSourceState(f)).toEqual(later);
  peers.verifyUnchanged();
}
