import { attachIssuedPrewriter } from './binding-case-prewriter.ts';
import { installLedgerRolloverSchemaOnCopy, ledgerDrainActive } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { writeFixtureLedger } from './ledger-rollover-fixture.ts';
import { expect } from 'bun:test';
import { createFailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import { withInitialSourceCleanup } from './initial-source-work-fixture.ts';
import {
  prepareLifecycleForCorrection,
  correctiveAssignmentAuthorizationSchema,
} from '../../src/orchestration/final-assurance.ts';
import { createHash, randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inspectHostWorkspaceDatabase } from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { structuredJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  failedFinalHostCaseTimeoutMs,
  firstOf,
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  requiredValue,
  completeDeadlineFixtureClose,
} from './host-state-test-shared.ts';
import { replaceSessionLedgerRow } from './session-ledger-readers.ts';
import { staleHostVersion, withHostProbeCleanup, type HostPayload, workRowWriter } from './host-case-source.ts';

const correctiveAuthorization = async () => {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  const f = await createFailedFinalCorrectionFixture('failed', { noEffectRetry: 'next-writer' });
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    if (performance.now() >= deadline)
      throw new Error('Host failed-final fixture preparation exceeded the case deadline.');

    const prepared = prepareLifecycleForCorrection({
      root: f.root,
      config: f.config,
      store: f.store,
      identity: f.identity,
      journal: f.journal,
      preparationPath: f.preparationPath,
    });

    const before = f.store.readHostStateSnapshot(f.identity);
    const journal = f.store.readWorkSessionJournal(f.identity);

    if (
      !prepared.workVersion ||
      !prepared.ledgerVersion ||
      !before.work?.execution.run_id ||
      !before.work.lease ||
      !journal
    )
      throw new Error('Prepared corrective Host fixture is incomplete.');

    const noEffectAttempts = before.work.execution.assignment_attempts.filter(
      (attempt) => attempt.status === 'no_effect',
    );

    expect(noEffectAttempts).toHaveLength(1);
    const noEffect = noEffectAttempts[0];

    if (!noEffect?.reconciliation || noEffect.result !== null || noEffect.result_digest !== null)
      throw new Error('Corrective fixture has no terminal no-effect sibling.');
    expect(noEffect.reconciliation.outcome).toBe('no_effect');
    expect(noEffect.reconciliation.retry_lease).toEqual({
      ticket_id: noEffect.lease.ticket_id,
      thread_id: noEffect.lease.thread_id,
      generation: noEffect.lease.generation + 1,
    });
    const noEffectDecisionRef = noEffect.reconciliation.decision;
    const noEffectProviderEvidence = noEffect.reconciliation.provider_evidence;

    if (!noEffectDecisionRef || !noEffectProviderEvidence)
      throw new Error('No-effect reconciliation lost its operational evidence references.');
    expect(before.work.contracts.decisions).toContainEqual(noEffectDecisionRef);
    const noEffectDecisionBytes = readFileSync(path.join(f.root, noEffectDecisionRef.path));
    const noEffectDecision = parseJsonRecord(noEffectDecisionBytes.toString('utf8'));
    expect(createHash('sha256').update(noEffectDecisionBytes).digest('hex')).toBe(noEffectDecisionRef.sha256);
    expect(noEffectDecision.provider_evidence).toEqual(structuredJsonValue(noEffectProviderEvidence));
    expect(
      createHash('sha256')
        .update(readFileSync(path.join(f.root, noEffectProviderEvidence.path)))
        .digest('hex'),
    ).toBe(noEffectProviderEvidence.sha256);
    const journalItems = [...journal.state.items, ...journal.state.completed.flatMap((wave) => wave.items)];

    if (!isStringValue(noEffectDecision.action_id)) throw new Error('No-effect decision action identity is malformed.');

    const retriedSibling = requiredValue(
      journalItems.find((item) => item.request.action_id === noEffectDecision.action_id),
      'completed no-effect retry Journal item',
    );

    expect(retriedSibling.issue_id).not.toBeNull();
    expect(retriedSibling.observation?.status).toBe('reported_complete');
    expect(retriedSibling.host_reservation).toBeUndefined();

    const originalWriter = requiredValue(
      journalItems.find(
        (item) => item.request.stage_id === 'develop_task' && item.observation?.status === 'reported_complete',
      ),
      'original completed writer Journal item',
    );

    expect(originalWriter.host_reservation).toBeDefined();
    expect(originalWriter.observation?.host_attempt_id).toBe(
      originalWriter.host_reservation?.receipt.attempt.attempt_id,
    );

    const originalWriterAttempt = requiredValue(
      before.work.execution.assignment_attempts.find(
        (attempt) => attempt.attempt_id === originalWriter.host_reservation?.receipt.attempt.attempt_id,
      ),
      'completed different-slot writer attempt',
    );

    expect(originalWriterAttempt.status).toBe('completed');
    expect(originalWriterAttempt.previous_attempt_id).toBeNull();
    expect(originalWriterAttempt.stage_id).not.toBe(noEffect.stage_id);
    expect(originalWriterAttempt.lease).toEqual(
      requiredValue(noEffect.reconciliation.retry_lease, 'next-slot retry lease'),
    );

    const request = {
      identity: f.identity,
      attempt: 1,
      expectedWork: prepared.workVersion,
      expectedLedger: prepared.ledgerVersion,
      expectedJournal: journal.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:host-corrective-owner',
      config: f.config,
    };

    expect(request.stageIds).not.toContain(noEffect.stage_id);

    const lookup = {
      identity: f.identity,
      attempt: request.attempt,
      journal: request.expectedJournal,
      stageIds: request.stageIds,
      userInstructionRef: request.userInstructionRef,
    };

    expect(f.store.retrieveCorrectiveAuthorization(lookup)).toBeNull();

    if (f.config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');

    const denied: readonly [Partial<typeof request>, string][] = [
      [{ userInstructionRef: ' ' }, 'attributable corrective authorization missing'],
      [{ expectedWork: staleHostVersion(request.expectedWork) }, 'state compare-and-swap conflict'],
      [{ expectedLedger: staleHostVersion(request.expectedLedger) }, 'state compare-and-swap conflict'],
      [{ expectedJournal: staleHostVersion(request.expectedJournal) }, 'corrective journal CAS conflict'],
      [{ stageIds: [] }, 'corrective stage selection differs'],
      [{ stageIds: ['develop_task', 'validate_focused', 'validate_focused'] }, 'corrective stage selection differs'],
      [{ stageIds: ['develop_task', 'validate_focused', 'foreign-stage'] }, 'corrective stage selection differs'],
      [
        {
          config: {
            ...f.config,
            repository: { ...f.config.repository, repository_id: f.config.repository.repository_id + '-foreign' },
          },
        },
        'corrective workflow configuration differs',
      ],
    ];

    const authorityPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json');
    const persistedBefore = readFixtureHostRows(f.database);

    for (const [change, message] of denied) {
      expect(() => f.store.authorizeCorrectiveExecution({ ...request, ...change })).toThrow(message);
      const persisted = readFixtureHostRows(f.database);
      expect(persisted.host).toEqual(persistedBefore.host);
      expect(persisted.journal).toEqual(persistedBefore.journal);
      expect(existsSync(authorityPath)).toBe(false);
    }

    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);

    const recoveryTable = f.database.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_corrective_recovery'",
    );

    const recoveryRows = () =>
      recoveryTable.get()
        ? f.database.query('SELECT * FROM agent_host_corrective_recovery ORDER BY work_id,attempt,generation').all()
        : null;

    const recoveryBefore = recoveryRows();
    installLedgerRolloverSchemaOnCopy(f.database, sha256Hex(f.database.serialize()));
    const ledger = requiredValue(before.ledger, 'correction Ledger');

    const open = ledger.tickets.filter((ticket) =>
      ['active', 'queued', 'ready_for_handoff'].includes(ticket.status),
    ).length;

    const short = writeFixtureLedger(f.database, { ...ledger, revision: Number.MAX_SAFE_INTEGER - open - 2 });
    const files = () => nodeFs.readdirSync(path.dirname(authorityPath)).sort();
    const originalFiles = files();
    expect(() => f.store.authorizeCorrectiveExecution({ ...request, expectedLedger: short })).toThrow(
      /release revision capacity/,
    );
    expect(files()).toEqual(originalFiles);
    expect(ledgerDrainActive(f.database, f.store.workspaceId)).toBe(true);
    writeFixtureLedger(f.database, ledger);
    expect(() => f.store.authorizeCorrectiveExecution(request)).toThrow(/admission stopped until rollover/);
    expect(files()).toEqual(originalFiles);
    expect(readFixtureHostRows(f.database)).toEqual(persistedBefore);
    expect(recoveryRows()).toEqual(recoveryBefore);
    expect(f.store.retrieveCorrectiveAuthorization(lookup)).toBeNull();

    const resumeFixture = () =>
      f.database.query('DELETE FROM agent_host_ledger_drain WHERE workspace_id=?').run(f.store.workspaceId);

    resumeFixture();

    // One revision short across two releases, rollover, four preparation writes and the correction pair.
    const sibling = attachIssuedPrewriter(f.database, ledger);

    try {
      const expectedLedger = sibling.stage(open + 7);
      expect(() => f.store.authorizeCorrectiveExecution({ ...request, expectedLedger })).toThrow(
        /release revision capacity/,
      );
      expect(files()).toEqual(originalFiles);
      expect(ledgerDrainActive(f.database, f.store.workspaceId)).toBe(true);
    } finally {
      sibling.detach();
      resumeFixture();
    }

    expect(readFixtureHostRows(f.database)).toEqual(persistedBefore);

    f.database.exec(
      "CREATE TEMP TRIGGER deny_corrective_journal BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT, 'controlled corrective Journal failure'); END",
    );
    withHostProbeCleanup(
      () => {
        expect(() => f.store.authorizeCorrectiveExecution(request)).toThrow('controlled corrective Journal failure');
      },
      () => {
        f.database.exec('DROP TRIGGER deny_corrective_journal');
      },
    );

    expect(f.database.inTransaction).toBe(false);

    const expectUncommitted = () => {
      expect(readFixtureHostRows(f.database)).toEqual(persistedBefore);
      expect(recoveryRows()).toEqual(recoveryBefore);
      expect(f.store.retrieveCorrectiveAuthorization(lookup)).toBeNull();
    };

    expectUncommitted();
    const artifactBase = authorityPath.slice(0, -'-authorization.json'.length);

    const retainedArtifacts = ['authorization', 'recovery', 'feedback'].map((kind) => {
      const file = artifactBase + '-' + kind + '.json';

      return { file, bytes: readFileSync(file) };
    });

    const proposedBytes = firstOf(retainedArtifacts, 'retained corrective authorization').bytes;
    const proposedParsed: unknown = JSON.parse(proposedBytes.toString('utf8'));
    const proposed = correctiveAssignmentAuthorizationSchema.parse(proposedParsed);

    const retainedRecovery = requiredValue(
      retainedArtifacts.find((artifact) => artifact.file.endsWith('-recovery.json')),
      'retained corrective recovery artifact',
    );

    writeFileSync(retainedRecovery.file, Buffer.concat([retainedRecovery.bytes, Buffer.from(' ')]));
    withHostProbeCleanup(
      () => {
        expect(() => f.store.authorizeCorrectiveExecution(request)).toThrow('corrective artifact retry differs');
        expectUncommitted();
      },
      () => {
        writeFileSync(retainedRecovery.file, retainedRecovery.bytes);
        expect(readFileSync(retainedRecovery.file)).toEqual(retainedRecovery.bytes);
      },
    );

    const stopFixture = () =>
      f.database.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(f.store.workspaceId);

    stopFixture();
    expect(() => f.store.authorizeCorrectiveExecution(request)).toThrow(/admission stopped until rollover/);
    expectUncommitted();

    for (const artifact of retainedArtifacts) expect(readFileSync(artifact.file)).toEqual(artifact.bytes);
    resumeFixture();

    const issued = f.store.authorizeCorrectiveExecution(request);
    const after = f.store.readHostStateSnapshot(f.identity);
    const corrected = f.store.readWorkSessionJournal(f.identity);

    if (!after.work?.lease || !after.workVersion || !after.ledgerVersion || !corrected)
      throw new Error('Corrective authorization lost its persisted state.');
    expect(after.work.lifecycle.phase).toBe('EXECUTE');
    expect(after.work.lifecycle.assurance.correction_count).toBe(1);
    expect(after.work.lease).toEqual(before.work.lease);
    expect(after.work.execution.assignment_attempts).toEqual(before.work.execution.assignment_attempts);
    expect(corrected.state.corrective_execution).toEqual(issued);
    expect(corrected.state.items).toEqual([]);
    expect(corrected.state.completed).toEqual([]);
    expect(corrected.state.run_id).toBe(issued.engine_run_id);
    expect(issued.engine_run_id).toBe(proposed.engine_run_id);

    const expectRetainedArtifacts = () => {
      for (const artifact of retainedArtifacts) expect(readFileSync(artifact.file)).toEqual(artifact.bytes);
    };

    expectRetainedArtifacts();
    expect(issued.base_run_id).toBe(before.work.execution.run_id);
    expect(issued.stage_ids).toEqual(request.stageIds);
    const authorityBytes = readFileSync(authorityPath);

    const authorityParsed: unknown = JSON.parse(authorityBytes.toString('utf8'));
    const authority = correctiveAssignmentAuthorizationSchema.parse(authorityParsed);

    expect(authority.user_instruction_ref).toBe(request.userInstructionRef);
    expect(authority.issued_at).toBe(proposed.issued_at);
    expect(authority.stage_ids).toEqual(request.stageIds);
    expect(authority.allowed_paths).toEqual([...before.work.lifecycle.scope.allowed_paths]);
    expect(authority.failed_action_ids).toEqual(
      [...journal.state.completed.flatMap((wave) => wave.items), ...journal.state.items].flatMap((item) =>
        item.observation?.status === 'reported_failed' ? [item.request.action_id] : [],
      ),
    );
    expect(createHash('sha256').update(authorityBytes).digest('hex')).toBe(issued.authorization.sha256);
    expect(f.store.retrieveCorrectiveAuthorization(lookup)).toEqual(issued);
    const authorizedRows = readFixtureHostRows(f.database);
    stopFixture();
    expect(f.store.retrieveCorrectiveAuthorization(lookup)).toEqual(issued);
    expect(readFixtureHostRows(f.database)).toEqual(authorizedRows);
    resumeFixture();

    const inspectWorkspace = () =>
      inspectHostWorkspaceDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.store.workspaceId);

    const observed = inspectWorkspace();
    expect(firstOf(observed.journals, 'authorized corrective Journal inspection').state).toEqual(corrected.state);
    expect(readFixtureHostRows(f.database)).toEqual(authorizedRows);

    expectRetainedArtifacts();

    const authorizedJournal = requiredValue(
      authorizedRows.journal.find((row) => row.work_id === f.identity.work_id && row.attempt === 1),
      'authorized corrective Journal preimage',
    );

    const writeJournal = (next: HostPayload, expectedDigest: string) => {
      expect(
        replaceSessionLedgerRow(
          f.database,
          next.payload,
          next.digest,
          f.store.workspaceId,
          f.identity.work_id,
          authorizedJournal.revision,
          expectedDigest,
        ).changes,
      ).toBe(1);
    };

    const expectInspectionRefused = () => {
      const rows = readFixtureHostRows(f.database);
      expect(() => inspectWorkspace()).toThrow();
      expect(readFixtureHostRows(f.database)).toEqual(rows);
    };

    type JournalRecord = ReturnType<typeof parseJsonRecord>;

    const inspectChangedJournal = (change: (state: JournalRecord) => JournalRecord) => {
      const state = change(parseJsonRecord(authorizedJournal.payload));

      const changed = { payload: canonicalJson(state), digest: canonicalJsonDigest(state) };
      writeJournal(changed, authorizedJournal.digest);
      expectInspectionRefused();
      writeJournal(authorizedJournal, changed.digest);
      expect(readFixtureHostRows(f.database)).toEqual(authorizedRows);
    };

    for (const field of ['base_run_id', 'engine_run_id'] as const) {
      inspectChangedJournal((state) => {
        const execution = requiredValue(
          isPlainRecord(state.corrective_execution) ? state.corrective_execution : undefined,
          'corrective Journal execution',
        );

        return {
          ...state,
          corrective_execution: { ...execution, [field]: field === 'base_run_id' ? 'foreign-base-run' : randomUUID() },
        };
      });
    }

    for (const change of [{ workspace_id: 'b'.repeat(64) }, { work_id: 'foreign-work' }, { attempt: 2 }]) {
      inspectChangedJournal((state) => {
        return { ...state, ...change };
      });
    }

    const inspectionAuthorizedWork = requiredValue(
      authorizedRows.host.find((row) => row.kind === 'work' && row.digest === after.workVersion?.digest),
      'authorized corrective Work preimage',
    );

    const missingConsumedAuthority = {
      ...after.work,
      lifecycle: {
        ...after.work.lifecycle,
        references: after.work.lifecycle.references.filter(
          (reference) => reference.kind !== 'correction_authorization' || reference.path !== issued.authorization.path,
        ),
      },
    };

    expect(missingConsumedAuthority.lifecycle.references.length).toBeLessThan(after.work.lifecycle.references.length);

    const missingConsumed = {
      payload: canonicalJson(missingConsumedAuthority),
      digest: canonicalJsonDigest(missingConsumedAuthority),
    };

    const rewriteWork = workRowWriter(f.database, f.store.workspaceId, inspectionAuthorizedWork);
    rewriteWork(missingConsumed, inspectionAuthorizedWork.digest);
    const missingConsumedRows = readFixtureHostRows(f.database);
    expect(() => inspectWorkspace()).toThrow('consumed Host correction authority missing');
    expect(readFixtureHostRows(f.database)).toEqual(missingConsumedRows);
    expect(readFileSync(authorityPath)).toEqual(authorityBytes);
    rewriteWork(inspectionAuthorizedWork, missingConsumed.digest);
    expect(readFixtureHostRows(f.database)).toEqual(authorizedRows);
    nodeFs.unlinkSync(authorityPath);
    expectInspectionRefused();
    expect(existsSync(authorityPath)).toBe(false);
    writeFileSync(authorityPath, authorityBytes, { flag: 'wx' });
    const changedAuthority = Buffer.concat([authorityBytes, Buffer.from(' ')]);
    writeFileSync(authorityPath, changedAuthority);
    expectInspectionRefused();
    expect(readFileSync(authorityPath)).toEqual(changedAuthority);
    writeFileSync(authorityPath, authorityBytes);
    expect(readFileSync(authorityPath)).toEqual(authorityBytes);
    expect(readFixtureHostRows(f.database)).toEqual(authorizedRows);
    const withoutExecution = parseJsonRecord(authorizedJournal.payload);
    expect(Reflect.deleteProperty(withoutExecution, 'corrective_execution')).toBe(true);

    const probePayload = canonicalJson(withoutExecution),
      probeDigest = canonicalJsonDigest(withoutExecution);

    writeJournal({ payload: probePayload, digest: probeDigest }, authorizedJournal.digest);

    withHostProbeCleanup(
      () => {
        expect(
          f.store.retrieveCorrectiveAuthorization({
            ...lookup,
            journal: { revision: authorizedJournal.revision, digest: probeDigest },
          }),
        ).toBeNull();
        expect(readFixtureHostRows(f.database)).toEqual({
          ...authorizedRows,
          journal: authorizedRows.journal.map((row) =>
            row === authorizedJournal ? { ...row, payload: probePayload, digest: probeDigest } : row,
          ),
        });
      },
      () => {
        writeJournal(authorizedJournal, probeDigest);
        expect(readFixtureHostRows(f.database)).toEqual(authorizedRows);
      },
    );

    expect(f.store.retrieveCorrectiveAuthorization(lookup)).toEqual(issued);
    expect(f.database.transaction(() => f.store.retrieveCorrectiveAuthorization(lookup)).deferred()).toEqual(issued);
    expect(corrected.version).not.toEqual(lookup.journal);
    expect(f.store.retrieveCorrectiveAuthorization({ ...lookup, journal: corrected.version })).toBeNull();
    expect(f.store.retrieveCorrectiveAuthorization({ ...lookup, attempt: 2 })).toBeNull();
    expect(
      f.store.retrieveCorrectiveAuthorization({
        ...lookup,
        identity: { ...f.identity, work_id: 'missing-corrective-work' },
      }),
    ).toBeNull();
    expect(() => f.store.retrieveCorrectiveAuthorization({ ...lookup, stageIds: ['foreign-stage'] })).toThrow(
      'corrective authorization stages differ',
    );
    expect(() =>
      f.store.retrieveCorrectiveAuthorization({ ...lookup, userInstructionRef: 'fixture:foreign-owner' }),
    ).toThrow('corrective authorization instruction differs');
    expect(f.store.assertCorrectiveExecution(f.identity, 1, issued)).toBeUndefined();
    expect(f.store.assertCorrectiveExecutionForWork(f.identity.work_id, 1, issued)).toBeUndefined();

    const correctiveProducer = f.ledger.beginSessionProducer({
      ...f.producerInput,
      phase: 'initialize',
      runId: issued.engine_run_id,
    });

    f.store.assertSessionProducerCurrent(correctiveProducer);
    f.store.settleSessionProducer(correctiveProducer, corrected.version);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(corrected);

    const producerOperation = requiredValue(
      f.database
        .query<{ payload: string }, [string, string]>(
          "SELECT payload FROM agent_host_governance WHERE workspace_id=? AND store_id='vida-session-producers' AND kind='operation' AND record_key=?",
        )
        .get(f.store.workspaceId, correctiveProducer.operation.operation_key),
      'settled corrective producer operation',
    );

    expect(parseJsonRecord(producerOperation.payload)).toMatchObject({
      status: 'applied',
      terminal_revision: 3,
      result_digest: canonicalJsonDigest({ engine: null, journal: corrected.version }),
    });
    expect(() =>
      f.store.assertCorrectiveExecution({ ...f.identity, work_id: 'missing-corrective-work' }, 1, issued),
    ).toThrow('corrective execution work unavailable');
    expect(() => f.store.assertCorrectiveExecutionForWork('missing-corrective-work', 1, issued)).toThrow(
      'corrective journal Host owner missing',
    );
    expect(() => f.store.assertCorrectiveExecution(f.identity, 2, issued)).toThrow(
      'corrective authority contract differs',
    );
    expect(() =>
      f.store.assertCorrectiveExecution(f.identity, 1, {
        ...issued,
        engine_run_id: randomUUID(),
      }),
    ).toThrow('corrective authority contract differs');
    expect(() =>
      f.store.claimWorkflowAttempt({
        identity: f.identity,
        expectedWork: after.workVersion!,
        expectedLedger: after.ledgerVersion!,
        expectedMaintenanceGeneration: after.maintenanceGeneration,
        stageId: 'foreign-stage',
        assignmentIndex: 0,
        requestDigest: 'f'.repeat(64),
        lease: after.work!.lease!,
      }),
    ).toThrow('corrective assignment authority binding differs');
    expect(() => f.store.authorizeCorrectiveExecution(request)).toThrow('state compare-and-swap conflict');
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(corrected);
    expect(readFileSync(authorityPath)).toEqual(authorityBytes);

    const archived = requiredValue(
      journal.state.completed.flatMap((wave) => wave.items).find((item) => item.observation !== null),
      'Original completed corrective archive item',
    );

    const archivedIdentity = requiredValue(archived.observation, 'Original complete archive observation');
    expect(f.store.findArchivedReportedObservation(f.identity.work_id, 1, archivedIdentity)).toEqual(archived);
    const changedReport = { ...archivedIdentity, unexpected: true };
    expect(() => f.store.findArchivedReportedObservation(f.identity.work_id, 1, changedReport)).toThrow(
      'archived terminal report retry differs',
    );
    expect(() =>
      f.store.findArchivedReportedObservation(f.identity.work_id, 1, { ...archivedIdentity, issue_id: randomUUID() }),
    ).toThrow('archived terminal report retry differs');
    expect(
      f.store.findArchivedReportedObservation(f.identity.work_id, 1, {
        ...archivedIdentity,
        action_id: '0'.repeat(64),
      }),
    ).toBeNull();
    expect(f.store.findArchivedReportedObservation(f.identity.work_id, 2, archivedIdentity)).toBeNull();
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(corrected);

    const correctiveRequest = {
      identity: f.identity,
      expectedWork: after.workVersion,
      expectedLedger: after.ledgerVersion,
      expectedMaintenanceGeneration: after.maintenanceGeneration,
      stageId: 'develop_task',
      assignmentIndex: 0,
      requestDigest: canonicalJsonDigest({ fixture: 'corrective-claim', authorization: issued.authorization }),
      lease: after.work.lease,
    };

    const authorizedWorkVersion = after.workVersion;

    const authorizedWork = requiredValue(
      authorizedRows.host.find((row) => row.kind === 'work' && row.digest === authorizedWorkVersion.digest),
      'authorized corrective Work preimage',
    );

    const authorityIndex = after.work.lifecycle.references.findIndex(
      (ref) => ref.path === issued.authorization.path && ref.sha256 === issued.authorization.sha256,
    );

    expect(authorityIndex).toBeGreaterThanOrEqual(0);

    const replaceWork = workRowWriter(f.database, f.store.workspaceId, authorizedWork);

    const authorizedRecovery = recoveryRows();

    for (const mode of ['missing-reference', 'different-generation'] as const) {
      const probeAuthorityBytes = Buffer.from(
        canonicalJson({ ...authority, correction_generation: authority.correction_generation + 1 }),
      );

      const probeWork = {
        ...after.work,
        lifecycle: {
          ...after.work.lifecycle,
          references:
            mode === 'missing-reference'
              ? after.work.lifecycle.references.filter((_, index) => index !== authorityIndex)
              : after.work.lifecycle.references.map((ref, index) =>
                  index === authorityIndex
                    ? { ...ref, sha256: createHash('sha256').update(probeAuthorityBytes).digest('hex') }
                    : ref,
                ),
        },
      };

      const changedPayload = canonicalJson(probeWork),
        changedDigest = canonicalJsonDigest(probeWork);

      replaceWork({ payload: changedPayload, digest: changedDigest }, authorizedWork.digest);

      withHostProbeCleanup(
        () => {
          if (mode === 'different-generation') writeFileSync(authorityPath, probeAuthorityBytes);
          expect(() =>
            f.store.claimWorkflowAttempt({
              ...correctiveRequest,
              expectedWork: { revision: authorizedWork.revision, digest: changedDigest },
            }),
          ).toThrow('current corrective assignment authority unavailable');
          expect(readFixtureHostRows(f.database)).toEqual({
            ...authorizedRows,
            host: authorizedRows.host.map((row) =>
              row === authorizedWork ? { ...row, payload: changedPayload, digest: changedDigest } : row,
            ),
          });
          expect(recoveryRows()).toEqual(authorizedRecovery);

          for (const artifact of retainedArtifacts)
            expect(readFileSync(artifact.file)).toEqual(
              mode === 'different-generation' && artifact.file === authorityPath ? probeAuthorityBytes : artifact.bytes,
            );
        },
        () => {
          if (mode === 'different-generation') writeFileSync(authorityPath, authorityBytes);
        },
        () => {
          replaceWork(authorizedWork, changedDigest);
        },
      );

      expect(readFixtureHostRows(f.database)).toEqual(authorizedRows);

      expectRetainedArtifacts();
    }

    const claimed = f.store.claimWorkflowAttempt(correctiveRequest);
    expect(claimed.attempt.correction_generation).toBe(1);
    expect(claimed.attempt.correction_authorization).toEqual(issued.authorization);
    expect(claimed.attempt.previous_attempt_id).toBe(
      after.work.execution.assignment_attempts.findLast(
        (entry) => entry.stage_id === 'develop_task' && entry.assignment_index === 0,
      )?.attempt_id ?? null,
    );
    const result = { summary: 'Host unit corrective result in the approved generation.' };
    f.store.completeWorkflowAttempt(claimed, result);
    const terminal = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
    expect(terminal.work.execution.assignment_attempts).toEqual([
      ...after.work.execution.assignment_attempts,
      { ...claimed.attempt, status: 'completed', result, result_digest: canonicalJsonDigest(result) },
    ]);
    expect(
      f.store.claimWorkflowAttempt({
        ...correctiveRequest,
        expectedWork: terminal.workVersion,
        expectedLedger: terminal.ledgerVersion,
      }).attempt,
    ).toEqual(terminal.work.execution.assignment_attempts.at(-1)!);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(terminal);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(corrected);
    expect(readFileSync(authorityPath)).toEqual(authorityBytes);

    const producerRows = f.database.query<{ record_key: string; payload: string }, [string]>(
      "SELECT record_key,payload FROM agent_host_governance WHERE workspace_id=? AND store_id='vida-session-producers' AND kind='operation' ORDER BY record_key",
    );

    const producerKeysBefore = new Set(producerRows.all(f.store.workspaceId).map((row) => row.record_key));
    let correctiveBridge: MastraSessionBridge | undefined;
    await withInitialSourceCleanup(
      async () => {
        correctiveBridge = await MastraSessionBridge.open({
          ...f.producerInput,
          repositoryRoot: f.root,
          config: f.config,
          workspaceId: f.store.workspaceId,
          ledger: f.ledger,
          correctiveExecution: issued,
        });
        const started = await correctiveBridge.start(corrected.state.source_scope);

        const startedJournal = requiredValue(
          f.store.readWorkSessionJournal(f.identity),
          'prepared corrective producer Journal',
        );

        expect(started.run_id).toBe(issued.engine_run_id);
        expect(started.status).toBe('suspended');
        expect(startedJournal.state.corrective_execution).toEqual(issued);
        expect(startedJournal.state.run_id).toBe(issued.engine_run_id);
        expect(startedJournal.state.step_id).toBe(started.step_id);
        expect(startedJournal.state.completed).toEqual([]);
        expect(startedJournal.state.items.map((item) => item.request)).toEqual([...started.requests]);
        expect(startedJournal.state.items.length).toBeGreaterThan(0);

        for (const item of startedJournal.state.items) {
          expect(item.issue_id).toBeNull();
          expect(item.observation).toBeNull();
          expect(item.request.run_id).toBe(issued.engine_run_id);
          expect(issued.stage_ids).toContain(item.request.stage_id);
        }

        expect(f.store.readHostStateSnapshot(f.identity).work?.execution.assignment_attempts).toEqual(
          terminal.work.execution.assignment_attempts,
        );
        expect(readFileSync(authorityPath)).toEqual(authorityBytes);

        const operations = producerRows
          .all(f.store.workspaceId)
          .filter((row) => !producerKeysBefore.has(row.record_key))
          .map((row) => parseJsonRecord(row.payload));

        expect(operations).toHaveLength(2);

        for (const operation of operations)
          expect(operation).toMatchObject({ status: 'applied', terminal_revision: 3 });
        const expectedStartDigest = canonicalJsonDigest({ engine: started, journal: startedJournal.version });
        expect(operations.filter((operation) => operation.result_digest === expectedStartDigest)).toHaveLength(1);
      },
      async () => {
        if (correctiveBridge) await correctiveBridge.close();
      },
      'Corrective producer engine preparation',
    );
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeDeadlineFixtureClose(f, completed, deadline, primaryFailure);
  }
};

export { correctiveAuthorization };
