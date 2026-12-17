// Completed Source report Host recovery scenarios split from the recovery suite (lane B-E20bz124).
// Fixture lifecycle state mirrors host-state.test.ts via registerHostStateFixtureHooks.
import { expect, setSystemTime, spyOn, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  advanceInitialSourcePrewriterFixture,
  createInitialSourceWorkFixture,
  currentJournal as initialSourceJournal,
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
} from '../helpers/initial-source-work-fixture.ts';
import { withFrontierJournalFixture } from '../helpers/configured-frontier-host-fixture.ts';
import { createCompletedSourceReportRecoveryFixture } from '../helpers/completed-source-report-recovery-fixture.ts';
import { runtimePackageBeforeimageFixture } from '../helpers/runtime-package-beforeimage-fixture.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { admitLocalSessionWork } from '../../src/orchestration/local-work-admission.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { Database } from 'bun:sqlite';
import { type HostStateStore, type WorkState } from '../../src/host-state.ts';
import {
  openConfiguredMastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  admitDisjointInitialSourcePeers,
  completeReadonlyFixtureHostPreparation,
  expectTerminalHostResultMutationDenied,
  nativeHostWorkflowCaseTimeoutMs,
  parseJsonRecord,
  prepareSameWorkQueuedTaskSource,
  presentSnapshot,
  readFixtureHostRows,
  recordAt,
  registerHostStateFixtureHooks,
  requiredLease,
  requiredValue,
  type GovernanceSqlRow,
  type RevisionPayloadDigestSqlRow,
} from '../helpers/host-state-test-shared.ts';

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

