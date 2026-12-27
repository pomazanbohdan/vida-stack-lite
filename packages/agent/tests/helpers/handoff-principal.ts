import { runSessionPrincipalRetry } from './session-principal-retry-fixture.ts';
import { expect, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { rejectionReason } from './expect-rejection.ts';
import {
  issueInitialSourceFixtureWriter,
  withInitialSourceCleanup,
  hostStore as initialSourceHostStore,
  hostLedger as initialSourceHostLedger,
  hostDatabase as initialSourceHostDatabase,
  admittedInput as initialSourceAdmissionInput,
  currentJournal as initialSourceJournal,
} from './initial-source-work-fixture.ts';
import { requireHostState } from './task-source-host-fixture.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { runPreparationFixtureInProcess } from './public-prewriter-fixture.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.ts';
import * as admittedSessionExecution from '../../src/orchestration/admitted-session-execution.ts';
import { withAdmittedHandoffFixture, requiredValue, type PrincipalRetryReceipt } from './handoff-fixture.ts';

const checkPrincipalRace = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      const host = initialSourceHostStore(fixture);
      const admitted = host.readHostStateSnapshot(fixture.identity);
      requireHostState(admitted);
      await bindControlledRuntimeInitialization(fixture.root, fixture.config, host);
      await runPreparationFixtureInProcess(
        {
          args: [],
          publicRun: () => {
            throw new Error('Principal fixture must not enter public CLI');
          },
          sync: () => initialSourceJournal(fixture),
          repositoryRoot: fixture.root,
          workId: fixture.identity.work_id,
          attempt: 1,
          work: admitted.work,
        },
        {
          ledger: initialSourceHostLedger(fixture),
          bridge: requiredValue(fixture.bridge, 'Native preparation bridge'),
          source: fixture.originalSource,
        },
      );
      const database = initialSourceHostDatabase(fixture);
      const nativeRows = nativeDatabaseSnapshotReader(database);
      const admission = initialSourceAdmissionInput(fixture);
      const journal = initialSourceJournal(fixture);
      const item = requiredValue(journal.state.items[0], 'current configured writer');

      if (journal.state.items.length !== 1 || item.request.stage_id !== 'develop_task')
        throw new Error('Principal race fixture did not reach the single configured Source writer');
      const initial = host.readHostStateSnapshot(fixture.identity);
      requireHostState(initial);
      const initialLease = requiredValue(initial.work.lease, 'initial Source lease');
      const originalAuthorization = readFileSync(path.join(fixture.root, fixture.sourceAuthorizationPath));
      const originalIntake = readFileSync(path.join(fixture.root, fixture.rawIntakePath));

      const canonicalIntakePath = path.join(
        fixture.root,
        '.agent/work/' + fixture.identity.work_id + '/local-session-intake.v1.json',
      );

      const originalCanonicalIntake = readFileSync(canonicalIntakePath);
      const journalBefore = nativeRows().tables.agent_host_mastra_session_ledger;

      const seed = await runSessionPrincipalRetry({
        mode: 'seed',
        root: fixture.root,
        identity: fixture.identity,
        selection: admission.selection,
        nativeSessionHandle: initialLease.thread_id,
      });

      expect(seed.mode).toBe('seed');
      expect(seed.approvalAction).toBe('source.write');
      expect(seed.approval).not.toBeNull();
      expect(seed.previousAttemptId).toBeNull();
      expect(seed.successor).toBe(initialLease.thread_id);
      expect(seed.dispatchCalls).toBe(0);
      expect(seed.casWriterCalls).toBe(0);
      expect(seed.stageId).toBe(item.request.stage_id);
      expect(seed.assignmentIndex).toBe(item.request.assignment_index);
      expect(seed.actionId).toBe(item.request.action_id);
      expect(seed.noEffectAfterimage).toMatchObject({
        attempt_id: seed.attemptId,
        request_digest: seed.requestDigest,
        status: 'no_effect',
        result: null,
        result_digest: null,
      });
      expect(seed.journalItem).toMatchObject({ issue_id: null, observation: null });
      expect(host.readHostStateSnapshot(fixture.identity).work?.lease).toEqual(seed.retryLease);
      expect(nativeRows().tables.agent_host_mastra_session_ledger).toEqual(journalBefore);

      let lineageReads = 0;
      let armed = true;
      let transitionLineageRead: number | undefined;
      let nested: PrincipalRetryReceipt | undefined;
      let nestedFailure: { readonly error: unknown } | undefined;
      let admittedCompositionPrincipal: string | undefined;
      let outerCapturedLease: unknown;
      let nestedTransitionAfterimage: ReturnType<typeof nativeRows> | undefined;
      const originalClaim = host.claimWorkflowAssignmentWithApproval.bind(host);

      const claimBoundary = spyOn(host, 'claimWorkflowAssignmentWithApproval').mockImplementationOnce(
        async (...args) => {
          const openAdmitted = admittedSessionExecution.openAdmittedSessionExecution;

          const admittedBoundary = spyOn(admittedSessionExecution, 'openAdmittedSessionExecution').mockImplementation(
            async (...input) => {
              if (armed) {
                armed = false;
                transitionLineageRead = lineageReads;

                try {
                  nested = await runSessionPrincipalRetry({
                    mode: 'nested',
                    root: fixture.root,
                    identity: fixture.identity,
                    selection: admission.selection,
                    nativeSessionHandle: initialLease.thread_id,
                    successorSessionHandle: 'native-principal-successor-B',
                    previousAttemptId: seed.attemptId,
                  });
                  nestedTransitionAfterimage = nativeRows();
                } catch (error) {
                  nestedFailure = { error };
                  throw error;
                }
              }

              const execution = await openAdmitted(...input);

              if (nested) admittedCompositionPrincipal = execution.composition.authentication.principal;

              return execution;
            },
          );

          const readLineage = host.readInitialSourceContinuationLineageView.bind(host);
          const readHost = host.readHostStateSnapshot.bind(host);

          const lineageBoundary = spyOn(host, 'readInitialSourceContinuationLineageView').mockImplementation(
            (...lineageArgs) => {
              const view = readLineage(...lineageArgs);
              lineageReads++;

              return view;
            },
          );

          const hostBoundary = spyOn(host, 'readHostStateSnapshot').mockImplementation((identity) => {
            const actual = readHost(identity);

            if (
              outerCapturedLease === undefined &&
              canonicalJsonDigest(identity) === canonicalJsonDigest(fixture.identity)
            )
              outerCapturedLease = actual.work?.lease;

            return actual;
          });

          return withInitialSourceCleanup(
            () => originalClaim(...args),
            () =>
              completeOwnedCleanup([
                () => {
                  admittedBoundary.mockRestore();

                  return undefined;
                },
                () => {
                  hostBoundary.mockRestore();

                  return undefined;
                },
                () => {
                  lineageBoundary.mockRestore();

                  return undefined;
                },
              ]),
            'Native Source principal retry observer restoration',
          );
        },
      );

      await withInitialSourceCleanup(
        async () => {
          const denial = await rejectionReason(issueInitialSourceFixtureWriter(fixture));

          if (nestedFailure) throw nestedFailure.error;
          expect(() => {
            throw denial;
          }).toThrow('workflow approval denied');
          expect(claimBoundary).toHaveBeenCalledTimes(1);
          expect(transitionLineageRead).toBeGreaterThan(0);
          expect(lineageReads).toBeGreaterThan(0);
          expect(outerCapturedLease).toEqual(seed.retryLease);

          if (!nested) throw new Error('Native nested reserved retry did not produce a child receipt');
          expect(nested.mode).toBe('nested');
          expect(nested.approvalAction).toBe('source.write');
          expect(nested.approval).not.toBeNull();
          expect(nested.successor).toBe('native-principal-successor-B');
          expect(nested.attemptId).not.toBe(seed.attemptId);
          expect(nested.previousAttemptId).toBe(seed.attemptId);
          expect(nested.requestDigest).toBe(seed.requestDigest);
          expect(nested.workItemDigest).toBe(seed.workItemDigest);
          expect(nested.input).toEqual(seed.input);
          expect(nested.workContextDigest).not.toBe(seed.workContextDigest);
          expect(nested.attemptLease).toEqual(seed.retryLease);
          expect(nested.stageId).toBe(item.request.stage_id);
          expect(nested.assignmentIndex).toBe(item.request.assignment_index);
          expect(nested.actionId).toBe(item.request.action_id);
          expect(nested.noEffectAfterimage).toMatchObject({
            attempt_id: nested.attemptId,
            request_digest: nested.requestDigest,
            status: 'no_effect',
            result: null,
            result_digest: null,
          });
          expect(nested.approval).not.toBeNull();
          expect(nested.actualCompositionPrincipal).toBe(
            'local-session:' + canonicalJsonDigest(seed.retryLease.thread_id),
          );
          expect(nested.reservationSchema).toBe('WorkflowSessionReservation/v1');
          expect(nested.reservationRequest).toMatchObject({
            stageId: item.request.stage_id,
            assignmentIndex: item.request.assignment_index,
          });
          expect(admittedCompositionPrincipal).toBe(
            'local-session:' + canonicalJsonDigest('native-principal-successor-B'),
          );
          expect(admittedCompositionPrincipal).not.toBe(
            'local-session:' + canonicalJsonDigest(seed.retryLease.thread_id),
          );
          expect(nested.retryLease).toEqual({
            ticket_id: seed.retryLease.ticket_id,
            thread_id: 'native-principal-successor-B',
            generation: seed.retryLease.generation + 1,
          });
          expect(nested.dispatchCalls).toBe(0);
          expect(nested.casWriterCalls).toBe(0);
          expect(nested.journalItem).toMatchObject({ issue_id: null, observation: null });
          const finalWork = requiredValue(host.readHostStateSnapshot(fixture.identity).work, 'final Host Work');
          expect(finalWork.lease).toEqual(nested.retryLease);

          for (const receipt of [seed, nested]) {
            const afterimage = finalWork.execution.assignment_attempts.find(
              (entry) => entry.attempt_id === receipt.attemptId,
            );

            expect(afterimage).toMatchObject({
              attempt_id: receipt.attemptId,
              request_digest: receipt.requestDigest,
              status: 'no_effect',
              result: null,
              result_digest: null,
              reconciliation: { retry_lease: receipt.retryLease },
            });
          }

          const transitionedRows = requiredValue(
            nestedTransitionAfterimage,
            'nested retry transition database afterimage',
          );

          expect(transitionedRows.tables.agent_host_mastra_session_ledger).toEqual(journalBefore);
          expect(nativeRows()).toEqual(transitionedRows);
          expect(readFileSync(path.join(fixture.root, fixture.sourceAuthorizationPath))).toEqual(originalAuthorization);
          expect(readFileSync(path.join(fixture.root, fixture.rawIntakePath))).toEqual(originalIntake);
          expect(readFileSync(canonicalIntakePath)).toEqual(originalCanonicalIntake);
          expect(database.inTransaction).toBe(false);
        },
        () => claimBoundary.mockRestore(),
        'Native Source principal retry claim observer restoration',
      );
    },
    {},
    20_000,
  );
};

export { checkPrincipalRace };
