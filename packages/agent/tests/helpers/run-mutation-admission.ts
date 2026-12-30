import { expect, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import { HostStateStore, inspectHostWorkspaceDatabase, type WorkIdentity } from '../../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.js';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import { parseTestRunPayload, requireIssuedActions, requireStateVersion } from './run-entrypoint-test-support.ts';
import {
  bindConfiguredFrontierCurrentRuntimeEndpoint,
  seedFrontierHostFixture,
  withConfiguredFrontierHostFixture,
} from './configured-frontier-host-fixture.ts';
import {
  createFixture,
  ownedMutationFixture,
  record,
  requireTypedFunction,
  runSuccessfully,
} from './run-entrypoint-shared.ts';
import {
  repositoryRelative,
  observeOwnedDatabaseLifetime,
  prepareMutationIntake,
  configuredFrontierRunArgs,
} from './run-entrypoint-mutation-support.ts';
import { expectedVersionArgs } from './run-mutation-inputs.ts';

const requireHostWork = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-no-work-'));
  let completed = false;

  try {
    const { args, config } = createFixture(root);
    const databasePath = sessionHandoffDatabasePath(root, config);
    expect(existsSync(databasePath)).toBe(false);
    await Promise.resolve(
      expect(run(args)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'Current admitted Work is unavailable for workflow execution.',
      }),
    );
    expect(existsSync(databasePath)).toBe(true);

    const after = inspectHostWorkspaceDatabase(
      root,
      repositoryRelative(root, databasePath),
      deriveWorkspaceId(config.repository.repository_id, root),
    );

    expect(after.work).toEqual([]);
    expect(after.journals).toEqual([]);
    expect(after.admission_attempts).toEqual([]);
    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed run missing-Host fixture: ${root}\n`);
  }
};

const acceptReceiptOrder = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-project-set-'));
  const fixture = ownedMutationFixture(root, 30_000);
  let completed = false;

  try {
    const { args, initialization, initializationPath, config } = createFixture(root, 'agent-runtime-new', true);
    const admitted = prepareMutationIntake(args, config);
    expect(initialization.project_ids).toEqual(['alpha-project', 'mutation-project']);
    const prepared = parseTestRunPayload(await runSuccessfully(admitted.admissionArgs));
    expect(prepared.status).toBe('prepared');
    expect(requireIssuedActions(prepared)).toEqual([]);
    writeFileSync(
      initializationPath,
      record({ ...initialization, project_ids: [...initialization.project_ids].reverse() }),
    );

    const secondArgs = args.map((value, index) =>
      args[index - 1] === '--work-id' ? `mutation-run-${randomUUID()}` : value,
    );

    const secondAdmitted = prepareMutationIntake(secondArgs, config);
    expect(fixture.invoke(secondAdmitted.admissionArgs).status).toBe('prepared');
    completed = true;
  } finally {
    if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
    else
      process.stderr.write(`Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture: ${root}\n`);
  }
};

const closeChangedAdmission = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-toctou-'));
  const deadline = performance.now() + 5_000;
  let completed = false;
  let primaryFailed = false;
  let primaryError: unknown;
  let restoreDatabaseCloseSpy: (() => void) | undefined;
  let restoreHandoffSpy: (() => void) | undefined;
  let originalIntakeBytes: Buffer | undefined;
  let callerPath: string | undefined;
  let intakeRestored = false;

  try {
    const { args, config } = createFixture(root);
    const admitted = prepareMutationIntake(args, config);
    const candidatePath = admitted.admissionArgs[admitted.admissionArgs.indexOf('--intake') + 1];
    assert.ok(candidatePath);
    const callerIntakePath: string = candidatePath;
    callerPath = callerIntakePath;
    const savedIntakeBytes = readFileSync(callerIntakePath);
    originalIntakeBytes = savedIntakeBytes;
    const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
    const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
    restoreDatabaseCloseSpy = databaseLifetime.restore;

    const handoff = await import('../../src/orchestration/persistent-session-handoff.ts');
    const originalOpen = handoff.openConfiguredMastraSessionLedger;
    const continuationPath = path.join(path.dirname(callerIntakePath), 'continuation.json');
    const version = { revision: 1, digest: 'a'.repeat(64) };
    writeFileSync(
      continuationPath,
      record({
        schema: 'VidaLocalContinuation/v1',
        predecessor_work_id: 'prior-work',
        predecessor_attempt: 1,
        predecessor_journal: version,
        expected_work: version,
        expected_ledger: version,
        native_session_handle: admitted.nativeSessionHandle,
        user_request_pointer: 'fixture:continuation',
        request_intent: 'next_work',
      }),
    );
    let replacement = Buffer.from('{');
    let changedCallerIntake = false;

    const openSpy = spyOn(handoff, 'openConfiguredMastraSessionLedger').mockImplementation(
      (...parameters: Parameters<typeof originalOpen>) => {
        const ledger = originalOpen(...parameters);

        if (!changedCallerIntake && parameters[0] === root) {
          changedCallerIntake = true;
          writeFileSync(callerIntakePath, replacement);
        }

        return ledger;
      },
    );

    restoreHandoffSpy = () => openSpy.mockRestore();

    await Promise.resolve(
      expect(run(admitted.admissionArgs)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'The local session intake is invalid.',
      }),
    );
    expect(changedCallerIntake).toBe(true);
    databaseLifetime.assertAllClosed();
    writeFileSync(callerIntakePath, savedIntakeBytes);
    changedCallerIntake = false;
    replacement = Buffer.from(
      savedIntakeBytes.toString('utf8').replace(admitted.nativeSessionHandle, 'foreign-session'),
    );
    await Promise.resolve(
      expect(run([...admitted.admissionArgs, '--continuation', continuationPath])).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'Continuation identity differs from the new task.',
      }),
    );
    expect(changedCallerIntake).toBe(true);
    databaseLifetime.assertAllClosed();
    writeFileSync(callerIntakePath, savedIntakeBytes);
    expect(readFileSync(callerIntakePath).equals(savedIntakeBytes)).toBe(true);
    intakeRestored = true;
    restoreDatabaseCloseSpy?.();
    restoreDatabaseCloseSpy = undefined;
    restoreHandoffSpy?.();
    restoreHandoffSpy = undefined;

    const after = inspectHostWorkspaceDatabase(
      root,
      repositoryRelative(root, databasePath),
      deriveWorkspaceId(config.repository.repository_id, root),
    );

    expect({
      work: after.work,
      journals: after.journals,
      attempts: after.admission_attempts,
    }).toEqual({ work: [], journals: [], attempts: [] });
    completed = true;
  } catch (error) {
    primaryFailed = true;
    primaryError = error;
  }

  const flatErrors: unknown[] = [];

  if (primaryFailed) flatErrors.push(primaryError);

  try {
    if (!intakeRestored && callerPath && originalIntakeBytes) {
      writeFileSync(callerPath, originalIntakeBytes);
      expect(readFileSync(callerPath).equals(originalIntakeBytes)).toBe(true);
      intakeRestored = true;
    }
  } catch (error) {
    flatErrors.push(error);
  }

  try {
    restoreDatabaseCloseSpy?.();
  } catch (error) {
    flatErrors.push(error);
  }

  try {
    restoreHandoffSpy?.();
  } catch (error) {
    flatErrors.push(error);
  }

  if (completed && flatErrors.length === 0 && performance.now() < deadline - 250) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (error) {
      flatErrors.push(error);
    }
  } else process.stderr.write(`Retained failed or over-budget intake TOCTOU fixture: ${root}\n`);

  if (flatErrors.length === 1) throw flatErrors[0];

  if (flatErrors.length > 1) throw new AggregateError(flatErrors, 'Intake TOCTOU case and cleanup failed');
};

const closeCorrectionLedgers = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-correction-refusal-'));
  const deadline = performance.now() + 5_000;
  let completed = false;
  let restoreDatabaseCloseSpy: (() => void) | undefined;

  try {
    const { args, config } = createFixture(root);
    const planPath = path.join(root, 'caller-correction-plan.json');
    writeFileSync(
      planPath,
      record({
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: 'other-admitted-work',
        attempt: 1,
        stage_ids: ['develop_task'],
        user_instruction_ref: 'fixture:caller-correction-plan',
        preparation_path: '.agent/work/other-admitted-work/preparation.json',
      }),
    );
    const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
    const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
    restoreDatabaseCloseSpy = databaseLifetime.restore;
    await Promise.resolve(
      expect(
        run([...args, '--correct', planPath, '--expected-revision', '1', '--expected-digest', 'a'.repeat(64)]),
      ).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'Correction plan belongs to another work or attempt.',
      }),
    );
    restoreDatabaseCloseSpy();
    restoreDatabaseCloseSpy = undefined;
    databaseLifetime.assertAllClosed();

    const after = inspectHostWorkspaceDatabase(
      root,
      repositoryRelative(root, databasePath),
      deriveWorkspaceId(config.repository.repository_id, root),
    );

    expect({
      work: after.work,
      journals: after.journals,
      attempts: after.admission_attempts,
    }).toEqual({ work: [], journals: [], attempts: [] });
    completed = true;
  } finally {
    restoreDatabaseCloseSpy?.();

    if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed or over-budget correction refusal fixture: ${root}\n`);
  }
};

