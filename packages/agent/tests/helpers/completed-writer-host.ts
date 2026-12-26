import { expect, setSystemTime } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  advanceInitialSourcePrewriterFixture,
  createInitialSourceWorkFixture,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  fixtureFrontierProof,
  frontierCodeRequest,
  hostDatabase as initialSourceHostDatabase,
  hostLedger as initialSourceHostLedger,
  hostStore as initialSourceHostStore,
  continuationState as initialSourceState,
  issueInitialSourceFixtureWriter,
  prepareInitialSourceFrontier,
  trustedHostFixtureVerifier,
  withInitialSourceCleanup,
} from './initial-source-work-fixture.ts';
import { createCompletedSourceReportRecoveryFixture } from './completed-source-report-recovery-fixture.ts';
import { runtimePackageBeforeimageFixture } from './runtime-package-beforeimage-fixture.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type HostStateStore } from '../../src/host-state.ts';
import {
  admitDisjointInitialSourcePeers,
  completeReadonlyFixtureHostPreparation,
  expectTerminalHostResultMutationDenied,
  nativeHostWorkflowCaseTimeoutMs,
  prepareSameWorkQueuedTaskSource,
  readFixtureHostRows,
  requiredValue,
} from './host-state-test-shared.ts';

type Mode = 'rollback' | 'terminal-history' | 'commit' | 'next-wave' | 'queued-ticket' | 'frontier-history';

type Fixture = Awaited<ReturnType<typeof createInitialSourceWorkFixture>>;

type Prepared = Awaited<ReturnType<typeof prepareInitialSourceFrontier>>;

type FrontierReceipt = ReturnType<HostStateStore['commitReadOnlyFrontierRuntimeCode']> | null;

