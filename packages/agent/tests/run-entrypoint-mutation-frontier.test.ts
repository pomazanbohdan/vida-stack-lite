import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../bin/run.ts';
import { acquireStorageReadAdmission } from '../src/config/storage-read-admission.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { deriveWorkspaceId } from '../src/index.ts';
import { MastraSessionBridge } from '../src/orchestration/mastra-session-bridge.ts';
import { HostStateStore, inspectHostWorkspaceDatabase, type WorkIdentity } from '../src/host-state.ts';
import { MastraSessionLedger, sessionHandoffDatabasePath } from '../src/orchestration/persistent-session-handoff.ts';
import { bindControlledRuntimeInitialization } from './helpers/controlled-runtime-initialization-fixture.js';
import {
  parseTestRunPayload,
  requireIssuedActions,
  requireNextActions,
  requireStateVersion,
} from './helpers/run-entrypoint-test-support.ts';
import {
  bindConfiguredFrontierCurrentRuntimeEndpoint,
  seedFrontierHostFixture,
  withConfiguredFrontierHostFixture,
} from './helpers/configured-frontier-host-fixture.ts';
import { createPrewriterPreparationObservation } from './helpers/public-prewriter-fixture.ts';
import {
  createFixture,
  ownedMutationFixture,
  requireTypedFunction,
  runSuccessfully,
  setupFixture,
  teardownFixture,
} from './helpers/run-entrypoint-shared.ts';
import {
  repositoryRelative,
  prepareMutationIntake,
  configuredFrontierRunArgs,
  issueConfiguredFrontierWave,
} from './helpers/run-entrypoint-mutation-support.ts';

setupFixture();

afterAll(teardownFixture);

