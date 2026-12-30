import { test, expect, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { mastraLedgerStatus } from '../src/orchestration/persistent-session-handoff.ts';
import { eligibleReadonlyRelinquishment, prepareFinalAssurance } from '../src/orchestration/final-assurance.ts';
import { z } from 'zod';
import { expectReturned } from './helpers/expect-rejection.ts';
import { createFailedFinalCorrectionFixture } from './helpers/failed-final-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from './helpers/native-database-snapshot.ts';
import {
  currentWork,
  withRestoration,
  runCase,
  releaseFixtureMaintenance,
} from './helpers/final-assurance-public-fixture.ts';
import { prepareHistory } from './helpers/final-assurance-public-history.ts';
import { verifyPublicAssurance } from './helpers/final-assurance-public-cli.ts';
import { verifyCorrection } from './helpers/final-assurance-public-correction.ts';

test('public final assurance commits three synthetic review reverse pairs at a released nonzero maintenance generation', async () => {
  const deadline = performance.now() + 90000;

  const f = await createFailedFinalCorrectionFixture('passing', { beforeAdmission: releaseFixtureMaintenance });
  await runCase(
    () => verifyPublicAssurance(prepareHistory(f)),
    (completed) => f.close(() => completed && performance.now() < deadline),
  );
}, 90000);

function verifyInterruptedPublication(f: Awaited<ReturnType<typeof createFailedFinalCorrectionFixture>>) {
  const before = f.store.readHostStateSnapshot(f.identity),
    journal = f.store.readWorkSessionJournal(f.identity);

  if (!journal || !before.workVersion || !before.ledgerVersion)
    throw new Error('Expected fresh persisted Host and Journal state before direct preparation.');
  assert.ok(journal.state.source_scope);
  expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();
  expect(journal.state.work_id).toBe(f.identity.work_id);
  expect(journal.state.source_scope?.digest).toBe(
    snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), currentWork(before).lifecycle.scope.allowed_paths)
      .digest,
  );

  const reports = journal.state.completed.flatMap((wave) => wave.items),
    validators = reports.filter((item) => item.request.stage_id === 'validate_focused'),
    tester = reports.filter((item) => item.request.stage_id === 'test_task'),
    writer = reports.find((item) => item.request.stage_id === 'develop_task');

  expect(validators).toHaveLength(2);
  expect(validators.every((item) => item.observation?.status === 'reported_complete')).toBe(true);
  expect(validators.every((item) => item.issue_id === item.observation?.issue_id)).toBe(true);
  const readonlyReview = reports.find((item) => item.request.role === 'source-planner');
  expect(readonlyReview?.observation?.status).toBe('reported_complete');
  expect(eligibleReadonlyRelinquishment(f.config, readonlyReview!)).toBe(true);
  expect(
    validators.map((item) => {
      const value: unknown = JSON.parse(item.observation!.summary);

      const verdict = z
        .object({
          schema: z.literal('VidaValidatorVerdict/v1'),
          verdict: z.literal('pass'),
          findings: z.array(z.string()).length(0),
          evidence_refs: z.array(z.string()),
        })
        .strict()
        .parse(value);

      expect(verdict.evidence_refs).toEqual(item.observation!.evidence_refs);

      return verdict.verdict;
    }),
  ).toEqual(['pass', 'pass']);
  expect(tester).toHaveLength(1);
  expect(tester[0]?.observation?.status).toBe('reported_complete');
  expect(tester[0]?.issue_id).toBe(tester[0]?.observation?.issue_id);
  const testerReport: unknown = JSON.parse(tester[0]!.observation!.summary);
  expect(testerReport).toEqual({
    schema: 'VidaTesterVerdict/v1',
    status: 'pass',
    evidence_refs: tester[0]!.observation!.evidence_refs,
  });
  expect(writer?.observation?.status).toBe('reported_complete');
  expect(writer?.host_reservation).toBeDefined();
  expect(writer?.observation?.host_attempt_id).toBe(writer?.host_reservation?.receipt.attempt.attempt_id);
  expect(currentWork(before).execution.assignment_attempts[0]?.status).toBe('completed');

  expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();

  const preparation = {
    root: f.root,
    config: f.config,
    store: f.store,
    identity: f.identity,
    journal: { ...journal, resume_status: mastraLedgerStatus(journal.state) },
    preparationPath: f.preparationPath,
  };

  const rows = nativeDatabaseSnapshotReader(f.database);
  const projectPlanTransition = f.store.projectLifecycleTransition.bind(f.store);
  const planInterruption = new Error('Controlled interruption after preparation references and before EXECUTE.');

  const planBoundary = spyOn(f.store, 'projectLifecycleTransition').mockImplementation((...args) => {
    if (args[1] === 'EXECUTE') throw planInterruption;

    return projectPlanTransition(...args);
  });

  withRestoration(
    () => {
      assert.throws(
        () => prepareFinalAssurance(preparation),
        (error) => error === planInterruption,
      );
    },
    () => planBoundary.mockRestore(),
  );

  const plannedHost = f.store.readHostStateSnapshot(f.identity);
  expect(currentWork(plannedHost).lifecycle.phase).toBe('PLAN');
  expect(currentWork(plannedHost).lifecycle.seal).toBeNull();
  expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();
  const plannedRows = rows();
  let beforeExecuteRetry: ReturnType<typeof rows> | undefined;

  const projectTransition = f.store.projectLifecycleTransition.bind(f.store),
    sealInterruption = new Error('Controlled interruption after implementation seal publication.'),
    transition = spyOn(f.store, 'projectLifecycleTransition').mockImplementation((work, target, action, context) => {
      if (target === 'EXECUTE') beforeExecuteRetry = rows();

      if (target === 'VERIFY') throw sealInterruption;

      return projectTransition(work, target, action, context);
    });

  withRestoration(
    () => {
      assert.throws(
        () => prepareFinalAssurance(preparation),
        (error) => error === sealInterruption,
      );
    },
    () => transition.mockRestore(),
  );

  const sealedHost = f.store.readHostStateSnapshot(f.identity),
    sealedWork = currentWork(sealedHost);

  expect(beforeExecuteRetry).toEqual(plannedRows);
  expect(sealedWork.lifecycle.phase).toBe('EXECUTE');
  expect(sealedWork.lifecycle.seal?.implementation_fingerprint).toBe(journal.state.source_scope.digest);
  expect(
    sealedWork.lifecycle.references.some(
      (reference) =>
        reference.kind === 'implementation_result' &&
        reference.disposition === 'current' &&
        reference.implementation_fingerprint === journal.state.source_scope?.digest,
    ),
  ).toBe(true);
  expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();

  const interruption = new Error('Controlled interruption before assurance CAS.'),
    publication = spyOn(f.store, 'compareAndSwapFinalAssurance').mockImplementationOnce(() => {
      throw interruption;
    });

  withRestoration(
    () => {
      assert.throws(
        () => prepareFinalAssurance(preparation),
        (error) => error === interruption,
      );
      expect(publication).toHaveBeenCalledTimes(1);
    },
    () => publication.mockRestore(),
  );

  expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();

  const interruptedHost = f.store.readHostStateSnapshot(f.identity),
    interruptedWork = currentWork(interruptedHost),
    interruptedPacket = interruptedWork.lifecycle.references.find(
      (reference) => reference.kind === 'review_packet' && reference.disposition === 'current',
    );

  expect(interruptedWork.lifecycle.phase).toBe('VERIFY');
  assert.ok(interruptedPacket?.path);
  const retainedPacket = readFileSync(path.join(f.root, interruptedPacket.path));
  expect(createHash('sha256').update(retainedPacket).digest('hex')).toBe(interruptedPacket.sha256);
  const packetPath = path.join(f.root, interruptedPacket.path);
  withRestoration(
    () => {
      writeFileSync(packetPath, '{');
      expect(() => prepareFinalAssurance(preparation)).toThrow('pending assurance publication differs');
      expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(interruptedHost);
    },
    () => writeFileSync(packetPath, retainedPacket),
  );
  const prepared = expectReturned(() => prepareFinalAssurance(preparation));

  const persisted = f.store.readFinalAssurance(f.identity, 1),
    after = f.store.readHostStateSnapshot(f.identity),
    work = currentWork(after);

  expect(persisted).toEqual(prepared);
  expect(persisted).not.toBeNull();
  expect(prepared.state.packet.work_id).toBe(f.identity.work_id);
  expect(prepared.state.packet.attempt).toBe(1);
  expect(prepared.state.packet.scope_id).toBe(work.binding.scope_id);
  expect(prepared.state.packet.implementation_fingerprint).toBe(journal.state.source_scope.digest);
  expect(work.lifecycle.phase).toBe('VERIFY');

  const packetReference = work.lifecycle.references.find(
    (reference) => reference.kind === 'review_packet' && reference.disposition === 'current',
  );

  assert.ok(packetReference?.path);

  const packetBytes = readFileSync(path.join(f.root, packetReference.path)),
    packetValue: unknown = JSON.parse(packetBytes.toString('utf8'));

  expect(createHash('sha256').update(packetBytes).digest('hex')).toBe(packetReference.sha256);
  expect(canonicalJson(packetValue)).toBe(canonicalJson(prepared.state.packet));
  // A valid payload and digest cannot authorize the same packet under another attempt.
  expect(f.store.readFinalAssurance(f.identity, 2)).toBeNull();
  f.database.exec('SAVEPOINT misplaced_assurance');

  try {
    const copy = f.database
      .query(
        'INSERT INTO agent_host_final_assurance SELECT workspace_id,work_id,2,generation,revision,payload,digest FROM agent_host_final_assurance WHERE workspace_id=? AND work_id=? AND attempt=1 AND generation=?',
      )
      .run(f.store.workspaceId, f.identity.work_id, prepared.state.packet.generation);

    expect(copy.changes).toBe(1);
    expect(() => f.store.readFinalAssurance(f.identity, 2)).toThrow('final assurance attempt differs');
  } finally {
    f.database.exec('ROLLBACK TO misplaced_assurance; RELEASE misplaced_assurance');
  }

  expect(f.store.readFinalAssurance(f.identity, 2)).toBeNull();
  expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(prepared);
  expect(packetBytes).toEqual(retainedPacket);
  expect(packetReference).toEqual(interruptedPacket);
  expect(after).toEqual(interruptedHost);
  expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
}
// Fresh admission, writer completion and dependent reports share the measured fixture's composite budget.

test('direct Source preparation recovers interrupted packet publication from the completed current Journal', async () => {
  const f = await createFailedFinalCorrectionFixture('passing');

  await runCase(
    () => verifyInterruptedPublication(f),
    (completed) => f.close(completed),
  );
}, 20000);
// Real admission, writer completion and durable focused verdicts exceed the default five-second case budget.

test.each([
  ['failed', 'validate_focused', 2],
  ['failed-tester', 'test_task', 1],
] as const)(
  'failed final correction preparation consumes persisted Host and CAS-bound failed Journal evidence: %s',
  async (outcome, failedStage, expectedFailedCount) => {
    const f = await createFailedFinalCorrectionFixture(outcome, { capturePlanningTrace: true });

    await runCase(
      () => verifyCorrection(f, outcome, failedStage, expectedFailedCount),
      (completed) => f.close(completed),
    );
  },
  20000,
);
