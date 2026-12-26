import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { type WorkState } from '../../src/host-state.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  prepareLifecycleForCorrection,
  readCorrectivePacketJournals,
} from '../../src/orchestration/final-assurance.ts';
import { readSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import {
  suspendTerminalOwnerWork,
  type TerminalOwnerSuspensionInput,
} from '../../src/orchestration/suspend-local-work.ts';
import { writeFailedFinalPreparationInputs } from './failed-final-correction-fixture.ts';
import { querySqliteRow } from './runtime-config-rebind-fixture.ts';
import { agentHostRowSnapshot } from './agent-host-row-snapshot.ts';
import { historicalTransitionProof } from './historical-corrective-rebind-transition-fixture.ts';
import {
  json,
  sha,
  digestOf,
  record,
  mutableWorkState,
  mutableSessionJournal,
  setHostFence,
  successorStore,
} from './historical-corrective-rebind-support.ts';
import { correctiveSettledFixture } from './historical-corrective-rebind-settled.ts';

export async function verifySettledWriter() {
  const subject = correctiveSettledFixture('write');
  const { f } = subject;
  const database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    const store = successorStore(database, f.workspace, f.root);
    const before = store.readWorkSessionSnapshot(subject.identity, 1);

    const workBefore = before.host.work!,
      lease = workBefore.lease!,
      claim = before.host.ledger!.claims.find((item) => item.ticket_id === lease.ticket_id)!;

    const engineSnapshot = readSessionEngineSnapshot({
      repositoryRoot: f.root,
      config: subject.config,
      selection: subject.selection,
      context: subject.context,
      workflowId: workBefore.binding.workflow_id,
      runId: subject.execution.engine_run_id,
      correctiveExecution: subject.execution,
      lifecycleRisk: workBefore.lifecycle.risk,
    });

    if (!engineSnapshot) throw new Error('Corrective engine is missing');

    const input: TerminalOwnerSuspensionInput = {
      store,
      identity: subject.identity,
      config: subject.config,
      kind: 'corrective_source_frontier',
      engineSnapshot,
      journal: { state: before.journal!.state, version: before.journal!.version, resume_status: 'ready_to_resume' },
      expectedWork: before.host.workVersion!,
      expectedLedger: before.host.ledgerVersion!,
      expectedMaintenanceGeneration: before.host.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      userRequestPointer: 'fixture:a2-corrective-release',
      requestIntent: 'next_work',
      ownerTicketId: lease.ticket_id,
      ownerClaimId: claim.claim_id,
      ownerGeneration: lease.generation,
      documentationContext: {
        repository_root: f.root,
        repository_id: subject.identity.repository_id,
        project_id: subject.identity.project_ids[0]!,
        work_id: subject.identity.work_id,
      },
    };

    suspendTerminalOwnerWork(
      input,
      canonicalJsonDigest({ fixture: 'a2-corrective-disposal', work: subject.identity.work_id }),
    );
    const released = store.readWorkSessionSnapshot(subject.identity, 1);
    expect(released.host.work?.lease).toBeNull();
    expect(released.host.work?.lifecycle.assurance.correction_count).toBe(1);

    // Deliver B into the fixture root (as the proven transition did), then
    // load it: the session ledger's fresh-config guard binds reads to B.
    f.put('agent-runtime.config.v1.yaml', f.target);

    const configB = loadRuntimeConfig(f.root),
      targetConfigDigest = runtimeConfigDigest(configB),
      proof = historicalTransitionProof({
        root: f.root,
        workId: subject.identity.work_id,
        workspaceId: store.workspaceId,
        projectIds: subject.identity.project_ids,
        repositoryId: subject.identity.repository_id,
        bundle: configB.runtime.bundle,
        integrationsDigest: canonicalJsonDigest(configB.integrations),
        baselineConfigDigest: released.host.work!.binding.config_digest,
        targetConfigDigest,
        baselineYaml: f.oldYaml,
      });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(database, store.workspaceId, proof.transition.fence);
    // Archived-journal negative (M-3): tamper one archived (recovery-1)
    // item's retained role while live items stay clean, so only the archived
    // audit entry can deny. The stored work's recovery reference SHA is
    // updated to the tampered archive so the audit parses it.

    const archiveDenyPath = path.join(f.root, subject.recoveryPath),
      archiveDenyBytes = readFileSync(archiveDenyPath),
      archiveRecord = record(JSON.parse(archiveDenyBytes.toString('utf8'))),
      archiveJournal = record(archiveRecord.original_journal),
      tamperedState = mutableSessionJournal(JSON.stringify(archiveJournal.state)),
      archivedItem = [...tamperedState.completed.flatMap((wave) => wave.items), ...tamperedState.items][0];

    if (!archivedItem) throw new Error('Archived fixture item missing');
    archivedItem.request.role = 'foreign-archived-role';

    const tamperedArchiveBytes = Buffer.from(
      json({ ...archiveRecord, original_journal: { ...archiveJournal, state: tamperedState } }),
    );

    writeFileSync(archiveDenyPath, tamperedArchiveBytes);

    const workRowBeforeDeny = querySqliteRow<{ payload: string; digest: string }>(
        database,
        "SELECT payload,digest FROM agent_host_state WHERE kind='work'",
        'work state row',
      ),
      tamperedWorkRow = mutableWorkState(workRowBeforeDeny.payload);

    tamperedWorkRow.lifecycle.references = tamperedWorkRow.lifecycle.references.map((ref) =>
      ref.kind === 'recovery' && ref.record_id === 'recovery-1' ? { ...ref, sha256: sha(tamperedArchiveBytes) } : ref,
    );
    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(canonicalJson(tamperedWorkRow), canonicalJsonDigest(tamperedWorkRow));

    const rowsBeforeArchivedDeny = agentHostRowSnapshot(database),
      denySnap = store.readHostStateSnapshot(subject.identity),
      denyJournal = store.readWorkSessionJournal(subject.identity)!;

    expect(() =>
      store.commitHistoricalCorrectiveSuccessor({
        identity: subject.identity,
        attempt: 1,
        expectedWork: denySnap.workVersion!,
        expectedLedger: denySnap.ledgerVersion!,
        expectedJournal: denyJournal.version,
        expectedMaintenanceGeneration: denySnap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: configB,
        targetRuntimeCodeDigest: released.host.work!.binding.runtime_code_digest,
        targetSchemaDigest: released.host.work!.binding.schema_digest,
        sourceTransition: proof,
      }),
    ).toThrow(/assignment-index role differs/);
    expect(agentHostRowSnapshot(database)).toEqual(rowsBeforeArchivedDeny);
    writeFileSync(archiveDenyPath, archiveDenyBytes);
    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(workRowBeforeDeny.payload, workRowBeforeDeny.digest);

    const snap = store.readHostStateSnapshot(subject.identity),
      journalSnap = store.readWorkSessionJournal(subject.identity)!;

    const committed = store.commitHistoricalCorrectiveSuccessor({
      identity: subject.identity,
      attempt: 1,
      expectedWork: snap.workVersion!,
      expectedLedger: snap.ledgerVersion!,
      expectedJournal: journalSnap.version,
      expectedMaintenanceGeneration: snap.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      config: configB,
      targetRuntimeCodeDigest: released.host.work!.binding.runtime_code_digest,
      targetSchemaDigest: released.host.work!.binding.schema_digest,
      sourceTransition: proof,
    });

    expect(committed.status).toBe('committed');
    expect(committed.snapshot.work?.binding.config_digest).toBe(targetConfigDigest);
    expect(committed.snapshot.work?.lifecycle.assurance.correction_count).toBe(1);

    // Site 1: the journal-read assert (the exact call MastraSessionLedger.#read
    // makes for every corrective journal read) passes only via the
    // authority-lineage join. The cooperative gen-1 journal items are not
    // ledger-#read-clean, so the Host assert is exercised directly here;
    // ledger resume is asserted below on the real gen-2 journal.
    const ledgerB = new MastraSessionLedger(database, f.workspace, configB, f.root, store);
    expect(() => store.assertCorrectiveExecutionForWork(subject.identity.work_id, 1, subject.execution)).not.toThrow();
    expect(() =>
      store.assertCorrectiveExecutionForWork(subject.identity.work_id, 1, {
        ...subject.execution,
        correction_generation: 99,
      }),
    ).toThrow();

    const resumed = {
      version: journalSnap.version,
      state: journalSnap.state,
      resume_status: 'blocked' as const,
    };

    expect(resumed.state.corrective_execution?.correction_generation).toBe(1);
    expect(resumed.state).toEqual(journalSnap.state);

    const receipt = store.readHistoricalCorrectiveSuccessor(subject.identity, 1)!;
    const lineage = { priorBinding: receipt.prior_work.binding, successorBinding: receipt.successor_binding };
    const successorWork = store.readHostStateSnapshot(subject.identity).work!;
    // Site 2 + archive comparator (site 3): packet journals verify through lineage…
    const packets = readCorrectivePacketJournals(f.root, successorWork, resumed!, undefined, undefined, lineage);
    expect(packets.predecessor.run_id).toBe(subject.execution.base_run_id);
    // …and deny with a foreign lineage or a foreign archived binding.
    expect(() =>
      readCorrectivePacketJournals(f.root, successorWork, resumed!, undefined, undefined, {
        priorBinding: { ...lineage.priorBinding, config_digest: digestOf('foreign-a') },
        successorBinding: lineage.successorBinding,
      }),
    ).toThrow(/corrective authority contract differs/);

    const recoveryAbs = path.join(f.root, subject.recoveryPath),
      recoveryBytes = readFileSync(recoveryAbs);

    const recoveryRecord = record(JSON.parse(recoveryBytes.toString('utf8')));
    const recoveryWork = record(recoveryRecord.original_work);

    const tamperedBytes = Buffer.from(
      json({
        ...recoveryRecord,
        original_work: {
          ...recoveryWork,
          binding: { ...record(recoveryWork.binding), config_digest: digestOf('foreign-archive') },
        },
      }),
    );

    writeFileSync(recoveryAbs, tamperedBytes);

    const tamperedWork: WorkState = {
      ...successorWork,
      lifecycle: {
        ...successorWork.lifecycle,
        references: successorWork.lifecycle.references.map((ref) =>
          ref.kind === 'recovery' && ref.record_id === 'recovery-1' ? { ...ref, sha256: sha(tamperedBytes) } : ref,
        ),
      },
    };

    expect(() => readCorrectivePacketJournals(f.root, tamperedWork, resumed!, undefined, undefined, lineage)).toThrow(
      /corrective recovery work or Journal binding differs/,
    );
    writeFileSync(recoveryAbs, recoveryBytes);

    // Prepare under B (lineage at prepare), then authorize generation 2.
    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: successorWork,
      attempt: 1,
    });

    const journalB = { ...resumed, version: store.readWorkSessionJournal(subject.identity)!.version };

    const prepared = prepareLifecycleForCorrection({
      root: f.root,
      config: configB,
      store,
      identity: subject.identity,
      journal: journalB,
      preparationPath,
    });

    expect(prepared.work?.lifecycle.phase).toBe('VERIFY');
    const recovery1Before = readFileSync(recoveryAbs);

    const second = store.authorizeCorrectiveExecution({
      identity: subject.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: journalB.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-second-correction',
      config: configB,
    });

    expect(second.correction_generation).toBe(2);

    const authority2 = record(
      JSON.parse(
        readFileSync(
          path.join(f.root, '.agent/work', subject.identity.work_id, 'correction-2-authorization.json'),
          'utf8',
        ),
      ),
    );

    expect(authority2.config_digest).toBe(targetConfigDigest);
    expect(readFileSync(recoveryAbs)).toEqual(recovery1Before);
    expect(ledgerB.resume(subject.identity.work_id, 1)?.state.corrective_execution).toEqual(second);
  } finally {
    database.close();
  }
}