const rejectUnissuedReport = async () => {
  await withConfiguredFrontierHostFixture(
    async (fixture, setup) => {
      const { root, config, input, intakePath } = setup;
      const { request } = bindConfiguredFrontierCurrentRuntimeEndpoint(input, { root, config, intakePath });
      seedFrontierHostFixture(fixture, input);
      await bindControlledRuntimeInitialization(root, config, fixture.store);
      const { args } = configuredFrontierRunArgs(root, request, false);

      const issued = parseTestRunPayload(
        await runSuccessfully([
          ...args,
          ...expectedVersionArgs(requireStateVersion(input.receipt.journal_version)),
          '--issue-wave',
          'true',
        ]),
      );

      expect(issued.status).toBe('issued');
      const issuedActions = requireIssuedActions(issued);
      expect(issuedActions.length).toBeGreaterThan(0);
      const issuedAction = issuedActions[0];

      if (!issuedAction || !isStringValue(issuedAction.issue_id))
        throw new Error('Configured-frontier issue is missing its retained ID');
      const issuedActionIds = new Set(issuedActions.map((action) => action.request.action_id));

      const unmatchedActionId = Array.from({ length: issuedActions.length + 1 }, (_, index) =>
        index.toString(16).padStart(64, '0'),
      ).find((actionId) => !issuedActionIds.has(actionId));

      if (!unmatchedActionId) throw new Error('Configured-frontier report action unexpectedly matched an issued ID');
      const summary = 'Rejected the configured-frontier report because its action was not issued.';

      const observation = {
        schema: 'VidaSessionObservation/v1',
        action_id: unmatchedActionId,
        issue_id: issuedAction.issue_id,
        agent_id: 'fixture:configured-frontier-rejection',
        tool_call_ref: 'fixture:configured-frontier-rejection-call',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['fixture:configured-frontier-rejection-evidence'],
      } as const;

      const reportPath = path.join(root, 'configured-frontier-report.json');
      writeFileSync(reportPath, JSON.stringify(observation));
      const readDatabase = nativeDatabaseSnapshotReader(fixture.db);
      const reportBefore = readFileSync(reportPath);
      const beforeReport = readDatabase();
      await Promise.resolve(
        expect(run([...args, '--report', reportPath])).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CLI-001',
          message:
            'Mutation modes require one mode and an exact expected state version; renewal also requires the current owner and lease generation.',
        }),
      );
      expect(readDatabase()).toEqual(beforeReport);
      expect(readFileSync(reportPath)).toEqual(reportBefore);
      await Promise.resolve(
        expect(
          run([...args, ...expectedVersionArgs(requireStateVersion(issued.state_version)), '--report', reportPath]),
        ).rejects.toThrow('Prewriter report has no matching retained issuance.'),
      );
      expect(readDatabase()).toEqual(beforeReport);
      expect(readFileSync(reportPath)).toEqual(reportBefore);

      const originalSnapshot: unknown = Object.getOwnPropertyDescriptor(
        HostStateStore.prototype,
        'readHostStateSnapshot',
      )?.value;

      requireTypedFunction<HostStateStore['readHostStateSnapshot']>(
        originalSnapshot,
        'readHostStateSnapshot method is unavailable',
      );

      let matchingSnapshotCount = 0;

      const snapshotSpy = spyOn(HostStateStore.prototype, 'readHostStateSnapshot').mockImplementation(function (
        this: HostStateStore,
        identity: WorkIdentity,
      ): ReturnType<HostStateStore['readHostStateSnapshot']> {
        const snapshot = originalSnapshot.call(this, identity);

        if (identity.work_id === request.identity.work_id) {
          matchingSnapshotCount += 1;

          if (matchingSnapshotCount === 2) return { ...snapshot, work: null };
        }

        return snapshot;
      });

      try {
        await Promise.resolve(
          expect(
            run([...args, ...expectedVersionArgs(requireStateVersion(issued.state_version)), '--report', reportPath]),
          ).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Delivered prewriter continuation has no current Host work.',
          }),
        );
        expect(matchingSnapshotCount).toBe(3);
        expect(readDatabase()).toEqual(beforeReport);
        expect(readFileSync(reportPath)).toEqual(reportBefore);
      } finally {
        snapshotSpy.mockRestore();
      }
    },
    'normal',
    'unmatched-prewriter-report',
  );
};

export { requireHostWork, acceptReceiptOrder, closeChangedAdmission, closeCorrectionLedgers, rejectUnissuedReport };