async function issueCompletedWriter(
  mode: Mode,
  f: Fixture,
  prepared: Prepared,
  frontierReceipt: FrontierReceipt,
  deadline: number,
) {
  if (performance.now() >= deadline)
    throw new Error('Completed Source report fixture preparation exhausted its deadline');
  expect(prepared.receipt.status).toBe('initial_request_ready');
  expect(prepared.journal.state.items.every((item) => item.issue_id === null)).toBe(true);
  const preparedAt = performance.now();

  const peers =
    mode === 'next-wave' || mode === 'queued-ticket' || mode === 'frontier-history'
      ? undefined
      : admitDisjointInitialSourcePeers(f, mode === 'commit');

  const queuedSource = mode === 'queued-ticket' ? await prepareSameWorkQueuedTaskSource(f) : undefined;

  if (queuedSource) {
    const state = initialSourceState(f);
    const input = requiredValue(f.input, 'Admitted resource-history producer input');

    const producer = initialSourceHostLedger(f).beginSessionProducer({
      selection: input.selection,
      context: { ...input.context, scope_digest: state.work.binding.work_source_revision },
      workflowId: state.work.binding.workflow_id,
      runId: requiredValue(state.work.execution.run_id, 'Resource-history engine run'),
      projectIds: f.identity.project_ids,
      phase: 'initialize',
      sourceScope: requiredValue(state.journal.source_scope, 'Resource-history producer Source scope'),
    });

    initialSourceHostStore(f).settleSessionProducer(producer, state.journalVersion);
    expect(initialSourceState(f)).toEqual(state);
    queuedSource.verifyPreserved();
  }

  const peersReadyAt = performance.now();

  const readonlyPreparation =
    mode === 'rollback' || mode === 'terminal-history' ? completeReadonlyFixtureHostPreparation(f) : undefined;

  if (readonlyPreparation)
    expect(initialSourceState(f).work.execution.assignment_attempts).toEqual([readonlyPreparation.attempt]);
  const issued = await issueInitialSourceFixtureWriter(f);
  const readyAt = performance.now();

  if (readyAt >= deadline) throw new Error('Completed Source report fixture reservation exhausted its deadline');
  const sourceBefore = issued.journal.state.source_scope;

  if (!sourceBefore) throw new Error('Native writer fixture has no Source snapshot');
  const host = initialSourceHostStore(f);
  const db = initialSourceHostDatabase(f);
  const before = initialSourceState(f);

  if (mode === 'commit') {
    const persistedBefore = readFixtureHostRows(db);
    const recoveryState = host.readCompletedSourceReportRecoveryState(f.identity, 1);
    expect(recoveryState.host.work).toEqual(before.work);
    expect(recoveryState.host.ledger).toEqual(before.ledger);
    expect(recoveryState.host.workVersion).toEqual(before.workVersion);
    expect(recoveryState.host.ledgerVersion).toEqual(before.ledgerVersion);
    expect(recoveryState.journal).toEqual({ state: issued.journal.state, version: issued.journal.version });
    expect(recoveryState.initialReceipt).toEqual(prepared.receipt);
    expect(recoveryState.frontierReceipt).toBeNull();
    expect(recoveryState.recoveryReceipt).toBeNull();
    expect(readFixtureHostRows(db)).toEqual(persistedBefore);
    expect(db.inTransaction).toBe(false);
  }

  expect(
    before.work.execution.assignment_attempts.find((attempt) => attempt.attempt_id === issued.hostAttemptId),
  ).toMatchObject({ status: 'started', result: null, result_digest: null });
  expect(issued.journal.state.items[0]?.host_reservation?.approvalAction).toBe('source.write');
  // A controlled private-fixture effect and report; no writer argv or consumer effect is observed.
  const changedPath = f.documents[0];
  const changedFile = path.join(f.root, changedPath);
  writeFileSync(changedFile, readFileSync(changedFile, 'utf8') + 'fixture writer output\n');
  const sourceAfter = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), f.documents);
  const summary = 'Controlled Host fixture Source report';

  const observation = parseSessionBridgeObservation({
    schema: 'VidaSessionObservation/v1',
    action_id: issued.writer.request.action_id,
    host_attempt_id: issued.hostAttemptId,
    changed_paths: [changedPath],
    issue_id: issued.writer.issue_id,
    agent_id: 'fixture:host-source-writer',
    tool_call_ref: 'fixture:host-source-report',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: ['fixture://host-source-report'],
  });

  const reportPath = path.join(f.root, '.agent/work', f.identity.work_id, 'host-source-report.json');
  writeFileSync(reportPath, JSON.stringify(observation) + '\n');

  const nativeRecovery = createCompletedSourceReportRecoveryFixture(
    {
      root: f.root,
      identity: f.identity,
      documents: f.documents,
      config: f.config,
      hostStore: host,
      continuationState: () => initialSourceState(f),
    },
    issued.writer,
    issued.hostAttemptId,
    observation,
    sourceBefore,
    sourceAfter,
    frontierReceipt,
    reportPath,
  );

  const controlledEndpoint = {
    currentRuntimeCodeDigest: canonicalJsonDigest({ fixture_only: true, endpoint: 'post-report-runtime' }),
    currentManifestDigest: canonicalJsonDigest({ fixture_only: true, manifest: 'post-report-runtime' }),
    nativeSelfAttestationDigest: canonicalJsonDigest({ fixture_only: true, attestation: 'post-report-runtime' }),
  };
  // Only the external new-runtime proof is controlled; Host creates its own transition history.

  const recovery: typeof nativeRecovery =
    mode === 'commit' || mode === 'terminal-history'
      ? {
          ...nativeRecovery,
          request: { ...nativeRecovery.request, ...controlledEndpoint },
          verifyCurrent(candidate, state) {
            expect({
              currentRuntimeCodeDigest: candidate.currentRuntimeCodeDigest,
              currentManifestDigest: candidate.currentManifestDigest,
              nativeSelfAttestationDigest: candidate.nativeSelfAttestationDigest,
            }).toEqual(controlledEndpoint);

            const verified = nativeRecovery.verifyCurrent(
              {
                ...candidate,
                currentRuntimeCodeDigest: nativeRecovery.request.currentRuntimeCodeDigest,
                currentManifestDigest: nativeRecovery.request.currentManifestDigest,
                nativeSelfAttestationDigest: nativeRecovery.request.nativeSelfAttestationDigest,
              },
              state,
            );

            return {
              ...verified,
              currentRuntime: {
                ...verified.currentRuntime,
                codeDigest: controlledEndpoint.currentRuntimeCodeDigest,
                manifestDigest: controlledEndpoint.currentManifestDigest,
              },
              nativeSelfAttestationDigest: controlledEndpoint.nativeSelfAttestationDigest,
            };
          },
        }
      : nativeRecovery;

  return {
    f,
    prepared,
    frontierReceipt,
    peers,
    queuedSource,
    readonlyPreparation,
    issued,
    sourceBefore,
    host,
    db,
    before,
    changedPath,
    sourceAfter,
    observation,
    controlledEndpoint,
    recovery,
    preparedAt,
    peersReadyAt,
    readyAt,
  };
}