test.each(['next-wave', 'queued-ticket', 'frontier-history'] as const)(
  'completed Source report Host recovery %s preserves genuine writer lineage',
  async (mode: 'rollback' | 'terminal-history' | 'commit' | 'next-wave' | 'queued-ticket' | 'frontier-history') => {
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

        if (mode !== 'commit') {
          setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));

          if (mode === 'rollback') {
            const persistedBefore = readFixtureHostRows(db);

            const journalRow = requiredValue(
              db
                .query<RevisionPayloadDigestSqlRow, [string, string]>(
                  'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
                )
                .get(host.workspaceId, f.identity.work_id),
              'Report recovery original Journal row',
            );

            const malformed = {
              ...issued.journal.state,
              items: [],
              completed: [
                ...issued.journal.state.completed,
                {
                  step_id: requiredValue(issued.journal.state.step_id, 'Writer wave step'),
                  items: issued.journal.state.items,
                },
              ],
            };

            const historicalItem = requiredValue(
              issued.journal.state.completed.flatMap((wave) => wave.items)[0],
              'Actual prior readonly item for refused current-wave corruption',
            );

            expect(historicalItem.request.action_id).not.toBe(recovery.request.actionId);

            const differentChangedPath = requiredValue(
              f.documents.find((file) => file !== changedPath),
              'Different declared Source path for refusal',
            );

            for (const corrupt of [
              {
                journal: malformed,
                nextJournal: {
                  ...recovery.request.nextJournal,
                  items: [],
                  completed: [
                    ...issued.journal.state.completed,
                    {
                      step_id: requiredValue(issued.journal.state.step_id, 'Writer wave step'),
                      items: recovery.request.nextJournal.items,
                    },
                  ],
                },
                changedPaths: recovery.request.changedPaths,
                error: 'successor Journal does not preserve its completed prefix',
                verifierCalls: 1,
              },
              {
                journal: { ...issued.journal.state, items: [...issued.journal.state.items, historicalItem] },
                nextJournal: {
                  ...recovery.request.nextJournal,
                  items: [...recovery.request.nextJournal.items, historicalItem],
                },
                changedPaths: [differentChangedPath],
                error: 'completed Source report recovery source-scope diff differs from original ownership',
                verifierCalls: 0,
              },
            ]) {
              withFrontierJournalFixture(
                { db, workspaceId: host.workspaceId, identity: f.identity, root: f.root },
                journalRow,
                corrupt.journal,
                (expectedJournal) => {
                  const corruptRows = readFixtureHostRows(db);
                  const schema = () => db.query('SELECT name,sql FROM sqlite_master ORDER BY name').all();
                  const beforeSchema = schema();

                  const receiptRows = () =>
                    db
                      .query('SELECT name FROM sqlite_master WHERE name=?')
                      .get('agent_host_completed_source_report_recovery')
                      ? db.query('SELECT * FROM agent_host_completed_source_report_recovery').all()
                      : [];

                  const beforeReceipts = receiptRows();

                  const governance = () =>
                    db
                      .query('SELECT * FROM agent_host_governance ORDER BY workspace_id,store_id,kind,record_key')
                      .all();

                  const beforeGovernance = governance();
                  let verifierCalls = 0;
                  expect(() =>
                    host.commitCompletedSourceReportRecovery(
                      {
                        ...recovery.request,
                        expectedJournal,
                        nextJournal: corrupt.nextJournal,
                        changedPaths: corrupt.changedPaths,
                      },
                      (...args) => {
                        verifierCalls += 1;

                        return recovery.verifyCurrent(...args);
                      },
                    ),
                  ).toThrow(corrupt.error);
                  expect(verifierCalls).toBe(corrupt.verifierCalls);
                  expect(readFixtureHostRows(db)).toEqual(corruptRows);
                  expect(receiptRows()).toEqual(beforeReceipts);
                  expect(schema()).toEqual(beforeSchema);
                  expect(governance()).toEqual(beforeGovernance);
                  expect(db.inTransaction).toBe(false);
                },
              );
              expect(readFixtureHostRows(db)).toEqual(persistedBefore);
            }

            db.exec(
              "CREATE TRIGGER fixture_recovery_journal_fault BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'fixture recovery Journal fault'); END",
            );
            let faultFailure: { error: unknown } | undefined;

            try {
              expect(() => host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toThrow(
                'fixture recovery Journal fault',
              );
              expect(readFixtureHostRows(db)).toEqual(persistedBefore);
              expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toBeNull();
            } catch (error) {
              faultFailure = { error };
              throw error;
            } finally {
              completeOwnedCleanup(
                [
                  () => {
                    db.exec('DROP TRIGGER fixture_recovery_journal_fault');

                    return undefined;
                  },
                ],
                faultFailure,
              );
            }
          }

          const retried = host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent);
          expect(retried.status).toBe('completed_report_recovered');
          expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(retried);

          if (frontierReceipt) {
            expect(
              host.readInitialSourceFrontierCodeRebindReceipt(f.identity, 1, prepared.receipt.continuation_id),
            ).toEqual(frontierReceipt);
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
            expect(
              restored.ledger.tickets.find((ticket) => ticket.ticket_id === queuedSource.ticket.ticket_id),
            ).toEqual({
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

          if (mode === 'next-wave') {
            await requiredValue(f.bridge, 'Retained writer engine').resume(
              requiredValue(restored.journal.step_id, 'Accepted writer step'),
              [observation],
              sourceAfter,
            );
            const advanced = initialSourceState(f);
            const advancedJournal = { state: advanced.journal, version: advanced.journalVersion };
            expect(advancedJournal.state.completed.flatMap((wave) => wave.items)).toContainEqual(
              requiredValue(restored.journal.items[0], 'Accepted writer item'),
            );
            expect(advancedJournal.state.items.length).toBeGreaterThan(0);
            expect(
              advancedJournal.state.items.every(
                (item) => item.issue_id === null && item.observation === null && item.host_reservation === undefined,
              ),
            ).toBe(true);
            const lease = requiredLease(advanced.work);
            expect(advanced.ledger.tickets.find((ticket) => ticket.ticket_id === lease.ticket_id)).toMatchObject({
              status: 'active',
              exclusive_resources: ['execution:' + f.identity.work_id],
              active_resources: ['execution:' + f.identity.work_id],
            });

            const priorClaim = requiredValue(
              advanced.ledger.claims.find((claim) => claim.ticket_id === lease.ticket_id && claim.status === 'active'),
              'Next-wave expired claim',
            );

            expect(priorClaim).toMatchObject({
              resources: ['execution:' + f.identity.work_id],
              thread_id: lease.thread_id,
              generation: lease.generation,
            });
            expect(
              advanced.ledger.claims.some(
                (claim) =>
                  claim.work_id === f.identity.work_id &&
                  claim.status === 'active' &&
                  claim.resources.some((resource) => resource.startsWith('file:')),
              ),
            ).toBe(false);
            setSystemTime(new Date(initialSourceExpiredOwnerTime(f, advanced)));

            const expiryRequest = {
              identity: f.identity,
              attempt: 1,
              nativeSessionHandle: lease.thread_id,
              generation: lease.generation,
              expectedWork: advanced.workVersion,
              expectedLedger: advanced.ledgerVersion,
              expectedJournal: advancedJournal.version,
              expectedMaintenanceGeneration: advanced.maintenanceGeneration,
              verifyCurrent: (work, journal, sourceRoot) => {
                expect(work).toEqual(advanced.work);
                expect(journal).toEqual(advancedJournal.state);
                expect(sourceRoot).toBe(f.root);

                return {
                  runtimeCodeDigest: work.binding.runtime_code_digest,
                  authorityPointer: 'fixture:post-report-wave-expiry',
                };
              },
            } satisfies Parameters<HostStateStore['recoverExpiredLocalLease']>[0];

            const rowsBeforeRecovery = readFixtureHostRows(db);
            expect(() =>
              host.recoverExpiredLocalLease({
                ...expiryRequest,
                expectedJournal: { ...advancedJournal.version, revision: advancedJournal.version.revision + 1 },
                verifyCurrent: () => {
                  throw new Error('Journal CAS refusal must precede verification');
                },
              }),
            ).toThrow('expired lease recovery journal CAS changed');
            expect(readFixtureHostRows(db)).toEqual(rowsBeforeRecovery);
            expect(recoveryReceiptRows.all(host.workspaceId, f.identity.work_id)).toEqual(recoveryReceiptBefore);
            expect(db.inTransaction).toBe(false);
            const recovered = presentSnapshot(host.recoverExpiredLocalLease(expiryRequest));
            const renewedLease = requiredLease(recovered.work);
            expect(renewedLease.ticket_id).not.toBe(lease.ticket_id);
            expect(renewedLease.thread_id).toBe(lease.thread_id);
            expect(renewedLease.generation).toBe(advanced.ledger.open_generation);
            expect(recovered.work.execution).toEqual(advanced.work.execution);
            expect(recovered.work.artifacts).toEqual(advanced.work.artifacts);
            expect(recovered.work.binding).toEqual(advanced.work.binding);
            expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === lease.ticket_id)).toMatchObject({
              status: 'read_only',
              active_resources: [],
            });
            expect(recovered.ledger.claims.find((claim) => claim.claim_id === priorClaim.claim_id)).toEqual({
              ...priorClaim,
              status: 'recovered',
            });

            const replacementClaims = recovered.ledger.claims.filter(
              (claim) => claim.ticket_id === renewedLease.ticket_id,
            );

            expect(replacementClaims).toHaveLength(1);
            expect(replacementClaims[0]).toMatchObject({
              status: 'active',
              resources: priorClaim.resources,
              thread_id: renewedLease.thread_id,
              generation: renewedLease.generation,
            });
            expect(
              recovered.ledger.tickets.find((ticket) => ticket.ticket_id === renewedLease.ticket_id),
            ).toMatchObject({
              status: 'active',
              exclusive_resources: priorClaim.resources,
              active_resources: priorClaim.resources,
              claim_ids: [requiredValue(replacementClaims[0], 'Next-wave replacement claim').claim_id],
            });
            expect(initialSourceJournal(f)).toMatchObject({
              state: advancedJournal.state,
              version: { revision: advancedJournal.version.revision + 1, digest: advancedJournal.version.digest },
            });
            expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(retried);
            const recoveredRows = readFixtureHostRows(db);
            expect(() =>
              host.recoverExpiredLocalLease({
                ...expiryRequest,
                verifyCurrent: () => {
                  throw new Error('stale recovery must not call its verifier');
                },
              }),
            ).toThrow('state compare-and-swap conflict');
            expect(readFixtureHostRows(db)).toEqual(recoveredRows);
          }
        } else {
          const persistedBefore = readFixtureHostRows(db);
          expect(() =>
            host.commitCompletedSourceReportRecovery(
              {
                ...recovery.request,
                expectedWork: {
                  ...recovery.request.expectedWork,
                  revision: recovery.request.expectedWork.revision + 1,
                },
              },
              recovery.verifyCurrent,
            ),
          ).toThrow('state compare-and-swap conflict');
          expect(readFixtureHostRows(db)).toEqual(persistedBefore);
          expect(() => host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toThrow(
            'completed Source report recovery original Source ticket or claim differs',
          );
          expect(readFixtureHostRows(db)).toEqual(persistedBefore);
          setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));
          const receipt = host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent);
          const after = initialSourceState(f);

          const persistedRows = () => {
            const currentDb = initialSourceHostDatabase(f);

            return {
              ...readFixtureHostRows(currentDb),
              receipts: currentDb
                .query(
                  'SELECT * FROM agent_host_completed_source_report_recovery ORDER BY workspace_id,work_id,attempt',
                )
                .all(),
              governance: currentDb
                .query<GovernanceSqlRow, []>(
                  'SELECT * FROM agent_host_governance ORDER BY workspace_id,store_id,kind,record_key',
                )
                .all(),
            };
          };

          const retainedRows = persistedRows();
          expect(receipt).toMatchObject({
            status: 'completed_report_recovered',
            source_write_rights: false,
            runtime_acceptance: false,
          });
          expect(receipt.record.prior_work).toEqual(before.work);
          expect(after.work).toEqual(receipt.record.successor_work);
          expect(after.workVersion).toEqual(receipt.work_version);
          expect(after.ledgerVersion).toEqual(receipt.ledger_version);
          expect(after.journalVersion).toEqual(receipt.journal_version);
          expect(after.work.binding.runtime_code_digest).toBe(controlledEndpoint.currentRuntimeCodeDigest);
          expect(after.work.binding.runtime_code_digest).not.toBe(before.work.binding.runtime_code_digest);
          expect(after.work.binding.work_source_revision).toBe(sourceBefore.digest);
          expect(after.journal.source_scope?.digest).toBe(sourceAfter.digest);
          expect(
            after.work.execution.assignment_attempts.find((attempt) => attempt.attempt_id === issued.hostAttemptId),
          ).toMatchObject({
            status: 'completed',
            result: observation,
            result_digest: canonicalJsonDigest(observation),
          });
          expect(
            after.ledger.claims.some(
              (claim) =>
                claim.work_id === f.identity.work_id &&
                claim.status === 'active' &&
                claim.resources.some((resource) => resource.startsWith('file:')),
            ),
          ).toBe(false);

          const journalPayload = requiredValue(
            db
              .query<{ payload: string }, [string, string]>(
                'SELECT payload FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
              )
              .get(host.workspaceId, f.identity.work_id),
            'recovered Journal payload',
          ).payload;

          const parses = spyOn(JSON, 'parse');

          try {
            expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
            expect(parses.mock.calls.filter(([payload]) => payload === journalPayload)).toHaveLength(1);
          } finally {
            parses.mockRestore();
          }

          expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 2)).toBeNull();

          const initialHistory = db.query<{ payload: string; digest: string }, [string, string]>(
            'SELECT payload,digest FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
          );

          const originalHistory = requiredValue(
            initialHistory.get(host.workspaceId, f.identity.work_id),
            'Completed report initial continuation row',
          );

          let missingHistoryFailure: { error: unknown } | undefined;
          let historyRemoved = false;

          try {
            const removed = db
              .query(
                'DELETE FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1 AND payload=? AND digest=?',
              )
              .run(host.workspaceId, f.identity.work_id, originalHistory.payload, originalHistory.digest);

            historyRemoved = removed.changes === 1;
            expect(removed.changes).toBe(1);
            expect(() => host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toThrow(
              'lifecycle artifact authority binding differs from current work',
            );
            expect(initialHistory.get(host.workspaceId, f.identity.work_id)).toBeNull();
            expect(persistedRows()).toEqual(retainedRows);
            expect(db.inTransaction).toBe(false);
          } catch (error) {
            missingHistoryFailure = { error };
            throw error;
          } finally {
            completeOwnedCleanup(
              [
                () => {
                  if (historyRemoved)
                    expect(
                      db
                        .query(
                          'INSERT INTO agent_host_initial_source_continuation (workspace_id,work_id,attempt,payload,digest) VALUES(?,?,1,?,?)',
                        )
                        .run(host.workspaceId, f.identity.work_id, originalHistory.payload, originalHistory.digest)
                        .changes,
                    ).toBe(1);
                  expect(initialHistory.get(host.workspaceId, f.identity.work_id)).toEqual(originalHistory);
                  expect(persistedRows()).toEqual(retainedRows);
                  expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
                },
              ],
              missingHistoryFailure,
            );
          }

          expect(host.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toEqual(receipt);
          expect(persistedRows()).toEqual(retainedRows);
          expect(() =>
            host.commitCompletedSourceReportRecovery(
              { ...recovery.request, nativeSessionHandle: recovery.request.nativeSessionHandle + '-foreign' },
              recovery.verifyCurrent,
            ),
          ).toThrow('completed Source report recovery exact retry differs');
          expect(persistedRows()).toEqual(retainedRows);
          await f.close();
          f.ledger = openConfiguredMastraSessionLedger(f.root);
          f.database = f.ledger.sessionProducerBinding().database;
          f.store = f.ledger.hostState;
          const reopened = initialSourceHostStore(f);
          const reopenedState = initialSourceState(f);
          expect(reopenedState).toEqual(after);
          expect(reopened.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
          expect(reopened.commitCompletedSourceReportRecovery(recovery.request, recovery.verifyCurrent)).toEqual(
            receipt,
          );
          expect(persistedRows()).toEqual(retainedRows);
          const acceptedJournal = { state: reopenedState.journal, version: reopenedState.journalVersion };
          const expiredLease = requiredLease(after.work);
          setSystemTime(new Date(initialSourceExpiredOwnerTime(f)));

          const expiredRequest = {
            identity: f.identity,
            attempt: 1,
            nativeSessionHandle: expiredLease.thread_id,
            generation: expiredLease.generation,
            expectedWork: after.workVersion,
            expectedLedger: after.ledgerVersion,
            expectedJournal: acceptedJournal.version,
            expectedMaintenanceGeneration: after.maintenanceGeneration,
            verifyCurrent: (
              work: WorkState,
              journal: MastraSessionLedgerSnapshot['state'],
              sourceRoot: string | undefined,
            ) => {
              expect(work).toEqual(after.work);
              expect(journal).toEqual(acceptedJournal.state);
              expect(sourceRoot).toBe(f.root);

              return {
                runtimeCodeDigest: work.binding.runtime_code_digest,
                authorityPointer: 'fixture:accepted-report-expiry',
              };
            },
          } satisfies Parameters<HostStateStore['recoverExpiredLocalLease']>[0];

          const recoveryDb = initialSourceHostDatabase(f);

          const recoveryHistory = recoveryDb.query<{ payload: string; digest: string }, [string, string]>(
            'SELECT payload,digest FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
          );

          expect(recoveryHistory.get(reopened.workspaceId, f.identity.work_id)).toEqual(originalHistory);
          let missingDuringVerificationFailure: { error: unknown } | undefined;
          let missingDuringVerificationCalls = 0;

          try {
            expect(() =>
              reopened.recoverExpiredLocalLease({
                ...expiredRequest,
                verifyCurrent: (...args) => {
                  const result = expiredRequest.verifyCurrent(...args);
                  missingDuringVerificationCalls += 1;
                  expect(
                    recoveryDb
                      .query(
                        'DELETE FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1 AND payload=? AND digest=?',
                      )
                      .run(reopened.workspaceId, f.identity.work_id, originalHistory.payload, originalHistory.digest)
                      .changes,
                  ).toBe(1);

                  return result;
                },
              }),
            ).toThrow('completed Source report recovery: current Host, Journal, or initial lineage unavailable');
            expect(missingDuringVerificationCalls).toBe(1);
            expect(recoveryDb.inTransaction).toBe(false);
            expect(recoveryHistory.get(reopened.workspaceId, f.identity.work_id)).toEqual(originalHistory);
            expect(persistedRows()).toEqual(retainedRows);
            expect(initialSourceState(f)).toEqual(reopenedState);
          } catch (error) {
            missingDuringVerificationFailure = { error };
            throw error;
          } finally {
            completeOwnedCleanup(
              [
                () => {
                  if (recoveryHistory.get(reopened.workspaceId, f.identity.work_id) === null)
                    expect(
                      recoveryDb
                        .query(
                          'INSERT INTO agent_host_initial_source_continuation (workspace_id,work_id,attempt,payload,digest) SELECT ?,?,1,?,? WHERE NOT EXISTS (SELECT 1 FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1)',
                        )
                        .run(
                          reopened.workspaceId,
                          f.identity.work_id,
                          originalHistory.payload,
                          originalHistory.digest,
                          reopened.workspaceId,
                          f.identity.work_id,
                        ).changes,
                    ).toBe(1);
                  expect(recoveryHistory.get(reopened.workspaceId, f.identity.work_id)).toEqual(originalHistory);
                },
              ],
              missingDuringVerificationFailure,
            );
          }

          const recovered = presentSnapshot(reopened.recoverExpiredLocalLease(expiredRequest));
          const renewedLease = requiredLease(recovered.work);
          expect(renewedLease.ticket_id).not.toBe(expiredLease.ticket_id);
          expect(renewedLease.thread_id).toBe(expiredLease.thread_id);
          expect(renewedLease.generation).toBe(after.ledger.open_generation);
          expect(recovered.work.execution).toEqual(after.work.execution);
          expect(recovered.work.artifacts).toEqual(after.work.artifacts);
          expect(recovered.work.binding).toEqual(after.work.binding);
          expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === expiredLease.ticket_id)?.status).toBe(
            'read_only',
          );
          expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === renewedLease.ticket_id)?.status).toBe(
            'active',
          );

          const priorClaim = requiredValue(
            after.ledger.claims.find(
              (claim) => claim.ticket_id === expiredLease.ticket_id && claim.status === 'active',
            ),
            'Accepted-report expired claim',
          );

          expect(recovered.ledger.claims.find((claim) => claim.claim_id === priorClaim.claim_id)).toEqual({
            ...priorClaim,
            status: 'recovered',
          });

          const replacementClaims = recovered.ledger.claims.filter(
            (claim) => claim.ticket_id === renewedLease.ticket_id,
          );

          expect(replacementClaims).toHaveLength(1);
          expect(replacementClaims[0]).toMatchObject({
            status: 'active',
            resources: priorClaim.resources,
            thread_id: renewedLease.thread_id,
            generation: renewedLease.generation,
          });
          expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === renewedLease.ticket_id)).toMatchObject({
            claim_ids: [requiredValue(replacementClaims[0], 'Accepted-report replacement claim').claim_id],
            exclusive_resources: priorClaim.resources,
            active_resources: priorClaim.resources,
          });
          expect(initialSourceJournal(f)).toMatchObject({
            state: acceptedJournal.state,
            version: { revision: acceptedJournal.version.revision + 1, digest: acceptedJournal.version.digest },
          });
          expect(reopened.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(receipt);
          const recoveredRows = readFixtureHostRows(initialSourceHostDatabase(f));
          expect(() => reopened.recoverExpiredLocalLease(expiredRequest)).toThrow('state compare-and-swap conflict');
          expect(readFixtureHostRows(initialSourceHostDatabase(f))).toEqual(recoveredRows);

          const renewalBefore = initialSourceState(f);
          const renewalJournal = initialSourceJournal(f);
          const renewalOwner = requiredLease(renewalBefore.work);

          const renewalTicket = requiredValue(
            renewalBefore.ledger.tickets.find((ticket) => ticket.ticket_id === renewalOwner.ticket_id),
            'Accepted-report renewal ticket',
          );

          const completedWriter = requiredValue(
            renewalBefore.work.execution.assignment_attempts.find(
              (attempt) => attempt.attempt_id === issued.hostAttemptId,
            ),
            'Accepted-report completed writer',
          );

          expect(completedWriter).toMatchObject({
            status: 'completed',
            result: observation,
            result_digest: canonicalJsonDigest(observation),
          });
          expect(renewalJournal.state).toEqual(acceptedJournal.state);
          expect(
            renewalJournal.state.items.some(
              (item) => item.host_reservation?.receipt.attempt.attempt_id === issued.hostAttemptId,
            ),
          ).toBe(true);
          const renewalAt = Date.now() + 1_000;
          expect(
            Date.parse(requiredValue(renewalTicket.expires_at, 'Accepted-report renewal ticket expiry')),
          ).toBeGreaterThan(renewalAt);
          setSystemTime(new Date(renewalAt));
          let renewalVerifierCalls = 0;

          const renewed = presentSnapshot(
            reopened.renewActiveLocalLease({
              identity: f.identity,
              attempt: 1,
              nativeSessionHandle: renewalOwner.thread_id,
              generation: renewalOwner.generation,
              expectedWork: renewalBefore.workVersion,
              expectedLedger: renewalBefore.ledgerVersion,
              expectedJournal: renewalJournal.version,
              expectedMaintenanceGeneration: renewalBefore.maintenanceGeneration,
              verifyCurrent: (work, journal, sourceRoot) => {
                renewalVerifierCalls += 1;
                expect(work).toEqual(renewalBefore.work);
                expect(journal).toEqual(renewalJournal.state);
                expect(sourceRoot).toBe(f.root);
              },
            }),
          );

          expect(renewalVerifierCalls).toBe(1);
          expect(renewed.work.revision).toBe(renewalBefore.work.revision + 1);
          expect(renewed.work.lifecycle.revision).toBe(renewalBefore.work.lifecycle.revision + 1);
          expect(renewed.work.execution.assignment_attempts).toEqual(renewalBefore.work.execution.assignment_attempts);
          expect(renewed.ledger.revision).toBe(renewalBefore.ledger.revision + 1);
          const renewedJournal = initialSourceJournal(f);
          expect(renewedJournal.state).toEqual(renewalJournal.state);
          expect(renewedJournal.version).toEqual({
            revision: renewalJournal.version.revision + 1,
            digest: renewalJournal.version.digest,
          });
          const renewedOwner = requiredLease(renewed.work);

          const renewedTicket = requiredValue(
            renewed.ledger.tickets.find((ticket) => ticket.ticket_id === renewedOwner.ticket_id),
            'Accepted-report renewed ticket',
          );

          expect(renewedOwner).toEqual(renewalOwner);
          expect(
            Date.parse(requiredValue(renewedTicket.expires_at, 'Accepted-report renewed ticket expiry')),
          ).toBeGreaterThan(Date.parse(requiredValue(renewalTicket.expires_at, 'Accepted-report prior ticket expiry')));

          const successorId = 'initial-source-successor';
          const successorSeed = f.preparePeerAdmission(successorId, ['docs/PEER.md']);
          const predecessorOwner = renewedOwner.thread_id;
          const successorScopePath = path.join(f.root, successorSeed.scopePath);
          const successorScope = parseJsonRecord(readFileSync(successorScopePath, 'utf8'));
          recordAt(successorScope, 'attribution').thread_id = predecessorOwner;
          writeFileSync(successorScopePath, canonicalJson(successorScope) + '\n');

          const successorAuthorizationPath = requiredValue(
            successorSeed.sourceAuthorizationPath,
            'successor Source authorization path',
          );

          const successorAuthorization = parseJsonRecord(
            readFileSync(path.join(f.root, successorAuthorizationPath), 'utf8'),
          );

          successorAuthorization.native_session_handle = predecessorOwner;
          writeFileSync(path.join(f.root, successorAuthorizationPath), canonicalJson(successorAuthorization) + '\n');
          const successorSeedForOwner = { ...successorSeed, store: reopened, nativeSessionHandle: predecessorOwner };
          const predecessorJournalBeforeAdmission = initialSourceJournal(f);
          const predecessorWorkBeforeAdmission = initialSourceState(f).work;

          const reservedItems = [
            ...predecessorJournalBeforeAdmission.state.items,
            ...predecessorJournalBeforeAdmission.state.completed.flatMap((wave) => wave.items),
          ].filter((item) => item.host_reservation !== undefined);

          expect(
            reservedItems.some((item) => item.host_reservation?.receipt.attempt.attempt_id === issued.hostAttemptId),
          ).toBe(true);
          const successorAdmission = admitLocalSessionWork(successorSeedForOwner);
          expect(successorAdmission.host.work?.request_transition?.predecessor_work_ids).toEqual([f.identity.work_id]);
          const absorbed = presentSnapshot(reopened.readHostStateSnapshot(f.identity));
          expect(absorbed.work.request_transition?.successor_work_id).toBe(successorId);
          expect(absorbed.work.execution.assignment_attempts).toEqual(
            predecessorWorkBeforeAdmission.execution.assignment_attempts,
          );
          expect(initialSourceJournal(f)).toEqual(predecessorJournalBeforeAdmission);
          expect(absorbed.work.execution.status).toBe('suspended');
          expect(absorbed.work.lease).toBeNull();
        }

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

        if (performance.now() >= deadline)
          throw new Error('Completed Source report fixture body exhausted its deadline');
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
  },
  nativeHostWorkflowCaseTimeoutMs,
);