describe('vida-agent run risk, scope and frontier observations', () => {
  for (const risk of ['medium', 'high'] as const) {
    test(`accepts ${risk} lifecycle risk on admitted workflow work`, async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-lifecycle-risk-'));
      const fixture = ownedMutationFixture(root, 30_000);
      let completed = false;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config, { risk });
        expect(fixture.invoke(admitted.admissionArgs).status).toBe('prepared');
        completed = true;
      } finally {
        if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
        else
          process.stderr.write(
            `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} ${risk}-risk run fixture: ${root}\n`,
          );
      }
    }, 30_000);
  }

  test('CLI rejects a changed scope after component preparation without issuing its wave', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-persisted-'));
    const fixture = ownedMutationFixture(root, 30_000);
    let completed = false;

    try {
      const { args, config } = createFixture(root);
      const admitted = prepareMutationIntake(args, config);
      const prepared = parseTestRunPayload(await runSuccessfully(admitted.admissionArgs));
      expect(prepared.status).toBe('prepared');
      expect(requireIssuedActions(prepared)).toEqual([]);
      const nextActions = requireNextActions(prepared);
      expect(nextActions.length).toBeGreaterThan(0);
      const databaseRelativePath = repositoryRelative(root, sessionHandoffDatabasePath(root, config));
      const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
      const before = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
      expect(before.work).toHaveLength(1);
      expect(before.journals).toHaveLength(1);
      const journal = before.journals[0];
      assert.ok(journal);
      expect(journal.version).toEqual(requireStateVersion(prepared.state_version));
      expect(
        journal.state.items.map((item) => ({
          action_id: item.request.action_id,
          issue_id: item.issue_id,
          observation: item.observation,
        })),
      ).toEqual(
        nextActions.map((item) => ({
          action_id: item.request.action_id,
          issue_id: null,
          observation: null,
        })),
      );

      const changed = admitted.args.map((entry, index) =>
        admitted.args[index - 1] === '--scope-digest' ? 'b'.repeat(64) : entry,
      );

      const preparedVersion = requireStateVersion(prepared.state_version);
      expect(
        fixture.invoke(
          [
            ...changed,
            '--expected-revision',
            String(preparedVersion.revision),
            '--expected-digest',
            preparedVersion.digest,
            '--issue-wave',
            'true',
          ],
          1,
        ),
      ).toMatchObject({
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message:
          'The requested project context could not be bound. Next action: inspect the exact work and check its issued contract before retrying.',
      });
      expect(requireStateVersion(fixture.invoke(admitted.args).state_version)).toEqual(preparedVersion);
      const after = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
      expect(after.work).toEqual(before.work);
      expect(after.journals).toEqual(before.journals);
      completed = true;
    } finally {
      if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
      else
        process.stderr.write(`Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture: ${root}\n`);
    }
  }, 30_000);

  test('maps configured-frontier Source paths and closes the ledger when its snapshot fails', async () => {
    await withConfiguredFrontierHostFixture(async (fixture, setup) => {
      const { root, config, workspaceId, input, intakePath } = setup;
      const { request } = bindConfiguredFrontierCurrentRuntimeEndpoint(input, { root, config, intakePath });
      seedFrontierHostFixture(fixture, input);
      await bindControlledRuntimeInitialization(root, config, fixture.store);
      const workId = request.identity.work_id;
      const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
      const databaseRelativePath = repositoryRelative(root, databasePath);
      const { args, sourcePaths } = configuredFrontierRunArgs(root, request);
      acquireStorageReadAdmission(root, workspaceId, databaseRelativePath).close();
      const before = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
      const failure = new Error('injected configured-frontier Source snapshot failure');
      const capturedSourcePaths: string[][] = [];
      let snapshotFailureInjected = false;
      const failedHostStates = new WeakSet<HostStateStore>();

      const originalSnapshot: unknown = Object.getOwnPropertyDescriptor(
        HostStateStore.prototype,
        'snapshotCurrentTaskSourceSources',
      )?.value;

      requireTypedFunction<HostStateStore['snapshotCurrentTaskSourceSources']>(
        originalSnapshot,
        'snapshotCurrentTaskSourceSources method is unavailable',
      );

      const snapshotSpy = spyOn(HostStateStore.prototype, 'snapshotCurrentTaskSourceSources').mockImplementation(
        function (
          this: HostStateStore,
          identity: WorkIdentity,
          threadId: string,
          paths: readonly string[],
          attempt?: number,
        ) {
          if (!snapshotFailureInjected && identity.work_id === workId) {
            snapshotFailureInjected = true;
            failedHostStates.add(this);
            capturedSourcePaths.push([...paths]);
            throw failure;
          }

          return originalSnapshot.call(this, identity, threadId, paths, attempt);
        },
      );

      const originalClose: unknown = Object.getOwnPropertyDescriptor(MastraSessionLedger.prototype, 'close')?.value;

      requireTypedFunction<MastraSessionLedger['close']>(originalClose, 'session ledger close method is unavailable');
      const closedOwnerLedgers: MastraSessionLedger[] = [];

      const closeSpy = spyOn(MastraSessionLedger.prototype, 'close').mockImplementation(function (
        this: MastraSessionLedger,
        ...parameters: Parameters<MastraSessionLedger['close']>
      ) {
        originalClose.call(this, ...parameters);

        if (failedHostStates.has(this.hostState)) closedOwnerLedgers.push(this);
      });

      try {
        await Promise.resolve(expect(run(args)).rejects.toBe(failure));
        expect(snapshotFailureInjected).toBe(true);
        expect(capturedSourcePaths).toEqual([sourcePaths]);
        expect(closedOwnerLedgers).toHaveLength(1);
        const after = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        expect({
          work: after.work,
          ledger: after.ledger,
          ledger_version: after.ledger_version,
          journals: after.journals,
        }).toEqual({
          work: before.work,
          ledger: before.ledger,
          ledger_version: before.ledger_version,
          journals: before.journals,
        });
      } finally {
        snapshotSpy.mockRestore();
        closeSpy.mockRestore();
      }
    }, 'normal');
  }, 30_000);

  test('rejects a reported_failed configured-frontier observation before resuming the wave', async () => {
    await withConfiguredFrontierHostFixture(
      async (fixture, setup) => {
        const root = setup.root;

        const {
          request,
          initial,
          reportArgs,
          stateVersion: issuedVersion,
        } = await issueConfiguredFrontierWave(fixture, setup);

        let stateVersion = issuedVersion;
        const bridgeOpenSpy = spyOn(MastraSessionBridge, 'open');

        try {
          for (const [index, item] of initial.items.entries()) {
            if (!isStringValue(item.issue_id)) throw new Error('Configured-frontier issue is missing its retained ID');
            const summary = `Configured-frontier failed report ${index}`;

            const observation = {
              schema: 'VidaSessionObservation/v1',
              action_id: item.request.action_id,
              issue_id: item.issue_id,
              agent_id: 'fixture:configured-frontier-failed-report',
              tool_call_ref: 'fixture:configured-frontier-failed-report-' + index,
              status: 'reported_failed',
              summary,
              output_digest: canonicalJsonDigest(summary),
              evidence_refs: ['fixture:configured-frontier-failed-report-evidence'],
            } as const;

            const reportPath = path.join(root, `configured-frontier-failed-report-${index}.json`);
            writeFileSync(reportPath, JSON.stringify(observation));
            const reportArguments = reportArgs(stateVersion, reportPath);

            if (index === initial.items.length - 1) {
              await Promise.resolve(
                expect(run(reportArguments)).rejects.toMatchObject({
                  code: 'GAP-VIDA-RUN-CONTEXT-001',
                  message: 'The current prewriter wave contains a failed or incomplete report.',
                }),
              );
              expect(bridgeOpenSpy).not.toHaveBeenCalled();
            } else await runSuccessfully(reportArguments);
            const current = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

            if (!current) throw new Error('Configured-frontier report removed its native continuation');
            stateVersion = current.journal.version;
          }
        } finally {
          bridgeOpenSpy.mockRestore();
        }

        const reported = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

        if (!reported) throw new Error('Configured-frontier report did not remain in the native ledger');
        expect(reported.action_status).toBe('reported');
        expect(reported.items.map((item) => item.observation?.status)).toEqual(
          initial.items.map(() => 'reported_failed'),
        );
        expect(reported.journal.state.completed).toEqual(initial.journal.state.completed);
      },
      'normal',
      'unmatched-prewriter-report',
    );
  }, 30_000);

  test('accepts a complete prewriter report before bridge resume', async () => {
    await withConfiguredFrontierHostFixture(
      async (fixture, setup) => {
        const root = setup.root;

        const {
          request,
          initial,
          successorWork,
          reportArgs,
          stateVersion: issuedVersion,
        } = await issueConfiguredFrontierWave(fixture, setup);

        let stateVersion = issuedVersion;
        const bridgeOpenSpy = spyOn(MastraSessionBridge, 'open');

        try {
          bridgeOpenSpy.mockRejectedValue(new Error('configured-frontier-resume-sentinel'));

          for (const [index, item] of initial.items.entries()) {
            if (!isStringValue(item.issue_id)) throw new Error('Configured-frontier issue is missing its retained ID');

            const preparation = createPrewriterPreparationObservation(
              { issue_id: item.issue_id, request: item.request },
              { work: successorWork, workId: request.identity.work_id },
              request.attempt,
            );

            const summary = JSON.stringify(preparation);

            const observation = {
              schema: 'VidaSessionObservation/v1',
              action_id: item.request.action_id,
              issue_id: item.issue_id,
              agent_id: preparation.observer_id,
              tool_call_ref: 'fixture:configured-frontier-complete-report-' + index,
              status: 'reported_complete',
              summary,
              output_digest: canonicalJsonDigest(summary),
              evidence_refs: preparation.evidence_refs,
            } as const;

            const reportPath = path.join(root, `configured-frontier-complete-report-${index}.json`);
            writeFileSync(reportPath, JSON.stringify(observation));
            const reportArguments = reportArgs(stateVersion, reportPath);

            if (index === initial.items.length - 1) {
              await Promise.resolve(
                expect(run(reportArguments)).rejects.toThrow('configured-frontier-resume-sentinel'),
              );
              expect(bridgeOpenSpy).toHaveBeenCalledTimes(1);
              expect(bridgeOpenSpy.mock.calls[0]?.[0]).toMatchObject({
                configuredFrontier: { identity: request.identity, attempt: request.attempt },
              });
            } else await runSuccessfully(reportArguments);
            const current = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

            if (!current) throw new Error('Configured-frontier report removed its native continuation');
            stateVersion = current.journal.version;
          }
        } finally {
          bridgeOpenSpy.mockRestore();
        }

        const reported = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

        if (!reported) throw new Error('Complete configured-frontier reports lost their native continuation');
        expect(reported.action_status).toBe('reported');
        expect(reported.items.map((item) => item.observation?.status)).toEqual(
          initial.items.map(() => 'reported_complete'),
        );
        expect(reported.journal.state.items.map((item) => item.observation?.status)).toEqual(
          initial.items.map(() => 'reported_complete'),
        );
        expect(reported.journal.state.completed).toEqual(initial.journal.state.completed);
      },
      'normal',
      'unmatched-prewriter-report',
    );
  }, 30_000);
});