export type CompletedWriter = Awaited<ReturnType<typeof issueCompletedWriter>>;

export async function retryCompletedWriter(writer: CompletedWriter, mode: Exclude<Mode, 'commit'>) {
  const { f, host, db, recovery, frontierReceipt, prepared, queuedSource, readonlyPreparation, issued, observation } =
    writer;

  const retried = host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent);
  expect(retried.status).toBe('completed_report_recovered');
  expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(retried);

  if (frontierReceipt) {
    expect(host.readInitialSourceFrontierCodeRebindReceipt(f.identity, 1, prepared.receipt.continuation_id)).toEqual(
      frontierReceipt,
    );
    expect(retried.record.request.frontierReceiptId).toBe(frontierReceipt.original_receipt_id);
    expect(retried.record.request.frontierRequestDigest).toBe(frontierReceipt.record.request_digest);
  }

  const restored = initialSourceState(f);

  if (queuedSource) {
    const rowsBeforeLineageRead = readFixtureHostRows(db);

    const lineage = requiredValue(
      host.readInitialSourceContinuationLineageView(f.identity, 1),
      'Atomic completed-recovery Initial Source lineage view',
    );

    expect(lineage.receipt).toEqual(prepared.receipt);
    expect(lineage.completedSourceReportRecovery).toEqual(retried);
    expect(lineage.bindingCheckpoint).toEqual({
      schema: 'InitialSourceBindingCheckpoint/v1',
      continuation_id: prepared.receipt.continuation_id,
      request_digest: prepared.receipt.request_digest,
      work_version: restored.workVersion,
      boundary_binding_digest: canonicalJsonDigest(prepared.receipt.successor_work.binding),
    });
    expect(Array.isArray(lineage.runtimeCodeContinuations)).toBe(true);
    expect(readFixtureHostRows(db)).toEqual(rowsBeforeLineageRead);
    expect(db.inTransaction).toBe(false);
    expect(restored.ledger.tickets.find((ticket) => ticket.ticket_id === queuedSource.ticket.ticket_id)).toEqual({
      ...queuedSource.ticket,
      status: 'released',
      active_resources: [],
      blocked_resources: [],
      expires_at: null,
    });
    await queuedSource.verifyUnsupportedBoundary();
    queuedSource.verifyPreserved();
  }

  expect(restored.workVersion).toEqual(retried.work_version);
  expect(restored.work.execution.assignment_attempts).toHaveLength(readonlyPreparation ? 2 : 1);

  if (readonlyPreparation) {
    const readonlyAttempt = readonlyPreparation.attempt;
    expect(readonlyAttempt.attempt_id).not.toBe(issued.hostAttemptId);
    expect(restored.work.execution.assignment_attempts[0]).toEqual(readonlyAttempt);
  }

  if (mode === 'terminal-history') {
    const readonlyAttempt = requiredValue(readonlyPreparation, 'completed readonly preparation').attempt;
    expect(retried.record.successor_work.binding.runtime_code_digest).not.toBe(
      retried.record.prior_work.binding.runtime_code_digest,
    );
    expect(retried.record.prior_work.execution.assignment_attempts).toContainEqual(readonlyAttempt);
    expect(retried.record.successor_work.execution.assignment_attempts).toContainEqual(readonlyAttempt);
  }

  const recoveryReceiptRows = db.query(
    'SELECT * FROM agent_host_completed_source_report_recovery WHERE workspace_id=? AND work_id=? AND attempt=1',
  );

  const recoveryReceiptBefore = recoveryReceiptRows.all(host.workspaceId, f.identity.work_id);
  expect(recoveryReceiptBefore).toHaveLength(1);
  expect(
    restored.work.execution.assignment_attempts.find((attempt) => attempt.attempt_id === issued.hostAttemptId),
  ).toMatchObject({
    status: 'completed',
    result: observation,
    result_digest: canonicalJsonDigest(observation),
  });

  if (mode === 'terminal-history') {
    expectTerminalHostResultMutationDenied(
      db,
      host,
      f.identity,
      restored.work,
      'completed Source report recovery binding history is not continuous',
    );
    expect(initialSourceState(f)).toEqual(restored);
    expect(recoveryReceiptRows.all(host.workspaceId, f.identity.work_id)).toEqual(recoveryReceiptBefore);
    expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(retried);
  }

  return { retried, restored, recoveryReceiptRows, recoveryReceiptBefore };
}

