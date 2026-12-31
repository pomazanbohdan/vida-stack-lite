import { expect, setSystemTime, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { historicalConfiguredContexts, run } from '../../bin/run.ts';
import {
  closeWorkspaceDatabaseWithAdmission,
  openAdmittedWorkspaceDatabase,
} from '../../src/config/storage-read-admission.ts';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { deriveWorkspaceId, runtimeConfigDigest } from '../../src/index.ts';
import { runtimePackageAccess } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { type RuntimeInitializationReceipt } from '../../src/config/initialization-record.js';
import {
  snapshotDeclaredSources,
  snapshotRuntimePackageSources,
} from '../../src/orchestration/scoped-source-snapshot.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import {
  initializeHostDatabaseSchema,
  inspectHostWorkspaceDatabase,
  type StateVersion,
  type WorkState,
} from '../../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  finishWorkspaceDatabaseClose,
  withWorkspaceDatabaseCloseAsync,
  type DatabaseWorkOutcome,
} from '../../src/config/workspace-database-raw.ts';
import { type SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { bindRuntimeInitialization } from '../../src/runtime-initialization.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.js';
import { admittedInput, createInitialSourceWorkFixture, expiredOwnerTime } from './initial-source-work-fixture.js';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import {
  parseJsonUnknown,
  parseTestRunPayload,
  requireIssuedActions,
  requireNextActions,
  requireRecord,
  requireStateVersion,
} from './run-entrypoint-test-support.ts';
import {
  createFixture,
  ownedMutationFixture,
  record,
  requireFixtureWorkState,
  runSuccessfully,
  packageRoot,
} from './run-entrypoint-shared.ts';
import { repositoryRelative, prepareMutationIntake } from './run-entrypoint-mutation-support.ts';
import {
  expectedVersionArgs,
  isStateVersion,
  researchFixtureSummary,
  initialSourceRunArguments,
} from './run-mutation-inputs.ts';

function withCasDatabase<T>(
  database: ReturnType<typeof openAdmittedWorkspaceDatabase>,
  message: string,
  operation: (database: ReturnType<typeof openAdmittedWorkspaceDatabase>) => T,
): T {
  let outcome: DatabaseWorkOutcome<T>;

  try {
    outcome = { ok: true, value: operation(database) };
  } catch (error) {
    outcome = { ok: false, error };
  }

  return finishWorkspaceDatabaseClose(database, outcome, closeWorkspaceDatabaseWithAdmission, message);
}

function readonlyReleaseArgs(root: string, requestRef: string, mode: string) {
  return ['--release-completed-readonly', 'true', '--mode', mode, '--project-root', root, '--request', requestRef];
}

const checkAttemptBinding = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-mutation-'));
  const fixture = ownedMutationFixture(root, 60_000);
  let completed = false;

  try {
    const { args, config } = createFixture(root);
    const admitted = prepareMutationIntake(args, config, { sourcePath: 'AGENT.sidecar.md', risk: 'high' });
    const { sourceEntry, runtimePaths } = admitted;

    const runtimeSnapshot = snapshotRuntimePackageSources(runtimePackageAccess(), config.runtime.bundle, runtimePaths);

    expect(runtimeSnapshot.entries.every((entry) => entry.exists)).toBe(true);
    const prepared = fixture.invoke(admitted.admissionArgs, 0, 'run-admission-prepared');
    expect(prepared.status).toBe('prepared');
    const preparedActions = requireNextActions(prepared);
    const preparedVersion = requireStateVersion(prepared.state_version);
    expect(preparedActions.length).toBeGreaterThan(1);

    const databaseRelativePath = repositoryRelative(root, sessionHandoffDatabasePath(root, config));
    const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
    const inspectHost = () => inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
    const beforeRenewal = inspectHost();
    const beforeWork = beforeRenewal.work[0];
    const beforeJournal = beforeRenewal.journals[0];
    assert.ok(beforeWork?.state.lease && beforeJournal);
    const preparedWorkId = beforeWork.identity.work_id;
    expect(beforeJournal.version).toEqual(preparedVersion);
    const retirementRequestRef = 'unissued-retirement-inspect.json';
    const retirementRequestPath = path.join(root, retirementRequestRef);

    const retirementRequestBytes = Buffer.from(
      JSON.stringify({ identity: beforeWork.identity, attempt: beforeJournal.attempt }),
    );

    const retirementInspectArgs = [
      '--retire-interrupted-source-owner',
      'true',
      '--mode',
      'inspect',
      '--project-root',
      root,
      '--native-session-handle',
      admitted.nativeSessionHandle,
      '--request',
      retirementRequestRef,
    ];

    writeFileSync(retirementRequestPath, retirementRequestBytes);
    await assert.rejects(run(retirementInspectArgs), {
      message: 'Interrupted Source retirement requires one exact pending Source issue',
    });
    expect(readFileSync(retirementRequestPath)).toEqual(retirementRequestBytes);
    expect(inspectHost()).toEqual(beforeRenewal);
    const incompleteWitnessDirectory = path.join(root, '.agent', 'cutover', 'uncompleted-witness');
    expect(existsSync(incompleteWitnessDirectory)).toBe(false);
    await assert.rejects(
      run([
        ...admitted.args,
        '--export-staged-witness',
        'uncompleted-witness',
        '--payload-manifest-sha256',
        'a'.repeat(64),
      ]),
      { message: 'staged runtime witness: journal identity or checksum differs' },
    );
    expect(existsSync(incompleteWitnessDirectory)).toBe(false);
    expect(inspectHost()).toEqual(beforeRenewal);

    const inspectedPrepared = requireRecord(
      await runSuccessfully([...admitted.args, '--inspect', 'true']),
      'prepared attempt public inspection',
    );

    expect(inspectedPrepared).toMatchObject({
      schema: 'VidaLocalSessionInspection/v1',
      status: 'inspected',
      work_id: preparedWorkId,
      attempt: 1,
      journal_version: preparedVersion,
      work_version: beforeWork.version,
      ledger_version: beforeRenewal.ledger_version,
      lease: beforeWork.state.lease,
    });
    expect(inspectHost()).toEqual(beforeRenewal);

    const contract = await import('../../src/orchestration/mastra-session-bridge-contract.ts');
    const launcher = spyOn(contract, 'sessionBridgeRunId').mockReturnValue('foreign-launcher-run');

    try {
      await assert.rejects(run(admitted.args), {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'The persisted attempt differs from the current launcher context.',
      });
      expect(inspectHost()).toEqual(beforeRenewal);
    } finally {
      launcher.mockRestore();
    }

    const resumedPrepared = requireRecord(
      await runSuccessfully(admitted.args),
      'persisted prepared attempt public re-entry',
    );

    assert.ok(beforeJournal.state.source_scope && preparedActions[0]);
    expect(resumedPrepared).toMatchObject({
      status: 'resumed',
      workflow: preparedActions[0].request.workflow_id,
      mastra_run_id: beforeJournal.state.run_id,
      mastra_step_id: beforeJournal.state.step_id,
      state_version: preparedVersion,
      source_snapshot_digest: beforeJournal.state.source_scope.digest,
      reconciliation_required: null,
      issued_actions: [],
      completed_observations: [],
    });
    expect(parseTestRunPayload(resumedPrepared)).toEqual({ ...prepared, status: 'resumed' });
    expect(inspectHost()).toEqual(beforeRenewal);

    const leaseOwner = (generation: number) => [
      '--native-session-handle',
      admitted.nativeSessionHandle,
      '--lease-generation',
      String(generation),
    ];

    const renewLease = (version: StateVersion, generation: number) => [
      ...admitted.args,
      ...expectedVersionArgs(version),
      '--renew-lease',
      'true',
      ...leaseOwner(generation),
    ];

    const renewalArgs = renewLease(preparedVersion, beforeWork.state.lease.generation);

    for (const [flag, value] of [
      ['--native-session-handle', admitted.nativeSessionHandle + '-foreign'],
      ['--lease-generation', String(beforeWork.state.lease.generation + 1)],
    ] as const) {
      const changed = renewalArgs.map((entry, index) => (renewalArgs[index - 1] === flag ? value : entry));
      await assert.rejects(run(changed), /lease renewal owner, fencing identity or live expiry differs/);
      expect(inspectHost()).toEqual(beforeRenewal);
    }

    const renewed = requireRecord(await run(renewalArgs), 'lease renewal inspection');
    expect(renewed).toMatchObject({
      schema: 'VidaLocalSessionInspection/v1',
      status: 'inspected',
      work_id: preparedWorkId,
      attempt: 1,
      lease: {
        ticket_id: beforeWork.state.lease.ticket_id,
        thread_id: admitted.nativeSessionHandle,
        generation: beforeWork.state.lease.generation,
      },
    });
    const renewedJournalVersion: unknown = renewed.journal_version;

    if (!isStateVersion(renewedJournalVersion)) throw Error('run result state version is missing');
    const renewedVersion = requireStateVersion(renewedJournalVersion);
    expect(renewedVersion).toEqual({ revision: preparedVersion.revision + 1, digest: preparedVersion.digest });
    const afterRenewal = inspectHost();
    const afterWork = afterRenewal.work[0];
    const afterJournal = afterRenewal.journals[0];
    assert.ok(afterWork?.state.lease && afterJournal);

    const beforeTicket = beforeRenewal.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === beforeWork.state.lease?.ticket_id,
    );

    const afterTicket = afterRenewal.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === afterWork.state.lease?.ticket_id,
    );

    assert.ok(beforeTicket?.expires_at && afterTicket?.expires_at);
    expect(afterWork.version).not.toEqual(beforeWork.version);
    expect(afterRenewal.ledger_version).not.toEqual(beforeRenewal.ledger_version);
    expect(afterWork.state.lease).toEqual(beforeWork.state.lease);
    expect(Date.parse(afterTicket.expires_at)).toBeGreaterThan(Date.parse(beforeTicket.expires_at));
    expect(afterJournal).toEqual({ ...beforeJournal, version: renewedVersion });
    expect(afterRenewal.admission_attempts).toEqual(beforeRenewal.admission_attempts);
    expect(renewed.work_version).toEqual(afterWork.version);
    expect(renewed.ledger_version).toEqual(afterRenewal.ledger_version);
    expect(renewed.journal_version).toEqual(afterJournal.version);
    expect(afterJournal.state.source_scope).toEqual(beforeJournal.state.source_scope);
    const preservedScope = beforeJournal.state.source_scope;
    assert.ok(preservedScope);
    expect(preservedScope.entries.find((entry) => entry.path === 'AGENT.sidecar.md')).toMatchObject({
      path: 'AGENT.sidecar.md',
      sha256: sourceEntry.sha256,
    });
    expect(preservedScope).toEqual(snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']));
    const intakeReference = afterWork.state.artifacts.find((entry) => entry.artifact_id === 'local-session-intake');
    assert.ok(intakeReference);
    const intakeFile = path.join(root, intakeReference.path);
    const originalIntakeBytes = readFileSync(intakeFile);
    const malformedIntakeBytes = Buffer.from('[]');

    const malformedIntakeWork: WorkState = {
      ...afterWork.state,
      artifacts: afterWork.state.artifacts.map((entry) =>
        entry.artifact_id === 'local-session-intake'
          ? {
              ...entry,
              sha256: createHash('sha256').update(malformedIntakeBytes).digest('hex'),
            }
          : entry,
      ),
    };

    const persistedWorkRowId = JSON.stringify([
      afterWork.identity.repository_id,
      afterWork.identity.project_ids,
      afterWork.identity.integrations_digest,
      afterWork.identity.work_id,
    ]);

    const updatePersistedWork = (expectedVersion: StateVersion, next: WorkState): void => {
      const changes = withCasDatabase(
        openAdmittedWorkspaceDatabase(root, databaseRelativePath, workspaceId, false),
        'Malformed intake Work reseal and database close failed',
        (database) =>
          database
            .query(
              "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=?",
            )
            .run(
              canonicalJson(next),
              canonicalJsonDigest(next),
              workspaceId,
              persistedWorkRowId,
              expectedVersion.revision,
              expectedVersion.digest,
            ).changes,
      );

      expect(changes).toBe(1);
    };

    let malformedIntakeRefusalVerified = false;

    try {
      writeFileSync(intakeFile, malformedIntakeBytes);
      updatePersistedWork(afterWork.version, malformedIntakeWork);
      const beforeMalformedIntake = inspectHost();

      const persistedIntakeReference = beforeMalformedIntake.work[0]?.state.artifacts.find(
        (entry) => entry.artifact_id === 'local-session-intake',
      );

      assert.ok(persistedIntakeReference);
      const persistedIntakeBytes = readFileSync(intakeFile);
      expect(persistedIntakeBytes).toEqual(malformedIntakeBytes);
      expect(persistedIntakeBytes.length).toBeLessThanOrEqual(32768);
      expect(createHash('sha256').update(persistedIntakeBytes).digest('hex')).toBe(persistedIntakeReference.sha256);
      expect(JSON.parse(persistedIntakeBytes.toString('utf8'))).toEqual([]);
      await Promise.resolve(
        expect(run(renewLease(renewedVersion, afterWork.state.lease.generation))).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'Current admitted intake changed.',
        }),
      );
      expect(inspectHost()).toEqual(beforeMalformedIntake);
      malformedIntakeRefusalVerified = true;
    } finally {
      if (malformedIntakeRefusalVerified) {
        writeFileSync(intakeFile, originalIntakeBytes);
        updatePersistedWork(
          { revision: afterWork.version.revision, digest: canonicalJsonDigest(malformedIntakeWork) },
          afterWork.state,
        );
        expect(inspectHost()).toEqual(afterRenewal);
      }
    }

    const sourceFile = path.join(root, 'AGENT.sidecar.md');
    const originalSourceBytes = readFileSync(sourceFile);

    try {
      writeFileSync(sourceFile, '# Changed after lease admission\n');
      await Promise.resolve(
        expect(run(renewLease(renewedVersion, afterWork.state.lease.generation))).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'Lease renewal source changed outside issued writer authority.',
        }),
      );
      expect(inspectHost()).toEqual(afterRenewal);
    } finally {
      writeFileSync(sourceFile, originalSourceBytes);
    }

    await assert.rejects(run(renewalArgs), /lease renewal journal CAS changed/);
    expect(inspectHost()).toEqual(afterRenewal);

    const issued = fixture.invoke(
      [...admitted.args, ...expectedVersionArgs(renewedVersion), '--issue-wave', 'true'],
      0,
      'run-issue-wave',
    );

    expect(issued.status).toBe('wave_issued');
    const issuedActions = requireIssuedActions(issued);
    const issuedVersion = requireStateVersion(issued.state_version);
    expect(issuedActions.map((item) => item.action.action_id)).toEqual(
      preparedActions.map((item) => item.request.action_id),
    );
    const beforeInvalidReports = inspectHost();

    for (const stale of [
      preparedVersion,
      { ...issuedVersion, revision: preparedVersion.revision },
      { ...issuedVersion, digest: preparedVersion.digest },
    ]) {
      await assert.rejects(run([...admitted.args, ...expectedVersionArgs(stale), '--issue-wave', 'true']), {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'The Mastra session ledger version is stale.',
      });
      expect(inspectHost()).toEqual(beforeInvalidReports);
    }

    const reportFile = path.join(root, 'report.json');

    const reportFor = (state: StateVersion) => [
      ...admitted.args,
      ...expectedVersionArgs(state),
      '--report',
      reportFile,
    ];

    for (const invalid of ['', '{', 'x'.repeat(32769)]) {
      writeFileSync(reportFile, invalid);
      await assert.rejects(run(reportFor(issuedVersion)), {
        code: 'GAP-VIDA-RUN-REPORT-001',
        message: 'Report file is unavailable or invalid.',
      });
      expect(inspectHost()).toEqual(beforeInvalidReports);
    }

    writeFileSync(reportFile, '{}');
    const secondLink = path.join(root, 'report-hardlink.json');
    linkSync(reportFile, secondLink);
    expect(fixture.invoke(reportFor(issuedVersion), 1)).toMatchObject({
      code: 'GAP-VIDA-RUN-REPORT-001',
      message:
        'The session report is missing, unsafe, oversized, or invalid JSON. Next action: inspect the exact work and check its issued contract before retrying.',
    });
    unlinkSync(secondLink);
    expect(requireStateVersion(parseTestRunPayload(await runSuccessfully(admitted.args)).state_version)).toEqual(
      issuedVersion,
    );
    let version = issuedVersion;

    for (const item of issuedActions) {
      const action = item.action;

      if (!isStringValue(item.issue_id)) throw Error('issued action lacks its issue identity');
      const sourceId = `fixture-source-${action.action_order}`;
      const summary = researchFixtureSummary(action.action_order, sourceEntry.sha256);
      writeFileSync(
        reportFile,
        JSON.stringify({
          schema: 'VidaSessionObservation/v1',
          action_id: action.action_id,
          issue_id: item.issue_id,
          agent_id: `test-${action.action_order}`,
          tool_call_ref: `tool-${action.action_order}`,
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: [sourceId],
        }),
      );
      const reportArgs = reportFor(version);

      const result =
        item === issuedActions[0] ? fixture.invoke(reportArgs) : parseTestRunPayload(await runSuccessfully(reportArgs));

      version = requireStateVersion(result.state_version);

      if (item === issuedActions.at(-1)) {
        expect(result.resume_status).toBe('ready');
        expect(requireNextActions(result)[0]?.request.wave_index).toBe(1);
        expect(requireIssuedActions(result)).toEqual([]);

        const observed = inspectHost();

        expect(observed.journals).toHaveLength(1);
        const journal = observed.journals[0];
        assert.ok(journal);
        expect(journal.version).toEqual(version);
        expect(
          journal.state.items.map((entry) => ({
            action_id: entry.request.action_id,
            issue_id: entry.issue_id,
            observation: entry.observation,
          })),
        ).toEqual(
          requireNextActions(result).map((entry) => ({
            action_id: entry.request.action_id,
            issue_id: null,
            observation: null,
          })),
        );
        const selected = observed.work[0];
        assert.ok(selected && observed.ledger_version);
        expect(observed.work).toHaveLength(1);
        expect(selected.state.execution.assignment_attempts).toEqual([]);

        const request = {
          schema: 'CompletedReadonlyReleaseRequest/v1',
          workspace_id: observed.workspace_id,
          identity: selected.identity,
          attempt: journal.attempt,
          expectedWork: selected.version,
          expectedLedger: observed.ledger_version,
          expectedJournal: journal.version,
          nativeSessionHandle: admitted.nativeSessionHandle,
          userRequestPointer: 'fixture:readonly-release-inspection',
          requestIntent: 'linked_correction',
        };

        const requestRef = 'readonly-request.json';
        const requestFile = path.join(root, requestRef);
        const requestBytes = Buffer.from(JSON.stringify(request));
        const planRef = `readonly-release-plan-${selected.identity.work_id}.json`;
        const planFile = path.join(root, planRef);

        const inspectDatabases = () =>
          [databaseRelativePath, sessionBridgeDatabaseRelativePath(config)].map((relative) =>
            withCasDatabase(
              openAdmittedWorkspaceDatabase(root, relative, observed.workspace_id, true),
              'Readonly release snapshot and database close failed',
              (database) => nativeDatabaseSnapshotReader(database)(),
            ),
          );

        const databasesBefore = inspectDatabases();

        const releaseArgs = (mode: string) => readonlyReleaseArgs(root, requestRef, mode);

        const completedResearch = journal.state.completed.flatMap((wave) => wave.items);
        expect(completedResearch).toHaveLength(issuedActions.length);
        expect(completedResearch.every((item) => item.research_activation && item.research_normalization)).toBe(true);
        expect(journal.attempt).toBe(beforeJournal.attempt);
        await assert.rejects(run(retirementInspectArgs), {
          message: 'Interrupted Source retirement requires one exact pending Source issue',
        });
        expect(readFileSync(retirementRequestPath)).toEqual(retirementRequestBytes);
        expect(inspectDatabases()).toEqual(databasesBefore);
        const staleJournal = { ...request.expectedJournal, revision: request.expectedJournal.revision - 1 };

        for (const [mode, changed, message] of [
          ['inspect', request, 'Readonly release actual accepted readonly action differs'],
          ['plan', request, 'Readonly release actual accepted readonly action differs'],
          ['inspect', { ...request, expectedJournal: staleJournal }, 'Readonly release journal identity/CAS differs'],
          [
            'inspect',
            { ...request, identity: { ...request.identity, project_ids: [] } },
            'Readonly release identity differs',
          ],
        ] as const) {
          const changedBytes = changed === request ? requestBytes : Buffer.from(JSON.stringify(changed));
          writeFileSync(requestFile, changedBytes);
          await assert.rejects(run(releaseArgs(mode)), (error) => error instanceof Error && error.message === message);
          expect(readFileSync(requestFile)).toEqual(changedBytes);
          expect(inspectDatabases()).toEqual(databasesBefore);
          expect(existsSync(planFile)).toBe(false);
        }
      }
    }

    const originalReportBytes = readFileSync(reportFile);

    const submittedObservation = requireRecord(
      parseJsonUnknown(originalReportBytes.toString('utf8')),
      'last accepted session report',
    );

    const inspectClaimProjection = () => {
      const observed = inspectHost();

      return {
        work: observed.work,
        ledger: observed.ledger,
        ledger_version: observed.ledger_version,
        journals: observed.journals,
        admission_attempts: observed.admission_attempts,
      };
    };

    const beforeExactRetry = inspectClaimProjection();

    const exactRetry = parseTestRunPayload(await runSuccessfully(reportFor(version)));

    expect(exactRetry.status).toBe('report_retrieved');
    expect(exactRetry.recorded_observation).toEqual(submittedObservation);
    expect(requireStateVersion(exactRetry.state_version)).toEqual(version);
    expect(inspectClaimProjection()).toEqual(beforeExactRetry);

    const originalSummary = submittedObservation.summary;

    if (!isStringValue(originalSummary)) throw new Error('last accepted report summary is invalid');
    const conflictingSummary = `${originalSummary}!`;

    const conflictingReport = {
      ...submittedObservation,
      summary: conflictingSummary,
      output_digest: canonicalJsonDigest(conflictingSummary),
    };

    try {
      writeFileSync(reportFile, JSON.stringify(conflictingReport));
      await assert.rejects(run(reportFor(version)), /retry differs/);
      expect(inspectClaimProjection()).toEqual(beforeExactRetry);
    } finally {
      writeFileSync(reportFile, originalReportBytes);
    }

    const beforeExpiredRecovery = inspectClaimProjection();
    const recoveryWork = beforeExpiredRecovery.work[0];
    const recoveryJournal = beforeExpiredRecovery.journals[0];
    assert.ok(recoveryWork?.state.lease && beforeExpiredRecovery.ledger && recoveryJournal);
    const recoveryLease = recoveryWork.state.lease;

    const recoveryTicket = beforeExpiredRecovery.ledger.tickets.find(
      (ticket) => ticket.ticket_id === recoveryLease.ticket_id,
    );

    assert.ok(recoveryTicket?.expires_at);

    const recoveryClaims = beforeExpiredRecovery.ledger.claims.filter(
      (claim) => claim.ticket_id === recoveryLease.ticket_id && claim.status === 'active',
    );

    expect(recoveryClaims).toHaveLength(1);
    expect(recoveryClaims[0]).toMatchObject({
      work_id: recoveryWork.identity.work_id,
      thread_id: recoveryLease.thread_id,
      generation: recoveryLease.generation,
      lease_expires_at: recoveryTicket.expires_at,
    });
    expect(recoveryWork.state.lifecycle.phase).toBe('INTAKE');
    expect(recoveryWork.state.execution.assignment_attempts).toEqual([]);
    expect(recoveryJournal.state.completed.length).toBeGreaterThan(0);
    expect(
      recoveryJournal.state.completed.every(
        (wave) =>
          wave.items.length > 0 &&
          wave.items.every(
            (item) =>
              item.issue_id !== null &&
              item.observation?.status === 'reported_complete' &&
              item.host_reservation === undefined,
          ),
      ),
    ).toBe(true);
    expect(recoveryJournal.state.items.length).toBeGreaterThan(0);
    expect(
      recoveryJournal.state.items.every(
        (item) => item.issue_id === null && item.observation === null && item.host_reservation === undefined,
      ),
    ).toBe(true);
    expect(
      recoveryWork.state.lifecycle.references.some(
        (reference) =>
          reference.kind === 'execution_approval' &&
          reference.disposition === 'current' &&
          reference.decision === 'approved',
      ),
    ).toBe(false);
    const recoveryScope = recoveryJournal.state.source_scope;
    assert.ok(recoveryScope);
    const recoveryExpiresAt = Date.parse(recoveryTicket.expires_at) + 1;
    expect(Number.isFinite(recoveryExpiresAt)).toBe(true);

    const recoveryArgs = (version: StateVersion) => [
      ...admitted.args,
      ...expectedVersionArgs(version),
      '--recover-expired-lease',
      'true',
      '--rebind-current-bundle',
      'true',
      ...leaseOwner(recoveryLease.generation),
    ];

    try {
      setSystemTime(new Date(recoveryExpiresAt));
      await assert.rejects(run(recoveryArgs(recoveryJournal.version)), (error) => {
        expect(error).toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'Expired recovery requires the existing attributable source authority.',
        });

        return true;
      });
      expect(inspectClaimProjection()).toEqual(beforeExpiredRecovery);

      const nullSourceScopeJournal = { ...recoveryJournal.state, source_scope: null };

      const changes = withCasDatabase(
        openAdmittedWorkspaceDatabase(root, databaseRelativePath, workspaceId, false),
        'Null source-scope Journal reseal and database close failed',
        (database) =>
          database
            .query(
              'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
            )
            .run(
              recoveryJournal.version.revision + 1,
              canonicalJson(nullSourceScopeJournal),
              canonicalJsonDigest(nullSourceScopeJournal),
              workspaceId,
              recoveryWork.identity.work_id,
              recoveryJournal.state.attempt,
              recoveryJournal.version.revision,
              recoveryJournal.version.digest,
            ).changes,
      );

      expect(changes).toBe(1);

      const nullSourceScopeVersion = {
        revision: recoveryJournal.version.revision + 1,
        digest: canonicalJsonDigest(nullSourceScopeJournal),
      };

      const beforeNullSourceScopeRecovery = inspectClaimProjection();
      expect(beforeNullSourceScopeRecovery.journals[0]?.version).toEqual(nullSourceScopeVersion);
      expect(beforeNullSourceScopeRecovery.journals[0]?.state.source_scope).toBeNull();
      await assert.rejects(run(recoveryArgs(nullSourceScopeVersion)), (error) => {
        expect(error).toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'Expired recovery source scope is unavailable.',
        });

        return true;
      });
      expect(inspectClaimProjection()).toEqual(beforeNullSourceScopeRecovery);
    } finally {
      setSystemTime();
    }

    completed = true;
  } finally {
    if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
    else
      process.stderr.write(`Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture: ${root}\n`);
  }
};

