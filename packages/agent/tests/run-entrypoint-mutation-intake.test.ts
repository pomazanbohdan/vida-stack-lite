import { describe, expect, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../bin/run.ts';
import { deriveWorkspaceId, loadRuntimeConfig, runtimeConfigDigest } from '../src/index.ts';
import { type AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import { HostStateStore, inspectHostWorkspaceDatabase, type WorkIdentity } from '../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../src/orchestration/persistent-session-handoff.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { parseTestRunPayload, requireNextActions, requireRecord } from './helpers/run-entrypoint-test-support.ts';
import { createFixture, ownedMutationFixture, record, requireTypedFunction } from './helpers/run-entrypoint-shared.ts';
import {
  repositoryRelative,
  observeOwnedDatabaseLifetime,
  prepareMutationIntake,
} from './helpers/run-entrypoint-mutation-support.ts';

function expectEmptyAdmission(database: ReturnType<typeof inspectHostWorkspaceDatabase>) {
  expect({ work: database.work, journals: database.journals, attempts: database.admission_attempts }).toEqual({
    work: [],
    journals: [],
    attempts: [],
  });
}

describe('vida-agent run intake admission ledgers', () => {
  test('closes the intake ledger when a secondary project path profile fails', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-project-set-close-'));
    const fixture = ownedMutationFixture(root, 30_000);
    let completed = false;

    try {
      const { args, initialization, initializationPath, config } = createFixture(root, 'agent-runtime-new', true);

      if (config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');
      const defaultTeam = config.teams['default-development'];
      assert.ok(defaultTeam);
      const missingPolicyPath = 'docs/agent-instructions/unavailable-alpha-policy.v1.json';

      const secondaryProfileFailure: AgentRuntimeConfig = {
        ...config,
        teams: {
          ...config.teams,
          'default-development': {
            ...defaultTeam,
            allowed_projects: [...defaultTeam.allowed_projects, 'alpha-project'],
          },
        },
        projects: config.projects.map((project) =>
          project.project_id === 'alpha-project'
            ? {
                ...project,
                path_overrides: {
                  ...project.path_overrides,
                  documentation_policy_path: missingPolicyPath,
                },
              }
            : project,
        ),
      };

      writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), record(secondaryProfileFailure));
      const activeConfig = loadRuntimeConfig(root);
      expect(
        activeConfig.projects.find((project) => project.project_id === 'alpha-project')?.path_overrides
          ?.documentation_policy_path,
      ).toBe(missingPolicyPath);
      writeFileSync(
        initializationPath,
        record({ ...initialization, config_digest: runtimeConfigDigest(activeConfig) }),
      );
      const admitted = prepareMutationIntake([...args, '--project', 'alpha-project'], activeConfig);
      await Promise.resolve(
        expect(run(admitted.admissionArgs)).rejects.toMatchObject({
          code: 'GAP-RTNEW-PATH-PROFILE-001',
          message: `GAP-RTNEW-PATH-PROFILE-001: path documentation_policy_path is unavailable: ${missingPolicyPath}`,
        }),
      );
      const databaseRelativePath = repositoryRelative(root, sessionHandoffDatabasePath(root, activeConfig));

      const afterFailure = inspectHostWorkspaceDatabase(
        root,
        databaseRelativePath,
        deriveWorkspaceId(activeConfig.repository.repository_id, root),
      );

      expectEmptyAdmission(afterFailure);
      expect(existsSync(path.join(root, missingPolicyPath))).toBe(false);
      completed = true;
    } finally {
      if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
      else
        process.stderr.write(
          `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} project-set close fixture: ${root}\n`,
        );
    }
  }, 30_000);

  test('rejects unreadable and malformed caller intake before Host database creation', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-before-db-'));
    const deadline = performance.now() + 5_000;
    let completed = false;

    try {
      const { args, config } = createFixture(root);
      const admitted = prepareMutationIntake(args, config);
      const originalIntakePath = admitted.admissionArgs[admitted.admissionArgs.indexOf('--intake') + 1];
      assert.ok(originalIntakePath);

      const originalIntake = requireRecord(
        JSON.parse(readFileSync(originalIntakePath, 'utf8')),
        'valid intake fixture',
      );

      const intakeDir = path.dirname(originalIntakePath);

      const cases: readonly { readonly name: string; readonly bytes?: Buffer }[] = [
        { name: 'missing' },
        { name: 'unreadable-json', bytes: Buffer.from('{') },
        { name: 'schema-invalid', bytes: Buffer.from(record({ ...originalIntake, schema: 'Wrong/v1' })) },
      ];

      for (const [index, entry] of cases.entries()) {
        const intakePath = path.join(intakeDir, `caller-${index}-${entry.name}.json`);

        if (entry.bytes) writeFileSync(intakePath, entry.bytes);
        else expect(existsSync(intakePath)).toBe(false);
        await Promise.resolve(
          expect(run([...admitted.args, '--intake', intakePath])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'The local session intake is invalid.',
          }),
        );
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
      }

      const continuationPath = path.join(intakeDir, 'invalid-continuation.json');
      const version = { revision: 1, digest: 'a'.repeat(64) };

      const continuation = {
        schema: 'VidaLocalContinuation/v1',
        predecessor_work_id: 'prior-work',
        predecessor_attempt: 1,
        predecessor_journal: version,
        expected_work: version,
        expected_ledger: version,
        native_session_handle: 'foreign-session',
        user_request_pointer: 'fixture:continuation',
        request_intent: 'next_work',
      };

      for (const [request, message] of [
        [{ schema: continuation.schema }, 'The continuation request is invalid.'],
        [continuation, 'Continuation identity differs from the new task.'],
      ] as const) {
        writeFileSync(continuationPath, record(request));
        await Promise.resolve(
          expect(run([...admitted.admissionArgs, '--continuation', continuationPath])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message,
          }),
        );
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
      }

      completed = true;
    } finally {
      if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed or over-budget early intake fixture: ${root}\n`);
    }
  }, 5_000);

  test('closes an empty admission ledger for a valid intake with foreign Work identity', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-identity-'));
    const deadline = performance.now() + 5_000;
    let completed = false;
    let restoreDatabaseCloseSpy: (() => void) | undefined;

    try {
      const { args, config } = createFixture(root);
      const admitted = prepareMutationIntake(args, config);
      const originalIntakePath = admitted.admissionArgs[admitted.admissionArgs.indexOf('--intake') + 1];
      assert.ok(originalIntakePath);

      const originalIntake = requireRecord(
        JSON.parse(readFileSync(originalIntakePath, 'utf8')),
        'valid intake fixture',
      );

      const workItem = requireRecord(originalIntake.work_item, 'valid intake work item');
      const mismatchedPath = path.join(path.dirname(originalIntakePath), 'caller-identity-mismatch.json');

      for (const override of [
        { work_item: { ...workItem, id: 'other-admitted-work' } },
        { work_item: { ...workItem, project_id: 'other-project' } },
        { native_session_handle: 'session\u0007handle' },
      ]) {
        writeFileSync(mismatchedPath, record({ ...originalIntake, ...override }));
        const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
        const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
        restoreDatabaseCloseSpy = databaseLifetime.restore;
        await Promise.resolve(
          expect(run([...admitted.args, '--intake', mismatchedPath])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Intake identity differs from current configured work.',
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

        expectEmptyAdmission(after);
      }

      completed = true;
    } finally {
      restoreDatabaseCloseSpy?.();

      if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed or over-budget intake identity fixture: ${root}\n`);
    }
  }, 5_000);

  test('closes admitted ownership validation after intake changes between public reads', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-owned-intake-drift-'));
    const deadline = performance.now() + 5_000;
    let completed = false;
    let primaryFailure: { error: unknown } | undefined;
    let restoreRead: (() => void) | undefined;
    let restoreLifetime: (() => void) | undefined;
    let restoreIntake: (() => void) | undefined;

    try {
      const { args, config } = createFixture(root);
      const admitted = prepareMutationIntake(args, config);
      const prepared = parseTestRunPayload(await run(admitted.admissionArgs));
      expect(prepared.status).toBe('prepared');
      const databasePath = sessionHandoffDatabasePath(root, config);
      const databaseRelativePath = repositoryRelative(root, databasePath);
      const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
      const before = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
      const work = before.work[0];
      assert.ok(work?.state.lease);
      const intake = work.state.artifacts.find((entry) => entry.artifact_id === 'local-session-intake');
      assert.ok(intake);
      const intakeFile = path.join(root, intake.path);
      const intakeBytes = readFileSync(intakeFile);
      restoreIntake = () => writeFileSync(intakeFile, intakeBytes);
      const lifetime = await observeOwnedDatabaseLifetime(databasePath);
      restoreLifetime = lifetime.restore;
      const execution = await import('../src/orchestration/admitted-session-execution.ts');
      const originalRead = execution.readAdmittedSessionIntake;
      let driftObserved = false;

      const readSpy = spyOn(execution, 'readAdmittedSessionIntake').mockImplementation(
        (...parameters: Parameters<typeof originalRead>) => {
          if (parameters[0] === root) {
            driftObserved = true;
            writeFileSync(intakeFile, Buffer.concat([intakeBytes, Buffer.from('\n')]));
          }

          return originalRead(...parameters);
        },
      );

      restoreRead = () => readSpy.mockRestore();
      await assert.rejects(run(admitted.args), { message: 'admitted local session intake changed' });
      expect(driftObserved).toBe(true);
      lifetime.assertAllClosed();
      restoreRead();
      restoreRead = undefined;
      restoreIntake();
      restoreIntake = undefined;
      expect(readFileSync(intakeFile).equals(intakeBytes)).toBe(true);
      expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(before);
      const resumed = parseTestRunPayload(await run(admitted.args));
      expect(resumed.status).toBe('resumed');
      expect(resumed.state_version).toEqual(prepared.state_version);
      expect(requireNextActions(resumed)).toEqual(requireNextActions(prepared));
      lifetime.assertAllClosed();
      expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(before);
      expect(performance.now()).toBeLessThan(deadline - 250);
      completed = true;
    } catch (error) {
      primaryFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            restoreRead?.();
            restoreRead = undefined;
          },
          () => {
            restoreIntake?.();
            restoreIntake = undefined;
          },
          () => {
            restoreLifetime?.();
            restoreLifetime = undefined;
          },
          () => {
            if (completed && !restoreRead && !restoreIntake && !restoreLifetime && performance.now() < deadline - 250)
              rmSync(root, { recursive: true, force: true });
            else process.stderr.write(`Retained failed or over-budget owned intake drift fixture: ${root}\n`);
          },
        ],
        primaryFailure,
      );
    }
  }, 5_000);

  test('closes admission when recording a valid intake attempt fails', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-attempt-close-'));
    const deadline = performance.now() + 5_000;
    let completed = false;
    let restoreAdmissionSpy: (() => void) | undefined;
    let restoreDatabaseCloseSpy: (() => void) | undefined;

    try {
      const { args, config } = createFixture(root);
      const admitted = prepareMutationIntake(args, config);
      const workId = args[args.indexOf('--work-id') + 1];
      assert.ok(workId);
      const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
      const failure = new Error('injected valid admission-attempt write failure');
      let failureInjected = false;

      const originalRecord: unknown = Object.getOwnPropertyDescriptor(
        HostStateStore.prototype,
        'recordAdmissionAttempt',
      )?.value;

      requireTypedFunction<HostStateStore['recordAdmissionAttempt']>(
        originalRecord,
        'recordAdmissionAttempt method is unavailable',
      );

      const admissionSpy = spyOn(HostStateStore.prototype, 'recordAdmissionAttempt').mockImplementation(function (
        this: HostStateStore,
        ...parameters: Parameters<HostStateStore['recordAdmissionAttempt']>
      ) {
        if (!failureInjected && parameters[0] === workId) {
          failureInjected = true;
          throw failure;
        }

        return originalRecord.call(this, ...parameters);
      });

      restoreAdmissionSpy = () => admissionSpy.mockRestore();
      const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
      restoreDatabaseCloseSpy = databaseLifetime.restore;

      await Promise.resolve(expect(run(admitted.admissionArgs)).rejects.toBe(failure));
      expect(failureInjected).toBe(true);
      restoreAdmissionSpy();
      restoreAdmissionSpy = undefined;
      restoreDatabaseCloseSpy();
      restoreDatabaseCloseSpy = undefined;
      databaseLifetime.assertAllClosed();

      const after = inspectHostWorkspaceDatabase(
        root,
        repositoryRelative(root, databasePath),
        deriveWorkspaceId(config.repository.repository_id, root),
      );

      expectEmptyAdmission(after);
      completed = true;
    } finally {
      restoreAdmissionSpy?.();
      restoreDatabaseCloseSpy?.();

      if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed or over-budget admission-attempt fixture: ${root}\n`);
    }
  }, 5_000);

  test('closes the intake ledger when the admission Host snapshot read fails', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-admission-snapshot-close-'));
    let completed = false;
    let restoreSnapshotSpy: (() => void) | undefined;
    let restoreDatabaseCloseSpy: (() => void) | undefined;

    try {
      const { args, config } = createFixture(root);
      const admitted = prepareMutationIntake(args, config);
      const workId = args[args.indexOf('--work-id') + 1];
      assert.ok(workId);
      const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
      const failure = new Error('injected admission Host snapshot read failure');
      let snapshotFailureInjected = false;

      const originalRead: unknown = Object.getOwnPropertyDescriptor(
        HostStateStore.prototype,
        'readHostStateSnapshot',
      )?.value;

      requireTypedFunction<HostStateStore['readHostStateSnapshot']>(
        originalRead,
        'readHostStateSnapshot method is unavailable',
      );

      const snapshotSpy = spyOn(HostStateStore.prototype, 'readHostStateSnapshot').mockImplementation(function (
        this: HostStateStore,
        identity: WorkIdentity,
      ) {
        if (!snapshotFailureInjected && identity.work_id === workId) {
          snapshotFailureInjected = true;
          throw failure;
        }

        return originalRead.call(this, identity);
      });

      restoreSnapshotSpy = () => snapshotSpy.mockRestore();
      const originalClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

      requireTypedFunction<Database['close']>(originalClose, 'SQLite close method is unavailable');
      const closedDatabasePaths: string[] = [];

      const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
        this: Database,
        ...parameters: Parameters<Database['close']>
      ) {
        const filename = path.resolve(this.filename);
        originalClose.call(this, ...parameters);

        if (filename === databasePath) closedDatabasePaths.push(filename);
      });

      restoreDatabaseCloseSpy = () => closeSpy.mockRestore();

      await Promise.resolve(expect(run(admitted.admissionArgs)).rejects.toBe(failure));
      expect(snapshotFailureInjected).toBe(true);
      expect(closedDatabasePaths).toEqual([databasePath]);

      restoreSnapshotSpy();
      restoreSnapshotSpy = undefined;
      restoreDatabaseCloseSpy();
      restoreDatabaseCloseSpy = undefined;

      const afterFailure = inspectHostWorkspaceDatabase(
        root,
        repositoryRelative(root, databasePath),
        deriveWorkspaceId(config.repository.repository_id, root),
      );

      expectEmptyAdmission(afterFailure);
      completed = true;
    } finally {
      restoreSnapshotSpy?.();
      restoreDatabaseCloseSpy?.();

      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed admission snapshot close fixture: ${root}\n`);
    }
  }, 30_000);
});