export async function withCompletedWriter(mode: Mode, verify: (writer: CompletedWriter) => Promise<void>) {
  const started = performance.now();
  const deadline = started + nativeHostWorkflowCaseTimeoutMs;
  let rootOwned: string | undefined;
  let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  let packageBeforeimage: ReturnType<typeof runtimePackageBeforeimageFixture> | undefined;
  let packageBeforeimageRoot: string | undefined;
  let completed = false;
  let clockHeld = false;
  await withInitialSourceCleanup(
    async () => {
      const initialize = async () => {
        const f = await createInitialSourceWorkFixture({
          onRoot: (created) => {
            rootOwned = created;
            console.info('Completed Source report Host fixture root: ' + created);
          },
        });

        fixture = f;
        const admittedAt = performance.now();

        if (performance.now() >= deadline)
          throw new Error('Completed Source report fixture setup exhausted its deadline');
        setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
        clockHeld = true;
        const prepared = await prepareInitialSourceFrontier(f, packageBeforeimage ? 'readonly' : 'writer');

        return { f, prepared, admittedAt };
      };

      if (mode === 'frontier-history')
        packageBeforeimage = runtimePackageBeforeimageFixture(tmpdir(), 'vida-agent', (created) => {
          packageBeforeimageRoot = created;
          console.info('Host runtime beforeimage data: ' + created);
        });

      const { f, prepared, admittedAt } = packageBeforeimage
        ? await packageBeforeimage.bindBeforeimage(initialize)
        : await initialize();

      let frontierReceipt: ReturnType<HostStateStore['commitReadOnlyFrontierRuntimeCode']> | null = null;

      if (packageBeforeimage) {
        const request = { ...frontierCodeRequest(f), newRuntimeCodeDigest: packageBeforeimage.current.digest };
        expect(request.oldRuntimeCodeDigest).toBe(packageBeforeimage.before.digest);
        const proof = trustedHostFixtureVerifier(f, fixtureFrontierProof(request), packageBeforeimage.access);
        frontierReceipt = initialSourceHostStore(f).commitReadOnlyFrontierRuntimeCode(request, proof);
        expect(frontierReceipt.current_runtime_code_digest).toBe(packageBeforeimage.current.digest);
        await advanceInitialSourcePrewriterFixture(f);
      }

      const writer = await issueCompletedWriter(mode, f, prepared, frontierReceipt, deadline);
      const { peers, preparedAt, peersReadyAt, readyAt } = writer;

      if (mode !== 'commit') setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
      await verify(writer);
      peers?.verifyUnchanged();
      console.info(
        JSON.stringify({
          fixture: 'completed-source-report-host',
          mode,
          setup_ms: readyAt - started,
          admission_ms: admittedAt - started,
          frontier_ms: preparedAt - admittedAt,
          peers_ms: peersReadyAt - preparedAt,
          writer_ms: readyAt - peersReadyAt,
          body_ms: performance.now() - readyAt,
        }),
      );

      if (performance.now() >= deadline) throw new Error('Completed Source report fixture body exhausted its deadline');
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
        'Completed Source report fixture clock restoration',
      );

      if (rootOwned) {
        const withinDeadline = performance.now() < deadline;

        if (completed && withinDeadline && mode !== 'queued-ticket')
          await rm(rootOwned, { recursive: true, force: true });
        else {
          console.error('Retained completed Source report Host fixture: ' + rootOwned);

          if (completed && !withinDeadline)
            throw new Error('Completed Source report fixture cleanup exhausted its deadline');
        }
      }
    },
    'Completed Source report Host fixture',
  );

  if (packageBeforeimageRoot) await rm(packageBeforeimageRoot, { recursive: true, force: true });
}