const inspectCompletedReadonlyOwner = async (sourceProject: boolean, reviewGap = false) => {
  let root: string | undefined;
  let completed = false;
  let pendingIssue = false;

  try {
    const fixture = await createInitialSourceWorkFixture({
      onRoot: (value) => (root = value),
      sourceProject,
      configure: (config) => {
        const task = config.workflows.task_execution;
        assert.ok(task);

        const configured = {
          ...config,
          workflows: {
            ...config.workflows,
            task_execution: {
              ...task,
              stages: task.stages.map((stage) =>
                stage.id === 'synthesize_task'
                  ? { ...stage, context_source_ids: ['runtime-development-lifecycle'] }
                  : stage,
              ),
            },
          },
        };

        if (!sourceProject && root) {
          const schema = readFileSync(path.join(packageRoot, 'schemas/runtime-initialization.v1.schema.json'));
          const initializationPath = path.join(root, '.agent', 'runtime-initialization.v1.json');

          const initialization: RuntimeInitializationReceipt = {
            schema: 'RuntimeInitialization/v1',
            version: 1,
            provenance: 'generated',
            repository_id: configured.repository.repository_id,
            project_ids: configured.projects.map((project) => project.project_id).sort(),
            integrations_digest: canonicalJsonDigest(configured.integrations),
            workspace_id: deriveWorkspaceId(configured.repository.repository_id, root),
            workspace_binding_status: 'pending',
            bundle: configured.runtime.bundle,
            config_digest: runtimeConfigDigest(configured),
            schema_sha256: createHash('sha256').update(schema).digest('hex'),
            templates: fixtureInitializationTemplates(root, packageRoot),
            created_at: new Date().toISOString(),
          };

          mkdirSync(path.dirname(initializationPath), { recursive: true });
          writeFileSync(initializationPath, record(initialization), { flag: 'wx' });
        }

        return configured;
      },
    });

    const f = fixture;
    await withWorkspaceDatabaseCloseAsync(
      f,
      async () => {
        assert.ok(f.store && f.ledger && f.bridge);
        const input = admittedInput(f);

        if (!sourceProject) await bindRuntimeInitialization(f.root, f.store);
        const args = initialSourceRunArguments(f);
        const originalHistory = parseTestRunPayload(await runSuccessfully(args));
        expect(historicalConfiguredContexts(requireNextActions(originalHistory))).toHaveLength(1);
        const beforeIssue = f.ledger.resume(f.identity.work_id, 1);
        assert.ok(beforeIssue);
        expect(beforeIssue.state.items.map((item) => item.request.stage_id)).toEqual(['synthesize_task']);

        pendingIssue = true;

        const issued = parseTestRunPayload(
          await runSuccessfully([...args, ...expectedVersionArgs(beforeIssue.version), '--issue-wave', 'true']),
        );

        expect(issued.status).toBe('wave_issued');
        const actions = requireIssuedActions(issued);
        expect(actions).toHaveLength(1);
        const action = actions[0]!;
        assert.ok(isStringValue(action.issue_id));
        expect(action.request.stage_id).toBe('synthesize_task');

        const stage = f.config.workflows.task_execution?.stages.find((entry) => entry.id === action.request.stage_id);

        assert.ok(stage);
        expect(stage.produces).not.toContain('ResearchResult/v1');
        expect(stage.produces).not.toContain('ResearchSynthesis/v1');
        const summary = 'Controlled readonly task synthesis; no external dispatch';

        const report: SessionBridgeObservation = {
          schema: 'VidaSessionObservation/v1',
          action_id: action.request.action_id,
          issue_id: action.issue_id,
          agent_id: 'fixture:readonly-synthesizer',
          tool_call_ref: 'fixture:readonly-synthesis',
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: ['local://fixture/readonly-synthesis'],
        };

        const reportPath = path.join(f.root, 'readonly-synthesis-report.json');
        writeFileSync(reportPath, JSON.stringify(report), { flag: 'wx' });

        const reported = parseTestRunPayload(
          await runSuccessfully([
            ...args,
            ...expectedVersionArgs(requireStateVersion(issued.state_version)),
            '--report',
            reportPath,
          ]),
        );

        expect(reported.resume_status).toBe('ready');
        pendingIssue = false;

        if (!sourceProject) {
          const frontierJournal = f.ledger.resume(f.identity.work_id, 1);
          assert.ok(frontierJournal);

          const issuedFrontier = parseTestRunPayload(
            await runSuccessfully([...args, ...expectedVersionArgs(frontierJournal.version), '--issue-wave', 'true']),
          );

          expect(issuedFrontier.status).toBe('wave_issued');
          const frontierActions = requireIssuedActions(issuedFrontier);
          expect(frontierActions.length).toBeGreaterThan(0);
          let frontierVersion = requireStateVersion(issuedFrontier.state_version);
          const frontierReportPath = path.join(f.root, 'readonly-frontier-report.json');
          const expiredAt = expiredOwnerTime(f);

          try {
            for (const [index, item] of frontierActions.entries()) {
              assert.ok(isStringValue(item.issue_id));
              const work = requireFixtureWorkState(f.store, f.identity);

              const preparationKind = item.action.role === 'source-planner' ? 'source_plan' : 'implementation_policy';

              const mechanic = preparationKind === 'source_plan' ? 'scope_acceptance_trace' : 'root_cause_owner';
              const evidenceRef = preparationKind === 'source_plan' ? 'source-plan.md' : 'security-review.md';
              const agentId = `fixture:${item.action.role}`;

              const summary = JSON.stringify({
                schema: 'LifecyclePreparationObservation/v1',
                record_id: `fixture:preparation-gap-${index}`,
                kind: preparationKind,
                work_id: f.identity.work_id,
                attempt: 1,
                source_revision: work.binding.work_source_revision,
                scope_id: work.binding.scope_id,
                config_digest: work.binding.config_digest,
                ac_ids: work.binding.ac_ids,
                observed_at: new Date().toISOString(),
                observer_id: agentId,
                status: 'gap',
                evidence_refs: [evidenceRef],
                observations: [
                  {
                    mechanic,
                    actual: 'The available evidence leaves preparation as a GAP.',
                    evidence_ref: evidenceRef,
                  },
                ],
                gaps: ['Preparation remains a GAP.'],
              });

              const frontierObservation: SessionBridgeObservation = {
                schema: 'VidaSessionObservation/v1',
                action_id: item.request.action_id,
                issue_id: item.issue_id,
                agent_id: agentId,
                tool_call_ref: `fixture:readonly-frontier-call-${index}`,
                status: 'reported_complete',
                summary,
                output_digest: canonicalJsonDigest(summary),
                evidence_refs: [evidenceRef],
              };

              writeFileSync(frontierReportPath, JSON.stringify(frontierObservation), {
                flag: index === 0 ? 'wx' : 'w',
              });
              const reportArgs = [...args, ...expectedVersionArgs(frontierVersion), '--report', frontierReportPath];

              if (index === frontierActions.length - 1) {
                if (reviewGap) {
                  const result = requireRecord(await runSuccessfully(reportArgs), 'prewriter gap');
                  expect(result.resume_status).toBe('blocked');
                  expect(result.next_actions).toEqual([]);
                  expect(result.preparation_gaps).toEqual(
                    frontierActions.map(({ request }) => ({
                      action_id: request.action_id,
                      role: request.role,
                      gaps: ['Preparation remains a GAP.'],
                    })),
                  );
                  const next = f.ledger.resume(f.identity.work_id, 1);
                  expect(next?.state.items.every((item) => item.issue_id === null)).toBe(true);

                  return;
                }

                let resumeFailure: unknown;
                const originalOpen = MastraSessionBridge.open.bind(MastraSessionBridge);

                const openSpy = spyOn(MastraSessionBridge, 'open').mockImplementation(async (...openArgs) => {
                  const opened = await originalOpen(...openArgs);
                  const originalResume = opened.resume.bind(opened);
                  opened.resume = async (...resumeArgs) => {
                    setSystemTime(new Date(expiredAt));

                    try {
                      return await originalResume(...resumeArgs);
                    } catch (error) {
                      resumeFailure = error;
                      throw error;
                    }
                  };

                  return opened;
                });

                try {
                  const recovered = parseTestRunPayload(await runSuccessfully(reportArgs));
                  expect(resumeFailure).toMatchObject({
                    code: 'GAP-HOST-STATE-001',
                    message: 'session producer owner claim/FIFO/expiry differs',
                  });
                  expect(recovered.status).toBe('report_retrieved');
                  expect(recovered.resume_status).toBe('ready_to_resume');
                  expect(recovered.issued_actions).toEqual([]);
                  expect(recovered.recorded_observation).toEqual(frontierObservation);
                  expect(recovered.state_version).toEqual(f.ledger.resume(f.identity.work_id, 1)?.version);
                } finally {
                  openSpy.mockRestore();
                }
              } else {
                const result = parseTestRunPayload(await runSuccessfully(reportArgs));
                frontierVersion = requireStateVersion(result.state_version);
              }
            }
          } finally {
            setSystemTime();
          }

          const reportedFrontier = f.ledger.resume(f.identity.work_id, 1);
          assert.ok(reportedFrontier);
          expect(reportedFrontier.state.items.map((item) => item.observation?.status)).toEqual(
            frontierActions.map(() => 'reported_complete'),
          );
          expect(reportedFrontier.state.items.map((item) => item.request.action_id).sort()).toEqual(
            frontierActions.map((item) => item.request.action_id).sort(),
          );
          expect(reportedFrontier.state.items.every((item) => item.issue_id !== null)).toBe(true);
          expect(new Set(reportedFrontier.state.items.map((item) => item.issue_id)).size).toBe(frontierActions.length);
          expect(
            reportedFrontier.state.items.map((item) => {
              assert.ok(item.observation);

              return requireRecord(JSON.parse(item.observation.summary), 'Preparation observation').status;
            }),
          ).toEqual(frontierActions.map(() => 'gap'));
          const suspendedFrontier = await f.bridge.snapshot();
          assert.ok(suspendedFrontier);
          expect(suspendedFrontier.status).toBe('suspended');
          expect(suspendedFrontier.step_id).toBe(reportedFrontier.state.step_id);
          expect(suspendedFrontier.requests.map((item) => item.action_id)).toEqual(
            frontierActions.map((item) => item.request.action_id),
          );
        }

        const databaseRelative = path
          .relative(f.root, sessionHandoffDatabasePath(f.root, f.config))
          .split(path.sep)
          .join('/');

        const workspaceId = deriveWorkspaceId(f.config.repository.repository_id, f.root);
        const inspectHost = () => inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId);
        const before = inspectHost();
        expect(before.work).toHaveLength(1);
        expect(before.journals).toHaveLength(1);
        const selected = before.work[0]!;
        const journal = before.journals[0]!;
        const observed = journal.state.completed.flatMap((wave) => wave.items);
        expect(observed).toHaveLength(1);
        expect(observed[0]!.issue_id).toBe(action.issue_id);
        expect(observed[0]!.observation).toEqual(report);
        expect(observed[0]!.host_reservation).toBeUndefined();
        expect(observed[0]!.research_activation).toBeUndefined();
        expect(observed[0]!.research_normalization).toBeUndefined();
        expect(selected.state.execution.assignment_attempts).toEqual([]);
        expect(journal.state.items.length).toBeGreaterThan(0);
        expect(
          journal.state.items.every(
            (item) =>
              item.host_reservation === undefined &&
              item.research_activation === undefined &&
              item.research_normalization === undefined,
          ),
        ).toBe(true);

        if (sourceProject)
          expect(journal.state.items.every((item) => item.issue_id === null && item.observation === null)).toBe(true);
        else
          expect(
            journal.state.items.every(
              (item) => item.issue_id !== null && item.observation?.status === 'reported_complete',
            ),
          ).toBe(true);
        const engineBefore = await f.bridge.snapshot();
        assert.ok(engineBefore);
        expect(engineBefore.status).toBe('suspended');
        expect(engineBefore.step_id).toBe(journal.state.step_id);
        expect(engineBefore.requests).toEqual(journal.state.items.map((item) => item.request));
        assert.ok(before.ledger_version);

        const request = {
          schema: 'CompletedReadonlyReleaseRequest/v1',
          workspace_id: workspaceId,
          identity: selected.identity,
          attempt: journal.attempt,
          expectedWork: selected.version,
          expectedLedger: before.ledger_version,
          expectedJournal: journal.version,
          nativeSessionHandle: input.nativeSessionHandle,
          userRequestPointer: 'fixture:completed-readonly-inspect',
          requestIntent: 'linked_correction',
        };

        const requestPath = path.join(f.root, 'readonly-release-request.json');
        const requestBytes = Buffer.from(JSON.stringify(request));
        writeFileSync(requestPath, requestBytes, { flag: 'wx' });

        const modeArgs = (mode: string) => readonlyReleaseArgs(f.root, 'readonly-release-request.json', mode);
        const inspectArgs = modeArgs('inspect');

        if (!sourceProject) {
          const db = f.database;
          assert.ok(db);
          assert.equal(db.query('SELECT 1 FROM agent_host_final_assurance LIMIT 1').get(), null);
          db.exec('DROP TABLE agent_host_final_assurance');
          await assert.rejects(run(inspectArgs), {
            message: 'read-only Host inspection requires the existing current schema',
          });
          const tables = db.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?");
          expect(tables.get('agent_host_final_assurance')).toBeNull();
          expect(inspectHost()).toEqual(before);
          expect(await f.bridge.snapshot()).toEqual(engineBefore);
          expect(readFileSync(requestPath)).toEqual(requestBytes);
          expect(existsSync(path.join(f.root, 'readonly-release-plan-' + selected.identity.work_id + '.json'))).toBe(
            false,
          );

          initializeHostDatabaseSchema(db);
          expect(inspectHost()).toEqual(before);
        }

        const result = requireRecord(await runSuccessfully(inspectArgs), 'Readonly release inspection');
        expect(result.status).toBe('readonly_release_inspected');
        expect(result.rights_granted).toBe(false);
        assert.ok(isStringValue(result.plan_ref));
        expect(existsSync(path.join(f.root, result.plan_ref))).toBe(false);
        expect(readFileSync(requestPath)).toEqual(requestBytes);
        expect(inspectHost()).toEqual(before);
        expect(await f.bridge.snapshot()).toEqual(engineBefore);

        if (!sourceProject) {
          const nextWorkBytes = Buffer.from(JSON.stringify({ ...request, requestIntent: 'next_work' }));

          try {
            writeFileSync(requestPath, nextWorkBytes);
            const nextWork = requireRecord(await runSuccessfully(inspectArgs), 'Next-work readonly inspection');
            expect(nextWork.status).toBe('readonly_release_inspected');
            expect(nextWork.rights_granted).toBe(false);
            assert.ok(isStringValue(nextWork.plan_ref));
            expect(existsSync(path.join(f.root, nextWork.plan_ref))).toBe(false);
            expect(readFileSync(requestPath)).toEqual(nextWorkBytes);
            expect(inspectHost()).toEqual(before);
            expect(await f.bridge.snapshot()).toEqual(engineBefore);
          } finally {
            writeFileSync(requestPath, requestBytes);
          }

          expect(readFileSync(requestPath)).toEqual(requestBytes);
        }

        const historicalRequestPath = path.join(f.root, 'historical-readonly-request.json');
        const historyPath = path.join(f.root, 'original-readonly-history.json');
        const baselinePath = path.join(f.root, 'original-readonly-config.yaml');
        writeFileSync(
          historicalRequestPath,
          JSON.stringify({
            schema: 'HistoricalOwnerReleaseRequest/v1',
            identity: selected.identity,
            attempt: journal.attempt,
            userRequestPointer: 'fixture:historical-readonly-context-binding',
            requestIntent: 'next_work',
            predicate: 'completed_readonly',
          }),
          { flag: 'wx' },
        );
        const historyBytes = Buffer.from(JSON.stringify(originalHistory));
        writeFileSync(historyPath, historyBytes, { flag: 'wx' });
        writeFileSync(baselinePath, readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')), {
          flag: 'wx',
        });

        const historicalArgs = [
          '--release-historical-owner',
          'true',
          '--mode',
          'inspect',
          '--project-root',
          f.root,
          '--native-session-handle',
          input.nativeSessionHandle,
          '--baseline-config',
          'original-readonly-config.yaml',
          '--request',
          'historical-readonly-request.json',
          '--context-history',
          'original-readonly-history.json',
        ];

        const preservedPaths = [
          historicalRequestPath,
          baselinePath,
          requestPath,
          path.join(f.root, 'agent-runtime.config.v1.yaml'),
          path.join(f.root, '.agent/runtime-initialization.v1.json'),
          path.join(f.root, f.scopePath),
          path.join(f.root, f.acceptancePath),
          path.join(f.root, f.sourceAuthorizationPath),
          path.join(f.root, f.intakePath),
          path.join(f.root, f.rawIntakePath),
        ];

        const preservedBytes = preservedPaths.map((file) => readFileSync(file));

        const assertHistoricalInputsUnchanged = () => {
          expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
          assert.deepEqual(snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), f.documents), f.originalSource);
        };

        if (sourceProject) {
          const historical = requireRecord(await runSuccessfully(historicalArgs), 'Historical owner inspection');
          expect(historical.status).toBe('historical_owner_release_inspected');
          expect(historical.rights_granted).toBe(false);
          expect(historical.runtime_acceptance).toBe(false);
          expect(historical.caller_identity_authenticated).toBe(false);
          expect(historical.caller_authorization_required).toBe(true);
          const historicalRequest = requireRecord(historical.request, 'Historical owner request');
          expect(historicalRequest.identity).toEqual(selected.identity);
          const inspection = requireRecord(historicalRequest.inspection, 'Historical owner binding');
          expect(inspection.expectedWork).toEqual(selected.version);
          expect(inspection.expectedLedger).toEqual(before.ledger_version);
          expect(inspection.expectedJournal).toEqual(journal.version);
          expect(inspection.nativeSessionHandle).toBe(input.nativeSessionHandle);
          expect(inspection.current_config_binding).toBe(runtimeConfigDigest(f.config));
        } else {
          await assert.rejects(run(historicalArgs), {
            message: 'vida runtime-config rebind: historical baseline is not the local accepted Source configuration',
          });
        }

        expect(inspectHost()).toEqual(before);
        expect(await f.bridge.snapshot()).toEqual(engineBefore);
        assertHistoricalInputsUnchanged();
        expect(readFileSync(historyPath)).toEqual(historyBytes);
        const foreignHistory = structuredClone(originalHistory);
        const foreignContexts = historicalConfiguredContexts(requireNextActions(foreignHistory));
        assert.ok(foreignContexts[0]);
        foreignContexts[0].digest = 'f'.repeat(64);
        expect(foreignContexts[0].digest).not.toBe(
          historicalConfiguredContexts(requireNextActions(originalHistory))[0]?.digest,
        );

        try {
          const foreignHistoryBytes = Buffer.from(JSON.stringify(foreignHistory));
          writeFileSync(historyPath, foreignHistoryBytes);
          await assert.rejects(run(historicalArgs), { message: 'Historical context history action differs' });
          expect(inspectHost()).toEqual(before);
          expect(await f.bridge.snapshot()).toEqual(engineBefore);
          assertHistoricalInputsUnchanged();
          expect(readFileSync(historyPath)).toEqual(foreignHistoryBytes);
        } finally {
          writeFileSync(historyPath, historyBytes);
        }

        expect(readFileSync(historyPath)).toEqual(historyBytes);
        expect(existsSync(path.join(f.root, result.plan_ref))).toBe(false);

        try {
          for (const field of ['expectedWork', 'expectedLedger'] as const) {
            writeFileSync(
              requestPath,
              JSON.stringify({
                ...request,
                [field]: { ...request[field], revision: request[field].revision + 1 },
              }),
            );
            await assert.rejects(run(inspectArgs), { message: 'Readonly release work/ledger CAS differs' });
            expect(inspectHost()).toEqual(before);
            expect(await f.bridge.snapshot()).toEqual(engineBefore);
            expect(existsSync(path.join(f.root, result.plan_ref))).toBe(false);
          }
        } finally {
          writeFileSync(requestPath, requestBytes);
        }

        expect(readFileSync(requestPath)).toEqual(requestBytes);

        if (!sourceProject) {
          const planned = requireRecord(await runSuccessfully(modeArgs('plan')), 'Readonly release plan');
          expect(planned.status).toBe('readonly_release_planned');
          expect(planned.rights_granted).toBe(false);
          expect(planned.plan_ref).toBe(result.plan_ref);
          const planBytes = readFileSync(path.join(f.root, result.plan_ref));
          const plan = requireRecord(JSON.parse(planBytes.toString('utf8')), 'Readonly release plan record');
          expect(plan).toMatchObject({
            schema: 'CompletedReadonlyReleasePlan/v1',
            request_digest: canonicalJsonDigest(request),
            request,
            rights_granted: false,
            canonical_acceptance: false,
          });
          expect(inspectHost()).toEqual(before);
          expect(await f.bridge.snapshot()).toEqual(engineBefore);

          const ownerBeforeRelease = f.store.readHostStateSnapshot(f.identity);
          assert.ok(ownerBeforeRelease.work && ownerBeforeRelease.ledger);
          const lease = ownerBeforeRelease.work.lease;
          assert.ok(lease);

          const releaseResult = requireRecord(
            await runSuccessfully(modeArgs('apply')),
            'Readonly release apply result',
          );

          expect(releaseResult).toMatchObject({
            status: 'completed_readonly_owner_released',
            rights_granted: false,
            canonical_acceptance: false,
            runtime_acceptance: false,
          });
          const ownerAfterRelease = f.store.readHostStateSnapshot(f.identity);
          assert.ok(ownerAfterRelease.work && ownerAfterRelease.ledger);
          expect(ownerAfterRelease.work).toEqual({
            ...ownerBeforeRelease.work,
            revision: ownerBeforeRelease.work.revision + 1,
            lease: null,
            execution: { ...ownerBeforeRelease.work.execution, status: 'suspended' },
            lifecycle: {
              ...ownerBeforeRelease.work.lifecycle,
              revision: ownerBeforeRelease.work.revision + 1,
              next_action: 'Attributable correction may acquire a fresh fence; Runtime acceptance remains pending.',
            },
          });
          expect(ownerAfterRelease.work.lifecycle.phase).toBe(ownerBeforeRelease.work.lifecycle.phase);
          expect(ownerAfterRelease.work.lifecycle.assurance).toEqual(ownerBeforeRelease.work.lifecycle.assurance);
          expect(ownerAfterRelease.work.execution.assignment_attempts).toEqual(
            ownerBeforeRelease.work.execution.assignment_attempts,
          );

          const ledgerBeforeRelease = ownerBeforeRelease.ledger,
            ledgerAfterRelease = ownerAfterRelease.ledger,
            releaseOperations = ledgerAfterRelease.operations.slice(ledgerBeforeRelease.operations.length),
            releasedTicketIds = new Set(releaseOperations.map((operation) => operation.ticket_id));

          const activeLeaseClaims = ledgerBeforeRelease.claims.filter(
            (claim) => claim.ticket_id === lease.ticket_id && claim.status === 'active',
          );

          expect(activeLeaseClaims).toHaveLength(1);
          expect(ledgerAfterRelease.revision).toBe(ledgerBeforeRelease.revision + 1);
          expect(ledgerAfterRelease.tickets).toHaveLength(ledgerBeforeRelease.tickets.length);
          expect(ledgerAfterRelease.claims).toHaveLength(ledgerBeforeRelease.claims.length);
          expect(ledgerAfterRelease.operations.slice(0, ledgerBeforeRelease.operations.length)).toEqual([
            ...ledgerBeforeRelease.operations,
          ]);
          expect(releasedTicketIds.has(lease.ticket_id)).toBe(true);
          expect(new Set(releaseOperations.map((operation) => operation.ticket_id)).size).toBe(
            releaseOperations.length,
          );

          for (const operation of releaseOperations) {
            const priorTicket = ledgerBeforeRelease.tickets.find((item) => item.ticket_id === operation.ticket_id);
            assert.ok(priorTicket);
            expect(operation).toMatchObject({
              kind: 'release',
              ticket_id: priorTicket.ticket_id,
              work_id: priorTicket.work_id,
              thread_id: priorTicket.thread_id,
              source_revision: priorTicket.source_revision,
              resources: priorTicket.exclusive_resources,
              from_ledger_revision: ledgerBeforeRelease.revision,
              to_ledger_revision: ledgerBeforeRelease.revision + 1,
              decided_by: input.nativeSessionHandle,
              decision_pointer: request.userRequestPointer,
            });
          }

          for (const previousTicket of ledgerBeforeRelease.tickets) {
            const currentTicket = ledgerAfterRelease.tickets.find(
              (item) => item.ticket_id === previousTicket.ticket_id,
            );

            assert.ok(currentTicket);

            if (releasedTicketIds.has(previousTicket.ticket_id))
              expect(currentTicket).toEqual({
                ...previousTicket,
                status: 'released',
                active_resources: [],
                blocked_resources: [],
                expires_at: null,
              });
            else expect(currentTicket).toEqual(previousTicket);
          }

          for (const [index, previousClaim] of ledgerBeforeRelease.claims.entries()) {
            const currentClaim = ledgerAfterRelease.claims[index];
            assert.ok(currentClaim);

            if (previousClaim.ticket_id === lease.ticket_id && previousClaim.status === 'active') {
              expect(currentClaim.status).toBe('released');

              const restoredClaim: typeof previousClaim = {
                ...currentClaim,
                status: previousClaim.status,
                renewed_at: previousClaim.renewed_at,
              };

              expect(restoredClaim).toEqual(previousClaim);
            } else expect(currentClaim).toEqual(previousClaim);
          }

          const restoredLedger: typeof ledgerBeforeRelease = {
            ...ledgerAfterRelease,
            revision: ledgerBeforeRelease.revision,
            tickets: ledgerAfterRelease.tickets.map((ticket) => {
              if (!releasedTicketIds.has(ticket.ticket_id)) return ticket;
              const previous = ledgerBeforeRelease.tickets.find((entry) => entry.ticket_id === ticket.ticket_id);
              assert.ok(previous);

              return previous;
            }),
            claims: ledgerAfterRelease.claims.map((claim, index) => {
              const previous = ledgerBeforeRelease.claims[index];
              assert.ok(previous);

              return previous.ticket_id === lease.ticket_id && previous.status === 'active'
                ? { ...claim, status: previous.status, renewed_at: previous.renewed_at }
                : claim;
            }),
            operations: ledgerBeforeRelease.operations,
          };

          expect(restoredLedger).toEqual(ledgerBeforeRelease);
          const afterRelease = inspectHost();
          expect(afterRelease.work[0]!.state).toEqual(ownerAfterRelease.work);
          expect(afterRelease.journals).toEqual(before.journals);
          expect(afterRelease.ledger_version?.revision).toBe(before.ledger_version!.revision + 1);
          expect(await f.bridge.snapshot()).toEqual(engineBefore);
          expect(readFileSync(path.join(f.root, result.plan_ref))).toEqual(planBytes);
          expect(readFileSync(requestPath)).toEqual(requestBytes);
          expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
          assertHistoricalInputsUnchanged();

          let previousRelease = releaseResult;

          for (const label of ['Readonly release resume result', 'Readonly release idempotent retry result']) {
            const resumed = requireRecord(await runSuccessfully(modeArgs('resume')), label);
            expect(resumed).toEqual(previousRelease);
            expect(f.store.readHostStateSnapshot(f.identity)).toEqual(ownerAfterRelease);
            expect(inspectHost()).toEqual(afterRelease);
            expect(await f.bridge.snapshot()).toEqual(engineBefore);
            expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
            previousRelease = resumed;
          }

          assertHistoricalInputsUnchanged();
        }
      },
      (owner) => owner.close(),
      'Readonly inspection operation and fixture close failed',
    );
    completed = true;
  } finally {
    if (root && completed && !pendingIssue) rmSync(root, { recursive: true, force: true });
    else if (root) process.stderr.write(`Retained readonly release inspection fixture: ${root}\n`);
  }
};

const checkReadonlyOwner = async () => {
  await inspectCompletedReadonlyOwner(false);
  await inspectCompletedReadonlyOwner(false, true);
};

const checkProjectOwner = () => inspectCompletedReadonlyOwner(true);

export { checkAttemptBinding, checkReadonlyOwner, checkProjectOwner };
